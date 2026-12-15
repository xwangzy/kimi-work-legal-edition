/**
 * 第 74 批（V48）安全审查第三轮 SR3-P1-1：FX4（任务只在发起电脑执行）只在 0.13.0 内核里生效，团队里的 0.12.0 重启后仍会接管并执行
 * 同步来的同事任务、费用记在它的席位上。云端收口：团队工作空间（kind = team，含律所版）里客户端版本低于 clients.team_min_version
 * （缺省 0.13.0）的电脑，不签发席位令牌与中继凭据，答 426 client_outdated（scope = "team"，min_version；旧客户端认识这个代码，会提示升级）。
 *
 *   V1 版本取设备登记（/v1/devices/register，设备签名覆盖请求体）上报的 client.version：0.12.0、没报版本（legacy）、格式不对的一律拒；
 *      登记本身照常（旧电脑仍能同步目录、看到要升级）；升级后下一次登记即放行，预发布后缀不参与比较；再降级又拒。
 *   V2 个人工作室不受影响（同一台 0.12.0 照常取席位令牌）。
 *   V3 可配置：clients.team_min_version 写更高的版本即按它；不合规的配置启动即失败。全局 clients.min_version 同样拦中继凭据（原来只拦席位令牌）。
 *   V4 控制台：团队里低于要求的电脑标“版本过旧”（运营设备表 outdated、本所设备表 old_client）；系统概览给出生效的 team_min_version。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceRole } from "@zr-legal/keys";
import { enrollProofBytes, firmBundleBytes, signDeviceRequest } from "@zr-legal/firm-trust";
import { createControlPlane, devControlPlaneKeys, TEAM_MIN_CLIENT_VERSION_DEFAULT, type ControlPlane } from "../src/index.ts";
import { call as rawCall, devStaffOf, staffEmail, staffToken } from "./staff-fixture.ts";

const SECRET = "b74-sr3-version-secret-0123456789abcdef";
const keys = devControlPlaneKeys();
let cp: ControlPlane;
let base = "";
let opsToken = "";

before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, serviceSecret: SECRET, devStaff: devStaffOf({ op_9311: ["operator", "sysadmin"] }) });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  opsToken = await staffToken(base, staffEmail("op_9311"));
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});

function device(b: () => string, tid: string, rootPriv: string, memberId: string, deviceId: string, role: DeviceRole = "lawyer") {
  const k = generateDeviceKeys();
  const cert = issueDeviceCertificate(rootPriv, { certId: `cert_${deviceId}`, memberId, deviceId, role, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() });
  const call = async (method: string, path: string, body?: unknown) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const h = signDeviceRequest({ method, path, body: raw, tid, deviceId, signPrivateKeyPem: k.signPrivateKeyPem });
    const r = await fetch(`${b()}${path}`, { method, headers: { ...h, ...(raw ? { "content-type": "application/json" } : {}) }, ...(raw ? { body: raw } : {}) });
    return { status: r.status, json: (await r.json()) as any };
  };
  return { cert, call, register: (version?: string) => call("POST", "/v1/devices/register", { tid, cert, ...(version === undefined ? {} : { client: { version } }) }) };
}

async function enroll(b: string, tid: string, root: { publicKeyPem: string; privateKeyPem: string }) {
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const recovery = generateFirmRoot();
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  const r = await fetch(`${b}/v1/enroll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tid, root_public_key_pem: root.publicKeyPem, ts, proof, firm_bundle }) });
  assert.equal(r.status, 200, await r.text());
}

async function teamTenant(c: ControlPlane, b: string, tid: string) {
  c.ops.createTenant({ activationRequired: false, tid, edition: "team", seats: 5 });
  const root = generateFirmRoot();
  await enroll(b, tid, root);
  return root;
}

test("V1：团队工作空间里 0.12.0 / 没报版本 / 格式不对的电脑取不到席位令牌与中继凭据（426 client_outdated，scope team）；升级即放行，再降级又拒", async () => {
  assert.equal(TEAM_MIN_CLIENT_VERSION_DEFAULT, "0.13.0");
  const tid = "ten_sr3ver";
  const root = await teamTenant(cp, base, tid);
  const d = device(() => base, tid, root.privateKeyPem, "usr_sr3ver_old", "dev_sr3ver_old");
  const expect426 = async (what: string) => {
    for (const path of ["/v1/seat-token", "/v1/relay-token"]) {
      const r = await d.call("POST", path, {});
      assert.equal(r.status, 426, `${what} ${path}：${JSON.stringify(r.json)}`);
      assert.equal(r.json.error.code, "client_outdated", "用 0.12.0 认识的代码");
      assert.equal(r.json.error.scope, "team");
      assert.equal(r.json.error.min_version, "0.13.0");
      assert.equal(r.json.error.message, "团队共享需要 0.13.0 或更新的客户端：请升级");
    }
  };
  // 登记本身照常（旧电脑仍能同步目录），只是不签发凭据
  assert.equal((await d.register("0.12.0")).status, 200);
  assert.equal(cp.ops.tenant(tid)!.devices.get("dev_sr3ver_old")!.client_version, "0.12.0");
  await expect426("0.12.0");
  assert.equal((await d.call("GET", "/v1/directory")).status, 200, "目录照常");
  // 没报版本（第 16 批之前的客户端，记为 legacy）、格式不对：缺省按低版本处理
  assert.equal((await d.register()).status, 200);
  assert.equal(cp.ops.tenant(tid)!.devices.get("dev_sr3ver_old")!.client_version, "legacy");
  await expect426("没报版本");
  assert.equal((await d.register("0.13")).status, 200);
  await expect426("格式不对");
  // 升级：下一次登记即放行（预发布后缀不参与比较）
  assert.equal((await d.register("0.13.0-beta.2")).status, 200);
  assert.equal((await d.call("POST", "/v1/seat-token", {})).status, 200);
  assert.equal((await d.call("POST", "/v1/relay-token", {})).status, 200);
  assert.equal((await d.register("0.14.1")).status, 200);
  assert.equal((await d.call("POST", "/v1/seat-token", {})).status, 200);
  // 再降级到 0.12.0：下一次登记后又拒
  assert.equal((await d.register("0.12.0")).status, 200);
  await expect426("降级");
  // 律所版（edition firm）同样是团队工作空间
  const ftid = "ten_sr3verfirm";
  cp.ops.createTenant({ activationRequired: false, tid: ftid, edition: "firm", seats: 5 });
  const froot = generateFirmRoot();
  await enroll(base, ftid, froot);
  const fd = device(() => base, ftid, froot.privateKeyPem, "usr_sr3verfirm_a", "dev_sr3verfirm_a", "admin");
  assert.equal((await fd.register("0.12.0")).status, 200);
  const fr = await fd.call("POST", "/v1/seat-token", {});
  assert.deepEqual([fr.status, fr.json.error.code, fr.json.error.scope], [426, "client_outdated", "team"]);
});

test("V2：个人工作室不受影响——同一版本 0.12.0、没报版本都照常取席位令牌", async () => {
  const tid = "ten_sr3verme";
  const root = await teamTenant(cp, base, tid);
  Object.assign(cp.ops.tenant(tid)!, { kind: "personal", personal: true });
  const d = device(() => base, tid, root.privateKeyPem, "usr_sr3verme_me", "dev_sr3verme_me", "admin");
  assert.equal((await d.register("0.12.0")).status, 200);
  assert.equal((await d.call("POST", "/v1/seat-token", {})).status, 200);
  assert.equal((await d.register()).status, 200);
  assert.equal((await d.call("POST", "/v1/seat-token", {})).status, 200);
});

test("V3：team_min_version 可配置（写更高的版本即按它；不合规启动即失败）；全局 min_version 同样拦中继凭据", async () => {
  assert.throws(() => createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, serviceSecret: SECRET, clients: { team_min_version: "0.13" } }), /team_min_version/);
  const c2 = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, serviceSecret: SECRET, clients: { team_min_version: "0.14.0", min_version: "0.11.0" } });
  await new Promise<void>((r) => c2.server.listen(0, "127.0.0.1", () => r()));
  const b2 = `http://127.0.0.1:${(c2.server.address() as AddressInfo).port}`;
  try {
    const tid = "ten_sr3vercfg";
    const root = await teamTenant(c2, b2, tid);
    const d = device(() => b2, tid, root.privateKeyPem, "usr_sr3vercfg_a", "dev_sr3vercfg_a");
    assert.equal((await d.register("0.13.0")).status, 200);
    const r = await d.call("POST", "/v1/relay-token", {});
    assert.deepEqual([r.status, r.json.error.code, r.json.error.scope, r.json.error.min_version, r.json.error.message], [426, "client_outdated", "team", "0.14.0", "团队共享需要 0.14.0 或更新的客户端：请升级"]);
    assert.equal((await d.register("0.14.0")).status, 200);
    assert.equal((await d.call("POST", "/v1/relay-token", {})).status, 200);
    // 全局最低版本（个人工作室同样适用）：中继凭据原来不看，现在与席位令牌同一口径
    const ptid = "ten_sr3vercfgme";
    const proot = await teamTenant(c2, b2, ptid);
    Object.assign(c2.ops.tenant(ptid)!, { kind: "personal", personal: true });
    const p = device(() => b2, ptid, proot.privateKeyPem, "usr_sr3vercfgme_me", "dev_sr3vercfgme_me", "admin");
    assert.equal((await p.register("0.10.0")).status, 200);
    for (const path of ["/v1/seat-token", "/v1/relay-token"]) {
      const x = await p.call("POST", path, {});
      assert.deepEqual([x.status, x.json.error.code, x.json.error.scope], [426, "client_outdated", undefined], path);
    }
  } finally {
    c2.server.closeAllConnections();
    await new Promise<void>((r) => c2.server.close(() => r()));
  }
});

test("V4：控制台把团队里低于要求的电脑标为版本过旧；系统概览给出生效的 team_min_version", async () => {
  const tid = "ten_sr3vercon";
  const root = await teamTenant(cp, base, tid);
  const oldDev = device(() => base, tid, root.privateKeyPem, "usr_sr3vercon_a", "dev_sr3vercon_a");
  const newDev = device(() => base, tid, root.privateKeyPem, "usr_sr3vercon_b", "dev_sr3vercon_b");
  assert.equal((await oldDev.register("0.12.0")).status, 200);
  assert.equal((await newDev.register("0.13.0")).status, 200);
  const auth = { authorization: `Bearer ${opsToken}` };
  const devs = await rawCall(base, "GET", `/v1/ops/devices?tid=${tid}`, undefined, auth);
  assert.equal(devs.status, 200, devs.text);
  // 没有账号的成员的电脑只给证书指纹，按上报的版本区分
  const rows = (devs.json.devices ?? devs.json.items ?? []) as { client_version: string; flags: string[] }[];
  const flagsOf = (v: string) => rows.find((x) => x.client_version === v)?.flags ?? [];
  assert.ok(flagsOf("0.12.0").includes("outdated"), JSON.stringify(rows));
  assert.ok(!flagsOf("0.13.0").includes("outdated"), JSON.stringify(rows));
  const sys = await rawCall(base, "GET", "/v1/ops/system", undefined, auth);
  assert.equal(sys.status, 200, sys.text);
  assert.deepEqual(sys.json.clients, { min_version: null, team_min_version: "0.13.0" });
});

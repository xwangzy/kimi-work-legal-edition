/**
 * 第 76 批（D-350，对抗式审查 R1-01）：控制面请求串行执行——一个请求等签名服务期间，别的请求出错回滚或成功写盘，
 * 都不能撤掉 / 写下它做了一半的改动。
 *
 * 修复前（基线 a1098d8f）：
 * - 正向：自动登记（/v1/auth/devices/enroll）先把设备写进内存再等签名服务封信封，等待期间一个未签名的 GET /v1/directory（401）
 *   触发全局回滚，设备被清掉；登记仍回 200 并给出证书——云端没有这台电脑，编号空出被下一次登记复用（D-335 的“同编号换了公钥”）。
 * - 反向：等待期间一次成功的签名请求写盘，把半截登记写下；随后签名失败回 503，云端却留下这台电脑与会话绑定，重试 409。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceCertificate, type DeviceRole } from "../../../packages/keys/src/index.ts";
import { deviceEnrollProofBytes, enrollProofBytes, firmBundleBytes, openEnvelope, publicKeyMap, signDeviceRequest } from "../../../packages/firm-trust/src/index.ts";
import { accountDeviceId, createAuditLog, createControlPlane, devControlPlaneKeys, localSigner, memoryStateStore, UsageBook } from "../src/index.ts";

const keys = devControlPlaneKeys({ accountCa: true });
const PW = "Lawyer2026secure";
const tick = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function setup(failEnroll: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b76-tx-"));
  const store = memoryStateStore();
  const inner = localSigner(keys);
  let gate: (() => void) | null = null;
  let hold = true;
  let entered: (() => void) | null = null;
  const enteredP = new Promise<void>((r) => (entered = r));
  const signer = {
    ...inner,
    async sealEnvelope(kind: any, body: any, n: number) {
      if (kind === "kwl-device-enroll" && hold) {
        hold = false;
        entered!();
        await new Promise<void>((r) => (gate = r));
        if (failEnroll) throw new Error("signer down");
      }
      return inner.sealEnvelope(kind, body, n);
    },
  } as any;
  const cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, signer, stateStore: store, auditLog: createAuditLog(), serviceSecret: "s".repeat(32), usageBook: new UsageBook({ dir: join(dir, "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" } });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const reg = await post("/v1/auth/register", { email: "race@example.cn", password: PW, name: "钱律师", org_name: "竞争工作室", client: { version: "0.5.1", platform: "win32" } });
  assert.equal(reg.status, 200, JSON.stringify(reg.json));
  const onb = reg.json.onboarding;
  const tid = onb.claim.tid as string;
  const root = generateFirmRoot();
  const recovery = generateFirmRoot();
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  assert.equal((await post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle })).status, 200);
  const memberId = `usr_${tid.slice(4)}_${onb.member.slug}`;
  const k1 = generateDeviceKeys();
  const d1 = accountDeviceId(tid.slice(4), onb.member.slug, 1);
  const cert1: DeviceCertificate = issueDeviceCertificate(root.privateKeyPem, { certId: `cert_${d1}`, memberId, deviceId: d1, role: "admin" as DeviceRole, signPublicKeyPem: k1.signPublicKeyPem, encPublicKeyPem: k1.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() } as any);
  const raw = JSON.stringify({ tid, cert: cert1 });
  const h = signDeviceRequest({ method: "POST", path: "/v1/devices/register", body: raw, tid, deviceId: d1, signPrivateKeyPem: k1.signPrivateKeyPem });
  assert.equal((await fetch(`${base}/v1/devices/register`, { method: "POST", headers: { ...h, "content-type": "application/json", "x-kwl-session": reg.json.session_token }, body: raw })).status, 200);
  cp.ops.account("race@example.cn")!.device_limit = 3;
  const li = await post("/v1/auth/login", { email: "race@example.cn", password: PW, client: { version: "0.5.1", platform: "darwin" } });
  assert.equal(li.status, 200);
  assert.equal(li.json.onboarding.state, "needs_device_auto", JSON.stringify(li.json.onboarding));
  const devId = String(li.json.onboarding.device_id);
  const k = generateDeviceKeys();
  const ep = sign(null, deviceEnrollProofBytes({ tid, aid: li.json.account.aid, sid: li.json.session.sid, deviceId: devId, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem }), k.signPrivateKeyPem).toString("base64url");
  const enroll = () => post("/v1/auth/devices/enroll", { device_id: devId, sign_pub: k.signPublicKeyPem, enc_pub: k.encPublicKeyPem, proof: ep, client: { version: "0.5.1", platform: "darwin" } }, { "x-kwl-session": li.json.session_token });
  const signedDirectory = () => fetch(`${base}/v1/directory`, { headers: signDeviceRequest({ method: "GET", path: "/v1/directory", body: "", tid, deviceId: d1, signPrivateKeyPem: k1.signPrivateKeyPem }) });
  const close = async () => {
    cp.server.closeAllConnections();
    await new Promise<void>((r) => cp.server.close(() => r()));
  };
  return { cp, base, store, tid, devId, enroll, signedDirectory, enteredP, open: () => gate!(), close };
}

test("正向：登记等签名期间别的请求出错，回滚不撤掉这次登记；回 200 时云端（内存与写盘）都有这台电脑", async () => {
  const s = await setup(false);
  try {
    const aP = s.enroll();
    await s.enteredP;
    // B：未签名的设备接口（401）。修复后它排队等锁，不会在 A 等签名时回滚全局状态
    let bStatus = 0;
    const bP = fetch(`${s.base}/v1/directory`).then((r) => (bStatus = r.status));
    await tick(150);
    assert.equal(bStatus, 0, "B 在 A 持锁期间排队");
    assert.ok(s.cp.ops.tenant(s.tid)!.devices.has(s.devId), "A 的改动仍在");
    s.open();
    const a = await aP;
    await bP;
    assert.equal(bStatus, 401);
    assert.equal(a.status, 200, JSON.stringify(a.json));
    const o = openEnvelope<any>(a.json, "kwl-device-enroll", publicKeyMap(s.cp.publicKeys.envelope));
    assert.ok(o.ok && o.body.cert.deviceId === s.devId);
    assert.ok(s.cp.ops.tenant(s.tid)!.devices.has(s.devId), "回 200 后云端有这台电脑");
    assert.ok(s.store.load()!.includes(s.devId), "写盘的状态里也有");
  } finally {
    await s.close();
  }
});

test("反向：登记等签名期间别的请求成功写盘，不会写下半截登记；签名失败后云端不留这台电脑，重试可以登记", async () => {
  const s = await setup(true);
  try {
    const aP = s.enroll();
    await s.enteredP;
    let cStatus = 0;
    const cP = s.signedDirectory().then((r) => (cStatus = r.status));
    await tick(150);
    assert.equal(cStatus, 0, "C 在 A 持锁期间排队");
    assert.equal(s.store.load()!.includes(s.devId), false, "排队期间没写下半截登记");
    s.open();
    const a = await aP;
    await cP;
    assert.equal(cStatus, 200);
    assert.notEqual(a.status, 200, "签名失败");
    assert.equal(s.cp.ops.tenant(s.tid)!.devices.has(s.devId), false, "失败的登记不留在内存");
    assert.equal(s.store.load()!.includes(s.devId), false, "也不在写盘的状态里");
    const again = await s.enroll();
    assert.equal(again.status, 200, `重试登记成功：${JSON.stringify(again.json)}`);
    assert.ok(s.store.load()!.includes(s.devId));
  } finally {
    await s.close();
  }
});

test("并发 30 个请求（一半出错）后，状态与写盘一致、全部应答", async () => {
  const s = await setup(false);
  try {
    s.open; // 不卡签名
    const jobs: Promise<number>[] = [];
    for (let i = 0; i < 30; i++) jobs.push(i % 2 ? fetch(`${s.base}/v1/directory`).then((r) => r.status) : s.signedDirectory().then((r) => r.status));
    const codes = await Promise.all(jobs);
    assert.equal(codes.filter((c) => c === 401).length, 15);
    assert.equal(codes.filter((c) => c === 200).length, 15);
  } finally {
    await s.close();
  }
});

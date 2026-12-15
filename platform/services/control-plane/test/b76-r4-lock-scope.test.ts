/**
 * 第 76 批（独立审查 R4-01 / R4-03 / R4-06，PoC 由审查子代理写，此处转成回归用例）：
 * - R4-01：D-350 串行锁原来跨远端签名调用持有，签名服务一慢全站排队（GET /v1/meta 5960 ms）。现在只读应答的封签在锁外等，/v1/meta 不排队，
 *   签名服务连续不可用 3 次后熔断 15 秒直接回 503。
 * - R4-06：定时任务改了状态不写盘，之后一个无关的出错请求回滚就把它撤掉（启动告警丢失）。现在任务做完即写盘。
 * - R4-03：摘要版本被推高后，负责人更低版本的收紧被静默丢弃。现在收紧不论版本都生效（放宽才要求版本更高），应答带现行版本。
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
import { SignerUnavailableError } from "../src/signer.ts";

const keys = devControlPlaneKeys({ accountCa: true });
const PW = "Lawyer2026secure";
const tick = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let SLOW_DIR_MS = 0;
async function setup(failEnroll: boolean, opt: { dirDown?: () => boolean; now?: () => number; dirCalls?: { n: number } } = {}) {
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
      if (kind === "kwl-device-directory" && opt.dirCalls) opt.dirCalls.n += 1;
      if (kind === "kwl-device-directory" && opt.dirDown?.()) throw new SignerUnavailableError("timeout");
      if (kind === "kwl-device-directory" && SLOW_DIR_MS > 0) await tick(SLOW_DIR_MS);
      if (kind === "kwl-device-enroll" && hold) {
        hold = false;
        entered!();
        await new Promise<void>((r) => (gate = r));
        if (failEnroll) throw new Error("signer down");
      }
      return inner.sealEnvelope(kind, body, n);
    },
  } as any;
  const cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, signer, ...(opt.now ? { now: opt.now } : {}), stateStore: store, auditLog: createAuditLog(), serviceSecret: "s".repeat(32), usageBook: new UsageBook({ dir: join(dir, "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" } });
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
  const signed = (method: string, path: string, body: unknown) => {
    const raw2 = body === undefined ? "" : JSON.stringify(body);
    return fetch(`${base}${path}`, { method, headers: { ...signDeviceRequest({ method, path, body: raw2, tid, deviceId: d1, signPrivateKeyPem: k1.signPrivateKeyPem }), "content-type": "application/json" }, ...(raw2 ? { body: raw2 } : {}) });
  };
  return { cp, base, store, tid, devId, enroll, signedDirectory, signed, enteredP, open: () => gate!(), close };
}


test("R4-01：签名服务变慢（每次 1.5 秒）时，4 个只读签名请求并行完成，不需要签名的 GET /v1/meta 不排队", { timeout: 120_000 }, async () => {
  const s = await setup(false);
  try {
    // 不触发登记，签名不卡
    SLOW_DIR_MS = 1500;
    const t0 = Date.now();
    const jobs = [0, 1, 2, 3].map(() => s.signedDirectory().then((r) => r.status));
    await tick(50);
    const tm = Date.now();
    const meta = await fetch(`${s.base}/v1/meta`);
    const metaMs = Date.now() - tm;
    const codes = await Promise.all(jobs);
    console.log(`[PoC] 4 个签名请求=${JSON.stringify(codes)} 总耗时 ${Date.now() - t0} ms；GET /v1/meta 状态 ${meta.status} 耗时 ${metaMs} ms`);
    assert.ok(metaMs < 1000, `GET /v1/meta 不需要签名，却等了 ${metaMs} ms`);
    assert.deepEqual(codes, [200, 200, 200, 200]);
    assert.ok(Date.now() - t0 < 3000, `4 个只读签名请求应在锁外并行等签名（各 1.5 秒），实际 ${Date.now() - t0} ms`);
  } finally {
    SLOW_DIR_MS = 0;
    await s.close();
  }
});

test("R4-06：定时任务加的启动告警做完即写盘，之后一个无关的 401 回滚不会撤掉它", { timeout: 60_000 }, async () => {
  const run = async (failFirst: boolean) => {
    const store = memoryStateStore();
    const dir = mkdtempSync(join(tmpdir(), "kwl-r4-alert-"));
    const cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys: devControlPlaneKeys(), stateStore: store, auditLog: createAuditLog(), serviceSecret: "s".repeat(32), usageBook: new UsageBook({ dir: join(dir, "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" } });
    await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
    await tick(100); // 启动检查（whenIdle）已在内存里加了“缺账号设备签发钥”的严重告警
    if (failFirst) assert.equal((await fetch(`${base}/v1/directory`)).status, 401);
    cp.server.closeAllConnections();
    await new Promise<void>((r) => cp.server.close(() => r()));
    return (store.load() ?? "").includes("签名服务没有账号设备签发钥");
  };
  const kept = await run(false);
  const keptAfterFail = await run(true);
  assert.equal(kept, true, "启动检查加的告警写进了盘");
  assert.equal(keptAfterFail, true, "一次无关的 401 不应撤掉定时任务加的告警");
});

test("R4-03：摘要版本被推到 +10,000 后，负责人更低版本的收紧照样生效；更低版本的放宽不生效；应答带现行版本", { timeout: 60_000 }, async () => {
  const s = await setup(false);
  try {
    const anon = "anonR4PoC0123456789";
    const sum = (version: number, level: string, basis: boolean) => ({ anon, level, endpoint: "standard", basis_complete: basis, version, updated_at: new Date().toISOString() });
    const r1 = await s.signed("PUT", `/v1/anon-matters/${anon}`, sum(1, "L1", true));
    assert.equal(r1.status, 200, await r1.text());
    const r2 = await s.signed("PUT", `/v1/anon-matters/${anon}`, sum(10_001, "L1", true));
    assert.equal(r2.status, 200);
    const r3 = await s.signed("PUT", `/v1/anon-matters/${anon}`, sum(2, "L3b", false));
    const after = s.cp.ops.tenant(s.tid)!.anon.get(anon)!;
    const j3 = (await r3.json()) as any;
    assert.equal(r3.status, 200);
    assert.deepEqual([j3.version, j3.changed, j3.stale], [10_001, true, true], JSON.stringify(j3));
    assert.deepEqual([after.version, after.level, after.basis_complete], [10_001, "L3b", false], "负责人的收紧生效，版本保持云端现行的");
    // 更低版本的放宽不生效
    const r4 = await s.signed("PUT", `/v1/anon-matters/${anon}`, sum(3, "L1", true));
    const j4 = (await r4.json()) as any;
    assert.deepEqual([r4.status, j4.changed], [200, false]);
    assert.deepEqual([s.cp.ops.tenant(s.tid)!.anon.get(anon)!.level, s.cp.ops.tenant(s.tid)!.anon.get(anon)!.basis_complete], ["L3b", false]);
  } finally {
    await s.close();
  }
});

test("R4-01：签名服务连续 3 次不可用后熔断 15 秒——直接回 503 不再调用签名服务；过了 15 秒恢复调用", { timeout: 60_000 }, async () => {
  let down = true;
  let clock = Date.now();
  const calls = { n: 0 };
  const s = await setup(false, { dirDown: () => down, now: () => clock, dirCalls: calls });
  try {
    for (let i = 0; i < 3; i++) {
      const r = await s.signedDirectory();
      assert.equal(r.status, 503);
      assert.equal(((await r.json()) as any).error.code, "signer_unavailable");
    }
    assert.equal(calls.n, 3);
    const t0 = Date.now();
    const r4 = await s.signedDirectory();
    assert.equal(r4.status, 503);
    assert.equal(calls.n, 3, "熔断期间不再调用签名服务");
    assert.ok(Date.now() - t0 < 1000);
    down = false;
    clock += 16_000;
    const r5 = await s.signedDirectory();
    assert.equal(r5.status, 200, "过了 15 秒恢复调用，签名服务好了即成功");
    assert.equal(calls.n, 4);
  } finally {
    await s.close();
  }
});

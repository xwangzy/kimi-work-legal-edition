/**
 * 第 76 批（独立复核 P2-5）：新电脑自动登记（/v1/auth/devices/enroll）等签名服务时已不持串行锁（R4-01），等待期间别的请求可能改了状态。
 * 签名回来后要把开头的前提再核一次：编号被预先吊销、账号被停用、律所改成新电脑须管理员批准——都不再写入这台电脑。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceCertificate, type DeviceRole } from "../../../packages/keys/src/index.ts";
import { deviceEnrollProofBytes, enrollProofBytes, firmBundleBytes, signDeviceRequest } from "../../../packages/firm-trust/src/index.ts";
import { accountDeviceId, createAuditLog, createControlPlane, devControlPlaneKeys, localSigner, memoryStateStore, UsageBook } from "../src/index.ts";

const keys = devControlPlaneKeys({ accountCa: true });
const PW = "Lawyer2026secure";

async function setup(email: string) {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b76-enroll-"));
  const inner = localSigner(keys);
  let release: (() => void) | null = null;
  let entered: (() => void) | null = null;
  const enteredP = new Promise<void>((r) => (entered = r));
  const signer = {
    ...inner,
    async issueAccountDeviceCert(input: any, at: number) {
      entered!();
      await new Promise<void>((r) => (release = r));
      return inner.issueAccountDeviceCert!(input, at);
    },
  } as any;
  const cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, signer, stateStore: memoryStateStore(), auditLog: createAuditLog(), serviceSecret: "s".repeat(32), usageBook: new UsageBook({ dir: join(dir, "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" } });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const reg = await post("/v1/auth/register", { email, password: PW, name: "孙律师", org_name: "复核工作室", client: { version: "0.15.0", platform: "win32" } });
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
  cp.ops.account(email)!.device_limit = 3;
  const li = await post("/v1/auth/login", { email, password: PW, client: { version: "0.15.0", platform: "darwin" } });
  assert.equal(li.status, 200);
  assert.equal(li.json.onboarding.state, "needs_device_auto", JSON.stringify(li.json.onboarding));
  const devId = String(li.json.onboarding.device_id);
  const k = generateDeviceKeys();
  const ep = sign(null, deviceEnrollProofBytes({ tid, aid: li.json.account.aid, sid: li.json.session.sid, deviceId: devId, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem }), k.signPrivateKeyPem).toString("base64url");
  const enroll = () => post("/v1/auth/devices/enroll", { device_id: devId, sign_pub: k.signPublicKeyPem, enc_pub: k.encPublicKeyPem, proof: ep, client: { version: "0.15.0", platform: "darwin" } }, { "x-kwl-session": li.json.session_token });
  // 律所根给这个编号签的证书（预先吊销尚未登记的电脑须附它）
  const rootCertFor = (deviceId: string) => issueDeviceCertificate(root.privateKeyPem, { certId: `cert_${deviceId}_pre`, memberId, deviceId, role: "lawyer" as DeviceRole, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400_000).toISOString() } as any);
  const close = async () => {
    cp.server.closeAllConnections();
    await new Promise<void>((r) => cp.server.close(() => r()));
  };
  return { cp, tid, devId, enroll, enteredP, open: () => release!(), rootCertFor, close };
}

test("P2-5：等签名期间这个编号被预先吊销——签名回来后拒绝，不写入这台电脑", { timeout: 60_000 }, async () => {
  const s = await setup("recheck-prerevoke@example.cn");
  try {
    const pending = s.enroll();
    await s.enteredP;
    s.cp.ops.revokeDevice(s.tid, s.devId, { cert: s.rootCertFor(s.devId), by: "admin" });
    s.open();
    const r = await pending;
    assert.equal(r.status, 409, JSON.stringify(r.json));
    assert.equal(r.json.error.code, "device_id_mismatch");
    assert.equal(s.cp.ops.tenant(s.tid)!.devices.has(s.devId), false);
  } finally {
    await s.close();
  }
});

test("P2-5：等签名期间账号被停用——签名回来后拒绝，不写入这台电脑", { timeout: 60_000 }, async () => {
  const s = await setup("recheck-disabled@example.cn");
  try {
    const pending = s.enroll();
    await s.enteredP;
    s.cp.ops.account("recheck-disabled@example.cn")!.status = "disabled";
    s.open();
    const r = await pending;
    assert.equal(r.status, 409, JSON.stringify(r.json));
    assert.equal(r.json.error.code, "session_not_enrollable");
    assert.equal(s.cp.ops.tenant(s.tid)!.devices.has(s.devId), false);
  } finally {
    await s.close();
  }
});

test("P2-5 对照：等签名期间没有变化——照常登记", { timeout: 60_000 }, async () => {
  const s = await setup("recheck-ok@example.cn");
  try {
    const pending = s.enroll();
    await s.enteredP;
    s.open();
    const r = await pending;
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(s.cp.ops.tenant(s.tid)!.devices.has(s.devId), true);
  } finally {
    await s.close();
  }
});

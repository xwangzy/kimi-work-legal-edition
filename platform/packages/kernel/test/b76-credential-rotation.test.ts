/**
 * 第 76 批（独立复核 P2-1 / P2-4 / P1-1 文案）：
 * - P2-4：设备凭据在云端轮换（短信恢复、重新验证换钥）后，旧席位令牌被网关按 seat_credential_rotated 拒——内核认出这句、丢掉席位令牌、下次同步重取；
 * - P2-1：重新验证 / 恢复遇到的暂时性失败代码（再试一次的范围）；
 * - 律所根电脑专属管理动作被拒（firm_root_device_required）说清原因，不再是“中软服务暂时不可用”。
 * - D-362 登记证书的顺序：先试的那张被拒、下一张被收下时不算设备凭据失效；收下的那张下次先用；恢复证书被答 device_cert_superseded 即删。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { parsePublicKeyMap } from "@zr-legal/firm-trust";
import { generateDeviceKeys, SoftwareSigner, type DeviceCertificate } from "@zr-legal/keys";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { ControlPlaneClient, FirmGovernance, getFirmRootPrivateKey, keysDirOf } from "../src/index.ts";
import { controlPlaneErrorText, CREDENTIAL_ROTATED_RE, identityRejectionOf, isTransientCpCode } from "../src/account-session.ts";

const FIRM = "b76-rotation";
const TID = `ten_${FIRM}`;
let cloud: CloudCp;
let tk: TestKernel;
before(async () => {
  cloud = await startCloudCp({ tenant: TID });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream" }, FIRM);
});
after(async () => {
  await tk.kernel.close().catch(() => {});
  await cloud.close();
});

test("网关“设备凭据已更新”：认得出（带标签、原文里）、不当成要重新登录；词边界不误认", () => {
  for (const s of ["seat_credential_rotated", "[kwl:seat_credential_rotated] 设备凭据已更新", "upstream 401 credential_rotated", "credential_rotated"]) assert.ok(CREDENTIAL_ROTATED_RE.test(s), s);
  for (const s of ["seat_credential_rotated_x", "xcredential_rotated", "credential_rotate", ""]) assert.equal(CREDENTIAL_ROTATED_RE.test(s), false, s);
  assert.equal(identityRejectionOf("[kwl:seat_credential_rotated]"), null, "不切到要重新登录");
});

test("重新验证 / 恢复再试一次的范围：只有连不上、超时、云端暂时出错；证书、会话、名额类的拒绝不重试", () => {
  for (const c of ["cp_timeout", "cp_unreachable", "gate_unavailable", "gate_shutting_down", "signer_unavailable", "http_502", "http_503", "http_504", "cp_reply_not_json"]) assert.equal(isTransientCpCode(c), true, c);
  for (const c of ["cert_invalid", "device_limit", "session_not_enrollable", "device_recovery_sms_required", "rate_limited", "http_500", "not_found", null, undefined, 503]) assert.equal(isTransientCpCode(c), false, String(c));
});

test("律所根电脑专属的管理动作被拒：说清只能在开通工作空间的那台电脑或网页控制台做", () => {
  const t = controlPlaneErrorText("firm_root_device_required");
  assert.match(t, /开通这个工作空间的那台电脑/);
  assert.doesNotMatch(t, /暂时不可用/);
});

test("凭据轮换后丢掉席位令牌：有令牌时丢掉并返回 true、再丢返回 false；下次同步重新取得席位令牌", async () => {
  const r = await tk.inv("control_plane.sync");
  assert.equal(r.report.steps.seat, "accepted", JSON.stringify(r.report));
  const gov = new FirmGovernance({
    db: tk.kernel.db,
    tenantId: TID,
    userId: tk.kernel.identity.userId,
    deviceId: `dev_${FIRM}_test-lawyer`,
    rootPublicKeyPem: getFirmRootPrivateKey(keysDirOf(tk.kernel.config.workspaceDir)).publicKeyPem,
    signer: tk.kernel.signer,
    env: {},
    controlPlaneBase: cloud.base,
    cpKeys: parsePublicKeyMap(cloud.env.ZR_CONTROL_PLANE_KEYS),
    seatKeys: parsePublicKeyMap(cloud.env.ZR_SEAT_KEYS),
  });
  assert.ok(gov.seatToken());
  assert.equal(gov.seatDroppedForCredential(), true);
  assert.equal(gov.seatToken(), null);
  assert.equal(gov.seatDroppedForCredential(), false);
  const again = await tk.inv("control_plane.sync");
  assert.equal(again.report.steps.seat, "accepted", "丢掉后同步重新取得");
});

function newGov() {
  return new FirmGovernance({
    db: tk.kernel.db,
    tenantId: TID,
    userId: tk.kernel.identity.userId,
    deviceId: `dev_${FIRM}_test-lawyer`,
    rootPublicKeyPem: getFirmRootPrivateKey(keysDirOf(tk.kernel.config.workspaceDir)).publicKeyPem,
    signer: tk.kernel.signer,
    env: {},
    controlPlaneBase: cloud.base,
    cpKeys: parsePublicKeyMap(cloud.env.ZR_CONTROL_PLANE_KEYS),
    seatKeys: parsePublicKeyMap(cloud.env.ZR_SEAT_KEYS),
  });
}

/** 只答登记的假控制面：按证书签发方给答复，记下每次出示的证书。 */
function registrar(answer: (cert: DeviceCertificate) => { status: number; code?: string }) {
  const seen: string[] = [];
  const relay = async (req: { path: string; body?: string }) => {
    if (req.path !== "/v1/devices/register") return { ok: true as const, status: 404, body: JSON.stringify({ error: { code: "not_found" } }) };
    const cert = (JSON.parse(String(req.body)) as { cert: DeviceCertificate }).cert;
    seen.push(cert.issuer === "account_ca" ? "account_ca" : "firm_root");
    const a = answer(cert);
    return { ok: true as const, status: a.status, body: JSON.stringify(a.status < 400 ? { ok: true, directory_version: 1, seat: null } : { error: { code: a.code } }) };
  };
  return { seen, relay };
}

test("D-362：本机律所根证书被拒、恢复证书被收下——不算设备凭据失效；之后先用恢复证书；恢复证书被答已被律所根证书取代即删", async () => {
  const k = generateDeviceKeys();
  const signer = new SoftwareSigner(k.signPrivateKeyPem);
  const base = { memberId: tk.kernel.identity.userId, deviceId: `dev_${FIRM}_test-lawyer`, role: "lawyer", signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, certId: "c1" };
  const local = { ...base, issuedAt: new Date(Date.now() - 86_400_000).toISOString(), expiresAt: new Date(Date.now() + 300 * 86_400_000).toISOString(), signature: "local-sig" } as unknown as DeviceCertificate;
  const recovered = { ...base, certId: "c2", issuer: "account_ca", issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString(), signature: "recovered-sig" } as unknown as DeviceCertificate;
  let stored: DeviceCertificate | null = recovered;
  let cleared = 0;
  const broken: string[] = [];
  const make = (cert: DeviceCertificate, relay: (req: any) => Promise<any>) => new ControlPlaneClient({
    gov: newGov(), relay, tenantId: TID,
    device: { deviceId: base.deviceId, cert, signer },
    cloudCredential: { keys: new Map(), signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, read: () => stored, save: (c: DeviceCertificate) => { stored = c; }, clear: () => { stored = null; cleared += 1; } },
    onDeviceAuthBroken: (code: string) => broken.push(code),
  } as any);

  // ① 本机律所根证书（有效）先试，被拒；恢复证书被收下 → 登记成功，不报设备凭据失效；下一次先用恢复证书（只发一次）
  const r1 = registrar((c) => (c.issuer === "account_ca" ? { status: 200 } : { status: 400, code: "cert_invalid" }));
  const c1 = make(local, r1.relay);
  assert.equal(await (c1 as any).register(), "ok");
  assert.deepEqual(r1.seen, ["firm_root", "account_ca"]);
  assert.deepEqual(broken, [], "先试的那张被拒不算设备凭据失效");
  assert.equal(await (c1 as any).register(), "ok");
  assert.deepEqual(r1.seen, ["firm_root", "account_ca", "account_ca"], "收下过的恢复证书下次先用");

  // ② 本机证书已过期（不持根、续不了）：先试恢复证书，云端答已被律所根证书取代 → 删恢复证书；再试本机的被拒 → 这才报设备凭据失效（只一次）
  const expiredLocal = { ...local, expiresAt: new Date(Date.now() - 1000).toISOString() } as DeviceCertificate;
  const r2 = registrar((c) => (c.issuer === "account_ca" ? { status: 409, code: "device_cert_superseded" } : { status: 400, code: "cert_invalid" }));
  const c2 = make(expiredLocal, r2.relay);
  assert.equal(await (c2 as any).register(), "cert_invalid");
  assert.deepEqual(r2.seen, ["account_ca", "firm_root"]);
  assert.equal(cleared, 1);
  assert.equal(stored, null);
  assert.deepEqual(broken, ["cert_invalid"]);

  // ③ 没有恢复证书：只出示本机证书一次（与原来相同）
  const r3 = registrar(() => ({ status: 200 }));
  const c3 = make(local, r3.relay);
  assert.equal(await (c3 as any).register(), "ok");
  assert.deepEqual(r3.seen, ["firm_root"]);
});

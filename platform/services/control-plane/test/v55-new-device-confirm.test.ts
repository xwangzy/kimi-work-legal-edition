/**
 * V55 恢复第 8 项：个人工作室打开“新电脑先确认”后，没在已登录电脑上点过“是我”的设备密钥一律不签证书；
 * 短信验证码、先移除电脑、换一副密钥、偷来的会话都绕不过；电脑都没了由客服核验后关掉。缺省关，不影响原流程。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, verifyDeviceCertificate, type DeviceCertificate, type DeviceRole } from "@zr-legal/keys";
import { deviceEnrollProofBytes, enrollProofBytes, firmBundleBytes, openEnvelope, publicKeyMap, signDeviceRequest, verifyDeviceCertificateAny } from "@zr-legal/firm-trust";
import { devStaffOf, staffClient } from "./staff-fixture.ts";
import { accountDeviceCertProblem, accountDeviceId, accountDeviceIndex, coarseNet, createAuditLog, createControlPlane, devControlPlaneKeys, localSigner, UsageBook, type ControlPlane } from "../src/index.ts";

const auditLog = createAuditLog();

const keys = devControlPlaneKeys({ accountCa: true });
const SECRET = "v55nd-test-service-secret-0123456789abcdef";
const PW = "Lawyer2026secure";
let cp: ControlPlane;
let base = "";
const dir = mkdtempSync(join(tmpdir(), "kwl-v55nd-"));

before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, auditLog, serviceSecret: SECRET, devStaff: devStaffOf({ op_1: ["operator"], op_2: ["viewer"] }), usageBook: new UsageBook({ dir: join(dir, "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" } });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});

const ops = staffClient(() => base);
const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
};
const get = async (path: string, headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}${path}`, { headers });
  return { status: r.status, json: (await r.json()) as any };
};
const service = (path: string, body: unknown) => post(path, body, { authorization: `Bearer ${SECRET}` });
const envKeys = () => publicKeyMap(cp.publicKeys.envelope);

/** 律所侧设备：设备密钥 + 证书；请求一律设备签名，可带会话头。 */
function deviceOf(tid: string, cert: DeviceCertificate, k: ReturnType<typeof generateDeviceKeys>) {
  const call = async (method: string, path: string, body?: unknown, session?: string) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const h = signDeviceRequest({ method, path, body: raw, tid, deviceId: cert.deviceId, signPrivateKeyPem: k.signPrivateKeyPem });
    const r = await fetch(`${base}${path}`, { method, headers: { ...h, ...(raw ? { "content-type": "application/json" } : {}), ...(session ? { "x-kwl-session": session } : {}) }, ...(raw ? { body: raw } : {}) });
    return { status: r.status, json: (await r.json()) as any };
  };
  return { k, cert, call, register: (session?: string) => call("POST", "/v1/devices/register", { tid, cert }, session) };
}

/** 自助注册 → 创始开通（同时上传律所公钥包）→ 登记创始设备。 */
async function signupFounder(email: string, org: string) {
  const reg = await post("/v1/auth/register", { email, password: PW, name: "钱律师", org_name: org, client: { version: "0.5.1", platform: "win32" } });
  assert.equal(reg.status, 200, JSON.stringify(reg.json));
  const onb = reg.json.onboarding;
  assert.equal(onb.state, "needs_founder_setup");
  const tid = onb.claim.tid as string;
  const root = generateFirmRoot();
  const recovery = generateFirmRoot(); // 只用它的公钥当恢复托管公钥（格式同为 Ed25519 SPKI）
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  const en = await post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle });
  assert.equal(en.status, 200, JSON.stringify(en.json));
  const memberId = `usr_${tid.slice(4)}_${onb.member.slug}`;
  const k = generateDeviceKeys();
  const deviceId = accountDeviceId(tid.slice(4), onb.member.slug, 1);
  const cert = issueDeviceCertificate(root.privateKeyPem, { certId: `cert_${deviceId}`, memberId, deviceId, role: "admin" as DeviceRole, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() });
  const dev = deviceOf(tid, cert, k);
  assert.equal((await dev.register(reg.json.session_token)).status, 200);
  return { tid, root, memberId, slug: onb.member.slug as string, dev, session: reg.json.session_token as string };
}

/** 新电脑：登录（不带设备签名）→ 生成设备密钥与持有证明 → 自动登记。 */
async function newComputer(email: string, o: { platform?: string; extra?: Record<string, unknown> } = {}) {
  const li = await post("/v1/auth/login", { email, password: PW, client: { version: "0.5.1", platform: o.platform ?? "darwin" } });
  assert.equal(li.status, 200, JSON.stringify(li.json));
  const onb = li.json.onboarding;
  const k = generateDeviceKeys();
  const enroll = (deviceId = String(onb.device_id), extra: Record<string, unknown> = o.extra ?? {}) => {
    const proof = sign(null, deviceEnrollProofBytes({ tid: onb.tid, aid: li.json.account.aid, sid: li.json.session.sid, deviceId, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem }), k.signPrivateKeyPem).toString("base64url");
    return post("/v1/auth/devices/enroll", { device_id: deviceId, sign_pub: k.signPublicKeyPem, enc_pub: k.encPublicKeyPem, proof, client: { version: "0.5.1", platform: o.platform ?? "darwin" }, ...extra }, { "x-kwl-session": li.json.session_token });
  };
  return { li, onb, k, enroll, session: li.json.session_token as string };
}


const P = "/v1/auth/new-device-confirm";
test("缺省关：新电脑照旧直接登记；/v1/meta 报出能力", async () => {
  assert.ok((await get("/v1/meta")).json.features.includes("new_device_confirm"));
  const f = await signupFounder("n1@example.cn", "甲工作室");
  cp.ops.account("n1@example.cn")!.device_limit = 5;
  assert.equal((await f.dev.call("GET", P, undefined, f.session)).json.on, false);
  assert.equal((await (await newComputer("n1@example.cn")).enroll()).status, 200);
});

test("打开后：要点“是我”，两边核对码一致；放行只对那一副密钥有效；点“不是我”不放行", async () => {
  const f = await signupFounder("n2@example.cn", "乙工作室");
  cp.ops.account("n2@example.cn")!.device_limit = 5;
  assert.equal((await f.dev.call("PUT", P, { on: true }, f.session)).json.on, true);
  const nc = await newComputer("n2@example.cn");
  const h1 = await nc.enroll();
  assert.deepEqual([h1.status, h1.json.error.code, h1.json.error.reason, h1.json.error.sms_available], [403, "device_enroll_hold", "confirm_on_device", false]);
  // 带短信验证码也不行；重试不产生第二条
  assert.equal((await nc.enroll(undefined, { phone: "13800000000", sms_code: "123456" })).json.error.reason, "confirm_on_device");
  const v = (await f.dev.call("GET", P, undefined, f.session)).json;
  assert.equal(v.pending.length, 1);
  assert.equal(v.pending[0].code, h1.json.error.confirm_code);
  assert.doesNotMatch(JSON.stringify(v), /BEGIN|key_sha/);
  // 换一副密钥：另一次请求
  const other = await newComputer("n2@example.cn");
  assert.equal((await other.enroll()).json.error.reason, "confirm_on_device");
  const two = (await f.dev.call("GET", P, undefined, f.session)).json.pending;
  assert.equal(two.length, 2);
  assert.equal((await f.dev.call("POST", `${P}/${v.pending[0].device_id}`, { allow: true }, f.session)).status, 200);
  assert.equal((await other.enroll()).status, 403, "放行的是另一台");
  const otherId = two.find((x: any) => x.device_id !== v.pending[0].device_id).device_id;
  assert.equal((await f.dev.call("POST", `${P}/${otherId}`, { allow: false }, f.session)).status, 200);
  assert.equal((await other.enroll()).json.error.reason, "denied_on_device");
  assert.equal((await nc.enroll()).status, 200, "点过“是我”的那台登记成功");
  // 放行用过即清，不能再点第二次
  assert.equal((await f.dev.call("POST", `${P}/${v.pending[0].device_id}`, { allow: true }, f.session)).json.error.code, "request_gone");
});

test("绕不过：没绑电脑的会话、网页会话、没有设备签名的会话都不能看、不能关、不能点；也不能先把电脑移掉", async () => {
  const f = await signupFounder("n3@example.cn", "丙工作室");
  cp.ops.account("n3@example.cn")!.device_limit = 1;
  await f.dev.call("PUT", P, { on: true }, f.session);
  const bare = async (method: string, path: string, session: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method, headers: { "x-kwl-session": session, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return ((await r.json()) as any).error?.code;
  };
  const nc = await newComputer("n3@example.cn"); // 已满：这次登录带“就地移除一台”的票据
  const web = (await post("/v1/auth/login", { email: "n3@example.cn", password: PW, client: { platform: "web" } })).json.session_token;
  for (const s of [nc.session, web, f.session]) {
    assert.equal(await bare("GET", P, s), "confirm_on_device_required");
    assert.equal(await bare("PUT", P, s, { on: false }), "confirm_on_device_required");
    assert.equal(await bare("POST", `/v1/auth/devices/${f.dev.cert.deviceId}/unbind`, s, { password: PW }), "confirm_on_device_required");
  }
  assert.equal(await bare("POST", `/v1/auth/devices/${f.dev.cert.deviceId}/unbind`, nc.session, {}), "confirm_on_device_required");
  // 安全审查 P1-3：“这不是我的电脑”同样会移除电脑，只有密码的人也不能用它把本人锁在外面
  for (const s of [web, nc.session]) assert.equal(await bare("POST", `/v1/me/devices/${f.dev.cert.deviceId}/receipt`, s, { answer: "not_mine" }), "confirm_on_device_required");
  assert.equal(cp.ops.tenant(f.tid)!.devices.get(f.dev.cert.deviceId)!.revoked_at ?? null, null);
  // 让电脑退出登录（可逆）之后，新电脑仍要确认
  assert.equal((await post(`/v1/auth/devices/${f.dev.cert.deviceId}/signout`, {}, { "x-kwl-session": nc.session })).status, 200);
  const on = await get("/v1/auth/onboarding", { "x-kwl-session": nc.session });
  assert.equal((await nc.enroll(on.json.onboarding?.device_id ?? `${f.dev.cert.deviceId}_D2`)).json.error.reason, "confirm_on_device");
});

test("别人的账号点不了我的请求；团队没有这一项；客服关掉后可以登录，且记审计", async () => {
  const a = await signupFounder("n4@example.cn", "丁工作室");
  const b = await signupFounder("n5@example.cn", "戊工作室");
  cp.ops.account("n4@example.cn")!.device_limit = 5;
  await a.dev.call("PUT", P, { on: true }, a.session);
  const nc = await newComputer("n4@example.cn");
  await nc.enroll();
  const id = (await a.dev.call("GET", P, undefined, a.session)).json.pending[0].device_id;
  assert.equal((await b.dev.call("POST", `${P}/${id}`, { allow: true }, b.session)).json.error.code, "request_gone");
  assert.equal((await nc.enroll()).status, 403);
  const aid = cp.ops.account("n4@example.cn")!.aid;
  assert.equal((await ops("op_2", "POST", `/v1/ops/accounts/${aid}/reset-new-device-confirm`, {})).json.error.code, "perm_denied");
  const r = await ops("op_1", "POST", `/v1/ops/accounts/${aid}/reset-new-device-confirm`, {});
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.account.new_device_confirm, false);
  assert.equal((await nc.enroll()).status, 200);
  assert.equal((await ops("op_1", "POST", `/v1/ops/accounts/${aid}/reset-new-device-confirm`, {})).json.error.code, "new_device_confirm_off");
  await b.dev.call("PUT", P, { on: true }, b.session);
  assert.equal((await post("/v1/workspace/upgrade", { name: "戊团队" }, { "x-kwl-session": b.session })).status, 200);
  assert.equal(cp.ops.account("n5@example.cn")!.new_device_confirm ?? false, false, "升级为团队后不留着（留着就关不掉）");
  assert.equal((await b.dev.call("GET", P, undefined, b.session)).json.error.code, "personal_only");
});

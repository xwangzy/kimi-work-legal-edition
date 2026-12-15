/**
 * 第 76 批（D-354，对抗式审查 R1-02）：电脑同步登记时的自动分席位只给在用的成员。
 * 原来被移出 / 停用、从没分到席位的成员，他那台没吊销的电脑每次同步（第一步就是 /v1/devices/register）都会把空出来的席位占走，
 * 管理员随后给在用同事分配席位得到 409 seats_full；手动分配（assignSeat）早就拒绝停用成员，自动分配改成同一口径。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceCertificate, type DeviceRole } from "../../../packages/keys/src/index.ts";
import { deviceEnrollProofBytes, enrollProofBytes, firmBundleBytes, openEnvelope, publicKeyMap, signDeviceRequest } from "../../../packages/firm-trust/src/index.ts";
import { accountDeviceId, createControlPlane, devControlPlaneKeys, type ControlPlane } from "../src/index.ts";
import { call } from "./staff-fixture.ts";

const PW = "Lawyer2026secure";
const W = { version: "0.14.1", platform: "darwin" };
let cp: ControlPlane;
let base = "";
before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys: devControlPlaneKeys({ accountCa: true }), serviceSecret: "b76-removed-member-seat-secret-01", stateStore: { load: () => null, save: () => {} } });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});

const S = (session: string) => ({ "x-kwl-session": session });
const post = (path: string, body: unknown, session?: string) => call(base, "POST", path, body, session ? S(session) : {});

function deviceOf(tid: string, cert: DeviceCertificate, signPrivateKeyPem: string) {
  const dev = (method: string, path: string, body?: unknown, session?: string) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const h = signDeviceRequest({ method, path, body: raw, tid, deviceId: cert.deviceId, signPrivateKeyPem });
    return call(base, method, path, body, { ...h, ...(session ? S(session) : {}) });
  };
  return { cert, register: (session?: string) => dev("POST", "/v1/devices/register", { tid, cert }, session) };
}

async function signup(email: string, name: string) {
  const reg = await post("/v1/auth/register", { email, password: PW, name, org_name: `${name}工作室`, client: W });
  assert.equal(reg.status, 200, reg.text);
  const onb = reg.json.onboarding;
  const tid = onb.claim.tid as string;
  const root = generateFirmRoot();
  const recovery = generateFirmRoot();
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  assert.equal((await post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle })).status, 200);
  const k = generateDeviceKeys();
  const deviceId = accountDeviceId(tid.slice(4), onb.member.slug, 1);
  const cert = issueDeviceCertificate(root.privateKeyPem, { certId: `cert_${deviceId}`, memberId: `usr_${tid.slice(4)}_${onb.member.slug}`, deviceId, role: "admin" as DeviceRole, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() });
  const dev = deviceOf(tid, cert, k.signPrivateKeyPem);
  assert.equal((await dev.register(reg.json.session_token)).status, 200);
  return { tid, email, session: reg.json.session_token as string };
}

async function joinTeam(adminSession: string, email: string, name: string) {
  const inv = await post("/v1/team/invites", { name, role: "lawyer" }, adminSession);
  assert.equal(inv.status, 200, inv.text);
  const me = await signup(email, name);
  const j = await post("/v1/teams/join", { code: inv.json.code, client: W }, me.session);
  assert.equal(j.status, 200, j.text);
  const r = j.json;
  assert.equal(r.onboarding.state, "needs_device_auto", JSON.stringify(r.onboarding));
  const k = generateDeviceKeys();
  const deviceId = String(r.onboarding.device_id);
  const proof = sign(null, deviceEnrollProofBytes({ tid: r.onboarding.tid, aid: r.account.aid, sid: r.session.sid, deviceId, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem }), k.signPrivateKeyPem).toString("base64url");
  const e = await post("/v1/auth/devices/enroll", { device_id: deviceId, sign_pub: k.signPublicKeyPem, enc_pub: k.encPublicKeyPem, proof, client: W }, r.session_token);
  assert.equal(e.status, 200, e.text);
  const o = openEnvelope<any>(e.json, "kwl-device-enroll", publicKeyMap(cp.publicKeys.envelope));
  assert.ok(o.ok);
  const dev = deviceOf(r.onboarding.tid, (o.ok ? o.body : null).cert, k.signPrivateKeyPem);
  assert.equal((await dev.register(r.session_token)).status, 200);
  return { aid: r.account.aid as string, email, dev };
}

test("R1-02：被移出、从没分到席位的成员，他的电脑同步登记不再占走空出来的席位；管理员能分给在用同事", async () => {
  const A = await signup("a-b76seat@example.cn", "甲律师");
  assert.equal((await post("/v1/workspace/upgrade", { name: "甲团队" }, A.session)).status, 200);
  const t = cp.ops.tenant(A.tid)!;
  t.seats = 1; // 只有甲的席位：丙加入时席位已满
  const M = await joinTeam(A.session, "m-b76seat@example.cn", "丙律师");
  assert.equal(t.seatsByUser.get(M.dev.cert.memberId), undefined, "丙加入时没有席位");
  assert.equal((await post(`/v1/firm/members/${M.aid}/remove`, {}, A.session)).status, 200);
  t.seats = 2; // 之后团队多了一个席位（加购 / 别人退出）
  // 丙那台没吊销的电脑照常同步：登记仍成功（D-313：移出不吊销设备），但不再分到席位
  const r = await M.dev.register();
  assert.equal(r.status, 200, r.text);
  assert.equal(t.seatsByUser.get(M.dev.cert.memberId), undefined, "被移出的成员不应拿到席位");
  // 管理员给在用同事乙分席位 → 成功
  const L = await joinTeam(A.session, "l-b76seat@example.cn", "乙律师");
  const seatL = t.seatsByUser.get(L.dev.cert.memberId);
  if (!seatL || seatL.revoked_at) {
    const as = await post(`/v1/firm/seats/${L.aid}/assign`, {}, A.session);
    assert.equal(as.status, 200, as.text);
  }
  const s = t.seatsByUser.get(L.dev.cert.memberId);
  assert.ok(s && !s.revoked_at, "在用同事拿到了席位");
});

test("R1-02：平台停用的成员同样不自动分席位；启用后下一次同步照常自动分到", async () => {
  const A = await signup("a2-b76seat@example.cn", "丁律师");
  assert.equal((await post("/v1/workspace/upgrade", { name: "丁团队" }, A.session)).status, 200);
  const t = cp.ops.tenant(A.tid)!;
  t.seats = 1;
  const N = await joinTeam(A.session, "n-b76seat@example.cn", "戊律师");
  assert.equal(t.seatsByUser.get(N.dev.cert.memberId), undefined);
  const acc = cp.ops.account(N.email)!;
  Object.assign(acc, { status: "disabled", disabled_by: "platform", disabled_kind: null, disabled_reason: "test" });
  t.seats = 2;
  const r = await N.dev.register();
  const held = t.seatsByUser.get(N.dev.cert.memberId);
  assert.ok(!held || held.revoked_at, `停用成员不应拿到席位（register ${r.status}）`);
  Object.assign(acc, { status: "active", disabled_by: null, disabled_kind: null, disabled_reason: null });
  assert.equal((await N.dev.register()).status, 200);
  const s = t.seatsByUser.get(N.dev.cert.memberId);
  assert.ok(s && !s.revoked_at, "启用后同步登记自动分到席位");
});

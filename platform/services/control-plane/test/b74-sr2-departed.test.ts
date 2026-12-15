/**
 * 第 74 批（V48）安全审查第二轮（09b，SR2-P2-3）与协调人补充（FX3）的回归：离开名单的时刻与“本人退出的不能被启用”。
 *
 * P3a（SR2-P2-3）停用 → 移出 / 退出：离开名单的时刻改为这次变更的时刻（30 天清除从移出起算，停用期间不算）；移出 → 平台停用、退出 → 移出只改原因或不改，时刻不变；
 * P3b 1.8.0 回滚读回：回滚期间发生的“停用 → 移出”（1.8.0 不维护离开名单），升级回来第一次核对按这次看到的时刻记（偏晚、偏保守）；
 * L1 本人退出的身份：团队管理员“启用”409 left_requires_invite；运营（平台）启用 409；“停用 → 启用”“移出 → 启用”都绕不过（记法保留为退出）；
 * L2 退出后又被平台停用：平台启用只解除平台停用、回到“已退出”（still_left），不变回在用；团队管理员仍 409；
 * L3 重新邀请：本人接受即恢复原来的成员身份（同一账号编号、成员编号），角色按邀请，离开名单撤出；
 * L4 被移出的照旧可启用（团队管理员、运营），D-325“30 天内团队重新启用可恢复”的前提不变。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceCertificate, type DeviceRole } from "@zr-legal/keys";
import { departedMembersOf, deviceEnrollProofBytes, enrollProofBytes, firmBundleBytes, openEnvelope, publicKeyMap, signDeviceRequest, type DirectoryBody } from "@zr-legal/firm-trust";
import { accountDeviceId, createAuditLog, createControlPlane, devControlPlaneKeys, memoryStateStore, UsageBook, type ControlPlane } from "../src/index.ts";
import { devStaffOf, staffEmail, staffToken, call } from "./staff-fixture.ts";

const keys = devControlPlaneKeys({ accountCa: true });
const SECRET = "b74-sr2-departed-secret-0123456789abcdef";
const PW = "Lawyer2026secure";
const store = memoryStateStore();
const dir = mkdtempSync(join(tmpdir(), "kwl-b74sr2d-"));
let cp: ControlPlane;
let base = "";
const cpOpts = () => ({
  consoleMfa: "off" as const,
  upstreamReview: "off" as const,
  keys,
  auditLog: createAuditLog(),
  serviceSecret: SECRET,
  stateStore: store,
  usageBook: new UsageBook({ dir: join(dir, "usage") }),
  routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" },
  devStaff: devStaffOf({ op_7401: ["operator"] }),
});
async function start(): Promise<void> {
  cp = createControlPlane(cpOpts());
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
}
async function stop(): Promise<void> {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
}
before(start);
after(stop);

const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(`${base}${path}`, { method, headers: { ...(raw ? { "content-type": "application/json" } : {}), ...headers }, ...(raw ? { body: raw } : {}) });
  return { status: r.status, json: (await r.json()) as any };
};
const S = (session: string) => ({ "x-kwl-session": session });
const post = (path: string, body: unknown, session?: string) => req("POST", path, body, session ? S(session) : {});
const tokens = new Map<string, string>();
const ops = async (method: string, path: string, body?: unknown) => {
  if (!tokens.has(base)) tokens.set(base, await staffToken(base, staffEmail("op_7401")));
  return call(base, method, path, body, { authorization: `Bearer ${tokens.get(base)}` });
};

function deviceOf(tid: string, cert: DeviceCertificate, k: ReturnType<typeof generateDeviceKeys>) {
  const callDev = async (method: string, path: string, body?: unknown, session?: string) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const h = signDeviceRequest({ method, path, body: raw, tid, deviceId: cert.deviceId, signPrivateKeyPem: k.signPrivateKeyPem });
    const r = await fetch(`${base}${path}`, { method, headers: { ...h, ...(raw ? { "content-type": "application/json" } : {}), ...(session ? S(session) : {}) }, ...(raw ? { body: raw } : {}) });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text) as any };
  };
  return { cert, call: callDev, register: (c: DeviceCertificate = cert, session?: string) => callDev("POST", "/v1/devices/register", { tid, cert: c }, session) };
}
type Dev = ReturnType<typeof deviceOf>;

async function signup(email: string, name: string, org: string) {
  const reg = await post("/v1/auth/register", { email, password: PW, name, org_name: org, client: { version: "0.12.0", platform: "win32" } });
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
  const k = generateDeviceKeys();
  const deviceId = accountDeviceId(tid.slice(4), onb.member.slug, 1);
  const cert = issueDeviceCertificate(root.privateKeyPem, { certId: `cert_${deviceId}`, memberId, deviceId, role: "admin" as DeviceRole, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() });
  const dev = deviceOf(tid, cert, k);
  assert.equal((await dev.register(cert, reg.json.session_token)).status, 200);
  return { tid, aid: reg.json.account.aid as string, email, dev, session: reg.json.session_token as string };
}
async function enrollFrom(r: any): Promise<Dev> {
  assert.equal(r.onboarding.state, "needs_device_auto", JSON.stringify(r.onboarding));
  const k = generateDeviceKeys();
  const deviceId = String(r.onboarding.device_id);
  const proof = sign(null, deviceEnrollProofBytes({ tid: r.onboarding.tid, aid: r.account.aid, sid: r.session.sid, deviceId, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem }), k.signPrivateKeyPem).toString("base64url");
  const e = await post("/v1/auth/devices/enroll", { device_id: deviceId, sign_pub: k.signPublicKeyPem, enc_pub: k.encPublicKeyPem, proof, client: { version: "0.12.0", platform: "darwin" } }, r.session_token);
  assert.equal(e.status, 200, JSON.stringify(e.json));
  const o = openEnvelope<any>(e.json, "kwl-device-enroll", publicKeyMap(cp.publicKeys.envelope));
  assert.ok(o.ok);
  const dev = deviceOf(r.onboarding.tid, (o.ok ? o.body : null).cert, k);
  assert.equal((await dev.register(dev.cert, r.session_token)).status, 200);
  return dev;
}
const W = { version: "0.12.0", platform: "darwin" };
type Admin = Awaited<ReturnType<typeof signup>>;
type Member = { aid: string; email: string; session: string; personSession: string; dev: Dev };
let A: Admin;
let M: Member; // 先停用、再移出
let Q: Member; // 本人退出
let R: Member; // 被移出（之后启用）
let P: Member; // 本人退出后又被平台停用

async function joinTeam(email: string, name: string, role: string): Promise<Member> {
  const inv = await post("/v1/team/invites", { name, role }, A.session);
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  const me = await signup(email, name, `${name}工作室`);
  const j = await post("/v1/teams/join", { code: inv.json.code, client: W }, me.session);
  assert.equal(j.status, 200, JSON.stringify(j.json));
  const dev = await enrollFrom(j.json);
  return { aid: j.json.account.aid, email, session: j.json.session_token, personSession: me.session, dev };
}
async function directory(): Promise<DirectoryBody> {
  const r = await A.dev.call("GET", "/v1/directory");
  assert.equal(r.status, 200, r.text);
  const o = openEnvelope<DirectoryBody>(r.json, "kwl-device-directory", publicKeyMap(cp.publicKeys.envelope));
  assert.ok(o.ok);
  return o.ok ? o.body : (null as never);
}
const departedOf = async () => Object.fromEntries(departedMembersOf((await directory()).departed_members).map((d) => [d.uid, d]));
const pause = () => new Promise((r) => setTimeout(r, 5));
const memberOf = async (aid: string) => ((await req("GET", "/v1/firm/members", undefined, S(A.session))).json.members as any[]).find((m) => m.aid === aid);

test("准备：甲开团队，邀请丙丁戊己", async () => {
  A = await signup("a-sr2d@example.cn", "甲律师", "甲工作室");
  assert.equal((await post("/v1/workspace/upgrade", { name: "甲律师事务所" }, A.session)).status, 200);
  M = await joinTeam("m-sr2d@example.cn", "丙律师", "lawyer");
  Q = await joinTeam("q-sr2d@example.cn", "丁律师", "lawyer");
  R = await joinTeam("r-sr2d@example.cn", "戊律师", "assistant");
  P = await joinTeam("p-sr2d@example.cn", "己律师", "lawyer");
});

test("P3a（SR2-P2-3）：停用 → 移出时离开时刻改为移出时刻；移出 → 平台停用、退出 → 被移出，时刻都不变", async () => {
  assert.equal((await post(`/v1/firm/members/${M.aid}/disable`, {}, A.session)).status, 200);
  const d1 = (await departedOf())[M.dev.cert.memberId]!;
  assert.equal(d1.reason, "disabled");
  await pause();
  const t0 = Date.now();
  assert.equal((await post(`/v1/firm/members/${M.aid}/remove`, {}, A.session)).status, 200);
  const d2 = (await departedOf())[M.dev.cert.memberId]!;
  assert.equal(d2.reason, "removed");
  assert.ok(Date.parse(d2.at) >= t0 && Date.parse(d2.at) > Date.parse(d1.at), `30 天从移出起算（${d1.at} → ${d2.at}）`);
  // 移出后又被平台停用：原因变 disabled，时刻不变；记法保留“已移出”
  await pause();
  const dis = await ops("POST", `/v1/ops/accounts/${M.aid}/disable`, { reason: "风控" });
  assert.equal(dis.status, 200, dis.text);
  assert.deepEqual([dis.json.account.disabled_by, dis.json.account.disabled_kind], ["platform", "removed"], "平台停用保留“已移出”的记法");
  const d3 = (await departedOf())[M.dev.cert.memberId]!;
  assert.deepEqual([d3.reason, d3.at], ["disabled", d2.at]);
  // 本人退出、之后又被管理员“移出”：仍记退出，时刻不变
  const lv = await post("/v1/teams/leave", { client: W }, Q.session);
  assert.equal(lv.status, 200, JSON.stringify(lv.json));
  const q1 = (await departedOf())[Q.dev.cert.memberId]!;
  assert.equal(q1.reason, "left");
  await pause();
  assert.equal((await post(`/v1/firm/members/${Q.aid}/remove`, {}, A.session)).status, 200);
  const q2 = (await departedOf())[Q.dev.cert.memberId]!;
  assert.deepEqual([q2.reason, q2.at], ["left", q1.at], "退出的再被移出：仍是退出、时刻不变");
  assert.equal((await memberOf(Q.aid)).disabled_kind, "left");
});

test("L1：本人退出的身份——团队管理员启用 409、运营启用 409；“停用 → 启用”“移出 → 启用”都绕不过", async () => {
  const e1 = await post(`/v1/firm/members/${Q.aid}/enable`, {}, A.session);
  assert.deepEqual([e1.status, e1.json.error.code, e1.json.error.message], [409, "left_requires_invite", "他是自己退出的：请重新邀请他加入"]);
  const e2 = await ops("POST", `/v1/ops/accounts/${Q.aid}/enable`, {});
  assert.deepEqual([e2.status, e2.json.error?.code], [409, "left_requires_invite"], e2.text);
  // 停用一个已退出的成员：记法仍是退出 → 启用照旧 409
  assert.equal((await post(`/v1/firm/members/${Q.aid}/disable`, {}, A.session)).status, 200);
  assert.equal((await memberOf(Q.aid)).disabled_kind, "left");
  assert.equal((await post(`/v1/firm/members/${Q.aid}/enable`, {}, A.session)).json.error.code, "left_requires_invite");
  // （移出 → 启用 已在上一条里移出过）
  assert.equal((await memberOf(Q.aid)).status, "disabled", "始终没有变回在用");
  assert.equal((await departedOf())[Q.dev.cert.memberId]?.reason, "left");
});

test("L2：退出后又被平台停用——平台启用只解除平台停用、回到“已退出”；团队管理员仍不能启用", async () => {
  assert.equal((await post("/v1/teams/leave", { client: W }, P.session)).status, 200);
  const dis = await ops("POST", `/v1/ops/accounts/${P.aid}/disable`, {});
  assert.deepEqual([dis.status, dis.json.account.disabled_kind], [200, "left"]);
  assert.equal((await departedOf())[P.dev.cert.memberId]?.reason, "disabled");
  assert.equal((await post(`/v1/firm/members/${P.aid}/enable`, {}, A.session)).json.error.code, "platform_disabled");
  const en = await ops("POST", `/v1/ops/accounts/${P.aid}/enable`, {});
  assert.equal(en.status, 200, en.text);
  assert.deepEqual([en.json.still_left, en.json.account.status, en.json.account.disabled_by, en.json.account.disabled_kind], [true, "disabled", "team", "left"]);
  assert.equal((await departedOf())[P.dev.cert.memberId]?.reason, "left", "回到“已退出”");
  assert.equal((await post(`/v1/firm/members/${P.aid}/enable`, {}, A.session)).json.error.code, "left_requires_invite");
});

test("L3：重新邀请——本人接受即恢复原来的成员身份（同一账号编号与成员编号），角色按邀请，离开名单撤出", async () => {
  const inv = await post("/v1/team/invites", { name: "丁律师", role: "partner" }, A.session);
  assert.equal(inv.status, 200);
  const j = await post("/v1/teams/join", { code: inv.json.code, client: W }, Q.personSession);
  assert.equal(j.status, 200, JSON.stringify(j.json));
  assert.equal(j.json.account.aid, Q.aid, "恢复原来的成员身份");
  const m = await memberOf(Q.aid);
  assert.deepEqual([m.status, m.disabled_kind, m.role], ["active", null, "partner"]);
  assert.equal((await departedOf())[Q.dev.cert.memberId], undefined, "离开名单撤出");
  // 在用的人再接受邀请照旧 409 already_member
  const inv2 = await post("/v1/team/invites", { name: "丁律师", role: "lawyer" }, A.session);
  assert.equal((await post("/v1/teams/join", { code: inv2.json.code, client: W }, Q.personSession)).json.error.code, "already_member");
});

test("L4：被移出的照旧可启用——团队管理员启用、运营启用（记审计）", async () => {
  assert.equal((await post(`/v1/firm/members/${R.aid}/remove`, {}, A.session)).status, 200);
  assert.equal((await departedOf())[R.dev.cert.memberId]?.reason, "removed");
  const e = await post(`/v1/firm/members/${R.aid}/enable`, {}, A.session);
  assert.deepEqual([e.status, e.json.member.status], [200, "active"]);
  assert.equal((await departedOf())[R.dev.cert.memberId], undefined);
  assert.equal((await post(`/v1/firm/members/${R.aid}/remove`, {}, A.session)).status, 200);
  const o = await ops("POST", `/v1/ops/accounts/${R.aid}/enable`, {});
  assert.deepEqual([o.status, o.json.account.status, o.json.still_left], [200, "active", undefined], o.text);
});

test("P3b：1.8.0 回滚读回——回滚期间发生的“停用 → 移出”（离开名单没被维护），升级回来按这次看到的时刻记", async () => {
  assert.equal((await post(`/v1/firm/members/${R.aid}/disable`, {}, A.session)).status, 200);
  const r1 = (await departedOf())[R.dev.cert.memberId]!;
  assert.equal(r1.reason, "disabled");
  await stop();
  // 模拟 1.8.0 期间被移出：账号状态改了，离开名单（普通对象）原样留着
  const saved = JSON.parse(store.load()!);
  const acc = (saved.accounts as any[]).find((x) => x.aid === R.aid);
  Object.assign(acc, { status: "disabled", disabled_by: "team", disabled_kind: "removed" });
  const t = (saved.tenants as any[]).find((x) => x.tid === A.tid);
  assert.deepEqual(t.departed[R.dev.cert.memberId], { at: r1.at, reason: "disabled" }, "落盘的离开名单是普通对象（1.8.0 原样读回写回）");
  store.save(JSON.stringify(saved));
  await pause();
  const t0 = Date.now();
  await start();
  tokens.clear();
  const r2 = (await departedOf())[R.dev.cert.memberId]!;
  assert.equal(r2.reason, "removed");
  assert.ok(Date.parse(r2.at) >= t0, `升级回来按这次看到的时刻记（${r1.at} → ${r2.at}）`);
});

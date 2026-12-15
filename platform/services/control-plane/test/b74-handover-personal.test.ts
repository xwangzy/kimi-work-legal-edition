/**
 * 第 74 批（V48，D-316、D-317，A6 C-3 / C-4）：交接状态与离所者的个人工作室（控制面）。
 *
 * 一、D-316 交接状态：
 *  H1 /v1/meta.features 含 member_handover；
 *  H2 POST /v1/me/offboarding 与 /v1/team/roster 同一口径：本人会话 + 这台电脑的设备签名（缺签名、网页会话、别人的电脑都不行）；个人空间 403 team_only；
 *  H3 只收两个计数（0～100000 的整数）：多带字段（标题、编号、成员）、负数、字符串一律 400 handover_invalid，什么都不存；
 *  H4 /v1/firm/members 每行带 handover（没上报过为 null；上报过为两个计数与时刻，后一次覆盖前一次）；
 *  H5 移出：计数 > 0 而没带 waive_handover:true → 409 handover_pending（带计数，成员未被移出）；带了 → 移出、审计明细记 handover_waived 与两个计数；
 *     没上报过不拦、应答 handover:null；计数都为 0 不要求放弃；运营代办移出同一口径。
 *
 * 二、D-317 离所者的个人工作室：
 *  S1 /v1/meta.features 含 team_exit_studio；
 *  S2 凭团队邀请注册（没有别的工作空间）的人被移出 → 自动开个人工作室（新租户、自助注册同一套餐与试用口径、律所根待他的电脑首登生成）；
 *     管理员的应答与本所流水里看不到这个工作室；他用原密码、原手机号验证码都能登录并进到工作室；原手机号不能再注册（请直接登录）；
 *  S3 与原团队完全隔离：工作室里读不到团队名单与团队成员、切不回已移出的团队、没有设备与席位；原团队的设备、席位、额度不动；
 *  S4 自己退出团队不再 409 no_other_workspace：开工作室并切到那里；
 *  S5 还有别的工作空间的人被移出：不另开；再移出一次（已有工作室）也不重复开。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceCertificate, type DeviceRole } from "@zr-legal/keys";
import { deviceEnrollProofBytes, enrollProofBytes, firmBundleBytes, openEnvelope, publicKeyMap, signDeviceRequest } from "@zr-legal/firm-trust";
import { accountDeviceId, createAuditLog, createControlPlane, devControlPlaneKeys, UsageBook, type ControlPlane } from "../src/index.ts";
import { devStaffOf, staffEmail, staffToken, call } from "./staff-fixture.ts";

const keys = devControlPlaneKeys({ accountCa: true });
const SECRET = "b74-handover-service-secret-0123456789abcdef";
const PW = "Lawyer2026secure";
let cp: ControlPlane;
let base = "";
const auditLog = createAuditLog();
const dir = mkdtempSync(join(tmpdir(), "kwl-b74handover-"));
/** 同一手机号两次发码要隔 60 秒：用例里把控制面时钟往前拨（设备签名的时间窗是 5 分钟，总共拨不到 3 分钟）。 */
let skew = 0;

before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, auditLog, serviceSecret: SECRET, now: () => Date.now() + skew, usageBook: new UsageBook({ dir: join(dir, "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" }, devStaff: devStaffOf({ op_7401: ["operator"], op_7402: ["sysadmin"] }), sms: { dryRunRevealAll: true } });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});

const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(`${base}${path}`, { method, headers: { ...(raw ? { "content-type": "application/json" } : {}), ...headers }, ...(raw ? { body: raw } : {}) });
  return { status: r.status, json: (await r.json()) as any };
};
const S = (session: string) => ({ "x-kwl-session": session });
const post = (path: string, body: unknown, session?: string) => req("POST", path, body, session ? S(session) : {});
const get = (path: string, session?: string) => req("GET", path, undefined, session ? S(session) : {});
const tokens = new Map<string, string>();
const ops = async (who: string, method: string, path: string, body?: unknown) => {
  if (!tokens.has(who)) tokens.set(who, await staffToken(base, staffEmail(who)));
  return call(base, method, path, body, { authorization: `Bearer ${tokens.get(who)}` });
};

function deviceOf(tid: string, cert: DeviceCertificate, k: ReturnType<typeof generateDeviceKeys>) {
  const callDev = async (method: string, path: string, body?: unknown, session?: string) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const h = signDeviceRequest({ method, path, body: raw, tid, deviceId: cert.deviceId, signPrivateKeyPem: k.signPrivateKeyPem });
    const r = await fetch(`${base}${path}`, { method, headers: { ...h, ...(raw ? { "content-type": "application/json" } : {}), ...(session ? S(session) : {}) }, ...(raw ? { body: raw } : {}) });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text) as any };
  };
  return { k, cert, tid, call: callDev, register: (c: DeviceCertificate = cert, session?: string) => callDev("POST", "/v1/devices/register", { tid, cert: c }, session) };
}
type Dev = ReturnType<typeof deviceOf>;

/** 自助注册个人工作室 → 创始开通 → 登记创始电脑（律所根签发）。 */
async function signup(email: string, name: string, org: string) {
  const reg = await post("/v1/auth/register", { email, password: PW, name, org_name: org, client: { version: "0.13.0", platform: "win32" } });
  assert.equal(reg.status, 200, JSON.stringify(reg.json));
  const onb = reg.json.onboarding;
  const tid = onb.claim.tid as string;
  const dev = await founderDevice(tid, onb, reg.json.session_token);
  return { tid, aid: reg.json.account.aid as string, email, memberId: `usr_${tid.slice(4)}_${onb.member.slug}`, dev, session: reg.json.session_token as string };
}
/** 创始开通（新律所根）并登记创始电脑。 */
async function founderDevice(tid: string, onb: any, session: string): Promise<Dev> {
  const root = generateFirmRoot();
  const recovery = generateFirmRoot();
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  const en = await post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle });
  assert.equal(en.status, 200, JSON.stringify(en.json));
  const k = generateDeviceKeys();
  const deviceId = accountDeviceId(tid.slice(4), onb.member.slug, 1);
  const cert = issueDeviceCertificate(root.privateKeyPem, { certId: `cert_${deviceId}`, memberId: `usr_${tid.slice(4)}_${onb.member.slug}`, deviceId, role: "admin" as DeviceRole, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() });
  const dev = deviceOf(tid, cert, k);
  const r = await dev.register(cert, session);
  assert.equal(r.status, 200, r.text);
  return dev;
}

/** 以一份登录 / 切换应答（needs_device_auto）在新电脑上由账号签发钥直接登记（会话绑上）。 */
async function enrollFrom(r: any): Promise<Dev> {
  assert.equal(r.onboarding.state, "needs_device_auto", JSON.stringify(r.onboarding));
  const k = generateDeviceKeys();
  const deviceId = String(r.onboarding.device_id);
  const proof = sign(null, deviceEnrollProofBytes({ tid: r.onboarding.tid, aid: r.account.aid, sid: r.session.sid, deviceId, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem }), k.signPrivateKeyPem).toString("base64url");
  const e = await post("/v1/auth/devices/enroll", { device_id: deviceId, sign_pub: k.signPublicKeyPem, enc_pub: k.encPublicKeyPem, proof, client: { version: "0.13.0", platform: "darwin" } }, r.session_token);
  assert.equal(e.status, 200, JSON.stringify(e.json));
  const o = openEnvelope<any>(e.json, "kwl-device-enroll", publicKeyMap(cp.publicKeys.envelope));
  assert.ok(o.ok);
  const dev = deviceOf(r.onboarding.tid, (o.ok ? o.body : null).cert, k);
  assert.equal((await dev.register(dev.cert, r.session_token)).status, 200);
  return dev;
}

const W = { version: "0.13.0", platform: "darwin" };
type Admin = Awaited<ReturnType<typeof signup>>;
type Member = { aid: string; email: string; name: string; session: string; dev: Dev };
async function joinTeam(admin: Admin, email: string, name: string, role: string): Promise<Member> {
  const inv = await post("/v1/team/invites", { name, role }, admin.session);
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  const me = await signup(email, name, `${name}工作室`);
  const j = await post("/v1/teams/join", { code: inv.json.code, client: W }, me.session);
  assert.equal(j.status, 200, JSON.stringify(j.json));
  return { aid: j.json.account.aid, email, name, session: j.json.session_token, dev: await enrollFrom(j.json) };
}
const report = (m: { dev: Dev; session: string }, body: unknown) => m.dev.call("POST", "/v1/me/offboarding", body, m.session);
const rowOf = async (admin: Admin, aid: string) => ((await get("/v1/firm/members", admin.session)).json.members as any[]).find((x) => x.aid === aid);

let A: Admin; // 甲：团队管理员
let L: Member; // 乙：上报过、有没交接的事项
let M: Member; // 丙：没上报过
let N: Member; // 丁：上报过、计数都为 0
let O: Member; // 戊：由运营代办移出
let X: Admin; // 个人工作室

test("准备：甲开团队并邀请乙丙丁戊；另有个人工作室", async () => {
  A = await signup("a-b74h@example.cn", "甲律师", "甲工作室");
  assert.equal((await post("/v1/workspace/upgrade", { name: "甲律师事务所" }, A.session)).status, 200);
  L = await joinTeam(A, "l-b74h@example.cn", "乙律师", "lawyer");
  M = await joinTeam(A, "m-b74h@example.cn", "丙律师", "lawyer");
  N = await joinTeam(A, "n-b74h@example.cn", "丁律师", "lawyer");
  O = await joinTeam(A, "o-b74h@example.cn", "戊律师", "lawyer");
  X = await signup("x-b74h@example.cn", "庚律师", "庚工作室");
});

test("H1：/v1/meta.features 含 member_handover", async () => {
  const m = await get("/v1/meta");
  assert.ok(m.json.features.includes("member_handover"), JSON.stringify(m.json.features));
  assert.ok(m.json.features.includes("team_roster"), "旧能力照旧");
});

test("H2 / H3：上报要本人会话 + 本机设备签名；个人空间 403；只收两个计数", async () => {
  const ok = { sole_owner_matters: 2, controller_matters: 1 };
  assert.equal((await post("/v1/me/offboarding", ok, L.session)).status, 401, "缺设备签名");
  assert.equal((await L.dev.call("POST", "/v1/me/offboarding", ok)).status, 401, "缺会话");
  const web = await post("/v1/auth/login", { email: L.email, password: PW, client: { platform: "web" } });
  const sw = await post("/v1/auth/workspaces/switch", { aid: L.aid, client: { platform: "web" } }, web.json.session_token);
  assert.equal(sw.status, 200, JSON.stringify(sw.json));
  assert.equal((await L.dev.call("POST", "/v1/me/offboarding", ok, sw.json.session_token)).status, 401, "网页会话不行");
  const cross = await M.dev.call("POST", "/v1/me/offboarding", ok, L.session);
  assert.deepEqual([cross.status, cross.json.error.code], [403, "session_member_mismatch"], "别人的电脑不行");
  const px = await report(X, ok);
  assert.deepEqual([px.status, px.json.error.code], [403, "team_only"]);
  for (const bad of [
    { sole_owner_matters: 1 },
    { ...ok, titles: ["某合同纠纷"] },
    { ...ok, matter_ids: ["mat_x"] },
    { ...ok, members: ["usr_x"] },
    { sole_owner_matters: -1, controller_matters: 0 },
    { sole_owner_matters: "2", controller_matters: 0 },
    { sole_owner_matters: 1.5, controller_matters: 0 },
    { sole_owner_matters: 100_001, controller_matters: 0 },
  ]) {
    const r = await report(L, bad);
    assert.deepEqual([r.status, r.json.error.code], [400, "handover_invalid"], JSON.stringify(bad));
  }
  assert.equal((await rowOf(A, L.aid)).handover, null, "不合格的什么都不存");
  const r = await report(L, ok);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.handover.sole_owner_matters, r.json.handover.controller_matters], [2, 1]);
  assert.ok(Date.parse(r.json.handover.reported_at) > 0);
});

test("H4：成员行带 handover（没上报过为 null；后一次覆盖前一次；只有计数与时刻）", async () => {
  const l = await rowOf(A, L.aid);
  assert.deepEqual(Object.keys(l.handover).sort(), ["controller_matters", "reported_at", "sole_owner_matters"]);
  assert.equal((await rowOf(A, M.aid)).handover, null, "丙没上报过");
  assert.equal((await report(N, { sole_owner_matters: 3, controller_matters: 0 })).status, 200);
  assert.equal((await report(N, { sole_owner_matters: 0, controller_matters: 0 })).status, 200);
  assert.deepEqual([(await rowOf(A, N.aid)).handover.sole_owner_matters, (await rowOf(A, N.aid)).handover.controller_matters], [0, 0], "后一次覆盖");
});

test("H5：计数 > 0 要勾选放弃交接（审计记明细）；没上报过不拦（handover:null）；计数都为 0 不要求；运营代办同一口径", async () => {
  const r0 = await post(`/v1/firm/members/${L.aid}/remove`, {}, A.session);
  assert.deepEqual([r0.status, r0.json.error.code], [409, "handover_pending"], JSON.stringify(r0.json));
  assert.match(r0.json.error.message, /乙律师的电脑上报他还是 2 个团队共享事项的唯一负责人、管着 1 个事项的同事之间同步：请先请他交接，或勾选“放弃交接”后再移出/);
  assert.deepEqual([r0.json.error.handover?.sole_owner_matters ?? r0.json.handover?.sole_owner_matters], [2], JSON.stringify(r0.json));
  assert.equal((await rowOf(A, L.aid)).status, "active", "没移出");
  assert.equal((await post(`/v1/firm/members/${L.aid}/remove`, { waive_handover: "yes" }, A.session)).status, 409, "只认 true");
  const r1 = await post(`/v1/firm/members/${L.aid}/remove`, { waive_handover: true }, A.session);
  assert.equal(r1.status, 200, JSON.stringify(r1.json));
  assert.deepEqual([r1.json.member.status, r1.json.handover.sole_owner_matters], ["disabled", 2]);
  const au = auditLog.list(A.tid, 0, 1000).filter((x) => x.action === "team.member_remove" && x.target === L.aid);
  assert.equal(au.length, 1);
  assert.deepEqual(au[0]!.detail, { seat_released: 1, invites_revoked: 0, handover_waived: 1 }, "审计只记数字");
  const wv = auditLog.list(A.tid, 0, 1000).filter((x) => x.action === "team.handover_waived" && x.target === L.aid);
  assert.deepEqual(wv.map((x) => [x.actor.kind, x.actor.id, x.detail]), [["account", A.aid, { sole_owner_matters: 2, controller_matters: 1 }]], "放弃交接另记一条：当时的两个计数");
  // 没上报过：不拦，如实回 null
  const r2 = await post(`/v1/firm/members/${M.aid}/remove`, {}, A.session);
  assert.deepEqual([r2.status, r2.json.handover], [200, null], JSON.stringify(r2.json));
  assert.equal(auditLog.list(A.tid, 0, 1000).find((x) => x.action === "team.member_remove" && x.target === M.aid)!.detail?.handover_waived, undefined);
  // 计数都为 0：不要求放弃
  assert.equal((await post(`/v1/firm/members/${N.aid}/remove`, {}, A.session)).status, 200);
  // 运营代办移出：同一口径
  assert.equal((await report(O, { sole_owner_matters: 0, controller_matters: 2 })).status, 200);
  const o0 = await ops("op_7401", "POST", `/v1/ops/tenants/${A.tid}/members/${O.aid}/remove`, {});
  assert.deepEqual([o0.status, o0.json?.error?.code], [409, "handover_pending"], o0.text);
  const o1 = await ops("op_7401", "POST", `/v1/ops/tenants/${A.tid}/members/${O.aid}/remove`, { waive_handover: true });
  assert.equal(o1.status, 200, o1.text);
  const oa = auditLog.list(A.tid, 0, 1000).find((x) => x.action === "team.member_remove" && x.target === O.aid);
  assert.deepEqual([oa!.actor.kind, oa!.detail?.handover_waived], ["ops", 1]);
  const ow = auditLog.list(A.tid, 0, 1000).find((x) => x.action === "team.handover_waived" && x.target === O.aid);
  assert.deepEqual([ow!.actor.kind, ow!.detail], ["ops", { sole_owner_matters: 0, controller_matters: 2 }]);
});

// ───────────────────────── 二、D-317 离所者的个人工作室 ─────────────────────────

/** 凭团队邀请码注册（带手机号：dry-run 验证码）——主账号直接建在这个团队、没有别的工作空间。 */
async function registerByTeamInvite(admin: Admin, email: string, name: string, phone: string) {
  const inv = await post("/v1/team/invites", { name, role: "lawyer" }, admin.session);
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  const sc = await post("/v1/auth/sms/send", { phone, purpose: "register" });
  assert.equal(sc.status, 200, JSON.stringify(sc.json));
  const r = await post("/v1/auth/register", { email, password: PW, name: "自己填的名字", phone, sms_code: sc.json.debug_code, team_invite_code: inv.json.code, client: W });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([r.json.account.tid, r.json.workspaces.length], [admin.tid, 1], "主账号直接建在团队、没有别的工作空间");
  return { aid: r.json.account.aid as string, email, name, phone, session: r.json.session_token as string, dev: await enrollFrom(r.json) };
}
const loginPw = (email: string) => post("/v1/auth/login", { email, password: PW, client: W });

test("S1：/v1/meta.features 含 team_exit_studio", async () => {
  assert.ok((await get("/v1/meta")).json.features.includes("team_exit_studio"));
});

test("S2 / S3：凭团队邀请注册的人被移出 → 自动有个人工作室（原密码、原手机号都能登录）；与原团队完全隔离、管理员看不到", async () => {
  const sm = await ops("op_7402", "PUT", "/v1/ops/registration/sms", { enabled: true, dry_run: true });
  assert.equal(sm.status, 200, sm.text);
  const P = await registerByTeamInvite(A, "p-b74h@example.cn", "辛律师", "13900074201");
  const teamBefore = cp.ops.tenant(A.tid)!;
  const devicesBefore = teamBefore.devices.size;
  const rm = await post(`/v1/firm/members/${P.aid}/remove`, {}, A.session);
  assert.equal(rm.status, 200, JSON.stringify(rm.json));
  assert.equal(rm.json.studio, undefined, "管理员的应答里没有这个人的工作室");
  const studioAcc = [...(cp.ops.account(P.email) ? [cp.ops.account(P.email)!] : [])];
  assert.equal(studioAcc[0]!.aid, P.aid, "主账号仍是团队里那个（已停用）");
  const au = auditLog.list(A.tid, 0, 1000);
  assert.ok(!au.some((x) => x.action === "workspace.exit_studio"), "本所流水不记工作室");
  assert.equal(au.find((x) => x.action === "team.member_remove" && x.target === P.aid)!.detail?.personal_studio, undefined);
  // 原密码登录：进工作室（个人空间、名称“<姓名>的工作室”、新租户），这台电脑要为它新生成律所根
  const li = await loginPw(P.email);
  assert.equal(li.status, 200, JSON.stringify(li.json));
  const sTid = li.json.account.tid as string;
  assert.notEqual(sTid, A.tid);
  assert.deepEqual([li.json.workspace.kind, li.json.workspace.name, li.json.account.role, li.json.onboarding.state], ["personal", "辛律师的工作室", "admin", "needs_founder_setup"], JSON.stringify(li.json.onboarding));
  assert.deepEqual(li.json.workspaces.map((w: any) => [w.kind, w.status, w.disabled_kind ?? null]).sort(), [["personal", "active", null], ["team", "disabled", "removed"]].sort());
  const st = cp.ops.tenant(sTid)!;
  const pol = (await ops("op_7402", "GET", "/v1/ops/registration")).json.policy;
  assert.ok(pol?.trial_plan, JSON.stringify(pol));
  assert.equal(st.root_public_key_pem, null, "新律所根由他的电脑首次登录时生成");
  // 第 74 批 FX2（D-329）：开通方式改记 team_exit（运营单列“离所工作室”）；他从没领过试用、注册开放，所以仍是自助注册同一套餐与试用口径
  assert.deepEqual([st.kind, st.devices.size, st.seatsByUser.size, st.plan, st.seats, st.created_via], ["personal", 0, 0, pol.trial_plan, pol.trial_seats, "team_exit"], "自助注册同一套餐与试用口径；没有设备与席位");
  assert.ok(auditLog.list(sTid, 0, 100).some((x) => x.action === "workspace.exit_studio" && x.actor.kind === "account"), "工作室自己的流水记下来");
  // 原手机号验证码登录
  skew += 61_000;
  const sc = await post("/v1/auth/sms/send", { phone: P.phone, purpose: "login" });
  assert.equal(sc.status, 200, JSON.stringify(sc.json));
  const lp = await post("/v1/auth/login", { phone: P.phone, sms_code: sc.json.debug_code, client: W });
  assert.equal(lp.status, 200, JSON.stringify(lp.json));
  assert.equal(lp.json.account.tid, sTid);
  // 原电脑“只填验证码”重新登录：不在“账号已停用”这一步被拒
  skew += 61_000;
  const rs = await P.dev.call("POST", "/v1/auth/sms/send", { purpose: "login", relogin: true, client: W });
  assert.equal(rs.status, 200, rs.text);
  // 原手机号不能再注册：请直接登录
  const rg = await post("/v1/auth/sms/send", { phone: P.phone, purpose: "register" });
  assert.deepEqual([rg.status, rg.json.error.code], [409, "phone_taken"]);
  // 隔离：工作室里读不到团队名单、团队成员；切不回已移出的团队；原团队的设备、席位不动
  const sess = li.json.session_token as string;
  assert.deepEqual(((await get("/v1/firm/members", sess)).json.members as any[]).map((m) => m.aid), [li.json.account.aid], "只有他自己");
  assert.equal((await post("/v1/auth/workspaces/switch", { aid: P.aid, client: W }, sess)).status, 404);
  assert.equal((await post("/v1/team/invites", { name: "某", role: "lawyer" }, sess)).json.error.code, "upgrade_required");
  assert.equal(cp.ops.tenant(A.tid)!.devices.size, devicesBefore, "原团队的设备记录不动");
  assert.ok(cp.ops.tenant(A.tid)!.seatsByUser.get(P.dev.cert.memberId)?.revoked_at, "原团队的席位已释放");
  assert.ok(![...st.devices.values()].some((d) => d.cert.memberId === P.dev.cert.memberId), "原团队的电脑不进工作室");
});

test("S4：凭团队邀请注册的人自己退出团队——不再 409，开个人工作室并切到那里", async () => {
  const Q = await registerByTeamInvite(A, "q-b74h@example.cn", "壬律师", "13900074202");
  const lv = await post("/v1/teams/leave", { client: W }, Q.session);
  assert.equal(lv.status, 200, JSON.stringify(lv.json));
  assert.deepEqual([lv.json.workspace.kind, lv.json.workspace.name, lv.json.onboarding.state], ["personal", "壬律师的工作室", "needs_founder_setup"]);
  assert.notEqual(lv.json.account.tid, A.tid);
  assert.equal(lv.json.workspaces.find((w: any) => w.aid === Q.aid)?.disabled_kind, "left");
  assert.ok(auditLog.list(lv.json.account.tid, 0, 100).some((x) => x.action === "workspace.exit_studio"));
  assert.ok(auditLog.list(A.tid, 0, 1000).some((x) => x.action === "team.leave" && x.target === Q.aid));
});

test("S5：还有别的工作空间的人被移出不另开；已有工作室的再移出一次也不重复开", async () => {
  // 乙（L）注册时有自己的工作室、在 H5 已被移出：仍只有两个工作空间
  const ll = await loginPw(L.email);
  assert.equal(ll.status, 200);
  assert.equal(ll.json.workspaces.length, 2, JSON.stringify(ll.json.workspaces.map((w: any) => w.name)));
  // 辛：重新启用后再移出——已有工作室，不重复开
  const P = cp.ops.account("p-b74h@example.cn")!;
  assert.equal((await post(`/v1/firm/members/${P.aid}/enable`, {}, A.session)).status, 200);
  const n0 = [...((await loginPw(P.email!)).json.workspaces as any[])].length;
  assert.equal((await post(`/v1/firm/members/${P.aid}/remove`, {}, A.session)).status, 200);
  const after = (await loginPw(P.email!)).json.workspaces as any[];
  assert.deepEqual([n0, after.length, after.filter((w) => w.kind === "personal").length], [2, 2, 1]);
});

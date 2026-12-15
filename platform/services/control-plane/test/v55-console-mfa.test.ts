/**
 * V55 G0①：平台人员与团队管理员（含风控）登录网页控制台必须过第二因素。首次登录引导绑定；动态码一次一用；恢复码只用一次、只存摘要；
 * 连错 5 次这次登录作废、累计连错锁定；丢失由另一位管理员重置；律师日常桌面登录与个人工作室不受影响。名称均为虚构。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { world, err, PW, type Team } from "./v55-world.ts";
import { staffEmail, STAFF_PW } from "./staff-fixture.ts";

let x: Awaited<ReturnType<typeof world>>;
let T: Team;
before(async () => {
  x = await world();
  T = await x.team("甲律师事务所", [["p", "林合伙", "partner"], ["a2", "周管理", "admin"], ["l", "陈律师", "lawyer"]]);
});
after(() => x.stop());
const login = (email: string, password: string, platform = "web") => x.req("POST", "/v1/auth/login", { email, password, client: platform === "web" ? { platform } : { platform, version: "0.19.0" } });

test("平台人员：密码对也只得受限会话——只能绑定；绑定后得完整会话与 10 个恢复码；下次登录要动态码", async () => {
  const email = staffEmail("op_9001");
  const a = await login(email, STAFF_PW);
  assert.deepEqual([a.status, a.json.session.restricted], [200, "mfa_enroll"]);
  const tok = a.json.session_token;
  for (const [m, p] of [["GET", "/v1/ops/tenants"], ["GET", "/v1/ops/staff"], ["POST", "/v1/ops/staff"]] as const) assert.deepEqual(err(await x.as(tok, m, p, m === "POST" ? {} : undefined)), [403, "mfa_enroll_required"], p);
  assert.deepEqual(err(await x.as(tok, "POST", "/v1/auth/mfa/totp/enable", { code: "000000" })), [409, "mfa_setup_required"]);
  const s = await x.as(tok, "POST", "/v1/auth/mfa/totp/setup", {});
  assert.match(s.json.otpauth_uri, /^otpauth:\/\/totp\//);
  assert.deepEqual(err(await x.as(tok, "POST", "/v1/auth/mfa/totp/enable", { code: "000000" })), [401, "mfa_code_invalid"]);
  const c1 = x.code(s.json.secret);
  const e = await x.as(tok, "POST", "/v1/auth/mfa/totp/enable", { code: c1 });
  assert.equal(e.json.recovery_codes.length, 10);
  assert.equal((await x.as(tok, "GET", "/v1/ops/tenants")).status, 200);
  // 再登录：先密码后动态码；刚用过的码不能再用
  const b = await login(email, STAFF_PW);
  assert.equal(b.json.session.restricted, "mfa_verify");
  assert.equal("recovery_codes" in b.json, false);
  assert.deepEqual(err(await x.as(b.json.session_token, "GET", "/v1/ops/tenants")), [403, "mfa_required"]);
  const re = await x.as(b.json.session_token, "POST", "/v1/auth/mfa/verify", { code: c1 });
  assert.deepEqual([...err(re), re.json.error.attempts_left], [401, "mfa_code_invalid", 4]);
  assert.equal((await x.as(b.json.session_token, "POST", "/v1/auth/mfa/verify", { code: x.code(s.json.secret) })).json.method, "totp");
  assert.equal((await x.as(b.json.session_token, "GET", "/v1/ops/tenants")).status, 200);
  // 恢复码：能用一次，第二次不行
  const c = await login(email, STAFF_PW);
  const rc = e.json.recovery_codes[0];
  const v = await x.as(c.json.session_token, "POST", "/v1/auth/mfa/verify", { code: rc });
  assert.deepEqual([v.json.method, v.json.mfa.recovery_left], ["recovery", 9]);
  const d = await login(email, STAFF_PW);
  assert.deepEqual(err(await x.as(d.json.session_token, "POST", "/v1/auth/mfa/verify", { code: rc })), [401, "mfa_code_invalid"]);
  x.secrets.set(email, s.json.secret);
  // 落库：密钥加密、恢复码只有摘要
  const dump = JSON.stringify(x.cp.ops.staff(email));
  assert.ok(!dump.includes(s.json.secret) && !e.json.recovery_codes.some((k: string) => dump.includes(k) || dump.includes(k.replace(/-/g, ""))));
});

test("连错 5 次：这次登录作废，要重新输密码；重新登录用对的码照常", async () => {
  const email = staffEmail("op_9001");
  const a = await login(email, STAFF_PW);
  let last: any;
  for (let i = 0; i < 5; i++) last = await x.as(a.json.session_token, "POST", "/v1/auth/mfa/verify", { code: "123456" });
  assert.deepEqual(err(last), [401, "mfa_session_ended"]);
  assert.equal((await x.as(a.json.session_token, "POST", "/v1/auth/mfa/verify", { code: x.code(x.secrets.get(email)!) })).status, 401);
  assert.equal(typeof (await x.web(email, STAFF_PW)), "string", "重新登录用对的码照常");
});

test("平台人员丢了手机：本人不能重置自己；没有人员管理权限的不能重置别人；另一位系统管理员复核后重置，旧会话作废、须重新绑定", async () => {
  const t1 = await x.staff("op_9001");
  const t2 = await x.staff("op_9002");
  const op = await x.staff("op_9003");
  const list = await x.as(t2, "GET", "/v1/ops/staff");
  const of = (who: string) => list.json.staff.find((s: any) => s.email === staffEmail(who)).aid;
  assert.equal((await x.as(t1, "POST", `/v1/ops/staff/${of("op_9001")}/reset-mfa`, {})).status >= 400, true);
  assert.deepEqual(err(await x.as(op, "POST", `/v1/ops/staff/${of("op_9001")}/reset-mfa`, {}))[0], 403);
  const r = await x.as(t2, "POST", `/v1/ops/staff/${of("op_9001")}/reset-mfa`, {});
  assert.equal(r.status, 200, r.text);
  assert.equal((await x.as(t1, "GET", "/v1/ops/tenants")).status, 401);
  assert.equal((await login(staffEmail("op_9001"), STAFF_PW)).json.session.restricted, "mfa_enroll");
});

test("团队管理员：网页要两步验证；合伙人、律师的网页登录与所有人的桌面登录不要；个人工作室不要", async () => {
  const a = await login(T.admin.email, PW);
  assert.equal(a.json.session.restricted, "mfa_enroll");
  assert.deepEqual(Object.keys(a.json).includes("workspaces"), false, "没过第二因素不给本所信息");
  for (const [m, p] of [["GET", "/v1/firm/members"], ["GET", "/v1/firm/governance"], ["GET", "/v1/me/usage"], ["POST", "/v1/team/invites"]] as const) assert.equal(err(await x.as(a.json.session_token, m, p, m === "POST" ? { name: "某", role: "lawyer" } : undefined))[1], "mfa_enroll_required", p);
  for (const k of ["p", "l"]) assert.equal((await login(T.m[k]!.email, PW)).json.session.restricted, undefined, k);
  const desk = await login(T.admin.email, PW, "win32");
  assert.deepEqual([desk.status, desk.json.session.restricted], [200, undefined]);
  // 自称“桌面登录”绕不过去：没绑在本所电脑上的会话不能管理本所
  assert.deepEqual(err(await x.as(desk.json.session_token, "POST", `/v1/firm/members/${T.m.l!.aid}/disable`, {})), [403, "mfa_required"]);
  assert.deepEqual(err(await x.as(desk.json.session_token, "GET", "/v1/firm/governance")), [403, "mfa_required"]);
  const s = await x.solo("个人律师", "个人工作室");
  const me = await login(s.me.email, PW);
  assert.deepEqual([me.json.session.restricted, (await x.as(me.json.session_token, "GET", "/v1/me/usage")).status], [undefined, 200]);
  assert.deepEqual(err(await x.as(me.json.session_token, "POST", "/v1/auth/mfa/totp/setup", {})), [403, "mfa_not_needed"]);
});

test("团队管理员丢了手机：须另一位管理员复核后重置；别家的管理员看不到这个人；有别的管理员时客服不能代办", async () => {
  const t1 = await x.web(T.admin.email);
  const t2 = await x.web(T.m.a2!.email);
  assert.equal((await x.as(t1, "POST", `/v1/firm/members/${T.admin.aid}/reset-mfa`, {})).status >= 400, true, "不能重置自己");
  const other = await x.team("别家律师事务所", []);
  const ot = await x.web(other.admin.email);
  assert.equal((await x.as(ot, "POST", `/v1/firm/members/${T.admin.aid}/reset-mfa`, {})).status, 404, "跨租户");
  const sys = await x.staff("op_9002");
  assert.deepEqual(err(await x.as(sys, "POST", `/v1/ops/accounts/${T.admin.aid}/reset-mfa`, {})), [409, "team_admin_available"]);
  const r = await x.as(t2, "POST", `/v1/firm/members/${T.admin.aid}/reset-mfa`, {});
  assert.equal(r.status, 200, r.text);
  assert.equal((await x.as(t1, "GET", "/v1/firm/members")).status, 401, "他的网页登录全部作废");
  assert.equal((await login(T.admin.email, PW)).json.session.restricted, "mfa_enroll");
  assert.ok((await x.notices(T.admin)).some((n) => n.kind.startsWith("mfa_")), "通知本人");
  assert.ok(x.audit(T.tid).some((r) => /mfa_reset|reset_mfa/.test(r.action) && r.target === T.admin.aid), "本所审计有记录");
  // 唯一的管理员：客服可以
  assert.equal((await x.as(sys, "POST", `/v1/ops/accounts/${other.admin.aid}/reset-mfa`, {})).status, 200);
});

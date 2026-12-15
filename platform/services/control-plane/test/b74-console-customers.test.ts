/**
 * 第 74 批（V48，工作线戊，A9 §5）：控制台“客户”页的只读聚合 GET /v1/ops/customers。
 * - 一行 = 一家客户：在 GET /v1/ops/tenants 那一行之上加版本（个人版 / 团队版 / 律所版）、负责人、待批准电脑、未占席、锁定成员、可用开通码、要处理的事；
 * - 要处理的事的口径（ops-customers.ts 纯函数）：运营开通没发码 / 码已发待开通 / 自助注册未登录过（只提示）/ 席位不够 / 电脑待批准 / 告警 / 暂停 / 30 天内到期 / 已到期 / 锁定；
 * - 权限：tenant.read 可读；没有 account.read 不给负责人（hidden 写 accounts），没有 billing.read 不给金额（hidden 写 billing）；
 * - 只读：读一次不改客户状态。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createControlPlane, devControlPlaneKeys, type ControlPlane } from "../src/index.ts";
import { customerNeeds, needsSummary, editionOf } from "../src/ops-customers.ts";
import { call, devStaffOf, staffClient } from "./staff-fixture.ts";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
/** 浏览器模块（控制台，纯 JS）：按路径动态导入 */
const mod = async (rel: string): Promise<any> => import(pathToFileURL(join(root, rel)).href);

let cp: ControlPlane;
let base = "";
const ops = staffClient(() => base);
before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys: devControlPlaneKeys(), serviceSecret: "b74-console-customers-secret-000", devStaff: devStaffOf({ op_7401: ["operator"], op_7402: ["finance"], op_7403: ["support"], op_7404: ["issuer"] }), opsAccessLog: () => {} });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});
const ok = <T extends { status: number; text: string }>(r: T, what: string) => (assert.equal(r.status, 200, `${what}：${r.text}`), r);
const rowOf = (list: { customers: { tid: string }[] }, tid: string) => list.customers.find((c) => c.tid === tid) as any;
const codes = (row: { needs: { code: string }[] }) => row.needs.map((n) => n.code);

test("律所版 / 团队版 / 个人版分得清；运营开通还没发码 → 要发开通码；发码后 → 等负责人开通", async () => {
  ok(await ops("op_7401", "POST", "/v1/ops/tenants", { tid: "ten_b74firm", name: "七四律师事务所", seats: 8, edition: "firm", plan: "pro" }), "开通律所版");
  ok(await ops("op_7401", "POST", "/v1/ops/tenants", { tid: "ten_b74team", name: "七四律师团队", seats: 1, edition: "team" }), "开通团队版");
  ok(await ops("op_7401", "POST", "/v1/ops/tenants", { tid: "ten_b74solo", name: "某律师", seats: 1, edition: "team" }), "开通（当作个人版）");
  Object.assign(cp.ops.tenant("ten_b74solo")!, { personal: true, kind: "personal", created_via: "self" });
  let list = ok(await ops("op_7401", "GET", "/v1/ops/customers"), "客户聚合").json;
  assert.deepEqual([rowOf(list, "ten_b74firm").edition_kind, rowOf(list, "ten_b74firm").edition_label], ["firm", "律所版"]);
  assert.deepEqual([rowOf(list, "ten_b74team").edition_kind, rowOf(list, "ten_b74team").edition_label], ["team", "团队版"]);
  assert.deepEqual([rowOf(list, "ten_b74solo").edition_kind, rowOf(list, "ten_b74solo").edition_label], ["personal", "个人版"]);
  assert.ok(codes(rowOf(list, "ten_b74firm")).includes("activation_code_missing"), "运营开通、没有开通码：要开通专员发码");
  assert.ok(codes(rowOf(list, "ten_b74solo")).includes("first_login_pending"), "自助注册的个人版还没在电脑上登录过：只作提示");
  assert.ok(!codes(rowOf(list, "ten_b74solo")).includes("activation_code_missing"), "个人版不要开通码");
  assert.deepEqual(list.summary.by_edition, { personal: 1, team: 1, firm: 1 });
  assert.equal(list.summary.needs.activation, 2, "两家运营开通的都待开通");
  assert.equal(list.summary.needs.first_login, 1);
  ok(await ops("op_7404", "POST", "/v1/ops/tenants/ten_b74firm/activation-codes", {}), "开通专员发码");
  list = ok(await ops("op_7401", "GET", "/v1/ops/customers"), "发码后").json;
  const firm = rowOf(list, "ten_b74firm");
  assert.equal(firm.founder_codes_open, 1);
  assert.deepEqual(firm.needs.filter((n: { code: string }) => n.code.startsWith("activation")), [{ code: "activation_pending", level: "info", count: 1 }]);
  // 与客户列表同一行：GET /v1/ops/tenants 有的字段这里都有
  const plain = ok(await ops("op_7401", "GET", "/v1/ops/tenants"), "客户列表").json.tenants.find((t: { tid: string }) => t.tid === "ten_b74firm");
  for (const k of Object.keys(plain)) assert.ok(k in firm, `聚合行缺 ${k}`);
});

test("席位不够：有效成员占不到席位且没有空席；负责人取第一位有效管理员；锁定成员计数；读一次不改状态", async () => {
  const t = cp.ops.tenant("ten_b74team")!;
  // 用例直接把这家定为已开通（律所根已登记），以便按运营接口加普通成员
  t.root_public_key_pem = "-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----\n";
  const admin = ok(await ops("op_7401", "POST", "/v1/ops/accounts", { tid: "ten_b74team", email: "lead@b74team.example", name: "带头人", role: "admin" }), "管理员").json.account.aid;
  const lawyer = ok(await ops("op_7401", "POST", "/v1/ops/accounts", { tid: "ten_b74team", email: "l1@b74team.example", name: "律师甲", role: "lawyer" }), "律师").json.account.aid;
  ok(await ops("op_7401", "POST", `/v1/ops/tenants/ten_b74team/seats/${admin}/assign`), "管理员占席");
  const before = JSON.stringify({ seats: t.seats, kind: t.kind, plan: t.plan, personal: t.personal });
  let row = rowOf(ok(await ops("op_7401", "GET", "/v1/ops/customers"), "聚合").json, "ten_b74team");
  assert.equal(row.unseated, 1);
  assert.deepEqual(row.needs.find((n: { code: string }) => n.code === "seats_short"), { code: "seats_short", level: "warn", count: 1 }, "1 席已用完，律师甲用不了 AI");
  assert.deepEqual([row.contact.name, row.contact.aid, row.admins], ["带头人", admin, 1]);
  assert.equal(JSON.stringify({ seats: t.seats, kind: t.kind, plan: t.plan, personal: t.personal }), before, "只读");
  // 扩到 2 席：有空席时第一次用 AI 自动占用，不算“席位不够”
  ok(await ops("op_7401", "POST", "/v1/ops/tenants/ten_b74team/plan", { seats: 2 }), "加席位");
  row = rowOf(ok(await ops("op_7401", "GET", "/v1/ops/customers"), "加席位后").json, "ten_b74team");
  assert.ok(!codes(row).includes("seats_short"));
  // 锁定：律师甲连续输错密码
  const acc = cp.ops.account("l1@b74team.example")!;
  acc.failed = { count: 9, first_at: new Date().toISOString(), locked_until: new Date(Date.now() + 600_000).toISOString() };
  row = rowOf(ok(await ops("op_7401", "GET", "/v1/ops/customers"), "锁定后").json, "ten_b74team");
  assert.equal(row.locked_members, 1);
  assert.ok(codes(row).includes("members_locked"));
  assert.ok(lawyer);
});

test("权限裁剪：财务看不到负责人（hidden: accounts），客服看不到金额（hidden: billing）；没登录 401", async () => {
  const fin = ok(await ops("op_7402", "GET", "/v1/ops/customers"), "财务").json;
  assert.ok(fin.hidden.includes("accounts"));
  for (const c of fin.customers) assert.equal(c.contact, null, "财务不该拿到负责人姓名与手机号");
  assert.ok("value_cny" in rowOf(fin, "ten_b74team"), "财务有金额");
  const sup = ok(await ops("op_7403", "GET", "/v1/ops/customers"), "客服").json;
  assert.ok(sup.hidden.includes("billing"));
  for (const c of sup.customers) assert.ok(!("value_cny" in c) && !("cost_cny" in c), "客服不该拿到金额");
  assert.ok(rowOf(sup, "ten_b74team").contact, "客服有 account.read：给负责人");
  assert.equal((await call(base, "GET", "/v1/ops/customers")).status, 401);
});

test("纯函数口径：暂停 / 30 天内到期 / 已到期 / 终止 / 电脑待批准 / 告警；汇总按客户家数", () => {
  const now = Date.parse("2026-11-28T00:00:00Z");
  const f = { kind: "team" as const, status: "active" as const, created_via: "ops", paused: null, alerts_open: 0, subscription_until: "2027-11-28T00:00:00Z", seats: 5, seats_used: 2, member_count: 2, pending_joins: 0, locked_members: 0, founder_codes_open: 0 };
  assert.deepEqual(customerNeeds(f, now), [], "健康的客户没有要处理的事");
  assert.deepEqual(customerNeeds({ ...f, paused: "allowance" }, now).map((n) => [n.code, n.level]), [["paused", "danger"]]);
  assert.deepEqual(customerNeeds({ ...f, subscription_until: "2026-12-10T00:00:00Z" }, now), [{ code: "expiring", level: "info", count: 12 }]);
  assert.deepEqual(customerNeeds({ ...f, status: "expired", subscription_until: "2026-11-20T00:00:00Z" }, now).map((n) => n.code), ["expired"]);
  assert.deepEqual(customerNeeds({ ...f, status: "terminated", paused: "cap", alerts_open: 3 }, now), [], "已终止的客户不再列待办");
  assert.deepEqual(customerNeeds({ ...f, pending_joins: 2, alerts_open: 1 }, now).map((n) => [n.code, n.count]), [["devices_pending", 2], ["alerts_open", 1]]);
  assert.deepEqual(customerNeeds({ ...f, kind: "personal", member_count: 3, seats_used: 0, seats: 0 }, now), [], "个人版不讲席位");
  assert.deepEqual([editionOf("personal", "firm"), editionOf("team", "firm"), editionOf("team", "team"), editionOf("team", undefined)], ["personal", "firm", "team", "team"]);
  const s = needsSummary([{ needs: customerNeeds({ ...f, pending_joins: 1, alerts_open: 2 }, now) }, { needs: customerNeeds({ ...f, pending_joins: 3 }, now) }, { needs: [] }]);
  assert.deepEqual([s.devices, s.alerts, s.paused], [2, 1, 0]);
});

test("控制台与控制面同一口径：apps/console/domain.js 的 needsFrom 与 ops-customers.ts 的 customerNeeds 逐条一致（详情页与旧云端降级都靠它）", async () => {
  const { needsFrom } = await mod("apps/console/domain.js");
  const now = Date.parse("2026-11-28T00:00:00Z");
  const base = { kind: "team" as const, status: "active" as const, created_via: "ops", paused: null as unknown, alerts_open: 0, subscription_until: "2027-11-28T00:00:00Z", seats: 3, seats_used: 3, member_count: 3, pending_joins: 0, locked_members: 0, founder_codes_open: 0 };
  const cases = [
    base,
    { ...base, status: "pending" as const },
    { ...base, status: "pending" as const, founder_codes_open: 2 },
    { ...base, status: "pending" as const, created_via: "self" },
    { ...base, kind: "personal" as const, status: "pending" as const, created_via: "self", seats: 1, seats_used: 0, member_count: 1 },
    { ...base, member_count: 5, alerts_open: 2, pending_joins: 1, locked_members: 1 },
    { ...base, paused: "allowance", subscription_until: "2026-12-03T00:00:00Z" },
    { ...base, status: "expired" as const, subscription_until: "2026-11-01T00:00:00Z" },
    { ...base, status: "terminated" as const, paused: "cap" },
  ];
  for (const f of cases) assert.deepEqual(needsFrom(f, now), customerNeeds(f, now), JSON.stringify(f));
  // 团队版负责人没在电脑上登录过：算要处理（成员电脑在这之前登录不了）；个人版只作提示
  assert.deepEqual(customerNeeds({ ...base, status: "pending", created_via: "self" }, now)[0], { code: "first_login_pending", level: "warn", count: null });
  assert.equal(customerNeeds({ ...base, kind: "personal", status: "pending", created_via: "self" }, now)[0]!.level, "info");
  assert.equal(needsSummary([{ needs: customerNeeds({ ...base, status: "pending", created_via: "self" }, now) }, { needs: customerNeeds({ ...base, kind: "personal", status: "pending", created_via: "self" }, now) }]).activation, 1, "只有团队版的计入“待开通”");
});

test("评审 R4：终止订阅时一并作废没用过的创始开通码（每张一条审计）；终止后的客户不再列“待开通”", async () => {
  ok(await ops("op_7401", "POST", "/v1/ops/tenants", { tid: "ten_b74term", name: "七四终止团队", seats: 2, edition: "team" }), "开通");
  ok(await ops("op_7404", "POST", "/v1/ops/tenants/ten_b74term/activation-codes", {}), "发码 1");
  ok(await ops("op_7404", "POST", "/v1/ops/tenants/ten_b74term/activation-codes", {}), "发码 2");
  let row = rowOf(ok(await ops("op_7401", "GET", "/v1/ops/customers"), "终止前").json, "ten_b74term");
  assert.equal(row.founder_codes_open, 2);
  const r = ok(await ops("op_7401", "POST", "/v1/ops/tenants/ten_b74term/terminate"), "终止").json;
  assert.equal(r.activation_codes_revoked, 2);
  const d = ok(await ops("op_7401", "GET", "/v1/ops/tenants/ten_b74term"), "详情").json;
  assert.deepEqual(d.activation_codes.map((a: { status: string }) => a.status), ["revoked", "revoked"], "两张码都作废");
  row = rowOf(ok(await ops("op_7401", "GET", "/v1/ops/customers"), "终止后").json, "ten_b74term");
  assert.equal(row.founder_codes_open, 0);
  assert.equal(row.status, "terminated");
  assert.deepEqual(row.needs, [], "已终止的客户没有待办");
  const audit = ok(await ops("op_7401", "GET", "/v1/ops/tenants/ten_b74term/audit"), "审计").json.records.map((x: { action: string }) => x.action);
  assert.equal(audit.filter((a: string) => a === "activation.revoke").length, 2);
  assert.ok(audit.includes("license.terminate"));
});

test("验收 B QB-6：运营可取消自己代设的上限（危险操作、记审计）；律所自己设的上限运营不能取消", async () => {
  ok(await ops("op_7401", "POST", "/v1/ops/tenants", { tid: "ten_b74cap", name: "七四上限团队", seats: 2, edition: "team" }), "开通");
  // 运营代设 80%
  ok(await ops("op_7401", "POST", "/v1/ops/tenants/ten_b74cap/cap", { cap_pct: 80 }), "代设上限");
  assert.equal(cp.ops.tenant("ten_b74cap")!.quota.cap_pct, 80);
  // 原有规则不变：经 /cap 传 null 仍被拒（取消走专门的清除路由）
  assert.equal((await ops("op_7401", "POST", "/v1/ops/tenants/ten_b74cap/cap", { cap_pct: null })).status, 409);
  // 财务没有 quota.cap
  assert.equal((await ops("op_7402", "POST", "/v1/ops/tenants/ten_b74cap/cap/clear")).status, 403);
  const r = ok(await ops("op_7401", "POST", "/v1/ops/tenants/ten_b74cap/cap/clear"), "取消上限").json;
  assert.deepEqual([r.ok, r.cap_pct], [true, null]);
  assert.equal(cp.ops.tenant("ten_b74cap")!.quota.cap_pct, null);
  const audit = ok(await ops("op_7401", "GET", "/v1/ops/tenants/ten_b74cap/audit"), "审计").json.records.filter((x: { action: string }) => x.action === "quota.cap_set");
  assert.deepEqual(audit.at(-1)?.detail, { uncapped: 1 }, "审计记“不设上限”");
  // 律所自己设的上限：运营不能取消
  Object.assign(cp.ops.tenant("ten_b74cap")!.quota, { cap_pct: 60, cap_set_by: "account:acc_somefirmadmin00", cap_set_at: new Date().toISOString() });
  const no = await ops("op_7401", "POST", "/v1/ops/tenants/ten_b74cap/cap/clear");
  assert.deepEqual([no.status, no.json?.error?.code], [409, "cap_set_by_firm"]);
  assert.equal(cp.ops.tenant("ten_b74cap")!.quota.cap_pct, 60);
  // 客户详情的用量里给出谁设的（控制台据此决定给不给“取消上限”）
  ok(await ops("op_7401", "POST", "/v1/ops/tenants/ten_b74cap/cap", { cap_pct: 50 }), "运营再调低");
  const u = ok(await ops("op_7401", "GET", "/v1/ops/tenants/ten_b74cap"), "详情").json.usage;
  assert.match(String(u.cap_set_by), /^stf_/, "运营代设：cap_set_by 是平台人员编号");
});

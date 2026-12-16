/**
 * V55 控制台界面：用极简 DOM 把页面真的渲染一遍，数据来自真实控制面（不造应答）。
 * 完整点击流程（绑定 → 任命 → 确认 → 停用 → 导出 → 上游复核）另用真实浏览器走过，这里守住各角色看到什么、按钮给谁。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FakeEl } from "./fake-dom.ts";
import { world, type Team } from "./v55-world.ts";
import { AUDIT_ACTION_TEXT } from "../src/audit-labels.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const mod = async (rel: string): Promise<any> => import(pathToFileURL(join(root, rel)).href);
const g = globalThis as any;
const realFetch = globalThis.fetch;
let x: Awaited<ReturnType<typeof world>>;
let T: Team;
const token: Record<string, string> = {};
const settle = async () => {
  for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 8));
};
/** 以某个会话渲染一页，返回页面元素 */
async function show(t: string, page: string, params: Record<string, string> = {}, ctxOver: Record<string, unknown> = {}) {
  const api = await mod("apps/console/api.js");
  await api.loadConfig();
  api.saveSession(t, { kind: "web" });
  const me = await api.get("/v1/auth/me");
  const { ctx } = await mod("apps/console/domain.js");
  Object.assign(ctx, { kind: me.kind, me, firmRole: me.kind === "member" ? (me.firm?.role ?? me.account?.role ?? null) : null, risk: !!me.risk, operatorId: me.account?.aid ?? "", operatorEmail: me.account?.email ?? "", perms: new Set(me.account?.perms ?? []), ...ctxOver });
  const el = new FakeEl("div");
  const [section, name] = page.split("/");
  const file = section === "ops" ? name : `${section}-${name}`;
  (await mod(`apps/console/pages/${file}.js`)).render(el, { section, page: name, params });
  await settle();
  assert.doesNotMatch(el.textContent, /is not defined|读不出来|读取失败|undefined|\[object|^null|null(?=正在|共|没有|事项)/, `${page} 有渲染错误：${el.textContent.slice(0, 200)}`);
  return el;
}
const buttons = (el: any): string[] => el.querySelectorAll("button").map((b: any) => b.textContent);

before(async () => {
  x = await world();
  T = await x.team("甲律师事务所", [["p", "林合伙", "partner"], ["r", "沈质控", "lawyer"], ["l", "陈律师", "lawyer"]]);
  g.fetch = async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("config.json")) return new Response(JSON.stringify({ control_plane_base: "https://cp.test", deployment: "test", label: "测试" }), { status: 200, headers: { "content-type": "application/json" } });
    return realFetch(u.replace("https://cp.test", x.base), init);
  };
  token.admin = await x.web(T.admin.email);
  token.partner = await x.web(T.m.p!.email);
});
after(async () => {
  g.fetch = realFetch;
  await x.stop();
});

test("风控与审计：没有风控时写明后果；提名后提名人只能撤回，另一位合伙人能确认；任命后写出任命人与确认人", async () => {
  const a = await show(token.admin!, "firm/governance");
  assert.match(a.textContent, /还没有风控。没有风控时，团队事项不能删除，也不能解除保全/);
  assert.ok(buttons(a).some((b) => b.includes("任命风控")));
  const pr = await x.as(token.admin!, "POST", "/v1/firm/risk/proposals", { uid: T.m.r!.uid, action: "appoint" });
  assert.equal(pr.status, 200, pr.text);
  const mine = await show(token.admin!, "firm/governance");
  assert.match(mine.textContent, /提名沈质控担任风控/);
  assert.ok(buttons(mine).includes("撤回") && !buttons(mine).includes("确认"), "提名人不能自己确认");
  const p = await show(token.partner!, "firm/governance");
  assert.ok(buttons(p).includes("确认") && !buttons(p).includes("撤回"));
  assert.equal((await x.as(token.partner!, "POST", `/v1/firm/risk/proposals/${pr.json.proposal.id}/confirm`, {})).status, 200);
  const done = await show(token.admin!, "firm/governance");
  assert.match(done.textContent, /沈质控甲律师事务所管理员林合伙/, "姓名、任命人、确认人");
  token.risk = await x.web(T.m.r!.email);
});

test("删除确认：风控（普通律师）能看到申请并确认；管理员只看得到状态，没有确认按钮；普通律师整页看不到", async () => {
  const ask = await T.m.l!.dev.call("POST", "/v1/matter-confirmations", { action: "delete", matter_id: `mat_${randomUUID()}`, owners: [T.m.l!.uid], reason: "early" });
  assert.equal(ask.status, 200, ask.text);
  const r = await show(token.risk!, "firm/governance");
  assert.match(r.textContent, /删除事项.*提前删除.*陈律师/s);
  assert.ok(buttons(r).includes("确认…") && buttons(r).includes("不同意"));
  const a = await show(token.admin!, "firm/governance");
  assert.match(a.textContent, /待确认/);
  assert.ok(!buttons(a).includes("确认…") && !buttons(a).includes("不同意"), "管理员不是风控，不能确认");
  const lawyer = await x.web(T.m.l!.email);
  const l = new FakeEl("div");
  const api = await mod("apps/console/api.js");
  api.saveSession(lawyer, { kind: "web" });
  (await mod("apps/console/pages/firm-governance.js")).render(l, { section: "firm", page: "governance", params: {} });
  await settle();
  assert.match(l.textContent, /没有权限/);
});

test("设置与审计导出：管理员能改，合伙人只能看；四项设置都在；导出给 Excel、CSV、核对用三种", async () => {
  const a = await show(token.admin!, "firm/governance", { tab: "settings" });
  for (const w of ["使用统计", "通用办公", "结案后保留多久", "事项成员核验"]) assert.ok(a.textContent.includes(w), w);
  assert.doesNotMatch(a.textContent, /只有团队管理员能改/);
  const p = await show(token.partner!, "firm/governance", { tab: "settings" });
  assert.match(p.textContent, /只有团队管理员能改/);
  const e = await show(token.admin!, "firm/governance", { tab: "export" });
  for (const w of ["Excel", "CSV", "核对用"]) assert.ok(e.textContent.includes(w), w);
});

const text = async (t: string, params: Record<string, string> = {}): Promise<string> => (await show(t, "firm/governance", params)).textContent;
test("通用办公：老团队（全员可用）给出改成名单的提示；新团队写“还没有人能用”；弹窗不提供整体打开", async () => {
  const tA = token.admin!;
  const t = x.cp.ops.tenant(T.tid)!;
  Object.assign(t, { office: { enabled: true, updated_at: "", by: "" } });
  const before_ = t.governance!.office_members;
  t.governance!.office_members = null;
  const old = await text(tA, { tab: "settings" });
  assert.match(old, /通用办公还是全员可用。/);
  assert.match(old, /改成名单…/);
  t.governance!.office_members = [];
  const now_ = await text(tA, { tab: "settings" });
  assert.match(now_, /还没有人能用：在这里逐个开通/);
  assert.doesNotMatch(now_, /全员可用/);
  t.governance!.office_members = before_;
  const src = readFileSync(new URL("../../../apps/console/pages/firm-governance.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /全部勾选等于不限制|members: picked\.length === people\.length/);
});

test("请中软运营处理：管理员能提出、自己只能撤回；风控能确认；执行后写谁动的手；合伙人看不到这一块", async () => {
  const tA = token.admin!;
  const tP = token.partner!;
  const tR = await x.web(T.m.r!.email);
  const mid = `mat_${randomUUID()}`;
  if (!x.cp.ops.tenant(T.tid)!.governance!.risk.length) await x.appoint(tA, tP, T.m.r!.uid);
  const r = await x.as(tA, "POST", "/v1/firm/relay-ops", { what: "reset", matter_id: mid });
  assert.equal(r.status, 200, r.text);
  const a = await text(tA);
  assert.match(a, /请中软运营处理/);
  assert.match(a, /重置加密副本/);
  assert.ok(a.includes(`…${mid.slice(-8)}`));
  assert.match(a, /撤回/);
  const risk = await text(tR);
  assert.match(risk, /重置加密副本[\s\S]*确认…/);
  assert.doesNotMatch(risk, /提出申请/, "只有管理员能提");
  assert.doesNotMatch((await text(tP)), /请中软运营处理/);
  assert.equal((await x.as(tR, "POST", `/v1/firm/relay-ops/${r.json.request.id}/confirm`, { checked: true })).status, 200);
  assert.equal((await x.service("POST", "/v1/relay-ops/authorize", { op: "matter_reset", op_id: "a".repeat(64), tid: T.tid, matter_id: mid, operator: "op_0001", not_by: [] })).status, 200);
  assert.match((await text(tA)), /已执行op_0001/);
});

test("通知：新电脑给“是我的 / 这不是我的电脑”；成员页有离职停用与重置两步验证；用量页有月度摘要导出", async () => {
  const l = await x.web(T.m.l!.email);
  const n = await show(l, "me/notices");
  assert.match(n.textContent, /陈律师名下新登记了一台电脑/);
  assert.ok(buttons(n).includes("是我的") && buttons(n).some((b) => b.startsWith("这不是我的电脑")));
  const u = await show(token.admin!, "firm/usage");
  assert.match(u.textContent, /月度用量摘要/);
  assert.ok(buttons(u).some((b) => b.includes("导出 Excel")) && buttons(u).some((b) => b.includes("导出 CSV")));
  const src = (await import("node:fs")).readFileSync(join(root, "apps/console/pages/firm-members.js"), "utf8");
  assert.match(src, /离职停用…/);
  assert.match(src, /\/offboard/);
  assert.match(src, /重置两步验证…/);
});

test("上游变更复核：提交人只见“撤回”，另一位同事见“查看并通过”；提交前线上不变；空值不写成 null", async () => {
  const s1 = await x.staff("op_9001");
  const s2 = await x.staff("op_9002");
  const before = (await x.as(s1, "GET", "/v1/ops/routing")).json;
  const id = before.providers[0].id;
  const put = await x.as(s1, "PUT", `/v1/ops/routing/providers/${id}`, { label: before.providers[0].label, vendor: before.providers[0].vendor, base_url: "https://maas-b.example.test/v1", enabled: true });
  assert.equal(put.status, 202, put.text);
  assert.equal(put.json.pending, true);
  const a = await show(s1, "ops/routing", { tab: "changes" });
  assert.match(a.textContent, /1 项变更待复核/);
  assert.ok(buttons(a).includes("撤回") && !buttons(a).some((b) => b.startsWith("查看并通过")));
  const b = await show(s2, "ops/routing", { tab: "changes" });
  assert.ok(buttons(b).some((t) => t.startsWith("查看并通过")) && buttons(b).includes("不通过"));
  assert.equal((await x.as(s2, "GET", "/v1/ops/routing")).json.providers[0].base_url, before.providers[0].base_url, "复核通过前不生效");
});

test("审计动作中文名：控制台与导出用的是同一份；本批新增动作都有中文名", async () => {
  const { ACTION_LABEL } = await mod("apps/console/pages/tenants.js");
  assert.deepEqual({ ...AUDIT_ACTION_TEXT }, ACTION_LABEL);
  for (const k of ["account.mfa_reset", "risk.confirm", "matter.confirm_approve", "device.receipt", "team.member_offboard", "firm.audit_export", "firm.usage_stats"]) assert.ok(AUDIT_ACTION_TEXT[k], k);
  // 团队审计里真的写过的动作也都要有
  const seen = new Set<string>((await x.as(token.admin!, "GET", "/v1/firm/audit?limit=200")).json?.entries?.map((e: { action: string }) => e.action) ?? []);
  for (const k of seen) assert.ok(AUDIT_ACTION_TEXT[k], `审计动作 ${k} 没有中文名`);
});

test("批量导入隔离名单：一行一个，中英文逗号都认；成员账号可写姓名、登录邮箱或成员编号；格式不对指明第几行", async () => {
  const { parseIsolationLines } = await mod("apps/console/pages/firm-governance.js");
  const people = [{ uid: "usr_a_1", name: "陈律师" }, { uid: "usr_a_2", name: "王律师" }, { uid: "usr_a_3", name: "王律师" }];
  const m = `mat_${randomUUID()}`;
  const m2 = `mat_${randomUUID()}`;
  assert.deepEqual(parseIsolationLines(`${m}，陈律师, w@v55.example\n\n${m2},usr_a_2`, people), { items: [{ matter_id: m, allowed: ["usr_a_1", "w@v55.example"] }, { matter_id: m2, allowed: ["usr_a_2"] }], problems: [] });
  for (const [bad, n] of [[`${m},陈律师\nmat_1,陈律师`, 2], [`${m}`, 1], [`${m},王律师`, 1], [`${m},查无此人`, 1]] as const) assert.match(parseIsolationLines(bad, people).problems.join(), new RegExp(`^第 ${n} 行`));
});

test("治理页新增各页签：谁看得到什么、按钮给谁；期限说明照原文", async () => {
  const tA = await x.web(T.admin.email);
  const tP = await x.web(T.m.p!.email);
  const tR = await x.web(T.m.r!.email);
  const l = T.m.l!;
  const m = `mat_${randomUUID()}`;
  assert.equal((await x.as(tR, "PUT", "/v1/firm/isolations", { items: [{ matter_id: m, allowed: [l.uid] }] })).status, 200);
  const iso = await show(tR, "firm/governance", { tab: "isolation" });
  assert.match(iso.textContent, new RegExp(`${m.slice(-8)}[\\s\\S]*沈质控`));
  assert.ok(buttons(iso).some((b) => /批量导入/.test(b)) && buttons(iso).some((b) => /改名单/.test(b)), buttons(iso).join("|"));
  assert.ok(!buttons(await show(tA, "firm/governance", { tab: "isolation" })).some((b) => /批量导入|改名单/.test(b)), "管理员只能看");
  assert.equal((await l.dev.call("POST", "/v1/matter-confirmations", { action: "release_isolation", matter_id: m, owners: [l.uid], reason: "other" })).status, 200);
  const c = await show(tR, "firm/governance");
  assert.match(c.textContent, /撤销隔离/);
  const set = await show(tR, "firm/governance", { tab: "settings" });
  assert.ok(set.textContent.includes("勾选后，这类事项的普通关键期限一个人确认即可。上诉期、不服劳动仲裁裁决的起诉期限和申请撤销仲裁裁决的期限始终要两个人。"));
  for (const w of ["诉讼", "仲裁", "劳动"]) assert.ok(set.textContent.includes(w), w);
  // 放宽待确认：提出人只能撤回，合伙人能确认
  assert.equal((await x.as(tA, "PUT", "/v1/firm/switches/team_matters_only", { on: true })).status, 200);
  assert.equal((await x.as(tA, "PUT", "/v1/firm/switches/team_matters_only", { on: false })).json.applied, false);
  assert.ok(buttons(await show(tA, "firm/governance")).includes("撤回"));
  assert.ok(buttons(await show(tP, "firm/governance")).some((b) => b.startsWith("确认")));
  const kb = await show(tA, "firm/governance", { tab: "knowledge" });
  assert.ok(buttons(kb).some((b) => /批准人/.test(b)), buttons(kb).join("|"));
  const rec = await show(tP, "firm/governance", { tab: "records" });
  assert.match(rec.textContent, /沈质控/);
});

test("团队概览、额度分配、团队账单与运营合同页：没合同与有合同两种都渲染得出；律所页不出现成本", async () => {
  const tA = await x.web(T.admin.email);
  const tP = await x.web(T.m.p!.email);
  assert.match((await show(tP, "firm/overview")).textContent, /近 28 天/);
  await show(tP, "firm/usage", { view: "allocation" });
  await show(tA, "firm/billing");
  const op = await x.staff("op_9001");
  const d = (n: number) => new Date(x.now() + n * 86_400_000).toISOString().slice(0, 10);
  const terms = { no: "HT-演示-101", signed_on: null, start: d(-40), end: d(320), seats: 10, seat_price_year_cny: 1200, next_year_seat_price_cny: null, settle: "month", overage: "settle", overage_per_10pct_cny: 7, member_multiple: 3, upstream_threshold_pct: 10, note: "内部备注不给律所看" };
  assert.equal((await x.as(op, "PUT", `/v1/ops/tenants/${T.tid}/contract`, { mode: "new", terms })).status, 200);
  const due = (await x.as(op, "GET", `/v1/ops/tenants/${T.tid}/contract`)).json.due;
  assert.equal((await x.as(op, "POST", `/v1/ops/tenants/${T.tid}/statements`, { ref: due.find((y: any) => y.kind === "seats").ref })).status, 200);
  const b = await show(tA, "firm/billing");
  assert.match(b.textContent, /HT-演示-101/);
  assert.match(b.textContent, /待开票/);
  assert.doesNotMatch(b.textContent, /成本|毛利|内部备注/);
  assert.ok(buttons(b).some((t) => /Excel/.test(t)) && buttons(b).some((t) => /CSV/.test(t)), buttons(b).join("|"));
  assert.match((await show(op, "ops/billing", { view: "contracts" })).textContent, /HT-演示-101/);
  assert.match((await show(tP, "firm/usage", { view: "allocation" })).textContent, /陈律师/);
});

test("接连弹两个框：前一个关闭的事件晚到，不会把后一个也关掉；只显示一次的码同样要等人点“我已记下”", async () => {
  const ui = await mod("apps/console/ui.js");
  const modal = (globalThis as any).document.querySelector("#modal");
  const submit = async () => {
    for (const f of modal.querySelector("form").listeners?.submit ?? []) await f({ preventDefault() {} });
  };
  let second: unknown = "没关";
  let third: unknown = "没关";
  const flow = (async () => {
    await ui.confirmAction({ title: "一", confirmLabel: "下一步" });
    second = await ui.confirmAction({ title: "二", confirmLabel: "登记" });
    third = await ui.showSecret({ title: "三", secret: "X" });
  })();
  await submit();
  await settle();
  assert.deepEqual([second, modal.open], ["没关", true], "第二个框还在等人");
  await submit();
  await settle();
  assert.deepEqual([second, third, modal.open], [{}, "没关", true]);
  modal.close();
  await flow;
  assert.equal(third, true);
});

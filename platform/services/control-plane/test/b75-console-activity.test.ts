/**
 * 第 75 批（V49，A3 §4）控制台“客户活跃与留存”渲染用例：用与 console-render.test.ts 同一个极简 DOM 垫片 + 假 fetch，把页面真的渲染一遍。
 * 夹具全部是按契约（scratchpad/b75-activity-contract.md 第二、三节）字段手工构造的，不是真实数据；日期按“现在”往前推，用例不随日子过期。
 * 覆盖：首页“使用与留存”与三条使用类待办、规模改名（不再有“7 日活跃身份”、出现“近 7 日在线”）、留存表抽屉；
 *       客户列表“使用”列 / “最近使用”列 / 使用筛选 / 信号与首页直达 / 内部灰标；客户详情“席位 · 在用”、成员使用表、上手漏斗、
 *       成员表“最近使用”、标为内部客户（PUT …/internal）；用户列表最近使用 / 使用筛选（?usage=）；用户详情“使用”段与会话“最近在线”；
 *       团队概览“近 30 日在用”、团队成员“最近使用”；以及旧云端（没有 usage 字段 / 没有 /activity）时照旧、不出现“0 天”“NaN”“undefined”。
 * 本文件单独一个进程跑（node --test 每个文件一个进程），垫片挂在 globalThis 上不影响别的用例。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const mod = async (rel: string): Promise<any> => import(pathToFileURL(join(root, rel)).href);

// ─── 极简 DOM 垫片：够 ui.js 的 h / clear / dataTable / segmented / rowMenu 用即可 ───
class FakeNode {
  parentNode: any = null;
  childNodes: any[] = [];
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
}
class FakeText extends FakeNode {
  data: string;
  constructor(data: string) {
    super();
    this.data = data;
  }
  override get textContent(): string {
    return this.data;
  }
}
const matchOne = (el: any, sel: string): boolean => {
  const m = /^([a-z0-9-]*)((?:[.#][\w-]+)*)((?:\[[^\]]+\])*)$/i.exec(sel.trim());
  if (!m) return false;
  if (m[1] && el.tagName !== m[1].toLowerCase()) return false;
  for (const part of (m[2] ?? "").match(/[.#][\w-]+/g) ?? []) {
    if (part[0] === "." && !el.classList.contains(part.slice(1))) return false;
    if (part[0] === "#" && el.getAttribute("id") !== part.slice(1)) return false;
  }
  for (const a of (m[3] ?? "").match(/\[[^\]]+\]/g) ?? []) {
    const [k, v] = a.slice(1, -1).split("=");
    if (!el.hasAttribute(k)) return false;
    if (v !== undefined && el.getAttribute(k) !== v.replace(/^["']|["']$/g, "")) return false;
  }
  return true;
};
class FakeEl extends FakeNode {
  tagName: string;
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = { cssText: "" };
  listeners: Record<string, ((ev: unknown) => void)[]> = {};
  [k: string]: any;
  constructor(tag: string) {
    super();
    this.tagName = tag.toLowerCase();
    // 与浏览器一致：输入框的 value 缺省是空串（注册页按 value.trim() 判断）
    if (this.tagName === "input" || this.tagName === "textarea") this.value = "";
  }
  get classList() {
    const get = () => new Set((this.attrs.get("class") ?? "").split(/\s+/).filter(Boolean));
    const set = (s: Set<string>) => this.attrs.set("class", [...s].join(" "));
    return {
      add: (...c: string[]) => set(new Set([...get(), ...c])),
      remove: (...c: string[]) => set(new Set([...get()].filter((x) => !c.includes(x)))),
      toggle: (c: string, on?: boolean) => {
        const s = get();
        const want = on ?? !s.has(c);
        if (want) s.add(c);
        else s.delete(c);
        set(s);
        return want;
      },
      contains: (c: string) => get().has(c),
    };
  }
  // 本用例补：页面里有 el.textContent = "…"（用户列表的计数），垫片要能写
  override get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  override set textContent(v: string) {
    this.replaceChildren(...(v === "" || v === null || v === undefined ? [] : [new FakeText(String(v))]));
  }
  get children() {
    return this.childNodes.filter((c) => c instanceof FakeEl);
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get firstElementChild(): any {
    return this.children[0] ?? null;
  }
  get isConnected() {
    return true;
  }
  get innerText() {
    return this.textContent;
  }
  get offsetWidth() {
    return 0;
  }
  append(...nodes: any[]) {
    for (const n of nodes) {
      const x = n instanceof FakeNode ? n : new FakeText(String(n));
      if (x.parentNode) x.parentNode.childNodes = x.parentNode.childNodes.filter((c: unknown) => c !== x);
      x.parentNode = this;
      this.childNodes.push(x);
    }
  }
  appendChild(n: any) {
    this.append(n);
    return n;
  }
  prepend(...nodes: any[]) {
    const old = this.childNodes;
    this.childNodes = [];
    this.append(...nodes);
    this.childNodes.push(...old);
  }
  insertBefore(n: any, ref: any) {
    this.append(n);
    if (ref) {
      this.childNodes.pop();
      this.childNodes.splice(Math.max(0, this.childNodes.indexOf(ref)), 0, n);
    }
    return n;
  }
  replaceChildren(...nodes: any[]) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  replaceWith(...nodes: any[]) {
    const p = this.parentNode;
    if (!p) return;
    const i = p.childNodes.indexOf(this);
    p.childNodes.splice(i, 1);
    const tmp = new FakeEl("x");
    tmp.append(...nodes);
    p.childNodes.splice(i, 0, ...tmp.childNodes.map((c: any) => ((c.parentNode = p), c)));
  }
  remove() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((c: unknown) => c !== this);
    this.parentNode = null;
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  hasAttribute(k: string) {
    return this.attrs.has(k);
  }
  toggleAttribute(k: string, on?: boolean) {
    if (on ?? !this.attrs.has(k)) this.attrs.set(k, "");
    else this.attrs.delete(k);
  }
  addEventListener(t: string, f: (ev: unknown) => void) {
    (this.listeners[t] ??= []).push(f);
  }
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
  querySelectorAll(sel: string): any[] {
    const out: any[] = [];
    const walk = (n: any) => {
      for (const c of n.children) {
        if (sel.split(",").some((s) => matchOne(c, s))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  closest(sel: string) {
    let n: any = this;
    while (n instanceof FakeEl) {
      if (matchOne(n, sel)) return n;
      n = n.parentNode;
    }
    return null;
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  focus() {}
  blur() {}
  scrollIntoView() {}
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
}
const body = new FakeEl("body");
for (const id of ["modal", "drawer", "toasts", "reauth"]) {
  const d = new FakeEl(id === "toasts" ? "div" : "dialog");
  d.setAttribute("id", id);
  body.append(d);
}
const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() };
};
const g = globalThis as any;
g.window = g;
g.addEventListener ??= () => {};
g.removeEventListener ??= () => {};
Object.assign(g, {
  Node: FakeNode,
  HTMLElement: FakeEl,
  HTMLInputElement: class {},
  HTMLTextAreaElement: class {},
  HTMLSelectElement: class {},
  document: {
    createElement: (t: string) => new FakeEl(t),
    createElementNS: (_ns: string, t: string) => new FakeEl(t),
    createTextNode: (s: string) => new FakeText(s),
    createDocumentFragment: () => new FakeEl("#fragment"),
    body,
    documentElement: new FakeEl("html"),
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    addEventListener() {},
    activeElement: null,
  },
  location: { hash: "#/firm/devices", href: "http://console.test/#/firm/devices", origin: "http://console.test" },
  history: { replaceState() {} },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
  sessionStorage: store(),
  localStorage: store(),
});

// ─── 工具 ───
const DAY = 86_400_000;
const ago = (n: number) => new Date(Date.now() - n * DAY).toISOString();
const after = (n: number) => new Date(Date.now() + n * DAY).toISOString();
const bjDay = (ms = Date.now()) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
const TODAY = bjDay();
const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 5));
};
const click = (el: any) => {
  assert.ok(el, "要点的按钮不存在");
  for (const f of el.listeners.click ?? []) f({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} });
};
/** 垫片的 querySelectorAll 不认后代选择器：先找 tbody 再取行 */
const rowsOf = (root: any): any[] => root.querySelectorAll("tbody").flatMap((b: any) => b.querySelectorAll("tr").filter((r: any) => !r.classList.contains("empty-row")));
const buttonOf = (root: any, text: string | RegExp) => root.querySelectorAll("button").find((b: any) => (typeof text === "string" ? b.textContent.includes(text) : text.test(b.textContent)));
/** 页面上任何地方（含悬浮 title）不得出现的“假 0”与漏网的空值 */
const titlesOf = (root: any): string => [root.getAttribute?.("title") ?? "", ...root.querySelectorAll("*").map((e: any) => e.getAttribute("title") ?? "")].join("\n");
const assertNoFake = (root: any, what: string) => {
  const all = `${root.textContent}\n${titlesOf(root)}`;
  assert.doesNotMatch(all, /NaN|undefined|\[object Object\]|Invalid Date/, `${what}：不出现 NaN / undefined`);
  assert.doesNotMatch(root.textContent, /读不出来|is not defined|出错了/, `${what}：不是错误块`);
};
type Call = { url: string; method: string; body: any };
let calls: Call[] = [];
let routes: [RegExp, (u: string, m: string, b: any) => unknown][] = [];
g.fetch = async (url: string, init: any = {}) => {
  const u = String(url);
  const method = String(init.method ?? "GET").toUpperCase();
  const b = init.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ url: u, method, body: b });
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (u.endsWith("config.json")) return json({ control_plane_base: "https://cp.test", deployment: "test", label: "测试" });
  for (const [re, f] of routes) if (re.test(u)) {
    const r = f(u, method, b);
    return r instanceof Response ? r : json(r);
  }
  return json({ error: { code: "not_found", message: "没有这条路由" } }, 404);
};
const asStaff = async (perms: string[]) => {
  const { ctx } = await mod("apps/console/domain.js");
  Object.assign(ctx, { kind: "staff", firmRole: null, me: { kind: "staff", account: { roles: [] } }, perms: new Set(perms), tenants: null, setNavBadge: () => {} });
};
const ALL_READ = ["tenant.read", "tenant.manage", "account.read", "usage.read", "billing.read", "route.read", "quota.manage", "settings.manage"];
let booted = false;
const boot = async () => {
  if (booted) return;
  const api = await mod("apps/console/api.js");
  await api.loadConfig();
  api.saveSession("kws1.test", { kind: "web" });
  booted = true;
};

// ─── 构造的夹具（按契约字段）：总览 ───
const weekly12 = [2, 3, 3, 4, 5, 5, 6, 6, 7, 8, 7, 9];
const OV_BASE = {
  period: { start: ago(2), resets_at: after(28) },
  generated_at: new Date().toISOString(),
  totals: { tokens_in: 1000, tokens_out: 500, tokens_cached: 100, requests: 40, errors: 1, revenue_cny: 100, margin_cny: 40, cost_cny: 60, value_cny: 90, pending_reconcile: 0, unpriced_rows: 0, est_value_cny: 0 },
  by_model: [],
  routing: { providers: [], version: 3 },
  tenants: { total: 5, active: 4, pending: 1, expiring_30d: 1 },
  attention: [],
  hidden: [],
};
const OV_NEW = {
  ...OV_BASE,
  daily: [0, 1, 2].map((i) => ({ day: bjDay(Date.now() - (2 - i) * DAY), tokens_in: 300, tokens_out: 100, requests: 10, errors: 0, value_cny: 30, cost_cny: 20, active_people: [2, 0, 3][i] })),
  accounts: { total: 30, active_7d: 9, active_7d_basis: "effective_use", never_used: 7, new_7d: 2, disabled: 1 },
  devices: { total: 20, active_7d: 15, active_7d_basis: "online", flagged: 2 },
  activity: {
    today: TODAY,
    as_of: new Date().toISOString(),
    coverage: { ledger_since: "2026-08-01", events_since: "2026-12-01", index_built_at: new Date().toISOString() },
    wau: { value: 9, prev: 7, weekly: weekly12 },
    mau: 14,
    dau_today: 3,
    dau_mau: 0.31,
    people: { total: 25, used_ever: 18, never_used: 7, not_activated: 7, internal_excluded: 2 },
    activation_7d: { num: 5, den: 8, weeks: 4, from_week: "2026-11-02" },
    retention: { d1: { week: "2026-11-23", num: 3, den: 5 }, d7: { week: "2026-11-16", num: 4, den: 6 }, d30: null },
    needs: { not_activated: 2, dormant: 1, declining: 1, seats_idle: 1, renewal_risk: 1 },
  },
};
const OV_OLD = {
  ...OV_BASE,
  daily: [0, 1].map((i) => ({ day: bjDay(Date.now() - (1 - i) * DAY), tokens_in: 300, tokens_out: 100, requests: 10, errors: 0, value_cny: 30, cost_cny: 20 })),
  accounts: { total: 30, active_7d: 12, new_7d: 2, disabled: 1 },
  devices: { total: 20, active_7d: 15, flagged: 2 },
};
const COHORTS = (by: string) => ({
  by,
  today: TODAY,
  coverage: { ledger_since: "2026-08-01", events_since: "2026-12-01" },
  cohorts:
    by === "activation"
      ? [
          // 控制台评审 P1-1：旧云端会给账本启用日（08-01）之前的整周（size 0）——界面滤掉，不写“激活人数 0”
          { week: "2026-07-20", size: 0, d1: { num: 0, den: 0 }, d7: { num: 0, den: 0 }, d30: { num: 0, den: 0 }, task_done_14d: null, activation_7d: null },
          // 窗口已定稿、这组没人上报过：no_reports
          { week: "2026-10-26", size: 4, d1: { num: 2, den: 4 }, d7: { num: 3, den: 4 }, d30: null, task_done_14d: { num: 0, den: 0, no_reports: true }, activation_7d: null },
          { week: "2026-11-16", size: 6, d1: { num: 3, den: 6 }, d7: { num: 4, den: 6 }, d30: null, task_done_14d: { num: 2, den: 3 }, activation_7d: null },
          { week: "2026-11-23", size: 5, d1: { num: 3, den: 5 }, d7: null, d30: null, task_done_14d: null, activation_7d: null },
        ]
      : [{ week: "2026-11-16", size: 8, d1: null, d7: null, d30: null, task_done_14d: null, activation_7d: { num: 5, den: 8 } }],
});

// ─── 构造的夹具：客户 ───
const usageStable = { label: "stable", tone: "ok", seats_idle: false, renewal_risk: false, opened_at: ago(90), first_effective_at: ago(88), last_effective_at: ago(1), days_idle: 1, active_members_7d: 3, active_members_30d: 4, active_seated_30d: 3, seat_use_ratio: 0.6, days_30: 18, weekly_active: [2, 3, 3, 3, 4, 3, 3, 4, 3, 3, 3, 3], tasks_done_30d: 12, deliveries_30d: 5, events_since: "2026-12-01", internal: false };
const base = (tid: string, name: string, kind: string, edition: string, extra: any = {}) => ({ tid, name, kind, edition, edition_kind: kind === "personal" ? "personal" : edition, status: "active", created_via: "self", plan: { id: "standard", label: "标准" }, seats: 5, seats_used: 5, member_count: 5, subscription_until: after(200), used_ratio: 0.2, unit: "cny", used: 20, total: 100, period: { resets_at: after(20) }, alerts_open: 0, paused: null, contact: { aid: `acc_${tid}`, person: `acc_${tid}`, name: `${name}负责人`, phone_masked: "139****0001" }, internal: false, needs: [], created_at: ago(90), ...extra });
const CUST_NEW = {
  customers: [
    base("ten_a", "甲律师团队", "team", "team", { usage: usageStable }),
    base("ten_b", "乙律师事务所", "team", "firm", { seats: 10, seats_used: 2, member_count: 2, created_at: ago(8), usage: { ...usageStable, label: "not_activated", tone: "warn", opened_at: ago(8), first_effective_at: null, last_effective_at: null, days_idle: null, active_members_7d: 0, active_members_30d: 0, active_seated_30d: 0, seat_use_ratio: 0, days_30: 0, weekly_active: Array(12).fill(0), tasks_done_30d: null, deliveries_30d: null, events_since: null }, needs: [{ code: "not_activated", level: "warn", count: 8 }] }),
    base("ten_c", "丙某的工作室", "personal", "team", { seats: 1, seats_used: 1, member_count: 1, contact: { aid: "acc_c", person: "acc_c", name: "丙某", phone_masked: "139****0003" }, usage: { ...usageStable, label: "dormant", tone: "warn", last_effective_at: ago(23), days_idle: 23, days_30: 2, active_members_7d: 0, active_members_30d: 1, active_seated_30d: null, seat_use_ratio: null }, needs: [{ code: "dormant", level: "warn", count: 23 }] }),
    base("ten_d", "丁律师团队", "team", "team", { subscription_until: after(10), usage: { ...usageStable, label: "declining", tone: "warn", renewal_risk: true, active_members_7d: 1, active_members_30d: 4 }, needs: [{ code: "expiring", level: "info", count: 10 }, { code: "declining", level: "info", count: null }, { code: "renewal_risk", level: "danger", count: 10 }] }),
    base("ten_e", "戊测试团队", "team", "team", { internal: true, usage: { ...usageStable, label: "internal", tone: "neutral", internal: true } }),
  ],
  summary: { total: 5, by_edition: { personal: 1, team: 3, firm: 1 }, needs: { not_activated: 1, dormant: 1, declining: 1, seats_idle: 0, renewal_risk: 1, expiring: 1, seats: 0, devices: 0, activation: 0, no_admin: 0 }, usage: { coverage: { ledger_since: "2026-08-01", events_since: "2026-12-01" }, labels: { not_activated: 1, new: 0, dormant: 1, declining: 1, stable: 1, internal: 1 } } },
  hidden: [],
};
const strip = (c: any) => {
  const { usage: _u, internal: _i, ...rest } = c;
  return { ...rest, needs: (c.needs ?? []).filter((n: any) => !["not_activated", "dormant", "declining", "seats_idle", "renewal_risk"].includes(n.code)) };
};
const CUST_OLD = { customers: CUST_NEW.customers.map(strip), summary: { total: 5, by_edition: { personal: 1, team: 3, firm: 1 }, needs: { expiring: 1, seats: 0, devices: 0, activation: 0 } }, hidden: [] };

// 客户详情（ten_a）与它的 /activity
const MEMBERS_A = [
  { aid: "acc_m1", name: "甲主任", email: "m1@example.cn", role: "admin", seat: { assigned_at: ago(80) }, devices: 1 },
  { aid: "acc_m2", name: "乙律师", email: "m2@example.cn", role: "lawyer", seat: { assigned_at: ago(80) }, devices: 1 },
  { aid: "acc_m3", name: "丙律师", email: "m3@example.cn", role: "lawyer", seat: { assigned_at: ago(10) }, devices: 0 },
];
const detailA = (internal?: boolean) => ({
  hidden: [],
  tenant: { ...strip(CUST_NEW.customers[0]), contact: undefined, needs: undefined, root_enrolled: true, accounts_required: true, member_device_policy: "auto", devices: 2, admins_active: 1, ...(internal === undefined ? {} : { internal }) },
  members: MEMBERS_A,
  devices: [],
  join_requests: [],
  activation_codes: [],
  usage: { unit: "cny", daily: [], by_account: [{ aid: "acc_m1", name: "甲主任", used: 10, used_ratio_of_firm: 0.5, requests: 20 }], by_model: [], history: [] },
  bill: null,
  license: { expires_at: after(200) },
});
const ACT_A = {
  today: TODAY,
  as_of: new Date().toISOString(),
  coverage: { ledger_since: "2026-08-01", events_since: "2026-12-01" },
  internal: false,
  kind: "team",
  usage: { ...usageStable, seats_idle: true, active_seated_30d: 2, seat_use_ratio: 0.4 },
  seat_use: { seats: 5, assigned: 5, active_7d: 2, active_30d: 2, ratio: 0.4 },
  weekly_active: usageStable.weekly_active,
  funnel: { opened_at: ago(20), admin_desktop_first_at: ago(19), effective_first_at: ago(18), task_done_first_at: null, second_week_return_at: null, stuck: "task" },
  members: [
    { aid: "acc_m1", name: "甲主任", role: "admin", seat: true, no_account: false, label: "habit", tone: "ok", long_inactive: false, qa_only: false, days_7: 3, days_30: 14, weeks4: [true, true, true, true], last_effective_at: ago(0), tasks_started_30d: 10, tasks_done_30d: 8, deliveries_30d: 3, events_since: "2026-12-01" },
    { aid: "acc_m2", name: "乙律师", role: "lawyer", seat: true, no_account: false, label: "dormant", tone: "danger", long_inactive: true, qa_only: false, days_7: 0, days_30: 0, weeks4: [false, false, false, false], last_effective_at: ago(35), tasks_started_30d: null, tasks_done_30d: null, deliveries_30d: null, events_since: null },
    { aid: "acc_m3", name: "丙律师", role: "lawyer", seat: true, no_account: false, label: "not_activated", tone: "warn", long_inactive: false, qa_only: false, days_7: 0, days_30: 0, weeks4: [false, false, false, false], last_effective_at: null, tasks_started_30d: null, tasks_done_30d: null, deliveries_30d: null, events_since: null },
  ],
  hidden: [],
};

// ─── 构造的夹具：用户 ───
const pu = (label: string, extra: any = {}) => ({ label, tone: null, long_inactive: false, qa_only: false, not_activated_kind: null, registered_at: ago(60), first_effective_at: ago(50), last_effective_at: ago(1), days_idle: 1, days_7: 2, days_30: 9, weeks4: [true, false, true, true], approx_first: false, internal: false, by_workspace: [], ...extra });
const ws = (aid: string, name: string) => [{ aid, tid: `ten_${aid}`, kind: "personal", name: `${name}的工作室`, status: "active", role: "admin" }];
const PEOPLE_NEW = {
  people: [
    { aid: "acc_p1", name: "张律师", phone_masked: "139****0011", status: "active", created_at: ago(60), last_login_at: ago(0), workspaces: ws("acc_p1", "张律师"), usage: pu("habit", { days_30: 14, weeks4: [true, true, true, true] }) },
    { aid: "acc_p2", name: "李律师", phone_masked: "139****0012", status: "active", created_at: ago(70), last_login_at: ago(2), workspaces: ws("acc_p2", "李律师"), usage: pu("dormant", { last_effective_at: ago(23), days_idle: 23, days_7: 0, days_30: 2, weeks4: [true, false, false, false] }) },
    { aid: "acc_p3", name: "王律师", phone_masked: "139****0013", status: "active", created_at: ago(5), last_login_at: ago(5), workspaces: ws("acc_p3", "王律师"), usage: pu("not_activated", { registered_at: ago(5), first_effective_at: null, last_effective_at: null, days_idle: null, days_7: 0, days_30: 0, weeks4: [false, false, false, false], not_activated_kind: "desktop_no_use" }) },
    { aid: "acc_p4", name: "赵律师", phone_masked: "139****0014", status: "active", created_at: ago(40), last_login_at: ago(1), workspaces: ws("acc_p4", "赵律师"), usage: pu("occasional", { qa_only: true, days_30: 4, last_effective_at: ago(3) }) }, // 控制台第二轮 P2-9：与张律师错开（都是 ago(1) 时谁在前取决于求值的毫秒，偶发失败）
  ],
  page: 1,
  pages: 1,
  total: 4,
  usage_counts: { all: 4, not_activated: 1, new: 0, habit: 1, occasional: 1, declining: 0, dormant: 1, qa_only: 1 },
  coverage: { ledger_since: "2026-08-01", events_since: "2026-12-01" },
};
const PEOPLE_OLD = { people: PEOPLE_NEW.people.map(({ usage: _u, ...p }) => p), page: 1, pages: 1, total: 4 };
const personDetail = (usage: any) => ({
  person: { aid: "acc_p1", name: "张律师", phone_masked: "139****0011", last_login_at: ago(3) },
  account: { aid: "acc_p1", email: "z@example.cn", status: "active", has_password: true, created_at: ago(60), created_via: "self" },
  workspaces: [
    {
      aid: "acc_p1",
      tid: "ten_acc_p1",
      kind: "personal",
      name: "张律师的工作室",
      status: "active",
      role: "admin",
      seat: null,
      account: { aid: "acc_p1", created_at: ago(60), created_via: "self", device_limit: 2, device_limit_source: "plan", used_ratio: 0.1 },
      devices: [],
      sessions: [{ sid: "s1", kind: "desktop", device_id: null, created_at: ago(3), last_seen_at: ago(0) }],
    },
  ],
  recent_logins: [],
  alerts: [],
  ...(usage ? { usage } : {}),
});
const USAGE_DETAIL = {
  ...pu("declining", { days_7: 1, days_30: 6, approx_first: true }),
  weekly_days: [4, 4, 5, 4, 3, 4, 4, 4, 3, 4, 1, 1],
  milestones: { registered_at: ago(60), desktop_first_at: ago(59), effective_first_at: ago(58), task_done_first_at: null, delivery_first_at: null, approx: ["effective_first_at"] },
  counts_30d: { started: 7, done_ok: 5, done_other: 1, approved: 2, exported: 3, matters_first: 2 },
  events_since: "2026-12-01",
  by_workspace: [],
};

// ─── 用例 ───
test("首页：三条使用类待办（续费风险 / 新客户开通 3 天未用 / 沉睡客户）、“使用与留存”面板、在用人数趋势；规模改名", async () => {
  await boot();
  await asStaff(ALL_READ);
  calls = [];
  routes = [
    [/\/v1\/ops\/overview/, () => OV_NEW],
    [/\/v1\/ops\/tenants(\?|$)/, () => ({ tenants: [] })],
    [/\/v1\/ops\/customers/, () => CUST_NEW],
    [/\/v1\/ops\/people/, () => PEOPLE_NEW],
    [/\/v1\/ops\/activity\/cohorts/, (u) => COHORTS(new URL(u).searchParams.get("by") ?? "activation")],
  ];
  const page = new FakeEl("div");
  (await mod("apps/console/pages/overview.js")).render(page);
  await settle();
  const text = page.textContent;
  assertNoFake(page, "首页");
  // 待办：家数取客户页汇总（summary.needs），与客户列表同一份
  assert.match(text, /1 家客户有续费风险/);
  // 控制台评审 P0-1：这条叫“新客户开通 3 天未用”，直达 ?need=unused（不再用有歧义的 ?filter=inactive）
  assert.match(text, /1 家新客户开通满 3 天还没人用过 AI/);
  assert.doesNotMatch(text, /新客户未激活/);
  assert.match(text, /1 家客户近 14 天没人用 AI/);
  // 点开带筛选进客户列表（首页直达，FILTER_ALIAS）
  const hashes: string[] = [];
  const oldHash = Object.getOwnPropertyDescriptor(g.location, "hash");
  Object.defineProperty(g.location, "hash", { configurable: true, get: () => "", set: (v: string) => void hashes.push(v) });
  try {
    for (const b of page.querySelectorAll("button").filter((x: any) => x.textContent === "查看")) click(b);
  } finally {
    if (oldHash) Object.defineProperty(g.location, "hash", oldHash);
  }
  assert.ok(hashes.includes("#/ops/tenants?need=unused"), `首页直达：${hashes.join(" ")}`);
  assert.ok(!hashes.some((x) => /filter=inactive/.test(x)));
  // 使用与留存
  assert.match(text, /使用与留存/);
  assert.match(text, /近 7 日在用律师9 人较上周 \+2/);
  assert.match(text, /近 30 日在用14 人/);
  // 控制台评审 P2-1：今天在用人数直接写在“近 30 日在用”一行
  assert.match(text, new RegExp(`近 30 日在用14 人 · 今天 ${OV_NEW.activity.dau_today} 人`));
  // 控制台评审 P1-3：四层口径一段写全（可展开），“使用与留存”与规模区共用
  const defs = page.querySelectorAll("details").filter((x: any) => x.classList.contains("defs"));
  assert.ok(defs.length >= 2, "使用与留存、规模区各一处");
  for (const d of defs) {
    assert.match(d.textContent, /^口径登录 · 在线 · 在用 · 价值交付/);
    assert.match(d.textContent, /登录输入密码或验证码通过身份验证.*不进活跃/);
    assert.match(d.textContent, /在线客户端在跑、连得上云端/);
    assert.match(d.textContent, /在用当天至少一次由本人发起、真实模型成功作答/);
    assert.match(d.textContent, /价值交付客户端上报的任务完成或成果交付/);
  }
  assert.match(text, /新用户 7 日激活率.*（5\/8）/);
  assert.match(text, /7 日留存.*（4\/6）/);
  assert.match(text, /30 日留存统计中/, "未成熟写“统计中”，不写 0%");
  assert.match(text, /有效使用自 2026-08-01 起统计/);
  assert.ok(page.querySelectorAll(".use-spark").length >= 1, "WAU 12 周小趋势");
  // 趋势指标加“在用人数”
  assert.match(text, /Token请求金额在用人数/);
  // 规模改名
  assert.doesNotMatch(text, /7 日活跃身份/);
  assert.match(text, /近 7 日在线15/);
  assert.match(text, /用户4近 7 日在用9未激活7/, "用户总数取用户页的 total（与用户页同一口径）");
  // 留存表抽屉（usage.read）
  click(buttonOf(page, "留存表"));
  await settle();
  const drawer = g.document.querySelector("#drawer");
  const dt = drawer.textContent;
  assert.match(dt, /按激活周/);
  assert.match(dt, /2026-11-16 起6.*（3\/6）.*（4\/6）统计中.*（2\/3）/);
  assert.match(dt, /2026-11-23 起5.*（3\/5）统计中统计中统计中/);
  assert.doesNotMatch(dt, /2026-07-20/, "账本启用之前的整周不出");
  assert.match(dt, /口径登录 · 在线 · 在用 · 价值交付/, "留存表脚注与首页同一段口径");
  assert.match(dt, /2026-10-26 起4.*（3\/4）统计中—（客户端没上报）/, "窗口已定稿、没人上报：不写“统计中”");
  assert.ok(calls.some((c) => /\/v1\/ops\/activity\/cohorts\?.*by=activation/.test(c.url) && /weeks=12/.test(c.url)));
  click(buttonOf(drawer, "按注册周"));
  await settle();
  assert.match(drawer.textContent, /7 日内激活.*（5\/8）/);
  assert.ok(calls.some((c) => /by=registration/.test(c.url)));
  assertNoFake(drawer, "留存表");
});

test("统计起算日之前是“无数据”：上周没有数不写“较上周”、小趋势从第一个有数的周画起、4 周圆点 / 12 周点阵画成虚线（不当成“没用”）", async () => {
  await boot();
  await asStaff(ALL_READ);
  const weekly = [...Array.from({ length: 11 }, () => null), 2];
  routes = [
    [/\/v1\/ops\/overview/, () => ({ ...OV_NEW, activity: { ...OV_NEW.activity, wau: { value: 2, prev: null, weekly } } })],
    [/\/v1\/ops\/tenants(\?|$)/, () => ({ tenants: [] })],
    [/\/v1\/ops\/customers/, () => CUST_NEW],
    [/\/v1\/ops\/people/, () => PEOPLE_NEW],
    [/\/v1\/ops\/activity\/cohorts/, (u) => COHORTS(new URL(u).searchParams.get("by") ?? "activation")],
  ];
  const page = new FakeEl("div");
  (await mod("apps/console/pages/overview.js")).render(page);
  await settle();
  const text = page.textContent;
  assert.match(text, /近 7 日在用律师2 人/);
  assert.doesNotMatch(text, /较上周/, "prev = null：不拿 0 去比");
  assert.equal(page.querySelectorAll(".use-spark").length, 0, "只有 1 周有数：不画趋势");
  assertNoFake(page, "首页（统计起算日之后第一周）");
  const ui = await mod("apps/console/ui.js");
  const dots = ui.weekDots([null, null, false, true]);
  assert.deepEqual(dots.childNodes.map((x: any) => x.getAttribute("class")), ["wdot na", "wdot na", "wdot", "wdot on"]);
  assert.match(dots.getAttribute("title"), /无数据（统计起算日之前）.*再往前 7 天没用 · 近 7 日用过/);
  const grid = ui.weekGrid([null, null, 0, 2]);
  const cells = grid.querySelectorAll(".wcell");
  assert.equal(cells.filter((c: any) => c.classList.contains("na")).length, 2);
  assert.match(grid.getAttribute("aria-label"), /无数据、无数据、0、2/);
  const sp = ui.sparkline([null, null, 1, 3], { width: 40, height: 20 });
  const line = sp.querySelectorAll("polyline")[0];
  assert.equal(String(line.getAttribute("points")).split(" ").length, 2, "从第一个有数的点画起");
});

test("首页：没有 usage.read 不出“留存表”入口；旧云端（没有 activity）照旧——不出使用类待办与面板，规模如实写“近 7 日登录”", async () => {
  await boot();
  await asStaff(["tenant.read", "account.read", "billing.read"]);
  routes = [
    [/\/v1\/ops\/overview/, () => OV_NEW],
    [/\/v1\/ops\/tenants(\?|$)/, () => ({ tenants: [] })],
    [/\/v1\/ops\/customers/, () => CUST_NEW],
    [/\/v1\/ops\/people/, () => PEOPLE_NEW],
  ];
  let page = new FakeEl("div");
  const ov = await mod("apps/console/pages/overview.js");
  ov.render(page);
  await settle();
  assert.match(page.textContent, /使用与留存/);
  assert.equal(buttonOf(page, "留存表"), undefined, "没有 usage.read：不出抽屉入口");
  // 旧云端
  await asStaff(ALL_READ);
  routes = [
    [/\/v1\/ops\/overview/, () => OV_OLD],
    [/\/v1\/ops\/tenants(\?|$)/, () => ({ tenants: [] })],
    [/\/v1\/ops\/customers/, () => CUST_OLD],
    [/\/v1\/ops\/people/, () => PEOPLE_OLD],
  ];
  page = new FakeEl("div");
  ov.render(page);
  await settle();
  const text = page.textContent;
  assertNoFake(page, "首页（旧云端）");
  assert.doesNotMatch(text, /使用与留存|续费风险|新客户开通|没人用 AI|在用人数|近 7 日在用/);
  assert.doesNotMatch(text, /7 日活跃身份/);
  assert.match(text, /近 7 日登录的身份12/, "旧口径如实写“登录”，不冒充在用");
  assert.match(text, /近 7 日在线15/);
});

test("客户列表：“使用”列（标签 + 一句话 + 12 周小趋势）、“最近使用”列、使用筛选带计数、信号排续费风险 / 未激活 / 沉睡、内部灰标", async () => {
  await boot();
  await asStaff(ALL_READ);
  routes = [[/\/v1\/ops\/customers/, () => CUST_NEW], [/\/v1\/ops\/alerts/, () => ({ alerts: [] })]];
  const tenants = await mod("apps/console/pages/tenants.js");
  let page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: null, params: {} });
  await settle();
  const text = page.textContent;
  assertNoFake(page, "客户列表");
  // 列头
  const heads = page.querySelectorAll("th").map((x: any) => x.textContent.replace(/[↑↓]/g, ""));
  assert.ok(heads.includes("使用") && heads.includes("最近使用"), `列头：${heads.join("|")}`);
  // 使用列
  assert.match(text, /稳定使用.*近 30 日 3\/5 席在用/);
  assert.match(text, /未激活开通 8 天，还没有成员用过 AI/);
  assert.match(text, /沉睡23 天没用（上次 \d\d-\d\d）/, "个人版说“没用”");
  assert.match(text, /下滑续费风险.*在用的人变少：近 7 日 1 人 · 近 30 日 4 人/);
  assert.match(text, /内部内部 \/ 测试客户：不计入使用统计/);
  assert.ok(page.querySelectorAll(".use-spark").length >= 3, "12 周小趋势（未激活、内部不画）");
  // 最近使用：从未使用写“从未”，不写 0 天
  assert.match(text, /从未/);
  assert.match(text, /昨天/);
  assert.doesNotMatch(text, /0 天前|近 30 日 0 天/);
  // 内部灰标在客户名旁
  assert.ok(page.querySelectorAll(".ed-tag").some((x: any) => x.textContent === "内部"));
  // 信号排（计数在前）
  assert.match(text, /1续费风险快到期且没在用或用得少/);
  // 控制台评审 P0-1：信号名“开通 3 天未用”；“未激活”只出现在“使用”筛选与“使用”列，计数 = usage.label 为 not_activated 的家数
  assert.match(text, /1开通 3 天未用开通满 3 天没人用过 AI/);
  const notAct = CUST_NEW.customers.filter((c: any) => c.usage?.label === "not_activated").length;
  assert.equal((text.match(/未激活/g) ?? []).length, 1 + notAct, "“使用”筛选 1 处 + 每家未激活客户的“使用”格各 1 处");
  assert.match(text, new RegExp(`使用全部\\d+未激活${notAct}新激活`));
  for (const s of page.querySelectorAll(".segmented").filter((x: any) => x.getAttribute("aria-label") !== "使用")) assert.doesNotMatch(s.textContent, /未激活/, "状态、版本筛选里没有“未激活”");
  assert.doesNotMatch(page.querySelector(".need-strip").textContent, /未激活/, "需要关注一排里没有“未激活”");
  assert.match(text, /1沉睡曾用过、近 14 天没人用/);
  // 使用筛选带计数
  assert.match(text, /使用全部5未激活1新激活0稳定使用1下滑1沉睡1席位闲置0续费风险1/);
  // 续费风险（danger）排在最前
  const firstRow = page.querySelector("tbody")?.querySelector("tr")?.textContent ?? "";
  assert.match(firstRow, /丁律师团队/, "续费风险排最前");
  // 首页直达：?filter=renewal_risk / inactive / dormant；?use=stable
  const only = async (params: Record<string, string>) => {
    const p = new FakeEl("div");
    tenants.render(p, { section: "ops", page: "tenants", arg: null, params });
    await settle();
    return rowsOf(p).map((r: any) => r.textContent);
  };
  let rows = await only({ filter: "renewal_risk" });
  assert.equal(rows.length, 1);
  assert.match(rows[0], /丁律师团队/);
  rows = await only({ need: "unused" });
  assert.equal(rows.length, 1);
  assert.match(rows[0], /乙律师事务所/);
  rows = await only({ filter: "inactive" });
  assert.equal(rows.length, 1, "旧地址 ?filter=inactive 照认（= ?need=unused）");
  assert.match(rows[0], /乙律师事务所/);
  rows = await only({ filter: "dormant" });
  assert.equal(rows.length, 1);
  assert.match(rows[0], /丙某/);
  rows = await only({ use: "stable" });
  assert.equal(rows.length, 1);
  assert.match(rows[0], /甲律师团队/);
  // 点“使用 → 沉睡”分段
  page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: null, params: {} });
  await settle();
  const seg = page.querySelectorAll(".segmented").find((s: any) => s.getAttribute("aria-label") === "使用");
  click(seg.querySelectorAll("button").find((b: any) => b.textContent.startsWith("沉睡")));
  await settle();
  rows = rowsOf(page).map((r: any) => r.textContent);
  assert.equal(rows.length, 1);
  assert.match(rows[0], /丙某/);
});

test("控制台评审 P0-2 / P2-12：客户表“最近使用”一行（日期在悬停、从未使用写“从未使用”）、“到期”只写日期（7 天内到期才另起一行）；窄屏首列冻结、行尾“⋯”并进客户格", async () => {
  await boot();
  await asStaff(ALL_READ);
  routes = [[/\/v1\/ops\/customers/, () => CUST_NEW], [/\/v1\/ops\/alerts/, () => ({ alerts: [] })]];
  const tenants = await mod("apps/console/pages/tenants.js");
  let page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: null, params: {} });
  await settle();
  let rows = rowsOf(page).map((r: any) => r.textContent);
  const rowOf = (name: string) => rows.find((x) => x.includes(name)) ?? "";
  assert.match(rowOf("乙律师事务所"), /从未使用/, "从未使用写全（与用户列表同一个说法）");
  assert.match(rowOf("甲律师团队"), /昨天/);
  assert.doesNotMatch(rowOf("甲律师团队"), /昨天\d{4}-\d{2}-\d{2}/, "最近使用的日期放悬停，不另起一行");
  assert.doesNotMatch(rowOf("丁律师团队"), /10 天后/, "10 天后到期：只写日期，“10 天后到期”在悬停");
  const tbl = page.querySelector("table");
  assert.ok(tbl.classList.contains("sticky-first"), "首列冻结");
  assert.ok(!tbl.classList.contains("folded"), "宽屏：行尾“⋯”单列");
  // 窄屏（≤ 1180）：操作列并进首列
  const old = g.matchMedia;
  g.matchMedia = (q: string) => ({ matches: /max-width: 1180px/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
  try {
    page = new FakeEl("div");
    tenants.render(page, { section: "ops", page: "tenants", arg: null, params: {} });
    await settle();
    const t2 = page.querySelector("table");
    assert.ok(t2.classList.contains("folded") && t2.classList.contains("sticky-first"));
    const heads = t2.querySelectorAll("th").length;
    const first = rowsOf(page)[0];
    assert.equal(first.querySelectorAll("td").length, heads, "没有单独的操作列");
    assert.ok(first.querySelectorAll("td")[0].querySelector(".fold-act")?.querySelector(".row-menu-btn"), "“⋯”在首列里");
  } finally {
    g.matchMedia = old;
  }
});

test("控制台评审 P1-4：窄屏（≤ 1180）用户列表、客户详情成员表、电脑表首列冻结，行尾“⋯”（成员表连同选择框）并进首列；宽屏照旧单列", async () => {
  await boot();
  await asStaff(ALL_READ);
  const { deviceTable } = await mod("apps/console/domain.js");
  const devs = [{ device_id: "ten_a_m1_D2", tid: "ten_a", aid: "acc_m1", member_name: "甲主任", platform: "darwin", client_version: "0.13.1", last_seen_on: "2026-12-03", state: "signed_in" }];
  const wide = deviceTable(devs, {});
  assert.ok(wide.querySelector("table").classList.contains("sticky-first"));
  assert.ok(wide.querySelector("th.act") || wide.querySelectorAll("th").some((x: any) => x.classList.contains("act")), "宽屏：操作列单列");
  const old = g.matchMedia;
  g.matchMedia = (q: string) => ({ matches: /max-width: 1180px/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
  try {
    const narrow = deviceTable(devs, {});
    assert.ok(!narrow.querySelectorAll("th").some((x: any) => x.classList.contains("act")), "窄屏：没有单独的操作列");
    assert.ok(narrow.querySelector("tbody").querySelector("td").querySelector(".fold-act"), "电脑表：“⋯”在“电脑”格里");
    // 用户列表
    routes = [[/\/v1\/ops\/people/, () => PEOPLE_NEW]];
    const page = new FakeEl("div");
    (await mod("apps/console/pages/people.js")).render(page, { section: "ops", page: "people", arg: null, params: {} });
    await settle();
    const first = rowsOf(page)[0];
    assert.equal(first.querySelectorAll("td").length, page.querySelectorAll("th").length);
    assert.ok(first.querySelectorAll("td")[0].querySelector(".fold-act"), "用户列表：“⋯”在“用户”格里");
    assert.ok(page.querySelectorAll("th").some((x: any) => x.classList.contains("opt") && /注册于/.test(x.textContent)), "“注册于”可收起（opt）");
  } finally {
    g.matchMedia = old;
  }
});

test("客户列表（旧云端，行里没有 usage）：不出使用列、使用筛选与使用类信号；不出现“0 天”与 NaN", async () => {
  await boot();
  await asStaff(ALL_READ);
  routes = [[/\/v1\/ops\/customers/, () => CUST_OLD], [/\/v1\/ops\/alerts/, () => ({ alerts: [] })]];
  const page = new FakeEl("div");
  (await mod("apps/console/pages/tenants.js")).render(page, { section: "ops", page: "tenants", arg: null, params: {} });
  await settle();
  const text = page.textContent;
  assertNoFake(page, "客户列表（旧云端）");
  const heads = page.querySelectorAll("th").map((x: any) => x.textContent.replace(/[↑↓]/g, ""));
  assert.ok(!heads.includes("使用") && !heads.includes("最近使用"), `旧云端列头：${heads.join("|")}`);
  assert.doesNotMatch(text, /续费风险|沉睡|稳定使用|(?<!\d)0 天/);
  assert.match(text, /甲律师团队/);
});

test("客户详情：“席位 · 在用”、成员使用表（要跟进的在前、未上报写“—”）、上手漏斗卡点、席位闲置；成员表“最近使用”；标为内部客户", async () => {
  await boot();
  await asStaff(ALL_READ);
  let internal = false;
  calls = [];
  routes = [
    [/\/v1\/ops\/tenants\/ten_a\/activity/, () => ({ ...ACT_A, internal })],
    [/\/v1\/ops\/tenants\/ten_a\/internal/, (_u, m, b) => (m === "PUT" ? ((internal = !!b?.internal), { ok: true, tid: "ten_a", internal }) : { error: { code: "bad" } })],
    [/\/v1\/ops\/tenants\/ten_a(\?|$)/, () => detailA(internal)],
    [/\/v1\/ops\/accounts\?/, () => ({ accounts: MEMBERS_A.map((m, i) => ({ aid: m.aid, tid: "ten_a", name: m.name, status: "active", last_login_at: ago(i + 1) })) })],
    [/\/v1\/ops\/people/, () => ({ people: [], page: 1, pages: 1, total: 0 })],
    [/\/v1\/ops\/alerts/, () => ({ alerts: [] })],
  ];
  const tenants = await mod("apps/console/pages/tenants.js");
  let page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab: "overview" } });
  await settle();
  let text = page.textContent;
  assertNoFake(page, "客户详情");
  assert.match(text, /席位 · 在用5 席近 30 日 2 人在用 · 已分配 5/);
  // 使用类的事由 /activity 的 usage 推（席位闲置是 info：收在提示条里）
  assert.match(text, /近 30 日只有 2 人在用（共 5 席）/);
  // 成员使用表：替代“用量最多的成员”
  assert.match(text, /成员使用/);
  assert.doesNotMatch(text, /用量最多的成员/);
  const panelEl = page.querySelectorAll("section.panel").find((s: any) => s.getAttribute("aria-label") === "成员使用");
  const rows = rowsOf(panelEl).map((r: any) => r.textContent);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /乙律师.*长期不活跃.*近 30 日 0 天/, "长期不活跃排最前");
  assert.match(rows[1], /丙律师.*未激活.*从未使用/);
  assert.match(rows[2], /甲主任.*习惯形成.*近 30 日 14 天.*今天.*83$/);
  assert.match(rows[0], /——$/, "客户端未上报：任务 / 交付写“—”");
  const dash = panelEl.querySelectorAll("span.muted").find((x: any) => x.textContent === "—" && /客户端上报.*这位成员的电脑还没上报，不是 0/.test(x.getAttribute("title") ?? ""));
  assert.ok(dash, "“—”悬浮说明来自客户端上报、这位成员还没上报（不是 0）");
  assert.ok(panelEl.querySelectorAll(".wdot.on").length === 4, "甲主任 4 周全亮");
  assert.match(panelEl.textContent, /席位使用率 40%（近 30 日 2\/5 席在用），已分配 5\/5/);
  // 上手漏斗
  assert.match(text, /上手进度/);
  assert.match(text, /首次任务完成卡在这一步 · 引导试一个任务/);
  assert.match(text, /第二周再次使用还没到/);
  assert.ok(page.querySelectorAll(".funnel-step.stuck").length === 1);
  // 成员表：“最近登录”改“最近使用”，悬浮最近登录
  page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab: "members" } });
  await settle();
  text = page.textContent;
  assertNoFake(page, "成员与席位");
  const heads = page.querySelectorAll("th").map((x: any) => x.textContent.replace(/[↑↓]/g, ""));
  assert.ok(heads.includes("最近使用") && !heads.includes("最近登录"), `成员表列头：${heads.join("|")}`);
  assert.ok(page.querySelectorAll("span").some((x: any) => /最近登录 /.test(x.getAttribute("title") ?? "") && /最近使用/.test(x.getAttribute("title") ?? "")), "悬浮里有最近登录");
  // 订阅与账单：标为内部客户（复核由 api.js 处理；这里直接成功）
  page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab: "subscription" } });
  await settle();
  assert.match(page.textContent, /标为内部 \/ 测试客户/);
  click(buttonOf(page, "标为内部客户…"));
  await settle();
  const modal = g.document.querySelector("#modal");
  assert.match(modal.textContent, /内部客户的使用不计入活跃、激活、留存统计，计费照常/);
  const form = modal.querySelector("form");
  for (const f of form.listeners.submit ?? []) await f({ preventDefault() {}, target: form });
  await settle();
  const put = calls.find((c) => c.method === "PUT" && /\/v1\/ops\/tenants\/ten_a\/internal$/.test(c.url));
  assert.ok(put, "发了 PUT /v1/ops/tenants/ten_a/internal");
  assert.deepEqual(put!.body, { internal: true });
  assert.match(page.textContent, /取消内部标记…/, "重读后按钮变成取消");
  assert.ok(page.querySelectorAll(".ed-tag").some((x: any) => x.textContent === "内部"), "页头出“内部”灰标");
});

test("上手漏斗：这家客户的电脑还没上报过使用统计（task_known = false）——“首次任务完成”写“无数据”、不判卡住；没走完五步不写“上手顺利”；开通不满 3 天写“进行中”（P1-6）", async () => {
  await boot();
  await asStaff(ALL_READ);
  const act = (funnel: any, events_since: string | null) => ({ ...ACT_A, coverage: { ...ACT_A.coverage, events_since }, funnel });
  let cur: any = act({ opened_at: ago(3), admin_desktop_first_at: ago(3), effective_first_at: ago(2), task_done_first_at: null, second_week_return_at: null, task_known: false, stuck: null }, null);
  routes = [
    [/\/v1\/ops\/tenants\/ten_a\/activity/, () => cur],
    [/\/v1\/ops\/tenants\/ten_a(\?|$)/, () => detailA(false)],
    [/\/v1\/ops\/accounts\?/, () => ({ accounts: [] })],
    [/\/v1\/ops\/people/, () => ({ people: [], page: 1, pages: 1, total: 0 })],
    [/\/v1\/ops\/alerts/, () => ({ alerts: [] })],
  ];
  const tenants = await mod("apps/console/pages/tenants.js");
  const show = async () => {
    const page = new FakeEl("div");
    tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab: "overview" } });
    await settle();
    return page;
  };
  let page = await show();
  let text = page.textContent;
  assertNoFake(page, "上手漏斗（未上报）");
  assert.match(text, /首次任务完成无数据 · 这家客户的电脑还没上报过使用统计/);
  assert.doesNotMatch(text, /卡在这一步/, "不知道不等于卡住");
  assert.equal(page.querySelectorAll(".funnel-step.stuck").length, 0);
  assert.doesNotMatch(text, /上手顺利/, "五步没走完不写“上手顺利”");
  // 第二周还没到期、其余都走完：既不卡住，也不写“上手顺利”
  cur = act({ opened_at: ago(5), admin_desktop_first_at: ago(5), effective_first_at: ago(4), task_done_first_at: ago(4), second_week_return_at: null, task_known: true, stuck: null }, "2026-12-01");
  page = await show();
  text = page.textContent;
  assert.match(text, /第二周再次使用进行中 · 首次有效使用满 14 天还没回来才算卡住/);
  assert.doesNotMatch(text, /上手顺利|卡在这一步/);
  // 控制台评审 P1-6：今天开通、还没用过——控制面不判卡住（开通满 3 天才判），这一步写“进行中”，后面的写“还没到”
  cur = act({ opened_at: ago(0), admin_desktop_first_at: ago(0), effective_first_at: null, task_done_first_at: null, second_week_return_at: null, task_known: true, stuck: null, opened_days: 0, stuck_after_days: 3 }, "2026-12-01");
  page = await show();
  text = page.textContent;
  assert.match(text, /首次有效使用进行中 · 今天开通，满 3 天还没走到才算卡住/);
  assert.match(text, /首次任务完成还没到/);
  assert.match(text, /第二周再次使用还没到/);
  assert.doesNotMatch(text, /卡在这一步/);
  assert.equal(page.querySelectorAll(".funnel-step.current").length, 1);
  // 满 3 天：控制面判卡住，照写“卡在这一步”
  cur = act({ opened_at: ago(3), admin_desktop_first_at: ago(3), effective_first_at: null, task_done_first_at: null, second_week_return_at: null, task_known: true, stuck: "effective", opened_days: 3, stuck_after_days: 3 }, "2026-12-01");
  page = await show();
  text = page.textContent;
  assert.match(text, /首次有效使用卡在这一步 · 带做第一次问答或示例任务/);
  assert.equal(page.querySelectorAll(".funnel-step.current").length, 0);
  // 五步都走完：才写“上手顺利”
  cur = act({ opened_at: ago(25), admin_desktop_first_at: ago(25), effective_first_at: ago(24), task_done_first_at: ago(24), second_week_return_at: ago(10), task_known: true, stuck: null }, "2026-12-01");
  page = await show();
  assert.match(page.textContent, /上手顺利：五步都走完了/);
});

test("控制台评审 P2-2 / P2-11：律所根未备份——“要处理的事”只写短句加“去看电脑”，后果长说明只在“负责人”卡下一次；客户列表“需要关注”有这一项、?need=root 可筛", async () => {
  await boot();
  await asStaff(ALL_READ);
  const { SINGLE_ADMIN_DEVICE_TIP } = await mod("apps/console/domain.js");
  routes = [
    [/\/v1\/ops\/tenants\/ten_a\/activity/, () => ACT_A],
    [/\/v1\/ops\/tenants\/ten_a(\?|$)/, () => ((d) => ({ ...d, tenant: { ...d.tenant, admin_devices: 1, root_holders: 1, root_packages: 0 } }))(detailA(false))],
    [/\/v1\/ops\/accounts\?/, () => ({ accounts: [] })],
    [/\/v1\/ops\/people/, () => ({ people: [], page: 1, pages: 1, total: 0 })],
    [/\/v1\/ops\/alerts/, () => ({ alerts: [] })],
  ];
  const tenants = await mod("apps/console/pages/tenants.js");
  let page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab: "overview" } });
  await settle();
  let text = page.textContent;
  const strip = page.querySelector(".tip-strip");
  assert.ok(strip, "只有提示级的事：收成一行提示条");
  assert.match(strip.textContent, /律所根只在一台电脑上，未导出恢复包去看电脑/);
  assert.doesNotMatch(strip.textContent, /全所将无法确认新电脑/, "提示条里不再写后果长说明");
  assert.equal(text.split(SINGLE_ADMIN_DEVICE_TIP).length - 1, 1, "后果长说明全页只出现一次（“负责人”卡下）");
  // 客户列表：“需要关注”一排里有“律所根未备份”，点 ?need=root 只剩这一家
  const rowsAll = CUST_NEW.customers.map((c: any, i: number) => (i === 0 ? { ...c, needs: [...(c.needs ?? []), { code: "single_admin_device", level: "info", count: 1 }] } : c));
  routes = [[/\/v1\/ops\/customers/, () => ({ ...CUST_NEW, customers: rowsAll })], [/\/v1\/ops\/alerts/, () => ({ alerts: [] })]];
  page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: null, params: {} });
  await settle();
  assert.match(page.querySelector(".need-strip").textContent, /1律所根未备份没离线备份或情况未知/);
  page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: null, params: { need: "root" } });
  await settle();
  const names = rowsOf(page).map((r: any) => r.textContent);
  assert.equal(names.length, 1, names.join(" | "));
  assert.match(page.textContent, /只看：律所根未备份/);
});

test("控制台评审 P2-4（A3 §4.5）：用量页签“每周在用成员数”（12 周，账本前的段不画）、按成员表“近 30 日天数”；旧云端没有 /activity 不出", async () => {
  await boot();
  await asStaff(ALL_READ);
  let act: any = { ...ACT_A, weekly_active: [null, null, 1, 2, 3, 3, 4, 3, 3, 3, 3, 2] };
  routes = [
    [/\/v1\/ops\/tenants\/ten_a\/activity/, () => act],
    [/\/v1\/ops\/tenants\/ten_a(\?|$)/, () => detailA(false)],
    [/\/v1\/ops\/accounts\?/, () => ({ accounts: [] })],
    [/\/v1\/ops\/people/, () => ({ people: [], page: 1, pages: 1, total: 0 })],
    [/\/v1\/ops\/alerts/, () => ({ alerts: [] })],
  ];
  const tenants = await mod("apps/console/pages/tenants.js");
  const show = async () => {
    const page = new FakeEl("div");
    tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab: "usage" } });
    await settle();
    return page;
  };
  let page = await show();
  assertNoFake(page, "用量页签（每周在用）");
  const wk = page.querySelectorAll("section.panel").find((x: any) => x.getAttribute("aria-label") === "每周在用成员数");
  assert.ok(wk, "有“每周在用成员数”");
  assert.match(wk.textContent, new RegExp(`7 天一段，截至 ${TODAY}；账本启用之前的段不画（无数据，不是 0）`));
  assert.ok(wk.querySelector(".legend")?.textContent.includes("在用成员数"), "柱图（画在浏览器里量过；这里的 DOM 垫片不排版）");
  const acct = page.querySelectorAll("section.panel").find((x: any) => x.getAttribute("aria-label") === "按成员");
  assert.ok(acct.querySelectorAll("th").some((x: any) => /近 30 日天数/.test(x.textContent)));
  assert.match(rowsOf(acct)[0].textContent, /甲主任.*14 天$/);
  // 一根柱都没有（账本前无数据、之后都是 0）：不说“全为 0”
  act = { ...ACT_A, weekly_active: [null, null, null, null, null, null, null, null, null, null, null, 0] };
  page = await show();
  const wk0 = page.querySelectorAll("section.panel").find((x: any) => x.getAttribute("aria-label") === "每周在用成员数");
  assert.match(wk0.textContent, /近 12 周没有成员用过 AI账本启用之后的段都是 0；之前的段无数据/);
  assert.doesNotMatch(wk0.textContent, /全为 0/);
  // 旧云端：没有 /activity——不出这两样
  act = null;
  routes[0] = [/\/v1\/ops\/tenants\/ten_a\/activity/, () => { throw Object.assign(new Error("404"), { status: 404 }); }];
  page = await show();
  assert.ok(!page.querySelectorAll("section.panel").some((x: any) => /每周在用/.test(x.getAttribute("aria-label") ?? "")));
  assert.doesNotMatch(page.textContent, /近 30 日天数/);
});

test("客户详情（旧云端：没有 /activity、tenant 不带 internal）：照旧——席位格、用量最多的成员、成员表最近登录；不出漏斗与内部开关", async () => {
  await boot();
  await asStaff(ALL_READ);
  routes = [
    [/\/v1\/ops\/tenants\/ten_a(\?|$)/, () => detailA(undefined)],
    [/\/v1\/ops\/accounts\?/, () => ({ accounts: MEMBERS_A.map((m) => ({ aid: m.aid, tid: "ten_a", name: m.name, status: "active", last_login_at: ago(1) })) })],
    [/\/v1\/ops\/people/, () => ({ people: [], page: 1, pages: 1, total: 0 })],
    [/\/v1\/ops\/alerts/, () => ({ alerts: [] })],
  ];
  const tenants = await mod("apps/console/pages/tenants.js");
  for (const tab of ["overview", "members", "subscription"]) {
    const page = new FakeEl("div");
    tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab } });
    await settle();
    const text = page.textContent;
    assertNoFake(page, `客户详情（旧云端 ${tab}）`);
    assert.doesNotMatch(text, /成员使用|上手进度|席位 · 在用|标为内部|内部客户|(?<!\d)0 天/);
    if (tab === "overview") assert.match(text, /席位5 \/ 5.*用量最多的成员/);
    if (tab === "members") assert.ok(page.querySelectorAll("th").some((x: any) => x.textContent.replace(/[↑↓]/g, "") === "最近登录"));
  }
});

test("用户列表：“最近使用”（悬浮最近登录）缺省倒序、“使用”列（标签 + 一句话 + 4 周圆点 + 只用问答）、使用筛选（?usage=，计数取 usage_counts）", async () => {
  await boot();
  await asStaff(ALL_READ);
  calls = [];
  routes = [[/\/v1\/ops\/people/, (u) => {
    const want = new URL(u).searchParams.get("usage");
    return want ? { ...PEOPLE_NEW, people: PEOPLE_NEW.people.filter((p) => p.usage.label === want || (want === "qa_only" && p.usage.qa_only)), total: 1 } : PEOPLE_NEW;
  }]];
  const people = await mod("apps/console/pages/people.js");
  const page = new FakeEl("div");
  people.render(page, { section: "ops", page: "people", arg: null, params: {} });
  await settle();
  const text = page.textContent;
  assertNoFake(page, "用户列表");
  const heads = page.querySelectorAll("th").map((x: any) => x.textContent);
  assert.ok(heads.includes("使用") && heads.some((x: string) => /^最近使用↓$/.test(x)) && !heads.some((x: string) => /最近登录/.test(x)), `列头：${heads.join("|")}`);
  assert.match(text, /使用全部4未激活1新激活0习惯形成1偶尔使用1下滑0沉睡1只用问答1/);
  assert.match(text, /习惯形成近 4 周每周都在用，近 30 日 14 天/);
  assert.match(text, /沉睡23 天没用（上次 \d\d-\d\d）/);
  assert.match(text, /未激活已登录客户端，还没用过 AI/);
  assert.match(text, /偶尔使用只用问答近 30 日 4 天/);
  assert.match(text, /从未使用/);
  assert.doesNotMatch(text, /0 天前/);
  // 缺省按最近使用倒序：从未使用排最后
  const names = rowsOf(page).map((r: any) => r.querySelector("b")?.textContent);
  assert.equal(names.at(-1), "王律师");
  assert.equal(names[0], "张律师");
  // 圆点：未激活不画，其余 4 个一组
  assert.equal(page.querySelectorAll(".wdots").length, 3);
  // 悬浮最近登录
  assert.ok(page.querySelectorAll("span").some((x: any) => /最近使用 .*；最近登录 /.test(x.getAttribute("title") ?? "")));
  // 点“沉睡”：服务端筛选 ?usage=dormant
  const seg = page.querySelectorAll(".segmented").find((s: any) => s.getAttribute("aria-label") === "使用");
  click(seg.querySelectorAll("button").find((b: any) => b.textContent.startsWith("沉睡")));
  await settle();
  assert.ok(calls.some((c) => /\/v1\/ops\/people\?.*usage=dormant/.test(c.url)));
  assert.equal(rowsOf(page).length, 1);
  assert.match(page.textContent, /李律师/);
});

test("用户列表（旧云端，没有 usage 与 usage_counts）：照旧“最近登录”，不出使用列与筛选，不出现 NaN / 0 天", async () => {
  await boot();
  await asStaff(ALL_READ);
  calls = [];
  routes = [[/\/v1\/ops\/people/, () => PEOPLE_OLD]];
  const people = await mod("apps/console/pages/people.js");
  const page = new FakeEl("div");
  people.render(page, { section: "ops", page: "people", arg: null, params: { usage: "" } });
  await settle();
  assertNoFake(page, "用户列表（旧云端）");
  const heads = page.querySelectorAll("th").map((x: any) => x.textContent.replace(/[↑↓]/g, ""));
  assert.ok(heads.includes("最近登录") && !heads.includes("使用") && !heads.includes("最近使用"), `旧云端列头：${heads.join("|")}`);
  assert.doesNotMatch(page.textContent, /只用问答|习惯形成|(?<!\d)0 天/);
});

test("用户详情：第 4 格“最近使用”（副文最近登录）、“使用”段（标签与下一步、12 周点阵、里程碑含“约”、近 30 日任务数）、会话“最近在线”", async () => {
  await boot();
  await asStaff(ALL_READ);
  routes = [[/\/v1\/ops\/people\/acc_p1/, () => personDetail(USAGE_DETAIL)]];
  const people = await mod("apps/console/pages/people.js");
  let page = new FakeEl("div");
  people.render(page, { section: "ops", page: "people", arg: "acc_p1", params: {} });
  await settle();
  let text = page.textContent;
  assertNoFake(page, "用户详情");
  assert.match(text, /最近使用昨天最近登录 3 天前/);
  assert.match(text, /下滑近 2 周每周 1 天，之前每周 3\.8 天/);
  assert.match(text, /下一步：回访：是否遇到问题，或换了别的工具/);
  assert.equal(page.querySelectorAll(".wcell").length, 12, "12 周点阵");
  assert.match(text, /首次有效使用约 \d{4}-\d{2}-\d{2}/, "近似里程碑写“约”");
  assert.match(text, /首次任务完成还没有/);
  assert.match(text, /任务发起7任务完成5 · 另 1 个未完成成果交付复核通过 2 · 导出 3新开事项2/);
  // 会话：“最近活动”改“最近在线”，表头说明
  assert.doesNotMatch(text, /最近活动/);
  assert.match(text, /最近在线：客户端每 2 分钟核对一次，表示在线，不表示在用/);
  assert.ok(page.querySelectorAll("th").some((x: any) => x.textContent.startsWith("最近在线") && /不表示在用/.test(x.getAttribute("title") ?? "")));
  // 客户端没上报过：任务数与任务类里程碑写“—”，不写 0
  routes = [[/\/v1\/ops\/people\/acc_p1/, () => personDetail({ ...USAGE_DETAIL, counts_30d: null, events_since: null })]];
  page = new FakeEl("div");
  people.render(page, { section: "ops", page: "people", arg: "acc_p1", params: {} });
  await settle();
  text = page.textContent;
  assertNoFake(page, "用户详情（未上报）");
  assert.match(text, /近 30 日任务与交付：—（还没收到这个人电脑上报的使用统计）/);
  assert.doesNotMatch(text, /近 30 日近 30 日|近 30 日任务与交付数/, "控制台评审 P2-5：没数时不留空的“近 30 日”小标题");
  assert.match(text, /首次任务完成—首次成果交付—/);
  assert.doesNotMatch(text, /任务发起0/);
  // 旧云端：没有 usage——第 4 格照旧“最近登录”，不出“使用”段
  routes = [[/\/v1\/ops\/people\/acc_p1/, () => personDetail(null)]];
  page = new FakeEl("div");
  people.render(page, { section: "ops", page: "people", arg: "acc_p1", params: {} });
  await settle();
  text = page.textContent;
  assertNoFake(page, "用户详情（旧云端）");
  assert.match(text, /最近登录3 天前/);
  assert.doesNotMatch(text, /最近使用|近 12 周|里程碑/);
  assert.match(text, /最近在线/);
});

test("团队管理员：概览“近 30 日在用 N 人”（不再写近 7 日登录）、成员表“最近使用”（只到日 + 近 30 日在用 / 没在用，悬浮最近登录）；电脑“最近在线”拆口径；旧云端照旧", async () => {
  await boot();
  const { ctx } = await mod("apps/console/domain.js");
  Object.assign(ctx, { kind: "member", firmRole: "admin", me: { kind: "member", workspace: { kind: "team", member_device_policy: "auto" } }, perms: new Set() });
  const MEM = [
    { aid: "acc_f1", name: "甲律师", role: "admin", status: "active", last_login_at: ago(1), in_use_30d: true, last_used_on: bjDay(Date.now() - 2 * DAY), seat_used: true, devices: [{ device_id: "dev_f1", name: null, version: "0.14.0", platform: "darwin", last_seen_on: bjDay(), last_seen_at: ago(0), state: "signed_in", registered_at: ago(30) }] },
    { aid: "acc_f2", name: "乙律师", role: "lawyer", status: "active", last_login_at: ago(5), in_use_30d: false, last_used_on: null, seat_used: true, devices: [] },
  ];
  const ovOf = (inUse: boolean) => ({ firm: { name: "甲团队", status: "active" }, quota: { used_ratio: 0.2 }, plan: { label: "标准" }, counts: { members: 2, active_7d: 2, devices: 1, pending_joins: 0, ...(inUse ? { in_use_30d: 1 } : {}) }, seats: { total: 5, used: 2 } });
  routes = [
    [/\/v1\/firm\/overview/, () => ovOf(true)],
    [/\/v1\/firm\/devices/, () => ({ devices: [] })],
    [/\/v1\/firm\/members/, () => ({ members: MEM, pending_joins: [] })],
    [/\/v1\/team\/invites/, () => ({ invites: [] })],
  ];
  let page = new FakeEl("div");
  (await mod("apps/console/pages/firm-overview.js")).render(page, { section: "firm", page: "overview", arg: null, params: {} });
  await settle();
  assertNoFake(page, "团队概览");
  assert.match(page.textContent, /近 30 日在用 1 人/);
  assert.doesNotMatch(page.textContent, /近 7 日登录/);
  page = new FakeEl("div");
  (await mod("apps/console/pages/firm-members.js")).render(page, { section: "firm", page: "members", arg: null, params: {} });
  await settle();
  assertNoFake(page, "团队成员");
  const heads = page.querySelectorAll("th").map((x: any) => x.textContent.replace(/[↑↓]/g, ""));
  assert.ok(heads.includes("最近使用") && !heads.includes("最近登录"), `团队成员列头：${heads.join("|")}`);
  assert.match(page.textContent, /2 天前近 30 日在用/);
  assert.match(page.textContent, /从未使用近 30 日没在用/);
  assert.ok(page.querySelectorAll("div").some((x: any) => /最近登录 /.test(x.getAttribute("title") ?? "")));
  // 旧云端：没有 in_use_30d
  routes = [
    [/\/v1\/firm\/overview/, () => ovOf(false)],
    [/\/v1\/firm\/devices/, () => ({ devices: [] })],
    [/\/v1\/firm\/members/, () => ({ members: MEM.map(({ in_use_30d: _a, last_used_on: _b, ...m }) => m), pending_joins: [] })],
    [/\/v1\/team\/invites/, () => ({ invites: [] })],
  ];
  page = new FakeEl("div");
  (await mod("apps/console/pages/firm-overview.js")).render(page, { section: "firm", page: "overview", arg: null, params: {} });
  await settle();
  assertNoFake(page, "团队概览（旧云端）");
  assert.match(page.textContent, /近 7 日登录 \d+ 人/, "旧云端照旧写登录（如实），不写成在用");
  assert.doesNotMatch(page.textContent, /在用/);
});

test("控制台评审 P2-7：“账号与安全”登录位置按上报的系统写“客户端（macOS）/（Windows）”，不再一律写“Windows 客户端”", async () => {
  await boot();
  await asStaff(ALL_READ);
  const sess = (sid: string, kind: string, client: any) => ({ sid, kind, client, created_at: ago(1), last_seen_at: ago(0), current: false });
  routes = [[/\/v1\/auth\/me/, () => ({ account: { aid: "acc_x", name: "甲", email: "a@x.test", roles: [], created_at: ago(30), last_login_at: ago(0) }, sessions: [sess("s1", "desktop", { platform: "darwin", version: "0.13.1" }), sess("s2", "desktop", { platform: "win32", version: "0.13.1" }), sess("s3", "desktop", null), sess("s4", "web", null)] })]];
  const page = new FakeEl("div");
  (await mod("apps/console/pages/me-security.js")).render(page);
  await settle();
  const text = page.textContent;
  assertNoFake(page, "账号与安全");
  assert.match(text, /客户端（macOS）0\.13\.1/);
  assert.match(text, /客户端（Windows）0\.13\.1/);
  assert.doesNotMatch(text, /Windows 客户端|darwin|win32/);
});

test("控制台评审 P2-8：交接列——在职成员没上报写“—”（不写“未上报”）；离开团队的照写“已离开团队”；有计数照写", async () => {
  const { handoverCell } = await mod("apps/console/domain.js");
  assert.equal(handoverCell({ name: "甲", status: "active" }).textContent, "—");
  assert.equal(handoverCell({ name: "甲", status: "active", handover: { reported_at: null } }).textContent, "—");
  assert.match(handoverCell({ name: "丁", status: "disabled", disabled_kind: "left" }).textContent, /已离开团队本人退出/);
  assert.match(handoverCell({ name: "乙", handover: { sole_owner_matters: 2, controller_matters: 1, reported_at: "2026-11-28T00:00:00Z" } }).textContent, /3 个事项未交接/);
});

test("控制台评审 P2-9：团队用量页“有调用的成员”（不叫“活跃成员”，与“在用”分开）", async () => {
  await boot();
  const { ctx } = await mod("apps/console/domain.js");
  Object.assign(ctx, { kind: "member", firmRole: "admin", me: { kind: "member", workspace: { kind: "team" } }, perms: new Set() });
  routes = [
    [/\/v1\/firm\/usage\/summary/, () => ({ totals: { requests: 5, tokens_in: 100, tokens_out: 20, value_cny: 1 }, daily: [], by_member: [{ aid: "acc_1", name: "甲", requests: 3 }, { aid: "acc_2", name: "乙", requests: 0 }], by_model: [] })],
    [/\/v1\/firm\/members/, () => ({ members: [], pending_joins: [] })],
  ];
  const page = new FakeEl("div");
  (await mod("apps/console/pages/firm-usage.js")).render(page, { section: "firm", page: "usage", arg: null, params: {} });
  await settle();
  assertNoFake(page, "团队用量");
  assert.match(page.textContent, /有调用的成员1近 \d+ 日有 AI 调用/);
  assert.doesNotMatch(page.textContent, /活跃成员|有请求的成员/);
});

test("控制台评审第一轮（既有缺陷）：网页注册——团队邀请码放进 team_invite_code、开通码照放 code；个人版注册后的下一步不提“律所”", async () => {
  await boot();
  for (const id of ["auth-card", "boot", "app", "auth"]) {
    if (body.querySelector(`#${id}`)) continue;
    const d = new FakeEl("div");
    d.setAttribute("id", id);
    body.append(d);
  }
  const auth = await mod("apps/console/auth.js");
  let authed: any = null;
  auth.initAuth({ onAuthed: (r: any) => void (authed = r), meta: { registration: "open" } });
  const card = body.querySelector("#auth-card");
  const fill = async (code: string) => {
    auth.showRegister();
    const set = (id: string, v: string) => void (card.querySelector(`#${id}`).value = v);
    set("rg-email", "ren@b75.test");
    set("rg-name", "壬");
    set("rg-code", code);
    set("rg-pw", "Lawyer2026secure");
    set("rg-again", "Lawyer2026secure");
    calls = [];
    for (const f of card.querySelector("form").listeners.submit ?? []) await f({ preventDefault() {} });
    await settle();
    return calls.find((c) => /\/v1\/auth\/register/.test(c.url))?.body;
  };
  // 个人版（不带码）：下一步写“在客户端登录一次即开通”，整张卡不出现“律所”
  routes = [[/\/v1\/auth\/register/, () => ({ ok: true, kind: "member", session_token: "kws1.p", account: { email: "ren@b75.test", org: { name: "壬的工作室" } }, onboarding: { state: "needs_founder_setup", tid: "ten_p", firm: { name: "壬的工作室" } }, workspace: { kind: "personal" } })]];
  let sent = await fill("");
  assert.ok(sent && !("code" in sent) && !("team_invite_code" in sent), JSON.stringify(sent));
  assert.match(card.textContent, /下一步：在客户端登录一次即开通/);
  assert.match(card.textContent, /第一次登录即在这台电脑上开通你的个人工作室，不用开通码/);
  assert.doesNotMatch(card.textContent, /律所|Windows 客户端/);
  // 团队邀请码（16 位）：放 team_invite_code，不放 code
  routes = [[/\/v1\/auth\/register/, () => ({ ok: true, kind: "member", session_token: "kws1.t", account: { email: "ren@b75.test" }, onboarding: { state: "needs_device_auto", tid: "ten_t" }, workspace: { kind: "team" } })]];
  sent = await fill("abcd-efgh-jkmn-pqrs");
  assert.deepEqual([sent.team_invite_code, "code" in sent], ["abcd-efgh-jkmn-pqrs", false]);
  assert.equal(authed?.session_token, "kws1.t", "入组直接进控制台");
  // 律所开通码（20 位）：照放 code；凭开通码的负责人下一步仍是“完成律所开通”
  routes = [[/\/v1\/auth\/register/, () => ({ ok: true, kind: "member", session_token: "kws1.f", account: { email: "ren@b75.test" }, onboarding: { state: "needs_founder_setup", tid: "ten_f", firm: { name: "某律所" } }, workspace: { kind: "team" } })]];
  sent = await fill("ABCD-EFGH-JKMN-PQRS-TVWX");
  assert.deepEqual([sent.code, "team_invite_code" in sent], ["ABCD-EFGH-JKMN-PQRS-TVWX", false]);
  assert.match(card.textContent, /下一步：在客户端完成律所开通/);
});

test("口径改名（A3 §4.7）：个人“账号与安全”会话列改“最近在线”；电脑列一列一种口径（报到日 + 另起一行“调用或登录”）", async () => {
  const src = (rel: string) => readFileSync(join(root, rel), "utf8");
  assert.doesNotMatch(src("apps/console/pages/me-security.js"), /label: "最近活动"/);
  assert.match(src("apps/console/pages/me-security.js"), /label: "最近在线", title: `\$\{SESSION_SEEN_TIP\}/);
  assert.doesNotMatch(src("apps/console/pages/people.js"), /label: "最近活动"/);
  const { deviceSeenCell } = await mod("apps/console/domain.js");
  const cell = deviceSeenCell(bjDay(), new Date(Date.now() - 3 * 60_000).toISOString());
  assert.equal(cell.textContent, "今天调用或登录 3 分钟前");
  assert.equal(deviceSeenCell(null, null).textContent, "从未在线");
});

test("控制台第二轮 P1-A / P2-7 / P2-10：系统页“平台访问记录”显示接口返回的成功与被拒（不再恒为“没有访问记录”）；数字与单位不拆行而文字不变；占比与短金额口径一致", async () => {
  await boot();
  await asStaff([...ALL_READ, "system.read"]);
  routes = [
    [/\/v1\/ops\/system/, () => ({ deployment: "dev", server_version: "1.10.0", started_at: ago(0), usage_book: { rows_loaded: 3, load_errors: 0 }, client_versions: {}, quota_counters: {}, access_log: [
      { at: ago(0), action: "tenant.internal_set", operator: "stf_view", email: "view@csi.example.cn", tid: "ten_probe", target: null, result: "rejected:perm_denied" },
      { at: ago(0), action: "tenant.list", operator: "stf_admin", email: "admin@csi.example.cn", tid: null, target: null, result: "ok", sod: "admin_override" },
    ] })],
    [/\/v1\/ops\/settings/, () => ({ registration: "code", clients: { min_version: null }, mail: { configured: false } })],
  ];
  const page = new FakeEl("div");
  (await mod("apps/console/pages/system.js")).render(page);
  await settle();
  const text = page.textContent;
  assertNoFake(page, "系统");
  assert.doesNotMatch(text, /没有访问记录/);
  assert.match(text, /被拒 · 没有权限/);
  assert.match(text, /ten_probe/);
  assert.match(text, /成功复核放行/);
  const { glue, fmt } = await mod("apps/console/ui.js");
  const g = (s: string) => { const el = new FakeEl("span"); const out = glue(s); el.append(...(Array.isArray(out) ? out : [out])); return el; };
  for (const s of ["12-03 第一次使用，已用 1 天", "近 30 日 1/3 席在用", "已用 1 / 共 3 席"]) assert.equal(g(s).textContent, s, "文字本身不变");
  assert.ok(g("已用 1 / 共 3 席").querySelectorAll("span").some((x: any) => x.textContent === "共 3 席"), "“共 3 席”整段不拆");
  assert.equal(fmt.share(0, 0.004), "<0.1%");
  assert.equal(fmt.share(0, 0), "0%");
  assert.equal(fmt.share(0.25, 21), "25%");
  assert.equal(fmt.cnyShort(0.2), "¥0.2");
  assert.equal(fmt.cnyShort(84), "¥84");
  assert.equal(fmt.cnyShort(252.4), "¥252");
});

test("控制台第三轮 P1-A′ / P2-A / P2-B / P2-C：访问记录按“全部 / 被拒 / 改动”筛、一页 50 条可再显示；筛空写明留存口径；只读员看不到记录只见说明；额度条用量很小时不写 0%", async () => {
  await boot();
  await asStaff([...ALL_READ, "system.read", "staff.manage"]);
  const log = [
    { at: ago(0), action: "quota.boost", operator: "stf_view", email: "view@csi.example.cn", tid: "ten_probe", target: null, result: "rejected:perm_denied", write: true },
    { at: ago(0), action: "tenant.internal_set", operator: "stf_admin", email: "admin@csi.example.cn", tid: "ten_probe", target: null, result: "ok", write: true },
    { at: ago(0), action: "staff.login", operator: "stf_admin", email: "admin@csi.example.cn", tid: null, target: null, result: "ok", write: true },
    ...Array.from({ length: 57 }, (_, i) => ({ at: ago(0.001 * (i + 1)), action: "tenant.list", operator: "stf_admin", email: "admin@csi.example.cn", tid: null, target: null, result: "ok" })),
  ];
  let sys: Record<string, unknown> = { deployment: "dev", server_version: "1.10.0", started_at: ago(0), usage_book: { rows_loaded: 3, load_errors: 0 }, client_versions: {}, quota_counters: {}, access_log: log, access_log_keep: { routine: 500, notable: 1000 } };
  routes = [
    [/\/v1\/ops\/system/, () => sys],
    [/\/v1\/ops\/settings/, () => ({ registration: "code", clients: { min_version: null }, mail: { configured: false } })],
  ];
  const page = new FakeEl("div");
  (await mod("apps/console/pages/system.js")).render(page);
  await settle();
  assertNoFake(page, "系统");
  const fmt0 = (await mod("apps/console/ui.js")).fmt.full as (s: string) => string;
  const tbl = () => page.querySelectorAll("table").at(-1);
  assert.equal(rowsOf(tbl()).length, 50, "一页 50 条");
  assert.match(page.textContent, /已显示 50 \/ 60 条/);
  assert.match(page.textContent, /常规读取留最近 500 条，被拒与改动留最近 1,000 条（重启后从审计文件末尾补回）/);
  // 第四轮 P2-E：点“时间”改成正序，先排全部 60 条再截前 50 条——第一行是最早的那条
  click(buttonOf(tbl(), /^时间/));
  assert.match(rowsOf(tbl())[0].textContent, new RegExp(fmt0(log.at(-1)!.at)));
  click(buttonOf(tbl(), /^时间/));
  // 第四轮 P2-B′：“结果”在第二列
  assert.match(tbl().querySelectorAll("th")[1].textContent, /^结果/);
  assert.match(page.textContent, /全部60被拒1改动3/);
  click(buttonOf(page, "再显示 10 条"));
  assert.equal(rowsOf(tbl()).length, 60);
  assert.doesNotMatch(page.textContent, /再显示/);
  click(buttonOf(page, /^被拒/));
  assert.equal(rowsOf(tbl()).length, 1);
  assert.match(page.textContent, /被拒 · 没有权限/);
  click(buttonOf(page, /^改动/));
  assert.equal(rowsOf(tbl()).length, 3, "改动 = 写操作（含被拒的写、人员登录）");
  assert.ok(tbl().classList.contains("sticky-first"), "窄屏横向滚动时首列（时间）冻结");
  // 按页面上看到的字筛：输入“被拒”（结果代码是 rejected:…）也找得到
  click(buttonOf(page, /^全部/));
  const box = page.querySelectorAll("input")[0];
  box.value = "被拒";
  for (const f of box.listeners.input ?? []) f({ target: box, currentTarget: box });
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(rowsOf(tbl()).length, 1, "搜“被拒”");
  // 筛空：说清楚是“最近的记录里”没有，以及留存口径
  const { render } = await mod("apps/console/pages/system.js");
  const page2 = new FakeEl("div");
  log.splice(0, 1);
  render(page2);
  await settle();
  click(buttonOf(page2, /^被拒/));
  assert.match(page2.textContent, /最近的记录里没有符合的（常规读取只留最近 500 条，被拒与改动留最近 1,000 条/);
  // 只读员：接口回 null，页面只写说明，不出搜索框
  await asStaff([...ALL_READ, "system.read"]);
  sys = { ...sys, access_log: null, access_log_keep: undefined, access_log_need: "staff.manage" };
  const page3 = new FakeEl("div");
  render(page3);
  await settle();
  assertNoFake(page3, "系统（只读员）");
  assert.match(page3.textContent, /要有“人员与权限”权限才能看/);
  assert.doesNotMatch(page3.textContent, /没有访问记录|admin@csi/);
  assert.equal(page3.querySelectorAll("input").length, 0);
  // P2-C：服务端比例四舍五入成 0 而确有用量——按用量 / 总额现算
  const { usedRatio, meter } = await mod("apps/console/ui.js");
  assert.ok(usedRatio({ ratio: 0, used: 0.004, total: 84 }) > 0);
  assert.equal(usedRatio({ ratio: 0, used: 0, total: 84 }), 0);
  assert.equal(usedRatio({ ratio: 0.25, used: 21, total: 84 }), 0.25);
  const m = meter({ ratio: 0, used: 0.004, total: 84, unit: "cny", compact: true });
  assert.match(m.textContent, /^<0\.1%/);
  assert.doesNotMatch(m.textContent, /剩 100%/);
  // 第四轮 P3-4：剩余 99% 以上保留一位，与“已用 <0.1%”对得上
  const { fmt: f2 } = await mod("apps/console/ui.js");
  assert.equal(f2.left(1 - 0.00013), "99.9%");
  assert.equal(f2.left(0.58), "58%");
  assert.equal(f2.left(1), "100%");
  // 第四轮 P2-F：被拒的记录不挂“复核放行”（那是“这次要求了复核、通过后放行”）
  const page4 = new FakeEl("div");
  sys = { ...sys, access_log: [{ at: ago(0), action: "tenant.internal_set", operator: "stf_admin", email: "admin@csi.example.cn", tid: "ten_probe", target: null, result: "rejected:reauth_required", sod: "admin_override", write: true }], access_log_keep: { routine: 500, notable: 1000 }, access_log_need: undefined };
  await asStaff([...ALL_READ, "system.read", "staff.manage"]);
  render(page4);
  await settle();
  assert.match(page4.textContent, /被拒 · 要先复核/);
  assert.doesNotMatch(page4.textContent, /复核放行/);
});

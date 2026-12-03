/**
 * 控制台渲染用例（第 72 批评审第二轮）：用一个极简 DOM 垫片把页面模块真的渲染一遍，抓“变量未定义”这类只在渲染时才暴露的错误。
 *   - 本所 · 电脑：待确认共享的电脑（issuer = account_ca）能出来，状态写“待管理员确认”与下一步，筛选有“待确认共享 1”，不出现读取失败；
 *   - 读取失败不把原始异常（ReferenceError 等）给客户看：写人话 + 错误编号。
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
  // 第 76 批：用户列表写 count.textContent（与浏览器一样：整段换成一个文字节点）
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [Object.assign(new FakeText(String(v)), { parentNode: this })];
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

const DEVICES = [
  { device_id: "dev_t_chen", name: null, member: "陈律师", aid: "acc_cccccccccccccccc", role: "lawyer", platform: "darwin", version: null, last_seen_at: "2026-11-27", last_active_at: new Date().toISOString(), registered_at: "2026-11-27T04:00:00Z", revoked: false, state: "signed_in", flags: ["old_client"], issuer: "account_ca" },
  { device_id: "dev_t_liu", name: null, member: "刘律师", aid: "acc_llllllllllllllll", role: "admin", platform: "darwin", version: "0.11.0", last_seen_at: "2026-11-27", last_active_at: null, registered_at: "2026-11-27T04:00:00Z", revoked: false, state: "signed_out", flags: [], issuer: "firm_root" },
];
g.fetch = async (url: string) => {
  const u = String(url);
  const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
  if (u.endsWith("config.json")) return json({ control_plane_base: "https://cp.test", deployment: "test", label: "测试" });
  if (u.includes("/v1/firm/devices")) return json({ devices: DEVICES });
  if (u.includes("/v1/firm/members")) return json({ members: [], pending_joins: [] });
  return new Response(JSON.stringify({ error: { code: "not_found", message: "没有这条路由" } }), { status: 404 });
};
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 5));
};

test("本所 · 电脑：待确认共享的电脑能渲染出来（状态“待确认共享”+ 下一步），筛选有“待确认共享 1”，不出现读取失败", async () => {
  const api = await mod("apps/console/api.js");
  await api.loadConfig();
  api.saveSession("kws1.test", { kind: "web" });
  const { ctx } = await mod("apps/console/domain.js");
  Object.assign(ctx, { kind: "member", firmRole: "admin", me: { kind: "member", workspace: { kind: "team", member_device_policy: "auto" } }, perms: new Set() });
  const page = new FakeEl("div");
  (await mod("apps/console/pages/firm-devices.js")).render(page, { section: "firm", page: "devices", params: {} });
  await settle();
  const text = page.textContent;
  assert.doesNotMatch(text, /读不出来|读取失败|is not defined/, "整页不应是错误块");
  assert.match(text, /陈律师的 Mac · 第 1 台/, "派生名带“第 N 台”（编号没有 _D<n> 时第 1 台）");
  // 第 75 批（A3 §4.7）：“最近在线”一列只取报到日（last_seen_at = 客户端报到日），“调用或登录 刚刚”另起一行（原先同一列两种口径）
  assert.match(text, /陈律师的 Mac · 第 1 台陈律师macOS未上报版本(今天|昨天|\d+ 天前|\d{4}-\d{2}-\d{2})调用或登录 刚刚待确认共享/, "账号签发钥登记的团队电脑：状态与筛选同一个说法“待确认共享”；最近在线按报到日，调用或登录另起一行");
  assert.match(text, /设置 → 团队 → 电脑待确认/, "状态次行写清去哪确认（与律师端路径一致）");
  assert.match(text, /待确认共享\s*1/, "筛选计数");
  assert.doesNotMatch(text, /dev_t_chen/, "设备编号不进主列");
  assert.doesNotMatch(text, /版本未知/, "没上报版本时不在标记列重复说版本（客户端列已写“未上报版本”）");
  assert.match(text, /低于最低版本\s*0/, "没上报版本的不计入“低于最低版本”筛选");
  // 控制台评审 P2-9：“在用”本批专指有效使用；版本分布数的是登记中的电脑
  assert.match(text, /客户端版本登记中的电脑（不含已移除、待批准）/);
  assert.doesNotMatch(text, /（在用）|在用的 \d+ 台/);
});

test("读取失败不把原始异常给客户看：前端代码错误写人话 + 错误编号；控制面给的中文说明照常显示", async () => {
  const { errorBlock } = await mod("apps/console/ui.js");
  const origErr = console.error;
  const logged: unknown[] = [];
  console.error = (...a: unknown[]) => void logged.push(a);
  try {
    const js = errorBlock(new ReferenceError("CONFIRM_TIP is not defined"), () => {});
    assert.doesNotMatch(js.textContent, /CONFIRM_TIP|is not defined/);
    assert.match(js.textContent, /暂时读不出来.*错误编号 W[0-9A-Z]+/);
    assert.equal(logged.length, 1, "原始错误连同编号进控制台日志");
    const srv = errorBlock(Object.assign(new Error("账本暂时不可用"), { status: 503, code: "ledger_down" }), () => {});
    assert.match(srv.textContent, /账本暂时不可用/);
  } finally {
    console.error = origErr;
  }
});

// ─── 第 74 批（A9）：客户一张表、客户详情按版本与状态；C-6 开通客户 ───
const CUSTOMERS = {
  customers: [
    { tid: "ten_a", name: "甲律师团队", kind: "team", edition: "team", edition_kind: "team", status: "active", created_via: "self", plan: { id: "standard", label: "标准" }, seats: 2, seats_used: 2, member_count: 3, subscription_until: "2027-01-01T00:00:00Z", used_ratio: 0.3, unit: "cny", used: 30, total: 100, period: { resets_at: "2026-12-01T00:00:00Z" }, alerts_open: 0, paused: null, contact: { aid: "acc_aaaaaaaaaaaaaaaa", person: "acc_aaaaaaaaaaaaaaaa", name: "甲主任", phone_masked: "139****0001" }, unseated: 1, needs: [{ code: "seats_short", level: "warn", count: 1 }] },
    { tid: "ten_b", name: "乙律师事务所", kind: "team", edition: "firm", edition_kind: "firm", status: "pending", created_via: "ops", plan: { id: "pro", label: "专业" }, seats: 10, seats_used: 0, member_count: 0, subscription_until: "2027-11-28T00:00:00Z", used_ratio: 0, unit: "cny", used: 0, total: 5250, period: {}, alerts_open: 0, paused: null, contact: null, needs: [{ code: "activation_code_missing", level: "warn", count: null }] },
    { tid: "ten_c", name: "丙某的工作室", kind: "personal", edition: "team", edition_kind: "personal", status: "pending", created_via: "self", plan: { id: "trial", label: "试用" }, seats: 1, seats_used: 0, member_count: 1, subscription_until: "2026-12-12T00:00:00Z", used_ratio: 0, unit: "cny", used: 0, total: 84, period: {}, alerts_open: 0, paused: null, contact: { aid: "acc_cccccccccccccccc", person: "acc_cccccccccccccccc", name: "丙某", phone_masked: "139****0003" }, needs: [{ code: "first_login_pending", level: "info", count: null }] },
  ],
  summary: { total: 3, by_edition: { personal: 1, team: 1, firm: 1 }, needs: {} },
  hidden: [],
};
const detailOf = (tid: string) => {
  const t = CUSTOMERS.customers.find((x) => x.tid === tid)!;
  return {
    hidden: [],
    tenant: { ...t, contact: undefined, needs: undefined, root_enrolled: false, accounts_required: true, member_device_policy: "auto", devices: 0 },
    members: t.kind === "personal" ? [{ aid: "acc_cccccccccccccccc", name: "丙某", email: "c@example.cn", role: "admin", seat: null, devices: 0 }] : [],
    devices: [],
    join_requests: [],
    activation_codes: [],
    usage: { unit: "cny", daily: [], by_account: [], by_model: [], history: [] },
    bill: null,
    license: { expires_at: "2026-12-28T00:00:00Z" },
  };
};
const opsFetch = async (url: string) => {
  const u = String(url);
  const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
  if (u.endsWith("config.json")) return json({ control_plane_base: "https://cp.test", deployment: "test", label: "测试" });
  if (u.includes("/v1/ops/customers")) return json(CUSTOMERS);
  const m = /\/v1\/ops\/tenants\/(ten_[a-z]+)(?:\?|$)/.exec(u);
  if (m) return json(detailOf(m[1]!));
  if (u.includes("/v1/ops/alerts")) return json({ alerts: [] });
  return new Response(JSON.stringify({ error: { code: "not_found", message: "没有这条路由" } }), { status: 404 });
};
const asStaff = async (perms: string[]) => {
  const { ctx } = await mod("apps/console/domain.js");
  Object.assign(ctx, { kind: "staff", firmRole: null, me: { kind: "staff", account: { roles: [] } }, perms: new Set(perms), tenants: null, setNavBadge: () => {} });
};

test("客户：一张表含三种版本（个人版 / 团队版 / 律所版），表上方一排“要处理的事”；状态写人话，客户编号不进主列", async () => {
  g.fetch = opsFetch;
  await asStaff(["tenant.read", "tenant.manage", "account.read", "quota.manage", "billing.read"]);
  const page = new FakeEl("div");
  (await mod("apps/console/pages/tenants.js")).render(page, { section: "ops", page: "tenants", arg: null, params: {} });
  await settle();
  const text = page.textContent;
  assert.doesNotMatch(text, /读不出来|is not defined|团队客户\s*\d|个人客户\s*\d/, "不再有两个页签，也不是错误块");
  assert.match(text, /需要关注/);
  assert.match(text, /席位不够/);
  assert.match(text, /个人版\s*1.*团队版\s*1.*律所版\s*1/, "版本筛选带计数");
  assert.match(text, /甲律师团队团队版/);
  assert.match(text, /乙律师事务所律所版/);
  assert.match(text, /丙某个人版139\*\*\*\*0003/, "个人版写人名（不写“某某的工作室”）+ 脱敏手机号");
  assert.match(text, /正常1 位成员占不到席位/, "评审 R1：主状态只讲订阅阶段（正常），要处理的事写在次行");
  // 控制台评审第一轮 P0-1：个人版还没在电脑上登录过改叫“待首次登录”（“未激活”只留给使用标签）；次行不再重复“还没在电脑上登录过”
  assert.match(text, /待开通\s*1.*待首次登录\s*1/, "状态筛选与行状态同名同计数");
  assert.match(text, /待开通还没发创始开通码/);
  assert.match(text, /丙某个人版139\*\*\*\*0003待首次登录/);
  assert.doesNotMatch(text, /待首次登录还没在电脑上登录过/, "状态已说清，次行不重复");
  assert.doesNotMatch(text, /未激活/, "旧云端没有使用统计：这一页不出现“未激活”");
  assert.doesNotMatch(text, /ten_a|ten_b|ten_c/, "客户编号只在悬停里");
});

test("C-6：开通团队版 / 律所版的函数存在（第 71 批删掉 createTenant 后页面报 ReferenceError）；客户详情按版本与状态出主按钮和页签", async () => {
  g.fetch = opsFetch;
  const tenants = await mod("apps/console/pages/tenants.js");
  assert.equal(typeof tenants.createTenant, "function");
  // 律所版、运营开通、待开通：开通专员看到主按钮“发开通码…”；有“成员与席位”页签；概览写“还没发创始开通码”
  await asStaff(["tenant.read", "account.read", "activation.issue"]);
  let page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_b", params: {} });
  await settle();
  let text = page.textContent;
  assert.doesNotMatch(text, /读不出来|is not defined/);
  assert.match(text, /发开通码…/);
  assert.match(text, /律所版/);
  assert.match(text, /成员与席位.*订阅与账单/);
  assert.match(text, /还没发创始开通码/);
  // 评审 R3：在“订阅与账单”页签，页头不再出改套餐 / 续订 / 加量（订阅卡里有），也没有“查看开通进度”自链接
  await asStaff(["tenant.read", "tenant.manage", "quota.manage", "account.read"]);
  page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab: "subscription" } });
  await settle();
  text = page.textContent;
  assert.equal((text.match(/改套餐或席位…/g) ?? []).length, 1, "改套餐或席位只在订阅卡里出一次");
  assert.equal((text.match(/续订…/g) ?? []).length, 1, "续订只在订阅卡里出一次");
  // 没有任何写权限：页头标“只读”，不出一排置灰按钮
  await asStaff(["tenant.read", "account.read", "billing.read"]);
  page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab: "overview" } });
  await settle();
  text = page.textContent;
  assert.match(text, /只读/);
  assert.doesNotMatch(text, /续订…|改套餐或席位…|加量…/);
  // 个人版：没有“成员与席位”页签；关键数“使用人”写这个人；主按钮是加量
  await asStaff(["tenant.read", "tenant.manage", "quota.manage", "account.read"]);
  page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_c", params: {} });
  await settle();
  text = page.textContent;
  assert.doesNotMatch(text, /读不出来|is not defined/);
  assert.doesNotMatch(text, /成员与席位/);
  assert.match(text, /使用人丙某/);
  assert.match(text, /加量…/, "个人版主按钮是加量（续订、改套餐在“更多”里）");
});

test("第 74 批第二轮评审 S3：用户列表里离开团队的人按原因写“已离开某团队（本人退出 / 被移出）”，不再写“个人空间已停用”", async () => {
  const { personState } = await mod("apps/console/pages/people.js");
  const team = { aid: "acc_p1", tid: "ten_r2", kind: "team", name: "评审R2离所演练团队", status: "disabled" };
  const studio = { aid: "acc_s1", tid: "ten_s1", kind: "personal", name: "评审甲的工作室", status: "active" };
  const left = personState({ aid: "acc_p1", status: "disabled", workspaces: [studio, { ...team, disabled_kind: "left", disabled_by: "team" }] }).textContent;
  assert.match(left, /已离开“评审R2离所演练团队”本人退出 · 还有 1 个工作空间可用/);
  assert.doesNotMatch(left, /个人空间已停用/);
  const removed = personState({ aid: "acc_p1", status: "disabled", workspaces: [studio, { ...team, disabled_kind: "removed", disabled_by: "team" }] }).textContent;
  assert.match(removed, /已离开“评审R2离所演练团队”被移出/);
  const platform = personState({ aid: "acc_p1", status: "disabled", workspaces: [{ ...team, disabled_by: "platform" }] }).textContent;
  assert.match(platform, /^已停用/);
  assert.equal(personState({ aid: "acc_x", status: "active", workspaces: [] }).textContent, "正常");
  // 第 76 批控制台评分第一轮 P1-1：主账号（个人空间）照常、团队身份被移出的人，与状态筛选同一口径写“已离开”
  const studioFirst = personState({ aid: "acc_s1", status: "active", workspaces: [studio, { ...team, disabled_kind: "removed", disabled_by: "team" }] }).textContent;
  assert.match(studioFirst, /^已离开“评审R2离所演练团队”被移出 · 还有 1 个工作空间可用，照常能登录$/);
  const two = personState({ aid: "acc_s1", status: "active", workspaces: [studio, { ...team, disabled_kind: "left", disabled_by: "team" }, { ...team, aid: "acc_p2", tid: "ten_r3", name: "另一团队", disabled_kind: "removed", disabled_by: "team" }] }).textContent;
  assert.match(two, /^已离开 2 个团队本人退出 1 个、被移出 1 个 · 还有 1 个工作空间可用/);
  // 第二轮 P3-B：团队停用（没有移出）的写“被团队停用”，不写成“被移出”
  const teamDisabled = personState({ aid: "acc_s1", status: "active", workspaces: [studio, { ...team, disabled_by: "team" }] }).textContent;
  assert.match(teamDisabled, /^已离开“评审R2离所演练团队”被团队停用 · /);
  // 锁定优先于已离开；平台停用优先于已离开
  assert.match(personState({ aid: "acc_s1", status: "active", locked: true, workspaces: [studio, { ...team, disabled_kind: "removed", disabled_by: "team" }] }).textContent, /^已锁定/);
  assert.match(personState({ aid: "acc_s1", status: "disabled", workspaces: [{ ...studio, status: "disabled", disabled_by: "platform" }, { ...team, disabled_kind: "removed", disabled_by: "team" }] }).textContent, /^已停用/);
});

test("第 75 批（A2）：系统管理员（全部平台权限）在客户详情看到开通、发码、续订、加量等写按钮；修复前的 14 项只给“只读”；平台运营侧栏每一项都对他可见", async () => {
  g.fetch = opsFetch;
  const { ALL_PERMISSIONS } = await import("../src/rbac.ts");
  const tenants = await mod("apps/console/pages/tenants.js");
  const OLD_SYSADMIN = ["staff.manage", "settings.manage", "registration.manage", "route.manage", "price.manage", "plan.manage", "tenant.purge", "tenant.read", "account.read", "usage.read", "billing.read", "route.read", "system.read", "registration.read"];
  await asStaff(OLD_SYSADMIN);
  let page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab: "overview" } });
  await settle();
  assert.match(page.textContent, /只读/, "修复前：系统管理员在客户详情只能看");
  await asStaff([...ALL_PERMISSIONS]);
  page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_b", params: {} });
  await settle();
  assert.match(page.textContent, /发开通码…/);
  page = new FakeEl("div");
  tenants.render(page, { section: "ops", page: "tenants", arg: "ten_a", params: { tab: "subscription" } });
  await settle();
  const text = page.textContent;
  assert.doesNotMatch(text, /只读|读不出来|is not defined/);
  assert.match(text, /续订…/);
  assert.match(text, /改套餐或席位…/);
  // 侧栏：app.js 的平台运营导航按权限（有其一即显示）；全部权限下每一项都可见
  const { canAny } = await mod("apps/console/domain.js");
  const app = readFileSync(join(root, "apps/console/app.js"), "utf8");
  const items = [...app.matchAll(/\{ id: "([a-z-]+)", label: "([^"]+)",[^}]*?perms: \[([^\]]*)\]/g)].map((m) => ({ id: m[1]!, perms: [...m[3]!.matchAll(/"([a-z.]+)"/g)].map((x) => x[1]!) }));
  assert.ok(items.length >= 12, `平台运营导航项应能扫出来：${items.length}`);
  for (const it of items) assert.equal(canAny(it.perms), true, `系统管理员应看到“${it.id}”`);
});

// ─── 第 76 批（C-1）：用户列表状态筛选、平台访问记录“对象”写人名、额度条副行折行不留“·” ───
test("第 76 批 C-1：用户列表有状态筛选（正常 / 已锁定 / 已停用 / 已离开，带计数），?state= 传给服务端；锁定的人状态列写“已锁定”", async () => {
  const seen: string[] = [];
  const people = [
    { aid: "acc_p76aaaaaaaaaaaaa", name: "甲律师", phone_masked: "138****0001", status: "active", locked: true, created_at: "2026-12-01T00:00:00Z", last_login_at: null, workspaces: [] },
  ];
  g.fetch = async (url: string) => {
    const u = String(url);
    seen.push(u);
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
    if (u.endsWith("config.json")) return json({ control_plane_base: "https://cp.test", deployment: "test", label: "测试" });
    if (u.includes("/v1/ops/people")) return json({ people, total: 1, page: 1, pages: 1, usage_counts: { all: 1 }, state_counts: { all: 6, active: 2, locked: 1, disabled: 1, left: 2 }, coverage: null, sort: "last_effective_at" });
    return new Response(JSON.stringify({ error: { code: "not_found", message: "没有这条路由" } }), { status: 404 });
  };
  await asStaff(["account.read"]);
  g.history = { replaceState: () => {} };
  const page = new FakeEl("div");
  (await mod("apps/console/pages/people.js")).render(page, { section: "ops", page: "people", arg: null, params: { state: "locked" } });
  await settle();
  const text = page.textContent;
  assert.doesNotMatch(text, /读不出来|is not defined/);
  assert.match(text, /状态全部6正常2已锁定1已停用1已离开2/, "状态筛选的叫法与状态列一致，带计数");
  assert.doesNotMatch(text, /在用\d/, "“在用”专指有效使用，不拿来叫账号状态");
  assert.match(text, /甲律师.*已锁定/, "锁定的人状态列写“已锁定”");
  assert.ok(seen.some((u) => u.includes("/v1/ops/people") && /[?&]state=locked(&|$)/.test(u)), `请求带 state=locked：${seen.join(" ")}`);
  // 第二轮 P3-1：先开 ?state=left&usage=not_activated，再开 ?state=active——“使用”回到缺省，不沿用上一次的
  const people_ = await mod("apps/console/pages/people.js");
  people_.render(new FakeEl("div"), { section: "ops", page: "people", arg: null, params: { state: "left", usage: "not_activated" } });
  await settle();
  seen.length = 0;
  people_.render(new FakeEl("div"), { section: "ops", page: "people", arg: null, params: { state: "active" } });
  await settle();
  const last = seen.filter((u) => u.includes("/v1/ops/people")).at(-1) ?? "";
  assert.match(last, /[?&]state=active(&|$)/, last);
  assert.doesNotMatch(last, /usage=/, `地址只带 state 时不沿用上一次的 usage：${last}`);
  const { personState } = await mod("apps/console/pages/people.js");
  assert.equal(personState({ aid: "acc_x", status: "active", locked: false, workspaces: [] }).textContent, "正常");
  assert.equal(personState({ aid: "acc_x", status: "disabled", locked: false, workspaces: [] }).textContent, "已停用", "停用的不另写锁定");
});

test("第 76 批 C-1：平台访问记录的“律所”“对象”写客户名 / 人名，编号放悬停；没给名字的照旧写编号", async () => {
  const log = [
    { at: "2026-12-03T10:00:02Z", action: "seat.revoke", operator: "stf_aaaaaaaaaaaaaaaa", email: "admin@csi.example.cn", tid: "ten_b76x", tenant_name: "七六甲律师团队", target: "seat_ten_b76x_1", target_name: "甲律师的席位", result: "ok", write: true },
    { at: "2026-12-03T10:00:01Z", action: "people.read", operator: "stf_aaaaaaaaaaaaaaaa", email: "admin@csi.example.cn", tid: null, target: "acc_bbbbbbbbbbbbbbbb", target_name: "乙律师", result: "ok" },
    { at: "2026-12-03T10:00:00Z", action: "routing.probe", operator: "stf_aaaaaaaaaaaaaaaa", email: "admin@csi.example.cn", tid: "ten_gone", target: "kimi-main", result: "ok", write: true },
  ];
  g.fetch = async (url: string) => {
    const u = String(url);
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
    if (u.endsWith("config.json")) return json({ control_plane_base: "https://cp.test", deployment: "test", label: "测试" });
    if (u.includes("/v1/ops/system")) return json({ deployment: "test", server_version: "1.10.0", started_at: "2026-12-03T09:00:00Z", client_versions: {}, access_log: log, access_log_keep: { routine: 500, notable: 1000 } });
    if (u.includes("/v1/ops/settings")) return json({ registration: "code", clients: { min_version: null }, mail: { configured: false, from: null } });
    return new Response(JSON.stringify({ error: { code: "not_found", message: "没有这条路由" } }), { status: 404 });
  };
  await asStaff(["system.read", "staff.manage", "tenant.read", "account.read"]);
  const page = new FakeEl("div");
  (await mod("apps/console/pages/system.js")).render(page, { section: "ops", page: "system", arg: null, params: {} });
  await settle();
  const text = page.textContent;
  assert.doesNotMatch(text, /读不出来|is not defined/);
  assert.match(text, /七六甲律师团队甲律师的席位/, "律所、对象两列写名字");
  assert.match(text, /乙律师/);
  assert.doesNotMatch(text, /seat_ten_b76x_1|acc_bbbbbbbbbbbbbbbb/, "有名字时编号不进正文");
  assert.match(text, /ten_gonekimi-main/, "没给名字的照旧写编号");
  const titles = page.querySelectorAll("span").map((x: any) => x.getAttribute("title")).filter(Boolean);
  // 第二轮 P3-G：律所格限宽省略，悬停给“全名（编号）”
  assert.ok(titles.includes("甲律师的席位（seat_ten_b76x_1）") && titles.includes("七六甲律师团队（ten_b76x）") && titles.includes("乙律师（acc_bbbbbbbbbbbbbbbb）"), `全名与编号在悬停里：${titles.join(" | ")}`);
  assert.ok(titles.includes("对象：甲律师的席位（seat_ten_b76x_1）"), "动作格悬停也写名字 + 编号（≤ 1180 宽收起“对象”列时用）");
});

test("第 76 批（第四轮 P3-3；第二轮 P2-A / P3-7）：额度条副行的分段用专用类名 line-seg，分隔点由样式画——折行时行尾、行首都不挂“·”", async () => {
  const { meter } = await mod("apps/console/ui.js");
  const m = meter({ compact: true, ratio: 0.0018, used: 0.1904, total: 105, unit: "cny", resetsAt: "2027-01-01T00:00:00+08:00" });
  const sub = m.querySelector(".meter-sub");
  // 第二轮 P2-A：原来类名是 seg，套上了分段按钮的样式（inline-flex + gap 6px + padding）——“已用”显示成“已 用”、表格变宽
  assert.equal(sub.querySelectorAll(".seg").length, 0, "不再用分段按钮的类名");
  const segs = sub.querySelectorAll(".line-seg").map((x: any) => x.textContent);
  assert.equal(segs.length, 3, segs.join(" | "));
  for (const s of segs) assert.doesNotMatch(s, /·/, `分隔点不在文字里（由样式画）：${s}`);
  assert.match(segs[0], /^剩 \S+$/);
  assert.equal(segs[1], "¥0.19 / ¥105");
  assert.equal(segs[2], "01-01 重置");
  // 只有一段时只有一段
  const one = meter({ compact: true, ratio: 0.5 }).querySelector(".meter-sub");
  assert.equal(one.querySelectorAll(".line-seg").length, 1);
  // 样式：分隔点画在后一段前面；可折行的格子里折到行首的那一段，点落在左边界外被裁掉；分段按钮的 .seg 规则不套到这里
  const css = readFileSync(new URL("../../../apps/console/console.css", import.meta.url), "utf8");
  assert.match(css, /\.line-seg \+ \.line-seg::before \{ content: "·"/);
  assert.match(css, /small\.seat-line \.line-segs \{ display: flex; flex-wrap: wrap; column-gap: 1em; overflow: hidden; \}/);
  assert.doesNotMatch(css, /\.meter-sub \.seg|seat-line \.seg/, "不再借用 .seg");
  // 席位行同一写法
  const tenants = readFileSync(new URL("../../../apps/console/pages/tenants.js", import.meta.url), "utf8");
  assert.match(tenants, /h\("small", \{ class: \["seat-line", sn\?\.full && "tone-text-warn"\] \}, lineSegs\(segs\)\)/);
});

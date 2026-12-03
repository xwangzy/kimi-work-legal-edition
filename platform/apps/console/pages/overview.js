/**
 * 总览（第 62 批第二轮重排）：一页只回答两个问题——“现在有什么要处理”“本期经营得怎样”。
 *   ① 需要关注 = 唯一的待办来源：只列非零项，一项一行（状态点 + 一句话 + 直达动作）；为 0 的项收成一行安静的“其余 N 项正常”。
 *      颜色只留给状态点：红 = 严重（上游不可用、严重告警、律所已暂停），橙 = 注意，灰 = 待办；不用整块底色。
 *      未确认告警就地可确认（原“需要关注”里的能力保留）。
 *   ② 指标条：本期应收、毛利与毛利率、模型成本、用量价值、请求（错误率）、token；金额一律两位小数。
 *   ③ 用量趋势 + 上游健康；④ 按模型 + 规模。
 * 接口：GET /v1/ops/overview?days=7|30；“即将用完”另读 GET /v1/ops/tenants（按 forecast_exhaust_at 与 used_ratio 挑，不另算）。
 * 第 74 批（A9 §4.1）：客户类的待办与“客户”页同一口径（GET /v1/ops/customers 的 summary.needs）：待开通、已开通但没有管理员账号（第 74 批 FX10，M9）、席位不够、电脑待批准、到期；
 *   “律所”改说“客户”（个人版也是客户），“设备”改说“电脑”；点进去落到客户页对应的“要处理的事”筛选。旧云端没有这个接口时退回原口径。
 * 后端按权限裁剪（hidden: usage / billing）：裁掉的指标与待办整项不出现，不显示成 0。
 * 第 75 批（V49，A3 §4.2）：客户活跃与留存——
 *   ① 需要关注加三条使用类待办：续费风险（danger）、新客户开通 3 天未用（warn；控制台评审 P0-1 前叫“新客户未激活”）、沉睡客户（warn），家数取 /v1/ops/customers 的 summary.needs
 *      （旧一点的取 overview.activity.needs，同口径）；为 0 时收进“其余正常”，点开带筛选进客户列表；
 *   ② 新增“使用与留存”（overview.activity）：近 7 日在用律师（WAU）+ 较上周 + 12 周小趋势；近 30 日在用（悬浮 DAU/MAU）、新用户 7 日激活率、
 *      7 日 / 30 日留存（最近成熟的激活组，写分子分母）；“留存表”抽屉读 GET /v1/ops/activity/cohorts（usage.read，没有就不出入口）；
 *   ③ 用量趋势加“在用人数”（daily[].active_people）；④ 规模改说法：用户 = 总人数 · 近 7 日在用 · 未激活；电脑 = 近 7 日在线（客户端报到，不是在用）。
 *   旧云端没有 activity 时：不出“使用与留存”与三条待办（不显示成 0），版面退回原样。
 */
import * as api from "../api.js";
import { ALERT_KIND, can, ctx, defsNote, go, LOGIN_DEF, ONLINE_DEF, pageHead, providerBadge, PROVIDER_STATE, USE_DEF } from "../domain.js";
import { btn, clear, dataTable, emptyBlock, errorBlock, fmt, h, hbars, icon, load, loadingBlock, marginBar, metaLine, note, openDrawer, panel, segmented, sparkline, stat, toast, trendChart } from "../ui.js";

const st = { days: 30, metric: "tokens" };
const SEV = { danger: 0, warn: 1, neutral: 2 };

/** 即将用完：在用、且（已过 80% / 已暂停 / 按当前速度本期内用完） */
export const nearlyOut = (tenants, resetsAt) =>
  tenants
    // 第 74 批（D-329）：无 AI 额度的客户不是“用完 / 暂停”
    .filter((x) => x.status === "active" && !(x.no_ai === true || x.plan?.id === "no-ai") && (Number(x.used_ratio) >= 0.8 || x.paused || (x.forecast_exhaust_at && Date.parse(x.forecast_exhaust_at) < resetsAt)))
    .sort((a, b) => (Number(b.used_ratio) || 0) - (Number(a.used_ratio) || 0));

/**
 * 待办清单：items = [{label（为 0 时的名字）, count, sev, text, sub?, action:[文字, 去处], extra?}]；count 为 0 的收进“其余 N 项正常”，
 * count 为 null（读不到）的不出现。纯函数部分（分拣）导出给用例。
 */
export function sortTodo(items) {
  const known = items.filter((x) => x && x.count !== null && x.count !== undefined);
  return { open: known.filter((x) => x.count > 0).sort((a, b) => SEV[a.sev] - SEV[b.sev]), calm: known.filter((x) => x.count === 0) };
}
function todoList(items) {
  const { open, calm } = sortTodo(items);
  return h(
    "div",
    {},
    open.length
      ? h(
          "ul",
          { class: "todo" },
          open.map((x) =>
            h(
              "li",
              { class: "todo-item" },
              h("span", { class: `dot tone-${x.sev === "neutral" ? "neutral" : x.sev}`, title: { danger: "严重", warn: "注意", neutral: "待办" }[x.sev], "aria-hidden": "true" }),
              h("div", { class: "todo-text" }, h("b", {}, x.text), x.sub ? h("small", { title: typeof x.sub === "string" ? x.sub : undefined }, x.sub) : null, x.extra ?? null),
              x.action ? h("div", { class: "todo-act" }, btn(x.action[0], () => go(x.action[1]), { size: "sm" })) : null,
            ),
          ),
        )
      : h("p", { class: "todo-empty" }, h("span", { class: "dot", "aria-hidden": "true" }), "没有需要处理的事"),
    calm.length ? h("p", { class: "todo-rest" }, h("span", { class: "dot", "aria-hidden": "true" }), `其余 ${calm.length} 项正常：${calm.map((x) => x.label).join("、")}`) : null,
  );
}

/** 待办里的告警：一行一条（种类 · 对象 · 时间 + 说明），就地确认；不套卡片、不铺底色 */
function alertLines(alerts) {
  return h(
    "ul",
    { class: "todo-sub" },
    alerts.map((a) =>
      h(
        "li",
        {},
        h("span", { class: "todo-sub-main" }, h("b", {}, ALERT_KIND[a.kind] ?? a.kind), h("span", { class: "muted" }, [a.tenant_name ?? a.tid, a.provider ? `上游 ${a.provider}` : null, fmt.time(a.at)].filter(Boolean).join(" · ")), h("small", { title: a.message ?? "" }, a.message ?? "")),
        btn("确认", async (ev) => {
          const b = ev.currentTarget;
          b.disabled = true;
          try {
            await api.post(`/v1/ops/alerts/${api.seg(a.id)}/ack`);
            toast("已确认告警");
            ctx.reload();
          } catch (e) {
            b.disabled = false;
            toast(e.message, "error");
          }
        }, { size: "sm", kind: "ghost" }),
      ),
    ),
  );
}

export function render(page) {
  const box = h("div", { class: "stack-lg" });
  const head = h("div");
  page.append(head, box);
  const drawHead = (ov) =>
    clear(
      head,
      pageHead(
        "总览",
        ov ? metaLine(`本期 ${fmt.period(ov.period) ?? "—"}`, fmt.resetLine(ov.period?.resets_at), `数据生成于 ${fmt.time(ov.generated_at)}`) : "本期平台用量与需要处理的事",
        segmented([{ id: 7, label: "近 7 日" }, { id: 30, label: "近 30 日" }], st.days, (d) => ((st.days = d), ctx.reload()), "趋势天数"),
      ),
    );
  drawHead(null);
  load(
    box,
    async () => {
      // 评审 R11：“用户”与用户页同一口径（一个人算一个），人数取 /v1/ops/people 的 total（没有查看账号权限时不显示）
      const [ov, tl, cu, pp] = await Promise.allSettled([api.get("/v1/ops/overview", { days: st.days }), api.get("/v1/ops/tenants"), api.get("/v1/ops/customers"), can("account.read") ? api.get("/v1/ops/people", { page: 1 }) : Promise.reject(null)]);
      if (ov.status === "rejected") throw ov.reason;
      return { ov: ov.value, tenants: tl.status === "fulfilled" ? tl.value.tenants ?? [] : tl.reason, cs: cu.status === "fulfilled" ? cu.value.summary ?? null : null, people: pp.status === "fulfilled" ? Number(pp.value.total) : null };
    },
    ({ ov, tenants, cs, people }) => (drawHead(ov), draw(box, ov, tenants, cs, people)),
    "正在读取总览…",
  );
}

function draw(box, ov, tenants, cs = null, people = null) {
  const t = ov.totals ?? {};
  const hide = new Set(ov.hidden ?? []);
  const tokens = (Number(t.tokens_in) || 0) + (Number(t.tokens_out) || 0);
  const marginRate = Number(t.revenue_cny) > 0 && t.margin_cny !== null && t.margin_cny !== undefined ? Number(t.margin_cny) / Number(t.revenue_cny) : null;
  const errRate = Number(t.requests) > 0 ? Number(t.errors) / Number(t.requests) : null;
  const cacheRate = Number(t.tokens_in) > 0 ? Number(t.tokens_cached) / Number(t.tokens_in) : null;
  const open = ov.attention ?? [];
  ctx.setNavBadge?.("alerts", open.length);

  // ── ① 需要关注 ──
  const resetsAt = Date.parse(ov.period?.resets_at ?? "");
  const soon = Array.isArray(tenants) ? nearlyOut(tenants, resetsAt) : null;
  const paused = soon ? soon.filter((x) => x.paused) : [];
  const providers = ov.routing?.providers ?? [];
  const badProviders = providers.filter((p) => p.state && p.state !== "up" && p.state !== "unknown");
  const severeProvider = badProviders.some((p) => p.state !== "degraded");
  const tn = ov.tenants ?? {};
  const dv = ov.devices ?? {};
  const a = ov.accounts ?? {};
  const critical = open.some((x) => x.level === "critical");
  const act = ov.activity && typeof ov.activity === "object" ? ov.activity : null;
  // 第 75 批：使用类待办的家数——客户页汇总优先（与客户列表同一份），其次总览自带的 activity.needs；都没有（旧云端）就不出这三条
  const useCount = (k) => (cs?.needs && cs.needs[k] !== undefined && cs.needs[k] !== null ? Number(cs.needs[k]) : act?.needs && act.needs[k] !== undefined && act.needs[k] !== null ? Number(act.needs[k]) : null);
  const names = (list, n = 3) => list.slice(0, n).map((x) => x.name ?? x.tid).join("、") + (list.length > n ? ` 等 ${list.length} 家` : "");
  const todo = todoList([
    {
      label: "上游",
      count: badProviders.length,
      sev: severeProvider ? "danger" : "warn",
      text: badProviders.length === 1 ? `上游“${badProviders[0].label ?? badProviders[0].id}”${(PROVIDER_STATE[badProviders[0].state] ?? [badProviders[0].state])[0]}` : `${badProviders.length} 个上游异常`,
      sub: badProviders.map((p) => `${p.label ?? p.id}：${(PROVIDER_STATE[p.state] ?? [p.state])[0]}${p.last_error ? `（${p.last_error}）` : ""}${p.latency_ms ? ` · ${fmt.ms(p.latency_ms)}` : ""}`).join("；"),
      action: can("route.read") ? ["去模型与路由", "ops/routing"] : null,
    },
    {
      label: "告警",
      count: open.length,
      sev: critical ? "danger" : "warn",
      text: `${open.length} 条告警未确认${critical ? "（含严重）" : ""}`,
      extra: open.length ? alertLines(open.slice(0, 3)) : null,
      action: ["全部告警", "ops/alerts"],
    },
    {
      label: "额度",
      count: soon ? soon.length : null,
      sev: paused.length ? "danger" : "warn",
      text: paused.length ? `${paused.length} 家客户 AI 已暂停${soon.length > paused.length ? `，另 ${soon.length - paused.length} 家即将用完` : ""}` : `${soon?.length ?? 0} 家客户本期内会用完`,
      sub: soon?.length ? soon.slice(0, 3).map((x) => `${x.name ?? x.tid} ${fmt.pct(x.used_ratio)}${x.forecast_exhaust_at ? `（预计 ${fmt.date(x.forecast_exhaust_at).slice(5)}）` : ""}`).join(" · ") : null,
      action: ["查看", paused.length ? "ops/tenants?need=paused" : "ops/tenants?filter=attention"],
    },
    // 第 75 批（A3 §4.2）：使用类待办（点开带筛选进客户列表；“席位闲置”只在客户列表筛选里，不上首页）
    { label: "续费风险", count: useCount("renewal_risk"), sev: "danger", text: `${fmt.int(useCount("renewal_risk"))} 家客户有续费风险`, sub: "30 天内到期（或刚到期）且没在用、用得少或席位闲置：续费前优先跟进", action: ["查看", "ops/tenants?filter=renewal_risk"] },
    // 控制台评审 P0-1：名字与客户列表的信号同名（“未激活”只留给使用标签）；直达 ?need=unused（旧的 ?filter=inactive 只为兼容旧地址）
    { label: "新客户开通 3 天未用", count: useCount("not_activated"), sev: "warn", text: `${fmt.int(useCount("not_activated"))} 家新客户开通满 3 天还没人用过 AI`, sub: "带负责人做第一次问答或示例任务；还没在电脑上登录的先帮装客户端", action: ["查看", "ops/tenants?need=unused"] },
    { label: "沉睡客户", count: useCount("dormant"), sev: "warn", text: `${fmt.int(useCount("dormant"))} 家客户近 14 天没人用 AI`, sub: "曾经用过：唤醒回访，问卡点（额度、效果、换电脑）", action: ["查看", "ops/tenants?filter=dormant"] },
    hide.has("usage")
      ? null
      : { label: "待对账", count: Number(t.pending_reconcile) || 0, sev: "warn", text: `${fmt.int(t.pending_reconcile)} 条请求待对账`, sub: `上游没给真实用量、按估算记：不计费、不扣额度${hide.has("billing") ? "" : `；估算 ${fmt.cny(t.est_value_cny)}`}`, action: ["看明细", "ops/usage?view=records"] },
    // 第 74 批 FX10（M9）：已开通但没有管理员账号（律所根已登记、没有启用的管理员）——整所卡住，恢复入口在客户详情“开通”栏
    cs && cs.needs?.no_admin !== undefined ? { label: "管理员", count: cs.needs.no_admin, sev: "danger", text: `${fmt.int(cs.needs.no_admin)} 家客户已开通但没有管理员账号`, sub: "律所根已登记、没有任何启用的管理员账号：负责人登不进来管理、新电脑没人确认；在客户详情“订阅与账单 → 开通”处理", action: ["查看", "ops/tenants?need=noadmin"] } : null,
    // 控制台评审 P2-11：律所根未备份（提示级）原先只在客户详情可见——汇总里有数就上首页，直达 ?need=root
    cs && cs.needs?.single_admin_device !== undefined ? { label: "律所根", count: cs.needs.single_admin_device, sev: "neutral", text: `${fmt.int(cs.needs.single_admin_device)} 家客户律所根未备份`, sub: "律所根只在一台电脑上、没导出整机恢复包（或备份情况未知）：提醒客户在持有律所根的电脑上导出、离线另存", action: ["查看", "ops/tenants?need=root"] } : null,
    cs ? { label: "席位", count: cs.needs?.seats ?? null, sev: "warn", text: `${fmt.int(cs.needs?.seats)} 家客户席位不够`, sub: "有成员占不到席位、用不了 AI：加席位或释放不用的席位", action: ["查看", "ops/tenants?need=seats"] } : null,
    cs ? { label: "新电脑", count: cs.needs?.devices ?? null, sev: "neutral", text: `${fmt.int(cs.needs?.devices)} 家客户有新电脑待批准`, sub: "由团队管理员在管理员电脑上批准；平台这里只能查看", action: ["查看", "ops/tenants?need=devices"] } : null,
    { label: "到期", count: cs ? (cs.needs?.expiring ?? null) : tn.expiring_30d ?? null, sev: "warn", text: `${fmt.int(cs ? cs.needs?.expiring : tn.expiring_30d)} 家客户 30 天内到期或已到期`, sub: "到期后不再签发用 AI 的凭证：请续订", action: ["查看", "ops/tenants?need=expiring"] },
    hide.has("billing") ? null : { label: "价目", count: Number(t.unpriced_rows) || 0, sev: "neutral", text: `${fmt.int(t.unpriced_rows)} 条请求价目生效前未定价`, sub: "不改写；“按现行价估算”在用量与计费页（只读）", action: ["模型与价目", "ops/pricing"] },
    cs
      ? { label: "开通", count: cs.needs?.activation ?? null, sev: "neutral", text: `${fmt.int(cs.needs?.activation)} 家客户待开通`, sub: "团队 / 律所版还没完成开通：没发开通码、等负责人用码开通，或自助升级的团队负责人还没在电脑上登录", action: ["查看", "ops/tenants?need=activation"] }
      : { label: "开通", count: tn.pending ?? null, sev: "neutral", text: `${fmt.int(tn.pending)} 家客户待开通`, sub: "还没在电脑上完成开通", action: ["查看", "ops/tenants?filter=pending"] },
    can("account.read") ? { label: "电脑", count: dv.flagged ?? null, sev: "neutral", text: `${fmt.int(dv.flagged)} 台电脑有异常标记`, sub: "30 天没在线、版本过旧或没登录", action: ["查看", "ops/devices"] } : null,
  ]);

  // ── ② 指标（金额一律两位小数） ──
  const kpis = h(
    "div",
    { class: ["kpis", !hide.has("billing") && !hide.has("usage") && "six"] },
    // 评审 O1：套餐席位单价未设时应收 / 毛利写“—”（不是数据坏了），副文指到套餐页
    hide.has("billing") ? null : t.revenue_cny === null ? stat("本期应收", "—", h("span", {}, "套餐席位单价未设 · ", h("button", { type: "button", class: "link small", onclick: () => go("ops/plans") }, "去套餐设置"))) : stat("本期应收", fmt.cny(t.revenue_cny), "席位费 + 加量费"),
    hide.has("billing") ? null : t.margin_cny === null ? stat("毛利", "—", "应收未定价，毛利算不出") : stat("毛利", fmt.cny(t.margin_cny), marginRate === null ? "应收 − 模型成本" : `毛利率 ${fmt.pct(marginRate)}`, { tone: Number(t.margin_cny) < 0 ? "danger" : undefined, extra: marginRate === null ? null : marginBar(marginRate) }),
    hide.has("billing") ? null : stat("模型成本", fmt.cny(t.cost_cny), "成本价 × 实测用量"),
    hide.has("billing") ? null : stat("用量价值", fmt.cny(t.value_cny), "售价 × 实测用量"),
    hide.has("usage") ? null : stat("本期请求", fmt.int(t.requests), errRate === null ? "—" : `错误率 ${fmt.pct(errRate)}`, { tone: errRate !== null && errRate >= 0.05 ? "warn" : undefined, title: `错误 ${fmt.int(t.errors)} 次` }),
    hide.has("usage") ? null : stat("Token", fmt.tokens(tokens), `输入 ${fmt.tokens(t.tokens_in)} · 输出 ${fmt.tokens(t.tokens_out)}${cacheRate === null ? "" : ` · 命中 ${fmt.pct(cacheRate)}`}`, { title: `${fmt.int(tokens)} token` }),
  );

  // ── ③ 趋势 ──
  const daily = ov.daily ?? [];
  const labels = daily.map((d) => d.day);
  const metricDefs = {
    tokens: { series: [{ name: "输入", values: daily.map((d) => Number(d.tokens_in ?? 0) || 0), kind: "bar", stack: true }, { name: "输出", values: daily.map((d) => Number(d.tokens_out ?? 0) || 0), kind: "bar", stack: true, cls: "s2" }], format: (v) => fmt.tokens(v) },
    requests: { series: [{ name: "请求", values: daily.map((d) => Number(d.requests) || 0), kind: "bar" }, { name: "错误", values: daily.map((d) => Number(d.errors) || 0), kind: "line", cls: "s-danger" }], format: (v) => fmt.int(v) },
    money: { series: [{ name: "用量价值", values: daily.map((d) => (d.value_cny === null ? null : Number(d.value_cny) || 0)), kind: "bar" }, { name: "成本", values: daily.map((d) => (d.cost_cny === null ? null : Number(d.cost_cny) || 0)), kind: "line", cls: "s-warn" }], format: (v) => fmt.cny(v) },
  };
  // 控制面的 daily 只给合计 tokens 时退回单柱
  if (daily.length && daily.every((d) => d.tokens_in === undefined)) metricDefs.tokens = { series: [{ name: "Token", values: daily.map((d) => Number(d.tokens) || 0), kind: "bar" }], format: (v) => fmt.tokens(v) };
  // 第 75 批：在用人数（DAU，当天有效使用的人）与用量同一时间轴——看出“用量涨是人多了还是少数人用得多”；旧云端没有这个字段就不出这一项
  const hasPeople = daily.some((d) => d.active_people !== undefined && d.active_people !== null);
  if (hasPeople) metricDefs.people = { series: [{ name: "在用人数", values: daily.map((d) => (d.active_people === null || d.active_people === undefined ? null : Number(d.active_people) || 0)), kind: "bar", cls: "s1" }], format: (v) => `${fmt.int(v)} 人`, empty: "这段时间没人在用", aria: `每天在用人数（${USE_DEF}）` };
  if (st.metric === "people" && !hasPeople) st.metric = "tokens";
  const trendBody = h("div");
  const drawTrend = () => clear(trendBody, daily.length ? trendChart({ labels, series: metricDefs[st.metric].series, format: metricDefs[st.metric].format, tick: (l) => l.slice(5), height: 220, empty: metricDefs[st.metric].empty, aria: metricDefs[st.metric].aria }) : emptyBlock("这段时间没有用量"));
  if (hide.has("billing") && st.metric === "money") st.metric = "tokens";
  if (hide.has("usage")) clear(trendBody, emptyBlock("需要“用量”查看权限", "请联系系统管理员调整角色"));
  else drawTrend();
  const metricSeg = h("span");
  const drawSeg = () =>
    clear(
      metricSeg,
      segmented([{ id: "tokens", label: "Token" }, { id: "requests", label: "请求" }, ...(hide.has("billing") ? [] : [{ id: "money", label: "金额" }]), ...(hasPeople ? [{ id: "people", label: "在用人数" }] : [])], st.metric, (id) => {
        st.metric = id;
        drawSeg();
        drawTrend();
      }, "趋势指标"),
    );
  if (!hide.has("usage")) drawSeg();

  // ── ④ 上游健康、按模型、规模 ──
  const models = (ov.by_model ?? []).map((x) => ({ label: x.label ?? x.alias, value: Number(x.tokens) || 0, note: [fmt.pct(x.share), `${fmt.int(x.requests)} 次`, hide.has("billing") ? null : fmt.cny(x.value_cny)].filter(Boolean).join(" · "), title: x.alias }));
  const scaleItem = (label, total, rows, title) => h("div", { class: "scale-item", title }, h("span", { class: "stat-label" }, label), h("span", { class: "stat-value num" }, fmt.int(total)), h("ul", {}, rows.map(([k, v, tip]) => h("li", { title: tip }, h("span", {}, k), h("b", {}, fmt.int(v))))));
  // 第 75 批（A3 §4.2 ④）：规模改说法——用户 = 总人数 · 近 7 日在用 · 未激活；电脑 = 近 7 日在线（客户端报到，不是在用）。删掉“7 日活跃身份”（它其实是 7 天内登录过）
  const effUse = a.active_7d_basis === "effective_use" || !!act;
  const userScale = effUse
    ? scaleItem("用户", people !== null && Number.isFinite(people) ? people : act?.people?.total ?? null, [["近 7 日在用", act?.wau?.value ?? a.active_7d, `${USE_DEF}；不含内部 / 测试客户`], ["未激活", act?.people?.not_activated ?? null, "注册后还没用过 AI 的人（不含内部 / 测试客户）"]], act?.people?.internal_excluded ? `另有 ${fmt.int(act.people.internal_excluded)} 人在内部 / 测试客户里，不进在用与未激活` : undefined)
    : people !== null && Number.isFinite(people)
      ? scaleItem("用户", people, [["成员身份", a.total], ["近 7 日登录的身份", a.active_7d, `云端版本较旧：按 7 天内登录过算，不是在用。${LOGIN_DEF}`], ["已停用身份", a.disabled]])
      : scaleItem("成员身份", a.total, [["近 7 日登录", a.active_7d, `云端版本较旧：按 7 天内登录过算，不是在用。${LOGIN_DEF}`], ["7 日新增", a.new_7d], ["已停用", a.disabled]]);
  const deviceScale = scaleItem("电脑", dv.total, [["近 7 日在线", dv.active_7d, ONLINE_DEF], ["标记异常", dv.flagged]]);
  const health = panel(
    "上游健康",
    providers.length
      ? h(
          "ul",
          { class: "health" },
          providers.map((p) => h("li", {}, h("span", { class: "health-name" }, p.label ?? p.id, h("small", { class: "mono" }, p.id)), providerBadge(p, true), h("span", { class: "num muted", title: `回报于 ${fmt.ago(p.updated_at)}` }, fmt.ms(p.latency_ms)))),
        )
      : emptyBlock("还没有上游", "在“模型与路由”里登记上游"),
    { sub: ov.routing?.version !== undefined ? `路由 v${ov.routing.version}` : undefined, actions: can("route.read") ? h("button", { type: "button", class: "link small", onclick: () => go("ops/routing") }, "路由", icon("chevron")) : null },
  );
  const modelPanel = panel("按模型", hide.has("usage") ? emptyBlock("需要“用量”查看权限") : hbars(models, { format: (v) => `${fmt.tokens(v)} token`, empty: "本期还没有模型用量" }), { sub: "本期 token" });
  // 控制台评审 P1-3：规模区与“使用与留存”共用同一段四层口径（defsNote）
  const scalePanel = panel("规模", h("div", { class: "stack-sm" }, h("div", { class: "scale" }, cs ? scaleItem("客户", cs.total, [["个人版", cs.by_edition?.personal], ["团队版", cs.by_edition?.team], ["律所版", cs.by_edition?.firm]]) : scaleItem("客户", tn.total, [["在用", tn.active], ["待开通", tn.pending], ["30 天内到期", tn.expiring_30d]]), userScale, deviceScale), defsNote()));

  clear(
    box,
    panel("需要关注", soon === null ? h("div", { class: "stack-sm" }, todo, errorBlock(tenants)) : todo),
    kpis.childElementCount ? kpis : null,
    // 第 75 批（A3 §4.2 ②）：“使用与留存”放在用量趋势同一行右侧（原“上游健康”的位置），上游健康下移与按模型、规模同排；旧云端版面不变
    act
      ? [h("div", { class: "grid-2-1" }, panel("用量趋势", trendBody, { sub: `近 ${st.days} 日 · 北京时间`, actions: metricSeg }), usePanel(act)), h("div", { class: "grid-3" }, modelPanel, health, scalePanel)]
      : [h("div", { class: "grid-2-1" }, panel("用量趋势", trendBody, { sub: `近 ${st.days} 日 · 北京时间`, actions: metricSeg }), health), h("div", { class: "grid-2" }, modelPanel, scalePanel)],
  );
}

/** 比例格：分子 / 分母（den 为 0 或没有 = 还算不出，不写 0%） */
const ratioText = (c) => (c && Number(c.den) > 0 ? `${fmt.pct(Number(c.num) / Number(c.den))}（${fmt.int(c.num)}/${fmt.int(c.den)}）` : null);
const signed = (n) => (!Number.isFinite(n) ? "" : n > 0 ? `较上周 +${fmt.int(n)}` : n < 0 ? `较上周 −${fmt.int(-n)}` : "与上周持平");
/**
 * “使用与留存”（A3 §4.2 ②）：主数 = 近 7 日在用律师（WAU，北极星）；12 周小趋势；三行小字。数字缺（null）写“统计中”，不写 0。
 */
export function usePanel(act) {
  const wau = act.wau ?? {};
  const weekly = Array.isArray(wau.weekly) ? wau.weekly : [];
  // 上周没有数（账本启用之前，prev = null）就不写“较上周”——Number(null) 是 0，会算出假的“+n”
  const has = (x) => x !== null && x !== undefined && Number.isFinite(Number(x));
  const delta = has(wau.value) && has(wau.prev) ? Number(wau.value) - Number(wau.prev) : NaN;
  const act7 = act.activation_7d ?? null;
  const ret = act.retention ?? {};
  const pending = (why) => h("span", { class: "cohort-pending", title: why }, "统计中");
  const line = (label, value, title) => h("li", { title }, h("span", {}, label), value instanceof Node ? value : h("b", {}, value));
  const retText = (c, name) => (ratioText(c) ? h("b", { title: `${name}：激活周 ${c.week} 起的一组；按首次有效使用日分组` }, ratioText(c)) : pending(`${name}：还没有窗口已结束的激活组`));
  return panel(
    "使用与留存",
    h(
      "div",
      {},
      h(
        "div",
        { class: "use-hero" },
        stat("近 7 日在用律师", Number.isFinite(Number(wau.value)) && wau.value !== null ? `${fmt.int(wau.value)} 人` : "统计中", signed(delta), { hero: true, title: `${USE_DEF}；按人（多台电脑、多个工作空间只算一人）；不含内部 / 测试客户` }),
        weekly.filter(has).length > 1 ? h("span", { class: "use-spark", title: `近 12 周每周在用人数（从早到近；“—”= 统计起算日之前，无数据）：${weekly.map((x) => (has(x) ? fmt.int(x) : "—")).join("、")}` }, sparkline(weekly, { width: 132, height: 36 })) : null,
      ),
      h(
        "ul",
        { class: "use-lines" },
        // 控制台评审 P2-1：“今天 N 人”直接写在这一行（不只在悬停里）
        line("近 30 日在用", Number.isFinite(Number(act.mau)) && act.mau !== null ? h("b", {}, `${fmt.int(act.mau)} 人`, has(act.dau_today) ? h("small", { class: "use-today" }, ` · 今天 ${fmt.int(act.dau_today)} 人`) : null) : pending("还没有数据"), [has(act.dau_today) ? `今天 ${fmt.int(act.dau_today)} 人在用` : null, act.dau_mau === null || act.dau_mau === undefined ? "DAU/MAU 还算不出" : `DAU/MAU ${fmt.pct(act.dau_mau)}（近 30 日平均每天在用 ÷ 近 30 日在用）`].filter(Boolean).join("；")),
        line("新用户 7 日激活率", ratioText(act7) ?? pending("近 4 个已满 7 天的注册周里还没有可算的人"), act7 ? `${act7.from_week ?? "—"} 起的 ${fmt.int(act7.weeks)} 个注册周：注册后 7 日内（第 0～6 天）首次有效使用` : undefined),
        line("7 日留存", retText(ret.d7, "7 日留存（激活后第 1～7 天任一天再用）")),
        line("30 日留存", retText(ret.d30, "30 日留存（激活后第 24～30 天任一天再用）")),
      ),
      // 控制台评审 P1-3：四层口径（登录 / 在线 / 在用 / 价值交付）一段写全，可展开
      defsNote({ coverage: act.coverage, events: true }),
    ),
    { sub: act.today ? `截至 ${act.today} · 北京时间` : undefined, actions: can("usage.read") ? h("button", { type: "button", class: "link small", onclick: () => openCohorts(act) }, "留存表", icon("chevron")) : null },
  );
}

/**
 * 留存表抽屉：按激活周（次日 / 7 日 / 30 日、14 日内完成任务）或按注册周（7 日激活）；未成熟写“统计中”。
 * 控制台评审 P1-1：整周早于账本启用日的组不出（控制面已不给；旧云端给了也在这里滤掉——那是“无数据”，不是“0 人”）；
 * 人数为 null 写“无数据”；14 日内完成任务窗口已定稿、这组没人上报（no_reports）写“—（客户端没上报）”，不写“统计中”。
 */
const DAY_MS = 86_400_000;
export const weekEnd = (week) => (Number.isFinite(Date.parse(`${week}T00:00:00Z`)) ? new Date(Date.parse(`${week}T00:00:00Z`) + 6 * DAY_MS).toISOString().slice(0, 10) : null);
export const cohortsInLedger = (rows, ledgerSince) => (ledgerSince ? rows.filter((x) => !x.week || (weekEnd(x.week) ?? ledgerSince) >= ledgerSince) : rows);
export const cohortCell = (c, why) =>
  c && c.no_reports
    ? h("span", { class: "muted", title: "窗口已结束，但这组没有一个人的电脑上报过使用统计（客户端需新版）：不知道，不是 0%" }, "—（客户端没上报）")
    : c && Number(c.den) > 0
      ? h("span", { title: `${fmt.int(c.num)}/${fmt.int(c.den)}` }, ratioText(c))
      : c && Number(c.den) === 0
        ? h("span", { class: "muted", title: "没有可算的人" }, "—")
        : h("span", { class: "cohort-pending", title: why }, "统计中");
function openCohorts(act) {
  const body = h("div", { class: "stack-sm" });
  const seg = h("div");
  let by = "activation";
  const cell = cohortCell;
  const sizeCell = (x) => (x.size === null || x.size === undefined ? h("span", { class: "muted", title: "账本启用之前：没有数据" }, "无数据") : fmt.int(x.size));
  const draw = (r) => {
    const cov = r.coverage ?? act.coverage;
    clear(
      body,
      dataTable({
        state: { sort: "week", asc: false },
        rows: cohortsInLedger(r.cohorts ?? [], cov?.ledger_since ?? null),
        empty: "还没有可分组的人",
        caption: "留存表",
        columns:
          by === "activation"
            ? [
                { key: "week", label: "激活周", value: (x) => x.week ?? "", render: (x) => `${x.week ?? "—"} 起` },
                { key: "size", label: "激活人数", num: true, value: (x) => (x.size === null || x.size === undefined ? -1 : Number(x.size) || 0), render: sizeCell },
                { key: "d1", label: "次日", sortable: false, render: (x) => cell(x.d1, "窗口还没结束") },
                { key: "d7", label: "7 日", sortable: false, title: "激活后第 1～7 天任一天再用", render: (x) => cell(x.d7, "窗口还没结束") },
                { key: "d30", label: "30 日", sortable: false, title: "激活后第 24～30 天任一天再用", render: (x) => cell(x.d30, "窗口还没结束") },
                { key: "task_done_14d", label: "14 日内完成任务", sortable: false, title: "分母只含客户端已上报过事件的人", render: (x) => cell(x.task_done_14d, "窗口还没结束（激活后 14 日 + 3 天迟到窗口）") },
              ]
            : [
                { key: "week", label: "注册周", value: (x) => x.week ?? "", render: (x) => `${x.week ?? "—"} 起` },
                { key: "size", label: "注册人数", num: true, value: (x) => (x.size === null || x.size === undefined ? -1 : Number(x.size) || 0), render: sizeCell },
                { key: "activation_7d", label: "7 日内激活", sortable: false, title: "注册后 7 日内（第 0～6 天）首次有效使用", render: (x) => cell(x.activation_7d, "还没满 7 天") },
              ],
      }),
      // 控制台评审 P1-3：脚注与首页同一段四层口径
      defsNote({ coverage: cov, events: by === "activation" }),
      note("账本启用之前注册的人首次使用只是“约”，不进分组；账本启用之前的整周不出（没有数据，不是 0 人）"),
    );
  };
  const loadCohorts = () => {
    clear(seg, segmented([{ id: "activation", label: "按激活周" }, { id: "registration", label: "按注册周" }], by, (v) => ((by = v), loadCohorts()), "分组方式"));
    clear(body, loadingBlock("正在读取留存表…"));
    api.get("/v1/ops/activity/cohorts", { by, weeks: 12 }).then(draw, (e) => clear(body, errorBlock(e, loadCohorts)));
  };
  openDrawer({ title: "留存表", subtitle: "按周分组；账本启用之前的周不出；窗口没结束的写“统计中”", body: h("div", { class: "stack-sm" }, seg, body), wide: true });
  loadCohorts();
}

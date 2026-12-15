/**
 * 本所 · 用量：按日、按成员、按模型的汇总，与逐请求明细（不含内容）；明细可导出 CSV。
 * 实际消耗（token）与计费金额（元，按价目计）分列，不互相换算。
 * 接口：GET /v1/firm/usage/summary?days=；GET /v1/firm/usage/records?from&to&aid&alias&cursor；/records.csv 同参数（契约 §3.3）。
 */
import * as api from "../api.js";
import { billingBadges, ctx, go, outcomeBadge, pageHead, sourceBadge } from "../domain.js";
import { bjDay, bjMonth, btn, clear, confirmAction, dataTable, emptyBlock, errorBlock, field, fmt, h, hbars, icon, load, monthShift, loadingBlock, mono, panel, readForm, segmented, settingRow, stat, stateCell, tabBar, toast, trendChart } from "../ui.js";

const st = { view: "summary", days: 30, from: `${bjDay().slice(0, 7)}-01`, to: bjDay(), aid: "", alias: "", members: [], models: [] };
const tokensOf = (r) => (Number(r.tokens_in) || 0) + (Number(r.tokens_out) || 0);

export function render(page, r) {
  // 视图跟着地址走：点侧栏“用量”（不带 ?view）总是回到汇总，刷新页面也停在同一视图
  st.view = r.params.view === "records" ? "records" : r.params.view === "allocation" && r.section === "firm" ? "allocation" : "summary";
  const tabs = h("div");
  const box = h("div", { class: "stack" });
  // 第 72 批（D-306 第 5 条）：个人用户在“我的 · 用量”看同一页（#/me/usage）；团队管理员在“本所 · 用量”
  const sec = r.section === "me" ? "me" : "firm";
  st.sec = sec;
  page.append(pageHead(sec === "me" ? "用量" : "团队用量", "逐请求只记用量，不含任何内容"), tabs, box);
  const draw = () => {
    clear(tabs, tabBar([{ id: "summary", label: "汇总" }, { id: "records", label: "逐请求明细" }, ...(sec === "firm" ? [{ id: "allocation", label: "额度分配" }] : [])], st.view, (id) => {
      const want = id !== "summary" ? `#/${sec}/usage?view=${id}` : `#/${sec}/usage`;
      if (location.hash === want) return;
      location.hash = want;
    }));
    if (st.view === "summary") summary(box);
    else if (st.view === "allocation") allocation(box);
    else records(box);
  };
  draw();
}

function summary(box) {
  const head = h("div", { class: "toolbar" }, segmented([{ id: 7, label: "近 7 日" }, { id: 30, label: "近 30 日" }, { id: 90, label: "近 90 日" }], st.days, (d) => ((st.days = d), summary(box)), "天数"));
  const body = h("div", { class: "stack" });
  clear(box, head, body, st.sec === "firm" ? monthly() : null);
  load(body, () => api.get("/v1/firm/usage/summary", { days: st.days }), (d) => {
    const t = d.totals ?? {};
    const daily = d.daily ?? [];
    st.members = (d.by_member ?? []).map((m) => [m.aid, m.name ?? m.email ?? m.aid]);
    const allTokens = Number(t.tokens) || tokensOf(t);
    const shareOf = (m) => (m.share !== undefined && m.share !== null ? m.share : allTokens > 0 ? (Number(m.tokens) || tokensOf(m)) / allTokens : null);
    st.models = (d.by_model ?? []).map((m) => [m.alias, m.label ?? m.alias]);
    body.append(
      h(
        "div",
        { class: "kpis" },
        stat("AI 调用", `${fmt.int(t.requests)} 次`, `近 ${st.days} 日`),
        st.sec === "me" ? null : stat("实际消耗", `${fmt.tokens(tokensOf(t) || t.tokens)} token`, `输入 ${fmt.tokens(t.tokens_in)}（缓存 ${fmt.tokens(t.tokens_cached)}）· 输出 ${fmt.tokens(t.tokens_out)}`),
        stat("计费金额", fmt.cny(t.value_cny), "按价目计的用量价值（元）"),
        st.sec === "me" ? stat("用到的模型", fmt.int((d.by_model ?? []).filter((m) => Number(m.requests) > 0).length), "有调用的模型") : stat("有调用的成员", fmt.int((d.by_member ?? []).filter((m) => Number(m.requests) > 0).length), `近 ${st.days} 日有 AI 调用`, { title: "按调用次数数人；与团队概览的“在用”（当天至少一次真实模型成功作答）不是一个口径" }),
      ),
      // 评审第二轮（K16b）：个人用户主视图只给次数，token 留在“逐请求明细”
      st.sec === "me" ? panel("按日调用", daily.length ? trendChart({ labels: daily.map((x) => x.day), series: [{ name: "AI 调用", values: daily.map((x) => Number(x.requests) || 0), kind: "bar" }], format: (v) => `${fmt.int(v)} 次`, tick: (l) => l.slice(5), height: 170 }) : h("p", { class: "muted small" }, "这段时间没有调用")) : panel("按日", daily.length ? trendChart({ labels: daily.map((x) => x.day), series: [{ name: "输入 token", values: daily.map((x) => Number(x.tokens_in) || 0), kind: "bar", stack: true }, { name: "输出 token", values: daily.map((x) => Number(x.tokens_out) || 0), kind: "bar", stack: true, cls: "s2" }], format: (v) => fmt.tokens(v), tick: (l) => l.slice(5), height: 220 }) : emptyBlock("这段时间没有用量"), { sub: "实际消耗（token），北京时间日" }),
      h(
        "div",
        { class: st.sec === "me" ? "stack" : "grid-2" },
        st.sec === "me" ? null : panel(
          "按成员",
          dataTable({
            rows: d.by_member ?? [],
            stickyFirst: true,
            state: { sort: "tokens", asc: false },
            empty: "没有成员用量",
            // 地址已是 ?view=records（先切到明细再切回汇总）时改 hash 不触发 hashchange：直接重绘，免得“点了没反应”
            onRow: (m) => {
              st.aid = m.aid;
              st.view = "records";
              if (location.hash === `#/${st.sec}/usage?view=records`) ctx.reload?.();
              else location.hash = `#/${st.sec}/usage?view=records`;
            },
            columns: [
              { key: "name", label: "成员", render: (m) => h("div", { class: "cell-2" }, h("b", {}, m.name ?? "—"), h("small", {}, m.email ?? "")) },
              { key: "requests", label: "请求", num: true, render: (m) => fmt.int(m.requests) },
              { key: "tokens", label: "token", num: true, value: (m) => Number(m.tokens ?? tokensOf(m)) || 0, render: (m) => h("span", { title: fmt.int(m.tokens ?? tokensOf(m)) }, fmt.tokens(m.tokens ?? tokensOf(m))) },
              { key: "value_cny", label: "金额", num: true, value: (m) => m.value_cny ?? null, render: (m) => fmt.cny(m.value_cny) },
              // 控制面 by_member 不带 share：用同一应答里的真实 token 算“占本所用量”（所选天数内），不另造数
              { key: "share", label: "占团队用量", title: "所选天数内此人 token ÷ 全团队 token", num: true, value: (m) => shareOf(m) ?? -1, render: (m) => fmt.pct(shareOf(m)) },
            ],
          }),
          { sub: "点一行看此人的明细", flush: true },
        ),
        panel("按模型", hbars((d.by_model ?? []).map((m) => ({ label: m.label ?? m.alias, value: Number(m.tokens) || 0, note: `${fmt.pct(m.share)} · ${fmt.int(m.requests)} 次${m.value_cny !== undefined ? ` · ${fmt.cny(m.value_cny)}` : ""}`, title: m.alias })), { format: (v) => `${fmt.tokens(v)} token`, empty: "没有模型用量" })),
      ),
    );
  }, "正在读取用量…");
}

/** V55 D3：团队月度用量摘要（按成员与事项编号），给财务、合伙人核对成本 */
function monthly() {
  const months = Array.from({ length: 12 }, (_, i) => monthShift(bjMonth(), -i));
  const sel = h("select", { "aria-label": "月份" }, months.map((m) => h("option", { value: m }, m)));
  const save = (format, label) =>
    btn(label, async (ev) => {
      const b = ev.currentTarget;
      b.disabled = true;
      try {
        await api.downloadFile("/v1/firm/usage/matters", { month: sel.value, format }, `团队用量-${sel.value}.${format}`);
        toast("已导出");
      } catch (e) {
        toast(e.message, "error");
      } finally {
        b.disabled = false;
      }
    }, { icon: icon("download"), size: "sm" });
  return panel("月度用量摘要", h("div", { class: "toolbar" }, sel, save("xlsx", "导出 Excel"), save("csv", "导出 CSV"), h("span", { class: "muted small" }, "按成员和事项编号汇总。云端不知道编号对应哪个事项，请在律所电脑上对照。")));
}

function records(box) {
  const specs = [
    { name: "from", label: "起", type: "date", value: st.from },
    { name: "to", label: "止", type: "date", value: st.to },
    { name: "aid", label: "成员", type: "select", options: [["", "全部成员"], ...st.members], value: st.aid },
    { name: "alias", label: "模型", type: "select", options: [["", "全部模型"], ...st.models], value: st.alias },
  ];
  const form = h("form", { class: "filters", novalidate: true }, specs.map(field), h("div", { class: "filter-actions" }, h("button", { type: "submit", class: "btn primary" }, "查询"), btn("导出 CSV", async (ev) => {
    const b = ev.currentTarget;
    // 按框里当前的条件导出（改了日期没点“查询”也不会导出旧范围）
    const v = readForm(form, specs);
    if (v.from > v.to) return void toast("起始日期晚于结束日期", "error");
    Object.assign(st, v);
    b.disabled = true;
    try {
      await api.downloadCsv("/v1/firm/usage/records.csv", params(), `kwl-firm-usage-${st.from}_${st.to}.csv`);
      toast("已导出");
    } catch (e) {
      toast(e.message, "error");
    } finally {
      b.disabled = false;
    }
  }, { icon: icon("download") })));
  const list = h("div", { class: "stack-sm" });
  clear(box, form, list);
  // 直接打开明细（没先看汇总）时成员下拉只有“全部成员”：补读一次成员名单
  if (!st.members.length)
    api.get("/v1/firm/members").then(
      (d) => {
        const ms = (Array.isArray(d) ? d : d.members ?? []).map((m) => [m.aid, m.name ?? m.email ?? m.aid]).filter(([aid]) => aid);
        const sel = form.querySelector("select[name=aid]");
        if (!ms.length || !sel || st.members.length) return;
        st.members = ms;
        for (const [v, l] of ms) sel.append(h("option", { value: v, selected: v === st.aid }, l));
      },
      () => {},
    );
  const params = () => ({ from: st.from, to: st.to, aid: st.aid, alias: st.alias });
  let rows = [];
  let next = null;
  const more = h("div", { class: "more" });
  const table = h("div");
  const drawTable = () => {
    clear(
      table,
      dataTable({
        rows,
        state: { sort: "at", asc: false },
        empty: "这段时间没有请求",
        rowClass: (r) => (r.usage_source === "estimated" ? "estimated" : ""),
        columns: [
          { key: "at", label: "时间", render: (r) => fmt.full(r.at) },
          { key: "member", label: "成员", value: (r) => r.member ?? "" },
          { key: "alias", label: "模型", render: (r) => mono(r.alias ?? "—") },
          { key: "tokens_in", label: "输入", num: true, render: (r) => fmt.tokens(r.tokens_in) },
          { key: "tokens_cached", label: "缓存", num: true, render: (r) => fmt.tokens(r.tokens_cached) },
          { key: "tokens_out", label: "输出", num: true, render: (r) => fmt.tokens(r.tokens_out) },
          { key: "value_cny", label: "金额", num: true, value: (r) => r.value_cny ?? null, render: (r) => fmt.cny(r.value_cny, 4) },
          // 第 62 批口径：待对账、服务出错都不计费（原先“中断估算”的说法与实际不符）
          { key: "outcome", label: "结果", render: (r) => h("span", { class: "badges" }, outcomeBadge(r.outcome), billingBadges(r), r.reconcile === "pending" ? null : sourceBadge(r.usage_source)) },
          { key: "request_id", label: "请求编号", render: (r) => mono(String(r.request_id ?? "").slice(0, 14), r.request_id) },
        ],
      }),
    );
    clear(more, next ? btn("加载更多", () => fetchPage(true), { size: "sm" }) : rows.length ? h("small", { class: "muted" }, `共 ${rows.length} 条`) : null);
  };
  const fetchPage = async (append) => {
    if (!append) clear(list, loadingBlock("正在读取明细…"));
    try {
      const r = await api.get("/v1/firm/usage/records", { ...params(), cursor: append ? next : undefined });
      rows = append ? [...rows, ...(r.records ?? [])] : r.records ?? [];
      next = r.next ?? null;
      clear(list, table, more);
      drawTable();
    } catch (e) {
      clear(list, errorBlock(e, () => fetchPage(false)));
    }
  };
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    Object.assign(st, readForm(form, specs));
    if (st.from > st.to) return void toast("起始日期晚于结束日期", "error");
    fetchPage(false);
  });
  fetchPage(false);
}

/**
 * V55 第 8 项与 D5：每人的上限与已用、成员之间临时调拨、用到 100% 停不停。百分比都以“一个席位的额度”为 100%。
 * 接口：GET /v1/firm/quota/allocation；POST /v1/firm/quota/transfers[/{id}/revoke]；PUT /v1/firm/cap。
 */
function allocation(box) {
  const reload = () => load(box, () => Promise.all([api.get("/v1/firm/quota/allocation"), api.get("/v1/firm/overview")]), ([d, o]) => draw(d, o), "正在读取额度分配…");
  const admin = ctx.firmRole === "admin";
  const pct = (v) => (v === null || v === undefined ? "不设" : `${fmt.num(v, 1)}%`);
  const draw = (d, o) => {
    const ms = d.members ?? [];
    const cap = o.quota?.cap_pct ?? o.quota?.monthly_cap_pct ?? null;
    const move = async (to) => {
      // 没设上限的人不受个人额度限制，调给他没有意义
      const from = ms.filter((m) => m.aid !== to.aid && m.limit_pct !== null).sort((a, b) => b.limit_pct - b.used_pct - (a.limit_pct - a.used_pct));
      if (!from.length) return void toast("没有可以调出的成员：要先有设了上限的成员", "error");
      const v = await confirmAction({
        title: `调额度给${to.name}`,
        fields: [
          { name: "from_aid", label: "从谁那里调", type: "select", options: from.map((m) => [m.aid, `${m.name}（还剩 ${pct(Math.max(0, m.limit_pct - m.used_pct))}）`]), value: from[0].aid },
          { name: "pct", label: "调多少（% 的每席额度）", type: "number", min: 5, max: 1000, step: 5, value: 20, required: true },
        ],
        consequences: ["立刻生效，只在本期有效，下一期自动恢复；", "两个人都会收到通知；还没用掉的随时可以撤销。"],
        confirmLabel: "调拨",
        run: (x) => api.post("/v1/firm/quota/transfers", { from_aid: x.from_aid, to_aid: to.aid, pct: x.pct }),
      });
      if (v) (toast("已调拨"), reload());
    };
    const revoke = async (t) => {
      const v = await confirmAction({ title: "撤销这笔调拨", lead: h("p", {}, `${t.from_name}调给${t.to_name} ${t.pct}%`), consequences: ["立刻生效；对方已经用掉的不收回，但之后可能马上到上限。"], confirmLabel: "撤销", run: () => api.post(`/v1/firm/quota/transfers/${api.seg(t.id)}/revoke`) });
      if (v) (toast("已撤销"), reload());
    };
    const setStop = async (stop) => {
      if (stop === (cap === 100)) return;
      const v = await confirmAction({
        title: stop ? "用到 100% 就停" : "用完继续用，到期结算",
        consequences: [stop ? "全团队用完本期额度后暂停调用 AI，下一期自动恢复；" : "全团队用完本期额度后照常能用，超出的部分按合同单价结算；", "立刻生效。"],
        confirmLabel: "保存",
        run: () => api.put("/v1/firm/cap", { monthly_cap_pct: stop ? 100 : null }),
      });
      if (v) toast("已保存");
      reload();
    };
    clear(
      box,
      d.overage
        ? panel("额度用完后", h("div", { class: "settings wide-desc" }, d.overage === "stop" ? settingRow("用到 100% 就停", "按合同约定，全团队用完本期额度后暂停调用 AI。") : settingRow("全团队用完本期额度后", cap !== null && cap !== 100 ? `现在设了 ${cap}% 的月度上限，到上限就停；在“团队概览”里改。` : "合同约定超出后可以继续用，按份结算。也可以设成用到 100% 就停。", cap !== null && cap !== 100 ? btn("去团队概览", () => go("firm/overview"), { size: "sm" }) : segmented([{ id: "go", label: "继续用" }, { id: "stop", label: "到 100% 就停" }], cap === 100 ? "stop" : "go", (v) => (admin ? setStop(v === "stop") : toast("只有团队管理员能改", "error")), "额度用完后"))))
        : null,
      panel(
        "每人额度",
        dataTable({
          rows: ms,
          state: { sort: "used_pct", asc: false },
          stickyFirst: true,
          empty: "还没有成员",
          columns: [
            { key: "name", label: "成员", render: (m) => h("b", {}, m.name) },
            { key: "used_pct", label: "本期已用", num: true, render: (m) => (m.used_pct === 0 && m.used_ratio > 0 ? "<0.1%" : pct(m.used_pct)) },
            { key: "limit_pct", label: "上限", num: true, value: (m) => m.limit_pct ?? Infinity, render: (m) => h("span", { title: m.own_limit ? "单独设置的上限" : d.default_multiple ? `合同约定：每席额度的 ${d.default_multiple} 倍` : undefined }, pct(m.limit_pct)) },
            { key: "transfer_pct", label: "调入 / 调出", num: true, render: (m) => (m.transfer_pct ? `${m.transfer_pct > 0 ? "+" : ""}${fmt.num(m.transfer_pct, 1)}%` : "—") },
            { key: "hit_days", label: "到上限的日子", value: (m) => m.hit_days.length, render: (m) => (m.hit_days.length ? h("div", { class: "cell-2" }, stateCell(`${m.hit_days.length} 天`, "warn"), h("small", {}, m.hit_days.map((x) => x.slice(5)).join("、"))) : h("span", { class: "muted" }, "没有")) },
            { key: "_act", label: "", sortable: false, class: "act", render: (m) => (admin && m.limit_pct !== null ? btn("调给他…", () => move(m), { size: "sm" }) : null) },
          ],
        }),
        { flush: true, sub: "100% = 一个席位一期的额度；单独改上限在“成员”里" },
      ),
      (d.transfers ?? []).length
        ? panel("本期调拨", dataTable({ rows: d.transfers, empty: "", columns: [{ key: "at", label: "时间", render: (t) => fmt.full(t.at) }, { key: "from_name", label: "从" }, { key: "to_name", label: "到" }, { key: "pct", label: "多少", num: true, render: (t) => `${t.pct}%` }, { key: "by_name", label: "操作人" }, { key: "_act", label: "", sortable: false, class: "act", render: (t) => (t.revoked_at ? h("small", { class: "muted" }, `${t.revoked_by_name}已撤销`) : admin ? btn("撤销…", () => revoke(t), { size: "sm" }) : null) }] }), { flush: true })
        : null,
    );
  };
  reload();
}

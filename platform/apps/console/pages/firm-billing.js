/**
 * 本所 · 账单：席位费、加量费、应收、用量价值（按价目计）；不含成本与毛利。北京时间自然月，金额以元计。
 * 接口：GET /v1/firm/billing?period=YYYY-MM（契约 §3.3）。
 */
import * as api from "../api.js";
import { isNoAiPlan, isTrialPlan, pageHead } from "../domain.js";
import { REFUND, REFUND_REASON, progressText, STATEMENT } from "./contracts.js";
import { bjMonth, btn, clear, dataTable, facts, fmt, h, icon, load, monthShift, panel, selectEl, stat, stateCell, toast } from "../ui.js";

const st = { period: bjMonth() };

export function render(page) {
  const cur = bjMonth();
  const months = Array.from({ length: 12 }, (_, i) => monthShift(cur, -i));
  const box = h("div", { class: "stack" });
  const sel = selectEl(months.map((m) => [m, m === cur ? `${m}（本期）` : m]), st.period, (v) => ((st.period = v), reload()), { "aria-label": "账期" });
  page.append(pageHead(location.hash.startsWith("#/me/") ? "账单" : "团队账单", "按北京时间自然月出账", sel), box);
  // V55 D5：有合同的团队先看合同与结算单；没有合同的照旧只有月度账单
  const firm = !location.hash.startsWith("#/me/");
  const reload = () =>
    load(box, () => Promise.all([api.get("/v1/firm/billing", { period: st.period }), firm ? api.get("/v1/firm/contract").catch((e) => (e.status === 404 ? null : Promise.reject(e))) : null]), ([d, c]) => {
      draw(box, d);
      if (c && (c.contract || c.statements.length || c.refunds.length)) box.prepend(...contractBlocks(c));
    }, "正在读取账单…");
  reload();
}

/**
 * 第 72 批评审（K16c）：写给付钱的人看——首格直接给结论“本月费用”；试用期（席位没有定价）写“试用期免费”，不列一串“未定价”；
 * 个人空间不讲席位；调用量用“AI 调用 N 次”，token 只放在悬停。
 */
function draw(box, raw) {
  const d = raw.bill ?? raw;
  const plan = d.plan ?? {};
  const personal = location.hash.startsWith("#/me/");
  // 评审 R2 / T5：试用（套餐是试用套餐）与未定价（套餐席位单价还没设，本月暂不收费）分开说——对付钱的人更不能说错
  const unpriced = d.seat_price_cny === null || d.seat_price_cny === undefined;
  const trial = unpriced && isTrialPlan(plan.id ? plan : { id: d.plan_id, label: d.plan_label });
  const noAi = isNoAiPlan(plan.id ? plan : { id: d.plan_id });
  const tokens = d.tokens === undefined ? null : `${fmt.tokens(d.tokens)} token`;
  clear(
    box,
    !unpriced && d.priced === false ? h("div", { class: "banner warn" }, icon("alert"), h("span", {}, "部分价目还没配齐：合计只含已定价的部分。")) : null,
    d.basis === "current_estimate" ? h("div", { class: "banner warn" }, icon("alert"), h("span", {}, "这个月的费用按现在的套餐与席位估算（当月结束时没有留下记录），以正式账单为准。")) : null,
    h(
      "div",
      { class: "kpis" },
      noAi ? stat("本月费用", "¥0", "无 AI 额度：不收费") : trial ? stat("本月费用", "¥0", "试用期免费") : unpriced ? stat("本月费用", "¥0", "本月暂不收费（套餐尚未定价）") : stat("本月费用", fmt.cny(d.revenue_cny), personal ? `套餐费 ${fmt.cny(d.seat_fee_cny)} + 加量费 ${fmt.cny(d.boost_fee_cny)}` : d.contract ? "合同年费折到每月，实际按结算单付" : `席位费 ${fmt.cny(d.seat_fee_cny)} + 加量费 ${fmt.cny(d.boost_fee_cny)}`),
      unpriced ? null : stat(personal ? "套餐费" : "席位费", fmt.cny(d.seat_fee_cny), personal ? "个人版" : `${d.contract_days < d.month_days ? `合同内 ${d.contract_days} / ${d.month_days} 天，` : ""}${fmt.int(d.seats)} 席 × ${fmt.cny(d.seat_price_cny)}`),
      stat("加量", d.boost_pct ? `+${d.boost_pct}%` : "无", noAi ? "无 AI 额度：不能加量" : trial ? "试用期加量不收费" : unpriced ? "套餐尚未定价：加量暂不收费" : d.boost_pct ? `加量费 ${fmt.cny(d.boost_fee_cny)}` : "本月没有加量"),
      stat("AI 调用", `${fmt.int(d.requests)} 次`, tokens ? h("span", { title: tokens }, d.contract ? "额度内不另收费" : ["按价目折合 ", fmt.cny(d.value_cny), "，不另收费"]) : "不另收费"),
    ),
    panel(
      `${d.period ?? st.period} 明细`,
      facts([
        ["套餐", plan.label ?? plan.id ?? d.plan_label ?? "—"],
        personal ? null : ["席位", fmt.int(d.seats)],
        personal ? null : ["席位单价", noAi ? "不收费" : unpriced ? "尚未定价" : fmt.cny(d.seat_price_cny)],
        ["加量", d.boost_pct ? `+${d.boost_pct}%` : "—"],
        ["AI 调用", `${fmt.int(d.requests)} 次`, tokens ?? undefined],
        ["状态", d.status ?? (d.period === bjMonth() ? "本月进行中，数字会随用量变化" : "—")],
      ]),
      { sub: noAi ? "无 AI 额度：不收费；要用 AI 须改为付费套餐" : trial ? "试用期内不收费" : unpriced ? "套餐尚未定价：定价后按月出账" : personal ? "本月费用 = 套餐费 + 加量费" : d.contract ? "供内部分摊参考；付款以结算单为准" : "本月费用 = 席位费 + 加量费" },
    ),
  );
}

/** V55 D5：合同条款、本期进度、结算单（可下载明细）、失败返还 */
function contractBlocks(d) {
  const c = d.contract;
  const save = async (ev, s, format) => {
    const b = ev.currentTarget;
    b.disabled = true;
    try {
      await api.downloadFile(`/v1/firm/statements/${api.seg(s.id)}/export`, { format }, `结算单-${s.no}.${format}`);
      toast("已下载");
    } catch (e) {
      toast(e.message, "error");
    } finally {
      b.disabled = false;
    }
  };
  return [
    ...(d.ended ?? []).map((x) => h("div", { class: `banner ${x.refund_left_cny > 0 ? "warn" : "info"} soft` }, icon("info"), h("span", {}, `合同 ${x.no} 以 ${x.on} 为最后一天提前终止。${x.refund_due_cny > 0 ? `应退 ${fmt.cny(x.refund_due_cny)}，${x.refund_left_cny > 0 ? `还有 ${fmt.cny(x.refund_left_cny)} 没退` : "已经退完"}。` : ""}电脑上的案卷与成果不受影响。`))),
    c
      ? panel(
          "合同",
          h(
            "div",
            { class: "stack-sm" },
            d.next_adjust ? h("div", { class: "banner info soft" }, icon("info"), h("span", {}, `上游模型价格变动超过合同约定，${fmt.date(d.next_adjust.from)} 起按合同调整每席含的额度；席位价格不变。`)) : null,
            d.suggest_seats ? h("div", { class: "banner info soft" }, icon("info"), h("span", {}, `连续两个月超出额度 30% 以上：加 ${d.suggest_seats.seats} 席可能更划算，需要时联系中软。`)) : null,
            facts([
              ["编号", c.no],
              ["期限", `${c.start} 至 ${c.end}`],
              ["席位", `${fmt.int(c.seats)} 席，每席每年 ${fmt.cny(c.seat_price_year_cny)}${c.next_year_seat_price_cny !== null ? `；第二年起 ${fmt.cny(c.next_year_seat_price_cny)}` : ""}`],
              ["额度用完后", c.overage === "stop" ? "暂停调用 AI，下一期恢复" : `可以继续用，${c.settle === "quarter" ? "每季" : "每月"}结算一次；每份（一个席位一个月额度的 10%）${fmt.cny(c.overage_per_10pct_cny)}`],
              ["每人上限", `每席额度的 ${c.member_multiple} 倍，可在“成员”里单独改`],
            ]),
            d.progress ? h("p", { class: "muted small" }, progressText(d.progress, c)) : null,
          ),
        )
      : null,
    panel(
      "结算单",
      dataTable({
        rows: d.statements,
        state: { sort: "issued_at", asc: false },
        empty: "还没有结算单",
        columns: [
          { key: "no", label: "编号", render: (s) => h("div", { class: "cell-2" }, h("b", {}, s.no), h("small", {}, s.title), s.months?.some((m) => m.estimated) ? h("small", { class: "tone-text-warn" }, "有月份没有留下当期记录，按现在的席位与套餐算：请先核对") : null) },
          { key: "issued_at", label: "出单", render: (s) => fmt.date(s.issued_at) },
          { key: "amount_cny", label: "金额", num: true, render: (s) => fmt.cny(s.payable_cny) },
          { key: "status", label: "状态", render: (s) => h("div", { class: "cell-2" }, stateCell(...(STATEMENT[s.status] ?? [s.status, "neutral"])), s.payment ? h("small", {}, `${s.payment.on} 到账`) : s.received_cny > 0 ? h("small", {}, `已收 ${fmt.cny(s.received_cny)}，还差 ${fmt.cny(s.owed_cny)}`) : s.invoice ? h("small", {}, `发票 ${s.invoice.no}`) : null) },
          { key: "_act", label: "", sortable: false, class: "act", render: (s) => h("span", { class: "btn-row nowrap" }, btn("Excel", (ev) => save(ev, s, "xlsx"), { size: "sm", icon: icon("download") }), btn("CSV", (ev) => save(ev, s, "csv"), { size: "sm" })) },
        ],
      }),
      { flush: true, sub: "明细含各月用量、按成员与按事项（匿名编号）的占比" },
    ),
    panel(
      "失败返还",
      dataTable({
        rows: d.refunds,
        state: { sort: "received_at", asc: false },
        empty: "没有返还记录",
        columns: [
          { key: "received_at", label: "时间", render: (r) => h("span", { title: fmt.full(r.received_at) }, fmt.ago(r.received_at)) },
          { key: "name", label: "成员" },
          { key: "reason", label: "原因", render: (r) => REFUND_REASON[r.reason] ?? "其他" },
          { key: "share", label: "占每席额度", num: true, render: (r) => (r.share > 0 && r.share < 0.001 ? "<0.1%" : fmt.pct(r.share)) },
          { key: "status", label: "状态", render: (r) => h("div", { class: "cell-2" }, stateCell(...(REFUND[r.status] ?? [r.status, "neutral"])), r.note ? h("small", {}, r.note) : null) },
        ],
      }),
      { flush: true, sub: "因系统原因没做完的任务，用掉的额度退回来" },
    ),
  ].filter(Boolean);
}

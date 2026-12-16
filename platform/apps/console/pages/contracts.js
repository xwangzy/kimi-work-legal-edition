/**
 * 合同与结算单（V55 D5）。两处用：客户详情“订阅与账单”里的一家客户（contractPanel），运营“计费”页里的全部客户（allContracts）。
 * 没有支付通道：只出结算单、登记已开票与已收款。价格只来自录入的合同。
 * 提前终止：先看到那天按实际天数该收该退多少，再登记；退款在线下办，办完逐笔登记。
 * 接口：GET/PUT /v1/ops/tenants/{tid}/contract、GET …/contract/end-preview、POST …/contract/end|end-undo|refund|credit-note|entry-undo|cancel、POST …/contract/upstream、…/statements、…/statements/{id}/invoice|payment|void|undo、GET …/statements/{id}/export、
 *       POST …/refunds/{id}/approve|reject；GET /v1/ops/contracts、/v1/ops/statements(.csv)。
 */
import * as api from "../api.js";
import { can, go, needs } from "../domain.js";
import { bjDay, btn, clear, confirmAction, dataTable, facts, fmt, fold, h, icon, load, note, panel, selectEl, stateCell, toast } from "../ui.js";

export const STATEMENT = { issued: ["待开票", "warn"], invoiced: ["已开票，待收款", "info"], partial: ["收了一部分", "warn"], paid: ["已收款", "ok"], void: ["已作废", "neutral"], none_due: ["无需付款", "neutral"] };
export const REFUND = { done: ["已返还", "ok"], pending: ["待核对", "warn"], rejected: ["未返还", "neutral"] };
export const REFUND_REASON = { upstream_failed: "模型服务出错", timed_out: "超时", app_crashed: "客户端异常退出", other_system: "其他系统原因" };
const SETTLE = { month: "按月", quarter: "按季" };
const OVER = { settle: "继续用，到期结算", stop: "用到 100% 就停" };
const M = "billing.manage";
/** 一次登记的编号：对话框打开时生成，重发（网络断了再点）用同一个，云端只记一笔。 */
const entryKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
const gated = (o = {}) => ({ ...o, disabled: o.disabled || !can(M), title: needs(M) ?? o.title });

const termFields = (v, seats) => [
  { name: "no", label: "合同编号", type: "text", required: true, maxlength: 60, value: v.no ?? "" },
  { name: "signed_on", label: "签订日", type: "date", value: v.signed_on ?? "" },
  { name: "start", label: "起", type: "date", required: true, value: v.start ?? "" },
  { name: "end", label: "止（含当日）", type: "date", required: true, value: v.end ?? "" },
  { name: "seats", label: "席位", type: "number", min: 3, step: 1, required: true, value: v.seats ?? Math.max(3, seats ?? 3), hint: "至少 3 席" },
  { name: "seat_price_year_cny", label: "每席每年（元）", type: "number", min: 0, step: "0.01", required: true, value: v.seat_price_year_cny ?? "" },
  { name: "next_year_seat_price_cny", label: "第二年起每席每年（元）", type: "number", min: 0, step: "0.01", value: v.next_year_seat_price_cny ?? "", hint: "不填 = 与第一年相同" },
  { name: "settle", label: "结算周期", type: "select", options: Object.entries(SETTLE), value: v.settle ?? "quarter" },
  { name: "overage", label: "额度用完后", type: "select", options: Object.entries(OVER), value: v.overage ?? "settle" },
  { name: "overage_per_10pct_cny", label: "加量单价（元）", type: "number", min: 0, step: "0.01", value: v.overage_per_10pct_cny ?? "", hint: "每份 = 一个席位一个月额度的 10%" },
  { name: "member_multiple", label: "每人上限（每席额度的几倍）", type: "number", min: 1, max: 20, step: 1, value: v.member_multiple ?? 3 },
  { name: "upstream_threshold_pct", label: "上游价格变动超过多少才调整（%）", type: "number", min: 1, max: 100, step: 1, value: v.upstream_threshold_pct ?? 10 },
  { name: "note", label: "备注", type: "text", maxlength: 200, value: v.note ?? "" },
];
const termsOf = (v) => ({ ...v, signed_on: v.signed_on || null, note: v.note || null });

/** 一家客户的合同、待出与已出的结算单、返还核对 */
export function contractPanel(tid, refresh) {
  const box = h("div", { class: "stack-sm" });
  const reload = () => load(box, () => api.get(`${api.T(tid)}/contract`), (d) => draw(box, tid, d, reload, refresh ?? reload), "正在读取合同…");
  reload();
  return box;
}

/** refresh = 整页重读：改了合同，本期账单与加量单价也跟着变 */
function draw(box, tid, d, reload, refresh) {
  const c = d.contract ? { ...d.contract, ...d.contracts.find((x) => x.id === d.contract.id) } : null;
  const T = api.T(tid);
  const act = async (o, msg, after = reload) => {
    const r = await confirmAction(o);
    if (r) (toast(msg), after());
  };
  const edit = (mode, target = c) => {
    const last = (d.contracts ?? [])[0];
    const v = mode === "update" ? target : mode === "renew" ? { ...last, no: "", signed_on: "", start: last ? nextDay(last.end) : "", end: "" } : {};
    return act({
      title: mode === "update" ? "修改合同" : mode === "renew" ? "录入续签的合同" : "录入合同",
      wide: true,
      fields: termFields(v ?? {}, d.seats?.opened),
      validate: (x) => (x.overage === "settle" && !(x.overage_per_10pct_cny > 0) ? { field: "overage_per_10pct_cny", message: "超出继续用的合同，须填加量单价" } : null),
      consequences: ["只记录合同，不改已开通的席位：席位数不一致时请在上面的“订阅”里同步调整；", mode === "update" ? "出过席位费之后加席位，会多出一份按剩余天数算的补差结算单；出过结算单后，起止日、结算周期和席位单价不能再改；" : "从起日开始按合同算额度与结算；", "会记进客户自己的操作记录。"],
      confirmLabel: "保存",
      run: (x) => api.put(`${T}/contract`, { mode, ...(mode === "update" ? { id: target.id } : {}), terms: termsOf(x) }),
    }, "已保存", refresh);
  };
  const end = async () => {
    const pick = await confirmAction({
      title: `提前终止合同 ${c.no}`,
      fields: [{ name: "on", label: "最后一天（含当日）", type: "date", required: true, value: today(), min: c.start }],
      consequences: ["谈妥在前、登记在后的，可以写已经过去的日子；", "下一步先看到那天该收该退多少，再登记。"],
      confirmLabel: "下一步",
      run: async (v) => ({ p: await api.get(`${T}/contract/end-preview`, { id: c.id, on: v.on }), on: v.on }),
    });
    if (!pick) return;
    const { p, on } = pick;
    // 没收齐的：应收缺省按实际天数，双方另谈了一个数的改成谈的数
    const open = p.rows.filter((r) => r.received_cny < r.amount_cny);
    const later = (d.contracts ?? []).filter((x) => x.start > c.end);
    const canStop = can("tenant.terminate");
    await act({
      title: `登记终止：${on} 为最后一天`,
      wide: true,
      danger: true,
      lead: h(
        "div",
        { class: "stack-sm" },
        p.rows.length
          ? dataTable({ rows: p.rows, empty: "", columns: [{ key: "title", label: "席位费", sortable: false }, { key: "days", label: "实际天数", num: true, sortable: false, render: (r) => `${r.days} / ${r.total_days}` }, { key: "earned_cny", label: "按天数应收", num: true, sortable: false, render: (r) => fmt.cny(r.earned_cny) }, { key: "received_cny", label: "已收", num: true, sortable: false, render: (r) => fmt.cny(r.received_cny) }] })
          : h("p", { class: "muted" }, "还没有出过跨到那天之后的席位费。"),
        p.owed_cny > 0 ? h("p", {}, `按实际天数，客户还应付 ${fmt.cny(p.owed_cny)}。`) : null,
        p.straddle?.length ? h("p", { class: "tone-text-warn" }, `${p.straddle.map((x) => `${x.no}（${x.title}，${fmt.cny(x.amount_cny)}）`).join("、")} 的结算期跨过这一天，里面可能有终止日之后的用量：${p.straddle.some((x) => x.paid) ? "已收过款的请先核对" : "请先作废，终止后按新的止日重出"}。`) : null,
        later.length ? h("p", { class: "tone-text-warn" }, `已录的后续合同（${later.map((x) => `${x.no}，${x.start} 起`).join("；")}）不会跟着终止：不再续的，请另外作废。`) : null,
      ),
      fields: [
        { name: "refund_cny", label: "应退（元）", type: "number", min: 0, max: p.received_cny, step: "0.01", required: true, value: p.refund_cny, hint: "按实际天数算好的；合同另有约定的改成约定的数，不退填 0" },
        ...open.map((r, i) => ({ name: `pay_${i}`, label: `${r.title}：改为应收（元）`, type: "number", min: r.received_cny, max: r.amount_cny, step: "0.01", required: true, value: Math.max(r.earned_cny, r.received_cny), hint: "按实际天数算好的；双方另外谈妥的改成谈妥的数" })),
        { name: "reason", label: "原因（客户看不到）", type: "text", maxlength: 200, required: true },
        { name: "stop_service", label: "到那天停止服务", type: "checkbox", value: canStop, disabled: !canStop, hint: canStop ? (on < today() ? "终止日已过：全部席位马上不能再用 AI" : "全部席位次日起不能再用 AI") : "要有“终止订阅”的权限" },
      ],
      consequences: ["客户的管理员和合伙人会收到通知；", "最后一个结算期的用量在终止日之后出单；", "客户电脑上的案卷与成果不受影响；", "还没退款、没开红字发票、没再出单之前可以撤回。"],
      confirmLabel: "登记终止",
      run: (v) => api.post(`${T}/contract/end`, { id: c.id, on, refund_cny: v.refund_cny, payable: open.map((r, i) => ({ statement_id: r.statement_id, amount_cny: v[`pay_${i}`] })), reason: v.reason, stop_service: !!v.stop_service }),
    }, "已登记终止", refresh);
  };
  const undo = (x) => act({ title: `撤回合同 ${x.no} 的终止`, lead: h("p", {}, `止日改回 ${x.ended.original_end}${x.ended.service_until_was ? "，服务也恢复到原来的日期" : ""}。`), consequences: ["客户会收到通知。"], confirmLabel: "撤回", run: () => api.post(`${T}/contract/end-undo`, { id: x.id }) }, "已撤回", refresh);
  const refund = (x) => {
    const key = entryKey();
    return act({
      title: "登记已退款",
      lead: h("p", {}, `合同 ${x.no}，还有 ${fmt.cny(x.refund_left_cny)} 没退。`),
      fields: [{ name: "amount_cny", label: "实退（元）", type: "number", min: 0, max: x.refund_left_cny, step: "0.01", value: x.refund_left_cny, required: true }, { name: "on", label: "退款日期", type: "date", value: bjDay(), required: true }],
      consequences: ["这里只是登记，不会退钱；登错了可以撤掉重登。", "客户的管理员和合伙人会收到通知。"],
      confirmLabel: "登记",
      run: (v) => api.post(`${T}/contract/refund`, { id: x.id, request_id: key, ...v }),
    }, "已登记");
  };
  const creditNote = (x) => {
    const key = entryKey();
    return act({
      title: "登记红字发票",
      lead: h("p", {}, `合同 ${x.no}，还有 ${fmt.cny(x.credit_left_cny)} 没有冲红${x.waived_cny > 0 ? `（含开了票、谈妥不收的 ${fmt.cny(x.waived_cny)}）` : ""}。`),
      fields: [{ name: "no", label: "红字发票号码", type: "text", maxlength: 60, required: true }, { name: "amount_cny", label: "金额（元，写正数）", type: "number", min: 0, max: x.credit_left_cny, step: "0.01", value: x.credit_left_cny, required: true }, { name: "on", label: "开票日期", type: "date", value: bjDay(), required: true }],
      consequences: ["这里只是登记，不会开票；登错了可以撤掉重登。"],
      confirmLabel: "登记",
      run: (v) => api.post(`${T}/contract/credit-note`, { id: x.id, request_id: key, ...v }),
    }, "已登记");
  };
  const correct = (x) =>
    act({
      title: "更正登记",
      fields: [
        { name: "entry", label: "撤掉哪一笔", type: "select", options: [...x.ended.refunds.map((e) => [e.id, `退款 ${fmt.cny(e.amount_cny)}（${e.on}）`]), ...(x.ended.credit_notes ?? []).map((e) => [e.id, `红字发票 ${e.no}，${fmt.cny(e.amount_cny)}（${e.on}）`])] },
        { name: "reason", label: "原因", type: "text", maxlength: 200, required: true },
      ],
      consequences: ["撤掉后按正确的重新登记；原来那笔和原因都留底。", "撤掉退款的，客户会收到更正通知。"],
      confirmLabel: "撤掉",
      run: (v) => api.post(`${T}/contract/entry-undo`, { id: x.id, ...v }),
    }, "已撤掉");
  const cancel = (x) =>
    act({
      title: `作废合同 ${x.no}`,
      danger: true,
      lead: h("p", {}, `${x.start} 至 ${x.end}，${x.seats} 席，还没有出过结算单。`),
      fields: [{ name: "reason", label: "原因", type: "text", maxlength: 200, required: true }],
      consequences: [x.start > today() ? "到了起日也不会生效、不出结算单；" : "现在起不再按这份合同算额度与结算；", "留底，不能恢复；要用的重新录入。"],
      confirmLabel: "作废",
      run: (v) => api.post(`${T}/contract/cancel`, { id: x.id, reason: v.reason }),
    }, "已作废", refresh);
  const endedBar = (x) =>
    h("div", { class: `banner ${x.refund_left_cny > 0 ? "warn" : "info"} soft` }, icon(x.refund_left_cny > 0 ? "alert" : "info"),
      h("span", { class: "spacer" }, `合同 ${x.no} ${x.ended.on >= today() ? "将于" : "已于"} ${x.ended.on} 提前终止（原到 ${x.ended.original_end}）：${x.ended.reason}。${x.ended.refund_due_cny > 0 ? `应退 ${fmt.cny(x.ended.refund_due_cny)}，${x.refund_left_cny > 0 ? `还有 ${fmt.cny(x.refund_left_cny)} 没退` : "已退完"}。` : "没有应退的。"}${x.ended.refund_due_cny + (x.waived_cny ?? 0) > 0 && x.invoiced ? (x.credit_left_cny > 0 ? `红字发票还差 ${fmt.cny(x.credit_left_cny)}。` : "红字发票已开齐。") : ""}`),
      x.refund_left_cny > 0 ? btn("登记退款…", () => refund(x), gated({ size: "sm" })) : null,
      x.invoiced && x.credit_left_cny > 0 ? btn("登记红字发票…", () => creditNote(x), gated({ size: "sm" })) : null,
      x.ended.refunds.length || x.ended.credit_notes?.length ? btn("更正…", () => correct(x), gated({ size: "sm" })) : null,
      !x.ended.refunds.length && !x.ended.credit_notes?.length ? btn("撤回…", () => undo(x), gated({ size: "sm" })) : null);
  const issue = (x) =>
    act({
      title: `出结算单：${x.title}`,
      lead: h("div", { class: "stack-sm" }, linesTable(x.lines, x.amount_cny), x.months?.some((m) => m.estimated) ? h("p", { class: "tone-text-warn" }, "有月份没有留下当期记录，是按现在的席位与套餐算的：请先人工核对。") : null),
      consequences: ["出单后客户的管理员和合伙人会收到通知，能下载明细；", "金额有误时可以作废后重出。"],
      confirmLabel: "出单",
      run: () => api.post(`${T}/statements`, { ref: x.ref }),
    }, "已出单");
  const decide = (r, what) =>
    act({
      title: what === "approve" ? "返还这笔用量" : "不返还",
      danger: what === "reject",
      lead: h("p", {}, `${r.name}，${fmt.pct(r.share)}的每席额度，${r.requests} 次调用。${r.why === "no_failure_seen" ? "账本里最后一次调用是成功的，或同一事项随后又做下去了。" : "本期自动返还已到上限。"}`),
      fields: [{ name: "note", label: what === "approve" ? "说明" : "原因", type: "text", maxlength: 200, required: what === "reject" }],
      consequences: ["结果会通知本人。"],
      confirmLabel: what === "approve" ? "返还" : "不返还",
      run: (v) => api.post(`${T}/refunds/${api.seg(r.id)}/${what}`, { note: v.note || null }),
    }, "已处理");
  const up = d.upstream;
  const pending = (d.refunds ?? []).filter((r) => r.status === "pending");
  clear(
    box,
    panel(
      "合同",
      h(
        "div",
        { class: "stack-sm" },
        !c ? h("p", { class: "muted" }, (d.contracts ?? []).length ? "现在没有生效的合同。" : "还没有录入合同：按套餐出月度账单。") : null,
        ...(d.contracts ?? []).filter((x) => x.ended).map(endedBar),
        c && d.seats?.opened !== c.seats ? h("div", { class: "banner warn soft" }, icon("alert"), h("span", {}, `合同是 ${c.seats} 席，现在开通的是 ${d.seats.opened} 席：请核对。`)) : null,
        up?.needs_adjust
          ? h("div", { class: "banner warn soft" }, icon("alert"), h("span", { class: "spacer" }, `上游价格较合同基准${up.change_pct > 0 ? "上涨" : "下降"} ${Math.abs(up.change_pct)}%，超过约定的 ${up.threshold_pct}%。`), btn("登记调整…", () => act({ title: "从下个计费周期起调整每席额度", fields: [{ name: "note", label: "说明", type: "text", maxlength: 200 }], consequences: ["下月 1 日起，每席含的额度按现在的价格计算；本期不变，席位价格不变；", "客户的管理员和合伙人会收到通知。"], confirmLabel: "登记", run: (v) => api.post(`${T}/contract/upstream`, { note: v.note || null }) }, "已登记"), gated({ size: "sm" })))
          : null,
        d.suggest_seats ? h("div", { class: "banner info soft" }, icon("info"), h("span", {}, `${d.suggest_seats.months.join("、")} 连续两个月超出额度 30% 以上：可以建议客户加 ${d.suggest_seats.seats} 席。`)) : null,
        c
          ? facts([
              ["编号", c.no],
              ["期限", `${c.start} 至 ${c.end}`],
              ["席位", `${fmt.int(c.seats)} 席，每席每年 ${fmt.cny(c.seat_price_year_cny)}${c.next_year_seat_price_cny !== null ? `；第二年起 ${fmt.cny(c.next_year_seat_price_cny)}` : ""}`],
              ["结算", `${SETTLE[c.settle]}；额度用完后${OVER[c.overage]}${c.overage_per_10pct_cny !== null ? `，每份 ${fmt.cny(c.overage_per_10pct_cny)}` : ""}`],
              ["每人上限", `每席额度的 ${c.member_multiple} 倍（没有单独设置的成员）`],
              ["上游价格", up?.scheduled ? `已登记调整，${fmt.date(up.scheduled.from)} 起生效` : up?.change_pct === null || up?.change_pct === undefined ? "价目不全，算不出变动" : `较基准 ${up.change_pct > 0 ? "+" : ""}${up.change_pct}%（超过 ${up.threshold_pct}% 才调整）`],
              c.note ? ["备注", c.note] : null,
            ])
          : null,
        d.progress ? h("p", { class: "muted small" }, progressText(d.progress, c)) : null,
        ...(d.contracts ?? []).filter((x) => x.start > today()).map((x) => h("div", { class: "banner info soft" }, icon("info"), h("span", { class: "spacer" }, `合同 ${x.no} 从 ${x.start} 起生效，到 ${x.end}，${x.seats} 席。`), btn("修改…", () => edit("update", x), gated({ size: "sm" })), x.can_cancel ? btn("作废…", () => cancel(x), gated({ size: "sm" })) : null)),
        (d.contracts ?? []).length + (d.cancelled ?? []).length > 1 ? fold("全部合同", `${d.contracts.length} 份${d.cancelled?.length ? `，另作废 ${d.cancelled.length} 份` : ""}`, h("ul", { class: "plain-list" }, d.contracts.map((x) => h("li", {}, `${x.no} · ${x.start} 至 ${x.end} · ${x.seats} 席`)), (d.cancelled ?? []).map((x) => h("li", { class: "muted" }, `${x.no} · ${x.start} 至 ${x.end} · 已作废：${x.reason}`)))) : null,
      ),
      { sub: c ? undefined : "席位、额度与结算按合同走", actions: h("span", { class: "btn-row" }, c && !c.ended ? btn("修改…", () => edit("update"), gated({ size: "sm" })) : null, c && !c.ended && c.end > today() ? btn("提前终止…", end, gated({ size: "sm" })) : null, c?.can_cancel ? btn("作废…", () => cancel(c), gated({ size: "sm" })) : null, (d.contracts ?? []).length ? btn("续签…", () => edit("renew"), gated({ size: "sm" })) : btn("录入合同…", () => edit("new"), gated({ size: "sm", icon: icon("plus") }))) },
    ),
    (d.due ?? []).length ? panel("待出的结算单", dataTable({ rows: d.due, empty: "", columns: [{ key: "title", label: "项目" }, { key: "from", label: "期间", render: (x) => `${x.from} 至 ${x.to}` }, { key: "amount_cny", label: "金额", num: true, render: (x) => fmt.cny(x.amount_cny) }, { key: "_act", label: "", sortable: false, class: "act", render: (x) => btn("出单…", () => issue(x), gated({ size: "sm", kind: "primary" })) }] }), { flush: true }) : null,
    (d.statements ?? []).length ? panel("结算单", statementsTable(d.statements, reload), { flush: true }) : null,
    pending.length || (d.refunds ?? []).length ? panel("失败返还", refundsTable(d.refunds, decide), { flush: true, sub: pending.length ? `${pending.length} 笔待核对` : "系统原因失败的任务，用掉的额度自动返还" }) : null,
  );
}
/** 北京时间的今天 */
const today = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
const nextDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
export const progressText = (p, c) => {
  const used = (p.used ?? []).map((m) => `${m.month} 用了 ${m.used_ratio === null ? "—" : fmt.pct(m.used_ratio)}`).join("，");
  return `本结算期到 ${p.ends}：${used || "还没有用量"}。${p.net_packs > 0 ? `到现在超出 ${p.net_packs} 份，约 ${fmt.cny(p.amount_cny)}${c?.settle === "quarter" ? "；同一季度里没用满的月份可以抵" : ""}。` : "没有超出。"}`;
};
export const linesTable = (lines, total) => dataTable({ rows: lines ?? [], empty: "没有超出，金额为 0", columns: [{ key: "what", label: "项目", sortable: false }, { key: "qty", label: "数量", num: true, sortable: false, render: (l) => fmt.num(l.qty) }, { key: "price_cny", label: "单价", num: true, sortable: false, render: (l) => fmt.cny(l.price_cny) }, { key: "amount_cny", label: "金额", num: true, sortable: false, render: (l) => fmt.cny(l.amount_cny) }], footer: (lines ?? []).length ? { what: "合计", amount_cny: fmt.cny(total) } : null });

export function refundsTable(rows, decide) {
  return dataTable({
    rows: rows ?? [],
    state: { sort: "received_at", asc: false },
    empty: "没有返还记录",
    columns: [
      { key: "received_at", label: "时间", render: (r) => h("span", { title: fmt.full(r.received_at) }, fmt.ago(r.received_at)) },
      { key: "name", label: "成员" },
      { key: "reason", label: "原因", render: (r) => REFUND_REASON[r.reason] ?? "其他" },
      { key: "share", label: "占每席额度", num: true, render: (r) => (r.share > 0 && r.share < 0.001 ? "<0.1%" : fmt.pct(r.share)) },
      { key: "status", label: "状态", render: (r) => h("div", { class: "cell-2" }, stateCell(...(REFUND[r.status] ?? [r.status, "neutral"])), r.note ? h("small", {}, r.note) : null) },
      decide ? { key: "_act", label: "", sortable: false, class: "act", render: (r) => (r.status === "pending" ? h("span", { class: "btn-row nowrap" }, btn("返还…", () => decide(r, "approve"), gated({ size: "sm" })), btn("不返还…", () => decide(r, "reject"), gated({ size: "sm" }))) : null) } : null,
    ].filter(Boolean),
  });
}

/** 结算单表：开票、收款、作废、下载明细。withTenant = 跨客户（多一列客户） */
function statementsTable(rows, reload, withTenant) {
  const path = (s) => `${api.T(s.tid)}/statements/${api.seg(s.id)}`;
  const act = async (s, what) => {
    const key = entryKey();
    const r = await confirmAction({
      title: { invoice: "登记已开票", payment: "登记已收款", void: "作废结算单", undo: "更正登记" }[what],
      danger: what === "void",
      lead: h("p", {}, `${s.no}，${s.title}，${fmt.cny(s.payable_cny)}${s.received_cny > 0 ? `，已收 ${fmt.cny(s.received_cny)}` : ""}`),
      fields:
        what === "invoice"
          ? [{ name: "no", label: "发票号码", type: "text", maxlength: 60, required: true }, { name: "on", label: "开票日期", type: "date", value: bjDay(), required: true }]
          : what === "payment"
            ? [{ name: "amount_cny", label: "实收（元）", type: "number", min: 0, max: s.owed_cny, step: "0.01", value: s.owed_cny, required: true, hint: "分次到账的逐笔登记" }, { name: "on", label: "到账日期", type: "date", value: bjDay(), required: true }]
            : [what === "undo" ? { name: "entry", label: "撤掉哪一笔", type: "select", options: [...(s.received ?? []).map((e) => [e.id, `收款 ${fmt.cny(e.amount_cny)}（${e.on} 到账）`]), ...(s.invoice ? [["invoice", `发票 ${s.invoice.no}（${s.invoice.on}）`]] : [])] } : null, { name: "reason", label: "原因", type: "text", maxlength: 200, required: true }].filter(Boolean),
      consequences: { void: ["客户不再看到这份结算单；可以重新出一份。"], undo: ["撤掉后按正确的重新登记；原来那笔和原因都留底。"] }[what] ?? ["这里只是登记，不会开票或扣款；登错了可以撤掉重登。"],
      confirmLabel: { invoice: "登记", payment: "登记", void: "作废", undo: "撤掉" }[what],
      run: (v) => api.post(`${path(s)}/${what}`, what === "payment" ? { ...v, request_id: key } : v),
    });
    if (r) (toast(what === "undo" ? "已撤掉" : "已登记"), reload());
  };
  const save = async (ev, s) => {
    const b = ev.currentTarget;
    b.disabled = true;
    try {
      await api.downloadFile(`${path(s)}/export`, { format: "xlsx" }, `结算单-${s.no}.xlsx`);
    } catch (e) {
      toast(e.message, "error");
    } finally {
      b.disabled = false;
    }
  };
  return dataTable({
    rows,
    state: { sort: "issued_at", asc: false },
    empty: "还没有结算单",
    foldActions: true,
    columns: [
      { key: "no", label: "编号", render: (s) => h("div", { class: "cell-2" }, h("b", {}, s.no), h("small", { title: s.title }, withTenant ? s.title.replace(`${s.contract_no} `, "") : s.title)) },
      withTenant ? { key: "tenant_name", label: "客户", render: (s) => h("button", { type: "button", class: "link", onclick: () => go(`tenants/${encodeURIComponent(s.tid)}?tab=bill`) }, s.tenant_name) } : null,
      { key: "issued_at", label: "出单", render: (s) => fmt.date(s.issued_at) },
      { key: "amount_cny", label: "金额", num: true, render: (s) => (s.payable_cny === s.amount_cny ? fmt.cny(s.amount_cny) : h("div", { class: "cell-2" }, fmt.cny(s.payable_cny), h("small", {}, `原 ${fmt.cny(s.amount_cny)}，提前终止`))) },
      { key: "status", label: "状态", render: (s) => h("div", { class: "cell-2" }, stateCell(...(STATEMENT[s.status] ?? [s.status, "neutral"])), s.void ? h("small", {}, s.void.reason) : s.payment ? h("small", {}, `${s.payment.on} 到账${s.invoice ? "" : "，还没登记发票"}`) : s.received_cny > 0 ? h("small", {}, `已收 ${fmt.cny(s.received_cny)}，差 ${fmt.cny(s.owed_cny)}`) : s.invoice ? h("small", {}, `发票 ${s.invoice.no}`) : null) },
      {
        key: "_act",
        label: "",
        sortable: false,
        class: "act",
        render: (s) =>
          h(
            "span",
            { class: "btn-row nowrap" },
            ((!s.invoice && s.status !== "void" && s.status !== "none_due") || s.invoice_stale) ? btn(s.invoice ? "重开票…" : "开票…", () => act(s, "invoice"), gated({ size: "sm" })) : null,
            s.owed_cny > 0 ? btn("收款…", () => act(s, "payment"), gated({ size: "sm" })) : null,
            s.status !== "void" && !s.received_cny ? btn("作废…", () => act(s, "void"), gated({ size: "sm" })) : null,
            s.status !== "void" && (s.invoice || s.received?.length) ? btn("更正…", () => act(s, "undo"), gated({ size: "sm" })) : null,
            btn("明细", (ev) => save(ev, s), { size: "sm", icon: icon("download") }),
          ),
      },
    ].filter(Boolean),
  });
}

/** 计费页：全部客户的合同、待办与结算单 */
export function allContracts() {
  const box = h("div", { class: "stack" });
  let status = "";
  const reload = () =>
    load(
      box,
      () => Promise.all([api.get("/v1/ops/contracts"), api.get("/v1/ops/statements", status ? { status } : {})]),
      ([c, s]) => {
        const todo = (c.rows ?? []).filter((x) => x.due.length || x.upstream_pct !== null || x.pending_refunds || x.refund_left_cny > 0 || x.seats_after_contract || (x.contract && x.contract.seats !== x.seats_opened));
        clear(
          box,
          panel(
            "合同",
            dataTable({
              rows: c.rows ?? [],
              state: { sort: "todo", asc: false },
              empty: "还没有录入合同：在客户详情的“订阅与账单”里录入",
              onRow: (x) => go(`tenants/${encodeURIComponent(x.tid)}?tab=bill`),
              columns: [
                { key: "name", label: "客户", render: (x) => h("b", {}, x.name) },
                { key: "contract", label: "合同", value: (x) => x.contract?.end ?? "", render: (x) => (x.contract ? h("div", { class: "cell-2" }, x.contract.no, h("small", {}, `至 ${x.contract.end}`)) : h("span", { class: "muted" }, "已到期")) },
                { key: "seats", label: "席位", num: true, value: (x) => x.contract?.seats ?? 0, render: (x) => (x.contract ? fmt.int(x.contract.seats) : "—") },
                { key: "open_cny", label: "未收款", num: true, render: (x) => (x.open ? `${fmt.cny(x.open_cny)}（${x.open} 份）` : "—") },
                { key: "todo", label: "要处理", value: (x) => x.due.length + x.pending_refunds + (x.upstream_pct !== null ? 1 : 0) + (x.refund_left_cny > 0 ? 1 : 0) + (x.seats_after_contract ? 1 : 0), render: (x) => [x.refund_left_cny > 0 ? `还有 ${fmt.cny(x.refund_left_cny)} 没退` : null, x.seats_after_contract ? `合同已到期，${x.seats_after_contract} 席还能用` : null, x.due.length ? `${x.due.length} 份待出单` : null, x.upstream_pct !== null ? "上游价格要调整" : null, x.pending_refunds ? `${x.pending_refunds} 笔返还待核对` : null, x.contract && x.contract.seats !== x.seats_opened ? "席位与合同不一致" : null, x.suggest_seats ? `可建议加 ${x.suggest_seats} 席` : null].filter(Boolean).join("，") || h("span", { class: "muted" }, "无") },
              ],
            }),
            { flush: true, sub: todo.length ? `${todo.length} 家要处理` : undefined },
          ),
          panel("结算单", statementsTable(s.rows ?? [], reload, true), {
            flush: true,
            actions: h("span", { class: "btn-row" }, selectEl([["", "全部"], ...Object.entries(STATEMENT).map(([k, [l]]) => [k, l])], status, (v) => ((status = v), reload()), { "aria-label": "状态" }), btn("导出 CSV", async (ev) => {
              const b = ev.currentTarget;
              b.disabled = true;
              try {
                await api.downloadCsv("/v1/ops/statements.csv", status ? { status } : {}, `结算单-${bjDay()}.csv`);
              } catch (e) {
                toast(e.message, "error");
              } finally {
                b.disabled = false;
              }
            }, { size: "sm", icon: icon("download") })),
          }),
          note("没有支付通道：这里出结算单，开票与收款在线下办，办完回来登记。"),
        );
      },
      "正在读取合同…",
    );
  reload();
  return box;
}

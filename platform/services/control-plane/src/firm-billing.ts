/**
 * 合同、结算单与返还的控制面一侧（V55 04 §11.4，D5）：把合同规则（contracts.ts）接到额度、用量账本与通知上。
 * 不碰 HTTP、会话与审计（server.ts 负责谁能调、记什么）。给律所看的视图不带成本、倍数与内部金额口径。
 */
import { randomBytes } from "node:crypto";
import { isRefundRequest, type RefundRequest } from "@zr-legal/firm-trust";
import { PlanError, type PlanSpec } from "./billing.ts";
import { addCreditNote, addRefund, cancelContract, creditLeft, waivedInvoices, invoiceStale, type Undone, undoEndEntry, undoStatementEntry, addYears, baseAt, type BillingState, contractOfMonth, contractOn, type ContractRecord, type DueItem, dueItems, emptyBilling, endContract, type EndPreview, isDay, issueStatement, lastDayOfMonth, MIN_CONTRACT_SEATS, monthsBetween, type MonthUse, overageOf, owedOf, payableOf, previewEnd, receivedOf, REFUND_AUTO_PCT, REFUND_WINDOW_DAYS, refundedIn, refundLeft, type RefundRecord, refundUnits, settleGroups, type Statement, statementAct, statementStatus, suggestSeats, undoEnd, upstreamChange, validateTerms } from "./contracts.ts";
import { ratio, seatUnits, type QuotaCtx, type QuotaState } from "./quota.ts";
import { dayOf, usedIn, type UsageBook, type UsageRow } from "./usage-ledger.ts";
import type { TenantRecord } from "./server.ts";

export interface FirmBillingDeps {
  now(): number;
  book: UsageBook;
  qOf(t: TenantRecord): { q: QuotaState; ctx: QuotaCtx };
  planFor(t: TenantRecord): PlanSpec;
  /** 当前默认模型与它的价格指数；给了型号就查那个型号的。 */
  price(model?: string | null): { model: string | null; index: number | null; version: number };
  nameOf(t: TenantRecord, uid: string | null): string;
  /** 发站内通知。admins = 管理员与合伙人。 */
  notify(t: TenantRecord, to: "admins" | readonly string[], n: { kind: "quota" | "billing"; level: "info" | "warn"; title: string; text: string }): void;
  bump(): void;
}
const DAY = 24 * 3600_000;
const fail = (status: number, code: string, message: string): never => {
  throw new PlanError(status, code, message);
};
const nextMonthStart = (t: number): string => {
  const d = dayOf(t);
  const y = Number(d.slice(0, 4));
  const m = Number(d.slice(5, 7));
  return new Date(Date.parse(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01T00:00:00+08:00`)).toISOString();
};
/** 系统原因的失败：上游错误、超时；被律师取消、被拒绝（额度、内容规则）的不算。 */
const systemFailed = (r: UsageRow): boolean => (r.outcome === "upstream_error" || r.outcome === "timeout") && (r.status === null || r.status >= 500 || r.status === 429 || r.status === 408 || r.status === 200);

export function createFirmBilling(d: FirmBillingDeps) {
  const iso = (t = d.now()) => new Date(t).toISOString();
  const today = () => dayOf(d.now());
  const st = (t: TenantRecord): BillingState => (t.billing = Object.assign(emptyBilling(), t.billing ?? {}));
  const view0 = (t: TenantRecord): BillingState => t.billing ?? emptyBilling();

  /** 某个自然月的用量与额度：已用从账本算（扣返还），额度取当期结束时记下的；没有记录的按现在的席位与套餐补（标 estimated）。 */
  const monthUse = (t: TenantRecord, month: string): MonthUse => {
    const { q, ctx } = d.qOf(t);
    const unit = ctx.plan.quota_unit;
    const h = q.history.find((x) => x.period === month);
    const cur = q.period_key === month;
    const used = Math.max(0, usedIn(unit, d.book.tenant(t.tid, `${month}-01`, lastDayOfMonth(month))) - refundedIn(t.billing, unit, month));
    if (h?.units && h.unit === unit) return { month, used, total: h.units.total, seat_units: h.units.seat, boost_pct: h.boost_pct ?? 0, seats: h.seats ?? t.seats };
    // 合同此刻可能已到期、也可能在月中就结束了：额度口径仍按那个月生效的合同算（contractAt 会退到它的最后一天）
    const at = Math.min(d.now(), Date.parse(`${lastDayOfMonth(month)}T23:59:59+08:00`));
    const c2: QuotaCtx = { ...ctx, contract: ctx.contractAt?.(at) ?? ctx.contract ?? null };
    // 合同当月到期的，期末那一刻没有合同口径的额度记录，但加量是真加过的：照记录算
    const boost = cur ? q.boosts.reduce((s, x) => s + x.pct, 0) : (h?.boost_pct ?? 0);
    const base = c2.allowance_override !== null ? c2.allowance_override : c2.seats * seatUnits(c2);
    return { month, used, total: base + Math.ceil((base * boost) / 100), seat_units: seatUnits(c2), boost_pct: boost, seats: h?.seats ?? t.seats, ...(cur ? {} : { estimated: true as const }) };
  };
  const due = (t: TenantRecord): DueItem[] => (t.billing?.contracts.length ? dueItems(t.billing, today(), (m) => monthUse(t, m)) : []);

  const upstreamView = (t: TenantRecord, c: ContractRecord) => {
    const base = baseAt(c, d.now());
    const now0 = d.price(base?.model ?? null);
    const ch = upstreamChange(c, now0.index, d.now());
    return { base: base ? { model: base.model, price_version: base.price_version, from: base.from } : null, price_version: now0.version, change_pct: ch.pct, threshold_pct: c.upstream_threshold_pct, needs_adjust: ch.over, scheduled: ch.scheduled ? { from: ch.scheduled.from, note: ch.scheduled.note } : null, history: c.bases.slice(1).map((b) => ({ from: b.from, at: b.at, note: b.note })) };
  };
  const money = (s: Statement) => ({ status: statementStatus(s), payable_cny: payableOf(s), received_cny: receivedOf(s), owed_cny: owedOf(s), invoice_stale: invoiceStale(s) });
  const byId = (t: TenantRecord, id: unknown): ContractRecord => (st(t).contracts.find((x) => x.id === id) ?? fail(404, "contract_unknown", "没有这份合同")) as ContractRecord;
  const statementOut = (t: TenantRecord, s: Statement) => ({ ...s, ...money(s), key: undefined, tid: t.tid, tenant_name: t.name ?? t.tid.slice(4) });
  /** 现在这一结算周期走到哪了。 */
  const progress = (t: TenantRecord, c: ContractRecord) => {
    const month = today().slice(0, 7);
    const g = settleGroups(c, (m) => contractOfMonth(t.billing, m)?.id === c.id).find((x) => x.includes(month));
    if (!g) return null;
    const uses = g.filter((m) => m <= month).map((m) => monthUse(t, m));
    const o = overageOf(c, uses);
    return { months: g, ends: lastDayOfMonth(g.at(-1)!), used: o.months, net_packs: o.net_packs, amount_cny: o.amount_cny };
  };
  const suggestion = (t: TenantRecord, c: ContractRecord) => {
    const cur = today().slice(0, 7);
    const ms = monthsBetween(c.start, today()).filter((m) => m < cur && contractOfMonth(t.billing, m)?.id === c.id).slice(-2);
    return suggestSeats(ms.map((m) => monthUse(t, m)));
  };
  const refundOut = (t: TenantRecord, r: RefundRecord) => {
    const { ctx } = d.qOf(t);
    return { id: r.id, uid: r.uid, name: d.nameOf(t, r.uid), by_ops: r.from.startsWith("ops:"), reason: r.reason, at: r.requested_at, received_at: r.received_at, period: r.period_key, share: ratio(refundUnits(r, ctx.plan.quota_unit), Math.max(1, seatUnits(ctx))), requests: r.request_ids.length, status: r.status, why: r.why, decided_at: r.decided_at, note: r.note };
  };
  const requireMonth = (t: TenantRecord): void => {
    if (d.planFor(t).period !== "month") fail(409, "contract_plan_period", "这家律所的套餐按周统计，不能按合同结算：请先换成按月的套餐");
  };

  return {
    state: view0,
    monthUse,
    due,
    /** 有没有生效合同（账单页、客户端据此不显示内部金额）。 */
    active: (t: TenantRecord): ContractRecord | null => contractOn(t.billing, today()),

    opsView(t: TenantRecord) {
      const b = view0(t);
      const c = contractOn(b, today());
      return {
        contract: c,
        upstream: c ? upstreamView(t, c) : null,
        progress: c ? progress(t, c) : null,
        suggest_seats: c ? suggestion(t, c) : null,
        seats: { contract: c?.seats ?? null, opened: t.seats },
        contracts: [...b.contracts].sort((x, y) => (x.start < y.start ? 1 : -1)).map((x) => ({ ...x, can_cancel: !x.ended && x.start.slice(0, 7) >= today().slice(0, 7) && !b.statements.some((s) => s.contract_id === x.id && !s.void), ...(x.ended ? { refund_left_cny: refundLeft(x.ended), credit_left_cny: creditLeft(x.ended, waivedInvoices(b, x)), waived_cny: waivedInvoices(b, x), invoiced: b.statements.some((s) => s.contract_id === x.id && !s.void && s.invoice) } : {}) })),
        cancelled: (b.cancelled ?? []).map((x) => ({ no: x.no, start: x.start, end: x.end, seats: x.seats, ...x.cancelled })),
        due: due(t).map(({ key, ...x }) => ({ ref: key, ...x })),
        statements: b.statements.map((s) => statementOut(t, s)),
        refunds: b.refunds.slice(0, 200).map((r) => refundOut(t, r)),
        min_seats: MIN_CONTRACT_SEATS,
      };
    },
    /** 律所（管理员、合伙人）看到的：合同条款、本期进度、结算单、返还。不含成本、上游型号与倍率。 */
    firmView(t: TenantRecord) {
      const b = view0(t);
      const c = contractOn(b, today());
      const up = c ? upstreamView(t, c) : null;
      return {
        contract: c ? { no: c.no, start: c.start, end: c.end, seats: c.seats, seat_price_year_cny: c.seat_price_year_cny, next_year_seat_price_cny: c.next_year_seat_price_cny, settle: c.settle, overage: c.overage, overage_per_10pct_cny: c.overage_per_10pct_cny, member_multiple: c.member_multiple, upstream_threshold_pct: c.upstream_threshold_pct } : null,
        // 提前终止的：何时到期、应退与已退。原因是内部记录，不给
        ended: b.contracts.filter((x) => x.ended && (x.ended.on >= today() || refundLeft(x.ended) > 0 || d.now() - Date.parse(x.ended.on) < 120 * DAY)).map((x) => ({ no: x.no, on: x.ended!.on, refund_due_cny: x.ended!.refund_due_cny, refund_left_cny: refundLeft(x.ended!) })),
        next_adjust: up?.scheduled ?? null,
        progress: c ? progress(t, c) : null,
        suggest_seats: c ? suggestion(t, c) : null,
        statements: b.statements.filter((s) => !s.void).map((s) => {
          const { issued_by: _b, invoice, payment, void: _v, key: _k, contract_id: _c, received: _r, adjusted: _a, undone: _u, ...x } = s;
          const { invoice_stale: _s, ...m } = money(s);
          return { ...x, ...m, invoice: invoice ? { no: invoice.no, on: invoice.on } : null, payment: payment ? { on: payment.on, amount_cny: payment.amount_cny } : null };
        }),
        refunds: b.refunds.slice(0, 200).map((r) => refundOut(t, r)),
      };
    },

    /** 录入、修改、续签。mode = new：没有生效或将来的合同时录第一份；update：改现行合同；renew：在现行合同之后接一份。 */
    putContract(t: TenantRecord, raw: Record<string, unknown>, by: string): { contract: ContractRecord; seats_added: number } {
      requireMonth(t);
      const b = st(t);
      const mode = raw.mode;
      const at = iso();
      if (mode === "new" || mode === "renew") {
        const terms = validateTerms(raw.terms);
        const last = [...b.contracts].sort((x, y) => (x.end < y.end ? 1 : -1))[0];
        if (b.contracts.some((c) => c.no === terms.no)) fail(409, "contract_no_taken", "这个合同编号已经用过");
        if (b.contracts.some((c) => terms.start <= c.end && terms.end >= c.start)) fail(409, "contract_overlap", "起止日与已有的合同重叠：续签的起日须在上一份合同到期之后");
        if (mode === "renew" && !last) fail(409, "contract_missing", "还没有合同：请先录入");
        const p = d.price();
        const c: ContractRecord = { id: `ctr_${randomBytes(12).toString("base64url")}`, ...terms, created_at: at, created_by: by, updated_at: at, updated_by: by, bases: [{ from: new Date(Math.min(d.now(), Date.parse(`${terms.start}T00:00:00+08:00`))).toISOString(), model: p.model, index: p.index, price_version: p.version, at, by, note: null }], seat_adds: [] };
        b.contracts.push(c);
        d.bump();
        return { contract: c, seats_added: 0 };
      }
      if (mode !== "update") fail(400, "contract_mode_invalid", "mode 须为 new、update 或 renew");
      const c = (b.contracts.find((x) => x.id === raw.id) ?? fail(404, "contract_unknown", "没有这份合同")) as ContractRecord;
      if (c.end < today()) fail(409, "contract_ended", "合同已到期，不能再改：请录入续签的合同");
      if (c.ended) fail(409, "contract_ended", "这份合同已登记提前终止，不能再改：登记有误的，先撤回终止");
      const prev: Record<string, unknown> = {};
      for (const k of ["no", "signed_on", "start", "end", "seats", "seat_price_year_cny", "next_year_seat_price_cny", "settle", "overage", "overage_per_10pct_cny", "member_multiple", "upstream_threshold_pct", "note"] as const) prev[k] = c[k];
      const v = validateTerms(raw.terms, prev as never);
      const billed = b.statements.some((s) => s.contract_id === c.id && !s.void);
      if (billed && (v.start !== c.start || v.settle !== c.settle || v.seat_price_year_cny !== c.seat_price_year_cny)) fail(409, "contract_billed", "已经按这份合同出过结算单：起日、结算周期、席位单价不能再改。确有错误的，先作废结算单");
      // 年费按整年或到期日折算过：改到期日会让已出的单子对不上
      if (billed && v.end !== c.end) fail(409, "contract_billed", "已经按这份合同出过结算单：止日不能再改。要延长的，到期后录入续签的合同；确有错误的，先作废结算单");
      if (v.next_year_seat_price_cny !== c.next_year_seat_price_cny && b.statements.some((s) => s.contract_id === c.id && !s.void && s.kind !== "overage" && s.from >= addYears(c.start, 1))) fail(409, "contract_billed", "第二年的席位费已经出过结算单：第二年单价不能再改。确有错误的，先作废结算单");
      if (b.contracts.some((x) => x.id !== c.id && v.start <= x.end && v.end >= x.start)) fail(409, "contract_overlap", "起止日与另一份合同重叠");
      if (b.contracts.some((x) => x.id !== c.id && x.no === v.no)) fail(409, "contract_no_taken", "这个合同编号已经用过");
      const added = v.seats - c.seats;
      if (added < 0 && billed) fail(409, "contract_seats_decrease", "合同期内只能加席位：减少席位请在续签时改");
      // 已出过席位费的，加出来的席位另出补差；没出过的直接按新席位数出
      if (added !== 0 && !billed) c.seat_adds = [];
      if (added > 0 && billed && c.start <= today()) c.seat_adds.push({ id: randomBytes(6).toString("hex"), on: today(), from: c.seats, to: v.seats, by });
      Object.assign(c, v, { updated_at: at, updated_by: by });
      d.bump();
      return { contract: c, seats_added: Math.max(0, added) };
    },

    previewEnd: (t: TenantRecord, id: unknown, on: unknown): EndPreview => {
      const c = byId(t, id);
      if (!isDay(on) || on < c.start) fail(400, "date_invalid", "请填终止日");
      return previewEnd(st(t), c, on as string);
    },
    endContract(t: TenantRecord, raw: Record<string, unknown>, by: string): ContractRecord {
      const target = byId(t, raw.id);
      const c = endContract(st(t), target, raw, by, iso(), today());
      const e = c.ended!;
      d.bump();
      d.notify(t, "admins", { kind: "billing", level: "warn", title: `合同 ${c.no} 到 ${e.on} 提前终止`, text: `${e.refund_due_cny > 0 ? `应退 ${e.refund_due_cny} 元，退款后会在“团队账单”里登记。` : "没有应退的费用。"}${raw.stop_service === false ? "" : `${e.on} 之后不能再用 AI；`}电脑上的案卷与成果不受影响，可以照常打开和导出。` });
      return c;
    },
    undoEnd(t: TenantRecord, raw: Record<string, unknown>, by: string): { contract: ContractRecord; was: ReturnType<typeof undoEnd> } {
      const c = byId(t, raw.id);
      const was = undoEnd(st(t), c, by, iso());
      d.bump();
      d.notify(t, "admins", { kind: "billing", level: "info", title: `合同 ${c.no} 的提前终止已撤回`, text: `合同照原来的期限到 ${c.end}。` });
      return { contract: c, was };
    },
    addRefund(t: TenantRecord, raw: Record<string, unknown>, by: string): ContractRecord {
      const c = byId(t, raw.id);
      const had = c.ended?.refunds.length ?? 0;
      addRefund(c, raw, by, iso(), today());
      const left = refundLeft(c.ended!);
      if (c.ended!.refunds.length === had) return c;
      d.notify(t, "admins", { kind: "billing", level: "info", title: `合同 ${c.no} 退款 ${raw.amount_cny} 元`, text: left > 0 ? `还有 ${left} 元没有退。` : "应退的已经退完。" });
      return c;
    },

    addCreditNote(t: TenantRecord, raw: Record<string, unknown>, by: string): ContractRecord {
      const c = byId(t, raw.id);
      addCreditNote(c, raw, by, iso(), today(), waivedInvoices(st(t), byId(t, raw.id)));
      return c;
    },
    /** 撤掉登记错的一笔退款或红字发票。登记退款时通知过律所，撤掉也通知。 */
    undoEndEntry(t: TenantRecord, raw: Record<string, unknown>, by: string): { contract: ContractRecord; undone: Undone } {
      const c = byId(t, raw.id);
      const undone = undoEndEntry(c, raw, by, iso());
      if (undone.what === "refund") d.notify(t, "admins", { kind: "billing", level: "info", title: `合同 ${c.no} 的一笔退款登记有误，已更正`, text: `撤掉的是 ${undone.entry.on} 登记的 ${undone.entry.amount_cny} 元，还有 ${refundLeft(c.ended!)} 元没有退。` });
      return { contract: c, undone };
    },
    /** 作废录错的、或不再续的合同（没出过单）。 */
    cancelContract(t: TenantRecord, raw: Record<string, unknown>, by: string): ContractRecord {
      const target = byId(t, raw.id);
      const c = cancelContract(st(t), target, raw, by, iso(), today());
      d.bump();
      return c;
    },

    /** 登记上游调价：下一个计费周期（下月 1 日）起换成现在的价格作基准，并通知律所。 */
    adjustUpstream(t: TenantRecord, raw: Record<string, unknown>, by: string): ContractRecord {
      const c = (contractOn(t.billing, today()) ?? fail(409, "contract_missing", "这家律所没有生效的合同")) as ContractRecord;
      const base = baseAt(c, d.now());
      const ch = upstreamChange(c, d.price(base?.model ?? null).index, d.now());
      if (ch.scheduled) fail(409, "upstream_scheduled", "已经登记过一次调整，还没到生效日");
      if (ch.pct === null) fail(409, "upstream_unknown", "现在的价目算不出变动比例：请先在“价目”里补全单价");
      if (!ch.over) fail(409, "upstream_below_threshold", `变动 ${ch.pct}%，没有超过合同约定的 ${c.upstream_threshold_pct}%，不能调整每席额度`);
      const note = raw.note;
      if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 200)) fail(400, "text_invalid", "说明至多 200 个字");
      const p = d.price(null);
      const from = nextMonthStart(d.now());
      if (dayOf(Date.parse(from)) > c.end) fail(409, "upstream_after_end", "合同在下一个计费周期之前就到期了：请在续签时按新价格约定");
      c.bases.push({ from, model: p.model, index: p.index, price_version: p.version, at: iso(), by, note: (note as string | undefined) ?? null });
      d.notify(t, "admins", { kind: "billing", level: "warn", title: `${dayOf(Date.parse(from))} 起，每席含的额度按合同调整`, text: `上游模型价格${ch.pct! > 0 ? "上涨" : "下降"}超过 ${c.upstream_threshold_pct}%。按合同约定，从下一个计费周期起调整；本期不变。席位价格不变。` });
      return c;
    },

    issue(t: TenantRecord, ref: unknown, by: string): Statement {
      const item = (due(t).find((x) => x.key === ref) ?? fail(409, "statement_not_due", "这份结算单已经出过，或还不到出单的时候：请刷新")) as DueItem;
      if (item.lines.some((l) => l.price_cny === null)) fail(409, "contract_boost_price_missing", "这一期加过量，但合同没有写加量单价：请先在合同里补上，再出单");
      const s = issueStatement(st(t), item, by, iso());
      d.notify(t, "admins", { kind: "billing", level: "info", title: `有一份新的结算单：${s.title}`, text: s.amount_cny === 0 ? "本周期没有超出，金额为 0，不用付款。明细见“团队账单”。" : `金额 ${s.amount_cny} 元，明细见“团队账单”。` });
      return s;
    },
    act: (t: TenantRecord, id: string, what: "invoice" | "payment" | "void", raw: Record<string, unknown>, by: string): Statement => statementAct(st(t), id, what, raw, by, iso(), today()),
    undoEntry: (t: TenantRecord, id: string, raw: Record<string, unknown>, by: string) => undoStatementEntry(st(t), id, raw, by, iso()),
    statementOut,

    /** 律所电脑报来：一个任务因系统原因失败，请返还它用掉的额度。云端自己核对账本，不以客户端说的为准。 */
    requestRefund(t: TenantRecord, by: { uid: string; device: string }, raw: unknown): { refund: RefundRecord; duplicate: boolean } {
      if (!isRefundRequest(raw)) fail(400, "refund_invalid", "返还申请不合法");
      const r = raw as RefundRequest;
      const b = st(t);
      const prev = b.refunds.find((x) => x.id === r.refund_id);
      if (prev) {
        if (prev.uid !== by.uid || prev.from !== by.device) fail(409, "refund_conflict", "这个编号已经用过");
        return { refund: prev, duplicate: true };
      }
      if (b.refunds.filter((x) => x.from === by.device && d.now() - Date.parse(x.received_at) < DAY).length >= 50) fail(429, "refunds_full", "这台电脑今天报得太多，请明天再试");
      const want = new Set(r.request_ids);
      const rows = d.book.scan(dayOf(d.now() - REFUND_WINDOW_DAYS * DAY), today(), (x) => x.tid === t.tid && x.uid === by.uid && ((!!x.client_request_id && want.has(x.client_request_id)) || want.has(x.request_id)));
      if (!rows.length) fail(404, "refund_rows_unknown", `账本里没有这些请求（只认本人最近 ${REFUND_WINDOW_DAYS} 天的）：可能还没入账，请稍后再报`);
      const used = new Set(b.refunds.filter((x) => x.status !== "rejected").flatMap((x) => x.request_ids));
      const fresh = rows.filter((x) => !used.has(x.request_id));
      const paid = fresh.filter((x) => x.charge > 0);
      if (!paid.length) fail(409, "refund_nothing", "这些请求没有扣过额度，或已经返还过");
      const { q, ctx } = d.qOf(t);
      const order = [...rows].sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
      // 云端自己记下的证据：最后一次调用是系统原因失败，之后没有成功过
      const last = order.at(-1)!;
      // 电脑只报了一部分的：同一事项、同一用途之后又有成功的调用，说明任务接着做下去了，交人核
      const wentOn = !!last.anon && d.book.scan(last.day, today(), (x) => x.tid === t.tid && x.uid === by.uid && x.anon === last.anon && x.purpose === last.purpose && x.at > last.at && x.at <= new Date(Date.parse(r.at)).toISOString() && x.outcome === "ok").length > 0;
      const seen = systemFailed(last) && !wentOn;
      const tokens = paid.reduce((s, x) => s + (x.usage ? x.usage.input + x.usage.output : 0), 0);
      const value = paid.reduce((s, x) => s + (x.value_micro ?? 0), 0);
      const units = refundUnits({ tokens, value_micro: value }, ctx.plan.quota_unit);
      const before = b.refunds.filter((x) => x.uid === by.uid && x.period_key === q.period_key && x.status === "done" && !x.decided_by).reduce((s, x) => s + refundUnits(x, ctx.plan.quota_unit), 0);
      const within = before + units <= (seatUnits(ctx) * REFUND_AUTO_PCT) / 100;
      const why: RefundRecord["why"] = !seen ? "no_failure_seen" : !within ? "auto_limit" : null;
      const rec: RefundRecord = { id: r.refund_id, uid: by.uid, from: by.device, reason: r.reason, requested_at: new Date(Date.parse(r.at)).toISOString(), received_at: iso(), period_key: q.period_key, tokens, value_micro: value, request_ids: paid.map((x) => x.request_id), status: why ? "pending" : "done", why, decided_at: why ? null : iso(), decided_by: null, note: null };
      b.refunds.unshift(rec);
      if (b.refunds.length > 5000) fail(429, "refunds_full", "返还记录太多：请联系中软客服");
      if (!why) {
        q.last_denied = null;
        d.notify(t, [by.uid], { kind: "quota", level: "info", title: "已返还一个失败任务用掉的额度", text: `因系统原因没做完，已返还 ${pctText(ratio(units, Math.max(1, seatUnits(ctx))))}的每席额度。` });
      }
      return { refund: rec, duplicate: false };
    },
    decideRefund(t: TenantRecord, id: string, what: "approve" | "reject", raw: Record<string, unknown>, by: string): RefundRecord {
      const r = (st(t).refunds.find((x) => x.id === id) ?? fail(404, "refund_unknown", "没有这笔返还申请")) as RefundRecord;
      if (r.status !== "pending") fail(409, "refund_closed", "这笔申请已经处理过");
      const note = raw.note;
      if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 200)) fail(400, "text_invalid", "说明至多 200 个字");
      if (what === "reject" && !(typeof note === "string" && note.trim())) fail(400, "reason_required", "请写不返还的原因");
      const { q, ctx } = d.qOf(t);
      // 记到处理这一刻的计费周期：上一期可能已经出过结算单
      Object.assign(r, { status: what === "approve" ? "done" : "rejected", decided_at: iso(), decided_by: by, note: typeof note === "string" && note.trim() ? note.trim() : null, ...(what === "approve" ? { period_key: q.period_key } : {}) });
      if (what === "approve") q.last_denied = null;
      d.notify(t, [r.uid], { kind: "quota", level: "info", title: what === "approve" ? "已返还失败任务用掉的额度" : "返还申请没有通过", text: what === "approve" ? `返还 ${pctText(ratio(refundUnits(r, ctx.plan.quota_unit), Math.max(1, seatUnits(ctx))))}的每席额度，记入本期。` : `原因：${r.note}。` });
      return r;
    },
    refundsFor: (t: TenantRecord, uid: string) => view0(t).refunds.filter((r) => r.uid === uid).slice(0, 100).map((r) => refundOut(t, r)),
    pendingRefunds: (t: TenantRecord): number => view0(t).refunds.filter((r) => r.status === "pending").length,

    /** 结算单附件：按成员、按匿名事项编号的用量摘要（只有占比与请求数，不含金额口径）。 */
    usageAttachment(t: TenantRecord, s: Statement): { months: string[]; members: { name: string; requests: number; share: number }[]; matters: { anon: string; requests: number; share: number }[]; refunds: ReturnType<typeof refundOut>[] } {
      const unit = d.planFor(t).quota_unit;
      const ms = s.months.map((m) => m.month);
      const from = ms.length ? `${ms[0]}-01` : s.from;
      const to = ms.length ? lastDayOfMonth(ms.at(-1)!) : s.to;
      const by = new Map<string, { n: number; u: number }>();
      const mt = new Map<string, { n: number; u: number }>();
      let all = 0;
      if (ms.length)
        for (const r of d.book.scan(from, to, (x) => x.tid === t.tid && x.usage !== null)) {
          const u = unit === "tokens" ? r.usage!.input + r.usage!.output : (r.value_micro ?? 0);
          all += u;
          for (const [m, k] of [[by, r.uid ?? ""], [mt, r.anon ?? ""]] as const) {
            const x = m.get(k) ?? { n: 0, u: 0 };
            x.n += 1;
            x.u += u;
            m.set(k, x);
          }
        }
      const out = (m: Map<string, { n: number; u: number }>) => [...m].sort((x, y) => y[1].u - x[1].u);
      return {
        months: ms,
        members: out(by).map(([uid, x]) => ({ name: d.nameOf(t, uid || null), requests: x.n, share: ratio(x.u, all) })),
        matters: out(mt).map(([anon, x]) => ({ anon: anon || "（没有事项编号：问答、通用办公等）", requests: x.n, share: ratio(x.u, all) })),
        refunds: view0(t).refunds.filter((r) => r.status === "done" && ms.includes(r.period_key)).map((r) => refundOut(t, r)),
      };
    },
    /** 上游价格变动超过约定比例、还没登记调整的。 */
    upstreamPending: (t: TenantRecord): number | null => {
      const c = contractOn(t.billing, today());
      if (!c) return null;
      const v = upstreamView(t, c);
      return v.needs_adjust ? v.change_pct : null;
    },
  };
}
/** 占比的人话（<0.1% 不写成 0%）。 */
export const pctText = (r: number): string => (r > 0 && r < 0.001 ? "不到 0.1%" : `${Math.round(r * 1000) / 10}%`);
export type FirmBilling = ReturnType<typeof createFirmBilling>;

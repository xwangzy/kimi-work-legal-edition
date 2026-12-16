/**
 * V55 D5（合同、结算单、失败返还）与第 8 项的额度调拨、看板、操作记录：真实控制面、真实会话与设备签名；价格、客户与成员全部虚构。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { err, world, type Team } from "./v55-world.ts";
import { devStaffOf } from "./staff-fixture.ts";
import { contractDaysIn, seatFeeOfMonth, waivedInvoices, addCreditNote, addRefund, cancelContract, contractAtClose, creditLeft, invoiceStale, undoEndEntry, undoStatementEntry, endContract, owedOf, payableOf, previewEnd, refundLeft, undoEnd, contractYearOf, seatPriceOfYear, dueItems, emptyBilling, issueStatement, overageOf, settleGroups, statementAct, statementStatus, suggestSeats, upstreamChange, upstreamFactor, validateTerms, type ContractRecord, type MonthUse } from "../src/contracts.ts";
import { createFirmBilling } from "../src/firm-billing.ts";
import { ensurePeriod, seatUnits } from "../src/quota.ts";
import { dayOf, type UsageRow } from "../src/usage-ledger.ts";

const memStore = () => ({ data: null as string | null, load() { return this.data; }, save(j: string) { this.data = j; } });
const store = memStore();
let x: Awaited<ReturnType<typeof world>>;
let A: Team;
let B: Team;
const S: Record<string, string> = {};
const TERMS = { no: "HT-演示-001", signed_on: null, seats: 10, seat_price_year_cny: 1200, next_year_seat_price_cny: null, settle: "quarter", overage: "settle", overage_per_10pct_cny: 7, member_multiple: 3, upstream_threshold_pct: 10, note: null };
const day = (n = 0) => dayOf(x.now() + n * 86_400_000);
const T = (t: Team) => `/v1/ops/tenants/${t.tid}`;
const rid = () => randomBytes(8).toString("hex");
let seq = 0;
/** 往用量账本里记一次调用（网关回报之后的样子）。 */
const use = (t: Team, uid: string, tokens: number, o: Partial<UsageRow> = {}): UsageRow => {
  const at = o.at ?? new Date(x.now()).toISOString();
  const r: UsageRow = { v: 1, request_id: `req_${++seq}`, client_request_id: `crq_${seq}`, upstream_request_id: null, at, started_at: null, day: dayOf(Date.parse(at)), tid: t.tid, aid: null, uid, sid: null, dev: null, alias: "legal/k3", provider: "p", upstream_model: "m", stream: false, qa: false, anon: "anon_0123456789abcdef", status: 200, outcome: "ok", usage: { input: tokens, output: 0, cached: 0 }, usage_source: "upstream", unit: "tokens", charge: tokens, value_micro: 0, cost_micro: 0, price_version: 1, latency_ms: 1, attempts: [], finish_reason: "stop", ...o } as UsageRow;
  x.usageBook.append([r]);
  return r;
};
const refund = (ids: string[], o: Record<string, unknown> = {}) => ({ refund_id: `rfd_${randomBytes(16).toString("hex")}`, at: new Date(x.now()).toISOString(), reason: "upstream_failed", request_ids: ids, ...o });

before(async () => {
  x = await world({ stateStore: store as never, devStaff: devStaffOf({ op_9001: ["sysadmin"], op_9004: ["viewer"], op_9005: ["finance"] }) });
  A = await x.team("甲律师事务所", [["p", "林合伙", "partner"], ["l", "陈律师", "lawyer"], ["m", "王律师", "lawyer"]]);
  B = await x.team("乙律师事务所", [["l", "赵律师", "lawyer"]]);
  S.ops = await x.staff("op_9001");
  S.admin = await x.web(A.admin.email);
  S.partner = await x.web(A.m.p!.email);
  S.lawyer = await x.web(A.m.l!.email);
  S.badmin = await x.web(B.admin.email);
  for (const t of [A, B]) assert.equal((await x.as(S.ops!, "POST", `${T(t)}/plan`, { plan: "standard", seats: 10 })).status, 200);
});
after(async () => x.stop());

const C = (o: Partial<ContractRecord> = {}): ContractRecord => ({ ...(validateTerms({ ...TERMS, start: "2026-01-01", end: "2027-12-31" }) as ContractRecord), id: "ctr_1", created_at: "", created_by: "", updated_at: "", updated_by: "", bases: [{ from: "2026-01-01T00:00:00Z", model: "m", index: 1000, price_version: 1, at: "", by: "", note: null }], seat_adds: [], ...o });
const U = (month: string, pct: number, boost = 0): MonthUse => ({ month, used: pct * 1000, total: 100_000 + boost * 1000, seat_units: 10_000, boost_pct: boost, seats: 10 });

test("规则：条款校验；季度内互抵、净超出向上取整；加购另列；合同约定停用的不出超出费", () => {
  for (const bad of [{ seats: 2 }, { seat_price_year_cny: 0 }, { seat_price_year_cny: 1.234 }, { end: "2025-01-01" }, { start: "2026-02-30" }, { overage_per_10pct_cny: null }, { settle: "week" }, { hack: 1 }, { end: "2040-01-01" }])
    assert.throws(() => validateTerms({ ...TERMS, start: "2026-01-01", end: "2026-12-31", ...bad }), JSON.stringify(bad));
  const c = C();
  assert.deepEqual(settleGroups(c, () => true).slice(0, 2), [["2026-01", "2026-02", "2026-03"], ["2026-04", "2026-05", "2026-06"]]);
  // 一份 = 一席一月额度的 10% = 1,000：1 月超 20,000（20 份），2 月剩 15,500（抵 15.5 份），3 月持平 → 4.5 份，取 5 份
  const o = overageOf(c, [U("2026-01", 120), U("2026-02", 84.5), U("2026-03", 100)]);
  assert.deepEqual([o.net_packs, o.amount_cny], [5, 35]);
  assert.equal(overageOf(c, [U("2026-01", 60), U("2026-02", 70), U("2026-03", 100)]).amount_cny, 0);
  const boosted = overageOf(c, [U("2026-01", 120, 20)]);
  assert.deepEqual(boosted.lines.map((l) => [l.qty, l.amount_cny]), [[20, 140]], "加购 20% × 10 席 = 20 份，额度同步变大、没有超出");
  assert.equal(overageOf({ ...c, overage: "stop" }, [U("2026-01", 120)]).amount_cny, 0);
  assert.deepEqual(suggestSeats([U("2026-01", 140), U("2026-02", 150)]), { months: ["2026-01", "2026-02"], seats: 4 });
  assert.equal(suggestSeats([U("2026-01", 140), U("2026-02", 129)]), null);
});

test("规则：席位年费、加席位补差、用量结算各出一份；出过的不再列；作废后能重出；金额不一致不能登记收款", () => {
  const b = { ...emptyBilling(), contracts: [C({ seats: 12, seat_adds: [{ id: "a1", on: "2026-07-02", from: 10, to: 12, by: "x" }] })] };
  const due = dueItems(b, "2026-07-05", (m) => U(m, 101));
  assert.deepEqual(due.map((d) => [d.kind, d.amount_cny]), [["overage", 21], ["overage", 21], ["seats", 12000], ["seat_add", 1203.29]]);
  const s = issueStatement(b, due[0]!, "op", "2026-07-05T00:00:00Z");
  assert.ok(!dueItems(b, "2026-07-05", (m) => U(m, 101)).some((d) => d.key === s.key));
  assert.throws(() => statementAct(b, s.id, "payment", { request_id: rid(), on: "2026-07-05", amount_cny: 22 }, "op", "", "2026-07-05"), /超过还没收的 21 元/);
  assert.throws(() => statementAct(b, s.id, "invoice", { no: "1", on: "2026-07-06" }, "op", "", "2026-07-05"), /不能晚于今天/);
  statementAct(b, s.id, "void", { reason: "录错" }, "op", "2026-07-05T00:00:00Z", "2026-07-05");
  assert.equal(statementStatus(s), "void");
  assert.ok(dueItems(b, "2026-07-05", (m) => U(m, 101)).some((d) => d.key === s.key), "作废的可以重出");
});

test("规则：出单当天再加的席位照样补差；重出年费时已补差的不重复收；第二年按约定单价", () => {
  const c = C({ seats: 20, next_year_seat_price_cny: 1000, seat_adds: [{ id: "a1", on: "2026-01-01", from: 10, to: 20, by: "x" }] });
  const b = { ...emptyBilling(), contracts: [c] };
  const money = (day: string) => dueItems(b, day, (m) => U(m, 50)).filter((d) => d.kind !== "overage").map((d) => [d.key, d.lines[0]!.qty, d.amount_cny]);
  // 先按 10 席出过单：当天加的 10 席单独补差
  const first = { ...dueItems({ ...b, contracts: [{ ...c, seats: 10, seat_adds: [] }] }, "2026-01-01", (m) => U(m, 50))[0]! };
  const s = issueStatement(b, first, "op", "2026-01-01T00:00:00Z");
  assert.deepEqual(money("2026-01-01"), [["ctr_1:add:a1:1", 10, 12000]]);
  const add = issueStatement(b, dueItems(b, "2026-01-01", (m) => U(m, 50))[0]!, "op", "2026-01-01T00:00:00Z");
  assert.deepEqual(money("2026-01-01"), []);
  // 年费单作废重出：补差那份还有效，重出的仍是 10 席
  statementAct(b, s.id, "void", { reason: "录错" }, "op", "", "2026-01-02");
  assert.deepEqual(money("2026-01-02"), [["ctr_1:seats:1", 10, 12000]]);
  statementAct(b, add.id, "void", { reason: "录错" }, "op", "", "2026-01-02");
  assert.deepEqual(money("2026-01-02"), [["ctr_1:seats:1", 20, 24000]], "都作废了，一份单子出全");
  assert.deepEqual(money("2027-01-01").at(-1), ["ctr_1:seats:2", 20, 20000]);
  assert.deepEqual(["2026-01", "2026-12", "2027-01", "2027-12"].map((m) => seatPriceOfYear(c, contractYearOf(c, m))), [1200, 1200, 1000, 1000]);
  // 没写加量单价又加过量的：份数照列、单价空着
  assert.deepEqual(overageOf({ ...c, overage: "stop", overage_per_10pct_cny: null }, [U("2026-01", 50, 20)]).lines.map((l) => [l.qty, l.price_cny]), [[20, null]]);
});

test("规则：分次收款——收了一部分不能作废、不能多收；收齐才算已收款", () => {
  const b = { ...emptyBilling(), contracts: [C()] };
  const s = issueStatement(b, dueItems(b, "2026-01-02", (m) => U(m, 50)).find((d) => d.kind === "seats")!, "op", "2026-01-02T00:00:00Z");
  statementAct(b, s.id, "payment", { request_id: rid(), on: "2026-01-02", amount_cny: 5000 }, "op", "1", "2026-01-02");
  assert.deepEqual([statementStatus(s), owedOf(s), s.payment], ["partial", 7000, null]);
  assert.throws(() => statementAct(b, s.id, "payment", { request_id: rid(), on: "2026-01-02", amount_cny: 7000.01 }, "op", "2", "2026-01-02"), /还没收的 7000 元/);
  assert.throws(() => statementAct(b, s.id, "void", { reason: "x" }, "op", "2", "2026-01-02"), /收过款/);
  statementAct(b, s.id, "payment", { request_id: rid(), on: "2026-01-03", amount_cny: 7000 }, "op", "3", "2026-01-03");
  assert.deepEqual([statementStatus(s), owedOf(s), s.payment?.amount_cny, s.payment?.on], ["paid", 0, 12000, "2026-01-03"]);
  statementAct(b, s.id, "invoice", { no: "后补", on: "2026-01-04" }, "op", "4", "2026-01-04");
  assert.equal(s.invoice?.no, "后补", "先收款、后补发票号");
  const old = { ...s, received: undefined } as never;
  assert.equal(owedOf(old), 0, "旧记录没有逐笔，照样算收齐");
});

test("规则：提前终止——已收按天算应退，没收的改应收，之后的席位费与用量按新止日出；可分次退、可撤回", () => {
  const mk = () => {
    const c = C({ end: "2026-12-31" });
    const b = { ...emptyBilling(), contracts: [c] };
    const s = issueStatement(b, dueItems(b, "2026-01-02", (m) => U(m, 50)).find((d) => d.kind === "seats")!, "op", "2026-01-02T00:00:00Z");
    return { b, c, s };
  };
  const at = "2026-03-01T00:00:00Z";
  // 已收齐：365 天用了 73 天，收 2,400、退 9,600
  const p = mk();
  statementAct(p.b, p.s.id, "payment", { request_id: rid(), on: "2026-01-03", amount_cny: 12000 }, "op", "2026-01-03T00:00:00Z", "2026-01-03");
  const v = previewEnd(p.b, p.c, "2026-03-14");
  assert.deepEqual([v.rows[0]!.days, v.rows[0]!.total_days, v.rows[0]!.earned_cny, v.refund_cny, v.owed_cny], [73, 365, 2400, 9600, 0]);
  const bad: [Record<string, unknown>, RegExp][] = [[{ on: "2025-12-31", reason: "x", refund_cny: 0 }, /终止日/], [{ on: "2026-12-31", reason: "x", refund_cny: 0 }, /终止日/], [{ on: "2026-03-14", refund_cny: 0 }, /原因/], [{ on: "2026-03-14", reason: "x", refund_cny: 12000.01 }, /不能超过已收/]];
  for (const [raw, re] of bad) assert.throws(() => endContract(p.b, p.c, raw, "op", at, "2026-03-01"), re);
  assert.equal(p.c.end, "2026-12-31", "没通过的不改动");
  endContract(p.b, p.c, { on: "2026-03-14", reason: "客户并所", refund_cny: 9600 }, "op", at, "2026-03-01");
  assert.deepEqual([p.c.end, p.c.ended!.original_end, payableOf(p.s), statementStatus(p.s)], ["2026-03-14", "2026-12-31", 12000, "paid"], "收齐的单子不改");
  const due = dueItems(p.b, "2027-03-01", (m) => U(m, 150));
  assert.deepEqual(due.map((d) => [d.kind, d.to]), [["overage", "2026-03-31"]], "不再有后面的季度与第二年");
  addRefund(p.c, { request_id: rid(), on: "2026-03-01", amount_cny: 5000 }, "op", at, "2026-03-01");
  assert.throws(() => addRefund(p.c, { request_id: rid(), on: "2026-03-01", amount_cny: 4600.01 }, "op", at, "2026-03-01"), /还没退的 4600 元/);
  assert.throws(() => undoEnd(p.b, p.c, "op", at), /已经登记过退款/);
  addRefund(p.c, { request_id: rid(), on: "2026-03-01", amount_cny: 4600 }, "op", at, "2026-03-01");
  assert.equal(refundLeft(p.c.ended!), 0);
  // 没收的：应收改成按天数；撤回后还原
  const q = mk();
  endContract(q.b, q.c, { on: "2026-03-14", reason: "x", refund_cny: 0 }, "op", at, "2026-03-01");
  assert.deepEqual([owedOf(q.s), statementStatus(q.s)], [2400, "issued"]);
  undoEnd(q.b, q.c, "op", "2026-03-02T00:00:00Z");
  assert.deepEqual([q.c.end, q.c.ended, owedOf(q.s)], ["2026-12-31", undefined, 12000]);
  // 收了一部分、已够实际天数：就此结清，多的算应退
  const r = mk();
  statementAct(r.b, r.s.id, "payment", { request_id: rid(), on: "2026-01-03", amount_cny: 3000 }, "op", "2026-01-03T00:00:00Z", "2026-01-03");
  assert.equal(previewEnd(r.b, r.c, "2026-03-14").refund_cny, 600);
  endContract(r.b, r.c, { on: "2026-03-14", reason: "x", refund_cny: 600 }, "op", at, "2026-03-01");
  assert.deepEqual([statementStatus(r.s), owedOf(r.s)], ["paid", 0]);
  undoEnd(r.b, r.c, "op", "2026-03-02T00:00:00Z");
  assert.deepEqual([statementStatus(r.s), owedOf(r.s)], ["partial", 9000]);
});

test("规则：登记错的收款、退款、发票能撤掉并留底；同一次登记重发只记一笔；重开票后撤回终止，提示再开", () => {
  const c = C({ end: "2026-12-31" });
  const b = { ...emptyBilling(), contracts: [c] };
  const s = issueStatement(b, dueItems(b, "2026-01-02", (m) => U(m, 50)).find((d) => d.kind === "seats")!, "op", "2026-01-02T00:00:00Z");
  const key = rid();
  for (let i = 0; i < 3; i++) statementAct(b, s.id, "payment", { request_id: key, on: "2026-01-03", amount_cny: 4000 }, "op", "2026-01-03T00:00:00Z", "2026-01-03");
  assert.equal(owedOf(s), 8000, "重发三次只记一笔");
  assert.throws(() => statementAct(b, s.id, "payment", { on: "2026-01-03", amount_cny: 1 }, "op", "", "2026-01-03"), /登记的编号/);
  assert.throws(() => undoStatementEntry(b, s.id, { entry: key }, "op", ""), /原因/);
  statementAct(b, s.id, "payment", { request_id: rid(), on: "2026-01-04", amount_cny: 8000 }, "op", "2026-01-04T00:00:00Z", "2026-01-04");
  assert.equal(statementStatus(s), "paid");
  undoStatementEntry(b, s.id, { entry: key, reason: "记到别家的款" }, "op2", "2026-01-05T00:00:00Z");
  assert.deepEqual([statementStatus(s), owedOf(s), s.undone![0]!.entry.amount_cny, s.undone![0]!.by], ["partial", 4000, 4000, "op2"]);
  statementAct(b, s.id, "invoice", { no: "FP1", on: "2026-01-05" }, "op", "2026-01-05T00:00:00Z", "2026-01-05");
  undoStatementEntry(b, s.id, { entry: "invoice", reason: "号码抄错" }, "op", "2026-01-05T01:00:00Z");
  statementAct(b, s.id, "invoice", { no: "FP2", on: "2026-01-05" }, "op", "2026-01-05T02:00:00Z", "2026-01-05");
  // 提前终止：登记晚于终止日；没收齐的按谈妥的数；越界的不收
  const rows = previewEnd(b, c, "2026-09-30").rows;
  const bad = (payable: unknown, re: RegExp) => assert.throws(() => endContract(b, c, { on: "2026-09-30", reason: "x", refund_cny: 0, payable }, "op", "2026-10-08T00:00:00Z", "2026-10-08"), re);
  bad([{ statement_id: rows[0]!.statement_id, amount_cny: 7999 }], /约定应收须在已收的 8000/);
  bad([{ statement_id: rows[0]!.statement_id, amount_cny: 12001 }], /到原来的 12000/);
  bad([{ statement_id: "stm_别家", amount_cny: 1 }], /只能写在/);
  assert.equal(c.ended, undefined);
  endContract(b, c, { on: "2026-09-30", reason: "谈妥", refund_cny: 0, payable: [{ statement_id: rows[0]!.statement_id, amount_cny: 8500 }] }, "op", "2026-10-08T00:00:00Z", "2026-10-08");
  assert.deepEqual([payableOf(s), owedOf(s), invoiceStale(s)], [8500, 500, true]);
  statementAct(b, s.id, "invoice", { no: "FP3", on: "2026-10-08" }, "op", "2026-10-08T01:00:00Z", "2026-10-08");
  assert.deepEqual([invoiceStale(s), s.invoice!.replaces], [false, "FP2"]);
  assert.throws(() => undoStatementEntry(b, s.id, { entry: s.received![0]!.id, reason: "x" }, "op", "2026-10-09T00:00:00Z"), /先撤回终止/);
  undoEnd(b, c, "op", "2026-10-09T00:00:00Z");
  assert.deepEqual([payableOf(s), invoiceStale(s)], [12000, true], "按 8,500 开的发票与 12,000 对不上，要重开");
});

test("规则：退款与红字发票都能登记、能撤掉；撤干净了才能撤回终止", () => {
  const c = C({ end: "2026-12-31" });
  const b = { ...emptyBilling(), contracts: [c] };
  const s = issueStatement(b, dueItems(b, "2026-01-02", (m) => U(m, 50)).find((d) => d.kind === "seats")!, "op", "2026-01-02T00:00:00Z");
  statementAct(b, s.id, "payment", { request_id: rid(), on: "2026-01-03", amount_cny: 12000 }, "op", "2026-01-03T00:00:00Z", "2026-01-03");
  endContract(b, c, { on: "2026-03-14", reason: "x", refund_cny: 9600 }, "op", "2026-03-01T00:00:00Z", "2026-03-01");
  const [k1, k2] = [rid(), rid()];
  for (let i = 0; i < 2; i++) addRefund(c, { request_id: k1, on: "2026-03-01", amount_cny: 9600 }, "op", "", "2026-03-01");
  for (let i = 0; i < 2; i++) addCreditNote(c, { request_id: k2, no: "HZ1", on: "2026-03-01", amount_cny: 9600 }, "op", "", "2026-03-01");
  assert.deepEqual([refundLeft(c.ended!), creditLeft(c.ended!), c.ended!.refunds.length, c.ended!.credit_notes!.length], [0, 0, 1, 1]);
  assert.throws(() => addCreditNote(c, { request_id: rid(), no: "HZ2", on: "2026-03-01", amount_cny: 0.01 }, "op", "", "2026-03-01"), /还没冲的 0 元/);
  assert.throws(() => undoEnd(b, c, "op", "2026-03-02T00:00:00Z"), /退款/);
  undoEndEntry(c, { entry: k1, reason: "录错客户" }, "op", "2026-03-02T00:00:00Z");
  assert.throws(() => undoEnd(b, c, "op", "2026-03-02T00:00:00Z"), /红字发票/);
  undoEndEntry(c, { entry: k2, reason: "录错客户" }, "op", "2026-03-02T00:00:00Z");
  assert.deepEqual([refundLeft(c.ended!), c.ended!.undone!.map((u) => u.what)], [9600, ["refund", "credit_note"]]);
  undoEnd(b, c, "op", "2026-03-02T00:00:00Z");
  assert.equal(c.end, "2026-12-31");
});

test("规则：终止后照例出了末期用量单，再发现收款登错：作废那份用量单就能撤回终止、改正、重来", () => {
  const c = C({ end: "2026-12-31" });
  const b = { ...emptyBilling(), contracts: [c] };
  const s = issueStatement(b, dueItems(b, "2026-01-02", (m) => U(m, 50)).find((d) => d.kind === "seats")!, "op", "2026-01-02T00:00:00Z");
  const k = rid();
  statementAct(b, s.id, "payment", { request_id: k, on: "2026-01-03", amount_cny: 12000 }, "op", "2026-01-03T00:00:00Z", "2026-01-03");
  endContract(b, c, { on: "2026-03-14", reason: "x", refund_cny: 9600 }, "op", "2026-03-14T00:00:00Z", "2026-03-14");
  const use = issueStatement(b, dueItems(b, "2026-04-02", (m) => U(m, 150)).find((d) => d.kind === "overage")!, "op", "2026-04-02T00:00:00Z");
  const payUse = rid();
  statementAct(b, use.id, "payment", { request_id: payUse, on: "2026-04-03", amount_cny: use.amount_cny }, "op", "2026-04-03T00:00:00Z", "2026-04-03");
  assert.throws(() => undoStatementEntry(b, s.id, { entry: k, reason: "登错客户" }, "op", ""), /先撤回终止/);
  assert.throws(() => undoEnd(b, c, "op", ""), new RegExp(`${use.no}.*先撤掉那笔收款`));
  undoStatementEntry(b, use.id, { entry: payUse, reason: "x" }, "op", "");
  assert.throws(() => undoEnd(b, c, "op", ""), new RegExp(`${use.no}.*先作废它`));
  statementAct(b, use.id, "void", { reason: "终止要改" }, "op", "2026-04-04T00:00:00Z", "2026-04-04");
  undoEnd(b, c, "op", "2026-04-04T00:00:00Z");
  undoStatementEntry(b, s.id, { entry: k, reason: "登错客户" }, "op", "2026-04-04T00:00:00Z");
  assert.deepEqual([c.end, owedOf(s)], ["2026-12-31", 12000]);
});

test("规则：终止前收的用量单登错，不用动终止；开了票谈妥不收的，原票要能登记冲红；结算期跨过终止日的用量单先提示", () => {
  const c = C({ end: "2026-12-31" });
  const b = { ...emptyBilling(), contracts: [c] };
  const due = dueItems(b, "2026-04-02", (m) => U(m, 150));
  const s = issueStatement(b, due.find((d) => d.kind === "seats")!, "op", "2026-01-02T00:00:00Z");
  const use = issueStatement(b, due.find((d) => d.kind === "overage")!, "op", "2026-04-02T00:00:00Z");
  statementAct(b, s.id, "invoice", { no: "FP1", on: "2026-01-03" }, "op", "2026-01-03T00:00:00Z", "2026-01-03");
  const k = rid();
  statementAct(b, use.id, "payment", { request_id: k, on: "2026-04-03", amount_cny: use.amount_cny }, "op", "2026-04-03T00:00:00Z", "2026-04-03");
  assert.deepEqual(previewEnd(b, c, "2026-02-20").straddle, [{ no: use.no, title: use.title, amount_cny: use.amount_cny, paid: true }]);
  assert.deepEqual([previewEnd(b, c, "2026-03-31").straddle, previewEnd(b, c, "2026-05-01").straddle], [[], []]);
  endContract(b, c, { on: "2026-05-01", reason: "x", refund_cny: 0, payable: [{ statement_id: s.id, amount_cny: 0 }] }, "op", "2026-05-01T00:00:00Z", "2026-05-01");
  undoStatementEntry(b, use.id, { entry: k, reason: "登错" }, "op", "");
  const waived = waivedInvoices(b, c);
  assert.deepEqual([waived, creditLeft(c.ended!, waived)], [12000, 12000]);
  addCreditNote(c, { request_id: rid(), no: "HZ1", on: "2026-05-02", amount_cny: 12000 }, "op", "", "2026-05-02", waived);
  assert.equal(creditLeft(c.ended!, waived), 0);
});

test("规则：不再续的合同没出过单可以作废；出过单、已履行过的不行；终止日在已结用量之前的先作废那份用量单", () => {
  const c = C({ end: "2026-12-31" });
  const next = C({ id: "ctr_2", no: "HT-演示-002", start: "2027-01-01", end: "2027-12-31" });
  const b = { ...emptyBilling(), contracts: [c, next] };
  const use = issueStatement(b, dueItems(b, "2026-07-02", (m) => U(m, 150)).filter((d) => d.kind === "overage")[1]!, "op", "2026-07-02T00:00:00Z");
  assert.equal(use.from, "2026-04-01");
  assert.throws(() => endContract(b, c, { on: "2026-03-14", reason: "x", refund_cny: 0 }, "op", "", "2026-07-02"), /请先作废它/);
  assert.throws(() => cancelContract(b, c, { reason: "x" }, "op", "", "2026-07-02"), /出过结算单/);
  assert.throws(() => endContract(b, next, { on: "2027-03-14", reason: "x", refund_cny: 0 }, "op", "", "2026-07-02"), /直接作废/);
  cancelContract(b, next, { reason: "客户不续了" }, "op", "2026-07-02T00:00:00Z", "2026-07-02");
  assert.ok(!dueItems(b, "2027-02-01", (m) => U(m, 50)).some((d) => d.contract_id === "ctr_2"), "到了起日也不再进待出单");
  assert.deepEqual([b.contracts.length, b.cancelled![0]!.no, b.cancelled![0]!.cancelled.reason], [1, "HT-演示-002", "客户不续了"]);
  b.statements = [];
  assert.throws(() => cancelContract(b, c, { reason: "x" }, "op", "", "2026-07-02"), /已经履行过/);
});

test("月中结束的合同：最后一个月仍按它的额度口径算（上游涨价由我方补足的那部分不能丢）", () => {
  const run = (end: string): [number, number][] => {
    let now = Date.parse("2026-12-10T04:00:00Z");
    const plan = { id: "p", label: "p", quota_unit: "cny", period: "month", seat_quota: 100, seat_quota_cny: 100, seat_price_cny: 100, boost_price_factor: 1 } as never;
    const c = C({ start: "2026-12-01", end, settle: "month", bases: [{ from: "2026-11-30T16:00:00.000Z", model: "m", index: 1000, price_version: 1, at: "", by: "", note: null }] });
    const t = { tid: "ten_a", seats: 10, billing: { ...emptyBilling(), contracts: [c] }, quota: { period_key: "2026-12", period_from: "2026-12-01", period_to: "2026-12-31", boosts: [], leases: {}, alerts_sent: [], history: [], legacy: null, cap_pct: null } } as any;
    const ctr = (at: number) => { const k = contractAtClose(t.billing, dayOf(at)); return k ? { overage: "settle", member_multiple: 3, factor: upstreamFactor(k.contract, "cny", 1500, at) } : null; };
    const agg = { tokens: 0, tokens_in: 0, tokens_out: 0, requests: 1, value: 0, value_micro: 0 };
    const book = { tenant: () => agg, member: () => agg, scan: () => [] } as never;
    const ctx = () => ({ tid: t.tid, plan, seats: 10, allowance_override: null, book, t: now, memberLimit: () => null, contract: ctr(now), contractAt: ctr }) as never;
    agg.value = agg.value_micro = seatUnits({ plan, contract: null } as never) * 10 * 1.5;
    const bill = createFirmBilling({ now: () => now, book, qOf: () => { const k = ctx(); ensurePeriod(t.quota, k); return { q: t.quota, ctx: k }; }, planFor: () => plan, price: () => ({ model: "m", index: 1500, version: 1 }), nameOf: () => "", notify() {}, bump() {} } as never);
    now = Date.parse("2027-01-02T04:00:00Z");
    return bill.due(t).filter((d) => d.kind === "overage").map((d) => [d.amount_cny, d.months[0]!.over_packs]);
  };
  const full = run("2026-12-31");
  assert.deepEqual(full, [[0, 0]]);
  assert.deepEqual(run("2026-12-20"), full);
});

test("规则：上游调价——金额套餐没到调整日由我方补足、只补不减；超过约定比例才算；换基准后系数回到 1", () => {
  const c = C();
  const t = Date.parse("2026-06-01T00:00:00Z");
  assert.equal(upstreamFactor(c, "cny", 1300, t), 1.3);
  assert.equal(upstreamFactor(c, "cny", 800, t), 1, "降价不减额度");
  assert.deepEqual([upstreamChange(c, 1100, t).over, upstreamChange(c, 1101, t).over, upstreamChange(c, 800, t).pct], [false, true, -20]);
  c.bases.push({ ...c.bases[0]!, from: "2026-07-01T00:00:00Z", index: 1300 });
  assert.equal(upstreamFactor(c, "cny", 1300, Date.parse("2026-07-02T00:00:00Z")), 1);
  assert.equal(Math.round(upstreamFactor(c, "tokens", 1300, Date.parse("2026-07-02T00:00:00Z")) * 1000) / 1000, 0.769);
  assert.equal(upstreamFactor(c, "cny", null, t), 1, "价目不全不动");
});

test("没有合同的团队：额度、账单与以前一样；合同接口写明没有合同", async () => {
  const b = await x.as(S.badmin!, "GET", "/v1/firm/billing");
  assert.equal(b.status, 200, b.text);
  assert.ok(!("contract" in b.json) && "value_cny" in b.json);
  const c = await x.as(S.badmin!, "GET", "/v1/firm/contract");
  assert.deepEqual([c.status, c.json.contract, c.json.statements, c.json.refunds], [200, null, [], []]);
});

test("合同：运营录入 → 席位费与上季用量各出一份 → 开票、收款；律所看得到金额与明细、看不到成本；两边都有审计", async () => {
  const put = await x.as(S.ops!, "PUT", `${T(A)}/contract`, { mode: "new", terms: { ...TERMS, start: day(-130), end: day(300) } });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.json.contract.seats, 10);
  // 第一个结算季里超出：每席额度 5,000 万 × 10 席 = 5 亿；那个月用了 6 亿
  const m0 = day(-130).slice(0, 7);
  use(A, A.m.l!.uid, 600_000_000, { at: `${m0}-28T04:00:00.000Z` });
  const v = (await x.as(S.ops!, "GET", `${T(A)}/contract`)).json;
  const kinds = v.due.map((d: any) => d.kind);
  assert.ok(kinds.includes("seats") && kinds.includes("overage"), JSON.stringify(kinds));
  const seats = v.due.find((d: any) => d.kind === "seats");
  assert.equal(seats.lines[0].qty, 10);
  const st = await x.as(S.ops!, "POST", `${T(A)}/statements`, { ref: seats.ref });
  assert.equal(st.status, 200, st.text);
  const id = st.json.statement.id;
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(A)}/statements`, { ref: seats.ref })), [409, "statement_not_due"], "重放：同一份不能出两次");
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(B)}/statements/${id}/invoice`, { no: "1", on: day() })), [404, "statement_unknown"], "拿别家的结算单编号不行");
  assert.equal((await x.as(S.ops!, "POST", `${T(A)}/statements/${id}/invoice`, { no: "00000001", on: day() })).status, 200);
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(A)}/statements/${id}/invoice`, { no: "00000002", on: day() })), [409, "statement_invoiced"]);
  const pay = await x.as(S.ops!, "POST", `${T(A)}/statements/${id}/payment`, { request_id: rid(), amount_cny: st.json.statement.amount_cny, on: day() });
  assert.equal(pay.json.statement.status, "paid", pay.text);
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(A)}/statements/${id}/void`, { reason: "x" })), [409, "statement_paid"]);
  // 已出过单：起日与单价不能再改；加席位出补差
  assert.deepEqual(err(await x.as(S.ops!, "PUT", `${T(A)}/contract`, { mode: "update", id: put.json.contract.id, terms: { seat_price_year_cny: 1 } })), [409, "contract_billed"]);
  assert.deepEqual(err(await x.as(S.ops!, "PUT", `${T(A)}/contract`, { mode: "update", id: put.json.contract.id, terms: { end: day(330) } })), [409, "contract_billed"], "年费按到期日折算过：止日也不能改");
  const more = await x.as(S.ops!, "PUT", `${T(A)}/contract`, { mode: "update", id: put.json.contract.id, terms: { seats: 12 } });
  assert.ok(more.json.due.some((d: any) => d.kind === "seat_add" && d.lines[0].qty === 2), more.text);
  const firm = (await x.as(S.admin!, "GET", "/v1/firm/contract")).json;
  assert.equal(firm.statements[0].status, "paid");
  assert.doesNotMatch(JSON.stringify(firm), /cost|issued_by|index|price_version|value_micro/);
  const bill = (await x.as(S.admin!, "GET", "/v1/firm/billing")).json;
  assert.deepEqual([bill.contract, bill.value_cny, "est_cost_cny" in bill], ["HT-演示-001", null, false]);
  const acts = x.audit(A.tid).map((r) => r.action);
  for (const a of ["contract.put", "statement.issue", "statement.invoice", "statement.payment"]) assert.ok(acts.includes(a), a);
  assert.ok((await x.notices(A.admin)).some((n) => n.kind === "billing"), "管理员收到新结算单的通知");
});

test("提前终止：登记后合同止日与服务到期日一起改、律所收到通知、退款登记；撤回都还原；没有终止权限的只能登记合同", async () => {
  const v0 = (await x.as(S.ops!, "GET", `${T(A)}/contract`)).json;
  x.cp.ops.renewLicense(A.tid, 400);
  const until0 = x.cp.ops.tenant(A.tid)!.subscription_until;
  const on = day(20);
  const pv = await x.as(S.ops!, "GET", `${T(A)}/contract/end-preview?id=${v0.contract.id}&on=${on}`);
  assert.equal(pv.status, 200, pv.text);
  assert.ok(pv.json.refund_cny > 0);
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(B)}/contract/end`, { id: v0.contract.id, on, reason: "x", refund_cny: 0 })), [404, "contract_unknown"], "别家的合同不行");
  const fin = await x.staff("op_9005");
  assert.equal((await x.as(fin, "POST", `${T(A)}/contract/end`, { id: v0.contract.id, on, reason: "x", refund_cny: 0 })).status, 403, "财务没有终止订阅的权限");
  assert.equal(x.cp.ops.tenant(A.tid)!.subscription_until, until0);
  assert.equal((await x.as(S.ops!, "GET", `${T(A)}/contract`)).json.contract.end, v0.contract.end, "被拒的什么都没改");
  const only = await x.as(fin, "POST", `${T(A)}/contract/end`, { id: v0.contract.id, on, reason: "只登记合同", refund_cny: 0, stop_service: false });
  assert.deepEqual([only.status, x.cp.ops.tenant(A.tid)!.subscription_until], [200, until0], only.text);
  assert.equal((await x.as(fin, "POST", `${T(A)}/contract/end-undo`, { id: v0.contract.id })).status, 200);
  const e = await x.as(S.ops!, "POST", `${T(A)}/contract/end`, { id: v0.contract.id, on, reason: "内部原因不给客户看", refund_cny: pv.json.refund_cny });
  assert.equal(e.status, 200, e.text);
  assert.equal(e.json.contract.end, on);
  assert.ok(Date.parse(until0) > Date.parse(`${on}T23:59:59+08:00`));
  assert.equal(Date.parse(x.cp.ops.tenant(A.tid)!.subscription_until), Date.parse(`${on}T23:59:59+08:00`), "全部席位到那天为止");
  assert.deepEqual(err(await x.as(S.ops!, "PUT", `${T(A)}/contract`, { mode: "update", id: v0.contract.id, terms: { seats: 20 } })), [409, "contract_ended"]);
  const firm = (await x.as(S.admin!, "GET", "/v1/firm/contract")).json;
  assert.deepEqual([firm.ended[0].on, firm.ended[0].refund_left_cny], [on, pv.json.refund_cny]);
  assert.doesNotMatch(JSON.stringify(firm), /内部原因/);
  const row = (await x.as(S.ops!, "GET", "/v1/ops/contracts")).json.rows.find((r: any) => r.tid === A.tid);
  assert.equal(row.refund_left_cny, pv.json.refund_cny);
  assert.ok((await x.notices(A.admin)).some((n) => /提前终止/.test(n.title)));
  const u = await x.as(S.ops!, "POST", `${T(A)}/contract/end-undo`, { id: v0.contract.id });
  assert.equal(u.status, 200, u.text);
  assert.deepEqual([u.json.contract.end, x.cp.ops.tenant(A.tid)!.subscription_until], [v0.contract.end, until0]);
  // 分次收款记的是这一笔；登错的撤掉，律所看不到撤掉的底稿；续签录错的作废
  const next = await x.as(S.ops!, "PUT", `${T(A)}/contract`, { mode: "renew", terms: { ...TERMS, no: "HT-演示-续", start: day(301), end: day(600) } });
  const nid = next.json.contracts.find((c: any) => c.no === "HT-演示-续").id;
  assert.equal(next.json.contracts.find((c: any) => c.id === nid).can_cancel, true, next.text);
  const add = (await x.as(S.ops!, "GET", `${T(A)}/contract`)).json.due.find((d: any) => d.kind === "seat_add");
  const sid = (await x.as(S.ops!, "POST", `${T(A)}/statements`, { ref: add.ref })).json.statement.id;
  const key = rid();
  const p1 = await x.as(S.ops!, "POST", `${T(A)}/statements/${sid}/payment`, { request_id: key, amount_cny: 12.34, on: day() });
  assert.equal(p1.json.statement.status, "partial", p1.text);
  assert.equal(x.audit(A.tid).filter((r) => r.action === "statement.payment").at(-1)!.detail!.amount_fen, 1234);
  const notes = x.audit(A.tid).filter((r) => r.action === "statement.payment").length;
  assert.equal((await x.as(S.ops!, "POST", `${T(A)}/statements/${sid}/payment`, { request_id: key, amount_cny: 12.34, on: day() })).status, 200);
  assert.equal(x.audit(A.tid).filter((r) => r.action === "statement.payment").length, notes, "重发的不再记一条操作记录");
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(B)}/statements/${sid}/undo`, { entry: key, reason: "x" })), [404, "statement_unknown"]);
  const back = await x.as(S.ops!, "POST", `${T(A)}/statements/${sid}/undo`, { entry: key, reason: "内部更正原因" });
  assert.deepEqual([back.json.statement.status, back.json.statement.received_cny], ["issued", 0], back.text);
  assert.doesNotMatch((await x.as(S.admin!, "GET", "/v1/firm/contract")).text, /内部更正原因|undone|invoice_stale/);
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(B)}/contract/cancel`, { id: nid, reason: "x" })), [404, "contract_unknown"]);
  const gone = await x.as(S.ops!, "POST", `${T(A)}/contract/cancel`, { id: nid, reason: "不续了" });
  assert.deepEqual([gone.json.contracts.some((c: any) => c.id === nid), gone.json.cancelled.at(-1).reason], [false, "不续了"], gone.text);
  assert.equal((await x.as(await x.staff("op_9004"), "POST", `${T(A)}/contract/cancel`, { id: v0.contract.id, reason: "x" })).status, 403);
  const acts = x.audit(A.tid).map((r) => r.action);
  for (const a of ["contract.end", "contract.end_undo", "statement.undo", "contract.cancel"]) assert.ok(acts.includes(a), a);
});

test("明细导出：有超出的结算单含各月、按成员、按匿名事项；Excel 与 CSV 都能下；作废的律所下不到", async () => {
  const v = (await x.as(S.ops!, "GET", `${T(A)}/contract`)).json;
  const st = await x.as(S.ops!, "POST", `${T(A)}/statements`, { ref: v.due.find((d: any) => d.kind === "overage").ref });
  assert.equal(st.status, 200, st.text);
  assert.ok(st.json.statement.months.length >= 1);
  const id = st.json.statement.id;
  const c = await x.as(S.partner!, "GET", `/v1/firm/statements/${id}/export?format=csv`);
  assert.equal(c.status, 200, c.text);
  for (const w of ["按成员", "陈律师", "anon_0123456789abcdef", "各月用量"]) assert.ok(c.text.includes(w), w);
  const xl = await x.as(S.partner!, "GET", `/v1/firm/statements/${id}/export`);
  assert.match(xl.headers.get("content-type")!, /spreadsheetml/);
  assert.deepEqual(err(await x.as(S.lawyer!, "GET", `/v1/firm/statements/${id}/export`)).slice(0, 1), [403], "普通律师不能下");
  assert.deepEqual(err(await x.as(S.badmin!, "GET", `/v1/firm/statements/${id}/export`)), [404, "statement_unknown"], "别家下不到");
  assert.equal((await x.as(S.ops!, "POST", `${T(A)}/statements/${id}/void`, { reason: "重新核对" })).status, 200);
  assert.deepEqual(err(await x.as(S.partner!, "GET", `/v1/firm/statements/${id}/export`)), [404, "statement_unknown"]);
  const all = await x.as(S.ops!, "GET", "/v1/ops/statements.csv");
  assert.match(all.text, /HT-演示-001/);
  assert.equal((await x.as(S.ops!, "GET", "/v1/ops/contracts")).json.rows.find((r: any) => r.tid === A.tid).contract.no, "HT-演示-001");
});

test("越权：律所会话、只读的平台人员都不能录合同、出单；个人工作室不能录；没复核的运营会话被要求复核", async () => {
  assert.ok((await x.as(S.admin!, "PUT", `${T(A)}/contract`, { mode: "new", terms: TERMS })).status >= 401);
  assert.ok((await x.as(S.admin!, "GET", `${T(A)}/contract`)).status >= 401);
  const solo = await x.solo("孙律师", "孙律师工作室");
  assert.deepEqual(err(await x.as(S.ops!, "PUT", `${T({ tid: solo.tid } as Team)}/contract`, { mode: "new", terms: { ...TERMS, no: "HT-演示-009", start: day(), end: day(100) } })), [409, "contract_team_only"]);
  assert.deepEqual(err(await x.as(S.ops!, "PUT", `${T(A)}/contract`, { mode: "new", terms: { ...TERMS, no: "HT-演示-002", start: day(), end: day(90) } })), [409, "contract_overlap"]);
  const viewer = await x.staff("op_9004");
  assert.equal((await x.as(viewer, "GET", `${T(A)}/contract`)).status, 200);
  assert.equal((await x.as(viewer, "PUT", `${T(A)}/contract`, { mode: "renew", terms: TERMS })).status, 403);
  assert.equal((await x.as(viewer, "POST", `${T(A)}/statements`, { ref: "x" })).status, 403);
  const fin = await x.staff("op_9005");
  assert.equal((await x.as(fin, "POST", `${T(A)}/statements`, { ref: "x" })).status, 409, "财务能出单（这份不存在）");
  x.w.skew += 20 * 60_000;
  assert.deepEqual(err(await x.as(fin, "POST", `${T(A)}/statements`, { ref: "x" })), [401, "reauth_required"], "复核过期");
  S.ops = await x.staff("op_9001");
  S.admin = await x.web(A.admin.email);
});

test("失败返还：云端按自己的账本核对；成功完成的转人工；重报幂等；别人的、别家的、返还过的都不认", async () => {
  const l = A.m.l!;
  const ok1 = use(A, l.uid, 1000);
  const bad1 = use(A, l.uid, 500, { outcome: "upstream_error", status: 502 });
  const ask = refund([ok1.client_request_id!, bad1.client_request_id!]);
  const r = await l.dev.call("POST", "/v1/usage/refunds", ask);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.refund.status, "done");
  assert.equal((await l.dev.call("POST", "/v1/usage/refunds", ask)).json.duplicate, true);
  assert.deepEqual(err(await l.dev.call("POST", "/v1/usage/refunds", refund([ok1.request_id]))), [409, "refund_nothing"], "换个编号重报：返还过的不再返还");
  assert.deepEqual(err(await A.m.m!.dev.call("POST", "/v1/usage/refunds", refund([bad1.request_id]))), [404, "refund_rows_unknown"], "不能替别人报");
  assert.deepEqual(err(await B.m.l!.dev.call("POST", "/v1/usage/refunds", refund([bad1.request_id]))), [404, "refund_rows_unknown"], "别家报不到");
  const fine = use(A, l.uid, 2000);
  // 安全审查 P2-12：只报失败的那几次、不报之后在同一事项里又做成了的
  const anon = "anon_00000000000000aa";
  const part = use(A, l.uid, 300, { outcome: "upstream_error", status: 502, anon, purpose: "task", at: new Date(x.now() - 60_000).toISOString() });
  use(A, l.uid, 300, { anon, purpose: "task", at: new Date(x.now() - 30_000).toISOString() });
  const cut = await l.dev.call("POST", "/v1/usage/refunds", refund([part.request_id]));
  assert.deepEqual([cut.json.refund.status, cut.json.refund.why], ["pending", "no_failure_seen"]);
  assert.equal((await x.as(S.ops!, "POST", `${T(A)}/refunds/${cut.json.refund.id}/reject`, { note: "随后做完了" })).status, 200);
  const p = await l.dev.call("POST", "/v1/usage/refunds", refund([fine.request_id]));
  assert.equal(p.json.refund.status, "pending", "账本里最后一次是成功的：不自动返还");
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(B)}/refunds/${p.json.refund.id}/approve`, {})), [404, "refund_unknown"]);
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(A)}/refunds/${p.json.refund.id}/reject`, {})), [400, "reason_required"]);
  assert.equal((await x.as(S.ops!, "POST", `${T(A)}/refunds/${p.json.refund.id}/approve`, {})).status, 200);
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(A)}/refunds/${p.json.refund.id}/approve`, {})), [409, "refund_closed"], "重放不再返一次");
  // 超过每席额度 10% 的大额：即使看得到失败，也转人工
  const big = use(A, l.uid, 6_000_000, { outcome: "timeout", status: 504 });
  assert.equal((await l.dev.call("POST", "/v1/usage/refunds", refund([big.request_id]))).json.refund.why, "auto_limit");
  assert.ok((await l.dev.call("GET", "/v1/usage/refunds")).json.refunds.length === 4);
  const firm = (await x.as(S.partner!, "GET", "/v1/firm/contract")).json;
  assert.equal(firm.refunds.length, 4, "团队能查到返还");
});

test("额度调拨：两边上限即时变化、可撤销、双方收到通知、有审计；越权、跨租户、调给自己、调过头、重放撤销都拒绝", async () => {
  const al = async () => (await x.as(S.partner!, "GET", "/v1/firm/quota/allocation")).json;
  const row = async (aid: string) => (await al()).members.find((m: any) => m.aid === aid);
  const [l, m] = [A.m.l!, A.m.m!];
  assert.equal((await row(m.aid)).limit_pct, 300, "合同约定的缺省上限：每席额度的 3 倍");
  const body = { from_aid: l.aid, to_aid: m.aid, pct: 50 };
  assert.deepEqual(err(await x.as(S.partner!, "POST", "/v1/firm/quota/transfers", body)), [403, "firm_role_required"]);
  assert.ok((await x.as(S.lawyer!, "GET", "/v1/firm/quota/allocation")).status === 403);
  assert.deepEqual(err(await x.as(S.admin!, "POST", "/v1/firm/quota/transfers", { ...body, to_aid: B.m.l!.aid })).slice(0, 1), [404], "不能调给别家的人");
  assert.deepEqual(err(await x.as(S.admin!, "POST", "/v1/firm/quota/transfers", { ...body, to_aid: l.aid })), [400, "transfer_self"]);
  assert.deepEqual(err(await x.as(S.admin!, "POST", "/v1/firm/quota/transfers", { ...body, pct: 900 })), [409, "transfer_not_enough"]);
  const r = await x.as(S.admin!, "POST", "/v1/firm/quota/transfers", body);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([(await row(l.aid)).limit_pct, (await row(m.aid)).limit_pct], [250, 350]);
  assert.ok((await x.notices(m)).some((n) => n.kind === "quota" && /陈律师调给王律师/.test(n.title)));
  assert.deepEqual(err(await x.as(S.badmin!, "POST", `/v1/firm/quota/transfers/${r.json.transfer.id}/revoke`, {})), [404, "transfer_unknown"]);
  assert.equal((await x.as(S.admin!, "POST", `/v1/firm/quota/transfers/${r.json.transfer.id}/revoke`, {})).status, 200);
  assert.deepEqual(err(await x.as(S.admin!, "POST", `/v1/firm/quota/transfers/${r.json.transfer.id}/revoke`, {})), [409, "transfer_revoked"]);
  assert.equal((await row(m.aid)).limit_pct, 300);
  const acts = x.audit(A.tid).map((r2) => r2.action);
  assert.ok(acts.includes("quota.transfer") && acts.includes("quota.transfer_revoke"));
});

test("看板：只有全所合计；没有电脑报过时给 null 不给 0；普通律师、风控看不到；别家的数不混进来", async () => {
  const d = (await x.as(S.partner!, "GET", "/v1/firm/dashboard")).json;
  assert.equal(d.totals, null);
  assert.equal(d.members.active, 4);
  // 两台电脑各报几次；别家也报，不混进来
  const at = new Date(x.now() - 60_000).toISOString();
  const evs = (n: number) => [
    ...Array.from({ length: n }, () => ({ id: randomBytes(16).toString("base64url"), type: "task.started", at, matter_first: false })),
    { id: randomBytes(16).toString("base64url"), type: "deliverable.approved", at },
  ];
  for (const [t, dev, n] of [[A, A.m.l!.dev, 2], [A, A.m.m!.dev, 1], [B, B.m.l!.dev, 5]] as const) {
    const r = await dev.call("POST", "/v1/devices/activity", { tid: t.tid, events: evs(n) });
    assert.equal(r.status, 200, r.text);
  }
  const d2 = (await x.as(S.partner!, "GET", "/v1/firm/dashboard")).json;
  assert.deepEqual([d2.totals.started, d2.totals.approved], [3, 2]);
  assert.equal(d2.weeks.at(-1).started, 3);
  assert.doesNotMatch(JSON.stringify(d), /陈律师|usr_/, "不给到人");
  assert.deepEqual(err(await x.as(S.lawyer!, "GET", "/v1/firm/dashboard")).slice(0, 1), [403]);
});

test("操作记录：从新到旧分页、按类筛选、写姓名不写事项名；只看得到本所的", async () => {
  const p1 = (await x.as(S.partner!, "GET", "/v1/firm/audit/records")).json;
  assert.ok(p1.records.length > 0 && p1.records.every((r: any, i: number, a: any[]) => !i || a[i - 1].seq > r.seq));
  const b = (await x.as(S.partner!, "GET", "/v1/firm/audit/records?group=billing")).json;
  assert.ok(b.records.length >= 5 && b.records.every((r: any) => /^(quota|contract|statement|refund|license|usage)\./.test(r.action)));
  assert.ok(b.records.some((r: any) => r.who === "中软平台人员"));
  if (p1.next) assert.ok((await x.as(S.partner!, "GET", `/v1/firm/audit/records?before=${p1.next}`)).json.records.every((r: any) => r.seq < p1.records.at(-1).seq));
  assert.deepEqual(err(await x.as(S.lawyer!, "GET", "/v1/firm/audit/records")).slice(0, 1), [403]);
  assert.ok(!(await x.as(S.badmin!, "GET", "/v1/firm/audit/records")).text.includes("陈律师"));
});

test("约定用完就停、没写加量单价的合同：不能加量；未来生效的合同能改；没出过单时改席位不留补差记录", async () => {
  const D = await x.team("丁律师事务所", [["l", "钱律师", "lawyer"]]);
  assert.equal((await x.as(S.ops!, "POST", `${T(D)}/plan`, { plan: "standard", seats: 10 })).status, 200);
  const one = await x.as(S.ops!, "PUT", `${T(D)}/contract`, { mode: "new", terms: { ...TERMS, no: "HT-演示-丁1", overage: "stop", overage_per_10pct_cny: null, start: day(-3), end: day(20) } });
  assert.equal(one.status, 200, one.text);
  assert.deepEqual(err(await x.as(S.ops!, "POST", `${T(D)}/boost`, { pct: 25 })), [409, "contract_boost_price_missing"]);
  assert.equal((await x.as(S.ops!, "PUT", `${T(D)}/contract`, { mode: "update", id: one.json.contract.id, terms: { overage_per_10pct_cny: 7 } })).status, 200);
  assert.equal((await x.as(S.ops!, "POST", `${T(D)}/boost`, { pct: 25 })).status, 200);
  // 出单 → 加席（留补差）→ 作废 → 减席：不再剩负数的单子
  const ref = (await x.as(S.ops!, "GET", `${T(D)}/contract`)).json.due.find((d: any) => d.kind === "seats").ref;
  const st = (await x.as(S.ops!, "POST", `${T(D)}/statements`, { ref })).json.statement;
  const put = (terms: object, id = one.json.contract.id) => x.as(S.ops!, "PUT", `${T(D)}/contract`, { mode: "update", id, terms });
  assert.ok((await put({ seats: 50 })).json.due.some((d: any) => d.kind === "seat_add"));
  assert.equal((await x.as(S.ops!, "POST", `${T(D)}/statements/${st.id}/void`, { reason: "席位录错" })).status, 200);
  const due = (await put({ seats: 12 })).json.due.filter((d: any) => d.kind !== "overage");
  assert.deepEqual(due.map((d: any) => [d.kind, d.lines[0].qty]), [["seats", 12]]);
  const next = await x.as(S.ops!, "PUT", `${T(D)}/contract`, { mode: "renew", terms: { ...TERMS, no: "HT-演示-丁2", start: day(21), end: day(300) } });
  assert.equal(next.status, 200, next.text);
  const v = (await x.as(S.ops!, "GET", `${T(D)}/contract`)).json.contracts.find((c: any) => c.no === "HT-演示-丁2");
  assert.equal((await put({ seats: 15 }, v.id)).status, 200);
});

test("重启读回：合同、结算单、返还、调拨都在；去掉本批新增字段的旧状态照常启动、行为不变", async () => {
  const was = (await x.as(S.ops!, "GET", `${T(A)}/contract`)).json;
  await x.restart();
  const ops = await x.staff("op_9001");
  const now2 = (await x.as(ops, "GET", `${T(A)}/contract`)).json;
  assert.deepEqual([now2.contract.no, now2.statements.length, now2.refunds.length], [was.contract.no, was.statements.length, was.refunds.length]);
  const admin = await x.web(A.admin.email);
  assert.equal((await x.as(admin, "GET", "/v1/firm/quota/allocation")).json.transfers.length, 1);
  // 旧版本写下的状态：没有 billing、没有新的治理字段
  const st = JSON.parse(store.data!);
  const strip = (o: any): void => {
    if (!o || typeof o !== "object") return;
    for (const k of ["billing", "transfers", "limit_hits", "switches", "search_block", "changes", "knowledge_approvers", "device_counts", "key_wipes", "isolations", "isolation_releases", "single_confirm"]) if (k !== "billing" || (o.billing && "contracts" in o.billing)) delete o[k];
    for (const v of Object.values(o)) strip(v);
  };
  strip(st);
  store.data = JSON.stringify(st);
  await x.restart();
  const a2 = await x.web(A.admin.email);
  const g = await x.as(a2, "GET", "/v1/firm/governance");
  assert.equal(g.status, 200, g.text);
  assert.deepEqual([g.json.changes, g.json.isolations, g.json.search_blocked], [[], [], []]);
  const c = await x.as(a2, "GET", "/v1/firm/contract");
  assert.equal(c.json.contract, null);
  assert.equal((await x.as(a2, "GET", "/v1/firm/billing")).status, 200);
});

test("月中起、月中止的月份：席位费按合同内的天数折算，不整月照收", () => {
  const c = { start: "2026-03-11", end: "2026-12-06" };
  assert.deepEqual([contractDaysIn(c, "2026-03"), contractDaysIn(c, "2026-06"), contractDaysIn(c, "2026-12"), contractDaysIn(c, "2027-01").days], [{ days: 21, total: 31 }, { days: 30, total: 30 }, { days: 6, total: 31 }, 0]);
});

test("月中续签的那个月：两份合同各按自己的天数和单价折算后相加，不少算", () => {
  const b = { ...emptyBilling(), contracts: [C({ start: "2026-01-01", end: "2026-12-19" }), C({ id: "ctr_2", start: "2026-12-20", end: "2027-12-19" })] };
  assert.deepEqual(seatFeeOfMonth(b, "2026-12", 10), { fee_cny: 1000, days: 31, total: 31 });
  assert.deepEqual(seatFeeOfMonth(b, "2027-12", 10), { fee_cny: 612.9, days: 19, total: 31 });
  b.contracts[1]!.seat_price_year_cny = 2400;
  assert.equal(seatFeeOfMonth(b, "2026-12", 10).fee_cny, 1387.1);
});

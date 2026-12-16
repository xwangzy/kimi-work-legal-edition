/**
 * 合同、结算单与用量返还（V55 04 §11.4，D5）。
 *
 * - 合同挂在租户记录的 `billing`（普通对象，随整份状态落盘；旧版本原样读回、写回、不使用）。没有合同的租户行为与以前完全一样。
 * - 团队额度 = 席位 × 每席含额度，全员共用；每名成员的缺省上限是每席额度的 member_multiple 倍；
 *   合计超出的照常用，按季（或按月）结算加量；合同约定 stop、或律所自己把上限设成 100%，用到 100% 就停。
 * - 这里只有规则与计算，不碰 HTTP、会话与审计。价格一律来自合同，代码里没有任何价格。
 * - 没有支付通道：只做到出结算单、登记已开票与已收款（可以分次）、提前终止时登记应退与已退。
 */
import { randomBytes } from "node:crypto";
import { PlanError, type QuotaUnit } from "./billing.ts";

export const MIN_CONTRACT_SEATS = 3;
export const DEFAULT_MEMBER_MULTIPLE = 3;
export const DEFAULT_UPSTREAM_THRESHOLD_PCT = 10;
/** 连续两个月超出合计额度这么多，提示加席位（不单方面停用）。 */
export const SUGGEST_SEATS_OVER_PCT = 30;
/** 自动返还：请求须在这么多天之内；每人每期自动返还至多占每席额度的这么多，超过的交运营核对。 */
export const REFUND_WINDOW_DAYS = 7;
export const REFUND_AUTO_PCT = 10;

export interface ContractTerms {
  no: string;
  signed_on: string | null;
  /** 起止日（北京时间，含当日）。 */
  start: string;
  end: string;
  seats: number;
  /** 每席每年价格（元）；第二年起的单价写进合同才有（没写按原价）。 */
  seat_price_year_cny: number;
  next_year_seat_price_cny: number | null;
  settle: "month" | "quarter";
  overage: "settle" | "stop";
  /** 加量单价：每席每月含额度的 10% 一份，多少元。overage = settle 时必填。 */
  overage_per_10pct_cny: number | null;
  /** 每名成员的缺省上限 = 每席额度的几倍。 */
  member_multiple: number;
  /** 上游价格变动超过百分之几，下一个计费周期起调整每席额度。 */
  upstream_threshold_pct: number;
  note: string | null;
}
/** 上游价格基准：index = 按固定的 token 组成算出的单价指数（微元 / 百万 token）。from = 从哪一刻起用这个基准。 */
export interface UpstreamBase {
  from: string;
  model: string | null;
  index: number | null;
  price_version: number;
  at: string;
  by: string;
  note: string | null;
}
export interface ContractRecord extends ContractTerms {
  id: string;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
  bases: UpstreamBase[];
  /** 合同期内加过的席位（出补差结算单的依据）。 */
  seat_adds: { id: string; on: string; from: number; to: number; by: string }[];
  /** 提前终止：end 已改成终止日，原止日留在这里。 */
  ended?: ContractEnd;
}
/** 登记错了撤掉的一笔收款、退款、发票：原样留底，连同谁撤的、为什么。 */
export interface Undone {
  what: "payment" | "refund" | "invoice" | "credit_note";
  entry: Record<string, unknown>;
  at: string;
  by: string;
  reason: string;
}
/** 一笔钱的登记。id 由登记的人那一边生成：同一次登记重发（网络断了再点）只记一笔。 */
export interface MoneyEntry {
  id: string;
  on: string;
  amount_cny: number;
  at: string;
  by: string;
}
export interface ContractEnd {
  on: string;
  original_end: string;
  reason: string;
  /** 约定退给客户多少（0 = 不退）。 */
  refund_due_cny: number;
  refunds: MoneyEntry[];
  /** 为退款开出的红字发票（客户已收齐、原发票已开的，退多少冲多少）。 */
  credit_notes?: (MoneyEntry & { no: string })[];
  undone?: Undone[];
  /** 登记终止时一并把服务截到终止日的，原来到哪天（撤回时还原）。 */
  service_until_was: string | null;
  at: string;
  by: string;
}
export type StatementKind = "seats" | "seat_add" | "overage";
export interface StatementLine {
  what: string;
  qty: number;
  unit: string;
  price_cny: number | null;
  amount_cny: number;
}
export interface StatementMonth {
  month: string;
  /** 已用占合计额度的比例（已扣返还）；over = 超出的份数（负数 = 没用满，可在季度内互抵）。 */
  used_ratio: number | null;
  over_packs: number;
  boost_pct: number;
  /** 没有当期记录、按现在的席位与套餐补算的月份。 */
  estimated?: true;
}
export interface Statement {
  id: string;
  no: string;
  key: string;
  kind: StatementKind;
  contract_id: string;
  contract_no: string;
  title: string;
  from: string;
  to: string;
  lines: StatementLine[];
  months: StatementMonth[];
  amount_cny: number;
  issued_at: string;
  issued_by: string;
  /** replaces = 应收改了之后重开的，原来那张的号码；amount_cny = 按多少钱开的。 */
  invoice: { no: string; on: string; at: string; by: string; amount_cny: number; replaces?: string } | null;
  /** 收齐时写：on = 最后一笔到账日，amount_cny = 合计。 */
  payment: { on: string; amount_cny: number; at: string; by: string } | null;
  /** 分次到账的每一笔（一次收齐的也记一笔）。 */
  received?: MoneyEntry[];
  undone?: Undone[];
  /** 合同提前终止、没收齐的：应收改成按实际天数算的数。 */
  adjusted?: { amount_cny: number; at: string };
  void: { at: string; by: string; reason: string } | null;
}
export interface RefundRecord {
  id: string;
  uid: string;
  /** 谁报的：电脑编号，或 ops:<人员编号>。 */
  from: string;
  reason: string;
  requested_at: string;
  received_at: string;
  period_key: string;
  tokens: number;
  value_micro: number;
  request_ids: string[];
  status: "done" | "pending" | "rejected";
  /** 没有自动返还的原因。 */
  why: "no_failure_seen" | "auto_limit" | null;
  decided_at: string | null;
  decided_by: string | null;
  note: string | null;
}
export interface BillingState {
  contracts: ContractRecord[];
  statements: Statement[];
  refunds: RefundRecord[];
  seq: number;
  /** 录错或不再续的合同：还没出过单就作废的，留底。 */
  cancelled?: (ContractRecord & { cancelled: { at: string; by: string; reason: string } })[];
}
export const emptyBilling = (): BillingState => ({ contracts: [], statements: [], refunds: [], seq: 0 });

const bad = (code: string, message: string, status = 400): never => {
  throw new PlanError(status, code, message);
};
const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const isDay = (x: unknown): x is string => typeof x === "string" && DAY_RE.test(x) && new Date(`${x}T00:00:00Z`).toISOString().slice(0, 10) === x;
const price = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1e8 && Math.abs(Math.round(x * 100) - x * 100) < 1e-6;
const text = (x: unknown, max: number): string | null => {
  if (x === undefined || x === null || x === "") return null;
  // eslint-disable-next-line no-control-regex
  if (typeof x !== "string" || x.trim().length > max || /[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(x)) return bad("text_invalid", `文字至多 ${max} 个字，不能有换行与控制字符`);
  return x.trim() || null;
};
const entryId = (x: unknown): string => (typeof x === "string" && /^[A-Za-z0-9-]{8,64}$/.test(x) ? x : bad("request_id_required", "缺少本次登记的编号：请刷新页面再试"));
const why = (x: unknown, message: string): string => text(x, 200) ?? bad("reason_required", message);
const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** 加 n 年（2 月 29 日落到不存在的年份时取 2 月 28 日）。 */
export const addYears = (day: string, n: number): string => {
  const y = Number(day.slice(0, 4)) + n;
  const s = `${y}${day.slice(4)}`;
  return isDay(s) ? s : `${y}-02-28`;
};
export const monthsBetween = (from: string, to: string): string[] => {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  for (let k = `${y}-${String(m).padStart(2, "0")}`; k <= to.slice(0, 7); k = `${y}-${String(m).padStart(2, "0")}`) {
    out.push(k);
    if (++m > 12) (m = 1), (y += 1);
  }
  return out;
};
export const lastDayOfMonth = (month: string): string => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

const TERM_KEYS = ["no", "signed_on", "start", "end", "seats", "seat_price_year_cny", "next_year_seat_price_cny", "settle", "overage", "overage_per_10pct_cny", "member_multiple", "upstream_threshold_pct", "note"] as const;
/** 校验合同条款（控制台录入）。不认识的字段不收。 */
export function validateTerms(raw: unknown, prev?: ContractTerms): ContractTerms {
  const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : bad("contract_invalid", "合同内容不合法")) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!(TERM_KEYS as readonly string[]).includes(k)) bad("contract_field_unknown", `不认识的字段：${k.slice(0, 40)}`);
  const v = { ...(prev ?? {}), ...b } as Record<string, unknown>;
  const no = text(v.no, 60) ?? bad("contract_no_invalid", "请填合同编号（至多 60 个字）");
  if (!isDay(v.start) || !isDay(v.end) || v.end <= v.start) bad("contract_dates_invalid", "请填合同起止日，止日须晚于起日");
  if ((v.end as string) > addYears(v.start as string, 5)) bad("contract_dates_invalid", "合同期至多 5 年");
  if (v.signed_on !== null && v.signed_on !== undefined && !isDay(v.signed_on)) bad("contract_dates_invalid", "签订日不合法");
  if (!(Number.isSafeInteger(v.seats) && (v.seats as number) >= MIN_CONTRACT_SEATS && (v.seats as number) <= 100_000)) bad("contract_seats_invalid", `席位须为不少于 ${MIN_CONTRACT_SEATS} 的整数`);
  if (!price(v.seat_price_year_cny) || v.seat_price_year_cny <= 0) bad("contract_price_invalid", "请填每席每年价格（元，至多两位小数）");
  if (!(v.next_year_seat_price_cny === null || v.next_year_seat_price_cny === undefined || price(v.next_year_seat_price_cny))) bad("contract_price_invalid", "第二年单价不合法");
  if (v.settle !== "month" && v.settle !== "quarter") bad("contract_settle_invalid", "结算周期须为按月或按季");
  if (v.overage !== "settle" && v.overage !== "stop") bad("contract_overage_invalid", "超出的处理须为“继续用、到期结算”或“用到 100% 就停”");
  if (v.overage === "settle" ? !(price(v.overage_per_10pct_cny) && v.overage_per_10pct_cny > 0) : !(v.overage_per_10pct_cny === null || v.overage_per_10pct_cny === undefined || price(v.overage_per_10pct_cny))) bad("contract_overage_price_invalid", "超出继续用的合同，须填加量单价（每席含额度的 10% 多少元）");
  const mm = v.member_multiple ?? DEFAULT_MEMBER_MULTIPLE;
  if (!(Number.isSafeInteger(mm) && (mm as number) >= 1 && (mm as number) <= 20)) bad("contract_multiple_invalid", "每人上限须为每席额度的 1–20 倍");
  const th = v.upstream_threshold_pct ?? DEFAULT_UPSTREAM_THRESHOLD_PCT;
  if (!(Number.isSafeInteger(th) && (th as number) >= 1 && (th as number) <= 100)) bad("contract_threshold_invalid", "上游调价的触发比例须为 1–100 的整数百分比");
  return {
    no: no as string,
    signed_on: (v.signed_on as string | null | undefined) ?? null,
    start: v.start as string,
    end: v.end as string,
    seats: v.seats as number,
    seat_price_year_cny: v.seat_price_year_cny as number,
    next_year_seat_price_cny: (v.next_year_seat_price_cny as number | null | undefined) ?? null,
    settle: v.settle as ContractTerms["settle"],
    overage: v.overage as ContractTerms["overage"],
    overage_per_10pct_cny: (v.overage_per_10pct_cny as number | null | undefined) ?? null,
    member_multiple: mm as number,
    upstream_threshold_pct: th as number,
    note: text(v.note, 200),
  };
}

/** 某一天生效的合同（起止日都含当日）；没有 = null。 */
export const contractOn = (b: BillingState | undefined, day: string): ContractRecord | null => b?.contracts.find((c) => c.start <= day && day <= c.end) ?? null;
/** 一期结束时按哪份合同算额度：那天有生效的就用它；月中到期或终止的，用当月最后生效的那份（按它最后一天的口径）。 */
export const contractAtClose = (b: BillingState | undefined, day: string): { contract: ContractRecord; day: string } | null => {
  const on = contractOn(b, day);
  if (on) return { contract: on, day };
  const c = contractOfMonth(b, day.slice(0, 7));
  return c && c.end < day ? { contract: c, day: c.end } : null;
};
/** 某个自然月归哪份合同：月内任何一天在合同期里即归它；两份都沾边的归起日更晚的（续签后的新合同）。 */
export const contractOfMonth = (b: BillingState | undefined, month: string): ContractRecord | null => {
  const last = lastDayOfMonth(month);
  return [...(b?.contracts ?? [])].filter((c) => c.start <= last && c.end >= `${month}-01`).sort((x, y) => (x.start < y.start ? 1 : -1))[0] ?? null;
};

// ─── 上游价格变动 ───

/**
 * 价格指数：固定的 token 组成（线上账本 607 行实测：未命中 687 万、命中 5,362 万、输出 148 万，与 B62_CNY_PER_MTOK 同一来源）乘当前售价，折成每百万 token 多少微元。
 * 任何一档没有价（未定价）= null：不触发、不调整。
 */
export const INDEX_MIX = Object.freeze({ uncached: 687, cached: 5362, output: 148 });
export function priceIndex(sale: { input: number | null; cached_input: number | null; output: number | null } | null | undefined): number | null {
  if (!sale || sale.input === null || sale.output === null) return null;
  const c = sale.cached_input ?? sale.input;
  const sum = INDEX_MIX.uncached + INDEX_MIX.cached + INDEX_MIX.output;
  const v = (INDEX_MIX.uncached * sale.input + INDEX_MIX.cached * c + INDEX_MIX.output * sale.output) / sum;
  return v > 0 ? Math.round(v * 1_000_000) : null;
}
export const baseAt = (c: ContractRecord, t: number): UpstreamBase | null => [...c.bases].filter((x) => Date.parse(x.from) <= t).at(-1) ?? null;
/**
 * 每席额度的系数。金额套餐：额度按售价扣，售价涨了同样的额度能做的事就少——没到约定的调整时点之前由我方补足（系数 = 现价 / 基准，只补不减）；
 * 到了下一个计费周期换成新基准，系数回到 1，律所买到的就是新价格下的同一笔金额额度。tokens 套餐：额度是 token 数，换基准后按比例减少或增加。
 */
export function upstreamFactor(c: ContractRecord, unit: QuotaUnit, indexNow: number | null, t: number): number {
  const b = baseAt(c, t);
  if (!b?.index) return 1;
  if (unit === "cny") return indexNow ? Math.max(1, indexNow / b.index) : 1;
  const first = c.bases[0]!.index;
  return first ? first / b.index : 1;
}
/** 现价比当前基准变动了百分之几（有符号，一位小数）；算不出 = null。 */
export function upstreamChange(c: ContractRecord, indexNow: number | null, t: number): { pct: number | null; over: boolean; scheduled: UpstreamBase | null } {
  const scheduled = c.bases.find((x) => Date.parse(x.from) > t) ?? null;
  const ref = scheduled ?? baseAt(c, t);
  const pct = ref?.index && indexNow ? Math.round((indexNow / ref.index - 1) * 1000) / 10 : null;
  return { pct, over: pct !== null && Math.abs(pct) > c.upstream_threshold_pct, scheduled };
}

// ─── 待出的结算单 ───

export interface MonthUse {
  month: string;
  /** 已用（内部单位，已扣返还）、合计额度（含加量）、每席额度、加量百分比、席位。 */
  used: number;
  total: number;
  seat_units: number;
  boost_pct: number;
  seats: number;
  estimated?: true;
}
export interface DueItem {
  key: string;
  kind: StatementKind;
  contract_id: string;
  contract_no: string;
  title: string;
  from: string;
  to: string;
  lines: StatementLine[];
  months: StatementMonth[];
  amount_cny: number;
}
/** 第 y 年（从 0 起）每席的年费；第二年起有约定的按约定。 */
export const seatPriceOfYear = (c: ContractTerms, y: number): number => (y === 0 ? c.seat_price_year_cny : (c.next_year_seat_price_cny ?? c.seat_price_year_cny));
/** 这个自然月里有几天在合同期内、全月几天（月中起、到期或提前终止的月份，席位费按天折算）。 */
export const contractDaysIn = (c: Pick<ContractTerms, "start" | "end">, month: string): { days: number; total: number } => {
  const last = lastDayOfMonth(month);
  const from = c.start > `${month}-01` ? c.start : `${month}-01`;
  const to = c.end < last ? c.end : last;
  return { days: Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1), total: Number(last.slice(8)) };
};
/** 这个自然月的席位费（元）：月中续签、终止的，几份合同各按自己的天数折算后相加；空档的日子不计。 */
export const seatFeeOfMonth = (b: BillingState | undefined, month: string, seats: number): { fee_cny: number; days: number; total: number } => {
  let fee = 0;
  let days = 0;
  for (const c of b?.contracts ?? []) {
    const d = contractDaysIn(c, month);
    fee += (seatPriceOfYear(c, contractYearOf(c, month)) / 12) * seats * (d.days / d.total);
    days += d.days;
  }
  return { fee_cny: r2(fee), days, total: Number(lastDayOfMonth(month).slice(8)) };
};
/** 某个自然月落在合同的第几年（从 0 起；按月末那天算，到期当月按到期日算）。 */
export const contractYearOf = (c: ContractTerms, month: string): number => {
  const day = ((e) => (e < c.end ? e : c.end))(lastDayOfMonth(month));
  let y = 0;
  while (addYears(c.start, y + 1) <= day) y++;
  return y;
};
const overPacks = (m: MonthUse): number => (m.seat_units > 0 ? (m.used - m.total) / (m.seat_units / 10) : 0);

/** 结算周期：合同起始月起，按季 = 每 3 个自然月一组，按月 = 每月一组；最后一组可以不满。 */
export function settleGroups(c: ContractTerms, owns: (month: string) => boolean): string[][] {
  const ms = monthsBetween(c.start, c.end).filter(owns);
  const n = c.settle === "quarter" ? 3 : 1;
  const out: string[][] = [];
  for (let i = 0; i < ms.length; i += n) out.push(ms.slice(i, i + n));
  return out;
}
/** 一组月份的加量结算：季度内互抵，净超出向上取整到份；另加本组内登记的加购。 */
export function overageOf(c: ContractTerms, uses: readonly MonthUse[]): { lines: StatementLine[]; months: StatementMonth[]; amount_cny: number; net_packs: number } {
  // 合同没写加量单价（约定用完就停的）：加购的份数照列、单价空着，不当 0 元——补上单价之前不能出单
  const p = c.overage_per_10pct_cny;
  const cost = (n: number): number => r2(n * (p ?? 0));
  const months = uses.map((m) => ({ month: m.month, used_ratio: m.total > 0 ? Math.round((m.used / m.total) * 10_000) / 10_000 : null, over_packs: Math.round(overPacks(m) * 100) / 100, boost_pct: m.boost_pct, ...(m.estimated ? { estimated: true as const } : {}) }));
  const raw = uses.reduce((s, m) => s + overPacks(m), 0);
  // 万分之一以内的尾差不进位
  const net = c.overage === "settle" ? Math.max(0, Math.ceil(raw - 1e-4)) : 0;
  const lines: StatementLine[] = [];
  if (net > 0) lines.push({ what: "超出额度", qty: net, unit: "份（一份 = 一个席位一个月额度的 10%）", price_cny: p, amount_cny: cost(net) });
  for (const m of uses) if (m.boost_pct > 0) lines.push({ what: `${m.month} 加购额度 ${m.boost_pct}%`, qty: r2((m.boost_pct / 10) * m.seats), unit: "份", price_cny: p, amount_cny: cost((m.boost_pct / 10) * m.seats) });
  return { lines, months, amount_cny: r2(lines.reduce((s, l) => s + l.amount_cny, 0)), net_packs: net };
}
/** 现在能出、还没出的结算单。作废的不算出过（可以重出）。 */
export function dueItems(b: BillingState, today: string, useOf: (month: string) => MonthUse): DueItem[] {
  const live = b.statements.filter((s) => !s.void);
  const issued = new Set(live.map((s) => s.key));
  const out: DueItem[] = [];
  for (const c of b.contracts) {
    const head = { contract_id: c.id, contract_no: c.no };
    for (let y = 0; ; y++) {
      const from = addYears(c.start, y);
      if (from > c.end || from > today) break;
      const to = ((e) => (e < c.end ? e : c.end))(addDays(addYears(c.start, y + 1), -1));
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
      const full = (Date.parse(addYears(c.start, y + 1)) - Date.parse(from)) / 86_400_000;
      const p = seatPriceOfYear(c, y);
      // 这一年开始时的席位：之后加的席位各自出补差。已出过年费的，以那份单子上的席位为准——出单当天（包括起算日、周年日）再加的也要补
      const billed = live.find((s) => s.key === `${c.id}:seats:${y + 1}`)?.lines[0]?.qty ?? null;
      const addKey = (a: { id: string }): string => `${c.id}:add:${a.id}:${y + 1}`;
      const seats = c.seat_adds.filter((a) => a.on > from || issued.has(addKey(a))).reduce((s, a) => s - (a.to - a.from), c.seats);
      const part = days >= full ? 1 : days / full;
      const line: StatementLine = { what: `第 ${y + 1} 年席位费${part < 1 ? `（${days} 天）` : ""}`, qty: seats, unit: "席", price_cny: r2(p * part), amount_cny: r2(seats * p * part) };
      out.push({ key: `${c.id}:seats:${y + 1}`, kind: "seats", ...head, title: `${c.no} 第 ${y + 1} 年席位费`, from, to, lines: [line], months: [], amount_cny: line.amount_cny });
      for (const a of c.seat_adds.filter((x) => (x.on > from || (x.on === from && billed !== null && x.to > billed)) && x.on <= to && x.on <= today)) {
        const left = (Date.parse(to) - Date.parse(a.on)) / 86_400_000 + 1;
        const l: StatementLine = { what: `新增 ${a.to - a.from} 席（${a.on} 起，${left} 天）`, qty: a.to - a.from, unit: "席", price_cny: r2((p * left) / full), amount_cny: r2(((a.to - a.from) * p * left) / full) };
        out.push({ key: addKey(a), kind: "seat_add", ...head, title: `${c.no} 新增席位费`, from: a.on, to, lines: [l], months: [], amount_cny: l.amount_cny });
      }
    }
    for (const g of settleGroups(c, (m) => contractOfMonth(b, m)?.id === c.id)) {
      if (lastDayOfMonth(g.at(-1)!) >= today) break;
      const o = overageOf(c, g.map(useOf));
      out.push({ key: `${c.id}:use:${g[0]}`, kind: "overage", ...head, title: `${c.no} ${g[0]}${g.length > 1 ? ` 至 ${g.at(-1)}` : ""} 用量结算`, from: `${g[0]}-01`, to: lastDayOfMonth(g.at(-1)!), lines: o.lines, months: o.months, amount_cny: o.amount_cny });
    }
  }
  return out.filter((x) => !issued.has(x.key)).sort((x, y) => (x.to < y.to ? -1 : 1));
}
export function issueStatement(b: BillingState, item: DueItem, by: string, at: string): Statement {
  b.seq += 1;
  const s: Statement = { id: `stm_${randomBytes(12).toString("base64url")}`, no: `JS-${at.slice(0, 7).replace("-", "")}-${String(b.seq).padStart(4, "0")}`, ...item, issued_at: at, issued_by: by, invoice: null, payment: null, void: null };
  b.statements.unshift(s);
  return s;
}
export type StatementStatus = "issued" | "invoiced" | "partial" | "paid" | "void" | "none_due";
export const STATEMENT_STATUSES: readonly StatementStatus[] = ["issued", "invoiced", "partial", "paid", "void", "none_due"];
export const payableOf = (s: Statement): number => s.adjusted?.amount_cny ?? s.amount_cny;
export const receivedOf = (s: Statement): number => (s.received?.length ? r2(s.received.reduce((n, x) => n + x.amount_cny, 0)) : (s.payment?.amount_cny ?? 0));
/** 还差多少没收（作废的为 0）。 */
export const owedOf = (s: Statement): number => (s.void || s.payment ? 0 : r2(Math.max(0, payableOf(s) - receivedOf(s))));
/** 金额为 0 的不用开票收款。 */
export const statementStatus = (s: Statement): StatementStatus => (s.void ? "void" : s.payment ? "paid" : payableOf(s) === 0 ? "none_due" : receivedOf(s) > 0 ? "partial" : s.invoice ? "invoiced" : "issued");
/** 发票金额与现在的应收对不上（提前终止改了应收，或撤回了终止）：要重开。 */
export const invoiceStale = (s: Statement): boolean => !s.void && !!s.invoice && payableOf(s) > 0 && s.invoice.amount_cny !== payableOf(s);
export function statementAct(b: BillingState, id: string, what: "invoice" | "payment" | "void", raw: Record<string, unknown>, by: string, at: string, today: string): Statement {
  const s = b.statements.find((x) => x.id === id) ?? bad("statement_unknown", "没有这份结算单", 404);
  const x = s as Statement;
  if (x.void) bad("statement_void", "这份结算单已作废", 409);
  if (what === "void") {
    if (x.payment || receivedOf(x) > 0) bad("statement_paid", "收过款的结算单不能作废。合同提前终止的，请在合同里登记终止与退款", 409);
    x.void = { at, by, reason: text(raw.reason, 200) ?? bad("reason_required", "请写作废的原因") };
    return x;
  }
  if (payableOf(x) === 0) bad("statement_zero", "金额为 0，不用开票和收款", 409);
  if (!isDay(raw.on) || raw.on > today) bad("date_invalid", what === "invoice" ? "请填开票日期（不能晚于今天）" : "请填收款日期（不能晚于今天）");
  if (what === "invoice") {
    const old = x.invoice;
    if (old && !invoiceStale(x)) bad("statement_invoiced", "已登记过开票：号码或日期登错的，先撤掉再登记", 409);
    x.invoice = { ...(old ? { replaces: old.no } : {}), no: text(raw.no, 60) ?? bad("invoice_no_required", "请填发票号码"), on: raw.on as string, at, by, amount_cny: payableOf(x) };
  } else {
    const eid = entryId(raw.request_id);
    if (x.received?.some((e) => e.id === eid)) return x;
    if (x.payment) bad("statement_paid", "已登记过收款", 409);
    if (!price(raw.amount_cny) || raw.amount_cny <= 0) bad("amount_invalid", "请填实收金额（元，至多两位小数）");
    const left = owedOf(x);
    const got = r2(raw.amount_cny as number);
    if (got > left) bad("amount_mismatch", `实收超过还没收的 ${left} 元：请核对；金额确有变化的，作废后重出`, 409);
    (x.received ??= []).push({ id: eid, on: raw.on as string, amount_cny: got, at, by });
    if (got === left) x.payment = { on: raw.on as string, amount_cny: receivedOf(x), at, by };
  }
  return x;
}
/** 撤掉登记错的一笔收款或开票：留底写原因；收款撤掉后这份单子回到没收齐。 */
export function undoStatementEntry(b: BillingState, id: string, raw: Record<string, unknown>, by: string, at: string): { statement: Statement; undone: Undone } {
  const s = (b.statements.find((x) => x.id === id) ?? bad("statement_unknown", "没有这份结算单", 404)) as Statement;
  if (s.void) bad("statement_void", "这份结算单已作废", 409);
  const reason = why(raw.reason, "请写撤掉的原因");
  let u: Undone;
  if (raw.entry === "invoice") {
    if (!s.invoice) bad("entry_unknown", "这份结算单没有登记过开票", 404);
    u = { what: "invoice", entry: { ...s.invoice }, at, by, reason };
    s.invoice = null;
  } else {
    const e = (s.received?.find((x) => x.id === raw.entry) ?? bad("entry_unknown", "没有这一笔收款", 404)) as MoneyEntry;
    // 终止时应退多少是按那时的已收算的：先撤回终止，再动之前的收款
    const ended = b.contracts.find((c) => c.id === s.contract_id)?.ended;
    if (ended && s.kind !== "overage" && e.at <= ended.at) bad("contract_ended", "这份合同已登记提前终止，应退金额是按这笔收款算的：请先撤回终止，再撤这笔", 409);
    u = { what: "payment", entry: { ...e }, at, by, reason };
    s.received = s.received!.filter((x) => x !== e);
    s.payment = null;
  }
  (s.undone ??= []).push(u);
  return { statement: s, undone: u };
}

// ─── 提前终止 ───

const daysIn = (from: string, to: string): number => Math.max(0, (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1);
export interface EndPreview {
  on: string;
  /** 每份跨过终止日的席位费：按实际天数该收多少、已收多少。 */
  rows: { statement_id: string; no: string; title: string; amount_cny: number; earned_cny: number; received_cny: number; days: number; total_days: number }[];
  /** 已收超过实际天数的部分合计：默认的应退数。 */
  refund_cny: number;
  /** 按实际天数算还差的合计。 */
  owed_cny: number;
  received_cny: number;
  /** 已出的用量单里，终止日落在结算期中间的：里面可能含终止日之后的用量，要人核对。 */
  straddle: { no: string; title: string; amount_cny: number; paid: boolean }[];
}
/** 到 on 这天（含当日）终止：已出的席位费按实际天数各该收多少。只算，不改。 */
export function previewEnd(b: BillingState, c: ContractRecord, on: string): EndPreview {
  const mine = b.statements.filter((s) => s.contract_id === c.id && !s.void && s.kind !== "overage");
  const rows = mine
    .filter((s) => s.to > on)
    .map((s) => {
      const total = daysIn(s.from, s.to);
      const days = Math.min(total, daysIn(s.from, on));
      return { statement_id: s.id, no: s.no, title: s.title, amount_cny: s.amount_cny, earned_cny: r2((s.amount_cny * days) / total), received_cny: receivedOf(s), days, total_days: total };
    });
  const sum = (f: (x: (typeof rows)[number]) => number): number => r2(rows.reduce((n, x) => n + f(x), 0));
  return { on, rows, refund_cny: sum((x) => Math.max(0, x.received_cny - x.earned_cny)), owed_cny: sum((x) => Math.max(0, x.earned_cny - x.received_cny)), received_cny: r2(mine.reduce((n, s) => n + receivedOf(s), 0)), straddle: b.statements.filter((s) => s.contract_id === c.id && !s.void && s.kind === "overage" && s.from <= on && s.to > on).map((s) => ({ no: s.no, title: s.title, amount_cny: s.amount_cny, paid: receivedOf(s) > 0 })) };
}
/**
 * 提前终止：止日改成终止日，之后的席位费与用量结算按新止日出；已出、没收齐的席位费改成按实际天数应收。
 * 已收齐的单子不改（发票已开），多收的登记为应退，退了款再逐笔登记。
 */
export function endContract(b: BillingState, c: ContractRecord, raw: Record<string, unknown>, by: string, at: string, today: string): ContractRecord {
  if (c.ended) bad("contract_ended", "这份合同已经登记过终止", 409);
  if (c.start > today) bad("contract_not_started", "这份合同还没有生效：不再履行的，直接作废", 409);
  // 谈妥在前、登记在后是常事：可以写已经过去的日子
  if (!isDay(raw.on) || raw.on < c.start || raw.on >= c.end) bad("date_invalid", `终止日（最后一天）须在 ${c.start} 到 ${c.end} 的前一天之间`);
  const on = raw.on as string;
  const late = b.statements.find((s) => s.contract_id === c.id && !s.void && s.kind === "overage" && s.from > on);
  if (late) bad("contract_billed", `${late.no}（${late.title}）结的是终止日之后的用量：请先作废它，或把终止日往后写`, 409);
  const reason = text(raw.reason, 200) ?? bad("reason_required", "请写终止的原因");
  const p = previewEnd(b, c, on);
  if (!price(raw.refund_cny)) bad("amount_invalid", "请填应退金额（元，至多两位小数；不退填 0）");
  const refund = r2(raw.refund_cny as number);
  if (refund > p.received_cny) bad("amount_mismatch", `应退不能超过已收的 ${p.received_cny} 元`, 409);
  // 没收齐的单子：双方另谈了一个数的按谈的数（不低于已收、不高于原额），没谈的按实际天数
  const agreed = new Map<string, number>();
  if (raw.payable !== undefined) {
    if (!Array.isArray(raw.payable)) bad("amount_invalid", "约定应收不合法");
    for (const x of raw.payable as { statement_id?: unknown; amount_cny?: unknown }[]) {
      const row = p.rows.find((y) => y.statement_id === x?.statement_id && !b.statements.find((s) => s.id === y.statement_id)!.payment);
      if (!row) bad("statement_unknown", "约定应收只能写在跨过终止日、还没收齐的结算单上", 409);
      if (!price(x.amount_cny) || x.amount_cny < row!.received_cny || x.amount_cny > row!.amount_cny) bad("amount_invalid", `${row!.no} 的约定应收须在已收的 ${row!.received_cny} 元到原来的 ${row!.amount_cny} 元之间`);
      agreed.set(row!.statement_id, r2(x.amount_cny as number));
    }
  }
  for (const row of p.rows) {
    const s = b.statements.find((x) => x.id === row.statement_id)!;
    if (s.payment) continue;
    s.adjusted = { amount_cny: agreed.get(row.statement_id) ?? Math.max(row.earned_cny, row.received_cny), at };
    const last = s.received?.at(-1);
    if (last && s.adjusted.amount_cny === row.received_cny) s.payment = { on: last.on, amount_cny: row.received_cny, at, by };
  }
  c.ended = { on, original_end: c.end, reason: reason as string, refund_due_cny: refund, refunds: [], service_until_was: null, at, by };
  Object.assign(c, { end: on, updated_at: at, updated_by: by });
  return c;
}
/** 登记错了：还没退款、之后没有出过单或收过款的，可以撤回。 */
export function undoEnd(b: BillingState, c: ContractRecord, by: string, at: string): ContractEnd {
  const e = c.ended ?? bad("contract_not_ended", "这份合同没有登记过终止", 409);
  const x = e as ContractEnd;
  const mine = b.statements.filter((s) => s.contract_id === c.id);
  if (x.refunds.length) bad("contract_end_fixed", "已经登记过退款，不能撤回终止：登记错的，先撤掉那笔退款", 409);
  if (x.credit_notes?.length) bad("contract_end_fixed", "已经登记过红字发票，不能撤回终止：登记错的，先撤掉那张", 409);
  // 终止之后照例会出末期用量单：作废了它就能撤回（撤回后按原来的期限重出），不把更正的路堵死
  const after = mine.find((s) => !s.void && (s.issued_at > x.at || (s.received ?? []).some((r) => r.at > x.at)));
  if (after) bad("contract_end_fixed", `登记终止之后，${after.no}（${after.title}）又${after.issued_at > x.at ? "出过单" : "收过款"}：${receivedOf(after) > 0 ? "先撤掉那笔收款" : "先作废它"}，再撤回终止`, 409);
  if (b.contracts.some((o) => o.id !== c.id && o.start <= x.original_end && o.end >= c.start)) bad("contract_overlap", "终止之后已经录了新的合同，撤回会重叠：请先改新合同的起日", 409);
  for (const s of mine)
    if (s.adjusted?.at === x.at) {
      delete s.adjusted;
      if (s.payment?.at === x.at) s.payment = null;
    }
  delete c.ended;
  Object.assign(c, { end: x.original_end, updated_at: at, updated_by: by });
  return x;
}
/** 退款在线下办，办完回来登记；可以分次，合计不超过应退数。 */
export function addRefund(c: ContractRecord, raw: Record<string, unknown>, by: string, at: string, today: string): ContractEnd {
  const e = (c.ended ?? bad("contract_not_ended", "这份合同没有登记过终止", 409)) as ContractEnd;
  if (!isDay(raw.on) || raw.on > today) bad("date_invalid", "请填退款日期（不能晚于今天）");
  if (!price(raw.amount_cny) || raw.amount_cny <= 0) bad("amount_invalid", "请填退款金额（元，至多两位小数）");
  const id = entryId(raw.request_id);
  if (e.refunds.some((x) => x.id === id)) return e;
  const left = refundLeft(e);
  const n = r2(raw.amount_cny as number);
  if (n > left) bad("amount_mismatch", `超过还没退的 ${left} 元`, 409);
  e.refunds.push({ id, on: raw.on as string, amount_cny: n, at, by });
  return e;
}
/** 为退款开的红字发票：退多少冲多少；开了票、谈妥不收的（waived），原票也要冲。 */
export function addCreditNote(c: ContractRecord, raw: Record<string, unknown>, by: string, at: string, today: string, waived = 0): ContractEnd {
  const e = (c.ended ?? bad("contract_not_ended", "这份合同没有登记过终止", 409)) as ContractEnd;
  const id = entryId(raw.request_id);
  if (e.credit_notes?.some((x) => x.id === id)) return e;
  if (!isDay(raw.on) || raw.on > today) bad("date_invalid", "请填红字发票的开票日期（不能晚于今天）");
  if (!price(raw.amount_cny) || raw.amount_cny <= 0) bad("amount_invalid", "请填红字发票金额（元，写正数，至多两位小数）");
  const n = r2(raw.amount_cny as number);
  if (n > creditLeft(e, waived)) bad("amount_mismatch", `超过还没冲的 ${creditLeft(e, waived)} 元`, 409);
  (e.credit_notes ??= []).push({ id, no: text(raw.no, 60) ?? bad("invoice_no_required", "请填红字发票号码"), on: raw.on as string, amount_cny: n, at, by });
  return e;
}
/** 撤掉登记错的一笔退款或一张红字发票。 */
export function undoEndEntry(c: ContractRecord, raw: Record<string, unknown>, by: string, at: string): Undone {
  const e = (c.ended ?? bad("contract_not_ended", "这份合同没有登记过终止", 409)) as ContractEnd;
  const reason = why(raw.reason, "请写撤掉的原因");
  const what: Undone["what"] = e.refunds.some((x) => x.id === raw.entry) ? "refund" : e.credit_notes?.some((x) => x.id === raw.entry) ? "credit_note" : bad("entry_unknown", "没有这一笔登记", 404);
  const list: MoneyEntry[] = what === "refund" ? e.refunds : e.credit_notes!;
  const at0 = list.findIndex((x) => x.id === raw.entry);
  const u: Undone = { what, entry: { ...list[at0]! }, at, by, reason };
  list.splice(at0, 1);
  (e.undone ??= []).push(u);
  return u;
}
/** 作废一份录错的、或不再续的合同：没出过单，且没生效或刚在本月生效（还没有按它结过任何一个月）。 */
export function cancelContract(b: BillingState, c: ContractRecord, raw: Record<string, unknown>, by: string, at: string, today: string): ContractRecord {
  if (c.ended) bad("contract_ended", "这份合同已登记提前终止", 409);
  if (b.statements.some((s) => s.contract_id === c.id && !s.void)) bad("contract_billed", "已经按这份合同出过结算单：请先作废结算单，或登记提前终止", 409);
  if (c.start.slice(0, 7) < today.slice(0, 7)) bad("contract_started", "这份合同已经履行过，不能作废：请登记提前终止", 409);
  const reason = why(raw.reason, "请写作废的原因");
  b.contracts = b.contracts.filter((x) => x !== c);
  (b.cancelled ??= []).push({ ...c, cancelled: { at, by, reason } });
  return c;
}
export const refundLeft = (e: ContractEnd): number => r2(e.refund_due_cny - e.refunds.reduce((n, x) => n + x.amount_cny, 0));
/** 开了票、终止时谈妥不再收的结算单：原来那张票要整张冲掉。 */
export const waivedInvoices = (b: BillingState, c: ContractRecord): number => r2(b.statements.reduce((n, s) => n + (s.contract_id === c.id && !s.void && s.invoice && s.adjusted && payableOf(s) === 0 ? (s.invoice.amount_cny ?? s.amount_cny) : 0), 0));
export const creditLeft = (e: ContractEnd, waived = 0): number => r2(e.refund_due_cny + waived - (e.credit_notes ?? []).reduce((n, x) => n + x.amount_cny, 0));

/** 连续两个月超出合计额度 30% 以上：建议加几席（按这两个月里较少的那次超出算，宁少勿多）。 */
export function suggestSeats(uses: readonly MonthUse[]): { months: string[]; seats: number } | null {
  const last = uses.slice(-2);
  if (last.length < 2 || last.some((m) => m.estimated || m.total <= 0 || m.used / m.total < 1 + SUGGEST_SEATS_OVER_PCT / 100)) return null;
  return { months: last.map((m) => m.month), seats: Math.max(1, Math.ceil(Math.min(...last.map((m) => (m.used - m.total) / m.seat_units)))) };
}

// ─── 返还 ───

export const refundUnits = (r: Pick<RefundRecord, "tokens" | "value_micro">, unit: QuotaUnit): number => (unit === "tokens" ? r.tokens : r.value_micro);
export function refundedIn(b: BillingState | undefined, unit: QuotaUnit, period: string, uid?: string): number {
  let s = 0;
  for (const r of b?.refunds ?? []) if (r.status === "done" && r.period_key === period && (uid === undefined || r.uid === uid)) s += refundUnits(r, unit);
  return s;
}

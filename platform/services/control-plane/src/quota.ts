/**
 * 额度账本 v2（第 44 批，主文 §4.3；取代第 40 批的“内部单位 + 按席位累计回报”）。
 *
 * 第一性原理：律所买的是“每个席位每期一份 AI 额度”，律师关心的只是“这期用了多少、还剩多少、什么时候重置”——
 * 对外给百分比、剩余、单位与重置时间；分母是我方配置的额度（套餐每席位额度 × 席位 + 加量，或个人上限），来源写明。
 *
 * - 单位只有 tokens（上游 usage 原样）与 cny（价目表售价 × 实际 usage，内部微元）；已用量**一律从用量账本算**
 *   （usage-ledger.ts，按请求编号去重），这里只存额度配置、加量、上限与在途租约，不再另存一份累计数。
 * - 租约按席位领（网关键 tid|sid）：可发放 = min(租户余量, 上限余量, 频率窗口余量, 个人余量) − 各自的在途；
 *   余量不够这次请求所需（need）即 402——不会先放出去再超；超出的幅度至多是“实际 − 预占”。
 * - 回报带逐请求记录：控制面按价目版本重算、按请求编号去重、写账本，再记到对应租约的已用；重发安全。
 * - 统计周期按套餐（月 = 北京时间自然月；周 = 周一 0 点起）；加量跨期清零。
 * - 迁移（§4.6）：第 40 批的旧单位账本，本期已用冻结为比例 legacy_used_ratio，新账本从迁移时起计；历史月份只留比例。
 */
import { randomBytes } from "node:crypto";
import { periodBounds, seatQuotaUnits, unitOut, type PlanSpec, type QuotaUnit } from "./billing.ts";
import { usedIn, type UsageBook } from "./usage-ledger.ts";

export interface BoostRecord {
  at: string;
  pct: number;
  by: string | null;
}

export interface LeaseRecord {
  lease_id: string;
  holder: string;
  sid: string;
  uid: string | null;
  unit: QuotaUnit;
  units: number;
  granted_at: string;
  expires_at: string;
  used: number;
  closed_at: string | null;
  unreconciled: boolean;
  /** 第 56 批：额度收紧（改上限、换套餐、改套餐规模）时被控制面收回；网关下次回报时得知，丢掉本机的这份租约。 */
  revoked?: boolean;
}

export interface QuotaHistoryRow {
  period: string;
  used_ratio: number | null;
  legacy: boolean;
  unit: QuotaUnit | null;
  used: number | null;
  total: number | null;
  /**
   * 第 56 批（云端审计 1-A）：该期结束时的计费要素。原先历史月份的账单按“现在”的套餐、席位算，加量费恒为 0——
   * 11 月加过量、12 月换了套餐，再查 11 月账单就全不对。跨期时记下来，历史账单按它算；更早的历史行没有这些字段，账单标“按当前套餐估算”。
   */
  boost_pct?: number;
  plan_id?: string;
  plan_label?: string;
  seats?: number;
  seat_price_cny?: number | null;
  boost_price_factor?: number;
  /** V55 D5：这一期结束时的内部单位口径（合同结算用）：已用（含迁移前、已扣返还）、合计额度、每席额度。旧行没有。 */
  units?: { used: number; total: number; seat: number };
}

/** V55 第 8 项：成员之间调拨本期额度。units = 调拨那一刻定下的内部单位，之后不随套餐变；撤销后不再算。跨期清空。 */
export interface QuotaTransfer {
  id: string;
  from: string;
  to: string;
  pct: number;
  units: number;
  at: string;
  by: string;
  revoked_at: string | null;
  revoked_by: string | null;
}

export interface QuotaState {
  v: 2;
  cap_pct: number | null;
  cap_set_at: string | null;
  cap_set_by: string | null;
  period_key: string;
  period_from: string;
  period_to: string;
  boosts: BoostRecord[];
  /**
   * 迁移前的已用（只在 period_key 那一期有效）。第 44 批：旧单位的已用冻结为比例 used_ratio；第 62 批（额度改按金额）另记绝对量
   * used_units（内部单位，优先于比例：之后加量、改席位不改变这部分）与按成员的 members（成员个人上限用）。旧版代码只读 used_ratio。
   */
  legacy: { period_key: string; used_ratio: number; used_units?: number; members?: Record<string, number>; source?: string } | null;
  history: QuotaHistoryRow[];
  leases: Record<string, LeaseRecord>;
  /** 本期已发过的提醒（键：期:对象:阈值），跨期清空。 */
  alerts_sent: string[];
  /**
   * 最近一次因全所约束（上限、额度、频率窗口）领不到租约的那次请求（第 56 批）：视图据此如实显示“已暂停”。
   * 预占按“这次请求最多会用多少”算，所以还没到 100% 时请求就已经发不出了——原先视图要等已用 ≥ 上限才写暂停，
   * 律师看到的是“未暂停、却一直取不到回答”。约束放宽（改上限、加量、跨期、在途释放）后余量够那次请求了，暂停自动消失。
   */
  last_denied?: { by: "cap" | "allowance" | "burst"; need: number; at: string } | null;
  /** V55 第 8 项：本期的成员间调拨（旧版本原样读回、写回、不使用）。 */
  transfers?: QuotaTransfer[];
  /** V55 D5：谁在哪一天撞过个人上限（至多 1,000 条，跨期保留）。 */
  limit_hits?: { uid: string; day: string }[];
}

export class QuotaError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const LEASE_TTL_MS = 5 * 60_000;
export const LEASE_MAX_TTL_MS = 30 * 60_000;
export const LEASE_GRACE_MS = 30 * 60_000;
/**
 * 已关闭租约的保留期。未对账的（到期被控制面自行收回、网关还没报最终）留 7 天等迟到的回报；
 * 已对账的（网关报过最终，或被收回）留 1 天即可——它们只为“迟到回报记到哪份租约上”服务，过了保留期的回报照样入账本。
 * 第 56 批（云端审计 3-A）：租约全在整体快照里，每个请求都要全量序列化；本批网关会主动归还闲置租约，已关闭租约条数随之增加，
 * 一律留 7 天会让快照按周累积。
 */
export const LEASE_KEEP_MS = 7 * 24 * 3600_000;
export const LEASE_KEEP_RECONCILED_MS = 24 * 3600_000;
/** 单次租约上限（tokens：2,000 万；cny：2,000 元 = 20 亿微元）。 */
export const LEASE_MAX_UNITS: Record<QuotaUnit, number> = { tokens: 20_000_000, cny: 2_000_000_000 };
export const MAX_OPEN_LEASES = 256;
export const MAX_BOOST_PCT = 1000;
const HOLDER_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const SID_RE = /^[A-Za-z0-9_-]{1,120}$/;

/** 额度上下文：由控制面按租户当前套餐、席位、账号与账本组装。 */
export interface QuotaCtx {
  tid: string;
  plan: PlanSpec;
  seats: number;
  allowance_override: number | null;
  book: UsageBook;
  t: number;
  /** 成员（uid）的个人上限（内部单位；null = 不单设）。 */
  memberLimit: (uid: string) => number | null;
  /** V55 D5：有生效合同时才有。没有 = 以前的行为。 */
  contract?: {
    /** settle：合计用完照常用、到期结算；stop：用到 100% 就停。 */
    overage: "settle" | "stop";
    /** 没单设上限的成员：每席额度的几倍。 */
    member_multiple: number;
    /** 上游调价对每席额度的系数（contracts.ts upstreamFactor）。 */
    factor: number;
  } | null;
  /** V55 D5：本期已返还的用量（内部单位；uid 缺省 = 全所）。 */
  refunded?: (period: string, uid?: string) => number;
  /** 某一时刻生效的合同口径：跨期记历史时按旧期最后一刻算（合同可能恰好在月底到期）。 */
  contractAt?: (t: number) => QuotaCtx["contract"];
}

/** 每席额度（内部单位；含上游调价系数）。 */
export const seatUnits = (ctx: QuotaCtx): number => Math.round(seatQuotaUnits(ctx.plan) * (ctx.contract?.factor ?? 1));

export function emptyQuota(plan: PlanSpec, t: number): QuotaState {
  const b = periodBounds(plan.period, t);
  return { v: 2, cap_pct: null, cap_set_at: null, cap_set_by: null, period_key: b.key, period_from: b.fromDay, period_to: b.toDay, boosts: [], legacy: null, history: [], leases: {}, alerts_sent: [] };
}

/**
 * 读回旧状态：v2 原样；第 40 批（allowance / period_used 内部单位）→ 本期已用冻结为比例，历史只留比例，上限照旧，在途租约作废
 * （旧网关的租约协议已不再接受，网关随本批一并升级）。
 */
export function migrateQuota(raw: unknown, plan: PlanSpec, t: number): QuotaState {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  if (r.v === 2) return { ...emptyQuota(plan, t), ...r, leases: r.leases ?? {}, alerts_sent: r.alerts_sent ?? [], history: r.history ?? [], boosts: r.boosts ?? [] } as QuotaState;
  const q = emptyQuota(plan, t);
  if (r.cap_pct === null || (Number.isSafeInteger(r.cap_pct) && r.cap_pct >= 1 && r.cap_pct <= 100)) {
    q.cap_pct = r.cap_pct ?? null;
    q.cap_set_at = typeof r.cap_set_at === "string" ? r.cap_set_at : null;
    q.cap_set_by = typeof r.cap_set_by === "string" ? r.cap_set_by : null;
  }
  const oldTotal = (Number(r.allowance) || 0) + (Number(r.boost) || 0);
  if (typeof r.period === "string" && r.period === q.period_key && oldTotal > 0 && Number(r.period_used) > 0) q.legacy = { period_key: q.period_key, used_ratio: Math.min(1, Math.round((Number(r.period_used) / oldTotal) * 10_000) / 10_000) };
  if (Array.isArray(r.history))
    q.history = r.history.slice(-12).map((h: any) => ({ period: String(h.period), used_ratio: Number.isSafeInteger(h.total) && h.total > 0 ? Math.round(((Number(h.used) || 0) / h.total) * 10_000) / 10_000 : null, legacy: true, unit: null, used: null, total: null }));
  return q;
}

/** 本期加量的单位（按套餐额度的百分比）。 */
function allowanceOf(ctx: QuotaCtx): number {
  return ctx.allowance_override !== null ? ctx.allowance_override : ctx.seats * seatUnits(ctx);
}

/**
 * hard = 到这里才真停：合同约定超出继续用的，是合计额度 × 每人倍数（每个人都有自己的上限，合计也不该超过这个数——防止失控）；其余 = 合计额度。
 */
export function totalsOf(q: QuotaState, ctx: QuotaCtx): { allowance: number; boost: number; total: number; hard: number; cap: number | null; boost_pct: number } {
  const allowance = allowanceOf(ctx);
  const boost_pct = q.boosts.reduce((s, b) => s + b.pct, 0);
  const boost = Math.ceil((allowance * boost_pct) / 100);
  const total = allowance + boost;
  const hard = ctx.contract?.overage === "settle" ? total * Math.max(1, ctx.contract.member_multiple) : total;
  return { allowance, boost, total, hard, cap: q.cap_pct === null ? null : Math.floor((total * q.cap_pct) / 100), boost_pct };
}

/**
 * 已用比例，取到万分之一。第 75 批控制台第四轮 P2-C′：确有用量（n > 0）而四舍五入成 0 时回 0.0001——
 * 各处（客户详情、团队“我的”页、客户端额度条）都写“<0.1%”，不写“0%”“剩余 100%”。
 */
export function ratio(n: number, d: number): number {
  if (d <= 0) return n > 0 ? 1 : 0;
  const r = Math.round((n / d) * 10_000) / 10_000;
  return r === 0 && n > 0 ? 0.0001 : r;
}

/** 跨期：旧期入历史（比例由账本算），加量与提醒清空。每个入口先调用。 */
export function ensurePeriod(q: QuotaState, ctx: QuotaCtx): void {
  const b = periodBounds(ctx.plan.period, ctx.t);
  if (b.key === q.period_key) return;
  const old = ctx.book.tenant(ctx.tid, q.period_from, q.period_to);
  if (ctx.contractAt) ctx = { ...ctx, contract: ctx.contractAt(Date.parse(`${q.period_to}T23:59:59+08:00`)) ?? null };
  const tot = totalsOf(q, ctx).total;
  const unit = ctx.plan.quota_unit;
  const legacyUnits = legacyUnitsOf(q, tot);
  const used = Math.max(0, usedIn(unit, old) + legacyUnits - (ctx.refunded?.(q.period_key) ?? 0));
  const billing = { boost_pct: q.boosts.reduce((s2, x) => s2 + x.pct, 0), plan_id: ctx.plan.id, plan_label: ctx.plan.label, seats: ctx.seats, seat_price_cny: ctx.plan.seat_price_cny, boost_price_factor: ctx.plan.boost_price_factor };
  q.history = [...q.history, { period: q.period_key, used_ratio: ratio(used, tot), legacy: legacyUnits > 0, unit, used: unitOut(unit, Math.round(used)), total: unitOut(unit, tot), ...billing, ...(ctx.contract ? { units: { used: Math.round(used), total: tot, seat: seatUnits(ctx) } } : {}) }].slice(-12);
  q.period_key = b.key;
  q.period_from = b.fromDay;
  q.period_to = b.toDay;
  q.boosts = [];
  q.alerts_sent = [];
  q.last_denied = null;
  if (q.transfers) q.transfers = [];
  if (q.legacy && q.legacy.period_key !== b.key) q.legacy = null;
}

/** 迁移前的已用（内部单位）：有绝对量按绝对量，否则按冻结的比例折到本期总额度。 */
export function legacyUnitsOf(q: QuotaState, total: number): number {
  if (!q.legacy || q.legacy.period_key !== q.period_key) return 0;
  return typeof q.legacy.used_units === "number" ? q.legacy.used_units : Math.round(q.legacy.used_ratio * total);
}

/** 本期已用（内部单位）：账本 + 迁移前的已用。 */
export function usedOf(q: QuotaState, ctx: QuotaCtx, uid?: string): number {
  const unit = ctx.plan.quota_unit;
  const back = ctx.refunded?.(q.period_key, uid) ?? 0;
  if (uid !== undefined) return Math.max(0, usedIn(unit, ctx.book.member(ctx.tid, uid, q.period_from, q.period_to)) + (q.legacy && q.legacy.period_key === q.period_key ? (q.legacy.members?.[uid] ?? 0) : 0) - back);
  return Math.max(0, usedIn(unit, ctx.book.tenant(ctx.tid, q.period_from, q.period_to)) + legacyUnitsOf(q, totalsOf(q, ctx).total) - back);
}

export function windowUsed(ctx: QuotaCtx, uid: string | null): number {
  if (!ctx.plan.burst) return 0;
  const w = ctx.book.window(ctx.tid, uid, ctx.plan.burst.hours, ctx.t);
  return ctx.plan.quota_unit === "tokens" ? w.tokens : w.value;
}

/** 在途：未结案租约里尚未入账的（含到期、宽限期内的）。 */
export function outstanding(q: QuotaState, sid?: string): number {
  let s = 0;
  for (const l of Object.values(q.leases)) if (!l.closed_at && (sid === undefined || l.sid === sid)) s += Math.max(0, l.units - l.used);
  return s;
}

export function sweepLeases(q: QuotaState, t: number): void {
  for (const [id, l] of Object.entries(q.leases)) {
    const exp = Date.parse(l.expires_at);
    if (!l.closed_at && exp + LEASE_GRACE_MS <= t) {
      l.closed_at = new Date(t).toISOString();
      l.unreconciled = true;
    }
    if (l.closed_at && Date.parse(l.closed_at) + (l.unreconciled ? LEASE_KEEP_MS : LEASE_KEEP_RECONCILED_MS) <= t) delete q.leases[id];
  }
}

/** 本期调拨给这位成员的净额（内部单位；转出为负）。 */
export const transferNet = (q: QuotaState, uid: string): number => (q.transfers ?? []).reduce((s, x) => (x.revoked_at ? s : s + (x.to === uid ? x.units : 0) - (x.from === uid ? x.units : 0)), 0);
/**
 * 个人上限（内部单位）：账号个人上限 > 合同的缺省倍数 > 套餐“每席位额度对个人生效”；都没有 = null。有上限的再加减本期调拨（给 q 才算）。
 * 合同的缺省倍数对外也标 account_limit：旧客户端按“个人上限”显示，不会写成“仅作参考、不限制”。
 */
export function memberLimitOf(ctx: QuotaCtx, uid: string | null, q?: QuotaState): { limit: number | null; source: "account_limit" | "seat_quota"; base: number | null } {
  const own = uid ? ctx.memberLimit(uid) : null;
  const base = own !== null ? own : ctx.contract ? Math.round(seatUnits(ctx) * ctx.contract.member_multiple) : ctx.plan.enforce_seat_quota ? seatUnits(ctx) : null;
  const net = q && uid && base !== null ? transferNet(q, uid) : 0;
  return { limit: base === null ? null : Math.max(0, base + net), source: own !== null || ctx.contract ? "account_limit" : "seat_quota", base };
}

export type LimitedBy = "cap" | "allowance" | "burst" | "seat";

/** 各约束下现在还能发放多少（已扣在途）。 */
export function availability(q: QuotaState, ctx: QuotaCtx, sid: string, uid: string | null): { avail: number; by: LimitedBy; parts: Record<LimitedBy, number> } {
  sweepLeases(q, ctx.t);
  const tot = totalsOf(q, ctx);
  const used = usedOf(q, ctx);
  const out = outstanding(q);
  const parts: Record<LimitedBy, number> = { allowance: tot.hard - used - out, cap: Number.POSITIVE_INFINITY, burst: Number.POSITIVE_INFINITY, seat: Number.POSITIVE_INFINITY };
  if (tot.cap !== null) parts.cap = tot.cap - used - out;
  if (ctx.plan.burst) parts.burst = Math.floor((tot.total * ctx.plan.burst.pct) / 100) - windowUsed(ctx, null) - out;
  const ml = memberLimitOf(ctx, uid, q);
  if (ml.limit !== null && uid) parts.seat = ml.limit - usedOf(q, ctx, uid) - outstanding(q, sid);
  let by: LimitedBy = "allowance";
  for (const k of ["cap", "burst", "seat"] as const) if (parts[k] < parts[by]) by = k;
  return { avail: Math.max(0, parts[by]), by, parts };
}

const LIMIT_ERR: Record<LimitedBy, [string, string]> = {
  allowance: ["quota_exhausted", "本期 AI 额度已用完（100%），下期重置或请管理员加量"],
  cap: ["quota_cap_reached", "已到律所设定的本期用量上限"],
  burst: ["quota_burst", "短时间内用量过多（频率窗口已满），请稍后再试"],
  seat: ["quota_seat_limit", "你的个人额度已用完，请联系律所管理员"],
};

/** 领租约（按席位）。need = 本次请求预估所需（内部单位）。 */
export function leaseQuota(q: QuotaState, ctx: QuotaCtx, input: { sid: unknown; uid: string | null; holder: unknown; need: number; want?: unknown; ttl_ms?: unknown }): LeaseRecord & { limited_by: LimitedBy | null } {
  ensurePeriod(q, ctx);
  if (typeof input.holder !== "string" || !HOLDER_RE.test(input.holder)) throw new QuotaError(400, "holder_invalid", "网关实例标识不合法");
  if (typeof input.sid !== "string" || !SID_RE.test(input.sid)) throw new QuotaError(400, "sid_invalid", "席位编号不合法");
  if (Object.values(q.leases).filter((l) => !l.closed_at).length >= MAX_OPEN_LEASES) throw new QuotaError(429, "too_many_leases", "在途租约过多");
  const unit = ctx.plan.quota_unit;
  const need = Math.max(1, Math.ceil(input.need));
  const { avail, by } = availability(q, ctx, input.sid, input.uid);
  if (avail < need) {
    const [code, msg] = LIMIT_ERR[by];
    if (by !== "seat") q.last_denied = { by, need, at: new Date(ctx.t).toISOString() };
    throw new QuotaError(402, code, msg);
  }
  q.last_denied = null;
  const want = typeof input.want === "number" && Number.isSafeInteger(input.want) && input.want > 0 ? input.want : need * 4;
  // 每次至多发可发放的 1/4（不少于 need）：多个网关实例时，一个实例不会一次领走全部余量
  const units = Math.min(LEASE_MAX_UNITS[unit], avail, Math.max(need, Math.min(want, Math.ceil(avail / 4))));
  const ttl = typeof input.ttl_ms === "number" && Number.isFinite(input.ttl_ms) ? Math.min(LEASE_MAX_TTL_MS, Math.max(10_000, Math.floor(input.ttl_ms))) : LEASE_TTL_MS;
  const l: LeaseRecord = { lease_id: `ls_${randomBytes(12).toString("hex")}`, holder: input.holder, sid: input.sid, uid: input.uid, unit, units, granted_at: new Date(ctx.t).toISOString(), expires_at: new Date(ctx.t + ttl).toISOString(), used: 0, closed_at: null, unreconciled: false };
  q.leases[l.lease_id] = l;
  return { ...l, limited_by: units < Math.min(want, LEASE_MAX_UNITS[unit]) ? by : null };
}

/** 回报里某条记录入账后，记到它所属租约的已用（租约已过保留期则只进账本）。 */
export function chargeLease(q: QuotaState, leaseId: string | null, charge: number): void {
  const l = leaseId ? q.leases[leaseId] : undefined;
  if (l) l.used += charge;
}

export function closeLease(q: QuotaState, leaseId: string, holder: unknown, t: number): boolean {
  const l = q.leases[leaseId];
  if (!l) throw new QuotaError(404, "lease_unknown", "租约不存在或已过保留期");
  if (holder !== l.holder) throw new QuotaError(403, "lease_holder_mismatch", "租约不属于该网关实例");
  if (l.closed_at && !l.unreconciled) return false;
  l.closed_at = l.closed_at ?? new Date(t).toISOString();
  l.unreconciled = false;
  return true;
}

export function boostPct(q: QuotaState, ctx: QuotaCtx, pct: unknown, by: string | null): number {
  ensurePeriod(q, ctx);
  if (typeof pct !== "number" || !Number.isSafeInteger(pct) || pct < 1 || pct > MAX_BOOST_PCT) throw new QuotaError(400, "boost_invalid", `加量须为 1–${MAX_BOOST_PCT} 的整数百分比`);
  if (allowanceOf(ctx) <= 0) throw new QuotaError(409, "allowance_missing", "这家律所还没有套餐额度：先设套餐与席位");
  q.boosts.push({ at: new Date(ctx.t).toISOString(), pct, by });
  return Math.ceil((allowanceOf(ctx) * pct) / 100);
}

/**
 * 收回本所全部在途租约（第 56 批，真实验收查出）：租约是按当时的余量发的；之后管理员调低上限、运营换小套餐，已发出去的租约仍能用到
 * 用完或 5 分钟到期——实测“额度已用完（124%）”时，手里有旧租约的成员照样取到了回答。收紧后立即收回：未用部分即刻释放，
 * 网关下次回报这份租约时得知已收回（settle 应答 revoked），丢掉本机余量，下一次请求按新的约束重新领。已在途的那一次请求照常入账。
 */
export function revokeLeases(q: QuotaState, t: number, uid?: string): number {
  let n = 0;
  for (const l of Object.values(q.leases)) {
    if (l.closed_at) continue;
    // 只收回某位成员的（调低他的个人上限时）
    if (uid !== undefined && l.uid !== uid) continue;
    l.closed_at = new Date(t).toISOString();
    l.unreconciled = false;
    l.revoked = true;
    n += 1;
  }
  return n;
}

export function setCap(q: QuotaState, ctx: QuotaCtx, capPct: unknown, by: string | null): void {
  ensurePeriod(q, ctx);
  if (capPct !== null && !(typeof capPct === "number" && Number.isSafeInteger(capPct) && capPct >= 1 && capPct <= 100)) throw new QuotaError(400, "cap_invalid", "上限须为 1–100 的整数百分比，或不设上限");
  // 调低或新设上限：收回在途租约（取消或调高是放宽，不必收回）
  if (capPct !== null && (q.cap_pct === null || (capPct as number) < q.cap_pct)) revokeLeases(q, ctx.t);
  q.cap_pct = capPct as number | null;
  q.cap_set_at = new Date(ctx.t).toISOString();
  q.cap_set_by = by;
}

export const LAST_DENIED_TTL_MS = 10 * 60_000;

export function pausedOf(q: QuotaState, ctx: QuotaCtx): LimitedBy | null {
  const tot = totalsOf(q, ctx);
  const used = usedOf(q, ctx);
  if (tot.cap !== null && used >= tot.cap) return "cap";
  if (used >= tot.hard) return "allowance";
  if (ctx.plan.burst && windowUsed(ctx, null) >= Math.floor((tot.total * ctx.plan.burst.pct) / 100)) return "burst";
  // 余量已不够最近被拒的那次请求：如实写暂停（见 QuotaState.last_denied）
  const d = q.last_denied;
  // 只在被拒后 10 分钟内有效：客户端会按视图里的“已暂停”先行拦下新任务（launch-check），一次异常大的请求被拒不能把全所一直拦在外面
  if (d && q.period_key === periodBounds(ctx.plan.period, ctx.t).key && ctx.t - Date.parse(d.at) < LAST_DENIED_TTL_MS) {
    const out = outstanding(q);
    const left = d.by === "cap" ? (tot.cap ?? Number.POSITIVE_INFINITY) - used - out : d.by === "allowance" ? tot.hard - used - out : ctx.plan.burst ? Math.floor((tot.total * ctx.plan.burst.pct) / 100) - windowUsed(ctx, null) - out : Number.POSITIVE_INFINITY;
    if (left < d.need) return d.by;
  }
  return null;
}

/** 按当前速度预计何时用完本期总额度（本期已过时间不足 1 天、或没有用量时不预测）。 */
export function forecastExhaust(q: QuotaState, ctx: QuotaCtx): string | null {
  const b = periodBounds(ctx.plan.period, ctx.t);
  const elapsed = ctx.t - Date.parse(b.start);
  const used = usedOf(q, ctx);
  const total = totalsOf(q, ctx).total;
  if (elapsed < 24 * 3600_000 || used <= 0) return null;
  if (used >= total) return new Date(ctx.t).toISOString();
  const at = ctx.t + ((total - used) / used) * elapsed;
  return at < Date.parse(b.resets_at) ? new Date(at).toISOString() : null;
}

/**
 * 律所侧（客户端）视图：百分比为主；管理员与合伙人另有用量与总额度（按对外单位）与按成员明细。
 */
export function quotaView(q: QuotaState, ctx: QuotaCtx, o: { detail: boolean; uid: string | null; sid: string | null; memberName: (uid: string) => string | null }) {
  ensurePeriod(q, ctx);
  sweepLeases(q, ctx.t);
  const unit = ctx.plan.quota_unit;
  const b = periodBounds(ctx.plan.period, ctx.t);
  const tot = totalsOf(q, ctx);
  const used = usedOf(q, ctx);
  const out = outstanding(q);
  const burst = ctx.plan.burst ? { hours: ctx.plan.burst.hours, pct: ctx.plan.burst.pct, used_ratio: ratio(windowUsed(ctx, null), Math.floor((tot.total * ctx.plan.burst.pct) / 100)), resets_at: ctx.book.windowResetAt(ctx.tid, null, ctx.plan.burst.hours, ctx.t) } : null;
  let own = null as null | Record<string, unknown>;
  if (o.uid) {
    const agg = ctx.book.member(ctx.tid, o.uid, q.period_from, q.period_to);
    const ml = memberLimitOf(ctx, o.uid, q);
    const denom = ml.limit ?? seatUnits(ctx);
    const u = usedOf(q, ctx, o.uid);
    own = { used_ratio: ratio(u, denom), denominator: ml.limit !== null ? ml.source : "seat_quota", enforced: ml.limit !== null, used: unitOut(unit, u), total: unitOut(unit, denom), requests: agg.requests, tokens: agg.tokens_in + agg.tokens_out, value_cny: agg.unpriced && !agg.value_micro ? null : Math.round(agg.value_micro / 100) / 10_000, estimated_rows: agg.estimated };
  }
  const models = [...ctx.book.group("model", ctx.tid, q.period_from, q.period_to)].map(([alias, a]) => ({ alias, used: unitOut(unit, usedIn(unit, a)), share: ratio(usedIn(unit, a), Math.max(1, usedIn(unit, ctx.book.tenant(ctx.tid, q.period_from, q.period_to)))), requests: a.requests })).sort((x, y) => y.share - x.share);
  return {
    unit,
    unit_label: unit === "tokens" ? "tokens" : "元",
    period: { kind: ctx.plan.period, key: q.period_key, start: b.start, resets_at: b.resets_at },
    firm: {
      used_ratio: ratio(used, tot.total),
      remaining_ratio: Math.max(0, ratio(tot.total - used, tot.total)),
      in_flight_ratio: ratio(out, tot.total),
      paused: pausedOf(q, ctx),
      cap_pct: q.cap_pct,
      cap_set_at: q.cap_set_at,
      boost_pct: tot.boost_pct,
      legacy_used_ratio: q.legacy && q.legacy.period_key === q.period_key ? ratio(legacyUnitsOf(q, tot.total), tot.total) : null,
      used: o.detail ? unitOut(unit, used) : null,
      total: o.detail ? unitOut(unit, tot.total) : null,
      seats: ctx.seats,
      denominator: ctx.allowance_override !== null ? "custom_allowance" : "plan_seat_quota",
      // 第 74 批（D-329）：本期没有任何 AI 额度（离所工作室的“无 AI 额度”套餐、或定制额度为 0）——界面写“没有 AI 额度：要用 AI 请购买套餐”，不写“已用完”
      ...(tot.allowance <= 0 ? { no_allowance: true } : {}),
      // V55 D5：合同约定超出继续用（且律所没有自设 100% 就停）——用到 100% 以后照常用、到期结算
      ...(ctx.contract ? { overage: ctx.contract.overage === "settle" && (tot.cap === null || tot.cap > tot.total) ? ("settle" as const) : ("stop" as const) } : {}),
    },
    burst,
    own,
    history: q.history.map((h) => ({ period: h.period, used_ratio: h.used_ratio, legacy: h.legacy })),
    models,
    ...(o.detail
      ? {
          by_member: [...ctx.book.group("member", ctx.tid, q.period_from, q.period_to)]
            .map(([k, a]) => {
              const uid = k.split("\u0000")[1] || null;
              const u = uid ? usedOf(q, ctx, uid) : usedIn(unit, a);
              return { uid, name: uid ? o.memberName(uid) : null, used: unitOut(unit, u), used_ratio_of_firm: ratio(u, tot.total), requests: a.requests };
            })
            .sort((x, y) => y.used_ratio_of_firm - x.used_ratio_of_firm),
          boosts: q.boosts.map((x) => ({ at: x.at, pct: x.pct })),
          unreconciled_leases: Object.values(q.leases).filter((l) => l.unreconciled).length,
        }
      : {}),
  };
}

/** V55 D5：记一次“撞到个人上限”（每人每天一条）。返回是不是今天第一次。 */
export function noteLimitHit(q: QuotaState, uid: string, day: string): boolean {
  const l = (q.limit_hits ??= []);
  if (l.some((x) => x.uid === uid && x.day === day)) return false;
  l.push({ uid, day });
  if (l.length > 1000) l.splice(0, l.length - 1000);
  return true;
}

/**
 * V55 第 8 项：把一位成员本期的额度调一部分给另一位，即时生效、本期有效、可以撤销。pct = 每席额度的百分之几。
 * 只在两边都有个人上限时有意义：大家共用团队额度、没有个人上限的，不用调拨。转出方剩下的不够就不给调（不会让他立刻用不了）。
 */
export function transferQuota(q: QuotaState, ctx: QuotaCtx, o: { from: string; to: string; pct: unknown; by: string }): QuotaTransfer {
  ensurePeriod(q, ctx);
  if (!(Number.isSafeInteger(o.pct) && (o.pct as number) >= 5 && (o.pct as number) <= 1000)) throw new QuotaError(400, "transfer_pct_invalid", "调拨量须为每席额度的 5%–1000%（整数）");
  if (o.from === o.to) throw new QuotaError(400, "transfer_self", "转出和转入不能是同一个人");
  const a = memberLimitOf(ctx, o.from, q);
  const b = memberLimitOf(ctx, o.to, q);
  if (a.limit === null || b.limit === null) throw new QuotaError(409, "transfer_needs_limits", "没有个人上限的成员直接用团队的合计额度，不用调拨：请先在“成员”里给两人设上限");
  const units = Math.round((seatUnits(ctx) * (o.pct as number)) / 100);
  const left = a.limit - usedOf(q, ctx, o.from);
  if (units > left) throw new QuotaError(409, "transfer_not_enough", `转出方本期剩下的不够：至多可调 ${Math.max(0, Math.floor((left / seatUnits(ctx)) * 100))}%`);
  const x: QuotaTransfer = { id: `qtr_${randomBytes(12).toString("base64url")}`, from: o.from, to: o.to, pct: o.pct as number, units, at: new Date(ctx.t).toISOString(), by: o.by, revoked_at: null, revoked_by: null };
  q.transfers = [...(q.transfers ?? []), x];
  if (q.transfers.length > 500) throw new QuotaError(429, "transfers_full", "本期调拨太多");
  // 转出方手里按原上限领的租约收回，下一次请求按新上限重新领
  revokeLeases(q, ctx.t, o.from);
  return x;
}
export function revokeTransfer(q: QuotaState, ctx: QuotaCtx, id: string, by: string): QuotaTransfer {
  ensurePeriod(q, ctx);
  const x = (q.transfers ?? []).find((y) => y.id === id);
  if (!x) throw new QuotaError(404, "transfer_unknown", "本期没有这笔调拨（上一期的到期已自动失效）");
  if (x.revoked_at) throw new QuotaError(409, "transfer_revoked", "这笔调拨已经撤销");
  // 收回之后转入方不能变成“已超上限很多”还在用：照样撤，他已用掉的不追，剩下的即时收回
  x.revoked_at = new Date(ctx.t).toISOString();
  x.revoked_by = by;
  revokeLeases(q, ctx.t, x.to);
  return x;
}

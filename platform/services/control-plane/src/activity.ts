/**
 * 第 75 批（V49，A3《客户活跃与留存指标设计》）：有效使用、价值交付与留存。
 *
 * 四层信号（A3 §2.2）：L1 登录、L2 在线只用于客服与电脑巡检，**不进活跃**；L3 有效使用只认网关用量账本（云端可信、可回填）；
 * L4 价值交付只认律师端上报的 4 种只含元数据的事件（task.started / task.finished / deliverable.approved / deliverable.exported）。
 *
 * 本批缺省（待拍板，均可改——集中在本文件常量与函数里）：
 *  1. 有效活跃 = 某人某北京时间自然日账本里至少一行“有效计量行”（outcome ok、上游真实用量、非中断；关联账号折叠到主账号；内部租户排除）。
 *     激活 = 注册后 7 个自然日内（第 0～6 天）首次有效使用。
 *  4. 阈值：沉睡 14 天、长期不活跃 30 天、席位闲置 < 50%、下滑 < 前期一半（ACTIVITY_DEFAULTS）。
 *  6. 内部 / 测试租户由运营在控制台标记（TenantRecord.internal），不预置名单；内部租户的行照常入账本与计费，只在计算时排除。
 *
 * 存储（A3 §3.5，独立于状态快照的只追加目录 activity_dir，缺省 <data_dir>/control-plane/activity；一主多备时放共享存储）：
 *  - days-YYYY.jsonl  人日索引：某成员身份某天某类（qa / task）的第一条有效计量行（每成员每天至多 2 行）；可由账本随时重建。
 *  - events-YYYY-MM.jsonl  客户端事件流水（按事件日的月）：每批先追加并 fsync 再应答。
 *  - coverage.json  覆盖范围（账本最早一天、索引重建时刻）。
 * 只有元数据：不含事项 / 任务 / 成果编号、标题、文件名、文本、当事人、对话。
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { dayOf, type UsageBook, type UsageRow } from "./usage-ledger.ts";

// ─── 阈值与限制（本批缺省、可改：A3 §5.7 待拍板 4） ───
export const ACTIVITY_DEFAULTS = {
  /** 沉睡：距最近有效使用 ≥ 14 天 */
  dormantDays: 14,
  /** 长期不活跃：≥ 30 天（沉睡里的 danger 档） */
  longInactiveDays: 30,
  /** 新激活：今天 − 首次有效使用 ≤ 13 天 */
  newDays: 13,
  /** 未激活从注册（开通）第几天起算要跟进（warn） */
  notActivatedWarnDays: 3,
  /** 激活窗口：注册日起 7 个自然日（第 0～6 天） */
  activationWindowDays: 7,
  /** 席位闲置：近 30 日席位使用率 < 50%（团队、已购 ≥ 2 席、开通 ≥ 30 天） */
  seatsIdleRatio: 0.5,
  seatsIdleMinSeats: 2,
  seatsIdleMinOpenDays: 30,
  /** 下滑：近 2 周周均 < 前 4 周周均的一半，且前 4 周周均 ≥ 2 天（人）；团队：近 14 天在用成员 < 前 28 天的一半且前 28 天 ≥ 2 人 */
  decliningRatio: 0.5,
  decliningPriorWeeklyMin: 2,
  decliningPriorMembersMin: 2,
  /** 续费风险：30 天内到期或已到期 15 天内 */
  renewalWindowDays: 30,
  renewalExpiredGraceDays: 15,
  /** 首次有效任务完成：激活后 14 日内；客户端事件留 3 天迟到窗口才定稿 */
  taskDoneWindowDays: 14,
  lateWindowDays: 3,
} as const;

export const EVENT_LIMITS = { batchMax: 200, bodyMaxBytes: 64 * 1024, perDeviceDay: 500, maxAgeDays: 40 } as const;
/** 事件流水与人日索引保留 13 个月（A3 §5.6 P4）：启动只载入近 13 个月的事件。 */
export const EVENT_RETENTION_MONTHS = 13;

const DAY_MS = 86_400_000;
/** 北京时间日 ↔ 日序（1970-01-01 = 0）。 */
export const dayNum = (day: string): number => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
export const dayStr = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);
export const todayNum = (t: number): number => dayNum(dayOf(t));
export const dayNumOfIso = (iso: string): number => todayNum(Date.parse(iso));
/** 周一（北京时间自然周：周一至周日）。1970-01-01 是周四。 */
export const weekStart = (n: number): number => n - (((n + 3) % 7) + 7) % 7;

// ─── L3 有效使用 ───
/**
 * 有效计量行（A3 §2.3）：模型完整作答（outcome ok）、上游给了真实用量（usage_source upstream 且 usage 非空——估算 / 读完 / 无用量都不算）、
 * 非中途中断（partial）、能归到成员（aid 或 uid）。内部租户在计算时排除（标记可随时改、可撤回），这里不判。
 */
export function effectiveRow(r: Pick<UsageRow, "outcome" | "usage" | "usage_source" | "partial" | "aid" | "uid">): boolean {
  return r.outcome === "ok" && r.usage !== null && r.usage !== undefined && r.usage_source === "upstream" && r.partial !== true && (!!r.aid || !!r.uid);
}
/** 成员身份键：有账号用账号编号，没有账号（第 44 批之前入组）用 u:成员编号——后者不进平台人数。 */
export const memberKeyOf = (aid: string | null | undefined, uid: string | null | undefined): string | null => (aid ? aid : uid ? `u:${uid}` : null);

export interface DayMark {
  qa: boolean;
  task: boolean;
  /** 当天第一条有效计量行的时刻 */
  at: string;
}
export type DaySet = ReadonlyMap<number, DayMark>;

export function mergeDays(sets: readonly (DaySet | undefined)[]): Map<number, DayMark> {
  const out = new Map<number, DayMark>();
  for (const s of sets) {
    if (!s) continue;
    for (const [d, m] of s) {
      const e = out.get(d);
      if (!e) out.set(d, { ...m });
      else {
        e.qa ||= m.qa;
        e.task ||= m.task;
        if (m.at < e.at) e.at = m.at;
      }
    }
  }
  return out;
}
export const daysIn = (d: DaySet | undefined, from: number, to: number): number => {
  if (!d) return 0;
  let n = 0;
  for (const k of d.keys()) if (k >= from && k <= to) n += 1;
  return n;
};
/** 第 k 个滚动 7 日块（W0 = T−6～T，W1 = T−13～T−7，…）里的有效使用天数 */
export const blockDays = (d: DaySet | undefined, today: number, k: number): number => daysIn(d, today - 6 - 7 * k, today - 7 * k);
/**
 * 第 k 个滚动 7 日块是否有数：块的最后一天不早于账本启用日（活跃索引覆盖的第一天）。账本启用之前的块是“无数据”（null），
 * 不是 0——历史不能回填（A3 §1.3），界面写“自某日起统计”，不画成“没人用”。块跨启用日的照常给数（覆盖说明里写起算日）。
 */
export const blockKnown = (today: number, k: number, ledgerSince: number | null): boolean => ledgerSince !== null && today - 7 * k >= ledgerSince;
/** 某一天是否有数（同上口径） */
export const dayKnown = (day: number, ledgerSince: number | null): boolean => ledgerSince !== null && day >= ledgerSince;
/**
 * DAU / MAU：近 30 日每天在用人数之和 ÷ 30 ÷ 近 30 日在用人数（MAU）。近 30 日没有全部落在账本启用日之后时为 null——
 * 没数据的日子会把日均摊薄成假低值（A3 §1.3：历史不可回填，不显示假数）；MAU = 0 时也为 null。
 */
export function dauMau(people: readonly DaySet[], today: number, ledgerSince: number | null): number | null {
  if (ledgerSince === null || ledgerSince > today - 29) return null;
  const mau = people.filter((d) => daysIn(d, today - 29, today) > 0).length;
  if (mau === 0) return null;
  let sum = 0;
  for (const d of people) sum += daysIn(d, today - 29, today);
  return Math.round((sum / 30 / mau) * 10_000) / 10_000;
}
export const firstLast = (d: DaySet | undefined): { first: number | null; last: number | null } => {
  let first: number | null = null;
  let last: number | null = null;
  for (const k of d?.keys() ?? []) {
    if (first === null || k < first) first = k;
    if (last === null || k > last) last = k;
  }
  return { first, last };
};

// ─── 标签（A3 §4.1） ───
export type PersonLabel = "not_activated" | "new" | "dormant" | "declining" | "habit" | "occasional";
export type Tone = "warn" | "neutral" | "accent" | "danger" | "ok" | "info";
export interface PersonUsage {
  label: PersonLabel;
  tone: Tone;
  long_inactive: boolean;
  qa_only: boolean;
  not_activated_kind: "no_desktop" | "desktop_no_use" | null;
  registered_at: string;
  first_effective_at: string | null;
  last_effective_at: string | null;
  days_idle: number | null;
  days_7: number;
  days_30: number;
  /** 下标 0 = W3（最早），3 = W0（含今天的近 7 日）；null = 这 7 天在账本启用之前（无数据，界面不画成“没用”） */
  weeks4: (boolean | null)[];
  approx_first: boolean;
  internal: boolean;
}
export interface PersonUsageInput {
  days: DaySet;
  lastAt: string | null;
  registeredAt: string;
  desktopFirstAt: string | null;
  today: number;
  ledgerSince: number | null;
  internal: boolean;
}
/** 人 / 成员身份的使用摘要与标签（按优先级取第一个命中的）。纯函数。 */
export function personUsage(i: PersonUsageInput): PersonUsage {
  const D = ACTIVITY_DEFAULTS;
  const T = i.today;
  const { first, last } = firstLast(i.days);
  const reg = dayNumOfIso(i.registeredAt);
  const W = (k: number) => blockDays(i.days, T, k);
  const days30 = daysIn(i.days, T - 29, T);
  let task30 = false;
  for (const [d, m] of i.days) if (d >= T - 29 && d <= T && m.task) task30 = true;
  const base = {
    long_inactive: false,
    qa_only: days30 >= 3 && !task30,
    not_activated_kind: null as PersonUsage["not_activated_kind"],
    registered_at: i.registeredAt,
    first_effective_at: first === null ? null : (i.days.get(first)?.at ?? null),
    last_effective_at: last === null ? null : (i.lastAt ?? i.days.get(last)?.at ?? null),
    days_idle: last === null ? null : Math.max(0, T - last),
    days_7: daysIn(i.days, T - 6, T),
    days_30: days30,
    weeks4: [3, 2, 1, 0].map((k) => (blockKnown(T, k, i.ledgerSince) ? W(k) > 0 : null)),
    approx_first: i.ledgerSince !== null && reg < i.ledgerSince,
    internal: i.internal,
  };
  if (first === null || last === null) return { ...base, label: "not_activated", tone: T - reg >= D.notActivatedWarnDays ? "warn" : "neutral", not_activated_kind: i.desktopFirstAt ? "desktop_no_use" : "no_desktop" };
  if (T - first <= D.newDays) return { ...base, label: "new", tone: "accent" };
  if (T - last >= D.dormantDays) {
    const long = T - last >= D.longInactiveDays;
    return { ...base, label: "dormant", tone: long ? "danger" : "warn", long_inactive: long };
  }
  const prior = (W(2) + W(3) + W(4) + W(5)) / 4;
  const recent = (W(0) + W(1)) / 2;
  if (prior >= D.decliningPriorWeeklyMin && recent < prior * D.decliningRatio) return { ...base, label: "declining", tone: "warn" };
  if ([0, 1, 2, 3].filter((k) => W(k) > 0).length >= 3) return { ...base, label: "habit", tone: "ok" };
  return { ...base, label: "occasional", tone: "neutral" };
}

export type CustomerLabel = "internal" | "not_activated" | "new" | "dormant" | "declining" | "stable";
export interface CustomerUsage {
  label: CustomerLabel;
  tone: Tone;
  seats_idle: boolean;
  renewal_risk: boolean;
  opened_at: string | null;
  first_effective_at: string | null;
  last_effective_at: string | null;
  days_idle: number | null;
  active_members_7d: number;
  active_members_30d: number;
  active_seated_30d: number;
  seat_use_ratio: number | null;
  days_30: number | null;
  /** 近 12 周每周在用（团队：成员数；个人：天数）；null = 那 7 天在账本启用之前（无数据） */
  weekly_active: (number | null)[];
  tasks_done_30d: number | null;
  deliveries_30d: number | null;
  events_since: string | null;
  internal: boolean;
}
export interface CustomerUsageInput {
  kind: "personal" | "team";
  status: "active" | "pending" | "expired" | "terminated";
  internal: boolean;
  seats: number;
  members: { days: DaySet; seated: boolean; lastAt: string | null }[];
  /** 个人版：本人（唯一成员）的标签（下滑按本人判） */
  personalLabel: PersonLabel | null;
  openedAt: string | null;
  subscriptionUntil: string;
  now: number;
  tasksDone30: number | null;
  deliveries30: number | null;
  eventsSince: number | null;
  /** 账本启用日（活跃索引覆盖的第一天）；undefined = 按全部已知（纯函数用例） */
  ledgerSince?: number | null;
}
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
/** 客户（订阅）的使用摘要与标签（A3 §4.1“客户”）。纯函数。 */
export function customerUsage(i: CustomerUsageInput): CustomerUsage & { opened_days: number | null } {
  const D = ACTIVITY_DEFAULTS;
  const T = todayNum(i.now);
  const all = mergeDays(i.members.map((m) => m.days));
  const { first, last } = firstLast(all);
  const activeIn = (from: number, to: number, seatedOnly = false) => i.members.filter((m) => (!seatedOnly || m.seated) && daysIn(m.days, from, to) > 0).length;
  const lastAt = i.members.reduce<string | null>((x, m) => (m.lastAt && (!x || m.lastAt > x) ? m.lastAt : x), null);
  const openedDays = i.openedAt ? Math.max(0, T - dayNumOfIso(i.openedAt)) : null;
  const team = i.kind === "team";
  const seated30 = activeIn(T - 29, T, true);
  const ratio = team && i.seats > 0 ? r4(seated30 / i.seats) : null;
  const weekly = Array.from({ length: 12 }, (_, j) => {
    const k = 11 - j;
    if (i.ledgerSince !== undefined && !blockKnown(T, k, i.ledgerSince)) return null;
    return team ? i.members.filter((m) => blockDays(m.days, T, k) > 0).length : blockDays(all, T, k);
  });
  let label: CustomerLabel;
  if (i.internal) label = "internal";
  else if (first === null || last === null) label = "not_activated";
  else if (T - first <= D.newDays) label = "new";
  else if (T - last >= D.dormantDays) label = "dormant";
  else if (team ? ((prior) => prior >= D.decliningPriorMembersMin && activeIn(T - 13, T) < prior * D.decliningRatio)(activeIn(T - 41, T - 14)) : i.personalLabel === "declining") label = "declining";
  else label = "stable";
  const seatsIdle = !i.internal && team && i.seats >= D.seatsIdleMinSeats && openedDays !== null && openedDays >= D.seatsIdleMinOpenDays && ratio !== null && ratio < D.seatsIdleRatio;
  const left = Date.parse(i.subscriptionUntil) - i.now;
  const renewalWindow = Number.isFinite(left) && left < D.renewalWindowDays * DAY_MS && left > -D.renewalExpiredGraceDays * DAY_MS;
  const notActivatedNeed = label === "not_activated" && i.status === "active" && openedDays !== null && openedDays >= D.notActivatedWarnDays;
  const renewalRisk = !i.internal && i.status !== "terminated" && renewalWindow && (notActivatedNeed || label === "dormant" || label === "declining" || seatsIdle);
  const tone: Tone = { internal: "neutral", not_activated: notActivatedNeed ? "warn" : "neutral", new: "accent", dormant: last !== null && T - last >= D.longInactiveDays ? "danger" : "warn", declining: "warn", stable: "ok" }[label] as Tone;
  return {
    label,
    tone,
    seats_idle: seatsIdle,
    renewal_risk: renewalRisk,
    opened_at: i.openedAt,
    opened_days: openedDays,
    first_effective_at: first === null ? null : (all.get(first)?.at ?? null),
    last_effective_at: last === null ? null : (lastAt ?? all.get(last)?.at ?? null),
    days_idle: last === null ? null : Math.max(0, T - last),
    active_members_7d: activeIn(T - 6, T),
    active_members_30d: activeIn(T - 29, T),
    active_seated_30d: seated30,
    seat_use_ratio: ratio,
    days_30: team ? null : daysIn(all, T - 29, T),
    weekly_active: weekly,
    tasks_done_30d: i.tasksDone30,
    deliveries_30d: i.deliveries30,
    events_since: i.eventsSince === null ? null : dayStr(i.eventsSince),
    internal: i.internal,
  };
}

// ─── 留存与激活分组（A3 §2.4 M5、M6、M7） ───
export interface CohortPerson {
  /** 首次有效使用日（null = 从未） */
  first: number | null;
  /** 注册日 */
  reg: number;
  /** 注册早于账本启用日：首次有效使用只是“约”，不进分组 */
  approx: boolean;
  days: DaySet;
  /** 首次有效任务完成日（客户端事件；null = 没有） */
  taskDoneFirst: number | null;
  /** 这个人的电脑第一次上报事件的日子（null = 从未上报：客户端未升级） */
  eventsSince: number | null;
  /** 运营代建后从未设密码、从未登录的空号：不进激活率分母 */
  placeholder: boolean;
}
export interface Ratio {
  num: number;
  den: number;
  /** 控制台评审 P1-1：窗口已定稿、这组有人，但没有一个人的电脑上报过事件（客户端未升级）——不是“统计中”，也不是 0% */
  no_reports?: true;
}
export interface Cohort {
  week: string;
  size: number;
  d1?: Ratio | null;
  d7?: Ratio | null;
  d30?: Ratio | null;
  task_done_14d?: Ratio | null;
  activation_7d?: Ratio | null;
}
/** 窗口 [lo, hi]（相对激活日）内任一天有有效使用 */
const hitIn = (p: CohortPerson, lo: number, hi: number) => daysIn(p.days, p.first! + lo, p.first! + hi) > 0;
/**
 * 分组周是否有数（控制台评审 P1-1，A3 §2“早于 ledger_since 的激活组不出”）：整周都在账本启用日之前的周没有数据——不是“0 人”，不出。
 * ledgerSince：undefined = 不按账本裁（纯函数用例）；null = 还没有账本，一组都不出。
 */
const weekKnown = (w: number, ledgerSince: number | null | undefined): boolean => ledgerSince === undefined || (ledgerSince !== null && w + 6 >= ledgerSince);
/**
 * 按激活周分组的留存：次日 = 第 1 天；7 日 = 第 1～7 天内任一天；30 日 = 第 24～30 天内任一天（区间口径，对周节律稳健）。
 * 只给窗口已全部结束（最晚激活的人窗口末日 ≤ 昨天）的组，否则 null（“统计中”）。T+1：只用已结束的自然日。
 * 整周早于账本启用日的组不出（weekKnown）。
 */
export function activationCohorts(ps: readonly CohortPerson[], today: number, weeks: number, ledgerSince?: number | null): Cohort[] {
  const D = ACTIVITY_DEFAULTS;
  const yday = today - 1;
  const cur = weekStart(today);
  const out: Cohort[] = [];
  for (let w = cur - 7 * (weeks - 1); w <= cur; w += 7) {
    if (!weekKnown(w, ledgerSince)) continue;
    const g = ps.filter((p) => p.first !== null && !p.approx && p.first >= w && p.first <= w + 6);
    const ratio = (end: number, hit: (p: CohortPerson) => boolean): Ratio | null => (w + 6 + end <= yday ? { num: g.filter(hit).length, den: g.length } : null);
    const reporting = g.filter((p) => p.eventsSince !== null && p.eventsSince <= p.first! + D.taskDoneWindowDays - 1);
    const taskFinal = w + 6 + D.taskDoneWindowDays - 1 + D.lateWindowDays <= yday;
    out.push({
      week: dayStr(w),
      size: g.length,
      d1: ratio(1, (p) => hitIn(p, 1, 1)),
      d7: ratio(7, (p) => hitIn(p, 1, 7)),
      d30: ratio(30, (p) => hitIn(p, 24, 30)),
      // 首次有效任务完成率：分母只含这个人的电脑已上报过事件的（客户端已升级）；窗口末日再等 3 天迟到窗口才定稿。
      // 控制台评审 P1-1：已定稿但这组没有一个人上报过 → { 0, 0, no_reports }（界面写“客户端没上报”，不写“统计中”）；没定稿才是 null
      task_done_14d: !taskFinal ? null : reporting.length > 0 ? { num: reporting.filter((p) => p.taskDoneFirst !== null && p.taskDoneFirst >= p.first! && p.taskDoneFirst <= p.first! + D.taskDoneWindowDays - 1).length, den: reporting.length } : g.length > 0 ? { num: 0, den: 0, no_reports: true } : { num: 0, den: 0 },
    });
  }
  return out;
}
/** 按注册周分组的 7 日激活率：注册后第 0～6 天内首次有效使用；只给全组都满 7 天的周。注册早于账本启用日、空号不进分母；整周早于账本启用日的组不出。 */
export function registrationCohorts(ps: readonly CohortPerson[], today: number, weeks: number, ledgerSince?: number | null): Cohort[] {
  const D = ACTIVITY_DEFAULTS;
  const yday = today - 1;
  const cur = weekStart(today);
  const out: Cohort[] = [];
  for (let w = cur - 7 * (weeks - 1); w <= cur; w += 7) {
    if (!weekKnown(w, ledgerSince)) continue;
    const g = ps.filter((p) => !p.approx && !p.placeholder && p.reg >= w && p.reg <= w + 6);
    out.push({ week: dayStr(w), size: g.length, activation_7d: w + 6 + D.activationWindowDays - 1 <= yday ? { num: g.filter((p) => p.first !== null && p.first - p.reg <= D.activationWindowDays - 1).length, den: g.length } : null });
  }
  return out;
}

// ─── 客户端事件（A3 §3.3、§3.4） ───
export const ACTIVITY_TYPES = ["task.started", "task.finished", "deliverable.approved", "deliverable.exported"] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
const RESULTS = new Set(["succeeded", "partial", "failed", "cancelled", "timed_out", "expired"]);
const EXTRA: Record<ActivityType, readonly string[]> = { "task.started": ["matter_first"], "task.finished": ["result", "deliverables", "attempt"], "deliverable.approved": [], "deliverable.exported": ["action"] };
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
export interface ActivityAttrs {
  matter_first?: boolean;
  result?: string;
  deliverables?: number;
  attempt?: number;
  action?: "download" | "external_send";
}
export interface ActivityEventIn {
  id: string;
  type: ActivityType;
  at: number;
  a: ActivityAttrs;
}
export class ActivityInvalid extends Error {}
const plainObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const intRange = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= lo && v <= hi;
/**
 * 请求体严格校验（键名白名单、枚举、范围、批量上限）：任何一条不合格整批拒收（ActivityInvalid → 400 activity_invalid）。
 * 只认契约里的键：事件里出现任何别的键（标题、文件名、编号……）都整批拒收。
 */
export function parseActivityBody(b: unknown, tid: string): ActivityEventIn[] {
  if (!plainObj(b)) throw new ActivityInvalid("请求体须为对象");
  const keys = Object.keys(b).sort().join(",");
  if (keys !== "events,tid") throw new ActivityInvalid("只收 tid 与 events 两个键");
  if (b.tid !== tid) throw new ActivityInvalid("tid 与设备证书不符");
  if (!Array.isArray(b.events) || b.events.length < 1 || b.events.length > EVENT_LIMITS.batchMax) throw new ActivityInvalid(`events 须为 1～${EVENT_LIMITS.batchMax} 条`);
  return b.events.map((e, n) => {
    if (!plainObj(e)) throw new ActivityInvalid(`第 ${n + 1} 条不是对象`);
    const type = e.type as ActivityType;
    if (!(ACTIVITY_TYPES as readonly string[]).includes(type as string)) throw new ActivityInvalid(`第 ${n + 1} 条类型不认识`);
    const want = ["at", "id", "type", ...EXTRA[type]].sort().join(",");
    if (Object.keys(e).sort().join(",") !== want) throw new ActivityInvalid(`第 ${n + 1} 条的键须恰为 ${want}`);
    if (typeof e.id !== "string" || !ID_RE.test(e.id)) throw new ActivityInvalid(`第 ${n + 1} 条编号格式不对`);
    if (typeof e.at !== "string" || e.at.length > 40 || !ISO_RE.test(e.at) || !Number.isFinite(Date.parse(e.at))) throw new ActivityInvalid(`第 ${n + 1} 条时刻格式不对`);
    const a: ActivityAttrs = {};
    if (type === "task.started") {
      if (typeof e.matter_first !== "boolean") throw new ActivityInvalid(`第 ${n + 1} 条 matter_first 须为布尔`);
      a.matter_first = e.matter_first;
    } else if (type === "task.finished") {
      if (typeof e.result !== "string" || !RESULTS.has(e.result)) throw new ActivityInvalid(`第 ${n + 1} 条 result 不认识`);
      if (!intRange(e.deliverables, 0, 20)) throw new ActivityInvalid(`第 ${n + 1} 条 deliverables 须为 0～20 的整数`);
      if (!intRange(e.attempt, 1, 20)) throw new ActivityInvalid(`第 ${n + 1} 条 attempt 须为 1～20 的整数`);
      Object.assign(a, { result: e.result, deliverables: e.deliverables, attempt: e.attempt });
    } else if (type === "deliverable.exported") {
      if (e.action !== "download" && e.action !== "external_send") throw new ActivityInvalid(`第 ${n + 1} 条 action 须为 download 或 external_send`);
      a.action = e.action;
    }
    return { id: e.id, type, at: Date.parse(e.at), a };
  });
}
/**
 * 时钟校正（A3 §3.4）：能送达的批次签名时刻与云端相差 ≤ 5 分钟（设备签名要求），offset = 收到时刻 − 签名时刻，
 * at_adj = min(at + offset, 收到时刻)；at 晚于签名时刻（本机时钟往回调过）标 skew、按收到时刻记。
 */
export function adjustAt(atClient: number, signedTs: number, recv: number): { at: number; skew: boolean } {
  if (!Number.isFinite(signedTs) || atClient > signedTs) return { at: recv, skew: true };
  return { at: Math.min(atClient + (recv - signedTs), recv), skew: false };
}

export interface ActivityEventRow {
  v: 1;
  id: string;
  tid: string;
  dev: string;
  uid: string;
  aid: string | null;
  type: ActivityType;
  at_adj: string;
  at_client: string;
  recv_at: string;
  day: string;
  a: ActivityAttrs;
  f?: ["skew"];
}
export interface EventCounts {
  started: number;
  done_ok: number;
  done_other: number;
  approved: number;
  exported: number;
  matters_first: number;
}
const emptyCounts = (): EventCounts => ({ started: 0, done_ok: 0, done_other: 0, approved: 0, exported: 0, matters_first: 0 });
/** 有效任务完成：succeeded / partial 且至少 1 份成果（A3 §2.3） */
export const taskDoneOk = (r: Pick<ActivityEventRow, "type" | "a">): boolean => r.type === "task.finished" && (r.a.result === "succeeded" || r.a.result === "partial") && (r.a.deliverables ?? 0) >= 1;
const isDelivery = (r: Pick<ActivityEventRow, "type">) => r.type === "deliverable.approved" || r.type === "deliverable.exported";

interface DayLine {
  v: 1;
  tid: string;
  aid: string | null;
  uid: string | null;
  day: string;
  k: "qa" | "task";
  at: string;
}

/**
 * 活跃索引与事件流水（只追加文件 + 内存索引）。没有目录 = 只在内存（开发与测试）。
 * 未来“账本入库”时换 PostgreSQL 实现同一接口（A3 §3.5 的 activity_event / activity_member_day）。
 */
export class ActivityBook {
  readonly dir: string | null;
  private readonly now: () => number;
  /** 每次索引或事件有变 +1（读时计算的缓存键） */
  version = 0;
  private readonly memberDays = new Map<string, Map<number, DayMark>>();
  private readonly memberLast = new Map<string, string>();
  private ledgerSinceN: number | null = null;
  private builtAt: string | null = null;
  private readonly seen = new Set<string>();
  private readonly counts = new Map<string, Map<number, EventCounts>>();
  private readonly firstTaskDone = new Map<string, string>();
  private readonly firstDelivery = new Map<string, string>();
  private readonly sinceMember = new Map<string, number>();
  private readonly sinceTenant = new Map<string, number>();
  private readonly deviceDay = new Map<string, number>();
  private readonly floodNoted = new Set<string>();
  loadErrors = 0;
  writeErrors = 0;

  constructor(o: { dir?: string | null; now?: () => number } = {}) {
    this.dir = o.dir ?? null;
    this.now = o.now ?? Date.now;
    if (!this.dir) return;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const cov = this.readCoverage();
    if (cov) {
      this.ledgerSinceN = cov.ledger_since ? dayNum(cov.ledger_since) : null;
      this.builtAt = cov.index_built_at;
      for (const f of readdirSync(this.dir).filter((x) => /^days-\d{4}\.jsonl$/.test(x)).sort()) this.readLines(join(this.dir, f), (x: DayLine) => this.markDay(x.tid, memberKeyOf(x.aid, x.uid), dayNum(x.day), x.k === "qa", x.at));
    }
    const cutoff = ((d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`)(new Date(Date.UTC(Number(dayOf(this.now()).slice(0, 4)), Number(dayOf(this.now()).slice(5, 7)) - 1 - (EVENT_RETENTION_MONTHS - 1), 15)));
    for (const f of readdirSync(this.dir).filter((x) => /^events-\d{4}-\d{2}\.jsonl$/.test(x) && x.slice(7, 14) >= cutoff).sort()) this.readLines(join(this.dir, f), (x: ActivityEventRow) => x && x.v === 1 && typeof x.id === "string" && this.indexEvent(x));
  }

  private readCoverage(): { ledger_since: string | null; index_built_at: string | null } | null {
    if (!this.dir) return null;
    const f = join(this.dir, "coverage.json");
    if (!existsSync(f)) return null;
    try {
      const c = JSON.parse(readFileSync(f, "utf8"));
      return c && c.v === 1 ? { ledger_since: typeof c.ledger_since === "string" ? c.ledger_since : null, index_built_at: typeof c.index_built_at === "string" ? c.index_built_at : null } : null;
    } catch {
      return null;
    }
  }
  private readLines<T>(file: string, cb: (x: T) => unknown): void {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      try {
        cb(JSON.parse(line) as T);
      } catch {
        this.loadErrors += 1;
      }
    }
  }
  private appendLines(file: string, lines: string[]): void {
    const fd = openSync(file, "a", 0o600);
    try {
      writeSync(fd, lines.join("\n") + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  /** 置位（内存）；返回这一类是不是第一次（要写一行索引） */
  private markDay(tid: string, mk: string | null, n: number, qa: boolean, at: string): boolean {
    if (!mk || !Number.isFinite(n)) return false;
    const key = `${tid}\u0000${mk}`;
    let m = this.memberDays.get(key);
    if (!m) this.memberDays.set(key, (m = new Map()));
    const e = m.get(n);
    let fresh = false;
    if (!e) {
      m.set(n, { qa, task: !qa, at });
      fresh = true;
    } else {
      if (qa && !e.qa) (e.qa = true, (fresh = true));
      if (!qa && !e.task) (e.task = true, (fresh = true));
      if (at < e.at) e.at = at;
    }
    const last = this.memberLast.get(key);
    if (!last || at > last) this.memberLast.set(key, at);
    return fresh;
  }

  /**
   * 启动时调用：索引缺失（没有 coverage）或账本里有比索引记的更早的日子（补回了旧月份文件）就从账本全量重建；
   * 否则用账本已载入内存的行（当月与上月）补齐——账本 fsync 之后、索引写入之前崩溃的那几行不丢，“最近有效使用”时刻也按真实最后一行刷新。
   */
  ensureIndex(ledger: UsageBook): void {
    if (!this.dir || this.builtAt === null) {
      this.rebuild(ledger);
      return;
    }
    const loaded = ledger.loadedRows();
    const earliest = loaded.reduce<number | null>((m, r) => ((n) => (m === null || n < m ? n : m))(dayNum(r.day)), null);
    if (earliest !== null && (this.ledgerSinceN === null || earliest < this.ledgerSinceN)) {
      // 内存里有比索引记的更早的行：只可能是补回了旧文件或索引落后——全量重建
      this.rebuild(ledger);
      return;
    }
    this.noteLedger(loaded);
  }

  /** 从账本全量重建人日索引（A3 §3.7；运营 POST /v1/ops/activity/rebuild 也走这里）。 */
  rebuild(ledger: UsageBook): { ledger_since: string | null; rows_scanned: number; member_days: number; built_at: string } {
    this.memberDays.clear();
    this.memberLast.clear();
    let since: number | null = null;
    const lines = new Map<string, string[]>();
    const scan = ledger.forEachRow((r) => {
      const n = dayNum(r.day);
      if (!Number.isFinite(n)) return;
      if (since === null || n < since) since = n;
      if (!effectiveRow(r)) return;
      if (this.markDay(r.tid, memberKeyOf(r.aid, r.uid), n, r.qa === true, r.at)) {
        const y = r.day.slice(0, 4);
        lines.set(y, [...(lines.get(y) ?? []), JSON.stringify({ v: 1, tid: r.tid, aid: r.aid, uid: r.uid, day: r.day, k: r.qa ? "qa" : "task", at: r.at } satisfies DayLine)]);
      }
    });
    this.ledgerSinceN = since;
    this.builtAt = new Date(this.now()).toISOString();
    if (this.dir) {
      for (const f of readdirSync(this.dir).filter((x) => /^days-\d{4}\.jsonl$/.test(x))) if (!lines.has(f.slice(5, 9))) rmSync(join(this.dir, f), { force: true });
      for (const [y, ls] of lines) {
        const tmp = join(this.dir, `days-${y}.jsonl.tmp`);
        writeFileSync(tmp, ls.join("\n") + "\n", { mode: 0o600 });
        renameSync(tmp, join(this.dir, `days-${y}.jsonl`));
      }
      this.writeCoverage();
    }
    this.version += 1;
    let md = 0;
    for (const m of this.memberDays.values()) md += m.size;
    return { ledger_since: since === null ? null : dayStr(since), rows_scanned: scan.rows, member_days: md, built_at: this.builtAt };
  }
  private writeCoverage(): void {
    if (!this.dir) return;
    const tmp = join(this.dir, "coverage.json.tmp");
    writeFileSync(tmp, JSON.stringify({ v: 1, ledger_since: this.ledgerSinceN === null ? null : dayStr(this.ledgerSinceN), index_built_at: this.builtAt }), { mode: 0o600 });
    renameSync(tmp, join(this.dir, "coverage.json"));
  }

  /**
   * 账本钩子：/v1/quota/settle 与 /v1/ops/usage/backfill 入账后的**新行**（已按请求编号去重）逐行交来；有效行按天置位、每成员每天每类第一条写一行索引。
   * 写索引失败不影响入账（账本已 fsync）：内存照常更新、计 writeErrors，下次启动由账本补齐。
   */
  noteLedger(rows: readonly UsageRow[]): void {
    const lines = new Map<string, string[]>();
    let changed = false;
    for (const r of rows) {
      const n = dayNum(r.day);
      if (!Number.isFinite(n)) continue;
      if (this.ledgerSinceN === null || n < this.ledgerSinceN) {
        this.ledgerSinceN = n;
        changed = true;
        if (this.dir && this.builtAt !== null) this.safe(() => this.writeCoverage());
      }
      if (!effectiveRow(r)) continue;
      const key = `${r.tid}\u0000${memberKeyOf(r.aid, r.uid)}`;
      const before = this.memberLast.get(key);
      if (this.markDay(r.tid, memberKeyOf(r.aid, r.uid), n, r.qa === true, r.at)) {
        const y = r.day.slice(0, 4);
        lines.set(y, [...(lines.get(y) ?? []), JSON.stringify({ v: 1, tid: r.tid, aid: r.aid, uid: r.uid, day: r.day, k: r.qa ? "qa" : "task", at: r.at } satisfies DayLine)]);
        changed = true;
      } else if (this.memberLast.get(key) !== before) changed = true;
    }
    if (this.dir) for (const [y, ls] of lines) this.safe(() => this.appendLines(join(this.dir!, `days-${y}.jsonl`), ls));
    if (changed) this.version += 1;
  }
  private safe(f: () => void): void {
    try {
      f();
    } catch {
      this.writeErrors += 1;
    }
  }

  // ─── 事件 ───
  has(tid: string, dev: string, id: string): boolean {
    return this.seen.has(`${tid}\u0000${dev}\u0000${id}`);
  }
  /** 这台设备在某个北京时间日（按收到日）已收的事件数（每天 ≤ 500） */
  deviceDayCount(tid: string, dev: string, day: string): number {
    return this.deviceDay.get(`${tid}\u0000${dev}\u0000${day}`) ?? 0;
  }
  /** 超量告警每设备每天至多一条：第一次返回 true */
  noteFlood(tid: string, dev: string, day: string): boolean {
    const k = `${tid}\u0000${dev}\u0000${day}`;
    if (this.floodNoted.has(k)) return false;
    this.floodNoted.add(k);
    return true;
  }
  /** 追加事件（先 fsync 再进内存；写盘失败抛错，内存不变——调用方回 500，客户端下次再发） */
  appendEvents(rows: readonly ActivityEventRow[]): void {
    if (!rows.length) return;
    if (this.dir) {
      const byMonth = new Map<string, string[]>();
      for (const r of rows) byMonth.set(r.day.slice(0, 7), [...(byMonth.get(r.day.slice(0, 7)) ?? []), JSON.stringify(r)]);
      for (const [m, ls] of byMonth) this.appendLines(join(this.dir, `events-${m}.jsonl`), ls);
    }
    for (const r of rows) this.indexEvent(r);
    this.version += 1;
  }
  private indexEvent(r: ActivityEventRow): void {
    const sk = `${r.tid}\u0000${r.dev}\u0000${r.id}`;
    if (this.seen.has(sk)) return;
    this.seen.add(sk);
    const mk = memberKeyOf(r.aid, r.uid);
    const n = dayNum(r.day);
    const key = `${r.tid}\u0000${mk}`;
    let m = this.counts.get(key);
    if (!m) this.counts.set(key, (m = new Map()));
    const c = m.get(n) ?? (m.set(n, emptyCounts()), m.get(n)!);
    if (r.type === "task.started") (c.started += 1, r.a.matter_first && (c.matters_first += 1));
    else if (r.type === "task.finished") taskDoneOk(r) ? (c.done_ok += 1) : (c.done_other += 1);
    else if (r.type === "deliverable.approved") c.approved += 1;
    else c.exported += 1;
    if (taskDoneOk(r) && (!this.firstTaskDone.has(key) || r.at_adj < this.firstTaskDone.get(key)!)) this.firstTaskDone.set(key, r.at_adj);
    if (isDelivery(r) && (!this.firstDelivery.has(key) || r.at_adj < this.firstDelivery.get(key)!)) this.firstDelivery.set(key, r.at_adj);
    const recvDay = dayNumOfIso(r.recv_at);
    const since = Math.min(n, recvDay);
    if (!this.sinceMember.has(key) || since < this.sinceMember.get(key)!) this.sinceMember.set(key, since);
    if (!this.sinceTenant.has(r.tid) || since < this.sinceTenant.get(r.tid)!) this.sinceTenant.set(r.tid, since);
    const dk = `${r.tid}\u0000${r.dev}\u0000${dayOf(Date.parse(r.recv_at))}`;
    this.deviceDay.set(dk, (this.deviceDay.get(dk) ?? 0) + 1);
  }

  // ─── 读 ───
  daysOf(tid: string, mk: string): DaySet | undefined {
    return this.memberDays.get(`${tid}\u0000${mk}`);
  }
  lastOf(tid: string, mk: string): string | null {
    return this.memberLast.get(`${tid}\u0000${mk}`) ?? null;
  }
  /** 索引里出现过的这家租户的成员身份键（含没有账号的 u:成员编号） */
  memberKeysOf(tid: string): string[] {
    const p = `${tid}\u0000`;
    const out = new Set<string>();
    for (const k of this.memberDays.keys()) if (k.startsWith(p)) out.add(k.slice(p.length));
    for (const k of this.counts.keys()) if (k.startsWith(p)) out.add(k.slice(p.length));
    return [...out];
  }
  /** 日期范围内的事件计数；这个成员身份从没上报过事件 → null（客户端未升级，界面写“—”，不写 0） */
  countsOf(tid: string, mk: string, from: number, to: number): EventCounts | null {
    const m = this.counts.get(`${tid}\u0000${mk}`);
    if (!m) return null;
    const s = emptyCounts();
    for (const [d, c] of m) if (d >= from && d <= to) for (const k of Object.keys(s) as (keyof EventCounts)[]) s[k] += c[k];
    return s;
  }
  firstTaskDoneOf(tid: string, mk: string): string | null {
    return this.firstTaskDone.get(`${tid}\u0000${mk}`) ?? null;
  }
  firstDeliveryOf(tid: string, mk: string): string | null {
    return this.firstDelivery.get(`${tid}\u0000${mk}`) ?? null;
  }
  eventsSinceOf(tid: string, mk: string): number | null {
    return this.sinceMember.get(`${tid}\u0000${mk}`) ?? null;
  }
  eventsSinceTenant(tid: string): number | null {
    return this.sinceTenant.get(tid) ?? null;
  }
  eventsSinceAll(tids?: ReadonlySet<string>): number | null {
    let m: number | null = null;
    for (const [tid, d] of this.sinceTenant) if ((!tids || tids.has(tid)) && (m === null || d < m)) m = d;
    return m;
  }
  coverage(): { ledger_since: string | null; index_built_at: string | null } {
    return { ledger_since: this.ledgerSinceN === null ? null : dayStr(this.ledgerSinceN), index_built_at: this.builtAt };
  }
  get ledgerSince(): number | null {
    return this.ledgerSinceN;
  }
  get eventsSeen(): number {
    return this.seen.size;
  }
}

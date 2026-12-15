/**
 * 个人用量口径（第 66 批 V40 P0-5；第 68 批重构）。纯函数，“设置 · 套餐与用量”页、首页额度提示条、用户菜单与用例共用。
 *
 * 只讲“我”：比例全部来自控制面按逐请求账本算出的值（/v1/quota 的 personal 块；旧云端回退到 own / firm），不做金额或点数换算。
 * 第 68 批核对出的三处口径偏差，在客户端这样收口（控制面根治写在 research/…V42…/impl-usage.md）：
 *   1) 明细每行的 charge_ratio 按“个人上限 ?? 每席位额度”算，大数字按 personal 的分母算（单席位含加量）——用 rowScale 折到同一分母；
 *   2) firm.in_flight_ratio 是全所在途 ÷ 全所额度——只有单席位（分母相同、在途就是本人的）才画进个人条；
 *   3) 5 小时窗口与旧云端的 models / firm.used_ratio 是全所数——多人律所不显示（被窗口卡住时只说状态）。
 */
import type { QuotaStatus, UsagePageRow } from "../api.ts";
import { fmtPct, modelLabel } from "./firm-usage.ts";

type Paused = "allowance" | "cap" | "burst" | "seat";

/** 个人用量比例（旧云端没有 personal 时）：有个人上限或多人律所用本人分母（own）；单人工作室的本期额度就是本人套餐。 */
export function personalUsedRatio(q: Pick<QuotaStatus, "firm" | "own">): number {
  if (q.own && (q.own.denominator === "account_limit" || (q.firm?.seats ?? 1) > 1)) return q.own.used_ratio;
  return q.firm?.used_ratio ?? q.own?.used_ratio ?? 0;
}

export interface PersonalView {
  /** 本期已用（占本人本期额度）。 */
  used: number;
  /** 进行中任务的预留（只在单席位时有值，见文件头 2）。 */
  inFlight: number;
  /** 1 − 已用 − 预留：条上空着的部分。 */
  available: number;
  /** 本期此刻真正还能用的：被额度、上限、个人额度卡住时取云端算的值；5 小时窗口是短期限制，单独一行，不压低月度剩余。 */
  left: number;
  /** 云端算的“此刻还能用多少”（含 5 小时窗口）；旧云端为 null。 */
  now: number | null;
  limitedBy: Paused | null;
  paused: Paused | null;
  /** 单席位：本所额度就是本人额度，5 小时窗口、在途、旧云端按模型都是本人的。 */
  solo: boolean;
  /**
   * 本人分母是不是一道真的限制：单席位、设了个人上限、或套餐让每人额度对个人生效。多人律所里没设个人上限时，分母只是“每人份额”
   * （用超了照样能用律所共用的额度，以云端暂停为准）——这时用到 100% 不算用完、不报“不足 10%”。
   */
  capped: boolean;
}

/** 个人口径（新云端给 personal；旧云端回退）。 */
export function personalView(q: QuotaStatus): PersonalView {
  const p = q.personal;
  const solo = (q.firm?.seats ?? 1) <= 1;
  // 第 68 批：新云端直接给本人的在途预留（personal.in_flight_ratio，同一分母）；旧云端只有全所在途，只在单席位时采用
  const inFlight = typeof p?.in_flight_ratio === "number" && Number.isFinite(p.in_flight_ratio) ? Math.max(0, p.in_flight_ratio) : solo ? Math.max(0, q.firm?.in_flight_ratio ?? 0) : 0;
  const used = Math.max(0, p ? p.used_ratio : personalUsedRatio(q));
  const available = Math.max(0, 1 - Math.min(1, used) - inFlight);
  const now = p ? p.remaining_ratio : null;
  const limitedBy = p?.limited_by ?? null;
  const left = now !== null && limitedBy !== null && limitedBy !== "burst" ? Math.max(0, Math.min(available, now)) : available;
  const capped = solo || !q.own || q.own.enforced || q.own.denominator === "account_limit";
  return { used, inFlight, available, left, now, limitedBy, paused: (p ? p.paused : q.firm?.paused) ?? null, solo, capped };
}

/** 5 小时窗口一栏只用窗口自己的分母（窗口上限 = 本期额度的 pct%）：已用、预留、此刻还可用都折到窗口上。 */
export function burstView(b: { pct: number; used_ratio: number }, v: Pick<PersonalView, "inFlight" | "now" | "limitedBy">): { used: number; inFlight: number; available: number } {
  const cap = b.pct > 0 ? b.pct / 100 : 1;
  const used = Math.max(0, b.used_ratio);
  const inFlight = Math.min(Math.max(0, 1 - used), v.inFlight / cap);
  const available = v.limitedBy === "burst" && v.now !== null ? Math.max(0, Math.min(1, v.now / cap)) : Math.max(0, 1 - used - inFlight);
  return { used, inFlight, available };
}

/** 主色调：用完或被停（额度、上限、个人额度）= full；用到 80% 或剩不到 10% = high。5 小时放缓不把整月染红（那一行自己显示）。 */
export function usageTone(v: Pick<PersonalView, "used" | "left" | "paused" | "capped">): "ok" | "high" | "full" {
  if (v.paused === "allowance" || v.paused === "cap" || v.paused === "seat") return "full";
  if (v.capped && (v.used >= 1 || v.left <= 0)) return "full";
  if (v.used >= 0.8 || (v.capped && v.left < 0.1)) return "high";
  return "ok";
}

/** 页面顶上的一句状态（没有要说的为 null）。resetText 形如“12 月 1 日 00:00”。 */
export function usageStatus(q: QuotaStatus, v: PersonalView, resetText: string, burstBack: string): { tone: "stop" | "warn"; text: string } | null {
  const per = q.period?.kind === "week" ? "本周" : "本月";
  const after = resetText ? `${resetText} 重置后恢复` : "下期重置后恢复";
  // 第 74 批 FX2（D-329）：没有任何 AI 额度（离所工作室的“无 AI 额度”套餐）——不写“用完”“重置后恢复”
  if (q.firm?.no_allowance) return { tone: "stop", text: "这个工作空间没有 AI 额度，新任务暂不能发起：要用 AI 请购买套餐或联系中软（本机的事项和文件照常可用）。" };
  if (v.paused === "allowance" || (v.paused === null && v.capped && v.used >= 1)) return { tone: "stop", text: `${per}额度已用完，新任务暂不能发起；${after}。需要更多额度，请联系客户经理或客服。` };
  if (v.paused === "cap") return { tone: "stop", text: `已到管理员设定的${per}上限，新任务暂不能发起；${after}。` };
  if (v.paused === "seat") return { tone: "stop", text: `你的个人额度已用完，新任务暂不能发起；${after}。` };
  if (v.paused === "burst") return { tone: "warn", text: `最近 ${q.burst?.hours ?? 5} 小时用量较多，AI 处理暂时放缓${burstBack ? `，${burstBack} 起恢复` : "，稍后自动恢复"}。` };
  if (!v.capped && v.used >= 1) return { tone: "warn", text: `已超出你${per}的个人份额；律所共用额度还有余量时可以继续使用。` };
  if (v.capped && v.left < 0.1) return { tone: "warn", text: `${per}剩余不足 ${fmtPct(0.1)}；需要更多额度，请联系客户经理或客服。` };
  return null;
}

/** 剩余被别的约束压低时的说明（left 明显小于 available）。 */
export function limitedNote(v: Pick<PersonalView, "left" | "available" | "limitedBy">): string | null {
  if (v.available - v.left < 0.005) return null;
  if (v.limitedBy === "cap") return "受管理员设定的上限限制";
  if (v.limitedBy === "seat") return "受个人额度限制";
  if (v.limitedBy === "allowance") return "受律所共用额度限制";
  return null;
}

/**
 * 明细行“计入额度”的分母折算系数（文件头 1）：行的 charge_ratio 按 own 的分母算，大数字按 personal 的分母算；
 * 两者的分子是同一笔本人用量，所以 系数 = personal 已用 ÷ own 已用。控制面改成同一分母后会带 ratio_basis = "personal"，此时不再折算。
 */
export function rowScale(q: QuotaStatus): number {
  if ((q as { ratio_basis?: string }).ratio_basis === "personal") return 1;
  const own = q.own?.used_ratio ?? 0;
  const mine = personalView(q).used;
  if (!(own > 0) || !(mine > 0)) return 1;
  return mine / own;
}

/** 明细一行（own_recent 与翻页行合并后的统一形态）。 */
export type UsageRow = Pick<UsagePageRow, "at" | "kind" | "alias" | "label" | "tokens_in" | "tokens_cached" | "tokens_out" | "outcome" | "partial" | "estimated" | "where"> & {
  charge_ratio?: number;
  /** 旧云端 own_recent 才有（内部单位）；只用来判断“是否计入”，不显示。 */
  charge?: number;
  pending?: boolean;
  in_period?: boolean;
};

/** 明细“计入额度”一格：counted = 计入了本期额度；text 是百分比或“未计入”的原因。不出现金额与原始计数。 */
export function rowCharge(r: UsageRow, scale: number): { counted: boolean; text: string } {
  if (r.partial) return { counted: false, text: "未计入 · 中途中断" };
  if (r.pending) return { counted: false, text: "未计入 · 待核对" };
  const ratio = typeof r.charge_ratio === "number" ? r.charge_ratio * scale : null;
  const zero = ratio !== null ? ratio <= 0 : r.charge === 0;
  if (r.outcome !== "ok" && zero) return { counted: false, text: "未计入 · 未成功" };
  if (ratio === null) return { counted: true, text: "已计入" };
  // 第 74 批修复 FX5（真实端到端验收 B·QB-2）：成功且有用量（有 token）、比例小到云端舍成 0 的一行写“<0.1%”，不写“0%”（易被读成不计费）
  if (ratio <= 0 && r.outcome === "ok" && (r.tokens_in ?? 0) + (r.tokens_out ?? 0) > 0) return { counted: true, text: `<0.1%${r.estimated ? "（估算）" : ""}` };
  return { counted: true, text: `${fmtPct(ratio)}${r.estimated ? "（估算）" : ""}` };
}

/**
 * 套餐说明给律师看的版本：去掉金额与原始计数（“84 元额度（按价目计）”“2,000 万 token”），只留时长与“审合同约 N 单、问答可用数百次”这类说法。
 * 第 74 批（D-322）：缺省说明改为按“审合同（含修订稿）”实测的口径（修复 FX5 起按两次实测写区间，如“约 2～3 单”）；线上已存的旧说明（“约 10 单常规任务”）由运维在控制台改，这里不替它改写。
 */
export function planNoteText(note: string | null | undefined): string {
  return String(note ?? "")
    .replace(/[\d,.]+\s*元额度（按价目计）/g, "")
    .replace(/[\d,.]+\s*[万亿]?\s*tokens?/gi, "")
    .replace(/[，,]\s*(?=[，,]|$)/g, "")
    .replace(/^[，,\s]+/, "")
    // 去掉计数后留在逗号前的空格（“每席位每月 ，审合同…” → “每席位每月，审合同…”）
    .replace(/\s+([，,])/g, "$1")
    .trim();
}

/**
 * 第 74 批 FX9（产品评分 M5，D-322）：试用期“套餐与用量”页写试用额度大约够做多少（律师原来看不到这句）。
 * 云端下发的套餐说明里有这一段（“审合同（含修订稿）约 2～3 单，问答可用数百次”）时以云端为准；没有时用与控制面缺省目录同一句。纯函数。
 */
export const TRIAL_CAPACITY_DEFAULT = "约 2～3 单审合同（含修订稿），问答可用数百次";
export function trialCapacityText(note: string | null | undefined): string {
  const n = planNoteText(note)
    .replace(/^自助注册试用\s*\d+\s*天[，,]?\s*/, "")
    .trim();
  return n && /审合同|问答/.test(n) && /单|次/.test(n) ? n : TRIAL_CAPACITY_DEFAULT;
}

const DAY = 86_400_000;
const bj = (iso: string | null | undefined): Date | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t + 8 * 3600_000) : null;
};
const pad = (n: number) => String(n).padStart(2, "0");

/** 北京时间“HH:mm”。 */
export function bjClock(iso: string | null | undefined): string {
  const d = bj(iso);
  return d ? `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : "";
}

/** 北京时间“M 月 D 日 HH:mm”。 */
export function bjDayTime(iso: string | null | undefined): string {
  const d = bj(iso);
  return d ? `${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日 ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : "";
}

/** 距重置还有多久：“还有 4 天”“还有 5 小时”“不到 1 小时”；已过或没有时刻为空串。 */
export function resetCountdown(resetsAt: string | null | undefined, nowMs: number): string {
  const t = resetsAt ? Date.parse(resetsAt) : NaN;
  if (!Number.isFinite(t) || t <= nowMs) return "";
  const ms = t - nowMs;
  if (ms >= DAY) return `还有 ${Math.floor(ms / DAY)} 天`;
  if (ms >= 3600_000) return `还有 ${Math.floor(ms / 3600_000)} 小时`;
  return "不到 1 小时";
}

/** 本期时间已过去多少（0–1），给进度条上的“今天”刻度用；没有周期为 null。 */
export function periodElapsed(p: QuotaStatus["period"] | undefined, nowMs: number): number | null {
  const s = p?.start ? Date.parse(p.start) : NaN;
  const e = p?.resets_at ? Date.parse(p.resets_at) : NaN;
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
  return Math.min(1, Math.max(0, (nowMs - s) / (e - s)));
}

/** 明细按北京日期分组（新的在前，组内保持原顺序）：“今天”“昨天”“11 月 24 日”；earlier = 整组都不在本期。 */
export function dayGroups<T extends { at: string; in_period?: boolean }>(rows: T[], nowMs: number): { key: string; label: string; earlier: boolean; rows: T[] }[] {
  const out: { key: string; label: string; earlier: boolean; rows: T[] }[] = [];
  const today = bj(new Date(nowMs).toISOString())!;
  const dayKey = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const tk = dayKey(today);
  const yk = dayKey(new Date(today.getTime() - DAY));
  for (const r of rows) {
    const d = bj(r.at);
    const key = d ? dayKey(d) : "—";
    let g = out[out.length - 1];
    if (!g || g.key !== key) {
      const label = !d ? "时间不详" : key === tk ? "今天" : key === yk ? "昨天" : d.getUTCFullYear() === today.getUTCFullYear() ? `${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日` : `${d.getUTCFullYear()} 年 ${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日`;
      g = { key, label, earlier: true, rows: [] };
      out.push(g);
    }
    g.rows.push(r);
    if (r.in_period !== false) g.earlier = false;
  }
  return out;
}

/**
 * 本人本期按模型（新云端 own_models；旧云端只有单席位时 models 才是本人的）。份额从大到小，去掉 0。
 * 第 69 批：ratio = 计入本人额度的比例（云端 own_models.used_ratio，与大数字同一分母、各模型之和 = 已用）；旧云端没有为 null（界面改按处理量份额说）。
 */
export function ownModels(q: QuotaStatus, v: Pick<PersonalView, "solo">): { alias: string; label: string; share: number; requests: number; ratio: number | null }[] {
  const src: { alias: string; label?: string; share: number; requests: number; used_ratio?: number }[] = q.own_models ?? (v.solo ? (q.models ?? []) : []);
  return src
    .filter((m) => m.share > 0 || (m.used_ratio ?? 0) > 0)
    .map((m) => ({ alias: m.alias, label: m.label ?? modelLabel(m.alias), share: m.share, requests: m.requests, ratio: typeof m.used_ratio === "number" && Number.isFinite(m.used_ratio) ? Math.max(0, m.used_ratio) : null }))
    .sort((a, b) => (b.ratio ?? b.share) - (a.ratio ?? a.share) || b.share - a.share);
}

// ─── 第 69 批（V43）：每日用量、节奏、用途 ───

/** 北京日期键 YYYY-MM-DD。 */
export function bjDayKey(ms: number): string {
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}
/** 北京“M 月 D 日”（按日期键）。 */
export function dayLabel(key: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  return m ? `${Number(m[2])} 月 ${Number(m[3])} 日` : key;
}

export interface DayBar {
  day: string;
  /** 本期第几天（1 起）。 */
  n: number;
  /** 计入额度占本人分母的比例（未来的日子为 0）。 */
  ratio: number;
  requests: number;
  qa: number;
  today: boolean;
  future: boolean;
}

/**
 * 本期每天一格（第 69 批）：云端 personal.daily（只含有调用的日子）铺到本期每一天上；没有用量的日子 ratio = 0，今天之后的日子标 future。
 * even = 每天用多少恰好在本期末用完（1 ÷ 本期天数，同一分母）；top = 纵轴上沿（最高的一天与 even 取大）。旧云端没有 daily 时为 null——不拿最近 20 条明细去拼。
 */
export function dailySeries(q: QuotaStatus, nowMs: number): { bars: DayBar[]; even: number; top: number; active: number } | null {
  const daily = q.personal?.daily;
  const s = q.period?.start ? Date.parse(q.period.start) : NaN;
  const e = q.period?.resets_at ? Date.parse(q.period.resets_at) : NaN;
  if (!Array.isArray(daily) || !Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
  const by = new Map(daily.map((d) => [d.day, d]));
  const today = bjDayKey(nowMs);
  const bars: DayBar[] = [];
  // 每天取北京中午，避开跨日边界；周期起止都是北京零点
  for (let t = s + 12 * 3600_000, n = 1; t < e && n <= 62; t += DAY, n++) {
    const day = bjDayKey(t);
    const d = by.get(day);
    bars.push({ day, n, ratio: Math.max(0, d?.ratio ?? 0), requests: d?.requests ?? 0, qa: d?.qa_requests ?? 0, today: day === today, future: day > today });
  }
  if (bars.length === 0) return null;
  const even = 1 / bars.length;
  const peak = bars.reduce((m, b) => Math.max(m, b.ratio), 0);
  return { bars, even, top: Math.max(peak, even) * 1.12, active: bars.filter((b) => b.requests > 0).length };
}

/** 一天的读数：“11 月 24 日 · 4.2% · 38 次调用（任务 35 · 问答 3）”拆成几段，界面自己排。 */
export function dayReadout(b: Pick<DayBar, "day" | "ratio" | "requests" | "qa" | "today">): { when: string; pct: string; calls: string } {
  const task = b.requests - b.qa;
  const parts = b.requests === 0 ? "没有调用" : b.qa > 0 && task > 0 ? `${b.requests} 次调用（任务 ${task} · 问答 ${b.qa}）` : `${b.requests} 次${b.qa > 0 ? "问答" : "任务"}调用`;
  return { when: b.today ? `今天 · ${dayLabel(b.day)}` : dayLabel(b.day), pct: b.requests === 0 ? "0%" : fmtPct(b.ratio), calls: parts };
}

export interface Pace {
  tone: "ok" | "tight" | "fast" | "out" | "idle";
  /** 两个字的判断：宽裕 / 偏紧 / 偏快 / 已用完 / 还没用。 */
  label: string;
  /** 一句依据。 */
  text: string;
  /** 本期时间已过（0–1）。 */
  elapsed: number;
}

/**
 * 节奏（第 69 批）：本期时间过了多少 vs 额度用了多少，按日均推到期末。日均 = 已用 ÷ 已用的天数——从本期开始或第一次用的那天算起（取晚者；
 * 月中才注册的人不被整月摊薄），至少按 1 天算。推到期末 ≤ 85% 宽裕、≤ 100% 偏紧、超过则偏快并给出约哪天用完。都是云端真实计量算出的估计，不是额度承诺。
 */
export function paceView(q: QuotaStatus, v: Pick<PersonalView, "used" | "capped">, nowMs: number): Pace | null {
  const elapsed = periodElapsed(q.period, nowMs);
  const s = q.period?.start ? Date.parse(q.period.start) : NaN;
  const e = q.period?.resets_at ? Date.parse(q.period.resets_at) : NaN;
  if (elapsed === null || !Number.isFinite(s) || !Number.isFinite(e)) return null;
  const per = q.period?.kind === "week" ? "本周" : "本月";
  const share = v.capped ? "额度" : "个人份额";
  // 用完时上面的状态句已经说了何时恢复，这里只补“时间走到哪”，不重复
  if (v.capped && v.used >= 1) return { tone: "out", label: "已用完", text: `${per}时间已过 ${fmtPct(elapsed)}，重置前新任务暂不能发起`, elapsed };
  if (v.used <= 0) return { tone: "idle", label: "还没用", text: `${per}还没有计入${share}的调用`, elapsed };
  const end = q.period?.kind === "week" ? "周末" : "月底";
  const daily = q.personal?.daily;
  // 旧云端没有按日聚合：不推算期末，只把“时间走到哪”和“额度用到哪”并排说（第三轮，独立评审 R2-2：原来这里按本期开始推算，与新云端口径不一）
  // 第四轮（独立评审 R3-4）：旧云端不下判断（没有按日数据，判断不可靠），只陈述
  if (!Array.isArray(daily)) return { tone: "idle", label: "—", text: `${per}时间已过 ${fmtPct(elapsed)}，额度已用 ${fmtPct(v.used)}`, elapsed };
  // 第三轮：期末推算用“近 7 天日均”（不足 7 天按实际用过的天数），并且第一次用起不满 3 天不推算——只用过一天就外推到月底会夸大
  const dayMs = (k: string) => Date.parse(`${k}T00:00:00+08:00`);
  const today = bjDayKey(nowMs);
  const first = daily.find((d) => d.requests > 0)?.day ?? null;
  const activeDays = first ? Math.round((dayMs(today) - dayMs(first)) / DAY) + 1 : 0;
  if (activeDays < 3) {
    if (v.used >= 0.8) return { tone: "tight", label: "偏紧", text: `已用 ${fmtPct(v.used)}，余量不多`, elapsed };
    return { tone: "idle", label: "刚开始", text: `用满 3 天后，按近 7 天日均预估${end}用量`, elapsed };
  }
  const span = Math.min(7, activeDays);
  const from = dayMs(today) - (span - 1) * DAY;
  const recent = daily.filter((d) => dayMs(d.day) >= from).reduce((n, d) => n + Math.max(0, d.ratio), 0);
  const rate = recent / span;
  const remainDays = Math.max(0, (e - nowMs) / DAY);
  const projected = v.used + rate * remainDays;
  const avg = `按近 ${span} 天日均${rate < 0.001 ? "不到 0.1%" : ` ${fmtPct(rate)}`} 估算`;
  if (projected <= 0.85) return { tone: "ok", label: "宽裕", text: `${avg}，到${end}约用 ${fmtPct(projected)}`, elapsed };
  if (projected <= 1) return { tone: "tight", label: "偏紧", text: `${avg}，到${end}约用 ${fmtPct(projected)}`, elapsed };
  const out = rate > 0 ? nowMs + ((1 - Math.min(1, v.used)) / rate) * DAY : e;
  return { tone: "fast", label: "偏快", text: `${avg}，约 ${dayLabel(bjDayKey(out))}${v.capped ? "用完" : "用满个人份额"}`, elapsed };
}

/** 用途（第 69 批）：任务与问答各计入多少（与大数字同一分母，两者之和 = 已用）；旧云端没有为 null。 */
export function kindSplit(q: QuotaStatus): { task: { ratio: number; requests: number }; qa: { ratio: number; requests: number } } | null {
  const k = q.personal?.by_kind;
  if (!k || typeof k.task?.ratio !== "number" || typeof k.qa?.ratio !== "number") return null;
  return { task: { ratio: Math.max(0, k.task.ratio), requests: k.task.requests ?? 0 }, qa: { ratio: Math.max(0, k.qa.ratio), requests: k.qa.requests ?? 0 } };
}

/** V55：额度的两种来去——系统失败返还的、同事之间调拨的。都没有就不显示。调拨按每席额度说，与“已用”的分母可能不同，所以写明。 */
export function quotaNotes(q: QuotaStatus): string[] {
  const p = q.personal;
  const out: string[] = [];
  if (p?.refunded_ratio && p.refunded_ratio > 0) out.push(`没做成的任务已返还 ${fmtPct(p.refunded_ratio)}，不算在已用里`);
  if (p?.transfer_ratio) out.push(`本期${p.transfer_ratio > 0 ? "调入" : "调出"}每席额度的 ${fmtPct(Math.abs(p.transfer_ratio))}`);
  return out;
}

/** 距重置的大字（第 69 批）：{ n: "4", unit: "天后" }；不到 1 天按小时，不到 1 小时写“1 小时内”；已过或没有时刻为 null。 */
export function resetIn(resetsAt: string | null | undefined, nowMs: number): { n: string; unit: string } | null {
  const t = resetsAt ? Date.parse(resetsAt) : NaN;
  if (!Number.isFinite(t) || t <= nowMs) return null;
  const ms = t - nowMs;
  if (ms >= DAY) return { n: String(Math.floor(ms / DAY)), unit: "天后" };
  if (ms >= 3600_000) return { n: String(Math.floor(ms / 3600_000)), unit: "小时后" };
  return { n: "1", unit: "小时内" };
}

/** 第 70 批（V44）：明细行“用在哪”的比较键（同一运行 / 同一问答会话 / 另一台电脑 / 不知道）。 */
function whereKey(w: UsageRow["where"]): string {
  if (!w) return "";
  if ("elsewhere" in w) return "elsewhere";
  return w.run_id ? `run:${w.run_id}` : w.conversation_id ? `qa:${w.conversation_id}` : `t:${w.task}|${w.matter ?? ""}`;
}

/**
 * 第 70 批（V44）：明细一行“用在哪”的显示——任务名与事项名（问答为会话标题），只在本机对回；另一台电脑上的写明；对不上为 null（界面只留“任务 / 问答”标签）。
 * href = 点开去哪（任务的运行页、问答会话）。纯函数。
 */
export function whereView(w: UsageRow["where"]): { main: string; sub: string | null; href: string | null; elsewhere: boolean; full: string | null } | null {
  if (!w) return null;
  if ("elsewhere" in w) return { main: "在另一台电脑上", sub: null, href: null, elsewhere: true, full: null };
  if (w.conversation_id) {
    // 第 71 批 D11：问答写会话标题——按显示宽度截断、去掉末尾标点、加省略号，悬停给第一问全文（内核 matter_full；老内核没有时给标题）
    const title = w.matter ?? "";
    const fullAsk = (w as { matter_full?: string | null }).matter_full ?? null;
    if (!title && !fullAsk) return { main: "问答", sub: null, href: `#/chat/${encodeURIComponent(w.conversation_id)}`, elsewhere: false, full: null };
    const source = fullAsk ?? title;
    // 会话标题存的是第一问的前 24 字：没有全文、标题恰好 24 字时按“被截过”处理（末尾补省略号）
    const cut = !fullAsk && [...title].length >= QA_TITLE_STORED_CHARS;
    return { main: clipByWidth(source, WHERE_TITLE_WIDTH, cut), sub: null, href: `#/chat/${encodeURIComponent(w.conversation_id)}`, elsewhere: false, full: source };
  }
  return { main: w.task, sub: w.matter, href: w.run_id && w.matter_id ? `#/run/${encodeURIComponent(w.run_id)}/${encodeURIComponent(w.matter_id)}` : null, elsewhere: false, full: [w.task, w.matter].filter(Boolean).join(" · ") };
}

/** 内核存的会话标题长度（qa-chat：第一问的前 24 字）。 */
const QA_TITLE_STORED_CHARS = 24;
/** 最近记录里问答标题的显示宽度（汉字算 2、半角算 1）：约 24 个汉字（与原先内核存的标题同长）。 */
export const WHERE_TITLE_WIDTH = 48;
const TRAILING_PUNCT = /[\s，,。．.、；;：:！!？?…—\-－（(“"‘'《〈【[]+$/u;

/** 一个字的显示宽度：全角（汉字、全角标点）算 2，其余算 1。 */
function charWidth(ch: string): number {
  const c = ch.codePointAt(0) ?? 0;
  return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || c >= 0x20000 ? 2 : 1;
}

/**
 * 按显示宽度截断（第 71 批 D11：原先内核按 24 个字硬截，断在“，”上且没有省略号）：放得下就原样；放不下（或 alreadyCut）
 * 截到留出省略号的位置，去掉末尾的标点与空白，再加“…”。纯函数。
 */
export function clipByWidth(text: string, maxWidth: number, alreadyCut = false): string {
  const t = text.replace(/\s+/g, " ").trim();
  const chars = [...t];
  const total = chars.reduce((n, ch) => n + charWidth(ch), 0);
  if (total <= maxWidth && !alreadyCut) return t;
  let w = 0;
  let out = "";
  for (const ch of chars) {
    const cw = charWidth(ch);
    if (w + cw > maxWidth - 2) break;
    out += ch;
    w += cw;
  }
  const trimmed = out.replace(TRAILING_PUNCT, "");
  return `${trimmed || out}…`;
}

/**
 * 最近记录里连续的“未计入”行并成一行（第 69 批）：上游临时出错时网关会自动重试，同一分钟里常连着好几条“未计入 · 未成功”，
 * 逐条列出只是噪声。只合并相邻、用途与模型相同、同为未计入且原因相同的行；计入额度的行一律逐条列。
 */
export function collapseFree<T extends UsageRow>(rows: T[], scale: number): { at: string; in_period?: boolean; row: T; n: number; charge: { counted: boolean; text: string } }[] {
  const out: { at: string; in_period?: boolean; row: T; n: number; charge: { counted: boolean; text: string }; sum?: number | null }[] = [];
  const day = (at: string) => (Number.isFinite(Date.parse(at)) ? bjDayKey(Date.parse(at)) : at);
  const minute = (at: string) => (Number.isFinite(Date.parse(at)) ? new Date(Date.parse(at) + 8 * 3600_000).toISOString().slice(0, 16) : at);
  for (const r of rows) {
    const c = rowCharge(r, scale);
    const last = out[out.length - 1];
    // 第 70 批（V44）：用在不同任务（不同运行或问答会话）的行不合并
    const same = !!last && last.row.kind === r.kind && (last.row.label ?? last.row.alias) === (r.label ?? r.alias) && whereKey(last.row.where) === whereKey(r.where);
    if (same && !c.counted && !last!.charge.counted && last!.charge.text === c.text && day(last!.at) === day(r.at)) last!.n += 1;
    // 第四轮（独立评审 R3-1 过渡办法）：同一分钟里同一类、同一模型的计入调用（一单任务一步里的连续调用）合成一行，计入额度相加。
    // 第 71 批（区域 3）：本机对得上用在哪一次运行（或哪段问答）的，同一天里连着的计入调用不论隔几分钟都合成一行——
    // 律师心里的单位是“这一单任务”，原来一单任务列 11 行同名记录、看不出哪行是哪次
    else if (same && c.counted && last!.charge.counted && typeof r.charge_ratio === "number" && typeof last!.sum === "number" && !r.estimated && !last!.row.estimated && (minute(last!.at) === minute(r.at) || (whereKey(r.where) !== "" && whereKey(r.where) !== "elsewhere" && day(last!.at) === day(r.at)))) {
      last!.n += 1;
      last!.sum += r.charge_ratio * scale;
      last!.charge = { counted: true, text: fmtPct(last!.sum) };
    } else out.push({ at: r.at, ...(r.in_period !== undefined ? { in_period: r.in_period } : {}), row: r, n: 1, charge: c, sum: c.counted && typeof r.charge_ratio === "number" && !r.estimated ? r.charge_ratio * scale : null });
  }
  return out.map(({ sum: _s, ...x }) => x);
}

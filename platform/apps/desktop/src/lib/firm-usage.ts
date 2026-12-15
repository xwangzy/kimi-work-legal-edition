/**
 * 用量与上限、中软侧操作记录的显示文字（第 9 批 S3/S14；第 44 批 v2：一把尺子——tokens 或元，按 Kimi 的额度呈现）。纯函数，便于用例覆盖。
 * 律师可见的文字不出现租约、序号、签名等工程用语，也不出现点数一类的说法；单位只有 tokens 与元（中软的单位名 unit_label 原样显示）。
 */
import { dayTime } from "./labels.ts";
import type { CpAuditRow, QuotaStatus } from "../api.ts";

/** 次数等整数的千分位。 */
export function fmtCount(n: number | null | undefined): string {
  return typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("zh-CN") : "—";
}

/**
 * 比例（0–1）→ 百分比文字：不到 0.1% 写“<0.1%”；10% 以下保留一位小数；其余取整。
 */
export function fmtPct(r: number | null | undefined): string {
  if (typeof r !== "number" || !Number.isFinite(r)) return "—";
  const p = r * 100;
  if (p > 0 && p < 0.1) return "<0.1%";
  return `${p < 10 ? (Math.round(p * 10) / 10).toFixed(1).replace(/\.0$/, "") : Math.round(p)}%`;
}

/**
 * 剩余比例 → 百分比（第 47 批）：往下取——已经用了一点就不写“剩余 100%”（原来 99.7% 四舍五入成 100%，与“已用 0.3%”自相矛盾）。
 * 与网页控制台 ui.js 的 fmt.left 同一规则（用例 apps/desktop/test/b47-console-consistency.test.ts 逐值对照）。
 */
export function fmtLeft(r: number | null | undefined): string {
  if (typeof r !== "number" || !Number.isFinite(r)) return "—";
  // 先按千分之一个百分点规整（0.58 × 100 = 57.999…，直接往下取会成 57%）
  const p = Math.round(r * 1e5) / 1e3;
  if (p >= 100) return "100%";
  if (p > 0 && p < 0.1) return "<0.1%";
  return `${p < 10 ? (Math.floor(p * 10) / 10).toFixed(1).replace(/\.0$/, "") : Math.floor(p)}%`;
}

/**
 * 用量数 → 文字：tokens 过万写“万”、过亿写“亿”（保留一位小数）；元保留两位小数（不到 0.01 元写“不到 0.01 元”）。
 * label = 中软给的单位名（tokens 或元）。
 */
export function fmtAmount(n: number | null | undefined, unit: "tokens" | "cny" | undefined, label?: string): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (unit === "cny") {
    const yuan = label ?? "元";
    if (n > 0 && n < 0.01) return `不到 0.01 ${yuan}`;
    return `${n.toLocaleString("zh-CN", { minimumFractionDigits: n >= 100 ? 0 : 2, maximumFractionDigits: 2 })} ${yuan}`;
  }
  const u = label ?? "tokens";
  const one = (x: number) => (Math.round(x * 10) / 10).toFixed(1).replace(/\.0$/, "");
  if (Math.abs(n) >= 1e8) return `${one(n / 1e8)} 亿 ${u}`;
  if (Math.abs(n) >= 1e4) return `${one(n / 1e4)} 万 ${u}`;
  return `${Math.round(n).toLocaleString("zh-CN")} ${u}`;
}

const BJ = 8 * 3600_000;
function bj(iso: string | null | undefined): Date | null {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? new Date(t + BJ) : null;
}

/** 时刻（北京时间）→ “12 月 1 日 0:00”。 */
export function atLabel(iso: string | null | undefined): string {
  const d = bj(iso);
  if (!d) return "—";
  return `${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日 ${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** “2026-10” → “2026 年 10 月”；周期对象按种类写“本周（11 月 10 日起）”。 */
export function periodLabel(p: string | QuotaStatus["period"] | undefined): string {
  const key = typeof p === "string" ? p : p?.key;
  const m = /^(\d{4})-(\d{2})$/.exec(key ?? "");
  if (m) return `${m[1]} 年 ${Number(m[2])} 月`;
  if (typeof p === "object" && p?.kind === "week") {
    const d = bj(p.start);
    return d ? `本周（${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日起）` : "本周";
  }
  return "本期";
}

/** 统计周期的起止（北京时间）：“11 月 1 日 – 11 月 30 日”。 */
export function periodRange(p: QuotaStatus["period"] | undefined): string {
  const s = bj(p?.start);
  const e = bj(p?.resets_at ? new Date(Date.parse(p.resets_at) - 1).toISOString() : null);
  if (!s || !e) return "";
  return `${s.getUTCMonth() + 1} 月 ${s.getUTCDate()} 日 – ${e.getUTCMonth() + 1} 月 ${e.getUTCDate()} 日`;
}

/** 重置时刻 → “将于 12 月 1 日 0:00 重置”。 */
export function resetLabel(iso: string | undefined): string {
  return bj(iso) ? `将于 ${atLabel(iso)} 重置` : "每期开始时重置";
}

/** 用量水位：<80% 正常、≥80% 提醒、≥100%（或已暂停）用完。上限按本期总额度的百分比折算。 */
export function usageTone(f: { used_ratio?: number | null; cap_pct?: number | null; paused?: string | null } | null | undefined): "ok" | "high" | "full" {
  const r = f?.used_ratio ?? 0;
  const limit = f?.cap_pct ? f.cap_pct / 100 : 1;
  if (f?.paused || r >= limit) return "full";
  return r >= limit * 0.8 ? "high" : "ok";
}

/** 比例自身的水位（个人、5 小时窗口、按成员）：≥80% 提醒、≥100% 用完。 */
export function ratioTone(r: number | null | undefined): "ok" | "high" | "full" {
  const x = r ?? 0;
  return x >= 1 ? "full" : x >= 0.8 ? "high" : "ok";
}

/**
 * 律师端是否显示用量数（第 62 批：额度按价目加权扣减、单位为元之后，律师端只看百分比——金额由云端核算，客户端不显示、不折算）。
 * tokens 单位照旧显示 token 数。
 */
export function showAmounts(q: Pick<QuotaStatus, "unit">): boolean {
  return q.unit !== "cny";
}

/** “剩余 x%（约 N）”：总额度看得到时（管理员与合伙人）带上约数；按金额计的额度只写比例。 */
export function remainingLine(q: QuotaStatus): string {
  const f = q.firm;
  if (!f) return "";
  const rem = `剩余 ${fmtLeft(f.remaining_ratio)}`;
  if (f.total === null || f.used === null || !showAmounts(q)) return rem;
  return `${rem}（约 ${fmtAmount(Math.max(0, f.total - f.used), q.unit, q.unit_label)}）`;
}

/** 本人用量的分母来源。 */
export function ownDenominatorText(own: NonNullable<QuotaStatus["own"]>): string {
  return own.denominator === "account_limit" ? "个人上限（管理员设置）" : "每人额度（套餐约定，仅作参考、不限制）";
}

/** 暂停原因 → 横幅文字。 */
export function pausedText(q: QuotaStatus): string | null {
  const f = q.firm;
  // 第 74 批 FX2（D-329）：没有任何额度不是“用完”，也不会“重置后恢复”
  if (f?.no_allowance) return "这个工作空间没有 AI 额度：要用 AI 请购买套餐或联系中软（本机的事项和文件照常可用）。";
  if (!f?.paused) return null;
  const when = bj(q.period?.resets_at) ? `，或等 ${atLabel(q.period!.resets_at)} 重置` : "";
  if (f.paused === "allowance") return `本所${periodLabel(q.period)}的 AI 额度已用完（100%）：AI 处理暂停，请联系律所管理员加量${when}。`;
  if (f.paused === "cap") return `本所${periodLabel(q.period)}的用量已到律所设的上限（${f.cap_pct}%）：AI 处理暂停，直到管理员调高上限${when}。`;
  const back = q.burst?.resets_at ? `，${atLabel(q.burst.resets_at)} 起恢复` : "";
  return `最近 ${q.burst?.hours ?? 5} 小时用得太快（超过本期额度的 ${q.burst?.pct ?? "—"}%）：AI 处理暂时放缓${back}。`;
}

/** 超过 80% 的提醒（未暂停时）。 */
export function warnText(q: QuotaStatus): string | null {
  const f = q.firm;
  if (!f || f.paused) return null;
  if (usageTone(f) === "high") return `本所${periodLabel(q.period)}已用 ${fmtPct(f.used_ratio)}${f.cap_pct ? `（上限 ${f.cap_pct}%）` : ""}，额度即将用完。`;
  if (q.burst && ratioTone(q.burst.used_ratio) !== "ok") return `最近 ${q.burst.hours} 小时已用到频率上限的 ${fmtPct(q.burst.used_ratio)}，稍后再发大任务更稳妥。`;
  return null;
}

/** 本期含旧计量口径的用量说明。 */
export function legacyNote(q: QuotaStatus): string | null {
  const l = q.firm?.legacy_used_ratio;
  return typeof l === "number" && l > 0 ? `本期含旧计量口径的用量 ${fmtPct(l)}（换用新计量之前的部分，按比例计入）。` : null;
}


/** 模型别名 → 显示名（主任务 / 子任务；别的别名原样）。 */
export function modelLabel(alias: string): string {
  if (alias === "legal/k3") return "Kimi K3（主任务）";
  if (alias === "legal/k2.6") return "Kimi K2.6（辅助步骤）";
  // 第 77、78 批：旧云端不给 label 时也不露计费别名
  if (alias === "kha-research") return "专业数据库检索";
  if (alias === "kha-office") return "通用办公（PPT、文档等）";
  return alias.replace(/^legal\//, "");
}

const ACTIONS: Readonly<Record<string, string>> = {
  "tenant.create": "开通本所",
  "tenant.enroll_root": "登记律所根公钥",
  "device.register": "设备登记",
  "seat_token.issue": "签发席位凭据",
  "anon_summary.update": "更新事项匿名摘要",
  "draft.create": "起草律所策略或律所系统接入",
  "draft.sign": "管理员签名",
  "draft.publish": "发布律所策略或律所系统接入",
  "connector.remove": "撤下律所系统接入",
  "device.revoke": "停用设备",
  "seat.revoke": "释放席位",
  "seat.assign": "分配席位",
  "support_token.issue": "签发支持凭据（诊断包上传）",
  "quota.grant": "加量",
  "quota.boost": "加量包",
  "quota.cap_set": "设置月度上限",
  "plan.change": "调整套餐或席位",
  "activation.issue": "发出开通码",
  "activation.revoke": "作废开通码",
  "activation.redeem": "使用开通码",
  "tenant.activation_reset": "重置开通",
  "invitation.create": "发出邀请",
  "join.request": "申请加入本所",
  "join.withdraw": "撤回入组申请",
  "account.create": "建立账号",
  "account.register": "注册账号",
  "account.disable": "停用账号",
  "account.enable": "启用账号",
  "account.limits": "调整个人上限或设备数",
  "account.login": "登录",
  "account.login_sms": "验证码登录",
  "account.phone_bind": "绑定手机号",
  "account.phone_change": "更换手机号",
  "account.logout": "退出登录",
  "account.password_change": "修改密码",
  "account.password_reset": "重置密码",
  "account.password_setup": "设置密码",
  "account.reset_code": "发出重置码",
  "account.session_revoke": "让一处登录下线",
  "account.sessions_revoke": "让全部登录下线",
  "account.device_unbind": "解绑电脑",
  "accounts.policy": "账号登录要求",
  "license.renew": "续订",
  "license.terminate": "终止订阅",
  "notify_token.issue": "签发期限提醒凭据",
  "relay_token.issue": "签发同步凭据",
  "invitation.revoke": "撤回邀请",
  "join.approve": "批准入组申请",
  "join.reject": "拒绝入组申请",
  "account.read": "查看账号",
  "tenant.read": "查看本所信息",
  "tenant.usage": "查看本所用量",
};

export function auditActionLabel(a: string): string {
  return ACTIONS[a] ?? a;
}

/**
 * 数值明细 → 一句话（复核 S9A-25：上限改成多少等在页面上可见）。第 40 批起按百分比；
 * 第 39 批之前的记录带的是旧计量的数（流水不可改）：只写“加量”“改上限”，不再显示旧单位的数。
 */
export function auditDetailLabel(d: Record<string, number> | undefined): string {
  if (!d) return "";
  const parts: string[] = [];
  if (d.uncapped) parts.push("不设上限");
  if (d.cap_pct !== undefined) parts.push(`上限 ${d.cap_pct}%`);
  if (d.pct !== undefined) parts.push(`本月额度 +${d.pct}%`);
  if (d.custom) parts.push("定制加量");
  if (d.plan) parts.push("改套餐");
  if (d.seats !== undefined) parts.push(`席位 ${d.seats}`);
  if (d.required !== undefined) parts.push(d.required ? "要求登录账号" : "不强制登录账号");
  if (d.cap !== undefined && d.cap_pct === undefined) parts.push("改上限");
  if (d.points !== undefined && d.points > 0 && d.pct === undefined) parts.push("加量");
  if (d.days !== undefined) parts.push(`${d.days} 天`);
  return parts.join("，");
}

export function auditActorLabel(r: Pick<CpAuditRow, "actor" | "actor_name">): string {
  switch (r.actor.kind) {
    case "device":
      return r.actor_name ? `${r.actor_name}（设备 ${shortId(r.actor.id)}）` : `设备 ${shortId(r.actor.id)}`;
    case "root":
      return "律所根密钥（开通）";
    case "ops":
      // 经运营接口的操作记到具体的运营人员（v9.3 A-10：运营编号是工号，不是姓名）；早先的与进程内的记录只有笼统的“中软运营”
      return r.actor.id === "ops" ? "中软运营" : `中软运营（${shortId(r.actor.id)}）`;
    default:
      return "中软服务";
  }
}

export function auditTargetLabel(r: Pick<CpAuditRow, "target" | "target_name">): string {
  if (!r.target) return "—";
  return r.target_name ? `${r.target_name}（${shortId(r.target)}）` : shortId(r.target);
}

const RESULT_CODES: Readonly<Record<string, string>> = {
  admin_required: "需要管理员设备",
  revoker_required: "需要管理员或合伙人设备",
  license_expired: "订阅已到期",
  no_seat: "没有席位",
  seat_revoked: "席位已收回",
  device_revoked: "设备已停用",
  cap_invalid: "上限不合法",
  session_required: "须先登录账号",
  session_invalid: "登录已失效",
  account_disabled: "账号已停用",
  device_limit: "设备数已满",
  draft_stale: "草稿已过时",
  admin_threshold_not_met: "管理员签名不足",
  state_persist_failed: "写盘失败",
  audit_unavailable: "记录写入失败",
  invalid_request: "请求不合法",
  session_member_mismatch: "登录的账号与这台电脑的成员不符",
  device_mismatch: "登录的账号与这台电脑不符",
  rate_limited: "操作太频繁",
  not_found: "对象不存在",
};

/**
 * 结果（第 56 批）：结果列只写“成功 / 被拒绝 / 未生效”；原因认得的写成人话放在句子下面，不认得的不显示（原始代码在详情里）。纯函数。
 */
export function auditResultShort(result: string): { text: string; why: string | null; tone: "ok" | "warn" | "bad" } {
  if (result === "ok") return { text: "成功", why: null, tone: "ok" };
  const i = result.indexOf(":");
  const kind = i >= 0 ? result.slice(0, i) : result;
  const code = i >= 0 ? result.slice(i + 1) : "";
  return { text: kind === "rolled_back" ? "未生效" : "被拒绝", why: RESULT_CODES[code] ?? null, tone: kind === "rolled_back" ? "warn" : "bad" };
}

export function auditResultLabel(result: string): { text: string; tone: "ok" | "warn" | "bad" } {
  if (result === "ok") return { text: "成功", tone: "ok" };
  const [kind, code] = [result.slice(0, result.indexOf(":")), result.slice(result.indexOf(":") + 1)];
  const why = RESULT_CODES[code] ?? code;
  if (kind === "rolled_back") return { text: `未生效（${why}）`, tone: "warn" };
  return { text: `被拒绝（${why}）`, tone: "bad" };
}

// ─── 第 56 批：操作记录写成“一句话”（谁 · 做了什么 · 结果），界面上不出现任何内部编号；编号只在“详情”里给 IT 核对 ───

/** 日常的、量大的操作：签发各类使用凭据、更新事项匿名摘要、登录与退出。“重要改动”一档不列（失败的照列）。 */
const ROUTINE_ACTIONS = new Set(["seat_token.issue", "support_token.issue", "notify_token.issue", "relay_token.issue", "anon_summary.update", "account.login", "account.login_sms", "account.logout"]);

/** 电脑自己领取的各类使用凭据（“谁”写成“某某的电脑”）。 */
const TOKEN_ACTIONS = new Set(["seat_token.issue", "support_token.issue", "notify_token.issue", "relay_token.issue"]);

export type AuditRowLike = Pick<CpAuditRow, "actor" | "actor_name" | "action" | "target" | "target_name" | "result" | "detail"> & Partial<Pick<CpAuditRow, "actor_is_me" | "target_kind" | "target_is_me" | "target_ordinal">>;

/** 时间：“11 月 22 日 08:02”（北京时间；不是今年的加年份）。 */
export function auditTime(iso: string, now = Date.now()): string {
  // 第 72 批：与全产品同一个公共写法（lib/labels.ts dayTime）
  return dayTime(iso, now);
}

/**
 * “谁”：本所成员写姓名；解析不到姓名时写“成员（编号后 4 位）”（第 72 批评分 C10：不再笼统写“本所成员”，同一个人的几条记录能对得上）；
 * 开通时的根钥匙写“本所（开通时）”；运营写“Kimi Work 运营人员”（不显示工号）；申请人；其余“系统”。
 */
export function auditWho(r: Pick<AuditRowLike, "actor" | "actor_name">): string {
  switch (r.actor.kind) {
    case "device":
    case "account":
      return r.actor_name || (r.actor.id ? `成员（编号 ${r.actor.id.replace(/[^A-Za-z0-9]/g, "").slice(-4)}）` : "本所成员");
    case "root":
      // 设计评分第四轮：律所根的那一条写成人话（“开通团队时 | 登记了这台管理员电脑”）
      return "开通团队时";
    case "ops":
      return "Kimi Work 运营人员";
    case "claimant":
      return "申请加入的人";
    default:
      return "系统";
  }
}

/**
 * 一条记录 → 一句话。纯函数。
 * important：属于“重要改动”一档（成员、电脑、席位、策略、额度、套餐、订阅与运营人员的一切操作；日常的凭据签发、摘要更新、登录退出不算）。
 * 不认识的操作写“做了一项操作”，原始代码在详情里。
 */
export function auditSentence(r: AuditRowLike): { who: string; what: string; important: boolean; known: boolean } {
  const d = r.detail ?? {};
  const name = r.target_name || null;
  const device = (): string => {
    const ord = r.target_ordinal && r.target_ordinal.of > 1 ? `第 ${r.target_ordinal.n} 台电脑` : "电脑";
    return name ? `${name}的${ord}` : "一台电脑";
  };
  // 第 72 批评分 C10：对象解析不到姓名时写编号后 4 位（“成员（编号 ab12）”），不再笼统写“一位成员”“一个成员账号”
  const tail = r.target ? r.target.replace(/[^A-Za-z0-9]/g, "").slice(-4) : "";
  const anon = tail && (r.target_kind === "account" || /^acc_/.test(r.target ?? "")) ? `成员（编号 ${tail}）` : null;
  const seat = name ? `${name}的席位` : anon ? `${anon}的席位` : "一个席位";
  const account = name ? `${name}的账号` : anon ? `${anon}的账号` : "一个成员账号";
  const person = name ?? anon ?? "一位成员";
  const sameAsActor = !!r.actor_name && r.actor_name === name;
  const S: Record<string, () => string> = {
    "tenant.create": () => (d.seats ? `开通本所（${d.seats} 个席位）` : "开通本所"),
    "tenant.enroll_root": () => "登记了这台管理员电脑",
    "tenant.read": () => "查看了本所的开通信息",
    "tenant.usage": () => "查看了本所的用量",
    "activation.issue": () => "发出开通码",
    "activation.revoke": () => "作废了一个开通码",
    "activation.redeem": () => "用开通码激活了本所",
    // 第 74 批（QB-7）：中软重置了开通（之前的律所根与电脑登记作废，本所重新开通）
    "tenant.activation_reset": () => (d.devices ? `重置了本所的开通（作废了之前登记的 ${d.devices} 台电脑）` : "重置了本所的开通"),
    "device.register": () => (sameAsActor || !name ? (r.target_ordinal && r.target_ordinal.of > 1 ? `登记了第 ${r.target_ordinal.n} 台电脑` : "登记了一台电脑") : `登记了${device()}`),
    "device.revoke": () => `停用了${device()}`,
    "account.device_unbind": () => `解绑了${device()}`,
    "seat.assign": () => (sameAsActor ? "领取了一个席位" : name ? `给${name}分配了席位` : "分配了一个席位"),
    "seat.revoke": () => `释放了${seat}`,
    // 第 72 批（设计评分第三轮 C10）：凭据签发写成律师看得懂的事——成功是“用 AI”，被拒是“尝试使用 AI”（原因写在结果下面）
    "seat_token.issue": () => (r.result === "ok" ? "使用 AI" : "尝试使用 AI"),
    "support_token.issue": () => (r.result === "ok" ? "上传诊断信息" : "尝试上传诊断信息"),
    "notify_token.issue": () => (r.result === "ok" ? "取期限提醒" : "尝试取期限提醒"),
    "relay_token.issue": () => (r.result === "ok" ? "与同事同步团队事项" : "尝试与同事同步团队事项"),
    "anon_summary.update": () => "更新了一个事项的匿名摘要（不含案件内容）",
    "invitation.create": () => "发出了一份入所邀请",
    "invitation.revoke": () => "撤回了一份入所邀请",
    "join.request": () => "申请加入本所",
    "join.withdraw": () => "撤回了入所申请",
    "join.approve": () => "批准了一份入所申请",
    "join.reject": () => "拒绝了一份入所申请",
    "account.create": () => `建立了${account}`,
    "account.register": () => "注册了账号",
    "account.read": () => `查看了${account}`,
    "account.disable": () => `停用了${account}`,
    "account.enable": () => `重新启用了${account}`,
    "account.limits": () => `调整了${person}的个人上限或电脑数`,
    "account.reset_code": () => `给${person}发出了密码重置码`,
    "account.sessions_revoke": () => `让${person}在所有地方退出登录`,
    "account.session_revoke": () => "让一处登录退出",
    "account.login": () => "登录了账号",
    "account.login_sms": () => "用手机号验证码登录了账号",
    "account.phone_bind": () => "绑定了手机号",
    "account.phone_change": () => "更换了手机号",
    "account.logout": () => "退出了登录",
    "account.password_change": () => "修改了密码",
    "account.password_reset": () => "重置了密码",
    "account.password_setup": () => "设置了密码",
    "accounts.policy": () => (d.required === undefined ? "调整了账号登录要求" : d.required ? "要求成员必须登录账号才能使用" : "不再强制成员登录账号"),
    "quota.cap_set": () => (d.uncapped ? "取消了本所用量上限" : d.cap_pct !== undefined ? `把本所用量上限设为 ${d.cap_pct}%` : "调整了本所用量上限"),
    "quota.boost": () => (d.pct !== undefined ? `给本所本期加量 ${d.pct}%` : "给本所加量"),
    "quota.grant": () => "给本所加量",
    "plan.change": () => (d.seats !== undefined ? `把本所席位调整为 ${d.seats} 个` : "调整了本所套餐"),
    "license.renew": () => (d.days !== undefined ? `给本所续订 ${d.days} 天` : "给本所续订"),
    "license.terminate": () => "终止了本所订阅",
    "draft.create": () => "起草了律所策略或系统接入的改动",
    "draft.sign": () => "签名同意了律所策略或系统接入的改动",
    "draft.publish": () => "发布了律所策略或系统接入的改动",
    "connector.remove": () => "撤下了一项律所系统接入",
    // ─── 第 71、72 批新增的动作（团队、工作空间、电脑登录状态；第 72 批评分 C10 第 2 条：每条写清动作与对象） ───
    "account.role": () => (d.admin === 1 ? `把${person}设为管理员` : d.admin === 0 ? `调整了${person}的角色（非管理员）` : `调整了${person}的角色`),
    "account.reset_sms": () => `给${person}的手机发了找回密码的验证码`,
    "account.rebind": () => `给${person}重新绑定了电脑`,
    "account.device_signout": () => `让${device()}退出了登录`,
    "account.workspace_switch": () => "切换到这个工作空间",
    "device.signout": () => `让${device()}退出了登录`,
    "device.rename": () => `给${device()}改了名字`,
    "device.auto_enroll": () => (sameAsActor || !name ? "用账号直接登记了一台电脑" : `用账号直接登记了${device()}`),
    "device.auto_revoke": () => `自动停用了${device()}`,
    "device.upgrade_request": () => "申请让这台电脑接收团队共享事项",
    // 第 72 批（设计评分第三轮 C10）：管理员确认 / 拒绝、成员撤回——写成人话，对象写成员表里的名字
    "device.upgrade_approve": () => `确认${device()}可接收团队共享事项`,
    "device.upgrade_reject": () => `拒绝了${device()}接收团队共享事项的申请`,
    "device.upgrade_withdraw": () => "撤回了接收团队共享事项的申请",
    "team.member_remove": () => `把${person}移出了团队`,
    // 第 74 批（D-316）：移出时他的电脑上报还有没交接的事项、管理员勾选了“放弃交接”（只有两个计数）
    "team.handover_waived": () => `移出${person}时放弃了交接${d.sole_owner_matters !== undefined ? `（他还是 ${d.sole_owner_matters} 个团队共享事项的唯一负责人${d.controller_matters ? `、管着 ${d.controller_matters} 个事项的同事之间同步` : ""}）` : ""}`,
    "team.leave": () => "退出了团队",
    "team.invite_create": () => "发出了一份团队邀请",
    "team.invite_revoke": () => "撤回了一份团队邀请",
    "team.invite_accept": () => "用邀请码加入了团队",
    "team.invite_list": () => "查看了团队邀请",
    "team.member_device_policy": () => (d.approve === 1 ? "把成员新电脑改为须管理员确认" : d.approve === 0 ? "把成员新电脑改为直接登录" : "调整了成员新电脑的登录方式"),
    "workspace.upgrade_team": () => (d.seats_to !== undefined && d.seats_from !== undefined && d.seats_to !== d.seats_from ? `把工作室升级为团队（席位 ${d.seats_from} → ${d.seats_to}）` : "把工作室升级为团队"),
    "tenant.audit": () => "查看了操作记录",
    "alert.ack": () => "确认了一条用量提醒",
    "invite.read": () => "查看了注册邀请码",
    "invite.batch_create": () => "批量生成了注册邀请码",
    "invite.disable": () => "停用了一个注册邀请码",
    "invite.disable_many": () => "停用了多个注册邀请码",
    "invite.batch_disable": () => "停用了一批注册邀请码",
    "invite.enable": () => "恢复了一个注册邀请码",
    "people.read": () => `查看了${person}的账号信息`,
    "roles.read": () => "查看了平台人员角色",
    "plan.upsert": () => "调整了套餐目录",
    "pricing.update": () => "调整了计费价格",
    "registration.policy_update": () => "调整了注册方式",
    "settings.update": () => "调整了平台设置",
    "sms.settings_update": () => "调整了短信设置",
    "sms.test_connection": () => "测试了短信服务连接",
    "sms.test_send": () => "发送了一条测试短信",
    "staff.create": () => "新增了平台人员",
    "usage.backfill": () => "补记了用量",
    "billing.migration_revert": () => "回退了计费口径迁移",
    "routing.model_upsert": () => "调整了模型配置",
    "routing.model_delete": () => "删除了一个模型配置",
    "routing.provider_upsert": () => "调整了模型服务商",
    "routing.provider_delete": () => "删除了一个模型服务商",
    "routing.prices": () => "调整了模型价格",
    "routing.probe": () => "检测了模型服务连通",
  };
  const f = S[r.action];
  // 仍不认识的动作写出原始事件名（不再笼统写“做了一项操作”），IT 与客服能据此查
  // 凭据签发是电脑自己做的：“谁”写“赵律师的电脑”，读作“赵律师的电脑 | 尝试使用 AI | 被拒绝：账号已停用”
  const who = r.actor.kind === "device" && TOKEN_ACTIONS.has(r.action) ? (r.actor_name ? `${r.actor_name}的电脑` : "一台本所电脑") : auditWho(r);
  return { who, what: f ? f() : `执行了“${r.action}”`, important: r.actor.kind === "ops" || !ROUTINE_ACTIONS.has(r.action), known: !!f };
}

/**
 * 第 72 批（设计评分第三轮 C10）：连续的同类记录（同一个人、同一动作、同一对象、同一结果，相邻两条相隔不超过 30 分钟）合并为一行，
 * 写次数与时段（“被拒绝 6 次（13:32～13:33）”）。输入按时间从新到旧；输出每组取最新一条，另带 count、first_at。纯函数。
 */
export function mergeAuditRuns<T extends AuditRowLike & { at: string }>(rows: readonly T[]): (T & { count: number; first_at: string })[] {
  const out: (T & { count: number; first_at: string })[] = [];
  const key = (r: T) => `${r.actor.kind}\u0000${r.actor.id}\u0000${r.action}\u0000${r.target ?? ""}\u0000${r.result}`;
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && key(last) === key(r) && Math.abs(Date.parse(last.first_at) - Date.parse(r.at)) <= 30 * 60_000) {
      last.count += 1;
      last.first_at = r.at;
      continue;
    }
    out.push({ ...r, count: 1, first_at: r.at });
  }
  return out;
}

/** 合并行的次数与时段：“6 次（13:32～13:33）”；跨天写日期。只有 1 次时为空串。纯函数。 */
export function auditRunText(r: { count: number; first_at: string; at: string }, now = Date.now()): string {
  if (r.count <= 1) return "";
  const a = auditTime(r.first_at, now);
  const b = auditTime(r.at, now);
  const day = (x: string) => x.replace(/\s*\d{2}:\d{2}$/, "");
  const span = a === b ? b.slice(-5) : day(a) === day(b) ? `${a.slice(-5)}～${b.slice(-5)}` : `${a}～${b}`;
  return `${r.count} 次（${span}）`;
}

export type AuditFilter = "important" | "all";
/** 筛选：“重要改动”（默认）与“全部”；失败或被拒绝的无论哪档都列。返回两档的数量。纯函数。 */
export function auditFilter<T extends AuditRowLike>(rows: readonly T[], f: AuditFilter): { rows: T[]; counts: Record<AuditFilter, number> } {
  const keep = (r: T) => r.result !== "ok" || auditSentence(r).important;
  const imp = rows.filter(keep);
  return { rows: f === "all" ? [...rows] : imp, counts: { important: imp.length, all: rows.length } };
}

/** 取回失败的原因 → 管理员看得懂的说明。 */
export function auditFetchErrorText(code: string): string {
  switch (code) {
    case "cp_audit_rewritten":
      return "中软侧返回的记录与本机此前取回的不一致（云端改写或删除了已给出的历史）：已拒收，本机留存的原记录不变。请联系中软并保留本页导出。";
    case "cp_audit_chain_invalid":
      return "中软侧返回的记录未通过哈希链核验：已拒收。";
    case "cp_audit_page_invalid":
      return "中软侧返回的记录未通过 Kimi Work 服务的签名核验：已拒收。";
    case "device_role_required":
      return "这台电脑的设备证书不是管理员或合伙人设备，中软不提供操作记录：下面是本机已留存的记录。";
    default:
      return `暂时取不到最新记录（${code}）：下面是本机已留存的记录。`;
  }
}

const DIAG_SECTIONS: Readonly<Record<string, string | null>> = {
  format: null,
  created_at: null,
  device_id: "设备编号",
  kernel: "后台服务状态",
  execution_domain_available: "代码运行环境",
  environment_check: "电脑环境自检（含 BitLocker、同步盘与杀毒软件产品名）",
  environment: "软件版本与运行环境（操作系统、处理器、内存）",
  schema: "数据库版本",
  runs_30d: "近 30 天任务计数",
  recent_runs: "最近 20 个任务的状态、错误代码、开始时刻与时长",
  egress_30d: "近 30 天联网次数",
  audit_30d: "近 30 天操作计数",
  table_rows: "数据量统计（事项、文档、任务等的条数）",
  logs_7d: "近 7 天运行记录（事件代码、时间与次数，最多 200 条）",
};

/** 诊断包分节 → 律师看得懂的名称（不认识的写“其他统计”，只出现一次）。 */
export function diagSectionLabels(sections: readonly string[]): string[] {
  const out: string[] = [];
  for (const s of sections) {
    const label = s in DIAG_SECTIONS ? DIAG_SECTIONS[s] : "其他统计";
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

function shortId(id: string): string {
  return id.length > 18 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
}

/**
 * 一条使用明细计入额度的说法：中断未扣、服务出错不计、估算的标出来；tokens 单位写 token 数；
 * 元单位（第 62 批）只写占本人额度的比例（charge_ratio 由控制面算，客户端不拿 charge 折算金额）。
 */
export function recordChargeText(r: NonNullable<QuotaStatus["own_recent"]>[number]): string {
  if (r.partial) return "中途中断，未计入";
  if (r.pending) return "未取得用量，未计入（待核对）";
  if (r.outcome !== "ok" && r.charge === 0) return "未成功，未计入";
  const v = r.unit === "cny" ? (typeof r.charge_ratio === "number" ? `占本人额度 ${fmtPct(r.charge_ratio)}` : "已计入") : `${fmtCount(r.charge)} token`;
  return r.estimated ? `${v}（估算）` : v;
}

/** 任务页：因系统原因没做完时，这一次用掉的额度怎么处理了（R-40）。没有申报过的返回 null，不写。 */
export function refundLine(r: { state: "sending" | "done" | "pending" | "rejected" | "none"; share: number | null } | null | undefined): string | null {
  if (!r) return null;
  const pct = r.share === null ? "" : r.share < 0.001 ? "（不到每席额度的 0.1%）" : `（每席额度的 ${(r.share * 100).toFixed(1)}%）`;
  if (r.state === "done") return `这次没做完是系统的原因，用掉的额度已经返还${pct}。`;
  if (r.state === "pending") return "这次没做完是系统的原因，已申请返还用掉的额度，等客服核对。";
  if (r.state === "sending") return "这次没做完是系统的原因，用掉的额度会自动申请返还，联网后送出。";
  if (r.state === "rejected") return "返还申请没有通过，原因在首页的提醒里。";
  return "这次没有扣额度，不用返还。";
}

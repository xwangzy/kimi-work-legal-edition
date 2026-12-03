/**
 * 第 74 批（V48，工作线戊，A9 §5）：运营控制台“客户”页的只读聚合——每家客户“要处理的事”。
 *
 * 只从已有状态推导，不写任何状态、不改计费口径与路由；路由与鉴权在 server.ts（GET /v1/ops/customers，tenant.read）。
 * 本文件只放纯函数（输入是一行客户的事实，输出是要处理的事），便于用例直接核对口径。
 */
import { ACTIVITY_DEFAULTS } from "./activity.ts";

/** 客户版本：个人版（个人空间）、团队版、律所版（团队共享门限 2，D-307～D-312） */
export type CustomerEdition = "personal" | "team" | "firm";
export const EDITION_LABEL: Record<CustomerEdition, string> = { personal: "个人版", team: "团队版", firm: "律所版" };
export const editionOf = (kind: "personal" | "team", edition: string | undefined): CustomerEdition => (kind === "personal" ? "personal" : edition === "firm" ? "firm" : "team");

/**
 * 要处理的事（代码稳定，界面据此写说法与动作）：
 * - activation_code_missing  运营开通、待开通、没有可用的创始开通码（开通专员要发码）
 * - activation_pending       运营开通、码已发、等负责人在电脑上用码开通
 * - first_login_pending      自助注册 / 升级的工作空间还没在电脑上登录过（第一次登录即开通）：个人版只作提示（info，不计入待办）；
 *                            团队版是负责人没登录过，成员电脑在这之前登录不了，算要处理（warn，计入“待开通”）
 * - seats_short              有有效成员占不到席位，且没有空席（这些人用不了 AI）
 * - devices_pending          有新电脑等团队管理员批准
 * - alerts_open              有未确认的告警
 * - paused                   额度用完或到上限，AI 已暂停
 * - expiring                 订阅 30 天内到期
 * - expired                  订阅已到期（不签发用 AI 的凭证）
 * - members_locked           有成员登录被锁定（失败次数过多）
 * - no_ai                    第 74 批（D-329）：内置“无 AI 额度”套餐（离所工作室没领到试用时）——只作提示（info，不计入待办）；
 *                            这时不报 paused / expiring / expired（没有额度不是“用完”，它也还不是要续订的客户）
 * - no_admin                 第 74 批 FX10（产品评分 M9，QB-7）：已开通但没有管理员账号——团队 / 律所版、要求账号登录、律所根已登记，却没有任何启用的管理员账号
 *                            （负责人在登录页“使用开通码”开通、没注册账号，或管理员账号都被停用）：负责人登不进来管理、新电脑没人确认，整所卡住（danger，计入待办）；
 *                            处理入口在客户详情“订阅与账单 → 开通”（重置开通，或启用停用的管理员）。admins_active 没给（旧调用）不判
 * - single_admin_device      律所根单点（代码名沿用第 74 批 FX10，控制台与汇总键在用）。第 75 批（V49，S-4）起按“律所根持有台数”判，不再按管理员电脑台数：
 *                            律所根只在一台电脑上（多人持有尚未实现），那台电脑丢了全所就不能确认新电脑、门限 2 时可能续不了期；两位管理员各一台电脑并不改变这一点。
 *                            - 持根电脑已上报（root_holders ≥ 1，律所根签名证明）：只在 1 台上、且没导出过带律所根的整机恢复包（root_packages = 0）时提示，count = 1；
 *                              导出过（离线另有一份）或有 2 台以上持有时不提示；
 *                            - 还没有持根电脑上报（root_holders = 0：客户端较旧不上报，或持根电脑没联网）、但有在用的管理员电脑：备份情况云端不知道，按结构事实提示，count = null
 *                              （一台管理员电脑都没有的——从没登记或都移除了——不提示：没有管理员账号另由 no_admin 报）；
 *                            只作提示（info，不计入待办）。admin_devices 没给（旧云端行）不判
 * 第 75 批（V49，A3 §4.1“客户”，activity.ts customerUsage 判定；facts.usage 没给 = 旧调用，不判）：
 * - not_activated            已开通（状态正常）≥ 3 天，没有任何成员有效使用（warn，计入待办；count = 开通天数）
 * - dormant                  曾激活，全部成员近 14 天没有有效使用（warn，计入待办；count = 未活跃天数）
 * - declining                团队近 14 天在用成员 < 前 28 天的一半（前 28 天 ≥ 2 人）；个人版本人为“下滑”（info）
 * - seats_idle               团队、已购 ≥ 2 席、开通 ≥ 30 天，近 30 日席位使用率 < 50%（info；count = 近 30 日在用的持席人数）
 * - renewal_risk             30 天内到期（或已到期 15 天内），且同时是 未激活 / 沉睡 / 下滑 / 席位闲置 之一（danger，计入待办；count = 距到期天数，已到期为 0）
 * 阈值是本批缺省（待拍板 4，可改：activity.ts ACTIVITY_DEFAULTS）；内部 / 测试客户不判。
 */
export type NeedCode = "activation_code_missing" | "activation_pending" | "first_login_pending" | "seats_short" | "devices_pending" | "alerts_open" | "paused" | "expiring" | "expired" | "members_locked" | "no_ai" | "no_admin" | "single_admin_device" | "not_activated" | "dormant" | "declining" | "seats_idle" | "renewal_risk";
export type NeedLevel = "danger" | "warn" | "info";
export interface Need {
  code: NeedCode;
  level: NeedLevel;
  /** 涉及的数量（人数、台数、条数、天数）；没有数量的为 null */
  count: number | null;
}
export interface CustomerFacts {
  kind: "personal" | "team";
  status: "active" | "pending" | "expired" | "terminated";
  created_via: string;
  paused: unknown;
  alerts_open: number;
  subscription_until: string;
  seats: number;
  seats_used: number;
  /** 有效成员身份数 */
  member_count: number;
  pending_joins: number;
  locked_members: number;
  founder_codes_open: number;
  /** 第 74 批（D-329）：套餐是内置“无 AI 额度”（缺省 false） */
  no_ai?: boolean;
  /** 第 74 批 FX10（M9）：要求账号登录（运营开通缺省是）；律所根已登记（已开通）；启用的管理员账号数（role admin、status active）。没给 admins_active 不判 no_admin */
  accounts_required?: boolean;
  root_enrolled?: boolean;
  admins_active?: number;
  /** 第 74 批 FX10（M2）：由律所根确认过（证书签发者 firm_root）、没移除的管理员电脑台数（有账号的按账号现在是不是启用的管理员，没账号的按证书角色）。没给不判 */
  admin_devices?: number;
  /** 第 75 批（S-4）：上报了“握着律所根”（律所根签名证明）的在用电脑台数；其中导出过的带律所根恢复包份数（最多的那台）。见 rootHolding */
  root_holders?: number;
  root_packages?: number;
  /** 第 75 批（V49）：使用事实（activity.ts customerUsage 的结果）；没给不判使用类的事 */
  usage?: { label: string; internal: boolean; seats_idle: boolean; renewal_risk: boolean; opened_days: number | null; days_idle: number | null; active_seated_30d: number } | null;
}
/** 第 74 批（D-329）：开通方式的说法（客户行、客户详情）；team_exit = 离开团队时云端开的个人工作室 */
export const CREATED_VIA_LABEL: Record<string, string> = { ops: "运营开通", self: "自助注册", team_exit: "离所工作室" };
const DAY_MS = 86_400_000;
/** 有效成员里没占席的人数（个人版不讲席位，恒为 0） */
export const unseatedOf = (f: Pick<CustomerFacts, "kind" | "member_count" | "seats_used">): number => (f.kind === "personal" ? 0 : Math.max(0, f.member_count - f.seats_used));

export function customerNeeds(f: CustomerFacts, now: number): Need[] {
  const out: Need[] = [];
  const push = (code: NeedCode, level: NeedLevel, count: number | null = null) => out.push({ code, level, count });
  if (f.status === "terminated") return out;
  if (f.status === "pending") {
    if (f.created_via === "ops") f.founder_codes_open > 0 ? push("activation_pending", "info", f.founder_codes_open) : push("activation_code_missing", "warn");
    // 团队：负责人还没在电脑上登录过——在这之前成员的电脑登录不了（第 72 批实测），算要处理；个人版只作提示
    else push("first_login_pending", f.kind === "team" ? "warn" : "info");
  }
  if (f.no_ai) push("no_ai", "info");
  else {
    if (f.paused) push("paused", "danger");
    if (f.status === "expired") push("expired", "warn");
    const left = Date.parse(f.subscription_until) - now;
    if (f.status !== "expired" && Number.isFinite(left) && left > 0 && left < 30 * DAY_MS) push("expiring", "info", Math.ceil(left / DAY_MS));
  }
  const unseated = unseatedOf(f);
  if (unseated > 0 && f.seats - f.seats_used <= 0) push("seats_short", "warn", unseated);
  if (f.pending_joins > 0) push("devices_pending", "warn", f.pending_joins);
  if (f.alerts_open > 0) push("alerts_open", "warn", f.alerts_open);
  if (f.locked_members > 0) push("members_locked", "info", f.locked_members);
  // 第 74 批 FX10（M9 / M2）：只看已开通（律所根已登记）的团队 / 律所版
  if (f.kind === "team" && f.root_enrolled === true) {
    if (f.accounts_required === true && typeof f.admins_active === "number" && f.admins_active === 0) push("no_admin", "danger");
    // 第 75 批（V49，S-4）：律所根口径（原先 admin_devices === 1 才报，两位管理员各一台时漏报）
    if (typeof f.admin_devices === "number") {
      const holders = typeof f.root_holders === "number" ? f.root_holders : 0;
      if (holders === 0 && f.admin_devices >= 1) push("single_admin_device", "info", null);
      else if (holders === 1 && !((f.root_packages ?? 0) > 0)) push("single_admin_device", "info", 1);
    }
  }
  out.push(...usageNeeds(f, now));
  return out;
}

/** 第 75 批（V49）：使用类的事——顺序与控制台 needsFrom 一致：未激活、沉睡、下滑、席位闲置、续费风险。usage 没给、内部客户、已终止的不判。 */
export function usageNeeds(f: Pick<CustomerFacts, "usage" | "status" | "subscription_until">, now: number): Need[] {
  const out: Need[] = [];
  const u = f.usage;
  if (!u || u.internal || f.status === "terminated") return out;
  if (u.label === "not_activated" && f.status === "active" && u.opened_days !== null && u.opened_days >= ACTIVITY_DEFAULTS.notActivatedWarnDays) out.push({ code: "not_activated", level: "warn", count: u.opened_days });
  if (u.label === "dormant") out.push({ code: "dormant", level: "warn", count: u.days_idle });
  if (u.label === "declining") out.push({ code: "declining", level: "info", count: null });
  if (u.seats_idle) out.push({ code: "seats_idle", level: "info", count: u.active_seated_30d });
  if (u.renewal_risk) out.push({ code: "renewal_risk", level: "danger", count: Math.max(0, Math.ceil((Date.parse(f.subscription_until) - now) / DAY_MS)) });
  return out;
}

/** 第 75 批（V49，S-4）：律所根持有台数（没移除、带律所根签名证明上报的电脑）与其中导出过的带律所根恢复包份数（最多的那台）。只用计数。 */
export function rootHolding(devices: Iterable<{ revoked_at: string | null; root_held?: { packaged: number } }>): { root_holders: number; root_packages: number } {
  let holders = 0;
  let packages = 0;
  for (const d of devices) {
    if (d.revoked_at || !d.root_held) continue;
    holders += 1;
    packages = Math.max(packages, d.root_held.packaged);
  }
  return { root_holders: holders, root_packages: packages };
}

/**
 * 第 74 批 FX10（M2）：由律所根确认过的在用管理员电脑台数（只用控制面的电脑登记）——没移除、证书签发者是律所根（firm_root；账号签发钥直接登记的 account_ca 不算：
 * 它们还没被律所根确认，不能接收团队共享事项）；是不是管理员：有账号的按账号现在是启用的管理员，没账号的（第 44 批之前入组）按证书角色。
 */
export function adminDeviceCount(devices: Iterable<{ revoked: boolean; issuer: string; account: { role: string; status: string } | null; cert_role: string }>): number {
  let n = 0;
  for (const d of devices) {
    if (d.revoked || d.issuer !== "firm_root") continue;
    if (d.account ? d.account.role === "admin" && d.account.status === "active" : d.cert_role === "admin") n += 1;
  }
  return n;
}

/** 汇总给“要处理的事”一排信号：只数客户家数（一家多条同类只算一家）；first_login_pending 只作提示，单列 */
export function needsSummary(rows: { needs: Need[] }[]): Record<"activation" | "seats" | "devices" | "paused" | "expiring" | "expired" | "alerts" | "locked" | "first_login" | "no_admin" | "single_admin_device" | "not_activated" | "dormant" | "declining" | "seats_idle" | "renewal_risk", number> {
  const has = (r: { needs: Need[] }, ...codes: NeedCode[]) => r.needs.some((n) => codes.includes(n.code));
  const count = (...codes: NeedCode[]) => rows.filter((r) => has(r, ...codes)).length;
  return {
    activation: rows.filter((r) => r.needs.some((n) => n.code === "activation_code_missing" || n.code === "activation_pending" || (n.code === "first_login_pending" && n.level === "warn"))).length,
    seats: count("seats_short"),
    devices: count("devices_pending"),
    paused: count("paused"),
    expiring: count("expiring"),
    expired: count("expired"),
    alerts: count("alerts_open"),
    locked: count("members_locked"),
    first_login: count("first_login_pending"),
    // 第 74 批 FX10：已开通但没有管理员账号（M9，计入待办）；只有一台管理员电脑（M2，只作提示）
    no_admin: count("no_admin"),
    single_admin_device: count("single_admin_device"),
    // 第 75 批（V49）：使用类（家数）
    not_activated: count("not_activated"),
    dormant: count("dormant"),
    declining: count("declining"),
    seats_idle: count("seats_idle"),
    renewal_risk: count("renewal_risk"),
  };
}

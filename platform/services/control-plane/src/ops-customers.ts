/**
 * 第 74 批（V48，工作线戊，A9 §5）：运营控制台“客户”页的只读聚合——每家客户“要处理的事”。
 *
 * 只从已有状态推导，不写任何状态、不改计费口径与路由；路由与鉴权在 server.ts（GET /v1/ops/customers，tenant.read）。
 * 本文件只放纯函数（输入是一行客户的事实，输出是要处理的事），便于用例直接核对口径。
 */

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
 */
export type NeedCode = "activation_code_missing" | "activation_pending" | "first_login_pending" | "seats_short" | "devices_pending" | "alerts_open" | "paused" | "expiring" | "expired" | "members_locked" | "no_ai";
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
  return out;
}

/** 汇总给“要处理的事”一排信号：只数客户家数（一家多条同类只算一家）；first_login_pending 只作提示，单列 */
export function needsSummary(rows: { needs: Need[] }[]): Record<"activation" | "seats" | "devices" | "paused" | "expiring" | "expired" | "alerts" | "locked" | "first_login", number> {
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
  };
}

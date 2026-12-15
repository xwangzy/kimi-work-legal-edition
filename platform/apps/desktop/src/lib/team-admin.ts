/**
 * 第 72 批（V46，D-304、D-305，契约 02 §3.4）：团队管理（管理员层）的纯函数与文案——成员、席位、邀请、新电脑策略、危险操作的后果说明。
 * 这里是管理员看的内容，允许“席位”这类管理用语（律师层另见 lib/workspace.ts）。
 */
import { dueLabel, teamErrorText, WS_ROLE_LABEL, type WorkspaceRole } from "./workspace.ts";
import { dayOnly } from "./team-matters.ts";

/** 角色说明（邀请、改角色时写在选项旁）：只写能做什么，不写内部权限名。 */
export const ROLE_HINT: Readonly<Record<WorkspaceRole, string>> = {
  admin: "可以邀请、移出成员，分配席位，改团队设置",
  partner: "可以查看成员与用量，不能修改",
  lawyer: "办自己的事项，以及同事共享给他的事项",
  assistant: "同律师；适合协助整理材料的同事",
};
export const ROLE_ORDER: readonly WorkspaceRole[] = ["lawyer", "partner", "assistant", "admin"];

/**
 * 管理员“移出团队”的后果说明。纯函数。
 * 第 74 批（D-317，U-4）：第 3 条按事实写——exitStudio = 云端会为没有别的工作空间的人开个人工作室（team.members.list 的 exit_studio_supported）；
 * 管理员不知道他有没有别的工作空间（那是他在别处的信息），所以只说“只在本团队的人”。
 * 第 74 批 FX9（设计评分 P6、验收 A·P3-4）：压成三条短句（他会怎样 / 他电脑上的团队资料 / 他的去处），细节收进 removeDetails（折叠）；
 * 工作室带不带试用额度按这个人写（成员行 exit_studio_trial；云端没给时如实说“看他以前领没领过试用”）；
 * “移出前请先交接好”只在不知道交接状态时（旧云端）写——知道时上面的状态卡已经说了，不再重复、不再与“已没有要交接的”矛盾。
 */
export function removeLines(who: string, exitStudio?: boolean, o: { trial?: boolean | null; handoverKnown?: boolean } = {}): string[] {
  const trial = o.trial === true ? "带试用额度" : o.trial === false ? "没有 AI 额度，要用 AI 须购买套餐或联系中软" : "带不带试用额度看他以前领没领过试用";
  return [
    `${who}的所有电脑在 2 分钟内退出这个团队，席位释放。`,
    // 第 74 批（D-325）：离开团队后他电脑上的团队空间锁定、30 天后自动清除（细节与不能保证的情形在 removeDetails）
    "他电脑上的团队资料会锁定；30 天后在他电脑联网核对时自动清除，期间重新启用可恢复。",
    exitStudio === true
      ? `只在本团队的人，云端会为他开一个个人工作室（${trial}），他用原来的账号登录即可，与本团队完全隔离。`
      : "只在本团队的人移出后登录不了，要回来需重新启用。",
    ...(o.handoverKnown ? [] : [`移出前，请先请${who}在自己电脑的“设置 → 团队 → 离所交接”里把负责的事项交接好。`]),
  ];
}

/** 移出确认框折叠的细节（第 74 批 FX9，P6-3）。纯函数。 */
export function removeDetails(): string[] {
  // FX3（SR2-P2-4）：只写能保证的——清除发生在他电脑联网核对时；他断网或改动本机文件时无法保证；离开前已复制走的收不回
  return [
    "他断网或改动本机文件时无法保证清除，离开前已复制走的内容也收不回；锁定期间管理员也看不到这些资料。",
    "他的个人空间和他加入的其他团队不受影响。之后可在成员列表里重新启用，或重新邀请。",
  ];
}

/** 管理员“停用”的后果说明（可随时启用，区别于移出）。纯函数。 */
export function disableLines(who: string): string[] {
  // 第 74 批（D-325 拍板）：停用只锁定、不清除（区别于移出）
  return [`停用后${who}的所有电脑立即退出这个团队，席位释放；他电脑上的团队资料会锁定，重新启用后可继续使用。`, "可以随时重新启用（有空席位时自动分回席位）。"];
}

/** 释放席位的后果。纯函数。 */
export function releaseSeatLine(who: string): string {
  return `释放后${who}暂时不能用 AI（本机的事项和文件照常可用），直到再给他分配席位。`;
}

/** 改角色的确认句。纯函数。 */
/** 角色高低（与云端、内核设备证书的口径一致：助理 < 律师 < 合伙人 < 管理员）。 */
const ROLE_RANK: Readonly<Record<string, number>> = { assistant: 0, lawyer: 1, partner: 2, admin: 3 };

/**
 * 改角色确认框的说明。第 76 批（D-366）：往高改时，云端按“账号角色与电脑证书角色取低者”判、本机按证书判，
 * 他已经确认过的电脑仍按原来的角色工作（证书角色只在确认电脑时签定，云端与管理员都不能事后提高）——如实写明。纯函数。
 */
export function roleChangeLine(who: string, role: WorkspaceRole, from?: string | null): string {
  const raised = !!from && (ROLE_RANK[role] ?? -1) > (ROLE_RANK[from] ?? 99);
  return `把${who}改为${WS_ROLE_LABEL[role]}？${WS_ROLE_LABEL[role]}${ROLE_HINT[role]}。${raised ? `${who}已经确认过的电脑仍按原来的角色工作，新角色在之后新确认的电脑上生效。` : ""}`;
}

/** 团队成员行（云端 /v1/firm/members 每行，C-2）。 */
export interface TeamMemberRow {
  aid: string;
  name: string | null;
  email?: string | null;
  role: string;
  status: string;
  disabled_by?: "platform" | "team" | null;
  person_phone_masked?: string | null;
  seat?: { sid: string; assigned_at: string } | null;
  seat_used?: boolean;
  devices_summary?: { signed_in: number; limit: number | null } | null;
  /** 云端区分“移出 / 退出”与“停用”的字段（待云端补，见 03 契约变更记录；没有时界面合写）。 */
  removed?: boolean;
  disabled_kind?: "disabled" | "removed" | "left";
  last_login_at?: string | null;
  /** 第 75 批（V49）起云端给团队管理员的使用口径：近 30 日有没有在用、最近使用日期（只到日，YYYY-MM-DD）；旧云端没有。 */
  in_use_30d?: boolean;
  last_used_on?: string | null;
  created_via?: string | null;
  /** 第 74 批（D-316）：他的电脑最近一次上报的交接计数（云端 member_handover；没上报过为 null；旧云端没有这一项）。 */
  handover?: { sole_owner_matters: number; controller_matters: number; reported_at: string } | null;
  /** 第 74 批 FX9（验收 A·P3-4）：若现在移出、云端为他开的个人工作室带不带试用（云端按人给；没给为缺省）。 */
  exit_studio_trial?: boolean | null;
}

/** 交接计数“新鲜”的时长：24 小时内上报的“没有要交接的”才不要求勾选（第 74 批 FX9，M7）。 */
export const HANDOVER_FRESH_MS = 24 * 3600_000;

/**
 * 第 74 批（D-316，A6 U-4）：移出确认框里的交接状态。supported = 云端有交接计数能力（team.members.list 的 handover_supported）；
 * 旧云端不写这一段（与原来一样）。计数 > 0 时 waive = true：须勾选“放弃交接”才能移出（云端记审计）。
 * 第 74 批 FX9（M7）：ack = 要不要勾选才能移出——计数为 0 且 24 小时内上报的不要求（"none"）；上报旧了、没上报过、旧云端照旧勾“已交接完”（"done"）；
 * 计数 > 0 勾“放弃交接”（"waive"）。纯函数。
 */
export function handoverLines(m: Pick<TeamMemberRow, "handover">, who: string, supported: boolean | undefined, now = Date.now()): { lines: string[]; waive: boolean; ack: "none" | "done" | "waive" } {
  if (supported !== true) return { lines: [], waive: false, ack: "done" };
  const h = m.handover ?? null;
  if (!h) return { lines: [`不知道${who}还有没有没交接的事项（他的电脑没上报过）：移出前请先确认他已在自己电脑的“设置 → 团队 → 离所交接”里交接完。`], waive: false, ack: "done" };
  const when = dueLabel(h.reported_at, now);
  if (h.sole_owner_matters <= 0 && h.controller_matters <= 0) {
    const t = Date.parse(h.reported_at);
    const fresh = Number.isFinite(t) && now - t <= HANDOVER_FRESH_MS && t - now <= 5 * 60_000;
    return fresh
      ? { lines: [`${who}的电脑上报：已没有要交接的团队共享事项（${when}）。`], waive: false, ack: "none" }
      : { lines: [`${who}的电脑上报：已没有要交接的团队共享事项（${when}，超过一天了，之后可能有变化）。`], waive: false, ack: "done" };
  }
  const parts = [h.sole_owner_matters > 0 ? `还是 ${h.sole_owner_matters} 个还在办的团队共享事项的唯一负责人` : "", h.controller_matters > 0 ? `还管着 ${h.controller_matters} 个事项的同事之间同步` : ""].filter(Boolean);
  return {
    lines: [`${who}${parts.join("，")}（他的电脑 ${when} 上报）。没交接就移出，这些事项以后加人、移人都会受影响：请先请他在自己电脑的“设置 → 团队 → 离所交接”里交给同事。`],
    waive: true,
    ack: "waive",
  };
}

/** 成员状态（人话 + 色调）。移出与停用在云端是同一状态（都停用了这个成员身份），界面不硬分。纯函数。 */
export function memberStatus(m: Pick<TeamMemberRow, "status" | "disabled_by" | "removed" | "disabled_kind">): { text: string; tone: "ok" | "off" | "bad" } {
  if (m.status === "active") return { text: "正常", tone: "ok" };
  if (m.disabled_by === "platform") return { text: "被中软停用", tone: "bad" };
  // 第 72 批评分 C12：“已停用”与“已移出”分开——云端成员行带 removed / disabled_kind 时按它说；旧字段分不开时如实合写
  if (m.disabled_kind === "left") return { text: "已退出", tone: "off" };
  if (m.removed === true || m.disabled_kind === "removed") return { text: "已移出", tone: "off" };
  if (m.removed === false || m.disabled_kind === "disabled") return { text: "已停用", tone: "off" };
  return { text: "已停用或移出", tone: "off" };
}

/** 行尾“…”菜单（C10 第 2 条）：每项一句后果，危险项置底。纯函数。 */
export function memberMenu(a: ReturnType<typeof memberActions>): { key: "assign" | "release" | "disable" | "enable" | "remove"; label: string; hint: string; danger: boolean }[] {
  const out: { key: "assign" | "release" | "disable" | "enable" | "remove"; label: string; hint: string; danger: boolean }[] = [];
  if (a.seat === "assign") out.push({ key: "assign", label: "分配席位", hint: "可以用 AI", danger: false });
  if (a.seat === "release") out.push({ key: "release", label: "释放席位", hint: "保留成员，暂时不能用 AI", danger: false });
  if (a.enable) out.push({ key: "enable", label: "重新启用", hint: "恢复成员身份；有空席位时自动分回", danger: false });
  if (a.disable) out.push({ key: "disable", label: "停用", hint: "暂时不能登录，可随时重新启用", danger: false });
  if (a.remove) out.push({ key: "remove", label: "移出团队…", hint: "离开团队；之后可重新启用或重新邀请", danger: true });
  return out;
}

/** 成员行的“电脑”一格：“1 / 3 台”（同时登录 / 上限）。纯函数。 */
/**
 * 第 76 批（N-U11）：成员表“近 30 日在用”一列——云端 /v1/firm/members 每行的 in_use_30d / last_used_on（团队管理员只看这个口径，不看逐日与任务数）。
 * 旧云端没有这两项：退回“最近登录”（last_login_at）；也没有就留空“—”，不报错。纯函数。
 */
export function memberUseCell(m: Pick<TeamMemberRow, "in_use_30d" | "last_used_on" | "last_login_at">, now = Date.now()): { text: string; sub: string | null; on: boolean } {
  if (typeof m.in_use_30d === "boolean") {
    const last = m.last_used_on ? `最近使用 ${dayOnly(m.last_used_on, now)}` : null;
    return m.in_use_30d ? { text: "在用", sub: last, on: true } : { text: last ? "近 30 日未使用" : "从未使用", sub: last, on: false };
  }
  return { text: m.last_login_at ? `最近登录 ${dayOnly(m.last_login_at, now)}` : "—", sub: null, on: false };
}
/** 这一列的表头：云端给了使用口径叫“近 30 日在用”，旧云端叫“最近登录”。纯函数。 */
export function memberUseHeader(rows: readonly Pick<TeamMemberRow, "in_use_30d">[]): string {
  return rows.some((m) => typeof m.in_use_30d === "boolean") ? "近 30 日在用" : "最近登录";
}
/** 表头的口径说明（第 76 批评分第一轮 4-2）：云端按网关用量账本算，只登录、同步不算。旧云端（最近登录）不给。纯函数。 */
export function memberUseHeaderHint(rows: readonly Pick<TeamMemberRow, "in_use_30d">[]): string | undefined {
  return rows.some((m) => typeof m.in_use_30d === "boolean") ? "近 30 日内用过 AI 就算在用；只登录、同步不算。日期只到天" : undefined;
}

export function devicesCell(d: TeamMemberRow["devices_summary"]): string {
  if (!d) return "—";
  return d.limit ? `${d.signed_in} / ${d.limit} 台` : `${d.signed_in} 台`;
}

/**
 * 成员行的可用操作（管理员）。不能对自己移出 / 停用；被中软停用的不能启用。
 * 第 74 批 FX3：本人退出团队的不能“重新启用”（云端 409 left_requires_invite）——要回来请重新邀请、由他本人接受。纯函数。
 */
export function memberActions(m: TeamMemberRow, myAid: string | null): { role: boolean; seat: "assign" | "release" | null; disable: boolean; enable: boolean; remove: boolean } {
  const me = !!myAid && m.aid === myAid;
  const active = m.status === "active";
  const seated = m.seat ? true : m.seat_used === true;
  return {
    role: active,
    seat: active ? (seated ? "release" : "assign") : null,
    disable: active && !me,
    enable: !active && m.disabled_by !== "platform" && m.disabled_kind !== "left",
    remove: active && !me,
  };
}

/** 团队席位一句话（只读摘要）。纯函数。 */
export function seatSummary(seats: { total: number; used: number } | null | undefined): string | null {
  if (!seats || !Number.isFinite(seats.total)) return null;
  const free = Math.max(0, seats.total - seats.used);
  return `席位（AI 使用名额）${seats.used} / ${seats.total} 已分配${free > 0 ? `，空 ${free} 个` : "，已满"}`;
}

/**
 * 第 74 批（D-321，A7 U-5 方案 0）：团队成员表顶部“n 位成员没有名额”——零新数据，只用成员表里已有的 seat（与行内“席位：无”同一判定）。
 * 管理员不在事项里，看不到谁在哪个事项：这里只说后果（收不到团队共享事项、用不了 AI），不点名事项。
 * 能管理且有空席位给“去分配”（定位到第一位没有名额的成员那一行，分配仍在行尾菜单里逐个点）；席位已满写清怎么办、不给按钮；只读（合伙人）请管理员分配。纯函数。
 */
export function noSeatBanner(members: readonly TeamMemberRow[], seats: { total: number; used: number } | null | undefined, canEdit: boolean): { text: string; assign: boolean; first: string | null } | null {
  const without = members.filter((m) => memberActions(m, null).seat === "assign");
  if (without.length === 0) return null;
  const head = `${without.length} 位成员没有名额，收不到团队共享事项、也用不了 AI`;
  const full = !!seats && Number.isFinite(seats.total) && seats.used >= seats.total;
  if (!canEdit) return { text: `${head}：请管理员分配`, assign: false, first: null };
  if (full) return { text: `${head}：席位已满，先释放不用的名额，或联系 Kimi Work 客服加席位`, assign: false, first: null };
  return { text: head, assign: true, first: without[0]!.aid };
}

/** 团队邀请（云端 teamInviteView）。 */
export interface TeamInviteRow {
  id: string;
  name: string;
  role: string;
  status: "open" | "accepted" | "revoked" | "expired" | string;
  created_at: string;
  expires_at: string;
  accepted_at?: string | null;
}
export const INVITE_STATUS: Readonly<Record<string, string>> = { open: "未使用", accepted: "已加入", revoked: "已撤回", expired: "已过期" };

/** 邀请分两组：未使用的在前（可撤回），其余收进“已处理”。纯函数。 */
export function splitInvites(list: readonly TeamInviteRow[]): { open: TeamInviteRow[]; done: TeamInviteRow[] } {
  return { open: list.filter((x) => x.status === "open"), done: list.filter((x) => x.status !== "open") };
}

/** 成员新电脑策略的说明（D-304）。纯函数。 */
export const MEMBER_DEVICE_POLICY: Readonly<Record<"auto" | "approve", { label: string; hint: string }>> = {
  // 第 72 批（U-2b）：直接登录的电脑可“事后确认”——成员在团队共享处申请一次，你在“电脑待确认”里核对确认一次即可接收团队共享事项
  auto: { label: "直接登录", hint: "成员在新电脑上用手机号验证码登录后即可使用（推荐）。这台电脑要接收团队共享事项时，成员申请一次、你在“设置 → 团队 → 电脑待确认”里核对确认一次即可。" },
  approve: { label: "须管理员确认", hint: "成员的新电脑要等你在“电脑待确认”里确认后才能登录使用，确认过的电脑可以接收团队共享事项。已登录的电脑不受影响。" },
};

/** 第 72 批（U-2b）：电脑待确认里一行的标题——“<姓名> 的 <电脑名> 申请接收团队共享事项”（电脑没起名时写“电脑”）。纯函数。 */
export function upgradeTitle(r: { name?: string | null; device_name?: string | null; role?: string | null }): string {
  // 第 72 批：写出申请人的角色（证书将按它签发）——管理员核对，防止云端借申请提权
  const role = r.role && r.role in WS_ROLE_LABEL ? `（${WS_ROLE_LABEL[r.role as WorkspaceRole]}）` : "";
  return `${r.name ?? "本所成员"}${role} 的${r.device_name ? ` ${r.device_name} ` : "电脑"}申请接收团队共享事项`;
}

/** 第 72 批（补测 D4）：输入框里是不是正好 12 位数字（忽略空格与连字符）——是才能点“确认”，逐位比对在内核。纯函数。 */
export function twelveDigits(typed: string): boolean {
  return /^\d{12}$/.test(typed.replace(/[\s-]/g, ""));
}

/** 第 72 批（U-2b）：输入的核对码与这台电脑算出的是否逐位一致（只比数字，忽略空格与连字符；须满 12 位）。纯函数。 */
export function sameCheckCode(typed: string, code: string): boolean {
  const d = (v: string) => v.replace(/[\s-]/g, "");
  return /^\d{12}$/.test(d(typed)) && d(typed) === d(code);
}

/** 管理员操作的错误补充（内核没有映射的原因码）。 */
const ADMIN_ERROR_TEXT: Readonly<Record<string, string>> = {
  cannot_remove_self: "不能移出自己：要离开请用“退出团队”",
  cannot_disable_self: "不能停用自己",
  seats_full: "席位已用满：请先释放一个席位，或联系中软增加席位",
  seat_assigned: "这名成员已经有席位",
  seat_unknown: "这名成员没有在用的席位",
  invite_not_open: "这份邀请已被接受、撤回或已过期",
  invites_too_many: "未使用的邀请太多：请先撤回不用的邀请",
  device_limit_over_plan: "电脑上限不能超过套餐设定：需要更多请联系中软",
  phone_hint_invalid: "手机号提示只填手机号或后四位",
  check_code_mismatch: "入组核对码不一致：不要确认，请让对方重新念一遍；仍不一致请点“拒绝”，并联系 Kimi Work 客服",
  upgrade_stale: "这台电脑或它的成员身份已变化（已移除、已停用、已移出团队或角色已调整）：请刷新",
  // 第 74 批 FX3：本人退出团队的不能“重新启用”
  left_requires_invite: "他是自己退出的：请重新邀请他加入",
  // 第 74 批（D-316）：打开确认框之后他的电脑才上报了还有没交接的事项
  handover_pending: "他的电脑刚上报还有没交接的团队共享事项：请刷新后勾选“放弃交接”再移出，或先请他交接",
};
export function adminErrorText(e: unknown): string {
  return teamErrorText(e, ADMIN_ERROR_TEXT);
}

/**
 * 第 76 批第二轮评分 N1：账号新电脑的申请里的角色与这台电脑记录的不一致——在团队页改过角色、或以新角色重新邀请后换电脑都会这样，
 * 不是“传送中被改动”。如实写两边各是什么，请管理员先与本人核对；确认问句写明按申请的角色确认、证书也按它签。纯函数。
 */
export function roleMismatchText(requested: string, local: string): { line: string; question: (who: string) => string; button: string } {
  const req = WS_ROLE_LABEL[requested as WorkspaceRole] ?? requested;
  const loc = WS_ROLE_LABEL[local as WorkspaceRole] ?? local;
  return {
    line: `申请里的角色是${req}，这台电脑记录的是${loc}。改过角色或以新角色重新邀请后会这样，不是申请被改动；请先与本人核对角色。`,
    question: (who) => `这是${who}的账号在一台新电脑上申请加入，申请里的角色是${req}（这台电脑原来记录的是${loc}）。请先电话或当面联系本人，核对他现在的角色，并请他读出新电脑屏幕上的 12 位入组核对码，与这里逐位对照。都对得上吗？确认后这台新电脑按${req}工作，这里的记录也改为${req}。`,
    button: `按${req}批准`,
  };
}

/** V55 G0⑧：核对方式（进审计）。 */
export const VERIFIED_HOW = [
  ["in_person", "当面看屏幕"],
  ["phone", "回拨所内登记电话"],
  ["video", "视频看屏幕"],
] as const;
export type VerifiedHow = (typeof VERIFIED_HOW)[number][0];
export const CODE_LOCKED_TEXT = "核对码连续三次不一致，这份申请已自动拒绝。请告诉本所风控，并请对方在那台电脑上重新申请。";
/** 已经错过几次：满三次自动拒绝，提前说清楚。 */
export const codeLeftText = (n: unknown): string | null => (Number(n) > 0 ? `已经不一致 ${Number(n)} 次，满 3 次自动拒绝。` : null);
/** 表下的固定说明（06 §11）：一位申请人写他的名字，几位或没有名字写“对方”。 */
export function joinFoot(names: readonly (string | null | undefined)[]): string {
  const who = names.length === 1 && names[0] ? names[0] : "对方";
  return `请当面看那台电脑的屏幕，或回拨${who}在所内登记的电话听他念。不要用对方打来的电话核对，也不要用他发来的截图。`;
}

/** 确认 / 拒绝失败时本行的一句话：核对码不一致、已锁定用内核的原话（写着还能不能试、该告诉谁），其余按管理员话术。纯函数。 */
export function upgradeErrorText(e: unknown): string {
  const reason = (e as { detail?: { reason?: unknown } })?.detail?.reason;
  const message = (e as { message?: unknown })?.message;
  if (["check_code_mismatch", "check_code_locked", "check_code_required", "verified_how_required"].includes(String(reason)) && typeof message === "string") return message;
  return adminErrorText(e);
}

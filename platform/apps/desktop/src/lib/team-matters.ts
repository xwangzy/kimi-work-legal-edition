/**
 * 第 73 批（V47，D-307～D-310，契约 02 §3）：团队共享事项在界面这一侧的纯函数——谁能看到、选同事、事项成员行、同步状态、开通同事之间同步。
 *
 * - 只在团队空间出现（个人空间一处不变）；“和同事一起办”要这台电脑经团队确认（律所根签的证书），且事项不是“客户要求不上云”。
 * - 同事电脑能否接收与第 72 批同一口径（lib/workspace.ts shareReadyText 的 peer 分支），不另起句库。
 * - 所内没开通同事之间同步时允许建团队事项，如实说“开通后才收得到”；这句只在列表上方说一次，不逐行重复。
 * - 律师层不讲中继、证书、密钥、纪元、包裹（用例 b73-team-matters-ui 把这几个词作为本批文案的门禁）。
 */
import type { MatterMemberRow, MatterRole, MatterSync, RelayStatus, ShareRelayStatus, TeamRoster, TeamRosterMember } from "../api.ts";
import { shareReadyText, WS_ROLE_LABEL, type WorkspaceKind, type WorkspaceRole } from "./workspace.ts";
import { shareBoundaryLines } from "./share-basis.ts";

export type CollabScope = "personal" | "team";

/** 新建事项“谁能看到”的两段（A5 §6.3 定稿）。 */
export const SCOPE_OPTIONS: readonly { v: CollabScope; label: string; hint: string }[] = [
  { v: "personal", label: "只有我", hint: "只在你的电脑上；以后可以在事项里加同事。" },
  // 设计评分第一轮（跨页 2）：律师层不讲服务方与加密原理的细节，只说“加密同步”
  { v: "team", label: "团队共享", hint: "加进来的同事在自己的电脑上也能看到、一起办；内容在你们的电脑之间加密同步。" },
];

/** 所内还没开通同事之间同步（规则没允许）。 */
export const RELAY_NOT_ALLOWED_TEXT = "所内还没开通同事之间同步：加进来的同事要等管理员开通后才收得到。";
/** 中软还没为本所开通（服务没部署）。 */
export const RELAY_NOT_CONFIGURED_TEXT = "中软还没为本所开通同事之间同步：加进来的同事要等开通后才收得到。";
/** 第 73 批（验收 P2-1）：我没有 AI 使用名额，同事之间同步用不了（律师层说“AI 使用名额”，不说席位）。 */
export const NO_SEAT_TEXT = "你还没有分配到 AI 使用名额，同事之间同步用不了：请找管理员在“设置 → 团队”里分配。";
/** 第二轮复评 T13（43）：这台电脑已确认、但我没有 AI 使用名额——合成一句，不打对勾。 */
export const NO_SEAT_CONFIRMED_TEXT = "这台电脑已经管理员确认；但你还没有分配到 AI 使用名额，同事之间同步暂时用不了：请找管理员在“设置 → 团队”里分配。";
/** 第 73 批（验收 P2-2）：负责人已把我移出这个事项（本机如实得知）。 */
export const REMOVED_ME_TEXT = "负责人已把你移出这个事项：之后同事的改动你不会再收到，你的改动也不会再同步给同事；你电脑上已有的内容保留，只能查看。";
/** 有风控负责人的所：移出只封存，清除要先由风控允许。 */
export const REMOVED_SEALED_TEXT = "这台电脑上的这份副本已封存，现在还不能移除。需要移除的，请本所风控负责人在网页控制台“本所治理”里允许；允许后这台电脑下次联网就可以移除。";
/**
 * 被移出的成员“从我的电脑移除”（第二轮复评 T13，内核 matters.remove_local_copy）：确认框要写清的三件事。纯函数。
 * 第 74 批（D-320）：ownerDeleted = 负责人已删除这个事项（中软上的副本已删）——第二条换成如实的一句。
 */
export function removeLocalCopyLines(ownerDeleted = false): string[] {
  // 11d：句子写短，靠 text-wrap: pretty 折行，不手动断行
  return [
    "这台电脑上这个事项的全部内容（材料、代号对照、审查意见、事实、成果）都会删除，无法恢复。",
    ownerDeleted ? "负责人已删除这个事项，中软上的加密副本也已删除（7 天内清除，备份里的旧副本再过 14 天内清除）；其他同事电脑上的副本由他们自己处理。" : "负责人和其他同事电脑上的这个事项、中软那里的加密副本都不受影响。",
    "删除后生成删除回执；法律保全中的事项不能删除。",
  ];
}
/** 第 74 批（D-320；D-330）：负责人已删除这个团队共享事项（本机核验过负责人签名的删除声明；事项页一条说明，旁边“从我的电脑移除…”）。 */
export const OWNER_DELETED_TEXT = "负责人已删除这个事项：中软上的加密副本已删除（7 天内清除，备份里的旧副本再过 14 天内清除），之后不会再和同事同步；你电脑上已有的内容保留，只能查看。";
/**
 * 第 74 批（D-330 第 2 条）：中软说这个事项已删除，但没有负责人签名的删除声明（或核验不过）——不是负责人删的，原因未确认。
 * 事项照常可用、不转只读、不引导删本机副本；同步自动重试（中软可在 7 天内恢复）。
 */
export const RELAY_COPY_MISSING_TEXT = "中软上的副本被异常删除（原因未确认）：没有负责人签名的删除记录，这不是负责人删除的。你电脑上的内容照常可用、可以继续改，同步会自动重试；请告诉负责人或律所管理员联系 Kimi Work 客服核实（7 天内可以恢复）。";
/** 第 74 批（D-319）：本所规则已过期，同事之间同步暂停（事项成员页同步状态的说明行；成员看得懂、知道找谁）。 */
export const RELAY_EXPIRED_TEXT = "本所规则已过期，同事之间同步已暂停：请管理员在 设置 → 团队 里续期。改动先留在这台电脑上，续期后自动同步给同事。";
/** 连不上 Kimi Work（离线）时的统一说法开头（第二轮复评 T14：“联 / 连”、服务叫法统一）。 */
export const OFFLINE_HEAD = "暂时连不上 Kimi Work";

/**
 * 同事之间同步能不能用（true 已开通 / false 没开通 / null 不知道），给 shareReadyText 与“谁能看到”的说明用。纯函数。
 * 第 73 批（D-309）：本所规则没允许（not_allowed）如实算“没开通”——原来映射成“不知道”；只有规则过期回退（policy_fallback）是暂停、不是没开通，仍算不知道。
 */
export function relayReady(st: Pick<RelayStatus, "blocked" | "policy_fallback"> | null | undefined): boolean | null {
  if (!st) return null;
  if (st.blocked === "not_configured") return false;
  if (st.blocked === "not_allowed") return st.policy_fallback ? null : false;
  return st.blocked === null ? true : null;
}

/**
 * 第 74 批（D9，D6 对跑问题 3）：确认成员电脑之后结果句用的“所内是否已开通同事之间同步”——确认那一刻重读的 relay.status 为准；
 * 读失败（undefined）才用页面上已有的那份。纯函数。
 */
export function relayAfterConfirm(fresh: Pick<RelayStatus, "blocked" | "policy_fallback"> | null | undefined, cached: boolean | null): boolean | null {
  return fresh === undefined ? cached : relayReady(fresh);
}

/** 什么时候值得让内核看一眼所内规则是不是刚放开（team.refresh_share_state）：只在“没开通 / 不知道”时；已开通、没部署都不用。纯函数。 */
export function needsShareRefresh(sync: MatterSync | null | undefined): boolean {
  // 内核在“没有名额”时同样按节流同步一次（管理员刚分配了名额就能马上用上）；第 74 批：规则已过期（管理员刚续期）同样
  return sync === "not_allowed" || sync === "unknown" || sync === "no_seat" || sync === "expired";
}

/** relay.status → 事项成员页同一套状态（与内核 matters.members.list 的 sync 同口径）。纯函数。 */
export function relaySyncOf(st: Pick<RelayStatus, "blocked" | "policy_fallback" | "credential_error" | "policy_fallback_reason"> | null | undefined): MatterSync {
  if (!st) return "unknown";
  // 没分配过名额（no_seat）与被收回（seat_revoked，实拍：管理员释放名额后凭据报这个）都是“没有名额”
  if (st.credential_error === "credential_no_seat" || st.credential_error === "credential_seat_revoked") return "no_seat";
  if (st.blocked === "not_configured") return "not_configured";
  if (st.blocked === "not_allowed" && !st.policy_fallback) return "not_allowed";
  // 第 74 批（D-319）：本所规则已过期（要管理员续期），不再是没有说明的“不知道”
  if (st.blocked === "not_allowed" && st.policy_fallback_reason === "expired") return "expired";
  return st.blocked === null ? "ok" : "unknown";
}

export interface ScopeAvailability {
  /** 显示“谁能看到”（只在团队空间）。 */
  show: boolean;
  /** “和同事一起办”能不能选。 */
  team: boolean;
  /** 不能选时的一句原因。 */
  reason: string | null;
  /** 原因是这台电脑还没经团队确认：给“去申请 →”（设置 → 团队）。 */
  apply: boolean;
  /** 本所规定新建一律为团队事项：“只有我”不能选。 */
  must?: boolean;
}
/** 本所规定新建一律为团队事项时，把“只有我”去掉；客户要求不上云的照旧只在本机。纯函数。 */
export function withTeamOnly(a: ScopeAvailability, teamOnly: boolean, level: string): ScopeAvailability {
  if (!teamOnly || !a.show || level === "strict") return a;
  return { ...a, must: true, reason: a.team ? null : `本所规定新建事项一律为团队事项。${a.reason ?? ""}` };
}

/**
 * “谁能看到”的可用性（D-307）。kind 传 effectiveKind 的结果（不知道时按名单推断）。纯函数。
 * 顺序：云端还没有同事名单能力（整块不出现）→ 客户要求不上云（与这件事项的选择相关，就近说）→ 这台电脑还没经团队确认。
 */
export function scopeAvailability(o: { kind: WorkspaceKind | null; issuer: "firm_root" | "account_ca" | null; level: string; roster?: Pick<TeamRoster, "reason"> | null; /** 这台电脑已申请接收、等管理员确认（team.deviceShare.status = pending）。 */ applied?: boolean }): ScopeAvailability {
  if (o.kind !== "team") return { show: false, team: false, reason: null, apply: false };
  // 云端还没有同事名单能力（team.roster 回 not_supported，如线上 1.6 / 1.7）：团队共享相关入口照旧不出现（协调方口径；团队页那一行另说 CLOUD_UPGRADE_TEXT）
  if (o.roster?.reason === "not_supported") return { show: false, team: false, reason: null, apply: false };
  if (o.level === "strict") return { show: true, team: false, reason: "客户要求不上云的事项只在这台电脑上，不能设为团队共享。", apply: false };
  // 只在确知这台电脑是直接登录、还没经团队确认时置灰；不知道（null）时交给内核判断（device_not_confirmed 如实显示）
  // 端到端验收 P3-2：已申请、等确认时不再给“去申请 →”，如实说在等谁
  if (o.issuer === "account_ca")
    return o.applied
      ? { show: true, team: false, reason: "这台电脑已申请，等管理员确认后就能设为团队共享。", apply: false }
      : { show: true, team: false, reason: "这台电脑还没经管理员确认，不能设为团队共享：申请并确认后就可以。", apply: true };
  return { show: true, team: true, reason: null, apply: false };
}

/** 选中“谁能看到”某一项时下面那一行说明；团队共享且所内没开通同步时换成如实的一句。纯函数。 */
export function scopeHint(scope: CollabScope, relay: boolean | null, configured: boolean | null = null, sync: MatterSync | null = null): string {
  if (scope === "team" && sync === "no_seat") return NO_SEAT_TEXT;
  if (scope === "team" && relay === false) return configured === false ? RELAY_NOT_CONFIGURED_TEXT : RELAY_NOT_ALLOWED_TEXT;
  return SCOPE_OPTIONS.find((s) => s.v === scope)!.hint;
}

/** 建事项要提交的协作范围：选了一起办但现在不能选（如改成了“客户要求不上云”）时回落到“只有我”，选的同事不提交。纯函数。 */
export function scopeToSubmit(scope: CollabScope, avail: ScopeAvailability, picked: readonly string[]): { collab_scope?: CollabScope; members?: { user_id: string; matter_role: "editor" }[] } {
  if (!avail.show || scope !== "team" || !avail.team) return {};
  return { collab_scope: "team", members: picked.map((user_id) => ({ user_id, matter_role: "editor" as const })) };
}

/** 能加进事项的同事：名单里在用、不是自己、还不在事项里；按姓名排（云端已排，这里再稳一次）。纯函数。 */
export function pickableColleagues(roster: Pick<TeamRoster, "members"> | null | undefined, exclude: Iterable<string> = []): TeamRosterMember[] {
  const ex = new Set(exclude);
  return (roster?.members ?? []).filter((m) => m.status === "active" && !m.is_me && !ex.has(m.user_id)).sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
}

/** 选同事列表 6 人及以上时出搜索框（设计评分第一轮跨页 4）；按姓名包含匹配。纯函数。 */
export const PICKER_SEARCH_FROM = 6;
export function filterColleagues(list: readonly TeamRosterMember[], q: string): TeamRosterMember[] {
  const k = q.replace(/\s+/g, "");
  return k ? list.filter((m) => m.name.replace(/\s+/g, "").includes(k)) : [...list];
}

/** 选同事每一行的小字：角色 · 电脑还不能接收。纯函数。 */
export function colleagueMeta(m: Pick<TeamRosterMember, "role" | "can_receive" | "seat">): string {
  const role = m.role in WS_ROLE_LABEL ? WS_ROLE_LABEL[m.role as WorkspaceRole] : "";
  // 没有 AI 使用名额比“电脑还不能接收”更先挡住他（验收 P2-1）
  const why = m.seat === false ? "还没有 AI 使用名额" : shareReadyText({ kind: "peer", confirmed: m.can_receive, relay: null });
  return [role, why].filter(Boolean).join(" · ");
}

/** 名单取不到时选同事处的一句（不是错误：可以先建好，联网后在事项里加）。纯函数。 */
export function rosterNote(r: Pick<TeamRoster, "available" | "reason" | "members"> | null): string | null {
  if (!r) return "正在取同事名单…";
  if (r.available) return null;
  if (r.reason === "offline") return r.members.length > 0 ? `${OFFLINE_HEAD}：下面是上次取到的同事名单。` : `${OFFLINE_HEAD}，取不到同事名单：可以先建好，联网后在事项里加同事。`;
  if (r.reason === "not_supported") return `${TEAM_SHARE_UNAVAILABLE_TEXT}。`;
  return "暂时取不到同事名单：可以先建好，之后在事项里加同事。";
}

/** 首字头像（姓名第一个字；没有姓名用“同”）。纯函数。 */
export function avatarOf(name: string | null | undefined): string {
  const n = (name ?? "").trim();
  return n ? [...n][0]! : "同";
}

/**
 * 事项角色（D-308：负责人 / 一起办 / 只看；第 74 批 D-327 露出第三种“一起办 · 可签发”（issuer）——能复核签发成果、能被交给复核。
 * 复核（reviewer）在内核里等同一起办，不露；遇到时照实写）。
 */
export const MATTER_ROLE_LABEL: Readonly<Record<MatterRole, string>> = { owner: "负责人", editor: "一起办", viewer: "只看", reviewer: "复核", issuer: "一起办 · 可签发" };
export const MATTER_ROLE_OPTIONS: readonly { value: "editor" | "issuer" | "viewer"; label: string; hint: string }[] = [
  { value: "editor", label: "一起办", hint: "加材料、发起任务、改成果" },
  { value: "issuer", label: "一起办 · 可签发", hint: "还能复核签发成果；同事可以把成果交给他复核" },
  { value: "viewer", label: "只看", hint: "看材料和成果，不能改" },
];
/** 事项成员页里负责人能改的角色（第 74 批：含“一起办 · 可签发”）。纯函数。 */
export function roleEditable(role: string | null | undefined): boolean {
  return role === "editor" || role === "issuer" || role === "viewer";
}
export function matterRoleLabel(r: string | null | undefined): string {
  return r && r in MATTER_ROLE_LABEL ? MATTER_ROLE_LABEL[r as MatterRole] : "成员";
}

/** 事项成员排序：负责人在前，其次自己，再按姓名；已离开团队的排最后。纯函数。 */
export function sortMembers<T extends Pick<MatterMemberRow, "matter_role" | "is_me" | "name" | "departed">>(rows: readonly T[]): T[] {
  const rank = (m: T) => (m.departed ? 3 : m.matter_role === "owner" ? 0 : m.is_me ? 1 : 2);
  return [...rows].sort((a, b) => rank(a) - rank(b) || (a.name ?? "").localeCompare(b.name ?? "", "zh-Hans-CN"));
}

/** 成员显示名（内核不认识时给的是编号：律师层不露编号，写“一位同事”）。纯函数。 */
export function memberName(m: Pick<MatterMemberRow, "name" | "user_id">): string {
  const n = (m.name ?? "").trim();
  return n && n !== m.user_id && !/^usr_/.test(n) ? n : "一位同事";
}

/**
 * 成员行的小字（D-308）：已离开团队 / 电脑还不能接收（长句）；自己、能接收的不写。纯函数。
 * 所内没开通同步时那一句在列表上方说（syncNotice），这里不重复。
 */
export function memberRowNote(
  m: Pick<MatterMemberRow, "departed" | "can_receive" | "is_me" | "seat"> & Partial<Pick<MatterMemberRow, "matter_role" | "departed_confirmed">>,
  /** 第 76 批（真实两端联调）：看页面的人能不能调整成员；不能时已离开的行不再叫他“移出”（他做不了），只说已有的收不回。缺省按能（旧调用不变）。 */
  manage = true,
): { text: string; tone: "off" | "quiet"; /** 没有名额：看页面的人是团队管理员时给“去分配 →”。 */ assign?: boolean } | null {
  if (m.departed && !manage) return { text: "他已离开团队：他电脑上已有的这个事项的内容不会被收回。", tone: "off" };
  // 第 74 批（K-3）：已离开的负责人——中软还没确认他离开时如实说要等确认（确认后行尾才有“从事项移出…”）
  if (m.departed && m.matter_role === "owner" && m.departed_confirmed === false) return { text: "他已离开团队：这台电脑收到中软的确认后，就能把他从事项移出。", tone: "off" };
  // 设计评分第一轮 T10：已离开的行补一句后果（他现在收不到新内容的前提是移出；已有的不收回）
  if (m.departed) return { text: "他已离开团队：建议从事项移出，此后的新内容就不会再给他；他电脑上已有的内容不会被收回。", tone: "off" };
  if (m.is_me) return null;
  if (m.seat === false) return { text: "他还没有分配到 AI 使用名额，收不到这个事项：请管理员在“设置 → 团队”里分配。", tone: "quiet", assign: true };
  if (m.can_receive) return null;
  return { text: shareReadyText({ kind: "peer", confirmed: false, relay: null, long: true }), tone: "quiet" };
}

/** 事项成员列表上方的一句（sync 非 ok 时；不知道时不替它说）。admin = 这台电脑能开通（给“去开通 →”）。纯函数。 */
export function syncNotice(sync: MatterSync | null | undefined): { text: string; enable: boolean } | null {
  switch (sync) {
    case "not_allowed":
      return { text: RELAY_NOT_ALLOWED_TEXT, enable: true };
    case "not_configured":
      return { text: RELAY_NOT_CONFIGURED_TEXT, enable: false };
    case "unreachable":
      return { text: `${OFFLINE_HEAD}：改动先留在这台电脑上，连上后自动同步给同事。`, enable: false };
    case "pending":
      // 内核：刚建、刚改为团队共享，或有改动还没发出（会自动重试）
      return { text: "这个事项还在等第一次同步：联网时会自动同步给同事。", enable: false };
    case "no_seat":
      return { text: NO_SEAT_TEXT, enable: false };
    case "removed":
      return { text: REMOVED_ME_TEXT, enable: false };
    case "expired":
      return { text: RELAY_EXPIRED_TEXT, enable: false };
    case "deleted":
      return { text: OWNER_DELETED_TEXT, enable: false };
    case "copy_missing":
      return { text: RELAY_COPY_MISSING_TEXT, enable: false };
    default:
      return null;
  }
}

/** 事项头胶囊（D-310）：“团队共享 · 3 人”；还没取到人数时只写“团队共享”。读屏另有一句。纯函数。 */
export function teamPillText(n: number | null | undefined): { label: string; aria: string } {
  return typeof n === "number" && n > 0 ? { label: `团队共享 · ${n} 人`, aria: `团队共享，${n} 位事项成员，展开查看` } : { label: "团队共享", aria: "团队共享，展开查看事项成员" };
}

/** 人数口径（设计评分第一轮 T10）：胶囊与“事项成员 n”只数还在团队里的人，已离开的另计。纯函数。 */
export function memberCounts(rows: readonly Pick<MatterMemberRow, "departed">[]): { active: number; departed: number } {
  const departed = rows.filter((r) => r.departed).length;
  return { active: rows.length - departed, departed };
}

/**
 * 这个事项是不是团队共享事项（范围事实）：只在不是个人空间时成立（个人空间不可能有团队共享事项，D-310）。纯函数。
 * 侧栏 / 列表 / 搜索上显示什么记号另看 matterMark（负责人已把我移出的显示“已移出”，不显示团队共享）。
 */
export function isTeamShared(m: { collab_scope?: string | null } | null | undefined, kind: WorkspaceKind | null): boolean {
  return !!m && m.collab_scope === "team" && kind !== "personal";
}
/** 菜单、搜索副标题的前缀（“团队共享 · 客户甲 / 乙公司”）。纯函数。 */
export function teamPrefix(sub: string, shared: boolean): string {
  return shared ? (sub ? `团队共享 · ${sub}` : "团队共享") : sub;
}

/**
 * 侧栏 / 事项列表 / 搜索 / 输入框里的事项记号（协调方口径，第 73 批）：团队共享事项带灰色两人记号；
 * 负责人已把我移出的不再带团队共享记号，改为灰色“已移出”小标（读屏同）；个人空间都不出现。纯函数。
 */
export type MatterMark = "shared" | "removed" | null;
export function matterMark(m: { collab_scope?: string | null; removed_me?: boolean | null } | null | undefined, kind: WorkspaceKind | null): MatterMark {
  if (!m || kind === "personal") return null;
  if (m.removed_me) return "removed";
  return m.collab_scope === "team" ? "shared" : null;
}
/** 菜单、搜索副标题按记号加前缀（团队共享 · / 已移出 ·）。纯函数。 */
export function markPrefix(sub: string, mark: MatterMark): string {
  if (!mark) return sub;
  const head = mark === "removed" ? "已移出" : "团队共享";
  return sub ? `${head} · ${sub}` : head;
}

/** 云端还没有同事名单能力（team.roster 回 not_supported，如连线上 1.6 / 1.7）时团队页那一行的说法（协调方口径）——只给管理员看。 */
export const CLOUD_UPGRADE_TEXT = "需要中软把云端升级后才能使用";
/** 团队同事名单彼此可见的范围（设置 → 数据去向说明，13b）。 */
export const TEAM_ROSTER_VISIBILITY_TEXT = "团队同事能看到彼此的姓名、角色以及是否已分配 AI 使用名额（不含邮箱、手机号）";
/** 同一情形律师侧的说法（11c T13 43u：律师无事可做，不把运营方升级的事交给律师）。 */
export const TEAM_SHARE_UNAVAILABLE_TEXT = "团队共享暂时用不了，不影响只有我的事项；恢复后自动可用，无需操作";

/**
 * 我是负责人、但这台电脑现在不能调整成员时的一句（内核 can_manage = false）：最先同步这个事项的是另一位负责人 / 负责人暂时无法确认 / 已结案。纯函数。
 */
export function manageBlockedText(
  v: { is_owner: boolean; can_manage?: boolean; relay_controller?: string | null; takeover?: { available: boolean } | null; members: readonly Pick<MatterMemberRow, "user_id" | "name" | "is_me">[] },
  closed: boolean,
): string | null {
  if (!v.is_owner) return null;
  if (closed) return "事项已结案（只读）：不能再加同事、改角色或移出。";
  if (v.can_manage !== false) return null;
  // 第 74 批（U-3）：负责同步的同事已离开团队——由“由你接手同步管理…”那一条说（takeoverOffer），这里不再叫人去找已离开的人
  if (v.takeover?.available) return null;
  const ctl = v.relay_controller ? v.members.find((m) => m.user_id === v.relay_controller && !m.is_me) : null;
  if (ctl) return `这个事项的同事名单由${memberName(ctl)}管理：要加人、改角色或移出，请找他。`;
  return "这台电脑暂时不能调整这个事项的成员（负责人暂时无法确认，或还在等第一次同步）：联网同步一次后再试。";
}

/** 这台电脑能不能调整成员：内核给了 can_manage 就用它，旧内核按“负责人且进行中”。纯函数。 */
export function canManageMembers(v: { is_owner: boolean; can_manage?: boolean }, closed: boolean): boolean {
  return v.is_owner && !closed && v.can_manage !== false;
}

/**
 * 非负责人看到的表尾：要加人或移出找谁。纯函数。
 * 第 76 批（真实两端联调）：已离开团队的负责人不再列为“去找谁”——管理员“放弃交接”移出唯一负责人后，
 * 原来仍写“请找负责人某某”（他已离开）；负责人都已离开时如实说：成员不能再调整，已在里面的同事照常办理。
 */
export function ownerHint(rows: readonly (Pick<MatterMemberRow, "matter_role" | "name" | "user_id" | "is_me"> & Partial<Pick<MatterMemberRow, "departed">>)[]): string {
  const owners = rows.filter((r) => r.matter_role === "owner" && !r.is_me);
  const active = owners.filter((r) => !r.departed).map(memberName);
  if (active.length > 0) return `要加人或移出，请找负责人${active.slice(0, 2).join("、")}。`;
  if (owners.length > 0) return `负责人${owners.slice(0, 2).map(memberName).join("、")}已离开团队、没有交接：这个事项不能再加人或移出；已在里面的同事照常办理。要让新同事参与，请新建事项。`;
  return "要加人或移出，请找这个事项的负责人。";
}

/** 移出前原位确认的一句（D-308）。纯函数。 */
export function removeQuestion(name: string): string {
  return `移出${name}？移出后，他的电脑拿不到这个事项此后的新内容；他电脑上已有的内容不会被收回。`;
}
export function removeResult(name: string): string {
  return `已移出${name}：他的电脑拿不到这个事项此后的新内容。`;
}

/**
 * 第 74 批（U-2，K-3）：负责人行能不能“从事项移出…”——这台电脑能调整成员、不是自己、他是负责人、已离开团队且中软已确认（departed_confirmed）。
 * 在用的负责人照旧不能移出（D-308）；只有名单说离开、中软还没确认时不给（内核也拒：名单只能收紧）。纯函数。
 */
export function departedOwnerRemovable(m: Pick<MatterMemberRow, "is_me" | "matter_role" | "departed" | "departed_confirmed">, manage: boolean): boolean {
  return manage && !m.is_me && m.matter_role === "owner" && m.departed && m.departed_confirmed === true;
}
/** 第 74 批（U-2）：把已离开团队的负责人从事项移出——确认框一句（写明会换新密钥、他电脑上已有的副本收不回）。纯函数。 */
export function removeDepartedOwnerQuestion(name: string): string {
  return `从事项移出${name}？他已离开团队；移出后会换新密钥，他电脑上已有的副本收不回。`;
}
export function removeDepartedOwnerResult(name: string): string {
  return `已把${name}移出这个事项，并换了新密钥：他的电脑拿不到此后的新内容。`;
}

/**
 * 第 74 批（U-3，D-315）：负责同步的同事已离开团队、我是负责人——“由你接手同步管理…”一步确认。不能接手（不是负责人、结案、内核没给）为 null。
 * 律师层不讲中继、控制成员、纪元：只说“同事之间同步由谁负责”“接手后在你的电脑上做”。纯函数。
 */
export function takeoverOffer(
  v: { is_owner: boolean; takeover?: { available: boolean; controller_user_id: string; controller_name: string | null; confirmed: boolean } | null; members: readonly Pick<MatterMemberRow, "user_id" | "name">[] },
  closed: boolean,
): { text: string; action: string; question: string; confirm: string } | null {
  const t = v.takeover;
  if (!v.is_owner || closed || !t?.available) return null;
  const row = v.members.find((m) => m.user_id === t.controller_user_id);
  const named = (t.controller_name ?? "").trim();
  const known = named && !/^usr_/.test(named) ? named : row ? memberName(row) : null;
  const who = known ?? "负责同步的同事";
  return {
    text: `${known ? `这个事项的同事之间同步由${known}负责，他` : "这个事项负责同步的同事"}已离开团队：改由你负责同步后，就能在你的电脑上加人、改角色或移出。`,
    action: "改由你负责同步…",
    question: `改由你负责同步这个事项？之后这个事项的加人、移出、换新密钥都在你的电脑上做；${who}已离开团队，接手后可以把他从事项移出。`,
    confirm: "确定接手",
  };
}
/**
 * 第 74 批（D-313）：设置 → 团队 → 协作与离开 →“离所同事”的说法——内核起也列出团队体系里已离开团队的人（电脑并没有停用），
 * 不能再一律说“电脑都已停用”。reason：removed 被移出团队 / left 退出团队 / disabled 账号已停用 / devices_stopped 电脑都已停用（旧律所体系）。纯函数。
 */
export type DepartedItemReason = "removed" | "left" | "disabled" | "devices_stopped";
export function departedItemTag(reason: DepartedItemReason | null | undefined, removedFromFirm: boolean): string {
  if (reason === "removed") return "（已被移出团队）";
  if (reason === "left") return "（已退出团队）";
  if (reason === "disabled") return "（账号已停用）";
  return removedFromFirm ? "（已移出律所）" : "（电脑都已停用）";
}
export function departedLead(items: readonly { reason?: DepartedItemReason | null }[]): string {
  const team = items.some((x) => x.reason && x.reason !== "devices_stopped");
  const stopped = items.some((x) => !x.reason || x.reason === "devices_stopped");
  if (team && !stopped) return "下面这些同事已离开团队，但还在你负责的事项里：把他们从事项移出，此后的新内容就不会再给他们；他们电脑上已有的副本收不回。";
  if (team) return "下面这些同事已离开团队或电脑都已停用，但还在你负责的事项里：确认后移出，此后的新内容就不会再给他们；他们电脑上已有的副本收不回。";
  return "下面这些同事的电脑都已停用，但还在你负责的事项里。确认他已离所后移出：移出后，他手里的旧电脑拿不到此后的新内容。";
}
/** 离所同事一行的确认：团队体系里已离开的人用 U-2 同一句（会换新密钥）；电脑都已停用的照旧问“确认已离所”。纯函数。 */
export function departedItemQuestion(name: string, reason: DepartedItemReason | null | undefined): { question: string; confirm: string } {
  if (reason && reason !== "devices_stopped") return { question: removeDepartedOwnerQuestion(name), confirm: "从事项移出" };
  return { question: `确认 ${name} 已离所？移出后他的旧电脑拿不到此后的新内容；如果他只是在换电脑，等新电脑到位后再把他加回来。`, confirm: "已离所，移出" };
}

export function takeoverResult(name: string | null): string {
  return name ? `已改由你负责同步这个事项：现在可以把${name}从事项移出。` : "已改由你负责同步这个事项：现在可以在这台电脑上加人、改角色或移出。";
}

/**
 * 加人之后的一句（A5 §7.2）：谁的电脑下次同步时收到、谁的电脑还要申请；所内没开通同步时如实说要等开通；没加上的单列原因。纯函数。
 */
export function addResultText(added: readonly { name: string; can_receive: boolean; /** 第三轮实拍：没有 AI 使用名额的同事单说（不是“电脑经确认后收到”）。 */ seat?: boolean | null }[], failed: readonly { name: string; why: string }[], sync: MatterSync | null | undefined): string {
  const parts: string[] = [];
  if (added.length > 0) {
    const names = added.map((a) => a.name).join("、");
    const noSeat = added.filter((a) => a.seat === false).map((a) => a.name);
    const rest = added.filter((a) => a.seat !== false);
    const later = rest.filter((a) => !a.can_receive).map((a) => a.name);
    const now = rest.filter((a) => a.can_receive).map((a) => a.name);
    void later;
    void noSeat;
    // 11c T2 / T5：电脑还不能接收、没有 AI 使用名额的人，各自那一行已经写了（行内说明）——结果句不再同义重复，只说能马上收到的人；
    // 所内没开通同步时列表上方那句已经说了“要等开通后才收得到”，这里也不再说
    const tail = sync === "not_allowed" || sync === "not_configured" || sync === "expired" || now.length === 0 ? "" : `${now.join("、")}的电脑下次同步时收到。`;
    parts.push(`已加入${names}。${tail}`);
  }
  if (failed.length > 0) parts.push(`没有加上：${failed.map((f) => `${f.name}（${f.why}）`).join("；")}。`);
  return parts.join("");
}

/**
 * 个人事项改为团队共享（D-307）：二次确认要写清的几件事（不可改回在最后）。纯函数。
 * 第 74 批（D-324）：先写共享的边界（与新建表单同一套 shareBoundaryLines）；D-323：AI 处理没有变，客户授权不用重新记录
 * （原来写“要按新范围重新记录、记录前 AI 暂停”——同事之间同步不是 AI 次处理，那句不实）。
 */
export function shareMatterLines(): string[] {
  return [
    ...shareBoundaryLines(),
    // 策略类变更作废待确认的出站批准（内核 matters.update APPROVAL_FIELDS 含 collab_scope），这半句如实保留
    "AI 怎么处理没有变，客户授权不用重新记录；正在等你确认的任务要重新确认一次。",
    "之后不能改回“只有我”：要结束共享，把同事逐个移出，或结案。",
  ];
}

/**
 * “⋯ → 和同事一起办…”出不出现（D-307）：团队空间、个人事项、我是负责人、进行中。能不能做另由 scopeAvailability 判（弹窗里说原因）。纯函数。
 */
export function canOfferShare(kind: WorkspaceKind | null, m: { collab_scope?: string | null; my_role?: string | null; lifecycle?: string | null; is_sample?: boolean | null }, roster?: Pick<TeamRoster, "reason"> | null): boolean {
  // 云端还没有同事名单能力时不出现（与“谁能看到”同一口径）
  if (roster?.reason === "not_supported") return false;
  return kind === "team" && m.collab_scope !== "team" && m.my_role === "owner" && (m.lifecycle ?? "active") === "active" && !m.is_sample;
}

/** 事项数据级别 → “怎么处理”三段的值（L3b = 客户要求不上云）。纯函数。 */
export function levelOfMatter(m: { data_level?: string | null; confidentiality?: string | null }): string {
  return m.data_level === "L3b" || m.confidentiality === "strict" ? "strict" : m.data_level === "L3a" || m.confidentiality === "high" ? "high" : "normal";
}

/**
 * 团队共享事项的错误（内核终版，03 第 W2 行 ⑥）：按 `code` + `detail.reason` 分支；四个契约码不在 domain FaultCode 里，是字符串。
 * - team_scope_unavailable：personal_workspace / workspace_unknown / device_not_confirmed / client_no_cloud
 * - member_not_in_team：not_in_roster / disabled / removed / left（另带 user_id）
 * - roster_unavailable：offline（503）/ not_supported（409）
 * - scope_irreversible：team_to_personal
 * - team_scope_conflict：已是团队共享的事项不能再设为客户要求不上云
 * - validation：relay_not_configured / not_enabled（开通 / 续期）、patch_missing（调用方错误，界面不会发）
 */
export type TeamFaultCode = "team_scope_unavailable" | "member_not_in_team" | "roster_unavailable" | "scope_irreversible" | "team_scope_conflict";
export function teamFaultOf(e: unknown): { code: string | null; reason: string | null; userId: string | null; manager: string | null; message: string } {
  const x = e as { code?: unknown; detail?: { reason?: unknown; user_id?: unknown; controller_name?: unknown; manager_name?: unknown; controller_user_id?: unknown }; message?: unknown } | null;
  const d = x?.detail;
  const manager = typeof d?.controller_name === "string" ? d.controller_name : typeof d?.manager_name === "string" ? d.manager_name : null;
  return {
    code: typeof x?.code === "string" ? x.code : null,
    reason: typeof d?.reason === "string" ? d.reason : null,
    userId: typeof d?.user_id === "string" ? d.user_id : null,
    // 内核不认识姓名时给的是编号：律师层不露编号
    manager: manager && manager.trim() && !/^usr_/.test(manager) ? manager.trim() : null,
    message: typeof x?.message === "string" ? x.message.trim() : "",
  };
}

/**
 * 内核终版补的事项成员页拒绝原因（cdd366a0，detail.reason；原句已是律师层的话，另带 controller_name）：
 * 同事名单由别人管理 / 规则要更新 / 正在确认由谁管理 / 状态异常 / 管理人已不是负责人 / 管理人电脑都已停用 / 不能给管理人降角色 /
 * 负责人暂时确认不了 / 成员事件不成立 / 这台电脑还没拿到最新内容。
 */
const KERNEL_LAWYER_REASONS = new Set([
  "viewer_read_only",
  "removed_from_matter",
  "relay_policy_stale",
  "relay_controller_pending",
  "relay_state_broken",
  "relay_controller_not_owner",
  "relay_controller_departed",
  "relay_controller_role_change",
  "owner_unverifiable",
  "member_event_invalid",
  "own_wrap_missing",
  "consent_refused",
  "strict",
  // 第 74 批（K-3 / D-315）：移出已离开的负责人、接手同步管理的拒绝原因（内核原句是律师层的话）
  "departed_unsigned",
  // 第 74 批（D-330 第 5 条）：中软确认他离开的记录超过 10 分钟没更新；第 1 条：控制成员只是电脑都停用了（不能接手）
  "departed_stale",
  "relay_controller_devices_stopped",
  "no_other_owner",
  "controller_active",
  "claimer_not_reader",
  "relay_claim_unsupported",
  "feed_stale",
  "sync_alert",
  // 第 75 批（V49，S-3 方案 A）：持根电脑开通同事之间同步前须先导出整机恢复包（内核原句就是律师层的话）
  "firm_root_backup_required",
]);
/** 第 74 批：原句里带“换新密钥”（律师层允许的说法）的原因——兜底替换会把含“密钥”的原句换成通用失败句，这里直接给律师层原句。 */
const DEPARTED_REASON_TEXT: Readonly<Record<string, string>> = {
  departed_unconfirmed: "他已离开团队：确认后才能把他从事项移出——移出后会换新密钥，他电脑上已有的副本收不回。",
};

const SCOPE_UNAVAILABLE_TEXT: Readonly<Record<string, string>> = {
  personal_workspace: "个人空间里的事项只在你自己的电脑上：要设为团队共享，请先切换到团队空间。",
  workspace_unknown: "还没确认当前是团队空间（刚加入团队时要等一会儿）：请联网后稍等再试。",
  device_not_confirmed: "这台电脑还没经管理员确认，不能设为团队共享：请在“设置 → 团队”里申请，确认后就可以。",
  client_no_cloud: "客户要求不上云的事项不能设为团队共享：团队共享事项要在同事电脑之间加密同步，与客户的要求不符。",
};
/** 某位同事加不进来的原因（短语，放在“没有加上：某某（原因）”里）。 */
const MEMBER_REASON_TEXT: Readonly<Record<string, string>> = { not_in_roster: "不在团队同事名单里", disabled: "已停用", removed: "已被移出团队", left: "已离开团队" };
const ROSTER_REASON_TEXT: Readonly<Record<string, string>> = { offline: "暂时连不上 Kimi Work，也没有上次的同事名单" };
export const TEAM_SCOPE_CONFLICT_TEXT = "这是团队共享事项，要在同事电脑之间加密同步，不能记为客户要求不上云；客户确实不同意上云的，请另建一个“只有我”的事项。";

/** 内核原句兜底：换掉研发用语；内部错误、讲加密细节的原句不搬给律师。纯函数。 */
function lawyerize(code: string | null, m: string): string {
  if (!m || code === "internal" || /密钥|纪元|包裹/.test(m)) return "没有完成：请稍后重试；仍不行请联系 Kimi Work 客服";
  return m
    .replace(/(?:在)?中软共享中继上的控制成员|中继上的控制成员|控制成员/g, "负责同步的那位负责人")
    .replace(/经中软共享中继同步|经中继同步/g, "在同事之间同步")
    .replace(/中软共享中继|共享中继|中继/g, "同步服务")
    .replace(/律所策略/g, "律所规则")
    // 第二轮复评跨页 1：叫法统一为“团队共享”（内核原句里还有“和同事一起办”）
    .replace(/已和同事一起办/g, "已是团队共享")
    .replace(/改为和同事一起办/g, "改为团队共享")
    .replace(/“和同事一起办”的事项|和同事一起办的事项/g, "团队共享事项")
    .replace(/就能和同事一起办/g, "就能设为团队共享")
    .replace(/和同事一起办/g, "设为团队共享");
}

/** 整句说明（改范围、建事项、开通 / 续期、记为不上云等）。纯函数。 */
export function teamFaultText(e: unknown): string {
  const f = teamFaultOf(e);
  if (f.code === "team_scope_unavailable" && f.reason && SCOPE_UNAVAILABLE_TEXT[f.reason]) return SCOPE_UNAVAILABLE_TEXT[f.reason]!;
  if (f.code === "scope_irreversible") return "这个事项已是团队共享，不能改回“只有我”：要结束共享，请移出同事或结案。";
  if (f.code === "team_scope_conflict") return TEAM_SCOPE_CONFLICT_TEXT;
  if (f.code === "member_not_in_team") return `这位同事${MEMBER_REASON_TEXT[f.reason ?? ""] ?? "不在团队名单里（可能已离开团队）"}：不能加进事项。`;
  // 云端还没有同事名单能力：与团队页同一说法（协调方口径）
  if (f.code === "roster_unavailable") return f.reason === "not_supported" ? `${TEAM_SHARE_UNAVAILABLE_TEXT}。` : `${ROSTER_REASON_TEXT[f.reason ?? ""] ?? "暂时取不到同事名单"}：联网后再试。`;
  if (f.reason === "relay_not_configured") return "中软还没为本所开通同事之间同步的服务：请联系 Kimi Work 客服。";
  if (f.reason === "not_enabled") return "同事之间同步还没开通：请先开通。";
  // 同事名单由别人管理（经中软同步的事项，只有最先同步它的负责人能调整成员）：写“由某某管理”，与成员页表尾同一说法
  if (f.reason === "relay_controller_other" && f.manager) return `这个事项的同事名单由${f.manager}管理：要加人、改角色或移出，请找他。`;
  // 第 74 批（U-3）：负责同步的同事已离开团队——指向“由你接手同步管理”，不叫人去找已离开的人、不叫联系客服
  if (f.reason === "relay_controller_departed") return `${f.manager ? `这个事项的同事之间同步由${f.manager}负责，他` : "这个事项负责同步的同事"}已离开团队：请先在事项成员里点“改由你负责同步…”。`;
  if (f.reason && DEPARTED_REASON_TEXT[f.reason]) return DEPARTED_REASON_TEXT[f.reason]!;
  // 其余已知原因：内核原句就是律师层的话（仍过一遍兜底替换）
  if (f.reason && (KERNEL_LAWYER_REASONS.has(f.reason) || f.reason === "relay_controller_other") && f.message) return lawyerize(null, f.message);
  return lawyerize(f.code, f.message);
}

/** 某位同事没加上 / 改角色 / 移出没成功的原因：名单类给短语，其余给整句。纯函数。 */
export function memberErrorText(e: unknown): string {
  const f = teamFaultOf(e);
  if (f.code === "member_not_in_team") return MEMBER_REASON_TEXT[f.reason ?? ""] ?? "不在团队名单里（可能已离开团队）";
  if (f.code === "roster_unavailable") return f.reason === "not_supported" ? TEAM_SHARE_UNAVAILABLE_TEXT : "暂时取不到同事名单，联网后再试";
  return teamFaultText(e);
}

/** 建事项（带同事）没成功的一句：整体失败、不留“建了一半”（契约 02 §2.2），说清要怎么做；nameOf 用来写出是哪位同事。纯函数。 */
export function createErrorText(e: unknown, nameOf: (userId: string) => string | null = () => null): string {
  const f = teamFaultOf(e);
  if (f.code === "member_not_in_team") {
    const who = (f.userId && nameOf(f.userId)) || "选的同事里有人";
    return `${who}${MEMBER_REASON_TEXT[f.reason ?? ""] ?? "已不在团队名单里"}，事项没有建：请重新选同事后再建。`;
  }
  if (f.code === "roster_unavailable") return `${ROSTER_REASON_TEXT[f.reason ?? ""] ?? "暂时取不到同事名单"}，事项没有建：可以先选“只有我”建好，之后在事项里加同事。`;
  return teamFaultText(e);
}

/**
 * 工作空间类型（D-307 与内核终版注意事项 ①）：已知就用；不知道（null：刚接受邀请切到的团队档案，内核约 2 分钟内补记）时看同事名单——
 * 取得到或有离线缓存按团队处理（入口照常给，最终由内核判断并如实显示原因）；名单说是个人空间按个人；名单不支持（开发形态、试用版）仍不出现。纯函数。
 */
export function effectiveKind(kind: WorkspaceKind | null, roster: Pick<TeamRoster, "available" | "reason"> | null | undefined): WorkspaceKind | null {
  if (kind) return kind;
  if (!roster) return null;
  if (roster.available || roster.reason === "offline") return "team";
  return roster.reason === "personal_workspace" ? "personal" : null;
}

/**
 * “记为客户要求不上云”（开始前确认里的出口）在团队共享事项上置灰（内核 team_scope_conflict 同一口径）；不是团队共享事项为 null。纯函数。
 * 设计评分第一轮 T3：原因短到与置灰项同一行（short），完整说法放悬停（long）；不再重复左侧已有的“先只用本机功能”。
 */
export function localOnlyBlocked(m: { collab_scope?: string | null }): { short: string; long: string } | null {
  return m.collab_scope === "team" ? { short: "团队共享事项不能选", long: TEAM_SCOPE_CONFLICT_TEXT } : null;
}

/** 旧内核没有 data_flows 时团队共享事项的兜底（与内核 dataFlowsFor 同一说法）：固定列出同事电脑与中软加密副本。 */
const TEAM_FLOWS_FALLBACK: readonly { key: string; label: string; text: string; when?: string }[] = [
  { key: "colleagues", label: "同事电脑", text: "经加密同步到事项成员的电脑；他们电脑上也有材料与成果" },
  // 第 74 批（D-323）：中软在这里是“同事之间同步的服务方”，不是 AI 次处理者
  { key: "zr_relay", label: "中软", text: "同事之间同步的服务方：保存加密副本，打不开内容；负责人删除事项后 7 天内清除，备份里的旧副本再过 14 天内清除" },
];

/** 同事电脑那一条的人数：内核给 count 用 count；否则从“本所同事 n 人”读；“之后加进来的同事”= 0；都没有为 null。纯函数。 */
export function colleaguesCount(f: { text: string; count?: number | null }): number | null {
  if (typeof f.count === "number") return f.count;
  const m = /本所同事 (\d+) 人/.exec(f.text);
  if (m) return Number(m[1]);
  return /之后加进来的同事/.test(f.text) ? 0 : null;
}

/** 同事之间同步还没开通时“同事电脑”一条（第二轮复评 T12：写成开通后会同步到哪里，不说已经同步）。纯函数。 */
export function colleaguesPendingText(n: number | null): string {
  const where = n === 0 ? "之后加进来的同事电脑" : n ? `本事项 ${n} 位同事的电脑` : "本事项同事的电脑";
  return `同事之间同步开通后，会加密同步到${where}；他们电脑上也会有材料与成果`;
}

/**
 * 客户授权卡里“数据去向”怎么写（验收 P2-3；第二轮复评 T12）：按事项范围的 data_flows——只有我的那一条（案卷只存这台电脑）接在“系统另外做到”后面；
 * 团队共享的（同事电脑、中软加密副本）各占一行。开始前确认与事项页“记录授权”同一来源（ai_authorization.get {matter_id}）。
 * team = 事项是团队共享：内核没给 data_flows（旧内核）时也固定列出“同事电脑”，不再写“案卷只存这台电脑”；
 * relay = false（所内还没开通同事之间同步）时“同事电脑”写成“开通后会同步到 n 位同事的电脑”。纯函数。
 */
export function authzFlowRows(
  flows: readonly { key: string; label: string; text: string; count?: number | null; when?: string }[] | null | undefined,
  o: { team?: boolean; relay?: boolean | null } = {},
): { local: string | null; rows: { key: string; label: string; text: string; when: "on_ai_use" | "on_team_share" }[]; always: string[] } {
  const list = flows && flows.length > 0 ? flows : o.team ? TEAM_FLOWS_FALLBACK : null;
  if (!list) return { local: "案卷只存这台电脑", rows: [], always: [] };
  // 内核 c2b1521f 起每条带 when（D-312）：always 的（只有我的“案卷只存这台电脑”）放卡片底部一行；旧内核没有 when 时照旧接在“系统另外做到”后面
  const tagged = list.some((f) => typeof f.when === "string" && f.when.length > 0);
  const local = tagged ? null : (list.find((f) => f.key === "local")?.text ?? null);
  const always = tagged ? list.filter((f) => flowWhen(f) === "always").map((f) => f.text) : [];
  const rows = list
    .filter((f) => flowWhen(f) !== "always")
    .map((f) => ({
      key: f.key,
      label: f.label,
      text: f.key === "colleagues" && o.relay === false ? colleaguesPendingText(colleaguesCount(f)) : f.text,
      when: flowWhen(f) as "on_ai_use" | "on_team_share",
    }));
  return { local, rows, always };
}

/**
 * 产品评分 G5-3：数据去向这一条什么时候发生。内核给 when 用 when；旧内核按条目类型兜底——
 * 同事电脑、中软加密副本是选团队共享时（律所已开通同事之间同步）就发生的，不是“使用 AI 时”的次处理者。纯函数。
 */
export function flowWhen(f: { key: string; when?: string }): "on_ai_use" | "on_team_share" | "always" {
  if (f.when === "on_ai_use" || f.when === "on_team_share" || f.when === "always") return f.when;
  if (f.key === "local") return "always";
  return f.key === "colleagues" || f.key === "zr_relay" ? "on_team_share" : "on_ai_use";
}

/**
 * “授权要覆盖（AI 使用时）”里次处理者的角色：团队共享清单里中软的角色带着“同事之间同步时保存加密副本…”——那是选团队共享时已发生的事，
 * 下面另有一段写，这里只留 AI 使用时的那半句（产品评分 G5-3：不让同步冒充 AI 次处理者）。纯函数。
 */
export function aiRoleOf(role: string, teamSection: boolean): string {
  if (!teamSection) return role;
  // 第 74 批：中软那一段的新说法“负责人删除事项后 7 天内清除”（D-330；旧说法“删除事项时一并删除”）同属同步副本，一并去掉
  const kept = role.split("；").filter((seg) => !/同事之间同步|加密副本|删除事项时一并删除|删除事项后 7 天内/.test(seg));
  return kept.length > 0 ? kept.join("；") : role;
}

/**
 * 产品评分 G5-1（失败即收紧）：团队共享事项的授权卡要等按事项范围的数据去向读回来才能记录——
 * 没读到（还在读 / 读失败 / 旧内核没给）时卡片照样固定列出“同事电脑”“中软加密副本”，但“记录授权并开始”不可点，读失败给“重试”。纯函数。
 */
export function authzScopeReady(o: { team: boolean; flows: readonly { key: string }[] | null | undefined; state: "loading" | "ok" | "failed" }): { ready: boolean; note: string | null; retry: boolean } {
  if (!o.team) return { ready: true, note: null, retry: false };
  if (o.flows && o.flows.some((f) => f.key === "colleagues")) return { ready: true, note: null, retry: false };
  if (o.state === "loading") return { ready: false, note: "正在读取这个事项的数据去向…", retry: false };
  return { ready: false, note: "没读到这个事项的数据去向，暂时不能记录授权。", retry: true };
}

/**
 * 授权要重新确认的原因（验收 P2-3）：只有我的事项记过授权后改为和同事一起办——原授权没覆盖同事之间同步，要按新的范围重新记录；
 * 其余是次处理者清单更新。纯函数。
 */
export function reconfirmReason(m: { collab_scope?: string | null; basis_notice_version?: string | null; authorization_history?: readonly { scope?: string }[] | null }, currentVersion?: string | null): "scope" | "list" {
  if (m.collab_scope !== "team") return "list";
  // 第 74 批（D-323）：团队共享事项与只有我用同一份 AI 次处理者清单，转团队共享不再触发重新确认——
  // 只有旧内核（当前清单仍是团队那一份，版本以 -team 结尾）才会因为改范围要重新确认
  const team = (v: string | null | undefined) => !!v && /-team$/.test(v);
  if (!team(currentVersion)) return "list";
  const last = m.authorization_history?.[0];
  if (last?.scope) return last.scope === "personal" ? "scope" : "list";
  // 没有带范围的历史（事项列表里取的事项）：按清单版本判断——现在是团队共享的清单、原来记的不是
  return !!m.basis_notice_version && !team(m.basis_notice_version) ? "scope" : "list";
}

/** 团队共享事项的材料区说明（设计评分第一轮跨页：收到 / 放进材料的地方写明也会同步给加进来的同事）。纯函数。 */
export function sharedMaterialNote(shared: boolean): string | null {
  return shared ? "也会加密同步到加进来的同事电脑上" : null;
}

/** 日期（不带时刻）：“12 月 27 日”，跨年写年份（北京时间）。纯函数。 */
export function dayOnly(iso: string | null | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t + 8 * 3600_000);
  const y = new Date(now + 8 * 3600_000).getUTCFullYear();
  return `${d.getUTCFullYear() !== y ? `${d.getUTCFullYear()} 年 ` : ""}${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日`;
}

export type ShareRelayAction = { kind: "enable" | "renew" | "review" | "close"; label: string; primary: boolean };
/**
 * 设置 → 团队 → 团队策略首行“同事之间同步”（D-309）。纯函数。
 * 设计评分第一轮 T8：状态行只说一次——“● 未开通 [开通…]”/“● 已开通 · 12 月 27 日前有效 [续期…] [关闭…]”（到期前 7 天“续期…”提为主按钮）；
 * 不复述上方说明；结果另用一次性轻提示。can_manage 为 false（合伙人等）时只读。
 */
export function shareRelayRow(
  s: ShareRelayStatus | null,
  now = Date.now(),
  /** 同事名单（team.roster）：回 not_supported（云端还没有这项能力，如线上 1.6 / 1.7）时整行只说“需要中软把云端升级后才能使用”、不给按钮（协调方口径）。 */
  roster?: Pick<TeamRoster, "reason"> | null,
): { state: "upgrade" | "configure" | "off" | "closed" | "on" | "expiring" | "pending" | "expired" | "unknown"; text: string; actions: ShareRelayAction[]; warn: boolean } {
  if (roster?.reason === "not_supported") return { state: "upgrade", text: CLOUD_UPGRADE_TEXT, actions: [], warn: false };
  if (!s) return { state: "unknown", text: "暂时读不到状态", actions: [], warn: false };
  if (!s.relay_configured) return { state: "configure", text: "未开通 · 需要中软为本所开通服务，请联系 Kimi Work 客服", actions: [], warn: false };
  const row = shareRelayRowCore(s, now);
  // 第 74 批（10a F-2）：管理员、但这台电脑还没经团队确认——状态照常说，不给按钮，补一句去哪里确认
  if (s.manage_blocked === "device_not_confirmed") return { ...row, text: `${row.text} · ${DEVICE_NOT_CONFIRMED_MANAGE_TEXT}`, actions: [] };
  return row;
}

/** 第 74 批（10a F-2）：没经团队确认的管理员电脑不能开通 / 续期（控制面不收它签的规则）。 */
export const DEVICE_NOT_CONFIRMED_MANAGE_TEXT = "这台电脑经团队确认后才能在这里开通或续期";

function shareRelayRowCore(s: ShareRelayStatus, now: number): { state: "upgrade" | "configure" | "off" | "closed" | "on" | "expiring" | "pending" | "expired" | "unknown"; text: string; actions: ShareRelayAction[]; warn: boolean } {
  const manage = s.can_manage;
  const more = Math.max(0, (s.threshold || 1) - (s.signatures || 0));
  // 第 74 批（10a F-3，P1）：生效中发起的续期——内核 state 仍是 allowed（同步照常），等签名在 pending 里；原来只看 state，
  // 发起人被告知“已续期”、第二位管理员看不到“还需你确认”。与开通同一套说法
  if (s.state === "allowed" && s.pending) {
    const what = s.pending.kind === "renew" ? "续期" : "开通";
    const left = s.days_left;
    const until = s.expires_at ? `${dayOnly(s.expires_at, now)}前有效` : "";
    const soon = typeof left === "number" && left <= 7;
    if (manage && !s.pending.signed_by_me) return { state: "pending", text: `另一位管理员已发起${what} · 还需你确认`, actions: [{ kind: s.pending.kind, label: `确认${what}…`, primary: true }], warn: soon };
    return {
      state: "pending",
      text: `已开通${until ? ` · ${until}` : ""} · 已发起${what}，还需 ${more || 1} 位管理员在自己的电脑上确认`,
      actions: manage ? [{ kind: "close", label: "关闭…", primary: false }] : [],
      warn: soon,
    };
  }
  if (s.state === "pending_second_signature") {
    const what = s.pending?.kind === "renew" ? "续期" : "开通";
    // 发起的是别人、我还没确认：在这台电脑上点一下即确认同一份（内核找一致的待签草稿）；是我发起的：只等
    if (manage && s.pending && !s.pending.signed_by_me) return { state: "pending", text: `另一位管理员已发起${what} · 还需你确认`, actions: [{ kind: s.pending.kind, label: `确认${what}…`, primary: true }], warn: false };
    // 旧内核不给 pending：退回到下面“待确认的规则草稿”里确认
    return { state: "pending", text: `已发起${what} · 还需 ${more || 1} 位管理员在自己的电脑上确认`, actions: manage && !s.pending ? [{ kind: "review", label: "去确认 ↓", primary: false }] : [], warn: false };
  }
  if (s.state === "expired") return { state: "expired", text: "已过期 · 同事之间同步已暂停", actions: manage ? [{ kind: "renew", label: "续期…", primary: true }] : [], warn: true };
  if (s.state === "allowed") {
    const left = s.days_left;
    const until = s.expires_at ? `${dayOnly(s.expires_at, now)}前有效` : "";
    const close: ShareRelayAction = { kind: "close", label: "关闭…", primary: false };
    if (typeof left === "number" && left <= 7)
      return { state: "expiring", text: `已开通 · ${until}${until ? " · " : ""}还有 ${Math.max(0, left)} 天`, actions: manage ? [{ kind: "renew", label: "续期…", primary: true }, close] : [], warn: true };
    return { state: "on", text: `已开通${until ? ` · ${until}` : ""}`, actions: manage ? [{ kind: "renew", label: "续期…", primary: false }, close] : [], warn: false };
  }
  // D-311：开通过又关闭了（内核 closed / closed_at 只用于显示）——“已关闭 · 某月某日关闭 [重新开通…]”，与首次开通同一流程
  if (s.closed)
    return {
      state: "closed",
      text: `已关闭${s.closed_at ? ` · ${dayOnly(s.closed_at, now)}关闭` : ""}`,
      actions: manage ? [{ kind: "enable", label: (s.threshold || 1) > 1 ? "发起重新开通…" : "重新开通…", primary: false }] : [],
      warn: false,
    };
  // 第二轮复评 T8：这台电脑在按最严规则运行（没收到 / 确认人数不够 / 软件太旧）时，状态行写明原因与去向，不给“开通…”（开了也要先解决这件事）
  const why = s.fallback_reason ? FALLBACK_REASON_TEXT[s.fallback_reason] ?? "这台电脑暂按最严规则运行，联网后自动更新" : null;
  if (why) return { state: "off", text: `未开通 · ${why}`, actions: [], warn: false };
  return { state: "off", text: "未开通", actions: manage ? [{ kind: "enable", label: (s.threshold || 1) > 1 ? "发起开通…" : "开通…", primary: false }] : [], warn: false };
}

/** 本所规则没在这台电脑上生效的原因（内核 effectivePolicy().fallback_reason）→ 状态行后半句。 */
const FALLBACK_REASON_TEXT: Readonly<Record<string, string>> = {
  none_received: "这台电脑还没收到本所规则，联网后自动更新",
  expired: "本所规则已过期，续期后恢复",
  signers_insufficient: "本所规则的确认人数不够，暂按最严规则运行：请另一位管理员在自己的电脑上确认",
  unrecognized_newer: "本所规则比这台电脑上的软件新，暂按最严规则运行：请更新软件",
};

/** 开通弹窗里“服务方存的加密副本”那一条（第 74 批，D-320 / D-330：负责人删除团队共享事项后 7 天内清除；关闭同步不删）。 */
export const RELAY_COPY_RETENTION_TEXT = "服务方存的加密副本在负责人删除团队共享事项后 7 天内清除，备份里的旧副本再过 14 天内清除；关闭同步不删已存的副本。访问日志里只有随机事项编号，保留 190 天。";

/**
 * 开通弹窗的后果（A5 §5.2）。threshold > 1 时补一句还需另一位管理员；signsPending = 我是第二位、确认后即生效。纯函数。
 * 设计评分第一轮 T8：服务方名字只在第一条出现一次，后面说“服务方”。
 */
export function shareRelayEnableLines(threshold: number, signsPending = false, draft?: { expires_at?: string | null } | null): string[] {
  // 第 74 批（10a F-4）：确认别人发起的那一份时，有效期按那一份写（起草时定，不一定是 30 天）
  const until = signsPending && draft?.expires_at ? `有效期到 ${dayOnly(draft.expires_at)}` : "有效期 30 天";
  return [
    "团队共享事项的内容加密后经服务方中软在同事电脑之间转送，服务方打不开。",
    RELAY_COPY_RETENTION_TEXT,
    "没更新软件的电脑会暂时按最严规则运行，直到更新。",
    ...(threshold > 1 && !signsPending ? [`本所规则要 ${threshold} 位管理员分别确认：你确认后，还需另一位管理员在自己的电脑上确认才生效。`] : []),
    `只改这一项，本所规则的其他各项不变；${until}，到期前 7 天提醒续期。`,
    // 产品评分 G4：同事什么时候开始收到
    RELAY_ENABLED_ETA_TEXT,
  ];
}

/**
 * 开通 / 续期之后的一次性结果（有效期就在状态行里，这里不再写）。纯函数。
 * 第 74 批（10a F-3，P1）：生效中发起的续期没发布（还差一位管理员）时 state 仍是 allowed——按“是否已发布 / 还在等签名”说，不说“已续期”。
 */
export function shareRelayDoneText(s: ShareRelayStatus & { published?: boolean }, renew: boolean): string {
  if (s.published === false && s.pending) return `已确认，还需另一位管理员确认后${renew ? "续期" : "开通"}`;
  if (s.state === "pending_second_signature") return `已确认，还需另一位管理员确认后${renew ? "续期" : "开通"}`;
  // 产品评分 G4：开通后说清同事什么时候开始收到
  if (s.state === "allowed") return renew ? "已续期" : `已开通：${RELAY_ENABLED_ETA_TEXT}`;
  return "已提交，稍后生效";
}

/** 开通后同事电脑什么时候开始收到（产品评分 G4；控制面缺省 10 分钟同步一次，团队页打开时 team.refresh_share_state 立即刷新）。 */
export const RELAY_ENABLED_ETA_TEXT = "同事电脑一般几分钟内开始收到（最长约 10 分钟）；他们打开团队页即刷新。";

/** 关闭同事之间同步的确认框（内核没有单独的关闭方法：走起草本所规则，预置“不允许同事之间同步”）。纯函数。 */
export function shareRelayCloseLines(): string[] {
  // D-311：关闭后再开通与首次开通同一流程（管理员签名门限），服务端不拦、也不需要中软清理——不再要求联系中软
  return [
    "关闭后，同事之间的同步立即停止；中软上已保存的加密副本不会因此删除；需要时管理员可以重新开通。",
    "团队共享事项在各人电脑上的内容不受影响。",
    "关闭要改本所规则：下一步在下面“起草律所策略”里已预置“不允许同事之间同步”，核对后生成草稿、确认并发布。",
  ];
}

/**
 * 续期弹窗：本所规则原样再确认一次（新有效期）；已过期时是按最后一份规则原样恢复。带上的其它放宽项另行逐条写出（carriedLine，所见即所签）。纯函数。
 * 第 74 批（10a F-4）：确认别人发起的那一份（signsPending）时，有效期按那一份起草时定的写（draft.expires_at，不一定是 30 天）；
 * 会把现行规则的到期日提前时（draft.shortens_from）明说“会把到期日从 X 改为 Y”。
 */
export function shareRelayRenewLines(threshold: number, signsPending = false, expired = false, draft?: { expires_at?: string | null; shortens_from?: string | null } | null): string[] {
  const exact = signsPending && draft?.expires_at ? dayOnly(draft.expires_at) : null;
  const head = exact
    ? `${expired ? "按过期前最后一份本所规则原样恢复" : "按现在的本所规则原样再确认一次"}，有效期到 ${exact}（按另一位管理员发起时定的有效期）；规则内容${expired ? "与过期前一样" : "不变"}。`
    : expired
      ? "按过期前最后一份本所规则原样恢复，有效期从今天起算 30 天；规则内容与过期前一样。"
      : "按现在的本所规则原样再确认一次，有效期从今天起算 30 天；规则内容不变。";
  return [
    head,
    ...(exact && draft?.shortens_from ? [`注意：这会把到期日从 ${dayOnly(draft.shortens_from)} 改为 ${exact}，比现在更早到期。`] : []),
    expired ? "续期之前，团队共享事项暂停同步，各人电脑上的内容不受影响。" : "到期不续，团队共享事项会暂停同步，各人电脑上的内容不受影响。",
    ...(threshold > 1 && !signsPending ? [`本所规则要 ${threshold} 位管理员分别确认：你确认后，还需另一位管理员在自己的电脑上确认才生效。`] : []),
  ];
}

/** 律所规则的放宽项代码 → 人话（签名前给管理员看清楚同时确认了什么；设置 → 团队策略同一套说法）。纯函数。 */
const RELAX_MODE_TEXT: Readonly<Record<string, string>> = { chat: "只问答", manual: "每步问我", default: "标准", auto: "放手做" };
export function relaxationText(r: string): string {
  const [k, ...rest] = r.split(":");
  const v = rest.join(":");
  if (k === "max_mode") return `AI 最高档位放宽到“${RELAX_MODE_TEXT[v] ?? v}”`;
  if (k === "auto_preauthorization") return v === "search_generalized" ? "“放手做”可以事先同意：去掉当事人名称后的检索" : `“放手做”可以事先同意：${v}`;
  if (k === "fetch_allowlist") return `官方网站之外还可打开的网站：${v}`;
  if (k === "l3a_standard_model") return "敏感事项可以用通用 AI 服务（全部化名）";
  if (k === "support_upload") return "律师可以把问题报告直接发给客服（每次确认；保存 7 天）";
  if (k === "share_relay") return "同事之间可以经中软同步团队事项（加密，中软打不开）";
  if (k === "dictation") return "律师可以用电脑系统自带的听写（语音由操作系统处理，不经过中软）";
  if (k === "connector") return `登记律所系统接入：${v}`;
  return r;
}

/**
 * 开通 / 续期时一并确认的其它放宽项（内核 carry_relaxations；没有时 null）。纯函数。
 * mode：enable = 开通（“同时仍允许”）；renew = 生效中续期（“续期后仍允许”）；restore = 已过期续期（“一并恢复”——过期期间按最严运行，续期会把它们恢复）。
 */
export function carriedLine(codes: readonly string[] | null | undefined, mode: "enable" | "renew" | "restore" = "enable"): string | null {
  const list = (codes ?? []).filter((c) => !c.startsWith("share_relay")).map(relaxationText);
  if (list.length === 0) return null;
  const head = mode === "restore" ? "续期会一并恢复这些放宽项" : mode === "renew" ? "续期后仍允许" : "这次确认的规则里同时仍允许";
  return `${head}：${list.join("；")}。`;
}

/** 到期提醒（侧栏、团队页顶部）：7 天内。纯函数。 */
export function relayExpiringText(daysLeft: number | null | undefined): string | null {
  if (typeof daysLeft !== "number" || !Number.isFinite(daysLeft) || daysLeft > 7) return null;
  return daysLeft <= 0 ? "同事之间同步今天到期" : `同事之间同步 ${daysLeft} 天后到期`;
}

/**
 * 第 76 批（T-9）：团队页顶部（管理员）同事之间同步的提醒横幅。门限 2 的律所里一位管理员发起续期、等另一位确认时如实说：
 * - 已过期后发起（内核 state = pending_second_signature、pending.kind = renew）：原来横幅整条消失、同步其实仍暂停，律师以为已恢复——
 *   改为“已发起续期，等另一位管理员确认；确认前同步仍暂停”；
 * - 生效中、7 天内到期时发起（state 仍 allowed、等签名在 pending 里）：说已发起、等确认，到期前没确认就会暂停。
 * 别人发起、我还没确认：说“等你确认”，按钮“去确认 →”；自己发起的按钮只是“查看 →”。不能管理、服务没开通、没有要提醒的为 null。纯函数。
 */
export function relayBannerOf(s: ShareRelayStatus | null | undefined, now = Date.now()): { text: string; action: string } | null {
  if (!s || !s.can_manage || !s.relay_configured) return null;
  const p = s.pending?.kind === "renew" ? s.pending : null;
  const mine = !!p && (p.signed_by_me || (p.signatures ?? 0) < 1);
  const more = Math.max(1, (s.threshold || 2) - (s.signatures || p?.signatures || 0));
  const started = mine ? `已发起续期，${more > 1 ? `等另外 ${more} 位管理员确认` : "等另一位管理员确认"}` : "另一位管理员已发起续期，等你确认";
  const action = mine ? "查看 →" : "去确认 →";
  if (s.state === "pending_second_signature") return p ? { text: `同事之间同步已过期：${started}；确认前同步仍暂停，各人电脑上的内容不受影响。`, action } : null;
  if (s.state === "expired") return { text: "同事之间同步已过期，已暂停：续期后恢复，各人电脑上的内容不受影响。", action: "去续期 →" };
  if (s.state !== "allowed") return null;
  const soon = relayExpiringText(s.days_left);
  if (!soon) return null;
  const until = s.expires_at ? `（${dayOnly(s.expires_at, now)}前有效）` : "";
  if (p) return { text: `${soon}${until}：${started}；到期前没确认，团队共享事项会暂停同步。`, action };
  return { text: `${soon}${until}：到期后，团队共享事项暂停同步，各人电脑上的内容不受影响。`, action: "去续期 →" };
}

/**
 * 第 74 批（D-319，A7 U-1）：成员一侧的到期提醒（团队页“协作与离开”那一行、侧栏）：只提示、不给按钮——续期要管理员在自己的电脑上确认。
 * 内核 share_relay_expiring：生效中 7 天内 { days_left }；已过期（state = expired）不在这里说（那一行与事项成员页另写“已暂停 · 本所规则已过期”）。纯函数。
 */
export function memberExpiringText(r: { days_left?: unknown; state?: unknown } | null | undefined): string | null {
  if (!r || r.state === "expired" || typeof r.days_left !== "number" || !Number.isFinite(r.days_left) || r.days_left > 7) return null;
  return r.days_left <= 0 ? "本所同事之间同步今天到期：请提醒管理员续期" : `本所同事之间同步 ${r.days_left} 天后到期：请提醒管理员续期`;
}

/**
 * 第 74 批（D-319，A7 U-3）：管理员电脑启动 / 登录后弹一次的续期卡（firm_policy.share_relay_status）——到期 ≤ 3 天或已过期；
 * 律所版另一位管理员已发起开通 / 续期、等本人确认时也弹。卡上写的就是续期弹窗那几条（所见即所签）：点“确认…”才在本机确认（签名），不自动签。
 * 不能管理、服务没开通、没有提醒时为 null。纯函数。
 */
export const RENEW_PROMPT_DAYS = 3;
export function renewPromptOf(s: ShareRelayStatus | null | undefined): { kind: "renew" | "enable"; title: string; lead: string; second: boolean; expired: boolean } | null {
  if (!s || !s.can_manage || !s.relay_configured) return null;
  const p = s.pending;
  if (p && !p.signed_by_me && (p.signatures ?? 0) >= 1) {
    const what = p.kind === "renew" ? "续期" : "开通";
    return { kind: p.kind, title: `另一位管理员已发起${what}，等你确认`, lead: `本所规则要 ${s.threshold || 2} 位管理员分别确认：另一位管理员已确认，你确认后即生效。`, second: true, expired: s.state === "expired" };
  }
  if (s.state === "expired") return { kind: "renew", title: "同事之间同步已过期，已暂停", lead: "本所规则已过期：团队共享事项暂停同步，各人电脑上的内容不受影响；续期后恢复。", second: false, expired: true };
  if (s.state === "allowed" && typeof s.days_left === "number" && s.days_left <= RENEW_PROMPT_DAYS)
    return { kind: "renew", title: s.days_left <= 0 ? "同事之间同步今天到期" : `同事之间同步 ${s.days_left} 天后到期`, lead: "到期后团队共享事项暂停同步，各人电脑上的内容不受影响。", second: false, expired: false };
  return null;
}

/**
 * 第 74 批 FX9（产品评分 M3、验收 A·P3-5）：续期卡每天最多自动弹一次——按本机日期记住（YYYY-MM-DD，localStorage 按账号档案分键）。
 * 侧栏与团队页的提醒照旧。纯函数。
 */
export function renewPromptDue(lastDay: string | null | undefined, today: string): boolean {
  return !lastDay || lastDay !== today;
}

/** 续期卡里的说明：卡头已写“到期后暂停同步、各人电脑上的内容不受影响”时，不再列同一句（设计评分 P7-2）。纯函数。 */
export function renewPromptLines(lead: string, lines: readonly string[]): string[] {
  return /暂停同步/.test(lead) ? lines.filter((l) => !/暂停同步/.test(l)) : [...lines];
}

/**
 * 上手清单团队版底注（D-310，A5 §6.3）：按事项范围如实说——只有我的在你电脑上，一起办的也在加进来的同事电脑上。纯函数。
 */
export function guideScopeNote(): string {
  return "“只有我”的事项只在你的电脑上；“团队共享”的也在加进来的同事电脑上。团队管理员都看不到内容。";
}

/* ── 第 74 批（V48，D-314，A6 U-1）：把负责人交给同事 ── */

/** 交出后本人的角色（D-314：缺省一起办，可选只看）。 */
export type TransferRoleAfter = "editor" | "viewer";
export const TRANSFER_ROLE_OPTIONS: readonly { value: TransferRoleAfter; label: string; hint: string }[] = [
  { value: "editor", label: "一起办", hint: "交出后你仍能加材料、发起任务、改成果" },
  { value: "viewer", label: "只看", hint: "交出后你只能看材料和成果" },
];

/** 事项成员页右上“⋯”里有没有“把负责人交给…”：这台电脑现在能调整成员的负责人、团队共享、进行中。纯函数。 */
export function canTransferOwner(v: { is_owner: boolean; can_manage?: boolean; collab_scope?: string | null }, closed: boolean): boolean {
  return canManageMembers(v, closed) && v.collab_scope === "team";
}

/** 能接手的同事：事项里除我以外、还在团队里、电脑能接收团队共享事项的人（已是负责人的也可以选：只把我降级）。纯函数。 */
export function transferCandidates<T extends Pick<MatterMemberRow, "is_me" | "departed" | "can_receive" | "matter_role" | "name" | "user_id">>(rows: readonly T[]): T[] {
  return sortMembers(rows.filter((m) => !m.is_me && !m.departed && m.can_receive));
}

/** 没有能接手的同事时的一句（说清缺什么、怎么补）。纯函数。 */
export function transferEmptyText(rows: readonly Pick<MatterMemberRow, "is_me" | "departed" | "can_receive">[]): string {
  const others = rows.filter((m) => !m.is_me);
  if (others.length === 0) return "事项里还没有别的同事：先加同事，再把负责人交给他。";
  if (others.every((m) => m.departed)) return "事项里的同事都已离开团队：先加一位在团队里的同事，再把负责人交给他。";
  return "事项里的同事电脑还不能接收团队共享事项：等他的电脑经团队确认后，再把负责人交给他。";
}

/** 两步确认的说明（第二步）：交出后我是什么、谁来管、同步的管理一并交出、可能要等对方同步一次。纯函数。 */
export function transferLines(name: string, after: TransferRoleAfter, alreadyOwner = false): string[] {
  const role = after === "viewer" ? "只看" : "一起办";
  return [
    alreadyOwner ? `${name}已是负责人：交出后这个事项由他负责，你改为“${role}”。` : `${name}会成为这个事项的负责人；交出后你改为“${role}”。`,
    `以后加人、移出、改角色都由${name}来做；要再当负责人，需要${name}交还给你。`,
    "这个事项的同事之间同步如果由你管理，会一并交给他；他的电脑还没在这个事项里同步过自己的改动时，要等他同步一次才能交完，在那之前你仍是负责人。",
  ];
}

/** 转让的应答 → 页上的一句与色调；waiting = 停在“等对方同步一次”（弹窗留着、给“继续”）。纯函数。 */
export function transferResult(r: { state?: string; lawyer_note?: string; name?: string | null } | null | undefined): { text: string; tone: "ok" | "warn"; waiting: boolean } {
  const who = (r?.name ?? "").trim() && !/^usr_/.test(String(r?.name)) ? String(r!.name).trim() : "这位同事";
  if (r?.state === "waiting_sync") return { text: r.lawyer_note || `还差一步：要等${who}的电脑在这个事项里同步一次，才能交完；在那之前你仍是负责人。`, tone: "warn", waiting: true };
  return { text: r?.lawyer_note || `已把负责人交给${who}。`, tone: "ok", waiting: false };
}

/**
 * 第 74 批（修复 FX5，A·P2-4）：负责人转让停在“等对方同步一次”时，事项成员页常显的一行（重进页面也在）与“继续交接”。
 * 对方已同步过（本机收到过他在这个事项里的改动）时写“可以继续”；否则写清等谁、要他做什么、在那之前谁是负责人。
 * 第 74 批 FX9（设计评分 P3-1、P3-2）：交接对象已离开团队 → 这次交接作废（不给“继续交接”，给“撤销这次交接 / 改交给…”）；平时也能“撤销交接”。纯函数。
 */
export function transferPendingLine(
  p: { name: string | null; my_role_after: "editor" | "viewer"; peer_synced: boolean; departed?: boolean } | null | undefined,
): { text: string; action: string | null; cancel: string; retarget: boolean } | null {
  if (!p) return null;
  const who = (p.name ?? "").trim() && !/^usr_/.test(String(p.name)) ? String(p.name).trim() : "对方";
  const role = p.my_role_after === "viewer" ? "只看" : "一起办";
  if (p.departed) return { text: `${who}已离开团队，这次交接没有完成；你仍是负责人。`, action: null, cancel: "撤销这次交接", retarget: true };
  return p.peer_synced
    ? { text: `负责人还没交完：${who}的电脑已在这个事项里同步过，可以继续交接；交完后你改为“${role}”。在那之前你仍是负责人。`, action: "继续交接", cancel: "撤销交接", retarget: false }
    : {
        text: `负责人还没交完：要等${who}的电脑在这个事项里同步一次自己的改动（例如导入一份材料或改一处内容），才能把同事之间同步的管理交给${who}；在那之前你仍是负责人。${who}做完后点“继续交接”。`,
        action: "继续交接",
        cancel: "撤销交接",
        retarget: false,
      };
}

/** 撤销交接之后的一句（第 74 批 FX9）：对方已被设为负责人的仍是负责人——如实说怎么改回。纯函数。 */
export function transferCancelResult(r: { name?: string | null; departed?: boolean; to_still_owner?: boolean } | null | undefined): string {
  const who = (r?.name ?? "").trim() && !/^usr_/.test(String(r?.name)) ? String(r!.name).trim() : "对方";
  if (!r?.to_still_owner) return "已撤销这次交接：你仍是负责人。";
  return r.departed
    ? `已撤销这次交接：你仍是负责人。${who}已离开团队，可在他那一行“从事项移出…”。`
    : `已撤销这次交接：你仍是负责人。${who}现在也是负责人，如不需要，可在他那一行改为“一起办”。`;
}

/** 事项成员行的角色字：交接进行中的交入方写“负责人 · 交接中”（设计评分 P3-3）；已离开的写“负责人 · 已离开团队”（P4-1）。纯函数。 */
export function memberRoleText(m: { matter_role: string; departed?: boolean; user_id: string }, transferTo: string | null | undefined): string {
  const base = matterRoleLabel(m.matter_role);
  if (m.departed) return m.matter_role === "owner" ? "负责人 · 已离开团队" : "已离开团队";
  if (transferTo && m.user_id === transferTo && m.matter_role === "owner") return "负责人 · 交接中";
  return base;
}

/** 转让没成功的一句：旧内核没有这个方法时说更新；其余按团队共享事项的统一口径（名单拒 → 已不在团队里）。纯函数。 */
export function transferErrorText(e: unknown): string {
  const f = teamFaultOf(e);
  if (f.code === "not_found" && /未知内核方法/.test(f.message)) return "这台电脑上的 Kimi Work 还不支持把负责人交给同事：请更新后再试。";
  if (f.code === "member_not_in_team") return `这位同事${MEMBER_REASON_TEXT[f.reason ?? ""] ?? "已不在团队里"}：不能把负责人交给他，请选另一位同事。`;
  if (f.reason && TRANSFER_KERNEL_REASONS.has(f.reason) && f.message) return lawyerize(null, f.message);
  return teamFaultText(e);
}
/** 负责人转让的拒绝原因（内核原句已是律师层的话）。 */
const TRANSFER_KERNEL_REASONS = new Set(["not_team", "not_matter_member", "to_cannot_receive", "to_invalid", "sync_alert", "not_controller", "relay_unavailable", "to_not_owner", "not_owner", "chain_missing"]);

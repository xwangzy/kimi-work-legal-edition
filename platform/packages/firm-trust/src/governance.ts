/**
 * 本所治理文件与相关记录（V55 G0④、G0⑥⑦⑧⑨、G1a、G1c）：控制面签发、律所电脑读取的那部分格式与核验。双方共用，不含联网代码。
 *
 * - 治理文件（信封种类 `kwl-firm-governance`）：风控名单、通知谁、使用统计开关、保留期缺省值、通用办公开给谁、
 *   删除与解除保全的确认记录、离职停用的成员。只有成员编号、事项编号与时刻，没有姓名、事项名称和内容。
 * - 确认记录是**放行**依据（允许删除、允许解除保全），所以用它的一方必须核三件事：信封签名、没过期、动作与事项对得上——
 *   `confirmationFor` 把这三件事做成一个函数，内核不要自己拼。
 */

const UID_RE = /^usr_[A-Za-z0-9_-]{1,200}$/;
const DEV_RE = /^[A-Za-z0-9_-]{1,200}$/;
export const GOV_MATTER_ID_RE = /^mat_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const isoOk = (x: unknown): x is string => typeof x === "string" && x.length <= 40 && Number.isFinite(Date.parse(x));
const uidOk = (x: unknown): x is string => typeof x === "string" && UID_RE.test(x);

export const GOVERNANCE_TTL_MS = 7 * 24 * 3600_000;

export const CONFIRM_ACTIONS = ["delete", "release_hold", "release_isolation"] as const;
export type ConfirmAction = (typeof CONFIRM_ACTIONS)[number];
export const CONFIRM_REASONS = ["early", "due", "other"] as const;
export type ConfirmReason = (typeof CONFIRM_REASONS)[number];
export type ConfirmStatus = "pending" | "confirmed" | "rejected" | "withdrawn" | "expired";

export interface RiskMember {
  uid: string;
  appointed_by: string;
  confirmed_by: string;
  at: string;
}

/** 删除已经执行的确认记录，在治理文件里继续列多久：离线超过 14 天的同事电脑也要能核到这条确认。 */
export const EXECUTED_KEEP_MS = 180 * 24 * 3600_000;

/**
 * 已确认的确认记录（治理文件与中继订阅下发的就是它）。没过期的是放行依据；
 * 带 executed_at 的是“这次删除已经执行过”的凭证，过期后继续列 180 天——`confirmationFor` 仍按 expires_at 判，过期的不放行。
 */
export interface ConfirmedMatterAction {
  id: string;
  action: ConfirmAction;
  matter_id: string;
  requested_by: string;
  owners: string[];
  confirmed_by: string;
  confirmed_at: string;
  expires_at: string;
  /** 中继确认这次删除已经执行的时刻（只有 action = delete 会有）。 */
  executed_at?: string;
}

export interface MatterConfirmation {
  id: string;
  action: ConfirmAction;
  matter_id: string;
  owners: string[];
  reason: ConfirmReason;
  status: ConfirmStatus;
  requested_by: string;
  requested_at: string;
  requested_device: string;
  decided_by: string | null;
  decided_at: string | null;
  /** 待确认的：这之前没人确认即过期；已确认的：这之前有效。 */
  expires_at: string;
  executed_at?: string;
}

/**
 * 本所知识库（共用的办案要点与方法）的批准人，由律所配置（V55 04 §6.2）：须是执业律师，管账号的信息人员不批准内容；
 * 标为“必须”的只有 must 的人（管理合伙人或其指定的合伙人）能定。停任的留在表里带 ended_at——他在任时批准过的仍然算数。
 */
export interface KnowledgeApprover {
  uid: string;
  must: boolean;
  at: string;
  ended_at: string | null;
}

/**
 * 律所开关（V55 04 §9.3 第 8 项）。`on` 一律表示**收紧**：
 * - team_matters_only：本所成员新建事项一律为团队事项，不能建个人事项；
 * - no_shared_folder_sync：团队事项不经共享文件夹同步，收到那样来的同步段一律拒收。
 * 打开即时生效；关掉是放宽，须另一人确认——没有确认人、或确认人就是提出人的“关”不算数，按仍然打开处理（firmSwitchOn）。
 */
export const FIRM_SWITCHES = ["team_matters_only", "no_shared_folder_sync"] as const;
export type FirmSwitchKey = (typeof FIRM_SWITCHES)[number];
export interface FirmSwitch {
  on: boolean;
  at: string;
  by: string;
  confirmed_by: string | null;
}

/**
 * 事项隔离（V55 04 §6.5）：只有名单里的人可以接触这个团队事项，由它产生的写法、要点、方法不能提交到团队或本所。
 * 风控设；撤销要事项负责人提出、风控确认，两个人。负责人是不是真的，控制面只能听申报，所以撤销留在表里，由有成员链的电脑再核一遍
 * （isolationOf）：提出人不是负责人的撤销不算数，照旧隔离。
 */
export interface MatterIsolation {
  matter_id: string;
  allowed: string[];
  at: string;
  by: string;
  release: { requested_by: string; confirmed_by: string; at: string } | null;
}
/**
 * 撤销隔离的申请（POST /v1/matter-confirmations，action = release_isolation）。走同一组接口，但与删除、解除保全分开存、分开列：
 * 它不是放行凭证，不进治理文件的 confirmations，也没有 executed_at；确认那一刻直接写进 isolations[].release。
 */
export const RELEASE_ISOLATION = "release_isolation";
export interface IsolationRelease extends Omit<MatterConfirmation, "action" | "executed_at"> {
  action: typeof RELEASE_ISOLATION;
}
/** 关键期限允许一个人确认的事项类型（04 §3.6、§13 第 11b 项）：风控按类型放宽；上诉期、不服劳动仲裁裁决的起诉期限、申请撤销仲裁裁决的期限不受影响，始终两个人。 */
export const DEADLINE_TYPES = ["litigation", "arbitration", "labor"] as const;
export type DeadlineMatterType = (typeof DEADLINE_TYPES)[number];
export interface SingleConfirm {
  type: DeadlineMatterType;
  at: string;
  by: string;
}

export interface FirmGovernanceBody {
  v: 1;
  tid: string;
  version: number;
  issued_at: string;
  expires_at: string;
  team: boolean;
  usage_stats: "on" | "off";
  retention_default_days: number | null;
  member_chain: "transition" | "required";
  risk: RiskMember[];
  governance_recipients: string[];
  office: { enabled: boolean; members: string[] | null };
  confirmations: ConfirmedMatterAction[];
  offboarded: { uid: string; at: string }[];
  /** 旧版控制面没有这一项：按“还没有指定”处理 */
  knowledge_approvers?: KnowledgeApprover[];
  /** 旧版控制面没有这一项，或没有某个键：这个开关从没打开过。 */
  firm_switches?: Partial<Record<FirmSwitchKey, FirmSwitch>>;
  /** 开通律所的那台电脑报来：恢复份额还没有交给保管人，本所任何电脑都不建团队事项。没有这一项 = 交好了，或还没有报过。 */
  escrow_custody?: "pending";
  /** 关了外部检索的事项（匿名编号）。旧版控制面没有这一项：没有关过。 */
  search_blocked?: string[];
  /** 旧版控制面没有这两项：没有隔离的事项、没有放宽过。 */
  isolations?: MatterIsolation[];
  single_confirm?: SingleConfirm[];
  /** 旧版控制面没有这一项：谁的都不许清。 */
  erase_removed?: ErasePermit[];
}
/** 04 §9.3：成员被移出团队事项后，他电脑上的 AI 工作文件先封存；风控点了“允许清除”才有这一条。 */
export interface ErasePermit {
  matter_id: string;
  uid: string;
  /** 允许那一刻已上报的、他在这个事项上的全部移出事件（负责人与他本人的电脑各报一条，编号不同）。以后的移出不在里面，要重新允许。 */
  events: string[];
  /** 哪位风控允许的（不会是本人）。 */
  by: string;
  at: string;
}

const ANON_RE = /^[A-Za-z0-9_-]{16,64}$/;
const switchOk = (x: unknown): x is FirmSwitch => isObj(x) && typeof x.on === "boolean" && isoOk(x.at) && uidOk(x.by) && (x.confirmed_by === null || uidOk(x.confirmed_by)) && (x.on || (x.confirmed_by !== null && x.confirmed_by !== x.by));
/** 律所开关此刻是不是打开（收紧）。治理文件过期照样算打开：收紧类不因断网失效。 */
/** 恢复份额保管状态的签名原文：律所根签，控制面核（packages/kernel 的 noteEscrowCustody 写，control-plane 的 /v1/escrow-custody 核）。 */
export const custodyBytes = (state: "pending" | "settled", at: string): Uint8Array => new TextEncoder().encode(`kwl-escrow-custody/1\n${state}\n${at}`);

export function firmSwitchOn(body: Pick<FirmGovernanceBody, "firm_switches"> | null, key: FirmSwitchKey): boolean {
  const x = body?.firm_switches?.[key];
  return !!x && (x.on || !switchOk(x));
}
/** 这个事项（匿名编号）的外部检索是不是被关了。过期照拦。 */
export const searchBlocked = (body: Pick<FirmGovernanceBody, "search_blocked"> | null, anon: string): boolean => !!body?.search_blocked?.includes(anon);

const isolationOk = (x: unknown): x is MatterIsolation =>
  isObj(x) && typeof x.matter_id === "string" && GOV_MATTER_ID_RE.test(x.matter_id) && Array.isArray(x.allowed) && x.allowed.length >= 1 && x.allowed.length <= 500 && x.allowed.every(uidOk) && isoOk(x.at) && uidOk(x.by) &&
  (x.release === null || (isObj(x.release) && uidOk(x.release.requested_by) && uidOk(x.release.confirmed_by) && x.release.requested_by !== x.release.confirmed_by && isoOk(x.release.at)));
/**
 * 这个事项此刻是不是隔离着：是的话返回名单。治理文件过期照样隔离（收紧类不因断网失效）。
 * isOwner：本机成员链上谁是负责人；这台电脑没有这个事项的成员链时不传，按控制面说的算。
 */
export function isolationOf(body: Pick<FirmGovernanceBody, "isolations"> | null, matterId: string, isOwner?: (uid: string) => boolean): MatterIsolation | null {
  const x = body?.isolations?.find((i) => i.matter_id === matterId);
  if (!x) return null;
  return x.release && (!isOwner || isOwner(x.release.requested_by)) ? null : x;
}
/** 这一类事项的普通关键期限是不是允许一个人确认。放宽类：治理文件过期就不算。 */
export const singleConfirmAllowed = (body: Pick<FirmGovernanceBody, "single_confirm" | "expires_at"> | null, type: DeadlineMatterType, now = Date.now()): boolean => !!body && Date.parse(body.expires_at) > now && !!body.single_confirm?.some((r) => r.type === type);
const erasePermitOk = (x: unknown): x is ErasePermit => isObj(x) && typeof x.matter_id === "string" && GOV_MATTER_ID_RE.test(x.matter_id) && uidOk(x.uid) && Array.isArray(x.events) && x.events.length >= 1 && x.events.length <= 500 && x.events.every((e) => typeof e === "string" && HEX64.test(e)) && uidOk(x.by) && x.by !== x.uid && isoOk(x.at);
/**
 * 这一次移出（eventId）之后，他电脑上的 AI 工作文件是不是可以清除。放宽类：治理文件过期就不算。
 * 按事件编号精确匹配：移出后又加回、再次移出的，不沿用上一次的允许。
 */
export const eraseAllowed = (body: Pick<FirmGovernanceBody, "erase_removed" | "expires_at"> | null, matterId: string, uid: string, eventId: string, now = Date.now()): boolean =>
  !!body && Date.parse(body.expires_at) > now && !!body.erase_removed?.some((x) => x.matter_id === matterId && x.uid === uid && erasePermitOk(x) && x.events.includes(eventId));

const confirmedOk = (x: unknown): x is ConfirmedMatterAction =>
  isObj(x) && typeof x.id === "string" && /^mcf_[A-Za-z0-9_-]{8,40}$/.test(x.id) && (CONFIRM_ACTIONS as readonly unknown[]).includes(x.action) && typeof x.matter_id === "string" && GOV_MATTER_ID_RE.test(x.matter_id) &&
  uidOk(x.requested_by) && uidOk(x.confirmed_by) && Array.isArray(x.owners) && x.owners.length >= 1 && x.owners.every(uidOk) && isoOk(x.confirmed_at) && isoOk(x.expires_at) && (x.executed_at === undefined || isoOk(x.executed_at));
export const isConfirmedMatterAction = confirmedOk;

/** 治理文件的形状核对（信封已验签之后用）。返回问题代码或 null。 */
export function governanceProblem(x: unknown, tid: string): string | null {
  if (!isObj(x) || x.v !== 1) return "governance_malformed";
  if (x.tid !== tid) return "governance_tenant_mismatch";
  if (!Number.isSafeInteger(x.version) || (x.version as number) < 0) return "governance_version_invalid";
  if (!isoOk(x.issued_at) || !isoOk(x.expires_at)) return "governance_times_invalid";
  const ttl = Date.parse(x.expires_at) - Date.parse(x.issued_at);
  if (!(ttl > 0 && ttl <= GOVERNANCE_TTL_MS)) return "governance_ttl_invalid";
  if (typeof x.team !== "boolean" || (x.usage_stats !== "on" && x.usage_stats !== "off") || (x.member_chain !== "transition" && x.member_chain !== "required")) return "governance_malformed";
  if (!(x.retention_default_days === null || (Number.isSafeInteger(x.retention_default_days) && (x.retention_default_days as number) >= 1))) return "governance_retention_invalid";
  if (!Array.isArray(x.risk) || !x.risk.every((r) => isObj(r) && uidOk(r.uid) && uidOk(r.appointed_by) && uidOk(r.confirmed_by) && isoOk(r.at))) return "governance_risk_invalid";
  if (!Array.isArray(x.governance_recipients) || !x.governance_recipients.every(uidOk)) return "governance_malformed";
  const of = x.office;
  if (!isObj(of) || typeof of.enabled !== "boolean" || !(of.members === null || (Array.isArray(of.members) && of.members.every(uidOk)))) return "governance_office_invalid";
  if (!Array.isArray(x.confirmations) || !x.confirmations.every(confirmedOk)) return "governance_confirmations_invalid";
  if (!Array.isArray(x.offboarded) || !x.offboarded.every((r) => isObj(r) && uidOk(r.uid) && isoOk(r.at))) return "governance_malformed";
  if (x.knowledge_approvers !== undefined && (!Array.isArray(x.knowledge_approvers) || x.knowledge_approvers.length > 500 || !x.knowledge_approvers.every((r) => isObj(r) && uidOk(r.uid) && typeof r.must === "boolean" && isoOk(r.at) && (r.ended_at === null || isoOk(r.ended_at))))) return "governance_knowledge_invalid";
  // 不认识的开关键放过（以后新增的开关不该让旧客户端拒收整份文件）；认识的须格式正确，且“关”必须有另一个人确认
  if (x.firm_switches !== undefined && (!isObj(x.firm_switches) || FIRM_SWITCHES.some((k) => (x.firm_switches as Record<string, unknown>)[k] !== undefined && !switchOk((x.firm_switches as Record<string, unknown>)[k])))) return "governance_switches_invalid";
  if (x.search_blocked !== undefined && (!Array.isArray(x.search_blocked) || x.search_blocked.length > 20_000 || !x.search_blocked.every((a) => typeof a === "string" && ANON_RE.test(a)))) return "governance_search_blocked_invalid";
  if (x.isolations !== undefined && (!Array.isArray(x.isolations) || x.isolations.length > 20_000 || !x.isolations.every(isolationOk) || new Set(x.isolations.map((i) => (i as MatterIsolation).matter_id)).size !== x.isolations.length)) return "governance_isolations_invalid";
  if (x.single_confirm !== undefined && (!Array.isArray(x.single_confirm) || !x.single_confirm.every((r) => isObj(r) && typeof r.type === "string" && r.type.length <= 40 && uidOk(r.by) && isoOk(r.at)))) return "governance_single_confirm_invalid";
  if (x.erase_removed !== undefined && (!Array.isArray(x.erase_removed) || x.erase_removed.length > 20_000 || !x.erase_removed.every(erasePermitOk))) return "governance_erase_removed_invalid";
  return null;
}
/** 某人在某一时刻是不是本所知识库的批准人（at 缺省为现在）。 */
export function knowledgeApproverAt(body: Pick<FirmGovernanceBody, "knowledge_approvers"> | null, uid: string, at = Date.now()): { must: boolean } | null {
  const on = (body?.knowledge_approvers ?? []).filter((r) => r.uid === uid && Date.parse(r.at) <= at + 600_000 && (r.ended_at === null || Date.parse(r.ended_at) > at));
  return on.length ? { must: on.some((r) => r.must) } : null;
}
export function validateGovernance(x: unknown, tid: string): { ok: true; value: FirmGovernanceBody } | { ok: false; reason: string } {
  const p = governanceProblem(x, tid);
  return p ? { ok: false, reason: p } : { ok: true, value: x as FirmGovernanceBody };
}

/**
 * 这个事项的这个动作此刻能不能做：取治理文件里的确认记录。治理文件自己过期（断网超过 7 天）即不给——放行类依据过期就不算。
 * notBy：做这个动作的人（声明作者）；确认人就是他自己的不算。
 */
export function confirmationFor(g: Pick<FirmGovernanceBody, "confirmations" | "expires_at">, o: { matterId: string; action: ConfirmAction; now: number; notBy?: string }): ConfirmedMatterAction | null {
  if (!(Date.parse(g.expires_at) > o.now)) return null;
  return g.confirmations.find((c) => c.matter_id === o.matterId && c.action === o.action && Date.parse(c.expires_at) > o.now && c.confirmed_by !== c.requested_by && !c.owners.includes(c.confirmed_by) && c.confirmed_by !== o.notBy) ?? null;
}

// ─── 通知 ───

export const NOTICE_KINDS = [
  "device_added",
  "device_denied",
  "check_code_locked",
  "risk_proposed",
  "risk_changed",
  "confirm_requested",
  "confirm_decided",
  "risk_missing",
  "members_removed",
  "member_offboarded",
  "upstream_changed",
  "mfa_changed",
  "escrow_used",
  "relay_op",
  "firm_change",
  "quota",
  "billing",
  "late_events",
  "directory_conflict",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];
export interface GovernanceNotice {
  id: string;
  kind: NoticeKind;
  level: "info" | "warn" | "critical";
  title: string;
  text: string;
  at: string;
  refs: { member?: string; device_id?: string; matter_id?: string; confirmation_id?: string; proposal_id?: string };
}

// ─── 上报记录（办公去向、标识日志、移出事件）：格式核对，双方共用；多一个字段就不收 ───

export const OFFICE_RECORD_MODES = ["ppt", "doc", "sheet", "research", "design"] as const;
export interface OfficeRecordFile {
  name: string;
  sha256: string;
  size: number;
  /** out = 发往办公代理的附件；in = 取回的成品。 */
  dir: "out" | "in";
}
export interface OfficeRecord {
  id: string;
  at: string;
  job: string;
  turn: number;
  mode: (typeof OFFICE_RECORD_MODES)[number];
  matter_anon?: string;
  files: OfficeRecordFile[];
}
export interface LabelRecord {
  id: string;
  at: string;
  sha256: string;
  size: number;
}
export interface RemovalEvent {
  event_id: string;
  matter_id: string;
  removed: string;
  at: string;
  lamport: number;
  remaining: number;
}

const onlyKeys = (x: Record<string, unknown>, allowed: readonly string[]) => Object.keys(x).every((k) => allowed.includes(k));
const natural = (x: unknown, max: number): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0 && x <= max;

export function isOfficeRecord(x: unknown): x is OfficeRecord {
  if (!isObj(x) || !onlyKeys(x, ["id", "at", "job", "turn", "mode", "matter_anon", "files"])) return false;
  if (typeof x.id !== "string" || !/^off_[0-9a-f]{32}$/.test(x.id) || !isoOk(x.at) || typeof x.job !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(x.job) || !natural(x.turn, 1000) || !(OFFICE_RECORD_MODES as readonly unknown[]).includes(x.mode)) return false;
  if (x.matter_anon !== undefined && !(typeof x.matter_anon === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(x.matter_anon))) return false;
  // 文件名：去掉控制字符与方向控制符的由上报方负责；这里只拒收带它们的（导出到表格里会错位）
  return Array.isArray(x.files) && x.files.length <= 50 && x.files.every((f) => isObj(f) && onlyKeys(f, ["name", "sha256", "size", "dir"]) && typeof f.name === "string" && f.name.length >= 1 && f.name.length <= 200 && !/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/.test(f.name) && typeof f.sha256 === "string" && HEX64.test(f.sha256) && natural(f.size, 1e11) && (f.dir === "out" || f.dir === "in"));
}
export function isLabelRecord(x: unknown): x is LabelRecord {
  return isObj(x) && onlyKeys(x, ["id", "at", "sha256", "size"]) && typeof x.id === "string" && /^lbl_[0-9a-f]{32}$/.test(x.id) && isoOk(x.at) && typeof x.sha256 === "string" && HEX64.test(x.sha256) && natural(x.size, 1e11);
}
export function isRemovalEvent(x: unknown): x is RemovalEvent {
  return isObj(x) && onlyKeys(x, ["event_id", "matter_id", "removed", "at", "lamport", "remaining"]) && typeof x.event_id === "string" && HEX64.test(x.event_id) && typeof x.matter_id === "string" && GOV_MATTER_ID_RE.test(x.matter_id) && uidOk(x.removed) && isoOk(x.at) && natural(x.lamport, 1e9) && natural(x.remaining, 100_000);
}

/**
 * 待定的成员改动因为作者那台电脑后来进了目录而生效（律所电脑 → 控制面，POST /v1/late-events）。多台电脑会各报一次，按 event_id 去重。不含事项名称。
 */
export const LATE_EVENT_KINDS = ["member", "control", "root", "other"] as const;
export interface LateEvent {
  event_id: string;
  matter_id: string;
  kind: (typeof LATE_EVENT_KINDS)[number];
  author_device: string;
  author: string;
  received_at: string;
  effective_at: string;
}
const deviceIdOk = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(x);
export function isLateEvent(x: unknown): x is LateEvent {
  return isObj(x) && onlyKeys(x, ["event_id", "matter_id", "kind", "author_device", "author", "received_at", "effective_at"]) && typeof x.event_id === "string" && HEX64.test(x.event_id) && typeof x.matter_id === "string" && GOV_MATTER_ID_RE.test(x.matter_id) && (LATE_EVENT_KINDS as readonly unknown[]).includes(x.kind) && deviceIdOk(x.author_device) && uidOk(x.author) && isoOk(x.received_at) && isoOk(x.effective_at);
}
/** 同一版本的本所设备目录，本机与同事电脑算出的摘要不同（律所电脑 → 控制面，POST /v1/directory-conflicts）。 */
export interface DirectoryConflict {
  version: number;
  mine: string;
  theirs: string;
  peer_device: string;
  seen_at: string;
}
export function isDirectoryConflict(x: unknown): x is DirectoryConflict {
  return isObj(x) && onlyKeys(x, ["version", "mine", "theirs", "peer_device", "seen_at"]) && natural(x.version, 1e9) && typeof x.mine === "string" && HEX64.test(x.mine) && typeof x.theirs === "string" && HEX64.test(x.theirs) && x.mine !== x.theirs && deviceIdOk(x.peer_device) && isoOk(x.seen_at);
}

// ─── 电脑上报的计数（律所电脑 → 控制面；不含事项编号、名称与内容） ───

/**
 * 每台电脑每天报一次：本人的个人事项有几个、有没有配置共享文件夹同步、见过几台目录里没有的电脑。
 * 控制面只把个人事项合成全所一个数给律所看，不显示到人。
 */
export interface DeviceCounts {
  personal_matters: number;
  shared_folder_sync: boolean;
  unlisted_devices: number;
}
export function isDeviceCounts(x: unknown): x is DeviceCounts {
  return isObj(x) && onlyKeys(x, ["personal_matters", "shared_folder_sync", "unlisted_devices"]) && natural(x.personal_matters, 1_000_000) && typeof x.shared_folder_sync === "boolean" && natural(x.unlisted_devices, 100_000);
}

// ─── 删除本机密钥包裹的指令（信封 `kwl-key-wipe`；控制面 → 已停用或已移出成员的电脑） ───

/**
 * 成员被团队停用或移出后，他的电脑下次联网时取到：删掉本机存的**团队事项**密钥包裹（个人事项不动）。合作式：不联网就删不了。
 * wipe = null：没有要删的（含重新启用后撤回）。只对信封里写明的那台电脑有效，5 分钟内有效，防止把旧指令拿来重放。
 */
export interface KeyWipeBody {
  tid: string;
  device_id: string;
  uid: string;
  issued_at: string;
  wipe: { id: string; scope: "team_matters"; reason: "disabled" | "removed" | "left"; since: string } | null;
}
export const KEY_WIPE_TTL_MS = 5 * 60_000;
export function keyWipeProblem(x: unknown, o: { tid: string; deviceId: string; now: number; skewMs?: number }): string | null {
  if (!isObj(x) || x.tid !== o.tid || x.device_id !== o.deviceId || !uidOk(x.uid) || !isoOk(x.issued_at)) return "key_wipe_malformed";
  const age = o.now - Date.parse(x.issued_at);
  if (age > KEY_WIPE_TTL_MS || age < -(o.skewMs ?? KEY_WIPE_TTL_MS)) return "key_wipe_stale";
  if (x.wipe === null) return null;
  const w = x.wipe;
  return isObj(w) && typeof w.id === "string" && /^kwp_[A-Za-z0-9_-]{16}$/.test(w.id) && w.scope === "team_matters" && ["disabled", "removed", "left"].includes(w.reason as string) && isoOk(w.since) ? null : "key_wipe_malformed";
}

// ─── 系统失败的用量返还（律所电脑 → 控制面，R-40） ───

export const REFUND_REASONS = ["upstream_failed", "timed_out", "app_crashed", "other_system"] as const;
export interface RefundRequest {
  refund_id: string;
  at: string;
  reason: (typeof REFUND_REASONS)[number];
  /** 这个任务发出过的请求编号（出站闸门给每次调用的编号），按先后。 */
  request_ids: string[];
}
export function isRefundRequest(x: unknown): x is RefundRequest {
  return (
    isObj(x) && onlyKeys(x, ["refund_id", "at", "reason", "request_ids"]) && typeof x.refund_id === "string" && /^rfd_[0-9a-f]{32}$/.test(x.refund_id) && isoOk(x.at) && (REFUND_REASONS as readonly unknown[]).includes(x.reason) &&
    Array.isArray(x.request_ids) && x.request_ids.length >= 1 && x.request_ids.length <= 500 && x.request_ids.every((r) => typeof r === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(r)) && new Set(x.request_ids).size === x.request_ids.length
  );
}

// ─── 恢复份额的使用（律所电脑 → 控制面） ───

export const ESCROW_REASONS = ["device_lost", "member_left", "other"] as const;
/** 用恢复份额打开过一个事项：只有事项编号、时刻、第几份和原因代码，没有份额内容。 */
export interface EscrowUse {
  use_id: string;
  matter_id: string;
  at: string;
  /** 用了第几份（五份里至少三份）。 */
  shares: string[];
  reason: (typeof ESCROW_REASONS)[number];
}
export function isEscrowUse(x: unknown): x is EscrowUse {
  return (
    isObj(x) && onlyKeys(x, ["use_id", "matter_id", "at", "shares", "reason"]) && typeof x.use_id === "string" && /^esu_[0-9a-f]{32}$/.test(x.use_id) && typeof x.matter_id === "string" && GOV_MATTER_ID_RE.test(x.matter_id) && isoOk(x.at) &&
    Array.isArray(x.shares) && x.shares.length >= 1 && x.shares.length <= 20 && x.shares.every((n) => typeof n === "string" && /^[1-9]\d?$/.test(n)) && new Set(x.shares).size === x.shares.length && (ESCROW_REASONS as readonly unknown[]).includes(x.reason)
  );
}

// ─── 中继 ↔ 控制面（服务间；律所电脑不用） ───

/** 中继上一个团队事项已按确认删除：中继事后报给控制面（落盘、重试、按 id 幂等）。 */
export interface RelayDeletedEvent {
  kind: "matter_deleted";
  tid: string;
  matter_id: string;
  at: string;
  /** 动手删除的成员。 */
  by: string;
  confirmation_id: string;
}
const TID_RE = /^[A-Za-z0-9_-]{1,80}$/;
export function isRelayDeletedEvent(x: unknown): x is RelayDeletedEvent {
  return isObj(x) && onlyKeys(x, ["kind", "tid", "matter_id", "at", "by", "confirmation_id"]) && x.kind === "matter_deleted" && typeof x.tid === "string" && TID_RE.test(x.tid) && typeof x.matter_id === "string" && GOV_MATTER_ID_RE.test(x.matter_id) && isoOk(x.at) && uidOk(x.by) && typeof x.confirmation_id === "string" && /^mcf_[A-Za-z0-9_-]{8,40}$/.test(x.confirmation_id);
}
/** 中软运营在中继上的四种动作：动手之前中继先问控制面（团队事项须有律所的确认；记进本所审计并通知）。 */
export const RELAY_OPS = ["matter_reset", "matter_restored", "chain_cleared", "tenant_purge"] as const;
export type RelayOp = (typeof RELAY_OPS)[number];
export interface RelayOpAsk {
  op: RelayOp;
  /** 由中继按事项当前状态算出：回复丢失后重试还是同一个，状态变过（已执行过）就是新的一次。 */
  op_id: string;
  tid: string;
  matter_id: string | null;
  operator: string;
  /** 这个事项的控制成员与链上在册负责人：确认人不能在里面。 */
  not_by: string[];
}
export function isRelayOpAsk(x: unknown): x is RelayOpAsk {
  return (
    isObj(x) && onlyKeys(x, ["op", "op_id", "tid", "matter_id", "operator", "not_by"]) && (RELAY_OPS as readonly unknown[]).includes(x.op) && typeof x.op_id === "string" && HEX64.test(x.op_id) && typeof x.tid === "string" && TID_RE.test(x.tid) &&
    (x.op === "tenant_purge" ? x.matter_id === null : typeof x.matter_id === "string" && GOV_MATTER_ID_RE.test(x.matter_id)) && typeof x.operator === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(x.operator) &&
    Array.isArray(x.not_by) && x.not_by.length <= 1000 && x.not_by.every((u) => typeof u === "string" && DEV_RE.test(u))
  );
}

/** 先后次序：事件时刻、逻辑时钟、编号——不看到达云端的先后（离线几小时再上报的按事件本身排）。 */
export const removalOrder = (a: RemovalEvent, b: RemovalEvent): number => Date.parse(a.at) - Date.parse(b.at) || a.lamport - b.lamport || (a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0);

export interface RemovalAlert {
  /** 触发的那些窗口里被移出的成员（按先后）。 */
  members: string[];
  /** 最后一次移出的时刻与之后的在册人数。 */
  at: string;
  remaining: number;
  reason: "many" | "alone";
}
/**
 * 批量移出的判定。events = 同一事项的全部已知移出事件；fresh = 这一次新收到的事件编号。
 * 任意 24 小时内移出过两个以上不同成员、或某次移出后只剩一人的，算触发；只看含有新事件的窗口——旧事不反复提醒，晚到的旧事件仍会补提醒。
 */
export function removalAlert(events: readonly RemovalEvent[], fresh: ReadonlySet<string>, windowMs = 24 * 3600_000): RemovalAlert | null {
  const evs = [...events].sort(removalOrder);
  const hit = new Set<RemovalEvent>();
  let alone = false;
  for (let i = 0; i < evs.length; i++) {
    const end = evs[i]!;
    const win = evs.slice(0, i + 1).filter((e) => Date.parse(end.at) - Date.parse(e.at) < windowMs);
    if (!win.some((e) => fresh.has(e.event_id))) continue;
    if (new Set(win.map((e) => e.removed)).size >= 2) for (const e of win) hit.add(e);
    if (end.remaining <= 1 && fresh.has(end.event_id)) {
      hit.add(end);
      alone = true;
    }
  }
  if (!hit.size) return null;
  const list = evs.filter((e) => hit.has(e));
  const last = list.at(-1)!;
  return { members: [...new Set(list.map((e) => e.removed))], at: last.at, remaining: last.remaining, reason: alone ? "alone" : "many" };
}

export const isDeviceIdLike = (x: unknown): x is string => typeof x === "string" && DEV_RE.test(x);

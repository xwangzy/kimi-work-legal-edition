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

export const CONFIRM_ACTIONS = ["delete", "release_hold"] as const;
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
}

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

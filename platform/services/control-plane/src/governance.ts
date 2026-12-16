/**
 * 本所治理（V55 G0④、G0⑥～⑨、G1a、G1c、C4）：风控角色的两人任命、删除与解除保全的第二人确认、发给风控的通知、设备回执、批量移出提醒、
 * 使用统计开关、保留期缺省值、通用办公按人开通、“不使用 AI”的匿名事项、离职名单。
 *
 * - 状态挂在租户记录的 `governance`（普通对象，随整份状态落盘；旧版本代码原样读回、写回、不使用）。
 * - 这里只有规则与状态，不碰 HTTP、会话与审计（server.ts 负责谁能调、记什么）。规则不满足抛 AuthError（外层统一转成应答）。
 * - 风控是账号上的附加身份，不是第六种角色：合伙人、律师都可以当，管理员不能当；离开、停用、成为管理员即失效，要重新任命。
 * - 通知里没有事项名称（云端没有），只有事项编号；律所电脑按编号换成名字显示。
 */
import { isDirectoryConflict, isLateEvent, type DirectoryConflict, type DirectoryStamp, type ErasePermit, type LateEvent, CONFIRM_ACTIONS, DEADLINE_TYPES, FIRM_SWITCHES, RELEASE_ISOLATION, CONFIRM_REASONS, EXECUTED_KEEP_MS, GOV_MATTER_ID_RE, GOVERNANCE_TTL_MS, isEscrowUse, isRemovalEvent, removalAlert, type ConfirmAction, type DeviceCounts, type FirmSwitch, type FirmSwitchKey, type KeyWipeBody, type KnowledgeApprover, type ConfirmedMatterAction, type ConfirmReason, type FirmGovernanceBody, type GovernanceNotice, type DeadlineMatterType, type IsolationRelease, type MatterConfirmation, type MatterIsolation, type NoticeKind, type SingleConfirm, type EscrowUse, type RelayDeletedEvent, type RelayOp, type RelayOpAsk, type RemovalEvent, type RiskMember } from "@zr-legal/firm-trust";
import { AuthError, sha256Hex, type AccountRecord } from "./accounts.ts";
import type { TenantRecord } from "./server.ts";

export const CONFIRM_PENDING_MS = 14 * 24 * 3600_000;
export const CONFIRM_VALID_MS = 14 * 24 * 3600_000;
export const RISK_PROPOSAL_MS = 72 * 3600_000;
/** 通知按种类各留这么多：一种刷屏挤不掉别的种类（“本人否认了这台电脑”不能被批量移出的提醒顶掉）。 */
const NOTICE_KEEP_KIND = 150;
/** 一台电脑一天最多能引出这么多条批量移出的通知、上报这么多条移出；全所移出记录涉及的事项总数上限。 */
const REMOVAL_NOTICES_PER_DAY = 20;
const REMOVALS_PER_DAY = 2000;
const REMOVAL_MATTERS_MAX = 20_000;
const NOTICE_KEEP_MS = 180 * 24 * 3600_000;
const REMOVAL_KEEP_MS = 30 * 24 * 3600_000;
const DAY = 24 * 3600_000;

export interface RiskProposal {
  id: string;
  action: "appoint" | "remove";
  uid: string;
  proposed_by: string;
  proposed_at: string;
  expires_at: string;
  status: "pending" | "confirmed" | "rejected" | "withdrawn" | "expired";
  decided_by: string | null;
  decided_at: string | null;
}
/** 律所请中软运营在中继上做一件事（V55 第二轮）：reset = 重置这个事项的副本；restore = 撤销删除。管理员提出、风控确认。 */
export type RelayOpWhat = "reset" | "restore";
export interface RelayOpRequest {
  id: string;
  what: RelayOpWhat;
  matter_id: string;
  status: MatterConfirmation["status"];
  requested_by: string;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  expires_at: string;
  /** 已经用它做过的动作（每种一次）。 */
  used: Partial<Record<RelayOp, { op_id: string; at: string; operator: string }>>;
}
/** 哪份确认管哪几个动作：清链是重置的后一步，用同一份。 */
const OP_WHAT: Readonly<Partial<Record<RelayOp, RelayOpWhat>>> = { matter_reset: "reset", chain_cleared: "reset", matter_restored: "restore" };
const OP_TEXT: Readonly<Record<RelayOp, string>> = { matter_reset: "重置了这个事项在中软上的加密副本", chain_cleared: "清掉了这个事项在中软上的成员记录", matter_restored: "撤销了这个事项在中软上的删除", tenant_purge: "删除了本所在中软上的全部加密副本" };
const WHAT_TEXT: Readonly<Record<RelayOpWhat, string>> = { reset: "重置一个事项在中软上的加密副本", restore: "撤销一个事项在中软上的删除" };
/** 一台电脑一天至多上报这么多次恢复份额使用（防止刷掉别的通知）。 */
const ESCROW_PER_DAY = 50;

/**
 * 放宽类的改动（V55 第 8 项、04 §6.2）：先提出，另一个人确认后才生效。收紧类即时生效，不走这里。
 * - switch_off：关掉一个律所开关；search_open：恢复一个事项的外部检索；
 * - kb_appoint：指定本所知识库的批准人（含能不能定“必须”）；kb_must：让现任批准人也能定“必须”。
 */
export type FirmChangeKind = "switch_off" | "search_open" | "kb_appoint" | "kb_must";
export interface FirmChange {
  id: string;
  kind: FirmChangeKind;
  switch?: FirmSwitchKey;
  anon?: string;
  uid?: string;
  must?: boolean;
  /** 提名批准人时声明“此人是执业律师”：谁声明、何时。 */
  licensed?: { by: string; at: string };
  status: MatterConfirmation["status"];
  requested_by: string;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  expires_at: string;
}
export interface StoredApprover extends KnowledgeApprover {
  proposed_by: string;
  confirmed_by: string;
  licensed: { by: string; at: string };
  /** 怎么停的：removed = 管理员停任；left = 停用、移出或角色不再合格；must_changed = 换了“必须”权限，另起一行。 */
  ended_why?: "removed" | "left" | "must_changed";
}
const DEADLINE_TEXT: Readonly<Record<DeadlineMatterType, string>> = { litigation: "诉讼", arbitration: "仲裁", labor: "劳动仲裁" };
const SWITCH_TEXT: Readonly<Record<FirmSwitchKey, string>> = { team_matters_only: "新建事项一律为团队事项", no_shared_folder_sync: "团队事项不用共享文件夹同步" };

export interface StoredNotice extends GovernanceNotice {
  to: string[];
  read: Record<string, string>;
}
export interface GovernanceState {
  version: number;
  /** 上次签发时的内容摘要：内容变了版本才 +1。 */
  digest: string;
  usage_stats_off: { at: string; by: string } | null;
  retention_days: number | null;
  member_chain: "transition" | "required";
  /** 通用办公按人开通的名单；null 只剩在 V55 之前就有的团队（全员可用，控制台提示改成名单），新团队从空名单开始。 */
  office_members: string[] | null;
  risk: RiskMember[];
  proposals: RiskProposal[];
  confirmations: MatterConfirmation[];
  notices: StoredNotice[];
  receipts: Record<string, { answer: "mine" | "not_mine"; at: string; by: string }>;
  removals: Record<string, RemovalEvent[]>;
  ai_block: Record<string, { by: string; at: string }>;
  offboarded: { uid: string; at: string }[];
  /** 换过钥的电脑以前的签名公钥（中继核它当时写的成员事件要用）。 */
  old_keys: { device_id: string; uid: string; sign_pub: string; at: string }[];
  /** 上一次提醒“没有风控”的时刻（按事项）。 */
  missing_noticed: Record<string, string>;
  escrow_uses: (EscrowUse & { uid: string; device_id: string; received_at: string })[];
  /** 恢复份额交给保管人没有（开通律所的电脑报来）。没有 = 没报过，不拦。 */
  escrow_custody?: { state: "pending" | "settled"; at: string; device_id: string };
  relay_ops: RelayOpRequest[];
  /** V55 第 8 项与 04 §6.2。 */
  switches: Partial<Record<FirmSwitchKey, FirmSwitch>>;
  search_block: Record<string, { by: string; at: string }>;
  changes: FirmChange[];
  knowledge_approvers: StoredApprover[];
  /** 每台电脑最近一次报的计数。 */
  device_counts: Record<string, DeviceCounts & { uid: string; at: string }>;
  /** 已停用成员的电脑上报“已删除本机的团队事项密钥包裹”。 */
  key_wipes: Record<string, { id: string; at: string; removed: number }>;
  /** 04 §6.5 隔离：名单由风控设；撤销的申请单独存（退回旧版本时不会混进它下发的确认记录里）。 */
  isolations: MatterIsolation[];
  isolation_releases: IsolationRelease[];
  /** §13 第 11b 项：普通关键期限一个人确认即可的事项类型。 */
  single_confirm: SingleConfirm[];
  /** 04 §9.3：风控允许清除的（每人每事项一条）；events 之外又报来的移出不算允许过。 */
  erase_removed: ErasePermit[];
  /** 作者电脑后来进了目录才生效的成员改动（30 天）；reported_at = 控制面收到的时刻。 */
  late_events: (LateEvent & { reported_at: string })[];
  directory_conflicts: (DirectoryConflict & { reporter: string; reported_at: string; cloud: "mine" | "theirs" | "neither" | "unknown" })[];
}
/** 一个事项的上报里，每个人最近的一次（lamport 最大）。 */
const lastRemovals = (l: RemovalEvent[]): Map<string, RemovalEvent> => {
  const m = new Map<string, RemovalEvent>();
  for (const e of l) if (!m.has(e.removed) || e.lamport >= m.get(e.removed)!.lamport) m.set(e.removed, e);
  return m;
};
const empty = (): GovernanceState => ({ version: 0, digest: "", usage_stats_off: null, retention_days: null, member_chain: "transition", office_members: null, risk: [], proposals: [], confirmations: [], notices: [], receipts: {}, removals: {}, ai_block: {}, offboarded: [], old_keys: [], missing_noticed: {}, escrow_uses: [], relay_ops: [], switches: {}, search_block: {}, changes: [], knowledge_approvers: [], device_counts: {}, key_wipes: {}, isolations: [], isolation_releases: [], single_confirm: [], erase_removed: [], late_events: [], directory_conflicts: [] });

/** 只在控制面自己用的两项：was = 已确认的申请被撤回时，确认那一刻的事实；voided = 删除已被撤销，晚到的执行报告不再认。 */
type StoredConfirmation = MatterConfirmation & { was?: { decided_by: string; decided_at: string; expires_at: string }; voided?: true };
export const publicConfirmation = ({ was: _w, voided: _v, ...c }: StoredConfirmation): MatterConfirmation => c;

export interface GovernanceDeps {
  now(): number;
  newId(prefix: string): string;
  accountsOf(t: TenantRecord): AccountRecord[];
  accountOfMember(tid: string, uid: string): AccountRecord | undefined;
  uidOf(a: AccountRecord): string;
  memberActive(a: AccountRecord): boolean;
  isTeam(t: TenantRecord): boolean;
  officeEnabled(t: TenantRecord): boolean;
  /** 出错前要留住的改动（通知、提醒时刻）先写盘：出错的请求会整份回滚。 */
  persist(): void;
  /** 网关与中继订阅版本 +1。 */
  bump(): void;
  /** 这台电脑在本所目录里登记在谁名下；不在目录里 = null。 */
  deviceOwner(t: TenantRecord, deviceId: string): string | null;
  /** 云端此刻的本所设备目录版本与摘要。 */
  directoryStamp(t: TenantRecord): DirectoryStamp;
}

const ACTION_TEXT: Readonly<Record<ConfirmAction, string>> = { delete: "删除事项", release_hold: "解除保全", release_isolation: "撤销隔离" };

export function createGovernance(d: GovernanceDeps) {
  const iso = (t = d.now()) => new Date(t).toISOString();
  const bad = (status: number, code: string, message: string, extra?: Record<string, unknown>): never => {
    throw new AuthError(status, code, message, extra);
  };
  const view = (t: TenantRecord): GovernanceState => Object.assign(empty(), t.governance ?? {});
  const st = (t: TenantRecord): GovernanceState => {
    // 旧状态缺字段的补缺省，并挂回租户（之后都改这一份）
    if (!t.governance || Object.keys(empty()).some((k) => !(k in t.governance!))) t.governance = view(t);
    return t.governance;
  };
  const active = (t: TenantRecord, uid: string): AccountRecord | null => {
    const a = d.accountOfMember(t.tid, uid);
    return a && d.memberActive(a) ? a : null;
  };
  const nameOf = (t: TenantRecord, uid: string): string => d.accountOfMember(t.tid, uid)?.name ?? uid.replace(`usr_${t.tid.slice(4)}_`, "");
  const withRole = (t: TenantRecord, role: AccountRecord["role"]): string[] => d.accountsOf(t).filter((a) => a.role === role && d.memberActive(a)).map((a) => d.uidOf(a));
  const requireTeam = (t: TenantRecord): void => {
    if (!d.isTeam(t)) bad(409, "not_team", "个人工作室不需要这项操作：只有团队事项要另一个人确认");
  };

  // ─── 风控 ───
  const riskLive = (t: TenantRecord, r: RiskMember): boolean => ((a) => !!a && a.role !== "admin")(active(t, r.uid));
  const risk = (t: TenantRecord): RiskMember[] => (d.isTeam(t) ? view(t).risk.filter((r) => riskLive(t, r)) : []);
  const isRisk = (t: TenantRecord, uid: string): boolean => risk(t).some((r) => r.uid === uid);
  /** 通知谁：风控与各自的任命人、确认人；没有风控时是全体合伙人；连合伙人都没有时是全体管理员。 */
  const recipients = (t: TenantRecord): string[] => {
    const r = risk(t);
    const list = r.length ? r.flatMap((x) => [x.uid, x.appointed_by, x.confirmed_by]).filter((u) => active(t, u)) : withRole(t, "partner");
    return [...new Set(list.length ? list : withRole(t, "admin"))];
  };
  const notify = (t: TenantRecord, to: readonly string[], n: { kind: NoticeKind; level: GovernanceNotice["level"]; title: string; text: string; refs?: GovernanceNotice["refs"] }): void => {
    const list = [...new Set(to)].filter((u) => active(t, u));
    if (!list.length) return;
    const s = st(t);
    s.notices.unshift({ id: d.newId("ntc"), kind: n.kind, level: n.level, title: n.title, text: n.text, at: iso(), refs: n.refs ?? {}, to: list, read: {} });
    const floor = iso(d.now() - NOTICE_KEEP_MS);
    const seen = new Map<string, number>();
    s.notices = s.notices.filter((x) => x.at >= floor && (seen.set(x.kind, (seen.get(x.kind) ?? 0) + 1).get(x.kind) ?? 0) <= NOTICE_KEEP_KIND);
  };
  /** 风控名单清理：离开、停用、成了管理员的移出名单并通知（重新启用不会自动恢复，要重新任命）。 */
  const syncRisk = (t: TenantRecord): void => {
    const gone = view(t).risk.filter((r) => !riskLive(t, r));
    if (!gone.length) return;
    const s = st(t);
    s.risk = s.risk.filter((r) => !gone.includes(r));
    d.bump();
    notify(t, [...recipients(t), ...withRole(t, "partner"), ...gone.flatMap((g) => [g.appointed_by, g.confirmed_by])], {
      kind: "risk_changed",
      level: "warn",
      title: "风控名单有变化",
      text: `${gone.map((g) => nameOf(t, g.uid)).join("、")}已离开、停用或改为管理员，不再是风控。${risk(t).length ? "" : "本所现在没有风控：删除团队事项、解除保全都做不了，请重新任命。"}`,
    });
  };
  // ─── 本所知识库的批准人 ───
  /** 能当批准人的：执业律师——管理员、合伙人、律师三种账号；助理与信息、财务一类角色不行。 */
  const KB_ROLES: readonly string[] = ["admin", "partner", "lawyer"];
  const kbLive = (t: TenantRecord, uid: string): boolean => ((a) => !!a && KB_ROLES.includes(a.role))(active(t, uid));
  /** 停用、离开或角色不再合格的批准人：写上停任时刻（离开名单里有时刻就用那个）。在任时批准过的仍算数，所以不删。 */
  const syncApprovers = (t: TenantRecord): void => {
    const list = t.governance?.knowledge_approvers;
    if (!list?.length) return;
    for (const x of list) {
      if (x.ended_at !== null || kbLive(t, x.uid)) continue;
      const left = t.departed?.[x.uid]?.at;
      Object.assign(x, { ended_at: left && left > x.at && left <= iso() ? left : iso(), ended_why: "left" });
    }
  };
  const executedKept = (c: MatterConfirmation): boolean => !!c.executed_at && d.now() - Date.parse(c.executed_at) < EXECUTED_KEEP_MS;
  const sweep = (t: TenantRecord): void => {
    const g = t.governance;
    if (!g) return;
    syncRisk(t);
    syncApprovers(t);
    const now = d.now();
    for (const p of g.proposals ?? []) if (p.status === "pending" && Date.parse(p.expires_at) <= now) p.status = "expired";
    // 已执行的删除留着“已确认”（执行凭证，再列 180 天）；其余到期即过期
    for (const c of g.confirmations ?? []) if ((c.status === "pending" || c.status === "confirmed") && Date.parse(c.expires_at) <= now && !executedKept(c)) c.status = "expired";
    for (const x of g.isolation_releases ?? []) if (x.status === "pending" && Date.parse(x.expires_at) <= now) x.status = "expired";
    for (const x of g.changes ?? []) if (x.status === "pending" && Date.parse(x.expires_at) <= now) x.status = "expired";
    for (const x of g.relay_ops ?? []) if ((x.status === "pending" || x.status === "confirmed") && Date.parse(x.expires_at) <= now) x.status = "expired";
  };

  const proposeRisk = (t: TenantRecord, by: AccountRecord, b: Record<string, unknown>): RiskProposal => {
    requireTeam(t);
    sweep(t);
    if (by.role !== "admin" && by.role !== "partner") bad(403, "firm_role_required", "只有管理员或合伙人可以提名风控");
    const uid = String(b.uid ?? "");
    const action = b.action;
    if (action !== "appoint" && action !== "remove") bad(400, "proposal_invalid", "动作须为 appoint 或 remove");
    const me = d.uidOf(by);
    const s = st(t);
    const on = s.risk.some((r) => r.uid === uid);
    if (action === "appoint") {
      const x = active(t, uid) ?? bad(404, "account_unknown", "本团队没有这个在用的成员");
      if (uid === me) bad(403, "risk_self", "不能提名自己当风控");
      if ((x as AccountRecord).role === "admin") bad(409, "risk_is_admin", "管理员不能当风控：风控要能看住管理员的操作");
      if (on) bad(409, "risk_already", "这位成员已经是风控");
    } else {
      if (!on) bad(404, "risk_unknown", "这位成员不是风控");
      if (uid === me) bad(403, "risk_self", "不能由本人提出撤销自己的风控");
    }
    if (s.proposals.some((p) => p.status === "pending" && p.uid === uid)) bad(409, "proposal_pending", "这位成员已有一份待确认的提名");
    const p: RiskProposal = { id: d.newId("rsk"), action: action as RiskProposal["action"], uid, proposed_by: me, proposed_at: iso(), expires_at: iso(d.now() + RISK_PROPOSAL_MS), status: "pending", decided_by: null, decided_at: null };
    s.proposals.unshift(p);
    s.proposals.length = Math.min(s.proposals.length, 100);
    notify(t, [...withRole(t, "partner"), ...withRole(t, "admin")].filter((u) => u !== me && u !== uid), {
      kind: "risk_proposed",
      level: "warn",
      title: action === "appoint" ? "有人提名了风控，等另一位确认" : "有人提出撤销风控，等另一位确认",
      text: `${by.name}提${action === "appoint" ? "名" : "出撤销"}${nameOf(t, uid)}${action === "appoint" ? "当风控" : "的风控"}。须由另一位合伙人或管理员在 72 小时内确认，提名人和本人不能确认。`,
      refs: { member: uid, proposal_id: p.id },
    });
    return p;
  };
  const decideRisk = (t: TenantRecord, by: AccountRecord, id: string, what: "confirm" | "reject" | "withdraw"): RiskProposal => {
    requireTeam(t);
    sweep(t);
    if (by.role !== "admin" && by.role !== "partner") bad(403, "firm_role_required", "只有管理员或合伙人可以确认风控");
    const s = st(t);
    const p = s.proposals.find((x) => x.id === id) ?? bad(404, "proposal_unknown", "没有这份提名");
    const pp = p as RiskProposal;
    if (pp.status !== "pending") bad(409, "proposal_closed", "这份提名已经处理过或已过期");
    const me = d.uidOf(by);
    if (what === "withdraw") {
      if (pp.proposed_by !== me) bad(403, "proposal_not_yours", "只有提名人可以撤回");
    } else if (pp.proposed_by === me) bad(403, "risk_confirm_self", "不能确认自己提的名：请另一位合伙人或管理员确认");
    else if (pp.uid === me) bad(403, "risk_confirm_target", "被提名的本人不能确认");
    if (what === "confirm") {
      // 提名之后情况可能变了：到确认这一刻再核一遍两个人的资格
      const proposer = active(t, pp.proposed_by);
      if (!proposer || (proposer.role !== "admin" && proposer.role !== "partner")) bad(409, "proposal_stale", "提名人已离开或不再是管理员、合伙人：请重新提名");
      if (pp.action === "appoint") {
        const x = active(t, pp.uid);
        if (!x || x.role === "admin") bad(409, "proposal_stale", "被提名的成员已离开、停用或改为管理员：请重新提名");
        s.risk.push({ uid: pp.uid, appointed_by: pp.proposed_by, confirmed_by: me, at: iso() });
      } else s.risk = s.risk.filter((r) => r.uid !== pp.uid);
      d.bump();
    }
    Object.assign(pp, { status: what === "confirm" ? "confirmed" : what === "reject" ? "rejected" : "withdrawn", decided_by: me, decided_at: iso() });
    if (what === "confirm")
      notify(t, [...withRole(t, "partner"), ...recipients(t), pp.uid], {
        kind: "risk_changed",
        level: "warn",
        title: pp.action === "appoint" ? `${nameOf(t, pp.uid)}成为本所风控` : `${nameOf(t, pp.uid)}不再是本所风控`,
        text: `${nameOf(t, pp.proposed_by)}提名，${nameOf(t, me)}确认。`,
        refs: { member: pp.uid, proposal_id: pp.id },
      });
    return pp;
  };

  // ─── 删除、解除保全的第二人确认 ───
  const requestConfirmation = (t: TenantRecord, by: { uid: string; device: string }, b: Record<string, unknown>): { confirmation: MatterConfirmation; duplicate: boolean } => {
    requireTeam(t);
    sweep(t);
    const owners = b.owners;
    if (b.action === RELEASE_ISOLATION || !(CONFIRM_ACTIONS as readonly unknown[]).includes(b.action) || typeof b.matter_id !== "string" || !GOV_MATTER_ID_RE.test(b.matter_id) || !(CONFIRM_REASONS as readonly unknown[]).includes(b.reason) || !Array.isArray(owners) || owners.length < 1 || owners.length > 50 || !owners.every((x) => typeof x === "string")) bad(400, "confirmation_invalid", "申请内容不合法：要写明动作、事项编号、原因与全部负责人");
    const own = [...new Set(owners as string[])];
    if (own.some((u) => !d.accountOfMember(t.tid, u))) bad(400, "owner_unknown", "负责人里有不是本所成员的编号");
    const action = b.action as ConfirmAction;
    const matterId = b.matter_id as string;
    const s = st(t);
    const usable = risk(t).filter((r) => r.uid !== by.uid && !own.includes(r.uid));
    if (!usable.length) {
      // 没有能确认的风控：同一事项一天提醒一次合伙人，先写盘（下面要抛错）
      if (!(d.now() - Date.parse(s.missing_noticed[matterId] ?? "1970-01-01T00:00:00Z") < DAY)) {
        for (const [k, v] of Object.entries(s.missing_noticed)) if (d.now() - Date.parse(v) > DAY) delete s.missing_noticed[k];
        s.missing_noticed[matterId] = iso();
        notify(t, [...withRole(t, "partner"), ...withRole(t, "admin")], { kind: "risk_missing", level: "warn", title: `有人要${ACTION_TEXT[action]}，但没有人能确认`, text: `${nameOf(t, by.uid)}提出${ACTION_TEXT[action]}。${risk(t).length ? "现有的风控就是发起人或这个事项的负责人，不能确认：请再任命一位。" : "本所还没有风控：请先任命。"}`, refs: { matter_id: matterId, member: by.uid } });
        d.persist();
      }
      bad(409, "risk_role_missing", risk(t).length ? "本所的风控就是你或这个事项的负责人，不能确认：请管理员再任命一位风控" : "本所还没有风控：请管理员与合伙人先任命一位，再提出申请");
    }
    // 负责人名单是申请人自己报的：别人先报的那份挡不住负责人另提一份，也不把两份名单并起来（并进去的风控就确认不了了）
    const sameOwners = (c: MatterConfirmation): boolean => c.owners.length === own.length && c.owners.every((u) => own.includes(u));
    const same = s.confirmations.find((c) => c.matter_id === matterId && c.action === action && !c.executed_at && (c.requested_by === by.uid || sameOwners(c)) && (c.status === "pending" || (c.status === "confirmed" && !!c.decided_by && !own.includes(c.decided_by))));
    if (same) {
      if (same.requested_by === by.uid) same.owners = [...new Set([...same.owners, ...own])];
      return { confirmation: same, duplicate: true };
    }
    const c: MatterConfirmation = { id: d.newId("mcf"), action, matter_id: matterId, owners: own, reason: b.reason as ConfirmReason, status: "pending", requested_by: by.uid, requested_at: iso(), requested_device: by.device, decided_by: null, decided_at: null, expires_at: iso(d.now() + CONFIRM_PENDING_MS) };
    s.confirmations.unshift(c);
    // 有界：先丢已了结的旧记录，待确认与有效的不丢
    if (s.confirmations.length > 500) s.confirmations = s.confirmations.filter((x, i) => i < 400 || x.status === "pending" || x.status === "confirmed" || executedKept(x));
    if (s.confirmations.length > 2000) bad(429, "confirmations_full", "待确认的申请太多：请先处理已有的");
    notify(t, usable.map((r) => r.uid), { kind: "confirm_requested", level: "warn", title: `${nameOf(t, by.uid)}申请${ACTION_TEXT[action]}，等你确认`, text: `请核对是哪个事项、为什么${action === "delete" ? "删除；确认后 14 天内可以删除，删除后找不回来" : "解除保全"}。14 天内不处理即失效。`, refs: { matter_id: matterId, confirmation_id: c.id, member: by.uid } });
    return { confirmation: c, duplicate: false };
  };
  const decideConfirmation = (t: TenantRecord, uid: string, id: string, what: "confirm" | "reject" | "withdraw", b: Record<string, unknown>): MatterConfirmation => {
    requireTeam(t);
    sweep(t);
    const s = st(t);
    const c = s.confirmations.find((x) => x.id === id) as MatterConfirmation;
    if (!c || !(isRisk(t, uid) || c.requested_by === uid || c.owners.includes(uid))) bad(404, "confirmation_unknown", "没有这份申请");
    if (what === "withdraw") {
      if (c.requested_by !== uid) bad(403, "confirmation_not_yours", "只有发起人可以撤回");
      if ((c.status !== "pending" && c.status !== "confirmed") || c.executed_at) bad(409, "confirmation_closed", "这份申请已经了结");
      // 中继可能在收到撤回之前已按这份确认删掉了：留一份确认时的事实，执行报告到了能还原
      if (c.status === "confirmed") (c as StoredConfirmation).was = { decided_by: c.decided_by!, decided_at: c.decided_at!, expires_at: c.expires_at };
    } else {
      if (c.requested_by === uid) bad(403, "confirm_self", "不能确认自己发起的申请：须由风控确认");
      if (c.owners.includes(uid)) bad(403, "confirm_owner", "你是这个事项的负责人，不能确认：请另一位风控确认");
      if (!isRisk(t, uid)) bad(403, "risk_role_required", "只有本所风控可以确认");
      if (c.status !== "pending") bad(409, "confirmation_closed", "这份申请已经处理过或已过期");
      if (what === "confirm" && b.checked !== true) bad(400, "confirmation_unchecked", "请先勾选“我已核对是哪个事项、为什么这样做”");
    }
    Object.assign(c, { status: what === "confirm" ? "confirmed" : what === "reject" ? "rejected" : "withdrawn", decided_by: uid, decided_at: iso(), ...(what === "confirm" ? { expires_at: iso(d.now() + CONFIRM_VALID_MS) } : {}) });
    d.bump();
    if (what !== "withdraw") notify(t, [c.requested_by, ...c.owners, ...recipients(t)].filter((u) => u !== uid), { kind: "confirm_decided", level: "info", title: `${ACTION_TEXT[c.action]}的申请${what === "confirm" ? "已确认" : "没有通过"}`, text: what === "confirm" ? `${nameOf(t, uid)}已确认，14 天内有效。` : `${nameOf(t, uid)}没有同意，事项保持原样。`, refs: { matter_id: c.matter_id, confirmation_id: c.id } });
    return c;
  };
  const rowOf = (c: MatterConfirmation): ConfirmedMatterAction => ({ id: c.id, action: c.action, matter_id: c.matter_id, requested_by: c.requested_by, owners: c.owners, confirmed_by: c.decided_by!, confirmed_at: c.decided_at!, expires_at: c.expires_at, ...(c.executed_at ? { executed_at: c.executed_at } : {}) });
  /** 已确认、没过期、没执行过、确认人仍在本所的记录（放行依据）。 */
  const confirmed = (t: TenantRecord): ConfirmedMatterAction[] =>
    view(t)
      .confirmations.filter((c) => c.status === "confirmed" && !c.executed_at && !!c.decided_by && Date.parse(c.expires_at) > d.now() && c.decided_by !== c.requested_by && !c.owners.includes(c.decided_by) && !!active(t, c.decided_by))
      .map(rowOf);
  /** 执行过的删除：执行后 180 天内都列（确认人后来离开也列——确认发生时他是风控，这是历史事实）。 */
  const executed = (t: TenantRecord): ConfirmedMatterAction[] => view(t).confirmations.filter((c) => c.status === "confirmed" && executedKept(c)).map(rowOf);

  /** 中继报告：这个事项已按这份确认删除。返回是否是第一次报。编号、事项、动作对不上的不认。 */
  const noteDeleted = (t: TenantRecord, e: RelayDeletedEvent): boolean => {
    const c = view(t).confirmations.find((x) => x.id === e.confirmation_id) as StoredConfirmation | undefined;
    if (!c || c.matter_id !== e.matter_id || c.action !== "delete" || c.executed_at || c.voided || !(c.status === "confirmed" || c.status === "expired" || (c.status === "withdrawn" && c.was))) return false;
    const was = c.status === "withdrawn" ? c.was! : { decided_by: c.decided_by, decided_at: c.decided_at, expires_at: c.expires_at };
    // 到期才过期的也认（中继当时是在有效期内删的，只是报告晚到）；从没确认过就过期的不认
    if (!was.decided_by || !was.decided_at || !(Date.parse(e.at) >= Date.parse(was.decided_at) - 10 * 60_000 && Date.parse(e.at) <= Date.parse(was.expires_at) + 10 * 60_000)) return false;
    Object.assign(c, was, { status: "confirmed", executed_at: new Date(Date.parse(e.at)).toISOString() });
    delete c.was;
    d.bump();
    return true;
  };

  // ─── 恢复份额的使用 ───
  const escrowUsed = (t: TenantRecord, by: { uid: string; device: string }, body: unknown): { duplicate: boolean; use: EscrowUse } => {
    if (!isEscrowUse(body) || Date.parse(body.at) > d.now() + 10 * 60_000) bad(400, "record_invalid", "上报内容不合法");
    const u = body as EscrowUse;
    const s = st(t);
    const prev = s.escrow_uses.find((x) => x.use_id === u.use_id);
    if (prev) {
      if (prev.device_id !== by.device || prev.matter_id !== u.matter_id) bad(409, "escrow_use_conflict", "这个编号已经报过另一次使用");
      return { duplicate: true, use: u };
    }
    if (s.escrow_uses.filter((x) => x.device_id === by.device && d.now() - Date.parse(x.received_at) < DAY).length >= ESCROW_PER_DAY) bad(429, "escrow_uses_full", "这台电脑今天上报得太多，请明天再试");
    s.escrow_uses.push({ ...u, at: new Date(Date.parse(u.at)).toISOString(), uid: by.uid, device_id: by.device, received_at: iso() });
    if (s.escrow_uses.length > 2000) s.escrow_uses.shift();
    const why = { device_lost: "电脑丢失或损坏", member_left: "原来的成员已离开", other: "其他" }[u.reason];
    notify(t, recipients(t), {
      kind: "escrow_used",
      level: "critical",
      title: "有人用恢复份额打开了一个事项",
      text: `${nameOf(t, by.uid)}在自己的电脑上用第 ${u.shares.join("、")} 份恢复份额打开了事项 …${u.matter_id.slice(-8)}，原因：${why}。请向他和这几份的保管人核实。`,
      refs: { member: by.uid, device_id: by.device, matter_id: u.matter_id },
    });
    return { duplicate: false, use: u };
  };

  // ─── 中软运营在中继上的动作：团队事项须管理员提出、风控确认 ───
  const requestRelayOp = (t: TenantRecord, by: AccountRecord, b: Record<string, unknown>): { request: RelayOpRequest; duplicate: boolean } => {
    requireTeam(t);
    sweep(t);
    if (by.role !== "admin") bad(403, "firm_role_required", "只有团队管理员可以提出");
    if ((b.what !== "reset" && b.what !== "restore") || typeof b.matter_id !== "string" || !GOV_MATTER_ID_RE.test(b.matter_id)) bad(400, "relay_op_invalid", "请填完整的事项编号（mat_ 开头），并选好要做什么");
    const me = d.uidOf(by);
    const what = b.what as RelayOpWhat;
    const matterId = b.matter_id as string;
    const usable = risk(t).filter((r) => r.uid !== me);
    if (!usable.length) bad(409, "risk_role_missing", "本所还没有风控：请管理员与合伙人先任命一位，再提出申请");
    const s = st(t);
    const same = s.relay_ops.find((x) => x.matter_id === matterId && x.what === what && (x.status === "pending" || (x.status === "confirmed" && !Object.keys(x.used).length)));
    if (same) return { request: same, duplicate: true };
    const x: RelayOpRequest = { id: d.newId("rop"), what, matter_id: matterId, status: "pending", requested_by: me, requested_at: iso(), decided_by: null, decided_at: null, expires_at: iso(d.now() + CONFIRM_PENDING_MS), used: {} };
    s.relay_ops.unshift(x);
    if (s.relay_ops.length > 200) s.relay_ops = s.relay_ops.filter((y, i) => i < 150 || y.status === "pending" || y.status === "confirmed");
    if (s.relay_ops.length > 1000) bad(429, "confirmations_full", "待确认的申请太多：请先处理已有的");
    notify(t, usable.map((r) => r.uid), { kind: "confirm_requested", level: "warn", title: `${by.name}请中软${WHAT_TEXT[what]}，等你确认`, text: `事项 …${matterId.slice(-8)}。你确认之后，中软运营才能动手；请先向管理员和事项负责人核实。14 天内不处理即作废。`, refs: { matter_id: matterId } });
    return { request: x, duplicate: false };
  };
  const decideRelayOp = (t: TenantRecord, uid: string, id: string, what: "confirm" | "reject" | "withdraw", b: Record<string, unknown>): RelayOpRequest => {
    requireTeam(t);
    sweep(t);
    const x = st(t).relay_ops.find((y) => y.id === id) as RelayOpRequest;
    const me = active(t, uid);
    if (!x || !me || !(me.role === "admin" || isRisk(t, uid))) bad(404, "confirmation_unknown", "没有这份申请");
    if (what === "withdraw") {
      if (x.requested_by !== uid) bad(403, "confirmation_not_yours", "只有发起人可以撤回");
      if ((x.status !== "pending" && x.status !== "confirmed") || Object.keys(x.used).length) bad(409, "confirmation_closed", "这份申请已经了结");
    } else {
      if (x.requested_by === uid) bad(403, "confirm_self", "不能确认自己发起的申请：须由风控确认");
      if (!isRisk(t, uid)) bad(403, "risk_role_required", "只有本所风控可以确认");
      if (x.status !== "pending") bad(409, "confirmation_closed", "这份申请已经处理过或已过期");
      if (what === "confirm" && b.checked !== true) bad(400, "confirmation_unchecked", "请先勾选“已核实”");
    }
    Object.assign(x, { status: what === "confirm" ? "confirmed" : what === "reject" ? "rejected" : "withdrawn", decided_by: uid, decided_at: iso(), ...(what === "confirm" ? { expires_at: iso(d.now() + CONFIRM_VALID_MS) } : {}) });
    if (what !== "withdraw") notify(t, [x.requested_by, ...recipients(t)].filter((u) => u !== uid), { kind: "confirm_decided", level: "info", title: `请中软${WHAT_TEXT[x.what]}的申请${what === "confirm" ? "已确认" : "没有通过"}`, text: what === "confirm" ? `${nameOf(t, uid)}已确认，14 天内有效。请把申请编号 ${x.id} 告诉中软运营。` : `${nameOf(t, uid)}没有同意。`, refs: { matter_id: x.matter_id } });
    return x;
  };
  /**
   * 中继问：运营此刻能不能做这个动作。团队事项须有没过期、没用过的确认，且确认人仍是风控、不是这个事项的控制成员或负责人；
   * 同一个 op_id 重复问（回复丢失后重试）照样放行、不再通知。放行即记“已用”，并通知本所。个人工作室不要第二人，但同样通知本人。
   */
  const authorizeRelayOp = (t: TenantRecord, q: RelayOpAsk): { request: RelayOpRequest | null; duplicate: boolean } => {
    sweep(t);
    const what = OP_WHAT[q.op];
    let request: RelayOpRequest | null = null;
    if (d.isTeam(t) && what) {
      const mine = view(t).relay_ops.filter((x) => x.matter_id === q.matter_id && x.what === what && x.status === "confirmed" && !!x.decided_by);
      const again = mine.find((x) => x.used[q.op]?.op_id === q.op_id);
      if (again) return { request: again, duplicate: true };
      const live = mine.filter((x) => !x.used[q.op] && isRisk(t, x.decided_by!) && x.decided_by !== x.requested_by);
      if (!live.length) bad(409, "relay_op_confirmation_required", "团队事项：须先由律所管理员在“风控与审计”里提出、风控确认，才能动手");
      request = live.find((x) => !q.not_by.includes(x.decided_by!)) ?? null;
      if (!request) bad(409, "relay_op_confirmer_is_owner", "确认人就是这个事项的负责人：请律所换一位风控确认");
      request!.used[q.op] = { op_id: q.op_id, at: iso(), operator: q.operator };
    }
    if (q.op === "matter_restored") {
      // 撤销删除：之前的删除确认全部作废（要再删须重新申请），也不再作为“已执行”列出
      for (const c of view(t).confirmations) {
        if (c.matter_id !== q.matter_id || c.action !== "delete" || c.status !== "confirmed") continue;
        delete c.executed_at;
        Object.assign(c, { status: "expired", expires_at: iso(), voided: true });
      }
      d.bump();
    }
    notify(t, d.isTeam(t) ? [...recipients(t), ...withRole(t, "admin"), ...(request ? [request.requested_by, request.decided_by!] : [])] : withRole(t, "admin"), {
      kind: "relay_op",
      level: "warn",
      title: `中软运营${OP_TEXT[q.op]}`,
      text: `${q.matter_id ? `事项 …${q.matter_id.slice(-8)}。` : ""}操作人 ${q.operator}${request ? `，依据：${nameOf(t, request.requested_by)}提出、${nameOf(t, request.decided_by!)}确认的申请 ${request.id}` : ""}。本所电脑上的内容不受影响。`,
      refs: q.matter_id ? { matter_id: q.matter_id } : {},
    });
    return { request, duplicate: false };
  };

  // ─── 律所开关、外部检索、知识库批准人：收紧即时，放宽要另一个人确认 ───
  const changeText = (t: TenantRecord, x: Pick<FirmChange, "kind" | "switch" | "anon" | "uid" | "must">): string =>
    x.kind === "switch_off"
      ? `关掉“${SWITCH_TEXT[x.switch!]}”`
      : x.kind === "search_open"
        ? `恢复事项 …${x.anon!.slice(-6)} 的外部检索`
        : x.kind === "kb_appoint"
          ? `指定${nameOf(t, x.uid!)}为本所知识库的批准人${x.must ? "（能定“必须”）" : ""}`
          : `让${nameOf(t, x.uid!)}能定“必须”`;
  /** 谁能确认：风控，或另一位管理员；策略类另加合伙人。提出人与被指定的本人都不行。 */
  const canDecide = (t: TenantRecord, uid: string, x: Pick<FirmChange, "kind" | "requested_by" | "uid">): boolean => {
    if (uid === x.requested_by || uid === x.uid) return false;
    const a = active(t, uid);
    if (!a) return false;
    const kb = x.kind === "kb_appoint" || x.kind === "kb_must";
    return isRisk(t, uid) || a.role === "admin" || (!kb && a.role === "partner");
  };
  const propose = (t: TenantRecord, by: string, x: Pick<FirmChange, "kind"> & Partial<Pick<FirmChange, "switch" | "anon" | "uid" | "must" | "licensed">>): { change: FirmChange; duplicate: boolean } => {
    const s = st(t);
    const same = s.changes.find((c) => c.status === "pending" && c.kind === x.kind && c.switch === x.switch && c.anon === x.anon && c.uid === x.uid);
    if (same) {
      if (x.kind === "kb_appoint" && same.must !== x.must) bad(409, "change_pending", "这个人已有一份待确认的提名：请先撤回再提");
      return { change: same, duplicate: true };
    }
    const usable = d.accountsOf(t).map((a) => d.uidOf(a)).filter((u) => canDecide(t, u, { kind: x.kind, requested_by: by, ...(x.uid ? { uid: x.uid } : {}) }));
    if (!usable.length) bad(409, "change_no_confirmer", "现在没有能确认的人：请先任命一位风控，或再设一位管理员");
    const c: FirmChange = { id: d.newId("fch"), ...x, status: "pending", requested_by: by, requested_at: iso(), decided_by: null, decided_at: null, expires_at: iso(d.now() + CONFIRM_PENDING_MS) };
    s.changes.unshift(c);
    if (s.changes.length > 400) s.changes = s.changes.filter((y, i) => i < 300 || y.status === "pending");
    if (s.changes.length > 2000) bad(429, "confirmations_full", "待确认的申请太多：请先处理已有的");
    notify(t, usable, { kind: "firm_change", level: "warn", title: `${nameOf(t, by)}提出${changeText(t, c)}，等你确认`, text: `${x.licensed ? `${nameOf(t, by)}声明此人是执业律师，请核对。` : "这是放宽，须由另一个人确认后才生效。"}14 天内不处理即作废。`, refs: { proposal_id: c.id } });
    return { change: c, duplicate: false };
  };
  const decideChange = (t: TenantRecord, uid: string, id: string, what: "confirm" | "reject" | "withdraw"): FirmChange => {
    requireTeam(t);
    sweep(t);
    const s = st(t);
    const me = active(t, uid);
    const c = s.changes.find((y) => y.id === id) as FirmChange;
    if (!c || !me || !(me.role === "admin" || me.role === "partner" || isRisk(t, uid) || c.requested_by === uid)) bad(404, "change_unknown", "没有这份申请");
    if (c.status !== "pending") bad(409, "change_closed", "这份申请已经处理过或已过期");
    if (what === "withdraw") {
      if (c.requested_by !== uid) bad(403, "change_not_yours", "只有提出人可以撤回");
    } else {
      if (c.requested_by === uid) bad(403, "confirm_self", "不能确认自己提出的：请风控或另一位管理员确认");
      if (c.uid === uid) bad(403, "confirm_target", "被指定的本人不能确认");
      if (!canDecide(t, uid, c)) bad(403, "confirm_role_required", c.kind === "kb_appoint" || c.kind === "kb_must" ? "只有本所风控或另一位管理员可以确认" : "只有本所风控、合伙人或另一位管理员可以确认");
    }
    if (what === "confirm") {
      // 提出之后情况可能变了：到确认这一刻再核一遍
      const p = active(t, c.requested_by);
      if (c.kind !== "search_open" && p?.role !== "admin") bad(409, "change_stale", "提出人已离开或不再是管理员：请重新提出");
      if (c.kind === "switch_off") s.switches[c.switch!] = { on: false, at: iso(), by: c.requested_by, confirmed_by: uid };
      else if (c.kind === "search_open") delete s.search_block[c.anon!];
      else {
        kbEligible(t, c.uid!, c.must === true);
        const cur = s.knowledge_approvers.find((x) => x.uid === c.uid && x.ended_at === null);
        if (c.kind === "kb_must") {
          if (!cur) bad(409, "change_stale", "他已经不是批准人：请重新提名");
          Object.assign(cur!, { ended_at: iso(), ended_why: "must_changed" });
        } else if (cur) bad(409, "change_stale", "他已经是批准人");
        s.knowledge_approvers.push({ uid: c.uid!, must: c.must === true, at: iso(), ended_at: null, proposed_by: c.requested_by, confirmed_by: uid, licensed: c.licensed ?? cur!.licensed });
        if (s.knowledge_approvers.length > 500) bad(429, "knowledge_approvers_full", "批准人记录太多：请联系中软客服");
      }
      d.bump();
    }
    Object.assign(c, { status: what === "confirm" ? "confirmed" : what === "reject" ? "rejected" : "withdrawn", decided_by: uid, decided_at: iso() });
    if (what !== "withdraw") notify(t, [c.requested_by, ...recipients(t), ...(c.uid && what === "confirm" ? [c.uid] : [])].filter((u) => u !== uid), { kind: "firm_change", level: "info", title: `${what === "confirm" ? "已确认" : "没有通过"}：${changeText(t, c)}`, text: what === "confirm" ? `${nameOf(t, c.requested_by)}提出，${nameOf(t, uid)}确认，现在生效。` : `${nameOf(t, uid)}没有同意。`, refs: { proposal_id: c.id } });
    return c;
  };
  const setSwitch = (t: TenantRecord, by: string, key: unknown, on: unknown): { applied: boolean; change: FirmChange | null } => {
    requireTeam(t);
    sweep(t);
    if (!(FIRM_SWITCHES as readonly unknown[]).includes(key) || typeof on !== "boolean") bad(400, "switch_invalid", "没有这个开关，或取值不合法");
    const k = key as FirmSwitchKey;
    const s = st(t);
    const now0 = s.switches[k]?.on === true;
    if (on) {
      // 重新打开 = 收回还没确认的“关掉”
      for (const c of s.changes) if (c.status === "pending" && c.kind === "switch_off" && c.switch === k) Object.assign(c, { status: "withdrawn", decided_by: by, decided_at: iso() });
      if (!now0) {
        s.switches[k] = { on: true, at: iso(), by, confirmed_by: null };
        d.bump();
        notify(t, [...recipients(t), ...withRole(t, "partner"), ...withRole(t, "admin")].filter((u) => u !== by), { kind: "firm_change", level: "info", title: `${nameOf(t, by)}打开了“${SWITCH_TEXT[k]}”`, text: "即时生效；本所电脑下次联网时更新。" });
      }
      return { applied: true, change: null };
    }
    if (!now0) return { applied: true, change: null };
    return { applied: false, change: propose(t, by, { kind: "switch_off", switch: k }).change };
  };
  const setSearchBlock = (t: TenantRecord, by: string, anon: string, blocked: boolean): { blocked: boolean; change: FirmChange | null; changed: boolean } => {
    sweep(t);
    const s = st(t);
    const on = !!s.search_block[anon];
    if (blocked) {
      for (const c of s.changes) if (c.status === "pending" && c.kind === "search_open" && c.anon === anon) Object.assign(c, { status: "withdrawn", decided_by: by, decided_at: iso() });
      if (on) return { blocked: true, change: null, changed: false };
      if (Object.keys(s.search_block).length >= 20_000) bad(429, "search_block_full", "关了外部检索的事项太多");
      s.search_block[anon] = { by, at: iso() };
      d.bump();
      return { blocked: true, change: null, changed: true };
    }
    if (!on) return { blocked: false, change: null, changed: false };
    // 个人工作室没有第二个人：本人自己恢复
    if (!d.isTeam(t)) {
      delete s.search_block[anon];
      d.bump();
      return { blocked: false, change: null, changed: true };
    }
    const r0 = propose(t, by, { kind: "search_open", anon });
    return { blocked: true, change: r0.change, changed: !r0.duplicate };
  };
  const kbEligible = (t: TenantRecord, uid: string, must: boolean): void => {
    const a = active(t, uid) ?? bad(404, "account_unknown", "本所没有这个在用的成员");
    const role = (a as AccountRecord).role as string;
    if (!KB_ROLES.includes(role)) bad(409, "kb_role_invalid", "批准人须是执业律师：助理和信息、财务人员不能被指定");
    if (must && role === "lawyer") bad(409, "kb_must_partner_only", "标为“必须”的规则只能由管理合伙人或其指定的合伙人批准：请选合伙人");
  };
  const proposeApprover = (t: TenantRecord, by: AccountRecord, b: Record<string, unknown>): { change: FirmChange; duplicate: boolean } => {
    requireTeam(t);
    sweep(t);
    if (by.role !== "admin") bad(403, "firm_role_required", "只有本所管理员可以提名批准人");
    const uid = String(b.uid ?? "");
    if (typeof b.must !== "boolean") bad(400, "kb_invalid", "请写明能不能定“必须”");
    kbEligible(t, uid, b.must as boolean);
    if (b.licensed !== true) bad(400, "kb_license_required", "请先勾选“此人是执业律师”");
    if (st(t).knowledge_approvers.some((x) => x.uid === uid && x.ended_at === null)) bad(409, "kb_already", "他已经是批准人");
    const me = d.uidOf(by);
    return propose(t, me, { kind: "kb_appoint", uid, must: b.must as boolean, licensed: { by: me, at: iso() } });
  };
  /** 改“必须”权限：给权限要确认，收回即时。历史按时段算，所以换一行，不改旧行。 */
  const setApproverMust = (t: TenantRecord, by: AccountRecord, uid: string, must: unknown): { applied: boolean; change: FirmChange | null } => {
    requireTeam(t);
    sweep(t);
    if (by.role !== "admin") bad(403, "firm_role_required", "只有本所管理员可以改批准人");
    const s = st(t);
    const cur = s.knowledge_approvers.find((x) => x.uid === uid && x.ended_at === null) ?? bad(404, "kb_unknown", "他不是批准人");
    const x = cur as StoredApprover;
    if (typeof must !== "boolean") bad(400, "kb_invalid", "请写明能不能定“必须”");
    if (x.must === must) return { applied: true, change: null };
    if (must) {
      kbEligible(t, uid, true);
      return { applied: false, change: propose(t, d.uidOf(by), { kind: "kb_must", uid, must: true }).change };
    }
    Object.assign(x, { ended_at: iso(), ended_why: "must_changed" });
    s.knowledge_approvers.push({ uid, must: false, at: iso(), ended_at: null, proposed_by: x.proposed_by, confirmed_by: x.confirmed_by, licensed: x.licensed });
    d.bump();
    return { applied: true, change: null };
  };
  const endApprover = (t: TenantRecord, by: AccountRecord, uid: string): StoredApprover => {
    requireTeam(t);
    sweep(t);
    if (by.role !== "admin") bad(403, "firm_role_required", "只有本所管理员可以停任批准人");
    const s = st(t);
    const x = (s.knowledge_approvers.find((y) => y.uid === uid && y.ended_at === null) ?? bad(404, "kb_unknown", "他不是批准人")) as StoredApprover;
    Object.assign(x, { ended_at: iso(), ended_why: "removed" });
    for (const c of s.changes) if (c.status === "pending" && c.kind === "kb_must" && c.uid === uid) Object.assign(c, { status: "withdrawn", decided_by: d.uidOf(by), decided_at: iso() });
    d.bump();
    notify(t, [uid, ...recipients(t)].filter((u) => u !== d.uidOf(by)), { kind: "firm_change", level: "info", title: `${nameOf(t, uid)}不再是本所知识库的批准人`, text: `${by.name}操作，即时生效。他在任时批准过的内容仍然有效。`, refs: { member: uid } });
    return x;
  };

  // ─── 事项隔离（04 §6.5）、期限单人确认（§13 第 11b 项）：只有风控能设 ───
  const requireRisk = (t: TenantRecord, uid: string, what: string): void => {
    requireTeam(t);
    sweep(t);
    if (!isRisk(t, uid)) bad(403, "risk_role_required", `只有本所风控可以${what}`);
  };
  const ISOLATION_ITEMS_MAX = 500;
  /** 设名单或改名单。整批要么全收、要么一条不收；改名单等于重设，以前的撤销作废。返回每个有变化的事项：加了谁、去了谁。 */
  const setIsolations = (t: TenantRecord, uid: string, raw: unknown): { changes: { matter_id: string; created: boolean; added: string[]; removed: string[] }[]; unchanged: number } => {
    requireRisk(t, uid, "设隔离");
    const items = (raw as { items?: unknown } | null)?.items;
    if (!Array.isArray(items) || items.length < 1 || items.length > ISOLATION_ITEMS_MAX) bad(400, "isolation_invalid", `一次填 1–${ISOLATION_ITEMS_MAX} 个事项`);
    const seen = new Set<string>();
    const rows = (items as unknown[]).map((x, i) => {
      const no = `第 ${i + 1} 条：`;
      const o = x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
      if (Object.keys(o).some((k) => k !== "matter_id" && k !== "allowed") || typeof o.matter_id !== "string" || !GOV_MATTER_ID_RE.test(o.matter_id)) bad(400, "isolation_invalid", `${no}事项编号不对，要完整的 mat_ 开头的编号`);
      if (seen.has(o.matter_id as string)) bad(400, "isolation_invalid", `${no}这个事项在前面已经有一条`);
      seen.add(o.matter_id as string);
      if (!Array.isArray(o.allowed) || o.allowed.length < 1 || o.allowed.length > 500 || !o.allowed.every((u) => typeof u === "string")) bad(400, "isolation_invalid", `${no}名单至少 1 人、至多 500 人`);
      const allowed = [...new Set(o.allowed as string[])];
      if (allowed.some((u) => !active(t, u))) bad(400, "isolation_member_unknown", `${no}名单里有不是本所在用成员的人`);
      return { matter_id: o.matter_id as string, allowed };
    });
    if (rows.reduce((n, r0) => n + r0.allowed.length, 0) > 5000) bad(400, "isolation_invalid", "一次填的人次太多（至多 5,000）：请分几次导入");
    const s = st(t);
    // 往在用的隔离里加到“全所都在”等于一个人撤销隔离：要走撤销（负责人提出、风控确认）
    const everyone = d.accountsOf(t).filter((a) => d.memberActive(a)).map((a) => d.uidOf(a));
    for (const r0 of rows) {
      const cur = s.isolations.find((x) => x.matter_id === r0.matter_id && !x.release);
      if (cur && everyone.length > 1 && everyone.every((u) => r0.allowed.includes(u)) && r0.allowed.some((u) => !cur.allowed.includes(u))) bad(409, "isolation_everyone", "名单里已经是全所的人，等于撤销隔离：请由事项负责人申请撤销，再由风控确认");
    }
    const changes: { matter_id: string; created: boolean; added: string[]; removed: string[] }[] = [];
    for (const r0 of rows) {
      const cur = s.isolations.find((x) => x.matter_id === r0.matter_id);
      const added = r0.allowed.filter((u) => !cur?.allowed.includes(u));
      const removed = (cur?.allowed ?? []).filter((u) => !r0.allowed.includes(u));
      if (cur && !cur.release && !added.length && !removed.length) continue;
      const next: MatterIsolation = { matter_id: r0.matter_id, allowed: r0.allowed, at: iso(), by: uid, release: null };
      if (cur) Object.assign(cur, next);
      else s.isolations.push(next);
      // 针对旧名单提出的撤销不再算
      for (const x of s.isolation_releases) if (x.status === "pending" && x.matter_id === r0.matter_id) Object.assign(x, { status: "withdrawn", decided_by: uid, decided_at: iso() });
      changes.push({ matter_id: r0.matter_id, created: !cur || !!cur.release, added, removed });
    }
    if (s.isolations.length > 20_000) bad(429, "isolations_full", "设了隔离的事项太多：请联系中软客服");
    if (changes.length) {
      d.bump();
      const one = changes.length === 1 ? changes[0]! : null;
      notify(t, [...withRole(t, "partner"), ...recipients(t)].filter((u) => u !== uid), {
        kind: "firm_change",
        // 往已有的隔离里加人是放宽，且一个人就能做：写明加了谁，提到醒目
        level: changes.some((x) => !x.created && x.added.length) ? "critical" : "info",
        title: one ? `${nameOf(t, uid)}${one.created ? "给一个事项设了隔离" : "改了一个事项的隔离名单"}` : `${nameOf(t, uid)}设了 ${changes.length} 个事项的隔离名单`,
        text: one ? `事项 …${one.matter_id.slice(-8)}，名单 ${rows.find((x) => x.matter_id === one.matter_id)!.allowed.length} 人${!one.created && one.added.length ? `，这次新加了${one.added.map((u) => nameOf(t, u)).join("、")}，他们现在能看到这个事项` : ""}。名单外的人不能再看到和同步这个事项。` : "名单外的人不能再看到和同步这些事项。明细见“风控与审计 → 隔离”。",
        refs: one ? { matter_id: one.matter_id } : {},
      });
    }
    return { changes, unchanged: rows.length - changes.length };
  };
  const isolated = (t: TenantRecord, matterId: string): MatterIsolation | null => view(t).isolations.find((x) => x.matter_id === matterId && !x.release) ?? null;
  /** 负责人申请撤销隔离。提出人须在自己申报的负责人里；是不是真的负责人由有成员链的电脑与中继再核。 */
  const requestRelease = (t: TenantRecord, by: { uid: string; device: string }, b: Record<string, unknown>): { release: IsolationRelease; duplicate: boolean } => {
    requireTeam(t);
    sweep(t);
    const owners = b.owners;
    if (typeof b.matter_id !== "string" || !GOV_MATTER_ID_RE.test(b.matter_id) || !(b.reason === undefined || (CONFIRM_REASONS as readonly unknown[]).includes(b.reason)) || !Array.isArray(owners) || owners.length < 1 || owners.length > 50 || !owners.every((x) => typeof x === "string")) bad(400, "confirmation_invalid", "申请内容不合法：要写明事项编号和负责人");
    const own = [...new Set(owners as string[])];
    if (own.some((u) => !d.accountOfMember(t.tid, u))) bad(400, "owner_unknown", "负责人里有不是本所成员的编号");
    if (!own.includes(by.uid)) bad(403, "matter_owner_required", "只有这个事项的负责人可以申请撤销隔离");
    const matterId = b.matter_id as string;
    if (!isolated(t, matterId)) bad(409, "not_isolated", "这个事项没有设隔离");
    const s = st(t);
    const same = s.isolation_releases.find((x) => x.status === "pending" && x.matter_id === matterId);
    if (same) {
      same.owners = [...new Set([...same.owners, ...own])];
      return { release: same, duplicate: true };
    }
    const usable = risk(t).filter((x) => x.uid !== by.uid && !own.includes(x.uid));
    if (!usable.length) bad(409, "risk_role_missing", risk(t).length ? "本所的风控就是你或这个事项的负责人，不能确认：请管理员再任命一位风控" : "本所还没有风控：请管理员与合伙人先任命一位，再提出申请");
    const x: IsolationRelease = { id: d.newId("mcf"), action: RELEASE_ISOLATION, matter_id: matterId, owners: own, reason: (b.reason as ConfirmReason | undefined) ?? "other", status: "pending", requested_by: by.uid, requested_at: iso(), requested_device: by.device, decided_by: null, decided_at: null, expires_at: iso(d.now() + CONFIRM_PENDING_MS) };
    s.isolation_releases.unshift(x);
    if (s.isolation_releases.length > 500) s.isolation_releases = s.isolation_releases.filter((y, i) => i < 400 || y.status === "pending");
    if (s.isolation_releases.length > 2000) bad(429, "confirmations_full", "待确认的申请太多：请先处理已有的");
    notify(t, usable.map((y) => y.uid), { kind: "firm_change", level: "warn", title: `${nameOf(t, by.uid)}申请撤销一个事项的隔离，等你确认`, text: `事项 …${matterId.slice(-8)}。确认后，名单外的成员又能看到和同步它。14 天内不处理即失效。`, refs: { matter_id: matterId, confirmation_id: x.id, member: by.uid } });
    return { release: x, duplicate: false };
  };
  const decideRelease = (t: TenantRecord, uid: string, id: string, what: "confirm" | "reject" | "withdraw", b: Record<string, unknown>): IsolationRelease => {
    requireTeam(t);
    sweep(t);
    const s = st(t);
    const x = s.isolation_releases.find((y) => y.id === id) as IsolationRelease;
    if (!x || !(isRisk(t, uid) || x.requested_by === uid || x.owners.includes(uid))) bad(404, "confirmation_unknown", "没有这份申请");
    if (what === "withdraw") {
      if (x.requested_by !== uid) bad(403, "confirmation_not_yours", "只有发起人可以撤回");
    } else {
      if (x.requested_by === uid) bad(403, "confirm_self", "不能确认自己发起的申请：须由风控确认");
      if (x.owners.includes(uid)) bad(403, "confirm_owner", "你是这个事项的负责人，不能确认：请另一位风控确认");
      if (!isRisk(t, uid)) bad(403, "risk_role_required", "只有本所风控可以确认");
    }
    if (x.status !== "pending") bad(409, "confirmation_closed", "这份申请已经处理过或已过期");
    if (what === "confirm") {
      if (b.checked !== true) bad(400, "confirmation_unchecked", "请先勾选“我已核对是哪个事项、为什么这样做”");
      const i = isolated(t, x.matter_id) ?? bad(409, "not_isolated", "这个事项没有设隔离");
      if (!active(t, x.requested_by)) bad(409, "change_stale", "提出人已离开：请现在的负责人重新提出");
      (i as MatterIsolation).release = { requested_by: x.requested_by, confirmed_by: uid, at: iso() };
      d.bump();
    }
    Object.assign(x, { status: what === "confirm" ? "confirmed" : what === "reject" ? "rejected" : "withdrawn", decided_by: uid, decided_at: iso() });
    if (what !== "withdraw") notify(t, [x.requested_by, ...x.owners, ...recipients(t), ...(what === "confirm" ? withRole(t, "partner") : [])].filter((u) => u !== uid), { kind: "firm_change", level: "info", title: what === "confirm" ? "一个事项的隔离已撤销" : "撤销隔离的申请没有通过", text: `事项 …${x.matter_id.slice(-8)}。${nameOf(t, x.requested_by)}提出，${nameOf(t, uid)}${what === "confirm" ? "确认。成员又可以看到和同步它。" : "没有同意，隔离保持不变。"}`, refs: { matter_id: x.matter_id } });
    return x;
  };
  /** 整组替换：哪几类事项的普通关键期限一个人确认即可。 */
  const setSingleConfirm = (t: TenantRecord, uid: string, types: unknown): { added: DeadlineMatterType[]; removed: DeadlineMatterType[] } => {
    requireRisk(t, uid, "改期限的确认人数");
    if (!Array.isArray(types) || new Set(types).size !== types.length || !types.every((x) => (DEADLINE_TYPES as readonly unknown[]).includes(x))) bad(400, "single_confirm_invalid", "事项类型只能是诉讼、仲裁、劳动仲裁");
    const want = types as DeadlineMatterType[];
    const s = st(t);
    const had = s.single_confirm.map((x) => x.type);
    const added = want.filter((x) => !had.includes(x));
    const removed = had.filter((x) => !want.includes(x));
    if (!added.length && !removed.length) return { added, removed };
    // 没动的那几类保留原来是谁、什么时候放宽的
    s.single_confirm = DEADLINE_TYPES.filter((x) => want.includes(x)).map((type) => s.single_confirm.find((y) => y.type === type) ?? { type, at: iso(), by: uid });
    d.bump();
    notify(t, withRole(t, "partner").filter((u) => u !== uid), { kind: "firm_change", level: "warn", title: `${nameOf(t, uid)}改了关键期限的确认人数`, text: `${want.length ? `${s.single_confirm.map((x) => DEADLINE_TEXT[x.type]).join("、")}的普通关键期限，现在一个人确认即可。` : "所有关键期限都要两个人确认。"}上诉期、不服劳动仲裁裁决的起诉期限和申请撤销仲裁裁决的期限始终要两个人。` });
    return { added, removed };
  };

  // ─── 电脑上报的计数、删除本机密钥包裹 ───
  const noteCounts = (t: TenantRecord, by: { uid: string; device: string }, c: DeviceCounts): void => {
    const s = st(t);
    const was = s.device_counts[by.device];
    s.device_counts[by.device] = { ...c, uid: by.uid, at: iso() };
    if (c.unlisted_devices > 0 && !(was && was.unlisted_devices >= c.unlisted_devices)) notify(t, recipients(t), { kind: "device_added", level: "warn", title: "有电脑不在本所名单里", text: `${nameOf(t, by.uid)}的电脑收到过 ${c.unlisted_devices} 台不在本所名单里的电脑发来的内容。没有给它们密钥，请核实来历。`, refs: { member: by.uid, device_id: by.device } });
    if (c.shared_folder_sync && s.switches.no_shared_folder_sync?.on && !was?.shared_folder_sync) notify(t, recipients(t), { kind: "firm_change", level: "warn", title: "有电脑还配置着共享文件夹同步", text: `本所已不允许团队事项走共享文件夹。${nameOf(t, by.uid)}的电脑上仍有这项配置，请让他去掉。`, refs: { member: by.uid, device_id: by.device } });
  };
  /**
   * 全所合计：个人事项按人取各台电脑里最多的那个数再相加（同一个人的几台电脑互相同步，加起来会重复）；只算在册的电脑与在用的成员。
   * 只给合计与“多少人报过”，不给到人。
   */
  const countsOf = (t: TenantRecord): { personal_matters: number | null; reported_members: number; members: number; shared_folder_devices: number; unlisted_devices: number; as_of: string | null } => {
    const per = new Map<string, number>();
    let shared = 0;
    let unlisted = 0;
    let at: string | null = null;
    for (const [dev, c] of Object.entries(view(t).device_counts)) {
      const rec = t.devices.get(dev);
      if (!rec || rec.revoked_at || !active(t, c.uid)) continue;
      per.set(c.uid, Math.max(per.get(c.uid) ?? 0, c.personal_matters));
      if (c.shared_folder_sync) shared += 1;
      unlisted = Math.max(unlisted, c.unlisted_devices);
      if (!at || c.at > at) at = c.at;
    }
    return { personal_matters: per.size ? [...per.values()].reduce((a, b) => a + b, 0) : null, reported_members: per.size, members: d.accountsOf(t).filter((a) => d.memberActive(a)).length, shared_folder_devices: shared, unlisted_devices: unlisted, as_of: at };
  };
  /** 这台电脑要不要删本机的团队事项密钥包裹：只看它的成员是不是被团队停用、移出或自己退出（平台停用的不算：欠费、风控不该毁掉律师的密钥）。 */
  const keyWipeFor = (t: TenantRecord, uid: string, deviceId: string): KeyWipeBody["wipe"] => {
    const a = d.accountOfMember(t.tid, uid);
    const gone = t.departed?.[uid];
    if (!a || !gone || d.memberActive(a) || a.disabled_by !== "team") return null;
    return { id: `kwp_${sha256Hex(`${t.tid}\u0000${deviceId}\u0000${gone.at}`).slice(0, 16)}`, scope: "team_matters", reason: gone.reason, since: gone.at };
  };
  /** 被团队停用、移出的人的每台电脑：删了没有、什么时候回执的。没有回执的（关机、断网、丢了）排在前面，按还没删对待。 */
  const keyWipesOf = (t: TenantRecord): { device_id: string; uid: string; since: string; done_at: string | null; removed: number | null }[] => {
    const done = view(t).key_wipes;
    const out: { device_id: string; uid: string; since: string; done_at: string | null; removed: number | null }[] = [];
    for (const [dev, rec] of t.devices) {
      const w = keyWipeFor(t, rec.cert.memberId, dev);
      if (!w) continue;
      const r = done[dev]?.id === w.id ? done[dev]! : null;
      out.push({ device_id: dev, uid: rec.cert.memberId, since: w.since, done_at: r?.at ?? null, removed: r?.removed ?? null });
    }
    return out.sort((a, b) => (a.done_at ? 1 : 0) - (b.done_at ? 1 : 0) || (a.since < b.since ? 1 : -1)).slice(0, 200);
  };
  const keyWipeDone = (t: TenantRecord, uid: string, deviceId: string, b: Record<string, unknown>): { duplicate: boolean; removed: number } => {
    const w = keyWipeFor(t, uid, deviceId);
    if (!w || b.id !== w.id || !(Number.isSafeInteger(b.removed) && (b.removed as number) >= 0 && (b.removed as number) <= 1_000_000)) bad(409, "key_wipe_unknown", "没有这条指令，或它已撤回");
    const s = st(t);
    if (s.key_wipes[deviceId]?.id === w!.id) return { duplicate: true, removed: s.key_wipes[deviceId]!.removed };
    s.key_wipes[deviceId] = { id: w!.id, at: iso(), removed: b.removed as number };
    return { duplicate: false, removed: b.removed as number };
  };

  // ─── 批量移出 ───
  const removalDays = new Map<string, { day: string; events: number; notices: number }>();
  const removalQuota = (tid: string, dev: string): { day: string; events: number; notices: number } => {
    const day = iso().slice(0, 10);
    const k = `${tid}|${dev}`;
    const x = removalDays.get(k);
    if (x?.day === day) return x;
    for (const [y, v] of removalDays) if (v.day !== day) removalDays.delete(y);
    const n = { day, events: 0, notices: 0 };
    removalDays.set(k, n);
    return n;
  };
  const reportRemovals = (t: TenantRecord, dev: string, body: unknown): { accepted: number; duplicate: number } => {
    requireTeam(t);
    const evs = (body as { events?: unknown } | null)?.events;
    if (!Array.isArray(evs) || evs.length < 1 || evs.length > 200 || !evs.every((e) => isRemovalEvent(e) && Date.parse(e.at) <= d.now() + 10 * 60_000)) bad(400, "record_invalid", "上报内容不合法");
    const list = evs as RemovalEvent[];
    if (list.some((e) => !d.accountOfMember(t.tid, e.removed))) bad(400, "member_unknown", "被移出的不是本所成员");
    const s = st(t);
    const quota = removalQuota(t.tid, dev);
    if (quota.events + list.length > REMOVALS_PER_DAY || (Object.keys(s.removals).length >= REMOVAL_MATTERS_MAX && list.some((e) => !s.removals[e.matter_id]))) bad(429, "removals_full", "这台电脑今天报得太多，请明天再试");
    quota.events += list.length;
    let accepted = 0;
    const fresh = new Map<string, Set<string>>();
    for (const e of list) {
      const have = (s.removals[e.matter_id] ??= []);
      if (have.some((x) => x.event_id === e.event_id)) continue;
      have.push({ event_id: e.event_id, matter_id: e.matter_id, removed: e.removed, at: new Date(Date.parse(e.at)).toISOString(), lamport: e.lamport, remaining: e.remaining });
      (fresh.get(e.matter_id) ?? fresh.set(e.matter_id, new Set()).get(e.matter_id)!).add(e.event_id);
      accepted += 1;
    }
    for (const [mid, ids] of fresh) {
      const a = removalAlert(s.removals[mid]!, ids);
      if (!a) continue;
      quota.notices += 1;
      if (quota.notices > REMOVAL_NOTICES_PER_DAY) continue;
      if (quota.notices === REMOVAL_NOTICES_PER_DAY) {
        notify(t, recipients(t), { kind: "members_removed", level: "critical", title: "一台电脑今天报来的批量移出太多，后面的不再逐条通知", text: `电脑${tailOf(dev)}今天已经引出 ${REMOVAL_NOTICES_PER_DAY} 条批量移出通知。全部记录仍在“风控与隔离”里；请核实是不是交接，不是的先停用这台电脑。`, refs: { device_id: dev } });
        continue;
      }
      notify(t, recipients(t), {
        kind: "members_removed",
        level: "critical",
        title: a.reason === "alone" ? "一个团队事项移出成员后只剩一个人" : `一个团队事项一天内移出了 ${a.members.length} 个人`,
        text: `被移出的是${a.members.map((u) => nameOf(t, u)).join("、")}，现在在册 ${a.remaining} 人。${risk(t).length ? "他们的电脑上已看不到这个事项；AI 工作文件封存着，风控允许后才清除。" : "他们的电脑上已看不到这个事项；本所还没有风控，AI 工作文件不封存，下次联网就清除。"}请向负责人核实。`,
        refs: { matter_id: mid },
      });
    }
    const floor = d.now() - REMOVAL_KEEP_MS;
    for (const [mid, l] of Object.entries(s.removals)) {
      // 每人最近的几条一直留着：电脑上的文件可能封存很久，风控要能随时允许清除（同一次移出，几台电脑各报一条）
      const tail = new Set([...new Set(l.map((e) => e.removed))].flatMap((u) => l.filter((e) => e.removed === u).slice(-20)));
      const keep = l.filter((e) => Date.parse(e.at) >= floor || tail.has(e)).slice(-500);
      if (keep.length) s.removals[mid] = keep;
      else if (!fresh.has(mid)) delete s.removals[mid];
    }
    return { accepted, duplicate: list.length - accepted };
  };

  const removalIds = (g: GovernanceState, mid: string, uid: string): string[] => (g.removals[mid] ?? []).filter((e) => e.removed === uid).map((e) => e.event_id);
  /** 已报来的移出全都在允许的范围里才算允许过：之后又报来一条，就显示为未允许。 */
  const permitFor = (g: GovernanceState, mid: string, uid: string): ErasePermit | null => {
    const x = g.erase_removed.find((y) => y.matter_id === mid && y.uid === uid);
    return x && removalIds(g, mid, uid).every((id) => x.events.includes(id)) ? x : null;
  };
  /** 每人在每个事项上最近一次被移出（同一事项按 lamport 取最大），新的在前。 */
  const removalsOf = (t: TenantRecord): { matter_id: string; uid: string; at: string; remaining: number; permit: ErasePermit | null }[] => {
    const g = view(t);
    return Object.values(g.removals)
      .flatMap((l) => [...lastRemovals(l).values()])
      .map((e) => ({ matter_id: e.matter_id, uid: e.removed, at: e.at, remaining: e.remaining, permit: permitFor(g, e.matter_id, e.removed) }))
      .sort((a, b) => (a.at < b.at ? 1 : -1));
  };
  const allowErase = (t: TenantRecord, uid: string, b: unknown): { permit: ErasePermit; created: boolean } => {
    requireRisk(t, uid, "允许清除");
    const x = (b ?? {}) as { matter_id?: unknown; uid?: unknown };
    if (Object.keys(x).some((k) => k !== "matter_id" && k !== "uid") || typeof x.matter_id !== "string" || !GOV_MATTER_ID_RE.test(x.matter_id) || typeof x.uid !== "string") bad(400, "erase_invalid", "须写明事项编号和成员");
    if (x.uid === uid) bad(403, "confirm_self", "被移出的是你本人：请另一位风控来办");
    const ev = lastRemovals(view(t).removals[x.matter_id as string] ?? []).get(x.uid as string);
    if (!ev) bad(409, "removal_not_reported", "还没有收到他被移出这个事项的记录");
    const s = st(t);
    const had = permitFor(s, ev!.matter_id, ev!.removed);
    if (had) return { permit: had, created: false };
    const old = s.erase_removed.find((y) => y.matter_id === ev!.matter_id && y.uid === ev!.removed);
    if (s.erase_removed.length >= 20_000) bad(429, "erase_full", "允许清除的记录太多");
    const permit: ErasePermit = { matter_id: ev!.matter_id, uid: ev!.removed, events: [...new Set([...(old?.events ?? []), ...removalIds(s, ev!.matter_id, ev!.removed)])].slice(-500), by: uid, at: iso() };
    s.erase_removed = [...s.erase_removed.filter((y) => y !== old), permit];
    d.bump();
    return { permit, created: true };
  };

  // ─── 目录方面的两种上报（04 §9.3 第 8 项） ───
  const tailOf = (device: string): string => `尾号 ${device.slice(-6)}`;
  const deviceText = (t: TenantRecord, device: string): string => {
    const u = d.deviceOwner(t, device);
    return u ? `${nameOf(t, u)}名下的电脑（${tailOf(device)}）` : `一台不在本所名单里的电脑（${tailOf(device)}）`;
  };
  const parseBatch = <T extends object>(list: unknown, ok: (x: unknown) => x is T, times: (x: T) => string[]): T[] => {
    if (!Array.isArray(list) || list.length < 1 || list.length > 200 || !list.every((e) => ok(e) && times(e).every((y) => Date.parse(y) <= d.now() + 10 * 60_000))) bad(400, "record_invalid", "上报内容不合法");
    return list as T[];
  };
  /** 待定的成员改动因作者电脑后来进了目录而生效。同一台作者电脑一天内只有一条通知，后来的并进去、重新标为未读。 */
  const reportLate = (t: TenantRecord, body: unknown): { accepted: number; duplicate: number; devices: string[] } => {
    requireTeam(t);
    const list = parseBatch((body as { events?: unknown } | null)?.events, isLateEvent, (e) => [e.received_at, e.effective_at]);
    const s = st(t);
    const seen = new Set(s.late_events.map((e) => e.event_id));
    const devices = new Set<string>();
    let accepted = 0;
    for (const e of list) {
      if (seen.has(e.event_id)) continue;
      seen.add(e.event_id);
      s.late_events.push({ ...e, reported_at: iso() });
      devices.add(e.author_device);
      accepted += 1;
    }
    const day = iso(d.now() - DAY);
    for (const dev of devices) {
      const open = s.notices.find((n) => n.kind === "late_events" && n.refs.device_id === dev && n.at > day);
      const all = s.late_events.filter((e) => e.author_device === dev && Date.parse(e.reported_at) >= (open ? Date.parse(open.at) : d.now()) - 5000);
      const who = d.deviceOwner(t, dev);
      const text = `${deviceText(t, dev)}，影响 ${new Set(all.map((e) => e.matter_id)).size} 个事项、${all.length} 条成员改动。这些改动写在这台电脑登记之前，请向${who ? "本人" : "负责人"}核实。`;
      if (open) Object.assign(open, { text, read: {} });
      else notify(t, recipients(t), { kind: "late_events", level: "warn", title: "一台后登记的电脑，之前写的成员改动现在生效了", text, refs: { device_id: dev } });
    }
    const floor = iso(d.now() - REMOVAL_KEEP_MS);
    s.late_events = s.late_events.filter((e) => e.reported_at >= floor).slice(-5000);
    return { accepted, duplicate: list.length - accepted, devices: [...devices] };
  };
  /** 两台电脑手里同一版本的本所设备目录不一样。两边各报一次时 mine/theirs 互换，算同一件事。 */
  const reportDirectoryConflicts = (t: TenantRecord, dev: string, body: unknown): { accepted: number; duplicate: number; fresh: GovernanceState["directory_conflicts"] } => {
    requireTeam(t);
    const list = parseBatch((body as { conflicts?: unknown } | null)?.conflicts, isDirectoryConflict, (e) => [e.seen_at]);
    const s = st(t);
    const key = (e: DirectoryConflict) => `${e.version} ${[e.mine, e.theirs].sort().join(" ")}`;
    const seen = new Set(s.directory_conflicts.map(key));
    const cur = d.directoryStamp(t);
    const fresh: GovernanceState["directory_conflicts"] = [];
    for (const e of list) {
      if (seen.has(key(e))) continue;
      seen.add(key(e));
      const cloud = cur.version !== e.version ? "unknown" : cur.digest === e.mine ? "mine" : cur.digest === e.theirs ? "theirs" : "neither";
      const row = { ...e, reporter: dev, reported_at: iso(), cloud } as const;
      s.directory_conflicts.push(row);
      fresh.push(row);
      const [me, peer] = [deviceText(t, dev), deviceText(t, e.peer_device)];
      const verdict = { mine: `与云端现在的目录对得上的是前一台，${peer}收到的不一样。`, theirs: `${me}收到的与云端现在的目录不一样。`, neither: "两台收到的都与云端现在的目录不一样。", unknown: `云端现在是第 ${cur.version} 版，没法再核对这一版。` }[cloud];
      notify(t, recipients(t), { kind: "directory_conflict", level: "critical", title: "两台电脑收到的本所设备目录不一样", text: `第 ${e.version} 版目录：${me}与${peer}收到的内容不同。${verdict}问题查清之前，先不要在这两台电脑上往团队事项里加人，并联系中软运营。`, refs: { device_id: e.peer_device } });
    }
    s.directory_conflicts = s.directory_conflicts.slice(-500);
    return { accepted: fresh.length, duplicate: list.length - fresh.length, fresh };
  };

  // ─── 设备 ───
  const deviceAdded = (t: TenantRecord, o: { deviceId: string; uid: string; issuer: string; how?: string | null }): void => {
    d.bump();
    const owner = nameOf(t, o.uid);
    notify(t, d.isTeam(t) ? [...recipients(t), o.uid] : [o.uid], {
      kind: "device_added",
      level: "info",
      title: `${owner}名下新登记了一台电脑`,
      text: `${o.issuer === "firm_root" ? "由本所签发证书，登记后可以收到他所在团队事项的密钥。" : "由账号直接登记，还收不到团队共享事项。"}${o.how ? `核对方式：${o.how}。` : ""}不是${owner}本人的电脑，请本人点“这不是我的电脑”，或由管理员移除。`,
      refs: { member: o.uid, device_id: o.deviceId },
    });
  };
  const receipt = (t: TenantRecord, uid: string, from: string, deviceId: string, answer: unknown): { answer: "mine" | "not_mine"; first: boolean } => {
    if (answer !== "mine" && answer !== "not_mine") bad(400, "receipt_invalid", "请回答“是我的”或“这不是我的电脑”");
    const s = st(t);
    const prev = s.receipts[deviceId];
    if (prev?.answer === answer) return { answer: answer as "mine" | "not_mine", first: false };
    if (prev?.answer === "not_mine") bad(409, "receipt_final", "你已经说过这不是你的电脑，它已被移除");
    s.receipts[deviceId] = { answer: answer as "mine" | "not_mine", at: iso(), by: from };
    if (answer === "not_mine")
      notify(t, d.isTeam(t) ? [...recipients(t), ...withRole(t, "admin"), uid] : [uid], { kind: "device_denied", level: "critical", title: "本人否认了这台电脑", text: `${nameOf(t, uid)}说他名下的一台电脑不是他的，这台电脑已被移除。请核实这台电脑当初是谁批准的、怎么核对的。`, refs: { member: uid, device_id: deviceId } });
    return { answer: answer as "mine" | "not_mine", first: true };
  };
  const checkCodeLocked = (t: TenantRecord, o: { uid: string; deviceId: string }): void => {
    notify(t, [...recipients(t), ...withRole(t, "admin"), o.uid], { kind: "check_code_locked", level: "critical", title: "加电脑的核对码三次不一致，已自动拒绝", text: `有人以${nameOf(t, o.uid)}的名义申请加一台电脑，核对码连续三次对不上。请当面或回拨他登记的电话核实；确实是本人的，重新申请即可。`, refs: { member: o.uid, device_id: o.deviceId } });
  };

  // ─── 治理文件 ───
  const content = (t: TenantRecord): Omit<FirmGovernanceBody, "version" | "issued_at" | "expires_at"> => {
    const g = view(t);
    const team = d.isTeam(t);
    return {
      v: 1,
      tid: t.tid,
      team,
      usage_stats: g.usage_stats_off ? "off" : "on",
      retention_default_days: g.retention_days,
      member_chain: g.member_chain,
      risk: risk(t),
      governance_recipients: recipients(t),
      office: { enabled: d.officeEnabled(t), members: g.office_members === null ? null : g.office_members.filter((u) => active(t, u)) },
      confirmations: [...confirmed(t), ...executed(t)],
      offboarded: g.offboarded,
      ...(g.knowledge_approvers.length ? { knowledge_approvers: g.knowledge_approvers.map(({ uid, must, at, ended_at }) => ({ uid, must, at, ended_at })) } : {}),
      ...(Object.keys(g.switches).length ? { firm_switches: g.switches } : {}),
      ...(g.isolations.length ? { isolations: g.isolations } : {}),
      ...(g.single_confirm.length ? { single_confirm: g.single_confirm } : {}),
      ...(g.erase_removed.length ? { erase_removed: g.erase_removed } : {}),
      ...(team && g.escrow_custody?.state === "pending" ? { escrow_custody: "pending" as const } : {}),
      ...(Object.keys(g.search_block).length ? { search_blocked: Object.keys(g.search_block).sort() } : {}),
    };
  };
  const body = (t: TenantRecord): FirmGovernanceBody => {
    sweep(t);
    const c = content(t);
    const dg = sha256Hex(JSON.stringify(c));
    const s = st(t);
    if (s.digest !== dg) {
      s.digest = dg;
      s.version += 1;
    }
    // 只取一次时间：两次之间差 1 毫秒，有效期就超过上限，律所电脑会整份拒收
    const at = d.now();
    return { ...c, version: s.version, issued_at: iso(at), expires_at: iso(at + GOVERNANCE_TTL_MS) };
  };

  return {
    state: view,
    edit: st,
    sweep,
    risk,
    isRisk,
    recipients,
    withRole,
    notify,
    proposeRisk,
    decideRisk,
    requestConfirmation,
    decideConfirmation,
    confirmed,
    noteDeleted,
    escrowUsed,
    requestRelayOp,
    decideRelayOp,
    authorizeRelayOp,
    reportRemovals,
    removalsOf,
    allowErase,
    reportLate,
    reportDirectoryConflicts,
    deviceAdded,
    receipt,
    checkCodeLocked,
    body,
    syncApprovers,
    changeText,
    canDecide,
    decideChange,
    setSwitch,
    setSearchBlock,
    proposeApprover,
    setApproverMust,
    endApprover,
    noteCounts,
    countsOf,
    keyWipeFor,
    keyWipesOf,
    keyWipeDone,
    statsOff: (t: TenantRecord): boolean => !!t.governance?.usage_stats_off,
    officeFor: (t: TenantRecord, uid: string): boolean => d.officeEnabled(t) && ((m) => m === null || m.includes(uid))(view(t).office_members),
    setIsolations,
    requestRelease,
    decideRelease,
    setSingleConfirm,
    isReleaseId: (t: TenantRecord, id: string): boolean => view(t).isolation_releases.some((x) => x.id === id),
    releasesFor: (t: TenantRecord, uid: string): IsolationRelease[] => {
      sweep(t);
      const all = view(t).isolation_releases;
      return isRisk(t, uid) ? all : all.filter((c) => c.requested_by === uid || c.owners.includes(uid));
    },
    confirmationsFor: (t: TenantRecord, uid: string): MatterConfirmation[] => {
      sweep(t);
      const all = view(t).confirmations;
      return (isRisk(t, uid) ? all : all.filter((c) => c.requested_by === uid || c.owners.includes(uid))).map(publicConfirmation);
    },
    noticesFor: (t: TenantRecord, uid: string) => {
      const mine = view(t).notices.filter((n) => n.to.includes(uid));
      return { notices: mine.slice(0, 200).map(({ to: _to, read, ...n }) => ({ ...n, read_at: read[uid] ?? null })), unread: mine.filter((n) => !read0(n, uid)).length };
    },
    readNotice: (t: TenantRecord, uid: string, id: string): void => {
      const n = view(t).notices.find((x) => x.id === id && x.to.includes(uid));
      if (!n) bad(404, "notice_unknown", "没有这条通知");
      n!.read[uid] ??= iso();
    },
    noteOldKey: (t: TenantRecord, k: { device_id: string; uid: string; sign_pub: string }): void => {
      const s = st(t);
      s.old_keys.push({ ...k, at: iso() });
      if (s.old_keys.length > 5000) s.old_keys.shift();
    },
    offboard: (t: TenantRecord, uid: string, by: AccountRecord, devices: number): void => {
      const s = st(t);
      s.offboarded = [...s.offboarded.filter((x) => x.uid !== uid && d.now() - Date.parse(x.at) < 400 * DAY), { uid, at: iso() }].slice(-500);
      syncRisk(t);
      notify(t, [...recipients(t), ...withRole(t, "admin"), ...withRole(t, "partner")], { kind: "member_offboarded", level: "warn", title: `${nameOf(t, uid)}已离职停用`, text: `${by.name}操作：账号已停用，名下 ${devices} 台电脑已移除。他参与过的团队事项，由各事项负责人的电脑把他移出并更换密钥。`, refs: { member: uid } });
    },
  };
}
const read0 = (n: StoredNotice, uid: string): boolean => !!n.read[uid];
export type Governance = ReturnType<typeof createGovernance>;

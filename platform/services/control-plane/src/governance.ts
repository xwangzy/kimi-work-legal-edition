/**
 * 本所治理（V55 G0④、G0⑥～⑨、G1a、G1c、C4）：风控角色的两人任命、删除与解除保全的第二人确认、发给风控的通知、设备回执、批量移出提醒、
 * 使用统计开关、保留期缺省值、通用办公按人开通、“不使用 AI”的匿名事项、离职名单。
 *
 * - 状态挂在租户记录的 `governance`（普通对象，随整份状态落盘；旧版本代码原样读回、写回、不使用）。
 * - 这里只有规则与状态，不碰 HTTP、会话与审计（server.ts 负责谁能调、记什么）。规则不满足抛 AuthError（外层统一转成应答）。
 * - 风控是账号上的附加身份，不是第六种角色：合伙人、律师都可以当，管理员不能当；离开、停用、成为管理员即失效，要重新任命。
 * - 通知里没有事项名称（云端没有），只有事项编号；律所电脑按编号换成名字显示。
 */
import { CONFIRM_ACTIONS, CONFIRM_REASONS, EXECUTED_KEEP_MS, GOV_MATTER_ID_RE, GOVERNANCE_TTL_MS, isEscrowUse, isRemovalEvent, removalAlert, type ConfirmAction, type ConfirmedMatterAction, type ConfirmReason, type FirmGovernanceBody, type GovernanceNotice, type MatterConfirmation, type NoticeKind, type EscrowUse, type RelayDeletedEvent, type RelayOp, type RelayOpAsk, type RemovalEvent, type RiskMember } from "@zr-legal/firm-trust";
import { AuthError, sha256Hex, type AccountRecord } from "./accounts.ts";
import type { TenantRecord } from "./server.ts";

export const CONFIRM_PENDING_MS = 14 * 24 * 3600_000;
export const CONFIRM_VALID_MS = 14 * 24 * 3600_000;
export const RISK_PROPOSAL_MS = 72 * 3600_000;
const NOTICE_KEEP = 500;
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
  relay_ops: RelayOpRequest[];
}
const empty = (): GovernanceState => ({ version: 0, digest: "", usage_stats_off: null, retention_days: null, member_chain: "transition", office_members: null, risk: [], proposals: [], confirmations: [], notices: [], receipts: {}, removals: {}, ai_block: {}, offboarded: [], old_keys: [], missing_noticed: {}, escrow_uses: [], relay_ops: [] });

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
}

const ACTION_TEXT: Readonly<Record<ConfirmAction, string>> = { delete: "删除事项", release_hold: "解除保全" };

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
    s.notices = s.notices.filter((x) => x.at >= floor).slice(0, NOTICE_KEEP);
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
  const executedKept = (c: MatterConfirmation): boolean => !!c.executed_at && d.now() - Date.parse(c.executed_at) < EXECUTED_KEEP_MS;
  const sweep = (t: TenantRecord): void => {
    const g = t.governance;
    if (!g) return;
    syncRisk(t);
    const now = d.now();
    for (const p of g.proposals ?? []) if (p.status === "pending" && Date.parse(p.expires_at) <= now) p.status = "expired";
    // 已执行的删除留着“已确认”（执行凭证，再列 180 天）；其余到期即过期
    for (const c of g.confirmations ?? []) if ((c.status === "pending" || c.status === "confirmed") && Date.parse(c.expires_at) <= now && !executedKept(c)) c.status = "expired";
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
    if (!(CONFIRM_ACTIONS as readonly unknown[]).includes(b.action) || typeof b.matter_id !== "string" || !GOV_MATTER_ID_RE.test(b.matter_id) || !(CONFIRM_REASONS as readonly unknown[]).includes(b.reason) || !Array.isArray(owners) || owners.length < 1 || owners.length > 50 || !owners.every((x) => typeof x === "string")) bad(400, "confirmation_invalid", "申请内容不合法：要写明动作、事项编号、原因与全部负责人");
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
    const same = s.confirmations.find((c) => c.matter_id === matterId && c.action === action && !c.executed_at && (c.status === "pending" || (c.status === "confirmed" && !!c.decided_by && !own.includes(c.decided_by))));
    if (same) {
      same.owners = [...new Set([...same.owners, ...own])];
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

  // ─── 批量移出 ───
  const reportRemovals = (t: TenantRecord, dev: string, body: unknown): { accepted: number; duplicate: number } => {
    requireTeam(t);
    const evs = (body as { events?: unknown } | null)?.events;
    if (!Array.isArray(evs) || evs.length < 1 || evs.length > 200 || !evs.every((e) => isRemovalEvent(e) && Date.parse(e.at) <= d.now() + 10 * 60_000)) bad(400, "record_invalid", "上报内容不合法");
    const list = evs as RemovalEvent[];
    if (list.some((e) => !d.accountOfMember(t.tid, e.removed))) bad(400, "member_unknown", "被移出的不是本所成员");
    const s = st(t);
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
      notify(t, recipients(t), {
        kind: "members_removed",
        level: "critical",
        title: a.reason === "alone" ? "一个团队事项移出成员后只剩一个人" : `一个团队事项一天内移出了 ${a.members.length} 个人`,
        text: `被移出的是${a.members.map((u) => nameOf(t, u)).join("、")}，现在在册 ${a.remaining} 人。移出后他们电脑上的这个事项会被清掉，请向负责人核实。`,
        refs: { matter_id: mid },
      });
    }
    const floor = d.now() - REMOVAL_KEEP_MS;
    for (const [mid, l] of Object.entries(s.removals)) {
      const keep = l.filter((e) => Date.parse(e.at) >= floor).slice(-500);
      if (keep.length) s.removals[mid] = keep;
      else if (!fresh.has(mid)) delete s.removals[mid];
    }
    void dev;
    return { accepted, duplicate: list.length - accepted };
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
    return { ...c, version: s.version, issued_at: iso(), expires_at: iso(d.now() + GOVERNANCE_TTL_MS) };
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
    deviceAdded,
    receipt,
    checkCodeLocked,
    body,
    statsOff: (t: TenantRecord): boolean => !!t.governance?.usage_stats_off,
    officeFor: (t: TenantRecord, uid: string): boolean => d.officeEnabled(t) && ((m) => m === null || m.includes(uid))(view(t).office_members),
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

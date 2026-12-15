/**
 * 成员与设备、风控确认、恢复份额、本所治理的接口（V55 G0⑤～⑧、G1a、G1c）。
 * 返回形状以内核 services/escrow-api.ts、firm-governance-api.ts 与 matters.lifecycle 为准；份额内容不经这里（electron/escrow-window.cjs）。
 */
import { browserDownload, chooseSaveTarget, invoke } from "./api.ts";
import { auditRange } from "./lib/trust.ts";

// ─── 恢复份额 ───

export interface EscrowStatus {
  /** 这台是不是开通本所时用的电脑 */
  holds_root: boolean;
  key_ready: boolean;
  public_key_pem: string | null;
  fingerprint: string | null;
  /** 分发做完没有——只有开通电脑上的这个值有意义，其余电脑恒为 true */
  settled: boolean;
  /** 以下只给管理员与合伙人 */
  local_shares?: number;
  needs?: "distribute" | "adopt" | "redistribute" | null;
  total?: number;
  threshold?: number;
  distribution?: { started_at: string; verified_at: string | null; deleted_at: string | null; shares: { share_no: string; holder: string; medium: string; exported_at: string; verified_at: string | null; acknowledged_at: string | null }[] } | null;
  receipt?: { at: string; lines: { key: string; where: string; status: string; note: string }[]; holders: { share_no: string; holder: string; read_back: boolean; acknowledged_at: string | null }[]; scope: string } | null;
  uses?: { use_id: string; matter_id: string; reason: string; at: string }[];
  tool_open?: boolean;
}
export interface EscrowCode {
  code: string;
  expires_at: string;
}
export const escrow = {
  status: () => invoke<EscrowStatus>("escrow.status"),
  /** 生成一次性连接码；桌面客户端同时打开工具窗口并自动连上。window = 工具窗口开了没有（网页开发形态没有这个窗口），connected = 已经自动连上。 */
  open: async (): Promise<EscrowCode & { window: boolean; connected: boolean }> => {
    const r = await invoke<EscrowCode>("escrow.tool_open");
    const f = window.zrKernel?.openEscrowTool;
    const theme = document.documentElement.dataset.theme === "dark" ? ("dark" as const) : ("light" as const);
    const w = f ? await f({ code: r.code, expires_at: r.expires_at, theme }).catch(() => ({ ok: false, connected: false })) : null;
    return { ...r, window: !!w?.ok, connected: !!w?.connected };
  },
  close: () => invoke<{ ok: boolean }>("escrow.tool_close"),
};

// ─── 本人名下的电脑、目录里没有的电脑 ───

export interface OwnDevice {
  device_id: string;
  kind: "new" | "existing";
  seen_at: string;
  receives_team_matters: boolean;
  text: string;
}
export interface UnlistedDevice {
  device_id: string;
  member_id: string;
  member_name: string;
  text: string;
}
export const trustDevices = {
  ownPending: () => invoke<{ items: OwnDevice[] }>("devices.own_pending"),
  ownAnswer: (deviceId: string, answer: "mine" | "not_mine") => invoke<{ ok: true; sent: boolean; text: string | null }>("devices.own_answer", { device_id: deviceId, answer }),
  unlisted: () => invoke<{ items: UnlistedDevice[]; conflicts: { key: string; text: string }[] }>("devices.unlisted"),
};

// ─── 风控确认 ───

export type ConfirmAction = "delete" | "release_hold" | "release_isolation";
/** 本机动手前要看有没有确认的两种；撤销隔离确认后由云端直接生效。 */
export type GateAction = Exclude<ConfirmAction, "release_isolation">;
export interface Gate {
  ok: boolean;
  confirmed_by_name?: string;
  until?: string;
  reason?: "governance_missing" | "governance_stale" | "no_confirmation";
}
/** matters.lifecycle 的 second_person。 */
export type SecondPerson = { needed: false } | { needed: true; risk_names: string[]; delete: Gate; release_hold: Gate };
/** 事项隔离：只有名单里的人可以接触。 */
export interface IsolationView {
  at: string;
  set_by: string | null;
  allowed: { user_id: string; name: string | null }[];
  /** 在事项里、但不在名单上，还没移出 */
  outside: { user_id: string; name: string | null }[];
  /** 有人申请撤销并被确认过，但他不是负责人，不算数 */
  bad_release: string | null;
  is_owner: boolean;
}
export const matterIsolation = (matterId: string) => invoke<{ isolation: IsolationView | null }>("matters.isolation", { matter_id: matterId });
/** 关 / 恢复这个事项的外部检索。pending：恢复要本所另一个人同意，此刻还关着。 */
export const setSearchBlock = (matterId: string, blocked: boolean) => invoke<{ blocked: boolean; pending: boolean }>("matters.search_block", { matter_id: matterId, blocked });
export interface Confirmation {
  id: string;
  action: ConfirmAction;
  action_text: string;
  matter_id: string;
  /** 本机看不到这个事项时为 null（风控没被加入）：只显示编号 */
  title: string | null;
  reason: "early" | "due" | "other";
  status: "pending" | "confirmed" | "rejected" | "withdrawn" | "expired";
  requested_by: string;
  requested_by_name: string;
  requested_at: string;
  owners: { user_id: string; name: string }[];
  decided_by_name: string | null;
  decided_at: string | null;
  expires_at: string;
  can_decide: boolean;
  can_withdraw: boolean;
  why_not: string | null;
}
export const confirmations = {
  list: () => invoke<{ supported: boolean; items: Confirmation[] }>("matters.confirmations"),
  request: (matterId: string, action: ConfirmAction, reason: "early" | "due" | "other") => invoke<{ ok: true; duplicate: boolean; confirmation: Confirmation }>("matters.confirmation_request", { matter_id: matterId, action, reason }),
  decide: (id: string, decision: "confirm" | "reject" | "withdraw", checked = false) => invoke<{ ok: true; confirmation: Confirmation }>("matters.confirmation_decide", { confirmation_id: id, decision, ...(checked ? { checked: true } : {}) }),
};

// ─── 本所治理 ───

export interface GovernanceOverview {
  available: boolean;
  supported: boolean | null;
  last_error: string | null;
  pending_reports: number;
  team?: boolean;
  expires_at?: string;
  stale?: boolean;
  risk?: { user_id: string; name: string; me: boolean; appointed_by_name: string; confirmed_by_name: string; at: string }[];
  me_risk?: boolean;
  recipients?: { user_id: string; name: string }[];
  usage_stats?: boolean;
  /** 本所规定新建事项一律为团队事项 */
  team_matters_only?: boolean;
  retention_default_days?: number | null;
  offboard_pending?: { matter_id: string; title: string | null; user_id: string; name: string; at: string; reason: string; text: string }[];
  rekey_pending?: { matter_id: string; title: string | null; people: string[]; devices: number }[];
}
export interface GovernanceNotice {
  id: string;
  kind: string;
  level: "info" | "warn" | "critical";
  title: string;
  text: string;
  at: string;
  matter_title: string | null;
  refs?: { matter_id?: string; confirmation_id?: string };
  /** 云端列表里带的是否已读（有的版本没有） */
  read?: boolean;
  read_at?: string | null;
}
export const governance = {
  overview: () => invoke<GovernanceOverview>("governance.overview"),
  notices: () => invoke<{ supported: boolean; unread: number; notices: GovernanceNotice[] }>("governance.notices"),
  read: (id: string) => invoke<{ ok: true }>("governance.notice_read", { notice_id: id }),
  /** 导出审计记录：桌面客户端由内核写到系统保存框选的位置（取消返回 null）；网页开发形态走浏览器下载。 */
  exportAudit: async (o: { from?: string; to?: string; format: "json" | "csv" }) => {
    const target = await chooseSaveTarget(`审计记录-${auditRange(Date.now()).to}.${o.format}`, "none");
    if (target === null) return null;
    const r = await invoke<{ filename: string; saved?: boolean; data_base64?: string; sha256: string; counts: { local: number; cloud: number } }>("governance.audit_export", { ...o, ...(target ? { save_handle: target.handle } : {}) });
    if (!target && r.data_base64) browserDownload(r.data_base64, r.filename, o.format === "csv" ? "text/csv" : "application/json");
    return r;
  },
};

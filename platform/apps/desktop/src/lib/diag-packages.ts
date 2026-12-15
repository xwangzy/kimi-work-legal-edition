/**
 * 传给客服的诊断包（V55 恢复第 8 项）：云端的清单说哪些还留着，本机的记录补上没送到的、说不准的与已经没有了的。
 * 云端查不到时只按本机记录说话，不猜还在不在。
 */
export interface CloudPackage {
  ticket: string;
  uploaded_at: string;
  bytes: number | null;
  expires_at: string;
}
export interface UploadRecord {
  upload_id: string;
  ticket: string | null;
  bytes: number;
  status: "pending" | "sent" | "failed" | "unknown";
  created_at: string;
}
export interface PackageRow {
  key: string;
  at: string;
  ticket: string | null;
  bytes: number | null;
  text: string;
  tone: "ok" | "warn" | "off";
  /** 还在客服那边、可以删 */
  removable: boolean;
}

const day = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
};

/** cloud 为 null = 云端没查到（没联网、旧的支持服务、没接通）。 */
export function packageRows(cloud: readonly CloudPackage[] | null, local: readonly UploadRecord[]): PackageRow[] {
  const held = new Map((cloud ?? []).map((c) => [c.ticket, c]));
  const rows: PackageRow[] = (cloud ?? []).map((c) => ({ key: c.ticket, at: c.uploaded_at, ticket: c.ticket, bytes: c.bytes, text: `客服那边还留着，${day(c.expires_at)}自动删除`, tone: "ok", removable: true }));
  for (const u of local) {
    if (u.ticket && held.has(u.ticket)) continue;
    const base = { key: u.upload_id, at: u.created_at, ticket: u.ticket, bytes: u.bytes, removable: false };
    if (u.status === "failed") rows.push({ ...base, text: "没有送出", tone: "off" });
    else if (u.status === "pending") rows.push({ ...base, text: "正在上传", tone: "warn" });
    else if (u.status === "unknown") rows.push({ ...base, text: cloud ? "客服那边没有这一份" : "不确定送到没有", tone: cloud ? "off" : "warn" });
    else rows.push({ ...base, text: cloud ? "客服那边已经没有了" : "已上传，保存 7 天后自动删除", tone: cloud ? "off" : "ok" });
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at));
}

/** 云端清单没拿到时的一句话；拿到了返回空串。 */
export function packagesNote(reason: string | null): string {
  if (reason === "not_configured") return "这台电脑没有接通客服，下面是本机记录。";
  if (reason === "old_service") return "云端还不能查看和删除，下面是本机记录。";
  return reason ? "没连上客服，下面是本机记录，可能不是最新的。" : "";
}

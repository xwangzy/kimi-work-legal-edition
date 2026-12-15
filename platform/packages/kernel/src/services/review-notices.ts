/**
 * 第 74 批 FX9（产品评分 M6，第 13 项）：团队共享事项里“等你复核 / 被退回”的桌面系统通知。
 *
 * - 只在这台电脑上算：同步收下同事的复核记录、本机推算出新状态之后（share-relay onApplied），对比上一次看到的“交给我复核的”
 *   与“我提交、被退回的”，有新的才广播 review.notice；主进程按它发系统通知（electron/review-notify.cjs）。
 * - 通知只带种类、份数、对方姓名（团队成员名单里的显示名）与成果编号——不带事项名称、当事人、文件名与意见原文（通知中心会留存文字）。
 * - 启动时先记下已有的（不对旧的补发通知）；律师在“设置 → 通用 → 通知”可关（notify_prefs，迁移 0092；只在本机、不同步、不上云）。
 */
import type { KernelDb } from "../db.ts";

export type ReviewNoticeKind = "assigned" | "returned";

export interface ReviewNoticeItem {
  key: string;
  kind: ReviewNoticeKind;
  from: string;
  artifact_version_id: string;
}

const LATEST = `NOT EXISTS (SELECT 1 FROM artifact_versions b WHERE b.matter_id = a.matter_id AND b.kind = a.kind AND b.audience = a.audience AND b.lineage IS a.lineage AND b.version > a.version)`;

/** 此刻交给我复核的（同事提交）与我提交、被同事退回的（每份文件只看最新版本；我仍在册的事项）。 */
export function reviewNoticeItems(db: KernelDb, userId: string): ReviewNoticeItem[] {
  const out: ReviewNoticeItem[] = [];
  for (const r of db.all<{ artifact_version_id: string; submitted_by: string; submitted_at: string | null }>(
    `SELECT a.artifact_version_id, rs.submitted_by, rs.submitted_at
       FROM artifact_versions a JOIN artifact_review_state rs ON rs.artifact_version_id = a.artifact_version_id
       JOIN open_matter_members mm ON mm.matter_id = a.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
      WHERE a.status = 'pending_review' AND rs.status = 'pending_review' AND rs.assignee_id = ? AND rs.submitted_by IS NOT NULL AND rs.submitted_by <> ? AND ${LATEST}`,
    [userId, userId, userId],
  ))
    out.push({ key: `a|${r.artifact_version_id}|${r.submitted_at ?? ""}`, kind: "assigned", from: r.submitted_by, artifact_version_id: r.artifact_version_id });
  for (const r of db.all<{ artifact_version_id: string; returned_by: string; returned_at: string | null }>(
    `SELECT a.artifact_version_id, rs.returned_by, rs.returned_at
       FROM artifact_versions a JOIN artifact_review_state rs ON rs.artifact_version_id = a.artifact_version_id
       JOIN open_matter_members mm ON mm.matter_id = a.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
      WHERE a.status = 'draft' AND rs.status = 'draft' AND rs.returned_by IS NOT NULL AND rs.returned_by <> ? AND rs.submitted_by = ? AND ${LATEST}`,
    [userId, userId, userId],
  ))
    out.push({ key: `r|${r.artifact_version_id}|${r.returned_at ?? ""}`, kind: "returned", from: r.returned_by, artifact_version_id: r.artifact_version_id });
  return out;
}

export interface ReviewNoticeMessage {
  type: "review.notice";
  kind: ReviewNoticeKind;
  count: number;
  /** 都来自同一位同事时写他的名字；几位同事或取不到名字为 null。 */
  from_name: string | null;
  /** 只有 1 份时给成果编号（点通知直接打开）。 */
  artifact_version_id: string | null;
}

/** 新出现的几条 → 每种一条通知（纯函数）。 */
export function noticeMessages(fresh: readonly ReviewNoticeItem[], nameOf: (userId: string) => string | null): ReviewNoticeMessage[] {
  const out: ReviewNoticeMessage[] = [];
  for (const kind of ["assigned", "returned"] as const) {
    const xs = fresh.filter((x) => x.kind === kind);
    if (xs.length === 0) continue;
    const senders = new Set(xs.map((x) => x.from));
    const name = senders.size === 1 ? cleanName(nameOf(xs[0]!.from)) : null;
    out.push({ type: "review.notice", kind, count: xs.length, from_name: name, artifact_version_id: xs.length === 1 ? xs[0]!.artifact_version_id : null });
  }
  return out;
}

/** 通知里的人名：去掉控制字符与换行，至多 20 字；不像人名（空、编号）时为 null。 */
export function cleanName(n: string | null | undefined): string | null {
  const s = String(n ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!s || /^usr_/.test(s)) return null;
  return [...s].slice(0, 20).join("");
}

/** 本机通知偏好（迁移 0092 notify_prefs）：缺省开。 */
export function reviewNoticeEnabled(db: KernelDb, tenantId: string, userId: string): boolean {
  const r = db.get<{ review: number }>(`SELECT review FROM notify_prefs WHERE tenant_id = ? AND user_id = ?`, [tenantId, userId]);
  return r ? r.review !== 0 : true;
}

export function setReviewNoticeEnabled(db: KernelDb, tenantId: string, userId: string, on: boolean): void {
  db.run(
    `INSERT INTO notify_prefs (tenant_id, user_id, review, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(tenant_id, user_id) DO UPDATE SET review = excluded.review, updated_at = excluded.updated_at`,
    [tenantId, userId, on ? 1 : 0, new Date().toISOString()],
  );
}

/**
 * 观察者：创建时记下已有的（不补发），之后每次 check() 只对新出现的发通知；关了通知时照样记下（打开后不补发关着时的）。
 */
export interface ReviewNoticeDeps {
  db: KernelDb;
  tenantId: string;
  userId: string;
  nameOf: (userId: string) => string | null;
  /** 按成果取对方姓名（与首页同一来源：团队名单；api 建好后接上，取不到时退回 nameOf）。 */
  namesByArtifact?: () => Promise<Map<string, string | null>>;
  emit: (msg: ReviewNoticeMessage) => void;
}

export class ReviewNotices {
  private seen = new Set<string>();
  private d: ReviewNoticeDeps;
  constructor(d: ReviewNoticeDeps) {
    this.d = d;
    try {
      for (const x of reviewNoticeItems(d.db, d.userId)) this.seen.add(x.key);
    } catch {
      // 旧库还没有复核表：按空的算
    }
  }

  async check(): Promise<ReviewNoticeMessage[]> {
    const items = reviewNoticeItems(this.d.db, this.d.userId);
    const fresh = items.filter((x) => !this.seen.has(x.key));
    for (const x of items) this.seen.add(x.key);
    if (fresh.length === 0 || !reviewNoticeEnabled(this.d.db, this.d.tenantId, this.d.userId)) return [];
    const byArt = await this.d.namesByArtifact?.().catch(() => null);
    const nameOfItem = new Map(fresh.map((x) => [x.from, byArt?.get(x.artifact_version_id) ?? null] as const));
    const msgs = noticeMessages(fresh, (u) => nameOfItem.get(u) || this.d.nameOf(u));
    for (const m of msgs) this.d.emit(m);
    return msgs;
  }
}

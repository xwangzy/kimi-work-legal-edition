/**
 * 首页“等我处理的”里的“待我看的稿子”（V55 06 §3）。一份稿子一行：AI 改了几处、同事改了几处、谁提了几条意见、是不是新完成。
 * 只列与本人有关的稿子：本人发起或写过其中某一版。该稿没有未处理的修改和意见、最新版也打开过，就离开；定稿的不列。
 */
import type { KernelDb } from "../db.ts";
import { draftOf, lineageVersions, listRequests, load, pendingChanges, type ArtRow, type PageDeps } from "./doc-page.ts";

export interface InboxDraft {
  artifact_version_id: string;
  matter_id: string;
  matter_title: string;
  filename: string;
  kind: string;
  version: number;
  created_at: string;
  /** 还没处理的修改：AI、同事或外部 */
  ai: number;
  others: number;
  /** 没处理的意见，按提出人 */
  requests: { by: string | null; name: string | null; n: number }[];
  /** 最新版本人还没打开过 */
  fresh: boolean;
  /** 最新版是谁保存的（不是本人时界面写“某某保存了新版本”） */
  saved_by: string;
  opened: boolean;
}

export function markSeen(db: KernelDb, art: Pick<ArtRow, "artifact_version_id" | "matter_id">, userId: string): void {
  db.run(`INSERT OR IGNORE INTO artifact_seen (artifact_version_id, matter_id, user_id, at) VALUES (?,?,?,?)`, [art.artifact_version_id, art.matter_id, userId, new Date().toISOString()]);
}

/** 同一版文件里留着多少处修改不会变，解析一次就够；本人有没保存的工作副本时现算。 */
const cache = new Map<string, { ai: number; others: number }>();
function pendingOf(deps: PageDeps, art: ArtRow, userId: string): { ai: number; others: number } {
  if (!/\.docx$/i.test(art.filename)) return { ai: 0, others: 0 };
  const draft = draftOf(deps, art.artifact_version_id, userId);
  const key = `${art.artifact_version_id}|${userId}`;
  const hit = !draft ? cache.get(key) : undefined;
  if (hit) return hit;
  const items = pendingChanges(load(deps, art, userId), userId);
  const out = { ai: items.filter((i) => i.origin === "ai").length, others: items.filter((i) => i.origin === "member" || i.origin === "external").length };
  if (!draft) {
    if (cache.size > 500) cache.clear();
    cache.set(key, out);
  }
  return out;
}

export function inboxDrafts(deps: PageDeps, tenantId: string, userId: string, o: { days?: number; limit?: number } = {}): InboxDraft[] {
  const since = new Date(Date.now() - (o.days ?? 60) * 86_400_000).toISOString();
  // 每份稿子取最新一版；表格、清单这类附件只在“新完成”时出现在主稿那一行里，不单列
  const rows = deps.db.all<ArtRow & { matter_title: string; run_owner: string | null }>(
    `SELECT av.*, m.title AS matter_title, r.created_by AS run_owner
       FROM artifact_versions av
       JOIN matters m ON m.matter_id = av.matter_id AND COALESCE(m.lifecycle,'active') = 'active'
       JOIN open_matter_members mm ON mm.matter_id = av.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
       LEFT JOIN runs r ON r.run_id = av.run_id
      WHERE av.tenant_id = ? AND av.audience = 'internal' AND av.status IN ('draft','pending_verification','blocked') AND av.created_at >= ? AND lower(av.filename) LIKE '%.docx'
        AND NOT EXISTS (SELECT 1 FROM artifact_versions n WHERE n.matter_id = av.matter_id AND n.kind = av.kind AND n.audience = av.audience AND n.lineage IS av.lineage AND n.status <> 'superseded' AND n.version > av.version)
      ORDER BY av.created_at DESC LIMIT 120`,
    [userId, tenantId, since],
  );
  const out: InboxDraft[] = [];
  for (const a of rows) {
    if (out.length >= (o.limit ?? 30)) break;
    const versions = lineageVersions(deps, a);
    if (a.run_owner !== userId && a.created_by !== userId && !versions.some((v) => v.created_by === userId)) continue;
    const seen = !!deps.db.get(`SELECT 1 AS x FROM artifact_seen WHERE artifact_version_id = ? AND user_id = ?`, [a.artifact_version_id, userId]);
    let n = { ai: 0, others: 0 };
    try {
      n = pendingOf(deps, a, userId);
    } catch {
      // 读不出修改的文件照样列（新完成），不因为一份坏文件让首页空着
    }
    const reqs = listRequests(deps, a).filter((r) => (r.status === "open" || r.status === "pending_adoption") && !r.held);
    const by = new Map<string, { by: string | null; name: string | null; n: number }>();
    for (const r of reqs) {
      const k = r.raised_by ?? `n:${r.raised_name ?? ""}`;
      const g = by.get(k) ?? { by: r.raised_by, name: r.raised_name, n: 0 };
      g.n++;
      by.set(k, g);
    }
    const fresh = !seen && !(a.created_by === userId && a.run_owner === null);
    if (n.ai + n.others + reqs.length === 0 && !fresh) continue;
    out.push({ artifact_version_id: a.artifact_version_id, matter_id: a.matter_id, matter_title: a.matter_title, filename: a.filename, kind: a.kind, version: versions.findIndex((v) => v.artifact_version_id === a.artifact_version_id) + 1, created_at: a.created_at, ...n, requests: [...by.values()], fresh, saved_by: a.created_by, opened: seen });
  }
  return out;
}

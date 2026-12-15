/** 写完一份文书，随工具结果告诉助手正文实际多少字、超没超律师定的篇幅（V55 恢复第 9 项）。没定篇幅时不给。 */
import type { InvokeCtx } from "../registry.ts";
import type { ArtRow, PageDeps } from "../../services/doc-page.ts";
import { checkLength, targetOfVersion, versionLength } from "../../services/text-length.ts";
import { LIVE_ARTIFACT } from "../../services/attempt-supersede.ts";

export function lengthNote(ctx: InvokeCtx, artifactVersionId: string): { length?: { chars: number; limit: number | null; over: number; note: string } } {
  const { db, blobs, tokens } = ctx;
  const art = db.get<ArtRow>(`SELECT * FROM artifact_versions WHERE artifact_version_id = ?`, [artifactVersionId]);
  if (!art) return {};
  const target = targetOfVersion(db, art);
  if (!target) return {};
  const deps = { db, blobs, restore: tokens ? (mid: string, text: string) => tokens.restore(mid, text) : null } as unknown as PageDeps;
  // “别再变长”比的是这次任务动手之前的那一版，不是任务里自己出的中间稿
  const prev = db.get<ArtRow>(`SELECT * FROM artifact_versions WHERE matter_id = ? AND kind = ? AND filename = ? AND run_id IS NOT ? AND ${LIVE_ARTIFACT} ORDER BY created_at DESC, rowid DESC LIMIT 1`, [art.matter_id, art.kind, art.filename, art.run_id]);
  const c = checkLength(target, versionLength(deps, art), prev ? versionLength(deps, prev) : null);
  if (!c) return {};
  return { length: { chars: c.chars, limit: c.limit, over: c.over, note: c.over > 0 ? `正文实际 ${c.chars} 字，比律师定的 ${c.limit} 字多 ${c.over} 字。先压缩可有可无的话；依据、事实、请求不能删。压不下来的保持原样，在最后的答复里说明` : `正文实际 ${c.chars} 字，在律师定的篇幅之内` } };
}

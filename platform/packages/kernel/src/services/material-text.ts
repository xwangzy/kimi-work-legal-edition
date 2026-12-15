/** 一份材料最新一次解析出的文字（真名）。不是这个事项的材料、或还没解析出文字，返回 null。 */
import type { KernelDb } from "../db.ts";

export function materialTextOf(db: KernelDb, matterId: string, documentVersionId: string): string | null {
  return (
    db.get<{ content: string }>(
      `SELECT pt.content FROM document_versions dv JOIN parse_versions pv ON pv.document_version_id = dv.document_version_id JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id
        WHERE dv.document_version_id = ? AND dv.matter_id = ? ORDER BY pv.created_at DESC, pv.rowid DESC LIMIT 1`,
      [documentVersionId, matterId],
    )?.content ?? null
  );
}

/** 把一份内部草稿登记成某个任务的成果（工具登记的、把没写完的几节存下来的，同一条路）。 */
import { DomainError, newId } from "@zr-legal/domain";
import type { KernelDb } from "../db.ts";
import { runLineage } from "./artifact-lineage.ts";
import { reviveSuperseded } from "./attempt-supersede.ts";

export interface RunDraft {
  kind: string;
  filename: string;
  sha256: string;
  storage_uri: string;
  manifest: Record<string, unknown>;
}

export function registerRunDraft(db: KernelDb, matterId: string, runId: string, art: RunDraft): { artifact_version_id: string; filename: string; reused: boolean } {
  const run = db.get<{ tenant_id: string; created_by: string; matter_id: string }>(`SELECT tenant_id, created_by, matter_id FROM runs WHERE run_id = ?`, [runId]);
  if (!run || run.matter_id !== matterId) throw new DomainError("not_found", "任务不存在", 404);
  const existing = db.get<{ artifact_version_id: string }>(`SELECT artifact_version_id FROM artifact_versions WHERE matter_id = ? AND run_id = ? AND kind = ? AND audience = 'internal' AND sha256 = ?`, [matterId, runId, art.kind, art.sha256]);
  if (existing) {
    // 重新运行生成了与上一次字节相同的文件（第 44 批）：上一次那一行已被取代，这一份就是这一次的成果，恢复成草稿
    reviveSuperseded(db, existing.artifact_version_id);
    return { artifact_version_id: existing.artifact_version_id, filename: art.filename, reused: true };
  }
  const id = newId("artifactVersion");
  db.tx(() => {
    const v = db.get<{ next: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS next FROM artifact_versions WHERE matter_id = ? AND kind = ? AND audience = 'internal'`, [matterId, art.kind])!;
    db.run(
      `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, baseline_id, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
       VALUES (?,?,?,?,?,?,NULL,'internal','draft',?,?,?,'[]',?,?,?)`,
      [id, run.tenant_id, matterId, runId, art.kind, v.next, art.filename, art.sha256, art.storage_uri, JSON.stringify(art.manifest), run.created_by, runLineage(db, runId, art.kind, art.filename)],
    );
  });
  return { artifact_version_id: id, filename: art.filename, reused: false };
}

/**
 * 材料隔离与团队共享事项里的移除同步（第 76 批，遗留 U-8）。
 *
 * 隔离（复核 B3-A05；第 66 批 K3 律师移除）原在 api/index.ts 的 quarantineDocument 里，这里抽出库内那一段与副本块的删除，
 * 本机移除与同事电脑收到移除共用同一处理（语义一致：登记行留着标已移除，解析文字、据此产生的事实、审查意见、审阅表格子删除，
 * 没有其它登记引用的导入副本块删除，用过它的成果标“依据材料已被移除”待处置）。
 *
 * 同步（迁移 0094）：团队共享事项里律师移除材料时同一事务写 material_removals 一行，随事项段发出；同事电脑收到后
 * 只收“移除的人是本事项能写的成员、就是发出这一段的人”（段签发设备的证书已核）；移除单向生效，不按时刻比先后（时钟快了的也收）；
 * 本机已移除（或已隔离）的只记下、不重复处理；材料登记还没到的整段延后重试（与材料用途同一做法）。
 * 中继介质上经同步收下的不发回（relay_imported）。旧版本客户端不认识这张表，按未知表跳过（sync-engine.applyRow 末尾 return false）。
 */
import { createHash } from "node:crypto";
import type { SyncRow } from "@zr-legal/sync";
import type { KernelDb } from "../db.ts";
import type { BlobStore } from "../blobs.ts";
import { scrubOutlineFacts } from "./argument-outlines.ts";
import { scrubRelatedQuotes } from "./review-cards.ts";
import { scrubRulesFromRuns } from "./review-rules.ts";
import { writerMember } from "./review-flow.ts";
import { appendAuditEvent, type LedgerSigner } from "../ledger-signer.ts";

export const MATERIAL_REMOVAL_TABLE = "material_removals";

/**
 * 隔离原因 → 律师看到的说明（第 66 批 K3：原先一律写“国家秘密标志”；律师移除的材料走同一套隔离，但说明不同）。
 * 未知原因按国家秘密标志口径（更严的一边）。
 */
export function quarantineText(reason: string | null | undefined): { openItem: string; estimate: string; preview: string } {
  if (reason === "removed_by_lawyer")
    return {
      openItem: "本成果依据的材料已被律师移除：请核对本成果是否仍可使用，确认前不得交付",
      estimate: "所选材料中有已移除的材料，不能用于任务：请刷新后重新勾选",
      preview: "该材料已被移除，不能预览",
    };
  return {
    openItem: "本成果引用的材料带国家秘密标志、已隔离：请按涉密载体规定核查本成果，确认前不得交付",
    estimate: "所选材料中有已隔离的材料（带国家秘密标志），不能用于任务",
    preview: "该材料已隔离（带国家秘密标志），不能预览",
  };
}

function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (typeof s !== "string") return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export type QuarantineDoc = { document_version_id: string; matter_id: string; sha256: string };
export type QuarantinedStorage = { storage_mode: string; storage_uri: string };

/**
 * 库内的隔离（一个事务；在外层事务里调用时为保存点）。返回隔离了的登记的存放方式，供事务提交之后删副本块（dropOrphanBlobs）。
 * onlyThis：只隔离这一条登记（律师移除）；否则同一事项里内容相同的登记一并隔离（国家秘密标志）。
 * keepRules：不动据此起草的审查要点（律师审定过的）。
 * record：团队共享事项里律师移除——同一事务写一行移除记录（随同步发给同事）。
 */
export function quarantineRows(
  db: KernelDb,
  doc: QuarantineDoc,
  reason: string,
  opts?: { onlyThis?: boolean; keepRules?: boolean; record?: { removedBy: string; removedAt: string } },
): { storage: QuarantinedStorage[]; affected_runs: number; affected_artifacts: number } {
  const PVS = `SELECT parse_version_id FROM parse_versions WHERE document_version_id = ?`;
  const qt = quarantineText(reason);
  // 同一事项里内容相同的其他登记一并隔离（复核 C-A05 部分：同一份文件导入或挂载过多次）
  const same = db.all<{ document_version_id: string; storage_mode: string; storage_uri: string }>(
    opts?.onlyThis
      ? `SELECT document_version_id, storage_mode, storage_uri FROM document_versions WHERE matter_id = ? AND document_version_id = ? AND quarantined_at IS NULL`
      : `SELECT document_version_id, storage_mode, storage_uri FROM document_versions WHERE matter_id = ? AND (document_version_id = ? OR sha256 = ?) AND quarantined_at IS NULL`,
    opts?.onlyThis ? [doc.matter_id, doc.document_version_id] : [doc.matter_id, doc.document_version_id, doc.sha256],
  );
  let affectedArtifacts = 0;
  let affectedRuns = 0;
  const ids = same.map((x) => x.document_version_id);
  db.tx(() => {
    const at = new Date().toISOString();
    for (const id of ids) {
      db.run(`DELETE FROM parse_texts WHERE parse_version_id IN (${PVS})`, [id]);
      db.run(`DELETE FROM parse_pages WHERE parse_version_id IN (${PVS})`, [id]);
      db.run(`DELETE FROM evidence_anchors WHERE parse_version_id IN (${PVS})`, [id]);
      db.run(`DELETE FROM risk_cards WHERE document_version_id = ?`, [id]);
      // 别的合同的卡上跨文件引用了这份材料的原文（v9.4 第 21 批，复核 Q3-01）：抹去原文，只留“来源已隔离”
      scrubRelatedQuotes(db, doc.matter_id, id);
      // 审阅表里这份材料的格子（逐字引文与提取的值，复核 Q2-02）；论点提纲里抄过来的、据此材料的事实文字一并抹去
      db.run(`DELETE FROM review_cells WHERE document_version_id = ?`, [id]);
      scrubOutlineFacts(db, doc.matter_id, db.all<{ fact_id: string }>(`SELECT fact_id FROM matter_facts WHERE document_version_id = ?`, [id]).map((f) => f.fact_id));
      db.run(`DELETE FROM matter_facts WHERE document_version_id = ?`, [id]);
      db.run(`UPDATE document_versions SET quarantined_at = ?, quarantine_reason = ? WHERE document_version_id = ?`, [at, reason, id]);
    }
    // 隔离前已生成的成果：用过这些材料的任务的成果标出“待处置”（不自动删除——律师须决定成果是否含有涉密内容）；
    // 律师移除的（第 66 批）同一机制：标“依据材料已被移除”，已签发的不自动撤回
    const usedRuns: string[] = [];
    for (const run of db.all<{ run_id: string; input_snapshot: string | null }>(`SELECT run_id, input_snapshot FROM runs WHERE matter_id = ?`, [doc.matter_id])) {
      const used = parseJson<any>(run.input_snapshot, {})?.document_version_ids;
      if (!Array.isArray(used) || !used.some((x: unknown) => ids.includes(String(x)))) continue;
      usedRuns.push(run.run_id);
      for (const a of db.all<{ artifact_version_id: string; open_items: string }>(`SELECT artifact_version_id, open_items FROM artifact_versions WHERE run_id = ?`, [run.run_id])) {
        const items = parseJson<unknown[]>(a.open_items, []);
        items.push({ kind: "quarantined_source", ...(reason === "state_secret_marking" ? {} : { reason }), note: qt.openItem });
        db.run(`UPDATE artifact_versions SET open_items = ? WHERE artifact_version_id = ?`, [JSON.stringify(items), a.artifact_version_id]);
        affectedArtifacts++;
      }
    }
    // 从这些任务起草的审查要点（复核 Q4-02）：草稿删除，审定启用的版本清除内容、在用的停用——否则据涉密范本概括的条款会随之后每次审合同发出
    if (!opts?.keepRules) scrubRulesFromRuns(db, doc.matter_id, usedRuns);
    affectedRuns = usedRuns.length;
    // 第 76 批（U-8）：团队共享事项里律师移除——记一行，随同步发给同事（同事电脑上的副本一并移除）
    if (opts?.record && ids.includes(doc.document_version_id)) {
      db.run(`INSERT OR IGNORE INTO material_removals (document_version_id, matter_id, removed_by, removed_at, reason) VALUES (?,?,?,?,?)`, [
        doc.document_version_id,
        doc.matter_id,
        opts.record.removedBy,
        opts.record.removedAt,
        reason,
      ]);
    }
  });
  return { storage: same.map((s) => ({ storage_mode: s.storage_mode, storage_uri: s.storage_uri })), affected_runs: affectedRuns, affected_artifacts: affectedArtifacts };
}

/** 导入副本块在没有其他未隔离的登记引用时删除（挂载的只解除引用，原文件不动）。须在隔离的事务提交之后调用。 */
export function dropOrphanBlobs(db: KernelDb, blobs: BlobStore, storage: readonly QuarantinedStorage[]): void {
  for (const s of storage) {
    if (s.storage_mode !== "import") continue;
    const others = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM document_versions WHERE storage_uri = ? AND quarantined_at IS NULL`, [s.storage_uri])!.n;
    if (others === 0) blobs.remove(s.storage_uri);
  }
}

/** 导出：事项段里附上水位之后的移除记录（只在团队事项段里调用；w 为水位）。 */
export function materialRemovalExportRows(db: KernelDb, matterId: string, w: string): Record<string, unknown>[] {
  return db.all<Record<string, unknown>>(`SELECT * FROM material_removals WHERE matter_id = ? AND removed_at > ? ORDER BY removed_at`, [matterId, w]);
}

/**
 * 摄取（syncImport 在成员链处理之后、同一事务里调用）：返回收下的行（主键）与要在事务提交之后删的副本块。
 * 材料登记还没到：抛错，整段回滚、延后重试（与材料用途 role_document_pending 同一做法）。
 */
export function importMaterialRemovals(
  deps: { db: KernelDb; keyctx: { signer: LedgerSigner }; tenantId: string },
  matterId: string,
  rows: readonly SyncRow[],
  ctx: { segMember: string | null; segDevice: string; warnings: string[] },
): { applied: string[]; storage: QuarantinedStorage[] } {
  const { db } = deps;
  const applied: string[] = [];
  const storage: QuarantinedStorage[] = [];
  for (const r of rows) {
    const row = r.row as Record<string, unknown>;
    const docId = String(row.document_version_id ?? "");
    // 核对不通过：不收，记同步告警（sync_conflicts.kind = material_removal_invalid；同一材料、同一原因、同一来源电脑只记一次）
    const reject = (why: string) => {
      ctx.warnings.push(`material_removal_rejected:${docId.slice(0, 60)}（${why}）`);
      const cid = `mri_${createHash("sha256").update(`${docId}|${why}|${ctx.segDevice}`).digest("hex").slice(0, 32)}`;
      db.run(`INSERT OR IGNORE INTO sync_conflicts (conflict_id, matter_id, kind, detail) VALUES (?,?,?,?)`, [
        cid,
        matterId,
        "material_removal_invalid",
        JSON.stringify({ document_version_id: docId.slice(0, 80), why, by: String(row.removed_by ?? "").slice(0, 80), from_device: ctx.segDevice, from_member: ctx.segMember }),
      ]);
    };
    if (row.matter_id !== matterId) {
      reject("不属于本段事项");
      continue;
    }
    if (row.reason !== "removed_by_lawyer") {
      reject("reason");
      continue;
    }
    if (!ctx.segMember || row.removed_by !== ctx.segMember || !writerMember(db, matterId, row.removed_by)) {
      reject("只收本事项能写的成员从自己电脑发出的移除");
      continue;
    }
    // 不按“时刻晚于本机时钟”拒收（与材料用途等可改的行不同）：移除只单向生效、不和别的写入比先后，
    // 拒收只会让时钟快了的律师的移除到不了同事电脑（又回到“以为删了，同事电脑上还在”）
    if (!Number.isFinite(Date.parse(String(row.removed_at ?? "")))) {
      reject("移除时刻无效");
      continue;
    }
    const doc = db.get<{ document_version_id: string; matter_id: string; sha256: string; quarantined_at: string | null }>(
      `SELECT document_version_id, matter_id, sha256, quarantined_at FROM document_versions WHERE document_version_id = ?`,
      [docId],
    );
    if (!doc) throw new Error("removal_document_pending");
    if (doc.matter_id !== matterId) {
      reject("材料不属于本段事项");
      continue;
    }
    const ins = db.run(`INSERT OR IGNORE INTO material_removals (document_version_id, matter_id, removed_by, removed_at, reason) VALUES (?,?,?,?,?)`, [
      docId,
      matterId,
      String(row.removed_by),
      String(row.removed_at),
      "removed_by_lawyer",
    ]);
    if (ins.changes === 0) continue;
    applied.push(docId);
    // 本机已移除或已隔离（含国家秘密标志）：只记下，不重复处理
    if (doc.quarantined_at) continue;
    const q = quarantineRows(db, doc, "removed_by_lawyer", { onlyThis: true, keepRules: true });
    storage.push(...q.storage);
    // 签名审计：同事移除（记移除的人与来源电脑；不记文件名与内容）
    appendAuditEvent(db, deps.keyctx.signer, {
      tenantId: deps.tenantId,
      actorId: String(row.removed_by),
      action: "materials.removed_by_colleague",
      kind: "document",
      objectId: docId,
      matterId,
      detailHash: createHash("sha256").update(JSON.stringify({ reason: "removed_by_lawyer", from_device: ctx.segDevice, affected_artifacts: q.affected_artifacts })).digest("hex"),
    });
  }
  return { applied, storage };
}

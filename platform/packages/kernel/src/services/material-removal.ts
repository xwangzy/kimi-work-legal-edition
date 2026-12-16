/**
 * 材料隔离与团队共享事项里的移除同步（第 76 批，遗留 U-8）。
 *
 * 隔离（复核 B3-A05；第 66 批 K3 律师移除）原在 api/index.ts 的 quarantineDocument 里，这里抽出库内那一段与副本块的删除，
 * 本机移除与同事电脑收到移除共用同一处理（语义一致：登记行留着标已移除，解析文字、据此产生的事实、审查意见、审阅表格子删除，
 * 没有其它登记引用的导入副本块删除，用过它的成果标“依据材料已被移除”待处置）。
 *
 * 同步（迁移 0094）：团队共享事项里律师移除材料时同一事务写 material_removals 一行，随事项段发出；同事电脑收到后
 * 只收“移除的人是本事项能写的成员、就是发出这一段的人”（段签发设备的证书已核）；移除单向生效，不按时刻比先后（时钟快了的也收）；
 * 本机已移除（或已隔离）的只记下、不重复处理。
 * 中继介质上经同步收下的不发回（relay_imported）。旧版本客户端不认识这张表，按未知表跳过（sync-engine.applyRow 末尾 return false）。
 *
 * 第 76 批 R4 独立审查的修正：
 * - R4-04：导出只带本机成员做的移除（共享文件夹介质会把收下的行原样再导出，同事转发的那条在收方看来是“冒名”）；
 *   收到已应用过的（本机已有这条移除记录，或材料已按律师移除隔离）静默跳过、不记告警。
 * - R4-08（D-355 待拍板，保守默认）：跨电脑的移除只认事项负责人或这份材料的导入者（document_versions.uploaded_by）发起的；
 *   一起办的同事移除别人导入的材料只在他自己电脑上移除（本机隔离、删解析文字与副本），不写移除记录、不传播。接收方按同一规则核对。
 * - R4-10：材料登记还没到本机的，不再整段延后：这一条记进 material_removals_pending，之后带来登记行的那一段里再核对、生效。
 * - R4-02：已隔离（律师移除或国家秘密标志）的材料，以它为父的派生行与副本块同步时一律不收、导出时不发（materialGone / blobOnlyForGoneMaterial）。
 * - R4-07：任务结束时、同事的成果到本机时，按任务所用材料补标“依据材料已被移除 / 已隔离”（markRunSourcesQuarantined）。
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

/** 成果待处置项“依据材料已被移除 / 已隔离”（国家秘密标志的不带 reason，沿用原形态）。 */
function quarantinedSourceItem(reason: string): Record<string, unknown> {
  return { kind: "quarantined_source", ...(reason === "state_secret_marking" ? {} : { reason }), note: quarantineText(reason).openItem };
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
      db.run(`DELETE FROM parse_ocr_uncertain WHERE parse_version_id IN (${PVS})`, [id]);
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
      db.run(`DELETE FROM argument_briefs WHERE run_id = ?`, [run.run_id]); // 说理参考里有材料原话
      for (const a of db.all<{ artifact_version_id: string; open_items: string }>(`SELECT artifact_version_id, open_items FROM artifact_versions WHERE run_id = ?`, [run.run_id])) {
        const items = parseJson<unknown[]>(a.open_items, []);
        items.push(quarantinedSourceItem(reason));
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

/**
 * 导入副本块在没有其他未隔离的登记引用时删除（挂载的只解除引用，原文件不动）。须在隔离的事务提交之后调用。
 * 成果引用的块不删（第 76 批 R4 复查：由成果转入的材料与成果字节相同时是同一个块——移除材料不能把成果的文件一并删掉）。
 */
export function dropOrphanBlobs(db: KernelDb, blobs: BlobStore, storage: readonly QuarantinedStorage[]): void {
  for (const s of storage) {
    if (s.storage_mode !== "import") continue;
    const others = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM document_versions WHERE storage_uri = ? AND quarantined_at IS NULL`, [s.storage_uri])!.n;
    if (others > 0 || db.get(`SELECT 1 AS x FROM artifact_versions WHERE storage_uri = ?`, [s.storage_uri])) continue;
    blobs.remove(s.storage_uri);
  }
}

/**
 * 这份材料在本机是不是已经不能用了（R4-02）：已隔离（律师移除或国家秘密标志，单向生效），或已收下移除记录。
 * 同步摄取时以它为父的派生行（解析版本、解析文字、据此提取的事实）一律不收——同事尚未收到移除时发出的旧段不能把它们写回来。
 */
export function materialGone(db: KernelDb, documentVersionId: unknown): boolean {
  const id = typeof documentVersionId === "string" ? documentVersionId : "";
  if (!id) return false;
  return !!db.get(`SELECT 1 AS x FROM document_versions WHERE document_version_id = ? AND quarantined_at IS NOT NULL`, [id]) || !!db.get(`SELECT 1 AS x FROM material_removals WHERE document_version_id = ?`, [id]);
}

/**
 * 这个副本块是不是只为本机已隔离的材料存在（R4-02）：是则同步时不从介质复制进本机、导出时不写进共享文件夹或中继。
 * 还有未隔离的登记、或成果引用它（由成果转入的材料与成果共用一个块）的不算；本机没有任何登记引用它的（例如成果块）不算。
 */
export function blobOnlyForGoneMaterial(db: KernelDb, storageUri: string): boolean {
  const r = db.get<{ n: number; live: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN quarantined_at IS NULL THEN 1 ELSE 0 END), 0) AS live FROM document_versions WHERE storage_uri = ?`,
    [storageUri],
  );
  if (!r || r.n === 0 || r.live > 0) return false;
  return !db.get(`SELECT 1 AS x FROM artifact_versions WHERE storage_uri = ?`, [storageUri]);
}

/**
 * 跨电脑的移除由谁发起才算数（R4-08，D-355 待拍板的保守默认）：事项负责人（本机成员表里 matter_role = 'owner'、未移出），
 * 或这份材料的导入者（document_versions.uploaded_by）。一起办的同事移除别人导入的材料只在他自己电脑上生效。
 */
export function removalAuthority(db: KernelDb, matterId: string, user: string, uploadedBy: string | null | undefined): boolean {
  if (!user) return false;
  if (uploadedBy && uploadedBy === user) return true;
  return !!db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND matter_role = 'owner' AND removed_at IS NULL`, [matterId, user]);
}

/** 本机律师此刻移除这份材料会不会随同步传到同事电脑（团队共享事项，且是负责人或导入者）。界面确认文案与 materials.remove 同一口径。 */
export function removalReachesTeam(db: KernelDb, matterId: string, user: string, uploadedBy: string | null | undefined): boolean {
  const scope = db.get<{ collab_scope: string }>(`SELECT collab_scope FROM matters WHERE matter_id = ?`, [matterId])?.collab_scope;
  return scope === "team" && removalAuthority(db, matterId, user, uploadedBy);
}

/** 导出：事项段里附上水位之后、本机成员做的移除记录（R4-04：收下的同事的移除不转发；只在团队事项段里调用；w 为水位）。 */
export function materialRemovalExportRows(db: KernelDb, matterId: string, w: string, ownMember: string): Record<string, unknown>[] {
  return db.all<Record<string, unknown>>(`SELECT * FROM material_removals WHERE matter_id = ? AND removed_by = ? AND removed_at > ? ORDER BY removed_at`, [matterId, ownMember, w]);
}

function docIdsOfSnapshot(snapshot: string | null | undefined): string[] {
  const ids = parseJson<any>(snapshot, {})?.document_version_ids;
  return Array.isArray(ids) ? ids.map((x: unknown) => String(x)) : [];
}

/**
 * 按任务所用材料补标成果（R4-07）：任务勾选的材料里有本机已隔离的（律师移除或国家秘密标志），这个任务的成果补上与移除当时
 * 相同的待处置项（已有同类的不重复）。隔离那一刻只能标已存在的成果——收到移除时还在进行的任务、之后才产出的成果，
 * 以及同事电脑上在移除之后才发来的成果，都靠这里：任务结束时（执行器收尾、取消、对账）与同事的成果到本机时调用。返回补标了几份。
 */
export function markRunSourcesQuarantined(db: KernelDb, runId: string | null | undefined): number {
  if (!runId) return 0;
  const run = db.get<{ matter_id: string; input_snapshot: string | null }>(`SELECT matter_id, input_snapshot FROM runs WHERE run_id = ?`, [runId]);
  if (!run) return 0;
  const used = docIdsOfSnapshot(run.input_snapshot);
  if (used.length === 0) return 0;
  const reasons = new Set<string>();
  for (const id of used) {
    const d = db.get<{ quarantine_reason: string | null }>(`SELECT quarantine_reason FROM document_versions WHERE document_version_id = ? AND matter_id = ? AND quarantined_at IS NOT NULL`, [id, run.matter_id]);
    if (d) reasons.add(d.quarantine_reason ?? "state_secret_marking");
  }
  if (reasons.size === 0) return 0;
  let n = 0;
  for (const a of db.all<{ artifact_version_id: string; open_items: string }>(`SELECT artifact_version_id, open_items FROM artifact_versions WHERE run_id = ?`, [runId])) {
    const items = parseJson<Record<string, unknown>[]>(a.open_items, []);
    let changed = false;
    for (const reason of reasons) {
      if (items.some((x) => x?.kind === "quarantined_source" && String(x.reason ?? "state_secret_marking") === reason)) continue;
      items.push(quarantinedSourceItem(reason));
      changed = true;
    }
    if (!changed) continue;
    db.run(`UPDATE artifact_versions SET open_items = ? WHERE artifact_version_id = ?`, [JSON.stringify(items), a.artifact_version_id]);
    n++;
  }
  return n;
}

type RemovalCtx = { segMember: string | null; segDevice: string; warnings: string[] };
type RemovalDeps = { db: KernelDb; keyctx: { signer: LedgerSigner }; tenantId: string };

/** 核对不通过：不收，记同步告警（sync_conflicts.kind = material_removal_invalid；同一材料、同一原因、同一来源电脑只记一次）。 */
function rejectRemoval(db: KernelDb, matterId: string, docId: string, why: string, by: unknown, from: { device: string; member: string | null }, warnings: string[]): void {
  warnings.push(`material_removal_rejected:${docId.slice(0, 60)}（${why}）`);
  const cid = `mri_${createHash("sha256").update(`${docId}|${why}|${from.device}`).digest("hex").slice(0, 32)}`;
  db.run(`INSERT OR IGNORE INTO sync_conflicts (conflict_id, matter_id, kind, detail) VALUES (?,?,?,?)`, [
    cid,
    matterId,
    "material_removal_invalid",
    JSON.stringify({ document_version_id: docId.slice(0, 80), why, by: String(by ?? "").slice(0, 80), from_device: from.device, from_member: from.member }),
  ]);
}

/** 已应用过（R4-04）：本机已有这份材料的移除记录，或材料已按律师移除隔离（本机移除过、或已收下过）。 */
function removalAlreadyApplied(db: KernelDb, docId: string): boolean {
  return (
    !!db.get(`SELECT 1 AS x FROM material_removals WHERE document_version_id = ?`, [docId]) ||
    !!db.get(`SELECT 1 AS x FROM document_versions WHERE document_version_id = ? AND quarantined_at IS NOT NULL AND quarantine_reason = 'removed_by_lawyer'`, [docId])
  );
}

type DocRow = { document_version_id: string; matter_id: string; sha256: string; quarantined_at: string | null; uploaded_by: string | null };
const docOf = (db: KernelDb, docId: string) =>
  db.get<DocRow>(`SELECT document_version_id, matter_id, sha256, quarantined_at, uploaded_by FROM document_versions WHERE document_version_id = ?`, [docId]);

/** 材料登记已在本机：按材料核对（属于本事项、移除的人是负责人或导入者）后按本机移除同一处理。返回是否收下。 */
function applyRemovalToDoc(
  deps: RemovalDeps,
  matterId: string,
  doc: DocRow,
  rm: { removedBy: string; removedAt: string; fromDevice: string; fromMember: string | null },
  warnings: string[],
  storage: QuarantinedStorage[],
): boolean {
  const { db } = deps;
  const from = { device: rm.fromDevice, member: rm.fromMember };
  if (doc.matter_id !== matterId) {
    rejectRemoval(db, matterId, doc.document_version_id, "材料不属于本段事项", rm.removedBy, from, warnings);
    return false;
  }
  // R4-08（D-355 待拍板的保守默认）：一起办的同事移除别人导入的材料只在他自己电脑上生效——这里收到的不认
  if (!removalAuthority(db, matterId, rm.removedBy, doc.uploaded_by)) {
    rejectRemoval(db, matterId, doc.document_version_id, "只收事项负责人或导入这份材料的成员发起的移除", rm.removedBy, from, warnings);
    return false;
  }
  const ins = db.run(`INSERT OR IGNORE INTO material_removals (document_version_id, matter_id, removed_by, removed_at, reason) VALUES (?,?,?,?,?)`, [
    doc.document_version_id,
    matterId,
    rm.removedBy,
    rm.removedAt,
    "removed_by_lawyer",
  ]);
  if (ins.changes === 0) return false;
  // 本机已隔离（国家秘密标志）：只记下，不重复处理
  if (doc.quarantined_at) return true;
  const q = quarantineRows(db, doc, "removed_by_lawyer", { onlyThis: true, keepRules: true });
  storage.push(...q.storage);
  // 签名审计：同事移除（记移除的人与来源电脑；不记文件名与内容）
  appendAuditEvent(db, deps.keyctx.signer, {
    tenantId: deps.tenantId,
    actorId: rm.removedBy,
    action: "materials.removed_by_colleague",
    kind: "document",
    objectId: doc.document_version_id,
    matterId,
    detailHash: createHash("sha256").update(JSON.stringify({ reason: "removed_by_lawyer", from_device: rm.fromDevice, affected_artifacts: q.affected_artifacts })).digest("hex"),
  });
  return true;
}

/**
 * 摄取（syncImport 在成员链处理之后、同一事务里调用）：返回收下的行（主键）与要在事务提交之后删的副本块。
 * 材料登记还没到本机（R4-10）：不再整段延后——这一条记进 material_removals_pending（发出者已核对），登记到了再由 applyPendingRemovals 生效。
 */
export function importMaterialRemovals(deps: RemovalDeps, matterId: string, rows: readonly SyncRow[], ctx: RemovalCtx): { applied: string[]; storage: QuarantinedStorage[]; pending: string[] } {
  const { db } = deps;
  const applied: string[] = [];
  const pending: string[] = [];
  const storage: QuarantinedStorage[] = [];
  const from = { device: ctx.segDevice, member: ctx.segMember };
  for (const r of rows) {
    const row = r.row as Record<string, unknown>;
    const docId = String(row.document_version_id ?? "");
    const reject = (why: string) => rejectRemoval(db, matterId, docId, why, row.removed_by, from, ctx.warnings);
    if (row.matter_id !== matterId) {
      reject("不属于本段事项");
      continue;
    }
    if (row.reason !== "removed_by_lawyer") {
      reject("reason");
      continue;
    }
    // R4-04：已应用过的静默跳过（同一移除经别的电脑转发来、或本机自己做的移除被转发回来），不当成冒名
    if (removalAlreadyApplied(db, docId)) continue;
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
    const rm = { removedBy: String(row.removed_by), removedAt: String(row.removed_at), fromDevice: ctx.segDevice, fromMember: ctx.segMember };
    const doc = docOf(db, docId);
    if (!doc) {
      // R4-10：只记这一条，同段其它改动照常应用
      if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(docId)) {
        reject("材料编号无效");
        continue;
      }
      const ins = db.run(
        `INSERT OR IGNORE INTO material_removals_pending (document_version_id, matter_id, removed_by, removed_at, reason, from_device) VALUES (?,?,?,?, 'removed_by_lawyer', ?)`,
        [docId, matterId, rm.removedBy, rm.removedAt, rm.fromDevice],
      );
      if (ins.changes > 0) pending.push(docId);
      continue;
    }
    if (applyRemovalToDoc(deps, matterId, doc, rm, ctx.warnings, storage)) applied.push(docId);
  }
  return { applied, storage, pending };
}

/**
 * 等登记的移除（R4-10）：本事项里登记行已到本机的，按材料核对后生效（与收到时登记已在同一处理），生效或拒收后删掉等待行。
 * syncImport 每段在移除记录处理之后、同一事务里调用（登记行可能就在这一段）。
 */
export function applyPendingRemovals(deps: RemovalDeps, matterId: string, warnings: string[]): { applied: string[]; storage: QuarantinedStorage[] } {
  const { db } = deps;
  const applied: string[] = [];
  const storage: QuarantinedStorage[] = [];
  const waiting = db.all<{ document_version_id: string; removed_by: string; removed_at: string; from_device: string }>(
    `SELECT p.document_version_id, p.removed_by, p.removed_at, p.from_device FROM material_removals_pending p
      WHERE p.matter_id = ? AND EXISTS (SELECT 1 FROM document_versions dv WHERE dv.document_version_id = p.document_version_id) ORDER BY p.received_at, p.removed_by`,
    [matterId],
  );
  for (const w of waiting) {
    db.run(`DELETE FROM material_removals_pending WHERE document_version_id = ? AND removed_by = ?`, [w.document_version_id, w.removed_by]);
    if (removalAlreadyApplied(db, w.document_version_id)) continue;
    const doc = docOf(db, w.document_version_id)!;
    const rm = { removedBy: w.removed_by, removedAt: w.removed_at, fromDevice: w.from_device, fromMember: w.removed_by };
    if (applyRemovalToDoc(deps, matterId, doc, rm, warnings, storage)) applied.push(w.document_version_id);
  }
  return { applied, storage };
}

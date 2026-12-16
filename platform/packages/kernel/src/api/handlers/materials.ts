/**
 * 材料：导入、解析、表格、事实、检索与文档页。
 */
import { DomainError, TERMINAL_RUN_STATUSES, newId, notFound, sha256Hex, validation } from "@zr-legal/domain";
import { IS_LIBRARY_SQL } from "../../services/library.ts";
import { PREFILL_MAX_DOCS, clipDocs, prefillMessages, prefillableFields, verifyPrefill } from "../../services/card-prefill.ts";
import { TABLE_TEMPLATES, addColumn, cellContext, createTable, decideCell, draftFromTable, exportTable, getTable, ledgerReminderCandidates, listTables, pushCellsToFacts, removeColumn } from "../../services/review-tables.ts";
import { type TitleCandidate, rankTitles } from "../../services/title-search.ts";
import { applyStructuredPatches } from "../../services/structured-patch.ts";
import { assertAi } from "../../services/ai-block.ts";
import { assertNotSample } from "../../services/sample-matter.ts";
import { basename } from "node:path";
import { dataLevelOf } from "../../egress/gate-host.ts";
import { decideFact, listFacts, quotePages } from "../../services/review-cards.ts";
import { docxListLabels, extractParagraphs, sanitizeDocx } from "@zr-legal/docx-engine";
import { factOcrFlags } from "../../services/ocr-uncertain.ts";
import { isTeamMatter, markLocalWrite } from "../../services/review-flow.ts";
import { localToday } from "../../services/local-date.ts";
import { lstatSync, readFileSync } from "node:fs";
import { markFactWrite } from "../../services/fact-sync.ts";
import { noteFactChange } from "../../services/stale-basis.ts";
import { ocrReady } from "../../services/parse-pipeline.ts";
import { quarantineText, removalReachesTeam } from "../../services/material-removal.ts";
import { randomUUID } from "node:crypto";
import { restoreArtifactBytes } from "../../services/export-restore.ts";
import { selectedModelOf } from "../../services/model-prefs.ts";
import { sendPreview } from "../../services/send-preview.ts";
import { triageMatter } from "../../services/material-triage.ts";
import { withFileVersions } from "../../services/artifact-lineage.ts";
import { type Handler, MAX_BYTES, audit, docIdsOf, materialBundles, parseJson, requireArtifact, requireMatterAccess } from "../model.ts";
import type { ApiContext } from "./context.ts";

export const materialsHandlers = (cx: ApiContext): Record<string, Handler> => ({
  // ─── 材料（§15.2 materials.mount/import：原件不修改；变化即新版本） ───
  "materials.import": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id, { action: "add" });
    let bytes: Buffer;
    let filename: string;
    if (p?.path) {
      // Electron 桌面：按路径读取（不经过 IPC 传字节）；符号链接不跟随（探针 3：防快照外目标逃逸）
      const st = lstatSync(String(p.path));
      if (st.isSymbolicLink()) throw validation("符号链接不跟随：请导入真实文件本身（防越界引用）");
      bytes = readFileSync(String(p.path));
      filename = String(p.filename ?? basename(String(p.path)));
    } else if (p?.data_base64) {
      bytes = Buffer.from(String(p.data_base64), "base64");
      filename = String(p.filename ?? "未命名");
    } else {
      throw validation("需要 path 或 data_base64");
    }
    if (bytes.length === 0 || bytes.length > MAX_BYTES) throw validation(`文件大小非法（上限 ${MAX_BYTES}）`);
    const sha256 = sha256Hex(bytes);
    if (p?.sha256 && p.sha256 !== sha256) throw new DomainError("hash_mismatch", "内核复算 hash 与声明不符，已拒收", 422);
    // 同事项同内容不重复保存（第 66 批 K1）：本事项里已有一份内容相同、仍有效（未隔离/未移除、未被新版本取代）的导入副本，就返回那一份——
    // 不新建登记、不改名（文件名不同时界面提示“已在本事项（原名 X）”）。作为新版本保存（supersedes）时不查；挂载（mount）不走这里；
    // 跨事项不去重（块按事项密钥加密，伦理墙）。案卷文件夹同步自己按内容比对、要给新登记写位置，传 dedupe:false
    if (!(typeof p?.supersedes === "string" && p.supersedes) && p?.dedupe !== false) {
      const dup = cx.db.get<{ document_version_id: string; filename: string }>(
        `SELECT dv.document_version_id, dv.filename FROM document_versions dv
          WHERE dv.matter_id = ? AND dv.sha256 = ? AND dv.storage_mode = 'import' AND dv.quarantined_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM document_versions n WHERE n.supersedes = dv.document_version_id)
          ORDER BY dv.created_at ASC, dv.rowid ASC LIMIT 1`,
        [matter.matter_id, sha256],
      );
      if (dup) {
        const pv = cx.db.get<{ parse_version_id: string; quality_flags: string | null; chars: number | null }>(
          `SELECT pv.parse_version_id, pv.quality_flags, length(pt.content) AS chars FROM parse_versions pv LEFT JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id
            WHERE pv.document_version_id = ? ORDER BY pv.created_at DESC LIMIT 1`,
          [dup.document_version_id],
        );
        audit(cx.db, id, "materials.import_duplicate", "document", dup.document_version_id, sha256, cx.keyctx);
        return {
          document_version_id: dup.document_version_id,
          duplicate: true,
          filename: dup.filename,
          parse_version_id: pv?.parse_version_id ?? null,
          quality_flags: parseJson<string[]>(pv?.quality_flags ?? null, []),
          chars: pv?.chars ?? 0,
          marking_notice: null,
          sha256,
          note: `本事项已有内容相同的材料（原名《${dup.filename}》），未重复保存`,
        };
      }
    }
    // 作为某份材料的新版本（D-224：当事人信息改了出新版本，事项里只留一份当前有效）：只能取代本事项里、还没被取代的那一份
    let supersedes: string | null = null;
    if (typeof p?.supersedes === "string" && p.supersedes) {
      const prev = cx.db.get<{ document_version_id: string }>(
        `SELECT document_version_id FROM document_versions dv WHERE dv.document_version_id = ? AND dv.matter_id = ?
            AND NOT EXISTS (SELECT 1 FROM document_versions n WHERE n.supersedes = dv.document_version_id)`,
        [p.supersedes, matter.matter_id],
      );
      if (!prev) throw new DomainError("conflict", "要替换的那一版材料不在本事项里，或已经有更新的版本：请刷新后再保存", 409);
      supersedes = prev.document_version_id;
    }
    const result = await cx.insertDocumentWithParse({
      matterId: matter.matter_id,
      tenantId: id.tenantId,
      filename,
      bytes,
      mime: String(p?.mime ?? "application/octet-stream"),
      storageMode: "import",
      storageUri: () => cx.blobs.put(bytes, matter.matter_id).storage_uri,
      sha256,
      uploadedBy: id.userId,
      identity: id,
      supersedes,
    });
    audit(cx.db, id, "materials.import", "document", result.document_version_id, sha256, cx.keyctx);
    return { ...result, sha256, note: "导入副本进入内容寻址块（不可变）；纠错请上传新版本" };
  },
  /**
   * 把本事项的 Word 成果作为新材料（V14 第 39 批：多轮修订）。V13 W7 真实走查：律师要在第一轮修订稿上接着改第二轮，
   * docx.revise 只认事项材料作原件，产品自己出的修订稿 / 清洁稿 / 起草稿只能下载后再上传——还原真名、版本来源都要律师自己处理。
   * 这里按下载同一规则还原真名（代号还原不了的不收，免得材料里留代号）、作为独立的新材料登记（原件与成果都不动），审计记来源成果。
   */
  "materials.from_artifact": async (p, id) => {
    const { tokens } = cx;
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    cx.requireMatterWriter(cx.db, art.matter_id, id, { action: "add" });
    if (!/\.docx$/i.test(String(art.filename))) throw validation("只有 Word 成果可以作为材料继续修改");
    const buf = cx.blobs.read(String(art.storage_uri));
    if (sha256Hex(buf) !== art.sha256) throw new DomainError("hash_mismatch", "成果文件 hash 与登记不符（完整性校验失败）", 500);
    const r = tokens ? restoreArtifactBytes(String(art.filename), buf, (t) => tokens.restore(art.matter_id, t)) : null;
    if (r && r.unresolved.length > 0) throw validation(`这份成果里有 ${r.unresolved.length} 处代号还原不了，不能作为材料（会把代号带进原件）：请下载核对后再上传`);
    let bytes = r?.changed ? r.bytes : buf;
    // V55 G0③：任务不再出清洁稿。拿修订稿接着改下一轮时，材料里放接受全部修改后的文字——材料只留在本机，没有导出入口
    if (art.kind === "revision_draft") bytes = sanitizeDocx(bytes).docx;
    let filename = String(art.filename);
    if (cx.tokens && filename.includes("〔")) {
      const named = cx.tokens.restore(art.matter_id, filename);
      if (named.restored > 0) filename = named.text.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim() || filename;
    }
    // 第几轮的底稿写进文件名（V14 第 39 批真实界面 T2R2：第二轮成果叫“……（清洁稿）（修订稿）”“……（清洁稿）（清洁稿）”，律师分不清两轮）：
    // 去掉“（清洁稿）（修订稿）（修订稿·对外版）”，接“（第 N 轮修改后）”；再往下一轮时 N 加一。输出照常接“（修订稿）”等后缀
    {
      const stem = filename.replace(/\.docx$/i, "").replace(/（(?:清洁稿|修订稿(?:·对外版|·内部版)?)）$/, "");
      const prev = /（第(\d+)轮修改后）$/.exec(stem);
      filename = `${prev ? stem.slice(0, prev.index) : stem}（第${prev ? Number(prev[1]) + 1 : 1}轮修改后）.docx`;
    }
    const sha256 = sha256Hex(bytes);
    const result = await cx.insertDocumentWithParse({
      matterId: art.matter_id,
      tenantId: id.tenantId,
      filename,
      bytes,
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      storageMode: "import",
      storageUri: () => cx.blobs.put(bytes, art.matter_id).storage_uri,
      sha256,
      uploadedBy: id.userId,
      identity: id,
    });
    audit(cx.db, id, "materials.from_artifact", "document", result.document_version_id, sha256Hex(JSON.stringify({ from: art.artifact_version_id, sha256 })), cx.keyctx);
    return { ...result, sha256, filename, source_artifact_version_id: art.artifact_version_id, note: "已作为新材料加入本事项（成果与原件都不变）；在“按你的意见修改文书”里选它即可在其上继续修订" };
  },
  /** 材料用途（v9.2 Y4 §5 D-4）：我方 / 对方 / 参考，或清除；写入 A1 材料快照清单。审计只记用途类别。 */
  "materials.set_role": (p, id) => {
    const docId = String(p?.document_version_id ?? "");
    const doc = cx.db.get<{ matter_id: string }>(`SELECT matter_id FROM document_versions WHERE document_version_id = ?`, [docId]);
    if (!doc) throw notFound("材料");
    requireMatterAccess(cx.db, doc.matter_id, id);
    cx.requireMatterWriter(cx.db, doc.matter_id, id);
    const role = p?.role ?? null;
    if (role !== null && role !== "ours" && role !== "theirs" && role !== "reference") throw validation("用途须为 ours / theirs / reference 或 null");
    // 第 74 批（F-5）：团队共享事项里改用途随同步给同事（较新者为准）；清除记为空用途的一行（同事那边也清掉）。个人事项照旧
    if (isTeamMatter(cx.db, doc.matter_id)) {
      cx.db.run(
        `INSERT INTO document_roles (document_version_id, matter_id, role, set_by, set_at) VALUES (?,?,?,?,?)
         ON CONFLICT (document_version_id) DO UPDATE SET role = excluded.role, set_by = excluded.set_by, set_at = excluded.set_at`,
        [docId, doc.matter_id, role, id.userId, new Date().toISOString()],
      );
      markLocalWrite(cx.db, "document_roles", docId);
    } else if (role === null) cx.db.run(`DELETE FROM document_roles WHERE document_version_id = ?`, [docId]);
    else
      cx.db.run(
        `INSERT INTO document_roles (document_version_id, matter_id, role, set_by) VALUES (?,?,?,?)
         ON CONFLICT (document_version_id) DO UPDATE SET role = excluded.role, set_by = excluded.set_by, set_at = CURRENT_TIMESTAMP`,
        [docId, doc.matter_id, role, id.userId],
      );
    audit(cx.db, id, "materials.set_role", "document", docId, sha256Hex(JSON.stringify({ role })), cx.keyctx);
    return { document_version_id: docId, role };
  },
  /**
   * 材料和任务的对应（第 66 批 K2，只读）：每份材料被哪些任务勾选过（used_by），每个任务勾了哪些材料、出了几份成果。
   * 没勾材料的任务不设边界、可读本事项全部材料（D-183），不算进 used_by，单列：总数 unrestricted_runs，
   * 每份材料另给 readable_by_unrestricted（在它导入之后发起的、没勾材料的任务数）。任务名与任务说明是代号形态，界面还原。
   */
  "materials.usage": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const docs = cx.db.all<{ document_version_id: string; created_at: string }>(`SELECT document_version_id, created_at FROM document_versions WHERE matter_id = ?`, [matter.matter_id]);
    const artifactCount = new Map(
      cx.db
        .all<{ run_id: string; n: number }>(`SELECT run_id, COUNT(*) AS n FROM artifact_versions WHERE matter_id = ? AND run_id IS NOT NULL AND status <> 'superseded' GROUP BY run_id`, [matter.matter_id])
        .map((r) => [r.run_id, r.n]),
    );
    const runs = cx.db
      .all<{ run_id: string; scenario: string; status: string; created_at: string; input_snapshot: string | null }>(
        `SELECT run_id, scenario, status, created_at, input_snapshot FROM runs WHERE matter_id = ? ORDER BY created_at DESC LIMIT 500`,
        [matter.matter_id],
      )
      .map((r) => {
        const snap = parseJson<any>(r.input_snapshot, {});
        const ids = docIdsOf(snap?.document_version_ids);
        return {
          run_id: r.run_id,
          scenario: r.scenario,
          status: r.status,
          created_at: r.created_at,
          title: typeof snap?.title === "string" ? snap.title : null,
          goal: typeof snap?.goal === "string" ? snap.goal.slice(0, 60) : null,
          followup_of: typeof snap?.followup_of === "string" ? snap.followup_of : null,
          scope: ids.length > 0 ? ("selected" as const) : ("all" as const),
          document_version_ids: ids,
          artifact_count: artifactCount.get(r.run_id) ?? 0,
        };
      });
    const unrestricted = runs.filter((r) => r.scope === "all");
    return {
      documents: docs.map((d) => ({
        document_version_id: d.document_version_id,
        used_by: runs
          .filter((r) => r.document_version_ids.includes(d.document_version_id))
          .map((r) => ({ run_id: r.run_id, title: r.title, goal: r.goal, scenario: r.scenario, status: r.status, created_at: r.created_at, artifact_count: r.artifact_count })),
        readable_by_unrestricted: unrestricted.filter((r) => r.created_at >= d.created_at).length,
      })),
      runs,
      unrestricted_runs: unrestricted.length,
    };
  },
  /**
   * 移除误放的材料（第 66 批 K3）：走隔离同一套（reason = removed_by_lawyer）——删本产品保存的导入副本、解析文字与据此产生的
   * 事实、审查意见、审阅表格子；登记行留着（标已移除，留审计）；挂载的只解除引用，原文件不动。用过它的任务的成果标“依据材料已被移除”
   * 待处置，已签发的不自动撤回。进行中的任务勾了它（或没勾材料、可能正在读）时拒绝；示例事项拒绝；需要编辑及以上角色。
   */
  "materials.remove": async (p, id) => {
    const docId = String(p?.document_version_id ?? "");
    const doc = cx.db.get<{ document_version_id: string; matter_id: string; sha256: string; storage_mode: string; storage_uri: string; filename: string; created_at: string; quarantined_at: string | null; quarantine_reason: string | null; uploaded_by: string }>(
      `SELECT document_version_id, matter_id, sha256, storage_mode, storage_uri, filename, created_at, quarantined_at, quarantine_reason, uploaded_by FROM document_versions WHERE document_version_id = ? AND tenant_id = ?`,
      [docId, id.tenantId],
    );
    if (!doc) throw notFound("材料");
    requireMatterAccess(cx.db, doc.matter_id, id);
    cx.requireMatterWriter(cx.db, doc.matter_id, id);
    assertNotSample(cx.db, doc.matter_id, "移除材料");
    if (doc.quarantined_at) return { document_version_id: docId, removed: true, already: true, reason: doc.quarantine_reason ?? "state_secret_marking", affected_artifacts: 0 };
    const active = cx.db.all<{ run_id: string; created_at: string; input_snapshot: string | null }>(
      `SELECT run_id, created_at, input_snapshot FROM runs WHERE matter_id = ? AND status NOT IN (${TERMINAL_RUN_STATUSES.map(() => "?").join(",")})`,
      [doc.matter_id, ...TERMINAL_RUN_STATUSES],
    );
    const busy = active.filter((r) => {
      const ids = docIdsOf(parseJson<any>(r.input_snapshot, {})?.document_version_ids);
      return ids.length > 0 ? ids.includes(docId) : r.created_at >= doc.created_at;
    });
    if (busy.length > 0) {
      const titles = busy.map((r) => parseJson<any>(r.input_snapshot, {})?.title).filter((t): t is string => typeof t === "string" && t.length > 0);
      throw new DomainError(
        "material_in_use",
        `有 ${busy.length} 个进行中的任务正在用这份材料${titles.length > 0 ? `（${titles.slice(0, 2).map((t) => `“${t}”`).join("、")}${titles.length > 2 ? " 等" : ""}）` : ""}：请等任务结束或先取消任务，再移除`,
        409,
        { run_ids: busy.map((r) => r.run_id) },
      );
    }
    // 第 76 批（U-8）：团队共享事项里移除随同步发给同事，同事电脑上已同步到的副本与解析文字一并移除（同一处理）。
    // R4-08（D-355 待拍板的保守默认）：只有事项负责人或这份材料的导入者的移除随同步传播；一起办的同事移除别人导入的，
    // 只从他自己这台电脑移除（本机隔离、删解析文字与副本），不写移除记录——导入它的同事和负责人电脑上保留（同事电脑上同样按这条核对）
    const team = isTeamMatter(cx.db, doc.matter_id);
    const shared = team && removalReachesTeam(cx.db, doc.matter_id, id.userId, doc.uploaded_by);
    const r = await cx.quarantineDocument(doc, "removed_by_lawyer", id, { onlyThis: true, keepAgentData: true, keepRules: true, auditAction: "materials.removed", shareWithTeam: shared });
    return {
      document_version_id: docId,
      removed: true,
      reason: "removed_by_lawyer",
      storage_mode: doc.storage_mode,
      affected_artifacts: r.affected_artifacts,
      ...(team ? { shared_with_team: shared } : {}),
      note:
        (doc.storage_mode === "mount" ? "已解除引用，原文件仍在原位置" : "已删除本产品保存的副本与解析文字，原文件不受影响") +
        (r.affected_artifacts > 0 ? `；${r.affected_artifacts} 份用过它的成果已标“依据材料已被移除”，请核对` : "") +
        (team ? (shared ? "；同事电脑上的副本会在他们下次同步时一并移除（同事的 Kimi Work 须为 0.15 或更新版本）；已离开团队的同事电脑上已有的副本收不回" : "；只从你这台电脑移除，导入它的同事和负责人的电脑上仍保留") : ""),
    };
  },
  "materials.mount": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id, { action: "add" });
    const path = String(p?.path ?? "");
    if (!path) throw validation("需要 path（挂载本机或共享位置的文件）");
    const st = lstatSync(path); // 符号链接不跟随（探针 3）
    if (st.isSymbolicLink()) throw validation("符号链接不跟随：请挂载真实文件本身（防越界引用）");
    if (!st.isFile()) throw validation("path 不是文件（目录挂载在 W6 接入）");
    if (st.size > MAX_BYTES) throw validation(`文件大小超限（${MAX_BYTES}）`);
    const bytes = readFileSync(path); // 只读引用：不复制、不修改
    const sha256 = sha256Hex(bytes);
    const filename = String(p?.filename ?? basename(path));
    const result = await cx.insertDocumentWithParse({
      matterId: matter.matter_id,
      tenantId: id.tenantId,
      filename,
      bytes,
      mime: String(p?.mime ?? "application/octet-stream"),
      storageMode: "mount",
      storageUri: `file://${path}`,
      sha256,
      uploadedBy: id.userId,
      identity: id,
    });
    audit(cx.db, id, "materials.mount", "document", result.document_version_id, sha256, cx.keyctx);
    return { ...result, sha256, note: "挂载为只读引用：原件不复制、不修改；读取时复算 hash，变化即生成新文档版本" };
  },
  /**
   * 第 78 批：成批导入——一个文件夹（含子文件夹）或一个 .zip 压缩包一次展开成清单（不关联、不同步，与“案卷文件夹”不同），
   * 律师端再一份一份调 bundle_import（逐份进度与结果；单份失败不影响其他）；每份照常走 materials.import（同内容不重复保存、密级标志拦截、解析与 OCR）。
   */
  "materials.bundle_open": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id, { action: "add" });
    const path = String(p?.path ?? "");
    if (!path) throw validation("需要选择一个文件夹或 .zip 压缩包");
    const view = materialBundles.open({ path, tid: id.tenantId, uid: id.userId, matterId: matter.matter_id, workspaceDir: cx.config.workspaceDir });
    audit(cx.db, id, "materials.bundle_open", "matter", matter.matter_id, sha256Hex(JSON.stringify({ kind: view.kind, entries: view.entries.length, skipped: view.skipped_total })), cx.keyctx);
    return view;
  },
  "materials.bundle_import": async (p, id) => {
    const index = Number(p?.index);
    if (!Number.isInteger(index) || index < 0) throw validation("index 非法");
    const t = materialBundles.take(String(p?.bundle_id ?? ""), index, id.tenantId, id.userId);
    const r = (await cx.api["materials.import"]!(
      t.path ? { matter_id: t.matterId, path: t.path, filename: t.filename, mime: t.mime } : { matter_id: t.matterId, data_base64: t.bytes!.toString("base64"), filename: t.filename, mime: t.mime },
      id,
    )) as Record<string, unknown>;
    return { ...r, rel_path: t.rel_path };
  },
  "materials.bundle_close": (p, id) => ({ ok: materialBundles.close(String(p?.bundle_id ?? ""), id.tenantId, id.userId) }),
  /**
   * 第 78 批：开始面板“AI 读材料预填”。律师勾好材料（不勾 = 本事项最近导入的至多 12 份），AI 摘出卡片各栏的值并给出处；本机逐字核对摘句、
   * 还原真名后回给界面（界面只填空栏、标“AI 预填”）。与任务同一套事项授权（四项依据、数据级别、模型端点、席位）、令牌化、出站闸门与用量记账；
   * 立场类的栏不预填。预填出的值不在本机留存（只回界面），审计只记摘要。
   */
  "cards.prefill": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const row = cx.db.get<any>(`SELECT * FROM matters WHERE matter_id = ?`, [matter.matter_id]);
    assertAi(cx.aiBlockFor(matter.matter_id), "没有预填");
    const card = String(p?.card_title ?? "").slice(0, 60) || "开始一项工作";
    const rawFields = Array.isArray(p?.fields) ? (p.fields as any[]).slice(0, 30) : [];
    const fields = prefillableFields(
      rawFields
        .filter((f) => f && typeof f.key === "string" && /^[A-Za-z0-9_\u4e00-\u9fff-]{1,40}$/.test(f.key) && typeof f.label === "string")
        .map((f) => ({
          key: f.key,
          label: String(f.label).slice(0, 40),
          kind: ["select", "text", "long", "date", "multi", "list"].includes(f.kind) ? f.kind : "text",
          ...(Array.isArray(f.options) ? { options: f.options.map((x: unknown) => String(x).slice(0, 60)).slice(0, 30) } : {}),
          ...(typeof f.help === "string" ? { help: f.help.slice(0, 120) } : {}),
        })),
    );
    if (fields.length === 0) throw validation("这张卡没有可以从材料里预填的栏");
    const wanted = Array.isArray(p?.document_version_ids) ? (p.document_version_ids as unknown[]).map(String).slice(0, 50) : [];
    const docRows = cx.db.all<{ document_version_id: string; filename: string }>(
      `SELECT dv.document_version_id, dv.filename FROM document_versions dv
        WHERE dv.matter_id = ? AND dv.quarantined_at IS NULL AND NOT EXISTS (SELECT 1 FROM document_versions n WHERE n.supersedes = dv.document_version_id)
        ORDER BY dv.created_at DESC`,
      [matter.matter_id],
    );
    const chosen = (wanted.length > 0 ? docRows.filter((d) => wanted.includes(d.document_version_id)) : docRows).slice(0, PREFILL_MAX_DOCS);
    const docs = chosen
      .map((d) => ({
        filename: d.filename,
        text:
          cx.db.get<{ content: string }>(
            `SELECT pt.content FROM parse_versions pv JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id WHERE pv.document_version_id = ? ORDER BY pv.created_at DESC LIMIT 1`,
            [d.document_version_id],
          )?.content ?? "",
      }))
      .filter((d) => d.text.trim().length > 0);
    if (docs.length === 0) throw validation("勾选的材料里没有读得出的文字（扫描件请等识别完成）：没有预填");
    const clip = clipDocs(docs);
    const prefillId = `pfl_${randomUUID().replace(/-/g, "")}`;
    const at = new Date().toISOString();
    cx.db.run(`INSERT INTO card_prefills (prefill_id, tenant_id, user_id, matter_id, card, status, docs, created_at) VALUES (?, ?, ?, ?, ?, 'running', ?, ?)`, [prefillId, id.tenantId, id.userId, matter.matter_id, card, clip.docs.length, at]);
    const finish = (status: "done" | "failed", n: number, err: string | null) =>
      cx.db.run(`UPDATE card_prefills SET status = ?, fields = ?, error = ?, finished_at = ? WHERE prefill_id = ?`, [status, n, err, new Date().toISOString(), prefillId]);
    try {
      const msg = prefillMessages(card, fields, clip.docs);
      cx.tokens?.learnAliases(matter.matter_id, clip.docs.map((d) => d.text), id.userId);
      const sent = cx.tokens ? cx.tokens.tokenizeAll(matter.matter_id, [msg.user]) : [{ text: msg.user, replaced: 0, counts: {} }];
      const saved = selectedModelOf(cx.db, id.tenantId, id.userId, "task");
      const route = saved && cx.catalog.check(saved, "task").ok ? saved : cx.catalog.defaultFor("task");
      const r = await cx.broker.chat({
        matter: row,
        task: { tid: id.tenantId, uid: id.userId, mid: matter.matter_id, rid: prefillId },
        route,
        messages: [
          { role: "system", content: msg.system },
          { role: "user", content: sent[0]!.text },
        ],
        clientIdempotencyId: prefillId,
        // 摘字段不需要长推理：支持思考档位的路由用 low（真实 K3.1 Pro 实测：缺省档 11 份材料 125 秒、6,148 个输出 token）
        ...(cx.broker.resolveRoute(route).allowedEfforts.includes("low") ? { effort: "low" as const } : {}),
        note: sent[0]!.replaced > 0 ? `开始面板预填：发送前已替换 ${sent[0]!.replaced} 处（当事人、证件、账户、联系方式），回来后在本机还原` : "开始面板预填",
      });
      const content = String((r as { content?: unknown }).content ?? "");
      const restored = cx.tokens ? cx.tokens.restore(matter.matter_id, content).text : content;
      const values = verifyPrefill(restored, fields, clip.docs);
      finish("done", values.length, null);
      audit(cx.db, id, "cards.prefill", "matter", matter.matter_id, sha256Hex(JSON.stringify({ prefill_id: prefillId, card, docs: clip.docs.length, fields: values.length })), cx.keyctx);
      return {
        prefill_id: prefillId,
        values,
        docs: clip.docs.map((d, i) => ({ index: i, filename: d.filename })),
        clipped: clip.clipped,
        tokenized: sent[0]!.replaced,
        skipped_fields: rawFields.length - fields.length,
      };
    } catch (e) {
      finish("failed", 0, String((e as Error)?.message ?? e).slice(0, 300));
      throw e;
    }
  },
  /**
   * 重新解析（§8.1：低质量页可重扫、可人工纠正）——对既有文档版本重跑解析管线，
   * 生成新 parse_version（原件永不修改；旧解析版本保留供溯源；后续任务取最新解析版本）。
   */
  "materials.reparse": async (p, id) => {
    const docId = String(p?.document_version_id ?? "");
    const doc = cx.db.get<any>(
      `SELECT dv.* FROM document_versions dv JOIN open_matter_members mm ON mm.matter_id = dv.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
       WHERE dv.document_version_id = ? AND dv.tenant_id = ?`,
      [id.userId, docId, id.tenantId],
    );
    if (doc) cx.requireMatterWriter(cx.db, doc.matter_id, id);
    if (!doc) throw notFound("文档");
    let bytes: Buffer;
    try {
      bytes = doc.storage_mode === "import" ? cx.blobs.read(String(doc.storage_uri)) : readFileSync(String(doc.storage_uri).replace(/^file:\/\//, ""));
    } catch (e) {
      throw new DomainError("not_found", `原件不可读（${(e as Error)?.message ?? e}），无法重解析`, 404);
    }
    if (sha256Hex(bytes) !== doc.sha256) {
      throw new DomainError("hash_mismatch", "原件 hash 与登记不符（文件已变化）：请按新文档版本导入，不覆盖重解析", 422);
    }
    if (doc.quarantined_at) throw new DomainError("conflict", "该材料已隔离（带国家秘密标志），不能重新解析", 409);
    const parsed = await cx.parseAny(bytes, String(doc.filename), String(doc.mime));
    // 重新解析（例如 OCR 就绪后）才看到密级标志（复核 B3-A05）：不只拒绝新解析版本——隔离该材料：删除导入副本块、全部解析文本与派生内容，
    // 登记行标为已隔离（不能再被选入任务、交给工具或预览）；挂载原件在律师自己的文件夹里，由律师按涉密载体规定线下处理
    let reparseNotice: string | null;
    try {
      reparseNotice = cx.classifiedGate(doc.matter_id, String(doc.filename), String(doc.mime), bytes, parsed.text, String(doc.sha256), id);
    } catch (e) {
      if ((e as DomainError)?.code !== "classified_material") throw e;
      await cx.quarantineDocument(doc, "state_secret_marking", id);
      throw new DomainError(
        "classified_material",
        `重新解析发现该文件带有国家秘密标志（${(e as DomainError).detail?.level ?? ""}★）：已隔离——本产品保存的副本、解析文本与据此产生的风险卡和事实已删除，不能再用于任务。` +
          (doc.storage_mode === "mount" ? "挂载的原件仍在你的文件夹里，请按涉密载体管理规定线下处理。" : "请按涉密载体管理规定线下处理原件。"),
        422,
        { ...((e as DomainError).detail ?? {}), quarantined: true },
      );
    }
    const psvId = newId("parseVersion");
    cx.db.tx(() => {
      cx.db.run(
        `INSERT INTO parse_versions (parse_version_id, document_version_id, parser, parser_version, page_count, quality_flags, text_uri)
         VALUES (?,?,?,?,?,?,?)`,
        [psvId, docId, parsed.parser, parsed.parserVersion, parsed.pageCount, JSON.stringify(parsed.qualityFlags), `db://parse_texts/${psvId}`],
      );
      cx.db.run(`INSERT INTO parse_texts (parse_version_id, content) VALUES (?,?)`, [psvId, parsed.text]);
      cx.insertParsePages(psvId, parsed.pages);
      cx.insertOcrUncertain(psvId, parsed.uncertain);
    });
    audit(cx.db, id, "materials.reparse", "document", docId, sha256Hex(bytes), cx.keyctx);
    const low = (parsed.pages ?? []).filter((x) => x.quality !== "ok");
    return {
      parse_version_id: psvId,
      quality_flags: parsed.qualityFlags,
      chars: parsed.text.length,
      page_count: parsed.pageCount,
      pages_with_issues: low.length,
      marking_notice: reparseNotice,
      note: `已生成新解析版本（原件未修改，hash 一致；旧解析版本保留）。${ocrReady({ ocrModelPaths: cx.ocrModelPaths, mockOcr: cx.parseMock }) ? "" : "本机 OCR 未就绪：扫描/图片页按 unreadable 标记，未伪造文本。"}`,
    };
  },
  /** 材料全文（审查工作台左栏，按段落；DOCX 取段落文本，其他取最新解析文本）。原文只给可信界面。 */
  "materials.text": (p, id) => {
    const docId = String(p?.document_version_id ?? "");
    const doc = cx.db.get<any>(`SELECT * FROM document_versions WHERE document_version_id = ? AND tenant_id = ?`, [docId, id.tenantId]);
    if (!doc) throw notFound("文档");
    requireMatterAccess(cx.db, doc.matter_id, id);
    if (doc.quarantined_at) throw new DomainError("conflict", quarantineText(doc.quarantine_reason).preview, 409, { reason: doc.quarantine_reason ?? "state_secret_marking" });
    let paragraphs: string[] | null = null;
    if (String(doc.filename).toLowerCase().endsWith(".docx") && doc.storage_mode === "import") {
      try {
        const buf = cx.blobs.read(String(doc.storage_uri));
        // 自动编号照 Word 显示写在段首（第 29 批：工作台原文栏原先只有“验收”“知识产权”，没有“第四条”）；高亮按文字查找，不受前缀影响
        const labels = docxListLabels(buf);
        paragraphs = extractParagraphs(buf).map((x, i) => (labels[i] && x.text.trim() ? `${labels[i]} ${x.text}` : x.text));
      } catch {
        paragraphs = null;
      }
    }
    if (!paragraphs) {
      const t = cx.db.get<{ content: string }>(
        `SELECT pt.content FROM parse_versions pv JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id WHERE pv.document_version_id = ? ORDER BY pv.created_at DESC LIMIT 1`,
        [docId],
      );
      paragraphs = (t?.content ?? "").split(/\n/);
    }
    return { filename: doc.filename, paragraphs: paragraphs.slice(0, 20_000) };
  },
  /**
   * 全局搜索（Z3 §8.2 #31；余项续复核 RC-A-05、RC-B-06/07）：在本人能看到的全部事项、任务与交付件里按标题找，
   * 只返回命中的几条（每类至多 6 条）。代号只在内核里还原用于匹配，命中且返回的才带原文；还原按“每人每分钟一条”另记
   * search.titles_restored（不混进按事项计的“取原文”审计）。不联网。labels：界面的场景名与交付件名（按 skill: / scenario: / kind: 键）。
   */
  "search.titles": (p, id) => {
    const q = String(p?.q ?? "").slice(0, 100);
    const empty = { matters: [], runs: [], deliverables: [], materials: [], truncated: { runs: false, deliverables: false, materials: false } };
    if (!q.trim()) return empty;
    const labels: Record<string, string> = p?.labels && typeof p.labels === "object" && !Array.isArray(p.labels) ? Object.fromEntries(Object.entries(p.labels as Record<string, unknown>).filter(([, v]) => typeof v === "string").slice(0, 500).map(([k, v]) => [k, String(v).slice(0, 40)])) : {};
    const restoreFor = (matterId: string, text: string) => (cx.tokens && text.includes("〔") ? cx.tokens.restore(matterId, text) : { text, restored: 0 });
    const matters = cx.db.all<{ matter_id: string; title: string; client_name: string | null; counterparty: string | null; created_at: string; last_at: string | null }>(
      `SELECT m.matter_id, m.title, m.client_name, m.counterparty, m.created_at,
              (SELECT MAX(r.updated_at) FROM runs r WHERE r.matter_id = m.matter_id) AS last_at
         FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
        WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged' AND NOT ${IS_LIBRARY_SQL}`,
      [id.userId, id.tenantId],
    );
    const titleOf = new Map(matters.map((m) => [m.matter_id, m.title]));
    const RUN_CAP = 3000;
    const runs = cx.db.all<{ run_id: string; matter_id: string; scenario: string; updated_at: string; input_snapshot: string | null }>(
      `SELECT r.run_id, r.matter_id, r.scenario, r.updated_at, r.input_snapshot
         FROM runs r JOIN open_matter_members mm ON mm.matter_id = r.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
         JOIN matters m ON m.matter_id = r.matter_id
        WHERE r.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged' ORDER BY r.updated_at DESC LIMIT ?`,
      [id.userId, id.tenantId, RUN_CAP + 1],
    );
    const ART_CAP = 5000;
    const arts = cx.db.all<{ artifact_version_id: string; matter_id: string; kind: string; version: number; audience: string; filename: string; storage_uri: string; created_at: string }>(
      `SELECT a.artifact_version_id, a.matter_id, a.kind, a.version, a.audience, a.filename, a.storage_uri, a.created_at
         FROM artifact_versions a JOIN open_matter_members mm ON mm.matter_id = a.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
         JOIN matters m ON m.matter_id = a.matter_id
        WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged' ORDER BY a.created_at DESC LIMIT ?`,
      [id.userId, id.tenantId, ART_CAP + 1],
    );
    // 材料（第 49 批）：只认每份材料的最新版本（没有被后来的版本取代），按文件名与案卷文件夹里的相对位置找；只在本机内存里匹配
    const MAT_CAP = 5000;
    const mats = cx.db.all<{ document_version_id: string; matter_id: string; filename: string; rel_path: string | null; created_at: string }>(
      `SELECT d.document_version_id, d.matter_id, d.filename, d.rel_path, d.created_at
         FROM document_versions d JOIN open_matter_members mm ON mm.matter_id = d.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
         JOIN matters m ON m.matter_id = d.matter_id
        WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged'
          AND NOT EXISTS (SELECT 1 FROM document_versions n WHERE n.supersedes = d.document_version_id)
        ORDER BY d.created_at DESC LIMIT ?`,
      [id.userId, id.tenantId, MAT_CAP + 1],
    );
    // “第 n 版”按同一份文件（v9.4 第 25 批）：每个事项算一次
    const fileVer = new Map<string, number>();
    const byMatter = new Map<string, typeof arts>();
    for (const a of arts.slice(0, ART_CAP)) byMatter.set(a.matter_id, [...(byMatter.get(a.matter_id) ?? []), a]);
    for (const [mid, list] of byMatter) for (const r of withFileVersions(cx.db, mid, list)) fileVer.set(r.artifact_version_id, r.version);
    const cands: TitleCandidate[] = [
      ...matters.map((m) => ({ kind: "matter" as const, title: m.title, sub: [m.client_name, m.counterparty].filter(Boolean).join(" / "), at: m.last_at ?? m.created_at, ref: { matter_id: m.matter_id } })),
      ...runs.slice(0, RUN_CAP).map((r) => {
        const snap = parseJson<any>(r.input_snapshot, {});
        const skill = typeof snap?.skill === "string" ? snap.skill : null;
        const label = (skill ? labels[`skill:${skill}`] : undefined) ?? labels[`scenario:${r.scenario}`] ?? "";
        const goal = String(snap?.goal ?? "").replace(/\s+/g, " ").trim();
        const named = typeof snap?.title === "string" ? snap.title : "";
        return { kind: "run" as const, title: named || goal || label || "任务", sub: titleOf.get(r.matter_id) ?? "", extra: named ? `${label} ${goal}` : label, at: r.updated_at, ref: { run_id: r.run_id, matter_id: r.matter_id, scenario: r.scenario, skill, goal, title: named || null } };
      }),
      ...arts.slice(0, ART_CAP).map((a0) => {
        const a = { ...a0, version: fileVer.get(a0.artifact_version_id) ?? a0.version };
        const title = cx.artifactTitle(a.artifact_version_id, a.filename, a.storage_uri);
        const label = labels[`kind:${a.kind}`] ?? "";
        return { kind: "deliverable" as const, title: title ?? (label || a.filename), sub: titleOf.get(a.matter_id) ?? "", extra: `${label} ${a.filename}`, at: a.created_at, ref: { artifact_version_id: a.artifact_version_id, matter_id: a.matter_id, kind: a.kind, version: a.version, filename: a.filename, title } };
      }),
      ...mats.slice(0, MAT_CAP).map((d) => ({ kind: "material" as const, title: d.filename, sub: titleOf.get(d.matter_id) ?? "", extra: d.rel_path ?? "", at: d.created_at, ref: { document_version_id: d.document_version_id, matter_id: d.matter_id, filename: d.filename, rel_path: d.rel_path } })),
    ];
    // 代号形态的标题先在内核里还原再匹配（只在内存里；命中的才返回）
    for (const c of cands) {
      if (c.kind === "matter" || !c.title.includes("〔")) continue;
      c.title = restoreFor(String(c.ref.matter_id), c.title).text;
    }
    const hit = rankTitles(q, cands);
    let restored = 0;
    const touched = new Set<string>();
    const runsOut = hit.run.map((c) => {
      const g = restoreFor(String(c.ref.matter_id), String(c.ref.goal ?? ""));
      if (g.restored) (restored += g.restored), touched.add(String(c.ref.matter_id));
      return { run_id: c.ref.run_id, matter_id: c.ref.matter_id, matter_title: c.sub, scenario: c.ref.scenario, skill: c.ref.skill, goal: g.text.slice(0, 30), title: c.ref.title ?? null, updated_at: c.at };
    });
    const delivOut = hit.deliverable.map((c) => {
      const t = c.ref.title ? restoreFor(String(c.ref.matter_id), String(c.ref.title)) : null;
      if (t?.restored) (restored += t.restored), touched.add(String(c.ref.matter_id));
      return { artifact_version_id: c.ref.artifact_version_id, matter_id: c.ref.matter_id, matter_title: c.sub, kind: c.ref.kind, version: c.ref.version, filename: c.ref.filename, title: t?.text ?? null, created_at: c.at };
    });
    if (restored > 0) {
      const w = cx.searchRestoreWindow(id);
      w.calls += 1;
      w.restored += restored;
      for (const m of touched) w.matters.add(m);
    }
    return {
      matters: hit.matter.map((c) => ({ matter_id: c.ref.matter_id, title: c.title, sub: c.sub, last_at: c.at })),
      runs: runsOut,
      deliverables: delivOut,
      materials: hit.material.map((c) => ({ document_version_id: c.ref.document_version_id, matter_id: c.ref.matter_id, matter_title: c.sub, filename: c.ref.filename, rel_path: c.ref.rel_path ?? null, created_at: c.at })),
      truncated: { runs: runs.length > RUN_CAP, deliverables: arts.length > ART_CAP, materials: mats.length > MAT_CAP },
    };
  },
  // 表格审阅（v9.4 第 19 批 C-01）：律师建表、逐格核；Agent 经 table.get / table.fill 填；文字为令牌形态，界面还原显示
  "tables.templates": () => ({ templates: TABLE_TEMPLATES }),
  "tables.list": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    return { tables: listTables(cx.db, matter.matter_id) };
  },
  "tables.create": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const table = createTable(cx.db, { tenant_id: matter.tenant_id, matter_id: matter.matter_id, template: p?.template, columns: p?.columns, document_version_ids: p?.document_version_ids, title: p?.title, created_by: id.userId });
    audit(cx.db, id, "review_table.created", "review_table", table.table_id, sha256Hex(JSON.stringify({ template: table.template, docs: table.document_version_ids.length, columns: table.columns.length })), cx.keyctx);
    return { table };
  },
  "tables.get": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const t = getTable(cx.db, matter.matter_id, String(p?.table_id ?? ""));
    // 格子引文的页码（v9.4 第 22 批）：PDF 等按页解析的材料
    const pages = quotePages({ db: cx.db, blobs: cx.blobs, ...(cx.tokens ? { tokens: cx.tokens } : {}) }, matter.matter_id, t.cells.filter((c) => c.quote).map((c) => ({ key: `${c.document_version_id}|${c.col_key}`, document_version_id: c.document_version_id, quote: c.quote })));
    return { ...t, cells: t.cells.map((c) => (pages.has(`${c.document_version_id}|${c.col_key}`) ? { ...c, page: pages.get(`${c.document_version_id}|${c.col_key}`) } : c)) };
  },
  "tables.decide_cell": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const cell = decideCell(cx.db, matter.matter_id, id.userId, { table_id: p?.table_id, cell_id: p?.cell_id, document_version_id: p?.document_version_id, column: p?.column, decision: p?.decision, value: p?.value, expected_updated_at: p?.expected_updated_at });
    // 审计只记格子号与决定（不记值）
    audit(cx.db, id, "review_cell.decided", "review_cell", cell.cell_id, sha256Hex(JSON.stringify({ state: cell.state })), cx.keyctx);
    return { cell };
  },
  "tables.export": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    const r = exportTable({ db: cx.db, blobs: cx.blobs, tokens: cx.tokens }, matter.matter_id, String(p?.table_id ?? ""), id.userId);
    audit(cx.db, id, "review_table.exported", "artifact_version", r.artifact_version_id, sha256Hex(JSON.stringify({ rows: r.rows })), cx.keyctx);
    return r;
  },
  // 表格审阅残余（v9.4 第 20 批，C1 §3.3）：自建列、格子看原文、推为事实、据此起草、台账设提醒
  "tables.add_column": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const table = addColumn(cx.db, matter.matter_id, String(p?.table_id ?? ""), { label: p?.label, hint: p?.hint, format: p?.format, options: p?.options, when: p?.when });
    audit(cx.db, id, "review_table.column_added", "review_table", table.table_id, sha256Hex(JSON.stringify({ columns: table.columns.length })), cx.keyctx);
    return { table };
  },
  "tables.remove_column": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const table = removeColumn(cx.db, matter.matter_id, String(p?.table_id ?? ""), String(p?.column ?? ""), p?.confirm === true);
    audit(cx.db, id, "review_table.column_removed", "review_table", table.table_id, sha256Hex(JSON.stringify({ columns: table.columns.length })), cx.keyctx);
    return { table };
  },
  "tables.cell_context": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    return cellContext({ db: cx.db, blobs: cx.blobs, ...(cx.tokens ? { tokens: cx.tokens } : {}) }, matter.matter_id, String(p?.table_id ?? ""), String(p?.cell_id ?? ""));
  },
  "tables.push_facts": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const r = pushCellsToFacts({ db: cx.db, blobs: cx.blobs, ...(cx.tokens ? { tokens: cx.tokens } : {}) }, { tenantId: matter.tenant_id, matterId: matter.matter_id, userId: id.userId }, String(p?.table_id ?? ""), p?.cell_ids);
    audit(cx.db, id, "review_table.facts_pushed", "review_table", String(p?.table_id ?? ""), sha256Hex(JSON.stringify(r)), cx.keyctx);
    return r;
  },
  "tables.draft": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    const r = draftFromTable({ db: cx.db, blobs: cx.blobs, tokens: cx.tokens }, matter.matter_id, String(p?.table_id ?? ""), id.userId);
    audit(cx.db, id, "review_table.drafted", "artifact_version", r.artifact_version_id, sha256Hex(JSON.stringify({ open: r.open })), cx.keyctx);
    return r;
  },
  "tables.reminder_candidates": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    return { candidates: ledgerReminderCandidates(cx.db, matter.matter_id, String(p?.table_id ?? ""), localToday()) };
  },
  // 材料初判（v9.4 第 22 批，C1 #28）：本机按规则认文书类型、合同类型与篇幅，只做建议，不调用 AI、不改原件
  "materials.triage": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    return { items: triageMatter(cx.db, matter.matter_id) };
  },
  "facts.list": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const { tokens } = cx;
    const facts = listFacts(cx.db, matter.matter_id, { run_id: p?.run_id, status: p?.status });
    // 事实引文的页码（v9.4 第 22 批）：PDF 等按页解析的材料
    const pages = quotePages({ db: cx.db, blobs: cx.blobs, ...(cx.tokens ? { tokens: cx.tokens } : {}) }, matter.matter_id, facts.filter((f) => f.anchor_status === "located").map((f) => ({ key: f.fact_id, document_version_id: f.document_version_id ?? null, start: (f as { anchor_start?: number | null }).anchor_start ?? null, quote: f.quote ?? null })));
    // 第 79 批：引文压到扫描件认不准的字上，界面标“原件识别不清”
    const ocr = factOcrFlags(
      cx.db,
      facts.map((f) => ({ fact_id: f.fact_id, document_version_id: f.document_version_id ?? null, quote: f.quote ?? null })),
      tokens ? (q) => tokens.restore(matter.matter_id, q).text : undefined,
    );
    return { facts: facts.map((f) => ({ ...f, ...(pages.has(f.fact_id) ? { page: pages.get(f.fact_id) } : {}), ...(ocr.has(f.fact_id) ? { ocr_unclear: ocr.get(f.fact_id) } : {}) })) };
  },
  "facts.decide": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const was = cx.db.get<{ statement: string; status: string }>(`SELECT statement, status FROM matter_facts WHERE fact_id = ? AND matter_id = ?`, [String(p?.fact_id ?? ""), matter.matter_id]);
    const fact = cx.db.tx(() => {
      const f = decideFact(cx.db, matter.matter_id, id.userId, { fact_id: p?.fact_id, decision: p?.decision, statement: p?.statement });
      // V55 06 §5.2：留下改之前的写法，稿子里还照旧写着的段落据此标“依据已变”
      if (was && (f.status === "rejected" ? was.status !== "rejected" : f.statement !== was.statement)) noteFactChange(cx.pageDeps(id), { matterId: matter.matter_id, userId: id.userId, factId: f.fact_id, was: was.statement, now: f.status === "rejected" ? null : f.statement });
      return f;
    });
    // 第 74 批（D9）：团队共享事项里确认 / 驳回的事实照常经同步发给同事（经同步收下的同一行原本不再发出）
    markFactWrite(cx.db, matter.matter_id, fact.fact_id);
    audit(cx.db, id, "fact.decided", "fact", fact.fact_id, sha256Hex(JSON.stringify({ status: fact.status })), cx.keyctx);
    return { fact };
  },
  "documents.patch": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    const r = applyStructuredPatches({ db: cx.db, blobs: cx.blobs, tokens: cx.tokens }, {
      matter_id: matter.matter_id,
      document_version_id: String(p?.document_version_id ?? ""),
      patches: Array.isArray(p?.patches) ? p.patches : [],
      created_by: id.userId,
      run_id: typeof p?.run_id === "string" ? p.run_id : null,
    });
    // 审计只记摘要（补丁条数与结果），不记正文
    audit(cx.db, id, r.status === "applied" ? "document.patch_applied" : "document.patch_preview", "document_version", String(p?.document_version_id ?? ""), sha256Hex(JSON.stringify({ n: Array.isArray(p?.patches) ? p.patches.length : 0, status: r.status })), cx.keyctx);
    return r;
  },
  /**
   * 可信界面渲染用：代号 → 原文（本人对事项有访问权；内核 API 只对主进程与渲染层开放，Agent 与执行域无法调用）。
   * 隐私安全审查 P1-5：按（成员, 事项）计量——每分钟调用与还原条数有上限（界面渲染远低于此；超限说明有程序在批量取原文），
   * 还原记“事项内容审计”（只记条数，不记代号与原文），同一成员同一事项按分钟合并为一条。
   */
  /**
   * 发送视图（v9.2 §3.4；Y4 #15）：某份材料令牌化之后模型会看到的前若干字、代号位置与疑似未替换姓名的位置。
   * 与出站闸门同一套令牌化器预跑（不写回、不出站）；不返回代号真值——界面悬停时经受审计、限量的 matters.tokens.restore 逐个还原。
   */
  "materials.send_preview": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    const level = dataLevelOf(matter.confidentiality, matter.consent_status);
    const r = sendPreview(cx.db, cx.tokens, matter.matter_id, String(p?.document_version_id ?? ""), level === "L3a" || matter.full_pseudonym === 1);
    if (!r) throw notFound("材料");
    return r;
  },
});

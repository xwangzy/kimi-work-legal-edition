/**
 * 成果：复核、风险卡、引用、导出、交付与待办。
 */
import { CITATIONS_CASES_CHECK_KEY, artifactCitationBlock, artifactText } from "../../services/artifact-citations.ts";
import { DomainError, forbidden, newId, sha256Hex, validation } from "@zr-legal/domain";
import { TEMPLATE_PLACEHOLDER } from "../../services/firm-templates.ts";
import { assertNotSample } from "../../services/sample-matter.ts";
import { assertSignable, returnNote } from "../../services/signoff.ts";
import { buildRedlineFromCards, cardCells, cardPages, counterChanges, decideBatch, decideRiskCard, exportReviewTable, listRiskCards, previewRedlineFromCards, rejectMissingCard, riskCardProgress, setRiskCardNature } from "../../services/review-cards.ts";
import { canonicalJson, sha256B64 } from "@zr-legal/keys";
import { createTodo, deleteTodo, derivedTodos, listTodos, updateTodo } from "../../services/matter-todos.ts";
import { currentTenantEpoch } from "../../devices.ts";
import { deriveReviewFlow, headsNow, isTeamMatter, markLocalWrite, nextReviewSeq, reconcileArtifactStatus, reviewNoteOf, signDelivery, writeReviewEvent } from "../../services/review-flow.ts";
import { followUpChain } from "../../executor/executor.ts";
import { hasExternalExport } from "../../services/external-export.ts";
import { hasOutlineUnconfirmed, outlineUnconfirmedReason } from "../../services/argument-outlines.ts";
import { isHeldArtifact } from "../../services/word-import.ts";
import { latestVersionOf, withFileVersions } from "../../services/artifact-lineage.ts";
import { markPrintHtml, renderDocxHtml, renderDocxPrintHtml, renderXlsxHtml } from "@zr-legal/docx-engine";
import { markSeen } from "../../services/home-inbox.ts";
import { materialIdsRead, materialsCheckOf } from "../../services/material-reads.ts";
import { noteDeliverableApproved, noteDeliverableExported } from "../../services/activity-outbox.ts";
import { placeholdersOf } from "../../services/placeholders.ts";
import { redlineAuthorOf } from "../../services/doc-style.ts";
import { runIsLocal } from "../../services/run-ownership.ts";
import { writeExportFile } from "../../services/export-file.ts";
import { type Handler, artifactCitationsFor, artifactFactsFor, artifactOut, audit, parseJson, requireArtifact, requireMatterAccess } from "../model.ts";
import type { ApiContext } from "./context.ts";

export const reviewHandlers = (cx: ApiContext): Record<string, Handler> => ({
  // ─── 成果（§15.2 artifacts.revisions：冲突返回冲突状态，不静默覆盖） ───
  "artifacts.list": async (p, id) => {
    const matterId = String(p?.matter_id ?? "");
    requireMatterAccess(cx.db, matterId, id);
    // 第 74 批（D-327）：团队共享事项的复核进度要写同事的真实姓名——名单先取一次（两分钟内取过的直接用，取不到用缓存）
    if (isTeamMatter(cx.db, matterId)) await cx.warmRoster(id);
    // 带上所属任务的场景、方法模板与开始时刻（Astra M-3：交付件按“事项 → 一次任务”分组，律师关心的是这次要交出去的那几份）；
    // 任务名与任务说明前 60 字（第 27 批，评审 U3-09：没有内容标题的助手草稿用任务名命名，不再都叫“助手草稿”；只在本机显示）
    const rows = cx.db.all<Record<string, unknown>>(
      `SELECT a.artifact_version_id, a.run_id, a.kind, a.version, a.audience, a.status, a.filename, a.sha256, a.created_at, a.storage_uri, a.lineage,
              r.scenario AS run_scenario, json_extract(CASE WHEN json_valid(r.input_snapshot) THEN r.input_snapshot ELSE '{}' END, '$.skill') AS run_skill, json_extract(CASE WHEN json_valid(r.input_snapshot) THEN r.input_snapshot ELSE '{}' END, '$.skill_primary_output') AS run_primary, r.created_at AS run_created_at,
              json_extract(CASE WHEN json_valid(r.input_snapshot) THEN r.input_snapshot ELSE '{}' END, '$.title') AS run_title,
              substr(json_extract(CASE WHEN json_valid(r.input_snapshot) THEN r.input_snapshot ELSE '{}' END, '$.goal'), 1, 60) AS run_goal
         FROM artifact_versions a LEFT JOIN runs r ON r.run_id = a.run_id
        WHERE a.matter_id = ? ORDER BY a.kind, a.version DESC`,
      [matterId],
    );
    // 第 74 批（D-327）：团队共享事项的复核进度（交给谁、谁提交、谁签发；本机按事件推算的缓存）
    const flows = isTeamMatter(cx.db, matterId)
      ? new Map(cx.db.all<{ artifact_version_id: string; assignee_id: string | null; submitted_by: string | null; approved_by: string | null; sent_by: string | null; sent_at: string | null }>(`SELECT artifact_version_id, assignee_id, submitted_by, approved_by, sent_by, sent_at FROM artifact_review_state WHERE matter_id = ?`, [matterId]).map((f) => [f.artifact_version_id, f]))
      : null;
    const nameOf = (u: string | null) => (u ? (u === id.userId ? "你" : (cx.realNameOf(u, id.tenantId) ?? null)) : null);
    // 交付件按内容命名（UIUX 增量评审 D-2）：Markdown/文本成果取第一行标题（令牌形态，界面还原代号）；成果不可变，按版本缓存
    return {
      // version 为这份文件的第几版、is_latest 为是否最新（v9.4 第 25 批：按同一份文件，不按种类）
      artifacts: withFileVersions(cx.db, matterId, rows as any[]).map(({ storage_uri, lineage: _l, ...r }) => {
        const f = flows?.get(String(r.artifact_version_id));
        return {
          ...r,
          title: cx.artifactTitle(String(r.artifact_version_id), String(r.filename), String(storage_uri)),
          ...(f ? { review: { assignee_name: nameOf(f.assignee_id), assignee_is_me: f.assignee_id === id.userId, submitted_by_name: nameOf(f.submitted_by), approved_by_name: nameOf(f.approved_by), sent_by_name: nameOf(f.sent_by), sent_at: f.sent_at } } : {}),
        };
      }),
    };
  },
  /**
   * 下载（导出）成果：先核对登记的字节 hash（令牌形态），再按事项令牌表还原代号（第 02 篇 §8.4“导出时还原”；export-restore.ts）。
   * 返回的是还原后的文件；登记 hash 仍指令牌形态的字节，还原后的 hash 另行给出。导出记审计（只记次数与条数）。
   */
  "artifacts.download": (p, id) => {
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    markSeen(cx.db, art as any, id.userId);
    const restore = p?.restore !== false;
    // 应用内预览（restore:false，只显示代号形态）照常；还原真名的导出在被停用的电脑上不再提供（复核 R15A-04）
    if (restore) cx.assertNotRevokedForExport("下载成果");
    const f = cx.exportFileOf(art, id, { restore, asDocx: p?.as === "docx" });
    const { bytes: out, filename } = restore ? cx.internalCopy(art, id, f) : f;
    const changed = !out.equals(f.stored);
    // 桌面客户端：导出直写到律师选定的位置（还原真名的明文只落在那里；Y5 P1-4）；预览（restore:false）不接受保存位置
    const saved = p?.save_path && restore ? writeExportFile(String(p.save_path), out, cx.config.workspaceDir) : null;
    if (saved) audit(cx.db, id, "artifact.saved", "artifact", art.artifact_version_id, sha256Hex(out), cx.keyctx);
    return {
      filename: saved?.name ?? filename,
      sha256: art.sha256,
      exported_sha256: changed ? sha256Hex(out) : art.sha256,
      tokens_restored: f.restored,
      unresolved_tokens: f.unresolved,
      size_bytes: out.length,
      ...(saved ? { saved: true } : { data_base64: out.toString("base64") }),
    };
  },
  /**
   * 导出 PDF 用的打印页（第 29 批：律师指定要 PDF）。与“下载 Word”同一份文件——还原真名、套本机文书版式（递交法院的文书不套函头）——
   * 再按文书版式排成打印页；桌面端主进程交给 Chromium 打印成 PDF 并写到律师选定的位置。只收 Word 成果；每页带内部稿标识（V55 G0③）。
   * 只给可信界面（与下载同一口径）：被停用的电脑不提供；记审计。
   */
  "artifacts.print_html": (p, id) => {
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    if (!/\.docx$/i.test(String(art.filename))) throw new DomainError("unsupported_file", "只有 Word 成果可以导出 PDF；表格请下载 Excel", 422);
    if (art.kind === "revision_draft") throw new DomainError("unsupported_file", "修订稿带修订痕迹，不能直接导出 PDF：在成果页处理完修改并签发后，导出清洁稿的 PDF", 422);
    cx.assertNotRevokedForExport("导出 PDF");
    const d = cx.exportFileOf(art, id, { restore: true, asDocx: false });
    const name = d.filename.replace(/\.docx$/i, "");
    let html: string;
    try {
      html = markPrintHtml(renderDocxPrintHtml(d.bytes, name));
    } catch (e) {
      throw new DomainError("unsupported_file", `这份文件导出不了 PDF：${(e as Error).message.slice(0, 80)}`, 422);
    }
    audit(cx.db, id, "artifact.print_pdf", "artifact", art.artifact_version_id, sha256Hex(html), cx.keyctx);
    return { filename: `${name}.pdf`, html };
  },
  /** Office 成果的应用内预览（UIUX P0-3）：内核渲染为白名单 HTML（修订显示为插入/删除，批注列在文末）；代号由界面在隔离框架内还原。 */
  "artifacts.render_html": (p, id) => {
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    markSeen(cx.db, art as any, id.userId);
    const buf = cx.blobs.read(String(art.storage_uri));
    if (sha256Hex(buf) !== art.sha256) throw new DomainError("hash_mismatch", "成果文件 hash 与登记不符（完整性校验失败）", 500);
    const name = String(art.filename).toLowerCase();
    try {
      if (name.endsWith(".docx")) {
        const r = renderDocxHtml(buf);
        return { filename: art.filename, kind: "docx", html: r.html, summary: { paragraphs: r.paragraphs, revisions: r.revisions, comments: r.comments, truncated: r.truncated } };
      }
      if (name.endsWith(".xlsx")) {
        const r = renderXlsxHtml(buf);
        // V41 第 67 批：html 里每张表一个 section.kwl-sheet（界面据此做表签）；summary 加表名与隐藏表数（只加字段，旧界面照常）
        return { filename: art.filename, kind: "xlsx", html: r.html, summary: { sheets: r.sheets, truncated: r.truncated, sheet_names: r.sheetNames, hidden_sheets: r.hiddenSheets } };
      }
    } catch (e) {
      throw new DomainError("unsupported_file", `文件无法预览（${(e as Error).message.slice(0, 80)}），请下载后用 Word 或 Excel 打开`, 422);
    }
    throw new DomainError("unsupported_file", "该格式不支持应用内预览", 422);
  },
  "artifacts.revisionOps": (p, id) => {
    const art = artifactOut(requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id));
    const ops = art.manifest?.revision_ops;
    const baseline = art.manifest?.baseline;
    if (!ops || !baseline) throw new DomainError("not_found", "该成果不含修订指令（非修订稿）", 404);
    return {
      baselineHash: baseline,
      ops,
      writeback_contract: {
        on_anchor_mismatch: "停止并转人工，不覆盖原件",
        author_marking: "修订作者区分 AI 建议与律师批准（§2.3）",
      },
    };
  },
  // ─── 复核与签发（§2.4/§2.5：三态分明；签发绑定最终字节 hash） ───
  "review.submit": (p, id) => {
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    cx.requireMatterWriter(cx.db, art.matter_id, id);
    if (art.status !== "draft") throw new DomainError("conflict", `当前状态 ${art.status} 不能提交复核`, 409);
    if (isTeamMatter(cx.db, art.matter_id) && isHeldArtifact({ db: cx.db }, art.artifact_version_id)) throw new DomainError("conflict", "这一版来自外部回稿，还只在你的电脑上。先点“给同事看”，再交复核", 409, { reason: "held" });
    // 第 74 批（D-327）：团队共享事项“交给谁复核”——写一条设备签名的提交事件，随事项同步；对方电脑按事件推算出“等你复核”
    if (isTeamMatter(cx.db, art.matter_id)) {
      const assignee = cx.reviewAssignee(art.matter_id, p?.assignee, id);
      cx.db.tx(() => {
        writeReviewEvent(cx.chainDeps(id), { matterId: art.matter_id, artifactVersionId: art.artifact_version_id, sha256: art.sha256, kind: "submit", author: id.userId, assignee, note: typeof p?.note === "string" ? p.note : null });
        cx.db.run(`UPDATE artifact_versions SET status = 'pending_review' WHERE artifact_version_id = ? AND status = 'draft'`, [art.artifact_version_id]);
        reconcileArtifactStatus(cx.chainDeps(id), art.matter_id, art.artifact_version_id);
      });
      audit(cx.db, id, "artifact.submit_review", "artifact", art.artifact_version_id, sha256Hex(JSON.stringify({ assignee })), cx.keyctx);
      const who = assignee === id.userId ? "你自己" : (cx.realNameOf(assignee, id.tenantId) ?? "同事");
      return { artifact_version_id: art.artifact_version_id, status: "pending_review", assignee, assignee_name: cx.realNameOf(assignee, id.tenantId), lawyer_note: `已交给${who}复核：同步后会出现在${assignee === id.userId ? "你的" : "他的"}待办里` };
    }
    cx.db.run(`UPDATE artifact_versions SET status = 'pending_review' WHERE artifact_version_id = ? AND status = 'draft'`, [art.artifact_version_id]);
    audit(cx.db, id, "artifact.submit_review", "artifact", art.artifact_version_id, undefined, cx.keyctx);
    return { artifact_version_id: art.artifact_version_id, status: "pending_review" };
  },
  /** 第 74 批（D-327）：团队共享事项里待复核的成果改交给另一位负责人或可签发成员（提交人、负责人或可签发成员）。 */
  "review.assign": (p, id) => {
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    cx.requireMatterWriter(cx.db, art.matter_id, id);
    if (!isTeamMatter(cx.db, art.matter_id)) throw validation("只有团队共享事项能改交给同事复核", { reason: "not_team" });
    if (art.status !== "pending_review") throw new DomainError("conflict", "这份成果现在不在等签发：不能改交给别人", 409);
    const flow = deriveReviewFlow(cx.chainDeps(id), art);
    if (flow.submitted_by !== id.userId && !cx.issuerNow(art.matter_id, id)) throw forbidden("只有提交复核的人、负责人或可签发的同事能改交给别人");
    const assignee = cx.reviewAssignee(art.matter_id, p?.assignee, id);
    cx.db.tx(() => {
      writeReviewEvent(cx.chainDeps(id), { matterId: art.matter_id, artifactVersionId: art.artifact_version_id, sha256: art.sha256, kind: "assign", author: id.userId, assignee });
      reconcileArtifactStatus(cx.chainDeps(id), art.matter_id, art.artifact_version_id);
    });
    audit(cx.db, id, "artifact.review_assign", "artifact", art.artifact_version_id, sha256Hex(JSON.stringify({ assignee })), cx.keyctx);
    return { artifact_version_id: art.artifact_version_id, status: "pending_review", assignee, assignee_name: cx.realNameOf(assignee, id.tenantId) };
  },
  /** 第 74 批（D-327）：团队共享事项里撤回复核（提交人、负责人或可签发成员）：回到草稿，同事电脑上的“等你复核”随之消失。 */
  "review.withdraw": (p, id) => {
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    cx.requireMatterWriter(cx.db, art.matter_id, id);
    if (!isTeamMatter(cx.db, art.matter_id)) throw validation("只有团队共享事项能撤回复核", { reason: "not_team" });
    if (art.status !== "pending_review") throw new DomainError("conflict", "这份成果现在不在等签发：没有可撤回的提交", 409);
    const flow = deriveReviewFlow(cx.chainDeps(id), art);
    if (flow.submitted_by !== id.userId && !cx.issuerNow(art.matter_id, id)) throw forbidden("只有提交复核的人、负责人或可签发的同事能撤回");
    cx.db.tx(() => {
      writeReviewEvent(cx.chainDeps(id), { matterId: art.matter_id, artifactVersionId: art.artifact_version_id, sha256: art.sha256, kind: "withdraw", author: id.userId });
      cx.db.run(`UPDATE artifact_versions SET status = 'draft' WHERE artifact_version_id = ? AND status = 'pending_review'`, [art.artifact_version_id]);
      reconcileArtifactStatus(cx.chainDeps(id), art.matter_id, art.artifact_version_id);
    });
    audit(cx.db, id, "artifact.review_withdraw", "artifact", art.artifact_version_id, undefined, cx.keyctx);
    return { artifact_version_id: art.artifact_version_id, status: "draft" };
  },
  /**
   * 本次任务的材料有没有读全（Astra M-2）：任务登记的 materials.loaded 里有没读到的、或读到的少于要求的。
   * 有缺口时签发须勾选“缺口已告知客户”（checklist.gaps_disclosed），并写进签发留痕。
   */
  "review.completeness": async (p, id) => {
    const art = artifactOut(requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id));
    if (isTeamMatter(cx.db, art.matter_id)) await cx.warmRoster(id);
    // 完整性单（§5.3）：材料覆盖 / 建议处理 / 引用核验 / 未决项 / 受众 / 确切文件 hash / 数据去向
    let materials: Record<string, unknown> = { note: "非任务产出" };
    let citations: Record<string, unknown> = { note: "无引用核验记录" };
    let unverifiedOffline = 0;
    if (art.run_id) {
      const evs = cx.db.all(
        `SELECT type, payload FROM run_events WHERE run_id = ? AND type IN ('materials.loaded','citations.verified') ORDER BY seq`,
        [art.run_id],
      );
      let loadedPayload: Record<string, unknown> | null = null;
      for (const e of evs as any[]) {
        const payload = parseJson<any>(e.payload, {});
        if (e.type === "materials.loaded") loadedPayload = payload;
        if (e.type === "citations.verified") {
          citations = { total: payload.total, intercepted: payload.intercepted, unverified_offline: payload.unverified_offline ?? 0, as_of: payload.as_of };
          unverifiedOffline = Number(payload.unverified_offline ?? 0);
        }
      }
      // 第 71 批 D1：没勾材料（D-183）按实际读过的份数写，读取记录含追问链上此前各轮（同一会话里读过的不再读）
      // 第 74 批 FX4（P2-2）：任务在另一台电脑上执行——没勾材料时的逐份读取记录只在那台电脑上（工具账本不同步），不在这里按 0 份算
      const runBy = cx.db.get<{ created_by: string }>(`SELECT created_by FROM runs WHERE run_id = ?`, [String(art.run_id)])?.created_by ?? null;
      const elsewhere = runBy !== null && !runIsLocal(cx.db, String(art.run_id), cx.keyctx.device.deviceId);
      if (loadedPayload && elsewhere && !(Number(loadedPayload.requested ?? 0) > 0)) {
        const mine = runBy === id.userId;
        materials = { on_demand: true, tracked: false, elsewhere: { by_name: mine ? null : cx.personNameOf(runBy, id.tenantId), mine } };
      } else if (loadedPayload) {
        const readIds = Number(loadedPayload.requested ?? 0) > 0 ? new Set<string>() : materialIdsRead(cx.db, followUpChain(cx.db, String(art.run_id)));
        materials = materialsCheckOf(loadedPayload, readIds, (docId) => cx.db.get<{ filename: string }>(`SELECT filename FROM document_versions WHERE document_version_id = ? AND matter_id = ?`, [docId, art.matter_id])?.filename ?? null);
      }
    }
    let fileOk = false;
    let placeholders: ReturnType<typeof placeholdersOf> = { total: 0, kinds: [] };
    try {
      const bytes = cx.blobs.read(String(art.storage_uri));
      fileOk = sha256Hex(bytes) === art.sha256;
      const text = fileOk ? artifactText(String(art.filename), bytes) : "error";
      if (text !== "format" && text !== "error") placeholders = placeholdersOf(text);
    } catch {
      fileOk = false;
    }
    const openItems = Array.isArray(art.open_items) ? art.open_items : [];
    const latest = { v: latestVersionOf(cx.db, art) }; // 同一份文件的最新版（v9.4 第 25 批：原来按种类，别的任务的同类成果会把它算成旧版）
    const egressSummary = art.run_id ? cx.egressSummaryOf(art.run_id) : null;
    // “你来核对”（v9.2 §4.4；Y4 §5 D-3）：取本任务所用方法模板的质量自检清单；勾选只记录人工核对，不代表系统验证
    const { skillId, items: lawyerChecklist } = cx.lawyerChecklistOf(art.run_id);
    const artCitations = artifactCitationsFor(cx.db, cx.blobs, cx.lawdb, art as any);
    return {
      artifact_version_id: art.artifact_version_id,
      matter_id: art.matter_id,
      // 复核页“查看任务过程”入口（复核 B13-U10）
      run_id: art.run_id ?? null,
      filename: art.filename,
      sha256: art.sha256,
      status: art.status,
      audience: art.audience,
      kind: art.kind,
      // 界面显示这份文件的第几版（版本号按种类编号，跨文件连续）
      version: withFileVersions(cx.db, art.matter_id, [art])[0]!.version,
      is_latest_version: art.version === latest.v,
      completeness: {
        materials,
        citations,
        open_items: openItems,
        file_integrity: fileOk ? "ok" : "FAILED",
        audience_check: art.audience === "internal" ? "内部稿（不得外发）" : "受众净化待确认",
        ai_marking: "显式（文档属性含 AI 辅助起草标识）",
        egress: egressSummary,
        // 成果文件自身的引用核验（第 13 批）：签发门禁同一判定
        artifact_citations: artCitations,
        // 本次运行在材料里核到的离线案号（第 14 批第二轮复核 R2B-27：与成果里的案号同一口径——逐个核对并勾选后可签发）
        run_case_offline: unverifiedOffline,
      },
      // sha256：签发时带回，清单在复核页打开后变了（方法包更新）就拒签（复核 Q3-06）
      lawyer_checklist: { skill: lawyerChecklist.length ? skillId : null, items: lawyerChecklist, sha256: sha256Hex(JSON.stringify(lawyerChecklist)) },
      // 材料缺口（Astra M-2）：有缺口时签发须勾选“缺口已告知客户”
      material_gaps: cx.materialGapCount(cx.db, art.run_id ?? null),
      material_gap_files: cx.materialGaps(cx.db, art.run_id ?? null).files,
      // 页级读不清（v9.3 主文 §9 第 9 项，按建议默认：只列出、不要求勾选）：本次任务用到的材料里识别不清或读不出的页
      partial_pages: cx.partialPages(cx.db, art.run_id ?? null),
      read_truncated: cx.truncatedReads(cx.db, art.run_id ?? null),
      // 复核人（Astra M-2）：签发区显示“复核人：{姓名}”——这台电脑的本人（本人没有签发权时不显示）；已签发、已退回的显示签发人、退回人。
      // 姓名不认识时为 null（界面写“本所其他成员”），不回落成成员编号（复核 RB16B-06/09）
      reviewer: (() => {
        try {
          cx.requireIssuerRole(cx.db, art.matter_id, id);
          return { name: cx.displayNameOf(id.userId, null) };
        } catch {
          return null;
        }
      })(),
      // 第 74 批（D-327）：团队共享事项的复核进度（谁提交、交给谁、谁签发、谁发出；按事件推算）；个人事项为 null
      review_flow: cx.reviewFlowOut(art, id),
      approved_by: (() => {
        const a = cx.db.get<{ approver_id: string; created_at: string; checklist: string | null }>(`SELECT approver_id, created_at, checklist FROM approvals WHERE artifact_version_id = ? AND decision = 'approved' ORDER BY created_at DESC LIMIT 1`, [art.artifact_version_id]);
        // 不确认论点就签发的理由（10-23 拍板“理由进签发记录”；v9.4 第 25 批走查：记下了却没处显示）
        const reason = parseJson<Record<string, unknown>>(a?.checklist ?? null, {})?.outline_unconfirmed_reason;
        return a ? { name: cx.personNameOf(a.approver_id, id.tenantId), at: a.created_at, outline_unconfirmed_reason: typeof reason === "string" && reason ? reason : null } : null;
      })(),
      rejected_by: (() => {
        if (art.status !== "rejected") return null;
        const a = cx.db.get<{ approver_id: string; created_at: string }>(`SELECT approver_id, created_at FROM approvals WHERE artifact_version_id = ? AND decision = 'rejected' ORDER BY created_at DESC LIMIT 1`, [art.artifact_version_id]);
        return a ? { name: cx.personNameOf(a.approver_id, id.tenantId), at: a.created_at } : null;
      })(),
      // “看最新版本”直达最新版的复核页（复核 RB16B-07）
      latest_artifact_version_id:
        art.version === latest.v
          ? art.artifact_version_id
          : (cx.db.get<{ id: string }>(`SELECT artifact_version_id AS id FROM artifact_versions WHERE matter_id = ? AND kind = ? AND audience = ? AND lineage IS ? ORDER BY version DESC LIMIT 1`, [art.matter_id, art.kind, art.audience, art.lineage ?? null])?.id ?? null),
      // 论点未经确认（10-23 拍板）：签发必过项——写一句不确认就签发的理由（进签发记录），或回任务页确认论点后重新生成
      outline_unconfirmed: hasOutlineUnconfirmed(openItems),
      // 待补占位（第 28 批）：【待填】【待确认】等还在文件里——签发须勾选“已知悉，发出前补齐”
      placeholders,
      blockers: [
        ...(fileOk ? [] : ["文件完整性校验失败"]),
        ...(openItems.length > 0 ? ["存在未决项，签发人须逐项确认"] : []),
        ...(hasOutlineUnconfirmed(openItems) ? ["论点与依据没经你确认就产出了这份成果：须写一句不确认就签发的理由（会写进签发记录），或回任务页确认论点后重新生成"] : []),
        ...(placeholders.total > 0 ? [`文件里还有 ${placeholders.total} 处待补占位（${placeholders.kinds.slice(0, 3).map((k) => k.text).join("、")}等）：发出前须补齐，签发时勾选“已知悉”`] : []),
        ...(unverifiedOffline > 0 ? [`材料里有 ${unverifiedOffline} 个案号系统离线无法核实，须逐个在裁判文书网等官方来源核对并勾选后才能签发`] : []),
        ...(artCitations && artCitations.wrong > 0 ? [`成果里有 ${artCitations.wrong} 条引用核对不通过（条号不存在、已改号或当时没有有效版本），改正后再签发`] : []),
        ...(artCitations && artCitations.unverified_offline > 0 ? [`成果里有 ${artCitations.unverified_offline} 个案号系统离线无法核实，须逐个核对并勾选后才能签发`] : []),
        ...(artCitations && artCitations.outside_registry > 0 ? [`成果里有 ${artCitations.outside_registry} 条引用系统没法核对（不在本机法规库里，或款项、适用版本对不上），须逐条人工核对并勾选后才能签发`] : []),
        ...(artCitations && !artCitations.checked ? ["这份文件的引用系统没有核对（格式不认识或读取出错），须人工核对并勾选后才能签发"] : []),
        ...(artCitations && (artCitations.unsupported ?? 0) > 0 ? [`成果里有 ${artCitations.unsupported} 条引用你标为不支持，改正后再签发`] : []),
        ...(artCitations && (artCitations.support_pending ?? 0) > 0 ? [`成果里有 ${artCitations.support_pending} 条引用的支持性待你逐条确认（确认支持或我已知悉）`] : []),
        ...(artCitations && (artCitations.timing ?? 0) > 0 ? [`成果里有 ${artCitations.timing} 条引用要按事件时点或地域核对，须逐条核对并勾选后才能签发`] : []),
        ...(art.version === latest.v ? [] : ["已有更新版本，本版不得签发（批准不跨版本）"]),
      ],
    };
  },
  /**
   * 论断—依据对照（v9.4 第 20 批 C-03）：成果里每处引用的论断原句、条文原文、三层状态与律师的逐条决定。
   * 只读；执行页右栏“引用”与成果预览角标用。
   */
  "artifacts.citations": (p, id) => {
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    // 第 74 批（D9）：事实的确认人按姓名（团队事项里同事确认的，作者电脑上显示“某某确认”）
    const facts = artifactFactsFor(cx.db, cx.blobs, art as any).map((m) => ({ ...m, facts: m.facts.map((f) => ({ ...f, decided_by_name: f.decided_by ? cx.personNameOf(f.decided_by, id.tenantId) : null, decided_by_me: f.decided_by === id.userId })) }));
    return { citations: artifactCitationsFor(cx.db, cx.blobs, cx.lawdb, art as any), facts };
  },
  /** 律师逐条决定一处引用的支持性（确认支持 / 标为不支持 / 我已知悉；decision 为 null 即撤回）。只对未签发的版本；审计不记引用原文。 */
  "citations.decide": (p, id) => {
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    cx.requireMatterWriter(cx.db, art.matter_id, id);
    if (!["draft", "pending_review", "pending_verification"].includes(String(art.status))) throw new DomainError("conflict", "这份成果已签发或已退回，不能再改引用的决定", 409);
    const key = String(p?.cite_key ?? "");
    const decision = p?.decision ?? null;
    if (decision !== null && !["supported", "unsupported", "acknowledged"].includes(decision)) throw validation("decision 须为 supported / unsupported / acknowledged 或 null");
    const ac = artifactCitationsFor(cx.db, cx.blobs, cx.lawdb, art as any);
    const item = ac?.items.find((i) => i.key === key);
    if (!item) throw new DomainError("not_found", "这份成果里没有这处引用（文件可能已更新）", 404);
    if (item.kind !== "ok") throw new DomainError("conflict", "这处引用系统没有核到来源与版本：先按上面的提示处理", 409);
    if (decision === null) cx.db.run(`DELETE FROM citation_decisions WHERE artifact_version_id = ? AND cite_key = ?`, [art.artifact_version_id, key]);
    else
      cx.db.run(
        `INSERT INTO citation_decisions (artifact_version_id, cite_key, decision, decided_by, decided_at) VALUES (?,?,?,?,?)
         ON CONFLICT (artifact_version_id, cite_key) DO UPDATE SET decision = excluded.decision, decided_by = excluded.decided_by, decided_at = excluded.decided_at`,
        [art.artifact_version_id, key, decision, id.userId, new Date().toISOString()],
      );
    // 第 74 批（D-327）：团队共享事项里改过的确认照常经同步发给同事（经同步收下的同一行原本不再发出）
    if (isTeamMatter(cx.db, art.matter_id)) markLocalWrite(cx.db, "citation_decisions", `${art.artifact_version_id}|${key}`);
    audit(cx.db, id, "citation.decided", "artifact_version", art.artifact_version_id, sha256Hex(JSON.stringify({ decision })), cx.keyctx);
    return { citations: artifactCitationsFor(cx.db, cx.blobs, cx.lawdb, art as any) };
  },
  "review.approve": (p, id) => {
    // 签发与审批用设备签名：退出模式（含本设备被吊销）下不可用；验签（approvals.verify）照常
    cx.assertNotExitMode("签发与审批");
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    const decision = p?.decision;
    if (decision !== "approved" && decision !== "rejected") throw validation("decision 须为 approved/rejected");
    // hash 绑定：批准必须指向确切版本
    if (p?.expected_sha256 !== art.sha256) {
      throw new DomainError("approval_invalidated", "批准未绑定当前文件 hash（内容已变化或版本不符）", 409);
    }
    if (art.status !== "pending_review") throw new DomainError("conflict", `当前状态 ${art.status} 不能批准（须先提交复核）`, 409);
    const latest = { v: latestVersionOf(cx.db, art) }; // 同一份文件的最新版（v9.4 第 25 批：原来按种类，别的任务的同类成果会把它算成旧版）
    if (art.version !== latest.v) {
      throw new DomainError("approval_invalidated", "已有更新版本：批准 A 版不能用于 B 版（§4.4）", 409);
    }
    const role = cx.requireIssuerRole(cx.db, art.matter_id, id);
    const approvalId = newId("approval");
    const checklistObj = (p?.checklist ?? {}) as Record<string, unknown>;
    // “你来核对”的勾选写进签发记录时用条目原文（v9.4 第 21 批；评审 S1 §4“律师勾选项写入签发记录未核实”）：
    // 界面只交序号，内核按本任务方法的自检清单换成原文；序号越界或重复的拒绝——记录里写的是律师当时看到、勾上的那几句话
    const lc = cx.lawyerChecklistOf(art.run_id);
    const rawTicks = Array.isArray(checklistObj.lawyer_checked) ? checklistObj.lawyer_checked : [];
    if (rawTicks.some((n) => !Number.isInteger(n) || (n as number) < 0 || (n as number) >= lc.items.length) || new Set(rawTicks).size !== rawTicks.length)
      throw validation("“你来核对”的勾选与本任务方法的自检清单对不上：请刷新复核页后重新勾选");
    // 勾了的，清单须是律师看到的那一份（复核 Q3-06：复核页打开后方法包更新、条目顺序变了，序号会对上另一句话）
    if (rawTicks.length > 0 && checklistObj.lawyer_checklist_sha256 !== sha256Hex(JSON.stringify(lc.items)))
      throw validation("“你来核对”的清单在你打开复核页后变了（方法模板已更新）：请刷新复核页后重新勾选");
    const lawyerTicked = (rawTicks as number[]).slice().sort((a, b) => a - b).map((n) => lc.items[n]!);
    checklistObj.lawyer_checked_items = lawyerTicked;
    checklistObj.lawyer_items = lc.items.length;
    checklistObj.skill = lc.items.length ? lc.skillId : null;
    // 论点未经确认（10-23 拍板）：不是硬阻断，签发须写理由；理由按内核清洗后的原文进签发记录，没有这一未决项的不记
    const outlineOpen = hasOutlineUnconfirmed(parseJson<unknown[]>(art.open_items, []));
    const outlineReason = outlineOpen ? outlineUnconfirmedReason(checklistObj.outline_unconfirmed_reason) : null;
    if (outlineReason) checklistObj.outline_unconfirmed_reason = outlineReason;
    else delete checklistObj.outline_unconfirmed_reason;
    if (decision === "approved") {
      // 未核实（离线）的引用不得进入签发版（§9/第 5 篇 §2.1：案号离线未核 → 阻断签发）
      // 运行里在材料中核到的离线案号（第 14 批第二轮复核 R2B-27）：与成果里的案号同一口径——律师逐个核对并勾选后可签发（D-98 扩展，待拍板）
      // 材料缺口（Astra M-2）：没读全的材料须律师确认“缺口已保留在报告中、已向客户说明”，写进签发留痕
      // V55 签发页：修改都处理完、拦下的都处置过、取舍都由签发人本人逐条确认（06 §5.7）；确认了什么、哪几节没打开过写进签发记录
      const so = assertSignable(cx.matterPageDeps(id), art, id.userId);
      if (so) checklistObj.signoff = so;
      const gaps = cx.materialGapCount(cx.db, art.run_id);
      if (gaps > 0 && checklistObj.gaps_disclosed !== true) {
        throw new DomainError("material_gaps_undisclosed", `本次任务有 ${gaps} 份材料没有读到：请在复核页勾选“缺口已保留在报告中，已向客户说明”后再签发`, 409, { material_gaps: gaps });
      }
      // 待补占位（第 28 批）：须律师知悉；文件不可读时由下面的字节核对拦下
      const ph = (() => {
        try {
          const t = artifactText(String(art.filename), cx.blobs.read(String(art.storage_uri)));
          return t === "format" || t === "error" ? 0 : placeholdersOf(t).total;
        } catch {
          return 0;
        }
      })();
      if (ph > 0 && checklistObj.placeholders_acknowledged !== true)
        throw new DomainError("placeholders_open", `文件里还有 ${ph} 处待补占位（【待填】【待确认】等）：请在复核页勾选“已知悉，发出前补齐”后再签发`, 409, { placeholders: ph });
      if (outlineOpen && !outlineReason) throw new DomainError("outline_unconfirmed", "这份成果产出时论点与依据没经你确认：请写一句不确认就签发的理由（至少 4 个字），或回任务页确认论点后重新生成", 409);
      const unverified = cx.unverifiedOfflineCount(cx.db, art.run_id);
      if (unverified > 0 && checklistObj[CITATIONS_CASES_CHECK_KEY] !== true) {
        throw new DomainError("unverified_citations", `材料里有 ${unverified} 个案号系统离线无法核实：请逐个在裁判文书网等官方来源核对，在复核页勾选“已逐个核对案号”后再签发`, 409, {
          unverified_offline: unverified,
        });
      }
      // 成果文件自身的引用核验（第 13 批）：定性错误与离线案号不得签发；法规库未收录的须律师勾选“已逐条人工核对”
      const ac = artifactCitationsFor(cx.db, cx.blobs, cx.lawdb, art as any);
      const acBlock = ac ? artifactCitationBlock(ac, checklistObj) : null;
      if (acBlock) {
        throw new DomainError("unverified_citations", acBlock.message, 409, { artifact_citations: { code: acBlock.code, wrong: ac!.wrong, unverified_offline: ac!.unverified_offline, outside_registry: ac!.outside_registry, timing: ac!.timing ?? 0, support_pending: ac!.support_pending ?? 0, unsupported: ac!.unsupported ?? 0 } });
      }
      // 设备签名签发（§6.3）：绑定最终字节 hash——重算成果内容，与登记不符即拒签
      let actual: string;
      try {
        actual = sha256Hex(cx.blobs.read(String(art.storage_uri)));
      } catch {
        throw new DomainError("artifact_changed", "成果内容不可读，无法签发（存储缺失）", 409);
      }
      if (actual !== art.sha256) {
        throw new DomainError("artifact_changed", "成果最终字节与登记 hash 不符（内容已变化），签发已阻止", 409);
      }
      // 保证等级（§6.3）：本机只产生 device_signature；im_witnessed 只由所内节点 IM 见证产生，本机不可自证
      const level = p?.assurance_level ?? "device_signature";
      if (level !== "device_signature") {
        throw validation("assurance_level 只接受 device_signature；im_witnessed 由所内节点 IM 见证产生，本机不可自证", { assurance_level: level });
      }
      const checklist = JSON.stringify(checklistObj);
      const completenessHash = sha256B64(canonicalJson(checklistObj));
      const keyEpoch = currentTenantEpoch(cx.db, id.tenantId);
      // 第 74 批（D-327）：团队共享事项的签发另带本机成员链链头（同事电脑按它核“签的时候是不是负责人 / 可签发”）与复核序号
      const team = isTeamMatter(cx.db, art.matter_id);
      const teamFields = team ? { chain_heads: headsNow(cx.chainDeps(id), art.matter_id), review_seq: nextReviewSeq(cx.chainDeps(id), art) } : {};
      const signedPayload = canonicalJson({
        ...teamFields,
        approval_id: approvalId,
        artifact_version_id: art.artifact_version_id,
        artifact_sha256: art.sha256,
        audience: art.audience,
        completeness_hash: completenessHash,
        signer: { member_id: id.userId, device_id: cx.keyctx.device.deviceId, cert_id: cx.keyctx.device.cert.certId },
        key_epoch: keyEpoch,
        assurance_level: "device_signature",
        // 系统核验结果摘要（复核 A-12）：签进签发记录的是内核自己算的计数，不是界面提交的核对单；律师勾选了哪些人工核对见 completeness_hash
        citation_check: ac
          ? { checked: ac.checked, total: ac.total, verified: ac.verified, wrong: ac.wrong, case_offline: ac.unverified_offline, outside_registry: ac.outside_registry, event_time: ac.timing ?? 0, event_date: ac.event_date ?? null, support_confirmed: ac.items.filter((i) => i.decision === "supported").length, support_acknowledged: ac.items.filter((i) => i.decision === "acknowledged").length, registry_coverage: ac.registry_coverage }
          : null,
        // 律师人工核对的“你来核对”（v9.4 第 21 批）：方法、清单条数与勾上的条目原文；不代表系统验证
        lawyer_checklist: { skill: lc.items.length ? lc.skillId : null, items: lc.items.length, checked: lawyerTicked },
        // 论点未经确认就签发的理由（10-23 拍板）；没有这一未决项为 null
        outline_unconfirmed_reason: outlineReason,
        signed_at: new Date().toISOString(),
      });
      // 签发审批：对外可验证（TPM 直签的落点，W8 改异步，偏离 D-71）
      const signature = cx.keyctx.device.signer.signSync(new TextEncoder().encode(signedPayload));
      cx.db.tx(() => {
        cx.db.run(
          `INSERT INTO approvals (approval_id, artifact_version_id, artifact_sha256, approver_id, decision, audience, assurance_level, checklist,
                                 signer_device_id, signature, completeness_hash, key_epoch, signed_payload)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [approvalId, art.artifact_version_id, art.sha256, id.userId, decision, art.audience, "device_signature", checklist, cx.keyctx.device.deviceId, signature, completenessHash, keyEpoch, signedPayload],
        );
        cx.db.run(`UPDATE artifact_versions SET status = 'approved' WHERE artifact_version_id = ?`, [art.artifact_version_id]);
        cx.keyctx.signer.append({ kind: "approval", refId: approvalId, matterId: art.matter_id, type: "approval.signed", payloadHash: sha256B64(signedPayload) });
        if (team) reconcileArtifactStatus(cx.chainDeps(id), art.matter_id, art.artifact_version_id);
        // 第 75 批（V49）：使用统计 deliverable.approved（只在批准时；退回不记），与签发同一事务
        noteDeliverableApproved(cx.db, cx.deps.activity, art.artifact_version_id);
      });
      audit(cx.db, id, `artifact.${decision}`, "artifact", art.artifact_version_id, art.sha256, cx.keyctx);
      return {
        approval_id: approvalId,
        decision,
        status: "approved",
        approver_role: role,
        bound_sha256: art.sha256,
        assurance_level: "device_signature",
        signer_device_id: cx.keyctx.device.deviceId,
        note: "设备签名签发：绑定最终字节 hash 与完整性单 hash；批准后任何实质编辑生成新版本（原签发不带到新版本）",
      };
    }

    // 退回：维持批准记录形态（不签名）
    // 第 74 批（D-327）：团队共享事项另写一条设备签名的“退回”事件（可带一句意见，≤200 字），随事项同步——提交人电脑上随之回到草稿
    const teamReturn = isTeamMatter(cx.db, art.matter_id);
    // V55：签发人在第二区标记退回的几项连同他写的话一起回去（06 §5.7）
    const note = reviewNoteOf(returnNote(cx.matterPageDeps(id), art, id.userId, typeof p?.note === "string" ? p.note : null));
    if (note) checklistObj.return_note = note;
    const checklist = JSON.stringify(checklistObj);
    cx.db.tx(() => {
      cx.db.run(
        `INSERT INTO approvals (approval_id, artifact_version_id, artifact_sha256, approver_id, decision, audience, assurance_level, checklist)
         VALUES (?,?,?,?,?,?,?,?)`,
        [approvalId, art.artifact_version_id, art.sha256, id.userId, decision, art.audience, "approval_record", checklist],
      );
      cx.db.run(`UPDATE artifact_versions SET status = 'draft' WHERE artifact_version_id = ?`, [art.artifact_version_id]);
      if (teamReturn) {
        writeReviewEvent(cx.chainDeps(id), { matterId: art.matter_id, artifactVersionId: art.artifact_version_id, sha256: art.sha256, kind: "return", author: id.userId, note });
        reconcileArtifactStatus(cx.chainDeps(id), art.matter_id, art.artifact_version_id);
      }
    });
    audit(cx.db, id, `artifact.${decision}`, "artifact", art.artifact_version_id, art.sha256, cx.keyctx);
    return {
      approval_id: approvalId,
      decision,
      status: "draft",
      approver_role: role,
      bound_sha256: art.sha256,
      note: "已退回，修改后生成新版本重新提交",
    };
  },
  "deliveries.create": (p, id) => {
    const art = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    // 已删除的事项不再登记交付（复核 C-A05）；结案事项可以下载、归档与外发已签发的成果（只读动作）
    if (cx.db.get<{ lifecycle: string }>(`SELECT lifecycle FROM matters WHERE matter_id = ?`, [art.matter_id])?.lifecycle === "purged") {
      throw new DomainError("conflict", "事项数据已删除", 409);
    }
    const action = p?.action;
    if (!["download", "external_send", "archive"].includes(action)) throw validation("action 须为 download/external_send/archive");
    // 第 74 批 FX3（SR2-P2-5，D-327）：登记“已发出”要有写权限，且与签发同一资格——负责人或可签发成员（“只看”与一起办都不行）；
    // 结案事项照旧可以外发已签发的成果（只读动作）
    if (action === "external_send") {
      cx.requireMatterWriter(cx.db, art.matter_id, id, { allowClosed: true });
      const role = cx.db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [art.matter_id, id.userId])?.matter_role;
      if (!role || !["owner", "issuer"].includes(role)) throw new DomainError("forbidden", "登记“已发出”需要负责人或可签发成员：请找负责人或可签发的同事登记", 403, { reason: "issuer_required" });
    }
    const audience = p?.audience ?? art.audience;
    // 导出动作的来源许可校验（Source Registry §2.2 运行时强制：导出离开平台前逐来源核对）
    if (action === "download" || action === "external_send") cx.assertExportAllowed(cx.lawdb, cx.db, art.run_id);
    // 外发须已批准；内部稿不得外发（§2.4 受众边界）；外发只认设备签名签发（§6.3）
    let linkedApprovalId: string | null = null;
    if (action === "external_send") {
      if (art.status !== "approved") throw new DomainError("conflict", "未经批准的成果不得外发", 409);
      // V55：成果本身仍是内部稿，发出去的是从导出页生成的对外版
      if (art.audience === "internal" && !hasExternalExport(cx.matterPageDeps(id), art)) throw forbidden("内部稿不得外发：请先在成果页导出对外版");
      const ap = cx.db.get(
        `SELECT approval_id FROM approvals WHERE artifact_version_id = ? AND decision = 'approved' AND artifact_sha256 = ? AND assurance_level = 'device_signature'
         ORDER BY created_at DESC LIMIT 1`,
        [art.artifact_version_id, art.sha256],
      );
      if (!ap) throw new DomainError("approval_invalidated", "外发须设备签名签发（assurance_level=device_signature）且批准与当前文件 hash 相符", 409);
      cx.db.run(`UPDATE artifact_versions SET status = 'issued' WHERE artifact_version_id = ?`, [art.artifact_version_id]);
      linkedApprovalId = (ap as any).approval_id;
    }
    const deliveryId = newId("delivery");
    // 第 74 批（D-327）：团队共享事项的对外发出由登记人设备签名，元数据随事项同步（note 不同步）——同事电脑上显示“已发送（谁，何时）”
    if (action === "external_send" && isTeamMatter(cx.db, art.matter_id)) {
      const at = new Date().toISOString();
      const sig = signDelivery(cx.chainDeps(id), { delivery_id: deliveryId, matter_id: art.matter_id, artifact_version_id: art.artifact_version_id, package_sha256: art.sha256, audience, action, approval_id: linkedApprovalId, actor: id.userId, at });
      cx.db.tx(() => {
        cx.db.run(
          `INSERT INTO deliveries (delivery_id, artifact_version_id, tenant_id, matter_id, audience, package_sha256, action, approval_id, actor_id, note, created_at, signer_device_id, signature, signed_payload)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [deliveryId, art.artifact_version_id, id.tenantId, art.matter_id, audience, art.sha256, action, linkedApprovalId, id.userId, String(p?.note ?? ""), at, sig.signer_device_id, sig.signature, sig.signed_payload],
        );
        reconcileArtifactStatus(cx.chainDeps(id), art.matter_id, art.artifact_version_id);
        // 第 75 批（V49）：使用统计 deliverable.exported（external_send），与交付记录同一事务
        noteDeliverableExported(cx.db, cx.deps.activity, deliveryId, art.artifact_version_id, action);
      });
      return { delivery_id: deliveryId, action, package_sha256: art.sha256, status: "issued" };
    }
    // 第 75 批（V49）：使用统计 deliverable.exported（download / external_send；archive 不记），与交付记录同一事务。
    // 界面上“下载 Word / 导出 PDF / 在 Word 中打开 / 下载这 n 份”都在保存成功后经这里登记 download（应用内预览 restore:false 不经这里）
    cx.db.tx(() => {
      cx.db.run(
        `INSERT INTO deliveries (delivery_id, artifact_version_id, tenant_id, matter_id, audience, package_sha256, action, approval_id, actor_id, note)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [deliveryId, art.artifact_version_id, id.tenantId, art.matter_id, audience, art.sha256, action, linkedApprovalId, id.userId, String(p?.note ?? "")],
      );
      noteDeliverableExported(cx.db, cx.deps.activity, deliveryId, art.artifact_version_id, action);
    });
    return { delivery_id: deliveryId, action, package_sha256: art.sha256, status: action === "external_send" ? "issued" : art.status };
  },
  /**
   * 结构化补丁（第 02 篇 §8.4）：{document_version_id, patches: [{anchor, expected_text_hash, proposed_text, occurrence?, paragraph_hint?, comment?}]}，
   * 锚点与新文本为事项令牌形态（Agent 产出原样）；内核核对版本与锚点、还原代号后在原件副本上生成原生修订（草稿成果）；任一冲突整体返回预览。
   */
  // ─── 审查工作台（2026-10-13 审计 D2 / UIUX P0-3）：风险卡逐张决定 → 只把接受的卡写成原生修订；事实时间线由律师确认 ───
  // 文字为令牌形态，界面按 matters.tokens.restore 还原显示；律师改写的条款为原文
  "riskcards.list": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const cards = listRiskCards(cx.db, matter.matter_id, { run_id: p?.run_id, document_version_id: p?.document_version_id, status: p?.status });
    // 按页解析的材料（PDF 等）给出页码，卡片显示“第 x 条 · 第 y 页”（余项续复核 RC-B-18）
    const pages = typeof p?.document_version_id === "string" && p.document_version_id ? cardPages({ db: cx.db, blobs: cx.blobs, ...(cx.tokens ? { tokens: cx.tokens } : {}) }, matter.matter_id, p.document_version_id, cards) : new Map<string, number>();
    // Word 表格里的条款（v9.4 第 21 批，C1 §2 第 8 项）：卡片显示“表 2 第 3 行第 2 列（单价）”
    const cells = typeof p?.document_version_id === "string" && p.document_version_id ? cardCells({ db: cx.db, blobs: cx.blobs, ...(cx.tokens ? { tokens: cx.tokens } : {}) }, matter.matter_id, p.document_version_id, cards) : new Map<string, string>();
    return {
      cards: pages.size || cells.size ? cards.map((c) => ({ ...c, ...(pages.has(c.card_id) ? { page: pages.get(c.card_id) } : {}), ...(cells.has(c.card_id) ? { cell: cells.get(c.card_id) } : {}) })) : cards,
      progress: riskCardProgress(cards),
    };
  },
  "riskcards.decide": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    // 照本所范本改时带进来的【当事人】等占位符：换成本合同的写法前不能保存（复核 Q6-12，原来只在界面挡）
    if (p?.decision === "modify" && typeof p?.final_text === "string" && TEMPLATE_PLACEHOLDER.test(p.final_text)) {
      throw validation(`修改后的文字里还有${TEMPLATE_PLACEHOLDER.exec(p.final_text)![0]}这类范本占位符：请换成本合同的写法后再保存`);
    }
    const card = decideRiskCard(cx.db, matter.matter_id, id.userId, { card_id: p?.card_id, decision: p?.decision, final_text: p?.final_text, level: p?.level });
    // 审计只记卡号与决定（不记条款文字）
    audit(cx.db, id, "riskcard.decided", "risk_card", card.card_id, sha256Hex(JSON.stringify({ decision: card.status, level: card.status === "accepted" ? card.chosen_level : null })), cx.keyctx);
    return { card };
  },
  // 批量接受与撤回本批（v9.4 第 20 批，C1 §2.2 第 5 条）：边界由内核把关（只收提示级与前后不一致类）；审计只记卡数
  "riskcards.decide_batch": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const r = decideBatch(cx.db, matter.matter_id, id.userId, { card_ids: p?.card_ids, action: p?.action, batch: p?.batch });
    audit(cx.db, id, "riskcard.batch_decided", "matter", matter.matter_id, sha256Hex(JSON.stringify({ action: p?.action, accepted: r.accepted.length, undone: r.undone.length, refused: r.refused.length })), cx.keyctx);
    return r;
  },
  // 对方改动模式（v9.4 第 20 批，C1 §2.2 第 7 条）：只读；文字为令牌形态
  "riskcards.counter_changes": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    return counterChanges({ db: cx.db, blobs: cx.blobs, tokens: cx.tokens, lawdb: cx.lawdb }, { matter_id: matter.matter_id, document_version_id: String(p?.document_version_id ?? ""), run_id: typeof p?.run_id === "string" ? p.run_id : null, baseline_document_version_id: typeof p?.baseline_document_version_id === "string" && p.baseline_document_version_id ? p.baseline_document_version_id : null });
  },
  // 缺失卡误报：驳回并记住材料里实际的说法（C1 §2.2 第 2 条）；审计不记说法文字
  "riskcards.reject_missing": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const r = rejectMissingCard({ db: cx.db, blobs: cx.blobs, ...(cx.tokens ? { tokens: cx.tokens } : {}), lawdb: cx.lawdb }, { tenantId: matter.tenant_id, matterId: matter.matter_id, userId: id.userId }, { card_id: p?.card_id, term: p?.term });
    audit(cx.db, id, "riskcard.decided", "risk_card", r.card.card_id, sha256Hex(JSON.stringify({ decision: "rejected", remembered: !!r.remembered })), cx.keyctx);
    return r;
  },
  // 律师改风险卡的性质（复核 RB16B-03）：审计只记卡号与新性质
  "riskcards.set_nature": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const card = setRiskCardNature(cx.db, matter.matter_id, { card_id: p?.card_id, nature: p?.nature });
    audit(cx.db, id, "riskcard.nature_set", "risk_card", card.card_id, sha256Hex(JSON.stringify({ nature: card.nature })), cx.keyctx);
    return { card };
  },
  // 工作台“接受后”预览（余项续复核 RC-B-01）：与生成修订稿同一套定位与重叠检查，只读、不登记成果、不写审计（每次决定后都会刷新）
  "riskcards.preview_redline": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    return previewRedlineFromCards({ db: cx.db, blobs: cx.blobs, tokens: cx.tokens, lawdb: cx.lawdb }, { matter_id: matter.matter_id, document_version_id: String(p?.document_version_id ?? ""), run_id: typeof p?.run_id === "string" ? p.run_id : null });
  },
  "riskcards.redline": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    // V55 G0③、06 §5.8：工作台出的一律是内部版；清洁稿与对外版走成果页同一个导出流程（卡片全部决定完、修改全部处理、签发之后）
    if (p?.audience === "external") throw new DomainError("validation", "对外版不在这里生成：先生成修订稿，再到成果页签发后导出对外版（可选清洁稿，或带修订痕迹的稿）", 422, { reason: "export_flow" });
    const r = buildRedlineFromCards(
      { db: cx.db, blobs: cx.blobs, tokens: cx.tokens, lawdb: cx.lawdb },
      {
        matter_id: matter.matter_id,
        document_version_id: String(p?.document_version_id ?? ""),
        run_id: typeof p?.run_id === "string" ? p.run_id : null,
        skip_card_ids: Array.isArray(p?.skip_card_ids) ? p.skip_card_ids.map(String) : [],
        created_by: id.userId,
        author: redlineAuthorOf(cx.db, id.tenantId, "internal", cx.config.activation?.firm_name ?? null),
      },
    );
    const byIndex = new Map(r.cards.map((c) => [c.index, c.card_id]));
    const conflicts = r.result.status === "preview" ? r.result.conflicts.map((c) => ({ ...c, card_id: byIndex.get(c.index) ?? null })) : [];
    audit(cx.db, id, r.result.status === "applied" ? "riskcards.redline_applied" : "riskcards.redline_preview", "document_version", String(p?.document_version_id ?? ""), sha256Hex(JSON.stringify({ cards: r.cards.length, skipped: r.skipped.length, status: r.result.status })), cx.keyctx);
    return r.result.status === "applied"
      ? { status: "applied", artifact_version_id: r.result.artifact_version_id, filename: r.result.filename, applied: r.result.applied, skipped: r.skipped, no_insert_point: r.no_insert_point }
      : { status: "preview", reason: r.result.reason, conflicts, skipped: r.skipped, no_insert_point: r.no_insert_point };
  },
  // 导出审查意见表（C1 §2.2 第 8 条）：草稿成果，下载时还原代号；审计只记卡数
  "riskcards.export_table": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    const r = exportReviewTable(
      { db: cx.db, blobs: cx.blobs, tokens: cx.tokens, lawdb: cx.lawdb },
      {
        matter_id: matter.matter_id,
        ...(typeof p?.document_version_id === "string" && p.document_version_id ? { document_version_id: p.document_version_id } : p?.document_version_id === null ? { document_version_id: null } : {}),
        run_id: typeof p?.run_id === "string" ? p.run_id : null,
        created_by: id.userId,
        format: p?.format === "docx" ? "docx" : "xlsx",
      },
    );
    audit(cx.db, id, "riskcards.table_exported", "artifact_version", r.artifact_version_id, sha256Hex(JSON.stringify({ rows: r.rows })), cx.keyctx);
    return r;
  },
  "todos.list": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    if (matter.collab_scope === "team") await cx.warmRoster(id);
    return { ...listTodos(cx.db, matter.matter_id), derived: derivedTodos(cx.db, matter.matter_id, { userId: id.userId, nameOf: (u) => cx.realNameOf(u, id.tenantId) }) };
  },
  "todos.create": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    assertNotSample(cx.db, matter.matter_id, "加待办");
    const todo = createTodo(cx.db, { tenant_id: matter.tenant_id, matter_id: matter.matter_id, created_by: id.userId, title: p?.title, assignee_kind: p?.assignee_kind, assignee_name: p?.assignee_name, reviewer_name: p?.reviewer_name, due_date: p?.due_date });
    audit(cx.db, id, "todo.created", "todo", todo.todo_id, undefined, cx.keyctx);
    return { todo };
  },
  "todos.update": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    assertNotSample(cx.db, matter.matter_id, "改待办");
    const patch = (p?.patch ?? {}) as Record<string, unknown>;
    const todo = updateTodo(cx.db, matter.matter_id, id.userId, String(p?.todo_id ?? ""), patch);
    audit(cx.db, id, "todo.updated", "todo", todo.todo_id, sha256Hex(JSON.stringify({ fields: Object.keys(patch).sort(), status: todo.status })), cx.keyctx);
    return { todo };
  },
  "todos.delete": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    assertNotSample(cx.db, matter.matter_id, "删待办");
    deleteTodo(cx.db, matter.matter_id, String(p?.todo_id ?? ""));
    audit(cx.db, id, "todo.deleted", "todo", String(p?.todo_id ?? ""), undefined, cx.keyctx);
    return { ok: true };
  },
  // ─── 在线内容更新（第 8 批；v9.2 §5.1 S6 法规增量包、S7 方法模板分发）：只取中软签名的公开内容，不带任何事项信息 ───
  "content.status": () => {
    if (!cx.deps.content) return { configured: false };
    return cx.deps.content.status();
  },
  "content.check": async (p) => {
    if (!cx.deps.content) return { results: [] };
    const kinds = p?.kind === "lawdb" || p?.kind === "skills" ? [p.kind as "lawdb" | "skills"] : (["lawdb", "skills"] as const);
    const results = [];
    for (const k of kinds) results.push(await cx.deps.content.check(k));
    return { results, status: cx.deps.content.status() };
  },
});

/**
 * 本所设置与外部连接：政策、范本、写作偏好、法规库、数据库、办公接入、去向与审计。
 */
import { AI_NOTICE_VERSION, AI_SUBPROCESSORS, normalizeRef } from "../../services/ai-authorization.ts";
import { DomainError, forbidden, notFound, sha256Hex, validation } from "@zr-legal/domain";
import { HIT_KIND_TEXT, TEMPLATE_CONTRACT_TYPES, findHits, getTemplate, listTemplates, matchClauses, prepareTemplate, removeTemplate, replaceHits, saveTemplate, textHits } from "../../services/firm-templates.ts";
import { OFFICE_NOTICE_VERSION } from "../../services/office-jobs.ts";
import { SAMPLE_CARDS, SAMPLE_FILENAME, SAMPLE_TITLE, assertNotSample, sampleContract } from "../../services/sample-matter.ts";
import { addTime, matterOfSubject, metricsXlsx, setOutside, summarize, taskMetrics } from "../../services/metrics.ts";
import { createDocx, createStyledDocx, markInternal, markdownToBlocks, renderDocxHtml, renderXlsxHtml } from "@zr-legal/docx-engine";
import { discardDraft, listRuleSets, retireRules, saveRules } from "../../services/review-rules.ts";
import { docStyleView, houseStyleFor, setDocStyle, setDocTemplate } from "../../services/doc-style.ts";
import { egressRecordForeign, localEgressSql } from "../../services/egress-origin.ts";
import { getWritingPrefs, setWritingPrefs } from "../../services/writing-prefs.ts";
import { holidaySource } from "../../tools/tools/cn-holidays.ts";
import { mainCacheTtlOf, runLedger } from "../../services/run-ledger.ts";
import { needsOf } from "../../services/skill-needs.ts";
import { nowIso } from "../../db.ts";
import { parseDocument } from "../../services/parser.ts";
import { readFileSync, statSync } from "node:fs";
import { submitRiskCards } from "../../services/review-cards.ts";
import { triageMatter } from "../../services/material-triage.ts";
import { writeExportFile } from "../../services/export-file.ts";
import { DOC_STYLE_SAMPLE, type Handler, audit, requireArtifact, requireMatterAccess, requireRunAccess, safeJson, useOfRecord } from "../model.ts";
import type { ApiContext } from "./context.ts";

export const firmHandlers = (cx: ApiContext): Record<string, Handler> => ({
  // ─── 示例事项（v9.2 §4.4；Y4 §5 D-6、#24）：虚构内容、本机生成、不联网；每台设备只自动放入一次，移除后不再放入 ───
  // 2026-11：正式产品不放演示数据——只有演示开关（ZR_DEMO_SAMPLES=1，安装包形态永远没有）打开时才放入；已放入的照常可看、可移除
  "samples.status": (_p, id) => {
    // 非诉、诉讼两件示例（Z3 #27）：matter_id 为第一件还在的（兼容旧调用方），matter_ids 为全部还在的
    const rows = cx.db.all<{ matter_id: string; removed_at: string | null }>(
      `SELECT s.matter_id, s.removed_at FROM sample_matters s JOIN matters m ON m.matter_id = s.matter_id WHERE m.tenant_id = ? ORDER BY s.installed_at, s.rowid`,
      [id.tenantId],
    );
    const live = rows.filter((r) => !r.removed_at).map((r) => r.matter_id);
    return { installed: live.length > 0, removed: rows.some((r) => !!r.removed_at), matter_id: live[0] ?? null, matter_ids: live, litigation_offered: cx.litigationSampleOffered(id), available: cx.config.demoSamples };
  },
  "samples.install": async (p, id) => {
    if (!cx.config.demoSamples) return { matter_id: null, matter_ids: [], installed: false, disabled: true };
    // 只放诉讼示例（余项续复核 RC-B-13）：诉讼示例上线前已经放过非诉示例的电脑，从设置里补放一次
    if (p?.kind === "litigation") {
      if (cx.litigationSampleOffered(id)) return { matter_id: null, matter_ids: [], installed: false };
      const litId = await cx.installLitigationSample(id);
      return { matter_id: litId, matter_ids: [litId], installed: true };
    }
    const prior = cx.db.get<{ matter_id: string; removed_at: string | null }>(
      `SELECT s.matter_id, s.removed_at FROM sample_matters s JOIN matters m ON m.matter_id = s.matter_id WHERE m.tenant_id = ? LIMIT 1`,
      [id.tenantId],
    );
    // 只要放过任何一件示例（含已移除的）就不再放入（两件示例同时放入，见下）
    if (prior) return { matter_id: prior.removed_at ? null : prior.matter_id, installed: false };
    const created = (await cx.api["matters.create"]!({ title: SAMPLE_TITLE, stance: "受让方", client_name: "乙投资有限公司（示例）", counterparty: "甲科技有限公司（示例）", consent_status: "not_required" }, id)) as { matter: { matter_id: string } };
    const mid = created.matter.matter_id;
    cx.db.run(`INSERT INTO sample_matters (matter_id) VALUES (?)`, [mid]);
    const doc = (await cx.api["materials.import"]!({ matter_id: mid, filename: SAMPLE_FILENAME, data_base64: sampleContract().toString("base64"), mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, id)) as { document_version_id: string };
    cx.db.run(`INSERT INTO document_roles (document_version_id, matter_id, role, set_by) VALUES (?,?,?,?)`, [doc.document_version_id, mid, "theirs", id.userId]);
    submitRiskCards({ db: cx.db, blobs: cx.blobs, ...(cx.tokens ? { tokens: cx.tokens } : {}) }, { tenantId: id.tenantId, matterId: mid, runId: null }, { document_version_id: doc.document_version_id, cards: SAMPLE_CARDS.map((c) => ({ ...c })) });
    audit(cx.db, id, "sample.installed", "matter", mid, undefined, cx.keyctx);
    const litId = await cx.installLitigationSample(id);
    return { matter_id: mid, matter_ids: [mid, litId], installed: true };
  },
  "samples.remove": async (p, id) => {
    const mid = String(p?.matter_id ?? "");
    const row = cx.db.get<{ removed_at: string | null }>(`SELECT removed_at FROM sample_matters WHERE matter_id = ?`, [mid]);
    if (!row) throw validation("这不是示例事项");
    if (row.removed_at) return { removed: true };
    const m = requireMatterAccess(cx.db, mid, id);
    // 走正常的结案与删除流程（密码学擦除 + 签名回执），只是不要求律师输入名称与原因
    if ((m.lifecycle ?? "active") === "active") await cx.api["matters.close"]!({ matter_id: mid, retention_years: 1 }, id);
    await cx.api["matters.purge"]!({ matter_id: mid, confirm_title: m.title, early: true, reason: "移除示例事项" }, id);
    cx.db.run(`UPDATE sample_matters SET removed_at = CURRENT_TIMESTAMP WHERE matter_id = ?`, [mid]);
    return { removed: true };
  },
  // V55 M：度量只在本机。界面报累计秒数；律师自己看、自己导出，表里只有数值与类别
  "metrics.time": (p, id) => {
    const at = matterOfSubject(cx.db, p ?? {});
    if (!at) return { ok: false };
    requireMatterAccess(cx.db, at.matterId, id);
    addTime(cx.metricsDeps(), id, p, at);
    return { ok: true };
  },
  "metrics.outside": (p, id) => {
    const a = requireArtifact(cx.db, String(p?.artifact_version_id ?? ""), id);
    cx.requireMatterWriter(cx.db, a.matter_id, id);
    setOutside(cx.metricsDeps(), id.userId, a, p?.minutes);
    return { ok: true };
  },
  "metrics.view": (_p, id) => {
    const rows = taskMetrics(cx.metricsDeps(), id);
    return { rows, summary: summarize(rows) };
  },
  "metrics.export": (p, id) => {
    const bytes = metricsXlsx(taskMetrics(cx.metricsDeps(), id), (runId) => runLedger(cx.db, runId, mainCacheTtlOf(cx.config.env)));
    const saved = p?.save_path ? writeExportFile(String(p.save_path), bytes, cx.config.workspaceDir) : null;
    audit(cx.db, id, "metrics.export", "tenant", id.tenantId, sha256Hex(bytes), cx.keyctx);
    return { filename: saved?.name ?? "用量与用时（只含数值）.xlsx", ...(saved ? { saved: true } : { data_base64: bytes.toString("base64") }) };
  },
  // ─── 文书版式（v9.3 第 15 批 B-4）：本机导出 Word 时的函头、字体字号、页码与律所模板 ───
  "doc_style.get": (_p, id) => docStyleView(cx.db, id.tenantId, cx.config.activation?.firm_name ?? null),
  "doc_style.set": (p, id) => {
    setDocStyle(cx.db, id.tenantId, p ?? {});
    audit(cx.db, id, "doc_style.set", "tenant", id.tenantId, undefined, cx.keyctx);
    return docStyleView(cx.db, id.tenantId, cx.config.activation?.firm_name ?? null);
  },
  // 上传律所模板：桌面客户端经系统对话框（主进程把句柄换成 file），开发形态传 data_base64
  "doc_style.set_template": (p, id) => {
    let bytes: Buffer;
    let name: string;
    if (p?.file) {
      const file = String(p.file);
      if (statSync(file).size > 5 * 1024 * 1024) throw new DomainError("validation", "模板文件过大（上限 5 MB）：请去掉模板里的大图片后再上传", 422);
      bytes = readFileSync(file);
      name = String(p?.filename ?? file.split(/[\\/]/).pop() ?? "律所模板");
    } else if (typeof p?.data_base64 === "string") {
      bytes = Buffer.from(p.data_base64, "base64");
      name = String(p?.filename ?? "律所模板");
    } else throw validation("请选择模板文件");
    if (!/\.(dotx|docx)$/i.test(name)) throw new DomainError("unsupported_file", "请上传 Word 模板（.dotx）或用作模板的 Word 文档（.docx）", 422);
    const r = setDocTemplate(cx.db, id.tenantId, name, bytes);
    audit(cx.db, id, "doc_style.template_set", "tenant", id.tenantId, r.sha256 ?? undefined, cx.keyctx);
    return docStyleView(cx.db, id.tenantId, cx.config.activation?.firm_name ?? null);
  },
  "doc_style.clear_template": (_p, id) => {
    setDocTemplate(cx.db, id.tenantId, null, null);
    audit(cx.db, id, "doc_style.template_cleared", "tenant", id.tenantId, undefined, cx.keyctx);
    return docStyleView(cx.db, id.tenantId, cx.config.activation?.firm_name ?? null);
  },
  // 样张：一页虚构内容按当前版式生成，律师打开看看函头、字体、页码对不对
  "doc_style.sample": (p, id) => {
    // 界面上还没保存的选项也能出样张（复核 R15B-22）
    const draft = p?.draft && typeof p.draft === "object" ? (p.draft as Record<string, unknown>) : undefined;
    const { style, template } = houseStyleFor(cx.db, id.tenantId, cx.config.activation?.firm_name ?? null, draft);
    const out = createStyledDocx(markdownToBlocks(DOC_STYLE_SAMPLE), style, template);
    const saved = p?.save_path ? writeExportFile(String(p.save_path), out, cx.config.workspaceDir) : null;
    return { filename: saved?.name ?? "文书版式样张.docx", ...(saved ? { saved: true } : { data_base64: out.toString("base64") }) };
  },
  // ─── 专业数据库检索（第 77 批 D-374：本事项的检索任务；结果只在本机） ───
  "research.jobs": (p, id) => {
    const mid = String(p?.matter_id ?? "");
    requireMatterAccess(cx.db, mid, id);
    const rj = cx.deps.research?.() ?? null;
    if (!rj) return { configured: false, jobs: [] };
    const jobs = rj.list(mid, 50).map((j) => ({
      job_id: j.job_id,
      status: j.status,
      summary: j.summary,
      sources: j.sources,
      created_at: j.created_at,
      finished_at: j.finished_at,
      error: j.error,
      artifact_id: j.artifact_id,
      run_id: j.run_id,
      counts: j.result
        ? {
            ok: j.result.records.filter((r) => r.status === "ok").length,
            empty: j.result.records.filter((r) => r.status === "empty").length,
            error: j.result.records.filter((r) => r.status === "error").length,
          }
        : null,
      fees: j.fees,
      usage: j.usage,
      problems: j.problems.length,
    }));
    return { configured: true, jobs };
  },
  "research.cancel": async (p, id) => {
    const mid = String(p?.matter_id ?? "");
    cx.requireMatterWriter(cx.db, mid, id);
    const rj = cx.deps.research?.() ?? null;
    if (!rj) throw new DomainError("not_found", "本机没有配置专业数据库检索", 404);
    const v = await rj.cancel(mid, String(p?.job_id ?? ""), { tid: id.tenantId, uid: id.userId, mid });
    if (!v) throw new DomainError("not_found", "检索任务不存在", 404);
    audit(cx.db, id, "research.cancelled", "research_job", v.job_id, sha256Hex(JSON.stringify({ job_id: v.job_id, status: v.status })), cx.keyctx);
    return { status: v.status };
  },
  // ─── 律所自有订阅的专业数据库（第 78 批 D-378：本人用本所订阅账号授权；令牌只在本档案工作区） ───
  "prodb.status": () => {
    const svc = cx.deps.prodb?.() ?? null;
    return { configured: !!svc, items: svc ? svc.status() : [] };
  },
  "prodb.connect": async (p, id) => {
    const svc = cx.deps.prodb?.() ?? null;
    if (!svc) throw new DomainError("not_found", "本机没有启用专业数据库连接", 404);
    const source = String(p?.source ?? "");
    if (source !== "pkulaw" && source !== "wkinfo") throw new DomainError("validation", "不认识的数据库", 422);
    const r = await svc.begin(source);
    audit(cx.db, id, "prodb.connect_started", "prodb_connection", source, sha256Hex(source), cx.keyctx);
    return r;
  },
  "prodb.cancel": (p) => {
    const source = String(p?.source ?? "");
    if (source === "pkulaw" || source === "wkinfo") cx.deps.prodb?.()?.cancel(source);
    return { ok: true };
  },
  "prodb.check": async (p) => {
    const svc = cx.deps.prodb?.() ?? null;
    if (!svc) throw new DomainError("not_found", "本机没有启用专业数据库连接", 404);
    const source = String(p?.source ?? "");
    if (source !== "pkulaw" && source !== "wkinfo") throw new DomainError("validation", "不认识的数据库", 422);
    return svc.check(source);
  },
  "prodb.disconnect": async (p, id) => {
    const svc = cx.deps.prodb?.() ?? null;
    if (!svc) throw new DomainError("not_found", "本机没有启用专业数据库连接", 404);
    const source = String(p?.source ?? "");
    if (source !== "pkulaw" && source !== "wkinfo") throw new DomainError("validation", "不认识的数据库", 422);
    const r = await svc.disconnect(source);
    audit(cx.db, id, "prodb.disconnected", "prodb_connection", source, sha256Hex(JSON.stringify({ source, revoked: r.revoked })), cx.keyctx);
    return r;
  },
  // ─── 通用办公（第 78 批 D-379：PPT、文档、表格、深度研究、设计；不挂事项，产出只在本机） ───
  "office.list": (_p, id) => {
    const svc = cx.deps.office?.() ?? null;
    return { configured: !!svc, access: svc ? svc.access(id.tenantId, id.userId) : { state: "open" }, notice_version: OFFICE_NOTICE_VERSION, jobs: svc ? svc.list(id.tenantId, id.userId) : [] };
  },
  /** V55 G0②：个人第一次用通用办公，看过告知后确认一次。 */
  "office.ack_notice": (p, id) => {
    if (p?.version !== OFFICE_NOTICE_VERSION) throw validation("告知已更新，请看过新的再确认", { current_version: OFFICE_NOTICE_VERSION });
    const at = new Date().toISOString();
    cx.db.run(`INSERT OR IGNORE INTO office_notice_acks (tenant_id, user_id, version, acked_at) VALUES (?,?,?,?)`, [id.tenantId, id.userId, OFFICE_NOTICE_VERSION, at]);
    audit(cx.db, id, "office.notice_ack", "user", id.userId, sha256Hex(JSON.stringify({ version: OFFICE_NOTICE_VERSION })), cx.keyctx);
    return { version: OFFICE_NOTICE_VERSION, acked_at: at };
  },
  "office.get": (p, id) => {
    const svc = cx.deps.office?.() ?? null;
    const v = svc?.get(String(p?.job_id ?? ""), id.tenantId, id.userId) ?? null;
    if (!v) throw new DomainError("not_found", "没有这个办公任务", 404);
    return v;
  },
  // 附件暂存：主进程把律师选的文件句柄换成 path；本机抽文字核对当事人与个人标识，命中即不许附
  "office.stage": (p, id) => {
    const svc = cx.deps.office?.() ?? null;
    if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
    if (typeof p?.path !== "string") throw new DomainError("validation", "请先选择文件", 400);
    return svc.stage({ path: p.path, ...(typeof p?.filename === "string" ? { filename: p.filename } : {}) }, id.tenantId, id.userId);
  },
  "office.start": async (p, id) => {
    cx.assertNotRevokedForExport("通用办公");
    const svc = cx.deps.office?.() ?? null;
    if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
    const v = await svc.start({ mode: p?.mode, prompt: p?.prompt, stage_ids: p?.stage_ids }, id.tenantId, id.userId);
    audit(cx.db, id, "office.started", "office_job", v.job_id, sha256Hex(JSON.stringify({ job_id: v.job_id, mode: v.mode, turn: 1 })), cx.keyctx);
    return v;
  },
  "office.message": async (p, id) => {
    cx.assertNotRevokedForExport("通用办公");
    const svc = cx.deps.office?.() ?? null;
    if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
    const v = await svc.message(String(p?.job_id ?? ""), { prompt: p?.prompt, stage_ids: p?.stage_ids }, id.tenantId, id.userId);
    audit(cx.db, id, "office.revised", "office_job", v.job_id, sha256Hex(JSON.stringify({ job_id: v.job_id, turn: v.turn })), cx.keyctx);
    return v;
  },
  "office.close": async (p, id) => {
    const svc = cx.deps.office?.() ?? null;
    if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
    const v = await svc.close(String(p?.job_id ?? ""), id.tenantId, id.userId);
    audit(cx.db, id, "office.closed", "office_job", v.job_id, sha256Hex(v.job_id), cx.keyctx);
    return v;
  },
  "office.remove": async (p, id) => {
    const svc = cx.deps.office?.() ?? null;
    if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
    const jobId = String(p?.job_id ?? "");
    const r = await svc.remove(jobId, id.tenantId, id.userId);
    audit(cx.db, id, "office.removed", "office_job", jobId, sha256Hex(jobId), cx.keyctx);
    return r;
  },
  // 一份产出：预览图与图片给 base64；Word / Excel 给白名单 HTML（与成果预览同一渲染）；带 save_path（主进程换来的保存位置）即写到那里
  "office.file": (p, id) => {
    const svc = cx.deps.office?.() ?? null;
    if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
    const jobId = String(p?.job_id ?? "");
    // 产出文件用 output 指定（不叫 path / file：主进程会剥掉渲染进程送来的 path / save_path，只认对话框换来的）
    const f = svc.file(jobId, Number(p?.turn), String(p?.output ?? ""), id.tenantId, id.userId);
    if (p?.save_path) {
      cx.assertNotRevokedForExport("保存通用办公文件");
      // V55 G0③：通用办公产出的文件存到本机时同样是内部稿——能加的加一行看得见的标识；PDF、图片、CSV 加不了，写在建议的文件名上（桌面端）
      const m = markInternal(f.name, f.bytes, { produceId: cx.produceIdOf(jobId), baseline: `${jobId}:${Number(p?.turn)}` });
      const saved = writeExportFile(String(p.save_path), m.bytes, cx.config.workspaceDir);
      audit(cx.db, id, "office.saved", "office_job", jobId, sha256Hex(m.bytes), cx.keyctx);
      return { filename: saved?.name ?? f.name, saved: true, size_bytes: m.bytes.byteLength };
    }
    if (p?.as === "html") {
      const lower = f.name.toLowerCase();
      try {
        if (lower.endsWith(".docx")) return { filename: f.name, kind: "docx", html: renderDocxHtml(f.bytes).html };
        if (lower.endsWith(".xlsx")) {
          const r = renderXlsxHtml(f.bytes);
          return { filename: f.name, kind: "xlsx", html: r.html, summary: { sheets: r.sheets, sheet_names: r.sheetNames } };
        }
      } catch (e) {
        throw new DomainError("unsupported_file", `文件无法预览（${(e as Error).message.slice(0, 80)}），请保存后用 Word 或 Excel 打开`, 422);
      }
      throw new DomainError("unsupported_file", "该格式不支持应用内预览", 422);
    }
    if (f.bytes.byteLength > 25 * 1024 * 1024) throw new DomainError("validation", "文件过大：请保存到本机后打开", 413);
    return { filename: f.name, size_bytes: f.bytes.byteLength, data_base64: f.bytes.toString("base64") };
  },
  // ─── 数据去向（§15.2 egress.records：只读） ───
  "egress.records": (p, id) => {
    // 第 74 批：同事电脑上写的记录（团队共享事项经同步收到）带 foreign 与发起人姓名——只读显示，不要求本机核对
    const mark = (rs: ReturnType<typeof cx.egress.listRecords>) => rs.map((r) => ({ ...r, ...useOfRecord(r.note), ...(egressRecordForeign(cx.db, r, cx.keyctx.device.deviceId) ? { foreign: true, by_name: cx.foreignByName(r.run_id ?? null) } : {}) }));
    if (p?.run_id) {
      requireRunAccess(cx.db, String(p.run_id), id);
      return { records: mark(cx.egress.listRecords({ runId: String(p.run_id) })) };
    }
    if (p?.matter_id) {
      requireMatterAccess(cx.db, String(p.matter_id), id);
      return { records: mark(cx.egress.listRecords({ matterId: String(p.matter_id) })) };
    }
    throw validation("需要 run_id 或 matter_id");
  },
  /** V55 S1：不挂事项的出站（问答、通用办公）——按账号列，只有本人看得到，只列这台电脑发出的。 */
  "egress.personal": (_p, id) => {
    const rows = cx.db.all<{ record_id: string; note: string | null; destination_kind: string; destination_host: string; request_id: string | null; chars: number; segments: number; outcome: string; completed: number; created_at: string }>(
      `SELECT e.record_id, e.destination_kind, e.destination_host, e.request_id, e.chars, e.segments, e.pseudonym_counts, e.note, e.outcome, e.completed, e.created_at FROM egress_records e
        WHERE e.tenant_id = ? AND json_valid(e.note) AND json_extract(e.note, '$.by') = ? AND ${localEgressSql("e")} ORDER BY e.created_at DESC LIMIT 200`,
      [id.tenantId, id.userId, cx.keyctx.device.deviceId, cx.keyctx.device.deviceId],
    );
    return { records: rows.map((r: any) => ({ ...r, pseudonym_counts: JSON.parse(r.pseudonym_counts ?? "{}"), ...useOfRecord(r.note) })) };
  },
  /** 结果不明的出站（复核 S4-21：预写后闸门或内核中断）：待人工对账的清单（本人可见的事项）。 */
  "egress.unresolved": (p, id) => {
    const rows = cx.db.all<{ record_id: string; matter_id: string; run_id: string | null; destination_kind: string; destination_host: string; note: string | null; created_at: string }>(
      `SELECT e.record_id, e.matter_id, e.run_id, e.destination_kind, e.destination_host, e.note, e.created_at
         FROM egress_records e JOIN matters m ON m.matter_id = e.matter_id
        WHERE e.outcome = 'unknown' AND e.tenant_id = ? AND ${localEgressSql("e")} ${p?.matter_id ? "AND e.matter_id = ?" : ""}
        ORDER BY e.created_at DESC LIMIT 200`,
      // 第 74 批：只列这台电脑写的（同事电脑上的结果不明由他在自己电脑上核对）
      p?.matter_id ? [id.tenantId, cx.keyctx.device.deviceId, cx.keyctx.device.deviceId, String(p.matter_id)] : [id.tenantId, cx.keyctx.device.deviceId, cx.keyctx.device.deviceId],
    );
    const visible = rows.filter((r) => {
      try {
        requireMatterAccess(cx.db, r.matter_id, id);
        return true;
      } catch {
        return false;
      }
    });
    return {
      records: visible.map((r) => {
        const note = safeJson(r.note);
        return { ...r, note: undefined, purpose: note.purpose ?? null, reconcile: note.reconcile ?? "pending", resolution: note.resolution ?? null };
      }),
    };
  },
  /** 人工对账（复核 S4-21）：律师或管理员核实后登记结论（只追加结论与签名审计事件，不改写信封内的事实）。 */
  "egress.reconcile": (p, id) => {
    const recordId = String(p?.record_id ?? "");
    const resolution = p?.resolution === "confirmed_sent" || p?.resolution === "not_sent" || p?.resolution === "unknown" ? p.resolution : null;
    if (!resolution) throw validation("resolution 须为 confirmed_sent、not_sent 或 unknown");
    const row = cx.db.get<{ matter_id: string; run_id: string | null; note: string | null; outcome: string }>(`SELECT matter_id, run_id, note, outcome FROM egress_records WHERE record_id = ? AND tenant_id = ?`, [recordId, id.tenantId]);
    if (!row) throw notFound("去向记录不存在");
    requireMatterAccess(cx.db, row.matter_id, id);
    cx.requireMatterWriter(cx.db, row.matter_id, id, { allowClosed: true });
    // 第 74 批：同事电脑上写的记录只读——是否发出只有他的电脑知道，不在这台电脑上登记结论
    if (egressRecordForeign(cx.db, { record_id: recordId, run_id: row.run_id }, cx.keyctx.device.deviceId)) {
      throw new DomainError("conflict", "这条记录是同事电脑上发起的任务留下的：是否已发出以他电脑上的记录为准，不用在这台电脑上核对", 409, { reason: "foreign_record" });
    }
    if (row.outcome !== "unknown") throw validation("只有结果不明的记录需要对账");
    const prev = safeJson(row.note);
    // 已有结论时须显式改判（override），历次结论保留在备注与签名审计链中
    if (prev.reconcile === "done" && p?.override !== true) throw validation("该记录已登记对账结论；如需改判请明确 override");
    const history = Array.isArray(prev.reconcile_history) ? prev.reconcile_history : [];
    if (prev.reconcile === "done") history.push({ resolution: prev.resolution, resolved_by: prev.resolved_by, resolved_at: prev.resolved_at });
    const note = { ...prev, reconcile: "done", resolution, resolved_by: id.userId, resolved_at: nowIso(), ...(history.length ? { reconcile_history: history } : {}) };
    cx.db.run(`UPDATE egress_records SET note = ? WHERE record_id = ?`, [JSON.stringify(note), recordId]);
    audit(cx.db, id, "egress.reconciled", "egress_record", recordId, sha256Hex(JSON.stringify({ record_id: recordId, resolution })), cx.keyctx);
    return { ok: true };
  },
  // ─── 内核状态（「连接」页与底栏：模型通道、存储位置、队列） ───
  /** 方法模板（Kimi Code Skills）：已验签、会在开放任务中提供给 Agent 的方法模板清单。 */
  "skills.list": () => {
    const sk = cx.deps.skills;
    if (!sk) return { ok: false, reason: "未配置方法模板包", skills: [] };
    if (!sk.ok) return { ok: false, reason: sk.reason, skills: [] };
    return {
      ok: true,
      content_sha256: sk.contentSha256,
      skills: sk.skills.map((x) => ({ id: x.id, title: x.title, description: x.description, version: x.version, tier: x.tier, lines: x.lines, not_for: x.not_for ?? [], origin: x.origin ?? null, license: x.license ?? null })),
    };
  },
  /** V55 §4.2：这个方法在这个事项上还缺什么（开始面板上的一句）。 */
  "skills.needs": (p, id) => {
    const mid = String(p?.matter_id ?? "");
    requireMatterAccess(cx.db, mid, id);
    const x = cx.deps.skills?.ok ? cx.deps.skills.skills.find((s) => s.id === String(p?.skill ?? "")) : undefined;
    return { missing: needsOf(cx.db, mid, x?.needs).filter((n) => !n.met).map((n) => ({ key: n.key, text: n.text })) };
  },
  // 本事项的审查要点（v9.4 第 22 批，C1 #21、#22）：律师写或审定启用；审合同的任务发起时快照在用的一版。文字不进审计，审计记版本与摘要
  "review_rules.get": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    return listRuleSets(cx.db, matter.matter_id);
  },
  "review_rules.save": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    assertNotSample(cx.db, matter.matter_id, "设审查要点");
    const v = cx.db.tx(() => saveRules(cx.db, { tenantId: matter.tenant_id, matterId: matter.matter_id, userId: id.userId }, { title: p?.title, rules: p?.rules, from_draft: p?.from_draft, base_version: p?.base_version }));
    audit(cx.db, id, "review_rules.saved", "matter", matter.matter_id, sha256Hex(JSON.stringify({ version: v.version, sha256: v.sha256, rules: v.rules.length, from_draft: !!p?.from_draft })), cx.keyctx);
    return { ...listRuleSets(cx.db, matter.matter_id), saved: v };
  },
  "review_rules.retire": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    assertNotSample(cx.db, matter.matter_id, "停用审查要点");
    const r = retireRules(cx.db, matter.matter_id, p?.base_version);
    if (r.retired) audit(cx.db, id, "review_rules.retired", "matter", matter.matter_id, undefined, cx.keyctx);
    return listRuleSets(cx.db, matter.matter_id);
  },
  "review_rules.discard_draft": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    discardDraft(cx.db, matter.matter_id, String(p?.rule_set_id ?? ""));
    audit(cx.db, id, "review_rules.draft_discarded", "matter", matter.matter_id, undefined, cx.keyctx);
    return listRuleSets(cx.db, matter.matter_id);
  },
  // 我的写作偏好（v9.4 第 22 批，C1 #29）：只存格式与文风，按律师本人存在本机
  // AI 辅助授权的律师设置（第 48 批 D-202；第 51 批 D-216 起只用于预填常用条款出处，不再替新事项自动记录）
  // 第 73 批（P2-3）：给 matter_id 时按事项范围给次处理者清单与数据去向（授权卡、重新确认据此）
  "ai_authorization.get": (p, id) => {
    const mid = typeof p?.matter_id === "string" && p.matter_id ? p.matter_id : null;
    const m = mid ? (requireMatterAccess(cx.db, mid, id) as { matter_id: string; collab_scope: string }) : null;
    return cx.aiAuthorizationOf(id.tenantId, id.userId, m);
  },
  "ai_authorization.set": (p, id) => {
    const hasTerms = p?.engagement_terms !== undefined;
    const hasRef = p?.default_ref !== undefined;
    if (!hasTerms && !hasRef) throw validation("需要 engagement_terms 或 default_ref");
    if (hasTerms && typeof p.engagement_terms !== "boolean") throw validation("engagement_terms 须为布尔值");
    const ref = normalizeRef(p?.default_ref, "常用条款出处");
    if (!ref.ok) throw validation(ref.message);
    const cur = cx.aiAuthorizationOf(id.tenantId, id.userId);
    const terms = hasTerms ? p.engagement_terms === true : cur.engagement_terms;
    const defaultRef = hasRef ? ref.value : cur.default_ref;
    const at = new Date().toISOString();
    cx.db.run(
      `INSERT INTO user_ai_authorization (tenant_id, user_id, engagement_terms, default_ref, updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(tenant_id, user_id) DO UPDATE SET engagement_terms = excluded.engagement_terms, default_ref = excluded.default_ref, updated_at = excluded.updated_at`,
      [id.tenantId, id.userId, terms ? 1 : 0, defaultRef, at],
    );
    // 签名审计链：谁、何时开关或改了常用出处（出处原文不进摘要；已建事项的记录不随之改写）
    audit(cx.db, id, "ai_authorization.set", "user", id.userId, sha256Hex(JSON.stringify({ engagement_terms: terms, default_ref_changed: hasRef, has_default_ref: !!defaultRef })), cx.keyctx);
    return cx.aiAuthorizationOf(id.tenantId, id.userId);
  },
  // 首次使用 AI 的数据去向告知（第 51 批，D-216）：律师本人看过哪一版；告知版本更新后须重新确认
  "ai_notice.get": (_p, id) => cx.aiNoticeOf(id.tenantId, id.userId),
  "ai_notice.ack": (p, id) => {
    if (p?.version !== AI_NOTICE_VERSION) throw validation(`告知已更新（当前版本 ${AI_NOTICE_VERSION}），请阅读新的告知后再确认`, { current_version: AI_NOTICE_VERSION });
    const at = new Date().toISOString();
    cx.db.run(
      `INSERT INTO user_ai_notice (tenant_id, user_id, version, acked_at) VALUES (?,?,?,?)
       ON CONFLICT(tenant_id, user_id) DO UPDATE SET version = excluded.version, acked_at = excluded.acked_at`,
      [id.tenantId, id.userId, AI_NOTICE_VERSION, at],
    );
    audit(cx.db, id, "ai_notice.ack", "user", id.userId, sha256Hex(JSON.stringify({ version: AI_NOTICE_VERSION, subprocessors: AI_SUBPROCESSORS.version })), cx.keyctx);
    return cx.aiNoticeOf(id.tenantId, id.userId);
  },
  "writing_prefs.get": (_p, id) => getWritingPrefs(cx.db, id.tenantId, id.userId),
  "writing_prefs.set": (p, id) => {
    const { tokens } = cx;
    const prefs = setWritingPrefs(cx.db, id.tenantId, id.userId, (p ?? {}) as Record<string, unknown>, tokens ? (mid, text) => tokens.partiesIn(mid, text) : undefined);
    audit(cx.db, id, "writing_prefs.set", "user", id.userId, sha256Hex(JSON.stringify({ signature: !!prefs.signature, citation: prefs.citation, notes: !!prefs.notes })), cx.keyctx);
    return prefs;
  },
  // 本所范本库（v9.4 第 24 批，C1 #23；10-23 拍板）：律师主动放入、去掉客户信息的范本；按律所存在这台电脑；范本库本身不发给 AI（照着改并接受的文字、放进事项的范本随任务发出，复核 Q6-02）。文字不进审计
  "firm_templates.list": (_p, id) => ({ templates: listTemplates(cx.db, id.tenantId), contract_types: TEMPLATE_CONTRACT_TYPES }),
  "firm_templates.get": (p, id) => getTemplate(cx.db, id.tenantId, String(p?.template_id ?? "")),
  /**
   * 放入范本：文件（Word / 纯文本）或粘贴的文字。逐条查像客户信息的写法（本人全部事项的当事人含简称别名、案号、证件号、手机号、账号、邮箱）：
   * 查到且没要求替换的不保存，返回 needs_cleanup 与命中清单；replace_hits = true 时换成【】占位符后保存。
   */
  "firm_templates.add": (p, id) => {
    let text: string;
    let sourceName: string | null = null;
    if (p?.file || typeof p?.data_base64 === "string") {
      const name = String(p?.filename ?? (p?.file ? String(p.file).split(/[\\/]/).pop() : "") ?? "");
      if (!/\.(docx|txt)$/i.test(name)) throw new DomainError("unsupported_file", "请放入 Word 文档（.docx）或纯文本（.txt）；PDF 和扫描件请先转成 Word", 422);
      let bytes: Buffer;
      if (p?.file) {
        if (statSync(String(p.file)).size > 5 * 1024 * 1024) throw new DomainError("validation", "范本文件过大（上限 5 MB）", 422);
        bytes = readFileSync(String(p.file));
      } else {
        // 开发形态传字节：同样 5 MB 上限（复核 Q6-11）
        if (String(p.data_base64).length > Math.ceil((5 * 1024 * 1024 * 4) / 3) + 4) throw new DomainError("validation", "范本文件过大（上限 5 MB）", 422);
        bytes = Buffer.from(String(p.data_base64), "base64");
      }
      text = parseDocument(name, /\.txt$/i.test(name) ? "text/plain" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes).text;
      sourceName = name.slice(0, 120);
    } else if (typeof p?.text === "string") text = p.text;
    else throw validation("请选择范本文件或粘贴范本正文");
    const t = prepareTemplate({ title: p?.title, contract_type: p?.contract_type, stance: p?.stance, note: p?.note, text });
    const myMatters = cx.tokens
      ? cx.db.all<{ matter_id: string }>(`SELECT m.matter_id FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL WHERE m.tenant_id = ? AND m.lifecycle <> 'purged'`, [id.userId, id.tenantId])
      : [];
    // 每个事项的当事人查找器只建一次（复核 Q6-11）
    const finders = myMatters.map((m) => cx.tokens!.partyFinder(m.matter_id));
    const spans = (txt: string) => finders.flatMap((f) => f(txt));
    // 名称、立场、说明里也不能有客户信息（列表里会显示）
    const meta = textHits([t.title, t.stance ?? "", t.note ?? ""].join("\n"), spans);
    if (meta.length > 0) throw validation(`范本名称、立场或说明里${HIT_KIND_TEXT[meta[0]!.kind]}（${meta[0]!.text}）：请改成不指向具体客户的写法`);
    // 原文件名常带客户名称（复核 Q6-05）：查到的不留文件名
    if (sourceName && textHits(sourceName, spans).length > 0) sourceName = null;
    const hits = findHits(t.clauses, spans);
    if (hits.length > 0 && p?.replace_hits !== true) {
      return { status: "needs_cleanup", hits: hits.slice(0, 200).map((h) => ({ ...h, heading: t.clauses.find((c) => c.seq === h.seq)?.heading ?? "", reason: HIT_KIND_TEXT[h.kind] })), clauses: t.clauses.length };
    }
    const clauses = hits.length > 0 ? replaceHits(t.clauses, hits) : t.clauses;
    // 换完再查一遍（复核 Q6-04）：还有的不保存
    const left = hits.length > 0 ? findHits(clauses, spans) : [];
    if (left.length > 0) throw validation(`换成占位符后仍有像客户信息的写法（${left[0]!.text}）：请改原文件后再放入`);
    const saved = saveTemplate(cx.db, { tenantId: id.tenantId, userId: id.userId }, { ...t, clauses }, sourceName);
    audit(cx.db, id, "firm_template.added", "firm_template", saved.template_id, saved.sha256, cx.keyctx);
    return { status: "saved", template: saved, replaced: hits.length };
  },
  "firm_templates.remove": (p, id) => {
    const tid = String(p?.template_id ?? "");
    const { template } = getTemplate(cx.db, id.tenantId, tid);
    // 只有放入的人、律所管理员或合伙人能删（复核 Q6-13：这台电脑上的成员共用范本库）
    if (template.created_by !== id.userId) {
      const role = cx.db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId])?.role;
      if (role !== "firm_admin" && role !== "partner") throw forbidden("只有放入这份范本的人、律所管理员或合伙人能删除");
    }
    removeTemplate(cx.db, id.tenantId, tid);
    audit(cx.db, id, "firm_template.removed", "firm_template", tid, template.sha256, cx.keyctx);
    return { templates: listTemplates(cx.db, id.tenantId) };
  },
  // 把一份范本放进事项作为参考材料（律师自己选的事项）：之后起草合同、从范本整理审查要点等方法按事项材料使用——这时才随任务发给 AI
  "firm_templates.to_matter": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id, { action: "add" });
    const { template, clauses } = getTemplate(cx.db, id.tenantId, String(p?.template_id ?? ""));
    const bytes = createDocx(template.title, clauses.map((c) => ({ heading: "", paragraphs: c.text.split("\n") })), { mark: false });
    const r = (await cx.api["materials.import"]!({ matter_id: matter.matter_id, data_base64: bytes.toString("base64"), filename: `${template.title}（本所范本）.docx`, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, id)) as { document_version_id: string; filename?: string };
    await cx.api["materials.set_role"]!({ document_version_id: r.document_version_id, role: "reference" }, id);
    audit(cx.db, id, "firm_template.to_matter", "firm_template", template.template_id, r.document_version_id, cx.keyctx);
    return { document_version_id: r.document_version_id, filename: r.filename ?? `${template.title}（本所范本）.docx` };
  },
  // 审查工作台卡片的“本所范本对此条的写法”：只在本机比对，不发给 AI；同类合同的范本优先，立场不同的标出来
  "firm_templates.for_card": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const card = cx.db.get<{ document_version_id: string | null; kind: string | null; anchor_text: string; issue: string; suggestion: string | null; clause_ref: string | null }>(
      `SELECT document_version_id, kind, anchor_text, issue, suggestion, clause_ref FROM risk_cards WHERE card_id = ? AND matter_id = ?`,
      [String(p?.card_id ?? ""), matter.matter_id],
    );
    if (!card) throw notFound("卡片");
    const contractType = card.document_version_id ? (triageMatter(cx.db, matter.matter_id).find((x) => x.document_version_id === card.document_version_id)?.contract_type ?? null) : null;
    const text = [card.clause_ref ?? "", card.issue, card.suggestion ?? "", card.kind === "missing" ? "" : card.anchor_text].join("\n");
    return { items: matchClauses(cx.db, id.tenantId, { text, contract_type: contractType, stance: matter.stance ?? null }), library_size: listTemplates(cx.db, id.tenantId).length };
  },
  // 管理员：律所策略与连接器登记的起草、签名（本机设备签名；签名前在本机重算放宽项）、发布
  "firm_policy.drafts": async (_p, id) => {
    cx.requireAdminDevice(id);
    return { drafts: await cx.cpCall(() => cx.deps.controlPlane!.drafts()) };
  },
  "firm_policy.create_draft": async (p, id) => {
    cx.requireAdminDevice(id);
    const kind = p?.kind === "connector" ? "connector" : "policy";
    const draft = await cx.cpCall(() =>
      kind === "policy"
        ? cx.deps.controlPlane!.createDraft({ kind: "policy", body: p?.body, ...(p?.ttl_days !== undefined ? { ttl_days: Number(p.ttl_days) } : {}) })
        : cx.deps.controlPlane!.createDraft({ kind: "connector", connector: p?.connector }),
    );
    audit(cx.db, id, "firm_policy.draft", kind, draft.draft_id, sha256Hex(JSON.stringify(draft.relaxations)), cx.keyctx);
    return { draft };
  },
  "firm_policy.sign": async (p, id) => {
    cx.requireAdminDevice(id);
    // 签名绑定界面所见的确切内容（复核 S6-B02）：界面交回它展示的草稿摘要，内核比对后才签
    const draft = await cx.cpCall(() => cx.deps.controlPlane!.signDraft(String(p?.draft_id ?? ""), String(p?.expected_digest ?? "")));
    audit(cx.db, id, "firm_policy.sign", draft.kind, draft.draft_id, sha256Hex(JSON.stringify({ relaxations: draft.relaxations, version: (draft.doc as { version?: number }).version ?? null })), cx.keyctx);
    return { draft };
  },
  "firm_policy.publish": async (p, id) => {
    cx.requireAdminDevice(id);
    await cx.cpCall(() => cx.deps.controlPlane!.publishDraft(String(p?.draft_id ?? "")));
    audit(cx.db, id, "firm_policy.publish", "draft", String(p?.draft_id ?? ""), undefined, cx.keyctx);
    // 发布后立即同步：本机按同一规则独立核验后才生效
    const report = await cx.deps.controlPlane!.sync();
    return { report, status: cx.deps.governance!.status() };
  },
  // ─── 第 73 批（D-309，契约 §2.6）：同事之间同步的开通与续期（管理员电脑；签名在本机管理员设备上做） ───
  "firm_policy.share_relay_status": async (_p, id) => cx.shareRelayStatusView(id),
  "firm_policy.share_relay_enable": async (p, id) => {
    cx.requireShareRelayManager(id);
    if (!cx.relayConfigured()) throw validation("中软还没开通同事之间同步（共享通道还没部署）：开通后再来", { reason: "relay_not_configured" });
    const ttl = cx.ttlDaysParam(p?.ttl_days);
    const st = await cx.shareRelayStatusView(id);
    if (st.state === "allowed") return { ...st, published: false, lawyer_note: "同事之间同步已开通" };
    // D-311（取代 D-94 的“须中软重置”约定）：关闭后再开通与首次开通同一流程（管理员签名门限）；控制面与中继都只看现行规则，不需要也不拦
    const body = cx.shareRelayBodies().enable;
    if (!body) throw new DomainError("provider_unavailable", "这台电脑上的律所策略认不出：请先同步一次再开通", 502, { reason: "policy_unrecognized" });
    return cx.shareRelaySign(id, "enable", body, ttl, cx.draftIdParam(p?.draft_id));
  },
  "firm_policy.share_relay_renew": async (p, id) => {
    cx.requireShareRelayManager(id);
    if (!cx.relayConfigured()) throw validation("中软还没开通同事之间同步（共享通道还没部署）", { reason: "relay_not_configured" });
    const body = cx.shareRelayBodies().renew;
    if (!body) throw validation("同事之间同步还没开通：请先开通", { reason: "not_enabled" });
    return cx.shareRelaySign(id, "renew", body, cx.ttlDaysParam(p?.ttl_days), cx.draftIdParam(p?.draft_id));
  },
  // ─── 法规库状态（§9：界面显示「法规库最后更新日」；签名无效时内核已拒载，不会走到这里） ───
  "lawdb.status": (_p, _id) => {
    const st = cx.lawdb.status();
    // 覆盖范围如实说（第 13 批，评审 Z1）：收录不足 50 部即“演示范围”——多数引用无法自动核对，复核页要求逐条人工核对
    const level = st.laws_count < 50 ? "sample" : st.laws_count < 300 ? "partial" : "standard";
    // V23（2026-11-20 核验）：来源按登记如实说——36 部已是官方发布文本，不再统称“演示范围”；全是演示数据时才这么写
    const official = st.source_breakdown.find((b) => b.reliability === "official_text_collected");
    const others = st.source_breakdown.filter((b) => b.reliability !== "official_text_collected");
    const short: Record<string, string> = { demo_seed: "为演示数据", inferred_from_amendment_decision: "依据修改决定推定" };
    const origin = official
      ? `（${official.laws} 部按官方发布文本采集${others.length > 0 ? `；另有 ${others.map((b) => (b.reliability === "official_metadata_only" ? `${b.laws} 部只登记了目录（条数与施行日，未收正文）` : `${b.articles} 条${short[b.reliability] ?? `来源类别为 ${b.reliability || "未登记"}`}`)).join("、")}` : ""}）`
      : "（演示范围）";
    // 第 78 批：收到 50 部后进“partial”档，库外引用照样核对不了——“只收录 / 库外无法自动核对”的说法到 standard 才去掉
    const scope = level !== "standard" ? `目前只收录 ${st.laws_count} 部法律法规、${st.articles_count} 条正文${origin}，库外的引用无法自动核对` : `收录 ${st.laws_count} 部 / ${st.versions_count} 个版本${official ? origin : ""}`;
    const collected = official?.collected_until ? ` · 条文采集截至 ${official.collected_until}` : "";
    // 期限计算用的节假日表：随法规库签名分发的，还是应用内置的（v9.4 第 22 批，偏离 D-128 回归计划）
    const hs = holidaySource();
    const hy = hs.years_covered;
    const holidays = { from: hs.from, years: hy, text: `节假日表 ${hy.length ? `${hy[0]}—${hy[hy.length - 1]} 年` : "未收录"}（${hs.from === "package" ? "随法规库更新" : "应用内置"}）` };
    return {
      ...st,
      coverage: { level, laws: st.laws_count, articles: st.articles_count },
      holidays,
      display: `${scope} · 法规库最后更新 ${st.built_at.slice(0, 10)}${collected} · 签名有效 · ${holidays.text}`,
    };
  },
  // ─── IM 绑定（§11.2：发送人↔成员；绑定操作只在本机/控制台） ───
  "im.bind": (p, id) => {
    const platform = String(p?.platform ?? "");
    const imUserId = String(p?.im_user_id ?? "");
    const memberId = String(p?.member_id ?? "");
    if (!platform || !imUserId || !memberId) throw validation("需要 platform / im_user_id / member_id");
    if (!cx.db.get(`SELECT 1 AS x FROM users WHERE user_id = ? AND tenant_id = ?`, [memberId, id.tenantId])) throw validation(`成员 ${memberId} 不存在`);
    cx.db.run(
      `INSERT INTO im_bindings (tenant_id, platform, im_user_id, member_id, bound_by) VALUES (?,?,?,?,?)
       ON CONFLICT(tenant_id, platform, im_user_id) DO UPDATE SET member_id = excluded.member_id, bound_by = excluded.bound_by`,
      [id.tenantId, platform, imUserId, memberId, id.userId],
    );
    audit(cx.db, id, "im.bind", "member", memberId, `${platform}:${imUserId}`, cx.keyctx);
    return { platform, im_user_id: imUserId, member_id: memberId, note: "已绑定（机器人消息将按此归属成员；仅律所内部人员，群转发不扩权）" };
  },
  "im.list": (_p, id) => {
    const bindings = cx.db.all(`SELECT platform, im_user_id, member_id, bound_by, created_at FROM im_bindings WHERE tenant_id = ? ORDER BY created_at DESC`, [id.tenantId]);
    return { bindings };
  },
  "im.unbind": (p, id) => {
    const platform = String(p?.platform ?? "");
    const imUserId = String(p?.im_user_id ?? "");
    cx.db.run(`DELETE FROM im_bindings WHERE tenant_id = ? AND platform = ? AND im_user_id = ?`, [id.tenantId, platform, imUserId]);
    audit(cx.db, id, "im.unbind", "member", String(p?.member_id ?? imUserId), platform, cx.keyctx);
    return { ok: true };
  },
  // ─── 审计链（§6.4：全量重放校验；手动检查点。只记元数据与 hash，不存正文） ───
  // 分批让出事件循环（复核 B4-R12）：长链校验不挡住子进程心跳与界面请求
  "audit.verifyChain": (_p, _id) => cx.keyctx.signer.verifyChainAsync(),
  "audit.checkpoint": (p, _id) => {
    const kind = p?.kind === "daily" ? ("daily" as const) : ("manual" as const);
    const cp = cx.keyctx.signer.checkpoint(kind);
    return cp
      ? { checkpoint: cp, note: "已对当前链头签名写检查点（时间戳锚定在后续阶段；采用哈希校验技术，不宣称司法存证效力）" }
      : { checkpoint: null, note: "链为空或链头未变，未重复检查点" };
  },
});

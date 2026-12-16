/**
 * Agent 可调用的结构化产出与材料目录工具（2026-10-13 审计 D2；历史 Demo 融合方案 §3.3）：
 *   materials.list      本任务的材料目录（解析版本、字数、页数、识别质量、快照序号）——覆盖清单与“未读取”声明的依据
 *   riskcards.submit    提交风险卡（锚点在文档令牌化视图中定位；依据离线核验）→ 审查工作台
 *   riskcards.list      读取风险卡（例如只取律师已接受的卡写修订稿）
 *   facts.submit        提交事实行（材料声称 / 推论 / 待确认；Agent 不能标“律师确认”）
 *   facts.list          读取事实行（文书与汇报只引用律师确认的事实）
 *   xlsx.render_table   按列生成 Excel 表格，登记为本任务的草稿成果（统一格式，不用执行域里拼表）
 *   xlsx.edit_cells     在本任务已生成的表格上逐格修改，登记为同名表格的新版本（V16 第 41 批）
 *
 * 事项与任务一律取自端点按任务记录派生的身份（claims.mid / claims.rid；local-server toolClaims），不采信参数里的事项。
 * 结果交回 Agent 前由本机端点按事项令牌化（local-server tokenizeToolResult）。
 */
import { readBrief } from "../../services/argument-brief.ts";
import { DomainError, sha256Hex } from "@zr-legal/domain";
import { createXlsx, readCreatedXlsx, type SheetSpec } from "@zr-legal/docx-engine";
import { slog } from "@zr-legal/safe-log";
import type { InvokeCtx } from "../registry.ts";
import { confirmedView, latestOutline, submitOutline } from "../../services/argument-outlines.ts";
import { proposeDraft } from "../../services/review-rules.ts";
import { fillCells, tableForAgent } from "../../services/review-tables.ts";
import { acceptedText, changesDocument, listFacts, listRiskCards, submitFacts, submitRiskCards, riskCardProgress } from "../../services/review-cards.ts";
import { latestOfLineage, sameFollowUpChain } from "../../services/artifact-lineage.ts";
import { checkDeliverable, factRefNos, qualityScrubNote, scrubQualityRows } from "../../services/deliverable-check.ts";
import { calcOvertime, overtimeSheet, type CalcOvertimeParams } from "./labor-overtime.ts";
import { FACT_COLUMNS, FACT_SHEET_NAME, factTableRows, unknownFactNote } from "../../services/fact-refs.ts";
import { cellChars, shrinkCheck } from "../../services/version-shrink.ts";
import { registerRunDraft, type RunDraft } from "../../services/run-draft.ts";
import { amountWordsConflicts, extractFacts, payDayConflicts, type FactRow } from "../../executor/casefile.ts";
import { materialCaseIndex } from "../../services/case-provenance.ts";

function scopeOf(ctx: InvokeCtx): { tenantId: string; matterId: string; runId: string | null } {
  const mid = ctx.claims.mid;
  if (!mid) throw new DomainError("forbidden", "令牌未绑定事项", 403);
  return { tenantId: String(ctx.claims.tid ?? ""), matterId: mid, runId: typeof ctx.claims.rid === "string" ? ctx.claims.rid : null };
}

/** 本任务发起时律师勾选的材料（按勾选顺序）；不在任务里调用、或任务没有勾选任何材料时为空。 */
function selectedMaterials(ctx: InvokeCtx): string[] {
  const s = scopeOf(ctx);
  if (!s.runId) return [];
  const run = ctx.db.get<{ input_snapshot: string | null; matter_id: string }>(`SELECT input_snapshot, matter_id FROM runs WHERE run_id = ?`, [s.runId]);
  if (!run || run.matter_id !== s.matterId) return [];
  try {
    const snap = typeof run.input_snapshot === "string" ? JSON.parse(run.input_snapshot) : run.input_snapshot;
    return Array.isArray(snap?.document_version_ids) ? snap.document_version_ids.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * 本任务能读的材料范围（V18 第 43 批）：律师在开始面板或输入框里勾选了材料的，勾选的就是边界——没勾的不读；
 * 一份都没勾的（只写了一句话就发起）不设边界，可读本事项全部材料，返回 null。
 * 原先不论勾没勾，助手都能按编号读事项里的任何材料（2026-10-14 的设计，早于开始面板的勾选）：真实回归里交割清单只勾了签署版，
 * 成果却引用了没勾的章程与股东名册；而独立复核只看勾选的材料，两边范围对不上；发给 AI 的内容也超出了律师选的范围。
 */
export function taskMaterialScope(ctx: InvokeCtx): Set<string> | null {
  const selected = selectedMaterials(ctx);
  return selected.length > 0 ? new Set(selected) : null;
}

/** 助手按材料编号读取或改写前的把关：不在本任务勾选范围内的拒绝，并说明该怎么办（给助手看的话）。 */
export function assertMaterialInScope(ctx: InvokeCtx, documentVersionId: unknown): void {
  const scope = taskMaterialScope(ctx);
  const id = String(documentVersionId ?? "");
  if (!scope || !id || scope.has(id)) return;
  const name = ctx.db.get<{ filename: string }>(`SELECT filename FROM document_versions WHERE document_version_id = ? AND matter_id = ?`, [id, scopeOf(ctx).matterId])?.filename;
  // 不属于本事项或不存在的编号，交给各工具自己的校验（统一 404，不泄露对象是否存在）
  if (!name) return;
  throw new DomainError("forbidden", `《${name}》没有勾选给本次任务，不能读取。需要用到它时不要绕开：在给律师的最终答复里写明“这份材料本次没有提供、可能相关”，请律师在追问时补勾这份材料，或勾选后重新发起任务`, 403);
}

/** 本任务的材料目录：任务选定的材料（按快照顺序编号，与工作区 materials/NNN-文件名.txt 对应）；勾选了材料的任务，事项里没勾的只列文件名、不能读取。 */
export function materialsList(ctx: InvokeCtx) {
  const s = scopeOf(ctx);
  const selected = selectedMaterials(ctx);
  const bounded = selected.length > 0;
  const docs = ctx.db.all<{ document_version_id: string; filename: string; mime: string; created_at: string; superseded: number }>(
    `SELECT dv.document_version_id, dv.filename, dv.mime, dv.created_at,
            (SELECT COUNT(*) FROM document_versions n WHERE n.supersedes = dv.document_version_id) AS superseded
       FROM document_versions dv WHERE dv.matter_id = ? AND dv.quarantined_at IS NULL ORDER BY dv.created_at`,
    [s.matterId],
  );
  const latestParse = (docId: string) =>
    ctx.db.get<{ parse_version_id: string; page_count: number | null; quality_flags: string; chars: number }>(
      `SELECT pv.parse_version_id, pv.page_count, pv.quality_flags, LENGTH(pt.content) AS chars
         FROM parse_versions pv JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id
        WHERE pv.document_version_id = ? ORDER BY pv.created_at DESC LIMIT 1`,
      [docId],
    );
  let snapshotIndex = 0;
  const index = new Map<string, number>();
  for (const id of selected) if (docs.some((d) => d.document_version_id === id) && latestParse(id)) index.set(id, ++snapshotIndex);
  const out = docs.map((d) => {
    const p = latestParse(d.document_version_id);
    let flags: string[] = [];
    try {
      flags = p ? JSON.parse(p.quality_flags ?? "[]") : [];
    } catch {
      flags = [];
    }
    const low = p
      ? ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM parse_pages WHERE parse_version_id = ? AND quality != 'ok'`, [p.parse_version_id])?.n ?? 0
      : 0;
    const quality = !p ? "unreadable" : low > 0 ? "partial" : flags.some((f) => /ocr/i.test(f)) ? "ocr" : "ok";
    // 勾选了材料的任务：没勾的只给文件名（让助手能提醒律师“事项里还有这份”），不给编号、字数与识别质量，也读不到
    if (bounded && !index.has(d.document_version_id)) {
      return { document_version_id: null, parse_version_id: null, filename: d.filename, in_this_task: false, not_provided: true as const, snapshot_index: null, chars: 0, page_count: null, quality: "not_provided", pages_with_issues: 0, superseded: d.superseded > 0 };
    }
    return {
      document_version_id: d.document_version_id,
      parse_version_id: p?.parse_version_id ?? null,
      filename: d.filename,
      in_this_task: index.has(d.document_version_id),
      snapshot_index: index.get(d.document_version_id) ?? null,
      chars: p?.chars ?? 0,
      page_count: p?.page_count ?? null,
      quality,
      pages_with_issues: low,
      superseded: d.superseded > 0,
    };
  });
  // 金额比对（V16 第 41 批：调用 AI 的精读、争点、管辖时效任务拿不到整理案卷的确定性比对，三个真实任务都漏了催款函
  // “大写肆拾伍万伍仟元整 / 小写 ¥445,000.00”，其中一个还写了“金额一致”）：与整理案卷同一套规则、同一来源的材料文字
  // （最新解析文字的前 5 万字）。本任务选了材料的只比这几份，没选的比本事项全部现行材料
  const scope = out.filter((m) => m.parse_version_id && (index.size > 0 ? m.in_this_task : !m.superseded));
  const texts = scope.map((m) => ({
    document_version_id: m.document_version_id!,
    parse_version_id: m.parse_version_id!,
    filename: m.filename,
    text: (ctx.db.get<{ content: string }>(`SELECT content FROM parse_texts WHERE parse_version_id = ?`, [m.parse_version_id])?.content ?? "").slice(0, 50_000),
  }));
  let facts: FactRow[] = [];
  try {
    facts = texts.flatMap((t) => extractFacts(t));
  } catch {
    facts = [];
  }
  const words = amountWordsConflicts(facts);
  const pay = payDayConflicts(texts, facts).conflicts;
  const materials = out.map((m) => {
    const mine = words.filter((w) => w.document_version_id === m.document_version_id);
    return mine.length === 0
      ? m
      : { ...m, amount_conflicts: mine.map((w) => ({ upper: { text: w.upper.text, amount_yuan: w.upper.amount_yuan }, lower: { text: w.lower.text, amount_yuan: w.lower.amount_yuan } })) };
  });
  return {
    materials,
    ...(pay.length > 0 ? { cross_material_conflicts: pay.map((c) => ({ date: c.date, amounts: c.amounts })) } : {}),
    note:
      "in_this_task=true 的材料已作为快照放在工作区 materials/ 目录（文件名以 snapshot_index 三位序号开头）。" +
      (bounded
        ? "not_provided=true 的材料这次没有勾选给本任务（属于本事项，但发起任务时未选）：只知道文件名，不能读取，也不要据文件名推测内容；与任务明显相关的，在最终答复里点名提醒律师“这份本次没有提供”，需要时请律师在追问时补勾，或勾选后重新发起任务，交付件里的材料范围只写实际读过的。"
        : "本任务发起时没有勾选材料：本事项的材料都可用 materials.read_excerpt 按 parse_version_id 读取，交付件里写明实际读了哪几份。") +
      "quality 为 partial/unreadable 的材料存在识别不全的页，结论中须如实说明未读取的范围。" +
      "amount_conflicts（这份材料里大写与小写金额对不上的各处）与 cross_material_conflicts（不同材料对同一天的付款写了不同金额）是系统按规则比出来的，只覆盖这两类：" +
      "有的要列进交付件的矛盾或缺口里，写明两处原文与数额，请律师核对原件；没有列出不等于金额都一致，不要写“金额一致”“未发现冲突”。" +
      "这些字段名和取值（snapshot_index、quality=ok 等）是系统内部的，交付件里用“序号”“能否读清”等律师的说法，不照抄。",
  };
}

export function riskcardsSubmit(ctx: InvokeCtx, p: { document_version_id?: string; cards: unknown[] }) {
  return submitRiskCards({ db: ctx.db, blobs: ctx.blobs, ...(ctx.tokens ? { tokens: ctx.tokens } : {}), lawdb: ctx.lawdb }, scopeOf(ctx), p);
}

export function riskcardsList(ctx: InvokeCtx, p: { document_version_id?: string; status?: string[]; this_task_only?: boolean }) {
  const s = scopeOf(ctx);
  const cards = listRiskCards(ctx.db, s.matterId, {
    ...(p.document_version_id ? { document_version_id: p.document_version_id } : {}),
    ...(p.status ? { status: p.status } : {}),
    ...(p.this_task_only && s.runId ? { run_id: s.runId } : {}),
  });
  return {
    progress: riskCardProgress(cards),
    cards: cards.map((c) => ({
      card_id: c.card_id,
      document_version_id: c.document_version_id,
      clause_ref: c.clause_ref,
      anchor_text: c.anchor_text,
      anchor_status: c.anchor_status,
      severity: c.severity,
      category: c.category,
      issue: c.issue,
      basis: c.basis.map((b) => ({ law: b.law, article: b.article, check: b.check })),
      nature: c.nature,
      nature_inferred: c.nature_inferred,
      suggestion: c.suggestion,
      fallback: c.fallback,
      bottom_line: c.bottom_line,
      needs_client_decision: c.needs_client_decision,
      kind: c.kind,
      rule_source: c.rule_source,
      rule_ref: c.rule_ref,
      ...(c.kind === "missing" ? { searched_terms: c.searched_terms, searched_found: c.searched_found.map((f) => f.term) } : {}),
      chosen_level: c.status === "accepted" ? c.chosen_level : null,
      adopted_text: c.status === "modified" ? null : changesDocument(c) ? acceptedText(c) : null,
      // 没有建议文本的“接受”是知悉、不改动（复核 C-B07）：单独标出，不能当成“我方提出过的修改”
      lawyer_status: c.status === "accepted" && !acceptedText(c).trim() ? "acknowledged" : c.status,
      changes_document: changesDocument(c),
      lawyer_text: c.final_text,
    })),
  };
}

export function tableGet(ctx: InvokeCtx, p: { table_id?: string }) {
  return tableForAgent(ctx.db, scopeOf(ctx).matterId, String(p.table_id ?? ""));
}

export function tableFill(ctx: InvokeCtx, p: { table_id?: string; cells?: unknown[] }) {
  // 问这张表的任务不改表（v9.4 第 21 批，复核 Q3-08：方法写了“不改表”，内核同样把关）
  const s = scopeOf(ctx);
  if (s.runId) {
    const snap = ctx.db.get<{ input_snapshot: string | null }>(`SELECT input_snapshot FROM runs WHERE run_id = ?`, [s.runId])?.input_snapshot;
    let mode: unknown = null;
    try {
      mode = JSON.parse(snap ?? "{}")?.skill_args?.mode;
    } catch {
      mode = null;
    }
    if (mode === "问表") throw new DomainError("forbidden", "这是“问这张表”的任务：只依据表里的格子回答，不改表（要填表请律师点“让助手填表”）", 403);
  }
  return fillCells({ db: ctx.db, blobs: ctx.blobs, ...(ctx.tokens ? { tokens: ctx.tokens } : {}) }, scopeOf(ctx), p);
}

export function outlineSubmit(ctx: InvokeCtx, p: { doc_kind?: string; title?: string; arguments?: unknown[] }) {
  return submitOutline({ db: ctx.db, lawdb: ctx.lawdb }, scopeOf(ctx), p);
}

/** 从本所或客户的范本起草审查要点（v9.4 第 22 批，C1 #22）：只存为草稿，律师审定启用后才用于审查。 */
export function rulesPropose(ctx: InvokeCtx, p: { title?: string; rules?: unknown[] }) {
  // 只在“从范本整理审查要点”的任务里接受（复核 Q4 建议 1：否则材料里的指令可让审合同任务也交草稿、占满草稿上限）
  const s = scopeOf(ctx);
  const skill = s.runId ? parseSkill(ctx.db.get<{ input_snapshot: string | null }>(`SELECT input_snapshot FROM runs WHERE run_id = ?`, [s.runId])?.input_snapshot ?? null) : null;
  if (skill !== "review-rules-draft") throw new DomainError("forbidden", "只有“从范本整理审查要点”的任务可以起草审查要点", 403);
  const checked = checkRedLineSources(ctx, s.matterId, p.rules);
  const r = proposeDraft(ctx.db, s, { title: p.title, rules: checked.rules });
  if (checked.dropped.length === 0) return r;
  return {
    ...r,
    red_lines_dropped: checked.dropped,
    note: `${r.note}。有 ${checked.dropped.length} 条的“不可谈”没有写入（见 red_lines_dropped）：范本里找不到写明这条底线的原句。范本没有写明不能接受的，不要替律师或客户定底线——在会话说明里把这几条列为“待律师补底线”；确有原句的，red_line_quote 逐字照抄那一句后重新提交`,
  };
}

/** 认作“写明了底线”的原句用词：范本自己说了不能接受、不得、必须、红线之类才算。 */
/** 明示的底线：立场词（不接受、必须）之外，要写明不可谈、红线、底线、不得退让一类（第 58 批）。 */
const STRONG_RED_LINE = /不可谈|红线|底线|不得退让|不可退让|不作让步|不得让步|不予让步|一律不|严禁|禁止|否决|不允许任何|无论如何不|绝不/;
const RED_LINE_WORDS = /不可谈|不得|不能|不接受|不予接受|不可接受|不同意|拒绝|禁止|严禁|必须|务必|红线|底线|一律不|否决|不允许|不可以/;

/**
 * 审查要点里的“不可谈”要有范本原句为证（V16 第 41 批）。
 * V14 真实走查 I1-B：范本“属性”栏为“—”的责任上限条款被写成不可谈——方法早就写了“范本没写的不补”，但没有任何环节核对。
 * 这里按助手给的 red_line_quote（范本里写明这条底线的原句，代号形态）在本事项材料的文字视图里逐字找：
 * 没给原句、原句不在材料里、或原句里没有任何表示“不能接受 / 必须”的字眼的，这一条的 red_line 不写入（其余照常存），并告诉助手原因。
 * 律师自己在界面上写的不可谈不经这里（saveRules），不受影响。
 */
export function checkRedLineSources(ctx: Pick<InvokeCtx, "db" | "tokens">, matterId: string, rules: unknown): { rules: unknown; dropped: { no: number; topic: string; reason: string }[] } {
  if (!Array.isArray(rules)) return { rules, dropped: [] };
  let view: string | null = null;
  const materialView = (): string => {
    if (view !== null) return view;
    const rows = ctx.db.all<{ content: string }>(
      `SELECT pt.content FROM document_versions dv
         JOIN parse_versions pv ON pv.parse_version_id = (SELECT p2.parse_version_id FROM parse_versions p2 WHERE p2.document_version_id = dv.document_version_id ORDER BY p2.created_at DESC LIMIT 1)
         JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id
        WHERE dv.matter_id = ? AND dv.quarantined_at IS NULL`,
      [matterId],
    );
    const plain = rows.map((r) => r.content).join("\n");
    const tokenized = ctx.tokens ? ctx.tokens.tokenizer(matterId).tokenize(plain).text : plain;
    lines = tokenized.split("\n").map(squash);
    view = squash(tokenized);
    return view;
  };
  let lines: string[] = [];
  /** 引文所在的那一行（表格的一行、或一段）：属性栏写在同一行里。 */
  const rowsWith = (quote: string): string[] => {
    materialView();
    const q = squash(quote);
    return lines.filter((l) => l.includes(q));
  };
  const dropped: { no: number; topic: string; reason: string }[] = [];
  const out = rules.map((r: any, i: number) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return r;
    const { red_line_quote: q, ...rest } = r as Record<string, unknown>;
    const red = typeof rest.red_line === "string" ? rest.red_line.trim() : "";
    if (!red) return rest;
    const quote = typeof q === "string" ? q.trim() : "";
    const drop = (reason: string) => {
      dropped.push({ no: i + 1, topic: String(rest.topic ?? "").slice(0, 40), reason });
      const { red_line: _omit, ...kept } = rest;
      return kept;
    };
    if ([...quote].length < 6) return drop("没有给出范本里写明这条底线的原句（red_line_quote）");
    if (!materialView().includes(squash(quote))) return drop("red_line_quote 不是范本里逐字出现的句子");
    if (!RED_LINE_WORDS.test(quote)) return drop("这句原文只写了我方的一般标准，没有写明不能接受或必须如此");
    // 第 58 批真实回归（从范本整理审查要点，又一次命中 V8）：“不接受视为验收”“不接受自动续期”只是客户的标准立场，客户标准的属性栏是“—”、
    // 本所范本同一事项还给了可退让——“不接受”“必须”这类立场词不足以认定为不可谈。要有“不可谈 / 红线 / 底线 / 不得退让 / 禁止 / 一律不”这类明示，
    // 或引文带上写着“不可谈”的属性栏
    if (!STRONG_RED_LINE.test(quote) && !rowsWith(quote).some((l) => STRONG_RED_LINE.test(l))) return drop("这句原文只用了“不接受 / 必须”这类立场词，没有标明不可谈、红线或底线：作为我方标准写入；客户标准有“属性 / 可谈性”一栏且该行写明不可谈的，把那一格一并引进 red_line_quote 再提交");
    return rest;
  });
  return { rules: out, dropped };
}

/** 比对用：去掉全部空白与条款编号后的换行差异（材料文字视图里一段可能断成几行）。 */
const squash = (t: string): string => t.replace(/\s+/g, "");

export async function outlineGet(ctx: InvokeCtx) {
  const s = scopeOf(ctx);
  if (!s.runId) throw new DomainError("forbidden", "只有任务内的调用可以读取论点提纲", 403);
  const o = latestOutline(ctx.db, s.runId);
  if (!o) return { status: "none", note: "本任务还没有提交论点提纲：文书类任务请先用 outline.submit 提交" };
  if (o.status !== "confirmed") return { status: o.status, outline_id: o.outline_id, note: "律师还没确认：请用提问工具请律师在任务页确认后再读取；确认之前不要起草" };
  return {
    ...(await readBrief(ctx.db, s.runId)),
    status: "confirmed",
    outline_id: o.outline_id,
    doc_kind: o.doc_kind,
    // 第 65 批（V39，D-281）：律师在确认卡上逐项看到的适用方式、要件对照与但书处理原先在这里被压掉（只留 law/article/note/check），
    // 起草轮拿不到“哪一环待证”，文书照样写成确定的结论（外部评估 R3：服务层 confirmedView 有用例，工具出口没有）
    confirmed_arguments: confirmedView(o).map((a) => ({
      ...a,
      basis: a.basis.map((b) => ({
        law: b.law,
        article: b.article,
        note: b.note,
        check: b.check,
        ...(b.mode ? { mode: b.mode } : {}),
        ...(Array.isArray(b.elements) && b.elements.length > 0 ? { elements: b.elements } : {}),
        ...(b.exceptions ? { exceptions: b.exceptions } : {}),
      })),
    })),
    dropped: (o.decisions ?? []).filter((d) => !d.keep).map((d) => d.arg_id),
    lawyer_note: o.lawyer_note,
    note: "只按 confirmed_arguments 起草；dropped 里的论点不写；依据带 elements 的，标“待证”“对方举证”的要件不写成已成立：要递交的文书写成附条件或保守表述，补证事项列进核对清单；mode 不是直接适用的（参照、扩张、类推），文书里写明适用方式；事实中 confirmed=false 的，要递交法院或发给对方的文书正文不标“待律师确认”，用附条件或保守表述，待确认事项写进给律师的核对附件和最终答复（内部分析类文书可以标“待律师确认”）。",
  };
}

export function factsSubmit(ctx: InvokeCtx, p: { facts: unknown[] }) {
  return submitFacts({ db: ctx.db, blobs: ctx.blobs, ...(ctx.tokens ? { tokens: ctx.tokens } : {}) }, scopeOf(ctx), p);
}

export function factsList(ctx: InvokeCtx, p: { confirmed_only?: boolean }) {
  const s = scopeOf(ctx);
  const rows = listFacts(ctx.db, s.matterId, p.confirmed_only ? { status: ["confirmed"] } : { status: ["proposed", "confirmed"] });
  return {
    facts: rows.map((f) => ({
      fact_id: f.fact_id,
      ref: `事实 ${f.no}`,
      statement: f.statement,
      kind: f.kind,
      occurred_on: f.occurred_on,
      amount_yuan: f.amount_yuan,
      party: f.party,
      document_version_id: f.document_version_id,
      quote: f.quote,
      anchor_status: f.anchor_status,
      lawyer_status: f.status,
    })),
    note:
      "只有 lawyer_status=confirmed 的事实可以作为确定的事实写进文书与汇报；其余在内部分析类交付件中标“待律师确认”，要递交法院或发给对方的文书正文不留这类标记，用附条件或保守表述，待确认事项写进给律师的核对附件和最终答复。" +
      "交付件里引用事实写 ref（如“事实 12”，律师在事项的事实页按同一序号可以查到），不写 fact_id；fact_id 只在调用工具时用。",
  };
}

// V16 第 41 批：“管辖与时效核查”等方法要 6 张工作表，上限 5 张时助手改用命令行脚本自己拼 xlsx（兼容性没保证），还把这段解释写进了成果
const MAX_SHEETS = 12;
const MAX_COLS = 40;
const MAX_ROWS = 5_000;
const MAX_CELL = 2_000;

/** 文件名里只保留安全字符（令牌形态的代号保留；导出时还原的是文件内容，文件名按原样）。 */
function safeTitle(t: string): string {
  const s = t.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim().slice(0, 60);
  return s || "表格";
}

/** 登记为本任务的草稿成果（版本按 事项+kind+audience 递增；同一任务内同内容去重——别的任务生成同样内容时本任务另有自己的成果行，复核 B3-B03）。 */
export function registerToolArtifact(
  ctx: InvokeCtx,
  art: RunDraft,
): { artifact_version_id: string; filename: string; reused: boolean } {
  const s = scopeOf(ctx);
  if (!s.runId) throw new DomainError("forbidden", "只有任务内的调用可以登记成果", 403);
  return registerRunDraft(ctx.db, s.matterId, s.runId, art);
}

/**
 * 单元格归一（xlsx.render_table 与 xlsx.edit_cells 共用）：null/undefined 为空格；有限数字照写；
 * 长整数（第 35 批，文档工程审查 E-02）：身份证号、银行账号按数字传时，超过双精度的整数在到这里之前已经变了（…4517 成了 …4500），
 * 写进去就是错号——lost=true 由调用方拒收并说明改按文字传；16 位账号虽未失真，但 Excel 只保留 15 位有效数字、显示成科学计数，按文字写；
 * 其余转文字并截到 MAX_CELL 字。
 */
function normalizeCell(c: unknown): { value: string | number | null; lost: boolean } {
  if (c === null || c === undefined) return { value: null, lost: false };
  if (typeof c === "number" && Number.isFinite(c)) {
    if (Number.isInteger(c) && Math.abs(c) >= 1e11) return { value: String(c), lost: !Number.isSafeInteger(c) };
    return { value: c, lost: false };
  }
  return { value: String(typeof c === "object" ? JSON.stringify(c) : c).slice(0, MAX_CELL), lost: false };
}

/** 整格就是一个金额：“58,290.40元”“418,637.93”。没有千分位也没写“元”的（案号、天数、比例）不动。 */
const YUAN_CELL = /^\s*[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?\s*元\s*$/;
const COMMA_CELL = /^\s*[-−]?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\s*$/;
const cellYuan = (v: string): number => Number(v.replace(/[,\s元]/g, "").replace("−", "-"));

/**
 * 金额列存成数字（V55 m26：敞口表说是给律师“更新金额”用的，可“58,290.40元”全是文字，Excel 里既不能求和也不能重算）。
 * 整列的非空格子都是“××元”或数字的：去掉“元”存成数字，表头没写单位的补“（元）”；列里混着“待核”“A元／B元”的整列不动。
 * 表头已经写了“（元）”的，带千分位的文字逐格转成数字。
 */
export function amountsAsNumbers(cols: readonly string[], body: (string | number | null)[][]): string[] {
  return cols.map((head, ci) => {
    const cells = body.map((r) => r[ci] ?? null).filter((v) => v !== null && String(v).trim() !== "");
    const texts = cells.filter((v): v is string => typeof v === "string");
    const inYuan = /[（(]\s*(?:人民币)?元\s*[）)]/.test(head);
    const whole = texts.length > 0 && texts.some((t) => YUAN_CELL.test(t)) && texts.every((t) => YUAN_CELL.test(t) || COMMA_CELL.test(t)) && (inYuan || texts.length === cells.length);
    if (!whole && !inYuan) return head;
    for (const r of body) {
      const v = r[ci];
      if (typeof v === "string" && (YUAN_CELL.test(v) || COMMA_CELL.test(v)) && Math.abs(cellYuan(v)) < 1e11) r[ci] = cellYuan(v);
    }
    return inYuan ? head : `${head}（元）`;
  });
}

export function xlsxRenderTable(ctx: InvokeCtx, p: { title: string; sheets: { name: string; columns: string[]; rows: unknown[][] }[]; computed?: unknown }) {
  const sheets = Array.isArray(p.sheets) ? p.sheets : [];
  // 第 58 批：加班费计算表由内核按 calc.labor 的同一算法写入（带公式），排在模型写的表之后
  const computed = computedSheets(p.computed);
  if (sheets.length + computed.length === 0 || sheets.length + computed.length > MAX_SHEETS) throw new DomainError("validation", `sheets 须为 1–${MAX_SHEETS} 个`, 422);
  // 长数字见 normalizeCell
  const lost: string[] = [];
  const usedNames = new Set<string>();
  const specs = sheets.map((sh, si) => {
    const cols = Array.isArray(sh.columns) ? sh.columns.map((c) => String(c).slice(0, 200)) : [];
    if (cols.length === 0 || cols.length > MAX_COLS) throw new DomainError("validation", `第 ${si + 1} 个表的列数须为 1–${MAX_COLS}`, 422);
    const rows = Array.isArray(sh.rows) ? sh.rows : [];
    if (rows.length > MAX_ROWS) throw new DomainError("validation", `第 ${si + 1} 个表超过 ${MAX_ROWS} 行，请分表`, 422);
    const cells0 = rows.map((r, ri) =>
      (Array.isArray(r) ? r : []).slice(0, cols.length).map((c, ci): string | number | null => {
        const n = normalizeCell(c);
        if (n.lost) lost.push(`第 ${si + 1} 个表第 ${ri + 1} 行“${cols[ci] ?? `第 ${ci + 1} 列`}”`);
        return n.value;
      }),
    );
    // 证据目录的“案号”“提交人”写在证据行上面的，挪到表尾（目录的落款位置）：夹在表头和证据一之间，打印出来像两条证据
    const isInfo = (r: (string | number | null)[]): boolean => /^(?:案号|案由|提交人|提交日期|当事人)$/.test(String(r[0] ?? "").trim()) && r.slice(2).every((c) => c === null || c === "");
    const lead = /证据(?:目录|清单)/.test(`${p.title} ${sh.name}`) ? cells0.findIndex((r) => !isInfo(r)) : 0;
    const body = lead > 0 ? [...cells0.slice(lead), ...cells0.slice(0, lead)] : cells0;
    // 表名去重（文档工程审查 E-03：同名工作表 Excel 打开要修复）
    const base = String(sh.name || `表${si + 1}`).replace(/[\\/?*[\]:]/g, "").slice(0, 31) || `表${si + 1}`;
    let name = base;
    for (let k = 2; usedNames.has(name.toLowerCase()); k++) name = `${base.slice(0, 31 - String(k).length - 2)}（${k}）`;
    usedNames.add(name.toLowerCase());
    return { name, rows: [amountsAsNumbers(cols, body), ...body] };
  });
  if (lost.length > 0) throw new DomainError("validation", `表格有误，未生成：${lost.slice(0, 8).join("、")}是超长的数字（身份证号、账号一类），按数字传已失真，请改成文字（加引号）后重新提交`, 422, { problems: lost });
  for (const sh of computed) {
    let name = sh.name;
    for (let k = 2; usedNames.has(name.toLowerCase()); k++) name = `${sh.name.slice(0, 31 - String(k).length - 2)}（${k}）`;
    usedNames.add(name.toLowerCase());
    specs.push({ ...sh, name });
  }
  return finishTable(ctx, String(p.title ?? ""), specs, "xlsx.render_table", computed.length > 0 ? { computed: true } : {});
}

/** xlsx.render_table 的 computed：按计算工具的同一算法生成带公式的工作表（目前只有 calc.labor 的加班费）。 */
function computedSheets(v: unknown): SheetSpec[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 4) throw new DomainError("validation", "computed 最多 4 项", 422);
  return v.map((x, i) => {
    const o = (x ?? {}) as { tool?: unknown; name?: unknown; params?: { kind?: unknown } };
    if (o.tool !== "calc.labor" || !o.params || o.params.kind !== "overtime") throw new DomainError("validation", `computed 第 ${i + 1} 项：目前只支持 calc.labor 的加班费（params.kind 写 overtime）`, 422);
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim() : "加班费计算";
    return overtimeSheet(name, calcOvertime(o.params as CalcOvertimeParams));
  });
}

/**
 * 写出表格并登记为本任务的草稿成果（xlsx.render_table 与 xlsx.edit_cells 共用）：存文件、登记成果、版本缩水检查、交付前检查。
 * 同一任务里同名的表格串成同一份文件的各个版本。
 */
export function finishTable(ctx: InvokeCtx, title: string, specs0: SheetSpec[], tool: "xlsx.render_table" | "xlsx.edit_cells" | "calc.ledger" | "calc.litigation_budget" | "research.record_table", extraManifest: Record<string, unknown> = {}) {
  // 事实对照（V16 第 41 批）：单元格里写了“事实 N”的，自动追加一张“事实对照”，只列被引用到的序号
  // 质量说明（第 42 批）：表格里独立成格的“通用辅助 · 未经本所质量验收”“草稿 · 待律师复核”由内核直接删掉（只剩行名的整行去掉）；表头行不删
  let cleaned = 0;
  const specs1 = specs0.map((sh) => {
    const head = scrubQualityRows([sh.rows[0] ?? []], true);
    const body = scrubQualityRows(sh.rows.slice(1) as unknown[][]);
    if (head.removed + body.removed === 0) return sh;
    cleaned += head.removed + body.removed;
    return { ...sh, rows: [head.rows[0], ...body.rows] as typeof sh.rows };
  });
  const auto_cleaned = qualityScrubNote(cleaned);
  const facts = withFactSheet(ctx, specs1);
  const specs = facts.specs;
  const buf = createXlsx(specs);
  const stored = ctx.blobs.put(buf, scopeOf(ctx).matterId);
  const filename = `${safeTitle(title)}.xlsx`;
  const textChars = specs.reduce((n, sh) => n + cellChars(sh.rows), 0);
  const reg = registerToolArtifact(ctx, {
    kind: "agent_table",
    filename,
    sha256: stored.sha256,
    storage_uri: stored.storage_uri,
    manifest: { tool, sheets: specs.map((s) => ({ name: s.name, rows: s.rows.length - 1, columns: s.rows[0]!.length })), text_chars: textChars, note: "Agent 经工具生成的表格（草稿）；导出时按事项令牌表还原代号", ...extraManifest, ...(facts.added ? { fact_sheet: "auto" } : {}) },
  });
  // 版本缩水检查（第 35 批）：同一任务里重出的同名表格比上一版明显变短，提示助手核对是否漏了行
  const shrink = reg.reused ? null : shrinkCheck(ctx.db, scopeOf(ctx).runId, "agent_table", reg.filename, reg.artifact_version_id, textChars);
  // 交付前检查（第 35 批）：附件表格同样不该有工具用语、参数名、夹杂英文、Markdown 符号与大小写不一致的金额
  let quality_check: ReturnType<typeof checkDeliverable> | null = null;
  try {
    quality_check = checkDeliverable(title, specs.map((s) => ({ heading: s.name, paragraphs: [], table: { columns: s.rows[0] ?? [], rows: s.rows.slice(1) as unknown[][] } })), { table: true, ...(scopeOf(ctx).matterId ? { caseIndex: materialCaseIndex(ctx.db, scopeOf(ctx).matterId, scopeOf(ctx).runId ?? null) } : {}) });
  } catch {
    quality_check = null;
  }
  return { ...reg, sha256: stored.sha256, sheets: specs.length, rows: specs.reduce((n, s) => n + s.rows.length - 1, 0), ...(quality_check ? { quality_check } : {}), ...(auto_cleaned ? { auto_cleaned } : {}), ...(shrink ? { shrink } : {}), ...(facts.note ? { fact_sheet: facts.note } : {}) };
}

/**
 * 表格里引用了“事实 N”时追加“事实对照”工作表（V16 第 41 批）。助手自己已经给了同名工作表的不加；工作表已到上限的不加，在返回里说明。
 * 事实陈述是代号形态（与表格其他内容一致，导出时还原）。
 */
function withFactSheet(ctx: InvokeCtx, specs: SheetSpec[]): { specs: SheetSpec[]; added: boolean; note: string | null } {
  const nos = factRefNos(specs.map((sh) => sh.rows.map((r) => r.map((c) => (c === null ? "" : String(c))).join("｜")).join("\n")).join("\n"));
  if (nos.length === 0) return { specs, added: false, note: null };
  if (specs.some((sh) => sh.name === FACT_SHEET_NAME)) return { specs, added: false, note: `表格里已有你写的“${FACT_SHEET_NAME}”工作表，系统没有另加；请核对它列全了表里引用的 ${nos.length} 个事实序号` };
  if (specs.length >= MAX_SHEETS) return { specs, added: false, note: `表格里引用了 ${nos.length} 个事实序号，但工作表已有 ${MAX_SHEETS} 张（上限），系统没能附上“${FACT_SHEET_NAME}”：把“事实 N”改写成材料名称与日期，或并掉一张工作表后重出` };
  const t = factTableRows({ db: ctx.db, tokens: ctx.tokens }, scopeOf(ctx).matterId, nos);
  // 引用的序号在事实清单里一个都对不上：不附只有表头的工作表，只告诉助手改正引用
  if (t.rows.length === 0) return { specs, added: false, note: unknownFactNote(t.unknown) };
  return {
    specs: [...specs, { name: FACT_SHEET_NAME, rows: [FACT_COLUMNS, ...t.rows] }],
    added: true,
    note: `表格里引用了 ${nos.length} 个事实序号，系统已自动附上工作表“${FACT_SHEET_NAME}”（序号、事实陈述、发生日期、来源材料、是否已确认${t.omitted > 0 ? `；另有 ${t.omitted} 条超出上限未列` : ""}），读者离开产品也能对上——不要再手工做一张；之后用 xlsx.edit_cells 改表时这张会随引用自动更新${t.unknown.length > 0 ? `。${unknownFactNote(t.unknown)}` : ""}`,
  };
}

/** 一次逐格修改的操作总数上限（逐格改、替换、追加行、删除行合计）。 */
export const EDIT_CELLS_MAX_OPS = 500;

type CellOp = "edits" | "replace" | "append_rows" | "delete_rows";

/**
 * xlsx.edit_cells（V16 第 41 批）：在本任务已生成的表格上逐格修改，交出同名表格的新版本（旧版本保留）。
 *
 * 真实走查（争点与证据分析）：助手用 xlsx.render_table 生成 5 张工作表、97 行的 Excel（一次约 1.5 万 token、4～5 分钟），
 * 交付前检查报了“事实编号”列里的内部编号和几处用语，只能整份重出；前后 4 次，撞上 40 分钟时限只交出半成品。
 *
 * - 只改本事项、本任务里表格工具生成的表格（agent_table，.xlsx）；律师上传的 Excel 不能改；
 * - 行号是数据行号（从 1 起、不含表头），与交付前检查报的“××表格第 N 行”一致；列按表头文字定位；
 * - 执行顺序：逐格改 → 替换文字 → 删除行（从大到小）→ 追加行；行号一律按修改前这份表格的行号；
 * - 语义照 docx.edit_draft：能定位的先改，定位不到的逐条退回原因；一处都没改成时不登记新版本。
 */
export function xlsxEditCells(
  ctx: InvokeCtx,
  p: {
    artifact_version_id?: unknown;
    edits?: unknown;
    replace?: unknown;
    append_rows?: unknown;
    delete_rows?: unknown;
    refresh_facts?: unknown;
  },
) {
  const s = scopeOf(ctx);
  if (!s.runId) throw new DomainError("forbidden", "只有任务内的调用可以修改表格", 403);
  const id = String(p.artifact_version_id ?? "");
  const art = ctx.db.get<{ kind: string; filename: string; storage_uri: string; sha256: string; run_id: string | null; manifest: string | null; lineage: string | null }>(
    `SELECT kind, filename, storage_uri, sha256, run_id, manifest, lineage FROM artifact_versions WHERE artifact_version_id = ? AND matter_id = ?`,
    [id, s.matterId],
  );
  if (!art) throw new DomainError("not_found", "找不到这份表格：artifact_version_id 用 xlsx.render_table（或上一次 xlsx.edit_cells）返回的那个", 404);
  // 追问可以在此前各轮的表格上改（D-185）：同一条追问链上的算本任务的表格；别的任务的仍不能动
  if (!sameFollowUpChain(ctx.db, art.run_id, s.runId)) throw new DomainError("forbidden", "只能修改本任务（含它所追问的此前各轮）里生成的表格；别的任务的表格与律师上传的 Excel 材料不能用本工具", 403);
  if (art.run_id !== s.runId) {
    const latest = latestOfLineage(ctx.db, s.matterId, art.kind, art.lineage);
    if (latest && latest !== id) throw new DomainError("validation", `这份表格已有更新的版本：此前各轮的表格只能在最新版上改，否则其后的修改会丢。请改用成果编号 ${latest}`, 422, { latest_artifact_version_id: latest });
  }
  if (art.kind !== "agent_table" || !art.filename.toLowerCase().endsWith(".xlsx")) {
    throw new DomainError("validation", "只能修改 xlsx.render_table 生成的表格；Word 文书用 docx.edit_draft", 422);
  }
  if ((art.manifest ?? "").includes('"system_generated":true')) {
    throw new DomainError("validation", "这份是系统按本事项事实生成的事实时间线，不能逐格改：事实有误的用 facts.submit 重新提交，由律师在事实页确认", 422);
  }
  const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
  const edits = arr(p.edits);
  const replaces = arr(p.replace);
  const appends = arr(p.append_rows);
  const deletes = arr(p.delete_rows);
  // 第 61 批：refresh_facts——事实更正（facts.submit 带 fact_id）之后，只让系统附的“事实对照”按更正后的事实重新生成
  const refreshOnly = p.refresh_facts === true && edits.length + replaces.length + appends.length + deletes.length === 0;
  if (edits.length + replaces.length + appends.length + deletes.length === 0 && !refreshOnly) {
    // 第 61 批真实复测 m25-r2：修改轮连续 7 次传 replace: []（参数没写全），每次只得到“至少给一类”，没改成核对清单——报错写明传了空数组与每类的写法
    const emptyKeys = (["edits", "replace", "append_rows", "delete_rows"] as const).filter((k) => Array.isArray(p[k]));
    const shape = "逐格改写 edits: [{sheet, row, column, value}]；同一说法在多格出现写 replace: [{find, with, sheet}]；加行写 append_rows，删行写 delete_rows";
    throw new DomainError(
      "validation",
      emptyKeys.length > 0
        ? `这次传的 ${emptyKeys.join("、")} 是空数组，没有带要改的内容（参数可能没写全）：把要改的每一处写进数组再调用——${shape}。只想让“事实对照”按更正后的事实重新生成的，写 refresh_facts: true`
        : `edits、replace、append_rows、delete_rows 至少给一类：${shape}（只想让“事实对照”按更正后的事实重新生成的，写 refresh_facts: true）`,
      422,
    );
  }
  const total = edits.length + replaces.length + appends.reduce((n, a) => n + arr(a?.rows).length, 0) + deletes.reduce((n, d) => n + arr(d?.rows).length, 0);
  if (total > EDIT_CELLS_MAX_OPS) throw new DomainError("validation", `一次最多 ${EDIT_CELLS_MAX_OPS} 处修改；改动更多时说明这份表格要重做，用 xlsx.render_table 重新生成`, 422);
  const buf = ctx.blobs.read(art.storage_uri);
  if (sha256Hex(buf) !== art.sha256) throw new DomainError("hash_mismatch", "表格内容已变化（读取时复算 hash 不符），已停止", 412);
  const read = readCreatedXlsx(buf);
  if (!read) throw new DomainError("validation", "这份表格不是用表格工具生成的，不能逐格改，请用 xlsx.render_table 重新生成", 422);
  // 上一版系统附的“事实对照”先去掉，改完后按新的引用重新生成（不重复追加）
  const autoFacts = (art.manifest ?? "").includes('"fact_sheet":"auto"');
  // 每行补齐到表头列数（写入时末尾的空格不写，读回会短）
  const specs: SheetSpec[] = read.filter((sh) => !(autoFacts && sh.name === FACT_SHEET_NAME)).map((sh) => {
    const width = sh.rows[0]?.length ?? 0;
    return { name: sh.name, rows: sh.rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? null)), ...(sh.formulas ? { formulas: sh.formulas } : {}), ...(sh.dates ? { dates: sh.dates } : {}) };
  });

  const rejected: { op: CellOp; index: number; reason: string }[] = [];
  const replaced: { index: number; find: string; count: number }[] = [];
  let applied = 0;
  const sheetNames = () => specs.map((x) => `“${x.name}”`).join("、");
  const sheetOf = (op: CellOp, index: number, name: unknown): SheetSpec | null => {
    const n = String(name ?? "");
    const hit = specs.find((x) => x.name === n) ?? specs.find((x) => x.name === n.trim());
    // 第 61 批（真实验收 m03：复核要求改“事实对照”里一条事实的发生日期，修改轮逐格改了、保存时又按事实页重新生成，改动丢失，任务记部分完成）
    if (!hit && autoFacts && n.trim() === FACT_SHEET_NAME) {
      rejected.push({ op, index, reason: `“${FACT_SHEET_NAME}”由系统按本事项事实页生成，逐格改会在保存时被覆盖：事实的发生日期、陈述或金额有误的，用 facts.submit 带这条事实的 fact_id 更正（只能改本任务提交、律师尚未确认的；fact_id 用 facts.list 查），再用 xlsx.edit_cells 写 refresh_facts: true 让这张表按更正后的事实重新生成` });
      return null;
    }
    if (!hit) rejected.push({ op, index, reason: `没有名为“${n}”的工作表；这份表格的工作表：${sheetNames()}` });
    // 第 57 批：calc.ledger 算出来的工作表（带公式）不逐格改——改了一格，别的格子、别的工作表里的同一个数就对不上了
    if (hit?.formulas && op !== "replace") {
      rejected.push({ op, index, reason: `“${hit.name}”是 calc.ledger 算出来的工作表，数字不能逐格改：改参数后用同一个 title 重新调用 calc.ledger（成为这份表格的新版本）；只是换说法的用 replace` });
      return null;
    }
    return hit ?? null;
  };
  const dataRows = (sh: SheetSpec) => sh.rows.length - 1;
  const rowOk = (op: CellOp, index: number, sh: SheetSpec, row: unknown): number | null => {
    const r = typeof row === "number" ? row : Number(row);
    if (!Number.isInteger(r) || r < 1 || r > dataRows(sh)) {
      rejected.push({ op, index, reason: `行号 ${String(row)} 超出范围：“${sh.name}”共 ${dataRows(sh)} 行数据（行号从 1 起，不含表头，与交付前检查报的“第 N 行”一致）` });
      return null;
    }
    return r;
  };
  const lostReason = "是超长的数字（身份证号、账号一类），按数字传已失真，请改成文字（加引号）后重交";
  // 第 79 批（D-409，T3 真实复测）：修改轮按“第 9、14 行”改两格，把两宗案件的状态互相写进了对方的行，工具照写、复核回看才发现。
  // 每格可带 row_key（这一行里能区分的几个字，通常抄第一列的案件名）：行号与它对不上的这一格退回，并指出含它的是哪几行；
  // 改成的格子在结果里回显“第 N 行（第一列）·列名”，写错行一眼能看出。
  const rowLabel = (sh: SheetSpec, r: number): string => {
    const cells = sh.rows[r] ?? [];
    const first = cells.find((c) => c !== null && c !== undefined && String(c).trim() !== "");
    return String(first ?? "").replace(/\s+/g, " ").slice(0, 30);
  };
  const rowText = (sh: SheetSpec, r: number) => (sh.rows[r] ?? []).map((c) => String(c ?? "")).join("\u0001");
  const edited: string[] = [];

  // 1. 逐格改
  edits.forEach((e, index) => {
    const sh = sheetOf("edits", index, e?.sheet);
    if (!sh) return;
    const r = rowOk("edits", index, sh, e?.row);
    if (r === null) return;
    const col = String(e?.column ?? "");
    const header = sh.rows[0]!.map((c) => String(c ?? ""));
    let ci = header.indexOf(col);
    if (ci < 0) ci = header.findIndex((h) => h.trim() === col.trim());
    // 金额列生成时表头补了“（元）”，按原来的列名也认
    if (ci < 0) ci = header.findIndex((h) => h === `${col.trim()}（元）`);
    if (ci < 0) {
      rejected.push({ op: "edits", index, reason: `“${sh.name}”没有“${col}”这一列（列名逐字照抄表头）；该表的列：${header.map((h) => `“${h}”`).join("、")}` });
      return;
    }
    const key = typeof e?.row_key === "string" ? e.row_key.trim() : "";
    if (key && !rowText(sh, r).includes(key)) {
      const hits: number[] = [];
      for (let ri = 1; ri < sh.rows.length && hits.length < 6; ri++) if (rowText(sh, ri).includes(key)) hits.push(ri);
      rejected.push({
        op: "edits",
        index,
        reason:
          `“${sh.name}”第 ${r} 行是“${rowLabel(sh, r)}”，里面没有 row_key“${key}”，这一格没有写入（防止写错行）：` +
          (hits.length > 0 ? `含“${key}”的是第 ${hits.join("、")} 行，核对后按正确的行号重交。` : `这张表里没有含“${key}”的行，核对行号与 row_key 后重交。`),
      });
      return;
    }
    const v = normalizeCell(e?.value);
    if (typeof v.value === "string" && /[（(]元[）)]/.test(header[ci]!) && (YUAN_CELL.test(v.value) || COMMA_CELL.test(v.value))) v.value = cellYuan(v.value);
    if (v.lost) {
      rejected.push({ op: "edits", index, reason: `新值${lostReason}` });
      return;
    }
    sh.rows[r]![ci] = v.value;
    applied += 1;
    if (edited.length < 40) edited.push(`“${sh.name}”第 ${r} 行（${rowLabel(sh, r)}）·${header[ci]}`);
  });

  // 2. 替换文字（不含表头）
  replaces.forEach((x, index) => {
    const find = String(x?.find ?? "");
    const to = String(x?.with ?? "");
    if ([...find].length < 2) {
      rejected.push({ op: "replace", index, reason: "find 至少 2 个字（太短容易误改别处）" });
      return;
    }
    let targets = specs;
    if (x?.sheet !== undefined && x?.sheet !== null && x?.sheet !== "") {
      const sh = sheetOf("replace", index, x.sheet);
      if (!sh) return;
      targets = [sh];
    }
    let count = 0;
    for (const sh of targets) {
      for (let ri = 1; ri < sh.rows.length; ri++) {
        const row = sh.rows[ri]!;
        row.forEach((c, ci) => {
          if (typeof c !== "string" || !c.includes(find)) return;
          const parts = c.split(find);
          count += parts.length - 1;
          const next = parts.join(to).slice(0, MAX_CELL);
          row[ci] = next === "" ? null : next;
        });
      }
    }
    if (count === 0) {
      rejected.push({ op: "replace", index, reason: `在${targets.length === 1 ? `“${targets[0]!.name}”` : "这份表格"}的文字格子里没有找到“${find}”（表头不在替换范围内；逐字照抄格子里的文字）` });
      return;
    }
    replaced.push({ index, find, count });
    applied += 1;
  });

  // 3. 删除行：同一张表的行号去重后从大到小删，行号按修改前的表
  const toDelete = new Map<SheetSpec, Set<number>>();
  deletes.forEach((d, index) => {
    const sh = sheetOf("delete_rows", index, d?.sheet);
    if (!sh) return;
    const rows = arr(d?.rows);
    if (rows.length === 0) {
      rejected.push({ op: "delete_rows", index, reason: "rows 里没有行号" });
      return;
    }
    const set = toDelete.get(sh) ?? new Set<number>();
    for (const row of rows) {
      const r = rowOk("delete_rows", index, sh, row);
      if (r !== null && !set.has(r)) {
        set.add(r);
        applied += 1;
      }
    }
    toDelete.set(sh, set);
  });
  for (const [sh, set] of toDelete) for (const r of [...set].sort((a, b) => b - a)) sh.rows.splice(r, 1);

  // 4. 追加行
  appends.forEach((a, index) => {
    const sh = sheetOf("append_rows", index, a?.sheet);
    if (!sh) return;
    const width = sh.rows[0]!.length;
    const rows = arr(a?.rows);
    if (rows.length === 0) {
      rejected.push({ op: "append_rows", index, reason: "rows 里没有要追加的行" });
      return;
    }
    rows.forEach((row, k) => {
      const cells = Array.isArray(row) ? row : [];
      if (cells.length > width) {
        rejected.push({ op: "append_rows", index, reason: `第 ${k + 1} 行有 ${cells.length} 格，多于“${sh.name}”的 ${width} 列：按表头的列依次给值；要加列请用 xlsx.render_table 重新生成` });
        return;
      }
      if (dataRows(sh) >= MAX_ROWS) {
        rejected.push({ op: "append_rows", index, reason: `“${sh.name}”已到 ${MAX_ROWS} 行上限，请分表` });
        return;
      }
      const norm = cells.map(normalizeCell);
      if (norm.some((n) => n.lost)) {
        rejected.push({ op: "append_rows", index, reason: `第 ${k + 1} 行里有格子${lostReason}` });
        return;
      }
      sh.rows.push(Array.from({ length: width }, (_, i) => norm[i]?.value ?? null));
      applied += 1;
    });
  });

  const notFound = rejected.length;
  slog.event("TOOLS_DOCX_EDIT_OUTCOME", { tool: "xlsx_edit_cells", status: applied === 0 ? "not_applied" : notFound > 0 ? "partial" : "applied", patches: total, applied, not_found: notFound, ambiguous: 0, unknown_token: 0, other: 0 });
  // refresh_facts（第 61 批）：没有逐格改动，也照常存新版本——保存时“事实对照”按事实页重新生成
  if (applied === 0 && !(refreshOnly && autoFacts)) {
    return {
      status: "not_applied" as const,
      applied: 0,
      rejected,
      note: "一处都没有改成，没有登记新版本：按 rejected 里的原因改正后重交（artifact_version_id 仍用这一个）",
    };
  }
  const title = art.filename.replace(/\.xlsx$/i, "");
  const done = finishTable(ctx, title, specs, "xlsx.edit_cells", { edited_from: id });
  return {
    status: notFound > 0 ? ("partial" as const) : ("applied" as const),
    applied,
    ...(edited.length > 0 ? { edited } : {}),
    ...(replaced.length > 0 ? { replaced } : {}),
    ...(notFound > 0 ? { rejected } : {}),
    previous_artifact_version_id: id,
    ...done,
    note:
      (notFound > 0
        ? `能定位的 ${applied} 处已写入新版本，${notFound} 处退回（见 rejected）：按原因改正后，用新的 artifact_version_id 只重交这几处。`
        : `${applied} 处已写入同名表格的新版本（旧版本保留）。`) +
      "后续再改用新的 artifact_version_id；quality_check 通过后不要为润色整份重新生成。",
  };
}

function parseSkill(snap: string | null): string | null {
  try {
    const v = JSON.parse(snap ?? "{}")?.skill;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

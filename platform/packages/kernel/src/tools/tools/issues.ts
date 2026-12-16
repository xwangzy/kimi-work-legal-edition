/**
 * 争点工具（V55 B2a）：issues.submit、issues.get，以及起草、逐处修改时段首〖回应 N〗标记的处理。
 * 记录以发起任务的律师的名义写、由本机设备签名——助手列的项都带 ai 标记，界面写“AI 列的”。
 */
import { readBrief } from "../../services/argument-brief.ts";
import { createHash } from "node:crypto";
import { DomainError } from "@zr-legal/domain";
import type { InvokeCtx } from "../registry.ts";
import type { KernelDb } from "../../db.ts";
import { digestForAgent, type Reader } from "../../services/analysis.ts";
import { artOf, setDraftRefs, type PageDeps } from "../../services/doc-page.ts";
import { applyMarksToSections, forAgent, PLACEHOLDER_RE, submitIssues, type SubmitInput } from "../../services/issues.ts";
import { docTypeOf } from "../../services/delivery-checks.ts";
import { localToday } from "../../services/local-date.ts";
import { listIssues } from "../../services/matter-record.ts";
import { followUpChain, lawyerAnswers } from "../../services/run-answers.ts";
import { writeBack, type WriteBackInput } from "../../services/write-back.ts";

export interface WorkDeps extends PageDeps {
  materialText: (matterId: string, documentVersionId: string) => string | null;
  /** V55：后台读材料的排队（与分析台共用）；单独用例不给 */
  reader?: Reader | undefined;
}

function need(ctx: InvokeCtx): { deps: WorkDeps; matterId: string; userId: string } {
  const matterId = ctx.claims.mid;
  const rid = typeof ctx.claims.rid === "string" ? ctx.claims.rid : null;
  if (!matterId || !rid) throw new DomainError("forbidden", "只有任务内的调用可以使用争点清单", 403);
  if (!ctx.work) throw new DomainError("provider_unavailable", "争点清单在这台电脑上不可用", 503);
  const run = ctx.db.get<{ tenant_id: string; created_by: string; matter_id: string }>(`SELECT tenant_id, created_by, matter_id FROM runs WHERE run_id = ?`, [rid]);
  if (!run || run.matter_id !== matterId) throw new DomainError("not_found", "找不到这个任务", 404);
  return { deps: ctx.work(run.tenant_id), matterId, userId: run.created_by };
}

export function issuesSubmit(ctx: InvokeCtx, p: SubmitInput) {
  const { deps, matterId, userId } = need(ctx);
  const d = { ...deps, restore: (mid: string, t: string) => deps.restore?.(mid, t).text ?? t };
  return deps.db.tx(() => submitIssues(d, { matterId, userId }, p));
}

export async function issuesGet(ctx: InvokeCtx) {
  const { deps, matterId } = need(ctx);
  const brief = await readBrief(ctx.db, ctx.claims.rid);
  return { ...forAgent(deps, matterId), ...brief };
}

/** record.write_back：律师说过的话从委托说明、方法参数、各轮追问与作答里取（还原成真名后比对），不认材料里的话。 */
export function recordWriteBack(ctx: InvokeCtx, p: WriteBackInput) {
  const { deps, matterId, userId } = need(ctx);
  const runId = String(ctx.claims.rid);
  const restore = (t: string): string => deps.restore?.(matterId, t).text ?? t;
  const chain = followUpChain(ctx.db, runId);
  const said = chain.flatMap((rid) => {
    try {
      const s = JSON.parse(ctx.db.get<{ s: string | null }>(`SELECT input_snapshot AS s FROM runs WHERE run_id = ? AND matter_id = ?`, [rid, matterId])?.s ?? "{}") as { goal?: unknown; skill_args?: Record<string, unknown> };
      return [String(s.goal ?? ""), ...Object.values(s.skill_args ?? {}).map(String)].map(restore);
    } catch {
      return [];
    }
  });
  let asOf = localToday();
  try {
    const kd = JSON.parse(ctx.db.get<{ k: string | null }>(`SELECT key_dates AS k FROM matters WHERE matter_id = ?`, [matterId])?.k ?? "{}") as { analysis_as_of?: unknown };
    if (typeof kd.analysis_as_of === "string" && /^\d{4}-\d{2}-\d{2}$/.test(kd.analysis_as_of)) asOf = kd.analysis_as_of;
  } catch {
    // 关键日期读不出：按今天
  }
  const r = deps.db.tx(() => writeBack(deps, { matterId, userId, runId, asOf, lawdb: ctx.lawdb, restore, said: [...said, ...lawyerAnswers(ctx.db, chain).map(restore)] }, p));
  return {
    saved: { instructions: r.saved.instructions.length, authorities: r.saved.authorities.length, reasons: r.saved.reasons.length, facts: r.saved.facts },
    ...(r.notes.length > 0 ? { notes: r.notes } : {}),
    ...(r.known.instructions + r.known.reasons > 0 ? { already_recorded: { ...r.known, note: "这些话律师已经写在本案指示或争点页里，事项记录里本来就有，不用补录；最终答复里不要写成没有保存、需要补录。" } } : {}),
    note: "已记下，律师会在成果旁看到“本次记下了这些”并可以改。没有保存的不用反复重试。",
  };
}

/** 一次等多久就先交回已读完的（引擎对单次工具调用的上限是 60 秒）。 */
const DIGEST_WAIT_MS = 45_000;
const DIGEST_MAX = 40;
/**
 * materials.digest：逐份材料的要点（带原文摘句）。没读过的由内核在后台逐份读（有界映射，不派子任务），
 * 到时间先把读完的交回，其余写在 pending 里，助手再调一次即可。
 */
export async function materialsDigest(ctx: InvokeCtx, p: { document_version_ids: string[] }, inScope: (documentVersionId: string) => void) {
  const { deps, matterId, userId } = need(ctx);
  if (!deps.reader) throw new DomainError("provider_unavailable", "这台电脑上不能批量读材料：用 materials.read_excerpt 逐份读", 503);
  const ids = [...new Set(p.document_version_ids.map(String))].slice(0, DIGEST_MAX);
  for (const id of ids) {
    if (!ctx.db.get(`SELECT 1 AS x FROM document_versions WHERE document_version_id = ? AND matter_id = ? AND quarantined_at IS NULL`, [id, matterId])) throw new DomainError("not_found", "找不到材料：编号以 materials.list 为准", 404);
    inScope(id);
  }
  const retry = ids.filter((id) => !digestForAgent(deps, matterId, id));
  const done = deps.reader.start({ matterId, userId, tenantId: deps.tenantId }, retry, true);
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([done, new Promise((r) => (timer = setTimeout(r, DIGEST_WAIT_MS)))]);
  clearTimeout(timer);
  const digests = ids.map((id) => digestForAgent(deps, matterId, id)).filter((x) => x !== null);
  const s = deps.reader.status(matterId);
  const pending = ids.filter((id) => s.reading.includes(id));
  const failed = ids.filter((id) => !pending.includes(id) && s.failed[id] && !digestForAgent(deps, matterId, id)).map((id) => ({ document_version_id: id, reason: s.failed[id] }));
  return {
    digests,
    ...(pending.length > 0 ? { pending, note: `还有 ${pending.length} 份正在读：把 pending 里的编号再调一次 materials.digest 取结果，不要自己派子任务` } : {}),
    ...(failed.length > 0 ? { failed, failed_note: "这几份没读成：用 materials.read_excerpt 直接读原文" } : {}),
    usage: "要点是线索，不是原文：写进文书、交给律师的日期、金额、引文，先用 materials.read_excerpt 对照原文；标 unverified 的摘句在原文里没找到，不能引用。",
  };
}

const RESPONSE_DOCS = new Set(["answer", "statement", "cross_exam"]);

/** 起草前处理标记。没有记录依赖（单独用例）时返回 null，标记原样——正式形态一定有。 */
export function issueMarks(ctx: InvokeCtx, p: { title?: unknown; sections?: unknown }): { sections: { paragraphs?: unknown }[]; marked: { text: string; issues: string[] }[]; blanked: number[]; missing: number[]; unknown: number[] } | null {
  if (!ctx.work || !ctx.claims.mid || !ctx.claims.rid || !Array.isArray(p.sections)) return null;
  const { deps, matterId } = need(ctx);
  const r = applyMarksToSections(p.sections as { paragraphs?: unknown }[], listIssues(deps, matterId));
  return docTypeOf(`${String(p.title ?? "")}.docx`) === "answer" ? r : { ...r, missing: [] };
}

/**
 * 整份重出答辩状同样守住占位：律师还没定怎么回应的项，既没标〖回应 N〗、也没照写占位的，不收。
 * 真实任务里出过这个口子（12-16）：助手为处理复核意见把答辩状整份重出、不带标记，16 项没定的回应全被替律师写满。
 */
export function assertUndecidedMarked(ctx: InvokeCtx, r: NonNullable<ReturnType<typeof issueMarks>>, title: string): void {
  if (docTypeOf(`${title}.docx`) !== "answer") return;
  const { deps, matterId } = need(ctx);
  const open = new Set(listIssues(deps, matterId).filter((i) => i.type === "opponent" && i.choice === "undecided").map((i) => i.order));
  const written = new Set(r.sections.flatMap((s) => (Array.isArray(s.paragraphs) ? s.paragraphs : [])).flatMap((t) => (typeof t === "string" ? [...t.matchAll(PLACEHOLDER_RE)].map((m) => Number(m[1])) : [])));
  const lost = r.missing.filter((n) => open.has(n) && !written.has(n));
  if (lost.length > 0)
    throw new DomainError(
      "validation",
      `对方主张第 ${lost.join("、")} 项律师还没定怎么回应，文书没有写出：在回应这几项的段落开头标〖回应 N〗再交，系统会把没定的换成占位。不要替律师选承认还是否认，也不要不标记直接写；律师在争点页定了之后再补写。`,
      422,
      { reason: "undecided_unmarked", items: lost },
    );
}

/** 登记对应，并把留空的、没回应到的项告诉助手。 */
export function noteMarks(ctx: InvokeCtx, r: NonNullable<ReturnType<typeof issueMarks>>, artifactVersionId: string, title: string): Record<string, unknown> | null {
  const { deps, userId } = need(ctx);
  const art = artOf(deps, artifactVersionId);
  if (!art) return null;
  deps.db.tx(() => setDraftRefs(deps, art, userId, r.marked));
  if (!RESPONSE_DOCS.has(docTypeOf(`${title}.docx`)) || (r.blanked.length === 0 && r.missing.length === 0 && r.unknown.length === 0)) return null;
  return {
    ...(r.blanked.length > 0 ? { left_blank: r.blanked, left_blank_note: "这几项律师还没定怎么回应，对应段落已换成占位。不要替律师补写；在最终答复里提醒律师到争点页定，定了之后在成果页点“按已定的写出来”。" } : {}),
    ...(r.missing.length > 0 ? { not_answered: r.missing, not_answered_note: "对方的这几项主张在文书里没有标〖回应 N〗的段落。确实漏写的用 docx.edit_draft 补一段；已在别的段落里一并回应的，在那一段段首补上标记。" } : {}),
    ...(r.unknown.length > 0 ? { unknown_marks: r.unknown } : {}),
  };
}

/** 逐处修改后：还没定的占位不能被改掉；段落对应沿用到新版本。 */
export function assertPlaceholdersKept(ctx: InvokeCtx, before: readonly string[], after: readonly string[]): void {
  if (!ctx.work || !ctx.claims.mid || !ctx.claims.rid) return;
  const { deps, matterId } = need(ctx);
  const open = new Set(listIssues(deps, matterId).filter((i) => i.type === "opponent" && i.choice === "undecided").map((i) => i.order));
  const nos = (xs: readonly string[]): Set<number> => new Set(xs.flatMap((t) => [...t.matchAll(PLACEHOLDER_RE)].map((m) => Number(m[1]))));
  const kept = nos(after);
  const lost = [...nos(before)].filter((n) => open.has(n) && !kept.has(n));
  if (lost.length > 0) throw new DomainError("validation", `第 ${lost.join("、")} 项律师还没定怎么回应，占位不能改写或删掉：去掉涉及这几段的修改后重新提交`, 422, { reason: "undecided" });
}

/** 这次要写的文字里的标记：换成正文（没定的换成占位），并记下对应。 */
export function marksInPatches(ctx: InvokeCtx, texts: readonly string[]): { texts: string[]; marked: { text: string; issues: string[] }[] } {
  if (!ctx.work || !ctx.claims.mid || !ctx.claims.rid) return { texts: [...texts], marked: [] };
  const { deps, matterId } = need(ctx);
  const issues = listIssues(deps, matterId);
  const marked: { text: string; issues: string[] }[] = [];
  return {
    texts: texts.map((t) => {
      if (!t.includes("〖")) return t;
      const r = applyMarksToSections([{ paragraphs: t.split("\n") }], issues);
      marked.push(...r.marked);
      return (r.sections[0]!.paragraphs as string[]).join("\n");
    }),
    marked,
  };
}

export function carryDraftRefs(ctx: InvokeCtx, fromId: string, toId: string, marked: readonly { text: string; issues: string[] }[]): void {
  if (!ctx.work || !ctx.claims.mid || !ctx.claims.rid) return;
  const { deps, userId } = need(ctx);
  const to = artOf(deps, toId);
  if (to) deps.db.tx(() => setDraftRefs(deps, to, userId, marked, artOf(deps, fromId)));
}

/** 同样的参数、律师的决定变了，结果就不同：写进幂等键，免得重交时拿回按旧决定留空的那一份。 */
export function issueStamp(db: KernelDb, matterId: string): string {
  const r = db.get<{ n: number; last: string | null }>(`SELECT COUNT(*) AS n, MAX(record_id) AS last FROM work_records WHERE matter_id = ? AND kind LIKE 'issue.%'`, [matterId]);
  return r && r.n > 0 ? createHash("sha256").update(`${r.n}|${r.last}`).digest("hex").slice(0, 16) : "";
}

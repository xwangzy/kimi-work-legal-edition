/**
 * 争点工具（V55 B2a）：issues.submit、issues.get，以及起草、逐处修改时段首〖回应 N〗标记的处理。
 * 记录以发起任务的律师的名义写、由本机设备签名——助手列的项都带 ai 标记，界面写“AI 列的”。
 */
import { createHash } from "node:crypto";
import { DomainError } from "@zr-legal/domain";
import type { InvokeCtx } from "../registry.ts";
import type { KernelDb } from "../../db.ts";
import { artOf, setDraftRefs, type PageDeps } from "../../services/doc-page.ts";
import { applyMarksToSections, forAgent, PLACEHOLDER_RE, submitIssues, type SubmitInput } from "../../services/issues.ts";
import { docTypeOf } from "../../services/delivery-checks.ts";
import { listIssues } from "../../services/matter-record.ts";

export interface WorkDeps extends PageDeps {
  materialText: (matterId: string, documentVersionId: string) => string | null;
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

export function issuesGet(ctx: InvokeCtx) {
  const { deps, matterId } = need(ctx);
  return forAgent(deps, matterId);
}

const RESPONSE_DOCS = new Set(["answer", "statement", "cross_exam"]);

/** 起草前处理标记。没有记录依赖（单独用例）时返回 null，标记原样——正式形态一定有。 */
export function issueMarks(ctx: InvokeCtx, p: { title?: unknown; sections?: unknown }): { sections: { paragraphs?: unknown }[]; marked: { text: string; issues: string[] }[]; blanked: number[]; missing: number[]; unknown: number[] } | null {
  if (!ctx.work || !ctx.claims.mid || !ctx.claims.rid || !Array.isArray(p.sections)) return null;
  const { deps, matterId } = need(ctx);
  const r = applyMarksToSections(p.sections as { paragraphs?: unknown }[], listIssues(deps, matterId));
  return docTypeOf(`${String(p.title ?? "")}.docx`) === "answer" ? r : { ...r, missing: [] };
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

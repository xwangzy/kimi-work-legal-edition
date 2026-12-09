/**
 * 预览角标的接线（第 75 批，V49 评审 §4 第 2、3、22 条）：任务页、复核页、成果页三处预览用同一来源（内核 artifacts.citations 的
 * citations 与 facts）、同一口径拼角标；角标的数据形状与文字见 lib/citation-review.ts（FactMarkView、previewCites、previewFactMarks）。纯函数。
 */
import { factParaCounts, previewCites, previewFactMarks, type ArtifactCitations, type FactMarkView } from "./citation-review.ts";
import type { PreviewCite } from "./safe-preview.ts";

/** 一份成果的引用核验与事实角标（内核 artifacts.citations 的结果，记着是哪一份）。 */
export interface ArtifactMarks {
  id: string;
  c: ArtifactCitations | null;
  facts?: FactMarkView[];
}

/**
 * 第 75 批（V49 评审 §4 第 2 条）：在任务页“引用”里判定一处引用后，内核（citations.decide）只回最新的引用核验，不带事实角标。
 * 事实角标只来自事实确认记录，与引用判定无关——同一份成果照旧保留；原来整个换掉，预览里的事实角标全部消失。纯函数。
 */
export function withDecidedCitations(prev: ArtifactMarks | null, id: string, c: ArtifactCitations | null): ArtifactMarks {
  return prev && prev.id === id && prev.facts ? { id, c, facts: prev.facts } : { id, c };
}

/**
 * 预览里的角标（引用 ①② + 事实段落角标）：任务页、复核页、成果页三处同一口径——核验过才加引用角标；事实角标只要有就加。
 * 都没有时为 undefined（预览不带角标）。纯函数。
 */
export function previewMarksOf(c: ArtifactCitations | null | undefined, facts: readonly FactMarkView[] | null | undefined, plain: (t: string) => string = (t) => t): PreviewCite[] | undefined {
  const marks = [...(c?.checked ? previewCites(c.items ?? [], plain) : []), ...previewFactMarks(facts, plain)];
  return marks.length > 0 ? marks : undefined;
}

/** 事实角标悬停文字里要还原代号的原文（事实原句与出处引文）。 */
export function factMarksText(marks: readonly FactMarkView[] | null | undefined): string {
  return (marks ?? []).flatMap((m) => m.facts.flatMap((f) => [f.statement, f.quote ?? ""])).join("\n");
}

/** 摘要下那一句的一个来源：答复摘要全文，或本次的主文书（名称已还原代号）。 */
export interface SummaryFactsSource {
  name: string;
  marks: readonly FactMarkView[] | null | undefined;
}

/**
 * 第 75 批（V49 评审 §4 第 22 条）：任务页左侧“结论 · 答复摘要”只摘了前几行、不带角标——在摘要下写一句：答复摘要全文与本次主文书里
 * 写到事项事实的有几处、已确认 / 未确认各几处，逐处状态看右侧成果预览里事实右上角的上标；有未确认的用提醒色。
 * 真实走查（起草起诉状）：答复摘要全文按内核的关联规则没有一处挂上事实，角标都在主文书里——所以主文书也算一个来源，不只看答复摘要。
 * 都没有写到事项事实时不写。纯函数。
 */
export function summaryFactsLine(sources: readonly SummaryFactsSource[]): { text: string; warn: boolean } | null {
  const parts: string[] = [];
  let pending = 0;
  for (const s of sources) {
    // 按处数（第 77 批）：与预览里的上标枚数一致
    const { total, confirmed: ok } = factParaCounts(s.marks);
    if (total === 0) continue;
    const p = total - ok;
    pending += p;
    const counts = [ok ? `已确认 ${ok}` : "", p ? `未确认 ${p}` : ""].filter(Boolean).join(" · ");
    // 书名号后不再空格（“《民事起诉状》4 段”）
    parts.push(`${s.name}${/》$/.test(s.name) ? "" : " "}${total} 处写到事项事实（${counts}）`);
  }
  if (parts.length === 0) return null;
  return { text: `${pending ? "另有事实待你确认" : "写到的事项事实"}：${parts.join("；")}。逐处状态见右侧成果预览里事实右上角的小标${pending ? "；签发前请到事项“事实”里确认或改正" : ""}。`, warn: pending > 0 };
}

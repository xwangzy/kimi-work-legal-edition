/**
 * 改稿时丢了多少原来的话（V55，D-472）。
 *
 * 独立出题的第四张卡：复核只点了几处，修改轮一开始会话上下文被自动压缩，助手手上没有正文，就把整份答辩书重写了一遍——
 * 丢了“不代表答辩人认可应付赔偿金”等几句，回看只核被点名的几条，判“已落实”，最终答复也没说。
 * 所以：修改轮整份重出时与现稿逐句比，丢得多的退回；改完以后复核没点名、却不见了的句子列给律师。
 */
import type { BlobStore } from "../blobs.ts";
import type { KernelDb } from "../db.ts";
import { DomainError } from "@zr-legal/domain";
import { sectionsOfDocx } from "../tools/tools/edit-draft.ts";

const flat = (t: string): string => t.replace(/[\s，。；：、“”"'（）()《》〔〕\[\]]/g, "");
const grams = (t: string): Set<string> => {
  const s = flat(t);
  const out = new Set<string>();
  for (let i = 0; i + 1 < s.length; i++) out.add(s.slice(i, i + 2));
  return out;
};
const sentencesOf = (paras: readonly string[]): string[] => paras.flatMap((p) => p.split(/(?<=[。；！？\n])/)).map((s) => s.trim()).filter((s) => flat(s).length >= 14);

/** 片段 a 有多少出现在 b 里（按相邻两字算，0～1）。 */
export function heldIn(a: string, b: string): number {
  const ga = grams(a);
  if (ga.size === 0) return 1;
  const gb = grams(b);
  let n = 0;
  for (const g of ga) if (gb.has(g)) n++;
  return n / ga.size;
}

/** before 里有、after 里哪一段都找不到大半的句子。 */
export function lostSentences(before: readonly string[], after: readonly string[], keep = 0.6): { lost: string[]; total: number } {
  const all = sentencesOf(before);
  const segs = after.filter((p) => flat(p).length >= 6).map(grams);
  const lost = all.filter((s) => {
    const g = grams(s);
    return !segs.some((b) => [...g].filter((x) => b.has(x)).length >= g.size * keep);
  });
  return { lost, total: all.length };
}

/** 整份重出丢得太多：六句以上且超过两成。 */
export const tooMuchLost = (r: { lost: readonly string[]; total: number }): boolean => r.lost.length >= 6 && r.lost.length > r.total * 0.2;

/** 一句话里的日期、金额、个月数、证据编号以外的关键数。 */
const figuresOf = (t: string): string[] => [...new Set([...t.replace(/(\d)[,，](?=\d{3})/g, "$1").matchAll(/(?:\d{4}年)?\d{1,2}月\d{1,2}日|(?<![\d.])\d+(?:\.\d+)?\s*(?:元|个月|天|日|%|％)/g)].map((m) => m[0].replace(/\s/g, "").replace(/(\.\d*?)0+(?=\D)/, "$1").replace(/\.(?=\D)/, "")))];

export interface ChangedFigure {
  was: string;
  now: string;
  from: string[];
  to: string[];
}

/** 改稿前后是同一句话（大半相同）、里面的日期或金额却变了的：逐处列出改前改后（D-480）。 */
export function changedFigures(before: readonly string[], after: readonly string[]): ChangedFigure[] {
  const olds = sentencesOf(before);
  const kept = new Set(olds.map(flat));
  const out: ChangedFigure[] = [];
  for (const now of sentencesOf(after)) {
    if (kept.has(flat(now))) continue;
    const best = olds.map((o) => ({ o, n: Math.min(heldIn(o, now), heldIn(now, o)) })).sort((x, y) => y.n - x.n)[0];
    if (!best || best.n < 0.6) continue;
    const [a, b] = [figuresOf(best.o), figuresOf(now)];
    const from = a.filter((x) => !b.includes(x));
    const to = b.filter((x) => !a.includes(x));
    if (from.length > 0 && to.length > 0) out.push({ was: best.o, now, from, to });
  }
  return out;
}

/** 接在《独立复核意见》后面的一节：改稿时换掉的日期和金额。 */
export function changedSection(list: readonly { filename: string; changed: readonly ChangedFigure[] }[]): string {
  const rows = list.flatMap((x) => x.changed.map((c) => ({ f: x.filename, ...c })));
  if (rows.length === 0) return "";
  const cell = (t: string): string => t.replace(/[|\n]/g, " ").slice(0, 160);
  return ["", "", "## 改稿时换掉的日期和金额", "", "下面是按复核意见改稿时换掉的日期、金额和月数。复核也会改错，请逐处看一眼。", "", "| 文件 | 原来 | 现在 | 改后的这一句 |", "|---|---|---|---|", ...rows.slice(0, 20).map((r) => `| ${cell(r.f)} | ${cell(r.from.join("、"))} | ${cell(r.to.join("、"))} | ${cell(r.now)} |`), ...(rows.length > 20 ? ["", `另有 ${rows.length - 20} 处，请与修改前的版本对比。`] : []), ""].join("\n");
}

/** 接在《独立复核意见》后面的一节：复核没点名、改稿时却不见了的句子。 */
export function lostSection(list: readonly { filename: string; lost: readonly string[] }[]): string {
  const rows = list.flatMap((x) => x.lost.map((s) => ({ f: x.filename, s })));
  if (rows.length === 0) return "";
  return ["", "", "## 改稿时不见了、复核意见没有点名的句子", "", "下面这些话修改前有、最新版里找不到。有的可能是换了写法，请看一眼要不要留。", "", ...rows.slice(0, 30).map((r) => `- 《${r.f}》：${r.s.slice(0, 160)}`), ...(rows.length > 30 ? [`- 另有 ${rows.length - 30} 句，请与修改前的版本对比`] : []), ""].join("\n");
}

/** 文书逐段文字（标题、正文、表格每行一段）。 */
export const sectionParagraphs = (sections: readonly { heading?: string; paragraphs?: readonly string[]; table?: { rows?: readonly (readonly unknown[])[] } | null }[]): string[] =>
  sections.flatMap((s) => [s.heading ?? "", ...(s.paragraphs ?? []), ...(s.table?.rows ?? []).map((r) => r.map((c) => String(c ?? "")).join("；"))]).filter(Boolean);
export const docxParagraphs = (docx: Buffer): string[] => sectionParagraphs(sectionsOfDocx(docx).sections as Parameters<typeof sectionParagraphs>[0]);

/**
 * 独立复核后的修改轮里整份重出同名文书：丢的句子太多就不收，退回去逐处改。
 * 不限次数：要重排结构也可以，只要把现稿里的话带上。出错放行（不因核对本身的缺陷拦住交付）。
 */
export function assertNotRewritten(deps: { db: KernelDb; blobs: BlobStore }, runId: string, title: string, sections: Parameters<typeof sectionParagraphs>[0]): void {
  const stage = deps.db.get<{ type: string }>(`SELECT type FROM run_events WHERE run_id = ? AND type IN ('redline.started', 'review.fix_started') ORDER BY event_id DESC LIMIT 1`, [runId]);
  if (stage?.type !== "review.fix_started") return;
  let r: { lost: string[]; total: number };
  try {
    const was = deps.db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE run_id = ? AND kind = 'agent_report' AND filename = ? ORDER BY version DESC LIMIT 1`, [runId, `${title}.docx`]);
    if (!was) return;
    r = lostSentences(docxParagraphs(deps.blobs.read(was.storage_uri)), sectionParagraphs(sections));
  } catch {
    return;
  }
  if (tooMuchLost(r))
    throw new DomainError(
      "validation",
      `这是按复核意见修改，不是重写：新交的《${title}》比现稿少了 ${r.lost.length} 句（现稿共 ${r.total} 句），例如“${r.lost.slice(0, 5).map((x) => x.slice(0, 40)).join("”“")}”。没有生成。请用 docx.edit_draft 在现稿上只改意见点到的几处（现稿全文附在修改要求后面）；确实要调整结构的，把这些话原样带上再交。`,
      422,
      { reason: "rewritten", lost: r.lost.slice(0, 20).map((x) => x.slice(0, 120)) },
    );
}

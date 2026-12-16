/**
 * 引号里的条文是不是原文（V55 第 31 轮真实复验：答辩书把解释（一）第四十七条写成“但起诉前已经补正有关程序的除外”，
 * 原文是“但起诉前用人单位已经补正有关程序的除外”）。引用核验只核条号在不在、有没有效，引号里少几个字没有人管，对方一翻就知道。
 *
 * 只报“像是在引这一条、但有出入”的：引号里的字七成以上出自该条、却不是连续原文。任何一个版本里有原样文字的都不报；
 * 库里没有这部法、这一条的不报。纯函数（读法规库）。
 */
import type { Lawdb } from "@zr-legal/lawdb";
import { extractCitations } from "../tools/tools/citations.ts";
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";

const bare = (t: string): string => t.replace(/[\s，。；：、“”‘’"'（）()《》〈〉　.,;:]/g, "");
const bigrams = (t: string): string[] => Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2));
const OTHER_DOC = /《[^》]*(?:合同|手册|协议|通知|制度|章程|报告|状|书)[^》法]*》|(?:合同|手册|协议|通知书?|章程|制度)(?:第|约定|载明|写明|写有|规定|中)/;
/** 原文里最像的一段（按标点切开的相邻几段），给改的人照抄。 */
function nearest(article: string, quote: string): string {
  const want = new Set(bigrams(bare(quote)));
  const parts = article.split(/(?<=[，。；：\n])/).map((x) => x.trim()).filter(Boolean);
  let best = { s: -1, t: article.slice(0, 120) };
  for (let i = 0; i < parts.length; i += 1)
    for (let n = 1; n <= 4 && i + n <= parts.length; n += 1) {
      const t = parts.slice(i, i + n).join("");
      const g = bigrams(bare(t));
      const hit = g.filter((x) => want.has(x)).length;
      const s = (2 * hit) / (g.length + want.size || 1);
      if (s > best.s) best = { s, t };
    }
  return best.t.slice(0, 160);
}

export function checkStatuteQuotes(lawdb: Lawdb, docs: readonly AmountDoc[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  const texts = new Map<string, string[]>();
  const articleOf = (law: string, no: number): string[] => {
    const k = `${law}|${no}`;
    let v = texts.get(k);
    if (!v) texts.set(k, (v = lawdb.findLawVersions(law).map((x) => lawdb.getArticle(x.lsv_id, no)).filter((x): x is string => !!x)));
    return v;
  };
  for (const d of docs) {
    if (d.kind !== "docx") continue;
    for (const p of d.paragraphs ?? []) {
      if (!p.text.includes("“")) continue;
      const cites = extractCitations(p.text).filter((c) => c.article !== null && !c.suffix);
      if (cites.length === 0) continue;
      for (const q of p.text.matchAll(/“([^“”]{8,400})”/g)) {
        const at = q.index ?? 0;
        // 条文里又提到别的条（“未按照劳动合同法第四十三条规定事先通知工会……”）：前面提过的几条都比，像哪条算哪条
        const before = cites.filter((c) => c.offset < at).slice(-6);
        const prev = before.at(-1);
        if (!prev) continue;
        // 引用和引号之间又提到合同、手册的，引号里多半是那份文件的话
        if (OTHER_DOC.test(p.text.slice(prev.offset + prev.raw.length, at))) continue;
        const pool = before.flatMap((c) => articleOf(c.law, c.article!).map((a) => ({ c, a })));
        const arts = pool.map((x) => x.a);
        if (arts.length === 0) continue;
        const wrong = q[1]!.split(/…+|\.{3,}/).map(bare).filter((x) => x.length >= 8).find((x) => !arts.some((a) => bare(a).includes(x)));
        if (!wrong) continue;
        const g = bigrams(wrong);
        const like = pool.map(({ c, a }) => ({ a, c, r: g.filter((x) => bare(a).includes(x)).length / g.length })).sort((x, y) => y.r - x.r)[0]!;
        if (like.r < 0.7) continue;
        out.push({
          key: `statute-misquote|${d.filename}|${like.c.raw}|${out.length}`,
          filename: d.filename,
          where: p.where,
          text: q[0].slice(0, 100),
          problem: `引号里写的不是${like.c.raw.slice(0, 60)}的原文（少字、多字或改了字）。原文是：“${nearest(like.a, q[1]!)}”`,
          fix: "照原文改；只想用自己的话概括的，去掉引号。",
          must: true,
          regress: true,
        });
      }
    }
  }
  return out;
}

/**
 * 合同审查意见书的确定性核对（V55 最后一轮真实复验 m38）：
 *
 * - `review-floor`：逐条意见给的底线，和“需客户决定事项”里同一问题的底线是两个数（40% 对 20%）。客户拿到两个底线，不知道按哪个谈；
 * - `review-start`：替换条文改了服务期从哪天起算，合同里写死起止日期的那一条却没有修改意见，照着改完合同里有两个起算日。
 * - `review-tier`：逐条标的是“可谈判”，谈判分组又把它放进“必争”，客户不知道能不能让；
 * - `review-trade`：放进“可换”的问题没有写退到哪一步，客户拿去换时没有第二套文字。
 *
 * 只给线索，交复核人判断。纯函数；宁可漏报不误报。
 */
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";
import { typedName } from "./doc-type.ts";

const OPINION = /审查意见/;
const ITEM_HEAD = /^问题\s*(\d{1,3})(?!\d)/;

type Bound = { dir: "min" | "max"; n: string; text: string };
/** “至少 40%”“不超过 20%”：方向与数字。 */
const bounds = (t: string): Bound[] =>
  [...t.matchAll(/(至少|不低于|不少于|不超过|不高于|至多|最多)(?:为|保留|留存)?\s*([^。；，、\d]{0,8}?)(\d+(?:\.\d+)?)\s*%/g)].map((m) => ({
    dir: /至少|不低于|不少于/.test(m[1]!) ? "min" : "max",
    n: String(Number(m[3])),
    text: m[0],
  }));

/** “必争为问题2、5、7—9”：分组里的问题号。 */
function groupOf(texts: readonly string[], name: string): number[] {
  const out = new Set<number>();
  for (const t of texts)
    for (const m of t.matchAll(new RegExp(`${name}(?:为|：|:)\\s*问题\\s*([\\d、，,\\s—–~～-]+)`, "g")))
      for (const x of m[1]!.matchAll(/(\d{1,3})(?:\s*[—–~～-]+\s*(\d{1,3}))?/g)) for (let n = Number(x[1]); n <= Math.min(Number(x[2] ?? x[1]), Number(x[1]) + 60); n++) out.add(n);
  return [...out].sort((a, b) => a - b);
}

/** 标题在 where 里（“问题6：付款过于前置 第 2 段”），正文段落里没有标题。 */
const HEAD_TAIL = /\s*第\s*\d+\s*段$/;

export function checkReviewOpinion(docs: readonly AmountDoc[], contracts: readonly string[]): CrossIssue[] {
  const d = docs.find((x) => x.kind === "docx" && OPINION.test(typedName(x)));
  if (!d) return [];
  const items = new Map<number, string[]>();
  const heads = new Map<number, string>();
  const decide: string[] = [];
  for (const p of d.paragraphs ?? []) {
    const head = p.where.replace(HEAD_TAIL, "").trim();
    const no = ITEM_HEAD.exec(head);
    if (no) heads.set(Number(no[1]), head);
    if (no) items.set(Number(no[1]), [...(items.get(Number(no[1])) ?? []), p.text.trim()]);
    else if (/决定事项/.test(head)) decide.push(p.text.trim());
  }
  if (items.size === 0) return [];
  const out: CrossIssue[] = [];

  // 一、决定事项里的底线与逐条意见的底线：只看恰好指向带底线的问题、同方向的数一个都对不上的
  for (const t of decide) {
    const refs = [...t.matchAll(/问题\s*(\d{1,3})/g)].map((m) => Number(m[1]));
    if (refs.length === 0) continue;
    const said = refs.flatMap((n) => items.get(n) ?? []);
    const floors = said.filter((x) => /^建议底线|^底线/.test(x));
    if (floors.length === 0) continue;
    for (const b of bounds(t)) {
      if (b.dir !== "min") continue;
      const there = floors.flatMap(bounds).filter((x) => x.dir === b.dir);
      // 首选、可退让里写过同一个数的，说的可能是那一档
      if (there.length === 0 || said.flatMap(bounds).some((x) => x.dir === b.dir && x.n === b.n)) continue;
      out.push({
        key: `review-floor|${refs[0]}|${b.n}`,
        filename: d.filename,
        where: "需客户决定事项",
        text: t.length > 160 ? `${t.slice(0, 160)}……` : t,
        problem: `这里写“${b.text}”，问题 ${refs.join("、")} 的建议底线写的是“${there.map((x) => x.text).join("、")}”，客户会看到两个底线。`,
        fix: "先定哪一个是底线，两处写成同一个数；说的是不同的事（如只在价格让步时适用）的，写明各自适用的前提。",
        must: true,
        judge: true,
      });
    }
  }

  // 二、改了期限从哪天起算，写死日期的那一条没有出意见
  const quoted = [...items.values()].flat().filter((t) => /^原文/.test(t)).join("\n").replace(/\s/g, "");
  const proposals = [...items.entries()].flatMap(([n, ts]) => ts.filter((t) => /^(?:首选修改|可退让|建议新增|替换)/.test(t)).map((t) => ({ n, t })));
  const seen = new Set<string>();
  for (const c of contracts) {
    for (const m of c.matchAll(/(服务期限?|租赁期限?|租期|许可期限?|合作期限?|合同期限?)[^。；\n]{0,6}自\s*(\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日)\s*(?:起|至)[^。；\n]{0,40}/g)) {
      const word = m[1]!.replace(/限$/, "");
      const start = m[2]!.replace(/\s/g, "");
      if (seen.has(word + start) || quoted.includes(`自${start}`)) continue;
      const hit = proposals.find(({ t }) => t.split(/[。；\n]/).some((s) => new RegExp(`${word}限?[^。；]{0,16}自(?!\\s*\\d{4})[^。；]{2,24}(?:起算|起计|开始计算)`).test(s)));
      if (!hit) continue;
      seen.add(word + start);
      out.push({
        key: `review-start|${word}|${start}`,
        filename: d.filename,
        where: `问题 ${hit.n}`,
        text: hit.t.length > 160 ? `${hit.t.slice(0, 160)}……` : hit.t,
        problem: `这一条把${word}改成从另一个时点起算，合同里“${m[0].trim()}”却没有修改意见，照着改完合同里有两个起算日。`,
        fix: "给写死日期的那一条也出一条意见，把起止日期改成同一口径；引用这个期限的续期、解除、付款条款一并核对。",
        must: true,
        judge: true,
      });
    }
  }

  // 三、谈判分组与逐条意见对得上：必争的不能标“可谈判”，可换的要写出退到哪一步
  const all = (d.paragraphs ?? []).map((p) => p.text.trim()).filter((t) => /必争|可换/.test(t));
  const at = (nos: readonly number[]): string => nos.map((n) => `问题 ${n}`).join("、");
  const line = (re: RegExp): string => (all.find((t) => re.test(t)) ?? "").slice(0, 160);
  const torn = groupOf(all, "必争").filter((n) => /可谈判/.test(heads.get(n) ?? ""));
  if (torn.length > 0)
    out.push({ key: `review-tier|${torn.join(",")}`, filename: d.filename, where: "谈判分组", text: line(/必争(?:为|：|:)/), problem: `${at(torn)}放进“必争”，逐条意见里却标“可谈判”，客户不知道到底能不能让。`, fix: "先定能不能让，两处写成同一个意思。", must: true, judge: true });
  const bare = groupOf(all, "可换").filter((n) => items.has(n) && !items.get(n)!.some((x) => /^可退让|^退让/.test(x)));
  if (bare.length > 0)
    out.push({ key: `review-trade|${bare.join(",")}`, filename: d.filename, where: "谈判分组", text: line(/可换(?:为|：|:)/), problem: `${at(bare)}放进“可换”，逐条意见里没有写退到哪一步，客户要拿它换的时候没有第二套文字。`, fix: "逐条看：能让的，写“可退让”的替换文字；写错的数、没有上限的责任这类不该拿来换的，移到“必争”或写明照改、不作交换。", must: true, judge: true });
  return out;
}

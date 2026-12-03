/**
 * 成果里的事实角标（v9.4 第 21 批 C-03 残余；评审 C1 §4.3“事实引用也要同样可回溯”）：
 * 文书里写到的事实（“2026 年 3 月 1 日买方签收”）对到本事项的事实行——对上律师已确认的事实，角标显示“已确认事实”；
 * 只对上 AI 提交、律师还没确认的，显示“未确认事实”。悬停看事实原句、出处文件与原文。把“只有确认过的事实进文书”这条规则显示出来。
 *
 * 第 75 批（D-332）：界面上角标改为标在“事实所在段落”的右上角；关联也收紧——状态必须来自真实确认记录，关联本身也要可信：
 * - 锚仍是完整日期（YYYY-MM-DD；事实行里最稳定的字段），但日期所在句必须**写的就是这条事实**：句子与事实原句的字二元组重合
 *   （代号〔…〕按整体算）≥ 1/3；或该日期只有这一条事实、句中至少有一处与它相同；或句中出现它的主体 / 金额且重合 ≥ 0.15，才算对上；
 * - 法条施行 / 生效 / 公布 / 修正日期（“2024 年 7 月 1 日起施行”）不是案件事实，不参与；
 * - 同一日期多条事实时取最像的一条（并列时取较弱的状态：宁可标“未确认”，不把没确认的说成已确认）；
 * - 同段同日的其他事实：日期对上之后，同一日期的其他事实若在**日期所在段落**里写得很清楚（事实原句的字二元组 ≥ 1/2 出现在该段），
 *   也挂到这一处——段落右上角取段内最弱状态，不会因为只挂了最像的一条而把段里另一条没确认的事实说成“已确认”
 *   （集成走查 12-03：“2026 年 3 月 1 日签订合同……合同第五条约定……”一段，只确认签订就显示了“已确认事实”）；
 * - 对不上的不标（不是“没有依据”的结论）；已驳回的事实行不参与。纯读，不存结论（事实状态变了角标跟着变）。
 * 不对上的那一处照样计数（第几次出现），与界面 lib/cite-scan.ts scanMarks 的编号保持一致。
 */
import type { KernelDb } from "../db.ts";

export interface FactMark {
  /** 成果里的日期原文（第 nth 次出现）。 */
  raw: string;
  nth: number;
  status: "confirmed" | "proposed";
  /** 这一处写的事实（按相似度取最像的一条，并列的一并给出；再加同段写得很清楚的同日其他事实；至多 4 条）。 */
  facts: { fact_id: string; statement: string; status: "confirmed" | "proposed"; filename: string | null; quote: string | null; decided_by: string | null }[];
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 一个日期在中文文书里的常见写法（按长度从长到短，避免短写法先命中长写法的一部分）。 */
export function dateForms(day: string): string[] {
  const m = DAY.exec(day);
  if (!m) return [];
  const [, y, mo, d] = m as unknown as [string, string, string, string];
  const mi = String(Number(mo));
  const di = String(Number(d));
  return [...new Set([`${y} 年 ${mo} 月 ${d} 日`, `${y} 年 ${mi} 月 ${di} 日`, `${y}年${mo}月${d}日`, `${y}年${mi}月${di}日`, `${y}-${mo}-${d}`, `${y}.${mi}.${di}`])].sort((a, b) => b.length - a.length);
}

/** 句子边界：句号、分号、问叹号与换行（表格单元格经文字提取后也是换行或制表符）。 */
const SENT_END = /[。；;！!？?\n\t]/;
/** 法条与规范的施行、生效、公布、修正日期：不是案件事实。看日期后面紧跟的几个字。 */
const NORM_DATE_AFTER = /^\s*[)）]?\s*(?:起)?\s*(?:施行|实施|生效|公布|颁布|修正|修订|发布)/;
/** 与日期无关的字：空白、标点、数字（日期、金额的数字另算）。 */
const NOISE = /[\s\p{P}\p{S}0-9０-９年月日号]/gu;
const TOKEN = /〔[^〕]{1,40}〕/g;

/** 一段文字的特征：代号整体 + 去掉代号后的字二元组（单字句时用单字）。 */
export function textGrams(text: string): Set<string> {
  const out = new Set<string>();
  const rest = text.replace(TOKEN, (t) => {
    out.add(t);
    return " ";
  });
  const chars = [...rest.replace(NOISE, " ")];
  for (let i = 0; i < chars.length; i++) {
    const a = chars[i]!;
    const b = chars[i + 1];
    if (a === " ") continue;
    if (b && b !== " ") out.add(a + b);
    else if ((chars[i - 1] ?? " ") === " ") out.add(a);
  }
  return out;
}

/** 事实原句的特征在句子里出现的比例（0～1）。 */
export function factOverlap(fact: Set<string>, sentence: Set<string>): number {
  if (fact.size === 0) return 0;
  let n = 0;
  for (const g of fact) if (sentence.has(g)) n++;
  return n / fact.size;
}

/** 金额在文书里的几种写法（元为单位的整数部分；“50000”“50,000”“5 万”“5万”）。 */
function amountForms(yuan: number | null): string[] {
  if (yuan === null || !Number.isFinite(yuan) || yuan <= 0) return [];
  const int = Math.round(yuan);
  const out = [String(int), int.toLocaleString("en-US")];
  if (int % 10_000 === 0) out.push(`${int / 10_000}万`, `${int / 10_000} 万`);
  return out;
}

/** 对上的门槛（第 75 批 D-332）：句子写的就是这条事实。 */
const STRONG = 0.34;
const WEAK = 0.15;
/** 同段同日其他事实的门槛：段落比句子长、字二元组更多，门槛也更高。 */
const PARA = 0.5;

type Row = { fact_id: string; statement: string; status: string; occurred_on: string | null; quote: string | null; filename: string | null; decided_by: string | null; party: string | null; amount_yuan: number | null };

export function artifactFactMarks(db: KernelDb, matterId: string, text: string): FactMark[] {
  const rows = db.all<Row>(
    `SELECT f.fact_id, f.statement, f.status, f.occurred_on, f.quote, d.filename, f.party, f.amount_yuan, CASE f.status WHEN 'confirmed' THEN f.decided_by END AS decided_by
       FROM matter_facts f LEFT JOIN document_versions d ON d.document_version_id = f.document_version_id
      WHERE f.matter_id = ? AND f.status IN ('confirmed','proposed') AND f.occurred_on IS NOT NULL
      ORDER BY CASE f.status WHEN 'confirmed' THEN 0 ELSE 1 END, f.seq`,
    [matterId],
  );
  const byDay = new Map<string, Row[]>();
  for (const r of rows) if (r.occurred_on && DAY.test(r.occurred_on)) byDay.set(r.occurred_on, [...(byDay.get(r.occurred_on) ?? []), r]);
  if (byDay.size === 0 || !text) return [];
  const grams = new Map(rows.map((r) => [r.fact_id, textGrams(r.statement)]));
  // 编号与界面一致（复核 Q3-04）：界面（apps/desktop/src/lib/cite-scan.ts scanMarks）按“最早出现、同位置最长写法优先、从左到右不重叠”
  // 逐处数第几次出现——这里用同一规则扫全文；对不上的那一处照样计数，只是不加角标
  const raws = [...new Set([...byDay.keys()].flatMap((day) => dateForms(day)))].sort((a, b) => b.length - a.length);
  const dayOf = new Map([...byDay.keys()].flatMap((day) => dateForms(day).map((f) => [f, day] as const)));
  const seen = new Map<string, number>();
  const out: FactMark[] = [];
  let from = 0;
  for (;;) {
    let at = -1;
    let hit = "";
    for (const r of raws) {
      const i = text.indexOf(r, from);
      if (i >= 0 && (at < 0 || i < at)) [at, hit] = [i, r];
    }
    if (at < 0) break;
    const end = at + hit.length;
    const nth = (seen.get(hit) ?? 0) + 1;
    seen.set(hit, nth);
    from = end;
    if (/\d/.test(text[at - 1] ?? "") || /\d/.test(text[end] ?? "")) continue;
    if (NORM_DATE_AFTER.test(text.slice(end, end + 8))) continue;
    const sentence = sentenceAround(text, at, end);
    const sGrams = textGrams(sentence);
    const candidates = byDay.get(dayOf.get(hit)!)!;
    const scored = candidates
      .map((f) => {
        const score = factOverlap(grams.get(f.fact_id)!, sGrams);
        const named = (!!f.party && f.party.trim().length > 0 && sentence.includes(f.party.trim())) || amountForms(f.amount_yuan).some((a) => sentence.includes(a));
        const ok = score >= STRONG || (candidates.length === 1 && score > 0) || (named && score >= WEAK);
        return { f, score, ok };
      })
      .filter((x) => x.ok)
      .sort((a, b) => b.score - a.score);
    if (scored.length === 0) continue;
    // 最像的一条；与它分数相同的并列（取较弱状态，宁可说“未确认”）
    const best = scored.filter((x) => Math.abs(x.score - scored[0]!.score) < 1e-9).map((x) => x.f);
    // 同段同日的其他事实：段里写得很清楚的一并挂上（取最弱状态）
    if (candidates.length > best.length) {
      const pGrams = textGrams(paragraphAround(text, at, end));
      for (const f of candidates) if (!best.includes(f) && factOverlap(grams.get(f.fact_id)!, pGrams) >= PARA) best.push(f);
    }
    out.push({
      raw: hit,
      nth,
      status: best.every((f) => f.status === "confirmed") ? "confirmed" : "proposed",
      facts: best.slice(0, 4).map((f) => ({ fact_id: f.fact_id, statement: f.statement, status: f.status as "confirmed" | "proposed", filename: f.filename, quote: f.quote, decided_by: f.decided_by ?? null })),
    });
  }
  return out.slice(0, 500);
}

/** 日期所在的一句（含日期本身之外的文字，最长前后各 120 字）。 */
function sentenceAround(text: string, at: number, end: number): string {
  let s = at;
  while (s > 0 && at - s < 120 && !SENT_END.test(text[s - 1]!)) s--;
  let e = end;
  while (e < text.length && e - end < 120 && !SENT_END.test(text[e]!)) e++;
  return text.slice(s, at) + " " + text.slice(end, e);
}

/** 日期所在的一段（换行为界，最长前后各 600 字）。 */
function paragraphAround(text: string, at: number, end: number): string {
  let s = at;
  while (s > 0 && at - s < 600 && text[s - 1] !== "\n") s--;
  let e = end;
  while (e < text.length && e - end < 600 && text[e] !== "\n") e++;
  return text.slice(s, at) + " " + text.slice(end, e);
}

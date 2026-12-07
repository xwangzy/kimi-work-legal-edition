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
 *
 * 第 75 批复评 P0（否决：只按日期挂事实）：段落另按本事项全部事实算相关，段内每处具体内容（日期、金额、期限、数量）
 * 都要有已确认事实对上才是“已确认事实”；推算出来、事实里没有的写进 unmatched。规则见 artifactFactMarks。
 */
import type { KernelDb } from "../db.ts";
import { extractCitations } from "../tools/tools/citations.ts";

export interface FactMark {
  /** 成果里的日期原文（第 nth 次出现）。 */
  raw: string;
  nth: number;
  status: "confirmed" | "proposed";
  /** 这一处所在段落写到的事实（日期对上的在前，再是段落写的就是它的、写了段内具体内容的；至多 6 条，未确认的优先列出）。段内各处相同。 */
  facts: { fact_id: string; statement: string; status: "confirmed" | "proposed"; filename: string | null; quote: string | null; decided_by: string | null }[];
  /**
   * 第 75 批复评 P0：段内写了、却没有任何已确认事实原句对上的具体内容（日期、金额、期限、数量），
   * 如由“验收合格之日起 30 日内”推算出的“2026年4月14日”。有则整段“未确认事实”；没有时不给这个字段。
   */
  unmatched?: string[];
  /** 第 75 批第二轮评审 N3：所在段落的序号（按换行数，从 0 起）。界面每段只画一枚角标，汇总按段数（同段几处日期只算一段）。 */
  para: number;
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
/**
 * 第 75 批第三轮复核 R2：行内代码（反引号里）与文件名（“计算明细-截至2026-12-03.xlsx”）不是正文写的事实——
 * 不当具体内容（预览里行内代码也不画角标，原来汇总多算一段）。按原长度换成空格，位置不变。
 */
const NOT_PROSE = /`[^`\n]*`|[^\s`，。；、（）()]*\.(?:docx?|xlsx?|pdf|csv|md|txt|pptx?|zip)(?![A-Za-z])/gi;
const prose = (para: string) => para.replace(NOT_PROSE, (m) => " ".repeat(m.length));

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
/** 段落写的就是这条事实（第 75 批复评 P0）：事实原句的字二元组 ≥ 1/2 出现在段内，且至少一句 ≥ STRONG。 */
const PARA = 0.5;
/**
 * 第 75 批第四轮复核 P2-2：清单类短行（“7. 2026 年 6 月 1 日催款及 6 月 3 日妥投”）与事实原句整体不够像（< WEAK），
 * 但这一天只有一条事实的原句写过、且短行去掉日期金额后的字二元组至少这么多落在那条事实原句里——就挂上它。
 */
const LIST_BACK = 0.2;
/** 一处角标悬停里至多列几条事实（状态按全部相关事实算，不受这个上限影响）。 */
const MAX_FACTS = 6;

type Row = { fact_id: string; statement: string; status: string; occurred_on: string | null; quote: string | null; filename: string | null; decided_by: string | null; party: string | null; amount_yuan: number | null };

/** 文中写到的一项具体内容（第 75 批复评 P0）：完整日期、年月、月日、金额、期限与数量。at 为在原文中的位置。 */
export interface Specific {
  key: string;
  raw: string;
  kind: "date" | "ym" | "md" | "amount" | "qty";
  at: number;
  value: number;
}

const FULL_DATE = /(?<![\d.\-])(\d{4})\s*(?:年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日|-(\d{1,2})-(\d{1,2})(?![\d-])|\.(\d{1,2})\.(\d{1,2})(?![\d.]))/g;
const YEAR_MONTH = /(?<!\d)(\d{4})\s*年\s*(\d{1,2})\s*月(?!\s*\d)/g;
const MONTH_DAY = /(?<![\d年])(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;
const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?`;
const AMOUNT = new RegExp(String.raw`(?<![\d.,])${NUM}\s*(万)?\s*元`, "g");
const QTY = new RegExp(String.raw`(?<![\d.,])${NUM}\s*(个工作日|工作日|个月|小时|日|天|周|台|件|套|只|份|次|吨|箱|辆|%|％)`, "g");

/**
 * 一段文字里的具体内容（第 75 批复评 P0）：先认完整日期，再认年月、月日（已认作完整日期的部分不再算），然后金额，最后期限与数量。
 * 代号（〔…〕）里的不算；全角数字按半角。纯函数。
 */
export function specificsOf(text: string): Specific[] {
  let t = text.replace(TOKEN, (m) => " ".repeat(m.length)).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const out: Specific[] = [];
  const p2 = (v: string) => v.padStart(2, "0");
  const take = (re: RegExp, f: (m: RegExpMatchArray) => Omit<Specific, "raw" | "at"> | null) => {
    const ms = [...t.matchAll(re)];
    for (const m of ms) {
      const at = m.index ?? 0;
      const sp = f(m);
      if (!sp) continue;
      out.push({ ...sp, raw: text.slice(at, at + m[0].length), at });
      t = t.slice(0, at) + " ".repeat(m[0].length) + t.slice(at + m[0].length);
    }
  };
  const okMd = (mo: number, d: number) => mo >= 1 && mo <= 12 && d >= 1 && d <= 31;
  take(FULL_DATE, (m) => {
    const mo = Number(m[2] ?? m[4] ?? m[6]);
    const d = Number(m[3] ?? m[5] ?? m[7]);
    return okMd(mo, d) ? { key: `d:${m[1]}-${p2(String(mo))}-${p2(String(d))}`, kind: "date", value: 0 } : null;
  });
  take(YEAR_MONTH, (m) => (Number(m[2]) >= 1 && Number(m[2]) <= 12 ? { key: `ym:${m[1]}-${p2(m[2]!)}`, kind: "ym", value: 0 } : null));
  take(MONTH_DAY, (m) => (okMd(Number(m[1]), Number(m[2])) ? { key: `md:${p2(m[1]!)}-${p2(m[2]!)}`, kind: "md", value: 0 } : null));
  take(AMOUNT, (m) => {
    const v = Math.round(Number(`${m[1]!.replace(/,/g, "")}${m[2] ? `.${m[2]}` : ""}`) * (m[3] ? 10_000 : 1));
    return v > 0 ? { key: `a:${v}`, kind: "amount", value: v } : null;
  });
  take(QTY, (m) => {
    const n = Number(`${m[1]!.replace(/,/g, "")}${m[2] ? `.${m[2]}` : ""}`);
    const unit = ({ 天: "日", 工作日: "个工作日", "％": "%" } as Record<string, string>)[m[3]!] ?? m[3]!;
    return n > 0 ? { key: `q:${n}${unit}`, kind: "qty", value: n } : null;
  });
  return out.sort((a, b) => a.at - b.at);
}

/** 具体内容的比对键；完整日期另给出年月、月日两个键（“2026年5月”“5月15日”对得上 2026-05-15）。 */
function keysOf(specs: readonly Specific[]): Set<string> {
  const s = new Set<string>();
  for (const x of specs) {
    s.add(x.key);
    if (x.kind === "date") {
      s.add(`ym:${x.key.slice(2, 9)}`);
      s.add(`md:${x.key.slice(7)}`);
    }
  }
  return s;
}

type Hit = { raw: string; nth: number; at: number; end: number; facts: Row[] | null; anchor: boolean };

/**
 * 成果里的事实角标（按段落）。第 75 批复评 P0（否决 1：“段落角标只按日期挂事实”）重写：
 * - 日期仍是首选锚（规则同前：日期所在句写的就是这条事实）；
 * - 每段另按**本事项全部事实**（含没有日期的、日期不同的）算相关：事实原句 ≥ 1/2 出现在段内、且至少一句 ≥ 1/3，即“这段写的就是它”；
 * - 段内每一处具体内容（日期、年月、月日、金额、期限与数量）都要有已确认事实的原句（或事实行的日期、金额）对上：
 *   对不上的，先找写了它的事实（原句或出处原文里有、所在句写的是它）挂上；连这样的事实也没有（如由“验收后 30 日内”推算出的
 *   “2026年4月14日”），记进 unmatched、整段“未确认”，并挂上该句最像的事实作为可能的出处；
 * - 段内状态：相关事实全部已确认、且没有 unmatched，才是“已确认事实”；否则“未确认事实”。段内每一处角标给同一状态与同一组事实。
 * - 没有日期锚、但段落写的就是某条事实的（“合同第五条约定……由甲方所在地人民法院管辖”），取段内一小段全文唯一、
 *   不碰日期与法条引用的文字作锚（nth 恒为 1），界面照样按（写法，第几次）落到这一段。
 * 纯读，不存结论（事实状态变了角标跟着变）。不对上的日期那一处照样计数（第几次出现），与界面 lib/cite-scan.ts scanMarks 的编号一致。
 */
export function artifactFactMarks(db: KernelDb, matterId: string, text: string): FactMark[] {
  if (!text) return [];
  const rows = db.all<Row>(
    `SELECT f.fact_id, f.statement, f.status, f.occurred_on, f.quote, d.filename, f.party, f.amount_yuan, CASE f.status WHEN 'confirmed' THEN f.decided_by END AS decided_by
       FROM matter_facts f LEFT JOIN document_versions d ON d.document_version_id = f.document_version_id
      WHERE f.matter_id = ? AND f.status IN ('confirmed','proposed')
      ORDER BY CASE f.status WHEN 'confirmed' THEN 0 ELSE 1 END, f.seq`,
    [matterId],
  );
  if (rows.length === 0) return [];
  const info = new Map(
    rows.map((r) => {
      const cover = keysOf(specificsOf(r.statement));
      const stated = new Set(cover);
      if (r.occurred_on && DAY.test(r.occurred_on)) for (const k of [`d:${r.occurred_on}`, `ym:${r.occurred_on.slice(0, 7)}`, `md:${r.occurred_on.slice(5)}`]) cover.add(k);
      if (r.amount_yuan !== null && Number.isFinite(r.amount_yuan) && r.amount_yuan > 0) cover.add(`a:${Math.round(r.amount_yuan)}`);
      const explain = new Set([...cover, ...keysOf(specificsOf(r.quote ?? ""))]);
      return [r.fact_id, { grams: textGrams(r.statement), cover, explain, stated }] as const;
    }),
  );
  const g = (r: Row) => info.get(r.fact_id)!;
  const hits = dateHits(text, rows, g);

  const confirmed = rows.filter((r) => r.status === "confirmed");
  const out: FactMark[] = [];
  const byPos = new Map<FactMark, number>();
  let hi = 0;
  let paras = 0;
  let pi = -1;
  for (let ps = 0; ps < text.length && out.length < 500; ) {
    pi++;
    let pe = text.indexOf("\n", ps);
    if (pe < 0) pe = text.length;
    const pHits: Hit[] = [];
    while (hi < hits.length && hits[hi]!.at < pe) pHits.push(hits[hi++]!);
    const para = text.slice(ps, pe);
    const p0 = ps;
    ps = pe + 1;
    if (!/\p{Script=Han}/u.test(para)) continue;
    const anchored: Row[] = [];
    for (const h of pHits) for (const f of h.facts ?? []) if (!anchored.includes(f)) anchored.push(f);
    const sents = sentencesOf(para);
    const related = [...anchored];
    // 段落写的就是它（含没有日期的、日期不同的事实）；超长成果只看前 3,000 段
    if (para.length <= 4_000 && ++paras <= 3_000) {
      const pGrams = textGrams(para);
      for (const r of rows) {
        if (related.includes(r) || g(r).grams.size < 4) continue;
        if (factOverlap(g(r).grams, pGrams) >= PARA && sents.some((s) => factOverlap(g(r).grams, s.grams) >= STRONG)) related.push(r);
      }
    }
    // 第 75 批第二轮评审 N1：段落与哪条事实都不是“写的就是它”（没有日期锚、重合度不到 PARA），但写了具体内容——
    // 推算出的日期（“异议期于2026年3月30日届满”）、算出的金额（诉讼请求、“合计335,450.00元”）——原来整段跳过、没有角标，
    // 律师会以为“这段不涉及事实”。现在这类段落（loose）照样逐处核对，规则比“写的就是它”的段落更严：
    // - 每一处挂上写了它的事实（原句或出处原文里有；1,000 元以上的金额不要求句子相像，日期、期限、数量要求该句与事实重合 ≥ WEAK——
    //   同日写别的事的句子不挂，规则同日期锚），
    //   挂上的事实里有未确认的，整段就是“未确认事实”——确认的事实越多只会越接近“已确认”，不会出现确认之后角标反而消失；
    // - 没有事实写过的，记进 unmatched，挂上该句最像的事实（≥ WEAK）作为可能的出处；
    // - 一条可挂的事实都没有时，只有“算出来的金额”（不是整万的 1,000 元以上金额，如“合计334,950.00元”）才单独标“未确认事实”；
    //   落款日期、附件份数、法条里的数额门槛不标。法条施行日期（“…起施行”）两类段落都不当作具体内容。
    const loose = related.length === 0;
    const specs = specificsOf(prose(para)).filter((sp) => !((sp.kind === "date" || sp.kind === "ym") && NORM_DATE_AFTER.test(para.slice(sp.at + sp.raw.length, sp.at + sp.raw.length + 8))));
    if (loose && specs.length === 0) continue;
    // 段内每一处具体内容都要有已确认事实对上
    const unmatched: string[] = [];
    const unmatchedAt: Specific[] = [];
    let computed = false;
    for (const sp of specs) {
      const wide = sp.kind !== "qty" && !(sp.kind === "amount" && sp.value < 1_000);
      const sg = (sents.find((s) => sp.at >= s.from && sp.at < s.to) ?? sents[0])?.grams ?? new Set<string>();
      const by = (r: Row) => factOverlap(g(r).grams, sg);
      if (loose) {
        const sum = sp.kind === "amount" && sp.value >= 1_000;
        // 第 75 批第四轮复核 P2-2 / P2-3：清单短行点名的是某条事实（这一天只有它的原句写过、短行的字落在它原句里）——挂上它：
        // 悬停列出它，状态随它的确认而变（未确认时是“未确认事实”，确认后是“已确认事实”，不会确认之后角标消失）。
        // 先于“同日的已确认事实覆盖”判断：清单第 1 条“2026 年 3 月 1 日合同订立及设备数量、价款”写的是未确认的签约事实，
        // 不能因为已确认的付款期限、异议期条款也发生在这一天就不标
        if (sp.kind === "date") {
          const stated = rows.filter((r) => g(r).stated.has(sp.key));
          const sent = sents.find((s) => sp.at >= s.from && sp.at < s.to);
          if (stated.length === 1 && sent) {
            const chars = [...para.slice(sent.from, sent.to)];
            for (const x of specs) if (x.at < sent.to && x.at + x.raw.length > sent.from) for (let i = Math.max(x.at, sent.from); i < Math.min(x.at + x.raw.length, sent.to); i++) chars[i - sent.from] = " ";
            const words = [...textGrams(chars.join(""))].filter((t) => /^\p{Script=Han}{2}$/u.test(t));
            const back = words.length ? words.filter((t) => g(stated[0]!).grams.has(t)).length / words.length : 0;
            if (back >= LIST_BACK) {
              if (!related.includes(stated[0]!)) related.push(stated[0]!);
              continue;
            }
          }
        }
        const speak = rows.filter((r) => g(r).explain.has(sp.key) && (sum || related.includes(r) || by(r) >= WEAK)).sort((a, b) => by(b) - by(a));
        const top = speak[0];
        if (top) {
          if (!related.includes(top)) related.push(top);
          // 已确认事实的原句（或事实行的日期、金额）写明了它：这一处对上；只在出处原文里、或只有未确认的事实写了它：整段随所挂事实为“未确认”
          if (speak.some((r) => r.status === "confirmed" && g(r).cover.has(sp.key)) || top.status !== "confirmed") continue;
        }
        if (!unmatched.includes(sp.raw.trim())) unmatched.push(sp.raw.trim());
        unmatchedAt.push(sp);
        if (!top) {
          const source = rows.map((r) => ({ r, s: by(r) })).filter((x) => x.s >= WEAK).sort((a, b) => b.s - a.s)[0]?.r;
          if (source && !related.includes(source)) related.push(source);
          if (sum && sp.value % 10_000 !== 0) computed = true;
          // 第 75 批第三轮复核 R1：完整日期在有实际内容的一行里，没有挂上任何事实、也没有哪条已确认事实写过这一天
          // （推算的时效届满日“2029年4月16日”、只出现在未确认事实里的“2026年6月1日”），同样单独标“未确认事实”。
          // 已确认事实写过这一天的不标（D-332：同日写别的事的句子不挂）；落款、只有日期的行、具状人 / 申请人等署名行不标
          if (sp.kind === "date" && !confirmed.some((r) => g(r).cover.has(sp.key)) && substantive(para, specs)) computed = true;
        }
        continue;
      }
      if ((wide ? confirmed : related.filter((r) => r.status === "confirmed")).some((r) => g(r).cover.has(sp.key))) continue;
      const explainers = rows
        .filter((r) => g(r).explain.has(sp.key) && (related.includes(r) || factOverlap(g(r).grams, sg) >= WEAK))
        .sort((a, b) => factOverlap(g(b).grams, sg) - factOverlap(g(a).grams, sg));
      const byConfirmed = explainers.find((r) => r.status === "confirmed" && g(r).cover.has(sp.key));
      const byProposed = explainers.find((r) => r.status !== "confirmed");
      const pick = byConfirmed ?? byProposed;
      if (pick) {
        if (!related.includes(pick)) related.push(pick);
        continue;
      }
      if (!unmatched.includes(sp.raw.trim())) unmatched.push(sp.raw.trim());
      unmatchedAt.push(sp);
      // 可能的出处：出处原文里写了它的已确认事实，或该句最像的事实
      const source =
        explainers[0] ??
        rows
          .map((r) => ({ r, s: factOverlap(g(r).grams, sg) }))
          .filter((x) => x.s >= WEAK)
          .sort((a, b) => b.s - a.s)[0]?.r;
      if (source && !related.includes(source)) related.push(source);
    }
    if (related.length === 0 && !computed) continue;
    const status: FactMark["status"] = unmatched.length === 0 && related.every((r) => r.status === "confirmed") ? "confirmed" : "proposed";
    const listed = related.length > MAX_FACTS ? [...related.filter((r) => r.status !== "confirmed"), ...related.filter((r) => r.status === "confirmed")].slice(0, MAX_FACTS) : related;
    const facts = listed.map((f) => ({ fact_id: f.fact_id, statement: f.statement, status: f.status as "confirmed" | "proposed", filename: f.filename, quote: f.quote, decided_by: f.decided_by ?? null }));
    const mark = (raw: string, nth: number): FactMark => ({ raw, nth, status, facts, ...(unmatched.length > 0 ? { unmatched: unmatched.slice(0, 4) } : {}), para: pi });
    const marked = pHits.filter((h) => h.facts);
    if (marked.length > 0) for (const h of marked) out.push(mark(h.raw, h.nth));
    else {
      const free = pHits.find((h) => h.anchor);
      if (free) out.push(mark(free.raw, free.nth));
      else {
        // 第 75 批第三轮复核 R1 / R9：段里有对不上的具体内容时，锚就落在它本身（下划线标在“2026年3月30日”“300,000.00元”上，
        // 不再落在一截截断的文字上）；短行（凑不出 6 个连续汉字的文字锚）也因此有角标。第几次出现在最后统一按界面的扫描规则数。
        const sp = unmatchedAt.find((x) => x.raw.trim().length >= 4);
        const w = sp ? null : textAnchor(text, para, sents, related[0] ? g(related[0]).grams : new Set<string>());
        if (w) out.push(mark(w, 1));
        else {
          const at = sp ?? specs.find((x) => x.raw.trim().length >= 4);
          if (at) {
            const raw = at.raw.trim();
            const abs = p0 + at.at + at.raw.indexOf(raw);
            if (text.startsWith(raw, abs)) {
              const m = mark(raw, 0);
              byPos.set(m, abs);
              out.push(m);
            }
          }
        }
      }
    }
  }
  // 落在具体内容上的锚：按界面的扫描规则（lib/cite-scan.ts scanMarks：最早出现、同位置最长写法优先、从左到右不重叠，全部角标写法一起数）
  // 算第几次出现；被更长的写法吞掉的（极少见）不出这一枚
  if (byPos.size > 0) {
    const raws = [...new Set(out.map((m) => m.raw))].sort((a, b) => b.length - a.length);
    const nthAt = new Map<string, number>();
    const seen = new Map<string, number>();
    for (let from = 0; ; ) {
      let at = -1;
      let hit = "";
      for (const r of raws) {
        const i = text.indexOf(r, from);
        if (i >= 0 && (at < 0 || i < at)) [at, hit] = [i, r];
      }
      if (at < 0) break;
      const n = (seen.get(hit) ?? 0) + 1;
      seen.set(hit, n);
      nthAt.set(`${at}:${hit}`, n);
      from = at + hit.length;
    }
    for (const [m, abs] of byPos) m.nth = nthAt.get(`${abs}:${m.raw}`) ?? 0;
  }
  return out.filter((m) => m.nth > 0).slice(0, 500);
}

/** 文中所有事实日期出现的位置（规则见文件头）：对上的带上事实；对不上的也计数（nth 与界面一致）。 */
function dateHits(text: string, rows: readonly Row[], g: (r: Row) => { grams: Set<string> }): Hit[] {
  const byDay = new Map<string, Row[]>();
  for (const r of rows) if (r.occurred_on && DAY.test(r.occurred_on)) byDay.set(r.occurred_on, [...(byDay.get(r.occurred_on) ?? []), r]);
  if (byDay.size === 0) return [];
  // 编号与界面一致（复核 Q3-04）：界面（apps/desktop/src/lib/cite-scan.ts scanMarks）按“最早出现、同位置最长写法优先、从左到右不重叠”
  // 逐处数第几次出现——这里用同一规则扫全文；对不上的那一处照样计数，只是不加角标
  const raws = [...new Set([...byDay.keys()].flatMap((day) => dateForms(day)))].sort((a, b) => b.length - a.length);
  const dayOf = new Map([...byDay.keys()].flatMap((day) => dateForms(day).map((f) => [f, day] as const)));
  const seen = new Map<string, number>();
  const out: Hit[] = [];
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
        const score = factOverlap(g(f).grams, sGrams);
        const named = (!!f.party && f.party.trim().length > 0 && sentence.includes(f.party.trim())) || amountForms(f.amount_yuan).some((a) => sentence.includes(a));
        const ok = score >= STRONG || (candidates.length === 1 && score > 0) || (named && score >= WEAK);
        return { f, score, ok };
      })
      .filter((x) => x.ok)
      .sort((a, b) => b.score - a.score);
    if (scored.length === 0) {
      out.push({ raw: hit, nth, at, end, facts: null, anchor: true });
      continue;
    }
    // 最像的一条；与它分数相同的并列（取较弱状态，宁可说“未确认”）
    const best = scored.filter((x) => Math.abs(x.score - scored[0]!.score) < 1e-9).map((x) => x.f);
    // 同段同日的其他事实：段里写得很清楚的一并挂上
    if (candidates.length > best.length) {
      const pGrams = textGrams(paragraphAround(text, at, end));
      for (const f of candidates) if (!best.includes(f) && factOverlap(g(f).grams, pGrams) >= PARA) best.push(f);
    }
    out.push({ raw: hit, nth, at, end, facts: best, anchor: true });
  }
  return out;
}

/** 这一行除了具体内容之外还写了事（至少 4 个汉字），且不是落款、署名行（第 75 批第三轮复核 R1）。 */
const SIGN_LINE = /^[\s\-*>#\d.、)）]*(?:具状人|起诉人|申请人|被申请人|答辩人|上诉人|被上诉人|代理人|委托诉讼代理人|落款|日期|此致|签发)/;
function substantive(para: string, specs: readonly Specific[]): boolean {
  if (SIGN_LINE.test(para)) return false;
  let rest = para;
  for (const sp of specs) rest = rest.replace(sp.raw, " ");
  return (rest.match(/\p{Script=Han}/gu) ?? []).filter((c) => !/[年月日元至起止及和与的为于]/.test(c)).length >= 4;
}

/** 段内各句（句号、分号、问叹号、制表符为界）及其在段内的位置。 */
export function sentencesOf(para: string): { from: number; to: number; grams: Set<string> }[] {
  const out: { from: number; to: number; grams: Set<string> }[] = [];
  let s = 0;
  for (let i = 0; i <= para.length; i++) {
    if (i === para.length || SENT_END.test(para[i]!)) {
      if (i > s) out.push({ from: s, to: i + 1, grams: textGrams(para.slice(s, i)) });
      s = i + 1;
    }
  }
  return out;
}

/** 文字锚里不用的字：日期、条款编号用字（免得与日期、法条引用的写法重叠）。 */
const ANCHOR_SKIP = /[第条款项年月日号]/;
const ANCHOR_LEN = 8;

/**
 * 没有日期的段落取一小段文字作锚：只用汉字（不含条款、日期用字），避开代号与法条引用，全文只出现一次。
 * 先在与这条事实最像的一句里找，再看段内其余各句；找不到返回 null（这一段不加角标）。
 */
export function textAnchor(text: string, para: string, sents: readonly { from: number; to: number; grams: Set<string> }[], grams: Set<string>): string | null {
  const masked = [...para];
  const blank = (a: number, n: number) => {
    for (let i = a; i < a + n && i < masked.length; i++) masked[i] = "\u0000";
  };
  for (const m of para.matchAll(TOKEN)) blank(m.index ?? 0, m[0].length);
  try {
    for (const c of extractCitations(para)) blank(c.offset, c.raw.length);
  } catch {
    return null;
  }
  const order = [...sents].sort((a, b) => factOverlap(grams, b.grams) - factOverlap(grams, a.grams));
  for (const s of order) {
    let run = "";
    const runs: string[] = [];
    for (let i = s.from; i <= Math.min(s.to, masked.length); i++) {
      const ch = masked[i];
      if (ch !== undefined && /\p{Script=Han}/u.test(ch) && !ANCHOR_SKIP.test(ch)) run += ch;
      else {
        // 被日期条款用字截断的（“支付货|款”）后面还是汉字，不作锚——挂上去就是词中间
        if (run.length >= 6 && !(ch !== undefined && /\p{Script=Han}/u.test(ch))) runs.push(run);
        run = "";
      }
    }
    // 锚只取一段汉字的**结尾**（后面紧跟标点、数字或日期条款用字）：角标挂在锚后，取中间会把词拆开——
    // 第 77 批起诉状实测“支付货^已确认^款”“因合同引起或与合^已确认^同有关的争议”。从 8 字起往前加长，取全文唯一的最短一段。
    for (const r of runs) {
      for (let len = Math.min(ANCHOR_LEN, r.length); len <= r.length; len++) {
        const w = r.slice(r.length - len);
        const first = text.indexOf(w);
        if (first >= 0 && text.indexOf(w, first + 1) < 0) return w;
      }
    }
  }
  return null;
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

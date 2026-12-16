/**
 * 复核人读错材料里的表（V55 第 28 轮真实任务：工资台账某月休息日加班 8 小时，复核人看串了一格、说是 0 小时，
 * 逐月相加少 8 小时，据此定了一条“必须改”，把本来写对的核对清单改成了自疑台账）。
 *
 * 复核人说“材料记载某年某月某项是多少”“某项逐月相加是多少”的，由程序回到材料的表里核：表里不是这个数，这条意见就不交回修改，
 * 写进《独立复核意见》末尾请律师知道。只核说得清是哪个月、哪一列的；认不准的一律不管。纯函数。
 */
import type { ReviewFinding } from "./independent-review.ts";

interface Table {
  filename: string;
  head: string[];
  rows: string[][];
}

const grams = (t: string): Set<string> => {
  const s = t.replace(/[^一-龥]/g, "");
  const out = new Set<string>();
  for (let i = 0; i + 2 <= s.length; i++) out.add(s.slice(i, i + 2));
  return out;
};
const num = (t: string | undefined): number | null => {
  const s = (t ?? "").replace(/[,，\s]/g, "");
  return /^-?\d+(?:\.\d+)?$/.test(s) ? Number(s) : null;
};
const monthOf = (t: string | undefined): string | null => {
  const m = /^(20\d{2})(?:-|\.|\/|年)(\d{1,2})月?$/.exec((t ?? "").trim());
  return m ? `${m[1]}-${m[2]!.padStart(2, "0")}` : null;
};

/** 材料文字里的表：“[行3]\t2024-10\t18000…”，只取第一列是月份的。 */
export function monthlyTables(materials: readonly { filename: string; text: string }[]): Table[] {
  const out: Table[] = [];
  for (const m of materials) {
    let head: string[] | null = null;
    let cur: Table | null = null;
    for (const line of m.text.split("\n")) {
      const cells = /^\[行\d+\]\t/.test(line) ? line.split("\t").slice(1) : null;
      if (!cells) {
        head = cur = null;
        continue;
      }
      if (!monthOf(cells[0])) {
        head = cells;
        cur = null;
        continue;
      }
      if (!cur && head) out.push((cur = { filename: m.filename, head, rows: [] }));
      cur?.rows.push(cells);
    }
  }
  return out.filter((t) => t.rows.length >= 3);
}

/** 这几个字说的是哪一列：与表头共有的字对最多、且明显多于第二名的；认不准返回 null。 */
function columnOf(t: Table, words: string): number | null {
  const w = grams(words);
  const score = t.head.map((h, i) => ({ i, n: i === 0 ? 0 : [...grams(h)].filter((g) => w.has(g)).length })).sort((a, b) => b.n - a.n);
  return (score[0]?.n ?? 0) >= 3 && score[0]!.n >= (score[1]?.n ?? 0) + 2 ? score[0]!.i : null;
}

/** 说的是成果里写的数（写错了、应当是多少），不是材料里记的数。 */
const ABOUT_DRAFT = /(?:正文|清单|目录|文书|答辩书|答辩状|成果|附表|计算表|误|错)[^，。；]{0,14}(?:写|列|载|记|称|为)|写成|写作|填成|应为|应当为|而非|改为/;

/** 说的是一段期间（几个月合计），不是某一个月。 */
const SPAN = /至\s*(?:20\d{2}|\d{1,2}月)|个月|月\s*(?:—|～|~|-)|合计[^。；]{0,6}20\d{2}/;

/** 一条意见读错了哪里；没读错、认不准的返回 null。 */
export function misreadOf(f: Pick<ReviewFinding, "problem" | "basis">, tables: readonly Table[]): string | null {
  for (const text of [f.problem, f.basis])
    for (const sentence of text.split(/[。；;\n]/)) {
      let month: string | null = null;
      for (const part of sentence.split(/[，,、](?!\d{3})/)) {
        const m = /(20\d{2})(?:年|-)(\d{1,2})(?:月|(?!\d))/.exec(part);
        if (m) month = `${m[1]}-${m[2]!.padStart(2, "0")}`;
        if (ABOUT_DRAFT.test(part) || SPAN.test(part)) continue;
        for (const x of part.matchAll(/([^\d]{4,24}?)(\d[\d,]*(?:\.\d+)?)\s*(?:小时|元|天|日(?!期))/g)) {
          const said = num(x[2]);
          if (said === null) continue;
          for (const t of tables) {
            const row = month ? t.rows.find((r) => monthOf(r[0]) === month) : undefined;
            const c = columnOf(t, x[1]!);
            if (!row || c === null) continue;
            const real = num(row[c]);
            if (real !== null && Math.abs(real - said) >= 0.005) return `《${t.filename}》${month} 的“${t.head[c]!.slice(0, 24)}”是 ${real}，不是 ${said}`;
          }
        }
      }
      // “……逐月相加为 136 小时”：同一句里点到的那一列，合计不是这个数，而意见里另有一个数正好是合计
      const sum = /(?:逐月|各月|全期)[^。；]{0,10}(?:相加|合计|加总|累计)[^\d。；]{0,6}(\d[\d,]*(?:\.\d+)?)/.exec(sentence);
      const said = num(sum?.[1]);
      if (!sum || said === null) continue;
      for (const t of tables) {
        const totals = t.head.map((_, c) => Math.round(t.rows.reduce((n, r) => n + (num(r[c]) ?? 0), 0) * 100) / 100);
        if (totals.includes(said)) continue;
        const c = columnOf(t, sentence.slice(0, sum.index));
        const all = new Set([...`${f.problem}${f.basis}`.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((x) => num(x[0])));
        if (c !== null && all.has(totals[c]!)) return `《${t.filename}》“${t.head[c]!.slice(0, 24)}”逐月相加是 ${totals[c]}，不是 ${said}`;
      }
    }
  return null;
}

/** 把读错表的意见挑出来：kept 照常交回，misread 写进复核意见末尾。 */
export function dropMisread(findings: readonly ReviewFinding[], materials: readonly { filename: string; text: string }[]): { kept: ReviewFinding[]; misread: string[] } {
  const tables = monthlyTables(materials);
  if (tables.length === 0) return { kept: [...findings], misread: [] };
  const misread: string[] = [];
  const kept = findings.filter((f) => {
    const why = misreadOf(f, tables);
    if (why) misread.push(`${f.where}：${f.problem.slice(0, 160)}（系统回到表里核过：${why}）`);
    return !why;
  });
  return { kept, misread };
}

const CONFLICT = /不一致|矛盾|冲突|打架|对不上|不统一|两种(?:口径|说法)/;
/**
 * 同一套成果里两处说法打架，复核人却只记“建议改”：建议不自动改，矛盾就留在成果里（第 28 轮尽调报告：条款表写诉讼共管按 100%，
 * 同一节又写比例待客户决定，复核指出了、成果没改）。两处原句都能在成果里找到的，升为必须改。涉及律师决定的不动。
 */
export function raiseSelfConflict(findings: readonly ReviewFinding[], docs: readonly string[], lawyerMark: string): ReviewFinding[] {
  const flat = docs.map((d) => d.replace(/\s/g, ""));
  return findings.map((f) => {
    if (f.must || (f.level && f.level !== "should") || !CONFLICT.test(f.problem) || `${f.where}${f.problem}`.includes(lawyerMark)) return f;
    const quotes = new Set([...`${f.problem}${f.basis}`.matchAll(/“([^”]{8,160})”/g)].map((m) => m[1]!.replace(/\s|[。；，]$/g, "")));
    const found = [...quotes].filter((q) => flat.some((d) => d.includes(q)));
    // 同一句话的长短两种引法只算一处
    const places = found.filter((q) => !found.some((o) => o !== q && o.includes(q)));
    return places.length >= 2 ? { ...f, must: true, level: "must" as const } : f;
  });
}

/** 给复核人看的表：空格子写成“—”，免得数错列。只动“[行N]”开头的行。 */
export const fillBlanks = (text: string): string => text.replace(/^\[行\d+\]\t.*$/gm, (l) => l.replace(/\t(?=\t|$)/g, "\t—"));

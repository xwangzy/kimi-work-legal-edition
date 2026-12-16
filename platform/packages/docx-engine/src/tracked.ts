/**
 * 段落投影与逐处取舍（V55 B1a/B1b；04 方案 §5.1、06 规格 §5.2）。
 *
 * 版本文件（带原生修订与批注的 Word）是真相；这里把它投影成“一段一块、一处一条”的结构，供成果页显示、点段说意见、逐处接受或拒绝、
 * 段内直接改字使用。投影只读文件，随时可以重建，不存任何文件里没有的东西（主张对应另存，见内核 block_issue_refs）。
 *
 * - “一处”：同一段里连续的一组增删（同一作者）算一处；整段新增、整段删除、整行新增或删除各算一处。
 * - 取舍按元素做定点字符串手术，其余字节不动；格式修订（w:rPrChange 等）不算“一处”，只给计数。
 * - 段内改字写成本人署名的原生修订；同一人在同一段先后改几次，只留“原文 → 现在”的一组修订，不堆叠。
 */
import { DomainError, sha256Hex } from "@zr-legal/domain";
import { readZipEntries, writeZip } from "./zip.ts";
import { childElements, enclosingElement, escapeXml, findElement, mapParagraphs, paragraphCells, removeElements, unescapeXml, type CellPosition, type ParagraphMap } from "./textmap.ts";
import { acceptedNumberingXml, paragraphListLabels } from "./numbering.ts";
import { applyRevisionsToDocx, assertWellFormed, changeHunks, markParagraphDeleted } from "./revise.ts";
import { mergeDeletedParagraphMarks, removeDeletedRows } from "./sanitize.ts";
import { keepHouseMark } from "./house-style.ts";
import type { RevisionOp } from "./revision-ops.ts";

/** 投影规则版本：切段、分节、“一处”的算法改变时加一；段落↔主张的对应记录带着它（04 §9.2 C4）。 */
export const BLOCK_RULE_VERSION = 1;

export type BlockKind = "title" | "h1" | "h2" | "h3" | "p" | "cell";

export interface BlockSpan {
  t: string;
  b?: true;
  i?: true;
  u?: true;
  /** 属于哪一处修改（未处理的） */
  c?: string;
  k?: "ins" | "del";
}

export type ChangeKind = "edit" | "insert_block" | "delete_block" | "insert_row" | "delete_row" | "split";

export interface BlockChange {
  id: string;
  kind: ChangeKind;
  author: string;
  date: string | null;
  before: string;
  after: string;
  /** 写这处修改时附的理由（同一作者、套在这处文字上的批注）。 */
  comment?: string;
  comment_id?: number;
}

export interface BlockView {
  index: number;
  kind: BlockKind;
  /** 现在看到的文字（全部修改接受后） */
  text: string;
  /** 全部未处理修改拒绝后的文字 */
  base: string;
  label: string | null;
  align?: "center" | "right" | "justify";
  indent?: true;
  /** 第几节（从 0 起；第一个一级标题之前的是 0） */
  section: number;
  cell: CellPosition | null;
  spans: BlockSpan[];
  changes: BlockChange[];
  comments: number[];
}

export interface DocComment {
  id: number;
  author: string;
  date: string | null;
  text: string;
  /** 落在哪一段、套住的文字 */
  block: number | null;
  quote: string;
  resolved: boolean;
}

export interface DocProjection {
  rule: number;
  blocks: BlockView[];
  sections: { index: number; title: string; from: number; to: number }[];
  comments: DocComment[];
  /** 格式修订处数（不算“一处”，随文件保留） */
  format_changes: number;
}

type ElType = "ins" | "del" | "moveFrom" | "moveTo";
interface TrackedEl {
  type: ElType;
  start: number;
  /** 标签结束位置 */
  openEnd: number;
  self: boolean;
  where: "run" | "mark" | "row";
  author: string;
  date: string | null;
  id: string;
}

const attrOf = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]!) : null;
};

/** 一份部件里的全部修订元素（按出现次序）。 */
function trackedElements(xml: string): TrackedEl[] {
  const out: TrackedEl[] = [];
  for (const m of xml.matchAll(/<w:(ins|del|moveFrom|moveTo)\b([^>]*?)(\/?)>/g)) {
    const self = m[3] === "/";
    let where: TrackedEl["where"] = "run";
    if (self) {
      const before = xml.slice(Math.max(0, m.index! - 4000), m.index!);
      const tr = before.lastIndexOf("<w:trPr");
      const trEnd = before.lastIndexOf("</w:trPr>");
      where = tr > trEnd ? "row" : "mark";
    }
    out.push({ type: m[1] as ElType, start: m.index!, openEnd: m.index! + m[0].length, self, where, author: attrOf(m[0], "author") ?? "", date: attrOf(m[0], "date"), id: attrOf(m[0], "id") ?? "" });
  }
  return out;
}

interface RawChange extends BlockChange {
  /** 涉及的元素在部件里的起点 */
  els: number[];
  paragraph: number;
}

function commentsOf(files: Map<string, Buffer>): Map<number, { author: string; date: string | null; text: string; paraId: string | null }> {
  const xml = files.get("word/comments.xml")?.toString("utf8");
  const out = new Map<number, { author: string; date: string | null; text: string; paraId: string | null }>();
  if (!xml) return out;
  for (const m of xml.matchAll(/<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g)) {
    const id = Number(attrOf(`<x ${m[1]}>`, "id"));
    if (!Number.isInteger(id)) continue;
    const text = mapParagraphs(m[2]!).map((p) => p.text).join("\n").trim();
    const paraIds = [...m[2]!.matchAll(/w14:paraId="([0-9A-Fa-f]+)"/g)].map((x) => x[1]!.toUpperCase());
    out.set(id, { author: attrOf(`<x ${m[1]}>`, "author") ?? "", date: attrOf(`<x ${m[1]}>`, "date"), text, paraId: paraIds.at(-1) ?? null });
  }
  return out;
}

function resolvedParaIds(files: Map<string, Buffer>): Set<string> {
  const xml = files.get("word/commentsExtended.xml")?.toString("utf8") ?? "";
  const out = new Set<string>();
  for (const m of xml.matchAll(/<w15:commentEx\b[^>]*>/g)) {
    const id = /w15:paraId="([0-9A-Fa-f]+)"/.exec(m[0])?.[1];
    if (id && /w15:done="(?:1|true)"/.test(m[0])) out.add(id.toUpperCase());
  }
  return out;
}

const KIND_BY_STYLE: [RegExp, BlockKind][] = [
  [/^(KwlTitle|Title)$/i, "title"],
  [/^(KwlHeading1|Heading1|1)$/i, "h1"],
  [/^(KwlHeading2|Heading2|2)$/i, "h2"],
  [/^(KwlHeading3|Heading3|3)$/i, "h3"],
];

/** 外来文件（没有标题样式）里按文字认大节：“一、……”“第三条 ……”“第二部分 ……”，且整段不超过 40 字。 */
const SECTION_TEXT = /^(?:[一二三四五六七八九十]{1,3}、|第[一二三四五六七八九十百零〇\d]{1,5}(?:条|章|节|部分)(?:\s|　|[^，。；的]{0,30}$))/;

/** 样式编号 → 样式名（中文版 Word 的标题样式编号是“1”“2”，名字才是 heading 1）。 */
function styleKinds(stylesXml: string | null): Map<string, BlockKind> {
  const out = new Map<string, BlockKind>();
  if (!stylesXml) return out;
  for (const m of stylesXml.matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>((?:(?!<w:style\b)[\s\S])*?)<\/w:style>/g)) {
    const name = (/<w:name w:val="([^"]+)"/.exec(m[2]!)?.[1] ?? "").toLowerCase();
    const k: BlockKind | null = name === "title" ? "title" : name === "heading 1" ? "h1" : name === "heading 2" ? "h2" : name === "heading 3" ? "h3" : null;
    if (k) out.set(m[1]!, k);
  }
  return out;
}

function paragraphProps(pXml: string): string {
  const open = /^<w:p\b[^>]*>/.exec(pXml)?.[0] ?? "";
  const e = findElement(pXml, "w:pPr", open.length);
  return e && /^\s*$/.test(pXml.slice(open.length, e.start)) ? pXml.slice(e.start, e.end) : "";
}

/** 段落里每个修订元素的区间栈：给一个 run 的位置，返回包着它的修订元素（由外到内）。 */
function enclosing(els: (TrackedEl & { end: number })[], at: number): (TrackedEl & { end: number })[] {
  return els.filter((e) => !e.self && e.start < at && e.end > at);
}

function elementEnd(xml: string, el: TrackedEl): number {
  if (el.self) return el.openEnd;
  const e = findElement(xml, `w:${el.type}`, el.start);
  return e ? e.end : el.openEnd;
}

/** 列出一个部件里逐处的修改（按段落）。 */
function rawChanges(xml: string, paras: readonly ParagraphMap[]): { changes: RawChange[]; owner: Map<number, string> } {
  const els = trackedElements(xml).map((e) => ({ ...e, end: elementEnd(xml, e) }));
  const changes: RawChange[] = [];
  /** 段内每个文字片段（按 xmlStart）属于哪一处 */
  const owner = new Map<number, string>();
  const used = new Map<string, number>();
  const idOf = (p: number, wid: string): string => {
    const base = `c${p}-${wid || "x"}`;
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return n === 0 ? base : `${base}.${n}`;
  };
  // 整行的增删：行标记在 trPr 里，先按行归拢
  const rowSpans = els
    .filter((e) => e.where === "row")
    .map((e) => ({ mark: e, tr: enclosingElement(xml, "tr", e.start, "inner") }))
    .flatMap((x) => (x.tr ? [{ mark: x.mark, start: x.tr.start, end: x.tr.end }] : []));
  const rowOf = new Map<number, RawChange>();
  let ei = 0;
  for (const p of paras) {
    while (ei < els.length && els[ei]!.start < p.xmlStart) ei++;
    const mine: (TrackedEl & { end: number })[] = [];
    for (let k = ei; k < els.length && els[k]!.start < p.xmlEnd; k++) mine.push(els[k]!);
    const row = rowSpans.findLast((r) => r.start < p.xmlStart && r.end > p.xmlStart)?.mark;
    const mark = mine.find((e) => e.where === "mark" && (e.type === "ins" || e.type === "del"));
    const visible = p.segments.filter((s) => !s.deleted);
    const allInserted = visible.length > 0 && visible.every((s) => s.inserted);
    const anyOriginal = p.segments.some((s) => !s.inserted);
    let cur: RawChange | null = null;
    const local: RawChange[] = [];
    let prevKey = "";
    for (const s of p.segments) {
      const stack = enclosing(mine, s.runXmlStart + 1);
      const inner = stack.at(-1);
      if (!inner) {
        cur = null;
        prevKey = "";
        continue;
      }
      const key = `${inner.author}`;
      if (!cur || key !== prevKey) {
        cur = { id: idOf(p.index, inner.id), kind: "edit", author: inner.author, date: inner.date, before: "", after: "", els: [], paragraph: p.index };
        prevKey = key;
        local.push(cur);
      }
      if (!cur.els.includes(inner.start)) cur.els.push(inner.start);
      if (s.deleted) cur.before += s.text;
      else cur.after += s.text;
      owner.set(s.xmlStart, cur.id);
    }
    if (row) {
      // 整行：同一行各格的内容归到一处
      const exist: RawChange = rowOf.get(row.start) ?? { id: idOf(p.index, row.id), kind: row.type === "ins" ? "insert_row" : "delete_row", author: row.author, date: row.date, before: "", after: "", els: [row.start], paragraph: p.index };
      if (!rowOf.has(row.start)) {
        rowOf.set(row.start, exist);
        changes.push(exist);
      }
      const keep: RawChange[] = [];
      for (const c of local) {
        if (c.author !== row.author) {
          keep.push(c);
          continue;
        }
        exist.before += (exist.before && c.before ? "｜" : "") + c.before;
        exist.after += (exist.after && c.after ? "｜" : "") + c.after;
        exist.els.push(...c.els);
        for (const [k, v] of owner) if (v === c.id) owner.set(k, exist.id);
      }
      if (mark && mark.author === row.author) exist.els.push(mark.start);
      changes.push(...keep);
      continue;
    }
    if (mark) {
      const whole = mark.type === "ins" ? allInserted && !anyOriginal : visible.length === 0;
      const same = local.filter((c) => c.author === mark.author);
      if (whole && same.length > 0 && same.length === local.length) {
        const c: RawChange = { id: same[0]!.id, kind: mark.type === "ins" ? "insert_block" : "delete_block", author: mark.author, date: mark.date, before: same.map((x) => x.before).join(""), after: same.map((x) => x.after).join(""), els: [...same.flatMap((x) => x.els), mark.start], paragraph: p.index };
        for (const [k, v] of owner) if (same.some((x) => x.id === v)) owner.set(k, c.id);
        changes.push(c);
        continue;
      }
      if (p.segments.length === 0) {
        changes.push({ id: idOf(p.index, mark.id), kind: mark.type === "ins" ? "insert_block" : "delete_block", author: mark.author, date: mark.date, before: "", after: "", els: [mark.start], paragraph: p.index });
        continue;
      }
      changes.push({ id: idOf(p.index, mark.id), kind: "split", author: mark.author, date: mark.date, before: mark.type === "del" ? "（与下一段合并）" : "", after: mark.type === "ins" ? "（此处另起一段）" : "", els: [mark.start], paragraph: p.index });
    }
    changes.push(...local);
  }
  changes.sort((a, b) => a.paragraph - b.paragraph || a.els[0]! - b.els[0]!);
  return { changes, owner };
}

/** 每一处修改由哪些修订元素组成（部件里的起点）。导入时按处换作者名用。 */
export const changeElements = (xml: string): { id: string; els: number[] }[] => rawChanges(xml, mapParagraphs(xml)).changes.map((c) => ({ id: c.id, els: c.els }));

const flagOn = (rPr: string | null, tag: string): boolean => {
  if (!rPr) return false;
  const m = new RegExp(`<w:${tag}\\b([^>]*)/>`).exec(rPr);
  return !!m && !/w:val="(?:0|false|none)"/.test(m[1]!);
};

/** 投影：一段一块（正文，含表格格子里的段落）。 */
export function projectDocx(docx: Buffer): DocProjection {
  const files = readZipEntries(docx);
  const xml = files.get("word/document.xml")?.toString("utf8");
  if (xml === undefined) throw new DomainError("unsupported_file", "DOCX 缺少 word/document.xml", 422);
  const paras = mapParagraphs(xml);
  const cells = paragraphCells(xml);
  const numbering = files.get("word/numbering.xml")?.toString("utf8") ?? null;
  const stylesXml = files.get("word/styles.xml")?.toString("utf8") ?? null;
  const labels = paragraphListLabels(acceptedNumberingXml(xml), numbering, stylesXml);
  const kinds = styleKinds(stylesXml);
  const { changes, owner } = rawChanges(xml, paras);
  const comments = commentsOf(files);
  const done = resolvedParaIds(files);

  // 批注套在哪一段、哪些字上
  const anchors = new Map<number, { block: number; quote: string; from: number; to: number }>();
  for (const [id] of comments) {
    const s = new RegExp(`<w:commentRangeStart\\b[^>]*w:id="${id}"[^>]*/>`).exec(xml);
    const e = new RegExp(`<w:commentRangeEnd\\b[^>]*w:id="${id}"[^>]*/>`).exec(xml);
    const r = new RegExp(`<w:commentReference\\b[^>]*w:id="${id}"[^>]*/>`).exec(xml);
    const at = s?.index ?? r?.index;
    if (at === undefined) continue;
    const to = e?.index ?? at;
    const p = paras.find((x) => x.xmlStart <= at && x.xmlEnd > at) ?? paras.find((x) => x.xmlStart > at);
    if (!p) continue;
    const quote = paras
      .filter((x) => x.xmlEnd > at && x.xmlStart < to)
      .map((x) => x.segments.filter((g) => g.runXmlStart >= at && g.runXmlEnd <= to + 1 && !g.deleted).map((g) => g.text).join(""))
      .join("\n");
    anchors.set(id, { block: p.index, quote: quote.slice(0, 400), from: at, to });
  }
  for (const c of changes) {
    const first = c.els[0]!;
    for (const [id, a] of anchors) {
      const cm = comments.get(id)!;
      if (cm.author === c.author && a.from <= first && (a.to >= first || a.block === c.paragraph)) {
        if (a.block !== c.paragraph) continue;
        c.comment = cm.text;
        c.comment_id = id;
        break;
      }
    }
  }

  const byPara = new Map<number, RawChange[]>();
  for (const c of changes) byPara.set(c.paragraph, [...(byPara.get(c.paragraph) ?? []), c]);
  let section = 0;
  const blocks: BlockView[] = [];
  const kindOf = (p: ParagraphMap): BlockKind => {
    if (cells[p.index]) return "cell";
    const ppr = paragraphProps(xml.slice(p.xmlStart, p.xmlEnd));
    const style = /<w:pStyle w:val="([^"]+)"/.exec(ppr)?.[1] ?? "";
    const named = kinds.get(style) ?? KIND_BY_STYLE.find(([re]) => re.test(style) && /^Kwl|^Heading|^Title/i.test(style))?.[1];
    if (named) return named;
    const lvl = /<w:outlineLvl w:val="(\d)"/.exec(ppr)?.[1];
    if (lvl !== undefined && Number(lvl) <= 2) return (["h1", "h2", "h3"] as const)[Number(lvl)]!;
    return "p";
  };
  const pk = paras.map(kindOf);
  const styled = pk.some((k) => k === "h1");
  const starts: { title: string; from: number }[] = [];
  paras.forEach((p, i) => {
    const label = labels[i] ?? null;
    const shown = `${label ? `${label} ` : ""}${p.text}`.trim();
    const heads = styled ? pk[i] === "h1" : pk[i] === "p" && shown.length <= 40 && SECTION_TEXT.test(shown);
    if (heads && !styled) pk[i] = "h1";
    if (heads && p.text.trim()) {
      starts.push({ title: shown.slice(0, 60), from: i });
      section = starts.length;
    }
    const ppr = paragraphProps(xml.slice(p.xmlStart, p.xmlEnd));
    const jc = /<w:jc w:val="([^"]+)"/.exec(ppr)?.[1];
    const spans: BlockSpan[] = [];
    for (const s of p.segments) {
      const c = owner.get(s.xmlStart);
      const b = flagOn(s.rPr, "b");
      const it = flagOn(s.rPr, "i");
      const u = !!s.rPr && /<w:u\b(?![^>]*w:val="none")[^>]*\/>/.test(s.rPr);
      const k = c ? (s.deleted ? "del" : "ins") : undefined;
      // 已删除但没有归属的（嵌套异常）不显示
      if (!c && s.deleted) continue;
      const last = spans.at(-1);
      if (last && !!last.b === b && !!last.i === it && !!last.u === u && last.c === c && last.k === k) last.t += s.text;
      else spans.push({ t: s.text, ...(b ? { b: true as const } : {}), ...(it ? { i: true as const } : {}), ...(u ? { u: true as const } : {}), ...(c ? { c, k: k! } : {}) });
    }
    blocks.push({
      index: i,
      kind: pk[i]!,
      text: p.text,
      base: p.segments.filter((s) => !s.inserted).map((s) => s.text).join(""),
      label,
      ...(jc === "center" ? { align: "center" as const } : jc === "right" || jc === "end" ? { align: "right" as const } : {}),
      ...(/<w:ind\b[^>]*w:firstLine(?:Chars)?="[1-9]/.test(ppr) ? { indent: true as const } : {}),
      section,
      cell: cells[i] ?? null,
      spans,
      changes: (byPara.get(i) ?? []).map(({ els: _e, paragraph: _p, ...c }) => c),
      comments: [...anchors].filter(([, a]) => a.block === i).map(([id]) => id),
    });
  });
  const sections = [
    ...(starts.length === 0 || starts[0]!.from > 0 ? [{ index: 0, title: starts.length === 0 ? "全文" : "首部", from: 0, to: (starts[0]?.from ?? paras.length) - 1 }] : []),
    ...starts.map((s, i) => ({ index: i + 1, title: s.title, from: s.from, to: (starts[i + 1]?.from ?? paras.length) - 1 })),
  ];
  return {
    rule: BLOCK_RULE_VERSION,
    blocks,
    sections,
    comments: [...comments].map(([id, c]) => ({ id, author: c.author, date: c.date, text: c.text, block: anchors.get(id)?.block ?? null, quote: anchors.get(id)?.quote ?? "", resolved: !!c.paraId && done.has(c.paraId) })),
    format_changes: (xml.match(/<w:(?:rPrChange|pPrChange|sectPrChange|tblPrChange|trPrChange|tcPrChange)\b/g) ?? []).length,
  };
}

/** 正文以外的部件（页眉页脚、脚注、尾注）里还有多少处未处理的修改。 */
export function trackedOutsideBody(docx: Buffer): { part: string; changes: BlockChange[] }[] {
  const files = readZipEntries(docx);
  const out: { part: string; changes: BlockChange[] }[] = [];
  for (const [name, data] of files) {
    if (!/^word\/(?:footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(name)) continue;
    const xml = data.toString("utf8");
    const { changes } = rawChanges(xml, mapParagraphs(xml));
    if (changes.length > 0) out.push({ part: name, changes: changes.map(({ els: _e, paragraph: _p, ...c }) => ({ ...c, id: `${name}#${c.id}` })) });
  }
  return out;
}

/** 去掉一条批注：范围标记、引用所在的 run、批注部件里的条目。 */
export function dropComments(files: Map<string, Buffer>, ids: ReadonlySet<number>): void {
  if (ids.size === 0) return;
  const has = (tag: string) => ids.has(Number(attrOf(tag, "id")));
  for (const [name, data] of files) {
    if (!/^word\/(?:document|footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(name)) continue;
    let xml = data.toString("utf8");
    if (!/<w:comment(?:Range|Reference)/.test(xml)) continue;
    xml = xml.replace(/<w:commentRange(?:Start|End)\b[^>]*\/>/g, (t) => (has(t) ? "" : t));
    xml = xml.replace(/<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<w:commentReference\b[^>]*\/>[\s\S]*?<\/w:r>/g, (run) => (has(/<w:commentReference\b[^>]*\/>/.exec(run)![0]) ? "" : run));
    files.set(name, Buffer.from(xml, "utf8"));
  }
  const c = files.get("word/comments.xml")?.toString("utf8");
  if (c) files.set("word/comments.xml", Buffer.from(c.replace(/<w:comment\b([^>]*)>[\s\S]*?<\/w:comment>/g, (el, a: string) => (has(`<x ${a}>`) ? "" : el)), "utf8"));
}

function resolveInXml(input: string, targets: Map<number, "accept" | "reject">): string {
  let xml = input;
  const all = trackedElements(input).map((e) => ({ ...e, end: elementEnd(input, e) }));
  const els = all.filter((e) => targets.has(e.start));
  // 先认出整段处理后应当消失的段落（插入的整段被拒绝、删除的整段被接受）
  const paras = mapParagraphs(input);
  const drop = new Set<number>();
  for (const p of paras) {
    const mark = els.find((e) => e.where === "mark" && e.start >= p.xmlStart && e.start < p.xmlEnd);
    if (!mark) continue;
    const gone = mark.type === "del" ? targets.get(mark.start) === "accept" : targets.get(mark.start) === "reject";
    if (!gone || /<w:sectPr\b/.test(input.slice(p.xmlStart, p.xmlEnd))) continue;
    const mine = all.filter((e) => !e.self && e.start >= p.xmlStart && e.start < p.xmlEnd);
    const left = p.segments.filter((g) => {
      const inner = enclosing(mine, g.runXmlStart + 1).at(-1);
      if (!inner || !targets.has(inner.start)) return !g.deleted;
      const isDel = inner.type === "del" || inner.type === "moveFrom";
      return targets.get(inner.start) === (isDel ? "reject" : "accept");
    });
    if (left.length === 0) drop.add(p.xmlStart);
  }
  const marksToMerge: string[] = [];
  for (const e of [...els].sort((a, b) => b.start - a.start)) {
    const act = targets.get(e.start)!;
    const isDel = e.type === "del" || e.type === "moveFrom";
    if (e.self) {
      const tag = xml.slice(e.start, e.openEnd);
      // 去掉标记；需要并段或删行的换成专用标记，稍后统一处理
      const vanish = isDel ? act === "accept" : act === "reject";
      const next = vanish ? `<w:del kwl-go="1" ${/\bw:id="[^"]*"/.exec(tag)?.[0] ?? ""}/>` : "";
      if (vanish) marksToMerge.push(e.where);
      xml = xml.slice(0, e.start) + next + xml.slice(e.openEnd);
      continue;
    }
    const span = findElement(xml, `w:${e.type}`, e.start);
    if (!span) continue;
    const el = xml.slice(span.start, span.end);
    const inner = el.slice(el.indexOf(">") + 1, el.lastIndexOf("</"));
    const gone = isDel ? act === "accept" : act === "reject";
    const body = gone ? "" : isDel ? inner.replace(/<(\/?)w:delText\b/g, "<$1w:t").replace(/<(\/?)w:delInstrText\b/g, "<$1w:instrText") : inner;
    xml = xml.slice(0, span.start) + body + xml.slice(span.end);
  }
  // 整段消失的：在处理后的文字里按标记找（先做上记号再删，避免偏移错乱）
  if (marksToMerge.length > 0) {
    // 不在本次处理范围里的自闭合标记先藏起来，免得并段 / 删行把别人的修改一起做掉
    const hidden = xml.replace(/<w:(del|ins)\b(?![^>]*kwl-go)([^>]*)\/>/g, "<w:kwlkeep$1$2/>");
    let out = hidden;
    if (drop.size > 0) {
      const now = mapParagraphs(out);
      for (const p of [...now].reverse()) {
        const px = out.slice(p.xmlStart, p.xmlEnd);
        if (!/<w:del kwl-go="1"/.test(px) || p.text.trim() !== "" || /<w:kwlkeep|<w:(?:del|ins)\b(?![^>]*kwl-go)/.test(px) || /<w:trPr/.test(px) || /<w:(?:drawing|pict|sectPr)\b/.test(px)) continue;
        // 单元格里唯一的一段不能删
        const before = out.slice(0, p.xmlStart);
        const after = out.slice(p.xmlEnd);
        const onlyInCell = /<w:tc\b[^>]*>(?:\s*<w:tcPr\b[\s\S]*?<\/w:tcPr>)?\s*$/.test(before.slice(-3000)) && /^\s*<\/w:tc>/.test(after);
        if (onlyInCell) {
          out = before + px.replace(/<w:del kwl-go="1"[^>]*\/>/g, "") + after;
          continue;
        }
        // 段内的书签等范围标记搬到后一段之前，不丢
        const keep = childElements(px.slice(px.indexOf(">") + 1, px.length - "</w:p>".length)).filter((c) => /^w:(?:bookmark|commentRange|perm)/.test(c.name));
        const rest = keep.map((c) => px.slice(px.indexOf(">") + 1 + c.start, px.indexOf(">") + 1 + c.end)).join("");
        out = before + rest + after;
      }
    }
    out = mergeDeletedParagraphMarks(out).xml;
    out = removeDeletedRows(out).xml;
    out = out.replace(/<w:del kwl-go="1"[^>]*\/>/g, "").replace(/<w:kwlkeep(del|ins)\b/g, "<w:$1");
    xml = out;
  }
  // 段落标记格式里剩下的空 rPr、空 pPr 去掉
  xml = xml.replace(/<w:rPr><\/w:rPr>/g, "").replace(/<w:trPr><\/w:trPr>/g, "");
  return xml;
}

export interface Resolution {
  id: string;
  action: "accept" | "reject";
}

/**
 * 逐处接受或拒绝。id 取自 projectDocx / trackedOutsideBody 的这一份文件（换了版本要重新投影）。
 * 找不到的 id 整体不写、报 stale_change。处理掉的修改附带的理由批注（同一作者写的）一并去掉。
 */
export function resolveChanges(docx: Buffer, decisions: readonly Resolution[]): Buffer {
  const files = readZipEntries(docx);
  const byPart = new Map<string, Resolution[]>();
  for (const d of decisions) {
    const at = d.id.indexOf("#");
    const part = at > 0 ? d.id.slice(0, at) : "word/document.xml";
    byPart.set(part, [...(byPart.get(part) ?? []), { id: at > 0 ? d.id.slice(at + 1) : d.id, action: d.action }]);
  }
  const gone = new Set<number>();
  const proj = byPart.has("word/document.xml") ? projectDocx(docx) : null;
  for (const [part, ds] of byPart) {
    const xml = files.get(part)?.toString("utf8");
    if (xml === undefined) throw new DomainError("stale_change", "这处修改已经不在这一版里了，请刷新后再处理", 409);
    const { changes } = rawChanges(xml, mapParagraphs(xml));
    const targets = new Map<number, "accept" | "reject">();
    for (const d of ds) {
      const c = changes.find((x) => x.id === d.id);
      if (!c) throw new DomainError("stale_change", "这处修改已经不在这一版里了，请刷新后再处理", 409, { id: d.id });
      for (const e of c.els) targets.set(e, d.action);
      const cid = proj?.blocks[c.paragraph]?.changes.find((x) => x.id === d.id)?.comment_id;
      if (cid !== undefined) gone.add(cid);
    }
    const next = resolveInXml(xml, targets);
    assertWellFormed(next, part);
    files.set(part, Buffer.from(next, "utf8"));
  }
  // 同一条理由批注套着几处修改的，还有没处理完的先留着
  if (gone.size > 0 && proj) {
    const handled = new Set(decisions.map((d) => d.id));
    for (const b of proj.blocks) for (const c of b.changes) if (c.comment_id !== undefined && !handled.has(c.id)) gone.delete(c.comment_id);
    dropComments(files, gone);
  }
  return keepHouseMark(docx, writeZip([...files.entries()].map(([name, data]) => ({ name, data }))));
}

/** 符合条件的修改全部按同一种方式处理（按人接受、全部拒绝、起草人送签发前并入本人修改）。返回处理了几处。 */
export function resolveWhere(docx: Buffer, pick: (c: BlockChange) => "accept" | "reject" | null): { docx: Buffer; resolved: number } {
  const decisions: Resolution[] = [];
  for (const b of projectDocx(docx).blocks) for (const c of b.changes) { const a = pick(c); if (a) decisions.push({ id: c.id, action: a }); }
  for (const part of trackedOutsideBody(docx)) for (const c of part.changes) { const a = pick(c); if (a) decisions.push({ id: c.id, action: a }); }
  if (decisions.length === 0) return { docx, resolved: 0 };
  return { docx: resolveChanges(docx, decisions), resolved: decisions.length };
}

const isEmptyParagraph = (p: ParagraphMap) => p.segments.length === 0;

function setParagraph(files: Map<string, Buffer>, p: ParagraphMap, nextXml: string): void {
  const xml = files.get("word/document.xml")!.toString("utf8");
  const out = xml.slice(0, p.xmlStart) + nextXml + xml.slice(p.xmlEnd);
  assertWellFormed(out, "word/document.xml");
  files.set("word/document.xml", Buffer.from(out, "utf8"));
}

function nextId(files: Map<string, Buffer>): () => number {
  let max = 0;
  for (const [n, d] of files) if (/^word\/[^/]+\.xml$/.test(n)) for (const m of d.toString("utf8").matchAll(/w:id="(\d+)"/g)) max = Math.max(max, Number(m[1]) + 1);
  return () => max++;
}

const pack = (src: Buffer, files: Map<string, Buffer>): Buffer => keepHouseMark(src, writeZip([...files.entries()].map(([name, data]) => ({ name, data }))));

/**
 * 把一段改成 newText，记成 author 的修订。同一作者在这一段还没处理的修改先退回原文再比，所以多次改动只留一组“原文 → 现在”。
 * 段里有别人没处理的修改：改动落在它们范围之外的照写；落在范围之内的报 pending_change。
 */
export function editBlockText(docx: Buffer, index: number, newText: string, o: { author: string; comment?: string | undefined }): Buffer {
  const clean = newText.replace(/[\r\n]+/g, "");
  let src = docx;
  const proj = projectDocx(src);
  const block = proj.blocks[index];
  if (!block) throw new DomainError("stale_change", "这一段已经不在这一版里了，请刷新后再改", 409);
  if (block.text === clean) return docx;
  const ownWhole = block.changes.find((c) => c.kind === "insert_block" && c.author === o.author);
  if (ownWhole && block.changes.length === 1) {
    // 本人新加的段落：直接换掉插入的文字
    const files = readZipEntries(src);
    const xml = files.get("word/document.xml")!.toString("utf8");
    const p = mapParagraphs(xml)[index]!;
    const px = xml.slice(p.xmlStart, p.xmlEnd);
    const open = /^<w:p\b[^>]*>/.exec(px)![0];
    const ppr = paragraphProps(px);
    const rpr = p.segments[0]?.rPr ? removeElements(p.segments[0].rPr, ["w:rPrChange"]) : "";
    const id = nextId(files);
    setParagraph(files, p, `${open}${ppr}<w:ins w:id="${id()}" w:author="${escapeXml(o.author)}" w:date="${new Date().toISOString()}"><w:r>${rpr}<w:t xml:space="preserve">${escapeXml(clean)}</w:t></w:r></w:ins></w:p>`);
    if (block.comments.length > 0) dropComments(files, new Set(block.comments.filter((c) => proj.comments.find((x) => x.id === c)?.author === o.author)));
    return pack(src, files);
  }
  if (block.changes.some((c) => c.kind === "delete_block" || c.kind === "delete_row")) throw new DomainError("pending_change", "这一段已标为删除：先接受或拒绝这处删除，再改文字", 409);
  const own = block.changes.filter((c) => c.kind === "edit" && c.author === o.author);
  if (own.length > 0 && own.length === block.changes.length) {
    src = resolveChanges(src, own.map((c) => ({ id: c.id, action: "reject" as const })));
    const back = projectDocx(src).blocks[index]!;
    if (back.text === clean) return src;
  }
  const files = readZipEntries(src);
  const xml = files.get("word/document.xml")!.toString("utf8");
  const p = mapParagraphs(xml)[index]!;
  if (clean === "") return deleteBlock(src, index, o);
  if (isEmptyParagraph(p) || p.text === "") {
    const px0 = xml.slice(p.xmlStart, p.xmlEnd);
    const px = px0.endsWith("/>") ? px0.replace(/\s*\/>$/, "></w:p>") : px0;
    const id = nextId(files);
    const body = `<w:ins w:id="${id()}" w:author="${escapeXml(o.author)}" w:date="${new Date().toISOString()}"><w:r><w:t xml:space="preserve">${escapeXml(clean)}</w:t></w:r></w:ins>`;
    setParagraph(files, p, px.slice(0, px.length - "</w:p>".length) + body + "</w:p>");
    return pack(src, files);
  }
  const op: RevisionOp = {
    opId: "edit",
    anchor: { originalText: p.text, occurrence: 0, paragraphIndex: index },
    originalHash: sha256Hex(p.text),
    newText: clean,
    author: o.author,
    ...(o.comment ? { comment: o.comment } : {}),
  };
  try {
    return keepHouseMark(docx, applyHunks(src, op, p));
  } catch (e) {
    const msg = (e as Error).message;
    if (/已有的修订痕迹/.test(msg)) throw new DomainError("pending_change", "要改的字落在还没处理的修改里：先接受或拒绝那一处，再改", 409);
    if (/超链接|内容控件|脚注|域|图片|公式/.test(msg)) throw new DomainError("not_plain_text", "这一段里有脚注、超链接或图片，改动碰到了它们：请在 Word 里改这一处", 422);
    throw e;
  }
}

/** 逐处写入：几处互不相连的改动各写一条，别人未处理的修改夹在中间也不受影响。 */
function applyHunks(src: Buffer, op: RevisionOp, p: ParagraphMap): Buffer {
  const hunks = changeHunks(p.text, op.newText);
  if (hunks.length <= 1 || p.segments.every((s) => !s.deleted && !s.inserted)) return applyRevisionsToDocx(src, { baselineHash: sha256Hex(src), ops: [op] }).docx;
  // 段里有别人的修改：每处单独写（锚点只取改动的字与左右少量上下文），从后往前写，前面的位置不变
  let out = src;
  for (const h of [...hunks].reverse()) {
    const now = mapParagraphs(readZipEntries(out).get("word/document.xml")!.toString("utf8"))[p.index]!;
    const a0 = h.a1 > h.a0 ? h.a0 : Math.max(0, h.a0 - 1);
    const anchor = now.text.slice(a0, h.a1);
    const occurrence = countBefore(now.text, anchor, a0);
    out = applyRevisionsToDocx(out, { baselineHash: sha256Hex(out), ops: [{ ...op, opId: `edit${h.a0}`, anchor: { originalText: anchor, occurrence, paragraphIndex: p.index }, originalHash: sha256Hex(anchor), newText: now.text.slice(a0, h.a0) + h.added, ...(op.comment && h === hunks[0] ? {} : { comment: undefined }) }] }).docx;
  }
  return out;
}

function countBefore(text: string, needle: string, at: number): number {
  let n = 0;
  for (let i = text.indexOf(needle); i >= 0 && i < at; i = text.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** 整段删除，记成 author 的修订；本人刚加的段落直接拿掉。 */
export function deleteBlock(docx: Buffer, index: number, o: { author: string; comment?: string | undefined }): Buffer {
  const proj = projectDocx(docx);
  const b = proj.blocks[index];
  if (!b) throw new DomainError("stale_change", "这一段已经不在这一版里了，请刷新后再改", 409);
  const mine = b.changes.filter((c) => c.author === o.author);
  if (b.changes.length > mine.length) throw new DomainError("pending_change", "这一段还有别人没处理的修改：先接受或拒绝，再删", 409);
  if (mine.some((c) => c.kind === "insert_block")) return resolveChanges(docx, mine.map((c) => ({ id: c.id, action: "reject" as const })));
  const src = mine.length > 0 ? resolveChanges(docx, mine.map((c) => ({ id: c.id, action: "reject" as const }))) : docx;
  const text = projectDocx(src).blocks[index]!.text;
  if (text === "") {
    const files = readZipEntries(src);
    const xml = files.get("word/document.xml")!.toString("utf8");
    const p = mapParagraphs(xml)[index]!;
    const px = xml.slice(p.xmlStart, p.xmlEnd);
    setParagraph(files, p, markParagraphDeleted(px.endsWith("/>") ? px.replace(/\s*\/>$/, "></w:p>") : px, nextId(files)(), escapeXml(o.author), new Date().toISOString()));
    return pack(src, files);
  }
  return keepHouseMark(docx, applyRevisionsToDocx(src, { baselineHash: sha256Hex(src), ops: [{ opId: "del", anchor: { originalText: text, occurrence: 0, paragraphIndex: index }, originalHash: sha256Hex(text), newText: "", author: o.author, ...(o.comment ? { comment: o.comment } : {}) }] }).docx);
}

/** 在某段之后插入新段落（每行一段），记成 author 的修订。style：body 或 heading1～3；缺省插在标题之后按正文、插在正文之后沿用本段格式。 */
export function insertBlocksAfter(docx: Buffer, index: number, lines: readonly string[], o: { author: string; comment?: string | undefined; style?: "body" | "heading1" | "heading2" | "heading3" | undefined }): Buffer {
  const proj = projectDocx(docx);
  let at = index;
  // 锚点段落没有文字的往前找最近一段有字的（新段落仍插在它之后、空段之前）
  while (at > 0 && !proj.blocks[at]?.text.trim()) at--;
  const b = proj.blocks[at];
  if (!b?.text.trim()) throw new DomainError("validation", "这份文书没有可以作插入位置的段落", 422);
  const first = { body: "KwlBody", heading1: "KwlHeading1", heading2: "KwlHeading2", heading3: "KwlHeading3" };
  return keepHouseMark(
    docx,
    applyRevisionsToDocx(docx, {
      baselineHash: sha256Hex(docx),
      ops: [
        {
          opId: "ins",
          anchor: { originalText: b.text, occurrence: 0, paragraphIndex: at },
          originalHash: sha256Hex(b.text),
          newText: lines.map((l) => l.replace(/[\r\n]+/g, " ")).join("\n"),
          insertAfter: true,
          insertAfterHeading: { headingStyles: ["KwlTitle", "KwlHeading1", "KwlHeading2", "KwlHeading3"], style: "KwlBody" },
          ...(o.style ? { insertStyles: { first: first[o.style], rest: "KwlBody" } } : {}),
          author: o.author,
          ...(o.comment ? { comment: o.comment } : {}),
        },
      ],
    }).docx,
  );
}

/** 修订作者换名（Word 导回时“Administrator 是谁”由律师指认；匿名作者归到指定的人）。 */
export function renameAuthors(docx: Buffer, map: ReadonlyMap<string, string>): Buffer {
  if (map.size === 0) return docx;
  const files = readZipEntries(docx);
  for (const [name, data] of files) {
    if (!/^word\/(?:document|comments|footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(name)) continue;
    let xml = data.toString("utf8");
    xml = xml.replace(/\bw:author="([^"]*)"/g, (m, a: string) => {
      const to = map.get(unescapeXml(a));
      return to === undefined ? m : `w:author="${escapeXml(to)}"`;
    });
    files.set(name, Buffer.from(xml, "utf8"));
  }
  return pack(docx, files);
}

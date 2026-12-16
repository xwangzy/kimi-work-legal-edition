/**
 * Word 导回的三方比对（V55 C2；04 §5.2，06 §5.3）。
 *
 * 一律拿“导出时的那一版、对方的文件、现在的版本”三份比：
 * - 只有对方动过的段：他的修改叠到现在的版本上，待处理；只有我们动过的段：保留现在的；两边都动过的段：列出三份文字，逐段取舍。
 * - 没开修订直接改的字，先补标成修订（trackSilentChanges）再比，拒绝它就回到导出时的文字。
 * - 现在的版本就是导出时的那一版时，直接用对方的文件作底稿（他的格式、脚注、页眉都在）；否则以现在的版本为底、把文字修改叠上去，
 *   叠不过去的（格式、表格整行、页眉页脚脚注、文本框）逐条列出来，不静默丢掉。
 * - 凡是系统不能完整解释的差异都进 look，导入前要逐条看过。
 */
import { DomainError, sha256Hex } from "@zr-legal/domain";
import { alignItems, textSimilarity } from "./align.ts";
import { keepHouseMark } from "./house-style.ts";
import { INTERNAL_MARK, setCustomProp, PROP_BASE } from "./marks.ts";
import { trackSilentChanges } from "./redline.ts";
import { assertWellFormed, changeHunks, ensureCommentsInfrastructure } from "./revise.ts";
import { escapeXml, findElement, mapParagraphs, unescapeXml } from "./textmap.ts";
import { changeElements, deleteBlock, editBlockText, insertBlocksAfter, projectDocx, resolveChanges, resolveWhere, type BlockChange, type BlockView, type DocComment, type DocProjection } from "./tracked.ts";
import { readZipEntries, writeZip } from "./zip.ts";

export type LookKind =
  /** 没有修订标记的改动（已补标成修订） */
  | "untracked"
  /** 整段换了位置 */
  | "moved"
  /** 原来待处理的修改，对方在 Word 里处理过了 */
  | "pending_resolved"
  /** 页眉、页脚、脚注、尾注、文本框、隐藏文字 */
  | "part"
  /** 自动编号 */
  | "numbering"
  /** 叠不到现在的版本上，要手工改 */
  | "manual"
  /** 格式调整没有带过来 */
  | "format_lost"
  /** 兜底：两种算法对不上的地方 */
  | "unexplained";

export interface LookItem {
  id: string;
  kind: LookKind;
  /** 落在现在的版本的第几段（没有的为 null） */
  block: number | null;
  where: string;
  before: string;
  after: string;
  /** 没有进新版本：要转成意见，由律师手工处理 */
  todo: boolean;
}

export interface MergeConflict {
  id: string;
  /** 现在的版本里的段（已经删掉的为 null） */
  block: number | null;
  base: string;
  /** null：这一段被整段删除 */
  theirs: string | null;
  mine: string | null;
  /** 两边改的不是同一处时，合在一起的文字 */
  merged: string | null;
  author: string;
}

export interface ImportedComment {
  author: string;
  date: string | null;
  text: string;
  quote: string;
  block: number | null;
  resolved: boolean;
}

export interface MergePlan {
  /** 现在的版本就是导出时的那一版 */
  direct: boolean;
  look: LookItem[];
  conflicts: MergeConflict[];
  counts: { mine: number; theirs: number; both: number; same: number };
  /** 文件里记录的作者 → 修改处数（按换名之前的名字） */
  authors: { name: string; changes: number; comments: number }[];
  comments: ImportedComment[];
  changes: number;
  format_changes: number;
  /** 段落对齐上的比例（对方的文件里有字的段，多少能对上导出时的版本） */
  aligned: number;
}

export type ConflictChoice = { take: "mine" } | { take: "theirs" } | { take: "text"; text: string };

export interface MergeInput {
  /** 导出时的那一版 */
  base: Buffer;
  incoming: Buffer;
  /** 现在的版本 */
  current: Buffer;
  /** 现在的版本和导出时是不是同一版 */
  same: boolean;
  /** 现在的版本各段对应导出时哪一段（按段落键给，比按文字比对准）；不给时按文字对 */
  currentToBase?: (number | null)[] | undefined;
  /** 没有指认的作者一律算谁 */
  author: string;
  /** 文件里的作者名 → 产品里的名字 */
  authors?: ReadonlyMap<string, string> | undefined;
  /** 作者名可信、不换（两版都在产品里登记过）；缺省一律按指认的换 */
  keepAuthors?: boolean | undefined;
}

const NAMES: [RegExp, string][] = [[/^word\/header/, "页眉"], [/^word\/footer/, "页脚"], [/^word\/footnotes/, "脚注"], [/^word\/endnotes/, "尾注"]];
const norm = (s: string): string => s.replace(/[\s　]+/g, "");
const clip = (s: string, n = 400): string => ([...s].length > n ? `${[...s].slice(0, n).join("")}…` : s);
const pack = (src: Buffer, files: Map<string, Buffer>): Buffer => keepHouseMark(src, writeZip([...files.entries()].map(([name, data]) => ({ name, data }))));

/** 去掉内部稿标识（导出时加的那一行）：它不是律师写的，也不该留在版本里。 */
export function stripInternalMark(docx: Buffer): Buffer {
  const files = readZipEntries(docx);
  let hit = false;
  for (const [name, data] of files) {
    if (!/^word\/header[^/]*\.xml$/.test(name)) continue;
    let xml = data.toString("utf8");
    const ps = mapParagraphs(xml);
    const gone = ps.filter((p) => norm(p.text) === norm(INTERNAL_MARK));
    if (gone.length === 0) continue;
    hit = true;
    // 页眉里至少要留一段
    for (const p of gone.reverse()) xml = xml.slice(0, p.xmlStart) + (gone.length === ps.length && p === gone[gone.length - 1] ? "<w:p/>" : "") + xml.slice(p.xmlEnd);
    files.set(name, Buffer.from(xml, "utf8"));
  }
  if (!hit) return docx;
  setCustomProp(files, PROP_BASE, null);
  return pack(docx, files);
}

/** 一处修改是不是导出时就在文件里的（同一段、同一作者、同样的字）。 */
const changeKey = (b: BlockView, c: BlockChange): string => `${c.author}\u0001${c.kind}\u0001${c.before}\u0001${c.after}\u0001${norm(b.base).slice(0, 60)}`;

/**
 * 把这份文件新带来的修改与批注的作者换成产品里认得的名字。导出时就有的（助手的、同事的）不动；
 * 文件里自称是谁不算数：冒用助手或同事名字的新修改，一律归到导入时指认的人。
 */
function reauthorNew(docx: Buffer, base: DocProjection, o: { author: string; authors: ReadonlyMap<string, string>; keep: boolean }): { docx: Buffer; authors: Map<string, { changes: number; comments: number }> } {
  const files = readZipEntries(docx);
  const seen = new Map<string, number>();
  for (const b of base.blocks) for (const c of b.changes) seen.set(changeKey(b, c), (seen.get(changeKey(b, c)) ?? 0) + 1);
  const stats = new Map<string, { changes: number; comments: number }>();
  const note = (a: string, k: "changes" | "comments") => {
    const e = stats.get(a) ?? { changes: 0, comments: 0 };
    e[k]++;
    stats.set(a, e);
  };
  const to = (a: string): string => (o.keep ? a : (o.authors.get(a) ?? o.author));
  const proj = projectDocx(docx);
  for (const [name, data] of files) {
    if (!/^word\/(?:document|footnotes|endnotes|header[^/]*|footer[^/]*)\.xml$/.test(name)) continue;
    let xml = data.toString("utf8");
    const main = name === "word/document.xml";
    const keep = new Set<number>();
    if (main) {
      const byId = new Map(proj.blocks.flatMap((b) => b.changes.map((c) => [c.id, { b, c }] as const)));
      for (const { id, els } of changeElements(xml)) {
        const hit = byId.get(id);
        if (!hit) continue;
        const key = changeKey(hit.b, hit.c);
        const n = seen.get(key) ?? 0;
        if (n > 0) {
          seen.set(key, n - 1);
          els.forEach((e) => keep.add(e));
        } else note(hit.c.author, "changes");
      }
    }
    xml = xml.replace(/<w:(?:ins|del|moveFrom|moveTo|moveFromRangeStart|moveToRangeStart|rPrChange|pPrChange|sectPrChange|tblPrChange|trPrChange|tcPrChange|tblGridChange|cellIns|cellDel|cellMerge|numberingChange)\b[^>]*>/g, (tag, at: number) =>
      keep.has(at) ? tag : tag.replace(/\bw:author="([^"]*)"/, (_m, a: string) => `w:author="${escapeXml(to(unescapeXml(a)))}"`),
    );
    files.set(name, Buffer.from(xml, "utf8"));
  }
  const had = sameComments(base.comments, proj.comments);
  const cx = files.get("word/comments.xml")?.toString("utf8");
  if (cx) {
    const byId = new Map(proj.comments.map((c) => [c.id, c]));
    const next = cx.replace(/<w:comment\b[^>]*>/g, (tag) => {
      const c = byId.get(Number(/\bw:id="(\d+)"/.exec(tag)?.[1]));
      if (!c || had.has(c.id)) return tag;
      note(c.author, "comments");
      return tag.replace(/\bw:author="([^"]*)"/, () => `w:author="${escapeXml(to(c.author))}"`).replace(/\bw:initials="[^"]*"/, "");
    });
    files.set("word/comments.xml", Buffer.from(next, "utf8"));
  }
  return { docx: pack(docx, files), authors: stats };
}

const minute = (d: string | null): string => (d ?? "").slice(0, 16);
/**
 * 一条批注的标识：“作者＋文字＋写于哪一分钟”加“套住的文字”。Word 存盘把批注时间截到分钟（03:28:10.278Z → 03:28:00Z），按秒认的话，
 * 稿子经 Word 存过一次，原有的批注就全被当成新写的（V55 真 Word 往返：AI 自己的 9 条批注要律师重新处理）。
 */
export const commentKey = (c: Pick<DocComment, "author" | "text" | "date" | "quote">): string =>
  `${sha256Hex(`${c.author}\u0001${norm(c.text)}\u0001${minute(c.date)}`).slice(0, 24)}.${sha256Hex(norm(c.quote)).slice(0, 8)}`;

/**
 * now 里哪几条批注是 was 里已有的（返回批注编号）。同一个人写几条一样的字（“请核对”）很常见，只看作者与文字会认错：
 * 先按四样全同对，再放宽套住的文字（那句话改过），最后放宽时间（有的软件存盘会改时间）。两样都变了的当新批注——宁可让律师多看一条，不能漏。
 */
function sameComments(was: readonly DocComment[], now: readonly DocComment[]): Set<number> {
  const found = new Set<number>();
  const left = new Set(was);
  const base = (c: DocComment): string => `${c.author}\u0001${norm(c.text)}`;
  for (const k of [(c: DocComment) => `${base(c)}\u0001${minute(c.date)}\u0001${norm(c.quote)}`, (c: DocComment) => `${base(c)}\u0001${minute(c.date)}`, (c: DocComment) => `${base(c)}\u0001${norm(c.quote)}`])
    for (const c of now) {
      if (found.has(c.id)) continue;
      const hit = [...left].find((o) => k(o) === k(c));
      if (!hit) continue;
      left.delete(hit);
      found.add(c.id);
    }
  return found;
}

/** 正文以外的文字，按种类各取一组段落（Word 重新保存会换部件名，所以不按部件名比）。 */
function outsideTexts(docx: Buffer): Map<string, { text: string; tracked: boolean }[]> {
  const out = new Map<string, { text: string; tracked: boolean }[]>();
  const push = (k: string, text: string, tracked: boolean) => text.trim() && out.set(k, [...(out.get(k) ?? []), { text: text.trim(), tracked }]);
  for (const [name, data] of readZipEntries(docx)) {
    const label = NAMES.find(([re]) => re.test(name))?.[1];
    const main = name === "word/document.xml";
    if ((!label && !main) || !name.endsWith(".xml")) continue;
    const xml = data.toString("utf8");
    if (label)
      for (const p of mapParagraphs(xml)) {
        const px = xml.slice(p.xmlStart, p.xmlEnd);
        // 页码等域的数字会被 Word 重新算，不算改动
        push(label, /<w:(?:fldChar|fldSimple)\b/.test(px) ? p.text.replace(/\d+/g, "#") : p.text, /<w:(?:ins|del|moveFrom|moveTo)\b/.test(px));
      }
    // 文本框里的段落不在正文的段落里；同一个文本框在 AlternateContent 里有两份，只取第一份
    const boxes = xml.replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, "");
    for (let e = findElement(boxes, "w:txbxContent"); e; e = findElement(boxes, "w:txbxContent", e.end)) for (const p of mapParagraphs(boxes.slice(e.start, e.end))) push("文本框", p.text, /<w:(?:ins|del)\b/.test(boxes.slice(e.start + p.xmlStart, e.start + p.xmlEnd)));
    if (main)
      for (const p of mapParagraphs(xml)) {
        const t = p.segments.filter((s) => !s.deleted && !!s.rPr && /<w:vanish\b(?![^>]*w:val="(?:0|false|none)")/.test(s.rPr)).map((s) => s.text).join("");
        push("隐藏文字", t, false);
      }
  }
  return out;
}

/** 看得见的字符格式。字体、语言、修订标识不比：Word、WPS 存盘时自己会补写这些。 */
const RUN_LOOK = ["w:b", "w:i", "w:u", "w:strike", "w:dstrike", "w:highlight", "w:color", "w:sz", "w:shd", "w:vertAlign", "w:caps", "w:smallCaps", "w:em", "w:bdr"] as const;
const OFF = new Set(["0", "false", "off", "none", "auto", "baseline", "clear:auto", ""]);
/** 一种格式的取值；没有、等于关掉的都算空。 */
function lookOf(rPr: string, tag: string): string {
  const m = new RegExp(`<${tag}(?=[\\s/>])([^>]*)>`).exec(rPr);
  if (!m) return "";
  const at = (n: string): string | undefined => new RegExp(`\\bw:${n}="([^"]*)"`).exec(m[1]!)?.[1]?.toLowerCase();
  const v = tag === "w:shd" ? `${at("val") ?? "clear"}:${at("fill") ?? "auto"}` : (at("val") ?? "on");
  return OFF.has(v) ? "" : v === "1" || v === "true" ? "on" : v;
}
const bare = (x: string, change: string): string => x.replace(new RegExp(`<${change}\\b[\\s\\S]*?</${change}>`, "g"), "");

/** 一段里各种格式分别落在哪些字上（text：同文比位置）；kinds：用到了哪些格式（文字改过的段比这个）。 */
function runLooks(p: ReturnType<typeof mapParagraphs>[number]): { text: string; kinds: string } {
  const on = new Map<string, string>();
  for (const s of p.segments) {
    if (s.kind !== "text" || s.deleted || !s.text.trim()) continue;
    const rPr = s.rPr ? bare(s.rPr, "w:rPrChange") : "";
    for (const tag of RUN_LOOK) {
      const v = lookOf(rPr, tag);
      if (v) on.set(`${tag}=${v}`, (on.get(`${tag}=${v}`) ?? "") + norm(s.text));
    }
  }
  const keys = [...on.keys()].sort();
  return { text: keys.map((k) => `${k}:${on.get(k)}`).join("\u0001"), kinds: keys.join("\u0001") };
}
/** 段落的对齐、底纹与边框。缩进、间距不比：Word 存盘会把它们在“字符”与“磅”之间换算。 */
function paraLook(px: string): string {
  const m = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(px);
  const pr = m ? bare(m[1]!, "w:pPrChange").replace(/<w:rPr>[\s\S]*?<\/w:rPr>/, "") : "";
  const jc = lookOf(pr, "w:jc");
  return [jc === "left" || jc === "start" ? "" : jc, lookOf(pr, "w:shd"), /<w:pBdr>/.test(pr) ? "框" : ""].join("|");
}

/** 格式变了、又没有格式修订标记的段数：文字没变的比格式落在哪些字上，文字也改了的比用了哪些格式。 */
function quietFormats(base: Buffer, incoming: Buffer, toBase: readonly (number | null)[], A: DocProjection, N: DocProjection): number {
  const body = (d: Buffer): string => readZipEntries(d).get("word/document.xml")?.toString("utf8") ?? "";
  const [ax, bx] = [body(base), body(incoming)];
  const [a, b] = [mapParagraphs(ax), mapParagraphs(bx)];
  if (a.length !== A.blocks.length || b.length !== N.blocks.length) return 0;
  return b.filter((p, n) => {
    const k = toBase[n];
    if (k === null || k === undefined) return false;
    const [was, now] = [ax.slice(a[k]!.xmlStart, a[k]!.xmlEnd), bx.slice(p.xmlStart, p.xmlEnd)];
    const same = norm(A.blocks[k]!.text) === norm(N.blocks[n]!.text);
    const [x, y] = [runLooks(a[k]!), runLooks(p)];
    const runs = !/<w:rPrChange\b/.test(now) && (same ? x.text !== y.text : x.kinds !== y.kinds);
    return runs || (!/<w:pPrChange\b/.test(now) && paraLook(was) !== paraLook(now));
  }).length;
}

function partDifferences(base: Buffer, incoming: Buffer): { where: string; before: string; after: string; tracked: boolean }[] {
  const a = outsideTexts(base);
  const b = outsideTexts(incoming);
  const out: { where: string; before: string; after: string; tracked: boolean }[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = (a.get(k) ?? []).map((t) => t.text);
    const y = b.get(k) ?? [];
    // 同一句页眉在首页、奇偶页各有一份：按不重复的文字比
    const xs = [...new Set(x)];
    const ys = [...new Map(y.map((t) => [t.text, t])).values()];
    const map = alignItems(xs.map((text) => ({ text })), ys.map((t) => ({ text: t.text })));
    const used = new Set(map.filter((v): v is number => v !== null));
    ys.forEach((t, j) => {
      const i = map[j];
      const before = i === null || i === undefined ? "" : xs[i]!;
      if (norm(before) !== norm(t.text)) out.push({ where: k, before, after: t.text, tracked: t.tracked });
    });
    xs.forEach((t, i) => !used.has(i) && out.push({ where: k, before: t, after: "", tracked: false }));
  }
  return out;
}

/** 两边改的不是同一处时合成一句；改到一起的返回 null。 */
export function mergeText(base: string, a: string, b: string): string | null {
  const ha = changeHunks(base, a).filter((h) => h.a1 > h.a0 || h.added);
  const hb = changeHunks(base, b).filter((h) => h.a1 > h.a0 || h.added);
  for (const x of ha) for (const y of hb) if (x.a0 <= y.a1 && y.a0 <= x.a1) return null;
  let out = base;
  for (const h of [...ha, ...hb].sort((x, y) => y.a0 - x.a0)) out = out.slice(0, h.a0) + h.added + out.slice(h.a1);
  return out;
}

const alignText = (b: BlockView): string => (b.changes.some((c) => c.kind === "insert_block" || c.kind === "insert_row") ? `⁠${b.text}` : b.base);
const slotOf = (b: BlockView): string | null => (b.cell ? `${b.cell.table}-${b.cell.row}-${b.cell.col}` : null);
const itemsOf = (p: DocProjection) => p.blocks.map((b) => ({ text: alignText(b), slot: slotOf(b) }));
/** 现在看到的文字；整段待删除的算没有。 */
const shown = (b: BlockView): string | null => (b.changes.some((c) => c.kind === "delete_block" || c.kind === "delete_row") ? null : b.text);

interface Step {
  at: number;
  kind: "edit" | "insert" | "delete";
  lines: string[];
  author: string;
  /** 逐人的中间文字（一段里几个人改过时各归各） */
  stages?: { author: string; text: string }[];
  comment?: string | undefined;
  look: LookItem;
}

interface Prepared {
  plan: MergePlan;
  /** 直接采用对方的文件时的结果（direct） */
  incoming: Buffer;
  steps: Step[];
  conflictSteps: Map<string, { theirs: Step | null; block: number | null; after: number | null }>;
  newComments: ImportedComment[];
}

function prepare(i: MergeInput): Prepared {
  const baseProj = projectDocx(i.base);
  const baseClean = resolveWhere(i.base, () => "reject").docx;
  const raw = projectDocx(stripInternalMark(i.incoming));
  const named = reauthorNew(stripInternalMark(i.incoming), baseProj, { author: i.author, authors: i.authors ?? new Map(), keep: i.keepAuthors === true });
  const marked = trackSilentChanges(baseClean, named.docx, { author: i.author });
  const N = projectDocx(marked.docx);
  const look: LookItem[] = [];
  let seq = 0;
  const add = (x: Omit<LookItem, "id" | "todo"> & { todo?: boolean }): LookItem => {
    const it: LookItem = { id: `k${++seq}`, todo: false, ...x, before: clip(x.before), after: clip(x.after) };
    look.push(it);
    return it;
  };
  const pNo = (p: DocProjection, k: number): string => `第 ${p.blocks.slice(0, k + 1).filter((b) => b.text.trim() || b.base.trim()).length} 段`;

  // 兜底：补标之后，全部拒绝必须回到导出时的文字，全部接受必须等于对方的文件
  const texts = (d: Buffer): string[] => projectDocx(d).blocks.map((b) => norm(b.text)).filter(Boolean);
  const diffLists = (a: string[], b: string[], where: string) => {
    if (a.join("\n") === b.join("\n")) return;
    const map = alignItems(a.map((text) => ({ text })), b.map((text) => ({ text })));
    const used = new Set(map.filter((v): v is number => v !== null));
    b.forEach((t, j) => (map[j] === null || a[map[j]!] !== t) && add({ kind: "unexplained", block: null, where, before: map[j] === null ? "" : a[map[j]!]!, after: t, todo: true }));
    a.forEach((t, k) => !used.has(k) && add({ kind: "unexplained", block: null, where, before: t, after: "", todo: true }));
  };
  diffLists(texts(resolveWhere(named.docx, () => "accept").docx), texts(resolveWhere(marked.docx, () => "accept").docx), "对方的文件与导入结果对不上的地方");
  diffLists(texts(baseClean), texts(resolveWhere(marked.docx, () => "reject").docx), "导出时的文字与导入结果对不上的地方");

  const toBase = alignItems(itemsOf(baseProj), itemsOf(N));
  const fromBase = new Map<number, number>();
  toBase.forEach((b, n) => b !== null && fromBase.set(b, n));
  const baseKeys = new Map<string, number>();
  baseProj.blocks.forEach((b) => b.changes.forEach((c) => baseKeys.set(changeKey(b, c), (baseKeys.get(changeKey(b, c)) ?? 0) + 1)));
  const fresh = (b: BlockView): BlockChange[] => {
    const left = new Map(baseKeys);
    return b.changes.filter((c) => {
      const k = changeKey(b, c);
      const n = left.get(k) ?? 0;
      if (n > 0) left.set(k, n - 1);
      return n === 0;
    });
  };

  // 没有修订标记的：补标之后多出来的那些
  const before = new Map<string, number>();
  const key = (b: BlockView, c: BlockChange) => `${c.kind}\u0001${c.before}\u0001${c.after}`;
  for (const b of raw.blocks) for (const c of b.changes) before.set(key(b, c), (before.get(key(b, c)) ?? 0) + 1);
  const filledRaw = raw.blocks.filter((b) => b.text.trim());
  const untracked: { n: number; b: BlockView; c: BlockChange }[] = [];
  N.blocks.forEach((b, n) => {
    for (const c of b.changes) {
      const k = key(b, c);
      const left = before.get(k) ?? 0;
      if (left > 0) before.set(k, left - 1);
      else untracked.push({ n, b, c });
    }
  });
  const curProj = i.same ? null : projectDocx(i.current);
  const curToBase = curProj ? (i.currentToBase?.length === curProj.blocks.length ? i.currentToBase : alignItems(itemsOf(baseProj), itemsOf(curProj))) : null;
  const curOf = new Map<number, number>();
  curToBase?.forEach((b, c) => b !== null && !curOf.has(b) && curOf.set(b, c));
  /** 对方文件里的一段，落在现在的版本的哪一段上 */
  const place = (n: number): number | null => {
    if (!curProj) return n;
    const b = toBase[n];
    return b === null || b === undefined ? null : (curOf.get(b) ?? null);
  };
  const moved = new Set<string>();
  for (const u of untracked.filter((x) => x.c.kind === "insert_block" && norm(x.c.after).length >= 8)) {
    const twin = N.blocks.findIndex((b) => b.changes.some((c) => c.kind === "delete_block" && norm(c.before) === norm(u.c.after)));
    if (twin < 0) continue;
    moved.add(norm(u.c.after));
    add({ kind: "moved", block: place(twin), where: `${pNo(N, twin)}移到了${pNo(N, u.n)}的位置`, before: u.c.after, after: u.c.after });
  }
  const pendingBase = (n: number): boolean => {
    const b = toBase[n];
    return b !== null && b !== undefined && baseProj.blocks[b]!.changes.length > 0;
  };
  for (const u of untracked) {
    if ((u.c.kind === "insert_block" && moved.has(norm(u.c.after))) || (u.c.kind === "delete_block" && moved.has(norm(u.c.before)))) continue;
    const resolved = pendingBase(u.n) && toBase[u.n] !== null && baseProj.blocks[toBase[u.n]!]!.text === u.b.text;
    add({
      kind: resolved ? "pending_resolved" : "untracked",
      block: place(u.n),
      where: resolved ? `${pNo(N, u.n)}原来待处理的修改，文件里已经接受了` : u.c.kind === "insert_block" ? `${pNo(N, u.n)}是多出来的，没有修订标记` : u.c.kind === "delete_block" ? `${pNo(N, u.n)}被删掉了，没有修订标记` : `${pNo(N, u.n)}的文字改了，没有修订标记`,
      before: u.c.before,
      after: u.c.after,
    });
  }
  // 原来待处理的修改，对方在 Word 里退回了原文：文件里已经看不到了
  baseProj.blocks.forEach((b, k) => {
    const n = fromBase.get(k);
    if (b.changes.length === 0) return;
    const now = n === undefined ? null : N.blocks[n]!;
    if (now && now.text === b.text) return;
    const gone = b.changes.filter((c) => !now || !now.changes.some((x) => changeKey(now, x) === changeKey(b, c)));
    if (gone.length === 0 || (now && now.changes.length > 0 && now.text !== b.base)) return;
    if (!now && !b.changes.some((c) => c.kind === "insert_block")) return;
    for (const c of gone) add({ kind: "pending_resolved", block: curProj ? (curOf.get(k) ?? null) : (n ?? null), where: `${pNo(baseProj, k)}原来待处理的修改，文件里已经退回原文`, before: c.after || c.before, after: c.before });
  });

  // 正文以外
  const parts = partDifferences(i.base, stripInternalMark(i.incoming));
  for (const d of parts) if (!i.same || !d.tracked) add({ kind: "part", block: null, where: d.where, before: d.before, after: d.after, todo: !i.same });

  // 自动编号：文字没变、编号变了的
  const numbered = N.blocks.flatMap((b, n) => {
    const k = toBase[n];
    const o = k === null || k === undefined ? null : baseProj.blocks[k]!;
    return o && o.text === b.text && o.text.trim() && (o.label ?? "") !== (b.label ?? "") ? [{ n, from: o.label ?? "（无编号）", to: b.label ?? "（无编号）" }] : [];
  });
  if (numbered.length > 0) add({ kind: "numbering", block: place(numbered[0]!.n), where: `自动编号有 ${numbered.length} 段变了，从${pNo(N, numbered[0]!.n)}起`, before: numbered.slice(0, 6).map((x) => x.from).join("、"), after: numbered.slice(0, 6).map((x) => x.to).join("、") });
  // 稿子在导出之后又改过的，按段叠加文字，格式带不过来：有修订标记的、没有标记的（真 Word 往返：没开修订时的加粗既没带过来也没提示）都要说
  const quiet = i.same ? 0 : quietFormats(i.base, marked.docx, toBase, baseProj, N);
  const lostFormats = i.same ? 0 : Math.max(0, N.format_changes - baseProj.format_changes) + quiet;
  if (lostFormats > 0) add({ kind: "format_lost", block: null, where: `格式调整 ${lostFormats} 处`, before: "", after: "稿子在导出之后又改过，格式调整没有带过来，需要的请在 Word 里重新设", todo: true });

  // 批注
  const had = sameComments(baseProj.comments, N.comments);
  const newComments: ImportedComment[] = N.comments.filter((c) => !had.has(c.id)).map((c) => {
    // 附在修改上的理由跟着那处修改走，也作为批注列出来
    return { author: c.author, date: c.date, text: c.text, quote: c.quote, block: c.block === null ? null : place(c.block), resolved: c.resolved };
  });

  // 逐段归类
  const counts = { mine: 0, theirs: 0, both: 0, same: 0 };
  const conflicts: MergeConflict[] = [];
  const steps: Step[] = [];
  const conflictSteps: Prepared["conflictSteps"] = new Map();
  const changed = (b: BlockView, n: number): boolean => {
    const k = toBase[n];
    return fresh(b).length > 0 || k === null || k === undefined || baseProj.blocks[k]!.text !== b.text;
  };
  if (!curProj) {
    counts.theirs = N.blocks.filter((b, n) => (b.text.trim() || b.base.trim()) && changed(b, n)).length;
  } else {
    const mineOf = (k: number): { c: number | null; text: string | null; changed: boolean } => {
      const c = curOf.get(k) ?? null;
      const o = baseProj.blocks[k]!;
      const text = c === null ? null : shown(curProj.blocks[c]!);
      return { c, text, changed: c === null ? o.text.trim() !== "" : text !== shown(o) };
    };
    baseProj.blocks.forEach((o, k) => {
      if (!o.text.trim() && !o.base.trim() && !(fromBase.has(k) && N.blocks[fromBase.get(k)!]!.text.trim())) return;
      const n = fromBase.get(k);
      const m = mineOf(k);
      const tb = n === undefined ? null : N.blocks[n]!;
      const theirs = tb ? shown(tb) : null;
      const theirsChanged = tb ? fresh(tb).length > 0 || theirs !== shown(o) : o.text.trim() !== "";
      if (!theirsChanged) {
        if (m.changed) counts.mine++;
        return;
      }
      const mine = fresh(tb ?? o);
      const author = mine[0]?.author ?? i.author;
      const row = mine.find((c) => c.kind === "delete_row" || c.kind === "insert_row");
      const item: LookItem = { id: "", kind: "manual", block: m.c, where: `${tb ? pNo(N, n!) : pNo(baseProj, k)}的修改叠不到现在的稿子上`, before: clip(o.text), after: clip(theirs ?? "（删除）"), todo: true };
      const stages = tb ? stagesOf(tb, fresh(tb)) : undefined;
      const step = (at: number): Step => (theirs === null ? { at, kind: "delete", lines: [], author, look: item, comment: mine[0]?.comment } : { at, kind: "edit", lines: [theirs], author, look: item, ...(stages ? { stages } : {}), comment: mine[0]?.comment });
      if (!m.changed && m.c !== null) {
        counts.theirs++;
        if (row) {
          add({ ...item, where: `表格里整行${row.kind === "delete_row" ? "删除" : "新增"}，叠不到现在的稿子上` });
          return;
        }
        steps.push(step(m.c));
        return;
      }
      if (m.text === theirs || (m.text !== null && theirs !== null && norm(m.text) === norm(theirs))) {
        counts.same++;
        return;
      }
      counts.both++;
      const id = `x${conflicts.length + 1}`;
      conflicts.push({ id, block: m.c, base: o.text, theirs, mine: m.text, merged: theirs !== null && m.text !== null ? mergeText(o.text, theirs, m.text) : null, author });
      let anchor = k - 1;
      while (anchor >= 0 && !curOf.has(anchor)) anchor--;
      conflictSteps.set(id, { theirs: m.c === null ? (theirs === null ? null : { at: anchor < 0 ? 0 : curOf.get(anchor)!, kind: "insert", lines: [theirs], author, look: item }) : step(m.c), block: m.c, after: anchor < 0 ? null : curOf.get(anchor)! });
    });
    // 对方新加的段
    let run: Step | null = null;
    const rows = new Set<string>();
    N.blocks.forEach((b, n) => {
      if (toBase[n] !== null && toBase[n] !== undefined) {
        run = null;
        return;
      }
      if (!b.text.trim() || !changed(b, n)) return;
      counts.theirs++;
      const author = fresh(b)[0]?.author ?? i.author;
      const item: LookItem = { id: "", kind: "manual", block: null, where: "新加的内容叠不到现在的稿子上", before: "", after: clip(b.text), todo: true };
      if (b.cell) {
        const r = `${b.cell.table}-${b.cell.row}`;
        if (!rows.has(r)) {
          rows.add(r);
          add({ ...item, where: `第 ${b.cell.table + 1} 张表新加的一行，叠不到现在的稿子上`, after: clip(N.blocks.filter((x) => x.cell?.table === b.cell!.table && x.cell.row === b.cell!.row).map((x) => x.text).join("｜")) });
        }
        return;
      }
      if (run && run.author === author) {
        run.lines.push(b.text);
        run.look.after = clip(run.lines.join("\n"));
        return;
      }
      let k = n - 1;
      while (k >= 0 && (toBase[k] === null || toBase[k] === undefined || !curOf.has(toBase[k]!))) k--;
      const at = k < 0 ? null : curOf.get(toBase[k]!)!;
      if (at === null || curProj.blocks[at]!.cell) {
        add(item);
        return;
      }
      run = { at, kind: "insert", lines: [b.text], author, look: item, comment: fresh(b)[0]?.comment };
      steps.push(run);
    });
  }

  const authors = new Map(named.authors);
  const filled = filledRaw.length;
  const hit = N.blocks.filter((b, n) => b.base.trim() && toBase[n] !== null && toBase[n] !== undefined).length;
  const total = N.blocks.filter((b) => b.base.trim()).length;
  return {
    plan: {
      direct: i.same,
      look,
      conflicts,
      counts,
      authors: [...authors].map(([name, c]) => ({ name, ...c })).sort((a, b) => b.changes - a.changes),
      comments: newComments,
      changes: N.blocks.reduce((s, b) => s + fresh(b).length, 0),
      format_changes: N.format_changes,
      aligned: filled === 0 || total === 0 ? 1 : hit / total,
    },
    incoming: marked.docx,
    steps,
    conflictSteps,
    newComments,
  };
}

/** 一段里几个人改过时，按人一层层叠上去的文字。 */
function stagesOf(b: BlockView, mine: readonly BlockChange[]): { author: string; text: string }[] | undefined {
  const authors = [...new Set(mine.filter((c) => c.kind === "edit").map((c) => c.author))];
  if (authors.length < 2) return undefined;
  const who = new Map(b.changes.map((c) => [c.id, c.author]));
  const fresh = new Set(mine.map((c) => c.id));
  return authors.map((author, i) => ({
    author,
    text: b.spans.filter((s) => {
      if (!s.c || !fresh.has(s.c)) return s.k !== "del";
      const done = authors.indexOf(who.get(s.c)!) <= i;
      return s.k === "ins" ? done : !done;
    }).map((s) => s.t).join(""),
  }));
}

/** 给律师看的导入计划；不改任何东西。 */
export const planImport = (i: MergeInput): MergePlan => prepare(i).plan;

export interface MergeResult {
  docx: Buffer;
  plan: MergePlan;
  /** 实际没能写进去、转成意见的（计划里标了 todo 的，加上写的时候才发现写不进去的） */
  todo: LookItem[];
  comments: ImportedComment[];
}

/** 按计划与逐段取舍生成新版本的文件。两边都动过的段没有全部取舍完的不生成。 */
export function applyImport(i: MergeInput, choices: ReadonlyMap<string, ConflictChoice>): MergeResult {
  const p = prepare(i);
  const open = p.plan.conflicts.filter((c) => !choices.has(c.id));
  if (open.length > 0) throw new DomainError("validation", `还有 ${open.length} 段两边都改过，需要逐段选`, 422, { conflicts: open.map((c) => c.id) });
  const todo = p.plan.look.filter((x) => x.todo);
  if (i.same) return { docx: p.incoming, plan: p.plan, todo, comments: p.newComments };
  let out = i.current;
  const steps: Step[] = [...p.steps];
  for (const c of p.plan.conflicts) {
    const choice = choices.get(c.id)!;
    const s = p.conflictSteps.get(c.id)!;
    if (choice.take === "theirs" && s.theirs) steps.push(s.theirs);
    else if (choice.take === "text") {
      const text = choice.text.replace(/[\r\n]+/g, "");
      if (text.length > 20_000) throw new DomainError("validation", "一段文字太长了（上限 2 万字）", 422);
      const look: LookItem = { id: "", kind: "manual", block: c.block, where: "两边都改过的一段写不进去", before: clip(c.mine ?? ""), after: clip(text), todo: true };
      if (s.block === null) steps.push({ at: s.after ?? 0, kind: "insert", lines: [text], author: c.author, look });
      else steps.push(text ? { at: s.block, kind: "edit", lines: [text], author: c.author, look } : { at: s.block, kind: "delete", lines: [], author: c.author, look });
    }
  }
  // 从后往前写；同一位置先插后改，前面段落的位置不变
  const cur = projectDocx(i.current);
  const order = steps.map((s, n) => ({ s, n })).sort((a, b) => b.s.at - a.s.at || (a.s.kind === "insert" ? 0 : 1) - (b.s.kind === "insert" ? 0 : 1) || b.n - a.n);
  for (const { s } of order) {
    try {
      out = writeStep(out, s);
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      todo.push({ ...s.look, id: `w${todo.length + 1}` });
    }
  }
  // 批注：挂到现在的版本对应的段上；对不上的在意见列表里照样有
  out = addComments(out, p.newComments.filter((c) => c.block !== null && c.block < cur.blocks.length).map((c) => ({ ...c, key: blockKeyText(cur, c.block!) })));
  return { docx: out, plan: p.plan, todo, comments: p.newComments };
}

const blockKeyText = (p: DocProjection, k: number): { base: string; nth: number } => {
  const base = p.blocks[k]!.base;
  return { base, nth: p.blocks.slice(0, k).filter((b) => b.base === base).length };
};

function writeStep(docx: Buffer, s: Step): Buffer {
  const who = { author: s.author };
  if (s.kind === "insert") return insertBlocksAfter(docx, s.at, s.lines, who);
  const clear = (d: Buffer): Buffer => {
    const cs = projectDocx(d).blocks[s.at]!.changes;
    return cs.length > 0 ? resolveChanges(d, cs.map((c) => ({ id: c.id, action: "reject" as const }))) : d;
  };
  if (s.kind === "delete") {
    try {
      return deleteBlock(docx, s.at, who);
    } catch (e) {
      if ((e as DomainError).code !== "pending_change") throw e;
      return deleteBlock(clear(docx), s.at, who);
    }
  }
  try {
    let out = docx;
    for (const g of s.stages ?? [{ author: s.author, text: s.lines[0]! }]) out = editBlockText(out, s.at, g.text, { author: g.author });
    return out;
  } catch (e) {
    if ((e as DomainError).code !== "pending_change") throw e;
    // 落在还没处理的修改里：这一段先退回原文，再整段写成对方的文字（原来那处修改的字已经包含在三份比较里给律师看过）
    return editBlockText(clear(docx), s.at, s.lines[0]!, who);
  }
}

/** 在段落上挂批注（套住引用的字；找不到的套整段）。 */
export function addComments(docx: Buffer, list: readonly { author: string; date: string | null; text: string; quote: string; resolved?: boolean; key: { base: string; nth: number } }[]): Buffer {
  if (list.length === 0) return docx;
  const files = readZipEntries(docx);
  let xml = files.get("word/document.xml")!.toString("utf8");
  let next = 1;
  for (const [n, d] of files) if (/^word\/[^/]+\.xml$/.test(n)) for (const m of d.toString("utf8").matchAll(/w:id="(\d+)"/g)) next = Math.max(next, Number(m[1]) + 1);
  const bodies: string[] = [];
  const done: string[] = [];
  for (const c of list) {
    const ps = mapParagraphs(xml);
    const p = ps.filter((x) => x.segments.filter((s) => !s.inserted).map((s) => s.text).join("") === c.key.base)[c.key.nth];
    if (!p || p.segments.length === 0) continue;
    const q = c.quote.split("\n")[0] ?? "";
    const at = q ? p.text.indexOf(q) : -1;
    const segs = p.segments.filter((s) => !s.deleted);
    const inside = at >= 0 ? segs.filter((s) => s.start < at + q.length && s.end > at) : segs;
    const pick = inside.length > 0 ? inside : p.segments;
    // 修订里的 run 外面包着 w:ins / w:del：标记放在它们外面
    const px = xml.slice(p.xmlStart, p.xmlEnd);
    const outer = (pos: number, end: boolean): number => {
      for (const t of ["w:ins", "w:del", "w:moveTo", "w:moveFrom", "w:hyperlink", "w:sdt", "w:smartTag"])
        for (let e = findElement(px, t); e; e = findElement(px, t, e.end)) if (p.xmlStart + e.start <= pos && p.xmlStart + e.end >= pos && !/^<[^>]*\/>$/.test(px.slice(e.start, e.end))) return p.xmlStart + (end ? e.end : e.start);
      return pos;
    };
    const s0 = outer(pick[0]!.runXmlStart, false);
    const e0 = outer(pick[pick.length - 1]!.runXmlEnd, true);
    const id = next++;
    const paraId = (0x10000000 + (id % 0x0fffffff)).toString(16).toUpperCase().padStart(8, "0");
    if (c.resolved) done.push(paraId);
    bodies.push(`<w:comment w:id="${id}" w:author="${escapeXml(c.author)}" w:date="${escapeXml(c.date ?? new Date().toISOString())}"><w:p xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" w14:paraId="${paraId}"><w:r><w:t xml:space="preserve">${escapeXml(c.text)}</w:t></w:r></w:p></w:comment>`);
    xml = `${xml.slice(0, s0)}<w:commentRangeStart w:id="${id}"/>${xml.slice(s0, e0)}<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>${xml.slice(e0)}`;
  }
  if (bodies.length === 0) return docx;
  assertWellFormed(xml, "word/document.xml");
  files.set("word/document.xml", Buffer.from(xml, "utf8"));
  ensureCommentsInfrastructure(files);
  const cx = files.get("word/comments.xml")?.toString("utf8") ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:comments>`;
  const nx = /<w:comments\b[^>]*\/>/.test(cx) ? cx.replace(/<w:comments\b([^>]*)\/>/, (_m, a: string) => `<w:comments${a}>${bodies.join("")}</w:comments>`) : cx.replace(/<\/w:comments>/, `${bodies.join("")}</w:comments>`);
  assertWellFormed(nx, "word/comments.xml");
  files.set("word/comments.xml", Buffer.from(nx, "utf8"));
  return markCommentsDone(pack(docx, files), done);
}

/**
 * 把处理过的批注标成“已解决”（不删除）。keys：commentKey。没有段落编号（w14:paraId）的批注先补编号。
 */
export function resolveComments(docx: Buffer, keys: ReadonlySet<string>): Buffer {
  if (keys.size === 0) return docx;
  const all = projectDocx(docx).comments;
  const open = all.filter((c) => !c.resolved);
  const loose = (k: string): string => k.split(".")[0]!;
  const ids = new Set(open.filter((c) => keys.has(commentKey(c))).map((c) => c.id));
  // 那句话后来改过、套住的文字对不上的：同一个人同一分钟写的同样的字只剩一条时认它，有几条就分不清是哪一条，都不标
  for (const key of keys) {
    // 已解决的同类也算进条数：剩下唯一一条没处理的，不能认成已处理的那条
    const same = all.filter((c) => loose(commentKey(c)) === loose(key));
    if (same.length === 1 && !same[0]!.resolved) ids.add(same[0]!.id);
  }
  if (ids.size === 0) return docx;
  const files = readZipEntries(docx);
  const paraIds: string[] = [];
  let n = 0x20000000;
  let cx = files.get("word/comments.xml")!.toString("utf8");
  cx = cx.replace(/<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g, (el, attrs: string, inner: string) => {
    if (!ids.has(Number(/\bw:id="(\d+)"/.exec(attrs)?.[1]))) return el;
    const opens = [...inner.matchAll(/<w:p\b[^>]*>/g)];
    const last = opens[opens.length - 1];
    if (!last) return el;
    const have = /w14:paraId="([0-9A-Fa-f]+)"/.exec(last[0])?.[1];
    if (have) {
      paraIds.push(have.toUpperCase());
      return el;
    }
    const id = (n++).toString(16).toUpperCase();
    paraIds.push(id);
    const tag = last[0].replace(/^<w:p\b/, `<w:p xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" w14:paraId="${id}"`);
    return `<w:comment${attrs}>${inner.slice(0, last.index!)}${tag}${inner.slice(last.index! + last[0].length)}</w:comment>`;
  });
  files.set("word/comments.xml", Buffer.from(cx, "utf8"));
  return markCommentsDone(pack(docx, files), paraIds);
}

function markCommentsDone(docx: Buffer, paraIds: readonly string[]): Buffer {
  if (paraIds.length === 0) return docx;
  const files = readZipEntries(docx);
  const name = "word/commentsExtended.xml";
  let xml = files.get(name)?.toString("utf8");
  if (!xml) {
    xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"></w15:commentsEx>`;
    const relsName = "word/_rels/document.xml.rels";
    const rels = files.get(relsName)!.toString("utf8");
    const rid = Math.max(0, ...[...rels.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]))) + 1;
    files.set(relsName, Buffer.from(rels.replace(/<\/Relationships>\s*$/, `<Relationship Id="rId${rid}" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/></Relationships>`), "utf8"));
    const ct = files.get("[Content_Types].xml")!.toString("utf8");
    files.set("[Content_Types].xml", Buffer.from(ct.replace(/<\/Types>\s*$/, `<Override PartName="/${name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/></Types>`), "utf8"));
  }
  for (const id of paraIds) {
    const re = new RegExp(`<w15:commentEx\\b[^>]*w15:paraId="${id}"[^>]*/>`, "i");
    const hit: string | undefined = re.exec(xml)?.[0];
    if (hit) xml = xml.replace(hit, /w15:done="/.test(hit) ? hit.replace(/w15:done="[^"]*"/, `w15:done="1"`) : hit.replace(/\/>$/, ` w15:done="1"/>`));
    else xml = /<w15:commentsEx\b[^>]*\/>/.test(xml) ? xml.replace(/<w15:commentsEx\b([^>]*)\/>/, (_m, a: string) => `<w15:commentsEx${a}><w15:commentEx w15:paraId="${id}" w15:done="1"/></w15:commentsEx>`) : xml.replace(/<\/w15:commentsEx>/, `<w15:commentEx w15:paraId="${id}" w15:done="1"/></w15:commentsEx>`);
  }
  assertWellFormed(xml, name);
  files.set(name, Buffer.from(xml, "utf8"));
  return pack(docx, files);
}

/** 两份 Word 有多像（有字的段落里，多少段能在另一份里找到几乎一样的）：拖进材料区的文件是不是某份成果的修改稿。 */
export function docSimilarity(a: Buffer, b: Buffer): number {
  const read = (d: Buffer): string[] => {
    const xml = readZipEntries(d).get("word/document.xml")?.toString("utf8") ?? "";
    return mapParagraphs(xml).map((p) => norm(p.segments.filter((s) => !s.inserted).map((s) => s.text).join(""))).filter((t) => t.length >= 6);
  };
  const x = read(a);
  const y = read(b);
  if (x.length < 3 || y.length < 3) return 0;
  const set = new Set(x);
  let hit = 0;
  for (const t of y) if (set.has(t) || x.some((s) => Math.abs(s.length - t.length) <= Math.max(20, t.length * 0.5) && textSimilarity(s, t) >= 0.8)) hit++;
  return hit / Math.max(x.length, y.length);
}


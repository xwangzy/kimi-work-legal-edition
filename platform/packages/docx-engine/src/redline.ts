/**
 * 由两份定稿比较生成带痕迹的修订稿（V55 B1b 甲：对外版带痕迹的那一种；04 §3.4、06 §5.5）。
 *
 * 以新稿为底：新稿的格式、表格、编号原样；与基准不同的文字标成插入，基准里有而新稿没有的补成删除。全部接受等于新稿，全部拒绝回到基准文字。
 * 中间过程（谁先改成什么、又改回去、写给律师的理由）不在里面——对方只看得到“上一次发出的 → 这一次发出的”。
 */
import { DomainError } from "@zr-legal/domain";
import { readZipEntries, writeZip } from "./zip.ts";
import { enclosingElement, escapeXml, findElement, mapParagraph, mapParagraphs, paragraphCells, removeElements, splitParagraphRuns, type ParagraphMap } from "./textmap.ts";
import { assertWellFormed, changeHunks, markParagraphDeleted } from "./revise.ts";
import { alignItems, type AlignItem } from "./align.ts";
import { keepHouseMark } from "./house-style.ts";

export interface RedlineResult {
  docx: Buffer;
  stats: { modified: number; added: number; deleted: number };
  /** 页眉、页脚、脚注里的文字有变化，没有标痕迹（提醒律师另行告知） */
  unmarked: string[];
}

interface Edit {
  at: number;
  end: number;
  xml: string;
}

/** 文字片段写成 run 内容（制表符、换行还原成对应元素）。 */
function runContent(text: string, deleted: boolean): string {
  const tag = deleted ? "w:delText" : "w:t";
  return text
    .split(/([\t\n])/)
    .map((t) => (t === "" ? "" : t === "\t" ? "<w:tab/>" : t === "\n" ? "<w:br/>" : `<${tag} xml:space="preserve">${escapeXml(t)}</${tag}>`))
    .join("");
}

/** 把一段里现有的文字全部改成删除：run 外面套 w:del。图片、域、脚注引用等不带过去。 */
function deletedParagraph(pXml: string, mark: () => string, id: () => number, who: { author: string; date: string }): string {
  const p = mapParagraph(pXml, 0, 0);
  const open = /^<w:p\b[^>]*>/.exec(pXml)![0].replace(/\s*\/>$/, ">").replace(/\s(?:w14:paraId|w14:textId)="[^"]*"/g, "");
  const e = findElement(pXml, "w:pPr", open.length);
  const pPr = e && /^\s*$/.test(pXml.slice(/^<w:p\b[^>]*>/.exec(pXml)![0].length, e.start)) ? removeElements(pXml.slice(e.start, e.end), ["w:sectPr", "w:rPr", "w:pPrChange"]) : "";
  const runs = p.segments.filter((s) => !s.deleted).map((s) => `<w:r>${s.rPr ? removeElements(s.rPr, ["w:rPrChange"]) : ""}${runContent(s.text, true)}</w:r>`).join("");
  const bare = `${open}${pPr}${runs ? `<w:del ${mark()}>${runs}</w:del>` : ""}</w:p>`;
  return markParagraphDeleted(bare, id(), who.author, who.date);
}

/** 整段标成插入。 */
function insertedParagraph(pXml: string, mark: () => string): string {
  let xml = pXml.endsWith("/>") && !pXml.includes("</w:p>") ? pXml.replace(/\s*\/>$/, "></w:p>") : splitParagraphRuns(pXml, { xmlStart: 0, xmlEnd: pXml.length });
  const p = mapParagraph(xml, 0, 0);
  const runs = [...new Map(p.segments.map((s) => [s.runXmlStart, s.runXmlEnd]))].sort((a, b) => b[0] - a[0]);
  for (const [s, e] of runs) xml = `${xml.slice(0, s)}<w:ins ${mark()}>${xml.slice(s, e)}</w:ins>${xml.slice(e)}`;
  return withMarkIns(xml, `<w:ins ${mark()}/>`);
}

function withMarkIns(pXml: string, tag: string): string {
  const open = /^<w:p\b[^>]*>/.exec(pXml)![0];
  const e = findElement(pXml, "w:pPr", open.length);
  if (!e || !/^\s*$/.test(pXml.slice(open.length, e.start))) return `${open}<w:pPr><w:rPr>${tag}</w:rPr></w:pPr>${pXml.slice(open.length)}`;
  const pPr = pXml.slice(e.start, e.end);
  if (/<w:sectPr\b/.test(pPr)) return pXml;
  let next: string;
  if (/^<w:pPr\b[^>]*\/>$/.test(pPr)) next = `<w:pPr><w:rPr>${tag}</w:rPr></w:pPr>`;
  else {
    const r = findElement(pPr, "w:rPr");
    if (r) {
      const rXml = pPr.slice(r.start, r.end);
      next = pPr.slice(0, r.start) + (rXml.endsWith("/>") && !rXml.includes("</w:rPr>") ? `<w:rPr>${tag}</w:rPr>` : rXml.replace(/^<w:rPr\b[^>]*>/, (o) => o + tag)) + pPr.slice(r.end);
    } else {
      const at = pPr.search(/<w:pPrChange\b|<\/w:pPr>$/);
      next = `${pPr.slice(0, at)}<w:rPr>${tag}</w:rPr>${pPr.slice(at)}`;
    }
  }
  return pXml.slice(0, e.start) + next + pXml.slice(e.end);
}

/** 一段里改了几处字：新增的套插入，去掉的补成删除。 */
function modifiedParagraph(pXml: string, baseText: string, mark: () => string): string {
  let xml = splitParagraphRuns(pXml, { xmlStart: 0, xmlEnd: pXml.length });
  const cur = mapParagraph(xml, 0, 0).text;
  let delta = 0;
  const hunks = changeHunks(baseText, cur).map((h) => {
    const s = h.a0 + delta;
    delta += h.added.length - (h.a1 - h.a0);
    return { s, e: s + h.added.length, removed: baseText.slice(h.a0, h.a1) };
  });
  for (const h of hunks.reverse()) {
    const p = mapParagraph(xml, 0, 0);
    const segs = p.segments.filter((g) => !g.deleted);
    const inside = segs.filter((g) => g.start < h.e && g.end > h.s);
    const near = inside[0] ?? segs.find((g) => g.start <= h.s && g.end > h.s) ?? segs.findLast((g) => g.end <= h.s) ?? segs[0];
    const delRun = h.removed ? `<w:del ${mark()}><w:r>${near?.rPr ? removeElements(near.rPr, ["w:rPrChange"]) : ""}${runContent(h.removed, true)}</w:r></w:del>` : "";
    if (!near) {
      xml = xml.slice(0, xml.length - "</w:p>".length) + delRun + "</w:p>";
      continue;
    }
    const open = (g: (typeof segs)[number]) => /^<w:r\b[^>]*>/.exec(xml.slice(g.runXmlStart, g.runXmlEnd))![0];
    const piece = (g: (typeof segs)[number], t: string) => (t ? `${open(g)}${g.rPr ?? ""}${runContent(t, false)}</w:r>` : "");
    if (inside.length === 0) {
      // 只删不加：在这个位置插一处删除
      if (h.s <= near.start) xml = xml.slice(0, near.runXmlStart) + delRun + xml.slice(near.runXmlStart);
      else if (h.s >= near.end) xml = xml.slice(0, near.runXmlEnd) + delRun + xml.slice(near.runXmlEnd);
      else xml = xml.slice(0, near.runXmlStart) + piece(near, near.text.slice(0, h.s - near.start)) + delRun + piece(near, near.text.slice(h.s - near.start)) + xml.slice(near.runXmlEnd);
      continue;
    }
    for (let k = inside.length - 1; k >= 0; k--) {
      const g = inside[k]!;
      const s = Math.max(h.s, g.start) - g.start;
      const e = Math.min(h.e, g.end) - g.start;
      const whole = s === 0 && e === g.text.length;
      const mid = whole ? xml.slice(g.runXmlStart, g.runXmlEnd) : piece(g, g.text.slice(s, e));
      xml = `${xml.slice(0, g.runXmlStart)}${whole ? "" : piece(g, g.text.slice(0, s))}${k === 0 ? delRun : ""}<w:ins ${mark()}>${mid}</w:ins>${whole ? "" : piece(g, g.text.slice(e))}${xml.slice(g.runXmlEnd)}`;
    }
  }
  return xml;
}

const partText = (files: Map<string, Buffer>, re: RegExp): string =>
  [...files.keys()].filter((n) => re.test(n)).sort().map((n) => mapParagraphs(files.get(n)!.toString("utf8")).map((p) => p.text.trim()).filter(Boolean).join("\n")).join("\n");

const squash = (s: string): string => s.replace(/[\s　]+/g, "");
const hasTracked = (xml: string): boolean => /<w:(?:ins|del|moveFrom|moveTo)\b/.test(xml);

/** 新稿各段怎么看（缺省：定稿，看到什么就是什么）。 */
interface CurrentView {
  /** 拿来和基准比的文字 */
  text: (j: number) => string;
  /** 不参与比较的段（已经标了修订的新增、并进前一段的后半） */
  skip: (j: number) => boolean;
  /** 改写前先把这一段理成可以标痕迹的样子 */
  prepare: (j: number, pXml: string) => string;
}

/** base 与 current 都须是没有修订痕迹的定稿。 */
export function redlineBetween(base: Buffer, current: Buffer, who: { author: string; date?: string | undefined }): RedlineResult {
  return markDifferences(base, current, who, null);
}

/** 一段里文字级的修订全部接受（段落标记上的修订留着）。 */
function acceptRuns(pXml: string): string {
  let xml = removeElements(pXml, ["w:rPrChange"]);
  for (const t of ["w:del", "w:moveFrom"]) {
    const re = new RegExp(`<${t}\\b[^>]*[^/]>`, "g");
    for (let m = re.exec(xml); m; m = re.exec(xml)) {
      const e = findElement(xml, t, m.index);
      if (!e) break;
      xml = xml.slice(0, e.start) + xml.slice(e.end);
      re.lastIndex = e.start;
    }
  }
  return xml.replace(/<w:(?:ins|moveTo)\b(?:[^>]*[^/])?>|<\/w:(?:ins|moveTo)>/g, "").replace(/<w:move(?:From|To)Range(?:Start|End)\b[^>]*\/>/g, "");
}

/**
 * 把没有标修订的改动补标出来（V55 C2 Word 导回）：current 里已有的修订原样留着，拒绝它们之后仍和 base 对不上的地方，记成 who 的修订。
 * base 须是没有修订痕迹的定稿。同一段里既有修订又有没标的改动时，整段重新比对、归到 who 名下。
 */
export function trackSilentChanges(base: Buffer, current: Buffer, who: { author: string; date?: string | undefined }): RedlineResult & { mixed: number } {
  const xml = readZipEntries(current).get("word/document.xml")?.toString("utf8") ?? "";
  const ps = mapParagraphs(xml);
  const original = ps.map((p) => p.segments.filter((s) => !s.inserted).map((s) => s.text).join(""));
  const tracked = ps.map((p) => hasTracked(xml.slice(p.xmlStart, p.xmlEnd)));
  const markInserted = ps.map((p) => {
    const px = xml.slice(p.xmlStart, p.xmlEnd);
    const open = /^<w:p\b[^>]*>/.exec(px)![0];
    const e = findElement(px, "w:pPr", open.length);
    return !!e && /^\s*$/.test(px.slice(open.length, e.start)) && /<w:(?:ins|moveTo)\b[^>]*\/>/.test(px.slice(e.start, e.end));
  });
  // 段落标记是插入的：拒绝之后和下一段是同一段（Word 的规则），文字归到这一组的第一段
  const skip = new Set<number>();
  for (let j = 0; j < ps.length; j++) {
    if (!markInserted[j]) continue;
    let k = j;
    while (k + 1 < ps.length && markInserted[k]) k++;
    const members = Array.from({ length: k - j + 1 }, (_x, n) => j + n);
    const filled = members.filter((m) => original[m] !== "");
    const keep = filled[0] ?? (markInserted[k] ? -1 : k);
    if (keep >= 0) original[keep] = filled.map((m) => original[m]).join("");
    for (const m of members) if (m !== keep) skip.add(m);
    j = k;
  }
  // 整行标了插入的：拒绝之后这一行不存在
  ps.forEach((p, j) => {
    const row = enclosingElement(xml, "tr", p.xmlStart, "inner");
    if (!row) return;
    const tr = findElement(xml.slice(row.start, row.end), "w:trPr");
    if (tr && !xml.slice(row.start, row.start + tr.start).includes("<w:tc") && /<w:ins\b/.test(xml.slice(row.start + tr.start, row.start + tr.end))) skip.add(j);
  });
  let mixed = 0;
  const r = markDifferences(base, current, who, {
    text: (j) => original[j]!,
    skip: (j) => skip.has(j),
    prepare: (j, px) => {
      if (!tracked[j]) return px;
      mixed++;
      return acceptRuns(px);
    },
  });
  return { ...r, mixed };
}

function markDifferences(base: Buffer, current: Buffer, who: { author: string; date?: string | undefined }, view: CurrentView | null): RedlineResult {
  const bf = readZipEntries(base);
  const cf = readZipEntries(current);
  const documentOf = (f: Map<string, Buffer>): string => {
    const x = f.get("word/document.xml");
    if (!x) throw new DomainError("unsupported_file", "DOCX 缺少 word/document.xml", 422);
    return x.toString("utf8");
  };
  const bx = documentOf(bf);
  const cx = documentOf(cf);
  if (hasTracked(bx) || (!view && hasTracked(cx))) throw new DomainError("pending_change", "比较生成修订稿要用两份没有修订痕迹的定稿", 409);
  const bp = mapParagraphs(bx);
  const cp = mapParagraphs(cx);
  const bCells = paragraphCells(bx);
  const cCells = paragraphCells(cx);
  const items = (ps: ParagraphMap[], cells: ReturnType<typeof paragraphCells>): AlignItem[] => ps.map((p, i) => ({ text: p.text, slot: cells[i] ? `${cells[i]!.table}-${cells[i]!.row}-${cells[i]!.col}` : null }));
  const textAt = (j: number): string => (view ? view.text(j) : cp[j]!.text);
  const skipped = (j: number): boolean => view?.skip(j) ?? false;
  // 不参与比较的段抽掉再对齐，免得它们占了别段的位置
  const live = cp.map((_p, j) => j).filter((j) => !skipped(j));
  const all = items(cp, cCells);
  const aligned = alignItems(items(bp, bCells), live.map((j) => ({ text: textAt(j), slot: all[j]!.slot ?? null })));
  const toBase: (number | null)[] = cp.map(() => null);
  live.forEach((j, n) => (toBase[j] = aligned[n]!));
  const toCur = new Map<number, number>();
  toBase.forEach((i, j) => i !== null && toCur.set(i, j));
  const date = who.date ?? new Date().toISOString();
  let next = 1;
  for (const [n, d] of cf) if (/^word\/[^/]+\.xml$/.test(n)) for (const m of d.toString("utf8").matchAll(/w:id="(\d+)"/g)) next = Math.max(next, Number(m[1]) + 1);
  const id = () => next++;
  const author = escapeXml(who.author);
  const mark = () => `w:id="${id()}" w:author="${author}" w:date="${date}"`;
  const edits: Edit[] = [];
  const stats = { modified: 0, added: 0, deleted: 0 };

  // 整行新增
  const rowStart = (xml: string, p: ParagraphMap) => enclosingElement(xml, "tr", p.xmlStart, "inner");
  const newRows = new Map<number, { start: number; end: number }>();
  const rowAll = (xml: string, ps: ParagraphMap[], cells: ReturnType<typeof paragraphCells>, alone: (i: number) => boolean): Map<number, { start: number; end: number; members: number[] }> => {
    const rows = new Map<number, { start: number; end: number; members: number[] }>();
    ps.forEach((p, i) => {
      if (!cells[i]) return;
      const r = rowStart(xml, p);
      if (!r) return;
      const e = rows.get(r.start) ?? { ...r, members: [] };
      e.members.push(i);
      rows.set(r.start, e);
    });
    for (const [k, r] of rows) if (!r.members.every((i) => alone(i) || ps[i]!.text.trim() === "") || !r.members.some((i) => ps[i]!.text.trim() !== "")) rows.delete(k);
    return rows;
  };
  const addedRows = rowAll(cx, cp, cCells, (j) => toBase[j] === null && !skipped(j));
  const inAddedRow = new Set<number>();
  for (const r of addedRows.values()) {
    newRows.set(r.start, r);
    r.members.forEach((i) => inAddedRow.add(i));
    stats.added++;
  }
  const deletedRows = rowAll(bx, bp, bCells, (i) => !toCur.has(i));
  const inDeletedRow = new Set<number>();
  for (const r of deletedRows.values()) r.members.forEach((i) => inDeletedRow.add(i));

  cp.forEach((p, j) => {
    if (skipped(j)) return;
    const i = toBase[j];
    const raw = cx.slice(p.xmlStart, p.xmlEnd);
    const now = textAt(j);
    if (i === null || i === undefined) {
      if (now.trim() === "" && !inAddedRow.has(j)) return;
      if (!inAddedRow.has(j)) stats.added++;
      edits.push({ at: p.xmlStart, end: p.xmlEnd, xml: insertedParagraph(view ? view.prepare(j, raw) : raw, mark) });
      return;
    }
    if (bp[i]!.text === now) return;
    // 补标没有修订标记的改动时，只差空白的不算：别的软件另存一次，空格、分页符的写法就会变
    if (view && squash(bp[i]!.text) === squash(now)) return;
    if (bp[i]!.text.trim() === "" && now.trim() === "") return;
    stats.modified++;
    const px = view ? view.prepare(j, raw) : raw;
    edits.push({ at: p.xmlStart, end: p.xmlEnd, xml: p.text === "" && px.endsWith("/>") && !px.includes("</w:p>") ? modifiedParagraph(px.replace(/\s*\/>$/, "></w:p>"), bp[i]!.text, mark) : modifiedParagraph(px, bp[i]!.text, mark) });
  });
  for (const r of addedRows.values()) {
    const open = /^<w:tr\b[^>]*>/.exec(cx.slice(r.start))![0];
    const rest = cx.slice(r.start + open.length, r.end);
    // 行属性里插入标记放在最前面的既有属性之后（w:ins 在 trPr 的末段）
    const m = /^(\s*(?:<w:tblPrEx\b[\s\S]*?<\/w:tblPrEx>\s*)?)(<w:trPr\b[^>]*\/>|<w:trPr\b[^>]*>[\s\S]*?<\/w:trPr>)?/.exec(rest)!;
    const at = r.start + open.length + m[1]!.length;
    const tr = m[2];
    const tag = `<w:ins ${mark()}/>`;
    edits.push({ at, end: at + (tr?.length ?? 0), xml: !tr ? `<w:trPr>${tag}</w:trPr>` : tr.endsWith("/>") && !tr.includes("</w:trPr>") ? `<w:trPr>${tag}</w:trPr>` : tr.replace(/<\/w:trPr>$/, `${tag}</w:trPr>`) });
  }

  // 基准里有、新稿里没有的：补在前后都认得出的位置上
  const bodyEnd = (() => {
    const b = cx.lastIndexOf("</w:body>");
    const s = /<w:sectPr\b[^>]*(?:\/>|>(?:(?!<w:sectPr)[\s\S])*<\/w:sectPr>)\s*$/.exec(cx.slice(0, b));
    return s ? s.index : b;
  })();
  const doneRows = new Set<number>();
  bp.forEach((p, i) => {
    if (toCur.has(i) || p.text.trim() === "") return;
    const px = bx.slice(p.xmlStart, p.xmlEnd);
    if (inDeletedRow.has(i)) {
      const row = rowStart(bx, p)!;
      if (doneRows.has(row.start)) return;
      doneRows.add(row.start);
      stats.deleted++;
      const tbl = enclosingElement(bx, "tbl", row.start, "inner")!;
      const sibling = (dir: 1 | -1): number | null => {
        for (let k = i + dir; k >= 0 && k < bp.length; k += dir) {
          if (bp[k]!.xmlStart < tbl.start || bp[k]!.xmlStart > tbl.end) return null;
          const c = toCur.get(k);
          if (c !== undefined && cCells[c] && bp[k]!.text.trim() !== "") return c;
        }
        return null;
      };
      const rowXml = (() => {
        let x = bx.slice(row.start, row.end);
        for (const q of mapParagraphs(x).reverse()) x = x.slice(0, q.xmlStart) + deletedParagraph(x.slice(q.xmlStart, q.xmlEnd), mark, id, { author, date }) + x.slice(q.xmlEnd);
        const open = /^<w:tr\b[^>]*>/.exec(x)![0];
        const tag = `<w:del ${mark()}/>`;
        const rest = x.slice(open.length);
        const m = /^(\s*(?:<w:tblPrEx\b[\s\S]*?<\/w:tblPrEx>\s*)?)<w:trPr\b[^>]*>([\s\S]*?)<\/w:trPr>/.exec(rest);
        return m ? open + rest.replace(m[0], m[0]!.replace(/<\/w:trPr>$/, `${tag}</w:trPr>`)) : `${open}<w:trPr>${tag}</w:trPr>${rest}`;
      })();
      const prev = sibling(-1);
      const after = prev === null ? sibling(1) : null;
      if (prev !== null) {
        const r = rowStart(cx, cp[prev]!)!;
        edits.push({ at: r.end, end: r.end, xml: rowXml });
        return;
      }
      if (after !== null) {
        const r = rowStart(cx, cp[after]!)!;
        edits.push({ at: r.start, end: r.start, xml: rowXml });
        return;
      }
      // 整张表都没了：按整张表补回（带删除标记），行逐个放进同一张表
      const at = anchorAt(i);
      const head = bx.slice(tbl.start, bx.indexOf("<w:tr", tbl.start));
      const rows: string[] = [rowXml];
      for (const [s, r] of [...deletedRows].sort((x, y) => x[0] - y[0])) {
        if (s === row.start || r.start < tbl.start || r.end > tbl.end || doneRows.has(s)) continue;
        doneRows.add(s);
        let x = bx.slice(r.start, r.end);
        for (const q of mapParagraphs(x).reverse()) x = x.slice(0, q.xmlStart) + deletedParagraph(x.slice(q.xmlStart, q.xmlEnd), mark, id, { author, date }) + x.slice(q.xmlEnd);
        const open = /^<w:tr\b[^>]*>/.exec(x)![0];
        const tag = `<w:del ${mark()}/>`;
        const rest = x.slice(open.length);
        const m = /^(\s*(?:<w:tblPrEx\b[\s\S]*?<\/w:tblPrEx>\s*)?)<w:trPr\b[^>]*>([\s\S]*?)<\/w:trPr>/.exec(rest);
        rows.push(m ? open + rest.replace(m[0]!, m[0]!.replace(/<\/w:trPr>$/, `${tag}</w:trPr>`)) : `${open}<w:trPr>${tag}</w:trPr>${rest}`);
      }
      edits.push({ at, end: at, xml: `${head}${rows.join("")}</w:tbl>` });
      return;
    }
    stats.deleted++;
    const at = bCells[i] ? cellAnchor(i) : anchorAt(i);
    edits.push({ at, end: at, xml: deletedParagraph(px, mark, id, { author, date }) });
  });

  function anchorAt(i: number): number {
    // 正文：下一处对得上的正文段落之前；对上的在表里时放在表前
    for (let k = i + 1; k < bp.length; k++) {
      const c = toCur.get(k);
      if (c === undefined) continue;
      const t = enclosingElement(cx, "tbl", cp[c]!.xmlStart, "outer");
      return t ? t.start : cp[c]!.xmlStart;
    }
    return bodyEnd;
  }
  function cellAnchor(i: number): number {
    const c = bCells[i]!;
    const same = (k: number) => !!bCells[k] && bCells[k]!.table === c.table && bCells[k]!.row === c.row && bCells[k]!.col === c.col;
    for (let k = i + 1; k < bp.length && same(k); k++) if (toCur.has(k)) return cp[toCur.get(k)!]!.xmlStart;
    for (let k = i - 1; k >= 0 && same(k); k--) if (toCur.has(k)) return cp[toCur.get(k)!]!.xmlStart;
    // 这一格的内容整个换了：放到同一行里对得上的那一格的前面一段
    for (let d = 1; d < bp.length; d++) for (const k of [i - d, i + d]) if (toCur.has(k) && bCells[k]?.table === c.table && bCells[k]!.row === c.row) return cp[toCur.get(k)!]!.xmlStart;
    return anchorAt(i);
  }

  // 同一位置的插入保持次序；替换与插入从后往前写
  const ordered = edits.map((e, n) => ({ ...e, n })).sort((a, b) => b.at - a.at || b.end - a.end || b.n - a.n);
  let out = cx;
  for (const e of ordered) out = out.slice(0, e.at) + e.xml + out.slice(e.end);
  assertWellFormed(out, "word/document.xml");
  cf.set("word/document.xml", Buffer.from(out, "utf8"));
  const unmarked: string[] = [];
  for (const [label, re] of [["页眉页脚", /^word\/(?:header|footer)\d*\.xml$/], ["脚注或尾注", /^word\/(?:footnotes|endnotes)\.xml$/]] as const) if (partText(bf, re) !== partText(cf, re)) unmarked.push(label);
  return { docx: keepHouseMark(current, writeZip([...cf.entries()].map(([name, data]) => ({ name, data })))), stats, unmarked };
}

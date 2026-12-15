/**
 * 生成内容标识（V55 G0 ③；04 方案 §3.5、§10.1）。
 *
 * - 显式：内部稿在文件里看得见——Word 页眉、Excel 首个工作表顶部一行（冻结窗格随之下移）、PPT 首页角标、文本首行；
 * - 隐式：文件属性里一条按 GB 45438—2025 附录写法的 AIGC 记录（生成服务、产出编号），内部版与对外版都带；
 * - 内部版 Word 另在文件属性里记基准版本编号（导回时三方比对用，04 §5.2）。
 * 纯函数；不改正文文字。
 */
import { readZipEntries, writeZip } from "./zip.ts";
import { escapeXml, findElement, unescapeXml } from "./textmap.ts";

export const INTERNAL_MARK = "AI 辅助 · 内部稿";
/** 标识日志上线前的对外版末页那一行（06 §11）。 */
export const EXTERNAL_CREATOR = "由 AI 辅助生成";
export const EXTERNAL_VISIBLE_MARK = "本文件含人工智能生成内容";
const PRODUCER = "Kimi Work Legal（中软）";
const PROP_AIGC = "AIGC";
export const PROP_BASE = "KwlBaseline";

export interface AigcInfo {
  /** 产出编号：成果版本编号的摘要，不含事项信息 */
  produceId: string;
  /** 对外版：传播者一栏写律所；内部版留空 */
  propagator?: string | undefined;
}

export function aigcRecord(i: AigcInfo): string {
  return JSON.stringify({ Label: "1", ContentProducer: PRODUCER, ProduceID: i.produceId, ReservedCode1: "", ContentPropagator: i.propagator ?? "", PropagateID: i.propagator ? i.produceId : "", ReservedCode2: "" });
}

const CT_CUSTOM = "application/vnd.openxmlformats-officedocument.custom-properties+xml";
const REL_CUSTOM = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";

/** 写一条自定义文件属性（docProps/custom.xml；Word、Excel、PPT 通用）。value 为 null 时删掉这一条。 */
export function setCustomProp(files: Map<string, Buffer>, name: string, value: string | null): void {
  const part = "docProps/custom.xml";
  let xml = files.get(part)?.toString("utf8") ?? null;
  if (xml === null && value === null) return;
  xml ??= `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"></Properties>`;
  if (/<Properties\b[^>]*\/>\s*$/.test(xml)) xml = xml.replace(/\/>\s*$/, "></Properties>");
  xml = xml.replace(new RegExp(`<property\\b[^>]*\\bname="${name}"[^>]*>[\\s\\S]*?</property>`, "g"), "");
  if (value !== null) {
    const pid = Math.max(1, ...[...xml.matchAll(/\bpid="(\d+)"/g)].map((m) => Number(m[1]))) + 1;
    xml = xml.replace(/<\/Properties>\s*$/, `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${pid}" name="${escapeXml(name)}"><vt:lpwstr xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${escapeXml(value)}</vt:lpwstr></property></Properties>`);
  }
  files.set(part, Buffer.from(xml, "utf8"));
  const ct = files.get("[Content_Types].xml")?.toString("utf8");
  if (ct && !ct.includes("/docProps/custom.xml")) files.set("[Content_Types].xml", Buffer.from(ct.replace(/<\/Types>\s*$/, `<Override PartName="/docProps/custom.xml" ContentType="${CT_CUSTOM}"/></Types>`), "utf8"));
  const rels = files.get("_rels/.rels")?.toString("utf8");
  if (rels && !rels.includes("custom-properties")) {
    const id = Math.max(0, ...[...rels.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]))) + 1;
    files.set("_rels/.rels", Buffer.from(rels.replace(/<\/Relationships>\s*$/, `<Relationship Id="rId${id}" Type="${REL_CUSTOM}" Target="docProps/custom.xml"/></Relationships>`), "utf8"));
  }
}

export function readCustomProp(buf: Buffer, name: string): string | null {
  try {
    const xml = readZipEntries(buf).get("docProps/custom.xml")?.toString("utf8");
    if (!xml) return null;
    const m = new RegExp(`<property\\b[^>]*\\bname="${name}"[^>]*>[\\s\\S]*?<vt:lpwstr[^>]*>([\\s\\S]*?)</vt:lpwstr>`).exec(xml);
    return m ? unescapeXml(m[1]!) : null;
  } catch {
    return null;
  }
}

/** 内部版 Word 里记的基准版本编号。 */
export const readBaseline = (docx: Buffer): string | null => readCustomProp(docx, PROP_BASE);
export const readAigc = (file: Buffer): string | null => readCustomProp(file, PROP_AIGC);

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MARK_PART = "word/headerKwlMark.xml";
const markParagraph = (text: string) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:color w:val="C00000"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;

/** 给 Word 每一种页眉加一行内部稿标识：已有的页眉在最前面加一段，没有的新建。 */
function markDocxHeaders(files: Map<string, Buffer>, text: string): void {
  const docName = "word/document.xml";
  let xml = files.get(docName)?.toString("utf8");
  if (xml === undefined) return;
  const relsName = "word/_rels/document.xml.rels";
  let rels = files.get(relsName)?.toString("utf8") ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
  const para = markParagraph(text);
  for (const [name, data] of files) {
    if (!/^word\/header\d*\.xml$/.test(name)) continue;
    const h = data.toString("utf8");
    if (h.includes(escapeXml(text))) continue;
    const open = /<w:hdr\b[^>]*>/.exec(h);
    if (!open) continue;
    const self = open[0].endsWith("/>");
    files.set(name, Buffer.from(self ? h.replace(open[0], `${open[0].replace(/\s*\/>$/, ">")}${para}</w:hdr>`) : h.slice(0, open.index + open[0].length) + para + h.slice(open.index + open[0].length), "utf8"));
  }
  // 各节缺哪种页眉就补哪种（首页不同、奇偶页不同时也都要有）
  const evenOdd = /<w:evenAndOddHeaders\b(?![^>]*w:val="(?:0|false)")/.test(files.get("word/settings.xml")?.toString("utf8") ?? "");
  let rid: string | null = null;
  const ensure = () => {
    if (rid) return rid;
    files.set(MARK_PART, Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:hdr xmlns:w="${W}">${para}</w:hdr>`, "utf8"));
    const n = Math.max(0, ...[...rels.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]))) + 1;
    rid = `rId${n}`;
    rels = rels.replace(/<\/Relationships>\s*$/, `<Relationship Id="${rid}" Type="${R}/header" Target="headerKwlMark.xml"/></Relationships>`);
    const ct = files.get("[Content_Types].xml")?.toString("utf8");
    if (ct && !ct.includes("headerKwlMark")) files.set("[Content_Types].xml", Buffer.from(ct.replace(/<\/Types>\s*$/, `<Override PartName="/${MARK_PART}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>`), "utf8"));
    return rid;
  };
  if (!/<w:sectPr\b/.test(xml)) xml = xml.replace(/<\/w:body>/, `<w:sectPr></w:sectPr></w:body>`);
  let firstSection = true;
  xml = xml.replace(/<w:sectPr\b[^>]*\/>|<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g, (sect) => {
    const open = /^<w:sectPr\b[^>]*>/.exec(sect)![0];
    const body = sect.endsWith("/>") && open === sect ? "" : sect.slice(open.length, sect.length - "</w:sectPr>".length);
    const has = (t: string) => new RegExp(`<w:headerReference\\b[^>]*w:type="${t}"`).test(body);
    const need: string[] = [];
    // 后面各节没写页眉引用的沿用前一节，不必补；写了一部分的补齐
    const own = /<w:headerReference\b/.test(body);
    if (firstSection || own) {
      if (!has("default")) need.push("default");
      if (/<w:titlePg\b(?![^>]*w:val="(?:0|false)")/.test(body) && !has("first")) need.push("first");
      if (evenOdd && !has("even")) need.push("even");
    } else if (/<w:titlePg\b(?![^>]*w:val="(?:0|false)")/.test(body)) need.push("first");
    firstSection = false;
    if (need.length === 0) return sect;
    const refs = need.map((t) => `<w:headerReference w:type="${t}" r:id="${ensure()}"/>`).join("");
    return `${open.replace(/\s*\/>$/, ">")}${refs}${body}</w:sectPr>`;
  });
  if (rid) {
    if (!/xmlns:r=/.test(/<w:document\b[^>]*>/.exec(xml)?.[0] ?? "")) xml = xml.replace(/<w:document\b/, `<w:document xmlns:r="${R}"`);
    files.set(relsName, Buffer.from(rels, "utf8"));
  }
  files.set(docName, Buffer.from(xml, "utf8"));
}

const colNum = (s: string) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

/** 公式里指向被下移的那张表的引用，行号加一。own：公式就在这张表里（没写表名的也算）。 */
export function shiftFormula(f: string, sheet: string, own: boolean): string {
  // 先把文字常量切出来不动
  return f
    .split(/("(?:[^"]|"")*")/)
    .map((seg, i) => {
      if (i % 2 === 1) return seg;
      return seg.replace(/((?:'(?:[^']|'')+'|[A-Za-z_一-龥][\w.一-龥]*)!)?(\$?[A-Z]{1,3}\$?\d{1,7})(:\$?[A-Z]{1,3}\$?\d{1,7})?(?![\w(])/g, (m, q: string | undefined, a: string, b: string | undefined, at: number, all: string) => {
        if (at > 0 && /[\w.$]/.test(all[at - 1]!)) return m;
        const name = q ? q.slice(0, -1).replace(/^'|'$/g, "").replace(/''/g, "'") : null;
        if (name === null ? !own : name !== sheet) return m;
        const bump = (r: string) => r.replace(/(\d+)$/, (d) => String(Number(d) + 1));
        return `${q ?? ""}${bump(a)}${b ? `:${bump(b.slice(1))}` : ""}`;
      });
    })
    .join("");
}

const bumpRange = (ref: string): string => ref.replace(/(\$?[A-Z]{1,3}\$?)(\d+)/g, (_m, c: string, n: string) => `${c}${Number(n) + 1}`);

/** Excel 首个工作表顶部加一行标识，其余各行下移一行；冻结窗格、合并、筛选、公式、打印标题随之调整。 */
function markXlsxFirstRow(files: Map<string, Buffer>, text: string): void {
  const wbName = "xl/workbook.xml";
  let wb = files.get(wbName)?.toString("utf8");
  const rels = files.get("xl/_rels/workbook.xml.rels")?.toString("utf8");
  if (!wb || !rels) return;
  const visible = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => m[0]).filter((t) => !/state="(?:hidden|veryHidden)"/.test(t));
  const tag = visible[0];
  if (!tag) return;
  const sheetName = unescapeXml(/\bname="([^"]*)"/.exec(tag)?.[1] ?? "");
  const rid = /\br:id="([^"]*)"/.exec(tag)?.[1];
  const target = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes(`Id="${rid}"`));
  const path = /Target="([^"]*)"/.exec(target ?? "")?.[1];
  if (!path) return;
  const name = path.startsWith("/") ? path.slice(1) : `xl/${path}`;
  let xml = files.get(name)?.toString("utf8");
  if (!xml || xml.includes(escapeXml(text))) return;
  const data = findElement(xml, "sheetData");
  if (!data) return;
  let head = xml.slice(0, data.start);
  let body = xml.slice(data.start, data.end);
  let tail = xml.slice(data.end);
  if (/^<sheetData\b[^>]*\/>$/.test(body)) body = "<sheetData></sheetData>";
  body = body
    .replace(/(<row\b[^>]*?\br=")(\d+)(")/g, (_m, a: string, n: string, c: string) => `${a}${Number(n) + 1}${c}`)
    .replace(/(<c\b[^>]*?\br=")([A-Z]+)(\d+)(")/g, (_m, a: string, l: string, n: string, c: string) => `${a}${l}${Number(n) + 1}${c}`)
    .replace(/(<f\b[^>]*?\bref=")([^"]+)(")/g, (_m, a: string, r: string, c: string) => `${a}${bumpRange(r)}${c}`)
    .replace(/(<f\b[^>]*>)([^<]+)(<\/f>)/g, (_m, a: string, f: string, c: string) => `${a}${escapeXml(shiftFormula(unescapeXml(f), sheetName, true))}${c}`);
  // 没写行列号的行（少见写法）不碰；第一行放标识，合并到本表实际列宽
  const cols = Math.max(1, ...[...body.matchAll(/<c\b[^>]*?\br="([A-Z]+)\d+"/g)].map((m) => colNum(m[1]!)));
  const row = `<row r="1" ht="18" customHeight="1"><c r="A1" t="inlineStr"><is><r><rPr><b/><color rgb="FFC00000"/><sz val="10"/></rPr><t xml:space="preserve">${escapeXml(text)}</t></r></is></c></row>`;
  body = body.replace(/^<sheetData\b[^>]*>/, (o) => `${o}${row}`);
  head = head.replace(/(<dimension\b[^>]*\bref=")([^"]+)(")/, (_m, a: string, r: string, c: string) => `${a}${/^[A-Z]+1(?::|$)/.test(r) ? r.replace(/(:[A-Z]+)(\d+)$/, (_x, l: string, n: string) => `${l}${Number(n) + 1}`) : bumpRange(r)}${c}`);
  head = head.replace(/<sheetView\b[^>]*\/>|<sheetView\b[^>]*>[\s\S]*?<\/sheetView>/g, (v) => {
    if (/<pane\b[^>]*state="frozen/.test(v)) {
      return v
        .replace(/<pane\b[^>]*\/>/, (p) => (/\bySplit="/.test(p) ? p.replace(/\bySplit="(\d+)"/, (_m, n: string) => `ySplit="${Number(n) + 1}"`).replace(/\btopLeftCell="([A-Z]+)(\d+)"/, (_m, l: string, n: string) => `topLeftCell="${l}${Number(n) + 1}"`) : p))
        .replace(/\b(activeCell|sqref)="([^"]+)"/g, (_m, k: string, r: string) => `${k}="${bumpRange(r)}"`);
    }
    return v.replace(/\b(activeCell|sqref)="([^"]+)"/g, (_m, k: string, r: string) => `${k}="${bumpRange(r)}"`);
  });
  tail = tail
    .replace(/\b(ref|sqref)="([^"]+)"/g, (_m, k: string, r: string) => `${k}="${bumpRange(r)}"`)
    .replace(/(<(?:formula|formula1|formula2)>)([^<]+)(<)/g, (_m, a: string, f: string, c: string) => `${a}${escapeXml(shiftFormula(unescapeXml(f), sheetName, true))}${c}`)
    .replace(/(<brk\b[^>]*\bid=")(\d+)(")/g, (_m, a: string, n: string, c: string) => `${a}${Number(n) + 1}${c}`);
  void cols;
  files.set(name, Buffer.from(head + body + tail, "utf8"));
  // 表格对象（ListObject）、图表、批注的锚点跟着走
  const relPart = name.replace(/([^/]+)$/, "_rels/$1.rels");
  const sheetRels = files.get(relPart)?.toString("utf8") ?? "";
  for (const m of sheetRels.matchAll(/Target="([^"]+)"/g)) {
    const t = `xl/${m[1]!.replace(/^\.\.\//, "").replace(/^\/xl\//, "")}`;
    const part = files.get(t)?.toString("utf8");
    if (!part) continue;
    if (/\/tables\//.test(t)) files.set(t, Buffer.from(part.replace(/\bref="([^"]+)"/g, (_m, r: string) => `ref="${bumpRange(r)}"`), "utf8"));
    else if (/\/drawings\/drawing/.test(t)) files.set(t, Buffer.from(part.replace(/(<xdr:row>)(\d+)(<\/xdr:row>)/g, (_m, a: string, n: string, c: string) => `${a}${Number(n) + 1}${c}`), "utf8"));
    else if (/comments/.test(t)) files.set(t, Buffer.from(part.replace(/\bref="([^"]+)"/g, (_m, r: string) => `ref="${bumpRange(r)}"`), "utf8"));
    else if (/vmlDrawing/.test(t)) files.set(t, Buffer.from(part.replace(/(<x:Row>)(\d+)(<\/x:Row>)/g, (_m, a: string, n: string, c: string) => `${a}${Number(n) + 1}${c}`), "utf8"));
  }
  // 别的表、定义名称里引用这张表的
  for (const [n, d] of files) {
    if (n === name || !/^xl\/(?:worksheets\/[^/]+|charts\/chart[^/]*)\.xml$/.test(n)) continue;
    const t = d.toString("utf8");
    const next = t.replace(/(<(?:f|c:f|formula|formula1|formula2)\b[^>]*>)([^<]+)(<)/g, (_m, a: string, f: string, c: string) => `${a}${escapeXml(shiftFormula(unescapeXml(f), sheetName, false))}${c}`);
    if (next !== t) files.set(n, Buffer.from(next, "utf8"));
  }
  wb = wb.replace(/(<definedName\b[^>]*>)([^<]+)(<\/definedName>)/g, (_m, a: string, f: string, c: string) => {
    let t = shiftFormula(unescapeXml(f), sheetName, false);
    const mine = (q: string) => q.slice(0, -1).replace(/^'|'$/g, "").replace(/''/g, "'") === sheetName;
    // 打印标题的整行引用（'表'!$1:$1）：标识行与表头一起重复
    t = t.replace(/((?:'(?:[^']|'')+'|[^!,\s]+)!)\$(\d+):\$(\d+)/g, (m, q: string, x: string, y: string) => (mine(q) ? `${q}$${x === "1" ? 1 : Number(x) + 1}:$${Number(y) + 1}` : m));
    return `${a}${escapeXml(t)}${c}`;
  });
  files.set(wbName, Buffer.from(wb, "utf8"));
}

/** PPT 首页右上角加一个文本框。 */
function markPptxFirstSlide(files: Map<string, Buffer>, text: string): void {
  const pres = files.get("ppt/presentation.xml")?.toString("utf8") ?? "";
  const rels = files.get("ppt/_rels/presentation.xml.rels")?.toString("utf8") ?? "";
  const rid = /<p:sldId\b[^>]*r:id="([^"]+)"/.exec(pres)?.[1];
  const t = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((x) => x.includes(`Id="${rid}"`));
  const path = /Target="([^"]*)"/.exec(t ?? "")?.[1];
  const name = path ? (path.startsWith("/") ? path.slice(1) : `ppt/${path}`) : "ppt/slides/slide1.xml";
  const xml = files.get(name)?.toString("utf8");
  if (!xml || xml.includes(escapeXml(text))) return;
  const w = Number(/<p:sldSz\b[^>]*\bcx="(\d+)"/.exec(pres)?.[1] ?? 12192000);
  const id = Math.max(1, ...[...xml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)].map((m) => Number(m[1]))) + 1;
  const sp = `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="内部稿标识"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.max(0, w - 2500000)}" y="60000"/><a:ext cx="2400000" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:pPr algn="r"/><a:r><a:rPr lang="zh-CN" sz="1000"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:rPr><a:t>${escapeXml(text)}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const end = xml.lastIndexOf("</p:spTree>");
  if (end < 0) return;
  const next = xml.slice(0, end) + sp + xml.slice(end);
  files.set(name, Buffer.from(/xmlns:a=/.test(next) ? next : next.replace(/<p:sld\b/, `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`), "utf8"));
}

export interface MarkResult {
  bytes: Buffer;
  /** 文件里是否有看得见的标识（PDF、图片、CSV 等加不了的为 false，由文件名体现） */
  visible: boolean;
}

/** 内部稿标识：显式一行加隐式记录。格式认不出或文件读不开的原样返回（visible: false）。 */
export function markInternal(filename: string, bytes: Buffer, i: AigcInfo & { baseline?: string | undefined }): MarkResult {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "md" || ext === "markdown" || ext === "txt") {
    const t = bytes.toString("utf8");
    return { bytes: t.startsWith(INTERNAL_MARK) || t.startsWith(`> ${INTERNAL_MARK}`) ? bytes : Buffer.from(`${ext === "txt" ? "" : "> "}${INTERNAL_MARK}\n\n${t}`, "utf8"), visible: true };
  }
  if (ext === "html" || ext === "htm") {
    const t = bytes.toString("utf8");
    if (t.includes(INTERNAL_MARK)) return { bytes, visible: true };
    const bar = `<div style="text-align:right;color:#c00000;font-size:12px;padding:4px 8px">${INTERNAL_MARK}</div>`;
    const b = /<body\b[^>]*>/i.exec(t);
    return { bytes: Buffer.from(b ? t.slice(0, b.index + b[0].length) + bar + t.slice(b.index + b[0].length) : bar + t, "utf8"), visible: true };
  }
  if (!["docx", "xlsx", "pptx"].includes(ext)) return { bytes, visible: false };
  try {
    const files = readZipEntries(bytes);
    if (ext === "docx") markDocxHeaders(files, INTERNAL_MARK);
    else if (ext === "xlsx") markXlsxFirstRow(files, INTERNAL_MARK);
    else markPptxFirstSlide(files, INTERNAL_MARK);
    setCustomProp(files, PROP_AIGC, aigcRecord(i));
    if (ext === "docx") setCustomProp(files, PROP_BASE, i.baseline ?? null);
    return { bytes: writeZip([...files.entries()].map(([name, data]) => ({ name, data }))), visible: true };
  } catch {
    return { bytes, visible: false };
  }
}

/** 对外版：只留隐式记录，去掉内部基准；visibleNote 时在文末加一行看得见的标识（标识日志上线前）。 */
export function markExternal(filename: string, bytes: Buffer, i: AigcInfo & { visibleNote?: boolean | undefined }): Buffer {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (!["docx", "xlsx", "pptx"].includes(ext)) return bytes;
  const files = readZipEntries(bytes);
  setCustomProp(files, PROP_AIGC, aigcRecord(i));
  setCustomProp(files, PROP_BASE, null);
  // 作者栏只留方案定的这一句（06 §5.7）：“须经律师复核”是写给所内看的
  const core = files.get("docProps/core.xml");
  if (core) files.set("docProps/core.xml", Buffer.from(core.toString("utf8").replace(/<dc:creator>[\s\S]*?<\/dc:creator>/, `<dc:creator>${EXTERNAL_CREATOR}</dc:creator>`), "utf8"));
  if (ext === "docx" && i.visibleNote) {
    const xml = files.get("word/document.xml")!.toString("utf8");
    const p = `<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:color w:val="7F7F7F"/><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve">${escapeXml(EXTERNAL_VISIBLE_MARK)}</w:t></w:r></w:p>`;
    // 放在最后一个分节设置之前；没有的放在正文末尾
    const body = xml.lastIndexOf("</w:body>");
    const sect = /<w:sectPr\b[^>]*(?:\/>|>(?:(?!<w:sectPr)[\s\S])*<\/w:sectPr>)\s*$/.exec(xml.slice(0, body));
    const at = sect ? sect.index : body;
    files.set("word/document.xml", Buffer.from(xml.slice(0, at) + p + xml.slice(at), "utf8"));
  }
  return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
}

/** 打印成 PDF 的网页加内部稿页眉（每页重复）。 */
export function markPrintHtml(html: string, text: string = INTERNAL_MARK): string {
  if (html.includes("kwl-print-mark")) return html;
  return html
    .replace("</style>", `.kwl-print-mark{position:fixed;top:-9mm;right:0;color:#c00000;font-size:9pt;font-family:SimHei,"PingFang SC",sans-serif}</style>`)
    .replace(/<body\b[^>]*>/, (m) => `${m}<div class="kwl-print-mark">${text}</div>`);
}

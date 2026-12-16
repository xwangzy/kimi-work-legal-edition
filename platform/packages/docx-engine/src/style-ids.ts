/**
 * Word 存过的稿子，把样式编号还原成导出时的（V55 真 Word 往返）。
 *
 * 中文版 Word 存盘会改两样东西：内置样式的编号（Title → a3，heading 1 → 1）；与内置样式同名的自定义样式连名字一起改
 * （我们的 KwlTitle“Title”变成“标题1”，“heading 1”变成“标题 11”）。后面认标题、插段、重套版式都按编号或名字认，
 * 认不出就把标题当正文。按“原文件里这个名字的样式”对回去：只改编号与被改掉的名字，不动格式。
 */
import { readZipEntries, writeZip } from "./zip.ts";

interface PStyle {
  id: string;
  name: string;
}

const STYLE = /<w:style\b([^>]*)>((?:(?!<w:style\b)[\s\S])*?)<\/w:style>/g;
const idOf = (attrs: string): string | null => /\bw:styleId="([^"]+)"/.exec(attrs)?.[1] ?? null;
const nameOf = (body: string): string => /<w:name\s+w:val="([^"]*)"/.exec(body)?.[1] ?? "";

const paragraphStyles = (xml: string): PStyle[] =>
  [...xml.matchAll(STYLE)].flatMap((m) => {
    const id = idOf(m[1]!);
    return id && /\bw:type="paragraph"/.test(m[1]!) ? [{ id, name: nameOf(m[2]!) }] : [];
  });

/** 同名冲突时 Word 起的新名字：界面语言里的内置名加一个序号。 */
function renamed(name: string): RegExp | null {
  const n = name.toLowerCase();
  if (n === "title") return /^(?:标题|title)\d$/i;
  const h = /^heading ([1-9])$/.exec(n)?.[1];
  if (h) return new RegExp(`^(?:标题|heading) ${h}\\d$`, "i");
  if (n === "list paragraph") return /^(?:列表段落|list paragraph)\d$/i;
  return null;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 原文件（导出时的那一版）里的段落样式，在 incoming 里编号变了的改回来。认不准的不动。 */
export function restoreStyleIds(incoming: Buffer, base: Buffer): Buffer {
  const files = readZipEntries(incoming);
  const theirs = files.get("word/styles.xml")?.toString("utf8");
  const ours = readZipEntries(base).get("word/styles.xml")?.toString("utf8");
  if (!theirs || !ours) return incoming;
  const now = paragraphStyles(theirs);
  const ids = new Set([...theirs.matchAll(STYLE)].flatMap((m) => idOf(m[1]!) ?? []));
  const map = new Map<string, PStyle>();
  for (const o of paragraphStyles(ours)) {
    if (ids.has(o.id) || !o.name) continue;
    const alt = renamed(o.name);
    const custom = alt ? now.filter((x) => alt.test(x.name)) : [];
    // 改过名的那一个带着我们的格式，优先；没有改名的（编号换了、名字还在）按名字认
    const hit = custom.length === 1 ? custom[0] : now.find((x) => x.name.toLowerCase() === o.name.toLowerCase());
    if (hit && !map.has(hit.id)) map.set(hit.id, o);
  }
  if (map.size === 0) return incoming;
  const alternatives = [...map.keys()].map(esc).join("|");
  const ref = new RegExp(`(<w:(?:pStyle|basedOn|next|link)\\s+w:val=")(${alternatives})(")`, "g");
  for (const [name, data] of files) {
    if (!/^word\/(?:document|styles|numbering|comments|footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(name)) continue;
    let xml = data.toString("utf8").replace(ref, (_m, a: string, id: string, z: string) => `${a}${map.get(id)!.id}${z}`);
    if (name === "word/styles.xml")
      xml = xml.replace(STYLE, (all: string, attrs: string, body: string) => {
        const id = idOf(attrs);
        const o = id && /\bw:type="paragraph"/.test(attrs) ? map.get(id) : undefined;
        if (!o) return all;
        return `<w:style${(o.name.startsWith("Kwl ") ? attrs : attrs.replace(/\s*\bw:customStyle="[^"]*"/, "")).replace(/\bw:styleId="[^"]*"/, () => `w:styleId="${o.id}"`)}>${body.replace(/(<w:name\s+w:val=")[^"]*"/, (_m, a: string) => `${a}${o.name}"`)}</w:style>`;
      });
    files.set(name, Buffer.from(xml, "utf8"));
  }
  return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
}

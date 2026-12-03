// 由 V39 评分会话留下的文字转储重建 m25-r3 三份最终成果的 AmountDoc（与 latestAmountDocs 同一结构）。
import { readFileSync, writeFileSync } from "node:fs";
const [docTxt, evTxt, ckTxt, out] = process.argv.slice(2);
function docxDoc(txt, filename) {
  const sections = [];
  let cur = { heading: "", paragraphs: [] };
  for (const line of txt.split("\n")) {
    const m = /^\[([A-Za-z0-9]*)\] (.*?) ?$/.exec(line);
    if (!m) continue;
    const [, style, text] = m;
    if (style === "KwlTitle") continue;
    if (/^KwlHeading[123]$/.test(style)) { sections.push(cur); cur = { heading: text.trim(), paragraphs: [] }; continue; }
    if (style === "") continue; // 页脚
    if (!text.trim()) continue;
    cur.paragraphs.push(text);
  }
  sections.push(cur);
  const secs = sections.filter((s, i) => i > 0 || s.paragraphs.length > 0);
  const paragraphs = [];
  secs.forEach((s, si) => { const name = s.heading || `第 ${si + 1} 节`; s.paragraphs.forEach((t, pi) => paragraphs.push({ where: `${name} 第 ${pi + 1} 段`, text: t })); });
  return { filename, kind: "docx", paragraphs, rows: [] };
}
function cellOf(v) {
  const s = v.replace(/\{=[^}]*\}$/, "");
  if (s === "") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  return s;
}
function xlsxDoc(txt, filename) {
  const sheets = [];
  let sh = null;
  for (const line of txt.split("\n")) {
    const h = /^===== SHEET (.+?)(?: [A-Z]+\d+:[A-Z]+\d+)?$/.exec(line);
    if (h) { sh = { name: h[1].trim(), rows: [] }; sheets.push(sh); continue; }
    const m = /^(\d+) (.*)$/.exec(line);
    if (!m || !sh) continue;
    const r = Number(m[1]);
    while (sh.rows.length < r - 1) sh.rows.push([]);
    sh.rows[r - 1] = m[2].split(" | ").map(cellOf);
  }
  const rows = [];
  for (const s of sheets) {
    const columns = s.rows[0] ?? [];
    s.rows.forEach((r, ri) => { if (ri === 0) return; rows.push({ where: `${s.name} 第 ${ri + 1} 行`, columns, cells: r }); });
  }
  return { filename, kind: "xlsx", rows };
}
const docs = [
  docxDoc(readFileSync(docTxt, "utf8"), "劳动仲裁答辩书.docx"),
  xlsxDoc(readFileSync(evTxt, "utf8").split("---DIFF---")[0], "证据目录-澜栖劳动争议.xlsx"),
  xlsxDoc(readFileSync(ckTxt, "utf8"), "提交前核对清单-澜栖劳动争议.xlsx"),
];
writeFileSync(out, JSON.stringify(docs, null, 1));
console.log(docs.map((d) => `${d.filename}: ${d.paragraphs?.length ?? 0} 段, ${d.rows?.length ?? 0} 行`).join("\n"));

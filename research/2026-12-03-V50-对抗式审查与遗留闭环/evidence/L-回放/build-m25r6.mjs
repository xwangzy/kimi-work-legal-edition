// 由 V39 评分会话的文字转储重建 m25-r6 三份最终成果（答辩书 r09 纯段落、证据目录 r10 v2、核对清单 r11 v4）。
import { readFileSync, writeFileSync } from "node:fs";
const [docTxt, evTxt, ckTxt, out] = process.argv.slice(2);
function docxDoc(txt, filename) {
  const a = txt.indexOf("#### word/document.xml");
  const b = txt.indexOf("#### word/footer1.xml");
  const lines = txt.slice(txt.indexOf("\n", a) + 1, b > 0 ? b : undefined).split("\n").map((l) => l.trim()).filter(Boolean);
  const paragraphs = [];
  let heading = "首部";
  let n = 0;
  for (const [i, l] of lines.entries()) {
    if (i === 0) continue; // 标题
    if (/^(?:答辩请求|答辩意见|[（(][一二三四五六七八九十]+[）)].{0,80}|\d+\.\s*.{0,60})$/.test(l) && !/[。；]$/.test(l)) { heading = l; n = 0; continue; }
    paragraphs.push({ where: `${heading} 第 ${++n} 段`, text: l });
  }
  return { filename, kind: "docx", paragraphs, rows: [] };
}
function cellOf(v) {
  const s = v.replace(/^[A-Z]+\d+:/, "").replace(/\{=[^}]*\}$/, "");
  if (s === "") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  return s;
}
function xlsxDoc(txt, filename) {
  const rows = [];
  let sheet = null, columns = [], ri = 0;
  for (const line of txt.split("\n")) {
    const h = /^==== sheet (.+)$/.exec(line);
    if (h) { sheet = h[1].trim(); ri = 0; columns = []; continue; }
    if (!sheet || !/^[A-Z]+\d+:/.test(line)) continue;
    const cells = line.split(" | ").map(cellOf);
    ri++;
    if (ri === 1) { columns = cells; continue; }
    rows.push({ where: `${sheet} 第 ${ri} 行`, columns, cells });
  }
  return { filename, kind: "xlsx", rows };
}
const docs = [
  docxDoc(readFileSync(docTxt, "utf8"), "劳动仲裁答辩书.docx"),
  xlsxDoc(readFileSync(evTxt, "utf8"), "证据目录-澜栖公司劳动争议.xlsx"),
  xlsxDoc(readFileSync(ckTxt, "utf8"), "提交前核对清单-澜栖公司劳动争议.xlsx"),
];
writeFileSync(out, JSON.stringify(docs, null, 1));
console.log(docs.map((d) => `${d.filename}: ${d.paragraphs?.length ?? 0} 段, ${d.rows?.length ?? 0} 行`).join("\n"));

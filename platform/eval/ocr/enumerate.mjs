/**
 * OCR 真实基准第 1 步：列出材料目录里每份 PDF / 图片的扫描页（文本层字数 < 阈值），按文件名归类。
 * 用法：node eval/ocr/enumerate.mjs <输出 json> <材料目录>...（材料在仓库外，本脚本不复制材料）
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, extname, basename } from "node:path";
import { extractPdfText, isScannedPage } from "@zr-legal/parse-ocr";

const [out, ...dirs] = process.argv.slice(2);
const CATS = [
  ["judgment", /判决|裁定|调解书|通知书|仲裁/],
  ["pleading", /起诉|上诉|答辩|反诉|申请书/],
  ["bank", /对账单|流水|回单/],
  ["archive", /底档|档案|变更|章程|股东名册/],
  ["certificate", /证书|执照|登记|专利|资质|高新|专精特新|协会|检测报告|测试报告/],
  ["agreement", /协议|合同|确认书/],
];
const catOf = (n) => (CATS.find(([, re]) => re.test(n)) ?? ["other"])[0];
function* walk(d) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (/\.(pdf|jpe?g|png)$/i.test(e.name)) yield p;
  }
}
const rows = [];
for (const d of dirs) for (const f of walk(d)) {
  const ext = extname(f).toLowerCase();
  if (ext !== ".pdf") { rows.push({ file: f, cat: "photo", pages: [1], pageCount: 1, kind: "image" }); continue; }
  if (statSync(f).size > 60 * 1048576) continue;
  try {
    const t = await extractPdfText(readFileSync(f));
    const scanned = t.pages.filter((p) => isScannedPage(p)).map((p) => p.pageNo);
    if (scanned.length) rows.push({ file: f, cat: catOf(basename(f)), pages: scanned, pageCount: t.pageCount, kind: "scanned" });
  } catch (e) { rows.push({ file: f, error: String(e?.message ?? e).slice(0, 120) }); }
}
writeFileSync(out, JSON.stringify(rows, null, 1));
const by = {};
for (const r of rows) if (!r.error) { by[r.cat] ??= { files: 0, pages: 0 }; by[r.cat].files++; by[r.cat].pages += r.pages.length; }
console.log(by, "errors", rows.filter((r) => r.error).length);

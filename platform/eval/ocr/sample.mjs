/**
 * OCR 真实基准第 2 步：按类别分层抽样扫描页，渲染约 300 DPI 的整页 PNG 与上下两半（给人工 / 评审转写参考文本）。
 * 用法：node eval/ocr/sample.mjs <enum.json> <输出目录> [种子]
 * 输出：<目录>/manifest.json、pages/<id>.png、pages/<id>-a.png（上半）、pages/<id>-b.png（下半）
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { openPdf, decodeImage } from "@zr-legal/parse-ocr";

const [enumPath, outDir, seedArg] = process.argv.slice(2);
const QUOTA = { judgment: 8, pleading: 5, agreement: 6, archive: 8, certificate: 7, bank: 5, photo: 5, other: 4 };
let seed = Number(seedArg ?? 79);
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const rows = JSON.parse(readFileSync(enumPath, "utf8")).filter((r) => !r.error);
const seen = new Set();
const picks = [];
for (const [cat, n] of Object.entries(QUOTA)) {
  const pool = rows.filter((r) => r.cat === cat);
  let guard = 0;
  while (picks.filter((p) => p.cat === cat).length < n && guard++ < 500) {
    const r = pool[Math.floor(rnd() * pool.length)];
    const key = basename(r.file).replace(/^.*__/, "");
    const page = r.pages[Math.floor(rnd() * r.pages.length)];
    if (seen.has(key)) continue; // 一份文件只抽一页（同名文件在两处解包出现时也只算一次）
    seen.add(key);
    picks.push({ cat, file: r.file, page, kind: r.kind });
  }
}
mkdirSync(join(outDir, "pages"), { recursive: true });
const TARGET = 3000;
function toPng(bmp, path) {
  const c = createCanvas(bmp.width, bmp.height);
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(bmp.width, bmp.height);
  img.data.set(bmp.data);
  ctx.putImageData(img, 0, 0);
  writeFileSync(path, c.toBuffer("image/png"));
  return c;
}
function halves(c, id) {
  const { width: w, height: h } = c;
  for (const [suffix, y0, y1] of [["a", 0, Math.round(h * 0.55)], ["b", Math.round(h * 0.45), h]]) {
    const d = createCanvas(w, y1 - y0);
    d.getContext("2d").drawImage(c, 0, y0, w, y1 - y0, 0, 0, w, y1 - y0);
    writeFileSync(join(outDir, "pages", `${id}-${suffix}.png`), d.toBuffer("image/png"));
  }
}
const manifest = [];
let i = 0;
for (const p of picks) {
  const id = `p${String(++i).padStart(2, "0")}`;
  const buf = readFileSync(p.file);
  let bmp;
  if (p.kind === "image") {
    bmp = await decodeImage(buf);
  } else {
    const doc = await openPdf(buf);
    const page = doc.getPage(p.page - 1);
    const { originalWidth: w, originalHeight: h } = page.getOriginalSize();
    const r = await page.render({ scale: TARGET / Math.max(w, h), colorSpace: "BGRA" });
    bmp = { width: r.width, height: r.height, data: r.data };
    doc.destroy();
  }
  const c = toPng(bmp, join(outDir, "pages", `${id}.png`));
  halves(c, id);
  manifest.push({ id, ...p, width: bmp.width, height: bmp.height });
  process.stdout.write(`${id} ${p.cat} ${basename(p.file).slice(-40)} p${p.page}\n`);
}
writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 1));

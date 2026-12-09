/**
 * OCR 真实基准第 3 步：用一种配置把抽样页全部识别一遍，结果写 <目录>/out/<配置>/<id>.json。
 * 用法：node eval/ocr/run.mjs <基准目录> <配置名> [--only p01,p02]
 * 配置见 CONFIGS；"product" 与产品当前解析进程完全同一口径（渲染 scale 2、长边 ≤2000、方向重试）。
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PaddleOcrService } from "ppu-paddle-ocr";
import { openPdf, decodeImage, rgbaToPng, recognizeAnyOrientation, layoutLines, PpuOcrEngine } from "@zr-legal/parse-ocr";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const md = process.env.KWL_OCR_MODEL_DIR ?? join(root, "content", "ocr-models");
const M = {
  det: join(md, "ch_PP-OCRv5_det_mobile.onnx"),
  rec: join(md, "ch_PP-OCRv5_rec_mobile.onnx"),
  detServer: join(md, "ch_PP-OCRv5_det_server.onnx"),
  recServer: join(md, "ch_PP-OCRv5_rec_server.onnx"),
  dict: join(md, "ppocrv5_dict.txt"),
};
const CONFIGS = {
  product: { cap: 2000, scale: 2, det: M.det, rec: M.rec, opts: {} },
  hires: { cap: 3000, scale: 3, det: M.det, rec: M.rec, opts: { recognition: { maxCropSourceSideLength: 3000 } } },
  keeplow: { cap: 2000, scale: 2, det: M.det, rec: M.rec, opts: { recognition: { minimumConfidence: 0 } } },
  perbox: { cap: 2000, scale: 2, det: M.det, rec: M.rec, opts: { recognition: { strategy: "per-box" } } },
  det1536: { cap: 2000, scale: 2, det: M.det, rec: M.rec, opts: { detection: { maxSideLength: 1536 } } },
  det2000: { cap: 2000, scale: 2, det: M.det, rec: M.rec, opts: { detection: { maxSideLength: 2000 } } },
  srvrec: { cap: 2000, scale: 2, det: M.det, rec: M.recServer, opts: {} },
  server: { cap: 2000, scale: 2, det: M.detServer, rec: M.recServer, opts: {} },
  // 产品第 79 批引擎（ppu 只检测 + 本包识别解码 + 版面还原）
  v79: { cap: 2000, scale: 2, product79: true },
  v79h: { cap: 3000, scale: 3, product79: true },
  pbl: { cap: 2000, scale: 2, det: M.det, rec: M.rec, layout: true, opts: { recognition: { strategy: "per-box" } } },
  pblh: { cap: 3000, scale: 3, det: M.det, rec: M.rec, layout: true, opts: { recognition: { strategy: "per-box", maxCropSourceSideLength: 3000 } } },
  pbld: { cap: 3000, scale: 3, det: M.det, rec: M.rec, layout: true, opts: { detection: { maxSideLength: 2000 }, recognition: { strategy: "per-box", maxCropSourceSideLength: 3000 } } },
};
const [dir, cfgName, ...rest] = process.argv.slice(2);
const cfg = CONFIGS[cfgName];
if (!cfg) throw new Error(`未知配置 ${cfgName}`);
if (process.env.KWL_OCR_EXTRA) Object.assign(cfg.opts, JSON.parse(process.env.KWL_OCR_EXTRA));
const only = rest[0] === "--only" ? new Set(rest[1].split(",")) : null;
const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).filter((m) => !only || only.has(m.id));
const outDir = join(dir, "out", cfgName);
mkdirSync(outDir, { recursive: true });

let engine;
if (cfg.product79) engine = new PpuOcrEngine({ det: M.det, rec: M.rec, dict: M.dict }, { detection: process.env.KWL_OCR_DET ? JSON.parse(process.env.KWL_OCR_DET) : {} });
else {
const svc = new PaddleOcrService({
  model: { detection: cfg.det, recognition: cfg.rec, charactersDictionary: M.dict },
  processing: { engine: "opencv" },
  session: { enableCpuMemArena: false, enableMemPattern: false },
  ...cfg.opts,
});
await svc.initialize();
engine = {
  async recognize(bitmap) {
    const png = await rgbaToPng(bitmap);
    const buf = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength);
    const r = await svc.recognize(buf, { flatten: true });
    const lines = (r.results ?? []).map((it) => ({ text: it.text, score: it.confidence, box: it.box }));
    const text = cfg.layout ? layoutLines(lines).map((l) => l.text).join("\n") : lines.map((l) => l.text).join("\n");
    return { text, lines, meanScore: lines.length ? lines.reduce((n, l) => n + l.score, 0) / lines.length : 0 };
  },
};
}
let totalMs = 0;
for (const m of manifest) {
  const buf = readFileSync(m.file);
  let bmp;
  if (m.kind === "image") bmp = await decodeImage(buf);
  else {
    const doc = await openPdf(buf);
    const page = doc.getPage(m.page - 1);
    const { originalWidth: w, originalHeight: h } = page.getOriginalSize();
    const s = Math.min(cfg.scale, cfg.cap / Math.max(w, h));
    const r = await page.render({ scale: s, colorSpace: "BGRA" });
    bmp = { width: r.width, height: r.height, data: r.data };
    doc.destroy();
  }
  const t0 = Date.now();
  const { result, degrees } = await recognizeAnyOrientation(engine, bmp, 0);
  const ms = Date.now() - t0;
  totalMs += ms;
  writeFileSync(join(outDir, `${m.id}.json`), JSON.stringify({ id: m.id, cfg: cfgName, ms, degrees, width: bmp.width, height: bmp.height, meanScore: result.meanScore, text: result.text, uncertain: result.uncertain, lines: result.lines.map((l) => ({ text: l.text, score: Number(l.score.toFixed(4)), box: l.box, chars: l.chars?.map((c) => [c.c, Number(c.p.toFixed(3))]) })) }));
  process.stdout.write(`${m.id} ${ms}ms score=${result.meanScore.toFixed(3)} chars=${result.text.length}\n`);
}
console.log(`[${cfgName}] ${manifest.length} 页 ${totalMs} ms，页均 ${Math.round(totalMs / manifest.length)} ms`);

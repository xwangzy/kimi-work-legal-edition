/**
 * OCR 引擎接口与实现（方案 §8.1：RapidOCR 转换的 PaddleOCR ONNX，全链 Apache-2.0；
 * 运行时 onnxruntime-node；Node 封装以 ppu-paddle-ocr 为起点——选型实证可用，见 README）。
 *
 * - PpuOcrEngine：ppu-paddle-ocr + 显式本地模型路径（det/rec + ppocrv5_dict）。
 *   **离线红线**：构造只接受本机文件路径；ppu-paddle-ocr 默认会联网拉模型，本实现
 *   强制传入本地路径（ModelPathOptions），不做任何下载（注释锚定，改动须复核）。
 *   cls（方向分类）模型暂未接入：正立扫描件为主，ppu-paddle-ocr 无 cls 配置面；如需
 *   旋转页支持在 G1 评估（模型已随包分发 ch_ppocr_mobile_v2.0_cls_mobile.onnx）。
 * - MockOcrEngine：测试用（不依赖模型文件）。
 */
import { PaddleOcrService } from "ppu-paddle-ocr";
import type { OcrModelPaths } from "./models.ts";
import type { RgbaBitmap } from "./pdf-render.ts";
import { rgbaToPng } from "./image-decode.ts";
import { createCanvas, type Canvas } from "@napi-rs/canvas";
import { CtcRecognizer, type RecChar } from "./ctc-rec.ts";
import { layoutLines } from "./layout.ts";
import { uncertainInLine, keyFieldIssues, type UncertainSpan } from "./ocr-checks.ts";

export interface OcrLine {
  text: string;
  score: number;
  box: number[][] | { x: number; y: number; width: number; height: number };
  /** 逐字概率（第 79 批起；旧桩可无）。 */
  chars?: RecChar[];
}

/** 低于此值的框视为噪声丢弃（底纹、条码、花边读成的字约 0.2～0.45；与上游 drop_score 同口径，但只丢明显的噪声）。 */
export const OCR_DROP_BELOW = 0.4;

/**
 * 识别前把横排框上下裁到有墨迹的行（各留 15% 字高）。检测框按上下各外扩 40% 行高给出，宽松的竖直留白会让
 * PP-OCRv5 rec 把字距大的扫描字体里笔画简单的字判成空白（47 页基准：合同页“人、乙、方、工、日、月”整字消失）；
 * 裁到墨迹后同一行认对。只动竖直方向，左右不裁。
 */
export const OCR_TRIM_TO_INK = process.env.KWL_OCR_TRIM !== "0";
export const OCR_TRIM_MARGIN = Number(process.env.KWL_OCR_TRIM_MARGIN ?? 0.05);

/** 墨迹行：该行比框内最亮行暗 40 以上的像素超过宽度的 1%（红色通道，与识别同口径：红章不算墨迹）。 */
export function trimToInk(bitmap: RgbaBitmap, x: number, y: number, w: number, h: number): { y: number; h: number } {
  const rows: number[] = [];
  for (let r = 0; r < h; r++) {
    let dark = 0;
    const off = ((y + r) * bitmap.width + x) * 4;
    for (let c = 0; c < w; c++) if (bitmap.data[off + c * 4]! < 140) dark++;
    rows.push(dark);
  }
  const need = Math.max(1, w * 0.01);
  let top = rows.findIndex((d) => d >= need);
  let bottom = rows.length - 1 - [...rows].reverse().findIndex((d) => d >= need);
  if (top < 0 || bottom <= top) return { y, h };
  const ink = bottom - top + 1;
  if (ink < h * 0.3) return { y, h }; // 墨迹太少（只有一道下划线之类）不裁
  const m = Math.max(1, Math.round(ink * OCR_TRIM_MARGIN));
  top = Math.max(0, top - m);
  bottom = Math.min(h - 1, bottom + m);
  return { y: y + top, h: bottom - top + 1 };
}

/** 文字框检测参数（第 79 批按真实基准调定，见 ctc-rec.ts 与验收报告）。 */
export const OCR_DETECTION: { paddingVertical: number; paddingHorizontal: number } = { paddingVertical: 0.4, paddingHorizontal: 0.6 };

export interface OcrPageResult {
  text: string;
  lines: OcrLine[];
  /** 行置信度均值（无行时为 0）。 */
  meanScore: number;
  /** 认不准的字与关键字段校验不过处（按本页文本的字符区间；第 79 批起，旧引擎与桩可无）。 */
  uncertain?: UncertainSpan[];
}

export interface OcrEngine {
  recognize(bitmap: RgbaBitmap): Promise<OcrPageResult>;
  close?(): Promise<void> | void;
}

export { ocrModelsAvailable, type OcrModelPaths } from "./models.ts";

export class PpuOcrEngine implements OcrEngine {
  private service: PaddleOcrService | null = null;
  private rec: CtcRecognizer | null = null;
  private readonly paths: OcrModelPaths;
  private readonly engine: "opencv" | "canvas-native";

  private readonly detection: { paddingVertical?: number; paddingHorizontal?: number; maxSideLength?: number };

  constructor(paths: OcrModelPaths, opts: { engine?: "opencv" | "canvas-native"; detection?: { paddingVertical?: number; paddingHorizontal?: number; maxSideLength?: number } } = {}) {
    this.paths = paths;
    this.detection = { ...OCR_DETECTION, ...opts.detection };
    // 处理引擎：默认 opencv（库推荐、复杂版面更稳）；canvas-native 可省 OpenCV WASM，
    // 但实证（6 页扫描批）对基线与每页递增无显著改善——内存瓶颈在 pdfium 位图与 onnxruntime
    // 会话（见 bench 与 README），故维持默认
    this.engine = opts.engine ?? "opencv";
  }

  private async ensureService(): Promise<PaddleOcrService> {
    if (this.service) return this.service;
    // 显式本地模型路径（红线：OCR 不联网——不触发 ppu-paddle-ocr 的默认模型下载逻辑）。
    // 第 79 批起 ppu 只做文字框检测；识别与解码见 ctc-rec.ts（全角空格类吞字的根因与处置）
    const service = new PaddleOcrService({
      model: {
        detection: this.paths.det,
        recognition: this.paths.rec,
        charactersDictionary: this.paths.dict,
      },
      processing: { engine: this.engine },
      detection: this.detection,
      // 关掉 onnxruntime 的 CPU 内存池与内存模式（v9.3 性能项实测，20 页扫描件：峰值 1623 → 1247 MB，耗时 +7%）
      session: { enableCpuMemArena: false, enableMemPattern: false },
    });
    await service.initialize();
    this.service = service;
    this.rec = new CtcRecognizer(this.paths.rec, this.paths.dict);
    return service;
  }

  async recognize(bitmap: RgbaBitmap): Promise<OcrPageResult> {
    const service = await this.ensureService();
    const png = await rgbaToPng(bitmap);
    const buf = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer;
    const { boxes } = await service.detect(buf);
    const src = createCanvas(bitmap.width, bitmap.height);
    const sctx = src.getContext("2d");
    const img = sctx.createImageData(bitmap.width, bitmap.height);
    img.data.set(bitmap.data);
    sctx.putImageData(img, 0, 0);
    const lines: OcrLine[] = [];
    for (const raw of boxes) {
      const b = raw as unknown as { x: number; y: number; width: number; height: number };
      const x = Math.max(0, Math.floor(b.x)), y = Math.max(0, Math.floor(b.y));
      const w = Math.min(bitmap.width - x, Math.ceil(b.width)), h = Math.min(bitmap.height - y, Math.ceil(b.height));
      if (w < 2 || h < 2) continue;
      let r;
      const t = OCR_TRIM_TO_INK && h / w < 1.5 ? trimToInk(bitmap, x, y, w, h) : { y, h };
      if (h / w >= 1.5) {
        // 竖排（竖写表头、侧边章名）：逆时针转 90° 再认，与上游 rotateVerticalCrops 同口径
        const rot: Canvas = createCanvas(h, w);
        const rctx = rot.getContext("2d");
        rctx.translate(0, w);
        rctx.rotate(-Math.PI / 2);
        rctx.drawImage(src, x, y, w, h, 0, 0, w, h);
        r = await this.rec!.recognize(rot);
      } else {
        r = await this.rec!.recognize(src, x, y, w, h);
        // 两种裁法各认一遍：检测框原样、上下裁到墨迹。漏字是这一模型在宽松裁切下的主要错误形态，
        // 取字多的一版（置信度不明显更低时）；两版字数相同取置信度高的
        if (t.h < h) {
          const r2 = await this.rec!.recognize(src, x, t.y, w, t.h);
          const n1 = [...r.text.replace(/\s/g, "")].length, n2 = [...r2.text.replace(/\s/g, "")].length;
          if ((n2 > n1 && r2.score >= r.score - 0.05) || (n2 === n1 && r2.score > r.score)) r = r2;
        }
      }
      if (!r.text.trim() || r.score < OCR_DROP_BELOW) continue;
      lines.push({ text: r.text, score: r.score, box: { x, y, width: w, height: h }, chars: r.chars });
    }
    const rows = layoutLines(lines);
    const uncertain: UncertainSpan[] = [];
    let at = 0;
    for (const row of rows) {
      row.items.forEach((it, k) => {
        if (it.chars) uncertain.push(...uncertainInLine(it.chars, it.text, at + row.offsets[k]!));
      });
      at += row.text.length + 1;
    }
    const text = rows.map((l) => l.text).join("\n");
    for (const iss of keyFieldIssues(text)) uncertain.push({ start: iss.start, end: iss.end, text: iss.text, context: iss.text, minP: 1, key: true, issue: iss.issue });
    uncertain.sort((a, b) => a.start - b.start);
    const meanScore = lines.length > 0 ? lines.reduce((n, l) => n + l.score, 0) / lines.length : 0;
    return { text, lines: rows.flatMap((r) => r.items), meanScore, uncertain };
  }

  async close(): Promise<void> {
    await this.rec?.close();
    await this.service?.destroy();
    this.service = null;
    this.rec = null;
  }
}

/** 测试用 Mock：返回构造时注入的固定结果（可按调用序轮换）。 */
export class MockOcrEngine implements OcrEngine {
  calls = 0;
  private readonly results: OcrPageResult[];

  constructor(results: OcrPageResult[]) {
    this.results = results;
  }

  async recognize(_bitmap: RgbaBitmap): Promise<OcrPageResult> {
    const r = this.results[Math.min(this.calls, this.results.length - 1)]!;
    this.calls += 1;
    return r;
  }
}

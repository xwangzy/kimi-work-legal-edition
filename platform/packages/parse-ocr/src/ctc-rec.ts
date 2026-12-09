/**
 * 文字识别（第 79 批）：检测仍用 ppu-paddle-ocr，识别与解码改为本包自己跑 PP-OCRv5 rec ONNX，保留逐字概率。
 *
 * 为什么：①要逐字概率做“认不准的字”提示（ppu 只给整框均值，认不准的金额、日期、证件号会被当成确定事实）；
 * ②两套真实尽调案例 47 页基准里，合同正文页“人、乙、方、工、日、月、金、生、无、一、用、立”等笔画简单的字
 * 整字消失（“中华人民共和国”→“中华民共和国”）。逐帧看识别输出：这些字所在帧判为 CTC 空白、正确字几乎为 0；
 * 同一行裁紧（上下只留少量边）就认对，按 ppu 默认上下各外扩 40% 行高就丢——根因是检测框外扩过大，
 * 处置在 ocr-engine.ts 的 OCR_DETECTION，不在解码。
 *
 * 预处理与 ppu 一致：只取红色通道复制成三通道（红章变浅、不盖住黑字），高 48，宽按比例。
 */
import { readFileSync } from "node:fs";
import { createCanvas, type Canvas, type Image } from "@napi-rs/canvas";
import * as ort from "onnxruntime-node";

export interface RecChar {
  c: string;
  /** 该字所在帧的最大概率。 */
  p: number;
}

export interface RecResult {
  text: string;
  /** 逐字概率均值（无字为 0）。 */
  score: number;
  chars: RecChar[];
}

const REC_H = 48;
/** 单段最大宽度（像素，缩放后）：超过按比例压，防畸形长框拖垮内存。 */
const REC_MAX_W = 3200;

export function loadRecDictionary(dictPath: string): string[] {
  const lines = readFileSync(dictPath, "utf8").split(/\r?\n/);
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  // 0 = CTC 空白；末位 = 空格（PP-OCRv5 use_space_char）
  return ["", ...lines, " "];
}

/** 贪心 CTC 解码，带逐字概率；skip 里的类不参与取最大（缺省无）。导出供用例。 */
export function ctcDecode(data: Float32Array | number[], T: number, C: number, dict: string[], skip: ReadonlySet<number> = new Set()): RecResult {
  const chars: RecChar[] = [];
  let last = -1;
  for (let t = 0; t < T; t++) {
    const base = t * C;
    let best = 0;
    let bestP = -Infinity;
    for (let c = 0; c < C; c++) {
      if (skip.has(c)) continue;
      const v = data[base + c]!;
      if (v > bestP) { bestP = v; best = c; }
    }
    if (best === 0) { last = 0; continue; }
    if (best === last) {
      const cur = chars[chars.length - 1];
      if (cur && bestP > cur.p) cur.p = bestP;
      continue;
    }
    last = best;
    const ch = dict[best] ?? "";
    if (!ch) continue;
    chars.push({ c: ch, p: bestP });
  }
  // 首尾空格去掉，连续空格并一个
  const merged: RecChar[] = [];
  for (const ch of chars) {
    if (ch.c === " " && (merged.length === 0 || merged[merged.length - 1]!.c === " ")) continue;
    merged.push(ch);
  }
  while (merged.length && merged[merged.length - 1]!.c === " ") merged.pop();
  const scored = merged.filter((c) => c.c !== " ");
  return { text: merged.map((c) => c.c).join(""), score: scored.length ? scored.reduce((n, c) => n + c.p, 0) / scored.length : 0, chars: merged };
}

export class CtcRecognizer {
  private session: ort.InferenceSession | null = null;
  private readonly dict: string[];
  private readonly modelPath: string;

  constructor(modelPath: string, dictPath: string) {
    this.modelPath = modelPath;
    this.dict = loadRecDictionary(dictPath);
  }

  private async ensure(): Promise<ort.InferenceSession> {
    this.session ??= await ort.InferenceSession.create(this.modelPath, { enableCpuMemArena: false, enableMemPattern: false, graphOptimizationLevel: "all" });
    return this.session;
  }

  /** 认一个已裁好的文字框（横排）。 */
  async recognize(src: Canvas | Image, sx = 0, sy = 0, sw = src.width, sh = src.height): Promise<RecResult> {
    const session = await this.ensure();
    if (sw < 2 || sh < 2) return { text: "", score: 0, chars: [] };
    let W = Math.max(8, Math.ceil((sw * REC_H) / sh));
    if (W > REC_MAX_W) W = REC_MAX_W;
    const canvas = createCanvas(W, REC_H);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, REC_H);
    ctx.drawImage(src as Image, sx, sy, sw, sh, 0, 0, W, REC_H);
    const px = ctx.getImageData(0, 0, W, REC_H).data;
    const n = W * REC_H;
    const tensor = new Float32Array(3 * n);
    for (let i = 0, p = 0; i < n; i++, p += 4) tensor[i] = px[p]! / 127.5 - 1;
    tensor.copyWithin(n, 0, n);
    tensor.copyWithin(2 * n, 0, n);
    const out = await session.run({ [session.inputNames[0]!]: new ort.Tensor("float32", tensor, [1, 3, REC_H, W]) });
    const o = out[session.outputNames[0]!]!;
    const [, T, C] = o.dims as number[];
    return ctcDecode(o.data as Float32Array, T!, C!, this.dict);
  }

  async close(): Promise<void> {
    await this.session?.release();
    this.session = null;
  }
}

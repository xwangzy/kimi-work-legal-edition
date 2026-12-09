/**
 * 横放扫描页（第 78 批真实尽调材料：执行和解协议整页旋转 90° 扫描）：方向分类模型只纠正单行 180°，整页侧放时检测不到文字行，
 * 原先整页识别为空、材料显示“1 字”。整页几乎没认出字、或认出的字置信度偏低（整页倒置）时，转 180°、90° 与 270° 再认，取认出字数 × 平均置信度最高的一版。
 */
import type { OcrEngine, OcrPageResult } from "./ocr-engine.ts";

export interface Bitmap4 {
  width: number;
  height: number;
  data: Uint8Array;
}

/** 认出的有效字数（不计空白）少于这个数就试旋转：正常扫描页远多于此，空白页、只有页码的页转了也认不出更多。 */
export const ROTATE_RETRY_BELOW = 20;

/** 四通道位图顺时针转 90°（turns=1）、180°（2）、270°（3）。 */
export function rotateBitmap(b: Bitmap4, turns: 1 | 2 | 3): Bitmap4 {
  const { width: w, height: h, data } = b;
  const ow = turns === 2 ? w : h;
  const oh = turns === 2 ? h : w;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [nx, ny] = turns === 1 ? [h - 1 - y, x] : turns === 2 ? [w - 1 - x, h - 1 - y] : [y, w - 1 - x];
      const s = (y * w + x) * 4;
      const d = (ny * ow + nx) * 4;
      out[d] = data[s]!;
      out[d + 1] = data[s + 1]!;
      out[d + 2] = data[s + 2]!;
      out[d + 3] = data[s + 3]!;
    }
  }
  return { width: ow, height: oh, data: out };
}

const strength = (r: OcrPageResult) => r.text.replace(/\s+/g, "").length * (r.meanScore || 0);

/**
 * 认出了不少字、平均置信度却低于这个数，也试旋转（第 78 批盲评 T3：终审判决 32 页扫描件里 29 页整页倒置，
 * 倒着认出的是一串乱字——字数够、置信度约 0.5，原先不重试，判决结果读不出来）。与质量判定的“低置信度”同一口径。
 */
export const ROTATE_RETRY_SCORE_BELOW = 0.6;

/** 转正后“已明显够好”：倒置页转正后置信度一般在 0.9 上下。 */
const strongEnough = (r: OcrPageResult) => (r.meanScore || 0) >= 0.85 && r.text.replace(/\s+/g, "").length >= ROTATE_RETRY_BELOW;

const TURNS = { 90: 1, 180: 2, 270: 3 } as const;

/**
 * 先按原方向认；认出的字太少或置信度偏低，再试 180°、90° 与 270°。返回最好的一版与用了哪个角度（0 表示原方向）。
 * hint 是同一份文件上一页用的角度（第 78 批盲评 T3 复测：终审判决 32 页整页倒置，其中 3 页字少、倒着认的乱字置信度恰在 0.6 上下，
 * 被当成正常页留下）——整份倒置的扫描件先按上一页的角度认，够好就直接用；不够好再走原流程，两版取好的。
 */
export async function recognizeAnyOrientation(engine: OcrEngine, bitmap: Bitmap4, hint: 0 | 90 | 180 | 270 = 0): Promise<{ result: OcrPageResult; degrees: 0 | 90 | 180 | 270 }> {
  let hinted: { result: OcrPageResult; degrees: 0 | 90 | 180 | 270 } | null = null;
  if (hint) {
    const r = await engine.recognize(rotateBitmap(bitmap, TURNS[hint]));
    hinted = { result: r, degrees: hint };
    if (strongEnough(r)) return hinted;
  }
  const first = await engine.recognize(bitmap);
  const firstOk = first.text.replace(/\s+/g, "").length >= ROTATE_RETRY_BELOW && (first.meanScore || 0) >= ROTATE_RETRY_SCORE_BELOW;
  if (firstOk && (!hinted || strength(first) >= strength(hinted.result))) return { result: first, degrees: 0 };
  let best: { result: OcrPageResult; degrees: 0 | 90 | 180 | 270 } = { result: first, degrees: 0 };
  if (hinted && strength(hinted.result) > strength(best.result)) best = hinted;
  for (const [turns, degrees] of [[2, 180], [1, 90], [3, 270]] as const) {
    if (degrees === hint) continue;
    if (best.degrees !== 0 && strongEnough(best.result)) break;
    const r = await engine.recognize(rotateBitmap(bitmap, turns));
    if (strength(r) > strength(best.result)) best = { result: r, degrees };
  }
  return best;
}

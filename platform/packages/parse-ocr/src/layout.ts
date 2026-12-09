/**
 * OCR 版面还原（第 79 批）：逐框识别（per-box）后，按坐标把文字框排回“行”，同一行里按横向位置排，
 * 框间距大的写成“ | ”（表格的列、表单的栏），小的写空格。
 *
 * 为什么要这一步：识别库默认的 per-line 会把同一水平线上的框拼成一张图再认，证书、表单、对账单
 * 这类左右分栏的版面会把两栏的字揉在一起（两套真实尽调案例 47 页基准：证书页字符错误率 0.56）；
 * 改成逐框认之后字认对了，但输出是一框一行，表格的一行被拆成十几行，金额和账号对不上号。
 * 这里只用识别结果里的框坐标，不再调模型。
 *
 * 不处理：多栏正文（报纸式左右两栏）的阅读顺序——法律材料里少见，按行合并与原先 per-line 同样效果，不更差。
 */

export interface OcrBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutInput {
  text: string;
  score: number;
  box: OcrBox | number[][] | unknown;
}

export interface LayoutLine<T extends LayoutInput = LayoutInput> {
  /** 合并后的整行文字（列间“ | ”）。 */
  text: string;
  /** 本行各框，按横向顺序。 */
  items: T[];
  /** 本行最低置信度（低置信度提示按最弱的框算）。 */
  minScore: number;
  y: number;
  /** 各框文字在本行 text 里的起点（与 items 一一对应）。 */
  offsets: number[];
}

/** 识别库给的框可能是 {x,y,width,height}，也可能是四点坐标；统一成矩形。没有坐标返回 null。 */
export function toRect(box: unknown): OcrBox | null {
  if (!box) return null;
  if (typeof box === "object" && !Array.isArray(box)) {
    const b = box as Partial<OcrBox>;
    if ([b.x, b.y, b.width, b.height].every((v) => typeof v === "number" && Number.isFinite(v))) return b as OcrBox;
    return null;
  }
  if (Array.isArray(box) && box.length >= 2 && box.every((p) => Array.isArray(p) && p.length >= 2)) {
    const xs = (box as number[][]).map((p) => p[0]!);
    const ys = (box as number[][]).map((p) => p[1]!);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  }
  return null;
}

function median(ns: number[]): number {
  if (!ns.length) return 0;
  const s = [...ns].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/**
 * 把框排成行。规则：
 * - 按框的竖直中心排序，依次归行：与当前行竖直方向重叠超过较矮者高度的一半，归入该行；
 * - 行内按 x 排；相邻框间距 > 2 倍行高 → “ | ”，> 0.6 倍行高 → 空格，否则直接相连；
 * - 竖排框（高远大于宽，如竖写的表头）不参与归行，按自身位置单独成行。
 */
export function layoutLines<T extends LayoutInput>(items: T[]): LayoutLine<T>[] {
  const withRect = items.map((it) => ({ it, r: toRect(it.box) }));
  if (withRect.some((w) => !w.r)) {
    // 没有坐标就保持识别库原顺序（测试桩、旧数据），一框一行
    return items.map((it) => ({ text: it.text, items: [it], minScore: it.score, y: 0, offsets: [0] }));
  }
  const rows: { top: number; bottom: number; cells: { it: T; r: OcrBox }[] }[] = [];
  const sorted = withRect.map((w) => ({ it: w.it, r: w.r! })).sort((a, b) => a.r.y + a.r.height / 2 - (b.r.y + b.r.height / 2));
  for (const c of sorted) {
    const vertical = c.r.height > c.r.width * 2.5 && [...c.it.text].length > 1;
    const top = c.r.y, bottom = c.r.y + c.r.height;
    let best: (typeof rows)[number] | null = null;
    let bestOverlap = 0;
    if (!vertical) {
      for (const row of rows.slice(-6)) {
        const overlap = Math.min(bottom, row.bottom) - Math.max(top, row.top);
        const minH = Math.min(c.r.height, row.bottom - row.top);
        if (overlap > minH * 0.5 && overlap > bestOverlap) { best = row; bestOverlap = overlap; }
      }
    }
    if (best) {
      best.cells.push(c);
      // 行的上下沿只按多数框的高度走，不让一个特别高的框把下一行吸进来
      best.bottom = Math.min(Math.max(best.bottom, bottom), best.top + median(best.cells.map((x) => x.r.height)) * 1.3);
    } else rows.push({ top, bottom, cells: [c] });
  }
  return rows
    .sort((a, b) => a.top - b.top)
    .map((row) => {
      const cells = row.cells.sort((a, b) => a.r.x - b.r.x);
      const h = median(cells.map((c) => c.r.height)) || 1;
      let text = "";
      const offsets: number[] = [];
      cells.forEach((c, i) => {
        if (i > 0) {
          const prev = cells[i - 1]!;
          const gap = c.r.x - (prev.r.x + prev.r.width);
          text += gap > h * 2 ? " | " : gap > h * 0.6 ? " " : "";
        }
        offsets.push(text.length);
        text += c.it.text;
      });
      return { text, items: cells.map((c) => c.it), minScore: Math.min(...cells.map((c) => c.it.score)), y: row.top, offsets };
    });
}

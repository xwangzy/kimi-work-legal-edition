/**
 * 图标线宽按设备像素比对齐（第 72 批，D-300 第 4 条；A2 §1.4 D；第 74 批 D4 A10 §5 改目标值）。
 * 图标用 non-scaling-stroke（线宽按 CSS 像素算、不随图标尺寸缩放）。设计值是 macOS Retina（2x）上的 1.5 CSS px（3 个物理像素）。
 * 各缩放下取“1.5 CSS px 对齐到整数物理像素”，对齐后与 1.5 相差超过 15% 时不对齐、直接用 1.5：
 *   1x → 1.5（1 或 2 个物理像素都偏 33%）、1.25x → 1.6、1.5x → 1.333、1.75x → 1.714、2x → 1.5（CSS px）。
 * 第 72 批原规则是 round(1.4 × dpr)，1x 落到 1 CSS px：Windows 100% 实机图标墨量只有 Mac 的 65%（A10 实测 30.5 对 47.2），
 * 而 24 网格的图标按 16～18px 显示、坐标本来就不在整像素上，1px 线宽并不会因此更清楚，只是更细更灰；1.75x 原规则给 1.143 同样偏细。
 * 写到 <html> 的 --icon-stroke；缩放（系统缩放、界面字号缩放）变化时重算。
 */
const DESIGN_STROKE = 1.5;
const MAX_DRIFT = 0.15;

export function iconStrokeFor(dpr: number): number {
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const snapped = Math.max(1, Math.round(DESIGN_STROKE * d)) / d;
  return Math.abs(snapped - DESIGN_STROKE) / DESIGN_STROKE > MAX_DRIFT ? DESIGN_STROKE : snapped;
}

export function applyIconStroke(win: Window = window): void {
  const root = win.document.documentElement;
  const apply = () => {
    const dpr = win.devicePixelRatio || 1;
    root.style.setProperty("--icon-stroke", `${Number(iconStrokeFor(dpr).toFixed(3))}px`);
    // 只在“当前这个像素比”变化时触发一次，触发后按新像素比重新挂
    const mq = win.matchMedia?.(`(resolution: ${dpr}dppx)`);
    mq?.addEventListener?.("change", apply, { once: true });
  };
  apply();
}

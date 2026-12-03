/**
 * 窗口尺寸与位置（第 72 批，D-300 第 1 条）：按所在屏幕的工作区算初始尺寸、记住上次的位置 / 尺寸 / 最大化。
 *
 * - 初始：工作区约 90% × 92%，宽夹在 960～1440、高夹在 640～900，再与工作区取小；居中。
 *   第 75 批（D-333）：原先 82% × 86% 让 Windows 125% / 150% 的逻辑视口只有 1260×702 / 1050×640（Mac 常见 1417×869），
 *   同一套版式在 Windows 上显得“大、挤”。改为 90% × 92%；工作区本身就小（逻辑宽 ≤ 1366 或高 ≤ 768，如 1080p / 150%、1366×768 笔记本）时取 94% × 94%，
 *   仍是窗口化、居中（第 72 批用户明确不要“启动即铺满”）。1080p / 125%（约 1536×816）→ 1382×751；1080p / 150%（约 1280×688）→ 1203×647。
 *   版式另按可用高度分档收紧（styles-density.css），两端同一套 CSS；
 * - 最小：960×600，且不超过工作区（小屏或高缩放时最小尺寸本身不能把窗口撑出屏幕）；
 * - 记忆：resize / move / maximize / unmaximize 防抖写 userData/window-state.json（逻辑像素）；
 *   启动时保存的矩形与某个显示器工作区相交不足一半就不用（外接屏拔掉后窗口不会跑到屏幕外），回到居中；
 *   保存的尺寸**放不下**那块工作区（换到更小的屏、缩放调高）→ 不夹成满屏，回到按比例的初始尺寸并居中；
 *   显示器缩放比例与保存时不同 → 回到按比例的初始尺寸并居中（逻辑像素的位置与尺寸跨缩放都没有意义；保留尺寸会让窗口换一次缩放就永久变小 / 变大——产品评分第二轮 F1）。
 *   第 72 批 Windows 实机（运行 45955267514）：100% 下记住的 1440×888 到 150%（逻辑工作区 1280×688）被夹成整块工作区，窗口“铺满全屏”；
 *   回到 100% 又按那个贴边矩形恢复到左上角——即用户最初说的“Windows 启动是全屏”的另一条路径；
 * - 默认窗口化：只有上次关闭时是最大化才恢复最大化。
 *
 * 纯函数（initialBounds / minSize / overlapRatio / restoreBounds）不依赖 Electron，用例直接调；
 * attachWindowState 只接 BrowserWindow 的事件与 fs，主进程窗口创建段调用。
 */
const fs = require("node:fs");
const path = require("node:path");

const LIMITS = Object.freeze({ minW: 960, maxW: 1440, minH: 640, maxH: 900, floorW: 960, floorH: 600, ratioW: 0.9, ratioH: 0.92, compactW: 1366, compactH: 768, compactRatio: 0.94 });

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const isRect = (r) => !!r && [r.x, r.y, r.width, r.height].every((n) => typeof n === "number" && Number.isFinite(n)) && r.width > 0 && r.height > 0;

/** 最小尺寸：960×600，且不超过工作区。 */
function minSize(wa) {
  return { minWidth: Math.min(LIMITS.floorW, Math.floor(wa.width)), minHeight: Math.min(LIMITS.floorH, Math.floor(wa.height)) };
}

/** 工作区本身就小（逻辑宽 ≤ 1366 或高 ≤ 768）。 */
function compactArea(wa) {
  return wa.width <= LIMITS.compactW || wa.height <= LIMITS.compactH;
}

/** 初始矩形：工作区 90%×92%（小工作区 94%×94%），夹到 960～1440 × 640～900，再不超过工作区；在工作区内居中。 */
function initialBounds(wa) {
  const compact = compactArea(wa);
  const rw = compact ? LIMITS.compactRatio : LIMITS.ratioW;
  const rh = compact ? LIMITS.compactRatio : LIMITS.ratioH;
  const width = Math.min(clamp(Math.round(wa.width * rw), LIMITS.minW, LIMITS.maxW), Math.floor(wa.width));
  const height = Math.min(clamp(Math.round(wa.height * rh), LIMITS.minH, LIMITS.maxH), Math.floor(wa.height));
  return { x: Math.round(wa.x + (wa.width - width) / 2), y: Math.round(wa.y + (wa.height - height) / 2), width, height };
}

/**
 * 第 75 批升级：第 72～74 批按 82% × 86% 算出、律师没拖动过的缺省尺寸（保存的宽高恰好等于旧公式的结果）视为“没选过”，
 * 换成新的缺省尺寸；律师自己拖过的尺寸照旧记住。
 */
function legacyDefault(saved, wa) {
  const width = Math.min(clamp(Math.round(wa.width * 0.82), LIMITS.minW, LIMITS.maxW), Math.floor(wa.width));
  const height = Math.min(clamp(Math.round(wa.height * 0.86), LIMITS.minH, LIMITS.maxH), Math.floor(wa.height));
  return saved.v !== 2 && Math.round(saved.width) === width && Math.round(saved.height) === height && !(width === Math.floor(wa.width) && height === Math.floor(wa.height));
}

/** rect 落在 area 里的面积占 rect 自身面积的比例（0～1）。 */
function overlapRatio(rect, area) {
  if (!isRect(rect) || !isRect(area)) return 0;
  const w = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
  const h = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (rect.width * rect.height);
}

/**
 * 启动时的窗口矩形：保存的矩形与某个显示器工作区相交 ≥ 一半 → 用它（尺寸再夹到那块工作区与最小尺寸之间）；
 * 否则在 fallback 工作区（鼠标所在屏）按 initialBounds 居中。返回 { bounds, maximized, workArea }。
 */
function restoreBounds(saved, workAreas, fallback) {
  const s = saved && typeof saved === "object" ? saved : null;
  if (s && isRect(s)) {
    let best = null;
    let bestRatio = 0;
    for (const wa of workAreas || []) {
      const r = overlapRatio(s, wa);
      if (r > bestRatio) {
        bestRatio = r;
        best = wa;
      }
    }
    if (best && bestRatio >= 0.5) {
      const maximized = s.maximized === true;
      // 放不下：回到按比例的初始尺寸（不把窗口夹成整块工作区）
      const rescaled = typeof s.scale === "number" && typeof best.scaleFactor === "number" && Math.abs(s.scale - best.scaleFactor) > 0.01;
      if (rescaled || legacyDefault(s, best) || Math.round(s.width) > Math.floor(best.width) || Math.round(s.height) > Math.floor(best.height)) {
        return { bounds: initialBounds(best), maximized, workArea: best };
      }
      const m = minSize(best);
      const width = clamp(Math.round(s.width), m.minWidth, Math.floor(best.width));
      const height = clamp(Math.round(s.height), m.minHeight, Math.floor(best.height));
      const x = clamp(Math.round(s.x), best.x, best.x + best.width - width);
      const y = clamp(Math.round(s.y), best.y, best.y + best.height - height);
      return { bounds: { x, y, width, height }, maximized, workArea: best };
    }
  }
  return { bounds: initialBounds(fallback), maximized: !!s && s.maximized === true, workArea: fallback };
}

function readState(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    return j && typeof j === "object" ? j : null;
  } catch {
    return null;
  }
}

function writeState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  } catch {
    // 写不进（磁盘满、权限）：下次启动按缺省居中，不影响使用
  }
}

/**
 * 窗口创建前调用：读 userData/window-state.json，按当前显示器算出 BrowserWindow 的尺寸选项。
 * screen 是 Electron 的 screen 模块（ready 之后才能用）。
 */
function windowOptions(screen, file) {
  const displays = screen.getAllDisplays().map((d) => ({ ...d.workArea, scaleFactor: d.scaleFactor }));
  const near = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const fallback = { ...near.workArea, scaleFactor: near.scaleFactor };
  const r = restoreBounds(readState(file), displays, fallback);
  return { ...r.bounds, ...minSize(r.workArea), maximized: r.maximized };
}

/** 窗口所在显示器的缩放比例（记进 window-state.json，下次启动比较用）；取不到给 null。 */
function scaleOfWindow(screen, win) {
  try {
    const f = screen.getDisplayMatching(win.getBounds()).scaleFactor;
    return typeof f === "number" && Number.isFinite(f) ? f : null;
  } catch {
    return null;
  }
}

/** 窗口创建后调用：防抖记下位置 / 尺寸 / 最大化（与所在显示器缩放比例）；最大化时只改标记、保留还原尺寸。 */
function attachWindowState(win, file, delayMs = 500, scaleOf = null) {
  let timer = null;
  let normal = win.getNormalBounds ? win.getNormalBounds() : win.getBounds();
  const flush = () => {
    timer = null;
    if (win.isDestroyed()) return;
    const maximized = win.isMaximized();
    if (!maximized && !win.isMinimized() && !win.isFullScreen()) normal = win.getBounds();
    const scale = typeof scaleOf === "function" ? scaleOf() : null;
    writeState(file, { ...normal, maximized, v: 2, ...(typeof scale === "number" ? { scale } : {}) });
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, delayMs);
  };
  for (const ev of ["resize", "move", "maximize", "unmaximize"]) win.on(ev, schedule);
  win.on("close", () => {
    if (timer) clearTimeout(timer);
    flush();
  });
}

module.exports = { LIMITS, minSize, compactArea, legacyDefault, initialBounds, overlapRatio, restoreBounds, windowOptions, attachWindowState, scaleOfWindow, readState, writeState };

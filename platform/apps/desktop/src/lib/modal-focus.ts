/**
 * 第 76 批（N-U9）：弹窗的焦点——打开时把焦点移进弹窗、Tab / Shift+Tab 只在弹窗里循环、关闭时还给打开它的控件。
 * 原来弹窗完全不管焦点：键盘与读屏用户每开一个弹窗都会把焦点留在后面的页面上，关掉后焦点落到页面开头。
 * 这里只用极小的 DOM 形状（用例用假元素测，不引 jsdom）。Esc 仍由 lib/escape-keys.ts 分层处理；嵌套弹窗只由最上面一个处理 Tab。
 */

export interface FocusItem {
  focus(): void;
  /** 没有布局（display:none、所在折叠区收起）时为空——这类控件 Tab 走不到，不算进循环。 */
  getClientRects?(): { length: number };
}
export interface FocusBox extends FocusItem {
  contains(other: unknown): boolean;
  querySelectorAll(selectors: string): ArrayLike<unknown>;
  isConnected?: boolean;
}

/** Tab 能走到的控件（tabindex="-1" 的不算）。 */
export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "summary",
  '[contenteditable="true"]',
  "[tabindex]",
]
  .map((s) => `${s}:not([tabindex="-1"])`)
  .join(", ");

/** 打开时优先聚焦的填写项。不选第一个按钮：确认类弹窗的第一个按钮常是“确定删除”“确定停用”，焦点落上去按回车就生效。 */
export const FIRST_FIELD_SELECTOR = ['input:not([disabled]):not([type="hidden"])', "textarea:not([disabled])", "select:not([disabled])"]
  .map((s) => `${s}:not([tabindex="-1"])`)
  .join(", ");

function visible(el: unknown): el is FocusItem {
  if (!el || typeof (el as FocusItem).focus !== "function") return false;
  const rects = (el as FocusItem).getClientRects;
  return typeof rects !== "function" || rects.call(el).length > 0;
}

/** 弹窗里按文档顺序排列、看得见的可聚焦控件。 */
export function focusableIn(box: FocusBox, selector = FOCUSABLE_SELECTOR): FocusItem[] {
  return Array.from(box.querySelectorAll(selector)).filter(visible);
}

/**
 * 打开时焦点放哪：焦点已在弹窗里（某个控件 autoFocus）就不动（null）；否则第一个看得见的填写项；没有填写项就放在弹窗本身（tabIndex=-1，
 * 读屏会读出弹窗标题，再按 Tab 从第一个控件开始）。纯函数。
 */
export function initialFocusTarget(box: FocusBox, active: unknown): FocusItem | null {
  if (active && box.contains(active)) return null;
  return focusableIn(box, FIRST_FIELD_SELECTOR)[0] ?? box;
}

/**
 * 按 Tab / Shift+Tab 时焦点该去哪：在最后一个按 Tab → 回到第一个；在第一个（或弹窗本身、或焦点跑到了弹窗外）按 Shift+Tab → 最后一个；
 * 焦点在弹窗外按 Tab → 第一个；弹窗里没有可聚焦控件 → 留在弹窗本身。其余交给浏览器（null）。纯函数。
 */
export function tabTarget<T>(items: readonly T[], active: unknown, shift: boolean, box: T): T | null {
  if (items.length === 0) return box;
  const i = items.indexOf(active as T);
  if (shift) return i <= 0 ? (items[items.length - 1] ?? null) : null;
  return i === -1 || i === items.length - 1 ? (items[0] ?? null) : null;
}

/**
 * 弹窗的 Tab 处理（与 escape-keys 的 modalEscape 同一个监听里调用）：只有最上面的弹窗处理；别的控件已经处理过这次 Tab（defaultPrevented）就不管。
 * 处理了返回 true。
 */
export function modalTab(
  e: { key: string; shiftKey: boolean; defaultPrevented: boolean; preventDefault(): void },
  top: boolean,
  box: FocusBox | null,
  active: unknown,
): boolean {
  if (e.key !== "Tab" || !top || !box || e.defaultPrevented) return false;
  const next = tabTarget<FocusItem>(focusableIn(box), active, e.shiftKey, box);
  if (!next) return false;
  e.preventDefault();
  next.focus();
  return true;
}

/**
 * 关闭时把焦点还给谁：打开它的控件还在文档里、且焦点没被别处接走（关闭后焦点落在 body 或仍在这个弹窗里）才还；
 * 打开时焦点本来就在 body（例如启动时弹出的卡）不还；弹窗还在文档里（React 开发模式的重复挂载演练）不还。纯函数。
 */
export function restoreFocusTarget<T extends { isConnected?: boolean; focus(): void }>(opener: T | null | undefined, active: unknown, body: unknown, box: FocusBox | null): T | null {
  if (!opener || opener === body || opener.isConnected === false) return null;
  if (box && box.isConnected) return null;
  if (active && active !== body && !(box && box.contains(active))) return null;
  return opener;
}

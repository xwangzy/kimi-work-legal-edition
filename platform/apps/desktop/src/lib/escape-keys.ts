/**
 * 第 75 批第四轮复核 P2-1（R8）：Esc 在弹窗与浮在页面上的面板（上手面板）之间的分工。
 * 两边都在 window 上听 keydown；弹窗先处理时会关闭自己，React 在两次监听之间就把它卸载了——面板这时查不到弹窗，
 * 所以弹窗处理 Esc 时一律 preventDefault（“这次 Esc 已被用掉”），面板先看这个标记，再看上面还有没有弹窗。不依赖监听的注册先后。
 */
export function modalEscape(e: { key: string; preventDefault(): void }, top: boolean, close: () => void): boolean {
  if (e.key !== "Escape" || !top) return false;
  e.preventDefault();
  close();
  return true;
}

/** 面板该不该因这次 Esc 收起：弹窗已用掉这次 Esc、或上面还开着弹窗，都不收。 */
export function panelClosesOnEscape(e: { key: string; defaultPrevented: boolean }, modalOpen: boolean): boolean {
  return e.key === "Escape" && !e.defaultPrevented && !modalOpen;
}

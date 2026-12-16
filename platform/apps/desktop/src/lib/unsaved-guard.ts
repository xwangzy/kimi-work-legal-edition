/** 没存的段：报给主进程，关窗、退出、装更新前由它回头叫界面先存（见 electron/unsaved-guard.cjs）。浏览器里打开时走浏览器自己的离开提示。 */
interface Bridge {
  reportUnsaved?: (n: number) => void;
  onSaveNow?: (cb: () => Promise<number>) => () => void;
}
const bridge = (): Bridge | undefined => (typeof window === "undefined" ? undefined : (window as unknown as { zrKernel?: Bridge }).zrKernel);

let saver: (() => Promise<number>) | null = null;
let count = 0;

/** 现在这一页怎么把没存的存掉；返回还剩几段没存上。返回注销函数。 */
export function bindSaver(f: () => Promise<number>): () => void {
  saver = f;
  return () => {
    if (saver === f) saver = null;
  };
}
export function reportUnsaved(n: number): void {
  if (n === count) return;
  count = n;
  bridge()?.reportUnsaved?.(n);
}
export const unsavedCount = (): number => count;

/** 应用启动时接一次。 */
export function startUnsavedGuard(): void {
  const b = bridge();
  if (b?.reportUnsaved) {
    b.reportUnsaved(0);
    b.onSaveNow?.(async () => (saver ? await saver() : count));
    return;
  }
  window.addEventListener("beforeunload", (e) => {
    if (count > 0) e.preventDefault();
  });
}

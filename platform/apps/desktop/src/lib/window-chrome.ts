/**
 * 无边框窗口的界面一侧（第 64 批）：在 <html> 上标 frameless 与平台（plat-darwin / plat-win32），styles-window.css 据此
 * 留出顶部 40px 拖动条、给 macOS 红绿灯与 Windows 窗口控件让位；界面明暗变了通知主进程给 Windows 控件浮层换色。
 * 网页开发形态（浏览器里的开发桥）没有 zrKernel，什么都不做。preload 的接口只经 api.ts 取（windowBridge），这里不直接碰 window.zrKernel。
 */
export function applyWindowChrome(w: { zrKernel?: { frameless?: boolean; platform?: string; setWindowTheme?: (t: "light" | "dark") => void } }, doc: Document = document): void {
  const k = w.zrKernel;
  if (!k?.frameless) return;
  const root = doc.documentElement;
  root.classList.add("frameless", `plat-${k.platform === "darwin" ? "darwin" : k.platform === "win32" ? "win32" : "other"}`);
  if (k.platform === "win32") wireScrollReveal(doc);
  if (!k.setWindowTheme) return;
  let last = "";
  const sync = () => {
    const t = root.dataset.theme === "dark" ? "dark" : "light";
    if (t === last) return;
    last = t;
    k.setWindowTheme!(t);
  };
  sync();
  new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
}

/** 滚动停下后滑块再留多久（毫秒）：与 macOS 覆盖式滚动条停下后淡出的时长相近。 */
export const SCROLL_REVEAL_MS = 900;

/**
 * Windows 滚动条“滚动时才出现”（第 74 批 D4，A10 §3）：macOS 的覆盖式滚动条平时不显示、滚动时出现、停下约 1 秒后淡出；
 * Windows 上是自绘细滚动条（styles-window.css），滑块平时透明。任何元素滚动时给它标 data-kwl-scrolling，停下 SCROLL_REVEAL_MS 后撤掉，
 * 样式据此显示滑块；指针移到滚动条上（悬停、拖动）时由样式直接显示。
 * 不用“悬停滚动区就显示”的纯样式写法：Chromium 不会因为滚动区本身的悬停状态变化而重画自绘滚动条（A10 实测，滑块一直不出现或不消失）；
 * 属性变化会重画。用 data 属性而不是类名：React 重设 className 时会把临时类名冲掉。
 */
export function wireScrollReveal(doc: Document = document, delayMs: number = SCROLL_REVEAL_MS): () => void {
  if (typeof doc.addEventListener !== "function") return () => {};
  const timers = new Map<Element, ReturnType<typeof setTimeout>>();
  const onScroll = (e: Event) => {
    const el = e.target;
    if (!el || typeof (el as Element).setAttribute !== "function") return; // 文档本身滚动（target 是 document）不处理
    const t = el as Element;
    const prev = timers.get(t);
    if (prev) clearTimeout(prev);
    else t.setAttribute("data-kwl-scrolling", "");
    timers.set(
      t,
      setTimeout(() => {
        timers.delete(t);
        t.removeAttribute("data-kwl-scrolling");
      }, delayMs),
    );
  };
  doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => {
    doc.removeEventListener("scroll", onScroll, { capture: true } as EventListenerOptions);
    for (const [t, h] of timers) {
      clearTimeout(h);
      t.removeAttribute("data-kwl-scrolling");
    }
    timers.clear();
  };
}

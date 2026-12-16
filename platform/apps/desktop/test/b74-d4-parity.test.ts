/**
 * 第 74 批工作线丁 D4（V48，A10 双端一致性审计）：以 macOS 为基准消除 Windows 的根因差异——
 * 主字体度量、滚动条占宽与常显、灰度抗锯齿、图标线宽（见 b72-ui）、焦点环、等宽字体里的中文。
 * 这些都是样式 / 窗口参数层的接线，用例核对“机制在、且 macOS 不受影响”（macOS 上的令牌值为 0 / 不引用）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SCROLL_REVEAL_MS, wireScrollReveal } from "../src/lib/window-chrome.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");
const tokens = () => src("../../packages/design-tokens/src/tokens.css");
const block = (css: string, sel: string): string => {
  const i = css.indexOf(`${sel} {`);
  assert.ok(i >= 0, `${sel} 规则不在`);
  return css.slice(i, css.indexOf("}", i) + 1);
};

test("主字体度量：Windows 栈最前是只含空格的 Segoe UI 本地面，纵向度量改写为 SF 的实测值；macOS 栈不变、不引用它", () => {
  const fonts = src("src/assets/fonts/fonts.css");
  const face = /@font-face \{\s*font-family: "KWL Metrics";([^}]*)\}/.exec(fonts);
  assert.ok(face, "KWL Metrics 字体面不在");
  const body = face![1]!;
  assert.match(body, /src: local\("Segoe UI"\), local\("SegoeUI"\);/, "只用本机字体，不下载");
  assert.match(body, /unicode-range: U\+0020;/, "只含空格：只决定主字体度量，不画任何可见字形");
  assert.match(body, /font-weight: 100 900;/, "任何字重都用这一面，不触发合成粗体");
  assert.match(body, /ascent-override: 97%;\s*descent-override: 22%;\s*line-gap-override: 0%;/, "Mac 实测拟合值（A10 附录：154 组字号 × 行高全部吻合）");
  const win = block(tokens(), "html.plat-win32");
  assert.match(win, /--font-sans: "KWL Metrics", "Segoe UI Variable Text"/, "度量面必须排第一（CSS：第一个含空格的字体是主字体）");
  assert.doesNotMatch(block(tokens(), "html.plat-darwin"), /KWL Metrics|Noto/, "macOS 不引用");
});

test("滚动条占宽：令牌缺省 0（macOS 覆盖式），Windows 10px 且与自绘滚动条宽度一致；预留滚动条位置的容器都按它扣回内边距", () => {
  const t = tokens();
  assert.match(t, /:root \{[\s\S]*?--scrollbar-size: 0px;/, "缺省 0：macOS 与网页开发形态不变");
  const winSize = /--scrollbar-size: (\d+)px;/.exec(block(t, "html.plat-win32"));
  assert.ok(winSize, "Windows 的 --scrollbar-size 不在");
  const win = src("src/styles-window.css");
  const sb = /html\.plat-win32 ::-webkit-scrollbar \{ width: (\d+)px; height: (\d+)px; \}/.exec(win);
  assert.ok(sb, "自绘滚动条宽度写法变了，请同步本用例");
  assert.equal(sb![1], winSize![1], "令牌与滚动条实际宽度一致");
  assert.equal(sb![2], winSize![1]);
  // 预留滚动条位置（scrollbar-gutter: stable）的容器：内边距或外边距里扣掉 --scrollbar-size
  const all = ["src/styles.css", "src/styles-settings.css", "src/styles-start.css", "src/styles-deliverables.css", "src/styles-window.css"].map(src).join("\n");
  assert.match(all, /\.main \{ --main-pad-b: 48px; flex: 1; overflow: auto; padding: 36px calc\(48px - var\(--scrollbar-size\)\) var\(--main-pad-b\) 48px;/);
  assert.match(all, /\.main\.main-home \{ padding: 0 calc\(var\(--sp-6\) - var\(--scrollbar-size\)\) 0 var\(--sp-6\);/);
  assert.match(all, /\.main \{ --main-pad-b: 32px; padding: 24px calc\(20px - var\(--scrollbar-size\)\) var\(--main-pad-b\) 20px; \}/, "窄窗口");
  assert.match(all, /\.main\.dlws-main\.is-ws \{[^}]*padding: 32px calc\(32px - var\(--scrollbar-size\)\) 24px 32px;/);
  assert.match(all, /\.modal-card > \.modal-body \{[^}]*scrollbar-gutter: stable; padding: 0 calc\(24px - var\(--scrollbar-size\)\) 0 24px;/);
  assert.match(all, /\.dl-ws \.dl-list \{[^}]*margin: 0 calc\(-1 \* var\(--sp-2\) - var\(--scrollbar-size\)\) 0 calc\(-1 \* var\(--sp-2\)\);[^}]*scrollbar-gutter: stable;/);
  assert.match(all, /html\.plat-win32 \.sidebar-scroll \{ scrollbar-gutter: stable; margin-right: calc\(-1 \* var\(--scrollbar-size\)\); \}/);
  // 每个写了 scrollbar-gutter: stable 的规则都处理了占宽（新加的预留位置也要同步扣回）
  const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const f of ["src/styles.css", "src/styles-settings.css", "src/styles-start.css", "src/styles-deliverables.css", "src/styles-window.css", "src/styles-team.css", "src/styles-team-matters.css"]) {
    for (const m of strip(src(f)).matchAll(/([^{}]+)\{([^{}]*scrollbar-gutter: stable[^{}]*)\}/g)) {
      const sel = m[1]!.trim();
      if (sel === ".main") continue; // 设置页统一版心那条只加预留位置；扣回写在 styles.css 的 .main 主规则里（上面已核对）
      assert.match(m[2]!, /var\(--scrollbar-size\)/, `${f} ${sel} 预留了滚动条位置但没扣回占宽`);
    }
  }
});

test("滚动条常显：滑块平时透明，滚动中（data-kwl-scrolling）与悬停 / 拖动滑块时显示；颜色走令牌、随明暗", () => {
  const win = src("src/styles-window.css");
  assert.match(win, /html\.plat-win32 ::-webkit-scrollbar-thumb \{[^}]*background-color: transparent; \}/);
  assert.match(win, /html\.plat-win32 \[data-kwl-scrolling\]::-webkit-scrollbar-thumb \{ background-color: var\(--scrollbar-thumb\); \}/);
  assert.match(win, /html\.plat-win32 ::-webkit-scrollbar-thumb:hover, html\.plat-win32 ::-webkit-scrollbar-thumb:active \{ background-color: var\(--scrollbar-thumb-hover\); \}/);
  assert.doesNotMatch(win.replace(/\/\*[\s\S]*?\*\//g, ""), /:hover::-webkit-scrollbar-thumb/, "不用“悬停滚动区”写法：Chromium 不因滚动区悬停重画自绘滚动条");
  assert.match(tokens(), /--scrollbar-thumb: color-mix\(in srgb, var\(--text-primary\) \d+%, transparent\);/);
  assert.match(src("src/lib/window-chrome.ts"), /if \(k\.platform === "win32"\) wireScrollReveal\(doc\);/, "只在 Windows 接");
});

test("滚动时显示滑块：滚动的元素标 data-kwl-scrolling，停下后撤掉；连续滚动只在最后一次之后计时；文档本身滚动不处理", async () => {
  const listeners: ((e: Event) => void)[] = [];
  const doc = { addEventListener: (_t: string, f: (e: Event) => void) => listeners.push(f), removeEventListener: () => {} } as unknown as Document;
  const attrs = new Set<string>();
  const el = { setAttribute: (k: string) => attrs.add(k), removeAttribute: (k: string) => attrs.delete(k) } as unknown as Element;
  const stop = wireScrollReveal(doc, 30);
  assert.equal(listeners.length, 1);
  listeners[0]!({ target: el } as unknown as Event);
  assert.ok(attrs.has("data-kwl-scrolling"), "滚动中");
  await new Promise((r) => setTimeout(r, 20));
  listeners[0]!({ target: el } as unknown as Event);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(attrs.has("data-kwl-scrolling"), "持续滚动：从最后一次滚动起算");
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(!attrs.has("data-kwl-scrolling"), "停下后撤掉");
  listeners[0]!({ target: {} } as unknown as Event); // 文档滚动：target 不是元素，不抛错
  listeners[0]!({ target: el } as unknown as Event);
  stop();
  assert.ok(!attrs.has("data-kwl-scrolling"), "解除时清掉");
  assert.ok(SCROLL_REVEAL_MS >= 600 && SCROLL_REVEAL_MS <= 1500, "停下后约 1 秒隐去（macOS 节奏）");
  assert.doesNotThrow(() => wireScrollReveal({} as Document), "没有事件接口（测试替身）时不接");
});

test("抗锯齿：Windows 统一灰度（disable-lcd-text），只在 win32 加、在任何窗口创建之前", () => {
  const main = src("electron/main.cjs");
  const line = 'if (process.platform === "win32") app.commandLine.appendSwitch("disable-lcd-text");';
  assert.ok(main.includes(line), "开关不在或写法变了");
  assert.ok(main.indexOf(line) < main.indexOf("function createWindow("), "要在建窗口之前");
  assert.equal((main.match(/disable-lcd-text/g) ?? []).length, 1);
});

test("焦点环：没写焦点样式的元素统一用 --focus-ring（不再随平台缺省：macOS 系统蓝、Windows 黑白双色）", () => {
  assert.match(src("src/styles.css"), /\n:focus-visible \{ outline-color: var\(--focus-ring\); \}\n/);
});

test("等宽字体：Windows 为 Consolas + 随包 Noto Sans SC（等宽里的中文不再落到系统雅黑）；macOS 沿用缺省栈", () => {
  assert.match(block(tokens(), "html.plat-win32"), /--font-mono: Consolas, "Noto Sans SC", monospace;/);
  assert.doesNotMatch(block(tokens(), "html.plat-darwin"), /--font-mono/);
});

/**
 * 第 75 批（V49，D-333）：双端统一从“窗口与密度”根因处理——窗口按工作区比例放大，版式按可用高度分档收紧；两端同一套 CSS。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ws = require("../electron/window-state.cjs");
const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("窗口：Windows 125% / 150% 的缺省逻辑视口接近 Mac 常见尺寸，仍窗口化不铺满", () => {
  const w125 = ws.initialBounds({ x: 0, y: 0, width: 1536, height: 816 });
  const w150 = ws.initialBounds({ x: 0, y: 0, width: 1280, height: 688 });
  const mac14 = ws.initialBounds({ x: 0, y: 33, width: 1512, height: 912 });
  assert.ok(w125.width >= 1380 && w125.height >= 750, JSON.stringify(w125));
  assert.ok(w150.width > 1200 && w150.width < 1280 && w150.height < 688, JSON.stringify(w150));
  assert.ok(mac14.width >= 1360 && mac14.height >= 830, JSON.stringify(mac14));
  assert.equal(ws.LIMITS.maxW, 1440);
  assert.equal(ws.LIMITS.maxH, 900);
});

test("密度：两档按可用高度（< 820 / < 740），只收间距与字标；不改正文字号、不按平台分支；主入口最后引入", () => {
  const css = src("styles-density.css");
  assert.match(css, /@media \(max-height: 819\.98px\)/);
  assert.match(css, /@media \(max-height: 739\.98px\)/);
  assert.doesNotMatch(css, /font-size|line-height|--fs-/, "正文字号、行高不降");
  assert.doesNotMatch(css, /plat-win32|plat-darwin|data-platform/, "两端同一套 CSS");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.match(css, /\.home-wordmark-svg \{ height: 44px; \}/);
  assert.match(css, /\.home-wordmark-svg \{ height: 38px; \}/);
  const main = src("main.tsx");
  assert.ok(main.indexOf('import "./styles-density.css";') > main.indexOf('import { App } from "./App.tsx";'), "层叠在各页样式之后");
  // 首页主区不被通用页的上下内边距覆盖（.main.main-home 优先级更高）
  assert.match(src("styles.css"), /\.main\.main-home \{ padding: 0 /);
});

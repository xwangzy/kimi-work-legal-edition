import React from "react";
import { createRoot } from "react-dom/client";
import "@zr-legal/design-tokens/tokens.css";
import "./assets/fonts/fonts.css";
import "./styles.css";
import "./styles-window.css";
import { App } from "./App.tsx";
import "./styles-doc.css";
// V55：争点、对照、签发、导出、期限与分工
import "./styles-casework.css";
// V55：分析台（事实、证据与质证、要件与证明、风险）
import "./styles-analysis.css";
// V55：批量文书
import "./styles-batch.css";
// V55：写法与要点、我的方法、知识库
import "./styles-learned.css";
// V55：事项里的输入框与记录、目标篇幅
import "./styles-ask.css";
// V55：恢复份额、风控确认、本所治理、本人名下电脑
import "./styles-trust.css";
// 第 75 批（D-333）：按可用高度收紧版式密度——放在 App 之后引入，层叠在各页样式之后
import "./styles-density.css";
import { applyWindowChrome } from "./lib/window-chrome.ts";
import { applyIconStroke } from "./lib/icon-stroke.ts";
import { windowBridge } from "./api.ts";
import { startUnsavedGuard } from "./lib/unsaved-guard.ts";
import { applyUiTheme, applyUiZoom, readUiTheme, readUiZoom } from "./lib/ui-prefs.ts";

// 设置 → 通用 → 字号与外观：首次渲染前应用，避免闪动
applyUiZoom(readUiZoom());
applyUiTheme(readUiTheme());
// 第 64 批：无边框窗口（顶部拖动条、红绿灯 / 窗口控件让位、控件浮层随明暗换色）
applyWindowChrome(windowBridge());
// 第 72 批：图标线宽按设备像素比对齐到整数物理像素（Windows 125% / 150% 缩放下不再发虚）
applyIconStroke();

startUnsavedGuard();
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// 第 79 批：隔离预览框架的进程保活（预览空白根因，见 lib/safe-preview.ts），启动时就挂上，进到预览页时已就绪。
// 动态引入：静态引入会改变模块求值顺序，触发 MatterPlace 的循环引用（STANCE_GROUPS 初始化前被读）
void import("./lib/safe-preview.ts").then((m) => m.whenSandboxWarm(document));

# 工作线丁 D4 进度（第 74 批 V48：macOS 与 Windows 双端体验统一）

- worktree `.claude/worktrees/b74-d4`，分支 `claude/b74-d4`，起点 `b575feca`；未推送。
- 审计：`A10-双端一致性审计.md`；证据：`evidence/parity/`（mac-before、mac-after、win-sim、compare、gallery-sim）。

## 提交

| 提交 | 内容 |
|---|---|
| `3ae5cd00` fix(desktop) | 主字体度量面 KWL Metrics、滚动条占宽令牌与扣回、滑块滚动时才显示、Windows 灰度抗锯齿、图标线宽规则、全局焦点环颜色、Windows 等宽栈补中文；新用例 `b74-d4-parity.test.ts`，改 `b72-ui`（图标线宽）、`b72-fonts`（字体栈） |
| `d196cb07` feat(desktop) | e2e `gallery`：基线核对（对 Mac 表）、度量面加载状态、主区内容宽、图标线宽、文字彩边、字体实测找直接含文字节点、团队页 / 成员表 / 事项成员（前置不满足记跳过）；`open-overlay` / `close-overlays`；`windows-e2e.yml` 加 125% 一档与“弹层与窗口控件”整屏截图 |
| （本文件与 A10、证据） docs | 见下一提交 |

## 改动边界

- 只改样式、设计令牌、字体、窗口参数（主进程一个开关）与平台分支；`lib/window-chrome.ts`（平台外壳）、`lib/icon-stroke.ts`（线宽规则）两个库文件。
- **组件 .tsx 一个未改**（TeamMatter、TeamAdmin、Review、Sidebar 等均未碰），无业务逻辑、内核、云端、文案改动。

## 验证

- `apps/desktop`：`npx tsc --noEmit` 干净；客户端用例 119 个文件全部通过（watchdog，darwin），含样式令牌门禁、`b72-window-state`、`b64-window-auth`、`b60-security-hardening`（读工作流与驱动）。
- macOS 回归（Retina，同一无头环境改前 / 改后逐像素）：首页、方法库、问答、成果、期限提醒、设置通用 / 账号 / 用量（浅）+ 首页、问答（深）共 10 张，8 张 0 像素差；账号页差 1,662 像素 = “最近使用 6 → 19 分钟前”时间文字，用量页差 100 像素 = 额度环指针（实时数据），均非本改动。Mac 1x（非 Retina 外接屏）只有图标线宽变化（1 → 1.5，有意）。
- Windows：只有 Mac 上的**模拟**（`plat-win32` + 随包 Noto 真字体，西文用 Helvetica Neue 顶替 Segoe）：基线 154 组 × 4 种 DPR 与 Mac 全部一致；20 / 16px 标题墨迹上下缘与 Mac 相同（实机改前低 1px）；主区内容宽 1096 = Mac；150% 首页卡片换行、团队页面板右缘与 Mac 对齐；滚动条静止透明 / 滚动中显示 / 停下隐去。新 gallery 在 Mac 与模拟 Windows 上跑通（`gallery-sim/`），`baseline_mismatch` 均为空。
- 本机演练栈上把测试账号（d4-parity@example.test）的个人工作室升级成了团队，用来拍团队页基准；只在本机控制面。

## 需要真实 Windows 确认（下一次 windows-e2e，A10 §10）

度量面 `loaded` 与基线 0 不一致；文字彩边降到个位数；1440 宽主区内容 1096；滚动条静止无竖条、滚动出现停下消失、拖动正常；100% 图标观感；`00-桌面-弹层与窗口控件.png`（D16 浮层在遮罩下是否成亮块）；125% 档；团队页需团队管理员账号 + 团队共享事项（`entry=login-sms`）。

## 未做 / 后续

- D16 浮层底色透明：等实机证据再改。
- D15 其它滚动区（执行中栏、问答消息、复核两栏、弹层列表）溢出时仍占 10px；D18 个别 `translate(-50%)` 半像素。
- D17 首页 888 高时溢出 18px（两端相同的版式问题，不在本线）。

# 律师端界面层修改：实施与验收记录（第 75 批 V49，FIXUI）

- 依据：同目录 `11-客户端设计与功能评分-第一轮.md` 的 §3、§4。
- 本线范围：§4 第 2、3、5、6、7、8、18、19、20、21、22 条。第 1 条（P0 事实角标关联）由主线在集成分支做；第 4、9～17 条不在本线。
- 分支：`claude/b75-fixui`（worktree `.claude/worktrees/b75-fixui`，基于 `fe4e9f89`），未推送、未合并。
- 证据：截图在 `~/kwl-b75-work/evidence/fixui/`，下文只写文件名。
- 真实界面：本 worktree 的律师端网页形态（47880/47881），工作区 `~/kwl-b75-work/fixui-ws`，连 `~/kwl-b75-work/stack/client.env` 所指的本机栈。
  - 测试账号是新注册的，记在 `~/kwl-b75-work/fixui-accounts.json`（权限 600），本文不写。
  - 截图用 Playwright 驱动无头 Chromium。
- 真实数据：事项“返修核对货款纠纷（原告）”。
  - 用 K2.6 跑了一次“起草起诉状”（`run_7b80116a`），用时 15 分 50 秒，交付起诉状 1 份、Excel 3 份。
  - 为第 20 条追问了一轮（`run_5bdb2a6c`）。
  - 把个人工作室升级为团队，走第 18 条。
- 本文只写核实过的事。没有在真实界面看到的，写“未在真实界面核对”并说明原因。

## 没有改的范围（按协调要求）

- 没有改的文件：
  - `packages/kernel/**`（含 `services/artifact-facts.ts`）。
  - `apps/desktop/src/lib/citation-review.ts`，整个文件零改动，含 `FactMarkView`、`previewFactMarks()`。
  - `apps/desktop/src/lib/safe-preview.ts`，整个文件零改动，含 `FACT_BADGE`。
  - `lib/onboarding.ts`、`GuideCoach.tsx`、`GuideTour.tsx`，以及模型目录相关代码。
- 新增的接线函数放在 `apps/desktop/src/lib/preview-marks.ts`：
  - 从 `citation-review.ts` 引入 `previewCites`、`previewFactMarks` 和类型。
  - 从 `safe-preview.ts` 只引入类型 `PreviewCite`。
  - 数据形状 `facts: FactMark[]` 不变；主线要加的可选字段 `unmatched?` 原样传过去。
- `platform/content/dev-content-key-fingerprints.json` 是 `npm run pretest` 改出来的，没有提交。

## 提交

| 提交 | 内容 |
|---|---|
| `3c1a9d8a` | 第 2、3、22 条：预览事实角标接线（`lib/preview-marks.ts`；任务页判定引用后保留事实角标；成果页预览带角标并随数据变更重取；摘要下一句） |
| `0dd166ee` | 第 5 条：模态框里的弹层按 Esc 只收起自己（`lib/dismiss.ts` + `components/useDismiss.ts`，document 捕获阶段截住） |
| `b6064c5a` | 第 6、7、8、18、19、20、21 条与用例 `test/b75-fixui.test.ts` |
| `e3dcfabe` | 真实走查后修补：第 22 条把主文书也算作来源；第 21 条框高改为 `100vh - 220px`，滚到底时预览也整块在视口里 |
| （本文） | 实施与验收记录 |

## 测试（在 `e3dcfabe` 上跑）

| 范围 | 结果 |
|---|---|
| 律师端全量 `apps/desktop/test/*.test.ts`（`node --test`） | 888 / 888 通过 |
| 本线新增 `test/b75-fixui.test.ts` | 18 / 18 |
| `npx tsc -p apps/desktop/tsconfig.json --noEmit` | 通过，无输出 |

- 改了两条既有用例，因为它们断言的是旧源码写法，行为没有变：
  - `b67-card-forms`：Esc 处理改由共用的 `useDismiss` 承担。
  - `b67-preview-sheets`：预览说明的文字改从 `previewNoteText()` 取，全文不变。
- 跑全量前已按要求在 `platform/` 跑过 `npm run pretest`。

## 一览

| 条 | 内容 | 用例 | 真实界面 |
|---|---|---|---|
| 2 | 判定引用后事实角标仍在 | 有 | 已核对 |
| 3 | 成果页预览带事实角标、随数据变更重取 | 有 | 已核对 |
| 5 | 模态框里的弹层 Esc 只收起自己 | 有（键盘用例） | 已核对 |
| 6 | 事实页说明照实写 | 有 | 已核对；内核另一处口径待改 |
| 7 | 首页“得到”不截断（否决项） | 有 | 已核对（三档视口 × 四类） |
| 8 | 预览说明放不下换短说明（否决项） | 有 | 已核对（Word 三档、Excel 1417） |
| 18 | 导出恢复包后回去开通 | 有 | 已核对（全流程，未真正开通） |
| 19 | “可能已发出”提醒色 | 有 | 部分：只核对了样式，本机栈造不出超时 |
| 20 | 深色下还原高亮 | 有 | 已核对（真实还原姓名，浅 / 深） |
| 21 | 复核页预览栏固定 | 有 | 已核对，并据实测修了框高 |
| 22 | 摘要下一句事实确认情况 | 有 | 已核对，并据实测把主文书也算作来源 |

## 逐条

### 第 2 条：任务页判定引用后，事实角标消失（P1）

**改动**
- `RunView.tsx`：“引用”的 `onChanged` 由 `setClaims({ id: selected, c })` 改为 `setClaims((p) => withDecidedCitations(p, selected, c))`。
- `withDecidedCitations`（`lib/preview-marks.ts`）：只换引用核验。同一份成果原有的 `facts` 照旧保留；换了成果就不带。
- 预览角标统一由 `previewMarksOf()` 拼出，任务页、成果页共用同一口径。

**用例**（`b75-fixui`）
- “判定引用后角标仍在”：含反向样本，旧写法会丢 facts。
- “源码：任务页‘引用’的 onChanged 用 withDecidedCitations 合并”。

**真实界面：已核对**
- 判定前：起诉状预览有 4 个“未确认事实”角标（`b01-run-preview-fact-badges-1417`）。
- 在“引用”里对第一处点“确认支持”，按钮变为按下（`b02-run-citations-tab-before-1417`、`b03-run-citation-decided-1417`）。
- 回到“成果”：仍是 4 个事实角标（`b04-run-after-decide-badges-kept-1417`）。

### 第 3 条：“成果”页预览没有事实角标（P1）

**改动**
- `DeliverablePreview.tsx`：
  - 取 `api.artifactCitations(当前版本)`，经 `previewMarksOf()` 把引用角标与事实角标传给 `SafePreview`。
  - 订阅 `onDataChanged`，事实确认或驳回后重取。
  - 事实悬停文字里的代号在本机还原；只并入这一份成果自己的代号。

**用例**：“源码：成果页预览取 artifacts.citations，把引用与事实角标传给 SafePreview，并订阅数据变化重新取”。

**真实界面：已核对**
- `/deliverables` 选中“民事起诉状”，预览里 4 个“未确认事实”角标（`d01-deliverables-preview-fact-badges-1417`）。
- 订阅也核对了：
  - 在另一个标签页的事项“事实”里确认事实 1、事实 2（`f03-matter-fact-confirm-click-1417`）。
  - 数据变更通知只在本窗口内，所以在成果页这个标签页手动派发一次 `kwl:data-changed`，模拟同窗口确认后的通知。
  - 结果：第一段的角标由“未确认事实”变为“已确认事实”，其余 3 个仍是未确认（`d02-deliverables-badge-confirmed-after-data-change-1417`）。

### 第 5 条：模型菜单里按 Esc 会关掉开始面板（P1）

**改动**
- `lib/dismiss.ts` 的 `bindDismiss()`：
  - 在 document 捕获阶段截住 Esc，`stopPropagation` + `preventDefault`，收起弹层。
  - 外面在 window 冒泡阶段监听的 Modal 收不到这一次 Esc；下一次 Esc 才关面板。
  - 输入法组字中的 Esc 不拦。
- `components/useDismiss.ts`：React 包装。以下弹层都改用它：
  - `ModelPicker`。
  - `ScenarioStart` 的事项菜单（原来没有 Esc 处理）。
  - “怎么做”“发送什么”两个弹层（原来是本地的同名函数）。
- 模态框里的其他弹层逐个看过，都不会连带关闭模态框，不用改：
  - Select、当事人信息：React 层已拦。
  - 成果行菜单。
  - Composer、ModeSelector、问答页弹层：不在模态框里。

**用例**（`b75-fixui`）
- 用一个按 DOM 捕获 / 冒泡规则派发事件的替身，做键盘用例：
  - 第一次 Esc 只收起菜单，面板和已填内容都在；第二次才关面板。
  - 输入法组字、点里面、点外面。
  - 反向样本：旧写法一次 Esc 把两层都关掉。
- 源码用例：4 处弹层都用共用的 `useDismiss`。

**真实界面：已核对（1266×716）**
- 模型菜单展开（`e01-start-panel-model-menu-open-1266`）。按 Esc 后菜单收起、面板还在、输入框内容还在（`e02-after-esc-menu-closed-panel-kept-1266`）。
- 事项菜单同样（`e03-matter-menu-open-1266`）。
- “怎么做”弹层：第一次 Esc 只收起弹层，第二次才关面板。

### 第 6 条：事实页说明与实际不符（P1）

**改动**
- `FactsPanel.tsx` 的说明改为 `lib/facts.ts` 的 `FACTS_NOTE`：“都是‘材料里这么写’的记载，不是认定。助手起草时也会用到未确认的事实，文书预览里会标‘未确认事实’；签发前请逐条确认或改正。”
- 内核起草逻辑没有动。

**用例**：说明含三个要点；源码里不再出现旧说法（注释除外）。

**真实界面：已核对**
- 事项“事实”页显示新说明，7 条未确认（`f01-matter-facts-note-light-1417`、`f02-matter-facts-dark-1417`）。
- 起诉状预览里确实有“未确认事实”角标（见第 2、3 条），与新说法一致。

**遗留，不在本线**：事项“概览”页“等你处理”里还有一句“7 条事实等你确认（确认过的才进文书）”，与上面的新说明矛盾。这句来自内核 `packages/kernel/src/services/pending-checks.ts:46`，本线不能改内核，请内核负责人一并改口径。

### 第 7 条：首页方法行“得到”截断（否决项）

**改动**
- `.scene-row-gets` 不再单行省略号截断，改为折行：`white-space: normal; word-break: keep-all; overflow-wrap: anywhere`。
- 悬停改为 `sceneRowTitle()`：“需要：……\n得到：……”两行全文（原来只有“需要”）。

**用例**：所有方法卡的悬停文字含“需要 / 得到”全文；CSS 里不再有省略号截断。

**真实界面：已核对**
- 截图：
  - 1417×869：`h01-home-light-1417`、`h01-home-dark-1417`。
  - 1266×716：`h02-home-light-1266`。
  - 1203×647：`h03-home-light-1203`、`h03-home-dark-1203`。
  - 四个分类（诉讼、非诉、企业法务、通用）在 1203：`h04-home-lit/nonlit/corp/general-1203`。
- 逐行量“得到”这一行，三档视口 × 四个分类：最多 2 行，溢出 0，页面无横向溢出、无省略号截断。
- 说明：没有加“最多两行”的硬性截断。现有文案实测最多两行；以后文案变长会折成第三行，但不会被截掉。

### 第 8 条：任务页预览说明截断（否决项）

**改动**
- `SafePreview.tsx` 新增 `FitNote`：全文显示时量它要多宽，放不下就换短说明（“近似预览 · 以 Word 打开为准”）。
- 悬停（`title`）始终是全文；宽度变化时由 ResizeObserver 重新比较；变宽放得下时换回全文。
- 成果页右侧（`compactNote`）照旧固定用短说明。
- 全文与短说明在 `lib/fit-note.ts` 的 `previewNoteText()`。

**用例**：`noteCompact` 的边界；源码中悬停总有全文。

**真实界面：已核对**
- Word（任务页起诉状预览）：
  - 1417：全文放得下，显示全文（`n01-run-word-note-1417`）。
  - 1266：显示短说明，悬停全文（`n02-run-word-note-1266`）。
  - 1203：同 1266（`n03-run-word-note-1203`）。
  - 再回到 1417：换回全文。
  - 三档均无省略号截断。
- Excel：1417 显示短说明并悬停全文（`x09-run-mid`）。

### 第 18 条：导出整机恢复包后要手动回来（P2）

**改动**
- `lib/firm-root.ts` 加一个只存在内存里的小状态机：`markRelayExport`、`relayExportPending`、`requestRelayBack`、`takeRelayBack`、`clearRelayResume`。不落本机存储。
- `ShareRelayRow.tsx`：
  - 开通确认框和续期提示里点“导出整机恢复包…”时记一笔。
  - 律师点了“回去开通”后，团队页那一行读到状态就重新打开开通确认框，并滚动到该行。这个状态取一次即清。
  - 开通成功后清掉这一笔。
- `RecoveryBackup.tsx`：只有在恢复码已显示、律师勾“我已抄下或打印好”并收起之后，才出一条“整机恢复包已导出，律所根已备份：可以回去开通同事之间同步了。”。
  - 按钮：“以后再说”和主按钮“回去开通同事之间同步 →”。
  - 恢复码还显示着时不跳走，也不出这条。

**用例**：状态机（只记从开通框来的导出、取一次即清、“以后再说”清掉）；源码（收起之后才出、点了回到团队页并打开确认框）。

**真实界面：已核对**
- 走查步骤：
  1. 个人工作室升级为团队（`t01-upgrade-dialog-1417`）。
  2. “设置 → 团队”的同事之间同步一行显示“未开通 · 开通…”（`t02-team-relay-row-1417`）。
  3. 开通框显示“第一步：先导出整机恢复包”（`t03-relay-enable-dialog-step1-locked-1417`）。
  4. 点“导出整机恢复包…”：转到备份页，焦点落在路径框（`g01-backup-page-path-asked-1417`）。
  5. 生成恢复包：恢复码显示，这时没有“回去开通”（`g02-code-shown-masked-no-resume-yet-1417`）。
  6. 勾“我已抄下或打印好”并收起：出现绿色横条和“回去开通同事之间同步 →”（`g03-relay-resume-banner-1417`）。
  7. 点该按钮：回到“设置 → 团队”，开通确认框自动打开，“第一步”那一块已消失，主按钮是“开通”（`g04-back-to-team-enable-dialog-unlocked-1417`）。团队页上“律所根已于 2026年12月3日 15:44 备份”。
- 最后点了“取消”，没有真正开通。
- 恢复码没有被打印或记录：截图前用样式把恢复码区域隐藏（`visibility:hidden`），脚本不读它。恢复包存在 `~/kwl-b75-work/fixui-export/`（目录 700、文件 600）。

### 第 19 条：短信“可能已发出”用了灰色样式（P2）

**改动**
- `lib/account.ts` 新增 `smsHintWarn(r)`（`delivery === "unconfirmed"` 时为真）和 `smsHintClass()`。
- `SmsCodeFields.tsx`，以及 `AccountPanel.tsx` 的重新登录、找回密码：发码后按答复设置样式。
- “可能已发出”用 `.sms-hint-warn`，即 `--status-warning-text`、`--fs-body`；登录卡里另有一条同权重规则。
- 已发送和测试环境给码时，仍是灰色说明。

**用例**：样式类判定；CSS 只用令牌。门禁用例 `style-tokens` 通过。

**真实界面：部分核对**
- 本机栈的短信是空跑，造不出真实的 `delivery: "unconfirmed"`，所以没有看到这句话本身。
- 在真实界面里探测了算出来的颜色：
  - 浅色：提醒 rgb(181,71,8)，灰色说明 rgb(102,102,102)。
  - 深色：提醒 rgb(251,178,76)，灰色说明 rgb(169,165,159)。
  - 登录卡里的同名样式结果一致。

### 第 20 条：暗色下代号还原高亮太亮（P2）

**改动**
- `styles.css`：
  - 深色主题下 `.tok-restored` 文字随所在处，底色和下划线用 `--status-warning-bg`、`--status-warning-border`。
  - 纸面容器（`.wb-doc`、`.ev-text`、`.ev-quote`）在深色下仍是白纸，照旧用纸面高亮。

**用例**：两条 CSS 规则都在，且只用令牌。

**真实界面：已核对**
- 原有数据没有自然人姓名（公司名不换代号），页面上没有还原高亮。
- 为此在任务页追问了一轮：“补充当事人信息：原告法定代表人王建国，被告法定代表人李明……”（`z01-followup-sent`，`run_5bdb2a6c`）。发送前的确认卡写明“2 处换成代号（姓名 2）”。
- 答复摘要全文（Markdown 预览）里两个姓名由代号还原，带 `.tok-restored`。
- 浅色：文字 rgb(31,29,26)，底 rgb(255,248,230)，与改前相同（`k01-restored-name-light-1417`、`k03-restored-name-crop-light`）。
- 深色：文字 rgb(236,235,233)，底 rgb(44,33,18)，下划线 rgb(90,68,25)，周围底色 rgb(33,31,30)（`k02-restored-name-dark-1417`、`k04-restored-name-crop-dark`）。
  - 改前在深色下是纸面高亮 rgb(255,248,230) 的浅色块配深色字，就是评审说的“太亮”。
- 纸面容器的规则用一个临时元素探测过：深色下 `.wb-doc` 里仍是纸面高亮（文字 rgb(31,29,26)，底 rgb(255,248,230)），与白纸一致。真实文书工作台里没有造出还原姓名，没有截图。

### 第 21 条：复核页右栏很长时左侧预览空白（P2）

**改动**
- `styles-review.css`：两栏（≥ 1281px）时 `.review-preview` 固定在视口里（`position: sticky; top: var(--sp-3)`），预览框高 `calc(100vh - 220px)`（最小 360px）。
- 单栏不固定。

**用例**：媒体查询和数值；与两栏 / 单栏的分界（1280px）一致。

**真实界面：已核对（1417×869，起诉状提交复核后的复核页）**
- 第一版框高用的是 `100vh - 96px`。实测预览栏固定后下沿超出视口；滚到底时，因为受两栏容器下沿约束，上沿被顶出约 40px。
- 改成 `100vh - 220px` 后，预览栏位置：
  - 顶部 179～913（`r01-review-top-1417`）。
  - 滚到中间 55～788（`r02-review-mid-1417`）。
  - 滚到底 55～788（`r03-review-bottom-preview-stays-1417`）。
  - 中间和底部两处都整块在视口里。右栏签发清单高 3,926px，照常滚动。

### 第 22 条：任务页左侧摘要没有角标（P2）

**改动**
- 选了“写一句说明”，没有选“给摘要加角标”：摘要只是全文的前几行，按段挂角标容易错位。
- 摘要下加一句，例如“摘要不带事实角标：《民事起诉状》5 处写到事项事实（已确认 1 · 未确认 4）。逐段状态见右侧成果预览的角标；签发前请到事项‘事实’里确认或改正。”
  - 有未确认时用提醒色，`--status-warning-text`。
  - 都没写到事项事实时不写。
- 来源：答复摘要全文和本次主文书的 `artifacts.citations` 事实标记，与预览角标同一来源。主文书按方法的主交付物名认，认不出时取第一份交付文件。
- 确认或驳回事实后随数据变更重取。
- 真实走查后的修补：第一版只看答复摘要全文。真实起草起诉状时，答复摘要全文按内核规则一处事实都没挂上，角标都在起诉状里，所以那一句根本不出现。现在把主文书也算作来源（`e3dcfabe`）。
- “处”是事实标记的个数，不是角标个数。一段里有几处标记，只显示一个角标，所以本例是 5 处、4 个角标。

**用例**：只有答复摘要、只有主文书（真实走查的情形）、两者都有、都没有；源码取两份并随数据变更重取；提醒色。

**真实界面：已核对**
- 浅色：“《民事起诉状》5 处写到事项事实（未确认 5）”，提醒色 rgb(181,71,8)（`s01-run-summary-facts-light-1417`）。
- 确认两条事实后，派发数据变更通知，这一句变为“已确认 1 · 未确认 4”。
- 深色：提醒色 rgb(251,178,76)（`s02-run-summary-facts-dark-1417`）。

## 交给其他线的事

1. 内核 `services/pending-checks.ts:46` 的“（确认过的才进文书）”与第 6 条新说明矛盾，需要内核负责人改。
2. 第 19 条的提醒色只在样式层核对过。真实的“可能已发出”要在接真实赛邮云的栈上，等一次超时才能看到。

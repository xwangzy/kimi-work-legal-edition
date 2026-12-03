# 第 76 批 L：审合同修订轮质量包——实施记录（L-2 / L-6、L-3、L-1）

- 分支：`claude/b76-legal`（worktree `.claude/worktrees/b76-legal`，起点 `40bc07d0`），未推送。
- 范围：R3《历史遗留任务清单与分诊》第三节第 1 项。**没有做“回看判未落实后自动再修一轮”（Q1 待用户拍板）。**
- 所有用例的模型应答都是脚本（`cloud-v0` 的 `MockProvider`），只证明内核逻辑，**不能当真实验收**；真实模型回归清单与指标见第五节。

| 项 | 提交 | 一句话 |
|---|---|---|
| L-2 / L-6 | `edafc12d` | 同一依据在同一文书各处口径一致（新增 `self|`、`evdup|`），补跨交付件核对三处漏报；离线回放 m25-r3 四处残留全部报出 |
| L-3 | `8174ca1f` | 回看对修改前后两版跑并用 / 择一规则（D-286），修改轮改出的相反请求列为“修改引入冲突”交律师判断，不改文字 |
| L-1 | `f4720e07` | 修订稿只在最新一版上改、同一处不反复出版本；出修订稿那一段最后 5 分钟收束，没写入的列进答复与“还差什么” |

---

## 一、L-2 / L-6：同一依据在同一文书所有出现位置一致（`edafc12d`）

### 改了什么

- `platform/packages/kernel/src/services/cross-deliverable-check.ts`
  - `:386` `UNQUOTED_HEAD`：版本号后紧跟连词（及、和、与、或、暨、顿号）的不认作文件名（“2023版及合同第五条”不再认出“2023年版合同”）。
  - 泛称归并（`yearOwner` 一带，`:447`～`:470`）：同一年版只有一份具体文件时，不带书名号的“2021版制度 / 规定”、单独的“2021版”归到它。
  - 被动句施事（“由2023版前言明确废止，不再作为……依据”）不作被否定对象；新增“而非以 X 作为现行规章制度”否定句式（m25-r6）。
  - 角色分强弱（`:541` `ONLY_FOR`、`:550` `WEAK_NOTICE`、`:551` `WEAK_RULE`）：肯定分 strong（主依据、直接依据）/ plain / weak（证明阅知、签收；拿其中规则证明事实），否定分 full（含“仅用于沿革核对”）/ qualified（只否定独立、直接、主、必要依据）。
  - `:793` `selfConflict`、`:804` `roleIssues`：同一文件里另一处否定与依据用法本身就自相矛盾时，不再当作“在作区分”而压掉跨文件比对（改动前 m25-r6 的跨文件报告靠的正是这一点，改后保住）。
  - `:951` 证据目录重复编号 `evdup|`（须核）：两个编号开头是同一份具名文件。
  - `:966` `checkDocSelfConsistency`、`:971` `runSelfConsistencyIssues`：同一文件不同段、不同行一处当依据、另一处写不作为依据（`self|`）。递交文书与核对清单里有真正当依据用的一处为“必须改”，其余“须核”。
- `platform/packages/kernel/src/executor/doc-reconcile.ts:38`：`runDocIssues` 并入 `runSelfConsistencyIssues`。复核时作为机器意见并入，回看时 key 还在即判未落实。
- `platform/eval/replay-doc-reconcile.mjs`（新）：离线回放工具。每个文件名取最高版本，修订稿、清洁稿、对外版、修改对照表不在内（与产品取同一批文件）；也可以直接给评分转储重建的 JSON。

### 为什么

V39 m25 劳动仲裁答辩卡六轮未过。最后两轮的残留口径都在**同一份文件**里。跨交付件核对（D-285）按设计跳过同一文件，又因上面三处识别缺陷一处没报。

### 证据

- 新用例 `packages/kernel/test/b76-doc-consistency.test.ts` 共 8 条，用 m25-r3、m25-r6 原文摘录。改动前 8 条全失败（`evidence/L-回放/反向验证-改动前跑新用例.txt`），改动后全过。
- 接线用例：`b76-review-introduced-conflict.test.ts` 第 5 条（答辩状一处以 2021 版手册为解除依据、另一处写不作为依据）。复核模型没发现，内核并入必须改；改成一个口径后判落实。把 `doc-reconcile.ts`、`cross-deliverable-check.ts` 换回 `40bc07d0` 的版本后这条失败（`反向验证-L3修改引入冲突.txt` 的 B 段）。
- **离线回放**（`node eval/replay-doc-reconcile.mjs <成果目录…> --json m25r3.json --json m25r6.json`）。输出在 `evidence/L-回放/回放-改动前.txt`、`回放-改动后.txt`。

  | | 组数 | 文件 | 报出 | 其中必须改 | 按类 |
  |---|---|---|---|---|---|
  | 改动前 | 286 | 762（读不出 4） | 2 | 2 | evcat 1、role 1 |
  | 改动后 | 286 | 762（读不出 4） | 6 | 4 | evcat 1、role 2、self 2、evdup 1 |

  - 历史成果：V13 / V14 / V16 / V30 / V31 / V32，共 284 组、756 份。新增各类**0 条报出**，即误报 0。唯一的 evcat 一条是改动前就有的真阳性（两份证据目录的证据 6 不是同一份）。
  - **m25-r3 四处残留全部报出**：
    - （a）提交前核对第 14 行拿 2021 版规则证明事实、（b）待确认事实第 14 行“与2021版主依据同一事实核对”，同一文件又写 2021 版“仅用于版本沿革核对”：合成一条 `self`，**必须改**。
    - （c）证据 1 证明目的“确认阅知2021版员工手册”对核对清单“仅用于版本沿革核对”：`role`，弱用法，**须核**。
    - （d）证据 2 与证据 8 开头都是《员工手册（2023版）》：`evdup`，**须核**。
  - m25-r6：答辩书同一节第 2 段“而非以2021版作为现行规章制度”与第 3 段“以2021版手册……作为……制度依据”自相矛盾，`self` **必须改**；原有的跨文件 `role` 照报。

### 风险与没做的

- **V35（59 份）、V39（36 份）原始成果已不在本机**，217 份回放做不到。m25-r3、m25-r6 两轮由评分转储逐字重建（`build-m25r3.mjs`、`build-m25r6.mjs`、`m25-r3转储/`、`m25-r6转储/`）。表格行、段落归属是重建的，与产品当时读到的结构可能有出入。
- 泛称归并只在“同一年版只有一份具体文件”时成立。同一年有两份文件（如 2021 版手册与 2021 版考勤制度）时不归并，会漏报。弱用法只认两种句式，别的说法（“作为背景材料提交”）不认。
- 核对清单里的 `self` 定为“必须改”。核对清单是内部文书，律师可能认为过严。回放里只有 m25-r3 这一处命中，需要真实回归里由律师评判。
- 没做：把律师确认的取舍与理由带进复核提示（A4 L-2 第一项“事前”），本批只做“事后”的一致性检查。

---

## 二、L-3：修改引入择一冲突（`8174ca1f`）

### 改了什么

- `platform/packages/kernel/src/services/deliverable-check.ts:586`：新导出 `claimsIssuesOfSections(title, sections)`，即诉讼请求并用 / 择一规则（D-286）按文书各节直接跑。
- `platform/packages/kernel/src/executor/doc-reconcile.ts:88` `introducedConflicts`：
  - 取修改轮开始（`review.fix_started`）之前与之后同一份文书（`docx.render_report` / `docx.edit_draft` 出的 Word），各跑一遍规则；修改后才出现的规则命中列为“修改引入冲突”。
  - 版本没变的文书跳过；检查本身出错返回空，不挡回看。
  - `:123` `introducedConflictLine` 写成一句。
- `platform/packages/kernel/src/services/independent-review.ts:949` `introducedConflictSection`：《独立复核意见》回看之后另列“修改引入冲突（交律师判断）”一节，没有就不写。
- `platform/packages/kernel/src/executor/executor.ts:2524` 起（回看一步）：
  - 引入冲突写进《独立复核意见》、最终答复前的“系统核对”一段（`:2644`）和“还差什么”；
  - `review.followup` 事件带 `introduced_conflicts` 计数；
  - 有引入冲突时任务记“部分完成”；
  - **系统不改动文书文字**。

### 为什么

R39 §4 P1 第 3 行：回看只核“改没改”，不核修改有没有带进相反前提。m18 把年休假的主位改成了与返还扣款相反的前提。修改轮制造新错误比不改更危险。

### 证据

用例 `packages/kernel/test/b76-review-introduced-conflict.test.ts`：

1. 修改轮重写起诉状第 2 项，删掉“如第1项请求不予支持，则……”，定金与违约金成了并列请求。回看判“已落实”，现在仍列为修改引入冲突，任务部分完成，三处都写明，最新版第 2 项就是修改轮写的那句。
2. 修改保留择一写法：不报，任务照常成功。
3. 初稿里本来就并列（不是这一轮改出来的）：不算修改引入，不报。
4. 《独立复核意见》一节的格式。
5. L-2 接线（见上）。

反向验证（`evidence/L-回放/反向验证-L3修改引入冲突.txt`）：

- 四个文件换回 L-2 提交 `edafc12d` 的版本后，第 1、4 条失败（第 1 条改动前任务记 `succeeded`；第 4 条函数不存在）。补上第 3 条后重跑一次，记在同一文件的 A′ 段。
- 第 2、3 条是“不报”方向的用例，改动前本来就不报，照过。第 3 条用来防止“把修改前就有的冲突也算成修改引入”：用探针确认过修改前后两版都命中定金与违约金规则，只是没有“新出现”。

### 风险与没做的

- 只覆盖**请求类文书**（起诉状、反诉状、仲裁申请书、上诉状等，D-286 本身的范围）。审合同修订稿的条款冲突（新增解除事由与没改的分包、转让条款）不在规则里；这一层仍靠修订段提示词第 1 条要求助手自查。
- 只对照修改轮开始前最后一版与最新版，不分本轮改了哪几段。前一版已经有、这一轮没动的冲突不报，属设计如此（由主任务交付前检查报）。

---

## 三、L-1：修订稿不重复出版本、剩 5 分钟收束

### 基线（QB-3，`research/2026-11-28-V48-…/evidence/qa-b/b4-run-events.json`、`b4-run.json` 逐条核对）

- 修订段 12:04:49 开始。
- 12:15:03～12:22:43 不到 8 分钟里写成修订稿第 1～12 版。第 1～9 版只用了 2 分钟，多数相隔 7～10 秒，即一次只补一两条。
- 第 12 版之后又调用 8 次（4 次报错），没有再出版本。
- 12:29:50 超过 25 分钟时限（`redline.outcome: timed_out`）。
- 修改轮再调用 14 次（11 次报错），又出第 13、14 版。

全单 `docx_revise` 47 次，其中 15 次报错：修订段 33 次，修改轮 14 次。修订段里有两次上下文压缩，压缩后助手对已写清单的记忆不可靠。

### 改了什么

迁移 `platform/packages/kernel/src/migrations/0096_v50_revise_applied.sql`：`revise_submissions` 加三列。

- `applied_patches`：本任务最近一次写成修订稿的完整清单，令牌形态。
- `applied_versions`：本任务写成了几版。
- `rewrites`：这一段里各处已改写几次，换段重新计数。

只加列、不加表，事项删除照旧随行删除；`privacy-residency`、`matter-lifecycle` 的表清单不变。

`platform/packages/kernel/src/tools/tools/revise.ts`：

- `:251` `REVISE_REWRITE_MAX = 1`。
- `:254` `revisePatchKey`：锚点 + 段落提示 + 段内第几次 + 落位方式相同的是同一处修改。
- `:289` `planAgainstLatest`：新清单对照最新一版（纯函数）。
- `:317` `reviseStageOf`：主任务 / 出修订稿那一段 / 修改轮，以及收束标记。
- `:349` `unwrittenRevisions`：任务结束时还没写进修订稿的条目。
- `docxRevise` 写入前依次判断：
  - ①`:416` **只在最新一版上改**：写成修订稿之后重交完整清单、却少了最新一版已写入的条目。照它写会把这些修改从修订稿里撤掉，所以整体不写（`reason: drops_written`），清单回到最新一版，让助手用 `amend` 补交；撤掉要用 `amend.remove` 明说。
  - ②`:429` **收束**：出修订稿那一段进入最后几分钟、且这一段已写成过修订稿，就不再出新版本，返回 `status: wrap_up` 和 `not_written`（这次清单里没写进去的条目）。试写也拦。**还没写成过的照常写第一版**：一版都没有比多一版更糟。
  - ③`:441` **同一处不反复出版本**：同一处修改在同一段里写入后只能再改写一次，再改的这一次换回最新一版写法（`held`），交助手写进答复。
  - ④`:443` **与最新一版相同不重出**：返回 `status: unchanged`，例如 `amend: {}`、原样重交、或扣下超限改写后什么也没变。
  - 写成后：这一段已写出 3 版以上的，返回 `versions_note` 提醒攒齐一次补交（`:479`）。

`platform/packages/kernel/src/executor/executor.ts`：

- `:1092` `REDLINE_WRAPUP_MS = 5 分钟`；`redlineWrapUpMs(limit)` 取 min(5 分钟, 时限 / 5)。缺省 25 分钟时限即最后 5 分钟。没加环境变量，因为 `index.ts` 在禁改范围内。
- `:1097` `redlineClock`：只这一段用的钟，用例可替换。
- `:1099` 事件序号 `wrapUp: 9_063`。
- `:1112` `redlineStagePrompt` 第 2 条补版本纪律（攒齐一次补交、同一处只能再改一次），时限一句补收束（最后约 5 分钟不再出新版本，没写入的写进最终答复）。
- 修订段轮询（`:1797` 起）：
  - 进入最后几分钟时记 `redline.wrap_up`。时限点 = deadline 减 60 秒宽限；等律师的时间照旧顺延。
  - `redline.started` 带 `wrap_up_ms`。
- `:1708`、`:1716` `unwrittenRevisionLines`：任务结束时，最后一次提交与最新一版不同的条目逐份列进“还差什么”，不依赖助手照办，覆盖收束被拦、超时、被退回、只试写四种情况。这一条只提示，不改变任务状态。

`platform/packages/kernel/src/tools/registry.ts:725`：`docx.revise` 说明补一句新状态。只改说明，schema 不变，工具锁文件不用动。

### 证据

用例 `packages/kernel/test/b76-revise-latest.test.ts`，5 条：

1. 纯函数：相同不重出；同一处改写一次在上限之内，第二次换回；撤掉的、新加的分别列出。
2. 工具级（真实走 MCP 通道）：
   - `amend: {}` 与内容相同的重交都返回 `unchanged`，不多出版本；
   - 第 1 条改写一次出第 2 版，同一段再改返回 `held`、不出版本；
   - 同时加了一条新的，新的写入、第 1 条保持第 2 版写法，`text_changed` 不算被扣下的；
   - 重交完整清单少了已写入的两条，返回 `drops_written`，按最新一版序号 `amend.remove` 照常；
   - 这一段第 4 版时出现 `versions_note`；
   - 换到修改轮后第 1 条可以再改。
3. 收束（工具级）：
   - 记 `redline.started`、`redline.wrap_up` 后补交返回 `wrap_up`，`not_written` 逐条列出，版数不变，试写也拦；
   - `unwrittenRevisionLines` 列出没写入的两条；
   - 进入修改轮后 `amend: {}` 照常写入，列表清空；
   - 另一个任务收束时还没写成过，照常写第一版。
4. 收束（整段跑）：
   - 时限 60 秒（收束 12 秒），`redlineClock` 拨快 49 秒模拟时间流逝；
   - 内核记下 `redline.wrap_up` 后，助手补交被拦下（`wrap_up`），修订稿只有 1 版；
   - 这一段 `succeeded`，任务成功，“还差什么”列出没写入的那一条；
   - 等待用上游 429 让引擎退避重试，不靠阻塞。
5. 修订段提示词写明版本纪律与收束；25 分钟取 5 分钟，60 秒取 12 秒。

反向验证（`evidence/L-回放/反向验证-L1修订稿不重复出版本与收束.txt`）：`revise.ts`、`executor.ts`、`registry.ts` 换回 `8174ca1f` 的版本并去掉迁移 0096，**5 条全部失败**：

- `amend: {}` 改动前直接出新版本（`applied`）；
- 收束后补交改动前照写（`applied`）；
- `redline.started` 没有 `wrap_up_ms`；
- 新函数不存在。

改动后 5 条全过。

### 风险与没做的

- **迁移编号**：同批另一工作分支 `claude/b76-r4-u8` 有未提交的 `0095_v50_material_removals_pending.sql`。本项用 `0096`。迁移按文件名登记、不要求连号；合并时两条都会执行，但要确认没人再占 0096。
- **工具账本的幂等重放（改动前就有）**：同一任务里参数完全相同的写工具调用会重放第一次的结果，不真正执行（`local-server.ts` 按“任务 + 工具 + 参数”去重）。例如出修订稿那一段用过 `amend: {}`、修改轮再用一次 `amend: {}`，后一次拿到的是前一次的旧结果，助手可能以为又写了一版。本项没改这层，用例里已避开。建议另立一条：修改轮的同参调用不重放，或重放结果里注明“这是之前的结果”。
- 同一处只能再改写一次是硬限制：修改轮里律师要的第三次措辞调整会被扣下，交给答复。真实回归要看 `held` 出现次数，以及被扣下的是不是实质修改。
- 收束只管出修订稿那一段。修改轮（缺省 15 分钟）没有收束；QB-3 修改轮里的第 13、14 版不受影响，只受“同一处只能再改一次”和“相同不重出”约束。
- 收束被拦下的条目“写进答复”靠助手照办，内核另在“还差什么”兜底列出。桌面端时间线没有为 `redline.wrap_up` 加一行（`apps/desktop/src/lib/timeline.ts` 不认识的事件不显示），本批未改界面。
- 没写入的条目在“还差什么”里是令牌形态（与其余“还差什么”的文书摘录同一口径）。
- 没做 Q1“回看判未落实后自动再修一轮”。
- 版本数中位数 ≤ 3 只能靠真实回归证明。本项的硬约束只挡“同一处反复改”“相同重出”“漏掉已写入的”和“最后 5 分钟重出”，一条一条地补新条目仍会多出版本（只有提示）。

---

## 四、相关用例与类型检查

- 类型检查：`npx tsc -p tsconfig.check.json --noEmit` 三项各自提交前都通过（退出码 0、无输出）。
- L-2 / L-3 相关 30 个用例文件 **30/30 通过**。范围：`b38-independent-review`、`b38-followup-restart`、`b41-retry-review-session`、`b41-review-coverage`、`b41-review-known-only`、`b41-review-law-excerpts`、`b43-followup-edit`、`b43-followup-review`、`b56-review-tiers`、`b57-amount-reconcile`、`b57-amount-check`、`b58-review-effort`、全部 `b65-*`、`b74-review-signoff`、`b74-sr2-review-seq`、`b35-deliverable-check`、`b39-deliverable-check`、`deliverables`、`review-crossfile`、全部 `b76-*`。
- L-1 相关 37 个用例文件 **35 过 2 败**：
  - `b35-revise-header` 第 2 条：已写成修订稿后用完整清单重交一条错锚点，本意是测“锚点不在页眉里”，新规则下先按 `drops_written` 退回。用例改用 `amend.replace`，本意不变，改后通过。
  - `privacy-residency` 账本表一条：`material_removals`（迁移 0094）未登记驻留面清单。这是本分支起点 `40bc07d0` 就有的，与本项无关，已由主线 `c1393d18` 修好，本分支未合入。
  - 37 个文件的范围：`docx-revise`、`b41-revise-amend`、`b41-redline-stage`、`b35-revise-header`、`b38-comparison-table`、`b39-external-redline`、`v10-revise-new-clause`、`b41-v16-workflow`、`skills-contract`、`b38-independent-review`、`b41-review-coverage`、`b38-followup-restart`、`b43-followup-edit`、`b43-followup-review`、`b56-review-tiers`、`matter-lifecycle`、`privacy-residency`、`v9-defects`、`deliverables`、`review-crossfile`、`b41-source-known-only`、`b43-material-scope`、`b71-material-reads`、`b39-artifact-to-material`、`b35-edit-draft`、`b38-edit-draft-partial`、全部 `b76-*`、`cp-migration`、`review-tools`、`review-kinds`、`v94-b24`、`v94-b22`、`review-anchors`。
- 没有跑全量（约 670 个文件）。合并前建议在合并后的分支上跑一次全量，尤其是同批其他分支也改了 `executor.ts`。
- `platform/content/dev-content-key-fingerprints.json` 是 `npm run pretest` 在本 worktree 生成开发密钥时追加的指纹，**未提交**，留在工作区。

---

## 五、真实模型回归建议（本批没有跑，不能用脚本应答冒充）

按 memory“回归别用重新运行评质量”：**一律全新发起**，不用“重新运行”；先评几张再铺开；评分并发 ≤ 4。用 `platform/eval` 流水线（`launch.mjs` / `grab.mjs` / `grading`），K3（与 QB-3 同模型），独立复核开。

| 组 | 单数 | 内容 | 要看什么 |
|---|---|---|---|
| 审合同 + 修订稿 | 6 | 方法 `contract-review`、`redline=要`。合同类型：采购 / 买卖、技术服务、租赁、股权转让、建设工程分包、许可（其中 1 份带对方修订痕迹，1 份约 3 万字的长合同，专测收束） | L-1 全部指标；L-3 不适用 |
| m25 劳动仲裁答辩 | 2 | V39 m25 原卡、原材料 | L-2：`self` / `evdup` / `role` 报出与律师评分；“部分完成”是否因这几条 |
| N-L13 回放 | 2 | 清偿抵充、上诉请求与金额联动（第三例“复核意见结构化保存”不需模型） | 跨交付件核对是否报出；L-3 在上诉状上的表现 |

**硬指标（与 QB-3 基线对照）：**

| 指标 | QB-3 基线 | 目标 / 判读 |
|---|---|---|
| 审合同终态“部分完成”比例 | 1/1（R45 Windows 一单 56 分钟也是部分完成） | 下降；部分完成的逐单写原因（超时 / 未落实 / 修改引入冲突 / 其他） |
| 修订稿版本数（内部版，单任务）中位数 | 14 | ≤ 3 |
| `docx_revise` 调用次数 / 单 | 47（报错 15；修订段 33、修改轮 14） | 记录分布；`unchanged`、`held`、`drops_written`、`wrap_up` 各出现几次 |
| 修订段是否超时、用时 | 1,501 秒，`timed_out` | 不超时；触发收束的单数与收束后答复里是否逐条列出 `not_written` |
| 单均耗时 | 64 分钟 | 下降（上游 429 次数一并记，QB-3 有 12 次） |
| 单均额度占用 | ¥36.5，试用 43% | 下降；按 D-322“审合同（含修订稿）约 3 单”口径 ≤ 33% |
| 必须改未落实条数 | 7 条里 1 条 | 不升 |
| `held` 扣下的条目 | — | 律师判：是否实质修改（实质的多就把上限放到 2） |
| `self` / `evdup` / 修改引入冲突 报出 | — | 逐条律师判真假，算误报率 |

---

## 六、给用户的待拍板

1. Q1：回看判未落实后是否自动再修一轮（本批未做）。
2. 同一处改写上限 1 次是否合适（真实回归后按 `held` 实质比例定）。
3. 核对清单里的同依据口径不一是否维持“必须改”。
4. 工具账本同参重放的提示方式（见第三节风险）。


# impl-D7 进度：D-323 两张清单分开、D-324 共享依据、同事去向记录不要求本机核对

> 2026-11-28，第 74 批（V48），开发人 D7。分支 `claude/b74-d7`（worktree `b74-d7`），基于 `1d988ce5`。方案依据 `20-D312团队共享与AI授权-合规复核方案.md` §4。

## 一、做了什么

### D-323 团队事项的 AI 次处理者清单回到与“只有我”相同

- `services/ai-authorization.ts`：删去 `AI_SUBPROCESSORS_TEAM`；两种范围都用 `sp-2026-11`。旧版本号留作 `LEGACY_TEAM_NOTICE_VERSION = "sp-2026-11-team"`，
  新增 `noticeCovered()`：当前版本与范围更宽的旧团队清单都算已覆盖（收窄，不要求重新确认）；为空或别的旧版本照旧须重新确认（不放宽）。
- 中软保存加密副本改写为 `SHARE_SYNC_SERVICE`（“同事之间同步的服务方：保存加密副本，打不开内容；负责人删除事项时一并删除”），只在数据去向 `on_team_share` 一段，不进 AI 次处理者、不进 AI 授权记录。
- 四个强制点同一口径：`egress/gate-host.ts authorizationStateOf` 改用 `noticeCovered`——闸门、宿主事项策略（`kapMatterPolicy`）、网关匿名摘要（`governance.summaryOf`）、内核 `modelBlockReason` 都经它；
  `authorization_history[].current_version` 同一判定。只有我转团队共享不再触发 AI 重新确认（待确认的出站批准仍按策略变更作废，属既有收紧，保留）。
- 界面：`lib/authorization.ts needsReconfirm` 认旧团队清单；`reconfirmReason` 只在旧内核（当前清单以 `-team` 结尾）时给“改为团队共享，待重新确认”；
  转团队共享确认框去掉“客户授权要按新范围重新记录、记录前 AI 暂停”（D-323 后不实），改为“AI 怎么处理没有变，客户授权不用重新记录；正在等你确认的任务要重新确认一次”。

### D-324 共享依据

- 迁移 **0082** `matter_share_basis`（只增不改，最新一条为当前）：依据（`engagement_team` / `client_consent` / `other`）、说明（“其他”必填，≤100 字）、出处（可空，≤60 字）、记录人、时间、记录电脑与设备签名、证书。
- 内核 `services/share-basis.ts`：入参规整（无缺省）、写入并设备签名、历史、导出、摄取核验（证书链到律所根、设备 = 记录电脑、证书成员 = 记录人、签名覆盖全部字段、记录人是建事项的人或负责人；不合规的记告警 `share_basis_rejected` 不收）。
- 接口：`matters.create` / `matters.update`（转团队共享时随转换一起记，同一事务）带 `share_basis`；新方法 `matters.share_basis.set`（补记、更正；负责人、事项进行中、只团队事项）；
  `matters.get` 带 `share_basis`（没有为 null）与 `share_basis_history`；`ai_authorization.get {matter_id}` 带 `share_basis`；签名审计 `matter.share_basis`（事项日志）；归档 manifest 带依据历史；删除事项一并清除。
- 同步：用现有事项段，作为“总是附带的行”（`sync-engine.ts` ALWAYS_TABLES，本机记录的才触发出段）；成员链处理之后在同一事务里逐条核验。个人事项不出段、不记依据。
- 界面：`lib/share-basis.ts`（纯函数）、`components/ShareBasis.tsx`（选择卡沿用客户授权的 `authz-kind`，补记弹窗沿用 `Modal`，数据去向一段沿用授权卡的 `authz-scope` 灰底列表；新增 CSS 只 9 行布局）。
  - 新建两处（完整弹窗、首页就地新建）选“团队共享”后出现“共享依据（必选）”+ 边界四句；没选、选“其他”没写说明时创建按钮不可点并在旁边说一句；“更多设置”带上已选依据。
  - 个人事项“改为团队共享…”确认框：边界四句 + “AI 怎么处理没有变…” + 不可改回；下面选依据。
  - 事项页：没有依据的团队事项，负责人看到提示与“补记共享依据…”，同事看到“负责人还没补记共享依据”（只读）；有依据、被移出、负责人已删除、已结案不出现。
  - 数据去向记录页（⋯ → 数据去向记录）顶部“同事之间同步 · 选团队共享时已发生”：同事电脑、中软（同步服务方）、共享依据、出处、记录人、时间，末行停止同步的边界。
- 授权卡（开始前确认、事项页记录授权）两段：“授权要覆盖（AI 使用时）”只有 AI 去向；“选团队共享时已发生”写同事电脑、中软（同步服务方）、共享依据一行，末尾
  “撤回 AI 授权只停用 AI；要停止同事之间同步，请移出同事（会换新密钥）或删除事项（同时删除中软上的加密副本）。”

### 顺带修：同事的去向记录被当成“有联网记录需要核对”

- 根因（D5a 两机数据目录逐条查证）：同事任务在跑时导出的去向记录是预写（`completed = 0`）；补全只改他本机那一行，去向记录只增、摄取 `INSERT OR IGNORE`，补全不会再到我这里；
  我的内核启动时 `KernelGate.sweepUnresolved()` 清扫“所有 `completed = 0`”，把同事的记录标成 `unknown + reconcile: pending`，`kernel.status.egress_gate.unresolved`、`egress.unresolved` 都数进去 → 侧栏“有联网记录需要核对”。
  D5a 甲电脑有 5 条（全是乙的任务）、乙电脑有 14 条（全是甲的任务），另有乙电脑 15 条甲的预写下次重启就会被标。
- 修法（`services/egress-origin.ts`，与 `matter-folder.ts LOCAL_ORIGIN` 同一做法）：摄取去向记录时在 `sync_row_origin` 记来源电脑；判断“这台电脑写的”= 记录来源与它所属任务的来源都不是别的电脑（任务行收到时一向记来源，所以升级前已误标的也能认出）。
  清扫、侧栏计数、`egress.unresolved` 只算本机写的；`egress.reconcile` 对同事的记录回 409 `foreign_record`；`egress.records` 给同事的记录标 `foreign` 与发起人；任务的去向摘要（`egress.summary`）对同事的任务只读、结果不明不计入“已进入对账”。
  界面：任务与事项的数据去向不给同事记录的核对按钮、写明“某某的任务（同事电脑上发出，只读）”、结果写“以同事电脑为准”；概览“不确定是否已经发出”不数它。本机自己的结果不明照旧清扫、计数、要求核对（不放宽）。

## 二、偏离与取舍（请协调方知悉）

1. **内核不强制“设团队共享必须带依据”**：界面三处都没有缺省、未选不能提交；内核在给了依据时严格校验，没给时照常建 / 转团队事项并显示“补记”提示。
   理由：方案明确“不是客户授权闸门”、已有团队事项不拦；约 50 个既有内核用例与其他开发人的新用例都按无依据建团队事项，内核强制会让合并后成批失败；缺依据的状态本来就有提示与补记路径。如需内核层也强制，可在合并后单独加一条（改夹具即可）。
2. **新表而不是 matters 加列**：同步段每段都带事项行，0.12.0 的内核收到带未知列的事项行会整段回滚（摄取对列不做过滤），混版本团队会断同步；新表旧内核直接忽略。
3. **审计里说明与出处只留摘要**：说明、出处可能含当事人名称或文件名；明文只在 `matter_share_basis`（删除事项时清除），审计 `matter.share_basis` 记依据类型、`has_note` / `has_ref` 与 `text_sha256`。
4. **依据行设备签名、可转发**：记录人显示是“设置它的负责人”，不能只信段的签发者（共享文件夹介质会转发）；同 D-326 钥匙指纹签名的做法。
5. 记录人姓名优先取本机缓存的同事名单（只读缓存、不联网）——实拍发现同事电脑上的用户行只有编号式名字（显示“d5aa”）。

## 三、旧用例因新行为改的断言（逐条）

| 文件 | 原断言 | 改为 | 理由 |
|---|---|---|---|
| `packages/kernel/test/b73-team-matters.test.ts`（P2-3） | 团队清单版本 ≠ 只有我；中软角色含“保存加密副本…” | AI 清单不含加密副本；`SHARE_SYNC_SERVICE` 角色全文 | D-323 两张清单分开 |
| 同上 | 团队事项记录版本 / `subprocessors.version` / `ai_authorization.get` / 估价 = 团队清单 | = `sp-2026-11` | 同一份清单 |
| 同上 | 只有我转团队后 `basis_state = reconfirm`、估价 `reconfirm: true`、重新记录后版本为团队清单、历史 `[["team",true],["personal",false]]` | `valid`、不 reconfirm、版本 `sp-2026-11`、历史两条都是当前 | 转团队共享不再触发 AI 重新授权 |
| `packages/kernel/test/b74-relay-delete.test.ts` | `AI_SUBPROCESSORS_TEAM.version === "sp-2026-11-team"`，角色含“负责人删除事项时一并删除” | `LEGACY_TEAM_NOTICE_VERSION` 常量；AI 清单不含加密副本；该句在 `SHARE_SYNC_SERVICE` | 同上 |
| `apps/desktop/test/b73-team-matters-ui.test.ts` | `shareMatterLines()` 3 行，第 2 行“客户授权要按新范围…重新记录，记录前 AI 暂停” | 6 行：边界四句 + “AI 怎么处理没有变，客户授权不用重新记录；正在等你确认的任务要重新确认一次” + 不可改回；不再出现“AI 暂停 / 按新范围重新记录” | D-323、D-324 |
| 同上 | `authorizationStatus` 有 personal 历史即“改为团队共享，待重新确认”；`reconfirmReason` 不给当前版本也回 `scope` | 只在当前清单以 `-team` 结尾（旧内核）时；新内核回 `list`（“次处理者清单已更新”） | 新内核不会因改范围要重新确认 |
| 同上 | 新建弹窗 `initial` 类型、首页 `onMore(...)` 的源码正则 | 加 `basis` | 带上共享依据 |
| 同上 | 转换时 `api.updateMatter(..., { collab_scope: "team" })` | `{ collab_scope: "team", share_basis: sb }` | D-324 |
| `apps/desktop/test/b74-relay-delete-ui.test.ts` | 旧内核兜底 `zr_relay` 文字“保存加密副本，…” | “同事之间同步的服务方：保存加密副本，…” | D-323 |

（`b72-ui` 的 `quickCreateMatter` 正则与 `b73` 的 `dataFlows`→`team` 相邻正则没有改用例，而是把实现写成仍满足原断言。）

## 四、用例与检查

- 新用例 `packages/kernel/test/b74-share-basis.test.ts` 6 条：D-323 纯函数与四个强制点；按旧团队清单记录的事项照常可用 AI、别的旧版本照旧拦、转团队共享不追加授权记录；
  依据入参；新建 / 更正 / 补记 / 个人事项拒收 / 不放开 AI / 审计无明文 / 结案不补记 / 删除清除；**共享文件夹两台内核**（依据到同事、记录人是负责人、同事改不了、冒名与篡改拒收、介质上只有密文、个人事项零字节）；
  **去向记录来源**（同事预写不清扫、不计数、不能登记；升级前误标的按任务来源排除；本机的照旧；反向同理）。
- 新用例 `apps/desktop/test/b74-share-basis-ui.test.ts` 8 条（纯函数 + 接线）。
- 回归：内核相关 62 个文件（ai-authorization / gate / egress / b48、b51、b56 授权 / b72 / b73-team-matters / b74 各条 / share-relay 全部 / sync / member-gates / matter-lifecycle / matter-archive / privacy-residency / recheck4 等）265/265；记录人姓名改取名单后复跑同一组 265/265；
  桌面全部 `apps/desktop/test/*.test.ts` 777/777。
- `npx tsc -b tsconfig.check.json`（platform/）与 `apps/desktop npx tsc --noEmit` 干净。

## 五、真实界面走查（本机真实栈：控制面 18751、中继 18756；两台律师端开发形态 5799/7999、5800/8000）

数据目录复制自 D5a 的两台（`tools/d7-a` 甲周明远负责人、`tools/d7-b` 乙许清和），已有团队事项“王建国诉李明辉买卖合同货款纠纷”是第 73 批口径建的（无依据、授权按 `sp-2026-11-team` 记录）。截图在 `evidence/share-basis/`（脚本 `a1.mjs` / `a2.mjs` / `b1.mjs`，playwright 1440×900 @2x）。

1. 甲新建事项选“团队共享”：出现“共享依据 必选”三项与边界四句，创建按钮不可点（`02`）；选“委托合同 / 授权委托书约定由本所律师团队承办”、填出处、选许清和后创建（`03`）。
2. 经真实中继同步到乙：乙打开该事项 ⋯ → 数据去向记录，“同事之间同步”一段显示依据、出处“委托代理合同（2026）沪律字第 128 号”、记录人周明远、时间 2026-11-28 18:10 与停止同步的边界（`06` 亮、`06-dark` 暗）。
3. 授权卡（甲在新事项“记录授权”）两段：第一段只有 AI 去向、次处理者“中软国际、月之暗面”；第二段同事电脑、中软（同步服务方）、共享依据一行、停止同步的边界（`10` 亮、`10-dark` 暗）。
4. 已有团队事项：乙看到“负责人还没补记共享依据…”（`05`）；甲看到补记提示（`07`），点“补记共享依据…”选“其他”未写说明时“记下依据”不可点（`08`），写说明与出处后记下，提示消失；同步后乙电脑上 `matters.get` 拿到该依据，记录人周明远。
5. D-323 实证：该旧事项授权按 `sp-2026-11-team` 记录，现在 `basis_state = valid`、历史 `current_version = true`，事项头“可用 AI”（`05` 可见）。
6. 去向记录：两台 `kernel.status.egress_gate.unresolved` 都是 0、`egress.unresolved` 为空（修前口径同一数据：乙 14 条、甲 5 条“待核对”，乙另有 15 条甲的预写），侧栏不再写“有联网记录需要核对”（`05`、`06` 侧栏底部）。

## 六、遗留

1. 同事任务的预写记录在我这里永远停在预写（补全不随同步过来），界面写“以同事电脑为准”；要显示真实结果须让补全状态随段同步（按来源电脑覆盖生命周期列），另议。
2. 同事电脑上“客户授权：… · d5aa记录”这一行的记录人仍取用户行（既有问题，与共享依据无关）；可同样改为名单姓名优先。
3. 拒收告警 `share_basis_rejected` 只在同步结果里，界面没有入口（与 D-326 拒收告警同一现状）。
4. 0.12.0 客户端看不到共享依据（新表它忽略），也不出补记提示。
5. 方案 §5 Q-1～Q-6 仍待律所合规确认；Q-3（敏感事项是否只允许第 1、2 项依据）本批未做限制。

## 七、提交

- `7f0a1c8d` feat(kernel)：D-323、D-324、同事去向记录不要求本机核对
- `7759486e` feat(desktop)：共享依据选择与补记、授权卡两段与停止同步的边界、同事的去向记录只读
- 收尾提交：记录人姓名取名单、进度文件与截图（见 git log）

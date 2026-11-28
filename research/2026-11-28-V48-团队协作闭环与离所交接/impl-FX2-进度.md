# impl-FX2 进度（第 74 批 V48 安全修复：D-329 试用按人一次、SR-P3-4 共享依据核验、SR-P3-5 新团队共享必须带依据）

- 开发人：FX2；worktree `.claude/worktrees/b74-fx2`，分支 `claude/b74-fx2`（自 `8788e205`）；未推送。
- 依据：`09-第74批独立安全审查.md` SR-P0-1、SR-P3-4、SR-P3-5；`01-方案与决策.md` D-329（照做）、D-317、D-324；`impl-D1b-进度.md` §4、`impl-D7-进度.md`。
- 不碰：中继与删除 / 接手（FX1：`relay-api`、`share-relay.ts`、`matter-lifecycle.ts`、`member-log.ts`——本批只从 `member-log.ts` 导入 `chainView / hasChain / revokedAtOf / roleAtHeads`，未改它）、D-325 本机锁定清除（D8）。模型路由与既有套餐、计费口径未改。本机库迁移只用了 0085。

## 提交

| 提交 | 内容 |
|---|---|
| `b565f84d` fix(cloud) | D-329 控制面：trial_granted_at、离所工作室按人按策略给试用、内置“无 AI 额度”套餐、created_via = team_exit、person.exit_studio_trial、no_allowance、运营客户 no_ai |
| `715ccffd` fix(console) | 运营客户列表标“离所工作室”、无 AI 额度的状态与提示 |
| `f654ba7c` fix(kernel) | SR-P3-4（迁移 0085）、SR-P3-5（share_basis_required）、D-329 内核转述；既有用例补依据参数 |
| `931d02c6` fix(desktop) | 去处文案按有没有试用额度如实写；没有 AI 额度时的用量提示 |

## 一、D-329 试用按人只给一次（SR-P0-1）

**控制面**（`services/control-plane/src/server.ts`、`accounts.ts`、`billing.ts`、`quota.ts`、`ops-customers.ts`）
- 主账号（人）上记 `trial_granted_at`：自助注册与凭平台注册邀请码注册（都开试用律所）记时刻；凭团队邀请 / 开通码 / 成员邀请码注册、运营代建记 `null`（没领过）；离所工作室带试用时记时刻。
- **存量回填口径**（主账号上字段缺省——1.9.0 之前、或只回滚代码到 1.8.0 期间建的）：读回时判断一次并即时写盘。这个人（主账号 + 指向它的关联账号）里**开出了自己那个租户**的成员身份——账号 `created_via = self`（自助注册 / 平台邀请码注册，当时一律按试用口径开，之后转正、改套餐不改变“领过”），或 `created_via = team_exit` 且该租户套餐不是内置“无 AI 额度”（修复前开的离所工作室一律带试用）——即算领过，时刻取最早一个；都没有为 `null`。
  - 与任务书“名下任一租户曾为 trial 套餐”的差别（取舍，请协调方知悉）：“名下”按**他开出的租户**理解，不含他凭团队邀请加入的别人的团队（哪怕那个团队是试用套餐）。理由：与此后的规则一致（D-329 只在三处记），否则存量团队成员与新邀请的团队成员同样情形结论不同。凭开通码（运营开通的律所，即使运营给了试用套餐）同样不算，理由同上。
  - 已知偏严的边角：修复后开的“无 AI 额度”工作室被运营改成付费套餐，若这个人的字段又丢失（只会在人为删字段时），回填会算他领过。正常运行中修复后开工作室的人一律带着显式字段，不会走回填。
- **离所工作室**（`openExitStudio`）：仅当 `exitStudioTrial(人)` = 平台注册策略为 `open` 且这个人没领过试用 → 标准试用（`trial_plan / trial_seats / trial_days`，记时刻）；否则 → 内置“无 AI 额度”套餐、1 席、同样 `trial_days` 订阅期（到期后与自助注册试用到期同一表现：内核退出模式，照常看与导出本机内容）。开通方式 `created_via = team_exit`（个人空间；`createTenant` 的 personal / kind 按 `!== "ops"`）；工作室流水 `workspace.exit_studio` 明细 `{ trial: 0|1 }`。
- **为什么是内置套餐而不是“定制额度 0”**：按现有“席位 × 每席位额度”计，0 × 席位 = 0，不新增计费概念、不改既有套餐与口径；定制额度（`allowance_override`）没有运营接口能清除，客户购买后运营改了套餐额度仍是 0。内置套餐 `no-ai`（“无 AI 额度”，`seat_quota 0`、`audience any`）**只读**：`GET /v1/ops/plans` 不列、`PUT /v1/ops/plans/no-ai` 409 `plan_builtin`、不能设为试用套餐（400 `trial_plan_builtin`）、不能做注册邀请批次的套餐；运营可把离所工作室改为付费套餐（额度随之恢复，用例 T4）。第 62 批读回迁移遇到它只换单位、不按 0.01 元下限折算。目录随状态保存（`withBuiltinPlans` 在新建与读回时补上）。
- 应答：登录 / me / 切换 / 工作空间列表的 `person.exit_studio_trial`（他自己的信息：若现在离开团队，工作室带不带试用）；律所额度视图 `firm.no_allowance: true`（本期没有任何额度时才带）。
- 运营客户：客户行 `no_ai`；`customerNeeds` 对 no_ai 只给提示 `no_ai`（info，不计入待办），不报 `paused / expiring / expired`；`/v1/ops/customers` 的 `summary.team_exit` 单列离所工作室家数。

**1.8.0 只回滚代码（草稿区实测，`scratchpad/fx2/rb/run.ts`，旧代码 = D1b 取出的 `e885a24f` 控制面）**
- 新代码造状态：X 自助注册 → 升级团队、邀请 Y 当管理员 → X 退出 → 工作室 `plan no-ai / team_exit`；Z 凭团队邀请注册被移出 → `trial / team_exit`；目录含 `no-ai`（seat_quota 0）。
- 1.8.0 读回：能启动；X 登录进“张律师的工作室”（`needs_founder_setup`，plan `no-ai`），开通后 `/v1/me/usage` `own.total = 0`、`firm.paused = allowance`（旧代码在目录里查得到内置套餐，**不会退回缺省套餐多给额度**）；Z 进试用工作室 `own.total = 20000000`；`/v1/meta` 没有 `team_exit_studio`（预期）。账号多出的 `trial_granted_at` 原样读回、写回。

**运营控制台**（`apps/console/domain.js`、`pages/tenants.js`、`console.css`）：客户格名称旁“离所工作室”标签（悬停说明带不带试用）；开通方式写“离所工作室”；no_ai 客户状态“无 AI 额度”（不报已到期 / AI 已暂停）；`needsFrom` 与控制面 `customerNeeds` 同一口径（`b74-console-customers` 逐条对照用例照过）。

**内核**（`services/workspaces.ts`、`api/index.ts`、`services/launch-check.ts`、`control-plane/client.ts`）：`person.exit_studio_trial` 记进账号元数据（只是一个布尔；后来的应答没带时保留上次的），`account.status`（被移出 / 退出时）与 `workspaces.list`（person 里）带出；用量视图 `no_allowance` 时发起前检查回 `quota_none`“这个工作空间没有 AI 额度，AI 任务不能开始：要用 AI 请购买套餐或联系中软”，本机流程不受影响。

**律师端**（`lib/account.ts`、`team-admin.ts`、`offboarding.ts`、`workspace.ts`、`firm-usage.ts`、`quota-notice.ts`、`personal-usage.ts`；`pages/Relogin.tsx`、`components/TeamSpace.tsx`、`Offboarding.tsx`；`api.ts` 类型）
- 重新登录页、退出团队、离所交接：带试用 →“已为你开好个人工作室（带试用额度）…”/“（带试用额度，…）”；没有 → 加一句“工作室没有 AI 额度：要用 AI 请购买套餐或联系中软”；不知道（旧云端 / 没取到）→ 不提额度（不再一律写“试用套餐”）。
- 管理员移出确认框第 4 条：管理员不知道这个人领没领过试用，如实写规则“他从没领过试用、且中软开放注册时工作室带试用额度，否则没有 AI 额度（要用 AI 须购买套餐或联系中软）”。
- 没有任何额度（no_allowance）：提示条、套餐与用量页、管理员横幅写“没有 AI 额度”，不写“已用完 / 重置后恢复”；有额度用完照旧。

**PoC 两条循环已失效**（`b74-sr-trial-once`）：T1 = 09 号 PoC `poc-studio.test.ts` 转回归（只收邀请码，X、Y 各凭平台邀请码注册；3 轮循环开出的工作室都是 `no-ai`，X 始终只有注册时 1 份试用）；T2 只收邀请码时团队邀请新手机号 + 移出 → `no-ai`；改为开放后从没领过试用的人只领到一次，再循环一轮第二个工作室 `no-ai`。

## 二、SR-P3-4 共享依据导入（`packages/kernel/src/services/share-basis.ts`，迁移 `0085_v48_share_basis_causal.sql`）

- 迁移 0085：`matter_share_basis` 加 `chain_heads`（记录时本机成员链链头，规整 JSON 数组）、`accepted_at`（本机收下时刻，只在本机）；存量行收下时刻记为迁移时刻。
- 载荷第二版 `kwl-share-basis/2` 带链头（随签名）；第一版（没有链头）照旧可验。本机写下的一律第二版。
- 导入（`importShareBasisRows`，同步摄取在成员链处理之后、同一事务）逐条：记录时刻须规整（`toISOString` 形态）、**不晚于本机时间 + 5 分钟**；证书与签名；**记录电脑在记录时刻之前已停用（本机吊销记录或控制面墓碑）拒收**；**记录人须在记录时刻是在册负责人**——有成员链：第二版按链头因果过去（`roleAtHeads`；链头为空 = 记录时本机还没有链，按成员链起点；链头本机还没有 → 告警 `share_basis_pending`、先不收，每段都附带、下一段再判），记录人此刻已不是负责人且决定他现在角色的链上事件写于记录时刻之前 → 拒收（过时链头）；第一版按此刻链上角色；没有成员链的按本机在册负责人（`removed_at IS NULL`）。修前“曾在册”与建事项的人也收，现不收。
- **“当前依据”规则**：按 `min(记录时刻, 本机收下时刻)` 取最新，同刻按本机收下先后（rowid）。自报的时刻不能把一条依据排到本机见到它之前；回填过去时刻的盖不过之后记下的。诚实记录（记录时刻 ≤ 收下时刻）各台电脑排序相同；本机时钟相差 5 分钟以内、又在这几分钟里并发补记时两台电脑可能各认一条（残余）。导出不带 `accepted_at`。
- 残余（同 D-327，如实）：停用电脑或被移出的负责人在停用 / 移出**之前**签下、或改本机时钟回填记录时刻的，与正常记录不可区分；它是问责记录，不是访问控制闸门。

## 三、SR-P3-5 新的团队共享必须带依据（`packages/kernel/src/api/index.ts`、`packages/domain/src/errors.ts`）

- `matters.create` 带 `collab_scope: "team"`、`matters.update` 由只有我改为团队共享，缺 `share_basis`（缺省或 null）→ **400 `share_basis_required`**（新错误码，detail.reason 同名；在团队共享前置检查 `assertTeamScopeAllowed` 之后，前置不满足的照旧先报 `team_scope_unavailable`）；整件不建、不改（顺带的其他字段一并不改）。依据不合规照旧 422 `validation`。
- 存量团队事项不受影响：改别的字段、“谁能看到”没变时“没有变化”、补记都照常。界面三处本来就必选，不改。
- 既有内核用例：`test/helpers.ts` 加 `TEAM_BASIS = { basis: "engagement_team" }`，建团队事项 / 转团队共享的调用补 `share_basis: TEAM_BASIS`，**断言一条未改**。逐文件（补的处数）：
  `b48-matter-folder` 1、`b73-team-matters` 15、`b74-departed` 2、`b74-matter-tokens-sync` 4、`b74-owner-transfer` 5、`b74-policy-expiry` 1、`b74-relay-delete` 1、`b74-review-signoff` 1、`b74-share-basis` 1（另见下）、`firm-node` 5、`im` 3、`p12/im-runner` 2、`member-gates` 2、`member-log` 1（`newMatter` 辅助函数按 scope 带）、`member-log-legacy` 1、`member-log-relay` 2、`member-log-revocation` 2、`member-offboarding` 1、`offboarding-archive` 1、`r12b-member-log` 1、`r12b2-member-log` 1、`r12b3-member-log` 1、`r12b4-member-log` 1、`r12b5-member-log` 1、`r12b5-relay` 2、`share-relay` 11、`share-relay-authority` 3、`share-relay-bootstrap` 1、`share-relay-r4-coowner` 2、`share-relay-r4-gate` 3、`share-relay-r4-policy-off` 1、`share-relay-r5-gen-regress` 2、`share-relay-r5-policy-fallback` 1、`share-relay-r5-removed-owner` 1、`share-relay-r5-revoked-author` 1、`share-relay-r6-coowner-order` 1、`share-relay-r6-coowner-remove` 1、`share-relay-r6-epoch-conflict` 1、`share-relay-r6-lagging-revoked` 1、`share-relay-r7-conflict-bypass` 1、`share-relay-r7-forge-dos` 1、`share-relay-r7-unverifiable` 1、`share-relay-round4` 1、`share-relay-round5` 1、`share-relay-round6` 1、`share-relay-round7` 1、`sync` 9。
  - 预期报 `team_scope_unavailable` 的几处一并补了依据（前置检查在先，结论不变）；`b73-team-matters` 里两处 `team_scope_unavailable` 的转换与一处“没有变化”的空操作**未补**（补了反而改变被测语义）。
  - `b74-share-basis`“第 73 批的团队事项”（专测没有依据的存量事项）改为“带依据建好后删掉依据行”模拟，断言不变。
  - 与 FX1 可能相邻：`share-relay*`、`b74-relay-delete` 用例只改了建事项那一行，合并冲突时保留双方即可。

## 四、旧用例因新行为改的断言（逐条）

| 文件 | 原断言 | 改为 | 理由 |
|---|---|---|---|
| `services/control-plane/test/b74-handover-personal.test.ts` S2 | 工作室租户 `created_via = "self"` | `"team_exit"`（套餐、席位仍是试用口径） | D-329 开通方式单列 |
| `apps/desktop/test/b74-handover-ui.test.ts` | Relogin 的 `setLeave({ other, studio })` 源码正则 | 多 `trial` 一项 | D-329 |
| 同上 | `leaveLines(…, true)` 第 3 条“（试用套餐，与本团队完全隔离…）” | 不知道时“（与本团队完全隔离…）”，带 / 不带的写法在 `b74-sr-trial-copy` | 试用按人一次，不能一律写“试用套餐” |

## 五、用例与检查

- 新用例：`services/control-plane/test/b74-sr-trial-once.test.ts`（T1～T5）；`packages/kernel/test/b74-sr-share-basis.test.ts`（SR-P3-5 一条、SR-P3-4 两台内核一条）；`packages/kernel/test/b74-sr-trial-kernel.test.ts`（元数据与发起前检查）；`apps/desktop/test/b74-sr-trial-copy.test.ts`（3 条）。
- 控制面全部（含运营控制台 `console-*`、`b74-console-customers`）：291 / 291。
- 内核全部 `packages/kernel/test/*.test.ts`（`--test-concurrency=6`）：1366 条，首轮 1352 过、14 败（全在 `member-log.test.ts`：其 `newMatter` 辅助函数按变量传 scope，首轮没扫到），补依据后该文件 14 / 14；其余全过。
- 其余 packages（除内核）：1000 条，995 过、0 败（余为跳过）。
- 客户端全部 `apps/desktop/test`：798 / 798。
- `npx tsc -b tsconfig.check.json`（platform/）与 `apps/desktop npx tsc --noEmit`：干净。

## 六、未完成与风险

1. 离所工作室“无 AI 额度”的订阅期沿用 `trial_days`：到期后内核进退出模式（照常看与导出本机内容，新任务不能开始），与自助注册试用到期同一表现；要用 AI 由运营改付费套餐并续订（运营控制台“改套餐”的单选里不列内置套餐，当前套餐为它时不预选）。
2. 这个人没有别的可用工作空间时才开工作室（D-317 原条件未改）：只收邀请码 / 关闭注册时，团队管理员“邀请 → 移出”仍会开出工作室，但没有 AI 额度（不再花中软的 token）；工作室数量本身不设上限（零额度，只占一条租户记录）。
3. 注册策略在“看到去处文案”与“真正离开”之间被运营改了，或这个人此间在别处领了试用，界面说法与实际可能不一致（文案取自上次应答）。
4. 界面未在真实客户端截图验证（重新登录页、退出团队、离所交接、运营客户列表）；只有纯函数与接线用例。
5. SR-P3-4 残余见二节末；SR-P3-5 只约束本内核的接口，0.12.0 客户端不受影响（桌面与内核同版本发布）。

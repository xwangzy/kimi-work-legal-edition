# impl-FX3 进度（第 74 批 V48 安全修复，开发人 FX3）

- worktree：`.claude/worktrees/b74-fx3`，分支 `claude/b74-fx3`（基线 `0b0c0a90`，已含 FX1 / FX2 / D8 / D5b）；不推送。
- 范围：09b 安全审查第二轮 SR2-P2-1～5、SR2-P3-1～3；协调人补充一条（本人退出的身份不能被“启用”）。
- 本批**没有本机库迁移**（0086 未用）；没有新增出站目的地；不改 UI 视觉，只改文案与逻辑。
- 提交（按条，同一文件里的几条合并为一个提交）：

| 提交 | 内容 |
|---|---|
| `d3cf7710` fix(relay) | SR2-P2-1、SR2-P2-2、SR2-P3-1（同在中继删除处理里） |
| `31ab31d1` fix(cloud) | SR2-P2-3；协调人补充（left_requires_invite、重新邀请恢复） |
| `06ff89fa` fix(desktop) | 协调人补充的律师端团队管理（退出的成员不显示“重新启用”） |
| `6a7f6874` fix(kernel) | SR2-P2-4（封装副本、主进程安排核对、说法） |
| `dcf31443` fix(kernel) | SR2-P2-5 |
| `6e0d84fa` fix(kernel) | SR2-P3-3、SR2-P3-2 |

## SR2-P2-1 冷却可经移交绕过 → 已修

- 中继 `services/relay-api/src/index.ts`：租户状态新增 `claimedAt`（最近一次经 `claim` 取得控制的时刻，`applyControl` 按登记日志推出，重启一致）；之后的移交**不清**它，运营“按事项重置”**也不清**（偏保守），只在到期清除（`noteDelete`）时删。
- 删除：控制在过去 7 天内经过接手（`claimedAt`）或运营撤销删除后 7 天内（`restoredAt`）——无论之后移交几次、由谁来删——一律 409 `delete_cooldown {until, control}`；中继上没登记的事项同样核对。访问审计 `matter_delete` 另记 `claimed_at`。
- 登记日志格式不变（接手记录本来就带 `via: "claim"`），1.8.0 回滚读回不受影响。
- 回归 `services/relay-api/test/b74-sr2-hardening.test.ts` R2-6：接手 → 移交给同伙（同伙直接删 409）→ 移交回来（删 409）；重启读回照旧；运营重置后重新登记照旧冷却；7 天后正常删；没经过接手的移交链照常立即删。

## SR2-P2-2 未登记事项的墓碑 7 天后变永久 → 已修

- 写墓碑时中软上没有登记这个事项（从没登记过、或刚被运营重置）：`deleted.jsonl` 那一行另带 `"unreg": true`（不保存任何事项数据；之前写的墓碑没有这一项 = 登记过）。
- 7 天清扫照常清残留（重置前留下的登记行换成占位、残留块删除）并记 `purged`，但这种墓碑**运营任何时候都能撤销**：`DELETE /v1/relay/ops/tenants/<租户>/matters/<事项>`（`relay.reset`，`scripts/ops-cli.mjs call`）回 `{restored:true, registered:false}`、访问审计 `matter_restore` / `result: ok_unregistered`；撤销后按“没有这个事项”，负责人电脑下次同步即重新登记；撤销后 7 天内不能再删。登记过的事项清除后照旧 410（不放宽）。重启读回：`purged` 之后的 `restored` 只对 unreg 墓碑合格。
- 运维手册 `cloud-repo/template/docs/运维手册.md` 5.4 新增“未登记事项的墓碑怎么撤”（看 `deleted.jsonl` 的 `unreg`、访问审计里立墓碑的设备）。
- 回归 R2-3：陌生设备给未登记编号立墓碑 → 负责人登记 410 → 8 天清扫后重启 → 运营撤销 200 → 负责人重新登记 200、撤销后 7 天内删 409、重启照旧；登记过的事项清除后运营 410（重启后照旧）。
- 未做（如实）：没有限制“谁能给未登记的编号立墓碑”（审查另一条修法“只接受重置前的读者”）——改为可随时撤销后，危害降为“运营可撤的同步中断”；收紧谁能立留待需要时再加。

## SR2-P2-3 停用后再移出没有 30 天宽限 → 已修

- 控制面 `services/control-plane/src/server.ts` `syncDeparted`：原因由 `disabled` 变为 `removed` / `left` 时，离开时刻改为这次变更的时刻（30 天清除从被移出 / 退出起算）；其余原因变化（移出 → 平台停用、退出 → 被移出）照旧只改原因、不改时刻。
- 1.8.0 回滚读回兼容：只改 `departed` 里 `at` 的取值、不加字段（1.8.0 原样读回写回）；回滚期间发生的“停用 → 移出”（1.8.0 不维护离开名单），升级回来第一次核对按这次看到的时刻记（偏晚、偏保守）——用例 P3b 实测。
- 回归 `services/control-plane/test/b74-sr2-departed.test.ts` P3a / P3b；`b74-departed.test.ts` D1 原断言“停用后又被移出只改原因不改时刻”改为新口径。

## SR2-P2-4 锁定与清除依赖本人可改的明文文件 → 已修（只防误用与“改一个字段”，残余如实写）

- 锁定记录：`packages/kernel/src/services/departed-lock.ts` `noteLock(…, keysDir)` 先写封装副本 `<工作区>/keys/departed-lock.json`（`kwl-sealed/1`，与会话、设备私钥同一封装），再写明文（主进程没有数据库主密钥，只凭明文安排核对）。内核与核对进程以封装副本为准（`readEffectiveLock`）：明文被删、被改都照旧锁定，内核启动 / 核对进程按封装副本补回明文；封装副本被改动或不是这个账号的 → 按“已锁定”（失败即保守，没有签名离开时刻、不作清除依据；本人重新登录成功即解除，`dropLock` 两份一起删）。
- 工作空间类型：`keys/workspace-kind.json`（封装，只往“团队”走：记过 team 不被 personal 覆盖；personal 只取自云端应答；旧档案的明文只能补记 team）。“是个人工作室、不锁不清”只认封装副本——`index.ts` 的 `lockOwner`、`departed-check.ts` 的早退都改了；`noteSignedDeparture` 在签名目录列出本人“被移出 / 退出”时不再看类型。核对进程取到的签名目录列出本人“被移出 / 退出”本身也证明是团队空间（不看明文 account-meta）。
- 主进程 `apps/desktop/electron/departed-purge.cjs`：明文锁定记录不在或改坏、封装副本还在（只看文件在不在）时照样安排一次核对。
- 说法（`grep -rn "30 天后\|自动清除" platform/apps platform/packages/kernel/src` 逐处核对）：
  - 律师本人看到的锁定句（内核 `LOCK_TEXT`、界面 `DEPARTED_LOCK_TEXT`、侧栏一次性提示）：“……到期后这台电脑联网时自动清除”；
  - 管理员移出确认框（客户端 `removeLines`、网页控制台 `firm-members.js`）：“他电脑上的团队资料会锁定；30 天后在他电脑联网核对时自动清除，期间重新启用可恢复。他断网或改动本机文件时无法保证，离开前已复制走的内容也收不回”；
  - 停用确认框原本就只说“会锁定、重新启用后可继续使用”，不涉清除，未改；其余命中都是注释。
- 隐私清单 `docs/privacy/residency.json` 第 30 类：盘上位置、残余、用例同步改写。
- 回归 `packages/kernel/test/b74-sr2-departed-lock.test.ts`：单元（真实 `kwl-sealed/1`：删明文、改明文字段、改封装副本、别人的副本、类型只往团队走、开发形态）；真实控制面 + 带数据库主密钥的内核：丙被移出后把明文 account-meta 改成个人、删明文锁定记录 → 重启照旧锁定、明文补回 → 满 30 天签名确认照旧清除；丁连两份封装副本都删、明文改成个人 → 重启照旧锁定（明文不会被洗成个人工作室的封装副本）→ 凭签名目录照旧清除。`apps/desktop/test/b74-departed-lock.test.ts` 新增一条（封装副本在、明文不在 / 改坏 → 安排核对）。
- 残余（如实）：本机拥有者手里有钥匙串里的主密钥；同时删掉明文与封装副本（以及会话里“已被移出”的记录）、或一直断网，仍可让这台电脑不锁不清；从锁定前做的备份恢复到另一台电脑同理。这不是密码学边界，界面说法据此只写能保证的范围。

## SR2-P2-5 只看成员可登记“已发出” → 已修

- `packages/kernel/src/api/index.ts` `deliveries.create` 的 `external_send`：先 `requireMatterWriter`（只看 403 `viewer_read_only`；结案事项照旧可外发已签发的成果），再要求负责人或可签发（一起办 403 `issuer_required`：“登记‘已发出’需要负责人或可签发成员……”）——与签发同一资格（D-327）。下载、归档不变（只看照样可以下载）。
- 同事电脑（`services/review-flow.ts`）：团队事项“已发出”的签名载荷另带登记人此刻的链头 `chain_heads`；推算时按链头核登记人当时是负责人或可签发（没有链头按此刻角色；链事件没到齐按“待定”，不推进），成果行（本机的）或登记的受众是内部稿的一律不计入；不合格不推进状态并记 `sync_conflicts`（`actor_role_at_signing:*` / `actor_stale_heads` / `audience`）。签名核对另比对受众列。
- 回归 `packages/kernel/test/b74-sr2-delivery.test.ts`（四台电脑 + 真实控制面与中继）：正常路径（可签发、负责人）；D1 正常客户端只看 / 一起办 403、下载照常；D2 只看用改过的客户端（本机改成可签发）登记 → 同事电脑仍“已签发”、记告警；D3 可签发给内部稿登记（本机临时改受众）→ 同事电脑不计入、记告警。
- 未做（如实）：同事电脑不重做来源许可（`assertExportAllowed`）——任务与来源记录不一定同步到同事电脑；登记人本机仍做。

## SR2-P3-1 删除声明不绑定删除者与时刻 → 已修（中继侧）

- 中继 `statementBound`：不验签，只核声明是 deleted 成员事件、租户与事项编号一致、作者设备 = 请求凭据的设备、时刻不晚于中继时钟 + 10 分钟（`RELAY_STATEMENT_SKEW_MS`）、不早于该事项最近一次被运营撤销删除的时刻；不符 400 `statement_mismatch`（内核按没删成排队重试：时钟快了的电脑等到时刻追上即自愈）。旧的、真实的负责人声明不能被另一台设备拿来删，也不能在运营撤销删除之后原样再用。
- 既有用例跟着改：`b74-delete` / `b74-sr-hardening` 的假声明改为与请求设备一致；内核 `b74-sr-delete-statement` S1（乙签的声明配甲的凭据 → 中继 400；同事一侧流程改用“甲签的、被改动过的声明”，原因代码 signature）、S2（别的事项的声明 → 中继 400，纯函数照旧 wrong_matter），并补上团队共享依据（基线上这条用例因 `share_basis_required` 本来就失败）。
- 未做（如实）：内核侧不另比对 410 回的删除者与时刻——中继已核声明的作者设备；被攻破的中继两样都能伪造，比对不增加保证。

## SR2-P3-2 可改记录按自报时刻判新旧 → 已修（改动小）

- `review-flow.ts` `applyReviewRow`：引用确认、论点确认、材料用途导入时拒收晚于本机时钟 5 分钟以上的时刻（`ROW_FUTURE_SKEW_MS`，记 `review_row_rejected` 告警）。残余：5 分钟以内的提前仍按“较新者胜”；被拒的那一行不会重发（作者之后的改动照常同步）。
- 回归 `packages/kernel/test/b74-sr2-review-seq.test.ts` Q2。

## SR2-P3-3 复核序号可被顶到上限 → 已修

- `review-flow.ts`：推算时按序号从小到大走，比上一条计入的记录大出 1000 以上的不计入（`seq_jump`，记同步告警）；`nextReviewSeq` 改为按计入的记录（有效的、与等链事件到齐的）最大序号 + 1——资格不通过、跳号的记录不抬高它；序号超过 10 亿的事件导入即拒收、签发不计入（`REVIEW_SEQ_MAX`）。
- 回归 Q1：甲写一条序号 = 安全整数上限的事件 → 同事电脑拒收、甲下一条提交从 1 起、全组照常待复核；再写一条跳号 1500 的提交 → 同事电脑不计入、记告警；丙签发的 `review_seq = 2`、全员已签发。

## 协调人补充：本人退出的身份不能被“启用” → 已修

- 控制面：团队管理员 `/v1/firm/members/<aid>/enable`、运营（平台）`/v1/ops/accounts/<aid>/enable`（运营代办启用走这条）对 `disabled_kind = left` 一律 409 `left_requires_invite`（“他是自己退出的：请重新邀请他加入”）。被移出的照旧可启用（团队管理员、运营，记审计）——D-325“30 天内团队重新启用可恢复”的前提不变。
- 堵住绕法：团队“停用”、团队“移出”、平台“停用”一个已退出 / 已移出的身份都保留原记法（原来会把 `disabled_kind` 改成 disabled / removed，再“启用”即复活）；退出后又被平台停用的，平台启用只解除平台停用、回到“已退出”（应答 `still_left: true`）——这个人的主账号是退出的团队身份时不会被平台停用困住。
- 重新邀请：本人退出（或被移出）的人接受新邀请，即恢复原来的成员身份（同一账号与成员编号、电脑与资料接得上），角色按邀请；原来 `teams/join` 对同一团队一律 409 `already_member`，“请重新邀请”走不通。
- 律师端 `apps/desktop/src/lib/team-admin.ts` / `components/TeamAdmin.tsx`：退出的成员不显示“重新启用”，行尾写“要回来请重新邀请”；错误码有对应说法。网页控制台（`apps/console/pages/firm-members.js`）的菜单未改（控制台开发线），点“启用”会得到云端 409 原话。
- 回归 `services/control-plane/test/b74-sr2-departed.test.ts` L1～L4；`apps/desktop/test/b72-team-ui.test.ts` 补断言。
- 残余（如实）：本批之前被平台停用过的已退出身份，记法已被改成 disabled，无法区分，平台启用后仍会变回在用。

## 测试与类型检查（2026-11-28，本 worktree）

- `services/relay-api` 全部：32/32 通过；`services/control-plane` 全部：299/299 通过；`apps/desktop` 全部：805/805 通过。
- `packages/kernel` 的 b74-* / b73-* / share-relay* / member-* / matter-lifecycle* / approvals*（46 个文件；仓库里没有 deliveries* 文件，deliveries 的用例在 b74-sr2-delivery、b74-review-signoff、approvals-sign、review、im、lawdb-*，均另跑通过）：159/159 通过；另跑 privacy-residency 6/6；本机锁定改动波及启动路径，另跑 b68～b72-* / account* / cp-* / backup* / privacy*：82/82 通过。
- `npx tsc -b tsconfig.check.json` 干净；`cd apps/desktop && npx tsc --noEmit` 干净。

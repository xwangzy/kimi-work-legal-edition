# impl-FX9 进度（律师端 + 内核）

> 分支 `claude/b74-fx9`（worktree `b74-fx9`），基线 `66fa9b5f`。依据：`13-产品功能评分-第一轮.md` §4 本批必改 M2、M3、M5、M6、M7（客户端部分），以及协调人追加的 `11-客户端设计评分-第一轮.md`（P3、P6、P7、P8、P11、P13、P14、P18）。不改云端与控制台（FX10）、不改授权同步 / 版本门 / 最后管理员保护（FX8）。迁移只用了 **0092**。

## 做了什么

| 项 | 改动 | 主要文件 |
|---|---|---|
| M2 律所根备份 | 持有律所根的团队 / 律所电脑上：开通后（每次启动）弹一张“请备份律所根”卡（“稍后”只关这次启动；“导出整机恢复包…”直接走设置 → 备份与安全的同一条导出流程）；设置 → 团队 → 团队策略常显“律所根未备份 / 律所根已于 x 备份”；团队另有在用管理员时提示“请第二位管理员也在自己的电脑上完成确认”。内核 `backup.status.firm_root = { held, packaged_at }`；导出带律所根的恢复包时记本机审计 `recovery.firm_root_packaged`（摘要绑定根公钥，不上传；旧版本生成过的按最近一次恢复包算）。个人工作室不提示。不改密钥逻辑 | `lib/firm-root.ts`、`components/FirmRootBackup.tsx`、`RecoveryBackup.tsx`、内核 `index.ts` |
| M3 / P7 续期卡 | 每天最多自动弹一次（本机日期，localStorage `kwl.relay.renew-prompted@档案`，已登记 residency）；卡里不再重复“到期暂停同步”那一句；侧栏成员侧标题去掉“本所”（一行） | `ShareRelayRow.tsx`、`lib/team-matters.ts`、`lib/user-card.ts` |
| M5 试用口径 | 试用期“套餐与用量”套餐卡写“试用额度：…”——云端说明里有“审合同…单 / 问答…次”时以云端为准，缺省“约 2～3 单审合同（含修订稿），问答可用数百次” | `lib/personal-usage.ts`、`PersonalUsage.tsx` |
| P18 无 AI 额度 | 无额度工作空间：三格（剩余 / 重置 / 节奏）换成一张“这个工作空间没有 AI 额度 · 要用 AI 请购买套餐或联系中软”；不写“受律所共用额度限制”；不显示 5 小时、每日用量、可用模型；0% 不用红色 | `PersonalUsage.tsx`、`styles-usage.css` |
| M6 复核小修 | ① 不能签发的人（只看、一起办）不显示“我已实质复核”与占位 / 缺读勾选；只看成员不显示“作为底稿继续修改”（A·P3-1）。② “被退回”：内核 `pending.list.returned`、事项待办新 `returned` 项；首页“方承泽退回了 1 份 · 去看意见 →”，事项概览“方承泽退回了 1 份：…”；被退回的不再同时算进“复核 n 份草稿”（A·P3-2）；首页“1 份草稿待你复核 · 去复核 →”（P13-1）。③ 系统通知：内核同步收下同事的复核记录后对比上次，新出现“交给我复核 / 我提交的被退回”时广播 `review.notice {kind,count,from_name,artifact_version_id}`（启动时记下已有的、不补发；姓名与首页同一来源）；主进程 `electron/review-notify.cjs` 核格式后经现有 Notification 通道发“周时雨请你复核 1 份成果 / 方承泽退回了 1 份成果”，点开打开那份成果；设置 → 通用 → 通知新开关（内核 `notify_prefs`，迁移 0092，只在本机）。④ P11：页头主按钮旁“交给 [谁] ▾”；“交给自己复核”→“自己复核签发”；核对清单去掉 `（见 references/*.md）`；已签发 / 已发出后改写“签发时已知悉：…（签发人）” | 内核 `services/review-notices.ts`、`matter-todos.ts`、`api/index.ts`；`Review.tsx`、`Home.tsx`、`lib/review-flow.ts`、`lib/todos.ts`、`main.cjs`、`dev/bridge.ts`、`App.tsx`、`Connections.tsx` |
| M7 / P6 移出确认框 | 交接计数为 0 且 24 小时内上报 → 不要求勾选；上报超过一天、没上报过、旧云端照旧勾选；计数 > 0 勾“放弃交接”。后果压成三条（他会怎样 / 团队资料 / 去处），断网与已复制走的细节折叠；知道交接状态时不再写“移出前请先交接好”；工作室带不带试用按这个人写（成员行 `exit_studio_trial`，云端还没给时写“带不带试用额度看他以前领没领过试用”）。QB-10：无额度工作空间问答被拒写“没有 AI 额度：要用 AI 请购买套餐或联系中软” | `lib/team-admin.ts`、`TeamAdmin.tsx`、内核 `qa-chat.ts` |
| P3 转让待续 | 对方已离开团队（签名离开名单或名单不在用）→ `transfer_pending.departed`，块改为“苏若溪已离开团队，这次交接没有完成；你仍是负责人。[改交给…] [撤销这次交接]”；平时也能“撤销交接”（新内核方法 `matters.owner_transfer_cancel`：只记本机审计、收起待续，不改同事名单，回执如实说对方仍是负责人怎么改回）；交入方写“负责人 · 交接中”，已离开的负责人写“负责人 · 已离开团队”；信息色、文字左按钮右 | 内核 `api/index.ts`；`TeamMatter.tsx`、`lib/team-matters.ts` |
| P14 删除回执 | 内核：没开律所共享文件夹时“律所共享文件夹”写“不涉及”、恢复托管只剩本机那份（已删）；律师端：正文“这台电脑上删除的内容无法恢复”；“删除清单”换白话（去掉 G1、F9、密钥包裹、令牌化、Agent、同步段等；“律所”写“本所”），保存的删除证明仍是签名原话 | `matter-lifecycle.ts`；`lib/deletion-receipt.ts`、`MatterLifecycle.tsx` |
| P8 客户栏 | 占位只留“委托人”，处理方式写在栏下（随“怎么处理”切换），1440 / 960 都不截断 | `lib/labels.ts`、`NewMatter.tsx` |

## 测试

- 律师端：`node --test apps/desktop/test/*.test.ts` 全过（约 1,012 个；新增 `b74-fx9-ui.test.ts` 11 个，改了 8 个旧用例的说法断言）。
- 内核：b74-* 全部 + recovery / device-recovery / review* / backup-* / privacy-residency / reminders* / qa 相关（b46、b47、b52、b66、cp-self-revoke）共 205 个全过；新增 `b74-fx9-kernel.test.ts`，并在 `b74-review-signoff`（通知、被退回、关通知）、`b74-owner-transfer`（撤销交接）、`b74-relay-delete`（共享文件夹不涉及）里补了断言。
- `tsc -b tsconfig.check.json` 与 `apps/desktop tsc --noEmit` 干净。

## 真实界面（本机真实栈 18751；律师端 5911/7911 甲、5912/7912 乙；截图 `evidence/fx9/`，1440 亮 / 暗，P8 另有 960）

- M2：甲自助注册 → 升级团队 → 首页弹“请备份律所根”（`m2-firm-root-card`）；团队页“律所根未备份”（`m2-team-firm-root-unbacked`）；点卡上“导出整机恢复包…”直接到备份页、生成恢复包、恢复码只显示一次（`m2-export-from-card-light`）；回团队页“律所根已于 12 月 1 日 01:37 备份”、卡不再弹（`m2-team-firm-root-backed`）；乙升为管理员后出现第二位管理员提示（`m2-team-firm-root-second-admin-light`）。
- M6：甲生成告知函交给乙 → 乙同步后开发桥日志 `review.notice：有 1 份成果等你复核`，首页“1 份草稿待你复核 · 去复核 →”（`m6-home-review-waiting-yi`）；乙带意见退回 → 甲开发桥 `review.notice：苏若溪退回了 1 份成果`，首页“苏若溪退回了 1 份 · 去看意见 →”（`m6-home-returned-jia`）、事项概览待办（`m6-matter-returned-todo-jia`）；复核页“交给 [你] ▾ 自己复核签发”在页头（`m6-review-assignee-by-button-jia`）；乙只看事项的复核页没有勾选与“作为底稿继续修改”（`m6-review-viewer-yi`）；设置开关（`m6-settings-notify-switch`）。
- **系统通知本身**：开发形态没有 Electron 主进程，只能看到开发桥日志的正文；主进程这一段（`review-notify.cjs` 正文、白名单转发、点击打开）由用例覆盖，**弹窗只在 Electron / 安装包里可验，本次未在安装包上实拍**。
- M7：乙电脑 8 分钟前上报 0/0 → 移出确认框三条短句、无勾选、按钮可点（`m7-remove-dialog-fresh-zero`）；工作室一句是“看他以前领没领过试用”（云端成员行还没给 `exit_studio_trial`，FX10 补上后自动按人写）；确认移出成功（`m7-removed-ok-light`）。QB-10：甲退出团队落到“无 AI 额度”工作室，问答被拒“没有 AI 额度：要用 AI 请购买套餐或联系中软”（`qb10-chat-no-ai-light`）。
- P3：甲把负责人交给乙停在等同步 → “继续交接 / 撤销交接”、乙一行“负责人 · 交接中”（`p3-transfer-pending-jia`）；移出乙后 → “苏若溪已离开团队，这次交接没有完成；你仍是负责人。改交给… 撤销这次交接”、乙一行“负责人 · 已离开团队”（`p3-transfer-void-departed-jia`）；点撤销 → 如实回执（`p3-transfer-cancelled-jia-light`）。
- P14：甲删除团队事项 → 正文表没有“律所共享文件夹 待删除”、写“本所的恢复托管 已删除”“这台电脑上删除的内容无法恢复”（`p14-delete-receipt-owner`）；删除清单白话（`p14-delete-receipt-owner-list`）。
- M5 / P18：乙被移出后进带试用的工作室，套餐卡“试用额度 · 审合同（含修订稿）约 3 单，问答可用数百次”（本机栈目录说明是“约 3 单”，按云端为准）（`m5-usage-trial-capacity`）；甲无额度工作室用量页（`p18-usage-no-ai`）。
- P8：新建事项客户栏 1440 / 960（`p8-new-matter-client-hint`，含 `-960`），占位“委托人”不截断。
- P20：甲在团队事项发起任务停在“等你确认计划”，乙电脑任务页只读（顶部“这是韩启明在自己的电脑上发起的任务……取消、回答、重新运行都在韩启明的电脑上操作”，没有取消 / 确认 / 重新运行按钮）（`p20-colleague-run-readonly-yi`）。顺带观察（不在本单范围，FX4 一侧）：乙电脑上这个任务的状态胶囊与侧栏写“等你确认 / 等待你确认”，对同事电脑应写“等韩启明确认”。

## 没做 / 待办

- M3 续期卡没有实拍（需要 7 天内到期的规则；纯函数与接线有用例）。
- P4-2 成员计数、P9 出处占位、P16、P21、P22 不在本单。
- 云端成员行 `exit_studio_trial`（按人写带不带试用）要 FX10 在 `/v1/firm/members` 补字段；律师端已接好。
- 演示栈数据：`~/kwl-b74-work/tools/fx9/{jia,yi}`（甲已退团进无额度工作室；“韩启明律师团队”现由乙管理）。律师端已停。

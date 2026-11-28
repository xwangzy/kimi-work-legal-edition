# 16 Windows 实机 + 线上云端：团队共享两机验收方案（第 74 批 V48，D6）

> 2026-11-28。验收工程师 D6；worktree `b74-d6`，分支 `claude/b74-d6`（基于 `b4bdfb8f`）。本文件只写方案与本机自测；**真实运行由协调方在拿到用户手机号与验证码后发起**，本文不触发任何 GitHub Actions、不连线上做写操作。
> 脚本：Windows 驱动 `platform/desktop-repo/template/scripts/e2e/ui.mjs`（新增 `team-*` 阶段）、工作流 `…/template/.github/workflows/windows-e2e.yml`（新增 4 个输入、9 个团队步骤）、Mac 对侧 `…/template/scripts/e2e/mac-peer.mjs`、任务卡 `…/scripts/e2e/cards/team-demand-T1.json`、材料 `…/scripts/e2e/fixtures/T1/`。
> 本机对跑证据：`evidence/win-live-dryrun/`（`mac/` 负责人一侧、`win/` 模拟 Windows 一侧）。

## §0 结论先行

1. **1.8.0 上能跑最小集**：团队共享基本链路（升级为团队、邀请、凭码加入、申请接收与核对确认、开通同事之间同步、建团队事项、加人与角色、令牌同步 D-326、复核签发 D-327、共享依据 D-324、成员加材料回到负责人）全部是客户端能力或 1.7.0 / 1.8.0 已有的云端接口；1.9.0 才有的四项（`departed_members`、`member_handover`、`team_exit_studio`、中继接手 / 删除）按 `features` 降级，**不在最小集里**。线上 `/v1/meta` 11-28 只读核对见 §1。
2. **用户要转交 2 条短信验证码**：① Mac 新注册（第二个手机号）——开始时在 Mac 终端里输入；② Windows 验证码登录（136****3895）——发起运行后约 25～45 分钟（构建 + 安装之后）作为预发布附件 `sms-<运行编号>.txt` 上传。**12 位核对码不用人转交**：Windows 把它作为预发布附件 `team-check-<运行编号>.txt` 上传，Mac 脚本读取后在界面里逐位核对确认（内核比对）。团队邀请码是 Mac 生成后填进工作流输入 `team_invite_code`，不是短信。
3. **本机对跑全部通过**（本机演练栈 + 两台开发形态 5831/7831、5832/7832，真实模型跑律师函 725 秒）：同事电脑预览两位当事人都是真名、无代号，“等你复核”→ 签发 → 负责人 9 秒内看到已签发，同事加的材料 2 秒内回到负责人；详见 §6。发现产品问题 3 条（§6.1：事实卡不同步致签发人看不到“未确认”标记、同事电脑上客户授权记录人显示编号、确认电脑结果句与“已开通”矛盾）。
4. **清理**：测试事项在 Mac 上“结案 → 提前删除”即删本机副本；**1.8.0 中继没有删除接口**，0.13.0 会把“删中软上的加密副本”排队重试（回执写“待处理（会重试）”），中继升到 1.9.0 后由这台 Mac 自动补删；等不及可由运营“按事项重置”删掉加密块（登记元数据保留）。团队与账号建议保留到 1.9.0 复验（§5）。

## §1 1.8.0 上的判断与依据

线上只读核对（11-28，`GET https://legal.matetrip.cn:8443/v1/meta`）：`api kwl-cp/2`、注册 `open`（要手机号、短信可用、验证码登录开）、`min_client_version 0.4.0`；`features` = `sms_send, phone_register, phone_reset, registration_invites, phone_login, phone_bind, account_switch, device_limit_unbind, device_name, usage_request_ids, device_signout, device_auto_enroll, workspaces, team_invites, team_member_auto_enroll, device_share_confirm, onboarding_state, catalog_epoch, team_roster`（**没有** `member_handover`、`team_exit_studio`、`departed_members`）；中继 `https://legal.matetrip.cn:8446/readyz` 200。

| 环节 | 在哪实现 | 0.13.0 连 1.8.0 | 依据 |
|---|---|---|---|
| 升级为团队、团队邀请、凭码加入、成员新电脑自动登记 | 控制面 1.7.0（`workspaces`、`team_invites`、`team_member_auto_enroll`） | 可用 | features 有；试用团队席位按 `team_trial_seats`（缺省 3），成员电脑登记时有空席位即自动分配 |
| 申请接收团队共享事项、管理员核对确认 | 控制面 1.7.0 `device_share_confirm` + 内核换律所根证书 | 可用 | features 有 |
| 同事名单、开通同事之间同步（D-309）、中继 | 控制面 1.8.0 `team_roster` + 律所规则 + 中继 8446 | 可用 | features 有；01 方案表头记 11-28 已核 |
| 建团队事项、加人、角色（含“一起办 · 可签发”） | 内核成员链（设备签名事件，随加密段同步） | 可用 | 中继只见密文；impl-D5b §1 |
| D-326 令牌钥匙 / 令牌表 / 当事人词典随段同步 | 内核 `matter-token-sync.ts` + `sync-engine.ts` | 可用 | 段内表，中继不解析；impl-D5a 用例含真实中继 |
| D-327 复核与签发事件、成果状态推算 | 内核 `review-flow.ts`（迁移 0080） | 可用 | 同上；impl-D5b §1 |
| D-324 共享依据 | 内核 `share-basis.ts`（迁移 0082，“总是附带的行”） | 可用 | impl-D7 §一 |
| D-323 AI 清单回到与“只有我”相同 | 客户端 | 可用 | 不碰云端 |
| D-319 到期提醒 | 客户端读本所规则的有效期 | 可用 | 开通后状态行“已开通 · 12 月 28 日前有效”（本机对跑） |
| D-313 已离开名单、D-325 锁定与清除 | 控制面 1.9.0 `departed_members` | **降级**：没有签名名单 → 不收紧也不放宽，放宽类（移出已离开负责人、接手）一律不可用 | 09 §10、impl-D1a C1～C3 |
| D-316 交接计数上报 | 1.9.0 `member_handover` | **降级**：不上报（`not_supported`），移出确认框如实写“不知道他还有没有未交接的事项” | impl-D1b |
| D-317 离所个人工作室 | 1.9.0 `team_exit_studio` | **降级**：退出 / 移出按旧口径说明 | impl-D1b |
| D-315 中继接手、D-320 中继删除 | 中继 1.9.0 | **降级**：接手 404 → “服务还没升级”；删除 404 → 排队重试，回执“待处理（会重试）” | 09 §10 第 10 行、impl-D1a C4 |

**判断成立**，但有两点要写明：(1) 本机对跑用的是本批分支起的演练栈（1.9.0 功能全开），**1.8.0 特有的降级路径没有在本机跑**——由 D1a / D1b / FX2 / SR 的“真旧代码”兼容用例覆盖；最小集不经过这些路径。(2) 线上 1.8.0 若在验收期间升级到 1.9.0，最小集照常（新字段旧端忽略、新接口只在 features 有时才用），只是清理时中继删除会立即成功。

## §2 角色、账号、设备与前置

| | Mac（团队负责人 / 管理员，持律所根） | Windows（成员） |
|---|---|---|
| 形态 | **打包的 0.13.0 DMG**，以 `--remote-debugging-port` 启动、独立用户数据目录（`mac-peer.mjs launch --app`）。打包后的熔断关的是 Node 调试参数（`EnableNodeCliInspectArguments`），Chromium 的远程调试端口照常可用（Windows 实机一直这样驱动；本机 0.12.0 安装包 `npx @electron/fuses read` 核过）。没有 0.13.0 DMG 时退回**开发形态 + 线上云端**：`launch --dev <release.json>`（地址与钉住值取同一份线上 release.json，去掉“正式包拒载开发内容公钥”一项），结论里写明 | GitHub Actions Windows 运行器上原生构建、静默安装 0.13.0，`entry=login-sms` |
| 账号 | 用户给的**第二个手机号新注册**（自助注册开试用工作室 → 升级为团队，团队名自定） | 已有账号 136****3895（“Windows验收律师”），新电脑验证码登录（个人账号换电脑免批准 D-292/293；撞“同时登录上限”时驱动按缺省预选点“退出所选电脑并继续”——只是让那台旧电脑退出登录） |
| 邀请名 | 邀请成员时姓名写 **Windows验收律师**（成员在团队里的显示名取邀请名） | — |
| 席位 | 试用团队缺省 3 席；成员电脑登记时自动分到；没分到时 Mac 在“设置 → 团队 → 成员 → ⋯ → 分配席位” | 加入后 3 分钟内取不到席位令牌记 `::warning::`（收不到团队共享事项、用不了 AI） |

工作流输入（`windows-e2e`，手动发起）：

| 输入 | 值 |
|---|---|
| `release_tag` / `release_json_sha256` / `content_bundle_sha256` | 本批 0.13.0 预发布（同以往） |
| `entry` | `login-sms` |
| `phone` | Windows 律师的手机号（作业里屏蔽） |
| `firm_code` | **留空**（个人账号换电脑不走入组批准） |
| `run_task` | `false`（真实任务在 Mac 上跑；省 30～60 分钟） |
| `relogin_sms` | `false`（不要第三条验证码） |
| `team_invite_code` | Mac 上 `team-invite.txt` 里的 16 位码（作业里屏蔽，带不带横线都屏蔽） |
| `team_matter_title` | 缺省 `沈嘉禾诉顾承志买卖合同货款纠纷（团队共享验收）`（与任务卡一致） |
| `expect_party_name` | 缺省 `顾承志、沈嘉禾`（材料里的两位自然人） |
| `team_wait_min` | 缺省 `60` |

## §3 两端逐步时序

“T+”以发起 Windows 运行为 0 点；构建与安装约 25～45 分钟（第 72 批实测）。

| # | 谁 | 做什么（阶段） | 等什么 | 用户 | 期望 | 证据 |
|---|---|---|---|---|---|---|
| M0 | Mac | `launch --app`（另一个终端保持运行） | — | — | 应用起来、调试端口通 | 终端里“安装包 … 版本 0.13.0” |
| M1 | Mac | `register`（新注册） | 短信 ① | **转交验证码 ①**（在 Mac 终端输入，不回显、只经用完即删的临时文件） | 进入个人工作室 | `01-注册第一步.png`、`02-注册后.png`、`state.json.register_timing` |
| M2 | Mac | `team-upgrade` | — | — | 已升级为团队「…」 | `M01`、`M02`；`team.steps.upgrade.workspace = {kind:"team", role:"admin"}` |
| M3 | Mac | `team-relay-enable` | — | — | “已开通 · 12 月 28 日前有效” | `M03a`、`M03`；`team.steps.relay_enable.state` |
| M4 | Mac | `team-invite`（姓名 Windows验收律师、角色律师） | — | **把 `team-invite.txt` 的码填进工作流输入并发起运行** | 16 位码写进 `team-invite.txt`（0600），截图里码换成圆点 | `M04a`、`M04` |
| W1 | Windows | 构建、安装、启动 | T+0～45′ | — | 同以往 | `00-*.png` |
| W2 | Windows | `login-sms` | 短信 ② | **转交验证码 ②**：`gh release upload <tag> sms-<运行编号>.txt` | 进入个人工作室（或同时登录上限页 → 退出最久没用的一台后进入） | `登录-验证码登录后.png`、`state.login_timing` |
| W3 | Windows | `diagnose expect-ok` | — | — | 各服务可达 | `diagnose-expect-ok.json` |
| W4 | Windows | `team-join` | — | — | 切到团队空间（kind team、role lawyer）、取得席位令牌 | `T01a`、`T01`；`team.steps.join.{click_to_team_ms, seat}` |
| W5 | Windows | `team-share-request` → 工作流上传 `team-check-<运行编号>.txt` | — | — | 显示 12 位核对码（截图里换成圆点），附件上传成功 | `T02`；`team.steps.share_request.state = "pending"` |
| M5 | Mac | `team-confirm-share`（`--repo <owner/repo> --tag <预发布> --run <运行编号>`，凭 `gh auth token` 读附件） | W5 的附件 | — | 电脑待确认里那一行填码、确认，“已确认 Windows验收律师 的电脑” | `M05a`、`M05`；`team.steps.confirm_share.result` |
| W6 | Windows | `team-share-await` | M5 | — | 本机证书换成律所根签的；团队共享一行“已可接收…同事之间同步：已开通” | `T03`；`team.steps.share_confirmed.{waited_ms, share_line}` |
| M6 | Mac | `team-matter-create`（团队共享 + 共享依据“委托合同 / 授权委托书约定由本所律师团队承办”+ 出处；勾 Windows验收律师；建好后改“一起办 · 可签发”；放《欠款确认书》） | — | — | 事项建成、角色 issuer、材料 1 份 | `M10`、`M11`、`M12`；`team.steps.matter_create` |
| M7 | Mac | `task`（律师函，真实模型，约 8～10 分钟） | — | — | succeeded（或 partial 照常继续） | `12-开始面板`、`12b-记录客户授权`、`15-任务完成`、`run-view.txt` |
| W7 | Windows | `team-await-matter` | M6 | — | 事项到达；本人角色 issuer | `T10`、`T11`；`team.steps.matter_received.{my_role, waited_ms}` |
| M8 | Mac | `team-submit-review`（复核页“交给谁复核”选 Windows验收律师 →“交给Windows验收律师复核”） | M7 | — | 成果状态 pending_review | `M20`、`M21`；`team.steps.submit_review.flow` |
| W8 | Windows | `team-verify` | M8 | — | 预览里两位当事人都是真名、没有〔…·XXXX〕；流程条“…提交 → 等你复核” | `T20`、`预览-团队-复核页-*.png`、`team-verify.json`（`names_found = names_expected`、`token_residue = 0`、`waiting_for_me = true`） |
| W9 | Windows | `team-sign`（引用逐条“我已知悉”，不够再“确认支持”；勾签发前各项人工核对；确认签发） | — | — | 状态 approved、签发人是本人 | `T21`、`T22`；`team.steps.sign.{status, approved_by, flow}` |
| W10 | Windows | `team-add-material`（补充材料 .txt） | — | — | 材料加密导入 | `T30`；`team.steps.add_material.filename` |
| W11 | Windows | `team-shots win` | — | — | 团队页、事项成员、复核页（浅 / 深） | `T90～T92-win-*` |
| M9 | Mac | `team-await-signed` | W9 | — | 成果状态 approved、签发人 Windows验收律师；流程条“你提交 → Windows验收律师复核 → … 签发” | `M30`；`team.steps.signed_seen` |
| M10 | Mac | `team-await-material` | W10 | — | 材料列表里出现那份补充材料 | `M31`；`team.steps.material_seen.filename` |
| M11 | Mac | `team-shots mac`、`gallery mac` | — | — | 团队页 / 成员表 / 事项成员 / 复核页，深浅 | `T90～T92-mac-*`、`Gmac-*` |
| W12 | Windows | `gallery 100 / 125 / 150`（含团队页、事项成员、深色）→ 问答 → 断网 → 卸载 | — | — | 同第 72、74 批；团队页不再“跳过” | `G100-团队-浅` 等、`gallery-*.json.team` |
| W13 | Windows | `team-report` → 作业结论 | — | — | 7 个必选步骤（join、share_request、share_confirmed、matter_received、verify_names、sign、add_material）全过；否则作业最后一步标红（EXE 照常回传） | `team-report.json` |

Mac 一侧一条命令按顺序跑（M1～M11）：`node scripts/e2e/mac-peer.mjs run --repo <owner/repo> --tag <预发布> --run <运行编号>`；M4 之后脚本停在 M5 等附件（最多 `--wait-min` 分钟，缺省 60）。不知道运行编号时 `--run` 可省，读最新一份 `team-check-*.txt`。

## §4 失败判定与处置

团队步骤在工作流里都是 `continue-on-error`，失败时 `state.json` 的 `team.steps.<步>` 记 `ok:false` 与一句可读原因，另截“失败-团队-<步>.png”；后面不依赖它的步骤照常跑（签发与加材料只依赖“事项已到达”）。

| 步骤 | 典型失败与原因句 | 处置 |
|---|---|---|
| W4 加入 | “邀请码不正确或已失效”（码用过 / 过期 / 输错）；“团队把成员新电脑设成了须管理员确认” | Mac 重新邀请（旧码在“邀请”里撤回），重发运行；或改回“直接登录” |
| W4 席位 | `seat:false`（`::warning::`） | Mac“成员 → ⋯ → 分配席位”，W5 之后照常 |
| W5 申请 | “云端或内核没有这一步”（线上不是 1.7.0+）；附件上传失败（`gh release upload` 非 0） | 前者停验收；后者看令牌权限（`contents: write`），在 Mac 用 `--check-relay file:` 手工给码 |
| M5 确认 | “号码不一致，请让对方重念一遍”（附件读错 / 申请被撤回重申）；60 分钟没等到附件 | 核对运行编号；Windows 侧点“重新申请”号码不变 |
| W6 等确认 | 被拒 / 过期；确认后同步不可用（`relay_blocked` 非空） | 前者重新申请；后者看 Mac 团队页“同事之间同步”是否已开通、本所规则是否过期 |
| W7 等事项 | 60 分钟没到 | Mac 侧看事项成员里有没有他；Windows“立即同步”（驱动每 90 秒点一次）；看 Windows `relay.status` 的 `pull_last_error` |
| W8 核真名 | 流程条不是“等你复核”（交给了别人 / 角色还没同步）；预览有代号（**D-326 回归，P0**）；少了某个名字 | 第一种看 Mac“交给谁复核”；后两种保存 `team-verify.json` 与 `T20`，记缺陷 |
| W9 签发 | “不能签发：引用核对不通过…”（模型引错法条，按设计不能签） / “签发按钮出现”超时（角色没同步） | 前者属任务质量，换一单重跑 M7～M8；后者看 Mac 事项成员里的角色 |
| W10 加材料 | “事项页上没有文件输入框”（只看角色 / 已结案） | 看角色 |
| M9 / M10 | 60 分钟没看到签发 / 材料 | 看 Windows 那两步是否通过；Mac“立即同步” |

## §5 清理

| 对象 | 能清到什么程度 | 怎么做 |
|---|---|---|
| 测试事项（Mac 本机） | 全部本机内容（材料副本、代号对照、成果、记录里的文件名与目标），留删除回执 | `node scripts/e2e/mac-peer.mjs cleanup`（结案 → 勾“保留期未届满，仍要提前删除”+ 原因 → 输入事项名 → 删除） |
| 中软上的加密副本（线上 1.8.0 中继） | **1.8.0 没有删除接口**：0.13.0 删除时请求中继删除得 404，排队重试、回执写“待处理（会重试）”；加密块与登记元数据（段号、事项编号、设备、大小、摘要，无内容）都还在 | ①等中继升到 1.9.0：**保留这台 Mac 的用户数据目录**，升级后打开一次应用即自动补删（墓碑 + 删块 + 压缩登记，D-320 / D-330 第 3 条“7 天软删除”）；②等不及：运营“按事项重置”（`DELETE /v1/relay/ops/tenants/<租户>/matters/<事项>`，权限 `relay.reset`、运营签名）删掉加密块，登记日志里该事项的段标为已删、元数据保留 |
| 测试事项（Windows 本机） | 运行器作业结束即销毁；卸载按设计保留数据目录，但虚机不复用 | 无需处理（1.8.0 下同事电脑看不到“负责人已删除”，那是 1.9.0 的墓碑能力） |
| 预发布附件 | `sms-<运行编号>.txt`、`team-check-<运行编号>.txt` | `gh release delete-asset <tag> sms-<运行编号>.txt -y`，同样删 `team-check-…`（公开仓库：附件任何人可下载） |
| 团队与成员关系 | 建议**保留**：1.9.0 上线后的离所交接复验（D-313～D-317）正需要“一个团队 + 一位成员 + 一件团队事项” | 要拆：Mac“设置 → 团队 → 成员 → ⋯ → 移出团队”（1.8.0：释放席位、停团队账号；他还有个人工作室，不受影响；不开离所工作室——那是 1.9.0） |
| Mac 账号 | 自助注册的试用账号；产品没有“注销账号”入口 | 保留（试用到期自然停用）；或请运营在控制台停用 |
| 设备记录 | 运行器那台“电脑”留在 Windows 账号与团队的设备表里，占“同时登录”名额 | 下次运行撞上限时驱动自动退出最久没用的一台；或用户在“设置 → 账号 → 电脑”里“让它退出登录” |
| 证据 | 截图里手机号、验证码、邀请码、核对码均遮盖；`state.json` 不记码 | 下载证据构件后放 `evidence/win-live-real/`，提交前 `grep -E '1[3-9][0-9]{9}'` 查一遍 |

## §6 本机对跑（11-28 19:15～19:46，北京时间）

**环境**：本机演练栈（控制面 18751、中继 18756、网关 18752 走真实模型、注册开放、短信演练——界面直接显示测试验证码）；两台开发形态，都由 `mac-peer.mjs launch --dev <stack/client.env>` 起：负责人 5831/7831（调试端口 9831，外壳平台 darwin）、模拟 Windows 5832/7832（9832，外壳平台 win32）。客户端代码为本分支基线 `b4bdfb8f`；演练栈由主检出起，代码较新（`ca294ed1`，含 FX1）。
**做法**：Mac 一侧用 `mac-peer.mjs run --role mac`；Windows 一侧用 `mac-peer.mjs run --role windows-sim`，按工作流里 Windows 的团队步骤顺序调同一组 `ui.mjs` 阶段；邀请码经 `--invite-file`、核对码经 `--check-out` / `--check-relay file:` 转交（代替工作流输入与预发布附件）。“Windows 律师”先在另一个数据目录注册（模拟线上已有账号），再换全新数据目录用 `login-sms` 进入（模拟运行器这台新电脑）。

**结果：两端全部步骤通过**（`mac/team-report.json`、`win/team-report.json`、`*/mac-peer-*.json`）。

| 步骤 | 结论 | 实测 |
|---|---|---|
| M1 注册 | 通过 | 点“注册并继续”到进入 0.9 秒 |
| M2～M4 升级 / 开通同步 / 邀请 | 通过 | 5 秒 / 4 秒 / 3 秒；开通后状态行“已开通 · 12 月 28 日前有效” |
| W2 验证码登录（新电脑） | 通过 | 点“登录”到进入 0.7 秒（个人账号换电脑免批准） |
| W4 凭码加入团队 | 通过 | 点“加入”到团队空间 7.8 秒；席位令牌已取得（`seat:true`） |
| W5 申请接收团队共享 | 通过 | 12 位码写文件；截图里码已遮盖 |
| M5 → W6 核对确认 → 换证 | 通过 | Mac 读码、填码、确认 6 秒；Windows 从申请到换证完成 54 秒 |
| M6 建团队事项（共享依据、一起办 · 可签发、材料） | 通过 | 47 秒（含等“团队共享”可选与名单） |
| W7 事项到达 | 通过 | 建成后约 9 秒到达；角色 issuer |
| M7 真实任务（律师函） | 通过 | K3 真实运行 725 秒，succeeded，7 份成果（律师函.docx、依据与发送前核对、金额测算等） |
| M8 → W8 交给复核 → 核真名 | 通过 | 交出后 16 秒到 Windows：预览框架里两位当事人都是真名（`names_found 2/2`、`token_residue 0`、文字取自预览框架本身），流程条“Mac验收负责人提交 → 等你复核 → 签发”（`win/team-verify.json`、`T20`） |
| W9 签发 | 通过 | 3 处引用逐条“我已知悉”、勾“9 处待补占位已知悉”等，签发 11 秒；本机 approved |
| M9 看到已签发 | 通过 | 9 秒后 Mac“你提交 → Windows验收律师复核 → Windows验收律师签发” |
| W10 → M10 加材料回到负责人 | 通过 | Windows 加完 2 秒后 Mac 材料列表出现 |
| 团队相关页截图、gallery | 通过 | 两端团队页（浅 / 深）、成员表（管理员）、事项成员、复核页；gallery 团队页不再“跳过” |
| 清理（Mac 删除测试事项） | 本机删除通过 | 回执“这台电脑 已删除 / 中软上的加密副本 联网后自动删除”；之后 `remote_delete_pending` 一直是 1——**环境差异**：客户端是 FX1 之前的基线，演练栈中继已要求负责人签名的删除声明（D-330），中继不收，按设计排队重试。线上 1.8.0 同样是“排队重试”（没有删除接口），见 §5 |

**本机没覆盖**：打包的 DMG（本机只有 0.12.0 安装包，0.13.0 DMG 还没出；`launch --app` 只核对了熔断与参数，没有对跑）；真实 Windows（字体、DPI、文件对话框——团队步骤不涉及系统对话框）；线上 1.8.0 的降级路径（§1）；预发布附件转交（工作流里那一步是 `gh release upload`，`mac-peer` 读附件走 GitHub API，两者都没在本机连 GitHub 跑）。模拟 Windows 的 gallery 报“基线与 macOS 不一致 6 组”，是 Mac 上的 Chromium 没有 Segoe 度量面所致，**只属模拟环境**，不作结论。

**驱动本身在对跑中修掉的**（已在本提交里）：注册不认“刚发过验证码，请 N 秒后再获取”（原来等满 30 秒才报超时）；新建事项“谁能看到”第二项现名“团队共享”；自绘下拉贴着页面底部时点选项一直“不稳定”（改用键盘选）；事项成员截图早于角色同步（等到“一起办 · 可签发”再截）；截图里的团队邀请码与核对码由模糊改为圆点占位（模糊仍能认出几位）。

## §6.1 发现的产品问题（不改产品源码，交协调方）

| # | 级别 | 现象 | 证据 |
|---|---|---|---|
| 1 | P1（A8 #11 已知缺口，本次实测其后果） | 事实卡（`matter_facts`）不随团队事项同步：负责人电脑上律师函预览里 6 处日期带“未确认”标记（AI 提出、律师未确认的事实），**签发人（同事）电脑上的同一份预览一个标记都没有**，`artifacts.citations.facts` 6 对 0，事实页为空——D-327 让同事签发之后，复核签发的人看不到“这些事实还没确认” | `mac/T92-mac-复核页-浅.png` 对 `win/T20-等你复核-预览.png` |
| 2 | P2 | 同事电脑上“客户授权”的记录人显示成编号片段：复核页右栏“客户授权：委托代理合同（验收用虚构案例）第 9 条 · 11 月 28 日 **u00d9f7** 记录”，负责人电脑上是“Mac验收负责人记录”。与 D7 修过的“共享依据记录人显示 d5aa”同类（同事电脑本机用户行只有编号式名字），授权这一处没改 | `win/T20`、`mac/T92` |
| 3 | P2（说法，根因未定位） | 管理员在“电脑待确认”确认成员电脑后的结果句写“……；所内开通同事之间同步后，它即可收到团队共享事项”，而同一页“团队策略 · 同事之间同步”是“已开通 · 12 月 28 日前有效”（开通约 4.5 分钟后）。“电脑待确认”只在挂载时取一次 `relay.status` 判定是否已开通；疑似开通后到规则在本机生效前 `relay.status` 不是“可用”，两处口径不一致 | `mac/M05-已确认成员电脑.png` |

## §7 用法速查

```sh
cd platform/desktop-repo/template          # 导出的桌面仓库里是仓库根
export PW_CORE=<装了 playwright-core 1.63.0 的目录>
# Mac：起应用（另一个终端）
node scripts/e2e/mac-peer.mjs launch --app /Applications/KimiWorkLegal.app --cdp 9333 --profile ~/kwl-e2e-mac-profile
#   没有 0.13.0 DMG：node scripts/e2e/mac-peer.mjs launch --dev <线上 release.json> --cdp 9333 --data ~/kwl-e2e-mac-dev
# Mac：注册 → 升级 → 开通同步 → 邀请（停在这里发起 Windows 运行）
KWL_TEAM_NAME="某某律师团队" node scripts/e2e/mac-peer.mjs run --cdp 9333 --out e2e-mac --to team-invite
# 发起 windows-e2e（协调方）：entry=login-sms、run_task=false、team_invite_code=<e2e-mac/team-invite.txt>，其余见 §2
# Mac：从确认电脑开始一直跑到截图（读 Windows 上传的核对码附件）
KWL_TEAM_NAME="某某律师团队" node scripts/e2e/mac-peer.mjs run --cdp 9333 --out e2e-mac --from team-confirm-share --repo <owner/repo> --tag <预发布> --run <运行编号>
# 验收后：删测试事项（中软副本按 §5）
node scripts/e2e/mac-peer.mjs cleanup --cdp 9333 --out e2e-mac
```

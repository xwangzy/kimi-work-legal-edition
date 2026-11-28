# impl-D1b 进度（第 74 批 V48，工作线乙：负责人转让、离所交接如实、交接状态、离所者个人工作室）

- 开发人：D1b；worktree `.claude/worktrees/b74-d1b`，分支 `claude/b74-d1b`（自 `ca228e6a`）
- 范围：A6 缺口 K-2、K-8、C-3、C-4、U-1、U-4、U-5、U-6；决策 D-314、D-316、D-317
- 不碰：`member-log.ts` 包钥逻辑、`requireRelayController`、`relay-api` control 接口、`governance.ts`、`recovery-package.ts`（D1a）；`Sidebar.tsx`、`relay-text.ts`、`matter-lifecycle.ts`、TeamAdmin 名额横幅区（D2）；`TeamMatter.tsx` 负责人行的移出按钮（D1a）

## 1. D-314 负责人转让（K-2、U-1）

**改了什么**
- 内核新方法 `matters.owner_transfer {matter_id, to_user, my_role_after: "editor"|"viewer"}`（`packages/kernel/src/api/index.ts`，紧接 `matters.relay_handoff`）：
  - ① 门禁：团队共享、进行中、有成员链；对方是本事项在册成员（`not_matter_member`）、同事名单里在用（账号工作空间；名单拒 → `member_not_in_team`“他已不在团队里”）、电脑能接收（`to_cannot_receive`）；无同步告警；不知道同步由谁管理（`?` / `~`）时按 `requireRelayController` 原句拒。
  - ② 对方链上还不是负责人 → 调 `matters.members.add {owner}`（门禁在那里再核一次）。
  - ③ 本人是中继控制成员 → 调 `matters.relay_handoff`；`to_not_reader` → 返回 `state: "waiting_sync"`（本人仍是负责人、不降级），再调即从这里续做；`not_controller` / `sync_alert` / 连不上各回律师层原句（`detail.reason`）。
  - ④ 前三步都成：按链再核（对方是负责人、本人仍是负责人、控制权不在本人、控制成员已知）→ `addOrUpdateMember(本人, my_role_after)`（本人负责人设备签名的成员事件）。控制权仍在本人时一律不降级（`relay_controller_role_change`），`members.add` 里 4676 行那条保护原样保留。
  - 审计 `matter.owner_transfer` / `matter.owner_transfer_waiting`。
- `matters.relay_handoff` 的拒绝补 `detail.reason`（`sync_alert` / `not_controller` / `relay_unavailable`），消息不变。
- `members.offboard_handoff` 改为调用 `owner_transfer`（`my_role_after` 缺省 editor，可传 viewer）；名单拒按真实原因说“已不在团队里”，其余错误原样（不再一律包成“同步暂时有异常”）；可接手判定改用 `canReceiveOf`（含墓碑）。
- 律师端：`api.ts` `matterMembers.transferOwner`；`lib/team-matters.ts` 纯函数 `canTransferOwner / transferCandidates / transferEmptyText / transferLines / transferResult / transferErrorText / TRANSFER_ROLE_OPTIONS`；`components/TeamMatter.tsx` 事项成员页右上“⋯ → 把负责人交给…”（`MembersMoreMenu`）+ `TransferOwnerDialog`（选在用且能接收的同事、交出后是“一起办 / 只看” → 第二步写清后果、默认焦点在“返回” → 等对方同步时弹窗留“继续”）；`styles-team-matters.css` 四条样式。负责人行的移出按钮未改。

**用例**
- `packages/kernel/test/b74-owner-transfer.test.ts`（旧律所体系，真实控制面 + 中继）：门禁五项；对方没同步过 → `waiting_sync`、本人仍负责人、控制权不动、再点不重复设；对方同步后续做 → 交出控制权、本人降为只看；链上三条事件作者都是本人、管理员不出现；交出后本人不能再转让 / 改同事 / 写；接手的同事能加人；交给已是负责人的同事且本人不管同步 → 只降级；结案拒。
- `apps/desktop/test/b74-owner-transfer-ui.test.ts`：入口条件、候选、两步确认文案、结果与拒绝原因（名单拒、旧内核）、接线。
- 回归：`b73-team-matters`、`member-offboarding`、`offboarding-archive`（内核）；`b73-team-matters-ui`、`lawyer-copy`（客户端）全过。

**提交**：`a0b1b58d`。

**未完成与风险**
- 界面没在真实栈里截图（要两位成员 + 中继的团队环境）；只有静态接线与纯函数用例。
- 本人不是控制成员、对方也还不是负责人时，② 会被 `members.add` 的 `requireRelayController` 拦下（“请他来加人或移出”）——与现状一致，未放宽。

## 2. U-6 离所交接清单如实

**改了什么**
- 内核 `members.offboarding` 改为异步：先取同事名单（`rosterForView`：账号工作空间里两分钟内取过的直接用、取不到用本机缓存；旧律所体系 / 没有名单 → 不按名单筛）。
- `offboardingItem(m, id, roster)`：可接手的同事与“另有负责人”都排除名单 status ≠ active（含不在名单上）的人；电脑判定由 `hasActiveDevice` 改为 `canReceiveOf`（在用且未墓碑）；姓名优先取名单。名单只用来收紧，不放宽任何权限。
- `members.offboard_handoff` 返回的 `item` 同样按名单算；名单拒 → `member_not_in_team`“X已不在团队里：不能交给他，请选另一位同事”（第 1 项已改，不再包成“同步暂时有异常”）。
- 律师端 `components/Offboarding.tsx`：错误一律经 `transferErrorText`（真实原因、律师层用语）；交接完成（state = done）后本人已不是负责人、行从清单消失 → 本次交接过的列在清单下面（`lib/offboarding.ts` `handedLine`：“✓「标题」：结果原句”）。`api.ts` `offboardHandoff` 类型补 `state` / `my_role`。

**用例**
- `packages/kernel/test/b74-owner-transfer.test.ts` 第三条（账号体系，真实控制面 + 账号签发钥，甲的电脑经管理员核对确认为律所根）：甲在用时可接手、账号体系转让照常；甲被移出团队后 m2 由 needs_owner 变 needs_archive（不列甲）、m3 由“另有负责人 ok”变 needs_archive；转让与离所交接都回 `member_not_in_team`（reason removed），原句“甲律师已不在团队里（已离开团队）”。
- `apps/desktop/test/b74-handover-ui.test.ts`（U-6 一条）。
- 回归：`member-offboarding`、`offboarding-archive`、`qa-stream`（内核）；`offboarding-lib`（客户端）。

**提交**：`3957ddfb`。

**未完成与风险**
- 与 D1a 的 K-1（签名的“已离开”信号）可能都改 `offboardingItem`：这里只加了名单筛选与 `roster` 参数，合并时以签名信号或名单任一为“已离开”即可。

## 3. D-316 交接状态（K-8、C-3、U-4 前半）

**改了什么**
- 控制面（`services/control-plane/src/server.ts`、`accounts.ts`）：
  - `/v1/meta.features` 加 `member_handover`。
  - 新接口 `POST /v1/me/offboarding`：本人会话 + 这台电脑的设备签名（与 `/v1/team/roster` 同一口径；网页会话、别人的电脑、缺签名都拒）；个人空间 403 `team_only`；请求体只收 `{sole_owner_matters, controller_matters}`（0～100000 整数，多带任何字段即 400 `handover_invalid`）；只存账号上的 `handover {两个计数, reported_at}`（每人最近一次），不写审计。
  - `/v1/firm/members` 每行带 `handover`（没上报过为 null）。
  - `/v1/firm/members/<aid>/remove` 与运营代办移出：上报过且计数 > 0、请求没带 `waive_handover: true` → 409 `handover_pending`（带计数）；带了 → 移出，`team.member_remove` 明细加 `handover_waived: 1`，另记一条 `team.handover_waived`（明细只有两个计数；审计明细至多 4 项，故分两条）；没上报过不拦、应答 `handover: null`。
  - 1.8.0 回滚：账号上多一个 `handover` 字段，旧代码读回原样带着、不用（状态读回本就宽松）。
- 出站闸门：`packages/egress-gate/src/cp-relay.ts` 放行 `^/v1/me/offboarding$`；`docs/privacy/egress-paths.json` 与 `residency.json` 登记；运行记录事件 `KERNEL_HANDOVER_REPORT`（`packages/safe-log/src/events.ts`，只记结果与触发原因 / 原因代码）。
- 内核（`packages/kernel/src/api/index.ts`、`index.ts`）：
  - `handoverCounts`：进行中的团队共享事项里本人是负责人且没有别的在用负责人（名单在用、电脑能接收）的件数；本人是同步管理人（中继控制成员）的件数。示例、已删、已结案的不算。
  - `members.handover_report {reason?, force?}` → `reportHandover`：单飞；不是账号团队空间 / 旧云端（features 没有 `member_handover`）/ 没会话 / 电脑已停用不发；计数与上次发成的一样且不到 6 小时不发；两次实际发送至少隔 30 秒（变了的到点补发）；失败不抛、只记事件。
  - 触发：启动后 1 分钟、每 6 小时（`ZR_HANDOVER_REPORT_MS`，`off` 关掉自动）；`matters.create / update / close / reopen / purge / remove_local_copy / members.add / members.remove / relay_handoff / owner_transfer / sync_rebootstrap / members.offboard_handoff` 成功后 3 秒（统一在 `all` 上包一层，不改各方法）；中继收到同事改动后 30 秒。
  - `team.members.remove` 透传 `waive_handover`；`team.members.list` 加 `handover_supported`（云端有这项能力时为 true）。
- 律师端：`lib/team-admin.ts` `handoverLines`（旧云端不写；没上报过“不知道他还有没有没交接的事项（他的电脑没上报过）”；计数 > 0 写“他还是 n 个还在办的团队共享事项的唯一负责人，还管着 m 个事项的同事之间同步（他的电脑 某时 上报）”并要求勾选）、`handover_pending` 错误话；`components/TeamAdmin.tsx` 移出确认框顶部一段 + 勾选项换成“放弃交接：不等他交接就移出（记入本所操作记录）”，`team.remove(aid, waive)`；`styles-team.css` 两条；`lib/firm-usage.ts` 操作记录 `team.handover_waived` 一句。名额横幅区未动。

**用例**
- `services/control-plane/test/b74-handover-personal.test.ts` H1～H5（鉴权口径、只收两个计数、成员行、放弃交接与审计、没上报不拦、计数为 0 不要求、运营代办同一口径）。
- `packages/kernel/test/b74-owner-transfer.test.ts` 第三条扩充：乙上报 `{1,0}`、再报“没变”不发；甲在自己电脑上报 `{1,0}`；管理员成员行见计数且不含标题；不带放弃被拒 `handover_pending`、带了移出；甲离开后乙的计数变 2（m3 只剩乙）。
- `packages/egress-gate/test/cp-relay.test.ts` 新增一条（只放行这一条路径）；`apps/desktop/test/b74-handover-ui.test.ts` D-316 一条。
- 回归：控制面全部 263 条；内核 `b72-*`、`b73-team-matters`、`member-offboarding`；闸门全部；客户端 `b72-team-ui`、`b73-team-matters-ui`、`b71-console-ia`。

**提交**：`e83c5e05`。

**未完成与风险**
- 计数来自本人电脑：别的电脑（同一人的第二台）各自上报，云端只留最近一次；离线很久的人计数会旧（确认框写出上报时刻）。计数只是提示，不构成权限。
- 运营控制台网页没有显示这两个计数（只在律师端管理员的确认框里）。

## 3b. 10a F-1 注册页接受团队邀请码（协调方补充，P2）

**问题**：被邀请人在注册第②步“邀请码或开通码”里填管理员发的 16 位团队邀请码，“注册并继续”一直灰、不说原因（`lib/account.ts` 的校验只认 12 / 20 / 36 位）；内核 `account.register` 也只认这三种。

**改了什么**
- 内核 `services/onboarding.ts` `accountRegister`：码不是开通码 / 成员邀请码 / 注册邀请码时，按 `inviteCodeOf`（16 位字母数字，可小写、可不带连字符）认作团队邀请码 → 发云端现有的 `team_invite_code`（契约 V46 §3.3：主账号直接建在该团队），此时不带律所名称；都不是 → 就地 `validation`（`code_format`）“邀请码的位数不对：团队邀请码 16 位、注册邀请码 12 位、开通码 20 位、成员邀请码 36 位……”。
- 律师端 `lib/account.ts`：`registerCodeLengthOk` 加 16；新 `registerCodeHint(code, legacy)`：位数不对写“位数不对（现在 n 位）：团队邀请码 16 位、注册邀请码 12 位……”，团队邀请码写“这是团队邀请码：注册后直接加入邀请你的团队，不另建工作室”，旧云端按旧口径（20 / 36）。`pages/Activate.tsx` 注册表单码框下渲染这一句；16 位时不显示律所名称（原有 `codeLen <= 12` 判断）；`styles-auth.css` `.field-note`。“直接输入码”（兑换）照旧只认 20 / 36。

**用例**
- `packages/kernel/test/b74-invite-register.test.ts`（真实控制面）：位数不对就地拒绝；小写、不带连字符的团队邀请码注册 → 进入邀请人的团队、`workspaces.list` 只有这个团队、云端主账号 `created_via: team_invite` 建在该团队、律所名称没带去；管理员成员表里有他（姓名用邀请上的）。
- `apps/desktop/test/b74-register-team-code.test.ts`：位数、提示文案（含旧云端）、接线。
- 回归：`b62-registration-ui`、`b44-account-usage`、`b69-auth-ui`、`b71-auth-polish`、`b63-phone-login-ui`（客户端）；`onboarding*`、`b62-registration-account`（内核）。

**提交**：`40206b7c`。

**未完成与风险**
- 界面没有截图验证（注册页需要待激活的客户端）；旧云端（没有团队邀请的 1.6 及以前）上填 16 位码会照提示说位数不对。

## 4. D-317 离所者个人工作室（C-4、U-4 后半、U-5）

**改了什么**
- 控制面（`server.ts`、`accounts.ts`）：
  - `openExitStudio`：`removeMember`（管理员移出、运营代办移出、本人退出共用）里，这个人没有别的可用工作空间、且没被平台停用 → 新租户（`createTenant` 与自助注册同一套餐与试用口径：`trial_plan / trial_seats / trial_days`，`createdVia: "self"` 即个人空间，名称“<姓名>的工作室”）+ 指向他主账号的关联账号（`created_via: "team_exit"`，角色 admin，邮箱 / 手机号 / 密码仍在主账号上），主账号 `last_workspace` 指向它。律所根不在云端生成：他的电脑首次登录时 `needs_founder_setup`（新律所根）。不迁入任何团队事项、设备、席位、额度，不记原团队任何信息。
  - 审计：只在工作室自己的流水记 `workspace.exit_studio`（执行者是这个人在工作室的账号）；原团队流水与管理员的应答里都不出现（那是这个人在别处的信息）。
  - `/v1/teams/leave`：没有别的工作空间不再 409 `no_other_workspace`，开工作室并切过去（应答 = 进入工作室的登录应答）；平台停用的人照旧 409。
  - `/v1/meta.features` 加 `team_exit_studio`；运营控制台 `apps/console/domain.js` 的开通方式加 `team_exit` 一项。
  - 1.8.0 回滚（只回代码）：在草稿区用 `git archive e885a24f` 取出 1.8.0 控制面源码，读回新代码造的状态（含工作室与 `team_exit` 账号）→ 能启动；工作室账号密码登录进个人工作室（`needs_founder_setup`）；管理员成员列表照常（脚本与结果见本节“验证”）。
- 内核：`services/workspaces.ts` 账号元数据记 `other_workspaces`（登录 / me / 工作空间列表应答里除当前以外可用的个数，只是个数）；`account.status` 改为异步，被移出 / 退出时带 `other_workspaces` 与 `exit_studio`（/v1/meta）；`workspaces.list` 带 `exit_studio`，`team.members.list` 带 `exit_studio_supported`。`index.ts` `markAccountProblem`：设备签名请求对被移出的人回笼统的 `account_disabled`，已知 `session_team_removed / left` 时不再改回，先得到 `account_disabled` 时立刻问一次会话拿具体原因（原来重新登录页可能显示“账号已停用，请联系管理员启用”）。
- 律师端：
  - 重新登录页（`lib/account.ts` `reloginView(reason, team, ctx)` + `leaveWhere`；`pages/Relogin.tsx` 取 `account.status`）：还有别的工作空间 →“重新登录会进入你的其他工作空间”；原先只有这个团队、云端会开 →“已为你开好个人工作室，用原手机号登录即可（这台电脑会为它重新登记）”；旧云端 →“这是你唯一的工作空间，重新登录也进不去：请联系团队管理员重新启用你”；都不知道 → 不说“其他工作空间”。后半句一律“这台电脑上团队空间里的事项与成果仍加密留在本机”（团队档案原样留在本机）。
  - 移出确认框第 4 条（`lib/team-admin.ts` `removeLines(who, exitStudio)`）：新云端写“只在本团队的人，云端会为他开一个个人工作室（与本团队完全隔离…），他用原手机号就能登录”；旧云端写“只在本团队的人移出后登录不了”。管理员不知道他有没有别的工作空间，两种都说。
  - 离所交接提示（`lib/offboarding.ts` `leaveHow` / `offboardingSummary(r, how)`，`Offboarding.tsx`、`TeamSpace.tsx` 传 `how`）与退出团队（`TeamSpace.tsx` `LeaveTeam`、`lib/workspace.ts` `leaveLines(…, studio)`）：没有别的工作空间、云端会开工作室的非管理员成员现在有“退出团队…”入口，第 3 条写“退出后云端为你开一个个人工作室（试用套餐，与本团队完全隔离…）”；旧云端照旧“请管理员移出”。`no_other_workspace` 的话保留（只有旧云端会回，那时如实）。

**用例**
- `services/control-plane/test/b74-handover-personal.test.ts` S1～S5：features；凭团队邀请注册（带手机号）的人被移出 → 原密码、原手机号验证码都进工作室、原电脑“只填验证码”不在“账号已停用”被拒、原手机号不能再注册；工作室是新租户、个人空间、律所根待生成、没有设备与席位、套餐与席位同自助注册的试用口径；工作室里只有他自己、切不回团队、不能发团队邀请；原团队的设备记录不动、席位已释放、原团队电脑不进工作室；工作室流水记一条、原团队流水与管理员应答里没有；本人退出不再 409；有别的工作空间不另开、再移出不重复开。
- `services/control-plane/test/b72-workspaces-teams.test.ts`：原“丙不能退出（409 no_other_workspace）”按 D-317 改为“退出 → 个人工作室”；`b72-acceptance-q.test.ts` Q-5 人员行的工作空间按 D-317 多出个人工作室一项。
- `packages/kernel/test/b74-invite-register.test.ts` 第二条（真实控制面，端到端）：丙被移出 → 同步后 `account.status` 为 `session_team_removed`、`other_workspaces: 0`、`exit_studio: true`，再同步不改回“账号已停用”→ 原账号重新登录 → 新档案开通（`device_issuer: firm_root`、新租户、个人空间、试用席位）→ 团队空间里的事项不在工作室里、团队档案仍在本机。
- `apps/desktop/test/b74-handover-ui.test.ts` U-5 / U-4 两条；`b72-team-ui` 一条接线正则放宽为带第三个参数。
- 回归：控制面全部；内核 `b44/b47/b63/b64/b66/b68/b70/b71/b72-*`、`b73-team-matters`；客户端 `b64-window-auth`、`b68-account-profiles`、`b69-auth-ui`、`b71-auth-polish`、`offboarding-lib`、`b72-team-ui`；闸门、safe-log。

**验证（1.8.0 回滚）**：草稿区脚本 `rb/run.ts`：新代码 `make` → `{"remove":200,"studio":[200,"personal","辛律师的工作室"],"has_team_exit":true}`；1.8.0 代码 `check` 读回同一份状态 → `{"studio_login":[200,"personal","辛律师的工作室","needs_founder_setup"],"admin_members":[200,[["甲律师","active",false],["辛律师","disabled",false]]],"meta_features_has_exit":false}`。（回滚后 `/v1/teams/leave` 对只有一个工作空间的人回到 409，属预期。）

**提交**：`7cef4de0`。

**未完成与风险**
- 本批之前已被移出、至今登不进的人（没有工作室）不会自动补开：只在移出 / 退出那一刻开。需要时可由运营再“启用 → 移出”一次触发，或另做补开工具。
- 条件是“没有别的可用工作空间”，不限 `created_via: team_invite`：运营代建、在本团队之外没有工作空间的人被移出同样会有工作室（都是同一条路径上的人）。注册关闭（`registration: closed`）时也照开（D-317 未设例外）。
- 界面（重新登录页、移出确认框、退出团队）没有在真实客户端截图验证。

## 5. 回归与类型检查（收尾）

- `npx tsc -b tsconfig.check.json`（platform/）与 `apps/desktop` 的 `npx tsc --noEmit`：干净。
- 内核全部 286 个文件：1326 条，1325 过、1 败——`b41-fact-quote-label` 第二条读 `apps/desktop/kwl-testdocs/V14/...docx`（真实合同样本，本 worktree 没有这份测试文档，ENOENT），与本批改动无关。
- 其余 packages 与 services 全部：1373 条，1368 过、0 败（余为跳过）。
- 客户端全部 `apps/desktop/test`：755 / 755（收尾时修了一处 `styles-team.css` 的 `var()` 回退值，样式令牌门禁不许写回退）。

## 汇总：提交与新用例

| 项 | 提交 | 新用例 |
|---|---|---|
| 1 D-314 负责人转让 | `a0b1b58d` | 内核 `b74-owner-transfer`（一、二条）；客户端 `b74-owner-transfer-ui` |
| 2 U-6 离所交接清单如实 | `3957ddfb` | 内核 `b74-owner-transfer` 第三条；客户端 `b74-handover-ui` |
| 3 D-316 交接状态 | `e83c5e05` | 控制面 `b74-handover-personal` H1～H5；内核 `b74-owner-transfer` 第三条；闸门 `cp-relay` 一条；客户端 `b74-handover-ui` |
| 3b 10a F-1 注册页团队邀请码 | `40206b7c` | 内核 `b74-invite-register` 第一条；客户端 `b74-register-team-code` |
| 4 D-317 离所者个人工作室 | `7cef4de0` | 控制面 `b74-handover-personal` S1～S5；内核 `b74-invite-register` 第二条；客户端 `b74-handover-ui` |
| 收尾 | 见下 | — |

**与另两位开发人的边界**：没动 `member-log.ts` 包钥逻辑、`requireRelayController`、`relay-api`、`governance.ts`、`recovery-package.ts`、`Sidebar.tsx`、`relay-text.ts`、`matter-lifecycle.ts`、TeamAdmin 名额横幅区、`TeamMatter.tsx` 负责人行的移出按钮。可能与 D1a 合并时相邻的地方：`api/index.ts` 的 `matters.relay_handoff`（只给拒绝补了 `detail.reason`）与 `offboardingItem`（加了名单筛选与 `roster` 参数）。

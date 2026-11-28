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

**提交**：见下（第 3b 项）。

**未完成与风险**
- 界面没有截图验证（注册页需要待激活的客户端）；旧云端（没有团队邀请的 1.6 及以前）上填 16 位码会照提示说位数不对。

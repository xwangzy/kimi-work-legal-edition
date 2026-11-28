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

**提交**：见下（第 2 项）。

**未完成与风险**
- 与 D1a 的 K-1（签名的“已离开”信号）可能都改 `offboardingItem`：这里只加了名单筛选与 `roster` 参数，合并时以签名信号或名单任一为“已离开”即可。

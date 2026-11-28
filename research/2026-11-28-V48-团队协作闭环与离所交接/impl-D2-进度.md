# impl-D2 进度（第 74 批 V48，工作线乙，开发人 D2）

- worktree：`.claude/worktrees/b74-d2`，分支 `claude/b74-d2`（基于 `ca228e6a`）；不推送。
- 范围：A7 §6 的 K-1、K-2、K-3、C-2、U-1、U-2、U-3、U-5、O-3，C-5 容量可配置；D-319～D-322。
- 不碰（D1a / D1b）：`member-log.ts` 包钥、`requireRelayController`、中继 control / claim 接口、`members.offboard_handoff`、`Offboarding.tsx`、`TeamMatter.tsx` 负责人行与“⋯”、`TeamAdmin.tsx` 移出确认框、`lib/account.ts`、`lib/offboarding.ts`。本批没有本机库迁移。

## 1 D-319 到期与过期说得清 — 已完成

内核
- `relay.status` 加 `policy_fallback_reason`（`ShareRelayDeps.policyFallbackReason` ← `effectivePolicy().fallback_reason`；只在 `policy_fallback` 时给）；另把 `share_relay_expiring` 一并带上（团队页那一行不再另取内核状态）。
- `matters.members.list.sync` 新增 `expired`：回退原因是 expired **且**过期前最后一份规则允许同事之间同步；签名人不足、没收到、认不出照旧 `unknown`（第 73 批“补四项第 1 条”不变）。`team.refresh_share_state` 对 `expired` 同样按节流同步。
- `kernel.status.share_relay_expiring`：纯函数 `shareRelayReminderOf`——生效中 7 天内 `{days_left}`（与第 73 批同形，旧用例 deepEqual 不变）；已过期 `{days_left: 0, state: "expired", expired_at}`；成员与管理员都给。
- `kernel.status.share_relay_pending_signature`（只给管理员设备，`isAdminDevice`）：纯函数 `pendingSignatureOf`（别人已签、我没签、未达门限）；kernel.status 是同步方法、侧栏常规轮询，所以只读缓存，过期（缺省 10 分钟，`ZR_PENDING_SIG_MS`）后台取一次草稿、不并发；打开团队页（`firm_policy.share_relay_status`）顺带刷新；本机签名后清掉。不自动签。

界面
- `teamShareLine`：回退按原因说——expired“已暂停 · 本所规则已过期，请管理员在 设置 → 团队 里续期”；none_received 照旧“联网后自动恢复”；签名人不足、软件太旧各一句。
- 事项成员页：`syncNotice("expired")` 给说明行 `RELAY_EXPIRED_TEXT`；`relaySyncOf` 认 expired；`addResultText` 过期期间不说“下次同步时收到”。
- 成员到期前 7 天：团队页“协作与离开”那一行（`TeamShare.tsx`，只给不能续期的人）一行橙字 `memberExpiringText`，不给按钮；侧栏底部“本所同事之间同步 n 天后到期 · 请提醒管理员续期”，过期后“同事之间同步已暂停 · 本所规则已过期，请提醒管理员续期”。
- 管理员：侧栏过期后不消失（“同事之间同步已过期，已暂停 · 到设置 → 团队续期”）；律所版“另一位管理员已发起续期 / 开通，等你确认”排在到期之前。
- 续期卡 `ShareRelayRenewPrompt`（`ShareRelayRow.tsx`，挂在 `App.tsx` 外壳，新手引导时不挂）：团队管理员电脑启动 / 登录后取一次 `firm_policy.share_relay_status`，`renewPromptOf` 判定（≤3 天、已过期、或别人已发起等我确认）弹一次（同一身份本次启动只弹一次，会话存储兜底）；卡上就是续期弹窗那几条与带上的放宽项（所见即所签），“以后再说”只关掉，点“确认续期 / 确认开通”才签。

用例
- 新增 `packages/kernel/test/b74-policy-expiry.test.ts`（3 个：纯函数两个 + 律所版门限 2 真实控制面 / 中继全流程；过期用改本机已接受规则的到期时刻模拟），`apps/desktop/test/b74-relay-reminders.test.ts`（5 个）。
- `apps/desktop/test/b73-team-matters-ui.test.ts` 第 573 行侧栏接线断言随新接线改写（原断言 `relayExpiring });` 写死了旧调用形状）。
- 跑过：b73-team-matters、share-relay、share-relay-r5-policy-fallback、share-relay-r4-policy-off、matter-lifecycle、b73-team-matters-ui、user-card；`tsc -p tsconfig.check.json` 与 desktop `tsc --noEmit` 干净。

判断
- 过期提醒“过期前本来没开通同步”时不给：那时同步本来就不在，说“同步已过期”会误导。
- 续期卡不是一键签：点“确认…”就是签，但卡上先列出续期后果与一并恢复的放宽项，与团队页续期弹窗同一套句子。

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

### 1b 协调方补充：10a 虚机律所版真实验收的续期缺陷（同属第 1 项）

| 编号 | 处置 | 用例 |
|---|---|---|
| F-3（P1）生效中发起续期，发起人看到“已续期”、第二位管理员没有“还需你确认” | 内核 `state` 仍是 allowed（同步照常，语义不改），等签名看 `pending`（注释写明）。界面 `shareRelayRow` 新分支：allowed + pending——我发起的“已开通 · X 前有效 · 已发起续期，还需 1 位管理员在自己的电脑上确认”（只留“关闭…”）；别人发起的“另一位管理员已发起续期 · 还需你确认 [确认续期…]”，与开通同一套。结果句 `shareRelayDoneText`（挪进 `lib/team-matters.ts`）按 `published === false && pending` 说“已确认，还需另一位管理员确认后续期”。侧栏另有第 1 项的“另一位管理员已发起续期，等你确认” | 内核 `b74-policy-expiry`：续期 5 天的发起结果 `[published, state, pending.kind, signed_by_me, signatures] = [false, allowed, renew, true, 1]`；界面 `b74-relay-reminders` F-3 用例（发起人 / 第二位 / 合伙人只读 / 7 天内标橙 / 过期后照旧） |
| F-4（P2）第二位管理员确认框写死 30 天，实签发起人的 1 天草稿 | 内核 `share_relay_status.pending` 加 `expires_at`（那一份起草时定的到期时刻）与 `shortens_from`（会把现行到期日提前时的原到期时刻）；`firm_policy.share_relay_enable / renew` 收 `draft_id`：带了而找到的不是那一份即 409 `draft_changed`、不签（签名绑定界面所见，含有效期）。界面：确认别人发起的那一份时 `shareRelayRenewLines / EnableLines` 按 `pending.expires_at` 写“有效期到 X（按另一位管理员发起时定的有效期）”，提前时另起一条“注意：这会把到期日从 X 改为 Y，比现在更早到期。”；确认时带 `draft_id`（团队页续期弹窗与续期卡都带） | 内核：B 看到 pending 到期 5 天、`shortens_from` = 现行到期；带错编号 409、坏编号 422、没签；带对编号发布。界面 F-4 用例 + 接线断言 |
| F-2（P3）未经团队确认的管理员电脑 can_manage=true 但控制面拒收 | 纯函数 `shareRelayManageReason(admin, issuer)`：账号签发（account_ca）的管理员电脑 → `device_not_confirmed`。`share_relay_status.can_manage` 如实 false 并给 `manage_blocked`；不再去取草稿（原来带回 `drafts_error: firm_root_device_required`）；开通 / 续期入口 `requireShareRelayManager` 403 `device_not_confirmed`（律师话：先申请接收团队共享事项、经另一位管理员确认）；“等你确认”与续期卡也不给。界面状态行照常说、不给按钮，补“这台电脑经团队确认后才能在这里开通或续期” | 内核纯函数用例；界面 F-2 用例（account_ca 真实栈未跑：要账号体系第二位管理员，见下“未验证”） |
| F-6（P3）别的管理员电脑要等下次同步才看到新规则 | `team.refresh_share_state` 加 `policy: true`：不论同步状态，按原节流（单飞：在跑的同步就等它；至多每 60 秒一次）同步一次控制面。团队页打开时“同事之间同步”那一行（管理员）与“协作与离开”那一行（所有人）都带 `policy: true`；同步到了发 `SHARE_RELAY_RELOAD` 让策略行与页顶提醒重读。不带 `policy` 时行为不变（第 73 批用例照旧） | 内核：B 发布后 A 不带 policy 回 `refreshed:false`；带 policy 回 true 且立即看到 5 天；节流内再调 false。界面 F-6 接线断言（不轮询） |
| F-7（P3）虚机开机中继先于控制面启动失败一次 | 新附加单元 `deploy/systemd/kwl@relay.service.d/10-after-control-plane.conf`（`After=` / `Wants=` kwl@control-plane）；`kwl@.service` 加 `ConditionPathExists=/etc/kwl/%i.json`（多机部署时本机没有控制面配置，被 Wants 拉起的实例跳过、不报失败不重启）；`install.sh` / `upgrade.sh` / `relay-setup.sh` 都装附加单元（relay-setup 装完 daemon-reload 再起）；`cloud-serve.mjs` 首次取订阅等控制面最多约 20 秒（`KWL_FEED_START_WAIT_MS`，签名不符 `rejected` 不等）。运维手册排障行同步 | `services/control-plane/test/b74-relay-deploy.test.ts`；`cloud-serve.test.ts` 的 IP 不符用例改为 `KWL_FEED_START_WAIT_MS=0`（要的是立即判失败）；cloud-serve / cloud-obs / cloud-serve-ops / b73-relay-deploy 全过 |

未验证：F-2 没在账号体系真实栈上跑第二位“账号签发”管理员（b73 账号用例只有一位管理员）；F-7 没在虚机上重启验证（只做了 `bash -n` 与模板断言）。

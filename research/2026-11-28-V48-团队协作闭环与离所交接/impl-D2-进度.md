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
- 续期卡 `ShareRelayRenewPrompt`（`ShareRelayRow.tsx`，挂在 `App.tsx` 外壳，新手引导时不挂）：团队管理员电脑启动 / 登录后取一次 `firm_policy.share_relay_status`，`renewPromptOf` 判定（≤3 天、已过期、或别人已发起等我确认）弹一次（同一身份本次启动只弹一次，只记在内存里——渲染存储门禁不收 sessionStorage，第 2 项提交时改）；卡上就是续期弹窗那几条与带上的放宽项（所见即所签），“以后再说”只关掉，点“确认续期 / 确认开通”才签。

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

## 2 D-320 删除团队共享事项时删中软上的加密副本 — 已完成

中继（`services/relay-api/src/index.ts`）
- 新接口 `DELETE /v1/relay/matters/<事项>`：设备凭据 + 律所策略照常核对（同步暂停时同样拒绝：不放宽）；只有当前控制成员的设备能删（非控制成员 403 `not_controller` 并回告控制成员；非读者 403；没有的事项 404）。
- 顺序：先写访问审计（`access.jsonl`，`action: matter_delete`，成员编号、设备、删除字节；`RelayAccessRecord` 的运营字段改为可选）→ 追加墓碑 `{k:"deleted",mid,at,by}` 并 fsync → 内存里段变空位、事项状态删掉 → 删块目录 → 压缩登记日志（临时文件 + fsync + 改名）：该事项的段登记换成不带任何元数据的空位 `{k:"gap",from,to}`（相邻合并，保住其他事项的游标），移交 / 重置记录删掉，只留墓碑一行。
- 墓碑永久：之后查缺、传块（含读完请求体后的复查）、登记、取历史、取块一律 410 `matter_deleted`；取新段不再出现；运营“按事项重置”对它也 410。回复丢失：同一成员重试回 200（`existed: true`，另记一条 `already_deleted` 审计），别人 410。
- 读回：认墓碑与空位（空位须接着序号；墓碑之后又出现该事项的记录、墓碑多字段即该租户不可用）；写墓碑后、压缩前中断——读回时删残留块并补做压缩。
- 与运营“按事项重置”分开（重置保留元数据、允许重新登记；删除不允许）。

出站闸门：`packages/egress-gate/src/share-relay.ts` 第八种请求 `{step:"delete", credential, matter_id}`（固定路径、无请求体）；`docs/privacy/egress-paths.json` 登记 `/v1/relay/matters/{}`。

内核
- `ShareRelaySync.deleteRemote(matter)`：只对本机已擦除（purged）的事项发（先本机擦除后删中继）；结果 deleted / absent（中软上没登记过）/ not_controller（记下中继告知的控制成员）/ pending（没删成，排进 `relay_kv rdel:<事项>`，发件循环按 1 分钟起翻倍、至多 6 小时重试，不放弃；手动“立即同步”不等退避）。有了结果回调 `onRemoteDelete` → `index.ts` 补发删除回执（`reissueReceiptRelayCopy`：只改中软那一项，新编号、`supersedes` 指向上一份、本机设备签名；同样结果不重复补发），广播 `matter.receipt_updated`。
- `matters.purge`：团队共享且经中继同步过的事项，本机所知的控制成员是别人 → 回执“这个事项的同步由某某管理：中软上的加密副本由他删除”（不调中继）；是我或不知道 → 本机擦除（回执先签“正在删除，删不成会自动重试”）→ 调中继，最多等 10 秒（`ZR_REMOTE_DELETE_WAIT_MS`），回来了即补发回执；这一次就没删成时补发“这次没删成，会自动重试”（同步暂停另说明“续期或重新开通后自动删除”）。本机审计 `matter.relay_copy_delete`。“其他成员设备”一项补一句“中软上的副本删除后，这些电脑停止同步、显示负责人已删除，可以自己删除”。
- 同事一侧收到 410：`deleted:<事项>` 记号（永久）——发件丢段（`matter_deleted_by_owner`）、取历史 / 取段 / 取块 / 重试都停；`relay.status.deleted_by_owner` 计数；`matters.members.list.sync = deleted`、`deleted_by_owner`、不能管理；`matters.list / get` 带 `deleted_by_owner`；写入一律 403 `deleted_by_owner`（律师话）；`matters.remove_local_copy` 放行（回执 `reason` 与两项副本按“负责人已删除”写：中软那一项 deleted）。
- 对外说法（收窄、不换次处理者清单版本 `sp-2026-11-team`）：`ai-authorization.ts` 中软角色与数据去向改为“负责人删除事项时一并删除”；`docs/privacy/residency.json` 两处。

界面
- 事项页：负责人已删除时一条说明 `OWNER_DELETED_TEXT` + “从我的电脑移除…”（与被移出同一处、同样转只读、不给结案与删除），“⋯”菜单同样有；移除确认框第二条按情形写。成员页说明行 `syncNotice("deleted")`。
- 回执：中软那一项待处理写“联网后自动删除”；“能不能恢复”去掉“运维按事项处理”。“立即同步”结果句认 `matter_deleted_by_owner`。
- 对外说法：开通确认框 `RELAY_COPY_RETENTION_TEXT`、授权卡数据去向、数据去向页两处、规则起草说明改写；`aiRoleOf` 认新句子。

用例
- 新增 `services/relay-api/test/b74-delete.test.ts`（3）、`packages/kernel/test/b74-relay-delete.test.ts`（4：真实控制面 + 中继——控制成员删除、同事 410 后只读与删本机副本、本机误以为是控制成员被中继拒、同步暂停排队后自动删除并补发回执）、`packages/egress-gate/test/b74-share-relay-delete.test.ts`（1）、`apps/desktop/test/b74-relay-delete-ui.test.ts`（3）。
- 旧用例按新行为改：`share-relay.test.ts`“删除事项”一条（中软一项由 pending 改 deleted；B 删除后再写的不再发出）；`b73-team-matters.test.ts` 次处理者角色原话；`b73-team-matters-ui.test.ts` 事项页四处接线断言（加 `ownerDeleted`）。
- 跑过：kernel 全部 relay / lifecycle / b73 / b74 / member-log（33 个文件）、relay-api 全部、egress-gate 全部、desktop 全部、safe-log、privacy-residency。

判断与未做
- 删除接口仍核对律所策略：本所规则过期或关闭期间删不了，排队等恢复（不放宽“不允许即拒绝”）；律所关闭后一直不重开的，回执如实“待处理”，退约整体删除照旧由运营做（Q-E 本批不做）。
- 重置后、重新登记前（中继上没有这个事项）删除：中继回 404，回执写“中软上没有登记过”，但重置前的段元数据行仍留在日志里（重置本来就不压缩）——极少见，未处理。
- 侧栏 / 列表的记号没有为“负责人已删除”另加一种（`MatterMarkBadge` 在 `TeamMatter.tsx`，另一位开发人在改）；事项页本身有说明。

## 3 C-5 容量可配置 — 已完成

- `relay.json` 支持 `tenant_max_bytes`（整数字节，64 MiB～1 PiB；缺省仍 50 GiB）：`cloud-serve.mjs` 启动最先核对（不等订阅控制面；写到别的角色也拒绝），交给 `createRelayApi({ tenantMaxBytes })`；中继自身也拒收非正整数。
- 指标沿用已有的指标监听（`metrics`：缺省回环，回环以外必须带令牌）：`kwl_relay_tenant_bytes{tid}`（只有租户编号与字节数，不带事项编号）、`kwl_relay_tenant_max_bytes`、`kwl_relay_disk_free_bytes` / `kwl_relay_disk_total_bytes`（`statfsSync`）。中继新增 `metrics()`。可观测性模块的标签值改为允许大写字母（控制面的租户编号可含大写，原来会被整条丢掉）。
- 部署模板：`relay.example.json` 加 `tenant_max_bytes: 53687091200`；运维手册第 3 节中继一行、5.3“容量与删除”改指向新的 **5.4 共享中继的容量、删除与启动顺序**：容量与水位（建议告警阈值）、负责人删除 / 运营重置 / 整体删除三者对照（写明“重置 ≠ 删除”、删除后每日备份 14 份内仍在、访问日志 190 天内有随机编号、删除证明是回执 + 访问审计）、本批不做的保留期与退约自动删除。
- 用例：`services/relay-api/test/b74-delete.test.ts` C-5 一条（上限可配、写满 507、指标不带事项编号、删除后字节数减少、缺省 50 GiB）；`services/control-plane/test/b74-relay-deploy.test.ts` 加两条（越界 / 错角色拒绝启动、样例缺省值、指标接线、大写租户编号能输出；手册口径）。跑过 cloud-serve / cloud-obs / cloud-serve-ops / relay-api 全部 / b73-relay-deploy。
- 未验证：没在虚机上真起中继抓 `/metrics`（只验了接线与渲染）。

## 4 D-321 名额横幅 — 已完成

- `lib/team-admin.ts noSeatBanner(在用成员, 席位汇总, 能否管理)`：没有名额的判定与行内“席位：无”同一个（`memberActions().seat === "assign"`）；零新数据、不点名事项。
  - 能管理且有空席位：“n 位成员没有名额，收不到团队共享事项、也用不了 AI [去分配]”；
  - 席位已满：同一句 +“：席位已满，先释放不用的名额，或联系 Kimi Work 客服加席位”，不给按钮（点了也分不出去）；
  - 只读（合伙人）：同一句 +“：请管理员分配”。
- `TeamAdmin.tsx`：只在顶部横幅区域加了这一条（提示语之后、结果句与成员表之前）；“去分配”定位到第一位没有名额的成员那一行（行加 `data-aid`，短暂高亮、焦点落到行尾菜单按钮），**不替管理员分配**——分配仍在行尾菜单里逐个点。没碰移出确认框。
- 用例 `apps/desktop/test/b74-seat-banner.test.ts`（2）；desktop 全部 758 过。

## 5 D-322 试用口径 — 已完成

- `services/control-plane/src/billing.ts`：金额目录（生产缺省）与 token 目录的四档说明都改为“审合同（含修订稿）约 N 单，问答可用…”——试用 3 单 / 数百次，标准 9 单 / 上千次，专业 23 单 / 数千次，旗舰 55 单 / 上万次（都 ≤ 60 字）；删掉与说明自相矛盾的“约 5 单”注释；估算依据写进注释（第 72 批 Windows 实机一个样本：43 次调用记入试用 27% ≈ 22.7 元 / 单、问答一次 ≈ 0.1%；试用 3.7 单取下限写 3；token 目录按 4.2 元 / 百万 token 等价沿用同一组单数；定稿前用 `platform/eval` 各跑 3～5 单取中位）。额度不改。
- 判断（“约 N 单审合同”还是不承诺单数）：**写单数，但写明是哪一种活**。理由：律师和采购要的是“够干多少活”的量级，只给百分比或“若干”等于没说；原来的“约 10 单常规任务”不诚实在于“常规任务”把一单 3～4 倍差异的活混成一个数，而不是写了数字。改成点名“审合同（含修订稿）”这一最费额度的常见活，并给问答一个量级（问答便宜两个数量级，不说会让人以为试用只能做 3 件事）；试用取下限（3.7 → 3），问答取保守说法（约千次 → 数百次）。单样本的不确定性放在注释和运维手册里，不进界面。
- 律师端 `lib/personal-usage.ts planNoteText`：注释按新口径；顺带修去掉计数后逗号前多出的空格（“每席位每月 ，审合同…” → “每席位每月，审合同…”）。线上已存的旧说明照原样去金额显示，不在客户端改写（由运维改）。用例 `apps/desktop/test/b68-personal-usage.test.ts` 同步（新说明两种、token 套餐、旧说明照旧）。
- `docs/部署-云端控制台与桌面端对接.md` 第 4.2 节：样例说明与“20 万单位 ≈ 每席每月 80 单”的过时口径更正（20 万单位 = 5,000 万 token ≈ 210 元 ≈ 9 单审合同）。
- 运维手册 5.1 表后加“v1.9.0 补充”：中继删除 / 容量 / 附加单元，以及“线上已存的套餐目录不随代码变，须在控制台 套餐 改说明”（控制台“经营 → 套餐”逐个改说明，≤ 60 字）。
- 用例：`services/control-plane/test/b74-relay-deploy.test.ts` 加 D-322 一条；`b62-pricing.test.ts` 迁移“原值留存”的期望随新缺省说明更新。跑过 b62-pricing / b56-cny-pricing / control-plane / b68-personal-usage / b69-usage-page。

## 收尾验证与两处修正

- 回归中发现并修正：
  1. `kernel.status.share_relay_pending_signature` 在团队版（门限 1）管理员电脑上也在后台取草稿——多出的控制面请求让 `b47-account-disabled-model`（账号停用后由问答当场发现）变成由同步先发现（`source: "sync"`）。改为只在律所版（门限 ≥ 2）、中继已部署、能管理时才取（团队版本来不可能“别人签了等我确认”）。b47 复跑通过。
  2. 负责人这台电脑自己删掉的事项，取历史时也会碰到 410：只停掉取历史，不记“负责人已删除”（那是同事一侧的记号与计数）。
- 跑过（本 worktree，`platform/`）：`tsc -p tsconfig.check.json` 与 desktop `tsc --noEmit` 干净；kernel 与改动面相关的 56 个文件（含 b73-team-matters、share-relay 全部 24 个、matter-lifecycle、b74 两个）265 过；control-plane 全部 262 过；relay-api 全部、egress-gate 全部、desktop 全部（758）过；safe-log、privacy-residency 过。其余 230 个 kernel 文件 1063 过、1 失败——`b41-fact-quote-label` 缺本 worktree 没有的外部测试文书 `apps/desktop/kwl-testdocs/V14/…docx`（未入库，主检出 b72 worktree 里有），与本批无关；其余 packages 993 过、其余 services 112 过。
- 已知限制：中继删除时同步重写该租户登记日志（大租户会短暂阻塞事件循环，删除很少发生，v0 可接受）；`compactJournal` 失败不回滚墓碑（内容已删，元数据下次启动补压）。

## 提交（分支 `claude/b74-d2`，未推送）

`d794d7fb` D-319 → `b3d6f214` 10a F-2/F-3/F-4/F-6/F-7 → `a46267d4` D-320 → `9e694e33` C-5 → `f0e393ad` D-321 → `a03e8734` D-322 → `ea412a99` 收尾修正。

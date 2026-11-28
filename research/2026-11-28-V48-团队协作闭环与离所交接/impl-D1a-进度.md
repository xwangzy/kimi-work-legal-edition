# 第 74 批 工作线乙 · 开发人 D1a 进度

> worktree `.claude/worktrees/b74-d1a`，分支 `claude/b74-d1a`（自 `ca228e6a`）。范围：D-313（云端 + 内核）、K-3、D-315（中继接手 + 内核 + 界面 U-2/U-3）、D-318。
> 不碰：负责人转让、交接清单、移出团队确认框、个人工作室（D1b）；中继删除接口与到期提示（D2）。本地迁移本批未用（0076 未占）。

## 1. D-313 云端：签名设备目录与订阅带“离开团队的成员”

**状态**：完成。

**改了什么**
- `packages/firm-trust/src/docs.ts`：`DirectoryBody.departed_members?: DepartedMember[]`（`{uid, at, reason: removed|left|disabled}`）；纯函数 `departedMembersOf`（逐条核格式、去重、上限 2 万）；`GatewayFeedBody.departed_members?: {tid, uid}[]`（订阅只给租户与成员编号，不给原因与时刻）；`GatewayFeedView.departedMember?(tid, uid)` 与 `fresh?()`。
- `services/control-plane/src/server.ts`：
  - 口径：**uid = 设备证书 memberId = 中继凭据 uid = 成员链 user = `usr_<租户去 ten_>_<member_slug>`**（`uidOfAccount`；`seatToken` 签 `uid: dev.cert.memberId`；内核 `rosterUserId` 同式）。状态与团队名单同一口径 `rosterStatusOf`（不是 active 即离开；原因取名单状态）。
  - `TenantRecord.departed?: Record<uid, {at, reason}>`（普通对象，随 `...t` 落盘）。`syncDeparted / syncDepartedAll` 按账号现状核对：新离开记第一次看到的时刻；原因变了只改原因；启用即撤出；**有任何变化：目录版本 +1、订阅版本 +1**。
  - 调用点：每次落盘前（`persistNow` 开头，经 `departedSync` 钩子，在 `uidOfAccount` 定义后才接上）、签目录前（`directoryBody`）、签订阅前（`feedBody`）。这样移出、退出、团队停用 / 启用、运营停用 / 启用、平台直接改账号状态都能核对到，不必逐个接口改。
  - 不吊销任何设备（D-313）。`/v1/meta.features` 追加 `departed_members`。
- `services/control-plane/src/feed-subscriber.ts`：离开名单每份订阅整体替换；`fresh()`；`departedMember()` 订阅不新鲜（缺省 10 分钟）即 false（放宽类判定）。
- `services/cp-signer/src/index.ts`：目录与订阅的 `departed_members` 有则核格式（缺省照常签——1.8.0 控制面的目录）。
- `services/relay-api/src/index.ts`：订阅视图类型加 `departedMember` / `fresh`（用于第 3 项）。

**用例**：`services/control-plane/test/b74-departed.test.ts` 6 个全过（D1 移出 / 退出 / 停用列出且编号与名单、证书一致；启用撤出、原因变化不改时刻、平台直接改状态也核对进来、没变化版本不动；D2 订阅只给 tid+uid、新鲜度、跨租户；D3 不吊销设备；D4 0.12.0 目录校验规则照抄后不拒收、离开名单不进摘要、cp-signer；D5 重启不跳版本、回滚期残留下一次核对即撤出）。旧用例：`services/control-plane/test/*` + `services/cp-signer/test/*` 274/274，`services/relay-api/test/*` 15/15；`npx tsc -b tsconfig.check.json` 干净。

**兼容性实测（真旧代码）**：把 `e885a24f`（0.12.0 客户端 / 1.8.0 云端）原样导出到 scratch，只把 `@zr-legal/control-plane` 指向本分支，跑 `zz-b74-compat.test.ts`（不进仓库）：
- C1 0.12.0 内核 + 1.9.0 控制面：`control_plane.sync` 目录步骤正常（unchanged，无目录告警）；1.9.0 签的带非空 `departed_members` 的新版本目录，0.12.0 `FirmGovernance.applyDirectory` → `{accepted:true}`；同一版本只改离开名单重签 → 按“内容未变”接受（0.12.0 摘要不含新字段，不会 version_conflict）。
- C2 1.8.0 `GatewayFeedSubscriber` 吃 1.9.0 带 `departed_members` 的订阅：`stats {ok:1, failed:0, rejected:0}`；1.8.0 中继用这个订阅器照常起服务应答。
- C3 1.9.0 控制面写下带 `departed` 的状态 → 只回滚代码到 1.8.0：照常启动、签同一版本目录（不带新字段）；1.8.0 再写盘 `departed` 原样保留；升回 1.9.0 读回照常，1.8.0 期间被启用的人核对后撤出、版本升高。
- 结论：旧端不严格校验未知字段，新字段直接放在签名目录与订阅里，不需要另开通道。

**提交**：`75eaf70b`。

**风险 / 遗留**
- 1.9.0 之前就已离开的人，`at` 记为升级后第一次核对的时刻（控制面以前没记离开时刻）。
- 账号停用（disabled）也算离开：只收紧（不包新纪元），重新启用即恢复；但它同样能作为“在册负责人移出已离开负责人”“接手同步管理”的签名依据（D-313 原文含 disabled）。

## 2. D-313 内核：统一判定 departed(uid)，只收紧；K-3 移出已离开的负责人

**状态**：完成。

**改了什么**
- `packages/kernel/src/control-plane/governance.ts`：目录的 `departed_members`（`departedMembersOf` 核格式）存进 `cp_documents` 的 directory 一行（新版本与“同一版本只更新有效期”两条路径都存）。**摘要算式不变**（只算 version / devices / revoked_*，与 0.12.0 同）。
- 新 `packages/kernel/src/services/departed.ts`：`departedMembers(db, keysDir, tenantId, {self})` 合并两路——签名目录（`signed`，目录未过期另记 `confirmed`）与同事名单缓存 `keys/team-roster.json`（状态不是 active，按文件修改时刻记忆、不每次解封）；本人不算。`signedDepartedOf` 只读签名一路。
- `packages/kernel/src/member-log.ts`：`liveDevicesOf(deps, users)` 去掉已离开的成员（任一来源）——`rotateChainKey`（轮换 / 移出即轮换）、`addOrUpdateMember`、`maintainChain` 补包、`defaultRotator`（处置者跳过他）都随之收紧；重新启用后补包恢复（可逆）。
- `packages/kernel/src/api/index.ts`：
  - `canReceiveOf`：已离开（任一来源）为假；
  - `departedNow` / `departedConfirmed`（签名且目录未过期，或他在本机设备表的电脑全部停用；只看名单不算）；
  - `matters.members.list` 每人加 `departed_reason`、`departed_confirmed`，`departed` 改为“名单或签名”；顶层加 `takeover`（第 3 项用）；
  - `members.departed_in_matters` 增列团队体系里已离开的人（`reason: removed|left|disabled`，`confirmed`，`matter_role`）；旧律所体系“电脑都已停用”照旧（`reason: devices_stopped`）；
  - **K-3** `matters.members.remove`：负责人已离开团队且**签名确认**（目录未过期）→ 须 `confirm_departed`、本机另有在用负责人 → 移出即轮换（`matter.member_remove_departed`）；只有名单（未签名）→ 先同步一次控制面，仍未签名即 `departed_unsigned` 拒绝；不确认 `departed_unconfirmed`；没有别的在用负责人 `no_other_owner`。他若是同步管理人，`requireRelayController` 先拦（第 3 项给接手出路）。改为 async（只为未签名时先同步一次）。
  - 结果说明：负责人“已把X移出这个事项，并换了新密钥：他的电脑拿不到此后的新内容；他电脑上已有的副本收不回”。

**用例**：`packages/kernel/test/b74-departed.test.ts` 6 个全过（纯函数合并与 confirmed；账号体系端到端：乙管理员 / 甲确认过电脑的共同负责人 / 丙；甲被移出团队后提醒、成员标记、不能接收；连不上中软只有名单时移出负责人被拒；乙移出丙换新密钥后新纪元与中继读者都不含甲的电脑；重新启用后补包恢复；再被移出后不确认不移、确认即换新密钥、说明无术语、提醒消失、操作记录；governance 同一版本带离开名单不误报、回放拒收）。
旧用例：b72 / b73 / 成员链 / 中继 / 控制面相关 32 个文件 195/195，账号相关 11 个文件 31/31；`npx tsc -b tsconfig.check.json` 干净。

**提交**：`2878f716`。

**风险 / 遗留**
- 名单缓存只在取名单时更新（打开团队页、事项成员页、加人时）；签名目录随控制面同步（缺省 10 分钟）。两路都没更新之前，内核照旧包给他——此时他已领不到中继凭据（席位已释放），拿不到新内容。
- `offboardingItem`（交接清单的可接手人）未改：属 D1b 范围（A6 K-1 最后一条），可直接复用 `departedNow`。

## 3. D-315 控制权接手（中继接口 + 内核方法 + 报错出路）

**状态**：完成。

**改了什么**
- `services/relay-api/src/index.ts`：新接口 `POST /v1/relay/matters/<m>/control/claim`（请求体 `{gen?, instance?}`）：
  - 只在当前控制成员**确已离开**时开放：订阅的离开名单（`feed.departedMember`）或他在该事项上登记过段的电脑全部吊销；仍在用 409 `controller_active`；
  - **订阅不新鲜失败关闭**：先刷新一次，仍不新鲜 503 `feed_stale`（没有 `fresh()` 的订阅视图一律关闭）；
  - 调用者须是读者（403 `not_reader`），且登记过段、登记用的那台读者电脑未吊销（409 `claimer_not_reader`）；代数 / 实例编号核对与移交一致；
  - 回复丢失原样重试：调用者已是控制成员即 200；
  - 登记日志与移交同一种记录 `{k:"control", to: 接手者, by: 原控制成员, dev: 接手设备, at, via:"claim"}`；`validControl` 认 `via`。**1.8.0 读回把它当作“原控制成员移交给接手者”，结果相同**（只回滚代码照样启动，见下实测）。
- 出站路径（**新增一条，已登记**）：`packages/egress-gate/src/share-relay.ts` 第八种请求 `control_claim`（只带重置代数与实例编号，闸门按固定形状重拼）；`docs/privacy/egress-paths.json` 加 `/v1/relay/matters/{}/control/claim`（同一通道、同一数据类 23；门禁 `egress-paths.test.ts` 通过）。
- `packages/kernel/src/services/share-relay.ts`：`claimControl(matterId)`，成功后记下本人为控制成员（本机随之是处置者）。
- `packages/kernel/src/api/index.ts`：
  - 新方法 `matters.relay_takeover {matter_id}`：链上在册负责人、团队事项、有成员链、无同步告警；控制成员确已离开（`departedConfirmed`：签名且目录未过期，或电脑全部停用；只有名单说离开时先同步一次控制面，仍未签名 `departed_unsigned`；还在团队 `controller_active`）；中继接手 → 链上写 `control {to: 我}`（失败如实 `chain_recorded:false`）→ 审计 `matter.relay_takeover` → 立即收发一次（补包、轮换恢复）。已是自己：`already:true`。错误按原因说人话：旧中继 404 → `relay_claim_unsupported`（“中软的同步服务还没升级到能接手的版本”）、`claimer_not_reader`（先点“立即同步”）、`feed_stale`、代数 / 重建（重取历史后再试）。
  - `requireRelayController`：控制成员已离开（签名名单、同事名单、或电脑全部停用）→ 原因 `relay_controller_departed`，原句“这个事项的同事之间同步由X管理，他已离开团队：先由你接手同步管理，再{加人 / 移出同事}”，detail 带 `takeover:true`、`takeover_confirmed`。**不再出现“请他来加人或移出”“联系中软客服办理交接”**（在用的控制成员仍是 `relay_controller_other` 原句不变）。
  - `matters.members.list.takeover`：`{available, controller_user_id, controller_name, confirmed}`（我是负责人、同步管理人已离开时）。

**用例**
- `services/relay-api/test/b74-claim.test.ts` 5 个全过（离开名单开放、跨租户不串、仍在用不开放；电脑全吊销开放；订阅不新鲜先刷新再失败关闭、旧订阅视图关闭；非读者 / 没登记 / 登记电脑已吊销、同一成员另一台读者电脑可接手；代数、实例编号、请求体；接手后接手者能升纪元、原控制成员不能、被换出读者；日志记录字段、重试不重复记、重启读回；按 1.8.0 读回规则结果相同）。
- `packages/kernel/test/b74-departed.test.ts` 新增 D-315 端到端（甲建事项二、甲负责同步，乙共同负责人）：甲在团队时乙接手被拒（`controller_active`）；甲离开后加人 / 移出报错原句与 detail、无“请他来 / 联系中软客服 / 办理交接”、无术语；旧中继 404 → `relay_claim_unsupported` 且不改状态；接手成功（中继与成员链都记乙、审计）、重试 `already`；接手后 `can_manage`、移出甲换新密钥、中继读者不含甲的电脑。
- 旧用例改了一处：`packages/kernel/test/member-offboarding.test.ts` 末尾原断言“电脑都已停用…中软客服”——按 D-315 改为新出路，并补上“乙接手后可以加人”（旧律所体系、电脑全部吊销的接手路径也走通）。
- 回归：kernel 相关 + relay-api + egress-gate 共 355/355。

**兼容性实测（真旧代码，scratch）**：C4 1.9.0 中继写下接手记录 → 1.8.0 中继（e885a24f 原样代码）读同一目录：租户可用、`controller` 是接手者、取历史 200、接手者照样能升纪元、原控制成员 `not_reader`。新客户端对 1.8.0 中继：接口 404 → 内核报“还没升级”，不改状态（用例覆盖）。

**提交**：`58c6e806`。

**风险 / 遗留**
- 中继不验成员链：任何登记过段的读者都能在控制成员离开后抢先接手；内核只让链上在册负责人调用。非负责人（改过的客户端）抢先接手的后果是读者替换的拒绝服务，拿不到密钥（密钥只在链上包裹）；在册负责人可再由运营重置恢复（运营重置保留为故障恢复）。
- “电脑全部吊销”按中继看到的、该成员在该事项上登记过段的电脑判断；他另有从没登记过段的读者电脑时也算“全部吊销”（那台电脑写段须是读者，且只能写持平纪元，不能升纪元或加读者）。

## 4. 界面 U-2 / U-3（事项成员页）与“离所同事”说法

**状态**：完成（纯函数与接线用例；**未做真实栈截图**——要起账号体系多台电脑 + 让同步管理人离开团队才能看到，留给验收）。

**改了什么**
- `apps/desktop/src/api.ts`：`MatterMemberRow.departed_reason / departed_confirmed`；`MatterMembersView.takeover`；`matterMembers.removeDeparted`（带 `confirm_departed`）、`matterMembers.takeover`（`matters.relay_takeover`）；`members.departedInMatters` 类型补 `reason / confirmed / matter_role`。
- `apps/desktop/src/lib/team-matters.ts`（纯函数）：
  - U-2 `departedOwnerRemovable`（能调整成员、不是自己、负责人、已离开且中软已确认）；确认句 `removeDepartedOwnerQuestion`：“从事项移出X？他已离开团队；移出后会换新密钥，他电脑上已有的副本收不回。”；结果句；`memberRowNote` 对“已离开、中软还没确认”的负责人如实说要等确认。
  - U-3 `takeoverOffer`（说明条“这个事项的同事之间同步由X管理，他已离开团队：由你接手后，就能在你的电脑上加人、改角色或移出。”、按钮“由你接手同步管理…”、一步确认句、“确定接手”）与 `takeoverResult`；`manageBlockedText` 在可接手时不再写“由X管理：请找他”。
  - `teamFaultText`：`relay_controller_departed` → 指向“由你接手同步管理…”；新增拒绝原因走内核律师层原句（`departed_unsigned / no_other_owner / controller_active / claimer_not_reader / relay_claim_unsupported / feed_stale / sync_alert`）；含“换新密钥”的 `departed_unconfirmed` 单列（否则兜底会把含“密钥”的句子换成通用失败句）。
  - “离所同事”说法 `departedLead / departedItemTag / departedItemQuestion`：内核起也列团队体系里离开的人（电脑没停用），按原因写，不再一律“电脑都已停用”。
- `apps/desktop/src/components/TeamMatter.tsx`：负责人行（已离开、已确认）“从事项移出…”→ 原位确认条（红色实心确认、默认焦点“取消”）→ `removeDeparted`；可接手时用同一个灰底说明条 `.mm-notice` + `btn-link`，原位 `.mm-confirm` 一步确认（常规主按钮 `btn-primary btn-sm`）→ `takeover`。没有新样式。
- `apps/desktop/src/components/DepartedMembers.tsx`：说法按原因（见上）；失败按 `teamFaultText` 说。（只引用 `lib/offboarding.ts` 的 `memberLabel`，没改它。）

**用例**：新 `apps/desktop/test/b74-departed-ui.test.ts` 5 个全过（U-2 各条件与确认句原文；U-3 说明、按钮、确认句、无“请他来 / 联系中软客服 / 办理交接”、无术语、不露编号；各拒绝原因原句；接线；“离所同事”说法）。旧用例改两处（`b73-team-matters-ui.test.ts`）：负责人行按钮与 `removable` 的接线断言随 U-2 更新；本批文案门禁把产品定的“换新密钥 / 换了新密钥”排除在“密钥”之外（任务明确要求用这个说法）。全部桌面用例 748/748；`apps/desktop` 下 `npx tsc --noEmit` 干净。

**提交**：`b9eed2ee`。

## 5. D-318 整机恢复包不再带恢复份额

**状态**：完成。

**改了什么**
- `packages/kernel/src/services/recovery-package.ts`：`collectRecoveryContent` 不再读 `keys/recovery-shares/`，`recovery_shares` 写成空数组（字段保留：旧客户端读新包不出错）；类型改为可缺省（旧包里可能带 5 份）。头注释写明“交接不走恢复托管”。导入（`onboarding.restore`）本来就不读份额，旧包照样能导入。
- `apps/desktop/src/components/RecoveryBackup.tsx`：创始设备生成恢复包后的提示，去掉“解开全所托管的事项”，改为“能以管理员身份确认同事的电脑…同事离开时的交接不走恢复托管，由事项负责人在事项里交给同事”。
- `docs/design/恢复与备份设计-v1.md` §恢复包内容：同步改写。

**用例**：`packages/kernel/test/b74-departed.test.ts` 新增 D-318（创始设备有 5 份份额文件 → 新包 `recovery_shares: []`、包体与打开后都没有份额、律所根照旧；旧形态带 5 份的包照样打得开）。回归：`backup-restore`、`recovery-drill`、`onboarding`、`cp-self-revoke`、`device-recovery` 18/18；桌面 749/749；两处 tsc 干净。

**风险 / 遗留（须律所 / 产品拍板）**
- **备份里仍有份额**：整机备份（`services/backup.ts` 的 SKIP 不排除 `keys/recovery-shares/`）照旧带着按数据库主密钥封装的份额文件，而恢复包里有数据库主密钥——“恢复包 + 备份”两样都拿到，仍能取出 5 份份额。若把份额也排除出备份，开通那台电脑坏了份额就彻底没了（现在份额只在那一台）。所以本批不动备份，等 A6 Q7 的 A 方案（份额分给 ≥3 位持有人、本机删除）一起做。
- 现有 5 份份额仍全在团队开通那台电脑上（D-318 已列为遗留风险）；挡住管理员读材料的仍是中继读者名单。

**提交**：`8a730ff2`。

## 收尾

- 全量（platform `scripts/run-tests-watchdog.mjs`，579 个用例文件）：578 过、1 失败——`packages/kernel/test/b41-fact-quote-label.test.ts` 读不到 `apps/desktop/kwl-testdocs/V14/…docx`（该目录被 .gitignore 排除，只在主检出里有，与本批无关）。
- 小修：`members.departed_in_matters` 姓名在同事名单里取不到时退回本机记的姓名（之前团队体系的人会变成 null）。

## 汇总

| 项 | 提交 |
|---|---|
| 1 D-313 云端 | `75eaf70b` |
| 2 D-313 内核 + K-3 | `2878f716` |
| 3 D-315 接手 | `58c6e806` |
| 4 界面 U-2 / U-3 | `b9eed2ee` |
| 5 D-318 | `8a730ff2` |
| 收尾小修 | 见最后一次提交 |

- 新出站路径 1 条：`/v1/relay/matters/{}/control/claim`（闸门第八种请求，已登记 `docs/privacy/egress-paths.json`）。
- 本地库迁移：未用（0076 未占）。
- 旧用例改动 3 处（都是本批行为变化所致）：`packages/kernel/test/member-offboarding.test.ts` 末尾“联系中软客服”→ 接手出路；`apps/desktop/test/b73-team-matters-ui.test.ts` 负责人行接线断言、文案门禁放行“换新密钥”。

## 遗留与风险（汇总）

1. 备份仍带按数据库主密钥封装的恢复份额，“恢复包 + 备份”仍能取出份额（见第 5 项）；份额分持（A6 Q7 A 方案）另批。
2. 中继接手不验成员链：非负责人改过的客户端可抢先接手，后果是拒绝服务、拿不到密钥（见第 3 项）。
3. K-3 的签名依据按“本机目录未过期”（≤ 30 天）判断：目录长期没刷新时，可能依据较旧的离开名单移出一位后来又被启用的负责人（移出须负责人二次确认，可再加回）。
4. 交接清单 `offboardingItem` 的可接手人未排除已离开的同事（D1b 范围，可直接复用 `departedNow`）。
5. 界面未做真实栈截图（需账号体系多台电脑 + 同步管理人离开团队），留给验收。

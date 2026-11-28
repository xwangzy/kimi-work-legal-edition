# impl-FX1 进度（第 74 批 V48 安全修复，开发人 FX1）

- worktree：`.claude/worktrees/b74-fx1`，分支 `claude/b74-fx1`（自 `8788e205`）；不推送。
- 范围：09 安全审查 SR-P1-1、SR-P2-1、SR-P2-2、SR-P2-3、SR-P2-5，按 01 号 **D-330** 六条照做。
- 不碰：控制面试用逻辑与共享依据（FX2）、D-325 本机锁定清除（D8）。本批**没有本机库迁移**（0084 未用）。
- 两处测试文件属于别的开发线、只改了一行断言（中软角色原话由“负责人删除事项时一并删除”改为“负责人删除事项后 7 天内彻底清除”，D-330 第 3 条）：`packages/kernel/test/b74-share-basis.test.ts`、`apps/desktop/test/b74-share-basis-ui.test.ts`——合并时若与 FX2 冲突，取对方版本再改这一行即可。

## D-330 逐条处置

### 1 接手只认签名离开名单（SR-P1-1 / SR-2）
- 中继 `services/relay-api/src/index.ts` `control/claim`：`ctlGone` 去掉“登记过段的电脑全部吊销”分支，只认订阅的离开名单（订阅须新鲜，原样失败关闭）。接手另记访问审计（`action: control_claim`，接手者、原控制成员 `previous`、`control: claim`；记不进去即不接手）。删除后接手回 410（原来 404）。
- 内核与中继同口径：`matters.relay_takeover` 前置只认签名的离开名单（见第 5 条），“电脑全部停用”不再算；只是电脑都停用、不在离开名单里（换电脑，或旧律所体系没有离开名单）→ `relay_controller_devices_stopped`（“他换了电脑的，请他在新电脑上同步一次；他已离所的，请联系中软客服处理这个事项”）；`requireRelayController` 与成员页接手入口同改。
- 行为变化（如实）：旧律所体系（没有账号、没有离开名单）不再能自助接手已离所同事的同步管理，只能运营按事项处理——`member-offboarding.test.ts` 末尾按新行为改写。

### 2 删除须附负责人签名的删除声明（SR-P1-1 / SR-P2-5）
- 成员链 `packages/kernel/src/member-log.ts`：新种类 `deleted`（body 为空对象，作者须是因果过去里的在册负责人，同其他非起点事件；不改成员与纪元）。`deleteStatementOf`：引用本机链头、本机设备签名（与其他成员事件同一签名域），序列化为 `{"p","sig","cert"}`；链头多、超过 4 KiB 时只引用最新一个链头。**不写进本机成员链**：`matters.purge` 在本机擦除之前签好（擦除会删掉成员链），写进去还可能被导出给同事；它就是一条接在链头上的成员事件，同事按成员链规则核验。
- `matters.purge` → `ShareRelaySync.deleteRemote(mid, statement)`：请求体 `{statement}`；没删成排队时声明随 `relay_kv rdel:<事项>` 保存（重试时签不出来）。中继答 `registered:false` → 回执“中软上没有登记过……已留下删除记录”；答 404 `matter_unknown`（新中继不会这样答）→ 排队重试、不再当作“中软上没有”（SR-P2-1）；409 `delete_cooldown` → 排队，回执“接手满 7 天后……自动删除”。
- 中继：DELETE 必须带 `statement`（字符串，1～4096 字节，不解析；不带 / 过长 / 多字段 400 `statement_invalid`），随墓碑保存；之后对该事项的一切 410 回复带 `statement`。
- 同事内核 `services/share-relay.ts`：410 带回的声明经 `verifyDeleteStatement` 核验——形状与大小、租户与事项编号一致、事件编号 = 载荷摘要、作者证书由本所律所根签发且设备对得上、签名可验（复用 `verifyEventRow`）；链头本机都有且有效、lamport 接得上；作者在声明的因果过去里是在册负责人（`roleAtHeads`）；作者设备本机未吊销。
  - 有效 → 原样“负责人已删除这个事项”（永久只读、可删本机副本，`deleted_by_owner`）；
  - 无效或缺失 → 只记 `relay_kv delwarn:<事项>`（原因代码）：事项**不转只读**、不给删本机副本，`matters.list / get / members.list` 带 `relay_copy_missing: true`，成员页 `sync = copy_missing`，`relay.status.relay_copy_missing` 计数；发件、取历史、取块按可恢复退避（新错误码 `relay_copy_missing`）；之后哪次收发成功（运营撤销删除后）即清掉。
- 界面 `apps/desktop/src`：`RELAY_COPY_MISSING_TEXT`（“中软上的副本被异常删除（原因未确认）：没有负责人签名的删除记录，这不是负责人删除的。你电脑上的内容照常可用、可以继续改，同步会自动重试；请告诉负责人或律所管理员联系 Kimi Work 客服核实（7 天内可以恢复）。”），事项页一条橙色告警（不锁定、不给“从我的电脑移除”）、成员页说明行、立即同步结果句；与“负责人已删除”两种分开。
- **0.12.0 实测**（`git show e885a24f` 原样 `member-log.ts`，用例 S6）：遇到 `deleted` 种类的成员事件，`verifyEventRow` 返回 null（种类不认识），`storeIncomingEvents` 计入 `bad`（同步引擎据此只告警 `member_event_rejected`），不抛错、不存、不影响同一批的其他行——即“按核验不通过”而不是“待定”。本批的声明不进同步段（只经中继 410 送达），0.12.0 内核碰不到它；0.12.0 对 410 本身按未知错误码处理（发件卡住、取历史退避），不崩。
- 出站闸门 `packages/egress-gate/src/share-relay.ts`：`delete` 请求加 `statement`，`deleteStatementShape` 逐字段核对（外层只 `p/sig/cert`；载荷九个字段、`kind = deleted`、事项编号与请求一致、事件体为空、链头是摘要、时刻格式；证书只收已知字段、PEM 公钥、设备与作者一致；签名格式），按固定字段**重拼**后作为请求体发出；不合格 `relay_statement_invalid` 不发。`docs/privacy/egress-paths.json` 该通道说明改写（路径不变，没有新目的地）；`residency.json` 同步改写。

### 3 接手 7 天内不能删、7 天软删除（SR-P1-1）
- 中继记控制成员来源与时刻（`MatterState.ctl`：first 最先登记 / handoff 移交 / claim 接手，按登记日志推出，重启一致）；控制来源是 claim 且接手不满 7 天 → 409 `{error:"delete_cooldown", until, control}`；运营撤销删除后同样 7 天。
- 7 天软删除：墓碑立即生效（读写 410，取新段、历史里不再出现，不能移交、接手），块与登记行保留 7 天；期内运营“按事项重置”（relay.reset）= 撤销删除、原样恢复（`restored` 记录，访问审计 `matter_restore`）；到期由清扫（每小时，及启动时；`purgeDeleted()`）删块、登记日志里换成占位登记、移交 / 重置记录删掉，访问审计 `matter_purge`，墓碑文件记 `purged`；之后不能撤销（重置回 410）。清除时删块后、压缩前中断：重启时有墓碑的事项不核对块，启动清扫补做。删除与清除的访问审计都记控制来源。
- 说法统一为“删除后 7 天内彻底清除”：回执（`matter-lifecycle.ts` `relayCopyOf` / `localCopyCopies`，备份口径改为“彻底清除后 14 天内”）、中软角色（`ai-authorization.ts` `SHARE_SYNC_SERVICE`）、界面（`OWNER_DELETED_TEXT`、移除确认框、`RELAY_COPY_RETENTION_TEXT`、数据去向兜底、Connections 两处）、运维手册 5.1 / 5.4、`residency.json`。`grep "已删除中软|中软上的副本|加密副本"` 逐处核对过，其余处说的是“中软保存加密副本”本身或“这次没删成”，与时限无关，未改。

### 4 中继上没有该事项时删除也写墓碑（SR-P2-1 / SR-3）
- 中继：事项不在（从没登记、刚被重置）时任何本所设备带声明删除即写墓碑，回 `{deleted:true, existed:false, registered:false}`；之后写入 410。别的租户的凭据只在它自己的租户里写墓碑（本所不受影响，用例 SR-4）。

### 5 放宽类判定要求签名目录 10 分钟内新鲜（SR-P2-2）
- `control-plane/governance.ts`：设备目录（含“内容未变”的同版本重签）记下签名的 `issued_at`；`services/departed.ts` `DEPARTED_FRESH_MS = 10 分钟`，`DepartedInfo.recent` = 签名、未过期且 10 分钟内签发（旧版本存下的没有 `issued_at` = 不新鲜）。
- K-3（移出已离开的负责人）与 `matters.relay_takeover`：不新鲜先同步一次控制面，仍不新鲜即拒 `departed_stale`（“这台电脑上中软确认他已离开团队的记录超过 10 分钟没有更新（刚才同步也没取到最新的）：联网后再移出 / 接手”）。收紧类照旧认任一来源。

### 6 回滚兼容（SR-P2-3）
- 墓碑放到 1.8.0 不读的 `t/<租户>/deleted.jsonl`；清除后的占位登记是 1.8.0 认的段登记形状（固定占位事项编号 `mat_00000000-0000-0000-0000-000000000000`），后跟一条该编号的重置记录——1.8.0 读回时把它当作被重置过的事项、不要求块存在。各接口拒收占位编号。第 74 批早期开发版写进登记日志的墓碑 / 空位行照样读回，读回时迁到墓碑文件、换成占位。
- **实测**（`git show e885a24f` 原样 1.8.0 中继代码，用例 SR-RB）：软删除期内回滚——律所照常可用，被删事项按原样可见；清除后回滚——律所照常可用（不 503），被删事项“没有”、可被重新登记；再升级回 1.9.0——墓碑照旧生效，回滚期间的写入与重新登记一律 410、按清除处理。影响与处置写进运维手册 5.4 末尾“回滚”。

## 用例（新增 / 改写）

| 文件 | 内容 | 结果 |
|---|---|---|
| `services/relay-api/test/b74-sr-hardening.test.ts`（新） | SR-1 接手后 7 天内删不了、7 天后软删除、运营撤销原样恢复、撤销后 7 天内不能再删、访问审计记来源；SR-2 换电脑同事接手 409、负责人新电脑照常删；SR-3 没有事项也写墓碑、待发段 410；SR-4 越权负例；SR-RB 真 1.8.0 回滚三段 | 5/5 |
| `packages/kernel/test/b74-sr-delete-statement.test.ts`（新） | S1 非负责人签的声明 → 只告警、不转只读、可写、不给删本机副本、改动按退避留着，运营撤销后同步恢复；S2 另一事项的声明 wrong_matter；S3 外所证书 signature；S4 中软上没有的事项留墓碑；S5 残余（链头不认识 → 原因未确认）；S6 0.12.0 原样代码实测；S7 纯函数 | 7/7 |
| 改写 | relay `b74-claim`（C1 改为“电脑全部吊销不开放”）、`b74-delete`（软删除、声明、占位、清除后字节）；kernel `b74-relay-delete`（墓碑另存带声明、7 天后清除、排队保存声明）、`b74-departed`（recent、K-3 departed_stale）、`member-offboarding`（旧律所体系不能自助接手）、`b73-team-matters` 与 `b74-share-basis` 各一行原话；egress `b74-share-relay-delete`（声明形状与重拼）；desktop `b74-relay-delete-ui`（异常删除告警、7 天说法、两种新拒绝原因）、`b74-share-basis-ui` 一行原话 | 见下 |

跑过：relay-api 全部 29/29；egress-gate 全部 143/143；desktop 全部 796/796；kernel `b74-* / b73-* / share-relay* / member-* / matter-lifecycle*` 139 个全过（其中 `b74-share-basis` 的 D-324 一条偶发失败：三跑一败，按记录时刻取“当前”的同毫秒并列，与本改动无关，属 FX2 / SR-P3-4 范围）；另跑 control-plane / cp-* / b48 / b51 / b56 / b62 / b63 / backup-purge / reminders-dispositions 等 16 个相关文件 112/112；control-plane `b74-relay-deploy` 4/4（运维手册口径）；`npx tsc -b tsconfig.check.json` 与 `apps/desktop npx tsc --noEmit` 干净。SR 原 PoC（`evidence/security-poc/poc-relay.test.ts`，改指本 worktree）四条攻击断言全部不再成立。

## 残余（写进交付报告）

1. D-330 已登记残余：控制成员离开后，事项内任一登记过段的成员可用改过的客户端抢先接手（同步受阻），7 天后可删中软副本；删除是 7 天软删除，期内运营可撤销；同事电脑因声明不是在册负责人签的而显示“异常删除”、不转只读。根治需中继核验成员链（下批）。
2. 负责人删除前刚改过成员、同事还没收到那条成员事件：声明的链头同事不认识，按“原因未确认”处理（安全方向；同事照常可用，但不会转为“负责人已删除”、界面不给“从我的电脑移除”——需负责人或运营确认后由律师另行处理）。
3. 负责人设备在删除之后、同事核验之前被吊销：同事按“原因未确认”处理（核验要求作者设备本机未吊销）。
4. 中软上没有该事项时，本所任一设备（带任意声明）都能为该随机编号写墓碑；同事看到的是“原因未确认”，运营 7 天内可撤销。
5. 只回滚中继代码到 1.8.0 期间：软删除期内的事项可见、已清除的可被重新登记、接手照旧认“电脑全部吊销”；重新升级后墓碑照旧生效（运维手册 5.4）。
6. 旧律所体系（无账号、无离开名单）不能自助接手已离所同事的同步管理，只能运营按事项处理。

## 提交（`claude/b74-fx1`，未推送）

| 提交 | 内容 |
|---|---|
| `771ffa54` | fix(relay)：D-330 第 1、3、4、6 条 + 中继侧第 2 条 |
| `8a889411` | fix(desktop)：两种删除说法分开、7 天说法 |
| `54f58c36` | fix(deploy)：运维手册 5.1 / 5.4（含回滚） |
| `0eb910fa` | fix(kernel)：D-330 第 2、5 条 + 接手口径 + 出站闸门与驻留面文档 |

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

**提交**：见下（第 1 项提交号回填）。

**风险 / 遗留**
- 1.9.0 之前就已离开的人，`at` 记为升级后第一次核对的时刻（控制面以前没记离开时刻）。
- 账号停用（disabled）也算离开：只收紧（不包新纪元），重新启用即恢复；但它同样能作为“在册负责人移出已离开负责人”“接手同步管理”的签名依据（D-313 原文含 disabled）。

# impl-FX8 进度（第 74 批 V48 安全审查第三轮修复，开发人 FX8）

- worktree：`.claude/worktrees/b74-fx8`，分支 `claude/b74-fx8`（基线 `a1f7326e`）；不推送。
- 范围：`09c-第74批安全审查-第三轮.md` 的 SR3-P1-1、SR3-P1-2、SR3-P2-1。
- **没有本机库迁移**（0091 未用）；控制面**没有新增状态字段**（1.8.0 只回滚代码照常读回）；没有放宽任何现有校验；模型路由、计费口径不变。

## 提交

| 提交 | 内容 |
|---|---|
| `24af855a` fix(cloud) | SR3-P1-1 云端：团队工作空间版本门、配置、控制台标记、部署模板与运维手册 |
| `9552594d` fix(kernel) | SR3-P1-1 新客户端对 426 `client_upgrade_required` 的说法 |
| `47ae65a9` fix(cloud) | SR3-P1-2 最后一个管理员账号（含停用）不能降级；重置前提算上曾为管理员的账号 |
| `c393513a` fix(kernel) | SR3-P2-1 导入授权记录时要求记录人此刻仍能写 |
| `46252fa6` fix(cloud) | SR3-P1-1 用例跟进（签名服务用例的登记带版本） |
| （本次）fix(cloud) | 协调人拍板：版本门的错误代码改用 0.12.0 认识的 `client_outdated`（+`scope: "team"`），新客户端按 scope 说团队版本 |

## SR3-P1-1 旧客户端仍会接管同事的任务 → 云端收口

**做法**（`services/control-plane/src/server.ts`）：`teamClientBelow / teamVersionGate`——团队工作空间（`kindOf(t) === "team"`，含律所版）里设备的客户端版本低于 `clients.team_min_version`（缺省 `TEAM_MIN_CLIENT_VERSION_DEFAULT = "0.13.0"`）时，`/v1/seat-token`、`/v1/relay-token` 答 426 **`client_outdated`**（`min_version`、`scope: "team"`，说明“团队共享需要 0.13.0 或更新的客户端：请升级”；最初用 `client_upgrade_required`，协调人拍板改用旧客户端认识的代码，见下节）。门在账号闸之后、签发限额计数之前（被拒不占限额）。个人工作室不受影响。顺带：全局 `clients.min_version` 原来只拦席位令牌，现在中继凭据同一口径（只收紧）。

**版本从哪来（核实）**：
- 用**设备记录上的 `client_version`**：内核每次同步第一步 `POST /v1/devices/register` 的请求体带 `client.version`（`ControlPlaneClient.register`，来源 `ZR_APP_VERSION`，桌面端 `main.cjs` 总以 `app.getVersion()` 传入，开发与打包都有）；请求体在设备签名覆盖范围内，控制面按版本变了或换了一天改写。升级 / 降级后下一次登记即更新（每次同步先登记，再取凭据）。
- **缺省按低版本**：没报版本（第 16 批之前的客户端，记 `legacy`）、记录里没有、格式不对（`CLIENT_VERSION_RE` 不过）一律拒。预发布后缀不参与比较（`0.13.0-beta.2` 视同 0.13.0）。
- **不用会话里的 `client`**：那是登录时的版本，升级后不重新登录就不更新，会误拦已升级的电脑。也没有专门的版本请求头。
- 未改过的旧客户端只会如实上报自己的版本（伪造需要改客户端；改过的客户端本来就不受 FX4 约束，不在这条的威胁范围内）。

**配置**：`clients.team_min_version`（x.y.z；不写即 0.13.0；只读配置、不进状态，每次启动按它；不合规启动即失败）——`scripts/cloud-serve.mjs` 校验与传入、`deploy/config/control-plane.example.json`、`CONTRACT.md`（云端与桌面）、`docs/运维手册.md` 的“v1.9.0 补充：团队工作空间的客户端最低版本”。控制台：运营设备表 `outdated`、本所设备表 `old_client` 对团队里低于要求的电脑同样标出；`/v1/ops/system` 的 `clients` 给出生效的 `team_min_version`。

**改用 `client_outdated` 的安全核实（读 `e885a24f` 原样代码）**——0.12.0 在“取席位令牌 / 中继凭据”收到 `client_outdated` 时：
- `ControlPlaneClient.call`（`client.ts:286`）只把 `min_version` 记进**内存**里的 `this.outdated`；取到席位令牌即清（`:412`），进程重启即没有。全库对它的读取只有：发起任务前的 `launchCheck`（只挡经中软的 AI 任务，`viaGateway`）、控制面 / 账号错误的说法、`account()` 抛错时附带版本。**没有吊销、没有清本机数据、没有退出模式、不写盘**；`device_revoked` 才进退出模式，与它无关。
- 席位一步只在 `seat_revoked` 时清席位令牌；`client_outdated` 只记进同步报告。中继凭据失败记 `credential_client_outdated`、5 分钟退避，团队页说“本所账号或许可暂时不可用，同事之间同步已暂停”（旧客户端改不了）。
- `ControlPlaneClient` 按 `identity.tenantId` 建、每个工作空间一个内核（`workspaces.switch` → `account.switchTo` 换档案重启），个人工作室的内核收不到这个 426（版本门只对团队），**不受影响**。
- 0.12.0 的实际说法（用 `e885a24f` 的 `launch-check.ts` 原样实跑）：“客户端版本过旧，AI 任务暂时不能开始：请升级到 0.13.0 或以上（本机的事项和文件照常可用）”；问答“客户端版本过旧，这次没有取得回答：请升级到最新版本”。HTTP 状态保持 426（0.12.0 只认代码）。
- 结论：只影响团队工作空间这台电脑的 AI 与同步并提示升级 → 改用 `client_outdated`。附带好处：0.12.0 一申领中继凭据（团队里 ≤ 6 小时）或续期席位令牌就记下“过旧”，自己新发起的经中软任务立即被挡；但**重启时恢复同事任务那条路不经 `launchCheck`**，旧席位令牌到期前（最长 96 小时）仍可能执行——运维手册写明先发 0.13.0、过渡期可临时把全局 `clients.min_version` 抬到 0.13.0。

**新客户端（0.13.0 起）的说法**（运营之后把 `team_min_version` 抬高时）：`ControlPlaneClient` 收到 `client_outdated` 且 `scope: "team"`（兼容 `client_upgrade_required`）记下最低版本并带 `team: true`；席位阻断原因与问答原因另带这份记录（`seatBlockReason / seatQaReason(step, outdated)`）；发起任务“团队共享需要 x.y.z 或更新的客户端，AI 任务与同事之间同步暂时不能用：请升级（本机的事项和文件照常可用）”；席位阻断、问答、账号与控制面错误、律师端同步一行都写“请升级”，不说成登录失效或等名额。

## SR3-P1-2 运营一人可撤掉正常律所的律所根 → 已修

**做法（取最小且可靠的一种）**：
1. `lastAdminAccount`：律所 / 团队里**最后一个管理员账号**（不论启用、停用、已移出）不能降级——运营代办（`/v1/ops/tenants/<tid>/members/<aid>/role`）与团队侧（`/v1/firm/members/<aid>/role`）共用 `demoteBlocked`；按邀请回到团队（`/v1/teams/join` 的恢复路径）同样不能把它改成别的角色（纵深防御）。改角色只有这三处、控制面没有删账号的路径，所以 1.9.0 起管理员账号不会从有变成没有，“此刻没有任何管理员账号”即“从没有过”。
2. 重置开通的前提另把**曾为管理员的账号**算进去：`created_via` 为 `founder_code`、`self`、`team_exit` 的账号建立时即管理员——覆盖 1.9.0 之前已经“先停用、再降级”的创始账号。
3. 平台停用（风控）照旧可以；“最后一名有效管理员”不能移出 / 停用（团队侧）照旧。

**为什么不选另两种**：新增“有过管理员”标记要回填、加状态字段（回滚 1.8.0 时会丢），也找不回 1.9.0 之前的历史；按审计核对“近 30 天有没有管理员被降级 / 移出”不可靠——`account.role` 的审计只记新角色（`admin: 0/1`），分不出“从管理员降级”与律师改助理，30 天后窗口过期，且要在重置时读审计文件。

**卡死恢复路径仍可用**：FX7 的场景（律所根登记在没有账号的电脑上，律所里一个账号也没有）两个条件都不成立，`QB-7 F3` 用例照旧通过。残余（如实）：1.9.0 之前由运营代建 / 邀请加入后提为管理员、又在 1.9.0 之前被“先停用再降级”成最后一名的账号，不在第 2 条的覆盖里。

## SR3-P2-1 降级成员倒填授权 → 已修

`packages/kernel/src/services/authorization-sync.ts` `writerAtRecording`：原来“按作者自报的链头判记录时能写”之后，只在“决定他现角色的链上事件写于记录时刻之前”才拒——两者都由作者给，倒填即可绕过。现在另按本机**当前**成员链要求记录人此刻仍是能写的在册成员（负责人、一起办、可签发），否则不收、记同步告警 `ai_authorization_rejected:…（记录人现在已不是这个事项能写的成员……）`；已收下的不回溯（`applyCurrentAuthorization` 照旧按已收记录取最新一条）。没有成员链的旧团队事项照旧按本机在册成员行（本来就是当前状态）。

## 用例与检查

- 新用例：
  - `services/control-plane/test/b74-sr3-team-min-version.test.ts` V1～V4（0.12.0 / legacy / 格式不对拒、升级放行、降级再拒、律所版；个人工作室不受影响；配置与全局最低版本拦中继凭据；控制台标记与系统概览）
  - `services/control-plane/test/b74-sr3-reset-admin.test.ts` R1（**PoC `poc-reset.test.ts` 的攻击路径转回归**：停用 200 → 降级 409 `last_admin` → 重置 409 `has_admin`，律所根仍在、没有重置流水）、R2（1.9.0 前已降级的创始账号）、R3（两名管理员）
  - `packages/kernel/test/b74-sr3-team-upgrade.test.ts` U1～U3（U3 真实控制面 + 内核：上报 0.12.0 的团队电脑取席位令牌一步为 `client_outdated`，估价被挡、原因是“团队共享需要 0.13.0 或更新的客户端：请升级（……重新登录不能解决……）”）
  - `packages/kernel/test/b74-sr3-authz-demoted.test.ts` D1～D4（D1 即 SR 描述的倒填场景；把修复撤回后实跑 D1 失败——修前收下、闸门放开）
  - `apps/desktop/test/b74-sr3-relay-text.test.ts`
- 既有用例跟进（团队电脑登记带版本）：控制面 `b72-workspaces-teams`、`b74-seat-wait-founder`、`control-plane`、`quota-audit`、`state-store`；`cp-signer`；内核 `test/cloud-cp.ts` 给内核环境加 `ZR_APP_VERSION: "0.13.0"`（桌面端总会带），`control-plane.test.ts` 的 0.9.3 改 0.13.3。
- 改用 `client_outdated` 之后复跑：控制面全部 + 签名服务 **324/324**；内核同一组 60 个文件 **230/230**（`b55-seat-reason` 的源码断言随新签名更新）；desktop **823/823**；两处 tsc 干净。
- 最初一轮：控制面全部 **314/314**；内核 b74-* 与授权 / 席位 / 控制面 / 账号 / 中继相关 60 个文件 **230/230**，另把其余所有用真实控制面的内核用例（14 个文件）跑过 **44/44**；desktop 全部 **823/823**；`cp-signer` 与 `legal-gateway` 的控制面联调 11/11；`npx tsc -b tsconfig.check.json` 与 `apps/desktop` 的 `tsc --noEmit` 都干净。

## 遗留（如实）

- SR3-P1-1 的存量窗口：1.9.0 上线后团队里 0.12.0 已签的席位令牌最长 96 小时、中继凭据 6 小时仍有效；恢复同事任务那条路不经版本检查。须与 0.13.0 同步分发，过渡期可临时把全局 `clients.min_version` 抬到 0.13.0（运维手册已写）。
- SR3-P1-2 残余见上（1.9.0 之前非创始路径的管理员被降级为最后一名）；审查建议的“重置两人复核”“撤根时通知管理员”本次没做（重置的新创始码本来就要开通专员发）。
- 本轮没有起本机栈做真实界面复测。

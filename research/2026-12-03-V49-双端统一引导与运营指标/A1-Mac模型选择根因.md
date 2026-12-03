# A1 Mac 客户端“选不了模型”根因（2026-12-03，V49）

> 范围：用户本机 Mac 正式包 0.13.1（连线上 legal.matetrip.cn，云端 1.9.0），当前档案 `<档案>`（个人工作室创始人，11-24 开通）。
> 方法：只读用户数据目录（未改动任何文件、未结束进程、未登录线上）；源码以 worktree `b75-model`（基于第 74 批终版 c09c904e）为准；线上只匿名取了 `/v1/meta`。
> 手机号、令牌、私钥一律未读出明文（密钥文件均为 `kwl-sealed/1` 封装，只看了字段形状与修改时间）。

## 0. 结论先行

1. **直接原因**：这台 Mac 当前档案对控制面的每个设备签名请求都被云端判 `device_auth_signature_invalid`（11-30 08:12Z 起每次都是，12-02、12-03 重新启动 0.13.1 后照旧）。云端只有在“目录里这台设备编号**有**未吊销的公钥、但与签名对不上”时才回这个代码（`packages/firm-trust/src/request-auth.ts:79-81`，公钥取自 `services/control-plane/src/server.ts:1483-1486` 的 `devicePub`）。也就是说：**云端目录里 `ten_<租户> / dev_<租户>_<成员>` 这个编号挂着的公钥，已经不是这台 Mac 上那把设备私钥对应的公钥**——两边分叉了。
2. **这台 Mac 一侧没有换过钥匙**（证据见 §1.3）：老格式档案没有 `device_id`，设备编号按确定性规则取 `dev_<律所>_<成员>`（`packages/kernel/src/devices.ts:456-457`、`index.ts:290`）；签名私钥只来自工作区 `keys/device.json`，这个文件 11-24 08:59（本地）开通时写下后再没改过；ensureDevice 只有在账本里没有本机设备行或 device.json 不在时才换钥（`devices.ts:467-475`）。0.13.1 ad-hoc 重签、钥匙串授权变化也没有换签名者：主密钥若解不开，内核会把工作区整体移开重建（新律所根、新账本），而现在的账本、律所根、device.json 都是 11-24 的原件，内核在正常打开账本写日志。
3. **云端为什么会分叉（机制，源码可证）**：控制面里能把“已登记、未吊销的设备编号”换成另一把公钥的唯一入口是 `POST /v1/devices/register`（`server.ts:5352-5386`）——它用**请求体里的证书公钥**核签名（不是目录里已登记的公钥），证书只要能链到这家律所的信任锚（律所根或账号设备签发钥），`existing.cert.signature !== cert.signature` 就直接覆盖目录（`server.ts:5381-5385`），**没有“同一编号换钥须经本人重新验证”的连续性检查**。再加上老格式档案的设备编号是确定性的（任何持有这家律所根、按同一律所 / 成员编号起内核的实例都会得到同一个编号：从备份恢复的临时密钥阶段、拷走工作区后 device.json 丢失重开的 rekeyed 路径、或云端侧该租户被重建后在另一台电脑重新开通），一旦另一个实例用同一编号登记了自己的钥，原电脑就永久验不过。
4. **不是第 68 批档案切换（换账号再换回）本身造成的**：换回路径（`account.login` 不签名重试 → `switchTo` → 新内核带会话交接启动，`index.ts:244-259`）不登记设备、不签证书、不碰云端目录；本机 11-26 07:06Z～11-30 08:12Z 之间 `<档案>` 档案根本没有启动过（日志空白），这期间本机起过的都是别的租户（kwlb62finalmac、kwlb63mac、kwlwin4584401818）。§3 的本机真实栈复现也证实：开通创始人 → 换另一账号 → 换回，换回后同步 `seat: accepted`、目录钥不变。11-30 的“换回”只是**第一次在分叉之后打开这个档案**，所以症状从这一刻开始出现。
5. **具体是谁在 11-26 07:06Z 之后用同一编号登记了另一把钥，Mac 侧数据定不了**：0.13.1 的 `KERNEL_CP_SYNC` 只记 `register_ok:false`，不记登记失败的代码（`client.ts:446`），`KERNEL_MODEL_CATALOG` 也不记失败代码。要定案须在云端查 `ten_<租户>` 的设备记录与审计：`dev_<租户>_<成员>` 当前证书的签发者（firm_root / account_ca）、`registered_at`、`client_version`、指纹，以及审计里 11-26 之后该编号的 `device.register` 记录（见 §6 待办）。无论是哪个实例，**根因是同一个：同一设备编号的公钥可以被静默替换，且客户端对“签名持续无效”没有任何识别与自愈**。
6. **为什么表现成“选不了模型”**：模型目录拉取失败时内核静默用缓存（`model-catalog.ts` 缓存永不过期、失败不对外报），缓存是 11-26 07:06Z 的 version 17（任务入口只有 `legal/k3`，K2.6 只在问答）；任务入口只剩一个选项时 `ModelPicker.tsx:43` 只渲染一个不可点的名字“K3”——律师看到的就是“不能选模型”，且没有任何“目录没更新 / 这台电脑要重新验证”的说明；账号状态仍是“已登录”（会话接口不核设备签名，`/v1/auth/me` 照常成功，所以 account-meta.json 12-03 还在更新），界面上没有任何入口能让律师自救。Windows 新登录的电脑设备编号是云端新分配的（`_D<n>`，账号设备签发钥直接签），签名一致，目录是最新版（任务入口有多个模型），所以正常。

## 1. 证据

### 1.1 本机档案与密钥（只读）

| 项 | 内容 |
|---|---|
| 顶层 `activation.json`（11-30 16:12 本地改写） | tid `ten_<租户>`、firm/member `<档案>`、kind `founder`、**无 `device_id`、无 `key_slot`** → 设备编号 = `dev_<租户>_<成员>`、主密钥格 = legacy（`userData/ledger-key`，11-23） |
| `<档案>/profile.json` | 同上（老格式） |
| `<档案>/keys/device.json` | `kwl-sealed/1`，**mtime 11-24 08:59**（开通时刻 00:59Z） |
| `<档案>/keys/firm-root.json`、`recovery-shares/*` | mtime 11-24 08:59 |
| `<档案>/keys/account-session.json` | 11-30 16:12（换回时随交接写入） |
| `<档案>/model-catalog.json` | 11-26 15:06（07:06Z）取到，此后未再更新 |
| `kwlwin4584401818/profile.json` | kind `member`、`device_id` `dev_kwlwin4584401818_kwlwin4584401818_D2`、`key_slot`（第 68 批新格式） |
| `kwlb62finalmac/`、`kwlb63mac/` | 只有 `keys/account-session.json`（11-26 07:06Z、09:36Z）——11-26 换账号时为别的租户留下的、未开通的会话 |

### 1.2 日志时间线（`<档案>/logs/kwl-*.jsonl`，只摘关键）

- 11-24 00:59Z 开通（KERNEL_STARTED），之后正常使用；11-24 18:56Z～11-25 00:04Z 一串 `cp_tls_verify_failed`（线上证书被覆盖那次，已知事件）。
- 11-26 01:14Z～06:55Z `KERNEL_MODEL_CATALOG fetch_failed`（伴随 `SAFE_LOG_REJECTED bad_field`，失败代码被安全日志丢弃，原因不可考）；07:06:18Z 内核重启后目录取到（缓存文件即此刻写入，version 17，签名 kid `cp-stg-2611d`）。
- **11-26 07:06:33Z** `KERNEL_PROFILE_SWITCH to:enroll` / `MAIN_PROFILE_SWITCH kind:auth`（换到别的账号）。**此后到 11-30 08:12Z 这个档案没有任何日志（没启动过）**。
- 11-27 00:46Z 另一个账号 `kwlwin4584401818` 在本机以账号设备签发钥登记为 `_D2`（MAIN_KEY_SLOT_ADOPTED）；11-28 00:07Z～02:49Z 同步正常，**11-28 03:05Z 起它自己的登记也开始失败**（register_ok:false，与本案无直接关系，可能是那个 CI 账号在云端被清理）。
- **11-30 08:12:43Z** 在 kwlwin 档案里用 <档案> 的账号登录 → `KERNEL_PROFILE_SWITCH to:existing` / `MAIN_PROFILE_SWITCH kind:session` → 08:12:44Z <档案> 内核带交接启动（`KERNEL_PROFILE_SESSION_HANDOFF`）。
- 08:12:44Z 起：`KERNEL_CP_SYNC register_ok:false seat:"none"`（每 10～17 分钟一次，至今）；`KERNEL_MODEL_CATALOG fetch_failed`（定时 + 手动多次）；`KERNEL_ACCOUNT_CALL_FAILED reason=device_auth_signature_invalid`（11-30 起约 40 次、12-02～12-03 43 次）。12-02 02:25Z、12-03 03:46Z 全新启动 0.13.1 依旧。
- 08:12:52Z `KERNEL_FIRM_NAME_SYNCED`、12-03 04:39Z `account-meta.json` 更新：来自 `/v1/auth/me`——它只核会话（`server.ts:5049-5060`），不核设备签名，所以“登录看着正常”。

### 1.3 为什么能断定 Mac 侧签名者没变

- 签名：`client.ts:283` `signDeviceRequest({ tid: this.d.tenantId, deviceId: this.d.device.deviceId, signer: this.d.device.signer })`；`device.signer` 来自 `ensureDevice` 读的 `keys/device.json`（`devices.ts:468-471`，软件签名者，没有钥匙串 / 安全芯片里的密钥）。
- 设备编号：`index.ts:290` 只在激活记录带 `device_id` 时用它，否则 `dev_${firmSlug}_${userSlug}`。
- 换钥只有两条：账本里没有本机设备行、或 device.json 不在（`devices.ts:467-475`，会重写 device.json）；暂存恢复（`applyStagedRecovery`，要求暂存文件，最后也重写 device.json）。device.json mtime 仍是 11-24 → 两条都没发生过。
- 主密钥（`ledger-key`，safeStorage 包裹）若因 ad-hoc 重签解不开，主进程会把工作区移到一边重建（`unreadable-data.cjs` / `key-slots.cjs:quarantineScope`），会出现新的律所根与账本；实际账本是 11-24 起的原件（1.9 MB、事项仍在）。

### 1.4 云端判定与能改目录公钥的入口

- `verifyDeviceRequest`：缺头 → `device_auth_missing`；时刻偏差 → `device_auth_stale`；`publicKeyFor` 返回 null（未登记或已吊销）→ `device_unknown_or_revoked`；**有公钥但验不过 → `device_auth_signature_invalid`**（`request-auth.ts:73-81`）。所以云端目录里确实有这个编号且未吊销。
- 签名覆盖的字节只有方法、路径、正文摘要、租户、设备、时刻、随机数（`request-auth.ts:24-39`），没有与档案格式相关的成分；同一个 0.13.1 安装包对其他账号签名正常 → 排除“字节不一致”。
- 控制面写 `t.devices` 的地方只有两处：账号设备自动登记（`server.ts:5233`，编号由 `nextDeviceId` 分配、且 `t.devices.has(deviceId)` 时拒绝，不会覆盖已有编号）和 `/v1/devices/register`（`server.ts:5384`，**证书链得上锚、签名用证书自带公钥核过即覆盖，不比对已登记公钥**）。另一处改证书的 `server.ts:6091-6098` 要求公钥相同。
- 内核早有“目录里本机公钥与本机不同”的告警（`governance.ts:788-793` `own_device_key_mismatch`），但它只在同步登记成功、取到目录之后才可能触发——分叉后登记与取目录都失败，这条告警永远到不了律师眼前；且账号签发钥签的证书在这里被整个跳过（`governance.ts:781-783`）。

## 2. “选不了模型”的链路

| 环节 | 代码 | 分叉后的表现 |
|---|---|---|
| 目录拉取 | `client.ts:892-897` `modelCatalogEnvelope` → 设备签名 `GET /v1/models` | 每次 401 `device_auth_signature_invalid` |
| 失败处理 | `model-catalog.ts:270-276` | 只记日志返回 `failed`，`doc` 保持缓存；**缓存无过期**（`loadCache` 读回即用，`state()` 只给 `source:"cache"` 和 `fetched_at`） |
| 对外 | `api/index.ts:2064-2083` `models.list` | 不带失败原因、不带“目录已过期”；`refresh:true` 失败也照样返回缓存 |
| 选择 | `api/index.ts:2085-2092` `models.select` | 按缓存目录判定；缓存里任务入口只有 K3 → 选 K2.6 会被拒“这个模型不能用于任务”（目录过期不是拒绝原因，而是缓存内容本身） |
| 界面 | `ModelPicker.tsx:40-43` | 任务入口只有一个选项 → 只显示静态“K3”，无下拉、无说明、无重试；`useModelCatalog`（`ModelPicker.tsx:94-102`）刷新失败被吞掉 |
| 账号 | `account.status` | `logged_in:true`、无 `login_required`——`device_auth_signature_invalid` 不在会话问题集合里，`onSessionProblem` 不触发 |

Windows 新登录的电脑：自动登记拿到云端新分配的 `_D<n>` 编号与账号设备签发钥证书，签名一致，`/v1/models` 正常，取到的是最新目录（任务入口有多个可选），所以下拉正常。

线上能力（匿名 `GET https://legal.matetrip.cn:8443/v1/meta`）：`api kwl-cp/2`、`min_client_version 0.5.0`、features 含 `device_auto_enroll`、`account_switch`、`device_share_confirm`、`catalog_epoch`，`account_device_ca.kid = acct-ca-stg-2611d`。（`https://legal.matetrip.cn/v1/meta` 443 端口回的是控制台页面，接口在 8443。）

## 3. 本机真实栈复现

真实控制面（`test/cloud-cp.ts`，带账号设备签发钥）+ 真实内核（`createKernel`，同一个数据根），全程经闸门的控制面通道；不碰用户数据目录。

- **复现 A（换账号再换回，排除）**：`packages/kernel/test/b68-account-switch.test.ts` 主路径——A 自助注册开通（第一个档案：无 `key_slot`、无 `device_id`，与用户的老格式档案同形）→ A 退出、在同一页用 B 登录 → 交接 `kind:auth` → 待激活内核为 B 开通（`key_slot` = 目录名）→ B 退出、用 A 登录 → 交接 `kind:session` 切回 A → A 同步 `seat: accepted`，云端 A 的有效设备数不变（“切回 A 不新登记设备”）。本批重跑通过（见 §7）。结论：档案切换不改 A 的设备编号、私钥、证书，也不改云端目录。
- **复现 B（分叉，即用户机器上的状态）**：`packages/kernel/test/b75-device-reverify.test.ts` 第 1 个用例——A 开通并同步成功后，把云端目录里 A 的同一编号换成另一把 Ed25519 公钥（等价于另一个持有这家律所根、按同一确定性编号起内核的实例登记了自己的钥）。旧代码下的表现可由源码直接推出、并与用户日志一致：之后所有走 `authDevice` 的请求（`/v1/models`、`/v1/policy`、`/v1/seat-token`…）都回 `device_auth_signature_invalid`；`account.status.logged_in` 仍为 true；`models.list` 不带任何原因、给缓存目录。（旧云端在这一步上 A 的登记会把目录“抢回来”——那就成了与另一个实例来回互相挤掉；用户机器上登记也失败，说明云端还拒了 A 的证书本身，见 §0 第 5 条。）
- 修复后的同一用例：A 的登记被云端答 `device_key_conflict`、目录不被静默改回 → A 当场转入 `device_reverify_required`（广播 `account.login_required`）→ `models.list.problem.code = device_reverify_required`、说明写“这台电脑在云端的验证已失效…请重新验证这台电脑”、列表内容不变 → 本人用密码登录（与验证码同一条路）→ `reverified: true`、云端目录换回 A 的公钥（本机密钥不变）→ 同步 `register: ok`、席位恢复、`models.list` 无 problem、`source: cloud` → 再次换钥而不带新会话 + reverify：仍 `device_key_conflict`。

## 4. 计费一致性核对（选中模型 → 网关 → 账本）

- 任务：`runs.start`（`api/index.ts:2405-2431`）`chosen = 请求里的 model ?? (记住的选择且在当前目录可用 ? 记住的 : catalog.defaultFor("task"))`，再 `catalog.check(chosen, "task")`，不过即拒绝并触发目录刷新（不换模型重发）；写进 `runs.model`，作为别名（如 `legal/k3`）带给 Agent，经本机闸门发到 legal-gateway。注意：记住的选择在**当前（可能过期的）目录**里不可用时会悄悄改用缺省——`models.list` 有 `selected_unavailable` 给界面提示，但本案里目录本身是过期缓存，律师看不出原因（修复后 `problem` 一并给出）。
- 追问：沿用上一轮 `runs.model`；老任务行没有 model 时 `|| "legal/k3"`（`api/index.ts:2411`）——这是一处对**第 66 批之前创建的任务**的写死回退，之后仍要过 `catalog.check`，不会绕过目录；本批不改（改需迁移数据），记为遗留。
- 问答：`chat.send` 取问答入口的选择（`qa-chat.ts`，缺省 `names.defaultAlias ?? DEFAULT_MODEL`，`qa-chat.ts:202,573`），同样只发别名。
- 网关按别名路由（`services/legal-gateway/src/routing.ts:438-458`：别名 → 路由表 targets 的 provider/model，上游型号不回客户端），逐请求计量记录带 `alias` 与实际 `upstream_model`（`services/legal-gateway/src/usage.ts:49-51,358-360`），计价按别名或按上游型号（`saleRatesFor`，`basis`），控制面 usage-ledger 存同一份，客户端“本人使用明细”读的也是它。
- **目录缺失时的回退**：`ModelCatalogService.defaultFor` 在目录里没有可用缺省时最后落到常量 `DEFAULT_MODEL = "legal/k3"`（`model-catalog.ts:51,233-238`），`models()` 在从未取到目录时用内置两项 `BUILTIN_CATALOG`（K3、K2.6）。这是“从未取到 + 没有控制面（开发形态 / 试用版）”的兜底，文档已写明；它决定的是**客户端发哪个别名**，网关仍按别名真实路由、真实计量，不存在“界面显示 A、实际走 B、账本记 C”的偷换：显示名、发出的别名、账本记的别名是同一个。但在本案中，这个兜底让律师在目录拉取失败时仍看见一个“K3”并能发起任务，而界面不说明目录已过期——修复里改为如实标出“目录没有更新成功”，不改变别名与计量口径（不新增任何回退）。
- 网关拒绝 `model_not_allowed / model_disabled / model_not_routed / price_unconfigured / upstream_unavailable` 时内核会触发目录刷新（`isModelRejection`），不会自动换成别的模型重发。

## 5. 修复方案

### 5.1 防止再分叉（云端）

`POST /v1/devices/register`：已登记、未吊销的编号再登记时，**公钥（签名或加密）与已登记的不同**，除非同时满足：带 `reverify: true`、带本账号**新鲜**的桌面会话（10 分钟内建立、会话账号就是证书上的成员、同一租户），否则回 `409 device_key_conflict`，不覆盖目录。满足时覆盖、目录版本 +1、记审计 `device.rekey`、出告警“这台电脑重新验证后换了密钥”，并把会话绑到这台电脑。

### 5.2 自愈（客户端）

- 内核识别“这台电脑的设备签名在云端持续无效”：自上次登记成功以来，设备签名请求累计 2 次回 `device_auth_signature_invalid` / `device_key_conflict`，或登记回 `cert_invalid` → 置账号问题 `device_reverify_required`（持久化，重启后仍在），`account.status` 如实给出 `login_required`、原因与说明。
- 重新验证：律师在重新登录页用**手机号 + 验证码**（或密码）登录（这个状态下不走“只填验证码”——那条要靠设备签名反查手机号）。`account.login` 遇到同一账号、签名无效 → 不签名登录拿到新会话 → 立即以 `reverify: true` 带新会话登记本机证书 → 成功即清除问题、同步、刷新模型目录；云端仍拒（如证书已链不上云端锚）→ 如实说“这台电脑无法自动恢复，请联系客服”，不假装成功。
- 观测：`KERNEL_CP_SYNC` 加 `register_code`、`KERNEL_MODEL_CATALOG` 加 `code`（只记代码）。

### 5.3 模型选择器如实

- `ModelCatalogService` 记最近一次拉取失败的代码与时刻；`models.list` 返回 `problem: { code, text, cached_at }`（拉取成功即清除）。
- `ModelPicker`：目录有问题时，无论有几个选项都显示提示（“模型列表没有更新成功：……”）与“重试”；单选项时也不再是静态文字而是带提示的按钮。不写死任何模型、不新增回退。

## 6. 待办（需云端 / 运维配合，本批代码之外）

1. 运维在控制台或库里查 `ten_<租户>` 的 `dev_<租户>_<成员>`：证书签发者、`registered_at`、`client_version`、证书指纹；审计里 11-26 07:06Z 之后该编号的 `device.register` / `device.auto_enroll`。据此定“是谁登记了另一把钥”。
2. 线上部署含 5.1 的云端版本后，用户这台 Mac 升到含 5.2 的客户端，在重新登录页用手机验证码重新验证即可恢复；若云端回 `cert_invalid`（律所根在云端已变），须客服处理（重置该租户的设备记录或改为账号设备签发钥登记新编号）。

## 7. 实施与验证

提交：`ae07d687`（分支 `claude/b75-model`，基于 c09c904e，未推送）。共 18 个文件，约 +210 / −32。

| 处 | 改动 |
|---|---|
| `services/control-plane/src/server.ts`（`/v1/devices/register`） | 已登记、未吊销的编号再登记而公钥不同：须 `reverify: true` + 本账号 10 分钟内新建的桌面会话（同一租户、就是证书上的成员），否则 `409 device_key_conflict`、目录不动；通过则换钥、审计 `device.rekey`、告警。同钥换证（续期、律所根换发）照旧 |
| `packages/kernel/src/control-plane/client.ts` | 自上次登记成功以来累计 2 次 `device_auth_signature_invalid`，或登记被拒 `device_key_conflict` / `cert_invalid` → `onDeviceAuthBroken`；新增 `reverifyDevice(session)`；`KERNEL_CP_SYNC` 带 `register_code` |
| `packages/kernel/src/index.ts` | `onDeviceAuthBroken` → `markAccountProblem("device_reverify_required")`（持久化、广播 `account.login_required`、席位停用）；`KERNEL_MODEL_CATALOG` 带 `code` |
| `packages/kernel/src/api/index.ts` | `account.login`：同一账号且签名无效 / 已处于“需要重新验证”→ 用这次新会话 reverify，成功返回 `reverified: true`，失败撤销会话并如实报错（证书链不上 → `device_reverify_failed`，请联系客服）；`models.list` 返回 `problem { code, at, cached_at, text }` |
| `packages/kernel/src/services/model-catalog.ts` | 记最近一次拉取失败（取到即清除）；`problem()`、`catalogProblemText`、`catalogErrorCode`；列表内容与缺省规则不变 |
| `packages/kernel/src/account-session.ts`、`packages/safe-log/src/events.ts` | 新原因码与说明；`KERNEL_DEVICE_REVERIFY` 事件 |
| `apps/desktop`（ModelPicker、Home/Composer、ScenarioStart、Chat、Relogin、lib/account、样式） | 目录有问题时选择器即使只有一项也可点开，看说明与“重试”（按钮上一个提示点）；ScenarioStart 只有一项但有问题时也显示；重新登录页“这台电脑需要重新验证”，此时不走只填验证码 |

用例：

- 新增 `packages/kernel/test/b75-device-reverify.test.ts`，3 个用例全过：①真实控制面 + 内核：分叉 → `device_key_conflict`、目录不被静默改回 → `device_reverify_required` → `models.list.problem` → 密码登录 `reverified` → 目录换回本机公钥、同步 `register: ok`、席位恢复、目录无 problem → 再次换钥无新会话仍 409；②目录失败原因与说明；③旧云端只回签名不符时的 2 次阈值、登记成功清零、`device_key_conflict` 当场判定。
- 相关回归（kernel：b68-account-switch、b68-profiles、b66-model-catalog、b44-account、b63-phone-login-account、b71-device-choice、b72-device-share-confirm、device-recovery、b74-founder-code-account、b47-qa-model-choice、b47-account-disabled-model、b62-registration-account；services/control-plane 全部；packages/safe-log、firm-trust 全部；apps/desktop/test 全部）：**1239 / 1239 通过，0 失败**。第一轮有 3 个桌面静态用例失败（样式用了未定义的 `--radius-sm` 令牌与回退值、Relogin 源码匹配），已改用 `--r-sm` / `--r-full` / `--status-warning-bg-soft` / `--status-warning-solid`，并在 `b64-window-auth.test.ts` 的匹配里加上新前缀后全过。
- 类型检查：根 `tsc -b tsconfig.check.json` 与 `apps/desktop` `tsc --noEmit` 均无错误。

尚未验证：

1. 用户这台 Mac 的实际恢复：须线上部署含本提交的云端、Mac 装含本提交的客户端后，在“这台电脑需要重新验证”页用手机号 + 验证码登录。若线上回 `cert_invalid`（云端这家律所的锚已变），客户端会如实提示联系客服，须运维处理。
2. 分叉的具体触发者（§0 第 5 条、§6 第 1 条）：要看云端设备记录与审计。
3. 短信验证码这条路在本机用例里用密码代替（同一段代码：都是不签名登录 → reverify）；Windows 实机、打包后的 Electron 界面没有跑。
4. 遗留：追问沿用老任务时的 `|| "legal/k3"`（§4）；11-26 与目录失败同时出现的 `SAFE_LOG_REJECTED bad_field` 是哪条事件的哪个字段被拒，本批没有查清（不影响结论）。

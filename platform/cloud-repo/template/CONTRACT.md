# 云端与桌面客户端的接口契约（`kwl-cp/2`）

本仓库（云端）与桌面客户端（Windows / macOS，仓库 `kimi-work-legal-desktop`）各自发版。下面这些是**客户端写死依赖**的东西：改动它们会让已装的客户端失效。
运维升级云端前，先看本页“变更规则”。

## 1. 版本与兼容

| 项 | 现值 | 说明 |
|---|---|---|
| 接口版本 | `kwl-cp/2` | `GET /v1/meta` 返回 `{api, min_client_version, registration}`；第 62 批起另有 `registration_policy`、`sms_available`、`features`（客户端据此判断是否显示手机号与邀请码，缺这些字段即按旧流程）。第 53 批 D-218 起不再有 `staff_mfa` |
| 客户端最低版本 | 控制面配置 `clients.min_version`（缺省不限） | 低于它的客户端登录、注册、取席位令牌（v1.9.0 起另含中继凭据）得 426 `client_outdated`，客户端提示“请升级到 x.y.z 或以上” |
| 团队工作空间的客户端最低版本（v1.9.0） | 控制面配置 `clients.team_min_version`（缺省 `0.13.0`，只读配置） | 团队工作空间（kind = team，含律所版）里低于它的电脑（按设备登记时上报的 `client.version`；没报版本按低版本）取席位令牌、中继凭据得 426 `client_outdated`（+`min_version`、`scope: "team"`；用旧客户端认识的代码，0.12.0 据此提示升级），说明“团队共享需要 x.y.z 或更新的客户端：请升级”；个人工作室不受影响 |
| 共享契约包 | `packages/firm-trust`、`packages/seat-token`、`packages/keys`、`packages/design-tokens` | 两端共用同一份源码（来源 monorepo，见 `SOURCE.json`）；CI 的 `npm run verify:source` 确认这里没被单独改过 |

**变更规则**
1. 只加不改：新增接口、新增可选字段、新增错误码可以随时发；客户端对不认识的字段一律忽略。
2. 改名、删字段、改语义、改签名格式 = 破坏性变更：先发能同时处理新旧两种的客户端，等 `clients.min_version` 抬到那一版之后，再在云端去掉旧的。
3. 给客户端新增一个要调用的控制面路径，要同时改客户端的通道白名单（`egress-gate/src/cp-relay.ts`）与出站登记表并发新客户端；只给网页控制台用的接口（`/v1/ops/*`、`/v1/firm/*`、`/v1/me/*`、`/v1/auth/reauth`）不受此限；`/v1/auth/mfa/*` 自 V55 起恢复（只给网页控制台，D-218 期间回 410）。这些接口对任意来源 IP 开放，由账号会话与角色权限鉴权（不再有运维网段）。

## 2. 客户端会调用的控制面路径（白名单，方法 GET/POST/PUT/DELETE）

```
/v1/enroll                       /v1/devices/register            /v1/directory          /v1/license
/v1/tenant-salt                  /v1/seat-token                  /v1/policy             /v1/connectors[/{id}]
/v1/drafts[/drf_<16 hex>[/signatures|/publish]]                  /v1/anon-matters/{id}
/v1/devices/{id}/revoke          /v1/seats/{uid}/revoke          /v1/quota              /v1/quota/cap
/v1/support-token                /v1/notify-token                /v1/relay-token
/v1/auth/{register|login|logout|me|password|password-reset/request|password-reset/confirm|sms/send|phone}   /v1/meta（第 62 批：注册策略能力字段；第 63 批另有 phone_login、phone_bind）
/v1/auth/sessions/ses_<16>/revoke                                /v1/auth/devices/{id}/unbind
/v1/audit?after=<n>&limit=<n>
/v1/activation/redeem            /v1/join-requests               /v1/join-requests/jr_<16>/{fetch|approve|reject|withdraw}
/v1/invitations                  /v1/invitations/act_<16>/revoke
/v1/team/roster（第 73 批 v1.8.0：GET，本人账号会话 + 设备签名）
V55 起（均为设备签名；`/v1/meta` 的 features 有对应能力才调）：
/v1/firm-governance              /v1/notices[/{id}/read]         /v1/matter-confirmations[/{id}/{confirm|reject|withdraw}]
/v1/join-requests/{id}/check     /v1/devices/{id}/receipt        /v1/firm-records/{office|labels}
/v1/audit/heads                  /v1/member-removals             /v1/anon-matters/{id}/ai-block
/v1/escrow-uses
/v1/escrow-custody
/v1/late-events                  /v1/directory-conflicts         /v1/firm-records/device-counts
/v1/device/key-wipe[/done]       /v1/usage/refunds               /v1/anon-matters/{id}/search-block
```
请求头只放行 `x-kwl-tenant`、`x-kwl-device`、`x-kwl-ts`、`x-kwl-nonce`、`x-kwl-sig`（设备签名，时钟偏差 5 分钟）与 `x-kwl-session`（账号会话）。请求体至多 256 KiB，应答至多 8 MiB。

第 63 批（客户端 0.4.0 起使用，旧客户端不受影响）：`/v1/auth/login` 可给 `{ phone, sms_code }`（不给 email/password）做手机号验证码登录；`/v1/auth/sms/send` 的 `purpose` 增加 `login`（手机号须已绑定账号，否则 404 `phone_not_registered`、不发短信）与 `bind`（要账号会话）；`POST /v1/auth/phone` 绑定 / 更换手机号（换绑要 `password`）。能力字段：`/v1/meta` 的 `features` 含 `phone_login`、`phone_bind`，`registration_policy.phone_login` / `phone_bind` 为当前是否可用。详见 monorepo `docs/contract-b63-phone-login.md`。

第 73 批（v1.8.0，客户端 0.12.0 起使用）：`GET /v1/team/roster` → `{ ok, tid, members: [{ member_slug, name, role, status, seat }] }`，`role` 与 `/v1/firm/members` 同一口径，`status ∈ active|disabled|removed|left`，`seat` 为此刻是否占有席位（只有 true / false；没有席位的成员领不到中继凭据，同步不了）；不含邮箱、手机号、账号编号、设备与席位编号；按姓名排序；个人空间 403 `team_only`；会话与设备不是同一成员 403 `session_member_mismatch`，网页会话或会话已绑别的电脑 401 `session_invalid`。能力字段：`/v1/meta` 的 `features` 含 `team_roster`。共享中继（`services/relay-api`）自 v1.8.0 起为标准服务：端口 8446、与控制面同一张证书，客户端地址只来自 `release.json` 的 `relay_base` / `relay_pins`（`/v1/meta` 不下发地址）。

## 3. 令牌与签名格式

| 名称 | 形态 | 谁签/谁验 |
|---|---|---|
| 账号会话 | `kws1.ses_<16>.<43 位 base64url>` | 控制面签发（只存摘要）；桌面端放 `x-kwl-session`，网页放 `Authorization: Bearer` |
| 席位令牌 | `zst1.<载荷>.<Ed25519 签名>`，含 `aud` | 签名服务签发；网关/检索/分发离线验签（公钥 = release.json `seat_keys`） |
| 支持/通知/中继专用凭据 | 同上，`aud` 分别为 support/notify/relay | 同上 |
| 签名信封类型 | `kwl-quota-view`、`kwl-license`、`kwl-device-directory`、`kwl-device-revoked`、`kwl-firm-policy`、`kwl-firm-policy-current`、`kwl-firm-connector`、`kwl-firm-connectors`、`kwl-tenant-salt`、`kwl-cp-audit-page`、`kwl-firm-governance`、`kwl-audit-heads`、`kwl-key-wipe`（V55）、`kwl-invite-mac/1` | 签名服务用控制面文档签名私钥签；客户端用 release.json `control_plane_keys` 验 |
| 入组与批准字节格式 | `joinProofBytes`、`joinMacBytes`、`approvalMacBytes`、`firmBundleBytes`、`joinCheckCode` | `packages/firm-trust/src/onboarding.ts`，任何改动两端同时发 |

**V55 用途标签**：模型请求头 `x-kwl-purpose-tag`（设备钥签名，格式与封闭清单在 `packages/firm-trust/src/purposes.ts`）。网关缺省过渡：没有标签的旧客户端照收并计数；清单外的用途 403 `purpose_not_allowed`，签名或内容对不上 403 `purpose_tag_invalid`。
**V55 中继成员链**：`POST|GET /v1/relay/matters/{mid}/chain`。交过链的团队事项，只有链上现任且可写的成员能写（403 `not_matter_member` / `matter_role_readonly` / `matter_owner_required`）；没交过链的照旧规则（旧客户端不受影响）。删除团队事项要先有风控确认（409 `delete_confirmation_required`）。有链之后已移出的人读也拒（403 `not_reader`），离开团队的人 403 `not_matter_member`。首次交链可分批：应答 `established:false` 表示还在收，没有生效。
**V55 服务间接口**（中继 → 控制面，服务凭据，同一地址）：`POST /v1/relay-ops/authorize`（运营动手前逐次核对，问不到不做）、`POST /v1/feed/relay-events`（删除执行后报告，落盘重试）。须先升级控制面再升级中继。
**V55 隔离**：治理文件 `isolations` 里名单外的成员，共享中继一律 403 `matter_isolated`（服务间订阅 `isolated_matters`，不新鲜照拦）。撤销走 `POST /v1/matter-confirmations` 的 `release_isolation`，中继按成员链核提出人当过负责人。
**V55 移出与清除**：治理文件 `erase_removed`（`{matter_id, uid, events, by, at}`）列出风控允许清除的；客户端按这次移出的 `event_id` 精确匹配，治理文件过期即不算。
**V55 恢复份额状态**：`POST /v1/escrow-custody` 体 `{ state: "pending"|"settled", at: ISO 时间, proof }`，`proof` 是律所根对 `custodyBytes(state, at)`（`packages/firm-trust`）的签名；须管理员电脑且持有律所根（403 `firm_root_required`），`at` 不晚于服务器时间 10 分钟，早于已收到的状态时回 `{ ok, stale: true }`、不改。治理文件 `escrow_custody` 带下去后，未交给保管人之前本所各电脑都不建团队事项。
**V55 电脑收到确认**：`POST /v1/devices/{id}/receipt` 与网页 `POST /v1/me/devices/{id}/receipt` 体 `{ answer: "mine"|"not_mine" }`。`not_mine` 会撤销那台电脑。403：`receipt_older_device`（登记得更晚的电脑不能否认先来的）；409：`receipt_same_device`。本人开了“新电脑先确认”的，网页上不能答 `not_mine`（只能在已登录的电脑上做）。
**V55 设备换钥**：`kwl-gateway-feed.devices[]` 里换下来的旧签名钥带 `old: true` 与 `old_at`（换下时间）；中继验历史成员链时，旧钥只对 `old_at` 之前的签名有效。没有 `old_at` 的旧订阅按现行钥处理。
**V55 支持服务**：`GET /v1/support/packages`、`DELETE /v1/support/packages/{工单号}`（席位凭据，只认本机传的）。
**V55 通用办公**：附件不收图片（400 `office_attachment_image`）；团队要按人开通（领租约 403 `office_not_allowed`）。

## 4. 错误体与错误码

错误体一律 `{ "error": { "code": "...", "message": "中文说明", ...附加字段 } }`。客户端按 `code` 分支（`message` 只作兜底显示）：

- 账号：`auth_invalid`、`account_locked`(+`retry_after_s`)、`account_disabled`、`registration_closed`、`code_required`、`code_invalid`、`email_invalid`、`email_taken`、`member_taken`、`password_weak`(+`rules`)、`session_required`、`session_invalid`、`session_expired`、`session_member_mismatch`、`device_limit`、`device_mismatch`、`rate_limited`、`client_outdated`(+`min_version`；v1.9.0 起团队工作空间的版本门另带 `scope: "team"`)、`staff_client_forbidden`
- 设备与许可：`device_revoked`(+`notice`)、`device_auth_stale`(+`server_time`)、`license_expired`、`no_seat`、`admin_required`、`cap_invalid`
- 网关：401 `seat_token_missing`、`seat_session_inactive`；402 `quota_exhausted`、`quota_cap_reached`、`quota_burst`、`quota_seat_limit`、`price_unconfigured`；429 `upstream_busy`(+`Retry-After`)；502/503/504 `upstream_*`

## 5. 主要字段

- `AuthResult = {session_token, session:{sid,kind,idle_expires_at,restricted}, account:{aid,email,name,role,tid,org:{slug,name},device_limit}, onboarding:{state, firm, member, tid, device_id, claim, devices}}`，`state ∈ ready|needs_founder_setup|needs_device_join|device_limit|device_mismatch`。
- 额度视图 `kwl-quota-view`：`firm{used_ratio,remaining_ratio,in_flight_ratio,paused,cap_pct,boost_pct,legacy_used_ratio}`、`burst{hours,pct,used_ratio,resets_at}`、`own{used_ratio,denominator,estimated_rows}`、`history[]`、`models[]`、`by_member[]`（管理员/合伙人）、`unreconciled_leases`、`own_recent[]`（v1.0.6 起，**新增字段、向后兼容**：本人本期最近 20 条使用明细 `{at, kind: "qa"|"task", alias, label, tokens_in, tokens_cached, tokens_out, charge, unit, value_cny, outcome, partial, estimated}`，不含请求内容与事项；旧客户端忽略）。
- `PUT /v1/quota/cap` 体：`{monthly_cap_pct: 1–100 | null}`。

### 个人工作室的云端设备凭据恢复

- `/v1/meta.features` 含 `device_credential_recovery` 时，支持 `POST /v1/auth/devices/recover`。`POST /v1/auth/login` 可带 `recovery_workspace: {tid, member_slug}`，云端仅在当前凭据认证的人拥有该有效成员身份时选择它。
- 恢复需要直接通过绑定手机验证码建立的桌面会话，创建时间不超过十分钟。请求传 `{device_id, sign_pub, enc_pub, proof}`，其中 `proof` 由候选签名密钥签 `deviceRecoveryProofBytes`，绑定租户、账号、会话、设备编号和双公钥。恢复仅适用于本人的个人工作室中已登记、未吊销的设备。
- 成功返回 `kwl-device-enroll` 签名信封，保持设备编号，签发 `account_ca` 云端设备证书，保留登记日期与名称，并把当前会话绑定到设备。团队根权限继续依赖律所根。当前会话可用相同公钥重取本次证书，已有设备会话被替换。
- 设备满额返回 `409 device_limit`，带 `devices`、`this_device`、`device_limit`、`limit_kind: "signed_in"`。允许用同一个会话让另一台电脑退出后重试。`device_recovery_sms_required` 表示要重新通过短信登录，`device_recovery_unavailable` 表示当前工作空间需要按管理流程恢复设备授权。
- 每次换证把设备的席位及各服务专用令牌签发时间下限纳入 `kwl-gateway-feed.device_credential_cutoffs`。接收端用 `(tid, device_id)` 匹配，拒绝 `iat` 早于下限的凭据，签名订阅中暂时缺少该字段时保留已收到的下限。部署时先更新全部接收服务，再开放控制面换发。控制面配置 `device_credential_recovery: false` 可暂停新换发，已签发设备证书与订阅中的凭据撤销继续生效。

## 6. 模型网关

- `POST {gateway}/v1/chat/completions`（OpenAI 兼容，流式 SSE）：`Authorization: Bearer <席位令牌>`，`x-kwl-data-level`、`x-kwl-anon-matter`（无事项问答）、`x-kwl-request-id`（闸门编号，用于对账）。
- 模型别名写死在客户端：`legal/k3`（主任务）、`legal/k2.6`（子任务）。运营在控制台改的是“别名 → 上游与型号”，**别名本身不改名**。
- 计量：每个请求一条账，按网关请求编号去重；上游没给 usage 时按已转发内容估算并标“估算”；服务出错（未写出内容，或写到一半上游出错）不扣律师额度，后者只记成本供对账。

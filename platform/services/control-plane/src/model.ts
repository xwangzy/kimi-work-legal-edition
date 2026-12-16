/**
 * 控制面的数据结构与常量：租户、设备、席位、开通码、团队邀请、服务选项。server.ts 与 routes/ 共用。
 */
import { type AccountRecord } from "./accounts.ts";
import { ActivityBook } from "./activity.ts";
import { type AdminSignature, type AnonMatterSummary, type AuditDailyHead, type CpEnvelope, type DepartedReason, type FirmBundle, type FirmConnectorDoc, type FirmPolicyDoc, type LicenseBody, type SignedFirmConnector, type SignedFirmPolicy } from "@zr-legal/firm-trust";
import { type AuditLog } from "./audit-log.ts";
import { type BillingState } from "./contracts.ts";
import { type ConsoleMfaPolicy, type StaffRecord } from "./staff.ts";
import { type ControlPlaneKeys, type CpSigner, type SeatAudience } from "./signer.ts";
import { type DeviceCertificate } from "@zr-legal/keys";
import { type GovernanceState } from "./governance.ts";
import { type PlatformRole } from "./rbac.ts";
import { type QuotaState } from "./quota.ts";
import { type ResearchSource } from "@zr-legal/research-contract";
import { type Server } from "node:http";
import { type StateStore } from "./state-store.ts";
import { type SubmailOptions } from "./sms.ts";
import { UsageBook } from "./usage-ledger.ts";
import { bootstrapRouting } from "./routing.ts";
import { createHash, generateKeyPairSync } from "node:crypto";

/**
 * 开发与测试用：生成控制面的密钥（生产在签名服务 cp-signer，公钥随客户端与网关构建固定）。
 * `audiences: true` 另为支持、通知、中继各生成一把受众席位密钥（A-8 按受众拆分）。
 */
export function devControlPlaneKeys(o: { audiences?: boolean; accountCa?: boolean } = {}): ControlPlaneKeys {
  const e = generateKeyPairSync("ed25519");
  const s = generateKeyPairSync("ed25519");
  const keys: ControlPlaneKeys = { envelope: { kid: "cp-dev1", ...e }, seat: { kid: "seat-dev1", ...s } };
  if (o.audiences) keys.seatAudiences = { support: { kid: "seat-support-dev1", ...generateKeyPairSync("ed25519") }, notify: { kid: "seat-notify-dev1", ...generateKeyPairSync("ed25519") }, relay: { kid: "seat-relay-dev1", ...generateKeyPairSync("ed25519") } };
  // 第 66 批（V40，D-292）：账号设备签发钥（个人账号新电脑直接登录；不给 = 仍走批准）
  if (o.accountCa) keys.accountDeviceCa = { kid: "acct-ca-dev1", ...generateKeyPairSync("ed25519") };
  return keys;
}
export interface DeviceRecord {
  cert: DeviceCertificate;
  registered_at: string;
  revoked_at: string | null;
  /** 同一设备号换证后，云端各服务接受该设备席位凭据的最早 iat（Unix 秒）。 */
  min_credential_iat?: number;
  /** 客户端版本（v9.3 P3 版本分布统计；随签名的登记请求上报）与最近一次报到的日期（只到日，避免每次同步都改写状态）。 */
  client_version?: string;
  client_seen_on?: string;
  /**
   * 第 70 批（V44）：律师给这台电脑起的名字（“办公室 iMac”）。只有律师自己填的这一串上云——不读主机名、不读系统用户名；
   * 1～20 个字（去首尾空白、连续空白并成一个，不含控制字符与方向控制符）；没起过为缺省。
   */
  name?: string;
  /**
   * 第 75 批（V49，S-4）：这台电脑上报“握着律所根”（律所根签名证明核过）与它导出过几份带律所根的恢复包（只有计数）、最近一次上报的日期。
   * 没有 = 不持有，或客户端较旧（不上报）。运营控制台据此判律所根单点风险（只用计数，不含任何内容）。
   */
  root_held?: { packaged: number; seen_on: string };
}
export interface SeatRecord {
  sid: string;
  uid: string;
  assigned_at: string;
  revoked_at: string | null;
}
export interface DraftRecord {
  draft_id: string;
  kind: "policy" | "connector";
  doc: FirmPolicyDoc | FirmConnectorDoc;
  admin_signatures: AdminSignature[];
  created_by: string;
  created_at: string;
  published_at: string | null;
}
/**
 * 开通码 / 邀请码记录（第 13 批，设计 docs/design/开通与成员入组设计-v1.md）：只存码的 HMAC 与认领凭据的摘要。
 * 状态：open（未兑换）→ claimed（已兑换，认领凭据有效；同一码在消费前可再兑换一次，旧凭据作废）→ consumed（创始：律所根已登记；
 * 成员：入组申请已批准）；revoked / 过期不再接受。成员显示名只留到消费为止（之后清空，云端不长期保存姓名）。
 */
export interface ActivationRecord {
  id: string;
  code_mac: string;
  kind: "founder" | "member";
  member: { slug: string; name: string | null; role: "admin" | "partner" | "lawyer" | "assistant" };
  created_at: string;
  expires_at: string;
  /** 发码者：运营（经运营接口为运营编号 op_…；进程内调用为 "ops"）或管理员设备编号。 */
  created_by: string;
  status: "open" | "claimed" | "consumed" | "revoked";
  claim_hash: string | null;
  claimed_at: string | null;
  consumed_at: string | null;
  /** 同一认领提交入组申请的次数（被拒后可重提，至多 3 次）。 */
  join_attempts: number;
  /** 首次兑换时刻与兑换次数（复核 A-04：只在首次兑换后 10 分钟内、尚未提交申请或登记根之前可再兑换，覆盖“应答丢失重试”）。 */
  first_claimed_at?: string | null;
  redeem_count?: number;
  /** 第 44 批：由账号登录生成的认领（没有码可兑换；成员新设备入组时预先分配了设备编号）。 */
  via_account?: string;
  device_id?: string;
}
/** 告警（第 44 批，主文 §4.3）：额度阈值、上限、用完、异常消耗、上游不可用、设备异常。 */
export interface AlertRecord {
  id: string;
  at: string;
  /** usage_missing（第 62 批）：上游没给真实用量、按估算记的请求（不计入额度，待对账）——持续出现说明上游或网关的用量采集有问题，额度会被绕过。 */
  kind: "threshold" | "cap" | "exhausted" | "anomaly" | "route_down" | "device_flag" | "usage_missing" | "new_device" | "refund_pending" | "upstream_price" | "directory_conflict";
  level: "info" | "warn" | "critical";
  tid: string | null;
  aid: string | null;
  provider: string | null;
  pct: number | null;
  message: string;
  acked_at: string | null;
  acked_by: string | null;
}
/** 成员入组申请：成员设备提交公钥，管理员本机核对核对码后用律所根签发证书，经此送达。 */
export interface JoinRequestRecord {
  id: string;
  activation_id: string;
  member_slug: string;
  role: ActivationRecord["member"]["role"];
  device_id: string;
  sign_pub: string;
  enc_pub: string;
  created_at: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  decided_at: string | null;
  decided_by: string | null;
  cert: DeviceCertificate | null;
  /** 律所公钥包（恢复托管公钥 + 律所根签名），批准时随证书一并存，成员取回。 */
  firm_bundle: FirmBundle | null;
  /** 成员机用邀请码本机秘密段对申请做的 HMAC（复核 A-01/02：控制面不知秘密，改不了申请）；管理员机核对。 */
  mac?: string;
  /** 管理员机用同一秘密对批准结果做的 HMAC（复核 A-03：成员机据此认律所根与证书，不再首次信任）。 */
  admin_mac?: string | null;
  /**
   * 第 72 批（U-2，D-304）：upgrade = 已由账号签发钥登记的团队成员电脑申请“接收团队共享事项”（事后确认）——没有邀请（activation_id 为空串），
   * 设备编号与两把公钥取自这台电脑现有的设备记录；律所根电脑的管理员批准后，控制面把设备记录的证书原位换成律所根签的新证书。缺省 = 入组申请。
   */
  kind?: "upgrade";
  /** upgrade：发起申请的成员身份（账号编号）。 */
  aid?: string;
  /** V55 G0⑧：管理员批准时填的“我是怎么核对的”（旧客户端没有）；核对码对不上的次数（三次自动拒绝，decided_by = "check_code"）。 */
  verified_how?: keyof typeof HOW_TEXT;
  check_mismatches?: number;
}
export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const OFFICE_MODE_TEXT = { ppt: "演示文稿", doc: "文档", sheet: "表格", research: "深度研究", design: "设计" } as const;
/** V55 C4：从这个版本起客户端会交成员链（控制台据此列出还没升级的电脑）。 */
export const CHAIN_CLIENT_VERSION = "0.19.0";
export const HOW_TEXT = { in_person: "当面看屏幕", phone: "回拨他登记的电话", video: "视频看屏幕", other: "其他" } as const;
/** V55 G1a：一份上游变更（模型服务或模型目录）。了结后删掉 body（里面有密钥密文）。 */
export interface RouteChange {
  id: string;
  kind: "provider" | "model";
  op: "upsert" | "delete";
  target: string;
  label: string;
  /** 变更类别，给人看（不含地址与密钥）。 */
  what: string[];
  body: Record<string, unknown> | null;
  /** 提交时目标现状的摘要：批准时变了就要重新提交。 */
  base: string;
  proposed_by: string;
  proposed_at: string;
  expires_at: string;
  status: "pending" | "applied" | "rejected" | "withdrawn" | "expired";
  decided_by: string | null;
  decided_at: string | null;
}
export interface TenantRecord {
  tid: string;
  /** 律所显示名（开通时运营填写；缺省为租户编号）。 */
  name?: string;
  /** 开通须出示创始开通码（第 13 批：关闭“知道租户编号即可抢先登记律所根”）；新建缺省 true（复核 A-05），第 13 批之前保存的状态读回为 false。 */
  activation_required?: boolean;
  activations: Map<string, ActivationRecord>;
  joinRequests: Map<string, JoinRequestRecord>;
  edition: LicenseBody["edition"];
  seats: number;
  root_public_key_pem: string | null;
  salt_b64: string;
  created_at: string;
  license: LicenseBody;
  /** 订阅截止（合同）：许可按设备签到滚动签发 ≤ 30 天，但不超过订阅截止（复核 S6-A06）。 */
  subscription_until: string;
  devices: Map<string, DeviceRecord>;
  /** 预先吊销的设备编号（尚未登记即被吊销；之后拒绝其登记）→ 吊销时刻与发起吊销的设备。 */
  preRevoked: Map<string, { revoked_at: string; by: string | null }>;
  seatsByUser: Map<string, SeatRecord>;
  seatCounter: number;
  directoryVersion: number;
  policy: SignedFirmPolicy | null;
  connectors: Map<string, SignedFirmConnector>;
  connectorsVersion: number;
  drafts: Map<string, DraftRecord>;
  anon: Map<string, AnonMatterSummary>;
  /** 本期额度配置、加量、上限与在途租约（第 44 批 v2：已用量从用量账本算，quota.ts）。 */
  quota: QuotaState;
  /** 套餐代码（套餐目录在控制面状态里，billing.ts）。 */
  plan: string;
  /** 定制本期额度（内部单位：tokens 或微元；设了即不按“席位 × 套餐”计；null = 按套餐）。 */
  allowance_override?: number | null;
  /** 要求账号登录才签发席位令牌（第 44 批；之后开通的缺省 true，之前的读回为 false）。 */
  accounts_required?: boolean;
  /**
   * 开通方式：运营开通 / 自助注册（试用）/ 第 74 批（D-329）离开团队时云端开的个人工作室（team_exit，与 self 同为个人空间；运营客户列表据此单列“离所工作室”）。
   * 1.8.0 只回滚代码时 team_exit 原样读回（旧代码只在 personal 缺省时看 created_via === "self"，而 personal / kind 已是显式字段）。
   */
  created_via?: "ops" | "self" | "team_exit";
  /**
   * 第 66 批（V40，D-292）：个人租户——只有 1 名成员且是管理员（自助注册的个人工作室）。自助注册时置 true；成员数变多、发了成员邀请即
   * 永久转回 false（personalOf），恢复“另一台电脑批准”。第 66 批之前的状态读回时按 personalShape 判定一次。
   */
  personal?: boolean;
  /**
   * 第 72 批（D-305，契约 §1）：工作空间类型，显式字段——只由开通（自助注册 = personal，运营开通 = team）与就地升级（personal → team）改变，
   * 不再按形状推断、不再悄悄转换。存量读回时按第 66 批的 personal（personalOf 口径：personal 且仍是个人形状）定型一次；personal 布尔保留为只读兼容字段（= kind === "personal"）。
   */
  kind?: "personal" | "team";
  /** 第 72 批（D-304）：团队成员新电脑由账号签发钥直接登记（auto，缺省）还是要管理员批准（approve）。个人空间恒为 auto。 */
  member_device_policy?: "auto" | "approve";
  /** 第 72 批（契约 §3.2）：团队邀请（会话发、码只存 HMAC）。第 72 批之前的状态没有：按空读回。 */
  team_invites?: Map<string, TeamInviteRecord>;
  /** 第 66 批：这家律所认的账号设备签发钥（个人租户开通或首次自动登记时记下；之后登记的 account_ca 证书按它验）。 */
  account_device_ca?: { kid: string; public_key_pem: string; since: string } | null;
  /** 第 66 批：律所公钥包（恢复托管公钥 + 律所根签名；公开数据）——创始设备开通或登记时上传，控制面下发给个人账号的新电脑。 */
  firm_bundle?: FirmBundle | null;
  /**
   * 第 74 批（v1.9.0，D-313）：离开团队的成员（成员编号 → 控制面第一次看到他离开的时刻与原因），按账号现状核对（syncDeparted）。
   * 随签名设备目录（departed_members）与网关订阅下发；重新启用即撤出。普通对象（按 ...t 原样落盘）：只回滚代码到 1.8.0 时随状态原样读回、写回，不被使用。
   */
  departed?: Record<string, { at: string; reason: DepartedReason }>;
  /**
   * 第 74 批（QB-7）：“重置开通”时收回的席位编号（那些成员没有账号；记录从席位表移走，同一成员编号可以重新分到新席位）——
   * 照旧列进签名目录与网关订阅的吊销席位，已签出的旧席位令牌不会因记录移走而重新有效。普通数组（按 ...t 原样落盘）。
   */
  retired_seats?: string[];
  /**
   * 第 77 批（D-377）：专业数据库检索（托管 Agent + 天眼查、华宇元典等插件，按次计费）。缺省不开通：运营在控制台逐家开通并选数据源；
   * 北大法宝、威科先行须律所自有订阅（由运营在开通时一并登记）。普通对象（按 ...t 原样落盘）。
   */
  research?: { enabled: boolean; sources: ResearchSource[]; updated_at: string; by: string | null };
  /**
   * 第 78 批（D-378）：本所允许成员连接的自有订阅数据库（北大法宝 pkulaw、威科先行 wkinfo；成员各用本所订阅账号在自己电脑上授权，
   * 令牌不经云端）。缺省（未设置）= 两个都允许；运营可在控制台收窄。普通对象（按 ...t 原样落盘；旧版本原样读回、写回、不使用）。
   */
  prodb?: { allowed: ("pkulaw" | "wkinfo")[]; updated_at: string; by: string | null };
  /**
   * 第 78 批（D-379）：通用办公（PPT、文档、表格、深度研究、设计；经云端办公代理调月之暗面托管智能体，计费别名 kha-office，计入本所总额度）。
   * 未设置时：试用套餐缺省开通、其余缺省不开通（与平台数据库同一口径）。普通对象（按 ...t 原样落盘；旧版本原样读回、写回、不使用）。
   */
  office?: { enabled: boolean; updated_at: string; by: string | null };
  /**
   * 第 75 批（V49，A3 §3.6；待拍板 6 的缺省：做标记能力、不预置名单）：内部 / 测试 / 演示 / 评测客户——运营在控制台标记（复核 + 审计）。
   * 这家的用量照常进账本与计费，但不进任何活跃、激活、留存统计。普通字段（按 ...t 原样落盘），1.9.x 只回滚代码时原样读回、写回、不使用。
   */
  internal?: boolean;
  /** V55：本所治理（风控、删除确认、通知、使用统计开关、按人开通办公……；governance.ts）。普通对象（按 ...t 原样落盘；旧版本原样读回、写回、不使用）。 */
  governance?: GovernanceState;
  /** V55 D5：合同、结算单与用量返还（contracts.ts）。普通对象（按 ...t 原样落盘；旧版本原样读回、写回、不使用：回滚后按没有合同处理）。 */
  billing?: BillingState;
  /** V55 G1a：操作记录的每日链头（至多 400 天），随 GET /v1/audit/heads 签名下发。普通数组。 */
  audit_heads?: AuditDailyHead[];
}
/** 第 72 批（契约 §1）：团队邀请。码 16 位（人读格式 XXXX-XXXX-XXXX-XXXX），只在发出时返回一次明文，存 HMAC。 */
export interface TeamInviteRecord {
  id: string;
  code_hash: string;
  name: string;
  role: AccountRecord["role"];
  phone_hint?: string | null;
  /** 发出人：account:<aid> 或 staff:<stf_…>。 */
  created_by: string;
  created_at: string;
  expires_at: string;
  status: "open" | "accepted" | "revoked" | "expired";
  accepted_by?: string | null;
  accepted_at?: string | null;
}
export interface ControlPlaneOptions {
  /** 进程内签名密钥（开发、测试、单机试点）；与 signer 二选一。 */
  keys?: ControlPlaneKeys;
  /** 签名者（v9.3 A-8）：生产入口为独立签名服务的 mTLS 客户端（connectRemoteSigner），控制面进程不持私钥。 */
  signer?: CpSigner;
  /** 网关与检索服务订阅凭据（G0：共享密钥；生产为 mTLS）。 */
  serviceSecret: string;
  /** 席位令牌有效期（秒；不低于 72 小时）。 */
  seatTtlSeconds?: number;
  now?: () => number;
  maxBodyBytes?: number;
  /** 每租户预先吊销的设备数上限（缺省 1000；用例可调小）。 */
  maxPreRevoked?: number;
  /** 状态持久化（state-store.ts 文件两代交替；pg-state-store.ts PostgreSQL 一主多备）：未给出 = 只在内存（开发与测试）。 */
  stateStore?: StateStore;
  /**
   * 防重放随机数的外部副本（v9.3 A-7，nonce-mirror.ts 存 Redis）：seen 查打开时读回的随机数（换主实例不丢最近的随机数）；
   * 每见到一个新随机数即 record（异步，失败只计数，降级为状态快照里的随机数）。
   */
  nonceMirror?: { seen?(key: string): boolean; record(key: string, exp: number): void };
  /** 运营审计流水（S14 v0，audit-log.ts）：未给出 = 只在内存。 */
  auditLog?: AuditLog;
  /**
   * 开通码 HMAC 的胡椒（32 字节；生产由 KMS 下发，与签名密钥分开）。未给出 = 由信封签名私钥 HKDF 派生（开发与试点形态：
   * 重启后不变，码记录仍可核对）。
   */
  codePepper?: Uint8Array;
  /** 已废弃（第 46 批）：控制面运营接口改由平台人员会话鉴权，传了也不用（启动时提示一次）。support / relay / notify 仍用 ops-auth 守卫。 */
  opsGuard?: unknown;
  /**
   * V55 G0①：网页控制台两步验证（部署配置 console.mfa）。required（缺省）= 平台人员与团队管理员登录控制台必须有第二因素，没绑定的
   * 首次登录先绑定；off 只给演练与用例（生产入口在部署标识以 prod 开头时拒绝）。桌面登录、个人工作室、团队其他成员不受影响。
   */
  consoleMfa?: ConsoleMfaPolicy;
  /**
   * V55 G1a：上游变更双人复核（部署配置 console.upstream_review）。required（缺省）= 改模型服务与模型目录要另一位有路由权限的人批准才生效；
   * off 只给演练与用例（生产入口拒绝）。停用一个上游或模型（只收紧）不等复核。
   */
  upstreamReview?: "required" | "off";
  /** V55 G1a：办公去向与标识日志的目录（不给 = 只在内存，用例与演练用）。 */
  recordsDir?: string | null;
  /** 首个系统管理员（console.bootstrap_admin，契约 §2.4）：没有有效系统管理员时建档并把设置码写到 <dataDir>/bootstrap-admin.txt。 */
  bootstrapAdmin?: { email: string; name: string };
  /** 控制面数据目录（引导文件 bootstrap-admin.txt 与找回请求 admin-recovery.request 的位置）。 */
  dataDir?: string;
  /** 找回请求的检查间隔（缺省 10 秒；契约要求 30 秒内处理）。 */
  adminRecoveryIntervalMs?: number;
  /** 开发与测试：直接建好可登录的平台人员（生产入口拒绝这一项）。 */
  devStaff?: { email: string; name: string; roles: PlatformRole[]; password: string }[];
  /** 已废弃（第 53 批 D-218）：平台人员登录与运营接口不再按来源 IP 限制（任意公网 IP 可访问，靠账号、角色、限流与锁定）；传了也不用。 */
  staffSourceAllowed?: unknown;
  /** 客户端最低版本（clients.min_version）：首次启动导入状态，之后以状态里的为准（运营在控制台改）。 */
  /**
   * 第 74 批（v1.9.0，SR3-P1-1）：clients.team_min_version——团队工作空间（kind = team，含律所版）里低于它的客户端，不签发席位令牌与中继凭据
   * （426 client_outdated，scope = "team"）；缺省 "0.13.0"（任务只在发起电脑执行自 0.13.0 起）。只读配置、不进状态（1.8.0 回滚不受影响），每次启动按配置。
   */
  clients?: { min_version?: string | null; team_min_version?: string | null };
  /** 可暂停新凭据换发，存量凭据验签与凭据撤销照常。 */
  deviceCredentialRecovery?: boolean;
  /** 运营访问审计（每个通过鉴权的运营请求：先记“已请求”、记不进去即不执行，执行后补记结果）；缺省不记（开发与测试）。 */
  opsAccessLog?: (r: CpOpsAccessRecord) => void;
  /** 第 75 批（控制台第二轮 P1-A）：启动时读访问审计文件末尾最近若干条，系统页“平台访问记录”接着显示重启前的记录；未给出 = 只显示本次启动以来的。 */
  opsAccessTail?: (n: number) => CpOpsAccessRecord[];
  /** 配置文件里的 billing 段（首次启动导入套餐目录与注册设置；之后以状态里的为准，运营在控制台改）。 */
  billing?: unknown;
  /** 用量账本（usage-ledger.ts）：未给出 = 只在内存（开发与测试）。 */
  usageBook?: UsageBook;
  /** 第 75 批（V49）：活跃索引与使用统计事件（activity.ts，activity_dir）：未给出 = 只在内存（开发与测试）。 */
  activityBook?: ActivityBook;
  /** API 路由（第 44 批）：首次启动导入的初始上游；网关路由公钥编号（控制台加密上游密钥用的那把，提交的密文须与之相符）。 */
  routing?: { bootstrap?: Parameters<typeof bootstrapRouting>[1]; key_id?: string | null; /** 网关路由公钥（P-256 SPKI，base64）：随 GET /v1/ops/routing 下发给控制台（第 46 批，不再读静态 config.json）。 */ public_key_spki?: string | null };
  /** 邮件通道（找回密码验证码）；没有 = 只能由运营发重置码。 */
  mailer?: { from: string; send(to: string, subject: string, text: string): Promise<void> };
  /** 服务版本（运营“系统”页显示）。 */
  serverVersion?: string;
  /** 部署信息（“系统”页显示）；roster 已不用于控制面（第 46 批），保留字段只为兼容旧调用。 */
  opsInfo?: { deployment: string; roster?: () => unknown };
  /**
   * 短信通道（第 62 批）：allowDryRun = 部署允许 dry-run（进程内调用缺省允许；生产入口 cloud-serve 只在配置显式允许且部署标识不是生产时允许）；
   * fetchImpl / base / timeoutMs 只给用例与联调（换赛邮云地址或注入假的上游）。
   */
  /**
   * dryRunRevealAll（第 63 批安全审查）：dry-run 时缺省只把**注册**验证码随应答返回——登录、找回、绑定的码一旦回给请求方，
   * 知道手机号就能登进或改掉别人的账号。只有用例与本机联调栈可以打开它；生产入口不提供这一项。
   */
  sms?: { allowDryRun?: boolean; dryRunRevealAll?: boolean } & Pick<SubmailOptions, "fetchImpl" | "base" | "timeoutMs">;
}
/** 控制面运营访问审计（中软内部，不进律所可见的流水）：只有运营编号、密钥编号、动作、租户与目标编号、结果。 */
export interface CpOpsAccessRecord {
  at: string;
  action: string;
  operator: string;
  op_key: string;
  /** 授权所依据的运营名册版本（复核 RA10A-07）。 */
  roster_version: number;
  tid: string | null;
  target: string | null;
  /** requested（执行前）/ ok / rejected:<代码>。 */
  result: string;
  /** 凭据方式（key = 私钥签名，password = 第 45 批密码会话，session = 第 46 批平台人员会话）与会话编号前 12 位。 */
  via?: "key" | "password" | "session";
  /** 平台人员登录的来源地址（第 53 批 D-218：登录不再限来源 IP，留痕供排查异常登录）。 */
  source?: string;
  session?: string;
  /** 平台人员邮箱（第 46 批：operator 为 stf_… 编号）。 */
  email?: string;
  /** 第 75 批（A2）：职责分离兜底——本人同时持有“开通租户”与“发开通码”（只有系统管理员），这一次用的是其中一项（已要求复核）。 */
  sod?: "admin_override";
  /** 第 75 批（控制台第三轮 P1-A′）：写操作（运营接口的非 GET 请求，以及人员登录、退出、改密码、复核等账号动作）。系统页把被拒与写操作和常规读取分开留存，常规读取刷屏也挤不掉它们。 */
  write?: true;
}
export interface ControlPlaneOps {
  /** 商务开通：建租户、发许可（≤ 30 天）、生成租户盐、发布最严模板策略 v1（不比最严模板宽：只需控制面签名）。 */
  createTenant(o: { tid: string; edition: LicenseBody["edition"]; seats: number; subscriptionDays?: number; plan?: string; allowanceUnits?: number; name?: string; activationRequired?: boolean; accountsRequired?: boolean; createdVia?: "ops" | "self" | "team_exit" }): TenantRecord;
  /** 发创始开通码（交律所管理员）：返回码明文（只此一次）；云端只存 HMAC。 */
  issueActivationCode(tid: string, o: { member: { slug: string; name?: string }; ttlHours?: number }): { code: string; activation_id: string; expires_at: string };
  /** 作废尚未消费的开通码 / 邀请码；by 为作废者（管理员设备编号；缺省为当前运维执行者）。 */
  revokeActivationCode(tid: string, activationId: string, o?: { by?: string }): void;
  /**
   * 开通记录清理（复核 A-16；控制面每小时自动执行）：成员显示名只用于兑换时回显——已过期、已作废、已消费或已提交入组申请的码清空姓名；
   * 已结束（消费、作废、过期）超过 31 天、且没有待批准申请的码记录连同入组申请记录删除（批准后 30 天内仍可凭认领凭据取回证书）。
   */
  sweepOnboarding(): { names_cleared: number; records_removed: number };
  /** 续订：订阅截止改为 days 天后（许可仍按签到滚动签发 ≤ 30 天）。 */
  renewLicense(tid: string, days: number): LicenseBody;
  /** 终止订阅（合同终止）：此后签发的许可立即到期，客户端进入退出模式。 */
  terminateLicense(tid: string): LicenseBody;
  /** 吊销设备；尚未登记的设备须附它的律所根签发证书（预先吊销，复核 S6-C05、S6-C09）。 */
  revokeDevice(tid: string, deviceId: string, o?: { cert?: unknown; by?: string }): void;
  revokeSeat(tid: string, uid: string): void;
  /** 运营加量包：按套餐额度的百分比加到本期；返回折合的内部单位。 */
  boostQuota(tid: string, pct: number): number;
  /** 改套餐与席位数（立即对本月额度生效；席位数不得少于在用席位）。 */
  setPlan(tid: string, o: { plan?: string; seats?: number }): void;
  /** 运营代设本期上限（百分比 1–100；律所管理员通常在客户端自己设；null = 不设上限）。 */
  setQuotaCap(tid: string, capPct: number | null): void;
  /** 是否要求账号登录才签发席位令牌（第 44 批）。 */
  setAccountsRequired(tid: string, required: boolean): void;
  tenant(tid: string): TenantRecord | undefined;
  /** 账号（第 44 批）：按邮箱查（开发脚本与用例）。 */
  account(email: string): AccountRecord | undefined;
  /** 平台人员（第 46 批）：按邮箱查（开发脚本与用例）。 */
  staff(email: string): StaffRecord | undefined;
  /**
   * 用控制面自己的信封密钥签任意文档（演练“控制面被攻破”时攻击者同样能做到）。只有进程内签名者有：
   * 接独立签名服务（生产入口）时抛错——签名服务只签登记过的种类与合格的文档（A-8）。
   */
  seal<T>(kind: string, body: T): CpEnvelope<T>;
  /** 网关订阅版本递增（直接改了存储之后调用）。 */
  touch(): void;
}
export interface ControlPlane {
  server: Server;
  ops: ControlPlaneOps;
  /** 服务内部指标（额度租约按结果计数；客户端版本分布）。 */
  metrics(): { quota: Record<string, number>; client_versions: Record<string, number>; directory_conflicts: number };
  /** seat = 全部席位公钥（通用 + 各受众）；seatFor(受众) = 只给那一受众服务的公钥表（A-8 按受众拆分）。 */
  publicKeys: { envelope: Record<string, string>; seat: Record<string, string>; seatFor(aud?: SeatAudience): Record<string, string> };
  /** 用量账本（第 44 批；用例与运维脚本读）。 */
  usageBook: UsageBook;
  /** 第 75 批（V49）：活跃索引与使用统计事件（用例与运维脚本读）。 */
  activityBook: ActivityBook;
  /** 立即检查一次首个管理员引导与找回请求（定时器也会做；用例直接调）。 */
  adminTick(): void;
}
export class CpError extends Error {
  readonly status: number;
  readonly code: string;
  /** 随错误一并返回的字段（例如已吊销设备的签名吊销通知）。 */
  readonly extra: Record<string, unknown> | undefined;
  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
/** 客户端版本号：数字点分，可带短后缀（与内核 control-plane/client.ts 同一口径）。 */
export const CLIENT_VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9a-z.]{1,20})?$/;
/** 第 70 批（V44）：电脑名称最多几个字（按字符计，中文一个字算一个）。 */
export const DEVICE_NAME_MAX = 20;
/**
 * 电脑名称规整（第 70 批）：去首尾空白、连续空白并成一个空格；空串 / null = 去掉名字（返回 null）；
 * 超长、含控制字符、方向控制符或零宽字符（可伪装成别的名字）的返回 undefined（调用方回 400）。纯函数。
 */
export function deviceNameOf(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return undefined;
  if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(v)) return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  if (t === "") return null;
  return [...t].length <= DEVICE_NAME_MAX ? t : undefined;
}
/** 每租户预先吊销的设备数上限（复核 S6-C09：防止目录被撑过通道响应上限）。 */
export const MAX_PRE_REVOKED = 1000;
/** 支持服务专用凭据的有效期（复核 S9B-03）。 */
export const SUPPORT_TOKEN_TTL_SECONDS = 15 * 60;
/**
 * 通知服务专用凭据的有效期（第 10 批 S9）：客户端在线时每分钟取一次到时提醒，凭据 6 小时一换——
 * 签发要记操作审计并同步写盘，过短会让每台设备每天往流水里写几十条。
 */
export const NOTIFY_TOKEN_TTL_SECONDS = 6 * 3600;
/** 共享中继专用凭据的有效期（第 11 批 S11；客户端在线时持续收发，与通知凭据同为 6 小时）。 */
export const RELAY_TOKEN_TTL_SECONDS = 6 * 3600;
/** 第 74 批（SR3-P1-1）：团队工作空间要求的客户端最低版本缺省值——0.13.0 起任务只在发起电脑执行（FX4），更旧的客户端会接管并执行同事的任务。 */
export const TEAM_MIN_CLIENT_VERSION_DEFAULT = "0.13.0";
/** 席位令牌缺省签发时长（96 小时，复核 S6-A01）。 */
export const SEAT_TTL_DEFAULT_SECONDS = 96 * 3600;
export const DAY_MS = 24 * 3600 * 1000;
/** 第 73 批：团队名单按姓名排序（中文按拼音；同名再按成员标识，顺序确定）。 */
export const ROSTER_COLLATOR = new Intl.Collator("zh-Hans-CN");
/** 第 76 批（D-352）：事项匿名摘要一次至多前进的版本数（诚实客户端每次改动 +1）。 */
export const SUMMARY_VERSION_STEP_MAX = 10_000;
/** 测试与运维：设备证书指纹（日志里只记指纹，不记公钥全文）。 */
export function certFingerprint(cert: Pick<DeviceCertificate, "signPublicKeyPem">): string {
  return createHash("sha256").update(cert.signPublicKeyPem).digest("base64url").slice(0, 16);
}

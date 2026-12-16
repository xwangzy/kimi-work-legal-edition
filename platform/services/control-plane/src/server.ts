/**
 * 控制面最小集 v0（v9 第 02 篇 §5 ① 控制面、§7.1 #1–#5、§9.9、§10；第 04 篇 §5.2、§10；第 06 篇 §1 G0“控制面最小集”）。
 *
 * - 租户与许可（30 天，端侧离线验签）、席位（≥ 72 小时席位令牌，在线续期）；
 * - 设备与公钥目录（设备证书由律所根签发，控制面只转交）与吊销；网关与检索服务订阅吊销集；
 * - 律所策略与连接器登记：起草（版本 = 当前已发布版本 + 1，草稿不占版本号；复核 S6-B29）→ 管理员设备签名 → 发布（已过时的草稿拒绝发布）；
 *   新租户发布最严模板（只需控制面签名）；
 * - 吊销尚未登记的设备编号（例如证书已签发、从未联网的新电脑）记为预先吊销：列入目录与网关订阅，之后拒绝它登记（复核 S6-B31）；
 * - 租户盐下发设备；事项匿名摘要由设备上报、下发网关做二次检查（收敛偏离 D-20）；
 * - **不持久化客户内容**：只有账号、设备、席位、策略、匿名事项编号与属性（v0 为内存存储）。
 *
 * 控制面是“诚实时”的行为：发布放宽类策略与连接器时同样检查管理员签名门限。但律所侧**不依赖**控制面诚实——
 * 客户端按本机固定的律所根公钥与门限独立核验（packages/firm-trust；T17 演练）。
 * 设备请求一律设备签名（firm-trust/request-auth）；网关订阅用服务间凭据（G0：共享密钥；生产为 mTLS）。
 * 运营接口（v9.3 A-10，`/v1/ops/…`；第 46 批改为平台人员统一账号：Bearer 会话 → 角色 → 权限 → 危险操作复核，契约 §2、§3.4），
 * 只开最小集——开通租户（一律要求开通码）、发与作废开通码、续订、终止、加量、代设上限、吊销设备与席位、租户概要；
 * 写操作照常进律所可见的运营审计流水，执行者为**运营编号**（不再是笼统的 "ops"）；每个运营请求另记内部访问审计。
 */
import { createHash, createHmac, createPublicKey, generateKeyPairSync, hkdfSync, randomBytes, randomInt, timingSafeEqual, verify as cryptoVerify, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import type { StateStore } from "./state-store.ts";
import { createAuditLog, type AuditEntry, type AuditLog } from "./audit-log.ts";
import { availability, boostPct as quotaBoost, chargeLease, closeLease, emptyQuota, ensurePeriod, forecastExhaust, leaseQuota, memberLimitOf, migrateQuota, outstanding, pausedOf, QuotaError, quotaView, ratio, setCap as quotaSetCap, sweepLeases, totalsOf, usedOf, type QuotaCtx, type QuotaState, revokeLeases, noteLimitHit, revokeTransfer, seatUnits, transferNet, transferQuota, type QuotaTransfer } from "./quota.ts";
import { B62_CNY_PER_MTOK, catalogFromConfig, isBuiltinPlan, microToCny, migrateCatalog, NO_AI_PLAN_ID, periodBill, periodBounds, planNoteUpdates, planOf, PlanError, trialBurstUpdates, tokensToCny, tokensToMicro, unitOut, validatePlan, validateSettings, withBuiltinPlans, type B62MigrationRecord, type Catalog, type PlanNotesMigrationRecord, type PlanSpec, type TrialBurstMigrationRecord } from "./billing.ts";
import { feeCostMicro, KHA_PRICES, RESEARCH_SOURCES, type ResearchFees, type ResearchSource } from "@zr-legal/research-contract";
import { amountOf, billedOf, bootstrapRouting, modelMetaOf, currentPrices, deleteModel, deleteProvider, migratePricingToModels, migrateRouting, modelCatalogBody, moneyOf, priceTableOf, pricingView, recordHealth, requestProbe, reserveRates, resolvePrice, routingFeedBody, RoutingError, routingView, setPrices, setPricing, upsertModel, upsertProvider, type RoutingState, unpricedAliasesIn, validatePrices, type PriceTable } from "./routing.ts";
import { addAgg, dayOf, emptyAgg, rowAgg, splitRatios, UsageBook, usedIn, type Agg, type UsageRow, type UsageTokens } from "./usage-ledger.ts";
import {
  accountDeviceId,
  accountDeviceIndex,
  accountView,
  AuthError,
  clientInfo,
  codeMac,
  formatOneTimeCode,
  hashPassword,
  locked,
  MAX_DEVICES_PER_ACCOUNT,
  coarseNet,
  PERSONAL_DEVICE_HARD_CAP,
  PERSONAL_DEVICE_NUMBER_MAX,
  type LoginRecord,
  newId,
  newOneTimeCode,
  newSessionToken,
  normalizeEmail,
  normalizeOneTimeCode,
  noteFailure,
  parseSessionToken,
  passwordProblems,
  sameHex as sameHexStr,
  SESSION_ABS_MS,
  SESSION_IDLE_MS,
  sessionLive,
  sessionView,
  sha256Hex,
  slugBase,
  validName,
  verifyPassword,
  type AccountRecord,
  type HandoverReport,
  type OneTimeCode,
  type SessionRecord,
  type AccountPhone,
  GUIDE_STEP_KEYS,
  type GuideStepKey,
} from "./accounts.ts";
import { canonicalJson, signAlgOfPublicKey, verifyBytes, verifyDeviceCertificate, DEVICE_ID_PATTERN, type DeviceCertificate } from "@zr-legal/keys";
import { maskPhone, migrateSms, newSmsCode, normalizePhone, openText, RegError, sealText, SMS_FAIL, SMS_PURPOSES, smsCreds, smsDeliveryUnknown, smsLoginAvailable, smsMissing, smsMode, smsProject, smsView, submailBalance, submailSendCode, validateSmsPatch, type SmsFailCode, type SmsPurpose, type SmsSettings, type SubmailOptions } from "./sms.ts";
import { batchView, createInviteBatch, INVITE_REJECT, INVITE_STATUSES, inviteCodeText, inviteStatus, inviteView, normalizeInviteCode, RegistrationBook, SmsStatsBook, type InviteCode, type InviteStatus, type SmsCodeRecord } from "./registration.ts";
import { DANGER_PERMISSIONS, permsOf, rolesProblem, rolesView, sodOverride, type CpPermission, type PlatformRole } from "./rbac.ts";
import { adminDeviceCount, customerNeeds, EDITION_LABEL, editionOf as customerEdition, needsSummary, rootHolding, unseatedOf as customerUnseated, usageNeeds } from "./ops-customers.ts";
import { ACTIVITY_DEFAULTS, ActivityBook, ActivityInvalid, activationCohorts, adjustAt, blockDays, blockKnown, customerUsage, dauMau, dayKnown, dayNum, dayNumOfIso, dayStr, daysIn, EVENT_LIMITS, firstLast, mergeDays, parseActivityBody, personUsage, registrationCohorts, todayNum, type ActivityEventRow, type CohortPerson, type CustomerUsage, type DayMark, type EventCounts, type PersonUsage } from "./activity.ts";
import { compareVersion, isStaffId, REAUTH_MS, SEMVER_RE, STAFF_SESSION_ABS_MS, STAFF_SESSION_IDLE_MS, staffView, type ConsoleMfaPolicy, type StaffRecord } from "./staff.ts";
import { AUDIT_ACTION_TEXT } from "./audit-labels.ts";
import { beginEnroll, checkSecondFactor, factorView, finishEnroll, MFA_PENDING_MS, MFA_SESSION_TRIES, otpauthUri, renewRecovery, type FactorHolder, type MfaKeys } from "./totp.ts";
import { createGovernance, publicConfirmation, type FirmChange, type GovernanceState, type RelayOpRequest } from "./governance.ts";
import { baseAt, contractOfMonth, contractOn, contractYearOf, owedOf, seatPriceOfYear, priceIndex, receivedOf, refundedIn, refundLeft, STATEMENT_STATUSES, upstreamFactor, type BillingState, type Statement } from "./contracts.ts";
import { createFirmBilling } from "./firm-billing.ts";
import { parseRecords, RecordsBook } from "./records.ts";
import { writeXlsx } from "./xlsx.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_SEAT_TTL_SECONDS } from "@zr-legal/seat-token";
import { localSigner, SignerUnavailableError, type ControlPlaneKeys, type CpSigner, type EnvelopeKind, type SeatAudience } from "./signer.ts";
import {
  activationCodeMac,
  claimSecretHash,
  expectedJoinDeviceId,
  firmBundleBytes,
  custodyBytes,
  firmRootHeldBytes,
  joinProofBytes,
  type FirmBundle,
  MEMBER_SLUG_PATTERN,
  newActivationCode,
  newClaimSecret,
  normalizeActivationCode,
  validDisplayName,
  type ActivationRedeemResult,
  adminThresholdForEdition,
  connectorSigningBytes,
  enrollProofBytes,
  policyRelaxations,
  policySigningBytes,
  strictestTemplate,
  validateConnectorDoc,
  validatePolicyBody,
  stricterSummary,
  validateSummary,
  verifyAdminSignatures,
  verifyDeviceRequest,
  verifyDeviceCertificateAny,
  certIssuerOf,
  deviceEnrollProofBytes,
  deviceRecoveryProofBytes,
  type AdminSignature,
  type AnonMatterSummary,
  type CpEnvelope,
  type DeviceRevocationNotice,
  type DirectoryBody,
  type DepartedReason,
  type FirmConnectorDoc,
  type FirmPolicyDoc,
  type GatewayFeedBody,
  type LicenseBody,
  type SignedFirmConnector,
  type SignedFirmPolicy,
  type TenantSaltBody,
  type CpAuditActor,
  type CpAuditPage,
  type CpAuditRecord,
  isEgressPurpose,
  isRelayDeletedEvent,
  isRelayOpAsk,
  AUDIT_GENESIS,
  AUDIT_HEADS_MAX,
  type AuditDailyHead,
  type AuditHeadsBody,
  type FeedDevice,
  type MatterConfirmation,
  type IsolationRelease,
  FIRM_SWITCHES,
  GOV_MATTER_ID_RE,
  isDeviceCounts,
  directoryDigest,
} from "@zr-legal/firm-trust";

export type { ControlPlaneKeys, CpKeyPair } from "./signer.ts";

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
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const OFFICE_MODE_TEXT = { ppt: "演示文稿", doc: "文档", sheet: "表格", research: "深度研究", design: "设计" } as const;
/** V55 C4：从这个版本起客户端会交成员链（控制台据此列出还没升级的电脑）。 */
export const CHAIN_CLIENT_VERSION = "0.19.0";
const HOW_TEXT = { in_person: "当面看屏幕", phone: "回拨他登记的电话", video: "视频看屏幕", other: "其他" } as const;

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

class CpError extends Error {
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
const CLIENT_VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9a-z.]{1,20})?$/;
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
const MAX_PRE_REVOKED = 1000;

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

const DAY_MS = 24 * 3600 * 1000;
/** 第 73 批：团队名单按姓名排序（中文按拼音；同名再按成员标识，顺序确定）。 */
const ROSTER_COLLATOR = new Intl.Collator("zh-Hans-CN");

export function createControlPlane(o: ControlPlaneOptions): ControlPlane {
  const now = o.now ?? Date.now;
  const maxPreRevoked = o.maxPreRevoked ?? MAX_PRE_REVOKED;
  const iso = (t = now()) => new Date(t).toISOString();
  const tenants = new Map<string, TenantRecord>();
  // ─── 第 44 批：账号、会话、一次性码、套餐目录、API 路由、告警（随状态快照落盘）；逐请求用量在独立的账本 ───
  const accounts = new Map<string, AccountRecord>();
  const accountByEmail = new Map<string, string>();
  /** 租户 + 成员编号 → 账号（账号与成员一一对应）。 */
  const accountByMember = new Map<string, string>();
  const sessions = new Map<string, SessionRecord>();
  const codes = new Map<string, OneTimeCode>();
  // 第 62 批：手机号（HMAC）→ 账号；短信通道设置；注册管理（验证码记录、发送记录、注册邀请码、操作记录）
  const accountByPhone = new Map<string, string>();
  let sms: SmsSettings = migrateSms(undefined);
  const reg = new RegistrationBook();
  /** 第 63 批：短信每日统计（与 nonce 同样不算进“状态有没有变”，随下一次写盘落盘；回滚不撤）。 */
  const smsStats = new SmsStatsBook();
  // 第 46 批：平台人员（与账号共用会话表、一次性码表；邮箱跨两表唯一）、客户端最低版本
  const staff = new Map<string, StaffRecord>();
  const staffByEmail = new Map<string, string>();
  const clientsDefault = { min_version: typeof o.clients?.min_version === "string" && SEMVER_RE.test(o.clients.min_version) ? o.clients.min_version : null };
  if (o.clients?.min_version != null && clientsDefault.min_version === null) throw new Error("clients.min_version 须为 x.y.z");
  let clients = { ...clientsDefault };
  // 第 74 批（SR3-P1-1）：团队工作空间的客户端最低版本（只读配置；不设 = 0.13.0，不能关掉——要放宽只能显式写更低的版本）
  if (o.clients?.team_min_version != null && !(typeof o.clients.team_min_version === "string" && SEMVER_RE.test(o.clients.team_min_version))) throw new Error("clients.team_min_version 须为 x.y.z");
  const teamMinVersion: string = typeof o.clients?.team_min_version === "string" ? o.clients.team_min_version : TEAM_MIN_CLIENT_VERSION_DEFAULT;
  const consoleMfa: ConsoleMfaPolicy = o.consoleMfa ?? "required";
  if (consoleMfa !== "required" && consoleMfa !== "off") throw new Error("consoleMfa 须为 required 或 off");
  const upstreamReview = o.upstreamReview ?? "required";
  if (upstreamReview !== "required" && upstreamReview !== "off") throw new Error("upstreamReview 须为 required 或 off");
  const records = new RecordsBook(o.recordsDir ?? null);
  /** V55 G1a：待复核与已了结的上游变更（最近 200 条）。 */
  let routeChanges: RouteChange[] = [];
  if (o.staffSourceAllowed !== undefined) console.warn("[control-plane] staffSourceAllowed 已废弃（第 53 批取消来源 IP 限制）：已忽略");
  if (o.opsGuard !== undefined) console.warn("[control-plane] opsGuard 已不用于控制面（第 46 批改为平台人员账号）：请改用 devStaff / bootstrapAdmin");
  const emailTaken = (e: string) => accountByEmail.has(e) || staffByEmail.has(e);
  const catalogDefault = catalogFromConfig(o.billing);
  let catalog: Catalog = withBuiltinPlans(structuredClone(catalogDefault));
  // 第 62 批：生产入口（给了 billing 段，与注册方式同一先例）新建的路由按上游型号、官方价起步——缺省目录是金额套餐，没有价目就全部 503
  const routingBootstrap = o.billing !== undefined && !o.routing?.bootstrap?.prices ? { ...(o.routing?.bootstrap ?? {}), pricing: "official" as const } : o.routing?.bootstrap;
  let routing: RoutingState = bootstrapRouting(now(), routingBootstrap);
  let alerts: AlertRecord[] = [];
  const book = o.usageBook ?? new UsageBook({ now });
  // 第 75 批（V49，A3 §3.2）：活跃索引——启动时按账本补齐（索引缺失或账本有更早的日子即全量重建）
  const activity = o.activityBook ?? new ActivityBook({ now });
  activity.ensureIndex(book);
  const startedAt = iso();
  const routingKeyId = o.routing?.key_id ?? null;
  /** 网关路由公钥（第 46 批：随 GET /v1/ops/routing 下发；指纹 = SPKI 的 SHA-256，4 位一组，供人工核对）。 */
  const routingKey = (() => {
    const spki = o.routing?.public_key_spki;
    if (!spki) return null;
    const hex = createHash("sha256").update(Buffer.from(spki, "base64")).digest("hex");
    return { kid: routingKeyId ?? hex.slice(0, 16), spki_b64: spki, fingerprint: hex.match(/.{4}/g)!.join(" ") };
  })();
  const memberKey = (tid: string, uid: string) => `${tid}\u0000${uid}`;
  const indexAccount = (a: AccountRecord) => {
    // 第 72 批（契约 §1）：邮箱、手机号的全局唯一索引只索引主账号（关联账号没有自己的邮箱与手机号）
    if (!a.person) {
      if (a.email) accountByEmail.set(a.email, a.aid);
      if (a.phone) accountByPhone.set(a.phone.mac, a.aid);
    }
    accountByMember.set(memberKey(a.tid, `usr_${a.tid.slice(4)}_${a.member_slug}`), a.aid);
  };
  const accountOfMember = (tid: string, uid: string): AccountRecord | undefined => {
    const aid = accountByMember.get(memberKey(tid, uid));
    return aid ? accounts.get(aid) : undefined;
  };
  /**
   * 旧席位编号的占用人（席位编号 → 成员）：电脑自己取席位令牌、中继凭据，或登记时自动分到席位（操作者就是占用人；运营 / 管理员代办的不算）。
   * 按这家客户的整条操作记录认（在内存里，按下标切）；编号从不复用，不会认成后来的人。
   */
  const seatHoldersOf = (t: TenantRecord): Map<string, string> => {
    const out = new Map<string, string>();
    for (const r of auditLog.list(t.tid, 0, auditLog.head(t.tid).seq)) {
      if (!r.target?.startsWith("seat_") || r.actor?.kind !== "device" || !(r.action === "seat_token.issue" || r.action === "relay_token.issue" || r.action === "seat.assign")) continue;
      const m = t.devices.get(r.actor.id)?.cert.memberId;
      if (m && !out.has(r.target)) out.set(r.target, m);
    }
    return out;
  };
  /**
   * 席位的可读名，客户操作记录与平台访问记录共用（控制台评分第二轮 P3-I：原来访问记录只查每人当前那条席位，再分配后旧编号退回原样）。
   * 在用写“某某的席位”；不在用标“（现已释放）”——是现在的状态，不是记录当时的（第二轮 P3-H）；认不出占用人或没有 account.read 只写泛称。
   */
  const seatLabel = (t: TenantRecord, sid: string, canAcc: boolean, holders: () => Map<string, string>): string => {
    const s0 = [...t.seatsByUser.values()].find((x) => x.sid === sid);
    const uid = s0?.uid ?? (canAcc ? holders().get(sid) : undefined);
    const nm = canAcc && uid ? accountOfMember(t.tid, uid)?.name : undefined;
    return `${nm ? `${nm}的席位` : "席位"}${!s0 || s0.revoked_at ? "（现已释放）" : ""}`;
  };
  const planFor = (t: TenantRecord): PlanSpec => planOf(catalog, t.plan);
  /** 额度上下文：当前套餐、席位、账号个人上限与用量账本（改套餐、改席位、改上限即对本期生效）。 */
  const ctxOf = (t: TenantRecord): QuotaCtx => {
    const plan = planFor(t);
    return {
      tid: t.tid,
      plan,
      seats: t.seats,
      allowance_override: typeof t.allowance_override === "number" ? t.allowance_override : null,
      book,
      t: now(),
      memberLimit: (uid) => {
        const a = accountOfMember(t.tid, uid);
        if (!a || a.quota_limit === null) return null;
        return plan.quota_unit === "cny" ? Math.round(a.quota_limit * 1_000_000) : Math.round(a.quota_limit);
      },
      ...(t.billing
        ? {
            contract: contractCtx(t, plan, now()) ?? null,
            contractAt: (at: number) => contractCtx(t, plan, at) ?? null,
            refunded: (period: string, uid?: string) => refundedIn(t.billing, plan.quota_unit, period, uid),
          }
        : {}),
    };
  };
  /** V55 D5：此刻的上游价格指数（按基准里记的型号查当前价目；那个型号已不在价目里 = null，不触发调整）。 */
  const priceIndexOf = (model: string | null): number | null => priceIndex(resolvePrice(currentPrices(routing), routing, defaultAlias(), model)?.rates.sale);
  const defaultAlias = (): string => (routing.models.find((m) => m.is_default) ?? routing.models.find((m) => m.alias === "legal/k3") ?? routing.models[0])?.alias ?? "legal/k3";
  const contractCtx = (t: TenantRecord, plan: PlanSpec, at: number): NonNullable<QuotaCtx["contract"]> | null => {
    const c = contractOn(t.billing, dayOf(at));
    return c ? { overage: c.overage, member_multiple: c.member_multiple, factor: upstreamFactor(c, plan.quota_unit, priceIndexOf(baseAt(c, at)?.model ?? null), at) } : null;
  };
  const qOf = (t: TenantRecord): { q: QuotaState; ctx: QuotaCtx } => {
    const ctx = ctxOf(t);
    ensurePeriod(t.quota, ctx);
    return { q: t.quota, ctx };
  };
  const nonces = new Map<string, number>();
  /**
   * 第 72 批（验收 Q-1）：真实活动（只在内存，不进状态比对——不为它整份写盘）：会话最近一次核对、设备最近一次签名请求。
   * 随下一次正常落盘（状态有变，或 30 秒的 nonce 周期写入）一并写出、启动时读回。电脑“最近使用”= 会话核对 / 设备签名请求 / 网关计量三者最近者。
   */
  const sessionSeen = new Map<string, number>();
  const deviceSeen = new Map<string, number>();
  const auditLog = o.auditLog ?? createAuditLog();
  /** 写一条审计；写不进去即整个操作失败（调用方回滚）。 */
  const audit = (e: AuditEntry): void => {
    try {
      auditLog.append(e, iso());
    } catch {
      throw new CpError(500, "audit_unavailable", "审计流水写入失败，本次操作未生效");
    }
  };
  let feedVersion = 1;
  // 持久化（试点形态）：启动时读回；每个响应发出之前、每个运维操作之后，状态有变化即写盘（state-store.ts）。
  // “没写成就等于没发生”（复核 B4-R01）：写盘失败或请求出错时，内存状态回到上次写成的样子；请求得到 500，进程不退出。
  // 防重放 nonce 单独处理（复核 B4-R14）：只有 nonce 变了不触发整份重写（否则每个只读请求都要重写并 fsync），
  // 随下一次状态写入或每 30 秒的定时写入一并落盘；崩溃后丢失的至多是最近一个周期的 nonce，且只能在请求时间窗内重放
  let lastSaved: string | null = null;
  /** 第 72 批：读回时就地定型（kind、路由纪元）改了状态——启动即写盘。 */
  let migratedOnLoad = false;
  let lastSavedState: string | null = null;
  let noncesDirty = false;
  const stateOnly = (): string =>
    JSON.stringify({
      v: 1,
      feedVersion,
      tenants: [...tenants.values()].map((t) => ({ ...t, devices: [...t.devices], preRevoked: [...t.preRevoked], seatsByUser: [...t.seatsByUser], connectors: [...t.connectors], drafts: [...t.drafts], anon: [...t.anon], activations: [...t.activations], joinRequests: [...t.joinRequests], team_invites: [...(t.team_invites ?? new Map())] })),
      accounts: [...accounts.values()],
      sessions: [...sessions.values()],
      codes: [...codes.values()],
      catalog,
      routing,
      route_changes: routeChanges,
      alerts,
      // 第 53 批（D-218）起人员没有两步验证；落盘仍带一个空的旧字段（不含任何密钥）：rollback.sh 只回滚代码到第 52 批及以前时，
      // 旧版读 st.mfa.totp 不会崩（旧版按它自己的 staff_mfa 策略处理）。读回时丢弃（applySnapshot）。V55 起的第二因素在 second_factor，不用这个旧字段。
      staff: [...staff.values()].map((x) => ({ ...x, mfa: { totp: null, pending: null, recovery: [] } })),
      clients,
      sms,
      registration: reg.dump(),
    });
  const snapshot = (state = stateOnly()): string => {
    // 会话已清掉的活动记录一并清掉
    for (const sid of sessionSeen.keys()) if (!sessions.has(sid)) sessionSeen.delete(sid);
    return JSON.stringify({ ...(JSON.parse(state) as object), nonces: [...nonces], sms_stats: smsStats.dump(), activity: { sessions: [...sessionSeen], devices: [...deviceSeen] } });
  };
  /** 由快照重建内存状态（启动读回与失败回滚共用）；null = 空状态。 */
  const applySnapshot = (raw: string | null, withNonces: boolean): void => {
    migratedOnLoad = false;
    tenants.clear();
    accounts.clear();
    accountByEmail.clear();
    accountByMember.clear();
    sessions.clear();
    codes.clear();
    staff.clear();
    staffByEmail.clear();
    accountByPhone.clear();
    sms = migrateSms(undefined);
    reg.clear();
    clients = { ...clientsDefault };
    // 第 74 批（D-329）：内置“无 AI 额度”套餐随目录保存（新建与读回都补上；读回的目录里已有则原样）
    catalog = withBuiltinPlans(structuredClone(catalogDefault));
    routing = bootstrapRouting(now(), routingBootstrap);
    alerts = [];
    routeChanges = [];
    feedVersion = 1;
    if (withNonces) nonces.clear();
    if (raw === null) return;
    const st = JSON.parse(raw) as { v: number; feedVersion: number; nonces?: [string, number][]; tenants: any[]; accounts?: AccountRecord[]; sessions?: SessionRecord[]; codes?: OneTimeCode[]; catalog?: Catalog; routing?: RoutingState; alerts?: AlertRecord[]; staff?: StaffRecord[]; clients?: { min_version: string | null }; sms?: unknown; registration?: unknown; sms_stats?: unknown };
    // 第 63 批：短信每日统计只在启动读回时载入（失败回滚不撤：与 nonce 同样处理）
    if (withNonces) smsStats.load(st.sms_stats);
    // 第 62 批之前的状态没有短信设置与注册管理：短信关闭、没有注册邀请码（注册设置里的 phone_required 读回为 false）
    sms = migrateSms(st.sms);
    reg.load(st.registration);
    // 第 44 批之前的状态没有这些：套餐从配置导入、路由按配置初始化、账号为空
    catalog = withBuiltinPlans(migrateCatalog(st.catalog, structuredClone(catalogDefault)));
    routing = migrateRouting(st.routing, now(), routingBootstrap);
    // 第 72 批（D-299 第 6 条）：之前的路由状态没有纪元——迁移时生成一次，启动即写盘（否则失败回滚会再生成一个不同的纪元）
    if ((st.routing as { epoch?: unknown } | undefined)?.epoch !== routing.epoch) migratedOnLoad = true;
    alerts = Array.isArray(st.alerts) ? st.alerts : [];
    const rc = (st as { route_changes?: unknown }).route_changes;
    routeChanges = Array.isArray(rc) ? (rc as RouteChange[]) : [];
    for (const a of st.accounts ?? []) {
      // 第 72 批（安全审查 P2-1）：1.7.0 之前停用的账号没有 disabled_by——一律按平台停用处理（宁严勿宽：团队侧不能启用），即时写盘
      if (a.status === "disabled" && a.disabled_by !== "platform" && a.disabled_by !== "team") {
        a.disabled_by = "platform";
        migratedOnLoad = true;
      }
      accounts.set(a.aid, a);
      indexAccount(a);
    }
    // 第 53 批（D-218）之前的会话可能带 restricted（“先绑定两步验证”的受限会话）：两步验证已取消，读回即去掉
    for (const x of st.sessions ?? []) {
      delete (x as { restricted?: unknown }).restricted;
      sessions.set(x.sid, x);
    }
    // 第 46 批之前的状态没有人员与客户端版本：人员为空（由引导建首个系统管理员）、最低版本取配置
    // 第 53 批之前的人员记录带 mfa（TOTP 密钥与恢复码摘要）：两步验证已取消，读回即丢弃，下次落盘不再保存
    for (const x of st.staff ?? []) {
      delete (x as { mfa?: unknown }).mfa;
      staff.set(x.aid, x);
      staffByEmail.set(x.email, x.aid);
    }
    if (st.clients && (st.clients.min_version === null || (typeof st.clients.min_version === "string" && SEMVER_RE.test(st.clients.min_version)))) clients = { min_version: st.clients.min_version };
    for (const c of st.codes ?? []) codes.set(c.id, c);
    if (st.v !== 1) throw new Error(`控制面状态版本不认识：${st.v}`);
    feedVersion = st.feedVersion;
    if (withNonces) for (const [k, exp] of st.nonces ?? []) nonces.set(k, exp);
    // 第 72 批（验收 Q-1）：真实活动只在启动读回时载入（失败回滚不撤：与 nonce 同样处理）
    if (withNonces) {
      sessionSeen.clear();
      deviceSeen.clear();
      const act = (st as { activity?: { sessions?: unknown; devices?: unknown } }).activity;
      for (const [k, v] of Array.isArray(act?.sessions) ? (act!.sessions as [string, number][]) : []) if (typeof k === "string" && typeof v === "number") sessionSeen.set(k, v);
      for (const [k, v] of Array.isArray(act?.devices) ? (act!.devices as [string, number][]) : []) if (typeof k === "string" && typeof v === "number") deviceSeen.set(k, v);
    }
    for (const t of st.tenants) {
      // 第 9 批之前保存的状态没有额度字段：按空池读回（运营须重新注入点数）
      // 第 13 批之前保存的状态没有开通码与入组申请：按空读回（这些租户不要求开通码，行为与之前相同）
      tenants.set(t.tid, {
        ...t,
        devices: new Map(t.devices),
        preRevoked: new Map(t.preRevoked),
        seatsByUser: new Map(t.seatsByUser),
        connectors: new Map(t.connectors),
        drafts: new Map(t.drafts),
        anon: new Map(t.anon),
        activations: new Map(t.activations ?? []),
        joinRequests: new Map(t.joinRequests ?? []),
        // 第 72 批：团队邀请（之前的状态没有）
        team_invites: new Map(t.team_invites ?? []),
        // 第 40 批的“内部单位”账本：本期已用冻结为比例，新账本从此计（quota.ts migrateQuota，主文 §4.6）
        quota: migrateQuota(t.quota, planOf(catalog, typeof t.plan === "string" ? t.plan : catalog.default_plan), now()),
        plan: typeof t.plan === "string" ? t.plan : catalog.default_plan,
        // 第 44 批之前开通的律所不要求账号登录（运营可在控制台打开）；Kimi 账号绑定（第 40 批）已撤下，读回时丢弃
        accounts_required: t.accounts_required === true,
        kimiAccounts: undefined,
        kimi_required: undefined,
      });
    }
    // 第 66 批（V40，D-292）存量迁移：之前的状态没有 personal——自助注册、只有 1 个账号且是管理员、没有别的成员设备、没有未撤的成员邀请
    // 判为个人租户，其余（运营开通、多人、发过邀请）一律 false。律所公钥包没有的，从已批准的入组申请回填（批准时留过一份）；
    // 仍没有的，等创始电脑下次登记（/v1/devices/register 带 firm_bundle）补上——补上之前个人账号新电脑照旧走批准
    for (const t of tenants.values()) {
      if (typeof t.personal !== "boolean") t.personal = t.created_via === "self" && personalShape(t);
      // 第 72 批（D-305）：kind 按现有 personal（personalOf 口径）定型一次，之后只由显式动作改变；personal 布尔随之成为只读兼容字段
      if (t.kind !== "personal" && t.kind !== "team") {
        t.kind = t.personal === true && personalShape(t) ? "personal" : "team";
        // 安全审查 P1-1：存量团队（第 72 批之前一律“新电脑要管理员批准”）显式保持 approve——由管理员自己改成 auto；1.7.0 起新开通 / 新升级的团队缺省 auto
        if (t.kind === "team" && t.member_device_policy !== "auto" && t.member_device_policy !== "approve") t.member_device_policy = "approve";
        migratedOnLoad = true;
      }
      t.personal = t.kind === "personal";
      if (!t.firm_bundle) t.firm_bundle = [...t.joinRequests.values()].find((x) => x.status === "approved" && x.firm_bundle)?.firm_bundle ?? null;
    }
    // 第 74 批（v1.9.0，D-329）存量回填：主账号（人）上没有 trial_granted_at 的（1.9.0 之前、或只回滚代码到 1.8.0 期间建的）按名下租户判断一次（口径见 trialEvidenceAt），
    // 即时写盘。之后只由自助注册、平台邀请码注册、离所工作室带试用三处写入
    const linked = new Map<string, AccountRecord[]>();
    for (const a of accounts.values()) if (a.person) linked.set(a.person, [...(linked.get(a.person) ?? []), a]);
    for (const a of accounts.values()) {
      if (a.person || a.trial_granted_at !== undefined) continue;
      a.trial_granted_at = trialEvidenceAt(a, linked.get(a.aid) ?? []);
      migratedOnLoad = true;
    }
  };
  /**
   * 第 74 批（D-329）：这个人领没领过试用的回填口径（只用于主账号上还没有 trial_granted_at 的存量）——
   * 他的成员身份（主账号 pr 与指向它的关联账号）里开出了自己那个租户的：账号 created_via = self（自助注册 / 凭平台注册邀请码注册：当时一律按试用口径开，
   * 之后转正、改套餐都不改变“领过”）；或 created_via = team_exit（离所工作室）且该租户的套餐不是内置“无 AI 额度”（1.9.0 修复之前开的离所工作室一律带试用）。
   * 凭团队邀请加入别人的团队（哪怕那个团队是试用套餐）、凭开通码 / 成员邀请码注册、运营代建，都不算他领过——与此后的规则一致（D-329 只在三处记）。
   * 返回最早的那个成员身份的建立时刻；都没有为 null（= 没领过）。
   */
  function trialEvidenceAt(pr: AccountRecord, links: readonly AccountRecord[]): string | null {
    return (
      [pr, ...links]
        .filter((x) => x.created_via === "self" || (x.created_via === "team_exit" && tenants.get(x.tid)?.plan !== NO_AI_PLAN_ID))
        .map((x) => x.created_at)
        .sort()[0] ?? null
    );
  }
  /** 第 72 批（D-305）：工作空间类型（显式字段；只有极少数进程内新建、还没定型的按 personal 布尔）。 */
  function kindOf(t: TenantRecord): "personal" | "team" {
    return t.kind ?? (t.personal === true ? "personal" : "team");
  }
  /** 第 72 批（D-304）：成员新电脑策略（个人空间恒为 auto；团队缺省 auto）。 */
  function policyOf(t: TenantRecord): "auto" | "approve" {
    return kindOf(t) === "personal" ? "auto" : (t.member_device_policy ?? "auto");
  }
  /** 第 66 批：租户眼下是不是“个人”的形状：只有 1 个账号且是管理员、没有别的成员的设备、没有未撤的成员邀请（账号自己的认领不算）。 */
  function personalShape(t: TenantRecord): boolean {
    const mine = [...accounts.values()].filter((a) => a.tid === t.tid);
    if (mine.length !== 1 || mine[0]!.role !== "admin") return false;
    const uid = `usr_${t.tid.slice(4)}_${mine[0]!.member_slug}`;
    if ([...t.devices.values()].some((d) => d.cert.role !== "node" && d.cert.memberId !== uid)) return false;
    return ![...t.activations.values()].some((r) => r.kind === "member" && !r.via_account && r.status !== "revoked");
  }
  /**
   * 第 62 批读回迁移（额度改按金额；价目改按上游型号）：只对第 62 批之前写下的状态做一次（catalog.migrations.b62_billing 缺省），幂等，原值留存可还原。
   * ① 价目：按别名的当前版本 → 按上游型号的新版本（官方价作成本缺省；原别名售价落到目标型号上，与 成本 × 1.0 一致的不另设覆盖）；
   * ② 套餐：tokens 额度 × 4.2 元/百万 token → 金额额度（B62_CNY_PER_MTOK）；律所的自定额度、账号的个人上限同一系数；
   * ③ 本期已用：账本里价目生效前（未定价）的行没有金额——按同一系数折成“迁移前已用”（legacy.used_units，按成员另记），不改写账本；
   *    已定价的行按它们的售价计入（照常）；在途租约（tokens 单位）一律收回，网关下次按金额重领。
   * 先让各律所按旧（tokens）套餐跨期，再换单位：历史期的比例按旧口径记下。
   */
  const runB62Migration = (): B62MigrationRecord | null => {
    if (catalog.migrations?.b62_billing) return null;
    const t = now();
    const k = B62_CNY_PER_MTOK;
    const rec: B62MigrationRecord = { status: "applied", at: iso(t), coefficient_cny_per_mtok: k, price_version_from: currentPrices(routing).version, price_version_to: null, plans: [], tenants: [], accounts: [] };
    const pm = migratePricingToModels(routing, t);
    rec.price_version_to = currentPrices(routing).version;
    const tokenPlans = new Set(catalog.plans.filter((p) => p.quota_unit === "tokens").map((p) => p.id));
    // 跨期按旧口径；记下旧口径下的迁移前已用（第 44 批冻结的比例）
    const before = new Map<string, { legacyTokens: number }>();
    for (const tr of tenants.values()) {
      if (!tokenPlans.has(planFor(tr).id)) continue;
      const { q, ctx } = qOf(tr);
      const tot = totalsOf(q, ctx).total;
      before.set(tr.tid, { legacyTokens: q.legacy && q.legacy.period_key === q.period_key ? (typeof q.legacy.used_units === "number" ? q.legacy.used_units : Math.round(q.legacy.used_ratio * tot)) : 0 });
    }
    for (const p of catalog.plans) {
      if (p.quota_unit !== "tokens") continue;
      // 第 74 批（D-329）：内置“无 AI 额度”只换单位、额度仍为 0（不按 0.01 元下限折算，不记入迁移原值）
      if (isBuiltinPlan(p.id)) {
        p.quota_unit = "cny";
        continue;
      }
      rec.plans!.push({ id: p.id, quota_unit: p.quota_unit, seat_quota: p.seat_quota, note: p.note });
      const wan = p.seat_quota >= 10_000 ? `${Math.round(p.seat_quota / 1_000) / 10} 万` : String(p.seat_quota);
      p.quota_unit = "cny";
      p.seat_quota = Math.max(0.01, tokensToCny(p.seat_quota, k));
      p.note = `原每席位 ${wan} token，按 ${k} 元/百万 token 折算`.slice(0, 60);
    }
    for (const tr of tenants.values()) {
      const b0 = before.get(tr.tid);
      if (!b0) continue;
      const q = tr.quota;
      const legacyBefore = q.legacy ? structuredClone(q.legacy) : null;
      // 价目生效前的行（有 usage、没有售价）：按系数折成金额，记作迁移前已用；第 44 批冻结的旧单位已用同样折算
      const rows = book.scan(q.period_from, q.period_to, (r) => r.tid === tr.tid && r.usage !== null && r.value_micro === null);
      const members: Record<string, number> = {};
      let tokens = b0.legacyTokens;
      for (const r of rows) {
        const n = r.usage!.input + r.usage!.output;
        tokens += n;
        if (r.uid) members[r.uid] = (members[r.uid] ?? 0) + n;
      }
      const override = typeof tr.allowance_override === "number" ? tr.allowance_override : null;
      if (override !== null) tr.allowance_override = tokensToMicro(override, k);
      const revoked = revokeLeases(q, t);
      q.last_denied = null;
      const usedUnits = tokensToMicro(tokens, k);
      if (usedUnits > 0) {
        const ctx = ctxOf(tr);
        const total = totalsOf(q, ctx).total;
        q.legacy = { period_key: q.period_key, used_ratio: total > 0 ? Math.min(1, Math.round((usedUnits / total) * 10_000) / 10_000) : 0, used_units: usedUnits, members: Object.fromEntries(Object.entries(members).map(([u, n]) => [u, tokensToMicro(n, k)])), source: "b62" };
      }
      rec.tenants!.push({ tid: tr.tid, plan: tr.plan, allowance_override: override, legacy_before: legacyBefore, revoked_leases: revoked, legacy_used_units: usedUnits });
    }
    for (const a of accounts.values()) {
      if (!before.has(a.tid) || typeof a.quota_limit !== "number") continue;
      rec.accounts!.push({ aid: a.aid, tid: a.tid, quota_limit: a.quota_limit });
      a.quota_limit = Math.max(0.01, tokensToCny(a.quota_limit, k));
    }
    catalog.migrations = { ...(catalog.migrations ?? {}), b62_billing: rec };
    console.warn(`[control-plane] 第 62 批迁移：价目 ${pm ? `第 ${pm.from} 版（按别名）→ 第 ${pm.to} 版（按上游型号）` : "已按上游型号"}；${rec.plans!.length} 个 tokens 套餐、${rec.tenants!.length} 家律所、${rec.accounts!.length} 个个人上限按 ${k} 元/百万 token 改为金额额度`);
    return rec;
  };
  /**
   * 还原第 62 批迁移（POST /v1/ops/billing/migrations/b62/revert）：套餐、律所自定额度、个人上限回到 tokens 原值，迁移前已用回到迁移前的样子，
   * 在途租约收回；**只还原仍是迁移值的项**（迁移后运营又改过的不动，列在 skipped）。价目不还原（按型号的版本对 tokens 套餐不影响额度；旧版代码读派生的按别名格式）。
   * 还原后标 reverted，读回不再自动迁移。
   */
  const revertB62Migration = (by: string | null) => {
    const rec = catalog.migrations?.b62_billing;
    if (!rec || rec.status !== "applied") throw new CpError(409, "migration_not_applied", "没有可还原的第 62 批迁移（未迁移、新建的状态或已还原）");
    const k = rec.coefficient_cny_per_mtok ?? B62_CNY_PER_MTOK;
    const skipped: string[] = [];
    const restoredPlans: string[] = [];
    // 先按现在的（金额）套餐跨期
    for (const x of rec.tenants ?? []) if (tenants.has(x.tid)) qOf(tenants.get(x.tid)!);
    for (const x of rec.plans ?? []) {
      const p = catalog.plans.find((y) => y.id === x.id);
      if (!p || p.quota_unit !== "cny" || p.seat_quota !== Math.max(0.01, tokensToCny(x.seat_quota, k))) {
        skipped.push(`plan:${x.id}`);
        continue;
      }
      p.quota_unit = x.quota_unit;
      p.seat_quota = x.seat_quota;
      p.note = x.note;
      restoredPlans.push(x.id);
    }
    for (const x of rec.tenants ?? []) {
      const tr = tenants.get(x.tid);
      if (!tr) continue;
      if (x.allowance_override !== null) {
        if (tr.allowance_override === tokensToMicro(x.allowance_override, k)) tr.allowance_override = x.allowance_override;
        else skipped.push(`tenant:${x.tid}:allowance`);
      }
      const q = tr.quota;
      if (q.legacy?.source === "b62" || (q.legacy === null && x.legacy_before === null)) q.legacy = (x.legacy_before as QuotaState["legacy"]) ?? null;
      revokeLeases(q, now());
      q.last_denied = null;
    }
    for (const x of rec.accounts ?? []) {
      const a = accounts.get(x.aid);
      if (!a || x.quota_limit === null) continue;
      if (a.quota_limit === Math.max(0.01, tokensToCny(x.quota_limit, k))) a.quota_limit = x.quota_limit;
      else skipped.push(`account:${x.aid}`);
    }
    rec.status = "reverted";
    rec.reverted_at = iso();
    rec.reverted_by = by;
    feedVersion += 1;
    return { restored_plans: restoredPlans, skipped, migration: rec };
  };
  /**
   * 第 74 批 FX10（M5）：1.9.0 启动迁移——套餐说明换新口径。线上已存的目录不随代码缺省变（migrateCatalog 原样采用），这里只把**仍逐字等于旧版代码缺省原文、
   * 且额度仍是缺省额度**的档换成现行缺省说明（判定见 billing.ts planNoteUpdates）；运营改过的不动。只做一次（catalog.migrations.b74_plan_notes 在即不做）。
   * 审计：每换一档先记平台访问审计“已请求”（action billing.plan_note_migrate、operator system、目标 = 套餐代码），记不进去这次不迁（下次启动再试）；
   * 写盘后补记 ok。原文留在迁移记录里（GET /v1/ops/billing/migrations），可照抄回控制台还原。
   * 只回滚代码到 1.8.0：1.8.0 的 migrateCatalog 原样采用目录，新说明只是 ≤ 60 字的字符串，迁移记录是 1.8.0 不读的键（它只看 b62_billing）——读回不报错，
   * 再升级回 1.9.0 时记录在、不重做。
   */
  const runB74PlanNotes = (): PlanNotesMigrationRecord | null => {
    if (catalog.migrations?.b74_plan_notes) return null;
    const ups = planNoteUpdates(catalog);
    const at = iso();
    try {
      for (const u of ups) o.opsAccessLog?.({ at, action: "billing.plan_note_migrate", operator: "system", op_key: "startup", roster_version: 0, tid: null, target: u.id, result: "requested" });
    } catch {
      console.warn("[control-plane] 第 74 批套餐说明迁移：平台访问审计写不进去，这次不迁（下次启动再试）");
      return null;
    }
    for (const u of ups) catalog.plans.find((x) => x.id === u.id)!.note = u.to;
    const rec: PlanNotesMigrationRecord = { status: "applied", at, plans: ups };
    catalog.migrations = { ...(catalog.migrations ?? {}), b74_plan_notes: rec };
    if (ups.length) console.warn(`[control-plane] 第 74 批套餐说明迁移：${ups.map((u) => u.id).join("、")} 的说明仍是旧版代码缺省原文，已换成新口径；其余档未动（运营改过的需手工核对）`);
    return rec;
  };
  /**
   * 第 78 批：试用套餐去掉代码缺省的 5 小时频率窗口（见 billing.ts LEGACY_TRIAL_BURST）。与第 74 批同一做法：只做一次、先记平台访问审计再改、
   * 原窗口留在迁移记录里（可照抄回控制台还原）；运营改过窗口的不动。只回滚代码时旧版照样读这份目录（burst 为 null 是旧版本来就认的值）。
   */
  const runB78TrialBurst = (): TrialBurstMigrationRecord | null => {
    if (catalog.migrations?.b78_trial_burst) return null;
    const ups = trialBurstUpdates(catalog);
    const at = iso();
    try {
      for (const u of ups) o.opsAccessLog?.({ at, action: "billing.trial_burst_migrate", operator: "system", op_key: "startup", roster_version: 0, tid: null, target: u.id, result: "requested" });
    } catch {
      console.warn("[control-plane] 第 78 批试用频率窗口迁移：平台访问审计写不进去，这次不迁（下次启动再试）");
      return null;
    }
    for (const u of ups) catalog.plans.find((x) => x.id === u.id)!.burst = null;
    const rec: TrialBurstMigrationRecord = { status: "applied", at, plans: ups };
    catalog.migrations = { ...(catalog.migrations ?? {}), b78_trial_burst: rec };
    if (ups.length) console.warn(`[control-plane] 第 78 批：试用套餐 ${ups.map((u) => u.id).join("、")} 去掉了 5 小时频率窗口（代码缺省值）；运营改过的未动`);
    return rec;
  };
  if (o.stateStore) {
    const raw = o.stateStore.load();
    if (raw !== null) {
      applySnapshot(raw, true);
      lastSaved = raw;
      lastSavedState = stateOnly();
      // 第 62 批读回迁移：迁完立即写盘（写不进去即启动失败——不能带着“内存已迁、盘上未迁”的状态运行：出错回滚会回到未迁的样子）
      if (runB62Migration()) {
        const json = snapshot();
        o.stateStore.save(json);
        lastSaved = json;
        lastSavedState = stateOnly();
      }
      // 第 74 批 FX10（M5）：套餐说明换新口径（在第 62 批迁移之后：第 62 批生成的说明同样认作代码缺省），迁完即写盘（写不进去即启动失败），写成后补记审计 ok
      const notes = runB74PlanNotes();
      if (notes) {
        const json = snapshot();
        o.stateStore.save(json);
        lastSaved = json;
        lastSavedState = stateOnly();
        for (const u of notes.plans) {
          try {
            o.opsAccessLog?.({ at: iso(), action: "billing.plan_note_migrate", operator: "system", op_key: "startup", roster_version: 0, tid: null, target: u.id, result: "ok" });
          } catch {
            // 结果补记不进去：“已请求”一条已在，迁移记录在状态里
          }
        }
      }
      // 第 78 批：试用套餐去掉缺省的 5 小时频率窗口，迁完即写盘，写成后补记审计 ok
      const burst = runB78TrialBurst();
      if (burst) {
        const json = snapshot();
        o.stateStore.save(json);
        lastSaved = json;
        lastSavedState = stateOnly();
        for (const u of burst.plans) {
          try {
            o.opsAccessLog?.({ at: iso(), action: "billing.trial_burst_migrate", operator: "system", op_key: "startup", roster_version: 0, tid: null, target: u.id, result: "ok" });
          } catch {
            // 结果补记不进去：“已请求”一条已在，迁移记录在状态里
          }
        }
      }
      // 第 72 批：kind 定型、路由纪元同样迁完即写盘（写不进去即启动失败）
      if (migratedOnLoad) {
        const json = snapshot();
        o.stateStore.save(json);
        lastSaved = json;
        lastSavedState = stateOnly();
        migratedOnLoad = false;
      }
    }
  }
  /** 第 74 批（D-313）：离开名单按账号现状核对（定义在下面 syncDepartedAll；构造完成前为 null）。 */
  let departedSync: (() => void) | null = null;
  /** 状态有变化（或 force 且 nonce 有变化）即写盘；失败则回滚到上次写成的状态并抛 500。 */
  const persistNow = (force = false): void => {
    // 第 74 批（D-313）：每次落盘前按账号现状核对离开名单（移出、退出、停用、启用，以及平台直接改账号状态），有变化即目录与订阅版本 +1，与这次的改动一起写盘
    departedSync?.();
    if (!o.stateStore) return;
    const state = stateOnly();
    if (state === lastSavedState && !(force && (noncesDirty || smsStats.dirty))) return;
    const json = snapshot(state);
    try {
      o.stateStore.save(json);
    } catch {
      rollback();
      throw new CpError(500, "state_persist_failed", "控制面状态写盘失败，本次操作未生效");
    }
    lastSaved = json;
    lastSavedState = state;
    noncesDirty = false;
    smsStats.dirty = false;
  };
  /** 回到上次写成的状态（nonce 保留：已见过的仍视为见过，回滚不能打开重放）。 */
  const rollback = (): void => {
    if (!o.stateStore) return;
    if (stateOnly() !== lastSavedState) applySnapshot(lastSaved, false);
  };
  /**
   * 第 76 批（D-350，对抗式审查 R1-01）：请求串行执行。
   * 原来“出错即回滚”回到的是**全局**上次写成的状态：请求 A 改了内存（登记设备、绑会话）再去等签名服务，等待期间任何一个出错的请求 B
   * （哪怕是没带签名的 401）都会把 A 的改动清掉，A 仍回 200 并发出证书——云端却没有这台电脑，设备编号空出来被下一次登记复用、
   * 换成另一把公钥（第 75 批 D-335 的“同编号被另一把公钥覆盖”），律师端随后报“开通凭据与云端记录对不上”。反过来，B 成功写盘会把
   * A 做了一半的改动一并写下，A 再失败也撤不掉。
   * 现在：读完请求体后取得这把锁，到应答（含出错回滚）为止都持有——同一时刻只有一个请求改内存状态，回滚只撤本请求的改动。
   * 等外部服务时只有“已写盘、内存与盘上一致”的才让出（outsideLock：短信、邮件），定时任务也排进同一把锁。签名服务调用有 5 秒超时。
   */
  type Tx = { release: (() => void) | null };
  const txStore = new AsyncLocalStorage<Tx>();
  let txTail: Promise<void> = Promise.resolve();
  const txAcquire = async (): Promise<() => void> => {
    let open!: () => void;
    const mine = new Promise<void>((r) => (open = r));
    const prev = txTail;
    txTail = mine;
    await prev;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      open();
    };
  };
  /**
   * 定时任务排进同一把锁（不打断正在等签名服务的请求）。
   * 第 76 批（R4-06）：任务改了状态就在放锁前写盘——否则之后任何一个出错请求的回滚（回到上次写成的状态）会把它撤掉
   * （启动时加的“缺账号设备签发钥”严重告警、会话到期推进的订阅版本都曾这样丢失）。写盘失败照常回滚，下个周期再来。
   */
  const whenIdle = (fn: () => void): void => {
    void txAcquire().then((rel) => {
      try {
        fn();
        persistNow();
      } catch {
        // 各定时任务自己处理失败（下个周期再试）；写盘失败 persistNow 已回滚
      } finally {
        rel();
      }
    });
  };
  /** 等外部服务（短信平台、邮件）：本请求的改动已写盘时让出锁，等完再排队取回；还有没写盘的改动就持锁等（宁可慢，不让别人的回滚撤掉它）。 */
  const outsideLock = async <T>(p: Promise<T>): Promise<T> => {
    const tx = txStore.getStore();
    if (!tx?.release || (o.stateStore && stateOnly() !== lastSavedState)) return p;
    tx.release();
    tx.release = null;
    try {
      return await p;
    } finally {
      tx.release = await txAcquire();
    }
  };
  const nonceFlush = o.stateStore
    ? setInterval(() => {
        whenIdle(() => {
          try {
            persistNow(true);
          } catch {
            // 下个周期再试
          }
        });
      }, 30_000)
    : null;
  nonceFlush?.unref();
  const onboardingSweep = setInterval(() => {
    whenIdle(() => {
      try {
        ops.sweepOnboarding();
      } catch {
        // 下个周期再试（写盘失败已回滚）
      }
    });
  }, 3600_000);
  onboardingSweep.unref();
  // 席位令牌签发 96 小时（复核 S6-A01）：客户端剩余不足 73 小时即续期，任何时刻控制面停机后都还有 ≥ 72 小时可用（第 02 篇 §10、§13 第 10 条）
  const seatTtl = Math.max(MIN_SEAT_TTL_SECONDS, o.seatTtlSeconds ?? SEAT_TTL_DEFAULT_SECONDS);
  /** 额度租约的服务内部指标（v9.3 A-9 余项）：发放、受限（月度上限 / 池余额）、拒发原因、回报次数。 */
  const quotaCounts: Record<string, number> = {};
  const quotaCount = (k: string) => (quotaCounts[k] = (quotaCounts[k] ?? 0) + 1);
  const signer: CpSigner = o.signer ?? (o.keys ? localSigner(o.keys) : (null as never));
  if (!signer) throw new Error("控制面须给出签名者（signer）或进程内密钥（keys）");
  /**
   * 第 76 批（R4-01）：签名服务调用。
   * ① 本请求没有没写盘的改动时在锁外等（outsideLock）——只读应答的封签（同步、订阅、策略文件）不再让全站排在一次远端往返后面；
   *    有没写盘的改动时照旧持锁等（D-350：不让别的请求的回滚撤掉它）。
   * ② 熔断：连续 3 次签名服务不可用（超时 / 连不上）后 15 秒内直接回 503 signer_unavailable，不再一个个等满超时、占着锁排队。
   */
  let signerFails = 0;
  let signerOpenUntil = 0;
  const signerCall = async <T>(f: () => Promise<T>): Promise<T> => {
    if (now() < signerOpenUntil) throw new SignerUnavailableError("circuit_open");
    try {
      const r = await outsideLock(f());
      signerFails = 0;
      return r;
    } catch (e) {
      if (e instanceof SignerUnavailableError && ++signerFails >= 3) {
        signerOpenUntil = now() + 15_000;
        signerFails = 0;
      }
      throw e;
    }
  };
  const seal = <T>(kind: EnvelopeKind, body: T): Promise<CpEnvelope<T>> => signerCall(() => signer.sealEnvelope(kind, body, now()));
  /** 席位令牌与各服务专用凭据：签发时刻与回复里的到期时刻由同一时刻推出（云端持久化与 KMS 设计 v1 F-3）。 */
  const seatToken = async (t: TenantRecord, dev: DeviceRecord, sid: string, ttlSeconds: number, aud?: SeatAudience) => {
    const at = Math.max(now(), (dev.min_credential_iat ?? 0) * 1000);
    const token = await signerCall(() => signer.issueSeatToken({ tid: t.tid, uid: dev.cert.memberId, sid, dev: dev.cert.deviceId, ...(aud ? { aud } : {}), ttlSeconds, at }));
    // 等签名期间可能已被吊销（复核 RB16A-05：签名是一次网络往返，原先同步段内的“先查后签”不再原子）：交付前按当前状态再核一次
    const cur = tenants.get(t.tid);
    const seatNow = cur?.seatsByUser.get(dev.cert.memberId);
    const devNow = cur?.devices.get(dev.cert.deviceId);
    if (!cur || !devNow || devNow.revoked_at) throw new CpError(403, "device_revoked", "设备已吊销");
    if (devNow.min_credential_iat !== dev.min_credential_iat || devNow.cert.signPublicKeyPem !== dev.cert.signPublicKeyPem || devNow.cert.encPublicKeyPem !== dev.cert.encPublicKeyPem) {
      throw new CpError(409, "device_recovery_changed", "设备凭据已更新，请重新验证");
    }
    if (!seatNow || seatNow.sid !== sid || seatNow.revoked_at) throw new CpError(403, "seat_revoked", "席位已吊销");
    if (!licenseValid(cur)) throw new CpError(402, "license_expired", "许可已到期：不签发");
    return { token, expires_at: iso(at + ttlSeconds * 1000) };
  };

  const seenNonce = (key: string): boolean => {
    const t = now();
    if (nonces.size > 20_000) for (const [k, exp] of nonces) if (exp < t) nonces.delete(k);
    // 换主实例时从 Redis 读回的随机数按 HMAC 比较（镜像里没有原文，复核 RB16A-08）
    if (nonces.has(key) || o.nonceMirror?.seen?.(key)) return true;
    nonces.set(key, t + 10 * 60_000);
    noncesDirty = true;
    o.nonceMirror?.record(key, t + 10 * 60_000);
    return false;
  };

  const tenantOf = (tid: string): TenantRecord => {
    const t = tenants.get(tid);
    if (!t) throw new CpError(404, "tenant_unknown", "租户未开通");
    return t;
  };

  const licenseValid = (t: TenantRecord): boolean => Date.parse(t.subscription_until) > now();

  // ─── 开通与入组（第 13 批） ───
  // 接独立签名服务时控制面没有信封私钥：胡椒必须另给（生产入口本来就必填，D-102）
  if (!o.codePepper && !signer.envelopePrivateKey) throw new Error("接独立签名服务时须给出开通码胡椒（codePepper）");
  const codePepper: Buffer = o.codePepper
    ? Buffer.from(o.codePepper)
    : Buffer.from(hkdfSync("sha256", signer.envelopePrivateKey!.export({ format: "der", type: "pkcs8" }), Buffer.alloc(0), "kwl-cp-code-pepper/1", 32));
  if (codePepper.byteLength !== 32) throw new Error("开通码胡椒须为 32 字节");
  // 账号一次性码（设置密码、重置、邮件验证码）的 HMAC 密钥：由胡椒派生（与开通码 HMAC 分开用途）
  const accountPepper = Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-account-code/1", 32));
  // 第 62 批：手机号 HMAC、短信验证码 HMAC、控制面自持密文（短信 AppKey、手机号、注册邀请码明文）的密钥，各自由胡椒派生、用途分开
  const phonePepper = Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-phone/1", 32));
  const smsPepper = Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-sms-code/1", 32));
  const sealKey = Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-cp-seal/1", 32));
  // V55 G0①：第二因素的密文钥与恢复码 HMAC 钥，同样由胡椒派生、用途分开（数据库与状态文件泄露拿不到）
  const mfaKeys: MfaKeys = {
    seal: Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-mfa-seal/1", 32)),
    pepper: Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-mfa-recovery/1", 32)),
  };
  const phoneMacOf = (phone: string): string => createHmac("sha256", phonePepper).update(`kwl-phone/1\n${phone}`).digest("hex");
  const smsCodeMac = (c: Pick<SmsCodeRecord, "purpose" | "phone_mac" | "id">, code: string): string => createHmac("sha256", smsPepper).update(`kwl-sms-code/1\n${c.purpose}\n${c.phone_mac}\n${c.id}\n${code}`).digest("hex");
  /** 部署是否允许短信 dry-run（生产入口只在配置显式允许且部署标识不是生产时允许）。 */
  const smsAllowDryRun = o.sms?.allowDryRun ?? true;
  const smsOpts: SubmailOptions = { now, ...(o.sms?.fetchImpl ? { fetchImpl: o.sms.fetchImpl } : {}), ...(o.sms?.base ? { base: o.sms.base } : {}), ...(o.sms?.timeoutMs ? { timeoutMs: o.sms.timeoutMs } : {}) };
  /** 律所标识 = 租户编号去掉 ten_ 前缀（与内核 identity.ts 的 ten_<律所标识> 对应）；不合规的租户不能发开通码。 */
  const firmSlugOf = (tid: string): string | null => (/^ten_[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(tid) ? tid.slice(4) : null);
  const newRecordId = (prefix: string) => `${prefix}_${randomBytes(12).toString("base64url")}`;
  const sameHex = (a: string, b: string): boolean => {
    const x = Buffer.from(a, "hex");
    const y = Buffer.from(b, "hex");
    return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
  };
  /** 码索引（复核 A-07）：MAC → 码记录；启动读回与发码时维护，兑换不再线性扫描全部记录。 */
  const codeIndex = new Map<string, { tid: string; id: string }>();
  const rebuildCodeIndex = () => {
    codeIndex.clear();
    for (const t of tenants.values()) for (const r of t.activations.values()) codeIndex.set(r.code_mac, { tid: t.tid, id: r.id });
  };
  rebuildCodeIndex();
  const REREDEEM_WINDOW_MS = 10 * 60_000;
  /** 可兑换：未作废、未消费、未过期；已兑换的只在首次兑换后 10 分钟内且尚未提交入组申请（成员）/尚未登记根（创始）时可再兑换（复核 A-04）。 */
  const redeemable = (t: TenantRecord, r: ActivationRecord): boolean => {
    if (Date.parse(r.expires_at) <= now()) return false;
    if (r.status === "open") return true;
    if (r.status !== "claimed") return false;
    const first = Date.parse(r.first_claimed_at ?? r.claimed_at ?? "");
    if (!Number.isFinite(first) || now() - first > REREDEEM_WINDOW_MS) return false;
    if (r.kind === "founder") return !t.root_public_key_pem;
    return ![...t.joinRequests.values()].some((x) => x.activation_id === r.id);
  };
  const activationLive = (r: ActivationRecord): boolean => (r.status === "open" || r.status === "claimed") && Date.parse(r.expires_at) > now();
  /** 认领凭据核对（成员入组、创始登记根公钥）：码已兑换、未消费、未作废；认领后 7 天内有效。 */
  const claimOf = (t: TenantRecord, activationId: unknown, secret: unknown, kind: ActivationRecord["kind"]): ActivationRecord => {
    const r = typeof activationId === "string" ? t.activations.get(activationId) : undefined;
    const ok =
      !!r &&
      r.kind === kind &&
      r.status === "claimed" &&
      typeof secret === "string" &&
      secret.length <= 128 &&
      !!r.claim_hash &&
      sameHex(r.claim_hash, claimSecretHash(secret)) &&
      Date.parse(r.claimed_at ?? "") + 7 * DAY_MS > now();
    if (!ok) throw new CpError(403, "claim_invalid", "开通凭据无效或已过期，请重新输入开通码或邀请码");
    return r!;
  };
  const issueCode = (t: TenantRecord, o2: { kind: ActivationRecord["kind"]; member: { slug: string; name?: string | null; role: ActivationRecord["member"]["role"] }; ttlHours: number; by: string }) => {
    if (!firmSlugOf(t.tid)) throw new CpError(400, "tid_not_activatable", "租户编号须为 ten_<律所标识> 才能发开通码");
    if (!MEMBER_SLUG_PATTERN.test(o2.member.slug)) throw new CpError(400, "member_slug_invalid", "成员标识只允许小写字母、数字、下划线与连字符");
    if (o2.member.name != null && !validDisplayName(o2.member.name)) throw new CpError(400, "member_name_invalid", "成员姓名须为 1–40 个字符");
    const live = [...t.activations.values()].filter(activationLive).length;
    if (live >= 200) throw new CpError(409, "too_many_open_codes", "未使用的开通码与邀请码过多，请先作废不用的");
    const code = newActivationCode();
    const at = now();
    const rec: ActivationRecord = {
      id: newRecordId("act"),
      code_mac: activationCodeMac(codePepper, code),
      kind: o2.kind,
      member: { slug: o2.member.slug, name: o2.member.name ?? null, role: o2.member.role },
      created_at: iso(at),
      expires_at: iso(at + Math.min(Math.max(1, o2.ttlHours), 14 * 24) * 3600_000),
      created_by: o2.by,
      status: "open",
      claim_hash: null,
      claimed_at: null,
      consumed_at: null,
      join_attempts: 0,
    };
    t.activations.set(rec.id, rec);
    codeIndex.set(rec.code_mac, { tid: t.tid, id: rec.id });
    return { code, activation_id: rec.id, expires_at: rec.expires_at };
  };
  /**
   * 兑换限速：同一来源每分钟 10 次（码有 100 bit，限速只为压低噪声与撑大流水）。不设全平台桶（复核 A-07：否则任何人都能让全平台的激活 429）；
   * 计数按分钟滚动淘汰（不整表清空）。部署须在本进程或四层终止 TLS——七层代理后来源全是代理地址，限速失效（docs/部署-云端生产入口.md）。
   */
  const redeemWindow = new Map<string, { minute: number; n: number }>();
  const redeemAllowed = (source: string): boolean => {
    const minute = Math.floor(now() / 60_000);
    if (redeemWindow.size > 50_000) for (const [k, w] of redeemWindow) if (w.minute !== minute) redeemWindow.delete(k);
    const w = redeemWindow.get(source);
    if (!w || w.minute !== minute) {
      redeemWindow.set(source, { minute, n: 1 });
      return true;
    }
    return ++w.n <= 10;
  };
  /** 未认证入口按租户编号查：未知租户与凭据不对回同一错误（复核 A-11：不可借此枚举租户）。 */
  const claimTenant = (tid: unknown): TenantRecord => {
    const t = tenants.get(String(tid ?? ""));
    if (!t) throw new CpError(403, "claim_invalid", "开通凭据无效或已过期，请重新输入开通码或邀请码");
    return t;
  };
  /** 两把公钥按算法解析（复核 A-11）：签名公钥 Ed25519 或 P-256，加密公钥 X25519。 */
  const keysOk = (signPub: string, encPub: string): boolean => {
    try {
      const sk = createPublicKey(signPub);
      const ek = createPublicKey(encPub);
      return (sk.asymmetricKeyType === "ed25519" || sk.asymmetricKeyType === "ec") && ek.asymmetricKeyType === "x25519";
    } catch {
      return false;
    }
  };

  /**
   * 签发许可（复核 S6-A06：按设备签到滚动）：签发时刻 = 现在，到期 = min(现在 + 30 天, 订阅截止)；
   * 订阅已终止 → 新签发一份立即到期的许可（客户端按签发时刻接受更新的一份，进入退出模式）。
   */
  const issueLicense = (t: TenantRecord): LicenseBody => {
    const iat = now();
    const until = Date.parse(t.subscription_until);
    // 订阅已终止：签发一份签发时刻比现在早 1 毫秒、到期即现在的许可——签发之后任何时刻都已过期（不依赖毫秒级时序）
    t.license =
      until > iat
        ? { tid: t.tid, edition: t.edition, seats: t.seats, issued_at: iso(iat), expires_at: iso(Math.min(iat + 30 * DAY_MS, until)) }
        : { tid: t.tid, edition: t.edition, seats: t.seats, issued_at: iso(iat - 1), expires_at: iso(iat) };
    return t.license;
  };

  const publishStrictest = (t: TenantRecord): void => {
    const iat = now();
    const doc: FirmPolicyDoc = { kind: "kwl-firm-policy", v: 1, tid: t.tid, version: (t.policy?.doc.version ?? 0) + 1, issued_at: iso(iat), expires_at: iso(iat + 30 * DAY_MS), body: strictestTemplate() };
    t.policy = { doc, admin_signatures: [] };
    feedVersion += 1;
  };

  /**
   * 当前运维操作的执行者：进程内调用（开发脚本与测试）为笼统的 "ops"；经运营接口调用时为核验过签名的运营编号
   * （运维操作都是同步的，`asOperator` 期间不会交错）。
   */
  let opsActor: CpAuditActor = { kind: "ops", id: "ops" };
  const rawOps: ControlPlaneOps = {
    createTenant({ tid, edition, seats, subscriptionDays = 365, plan, allowanceUnits, name, activationRequired = true, accountsRequired = false, createdVia = "ops" }) {
      // 租户编号字符集（复核 S9A-01：不合规的编号写进审计流水会让重启验链失败）
      if (typeof tid !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(tid)) throw new CpError(400, "tid_invalid", "租户编号只能用字母、数字、下划线与连字符");
      if (tenants.has(tid)) throw new Error(`租户已存在：${tid}`);
      if (name !== undefined && !validDisplayName(name)) throw new CpError(400, "tenant_name_invalid", "律所名称须为 1–40 个字符");
      if (plan !== undefined && !catalog.plans.some((x) => x.id === plan)) throw new CpError(400, "plan_unknown", "套餐不在目录里");
      if (allowanceUnits !== undefined && !(Number.isSafeInteger(allowanceUnits) && allowanceUnits >= 0)) throw new CpError(400, "allowance_invalid", "定制额度须为非负整数");
      const planId = plan ?? catalog.default_plan;
      const t: TenantRecord = {
        tid,
        ...(name !== undefined ? { name } : {}),
        activation_required: activationRequired,
        activations: new Map(),
        joinRequests: new Map(),
        edition,
        seats,
        root_public_key_pem: null,
        salt_b64: randomBytes(32).toString("base64"),
        created_at: iso(),
        license: { tid, edition, seats, issued_at: iso(), expires_at: iso() },
        subscription_until: iso(now() + subscriptionDays * DAY_MS),
        devices: new Map(),
        preRevoked: new Map(),
        seatsByUser: new Map(),
        seatCounter: 0,
        directoryVersion: 1,
        policy: null,
        connectors: new Map(),
        connectorsVersion: 1,
        drafts: new Map(),
        anon: new Map(),
        quota: emptyQuota(planOf(catalog, planId), now()),
        plan: planId,
        ...(allowanceUnits !== undefined ? { allowance_override: allowanceUnits } : {}),
        accounts_required: accountsRequired,
        created_via: createdVia,
        // 第 66 批（V40，D-292）：自助注册的个人工作室是个人租户（成员变多或发了成员邀请即自动转回 false，见 personalOf）
        // 第 74 批（D-329）：离所工作室（team_exit）同为个人空间
        personal: createdVia !== "ops",
        // 第 72 批（D-305）：显式类型——自助注册 = 个人空间，运营开通 = 团队
        kind: createdVia !== "ops" ? "personal" : "team",
        ...(createdVia !== "ops" ? {} : { member_device_policy: "auto" as const }),
      };
      issueLicense(t);
      publishStrictest(t);
      // V55 G0②：新团队的通用办公从空名单开始，由管理员按人开通（已有的团队保持原样，控制台提示改成名单）
      if (t.kind === "team") gov.edit(t).office_members = [];
      tenants.set(tid, t);
      return t;
    },
    renewLicense(tid, days) {
      const t = tenantOf(tid);
      t.subscription_until = iso(now() + Math.max(1, days) * DAY_MS);
      return issueLicense(t);
    },
    terminateLicense(tid) {
      const t = tenantOf(tid);
      t.subscription_until = iso(now());
      return issueLicense(t);
    },
    revokeDevice(tid, deviceId, o = {}) {
      const t = tenantOf(tid);
      if (!DEVICE_ID_PATTERN.test(deviceId)) throw new CpError(400, "device_id_invalid", "设备编号不合法");
      const d = t.devices.get(deviceId);
      if (d) {
        if (d.revoked_at) return;
        d.revoked_at = iso();
      } else {
        // 尚未登记：预先吊销（列入目录与网关订阅，之后拒绝其登记；复核 S6-B31）。只认本所律所根签发、编号相符的证书
        // （不能凭空封禁任意编号，例如尚未入职成员或所内节点；复核 S6-C05），每租户有数量上限（复核 S6-C09）
        if (t.preRevoked.has(deviceId)) return;
        const cert = o.cert as DeviceCertificate | undefined;
        if (!cert || typeof cert !== "object") throw new CpError(400, "cert_required", "吊销尚未登记的设备须附它的设备证书");
        // 只核对“由本所律所根签发、编号相符”，不看是否已过期（按签发时刻核验签名）
        const issued = Date.parse(String(cert.issuedAt));
        const cv = t.root_public_key_pem && Number.isFinite(issued) ? verifyDeviceCertificate(cert, t.root_public_key_pem, new Date(issued)) : { ok: false as const, reason: "root_not_enrolled" };
        if (!cv.ok || cert.deviceId !== deviceId) throw new CpError(400, "cert_invalid", "设备证书未由本所律所根签发或与设备编号不符");
        if (t.preRevoked.size >= maxPreRevoked) throw new CpError(409, "pre_revocation_limit", "预先吊销的设备数已达上限");
        t.preRevoked.set(deviceId, { revoked_at: iso(), by: o.by ?? null });
      }
      t.directoryVersion += 1;
      feedVersion += 1;
    },
    revokeSeat(tid, uid) {
      const t = tenantOf(tid);
      const s = t.seatsByUser.get(uid);
      if (!s) throw new Error(`成员没有席位：${uid}`);
      if (!s.revoked_at) {
        s.revoked_at = iso();
        t.directoryVersion += 1;
        feedVersion += 1;
      }
    },
    boostQuota(tid, pct) {
      const t0 = tenantOf(tid);
      const ctr = contractOn(t0.billing, dayOf(now()));
      if (ctr && ctr.overage_per_10pct_cny === null) throw new CpError(409, "contract_boost_price_missing", "这家律所的合同没有写加量单价：请先在合同里补上，再加量");
      const { q, ctx } = qOf(t0);
      return quotaBoost(q, ctx, pct, opsActor.id === "ops" ? null : opsActor.id);
    },
    setPlan(tid, { plan, seats }) {
      const t = tenantOf(tid);
      if (plan !== undefined && !catalog.plans.some((x) => x.id === plan)) throw new CpError(400, "plan_unknown", "套餐不在目录里");
      // 第 72 批（契约 §1）：套餐的适用对象（个人 / 团队）与工作空间类型须一致（缺省 any 不限）
      const aud = plan !== undefined ? (catalog.plans.find((x) => x.id === plan)!.audience ?? "any") : "any";
      if (aud !== "any" && aud !== kindOf(t)) throw new CpError(409, "plan_audience_mismatch", aud === "personal" ? "这是个人套餐，不能用于团队" : "这是团队套餐，不能用于个人工作室");
      if (seats !== undefined) {
        if (!Number.isSafeInteger(seats) || seats < 1 || seats > 10_000) throw new CpError(400, "seats_invalid", "席位数须为 1–10000 的整数");
        const used = [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length;
        if (seats < used) throw new CpError(409, "seats_in_use", `在用席位 ${used} 个，席位数不能少于它（先由律所收回席位）`);
      }
      // 先按旧套餐与席位把周期滚到当前（跨期是惰性的：不先滚，上一期的历史行会按新套餐、新席位记下——账单历史就错了）
      qOf(t);
      if (plan !== undefined) t.plan = plan;
      if (seats !== undefined && seats !== t.seats) {
        t.seats = seats;
        issueLicense(t);
      }
      qOf(t);
    },
    setAccountsRequired(tid, required) {
      tenantOf(tid).accounts_required = required === true;
      feedVersion += 1;
    },
    issueActivationCode(tid, { member, ttlHours = 14 * 24 }) {
      return issueCode(tenantOf(tid), { kind: "founder", member: { slug: member.slug, name: member.name ?? null, role: "admin" }, ttlHours, by: opsActor.id });
    },
    revokeActivationCode(tid, activationId, o2 = {}) {
      const t = tenantOf(tid);
      const r = t.activations.get(activationId);
      if (!r) throw new CpError(404, "activation_unknown", "没有这个开通码");
      if (r.status === "consumed") throw new CpError(409, "activation_consumed", "开通码已使用，不能作废（请改为吊销设备）");
      r.status = "revoked";
      r.member.name = null;
      for (const jr of t.joinRequests.values()) if (jr.activation_id === r.id && jr.status === "pending") Object.assign(jr, { status: "rejected", decided_at: iso(), decided_by: o2.by ?? opsActor.id });
    },
    setQuotaCap(tid, cap) {
      const { q, ctx } = qOf(tenantOf(tid));
      quotaSetCap(q, ctx, cap, opsActor.id === "ops" ? null : opsActor.id);
    },
    sweepOnboarding() {
      const t0 = now();
      let names = 0;
      let removed = 0;
      for (const t of tenants.values()) {
        const jrsOf = new Map<string, JoinRequestRecord[]>();
        for (const jr of t.joinRequests.values()) jrsOf.set(jr.activation_id, [...(jrsOf.get(jr.activation_id) ?? []), jr]);
        for (const r of [...t.activations.values()]) {
          const jrs = jrsOf.get(r.id) ?? [];
          const expired = Date.parse(r.expires_at) <= t0;
          if (r.member.name !== null && (expired || jrs.length > 0 || r.status === "consumed" || r.status === "revoked")) {
            r.member.name = null;
            names += 1;
          }
          const pendingLive = jrs.some((x) => x.status === "pending" && Date.parse(x.created_at) + 7 * DAY_MS > t0);
          const finished = r.status === "consumed" || r.status === "revoked" || expired;
          if (!finished || pendingLive) continue;
          const ends = [Date.parse(r.consumed_at ?? ""), Math.min(Date.parse(r.expires_at), t0), ...jrs.map((x) => Date.parse(x.decided_at ?? "") || Date.parse(x.created_at) + 7 * DAY_MS)].filter(Number.isFinite);
          if (Math.max(...ends) + 31 * DAY_MS > t0) continue;
          for (const jr of jrs) t.joinRequests.delete(jr.id);
          t.activations.delete(r.id);
          codeIndex.delete(r.code_mac);
          removed += 1;
        }
        // 第 72 批（U-2）：电脑“接收团队共享事项”申请没有邀请——处理完（或 7 天未处理过期）31 天后删掉
        for (const jr of [...t.joinRequests.values()]) {
          if (jr.kind !== "upgrade") continue;
          const end = jr.status === "pending" ? Date.parse(jr.created_at) + 7 * DAY_MS : Date.parse(jr.decided_at ?? "") || Date.parse(jr.created_at) + 7 * DAY_MS;
          if (end + 31 * DAY_MS > t0) continue;
          t.joinRequests.delete(jr.id);
          removed += 1;
        }
      }
      return { names_cleared: names, records_removed: removed };
    },
    tenant: (tid) => tenants.get(tid),
    account: (email) => {
      const aid = accountByEmail.get(String(email).toLowerCase());
      return aid ? accounts.get(aid) : undefined;
    },
    staff: (email) => {
      const aid = staffByEmail.get(String(email).toLowerCase());
      return aid ? staff.get(aid) : undefined;
    },
    seal(kind, body) {
      if (!signer.sealSync) throw new Error("接独立签名服务时不能在进程内签任意文档（A-8）");
      return signer.sealSync(kind, body);
    },
    touch() {
      feedVersion += 1;
    },
  };
  // 运维操作（开通、续订、吊销等）之后同样落盘，并记运营审计（S14）：先记“成功”再写盘，写盘失败补记“已撤销”
  // 数值明细（复核 S9A-09）只放整数；成员只记席位编号（复核 S9A-11：成员编号可能是姓名拼音，流水不可删）
  const seatOf = (tid: string, uid: unknown): string | null => tenants.get(tid)?.seatsByUser.get(String(uid))?.sid ?? null;
  const OPS_AUDIT: Readonly<Record<string, { action: string; target?: (args: unknown[]) => string | null; detail?: (args: unknown[]) => Record<string, number> | undefined }>> = {
    createTenant: {
      action: "tenant.create",
      detail: (a) => {
        const x = (a[0] ?? {}) as { seats?: unknown };
        return { seats: Number(x.seats) || 0 };
      },
    },
    renewLicense: { action: "license.renew", detail: (a) => ({ days: Math.floor(Number(a[1])) || 0 }) },
    terminateLicense: { action: "license.terminate" },
    revokeDevice: { action: "device.revoke", target: (a) => String(a[1]) },
    revokeSeat: { action: "seat.revoke", target: (a) => seatOf(String(a[0]), a[1]) },
    boostQuota: { action: "quota.boost", detail: (a) => ({ pct: Math.floor(Number(a[1])) || 0 }) },
    // 第 71 批：席位变化记下原值（审计 detail 只收数字；控制台“操作记录”据此写“席位 2 → 4”）
    setPlan: { action: "plan.change", detail: (a) => { const x = (a[1] ?? {}) as { seats?: unknown }; const from = tenants.get(String(a[0] ?? ""))?.seats; return x.seats === undefined ? { plan: 1 } : { seats: Number(x.seats) || 0, ...(typeof from === "number" ? { seats_from: from } : {}) }; } },
    setAccountsRequired: { action: "accounts.policy", detail: (a) => ({ required: a[1] === true ? 1 : 0 }) },
    issueActivationCode: { action: "activation.issue" },
    revokeActivationCode: { action: "activation.revoke", target: (a) => String(a[1]) },
    setQuotaCap: { action: "quota.cap_set", detail: (a) => (a[1] === null ? { uncapped: 1 } : { cap_pct: Math.floor(Number(a[1])) || 0 }) },
  };
  /** 路由代为调用运维操作时为真：审计由路由按设备执行者记，包装不再按“运营”记一条。 */
  let routeCall = false;
  const viaRoute = <T>(fn: () => T): T => {
    routeCall = true;
    try {
      return fn();
    } finally {
      routeCall = false;
    }
  };
  const ops: ControlPlaneOps = Object.fromEntries(
    Object.entries(rawOps).map(([k, fn]) => [
      k,
      (...args: unknown[]) => {
        const spec = routeCall ? undefined : OPS_AUDIT[k];
        const tid = k === "createTenant" ? String((args[0] as { tid?: unknown } | undefined)?.tid ?? "") : String(args[0] ?? "");
        const detail = spec?.detail?.(args);
        const entry = spec ? { tid, actor: opsActor, action: spec.action, target: spec.target ? spec.target(args) : null, ...(detail ? { detail } : {}) } : null;
        let r: unknown;
        try {
          r = (fn as (...a: unknown[]) => unknown)(...args);
          if (entry && tenants.has(tid)) audit({ ...entry, result: "ok" });
        } catch (e) {
          rollback();
          // 被拒记录同样按“租户 + 执行者 + 动作 + 分钟”限量（复核 RA10B-08：运营接口走网络后，被拒请求不能撑大律所的流水）
          if (entry && tenants.has(tid) && rejectedAllowed(entry)) {
            try {
              auditLog.append({ ...entry, result: `rejected:${e instanceof CpError || e instanceof QuotaError || e instanceof RoutingError || e instanceof PlanError || e instanceof RegError ? e.code : "error"}` }, iso());
            } catch {
              // 审计写不进去：操作本身已失败
            }
          }
          throw e;
        }
        // 路由代调时不在这里写盘（复核 S9A-03）：由路由的 send 统一按“审计 → 写盘 → 回复”执行，审计写不进去即整个操作回滚
        if (k !== "tenant" && k !== "seal" && k !== "account" && k !== "staff" && !routeCall) {
          try {
            persistNow();
          } catch (e) {
            if (entry) {
              try {
                auditLog.append({ ...entry, result: "rolled_back:state_persist_failed" }, iso());
              } catch {
                // 同上
              }
            }
            throw e;
          }
        }
        return r;
      },
    ]),
  ) as unknown as ControlPlaneOps;

  /** 第 75 批（V49，A1）：同一设备编号换钥时，本人重新验证（新建会话）的有效窗口。 */
  const DEVICE_REVERIFY_WINDOW_MS = 10 * 60_000;
  /** 持久化单调阈值，区分同一秒内的旧、新凭据。签名服务使用同一个下限作为签发时刻。 */
  const credentialCutoff = (d: DeviceRecord): number => Math.max(Math.floor(now() / 1000), d.min_credential_iat ?? 0) + 1;
  /** 已登记、未吊销的设备公钥（设备签名请求核验用）。 */
  const devicePub = (tid: string, deviceId: string): string | null => {
    const d = tenants.get(tid)?.devices.get(deviceId);
    return d && !d.revoked_at ? d.cert.signPublicKeyPem : null;
  };

  const readBody = async (req: IncomingMessage): Promise<string> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > (o.maxBodyBytes ?? 256 * 1024)) throw new CpError(413, "body_too_large", "请求体过大");
      chunks.push(c as Buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
  };

  const parseJson = (raw: string): Record<string, unknown> => {
    if (!raw) return {};
    try {
      const v = JSON.parse(raw) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not object");
      return v as Record<string, unknown>;
    } catch {
      throw new CpError(400, "body_not_json", "请求体不是 JSON 对象");
    }
  };

  /** 只发送、不持久化（错误应答用）。 */
  const sendRaw = (res: ServerResponse, status: number, body: unknown) => {
    const s = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(s), "cache-control": "no-store" });
    res.end(s);
  };
  /**
   * “被拒绝”记录限速（复核 S9A-10）：同一租户、同一执行者、同一动作每分钟至多 10 条，之后的同类拒绝不再进流水
   * （已认证设备反复发同一个被拒请求不能撑大流水、也不能每条都同步写盘拖慢全平台）。
   */
  /**
   * 凭据签发限速（复核 S9A-23）：同一设备每小时至多签 12 张席位令牌 / 支持凭据（正常续期每天一次、上传每次一张）——
   * 成功的签发都要记审计并同步写盘，不能让一台设备反复申请撑大流水。
   */
  const issueWindow = new Map<string, { hour: number; n: number }>();
  const issueAllowed = (tid: string, dev: string, action: string): boolean => {
    const hour = Math.floor(now() / 3600_000);
    const k = `${tid}\u0000${dev}\u0000${action}`;
    if (issueWindow.size > 50_000) issueWindow.clear();
    const w = issueWindow.get(k);
    if (!w || w.hour !== hour) {
      issueWindow.set(k, { hour, n: 1 });
      return true;
    }
    w.n += 1;
    return w.n <= 12;
  };
  /**
   * 第 74 批（QB-5）：限额只按真正签发计——原来先计数、再判“没有席位 / 许可到期 / 要登录 / 版本过旧”，等席位的电脑每次同步都来问一次，
   * 不签发的答复也占了限额，很快被限流；分到席位后要等到下一个整点小时才拿得到（实测 37 分钟）。现在各项核对都通过、马上要签发时才计数；
   * 超限答 429 并附到下一个整点的秒数（客户端据此退避，不再每次同步都来）。被拒的请求另有“被拒绝记录限速”（rejectedAllowed），不会撑大流水。
   */
  const issueGate = (tid: string, dev: string, action: string): void => {
    if (issueAllowed(tid, dev, action)) return;
    const wait = Math.max(1, Math.ceil((3600_000 - (now() % 3600_000)) / 1000));
    throw new CpError(429, "rate_limited", "签发过于频繁，请稍后再试", { retry_after_s: wait });
  };
  const rejectedWindow = new Map<string, { minute: number; n: number }>();
  const rejectedAllowed = (e: Omit<AuditEntry, "result">): boolean => {
    const minute = Math.floor(now() / 60_000);
    const k = `${e.tid}\u0000${e.actor.id}\u0000${e.action}`;
    const w = rejectedWindow.get(k);
    if (rejectedWindow.size > 50_000) rejectedWindow.clear();
    if (!w || w.minute !== minute) {
      rejectedWindow.set(k, { minute, n: 1 });
      return true;
    }
    w.n += 1;
    return w.n <= 10;
  };
  /** 本请求要记的运营审计（设备签名核验通过之后才记：未认证的请求只进访问日志，不能用来撑大律所的审计流水）。 */
  /** extra：同一请求顺带发生的写操作（如登记时自动分配席位；复核 S9A-22），与主记录同样“先记、写盘失败补记已撤销”。 */
  const auditCtx = new WeakMap<ServerResponse, { entry: Omit<AuditEntry, "result">; written: boolean; extra?: Omit<AuditEntry, "result">[] }>();
  const send = (res: ServerResponse, status: number, body: unknown) => {
    // 先记审计、再持久化、再回复：吊销、席位、发布一旦回复成功即已落盘且有审计（写盘失败 → 外层补记“已撤销”）
    const ctx = auditCtx.get(res);
    if (ctx && !ctx.written) {
      for (const x of ctx.extra ?? []) audit({ ...x, result: "ok" });
      audit({ ...ctx.entry, result: "ok" });
      ctx.written = true;
    }
    persistNow();
    const s = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(s), "cache-control": "no-store" });
    res.end(s);
  };

  /**
   * 已吊销设备的签名请求（签名仍用它登记时的公钥核验）→ 403 + 控制面签名的吊销通知（复核 S6-A02、S6-B01）：
   * 设备据此进入退出模式。只有签名有效的请求才拿得到通知（通知本身只是收紧信号）。
   */
  const revokedNotice = async (req: IncomingMessage, path: string, raw: string): Promise<void> => {
    const v = verifyDeviceRequest(req.headers, { method: req.method ?? "GET", path, body: raw }, {
      publicKeyFor: (tid, deviceId) => {
        const d = tenants.get(tid)?.devices.get(deviceId);
        return d && d.revoked_at ? d.cert.signPublicKeyPem : null;
      },
      now: now(),
      seenNonce,
    });
    if (!v.ok) return;
    const d = tenants.get(v.tid)!.devices.get(v.deviceId)!;
    const body: DeviceRevocationNotice = { tid: v.tid, device_id: v.deviceId, revoked_at: d.revoked_at! };
    throw new CpError(403, "device_revoked", "设备已吊销", { notice: await seal("kwl-device-revoked", body) });
  };

  /** 设备签名请求核验 → 设备记录（未吊销）；已吊销设备得到签名的吊销通知。 */
  const authDevice = async (req: IncomingMessage, path: string, raw: string): Promise<{ t: TenantRecord; dev: DeviceRecord }> => {
    const v = verifyDeviceRequest(req.headers, { method: req.method ?? "GET", path, body: raw }, { publicKeyFor: devicePub, now: now(), seenNonce });
    if (!v.ok) {
      if (v.reason === "device_unknown_or_revoked") await revokedNotice(req, path, raw);
      // 时钟偏差：附控制面当前时间，客户端据此告警“本机时钟快 / 慢约几分钟”（复核 S6-B37）
      throw new CpError(401, v.reason, "设备签名无效、设备未登记或已吊销", v.reason === "device_auth_stale" ? { server_time: iso() } : undefined);
    }
    const t = tenantOf(v.tid);
    // 第 72 批（验收 Q-1）：设备最近一次签名请求（只在内存）
    deviceSeen.set(`${v.tid}\u0000${v.deviceId}`, now());
    return { t, dev: t.devices.get(v.deviceId)! };
  };

  /**
   * 账号闸（第 44 批，主文 §2.5）：要求账号登录的律所，签发席位令牌与各服务专用凭据前须有本设备上的有效会话、账号有效、账号就是证书上的成员。
   * 会话还没绑设备（登录在激活之前）就在此绑定。
   */
  const accountGate = (req: IncomingMessage, t: TenantRecord, dev: DeviceRecord): void => {
    if (t.accounts_required !== true) return;
    let me: { s: SessionRecord; a: AccountRecord };
    try {
      me = sessionOf(req, true)!;
    } catch (e) {
      return authErr(e);
    }
    if (me.a.tid !== t.tid || uidOfAccount(me.a) !== dev.cert.memberId) throw new CpError(403, "session_member_mismatch", "登录的账号不是这台电脑上的成员：请用本机成员的账号重新登录");
    if (me.s.device_id !== null && me.s.device_id !== dev.cert.deviceId) throw new CpError(401, "session_invalid", "登录已失效，请重新登录");
    // 安全审查 S-02：会话种类由客户端自报——网页会话不能当作这台电脑的登录（否则不占名额、也撤不掉）
    if (me.s.kind !== "desktop") throw new CpError(401, "session_invalid", "这次登录不是在客户端上完成的：请在客户端重新登录");
    if (me.s.device_id === null) {
      // 第 71 批（D-298）：会话第一次绑到这台电脑（换账号打开已有档案时登录不带签名，在这里才绑）也要占名额——别的电脑同时登录已满时不绑，
      // 告诉客户端回登录页由本人选一台退出登录（code 归入要重新登录的一类）
      if (me.s.kind === "desktop" && deviceRoomOf(me.a, dev.cert.deviceId) !== "ok") throw new CpError(401, "session_device_limit", `这个账号同时登录的电脑已达上限（${deviceLimitOf(me.a)} 台）：请重新登录，并选一台电脑退出登录`);
      bindSession(me.s, dev.cert.deviceId);
    }
  };

  /**
   * 第 74 批（SR3-P1-1）：团队工作空间（kind = team，含律所版）里客户端版本低于 clients.team_min_version 的设备。
   * 版本取设备记录上的 client_version——每次同步第一步的 /v1/devices/register（设备签名覆盖请求体）带的 client.version，升级 / 降级后下一次登记即更新；
   * 没报版本（记为 legacy）、记录里没有、格式不对的一律按低版本处理。不用会话里的 client（登录时的版本，升级后不更新，会误拦）。
   * 个人工作室不受影响。
   */
  const teamClientBelow = (t: TenantRecord, d: DeviceRecord): boolean =>
    kindOf(t) === "team" && !(typeof d.client_version === "string" && CLIENT_VERSION_RE.test(d.client_version) && compareVersion(d.client_version, teamMinVersion) >= 0);
  /**
   * 不签发席位令牌与中继凭据：0.12.0 会在重启时接管并执行同步来的同事任务（费用记在它的席位上），FX4 只在 0.13.0 内核里生效。
   * 代码用旧客户端认识的 client_outdated（426 + min_version）：0.12.0 据此在发起任务、问答时提示“客户端版本过旧，请升级到 0.13.0 或以上”
   * （按 e885a24f 核对：只记在这个工作空间内核的内存里、只挡经中软的 AI 任务与说法，不吊销、不清数据、不进退出模式；个人工作室是另一个内核，不受影响）。
   * scope = "team" 让新客户端说“团队共享需要 x.y.z 或更新的客户端”。
   */
  const teamVersionGate = (t: TenantRecord, d: DeviceRecord): void => {
    if (teamClientBelow(t, d)) throw new CpError(426, "client_outdated", `团队共享需要 ${teamMinVersion} 或更新的客户端：请升级`, { min_version: teamMinVersion, scope: "team" });
  };

  /** 服务间凭据（网关、检索服务；G0 共享密钥，生产为 mTLS）。 */
  const requireService = (req: IncomingMessage): void => {
    const h = req.headers.authorization;
    const tok = typeof h === "string" ? /^Bearer\s+(.+)$/i.exec(h)?.[1] ?? "" : "";
    const a = Buffer.from(tok);
    const b = Buffer.from(o.serviceSecret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new CpError(401, "service_auth_invalid", "服务凭据无效");
  };

  const ROLE_RANK: Readonly<Record<string, number>> = { node: -1, assistant: 0, lawyer: 1, partner: 2, admin: 3 };
  /** 第 72 批（安全审查 P2-2）：平台停用了这个人的主账号 = 停用这个人（他的全部工作空间）。团队停用主账号的成员身份不算（disabled_by = team）。 */
  const personBlocked = (a: AccountRecord): boolean => {
    const p = primaryOf(a);
    return p.status === "disabled" && p.disabled_by === "platform";
  };
  /** 这个成员身份此刻可用：本身有效，且这个人没有被平台停用。 */
  const memberActive = (a: AccountRecord): boolean => a.status === "active" && !personBlocked(a);
  /**
   * 第 73 批（契约 1.1）：团队名单里的状态——active 在用；removed 被团队移出；left 本人退出团队；disabled 其余停用
   * （团队停用、平台停用这个身份或这个人）。平台停用优先于移出 / 退出的记法沿用 removeMember（disabled_by = platform 时不改 disabled_kind）。
   */
  const rosterStatusOf = (a: AccountRecord): "active" | "disabled" | "removed" | "left" => {
    if (memberActive(a)) return "active";
    if (a.status === "disabled" && a.disabled_by === "team" && a.disabled_kind === "removed") return "removed";
    if (a.status === "disabled" && a.disabled_by === "team" && a.disabled_kind === "left") return "left";
    return "disabled";
  };
  /**
   * 第 74 批（v1.9.0，D-313）：离开团队的成员按账号现状核对（与团队名单同一口径：rosterStatusOf 不是 active 的）。
   * - 新离开的记下第一次看到的时刻；原因变了（例如移出后又被平台停用）只改原因、不改时刻；重新启用的撤出；
   * - 例外（FX3，SR2-P2-3）：原因由 disabled（停用：只锁不清）变为 removed / left（进入 30 天清除）时，时刻改为这次变更的时刻——
   *   30 天清除从被移出 / 退出起算，不把停用期间算进去（先停用一个多月再移出，不会在移出后第一次核对就被清除）。
   *   只改时刻的取值、不加字段：1.8.0 原样读回写回；回滚期间发生的 disabled → removed 在升级回来后第一次核对时按“这次看到的时刻”记（偏晚、偏保守）；
   * - 有任何变化：该租户目录版本 +1、订阅版本 +1（客户端只认更高版本的目录——不会把旧名单当新的；回放的旧目录照旧被拒）。
   * 只依据账号状态，不吊销任何设备（D-313：停用可随时启用）。调用点：每次落盘前（persistNow）、签目录与订阅之前。
   */
  const syncDeparted = (t: TenantRecord, members: AccountRecord[]): boolean => {
    const cur = t.departed ?? {};
    const next: Record<string, { at: string; reason: DepartedReason }> = {};
    for (const a of members) {
      const st = rosterStatusOf(a);
      if (st === "active") continue;
      const uid = uidOfAccount(a);
      const was = cur[uid];
      const restart = was?.reason === "disabled" && (st === "removed" || st === "left");
      next[uid] = { at: was && !restart ? was.at : iso(), reason: st };
    }
    const keys = Object.keys(next).sort();
    const same = keys.length === Object.keys(cur).length && keys.every((k) => cur[k]?.at === next[k]!.at && cur[k]?.reason === next[k]!.reason);
    if (same) return false;
    t.departed = Object.fromEntries(keys.map((k) => [k, next[k]!]));
    t.directoryVersion += 1;
    feedVersion += 1;
    return true;
  };
  let approversSync: ((t: TenantRecord) => void) | null = null;
  const syncDepartedAll = (): void => {
    const byTid = new Map<string, AccountRecord[]>();
    for (const a of accounts.values()) {
      const l = byTid.get(a.tid);
      if (l) l.push(a);
      else byTid.set(a.tid, [a]);
    }
    for (const t of tenants.values()) if (t.departed || byTid.has(t.tid)) syncDeparted(t, byTid.get(t.tid) ?? []);
    // V55：停用、移出或改了角色的人同时从本所知识库的批准人里停任（写上时刻）
    for (const t of tenants.values()) if (t.governance?.knowledge_approvers?.length) approversSync?.(t);
  };
  /** 目录与订阅里的离开名单（按成员编号排序）。 */
  const departedList = (t: TenantRecord): { uid: string; at: string; reason: DepartedReason }[] =>
    Object.entries(t.departed ?? {})
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([uid, v]) => ({ uid, at: v.at, reason: v.reason }));
  /**
   * 第 72 批（安全审查 P0-2）：设备签名请求的有效角色——账号存在时取证书角色与账号当前角色中较低者（被降级的管理员，其电脑即刻失去管理权限）；
   * 账号已停用 / 已移出团队（或这个人被平台停用）一律 403；没有账号的历史成员照旧看证书。设备记录不吊销（契约原样），只是不再有管理权限。
   */
  const effectiveRoleOf = (t: TenantRecord, dev: DeviceRecord): string => {
    const a = accountOfMember(t.tid, dev.cert.memberId);
    if (!a) return dev.cert.role;
    if (!memberActive(a)) throw new CpError(403, "account_disabled", "这台电脑所属的成员身份已停用或已移出团队：不能再做这项操作");
    return (ROLE_RANK[a.role] ?? -1) < (ROLE_RANK[dev.cert.role] ?? -1) ? a.role : dev.cert.role;
  };
  /** 第 72 批（安全审查 P0-2）：这台电脑的成员身份已停用 / 移出时，不再签发席位令牌、各服务专用凭据与许可。 */
  const requireDeviceMemberActive = (t: TenantRecord, dev: DeviceRecord): void => {
    const a = accountOfMember(t.tid, dev.cert.memberId);
    if (a && !memberActive(a)) throw new CpError(403, "account_disabled", "这台电脑所属的成员身份已停用或已移出团队");
  };
  /**
   * 收紧类管理动作（吊销设备与席位、读本所操作记录）：管理员或合伙人设备（与本机吊销的角色口径一致；复核 S6-B04）。
   * 第 72 批：按有效角色判（P0-2）；账号签发钥签的电脑不行（P1-1：团队管理员 / 合伙人在网页 / 会话接口上做这些）。
   */
  const requireRevoker = (t: TenantRecord, dev: DeviceRecord): void => {
    const r = effectiveRoleOf(t, dev);
    if (r !== "admin" && r !== "partner") throw new CpError(403, "revoker_required", "需要管理员或合伙人设备");
    if (certIssuerOf(dev.cert) === "account_ca") throw new CpError(403, "firm_root_device_required", "这项操作只能在律所根签发的电脑上进行，或在网页控制台用管理员账号操作");
  };

  const requireAdmin = (t: TenantRecord, dev: DeviceRecord): void => {
    if (effectiveRoleOf(t, dev) !== "admin") throw new CpError(403, "admin_required", "需要管理员设备");
    // 第 66 批（V40，D-292）：控制面签的账号设备证书不能做团队管理动作（批准成员、发邀请、发布策略与连接器、设律所上限）——只认律所根签发的电脑
    if (certIssuerOf(dev.cert) === "account_ca") throw new CpError(403, "firm_root_device_required", "这项操作只能在律所开通时的那台电脑上进行");
  };

  /**
   * 第 72 批（U-2）：一份“接收团队共享事项”申请此刻还能不能批准——设备记录仍在、未吊销、仍是账号签发钥签的、两把公钥与申请一致；
   * 成员身份有效（未停用 / 未移出、这个人未被平台停用）、就是这台电脑证书上的成员；申请里的角色不高于账号当前角色。
   */
  /** 第 72 批（U-2）：这台电脑有没有一份仍有效、等管理员确认的“接收团队共享事项”申请（电脑行只读显示用）。 */
  const sharePending = (t: TenantRecord, deviceId: string): boolean =>
    [...t.joinRequests.values()].some((x) => x.kind === "upgrade" && x.device_id === deviceId && x.status === "pending" && Date.parse(x.created_at) + 7 * DAY_MS > now());
  /**
   * 第 76 批（第三轮评分环境准备发现）：账号新电脑的入组申请还能不能批。申请里的角色是登录那一刻账号的角色（开通记录 member.role），
   * 之后被移出 / 停用，或角色被改过，这份申请就不再代表他现在的身份：被降级的成员不能借旧申请拿到比现在高的角色的律所根证书。
   * 不是账号申请（邀请码申请）返回 null。
   */
  const accountJoinState = (t: TenantRecord, jr: JoinRequestRecord): "ok" | "member_inactive" | "role_changed" | null => {
    if (jr.kind === "upgrade") return null;
    const rec = t.activations.get(jr.activation_id);
    if (!rec?.via_account) return null;
    const acc = accounts.get(rec.via_account);
    if (!acc || acc.tid !== t.tid || !memberActive(acc)) return "member_inactive";
    return acc.role === jr.role ? "ok" : "role_changed";
  };
  /** 作废这个账号“账号新电脑”的开通记录与待批准申请（移出、停用、改角色时；他再登录会按现在的身份重新申请）。返回作废的申请数。 */
  const voidAccountJoins = (t: TenantRecord, x: AccountRecord, why: "member_removed" | "role_changed"): number => {
    let n = 0;
    for (const r of t.activations.values())
      if (r.via_account === x.aid && (r.status === "claimed" || r.status === "open")) {
        r.status = "revoked";
        for (const jr of t.joinRequests.values())
          if (jr.activation_id === r.id && jr.status === "pending") (Object.assign(jr, { status: "withdrawn", decided_at: iso(), decided_by: why }), (n += 1));
      }
    return n;
  };
  const upgradeLive = (t: TenantRecord, jr: JoinRequestRecord): boolean => {
    const d = t.devices.get(jr.device_id);
    if (!d || d.revoked_at || certIssuerOf(d.cert) !== "account_ca") return false;
    if (d.cert.signPublicKeyPem !== jr.sign_pub || d.cert.encPublicKeyPem !== jr.enc_pub) return false;
    const acc = accounts.get(jr.aid ?? "");
    if (!acc || acc.tid !== t.tid || uidOfAccount(acc) !== d.cert.memberId || !memberActive(acc)) return false;
    return (ROLE_RANK[jr.role] ?? 99) <= (ROLE_RANK[acc.role] ?? -1) && (ROLE_RANK[jr.role] ?? 99) <= (ROLE_RANK[d.cert.role] ?? -1);
  };

  /**
   * strict = true（新收的签名：草稿签名、发布；安全审查 P0-2）：成员身份已停用 / 移出、或账号已不是管理员的电脑，签名不再计数。
   * 已发布文档的历史签名照旧按“当时有效”核（不因之后的降级而让现行策略失效）。
   */
  const adminCheck = (t: TenantRecord, bytes: Buffer, sigs: AdminSignature[], at: Date = new Date(now()), strict = false) =>
    verifyAdminSignatures(bytes, sigs, {
      rootPublicKeyPem: t.root_public_key_pem ?? "",
      threshold: adminThresholdForEdition(t.edition),
      revokedDevices: new Set(
        [...t.devices.values()]
          .filter((d) => {
            if (d.revoked_at) return true;
            if (!strict) return false;
            const a = accountOfMember(t.tid, d.cert.memberId);
            return !!a && (!memberActive(a) || a.role !== "admin");
          })
          .map((d) => d.cert.deviceId),
      ),
      now: at,
    });

  const signingBytesOf = (d: DraftRecord): Buffer => (d.kind === "policy" ? policySigningBytes(d.doc as FirmPolicyDoc) : connectorSigningBytes(d.doc as FirmConnectorDoc));

  // 签发与到期取同一时刻（复核 S6-C01：两次取时钟跨过毫秒边界时有效期多 1 毫秒，客户端按“有效期超过 30 天”拒收）
  const directoryBody = (t: TenantRecord, iat = now()): DirectoryBody => {
    // 第 74 批（D-313）：先按账号现状核对离开名单（有变化即版本 +1，随这次回复写盘）
    syncDeparted(t, [...accounts.values()].filter((a) => a.tid === t.tid));
    return directoryBodyOf(t, iat);
  };
  const directoryBodyOf = (t: TenantRecord, iat: number): DirectoryBody => ({
    tid: t.tid,
    version: t.directoryVersion,
    issued_at: iso(iat),
    expires_at: iso(iat + 30 * DAY_MS),
    devices: [...t.devices.values()].map((d) => d.cert),
    revoked_devices: [
      ...[...t.devices.values()].filter((d) => d.revoked_at).map((d) => ({ device_id: d.cert.deviceId, revoked_at: d.revoked_at! })),
      ...[...t.preRevoked].map(([device_id, r]) => ({ device_id, revoked_at: r.revoked_at })),
    ],
    revoked_seats: [...[...t.seatsByUser.values()].filter((s) => s.revoked_at).map((s) => s.sid), ...(t.retired_seats ?? [])],
    departed_members: departedList(t),
  });

  // ─── V55：本所治理（规则与状态在 governance.ts；谁能调、记什么审计在各路由） ───
  const gov = createGovernance({
    now,
    newId,
    accountsOf: (t) => [...accounts.values()].filter((a) => a.tid === t.tid),
    accountOfMember: (tid, uid) => accountOfMember(tid, uid),
    uidOf: (a) => uidOfAccount(a),
    memberActive: (a) => memberActive(a),
    isTeam: (t) => kindOf(t) === "team",
    officeEnabled: (t) => officeOf(t).enabled,
    persist: () => persistNow(),
    bump: () => {
      feedVersion += 1;
    },
    deviceOwner: (t, id) => t.devices.get(id)?.cert.memberId ?? null,
    directoryStamp: (t) => ((b) => ({ version: b.version, digest: directoryDigest(b) }))(directoryBody(t)),
  });
  approversSync = (t) => gov.syncApprovers(t);
  // ─── V55 D5：合同、结算单与返还 ───
  const firmBilling = createFirmBilling({
    now,
    book,
    qOf: (t) => qOf(t),
    planFor: (t) => planFor(t),
    price: (model) => {
      const m = model === undefined || model === null ? (resolvePrice(currentPrices(routing), routing, defaultAlias(), null)?.key ?? null) : model;
      return { model: m, index: priceIndexOf(m), version: currentPrices(routing).version };
    },
    nameOf: (t, uid) => memberLabel(t, uid),
    notify: (t, to, n) => gov.notify(t, to === "admins" ? [...gov.withRole(t, "admin"), ...gov.withRole(t, "partner")] : to, n),
    bump: () => {
      feedVersion += 1;
    },
  });
  /** 吊销一台电脑并让它上面的登录一起失效（本人否认、离职停用共用；审计由调用方记）。 */
  const revokeDeviceFully = (t: TenantRecord, deviceId: string, by: string): void => {
    viaRoute(() => ops.revokeDevice(t.tid, deviceId, { by }));
    revokeSessions((x) => x.device_id === deviceId && accounts.get(x.aid)?.tid === t.tid, "device_revoked");
  };
  /** 操作记录的每日链头：当天（北京时间）第一次看到时记下此刻的链头。之后改写或删掉已有记录，就和律所手里的头对不上。 */
  const stampAuditHead = (t: TenantRecord): boolean => {
    const date = dayOf(now());
    const last = t.audit_heads?.at(-1);
    if (last && last.date >= date) return false;
    const h = auditLog.head(t.tid);
    t.audit_heads = [...(t.audit_heads ?? []), { date, seq: h.seq, hash: h.hash, signed_at: iso() }].slice(-AUDIT_HEADS_MAX);
    return true;
  };
  const auditHeadsBody = (t: TenantRecord): AuditHeadsBody => (stampAuditHead(t), { tid: t.tid, issued_at: iso(), heads: t.audit_heads ?? [] });
  const v55Daily = (): void => {
    for (const t of tenants.values()) {
      stampAuditHead(t);
      gov.sweep(t);
      // V55 D5：上游价格变动超过合同约定的比例，提醒运营登记（同一版价目只提醒一次）
      const up = firmBilling.upstreamPending(t);
      const key = `upstream:${currentPrices(routing).version}`;
      if (up !== null && !t.quota.alerts_sent.includes(key)) {
        t.quota.alerts_sent.push(key);
        addAlert({ kind: "upstream_price", level: "warn", tid: t.tid, aid: null, provider: null, pct: Math.round(up), message: `${t.name ?? t.tid}：上游价格较合同基准变动 ${up}%，超过约定比例，请在客户详情里登记每席额度调整` });
      }
    }
    for (const c of routeChanges) if (c.status === "pending" && Date.parse(c.expires_at) <= now()) Object.assign(c, { status: "expired", body: null });
    records.prune(now());
  };
  const v55Timer = setInterval(() => whenIdle(v55Daily), 600_000);
  v55Timer.unref();
  /** 通知与确认记录给界面看的样子：成员编号旁边带姓名（网页没有本机名单）。 */
  const nameOfUid = (t: TenantRecord, uid: string): string => accountOfMember(t.tid, uid)?.name ?? uid.replace(`usr_${t.tid.slice(4)}_`, "");
  const confirmationView = (t: TenantRecord, c: MatterConfirmation | IsolationRelease) => ({ ...(c.action === "release_isolation" ? c : publicConfirmation(c)), requested_by_name: nameOfUid(t, c.requested_by), owner_names: c.owners.map((u) => nameOfUid(t, u)), decided_by_name: c.decided_by ? nameOfUid(t, c.decided_by) : null });

  /** V55：设备签名的治理接口（契约 §2～§10）。返回 true = 已应答。 */
  const governanceDeviceRoute = async (_req: IncomingMessage, res: ServerResponse, method: string, p: string, _url: URL, raw: string, t: TenantRecord, dev: DeviceRecord, mark: (action: string, target?: string | null) => void): Promise<boolean> => {
    const uid = dev.cert.memberId;
    const detail = (d: Record<string, number>): void => {
      const c = auditCtx.get(res);
      if (c) c.entry.detail = d;
    };
    if (method === "GET" && p === "/v1/firm-governance") {
      requireDeviceMemberActive(t, dev);
      send(res, 200, await seal("kwl-firm-governance", gov.body(t)));
      return true;
    }
    if (method === "GET" && p === "/v1/notices") {
      requireDeviceMemberActive(t, dev);
      gov.sweep(t);
      send(res, 200, { ok: true, ...gov.noticesFor(t, uid) });
      return true;
    }
    const nr = /^\/v1\/notices\/(ntc_[A-Za-z0-9_-]{16})\/read$/.exec(p);
    if (method === "POST" && nr) {
      requireDeviceMemberActive(t, dev);
      gov.readNotice(t, uid, nr[1]!);
      send(res, 200, { ok: true });
      return true;
    }
    if (p === "/v1/matter-confirmations" && (method === "GET" || method === "POST")) {
      requireDeviceMemberActive(t, dev);
      if (method === "GET") {
        send(res, 200, { ok: true, confirmations: [...gov.confirmationsFor(t, uid), ...gov.releasesFor(t, uid)].sort((x, y) => (x.requested_at < y.requested_at ? 1 : -1)).slice(0, 200) });
        return true;
      }
      const ask = parseJson(raw);
      if (ask.action === "release_isolation") {
        mark("isolation.release_request");
        const r0 = gov.requestRelease(t, { uid, device: dev.cert.deviceId }, ask);
        const c0 = auditCtx.get(res);
        if (c0) c0.entry.target = r0.release.matter_id;
        detail({ duplicate: r0.duplicate ? 1 : 0 });
        send(res, 200, { ok: true, confirmation: r0.release, ...(r0.duplicate ? { duplicate: true } : {}) });
        return true;
      }
      mark("matter.confirm_request");
      const r = gov.requestConfirmation(t, { uid, device: dev.cert.deviceId }, ask);
      const c = auditCtx.get(res);
      if (c) c.entry.target = r.confirmation.matter_id;
      detail({ delete: r.confirmation.action === "delete" ? 1 : 0, duplicate: r.duplicate ? 1 : 0 });
      send(res, 200, { ok: true, confirmation: r.confirmation, ...(r.duplicate ? { duplicate: true } : {}) });
      return true;
    }
    const mc = /^\/v1\/matter-confirmations\/(mcf_[A-Za-z0-9_-]{16})\/(confirm|reject|withdraw)$/.exec(p);
    if (method === "POST" && mc) {
      requireDeviceMemberActive(t, dev);
      const release = gov.isReleaseId(t, mc[1]!);
      mark(`${release ? "isolation.release" : "matter.confirm"}_${mc[2] === "confirm" ? "approve" : mc[2]}`, mc[1]!);
      // 风控在电脑上确认：须是律所根签的证书（账号签发钥签的电脑，控制面自己就能造一台）
      if (mc[2] === "confirm" && certIssuerOf(dev.cert) !== "firm_root") throw new CpError(403, "firm_root_device_required", "这台电脑还没有被本所确认：请先让管理员确认这台电脑，或在网页控制台确认");
      if (release) {
        const y = gov.decideRelease(t, uid, mc[1]!, mc[2] as "confirm" | "reject" | "withdraw", raw ? parseJson(raw) : {});
        const c0 = auditCtx.get(res);
        if (c0) c0.entry.target = y.matter_id;
        send(res, 200, { ok: true, confirmation: y });
        return true;
      }
      const c = gov.decideConfirmation(t, uid, mc[1]!, mc[2] as "confirm" | "reject" | "withdraw", raw ? parseJson(raw) : {});
      const x = auditCtx.get(res);
      if (x) x.entry.target = c.matter_id;
      detail({ delete: c.action === "delete" ? 1 : 0 });
      send(res, 200, { ok: true, confirmation: c });
      return true;
    }
    // 核对码比对的结果（管理员电脑上每比一次报一次）：同一申请三次对不上即自动拒绝
    const jc = /^\/v1\/join-requests\/([A-Za-z0-9_-]{1,64})\/check$/.exec(p);
    if (method === "POST" && jc) {
      mark("join.check", jc[1]!);
      requireAdmin(t, dev);
      const b = parseJson(raw);
      if (typeof b.match !== "boolean") throw new CpError(400, "check_invalid", "match 须为 true 或 false");
      const jr = t.joinRequests.get(jc[1]!);
      if (jr?.decided_by === "check_code") {
        auditCtx.delete(res);
        send(res, 200, { ok: true, mismatches: jr.check_mismatches ?? 3, locked: true });
        return true;
      }
      if (!jr || jr.status !== "pending" || Date.parse(jr.created_at) + 7 * DAY_MS <= now()) throw new CpError(404, "join_unknown", "没有这个待批准的申请");
      if (!b.match) jr.check_mismatches = (jr.check_mismatches ?? 0) + 1;
      const n = jr.check_mismatches ?? 0;
      const lockedNow = n >= 3;
      if (lockedNow) {
        Object.assign(jr, { status: "rejected", decided_at: iso(), decided_by: "check_code" });
        gov.checkCodeLocked(t, { uid: `usr_${firmSlugOf(t.tid)}_${jr.member_slug}`, deviceId: jr.device_id });
      }
      detail({ match: b.match ? 1 : 0, mismatches: n, locked: lockedNow ? 1 : 0 });
      send(res, 200, { ok: true, mismatches: n, locked: lockedNow });
      return true;
    }
    const dr = /^\/v1\/devices\/([A-Za-z0-9_-]{1,128})\/receipt$/.exec(p);
    if (method === "POST" && dr) {
      mark("device.receipt", dr[1]!);
      requireDeviceMemberActive(t, dev);
      const target = t.devices.get(dr[1]!);
      if (!target || target.cert.memberId !== uid) throw new CpError(404, "device_unknown", "你名下没有这台电脑");
      if (dr[1] === dev.cert.deviceId) throw new CpError(409, "receipt_same_device", "不能在这台电脑上否认它自己：请在你的另一台电脑或网页上操作");
      const answer = parseJson(raw).answer;
      // 后来的电脑不能否认先来的：否则冒名加进来的那台反过来把本人原来的电脑挤掉
      if (answer === "not_mine" && !target.revoked_at && dev.registered_at > target.registered_at) throw new CpError(403, "receipt_older_device", "这台电脑登记得比它晚，不能在这里否认它：请在你原来的电脑上操作，或联系管理员移除");
      const r = gov.receipt(t, uid, dev.cert.deviceId, dr[1]!, answer);
      if (r.answer === "not_mine" && r.first && !target.revoked_at) revokeDeviceFully(t, dr[1]!, dev.cert.deviceId);
      if (!r.first) auditCtx.delete(res);
      else detail({ not_mine: r.answer === "not_mine" ? 1 : 0 });
      send(res, 200, { ok: true, device_id: dr[1], answer: r.answer, revoked: !!t.devices.get(dr[1]!)?.revoked_at });
      return true;
    }
    if (method === "POST" && (p === "/v1/firm-records/office" || p === "/v1/firm-records/labels")) {
      requireDeviceMemberActive(t, dev);
      const kind = p.endsWith("office") ? ("office" as const) : ("labels" as const);
      const rows = parseRecords(kind, parseJson(raw), now());
      if (!rows) throw new CpError(400, "record_invalid", "记录不合法：每批 1–100 条，只收约定的字段（不收文件内容、事项名称；标识日志也不收文件名）");
      let r: ReturnType<RecordsBook["append"]>;
      try {
        r = records.append(t.tid, kind, rows, { uid, dev: dev.cert.deviceId }, now());
      } catch {
        throw new CpError(500, "records_unavailable", "记录暂时写不进去：稍后会自动重发");
      }
      send(res, 200, { ok: true, ...r });
      return true;
    }
    if (method === "GET" && p === "/v1/audit/heads") {
      requireDeviceMemberActive(t, dev);
      send(res, 200, await seal("kwl-audit-heads", auditHeadsBody(t)));
      return true;
    }
    if (method === "POST" && p === "/v1/member-removals") {
      // 被移出的人自己的电脑也要能报（他仍是本所成员）；已停用的账号不收
      requireDeviceMemberActive(t, dev);
      send(res, 200, { ok: true, ...gov.reportRemovals(t, dev.cert.deviceId, parseJson(raw)) });
      return true;
    }
    if (method === "POST" && p === "/v1/late-events") {
      requireDeviceMemberActive(t, dev);
      const { devices, ...r } = gov.reportLate(t, parseJson(raw));
      for (const id of devices) audit({ tid: t.tid, actor: { kind: "device", id: dev.cert.deviceId }, action: "matter.late_events", target: id, result: "ok" });
      send(res, 200, { ok: true, ...r });
      return true;
    }
    if (method === "POST" && p === "/v1/directory-conflicts") {
      requireDeviceMemberActive(t, dev);
      const { fresh, ...r } = gov.reportDirectoryConflicts(t, dev.cert.deviceId, parseJson(raw));
      for (const c of fresh) audit({ tid: t.tid, actor: { kind: "device", id: dev.cert.deviceId }, action: "device.directory_conflict", target: c.peer_device, result: "ok", detail: { version: c.version, cloud_differs: c.cloud === "theirs" || c.cloud === "neither" ? 1 : 0 } });
      // 也可能是云端自己出了问题：平台侧同时告警
      if (fresh.length) addAlert({ kind: "directory_conflict", level: "critical", tid: t.tid, aid: null, provider: null, pct: null, message: `${t.name ?? t.tid} 有 ${fresh.length} 处设备目录对不上（版本 ${[...new Set(fresh.map((c) => c.version))].join("、")}）：${((bad, old) => [bad ? `${bad} 处与云端现在的目录也不同` : "", old ? `${old} 处的版本已经更新、没法核对` : ""].filter(Boolean).join("，") || "报告的电脑与云端现在的目录一致")(fresh.filter((c) => c.cloud === "theirs" || c.cloud === "neither").length, fresh.filter((c) => c.cloud === "unknown").length)}。累计 ${gov.state(t).directory_conflicts.length} 处` });
      send(res, 200, { ok: true, ...r });
      return true;
    }
    // 用恢复份额打开过一个事项：先在律所电脑上记下，联网后报来（内核发件箱重发，按 use_id 幂等）
    if (method === "POST" && p === "/v1/escrow-uses") {
      mark("matter.escrow_used");
      requireDeviceMemberActive(t, dev);
      const u = gov.escrowUsed(t, { uid, device: dev.cert.deviceId }, parseJson(raw));
      if (u.duplicate) auditCtx.delete(res);
      else {
        const c = auditCtx.get(res);
        if (c) c.entry.target = u.use.matter_id;
        detail({ shares: u.use.shares.length });
      }
      send(res, 200, { ok: true, ...(u.duplicate ? { duplicate: true } : {}) });
      return true;
    }
    // 恢复份额交给保管人没有：开通律所的电脑报来，没交好之前本所的电脑都不建团队事项
    if (method === "POST" && p === "/v1/escrow-custody") {
      requireDeviceMemberActive(t, dev);
      requireRevoker(t, dev);
      const b = parseJson(raw);
      const state = b?.state;
      const at = typeof b?.at === "string" ? Date.parse(b.at) : NaN;
      if ((state !== "pending" && state !== "settled") || typeof b.proof !== "string" || !(at <= now() + 10 * 60_000) || new Date(at).toISOString() !== b.at) throw new CpError(400, "record_invalid", "上报内容不合法");
      // 只认持有律所根的那台电脑（开通律所的电脑，或用恢复包接替它的）签出来的
      if (!t.root_public_key_pem || !verifyBytes(t.root_public_key_pem, custodyBytes(state, b.at), b.proof)) throw new CpError(403, "firm_root_required", "只有开通律所的那台电脑能报这一项");
      const g = gov.edit(t);
      // 乱序到达的旧状态不收
      if (g.escrow_custody && at <= Date.parse(g.escrow_custody.at)) return send(res, 200, { ok: true, stale: true }), true;
      if (g.escrow_custody?.state === state) g.escrow_custody.at = b.at;
      else {
        g.escrow_custody = { state, at: b.at, device_id: dev.cert.deviceId };
        audit({ tid: t.tid, actor: { kind: "device", id: dev.cert.deviceId }, action: state === "settled" ? "firm.escrow_settled" : "firm.escrow_pending", target: t.tid, result: "ok" });
      }
      send(res, 200, { ok: true });
      return true;
    }
    // 本机计数（每台电脑每天一次）：只有三个数，不含事项编号与名称
    if (method === "POST" && p === "/v1/firm-records/device-counts") {
      requireDeviceMemberActive(t, dev);
      const c = parseJson(raw);
      if (!isDeviceCounts(c)) throw new CpError(400, "record_invalid", "计数不合法：只收约定的三个字段");
      gov.noteCounts(t, { uid, device: dev.cert.deviceId }, c);
      send(res, 200, { ok: true });
      return true;
    }
    // 停用、移出成员的电脑来取“删除本机密钥包裹”的指令（这里故意不要求成员在用）
    if (method === "GET" && p === "/v1/device/key-wipe") {
      send(res, 200, await seal("kwl-key-wipe", { tid: t.tid, device_id: dev.cert.deviceId, uid, issued_at: iso(), wipe: gov.keyWipeFor(t, uid, dev.cert.deviceId) }));
      return true;
    }
    if (method === "POST" && p === "/v1/device/key-wipe/done") {
      mark("device.key_wipe_done", dev.cert.deviceId);
      const r = gov.keyWipeDone(t, uid, dev.cert.deviceId, parseJson(raw));
      if (r.duplicate) auditCtx.delete(res);
      else detail({ removed: r.removed });
      send(res, 200, { ok: true, ...(r.duplicate ? { duplicate: true } : {}) });
      return true;
    }
    // 系统失败的用量返还（R-40）
    if (p === "/v1/usage/refunds" && (method === "GET" || method === "POST")) {
      requireDeviceMemberActive(t, dev);
      if (method === "GET") {
        send(res, 200, { ok: true, refunds: firmBilling.refundsFor(t, uid) });
        return true;
      }
      mark("quota.refund_request");
      const r = firmBilling.requestRefund(t, { uid, device: dev.cert.deviceId }, parseJson(raw));
      if (r.duplicate) auditCtx.delete(res);
      else {
        const c = auditCtx.get(res);
        if (c) c.entry.target = r.refund.id;
        detail({ requests: r.refund.request_ids.length, done: r.refund.status === "done" ? 1 : 0 });
        if (r.refund.status === "pending") addAlert({ kind: "refund_pending", level: "info", tid: t.tid, aid: accountOfMember(t.tid, uid)?.aid ?? null, provider: null, pct: null, message: `${t.name ?? t.tid} 有一笔用量返还等核对` });
      }
      send(res, 200, { ok: true, refund: firmBilling.refundsFor(t, uid).find((x) => x.id === r.refund.id) ?? null, ...(r.duplicate ? { duplicate: true } : {}) });
      return true;
    }
    const sb = /^\/v1\/anon-matters\/([A-Za-z0-9_-]{16,64})\/search-block$/.exec(p);
    if (method === "PUT" && sb) {
      mark("matter.search_block", sb[1]!);
      requireDeviceMemberActive(t, dev);
      const blocked = parseJson(raw).blocked;
      if (typeof blocked !== "boolean") throw new CpError(400, "search_block_invalid", "blocked 须为 true 或 false");
      const r = gov.setSearchBlock(t, uid, sb[1]!, blocked);
      if (!r.changed) auditCtx.delete(res);
      else detail({ blocked: blocked ? 1 : 0, pending: r.change ? 1 : 0 });
      send(res, 200, { ok: true, blocked: r.blocked, ...(r.change ? { pending: { id: r.change.id, expires_at: r.change.expires_at } } : {}) });
      return true;
    }
    const ab = /^\/v1\/anon-matters\/([A-Za-z0-9_-]{16,64})\/ai-block$/.exec(p);
    if (method === "PUT" && ab) {
      mark("matter.ai_block", ab[1]!);
      requireDeviceMemberActive(t, dev);
      const blocked = parseJson(raw).blocked;
      if (typeof blocked !== "boolean") throw new CpError(400, "ai_block_invalid", "blocked 须为 true 或 false");
      const g = gov.edit(t);
      const cur = g.ai_block[ab[1]!];
      if (blocked === !!cur) {
        auditCtx.delete(res);
        send(res, 200, { ok: true, blocked });
        return true;
      }
      if (blocked) {
        if (Object.keys(g.ai_block).length >= 20_000) throw new CpError(429, "ai_block_full", "本所标记“不使用 AI”的事项太多");
        g.ai_block[ab[1]!] = { by: uid, at: iso() };
      } else {
        // 放宽：当初标的人，或管理员、合伙人、风控
        const r = effectiveRoleOf(t, dev);
        if (cur!.by !== uid && r !== "admin" && r !== "partner" && !gov.isRisk(t, uid)) throw new CpError(403, "ai_block_not_yours", "只有当初标记的人、管理员、合伙人或风控可以取消");
        delete g.ai_block[ab[1]!];
      }
      feedVersion += 1;
      detail({ blocked: blocked ? 1 : 0 });
      send(res, 200, { ok: true, blocked });
      return true;
    }
    return false;
  };

  const feedBody = (): GatewayFeedBody => {
    // 第 74 批（D-313）：先按账号现状核对离开名单（有变化即订阅版本 +1）
    syncDepartedAll();
    const departedMembers: NonNullable<GatewayFeedBody["departed_members"]> = [];
    const revokedDevices: GatewayFeedBody["revoked_devices"] = [];
    const credentialCutoffs: NonNullable<GatewayFeedBody["device_credential_cutoffs"]> = [];
    const revokedSeats: string[] = [];
    const matters: GatewayFeedBody["matters"] = [];
    const policies: GatewayFeedBody["policies"] = [];
    // V55：中继核成员链、删除确认，网关核用途标签与“不使用 AI”要用的几项（旧服务忽略）
    const v55 = { team_tenants: [] as string[], firm_roots: [] as { tid: string; pem: string }[], devices: [] as FeedDevice[], matter_confirmations: [] as NonNullable<GatewayFeedBody["matter_confirmations"]>, ai_blocked_matters: [] as { tid: string; anon: string }[], member_chain_required: [] as string[], isolated_matters: [] as NonNullable<GatewayFeedBody["isolated_matters"]> };
    for (const t of tenants.values()) {
      const g = gov.state(t);
      if (kindOf(t) === "team") {
        v55.team_tenants.push(t.tid);
        for (const x of g.isolations) v55.isolated_matters.push({ tid: t.tid, matter_id: x.matter_id, allowed: x.allowed, released_by: x.release?.requested_by ?? null });
        if (g.member_chain === "required") v55.member_chain_required.push(t.tid);
        for (const c of gov.confirmed(t)) if (c.action === "delete") v55.matter_confirmations.push({ tid: t.tid, ...c });
      }
      if (t.root_public_key_pem) v55.firm_roots.push({ tid: t.tid, pem: t.root_public_key_pem });
      for (const d of t.devices.values()) v55.devices.push({ tid: t.tid, device_id: d.cert.deviceId, uid: d.cert.memberId, sign_pub: d.cert.signPublicKeyPem, issuer: certIssuerOf(d.cert), ...(d.revoked_at ? { revoked_at: d.revoked_at } : {}) });
      for (const k of g.old_keys) v55.devices.push({ tid: t.tid, device_id: k.device_id, uid: k.uid, sign_pub: k.sign_pub, issuer: "firm_root", old: true, old_at: k.at });
      for (const anon of Object.keys(g.ai_block)) v55.ai_blocked_matters.push({ tid: t.tid, anon });
      for (const d of t.devices.values()) {
        if (d.revoked_at) revokedDevices.push({ tid: t.tid, device_id: d.cert.deviceId });
        else if (d.min_credential_iat) credentialCutoffs.push({ tid: t.tid, device_id: d.cert.deviceId, min_iat: d.min_credential_iat });
      }
      for (const id of t.preRevoked.keys()) revokedDevices.push({ tid: t.tid, device_id: id });
      for (const s of t.seatsByUser.values()) if (s.revoked_at) revokedSeats.push(s.sid);
      for (const sid of t.retired_seats ?? []) revokedSeats.push(sid);
      for (const m of t.anon.values()) matters.push({ ...m, tid: t.tid });
      for (const x of departedList(t)) departedMembers.push({ tid: t.tid, uid: x.uid });
      // 放宽类策略按当前吊销集重算管理员签名是否仍够门限（复核 S9B-07：与客户端 signers_insufficient 回退同一口径）
      const live = t.policy && Date.parse(t.policy.doc.expires_at) > now() ? t.policy : null;
      // 与客户端同一口径（复核 S9B-18）：证书按策略签发时刻核验（之后到期不影响已签的策略），只按吊销集重算
      const pol =
        live && (policyRelaxations(live.doc.body).length === 0 || adminCheck(t, policySigningBytes(live.doc), live.admin_signatures, new Date(Date.parse(live.doc.issued_at))).ok) ? live.doc.body : strictestTemplate();
      policies.push({
        tid: t.tid,
        l3a_standard_model: pol.l3a_standard_model,
        support_upload: pol.support_upload === "allow" ? "allow" : "deny",
        share_relay: pol.share_relay === "allow" ? "allow" : "deny",
      });
    }
    return { version: feedVersion, issued_at: iso(), revoked_devices: revokedDevices, revoked_seats: revokedSeats, matters, policies, suspended_devices: suspendedDevices(), device_credential_cutoffs: credentialCutoffs, departed_members: departedMembers, ...v55 };
  };

  // ═══ 第 44 批：账号、会话、设备、路由、用量入账、告警 ═══
  const sourceOf = (req: IncomingMessage) => String(req.socket.remoteAddress ?? "?");
  /** 未认证账号入口的限速（按来源与种类，每分钟）。 */
  const authWindow = new Map<string, { minute: number; n: number }>();
  const authAllowed = (source: string, kind: string, max: number): boolean => {
    const minute = Math.floor(now() / 60_000);
    if (authWindow.size > 50_000) for (const [k, w] of authWindow) if (w.minute !== minute) authWindow.delete(k);
    const k = `${kind}\u0000${source}`;
    const w = authWindow.get(k);
    if (!w || w.minute !== minute) {
      authWindow.set(k, { minute, n: 1 });
      return true;
    }
    return ++w.n <= max;
  };
  // ─── 第 62 批：短信验证码（注册、找回密码）与注册策略 ───
  /** 每个来源地址每小时发了几条（只在内存：重启清零，按小时窗口；与 authAllowed 同样按 TCP 来源）。 */
  const smsIpWindow = new Map<string, { hour: number; n: number }>();
  /**
   * 第 63 批安全审查：短信相关的来源计数按 IPv6 /64 聚合（同一前缀下换地址取之不尽）；IPv4 与 IPv4 映射地址照原样。
   */
  const smsSrc = (src: string): string => {
    if (!src.includes(":") || /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(src)) return src;
    const [head, tail] = src.split("%")[0]!.split("::");
    const h = head ? head.split(":") : [];
    const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
    const full = tail !== undefined ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
    return `${full.slice(0, 4).map((x) => x.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
  };
  const smsIpCount = (src0: string): number => {
    const src = smsSrc(src0);
    const w = smsIpWindow.get(src);
    return w && w.hour === Math.floor(now() / 3600_000) ? w.n : 0;
  };
  const smsIpNote = (src0: string): void => {
    const src = smsSrc(src0);
    const hour = Math.floor(now() / 3600_000);
    if (smsIpWindow.size > 50_000) for (const [k, w] of smsIpWindow) if (w.hour !== hour) smsIpWindow.delete(k);
    const w = smsIpWindow.get(src);
    if (!w || w.hour !== hour) smsIpWindow.set(src, { hour, n: 1 });
    else w.n += 1;
  };
  const smsFail = (code: SmsFailCode): CpError => new CpError(SMS_FAIL[code].status, code, SMS_FAIL[code].message);
  /** 发送前的频控（同号重发间隔、同号每日上限、来源每小时上限、全平台每日上限）：不通过即抛 429（第 63 批：计入每日统计的“被拦下”），通过不改任何状态。 */
  const smsBudget = (phoneMac: string, src: string | null): void => {
    try {
      smsBudgetCheck(phoneMac, src);
    } catch (e) {
      if (e instanceof CpError) smsStats.blocked(now(), e.code);
      throw e;
    }
  };
  const smsBudgetCheck = (phoneMac: string, src: string | null): void => {
    const t0 = now();
    reg.sweepCodes(t0);
    const today = dayOf(t0);
    const all = [...reg.smsCodes.values()];
    const mine = all.filter((c) => c.phone_mac === phoneMac);
    const last = mine.reduce((m, c) => Math.max(m, Date.parse(c.created_at)), 0);
    const wait = last ? Math.ceil((last + sms.resend_seconds * 1000 - t0) / 1000) : 0;
    if (wait > 0) throw new CpError(429, "sms_too_frequent", `刚发过验证码，请 ${wait} 秒后再获取`, { retry_after_s: wait });
    if (mine.filter((c) => dayOf(Date.parse(c.created_at)) === today).length >= sms.daily_limit_per_phone) throw new CpError(429, "sms_daily_limit", "这个手机号今天获取验证码的次数已达上限，请明天再试");
    if (src !== null && smsIpCount(src) >= sms.ip_hourly_limit) throw new CpError(429, "sms_ip_limit", "获取验证码过于频繁，请一小时后再试");
    if (all.filter((c) => dayOf(Date.parse(c.created_at)) === today).length >= sms.daily_total_limit) throw new CpError(429, "sms_daily_total_limit", "今天的验证码发送量已达上限，请明天再试或联系中软客服");
  };
  /**
   * 第 63 批：“查询型”拒绝（登录发码时手机号没注册 / 账号停用，注册、绑定发码时手机号已被占用）按来源（IPv6 按 /64）每小时计数，
   * 超过 SMS_PROBE_LIMIT 后这类拒绝一律改回 429 sms_probe_limit——防批量探测手机号是否注册。只拦“会泄露是否注册”的应答，
   * 正常发码不受影响（安全审查：原先先查上限再查号，同一出口 IP 下有人刷满后，整栋楼的人一小时内都收不到验证码）。只在内存。
   */
  const SMS_PROBE_LIMIT = 30;
  const smsProbeWindow = new Map<string, { hour: number; n: number }>();
  /** 返回调用方要 throw 的错误：没超上限时记一次并原样返回，超了返回 429。 */
  const smsProbeReject = (src0: string, err: CpError): CpError => {
    const src = smsSrc(src0);
    const hour = Math.floor(now() / 3600_000);
    if (smsProbeWindow.size > 50_000) for (const [k, w] of smsProbeWindow) if (w.hour !== hour) smsProbeWindow.delete(k);
    const w = smsProbeWindow.get(src);
    if (w && w.hour === hour && w.n >= SMS_PROBE_LIMIT) {
      smsStats.blocked(now(), "sms_probe_limit");
      return new CpError(429, "sms_probe_limit", "获取验证码过于频繁，请一小时后再试");
    }
    if (!w || w.hour !== hour) smsProbeWindow.set(src, { hour, n: 1 });
    else w.n += 1;
    return err;
  };
  /** dry-run 时这个用途的验证码能不能随应答返回（只有注册；用例与本机联调栈可放开全部）。 */
  const dryRunReveals = (purpose: SmsPurpose): boolean => purpose === "register" || o.sms?.dryRunRevealAll === true;
  /** 某用途此刻能不能用：能发送，且（真实发送，或 dry-run 下这个用途允许回码）。 */
  const smsPurposeUsable = (purpose: SmsPurpose): boolean => {
    const m = smsMode(sms, smsAllowDryRun, purpose);
    return m.ok && (m.mode === "live" || dryRunReveals(purpose));
  };
  const loginUsable = (): boolean => smsLoginAvailable(sms, smsAllowDryRun) && smsPurposeUsable("login");
  const PHONE_NOT_REGISTERED = "这个手机号还没有注册账号。新用户请先注册；已用邮箱注册的，请用密码登录后在“设置 → 账号”绑定手机号";
  /** 发送记录 + 每日统计（第 63 批：统计另记，记录只留最近 500 条）。 */
  const logSms = (e: Parameters<RegistrationBook["logSend"]>[0]): void => {
    reg.logSend(e);
    smsStats.send(Date.parse(e.at), e.purpose, e.result, e.code);
  };
  /** 记一条验证码（同号同用途更早的码作废）；test 记录只占额度，HMAC 取随机值、核对不到。 */
  const issueSmsCode = (purpose: SmsCodeRecord["purpose"], phoneMac: string, code: string | null): SmsCodeRecord => {
    for (const c of reg.smsCodes.values()) if (c.phone_mac === phoneMac && c.purpose === purpose && !c.used_at) c.superseded = true;
    const at = now();
    const rec: SmsCodeRecord = { id: newId("smc"), purpose, phone_mac: phoneMac, mac: "", created_at: iso(at), expires_at: iso(at + sms.ttl_minutes * 60_000), attempts: 0, used_at: code === null ? iso(at) : null, superseded: false };
    rec.mac = code === null ? randomBytes(32).toString("hex") : smsCodeMac(rec, code);
    reg.smsCodes.set(rec.id, rec);
    return rec;
  };
  /**
   * 核对并作废短信验证码（一次性；HMAC 恒定时间比较）。不对：本码失败次数 + 1 并落盘（请求随后失败，回滚不撤这一笔）；
   * 次数用完、过期、已用过或被新码取代的都不再接受。
   */
  const consumeSmsCode = (purpose: SmsPurpose, phone: string, input: unknown): void => {
    const pm = phoneMacOf(phone);
    const t0 = now();
    const mine = [...reg.smsCodes.values()].filter((c) => c.purpose === purpose && c.phone_mac === pm && !c.used_at && !c.superseded);
    const live = mine.filter((c) => Date.parse(c.expires_at) > t0 && c.attempts < sms.max_attempts);
    if (!live.length) {
      smsStats.verify(t0, "failed");
      if (mine.some((c) => Date.parse(c.expires_at) > t0 && c.attempts >= sms.max_attempts)) throw new CpError(400, "sms_code_attempts", "验证码输错次数过多，请重新获取");
      throw new CpError(400, "sms_code_expired", "验证码已过期或已使用，请重新获取");
    }
    const code = typeof input === "string" ? input.replace(/\s+/g, "") : "";
    const hit = /^\d{4,8}$/.test(code) ? live.find((c) => sameHexStr(c.mac, smsCodeMac(c, code))) : undefined;
    if (!hit) {
      for (const c of live) c.attempts += 1;
      const left = Math.max(0, sms.max_attempts - Math.max(...live.map((c) => c.attempts)));
      smsStats.verify(t0, left === 0 ? "exhausted" : "failed");
      persistNow();
      if (left === 0) throw new CpError(400, "sms_code_attempts", "验证码输错次数过多，请重新获取");
      throw new CpError(400, "sms_code_invalid", `验证码不正确（还可再试 ${left} 次）`, { attempts_left: left });
    }
    hit.used_at = iso();
    smsStats.verify(t0, "ok");
  };
  /** 注册策略（/v1/meta 对外公布，客户端据此决定显示哪些字段；旧云端没有这一段，客户端按旧流程走）。 */
  const registrationPolicy = () => {
    const set = catalog.settings;
    const reg0 = smsMode(sms, smsAllowDryRun, "register");
    const reset0 = smsMode(sms, smsAllowDryRun, "reset");
    return {
      mode: set.registration,
      invite_required: set.registration === "code",
      require_phone: set.phone_required === true,
      sms_available: reg0.ok,
      phone_reset: reset0.ok && smsPurposeUsable("reset"),
      // 第 63 批：手机号验证码登录、登录后绑定手机号（dry-run 下不回码的用途视为不可用）
      phone_login: loginUsable(),
      phone_bind: smsPurposeUsable("bind"),
      // 第 69 批：密码登录可填手机号（客户端据此把“邮箱”一栏写成“手机号或邮箱”；旧云端没有这一项）
      password_by_phone: true,
      sms: { code_length: sms.code_length, resend_seconds: sms.resend_seconds, ttl_minutes: sms.ttl_minutes },
    };
  };
  /** 打开“注册必须验证手机号”时（由关到开），短信通道须可用（否则谁都注册不了）。 */
  const assertPhonePolicy = (next: { phone_required?: boolean }, prev: { phone_required?: boolean }): void => {
    if (next.phone_required === true && prev.phone_required !== true && !smsMode(sms, smsAllowDryRun, "register").ok)
      throw new CpError(409, "sms_required_for_policy", "“注册必须验证手机号”要求短信通道可用：请先在短信设置里启用并配好凭据、签名与注册模板；或先关闭这一项再停用短信");
  };
  const uidOfAccount = (a: AccountRecord) => `usr_${a.tid.slice(4)}_${a.member_slug}`;
  // 第 74 批：离开名单的核对用到 uidOfAccount——在它定义之后才接到 persistNow 上
  departedSync = syncDepartedAll;
  // ─── 第 72 批（D-305，契约 §1～§2）：一个人（主账号）、多个工作空间（主账号 + 关联账号）───
  /** 主账号（人）：关联账号指向的主账号；主账号自身即人。 */
  const primaryOf = (a: AccountRecord): AccountRecord => (a.person ? (accounts.get(a.person) ?? a) : a);
  /** 这个人的全部工作空间：主账号 + 关联账号，个人空间在前、再按名称。 */
  const workspacesOf = (a: AccountRecord): AccountRecord[] => {
    const p = primaryOf(a);
    const list = [p, ...[...accounts.values()].filter((x) => x.person === p.aid)];
    const kindRank = (x: AccountRecord) => (tenants.get(x.tid) && kindOf(tenants.get(x.tid)!) === "personal" ? 0 : 1);
    const nameOf = (x: AccountRecord) => tenants.get(x.tid)?.name ?? x.tid.slice(4);
    return list.sort((x, y) => kindRank(x) - kindRank(y) || nameOf(x).localeCompare(nameOf(y), "zh") || x.created_at.localeCompare(y.created_at));
  };
  /** 两个账号是不是同一个人。 */
  const samePerson = (x: AccountRecord, y: AccountRecord): boolean => primaryOf(x).aid === primaryOf(y).aid;
  /** 这个人的邮箱 / 手机号（只在主账号上）。 */
  const emailOf = (a: AccountRecord): string | null => primaryOf(a).email;
  const phoneOfPerson = (a: AccountRecord): AccountPhone | null => primaryOf(a).phone ?? null;
  /** 对外账号视图：关联账号显示主账号的邮箱与打码手机号。 */
  const viewOf = (a: AccountRecord) => accountView(a, { org: orgOf(a.tid), email: emailOf(a), phone: phoneOfPerson(a)?.masked ?? null });
  /** 这个人有没有可用的工作空间（找回密码、发登录码按人判断）。 */
  const personActive = (a: AccountRecord): boolean => !personBlocked(a) && workspacesOf(a).some((x) => x.status === "active" && tenants.has(x.tid));
  /** 这个人全部工作空间账号的 aid（改密码、找回密码撤会话按人）。 */
  const personAids = (a: AccountRecord): Set<string> => new Set(workspacesOf(a).map((x) => x.aid));
  const workspaceOf = (x: AccountRecord) => {
    const t = tenants.get(x.tid);
    // member_slug（不敏感，同证书 memberId 的后半）：内核据此精确判断这台电脑上有没有这个工作空间的档案（共用电脑上同团队另一位同事的档案不会被误认）
    return { aid: x.aid, tid: x.tid, member_slug: x.member_slug, kind: t ? kindOf(t) : ("team" as const), name: t?.name ?? x.tid.slice(4), role: x.role, ...(t && kindOf(t) === "team" ? { member_device_policy: policyOf(t) } : {}) };
  };
  const workspaceItem = (x: AccountRecord, cur: AccountRecord) => ({ ...workspaceOf(x), status: x.status, ...(x.disabled_by ? { disabled_by: x.disabled_by } : {}), ...(x.disabled_kind ? { disabled_kind: x.disabled_kind } : {}), current: x.aid === cur.aid });
  const guideOf = (a: AccountRecord) => {
    const p = primaryOf(a);
    // 第 75 批（复评 P1-4）：五步按账号记（steps：已完成的步骤键，按固定顺序）与看过导览的时刻；旧字段口径不变
    const steps = GUIDE_STEP_KEYS.filter((k) => !!p.onboarding?.steps?.[k]);
    return { completed_at: p.onboarding?.completed_at ?? null, dismissed_at: p.onboarding?.dismissed_at ?? null, steps, tour_seen_at: p.onboarding?.tour_seen_at ?? null };
  };
  /** 登录 / 注册 / me / 切换应答新增的三项（契约 §2.1）；上手状态的正式位置是 person.onboarding（与设备 onboarding 不撞名，见契约变更记录）。 */
  const workspaceFields = (a: AccountRecord) => {
    const p = primaryOf(a);
    // 第 74 批（D-329）：exit_studio_trial = 若现在离开团队、云端开的个人工作室带不带试用（他自己的信息；律师端据此如实写去处）
    return { person: { aid: p.aid, name: p.name, phone_masked: p.phone?.masked ?? null, onboarding: guideOf(a), exit_studio_trial: exitStudioTrial(p) }, workspace: workspaceOf(a), workspaces: workspacesOf(a).map((x) => workspaceItem(x, a)) };
  };
  /**
   * 第 68 批（V42）：本人用量的分母（“套餐与用量”大数字、明细每行、翻页共用一个）：个人上限（设了或套餐对个人生效）> 单席位律所的总额度（含加量）> 每席位额度。
   */
  const personalDenom = (q: QuotaState, ctx: QuotaCtx, uid: string): number => {
    const ml = memberLimitOf(ctx, uid, q);
    return Math.max(1, ml.limit ?? (ctx.seats <= 1 ? totalsOf(q, ctx).total : seatUnits(ctx)));
  };
  const orgOf = (tid: string) => ({ slug: tid.slice(4), name: tenants.get(tid)?.name ?? tid.slice(4) });
  // 第 68 批（V42，D-295）：每个账号的电脑数上限一律由云端配置决定（账号单独设的 > 套餐的 > 缺省），个人账号与多人律所同一口径；
  // 满了不自动挤掉旧电脑（第 66 批 D-293 的滚动吊销取消），由律师在客户端登录页或云端控制台移除一台。PERSONAL_DEVICE_HARD_CAP 只作防滥用的封顶
  const deviceLimitOf = (a: AccountRecord): number => {
    const t = tenants.get(a.tid);
    const configured = a.device_limit ?? (t ? planFor(t).device_limit : catalog.settings.default_device_limit);
    return Math.max(1, Math.min(t && personalAuto(t) ? PERSONAL_DEVICE_HARD_CAP : MAX_DEVICES_PER_ACCOUNT, configured));
  };
  // ─── 第 66 批（V40，D-292）：个人账号换电脑直接登录 ───
  const AUTO_ENROLL_FRESH_MS = 10 * 60_000;
  const AUTO_ENROLL_BURST = { windowMs: 24 * 3600_000, max: 3 };
  const ACCOUNT_DEVICE_CERT_DAYS = 365;
  /** 签名者有没有账号设备签发钥（没有 = 个人账号新电脑仍走批准）。 */
  const accountCa = () => (signer.issueAccountDeviceCert ? (signer.publicKeys().account_device_ca ?? null) : null);
  const deviceRecoveryCa = () => o.deviceCredentialRecovery === false ? null : accountCa();
  /** 个人租户：标记为 true 且眼下仍是个人形状；形状不再成立（多了成员、发了成员邀请）即永久转回 false（恢复批准流程）。 */
  // 第 72 批（D-305）：personalOf 不再按形状翻转——只读显式的 kind（personalShape 只在存量定型时用一次）
  const personalOf = (t: TenantRecord): boolean => kindOf(t) === "personal";
  /** 第 72 批（D-304）：这个工作空间的新电脑由账号签发钥直接登记（个人空间恒为 auto；团队缺省 auto，可改为 approve）。 */
  const autoPolicyOf = (t: TenantRecord): boolean => kindOf(t) === "personal" || policyOf(t) === "auto";
  /**
   * 这家律所的新电脑能不能由控制面直接签发：签名者有账号设备签发钥、律所根与律所公钥包都已登记，且是个人空间或成员电脑策略为 auto 的团队（第 72 批，D-304）。
   * 账号签发钥签的电脑照旧不能做律所根动作（requireAdmin），也不进团队共享（内核按律所根签发认）。
   */
  const autoEnrollReady = (t: TenantRecord): boolean => !!accountCa() && !!t.root_public_key_pem && !!t.firm_bundle && autoPolicyOf(t);
  /** 个人空间且新电脑直接登记（电脑数封顶 20、/v1/auth/me 的 personal 用这个口径，与第 66 批一致）。 */
  const personalAuto = (t: TenantRecord): boolean => autoEnrollReady(t) && personalOf(t);
  /** 设备证书的信任锚：律所根 +（登记过的）账号设备签发钥。团队功能另外只认律所根（requireAdmin、adminCheck、入组批准）。 */
  const certAnchorsOf = (t: TenantRecord) => ({ root: t.root_public_key_pem, accountCa: t.account_device_ca?.public_key_pem ?? null });
  /** 该账号下一台电脑的编号：1..max 里第一个从未用过的（吊销过的编号不再复用）。 */
  const nextDeviceId = (t: TenantRecord, a: AccountRecord, max: number): string | null => {
    const fs = t.tid.slice(4);
    const used = new Set([...accountDevices(a).map((d) => accountDeviceIndex(fs, a.member_slug, d.cert.deviceId)), ...[...t.preRevoked.keys()].map((id) => accountDeviceIndex(fs, a.member_slug, id))]);
    for (const jr of t.joinRequests.values()) if (jr.member_slug === a.member_slug && (jr.status === "pending" || jr.status === "approved")) used.add(accountDeviceIndex(fs, a.member_slug, jr.device_id));
    let n = 1;
    while (used.has(n) && n <= max) n += 1;
    return n > max ? null : accountDeviceId(fs, a.member_slug, n);
  };
  /** 律所公钥包：须由本所律所根签名（恢复托管公钥 + 根签名，公开数据）；已有的不覆盖。 */
  const storeFirmBundle = (t: TenantRecord, fb: unknown): boolean => {
    if (t.firm_bundle || !t.root_public_key_pem || !fb || typeof fb !== "object") return false;
    const x = fb as FirmBundle;
    let ok = false;
    try {
      ok = typeof x.recovery_public_key_pem === "string" && typeof x.sig === "string" && verifyBytes(t.root_public_key_pem, firmBundleBytes(t.tid, t.root_public_key_pem, x.recovery_public_key_pem), x.sig);
    } catch {
      ok = false;
    }
    if (ok) t.firm_bundle = { recovery_public_key_pem: x.recovery_public_key_pem, sig: x.sig };
    return ok;
  };
  /** 记一次登录或新电脑登记（至多 20 条）：只记平台、版本、设备编号与粗粒度网段。 */
  const noteLogin = (a: AccountRecord, req: IncomingMessage, kind: LoginRecord["kind"], deviceId: string | null, client: unknown): LoginRecord => {
    const c = clientInfo(client);
    const rec: LoginRecord = { at: iso(), kind, device_id: deviceId, platform: c.platform, version: c.version, net: coarseNet(sourceOf(req)) };
    a.logins = [rec, ...(a.logins ?? [])].slice(0, 20);
    // 第 75 批（V49，A3 §3.6）：第一次在电脑上登录 / 新电脑自动登记——只写一次（登录记录只留 20 条，上手漏斗要这一步）
    if (deviceId && !a.milestones?.desktop_first_at) a.milestones = { ...(a.milestones ?? {}), desktop_first_at: rec.at };
    return rec;
  };
  /** 新电脑自动登记的风控：24 小时内已自动登记 3 台（再来就是第 4 台）、或 1 小时内从 3 个以上网段登录——暂停，要短信验证码确认。 */
  const enrollRisk = (a: AccountRecord, net: string): "burst" | "multi_region" | null => {
    const t0 = now();
    const ls = a.logins ?? [];
    if (ls.filter((x) => x.kind === "enroll" && t0 - Date.parse(x.at) < AUTO_ENROLL_BURST.windowMs).length >= AUTO_ENROLL_BURST.max) return "burst";
    const nets = new Set(ls.filter((x) => t0 - Date.parse(x.at) < 3600_000).map((x) => x.net));
    nets.add(net);
    return nets.size >= 3 ? "multi_region" : null;
  };
  const liveNewDeviceRequests = (a: AccountRecord) => (a.new_device_requests ?? []).filter((x) => now() - Date.parse(x.at) < AUTO_ENROLL_FRESH_MS);
  /**
   * V55 恢复第 8 项：本人打开了“新电脑先在已登录的电脑上确认”——没确认过的设备密钥一律不签证书。按公钥摘要认，换一副密钥就是另一次请求；
   * 两边各显示同一个 6 位登录确认码，免得点错别人的请求。短信验证码不能绕过（要防的正是密码、号码落到别人手里）；
   * 电脑都不在了的，由客服核验身份后关掉这个开关。
   */
  const newDeviceGate = (a: AccountRecord, deviceId: string, signPub: string, platform: string | null, net: string): void => {
    if (!a.new_device_confirm) return;
    const key = createHash("sha256").update(signPub).digest("hex");
    const rows = liveNewDeviceRequests(a);
    let r = rows.find((x) => x.key_sha === key);
    if (r?.state === "allowed" && r.device_id === deviceId) return;
    if (!r || r.device_id !== deviceId) {
      if (rows.length >= 5) throw new CpError(429, "rate_limited", "等待确认的新电脑太多：请 10 分钟后再试");
      r = { id: newId("ndr"), key_sha: key, code: String(randomInt(1_000_000)).padStart(6, "0"), device_id: deviceId, platform, net, at: iso(), state: "pending" };
      a.new_device_requests = [r, ...rows.filter((x) => x.key_sha !== key)];
      addAlert({ kind: "device_flag", level: "warn", tid: a.tid, aid: a.aid, provider: null, pct: null, message: `${emailOf(a) ?? a.name} 的账号有一台新电脑想登录（网段 ${net}），等本人在已登录的电脑上确认` });
      persistNow();
    }
    if (r.state === "denied") throw new CpError(403, "device_enroll_hold", "这次登录在已登录的电脑上被点了“不是我”，没有放行。如果是点错了，请返回重新登录", { reason: "denied_on_device", sms_available: false, phone_masked: null });
    throw new CpError(403, "device_enroll_hold", "这个账号打开了“新电脑先确认”：请在已登录的那台电脑上打开“设置 → 账号”，核对下面的登录确认码后点“是我”，再回到这里继续", { reason: "confirm_on_device", sms_available: false, phone_masked: null, confirm_code: r.code });
  };
  const accountDevices = (a: AccountRecord): DeviceRecord[] => [...(tenants.get(a.tid)?.devices.values() ?? [])].filter((d) => d.cert.memberId === uidOfAccount(a));
  const liveSessionsOf = (aid: string) => [...sessions.values()].filter((x) => x.aid === aid && sessionLive(x, now()));
  /** 第 72 批（验收 Q-1）：会话最近活动 = 内存里的最近核对与持久的 last_seen_at 取最近者。 */
  const sessionSeenAt = (x: SessionRecord): number => Math.max(sessionSeen.get(x.sid) ?? 0, Date.parse(x.last_seen_at) || 0);
  const sessionViewOf = (x: SessionRecord, cur: string | null) => ({ ...sessionView(x, cur), last_seen_at: new Date(sessionSeenAt(x)).toISOString() });
  /**
   * 第 72 批（验收 Q-1）：电脑“最近使用” = 这台电脑最近一次真实活动——它上面的会话核对（aid 给了只看这个账号的）、设备签名请求、网关计量里这台的最近一条，取最近者。
   * 原来只取会话 last_seen_at（按小时才续写，网关调用也不更新），正在用的电脑会显示成很久没用、被“预选最久没用的”选中而打断任务。
   */
  // 第 72 批（F6 真实复测）：“最近使用”只算真实使用——这台电脑最近一次 AI 调用（网关计量）、在这台电脑上登录 / 会话建立的时刻；
  // **不算**客户端每 2 分钟一次的会话核对与设备签名的后台同步（原口径把它们算进来，闲置的电脑永远是“刚刚用过”，两台打平时
  // 按顺序预选了正在跑任务的那台——正是 Q-1 要避免的）。会话核对与设备签名仍记在内存里，只用于会话视图的“在线”判断。
  const deviceLastActive = (tid: string, deviceId: string, aid: string | null): string | null => {
    let best = 0;
    const u = book.deviceLastAt(tid, deviceId);
    if (u) best = Math.max(best, Date.parse(u) || 0);
    for (const x of sessions.values()) if (x.device_id === deviceId && (aid ? x.aid === aid : accounts.get(x.aid)?.tid === tid)) best = Math.max(best, Date.parse(x.created_at) || 0);
    const owners = aid ? [accounts.get(aid)] : [...accounts.values()].filter((y) => y.tid === tid);
    for (const a of owners) for (const l of a?.logins ?? []) if (l.device_id === deviceId) best = Math.max(best, Date.parse(l.at) || 0);
    return best > 0 ? new Date(best).toISOString() : null;
  };
  /**
   * 第 72 批（验收 Q-7）：把会话绑到一台电脑——同一账号在这台电脑上的其它桌面会话以 replaced 收回（一台电脑一个账号只留一个有效桌面会话；
   * 原来只在“登录时直接绑”收回，经 onboarding / 登记 / 席位令牌之后才绑的会话会在同一台电脑上越积越多）。
   */
  const bindSession = (x: SessionRecord, deviceId: string): void => {
    x.device_id = deviceId;
    // 第 75 批（V49，A3 §3.6）：桌面会话第一次绑到电脑 = 第一次在电脑上登录（创始电脑登记、登录后登记、新电脑自动登记都经这里）；只写一次
    if (x.kind === "desktop") {
      const a = accounts.get(x.aid);
      if (a && !a.milestones?.desktop_first_at) a.milestones = { ...(a.milestones ?? {}), desktop_first_at: iso() };
    }
    if (x.kind === "desktop") for (const y of sessions.values()) if (y !== x && y.aid === x.aid && y.device_id === deviceId && y.kind === "desktop" && !y.revoked_at) Object.assign(y, { revoked_at: iso(), revoked_reason: "replaced" });
    feedVersion += 1;
  };
  /**
   * 第 71 批（V45，D-298）：电脑数上限的口径是“同时登录的电脑”——未移除、且有有效桌面会话的电脑才占名额。
   * 已退出登录的电脑（会话被撤销或过期）不占名额，资料仍在那台电脑上，回来重新登录即可。except = 正在判定的这台不算。
   */
  const signedInDevices = (a: AccountRecord, except: string | null = null): DeviceRecord[] => {
    const t0 = now();
    const on = new Set<string>();
    for (const x of sessions.values()) if (x.aid === a.aid && x.kind === "desktop" && x.device_id && sessionLive(x, t0)) on.add(x.device_id);
    return accountDevices(a).filter((d) => !d.revoked_at && d.cert.deviceId !== except && on.has(d.cert.deviceId));
  };
  /** 第 71 批（D-298）：已登记（未移除）电脑的封顶——防止无限登记；到封顶时只能移除一台（个人账号 20、团队成员 9）。 */
  const registeredCapOf = (a: AccountRecord): number => {
    const t = tenants.get(a.tid);
    return t && personalAuto(t) ? PERSONAL_DEVICE_HARD_CAP : MAX_DEVICES_PER_ACCOUNT;
  };
  /** 第 71 批（D-298）：这台电脑（新电脑 except = null）此刻能不能再占一个名额；不能时给出原因（同时登录已满 / 登记数封顶）。 */
  const deviceRoomOf = (a: AccountRecord, except: string | null): "ok" | "signed_in" | "registered" => {
    const registered = accountDevices(a).filter((d) => !d.revoked_at && d.cert.deviceId !== except).length;
    if (except === null && registered >= registeredCapOf(a)) return "registered";
    return signedInDevices(a, except).length >= deviceLimitOf(a) ? "signed_in" : "ok";
  };
  /** 第 71 批（D-298）：自动登记等签名服务期间按账号加锁（原来先判定、再等签名、再写入——两台新电脑同时登记会超额且撞同一设备编号）。 */
  const enrollingAccounts = new Set<string>();
  /**
   * 第 71 批（D-298）：让这个账号的一台电脑退出登录——撤销它上面的桌面会话（原因 signed_out），订阅版本前进，网关随即暂停它的 AI 调用；
   * 不吊销设备证书、不动那台电脑上的资料：之后在那台电脑上重新登录即可（届时同时登录已满会再请本人选一台）。返回撤销的会话数。
   */
  const signOutDevice = (a: AccountRecord, deviceId: string, reason: "signed_out" | "signed_out_admin" | "signed_out_support" = "signed_out"): number => revokeSessions((x) => x.aid === a.aid && x.device_id === deviceId, reason);
  /**
   * 第 69 批（V43，D-297）：电脑数已满时给律师选“移除哪一台”的那份列表——只靠“第 n 台、某日登记”认不出是哪台电脑。
   * 每台补上：平台（取这个账号在那台电脑上最近一次会话报的 platform）、最近使用的时刻（会话 last_seen_at，比只到日的 client_seen_on 细）、
   * 是否正在登录（有有效会话：移除会让那台电脑立即退出）。按最近使用从新到旧排；不含 IP、网段等定位信息。
   */
  const deviceSummaries = (a: AccountRecord, devs: DeviceRecord[]) => {
    const t0 = now();
    const mine = [...sessions.values()].filter((x) => x.aid === a.aid && x.device_id);
    return devs
      .map((d) => {
        const ss = mine.filter((x) => x.device_id === d.cert.deviceId).sort((x, y) => y.last_seen_at.localeCompare(x.last_seen_at));
        const last = ss[0];
        return {
          device_id: d.cert.deviceId,
          // 第 70 批（V44）：律师起的名字（没起过为 null，客户端按电脑类型 + 第几台写）
          name: d.name ?? null,
          registered_at: d.registered_at,
          client_version: d.client_version ?? null,
          last_seen_on: d.client_seen_on ?? null,
          platform: last?.client.platform ?? null,
          last_seen_at: deviceLastActive(a.tid, d.cert.deviceId, a.aid),
          session: ss.some((x) => sessionLive(x, t0) && x.kind === "desktop") ? ("active" as const) : ("none" as const),
          // 第 71 批（V45，D-298）：登录中（占名额）/ 已退出登录（资料还在那台电脑上，可再登录）/ 已移除（不能再用这个账号）
          state: d.revoked_at ? ("revoked" as const) : ss.some((x) => sessionLive(x, t0) && x.kind === "desktop") ? ("signed_in" as const) : ("signed_out" as const),
          // 第 71 批：最近一次被让出登录的时刻与原因（signed_out = 本人在别的电脑上选了让它退出），律师端与控制台据此写清楚“为什么退出了”
          signed_out_at: last && last.revoked_reason === "signed_out" && !ss.some((x) => sessionLive(x, t0)) ? last.revoked_at : null,
        };
      })
      // 登录中的在前，再按最近使用从新到旧
      .sort((x, y) => (x.state === "signed_in" ? 0 : 1) - (y.state === "signed_in" ? 0 : 1) || (y.last_seen_at ?? y.last_seen_on ?? y.registered_at ?? "").localeCompare(x.last_seen_at ?? x.last_seen_on ?? x.registered_at ?? ""));
  };
  /** 暂停的设备：要求账号登录的律所里，设备所属成员没有账号、账号停用，或这台设备上没有有效的桌面会话。 */
  const suspendedDevices = (): { tid: string; device_id: string }[] => {
    const out: { tid: string; device_id: string }[] = [];
    const t0 = now();
    const liveDev = new Set<string>();
    // 第 71 批（安全审查 S-03）：被让出（signed_out*）而之后没有新会话的电脑——在不要求账号登录的律所里也暂停，否则让出停不掉它的 AI
    const signedOut = new Set<string>();
    for (const x of sessions.values()) {
      const acc = accounts.get(x.aid);
      if (!x.device_id || !acc) continue;
      const key = `${acc.tid}\u0000${x.device_id}`;
      // 安全审查 S-02：只有桌面会话算“这台电脑在登录”（网页会话的种类是客户端自报的，不能让它替电脑续命）
      if (x.kind === "desktop" && sessionLive(x, t0) && acc.status === "active") liveDev.add(key);
      else if (x.revoked_at && typeof x.revoked_reason === "string" && x.revoked_reason.startsWith("signed_out")) signedOut.add(key);
    }
    for (const t of tenants.values()) {
      for (const d of t.devices.values()) {
        if (d.revoked_at || d.cert.role === "node") continue;
        // 第 46 批：账号被停用的成员，设备在任何律所都暂停（不只要求账号登录的律所；网关 15 秒内随订阅生效）
        const acc = accountOfMember(t.tid, d.cert.memberId);
        const key = `${t.tid}\u0000${d.cert.deviceId}`;
        if (t.accounts_required === true ? !liveDev.has(key) : acc?.status === "disabled" || (!!acc && personBlocked(acc)) || (signedOut.has(key) && !liveDev.has(key))) out.push({ tid: t.tid, device_id: d.cert.deviceId });
      }
    }
    return out;
  };
  /** 会话到期是按时间发生的：每 10 分钟看一次有没有新到期的，有就让订阅版本前进（网关据此暂停对应设备）。 */
  let lastSuspendedSig = "";
  const suspendSweep = setInterval(() => {
    whenIdle(() => {
      const sig = suspendedDevices().map((d) => `${d.tid}/${d.device_id}`).sort().join(",");
      if (sig !== lastSuspendedSig) {
        lastSuspendedSig = sig;
        feedVersion += 1;
      }
    });
  }, 600_000);
  suspendSweep.unref();
  /**
   * 第 71 批（V45，根因 R3）：签名服务没有账号设备签发钥时，个人账号的新电脑无法直接登记（线上 1.5.0 就是这样，律师在“等批准”里走不出来）。
   * 启动时检查一次：缺钥就在“告警”里留一条严重告警（同一条没确认之前不重复加），运维登录控制台第一眼看得到。
   */
  setTimeout(() => whenIdle(() => {
    if (accountCa()) return;
    const msg = "签名服务没有账号设备签发钥：个人账号的新电脑无法直接登录（会退化成等另一台电脑批准）。请按运维手册“补账号设备签发钥”处理后重启 kwl@cp-signer 与 kwl@control-plane";
    // 安全审查 O-7：没确认的不重复加；确认过的 7 天内也不再加（每次重启都来一条会淹没别的告警）
    if (alerts.some((x) => x.kind === "anomaly" && x.message === msg && (!x.acked_at || now() - Date.parse(x.at) < 7 * DAY_MS))) return;
    addAlert({ kind: "anomaly", level: "critical", tid: null, aid: null, provider: null, pct: null, message: msg });
  }), 0).unref?.();
  const addAlert = (a: Omit<AlertRecord, "id" | "at" | "acked_at" | "acked_by">): void => {
    alerts.unshift({ id: newId("alr"), at: iso(), acked_at: null, acked_by: null, ...a });
    if (alerts.length > 500) alerts.length = 500;
  };
  const newSession = (a: { aid: string }, kind: SessionRecord["kind"], deviceId: string | null, client: unknown): { token: string; rec: SessionRecord } => {
    const { sid, secret, token } = newSessionToken();
    const t0 = now();
    // 同一账号的会话至多 20 个（最旧的先失效）
    const mine = [...sessions.values()].filter((x) => x.aid === a.aid && !x.revoked_at).sort((x, y) => x.created_at.localeCompare(y.created_at));
    for (const x of mine.slice(0, Math.max(0, mine.length - 19))) Object.assign(x, { revoked_at: iso(t0), revoked_reason: "too_many_sessions" });
    // 同一台设备只留一个有效桌面会话（重新登录即替换）
    if (deviceId) for (const x of mine) if (x.device_id === deviceId && x.kind === "desktop") Object.assign(x, { revoked_at: iso(t0), revoked_reason: "replaced" });
    const st = isStaffId(a.aid);
    const rec: SessionRecord = { sid, aid: a.aid, secret_hash: sha256Hex(secret), kind, device_id: deviceId, created_at: iso(t0), last_seen_at: iso(t0), idle_expires_at: iso(t0 + (st ? STAFF_SESSION_IDLE_MS : SESSION_IDLE_MS[kind])), abs_expires_at: iso(t0 + (st ? STAFF_SESSION_ABS_MS : SESSION_ABS_MS[kind])), revoked_at: null, revoked_reason: null, client: clientInfo(client), ...(st ? { reauth_until: null } : {}) };
    sessions.set(sid, rec);
    // 人员会话与设备无关：不让网关订阅版本前进
    if (!st) feedVersion += 1;
    return { token, rec };
  };
  /** 请求里的会话（桌面：x-kwl-session；网页：Authorization: Bearer）；required = 没有即 401。 */
  const sessionOf = (req: IncomingMessage, required: boolean): { s: SessionRecord; a: AccountRecord } | null => {
    const h = req.headers["x-kwl-session"] ?? (typeof req.headers.authorization === "string" ? /^Bearer\s+(kws1\..+)$/i.exec(req.headers.authorization)?.[1] : undefined);
    if (h === undefined) {
      if (required) throw new AuthError(401, "session_required", "请先登录");
      return null;
    }
    const pt = parseSessionToken(Array.isArray(h) ? h[0] : h);
    const x = pt ? sessions.get(pt.sid) : undefined;
    if (!pt || !x || !sameHexStr(x.secret_hash, sha256Hex(pt.secret))) throw new AuthError(401, "session_invalid", "登录已失效，请重新登录");
    // 第 71 批（D-298）：被本人在别的电脑上选了“退出登录”——如实说原因（不是过期、也不是故障），资料都还在这台电脑上
    if (x.revoked_at && x.revoked_reason === "signed_out") throw new AuthError(401, "session_signed_out", "这个账号在另一台电脑上登录，这台电脑已退出登录；资料都还在，重新登录即可继续");
    // 安全审查 S-06：律所管理员、客服替本人让出的，说清是谁（不说成“在另一台电脑上登录”）
    if (x.revoked_at && x.revoked_reason === "signed_out_admin") throw new AuthError(401, "session_signed_out_admin", "律所管理员让这台电脑退出了登录；资料都还在，重新登录即可继续");
    if (x.revoked_at && x.revoked_reason === "signed_out_support") throw new AuthError(401, "session_signed_out_support", "客服协助让这台电脑退出了登录；资料都还在，重新登录即可继续");
    // 第 72 批（U-1）：被团队管理员移出 / 本人退出团队——如实说原因，不说成“登录已过期”；本人的其他工作空间不受影响
    if (x.revoked_at && x.revoked_reason === "team_removed") throw new AuthError(401, "session_team_removed", "你已被移出这个团队：团队空间不能再用了，你的其他工作空间不受影响");
    if (x.revoked_at && x.revoked_reason === "team_left") throw new AuthError(401, "session_team_left", "你已退出这个团队：团队空间不能再用了，你的其他工作空间不受影响");
    if (!sessionLive(x, now())) throw new AuthError(401, "session_expired", "登录已过期，请重新登录");
    if (isStaffId(x.aid)) throw new AuthError(403, "member_only", "平台人员账号不能使用律师端功能");
    const a = accounts.get(x.aid);
    if (!a) throw new AuthError(401, "session_invalid", "登录已失效，请重新登录");
    if (a.status !== "active") throw new AuthError(403, "account_disabled", "账号已停用，请联系管理员");
    // 第 72 批（安全审查 P2-2）：平台停用了这个人的主账号 = 停用这个人——他在别的工作空间的会话同样不能用
    if (a.person && personBlocked(a)) throw new AuthError(403, "account_disabled", "账号已停用，请联系管理员");
    // 续期：空闲到期往后推；按小时落盘（不让每个请求都整份重写状态）
    const t0 = now();
    // 第 72 批（验收 Q-1）：会话最近一次核对按 2 分钟粒度记在内存（不进状态比对、随下一次正常落盘写出）；持久字段 last_seen_at 仍按小时续写（连带空闲期续期）
    if (t0 - (sessionSeen.get(x.sid) ?? 0) >= 120_000 || t0 - (sessionSeen.get(x.sid) ?? 0) < 0) sessionSeen.set(x.sid, t0);
    if (t0 - Date.parse(x.last_seen_at) > 3600_000) {
      x.last_seen_at = iso(t0);
      x.idle_expires_at = iso(Math.min(t0 + SESSION_IDLE_MS[x.kind], Date.parse(x.abs_expires_at)));
    }
    return { s: x, a };
  };
  const revokeSessions = (pred: (x: SessionRecord) => boolean, reason: string): number => {
    let n = 0;
    for (const x of sessions.values())
      if (!x.revoked_at && pred(x)) {
        Object.assign(x, { revoked_at: iso(), revoked_reason: reason });
        n += 1;
      }
    // 过期与吊销超过 30 天的会话清掉
    for (const [k, x] of sessions) if ((x.revoked_at && Date.parse(x.revoked_at) + 30 * DAY_MS < now()) || Date.parse(x.abs_expires_at) + 30 * DAY_MS < now()) sessions.delete(k);
    if (n) feedVersion += 1;
    return n;
  };
  /**
   * 账号生成的认领（主文 §2.2）：创始 = 登记律所根；成员 = 新设备入组（预先分配设备编号）。同一账号同一种类只留一份，重新登录即换新凭据。
   */
  const accountClaim = (t: TenantRecord, a: AccountRecord, kind: "founder" | "member", deviceId?: string): { activation_id: string; claim_secret: string } => {
    for (const r of t.activations.values())
      if (r.via_account === a.aid && r.kind === kind && (r.status === "claimed" || r.status === "open")) {
        r.status = "revoked";
        for (const jr of t.joinRequests.values()) if (jr.activation_id === r.id && jr.status === "pending") Object.assign(jr, { status: "withdrawn", decided_at: iso(), decided_by: "account_relogin" });
      }
    const secret = newClaimSecret();
    const at = now();
    const rec: ActivationRecord = {
      id: newRecordId("act"),
      // 没有可兑换的码：MAC 取一个随机值（码索引里查不到）
      code_mac: randomBytes(32).toString("hex"),
      kind,
      member: { slug: a.member_slug, name: a.name, role: a.role },
      created_at: iso(at),
      expires_at: iso(at + 7 * DAY_MS),
      created_by: `account:${a.aid}`,
      status: "claimed",
      claim_hash: claimSecretHash(secret),
      claimed_at: iso(at),
      consumed_at: null,
      join_attempts: 0,
      first_claimed_at: iso(at),
      redeem_count: 1,
      via_account: a.aid,
      ...(deviceId ? { device_id: deviceId } : {}),
    };
    t.activations.set(rec.id, rec);
    return { activation_id: rec.id, claim_secret: secret };
  };
  type Onboarding = Record<string, unknown> & { state: string };
  /**
   * 登录后这台电脑该做什么（主文 §2.2 Onboarding）。dev = 已激活且请求带了有效设备签名的本机设备。
   * issueClaim = false（第 47 批：网页控制台的登录）：只报状态、不生成认领凭据——网页登录不是一台要入组的电脑，
   * 生成新凭据会按“同一账号同一种类只留一份”把这个账号正在等批准的新电脑申请撤掉（真实走查：律师在网页控制台登录后，第二台电脑的申请从管理员那里消失）。
   */
  const onboardingOf = (a: AccountRecord, dev: DeviceRecord | null, issueClaim = true): Onboarding => {
    const t = tenantOf(a.tid);
    const firm = orgOf(t.tid);
    const member = { slug: a.member_slug, name: a.name, role: a.role };
    const devs = accountDevices(a);
    const live = devs.filter((d) => !d.revoked_at);
    const limit = deviceLimitOf(a);
    // 第 71 批（V45，D-298）：devices_used = 此刻登录中的电脑数（占名额的口径）；devices_registered = 登记过且未移除的电脑数
    const base = { tid: t.tid, firm, member, devices_used: signedInDevices(a).length, devices_registered: live.length, device_limit: limit };
    const liveList = () => deviceSummaries(a, live);
    // 第 68 批（V42，D-294）：签名的设备是这个账号的 → ready；是同一台电脑上别的账号的档案 → 不再回 device_mismatch，按这个账号自己的设备策略给出。
    // 第 71 批（D-298）：已登记的电脑重新登录也要占名额——别的电脑同时登录已满时不直接 ready，给出列表由本人选一台退出登录（limit_kind = signed_in）
    if (dev && dev.cert.memberId === uidOfAccount(a) && dev.cert.deviceId.length > 0) {
      if (issueClaim && deviceRoomOf(a, dev.cert.deviceId) !== "ok") return { state: "device_limit", ...base, limit_kind: "signed_in", this_device: dev.cert.deviceId, devices: liveList() };
      return { state: "ready", ...base, device_id: dev.cert.deviceId };
    }
    if (!t.root_public_key_pem) {
      if (a.role !== "admin") return { state: "waiting_founder", ...base };
      if (!issueClaim) return { state: "needs_founder_setup", ...base };
      return { state: "needs_founder_setup", ...base, claim: { kind: "founder", tid: t.tid, firm, member, ...accountClaim(t, a, "founder") } };
    }
    // 第 71 批（D-298）：新电脑——同时登录已满（选一台退出登录或移除）或登记数封顶（只能移除）时给出列表
    const room = deviceRoomOf(a, null);
    if (room !== "ok") return { state: "device_limit", ...base, limit_kind: room, devices: liveList() };
    // 第 66 批（V40，D-292）：个人账号——不等另一台电脑批准：由控制面用账号设备签发钥直接签（POST /v1/auth/devices/enroll）；台数按云端配置的上限（D-295）
    if (autoEnrollReady(t)) {
      const nextId = nextDeviceId(t, a, PERSONAL_DEVICE_NUMBER_MAX);
      if (!nextId) return { state: "device_limit", ...base, limit_kind: "registered", devices: liveList() };
      return { state: "needs_device_auto", ...base, personal: true, ...(issueClaim ? { device_id: nextId } : {}) };
    }
    // 第 71 批（根因 R3）：个人账号而云端没有账号设备签发钥（线上 1.5.0 的配置缺口）——原来退化成“等另一台电脑批准”；
    // 这个账号没有别的未移除电脑时无人可批（试用 1 台、移除唯一旧电脑之后的死路）。如实说明，不让律师空等（控制台另有告警）
    if (personalOf(t) && !accountCa() && live.length === 0) return { state: "device_enroll_unavailable", ...base };
    // 下一台的编号：第一个从未用过的（吊销过的编号不再复用）。第 69 批（V43，D-297）：团队成员的编号原来只在 1～9 里取——
    // 先后换过 9 台电脑（含已移除的）之后，即使在用的远不到上限也回“电脑数已满”且列表为空，律师无处可移除（与云端配置的上限无关的隐性上限）。
    // 改为与个人账号同一编号空间（_D999，内核 config.ts / onboarding.ts 的编号校验本就接受）；同时在用几台仍只由 deviceLimitOf 管
    const deviceId = nextDeviceId(t, a, PERSONAL_DEVICE_NUMBER_MAX);
    if (!deviceId) return { state: "device_limit", ...base, devices: liveList() };
    if (!issueClaim) return { state: "needs_device_join", ...base };
    return { state: "needs_device_join", ...base, device_id: deviceId, claim: { kind: "member", tid: t.tid, firm, member, ...accountClaim(t, a, "member", deviceId) } };
  };
  // ─── V55 G0①：网页控制台两步验证 ───
  /** 这个成员身份登录网页控制台要不要第二因素：团队的管理员与风控（能确认删除）。个人工作室、团队其他成员、桌面登录都不要。 */
  const memberMfaNeeded = (a: AccountRecord): boolean => {
    const t = tenants.get(a.tid);
    return consoleMfa === "required" && !!t && kindOf(t) === "team" && (a.role === "admin" || gov.isRisk(t, uidOfAccount(a)));
  };
  /**
   * 这次登录现在受不受限（每次请求现算，不存在会话上：中途被任命为管理员、策略打开、第二因素被重置，都立即生效）。
   * mfa_enroll = 还没绑定，先绑定；mfa_verify = 已绑定，这次登录还没验证。
   */
  const mfaRestriction = (s: SessionRecord, h: FactorHolder, needed: boolean): "mfa_enroll" | "mfa_verify" | null => (!needed || s.kind !== "web" || (s.mfa_at && h.second_factor) ? null : h.second_factor ? "mfa_verify" : "mfa_enroll");
  const memberRestriction = (s: SessionRecord, a: AccountRecord) => mfaRestriction(s, primaryOf(a), memberMfaNeeded(a));
  const staffRestriction = (s: SessionRecord, st: StaffRecord) => mfaRestriction(s, st, consoleMfa === "required");
  const denyRestricted = (r: "mfa_enroll" | "mfa_verify" | null): void => {
    if (r === "mfa_enroll") throw new CpError(403, "mfa_enroll_required", "请先绑定两步验证，再使用控制台");
    if (r === "mfa_verify") throw new CpError(403, "mfa_required", "请先输入手机上的动态码，完成登录");
  };
  /**
   * 团队管理员的本所管理接口：网页要过第二因素；桌面会话要绑在一台律所根签发的电脑上——
   * 客户端类型是请求方自己填的，而账号签发的电脑缺省自动登记：否则只有密码的人自称“桌面登录”就能读到成员、隔离名单与操作记录。
   */
  const gateFirmAdmin = (s: SessionRecord, a: AccountRecord, write: boolean): void => {
    denyRestricted(memberRestriction(s, a));
    if (s.kind === "web" || !memberMfaNeeded(a)) return;
    const d = s.device_id ? tenants.get(a.tid)?.devices.get(s.device_id) : undefined;
    if (!d || d.revoked_at || d.cert.memberId !== uidOfAccount(a) || certIssuerOf(d.cert) !== "firm_root") throw new CpError(403, "mfa_required", "请在网页控制台登录并完成两步验证后再操作");
  };
  const authResult = (a: AccountRecord, token: string, x: SessionRecord, onb: Onboarding) => {
    const restricted = memberRestriction(x, a);
    const session = { sid: x.sid, kind: x.kind, idle_expires_at: x.idle_expires_at, ...(restricted ? { restricted } : {}) };
    // 还没过第二因素：只说接下来要做什么，不给律所、电脑与其他工作空间的信息
    if (restricted) return { ok: true, kind: "member" as const, session_token: token, session, account: { aid: a.aid, name: a.name }, mfa: factorView(primaryOf(a), true) };
    return {
      ok: true,
      kind: "member" as const,
      session_token: token,
      session,
      account: viewOf(a),
      // 第 72 批（契约 §4）：上手状态两项也并进 onboarding（字面口径兼容）；正式位置是 person.onboarding
      onboarding: { ...onb, ...guideOf(a) },
      ...workspaceFields(a),
    };
  };
  /**
   * 第 72 批（契约 §2.2）：以某个工作空间账号进入——与登录同一段代码（设备签名是这个账号在这台电脑上的设备时视为已登记；
   * 新电脑按这个账号算 onboardingOf；满额给一次性票据）；主账号记下 last_workspace。返回登录应答。
   */
  const enterWorkspace = (req: IncomingMessage, x: AccountRecord, kind: SessionRecord["kind"], dev: DeviceRecord | null, client: unknown, from?: SessionRecord) => {
    const t = tenantOf(x.tid);
    const own = dev && t.devices.get(dev.cert.deviceId) === dev && dev.cert.memberId === uidOfAccount(x) ? dev : null;
    const onb = onboardingOf(x, own, kind !== "web" && !(dev && !own));
    const { token, rec } = newSession(x, kind, own && onb.state === "ready" ? own.cert.deviceId : null, client);
    if (onb.state === "device_limit" && kind === "desktop") rec.limit_unbind = 1;
    // 切换工作空间是同一个人的同一次登录：来时已过第二因素的不再要一次（from = 来时的会话，调用方已核过是同一个人）
    if (kind === "web" && from?.mfa_at) rec.mfa_at = from.mfa_at;
    x.last_login_at = iso();
    noteLogin(x, req, "login", own ? own.cert.deviceId : null, client);
    const p = primaryOf(x);
    if (p.last_workspace !== x.aid) p.last_workspace = x.aid;
    return authResult(x, token, rec, onb);
  };
  /**
   * 第 72 批（契约 §2.1）：登录凭证认证的是人（主账号）；进哪个工作空间：签名的电脑是这个人某个工作空间的已登记电脑 → 那个（这台电脑上的档案就是它）；
   * 否则 last_workspace（存在且可用）；否则主账号（可用时）；否则第一个可用的。都不可用时与原来同样回答。
   */
  const pickWorkspace = (person: AccountRecord, dev: DeviceRecord | null): AccountRecord => {
    // 安全审查 P2-2：平台停用主账号 = 停用这个人（任何凭证都进不来）
    if (personBlocked(person)) throw new CpError(403, "account_disabled", "账号已停用，请联系管理员");
    const ws = workspacesOf(person).filter((x) => x.status === "active" && tenants.has(x.tid));
    if (!ws.length) {
      if (person.status !== "active") throw new CpError(403, "account_disabled", "账号已停用，请联系管理员");
      throw new CpError(403, "account_disabled", "账号所属律所已不存在，请联系管理员");
    }
    if (dev) {
      const hit = ws.find((x) => tenants.get(x.tid)!.devices.get(dev.cert.deviceId) === dev && dev.cert.memberId === uidOfAccount(x));
      if (hit) return hit;
    }
    return ws.find((x) => x.aid === person.last_workspace) ?? ws.find((x) => x === person) ?? ws[0]!;
  };
  /** 已激活设备的登录：请求带了设备签名头就核验（核验失败即 401，不降级为“未激活”）。 */
  /**
   * 第 71 批（V45）：这台已登记的电脑所属账号绑定的手机号（重新登录发码与核码用）——要求有效的本机设备签名；没有绑定手机号、账号停用时如实说明。
   * 只在控制面内部用来发码与核码，不回给客户端（应答只给打码号）。
   */
  const reloginPhoneOf = async (req: IncomingMessage, path: string, raw: string): Promise<string> => {
    if (req.headers["x-kwl-device"] === undefined) throw new CpError(401, "device_auth_missing", "这台电脑还没有登记：请填写手机号获取验证码");
    const { t, dev } = await authDevice(req, path, raw);
    return phoneOfDevice(t, dev);
  };
  /** 安全审查 S-01：登录请求里设备签名已由 optionalDevice 核过（随机数已用掉），不能再核一次（会被判重放）——直接按核过的设备取手机号。 */
  const tenantOfDevice = (dev: DeviceRecord): TenantRecord | null => {
    for (const t of tenants.values()) if (t.devices.get(dev.cert.deviceId) === dev) return t;
    return null;
  };
  const phoneOfDevice = (t: TenantRecord, dev: DeviceRecord): string => {
    const acc = accountOfMember(t.tid, dev.cert.memberId);
    if (!acc) throw new CpError(403, "account_disabled", "账号已停用，请联系管理员");
    // 第 72 批（设计评分 C16 / 验收 Q-4）：被团队移出 / 本人退出 / 团队停用的成员身份，只要这个人还有别的可用工作空间，
    // 这台电脑照样能“只填验证码”重新登录（登录后按 C-3 落到他可用的那个空间）；平台停用（personBlocked）与没有别处可去的照旧拒绝
    if (!memberActive(acc)) {
      const pr = primaryOf(acc);
      const elsewhere = acc.disabled_by === "team" && !personBlocked(acc) && workspacesOf(pr).some((x) => x.aid !== acc.aid && memberActive(x) && tenants.has(x.tid));
      if (!elsewhere) throw new CpError(403, "account_disabled", "账号已停用，请联系管理员");
    }
    // 第 72 批：关联账号没有手机号——验证码发到这个人（主账号）绑定的手机号（密文的附加数据是主账号 aid）
    const a = primaryOf(acc);
    const ph = a.phone ? openText(sealKey, a.phone.sealed, `kwl-account-phone/1\n${a.aid}`) : null;
    if (!ph) throw new CpError(409, "phone_unbound", "这个账号还没有绑定手机号：请用密码登录");
    return ph;
  };
  const optionalDevice = async (req: IncomingMessage, path: string, raw: string): Promise<DeviceRecord | null> => {
    if (req.headers["x-kwl-device"] === undefined) return null;
    const { dev } = await authDevice(req, path, raw);
    return dev;
  };
  const newMemberSlug = (t: TenantRecord, email: string | null): string => {
    const base = slugBase(email);
    const taken = (slug: string) => [...accounts.values()].some((x) => x.tid === t.tid && x.member_slug === slug) || [...t.activations.values()].some((r) => r.member.slug === slug) || [...t.devices.values()].some((d) => d.cert.memberId === `usr_${t.tid.slice(4)}_${slug}`);
    if (!taken(base)) return base;
    for (let i = 2; i < 1000; i++) if (!taken(`${base}${i}`)) return `${base}${i}`;
    return `${base}${randomBytes(3).toString("hex")}`;
  };
  const newFirmTid = (email: string): string => {
    const base = slugBase(email);
    for (let i = 0; i < 50; i++) {
      const tid = `ten_${base}${i === 0 ? "" : `-${randomBytes(2).toString("hex")}`}`;
      if (!tenants.has(tid)) return tid;
    }
    return `ten_${base}-${randomBytes(4).toString("hex")}`;
  };
  const issueAccountCode = (a: { aid: string }, purpose: OneTimeCode["purpose"], ttlMs: number, by: string | null): { code: string; expires_at: string } => {
    for (const c of codes.values()) if (c.aid === a.aid && c.purpose === purpose && !c.used_at) c.used_at = iso();
    const code = purpose === "email_reset" ? String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, "0") : newOneTimeCode();
    const rec: OneTimeCode = { id: newId("otc"), aid: a.aid, purpose, mac: codeMac(accountPepper, purpose, a.aid, code), created_at: iso(), expires_at: iso(now() + ttlMs), attempts: 0, used_at: null, by };
    codes.set(rec.id, rec);
    for (const [k, c] of codes) if (Date.parse(c.expires_at) + 7 * DAY_MS < now()) codes.delete(k);
    return { code, expires_at: rec.expires_at };
  };

  // ─── 用量入账（网关回报的逐请求记录 → 账本行；按请求编号去重、按价目版本重算） ───
  const REQ_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
  const OUTCOMES = new Set(["ok", "client_gone", "upstream_error", "timeout", "blocked"]);
  const SOURCES = new Set(["upstream", "drained", "estimated", "none"]);
  const nnInt = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 1e10 ? v : 0);
  const strOr = (v: unknown, re: RegExp): string | null => (typeof v === "string" && re.test(v) ? v : null);
  const rowOf = (t: TenantRecord, r: Record<string, any>, plan: PlanSpec): UsageRow => {
    if (!r || typeof r !== "object" || typeof r.request_id !== "string" || !REQ_ID_RE.test(r.request_id)) throw new QuotaError(400, "records_invalid", "用量记录缺少请求编号");
    const usage0 = usageOf(r.usage);
    // 第 46 批（契约 §4）：流中途中断且已写出内容——不扣额度、不计售价，只记成本（对账）；只认超时 / 上游错误两种结果
    const partial = r.partial === true && usage0 !== null && (r.outcome === "timeout" || r.outcome === "upstream_error");
    if (r.partial !== undefined && typeof r.partial !== "boolean") throw new QuotaError(400, "records_invalid", "partial 须为 true 或 false");
    if (r.retry_of !== undefined && r.retry_of !== null && !(typeof r.retry_of === "string" && REQ_ID_RE.test(r.retry_of))) throw new QuotaError(400, "records_invalid", "retry_of 须为请求编号");
    // 第 62 批：上游没给真实 usage、网关按已转发内容估算的——估算不当作实测：不扣额度、不计售价与成本，另记估算与折算金额，待对账
    const estimated = usage0 !== null && r.usage_source === "estimated";
    const usage = partial || estimated ? null : usage0;
    const atMs = Number.isFinite(Date.parse(r.at)) ? Math.min(Date.parse(r.at), now() + 60_000) : now();
    const uid = strOr(r.uid, /^[A-Za-z0-9_-]{1,160}$/);
    const alias = strOr(r.alias, /^[a-z0-9][a-z0-9._/-]{1,47}$/);
    const upstreamModel = strOr(r.upstream_model, /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,95}$/);
    // 价目版本：网关发起这次请求时所持的版本（至多晚 15 秒）；计价键：按型号的版本取实际服务的上游型号，按别名的旧版本取别名
    const priceTable = priceTableOf(routing, r.price_version);
    const res = resolvePrice(priceTable, routing, alias, upstreamModel);
    const billed = usage0 ? billedOf(usage0) : null;
    const m = billed ? moneyOf(res?.rates, billed) : { value_micro: null, cost_micro: null };
    let value: number | null;
    let cost: number | null;
    if (usage) [value, cost] = [m.value_micro, m.cost_micro];
    else if (partial && !estimated) [value, cost] = [0, m.cost_micro]; // 中断但拿到了真实 usage：成本是真的
    else if (usage0) [value, cost] = [0, null]; // 估算：售价不计、成本待对账
    else [value, cost] = [null, null];
    // 第 77 批（D-377）：专业数据库检索行另计插件调用与沙箱费（按官方价目的成本，售价按同一型号的加价倍率）
    // 第 78 批：通用办公（kha-office）同样另计沙箱费（没有插件调用）
    const fees = alias === "kha-research" || alias === "kha-office" ? researchFeesOf(r.fees) : null;
    const feeCost = fees ? feeCostMicro(fees) : 0;
    const feeValue = fees ? Math.round(feeCost * (res?.rates.markup ?? 1)) : 0;
    if (fees && !estimated) {
      value = (value ?? 0) + feeValue;
      cost = (cost ?? 0) + feeCost;
    }
    const unit = plan.quota_unit;
    const charge = usage ? (unit === "tokens" ? usage.input + usage.output : (value ?? 0)) : fees && unit === "cny" && !estimated ? feeValue : 0;
    const acc = uid ? accountOfMember(t.tid, uid) : undefined;
    return {
      v: 1,
      request_id: r.request_id,
      client_request_id: strOr(r.client_request_id, /^[A-Za-z0-9_-]{1,96}$/),
      upstream_request_id: strOr(r.upstream_request_id, /^[A-Za-z0-9_.:-]{1,128}$/),
      at: iso(atMs),
      started_at: Number.isFinite(Date.parse(r.started_at)) ? iso(Date.parse(r.started_at)) : null,
      day: dayOf(atMs),
      tid: t.tid,
      aid: acc?.aid ?? null,
      uid,
      sid: strOr(r.sid, /^[A-Za-z0-9_-]{1,120}$/),
      dev: strOr(r.dev, /^[A-Za-z0-9_-]{1,128}$/),
      alias,
      provider: strOr(r.provider, /^[a-z][a-z0-9-]{1,31}$/),
      upstream_model: upstreamModel,
      stream: r.stream === true,
      qa: r.qa === true,
      ...(typeof r.anon_matter === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(r.anon_matter) ? { anon: r.anon_matter } : {}),
      ...(isEgressPurpose(r.purpose) ? { purpose: r.purpose } : {}),
      status: Number.isSafeInteger(r.status) ? r.status : null,
      outcome: OUTCOMES.has(r.outcome) ? r.outcome : usage ? "ok" : "upstream_error",
      usage,
      usage_source: SOURCES.has(r.usage_source) ? r.usage_source : usage ? "upstream" : "none",
      unit,
      charge,
      value_micro: value,
      cost_micro: cost,
      price_version: priceTable.version,
      latency_ms: Number.isSafeInteger(r.latency_ms) && r.latency_ms >= 0 ? r.latency_ms : null,
      attempts: Array.isArray(r.attempts) ? r.attempts.slice(0, 5).map((x: any) => ({ provider: strOr(x?.provider, /^[a-z][a-z0-9-]{1,31}$/), status: Number.isSafeInteger(x?.status) ? x.status : null, error: strOr(x?.error, /^[a-z0-9_:.-]{1,64}$/i), ms: Number.isSafeInteger(x?.ms) ? x.ms : null })) : [],
      finish_reason: strOr(r.finish_reason, /^[a-z_]{1,32}$/),
      lease_id: strOr(r.lease_id, /^ls_[0-9a-f]{24}$/),
      ...(partial ? { partial: true as const, partial_usage: usage0! } : {}),
      ...(typeof r.retry_of === "string" ? { retry_of: r.retry_of } : {}),
      ...(res ? { price_basis: res.basis, price_key: res.key, markup: res.rates.markup } : {}),
      ...(billed && !estimated ? { billed } : {}),
      ...(estimated ? { est_usage: usage0!, est_value_micro: m.value_micro, est_cost_micro: m.cost_micro, reconcile: "pending" as const } : {}),
      ...(fees ? { fees, fee_cost_micro: feeCost, fee_value_micro: feeValue } : {}),
    };
  };
  /** 第 77 批：检索代理回报的插件调用次数与沙箱时长（只认两种按次计费的插件；整数、有上限）。 */
  const researchFeesOf = (v: unknown): ResearchFees | null => {
    if (!v || typeof v !== "object") return null;
    const x = v as { calls?: Record<string, unknown>; sandbox_ms?: unknown };
    const calls: ResearchFees["calls"] = {};
    for (const k of ["tianyancha", "yuandian_law"] as const) {
      const n = x.calls?.[k];
      if (typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= 10_000) calls[k] = n;
    }
    const ms = typeof x.sandbox_ms === "number" && Number.isFinite(x.sandbox_ms) ? Math.min(Math.max(0, Math.floor(x.sandbox_ms)), 4 * 3600_000) : 0;
    return { calls, sandbox_ms: ms };
  };
  /** 网关回报的 usage → 账本口径（整数、夹到不超过输入；缓存写入为 0 时不写字段，与第 61 批之前的行同形）。 */
  const usageOf = (u: unknown): UsageTokens | null => {
    if (!u || typeof u !== "object") return null;
    const x = u as Record<string, unknown>;
    const input = nnInt(x.input);
    const cached = Math.min(nnInt(x.cached), input);
    const cw = Math.min(nnInt(x.cache_write), input - cached);
    const cw1 = Math.min(nnInt(x.cache_write_1h), cw);
    return { input, cached, output: nnInt(x.output), reasoning: nnInt(x.reasoning), ...(cw > 0 ? { cache_write: cw } : {}), ...(cw1 > 0 ? { cache_write_1h: cw1 } : {}) };
  };
  /** 入账后的提醒：租户与成员跨过阈值、到上限、用完；成员 1 小时消耗异常。 */
  const checkAlerts = (t: TenantRecord, uids: Set<string>): void => {
    const { q, ctx } = qOf(t);
    const plan = ctx.plan;
    const tot = totalsOf(q, ctx);
    const used = usedOf(q, ctx);
    const pct = tot.total > 0 ? (used / tot.total) * 100 : 0;
    const once = (key: string, f: () => void) => {
      if (q.alerts_sent.includes(key)) return;
      q.alerts_sent.push(key);
      f();
    };
    for (const th of plan.alert_thresholds) if (pct >= th) once(`${q.period_key}:t:${th}`, () => addAlert({ kind: th >= 100 ? "exhausted" : "threshold", level: th >= 100 ? "critical" : th >= 90 ? "warn" : "info", tid: t.tid, aid: null, provider: null, pct: th, message: th >= 100 ? `${t.name ?? t.tid} 本期额度已用完` : `${t.name ?? t.tid} 本期已用 ${th}%` }));
    // V55 D5：用到 80%、100% 各通知一次团队负责人；个人用到自己上限的 80%、100% 通知本人与负责人（只写百分比）
    if (kindOf(t) === "team") {
      const heads = [...gov.withRole(t, "admin"), ...gov.withRole(t, "partner")];
      const go = ctx.contract?.overage === "settle" && (tot.cap === null || tot.cap > tot.total);
      for (const th of [80, 100]) if (pct >= th) once(`${q.period_key}:nt:${th}`, () => gov.notify(t, heads, { kind: "quota", level: th >= 100 ? "warn" : "info", title: th >= 100 ? "团队本期额度已用到 100%" : "团队本期额度已用到 80%", text: th < 100 ? (go ? "用完以后照常用，超出部分按合同结算。想到 100% 就停，可在“用量”里设。" : "用完以后要等下一期，或请中软加量。") : go ? "大家照常用，超出部分按合同结算。" : "本期的 AI 任务先停下：可联系中软加量，或等下一期。" }));
      for (const uid of uids) {
        const ml = memberLimitOf(ctx, uid, q);
        if (ml.limit === null || ml.limit <= 0 || t.seats <= 1) continue;
        const mp = (usedOf(q, ctx, uid) / ml.limit) * 100;
        for (const th of [80, 100])
          if (mp >= th)
            once(`${q.period_key}:nm:${uid}:${th}`, () => {
              gov.notify(t, [uid], { kind: "quota", level: th >= 100 ? "warn" : "info", title: `你本期的个人上限已用到 ${th}%`, text: th >= 100 ? "要继续用，请团队负责人放开上限或从别人那里调拨。" : "快用完时可请团队负责人放开上限。" });
              gov.notify(t, heads.filter((u) => u !== uid), { kind: "quota", level: "info", title: `${nameOfUid(t, uid)}的个人上限已用到 ${th}%`, text: "可在“用量”的“额度分配”里放开上限，或从别人那里调拨，立刻生效。" });
            });
      }
    }
    if (tot.cap !== null && used >= tot.cap) once(`${q.period_key}:cap`, () => addAlert({ kind: "cap", level: "warn", tid: t.tid, aid: null, provider: null, pct: q.cap_pct, message: `${t.name ?? t.tid} 已到律所设定的上限（${q.cap_pct}%）` }));
    for (const uid of uids) {
      const a = accountOfMember(t.tid, uid);
      const ml = memberLimitOf(ctx, uid, q);
      if (ml.limit !== null) {
        const mp = (usedOf(q, ctx, uid) / ml.limit) * 100;
        for (const th of plan.alert_thresholds) if (mp >= th) once(`${q.period_key}:m:${uid}:${th}`, () => addAlert({ kind: th >= 100 ? "exhausted" : "threshold", level: th >= 100 ? "warn" : "info", tid: t.tid, aid: a?.aid ?? null, provider: null, pct: th, message: `${a?.email ?? uid} 个人额度已用 ${th}%` }));
      }
      // 异常：最近 1 小时 > 本期总额度 5%，且 > 近 7 日小时均值的 10 倍
      const hour = ctx.book.window(t.tid, uid, 1, ctx.t);
      const hourUsed = plan.quota_unit === "tokens" ? hour.tokens : hour.value;
      if (tot.total > 0 && hourUsed > tot.total * 0.05) {
        const week = usedIn(plan.quota_unit, ctx.book.member(t.tid, uid, dayOf(ctx.t - 7 * DAY_MS), dayOf(ctx.t)));
        if (hourUsed > (week / 168) * 10) once(`${q.period_key}:anomaly:${uid}:${Math.floor(ctx.t / 3600_000)}`, () => addAlert({ kind: "anomaly", level: "warn", tid: t.tid, aid: a?.aid ?? null, provider: null, pct: Math.round((hourUsed / tot.total) * 100), message: `${a?.email ?? uid} 最近 1 小时用量异常（占本期总额度 ${Math.round((hourUsed / tot.total) * 100)}%）` }));
      }
    }
  };
  /** 上游健康变差时记告警（每个上游每小时至多一条）。 */
  const routeAlertSent = new Map<string, number>();
  const checkRouteAlerts = (): void => {
    for (const p of routing.providers) {
      if (!p.enabled) continue;
      const states = Object.values(routing.health).map((h) => h.providers[p.id]?.state).filter(Boolean);
      if (!states.length || !states.every((x) => x === "down" || x === "key_unusable" || x === "blocked_by_allowlist")) continue;
      const last = routeAlertSent.get(p.id) ?? 0;
      if (now() - last < 3600_000) continue;
      routeAlertSent.set(p.id, now());
      addAlert({ kind: "route_down", level: "critical", tid: null, aid: null, provider: p.id, pct: null, message: `上游“${p.label}”不可用（${states[0]}）` });
    }
  };
  /** 一次请求预估所需（内部单位）：网关给出别名与估算 token，控制面按当前价目折算。 */
  /** 第 77 批：专业数据库检索的预占用（tokens 套餐按 token；金额套餐按 K3.1 Pro 未命中价 + 插件与沙箱费估算）。 */
  const researchNeed = (plan: PlanSpec, est: unknown, alias: "kha-research" | "kha-office" = "kha-research"): number => {
    const e = (est && typeof est === "object" ? est : {}) as Record<string, unknown>;
    const input = nnInt(e.input);
    const output = nnInt(e.output);
    if (plan.quota_unit === "tokens") return Math.max(1, input + output);
    const table = currentPrices(routing);
    const r = resolvePrice(table, routing, alias, KHA_PRICES.model);
    // 第 78 批：通用办公的估算带 cached（输入总量中按命中价计的部分，实测 96% 命中）；检索不带、按全未命中估。cached 不超过 input（billedOf 自会截）
    const v = r ? amountOf(r.rates.sale, billedOf({ input, cached: alias === "kha-office" ? nnInt(e.cached) : 0, output })) : null;
    if (v === null) throw new QuotaError(503, "price_unconfigured", `${alias === "kha-office" ? "通用办公" : "专业数据库检索"}使用的模型还没有定价：按金额计的套餐暂不可用，请联系管理员`);
    return Math.max(1, v + Math.round(Math.min(nnInt(e.fee_micro), 50_000_000) * (r!.rates.markup ?? 1)));
  };
  const needUnits = (plan: PlanSpec, est: unknown): number => {
    const e = (est && typeof est === "object" ? est : {}) as Record<string, unknown>;
    const input = nnInt(e.input);
    const output = nnInt(e.output);
    if (plan.quota_unit === "tokens") return Math.max(1, input + output);
    const alias = typeof e.alias === "string" ? e.alias : "";
    // 第 62 批：按上游型号计价时取别名各目标里最贵的一档（请求可能切到备用目标）；预估一律按未命中输入价（不假设命中缓存）
    const rates = reserveRates(currentPrices(routing), routing, alias);
    const v = rates ? amountOf(rates, billedOf({ input, cached: 0, output })) : null;
    if (v === null) throw new QuotaError(503, "price_unconfigured", "这个模型还没有定价：按金额计的套餐暂不可用，请联系管理员");
    return Math.max(1, v);
  };

  // ─── 运营接口（v9.3 A-10；第 46 批改为平台人员会话 + 角色权限）：写操作经运维包装（审计执行者 = 人员编号），另记内部访问审计 ───
  // 第 75 批（控制台第二轮 P1-A）：最近的访问审计留一份在内存，GET /v1/ops/system 回给系统页（此前控制台读 access_log、接口从没返回，面板恒空）。
  // 先写文件、写成功才进内存：文件仍是唯一的审计依据，内存只是它的尾巴。只含人员编号、邮箱、动作、律所编号、对象编号、结果——没有正文。
  // 第 75 批（控制台第三轮 P1-A′）：控制台每次刷新都是几条读取，只留最近 500 条时被拒与改动很快被挤掉、“只看被拒”成空——
  // 分两份留：常规（全部结果）最近 500 条；值得查的（被拒、写操作、人员登录与账号动作）最近 1,000 条；启动时从文件末尾 5,000 行补上。
  const ACCESS_RECENT = 500;
  const ACCESS_NOTABLE = 1000;
  const ACCESS_SEED = 5000;
  // 写操作含人员自己的账号动作（登录、退出、改密码、复核等，staffAccess 记的都是）；升级前写进文件的成功记录没有 write 标记，只在常规那份里
  const notableAccess = (r: CpOpsAccessRecord): boolean => r.result !== "requested" && (r.result !== "ok" || r.write === true);
  const [accessRecent, accessNotable] = ((): [CpOpsAccessRecord[], CpOpsAccessRecord[]] => {
    try {
      const tail = o.opsAccessTail?.(ACCESS_SEED) ?? [];
      return [tail.slice(-ACCESS_RECENT), tail.filter(notableAccess).slice(-ACCESS_NOTABLE)];
    } catch {
      return [[], []];
    }
  })();
  const keepTail = (ring: CpOpsAccessRecord[], r: CpOpsAccessRecord, max: number): void => {
    ring.push(r);
    if (ring.length > max) ring.splice(0, ring.length - max);
  };
  const opsAccess = (r: CpOpsAccessRecord): void => {
    o.opsAccessLog?.(r);
    keepTail(accessRecent, r, ACCESS_RECENT);
    if (notableAccess(r)) keepTail(accessNotable, r, ACCESS_NOTABLE);
  };
  const asOperator = <T>(id: string, fn: () => T): T => {
    opsActor = { kind: "ops", id };
    try {
      return fn();
    } finally {
      opsActor = { kind: "ops", id: "ops" };
    }
  };
  const intIn = (v: unknown, lo: number, hi: number, code: string, what: string): number => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo || v > hi) throw new CpError(400, code, `${what}须为 ${lo}–${hi} 的整数`);
    return v;
  };
  /** 发码者对外只给种类（复核 RA10B-05：管理员发的邀请码 created_by 是设备编号，其中有成员标识）。 */
  const issuerKind = (by: string) => (by === "ops" || /^op_[0-9]+$/.test(by) || isStaffId(by) ? by : by.startsWith("account:") ? "account" : "firm_admin");
  const cny = (micro: number) => Math.round(micro / 100) / 10_000;
  const tenantStatus = (t: TenantRecord): "active" | "pending" | "expired" | "terminated" => {
    if (Date.parse(t.subscription_until) <= now()) return Date.parse(t.license.expires_at) <= Date.parse(t.license.issued_at) + 1 ? "terminated" : "expired";
    return t.root_public_key_pem ? "active" : "pending";
  };
  /** 客户（律所）一行（运营接口契约 §2 TenantRow）。 */
  /** 第 77 批：专业数据库检索的开通情况（缺省未开通）。 */
  /**
   * 第 78 批：试用租户缺省开通平台已授权的数据库（天眼查、华宇元典；用户 12-08 指令）——只在运营没有明确设置过时生效（t.research 未写），
   * 运营一旦开或关即以运营设置为准。检索不单独计费，按真实用量计入本所总额度（与模型同一张额度）。
   */
  const researchOf = (t: TenantRecord): { enabled: boolean; sources: ResearchSource[]; by_default: boolean } =>
    t.research ? { enabled: t.research.enabled === true, sources: t.research.sources, by_default: false } : t.plan === catalog.settings.trial_plan ? { enabled: true, sources: ["tianyancha", "yuandian_law"], by_default: true } : { enabled: false, sources: [], by_default: false };
  const prodbAllowedOf = (t: TenantRecord): ("pkulaw" | "wkinfo")[] => t.prodb?.allowed ?? ["pkulaw", "wkinfo"];
  /** 第 78 批（D-379）：通用办公开通情况（未设置时试用套餐缺省开通）。 */
  // by_default：没有运营明确设置、按试用套餐缺省开通（与平台库 researchOf 同一含义）
  const officeOf = (t: TenantRecord): { enabled: boolean; by_default: boolean } => (t.office ? { enabled: t.office.enabled === true, by_default: false } : t.plan === catalog.settings.trial_plan ? { enabled: true, by_default: true } : { enabled: false, by_default: false });
  const researchView = (t: TenantRecord) => {
    const r = researchOf(t);
    const of = officeOf(t);
    return { enabled: r.enabled, sources: r.sources, by_default: r.by_default, updated_at: t.research?.updated_at ?? null, prodb: prodbAllowedOf(t), office: { enabled: of.enabled, by_default: of.by_default, updated_at: t.office?.updated_at ?? null } };
  };
  const tenantRow = (t: TenantRecord) => {
    const { q, ctx } = qOf(t);
    const plan = ctx.plan;
    const unit = plan.quota_unit;
    const tot = totalsOf(q, ctx);
    const used = usedOf(q, ctx);
    const b = periodBounds(plan.period, now());
    const agg = book.tenant(t.tid, q.period_from, q.period_to);
    const tAccounts = [...accounts.values()].filter((a) => a.tid === t.tid);
    return {
      tid: t.tid,
      name: t.name ?? t.tid.replace(/^ten_/, ""),
      edition: t.edition,
      plan: { id: plan.id, label: plan.label },
      seats: t.seats,
      seats_used: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length,
      status: tenantStatus(t),
      subscription_until: t.subscription_until,
      created_at: t.created_at,
      created_via: t.created_via ?? "ops",
      research: researchView(t),
      // 第 74 批（D-329）：内置“无 AI 额度”套餐（离所工作室没领到试用时）；运营客户列表据此不报“AI 已暂停 / 到期”
      no_ai: isBuiltinPlan(plan.id),
      // 第 75 批（V49）：内部 / 测试客户（不进活跃、激活、留存统计；计费照常）
      internal: t.internal === true,
      accounts_required: t.accounts_required === true,
      unit,
      period: { kind: plan.period, key: b.key, start: b.start, resets_at: b.resets_at },
      used: unitOut(unit, used),
      total: unitOut(unit, tot.total),
      used_ratio: ratio(used, tot.total),
      in_flight_ratio: ratio(outstanding(q), tot.total),
      cap_pct: q.cap_pct,
      boost_pct: tot.boost_pct,
      paused: pausedOf(q, ctx),
      forecast_exhaust_at: forecastExhaust(q, ctx),
      accounts: tAccounts.length,
      devices: [...t.devices.values()].filter((d) => !d.revoked_at).length,
      alerts_open: alerts.filter((x) => x.tid === t.tid && !x.acked_at).length,
      value_cny: agg.requests && agg.unpriced && !agg.value_micro ? null : cny(agg.value_micro),
      cost_cny: agg.requests && agg.uncosted && !agg.cost_micro ? null : cny(agg.cost_micro),
      requests: agg.requests,
      legacy_used_ratio: q.legacy && q.legacy.period_key === q.period_key ? q.legacy.used_ratio : null,
      root_enrolled: t.root_public_key_pem !== null,
      // 第 71 批（V45，I-1）：个人客户（一人一所）。只读判断，不调 personalOf（它会把 t.personal 写回 false 并推进订阅版本）
      personal: personalOf(t),
      // 第 72 批（契约 §8）：显式类型、成员数、在用席位
      kind: kindOf(t),
      member_device_policy: policyOf(t),
      // 验收 Q-5：成员数只算有效的成员身份（与客户端、本所成员页同口径）；被团队移出 / 退出团队的另计
      member_count: tAccounts.filter((x) => x.status === "active").length,
      members_removed: tAccounts.filter((x) => x.status === "disabled" && x.disabled_by === "team").length,
      seat_used: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length,
      // 第 74 批 FX10（M9 / M2，只读计数）：启用的管理员账号数；由律所根确认过的在用管理员电脑台数——ops-customers.ts 据此判“已开通但没有管理员账号”“只有一台管理员电脑”
      admins_active: tAccounts.filter((x) => x.role === "admin" && x.status === "active").length,
      admin_devices: adminDeviceCount(
        [...t.devices.values()].map((d) => {
          const a = accountOfMember(t.tid, d.cert.memberId);
          return { revoked: !!d.revoked_at, issuer: certIssuerOf(d.cert), account: a ? { role: a.role, status: a.status } : null, cert_role: d.cert.role };
        }),
      ),
      // 第 75 批（V49，S-4）：律所根在几台电脑上（没移除、上报了律所根签名证明的）与其中导出过的带律所根恢复包份数（最多的那台）；0 台 = 持根电脑还没上报（客户端较旧或没联网）
      ...rootHolding([...t.devices.values()]),
    };
  };
  /** 第 71 批（B-8）：客户行与客户详情按权限裁剪——金额只给 billing.read，成员与电脑清单只给 account.read（与总览 overviewFor 同一规则） */
  const MONEY_KEYS = ["value_cny", "cost_cny"] as const;
  const trimTenantRow = <T extends Record<string, unknown>>(row: T, perms: readonly string[]): T => {
    const out: Record<string, unknown> = { ...row };
    // 第三轮（S-04）：请求数与 token 只给 usage.read（与 overviewFor 同口径）
    if (!perms.includes("usage.read")) delete out.requests;
    if (perms.includes("billing.read")) return out as T;
    for (const k of MONEY_KEYS) delete out[k];
    // 第三轮（S-04）：按金额计额度（cny）的套餐，used / total 就是售价金额——没有 billing.read 只留比例
    if (out.unit === "cny") for (const k of ["used", "total"]) delete out[k];
    return out as T;
  };
  /** 第三轮（S-04）：客户详情的 usage——没有 usage.read 不给（标 hidden）；没有 billing.read 且按金额计额度时，删掉金额只留比例 */
  const trimTenantUsage = (u: Record<string, unknown>, perms: readonly string[]): Record<string, unknown> | null => {
    if (!perms.includes("usage.read")) return null;
    if (perms.includes("billing.read") || u.unit !== "cny") return u;
    const out: Record<string, unknown> = { ...u };
    delete out.used;
    delete out.total;
    const strip = (xs: unknown) => (Array.isArray(xs) ? xs.map((x) => (x && typeof x === "object" ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([k]) => !["used", "total", "value_cny", "cost_cny"].includes(k))) : x)) : xs);
    out.daily = strip(out.daily);
    out.by_account = strip(out.by_account);
    out.by_model = strip(out.by_model);
    out.history = strip(out.history);
    return out;
  };
  // ─── 第 75 批（V49，A3）：客户活跃与留存——有效使用只认用量账本、价值交付只认律师端事件；登录（L1）与在线（L2）不进活跃 ───
  const isInternalTid = (tid: string): boolean => tenants.get(tid)?.internal === true;
  const minIso = (xs: readonly (string | null | undefined)[]): string | null => xs.reduce<string | null>((m, x) => (x && (!m || x < m) ? x : m), null);
  const maxIso = (xs: readonly (string | null | undefined)[]): string | null => xs.reduce<string | null>((m, x) => (x && (!m || x > m) ? x : m), null);
  const minNum = (xs: readonly (number | null | undefined)[]): number | null => xs.reduce<number | null>((m, x) => (typeof x === "number" && (m === null || x < m) ? x : m), null);
  /** 一个成员身份在索引里的键：账号编号，加上成员编号键（账号建立之前、第 44 批之前入组的行按成员编号记） */
  const memberKeysOfAccount = (a: AccountRecord): string[] => [a.aid, `u:${uidOfAccount(a)}`];
  const memberDaysOfAccount = (a: AccountRecord): Map<number, DayMark> => mergeDays(memberKeysOfAccount(a).map((k) => activity.daysOf(a.tid, k)));
  const memberLastOfAccount = (a: AccountRecord): string | null => maxIso(memberKeysOfAccount(a).map((k) => activity.lastOf(a.tid, k)));
  const sumCounts = (cs: readonly (EventCounts | null)[]): EventCounts | null => {
    const got = cs.filter((c): c is EventCounts => c !== null);
    if (!got.length) return null;
    return got.reduce((s0, c) => ({ started: s0.started + c.started, done_ok: s0.done_ok + c.done_ok, done_other: s0.done_other + c.done_other, approved: s0.approved + c.approved, exported: s0.exported + c.exported, matters_first: s0.matters_first + c.matters_first }));
  };
  /** 事件计数（null = 这个成员身份的电脑从没上报过事件：客户端未升级，界面写“—”） */
  const countsOfKeys = (tid: string, keys: readonly string[], from: number, to: number): EventCounts | null => sumCounts(keys.map((k) => activity.countsOf(tid, k, from, to)));
  const eventsSinceOfAccount = (a: AccountRecord): number | null => minNum(memberKeysOfAccount(a).map((k) => activity.eventsSinceOf(a.tid, k)));
  const taskDoneFirstOfAccount = (a: AccountRecord): string | null => minIso(memberKeysOfAccount(a).map((k) => activity.firstTaskDoneOf(a.tid, k)));
  const deliveryFirstOfAccount = (a: AccountRecord): string | null => minIso(memberKeysOfAccount(a).map((k) => activity.firstDeliveryOf(a.tid, k)));
  /** 首次在电脑上登录：里程碑（第 75 批起写）→ 登录记录里最早一条带电脑的 → 这个账号最早一台电脑的登记时刻（后两者标“约”） */
  const desktopFirstOf = (a: AccountRecord): { at: string | null; approx: boolean } => {
    if (a.milestones?.desktop_first_at) return { at: a.milestones.desktop_first_at, approx: false };
    const at = minIso([...(a.logins ?? []).filter((x) => x.device_id).map((x) => x.at), ...accountDevices(a).map((d) => d.registered_at)]);
    return { at, approx: at !== null };
  };
  /** 开通时刻（状态里没有专门字段，A3 §1.1）：律所根已登记时取最早一台电脑的登记时刻（近似），没有电脑取建档时刻；未开通为 null */
  const openedAtOf = (t: TenantRecord): string | null => (t.root_public_key_pem ? (minIso([...t.devices.values()].filter((d) => d.cert.role !== "node").map((d) => d.registered_at)) ?? t.created_at) : null);
  type MemberAct = { a: AccountRecord; days: Map<number, DayMark>; last: string | null; usage: PersonUsage };
  type PersonAct = { pr: AccountRecord; ws: AccountRecord[]; days: Map<number, DayMark>; last: string | null; usage: PersonUsage };
  type CustomerAct = ReturnType<typeof customerUsage> & { keys: string[]; no_account_keys: string[] };
  type ActSnap = { t0: number; today: number; ledgerSince: number | null; members: Map<string, MemberAct>; persons: Map<string, PersonAct>; customers: Map<string, CustomerAct> };
  let actMemo: { key: string; at: number; v: ActSnap } | null = null;
  /**
   * 读时计算 + 5 分钟缓存（A3 §3.6）：缓存键带索引版本、今天、订阅版本、账号与客户数、内部客户名单——新的有效行 / 新事件 / 标内部 / 换天即失效。
   * 人 = 主账号（关联账号折叠，A3 §2.1）：平台级按人去重，只并非内部租户的工作空间；成员身份 = 某工作空间里的账号。
   */
  const actSnap = (): ActSnap => {
    const t0 = now();
    const today = todayNum(t0);
    const key = `${activity.version}|${today}|${feedVersion}|${accounts.size}|${tenants.size}|${[...tenants.values()].filter((t) => t.internal === true).map((t) => t.tid).join(",")}`;
    if (actMemo && actMemo.key === key && t0 - actMemo.at < 300_000) return actMemo.v;
    const ledgerSince = activity.ledgerSince;
    const members = new Map<string, MemberAct>();
    for (const a of accounts.values()) {
      const days = memberDaysOfAccount(a);
      const last = memberLastOfAccount(a);
      members.set(a.aid, { a, days, last, usage: personUsage({ days, lastAt: last, registeredAt: a.created_at, desktopFirstAt: desktopFirstOf(a).at, today, ledgerSince, internal: isInternalTid(a.tid) }) });
    }
    const linked = new Map<string, AccountRecord[]>();
    for (const a of accounts.values()) if (a.person && accounts.has(a.person)) linked.set(a.person, [...(linked.get(a.person) ?? []), a]);
    const persons = new Map<string, PersonAct>();
    for (const pr of accounts.values()) {
      if (pr.person && accounts.has(pr.person)) continue;
      const ws = [pr, ...(linked.get(pr.aid) ?? [])];
      const live = ws.filter((x) => !isInternalTid(x.tid));
      const days = mergeDays(live.map((x) => members.get(x.aid)?.days));
      const last = maxIso(live.map((x) => members.get(x.aid)?.last));
      persons.set(pr.aid, { pr, ws, days, last, usage: personUsage({ days, lastAt: last, registeredAt: pr.created_at, desktopFirstAt: minIso(ws.map((x) => desktopFirstOf(x).at)), today, ledgerSince, internal: isInternalTid(pr.tid) }) });
    }
    const byTenant = new Map<string, AccountRecord[]>();
    for (const a of accounts.values()) byTenant.set(a.tid, [...(byTenant.get(a.tid) ?? []), a]);
    const customers = new Map<string, CustomerAct>();
    for (const t of tenants.values()) {
      const tAcc = byTenant.get(t.tid) ?? [];
      const accKeys = new Set(tAcc.flatMap(memberKeysOfAccount));
      const seated = (uid: string) => ((s0) => !!s0 && !s0.revoked_at)(t.seatsByUser.get(uid));
      const ms = tAcc.map((a) => ({ days: members.get(a.aid)!.days, seated: seated(uidOfAccount(a)), lastAt: members.get(a.aid)!.last }));
      // 没有账号的成员（第 44 批之前入组）：按成员编号记，进客户的在用成员数，不进平台人数（A3 §3.2 4）
      const noAcc = activity.memberKeysOf(t.tid).filter((k) => k.startsWith("u:") && !accKeys.has(k));
      for (const k of noAcc) ms.push({ days: (activity.daysOf(t.tid, k) as Map<number, DayMark> | undefined) ?? new Map(), seated: seated(k.slice(2)), lastAt: activity.lastOf(t.tid, k) });
      const keys = [...accKeys, ...noAcc];
      const since = activity.eventsSinceTenant(t.tid);
      const c30 = countsOfKeys(t.tid, keys, today - 29, today);
      const kind = kindOf(t);
      const own = kind === "personal" ? (tAcc.find((a) => a.status === "active") ?? tAcc[0]) : undefined;
      customers.set(t.tid, {
        ...customerUsage({ kind, status: tenantStatus(t), internal: t.internal === true, seats: t.seats, members: ms, personalLabel: own ? (members.get(own.aid)?.usage.label ?? null) : null, openedAt: openedAtOf(t), subscriptionUntil: t.subscription_until, now: t0, ledgerSince, tasksDone30: since === null ? null : (c30?.done_ok ?? 0), deliveries30: since === null ? null : (c30 ? c30.approved + c30.exported : 0), eventsSince: since }),
        keys,
        no_account_keys: noAcc,
      });
    }
    const v: ActSnap = { t0, today, ledgerSince, members, persons, customers };
    actMemo = { key, at: t0, v };
    return v;
  };
  const coverageOut = () => ({ ...activity.coverage(), events_since: ((d) => (d === null ? null : dayStr(d)))(activity.eventsSinceAll()) });
  /** 客户行的 usage（契约 §二：去掉内部用的 opened_days 与键） */
  const customerUsageOut = (c: CustomerAct): CustomerUsage => {
    const { keys: _k, no_account_keys: _n, opened_days: _o, ...u } = c;
    return u;
  };
  /** 分组用的人（不含内部租户的人）：激活日、注册日、事件覆盖 */
  const cohortPersons = (s: ActSnap): CohortPerson[] =>
    [...s.persons.values()]
      .filter((p) => !p.usage.internal)
      .map((p) => {
        const reg = dayNumOfIso(p.pr.created_at);
        const live = p.ws.filter((x) => !isInternalTid(x.tid));
        const td = minIso(live.map(taskDoneFirstOfAccount));
        return { first: firstLast(p.days).first, reg, approx: s.ledgerSince !== null && reg < s.ledgerSince, days: p.days, taskDoneFirst: td ? dayNumOfIso(td) : null, eventsSince: minNum(live.map(eventsSinceOfAccount)), placeholder: p.pr.pw === null && !p.pr.last_login_at };
      });
  /** 运营首页“使用与留存”（A3 §4.2，契约 overview.activity） */
  const activityOverview = () => {
    const s = actSnap();
    const T = s.today;
    const ps = [...s.persons.values()].filter((p) => !p.usage.internal);
    const act = (from: number, to: number) => ps.filter((p) => daysIn(p.days, from, to) > 0).length;
    // 账本启用之前的块是“无数据”（null），不是 0：上周没有账本时不出“较上周”（A3 §1.3，不显示假 0）
    const weekly = Array.from({ length: 12 }, (_, j) => (blockKnown(T, 11 - j, s.ledgerSince) ? act(T - 6 - 7 * (11 - j), T - 7 * (11 - j)) : null));
    const mau = act(T - 29, T);
    const cps = cohortPersons(s);
    const reg = registrationCohorts(cps, T, 12, s.ledgerSince).filter((c) => c.activation_7d && c.activation_7d.den > 0).slice(-4);
    const actC = activationCohorts(cps, T, 12, s.ledgerSince);
    const latest = (k: "d1" | "d7" | "d30") => ((c) => (c ? { week: c.week, num: c[k]!.num, den: c[k]!.den } : null))([...actC].reverse().find((c) => c[k] && c[k]!.den > 0));
    const cus = [...tenants.values()].map((t) => ({ needs: usageNeeds({ usage: s.customers.get(t.tid)!, status: tenantStatus(t), subscription_until: t.subscription_until }, s.t0) }));
    const n = needsSummary(cus);
    return {
      today: dayStr(T),
      as_of: iso(s.t0),
      coverage: coverageOut(),
      wau: { value: act(T - 6, T), prev: weekly[10] ?? null, weekly },
      mau,
      dau_today: ps.filter((p) => p.days.has(T)).length,
      dau_mau: dauMau(ps.map((p) => p.days), T, s.ledgerSince),
      people: { total: ps.length, used_ever: ps.filter((p) => p.days.size > 0).length, never_used: ps.filter((p) => p.days.size === 0).length, not_activated: ps.filter((p) => p.usage.label === "not_activated").length, internal_excluded: s.persons.size - ps.length },
      activation_7d: reg.length ? { num: reg.reduce((x, c) => x + c.activation_7d!.num, 0), den: reg.reduce((x, c) => x + c.activation_7d!.den, 0), weeks: reg.length, from_week: reg[0]!.week } : null,
      retention: { d1: latest("d1"), d7: latest("d7"), d30: latest("d30") },
      needs: { not_activated: n.not_activated, dormant: n.dormant, declining: n.declining, seats_idle: n.seats_idle, renewal_risk: n.renewal_risk },
    };
  };
  /** 人的 usage（列表行）；多工作空间时附各工作空间近 30 日天数 */
  const personUsageRow = (s: ActSnap, pr: AccountRecord) => {
    const p = s.persons.get(primaryOf(pr).aid);
    if (!p) return null;
    return { ...p.usage, by_workspace: p.ws.length > 1 ? p.ws.map((x) => ({ tid: x.tid, days_30: s.members.get(x.aid)?.usage.days_30 ?? 0, last_effective_at: s.members.get(x.aid)?.last ?? null })) : [] };
  };
  /** 人的 usage（详情）：12 周点阵、里程碑、近 30 日事件计数、各工作空间 */
  const personUsageDetail = (s: ActSnap, pr0: AccountRecord) => {
    const p = s.persons.get(primaryOf(pr0).aid);
    if (!p) return null;
    const T = s.today;
    const live = p.ws.filter((x) => !isInternalTid(x.tid) || p.usage.internal);
    const df = p.ws.map(desktopFirstOf).filter((x) => x.at).sort((x, y) => x.at!.localeCompare(y.at!))[0] ?? { at: null, approx: false };
    const since = minNum(live.map(eventsSinceOfAccount));
    return {
      ...p.usage,
      weekly_days: Array.from({ length: 12 }, (_, j) => (blockKnown(T, 11 - j, s.ledgerSince) ? blockDays(p.days, T, 11 - j) : null)),
      milestones: { registered_at: p.pr.created_at, desktop_first_at: df.at, effective_first_at: p.usage.first_effective_at, task_done_first_at: minIso(live.map(taskDoneFirstOfAccount)), delivery_first_at: minIso(live.map(deliveryFirstOfAccount)), approx: [...(df.approx ? ["desktop_first_at"] : []), ...(p.usage.approx_first ? ["effective_first_at"] : [])] },
      counts_30d: sumCounts(live.map((x) => countsOfKeys(x.tid, memberKeysOfAccount(x), T - 29, T))),
      events_since: since === null ? null : dayStr(since),
      by_workspace: p.ws.map((x) => ({ tid: x.tid, name: tenants.get(x.tid)?.name ?? x.tid.replace(/^ten_/, ""), days_30: s.members.get(x.aid)?.usage.days_30 ?? 0, last_effective_at: s.members.get(x.aid)?.last ?? null, label: s.members.get(x.aid)?.usage.label ?? null, internal: isInternalTid(x.tid) })),
    };
  };
  /** 客户详情“成员使用”与上手漏斗（契约 GET /v1/ops/tenants/:tid/activity） */
  const tenantActivity = (t: TenantRecord, canAcc: boolean) => {
    const s = actSnap();
    const T = s.today;
    const c = s.customers.get(t.tid)!;
    const tAcc = [...accounts.values()].filter((a) => a.tid === t.tid);
    const seatedUid = (uid: string) => ((s0) => !!s0 && !s0.revoked_at)(t.seatsByUser.get(uid));
    const memberOut = (o: { aid: string | null; name: string | null; role: string; status: string; seat: boolean; no_account: boolean; usage: PersonUsage; keys: string[] }) => {
      const c30 = countsOfKeys(t.tid, o.keys, T - 29, T);
      const since = minNum(o.keys.map((k) => activity.eventsSinceOf(t.tid, k)));
      const u = o.usage;
      return { aid: canAcc ? o.aid : null, name: canAcc ? o.name : null, role: o.role, status: o.status, seat: o.seat, no_account: o.no_account, label: u.label, tone: u.tone, long_inactive: u.long_inactive, qa_only: u.qa_only, not_activated_kind: u.not_activated_kind, days_7: u.days_7, days_30: u.days_30, weeks4: u.weeks4, last_effective_at: u.last_effective_at, tasks_started_30d: c30 ? c30.started : null, tasks_done_30d: c30 ? c30.done_ok : null, deliveries_30d: c30 ? c30.approved + c30.exported : null, events_since: since === null ? null : dayStr(since) };
    };
    const members = [
      ...tAcc.map((a) => memberOut({ aid: a.aid, name: a.name, role: a.role, status: a.status, seat: seatedUid(uidOfAccount(a)), no_account: false, usage: s.members.get(a.aid)!.usage, keys: memberKeysOfAccount(a) })),
      ...c.no_account_keys.map((k) => {
        const days = activity.daysOf(t.tid, k) ?? new Map<number, DayMark>();
        return memberOut({ aid: null, name: null, role: "lawyer", status: "active", seat: seatedUid(k.slice(2)), no_account: true, usage: personUsage({ days, lastAt: activity.lastOf(t.tid, k), registeredAt: t.created_at, desktopFirstAt: null, today: T, ledgerSince: s.ledgerSince, internal: t.internal === true }), keys: [k] });
      }),
    ];
    const kind = kindOf(t);
    const seatedActive = (from: number) => tAcc.filter((a) => seatedUid(uidOfAccount(a)) && daysIn(s.members.get(a.aid)!.days, from, T) > 0).length + c.no_account_keys.filter((k) => seatedUid(k.slice(2)) && daysIn(activity.daysOf(t.tid, k), from, T) > 0).length;
    const opened = c.opened_at;
    let funnel = null;
    if (opened && T - dayNumOfIso(opened) <= 30) {
      const admins = kind === "personal" ? tAcc : tAcc.filter((a) => a.role === "admin");
      const all = mergeDays(tAcc.map((a) => s.members.get(a.aid)!.days));
      const f0 = firstLast(all).first;
      const back = f0 === null ? null : [...all.keys()].filter((d) => d >= f0 + 7).sort((x, y) => x - y)[0];
      const step = { opened_at: opened, admin_desktop_first_at: minIso(admins.map((a) => desktopFirstOf(a).at)), effective_first_at: c.first_effective_at, task_done_first_at: minIso(tAcc.map(taskDoneFirstOfAccount)), second_week_return_at: back === undefined || back === null ? null : (all.get(back)?.at ?? null) };
      // “首次任务完成”只能靠客户端使用统计知道：本客户还没有电脑上报过（旧版客户端、上报被拦）就是“不知道”，不判“卡在这一步”（不出假信号）
      const taskKnown = c.events_since !== null;
      // 控制台评审 P1-6：前三步与“需要关注 · 开通 3 天未用”用同一个阈值（ACTIVITY_DEFAULTS.notActivatedWarnDays）——开通没满这几天不判卡住，
      // 免得开通当天就去催客户；第二周回访仍按“首次有效使用满 14 天还没回来”
      const openedDays = Math.max(0, T - dayNumOfIso(opened));
      const due = openedDays >= ACTIVITY_DEFAULTS.notActivatedWarnDays;
      const stuck = !step.admin_desktop_first_at ? (due ? "desktop" : null) : !step.effective_first_at ? (due ? "effective" : null) : !step.task_done_first_at && taskKnown ? (due ? "task" : null) : !step.second_week_return_at && f0 !== null && T - f0 >= 14 ? "second_week" : null;
      funnel = { ...step, task_known: taskKnown, stuck, opened_days: openedDays, stuck_after_days: ACTIVITY_DEFAULTS.notActivatedWarnDays };
    }
    return {
      today: dayStr(T),
      as_of: iso(s.t0),
      coverage: { ledger_since: activity.coverage().ledger_since, events_since: c.events_since },
      internal: t.internal === true,
      kind,
      usage: customerUsageOut(c),
      seat_use: kind === "team" ? { seats: t.seats, assigned: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length, active_7d: seatedActive(T - 6), active_30d: c.active_seated_30d, ratio: c.seat_use_ratio } : null,
      weekly_active: c.weekly_active,
      funnel,
      members,
      hidden: canAcc ? [] : ["accounts"],
    };
  };
  /** 团队管理员看到的成员使用（待拍板 3 的缺省：只看“近 30 日在用 / 最近使用日期（只到日）”，不看逐日与任务数） */
  const firmMemberUse = (x: AccountRecord) => {
    const days = memberDaysOfAccount(x);
    const T = todayNum(now());
    const last = firstLast(days).last;
    return { in_use_30d: daysIn(days, T - 29, T) > 0, last_used_on: last === null ? null : dayStr(last) };
  };
  const billRow = (t: TenantRecord, month: string) => {
    const plan = planFor(t);
    const { q } = qOf(t);
    const rows = book.monthRows(month).filter((r) => r.tid === t.tid);
    const agg = emptyAgg();
    // 第 62 批：价目生效前（未定价）的行另按现行价估算（只读，不计入用量价值与成本）；待对账的估算另列
    let unpricedValue = 0;
    let unpricedCost = 0;
    for (const r of rows) {
      addAgg(agg, rowAgg(r));
      if (r.usage && r.value_micro === null) {
        const m = repriceNow(r);
        unpricedValue += m.value_micro ?? 0;
        unpricedCost += m.cost_micro ?? 0;
      }
    }
    // 加量只有本期有记录（跨期清零）。历史月份按该期结束时记下的套餐、席位、单价与加量算（第 56 批，云端审计 1-A：原先一律按“现在”的
    // 套餐与席位、加量恒为 0）；没有记录的更早月份（或按周计期的套餐）仍按当前值，并标 basis = current_estimate，界面写明是估算
    const cur = periodBounds("month", now()).key === month;
    const h = cur ? undefined : q.history.find((x) => x.period === month && x.seats !== undefined);
    const boost = cur ? q.boosts.reduce((s2, x) => s2 + x.pct, 0) : (h?.boost_pct ?? 0);
    const billPlan: PlanSpec = h ? { ...plan, id: h.plan_id ?? plan.id, label: h.plan_label ?? plan.label, seat_price_cny: h.seat_price_cny ?? null, boost_price_factor: h.boost_price_factor ?? plan.boost_price_factor } : plan;
    const billSeats = h?.seats ?? t.seats;
    const basis = cur ? "current" : h ? "period_end" : "current_estimate";
    // V55 D5：有合同的月份按合同折算（年费 ÷ 12 × 席位 + 加购份数 × 单价）；超出部分按结算周期另出结算单，不摊到月
    const ctr = contractOfMonth(t.billing, month);
    const byContract = ctr
      ? ((seatFee: number, boostFee: number, cost: number | null) => ({ contract: ctr.no, boost_pack_cny: ctr.overage_per_10pct_cny ?? null, seat_price_cny: Math.round((seatPriceOfYear(ctr, contractYearOf(ctr, month)) / 12) * 100) / 100, seat_fee_cny: seatFee, boost_fee_cny: boostFee, revenue_cny: Math.round((seatFee + boostFee) * 100) / 100, margin_cny: cost === null ? null : Math.round((seatFee + boostFee - cost) * 100) / 100 }))(
          Math.round((seatPriceOfYear(ctr, contractYearOf(ctr, month)) / 12) * billSeats * 100) / 100,
          Math.round((boost / 10) * billSeats * (ctr.overage_per_10pct_cny ?? 0) * 100) / 100,
          agg.requests > 0 && agg.uncosted > 0 && agg.cost_micro === 0 ? null : microToCny(agg.cost_micro),
        )
      : {};
    return { tid: t.tid, name: t.name ?? t.tid.replace(/^ten_/, ""), plan: { id: billPlan.id, label: billPlan.label }, seats: billSeats, basis, ...periodBill({ plan: billPlan, seats: billSeats, boost_pct: boost, value_micro: agg.value_micro, cost_micro: agg.cost_micro, unpriced: agg.unpriced, uncosted: agg.uncosted, requests: agg.requests }), ...byContract, requests: agg.requests, tokens: agg.tokens_in + agg.tokens_out, unpriced_rows: agg.unpriced, unpriced_note: agg.unpriced ? "价目生效前" : null, unpriced_est_value_cny: agg.unpriced ? cny(unpricedValue) : null, unpriced_est_cost_cny: agg.unpriced ? cny(unpricedCost) : null, pending_reconcile: agg.pending ?? 0, est_value_cny: cny(agg.est_value_micro ?? 0), est_cost_cny: cny(agg.est_cost_micro ?? 0) };
  };
  /** V55 D5：一份结算单的导出（xlsx 分表、csv 连排）：明细、各月用量、按成员、按匿名事项、返还。不含成本与内部金额口径。 */
  const statementFile = (t: TenantRecord, x: Statement, format: string): { type: string; filename: string; body: Buffer } => {
    const at = firmBilling.usageAttachment(t, x);
    const pct = (v: number | null): string => (v === null ? "" : v > 0 && v < 0.001 ? "<0.1%" : `${Math.round(v * 1000) / 10}%`);
    const parts: { name: string; header: string[]; rows: (string | number | null)[][]; widths: number[] }[] = [
      {
        name: "结算单",
        header: ["项目", "数量", "单位", "单价（元）", "金额（元）"],
        rows: [...x.lines.map((l) => [l.what, l.qty, l.unit, l.price_cny, l.amount_cny]), ["合计", null, null, null, x.amount_cny], ["结算单号", x.no, null, null, null], ["合同编号", x.contract_no, null, null, null], ["期间", `${x.from} 至 ${x.to}`, null, null, null], ["开票", x.invoice ? `${x.invoice.no}（${x.invoice.on}）` : "未开票", null, null, null], ...(x.adjusted ? [["合同提前终止，按实际天数应收", null, null, null, x.adjusted.amount_cny]] : []), ["收款", x.payment ? `${x.payment.on} 收 ${x.payment.amount_cny} 元` : receivedOf(x) > 0 ? `已收 ${receivedOf(x)} 元，还差 ${owedOf(x)} 元` : "未收款", null, null, null], ...(x.void ? [["状态", "已作废", null, null, null]] : [])],
        widths: [34, 18, 36, 14, 14],
      },
    ];
    if (x.kind === "overage") {
      parts.push({ name: "各月用量", header: ["月份", "已用占团队额度", "超出份数（负数为没用满）", "加购额度"], rows: x.months.map((m) => [m.month, pct(m.used_ratio), m.over_packs, m.boost_pct ? `${m.boost_pct}%` : ""]), widths: [12, 18, 26, 12] });
      parts.push({ name: "按成员", header: ["成员", "请求数", "占比"], rows: at.members.map((m) => [m.name, m.requests, pct(m.share)]), widths: [20, 12, 12] });
      parts.push({ name: "按事项（匿名编号）", header: ["匿名事项编号", "请求数", "占比"], rows: at.matters.map((m) => [m.anon, m.requests, pct(m.share)]), widths: [44, 12, 12] });
      parts.push({ name: "失败返还", header: ["成员", "日期", "返还（占每席额度）"], rows: at.refunds.map((f) => [f.name, dayOf(Date.parse(f.decided_at ?? f.received_at)), pct(f.share)]), widths: [20, 14, 20] });
    }
    if (format === "xlsx") return { type: XLSX_TYPE, filename: `statement-${x.no}.xlsx`, body: writeXlsx(parts) };
    return { type: "text/csv; charset=utf-8", filename: `statement-${x.no}.csv`, body: Buffer.from(csv(["分类", "1", "2", "3", "4", "5"], parts.flatMap((g) => [[g.name, ...g.header], ...g.rows.map((row) => [g.name, ...row])]))) };
  };
  const statementOf = (t: TenantRecord, id: string, withVoid: boolean): Statement => {
    const x = firmBilling.state(t).statements.find((y) => y.id === id && (withVoid || !y.void));
    if (!x) throw new CpError(404, "statement_unknown", "没有这份结算单");
    return x;
  };
  const deviceRow = (t: TenantRecord, d: DeviceRecord) => {
    const a = accountOfMember(t.tid, d.cert.memberId);
    const live = [...sessions.values()].some((x) => x.device_id === d.cert.deviceId && accounts.get(x.aid)?.tid === t.tid && sessionLive(x, now()));
    const flags: string[] = [];
    const since = dayOf(now() - 30 * DAY_MS);
    if (!d.revoked_at && (!d.client_seen_on || d.client_seen_on < since)) flags.push("stale");
    // 第 71 批（V45，B-6）：“版本过旧”与本所 · 电脑同一口径——低于云端设置的最低版本（原先比的是全平台见过的最新版本，且每台都全表扫一遍）
    if (!d.revoked_at && ((d.client_version && (d.client_version === "legacy" || (clients.min_version && cmpVer(d.client_version, clients.min_version) < 0))) || teamClientBelow(t, d))) flags.push("outdated");
    // suspended 的实际口径：账号闸开着且这台电脑没有有效登录（不看有没有请求）；控制台标“未登录（账号闸）”，中性色
    if (!d.revoked_at && t.accounts_required === true && !live) flags.push("suspended");
    // 没有账号的成员：设备编号与成员编号里含成员标识（可能是姓名拼音），只给证书指纹（复核 RA10B-05）
    // 第 71 批：state——signed_in 登录中 / signed_out 已退出登录（资料还在那台电脑上，可再登录）/ revoked 已移除
    const state = d.revoked_at ? "revoked" : live ? "signed_in" : "signed_out";
    // 第 71 批（第二轮，07）：成员姓名与系统（最近一次桌面登录上报的），界面用来显示“某某的 Mac”这类派生名
    const lastDesk = [...sessions.values()].filter((x) => x.device_id === d.cert.deviceId && x.kind === "desktop" && accounts.get(x.aid)?.tid === t.tid).sort((x, y) => y.last_seen_at.localeCompare(x.last_seen_at))[0];
    // 第 72 批（D-304）：issuer——firm_root（律所根签发，可接收团队共享事项）/ account_ca（账号签发钥直接登记，团队共享前待管理员确认）
    return { tid: t.tid, tenant_name: t.name ?? t.tid.replace(/^ten_/, ""), issuer: certIssuerOf(d.cert), share_pending: sharePending(t, d.cert.deviceId), device_id: a ? d.cert.deviceId : `fp:${certFingerprint(d.cert)}`, name: d.name ?? null, member_name: a?.name ?? null, platform: lastDesk?.client.platform ?? null, uid: a ? d.cert.memberId : null, aid: a?.aid ?? null, email: a?.email ?? null, role: d.cert.role, client_version: d.client_version ?? null, last_seen_on: d.client_seen_on ?? null, last_active_at: deviceLastActive(t.tid, d.cert.deviceId, null), registered_at: d.registered_at, revoked_at: d.revoked_at, session: live ? "active" : "none", state, flags };
  };
  const cmpVer = (x: string, y: string): number => {
    const px = x.split(/[.-]/).map((n) => Number(n) || 0);
    const py = y.split(/[.-]/).map((n) => Number(n) || 0);
    for (let i = 0; i < 3; i++) if ((px[i] ?? 0) !== (py[i] ?? 0)) return (px[i] ?? 0) - (py[i] ?? 0);
    return 0;
  };
  /** 第 72 批（契约 §8）：邮箱打码（首字符 + *** + 域名）。 */
  const maskEmail = (e: string | null): string | null => (e ? e.replace(/^(.)[^@]*(@.*)$/, "$1***$2") : null);
  /** 第 72 批（契约 §8）：人员行（一行 = 一个人：主账号 + 各工作空间）。 */
  const personRow = (pr: AccountRecord) => ({
    aid: pr.aid,
    name: pr.name,
    phone_masked: pr.phone?.masked ?? null,
    email_masked: maskEmail(pr.email),
    status: pr.status,
    // 第 76 批（C-1）：输错密码过多、暂时锁定（列表“状态”列与 ?state=locked 同一口径）
    locked: pr.status !== "disabled" && locked(pr, now()) > 0,
    created_at: pr.created_at,
    last_login_at: pr.last_login_at,
    workspaces: workspacesOf(pr).map((x) => {
      const t = tenants.get(x.tid);
      const s0 = t?.seatsByUser.get(uidOfAccount(x));
      // 第 72 批（控制台 W-5）：带停用来源，列表上分得清“已移出团队 / 团队停用”（team）与“平台停用”（platform）
      return { aid: x.aid, tid: x.tid, kind: t ? kindOf(t) : ("team" as const), name: t?.name ?? x.tid.slice(4), role: x.role, status: x.status, ...(x.disabled_by ? { disabled_by: x.disabled_by } : {}), ...(x.disabled_kind ? { disabled_kind: x.disabled_kind } : {}), seat: !!s0 && !s0.revoked_at };
    }),
  });
  const accountRow = (a: AccountRecord) => {
    const t = tenants.get(a.tid);
    let usedRatio: number | null = null;
    if (t) {
      const { q, ctx } = qOf(t);
      const ml = memberLimitOf(ctx, uidOfAccount(a), q);
      usedRatio = ratio(usedOf(q, ctx, uidOfAccount(a)), ml.limit ?? seatUnits(ctx));
    }
    return {
      aid: a.aid,
      // 第 72 批（契约 §8）：关联账号显示这个人（主账号）的邮箱与手机号；person = 主账号 aid（主账号自身为自己）
      email: emailOf(a),
      person: primaryOf(a).aid,
      kind: t ? kindOf(t) : null,
      disabled_by: a.disabled_by ?? null,
      disabled_kind: a.disabled_kind ?? null,
      name: a.name,
      status: a.status,
      disabled_reason: a.disabled_reason,
      tid: a.tid,
      tenant_name: t?.name ?? a.tid.replace(/^ten_/, ""),
      role: a.role,
      member_slug: a.member_slug,
      created_at: a.created_at,
      created_via: a.created_via,
      new_device_confirm: !!a.new_device_confirm,
      // 第 62 批：手机号只给打码；凭哪个注册邀请码注册
      phone: phoneOfPerson(a)?.masked ?? null,
      invite_id: a.invite_id ?? null,
      last_login_at: a.last_login_at,
      has_password: primaryOf(a).pw !== null,
      mfa_enrolled: !!primaryOf(a).second_factor,
      devices: accountDevices(a).filter((d) => !d.revoked_at).length,
      // 第 71 批（V45）：登录中的电脑（有有效会话、未移除）——电脑数上限按这个口径计
      devices_signed_in: ((live) => accountDevices(a).filter((d) => !d.revoked_at && live.has(d.cert.deviceId)).length)(new Set(liveSessionsOf(a.aid).map((x) => x.device_id).filter(Boolean))),
      device_limit: deviceLimitOf(a),
      // 第 71 批（B-2）：单设值与来源——控制台预填单设值，不再把生效值当单设值写回
      device_limit_custom: a.device_limit ?? null,
      device_limit_source: a.device_limit !== null && a.device_limit !== undefined ? "account" : t && planFor(t).device_limit ? "plan" : "default",
      sessions_active: liveSessionsOf(a.aid).length,
      quota_limit: a.quota_limit,
      used_ratio: usedRatio,
      locked: locked(a, now()) > 0,
      // 第 74 批（D-316 / D-313，控制台）：交接计数（只有两个数与上报时刻，不含事项信息）与离开团队的时刻（签名离开名单里记的）
      handover: a.handover && typeof a.handover.reported_at === "string" ? { sole_owner_matters: a.handover.sole_owner_matters, controller_matters: a.handover.controller_matters, reported_at: a.handover.reported_at } : null,
      departed_at: t?.departed?.[uidOfAccount(a)]?.at ?? null,
      locked_s: locked(a, now()),
      // 第四轮（05）：待律所管理员批准的新电脑台数；是否占席（个人客户不讲席位，给 null）
      devices_pending: t ? [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade" && j.member_slug === a.member_slug).length : 0,
      seat_used: t && !personalOf(t) ? ((s) => !!s && !s.revoked_at)(t.seatsByUser.get(uidOfAccount(a))) : null,
    };
  };
  const accountUsage = (a: AccountRecord) => {
    const t = tenantOf(a.tid);
    const { q, ctx } = qOf(t);
    const unit = ctx.plan.quota_unit;
    const uid = uidOfAccount(a);
    const agg = book.member(t.tid, uid, q.period_from, q.period_to);
    const ml = memberLimitOf(ctx, uid, q);
    const denom = ml.limit ?? seatUnits(ctx);
    const used = usedIn(unit, agg);
    const from = dayOf(now() - 29 * DAY_MS);
    const daily = [...book.daily(null, from, dayOf(now()))].length ? lastDays(30).map((day) => ({ day, used: unitOut(unit, usedIn(unit, book.member(t.tid, uid, day, day))), requests: book.member(t.tid, uid, day, day).requests })) : [];
    const models = [...book.group("member", t.tid, q.period_from, q.period_to)].length ? memberModels(t.tid, uid, q.period_from, q.period_to, unit) : [];
    const pb = periodBounds(ctx.plan.period, now());
    return { unit, period: { kind: ctx.plan.period, key: pb.key, start: pb.start, resets_at: pb.resets_at }, used: unitOut(unit, used), total: unitOut(unit, denom), used_ratio: ratio(used, denom), denominator: ml.limit !== null ? ml.source : "seat_quota", enforced: ml.limit !== null, requests: agg.requests, tokens: agg.tokens_in + agg.tokens_out, value_cny: agg.requests && agg.unpriced && !agg.value_micro ? null : cny(agg.value_micro), by_model: models, daily };
  };
  const lastDays = (n: number): string[] => Array.from({ length: n }, (_, i) => dayOf(now() - (n - 1 - i) * DAY_MS));
  /** 成员按模型（账本没有“成员 × 模型”的聚合：从已载入行现算）。 */
  const memberModels = (tid: string, uid: string, from: string, to: string, unit: "tokens" | "cny") => {
    const m = new Map<string, Agg>();
    for (const r of book.query({ tid, from, to, limit: 200 }).rows) {
      if (r.uid !== uid) continue;
      const k = r.alias ?? "";
      addAgg(m.get(k) ?? (m.set(k, emptyAgg()), m.get(k)!), { requests: 1, tokens_in: r.usage?.input ?? 0, tokens_cached: r.usage?.cached ?? 0, tokens_out: r.usage?.output ?? 0, value_micro: r.value_micro ?? 0, cost_micro: r.cost_micro ?? 0, errors: 0, estimated: 0, unpriced: 0, uncosted: 0 });
    }
    return [...m].map(([alias, a]) => ({ alias, used: unitOut(unit, usedIn(unit, a)), requests: a.requests }));
  };
  const tenantUsage = (t: TenantRecord) => {
    const { q, ctx } = qOf(t);
    const unit = ctx.plan.quota_unit;
    const tot = totalsOf(q, ctx);
    const used = usedOf(q, ctx);
    const view = quotaView(q, ctx, { detail: true, uid: null, sid: null, memberName: () => null });
    const byMember = [...book.group("member", t.tid, q.period_from, q.period_to)].map(([k, a]) => {
      const uid = k.split("\u0000")[1] || null;
      const acc = uid ? accountOfMember(t.tid, uid) : undefined;
      const u = usedIn(unit, a);
      const ml = uid ? memberLimitOf(ctx, uid, q) : { limit: null };
      return { aid: acc?.aid ?? null, uid, email: acc ? emailOf(acc) : null, name: acc?.name ?? null, used: unitOut(unit, u), used_ratio_of_firm: ratio(u, tot.total), own_ratio: ratio(u, ml.limit ?? seatUnits(ctx)), requests: a.requests };
    }).sort((x, y) => y.used_ratio_of_firm - x.used_ratio_of_firm);
    return {
      unit,
      period: view.period,
      used: unitOut(unit, used),
      total: unitOut(unit, tot.total),
      used_ratio: ratio(used, tot.total),
      burst: view.burst,
      history: view.history,
      daily: lastDays(30).map((day) => {
        const a = book.tenant(t.tid, day, day);
        return { day, used: unitOut(unit, usedIn(unit, a)), requests: a.requests };
      }),
      by_model: view.models,
      by_account: byMember,
      boosts: q.boosts,
      cap_set_at: q.cap_set_at,
      cap_set_by: q.cap_set_by === null ? null : issuerKind(q.cap_set_by),
      unreconciled_leases: Object.values(q.leases).filter((l) => l.unreconciled).length,
      open_leases: Object.values(q.leases).filter((l) => !l.closed_at).length,
    };
  };
  const alertView = (x: AlertRecord) => ({ ...x, tenant_name: x.tid ? (tenants.get(x.tid)?.name ?? x.tid.replace(/^ten_/, "")) : null, email: x.aid && accounts.get(x.aid) ? emailOf(accounts.get(x.aid)!) : null });
  /** 账本行的计费说明（用量明细与 CSV 显示）。 */
  const billingNote = (r: UsageRow): string =>
    r.reconcile === "pending" ? (r.partial ? "服务出错，用量按估算（不计费，成本待对账）" : "上游未给出用量，按估算（不计费，待对账）") : r.partial ? "服务出错（已产生成本，不计费）" : r.backfill ? "历史补录" : r.usage && r.value_micro === null ? "价目生效前（未定价）" : r.retry_of ? "重试" : "";
  /** 按现行价目重算一行（只给“价目生效前”的行做只读估算；不写回账本）。 */
  const repriceNow = (r: UsageRow): { value_micro: number | null; cost_micro: number | null } => {
    const u = r.usage ?? r.est_usage ?? r.partial_usage;
    if (!u) return { value_micro: null, cost_micro: null };
    return moneyOf(resolvePrice(currentPrices(routing), routing, r.alias, r.upstream_model)?.rates, billedOf(u));
  };
  const usageRowView = (r: UsageRow) => {
    const est = r.usage && r.value_micro === null ? repriceNow(r) : null;
    return {
      ...r,
      billing_note: billingNote(r),
      tenant_name: tenants.get(r.tid)?.name ?? r.tid.replace(/^ten_/, ""),
      email: r.aid ? (accounts.get(r.aid) ? emailOf(accounts.get(r.aid)!) : null) : null,
      value_cny: r.value_micro === null ? null : cny(r.value_micro),
      cost_cny: r.cost_micro === null ? null : cny(r.cost_micro),
      // 第 62 批：待对账行的估算金额；价目生效前的行按现行价的只读估算（都不计入合计）
      est_value_cny: typeof r.est_value_micro === "number" ? cny(r.est_value_micro) : null,
      est_cost_cny: typeof r.est_cost_micro === "number" ? cny(r.est_cost_micro) : null,
      unpriced_est_value_cny: est && est.value_micro !== null ? cny(est.value_micro) : null,
      unpriced_est_cost_cny: est && est.cost_micro !== null ? cny(est.cost_micro) : null,
    };
  };
  const dayParam = (qs: URLSearchParams, k: string, dflt: string): string => {
    const v = qs.get(k);
    if (v === null || v === "") return dflt;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new CpError(400, "date_invalid", `${k} 须为 YYYY-MM-DD`);
    return v;
  };
  const usageQuery = (qs: URLSearchParams, limitMax: number) => {
    const lim = Number(qs.get("limit") ?? "50");
    return {
      from: dayParam(qs, "from", dayOf(now() - 29 * DAY_MS)),
      to: dayParam(qs, "to", dayOf(now())),
      ...(qs.get("tid") ? { tid: qs.get("tid")! } : {}),
      ...(qs.get("aid") ? { aid: qs.get("aid")! } : {}),
      ...(qs.get("alias") ? { alias: qs.get("alias")! } : {}),
      ...(qs.get("outcome") ? { outcome: qs.get("outcome")! } : {}),
      ...(qs.get("request_id") ? { request_id: qs.get("request_id")! } : {}),
      ...(qs.get("cursor") ? { cursor: qs.get("cursor")! } : {}),
      limit: Number.isSafeInteger(lim) && lim >= 1 ? Math.min(lim, limitMax) : 50,
    };
  };
  const csvCell = (v: unknown) => {
    const t = v === null || v === undefined ? "" : String(v);
    // 防 CSV 公式注入：以 = + - @ 开头的加单引号
    const safe = /^[=+\-@]/.test(t) ? `'${t}` : t;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const csv = (header: string[], rows: unknown[][]) => `﻿${[header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
  /** CSV 应答（运营接口里唯一不回 JSON 的）：路由返回这个形状，由 opsRoute 原样发出。 */
  type CsvOut = { __csv: string; filename: string };
  const planView = (p: PlanSpec) => ({ ...p, seat_quota_display: p.quota_unit === "tokens" ? `${p.seat_quota} tokens` : `¥${p.seat_quota}` });
  /** 通过鉴权的平台人员（operator = 人员编号 stf_…，进律所可见的运营审计流水与内部访问审计）。 */
  type StaffWho = { operator: string; email: string; perms: CpPermission[]; sid: string };
  type OpsSpec = {
    /** null = 任何已登录的平台人员都可以（如角色表）。 */
    perm: CpPermission | null;
    /** 危险操作：要求本会话 10 分钟内复核过（缺省按权限判定：DANGER_PERMISSIONS 的写操作）。 */
    danger?: boolean;
    action: string;
    /** 租户与目标编号（内部访问审计用；开通时租户编号在请求体里）。 */
    tid: (b: Record<string, unknown>) => string | null;
    target: (b: Record<string, unknown>) => string | null;
    run: (b: Record<string, unknown>, who: StaffWho) => unknown;
  };
  /** 账号写操作的律所审计（律所可见流水：执行者 = 运营编号，目标 = 账号编号，不记邮箱）。 */
  const accountAudit = (a: AccountRecord, action: string, who: StaffWho) => audit({ tid: a.tid, actor: { kind: "ops", id: who.operator }, action, target: a.aid, result: "ok" });
  const accountOf = (aid: string): AccountRecord => {
    const a = accounts.get(aid);
    if (!a) throw new CpError(404, "account_unknown", "没有这个账号");
    return a;
  };
  // ─── V55 G1a：上游变更双人复核——改模型服务（地址、密钥、参数）与模型目录，另一位有路由权限的人批准才生效；生效即告示全部团队的管理员 ───
  const routeTarget = (r: RoutingState, kind: RouteChange["kind"], id: string): Record<string, unknown> | null => ((kind === "provider" ? r.providers.find((x) => x.id === id) : r.models.find((x) => x.alias === id)) as unknown as Record<string, unknown> | undefined) ?? null;
  const routeBase = (r: RoutingState, kind: RouteChange["kind"], id: string): string => {
    const x = routeTarget(r, kind, id);
    if (!x) return "none";
    // 探测时刻、更新人之类与配置无关的字段不算变化
    const { probe_requested_at: _p, updated_at: _u, updated_by: _b, created_at: _c, ...rest } = x;
    return sha256Hex(JSON.stringify(rest));
  };
  const applyRoute = (r: RoutingState, c: Pick<RouteChange, "kind" | "op" | "target">, b: Record<string, unknown>, by: string): boolean => {
    if (c.kind === "provider") return c.op === "upsert" ? upsertProvider(r, c.target, b, now(), by, routingKeyId) : (deleteProvider(r, c.target, now(), by), false);
    return c.op === "upsert" ? upsertModel(r, c.target, b, now(), by) : (deleteModel(r, c.target, now(), by), false);
  };
  /** 变了什么（给人看的类别；不含地址与密钥）。 */
  const routeWhat = (kind: RouteChange["kind"], op: RouteChange["op"], x: Record<string, unknown> | null, y: Record<string, unknown> | null): string[] => {
    if (op === "delete") return ["删除"];
    if (!x) return ["新增"];
    const ne = (k: string): boolean => JSON.stringify(x[k] ?? null) !== JSON.stringify(y?.[k] ?? null);
    const out: string[] = [];
    if (kind === "provider") {
      if (ne("base_url")) out.push("服务地址");
      if (ne("key_sealed") || ne("use_local_key")) out.push("密钥");
      if (ne("vendor")) out.push("厂商");
    } else {
      if (ne("targets")) out.push("使用的模型服务与型号");
      if (ne("allow_cross_vendor")) out.push("跨厂商切换");
      if (ne("is_default")) out.push("是否缺省");
    }
    if (ne("enabled")) out.push(y?.enabled ? "启用" : "停用");
    if (ne("label")) out.push("名称");
    return out.length ? out : ["其他参数"];
  };
  const announceUpstream = (kind: RouteChange["kind"], label: string, what: string[]): void => {
    for (const t of tenants.values()) {
      if (kindOf(t) !== "team") continue;
      gov.notify(t, gov.withRole(t, "admin"), { kind: "upstream_changed", level: "info", title: "模型服务有变更", text: `${kind === "provider" ? "模型服务商" : "模型"}“${label}”：${what.join("、")}。本所的数据仍只发往中软网关，再由网关发往已登记的模型服务。有疑问请联系中软客服。` });
    }
  };
  const staffLabel = (aid: string | null): string | null => (aid ? (staff.get(aid)?.name ?? aid) : null);
  const routeChangeView = (c: RouteChange) => {
    const { body, base: _base, ...rest } = c;
    // 给复核人看的具体内容：密钥只有尾号，密文不回
    const shown = body ? Object.fromEntries(Object.entries(body).map(([k, v]) => (k === "key_sealed" ? [k, v === null ? null : "（已加密）"] : [k, v]))) : null;
    const cur = c.status === "pending" ? routeTarget(routing, c.kind, c.target) : null;
    const before = cur ? Object.fromEntries(Object.keys(shown ?? {}).map((k) => [k, k === "key_sealed" ? (cur[k] ? `（已加密，尾号 ${String(cur.key_hint ?? "")}）` : null) : (cur[k] ?? null)])) : null;
    return { ...rest, proposed_by_name: staffLabel(c.proposed_by), decided_by_name: staffLabel(c.decided_by), before, after: shown };
  };
  const submitRouteChange = (kind: RouteChange["kind"], op: RouteChange["op"], target: string, b: Record<string, unknown>, who: StaffWho): unknown => {
    // 先在副本上做一遍：不合格的当场退回，不进待复核
    const probe = structuredClone(routing);
    const before = structuredClone(routeTarget(routing, kind, target));
    const created = applyRoute(probe, { kind, op, target }, b, who.operator);
    const after = routeTarget(probe, kind, target);
    const label = String((after ?? before)?.label ?? target);
    const what = routeWhat(kind, op, before, after);
    // 只停用（事故时要能马上停）：不等复核，照样告示
    const stopOnly = op === "upsert" && what.length === 1 && what[0] === "停用";
    if (upstreamReview === "off" || stopOnly) {
      applyRoute(routing, { kind, op, target }, b, who.operator);
      announceUpstream(kind, label, what);
      return { ok: true, created, routing: routingView(routing, routingKeyId) };
    }
    if (routeChanges.some((c) => c.status === "pending" && c.kind === kind && c.target === target)) throw new CpError(409, "change_pending", "这一项已有一份变更在等复核：请先处理或撤回");
    const c: RouteChange = { id: newId("rch"), kind, op, target, label, what, body: b, base: routeBase(routing, kind, target), proposed_by: who.operator, proposed_at: iso(), expires_at: iso(now() + 7 * DAY_MS), status: "pending", decided_by: null, decided_at: null };
    routeChanges.unshift(c);
    routeChanges.length = Math.min(routeChanges.length, 200);
    return { __status: 202, ok: true, pending: true, change: routeChangeView(c), routing: routingView(routing, routingKeyId) };
  };
  const decideRouteChange = (id: string, act: "approve" | "reject" | "withdraw", who: StaffWho): unknown => {
    const c = routeChanges.find((x) => x.id === id);
    if (!c) throw new CpError(404, "change_unknown", "没有这份变更");
    if (c.status !== "pending" || Date.parse(c.expires_at) <= now()) throw new CpError(409, "change_closed", "这份变更已经处理过或已过期");
    if (act === "withdraw" ? c.proposed_by !== who.operator : c.proposed_by === who.operator) throw new CpError(403, act === "withdraw" ? "change_not_yours" : "change_self_review", act === "withdraw" ? "只有提交人可以撤回" : "不能复核自己提交的变更：请另一位有路由权限的人处理");
    if (act === "approve") {
      if (routeBase(routing, c.kind, c.target) !== c.base) throw new CpError(409, "change_stale", "提交之后这一项又变过：请撤回后按现在的内容重新提交");
      applyRoute(routing, c, c.body ?? {}, c.proposed_by);
      announceUpstream(c.kind, c.label, c.what);
    }
    Object.assign(c, { status: act === "approve" ? "applied" : act === "reject" ? "rejected" : "withdrawn", decided_by: who.operator, decided_at: iso(), body: null });
    return { ok: true, change: routeChangeView(c), routing: routingView(routing, routingKeyId) };
  };

  /** 运营路由只按方法与路径确定（先鉴权、后解析请求体；复核 RA10B-21）；GET 可带查询串。 */
  const opsSpec = (method: string, p: string, qs: URLSearchParams): OpsSpec | null => {
    const none = () => null;
    const read = (action: string, run: () => unknown, perm: CpPermission = "tenant.read"): OpsSpec => ({ perm, action, tid: none, target: none, run });
    // ─── 平台人员与角色（第 46 批，契约 §3.4）：人员管理要 staff.manage，写操作要求复核 ───
    if (method === "GET" && p === "/v1/ops/roles") return { perm: null, action: "roles.read", tid: none, target: none, run: () => ({ roles: rolesView() }) };
    if (method === "GET" && p === "/v1/ops/staff") return read("staff.list", () => ({ staff: [...staff.values()].sort((x, y) => x.created_at.localeCompare(y.created_at)).map(staffRow) }), "staff.manage");
    if (method === "POST" && p === "/v1/ops/staff")
      return {
        perm: "staff.manage",
        action: "staff.create",
        tid: none,
        target: none,
        run: (b, who) => {
          const email = normalizeEmail(b.email);
          if (!email) throw new CpError(400, "email_invalid", "邮箱格式不对");
          if (emailTaken(email)) throw new CpError(409, "email_taken", "这个邮箱已有账号（律师账号或平台人员）");
          if (!validName(b.name)) throw new CpError(400, "name_invalid", "姓名须为 1–40 个字符");
          const prob = rolesProblem(b.roles);
          if (prob) throw new CpError(400, "roles_invalid", `角色${prob}`);
          const x = newStaffRecord({ email, name: String(b.name), roles: b.roles as PlatformRole[], by: who.operator });
          const c = issueAccountCode(x, "setup", 24 * 3600_000, who.operator);
          return { ok: true, staff: staffRow(x), setup_code: formatOneTimeCode(c.code), expires_at: c.expires_at };
        },
      };
    const sm = /^\/v1\/ops\/staff\/(stf_[A-Za-z0-9_-]{16})\/(roles|disable|enable|reset|reset-mfa)$/.exec(p);
    if (method === "POST" && sm) {
      const aid = sm[1]!;
      const act = sm[2]!;
      const ws = (run: (x: StaffRecord, b: Record<string, unknown>, who: StaffWho) => unknown): OpsSpec => ({ perm: "staff.manage", action: `staff.${act}`, tid: none, target: () => aid, run: (b, who) => run(staffOf(aid), b, who) });
      if (act === "roles")
        return ws((x, b, who) => {
          const prob = rolesProblem(b.roles);
          if (prob) throw new CpError(400, "roles_invalid", `角色${prob}`);
          const next = b.roles as PlatformRole[];
          if (x.aid === who.operator && !next.includes("sysadmin") && x.roles.includes("sysadmin")) throw new CpError(409, "cannot_demote_self", "不能去掉自己的系统管理员角色：请另一位系统管理员操作");
          if (x.status === "active" && x.roles.includes("sysadmin") && !next.includes("sysadmin") && activeSysadmins(x.aid).length === 0) throw new CpError(409, "last_sysadmin", "至少要保留一名有效的系统管理员");
          x.roles = [...next];
          return { ok: true, staff: staffRow(x) };
        });
      if (act === "disable")
        return ws((x, b, who) => {
          if (x.aid === who.operator) throw new CpError(409, "cannot_disable_self", "不能停用自己");
          if (b.reason !== undefined && (typeof b.reason !== "string" || b.reason.length > 100)) throw new CpError(400, "reason_invalid", "原因至多 100 个字符");
          if (x.status === "active" && x.roles.includes("sysadmin") && activeSysadmins(x.aid).length === 0) throw new CpError(409, "last_sysadmin", "至少要保留一名有效的系统管理员");
          x.status = "disabled";
          x.disabled_reason = typeof b.reason === "string" ? b.reason : null;
          const n = revokeSessions((y) => y.aid === x.aid, "staff_disabled");
          return { ok: true, sessions_revoked: n, staff: staffRow(x) };
        });
      if (act === "enable")
        return ws((x) => {
          x.status = "active";
          x.disabled_reason = null;
          x.failed = { count: 0, first_at: null, locked_until: null };
          return { ok: true, staff: staffRow(x) };
        });
      // V55 G0①：手机丢了、恢复码也没了——由另一位有人员管理权限的人重置；重置后他要重新输入密码并重新绑定
      if (act === "reset-mfa")
        return ws((x, _b, who) => {
          if (x.aid === who.operator) throw new CpError(409, "cannot_reset_self", "不能重置自己的两步验证：请另一位系统管理员操作（还有恢复码的，用恢复码登录后在“我的 → 安全”换手机）");
          if (!x.second_factor && !x.second_factor_pending) throw new CpError(409, "mfa_not_enrolled", "他还没有绑定两步验证");
          x.second_factor = null;
          x.second_factor_pending = null;
          const n = revokeSessions((y) => y.aid === x.aid, "mfa_reset");
          addAlert({ kind: "anomaly", level: "warn", tid: null, aid: null, provider: null, pct: null, message: `${x.name}（${x.email}）的两步验证已由${staff.get(who.operator)?.name ?? who.operator}重置，下次登录要重新绑定；不是本人要求的请立即停用这个账号` });
          return { ok: true, sessions_revoked: n, staff: staffRow(x) };
        });
      return ws((x, b, who) => {
        if (x.aid === who.operator) throw new CpError(409, "cannot_reset_self", "不能重置自己：请另一位系统管理员操作（自己改密码在“我的 → 安全”）");
        x.failed = { count: 0, first_at: null, locked_until: null };
        const n = revokeSessions((y) => y.aid === x.aid, "staff_reset");
        const c = issueAccountCode(x, x.pw ? "reset" : "setup", 24 * 3600_000, who.operator);
        return { ok: true, setup_code: formatOneTimeCode(c.code), expires_at: c.expires_at, sessions_revoked: n, staff: staffRow(x) };
      });
    }
    // ─── 总览 ───
    if (method === "GET" && p === "/v1/ops/overview")
      return { ...read("overview.read", () => null), run: (_b, who) => overviewFor(who, qs) };
    return opsSpecRest(method, p, qs);
  };
  /**
   * 总览按权限裁剪（第 46 批复核）：总览只要求 tenant.read，开通专员、客服也看得到——金额（用量价值、成本、应收、毛利）只给有 billing.read 的，
   * 请求与 token 只给有 usage.read 的；裁掉的字段整块不给（hidden 写明），控制台按 hidden 不画对应卡片，不显示成 0 或“未定价”。
   */
  const overviewFor = (who: StaffWho, qs: URLSearchParams) => {
    const o = overviewAll(qs) as Record<string, unknown> & { totals: Record<string, unknown>; daily: Record<string, unknown>[]; by_model: Record<string, unknown>[] };
    const hidden: string[] = [];
    if (!who.perms.includes("billing.read")) {
      hidden.push("billing");
      for (const k of ["value_cny", "cost_cny", "revenue_cny", "margin_cny", "unpriced_rows", "est_value_cny", "est_cost_cny"]) delete o.totals[k];
      for (const d of o.daily) for (const k of ["value_cny", "cost_cny"]) delete d[k];
      for (const m of o.by_model) delete m.value_cny;
    }
    if (!who.perms.includes("usage.read")) {
      hidden.push("usage");
      for (const k of ["requests", "tokens_in", "tokens_cached", "tokens_out", "errors", "estimated_rows", "tokens_cache_write", "pending_reconcile"]) delete o.totals[k];
      o.daily = [];
      o.by_model = [];
    }
    return { ...o, hidden };
  };
  const overviewAll = (qs: URLSearchParams) => {
    const days = Math.min(90, Math.max(7, Number(qs.get("days") ?? "30") || 30));
    const from = dayOf(now() - (days - 1) * DAY_MS);
    const to = dayOf(now());
    const b = periodBounds("month", now());
    const tot = book.daily(null, b.fromDay, b.toDay);
    const sum = emptyAgg();
    for (const a of tot.values()) addAgg(sum, a);
    const revenue = [...tenants.values()].map((t) => billRow(t, b.key).revenue_cny).reduce<number | null>((s2, v) => (v === null ? s2 : (s2 ?? 0) + v), null);
    const daily = book.daily(null, from, to);
    const allAcc = [...accounts.values()];
    const allDev = [...tenants.values()].flatMap((t) => [...t.devices.values()].filter((d) => !d.revoked_at).map((d) => deviceRow(t, d)));
    const since7 = iso(now() - 7 * DAY_MS);
    const byModel = new Map<string, Agg>();
    for (const t of tenants.values()) for (const [alias, a] of book.group("model", t.tid, b.fromDay, b.toDay)) addAgg(byModel.get(alias) ?? (byModel.set(alias, emptyAgg()), byModel.get(alias)!), a);
    const allTok = [...byModel.values()].reduce((s2, a) => s2 + a.tokens_in + a.tokens_out, 0);
    // 第 75 批（V49，A3 §1.2、§4.2）：“7 日活跃身份”原来是 7 天内登录过、“电脑 7 日活跃”是客户端进程在跑——都不是使用。
    // accounts.active_7d 改为近 7 日有效使用的人数（= WAU，按人；键名不变，见契约变更）；devices.active_7d 语义不变（在线），另标口径
    const activity0 = activityOverview();
    const snap0 = actSnap();
    const peopleLive = [...snap0.persons.values()].filter((p) => !p.usage.internal);
    return {
      generated_at: iso(),
      activity: activity0,
      period: { kind: "month", key: b.key, start: b.start, resets_at: b.resets_at },
      // 有用量却全部未定价：显示“未定价”（null），不显示 0
      totals: { requests: sum.requests, tokens_in: sum.tokens_in, tokens_cached: sum.tokens_cached, tokens_out: sum.tokens_out, value_cny: sum.unpriced && !sum.value_micro ? null : cny(sum.value_micro), cost_cny: sum.uncosted && !sum.cost_micro ? null : cny(sum.cost_micro), revenue_cny: revenue, margin_cny: revenue === null || (sum.uncosted && !sum.cost_micro) ? null : Math.round((revenue - cny(sum.cost_micro)) * 100) / 100, errors: sum.errors, estimated_rows: sum.estimated, unpriced_rows: sum.unpriced, tokens_cache_write: sum.tokens_cache_write ?? 0, pending_reconcile: sum.pending ?? 0, est_value_cny: cny(sum.est_value_micro ?? 0), est_cost_cny: cny(sum.est_cost_micro ?? 0) },
      accounts: { total: allAcc.length, active_7d: activity0.wau.value, active_7d_basis: "effective_use", never_used: activity0.people.never_used, logged_in_7d: allAcc.filter((a) => a.last_login_at && a.last_login_at >= since7).length, new_7d: allAcc.filter((a) => a.created_at >= since7).length, disabled: allAcc.filter((a) => a.status === "disabled").length },
      tenants: { total: tenants.size, active: [...tenants.values()].filter((t) => tenantStatus(t) === "active").length, pending: [...tenants.values()].filter((t) => tenantStatus(t) === "pending").length, expiring_30d: [...tenants.values()].filter((t) => Date.parse(t.subscription_until) > now() && Date.parse(t.subscription_until) < now() + 30 * DAY_MS).length },
      devices: { total: allDev.length, active_7d: allDev.filter((d) => d.last_seen_on && d.last_seen_on >= dayOf(now() - 7 * DAY_MS)).length, active_7d_basis: "online", flagged: allDev.filter((d) => d.flags.length > 0).length },
      daily: lastDays(days).map((day) => {
        const a = daily.get(day) ?? emptyAgg();
        // 第 75 批：active_people = 那天有效使用的人数（DAU，按人、不含内部客户），与用量同一时间轴
        return { day, requests: a.requests, tokens: a.tokens_in + a.tokens_out, value_cny: cny(a.value_micro), cost_cny: cny(a.cost_micro), errors: a.errors, active_people: dayKnown(dayNum(day), snap0.ledgerSince) ? peopleLive.filter((p) => p.days.has(dayNum(day))).length : null };
      }),
      by_model: [...byModel].map(([alias, a]) => ({ alias, label: modelLabel(alias), requests: a.requests, tokens: a.tokens_in + a.tokens_out, value_cny: cny(a.value_micro), share: ratio(a.tokens_in + a.tokens_out, allTok) })).sort((x, y) => y.tokens - x.tokens),
      attention: alerts.filter((x) => !x.acked_at).slice(0, 20).map(alertView),
      routing: { version: routing.version, providers: routing.providers.map((x) => { const h = routingView(routing, routingKeyId).providers.find((y) => y.id === x.id)?.health; return { id: x.id, label: x.label, enabled: x.enabled, state: x.enabled ? (h?.state ?? "unknown") : "disabled", latency_ms: h?.latency_ms ?? null, updated_at: h?.updated_at ?? null }; }) },
    };
  };
  // ─── 第 62 批：注册管理（注册策略、短信通道、注册邀请码；契约 docs/contract-b62-registration.md） ───
  /** 管理操作记一条注册管理记录（控制台“操作记录”看；内部访问审计照常另记一条）。 */
  const regNote = (who: StaffWho, action: string, target: string | null, detail: Record<string, string | number | boolean | null> | null = null) => reg.note({ at: iso(), actor: who.operator, action, target, detail });
  const policyView = () => {
    const set = catalog.settings;
    return { registration: set.registration, phone_required: set.phone_required === true, trial_plan: set.trial_plan, trial_days: set.trial_days, trial_seats: set.trial_seats, default_device_limit: set.default_device_limit };
  };
  const inviteRow = (c: InviteCode, reveal: boolean) => inviteView(c, reg.batches.get(c.batch_id), now(), inviteCodeText(c, sealKey), reveal);
  const inviteUses = (c: InviteCode) =>
    c.uses.map((u) => {
      const a = accounts.get(u.aid);
      return { at: u.at, aid: u.aid, email: a ? emailOf(a) : null, name: a?.name ?? null, phone: a?.phone?.masked ?? null, tid: u.tid, tenant_name: tenants.get(u.tid)?.name ?? u.tid.replace(/^ten_/, "") };
    });
  /** 邀请码筛选：batch_id、status（available / exhausted / expired / disabled）、q（完整的码精确查；否则按批次名、码末 4 位、使用人邮箱或手机号）。 */
  const inviteQuery = (qs: URLSearchParams): InviteCode[] => {
    const t0 = now();
    const bid = qs.get("batch_id");
    const status = qs.get("status");
    if (status && !(INVITE_STATUSES as readonly string[]).includes(status)) throw new CpError(400, "status_invalid", "status 须为 available、exhausted、expired 或 disabled");
    const q = (qs.get("q") ?? "").trim();
    let list = [...reg.invites.values()].sort((x, y) => y.created_at.localeCompare(x.created_at) || x.id.localeCompare(y.id));
    if (bid) list = list.filter((c) => c.batch_id === bid);
    if (status) list = list.filter((c) => inviteStatus(c, t0) === (status as InviteStatus));
    if (q) {
      const exact = normalizeInviteCode(q);
      const hit = exact ? reg.inviteByCode(codePepper, exact) : undefined;
      if (hit) return list.filter((c) => c.id === hit.id);
      const ql = q.toLowerCase();
      const qPhone = normalizePhone(q);
      const qPhoneMac = qPhone ? phoneMacOf(qPhone) : null;
      const tail = /^[0-9A-Za-z]{4}$/.test(q) ? q.toUpperCase().replace(/[IL]/g, "1").replace(/O/g, "0") : null;
      list = list.filter((c) => {
        if ((reg.batches.get(c.batch_id)?.name ?? "").toLowerCase().includes(ql)) return true;
        if (tail && inviteCodeText(c, sealKey)?.endsWith(tail)) return true;
        return c.uses.some((u) => {
          const a = accounts.get(u.aid);
          return !!a && ((emailOf(a) ?? "").includes(ql) || (qPhoneMac !== null && a.phone?.mac === qPhoneMac));
        });
      });
    }
    return list;
  };
  const opsSpecRegistration = (method: string, p: string, qs: URLSearchParams): OpsSpec | null => {
    const none = () => null;
    const read = (action: string, run: (who: StaffWho) => unknown, perm: CpPermission = "registration.read"): OpsSpec => ({ perm, action, tid: none, target: none, run: (_b, who) => run(who) });
    if (method === "GET" && p === "/v1/ops/registration")
      return read("registration.read", () => {
        const t0 = now();
        const counts: Record<InviteStatus, number> = { available: 0, exhausted: 0, expired: 0, disabled: 0 };
        for (const c of reg.invites.values()) counts[inviteStatus(c, t0)] += 1;
        const v = smsView(sms, smsAllowDryRun);
        return { policy: policyView(), meta: registrationPolicy(), sms: { enabled: v.enabled, available: v.available, mode: v.mode, unavailable_reason: v.unavailable_reason, dry_run: v.dry_run, dry_run_blocked: v.dry_run_blocked, missing: v.missing, login_enabled: v.login_enabled, login_available: v.login_available }, invites: { total: reg.invites.size, batches: reg.batches.size, by_status: counts } };
      });
    // 注册策略：开放 / 仅凭码 / 关闭；是否必须验证手机号；试用规格（与 /v1/ops/settings 里的同一份设置）
    if (method === "PUT" && p === "/v1/ops/registration/policy")
      return {
        perm: "registration.manage",
        danger: true,
        action: "registration.policy_update",
        tid: none,
        target: (b) => `fields:${Object.keys(b).sort().join(",").slice(0, 200)}`,
        run: (b, who) => {
          const allowed = new Set(["registration", "phone_required", "trial_plan", "trial_days", "trial_seats", "default_device_limit"]);
          for (const k of Object.keys(b)) if (!allowed.has(k)) throw new CpError(400, "policy_invalid", `不认识的设置项：${k.slice(0, 40)}`);
          const prev = catalog.settings;
          const next = validateSettings(b, catalog.plans, prev);
          assertPhonePolicy(next, prev);
          const pv = prev as unknown as Record<string, unknown>;
          const nv = next as unknown as Record<string, unknown>;
          const changed = [...allowed].filter((k) => (k === "phone_required" ? (prev.phone_required === true) !== (next.phone_required === true) : pv[k] !== nv[k]));
          catalog.settings = next;
          if (changed.length) regNote(who, "registration.policy_update", null, { fields: changed.join(","), registration: next.registration, phone_required: next.phone_required === true });
          return { ok: true, policy: policyView(), meta: registrationPolicy() };
        },
      };
    // ─── 短信通道（系统设置：settings.manage；写操作要求复核） ───
    if (method === "GET" && p === "/v1/ops/registration/sms") return read("sms.settings_read", () => ({ sms: smsView(sms, smsAllowDryRun) }), "settings.manage");
    if (method === "PUT" && p === "/v1/ops/registration/sms")
      return {
        perm: "settings.manage",
        action: "sms.settings_update",
        tid: none,
        // 只记改了哪些字段（不记值；AppKey 更不记）
        target: (b) => `fields:${Object.keys(b).sort().join(",").slice(0, 200)}`,
        run: (b, who) => {
          const { next, changed } = validateSmsPatch(b, sms, { sealKey, allowDryRun: smsAllowDryRun, by: who.operator, at: iso() });
          if (catalog.settings.phone_required === true && !smsMode(next, smsAllowDryRun, "register").ok) throw new CpError(409, "sms_required_by_policy", "注册策略要求验证手机号，不能停用短信或清掉注册所需的配置：请先在注册策略里关闭“必须验证手机号”");
          sms = next;
          if (changed.length) regNote(who, "sms.settings_update", null, { fields: changed.join(","), enabled: next.enabled, login_enabled: next.login_enabled, dry_run: next.dry_run, app_key_hint: changed.includes("app_key") ? next.app_key_hint : null });
          return { ok: true, changed, sms: smsView(sms, smsAllowDryRun) };
        },
      };
    // 测试连接：查余额（不发短信）。要 settings.manage，不要求复核（只读，不花钱）
    if (method === "POST" && p === "/v1/ops/registration/sms/test-connection")
      return {
        perm: "settings.manage",
        danger: false,
        action: "sms.test_connection",
        tid: none,
        target: none,
        run: async (_b, who) => {
          const creds = smsCreds(sms, sealKey);
          if (!creds) throw smsFail("sms_not_configured");
          const r = await outsideLock(submailBalance(creds, smsOpts));
          regNote(who, "sms.test_connection", null, { result: r.ok ? "ok" : r.code, provider_code: r.ok ? null : r.provider_code });
          persistNow();
          if (!r.ok) throw new CpError(SMS_FAIL[r.code].status === 400 ? 502 : SMS_FAIL[r.code].status, r.code, SMS_FAIL[r.code].message, { provider_code: r.provider_code });
          return { ok: true, provider: "submail", balance: r.balance, transactional_balance: r.transactional_balance, checked_at: iso() };
        },
      };
    // 发送测试短信：按注册模板给指定手机号发一条（随机码，不能用来注册）；花钱，要求复核；同样受同号间隔与每日上限约束
    if (method === "POST" && p === "/v1/ops/registration/sms/test-send")
      return {
        perm: "settings.manage",
        danger: true,
        action: "sms.test_send",
        tid: none,
        target: (b) => {
          const ph = normalizePhone(b.phone);
          return ph ? maskPhone(ph) : null;
        },
        run: async (b, who) => {
          const phone = normalizePhone(b.phone);
          if (!phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
          // 不要求已启用（先配好、测通再启用）；要凭据、签名与注册模板齐全
          const miss = smsMissing(sms, "test");
          if (miss.length) throw new CpError(503, "sms_not_configured", `短信服务未配置齐：缺 ${miss.join("、")}`, { missing: miss });
          const creds = smsCreds(sms, sealKey);
          if (!creds) throw smsFail("sms_not_configured");
          const pm = phoneMacOf(phone);
          smsBudget(pm, null);
          const rec = issueSmsCode("test", pm, null);
          persistNow();
          const r = await outsideLock(submailSendCode(creds, { to: phone, project: smsProject(sms, "test")!, code: newSmsCode(sms.code_length), signName: sms.sign_name!, ttlMinutes: sms.ttl_minutes }, smsOpts));
          // 发送失败不占同号间隔与每日额度（改好配置可立刻再试），与律师端发码一致
          if (!r.ok) reg.smsCodes.delete(rec.id);
          logSms({ at: iso(), purpose: "test", phone: maskPhone(phone), result: r.ok ? "sent" : "failed", code: r.ok ? null : r.code, provider_code: r.ok ? null : r.provider_code, by: who.operator });
          regNote(who, "sms.test_send", maskPhone(phone), { result: r.ok ? "sent" : r.code, provider_code: r.ok ? null : r.provider_code });
          persistNow();
          if (!r.ok) throw new CpError(SMS_FAIL[r.code].status, r.code, SMS_FAIL[r.code].message, { provider_code: r.provider_code });
          return { ok: true, phone: maskPhone(phone), sent_at: iso() };
        },
      };
    if (method === "GET" && p === "/v1/ops/registration/sms/logs") {
      const lim = Math.min(500, Math.max(1, Number(qs.get("limit") ?? "100") || 100));
      const purpose = qs.get("purpose");
      const result = qs.get("result");
      // 第 63 批：另给最近 7 天的计数（发送成败、失败原因、被频控拦下、核对成败；只有数字）
      return read("sms.logs", () => ({ logs: reg.smsLog.filter((x) => (!purpose || x.purpose === purpose) && (!result || x.result === result)).slice(0, lim), stats: smsStats.dump() }));
    }
    if (method === "GET" && p === "/v1/ops/registration/audit") {
      const lim = Math.min(1000, Math.max(1, Number(qs.get("limit") ?? "100") || 100));
      return read("registration.audit", () => ({ entries: reg.audit.slice(0, lim) }));
    }
    // ─── 注册邀请码 ───
    if (method === "GET" && p === "/v1/ops/registration/invite-batches")
      return read("invite.batches", () => ({ batches: [...reg.batches.values()].sort((x, y) => y.created_at.localeCompare(x.created_at)).map((x) => batchView(x, reg, now())) }));
    if (method === "POST" && p === "/v1/ops/registration/invite-batches")
      return {
        perm: "registration.manage",
        action: "invite.batch_create",
        tid: none,
        target: none,
        run: (b, who) => {
          const { batch, codes: made } = createInviteBatch(reg, b, { pepper: codePepper, sealKey, by: who.operator, t: now(), planExists: (id) => !isBuiltinPlan(id) && catalog.plans.some((x) => x.id === id), newId });
          regNote(who, "invite.batch_create", batch.id, { name: batch.name, count: batch.count, max_uses: batch.max_uses, expires_at: batch.expires_at, plan: batch.plan, trial_days: batch.trial_days, trial_seats: batch.trial_seats });
          return { ok: true, batch: batchView(batch, reg, now()), codes: made.map((x) => inviteRow(reg.invites.get(x.id)!, true)) };
        },
      };
    /** 停用一批码（ids 或整个批次）：已停用、已用完的照样标停用（之后也不会再被用）。 */
    const disableMany = (list: InviteCode[], reason: unknown, who: StaffWho): number => {
      if (reason !== undefined && reason !== null && !(typeof reason === "string" && reason.length <= 100)) throw new CpError(400, "reason_invalid", "原因至多 100 个字符");
      let n = 0;
      for (const c of list)
        if (c.status !== "disabled") {
          Object.assign(c, { status: "disabled", disabled_at: iso(), disabled_by: who.operator, disabled_reason: typeof reason === "string" && reason.trim() ? reason.trim() : null });
          n += 1;
        }
      return n;
    };
    const bd = /^\/v1\/ops\/registration\/invite-batches\/(ivb_[A-Za-z0-9_-]{16})\/disable$/.exec(p);
    if (method === "POST" && bd)
      return {
        perm: "registration.manage",
        action: "invite.batch_disable",
        tid: none,
        target: () => bd[1]!,
        run: (b, who) => {
          if (!reg.batches.has(bd[1]!)) throw new CpError(404, "batch_unknown", "没有这个批次");
          const n = disableMany([...reg.invites.values()].filter((c) => c.batch_id === bd[1]), b.reason, who);
          regNote(who, "invite.batch_disable", bd[1]!, { disabled: n });
          return { ok: true, disabled: n, batch: batchView(reg.batches.get(bd[1]!)!, reg, now()) };
        },
      };
    if (method === "POST" && p === "/v1/ops/registration/invites/disable")
      return {
        perm: "registration.manage",
        action: "invite.disable_many",
        tid: none,
        target: none,
        run: (b, who) => {
          const ids = b.ids;
          if (!Array.isArray(ids) || ids.length < 1 || ids.length > 1000 || !ids.every((x) => typeof x === "string" && /^inv_[A-Za-z0-9_-]{16}$/.test(x))) throw new CpError(400, "ids_invalid", "ids 须为 1–1000 个邀请码编号（inv_…）");
          const list = ids.map((x) => reg.invites.get(x as string)).filter((x): x is InviteCode => !!x);
          if (list.length !== new Set(ids).size) throw new CpError(404, "invite_unknown", "有邀请码编号不存在");
          const n = disableMany(list, b.reason, who);
          regNote(who, "invite.disable_many", null, { requested: list.length, disabled: n });
          return { ok: true, disabled: n };
        },
      };
    if (method === "GET" && (p === "/v1/ops/registration/invites" || p === "/v1/ops/registration/invites.csv")) {
      const csvOut = p.endsWith(".csv");
      // 导出含完整的码：要 registration.manage
      return {
        perm: csvOut ? "registration.manage" : "registration.read",
        action: csvOut ? "invite.export" : "invite.list",
        tid: none,
        target: none,
        run: (_b, who) => {
          const list = inviteQuery(qs);
          const reveal = who.perms.includes("registration.manage");
          if (csvOut) {
            const rows = list.map((c) => {
              const v = inviteRow(c, true);
              const users = inviteUses(c).map((u) => u.email ?? u.aid).join("; ");
              return [v.code, v.batch_name, { available: "可用", exhausted: "已用完", expired: "已过期", disabled: "已停用" }[v.status], v.max_uses, v.used, v.expires_at ?? "长期", v.plan ?? "", v.trial_days ?? "", v.trial_seats ?? "", v.created_at, v.last_used_at ?? "", users];
            });
            regNote(who, "invite.export", qs.get("batch_id"), { rows: rows.length });
            return { __csv: csv(["邀请码", "批次", "状态", "可用次数", "已用次数", "有效期至", "套餐", "试用天数", "试用席位", "生成时间", "最近使用", "使用人"], rows), filename: `invites-${dayOf(now())}.csv` } satisfies CsvOut;
          }
          const lim = Math.min(500, Math.max(1, Number(qs.get("limit") ?? "100") || 100));
          const cursor = qs.get("cursor");
          const start = cursor ? Math.max(0, list.findIndex((c) => c.id === cursor) + 1) : 0;
          const page = list.slice(start, start + lim);
          return { invites: page.map((c) => inviteRow(c, reveal)), next: start + lim < list.length ? page[page.length - 1]!.id : null, total: list.length, revealed: reveal };
        },
      };
    }
    const im = /^\/v1\/ops\/registration\/invites\/(inv_[A-Za-z0-9_-]{16})(?:\/(disable|enable))?$/.exec(p);
    if (im) {
      const id = im[1]!;
      const inviteOf = (): InviteCode => {
        const c = reg.invites.get(id);
        if (!c) throw new CpError(404, "invite_unknown", "没有这个邀请码");
        return c;
      };
      if (method === "GET" && !im[2])
        return {
          perm: "registration.read",
          action: "invite.read",
          tid: none,
          target: () => id,
          run: (_b, who) => {
            const c = inviteOf();
            return { invite: inviteRow(c, who.perms.includes("registration.manage")), uses: inviteUses(c), batch: batchView(reg.batches.get(c.batch_id)!, reg, now()) };
          },
        };
      if (method === "POST" && im[2] === "disable")
        return {
          perm: "registration.manage",
          action: "invite.disable",
          tid: none,
          target: () => id,
          run: (b, who) => {
            const n = disableMany([inviteOf()], b.reason, who);
            if (n) regNote(who, "invite.disable", id);
            return { ok: true, invite: inviteRow(inviteOf(), true) };
          },
        };
      if (method === "POST" && im[2] === "enable")
        return {
          perm: "registration.manage",
          action: "invite.enable",
          tid: none,
          target: () => id,
          run: (_b, who) => {
            const c = inviteOf();
            if (c.status === "disabled") {
              Object.assign(c, { status: "active", disabled_at: null, disabled_by: null, disabled_reason: null });
              regNote(who, "invite.enable", id);
            }
            return { ok: true, invite: inviteRow(c, true) };
          },
        };
    }
    return null;
  };
  const opsSpecRest = (method: string, p: string, qs: URLSearchParams): OpsSpec | null => {
    const none = () => null;
    const read = (action: string, run: () => unknown, perm: CpPermission = "tenant.read"): OpsSpec => ({ perm, action, tid: none, target: none, run });
    if (p === "/v1/ops/registration" || p.startsWith("/v1/ops/registration/")) return opsSpecRegistration(method, p, qs);
    // ─── 套餐与注册设置 ───
    // 第 74 批（D-329）：内置“无 AI 额度”套餐只读、不在套餐列表里（只用于离所工作室；客户行里照常显示套餐名）
    if (method === "GET" && p === "/v1/ops/plans") return read("plan.list", () => ({ plans: catalog.plans.filter((x) => !isBuiltinPlan(x.id)).map(planView), default_plan: catalog.default_plan }));
    const pl = /^\/v1\/ops\/plans\/([a-z0-9][a-z0-9-]{0,23})$/.exec(p);
    if (method === "PUT" && pl)
      return {
        perm: "plan.manage",
        action: "plan.upsert",
        tid: none,
        target: () => pl[1]!,
        run: (b) => {
          if (isBuiltinPlan(pl[1])) throw new CpError(409, "plan_builtin", "“无 AI 额度”是内置套餐（离所工作室用），不能编辑");
          const prev = catalog.plans.find((x) => x.id === pl[1]);
          const next = validatePlan(pl[1]!, b, "ops", prev);
          // 第 56 批（D-222）：按金额计费的套餐，可用模型必须先有售价——否则用这个套餐的律所每次调用都被网关以 price_unconfigured 拒绝
          if (next.quota_unit === "cny") {
            const miss = unpricedAliasesIn(routing, currentPrices(routing), next.models);
            if (miss.length) throw new CpError(409, "plan_models_unpriced", `按金额计费须先给这些模型定价（未缓存输入价与输出价）：${miss.join("、")}`, { aliases: miss });
          }
          if (prev) {
            // 改套餐规格前，先让用它的律所按旧规格跨期（历史行记的是旧规格）
            for (const t2 of tenants.values()) if (t2.plan === prev.id) qOf(t2);
            Object.assign(prev, next);
            for (const t2 of tenants.values()) if (t2.plan === prev.id) revokeLeases(t2.quota, now());
          } else {
            if (catalog.plans.length >= 20) throw new CpError(409, "too_many_plans", "套餐过多（至多 20 个）");
            catalog.plans.push(next);
          }
          if (b.make_default === true) catalog.default_plan = next.id;
          return { ok: true, plan: planView(next), default_plan: catalog.default_plan };
        },
      };
    const settingsView = () => ({ ...catalog.settings, mail: { configured: !!o.mailer, from: o.mailer?.from ?? null }, clients: { min_version: clients.min_version } });
    if (method === "GET" && p === "/v1/ops/settings") return read("settings.read", settingsView);
    if (method === "PUT" && p === "/v1/ops/settings")
      return {
        perm: "settings.manage",
        action: "settings.update",
        tid: none,
        target: none,
        run: (b) => {
          // clients.min_version 可改（x.y.z 或 null）；第 53 批起没有两步验证策略，旧控制台带来的 staff_mfa 忽略
          let mv = clients.min_version;
          if ("clients" in b) {
            const c = (b.clients && typeof b.clients === "object" ? b.clients : {}) as Record<string, unknown>;
            if ("min_version" in c) {
              if (c.min_version !== null && !(typeof c.min_version === "string" && SEMVER_RE.test(c.min_version))) throw new CpError(400, "min_version_invalid", "客户端最低版本须为 x.y.z（如 0.9.0），不设请留空");
              mv = c.min_version as string | null;
            }
          }
          const { staff_mfa: _m, clients: _c, mail: _ml, ...rest } = b;
          const nextSet = validateSettings(rest, catalog.plans, catalog.settings);
          assertPhonePolicy(nextSet, catalog.settings);
          catalog.settings = nextSet;
          clients = { min_version: mv };
          return { ok: true, ...settingsView() };
        },
      };
    // ─── 告警 ───
    if (method === "GET" && p === "/v1/ops/alerts") {
      const all = qs.get("status") === "all";
      const lim = Math.min(500, Math.max(1, Number(qs.get("limit") ?? "100") || 100));
      return read("alert.list", () => ({ alerts: alerts.filter((x) => all || !x.acked_at).slice(0, lim).map(alertView) }));
    }
    const ak = /^\/v1\/ops\/alerts\/(alr_[A-Za-z0-9_-]{16})\/ack$/.exec(p);
    if (method === "POST" && ak)
      return {
        perm: "tenant.read",
        action: "alert.ack",
        tid: none,
        target: () => ak[1]!,
        run: (_b, who) => {
          const x = alerts.find((y) => y.id === ak[1]);
          if (!x) throw new CpError(404, "alert_unknown", "没有这条告警");
          if (!x.acked_at) Object.assign(x, { acked_at: iso(), acked_by: who.operator });
          return { ok: true, alert: alertView(x) };
        },
      };
    // ─── 第 72 批（契约 §8）：人员——一行 = 一个人（主账号），列出其各工作空间 ───
    if (method === "GET" && p === "/v1/ops/people")
      return read("people.list", () => {
        const q = (qs.get("q") ?? "").trim().toLowerCase();
        const page = Math.max(1, Math.floor(Number(qs.get("page") ?? "1")) || 1);
        const per = 50;
        const qPhone = normalizePhone(q);
        const qPhoneMac = qPhone ? phoneMacOf(qPhone) : null;
        let list = [...accounts.values()].filter((a) => !a.person).sort((x, y) => y.created_at.localeCompare(x.created_at) || x.aid.localeCompare(y.aid));
        if (q)
          list = list.filter((a) => a.name.toLowerCase().includes(q) || (a.email ?? "").includes(q) || (qPhoneMac !== null && a.phone?.mac === qPhoneMac) || (!!a.phone && a.phone.masked.startsWith(q)) || workspacesOf(a).some((x) => (tenants.get(x.tid)?.name ?? x.tid).toLowerCase().includes(q)));
        // 第 75 批（V49，A3 §4.4）：“最近使用”（有效使用）取代“最近登录”——缺省按最近使用倒序、从未使用的排最后（其间按注册新→旧）；
        // usage 筛选：未激活 / 新激活 / 习惯形成 / 偶尔使用 / 下滑 / 沉睡 / 只用问答；计数按搜索之后、使用筛选之前
        const snap = actSnap();
        const pu = (a: AccountRecord) => snap.persons.get(a.aid)?.usage ?? null;
        const USAGE_FILTERS = ["not_activated", "new", "habit", "occasional", "declining", "dormant", "qa_only"] as const;
        const hit = (a: AccountRecord, k: string) => ((u) => !!u && (k === "qa_only" ? u.qa_only : u.label === k))(pu(a));
        // 第 76 批（C-1，A9 L3）：状态筛选 ?state=——与列表“状态”列同一口径，按人算（不只看主账号）。依次判：
        // 已停用 disabled（主账号被平台停用）→ 已锁定 locked（输错密码过多，暂时锁定）→ 已离开 left（任一团队身份是本人退出、被移出
        // 或团队停用；个人空间照常能用的也算，原来只看主账号，主账号在个人空间、被移出团队的人算成“正常”——控制台评分第一轮 P1-1）
        // → 正常 active（能登录、没被锁定、没离开过团队）→ 其余主账号停用的（如个人空间停用）算已停用。四类互斥、合起来是全部。
        // 两组筛选互为分面：使用计数按搜索与状态筛选之后算，状态计数按搜索与使用筛选之后算；未知取值回 400
        const STATE_FILTERS = ["active", "locked", "disabled", "left"] as const;
        const t0 = now();
        // 与控制台 wsStatus 同一口径：停用原因是本人退出 / 被移出，或由团队停用（不含平台停用）
        const leftTeam = (x: AccountRecord) => x.status === "disabled" && (x.disabled_kind === "left" || x.disabled_kind === "removed" || x.disabled_by === "team");
        const leftPersons = new Set<string>();
        for (const x of accounts.values()) if (leftTeam(x)) leftPersons.add(primaryOf(x).aid);
        const stateOf = (a: AccountRecord): (typeof STATE_FILTERS)[number] =>
          a.status === "disabled" && !leftTeam(a) && a.disabled_by === "platform" ? "disabled" : a.status !== "disabled" && locked(a, t0) > 0 ? "locked" : leftPersons.has(a.aid) ? "left" : a.status !== "disabled" ? "active" : "disabled";
        const uf = qs.get("usage");
        const usageOn = uf !== null && uf !== "" && uf !== "all";
        if (usageOn && !(USAGE_FILTERS as readonly string[]).includes(uf)) throw new CpError(400, "usage_filter_invalid", "usage 须为 not_activated / new / habit / occasional / declining / dormant / qa_only");
        const sf = qs.get("state");
        const stateOn = sf !== null && sf !== "" && sf !== "all";
        if (stateOn && !(STATE_FILTERS as readonly string[]).includes(sf)) throw new CpError(400, "state_filter_invalid", "state 须为 active / locked / disabled / left");
        const byState = stateOn ? list.filter((a) => stateOf(a) === sf) : list;
        const byUsage = usageOn ? list.filter((a) => hit(a, uf)) : list;
        const usageCounts: Record<string, number> = { all: byState.length };
        for (const k of USAGE_FILTERS) usageCounts[k] = byState.filter((a) => hit(a, k)).length;
        const stateCounts: Record<string, number> = { all: byUsage.length };
        for (const k of STATE_FILTERS) stateCounts[k] = byUsage.filter((a) => stateOf(a) === k).length;
        if (stateOn) list = byState;
        if (usageOn) list = list.filter((a) => hit(a, uf));
        const sort = qs.get("sort") ?? "last_effective_at";
        if (sort !== "last_effective_at" && sort !== "created_at") throw new CpError(400, "sort_invalid", "sort 须为 last_effective_at 或 created_at");
        if (sort === "last_effective_at") list = [...list].sort((x, y) => ((lx, ly) => (lx && ly ? ly.localeCompare(lx) : lx ? -1 : ly ? 1 : 0))(pu(x)?.last_effective_at ?? null, pu(y)?.last_effective_at ?? null) || y.created_at.localeCompare(x.created_at) || x.aid.localeCompare(y.aid));
        const rows = list.slice((page - 1) * per, page * per).map((a) => ({ ...personRow(a), usage: personUsageRow(snap, a) }));
        return { people: rows, total: list.length, page, pages: Math.max(1, Math.ceil(list.length / per)), usage_counts: usageCounts, state_counts: stateCounts, coverage: coverageOut(), sort };
      }, "account.read");
    const pm2 = /^\/v1\/ops\/people\/(acc_[A-Za-z0-9_-]{16})$/.exec(p);
    if (method === "GET" && pm2)
      return {
        perm: "account.read",
        action: "people.read",
        tid: () => accounts.get(pm2[1]!)?.tid ?? null,
        target: () => pm2[1]!,
        run: () => {
          const pr = primaryOf(accountOf(pm2[1]!));
          return {
            primary_aid: pr.aid,
            person: personRow(pr),
            // 第 75 批（V49，A3 §4.6）：使用——标签、12 周点阵、里程碑（“约”）、近 30 日任务发起 / 完成 / 交付、各工作空间
            usage: personUsageDetail(actSnap(), pr),
            coverage: coverageOut(),
            // 主账号身份与登录诊断（与账号详情同一行口径）
            account: accountRow(pr),
            recent_logins: (pr.logins ?? []).slice(0, 10),
            workspaces: workspacesOf(pr).map((x) => {
              const t = tenants.get(x.tid);
              const seat = t?.seatsByUser.get(uidOfAccount(x));
              return { ...workspaceItem(x, pr), current: undefined, seat: !!seat && !seat.revoked_at, account: accountRow(x), devices: t ? accountDevices(x).map((d) => deviceRow(t, d)) : [], sessions: liveSessionsOf(x.aid).map((y) => sessionView(y, null)) };
            }),
            alerts: alerts.filter((x) => workspacesOf(pr).some((y) => y.aid === x.aid)).slice(0, 50).map(alertView),
          };
        },
      };
    // ─── 账号 ───
    if (method === "GET" && p === "/v1/ops/accounts")
      return read("account.list", () => {
        const q = (qs.get("q") ?? "").trim().toLowerCase();
        const tid = qs.get("tid");
        const status = qs.get("status");
        const lim = Math.min(200, Math.max(1, Number(qs.get("limit") ?? "50") || 50));
        const cursor = qs.get("cursor");
        let list = [...accounts.values()].sort((x, y) => y.created_at.localeCompare(x.created_at) || x.aid.localeCompare(y.aid));
        // 第 62 批：q 是手机号时按手机号摘要精确查（账号里只有打码与摘要）
        const qPhone = normalizePhone(q);
        const qPhoneMac = qPhone ? phoneMacOf(qPhone) : null;
        if (q) list = list.filter((a) => (emailOf(a) ?? "").includes(q) || a.name.toLowerCase().includes(q) || (tenants.get(a.tid)?.name ?? a.tid).toLowerCase().includes(q) || (qPhoneMac !== null && phoneOfPerson(a)?.mac === qPhoneMac));
        if (tid) list = list.filter((a) => a.tid === tid);
        // 第 71 批（第二轮，05）：状态筛选补“已锁定”，并给各状态的计数（按搜索与客户筛选之后、状态筛选之前）
        const t0 = now();
        // 第四轮（05）：“未占席”——律所客户里没占席位的账号（能登录，但用不了 AI）；个人客户不算
        const unseatedAcc = (a: AccountRecord): boolean => {
          const t = tenants.get(a.tid);
          // 验收 Q-5：停用 / 已移出的成员不算“未占席”
          if (!t || personalOf(t) || a.status !== "active") return false;
          const s = t.seatsByUser.get(uidOfAccount(a));
          return !(s && !s.revoked_at);
        };
        const counts = { all: list.length, active: list.filter((a) => a.status === "active" && !(locked(a, t0) > 0)).length, locked: list.filter((a) => a.status !== "disabled" && locked(a, t0) > 0).length, disabled: list.filter((a) => a.status === "disabled").length, unseated: list.filter(unseatedAcc).length };
        if (status === "active" || status === "disabled") list = list.filter((a) => a.status === status);
        if (status === "locked") list = list.filter((a) => a.status !== "disabled" && locked(a, t0) > 0);
        if (status === "unseated") list = list.filter(unseatedAcc);
        const start = cursor ? Math.max(0, list.findIndex((a) => a.aid === cursor) + 1) : 0;
        const page = list.slice(start, start + lim);
        return { accounts: page.map(accountRow), next: start + lim < list.length ? page[page.length - 1]!.aid : null, total: list.length, counts };
      }, "account.read");
    if (method === "POST" && p === "/v1/ops/accounts")
      return {
        perm: "account.manage",
        action: "account.create",
        tid: (b) => (typeof b.tid === "string" ? b.tid : null),
        target: none,
        run: (b, who) => {
          const t = tenantOf(String(b.tid ?? ""));
          if (!firmSlugOf(t.tid)) throw new CpError(400, "tid_not_activatable", "租户编号须为 ten_<律所标识>");
          // 第 72 批：个人工作室只有本人一名成员（不变式）；加人要先升级为团队
          if (kindOf(t) === "personal") throw new CpError(409, "upgrade_required", "这是个人工作室：要先升级为团队才能加成员");
          const email = normalizeEmail(b.email);
          if (!email) throw new CpError(400, "email_invalid", "邮箱格式不对");
          if (emailTaken(email)) throw new CpError(409, "email_taken", "这个邮箱已有账号");
          if (!validName(b.name)) throw new CpError(400, "name_invalid", "姓名须为 1–40 个字符");
          const role = b.role === undefined ? "lawyer" : b.role;
          if (role !== "admin" && role !== "partner" && role !== "lawyer" && role !== "assistant") throw new CpError(400, "role_invalid", "角色须为 admin / partner / lawyer / assistant");
          if (role !== "admin" && !t.root_public_key_pem) throw new CpError(409, "founder_first", "这家律所还没有完成开通：先为负责人建管理员账号");
          if (role === "admin" && !t.root_public_key_pem && [...accounts.values()].some((a) => a.tid === t.tid && a.role === "admin")) throw new CpError(409, "founder_exists", "这家律所已有创始管理员账号");
          const a: AccountRecord = { aid: newId("acc"), email, name: String(b.name).trim(), status: "active", disabled_reason: null, tid: t.tid, member_slug: newMemberSlug(t, email), role, pw: null, pw_changed_at: null, created_at: iso(), created_via: "ops", last_login_at: null, failed: { count: 0, first_at: null, locked_until: null }, device_limit: null, quota_limit: null, trial_granted_at: null };
          accounts.set(a.aid, a);
          indexAccount(a);
          const c = issueAccountCode(a, "setup", 24 * 3600_000, who.operator);
          accountAudit(a, "account.create", who);
          return { ok: true, account: accountRow(a), setup_code: formatOneTimeCode(c.code), expires_at: c.expires_at };
        },
      };
    // 第 71 批（V45，D-298）：客服替律师让一台电脑退出登录（可逆，资料留在那台电脑上；与“移除”分开，移除仍走设备吊销）
    const aso = /^\/v1\/ops\/accounts\/(acc_[A-Za-z0-9_-]{16})\/devices\/([A-Za-z0-9_-]{1,128})\/signout$/.exec(p);
    if (aso && method === "POST")
      return {
        perm: "account.support",
        action: "account.device_signout",
        tid: () => accounts.get(aso[1]!)?.tid ?? null,
        target: () => aso[2]!,
        run: (_b, who) => {
          const a = accountOf(aso[1]!);
          const d = accountDevices(a).find((x) => x.cert.deviceId === aso[2]);
          if (!d) throw new CpError(404, "device_unknown", "这台电脑不属于这个账号");
          if (d.revoked_at) throw new CpError(409, "device_revoked", "这台电脑已经移除");
          const n = signOutDevice(a, d.cert.deviceId, "signed_out_support");
          // 运营路由只记平台访问日志；进这家律所的审计链要显式记（控制台“操作记录”据此显示“让电脑退出登录”）
          audit({ tid: a.tid, actor: { kind: "ops", id: who.operator }, action: "account.device_signout", target: d.cert.deviceId, result: "ok" });
          return { ok: true, device_id: d.cert.deviceId, signed_out: n };
        },
      };
    const acm = /^\/v1\/ops\/accounts\/(acc_[A-Za-z0-9_-]{16})(?:\/([a-z-]+(?:\/[a-z-]+)?))?$/.exec(p);
    if (acm) {
      const aid = acm[1]!;
      const sub = acm[2] ?? "";
      const tgt = () => aid;
      const tidOf = () => accounts.get(aid)?.tid ?? null;
      if (method === "GET" && sub === "")
        return {
          perm: "account.read",
          action: "account.read",
          tid: tidOf,
          target: tgt,
          run: (_b, who) => {
            const a = accountOf(aid);
            const t = tenants.get(a.tid);
            // 第 71 批（V45，I-2/I-3）：席位（停用时一并收回要用）、所属客户摘要（只给有 tenant.read 的人员）、这名成员待批准的入组申请
            const seat = t?.seatsByUser.get(uidOfAccount(a));
            const tr = t && who.perms.includes("tenant.read") ? tenantRow(t) : null;
            return {
              account: accountRow(a),
              uid: uidOfAccount(a),
              seat: seat ? { sid: seat.sid, revoked_at: seat.revoked_at } : null,
              tenant: tr ? { tid: tr.tid, name: tr.name, status: tr.status, personal: tr.personal, edition: tr.edition, plan: tr.plan, paused: tr.paused, used_ratio: tr.used_ratio, cap_pct: tr.cap_pct, subscription_until: tr.subscription_until, accounts_required: tr.accounts_required, seats: tr.seats, seats_used: tr.seats_used } : null,
              join_requests_pending: t ? [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade" && j.member_slug === a.member_slug).map((j) => ({ id: j.id, created_at: j.created_at })) : [],
              // 第 71 批（第二轮，09）：律所管理员（有效的）——诊断里写出该找谁批准新电脑；手机号只给打码
              firm_admins: t && a.role !== "admin" ? [...accounts.values()].filter((y) => y.tid === t.tid && y.role === "admin" && y.status === "active").map((y) => ({ aid: y.aid, name: y.name, email: emailOf(y), phone: phoneOfPerson(y)?.masked ?? null })) : [],
              devices: t ? accountDevices(a).map((d) => deviceRow(t, d)) : [],
              sessions: [...sessions.values()].filter((x) => x.aid === aid && sessionLive(x, now())).map((x) => sessionViewOf(x, null)),
              usage: t ? accountUsage(a) : null,
              alerts: alerts.filter((x) => x.aid === aid).slice(0, 50).map(alertView),
            };
          },
        };
      if (method !== "POST") return null;
      // 客服（account.support）能解锁启用、发重置码、强制下线；停用与个人上限要 account.manage
      const w = (action: string, run: (a: AccountRecord, b: Record<string, unknown>, who: StaffWho) => unknown, perm: CpPermission = "account.manage"): OpsSpec => ({ perm, action, tid: tidOf, target: tgt, run: (b, who) => run(accountOf(aid), b, who) });
      if (sub === "disable")
        return w("account.disable", (a, b, who) => {
          if (b.reason !== undefined && (typeof b.reason !== "string" || b.reason.length > 100)) throw new CpError(400, "reason_invalid", "原因至多 100 个字符");
          // FX3：已被团队移出 / 本人退出的身份再被平台停用——保留“移出 / 退出”的记法（平台启用时据此回到原状，退出的不会因此变回在用）
          const teamKind = a.status === "disabled" && (a.disabled_kind === "left" || a.disabled_kind === "removed") ? a.disabled_kind : null;
          a.status = "disabled";
          // 第 72 批（A3 R2）：记下是平台停用的——团队管理员不能启用
          a.disabled_by = "platform";
          a.disabled_kind = teamKind ?? "disabled";
          a.disabled_reason = typeof b.reason === "string" ? b.reason : null;
          // 安全审查 P2-2：停用主账号 = 停用这个人——撤他全部工作空间的会话
          const ids = a.person ? new Set([a.aid]) : personAids(a);
          const n = revokeSessions((x) => ids.has(x.aid), "account_disabled");
          feedVersion += 1;
          accountAudit(a, "account.disable", who);
          return { ok: true, sessions_revoked: n, account: accountRow(a) };
        });
      if (sub === "enable")
        return w("account.enable", (a, _b, who) => {
          // FX3（D-325 前提）：本人退出团队的身份不能被“启用”——回到团队只能重新邀请、由本人接受（409 left_requires_invite）；
          // 退出后又被平台停用的：启用只解除平台停用，回到“已退出”（不变回在用）。被移出的照旧可启用（记审计）
          const left = a.status === "disabled" && a.disabled_kind === "left";
          if (left && a.disabled_by !== "platform") throw new CpError(409, "left_requires_invite", "他是自己退出的：请重新邀请他加入");
          if (left) {
            a.disabled_by = "team";
            a.disabled_reason = null;
          } else {
            a.status = "active";
            a.disabled_by = null;
            a.disabled_kind = null;
            a.disabled_reason = null;
          }
          a.failed = { count: 0, first_at: null, locked_until: null };
          // 安全审查 P2-5：解锁作用于凭证所在的主账号（关联账号没有自己的失败计数），并在主账号所在租户记审计
          const pr = primaryOf(a);
          if (pr !== a) {
            pr.failed = { count: 0, first_at: null, locked_until: null };
            accountAudit(pr, "account.unlock", who);
          }
          feedVersion += 1;
          accountAudit(a, "account.enable", who);
          return { ok: true, account: accountRow(a), ...(left ? { still_left: true } : {}) };
        }, "account.support");
      // 第 76 批（D-353，对抗式审查 R1-04）：明文重置码能直接接管律师的云端身份与额度——列为危险操作（10 分钟内复核过才可发）。
      // 本人丢了手机、收不到短信时仍要靠客服当面 / 电话核验后给码，所以不取消这条路，只加复核（团队侧已改为发到本人手机）
      if (sub === "reset-code")
        return { ...w("account.reset_code", (a0, _b, who) => {
          // 第 72 批：凭证在主账号上——关联账号的重置码发给这个人（主账号）
          const a = primaryOf(a0);
          const c = issueAccountCode(a, a.pw ? "reset" : "setup", (a.pw ? 30 * 60_000 : 24 * 3600_000), who.operator);
          // 安全审查 P2-5：凭证是这个人的——审计主条目记在主账号所在租户；关联账号所在团队另记一条
          accountAudit(a, "account.reset_code", who);
          if (a !== a0) accountAudit(a0, "account.reset_code", who);
          return { ok: true, reset_code: formatOneTimeCode(c.code), expires_at: c.expires_at, purpose: a.pw ? "reset" : "setup", ...(a !== a0 ? { person: a.aid } : {}) };
        }, "account.support"), danger: true };
      // V55 G0①：团队里没有另一位管理员可以重置时，由客服核验身份后重置（复核 + 审计 + 通知本所管理员）
      if (sub === "reset-mfa")
        return { ...w("account.mfa_reset", (a0, _b, who) => {
          const pr = primaryOf(a0);
          if (!pr.second_factor && !pr.second_factor_pending) throw new CpError(409, "mfa_not_enrolled", "他还没有绑定两步验证");
          const others = otherAdmins(a0);
          if (others.length) throw new CpError(409, "team_admin_available", `这个团队还有别的管理员（${others.map((y) => y.name).join("、")}）：请由他们在“成员”里重置`);
          accountAudit(a0, "account.mfa_reset", who);
          return { ok: true, sessions_revoked: resetMemberMfa(a0, "中软客服"), account: accountRow(a0) };
        }, "account.support"), danger: true };
      // V55 恢复第 8 项：本人的电脑都丢了、坏了——客服核验身份后关掉“新电脑先确认”（复核 + 审计）
      if (sub === "reset-new-device-confirm")
        return { ...w("account.new_device_confirm_reset", (a, _b, who) => {
          if (!a.new_device_confirm) throw new CpError(409, "new_device_confirm_off", "他没有打开这一项");
          delete a.new_device_confirm;
          delete a.new_device_requests;
          accountAudit(a, "account.new_device_confirm_reset", who);
          return { ok: true, account: accountRow(a) };
        }, "account.support"), danger: true };
      if (sub === "sessions/revoke")
        return w("account.sessions_revoke", (a, _b, who) => {
          const n = revokeSessions((x) => x.aid === a.aid, "ops_revoked");
          accountAudit(a, "account.sessions_revoke", who);
          return { ok: true, revoked: n };
        }, "account.support");
      if (sub === "limits")
        return w("account.limits", (a, b, who) => {
          const t = tenantOf(a.tid);
          const unit = planFor(t).quota_unit;
          if ("quota_limit" in b) {
            const v = b.quota_limit;
            if (v !== null && !(typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 1e13 && (unit === "cny" || Number.isSafeInteger(v)))) throw new CpError(400, "quota_limit_invalid", unit === "tokens" ? "个人上限须为正整数 token，或不设（null）" : "个人上限须为正数（元），或不设（null）");
            // 新设或调低个人上限：收回这位成员的在途租约（云端审计 4-A）
            if (v !== null && (a.quota_limit === null || a.quota_limit === undefined || (v as number) < a.quota_limit)) revokeLeases(t.quota, now(), uidOfAccount(a));
            a.quota_limit = v as number | null;
          }
          if ("device_limit" in b) {
            const v = b.device_limit;
            if (v !== null && !(Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= MAX_DEVICES_PER_ACCOUNT)) throw new CpError(400, "device_limit_invalid", `设备数须为 1–${MAX_DEVICES_PER_ACCOUNT}，或按套餐（null）`);
            a.device_limit = v as number | null;
          }
          accountAudit(a, "account.limits", who);
          return { ok: true, account: accountRow(a), unit };
        });
      return null;
    }
    // ─── 设备 ───
    if (method === "GET" && p === "/v1/ops/devices")
      return read("device.list", () => {
        const tid = qs.get("tid");
        const status = qs.get("status");
        const flag = qs.get("flag");
        let list = [...tenants.values()].filter((t) => !tid || t.tid === tid).flatMap((t) => [...t.devices.values()].map((d) => deviceRow(t, d)));
        if (status === "active") list = list.filter((d) => !d.revoked_at);
        if (status === "revoked") list = list.filter((d) => d.revoked_at);
        if (flag) list = list.filter((d) => d.flags.includes(flag));
        // 第 71 批（第二轮，G2）：待律所管理员批准的新电脑（入组申请），单列给出；界面并进电脑表，状态“待批准”
        const pending = [...tenants.values()].filter((t) => !tid || t.tid === tid).flatMap((t) => [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade").map((j) => {
          const acc = [...accounts.values()].find((y) => y.tid === t.tid && y.member_slug === j.member_slug);
          return { tid: t.tid, tenant_name: t.name ?? t.tid.replace(/^ten_/, ""), join_id: j.id, aid: acc?.aid ?? null, email: acc ? emailOf(acc) : null, member_name: acc?.name ?? null, created_at: j.created_at, state: "pending" };
        }));
        return { devices: list.sort((x, y) => (y.last_seen_on ?? "").localeCompare(x.last_seen_on ?? "")).slice(0, 2000), pending };
      }, "account.read");
    // ─── 模型与路由 ───
    if (method === "GET" && p === "/v1/ops/routing")
      return read(
        "routing.read",
        () => {
          // 更新人显示为人员姓名与邮箱（不只给人员编号）；第 44 批的运营编号与系统导入照原样
          const by = routing.updated_by;
          const st = by ? staff.get(by) : undefined;
          return { ...routingView(routing, routingKeyId), updated_by_label: st ? `${st.name}（${st.email}）` : by, routing_key: routingKey };
        },
        "route.read",
      );
    // ─── V55 G1a：上游变更复核 ───
    if (method === "GET" && p === "/v1/ops/routing/changes") return read("routing.changes", () => ({ review: upstreamReview, changes: routeChanges.slice(0, 100).map(routeChangeView) }), "route.read");
    const rcx = /^\/v1\/ops\/routing\/changes\/(rch_[A-Za-z0-9_-]{16})\/(approve|reject|withdraw)$/.exec(p);
    if (method === "POST" && rcx) return { perm: "route.manage", action: `routing.change_${rcx[2]}`, tid: none, target: () => rcx[1]!, run: (_b, who) => decideRouteChange(rcx[1]!, rcx[2] as "approve" | "reject" | "withdraw", who) };
    const rp = /^\/v1\/ops\/routing\/providers\/([a-z][a-z0-9-]{1,31})(\/probe)?$/.exec(p);
    if (rp) {
      const id = rp[1]!;
      if (method === "PUT" && !rp[2]) return { perm: "route.manage", action: "routing.provider_upsert", tid: none, target: () => id, run: (b, who) => submitRouteChange("provider", "upsert", id, b, who) };
      if (method === "DELETE" && !rp[2]) return { perm: "route.manage", action: "routing.provider_delete", tid: none, target: () => id, run: (_b, who) => submitRouteChange("provider", "delete", id, {}, who) };
      if (method === "POST" && rp[2]) return { perm: "route.manage", danger: false, action: "routing.probe", tid: none, target: () => id, run: () => ({ ok: true, probe_requested_at: requestProbe(routing, id, now()) }) };
      return null;
    }
    const rm = /^\/v1\/ops\/routing\/models\/([^/]{1,160})$/.exec(p);
    if (rm) {
      let alias = "";
      try {
        alias = decodeURIComponent(rm[1]!);
      } catch {
        alias = "";
      }
      if (method === "PUT") return { perm: "route.manage", action: "routing.model_upsert", tid: none, target: () => alias, run: (b, who) => submitRouteChange("model", "upsert", alias, b, who) };
      if (method === "DELETE") return { perm: "route.manage", action: "routing.model_delete", tid: none, target: () => alias, run: (_b, who) => submitRouteChange("model", "delete", alias, {}, who) };
      return null;
    }
    /** 第 56 批（D-222）：新价目不能让在用的金额套餐失去售价（否则这些律所的调用全部被拒）；要撤价先把套餐改回 token 单位或限定可用模型。 */
    const requirePlanPrices = (table: PriceTable) => {
      for (const pl2 of catalog.plans) {
        if (pl2.quota_unit !== "cny") continue;
        const miss = unpricedAliasesIn(routing, table, pl2.models);
        if (miss.length) throw new CpError(409, "prices_required_by_plan", `套餐“${pl2.label}”按金额计费，这些模型不能没有售价：${miss.join("、")}`, { plan: pl2.id, aliases: miss });
      }
    };
    if (method === "PUT" && p === "/v1/ops/routing/prices")
      return {
        perm: "price.manage",
        action: "routing.prices",
        tid: none,
        target: none,
        run: (b, who) => {
          // 第 62 批：按别名的旧接口只在当前价目仍按别名时可用——已按上游型号管理时再用它会把计价悄悄改回按别名（别名切到 highspeed 价不跟着走）
          if (currentPrices(routing).basis === "model") throw new CpError(409, "pricing_basis_model", "价目已按上游型号管理：请用新版价目接口 PUT /v1/ops/pricing（控制台“价目”页）");
          const items = validatePrices(b.items);
          requirePlanPrices({ version: 0, effective_at: iso(), by: null, items, basis: "alias" });
          return { ok: true, version: setPrices(routing, items, now(), who.operator), routing: routingView(routing, routingKeyId) };
        },
      };
    // ─── 价目（第 62 批，契约 contract-b62-pricing.md §2）：按上游型号的成本价、加价倍率与售价；变更即新版本，下一请求起生效，历史行不改写 ───
    if (method === "GET" && p === "/v1/ops/pricing") return read("pricing.read", () => pricingView(routing), "route.read");
    if (method === "PUT" && p === "/v1/ops/pricing")
      return {
        perm: "price.manage",
        action: "pricing.update",
        tid: none,
        target: none,
        run: (b, who) => {
          let probe: RoutingState;
          try {
            // 先在副本上建版本，过 D-222 检查再落到正式状态（被拒的改价不产生新版本）
            probe = structuredClone(routing);
            setPricing(probe, b, now(), who.operator);
          } catch (e) {
            if (e instanceof RoutingError) throw new CpError(e.status, e.code, e.message);
            throw e;
          }
          requirePlanPrices(currentPrices(probe));
          const version = setPricing(routing, b, now(), who.operator);
          return { ok: true, version, pricing: pricingView(routing) };
        },
      };
    // ─── 第 62 批迁移（额度改按金额、价目改按上游型号）：查看与还原 ───
    if (method === "GET" && p === "/v1/ops/billing/migrations") return read("billing.migrations", () => ({ b62_billing: catalog.migrations?.b62_billing ?? null, b74_plan_notes: catalog.migrations?.b74_plan_notes ?? null, b78_trial_burst: catalog.migrations?.b78_trial_burst ?? null }), "billing.read");
    if (method === "POST" && p === "/v1/ops/billing/migrations/b62/revert")
      return { perm: "plan.manage", danger: true, action: "billing.migration_revert", tid: none, target: () => "b62_billing", run: (_b, who) => ({ ok: true, ...revertB62Migration(who.operator) }) };
    // ─── 用量 ───
    if (method === "GET" && p === "/v1/ops/usage/summary")
      return read("usage.summary", () => {
        const f = usageQuery(qs, 200);
        const group = qs.get("group") ?? "day";
        if (!["day", "model", "upstream", "tenant", "account"].includes(group)) throw new CpError(400, "group_invalid", "group 须为 day / model / upstream / tenant / account");
        // 第 62 批：价目生效前（未定价）的行没有金额——不改写，另按现行价估算一列（只读，标明是估算）；键与分组同一口径
        const tidF = f.tid ?? null;
        const acc0 = f.aid ? accountOf(f.aid) : null;
        const uid0 = acc0 ? uidOfAccount(acc0) : null;
        const keyOfRow = (r: UsageRow): string => (acc0 && group !== "day" ? acc0.aid : group === "day" ? r.day : group === "model" ? (r.alias ?? "") : group === "upstream" ? (r.upstream_model ?? "") : group === "tenant" ? r.tid : (accountOfMember(r.tid, r.uid ?? "")?.aid ?? `${r.tid}\u0000${r.uid ?? ""}`));
        const est = new Map<string, { rows: number; value: number; cost: number; still: number }>();
        for (const r of book.scan(f.from, f.to, (x) => x.usage !== null && x.value_micro === null && (!tidF || x.tid === tidF) && (!acc0 || (x.tid === acc0.tid && x.uid === uid0)))) {
          const k = keyOfRow(r);
          const e = est.get(k) ?? { rows: 0, value: 0, cost: 0, still: 0 };
          const m = repriceNow(r);
          e.rows += 1;
          if (m.value_micro === null) e.still += 1;
          else e.value += m.value_micro;
          e.cost += m.cost_micro ?? 0;
          est.set(k, e);
        }
        const out = (key: string, label: string, a: Agg) => {
          const e = est.get(key);
          return { key, label, requests: a.requests, tokens_in: a.tokens_in, tokens_cached: a.tokens_cached, tokens_cache_write: a.tokens_cache_write ?? 0, tokens_out: a.tokens_out, value_cny: cny(a.value_micro), cost_cny: cny(a.cost_micro), costed_value_cny: cny(a.costed_value_micro ?? 0), uncosted: a.uncosted, errors: a.errors, estimated: a.estimated, unpriced: a.unpriced, pending_reconcile: a.pending ?? 0, est_value_cny: cny(a.est_value_micro ?? 0), est_cost_cny: cny(a.est_cost_micro ?? 0), unpriced_note: a.unpriced ? "价目生效前" : null, unpriced_est_value_cny: e ? cny(e.value) : null, unpriced_est_cost_cny: e ? cny(e.cost) : null, unpriced_still: e?.still ?? 0 };
        };
        let pairs: [string, string, Agg][] = [];
        if (acc0) {
          pairs = group === "day" ? lastDaysBetween(f.from, f.to).map((day) => [day, day, book.member(acc0.tid, uid0!, day, day)]) : [[acc0.aid, emailOf(acc0) ?? acc0.name, book.member(acc0.tid, uid0!, f.from, f.to)]];
        } else if (group === "day") {
          const d = book.daily(tidF, f.from, f.to);
          pairs = lastDaysBetween(f.from, f.to).map((day) => [day, day, d.get(day) ?? emptyAgg()]);
        } else if (group === "model" || group === "upstream") {
          const m = new Map<string, Agg>();
          for (const t of tenants.values()) if (!tidF || t.tid === tidF) for (const [k, a] of book.group(group, t.tid, f.from, f.to)) addAgg(m.get(k) ?? (m.set(k, emptyAgg()), m.get(k)!), a);
          pairs = [...m].map(([k, a]) => [k, group === "model" ? modelLabel(k) : k || "（未到达上游）", a]);
        } else if (group === "tenant") {
          pairs = [...book.group("tenant", tidF, f.from, f.to)].map(([tid, a]) => [tid, tenants.get(tid)?.name ?? tid.replace(/^ten_/, ""), a]);
        } else {
          pairs = [...book.group("member", tidF, f.from, f.to)].map(([k, a]) => {
            const [tid, uid] = k.split("\u0000") as [string, string];
            const acc = uid ? accountOfMember(tid, uid) : undefined;
            return [acc?.aid ?? k, (acc ? emailOf(acc) : null) ?? uid ?? "（无账号）", a];
          });
        }
        if (group !== "day") pairs.sort((x, y) => y[2].tokens_in + y[2].tokens_out - (x[2].tokens_in + x[2].tokens_out));
        const sum = emptyAgg();
        for (const [, , a] of pairs) addAgg(sum, a);
        const all = [...est.values()].reduce((x, e) => ({ rows: x.rows + e.rows, value: x.value + e.value, cost: x.cost + e.cost, still: x.still + e.still }), { rows: 0, value: 0, cost: 0, still: 0 });
        est.set("total", all);
        return { from: f.from, to: f.to, group, rows: pairs.map(([k, l, a]) => out(k, l, a)), totals: out("total", "合计", sum), price_version: currentPrices(routing).version, notes: { unpriced: "价目生效前的行没有金额（未改写）；“按现行价估算”一列按当前价目重算，只读、仅供参考", pending_reconcile: "上游没给真实用量、按已转发内容估算的行：不计入额度与金额，估算另列，待与上游账单对账" } };
      }, "usage.read");
    // 历史用量补录（主文 §4.6）：升级前网关预写日志里的 settle 行（有上游给的真实 token 数）→ 账本行，按请求编号去重；
    // clear_legacy = 运营确认已交齐全部网关实例本期的日志，清掉该律所本期“旧口径冻结比例”，改按补录的真实用量算
    if (method === "POST" && p === "/v1/ops/usage/backfill")
      return {
        perm: "plan.manage",
        // 第 76 批（D-353，对抗式审查 R1-05）：补录的行与正常用量一样计入已用与账单，clear_legacy 反向清掉历史用量——危险操作（要复核）
        danger: true,
        action: "usage.backfill",
        tid: (b) => (typeof b.tid === "string" ? b.tid : null),
        target: none,
        run: (b, who) => {
          const t = tenantOf(String(b.tid ?? ""));
          const { q, ctx } = qOf(t);
          if (!Array.isArray(b.rows) || b.rows.length > 2000) throw new CpError(400, "rows_invalid", "每次至多 2000 行");
          const seatUid = new Map([...t.seatsByUser.values()].map((x) => [x.sid, x.uid]));
          const rows: UsageRow[] = [];
          let skipped = 0;
          for (const raw of b.rows as Record<string, any>[]) {
            // 旧格式（第 43 批及以前）：kind=settle、requestId、sid、model、status、inputTokens/outputTokens/cachedTokens、reason
            if (!raw || raw.kind !== "settle" || raw.tid !== t.tid || typeof raw.requestId !== "string" || raw.record) {
              skipped += 1;
              continue;
            }
            const has = Number.isSafeInteger(raw.inputTokens) && raw.inputTokens >= 0;
            const uid = typeof raw.sid === "string" ? (seatUid.get(raw.sid) ?? null) : null;
            const r = rowOf(t, { request_id: raw.requestId, client_request_id: raw.clientRequestId ?? null, at: raw.at, sid: raw.sid, uid, alias: raw.model, upstream_model: raw.upstreamModel ?? null, status: raw.status, outcome: has ? "ok" : /timeout/.test(String(raw.reason ?? "")) ? "timeout" : "upstream_error", usage: has ? { input: raw.inputTokens, cached: raw.cachedTokens ?? 0, output: raw.outputTokens ?? 0, reasoning: 0 } : null, usage_source: has ? "upstream" : "none", latency_ms: raw.latencyMs ?? null, finish_reason: raw.finishReason ?? null }, ctx.plan);
            rows.push({ ...r, backfill: true });
          }
          const fresh = book.append(rows.filter((r) => !book.has(r.request_id)));
          activity.noteLedger(fresh);
          let cleared = false;
          if (b.clear_legacy === true && q.legacy) {
            q.legacy = null;
            cleared = true;
          }
          // 控制台评分第二轮 P3-E：补录会改客户的已用与账单——客户操作记录记一条（补录行数、金额（微元）、是否清掉旧口径），访问记录只有“成功”不够
          if (fresh.length || cleared)
            audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "usage.backfill", target: t.tid, result: "ok", detail: { rows: fresh.length, cost_micro: fresh.reduce((n, r) => n + (r.cost_micro ?? 0), 0), legacy_cleared: cleared ? 1 : 0 } });
          return { ok: true, accepted: fresh.length, duplicates: rows.length - fresh.length, skipped, legacy_cleared: cleared, tenant: tenantRow(t) };
        },
      };
    if (method === "GET" && p === "/v1/ops/usage/records")
      return read("usage.records", () => {
        const r = book.query(usageQuery(qs, 200));
        return { records: r.rows.map(usageRowView), next: r.next };
      }, "usage.read");
    if (method === "GET" && p === "/v1/ops/usage/records.csv")
      return read("usage.export", (): CsvOut => {
        const f = usageQuery(qs, 200);
        const rows: UsageRow[] = [];
        let cursor: string | undefined;
        for (let i = 0; i < 500 && rows.length < 100_000; i++) {
          const r = book.query({ ...f, limit: 200, ...(cursor ? { cursor } : {}) });
          rows.push(...r.rows);
          if (!r.next) break;
          cursor = r.next;
        }
        const head = ["时间", "请求编号", "客户端请求编号", "上游请求编号", "律所", "账号", "成员", "设备", "模型别名", "上游", "上游型号", "结果", "状态码", "输入token", "缓存token", "输出token", "用量来源", "售价金额(元)", "成本(元)", "价目版本", "耗时(毫秒)", "尝试次数", "计费说明", "估算token(不计费)", "重试自", "计价依据", "计价键", "加价倍率", "未命中输入token", "缓存写入token(5分钟)", "缓存写入token(1小时)", "推理token", "估算售价(元,待对账)", "估算成本(元,待对账)"];
        return { __csv: csv(head, rows.map((r) => [r.at, r.request_id, r.client_request_id, r.upstream_request_id, tenants.get(r.tid)?.name ?? r.tid, r.aid ? ((accounts.get(r.aid) ? emailOf(accounts.get(r.aid)!) : null) ?? r.aid) : "", r.uid, r.dev, r.alias, r.provider, r.upstream_model, r.outcome, r.status, r.usage?.input ?? "", r.usage?.cached ?? "", r.usage?.output ?? "", r.usage_source, r.value_micro === null ? "" : cny(r.value_micro), r.cost_micro === null ? "" : cny(r.cost_micro), r.price_version, r.latency_ms, r.attempts.length, billingNote(r), (r.partial_usage ?? r.est_usage) ? (r.partial_usage ?? r.est_usage)!.input + (r.partial_usage ?? r.est_usage)!.output : "", r.retry_of ?? "", r.price_basis ?? "", r.price_key ?? "", r.markup ?? "", r.billed?.uncached ?? "", r.billed?.cache_write_5m ?? "", r.billed?.cache_write_1h ?? "", r.billed?.reasoning ?? r.usage?.reasoning ?? "", typeof r.est_value_micro === "number" ? cny(r.est_value_micro) : "", typeof r.est_cost_micro === "number" ? cny(r.est_cost_micro) : ""])), filename: `usage-${f.from}-${f.to}.csv` };
      }, "usage.read");
    // ─── 计费 ───
    if (method === "GET" && (p === "/v1/ops/billing" || p === "/v1/ops/billing.csv")) {
      const month = qs.get("period") ?? periodBounds("month", now()).key;
      if (!/^\d{4}-\d{2}$/.test(month)) throw new CpError(400, "period_invalid", "period 须为 YYYY-MM");
      return read(p.endsWith(".csv") ? "billing.export" : "billing.read", () => {
        const rows = [...tenants.values()].map((t) => billRow(t, month)).sort((x, y) => (y.revenue_cny ?? 0) - (x.revenue_cny ?? 0) || y.requests - x.requests);
        const add = (k: keyof (typeof rows)[number]) => rows.reduce<number | null>((s2, r) => (typeof r[k] === "number" ? (s2 ?? 0) + (r[k] as number) : s2), null);
        const totals = { seat_fee_cny: add("seat_fee_cny"), boost_fee_cny: add("boost_fee_cny"), revenue_cny: add("revenue_cny"), value_cny: add("value_cny"), cost_cny: add("cost_cny"), margin_cny: add("margin_cny"), requests: add("requests"), tokens: add("tokens") };
        if (p.endsWith(".csv")) return { __csv: csv(["律所", "租户编号", "套餐", "席位", "席位单价(元)", "席位费(元)", "加量(%)", "加量费(元)", "应收(元)", "用量价值(元)", "成本(元)", "毛利(元)", "请求数", "token"], rows.map((r) => [r.name, r.tid, r.plan.label, r.seats, r.seat_price_cny, r.seat_fee_cny, r.boost_pct, r.boost_fee_cny, r.revenue_cny, r.value_cny, r.cost_cny, r.margin_cny, r.requests, r.tokens])), filename: `billing-${month}.csv` } satisfies CsvOut;
        return { period: month, priced: catalog.plans.some((x) => x.seat_price_cny !== null), rows, totals };
      }, "billing.read");
    }
    // ─── V55 D5：合同与结算单（跨客户） ───
    if (method === "GET" && p === "/v1/ops/contracts")
      return read("billing.contracts", () => {
        const rows = [...tenants.values()].filter((t) => t.billing && (t.billing.contracts.length || t.billing.refunds.length)).map((t) => {
          const v = firmBilling.opsView(t);
          const open = v.statements.filter((x) => x.owed_cny > 0);
          const ended = v.contracts.filter((x) => x.ended && refundLeft(x.ended) > 0);
          return { tid: t.tid, name: t.name ?? t.tid.slice(4), contract: v.contract ? { no: v.contract.no, start: v.contract.start, end: v.contract.end, seats: v.contract.seats, settle: v.contract.settle, overage: v.contract.overage } : null, seats_opened: t.seats, due: v.due.map((x) => ({ ref: x.ref, kind: x.kind, title: x.title, amount_cny: x.amount_cny })), open: open.length, open_cny: Math.round(open.reduce((n, x) => n + x.owed_cny, 0) * 100) / 100, refund_left_cny: Math.round(ended.reduce((n, x) => n + refundLeft(x.ended!), 0) * 100) / 100, seats_after_contract: !v.contract && v.contracts.length > 0 && !v.contracts.some((x) => x.start > dayOf(now())) && tenantStatus(t) === "active" ? t.seats : null, upstream_pct: firmBilling.upstreamPending(t), pending_refunds: firmBilling.pendingRefunds(t), suggest_seats: v.suggest_seats?.seats ?? null };
        });
        return { rows, without_contract: [...tenants.values()].filter((t) => kindOf(t) === "team" && !firmBilling.active(t)).length };
      }, "billing.read");
    if (method === "GET" && (p === "/v1/ops/statements" || p === "/v1/ops/statements.csv"))
      return read(p.endsWith(".csv") ? "billing.statements_export" : "billing.statements", () => {
        const status = qs.get("status");
        if (status && !(STATEMENT_STATUSES as readonly string[]).includes(status)) throw new CpError(400, "status_invalid", "没有这种状态");
        const rows = [...tenants.values()].flatMap((t) => firmBilling.state(t).statements.map((x) => firmBilling.statementOut(t, x))).filter((x) => !status || x.status === status).sort((x, y) => (x.issued_at < y.issued_at ? 1 : -1));
        if (p.endsWith(".csv")) return { __csv: csv(["结算单号", "客户", "租户编号", "合同编号", "项目", "期间起", "期间止", "金额(元)", "状态", "出单日", "发票号", "开票日", "收款日", "实收(元)", "应收(元)", "作废原因"], rows.map((x) => [x.no, x.tenant_name, x.tid, x.contract_no, x.title, x.from, x.to, x.amount_cny, { issued: "待开票", invoiced: "已开票", partial: "收了一部分", paid: "已收款", void: "已作废", none_due: "无需付款" }[x.status], dayOf(Date.parse(x.issued_at)), x.invoice?.no ?? "", x.invoice?.on ?? "", x.payment?.on ?? x.received?.at(-1)?.on ?? "", x.received_cny || "", x.payable_cny, x.void?.reason ?? ""])), filename: `statements-${dayOf(now())}.csv` };
        return { rows: rows.slice(0, 1000), total: rows.length };
      }, "billing.read");
    // ─── 系统 ───
    // 平台访问记录：每个请求先记“已请求”再记结果，这里只列结果（成功 / 被拒），最近的在前；被拒的在鉴权前就记、没有“已请求”那一条。
    // 两份留存合并去重（同一条记录在两份里是同一个对象），按时间排、同一时刻保持写入顺序
    // 第 76 批（C-1）：“对象”“律所”两列写人名 / 客户名——按对象编号的类型只读反查现有状态，不改记录本身（文件与内存里仍只有编号）。
    // 名字按查看人的权限给（看访问记录本来就要 staff.manage）：人、席位、电脑、团队邀请、开通码要 account.read，客户名与套餐名要 tenant.read；
    // 查不到（已删）或没有权限就不给，界面照旧显示编号
    const accessNamer = (perms: readonly CpPermission[]) => {
      const canAcc = perms.includes("account.read");
      const canTen = perms.includes("tenant.read");
      const memo = new Map<string, string | null>();
      const holders = new Map<string, Map<string, string>>();
      const tenantName =(tid: string | null | undefined): string | null => (tid && canTen ? (tenants.get(tid)?.name ?? null) : null);
      const resolve = (r: CpOpsAccessRecord): string | null => {
        const id = r.target;
        if (!id) return null;
        const sx = staff.get(id);
        if (sx) return `平台人员 · ${sx.name}`;
        if (id.startsWith("ten_")) return tenantName(id);
        if (id.startsWith("acc_")) return canAcc ? (accounts.get(id)?.name ?? null) : null;
        if (r.action.startsWith("plan.")) return canTen ? ((pl) => (pl ? `套餐 · ${pl.label}` : null))(catalog.plans.find((x) => x.id === id)) : null;
        const t = r.tid ? tenants.get(r.tid) : undefined;
        if (!t || !canAcc) return null;
        if (id.startsWith("seat_")) {
          if (!holders.has(t.tid)) holders.set(t.tid, seatHoldersOf(t));
          return seatLabel(t, id, true, () => holders.get(t.tid)!);
        }
        if (id.startsWith("tiv_")) return ((inv) => (inv ? `${inv.name}（团队邀请）` : null))(t.team_invites?.get(id));
        if (id.startsWith("act_")) return ((ac) => (ac?.member.name ? `${ac.member.name}（开通码）` : null))(t.activations.get(id));
        const d = id.startsWith("fp:") ? [...t.devices.values()].find((x) => certFingerprint(x.cert) === id.slice(3)) : t.devices.get(id);
        return d ? `${d.name ?? "电脑"} · ${accountOfMember(t.tid, d.cert.memberId)?.name ?? "成员"}` : null;
      };
      const targetName = (r: CpOpsAccessRecord): string | null => {
        const key = `${r.action}|${r.tid ?? ""}|${r.target ?? ""}`;
        if (!memo.has(key)) memo.set(key, resolve(r));
        return memo.get(key)!;
      };
      return { targetName, tenantName };
    };
    const accessLogView = (perms: readonly CpPermission[]) => {
      const seen = new Set<CpOpsAccessRecord>();
      const rows: CpOpsAccessRecord[] = [];
      for (const r of [...accessNotable, ...accessRecent]) if (r.result !== "requested" && !seen.has(r)) (seen.add(r), rows.push(r));
      const nm = accessNamer(perms);
      return rows
        .map((r, i) => ({ r, i, t: Date.parse(r.at) || 0 }))
        .sort((a, b) => b.t - a.t || b.i - a.i)
        .map(({ r }) => ((tn, gn) => ({ at: r.at, action: r.action, operator: r.operator, email: r.email ?? null, tid: r.tid, ...(tn ? { tenant_name: tn } : {}), target: r.target, ...(gn ? { target_name: gn } : {}), result: r.result, ...(r.write ? { write: true } : {}), ...(r.sod ? { sod: r.sod } : {}) }))(nm.tenantName(r.tid), nm.targetName(r)));
    };
    // 控制台第三轮 P2-A：访问记录列出平台人员的邮箱与操作轨迹，属于“人员与权限”——只读员（system.read 但没有 staff.manage）看不到，接口回 null 并写明要哪项权限
    if (method === "GET" && p === "/v1/ops/system")
      return {
        perm: "system.read",
        action: "system.read",
        tid: none,
        target: none,
        run: (_b, who) => {
          const all = [...staff.values()];
          const seeLog = who.perms.includes("staff.manage");
          // 第 46 批：控制面不再读运营名册（名册只给 support / relay / notify）；“系统”页显示人员概况
          return { deployment: o.opsInfo?.deployment ?? null, server_version: o.serverVersion ?? null, started_at: startedAt, usage_book: { rows_loaded: book.size, load_errors: book.loadErrors }, roster: null, staff: { total: all.length, active: all.filter((x) => x.status === "active").length, sysadmins: all.filter((x) => x.status === "active" && x.roles.includes("sysadmin")).length }, clients: { min_version: clients.min_version, team_min_version: teamMinVersion }, client_versions: cpMetrics().client_versions, quota_counters: { ...quotaCounts }, access_log: seeLog ? accessLogView(who.perms) : null, ...(seeLog ? { access_log_keep: { routine: ACCESS_RECENT, notable: ACCESS_NOTABLE } } : { access_log_need: "staff.manage" }) };
        },
      };
    // ─── 客户（律所） ───
    if (method === "POST" && p === "/v1/ops/tenants")
      return {
        perm: "tenant.manage",
        action: "tenant.create",
        tid: (b) => (typeof b.tid === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(b.tid) ? b.tid : null),
        target: none,
        run: (b) => {
          const tid = typeof b.tid === "string" ? b.tid : "";
          // 经运营接口开通的租户一律要求开通码（不能再开“知道租户编号即可抢先登记律所根”的口子）
          if (!firmSlugOf(tid)) throw new CpError(400, "tid_not_activatable", "租户编号须为 ten_<律所标识>");
          if (tenants.has(tid)) throw new CpError(409, "tenant_exists", "租户已存在");
          if (b.edition !== "team" && b.edition !== "firm") throw new CpError(400, "edition_invalid", "版本须为 team 或 firm");
          const seats = intIn(b.seats, 1, 10_000, "seats_invalid", "席位数");
          const subscriptionDays = b.subscription_days === undefined ? 365 : intIn(b.subscription_days, 1, 3650, "days_invalid", "订阅天数");
          if (b.points !== undefined) throw new CpError(400, "points_removed", "已取消点数：额度按“席位 × 套餐”计，加量请用加量包（百分比）");
          if (b.plan !== undefined && (typeof b.plan !== "string" || !catalog.plans.some((x) => x.id === b.plan))) throw new CpError(400, "plan_unknown", "套餐不在目录里");
          if (b.accounts_required !== undefined && typeof b.accounts_required !== "boolean") throw new CpError(400, "accounts_required_invalid", "accounts_required 须为 true 或 false");
          if (b.name !== undefined && typeof b.name !== "string") throw new CpError(400, "tenant_name_invalid", "律所名称须为 1–40 个字符");
          const t = ops.createTenant({ tid, edition: b.edition, seats, subscriptionDays, ...(typeof b.plan === "string" ? { plan: b.plan } : {}), ...(typeof b.name === "string" ? { name: b.name } : {}), activationRequired: true, accountsRequired: b.accounts_required !== false });
          return { ok: true, tenant: tenantRow(t) };
        },
      };
    if (method === "GET" && p === "/v1/ops/tenants")
      return { ...read("tenant.list", () => null), run: (_b, who) => ({ tenants: [...tenants.values()].filter((t) => { const k = qs.get("kind"); return k !== "personal" && k !== "team" ? true : kindOf(t) === k; }).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((t) => trimTenantRow(tenantRow(t), who.perms)), hidden: who.perms.includes("billing.read") ? [] : ["billing"] }) };
    // ─── 第 75 批（V49，A3 §5.4）：留存分组与活跃索引重建 ───
    if (method === "GET" && p === "/v1/ops/activity/cohorts")
      return read("activity.cohorts", () => {
        const by = qs.get("by") ?? "activation";
        if (by !== "activation" && by !== "registration") throw new CpError(400, "by_invalid", "by 须为 activation 或 registration");
        const weeks = Math.min(26, Math.max(1, Math.floor(Number(qs.get("weeks") ?? "12")) || 12));
        const s0 = actSnap();
        const cps = cohortPersons(s0);
        return { by, today: dayStr(s0.today), weeks, coverage: coverageOut(), cohorts: by === "activation" ? activationCohorts(cps, s0.today, weeks, s0.ledgerSince) : registrationCohorts(cps, s0.today, weeks, s0.ledgerSince), notes: { d1: "激活日后第 1 天有有效使用", d7: "激活日后第 1～7 天内任一天", d30: "激活日后第 24～30 天内任一天", task_done_14d: "激活后 14 日内首次有效任务完成；分母只含电脑已上报使用统计的人（客户端需新版）；窗口已定稿但这组没人上报过为 { num: 0, den: 0, no_reports: true }", activation_7d: "注册后 7 日内（第 0～6 天）首次有效使用；注册早于账本启用日、运营代建未设密码的空号不进分母", mature: "只给窗口已全部结束的组；没结束为 null（统计中）", ledger: "整周早于账本启用日（coverage.ledger_since）的组不出：没有数据，不是 0 人" } };
      }, "usage.read");
    if (method === "POST" && p === "/v1/ops/activity/rebuild")
      return {
        perm: "settings.manage",
        action: "activity.rebuild",
        tid: none,
        target: none,
        run: () => {
          const r = activity.rebuild(book);
          actMemo = null;
          return { ok: true, ...r };
        },
      };
    // 第 74 批（A9 §5）：客户页的只读聚合——客户行 + 版本 + 负责人 + 要处理的事（ops-customers.ts）；联系人按 account.read、金额按 billing.read 裁剪
    if (method === "GET" && p === "/v1/ops/customers")
      return {
        ...read("customer.list", () => null),
        run: (_b, who) => {
          const t0 = now();
          const canAcc = who.perms.includes("account.read");
          // 第 75 批（V49）：每行带使用事实（activity.ts）与使用类的“要处理的事”
          const snap = actSnap();
          const rows = [...tenants.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((t) => {
            const row = tenantRow(t);
            const mine = [...accounts.values()].filter((a) => a.tid === t.tid);
            const live = mine.filter((a) => a.status === "active");
            const admins = live.filter((a) => a.role === "admin").sort((x, y) => x.created_at.localeCompare(y.created_at));
            const c = kindOf(t) === "personal" ? (mine[0] ?? null) : (admins[0] ?? null);
            // 第 74 批 FX10（M9 / M2）：另给律所根是否登记、要求账号登录、启用的管理员账号数、律所根确认过的在用管理员电脑台数
            const cu = snap.customers.get(t.tid)!;
            const f = { kind: row.kind, status: row.status, created_via: row.created_via, paused: row.paused, alerts_open: row.alerts_open, subscription_until: row.subscription_until, seats: row.seats, seats_used: row.seats_used, member_count: row.member_count, pending_joins: [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade").length, locked_members: live.filter((a) => locked(primaryOf(a), t0) > 0).length, founder_codes_open: [...t.activations.values()].filter((r) => r.kind === "founder" && !r.via_account && redeemable(t, r)).length, no_ai: row.no_ai, accounts_required: row.accounts_required, root_enrolled: row.root_enrolled, admins_active: admins.length, admin_devices: row.admin_devices, root_holders: row.root_holders, root_packages: row.root_packages , usage: cu };
            const edition = customerEdition(row.kind, row.edition);
            return {
              ...trimTenantRow(row, who.perms),
              edition_kind: edition,
              edition_label: EDITION_LABEL[edition],
              contact: c && canAcc ? { aid: c.aid, person: primaryOf(c).aid, name: c.name, phone_masked: phoneOfPerson(c)?.masked ?? null, status: c.status } : null,
              admins: admins.length,
              pending_joins: f.pending_joins,
              unseated: customerUnseated(f),
              locked_members: f.locked_members,
              founder_codes_open: f.founder_codes_open,
              usage: customerUsageOut(cu),
              needs: customerNeeds(f, t0),
            };
          });
          const by = (k: string) => rows.filter((r) => r.edition_kind === k).length;
          // 第 74 批（D-329）：离开团队时云端开的个人工作室（created_via = team_exit）单列计数
          const lab = (k: string) => rows.filter((r) => r.usage.label === k).length;
          return { customers: rows, summary: { total: rows.length, by_edition: { personal: by("personal"), team: by("team"), firm: by("firm") }, team_exit: rows.filter((r) => r.created_via === "team_exit").length, needs: needsSummary(rows), usage: { coverage: coverageOut(), labels: { not_activated: lab("not_activated"), new: lab("new"), dormant: lab("dormant"), declining: lab("declining"), stable: lab("stable"), internal: lab("internal") }, seats_idle: rows.filter((r) => r.usage.seats_idle).length, renewal_risk: rows.filter((r) => r.usage.renewal_risk).length } }, hidden: [...(who.perms.includes("billing.read") ? [] : ["billing"]), ...(canAcc ? [] : ["accounts"])] };
        },
      };
    const m = /^\/v1\/ops\/tenants\/([A-Za-z0-9_-]{1,64})(?:\/(.+))?$/.exec(p);
    if (!m) return null;
    const tid = m[1]!;
    const rest = m[2] ?? "";
    const at = () => tid;
    if (method === "GET" && rest === "")
      return {
        perm: "tenant.read",
        action: "tenant.read",
        tid: at,
        target: none,
        run: (_b, who) => {
          const t = tenantOf(tid);
          const members = new Map<string, { uid: string; member_slug: string; role: string; aid: string | null; email: string | null; name: string | null; seat: { sid: string; revoked_at: string | null } | null; devices: number }>();
          const ensure = (uid: string, role: string) => {
            if (!members.has(uid)) {
              const a = accountOfMember(t.tid, uid);
              const s2 = t.seatsByUser.get(uid);
              members.set(uid, { uid, member_slug: uid.replace(`usr_${t.tid.slice(4)}_`, ""), role, aid: a?.aid ?? null, email: a ? emailOf(a) : null, name: a?.name ?? null, seat: s2 ? { sid: s2.sid, revoked_at: s2.revoked_at } : null, devices: 0, ...(a ? { device_limit: deviceLimitOf(a) } : {}) });
            }
            return members.get(uid)!;
          };
          for (const d of t.devices.values()) if (!d.revoked_at) ensure(d.cert.memberId, d.cert.role).devices += 1;
          for (const a of accounts.values()) if (a.tid === t.tid) ensure(uidOfAccount(a), a.role);
          for (const s2 of t.seatsByUser.values()) ensure(s2.uid, "lawyer");
          // 没有账号的成员（第 44 批之前入组的）不外露成员标识（复核 RA10B-05：可能是姓名拼音），只给席位编号
          const memberList = [...members.values()].map((x) => (x.aid ? x : { ...x, uid: null, member_slug: null }));
          // 第 71 批（V45，B-8）：与总览同一裁剪规则——没有 billing.read 不给金额与账单；没有 account.read 不给成员姓名、邮箱与电脑清单（只给人数与席位）
          const canMoney = who.perms.includes("billing.read");
          const canAcc = who.perms.includes("account.read");
          const hidden = [...(canMoney ? [] : ["billing"]), ...(canAcc ? [] : ["accounts"]), ...(who.perms.includes("usage.read") ? [] : ["usage"])];
          const usage0 = tenantUsage(t) as Record<string, unknown> & { by_account?: Record<string, unknown>[] };
          if (!canAcc && Array.isArray(usage0.by_account)) usage0.by_account = usage0.by_account.map((x) => ({ ...x, aid: null, uid: null, email: null, name: null }));
          // 第三轮（S-04）：usage 按 usage.read 给；没有 billing.read 且按金额计额度时删掉金额
          const usage = trimTenantUsage(usage0, who.perms);
          return {
            hidden,
            tenant: { ...trimTenantRow(tenantRow(t), who.perms), activation_required: t.activation_required === true },
            members: canAcc ? memberList : memberList.map((x) => ({ ...x, aid: null, uid: null, member_slug: null, email: null, name: null })),
            devices: canAcc ? [...t.devices.values()].map((d) => deviceRow(t, d)) : [],
            // 第 71 批（I-4）：待本所管理员批准的入组申请（只读；核对码只在管理员电脑上显示，这里不给）
            join_requests: canAcc
              ? [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade").map((j) => {
                  // 账号登录发起的入组没有成员邀请（activation 查不到）：姓名取账号上的，不露成员标识
                  const acc = [...accounts.values()].find((y) => y.tid === t.tid && y.member_slug === j.member_slug);
                  return { id: j.id, member_name: acc?.name ?? t.activations.get(j.activation_id)?.member.name ?? null, aid: acc?.aid ?? null, created_at: j.created_at };
                })
              : [],
            // 只列创始开通码（运营的事）；律所管理员发的成员邀请码只给计数（复核 RA10B-06）
            activation_codes: [...t.activations.values()].filter((r) => r.kind === "founder" && !r.via_account).map((r) => ({ id: r.id, kind: r.kind, status: r.status, created_at: r.created_at, expires_at: r.expires_at, issued_by: issuerKind(r.created_by) })),
            member_invitations: { total: [...t.activations.values()].filter((r) => r.kind === "member" && !r.via_account).length, open: [...t.activations.values()].filter((r) => r.kind === "member" && !r.via_account && r.status === "open").length },
            // 第 74 批（QB-7）：能否“重置开通”（律所根已登记、没有任何管理员账号）；不能时给原因代码
            activation_reset: ((x) => ({ allowed: x === null, reason: x?.code ?? null }))(activationResetProblem(t)),
            usage,
            bill: canMoney ? billRow(t, periodBounds("month", now()).key) : null,
            license: { issued_at: t.license.issued_at, expires_at: t.license.expires_at },
          };
        },
      };
    // ─── V55 D5：一家客户的合同、结算单、返还。写操作都是危险操作（要复核），并记进客户自己的操作记录 ───
    if (method === "GET" && rest === "contract") return { perm: "billing.read", action: "tenant.contract", tid: at, target: none, run: () => ({ ok: true, ...firmBilling.opsView(tenantOf(tid)) }) };
    const firmAudit = (who: StaffWho, action: string, target: string | null, detail?: Record<string, number>) => audit({ tid, actor: { kind: "ops", id: who.operator }, action, target, result: "ok", ...(detail ? { detail } : {}) });
    if (method === "PUT" && rest === "contract")
      return {
        perm: "billing.manage",
        action: "contract.put",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = tenantOf(tid);
          if (kindOf(t) !== "team") throw new CpError(409, "contract_team_only", "个人工作室不按合同结算：请先升级为团队");
          const x = firmBilling.putContract(t, b, who.operator);
          firmAudit(who, "contract.put", x.contract.id, { seats: x.contract.seats, seats_added: x.seats_added });
          return { ok: true, ...firmBilling.opsView(t) };
        },
      };
    if (method === "GET" && rest === "contract/end-preview") return { perm: "billing.read", action: "contract.end_preview", tid: at, target: none, run: () => ({ ok: true, ...firmBilling.previewEnd(tenantOf(tid), qs.get("id"), qs.get("on")), subscription_until: tenantOf(tid).subscription_until }) };
    // 提前终止：合同止日改成终止日；缺省一并把服务截到那天（全部席位那天起不能用 AI），这一步另要“终止订阅”的权限
    if (method === "POST" && rest === "contract/end")
      return {
        perm: "billing.manage",
        action: "contract.end",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = tenantOf(tid);
          const stop = b.stop_service !== false;
          if (stop && !who.perms.includes("tenant.terminate")) throw new CpError(403, "forbidden", "停止服务须有“终止订阅”的权限：可以先只登记合同终止，再请有权限的同事处理");
          const c = firmBilling.endContract(t, b, who.operator);
          const until = `${c.ended!.on}T23:59:59+08:00`;
          if (stop && Date.parse(t.subscription_until) > Date.parse(until)) {
            c.ended!.service_until_was = t.subscription_until;
            t.subscription_until = iso(Date.parse(until));
            issueLicense(t);
          }
          firmAudit(who, "contract.end", c.id, { refund_fen: Math.round(c.ended!.refund_due_cny * 100), seats: c.seats });
          return { ok: true, ...firmBilling.opsView(t) };
        },
      };
    if (method === "POST" && rest === "contract/end-undo")
      return {
        perm: "billing.manage",
        action: "contract.end_undo",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = tenantOf(tid);
          const had = t.billing?.contracts.find((x) => x.id === b.id)?.ended?.service_until_was ?? null;
          if (had && !who.perms.includes("tenant.terminate")) throw new CpError(403, "forbidden", "恢复服务须有“终止订阅”的权限");
          const x = firmBilling.undoEnd(t, b, who.operator);
          // 终止之后运营又续订或终止过的，以后来的为准，不覆盖
          if (had && t.subscription_until === iso(Date.parse(`${x.was.on}T23:59:59+08:00`))) {
            t.subscription_until = had;
            issueLicense(t);
          }
          firmAudit(who, "contract.end_undo", x.contract.id);
          return { ok: true, ...firmBilling.opsView(t) };
        },
      };
    if (method === "POST" && rest === "contract/refund")
      return {
        perm: "billing.manage",
        action: "contract.refund",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = tenantOf(tid);
          const c = firmBilling.addRefund(t, b, who.operator);
          firmAudit(who, "contract.refund", c.id, { amount_fen: Math.round(c.ended!.refunds.at(-1)!.amount_cny * 100) });
          return { ok: true, ...firmBilling.opsView(t) };
        },
      };
    if (method === "POST" && rest === "contract/upstream")
      return {
        perm: "billing.manage",
        action: "contract.upstream_adjust",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = tenantOf(tid);
          firmAudit(who, "contract.upstream_adjust", firmBilling.adjustUpstream(t, b, who.operator).id);
          return { ok: true, ...firmBilling.opsView(t) };
        },
      };
    if (method === "POST" && rest === "statements")
      return {
        perm: "billing.manage",
        action: "statement.issue",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = tenantOf(tid);
          const x = firmBilling.issue(t, b.ref, who.operator);
          firmAudit(who, "statement.issue", x.id, { amount_fen: Math.round(x.amount_cny * 100) });
          return { ok: true, statement: firmBilling.statementOut(t, x) };
        },
      };
    const stq = /^statements\/(stm_[A-Za-z0-9_-]{16})\/(invoice|payment|void|export)$/.exec(rest);
    if (stq && method === "GET" && stq[2] === "export")
      return { perm: "billing.read", action: "statement.export", tid: at, target: () => stq[1]!, run: () => ({ __file: ((t) => statementFile(t, statementOf(t, stq[1]!, true), qs.get("format") ?? "xlsx"))(tenantOf(tid)) }) };
    if (stq && method === "POST" && stq[2] !== "export")
      return {
        perm: "billing.manage",
        action: `statement.${stq[2]}`,
        tid: at,
        target: () => stq[1]!,
        run: (b, who) => {
          const t = tenantOf(tid);
          const x = firmBilling.act(t, stq[1]!, stq[2] as "invoice" | "payment" | "void", b, who.operator);
          firmAudit(who, `statement.${stq[2]}`, x.id, { amount_fen: Math.round(x.amount_cny * 100) });
          return { ok: true, statement: firmBilling.statementOut(t, x) };
        },
      };
    const rfq = /^refunds\/(rfd_[0-9a-f]{32})\/(approve|reject)$/.exec(rest);
    if (rfq && method === "POST")
      return {
        perm: "billing.manage",
        action: `refund.${rfq[2]}`,
        tid: at,
        target: () => rfq[1]!,
        run: (b, who) => {
          const t = tenantOf(tid);
          const x = firmBilling.decideRefund(t, rfq[1]!, rfq[2] as "approve" | "reject", b, who.operator);
          firmAudit(who, `refund.${rfq[2]}`, x.id, { requests: x.request_ids.length });
          return { ok: true, ...firmBilling.opsView(t) };
        },
      };
    if (method === "GET" && rest === "usage") return { perm: "usage.read", action: "tenant.usage", tid: at, target: none, run: () => ({ tid, issued_at: iso(), ...tenantUsage(tenantOf(tid)) }) };
    // 第 75 批（V49，A3 §4.5）：客户详情“成员使用”与上手漏斗；成员姓名要 account.read
    if (method === "GET" && rest === "activity") return { perm: "tenant.read", action: "tenant.activity", tid: at, target: none, run: (_b, who) => ({ tid, ...tenantActivity(tenantOf(tid), who.perms.includes("account.read")) }) };
    // 第 75 批（V49，A3 §3.6；待拍板 6 缺省）：标为内部 / 测试客户——不进活跃、激活、留存统计（计费照常）；复核 + 进这家客户的审计链
    if (method === "PUT" && rest === "internal")
      return {
        perm: "tenant.manage",
        danger: true,
        action: "tenant.internal_set",
        tid: at,
        target: at,
        run: (b, who) => {
          const t = tenantOf(tid);
          if (Object.keys(b).join(",") !== "internal" || typeof b.internal !== "boolean") throw new CpError(400, "internal_invalid", "只收一个布尔键 internal");
          const before = t.internal === true;
          if (b.internal) t.internal = true;
          else delete t.internal;
          if (before !== b.internal) audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "tenant.internal_set", target: t.tid, result: "ok", detail: { internal: b.internal ? 1 : 0 } });
          actMemo = null;
          return { ok: true, tid: t.tid, internal: t.internal === true };
        },
      };
    // 第 77 批（D-377）：专业数据库检索的开通与数据源；第 78 批：试用租户缺省开通平台库、prodb 设置允许连接的自有订阅库（北大法宝、威科先行）
    if (method === "GET" && rest === "research") return { perm: "tenant.read", action: "tenant.research_read", tid: at, target: none, run: () => ({ tid, research: researchView(tenantOf(tid)) }) };
    if (method === "PUT" && rest === "research")
      return {
        perm: "tenant.manage",
        danger: true,
        action: "tenant.research_set",
        tid: at,
        target: at,
        run: (b, who) => {
          const t = tenantOf(tid);
          const keys = Object.keys(b);
          if (keys.length === 0 || keys.some((k) => k !== "enabled" && k !== "sources" && k !== "prodb" && k !== "office")) throw new CpError(400, "research_invalid", "只收 enabled（布尔）、sources（平台数据源数组）、prodb（允许连接的自有订阅库数组）与 office（通用办公，布尔）");
          if (b.sources !== undefined && b.enabled === undefined) throw new CpError(400, "research_invalid", "改数据源时须同时给 enabled");
          if (b.enabled !== undefined) {
            if (typeof b.enabled !== "boolean") throw new CpError(400, "research_invalid", "enabled 须为布尔");
            const sources0 = b.sources === undefined ? (t.research?.sources ?? ["tianyancha", "yuandian_law"]) : b.sources;
            if (!Array.isArray(sources0) || sources0.length > 2 || sources0.some((x) => x !== "tianyancha" && x !== "yuandian_law"))
              throw new CpError(400, "research_invalid", "sources 只能是 tianyancha、yuandian_law（北大法宝、威科先行是律所自有订阅，用 prodb 设置允许连接）");
            const sources = [...new Set(sources0 as ResearchSource[])];
            if (b.enabled && sources.length === 0) throw new CpError(400, "research_invalid", "开通时至少选一个数据源");
            t.research = { enabled: b.enabled, sources, updated_at: iso(), by: who.operator };
          }
          if (b.prodb !== undefined) {
            if (!Array.isArray(b.prodb) || b.prodb.length > 2 || b.prodb.some((x) => x !== "pkulaw" && x !== "wkinfo")) throw new CpError(400, "research_invalid", "prodb 只能是 pkulaw、wkinfo 的子集");
            t.prodb = { allowed: [...new Set(b.prodb as ("pkulaw" | "wkinfo")[])], updated_at: iso(), by: who.operator };
          }
          if (b.office !== undefined) {
            if (typeof b.office !== "boolean") throw new CpError(400, "research_invalid", "office 须为布尔");
            t.office = { enabled: b.office, updated_at: iso(), by: who.operator };
          }
          const r = researchOf(t);
          const pa = prodbAllowedOf(t);
          audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "tenant.research_set", target: t.tid, result: "ok", detail: { enabled: r.enabled ? 1 : 0, tianyancha: r.sources.includes("tianyancha") ? 1 : 0, yuandian_law: r.sources.includes("yuandian_law") ? 1 : 0, pkulaw: pa.includes("pkulaw") ? 1 : 0, wkinfo: pa.includes("wkinfo") ? 1 : 0, office: officeOf(t).enabled ? 1 : 0 } });
          return { ok: true, tid: t.tid, research: researchView(t) };
        },
      };
    // 第 72 批（控制台 W-3）：运营看这家团队的团队邀请（不含码；码只在发出时给一次）
    if (method === "GET" && rest === "invites") return { perm: "account.read", action: "team.invite_list", tid: at, target: none, run: () => ({ invites: [...(tenantOf(tid).team_invites?.values() ?? [])].sort((x, y) => y.created_at.localeCompare(x.created_at)).map(teamInviteView) }) };
    // 第 71 批（V45，I-5 / B-1）：这家客户的审计记录（运营与律所的操作都在这条链上）；控制台“操作记录”页签用。after = 序号游标，缺省取最近 limit 条
    if (method === "GET" && rest === "audit")
      return {
        perm: "tenant.read",
        action: "tenant.audit",
        tid: at,
        target: none,
        run: (_b, who) => {
          const t = tenantOf(tid);
          const canAcc = who.perms.includes("account.read");
          const head = auditLog.head(tid);
          let limit = Math.min(500, Math.max(1, Number(qs.get("limit") ?? "100") || 100));
          const afterQ = qs.get("after");
          const beforeQ = qs.get("before");
          let from = Math.max(0, head.seq - limit);
          if (afterQ !== null && /^\d{1,9}$/.test(afterQ)) from = Number(afterQ);
          else if (beforeQ !== null && /^\d{1,9}$/.test(beforeQ)) {
            // 往前翻：序号小于 before 的最近 limit 条（控制台“加载更多”）
            const end = Math.max(0, Number(beforeQ) - 1);
            from = Math.max(0, end - limit);
            limit = end - from;
          }
          const raw = limit > 0 ? auditLog.list(tid, from, limit) : [];
          // 第 71 批（第二轮 08 / 第三轮）：操作人与对象给可读名称与类别（kinds），入组申请写成“某某（申请人）”“某某的新电脑 · 入组申请”。
          // 第三轮 S-05：没有 account.read 的人员只拿到“成员”“电脑”这类泛称，设备编号换成 fp:<证书指纹>（与 deviceRow 同口径）
          const labels: Record<string, string> = {};
          const kinds: Record<string, string> = {};
          // 旧席位编号的占用人按整条操作记录认（第二轮 P3-I：原来只看本页，令牌记录不在本页就认不出）；用到再算
          let seatHolders: Map<string, string> | null = null;
          const joinOf = (id: string) => t.joinRequests.get(id) ?? [...t.joinRequests.values()].find((j) => j.activation_id === id || j.device_id === id);
          const nameOfJoin = (j: { member_slug: string; activation_id: string }) => [...accounts.values()].find((y) => y.tid === t.tid && y.member_slug === j.member_slug)?.name ?? t.activations.get(j.activation_id)?.member.name ?? "成员";
          const shown = (id: string): string => {
            if (canAcc) return id;
            const dv = t.devices.get(id);
            if (dv) return `fp:${certFingerprint(dv.cert)}`;
            return joinOf(id)?.device_id === id ? "fp:pending" : id;
          };
          const labelOf = (id: string | null | undefined, asActor: boolean) => {
            if (!id) return;
            const key = shown(id);
            if (labels[key]) return;
            const st = staff.get(id);
            const ac = accounts.get(id);
            const dv = t.devices.get(id);
            const jr = !st && !ac && !dv ? joinOf(id) : undefined;
            if (st) ((labels[key] = `平台人员 · ${st.name}`), (kinds[key] = "staff"));
            else if (ac) ((labels[key] = canAcc ? `${ac.name}（${ac.email}）` : "成员"), (kinds[key] = "account"));
            else if (dv) ((labels[key] = canAcc ? `${dv.name ?? "电脑"} · ${accountOfMember(t.tid, dv.cert.memberId)?.name ?? "成员"}` : "电脑"), (kinds[key] = "device"));
            else if (jr) {
              const nm = canAcc ? nameOfJoin(jr) : null;
              labels[key] = asActor ? (nm ? `${nm}（申请人）` : "申请人") : nm ? `${nm}的新电脑 · 入组申请` : "新电脑 · 入组申请";
              kinds[key] = "join";
            } else if (id.startsWith("seat_")) {
              // 第 76 批（C-1，R48/12d §4）：席位、团队邀请、开通码也给可读名（原先控制台只写“席位”或原样编号）；没有 account.read 只给泛称。
              // 控制台评分第一轮 P2-1：每次分配都换新编号，席位表只留每人当前那一个——旧编号按这条链上占用人自己的记录认（seatHolders），
              // 不在用的标“（已释放）”；编号从不复用，不会写成后来的人
              ((labels[key] = seatLabel(t, id, canAcc, () => (seatHolders ??= seatHoldersOf(t)))), (kinds[key] = "seat"));
            } else if (t.team_invites?.has(id)) {
              ((labels[key] = canAcc ? `${t.team_invites.get(id)!.name}（团队邀请）` : "团队邀请"), (kinds[key] = "invite"));
            } else if (t.activations.has(id)) {
              const nm = canAcc ? t.activations.get(id)!.member.name : null;
              ((labels[key] = nm ? `${nm}（开通码）` : "开通码"), (kinds[key] = "activation"));
            }
          };
          const records = raw.map((r) => {
            labelOf(r.actor?.id, true);
            labelOf(r.target, false);
            return canAcc ? r : { ...r, actor: r.actor ? { ...r.actor, id: shown(r.actor.id) } : r.actor, target: r.target ? shown(r.target) : r.target };
          });
          return { tid, head, records, labels, kinds, from };
        },
      };
    if (method !== "POST") return null;
    // ─── 第 72 批（契约 §8）：运营手动分配席位、代办升级团队、代发团队邀请 ───
    const sa = /^seats\/(acc_[A-Za-z0-9_-]{16})\/assign$/.exec(rest);
    if (sa)
      return {
        perm: "device.revoke",
        action: "seat.assign",
        tid: at,
        target: () => sa[1]!,
        run: (_b, who) => {
          const t = tenantOf(tid);
          const x = requireMemberOf(t, sa[1]!);
          const rec = assignSeat(t, x);
          audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "seat.assign", target: rec.sid, result: "ok" });
          return { ok: true, seat: { sid: rec.sid, assigned_at: rec.assigned_at }, account: accountRow(x) };
        },
      };
    if (rest === "upgrade-team")
      return {
        perm: "tenant.manage",
        danger: true,
        action: "workspace.upgrade_team",
        tid: at,
        target: at,
        run: (b, who) => {
          const t = tenantOf(tid);
          const detail = upgradeTeam(t, b.name);
          audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "workspace.upgrade_team", target: t.tid, result: "ok", detail });
          return { ok: true, tenant: tenantRow(t) };
        },
      };
    // ─── 第 72 批（控制台 W-3，D-306 第 2 条）：运营代团队管理员改角色、移出成员、撤回团队邀请（与本所同一逻辑与约束；审计 actor=ops） ───
    const om = /^members\/(acc_[A-Za-z0-9_-]{16})\/(role|remove)$/.exec(rest);
    if (om)
      return {
        perm: "account.manage",
        // 产品评分：改角色（含提为管理员）同样是改客户团队结构的危险操作——须复核
        danger: true,
        action: om[2] === "remove" ? "team.member_remove" : "account.role",
        tid: at,
        target: () => om[1]!,
        run: (b, who) => {
          const t = tenantOf(tid);
          if (kindOf(t) !== "team") throw new CpError(409, "team_only", "个人工作室没有团队成员可管理");
          const x = requireMemberOf(t, om[1]!);
          if (om[2] === "remove") {
            if (lastAdmin(t, x)) throw new CpError(409, "last_admin", "这是本团队最后一名有效管理员，不能移出");
            // 第 74 批（D-316）：与本所管理员移出同一口径（运营代办同样要 waive_handover，审计 actor=ops）
            const ho = handoverGate(x, b);
            const { studio, ...r } = removeMember(t, x, "team_removed");
            if (studio) audit({ ...exitStudioEntry(studio), result: "ok" });
            audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "team.member_remove", target: x.aid, result: "ok", detail: { seat_released: r.seat_released, invites_revoked: r.invites_revoked, ...handoverAudit(ho) } });
            const waived = handoverWaivedEntry(t, { kind: "ops", id: who.operator }, x, ho);
            if (waived) audit({ ...waived, result: "ok" });
            return { ok: true, ...r, handover: ho.report, account: accountRow(x) };
          }
          const role = b.role;
          if (role !== "admin" && role !== "partner" && role !== "lawyer" && role !== "assistant") throw new CpError(400, "role_invalid", "角色须为 admin / partner / lawyer / assistant");
          // 第 74 批（SR3-P1-2）：已停用的最后一个管理员账号同样不能降级
          const blocked = demoteBlocked(t, x, role);
          if (blocked) throw blocked;
          const invRevoked = x.role === "admin" && role !== "admin" ? revokeInvitesBy(t, x) : 0;
          // 第 76 批：角色真的变了 → 他“账号新电脑”的待批准申请作废（申请里是旧角色；本人再登录按新角色申请）
          const joinsVoided = x.role !== role ? voidAccountJoins(t, x, "role_changed") : 0;
          audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "account.role", target: x.aid, result: "ok", detail: { admin: role === "admin" ? 1 : 0, invites_revoked: invRevoked, joins_voided: joinsVoided } });
          x.role = role;
          feedVersion += 1;
          return { ok: true, account: accountRow(x) };
        },
      };
    const oir = /^invites\/(tiv_[A-Za-z0-9_-]{16})\/revoke$/.exec(rest);
    if (oir)
      return {
        perm: "account.manage",
        action: "team.invite_revoke",
        tid: at,
        target: () => oir[1]!,
        run: (_b, who) => {
          const t = tenantOf(tid);
          const r = t.team_invites?.get(oir[1]!);
          if (!r) throw new CpError(404, "invite_unknown", "没有这份邀请");
          if (inviteStatusOf(r) !== "open") throw new CpError(409, "invite_not_open", "这份邀请已被接受、撤销或已过期");
          r.status = "revoked";
          audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "team.invite_revoke", target: r.id, result: "ok" });
          return { ok: true, invite: teamInviteView(r) };
        },
      };
    if (rest === "invites")
      return {
        perm: "account.manage",
        action: "team.invite_create",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = tenantOf(tid);
          const r = createTeamInvite(t, b, `staff:${who.operator}`);
          audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "team.invite_create", target: r.invite.id, result: "ok" });
          return { ok: true, ...r };
        },
      };
    if (rest === "activation-codes")
      return {
        perm: "activation.issue",
        action: "activation.issue",
        tid: at,
        target: none,
        run: (b) => {
          const slug = b.slug ?? b.member_slug ?? "admin";
          if (typeof slug !== "string") throw new CpError(400, "member_slug_invalid", "成员标识只允许小写字母、数字、下划线与连字符");
          if (b.name !== undefined && typeof b.name !== "string") throw new CpError(400, "member_name_invalid", "成员姓名须为 1–40 个字符");
          const ttlHours = b.ttl_hours === undefined ? undefined : intIn(b.ttl_hours, 1, 14 * 24, "ttl_invalid", "有效小时数");
          tenantOf(tid);
          return { ok: true, ...ops.issueActivationCode(tid, { member: { slug, ...(typeof b.name === "string" ? { name: b.name } : {}) }, ...(ttlHours !== undefined ? { ttlHours } : {}) }) };
        },
      };
    const ac = /^activation-codes\/(act_[A-Za-z0-9_-]{16})\/revoke$/.exec(rest);
    if (ac)
      return {
        perm: "activation.issue",
        action: "activation.revoke",
        tid: at,
        target: () => ac[1]!,
        run: () => {
          // 运营只作废创始开通码；律所管理员发的成员邀请码是律所自己的事（复核 RA10B-06）
          if (tenantOf(tid).activations.get(ac[1]!)?.kind !== "founder") throw new CpError(404, "activation_unknown", "没有这个开通码");
          ops.revokeActivationCode(tid, ac[1]!);
          return { ok: true };
        },
      };
    // 第 74 批（QB-7）：重置开通（卡死律所的恢复出路）——客户运营做（要复核），新的创始开通码仍由开通专员发：两人各做一半，职责分离不变
    if (rest === "activation-reset")
      return {
        perm: "tenant.manage",
        danger: true,
        action: "tenant.activation_reset",
        tid: at,
        target: at,
        run: (b, who) => {
          const t = tenantOf(tid);
          if (b.confirm !== t.tid) throw new CpError(400, "confirm_mismatch", "请再输入一次这家客户的编号以确认");
          const why = activationResetProblem(t);
          if (why) throw new CpError(409, why.code, why.message);
          const n = resetActivation(t, who.operator);
          audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "tenant.activation_reset", target: t.tid, result: "ok", detail: n });
          return { ok: true, ...n, tenant: tenantRow(t) };
        },
      };
    if (rest === "renew") return { perm: "tenant.manage", action: "license.renew", tid: at, target: none, run: (b) => ({ ok: true, license: ops.renewLicense(tid, intIn(b.days, 1, 3650, "days_invalid", "续订天数")) }) };
    if (rest === "terminate")
      return {
        perm: "tenant.terminate",
        action: "license.terminate",
        tid: at,
        target: none,
        run: () => {
          const license = ops.terminateLicense(tid);
          // 第 74 批（控制台评审 R4）：终止订阅时一并作废还没用过的创始开通码（每张记一条“作废开通码”审计），免得终止后码仍“待使用”
          const open = [...tenantOf(tid).activations.values()].filter((r) => r.kind === "founder" && !r.via_account && (r.status === "open" || r.status === "claimed"));
          for (const r of open) ops.revokeActivationCode(tid, r.id);
          return { ok: true, license, activation_codes_revoked: open.length };
        },
      };
    if (rest === "points") return { perm: "quota.manage", action: "quota.grant", tid: at, target: none, run: () => { throw new CpError(410, "points_removed", "已取消点数：请用加量包（按套餐额度的百分比）"); } };
    if (rest === "boost") return { perm: "quota.manage", action: "quota.boost", tid: at, target: none, run: (b) => { ops.boostQuota(tid, b.pct as number); return { ok: true, tenant: tenantRow(tenantOf(tid)) }; } };
    if (rest === "accounts-required")
      return {
        perm: "tenant.manage",
        action: "accounts.policy",
        tid: at,
        target: none,
        run: (b) => {
          if (typeof b.required !== "boolean") throw new CpError(400, "accounts_required_invalid", "required 须为 true 或 false");
          ops.setAccountsRequired(tid, b.required);
          return { ok: true, tenant: tenantRow(tenantOf(tid)) };
        },
      };
    if (rest === "plan")
      return {
        perm: "tenant.manage",
        action: "plan.change",
        tid: at,
        target: none,
        run: (b) => {
          if (b.plan === undefined && b.seats === undefined) throw new CpError(400, "plan_invalid", "须给出套餐 plan 或席位数 seats");
          if (b.plan !== undefined && typeof b.plan !== "string") throw new CpError(400, "plan_unknown", "套餐不在目录里");
          const seats = b.seats === undefined ? undefined : intIn(b.seats, 1, 10_000, "seats_invalid", "席位数");
          ops.setPlan(tid, { ...(typeof b.plan === "string" ? { plan: b.plan } : {}), ...(seats !== undefined ? { seats } : {}) });
          // 第 56 批：套餐或席位变了，本期总额度随之变——在途租约按新约束重新领
          revokeLeases(tenantOf(tid).quota, now());
          return { ok: true, tenant: tenantRow(tenantOf(tid)) };
        },
      };
    // 第 74 批（验收 B QB-6）：运营取消自己代设的上限——上限是平台（运营 / 旧运营脚本）设的才可取消；律所自己设的仍须律所管理员放宽。危险操作（复核），审计记“设上限（不设上限）”
    if (rest === "cap/clear")
      return {
        perm: "quota.cap",
        danger: true,
        action: "quota.cap_set",
        tid: at,
        target: none,
        run: () => {
          const q = tenantOf(tid).quota;
          if (q.cap_pct === null) return { ok: true, cap_pct: null, unchanged: true };
          const by = q.cap_set_by;
          if (!(by === null || by === "ops" || isStaffId(by) || /^op_[0-9]+$/.test(by))) throw new CpError(409, "cap_set_by_firm", "这条上限是律所自己设的：取消或调高须由律所管理员操作");
          ops.setQuotaCap(tid, null);
          return { ok: true, cap_pct: null };
        },
      };
    if (rest === "cap")
      return {
        perm: "quota.cap",
        action: "quota.cap_set",
        tid: at,
        target: none,
        run: (b) => {
          if (!("cap_pct" in b)) throw new CpError(400, "cap_invalid", "须给出 cap_pct（1–100 的百分比，或 null 表示不设上限）");
          // 运营代设上限只能调低（复核 RA10A-17）：调高或取消律所已设的上限是放宽律所的管控，须律所管理员自己在客户端操作
          const cur = tenantOf(tid).quota.cap_pct;
          if (cur !== null && (b.cap_pct === null || (typeof b.cap_pct === "number" && b.cap_pct > cur))) throw new CpError(409, "cap_raise_by_firm_only", "调高或取消上限须由律所管理员操作");
          ops.setQuotaCap(tid, b.cap_pct as number | null);
          return { ok: true };
        },
      };
    const dv = /^devices\/([^/]{1,200})\/revoke$/.exec(rest);
    if (dv)
      return {
        perm: "device.revoke",
        action: "device.revoke",
        tid: at,
        target: () => dv[1]!,
        run: (b, who) => {
          const t = tenantOf(tid);
          // 第 71 批（V45，B-5）：没有账号的成员，设备行只给证书指纹 fp:<指纹>（复核 RA10B-05）——按指纹找回真实编号再吊销（原先直接 400 编号不合法）
          let id = dv[1]!;
          try {
            id = decodeURIComponent(id);
          } catch {
            /* 原样 */
          }
          if (id.startsWith("fp:")) {
            const hit = [...t.devices.values()].find((d) => `fp:${certFingerprint(d.cert)}` === id);
            if (!hit) throw new CpError(404, "device_unknown", "没有这台电脑");
            id = hit.cert.deviceId;
          }
          ops.revokeDevice(tid, id, { ...(b.cert !== undefined ? { cert: b.cert } : {}), by: who.operator });
          revokeSessions((x) => x.device_id === id && accounts.get(x.aid)?.tid === tid, "device_revoked");
          return { ok: true, directory_version: t.directoryVersion };
        },
      };
    const st = /^seats\/([^/]{1,200})\/revoke$/.exec(rest);
    if (st) {
      let uid = "";
      try {
        uid = decodeURIComponent(st[1]!);
      } catch {
        uid = "";
      }
      // 第 71 批（V45，I-6 / B-4）：也认席位编号——没有账号的成员不外露成员编号，控制台只拿得到席位编号
      if (uid && !tenants.get(tid)?.seatsByUser.has(uid)) uid = [...(tenants.get(tid)?.seatsByUser.values() ?? [])].find((x) => x.sid === uid)?.uid ?? uid;
      return {
        perm: "device.revoke",
        action: "seat.revoke",
        tid: at,
        // 内部访问审计记席位编号（复核 RA10B-18；成员编号不记）
        target: () => tenants.get(tid)?.seatsByUser.get(uid)?.sid ?? null,
        run: () => {
          const t = tenantOf(tid);
          if (!uid) throw new CpError(400, "seat_invalid", "成员编号不合法");
          if (!t.seatsByUser.has(uid)) throw new CpError(404, "seat_unknown", "成员没有席位");
          ops.revokeSeat(tid, uid);
          return { ok: true, directory_version: t.directoryVersion };
        },
      };
    }
    return null;
  };
  const lastDaysBetween = (from: string, to: string): string[] => {
    const out: string[] = [];
    for (let t = Date.parse(`${from}T00:00:00+08:00`); out.length < 400; t += DAY_MS) {
      const d = dayOf(t);
      if (d > to) break;
      out.push(d);
    }
    return out;
  };
  // ─── 第 46 批：平台人员会话（契约 §2）；运营接口鉴权 = Bearer 会话 → 人员 → 角色权限 → 危险操作复核 → 先记访问审计再执行 ───
  /** 平台人员的内部访问审计（中软内部，不进律所流水）：不记密码、验证码与令牌。 */
  const staffAccess = (st: { aid: string; email: string } | null, action: string, result: string, sid?: string, target: string | null = null, source?: string) =>
    opsAccess({ at: iso(), action, operator: st?.aid ?? "-", ...(st ? { email: st.email } : {}), op_key: "session", roster_version: 0, tid: null, target, result, via: "session", ...(sid ? { session: sid.slice(0, 12) } : {}), ...(source ? { source } : {}), write: true });
  const staffAccessQuiet = (...a: Parameters<typeof staffAccess>) => {
    try {
      staffAccess(...a);
    } catch {
      // 失败的尝试本来就被拒了；成功的写不进去由调用方处理
    }
  };
  /** 请求里的会话（成员或人员）。人员会话闲置 30 分钟：每分钟往后推一次。 */
  const anySession = (req: IncomingMessage): { s: SessionRecord; a: AccountRecord | null; st: StaffRecord | null } => {
    const h = req.headers["x-kwl-session"] ?? (typeof req.headers.authorization === "string" ? /^Bearer\s+(kws1\..+)$/i.exec(req.headers.authorization)?.[1] : undefined);
    if (h === undefined) throw new AuthError(401, "session_required", "请先登录");
    const pt = parseSessionToken(Array.isArray(h) ? h[0] : h);
    const x = pt ? sessions.get(pt.sid) : undefined;
    if (!pt || !x || !sameHexStr(x.secret_hash, sha256Hex(pt.secret))) throw new AuthError(401, "session_invalid", "登录已失效，请重新登录");
    if (!isStaffId(x.aid)) {
      const r = sessionOf(req, true)!;
      return { s: r.s, a: r.a, st: null };
    }
    if (!sessionLive(x, now())) throw new AuthError(401, "session_expired", "登录已过期（闲置超过 30 分钟或已满 12 小时），请重新登录");
    const st = staff.get(x.aid);
    if (!st) throw new AuthError(401, "session_invalid", "登录已失效，请重新登录");
    if (st.status !== "active") throw new AuthError(403, "account_disabled", "账号已停用，请联系系统管理员");
    const t0 = now();
    if (t0 - Date.parse(x.last_seen_at) > 60_000) {
      x.last_seen_at = iso(t0);
      x.idle_expires_at = iso(Math.min(t0 + STAFF_SESSION_IDLE_MS, Date.parse(x.abs_expires_at)));
    }
    return { s: x, a: null, st };
  };
  const staffRow = (x: StaffRecord) => ({ ...staffView(x, consoleMfa), locked: locked(x, now()) > 0, sessions_active: liveSessionsOf(x.aid).length });
  const activeSysadmins = (exceptAid?: string) => [...staff.values()].filter((x) => x.status === "active" && x.roles.includes("sysadmin") && x.aid !== exceptAid);
  const newStaffRecord = (x: { email: string; name: string; roles: PlatformRole[]; by: string; pw?: ReturnType<typeof hashPassword> | null }): StaffRecord => {
    const rec: StaffRecord = { aid: newId("stf"), email: x.email, name: x.name.trim(), roles: [...x.roles], status: "active", disabled_reason: null, pw: x.pw ?? null, pw_changed_at: x.pw ? iso() : null, created_at: iso(), created_by: x.by, last_login_at: null, failed: { count: 0, first_at: null, locked_until: null } };
    staff.set(rec.aid, rec);
    staffByEmail.set(rec.email, rec.aid);
    return rec;
  };
  const staffOf = (aid: string): StaffRecord => {
    const x = staff.get(aid);
    if (!x) throw new CpError(404, "staff_unknown", "没有这位平台人员");
    return x;
  };
  const staffSessionView = (x: SessionRecord, cur: string | null) => ({ ...sessionView(x, cur), reauth_until: x.reauth_until ?? null, restricted: ((st) => (st ? staffRestriction(x, st) : null))(staff.get(x.aid)) });
  const staffAuthResult = (st: StaffRecord, token: string, x: SessionRecord) => ({
    ok: true,
    kind: "staff" as const,
    session_token: token,
    session: { sid: x.sid, kind: x.kind, idle_expires_at: x.idle_expires_at, restricted: staffRestriction(x, st) },
    account: staffView(st, consoleMfa),
  });
  /**
   * 平台人员登录：邮箱 + 密码正确即发会话，但没过第二因素的会话受限（V55 G0①：只能验证 / 绑定、看本人、退出）；不按来源 IP 限制（D-218）。
   * 另有：按来源每分钟限流（authRoute）、10 次错 / 15 分钟锁 15 分钟、停用即拒、只许网页、访问审计写不进去即不发会话。
   */
  const staffLogin = (res: ServerResponse, st: StaffRecord, b: Record<string, unknown>, src: string) => {
    const lk = locked(st, now());
    if (lk) {
      staffAccessQuiet(st, "staff.login", "rejected:account_locked", undefined, null, src);
      throw new CpError(423, "account_locked", `密码错误次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试`, { retry_after_s: lk });
    }
    if (!verifyPassword(b.password, st.pw)) {
      noteFailure(st, now());
      persistNow();
      staffAccessQuiet(st, "staff.login", "rejected:auth_invalid", undefined, null, src);
      throw new CpError(401, "auth_invalid", st.pw ? "邮箱或密码不正确" : "这个账号还没有设置密码：请用系统管理员给你的设置码设置密码");
    }
    // 人员专属的拒绝都在密码核对之后（不让人据此判断某个邮箱是不是平台人员）
    if (st.status !== "active") throw new CpError(403, "account_disabled", "账号已停用，请联系系统管理员");
    if (clientInfo(b.client).platform !== "web") throw new CpError(403, "staff_client_forbidden", "平台人员账号只能在网页控制台登录，不能登录桌面客户端");
    st.failed = { count: 0, first_at: null, locked_until: null };
    st.last_login_at = iso();
    const { token, rec } = newSession(st, "web", null, b.client);
    try {
      staffAccess(st, "staff.login", "ok", rec.sid, null, src);
    } catch {
      sessions.delete(rec.sid);
      throw new CpError(503, "ops_access_log_unavailable", "访问审计写不进去，暂时不能登录");
    }
    return send(res, 200, staffAuthResult(st, token, rec));
  };
  const OPS_LOGIN_GONE = new Set(["/v1/ops/login", "/v1/ops/logout", "/v1/ops/password"]);
  const opsRoute = async (req: IncomingMessage, res: ServerResponse, method: string, path: string, p: string, raw: string): Promise<void> => {
    // 运营路径按请求行原样匹配（不认点段与编码）：生产入口按原样路径判断来源网段，规范化后才落到运营路由的写法一律不认。GET 可带查询串
    const qi = path.indexOf("?");
    const pathOnly = qi < 0 ? path : path.slice(0, qi);
    if (pathOnly !== p || (qi >= 0 && method !== "GET")) throw new CpError(404, "not_found", "没有这条路由");
    if (OPS_LOGIN_GONE.has(p)) throw new CpError(410, "ops_login_removed", "运营登录已并入统一账号：请在控制台用邮箱和密码登录");
    // 第 53 批（D-218）：不按来源 IP 限制——鉴权只看平台人员会话与角色权限
    let cur: ReturnType<typeof anySession>;
    try {
      cur = anySession(req);
    } catch (e) {
      return authErr(e);
    }
    if (!cur.st) throw new CpError(403, "staff_required", "这是平台运营功能，律师账号不能使用");
    const { s, st } = cur;
    const perms = permsOf(st.roles);
    const who: StaffWho = { operator: st.aid, email: st.email, perms, sid: s.sid };
    denyRestricted(staffRestriction(s, st));
    if (method === "GET" && p === "/v1/ops/me") return send(res, 200, { ok: true, kind: "staff", account: staffView(st, consoleMfa), session: staffSessionView(s, s.sid) });
    const spec = opsSpec(method, p, new URLSearchParams(qi < 0 ? "" : path.slice(qi + 1)));
    if (!spec) throw new CpError(404, "not_found", "没有这条路由");
    // 第 75 批（A2）：系统管理员持有全部权限，“开通租户 ⟂ 发开通码”的职责分离对他不再由角色表保证——这两类写操作改为一律要复核，访问审计标 sod
    const sod = method !== "GET" && sodOverride(perms, spec.perm);
    const base = { action: spec.action, operator: st.aid, email: st.email, op_key: "session", roster_version: 0, via: "session" as const, session: s.sid.slice(0, 12), ...(sod ? { sod: "admin_override" as const } : {}), ...(method !== "GET" ? { write: true as const } : {}) };
    // 控制台评审 P2-10：被拒的记录也写租户——只取路径里能定的（spec.tid 传空请求体：路径参数照取，开通时写在请求体里的拿不到就是 null）；
    // 请求体此时不解析（先鉴权后解析，复核 RA10B-21）
    const tidFromPath = (): string | null => {
      try {
        return spec.tid({}) ?? null;
      } catch {
        return null;
      }
    };
    // 控制台评分第二轮 P3-D：被拒的记录同样写对象——只取路径里能定的（账号、席位等编号在路径里；写在请求体里的拿不到就是 null）
    const targetFromPath = (): string | null => {
      try {
        return spec.target({}) ?? null;
      } catch {
        return null;
      }
    };
    const reject = (code: string, err: CpError): never => {
      try {
        opsAccess({ at: iso(), ...base, tid: tidFromPath(), target: targetFromPath(), result: `rejected:${code}` });
      } catch {
        // 本来就拒绝
      }
      throw err;
    };
    // 先鉴权（权限、复核）后解析请求体（复核 RA10B-21）
    if (spec.perm !== null && !perms.includes(spec.perm)) reject("perm_denied", new CpError(403, "perm_denied", "没有这项权限：请联系系统管理员调整你的角色", { need: spec.perm }));
    const danger = sod || (spec.danger ?? (method !== "GET" && spec.perm !== null && DANGER_PERMISSIONS.has(spec.perm)));
    if (danger && !(s.reauth_until && Date.parse(s.reauth_until) > now())) reject("reauth_required", new CpError(401, "reauth_required", "这是敏感操作：请重新输入密码确认后再试"));
    const b = method === "GET" ? {} : parseJson(raw);
    const rec = { ...base, tid: spec.tid(b), target: spec.target(b) };
    // 先记“已请求”：记不进去即不执行（读操作只有这一处审计）
    try {
      opsAccess({ at: iso(), ...rec, result: "requested" });
    } catch {
      throw new CpError(503, "ops_access_log_unavailable", "运营访问审计写不进去");
    }
    let out: unknown;
    try {
      out = asOperator(st.aid, () => spec.run(b, who));
      // 第 62 批：短信“测试连接”“发送测试短信”要等短信平台（异步）；其余运营路由仍是同步的
      if (out instanceof Promise) out = await out;
    } catch (e) {
      try {
        opsAccess({ at: iso(), ...rec, result: `rejected:${e instanceof CpError || e instanceof QuotaError || e instanceof RoutingError || e instanceof PlanError || e instanceof RegError ? e.code : "error"}` });
      } catch {
        // 结果补记不进去：“已请求”一条已在
      }
      throw e;
    }
    try {
      opsAccess({ at: iso(), ...rec, result: "ok" });
    } catch {
      // 同上
    }
    if (out && typeof out === "object" && "__csv" in (out as object)) return sendCsv(res, out as CsvOut);
    if (out && typeof out === "object" && "__file" in (out as object)) {
      const f = (out as { __file: { type: string; filename: string; body: Buffer } }).__file;
      return sendFile(res, f.type, f.filename, f.body);
    }
    if (out && typeof out === "object" && "__status" in (out as object)) {
      const { __status, ...rest } = out as { __status: number };
      return send(res, __status, rest);
    }
    send(res, 200, out);
  };
  const sendCsv = (res: ServerResponse, c: CsvOut) => {
    persistNow();
    res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-length": Buffer.byteLength(c.__csv), "cache-control": "no-store", "content-disposition": `attachment; filename="${c.filename.replace(/[^A-Za-z0-9._-]/g, "_")}"` });
    res.end(c.__csv);
  };

  // ─── 第 44 批：账号接口（/v1/auth/*；不需要设备身份，已激活设备登录时可带设备签名把会话绑到本机） ───
  const authErr = (e: unknown): never => {
    if (e instanceof AuthError) throw new CpError(e.status, e.code, e.message, e.extra);
    throw e;
  };
  /** 被拒的尝试（动态码输错等）也进本所操作记录，与其他被拒记录同一限速（不让人撑大流水）。 */
  const appendRejected = (a: AccountRecord, action: string, result: string): void => {
    const e = { tid: a.tid, actor: { kind: "account" as const, id: a.aid }, action, target: a.aid };
    try {
      if (rejectedAllowed(e)) auditLog.append({ ...e, result }, iso());
    } catch {
      // 记不进去不改变“已拒绝”
    }
  };
  const accountMark = (res: ServerResponse, a: AccountRecord, action: string) => auditCtx.set(res, { entry: { tid: a.tid, actor: { kind: "account", id: a.aid }, action, target: a.aid }, written: false });
  /** 客户端最低版本（契约 §2.5）：桌面客户端带的版本低于它 → 426；网页与没报版本的不拦。 */
  const minVersionGate = (client: unknown): void => {
    const c = clientInfo(client);
    if (!clients.min_version || c.platform === "web" || !c.version) return;
    if (compareVersion(c.version, clients.min_version) < 0) throw new CpError(426, "client_outdated", `客户端版本过旧，请升级到 ${clients.min_version} 或以上`, { min_version: clients.min_version });
  };
  /** 平台人员的 /v1/auth/*（会话已核验）：本人、退出、改密码、吊销会话、复核（只要密码）。 */
  const staffAuthRoute = (res: ServerResponse, method: string, p: string, raw: string, s: SessionRecord, st: StaffRecord): void => {
    const pwOk = (v: unknown): boolean => {
      const lk = locked(st, now());
      if (lk) throw new CpError(423, "account_locked", `尝试次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试`, { retry_after_s: lk });
      return verifyPassword(v, st.pw);
    };
    const failed = (code: string, message: string): never => {
      noteFailure(st, now());
      persistNow();
      staffAccessQuiet(st, `staff.${p.slice("/v1/auth/".length).replace(/\//g, "_")}`, `rejected:${code}`, s.sid);
      throw new CpError(401, code, message);
    };
    const restricted = staffRestriction(s, st);
    if (method === "GET" && p === "/v1/auth/me")
      return send(res, 200, { ok: true, kind: "staff", account: staffView(st, consoleMfa), session: staffSessionView(s, s.sid), sessions: restricted ? [] : liveSessionsOf(st.aid).map((x) => staffSessionView(x, s.sid)), mfa: factorView(st, consoleMfa === "required") });
    if (method === "POST" && p === "/v1/auth/logout") {
      revokeSessions((x) => x.sid === s.sid, "logout");
      staffAccessQuiet(st, "staff.logout", "ok", s.sid);
      return send(res, 200, { ok: true });
    }
    denyRestricted(restricted);
    if (method === "POST" && p === "/v1/auth/password") {
      const b = parseJson(raw);
      if (!pwOk(b.current)) failed("auth_invalid", "当前密码不正确");
      const probs = passwordProblems(b.next, st.email);
      if (probs.length) throw new CpError(400, "password_weak", `密码需要：${probs.join("、")}`, { rules: probs });
      st.pw = hashPassword(String(b.next));
      st.pw_changed_at = iso();
      const n = revokeSessions((x) => x.aid === st.aid && x.sid !== s.sid, "password_changed");
      staffAccessQuiet(st, "staff.password_change", "ok", s.sid);
      return send(res, 200, { ok: true, other_sessions_revoked: n });
    }
    const sr = /^\/v1\/auth\/sessions\/(ses_[A-Za-z0-9_-]{16})\/revoke$/.exec(p);
    if (method === "POST" && sr) {
      const x = sessions.get(sr[1]!);
      if (!x || x.aid !== st.aid) throw new CpError(404, "session_unknown", "没有这个登录");
      revokeSessions((y) => y.sid === x.sid, "user_revoked");
      return send(res, 200, { ok: true });
    }
    if (method === "POST" && p === "/v1/auth/reauth") {
      const b = parseJson(raw);
      if (!pwOk(b.password)) failed("reauth_invalid", "密码不正确");
      if (consoleMfa === "required" && st.second_factor) secondFactorOrThrow(st, b.code, s, (code) => staffAccessQuiet(st, "staff.reauth", `rejected:${code}`, s.sid));
      st.failed = { count: 0, first_at: null, locked_until: null };
      s.reauth_until = iso(now() + REAUTH_MS);
      staffAccessQuiet(st, "staff.reauth", "ok", s.sid);
      return send(res, 200, { ok: true, reauth_until: s.reauth_until });
    }
    if (/^\/v1\/auth\/devices\//.test(p)) throw new CpError(403, "member_only", "平台人员账号没有电脑可解绑");
    if (p === "/v1/auth/phone") throw new CpError(403, "member_only", "平台人员账号没有手机号可绑定");
    throw new CpError(404, "not_found", "没有这条路由");
  };
  /**
   * V55 G0①：核对第二因素，不对就抛（先写盘：失败次数与作废的登录不能被出错回滚撤掉）。两层限制：这次登录错满 5 次作废、要重新输密码；
   * 这个人 15 分钟内累计错 10 次锁 15 分钟（与密码的失败计数分开——密码输对不清它）。
   */
  const secondFactorOrThrow = (h: FactorHolder, code: unknown, s: SessionRecord, onReject: (code: string) => void, totpOnly = false): "totp" | "recovery" => {
    const f = h.second_factor;
    if (!f) throw new CpError(409, "mfa_not_enrolled", "还没有绑定两步验证");
    const lk = locked(f, now());
    if (lk) {
      onReject("mfa_locked");
      throw new CpError(423, "mfa_locked", `动态码错误次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试`, { retry_after_s: lk });
    }
    const how = checkSecondFactor(h, mfaKeys, code, now(), totpOnly);
    if (how) {
      s.mfa_tries = 0;
      return how;
    }
    s.mfa_tries = (s.mfa_tries ?? 0) + 1;
    const left = MFA_SESSION_TRIES - s.mfa_tries;
    if (left <= 0) revokeSessions((x) => x.sid === s.sid, "mfa_failed");
    persistNow();
    onReject("mfa_code_invalid");
    if (left <= 0) throw new CpError(401, "mfa_session_ended", "动态码连续输错 5 次，这次登录已作废：请重新输入密码登录");
    throw new CpError(401, "mfa_code_invalid", `动态码不正确：请输入手机上当前显示的 6 位数字（刚用过的要等下一个），还可以试 ${left} 次`, { attempts_left: left });
  };
  /** /v1/auth/mfa/*（网页会话；平台人员与团队管理员共用）：验证、绑定、换恢复码。 */
  const mfaRoute = (res: ServerResponse, method: string, p: string, raw: string, cur: { s: SessionRecord; a: AccountRecord | null; st: StaffRecord | null }): void => {
    const { s, st } = cur;
    const h: FactorHolder = st ?? primaryOf(cur.a!);
    const needed = st ? consoleMfa === "required" : memberMfaNeeded(cur.a!);
    if (s.kind !== "web" || !needed) throw new CpError(403, "mfa_not_needed", "只有平台人员和团队管理员登录网页控制台需要两步验证");
    const note = (action: string, result: string): void => {
      if (st) staffAccessQuiet(st, `staff.${action}`, result, s.sid);
      else if (result === "ok") accountMark(res, cur.a!, `account.${action}`);
      else appendRejected(cur.a!, `account.${action}`, result);
    };
    const b = method === "POST" ? parseJson(raw) : {};
    const passed = (): void => {
      s.mfa_at = iso();
      // 刚用密码（或短信码）加动态码证明过是本人：同时算复核过
      s.reauth_until = iso(now() + REAUTH_MS);
    };
    if (method === "POST" && p === "/v1/auth/mfa/verify") {
      const how = secondFactorOrThrow(h, b.code, s, (c) => note("mfa_verify", `rejected:${c}`));
      passed();
      note(how === "recovery" ? "mfa_recovery_used" : "mfa_verify", "ok");
      return send(res, 200, { ok: true, method: how, mfa: factorView(h, true) });
    }
    // 已绑定的要先过验证并在 10 分钟内复核过，才能换手机或换恢复码
    if (h.second_factor) {
      denyRestricted(mfaRestriction(s, h, true));
      if (!(s.reauth_until && Date.parse(s.reauth_until) > now())) throw new CpError(401, "reauth_required", "请先重新确认身份");
    }
    if (method === "POST" && p === "/v1/auth/mfa/totp/setup") {
      const secret = beginEnroll(h, mfaKeys, now());
      const who = st ? st.email : (viewOf(cur.a!).email ?? phoneOfPerson(cur.a!)?.masked ?? cur.a!.name);
      return send(res, 200, { ok: true, secret, otpauth_uri: otpauthUri(secret, who), expires_at: iso(now() + MFA_PENDING_MS) });
    }
    if (method === "POST" && p === "/v1/auth/mfa/totp/enable") {
      const again = !!h.second_factor;
      const r = finishEnroll(h, mfaKeys, b.code, now());
      if (r === "setup_required") throw new CpError(409, "mfa_setup_required", "绑定二维码已过期（15 分钟内有效）：请重新生成");
      if (r === "invalid") throw new CpError(401, "mfa_code_invalid", "动态码不正确：请核对手机时间，输入当前显示的 6 位数字");
      passed();
      // 换了第二因素：这个人别处的网页登录一律作废
      const ids = st ? new Set([st.aid]) : personAids(cur.a!);
      revokeSessions((x) => ids.has(x.aid) && x.kind === "web" && x.sid !== s.sid, "mfa_changed");
      note(again ? "mfa_replace" : "mfa_enable", "ok");
      if (!st) noteMfa(cur.a!, `${cur.a!.name}${again ? "更换了" : "绑定了"}两步验证`, `时间 ${new Date(now() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ")}。不是他本人操作的，请立即停用他的账号。`);
      return send(res, 200, { ok: true, recovery_codes: r.codes.map(formatOneTimeCode), mfa: factorView(h, true) });
    }
    if (method === "POST" && p === "/v1/auth/mfa/recovery") {
      if (!h.second_factor) throw new CpError(409, "mfa_not_enrolled", "还没有绑定两步验证");
      const codes = renewRecovery(h, mfaKeys);
      note("mfa_recovery_renew", "ok");
      return send(res, 200, { ok: true, recovery_codes: codes.map(formatOneTimeCode), mfa: factorView(h, true) });
    }
    throw new CpError(404, "not_found", "没有这条路由");
  };
  const authRoute = async (req: IncomingMessage, res: ServerResponse, method: string, path: string, p: string, raw: string): Promise<void> => {
    const src = sourceOf(req);
    // ─── 第 62 批：短信验证码（register = 注册前验证手机号；reset = 用手机号找回密码）。不需要会话 ───
    // 第 63 批：login = 验证码登录（手机号须已绑定账号，否则不发）；bind = 登录后绑定 / 更换手机号（要成员账号会话）
    if (method === "POST" && p === "/v1/auth/sms/send") {
      if (!authAllowed(src, "sms", 5)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = parseJson(raw);
      minVersionGate(b.client);
      const purpose = (b.purpose === undefined ? "register" : b.purpose) as SmsPurpose;
      if (!SMS_PURPOSES.includes(purpose)) throw new CpError(400, "sms_purpose_invalid", "验证码用途须为 register、reset、login 或 bind");
      // 绑定要先核会话（没登录的人不该据此知道手机号是否被占用）
      let binder: AccountRecord | null = null;
      if (purpose === "bind") {
        let cur: ReturnType<typeof anySession>;
        try {
          cur = anySession(req);
        } catch (e) {
          return authErr(e);
        }
        if (cur.st || !cur.a) throw new CpError(403, "member_only", "平台人员账号没有手机号可绑定");
        // 第 72 批：手机号只在主账号（人）上
        binder = primaryOf(cur.a);
      }
      // 第 71 批（V45）：这台已登记的电脑上重新登录——不让律师再输一遍手机号：凭本机设备签名，验证码发到这台电脑所属账号绑定的手机号（应答只给打码号）
      const reloginPhone = purpose === "login" && b.relogin === true ? await reloginPhoneOf(req, path, raw) : null;
      const phone = reloginPhone ?? normalizePhone(b.phone);
      if (!phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
      if (purpose === "login" && sms.enabled && !smsLoginAvailable(sms, smsAllowDryRun)) throw new CpError(503, "sms_login_disabled", "手机号验证码登录暂未开放，请用邮箱和密码登录");
      const mode = smsMode(sms, smsAllowDryRun, purpose);
      if (!mode.ok) throw smsFail(mode.code);
      if (mode.mode === "dry_run" && !dryRunReveals(purpose)) throw new CpError(503, "sms_dry_run_restricted", "测试模式只用于注册验证：登录、找回密码与绑定手机号要先配置真实短信通道");
      const pm = phoneMacOf(phone);
      if (purpose === "register") {
        if (catalog.settings.registration === "closed") throw new CpError(403, "registration_closed", "暂不开放注册，请联系中软开通");
        if (accountByPhone.has(pm)) throw smsProbeReject(src, new CpError(409, "phone_taken", "这个手机号已注册，请直接登录（忘记密码可用手机号找回）"));
      } else if (purpose === "login") {
        // 没注册的手机号不发登录码（不花短信费，律师立刻知道要先注册）；注册发码本来就会回 phone_taken，这里不额外泄露，另有来源每小时查询上限
        const holder = accounts.get(accountByPhone.get(pm) ?? "");
        if (!holder) throw smsProbeReject(src, new CpError(404, "phone_not_registered", PHONE_NOT_REGISTERED));
        // 第 72 批：按人判断——这个人还有可用的工作空间就发
        if (!personActive(holder)) throw smsProbeReject(src, new CpError(403, "account_disabled", "账号已停用，请联系管理员"));
      } else if (purpose === "bind") {
        if (binder!.phone?.mac === pm) throw new CpError(409, "phone_same", "这个手机号已经绑定在你的账号上");
        const other = accountByPhone.get(pm);
        if (other && other !== binder!.aid) throw smsProbeReject(src, new CpError(409, "phone_taken", "这个手机号已绑定在别的账号上：请换一个手机号"));
      }
      smsBudget(pm, src);
      smsIpNote(src);
      const reply = { ok: true, purpose, phone: maskPhone(phone), code_length: sms.code_length, expires_in_s: sms.ttl_minutes * 60, resend_after_s: sms.resend_seconds };
      // 找回密码：手机号没有对应的有效账号时照样回“已发送”（不泄露手机号是否注册），不发短信、不记验证码
      const holder = purpose === "reset" ? accounts.get(accountByPhone.get(pm) ?? "") : undefined;
      if (purpose === "reset" && (!holder || !personActive(holder))) return sendRaw(res, 200, reply);
      const code = newSmsCode(sms.code_length);
      const rec = issueSmsCode(purpose, pm, code);
      const logBase = { at: iso(), purpose, phone: maskPhone(phone), by: null };
      if (mode.mode === "dry_run") {
        // 只在允许 dry-run 的部署（非生产）：验证码随应答返回，不写日志、不发短信
        logSms({ ...logBase, result: "dry_run", code: null, provider_code: null });
        return send(res, 200, { ...reply, dry_run: true, debug_code: code });
      }
      const creds = smsCreds(sms, sealKey);
      if (!creds) {
        reg.smsCodes.delete(rec.id);
        throw smsFail("sms_not_configured");
      }
      // 先落盘再等短信平台（等待期间别的请求失败回滚，不会把这条验证码与额度占用撤掉）
      persistNow();
      const r = await outsideLock(submailSendCode(creds, { to: phone, project: smsProject(sms, purpose)!, code, signName: sms.sign_name!, ttlMinutes: sms.ttl_minutes }, smsOpts));
      // 第 75 批（V49，O-2）：超时 = 不知道发没发出（12-02 线上真实发生：律师收到了码，可码已被删、用不了）。验证码保留、
      // 同号间隔与每日次数照常占用（不放宽），答复如实带 delivery: "unconfirmed"，律师端写“可能已发出，收到即可用；没收到请稍后重试”。
      // 旧客户端不认这一项，按“已发送”显示倒计时与验证码框——收到的码同样能用。明确失败（赛邮云回了错误 / 连不上）才作废验证码
      if (!r.ok && smsDeliveryUnknown(r.code)) {
        logSms({ ...logBase, result: "unconfirmed", code: r.code, provider_code: r.provider_code });
        persistNow();
        return send(res, 200, { ...reply, delivery: "unconfirmed" });
      }
      if (!r.ok) {
        reg.smsCodes.delete(rec.id);
        logSms({ ...logBase, result: "failed", code: r.code, provider_code: r.provider_code });
        persistNow();
        throw smsFail(r.code);
      }
      logSms({ ...logBase, result: "sent", code: null, provider_code: null });
      return send(res, 200, reply);
    }
    if (method === "POST" && p === "/v1/auth/register") {
      if (!authAllowed(src, "register", 10)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = parseJson(raw);
      minVersionGate(b.client);
      const set = catalog.settings;
      if (set.registration === "closed") throw new CpError(403, "registration_closed", "暂不开放注册，请联系中软开通");
      const email = normalizeEmail(b.email);
      if (!email) throw new CpError(400, "email_invalid", "邮箱格式不对");
      if (!validName(b.name)) throw new CpError(400, "name_invalid", "请填写姓名（1–40 个字符）");
      const probs = passwordProblems(b.password, email);
      if (probs.length) throw new CpError(400, "password_weak", `密码需要：${probs.join("、")}`, { rules: probs });
      if (emailTaken(email)) throw new CpError(409, "email_taken", "这个邮箱已注册，请直接登录（忘记密码可找回）");
      // 第 62 批：手机号（策略要求时必填；不要求时也可以填，填了就要验证）
      const phoneIn = typeof b.phone === "string" && b.phone.trim() !== "" ? b.phone : null;
      if (set.phone_required === true && phoneIn === null) throw new CpError(400, "phone_required", "请填写手机号并获取短信验证码");
      const phone = phoneIn === null ? null : normalizePhone(phoneIn);
      if (phoneIn !== null && !phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
      const pm = phone ? phoneMacOf(phone) : null;
      // 第 63 批安全审查：“手机号已注册”放到核对验证码之后——注册验证码只会发给没注册的号，拿不到码的人从这里探不出手机号是否注册
      if (phone && !(typeof b.sms_code === "string" && b.sms_code.trim() !== "")) throw new CpError(400, "sms_code_required", "请填写短信验证码");
      const name = String(b.name).trim();
      let t: TenantRecord;
      let role: AccountRecord["role"];
      let slug: string;
      let via: AccountRecord["created_via"];
      let claim: Record<string, unknown> | null = null;
      // 回给客户端的成员姓名（第 54 批真实联调）：凭成员邀请码注册时用管理员写在邀请上的姓名——新电脑把它算进入组申请的 HMAC，
      // 管理员电脑按本机邀请记录的姓名核对；回成律师注册时自己填的名字，两边一不同，正当申请就显示“在传送中被改动过，不要批准”。
      // 与“直接输入码”的兑换接口（/v1/activation/redeem 回 r.member.name）一致。
      // 第 56 批（真实流程验收）：凭成员邀请码注册的，账号显示名也用邀请上的姓名——原先账号留律师自己填的名字，
      // 同一个人在管理员的成员页叫“李律师”、在用量明细和他自己的界面叫另一个名字。一个成员在本所只有一个名字：管理员批准的那个。
      let memberName = name;
      const hasCode = typeof b.code === "string" && b.code.trim() !== "";
      // 第 72 批（契约 §3.3）：未注册的人凭团队邀请码注册——主账号直接建在该团队（不建个人空间）。码错、过期、已用统一 invite_invalid
      const teamCode = typeof b.team_invite_code === "string" && b.team_invite_code.trim() !== "" ? b.team_invite_code : null;
      if (teamCode && hasCode) throw new CpError(400, "code_conflict", "团队邀请码与开通码不能同时填写");
      let tinv: { t: TenantRecord; r: TeamInviteRecord } | null = teamCode ? findTeamInvite(src, teamCode) : null;
      // 第 62 批：先只查码、不改状态（短信验证码一核对就作废，码不对不能白白耗掉验证码）；核对验证码之后才占用码
      let act: { ht: TenantRecord; r: ActivationRecord } | null = null;
      let inv: InviteCode | null = null;
      if (hasCode) {
        // 开通码（20 位）或邀请码的控制面段（邀请码的本机核对段留在客户端，用于入组申请的 HMAC）
        const code = normalizeActivationCode(b.code);
        if (code) {
          const mac = activationCodeMac(codePepper, code);
          const ix = codeIndex.get(mac);
          const ht = ix ? tenants.get(ix.tid) : undefined;
          const r = ix && ht ? ht.activations.get(ix.id) : undefined;
          if (!ht || !r || r.via_account || !sameHex(r.code_mac, mac) || !redeemable(ht, r)) throw new CpError(400, "code_invalid", "开通码或邀请码不正确或已失效，请向发码人重新获取");
          if (!licenseValid(ht)) throw new CpError(402, "license_expired", "律所订阅已到期，请联系中软开通");
          if (r.kind === "founder" && (ht.root_public_key_pem || [...accounts.values()].some((x) => x.tid === ht.tid && x.role === "admin"))) throw new CpError(400, "code_invalid", "开通码或邀请码不正确或已失效，请向发码人重新获取");
          if (accountOfMember(ht.tid, `usr_${ht.tid.slice(4)}_${r.member.slug}`)) throw new CpError(409, "member_taken", "这份邀请对应的成员已有账号：请用那个账号登录");
          act = { ht, r };
        } else {
          // 第 62 批：平台注册邀请码（12 位，运营按批次发；凭它开一家试用律所）
          const ic = normalizeInviteCode(b.code);
          const c = ic ? reg.inviteByCode(codePepper, ic) : undefined;
          if (!c) throw new CpError(400, "code_invalid", "邀请码或开通码不正确，请核对后重新输入");
          const st = inviteStatus(c, now());
          if (st !== "available") throw new CpError(INVITE_REJECT[st].status, INVITE_REJECT[st].code, INVITE_REJECT[st].message);
          inv = c;
        }
      } else if (set.registration === "code" && !tinv) throw new CpError(403, "code_required", "请输入邀请码或律所发给你的开通码");
      // 短信验证码：通过即作废（一次性）；核对通过之后才说手机号是否已被占用（发码之后被别人抢先注册的少见情形）
      if (phone) consumeSmsCode("register", phone, b.sms_code);
      if (pm && accountByPhone.has(pm)) throw new CpError(409, "phone_taken", "这个手机号已注册，请直接登录（忘记密码可用手机号找回）");
      if (tinv) {
        // 核对验证码之后再看一次（期间被撤销或被别人用掉）
        tinv = findTeamInvite(src, teamCode!, false, phone ? maskPhone(phone) : null);
        t = tinv.t;
        role = tinv.r.role;
        // 安全审查 P2-4：由团队邀请新建的成员身份，成员标识用随机串（不从邮箱派生：成员编号进证书与全所设备目录）
        slug = newMemberSlug(t, null);
        via = "team_invite";
        memberName = tinv.r.name;
      } else if (act) {
        const { ht, r } = act;
        t = ht;
        slug = r.member.slug;
        role = r.kind === "founder" ? "admin" : r.member.role;
        via = r.kind === "founder" ? "founder_code" : "invite_code";
        const secret = newClaimSecret();
        r.status = "claimed";
        r.claim_hash = claimSecretHash(secret);
        r.claimed_at = iso();
        r.first_claimed_at = r.first_claimed_at ?? r.claimed_at;
        r.redeem_count = (r.redeem_count ?? 0) + 1;
        if (r.kind === "member" && r.member.name) memberName = r.member.name;
        claim = { kind: r.kind, tid: t.tid, activation_id: r.id, claim_secret: secret, firm: orgOf(t.tid), member: { slug, name: memberName, role } };
      } else {
        const orgName = typeof b.org_name === "string" && validDisplayName(b.org_name.trim()) ? b.org_name.trim() : `${name}的工作室`.slice(0, 40);
        // 注册邀请码原子占用：与建律所、建账号在同一段同步代码里（没有 await），并发注册时后到的看到“已用完”
        const batch = inv ? reg.batches.get(inv.batch_id) : undefined;
        if (inv) {
          const st = inviteStatus(inv, now());
          if (st !== "available") throw new CpError(INVITE_REJECT[st].status, INVITE_REJECT[st].code, INVITE_REJECT[st].message);
          inv.used += 1;
        }
        try {
          const plan = batch?.plan && catalog.plans.some((x) => x.id === batch.plan) ? batch.plan : set.trial_plan;
          t = viaRoute(() => ops.createTenant({ tid: newFirmTid(email), edition: "team", seats: batch?.trial_seats ?? set.trial_seats, subscriptionDays: batch?.trial_days ?? set.trial_days, plan, name: orgName, activationRequired: true, accountsRequired: true, createdVia: "self" }));
        } catch (e) {
          if (inv) inv.used -= 1;
          throw e;
        }
        role = "admin";
        slug = newMemberSlug(t, email);
        via = "self";
      }
      const aid = newId("acc");
      const a: AccountRecord = {
        aid,
        email,
        name: via === "invite_code" || via === "team_invite" ? memberName : name,
        status: "active",
        disabled_reason: null,
        tid: t.tid,
        member_slug: slug,
        role,
        pw: hashPassword(String(b.password)),
        pw_changed_at: iso(),
        created_at: iso(),
        created_via: via,
        last_login_at: iso(),
        failed: { count: 0, first_at: null, locked_until: null },
        device_limit: null,
        quota_limit: null,
        // 第 62 批：验证过的手机号（存储也打码：HMAC + 打码 + 密文）与注册邀请码
        ...(phone && pm ? { phone: { mac: pm, masked: maskPhone(phone), sealed: sealText(sealKey, phone, `kwl-account-phone/1\n${aid}`), verified_at: iso() } } : {}),
        ...(inv ? { invite_id: inv.id } : {}),
        // 第 74 批（D-329）：试用按人只给一次——自助注册与凭平台注册邀请码注册（都开试用律所）记下时刻；凭团队邀请、开通码、成员邀请码注册的记 null（没领过）
        trial_granted_at: via === "self" ? iso() : null,
      };
      accounts.set(a.aid, a);
      indexAccount(a);
      if (inv) inv.uses.push({ at: iso(), aid: a.aid, tid: t.tid });
      if (tinv) Object.assign(tinv.r, { status: "accepted", accepted_by: a.aid, accepted_at: iso() });
      const kind = clientInfo(b.client).platform === "web" ? "web" : "desktop";
      const { token, rec } = newSession(a, kind, null, b.client);
      const base = { tid: t.tid, firm: orgOf(t.tid), member: { slug, name: memberName, role }, devices_used: 0, device_limit: deviceLimitOf(a) };
      // 网页注册（kind = web）不生成认领凭据：律师之后在客户端登录时才生成（第 47 批，同登录）
      const onb: Onboarding = claim
        ? claim.kind === "founder"
          ? { state: "needs_founder_setup", ...base, claim }
          : { state: "needs_device_join", ...base, device_id: expectedJoinDeviceId(t.tid.slice(4), slug), claim, via: "invite_code" }
        : onboardingOf(a, null, kind !== "web");
      accountMark(res, a, "account.register");
      if (tinv) auditCtx.get(res)!.extra = [{ tid: t.tid, actor: { kind: "account", id: a.aid }, action: "team.invite_accept", target: tinv.r.id }];
      return send(res, 200, authResult(a, token, rec, onb));
    }
    if (method === "POST" && p === "/v1/auth/login") {
      if (!authAllowed(src, "login", 20)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = parseJson(raw);
      minVersionGate(b.client);
      // 第 68 批（V42）：设备签名先于核对验证码 / 密码——签名不成立（设备已移除、未登记、本机时钟偏差）时在这里就答复，
      // 不耗掉一次性的短信验证码、不计密码错误次数；客户端据此改为不带签名再登录一次（换账号时上一个账号的电脑可能已被移除）
      const dev = await optionalDevice(req, path, raw);
      // 第 71 批（V45）：已登记的电脑重新登录用验证码——手机号由本机设备签名对应的账号得出（发码时同一口径），律师只填验证码
      if (b.relogin === true && b.email === undefined && b.phone === undefined) {
        const dt = dev ? tenantOfDevice(dev) : null;
        if (!dev || !dt) throw new CpError(401, "device_auth_missing", "这台电脑还没有登记：请填写手机号获取验证码");
        b.phone = phoneOfDevice(dt, dev);
      }
      // 第 63 批：验证码登录（给 phone + sms_code、不给 email）。核对身份之后与密码登录走同一段代码（设备签名、改绑、onboarding、会话）
      const byPhone = b.email === undefined && typeof b.phone === "string";
      let a: AccountRecord;
      if (byPhone) {
        if (!loginUsable()) throw new CpError(503, "sms_login_disabled", "手机号验证码登录暂未开放，请用邮箱和密码登录");
        const phone = normalizePhone(b.phone);
        if (!phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
        if (!(typeof b.sms_code === "string" && b.sms_code.trim() !== "")) throw new CpError(400, "sms_code_required", "请填写短信验证码");
        // 安全审查：手机号没有账号时与“没有有效验证码”同样回答（是否注册只在发码时说，那里有查询上限）
        const pa = accounts.get(accountByPhone.get(phoneMacOf(phone)) ?? "");
        if (!pa) throw new CpError(400, "sms_code_expired", "验证码已过期或已使用，请重新获取");
        // 一次性：通过即作废；输错计入本码次数（用完作废）。密码锁定不挡验证码登录（持有手机即本人，成功后清零失败计数）
        consumeSmsCode("login", phone, b.sms_code);
        a = pa;
      } else {
        const email = normalizeEmail(b.email);
        const stf = email ? staff.get(staffByEmail.get(email) ?? "") : undefined;
        if (stf) return staffLogin(res, stf, b, src);
        // 第 69 批（V43）：密码登录也认验证过的手机号（律师多数用手机号注册，记得的是手机号）——“邮箱”一栏填的是 11 位手机号时按手机号找账号；
        // 锁定、失败计数、来源限流与邮箱完全相同，找不到与密码错同样回答（不泄露手机号是否注册）。平台人员只认邮箱
        const phoneId = !email && typeof b.email === "string" && !b.email.includes("@") ? normalizePhone(b.email) : null;
        const ea = email ? accounts.get(accountByEmail.get(email) ?? "") : phoneId ? accounts.get(accountByPhone.get(phoneMacOf(phoneId)) ?? "") : undefined;
        if (ea) {
          const lk = locked(ea, now());
          if (lk) throw new CpError(423, "account_locked", `密码错误次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试，或找回密码`, { retry_after_s: lk });
        }
        const ok = verifyPassword(b.password, ea?.pw ?? null);
        if (!ea || !ok) {
          if (ea) {
            noteFailure(ea, now());
            persistNow();
          }
          throw new CpError(401, "auth_invalid", ea && !ea.pw ? "这个账号还没有设置密码：请用管理员给你的设置码设置密码" : phoneId ? "手机号或密码不正确" : "邮箱或密码不正确");
        }
        a = ea;
      }
      // 第 72 批（契约 §2.1）：上面认证的是人（主账号）；进入哪个工作空间按 pickWorkspace（只有一个工作空间时与原来完全相同）
      const person = a;
      a = pickWorkspace(person, dev);
      // 恢复时设备可能验不过，以登录者本人有效的工作空间成员关系选择目标。
      if (!dev && b.recovery_workspace && typeof b.recovery_workspace === "object") {
        const { tid, member_slug } = b.recovery_workspace as Record<string, unknown>;
        const target = typeof tid === "string" && typeof member_slug === "string" ? accountOfMember(tid, `usr_${tid.slice(4)}_${member_slug}`) : undefined;
        if (target && target.tid === tid && target.member_slug === member_slug && target.status === "active" && samePerson(person, target) && tenants.has(target.tid)) a = target;
      }
      // 第 56 批（真实流程验收查出的死路）：凭邀请码注册的账号绑在那份邀请的成员编号上；管理员拒绝了那次申请、重新发邀请后，
      // 新邀请是另一个成员编号——获批的电脑属于“新成员”，账号还绑着“从未入组的旧成员”，登录报“这台电脑已登记为本所另一位成员”，
      // 而同一个邮箱又不能再注册：这个人永远进不来。改绑条件（全部满足）：同一家律所；账号原来的成员从未入组（没有登记过任何设备、
      // 没有席位）；这台已登记的电脑的成员还没有账号；角色一致。信任根不变：电脑是管理员按核对码批准的，账号只是跟到获批的成员上。
      let rebound = false;
      // 第 68 批（安全复核 C-4）：能换账号的客户端（登录体带 account_switch）不再改绑——换人登录成了正常流程，改绑会让同所一位从未入组的同事
      // 在一位没有账号的成员的电脑上“变成”那位成员、打开那位成员的本机档案；这类客户端上本人照常可以按新电脑登记（团队成员经管理员批准），不再是死路
      if (dev && dev.cert.memberId !== uidOfAccount(a) && b.account_switch !== true) {
        const t = tenants.get(a.tid)!;
        const oldUid = uidOfAccount(a);
        const prefix = `usr_${t.tid.slice(4)}_`;
        const neverJoined = ![...t.devices.values()].some((d) => d.cert.memberId === oldUid) && !t.seatsByUser.has(oldUid);
        if (t.devices.get(dev.cert.deviceId) === dev && dev.cert.memberId.startsWith(prefix) && neverJoined && !accountOfMember(t.tid, dev.cert.memberId) && dev.cert.role === a.role) {
          const slug = dev.cert.memberId.slice(prefix.length);
          accountByMember.delete(memberKey(t.tid, oldUid));
          a.member_slug = slug;
          const invited = [...t.activations.values()].find((x) => x.kind === "member" && x.member.slug === slug)?.member.name;
          if (invited) a.name = invited;
          indexAccount(a);
          rebound = true;
        }
      }
      // 第 68 批（V42，D-294）：取消“一台电脑只许一位成员”——签名的设备不是这个账号的（同一台电脑上另一个账号的档案在签名）时，
      // 不再拒绝登录（原 409 device_mismatch），当作没有设备：会话不绑它、onboarding 按这个账号自己的设备策略给出；
      // 这台电脑上若已有这个账号的档案，由客户端打开那个档案（会话在那个档案第一次同步时绑定它自己的设备）
      const own = dev && tenants.get(a.tid)!.devices.get(dev.cert.deviceId) === dev && dev.cert.memberId === uidOfAccount(a) ? dev : null;
      a.failed = { count: 0, first_at: null, locked_until: null };
      a.last_login_at = iso();
      if (person !== a) {
        person.failed = { count: 0, first_at: null, locked_until: null };
        person.last_login_at = a.last_login_at;
      }
      if (person.last_workspace !== a.aid && (person !== a || person.last_workspace !== undefined)) person.last_workspace = a.aid;
      const kind = clientInfo(b.client).platform === "web" ? "web" : "desktop";
      // 第 68 批（安全复核 C-1）：签名的是这台电脑上别的账号的设备时，先不签发入组认领（签发会撤掉这个账号在别的新电脑上等批准的申请）——
      // 这台电脑上可能已有这个账号的档案（客户端直接切过去）；真要为它登记新设备时，客户端再用这次会话调 /v1/auth/onboarding 取认领
      const onb = onboardingOf(a, own, kind !== "web" && !(dev && !own));
      // 第 71 批（D-298）：已登记的电脑只在有名额时（ready）才把会话绑上它；同时登录已满时会话先不绑，由本人选一台退出登录后经 /v1/auth/onboarding 再绑。
      // 判定与绑定在同一段同步代码里（控制面单进程），两台电脑同时登录不会都占上最后一个名额
      const { token, rec } = newSession(a, kind, own && onb.state === "ready" ? own.cert.deviceId : null, b.client);
      if (kind === "desktop" && byPhone) rec.device_recovery = null;
      // 第 68 批（安全复核 C-2）：电脑数已满时给这次会话一张一次性票据（只这一种情况）：凭它免密让一台退出登录或移除一台。第 71 批：已登记的电脑重新登录满额时同样给
      if (onb.state === "device_limit" && kind === "desktop") rec.limit_unbind = 1;
      // 第 66 批（V40）：最近登录（“登录过的电脑”、短时多地判断）
      noteLogin(a, req, "login", own ? own.cert.deviceId : null, b.client);
      accountMark(res, a, byPhone ? "account.login_sms" : "account.login");
      // 改绑的审计随本次应答一起写（send 里“先审计、再落盘、再回复”）：不在最后一道检查之前先记“ok”（云端审计 2-B）
      if (rebound) auditCtx.get(res)!.extra = [{ tid: a.tid, actor: { kind: "account", id: a.aid }, action: "account.rebind", target: a.aid }];
      return send(res, 200, authResult(a, token, rec, onb));
    }
    if (method === "POST" && p === "/v1/auth/password-reset/request") {
      if (!authAllowed(src, "reset", 5)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = parseJson(raw);
      const email = normalizeEmail(b.email);
      const a = email ? accounts.get(accountByEmail.get(email) ?? "") : undefined;
      if (a && o.mailer && a.email && personActive(a)) {
        const c = issueAccountCode(a, "email_reset", 15 * 60_000, null);
        persistNow();
        try {
          await outsideLock(o.mailer.send(a.email, "Kimi Work 法律版：找回密码验证码", `你的验证码是 ${c.code}，15 分钟内有效。如果不是你本人操作，请忽略这封邮件。`));
        } catch {
          // 发送失败不改变应答（不泄露账号是否存在）
        }
      }
      return sendRaw(res, 202, { ok: true, channel: o.mailer ? "email" : "admin", message: o.mailer ? "如果这个邮箱已注册，验证码已发到邮箱（15 分钟内有效）" : "请联系律所管理员或中软客服获取重置码" });
    }
    if (method === "POST" && p === "/v1/auth/password-reset/confirm") {
      if (!authAllowed(src, "reset-confirm", 10)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = parseJson(raw);
      // 第 62 批：用手机号找回（先经 /v1/auth/sms/send purpose=reset 取验证码）。先查密码规则再核对验证码（密码不合格不耗掉验证码）
      if (b.phone !== undefined && b.email === undefined) {
        const phone = normalizePhone(b.phone);
        if (!phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
        const pa = accounts.get(accountByPhone.get(phoneMacOf(phone)) ?? "");
        if (!pa || !personActive(pa)) throw new CpError(400, "sms_code_invalid", "验证码不正确");
        const pp = passwordProblems(b.password, pa.email);
        if (pp.length) throw new CpError(400, "password_weak", `密码需要：${pp.join("、")}`, { rules: pp });
        consumeSmsCode("reset", phone, b.code);
        pa.pw = hashPassword(String(b.password));
        pa.pw_changed_at = iso();
        pa.failed = { count: 0, first_at: null, locked_until: null };
        // 第 72 批：密码是这个人的——撤这个人全部工作空间的会话
        const ids = personAids(pa);
        revokeSessions((x) => ids.has(x.aid), "password_reset");
        accountMark(res, pa, "account.password_reset");
        return send(res, 200, { ok: true });
      }
      const email = normalizeEmail(b.email);
      // 成员账号或平台人员（第 46 批：人员的设置码 / 重置码同一张码表）；停用的人员不能借此重新进来
      const stf = email ? staff.get(staffByEmail.get(email) ?? "") : undefined;
      const a: AccountRecord | StaffRecord | undefined = (email ? accounts.get(accountByEmail.get(email) ?? "") : undefined) ?? (stf && stf.status === "active" ? stf : undefined);
      const code = normalizeOneTimeCode(b.code);
      const fail = () => new CpError(400, "code_invalid", "验证码或重置码不正确或已过期");
      if (!a || !code) throw fail();
      const live = [...codes.values()].filter((c) => c.aid === a.aid && !c.used_at && Date.parse(c.expires_at) > now() && c.attempts < 5);
      const hit = live.find((c) => sameHexStr(c.mac, codeMac(accountPepper, c.purpose, a.aid, code)));
      if (!hit) {
        for (const c of live) c.attempts += 1;
        persistNow();
        throw fail();
      }
      const probs = passwordProblems(b.password, a.email);
      if (probs.length) throw new CpError(400, "password_weak", `密码需要：${probs.join("、")}`, { rules: probs });
      a.pw = hashPassword(String(b.password));
      a.pw_changed_at = iso();
      a.failed = { count: 0, first_at: null, locked_until: null };
      hit.used_at = iso();
      const rids = isStaffId(a.aid) ? new Set([a.aid]) : personAids(a as AccountRecord);
      revokeSessions((x) => rids.has(x.aid), "password_reset");
      if (isStaffId(a.aid)) {
        staffAccessQuiet(a as StaffRecord, hit.purpose === "setup" ? "staff.password_setup" : "staff.password_reset", "ok");
        consumeBootstrapFile((a as StaffRecord).email);
        return send(res, 200, { ok: true, kind: "staff" });
      }
      accountMark(res, a as AccountRecord, hit.purpose === "setup" ? "account.password_setup" : "account.password_reset");
      return send(res, 200, { ok: true });
    }
    // 以下要求会话（成员账号或平台人员）
    let cur: ReturnType<typeof anySession>;
    try {
      cur = anySession(req);
    } catch (e) {
      return authErr(e);
    }
    if (p.startsWith("/v1/auth/mfa/")) return mfaRoute(res, method, p, raw, cur);
    if (cur.st) return staffAuthRoute(res, method, p, raw, cur.s, cur.st);
    const s = cur.s;
    const a = cur.a!;
    // 第 72 批：凭证（密码、手机号）在主账号（人）上；会话账号 a 是当前工作空间
    const pa = primaryOf(a);
    // V55 G0①：没过第二因素的管理员网页登录，只能看本人（不含律所与电脑）、换工作空间、退出
    const restricted = memberRestriction(s, a);
    if (restricted) {
      if (method === "GET" && p === "/v1/auth/me") return send(res, 200, { ok: true, kind: "member", account: { aid: a.aid, name: a.name }, session: { ...sessionView(s, s.sid), restricted }, mfa: factorView(pa, true) });
      if (!(p === "/v1/auth/logout" || p === "/v1/auth/workspaces" || p === "/v1/auth/workspaces/switch")) denyRestricted(restricted);
    }
    if (method === "POST" && p === "/v1/auth/reauth") {
      const b = parseJson(raw);
      const factor = s.kind === "web" && memberMfaNeeded(a) && !!pa.second_factor;
      const lk = locked(pa, now());
      if (lk) throw new CpError(423, "account_locked", `密码错误次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试`, { retry_after_s: lk });
      if (!factor && !pa.pw) throw new CpError(409, "password_not_set", "你还没有设置登录密码：请先在登录页用“忘记密码”设置一个，再做这项操作");
      // 用手机号验证码登录、从没设过密码的管理员：只核动态码
      if (!(factor && !pa.pw) && !verifyPassword(b.password, pa.pw)) {
        noteFailure(pa, now());
        persistNow();
        throw new CpError(401, "reauth_invalid", "密码不正确");
      }
      if (factor) secondFactorOrThrow(pa, b.code, s, (c) => appendRejected(a, "account.reauth", `rejected:${c}`));
      s.reauth_until = iso(now() + REAUTH_MS);
      return send(res, 200, { ok: true, reauth_until: s.reauth_until });
    }
    if (method === "GET" && p === "/v1/auth/me") {
      const t = tenantOf(a.tid);
      const devs = accountDevices(a);
      const sumById = new Map(deviceSummaries(a, devs).map((x) => [x.device_id, x]));
      const dev = s.device_id ? (t.devices.get(s.device_id) ?? null) : null;
      return sendRaw(res, 200, {
        ok: true,
        kind: "member",
        firm: { tid: t.tid, slug: t.tid.slice(4), name: t.name ?? t.tid.slice(4), role: a.role },
        account: { ...viewOf(a), device_limit: deviceLimitOf(a) },
        session: { ...sessionView(s, s.sid), restricted: null, reauth_until: s.reauth_until ?? null },
        mfa: s.kind === "web" ? { ...factorView(pa, memberMfaNeeded(a)), has_password: pa.pw !== null } : null,
        // V55 G0⑦：成员编号、是不是风控（控制台据此给“风控与审计”）与未读通知数
        member_uid: uidOfAccount(a),
        risk: gov.isRisk(t, uidOfAccount(a)),
        notices_unread: gov.noticesFor(t, uidOfAccount(a)).unread,
        onboarding: dev && !dev.revoked_at ? { state: "ready", tid: t.tid, device_id: dev.cert.deviceId, ...guideOf(a) } : null,
        // 第 72 批（契约 §2.1、§4、§7）：人、当前工作空间、全部工作空间；这台电脑证书的签发者（firm_root / account_ca）
        ...workspaceFields(a),
        device_issuer: dev ? certIssuerOf(dev.cert) : null,
        // 第 69 批（D-297）：每台另给平台与最近使用时刻（deviceSummaries，与电脑数已满时的列表同一口径）
        // 第 71 批（D-298）：另给 state（登录中 / 已退出登录 / 已移除）与被让出的时刻；登录中的在前；顶层给登录中台数与上限
        devices: devs
          .map((d) => ({ device_id: d.cert.deviceId, name: d.name ?? null, registered_at: d.registered_at, revoked_at: d.revoked_at, client_version: d.client_version ?? null, last_seen_on: d.client_seen_on ?? null, platform: sumById.get(d.cert.deviceId)?.platform ?? null, last_seen_at: sumById.get(d.cert.deviceId)?.last_seen_at ?? null, current: d.cert.deviceId === s.device_id, issuer: certIssuerOf(d.cert), session: liveSessionsOf(a.aid).some((x) => x.device_id === d.cert.deviceId) ? "active" : "none", state: sumById.get(d.cert.deviceId)?.state ?? (d.revoked_at ? "revoked" : "signed_out"), signed_out_at: sumById.get(d.cert.deviceId)?.signed_out_at ?? null }))
          .sort((x, y) => (x.state === "signed_in" ? 0 : x.state === "signed_out" ? 1 : 2) - (y.state === "signed_in" ? 0 : y.state === "signed_out" ? 1 : 2)),
        devices_signed_in: signedInDevices(a).length,
        sessions: liveSessionsOf(a.aid).map((x) => sessionViewOf(x, s.sid)),
        // 第 66 批（V40）：个人账号（新电脑直接登录；第 68 批起台数按云端配置）与最近 5 次登录（时刻、类型、设备编号、平台、粗粒度网段）
        personal: personalAuto(t),
        recent_logins: (a.logins ?? []).slice(0, 5),
      });
    }
    // ─── 第 72 批（契约 §2.2～§2.3）：一个人的工作空间列表与切换 ───
    if (method === "GET" && p === "/v1/auth/workspaces") {
      const f = workspaceFields(a);
      return sendRaw(res, 200, { ok: true, person: f.person, workspaces: f.workspaces });
    }
    if (method === "POST" && p === "/v1/auth/workspaces/switch") {
      // 限流与登录同桶
      if (!authAllowed(sourceOf(req), "login", 20)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = parseJson(raw);
      minVersionGate(b.client);
      const dev = await optionalDevice(req, path, raw);
      const x = typeof b.aid === "string" ? accounts.get(b.aid) : undefined;
      // 不区分“不存在”与“不是你的”
      if (!x || !samePerson(x, a) || x.status !== "active" || !tenants.has(x.tid)) throw new CpError(404, "workspace_not_found", "没有这个工作空间");
      const out = enterWorkspace(req, x, s.kind, dev, b.client, s);
      auditCtx.set(res, { entry: { tid: x.tid, actor: { kind: "account", id: pa.aid }, action: "account.workspace_switch", target: x.aid }, written: false });
      return send(res, 200, out);
    }
    if (method === "POST" && p === "/v1/auth/logout") {
      revokeSessions((x) => x.sid === s.sid, "logout");
      accountMark(res, a, "account.logout");
      return send(res, 200, { ok: true });
    }
    if (method === "POST" && p === "/v1/auth/password") {
      const b = parseJson(raw);
      if (!verifyPassword(b.current, pa.pw)) {
        noteFailure(pa, now());
        persistNow();
        throw new CpError(401, "auth_invalid", "当前密码不正确");
      }
      const probs = passwordProblems(b.next, pa.email);
      if (probs.length) throw new CpError(400, "password_weak", `密码需要：${probs.join("、")}`, { rules: probs });
      pa.pw = hashPassword(String(b.next));
      pa.pw_changed_at = iso();
      const ids = personAids(a);
      const n = revokeSessions((x) => ids.has(x.aid) && x.sid !== s.sid, "password_changed");
      accountMark(res, a, "account.password_change");
      return send(res, 200, { ok: true, other_sessions_revoked: n });
    }
    // 第 63 批：绑定 / 更换手机号（先经 /v1/auth/sms/send purpose=bind 取验证码）。
    // 安全审查：绑定与换绑都要当前密码（凭据变更一律要密码——否则偷到一次会话就能给账号加上一个可登录、可找回密码的手机号）；
    // 先核密码、再核验证码（密码错不耗验证码），最后才说手机号是否被占用（绑定码只发给没被占用的号，拿不到码的人从这里探不出来）
    if (method === "POST" && p === "/v1/auth/phone") {
      const b = parseJson(raw);
      if (!smsPurposeUsable("bind")) {
        const mode = smsMode(sms, smsAllowDryRun, "bind");
        throw mode.ok ? new CpError(503, "sms_dry_run_restricted", "测试模式只用于注册验证：绑定手机号要先配置真实短信通道") : smsFail(mode.code);
      }
      const phone = normalizePhone(b.phone);
      if (!phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
      const pm = phoneMacOf(phone);
      if (pa.phone?.mac === pm) throw new CpError(409, "phone_same", "这个手机号已经绑定在你的账号上");
      if (!(typeof b.sms_code === "string" && b.sms_code.trim() !== "")) throw new CpError(400, "sms_code_required", "请填写短信验证码");
      const replacing = !!pa.phone;
      if (pa.pw) {
        const lk = locked(pa, now());
        if (lk) throw new CpError(423, "account_locked", `密码错误次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试`, { retry_after_s: lk });
        if (!verifyPassword(b.password, pa.pw)) {
          noteFailure(pa, now());
          persistNow();
          throw new CpError(401, "auth_invalid", "当前密码不正确");
        }
      }
      consumeSmsCode("bind", phone, b.sms_code);
      const other = accountByPhone.get(pm);
      if (other && other !== pa.aid) throw new CpError(409, "phone_taken", "这个手机号已绑定在别的账号上：请换一个手机号");
      if (pa.phone) accountByPhone.delete(pa.phone.mac);
      pa.phone = { mac: pm, masked: maskPhone(phone), sealed: sealText(sealKey, phone, `kwl-account-phone/1\n${pa.aid}`), verified_at: iso() };
      accountByPhone.set(pm, pa.aid);
      if (pa.pw) pa.failed = { count: 0, first_at: null, locked_until: null };
      accountMark(res, pa, replacing ? "account.phone_change" : "account.phone_bind");
      return send(res, 200, { ok: true, account: viewOf(a) });
    }
    const sr = /^\/v1\/auth\/sessions\/(ses_[A-Za-z0-9_-]{16})\/revoke$/.exec(p);
    if (method === "POST" && sr) {
      const x = sessions.get(sr[1]!);
      if (!x || x.aid !== a.aid) throw new CpError(404, "session_unknown", "没有这个登录");
      revokeSessions((y) => y.sid === x.sid, "user_revoked");
      accountMark(res, a, "account.session_revoke");
      return send(res, 200, { ok: true });
    }
    // ─── 第 66 批（V40，D-292）：个人账号新电脑自动登记——会话鉴权 + 新设备公钥 + 持有证明 → 控制面用账号设备签发钥签 365 天证书、直接登记 ───
    // 第 68 批（V42，D-295）：新电脑登录后按这次会话重新取一次“这台电脑该做什么”（电脑数已满、就地移除一台之后继续，不必再收一次验证码）。
    // 只给刚登录（10 分钟内）、还没绑任何电脑的客户端会话；结果与登录应答里的 onboarding 同一口径
    if (method === "POST" && p === "/v1/auth/onboarding") {
      if (!authAllowed(sourceOf(req), "onboarding", 20)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      if (s.kind !== "desktop" || s.device_id !== null) throw new CpError(409, "session_not_enrollable", "这次登录不能用来登记新电脑：请在新电脑上重新登录");
      if (now() - Date.parse(s.created_at) > AUTO_ENROLL_FRESH_MS) throw new CpError(401, "session_not_fresh", "登录已超过 10 分钟：请重新登录后再登记这台电脑");
      // 第 71 批（D-298）：已登记的电脑在“同时登录已满”时选一台退出登录后，带本机设备签名再取一次——有名额即 ready 并在这里把会话绑上它
      const dev = await optionalDevice(req, path, raw);
      const own = dev && tenantOf(a.tid).devices.get(dev.cert.deviceId) === dev && dev.cert.memberId === uidOfAccount(a) ? dev : null;
      const onb = onboardingOf(a, own, true);
      if (own && onb.state === "ready") bindSession(s, own.cert.deviceId);
      // 仍满（让出 / 移除之后又被别的电脑占上）：再给一张一次性票据
      s.limit_unbind = onb.state === "device_limit" ? 1 : 0;
      return send(res, 200, { ok: true, kind: "member", session: { sid: s.sid, kind: s.kind, idle_expires_at: s.idle_expires_at }, account: viewOf(a), onboarding: { ...onb, ...guideOf(a) }, ...workspaceFields(a) });
    }
    if (method === "POST" && p === "/v1/auth/devices/recover") {
      if (!authAllowed(sourceOf(req), "device_recovery", 20)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = parseJson(raw);
      const deviceId = typeof b.device_id === "string" ? b.device_id : "";
      const signPub = typeof b.sign_pub === "string" ? b.sign_pub : "";
      const encPub = typeof b.enc_pub === "string" ? b.enc_pub : "";
      const proof = typeof b.proof === "string" ? b.proof : "";
      const t = tenantOf(a.tid);
      const ca = deviceRecoveryCa();
      const root = t.root_public_key_pem;
      const bundle = t.firm_bundle;
      if (!personalOf(t) || !personalShape(t) || !ca || !root || !bundle || (t.account_device_ca && t.account_device_ca.public_key_pem !== ca.public_key_pem)) {
        throw new CpError(409, "device_recovery_unavailable", "这个工作空间需要管理员协助恢复电脑授权");
      }
      const checkSession = () => {
        const current = sessionOf(req, true)!;
        const age = now() - Date.parse(s.created_at);
        if (current.s !== s || current.a !== a || s.kind !== "desktop" || s.device_recovery === undefined || !(age >= 0 && age <= DEVICE_REVERIFY_WINDOW_MS)) {
          throw new CpError(403, "device_recovery_sms_required", "请用绑定手机号接收验证码后重新登录，再恢复这台电脑");
        }
        if (s.device_reverified || (s.device_id && s.device_id !== deviceId) || (s.device_recovery && s.device_recovery.device_id !== deviceId)) {
          throw new CpError(409, "session_not_enrollable", "本次登录已关联电脑或使用过换证授权，请重新登录");
        }
      };
      checkSession();
      const existing = DEVICE_ID_PATTERN.test(deviceId) ? t.devices.get(deviceId) : undefined;
      if (!existing || existing.cert.memberId !== uidOfAccount(a)) throw new CpError(404, "device_unknown", "这个账号没有登记这台电脑");
      if (existing.revoked_at || t.preRevoked.has(deviceId)) throw new CpError(403, "device_revoked", "这台电脑已被移除，不能恢复原设备授权");
      const alg = signAlgOfPublicKey(signPub);
      let encOk = false;
      try { encOk = createPublicKey(encPub).asymmetricKeyType === "x25519"; } catch { /* 无法解析的公钥 */ }
      if (!alg || !encOk) throw new CpError(400, "device_keys_invalid", "设备公钥不合格");
      if (!verifyBytes(signPub, deviceRecoveryProofBytes({ tid: t.tid, aid: a.aid, sid: s.sid, deviceId, signPublicKeyPem: signPub, encPublicKeyPem: encPub }), proof)) {
        throw new CpError(400, "proof_invalid", "设备签名密钥的持有证明无效");
      }
      const response = (cert: DeviceCertificate) => seal("kwl-device-enroll", { tid: t.tid, issued_at: cert.issuedAt, device_id: deviceId, cert, root_public_key_pem: root, firm_bundle: bundle, ca: { kid: ca.kid, public_key_pem: ca.public_key_pem }, rotated: [] });
      if (s.device_recovery) {
        if (existing.cert.certId !== s.device_recovery.cert_id || existing.cert.signPublicKeyPem !== signPub || existing.cert.encPublicKeyPem !== encPub) {
          throw new CpError(409, "session_not_enrollable", "这次登录的恢复授权已使用，请重新登录");
        }
        const envelope = await response(existing.cert);
        checkSession();
        if (t.devices.get(deviceId) !== existing || existing.revoked_at || t.preRevoked.has(deviceId)) throw new CpError(409, "device_recovery_changed", "电脑授权状态已变化，请重新登录");
        return sendRaw(res, 200, envelope);
      }
      const checkRoom = () => {
        const deviceLimit = onboardingOf(a, existing);
        if (deviceLimit.state !== "device_limit") return;
        s.limit_unbind = 1;
        persistNow();
        throw new CpError(409, "device_limit", "这个账号同时登录的电脑已达上限，请选一台退出登录", deviceLimit);
      };
      checkRoom();
      // 换了签名密钥的恢复等同一台新电脑：打开了“新电脑先确认”的同样要点
      if (existing.cert.signPublicKeyPem !== signPub) newDeviceGate(a, deviceId, signPub, clientInfo(b.client).platform, coarseNet(sourceOf(req)));
      if (enrollingAccounts.has(a.aid)) throw new CpError(409, "enroll_in_progress", "这个账号正在登记或恢复电脑，请稍后重试");
      const at = now();
      const previousCert = existing.cert;
      enrollingAccounts.add(a.aid);
      try {
        const cert = await signerCall(() => signer.issueAccountDeviceCert!({ certId: newId("cert"), memberId: uidOfAccount(a), deviceId, role: a.role, signPublicKeyPem: signPub, encPublicKeyPem: encPub, issuedAt: iso(at), expiresAt: iso(at + ACCOUNT_DEVICE_CERT_DAYS * DAY_MS), issuer: "account_ca", ...(alg !== "ed25519" ? { signAlg: alg } : {}) }, at));
        const envelope = await response(cert);
        // 等待签发期间可能移除设备、停用账号、切换团队模式或占走名额。重新校验和状态提交之间没有异步调用。
        checkSession();
        const currentCa = deviceRecoveryCa();
        if (!personalOf(t) || !personalShape(t) || t.root_public_key_pem !== root || t.firm_bundle !== bundle || currentCa?.public_key_pem !== ca.public_key_pem || (t.account_device_ca && t.account_device_ca.public_key_pem !== ca.public_key_pem) || t.devices.get(deviceId) !== existing || existing.cert !== previousCert || existing.revoked_at || t.preRevoked.has(deviceId)) {
          throw new CpError(409, "device_recovery_changed", "电脑授权状态已变化，请重新登录");
        }
        checkRoom();
        if (!t.account_device_ca) t.account_device_ca = { ...ca, since: iso(at) };
        if (previousCert.signPublicKeyPem !== signPub) gov.noteOldKey(t, { device_id: deviceId, uid: previousCert.memberId, sign_pub: previousCert.signPublicKeyPem });
        t.devices.set(deviceId, { ...existing, cert, min_credential_iat: credentialCutoff(existing) });
        t.directoryVersion += 1;
        bindSession(s, deviceId);
        s.device_recovery = { device_id: deviceId, cert_id: cert.certId };
        s.limit_unbind = 0;
        auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "device.credential_recover", target: deviceId, detail: { sign_key_changed: previousCert.signPublicKeyPem === signPub ? 0 : 1, enc_key_changed: previousCert.encPublicKeyPem === encPub ? 0 : 1 } }, written: false });
        addAlert({ kind: "device_flag", level: "warn", tid: t.tid, aid: a.aid, provider: null, pct: null, message: `电脑 ${deviceId} 的云端设备凭据已在短信重新验证后换发。若非本人操作，请移除该设备并联系支持。` });
        return send(res, 200, envelope);
      } finally {
        enrollingAccounts.delete(a.aid);
      }
    }
    if (method === "POST" && p === "/v1/auth/devices/enroll") {
      const b = parseJson(raw);
      const t = tenantOf(a.tid);
      if (!autoEnrollReady(t)) throw new CpError(409, "device_auto_unavailable", "这个账号的新电脑需要律所管理员批准（多人律所，或云端还没开通自动登记）：请重新登录按提示申请");
      if (s.kind !== "desktop" || s.device_id !== null) throw new CpError(409, "session_not_enrollable", "这次登录不能用来登记新电脑：请在新电脑上重新登录");
      if (now() - Date.parse(s.created_at) > AUTO_ENROLL_FRESH_MS) throw new CpError(401, "session_not_fresh", "登录已超过 10 分钟：请重新登录后再登记这台电脑");
      const deviceId = String(b.device_id ?? "");
      const expected = nextDeviceId(t, a, PERSONAL_DEVICE_NUMBER_MAX);
      if (!expected || deviceId !== expected) throw new CpError(409, "device_id_mismatch", "设备编号已变化：请重新登录后再试");
      const signPub = String(b.sign_pub ?? "");
      const encPub = String(b.enc_pub ?? "");
      const alg = signAlgOfPublicKey(signPub);
      let encOk = false;
      try {
        encOk = createPublicKey(encPub).asymmetricKeyType === "x25519";
      } catch {
        encOk = false;
      }
      if (!alg || !encOk) throw new CpError(400, "device_keys_invalid", "设备公钥不合格");
      if (!verifyBytes(signPub, deviceEnrollProofBytes({ tid: t.tid, aid: a.aid, sid: s.sid, deviceId, signPublicKeyPem: signPub, encPublicKeyPem: encPub }), String(b.proof ?? ""))) throw new CpError(400, "proof_invalid", "持有证明无效");
      const net = coarseNet(sourceOf(req));
      // 风控：可疑（24 小时内已自动登记 3 台、或 1 小时内 3 个以上网段）即暂停，要账号绑定手机号的短信验证码（/v1/auth/sms/send purpose=login）确认是本人
      const risk = enrollRisk(a, net);
      if (risk) {
        if (!(typeof b.sms_code === "string" && b.sms_code.trim() !== "")) {
          addAlert({ kind: "device_flag", level: "warn", tid: t.tid, aid: a.aid, provider: null, pct: null, message: `${emailOf(a) ?? a.name} 的新电脑自动登记已暂停（${risk === "burst" ? "24 小时内已自动登记 3 台" : "1 小时内从多个网段登录"}），等本人用短信验证码确认` });
          persistNow();
          throw new CpError(403, "device_enroll_hold", risk === "burst" ? "24 小时内已有 3 台新电脑登录这个账号，为安全起见已暂停自动登记：请用账号绑定的手机号接收验证码确认是本人操作" : "短时间内从多个地方登录这个账号，为安全起见已暂停自动登记：请用账号绑定的手机号接收验证码确认是本人操作", { reason: risk, sms_available: loginUsable() && !!pa.phone, phone_masked: pa.phone?.masked ?? null });
        }
        const phone = normalizePhone(b.phone);
        if (!phone || !pa.phone || phoneMacOf(phone) !== pa.phone.mac) throw new CpError(400, "sms_phone_mismatch", "手机号与账号绑定的不一致");
        consumeSmsCode("login", phone, b.sms_code);
      }
      // 第 68 批（V42，D-295）：电脑数上限由云端配置决定（账号 > 套餐 > 缺省），满了拒绝登记并给出已登记的电脑——不再自动挤掉最久未用的一台。
      // 第 71 批（D-298）：口径改为同时登录的电脑数（另有登记数封顶）；等签名服务期间按账号加锁，签名回来后再判定一次再写入
      const rotated: string[] = [];
      const full = () => {
        const room = deviceRoomOf(a, null);
        if (room === "ok") return;
        throw new CpError(409, "device_limit", room === "registered" ? `这个账号登记过的电脑已达 ${registeredCapOf(a)} 台：请先移除一台不再使用的电脑` : `这个账号同时登录的电脑已达上限（${deviceLimitOf(a)} 台）：请选一台退出登录`, { device_limit: deviceLimitOf(a), limit_kind: room, devices: deviceSummaries(a, accountDevices(a).filter((d) => !d.revoked_at)) });
      };
      full();
      newDeviceGate(a, deviceId, signPub, clientInfo(b.client).platform, net);
      if (enrollingAccounts.has(a.aid)) throw new CpError(409, "enroll_in_progress", "这个账号正在登记另一台电脑，请稍后重试");
      const ca = accountCa()!;
      const at = now();
      let cert: DeviceCertificate;
      enrollingAccounts.add(a.aid);
      try {
        cert = await signerCall(() => signer.issueAccountDeviceCert!({ certId: `cert_${deviceId}_${at.toString(36)}`, memberId: uidOfAccount(a), deviceId, role: a.role, signPublicKeyPem: signPub, encPublicKeyPem: encPub, issuedAt: iso(at), expiresAt: iso(at + ACCOUNT_DEVICE_CERT_DAYS * DAY_MS), issuer: "account_ca", ...(alg !== "ed25519" ? { signAlg: alg } : {}) }, at));
      } catch {
        throw new CpError(503, "signer_unavailable", "云端签名服务暂时不可用，请稍后重试");
      } finally {
        enrollingAccounts.delete(a.aid);
      }
      // 等签名期间名额或编号可能已被占（另一台电脑登录、同一编号）：再判定一次，判定与写入之间不再有等待
      // 第 76 批（独立复核 P2-5）：签名服务调用已移到锁外（R4-01），等待期间别的请求可能改了这家律所与这次登录——开头的前提全部再核一次：
      // 会话仍是这一次、账号未换未停、会话未绑别的电脑；律所仍允许新电脑自动登记；编号未被预先吊销、仍是这个账号的下一个编号
      const still = (() => {
        try {
          return sessionOf(req, true);
        } catch {
          return null;
        }
      })();
      if (!still || still.s !== s || still.a !== a || s.device_id !== null || s.kind !== "desktop") throw new CpError(409, "session_not_enrollable", "这次登录不能用来登记新电脑：请在新电脑上重新登录");
      if (tenantOf(a.tid) !== t || !autoEnrollReady(t)) throw new CpError(409, "device_auto_unavailable", "这个账号的新电脑需要律所管理员批准（多人律所，或云端还没开通自动登记）：请重新登录按提示申请");
      full();
      if (t.devices.has(deviceId) || t.preRevoked.has(deviceId) || nextDeviceId(t, a, PERSONAL_DEVICE_NUMBER_MAX) !== deviceId || !sessionLive(s, now())) throw new CpError(409, "device_id_mismatch", "设备编号已变化：请重新登录后再试");
      newDeviceGate(a, deviceId, signPub, clientInfo(b.client).platform, net); // 等签名期间可能刚点了“不是我”，或刚打开这个开关
      if (a.new_device_requests) a.new_device_requests = liveNewDeviceRequests(a).filter((x) => x.device_id !== deviceId);
      // 这家律所认的账号设备签发钥（首次自动登记时记下；之后 /v1/devices/register 按它验 account_ca 证书）
      if (!t.account_device_ca) t.account_device_ca = { kid: ca.kid, public_key_pem: ca.public_key_pem, since: iso(at) };
      const c = clientInfo(b.client);
      gov.deviceAdded(t, { deviceId, uid: cert.memberId, issuer: "account_ca" });
      t.devices.set(deviceId, { cert, registered_at: iso(at), revoked_at: null, client_version: c.version && CLIENT_VERSION_RE.test(c.version) ? c.version : "legacy", client_seen_on: dayOf(at) });
      t.directoryVersion += 1;
      feedVersion += 1;
      bindSession(s, deviceId);
      noteLogin(a, req, "enroll", deviceId, b.client);
      addAlert({ kind: "new_device", level: "info", tid: t.tid, aid: a.aid, provider: null, pct: null, message: `${emailOf(a) ?? a.name} 在一台新电脑上登录（${c.platform === "win32" ? "Windows" : c.platform === "darwin" ? "macOS" : (c.platform ?? "未知平台")}，网段 ${net}）；不是本人操作请立即在“登录过的电脑”里移除它并修改密码` });
      auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "device.auto_enroll", target: deviceId }, written: false, extra: rotated.map((id) => ({ tid: t.tid, actor: { kind: "account" as const, id: a.aid }, action: "device.auto_revoke", target: id })) });
      return send(res, 200, await seal("kwl-device-enroll", { tid: t.tid, issued_at: iso(at), device_id: deviceId, cert, root_public_key_pem: t.root_public_key_pem!, firm_bundle: t.firm_bundle!, ca: { kid: ca.kid, public_key_pem: ca.public_key_pem }, rotated }));
    }
    // ─── 第 70 批（V44）：给本人账号的一台电脑起名字（PUT，账号会话；name 为空串或 null = 去掉名字）。不改设备证书与目录，只改这条登记的显示名 ───
    const dn = /^\/v1\/auth\/devices\/([A-Za-z0-9_-]{1,128})\/name$/.exec(p);
    if (method === "PUT" && dn) {
      const b = parseJson(raw);
      if (!("name" in b)) throw new CpError(400, "device_name_invalid", "缺少电脑名称（去掉名字请传空串）");
      const name = deviceNameOf(b.name);
      if (name === undefined) throw new CpError(400, "device_name_invalid", `电脑名称须为 1～${DEVICE_NAME_MAX} 个字，不含换行等控制字符`);
      const d = accountDevices(a).find((x) => x.cert.deviceId === dn[1]);
      if (!d) throw new CpError(404, "device_unknown", "这台设备不属于你的账号");
      if (d.revoked_at) throw new CpError(409, "device_revoked", "这台电脑已经移除，不能再改名");
      if ((d.name ?? null) !== name) {
        if (name === null) delete d.name;
        else d.name = name;
        persistNow();
      }
      // 审计只记哪台电脑改了名，不记名字本身
      auditCtx.set(res, { entry: { tid: a.tid, actor: { kind: "account", id: a.aid }, action: "device.rename", target: d.cert.deviceId, ...(name === null ? { detail: { cleared: 1 } } : {}) }, written: false });
      return send(res, 200, { ok: true, device_id: d.cert.deviceId, name });
    }
    // ─── 第 71 批（V45，D-298）：让本人账号的一台电脑退出登录（可逆：那台电脑上的资料保留，回来重新登录即可） ───
    // 谁能发起：①本人正在用的电脑（会话已绑在这个账号的一台电脑上）；②本人登录的网页控制台；③“同时登录已满”的那次新登录（10 分钟内、会话还没绑电脑），
    // 凭一次性票据——等同刚核对过身份（密码或短信验证码），不再要一次密码。不能让自己正在用的这台退出（那是“退出登录”）
    const so = /^\/v1\/auth\/devices\/([A-Za-z0-9_-]{1,128})\/signout$/.exec(p);
    if (method === "POST" && so) {
      const d = accountDevices(a).find((x) => x.cert.deviceId === so[1]);
      if (!d) throw new CpError(404, "device_unknown", "这台电脑不属于你的账号");
      if (d.revoked_at) throw new CpError(409, "device_revoked", "这台电脑已经移除");
      if (s.device_id === d.cert.deviceId) throw new CpError(409, "signout_self", "这就是你正在用的电脑：请用“退出登录”");
      const bound = s.kind === "desktop" && s.device_id !== null;
      const fresh = s.kind === "desktop" && s.device_id === null && now() - Date.parse(s.created_at) <= AUTO_ENROLL_FRESH_MS && (s.limit_unbind ?? 0) > 0;
      if (!bound && !fresh && s.kind !== "web") throw new CpError(401, "signout_not_allowed", "这次登录不能让别的电脑退出：请重新登录后再试");
      if (fresh) s.limit_unbind = (s.limit_unbind ?? 1) - 1;
      const n = signOutDevice(a, d.cert.deviceId);
      auditCtx.set(res, { entry: { tid: a.tid, actor: { kind: "account", id: a.aid }, action: "device.signout", target: d.cert.deviceId }, written: false });
      return send(res, 200, { ok: true, device_id: d.cert.deviceId, signed_out: n });
    }
    // ─── V55 恢复第 8 项：新电脑登录先在已登录的电脑上确认（个人工作室，缺省关）。看、改、点都要这台已登记电脑的设备签名 ───
    const nd = /^\/v1\/auth\/new-device-confirm(?:\/(ndr_[A-Za-z0-9_-]{1,64}))?$/.exec(p);
    if (nd) {
      const t = tenantOf(a.tid);
      if (!personalAuto(t)) throw new CpError(409, "personal_only", "只有个人工作室有这一项：团队的新电脑由管理员确认");
      const dev = s.kind === "desktop" && s.device_id !== null ? await optionalDevice(req, path, raw) : null;
      if (!dev || dev.cert.deviceId !== s.device_id) throw new CpError(403, "confirm_on_device_required", "请在已登录的电脑上操作");
      if (method === "GET" && !nd[1]) return sendRaw(res, 200, { ok: true, on: !!a.new_device_confirm, pending: liveNewDeviceRequests(a).filter((x) => x.state === "pending").map((x) => ({ device_id: x.id, name: null, platform: x.platform, net: x.net, code: x.code, requested_at: x.at })) });
      const b = parseJson(raw);
      const note = (action: string, target: string) => auditCtx.set(res, { entry: { tid: a.tid, actor: { kind: "account", id: a.aid }, action, target }, written: false });
      if (method === "PUT" && !nd[1]) {
        if (typeof b.on !== "boolean") throw new CpError(400, "on_invalid", "要说明是打开还是关掉");
        if (b.on) a.new_device_confirm ??= { on_at: iso() };
        else {
          delete a.new_device_confirm;
          delete a.new_device_requests;
        }
        persistNow();
        note(b.on ? "account.new_device_confirm_on" : "account.new_device_confirm_off", a.aid);
        return send(res, 200, { ok: true, on: b.on });
      }
      if (method === "POST" && nd[1]) {
        if (typeof b.allow !== "boolean") throw new CpError(400, "allow_invalid", "要说明是不是本人");
        const r = liveNewDeviceRequests(a).find((x) => x.id === nd[1]);
        if (!r || r.state !== "pending") throw new CpError(404, "request_gone", "这次请求已经过期或处理过了");
        r.state = b.allow ? "allowed" : "denied";
        persistNow();
        note(b.allow ? "account.new_device_allowed" : "account.new_device_denied", r.device_id);
        return send(res, 200, { ok: true });
      }
      throw new CpError(404, "not_found", "没有这条路由");
    }
    const du = /^\/v1\/auth\/devices\/([A-Za-z0-9_-]{1,128})\/unbind$/.exec(p);
    if (method === "POST" && du) {
      const b = parseJson(raw);
      // 打开了“新电脑先确认”的：只能在已登录的电脑上移除，否则拿到密码的人可以先把电脑都移掉
      if (a.new_device_confirm && !(s.kind === "desktop" && s.device_id !== null && (await optionalDevice(req, path, raw))?.cert.deviceId === s.device_id)) throw new CpError(403, "confirm_on_device_required", "这个账号打开了“新电脑先确认”：请在已登录的电脑上移除，或联系客服核验身份");
      // 第 68 批（V42，D-295）：电脑数已满时在新电脑的登录页就地移除一台——这次登录刚完成（10 分钟内）、会话还没绑任何电脑（就是那台新电脑），
      // 等同于刚刚重新核对过身份（密码或短信验证码），不再要求再输一次密码（只用验证码登录的账号可能根本没有密码）；其余情况照旧要密码
      // 安全复核 C-2：只在“电脑数已满”的那次登录里、凭一次性票据、只移一台；不给密码又没有票据 → 要密码（不计密码错误次数）
      const freshNewDevice = s.kind === "desktop" && s.device_id === null && now() - Date.parse(s.created_at) <= AUTO_ENROLL_FRESH_MS && b.password === undefined && (s.limit_unbind ?? 0) > 0;
      if (!freshNewDevice && b.password === undefined) throw new CpError(401, "password_required", "请输入账号密码后再移除");
      if (freshNewDevice) s.limit_unbind = (s.limit_unbind ?? 1) - 1;
      if (!freshNewDevice && !verifyPassword(b.password, pa.pw)) {
        noteFailure(pa, now());
        persistNow();
        throw new CpError(401, "auth_invalid", "密码不正确");
      }
      const d = accountDevices(a).find((x) => x.cert.deviceId === du[1]);
      if (!d) throw new CpError(404, "device_unknown", "这台设备不属于你的账号");
      viaRoute(() => ops.revokeDevice(a.tid, d.cert.deviceId, { by: `account:${a.aid}` }));
      revokeSessions((x) => x.aid === a.aid && x.device_id === d.cert.deviceId, "device_unbound");
      auditCtx.set(res, { entry: { tid: a.tid, actor: { kind: "account", id: a.aid }, action: "device.revoke", target: d.cert.deviceId }, written: false });
      return send(res, 200, { ok: true });
    }
    throw new CpError(404, "not_found", "没有这条路由");
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const path = req.url ?? "/";
    const url = new URL(path, "http://control-plane");
    const p = url.pathname;
    const raw = method === "GET" ? "" : await readBody(req);
    // 第 76 批（D-350）：读完请求体再排队（慢客户端不占锁），此后到应答为止持锁
    // 第 76 批（R4-01）：GET /v1/meta 只读内存、不改状态、不签名——不排队（客户端启动与探活不被慢请求拖住）；
    // 排到时客户端已经断开的请求直接放弃（不再执行，积压不随断开的重试越积越多）
    const tx = txStore.getStore();
    if (tx && !tx.release && !(method === "GET" && p === "/v1/meta")) {
      tx.release = await txAcquire();
      // 注意：req.destroyed 在读完请求体后即为 true（不能用它判断断开）；看连接本身
      if (req.socket?.destroyed || res.destroyed) return;
    }

    if (p === "/v1/ops" || p.startsWith("/v1/ops/")) return opsRoute(req, res, method, path, p, raw);
    if (p.startsWith("/v1/auth/")) return authRoute(req, res, method, path, p, raw);
    // 第 46 批：版本与策略（无鉴权）；成员网页接口
    // 第 62 批：registration_policy / sms_available / features 是能力字段——客户端按它们做特性检测（旧云端没有，客户端照旧流程注册）
    // 第 73 批（v1.8.0）：features 追加 team_roster（GET /v1/team/roster：团队成员可读的同事名单）
    // 第 74 批（v1.9.0，D-316）：features 追加 member_handover（POST /v1/me/offboarding 上报交接计数；成员行带 handover；移出时计数 > 0 要 waive_handover）
    // 第 74 批（v1.9.0，D-317）：features 追加 team_exit_studio（离开团队时没有别的工作空间的人自动有个人工作室；/v1/teams/leave 不再回 no_other_workspace）
    // 第 74 批（v1.9.0，D-313）：features 追加 departed_members（签名设备目录与网关订阅带离开团队的成员）
    if (method === "GET" && p === "/v1/meta") {
      const pol = registrationPolicy();
      return sendRaw(res, 200, { api: "kwl-cp/2", min_client_version: clients.min_version, registration: catalog.settings.registration, registration_policy: pol, sms_available: pol.sms_available, features: ["member_chain", "purpose_tag", "console_mfa", "firm_governance", "risk_role", "matter_confirmations", "executed_confirmations", "escrow_uses", "device_receipts", "join_check", "usage_stats_switch", "firm_records", "device_counts", "firm_switches", "search_block", "knowledge_approvers", "key_wipe", "isolations", "single_confirm", "erase_removed", "late_events", "directory_conflicts", "usage_refunds", "support_packages", "audit_heads", "offboard", "office_members", "ai_block", "label_log", "removal_reports", "usage_matters", "sms_send", "phone_register", "phone_reset", "registration_invites", "phone_login", "phone_bind", "account_switch", "device_limit_unbind", "device_name", "usage_request_ids", "device_signout", ...(accountCa() ? ["device_auto_enroll", "new_device_confirm"] : []), ...(deviceRecoveryCa() ? ["device_credential_recovery"] : []), "workspaces", "team_invites", ...(accountCa() ? ["team_member_auto_enroll", "device_share_confirm"] : []), "onboarding_state", "onboarding_steps", "catalog_epoch", "team_roster", "member_handover", "team_exit_studio", "departed_members"], account_switch: true, ...(accountCa() ? { account_device_ca: { kid: accountCa()!.kid } } : {}) });
    }
    if (p.startsWith("/v1/me/") || p.startsWith("/v1/firm/") || p === "/v1/workspace/upgrade" || p.startsWith("/v1/team/") || p.startsWith("/v1/teams/")) return memberRoute(req, res, method, path, p, url, raw);

    // ─── 开通：律所根公钥入组（G0：创始设备持根私钥签名证明；生产为开通流程） ───
    if (method === "POST" && p === "/v1/enroll") {
      const b = parseJson(raw);
      const t = tenantOf(String(b.tid ?? ""));
      const pem = String(b.root_public_key_pem ?? "");
      const proof = String(b.proof ?? "");
      const ts = Number(b.ts);
      if (!Number.isFinite(ts) || Math.abs(now() - ts) > 5 * 60_000) throw new CpError(400, "enroll_stale", "开通证明已过期");
      let good = false;
      try {
        good = cryptoVerify(null, enrollProofBytes(t.tid, pem, ts), pem, Buffer.from(proof, "base64url"));
      } catch {
        good = false;
      }
      if (!good) throw new CpError(400, "enroll_proof_invalid", "开通证明无效");
      if (t.root_public_key_pem && t.root_public_key_pem !== pem) throw new CpError(409, "root_already_enrolled", "该租户已登记另一把律所根公钥");
      // 要求开通码的租户（第 13 批）：首次登记根公钥须出示创始认领（开通码兑换所得），之后创始码即消费——知道租户编号不再能抢先登记
      if (t.activation_required && !t.root_public_key_pem) {
        const rec = claimOf(t, b.activation_id, b.claim_secret, "founder");
        rec.status = "consumed";
        rec.consumed_at = iso();
        rec.member.name = null;
      }
      t.root_public_key_pem = pem;
      // 第 66 批（V40，D-292）：创始设备同时上传律所公钥包（公开数据），控制面存一份给个人账号的新电脑；个人租户记下账号设备签发钥
      storeFirmBundle(t, b.firm_bundle);
      const ca = accountCa();
      if (ca && !t.account_device_ca && autoPolicyOf(t)) t.account_device_ca = { kid: ca.kid, public_key_pem: ca.public_key_pem, since: iso() };
      auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "root", id: t.tid }, action: "tenant.enroll_root", target: null }, written: false });
      return send(res, 200, { ok: true, tid: t.tid });
    }

    // ─── 设备登记（证书须由已入组的律所根签发；持有证明 = 用证书公钥签本请求） ───
    if (method === "POST" && p === "/v1/devices/register") {
      const b = parseJson(raw);
      const cert = b.cert as DeviceCertificate | undefined;
      const tid = String(b.tid ?? "");
      const t = tenantOf(tid);
      if (!t.root_public_key_pem) throw new CpError(409, "root_not_enrolled", "租户尚未登记律所根公钥");
      if (!cert || typeof cert !== "object") throw new CpError(400, "cert_missing", "缺少设备证书");
      // 第 66 批（V40，D-292）：律所根签发，或（登记过账号设备签发钥的租户）控制面签的账号设备证书
      const cv = verifyDeviceCertificateAny(cert, certAnchorsOf(t), new Date(now()));
      if (!cv.ok) throw new CpError(400, "cert_invalid", "设备证书未通过云端验证", { certificate_reason: cv.code });
      const v = verifyDeviceRequest(req.headers, { method, path, body: raw }, { publicKeyFor: (rt, rd) => (rt === tid && rd === cert.deviceId ? cert.signPublicKeyPem : null), now: now(), seenNonce });
      // 时钟偏差同样附控制面当前时间（复核 S6-C02：每次同步第一步就是登记）
      if (!v.ok) throw new CpError(401, v.reason, "登记请求的设备签名无效", v.reason === "device_auth_stale" ? { server_time: iso() } : undefined);
      deviceSeen.set(`${tid}\u0000${cert.deviceId}`, now());
      auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "device", id: cert.deviceId, fp: certFingerprint(cert) }, action: "device.register", target: cert.deviceId }, written: false });
      // 第 66 批：存量律所的律所公钥包由创始电脑登记时补传（须律所根签名；已有的不覆盖）
      storeFirmBundle(t, b.firm_bundle);
      if (!t.account_device_ca && accountCa() && autoPolicyOf(t)) t.account_device_ca = { kid: accountCa()!.kid, public_key_pem: accountCa()!.public_key_pem, since: iso() };
      const existing = t.devices.get(cert.deviceId);
      const revokedAt = existing?.revoked_at ?? t.preRevoked.get(cert.deviceId)?.revoked_at ?? null;
      if (revokedAt) {
        const body: DeviceRevocationNotice = { tid: t.tid, device_id: cert.deviceId, revoked_at: revokedAt };
        throw new CpError(403, "device_revoked", "设备已吊销", { notice: await seal("kwl-device-revoked", body) });
      }
      if (existing && existing.cert.memberId !== cert.memberId) throw new CpError(409, "device_key_conflict", "本设备编号已属于另一位成员");
      // 第 72 批（U-2）：已确认可接收团队共享事项（设备记录是律所根签的证书）的电脑，不再接受它旧的账号签发钥证书——不降级、不覆盖
      if (existing && certIssuerOf(existing.cert) === "firm_root" && cv.issuer === "account_ca") throw new CpError(409, "device_cert_superseded", "这台电脑的证书已由律所根换发：请重新启动客户端取回新证书");
      // 第 75 批（V49，A1）：同一编号换钥须经本人重新验证。原来证书链得上锚、签名用证书自带公钥核过就覆盖目录——另一个持有律所根、
      // 按同一确定性编号起内核的实例（从备份恢复的临时密钥阶段、device.json 丢失后重开等）一登记，原电脑此后每个签名请求都是
      // device_auth_signature_invalid，且无从自救（Mac“选不了模型”）。现在：公钥与已登记的不同 → 必须带 reverify 与本账号 10 分钟内新建的
      // 桌面会话（就是证书上这名成员、同一租户），否则 409 device_key_conflict，目录不动；通过则换钥、记审计 device.rekey、出告警
      const keyChanged = !!existing && (existing.cert.signPublicKeyPem !== cert.signPublicKeyPem || existing.cert.encPublicKeyPem !== cert.encPublicKeyPem);
      if (keyChanged) {
        let me: { s: SessionRecord; a: AccountRecord } | null = null;
        if (b.reverify === true) {
          try {
            me = sessionOf(req, false);
          } catch {
            me = null;
          }
        }
        // 安全审查 SR75-P2-1：只能换“本人这台电脑”的钥——已登记的这个编号必须就是会话这名成员的（持律所根的管理员不能给同事的编号签一张
        // 写自己名字的新证书把同事挤掉），会话若绑了电脑也必须就是这个编号
        const fresh =
          !!me &&
          me.a.tid === t.tid &&
          uidOfAccount(me.a) === cert.memberId &&
          (!me.s.device_id || me.s.device_id === cert.deviceId) &&
          !me.s.device_recovery && !me.s.device_reverified &&
          me.s.kind === "desktop" &&
          now() - Date.parse(me.s.created_at) >= 0 && now() - Date.parse(me.s.created_at) <= DEVICE_REVERIFY_WINDOW_MS;
        if (!fresh) throw new CpError(409, "device_key_conflict", "云端登记的这台电脑的密钥与本机不同：请在这台电脑上用手机验证码重新验证", { reverify_required: true });
        const room = onboardingOf(me!.a, existing!);
        if (room.state === "device_limit") {
          me!.s.limit_unbind = 1;
          persistNow();
          throw new CpError(409, "device_limit", "这个账号同时登录的电脑已达上限，请选一台退出登录", room);
        }
        me!.s.device_reverified = true;
        const ctx = auditCtx.get(res);
        if (ctx) ctx.extra = [...(ctx.extra ?? []), { tid: t.tid, actor: { kind: "account" as const, id: me!.a.aid }, action: "device.rekey", target: cert.deviceId }];
        addAlert({ kind: "device_flag", level: "warn", tid: t.tid, aid: me!.a.aid, provider: null, pct: null, message: `${emailOf(me!.a) ?? me!.a.name} 在电脑 ${cert.deviceId} 上重新验证后，云端登记的这台电脑的密钥已换成这台电脑的；不是本人操作请立即修改密码并联系客服` });
      }
      const changed = !existing || existing.cert.signature !== cert.signature;
      // V55 G0⑧：新进目录的电脑、换成律所根签的证书——通知风控与任命他的人、设备归属的本人；换过的旧公钥留底（中继核它当时写的成员事件）
      if (keyChanged) gov.noteOldKey(t, { device_id: cert.deviceId, uid: existing!.cert.memberId, sign_pub: existing!.cert.signPublicKeyPem });
      if (!existing || keyChanged || certIssuerOf(existing.cert) !== certIssuerOf(cert)) {
        const how = [...t.joinRequests.values()].find((j) => j.device_id === cert.deviceId && j.status === "approved" && j.cert?.signature === cert.signature)?.verified_how;
        gov.deviceAdded(t, { deviceId: cert.deviceId, uid: cert.memberId, issuer: certIssuerOf(cert), how: how === undefined ? (existing ? null : "没有填写") : HOW_TEXT[how] });
      }
      if (changed) {
        t.devices.set(cert.deviceId, existing ? { ...existing, cert, ...(keyChanged ? { min_credential_iat: credentialCutoff(existing) } : {}) } : { cert, registered_at: iso(), revoked_at: null });
        t.directoryVersion += 1;
        if (keyChanged) feedVersion += 1;
      }
      // 客户端版本（v9.3 P3）：只记版本号与日期；版本变了或换了一天才改写（每台设备每天至多一次写入）。
      // 没报版本（第 16 批之前的客户端）也记报到日期，版本记为 legacy——统计只数 30 天内报到的（复核 RB16B-22）
      const clientVer = typeof (b.client as { version?: unknown } | undefined)?.version === "string" ? String((b.client as { version: string }).version) : null;
      {
        const rec = t.devices.get(cert.deviceId)!;
        const v = clientVer && CLIENT_VERSION_RE.test(clientVer) ? clientVer : "legacy";
        // 第 56 批：按北京时间取日（原先按 UTC 取，北京时间 0～8 点报到会记成前一天）。全系统的“日”都是北京时间自然日（dayOf），时刻一律存 UTC ISO。
        const today = dayOf(now());
        if (rec.client_version !== v || rec.client_seen_on !== today) Object.assign(rec, { client_version: v, client_seen_on: today });
        // 第 75 批（V49，S-4）：持根上报——律所根签名证明这台电脑握着律所根（绑定租户与设备编号），packaged = 导出过几份带律所根的恢复包。
        // 证明不对的当没报；没报的（不持有，或客户端较旧）清掉旧记录。与版本号一样：份数变了或换了一天才改写
        const fr = b.firm_root as { packaged?: unknown; sig?: unknown } | undefined;
        const packaged =
          fr && typeof fr === "object" && Number.isSafeInteger(fr.packaged) && (fr.packaged as number) >= 0 && (fr.packaged as number) <= 999 && typeof fr.sig === "string" && fr.sig.length <= 200 && verifyBytes(t.root_public_key_pem, firmRootHeldBytes(t.tid, cert.deviceId, fr.packaged as number), fr.sig)
            ? (fr.packaged as number)
            : null;
        if (packaged === null) delete rec.root_held;
        else if (rec.root_held?.packaged !== packaged || rec.root_held.seen_on !== today) rec.root_held = { packaged, seen_on: today };
      }
      // 席位：成员没有席位且许可内仍有余量时自动分配（G0；生产由管理员在控制台分配）
      // 第 76 批（D-354，对抗式审查 R1-02）：只给在用的成员——被移出 / 停用、从没分到席位的人，他那台没吊销的电脑原来每次同步都会把
      // 空出来的席位占走（同事随后 409 seats_full）；手动分配 assignSeat 早就拒绝停用成员，自动分配同一口径
      const seatHolder = accountOfMember(t.tid, cert.memberId);
      if (!t.seatsByUser.has(cert.memberId) && cert.role !== "node" && (!seatHolder || memberActive(seatHolder))) {
        const active = [...t.seatsByUser.values()].filter((s) => !s.revoked_at).length;
        if (active < t.seats) {
          t.seatCounter += 1;
          const sid = `seat_${t.tid}_${t.seatCounter}`;
          t.seatsByUser.set(cert.memberId, { sid, uid: cert.memberId, assigned_at: iso(), revoked_at: null });
          // 席位分配单独记一条（复核 S9A-09），随本请求的主记录一并“先记、写盘失败补记已撤销”（复核 S9A-22）
          const seatEntry = { tid: t.tid, actor: { kind: "device" as const, id: cert.deviceId, fp: certFingerprint(cert) }, action: "seat.assign", target: sid };
          const ctx = auditCtx.get(res);
          if (ctx) ctx.extra = [...(ctx.extra ?? []), seatEntry];
        }
      }
      // 第 44 批：带了账号会话的登记把会话绑到这台设备（会话还没绑设备、账号就是证书上的成员）
      if (req.headers["x-kwl-session"] !== undefined) {
        try {
          const me = sessionOf(req, true)!;
          // 第 71 批（D-298）：同时登录已满时不绑（席位那一步由账号闸回 session_device_limit，客户端回登录页选一台退出）
          if (me.a.tid === t.tid && uidOfAccount(me.a) === cert.memberId && me.s.device_id === null && me.s.kind === "desktop" && deviceRoomOf(me.a, cert.deviceId) === "ok") {
            bindSession(me.s, cert.deviceId);
          }
        } catch {
          // 会话无效不影响登记本身（席位令牌那一步再要求登录）
        }
      }
      // 已登记、证书未变：每次同步都会来一次，登记本身不记；顺带分配了席位则只记席位分配
      if (!changed) {
        const ctx = auditCtx.get(res);
        const seatOnly = ctx?.extra?.[0];
        if (ctx && seatOnly) auditCtx.set(res, { entry: seatOnly, written: false });
        else auditCtx.delete(res);
      }
      return send(res, 200, { ok: true, directory_version: t.directoryVersion, seat: t.seatsByUser.get(cert.memberId)?.sid ?? null });
    }

    // ─── 开通码 / 邀请码兑换（第 13 批；未登记设备，凭码本身）：成功即返回律所与成员信息和一次性认领凭据 ───
    if (method === "POST" && p === "/v1/activation/redeem") {
      if (!redeemAllowed(String(req.socket.remoteAddress ?? "?"))) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = parseJson(raw);
      const code = normalizeActivationCode(b.code);
      const mac = code ? activationCodeMac(codePepper, code) : null;
      const ix = mac ? codeIndex.get(mac) : undefined;
      const ht = ix ? tenants.get(ix.tid) : undefined;
      const hr = ix && ht ? ht.activations.get(ix.id) : undefined;
      // 码不对、过期、作废、已用、超出再兑换窗口：同一句话（不区分，防枚举）
      if (!ht || !hr || !sameHex(hr.code_mac, mac!) || !redeemable(ht, hr)) throw new CpError(400, "code_invalid", "开通码不正确或已失效，请向发码人重新获取");
      const t = ht;
      const r = hr;
      if (!licenseValid(t)) throw new CpError(402, "license_expired", "律所订阅已到期，请联系中软开通");
      // 第 74 批（QB-7）：要求账号登录的律所，码必须在注册（建账号）的同一步里用——原来这里不看账号就认领，创始码随后在登记律所根时用掉，
      // 律所根登记在一台没有账号的电脑上（落到“你已退出登录”、没有注册入口），之后同码、新码都被“根已登记即拒创始码”挡住，律所卡死。
      // 现在不改任何状态（码不认领、不消耗），告诉客户端改去注册页带上这个码（与注册页填码同一路径：建账号与认领在同一个请求里）
      if (t.accounts_required === true) throw new CpError(409, "account_required", "这个码要在注册账号时一起填写：请到注册页注册（码不会因此用掉）", { next: "register" });
      const secret = newClaimSecret();
      r.status = "claimed";
      r.claim_hash = claimSecretHash(secret);
      r.claimed_at = iso();
      r.first_claimed_at = r.first_claimed_at ?? r.claimed_at;
      r.redeem_count = (r.redeem_count ?? 0) + 1;
      auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "claimant", id: r.id }, action: "activation.redeem", target: r.id }, written: false });
      const body: ActivationRedeemResult = {
        ok: true,
        tid: t.tid,
        activation_id: r.id,
        kind: r.kind,
        firm: { slug: firmSlugOf(t.tid)!, name: t.name ?? t.tid },
        member: { slug: r.member.slug, name: r.member.name, role: r.member.role },
        claim_secret: secret,
        edition: t.edition,
      };
      return send(res, 200, body);
    }
    // ─── 成员入组申请（凭认领凭据 + 设备签名私钥的持有证明；只含公钥） ───
    if (method === "POST" && p === "/v1/join-requests") {
      const b = parseJson(raw);
      const t = claimTenant(b.tid);
      const rec = claimOf(t, b.activation_id, b.claim_secret, "member");
      const deviceId = String(b.device_id ?? "");
      const signPub = String(b.sign_pub ?? "");
      const encPub = String(b.enc_pub ?? "");
      if (!DEVICE_ID_PATTERN.test(deviceId)) throw new CpError(400, "device_id_invalid", "设备编号不合法");
      if (signPub.length > 4096 || encPub.length > 4096 || !keysOk(signPub, encPub)) throw new CpError(400, "public_key_invalid", "公钥格式不对");
      // 设备编号只能是 dev_<律所>_<成员>（复核 A-02）；申请须带成员机用邀请码本机秘密段做的 HMAC（复核 A-01，管理员机核对）。
      // 第 44 批（D-186）：账号登录生成的新设备入组用预先分配的编号（第 2～9 台加 _D<n>），没有邀请码本机段 → 不带 HMAC，由批准方人工核对核对码
      if (deviceId !== (rec.via_account ? rec.device_id : expectedJoinDeviceId(firmSlugOf(t.tid) ?? "", rec.member.slug))) throw new CpError(400, "device_id_invalid", "设备编号不合法");
      const jmac = String(b.mac ?? "");
      if (!rec.via_account && !/^[0-9a-f]{64}$/.test(jmac)) throw new CpError(400, "join_mac_missing", "邀请码不完整（缺少本机核对段），请向管理员核对邀请码");
      if (rec.via_account) {
        const acc = accounts.get(rec.via_account);
        if (!acc || acc.status !== "active") throw new CpError(403, "claim_invalid", "开通凭据无效或已过期，请重新登录");
        // 第 76 批（第二轮评分环境准备时发现）：这里原来按“登记过、未移除的电脑数”比“同时登录上限”——第 71 批（D-298）之前的口径。
        // 登录时按 D-298 放行（同时登录的电脑没满），走到入组申请又按登记数拒绝；提示“去别的设备上解绑”，界面也不列出是哪几台（早已不登录的残留电脑占着名额）。
        // 改为与登录同一口径（deviceRoomOf），拒绝时附上电脑列表（与登记、恢复两处一致）
        const room = deviceRoomOf(acc, null);
        if (room !== "ok") throw new CpError(409, "device_limit", room === "registered" ? `这个账号登记过的电脑已达 ${registeredCapOf(acc)} 台：请先移除一台不再使用的电脑` : `这个账号同时登录的电脑已达上限（${deviceLimitOf(acc)} 台），请选一台退出登录`, onboardingOf(acc, null, false));
      }
      if (t.devices.has(deviceId) || t.preRevoked.has(deviceId)) throw new CpError(409, "device_exists", "该设备编号已登记或已吊销");
      const proofOk = verifyBytes(signPub, joinProofBytes({ tid: t.tid, activationId: rec.id, deviceId, signPublicKeyPem: signPub, encPublicKeyPem: encPub }), String(b.proof ?? ""));
      if (!proofOk) throw new CpError(400, "join_proof_invalid", "入组证明无效");
      const open = [...t.joinRequests.values()].find((x) => x.activation_id === rec.id && x.status === "pending");
      if (open) {
        // 同一台设备重发（网络中断后重试）：原样返回；换了设备或公钥：先等管理员处理前一个
        if (open.device_id === deviceId && open.sign_pub === signPub && open.enc_pub === encPub) return send(res, 200, { ok: true, join_request_id: open.id, status: open.status });
        throw new CpError(409, "join_pending", "已有一个等待批准的申请");
      }
      if (rec.join_attempts >= 3) throw new CpError(409, "join_attempts_exceeded", "申请次数已用完，请向管理员重新获取邀请码");
      if ([...t.joinRequests.values()].filter((x) => x.status === "pending").length >= 100) throw new CpError(409, "too_many_pending", "等待批准的申请过多");
      rec.join_attempts += 1;
      const jr: JoinRequestRecord = {
        id: newRecordId("jr"),
        activation_id: rec.id,
        member_slug: rec.member.slug,
        role: rec.member.role,
        device_id: deviceId,
        sign_pub: signPub,
        enc_pub: encPub,
        created_at: iso(),
        status: "pending",
        decided_at: null,
        decided_by: null,
        cert: null,
        firm_bundle: null,
        ...(rec.via_account ? {} : { mac: jmac }),
        admin_mac: null,
      };
      t.joinRequests.set(jr.id, jr);
      // 提交申请后不能再兑换，显示名不再需要（复核 A-16：被拒绝、次数用完的邀请也不留姓名）
      rec.member.name = null;
      auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "claimant", id: rec.id }, action: "join.request", target: jr.id }, written: false });
      return send(res, 200, { ok: true, join_request_id: jr.id, status: jr.status });
    }
    // 成员取回申请结果（凭认领凭据；批准后附证书与律所根公钥）
    const rjf = /^\/v1\/join-requests\/([A-Za-z0-9_-]{1,64})\/fetch$/.exec(p);
    // 第 72 批（U-2）：带设备签名的取回 / 撤回是“接收团队共享事项”申请（凭这台电脑的设备签名），在下面设备签名一节处理
    if (method === "POST" && rjf && req.headers["x-kwl-device"] === undefined) {
      const b = parseJson(raw);
      const t = claimTenant(b.tid);
      const jr = t.joinRequests.get(rjf[1]!);
      const rec = jr ? t.activations.get(jr.activation_id) : undefined;
      if (!jr || !rec || !rec.claim_hash || typeof b.claim_secret !== "string" || !sameHex(rec.claim_hash, claimSecretHash(b.claim_secret))) throw new CpError(403, "claim_invalid", "开通凭据无效或已过期");
      // 批准 30 天后不再凭认领凭据取回（复核 A-11）
      if (jr.status === "approved" && Date.parse(jr.decided_at ?? "") + 30 * DAY_MS < now()) throw new CpError(403, "claim_invalid", "开通凭据无效或已过期");
      const expired = jr.status === "pending" && Date.parse(jr.created_at) + 7 * DAY_MS < now();
      // 第 76 批：账号申请里的成员已移出 / 停用或角色已改 → 不会再被批准，告诉那台电脑别再等
      const dead = jr.status === "pending" && (accountJoinState(t, jr) ?? "ok") !== "ok";
      const status = expired || dead || jr.status === "withdrawn" ? "rejected" : jr.status;
      return sendRaw(res, 200, { ok: true, status, ...(jr.decided_by === "check_code" ? { reason: "check_code_locked" } : {}), ...(status === "approved" ? { cert: jr.cert, root_public_key_pem: t.root_public_key_pem, firm_bundle: jr.firm_bundle, admin_mac: jr.admin_mac } : {}) });
    }
    // 成员撤回自己的待批准申请（复核 A-09：“重新输入”时让控制面也放下，不必等 7 天）
    const rjw = /^\/v1\/join-requests\/([A-Za-z0-9_-]{1,64})\/withdraw$/.exec(p);
    if (method === "POST" && rjw && req.headers["x-kwl-device"] === undefined) {
      const b = parseJson(raw);
      const t = claimTenant(b.tid);
      const jr = t.joinRequests.get(rjw[1]!);
      const rec = jr ? t.activations.get(jr.activation_id) : undefined;
      if (!jr || !rec || !rec.claim_hash || typeof b.claim_secret !== "string" || !sameHex(rec.claim_hash, claimSecretHash(b.claim_secret))) throw new CpError(403, "claim_invalid", "开通凭据无效或已过期");
      if (jr.status === "pending") {
        Object.assign(jr, { status: "withdrawn", decided_at: iso(), decided_by: "member" });
        auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "claimant", id: rec.id }, action: "join.withdraw", target: jr.id }, written: false });
      }
      return send(res, 200, { ok: true, status: jr.status });
    }

    // ─── 网关与检索服务订阅（服务间凭据） ───
    if (method === "GET" && p === "/v1/feed/gateway") {
      requireService(req);
      return send(res, 200, await seal("kwl-gateway-feed", feedBody()));
    }
    // ─── V55：中继报告“按确认删除了”、运营在中继上动手前先来问（服务间凭据） ───
    if (method === "POST" && p === "/v1/feed/relay-events") {
      requireService(req);
      const evs = parseJson(raw).events;
      if (!Array.isArray(evs) || evs.length < 1 || evs.length > 100 || !evs.every(isRelayDeletedEvent)) throw new CpError(400, "record_invalid", "上报内容不合法");
      let recorded = 0;
      for (const e of evs) {
        // 已不在册的租户、对不上的确认编号：照样算收到（重发也不会有结果）
        const t = tenants.get(e.tid);
        if (!t || !gov.noteDeleted(t, e)) continue;
        recorded += 1;
        audit({ tid: t.tid, actor: { kind: "service", id: "relay" }, action: "matter.delete_executed", target: e.matter_id, result: "ok" });
      }
      return send(res, 200, { ok: true, recorded });
    }
    if (method === "POST" && p === "/v1/relay-ops/authorize") {
      requireService(req);
      const q = parseJson(raw);
      if (!isRelayOpAsk(q)) throw new CpError(400, "relay_op_invalid", "请求不合法");
      const t = tenants.get(q.tid);
      if (!t) {
        // 控制面已没有这家：只许清掉它留在中继上的整份数据
        if (q.op === "tenant_purge") return send(res, 200, { ok: true, confirmation_id: null });
        throw new CpError(404, "tenant_unknown", "控制面没有这家律所");
      }
      // 整体删除 = 退约后清数据：订阅没终止的不许（否则它就是绕过按事项确认的一条路）
      if (q.op === "tenant_purge" && tenantStatus(t) !== "terminated") throw new CpError(409, "tenant_active", "这家律所的订阅还没有终止，不能整体删除它的加密副本");
      const x = gov.authorizeRelayOp(t, q);
      if (!x.duplicate) audit({ tid: t.tid, actor: { kind: "ops", id: q.operator }, action: `relay.${q.op}`, target: q.matter_id ?? t.tid, result: "ok" });
      return send(res, 200, { ok: true, confirmation_id: x.request?.id ?? null, ...(x.duplicate ? { duplicate: true } : {}) });
    }
    // ─── API 路由订阅与健康上报（第 44 批；服务间凭据） ───
    if (method === "GET" && p === "/v1/feed/routing") {
      requireService(req);
      return sendRaw(res, 200, await seal("kwl-routing-feed", routingFeedBody(routing, now())));
    }
    if (method === "POST" && p === "/v1/feed/routing-health") {
      requireService(req);
      try {
        recordHealth(routing, parseJson(raw), now());
      } catch (e) {
        if (e instanceof RoutingError) throw new CpError(e.status, e.code, e.message);
        throw e;
      }
      checkRouteAlerts();
      return send(res, 200, { ok: true, version: routing.version });
    }
    // ─── 额度租约 v2（第 44 批）：网关按席位领一段额度、本地扣减；回报逐请求记录，控制面按请求编号去重入账（服务间凭据） ───
    if (method === "POST" && p === "/v1/quota/lease") {
      requireService(req);
      const b = parseJson(raw);
      const t = tenantOf(String(b.tid ?? ""));
      if (!licenseValid(t)) throw new CpError(402, "license_expired", "律所订阅已到期：不发放额度");
      const sid = String(b.sid ?? "");
      const seat = [...t.seatsByUser.values()].find((x) => x.sid === sid);
      if (!seat || seat.revoked_at) throw new CpError(403, "seat_revoked", "席位不存在或已收回");
      const acc = accountOfMember(t.tid, seat.uid);
      if (acc && acc.status !== "active") throw new CpError(403, "account_disabled", "账号已停用");
      const { q, ctx } = qOf(t);
      const est = (b.need_estimate && typeof b.need_estimate === "object" ? b.need_estimate : {}) as Record<string, unknown>;
      const allowed = ctx.plan.models;
      // 第 77 批（D-377）：专业数据库检索——只对开通了的律所放行；预占用 = K3.1 Pro 按估算 token + 插件与沙箱费的估算
      const research = est.kind === "research";
      // 第 78 批（D-379）：通用办公——只对开通了的律所放行；预占用与检索同一算法（K3.1 Pro 按估算 token + 沙箱费），计费别名 kha-office
      const office = est.kind === "office";
      if (research && !researchOf(t).enabled) throw new CpError(403, "research_disabled", "本所还没有开通专业数据库检索（请联系管理员在云端控制台开通）");
      if (office && !officeOf(t).enabled) throw new CpError(403, "office_disabled", "本所还没有开通通用办公（请联系管理员在云端控制台开通）");
      // V55 G1a：按人开通——管理员只开给了一部分成员
      if (office && !gov.officeFor(t, seat.uid)) throw new CpError(403, "office_not_allowed", "管理员没有给你开通通用办公：请联系本所管理员");
      if (!research && !office && allowed && typeof est.alias === "string" && !allowed.includes(est.alias)) throw new CpError(403, "model_not_allowed", "本所套餐不含这个模型");
      let l: ReturnType<typeof leaseQuota>;
      try {
        l = leaseQuota(q, ctx, { sid, uid: seat.uid, holder: b.holder, need: research || office ? researchNeed(ctx.plan, est, office ? "kha-office" : "kha-research") : needUnits(ctx.plan, est), want: b.want, ttl_ms: b.ttl_ms });
      } catch (e) {
        quotaCount(`lease_denied:${e instanceof QuotaError && /^[a-z_]{1,40}$/.test(e.code) ? e.code : "other"}`);
        // 第 56 批：因全所约束被拒时留下“最近被拒的那次请求”（quota.ts last_denied，视图据此如实显示暂停）。出错的请求会整体回滚内存状态，
        // 所以这里自己落盘并直接回 402（应答体与外层出错路径相同），不再往外抛。
        // V55 D5：撞到个人上限的日期留下来（每人每天一条），同样自己落盘直接回
        if (e instanceof QuotaError && e.code === "quota_seat_limit" && noteLimitHit(q, seat.uid, dayOf(now()))) return send(res, 402, { error: { code: e.code, message: e.message } });
        if (e instanceof QuotaError && e.status === 402 && q.last_denied && ["quota_cap_reached", "quota_exhausted", "quota_burst"].includes(e.code)) return send(res, 402, { error: { code: e.code, message: e.message } });
        throw e;
      }
      quotaCount(l.limited_by ? `lease_limited:${l.limited_by}` : "lease_ok");
      return send(res, 200, { lease_id: l.lease_id, unit: l.unit, units: l.units, expires_at: l.expires_at, limited_by: l.limited_by, price_version: currentPrices(routing).version, allowed_aliases: allowed, ...(research ? { research: { sources: researchOf(t).sources } } : {}) });
    }
    if (method === "POST" && p === "/v1/quota/settle") {
      requireService(req);
      const b = parseJson(raw);
      const t = tenantOf(String(b.tid ?? ""));
      const { q, ctx } = qOf(t);
      const leaseId = typeof b.lease_id === "string" ? b.lease_id : "";
      const l = q.leases[leaseId];
      // 迟到的回报（租约已过保留期）仍入账（按请求编号去重），只是不再记到租约上
      if (l && b.holder !== l.holder) throw new CpError(403, "lease_holder_mismatch", "租约不属于该网关实例");
      if (!Array.isArray(b.records) || b.records.length > 2000) throw new CpError(400, "records_invalid", "用量记录不合法（每次至多 2000 条）");
      const rows = (b.records as Record<string, any>[]).map((r) => rowOf(t, r, ctx.plan));
      const fresh = book.append(rows.filter((r) => !book.has(r.request_id)));
      // 第 75 批（V49）：只对去重后的新行置位有效使用（网关重发不会重复记）；写索引失败不影响入账
      activity.noteLedger(fresh);
      for (const r of fresh) chargeLease(q, r.lease_id ?? (l ? leaseId : null), r.charge);
      let closed = false;
      if (b.final === true && l) closed = closeLease(q, leaseId, b.holder, now());
      sweepLeases(q, now());
      if (fresh.length) checkAlerts(t, new Set(fresh.map((r) => r.uid).filter((x): x is string => !!x)));
      // 第 62 批：估算的行不扣额度——按上游每小时至多一条告警，让运营知道有用量没有采到（持续出现即用量采集坏了）
      for (const r of fresh) {
        if (r.reconcile !== "pending") continue;
        quotaCount("usage_missing");
        const key = `usage_missing:${r.provider ?? ""}`;
        if (now() - (routeAlertSent.get(key) ?? 0) < 3600_000) continue;
        routeAlertSent.set(key, now());
        addAlert({ kind: "usage_missing", level: "warn", tid: t.tid, aid: r.aid, provider: r.provider, pct: null, message: `上游${r.provider ? `“${routing.providers.find((x) => x.id === r.provider)?.label ?? r.provider}”` : ""}有请求没给出用量，已按估算记为待对账（不计入额度）` });
      }
      quotaCount("settle_ok");
      return send(res, 200, { ok: true, accepted: fresh.length, duplicates: rows.length - fresh.length, closed, ...(l?.revoked ? { revoked: true } : {}) });
    }

    // 以下一律设备签名
    const { t, dev } = await authDevice(req, path, raw);
    const mark = (action: string, target: string | null = null) =>
      auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "device", id: dev.cert.deviceId, fp: certFingerprint(dev.cert) }, action, target }, written: false });

    // ─── 第 75 批（V49，A3 §3.4）：律师端使用统计事件（4 种、只含枚举与小整数）——设备签名、不要求账号会话（退出登录后也能补报）。
    // 键名白名单整批校验；每批 ≤ 200、请求体 ≤ 64 KB；每台设备每个北京时间日 ≤ 500 条（超出丢弃 + 每天至多一条告警）；
    // 时钟按签名时刻校正、40 天前的丢弃；(租户, 设备, 事件编号) 去重。缺省开启（待拍板 2：律所管理员关闭开关本批不做）。不写审计（例行上报）
    if (method === "POST" && p === "/v1/devices/activity") {
      if (dev.cert.role === "node") throw new CpError(403, "node_device", "节点设备不上报使用统计");
      // 安全审查 SR75-P3-2：已停用 / 移出团队的成员的电脑（尚未吊销）不再上报
      requireDeviceMemberActive(t, dev);
      if (Buffer.byteLength(raw, "utf8") > EVENT_LIMITS.bodyMaxBytes) throw new CpError(400, "activity_invalid", "请求体过大（至多 64 KB）");
      let evs;
      try {
        evs = parseActivityBody(parseJson(raw), t.tid);
      } catch (e) {
        if (e instanceof ActivityInvalid) throw new CpError(400, "activity_invalid", e.message);
        throw e;
      }
      // V55 G0④：管理员关掉了使用统计——一条都不留。旧客户端把 dropped 当已处理，不会一直重发
      if (gov.statsOff(t)) return send(res, 200, { accepted: [], duplicate: [], dropped: evs.map((e) => ({ id: e.id, reason: "disabled" })), server_time: iso(), disabled: true });
      const recv = now();
      const signed = Number(req.headers["x-kwl-ts"]);
      const recvDay = dayOf(recv);
      const uid = dev.cert.memberId;
      const aid = accountOfMember(t.tid, uid)?.aid ?? null;
      const accepted: string[] = [];
      const duplicate: string[] = [];
      const dropped: { id: string; reason: "too_old" | "rate_limited" }[] = [];
      const rows: ActivityEventRow[] = [];
      const batch = new Set<string>();
      let used = activity.deviceDayCount(t.tid, dev.cert.deviceId, recvDay);
      let flood = false;
      for (const e of evs) {
        if (batch.has(e.id) || activity.has(t.tid, dev.cert.deviceId, e.id)) {
          duplicate.push(e.id);
          continue;
        }
        batch.add(e.id);
        const adj = adjustAt(e.at, signed, recv);
        if (adj.at < recv - EVENT_LIMITS.maxAgeDays * DAY_MS) {
          dropped.push({ id: e.id, reason: "too_old" });
          continue;
        }
        if (used >= EVENT_LIMITS.perDeviceDay) {
          dropped.push({ id: e.id, reason: "rate_limited" });
          flood = true;
          continue;
        }
        used += 1;
        rows.push({ v: 1, id: e.id, tid: t.tid, dev: dev.cert.deviceId, uid, aid, type: e.type, at_adj: iso(adj.at), at_client: iso(e.at), recv_at: iso(recv), day: dayOf(adj.at), a: e.a, ...(adj.skew ? { f: ["skew"] as ["skew"] } : {}) });
        accepted.push(e.id);
      }
      try {
        activity.appendEvents(rows);
      } catch {
        throw new CpError(500, "activity_unavailable", "使用统计暂时写不进去：稍后会自动重发");
      }
      if (flood && activity.noteFlood(t.tid, dev.cert.deviceId, recvDay)) addAlert({ kind: "device_flag", level: "warn", tid: t.tid, aid, provider: null, pct: null, message: `一台电脑今天上报的使用统计超过 ${EVENT_LIMITS.perDeviceDay} 条，超出部分已丢弃（可能是自动化脚本或客户端缺陷）` });
      return send(res, 200, { accepted, duplicate, dropped, server_time: iso(recv) });
    }
    if (method === "GET" && p === "/v1/directory") return send(res, 200, await seal("kwl-device-directory", directoryBody(t)));
    if (method === "GET" && p === "/v1/license") {
      requireDeviceMemberActive(t, dev);
      return send(res, 200, await seal("kwl-license", issueLicense(t)));
    }
    if (method === "GET" && p === "/v1/tenant-salt") {
      const body: TenantSaltBody = { tid: t.tid, purpose: "anon_matter", salt_b64: t.salt_b64, issued_at: t.created_at };
      return send(res, 200, await seal("kwl-tenant-salt", body));
    }
    if (method === "POST" && p === "/v1/seat-token") {
      mark("seat_token.issue", t.seatsByUser.get(dev.cert.memberId)?.sid ?? null);
      if (!licenseValid(t)) throw new CpError(402, "license_expired", "许可已到期：不签发席位令牌");
      requireDeviceMemberActive(t, dev);
      const seat = t.seatsByUser.get(dev.cert.memberId);
      if (!seat) throw new CpError(402, "no_seat", "该成员没有席位");
      if (seat.revoked_at) throw new CpError(403, "seat_revoked", "席位已吊销");
      accountGate(req, t, dev);
      // 客户端最低版本（契约 §2.5）：已登录的旧客户端在续期席位令牌时拿到 426
      if (clients.min_version && dev.client_version && dev.client_version !== "legacy" && compareVersion(dev.client_version, clients.min_version) < 0) throw new CpError(426, "client_outdated", `客户端版本过旧，请升级到 ${clients.min_version} 或以上`, { min_version: clients.min_version });
      // 第 74 批（SR3-P1-1）：团队工作空间另按 clients.team_min_version（没报版本按低版本）
      teamVersionGate(t, dev);
      issueGate(t.tid, dev.cert.deviceId, "seat_token");
      return send(res, 200, await seatToken(t, dev, seat.sid, seatTtl));
    }
    // 支持服务专用的短期凭据（第 9 批复核 S9B-03）：受众只有 "support"、15 分钟；网关、检索、分发拒收——诊断包上传不再把通用席位令牌交给支持域
    if (method === "POST" && p === "/v1/support-token") {
      mark("support_token.issue", t.seatsByUser.get(dev.cert.memberId)?.sid ?? null);
      if (!licenseValid(t)) throw new CpError(402, "license_expired", "许可已到期：不签发");
      requireDeviceMemberActive(t, dev);
      const seat = t.seatsByUser.get(dev.cert.memberId);
      if (!seat) throw new CpError(402, "no_seat", "该成员没有席位");
      if (seat.revoked_at) throw new CpError(403, "seat_revoked", "席位已吊销");
      accountGate(req, t, dev);
      issueGate(t.tid, dev.cert.deviceId, "support_token");
      return send(res, 200, await seatToken(t, dev, seat.sid, SUPPORT_TOKEN_TTL_SECONDS, "support"));
    }
    // 通知服务专用凭据（第 10 批 S9）：受众只有 "notify"；网关、检索、分发、支持服务都拒收——期限提醒的密文与投递不用通用席位令牌
    if (method === "POST" && p === "/v1/notify-token") {
      mark("notify_token.issue", t.seatsByUser.get(dev.cert.memberId)?.sid ?? null);
      if (!licenseValid(t)) throw new CpError(402, "license_expired", "许可已到期：不签发");
      requireDeviceMemberActive(t, dev);
      const seat = t.seatsByUser.get(dev.cert.memberId);
      if (!seat) throw new CpError(402, "no_seat", "该成员没有席位");
      if (seat.revoked_at) throw new CpError(403, "seat_revoked", "席位已吊销");
      accountGate(req, t, dev);
      issueGate(t.tid, dev.cert.deviceId, "notify_token");
      return send(res, 200, await seatToken(t, dev, seat.sid, NOTIFY_TOKEN_TTL_SECONDS, "notify"));
    }
    // 共享中继专用凭据（第 11 批 S11）：受众只有 "relay"；网关、检索、分发、支持、通知服务都拒收——团队事项的密文同步不用通用席位令牌。
    // 是否允许按律所策略由中继服务核对（订阅里的 share_relay）；这里只看席位与许可
    if (method === "POST" && p === "/v1/relay-token") {
      mark("relay_token.issue", t.seatsByUser.get(dev.cert.memberId)?.sid ?? null);
      if (!licenseValid(t)) throw new CpError(402, "license_expired", "许可已到期：不签发");
      requireDeviceMemberActive(t, dev);
      const seat = t.seatsByUser.get(dev.cert.memberId);
      if (!seat) throw new CpError(402, "no_seat", "该成员没有席位");
      if (seat.revoked_at) throw new CpError(403, "seat_revoked", "席位已吊销");
      accountGate(req, t, dev);
      // 第 74 批（SR3-P1-1）：旧客户端收不到同事的任务行（中继凭据）；全局 clients.min_version 同样适用
      if (clients.min_version && dev.client_version && dev.client_version !== "legacy" && compareVersion(dev.client_version, clients.min_version) < 0) throw new CpError(426, "client_outdated", `客户端版本过旧，请升级到 ${clients.min_version} 或以上`, { min_version: clients.min_version });
      teamVersionGate(t, dev);
      issueGate(t.tid, dev.cert.deviceId, "relay_token");
      return send(res, 200, await seatToken(t, dev, seat.sid, RELAY_TOKEN_TTL_SECONDS, "relay"));
    }
    if (method === "GET" && p === "/v1/policy") return send(res, 200, await seal("kwl-firm-policy-current", t.policy));
    // ─── 本所用量与额度（第 44 批 v2）：成员看本所与自己的百分比、剩余、重置时间；管理员与合伙人另看用量数与按成员明细 ───
    if (method === "GET" && p === "/v1/quota") {
      // 第 72 批（安全审查 P0-2）：按有效角色（被降级 / 移出的管理员不再看按成员明细）
      const detail = ((r) => r === "admin" || r === "partner")((() => { try { return effectiveRoleOf(t, dev); } catch { return "none"; } })());
      const { q, ctx } = qOf(t);
      const plan = ctx.plan;
      const me = accountOfMember(t.tid, dev.cert.memberId);
      const view = quotaView(q, ctx, { detail, uid: dev.cert.memberId, sid: t.seatsByUser.get(dev.cert.memberId)?.sid ?? null, memberName: (uid) => accountOfMember(t.tid, uid)?.name ?? null });
      // 模型显示名取路由登记里的（运营改了路由，客户端跟着变）
      const models = view.models.map((m) => ({ ...m, label: modelLabel(m.alias) }));
      // 本人的使用明细（第 47 批，对照 Kimi“我的额度”下的使用明细）：本期最近 20 条，只有本人的行；只给时间、问答或任务、模型、token、金额与结果，不含请求内容
      // 第 62 批：charge_ratio = 这一条占本人分母的比例（律师端只显示百分比，不在客户端用 charge 折算金额）；估算的行不计入（pending）
      // 第 68 批（V42）：明细与 personal 大数字用同一个分母（personalDenom；原来明细按“个人上限 ?? 每席位额度”，单席位加量后两者对不上），
      // 信封带 ratio_basis = "personal"，客户端据此不再折算
      const ownDenom = personalDenom(q, ctx, dev.cert.memberId);
      // 第 70 批（V44）：每行另给客户端请求编号（出站闸门自己生成的 kwlg_…，云端账本本来就记着）与是否本机发出——
      // 律师端内核在本机按编号对回“哪件事项的哪个任务”（事项名只在本机显示，不上云）
      const ownRecent = book.query({ tid: t.tid, uid: dev.cert.memberId, from: q.period_from, to: q.period_to, limit: 20 }).rows.map((r) => ({
        at: r.at,
        client_request_id: r.client_request_id ?? null,
        this_device: r.dev === dev.cert.deviceId,
        kind: r.qa ? ("qa" as const) : ("task" as const),
        alias: r.alias,
        label: r.alias ? modelLabel(r.alias) : null,
        tokens_in: (r.usage ?? r.est_usage)?.input ?? 0,
        tokens_cached: (r.usage ?? r.est_usage)?.cached ?? 0,
        tokens_out: (r.usage ?? r.est_usage)?.output ?? 0,
        charge: r.charge,
        charge_ratio: ratio(r.charge, ownDenom),
        unit: r.unit,
        // 第 68 批：金额只给管理员与合伙人（律师端只显示百分比）
        value_cny: detail && r.value_micro !== null ? cny(r.value_micro) : null,
        outcome: r.outcome,
        partial: r.partial === true,
        estimated: r.usage_source === "estimated",
        pending: r.reconcile === "pending",
      }));
      // 第 66 批（V40）：个人口径——真正卡住“我”的那一项（额度、律所上限、频率窗口、个人上限四者最小，availability 折算）；
      // 分母：个人上限（设了或套餐对个人生效）> 单席位律所的总额度 > 每席位额度。不改已有字段，只追加
      const pDenom = personalDenom(q, ctx, dev.cert.memberId);
      const mySid = t.seatsByUser.get(dev.cert.memberId)?.sid ?? "";
      const av = availability(q, ctx, mySid, dev.cert.memberId);
      // 第 69 批（V43）：本期按天、按用途（任务 / 问答）——与 used_ratio 同一分母（pDenom）、同一计费口径（usedIn，账本同一批行）；
      // splitRatios 逐份累加后取差，各日之和、任务 + 问答都恰好等于 used_ratio（迁移前的已用 legacy 不分到天，作为起点偏移）。只含有调用的日子
      const qUnit = plan.quota_unit;
      const legacyMine = q.legacy && q.legacy.period_key === q.period_key ? (q.legacy.members?.[dev.cert.memberId] ?? 0) : 0;
      const myDays = book.memberDaily(t.tid, dev.cert.memberId, q.period_from, q.period_to);
      const dayRatios = splitRatios(myDays.map((d) => usedIn(qUnit, d.task) + usedIn(qUnit, d.qa)), pDenom, legacyMine);
      const kindTot = myDays.reduce((s, d) => (addAgg(s.task, d.task), addAgg(s.qa, d.qa), s), { task: emptyAgg(), qa: emptyAgg() });
      const [taskRatio, qaRatio] = splitRatios([usedIn(qUnit, kindTot.task), usedIn(qUnit, kindTot.qa)], pDenom, legacyMine);
      const personal = {
        used_ratio: ratio(usedOf(q, ctx, dev.cert.memberId), pDenom),
        daily: myDays.map((d, i) => ({ day: d.day, ratio: dayRatios[i]!, requests: d.task.requests + d.qa.requests, qa_requests: d.qa.requests })),
        by_kind: { task: { ratio: taskRatio!, requests: kindTot.task.requests }, qa: { ratio: qaRatio!, requests: kindTot.qa.requests } },
        // 第 68 批（V42）：本人进行中的任务预留（只算本人席位的在途租约；原来客户端只能拿全所的 in_flight_ratio）
        in_flight_ratio: mySid ? ratio(outstanding(q, mySid), pDenom) : 0,
        // V55 D5：本期因系统失败返还的（used_ratio 已扣掉；各日之和 − refunded_ratio = used_ratio）
        ...(refundedIn(t.billing, qUnit, q.period_key, dev.cert.memberId) ? { refunded_ratio: ratio(refundedIn(t.billing, qUnit, q.period_key, dev.cert.memberId), pDenom) } : {}),
        // V55 第 8 项：本期别人调拨给我的净额（负数 = 调出去的）
        ...(transferNet(q, dev.cert.memberId) ? { transfer_ratio: Math.round((transferNet(q, dev.cert.memberId) / Math.max(1, seatUnits(ctx))) * 1000) / 1000 } : {}),
        remaining_ratio: Math.min(1, Math.max(0, ratio(av.avail, pDenom))),
        limited_by: av.avail >= pDenom ? null : av.by,
        // 暂停原因（null = 没暂停）：律所层面的暂停（本期用完、律所上限、频率窗口）优先，其次本人已无可用（个人上限等）
        paused: (view.firm.paused ?? (av.avail <= 0 ? av.by : null)) as "allowance" | "cap" | "burst" | "seat" | null,
      };
      // 本人按模型（份额按 token，不含金额；与 /v1/me/usage 的 by_model 同一口径）
      const mine = [...book.memberModels(t.tid, dev.cert.memberId, q.period_from, q.period_to)];
      const mineTok = mine.reduce((n, [, x]) => n + x.tokens_in + x.tokens_out, 0);
      // 第 69 批（V43）：每个模型另带 used_ratio（计入本人额度的比例，与 personal.used_ratio 同一分母与口径，各模型之和 = used_ratio）
      const modelRatios = splitRatios(mine.map(([, x]) => usedIn(qUnit, x)), pDenom, legacyMine);
      const ownModels = mine.map(([alias, x], i) => ({ alias, label: modelLabel(alias), share: ratio(x.tokens_in + x.tokens_out, mineTok), requests: x.requests, used_ratio: modelRatios[i]! })).sort((x, y) => y.share - x.share);
      // 套餐权益：说明、周期、频率窗口、可用模型（显示名，与模型目录同源；目录取不到用路由登记的显示名）——不下发金额与单价
      let planModels: string[];
      try {
        planModels = modelCatalogBody(routing, plan, now(), { tid: t.tid, uid: dev.cert.memberId }).models.filter((m) => (plan.models ? plan.models.includes(m.id) : m.available)).map((m) => m.label);
      } catch {
        planModels = (plan.models ?? routing.models.filter((m) => m.enabled).map((m) => m.alias)).map((alias) => modelLabel(alias));
      }
      return send(res, 200, await seal("kwl-quota-view", { tid: t.tid, issued_at: iso(), plan: { id: plan.id, label: plan.label, note: plan.note, period: plan.period, burst: plan.burst, models: planModels, valid_until: t.subscription_until ?? null }, account: me ? { aid: me.aid, email: me.email, name: me.name } : null, accounts_required: t.accounts_required === true, ...view, models, own_recent: ownRecent, personal, own_models: ownModels, ratio_basis: "personal", research: { sources: researchOf(t).enabled ? researchOf(t).sources : [], prodb: prodbAllowedOf(t), office: gov.officeFor(t, dev.cert.memberId) } }));
    }
    // ─── 第 66 批（V40）：本人用量明细翻页（设备签名，同 /v1/quota；签名信封 kwl-usage-page）：before = 只要这一时刻之前的行，至多 100 条；
    // 只给本人的行（uid = 证书成员），字段同 own_recent（不含请求内容）；往前最多 180 天（账本保留期内）
    if (method === "GET" && p === "/v1/quota/usage") {
      const qs = new URL(path, "http://cp").searchParams;
      const beforeRaw = qs.get("before");
      const before = beforeRaw && Number.isFinite(Date.parse(beforeRaw)) ? new Date(Date.parse(beforeRaw)).toISOString() : null;
      if (beforeRaw && !before) throw new CpError(400, "before_invalid", "before 须为时刻（ISO）");
      const lim = Math.min(100, Math.max(1, Number.parseInt(qs.get("limit") ?? "50", 10) || 50));
      const { q, ctx } = qOf(t);
      // 第 68 批（V42）：与 /v1/quota 的 personal 同一分母
      const ownDenom = personalDenom(q, ctx, dev.cert.memberId);
      const r = book.query({ tid: t.tid, uid: dev.cert.memberId, from: dayOf(now() - 180 * DAY_MS), ...(before ? { before } : {}), limit: lim + 1 });
      const rows = r.rows.slice(0, lim).map((x) => ({
        at: x.at,
        // 第 70 批（V44）：同 /v1/quota 的 own_recent
        client_request_id: x.client_request_id ?? null,
        this_device: x.dev === dev.cert.deviceId,
        kind: x.qa ? ("qa" as const) : ("task" as const),
        alias: x.alias,
        label: x.alias ? modelLabel(x.alias) : null,
        tokens_in: (x.usage ?? x.est_usage)?.input ?? 0,
        tokens_cached: (x.usage ?? x.est_usage)?.cached ?? 0,
        tokens_out: (x.usage ?? x.est_usage)?.output ?? 0,
        charge_ratio: ratio(x.charge, ownDenom),
        outcome: x.outcome,
        partial: x.partial === true,
        estimated: x.usage_source === "estimated",
        pending: x.reconcile === "pending",
        in_period: x.day >= q.period_from,
      }));
      const more = r.rows.length > lim;
      return send(res, 200, await seal("kwl-usage-page", { tid: t.tid, uid: dev.cert.memberId, issued_at: iso(), rows, next_before: more && rows.length ? rows[rows.length - 1]!.at : null, ratio_basis: "personal" }));
    }
    // ─── 第 66 批（V40）：客户端模型目录——本所套餐下这台电脑的成员能选哪些模型（设备签名，同 /v1/quota；签名信封 kwl-model-catalog）。
    // 只给别名、显示名、说明、排序、思考方式、能力、入口与可用性；目标、上游、地址、密钥与上游型号一律不下发（modelCatalogBody 只组这些字段）
    if (method === "GET" && p === "/v1/models") {
      const { ctx } = qOf(t);
      return send(res, 200, await seal("kwl-model-catalog", modelCatalogBody(routing, ctx.plan, now(), { tid: t.tid, uid: dev.cert.memberId })));
    }
    if (method === "PUT" && p === "/v1/quota/cap") {
      mark("quota.cap_set");
      requireAdmin(t, dev);
      const b = parseJson(raw);
      // 第 40 批：上限为本月总额度的百分比（monthly_cap_pct）；旧客户端的点数上限明确拒绝
      if ("monthly_cap" in b) throw new CpError(400, "cap_invalid", "已取消点数：月度上限请按百分比设置（monthly_cap_pct）");
      if (!("monthly_cap_pct" in b)) throw new CpError(400, "cap_invalid", "缺少月度上限（不设上限请传 null）");
      {
        const { q, ctx } = qOf(t);
        quotaSetCap(q, ctx, b.monthly_cap_pct, dev.cert.deviceId);
      }
      const ctx = auditCtx.get(res);
      if (ctx) ctx.entry.detail = t.quota.cap_pct === null ? { uncapped: 1 } : { cap_pct: t.quota.cap_pct };
      return send(res, 200, { ok: true, cap_pct: t.quota.cap_pct });
    }
    // ─── 中软侧操作记录（S14 v0）：管理员与合伙人可取本所流水（控制面签名的分页；律所侧另行验链） ───
    if (method === "GET" && p === "/v1/audit") {
      if (!(gov.isRisk(t, dev.cert.memberId) && certIssuerOf(dev.cert) === "firm_root")) requireRevoker(t, dev);
      const after = Number(url.searchParams.get("after") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "500");
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new CpError(400, "audit_range_invalid", "分页参数不合法");
      const page: CpAuditPage = { tid: t.tid, records: auditLog.list(t.tid, after, limit), head: auditLog.head(t.tid), issued_at: iso() };
      return send(res, 200, await seal("kwl-cp-audit-page", page));
    }
    if (method === "GET" && p === "/v1/connectors") {
      return send(res, 200, await seal("kwl-firm-connectors", { tid: t.tid, version: t.connectorsVersion, issued_at: iso(), entries: [...t.connectors.values()] }));
    }
    const v55 = await governanceDeviceRoute(req, res, method, p, url, raw, t, dev, mark);
    if (v55) return;
    if (method === "PUT" && p.startsWith("/v1/anon-matters/")) {
      const anon = decodeURIComponent(p.slice("/v1/anon-matters/".length));
      mark("anon_summary.update", /^[A-Za-z0-9_-]{1,64}$/.test(anon) ? anon : null);
      const s = validateSummary(parseJson(raw));
      if (!s.ok) throw new CpError(400, s.reason, "事项匿名摘要不合法");
      if (s.value.anon !== anon) throw new CpError(400, "summary_anon_mismatch", "匿名编号与路径不符");
      // 第 76 批（D-352，对抗式审查 R1-03）：已停用 / 移出成员的电脑不能再改本所事项的摘要；版本一次至多前进 10,000——
      // 原来任一设备推一份版本 2^53−1 的摘要即可把事项钉死（负责人之后 +1 的更新一律被忽略，网关对该事项一直拒绝，只能改库恢复）
      requireDeviceMemberActive(t, dev);
      const prev = t.anon.get(anon);
      if (s.value.version > (prev?.version ?? 0) + SUMMARY_VERSION_STEP_MAX) throw new CpError(409, "summary_version_jump", "事项摘要的版本跳得太多，没有采用");
      // 版本更高的才替换；同一版本按更严合并（信息落后的设备不能把摘要改回较宽——复核 S6-A07）
      // 第 76 批（R4-03）：版本更低的也按更严合并——收紧（升级别、依据不全、换私有端点）不论版本一律生效，放宽才要求版本更高。
      // 原来更低版本被静默丢弃仍回 200：某台设备把版本推高（每次 ≤ 10,000 仍可连推）后，负责人此后的收紧一律不生效且没有任何报错。
      // 应答带上云端现行版本与这次是否改变了摘要，客户端与运维可见。
      const merged = !prev || s.value.version > prev.version ? s.value : stricterSummary(prev, s.value);
      // 版本更低、合并后级别 / 端点 / 依据都没变：保持原样（不因 updated_at 前进而推进订阅版本）
      const next = prev && s.value.version < prev.version && merged.level === prev.level && merged.endpoint === prev.endpoint && merged.basis_complete === prev.basis_complete ? prev : merged;
      const changed = !prev || canonicalJson(prev) !== canonicalJson(next);
      if (changed) {
        t.anon.set(anon, next);
        feedVersion += 1;
      } else auditCtx.delete(res); // 摘要没有变化：不记
      return send(res, 200, { ok: true, version: next.version, changed, ...(prev && s.value.version < prev.version ? { stale: true } : {}) });
    }

    // ─── 起草 → 管理员设备签名 → 发布（律所策略、连接器登记） ───
    if (method === "GET" && p === "/v1/drafts") {
      requireAdmin(t, dev);
      return send(res, 200, { drafts: [...t.drafts.values()].filter((d) => !d.published_at) });
    }
    if (method === "POST" && p === "/v1/drafts") {
      const draftId = `drf_${randomBytes(8).toString("hex")}`;
      mark("draft.create", draftId);
      requireAdmin(t, dev);
      const b = parseJson(raw);
      if (b.kind === "policy") {
        const body = validatePolicyBody(b.body);
        if (!body.ok) throw new CpError(400, body.reason, "策略内容不合法");
        const days = Math.min(30, Math.max(1, Math.floor(Number(b.ttl_days ?? 30)) || 30));
        const iat = now();
        // 版本 = 当前已发布版本 + 1（草稿不占版本号：未发布的草稿再多，发布出去的版本也只比上一版大一——复核 S6-B29）
        const doc: FirmPolicyDoc = { kind: "kwl-firm-policy", v: 1, tid: t.tid, version: (t.policy?.doc.version ?? 0) + 1, issued_at: iso(iat), expires_at: iso(iat + days * DAY_MS), body: body.value };
        const d: DraftRecord = { draft_id: draftId, kind: "policy", doc, admin_signatures: [], created_by: dev.cert.deviceId, created_at: iso(), published_at: null };
        t.drafts.set(draftId, d);
        return send(res, 200, { draft: d, relaxations: policyRelaxations(doc.body) });
      }
      if (b.kind === "connector") {
        const c = (b.connector ?? {}) as Record<string, unknown>;
        const id = String(c.connector_id ?? "");
        // 版本 = 该连接器已发布过的最高版本 + 1（撤下后重新登记也不回退；草稿不占版本号——复核 S6-B29）
        const prior = Math.max(
          t.connectors.get(id)?.doc.version ?? 0,
          ...[...t.drafts.values()].filter((x) => x.kind === "connector" && x.published_at && (x.doc as FirmConnectorDoc).connector_id === id).map((x) => (x.doc as FirmConnectorDoc).version),
        );
        const doc = { kind: "kwl-firm-connector", v: 1, tid: t.tid, connector_id: id, version: prior + 1, name: c.name, server: c.server, url: c.url, max_data_level: c.max_data_level, tools: c.tools, registered_at: iso() };
        const check = validateConnectorDoc(doc);
        if (!check.ok) throw new CpError(400, check.reason, "连接器登记不合法");
        const d: DraftRecord = { draft_id: draftId, kind: "connector", doc: check.value, admin_signatures: [], created_by: dev.cert.deviceId, created_at: iso(), published_at: null };
        t.drafts.set(draftId, d);
        return send(res, 200, { draft: d });
      }
      throw new CpError(400, "draft_kind_invalid", "只支持律所策略与连接器登记");
    }
    const m = /^\/v1\/drafts\/(drf_[0-9a-f]{16})(\/signatures|\/publish)?$/.exec(p);
    if (m) {
      if (method === "POST" && m[2]) mark(m[2] === "/signatures" ? "draft.sign" : "draft.publish", m[1]!);
      const d = t.drafts.get(m[1]!);
      if (!d) throw new CpError(404, "draft_unknown", "草稿不存在");
      requireAdmin(t, dev);
      if (method === "GET" && !m[2]) return send(res, 200, { draft: d });
      if (d.published_at) throw new CpError(409, "draft_published", "草稿已发布");
      const bytes = signingBytesOf(d);
      if (method === "POST" && m[2] === "/signatures") {
        const b = parseJson(raw);
        const sig = { cert: b.cert as DeviceCertificate, sig: String(b.sig ?? "") };
        const v = adminCheck(t, bytes, [sig], new Date(now()), true);
        if (v.devices.length !== 1) throw new CpError(400, "admin_signature_invalid", `管理员签名无效：${v.problems.join("、")}`);
        if (!d.admin_signatures.some((s) => s.cert.deviceId === sig.cert.deviceId)) d.admin_signatures.push(sig);
        return send(res, 200, { draft: d });
      }
      if (method === "POST" && m[2] === "/publish") {
        if (d.kind === "policy") {
          const doc = d.doc as FirmPolicyDoc;
          if (policyRelaxations(doc.body).length > 0 && !adminCheck(t, bytes, d.admin_signatures, new Date(now()), true).ok) {
            throw new CpError(409, "admin_threshold_not_met", `放宽类策略需 ${adminThresholdForEdition(t.edition)} 名管理员设备签名`);
          }
          if (t.policy && t.policy.doc.version >= doc.version) throw new CpError(409, "draft_stale", "已有同版本或更高版本的策略发布：本草稿已过时，请重新起草");
          t.policy = { doc, admin_signatures: d.admin_signatures };
          // 同号及更早的未发布草稿作废（复核 S6-C11：否则已签名的过时草稿可被投给尚未接受同号版本的设备，造成同号异文）
          for (const [id, x] of t.drafts) if (id !== d.draft_id && !x.published_at && x.kind === "policy" && (x.doc as FirmPolicyDoc).version <= doc.version) t.drafts.delete(id);
        } else {
          const doc = d.doc as FirmConnectorDoc;
          if (!adminCheck(t, bytes, d.admin_signatures, new Date(now()), true).ok) throw new CpError(409, "admin_threshold_not_met", `连接器登记需 ${adminThresholdForEdition(t.edition)} 名管理员设备签名`);
          const cur = t.connectors.get(doc.connector_id);
          const published = Math.max(cur?.doc.version ?? 0, ...[...t.drafts.values()].filter((x) => x.kind === "connector" && x.published_at && (x.doc as FirmConnectorDoc).connector_id === doc.connector_id).map((x) => (x.doc as FirmConnectorDoc).version));
          if (published >= doc.version) throw new CpError(409, "draft_stale", "该连接器已有同版本或更高版本的登记发布：本草稿已过时，请重新起草");
          t.connectors.set(doc.connector_id, { doc, admin_signatures: d.admin_signatures });
          for (const [id, x] of t.drafts) {
            if (id !== d.draft_id && !x.published_at && x.kind === "connector" && (x.doc as FirmConnectorDoc).connector_id === doc.connector_id && (x.doc as FirmConnectorDoc).version <= doc.version) t.drafts.delete(id);
          }
          t.connectorsVersion += 1;
        }
        d.published_at = iso();
        feedVersion += 1;
        return send(res, 200, { ok: true, draft: d });
      }
    }
    // 撤下连接器（收紧：管理员设备即可）
    const rc = /^\/v1\/connectors\/([a-z][a-z0-9_-]{1,40})$/.exec(p);
    if (method === "DELETE" && rc) {
      mark("connector.remove", rc[1]!);
      requireAdmin(t, dev);
      if (t.connectors.delete(rc[1]!)) t.connectorsVersion += 1;
      return send(res, 200, { ok: true, version: t.connectorsVersion });
    }
    // ─── 成员邀请与入组批准（第 13 批；管理员设备） ───
    if (method === "POST" && p === "/v1/invitations") {
      mark("invitation.create");
      requireAdmin(t, dev);
      // 第 72 批（契约 §3.1）：取消“发第一张成员邀请就悄悄转团队”——个人工作室要先就地升级
      if (kindOf(t) === "personal") throw new CpError(409, "upgrade_required", "个人工作室要先升级为团队，才能邀请同事");
      const b = parseJson(raw);
      const role = String(b.role ?? "lawyer");
      if (role !== "lawyer" && role !== "partner" && role !== "assistant" && role !== "admin") throw new CpError(400, "role_invalid", "角色不合法");
      const ttl = Number(b.ttl_hours ?? 72);
      const r = issueCode(t, { kind: "member", member: { slug: String(b.member_slug ?? ""), name: b.name == null ? null : String(b.name), role }, ttlHours: Number.isFinite(ttl) ? Math.min(ttl, 7 * 24) : 72, by: dev.cert.deviceId });
      auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "device", id: dev.cert.deviceId, fp: certFingerprint(dev.cert) }, action: "invitation.create", target: r.activation_id }, written: false });
      return send(res, 200, { ok: true, ...r });
    }
    if (method === "GET" && p === "/v1/invitations") {
      requireAdmin(t, dev);
      const list = [...t.activations.values()]
        .filter((r) => r.kind === "member")
        .map((r) => ({
          activation_id: r.id,
          member: r.member,
          status: r.status !== "consumed" && r.status !== "revoked" && Date.parse(r.expires_at) <= now() && r.status === "open" ? "expired" : r.status,
          created_at: r.created_at,
          expires_at: r.expires_at,
          claimed_at: r.claimed_at,
          consumed_at: r.consumed_at,
        }));
      return sendRaw(res, 200, { ok: true, invitations: list });
    }
    const rir = /^\/v1\/invitations\/([A-Za-z0-9_-]{1,64})\/revoke$/.exec(p);
    if (method === "POST" && rir) {
      mark("invitation.revoke", rir[1]!);
      requireAdmin(t, dev);
      const r = t.activations.get(rir[1]!);
      if (!r || r.kind !== "member") throw new CpError(404, "activation_unknown", "没有这个邀请");
      viaRoute(() => ops.revokeActivationCode(t.tid, r.id, { by: dev.cert.deviceId }));
      return send(res, 200, { ok: true });
    }
    // ─── 第 72 批（U-2，D-304）：账号签发钥登记的团队成员电脑申请“接收团队共享事项”（事后确认） ───
    // 发起：本人账号会话 + 这台 account_ca 电脑的设备签名；成员身份有效、团队空间；同一台同时只一个待处理申请（重发原样返回）。
    // 申请只引用这台电脑现有设备记录里的编号与两把公钥（请求体不带公钥——控制面与成员都改不了申请里的公钥）
    if (method === "POST" && p === "/v1/join-requests/upgrade") {
      const me = sessionOf(req, true)!;
      if (me.a.tid !== t.tid || uidOfAccount(me.a) !== dev.cert.memberId) throw new CpError(403, "session_member_mismatch", "登录的账号不是这台电脑上的成员：请用本机成员的账号重新登录");
      if (me.s.kind !== "desktop" || me.s.device_id !== dev.cert.deviceId) throw new CpError(401, "session_invalid", "登录已失效，请重新登录");
      requireDeviceMemberActive(t, dev);
      if (personalOf(t)) throw new CpError(409, "team_only", "个人工作空间没有团队共享事项");
      if (certIssuerOf(dev.cert) !== "account_ca") throw new CpError(409, "already_firm_root", "这台电脑已可接收团队共享事项");
      if (!t.root_public_key_pem) throw new CpError(409, "root_not_enrolled", "团队还没有完成开通");
      const open = [...t.joinRequests.values()].find((x) => x.kind === "upgrade" && x.device_id === dev.cert.deviceId && x.status === "pending" && Date.parse(x.created_at) + 7 * DAY_MS > now());
      if (open) return send(res, 200, { ok: true, join_request_id: open.id, status: open.status, created_at: open.created_at });
      if ([...t.joinRequests.values()].filter((x) => x.status === "pending").length >= 100) throw new CpError(409, "too_many_pending", "等待批准的申请过多");
      const jr: JoinRequestRecord = {
        id: newRecordId("jr"),
        kind: "upgrade",
        aid: me.a.aid,
        activation_id: "",
        member_slug: me.a.member_slug,
        // 新证书的角色：证书角色与账号当前角色取低（P0-2 同一口径；被降级的成员不会借此拿回原角色）
        role: effectiveRoleOf(t, dev) as JoinRequestRecord["role"],
        device_id: dev.cert.deviceId,
        sign_pub: dev.cert.signPublicKeyPem,
        enc_pub: dev.cert.encPublicKeyPem,
        created_at: iso(),
        status: "pending",
        decided_at: null,
        decided_by: null,
        cert: null,
        firm_bundle: null,
        admin_mac: null,
      };
      t.joinRequests.set(jr.id, jr);
      mark("device.upgrade_request", dev.cert.deviceId);
      return send(res, 200, { ok: true, join_request_id: jr.id, status: jr.status, created_at: jr.created_at });
    }
    // 取回 / 撤回：只认发起申请的这台电脑的设备签名（不要会话：批准时这台电脑可能已退出登录，取回证书不扩大任何权限）
    const ruf = /^\/v1\/join-requests\/([A-Za-z0-9_-]{1,64})\/(fetch|withdraw)$/.exec(p);
    if (method === "POST" && ruf) {
      const jr = t.joinRequests.get(ruf[1]!);
      if (!jr || jr.kind !== "upgrade" || jr.device_id !== dev.cert.deviceId) throw new CpError(404, "join_unknown", "没有这个申请");
      const expired = jr.status === "pending" && Date.parse(jr.created_at) + 7 * DAY_MS <= now();
      if (ruf[2] === "withdraw") {
        if (jr.status === "pending" && !expired) {
          Object.assign(jr, { status: "withdrawn", decided_at: iso(), decided_by: "member" });
          mark("device.upgrade_withdraw", dev.cert.deviceId);
        }
        return send(res, 200, { ok: true, status: expired ? "expired" : jr.status });
      }
      const status = expired ? "expired" : jr.status;
      // 第 72 批（补测 D5）：带处理时刻（过期的按到期时刻），成员电脑据此一直显示“管理员没有确认这次申请（时刻）”
      const decidedAt = expired ? iso(Date.parse(jr.created_at) + 7 * DAY_MS) : jr.decided_at;
      // 设计评分第三轮 C18：确认后成员电脑写一行正向状态“（11 月 27 日 15:31 由某某确认）”——确认人取批准那台电脑所属成员在本团队的名字（取不到不给）
      const approver = status === "approved" && jr.decided_by ? accountOfMember(t.tid, t.devices.get(jr.decided_by)?.cert.memberId ?? "")?.name ?? null : null;
      return sendRaw(res, 200, { ok: true, status, decided_at: decidedAt, ...(status === "approved" ? { cert: jr.cert, root_public_key_pem: t.root_public_key_pem, decided_by_name: approver } : {}) });
    }
    if (method === "GET" && p === "/v1/join-requests") {
      requireAdmin(t, dev);
      const list = [...t.joinRequests.values()]
        .filter((x) => x.status === "pending" && Date.parse(x.created_at) + 7 * DAY_MS > now())
        .filter((x) => x.kind !== "upgrade" || upgradeLive(t, x))
        // 第 76 批：账号新电脑的申请，成员已移出 / 停用或角色已改的不再列（含升级前留下、没被作废的旧申请）
        .filter((x) => (accountJoinState(t, x) ?? "ok") === "ok")
        .map((x) => {
          if (x.kind === "upgrade") {
            const acc = accounts.get(x.aid ?? "");
            const d = t.devices.get(x.device_id);
            // 第 72 批（补测 D3）：律师没给这台电脑起名时，按最近一次桌面登录的平台派生“Mac 电脑 · 第 N 台”（与客户端电脑选择页同一口径；第 N 台取编号 _D<n>，没有为第 1 台）
            const plat = acc?.logins?.find((l) => l.device_id === x.device_id && l.platform)?.platform ?? [...sessions.values()].filter((y) => y.device_id === x.device_id && y.kind === "desktop" && accounts.get(y.aid)?.tid === t.tid).sort((y, z) => z.last_seen_at.localeCompare(y.last_seen_at))[0]?.client?.platform ?? null;
            const kindLabel = plat === "win32" ? "Windows 电脑" : plat === "darwin" ? "Mac 电脑" : plat === "linux" ? "Linux 电脑" : "电脑";
            const nth = accountDeviceIndex(firmSlugOf(t.tid) ?? "", x.member_slug, x.device_id) || 1;
            return { id: x.id, kind: "upgrade", activation_id: null, member_slug: x.member_slug, role: x.role, device_id: x.device_id, sign_pub: x.sign_pub, enc_pub: x.enc_pub, created_at: x.created_at, mac: null, via: "upgrade", account: acc ? { email: null, name: acc.name } : null, device_name: d?.name ?? `${kindLabel} · 第 ${nth} 台` };
          }
          const r = t.activations.get(x.activation_id);
          const acc = r?.via_account ? accounts.get(r.via_account) : undefined;
          // 第 76 批第三轮评分 N1-4：与成员表同一口径（安全审查 P2-4：团队管理员只看打码邮箱）；核对靠本人读出的 12 位核对码，不靠邮箱
          return { id: x.id, activation_id: x.activation_id, member_slug: x.member_slug, role: x.role, device_id: x.device_id, sign_pub: x.sign_pub, enc_pub: x.enc_pub, created_at: x.created_at, mac: x.mac ?? null, via: r?.via_account ? "account" : "invitation", account: acc ? { email: maskEmail(emailOf(acc)), name: acc.name } : null };
        });
      return sendRaw(res, 200, { ok: true, join_requests: list });
    }
    const rja = /^\/v1\/join-requests\/([A-Za-z0-9_-]{1,64})\/(approve|reject)$/.exec(p);
    if (method === "POST" && rja) {
      const approve = rja[2] === "approve";
      mark(approve ? "join.approve" : "join.reject", rja[1]!);
      requireAdmin(t, dev);
      const jr = t.joinRequests.get(rja[1]!);
      // V55 G0⑧：核对码三次不一致的申请已自动拒绝，不能再批
      if (jr?.decided_by === "check_code") throw new CpError(409, "check_code_locked", "核对码三次不一致，这份申请已自动拒绝：请当面或回拨他登记的电话核实后，让他重新申请");
      const vh = approve ? parseJson(raw).verified_how : undefined;
      if (vh !== undefined && !Object.hasOwn(HOW_TEXT, String(vh))) throw new CpError(400, "verified_how_invalid", "核对方式须为 in_person / phone / video / other");
      if (jr && vh !== undefined) jr.verified_how = vh as keyof typeof HOW_TEXT;
      if (!jr || jr.status !== "pending" || Date.parse(jr.created_at) + 7 * DAY_MS <= now()) throw new CpError(404, "join_unknown", "没有这个待批准的申请");
      // 第 72 批（U-2，D-304）：成员电脑“接收团队共享事项”——只认本所律所根签的新证书（控制面自己签不出来），同编号、同两把公钥、同成员与角色；
      // 批准即把设备记录的证书原位换成它（设备目录随之更新，管理员电脑同步后即可把团队共享事项的密钥包给这台电脑）
      if (jr.kind === "upgrade") {
        mark(approve ? "device.upgrade_approve" : "device.upgrade_reject", jr.device_id);
        if (!approve) {
          Object.assign(jr, { status: "rejected", decided_at: iso(), decided_by: dev.cert.deviceId });
          return send(res, 200, { ok: true, status: jr.status });
        }
        if (!upgradeLive(t, jr)) throw new CpError(409, "upgrade_stale", "这台电脑或它所属的成员身份已变化（已移除、已停用、已移出团队、角色已调整或已确认过）：请刷新");
        const b = parseJson(raw);
        const cert = b.cert as DeviceCertificate | undefined;
        if (!cert || typeof cert !== "object" || !t.root_public_key_pem) throw new CpError(400, "cert_missing", "缺少设备证书");
        const cv = verifyDeviceCertificate(cert, t.root_public_key_pem, new Date(now()));
        const d = t.devices.get(jr.device_id)!;
        const same =
          certIssuerOf(cert) === "firm_root" &&
          cert.deviceId === jr.device_id &&
          cert.signPublicKeyPem === jr.sign_pub &&
          cert.encPublicKeyPem === jr.enc_pub &&
          cert.signPublicKeyPem === d.cert.signPublicKeyPem &&
          cert.encPublicKeyPem === d.cert.encPublicKeyPem &&
          cert.memberId === d.cert.memberId &&
          cert.role === jr.role;
        if (!cv.ok || !same) throw new CpError(400, "cert_mismatch", "设备证书与申请不一致或不是本所律所根签发");
        d.cert = cert;
        Object.assign(jr, { status: "approved", decided_at: iso(), decided_by: dev.cert.deviceId, cert });
        gov.deviceAdded(t, { deviceId: cert.deviceId, uid: cert.memberId, issuer: "firm_root", how: jr.verified_how ? HOW_TEXT[jr.verified_how] : "没有填写" });
        t.directoryVersion += 1;
        feedVersion += 1;
        return send(res, 200, { ok: true, status: jr.status, directory_version: t.directoryVersion });
      }
      const rec = t.activations.get(jr.activation_id);
      if (!rec || rec.status !== "claimed") throw new CpError(409, "activation_not_claimed", "该邀请已作废或已使用");
      // 第 76 批：账号新电脑的申请——这个账号须仍是本所在用的成员（已移出、已停用的不能再批出律所根签的证书）
      if (approve && rec.via_account) {
        const st = accountJoinState(t, jr);
        if (st === "member_inactive") throw new CpError(409, "member_inactive", "这位成员已被移出或停用：这份申请已失效，不能再批准（刷新后不再显示）");
        // 申请提交后角色改过：按旧申请签出的证书会带旧角色（降级的成员会拿回原角色）——不批；本人重新登录即按现在的角色申请
        if (st === "role_changed") throw new CpError(409, "role_changed", "这位成员的角色在提交申请后改过：这份申请已失效，不能再批准（刷新后不再显示）；本人重新登录后会按现在的角色重新申请");
      }
      if (approve) {
        const b = parseJson(raw);
        const cert = b.cert as DeviceCertificate | undefined;
        if (!cert || typeof cert !== "object" || !t.root_public_key_pem) throw new CpError(400, "cert_missing", "缺少设备证书");
        const cv = verifyDeviceCertificate(cert, t.root_public_key_pem, new Date(now()));
        // 证书须由本所律所根签发，且与申请里的设备、两把公钥、邀请的成员与角色逐项一致（控制面不能替管理员改任何一项）
        const firmSlug = firmSlugOf(t.tid);
        const same =
          cert.deviceId === jr.device_id &&
          cert.signPublicKeyPem === jr.sign_pub &&
          cert.encPublicKeyPem === jr.enc_pub &&
          cert.memberId === `usr_${firmSlug}_${jr.member_slug}` &&
          cert.role === jr.role;
        if (!cv.ok || !same) throw new CpError(400, "cert_mismatch", "设备证书与申请不一致或不是本所律所根签发");
        const fb = b.firm_bundle as FirmBundle | undefined;
        const fbOk =
          !!fb &&
          typeof fb.recovery_public_key_pem === "string" &&
          fb.recovery_public_key_pem.length <= 4096 &&
          typeof fb.sig === "string" &&
          verifyBytes(t.root_public_key_pem, firmBundleBytes(t.tid, t.root_public_key_pem, fb.recovery_public_key_pem), fb.sig);
        if (!fbOk) throw new CpError(400, "firm_bundle_invalid", "律所公钥包缺失或签名无效");
        const amac = String(b.admin_mac ?? "");
        // 账号新设备入组（D-186）没有邀请码本机段：批准方人工核对核对码，没有批准核对段
        if (!rec.via_account && !/^[0-9a-f]{64}$/.test(amac)) throw new CpError(400, "admin_mac_missing", "缺少批准核对段");
        Object.assign(jr, { status: "approved", decided_at: iso(), decided_by: dev.cert.deviceId, cert, firm_bundle: { recovery_public_key_pem: fb!.recovery_public_key_pem, sig: fb!.sig }, admin_mac: rec.via_account ? null : amac });
        rec.status = "consumed";
        rec.consumed_at = iso();
        rec.member.name = null;
      } else {
        Object.assign(jr, { status: "rejected", decided_at: iso(), decided_by: dev.cert.deviceId });
      }
      return send(res, 200, { ok: true, status: jr.status });
    }
    // 吊销（收紧：管理员或合伙人设备即可）；尚未登记的设备编号记预先吊销（复核 S6-B31）
    const rd = /^\/v1\/devices\/([^/]{1,200})\/revoke$/.exec(p);
    if (method === "POST" && rd) {
      mark("device.revoke", rd[1]!);
      requireRevoker(t, dev);
      // 第 72 批（A3 R4）：合伙人只能吊销非管理员的电脑
      if (effectiveRoleOf(t, dev) === "partner" && ((d0) => !!d0 && (accountOfMember(t.tid, d0.cert.memberId)?.role ?? d0.cert.role) === "admin")(t.devices.get(rd[1]!))) throw new CpError(403, "partner_cannot_revoke_admin", "合伙人不能移除管理员的电脑");
      const b = parseJson(raw);
      // 本请求的审计由路由记（运维包装不再记一条“运营吊销”）；仍经 ops 调用（演练可替换 ops 模拟被攻破的控制面）
      viaRoute(() => ops.revokeDevice(t.tid, rd[1]!, { cert: b.cert, by: dev.cert.deviceId }));
      return send(res, 200, { ok: true, directory_version: t.directoryVersion });
    }
    const rs = /^\/v1\/seats\/([^/]{1,200})\/revoke$/.exec(p);
    if (method === "POST" && rs) {
      mark("seat.revoke", t.seatsByUser.get(decodeURIComponent(rs[1]!))?.sid ?? null);
      requireRevoker(t, dev);
      if (effectiveRoleOf(t, dev) === "partner" && accountOfMember(t.tid, decodeURIComponent(rs[1]!))?.role === "admin") throw new CpError(403, "partner_cannot_revoke_admin", "合伙人不能收回管理员的席位");
      if (!t.seatsByUser.has(decodeURIComponent(rs[1]!))) throw new CpError(404, "seat_unknown", "成员没有席位");
      viaRoute(() => ops.revokeSeat(t.tid, decodeURIComponent(rs[1]!)));
      return send(res, 200, { ok: true, directory_version: t.directoryVersion });
    }
    throw new CpError(404, "not_found", "没有这条路由");
  }

  // ═══ 第 72 批（D-305，契约 §3）：团队邀请、就地升级、移出 / 退出团队、席位分配；统一归属断言（A3 R6） ═══
  /** 归属断言：这个账号是这个租户的成员，否则 404（不区分“不存在”与“别家的”）。新接口与 /v1/firm/* 一律经它取成员。 */
  const requireMemberOf = (t: TenantRecord, aid: string): AccountRecord => {
    const x = accounts.get(aid);
    if (!x || x.tid !== t.tid) throw new CpError(404, "account_unknown", "本团队没有这个成员");
    return x;
  };
  /** 归属断言：这台电脑是这名成员的（同一租户），否则 404。 */
  const requireDeviceOf = (t: TenantRecord, x: AccountRecord, deviceId: string): DeviceRecord => {
    const d = x.tid === t.tid ? accountDevices(x).find((y) => y.cert.deviceId === deviceId) : undefined;
    if (!d) throw new CpError(404, "device_unknown", "这台电脑不属于这名成员");
    return d;
  };
  const TEAM_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  const TEAM_CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}$/;
  const TEAM_INVITE_TTL_MS = 7 * DAY_MS;
  const teamInviteMac = (code: string): string => createHmac("sha256", codePepper).update(`kwl-team-invite/1\n${code}`).digest("hex");
  const normalizeTeamCode = (v: unknown): string | null => {
    if (typeof v !== "string" || v.length > 40) return null;
    const x = v.toUpperCase().replace(/[\s-]/g, "");
    return TEAM_CODE_RE.test(x) ? x : null;
  };
  const newTeamCode = (): string => {
    let out = "";
    for (const x of randomBytes(16)) out += TEAM_CODE_ALPHABET[x % TEAM_CODE_ALPHABET.length];
    return out;
  };
  const inviteStatusOf = (r: TeamInviteRecord): TeamInviteRecord["status"] => (r.status === "open" && Date.parse(r.expires_at) <= now() ? "expired" : r.status);
  const teamInviteView = (r: TeamInviteRecord) => ({ id: r.id, name: r.name, role: r.role, phone_hint: r.phone_hint ?? null, created_by: r.created_by.startsWith("staff:") ? "platform" : "team", created_at: r.created_at, expires_at: r.expires_at, status: inviteStatusOf(r), accepted_by: r.accepted_by ?? null, accepted_at: r.accepted_at ?? null });
  /** 接受邀请的来源限流：同一来源 10 分钟内 10 次没核对上（码错、过期、已用）即暂停（防枚举；核对成功不计）。 */
  const inviteWindow = new Map<string, { win: number; n: number }>();
  /**
   * 按码找团队邀请：码错、过期、已用、已撤销、租户不是团队或订阅已到期，统一 400 invite_invalid（不区分，防枚举）。
   * count = false：同一请求里第二次核对（注册时核过验证码再看一次），不再计入限流。
   */
  const findTeamInvite = (src: string, raw: unknown, count = true, phoneMasked?: string | null): { t: TenantRecord; r: TeamInviteRecord } => {
    const win = Math.floor(now() / 600_000);
    if (count) {
      if (inviteWindow.size > 50_000) for (const [k, w] of inviteWindow) if (w.win !== win) inviteWindow.delete(k);
      const w = inviteWindow.get(src);
      if (w && w.win === win && w.n >= 10) throw new CpError(429, "rate_limited", "邀请码尝试过于频繁，请 10 分钟后再试");
    }
    const fail = () => {
      if (count) {
        const w = inviteWindow.get(src);
        if (!w || w.win !== win) inviteWindow.set(src, { win, n: 1 });
        else w.n += 1;
      }
      return new CpError(400, "invite_invalid", "邀请码不正确或已失效：请向团队管理员重新获取");
    };
    const code = normalizeTeamCode(raw);
    if (!code) throw fail();
    const mac = teamInviteMac(code);
    for (const t of tenants.values())
      for (const r of t.team_invites?.values() ?? [])
        if (sameHexStr(r.code_hash, mac)) {
          if (inviteStatusOf(r) !== "open" || kindOf(t) !== "team" || !licenseValid(t)) throw fail();
          if (phoneMasked !== undefined && !hintMatches(r, phoneMasked)) throw fail();
          return { t, r };
        }
    throw fail();
  };
  /** 发一张团队邀请（团队管理员会话或运营代发）：码只此一次明文。 */
  const createTeamInvite = (t: TenantRecord, b: Record<string, unknown>, by: string) => {
    if (kindOf(t) !== "team") throw new CpError(409, "upgrade_required", "个人工作室要先升级为团队，才能邀请同事");
    if (!validName(b.name)) throw new CpError(400, "name_invalid", "请填写被邀请人的姓名（1–40 个字符）");
    const role = b.role === undefined ? "lawyer" : b.role;
    if (role !== "lawyer" && role !== "partner" && role !== "assistant" && role !== "admin") throw new CpError(400, "role_invalid", "角色须为 lawyer / partner / assistant / admin");
    let hint: string | null = null;
    if (b.phone_hint !== undefined && b.phone_hint !== null && b.phone_hint !== "") {
      const ph = typeof b.phone_hint === "string" ? normalizePhone(b.phone_hint) : null;
      if (!ph && !(typeof b.phone_hint === "string" && /^[0-9*]{3,11}$/.test(b.phone_hint))) throw new CpError(400, "phone_hint_invalid", "手机号提示须为手机号或其打码（如 139****7201）");
      // 只存打码，不存完整手机号
      hint = ph ? maskPhone(ph) : String(b.phone_hint);
    }
    const inv = t.team_invites ?? (t.team_invites = new Map());
    for (const [k, r] of inv) if (inviteStatusOf(r) !== "open" && Date.parse(r.created_at) + 90 * DAY_MS < now()) inv.delete(k);
    if ([...inv.values()].filter((r) => inviteStatusOf(r) === "open").length >= 200) throw new CpError(409, "invites_too_many", "未接受的邀请太多：请先撤销不用的邀请");
    const code = newTeamCode();
    const at = now();
    const r: TeamInviteRecord = { id: newId("tiv"), code_hash: teamInviteMac(code), name: String(b.name).trim(), role, phone_hint: hint, created_by: by, created_at: iso(at), expires_at: iso(at + TEAM_INVITE_TTL_MS), status: "open" };
    inv.set(r.id, r);
    return { invite: teamInviteView(r), code: code.match(/.{4}/g)!.join("-") };
  };
  const teamTrialSeats = (): number => {
    const v = (catalog.settings as { team_trial_seats?: unknown }).team_trial_seats;
    return typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= 1000 ? v : 3;
  };
  /**
   * 个人工作室就地升级为团队（契约 §3.1；同一 tid，不可逆）：kind → team、成员电脑策略 auto、改名；试用期内席位 = max(现席位, team_trial_seats ?? 3)；套餐不变。
   * 事项、成果、电脑都不动。审计明细只记数字（审计流水的 detail 只收数字）：席位前后、是否改名。
   */
  const upgradeTeam = (t: TenantRecord, nameRaw: unknown): Record<string, number> => {
    if (kindOf(t) !== "personal") throw new CpError(409, "not_personal", "这个工作空间已经是团队");
    const mine = [...accounts.values()].filter((x) => x.tid === t.tid);
    if (mine.length !== 1) throw new CpError(409, "not_sole_member", "只有个人工作室的唯一成员可以把它升级为团队");
    const name = typeof nameRaw === "string" ? nameRaw.trim() : "";
    if (name.length < 2 || name.length > 40 || !validDisplayName(name)) throw new CpError(400, "team_name_invalid", "团队名称须为 2～40 个字");
    const seatsFrom = t.seats;
    const renamed = (t.name ?? "") !== name ? 1 : 0;
    const trial = t.plan === catalog.settings.trial_plan;
    const seatsTo = trial ? Math.max(t.seats, teamTrialSeats()) : t.seats;
    if (seatsTo !== t.seats) viaRoute(() => ops.setPlan(t.tid, { seats: seatsTo }));
    t.kind = "team";
    gov.edit(t).office_members = [];
    // 团队加电脑走团队自己的批准：个人的“新电脑先确认”不再适用，留着会关不掉
    for (const x of mine) delete x.new_device_confirm;
    t.personal = false;
    t.member_device_policy = "auto";
    t.name = name;
    t.directoryVersion += 1;
    feedVersion += 1;
    return { seats_from: seatsFrom, seats_to: t.seats, renamed, trial: trial ? 1 : 0 };
  };
  /** 收回席位（不吊销设备）；返回是否真的收回了一个。 */
  const releaseSeat = (t: TenantRecord, uid: string): boolean => {
    const s0 = t.seatsByUser.get(uid);
    if (!s0 || s0.revoked_at) return false;
    s0.revoked_at = iso();
    t.directoryVersion += 1;
    feedVersion += 1;
    return true;
  };
  /** 手动分配席位（团队管理员 / 运营）：不超过席位数。 */
  /**
   * 第 74 批（QB-7）：“重置开通”的前提——运营恢复“律所根已登记、却没有任何管理员账号”的律所（负责人在登录页“使用开通码”开通、电脑上没有账号，
   * 之后同码、新码都被“根已登记即拒创始码”挡住）。要求账号登录、要求开通码、律所根已登记、订阅没终止，且没有任何管理员账号（停用的也算），
   * 也没有曾为管理员的账号（第 74 批 SR3-P1-2：创始 / 自助注册的账号即使已被降级也算；最后一个管理员账号不能降级）。
   * 返回不满足的原因（null = 可以重置）。“根已登记即拒创始码”本身不放宽：重置之前那条照旧拒；重置要复核、记审计，重置后的新码另由开通专员发。
   */
  const activationResetProblem = (t: TenantRecord): { code: string; message: string } | null => {
    if (t.accounts_required !== true) return { code: "reset_not_applicable", message: "这家客户不要求账号登录：不适用重置开通" };
    if (t.activation_required !== true) return { code: "reset_not_applicable", message: "这家客户开通不要求开通码（旧租户）：不适用重置开通" };
    if (tenantStatus(t) === "terminated") return { code: "tenant_terminated", message: "订阅已终止：不能重置开通" };
    if (!t.root_public_key_pem) return { code: "not_enrolled", message: "这家律所还没有开通：由开通专员发创始开通码即可，不用重置" };
    if ([...accounts.values()].some((a) => a.tid === t.tid && a.role === "admin")) return { code: "has_admin", message: "这家律所已有管理员账号：不能重置开通" };
    // 第 74 批（SR3-P1-2）：曾为管理员的账号也算——创始 / 自助注册 / 离所工作室的账号建立时即管理员（1.9.0 之前可能已被先停用、再降级）。
    // 1.9.0 起最后一个管理员账号（含停用的）不能降级（demoteBlocked），管理员账号不会从有变成没有，所以“此刻没有”即“从没有过”
    if ([...accounts.values()].some((a) => a.tid === t.tid && (a.created_via === "founder_code" || a.created_via === "self" || a.created_via === "team_exit"))) return { code: "has_admin", message: "这家律所有过管理员账号（创始账号已停用或被降级也算）：不能重置开通" };
    return null;
  };
  /**
   * 重置开通：撤下已登记的律所根，连同它签发的电脑（账号签发钥登记的电脑不靠律所根，保留）、律所公钥包、管理员签过的策略与连接器；
   * 收回没有账号的成员的席位（席位编号记入 retired_seats，照旧按吊销下发）；作废还没用的开通码、成员邀请与待批准的入组申请。
   * 之后这家律所回到“待开通”，由开通专员重发创始开通码，负责人在注册页填码注册。返回各项件数（进审计 detail，只有数字）。
   */
  const resetActivation = (t: TenantRecord, by: string): { devices: number; seats: number; codes: number; join_requests: number } => {
    const withAccount = new Set([...accounts.values()].filter((a) => a.tid === t.tid).map((a) => uidOfAccount(a)));
    let devices = 0;
    for (const [id, d] of [...t.devices]) {
      if (certIssuerOf(d.cert) === "account_ca") continue;
      t.devices.delete(id);
      devices += 1;
    }
    t.preRevoked.clear();
    let seats = 0;
    for (const [uid, x] of [...t.seatsByUser]) {
      if (withAccount.has(uid)) continue;
      t.retired_seats = [...(t.retired_seats ?? []), x.sid];
      t.seatsByUser.delete(uid);
      seats += 1;
    }
    let codes = 0;
    for (const r of t.activations.values()) {
      if (r.via_account || (r.status !== "open" && r.status !== "claimed")) continue;
      r.status = "revoked";
      r.member.name = null;
      codes += 1;
    }
    let joinRequests = 0;
    for (const jr of t.joinRequests.values()) {
      if (jr.status !== "pending") continue;
      Object.assign(jr, { status: "rejected", decided_at: iso(), decided_by: by });
      joinRequests += 1;
    }
    t.root_public_key_pem = null;
    t.firm_bundle = null;
    t.connectors.clear();
    t.connectorsVersion += 1;
    t.drafts.clear();
    publishStrictest(t);
    t.directoryVersion += 1;
    feedVersion += 1;
    return { devices, seats, codes, join_requests: joinRequests };
  };
  const assignSeat = (t: TenantRecord, x: AccountRecord): SeatRecord => {
    const uid = uidOfAccount(x);
    const cur = t.seatsByUser.get(uid);
    if (cur && !cur.revoked_at) throw new CpError(409, "seat_assigned", "这名成员已经有席位");
    if (x.status !== "active") throw new CpError(409, "account_disabled", "停用的成员不能分配席位：请先启用");
    const used = [...t.seatsByUser.values()].filter((y) => !y.revoked_at).length;
    if (used >= t.seats) throw new CpError(409, "seats_full", `席位已用满（共 ${t.seats} 个）：请先收回一个席位，或联系中软增加席位`);
    t.seatCounter += 1;
    const rec: SeatRecord = { sid: `seat_${t.tid}_${t.seatCounter}`, uid, assigned_at: iso(), revoked_at: null };
    // 第 76 批（控制台评分第一轮 P2-1 追查时发现）：新分配会覆盖这名成员被收回的旧席位记录，旧编号随之从吊销席位里掉出去——
    // 收回前签的旧席位令牌（最长 seatTtl）在网关、检索又能用；再收回新席位时他仍能用 AI。旧编号的令牌还可能有效时记入 retired_seats，照旧按吊销下发
    if (cur?.revoked_at && now() - Date.parse(cur.revoked_at) < (seatTtl + 3600) * 1000 && !(t.retired_seats ?? []).includes(cur.sid)) t.retired_seats = [...(t.retired_seats ?? []), cur.sid];
    t.seatsByUser.set(uid, rec);
    t.directoryVersion += 1;
    feedVersion += 1;
    return rec;
  };
  const lastAdmin = (t: TenantRecord, x: AccountRecord): boolean => x.role === "admin" && x.status === "active" && ![...accounts.values()].some((y) => y.tid === t.tid && y.aid !== x.aid && y.role === "admin" && y.status === "active");
  /**
   * 第 74 批（SR3-P1-2）：这是本律所 / 团队里最后一个管理员**账号**（不论启用、停用、已移出）。降级（运营代办、团队侧）与按邀请回到团队改角色都不能让
   * 管理员账号从有变成没有——“重置开通”的前提“没有任何管理员账号”因此只对从没有过管理员的律所成立（原来先停用、再降级即可绕过）。
   */
  const lastAdminAccount = (t: TenantRecord, x: AccountRecord): boolean => x.role === "admin" && ![...accounts.values()].some((y) => y.tid === t.tid && y.aid !== x.aid && y.role === "admin");
  /** 降级前的管理员保护（有效管理员 + 管理员账号两道）；不拦返回 null。 */
  const demoteBlocked = (t: TenantRecord, x: AccountRecord, role: string): CpError | null => {
    if (role === "admin") return null;
    if (lastAdmin(t, x)) return new CpError(409, "last_admin", "这是本团队最后一名有效管理员，不能降级");
    if (lastAdminAccount(t, x)) return new CpError(409, "last_admin", "这是本团队最后一个管理员账号（已停用的也算），不能降级：请先把另一位成员设为管理员");
    return null;
  };
  /**
   * 移出团队（契约 §3.4；退出团队同一效果）：停用这个成员身份（disabled_by = team）+ 释放席位 + 吊销会话；设备记录保留（离所交接后再移除）。
   * 停用的成员设备随订阅进暂停名单（网关 ≤ 15 秒拒绝）；这个人的其他工作空间不受影响。
   */
  /** 安全审查 P2-3：撤回这名成员发出、还没被接受的团队邀请（移出、退出、从管理员降级时）；返回撤回张数。 */
  const revokeInvitesBy = (t: TenantRecord, x: AccountRecord): number => {
    let n = 0;
    for (const r of t.team_invites?.values() ?? [])
      if (r.created_by === `account:${x.aid}` && inviteStatusOf(r) === "open") {
        r.status = "revoked";
        n += 1;
      }
    return n;
  };
  /** 第 74 批（D-316）：成员行与移出应答里的交接计数（没上报过为 null）。 */
  const handoverOf = (x: AccountRecord): HandoverReport | null =>
    x.handover && typeof x.handover.reported_at === "string" ? { sole_owner_matters: x.handover.sole_owner_matters, controller_matters: x.handover.controller_matters, reported_at: x.handover.reported_at } : null;
  /**
   * 第 74 批（D-316）：移出前核对交接状态——上报过、计数 > 0 而请求没带 waive_handover: true → 409 handover_pending（带计数，不含任何事项信息）；
   * 没上报过（旧客户端、长期离线）不拦。计数只是提示，不构成权限。
   */
  const handoverGate = (x: AccountRecord, b: Record<string, unknown>): { report: HandoverReport | null; waived: boolean } => {
    const report = handoverOf(x);
    const pending = !!report && (report.sole_owner_matters > 0 || report.controller_matters > 0);
    if (pending && b.waive_handover !== true) {
      throw new CpError(409, "handover_pending", `${x.name}的电脑上报他还是 ${report!.sole_owner_matters} 个团队共享事项的唯一负责人${report!.controller_matters > 0 ? `、管着 ${report!.controller_matters} 个事项的同事之间同步` : ""}：请先请他交接，或勾选“放弃交接”后再移出`, { handover: report });
    }
    return { report, waived: pending };
  };
  /** 移出审计明细里的一项（审计明细至多 4 项）：放弃了交接记 handover_waived = 1；当时的两个计数另记一条 team.handover_waived。 */
  const handoverAudit = (ho: { report: HandoverReport | null; waived: boolean }): Record<string, number> => (ho.waived ? { handover_waived: 1 } : {});
  /** 放弃交接的那一条审计（只收数字：当时上报的两个计数）；没放弃为 null。 */
  const handoverWaivedEntry = (t: TenantRecord, actor: CpAuditActor, x: AccountRecord, ho: { report: HandoverReport | null; waived: boolean }): Omit<AuditEntry, "result"> | null =>
    ho.waived && ho.report ? { tid: t.tid, actor, action: "team.handover_waived", target: x.aid, detail: { sole_owner_matters: ho.report.sole_owner_matters, controller_matters: ho.report.controller_matters } } : null;
  /** 第 74 批（D-329）：这个人领到试用的时刻（null = 没领过）；主账号上还没有字段的（进程内新建、没经过读回）按回填口径现算。 */
  const trialAt = (pr: AccountRecord): string | null => (pr.trial_granted_at === undefined ? trialEvidenceAt(pr, [...accounts.values()].filter((y) => y.person === pr.aid)) : pr.trial_granted_at);
  /** 第 74 批（D-329）：现在离开团队、云端为他开的个人工作室带不带试用——从没领过试用、且平台注册策略为开放。 */
  const exitStudioTrial = (a: AccountRecord): boolean => catalog.settings.registration === "open" && trialAt(primaryOf(a)) === null;
  /** 这个人除了 x 还有没有可用的工作空间（成员身份有效、租户还在）。 */
  const hasOtherWorkspace = (x: AccountRecord): boolean => workspacesOf(primaryOf(x)).some((y) => y.aid !== x.aid && memberActive(y) && tenants.has(y.tid));
  /**
   * 第 74 批（D-317，A6 C-4）：离开团队（被移出 / 本人退出）时这个人没有别的可用工作空间（多为凭团队邀请注册的人）——为他开一个个人工作室：
   * 新租户（与自助注册同一套餐与试用口径：trial_plan / trial_seats / trial_days），新律所根由他的电脑首次登录时生成（onboarding needs_founder_setup）；
   * 账号是指向他主账号的关联账号（邮箱、手机号、密码仍在主账号上，原手机号照常登录），登录缺省进这里。
   * 与原团队完全隔离：不迁入任何团队事项、设备、席位与额度；不记原团队任何信息。平台停用这个人时不开。返回新账号（没开为 null）。
   */
  const openExitStudio = (x: AccountRecord): AccountRecord | null => {
    if (personBlocked(x) || hasOtherWorkspace(x)) return null;
    const pr = primaryOf(x);
    const set = catalog.settings;
    const email = emailOf(x);
    const name = `${pr.name}的工作室`.slice(0, 40);
    // 第 74 批（D-329，SR-P0-1）：试用按人只给一次——只有这个人从没领过试用、且平台注册策略为开放（不填码即可自助领试用）时带标准试用；
    // 否则建为内置“无 AI 额度”套餐的工作室（可登录、看本机内容；要用 AI 须购买）。开通方式记 team_exit（运营可单列）
    const trial = exitStudioTrial(pr);
    const nt = viaRoute(() =>
      ops.createTenant({ tid: newFirmTid(email ?? ""), edition: "team", seats: trial ? set.trial_seats : 1, subscriptionDays: set.trial_days, plan: trial ? set.trial_plan : NO_AI_PLAN_ID, ...(validDisplayName(name) ? { name } : {}), activationRequired: true, accountsRequired: true, createdVia: "team_exit" }),
    );
    if (trial) pr.trial_granted_at = iso();
    else if (pr.trial_granted_at === undefined) pr.trial_granted_at = trialAt(pr);
    const at = iso();
    const y: AccountRecord = { aid: newId("acc"), email: null, name: pr.name, status: "active", disabled_reason: null, tid: nt.tid, member_slug: newMemberSlug(nt, email), role: "admin", pw: null, pw_changed_at: null, created_at: at, created_via: "team_exit", last_login_at: null, failed: { count: 0, first_at: null, locked_until: null }, device_limit: null, quota_limit: null, person: pr.aid };
    accounts.set(y.aid, y);
    indexAccount(y);
    pr.last_workspace = y.aid;
    feedVersion += 1;
    return y;
  };
  /** 个人工作室开出来的那条审计（记在新工作室自己的流水里，执行者是这个人在工作室的账号；不记原团队任何信息）。 */
  const exitStudioEntry = (y: AccountRecord): Omit<AuditEntry, "result"> => ({ tid: y.tid, actor: { kind: "account", id: y.aid }, action: "workspace.exit_studio", target: y.aid, detail: { trial: tenants.get(y.tid)?.plan === NO_AI_PLAN_ID ? 0 : 1 } });
  const removeMember = (t: TenantRecord, x: AccountRecord, reason: string): { sessions_revoked: number; seat_released: number; invites_revoked: number; studio: AccountRecord | null } => {
    // FX3：已是本人退出的再被“移出”仍记退出（否则“移出 → 启用”就绕过了“退出的只能重新邀请”）
    const wasLeft = x.status === "disabled" && x.disabled_kind === "left";
    x.status = "disabled";
    // 安全审查 P0-1：已被平台停用的保持 platform（否则“移出 → 启用”就绕过了平台停用）
    if (x.disabled_by !== "platform") x.disabled_by = "team";
    // 设计评分 C12：记下是被移出还是本人退出（成员列表与“用户”页据此分开显示；启用时清掉）
    if (x.disabled_by !== "platform") x.disabled_kind = reason === "team_left" || wasLeft ? "left" : "removed";
    const seat = releaseSeat(t, uidOfAccount(x)) ? 1 : 0;
    const n = revokeSessions((y) => y.aid === x.aid, reason);
    const inv = revokeInvitesBy(t, x);
    // 第 76 批第二轮评分 7-5/9-3：他“账号新电脑”的认领与待批准申请一并作废（原来留着：管理员仍看得到、可批准，他的新电脑一直显示“还在等批准”）
    voidAccountJoins(t, x, "member_removed");
    const pr = primaryOf(x);
    if (pr.last_workspace === x.aid) delete pr.last_workspace;
    // 第 74 批（D-317）：没有别的可用工作空间 → 开个人工作室（调用方据 studio 记审计；不回给管理员——那是这个人在别处的信息）
    const studio = openExitStudio(x);
    feedVersion += 1;
    return { sessions_revoked: n, seat_released: seat, invites_revoked: inv, studio };
  };
  /**
   * 安全审查 P2-3：邀请带 phone_hint 时，接受人（这个人的主账号）验证过的手机号末 4 位须与之一致；没有手机号即不符。
   * 不符与码错同样回 invite_invalid（不区分，防枚举）。
   */
  const hintMatches = (r: TeamInviteRecord, masked: string | null): boolean => {
    if (!r.phone_hint) return true;
    const want = (/(\d+)$/.exec(r.phone_hint)?.[1] ?? "").slice(-4);
    if (!want) return true;
    return !!masked && masked.endsWith(want);
  };
  /** 发重置短信给成员本人绑定的手机号（A3 R3：管理员拿不到明文）。dry-run 部署只记录、不回码。 */
  const sendResetSmsTo = async (x: AccountRecord): Promise<{ phone_masked: string; expires_in_s: number; dry_run?: true; delivery?: "unconfirmed" }> => {
    const pr = primaryOf(x);
    const phone = pr.phone ? openText(sealKey, pr.phone.sealed, `kwl-account-phone/1\n${pr.aid}`) : null;
    if (!phone) throw new CpError(409, "phone_unbound", "这名成员还没有绑定手机号：请让本人在登录页用“忘记密码”找回，或联系中软客服");
    const mode = smsMode(sms, smsAllowDryRun, "reset");
    if (!mode.ok) throw smsFail(mode.code);
    const pm = phoneMacOf(phone);
    smsBudget(pm, "firm-admin");
    const code = newSmsCode(sms.code_length);
    const rec = issueSmsCode("reset", pm, code);
    const logBase = { at: iso(), purpose: "reset" as SmsPurpose, phone: maskPhone(phone), by: null };
    const reply = { phone_masked: maskPhone(phone), expires_in_s: sms.ttl_minutes * 60 };
    if (mode.mode === "dry_run") {
      logSms({ ...logBase, result: "dry_run", code: null, provider_code: null });
      return { ...reply, dry_run: true };
    }
    const creds = smsCreds(sms, sealKey);
    if (!creds) {
      reg.smsCodes.delete(rec.id);
      throw smsFail("sms_not_configured");
    }
    persistNow();
    const r = await outsideLock(submailSendCode(creds, { to: phone, project: smsProject(sms, "reset")!, code, signName: sms.sign_name!, ttlMinutes: sms.ttl_minutes }, smsOpts));
    // 第 75 批（O-2）：超时同律师端发码——保留验证码、如实说“可能已发出”
    if (!r.ok && smsDeliveryUnknown(r.code)) {
      logSms({ ...logBase, result: "unconfirmed", code: r.code, provider_code: r.provider_code });
      persistNow();
      return { ...reply, delivery: "unconfirmed" };
    }
    if (!r.ok) {
      reg.smsCodes.delete(rec.id);
      logSms({ ...logBase, result: "failed", code: r.code, provider_code: r.provider_code });
      persistNow();
      throw smsFail(r.code);
    }
    logSms({ ...logBase, result: "sent", code: null, provider_code: null });
    return reply;
  };

  // ═══ 第 46 批：成员网页接口（契约 §3.2、§3.3）：/v1/me/*（成员本人）、/v1/firm/*（admin 读写、partner 只读，其余 403） ═══
  const aggOut = (x: Agg) => ({ tokens_in: x.tokens_in, tokens_cached: x.tokens_cached, tokens_out: x.tokens_out, requests: x.requests, value_cny: x.requests && x.unpriced && !x.value_micro ? null : cny(x.value_micro), errors: x.errors });
  // 第 72 批（A1 M8）：用量“按模型”的显示名与客户端模型目录同一口径（modelMetaOf：占位名换成 K3 / K2.6）
  function modelLabel(alias: string): string {
    // 第 77、78 批：托管智能体的两个计费别名不在路由表里——给律师与运营看用途名，不露别名
    if (alias === "kha-research") return "专业数据库检索";
    if (alias === "kha-office") return "通用办公（PPT、文档等）";
    const m = routing.models.find((x) => x.alias === alias);
    return m ? modelMetaOf(m).label : alias;
  }
  const daysOf = (url: URL) => Math.min(90, Math.max(1, Number(url.searchParams.get("days") ?? "30") || 30));
  const memberLabel = (t: TenantRecord, uid: string | null) => {
    const acc = uid ? accountOfMember(t.tid, uid) : undefined;
    return acc ? acc.name : uid ? uid.replace(`usr_${t.tid.slice(4)}_`, "") : "（未关联成员）";
  };
  const firmRecordView = (t: TenantRecord, r: UsageRow) => ({ at: r.at, request_id: r.request_id, member: memberLabel(t, r.uid), aid: r.aid, alias: r.alias, label: r.alias ? modelLabel(r.alias) : null, tokens_in: r.usage?.input ?? 0, tokens_cached: r.usage?.cached ?? 0, tokens_out: r.usage?.output ?? 0, value_cny: r.value_micro === null ? null : cny(r.value_micro), usage_source: r.usage_source, outcome: r.outcome, partial: r.partial === true, note: billingNote(r) });
  // ─── V55 G0①：成员（人）的两步验证重置 ───
  /** 这个人在他是管理员的每个团队里，另外还有没有有效的管理员（全部团队都有才算有）。 */
  const otherAdmins = (a: AccountRecord): AccountRecord[] => {
    const teams = workspacesOf(primaryOf(a)).filter((x) => x.role === "admin" && memberActive(x) && ((t) => !!t && kindOf(t) === "team")(tenants.get(x.tid)));
    // 他在别处也是管理员的：那边的管理员不受这边约束，交客服核验身份
    if (teams.length !== 1 || teams[0]!.aid !== a.aid) return [];
    return [...accounts.values()].filter((y) => y.tid === a.tid && y.aid !== a.aid && y.role === "admin" && memberActive(y));
  };
  const noteMfa = (a: AccountRecord, title: string, text: string): void => {
    for (const x of workspacesOf(primaryOf(a))) {
      const t = tenants.get(x.tid);
      if (t && kindOf(t) === "team" && (x.role === "admin" || x.aid === a.aid)) gov.notify(t, [...gov.withRole(t, "admin"), uidOfAccount(x)], { kind: "mfa_changed", level: "warn", title, text, refs: { member: uidOfAccount(x) } });
    }
  };
  const resetMemberMfa = (a: AccountRecord, by: string): number => {
    const pr = primaryOf(a);
    pr.second_factor = null;
    pr.second_factor_pending = null;
    const ids = personAids(a);
    noteMfa(a, `${a.name}的两步验证已重置`, `由${by}重置。他下次登录网页控制台要重新绑定；不是他本人要求的，请立即停用他的账号。`);
    return revokeSessions((x) => ids.has(x.aid) && x.kind === "web", "mfa_reset");
  };

  /** V55：改人、确认风控与删除、离职停用——本次登录 10 分钟内重新确认过身份才行。 */
  const requireFreshReauth = (s: SessionRecord): void => {
    if (!(s.reauth_until && Date.parse(s.reauth_until) > now())) throw new CpError(401, "reauth_required", "这是重要操作：请先重新确认身份");
  };
  const sendFile = (res: ServerResponse, type: string, filename: string, body: Buffer): void => {
    res.writeHead(200, { "content-type": type, "content-length": body.length, "cache-control": "no-store", "content-disposition": `attachment; filename="${filename}"` });
    res.end(body);
  };
  /** 导出与读敏感记录也要留痕：先记审计并写盘，再发文件。 */
  const auditThenPersist = (res: ServerResponse): void => {
    const ctx = auditCtx.get(res);
    if (ctx && !ctx.written) {
      audit({ ...ctx.entry, result: "ok" });
      ctx.written = true;
    }
    persistNow();
  };
  const riskView = (t: TenantRecord) => ({
    risk: gov.risk(t).map((r) => ({ ...r, name: nameOfUid(t, r.uid), appointed_by_name: nameOfUid(t, r.appointed_by), confirmed_by_name: nameOfUid(t, r.confirmed_by) })),
    proposals: gov.state(t).proposals.slice(0, 20).map((x) => ({ ...x, name: nameOfUid(t, x.uid), proposed_by_name: nameOfUid(t, x.proposed_by), decided_by_name: x.decided_by ? nameOfUid(t, x.decided_by) : null })),
  });
  const relayOpView = (t: TenantRecord, x: RelayOpRequest) => ({ ...x, requested_by_name: nameOfUid(t, x.requested_by), decided_by_name: x.decided_by ? nameOfUid(t, x.decided_by) : null });
  /** V55 第 8 项：一份待确认的放宽；mine / can_decide 给界面决定显示哪几个按钮，真正的判断在 governance.ts。 */
  const changeView = (t: TenantRecord, x: FirmChange, me: string) => ({ ...x, text: gov.changeText(t, x), requested_by_name: nameOfUid(t, x.requested_by), decided_by_name: x.decided_by ? nameOfUid(t, x.decided_by) : null, mine: x.requested_by === me, can_decide: x.status === "pending" && gov.canDecide(t, me, x) });
  const transferView = (t: TenantRecord, x: QuotaTransfer) => ({ id: x.id, from_name: nameOfUid(t, x.from), to_name: nameOfUid(t, x.to), pct: x.pct, at: x.at, by_name: nameOfUid(t, x.by), revoked_at: x.revoked_at, revoked_by_name: x.revoked_by ? nameOfUid(t, x.revoked_by) : null });
  /** 匿名事项编号：与律所电脑同一口径（HMAC-SHA256(租户盐, 租户‖事项) 截 22 字符）。 */
  const anonMatterOf = (t: TenantRecord, matterId: string): string => createHmac("sha256", Buffer.from(t.salt_b64, "base64")).update(`${t.tid}\u0000${matterId}`).digest("base64url").slice(0, 22);
  /** 操作记录里“谁”：导出与页面同一写法。 */
  const auditWho = (t: TenantRecord, r: CpAuditRecord): string => {
    if (r.actor.kind === "account") return accounts.get(r.actor.id)?.tid === t.tid ? accounts.get(r.actor.id)!.name : r.actor.id;
    if (r.actor.kind === "device") return ((d) => (d ? `${memberLabel(t, d.cert.memberId)}的电脑` : r.actor.id))(t.devices.get(r.actor.id));
    return r.actor.kind === "ops" ? "中软平台人员" : r.actor.id;
  };
  /** 操作记录里的“对象”：成员、电脑写名字，事项写编号后几位，其余原样。 */
  const auditTarget = (t: TenantRecord, r: CpAuditRecord): string | null => {
    const x = r.target;
    if (!x || x === t.tid) return null;
    if (x.startsWith("acc_")) return accounts.get(x)?.tid === t.tid ? accounts.get(x)!.name : x;
    if (x.startsWith("usr_")) return nameOfUid(t, x);
    const dev = t.devices.get(x);
    if (dev) return `${memberLabel(t, dev.cert.memberId)}的电脑${dev.name ? `（${dev.name}）` : ""}`;
    const iso0 = /^(mat_[0-9a-f-]{36}):(usr_[A-Za-z0-9_-]+)$/.exec(x);
    if (iso0) return `事项 …${iso0[1]!.slice(-8)}，${nameOfUid(t, iso0[2]!)}`;
    if (x.startsWith("mat_")) return `事项 …${x.slice(-8)}`;
    if (r.action.startsWith("deadline.")) return ({ litigation: "诉讼", arbitration: "仲裁", labor: "劳动仲裁" } as Record<string, string>)[x] ?? null;
    if (x in FIRM_SWITCH_TEXT) return FIRM_SWITCH_TEXT[x as keyof typeof FIRM_SWITCH_TEXT];
    if (r.action.startsWith("matter.")) return `事项 …${x.slice(-6)}`;
    return null;
  };
  const FIRM_SWITCH_TEXT = { team_matters_only: "新建事项一律为团队事项", no_shared_folder_sync: "团队事项不用共享文件夹同步" } as const;
  /** 操作记录页的分类（按动作前缀）。 */
  const AUDIT_GROUPS: Record<string, string[]> = { all: [], member: ["account.", "team.", "invitation.", "seat."], device: ["device.", "join.", "seat_token", "relay_token"], matter: ["matter.", "relay.", "firm.relay_op"], policy: ["isolation.", "deadline.", "firm.", "risk.", "knowledge.", "policy.", "connector.", "draft."], billing: ["quota.", "contract.", "statement.", "refund.", "license.", "usage."] };
  /** 团队月度用量摘要：按成员与匿名事项编号。编号对应本所哪个事项，云端不知道，只能在律所电脑上换算。 */
  const usageByMatter = (t: TenantRecord, month: string) => {
    const rows = new Map<string, { uid: string | null; anon_matter: string | null; kind: "matter" | "qa" | "office" | "research" | "other"; requests: number; tokens_in: number; tokens_out: number }>();
    for (const r of book.scan(`${month}-01`, `${month}-31`, (x) => x.tid === t.tid && x.usage !== null)) {
      const kind = r.qa ? "qa" : r.alias === "kha-office" ? "office" : r.alias === "kha-research" ? "research" : r.anon ? "matter" : "other";
      const k = [r.uid ?? "", kind, r.anon ?? ""].join("\u0000");
      const x = rows.get(k) ?? { uid: r.uid, anon_matter: r.anon ?? null, kind, requests: 0, tokens_in: 0, tokens_out: 0 };
      x.requests += 1;
      x.tokens_in += r.usage!.input;
      x.tokens_out += r.usage!.output;
      rows.set(k, x);
    }
    const all = [...rows.values()].reduce((n, x) => n + x.tokens_in + x.tokens_out, 0);
    return [...rows.values()].map((x) => ({ ...x, name: memberLabel(t, x.uid), share: ratio(x.tokens_in + x.tokens_out, all) })).sort((x, y) => y.tokens_in + y.tokens_out - x.tokens_in - x.tokens_out);
  };
  const USAGE_KIND_TEXT = { matter: "事项任务", qa: "问答", office: "通用办公", research: "专业数据库", other: "没有事项编号的任务" } as const;
  /** 这台电脑的客户端认不认得成员链（没报版本的按不认得）。 */
  const chainCapable = (d: DeviceRecord): boolean => !!d.client_version && d.client_version !== "legacy" && compareVersion(d.client_version, CHAIN_CLIENT_VERSION) >= 0;

  /** V55：控制台的本所治理接口（契约 §12）。返回 true = 已应答。 */
  const governanceFirmRoute = async (_req: IncomingMessage, res: ServerResponse, method: string, p: string, url: URL, raw: string, t: TenantRecord, s: SessionRecord, a: AccountRecord): Promise<boolean> => {
    const uid = uidOfAccount(a);
    const mark = (action: string, target: string | null, detail?: Record<string, number>) => auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action, target, ...(detail ? { detail } : {}) }, written: false });
    const risky = gov.isRisk(t, uid);
    const viewer = a.role === "admin" || a.role === "partner" || risky;
    const needViewer = (): void => {
      if (!viewer) throw new CpError(403, "firm_role_required", "只有本所管理员、合伙人和风控可以查看");
    };
    const needTeam = (): void => {
      if (kindOf(t) !== "team") throw new CpError(403, "team_only", "个人工作室没有团队管理功能：升级为团队后可用");
    };
    const needAdmin = (): void => {
      if (a.role !== "admin") throw new CpError(403, "firm_role_required", "只有本所管理员可以做这项操作");
      needTeam();
    };
    const done = (body: unknown): true => {
      send(res, 200, body);
      return true;
    };
    if (method === "GET" && p === "/v1/firm/governance") {
      needViewer();
      gov.sweep(t);
      const g = gov.state(t);
      const old = [...t.devices.values()].filter((d) => !d.revoked_at && certIssuerOf(d.cert) === "firm_root" && !chainCapable(d));
      return done({
        ok: true,
        team: kindOf(t) === "team",
        me: { uid, role: a.role, risk: risky },
        ...riskView(t),
        usage_stats: { enabled: !g.usage_stats_off, changed_at: g.usage_stats_off?.at ?? null },
        retention_default_days: g.retention_days,
        member_chain: { mode: g.member_chain, client_version: CHAIN_CLIENT_VERSION, old_devices: old.slice(0, 50).map((d) => ({ device_id: d.cert.deviceId, name: d.name ?? null, member: memberLabel(t, d.cert.memberId), version: d.client_version ?? null })), old_count: old.length },
        office: { enabled: officeOf(t).enabled, members: g.office_members },
        members: [...accounts.values()].filter((x) => x.tid === t.tid && memberActive(x)).map((x) => ({ aid: x.aid, uid: uidOfAccount(x), name: x.name, role: x.role })),
        relay_ops: (a.role === "admin" || risky ? g.relay_ops : []).slice(0, 50).map((x) => relayOpView(t, x)),
        confirmations: (a.role === "admin" || a.role === "partner" || risky ? [...g.confirmations.slice(0, 100), ...g.isolation_releases.slice(0, 100)] : []).map((c) => confirmationView(t, c)),
        isolations: [...g.isolations].sort((x, y) => (x.at < y.at ? 1 : -1)).slice(0, 2000).map((x) => ({ matter_id: x.matter_id, allowed: x.allowed, allowed_names: x.allowed.map((u) => nameOfUid(t, u)), at: x.at, by_name: nameOfUid(t, x.by), release: x.release ? { at: x.release.at, requested_by_name: nameOfUid(t, x.release.requested_by), confirmed_by_name: nameOfUid(t, x.release.confirmed_by) } : null })),
        single_confirm: g.single_confirm.map((x) => ({ type: x.type, at: x.at, by_name: nameOfUid(t, x.by) })),
        removals: gov.removalsOf(t).slice(0, 200).map((x) => ({ matter_id: x.matter_id, uid: x.uid, name: nameOfUid(t, x.uid), at: x.at, remaining: x.remaining, erase: x.permit ? { at: x.permit.at, by_name: nameOfUid(t, x.permit.by) } : null })),
        offboarded: g.offboarded.slice(-50).reverse().map((x) => ({ ...x, name: nameOfUid(t, x.uid) })),
        switches: Object.fromEntries(FIRM_SWITCHES.map((k) => [k, ((x) => ({ on: x?.on === true, at: x?.at ?? null, by_name: x ? nameOfUid(t, x.by) : null, confirmed_by_name: x?.confirmed_by ? nameOfUid(t, x.confirmed_by) : null }))(g.switches[k])])),
        search_blocked: Object.entries(g.search_block).sort((x, y) => (x[1].at < y[1].at ? 1 : -1)).slice(0, 200).map(([anon, x]) => ({ anon, at: x.at, by_name: nameOfUid(t, x.by) })),
        changes: g.changes.slice(0, 50).map((x) => changeView(t, x, uid)),
        knowledge: { approvers: g.knowledge_approvers.map((x) => ({ uid: x.uid, name: nameOfUid(t, x.uid), must: x.must, at: x.at, ended_at: x.ended_at, ended_why: x.ended_why ?? null, proposed_by_name: nameOfUid(t, x.proposed_by), confirmed_by_name: nameOfUid(t, x.confirmed_by), licensed_by_name: nameOfUid(t, x.licensed.by), licensed_at: x.licensed.at })).reverse() },
        counts: gov.countsOf(t),
        key_wipes: gov.keyWipesOf(t).map((x) => ({ device_id: x.device_id, name: t.devices.get(x.device_id)?.name ?? null, member: memberLabel(t, x.uid), since: x.since, at: x.done_at, removed: x.removed })),
        audit_head: t.audit_heads?.at(-1) ?? null,
      });
    }
    if (method === "POST" && p === "/v1/firm/risk/proposals") {
      mark("risk.propose", null);
      needTeam();
      requireFreshReauth(s);
      const x = gov.proposeRisk(t, a, parseJson(raw));
      mark("risk.propose", x.uid, { appoint: x.action === "appoint" ? 1 : 0 });
      return done({ ok: true, proposal: x, ...riskView(t) });
    }
    const rp = /^\/v1\/firm\/risk\/proposals\/(rsk_[A-Za-z0-9_-]{16})\/(confirm|reject|withdraw)$/.exec(p);
    if (method === "POST" && rp) {
      mark(`risk.${rp[2]}`, rp[1]!);
      needTeam();
      if (rp[2] === "confirm") requireFreshReauth(s);
      const x = gov.decideRisk(t, a, rp[1]!, rp[2] as "confirm" | "reject" | "withdraw");
      mark(`risk.${rp[2]}`, x.uid, { appoint: x.action === "appoint" ? 1 : 0 });
      return done({ ok: true, proposal: x, ...riskView(t) });
    }
    if (method === "GET" && p === "/v1/firm/matter-confirmations") {
      needViewer();
      gov.sweep(t);
      return done({ ok: true, confirmations: gov.state(t).confirmations.slice(0, 200).map((c) => confirmationView(t, c)) });
    }
    const mc = /^\/v1\/firm\/matter-confirmations\/(mcf_[A-Za-z0-9_-]{16})\/(confirm|reject)$/.exec(p);
    if (method === "POST" && mc) {
      const release = gov.isReleaseId(t, mc[1]!);
      const act = `${release ? "isolation.release" : "matter.confirm"}_${mc[2] === "confirm" ? "approve" : "reject"}`;
      mark(act, mc[1]!);
      requireFreshReauth(s);
      if (release) {
        const y = gov.decideRelease(t, uid, mc[1]!, mc[2] as "confirm" | "reject", parseJson(raw));
        mark(act, y.matter_id);
        return done({ ok: true, confirmation: confirmationView(t, y) });
      }
      const c = gov.decideConfirmation(t, uid, mc[1]!, mc[2] as "confirm" | "reject", parseJson(raw));
      mark(`matter.confirm_${mc[2] === "confirm" ? "approve" : "reject"}`, c.matter_id, { delete: c.action === "delete" ? 1 : 0 });
      return done({ ok: true, confirmation: confirmationView(t, c) });
    }
    // 请中软运营在中继上重置一个事项的副本、或撤销误删：管理员提出，风控确认，运营才能动手
    if (method === "POST" && p === "/v1/firm/relay-ops") {
      mark("firm.relay_op_request", null);
      needAdmin();
      requireFreshReauth(s);
      const x = gov.requestRelayOp(t, a, parseJson(raw));
      mark("firm.relay_op_request", x.request.matter_id, { restore: x.request.what === "restore" ? 1 : 0, duplicate: x.duplicate ? 1 : 0 });
      return done({ ok: true, request: relayOpView(t, x.request), ...(x.duplicate ? { duplicate: true } : {}) });
    }
    const ro = /^\/v1\/firm\/relay-ops\/(rop_[A-Za-z0-9_-]{16})\/(confirm|reject|withdraw)$/.exec(p);
    if (method === "POST" && ro) {
      const act = `firm.relay_op_${ro[2] === "confirm" ? "approve" : ro[2]}`;
      mark(act, ro[1]!);
      needTeam();
      if (ro[2] === "confirm") requireFreshReauth(s);
      const x = gov.decideRelayOp(t, uid, ro[1]!, ro[2] as "confirm" | "reject" | "withdraw", raw ? parseJson(raw) : {});
      mark(act, x.matter_id, { restore: x.what === "restore" ? 1 : 0 });
      return done({ ok: true, request: relayOpView(t, x) });
    }
    // ─── V55 第 8 项：律所开关、按事项关闭外部检索、本所知识库的批准人。收紧即时，放宽由另一个人确认 ───
    const sw = /^\/v1\/firm\/switches\/([a-z_]{1,40})$/.exec(p);
    if (method === "PUT" && sw) {
      mark("firm.switch", sw[1]!);
      needAdmin();
      const on = parseJson(raw).on;
      if (on === false) requireFreshReauth(s);
      const x = gov.setSwitch(t, uid, sw[1]!, on);
      mark("firm.switch", sw[1]!, { on: on ? 1 : 0, pending: x.change ? 1 : 0 });
      return done({ ok: true, applied: x.applied, change: x.change ? changeView(t, x.change, uid) : null });
    }
    if (method === "PUT" && p === "/v1/firm/search-block") {
      mark("matter.search_block", null);
      needAdmin();
      const b = parseJson(raw);
      // 给事项编号（在律所电脑的事项页能复制）或匿名编号；编号在云端只算成匿名编号，不留原文
      const anon = typeof b.matter_id === "string" && GOV_MATTER_ID_RE.test(b.matter_id) ? anonMatterOf(t, b.matter_id) : typeof b.anon === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(b.anon) ? b.anon : null;
      if (!anon || typeof b.blocked !== "boolean") throw new CpError(400, "search_block_invalid", "请填完整的事项编号（mat_ 开头）");
      if (!b.blocked) requireFreshReauth(s);
      const x = gov.setSearchBlock(t, uid, anon, b.blocked);
      mark("matter.search_block", anon, { blocked: b.blocked ? 1 : 0, pending: x.change ? 1 : 0 });
      return done({ ok: true, anon, blocked: x.blocked, change: x.change ? changeView(t, x.change, uid) : null });
    }
    if (method === "POST" && p === "/v1/firm/knowledge-approvers") {
      mark("knowledge.approver_propose", null);
      needAdmin();
      requireFreshReauth(s);
      const x = gov.proposeApprover(t, a, parseJson(raw));
      mark("knowledge.approver_propose", x.change.uid!, { must: x.change.must ? 1 : 0, licensed_declared: 1, duplicate: x.duplicate ? 1 : 0 });
      return done({ ok: true, change: changeView(t, x.change, uid), ...(x.duplicate ? { duplicate: true } : {}) });
    }
    const ka = /^\/v1\/firm\/knowledge-approvers\/(usr_[A-Za-z0-9_-]{1,200})\/(must|end)$/.exec(p);
    if (method === "POST" && ka) {
      const act = ka[2] === "end" ? "knowledge.approver_end" : "knowledge.approver_must";
      mark(act, ka[1]!);
      needAdmin();
      if (ka[2] === "end") {
        gov.endApprover(t, a, ka[1]!);
        return done({ ok: true });
      }
      const must = parseJson(raw).must;
      if (must === true) requireFreshReauth(s);
      const x = gov.setApproverMust(t, a, ka[1]!, must);
      mark(act, ka[1]!, { must: must ? 1 : 0, pending: x.change ? 1 : 0 });
      return done({ ok: true, applied: x.applied, change: x.change ? changeView(t, x.change, uid) : null });
    }
    // ─── V55 04 §6.5 隔离、§13 第 11b 项期限单人确认：只有风控能设 ───
    if (method === "PUT" && p === "/v1/firm/isolations") {
      mark("isolation.set", null);
      needTeam();
      const b = parseJson(raw);
      // 批量导入时可以写登录邮箱：只在本所在用成员里对，对不上的由规则指明是第几条
      if (risky && Array.isArray(b.items)) {
        const byEmail = new Map([...accounts.values()].filter((y) => y.tid === t.tid && memberActive(y)).flatMap((y) => ((e) => (e ? [[e.toLowerCase(), uidOfAccount(y)] as const] : []))(emailOf(y))));
        for (const y of b.items as { allowed?: unknown }[]) if (y && typeof y === "object" && Array.isArray(y.allowed)) y.allowed = y.allowed.map((v) => (typeof v === "string" && v.includes("@") ? (byEmail.get(v.trim().toLowerCase()) ?? v) : v));
      }
      const x = gov.setIsolations(t, uid, b);
      // 改名单可能放人进来：要复核；第一次设是纯收紧，不用
      if (x.changes.some((c) => !c.created)) requireFreshReauth(s);
      for (const c of x.changes) {
        const row = (action: string, target: string, detail?: Record<string, number>) => audit({ tid: t.tid, actor: { kind: "account", id: a.aid }, action, target, result: "ok", ...(detail ? { detail } : {}) });
        row(c.created ? "isolation.set" : "isolation.change", c.matter_id, { added: c.added.length, removed: c.removed.length });
        for (const u of c.added) row("isolation.allow", `${c.matter_id}:${u}`);
        for (const u of c.removed) row("isolation.disallow", `${c.matter_id}:${u}`);
      }
      // 已逐个事项、逐人记过：不再重复记一行总的
      auditCtx.delete(res);
      return done({ ok: true, changed: x.changes.length, unchanged: x.unchanged });
    }
    // 04 §9.3：移出后他电脑上的 AI 工作文件只封存；清除不能恢复，只有风控能允许
    if (method === "PUT" && p === "/v1/firm/erase-removed") {
      const b = parseJson(raw);
      mark("matter.erase_allow", null);
      needTeam();
      const x = gov.allowErase(t, uid, b);
      if (x.created) {
        requireFreshReauth(s);
        mark("matter.erase_allow", `${x.permit.matter_id}:${x.permit.uid}`);
      } else auditCtx.delete(res);
      return done({ ok: true, permit: x.permit, ...(x.created ? {} : { duplicate: true }) });
    }
    if (method === "PUT" && p === "/v1/firm/single-confirm") {
      mark("deadline.single_confirm", null);
      needTeam();
      const x = gov.setSingleConfirm(t, uid, parseJson(raw).types);
      if (x.added.length) requireFreshReauth(s);
      for (const ty of [...x.added, ...x.removed]) audit({ tid: t.tid, actor: { kind: "account", id: a.aid }, action: x.added.includes(ty) ? "deadline.single_allow" : "deadline.single_revoke", target: ty, result: "ok" });
      auditCtx.delete(res); // 上面已按类型逐条记过
      return done({ ok: true, single_confirm: gov.state(t).single_confirm });
    }
    const ch = /^\/v1\/firm\/changes\/(fch_[A-Za-z0-9_-]{16})\/(confirm|reject|withdraw)$/.exec(p);
    if (method === "POST" && ch) {
      const act = `firm.change_${ch[2] === "confirm" ? "approve" : ch[2]}`;
      mark(act, ch[1]!);
      needTeam();
      if (ch[2] === "confirm") requireFreshReauth(s);
      const x = gov.decideChange(t, uid, ch[1]!, ch[2] as "confirm" | "reject" | "withdraw");
      mark(act, x.uid ?? x.anon ?? x.switch ?? x.id, { ...(x.kind === "kb_appoint" || x.kind === "kb_must" ? { knowledge: 1 } : {}) });
      return done({ ok: true, change: changeView(t, x, uid) });
    }
    // ─── V55 第 8 项：看板、额度调拨、操作记录 ───
    const needHead = (): void => {
      if (a.role !== "admin" && a.role !== "partner") throw new CpError(403, "firm_role_required", "只有本所管理员和合伙人可以查看");
    };
    if (method === "GET" && p === "/v1/firm/dashboard") {
      needHead();
      needTeam();
      const T = todayNum(now());
      const keys = activity.memberKeysOf(t.tid);
      const sum = (from: number, to: number): { started: number; done: number; approved: number; exported: number } | null => {
        const cs = keys.map((k) => activity.countsOf(t.tid, k, from, to)).filter((c) => c !== null);
        return cs.length ? { started: cs.reduce((n, c) => n + c.started, 0), done: cs.reduce((n, c) => n + c.done_ok, 0), approved: cs.reduce((n, c) => n + c.approved, 0), exported: cs.reduce((n, c) => n + c.exported, 0) } : null;
      };
      const { q, ctx } = qOf(t);
      const tot = totalsOf(q, ctx);
      const live = [...accounts.values()].filter((x) => x.tid === t.tid && memberActive(x));
      const off = gov.statsOff(t);
      return done({
        ok: true,
        days: 28,
        stats_off: off,
        // 任务、签发、对外版导出来自律所电脑上报的使用统计：只给全所合计，不到人；没有电脑报过 = null（界面写“还没有数据”，不写 0）
        totals: sum(T - 27, T),
        before: sum(T - 55, T - 28),
        weeks: [3, 2, 1, 0].map((w) => ({ from: dayStr(T - w * 7 - 6), to: dayStr(T - w * 7), ...(sum(T - w * 7 - 6, T - w * 7) ?? { started: null, done: null, approved: null, exported: null }) })),
        members: { active: live.length, in_use: live.filter((x) => firmMemberUse(x).in_use_30d).length, seats: t.seats, assigned: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length },
        quota: { used_ratio: ratio(usedOf(q, ctx), tot.total), paused: pausedOf(q, ctx), forecast: forecastExhaust(q, ctx), resets_at: periodBounds(ctx.plan.period, now()).resets_at },
        pending: { releases: gov.state(t).isolation_releases.filter((x) => x.status === "pending").length, risk: gov.state(t).proposals.filter((x) => x.status === "pending").length, confirmations: gov.state(t).confirmations.filter((x) => x.status === "pending").length, changes: gov.state(t).changes.filter((x) => x.status === "pending").length, relay_ops: gov.state(t).relay_ops.filter((x) => x.status === "pending").length },
        personal_matters: gov.countsOf(t),
      });
    }
    if (p === "/v1/firm/quota/allocation" && method === "GET") {
      needHead();
      needTeam();
      const { q, ctx } = qOf(t);
      const seat = Math.max(1, seatUnits(ctx));
      return done({
        ok: true,
        period: q.period_key,
        resets_at: periodBounds(ctx.plan.period, now()).resets_at,
        overage: ctx.contract?.overage ?? null,
        default_multiple: ctx.contract?.member_multiple ?? null,
        members: [...accounts.values()]
          .filter((x) => x.tid === t.tid && memberActive(x))
          .map((x) => {
            const u = uidOfAccount(x);
            const ml = memberLimitOf(ctx, u, q);
            const used = usedOf(q, ctx, u);
            return { aid: x.aid, uid: u, name: x.name, role: x.role, used_pct: Math.round((used / seat) * 1000) / 10, limit_pct: ml.limit === null ? null : Math.round((ml.limit / seat) * 1000) / 10, own_limit: x.quota_limit !== null && x.quota_limit !== undefined, transfer_pct: Math.round((transferNet(q, u) / seat) * 1000) / 10, used_ratio: ml.limit ? ratio(used, ml.limit) : null, hit_days: (q.limit_hits ?? []).filter((h) => h.uid === u && h.day >= q.period_from).map((h) => h.day) };
          }),
        transfers: (q.transfers ?? []).map((x) => transferView(t, x)).reverse(),
      });
    }
    if (method === "POST" && p === "/v1/firm/quota/transfers") {
      mark("quota.transfer", null);
      needAdmin();
      const b = parseJson(raw);
      const from = requireMemberOf(t, String(b.from_aid ?? ""));
      const to = requireMemberOf(t, String(b.to_aid ?? ""));
      if (!memberActive(from) || !memberActive(to)) throw new CpError(409, "transfer_member_inactive", "停用的成员不能调出或调入");
      const { q, ctx } = qOf(t);
      const x = transferQuota(q, ctx, { from: uidOfAccount(from), to: uidOfAccount(to), pct: b.pct, by: uid });
      mark("quota.transfer", to.aid, { pct: x.pct });
      gov.notify(t, [x.from, x.to].filter((u) => u !== uid), { kind: "quota", level: "info", title: `${from.name}调给${to.name} ${x.pct}% 的每席额度`, text: `${a.name}操作，立刻生效，本期有效。` });
      return done({ ok: true, transfer: transferView(t, x) });
    }
    const qt = /^\/v1\/firm\/quota\/transfers\/(qtr_[A-Za-z0-9_-]{16})\/revoke$/.exec(p);
    if (method === "POST" && qt) {
      mark("quota.transfer_revoke", qt[1]!);
      needAdmin();
      const { q, ctx } = qOf(t);
      const x = revokeTransfer(q, ctx, qt[1]!, uid);
      mark("quota.transfer_revoke", accountOfMember(t.tid, x.to)?.aid ?? null, { pct: x.pct });
      gov.notify(t, [x.from, x.to].filter((u) => u !== uid), { kind: "quota", level: "info", title: `撤销了一笔 ${x.pct}% 的额度调拨`, text: `${a.name}操作，立刻生效。` });
      return done({ ok: true, transfer: transferView(t, x) });
    }
    if (method === "GET" && p === "/v1/firm/audit/records") {
      needViewer();
      needTeam();
      const before = Number(url.searchParams.get("before") ?? "");
      const group = url.searchParams.get("group") ?? "all";
      if (!Object.keys(AUDIT_GROUPS).includes(group)) throw new CpError(400, "audit_group_invalid", "没有这个分类");
      const head = auditLog.head(t.tid).seq;
      const out: CpAuditRecord[] = [];
      // 从新到旧按段读，凑满 50 条或读完为止；next 是下一页的起点
      let hi = Number.isSafeInteger(before) && before > 1 ? Math.min(before - 1, head) : head;
      while (hi > 0 && out.length < 50) {
        const lo = Math.max(0, hi - 500);
        const page = auditLog.list(t.tid, lo, hi - lo);
        for (let i = page.length - 1; i >= 0 && out.length < 50; i--) {
          const r = page[i]!;
          hi = r.seq - 1;
          if (group === "all" || AUDIT_GROUPS[group]!.some((x) => r.action.startsWith(x))) out.push(r);
        }
        if (!page.length) break;
        if (out.length < 50) hi = lo;
      }
      return done({ ok: true, records: out.map((r) => ({ seq: r.seq, at: r.at, who: auditWho(t, r), action: r.action, text: AUDIT_ACTION_TEXT[r.action] ?? r.action, target: auditTarget(t, r), ok: r.result === "ok", result: r.result, detail: r.detail ?? null })), next: hi > 0 && out.length === 50 ? hi + 1 : null, total: head });
    }
    // ─── V55 D5：团队看到的合同与结算单 ───
    if (method === "GET" && p === "/v1/firm/contract") {
      needHead();
      return done({ ok: true, ...firmBilling.firmView(t) });
    }
    const fs0 = /^\/v1\/firm\/statements\/(stm_[A-Za-z0-9_-]{16})\/export$/.exec(p);
    if (method === "GET" && fs0) {
      mark("statement.export", fs0[1]!);
      needHead();
      const format = url.searchParams.get("format") ?? "xlsx";
      if (format !== "xlsx" && format !== "csv") throw new CpError(400, "export_format_invalid", "格式须为 xlsx 或 csv");
      const f = statementFile(t, statementOf(t, fs0[1]!, false), format);
      auditThenPersist(res);
      sendFile(res, f.type, f.filename, f.body);
      return true;
    }
    if (method === "PUT" && ["/v1/firm/usage-stats", "/v1/firm/retention", "/v1/firm/member-chain", "/v1/firm/office-members"].includes(p)) {
      mark(`firm.${p.slice("/v1/firm/".length).replace("-", "_")}`, t.tid);
      needAdmin();
      const b = parseJson(raw);
      const g = gov.edit(t);
      if (p.endsWith("usage-stats")) {
        if (typeof b.enabled !== "boolean") throw new CpError(400, "usage_stats_invalid", "enabled 须为 true 或 false");
        g.usage_stats_off = b.enabled ? null : (g.usage_stats_off ?? { at: iso(), by: uid });
        mark("firm.usage_stats", t.tid, { enabled: b.enabled ? 1 : 0 });
        return done({ ok: true, enabled: b.enabled });
      }
      if (p.endsWith("retention")) {
        if (!(b.days === null || (Number.isSafeInteger(b.days) && (b.days as number) >= 365 && (b.days as number) <= 36_500))) throw new CpError(400, "retention_invalid", "保留期须为 365–36500 天，或不设（null）");
        g.retention_days = b.days as number | null;
        mark("firm.retention", t.tid, { days: g.retention_days ?? 0 });
        return done({ ok: true, days: g.retention_days });
      }
      if (p.endsWith("member-chain")) {
        if (b.mode !== "transition" && b.mode !== "required") throw new CpError(400, "member_chain_invalid", "mode 须为 transition 或 required");
        g.member_chain = b.mode;
        feedVersion += 1;
        mark("firm.member_chain", t.tid, { required: b.mode === "required" ? 1 : 0 });
        return done({ ok: true, mode: b.mode });
      }
      // V55 G0②：只按人开通，不再有“全员”——全选也存成名单，之后新加入的成员要另开
      if (b.members === null) throw new CpError(400, "office_members_required", "通用办公只能按人开通：请逐个选成员");
      if (!(Array.isArray(b.members) && b.members.length <= 2000 && b.members.every((u: unknown) => typeof u === "string" && !!accountOfMember(t.tid, u)))) throw new CpError(400, "office_members_invalid", "名单里有不是本所成员的编号");
      const was = g.office_members;
      g.office_members = [...new Set(b.members as string[])];
      const active = [...accounts.values()].filter((x) => x.tid === t.tid && memberActive(x)).length;
      mark("firm.office_members", t.tid, { opened: g.office_members.length, opened_before: was === null ? active : was.length, members: active });
      return done({ ok: true, members: g.office_members });
    }
    if (method === "GET" && p === "/v1/firm/audit/export") {
      mark("firm.audit_export", t.tid);
      needViewer();
      const day = /^\d{4}-\d{2}-\d{2}$/;
      const from = url.searchParams.get("from") ?? dayOf(now() - 30 * DAY_MS);
      const to = url.searchParams.get("to") ?? dayOf(now());
      const format = url.searchParams.get("format") ?? "csv";
      const fromMs = Date.parse(`${from}T00:00:00+08:00`);
      const toMs = Date.parse(`${to}T00:00:00+08:00`) + DAY_MS;
      if (!day.test(from) || !day.test(to) || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs || toMs - fromMs > 400 * DAY_MS || (format !== "csv" && format !== "json" && format !== "xlsx")) throw new CpError(400, "export_range_invalid", "日期须为 YYYY-MM-DD、至多 400 天；格式须为 csv、xlsx 或 json");
      const all: CpAuditRecord[] = [];
      for (;;) {
        const page = auditLog.list(t.tid, all.length, 500);
        all.push(...page);
        if (page.length < 500) break;
      }
      const first = all.findIndex((r) => Date.parse(r.at) >= fromMs);
      const recs = first < 0 ? [] : all.slice(first).filter((r) => Date.parse(r.at) < toMs);
      const office = records.list(t.tid, "office", fromMs, toMs);
      const labels = records.list(t.tid, "labels", fromMs, toMs);
      mark("firm.audit_export", t.tid, { records: recs.length, office: office.length, labels: labels.length });
      if (format === "json") {
        // 每日链头连同信封一起给：离线用 verifyHeadsAgainstRecords(heads, records, tid, start) 即可核对这一段没有被改写
        const start = recs.length ? { seq: recs[0]!.seq - 1, hash: recs[0]!.prev } : { seq: 0, hash: AUDIT_GENESIS };
        const heads = await seal("kwl-audit-heads", auditHeadsBody(t));
        auditThenPersist(res);
        sendFile(res, "application/json; charset=utf-8", `firm-audit-${from}-${to}.json`, Buffer.from(JSON.stringify({ tid: t.tid, from, to, exported_at: iso(), start, records: recs, heads, office_records: office, label_records: labels, personal_matters: gov.countsOf(t) }, null, 1)));
        return true;
      }
      const whoIs = (r: CpAuditRecord): string => auditWho(t, r);
      const local = (x: string): string => new Date(Date.parse(x) + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");
      const head = ["类别", "时间（北京）", "谁", "做了什么", "对象", "结果", "明细", "序号"];
      const rows: (string | number | null)[][] = [
        ...recs.map((r) => ["操作记录", local(r.at), whoIs(r), AUDIT_ACTION_TEXT[r.action] ?? r.action, r.target ?? "", r.result === "ok" ? "成功" : `未成功（${r.result}）`, r.detail ? Object.entries(r.detail).map(([k, v]) => `${k}=${v}`).join("；") : "", r.seq]),
        ...office.map((r) => ["通用办公去向", local(r.at), nameOfUid(t, r.uid), `第 ${r.turn} 轮（${OFFICE_MODE_TEXT[r.mode]}）`, r.matter_anon ?? "", "", r.files.map((f) => `${f.dir === "out" ? "发出" : "取回"} ${f.name}（${f.size} 字节，SHA-256 ${f.sha256}）`).join("；"), null]),
        ...labels.map((r) => ["对外版标识日志", local(r.at), nameOfUid(t, r.uid), "导出带标识的对外版", "", "", `${r.size} 字节，SHA-256 ${r.sha256}`, null]),
        // V55 第 8 项：本所成员的个人事项数量——只有全所合计一个数，不到人、不含内容
        ...((c) => [["个人事项数量", c.as_of ? local(c.as_of) : "", "", "本所成员的个人事项合计", "", "", c.personal_matters === null ? "还没有电脑报过" : `${c.personal_matters} 个（${c.members} 名成员里 ${c.reported_members} 名的电脑报过）`, null]])(gov.countsOf(t)),
      ];
      auditThenPersist(res);
      if (format === "xlsx") sendFile(res, XLSX_TYPE, `firm-audit-${from}-${to}.xlsx`, writeXlsx([{ name: "审计记录", header: head, rows, widths: [16, 20, 16, 28, 34, 14, 60, 8] }]));
      else sendFile(res, "text/csv; charset=utf-8", `firm-audit-${from}-${to}.csv`, Buffer.from(csv(head, rows)));
      return true;
    }
    if (method === "GET" && p === "/v1/firm/usage/matters") {
      if (a.role !== "admin" && a.role !== "partner") throw new CpError(403, "firm_role_required", "只有本所管理员和合伙人可以查看本所用量");
      const month = url.searchParams.get("month") ?? dayOf(now()).slice(0, 7);
      const format = url.searchParams.get("format") ?? "json";
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !["json", "csv", "xlsx"].includes(format)) throw new CpError(400, "usage_month_invalid", "month 须为 YYYY-MM，format 须为 json、csv 或 xlsx");
      const rows = usageByMatter(t, month);
      if (format === "json") return done({ ok: true, month, rows });
      mark("firm.usage_export", t.tid, { rows: rows.length });
      const head = ["成员", "用途", "匿名事项编号", "请求数", "输入 token", "输出 token", "占本月用量（%）"];
      const out = rows.map((r) => [r.name, USAGE_KIND_TEXT[r.kind], r.anon_matter ?? "", r.requests, r.tokens_in, r.tokens_out, Math.round((r.share ?? 0) * 1000) / 10]);
      auditThenPersist(res);
      if (format === "xlsx") sendFile(res, XLSX_TYPE, `firm-usage-${month}.xlsx`, writeXlsx([{ name: `${month} 用量`, header: head, rows: out, widths: [16, 18, 40, 10, 14, 14, 16] }]));
      else sendFile(res, "text/csv; charset=utf-8", `firm-usage-${month}.csv`, Buffer.from(csv(head, out)));
      return true;
    }
    return false;
  };

  const memberRoute = async (req: IncomingMessage, res: ServerResponse, method: string, _path: string, p: string, url: URL, raw: string): Promise<void> => {
    let me: { s: SessionRecord; a: AccountRecord };
    try {
      me = sessionOf(req, true)!;
    } catch (e) {
      return authErr(e);
    }
    const a = me.a;
    // V55 G0①：团队管理员的网页登录没过第二因素之前，什么都做不了；本所管理接口另核桌面会话绑没绑电脑
    if (p.startsWith("/v1/firm/") || p.startsWith("/v1/team/invites")) gateFirmAdmin(me.s, a, method !== "GET");
    else denyRestricted(memberRestriction(me.s, a));
    const t = tenantOf(a.tid);
    const { q, ctx } = qOf(t);
    const unit = ctx.plan.quota_unit;
    // ─── 第 72 批（契约 §4）：账号级上手状态（挂在主账号上；只置不清） ───
    if (method === "POST" && p === "/v1/me/onboarding") {
      const b = parseJson(raw);
      if ((b.completed !== undefined && b.completed !== true) || (b.dismissed !== undefined && b.dismissed !== true) || (b.tour_seen !== undefined && b.tour_seen !== true)) throw new CpError(400, "onboarding_invalid", "只能标记 completed / dismissed / tour_seen: true，或给 steps");
      // 第 75 批（复评 P1-4）：steps 只收五步的键（只置不清）；别的内容一概不收
      if (b.steps !== undefined && (!Array.isArray(b.steps) || b.steps.length > GUIDE_STEP_KEYS.length || !b.steps.every((k: unknown) => typeof k === "string" && (GUIDE_STEP_KEYS as readonly string[]).includes(k)))) throw new CpError(400, "onboarding_invalid", "steps 只能是 matter / material / method / task / deliver");
      const pr = primaryOf(a);
      const g = { ...(pr.onboarding ?? {}), steps: { ...(pr.onboarding?.steps ?? {}) } };
      if (b.completed === true && !g.completed_at) g.completed_at = iso();
      if (b.dismissed === true && !g.dismissed_at) g.dismissed_at = iso();
      if (b.tour_seen === true && !g.tour_seen_at) g.tour_seen_at = iso();
      for (const k of (b.steps ?? []) as GuideStepKey[]) if (!g.steps[k]) g.steps[k] = iso();
      if (Object.keys(g.steps).length === 0) delete (g as { steps?: unknown }).steps;
      pr.onboarding = g;
      return send(res, 200, { ok: true, onboarding: guideOf(a) });
    }
    // ─── 第 72 批（契约 §3.1）：个人工作室就地升级为团队（会话；唯一成员；不可逆） ───
    if (method === "POST" && p === "/v1/workspace/upgrade") {
      const b = parseJson(raw);
      const detail = upgradeTeam(t, b.name);
      auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "workspace.upgrade_team", target: t.tid, detail }, written: false });
      return send(res, 200, { ok: true, workspace: workspaceOf(a) });
    }
    // ─── 第 72 批（契约 §3.2）：团队邀请（会话：当前工作空间是团队且本人是管理员；不再要求律所根电脑） ───
    if (p === "/v1/team/invites" || p.startsWith("/v1/team/invites/")) {
      if (kindOf(t) !== "team") throw new CpError(409, "upgrade_required", "个人工作室要先升级为团队，才能邀请同事");
      if (a.role !== "admin") throw new CpError(403, "firm_role_required", "只有团队管理员可以管理邀请");
      if (method === "POST" && p === "/v1/team/invites") {
        const r = createTeamInvite(t, parseJson(raw), `account:${a.aid}`);
        auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "team.invite_create", target: r.invite.id }, written: false });
        return send(res, 200, { ok: true, ...r });
      }
      if (method === "GET" && p === "/v1/team/invites") return send(res, 200, { invites: [...(t.team_invites?.values() ?? [])].sort((x, y) => y.created_at.localeCompare(x.created_at)).map(teamInviteView) });
      const ir = /^\/v1\/team\/invites\/(tiv_[A-Za-z0-9_-]{16})\/revoke$/.exec(p);
      if (method === "POST" && ir) {
        const r = t.team_invites?.get(ir[1]!);
        if (!r) throw new CpError(404, "invite_unknown", "没有这份邀请");
        if (inviteStatusOf(r) !== "open") throw new CpError(409, "invite_not_open", "这份邀请已被接受、撤销或已过期");
        r.status = "revoked";
        auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "team.invite_revoke", target: r.id }, written: false });
        return send(res, 200, { ok: true, invite: teamInviteView(r) });
      }
      throw new CpError(404, "not_found", "没有这条路由");
    }
    // ─── 第 73 批（契约 1.1，D-308）：团队名单（团队里每位成员都可读）——本人会话 + 这台电脑的设备签名（与 /v1/quota 同一口径，由内核经出站闸门调用）。
    // 只给成员标识、姓名、角色与状态：不含邮箱、手机号、账号编号（aid）与设备；含已移出 / 已退出 / 已停用的人（status 标明），
    // 律师电脑据此把事项成员标“已离开团队”。被移出 / 停用的人会话已撤，上面 sessionOf 即 401（同现有口径）。
    // 第 73 批验收（P2）：每人另给 seat（此刻是否占有席位，只是是 / 否；不给席位编号与额度）——没有席位的成员领不到中继凭据、同步永远失败，
    // 负责人据此看出是谁、为什么（请管理员分配席位）
    if (method === "GET" && p === "/v1/team/roster") {
      if (kindOf(t) !== "team") throw new CpError(403, "team_only", "个人工作空间没有团队名单");
      const { t: dt, dev } = await authDevice(req, _path, raw);
      if (dt.tid !== t.tid || uidOfAccount(a) !== dev.cert.memberId) throw new CpError(403, "session_member_mismatch", "登录的账号不是这台电脑上的成员：请用本机成员的账号重新登录");
      // 会话须是客户端会话，且已绑的是这台电脑（还没绑设备的客户端会话照样可读：只读、不在这里绑）
      if (me.s.kind !== "desktop" || (me.s.device_id !== null && me.s.device_id !== dev.cert.deviceId)) throw new CpError(401, "session_invalid", "登录已失效，请重新登录");
      const members = [...accounts.values()]
        .filter((x) => x.tid === t.tid)
        .map((x) => ({ member_slug: x.member_slug, name: x.name, role: x.role, status: rosterStatusOf(x), seat: ((s0) => !!s0 && !s0.revoked_at)(t.seatsByUser.get(uidOfAccount(x))) }))
        .sort((x, y) => ROSTER_COLLATOR.compare(x.name, y.name) || (x.member_slug < y.member_slug ? -1 : x.member_slug > y.member_slug ? 1 : 0));
      return send(res, 200, { ok: true, tid: t.tid, members });
    }
    // ─── 第 72 批（契约 §3.3）：已注册的人接受团队邀请——为同一个人建关联账号（团队成员身份），应答 = 切换应答 ───
    if (method === "POST" && p === "/v1/teams/join") {
      const b = parseJson(raw);
      minVersionGate(b.client);
      const person = primaryOf(a);
      const { t: tt, r } = findTeamInvite(sourceOf(req), b.code, true, person.phone?.masked ?? null);
      const prior = workspacesOf(person).find((x) => x.tid === tt.tid);
      // FX3：本人退出（或被团队移出）后重新受邀——由本人接受即恢复原来的成员身份（成员编号、电脑与资料接得上）；角色按这份邀请。
      // 平台停用的、团队停用的、在用的照旧 409 already_member（停用的由管理员启用）
      if (prior && prior.status === "disabled" && prior.disabled_by === "team" && (prior.disabled_kind === "left" || prior.disabled_kind === "removed")) {
        // 第 74 批（SR3-P1-2）：按邀请回到团队同样不能让最后一个管理员账号变成别的角色（纵深防御：正常情况下发不出这样的邀请）
        if (r.role !== "admin" && lastAdminAccount(tt, prior)) throw new CpError(409, "last_admin", "你是这个团队最后一个管理员账号，不能按这份邀请改为其他角色：请联系中软客服");
        const at0 = iso();
        const was = prior.disabled_kind;
        Object.assign(prior, { status: "active", disabled_by: null, disabled_kind: null, disabled_reason: null, role: r.role });
        Object.assign(r, { status: "accepted", accepted_by: prior.aid, accepted_at: at0 });
        feedVersion += 1;
        const out0 = enterWorkspace(req, prior, me.s.kind, null, b.client, me.s);
        auditCtx.set(res, { entry: { tid: tt.tid, actor: { kind: "account", id: person.aid }, action: "team.invite_accept", target: r.id, detail: { rejoined: 1, was_left: was === "left" ? 1 : 0 } }, written: false });
        return send(res, 200, out0);
      }
      if (prior) throw new CpError(409, "already_member", "你已经是这个团队的成员：在工作空间里切换过去即可");
      const at = iso();
      const x: AccountRecord = { aid: newId("acc"), email: null, name: r.name, status: "active", disabled_reason: null, tid: tt.tid, member_slug: newMemberSlug(tt, null), role: r.role, pw: null, pw_changed_at: null, created_at: at, created_via: "team_invite", last_login_at: null, failed: { count: 0, first_at: null, locked_until: null }, device_limit: null, quota_limit: null, person: person.aid };
      accounts.set(x.aid, x);
      indexAccount(x);
      Object.assign(r, { status: "accepted", accepted_by: x.aid, accepted_at: at });
      const out = enterWorkspace(req, x, me.s.kind, null, b.client, me.s);
      auditCtx.set(res, { entry: { tid: tt.tid, actor: { kind: "account", id: person.aid }, action: "team.invite_accept", target: r.id }, written: false });
      return send(res, 200, out);
    }
    // ─── 第 72 批（契约 §3.4）：成员自己退出团队（非唯一管理员）→ 同“移出”；应答切回主账号或另一工作空间 ───
    if (method === "POST" && p === "/v1/teams/leave") {
      const b = parseJson(raw);
      if (kindOf(t) !== "team") throw new CpError(403, "team_only", "个人工作室不能退出");
      if (lastAdmin(t, a)) throw new CpError(409, "last_admin", "你是这个团队最后一名管理员，不能退出：请先把管理员交给另一位成员");
      const person = primaryOf(a);
      const next = workspacesOf(person).find((x) => x.aid !== a.aid && x.status === "active" && tenants.has(x.tid));
      // 第 74 批（D-317）：没有别的工作空间不再 409——退出时为他开个人工作室、切到那里（平台停用这个人时照旧不能）
      if (!next && personBlocked(a)) throw new CpError(409, "no_other_workspace", "这是你唯一的工作空间，不能退出：请联系团队管理员");
      const kind = me.s.kind;
      const { studio, ...r } = removeMember(t, a, "team_left");
      const to = next ?? studio;
      if (!to) throw new CpError(409, "no_other_workspace", "这是你唯一的工作空间，不能退出：请联系团队管理员");
      const out = enterWorkspace(req, to, kind, null, b.client, me.s);
      auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "team.leave", target: a.aid, detail: { seat_released: r.seat_released, invites_revoked: r.invites_revoked } }, written: false, ...(studio ? { extra: [exitStudioEntry(studio)] } : {}) });
      return send(res, 200, out);
    }
    // ─── 第 74 批（D-316）：本人电脑上报交接计数——只有两个计数（唯一负责人的进行中团队共享事项数、管同步的事项数），不收标题、编号、成员；
    // 会话 + 这台电脑的设备签名（与 /v1/team/roster 同一口径，由内核经出站闸门调用）。只存每人最近一次的计数与时刻，不写审计（例行上报）
    if (method === "POST" && p === "/v1/me/offboarding") {
      if (kindOf(t) !== "team") throw new CpError(403, "team_only", "个人工作空间没有团队共享事项");
      const { t: dt, dev } = await authDevice(req, _path, raw);
      if (dt.tid !== t.tid || uidOfAccount(a) !== dev.cert.memberId) throw new CpError(403, "session_member_mismatch", "登录的账号不是这台电脑上的成员：请用本机成员的账号重新登录");
      if (me.s.kind !== "desktop" || (me.s.device_id !== null && me.s.device_id !== dev.cert.deviceId)) throw new CpError(401, "session_invalid", "登录已失效，请重新登录");
      const b = parseJson(raw);
      if (Object.keys(b).sort().join(",") !== "controller_matters,sole_owner_matters") throw new CpError(400, "handover_invalid", "只收两个计数：sole_owner_matters 与 controller_matters");
      const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 100_000;
      if (!count(b.sole_owner_matters) || !count(b.controller_matters)) throw new CpError(400, "handover_invalid", "计数须为 0～100000 的整数");
      a.handover = { sole_owner_matters: b.sole_owner_matters, controller_matters: b.controller_matters, reported_at: iso() };
      return send(res, 200, { ok: true, handover: handoverOf(a) });
    }
    if (method === "GET" && p === "/v1/me/usage") {
      const uid = uidOfAccount(a);
      const agg = book.member(t.tid, uid, q.period_from, q.period_to);
      const ml = memberLimitOf(ctx, uid, q);
      const denom = ml.limit ?? seatUnits(ctx);
      const u = Math.max(0, usedIn(unit, agg) - refundedIn(t.billing, unit, q.period_key, uid));
      const view = quotaView(q, ctx, { detail: false, uid, sid: null, memberName: () => null });
      const pb = periodBounds(ctx.plan.period, now());
      const models = [...book.memberModels(t.tid, uid, q.period_from, q.period_to)];
      const allTok = models.reduce((n, [, x]) => n + x.tokens_in + x.tokens_out, 0);
      return send(res, 200, {
        period: { key: q.period_key, start: pb.start, resets_at: pb.resets_at },
        unit,
        own: { used_ratio: ratio(u, denom), used: unitOut(unit, u), total: unitOut(unit, denom), denominator: ml.limit !== null ? ml.source : "seat_quota", enforced: ml.limit !== null, requests: agg.requests, value_cny: agg.requests && agg.unpriced && !agg.value_micro ? null : cny(agg.value_micro), estimated_share: agg.requests ? Math.round((agg.estimated / agg.requests) * 1000) / 1000 : 0 },
        firm: { used_ratio: view.firm.used_ratio, remaining_ratio: view.firm.remaining_ratio, paused: view.firm.paused, cap_pct: view.firm.cap_pct },
        burst: view.burst ? { hours: view.burst.hours, used_ratio: view.burst.used_ratio, resets_at: view.burst.resets_at } : null,
        daily: lastDays(daysOf(url)).map((day) => ({ day, ...aggOut(book.member(t.tid, uid, day, day)) })),
        by_model: models.map(([alias, x]) => ({ alias, label: modelLabel(alias), tokens: x.tokens_in + x.tokens_out, requests: x.requests, share: ratio(x.tokens_in + x.tokens_out, allTok) })).sort((x, y) => y.tokens - x.tokens),
      });
    }
    // ─── V55：通知与“这不是我的电脑”（网页；桌面走设备签名的同名接口） ───
    if (method === "GET" && p === "/v1/me/notices") {
      gov.sweep(t);
      return send(res, 200, { ok: true, ...gov.noticesFor(t, uidOfAccount(a)) });
    }
    const mn = /^\/v1\/me\/notices\/(ntc_[A-Za-z0-9_-]{16})\/read$/.exec(p);
    if (method === "POST" && mn) {
      gov.readNotice(t, uidOfAccount(a), mn[1]!);
      return send(res, 200, { ok: true });
    }
    const mdr = /^\/v1\/me\/devices\/([A-Za-z0-9_-]{1,128})\/receipt$/.exec(p);
    if (method === "POST" && mdr) {
      const d = requireDeviceOf(t, a, mdr[1]!);
      // 否认会移除这台电脑：打开了“新电脑先确认”的，与移除电脑同一条规矩，只能在已登录的电脑上做
      if (a.new_device_confirm && parseJson(raw).answer === "not_mine" && !(me.s.kind === "desktop" && me.s.device_id !== null && (await optionalDevice(req, _path, raw))?.cert.deviceId === me.s.device_id)) throw new CpError(403, "confirm_on_device_required", "这个账号打开了“新电脑先确认”：请在已登录的电脑上操作");
      if (me.s.device_id === d.cert.deviceId) throw new CpError(409, "receipt_same_device", "不能在这台电脑上否认它自己：请在你的另一台电脑或网页上操作");
      const r = gov.receipt(t, uidOfAccount(a), `account:${a.aid}`, d.cert.deviceId, parseJson(raw).answer);
      if (r.first) auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "device.receipt", target: d.cert.deviceId, detail: { not_mine: r.answer === "not_mine" ? 1 : 0 } }, written: false });
      if (r.answer === "not_mine" && r.first && !d.revoked_at) revokeDeviceFully(t, d.cert.deviceId, `account:${a.aid}`);
      return send(res, 200, { ok: true, device_id: d.cert.deviceId, answer: r.answer, revoked: !!t.devices.get(d.cert.deviceId)?.revoked_at });
    }
    if (!p.startsWith("/v1/firm/")) throw new CpError(404, "not_found", "没有这条路由");
    const write = method !== "GET";
    if (await governanceFirmRoute(req, res, method, p, url, raw, t, me.s, a)) return;
    if (!(a.role === "admin" || (a.role === "partner" && !write))) throw new CpError(403, "firm_role_required", write ? "只有本所管理员可以做这项操作" : "只有本所管理员和合伙人可以查看本所管理信息");
    // 第 72 批（契约 §3.4，A3 R1）：个人空间不开放团队写接口（包括给自己放宽电脑上限）
    if (write && kindOf(t) === "personal") throw new CpError(403, "team_only", "个人工作室没有团队管理功能：升级为团队后可用");
    const tAcc = [...accounts.values()].filter((x) => x.tid === t.tid).sort((x, y) => x.created_at.localeCompare(y.created_at));
    const tot = totalsOf(q, ctx);
    const mark = (action: string, target: string | null, detail?: Record<string, number>) => auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action, target, ...(detail ? { detail } : {}) }, written: false });
    const memberRow = (x: AccountRecord) => {
      const ag = book.member(t.tid, uidOfAccount(x), q.period_from, q.period_to);
      const u = usedIn(unit, ag);
      return {
        aid: x.aid,
        // 安全审查 P2-4：团队管理员 / 合伙人只看打码邮箱（这个人的主账号邮箱属于个人身份信息）
        email: maskEmail(emailOf(x)),
        name: x.name,
        role: x.role,
        status: x.status,
        disabled_reason: x.disabled_reason,
        // 第 72 批（契约 §3.4）：谁停用的、这个人的打码手机号、席位、同时登录（devices 已是逐台清单，摘要另起名 devices_summary，见契约变更记录）
        disabled_by: x.disabled_by ?? null,
        disabled_kind: x.disabled_kind ?? null,
        person_phone_masked: phoneOfPerson(x)?.masked ?? null,
        seat: ((s0) => (s0 && !s0.revoked_at ? { sid: s0.sid, assigned_at: s0.assigned_at } : null))(t.seatsByUser.get(uidOfAccount(x))),
        devices_summary: { signed_in: signedInDevices(x).length, limit: deviceLimitOf(x) },
        locked_s: locked(x, now()),
        member_slug: x.member_slug,
        // 第 72 批（设计评分第三轮 C10）：这个人的主账号编号——加入 / 切换 / 退出团队的操作记录记在主账号上（安全审查 O-6 已知），
        // 管理员电脑据此把这几条记录也对上成员表里的名字（编号本就出现在本所操作记录里，不新增暴露）
        person_aid: primaryOf(x).aid,
        last_login_at: x.last_login_at,
        created_via: x.created_via,
        has_password: x.pw !== null,
        // V55 G0①：有没有绑定两步验证（只给有无）
        mfa_enrolled: !!primaryOf(x).second_factor,
        device_limit: deviceLimitOf(x),
        device_limit_custom: x.device_limit,
        quota_limit: x.quota_limit,
        sessions_active: liveSessionsOf(x.aid).length,
        // 第 71 批（V45，G2）：每台电脑带名称与状态（登录中 / 已退出登录 / 已移除），与平台侧、律师端同一口径
        devices: ((live) => accountDevices(x).map((d) => ({ device_id: d.cert.deviceId, name: d.name ?? null, last_seen_at: d.client_seen_on ?? null, version: d.client_version ?? null, revoked: !!d.revoked_at, state: d.revoked_at ? "revoked" : live.has(d.cert.deviceId) ? "signed_in" : "signed_out" })))(new Set(liveSessionsOf(x.aid).filter((s) => s.kind === "desktop" && s.device_id).map((s) => s.device_id))),
        // 第 71 批（G1）：席位 = 可同时使用 AI 的成员名额；占用与否
        seat_used: ((s) => !!s && !s.revoked_at)(t.seatsByUser.get(uidOfAccount(x))),
        usage: { used: unitOut(unit, u), used_ratio_of_firm: ratio(u, tot.total), requests: ag.requests },
        // 第 74 批（D-316）：他的电脑最近一次上报的交接计数（没上报过为 null；只有计数与时刻）
        handover: handoverOf(x),
        // 第 74 批（D-329，客户端设计评分 P6）：现在移出他、云端为他开的离所工作室带不带试用额度（只给一个布尔，不说他还有哪些工作空间；他另有可用工作空间、不会开工作室时为 null）
        exit_studio_trial: hasOtherWorkspace(x) ? null : exitStudioTrial(x),
        // 第 75 批（V49，待拍板 3 的缺省）：团队管理员只看“近 30 日在用 / 最近使用日期（只到日）”——有效使用口径，不给逐日与任务数
        ...firmMemberUse(x),
      };
    };
    if (method === "GET" && p === "/v1/firm/overview") {
      const plan = ctx.plan;
      const view = quotaView(q, ctx, { detail: true, uid: null, sid: null, memberName: (uid) => accountOfMember(t.tid, uid)?.name ?? null });
      const since7 = iso(now() - 7 * DAY_MS);
      return send(res, 200, {
        firm: { tid: t.tid, slug: t.tid.slice(4), name: t.name ?? t.tid.slice(4), status: tenantStatus(t), created_at: t.created_at, expires_at: t.subscription_until, accounts_required: t.accounts_required === true },
        plan: { id: plan.id, label: plan.label, unit: plan.quota_unit, seat_quota: plan.seat_quota, period: plan.period, device_limit: plan.device_limit },
        seats: { total: t.seats, used: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length },
        quota: { unit: view.unit, period: view.period, ...view.firm, burst: view.burst, history: view.history, boosts: view.boosts ?? [] },
        // 第 75 批（V49）：in_use_30d = 近 30 日有效使用过的在用成员数；active_7d 仍是旧口径（近 7 日登录），保留给旧客户端，控制台不再显示
        counts: { members: tAcc.filter((x) => x.status === "active").length, members_removed: tAcc.filter((x) => x.status === "disabled" && x.disabled_by === "team").length, active_7d: tAcc.filter((x) => x.last_login_at && x.last_login_at >= since7).length, in_use_30d: tAcc.filter((x) => x.status === "active" && firmMemberUse(x).in_use_30d).length, devices: [...t.devices.values()].filter((d) => !d.revoked_at).length, pending_joins: [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade").length },
        alerts: alerts.filter((x) => x.tid === t.tid && !x.acked_at).slice(0, 50).map((x) => ({ id: x.id, at: x.at, kind: x.kind, level: x.level, pct: x.pct, message: x.message })),
      });
    }
    if (method === "GET" && p === "/v1/firm/members") {
      // 核对码只在管理员电脑上显示（由两端本机秘密算出，云端不知道）：这里不给提示
      // 第 71 批（G2）：账号登录发起的入组没有成员邀请——姓名取账号上的，附 aid 便于界面把“待批准”挂到成员行
      const pending = [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade").map((j) => {
        const acc = tAcc.find((y) => y.member_slug === j.member_slug);
        return { id: j.id, member_name: acc?.name ?? t.activations.get(j.activation_id)?.member.name ?? j.member_slug, aid: acc?.aid ?? null, device_id: j.device_id, created_at: j.created_at, check_code_hint: null };
      });
      return send(res, 200, { unit, members: tAcc.map(memberRow), pending_joins: pending, seats: { total: t.seats, used: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length } });
    }
    // 第 71 批（V45）：本所管理员在网页上让本所成员的一台电脑退出登录（可逆：资料留在那台电脑上，之后可再登录）。只此一条；移除仍在管理员电脑上完成
    const fso = /^\/v1\/firm\/members\/(acc_[A-Za-z0-9_-]{16})\/devices\/([A-Za-z0-9_-]{1,128})\/signout$/.exec(p);
    if (method === "POST" && fso) {
      if (a.role !== "admin") throw new CpError(403, "firm_role_required", "只有本所管理员可以做这项操作");
      const x = requireMemberOf(t, fso[1]!);
      const d = requireDeviceOf(t, x, fso[2]!);
      if (d.revoked_at) throw new CpError(409, "device_revoked", "这台电脑已经移除");
      mark("account.device_signout", d.cert.deviceId);
      const n = signOutDevice(x, d.cert.deviceId, "signed_out_admin");
      feedVersion += 1;
      return send(res, 200, { ok: true, device_id: d.cert.deviceId, signed_out: n });
    }
    // ─── 第 72 批（契约 §3.4、D-304）：团队成员新电脑策略 ───
    if (method === "PUT" && p === "/v1/firm/policy/member-device") {
      const b = parseJson(raw);
      if (b.policy !== "auto" && b.policy !== "approve") throw new CpError(400, "policy_invalid", "成员电脑策略须为 auto（直接登记）或 approve（管理员确认后才能登录）");
      mark("team.member_device_policy", t.tid, { approve: b.policy === "approve" ? 1 : 0 });
      t.member_device_policy = b.policy;
      feedVersion += 1;
      return send(res, 200, { ok: true, policy: t.member_device_policy });
    }
    // ─── 第 72 批（契约 §3.4）：手动分配 / 收回席位（不超过席位数） ───
    const fs2 = /^\/v1\/firm\/seats\/(acc_[A-Za-z0-9_-]{16})\/(assign|release)$/.exec(p);
    if (method === "POST" && fs2) {
      const x = requireMemberOf(t, fs2[1]!);
      if (fs2[2] === "assign") {
        const rec = assignSeat(t, x);
        mark("seat.assign", rec.sid);
        return send(res, 200, { ok: true, seat: { sid: rec.sid, assigned_at: rec.assigned_at }, member: memberRow(x) });
      }
      const sid = t.seatsByUser.get(uidOfAccount(x))?.sid ?? null;
      if (!releaseSeat(t, uidOfAccount(x))) throw new CpError(404, "seat_unknown", "这名成员没有在用的席位");
      mark("seat.revoke", sid);
      return send(res, 200, { ok: true, member: memberRow(x) });
    }
    const fm = /^\/v1\/firm\/members\/(acc_[A-Za-z0-9_-]{16})\/(disable|enable|sessions\/revoke|reset-code|limits|remove|role|offboard|reset-mfa)$/.exec(p);
    if (method === "POST" && fm) {
      const x = requireMemberOf(t, fm[1]!);
      const b = parseJson(raw);
      const act = fm[2]!;
      if (act === "reset-mfa") {
        mark("account.mfa_reset", x.aid);
        requireFreshReauth(me.s);
        const pr = primaryOf(x);
        if (pr.aid === primaryOf(a).aid) throw new CpError(409, "cannot_reset_self", "不能重置自己的两步验证：请另一位管理员操作（还有恢复码的，用恢复码登录后换手机）");
        if (!pr.second_factor && !pr.second_factor_pending) throw new CpError(409, "mfa_not_enrolled", "他还没有绑定两步验证");
        // 他在别的团队也是管理员：这里重置会连那边的保护一起撤掉，交客服核验身份
        if (workspacesOf(pr).some((y) => y.tid !== t.tid && y.role === "admin" && memberActive(y) && ((z) => !!z && kindOf(z) === "team")(tenants.get(y.tid)))) throw new CpError(409, "mfa_reset_by_support", "他同时是另一个团队的管理员：请联系中软客服核验身份后重置");
        const n = resetMemberMfa(x, a.name);
        return send(res, 200, { ok: true, sessions_revoked: n, member: memberRow(x) });
      }
      // V55 G1a：离职一键停用——移出团队、收回席位、退出全部登录、吊销名下全部电脑，并记进离职名单（负责人的电脑据此把他移出各事项并换密钥）
      if (act === "offboard") {
        mark("team.member_offboard", x.aid);
        requireFreshReauth(me.s);
        if (x.aid === a.aid) throw new CpError(409, "cannot_remove_self", "不能对自己做离职停用：请另一位管理员操作");
        if (lastAdmin(t, x)) throw new CpError(409, "last_admin", "这是本团队最后一名有效管理员，不能停用");
        const ho = handoverGate(x, b);
        const { studio, ...r } = removeMember(t, x, "team_removed");
        const devs = accountDevices(x).filter((d) => !d.revoked_at);
        for (const d of devs) revokeDeviceFully(t, d.cert.deviceId, `account:${a.aid}`);
        gov.offboard(t, uidOfAccount(x), a, devs.length);
        mark("team.member_offboard", x.aid, { devices_revoked: devs.length, seat_released: r.seat_released, ...handoverAudit(ho) });
        const waived = handoverWaivedEntry(t, { kind: "account", id: a.aid }, x, ho);
        auditCtx.get(res)!.extra = [...devs.map((d) => ({ tid: t.tid, actor: { kind: "account" as const, id: a.aid }, action: "device.revoke", target: d.cert.deviceId })), ...(waived ? [waived] : []), ...(studio ? [exitStudioEntry(studio)] : [])];
        return send(res, 200, { ok: true, uid: uidOfAccount(x), devices_revoked: devs.length, ...r, handover: ho.report, member: memberRow(x) });
      }
      if (act === "remove") {
        if (x.aid === a.aid) throw new CpError(409, "cannot_remove_self", "不能移出自己：请用“退出团队”");
        if (lastAdmin(t, x)) throw new CpError(409, "last_admin", "这是本团队最后一名有效管理员，不能移出");
        // 第 74 批（D-316）：他的电脑上报过还有没交接的事项 → 要管理员勾选“放弃交接”（记审计）；没上报过不拦（应答 handover: null，界面如实说不知道）
        const ho = handoverGate(x, b);
        const { studio, ...r } = removeMember(t, x, "team_removed");
        mark("team.member_remove", x.aid, { seat_released: r.seat_released, invites_revoked: r.invites_revoked, ...handoverAudit(ho) });
        const waived = handoverWaivedEntry(t, { kind: "account", id: a.aid }, x, ho);
        auditCtx.get(res)!.extra = [...(auditCtx.get(res)!.extra ?? []), ...(waived ? [waived] : []), ...(studio ? [exitStudioEntry(studio)] : [])];
        return send(res, 200, { ok: true, ...r, handover: ho.report, member: memberRow(x) });
      }
      if (act === "role") {
        const role = b.role;
        if (role !== "admin" && role !== "partner" && role !== "lawyer" && role !== "assistant") throw new CpError(400, "role_invalid", "角色须为 admin / partner / lawyer / assistant");
        // 第 74 批（SR3-P1-2）：已停用的最后一个管理员账号同样不能降级
        const blocked = demoteBlocked(t, x, role);
        if (blocked) throw blocked;
        // 安全审查 P2-3：从管理员降级时，撤回他发出、还没被接受的团队邀请
        const invRevoked = x.role === "admin" && role !== "admin" ? revokeInvitesBy(t, x) : 0;
        // 第 76 批：角色真的变了 → 他“账号新电脑”的待批准申请作废（申请里是旧角色；本人再登录按新角色申请）
        const joinsVoided = x.role !== role ? voidAccountJoins(t, x, "role_changed") : 0;
        mark("account.role", x.aid, { admin: role === "admin" ? 1 : 0, invites_revoked: invRevoked, joins_voided: joinsVoided });
        x.role = role;
        feedVersion += 1;
        return send(res, 200, { ok: true, member: memberRow(x) });
      }
      if (act === "disable") {
        if (x.aid === a.aid) throw new CpError(409, "cannot_disable_self", "不能停用自己的账号");
        if (b.reason !== undefined && (typeof b.reason !== "string" || b.reason.length > 100)) throw new CpError(400, "reason_invalid", "原因至多 100 个字符");
        if (x.role === "admin" && x.status === "active" && !tAcc.some((y) => y.aid !== x.aid && y.role === "admin" && y.status === "active")) throw new CpError(409, "last_admin", "这是本所最后一名有效管理员，不能停用");
        // 第 72 批（A3 R5）：停用 = 吊销会话 + 释放席位（设备保留便于恢复）；记下是团队停用的
        const seatReleased = x.status === "active" && releaseSeat(t, uidOfAccount(x)) ? 1 : 0;
        mark("account.disable", x.aid, { seat_released: seatReleased });
        // FX3：已被移出 / 本人退出的再“停用”不改记法（否则“退出 → 停用 → 启用”就绕过了“退出的只能重新邀请”）
        const keepKind = x.status === "disabled" && (x.disabled_kind === "left" || x.disabled_kind === "removed");
        x.status = "disabled";
        if (x.disabled_by !== "platform") x.disabled_by = "team";
        if (x.disabled_by !== "platform" && !keepKind) x.disabled_kind = "disabled";
        x.disabled_reason = typeof b.reason === "string" ? b.reason : null;
        const n = revokeSessions((y) => y.aid === x.aid, "firm_admin_disabled");
        // 停用的成员：设备进暂停名单，网关下一次订阅（≤ 15 秒）即拒绝
        feedVersion += 1;
        return send(res, 200, { ok: true, sessions_revoked: n, seat_released: seatReleased, member: memberRow(x) });
      }
      if (act === "enable") {
        // 安全审查 P2-7：本就有效的成员——幂等空操作（不清零登录失败计数：它保护的是这个人的全部工作空间）
        if (x.status === "active") return send(res, 200, { ok: true, unchanged: true, seat_reassigned: false, member: memberRow(x) });
        // 第 72 批（A3 R2）：平台停用的（风控、欠费），团队侧不能启用
        if (x.status === "disabled" && x.disabled_by === "platform") throw new CpError(403, "platform_disabled", "这个账号由平台停用，团队管理员不能启用：请联系中软客服");
        // FX3（D-325 前提）：本人退出团队的不能被“启用”（不经本人）——请重新邀请，由他本人接受；被移出的照旧可启用（30 天内重新启用可恢复）
        if (x.status === "disabled" && x.disabled_kind === "left") throw new CpError(409, "left_requires_invite", "他是自己退出的：请重新邀请他加入");
        // 停用时释放的席位：有空席就还给他（没有空席照样启用，AI 用不了，由管理员分配席位）
        const s0 = t.seatsByUser.get(uidOfAccount(x));
        const reseat = x.status === "disabled" && !!s0 && !!s0.revoked_at && [...t.seatsByUser.values()].filter((y) => !y.revoked_at).length < t.seats;
        mark("account.enable", x.aid, { seat_reassigned: reseat ? 1 : 0 });
        x.status = "active";
        x.disabled_by = null;
        x.disabled_kind = null;
        x.disabled_reason = null;
        x.failed = { count: 0, first_at: null, locked_until: null };
        if (reseat) assignSeat(t, x);
        feedVersion += 1;
        return send(res, 200, { ok: true, seat_reassigned: reseat, member: memberRow(x) });
      }
      if (act === "sessions/revoke") {
        mark("account.sessions_revoke", x.aid);
        const n = revokeSessions((y) => y.aid === x.aid, "firm_admin_revoked");
        feedVersion += 1;
        return send(res, 200, { ok: true, revoked: n });
      }
      if (act === "reset-code") {
        // 第 46 批复核：管理员拿到另一位管理员的重置码就能接管对方账号（操作会记在对方名下）——管理员之间不互发，交中软客服按身份核验后发
        if (x.role === "admin" && x.aid !== a.aid) throw new CpError(403, "admin_reset_by_support", "管理员的重置码要由中软客服核验身份后发放：请让对方在登录页点“忘记密码”，或联系中软客服");
        // 第 72 批（A3 R3）：不再把重置码明文给管理员——给成员本人绑定的手机号发找回密码的短信验证码（本人在登录页“忘记密码”里填）
        const r = await sendResetSmsTo(x);
        mark("account.reset_sms", x.aid);
        // 第 75 批（O-2）：短信平台超时时不说“已发送”（sent 不给），只给 delivery: "unconfirmed"
        return send(res, 200, { ok: true, channel: "sms", ...(r.delivery === "unconfirmed" ? {} : { sent: true }), ...r });
      }
      // limits
      if ("quota_limit" in b) {
        const v = b.quota_limit;
        if (v !== null && !(typeof v === "number" && Number.isFinite(v) && v > 0 && (unit === "cny" || Number.isSafeInteger(v)))) throw new CpError(400, "quota_limit_invalid", unit === "tokens" ? "个人上限须为正整数 token，或不设（null）" : "个人上限须为正数（元），或不设（null）");
        if (v !== null && (unit === "cny" ? Math.round((v as number) * 1_000_000) : (v as number)) > tot.hard) throw new CpError(400, "quota_limit_too_large", `个人上限不能超过本所本期总额度（${unitOut(unit, tot.hard)}${unit === "tokens" ? " tokens" : " 元"}）`);
      }
      if ("device_limit" in b && b.device_limit !== null && !(Number.isSafeInteger(b.device_limit) && (b.device_limit as number) >= 1 && (b.device_limit as number) <= MAX_DEVICES_PER_ACCOUNT)) throw new CpError(400, "device_limit_invalid", `设备数须为 1–${MAX_DEVICES_PER_ACCOUNT}，或按套餐（null）`);
      // 第 72 批（A3 R1）：团队侧电脑上限不得超过套餐（更多台数由运营按合同调）
      if ("device_limit" in b && b.device_limit !== null && (b.device_limit as number) > ctx.plan.device_limit) throw new CpError(400, "device_limit_over_plan", `电脑上限不能超过套餐的 ${ctx.plan.device_limit} 台：需要更多请联系中软`);
      mark("account.limits", x.aid);
      // 第 56 批（云端审计 4-A）：新设或调低个人上限，收回这位成员的在途租约（与收紧律所上限同理）
      if ("quota_limit" in b && b.quota_limit !== null && (x.quota_limit === null || x.quota_limit === undefined || (b.quota_limit as number) < x.quota_limit)) revokeLeases(t.quota, now(), uidOfAccount(x));
      if ("quota_limit" in b) x.quota_limit = b.quota_limit as number | null;
      if ("device_limit" in b) x.device_limit = b.device_limit as number | null;
      return send(res, 200, { ok: true, member: memberRow(x), unit });
    }
    if (method === "GET" && p === "/v1/firm/devices") {
      const since = dayOf(now() - 30 * DAY_MS);
      const susp = new Set(suspendedDevices().filter((d) => d.tid === t.tid).map((d) => d.device_id));
      const list = [...t.devices.values()].map((d) => {
        const acc = accountOfMember(t.tid, d.cert.memberId);
        const flags: string[] = [];
        if (!d.revoked_at && (!d.client_seen_on || d.client_seen_on < since)) flags.push("stale_30d");
        if (!d.revoked_at && ((d.client_version && (d.client_version === "legacy" || (clients.min_version && compareVersion(d.client_version, clients.min_version) < 0))) || teamClientBelow(t, d))) flags.push("old_client");
        if (!d.revoked_at && susp.has(d.cert.deviceId)) flags.push("rejected_after_logout");
        const last = [...sessions.values()].filter((x) => x.device_id === d.cert.deviceId && !isStaffId(x.aid) && accounts.get(x.aid)?.tid === t.tid).sort((x, y) => y.last_seen_at.localeCompare(x.last_seen_at))[0];
        // 第 71 批（G2）：状态三态——有有效桌面登录 = 登录中；没有 = 已退出登录；吊销 = 已移除
        const signedIn = !d.revoked_at && [...sessions.values()].some((x) => x.device_id === d.cert.deviceId && x.kind === "desktop" && accounts.get(x.aid)?.tid === t.tid && sessionLive(x, now()));
        return { device_id: d.cert.deviceId, issuer: certIssuerOf(d.cert), share_pending: sharePending(t, d.cert.deviceId), name: d.name ?? null, member: memberLabel(t, d.cert.memberId), aid: acc?.aid ?? null, role: d.cert.role, platform: last?.client.platform ?? null, version: d.client_version ?? null, last_seen_at: d.client_seen_on ?? null, last_active_at: deviceLastActive(t.tid, d.cert.deviceId, null), registered_at: d.registered_at, revoked: !!d.revoked_at, state: d.revoked_at ? "revoked" : signedIn ? "signed_in" : "signed_out", flags };
      });
      return send(res, 200, { devices: list.sort((x, y) => (y.last_seen_at ?? "").localeCompare(x.last_seen_at ?? "")) });
    }
    if (method === "GET" && p === "/v1/firm/usage/summary") {
      const days = daysOf(url);
      const from = dayOf(now() - (days - 1) * DAY_MS);
      const to = dayOf(now());
      const byModel = [...book.group("model", t.tid, from, to)];
      const allTok = byModel.reduce((n, [, x]) => n + x.tokens_in + x.tokens_out, 0);
      const sum = book.tenant(t.tid, from, to);
      return send(res, 200, {
        from,
        to,
        days,
        unit,
        daily: lastDays(days).map((day) => ({ day, ...aggOut(book.tenant(t.tid, day, day)) })),
        by_member: [...book.group("member", t.tid, from, to)]
          .map(([k, x]) => {
            const uid = k.split("\u0000")[1] || null;
            const acc = uid ? accountOfMember(t.tid, uid) : undefined;
            return { aid: acc?.aid ?? null, name: memberLabel(t, uid), email: acc ? maskEmail(emailOf(acc)) : null, tokens: x.tokens_in + x.tokens_out, used_ratio_of_firm: ratio(usedIn(unit, x), tot.total), ...aggOut(x) };
          })
          .sort((x, y) => y.tokens - x.tokens),
        by_model: byModel.map(([alias, x]) => ({ alias, label: modelLabel(alias), tokens: x.tokens_in + x.tokens_out, requests: x.requests, share: ratio(x.tokens_in + x.tokens_out, allTok) })).sort((x, y) => y.tokens - x.tokens),
        totals: { tokens: sum.tokens_in + sum.tokens_out, ...aggOut(sum) },
      });
    }
    if (method === "GET" && (p === "/v1/firm/usage/records" || p === "/v1/firm/usage/records.csv")) {
      const f = { ...usageQuery(url.searchParams, 200), tid: t.tid };
      if (p.endsWith(".csv")) {
        const rows: UsageRow[] = [];
        let cursor: string | undefined;
        for (let i = 0; i < 500 && rows.length < 100_000; i++) {
          const r = book.query({ ...f, limit: 200, ...(cursor ? { cursor } : {}) });
          rows.push(...r.rows);
          if (!r.next) break;
          cursor = r.next;
        }
        const head = ["时间", "请求编号", "成员", "模型", "输入token", "缓存token", "输出token", "金额(元)", "用量来源", "结果", "计费说明"];
        return sendCsv(res, { __csv: csv(head, rows.map((r) => { const v = firmRecordView(t, r); return [v.at, v.request_id, v.member, v.label ?? "", v.tokens_in, v.tokens_cached, v.tokens_out, v.value_cny ?? "", v.usage_source, v.outcome, v.note]; })), filename: `firm-usage-${f.from}-${f.to}.csv` });
      }
      const r = book.query(f);
      return send(res, 200, { records: r.rows.map((x) => firmRecordView(t, x)), next: r.next });
    }
    if (method === "PUT" && p === "/v1/firm/cap") {
      const b = parseJson(raw);
      if (!("monthly_cap_pct" in b)) throw new CpError(400, "cap_invalid", "缺少月度上限（不设上限请传 null）");
      mark("quota.cap_set", null);
      // V55 D5：合同约定超出继续用的，放开“到 100% 就停”会产生费用：要复核
      if (ctx.contract?.overage === "settle" && q.cap_pct !== null && (b.monthly_cap_pct === null || Number(b.monthly_cap_pct) > q.cap_pct)) requireFreshReauth(me.s);
      // 与设备签名的 PUT /v1/quota/cap 写同一字段
      quotaSetCap(q, ctx, b.monthly_cap_pct, `account:${a.aid}`);
      const c = auditCtx.get(res);
      if (c) c.entry.detail = t.quota.cap_pct === null ? { uncapped: 1 } : { cap_pct: t.quota.cap_pct };
      return send(res, 200, { ok: true, cap_pct: t.quota.cap_pct });
    }
    if (method === "GET" && p === "/v1/firm/billing") {
      const month = url.searchParams.get("period") ?? periodBounds("month", now()).key;
      if (!/^\d{4}-\d{2}$/.test(month)) throw new CpError(400, "period_invalid", "period 须为 YYYY-MM");
      // 本所账单：席位费、加量费、应收、用量价值；不含成本与毛利
      const { cost_cny: _c, margin_cny: _m, ...bill } = billRow(t, month);
      // V55 D5：按合同结算的团队不给内部金额口径（04 §11.4：只写百分比与合同约定的价格）
      if (contractOfMonth(t.billing, month)) return send(res, 200, { period: month, ...bill, value_cny: null, est_value_cny: null, unpriced_est_value_cny: null, unpriced_est_cost_cny: undefined, est_cost_cny: undefined });
      return send(res, 200, { period: month, ...bill });
    }
    throw new CpError(404, "not_found", "没有这条路由");
  };

  // ─── 第 46 批：首个系统管理员引导、找回请求、开发人员（契约 §2.4） ───
  const bootstrapFile = o.dataDir ? join(o.dataDir, "bootstrap-admin.txt") : null;
  const recoveryFile = o.dataDir ? join(o.dataDir, "admin-recovery.request") : null;
  if (o.bootstrapAdmin && !o.dataDir) throw new Error("bootstrapAdmin 需要 dataDir（设置码写到 <dataDir>/bootstrap-admin.txt）");
  /** 设置码写进 0600 文件（日志只写路径）：服务器 shell 即信任根。 */
  const writeBootstrapFile = (x: StaffRecord, code: string, expires: string, why: string) => {
    mkdirSync(o.dataDir!, { recursive: true, mode: 0o700 });
    const tmp = `${bootstrapFile}.tmp`;
    writeFileSync(tmp, `# Kimi Work 法律版控制台：${why}\n# 打开控制台 →“首次设置（用设置码设密码）”，填下面的邮箱与设置码；设好密码后本文件自动删除。\nemail: ${x.email}\nsetup_code: ${formatOneTimeCode(code)}\nexpires_at: ${expires}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, bootstrapFile!);
    console.log(`[control-plane] ${why}：设置码已写入 ${bootstrapFile}（24 小时内有效）`);
  };
  /** 设置码用过（本人设好密码）即删引导文件。 */
  const consumeBootstrapFile = (email: string) => {
    if (!bootstrapFile || !existsSync(bootstrapFile)) return;
    try {
      if (readFileSync(bootstrapFile, "utf8").split("\n").includes(`email: ${email}`)) rmSync(bootstrapFile, { force: true });
    } catch {
      // 删不掉：设置码已用过，留着也无效
    }
  };
  for (const d of o.devStaff ?? []) {
    const email = normalizeEmail(d.email);
    if (!email) throw new Error(`devStaff 邮箱不合法：${String(d.email).slice(0, 60)}`);
    const prob = rolesProblem(d.roles);
    if (prob) throw new Error(`devStaff ${email}：角色${prob}`);
    if (emailTaken(email)) continue;
    const probs = passwordProblems(d.password, email);
    if (probs.length) throw new Error(`devStaff ${email} 的密码不合格：${probs.join("、")}`);
    newStaffRecord({ email, name: d.name, roles: d.roles, by: "dev", pw: hashPassword(d.password) });
  }
  if (o.devStaff?.length) persistNow();
  if (o.bootstrapAdmin) {
    const email = normalizeEmail(o.bootstrapAdmin.email);
    if (!email) throw new Error("console.bootstrap_admin.email 不是合法邮箱");
    if (!validName(o.bootstrapAdmin.name)) throw new Error("console.bootstrap_admin.name 须为 1–40 个字符");
    // 没有“设好密码的有效系统管理员”才引导（每次启动都检查：设置码丢了可重启再发）
    if (!activeSysadmins().some((x) => x.pw !== null)) {
      if (accountByEmail.has(email)) throw new Error("console.bootstrap_admin.email 已被律师账号使用：请换一个邮箱");
      let x = staff.get(staffByEmail.get(email) ?? "");
      if (!x) x = newStaffRecord({ email, name: o.bootstrapAdmin.name, roles: ["sysadmin"], by: "bootstrap" });
      else Object.assign(x, { status: "active", disabled_reason: null, roles: x.roles.includes("sysadmin") ? x.roles : ["sysadmin"] });
      const c = issueAccountCode(x, "setup", 24 * 3600_000, "bootstrap");
      persistNow();
      writeBootstrapFile(x, c.code, c.expires_at, "首个系统管理员");
      staffAccessQuiet(x, "staff.bootstrap", "ok");
    }
  }
  /** 找回请求：<dataDir>/admin-recovery.request（内容：系统管理员邮箱）→ 吊销会话、作废密码、解除锁定、发新设置码。 */
  const adminTick = (): void => {
    if (!recoveryFile || !existsSync(recoveryFile)) return;
    let email: string | null = null;
    try {
      email = normalizeEmail(readFileSync(recoveryFile, "utf8").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "");
    } catch {
      email = null;
    }
    const x = email ? staff.get(staffByEmail.get(email) ?? "") : undefined;
    if (!x || !x.roles.includes("sysadmin")) {
      rmSync(recoveryFile, { force: true });
      console.error("[control-plane] 找回请求无效：文件里的邮箱不是系统管理员（请求文件已删除）");
      staffAccessQuiet(null, "staff.recovery", "rejected:not_sysadmin");
      return;
    }
    // V55 G0①：能写这台服务器数据目录的人才能走到这里（破例入口）；第二因素一并清掉，下次登录重新绑定
    Object.assign(x, { status: "active", disabled_reason: null, pw: null, pw_changed_at: iso(), failed: { count: 0, first_at: null, locked_until: null }, second_factor: null, second_factor_pending: null });
    revokeSessions((y) => y.aid === x.aid, "admin_recovery");
    const c = issueAccountCode(x, "setup", 24 * 3600_000, "recovery");
    persistNow();
    writeBootstrapFile(x, c.code, c.expires_at, "系统管理员找回");
    rmSync(recoveryFile, { force: true });
    staffAccessQuiet(x, "staff.recovery", "ok");
  };
  const recoveryTimer = recoveryFile
    ? setInterval(() => {
        whenIdle(() => {
          try {
            adminTick();
          } catch (e) {
            console.error(`[control-plane] 处理找回请求失败（${e instanceof CpError ? e.code : "error"}）：下个周期再试`);
          }
        });
      }, o.adminRecoveryIntervalMs ?? 10_000)
    : null;
  recoveryTimer?.unref();
  adminTick();

  const server = createServer((req, res) => {
    const tx: Tx = { release: null };
    const done = (): void => {
      tx.release?.();
      tx.release = null;
    };
    txStore.run(tx, () => route(req, res)).then(done, (e: unknown) => {
      // 出错的请求不留下任何状态改动（已改的内存回滚到上次写成的样子）；错误应答不再触发写盘。
      // 第 76 批（D-350）：回滚在本请求仍持锁时做——此刻没写盘的改动只可能是本请求的；读请求体就失败的还没碰状态，不回滚
      if (tx.release) {
        try {
          rollback();
        } catch {
          // 回滚失败不影响应答
        }
      }
      done();
      const ce =
        e instanceof CpError
          ? e
          : e instanceof QuotaError || e instanceof RoutingError || e instanceof PlanError || e instanceof AuthError || e instanceof RegError
            ? new CpError(e.status, e.code, e.message, e instanceof AuthError || e instanceof RegError ? e.extra : undefined)
            : e instanceof SignerUnavailableError
              ? new CpError(503, "signer_unavailable", "控制面签名服务暂不可用，请稍后重试")
              : new CpError(500, "control_plane_error", "控制面错误");
      const ctx = auditCtx.get(res);
      if (ctx && (ctx.written || rejectedAllowed(ctx.entry))) {
        try {
          if (ctx.written) for (const x of ctx.extra ?? []) auditLog.append({ ...x, result: `rolled_back:${ce.code}` }, iso());
          auditLog.append({ ...ctx.entry, result: `${ctx.written ? "rolled_back" : "rejected"}:${ce.code}` }, iso());
        } catch {
          // 审计写不进去：本请求本来就失败了
        }
      }
      if (res.headersSent) res.destroy();
      // 附加字段放进 error（契约 §3），也照旧放在顶层（已装客户端读顶层）
      else sendRaw(res, ce.status, { error: { code: ce.code, message: ce.message, ...(ce.extra ?? {}) }, ...(ce.extra ?? {}) });
    });
  });

  // 正常关闭：停定时写入，把未落盘的 nonce 一并写下
  server.on("close", () => {
    if (nonceFlush) clearInterval(nonceFlush);
    clearInterval(onboardingSweep);
    clearInterval(suspendSweep);
    clearInterval(v55Timer);
    if (recoveryTimer) clearInterval(recoveryTimer);
    if (!o.auditLog) auditLog.close();
    try {
      persistNow(true);
    } catch {
      // 关闭时写盘失败：下次启动读回上次写成的状态
    }
  });

  const pk = signer.publicKeys();
  return {
    server,
    ops,
    metrics: () => cpMetrics(),
    publicKeys: { envelope: pk.envelope, seat: pk.seat, seatFor: (aud?: SeatAudience) => ({ [aud ? (pk.seat_audiences[aud] ?? pk.seat_general) : pk.seat_general]: pk.seat[aud ? (pk.seat_audiences[aud] ?? pk.seat_general) : pk.seat_general]! }) },
    usageBook: book,
    activityBook: activity,
    adminTick,
  };
  function cpMetrics() {
    {
      // 客户端版本分布（v9.3 P3；设计 §4.7 轮换签名密钥前看“旧版本活跃设备 < 1%”）：只数未吊销、30 天内报到过的设备；至多 20 个版本，其余归 other
      const since = dayOf(now() - 30 * DAY_MS);
      const byVersion = new Map<string, number>();
      for (const t of tenants.values())
        for (const d of t.devices.values()) {
          if (d.revoked_at) continue;
          // 只数 30 天内报到过的；第 16 批之后从未报到的设备（关机多时、已不用）不计入（复核 RB16B-22）
          if (!d.client_version || !d.client_seen_on || d.client_seen_on < since) continue;
          byVersion.set(d.client_version, (byVersion.get(d.client_version) ?? 0) + 1);
        }
      const sorted = [...byVersion].sort((a, b) => b[1] - a[1]);
      const versions: Record<string, number> = Object.fromEntries(sorted.slice(0, 20));
      const rest = sorted.slice(20).reduce((n, [, c]) => n + c, 0);
      if (rest) versions.other = (versions.other ?? 0) + rest;
      return { quota: { ...quotaCounts }, client_versions: versions, directory_conflicts: [...tenants.values()].reduce((n, t) => n + (t.governance?.directory_conflicts?.length ?? 0), 0) };
    }
  }
}

/** 第 76 批（D-352）：事项匿名摘要一次至多前进的版本数（诚实客户端每次改动 +1）。 */
const SUMMARY_VERSION_STEP_MAX = 10_000;

/** 测试与运维：设备证书指纹（日志里只记指纹，不记公钥全文）。 */
export function certFingerprint(cert: Pick<DeviceCertificate, "signPublicKeyPem">): string {
  return createHash("sha256").update(cert.signPublicKeyPem).digest("base64url").slice(0, 16);
}

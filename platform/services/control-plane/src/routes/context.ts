/**
 * 控制面闭包里的状态与函数，给 routes/ 下各组接口用。由 server.ts 建一份；可写的字段只有原来就会改的那几个。
 */
import type { AccountPhone, AccountRecord, HandoverReport, LoginRecord, OneTimeCode, SessionRecord, locked } from "../accounts.ts";
import type { ActivityBook, CohortPerson, CustomerUsage, DayMark, EventCounts, PersonUsage, customerUsage } from "../activity.ts";
import type { AdminSignature, AuditHeadsBody, CpAuditActor, CpAuditRecord, CpEnvelope, DirectoryBody, GatewayFeedBody, IsolationRelease, LicenseBody, MatterConfirmation } from "@zr-legal/firm-trust";
import type { Agg, UsageBook, UsageRow, UsageTokens } from "../usage-ledger.ts";
import type { AsyncLocalStorage } from "node:async_hooks";
import type { AuditEntry, AuditLog } from "../audit-log.ts";
import type { B62MigrationRecord, Catalog, PlanSpec } from "../billing.ts";
import type { ConsoleMfaPolicy, StaffRecord } from "../staff.ts";
import type { CpPermission } from "../rbac.ts";
import type { CpSigner, EnvelopeKind, SeatAudience } from "../signer.ts";
import type { FactorHolder, MfaKeys } from "../totp.ts";
import type { FirmChange, RelayOpRequest, createGovernance } from "../governance.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { QuotaCtx, QuotaState, QuotaTransfer, ratio } from "../quota.ts";
import type { RecordsBook } from "../records.ts";
import type { RegistrationBook, SmsCodeRecord, SmsStatsBook } from "../registration.ts";
import type { ResearchSource } from "@zr-legal/research-contract";
import type { RoutingState } from "../routing.ts";
import type { SmsFailCode, SmsPurpose, SmsSettings, SubmailOptions } from "../sms.ts";
import type { Statement } from "../contracts.ts";
import type { createFirmBilling } from "../firm-billing.ts";
import type { ActivationRecord, AlertRecord, ControlPlaneOps, ControlPlaneOptions, CpError, CpOpsAccessRecord, DeviceRecord, DraftRecord, JoinRequestRecord, RouteChange, SeatRecord, TeamInviteRecord, TenantRecord } from "../model.ts";
import type { AdminVerifyResult, CertIssuer, ConfirmAction, ConfirmReason, ConfirmStatus, FirmSwitchKey, RELEASE_ISOLATION, RelayOp } from "@zr-legal/firm-trust";
import type { AccountRole, NewDeviceRequest } from "../accounts.ts";
import type { QuotaUnit } from "../billing.ts";
import type { BoostRecord, LimitedBy } from "../quota.ts";
import type { PersonLabel, Tone } from "../activity.ts";
import type { BilledRow } from "../usage-ledger.ts";
import type { FirmChangeKind, RelayOpWhat } from "../governance.ts";

export type OpsSpec = {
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
export type StaffWho = { operator: string; email: string; perms: CpPermission[]; sid: string };
export type CsvOut = { __csv: string; filename: string };
export type Onboarding = Record<string, unknown> & { state: string };
export type CustomerAct = ReturnType<typeof customerUsage> & { keys: string[]; no_account_keys: string[] };
export type ActSnap = { t0: number; today: number; ledgerSince: number | null; members: Map<string, MemberAct>; persons: Map<string, PersonAct>; customers: Map<string, CustomerAct> };
export type Tx = { release: (() => void) | null };
export type MemberAct = { a: AccountRecord; days: Map<number, DayMark>; last: string | null; usage: PersonUsage };
export type PersonAct = { pr: AccountRecord; ws: AccountRecord[]; days: Map<number, DayMark>; last: string | null; usage: PersonUsage };

export interface CpContext {
  readonly o: ControlPlaneOptions;
  readonly now: () => number;
  readonly iso: (t?: number) => string;
  readonly tenants: Map<string, TenantRecord>;
  readonly accounts: Map<string, AccountRecord>;
  readonly accountByEmail: Map<string, string>;
  /** 租户 + 成员编号 → 账号（账号与成员一一对应）。 */
  readonly accountByMember: Map<string, string>;
  readonly sessions: Map<string, SessionRecord>;
  readonly codes: Map<string, OneTimeCode>;
  readonly accountByPhone: Map<string, string>;
  sms: SmsSettings;
  readonly reg: RegistrationBook;
  /** 第 63 批：短信每日统计（与 nonce 同样不算进“状态有没有变”，随下一次写盘落盘；回滚不撤）。 */
  readonly smsStats: SmsStatsBook;
  readonly staff: Map<string, StaffRecord>;
  readonly staffByEmail: Map<string, string>;
  clients: { min_version: string | null; };
  readonly teamMinVersion: string;
  readonly consoleMfa: ConsoleMfaPolicy;
  readonly upstreamReview: "required" | "off";
  readonly records: RecordsBook;
  /** V55 G1a：待复核与已了结的上游变更（最近 200 条）。 */
  routeChanges: RouteChange[];
  readonly emailTaken: (e: string) => boolean;
  catalog: Catalog;
  routing: RoutingState;
  alerts: AlertRecord[];
  readonly book: UsageBook;
  readonly activity: ActivityBook;
  readonly startedAt: string;
  readonly routingKeyId: string | null;
  /** 网关路由公钥（第 46 批：随 GET /v1/ops/routing 下发；指纹 = SPKI 的 SHA-256，4 位一组，供人工核对）。 */
  readonly routingKey: { kid: string; spki_b64: string; fingerprint: string; } | null;
  readonly memberKey: (tid: string, uid: string) => string;
  readonly indexAccount: (a: AccountRecord) => void;
  readonly accountOfMember: (tid: string, uid: string) => AccountRecord | undefined;
  /** 旧席位编号的占用人（席位编号 → 成员）：电脑自己取席位令牌、中继凭据，或登记时自动分到席位（操作者就是占用人；运营 / 管理员代办的不算）。 按这家客户的整条操作记录认（在内存里，按下标切）；编号从不复用，不会认成后来的人。 */
  readonly seatHoldersOf: (t: TenantRecord) => Map<string, string>;
  /** 席位的可读名，客户操作记录与平台访问记录共用（控制台评分第二轮 P3-I：原来访问记录只查每人当前那条席位，再分配后旧编号退回原样）。 在用写“某某的席位”；不在用标“（现已释放）”——是现在的状态，不是记录当时的（第二轮 P3-H）；认不出占用人或没有 account.read 只写泛称。 */
  readonly seatLabel: (t: TenantRecord, sid: string, canAcc: boolean, holders: () => Map<string, string>) => string;
  readonly planFor: (t: TenantRecord) => PlanSpec;
  readonly qOf: (t: TenantRecord) => { q: QuotaState; ctx: QuotaCtx; };
  readonly deviceSeen: Map<string, number>;
  readonly auditLog: AuditLog;
  /** 写一条审计；写不进去即整个操作失败（调用方回滚）。 */
  readonly audit: (e: AuditEntry) => void;
  feedVersion: number;
  /** 第 72 批（D-305）：工作空间类型（显式字段；只有极少数进程内新建、还没定型的按 personal 布尔）。 */
  readonly kindOf: (t: TenantRecord) => "personal" | "team";
  /** 第 66 批：租户眼下是不是“个人”的形状：只有 1 个账号且是管理员、没有别的成员的设备、没有未撤的成员邀请（账号自己的认领不算）。 */
  readonly personalShape: (t: TenantRecord) => boolean;
  /** 还原第 62 批迁移（POST /v1/ops/billing/migrations/b62/revert）：套餐、律所自定额度、个人上限回到 tokens 原值，迁移前已用回到迁移前的样子， 在途租约收回；**只还原仍是迁移值的项**（迁移后运营又改过的不动，列在 skipped）。价目不还原（按型号的版本对 tokens 套餐不影响额度；旧版代码读派生的按别名格式）。 还原后标 reverted，读回不再自动迁移。 */
  readonly revertB62Migration: (by: string | null) => { restored_plans: string[]; skipped: string[]; migration: B62MigrationRecord; };
  /** 状态有变化（或 force 且 nonce 有变化）即写盘；失败则回滚到上次写成的状态并抛 500。 */
  readonly persistNow: (force?: boolean) => void;
  readonly txStore: AsyncLocalStorage<Tx>;
  readonly txAcquire: () => Promise<() => void>;
  /** 等外部服务（短信平台、邮件）：本请求的改动已写盘时让出锁，等完再排队取回；还有没写盘的改动就持锁等（宁可慢，不让别人的回滚撤掉它）。 */
  readonly outsideLock: <T>(p: Promise<T>) => Promise<T>;
  readonly seatTtl: number;
  /** 额度租约的服务内部指标（v9.3 A-9 余项）：发放、受限（月度上限 / 池余额）、拒发原因、回报次数。 */
  readonly quotaCounts: Record<string, number>;
  readonly quotaCount: (k: string) => number;
  readonly signer: CpSigner;
  readonly signerCall: <T>(f: () => Promise<T>) => Promise<T>;
  readonly seal: <T>(kind: EnvelopeKind, body: T) => Promise<CpEnvelope<T>>;
  /** 席位令牌与各服务专用凭据：签发时刻与回复里的到期时刻由同一时刻推出（云端持久化与 KMS 设计 v1 F-3）。 */
  readonly seatToken: (t: TenantRecord, dev: DeviceRecord, sid: string, ttlSeconds: number, aud?: SeatAudience) => Promise<{ token: string; expires_at: string; }>;
  readonly seenNonce: (key: string) => boolean;
  readonly tenantOf: (tid: string) => TenantRecord;
  readonly licenseValid: (t: TenantRecord) => boolean;
  readonly codePepper: Buffer;
  readonly accountPepper: Buffer<ArrayBuffer>;
  readonly sealKey: Buffer<ArrayBuffer>;
  readonly mfaKeys: MfaKeys;
  readonly phoneMacOf: (phone: string) => string;
  /** 部署是否允许短信 dry-run（生产入口只在配置显式允许且部署标识不是生产时允许）。 */
  readonly smsAllowDryRun: boolean;
  readonly smsOpts: SubmailOptions;
  /** 律所标识 = 租户编号去掉 ten_ 前缀（与内核 identity.ts 的 ten_<律所标识> 对应）；不合规的租户不能发开通码。 */
  readonly firmSlugOf: (tid: string) => string | null;
  readonly newRecordId: (prefix: string) => string;
  readonly sameHex: (a: string, b: string) => boolean;
  /** 码索引（复核 A-07）：MAC → 码记录；启动读回与发码时维护，兑换不再线性扫描全部记录。 */
  readonly codeIndex: Map<string, { tid: string; id: string; }>;
  /** 可兑换：未作废、未消费、未过期；已兑换的只在首次兑换后 10 分钟内且尚未提交入组申请（成员）/尚未登记根（创始）时可再兑换（复核 A-04）。 */
  readonly redeemable: (t: TenantRecord, r: ActivationRecord) => boolean;
  /** 认领凭据核对（成员入组、创始登记根公钥）：码已兑换、未消费、未作废；认领后 7 天内有效。 */
  readonly claimOf: (t: TenantRecord, activationId: unknown, secret: unknown, kind: ActivationRecord["kind"]) => ActivationRecord;
  readonly issueCode: (t: TenantRecord, o2: { kind: ActivationRecord["kind"]; member: { slug: string; name?: string | null; role: ActivationRecord["member"]["role"]; }; ttlHours: number; by: string; }) => { code: string; activation_id: string; expires_at: string; };
  readonly redeemAllowed: (source: string) => boolean;
  /** 未认证入口按租户编号查：未知租户与凭据不对回同一错误（复核 A-11：不可借此枚举租户）。 */
  readonly claimTenant: (tid: unknown) => TenantRecord;
  /** 两把公钥按算法解析（复核 A-11）：签名公钥 Ed25519 或 P-256，加密公钥 X25519。 */
  readonly keysOk: (signPub: string, encPub: string) => boolean;
  /** 签发许可（复核 S6-A06：按设备签到滚动）：签发时刻 = 现在，到期 = min(现在 + 30 天, 订阅截止)； 订阅已终止 → 新签发一份立即到期的许可（客户端按签发时刻接受更新的一份，进入退出模式）。 */
  readonly issueLicense: (t: TenantRecord) => LicenseBody;
  readonly viaRoute: <T>(fn: () => T) => T;
  readonly ops: ControlPlaneOps;
  /** 第 75 批（V49，A1）：同一设备编号换钥时，本人重新验证（新建会话）的有效窗口。 */
  readonly DEVICE_REVERIFY_WINDOW_MS: number;
  /** 持久化单调阈值，区分同一秒内的旧、新凭据。签名服务使用同一个下限作为签发时刻。 */
  readonly credentialCutoff: (d: DeviceRecord) => number;
  readonly readBody: (req: IncomingMessage) => Promise<string>;
  readonly parseJson: (raw: string) => Record<string, unknown>;
  /** 只发送、不持久化（错误应答用）。 */
  readonly sendRaw: (res: ServerResponse, status: number, body: unknown) => void;
  /** 第 74 批（QB-5）：限额只按真正签发计——原来先计数、再判“没有席位 / 许可到期 / 要登录 / 版本过旧”，等席位的电脑每次同步都来问一次， 不签发的答复也占了限额，很快被限流；分到席位后要等到下一个整点小时才拿得到（实测 37 分钟）。现在各项核对都通过、马上要签发时才计数； 超限答 429 并附到下一个整点的秒数（客户端据此退避，不再每次同步都来）。被拒的请求另有“被拒绝记录限速”（rejectedAllowed），不会撑大流水。 */
  readonly issueGate: (tid: string, dev: string, action: string) => void;
  /** extra：同一请求顺带发生的写操作（如登记时自动分配席位；复核 S9A-22），与主记录同样“先记、写盘失败补记已撤销”。 */
  readonly auditCtx: WeakMap<ServerResponse<IncomingMessage>, { entry: Omit<AuditEntry, "result">; written: boolean; extra?: Omit<AuditEntry, "result">[]; }>;
  readonly send: (res: ServerResponse, status: number, body: unknown) => void;
  /** 设备签名请求核验 → 设备记录（未吊销）；已吊销设备得到签名的吊销通知。 */
  readonly authDevice: (req: IncomingMessage, path: string, raw: string) => Promise<{ t: TenantRecord; dev: DeviceRecord; }>;
  /** 账号闸（第 44 批，主文 §2.5）：要求账号登录的律所，签发席位令牌与各服务专用凭据前须有本设备上的有效会话、账号有效、账号就是证书上的成员。 会话还没绑设备（登录在激活之前）就在此绑定。 */
  readonly accountGate: (req: IncomingMessage, t: TenantRecord, dev: DeviceRecord) => void;
  /** 第 74 批（SR3-P1-1）：团队工作空间（kind = team，含律所版）里客户端版本低于 clients.team_min_version 的设备。 版本取设备记录上的 client_version——每次同步第一步的 /v1/devices/register（设备签名覆盖请求体）带的 client.version，升级 / 降级后下一次登记即更新； 没报版本（记为 legacy）、记录里没有、格式不对的一律按低版本处理。不用会话里的 client（登录时的版本，升级后不更新，会误拦）。 个人工作室不受影响。 */
  readonly teamClientBelow: (t: TenantRecord, d: DeviceRecord) => boolean;
  /** 不签发席位令牌与中继凭据：0.12.0 会在重启时接管并执行同步来的同事任务（费用记在它的席位上），FX4 只在 0.13.0 内核里生效。 代码用旧客户端认识的 client_outdated（426 + min_version）：0.12.0 据此在发起任务、问答时提示“客户端版本过旧，请升级到 0.13.0 或以上” （按 e885a24f 核对：只记在这个工作空间内核的内存里、只挡经中软的 AI 任务与说法，不吊销、不清数据、不进退出模式；个人工作室是另一个内核，不受影响）。 scope = "team" 让新客户端说“团队共享需要 x.y.z 或更新的客户端”。 */
  readonly teamVersionGate: (t: TenantRecord, d: DeviceRecord) => void;
  /** 服务间凭据（网关、检索服务；G0 共享密钥，生产为 mTLS）。 */
  readonly requireService: (req: IncomingMessage) => void;
  /** 第 72 批（安全审查 P2-2）：平台停用了这个人的主账号 = 停用这个人（他的全部工作空间）。团队停用主账号的成员身份不算（disabled_by = team）。 */
  readonly personBlocked: (a: AccountRecord) => boolean;
  /** 这个成员身份此刻可用：本身有效，且这个人没有被平台停用。 */
  readonly memberActive: (a: AccountRecord) => boolean;
  /** 第 73 批（契约 1.1）：团队名单里的状态——active 在用；removed 被团队移出；left 本人退出团队；disabled 其余停用 （团队停用、平台停用这个身份或这个人）。平台停用优先于移出 / 退出的记法沿用 removeMember（disabled_by = platform 时不改 disabled_kind）。 */
  readonly rosterStatusOf: (a: AccountRecord) => "active" | "disabled" | "removed" | "left";
  /** 第 72 批（安全审查 P0-2）：设备签名请求的有效角色——账号存在时取证书角色与账号当前角色中较低者（被降级的管理员，其电脑即刻失去管理权限）； 账号已停用 / 已移出团队（或这个人被平台停用）一律 403；没有账号的历史成员照旧看证书。设备记录不吊销（契约原样），只是不再有管理权限。 */
  readonly effectiveRoleOf: (t: TenantRecord, dev: DeviceRecord) => string;
  /** 第 72 批（安全审查 P0-2）：这台电脑的成员身份已停用 / 移出时，不再签发席位令牌、各服务专用凭据与许可。 */
  readonly requireDeviceMemberActive: (t: TenantRecord, dev: DeviceRecord) => void;
  /** 收紧类管理动作（吊销设备与席位、读本所操作记录）：管理员或合伙人设备（与本机吊销的角色口径一致；复核 S6-B04）。 第 72 批：按有效角色判（P0-2）；账号签发钥签的电脑不行（P1-1：团队管理员 / 合伙人在网页 / 会话接口上做这些）。 */
  readonly requireRevoker: (t: TenantRecord, dev: DeviceRecord) => void;
  readonly requireAdmin: (t: TenantRecord, dev: DeviceRecord) => void;
  /** 第 72 批（U-2）：这台电脑有没有一份仍有效、等管理员确认的“接收团队共享事项”申请（电脑行只读显示用）。 */
  readonly sharePending: (t: TenantRecord, deviceId: string) => boolean;
  /** 第 76 批（第三轮评分环境准备发现）：账号新电脑的入组申请还能不能批。申请里的角色是登录那一刻账号的角色（开通记录 member.role）， 之后被移出 / 停用，或角色被改过，这份申请就不再代表他现在的身份：被降级的成员不能借旧申请拿到比现在高的角色的律所根证书。 不是账号申请（邀请码申请）返回 null。 */
  readonly accountJoinState: (t: TenantRecord, jr: JoinRequestRecord) => "ok" | "member_inactive" | "role_changed" | null;
  /** 作废这个账号“账号新电脑”的开通记录与待批准申请（移出、停用、改角色时；他再登录会按现在的身份重新申请）。返回作废的申请数。 */
  readonly voidAccountJoins: (t: TenantRecord, x: AccountRecord, why: "member_removed" | "role_changed") => number;
  readonly upgradeLive: (t: TenantRecord, jr: JoinRequestRecord) => boolean;
  /** strict = true（新收的签名：草稿签名、发布；安全审查 P0-2）：成员身份已停用 / 移出、或账号已不是管理员的电脑，签名不再计数。 已发布文档的历史签名照旧按“当时有效”核（不因之后的降级而让现行策略失效）。 */
  readonly adminCheck: (t: TenantRecord, bytes: Buffer, sigs: AdminSignature[], at?: Date, strict?: boolean) => AdminVerifyResult;
  readonly signingBytesOf: (d: DraftRecord) => Buffer;
  readonly directoryBody: (t: TenantRecord, iat?: number) => DirectoryBody;
  readonly gov: ReturnType<typeof createGovernance>;
  readonly firmBilling: ReturnType<typeof createFirmBilling>;
  /** 吊销一台电脑并让它上面的登录一起失效（本人否认、离职停用共用；审计由调用方记）。 */
  readonly revokeDeviceFully: (t: TenantRecord, deviceId: string, by: string) => void;
  readonly auditHeadsBody: (t: TenantRecord) => AuditHeadsBody;
  /** 通知与确认记录给界面看的样子：成员编号旁边带姓名（网页没有本机名单）。 */
  readonly nameOfUid: (t: TenantRecord, uid: string) => string;
  readonly confirmationView: (t: TenantRecord, c: MatterConfirmation | IsolationRelease) => {
    requested_by_name: string;
    owner_names: string[];
    decided_by_name: string | null;
    id: string;
    action: ConfirmAction;
    matter_id: string;
    owners: string[];
    reason: ConfirmReason;
    status: ConfirmStatus;
    requested_by: string;
    requested_at: string;
    requested_device: string;
    decided_by: string | null;
    decided_at: string | null;
    expires_at: string;
    executed_at?: string;
  } | {
    requested_by_name: string;
    owner_names: string[];
    decided_by_name: string | null;
    action: typeof RELEASE_ISOLATION;
    status: ConfirmStatus;
    requested_by: string;
    id: string;
    matter_id: string;
    owners: string[];
    reason: ConfirmReason;
    requested_at: string;
    requested_device: string;
    decided_by: string | null;
    decided_at: string | null;
    expires_at: string;
  };
  /** V55：设备签名的治理接口（契约 §2～§10）。返回 true = 已应答。 */
  readonly governanceDeviceRoute: (_req: IncomingMessage, res: ServerResponse, method: string, p: string, _url: URL, raw: string, t: TenantRecord, dev: DeviceRecord, mark: (action: string, target?: string | null) => void) => Promise<boolean>;
  readonly feedBody: () => GatewayFeedBody;
  readonly sourceOf: (req: IncomingMessage) => string;
  readonly authAllowed: (source: string, kind: string, max: number) => boolean;
  readonly smsIpNote: (src0: string) => void;
  readonly smsFail: (code: SmsFailCode) => CpError;
  /** 发送前的频控（同号重发间隔、同号每日上限、来源每小时上限、全平台每日上限）：不通过即抛 429（第 63 批：计入每日统计的“被拦下”），通过不改任何状态。 */
  readonly smsBudget: (phoneMac: string, src: string | null) => void;
  /** 返回调用方要 throw 的错误：没超上限时记一次并原样返回，超了返回 429。 */
  readonly smsProbeReject: (src0: string, err: CpError) => CpError;
  /** dry-run 时这个用途的验证码能不能随应答返回（只有注册；用例与本机联调栈可放开全部）。 */
  readonly dryRunReveals: (purpose: SmsPurpose) => boolean;
  /** 某用途此刻能不能用：能发送，且（真实发送，或 dry-run 下这个用途允许回码）。 */
  readonly smsPurposeUsable: (purpose: SmsPurpose) => boolean;
  readonly loginUsable: () => boolean;
  readonly PHONE_NOT_REGISTERED: string;
  /** 发送记录 + 每日统计（第 63 批：统计另记，记录只留最近 500 条）。 */
  readonly logSms: (e: Parameters<RegistrationBook["logSend"]>[0]) => void;
  /** 记一条验证码（同号同用途更早的码作废）；test 记录只占额度，HMAC 取随机值、核对不到。 */
  readonly issueSmsCode: (purpose: SmsCodeRecord["purpose"], phoneMac: string, code: string | null) => SmsCodeRecord;
  /** 核对并作废短信验证码（一次性；HMAC 恒定时间比较）。不对：本码失败次数 + 1 并落盘（请求随后失败，回滚不撤这一笔）； 次数用完、过期、已用过或被新码取代的都不再接受。 */
  readonly consumeSmsCode: (purpose: SmsPurpose, phone: string, input: unknown) => void;
  /** 注册策略（/v1/meta 对外公布，客户端据此决定显示哪些字段；旧云端没有这一段，客户端按旧流程走）。 */
  readonly registrationPolicy: () => { mode: "open" | "code" | "closed"; invite_required: boolean; require_phone: boolean; sms_available: boolean; phone_reset: boolean; phone_login: boolean; phone_bind: boolean; password_by_phone: boolean; sms: { code_length: number; resend_seconds: number; ttl_minutes: number; }; };
  /** 打开“注册必须验证手机号”时（由关到开），短信通道须可用（否则谁都注册不了）。 */
  readonly assertPhonePolicy: (next: { phone_required?: boolean; }, prev: { phone_required?: boolean; }) => void;
  readonly uidOfAccount: (a: AccountRecord) => string;
  /** 主账号（人）：关联账号指向的主账号；主账号自身即人。 */
  readonly primaryOf: (a: AccountRecord) => AccountRecord;
  /** 这个人的全部工作空间：主账号 + 关联账号，个人空间在前、再按名称。 */
  readonly workspacesOf: (a: AccountRecord) => AccountRecord[];
  /** 两个账号是不是同一个人。 */
  readonly samePerson: (x: AccountRecord, y: AccountRecord) => boolean;
  /** 这个人的邮箱 / 手机号（只在主账号上）。 */
  readonly emailOf: (a: AccountRecord) => string | null;
  readonly phoneOfPerson: (a: AccountRecord) => AccountPhone | null;
  /** 对外账号视图：关联账号显示主账号的邮箱与打码手机号。 */
  readonly viewOf: (a: AccountRecord) => { org?: { slug: string; name: string; }; person?: string; aid: string; email: string | null; name: string; role: AccountRole; status: "active" | "disabled"; tid: string; member_slug: string; has_password: boolean; created_at: string; last_login_at: string | null; phone: string | null; };
  /** 这个人有没有可用的工作空间（找回密码、发登录码按人判断）。 */
  readonly personActive: (a: AccountRecord) => boolean;
  /** 这个人全部工作空间账号的 aid（改密码、找回密码撤会话按人）。 */
  readonly personAids: (a: AccountRecord) => Set<string>;
  readonly workspaceOf: (x: AccountRecord) => { member_device_policy?: "approve" | "auto"; aid: string; tid: string; member_slug: string; kind: "personal" | "team"; name: string; role: AccountRole; };
  readonly workspaceItem: (x: AccountRecord, cur: AccountRecord) => {
    current: boolean;
    disabled_kind?: "disabled" | "removed" | "left";
    disabled_by?: "team" | "platform";
    status: "active" | "disabled";
    member_device_policy?: "approve" | "auto";
    aid: string;
    tid: string;
    member_slug: string;
    kind: "personal" | "team";
    name: string;
    role: AccountRole;
  };
  readonly guideOf: (a: AccountRecord) => { completed_at: string | null; dismissed_at: string | null; steps: ("matter" | "material" | "method" | "task" | "deliver")[]; tour_seen_at: string | null; };
  /** 登录 / 注册 / me / 切换应答新增的三项（契约 §2.1）；上手状态的正式位置是 person.onboarding（与设备 onboarding 不撞名，见契约变更记录）。 */
  readonly workspaceFields: (a: AccountRecord) => {
    person: {
      aid: string;
      name: string;
      phone_masked: string | null;
      onboarding: {
        completed_at: string | null;
        dismissed_at: string | null;
        steps: ("matter" | "material" | "method" | "task" | "deliver")[];
        tour_seen_at: string | null;
      };
      exit_studio_trial: boolean;
    };
    workspace: {
      member_device_policy?: "approve" | "auto";
      aid: string;
      tid: string;
      member_slug: string;
      kind: "personal" | "team";
      name: string;
      role: AccountRole;
    };
    workspaces: {
      current: boolean;
      disabled_kind?: "disabled" | "removed" | "left";
      disabled_by?: "team" | "platform";
      status: "active" | "disabled";
      member_device_policy?: "approve" | "auto";
      aid: string;
      tid: string;
      member_slug: string;
      kind: "personal" | "team";
      name: string;
      role: AccountRole;
    }[];
  };
  /** 第 68 批（V42）：本人用量的分母（“套餐与用量”大数字、明细每行、翻页共用一个）：个人上限（设了或套餐对个人生效）> 单席位律所的总额度（含加量）> 每席位额度。 */
  readonly personalDenom: (q: QuotaState, ctx: QuotaCtx, uid: string) => number;
  readonly orgOf: (tid: string) => { slug: string; name: string; };
  readonly deviceLimitOf: (a: AccountRecord) => number;
  readonly AUTO_ENROLL_FRESH_MS: number;
  readonly ACCOUNT_DEVICE_CERT_DAYS: number;
  /** 签名者有没有账号设备签发钥（没有 = 个人账号新电脑仍走批准）。 */
  readonly accountCa: () => { kid: string; public_key_pem: string; } | null;
  readonly deviceRecoveryCa: () => { kid: string; public_key_pem: string; } | null;
  /** 个人租户：标记为 true 且眼下仍是个人形状；形状不再成立（多了成员、发了成员邀请）即永久转回 false（恢复批准流程）。 */
  readonly personalOf: (t: TenantRecord) => boolean;
  /** 第 72 批（D-304）：这个工作空间的新电脑由账号签发钥直接登记（个人空间恒为 auto；团队缺省 auto，可改为 approve）。 */
  readonly autoPolicyOf: (t: TenantRecord) => boolean;
  /** 这家律所的新电脑能不能由控制面直接签发：签名者有账号设备签发钥、律所根与律所公钥包都已登记，且是个人空间或成员电脑策略为 auto 的团队（第 72 批，D-304）。 账号签发钥签的电脑照旧不能做律所根动作（requireAdmin），也不进团队共享（内核按律所根签发认）。 */
  readonly autoEnrollReady: (t: TenantRecord) => boolean;
  /** 个人空间且新电脑直接登记（电脑数封顶 20、/v1/auth/me 的 personal 用这个口径，与第 66 批一致）。 */
  readonly personalAuto: (t: TenantRecord) => boolean;
  /** 设备证书的信任锚：律所根 +（登记过的）账号设备签发钥。团队功能另外只认律所根（requireAdmin、adminCheck、入组批准）。 */
  readonly certAnchorsOf: (t: TenantRecord) => { root: string | null; accountCa: string | null; };
  /** 该账号下一台电脑的编号：1..max 里第一个从未用过的（吊销过的编号不再复用）。 */
  readonly nextDeviceId: (t: TenantRecord, a: AccountRecord, max: number) => string | null;
  /** 律所公钥包：须由本所律所根签名（恢复托管公钥 + 根签名，公开数据）；已有的不覆盖。 */
  readonly storeFirmBundle: (t: TenantRecord, fb: unknown) => boolean;
  /** 记一次登录或新电脑登记（至多 20 条）：只记平台、版本、设备编号与粗粒度网段。 */
  readonly noteLogin: (a: AccountRecord, req: IncomingMessage, kind: LoginRecord["kind"], deviceId: string | null, client: unknown) => LoginRecord;
  /** 新电脑自动登记的风控：24 小时内已自动登记 3 台（再来就是第 4 台）、或 1 小时内从 3 个以上网段登录——暂停，要短信验证码确认。 */
  readonly enrollRisk: (a: AccountRecord, net: string) => "burst" | "multi_region" | null;
  readonly liveNewDeviceRequests: (a: AccountRecord) => NewDeviceRequest[];
  /** V55 恢复第 8 项：本人打开了“新电脑先在已登录的电脑上确认”——没确认过的设备密钥一律不签证书。按公钥摘要认，换一副密钥就是另一次请求； 两边各显示同一个 6 位登录确认码，免得点错别人的请求。短信验证码不能绕过（要防的正是密码、号码落到别人手里）； 电脑都不在了的，由客服核验身份后关掉这个开关。 */
  readonly newDeviceGate: (a: AccountRecord, deviceId: string, signPub: string, platform: string | null, net: string) => void;
  readonly accountDevices: (a: AccountRecord) => DeviceRecord[];
  readonly liveSessionsOf: (aid: string) => SessionRecord[];
  readonly sessionViewOf: (x: SessionRecord, cur: string | null) => { last_seen_at: string; sid: string; kind: "desktop" | "web"; device_id: string | null; created_at: string; idle_expires_at: string; client: { version: string | null; platform: string | null; }; current: boolean; };
  /** 第 72 批（验收 Q-1）：电脑“最近使用” = 这台电脑最近一次真实活动——它上面的会话核对（aid 给了只看这个账号的）、设备签名请求、网关计量里这台的最近一条，取最近者。 原来只取会话 last_seen_at（按小时才续写，网关调用也不更新），正在用的电脑会显示成很久没用、被“预选最久没用的”选中而打断任务。 */
  readonly deviceLastActive: (tid: string, deviceId: string, aid: string | null) => string | null;
  /** 第 72 批（验收 Q-7）：把会话绑到一台电脑——同一账号在这台电脑上的其它桌面会话以 replaced 收回（一台电脑一个账号只留一个有效桌面会话； 原来只在“登录时直接绑”收回，经 onboarding / 登记 / 席位令牌之后才绑的会话会在同一台电脑上越积越多）。 */
  readonly bindSession: (x: SessionRecord, deviceId: string) => void;
  /** 第 71 批（V45，D-298）：电脑数上限的口径是“同时登录的电脑”——未移除、且有有效桌面会话的电脑才占名额。 已退出登录的电脑（会话被撤销或过期）不占名额，资料仍在那台电脑上，回来重新登录即可。except = 正在判定的这台不算。 */
  readonly signedInDevices: (a: AccountRecord, except?: string | null) => DeviceRecord[];
  /** 第 71 批（D-298）：已登记（未移除）电脑的封顶——防止无限登记；到封顶时只能移除一台（个人账号 20、团队成员 9）。 */
  readonly registeredCapOf: (a: AccountRecord) => number;
  /** 第 71 批（D-298）：这台电脑（新电脑 except = null）此刻能不能再占一个名额；不能时给出原因（同时登录已满 / 登记数封顶）。 */
  readonly deviceRoomOf: (a: AccountRecord, except: string | null) => "ok" | "signed_in" | "registered";
  /** 第 71 批（D-298）：自动登记等签名服务期间按账号加锁（原来先判定、再等签名、再写入——两台新电脑同时登记会超额且撞同一设备编号）。 */
  readonly enrollingAccounts: Set<string>;
  /** 第 71 批（D-298）：让这个账号的一台电脑退出登录——撤销它上面的桌面会话（原因 signed_out），订阅版本前进，网关随即暂停它的 AI 调用； 不吊销设备证书、不动那台电脑上的资料：之后在那台电脑上重新登录即可（届时同时登录已满会再请本人选一台）。返回撤销的会话数。 */
  readonly signOutDevice: (a: AccountRecord, deviceId: string, reason?: "signed_out" | "signed_out_admin" | "signed_out_support") => number;
  /** 第 69 批（V43，D-297）：电脑数已满时给律师选“移除哪一台”的那份列表——只靠“第 n 台、某日登记”认不出是哪台电脑。 每台补上：平台（取这个账号在那台电脑上最近一次会话报的 platform）、最近使用的时刻（会话 last_seen_at，比只到日的 client_seen_on 细）、 是否正在登录（有有效会话：移除会让那台电脑立即退出）。按最近使用从新到旧排；不含 IP、网段等定位信息。 */
  readonly deviceSummaries: (a: AccountRecord, devs: DeviceRecord[]) => {
    device_id: string;
    name: string | null;
    registered_at: string;
    client_version: string | null;
    last_seen_on: string | null;
    platform: string | null;
    last_seen_at: string | null;
    session: "active" | "none";
    state: "signed_in" | "signed_out" | "revoked";
    signed_out_at: string | null;
  }[];
  /** 暂停的设备：要求账号登录的律所里，设备所属成员没有账号、账号停用，或这台设备上没有有效的桌面会话。 */
  readonly suspendedDevices: () => { tid: string; device_id: string; }[];
  readonly addAlert: (a: Omit<AlertRecord, "id" | "at" | "acked_at" | "acked_by">) => void;
  readonly newSession: (a: { aid: string; }, kind: SessionRecord["kind"], deviceId: string | null, client: unknown) => { token: string; rec: SessionRecord; };
  /** 请求里的会话（桌面：x-kwl-session；网页：Authorization: Bearer）；required = 没有即 401。 */
  readonly sessionOf: (req: IncomingMessage, required: boolean) => { s: SessionRecord; a: AccountRecord; } | null;
  readonly revokeSessions: (pred: (x: SessionRecord) => boolean, reason: string) => number;
  /** 登录后这台电脑该做什么（主文 §2.2 Onboarding）。dev = 已激活且请求带了有效设备签名的本机设备。 issueClaim = false（第 47 批：网页控制台的登录）：只报状态、不生成认领凭据——网页登录不是一台要入组的电脑， 生成新凭据会按“同一账号同一种类只留一份”把这个账号正在等批准的新电脑申请撤掉（真实走查：律师在网页控制台登录后，第二台电脑的申请从管理员那里消失）。 */
  readonly onboardingOf: (a: AccountRecord, dev: DeviceRecord | null, issueClaim?: boolean) => Onboarding;
  /** 这个成员身份登录网页控制台要不要第二因素：团队的管理员与风控（能确认删除）。个人工作室、团队其他成员、桌面登录都不要。 */
  readonly memberMfaNeeded: (a: AccountRecord) => boolean;
  /** 这次登录现在受不受限（每次请求现算，不存在会话上：中途被任命为管理员、策略打开、第二因素被重置，都立即生效）。 mfa_enroll = 还没绑定，先绑定；mfa_verify = 已绑定，这次登录还没验证。 */
  readonly mfaRestriction: (s: SessionRecord, h: FactorHolder, needed: boolean) => "mfa_enroll" | "mfa_verify" | null;
  readonly memberRestriction: (s: SessionRecord, a: AccountRecord) => "mfa_enroll" | "mfa_verify" | null;
  readonly denyRestricted: (r: "mfa_enroll" | "mfa_verify" | null) => void;
  /** 团队管理员的本所管理接口：网页要过第二因素；桌面会话要绑在一台律所根签发的电脑上—— 客户端类型是请求方自己填的，而账号签发的电脑缺省自动登记：否则只有密码的人自称“桌面登录”就能读到成员、隔离名单与操作记录。 */
  readonly gateFirmAdmin: (s: SessionRecord, a: AccountRecord, write: boolean) => void;
  readonly authResult: (a: AccountRecord, token: string, x: SessionRecord, onb: Onboarding) => {
    ok: boolean;
    kind: "member";
    session_token: string;
    session: {
      restricted?: "mfa_enroll" | "mfa_verify";
      sid: string;
      kind: "desktop" | "web";
      idle_expires_at: string;
    };
    account: {
      aid: string;
      name: string;
    };
    mfa: {
      required: boolean;
      enrolled: boolean;
      enrolled_at: string | null;
      recovery_left: number;
    };
  } | {
    person: {
      aid: string;
      name: string;
      phone_masked: string | null;
      onboarding: {
        completed_at: string | null;
        dismissed_at: string | null;
        steps: ("matter" | "material" | "method" | "task" | "deliver")[];
        tour_seen_at: string | null;
      };
      exit_studio_trial: boolean;
    };
    workspace: {
      member_device_policy?: "approve" | "auto";
      aid: string;
      tid: string;
      member_slug: string;
      kind: "personal" | "team";
      name: string;
      role: AccountRole;
    };
    workspaces: {
      current: boolean;
      disabled_kind?: "disabled" | "removed" | "left";
      disabled_by?: "team" | "platform";
      status: "active" | "disabled";
      member_device_policy?: "approve" | "auto";
      aid: string;
      tid: string;
      member_slug: string;
      kind: "personal" | "team";
      name: string;
      role: AccountRole;
    }[];
    ok: boolean;
    kind: "member";
    session_token: string;
    session: {
      restricted?: "mfa_enroll" | "mfa_verify";
      sid: string;
      kind: "desktop" | "web";
      idle_expires_at: string;
    };
    account: {
      org?: {
        slug: string;
        name: string;
      };
      person?: string;
      aid: string;
      email: string | null;
      name: string;
      role: AccountRole;
      status: "active" | "disabled";
      tid: string;
      member_slug: string;
      has_password: boolean;
      created_at: string;
      last_login_at: string | null;
      phone: string | null;
    };
    onboarding: {
      completed_at: string | null;
      dismissed_at: string | null;
      steps: ("matter" | "material" | "method" | "task" | "deliver")[];
      tour_seen_at: string | null;
      state: string;
    };
    mfa?: never;
  };
  /** 第 72 批（契约 §2.2）：以某个工作空间账号进入——与登录同一段代码（设备签名是这个账号在这台电脑上的设备时视为已登记； 新电脑按这个账号算 onboardingOf；满额给一次性票据）；主账号记下 last_workspace。返回登录应答。 */
  readonly enterWorkspace: (req: IncomingMessage, x: AccountRecord, kind: SessionRecord["kind"], dev: DeviceRecord | null, client: unknown, from?: SessionRecord) => {
    ok: boolean;
    kind: "member";
    session_token: string;
    session: {
      restricted?: "mfa_enroll" | "mfa_verify";
      sid: string;
      kind: "desktop" | "web";
      idle_expires_at: string;
    };
    account: {
      aid: string;
      name: string;
    };
    mfa: {
      required: boolean;
      enrolled: boolean;
      enrolled_at: string | null;
      recovery_left: number;
    };
  } | {
    person: {
      aid: string;
      name: string;
      phone_masked: string | null;
      onboarding: {
        completed_at: string | null;
        dismissed_at: string | null;
        steps: ("matter" | "material" | "method" | "task" | "deliver")[];
        tour_seen_at: string | null;
      };
      exit_studio_trial: boolean;
    };
    workspace: {
      member_device_policy?: "approve" | "auto";
      aid: string;
      tid: string;
      member_slug: string;
      kind: "personal" | "team";
      name: string;
      role: AccountRole;
    };
    workspaces: {
      current: boolean;
      disabled_kind?: "disabled" | "removed" | "left";
      disabled_by?: "team" | "platform";
      status: "active" | "disabled";
      member_device_policy?: "approve" | "auto";
      aid: string;
      tid: string;
      member_slug: string;
      kind: "personal" | "team";
      name: string;
      role: AccountRole;
    }[];
    ok: boolean;
    kind: "member";
    session_token: string;
    session: {
      restricted?: "mfa_enroll" | "mfa_verify";
      sid: string;
      kind: "desktop" | "web";
      idle_expires_at: string;
    };
    account: {
      org?: {
        slug: string;
        name: string;
      };
      person?: string;
      aid: string;
      email: string | null;
      name: string;
      role: AccountRole;
      status: "active" | "disabled";
      tid: string;
      member_slug: string;
      has_password: boolean;
      created_at: string;
      last_login_at: string | null;
      phone: string | null;
    };
    onboarding: {
      completed_at: string | null;
      dismissed_at: string | null;
      steps: ("matter" | "material" | "method" | "task" | "deliver")[];
      tour_seen_at: string | null;
      state: string;
    };
    mfa?: never;
  };
  /** 第 72 批（契约 §2.1）：登录凭证认证的是人（主账号）；进哪个工作空间：签名的电脑是这个人某个工作空间的已登记电脑 → 那个（这台电脑上的档案就是它）； 否则 last_workspace（存在且可用）；否则主账号（可用时）；否则第一个可用的。都不可用时与原来同样回答。 */
  readonly pickWorkspace: (person: AccountRecord, dev: DeviceRecord | null) => AccountRecord;
  /** 第 71 批（V45）：这台已登记的电脑所属账号绑定的手机号（重新登录发码与核码用）——要求有效的本机设备签名；没有绑定手机号、账号停用时如实说明。 只在控制面内部用来发码与核码，不回给客户端（应答只给打码号）。 */
  readonly reloginPhoneOf: (req: IncomingMessage, path: string, raw: string) => Promise<string>;
  /** 安全审查 S-01：登录请求里设备签名已由 optionalDevice 核过（随机数已用掉），不能再核一次（会被判重放）——直接按核过的设备取手机号。 */
  readonly tenantOfDevice: (dev: DeviceRecord) => TenantRecord | null;
  readonly phoneOfDevice: (t: TenantRecord, dev: DeviceRecord) => string;
  readonly optionalDevice: (req: IncomingMessage, path: string, raw: string) => Promise<DeviceRecord | null>;
  readonly newMemberSlug: (t: TenantRecord, email: string | null) => string;
  readonly newFirmTid: (email: string) => string;
  readonly issueAccountCode: (a: { aid: string; }, purpose: OneTimeCode["purpose"], ttlMs: number, by: string | null) => { code: string; expires_at: string; };
  readonly rowOf: (t: TenantRecord, r: Record<string, any>, plan: PlanSpec) => UsageRow;
  /** 入账后的提醒：租户与成员跨过阈值、到上限、用完；成员 1 小时消耗异常。 */
  readonly checkAlerts: (t: TenantRecord, uids: Set<string>) => void;
  /** 上游健康变差时记告警（每个上游每小时至多一条）。 */
  readonly routeAlertSent: Map<string, number>;
  readonly checkRouteAlerts: () => void;
  /** 第 77 批：专业数据库检索的预占用（tokens 套餐按 token；金额套餐按 K3.1 Pro 未命中价 + 插件与沙箱费估算）。 */
  readonly researchNeed: (plan: PlanSpec, est: unknown, alias?: "kha-research" | "kha-office") => number;
  readonly needUnits: (plan: PlanSpec, est: unknown) => number;
  readonly ACCESS_RECENT: number;
  readonly ACCESS_NOTABLE: number;
  readonly accessRecent: CpOpsAccessRecord[];
  readonly accessNotable: CpOpsAccessRecord[];
  readonly intIn: (v: unknown, lo: number, hi: number, code: string, what: string) => number;
  /** 发码者对外只给种类（复核 RA10B-05：管理员发的邀请码 created_by 是设备编号，其中有成员标识）。 */
  readonly issuerKind: (by: string) => string;
  readonly cny: (micro: number) => number;
  readonly tenantStatus: (t: TenantRecord) => "active" | "pending" | "expired" | "terminated";
  /** 第 78 批：试用租户缺省开通平台已授权的数据库（天眼查、华宇元典；用户 12-08 指令）——只在运营没有明确设置过时生效（t.research 未写）， 运营一旦开或关即以运营设置为准。检索不单独计费，按真实用量计入本所总额度（与模型同一张额度）。 */
  readonly researchOf: (t: TenantRecord) => { enabled: boolean; sources: ResearchSource[]; by_default: boolean; };
  readonly prodbAllowedOf: (t: TenantRecord) => ("pkulaw" | "wkinfo")[];
  /** 第 78 批（D-379）：通用办公开通情况（未设置时试用套餐缺省开通）。 */
  readonly officeOf: (t: TenantRecord) => { enabled: boolean; by_default: boolean; };
  readonly researchView: (t: TenantRecord) => { enabled: boolean; sources: ("tianyancha" | "yuandian_law" | "pkulaw" | "wkinfo" | "official_web")[]; by_default: boolean; updated_at: string | null; prodb: ("pkulaw" | "wkinfo")[]; office: { enabled: boolean; by_default: boolean; updated_at: string | null; }; };
  readonly tenantRow: (t: TenantRecord) => {
    root_holders: number;
    root_packages: number;
    tid: string;
    name: string;
    edition: "team" | "firm";
    plan: {
      id: string;
      label: string;
    };
    seats: number;
    seats_used: number;
    status: "active" | "pending" | "expired" | "terminated";
    subscription_until: string;
    created_at: string;
    created_via: "ops" | "self" | "team_exit";
    research: {
      enabled: boolean;
      sources: ("tianyancha" | "yuandian_law" | "pkulaw" | "wkinfo" | "official_web")[];
      by_default: boolean;
      updated_at: string | null;
      prodb: ("pkulaw" | "wkinfo")[];
      office: {
        enabled: boolean;
        by_default: boolean;
        updated_at: string | null;
      };
    };
    no_ai: boolean;
    internal: boolean;
    accounts_required: boolean;
    unit: QuotaUnit;
    period: {
      kind: "month" | "week";
      key: string;
      start: string;
      resets_at: string;
    };
    used: number;
    total: number;
    used_ratio: number;
    in_flight_ratio: number;
    cap_pct: number | null;
    boost_pct: number;
    paused: LimitedBy | null;
    forecast_exhaust_at: string | null;
    accounts: number;
    devices: number;
    alerts_open: number;
    value_cny: number | null;
    cost_cny: number | null;
    requests: number;
    legacy_used_ratio: number | null;
    root_enrolled: boolean;
    personal: boolean;
    kind: "personal" | "team";
    member_device_policy: "approve" | "auto";
    member_count: number;
    members_removed: number;
    seat_used: number;
    admins_active: number;
    admin_devices: number;
  };
  readonly trimTenantRow: <T extends Record<string, unknown>>(row: T, perms: readonly string[]) => T;
  /** 第三轮（S-04）：客户详情的 usage——没有 usage.read 不给（标 hidden）；没有 billing.read 且按金额计额度时，删掉金额只留比例 */
  readonly trimTenantUsage: (u: Record<string, unknown>, perms: readonly string[]) => Record<string, unknown> | null;
  readonly isInternalTid: (tid: string) => boolean;
  readonly minIso: (xs: readonly (string | null | undefined)[]) => string | null;
  readonly minNum: (xs: readonly (number | null | undefined)[]) => number | null;
  /** 一个成员身份在索引里的键：账号编号，加上成员编号键（账号建立之前、第 44 批之前入组的行按成员编号记） */
  readonly memberKeysOfAccount: (a: AccountRecord) => string[];
  readonly memberDaysOfAccount: (a: AccountRecord) => Map<number, DayMark>;
  readonly sumCounts: (cs: readonly (EventCounts | null)[]) => EventCounts | null;
  /** 事件计数（null = 这个成员身份的电脑从没上报过事件：客户端未升级，界面写“—”） */
  readonly countsOfKeys: (tid: string, keys: readonly string[], from: number, to: number) => EventCounts | null;
  readonly eventsSinceOfAccount: (a: AccountRecord) => number | null;
  readonly taskDoneFirstOfAccount: (a: AccountRecord) => string | null;
  readonly deliveryFirstOfAccount: (a: AccountRecord) => string | null;
  /** 首次在电脑上登录：里程碑（第 75 批起写）→ 登录记录里最早一条带电脑的 → 这个账号最早一台电脑的登记时刻（后两者标“约”） */
  readonly desktopFirstOf: (a: AccountRecord) => { at: string | null; approx: boolean; };
  actMemo: { key: string; at: number; v: ActSnap } | null;
  /** 读时计算 + 5 分钟缓存（A3 §3.6）：缓存键带索引版本、今天、订阅版本、账号与客户数、内部客户名单——新的有效行 / 新事件 / 标内部 / 换天即失效。 人 = 主账号（关联账号折叠，A3 §2.1）：平台级按人去重，只并非内部租户的工作空间；成员身份 = 某工作空间里的账号。 */
  readonly actSnap: () => ActSnap;
  readonly coverageOut: () => { events_since: string | null; ledger_since: string | null; index_built_at: string | null; };
  /** 客户行的 usage（契约 §二：去掉内部用的 opened_days 与键） */
  readonly customerUsageOut: (c: CustomerAct) => CustomerUsage;
  /** 分组用的人（不含内部租户的人）：激活日、注册日、事件覆盖 */
  readonly cohortPersons: (s: ActSnap) => CohortPerson[];
  /** 人的 usage（列表行）；多工作空间时附各工作空间近 30 日天数 */
  readonly personUsageRow: (s: ActSnap, pr: AccountRecord) => {
    by_workspace: {
      tid: string;
      days_30: number;
      last_effective_at: string | null;
    }[];
    label: PersonLabel;
    tone: Tone;
    long_inactive: boolean;
    qa_only: boolean;
    not_activated_kind: "no_desktop" | "desktop_no_use" | null;
    registered_at: string;
    first_effective_at: string | null;
    last_effective_at: string | null;
    days_idle: number | null;
    days_7: number;
    days_30: number;
    weeks4: (boolean | null)[];
    approx_first: boolean;
    internal: boolean;
  } | null;
  /** 人的 usage（详情）：12 周点阵、里程碑、近 30 日事件计数、各工作空间 */
  readonly personUsageDetail: (s: ActSnap, pr0: AccountRecord) => {
    weekly_days: (number | null)[];
    milestones: {
      registered_at: string;
      desktop_first_at: string | null;
      effective_first_at: string | null;
      task_done_first_at: string | null;
      delivery_first_at: string | null;
      approx: string[];
    };
    counts_30d: EventCounts | null;
    events_since: string | null;
    by_workspace: {
      tid: string;
      name: string;
      days_30: number;
      last_effective_at: string | null;
      label: PersonLabel | null;
      internal: boolean;
    }[];
    label: PersonLabel;
    tone: Tone;
    long_inactive: boolean;
    qa_only: boolean;
    not_activated_kind: "no_desktop" | "desktop_no_use" | null;
    registered_at: string;
    first_effective_at: string | null;
    last_effective_at: string | null;
    days_idle: number | null;
    days_7: number;
    days_30: number;
    weeks4: (boolean | null)[];
    approx_first: boolean;
    internal: boolean;
  } | null;
  /** 客户详情“成员使用”与上手漏斗（契约 GET /v1/ops/tenants/:tid/activity） */
  readonly tenantActivity: (t: TenantRecord, canAcc: boolean) => {
    today: string;
    as_of: string;
    coverage: {
      ledger_since: string | null;
      events_since: string | null;
    };
    internal: boolean;
    kind: "personal" | "team";
    usage: CustomerUsage;
    seat_use: {
      seats: number;
      assigned: number;
      active_7d: number;
      active_30d: number;
      ratio: number | null;
    } | null;
    weekly_active: (number | null)[];
    funnel: {
      task_known: boolean;
      stuck: string | null;
      opened_days: number;
      stuck_after_days: 3;
      opened_at: string;
      admin_desktop_first_at: string | null;
      effective_first_at: string | null;
      task_done_first_at: string | null;
      second_week_return_at: string | null;
    } | null;
    members: {
      aid: string | null;
      name: string | null;
      role: string;
      status: string;
      seat: boolean;
      no_account: boolean;
      label: PersonLabel;
      tone: Tone;
      long_inactive: boolean;
      qa_only: boolean;
      not_activated_kind: "no_desktop" | "desktop_no_use" | null;
      days_7: number;
      days_30: number;
      weeks4: (boolean | null)[];
      last_effective_at: string | null;
      tasks_started_30d: number | null;
      tasks_done_30d: number | null;
      deliveries_30d: number | null;
      events_since: string | null;
    }[];
    hidden: string[];
  };
  /** 团队管理员看到的成员使用（待拍板 3 的缺省：只看“近 30 日在用 / 最近使用日期（只到日）”，不看逐日与任务数） */
  readonly firmMemberUse: (x: AccountRecord) => { in_use_30d: boolean; last_used_on: string | null; };
  readonly billRow: (t: TenantRecord, month: string) => {
    requests: number;
    tokens: number;
    unpriced_rows: number;
    unpriced_note: string | null;
    unpriced_est_value_cny: number | null;
    unpriced_est_cost_cny: number | null;
    pending_reconcile: number;
    est_value_cny: number;
    est_cost_cny: number;
    seat_price_cny: number | null;
    seat_fee_cny: number | null;
    boost_pct: number;
    boost_fee_cny: number | null;
    revenue_cny: number | null;
    value_cny: number | null;
    cost_cny: number | null;
    margin_cny: number | null;
    tid: string;
    name: string;
    plan: {
      id: string;
      label: string;
    };
    seats: number;
    basis: string;
  };
  /** V55 D5：一份结算单的导出（xlsx 分表、csv 连排）：明细、各月用量、按成员、按匿名事项、返还。不含成本与内部金额口径。 */
  readonly statementFile: (t: TenantRecord, x: Statement, format: string) => { type: string; filename: string; body: Buffer; };
  readonly statementOf: (t: TenantRecord, id: string, withVoid: boolean) => Statement;
  readonly deviceRow: (t: TenantRecord, d: DeviceRecord) => {
    tid: string;
    tenant_name: string;
    issuer: CertIssuer;
    share_pending: boolean;
    device_id: string;
    name: string | null;
    member_name: string | null;
    platform: string | null;
    uid: string | null;
    aid: string | null;
    email: string | null;
    role: "admin" | "partner" | "lawyer" | "assistant" | "node";
    client_version: string | null;
    last_seen_on: string | null;
    last_active_at: string | null;
    registered_at: string;
    revoked_at: string | null;
    session: string;
    state: string;
    flags: string[];
  };
  /** 第 72 批（契约 §8）：邮箱打码（首字符 + *** + 域名）。 */
  readonly maskEmail: (e: string | null) => string | null;
  /** 第 72 批（契约 §8）：人员行（一行 = 一个人：主账号 + 各工作空间）。 */
  readonly personRow: (pr: AccountRecord) => {
    aid: string;
    name: string;
    phone_masked: string | null;
    email_masked: string | null;
    status: "active" | "disabled";
    locked: boolean;
    created_at: string;
    last_login_at: string | null;
    workspaces: {
      seat: boolean;
      disabled_kind?: "disabled" | "removed" | "left";
      disabled_by?: "team" | "platform";
      aid: string;
      tid: string;
      kind: "personal" | "team";
      name: string;
      role: AccountRole;
      status: "active" | "disabled";
    }[];
  };
  readonly accountRow: (a: AccountRecord) => {
    aid: string;
    email: string | null;
    person: string;
    kind: "personal" | "team" | null;
    disabled_by: "team" | "platform" | null;
    disabled_kind: "disabled" | "removed" | "left" | null;
    name: string;
    status: "active" | "disabled";
    disabled_reason: string | null;
    tid: string;
    tenant_name: string;
    role: AccountRole;
    member_slug: string;
    created_at: string;
    created_via: "ops" | "self" | "team_exit" | "founder_code" | "invite_code" | "team_invite";
    new_device_confirm: boolean;
    phone: string | null;
    invite_id: string | null;
    last_login_at: string | null;
    has_password: boolean;
    mfa_enrolled: boolean;
    devices: number;
    devices_signed_in: number;
    device_limit: number;
    device_limit_custom: number | null;
    device_limit_source: string;
    sessions_active: number;
    quota_limit: number | null;
    used_ratio: number | null;
    locked: boolean;
    handover: {
      sole_owner_matters: number;
      controller_matters: number;
      reported_at: string;
    } | null;
    departed_at: string | null;
    locked_s: number;
    devices_pending: number;
    seat_used: boolean | null;
  };
  readonly accountUsage: (a: AccountRecord) => {
    unit: QuotaUnit;
    period: {
      kind: "month" | "week";
      key: string;
      start: string;
      resets_at: string;
    };
    used: number;
    total: number;
    used_ratio: number;
    denominator: "account_limit" | "seat_quota";
    enforced: boolean;
    requests: number;
    tokens: number;
    value_cny: number | null;
    by_model: {
      alias: string;
      used: number;
      requests: number;
    }[];
    daily: {
      day: string;
      used: number;
      requests: number;
    }[];
  };
  readonly lastDays: (n: number) => string[];
  readonly tenantUsage: (t: TenantRecord) => {
    unit: QuotaUnit;
    period: {
      kind: "month" | "week";
      key: string;
      start: string;
      resets_at: string;
    };
    used: number;
    total: number;
    used_ratio: number;
    burst: {
      hours: number;
      pct: number;
      used_ratio: number;
      resets_at: string | null;
    } | null;
    history: {
      period: string;
      used_ratio: number | null;
      legacy: boolean;
    }[];
    daily: {
      day: string;
      used: number;
      requests: number;
    }[];
    by_model: {
      alias: string;
      used: number;
      share: number;
      requests: number;
    }[];
    by_account: {
      aid: string | null;
      uid: string | null;
      email: string | null;
      name: string | null;
      used: number;
      used_ratio_of_firm: number;
      own_ratio: number;
      requests: number;
    }[];
    boosts: BoostRecord[];
    cap_set_at: string | null;
    cap_set_by: string | null;
    unreconciled_leases: number;
    open_leases: number;
  };
  readonly alertView: (x: AlertRecord) => {
    tenant_name: string | null;
    email: string | null;
    id: string;
    at: string;
    kind: "threshold" | "cap" | "exhausted" | "anomaly" | "route_down" | "device_flag" | "usage_missing" | "new_device" | "refund_pending" | "upstream_price" | "directory_conflict";
    level: "info" | "warn" | "critical";
    tid: string | null;
    aid: string | null;
    provider: string | null;
    pct: number | null;
    message: string;
    acked_at: string | null;
    acked_by: string | null;
  };
  /** 账本行的计费说明（用量明细与 CSV 显示）。 */
  readonly billingNote: (r: UsageRow) => string;
  /** 按现行价目重算一行（只给“价目生效前”的行做只读估算；不写回账本）。 */
  readonly repriceNow: (r: UsageRow) => { value_micro: number | null; cost_micro: number | null; };
  readonly usageRowView: (r: UsageRow) => {
    billing_note: string;
    tenant_name: string;
    email: string | null;
    value_cny: number | null;
    cost_cny: number | null;
    est_value_cny: number | null;
    est_cost_cny: number | null;
    unpriced_est_value_cny: number | null;
    unpriced_est_cost_cny: number | null;
    v: 1;
    request_id: string;
    client_request_id: string | null;
    upstream_request_id: string | null;
    at: string;
    started_at: string | null;
    day: string;
    tid: string;
    aid: string | null;
    uid: string | null;
    sid: string | null;
    dev: string | null;
    alias: string | null;
    provider: string | null;
    upstream_model: string | null;
    stream: boolean;
    qa: boolean;
    anon?: string;
    purpose?: string;
    status: number | null;
    outcome: "ok" | "client_gone" | "upstream_error" | "timeout" | "blocked";
    usage: UsageTokens | null;
    usage_source: "upstream" | "drained" | "estimated" | "none";
    unit: "tokens" | "cny";
    charge: number;
    value_micro: number | null;
    cost_micro: number | null;
    price_version: number | null;
    latency_ms: number | null;
    attempts: {
      provider: string | null;
      status: number | null;
      error: string | null;
      ms: number | null;
    }[];
    finish_reason: string | null;
    lease_id: string | null;
    backfill?: true;
    partial?: true;
    partial_usage?: UsageTokens;
    retry_of?: string;
    price_basis?: "model" | "alias";
    price_key?: string;
    markup?: number | null;
    billed?: BilledRow;
    est_usage?: UsageTokens;
    est_value_micro?: number | null;
    est_cost_micro?: number | null;
    reconcile?: "pending";
    fees?: {
      calls: Partial<Record<string, number>>;
      sandbox_ms: number;
    };
    fee_cost_micro?: number;
    fee_value_micro?: number;
  };
  readonly usageQuery: (qs: URLSearchParams, limitMax: number) => { limit: number; cursor?: string; request_id?: string; outcome?: string; alias?: string; aid?: string; tid?: string; from: string; to: string; };
  readonly csv: (header: string[], rows: unknown[][]) => string;
  readonly planView: (p: PlanSpec) => {
    seat_quota_display: string;
    id: string;
    label: string;
    note: string | null;
    quota_unit: QuotaUnit;
    seat_quota: number;
    period: "month" | "week";
    burst: {
      hours: number;
      pct: number;
    } | null;
    seat_price_cny: number | null;
    boost_price_factor: number;
    device_limit: number;
    alert_thresholds: number[];
    enforce_seat_quota: boolean;
    models: string[] | null;
    origin: "config" | "ops" | "migrated" | "default";
    audience?: "personal" | "team" | "any";
  };
  /** 账号写操作的律所审计（律所可见流水：执行者 = 运营编号，目标 = 账号编号，不记邮箱）。 */
  readonly accountAudit: (a: AccountRecord, action: string, who: StaffWho) => void;
  readonly accountOf: (aid: string) => AccountRecord;
  readonly routeChangeView: (c: RouteChange) => {
    proposed_by_name: string | null;
    decided_by_name: string | null;
    before: {
      [k: string]: {} | null;
    } | null;
    after: {
      [k: string]: unknown;
    } | null;
    id: string;
    kind: "provider" | "model";
    op: "upsert" | "delete";
    target: string;
    label: string;
    what: string[];
    proposed_by: string;
    proposed_at: string;
    expires_at: string;
    status: "pending" | "applied" | "rejected" | "withdrawn" | "expired";
    decided_by: string | null;
    decided_at: string | null;
  };
  readonly submitRouteChange: (kind: RouteChange["kind"], op: RouteChange["op"], target: string, b: Record<string, unknown>, who: StaffWho) => unknown;
  readonly decideRouteChange: (id: string, act: "approve" | "reject" | "withdraw", who: StaffWho) => unknown;
  readonly opsSpecRegistration: (method: string, p: string, qs: URLSearchParams) => OpsSpec | null;
  readonly lastDaysBetween: (from: string, to: string) => string[];
  readonly staffAccessQuiet: (st: { aid: string; email: string; } | null, action: string, result: string, sid?: string | undefined, target?: string | null | undefined, source?: string | undefined) => void;
  /** 请求里的会话（成员或人员）。人员会话闲置 30 分钟：每分钟往后推一次。 */
  readonly anySession: (req: IncomingMessage) => { s: SessionRecord; a: AccountRecord | null; st: StaffRecord | null; };
  /** 平台人员登录：邮箱 + 密码正确即发会话，但没过第二因素的会话受限（V55 G0①：只能验证 / 绑定、看本人、退出）；不按来源 IP 限制（D-218）。 另有：按来源每分钟限流（authRoute）、10 次错 / 15 分钟锁 15 分钟、停用即拒、只许网页、访问审计写不进去即不发会话。 */
  readonly staffLogin: (res: ServerResponse, st: StaffRecord, b: Record<string, unknown>, src: string) => void;
  readonly opsRoute: (req: IncomingMessage, res: ServerResponse, method: string, path: string, p: string, raw: string) => Promise<void>;
  readonly sendCsv: (res: ServerResponse, c: CsvOut) => void;
  readonly authErr: (e: unknown) => never;
  /** 被拒的尝试（动态码输错等）也进本所操作记录，与其他被拒记录同一限速（不让人撑大流水）。 */
  readonly appendRejected: (a: AccountRecord, action: string, result: string) => void;
  readonly accountMark: (res: ServerResponse, a: AccountRecord, action: string) => WeakMap<ServerResponse<IncomingMessage>, { entry: Omit<AuditEntry, "result">; written: boolean; extra?: Omit<AuditEntry, "result">[]; }>;
  /** 客户端最低版本（契约 §2.5）：桌面客户端带的版本低于它 → 426；网页与没报版本的不拦。 */
  readonly minVersionGate: (client: unknown) => void;
  /** 平台人员的 /v1/auth/*（会话已核验）：本人、退出、改密码、吊销会话、复核（只要密码）。 */
  readonly staffAuthRoute: (res: ServerResponse, method: string, p: string, raw: string, s: SessionRecord, st: StaffRecord) => void;
  readonly authRoute: (req: IncomingMessage, res: ServerResponse, method: string, path: string, p: string, raw: string) => Promise<void>;
  /** 归属断言：这个账号是这个租户的成员，否则 404（不区分“不存在”与“别家的”）。新接口与 /v1/firm/* 一律经它取成员。 */
  readonly requireMemberOf: (t: TenantRecord, aid: string) => AccountRecord;
  /** 归属断言：这台电脑是这名成员的（同一租户），否则 404。 */
  readonly requireDeviceOf: (t: TenantRecord, x: AccountRecord, deviceId: string) => DeviceRecord;
  readonly inviteStatusOf: (r: TeamInviteRecord) => TeamInviteRecord["status"];
  readonly teamInviteView: (r: TeamInviteRecord) => { id: string; name: string; role: AccountRole; phone_hint: string | null; created_by: string; created_at: string; expires_at: string; status: "expired" | "open" | "revoked" | "accepted"; accepted_by: string | null; accepted_at: string | null; };
  /** 按码找团队邀请：码错、过期、已用、已撤销、租户不是团队或订阅已到期，统一 400 invite_invalid（不区分，防枚举）。 count = false：同一请求里第二次核对（注册时核过验证码再看一次），不再计入限流。 */
  readonly findTeamInvite: (src: string, raw: unknown, count?: boolean, phoneMasked?: string | null) => { t: TenantRecord; r: TeamInviteRecord; };
  /** 发一张团队邀请（团队管理员会话或运营代发）：码只此一次明文。 */
  readonly createTeamInvite: (t: TenantRecord, b: Record<string, unknown>, by: string) => {
    invite: {
      id: string;
      name: string;
      role: AccountRole;
      phone_hint: string | null;
      created_by: string;
      created_at: string;
      expires_at: string;
      status: "expired" | "open" | "revoked" | "accepted";
      accepted_by: string | null;
      accepted_at: string | null;
    };
    code: string;
  };
  /** 个人工作室就地升级为团队（契约 §3.1；同一 tid，不可逆）：kind → team、成员电脑策略 auto、改名；试用期内席位 = max(现席位, team_trial_seats ?? 3)；套餐不变。 事项、成果、电脑都不动。审计明细只记数字（审计流水的 detail 只收数字）：席位前后、是否改名。 */
  readonly upgradeTeam: (t: TenantRecord, nameRaw: unknown) => Record<string, number>;
  /** 收回席位（不吊销设备）；返回是否真的收回了一个。 */
  readonly releaseSeat: (t: TenantRecord, uid: string) => boolean;
  /** 第 74 批（QB-7）：“重置开通”的前提——运营恢复“律所根已登记、却没有任何管理员账号”的律所（负责人在登录页“使用开通码”开通、电脑上没有账号， 之后同码、新码都被“根已登记即拒创始码”挡住）。要求账号登录、要求开通码、律所根已登记、订阅没终止，且没有任何管理员账号（停用的也算）， 也没有曾为管理员的账号（第 74 批 SR3-P1-2：创始 / 自助注册的账号即使已被降级也算；最后一个管理员账号不能降级）。 返回不满足的原因（null = 可以重置）。“根已登记即拒创始码”本身不放宽：重置之前那条照旧拒；重置要复核、记审计，重置后的新码另由开通专员发。 */
  readonly activationResetProblem: (t: TenantRecord) => { code: string; message: string; } | null;
  /** 重置开通：撤下已登记的律所根，连同它签发的电脑（账号签发钥登记的电脑不靠律所根，保留）、律所公钥包、管理员签过的策略与连接器； 收回没有账号的成员的席位（席位编号记入 retired_seats，照旧按吊销下发）；作废还没用的开通码、成员邀请与待批准的入组申请。 之后这家律所回到“待开通”，由开通专员重发创始开通码，负责人在注册页填码注册。返回各项件数（进审计 detail，只有数字）。 */
  readonly resetActivation: (t: TenantRecord, by: string) => { devices: number; seats: number; codes: number; join_requests: number; };
  readonly assignSeat: (t: TenantRecord, x: AccountRecord) => SeatRecord;
  readonly lastAdmin: (t: TenantRecord, x: AccountRecord) => boolean;
  /** 第 74 批（SR3-P1-2）：这是本律所 / 团队里最后一个管理员**账号**（不论启用、停用、已移出）。降级（运营代办、团队侧）与按邀请回到团队改角色都不能让 管理员账号从有变成没有——“重置开通”的前提“没有任何管理员账号”因此只对从没有过管理员的律所成立（原来先停用、再降级即可绕过）。 */
  readonly lastAdminAccount: (t: TenantRecord, x: AccountRecord) => boolean;
  /** 降级前的管理员保护（有效管理员 + 管理员账号两道）；不拦返回 null。 */
  readonly demoteBlocked: (t: TenantRecord, x: AccountRecord, role: string) => CpError | null;
  /** 安全审查 P2-3：撤回这名成员发出、还没被接受的团队邀请（移出、退出、从管理员降级时）；返回撤回张数。 */
  readonly revokeInvitesBy: (t: TenantRecord, x: AccountRecord) => number;
  /** 第 74 批（D-316）：成员行与移出应答里的交接计数（没上报过为 null）。 */
  readonly handoverOf: (x: AccountRecord) => HandoverReport | null;
  /** 第 74 批（D-316）：移出前核对交接状态——上报过、计数 > 0 而请求没带 waive_handover: true → 409 handover_pending（带计数，不含任何事项信息）； 没上报过（旧客户端、长期离线）不拦。计数只是提示，不构成权限。 */
  readonly handoverGate: (x: AccountRecord, b: Record<string, unknown>) => { report: HandoverReport | null; waived: boolean; };
  /** 移出审计明细里的一项（审计明细至多 4 项）：放弃了交接记 handover_waived = 1；当时的两个计数另记一条 team.handover_waived。 */
  readonly handoverAudit: (ho: { report: HandoverReport | null; waived: boolean; }) => Record<string, number>;
  /** 放弃交接的那一条审计（只收数字：当时上报的两个计数）；没放弃为 null。 */
  readonly handoverWaivedEntry: (t: TenantRecord, actor: CpAuditActor, x: AccountRecord, ho: { report: HandoverReport | null; waived: boolean; }) => Omit<AuditEntry, "result"> | null;
  /** 第 74 批（D-329）：现在离开团队、云端为他开的个人工作室带不带试用——从没领过试用、且平台注册策略为开放。 */
  readonly exitStudioTrial: (a: AccountRecord) => boolean;
  /** 这个人除了 x 还有没有可用的工作空间（成员身份有效、租户还在）。 */
  readonly hasOtherWorkspace: (x: AccountRecord) => boolean;
  /** 个人工作室开出来的那条审计（记在新工作室自己的流水里，执行者是这个人在工作室的账号；不记原团队任何信息）。 */
  readonly exitStudioEntry: (y: AccountRecord) => Omit<AuditEntry, "result">;
  readonly removeMember: (t: TenantRecord, x: AccountRecord, reason: string) => { sessions_revoked: number; seat_released: number; invites_revoked: number; studio: AccountRecord | null; };
  /** 发重置短信给成员本人绑定的手机号（A3 R3：管理员拿不到明文）。dry-run 部署只记录、不回码。 */
  readonly sendResetSmsTo: (x: AccountRecord) => Promise<{ phone_masked: string; expires_in_s: number; dry_run?: true; delivery?: "unconfirmed"; }>;
  readonly aggOut: (x: Agg) => { tokens_in: number; tokens_cached: number; tokens_out: number; requests: number; value_cny: number | null; errors: number; };
  readonly modelLabel: (alias: string) => string;
  readonly daysOf: (url: URL) => number;
  readonly memberLabel: (t: TenantRecord, uid: string | null) => string;
  readonly firmRecordView: (t: TenantRecord, r: UsageRow) => {
    at: string;
    request_id: string;
    member: string;
    aid: string | null;
    alias: string | null;
    label: string | null;
    tokens_in: number;
    tokens_cached: number;
    tokens_out: number;
    value_cny: number | null;
    usage_source: "none" | "upstream" | "drained" | "estimated";
    outcome: "ok" | "client_gone" | "upstream_error" | "timeout" | "blocked";
    partial: boolean;
    note: string;
  };
  /** 这个人在他是管理员的每个团队里，另外还有没有有效的管理员（全部团队都有才算有）。 */
  readonly otherAdmins: (a: AccountRecord) => AccountRecord[];
  readonly noteMfa: (a: AccountRecord, title: string, text: string) => void;
  readonly resetMemberMfa: (a: AccountRecord, by: string) => number;
  /** V55：改人、确认风控与删除、离职停用——本次登录 10 分钟内重新确认过身份才行。 */
  readonly requireFreshReauth: (s: SessionRecord) => void;
  readonly sendFile: (res: ServerResponse, type: string, filename: string, body: Buffer) => void;
  /** 导出与读敏感记录也要留痕：先记审计并写盘，再发文件。 */
  readonly auditThenPersist: (res: ServerResponse) => void;
  readonly riskView: (t: TenantRecord) => {
    risk: {
      name: string;
      appointed_by_name: string;
      confirmed_by_name: string;
      uid: string;
      appointed_by: string;
      confirmed_by: string;
      at: string;
    }[];
    proposals: {
      name: string;
      proposed_by_name: string;
      decided_by_name: string | null;
      id: string;
      action: "appoint" | "remove";
      uid: string;
      proposed_by: string;
      proposed_at: string;
      expires_at: string;
      status: "pending" | "confirmed" | "rejected" | "withdrawn" | "expired";
      decided_by: string | null;
      decided_at: string | null;
    }[];
  };
  readonly relayOpView: (t: TenantRecord, x: RelayOpRequest) => {
    requested_by_name: string;
    decided_by_name: string | null;
    id: string;
    what: RelayOpWhat;
    matter_id: string;
    status: MatterConfirmation["status"];
    requested_by: string;
    requested_at: string;
    decided_by: string | null;
    decided_at: string | null;
    expires_at: string;
    used: Partial<Record<RelayOp, {
      op_id: string;
      at: string;
      operator: string;
    }>>;
  };
  /** V55 第 8 项：一份待确认的放宽；mine / can_decide 给界面决定显示哪几个按钮，真正的判断在 governance.ts。 */
  readonly changeView: (t: TenantRecord, x: FirmChange, me: string) => {
    text: string;
    requested_by_name: string;
    decided_by_name: string | null;
    mine: boolean;
    can_decide: boolean;
    id: string;
    kind: FirmChangeKind;
    switch?: FirmSwitchKey;
    anon?: string;
    uid?: string;
    must?: boolean;
    licensed?: {
      by: string;
      at: string;
    };
    status: MatterConfirmation["status"];
    requested_by: string;
    requested_at: string;
    decided_by: string | null;
    decided_at: string | null;
    expires_at: string;
  };
  readonly transferView: (t: TenantRecord, x: QuotaTransfer) => { id: string; from_name: string; to_name: string; pct: number; at: string; by_name: string; revoked_at: string | null; revoked_by_name: string | null; };
  /** 匿名事项编号：与律所电脑同一口径（HMAC-SHA256(租户盐, 租户‖事项) 截 22 字符）。 */
  readonly anonMatterOf: (t: TenantRecord, matterId: string) => string;
  /** 操作记录里“谁”：导出与页面同一写法。 */
  readonly auditWho: (t: TenantRecord, r: CpAuditRecord) => string;
  /** 操作记录里的“对象”：成员、电脑写名字，事项写编号后几位，其余原样。 */
  readonly auditTarget: (t: TenantRecord, r: CpAuditRecord) => string | null;
  /** 操作记录页的分类（按动作前缀）。 */
  readonly AUDIT_GROUPS: Record<string, string[]>;
  /** 团队月度用量摘要：按成员与匿名事项编号。编号对应本所哪个事项，云端不知道，只能在律所电脑上换算。 */
  readonly usageByMatter: (t: TenantRecord, month: string) => { name: string; share: number; uid: string | null; anon_matter: string | null; kind: "matter" | "qa" | "office" | "research" | "other"; requests: number; tokens_in: number; tokens_out: number; }[];
  readonly USAGE_KIND_TEXT: { readonly matter: "事项任务"; readonly qa: "问答"; readonly office: "通用办公"; readonly research: "专业数据库"; readonly other: "没有事项编号的任务"; };
  /** 这台电脑的客户端认不认得成员链（没报版本的按不认得）。 */
  readonly chainCapable: (d: DeviceRecord) => boolean;
  /** V55：控制台的本所治理接口（契约 §12）。返回 true = 已应答。 */
  readonly governanceFirmRoute: (_req: IncomingMessage, res: ServerResponse, method: string, p: string, url: URL, raw: string, t: TenantRecord, s: SessionRecord, a: AccountRecord) => Promise<boolean>;
  readonly memberRoute: (req: IncomingMessage, res: ServerResponse, method: string, _path: string, p: string, url: URL, raw: string) => Promise<void>;
  /** 设置码用过（本人设好密码）即删引导文件。 */
  readonly consumeBootstrapFile: (email: string) => void;
  readonly cpMetrics: () => { quota: { [x: string]: number; }; client_versions: Record<string, number>; directory_conflicts: number; };
}

/**
 * 其余控制面文档（v9 第 02 篇 §7.1 #2 许可、#3 设备与公钥目录与吊销、#5 事项匿名摘要；§10 凭据表；第 04 篇 §5.2 网关二次检查）。
 * 这些都是收紧类或运营类内容：控制面签名（信封）即可；成员公钥另须律所根签发的设备证书（本机按固定的根公钥核验）。
 */
import { createHash } from "node:crypto";
import { canonicalJson, type DeviceCertificate } from "@zr-legal/keys";
import type { ConfirmedMatterAction } from "./governance.ts";

// ─── 许可（端侧离线验签 30 天，过期进入退出模式） ───

export interface LicenseBody {
  tid: string;
  /** 团队版 / 律所版（管理员签名门限 1 / 2，第 02 篇 §9.11）。 */
  edition: "team" | "firm";
  seats: number;
  issued_at: string;
  expires_at: string;
}

export const LICENSE_MAX_TTL_MS = 30 * 24 * 3600 * 1000;

export function adminThresholdForEdition(edition: LicenseBody["edition"]): number {
  return edition === "firm" ? 2 : 1;
}

export function validateLicense(x: unknown, tid: string): { ok: true; value: LicenseBody } | { ok: false; reason: string } {
  const b = x as Partial<LicenseBody> | null;
  if (!b || typeof b !== "object") return { ok: false, reason: "license_malformed" };
  if (b.tid !== tid) return { ok: false, reason: "license_tenant_mismatch" };
  if (b.edition !== "team" && b.edition !== "firm") return { ok: false, reason: "license_edition_invalid" };
  if (typeof b.seats !== "number" || !Number.isSafeInteger(b.seats) || b.seats < 1) return { ok: false, reason: "license_seats_invalid" };
  const iat = typeof b.issued_at === "string" ? Date.parse(b.issued_at) : NaN;
  const exp = typeof b.expires_at === "string" ? Date.parse(b.expires_at) : NaN;
  if (!Number.isFinite(iat) || !Number.isFinite(exp) || exp <= iat) return { ok: false, reason: "license_times_invalid" };
  if (exp - iat > LICENSE_MAX_TTL_MS) return { ok: false, reason: "license_ttl_too_long" };
  return { ok: true, value: { tid, edition: b.edition, seats: b.seats, issued_at: b.issued_at!, expires_at: b.expires_at! } };
}

// ─── 租户盐（匿名事项编号：同一律所各设备对同一事项给出同一编号；网关只见编号） ───

export interface TenantSaltBody {
  tid: string;
  purpose: "anon_matter";
  salt_b64: string;
  issued_at: string;
}

// ─── 设备与公钥目录（含吊销） ───

export interface DirectoryBody {
  tid: string;
  /** 目录版本（单调；回放旧目录不能撤销吊销）。 */
  version: number;
  issued_at: string;
  /** 有效期（第 02 篇 §9.11“策略与公钥目录版本单调、带有效期”）：≤ 30 天；过期的目录拒收，已接受的过期后界面提示吊销信息可能不完整。 */
  expires_at: string;
  /** 设备证书（律所根签发；控制面只是转交，不能改动——本机按固定的根公钥逐一核验）。 */
  devices: DeviceCertificate[];
  revoked_devices: { device_id: string; revoked_at: string }[];
  revoked_seats: string[];
  /**
   * 第 74 批（v1.9.0，D-313）：离开团队的成员（团队名单状态不是 active：被移出 / 本人退出 / 停用；与 GET /v1/team/roster 同一口径）。
   * 重新启用即撤出（不粘滞）；名单有变化时目录版本 +1。只用于收紧（不再给他包新纪元、不选他做处置者），以及在册负责人移出已离开的负责人、
   * 接手已离开成员的同步管理的依据。旧客户端（0.12.0 及以前）不认识这个字段、照常接受目录（目录摘要只算 version / devices / revoked_*）。
   */
  departed_members?: DepartedMember[];
}

export const DIRECTORY_MAX_TTL_MS = 30 * 24 * 3600 * 1000;

/**
 * 目录摘要（V55 第 8 项：同步段头带目录版本与摘要，同所的电脑彼此比对）。只取决定“密钥包给谁”的内容：每台电脑的归属、角色、两把公钥、
 * 签发方与吊销名单；不含签发与到期时刻（同一版本每次签发都变）。同一版本在任何一台电脑上算出来都该一样——不一样，说明有人收到了另一份目录。
 */
export function directoryDigest(b: Pick<DirectoryBody, "tid" | "version" | "devices" | "revoked_devices">): string {
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const devices = b.devices.map((d) => [d.deviceId, d.memberId, d.role, d.signPublicKeyPem.trim(), d.encPublicKeyPem.trim(), d.issuer ?? "firm_root"]).sort((x, y) => cmp(x.join("\u0000"), y.join("\u0000")));
  const revoked = [...new Set(b.revoked_devices.map((r) => r.device_id))].sort(cmp);
  return createHash("sha256").update(`kwl-directory-digest/1\n${canonicalJson({ tid: b.tid, version: b.version, devices, revoked })}`).digest("hex");
}
/** 同步段登记时带的目录版本与摘要。 */
export interface DirectoryStamp {
  version: number;
  digest: string;
}
export const isDirectoryStamp = (x: unknown): x is DirectoryStamp =>
  !!x && typeof x === "object" && Object.keys(x).every((k) => k === "version" || k === "digest") && Number.isSafeInteger((x as DirectoryStamp).version) && (x as DirectoryStamp).version >= 0 && typeof (x as DirectoryStamp).digest === "string" && /^[0-9a-f]{64}$/.test((x as DirectoryStamp).digest);

// ─── 第 74 批（D-313）：离开团队的成员 ───

export const DEPARTED_REASONS = ["removed", "left", "disabled"] as const;
export type DepartedReason = (typeof DEPARTED_REASONS)[number];

/**
 * 离开团队的一位成员。uid = 成员编号（设备证书的 memberId、中继凭据的 uid、成员链里的 user）：`usr_<租户编号去掉 ten_>_<member_slug>`，
 * 与控制面 uidOfAccount、内核 rosterUserId 同式。at = 控制面第一次看到他离开的时刻；reason：removed 被团队移出 / left 本人退出 / disabled 停用（团队或平台）。
 */
export interface DepartedMember {
  uid: string;
  at: string;
  reason: DepartedReason;
}

const DEPARTED_UID_RE = /^usr_[A-Za-z0-9_-]{1,200}$/;
/** 一份目录里至多收这么多条（团队席位远到不了；超出的不收）。 */
export const DEPARTED_MAX = 20_000;

/** 目录里的离开名单（纯函数）：不是数组 = 空；逐条核格式，不合格的丢掉；同一成员只取第一条。 */
export function departedMembersOf(x: unknown): DepartedMember[] {
  if (!Array.isArray(x)) return [];
  const out: DepartedMember[] = [];
  const seen = new Set<string>();
  for (const r of x.slice(0, DEPARTED_MAX)) {
    const e = r as Partial<DepartedMember> | null;
    if (!e || typeof e !== "object" || typeof e.uid !== "string" || !DEPARTED_UID_RE.test(e.uid) || seen.has(e.uid)) continue;
    if (!(DEPARTED_REASONS as readonly unknown[]).includes(e.reason) || typeof e.at !== "string" || !Number.isFinite(Date.parse(e.at))) continue;
    seen.add(e.uid);
    out.push({ uid: e.uid, at: e.at, reason: e.reason as DepartedReason });
  }
  return out;
}

/**
 * 安全码（第 02 篇 §9.11：成员设备公钥变更须核对安全码后才重新包裹）：签名与加密公钥的 SHA-256 → 6 组 5 位数字，
 * 双方在可信渠道（当面、电话）各自读出比对。
 */
export function safetyCode(k: Pick<DeviceCertificate, "signPublicKeyPem" | "encPublicKeyPem">): string {
  const h = createHash("sha256").update(canonicalJson({ s: k.signPublicKeyPem.trim(), e: k.encPublicKeyPem.trim() })).digest();
  const groups: string[] = [];
  for (let i = 0; i < 6; i++) groups.push(String(h.readUIntBE(i * 5, 5) % 100000).padStart(5, "0"));
  return groups.join(" ");
}

// ─── 事项匿名摘要（本地事项：端生成、经控制面同步到网关，供二次检查——第 02 篇 §7.1 #5、第 04 篇 §5.2） ───

export const SUMMARY_LEVELS = ["L0", "L1", "L2", "L3a", "L3b", "L4"] as const;
export const SUMMARY_ENDPOINTS = ["standard", "byok", "private", "mock", "none"] as const;

export interface AnonMatterSummary {
  /** 匿名事项编号（HMAC(租户盐, 租户‖事项) 截断；不含事项名称与任何内容）。 */
  anon: string;
  level: (typeof SUMMARY_LEVELS)[number];
  endpoint: (typeof SUMMARY_ENDPOINTS)[number];
  basis_complete: boolean;
  /** 事项策略版本（控制面只收更高的版本；同版本按更严合并——复核 S6-A07：信息落后的设备不能把摘要改回较宽）。 */
  version: number;
  updated_at: string;
}

const LEVEL_ORDER: Readonly<Record<string, number>> = { L0: 0, L1: 1, L2: 2, L3a: 3, L3b: 4, L4: 5 };

/** 同一事项、同一策略版本的两份摘要按更严合并（级别取高、非标准端点优先、依据须两份都齐备）。 */
export function stricterSummary(a: AnonMatterSummary, b: AnonMatterSummary): AnonMatterSummary {
  return {
    anon: a.anon,
    level: (LEVEL_ORDER[a.level]! >= LEVEL_ORDER[b.level]! ? a.level : b.level) as AnonMatterSummary["level"],
    endpoint: a.endpoint !== "standard" ? a.endpoint : b.endpoint,
    basis_complete: a.basis_complete && b.basis_complete,
    version: a.version,
    updated_at: a.updated_at > b.updated_at ? a.updated_at : b.updated_at,
  };
}

export function validateSummary(x: unknown): { ok: true; value: AnonMatterSummary } | { ok: false; reason: string } {
  const s = x as Partial<AnonMatterSummary> | null;
  if (!s || typeof s !== "object") return { ok: false, reason: "summary_malformed" };
  for (const k of Object.keys(s)) if (!["anon", "level", "endpoint", "basis_complete", "version", "updated_at"].includes(k)) return { ok: false, reason: `summary_unknown_field:${k}` };
  if (typeof s.version !== "number" || !Number.isSafeInteger(s.version) || s.version < 0) return { ok: false, reason: "summary_version_invalid" };
  if (typeof s.anon !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(s.anon)) return { ok: false, reason: "summary_anon_invalid" };
  if (!(SUMMARY_LEVELS as readonly unknown[]).includes(s.level)) return { ok: false, reason: "summary_level_invalid" };
  if (!(SUMMARY_ENDPOINTS as readonly unknown[]).includes(s.endpoint)) return { ok: false, reason: "summary_endpoint_invalid" };
  if (typeof s.basis_complete !== "boolean") return { ok: false, reason: "summary_basis_invalid" };
  if (typeof s.updated_at !== "string" || !Number.isFinite(Date.parse(s.updated_at))) return { ok: false, reason: "summary_time_invalid" };
  return { ok: true, value: { anon: s.anon, level: s.level as AnonMatterSummary["level"], endpoint: s.endpoint as AnonMatterSummary["endpoint"], basis_complete: s.basis_complete, version: s.version, updated_at: s.updated_at } };
}

// ─── 网关订阅（控制面 → 法律模型网关、检索服务：吊销集、事项匿名摘要、律所策略中网关执行的项） ───

export interface GatewayFeedBody {
  version: number;
  issued_at: string;
  /** 已吊销的设备（按租户区分：设备编号由各律所根自行写入证书，不同律所可能相同——复核 S6-A08）。 */
  revoked_devices: { tid: string; device_id: string }[];
  revoked_seats: string[];
  matters: (AnonMatterSummary & { tid: string })[];
  /**
   * support_upload：律所是否允许上传诊断包（第 9 批 S13；支持服务按它二次核对，旧网关忽略）；
   * share_relay：律所是否允许团队事项经共享中继同步（第 11 批 S11；中继服务按它二次核对）。
   */
  policies: { tid: string; l3a_standard_model: "deny" | "allow"; support_upload?: "deny" | "allow"; share_relay?: "deny" | "allow" }[];
  /**
   * 暂停的设备（第 44 批账号闸）：要求账号登录的律所里，没有有效会话（退出登录、会话过期）或账号已停用的设备。
   * 不是吊销：重新登录即移出；网关对其席位令牌回 401 seat_session_inactive。旧网关忽略。
   */
  suspended_devices?: { tid: string; device_id: string }[];
  /** 同一设备编号换证后的凭据签发时间下限，Unix 秒，按租户和设备区分。 */
  device_credential_cutoffs?: { tid: string; device_id: string; min_iat: number }[];
  /**
   * 第 74 批（v1.9.0，D-313/D-315）：离开团队的成员（与签名设备目录同一份，只给租户与成员编号，不给原因与时刻）。
   * 中继据此在“控制成员已离开”时开放接手（放宽类判定：订阅须新鲜）。每份订阅整体替换（重新启用即撤出）。旧服务忽略。
   */
  departed_members?: { tid: string; uid: string }[];
  /**
   * V55（G0⑨、C4、S1、G1a）：以下几项旧服务忽略；新服务遇到旧控制面（没有这几项）时按各自的过渡规则处理。
   * team_tenants：团队空间（删除事项须第二人确认）；firm_roots：团队的律所根公钥（中继验成员链）；
   * devices：本所设备目录里每台电脑的成员、签名公钥与吊销时刻（含已吊销的与换钥前的旧公钥，old = true）——中继核成员链作者、网关核用途标签；
   * matter_confirmations：已确认、没过期的删除确认；ai_blocked_matters：标了“不使用 AI”的匿名事项；
   * member_chain_required：要求成员链齐备才收写入的团队。
   */
  team_tenants?: string[];
  firm_roots?: { tid: string; pem: string }[];
  devices?: FeedDevice[];
  matter_confirmations?: ({ tid: string } & ConfirmedMatterAction)[];
  ai_blocked_matters?: { tid: string; anon: string }[];
  member_chain_required?: string[];
  /**
   * 设了隔离的团队事项（V55 04 §6.5）：只有 allowed 里的成员能在中继上读写。旧服务忽略；收紧类，订阅不新鲜照拦。
   * released_by：已确认撤销的提出人；中继上有成员链、而他从没当过负责人的，撤销不算数。
   */
  isolated_matters?: { tid: string; matter_id: string; allowed: string[]; released_by: string | null }[];
}

export interface FeedDevice {
  tid: string;
  device_id: string;
  uid: string;
  sign_pub: string;
  issuer: "firm_root" | "account_ca";
  revoked_at?: string | null;
  /** 换钥之前用过的公钥：只用来核它当时签的历史，不再是这台电脑现在的钥。 */
  old?: true;
  /** 换钥的时刻（有 old 才有）。 */
  old_at?: string;
}

/** 网关与检索服务对控制面订阅的只读视图（订阅器在云端服务一侧实现：services/control-plane 的 GatewayFeedSubscriber）。 */
export interface GatewayFeedView {
  /** 是否取得过订阅。 */
  ready(): boolean;
  revokedDevice(tid: string, deviceId: string): boolean;
  revokedSeat(seatId: string): boolean;
  matter(tid: string, anon: string): AnonMatterSummary | null;
  l3aStandardAllowed(tid: string): boolean;
  /** 律所是否允许上传诊断包（第 9 批 S13；没有实现 = 不允许）。 */
  supportUploadAllowed?(tid: string): boolean;
  /** 律所是否允许团队事项经共享中继同步（第 11 批 S11；没有实现 = 不允许）。 */
  shareRelayAllowed?(tid: string): boolean;
  /** 设备是否因账号会话无效而暂停（第 44 批；没有实现 = 不暂停）。 */
  suspendedDevice?(tid: string, deviceId: string): boolean;
  /** 凭据是否早于已知的设备换证时间；该拒绝信息在订阅过旧时继续生效。 */
  staleDeviceCredential?(tid: string, deviceId: string, issuedAt: number): boolean;
  /**
   * 第 74 批（D-315）：这位成员已离开团队（订阅里的离开名单；没有实现 = 不算离开）。用于放宽（中继开放接手控制）：
   * 订阅不新鲜（超过 maxStaleMs 没成功取到）时一律返回 false。
   */
  departedMember?(tid: string, uid: string): boolean;
  /** V55：订阅里有没有给出团队清单（旧控制面没有 = false：中继按“分不清是不是团队”处理）。 */
  governanceKnown?(): boolean;
  teamTenant?(tid: string): boolean;
  firmRoot?(tid: string): string | null;
  /** 目录里这台电脑现在的公钥（吊销的也给，带吊销时刻）；没有 = null。 */
  feedDevice?(tid: string, deviceId: string): FeedDevice | null;
  /** 这台设备、这名成员、这把签名公钥是否进过目录（含已吊销与换钥前的）。 */
  deviceListed?(tid: string, deviceId: string, uid: string, signPub: string): boolean;
  /** 这把公钥换下来的时刻；现行的、查不到的 = null。 */
  keyRetiredAt?(tid: string, deviceId: string, uid: string, signPub: string): string | null;
  /** 已确认、没过期的删除确认（放行类：订阅不新鲜即 null）。 */
  deleteConfirmation?(tid: string, matterId: string, now: number): ConfirmedMatterAction | null;
  /** 标了“不使用 AI”（收紧类：订阅不新鲜照拦）。 */
  aiBlockedMatter?(tid: string, anon: string): boolean;
  memberChainRequired?(tid: string): boolean;
  /** 设了隔离的团队事项（收紧类：订阅不新鲜照拦）；没设过 = null。 */
  isolatedMatter?(tid: string, matterId: string): { allowed: ReadonlySet<string>; released_by: string | null } | null;
  /** 第 74 批：订阅此刻是否新鲜（最近一次成功取得在 maxStaleMs 之内；没有实现 = 不新鲜）。 */
  fresh?(): boolean;
  /** 按需刷新（单飞、限频）：遇到未知事项或级别不符时调用一次。 */
  refresh(): Promise<void>;
}

// ─── 本机被吊销的通知（复核 S6-A02、S6-B01：控制面对已吊销设备的请求返回这份签名通知，设备据此进入退出模式） ───

export interface DeviceRevocationNotice {
  tid: string;
  device_id: string;
  revoked_at: string;
}

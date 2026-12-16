/**
 * 我方自有账号（第 44 批，主文 §2）：邮箱 + 密码、会话、设备上限、个人上限。
 *
 * - 云端是身份、权限、额度的唯一可信来源；账号与律所成员一一对应（tid + 成员标识），设备证书仍由律所根签发。
 * - 密码 scrypt（N=2^15, r=8, p=1, 64 字节），每账号 16 字节盐；比对恒定时间；登录失败不区分“邮箱不存在 / 密码错”。
 * - 会话令牌 `kws1.<sid>.<secret>` 只在登录/注册应答里出现一次；服务端只存 SHA-256。桌面会话空闲 30 天、绝对 180 天；网页 12 小时 / 7 天。
 * - 一次性码（运营发的“设置密码码 / 重置码”、邮件验证码）只存 HMAC，过期或用过即作废。
 */
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { PendingFactor, SecondFactor } from "./totp.ts";

export type AccountRole = "admin" | "partner" | "lawyer" | "assistant";

export interface PasswordHash {
  alg: "scrypt";
  n: number;
  r: number;
  p: number;
  salt: string;
  hash: string;
}

/** 第 75 批：账号级上手五步的键（与律师端 lib/onboarding.ts 同序）。 */
export const GUIDE_STEP_KEYS = ["matter", "material", "method", "task", "deliver"] as const;
export type GuideStepKey = (typeof GUIDE_STEP_KEYS)[number];

export interface AccountRecord {
  aid: string;
  /** 第 72 批（D-305）：关联账号（person 有值）为 null——邮箱、手机号、密码只在主账号上。 */
  email: string | null;
  name: string;
  status: "active" | "disabled";
  disabled_reason: string | null;
  tid: string;
  member_slug: string;
  role: AccountRole;
  /** null = 尚未设密码（运营代建、等本人用设置码设密码）。 */
  pw: PasswordHash | null;
  pw_changed_at: string | null;
  created_at: string;
  /** 第 74 批（D-317）：team_exit = 离开团队时没有别的可用工作空间，控制面为他开的个人工作室（关联账号，person 指向主账号）。 */
  created_via: "self" | "founder_code" | "invite_code" | "ops" | "team_invite" | "team_exit";
  last_login_at: string | null;
  failed: { count: number; first_at: string | null; locked_until: string | null };
  device_limit: number | null;
  quota_limit: number | null;
  /**
   * 第 62 批：验证过的手机号（与账号一对一）。存储也打码：mac = HMAC（查找与唯一性）、masked = 138****8000（视图）、
   * sealed = AES-256-GCM 密文（密钥由胡椒派生；视图与日志都不解开）。之前的账号没有（照常用邮箱登录）。
   */
  phone?: AccountPhone | null;
  /** 第 62 批：凭哪个注册邀请码注册（inv_…；运营的使用记录据此关联）。 */
  invite_id?: string | null;
  /**
   * 第 66 批（V40）：最近的登录与新电脑自动登记（至多 20 条，新的在前）。只记时刻、客户端平台与版本、设备编号与粗粒度网段
   * （IPv4 前两段、IPv6 前两组；不存完整 IP、不做地理定位）——“登录过的电脑”与“新电脑登录”提醒、短时多地判断用。
   */
  logins?: LoginRecord[];
  /**
   * 第 72 批（D-305，契约 §1）：关联账号——这个人在另一工作空间的成员身份，指向其主账号的 aid；主账号没有这个字段。
   * 关联账号 email / pw / phone 一律为 null，登录凭证与手机号一律取主账号的（phoneOfPerson）。
   */
  person?: string;
  /** 第 72 批（A3 R2）：谁停用的——平台停用的，团队侧不能启用。 */
  disabled_by?: "platform" | "team" | null;
  /** 第 72 批（设计评分 C12）：停用的方式——disabled 停用（可启用）/ removed 被团队移出 / left 本人退出团队；启用时清掉 */
  disabled_kind?: "disabled" | "removed" | "left" | null;
  /**
   * 第 72 批（契约 §4）：账号级上手状态（只存时间；挂在主账号上，代表这个人）。
   * 第 75 批（复评 P1-4）：五步各自第一次完成的时刻（steps，键为 matter / material / method / task / deliver）与看过界面导览的时刻——
   * 换电脑、重装后按账号算进度、不再重弹导览；只有步骤名与时间，没有事项、文件或内容。
   */
  onboarding?: { completed_at?: string; dismissed_at?: string; steps?: Partial<Record<GuideStepKey, string>>; tour_seen_at?: string };
  /** 第 72 批（契约 §2.1）：主账号上记最近使用的工作空间（账号 aid）；登录缺省进这个。 */
  last_workspace?: string;
  /**
   * 第 74 批（D-316）：这个成员身份最近一次由本人电脑上报的交接计数——只有两个数（唯一负责人的进行中团队共享事项数、管同步的事项数）与时刻，
   * 不含标题、编号、成员。管理员移出前据此提示、计数 > 0 时要勾选“放弃交接”。1.8.0 回滚（只回代码）读回时原样带着、不使用。
   */
  handover?: HandoverReport | null;
  /**
   * 第 74 批（v1.9.0，D-329，SR-P0-1）：试用按人只给一次——只记在主账号（人）上：领到试用的时刻（自助注册、凭平台注册邀请码注册、离所工作室带试用时记下）；
   * null = 已核对、没领过（凭团队邀请 / 开通码 / 成员邀请码注册、运营代建）。缺省（1.9.0 之前、或只回滚代码到 1.8.0 期间建的账号）：
   * 读回时按“这个人名下的租户”回填一次（server.ts trialEvidenceOf）。1.8.0 只回滚代码时随账号原样读回、写回、不使用。
   */
  trial_granted_at?: string | null;
  /**
   * 第 75 批（V49，A3 §3.5）：里程碑——只存控制面别处推不出来的那一项：这个成员身份第一次在电脑上登录 / 新电脑自动登记的时刻
   * （logins 只留 20 条，会被挤掉）。首次有效使用、首次任务完成、首次成果交付都由活跃索引与事件流水算（activity.ts），不进快照。
   * 只写一次；1.9.x 回滚（只回代码）时随账号原样读回、写回、不使用（同第 74 批 handover 的兼容方式）。
   */
  milestones?: { desktop_first_at?: string };
  /**
   * V55 G0①：两步验证——挂在主账号（人）上；团队管理员登录网页控制台时要。密钥加密落库、恢复码只存 HMAC（totp.ts）。
   * 旧版本只回滚代码时原样读回、写回、不使用。
   */
  second_factor?: SecondFactor | null;
  second_factor_pending?: PendingFactor | null;
  /** V55 恢复第 8 项：新电脑登录要在已登录的电脑上点“是我”（个人工作室，缺省没有这个字段 = 关）。 */
  new_device_confirm?: { on_at: string };
  /** 正在等本人确认的新电脑（只存公钥摘要、登录确认码、平台与时刻；10 分钟作废）。 */
  new_device_requests?: NewDeviceRequest[];
}

export interface NewDeviceRequest {
  id: string;
  key_sha: string;
  code: string;
  device_id: string;
  platform: string | null;
  net: string;
  at: string;
  state: "pending" | "allowed" | "denied";
}

/** 第 74 批（D-316）：交接计数（POST /v1/me/offboarding）。 */
export interface HandoverReport {
  sole_owner_matters: number;
  controller_matters: number;
  reported_at: string;
}

export interface LoginRecord {
  at: string;
  kind: "login" | "enroll";
  device_id: string | null;
  platform: string | null;
  version: string | null;
  net: string;
}

/** 粗粒度网段（第 66 批）：IPv4 → a.b.x.x；IPv6 → 前两组 + ::/32；回环与未知原样归类。 */
export function coarseNet(addr: string | null | undefined): string {
  const a = String(addr ?? "").replace(/^::ffff:/i, "");
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(a);
  if (v4) return `${v4[1]}.${v4[2]}.x.x`;
  if (a === "::1") return "本机";
  if (/^[0-9a-f:]+$/i.test(a) && a.includes(":")) return `${a.split(":").slice(0, 2).join(":")}::/32`;
  return "未知";
}

export interface AccountPhone {
  mac: string;
  masked: string;
  sealed: string;
  verified_at: string;
}

export interface SessionRecord {
  sid: string;
  aid: string;
  secret_hash: string;
  kind: "desktop" | "web";
  device_id: string | null;
  created_at: string;
  last_seen_at: string;
  idle_expires_at: string;
  abs_expires_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
  client: { version: string | null; platform: string | null };
  /** 最近一次复核（重新输入密码）的有效期：危险操作要求在此之前。 */
  reauth_until?: string | null;
  /**
   * 第 68 批（V42，D-295；安全复核 C-2）：新电脑登录时电脑数已满，这次会话可免密移除本账号电脑的次数（一次性票据，只在答复 device_limit 时发 1 张）。
   */
  limit_unbind?: number;
  /** 仅本人直接通过短信登录可恢复云端设备凭据。已完成的恢复式请求可重取同一张证书。 */
  device_recovery?: { device_id: string; cert_id: string } | null;
  /** 同一新建会话仅能完成一次换钥。 */
  device_reverified?: true;
  /** V55 G0①：这次网页登录过了第二因素的时刻；没过的受限（只能验证 / 绑定、退出）。 */
  mfa_at?: string | null;
  /** 这次登录里动态码已经错了几次（满 5 次这次登录作废）。 */
  mfa_tries?: number;
}

/** 一次性码（设置密码 / 重置密码 / 邮件验证码）：只存 HMAC。 */
export interface OneTimeCode {
  id: string;
  /** 成员账号 acc_… 或平台人员 stf_…（同一张码表）。 */
  aid: string;
  purpose: "setup" | "reset" | "email_reset";
  mac: string;
  created_at: string;
  expires_at: string;
  attempts: number;
  used_at: string | null;
  by: string | null;
}

export class AuthError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown> | undefined;
  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const SESSION_IDLE_MS = { desktop: 30 * 24 * 3600_000, web: 12 * 3600_000 } as const;
export const SESSION_ABS_MS = { desktop: 180 * 24 * 3600_000, web: 7 * 24 * 3600_000 } as const;
export const LOCK_AFTER_FAILURES = 10;
export const LOCK_WINDOW_MS = 15 * 60_000;
export const LOCK_MS = 15 * 60_000;
export const MAX_DEVICES_PER_ACCOUNT = 9;
/**
 * 第 66 批（V40，D-292）设的防滥用硬上限；第 68 批（V42，D-295）起个人账号与多人律所一样按云端配置的电脑数上限（满了拒绝登记、可就地移除一台），
 * 这个值只作配置值的封顶，不再自动吊销最久未用的一台；
 * 编号不复用，个人账号的编号到 _D999 为止。
 */
export const PERSONAL_DEVICE_HARD_CAP = 20;
export const PERSONAL_DEVICE_NUMBER_MAX = 999;

const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+$/;
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 } as const;
/** 常见弱口令（小写比较；只拦最常见的，规则另外要求字母 + 数字 + 10 位）。 */
const WEAK = new Set(["password123", "password1234", "qwerty123456", "1234567890a", "a1234567890", "abc1234567", "abcd123456", "admin123456", "zhangsan123", "woaini1314", "iloveyou123", "qwertyuiop1", "1qaz2wsx3edc", "passw0rd123", "kimiwork123"]);

export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
}

/** 密码问题清单（空 = 合格）。 */
export function passwordProblems(pw: unknown, email?: string | null): string[] {
  if (typeof pw !== "string") return ["请输入密码"];
  const out: string[] = [];
  if (pw.length < 10) out.push("至少 10 位");
  if (pw.length > 128) out.push("不超过 128 位");
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) out.push("同时包含字母和数字");
  const local = email ? email.split("@")[0]! : "";
  if (local.length >= 3 && pw.toLowerCase().includes(local)) out.push("不要包含邮箱前缀");
  if (WEAK.has(pw.toLowerCase())) out.push("太常见，换一个");
  if (/^(.)\1+$/.test(pw)) out.push("不要用同一个字符重复");
  return out;
}

export function hashPassword(pw: string): PasswordHash {
  const salt = randomBytes(16);
  const hash = scryptSync(pw.normalize("NFKC"), salt, 64, SCRYPT);
  return { alg: "scrypt", n: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString("base64url"), hash: hash.toString("base64url") };
}

/** 没有密码哈希时也算一次（恒定时间：不让响应时间泄露“邮箱是否存在”）。 */
const DUMMY = hashPassword("dummy-password-for-timing-0");

export function verifyPassword(pw: unknown, h: PasswordHash | null): boolean {
  const target = h ?? DUMMY;
  const got = scryptSync(String(typeof pw === "string" ? pw : "").normalize("NFKC"), Buffer.from(target.salt, "base64url"), 64, { N: target.n, r: target.r, p: target.p, maxmem: SCRYPT.maxmem });
  const want = Buffer.from(target.hash, "base64url");
  return h !== null && got.length === want.length && timingSafeEqual(got, want);
}

export const sha256Hex = (s: string): string => createHash("sha256").update(s).digest("hex");

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString("base64url")}`;
}

export function newSessionToken(): { sid: string; secret: string; token: string } {
  const sid = newId("ses");
  const secret = randomBytes(32).toString("base64url");
  return { sid, secret, token: `kws1.${sid}.${secret}` };
}

export function parseSessionToken(v: unknown): { sid: string; secret: string } | null {
  if (typeof v !== "string" || v.length > 120) return null;
  const m = /^kws1\.(ses_[A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/.exec(v.trim());
  return m ? { sid: m[1]!, secret: m[2]! } : null;
}

/** 一次性码：12 位大写字母数字（去掉易混的 0 O 1 I L），显示为 4-4-4。 */
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export function newOneTimeCode(): string {
  const b = randomBytes(12);
  let s = "";
  for (const x of b) s += CODE_ALPHABET[x % CODE_ALPHABET.length];
  return s;
}
export function normalizeOneTimeCode(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.toUpperCase().replace(/[\s-]/g, "");
  return /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{12}$/.test(s) ? s : /^[0-9]{6}$/.test(s) ? s : null;
}
export const formatOneTimeCode = (c: string): string => (c.length === 12 ? `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}` : c);
export const codeMac = (pepper: Buffer, purpose: string, aid: string, code: string): string => createHmac("sha256", pepper).update(`kwl-account-code/1\n${purpose}\n${aid}\n${code}`).digest("hex");
export function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export function validName(v: unknown): v is string {
  return typeof v === "string" && v.trim().length >= 1 && v.trim().length <= 40 && !/[\u0000-\u001f<>]/.test(v);
}

/** 由邮箱前缀生成成员标识 / 律所标识的基底（小写字母数字，3–20 位，不足补随机）。 */
export function slugBase(email: string | null): string {
  const local = (email ?? "").split("@")[0]!.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16);
  // 第 72 批（控制台评审）：邮箱前缀里有连续 7 位以上数字（多半是手机号、证件号，如 13912345678@163.com）时不用它——
  // 律所 / 成员编号会写进设备编号、证书与控制台，不能带出这类号码；改用随机标识（已有编号不变）
  if (/\d{7,}/.test(local)) return `u${randomBytes(3).toString("hex")}`;
  return local.length >= 3 ? local : `u${randomBytes(3).toString("hex")}`;
}

export function sessionLive(s: SessionRecord, t: number): boolean {
  return !s.revoked_at && Date.parse(s.idle_expires_at) > t && Date.parse(s.abs_expires_at) > t;
}

/** 登录失败计数（成员账号与平台人员共用一套锁定规则）。 */
export type FailureCounter = { failed: { count: number; first_at: string | null; locked_until: string | null } };

export function locked(a: FailureCounter, t: number): number {
  const until = a.failed.locked_until ? Date.parse(a.failed.locked_until) : 0;
  return until > t ? Math.ceil((until - t) / 1000) : 0;
}

/** 登录失败记一次；同账号 15 分钟内 10 次锁 15 分钟。 */
export function noteFailure(a: FailureCounter, t: number): void {
  const first = a.failed.first_at ? Date.parse(a.failed.first_at) : 0;
  if (!first || t - first > LOCK_WINDOW_MS) a.failed = { count: 1, first_at: new Date(t).toISOString(), locked_until: null };
  else a.failed.count += 1;
  if (a.failed.count >= LOCK_AFTER_FAILURES) a.failed.locked_until = new Date(t + LOCK_MS).toISOString();
}

export function clientInfo(v: unknown): { version: string | null; platform: string | null } {
  const c = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const version = typeof c.version === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9a-z.]{1,20})?$/.test(c.version) ? c.version : null;
  const platform = typeof c.platform === "string" && /^(win32|darwin|linux|web)$/.test(c.platform) ? c.platform : null;
  return { version, platform };
}

/** 对外的账号视图（不含哈希与失败计数细节）。 */
export function accountView(a: AccountRecord, extra: { org?: { slug: string; name: string }; email?: string | null; phone?: string | null } = {}) {
  // 第 72 批：关联账号没有自己的邮箱与手机号——视图显示主账号的（调用方传入）；没传即账号自己的
  return { aid: a.aid, email: extra.email !== undefined ? extra.email : a.email, name: a.name, role: a.role, status: a.status, tid: a.tid, member_slug: a.member_slug, has_password: a.pw !== null, created_at: a.created_at, last_login_at: a.last_login_at, phone: extra.phone !== undefined ? extra.phone : (a.phone?.masked ?? null), ...(a.person ? { person: a.person } : {}), ...(extra.org ? { org: extra.org } : {}) };
}

export function sessionView(s: SessionRecord, currentSid: string | null) {
  return { sid: s.sid, kind: s.kind, device_id: s.device_id, created_at: s.created_at, last_seen_at: s.last_seen_at, idle_expires_at: s.idle_expires_at, client: s.client, current: s.sid === currentSid };
}

/** 账号的第 n 台设备编号（n=1 沿用 dev_<律所>_<成员>；2–9 加 _D<n>：成员标识只许小写，大写 D 不会混淆）。 */
export function accountDeviceId(firmSlug: string, memberSlug: string, n: number): string {
  return n <= 1 ? `dev_${firmSlug}_${memberSlug}` : `dev_${firmSlug}_${memberSlug}_D${n}`;
}

/** 设备编号属于该成员的第几台（不属于 = 0）。 */
export function accountDeviceIndex(firmSlug: string, memberSlug: string, deviceId: string): number {
  const base = `dev_${firmSlug}_${memberSlug}`;
  if (deviceId === base) return 1;
  // 第 66 批：个人账号的编号可到 _D999（多人律所仍在 _D9 以内，由 MAX_DEVICES_PER_ACCOUNT 管）
  const m = /^_D([2-9]|[1-9]\d{1,2})$/.exec(deviceId.slice(base.length));
  return deviceId.startsWith(base) && m ? Number(m[1]) : 0;
}

/**
 * 账号与设备的显示文字（第 44 批，主文 §2）：登录 / 注册 / 找回密码的即时校验、设备与登录记录的一行说明、登录失效的提示。
 * 纯函数，便于用例覆盖。律师层不出现“令牌、证书、席位、租户”等词：说“账号、这台电脑、本所”。
 */

/** 密码规则（与中软一致：10–128 位、同时含字母与数字、不等于邮箱 @ 前面那段）。 */
export interface PasswordCheck {
  length: boolean;
  letter: boolean;
  digit: boolean;
  notEmail: boolean;
  ok: boolean;
}

export function checkPassword(pw: string, email = ""): PasswordCheck {
  const length = pw.length >= 10 && pw.length <= 128;
  const letter = /[A-Za-z]/.test(pw);
  const digit = /\d/.test(pw);
  const local = email.trim().toLowerCase().split("@")[0] ?? "";
  const notEmail = !(local.length > 0 && pw.toLowerCase() === local);
  return { length, letter, digit, notEmail, ok: length && letter && digit && notEmail };
}

/** 密码规则的逐条提示（已满足的打勾）；空密码时不提示“不能等于邮箱”。 */
export function passwordHints(pw: string, email = ""): { text: string; ok: boolean }[] {
  const c = checkPassword(pw, email);
  return [
    { text: pw.length > 128 ? "不超过 128 位" : "至少 10 位", ok: c.length },
    { text: "包含字母", ok: c.letter },
    { text: "包含数字", ok: c.digit },
    ...(pw && !c.notEmail ? [{ text: "不能和邮箱 @ 前面的部分相同", ok: false }] : []),
  ];
}

/** 邮箱格式的粗查（真正的核对在中软）。 */
export function emailLooksValid(e: string): boolean {
  const s = e.trim();
  return s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

/** 姓名 1–40 个字符（去掉首尾空格后）。 */
export function nameLooksValid(n: string): boolean {
  const s = n.trim();
  return s.length >= 1 && [...s].length <= 40;
}

/** 开通码 20 位、邀请码 36 位（只数字母与数字）。 */
export function codeLengthOk(code: string): boolean {
  return [20, 36].includes(code.replace(/[^0-9A-Za-z]/g, "").length);
}

/**
 * 第 62 批：注册时的码——注册邀请码 12 位、开通码 20 位、成员邀请码 36 位（只数字母与数字）。
 * 第 74 批（10a F-1）：另认团队管理员发的团队邀请码 16 位（凭它注册即进入这个团队）。
 */
export function registerCodeLengthOk(code: string): boolean {
  return [12, 16, 20, 36].includes(code.replace(/[^0-9A-Za-z]/g, "").length);
}

/**
 * 第 74 批（10a F-1）：注册页码框下的一句——位数不对时就地说原因（原来按钮一直灰、不说为什么）；是团队邀请码时说清注册后进哪里。
 * legacy = 旧云端（只认开通码 20 位、成员邀请码 36 位）。空码不说。纯函数。
 */
export function registerCodeHint(code: string, legacy: boolean): { text: string; tone: "bad" | "note" } | null {
  const n = code.replace(/[^0-9A-Za-z]/g, "").length;
  if (n === 0) return null;
  if (legacy) return codeLengthOk(code) ? null : { text: `位数不对（现在 ${n} 位）：开通码 20 位、成员邀请码 36 位（字母与数字，可带连字符）`, tone: "bad" };
  if (n === 16) return { text: "这是团队邀请码：注册后直接加入邀请你的团队，不另建工作室", tone: "note" };
  if (registerCodeLengthOk(code)) return null;
  return { text: `位数不对（现在 ${n} 位）：团队邀请码 16 位、注册邀请码 12 位、开通码 20 位、成员邀请码 36 位（字母与数字，可带连字符）`, tone: "bad" };
}

/** 中国大陆手机号的粗查（可带 +86、空格与连字符；真正的核对在中软）。 */
export function phoneLooksValid(v: string): boolean {
  return /^(?:\+?86)?1[3-9]\d{9}$/.test(v.replace(/[\s-]/g, ""));
}

/** 短信验证码：纯数字、位数与云端公布的一致（缺省 6 位）。 */
export function smsCodeLooksValid(v: string, len = 6): boolean {
  return new RegExp(`^\\d{${len}}$`).test(v.trim());
}

/** 内核 account.registration_meta 的结果（第 62 批；旧云端 legacy = true）。 */
export interface RegistrationMeta {
  legacy: boolean;
  mode?: "open" | "code" | "closed" | null;
  invite_required?: boolean;
  require_phone?: boolean;
  sms_available?: boolean;
  phone_reset?: boolean;
  sms?: { code_length: number; resend_seconds: number; ttl_minutes: number };
  /** 第 63 批：云端开放了手机号验证码登录（旧云端没有这一项，按 false）。 */
  phone_login?: boolean;
  /** 第 63 批：已登录的账号可以绑定 / 更换手机号（旧云端没有这一项，按 false）。 */
  phone_bind?: boolean;
  /** 第 69 批：密码登录可填手机号（旧云端没有这一项，只认邮箱）。 */
  password_by_phone?: boolean;
}

/** 手机号中间四位遮住（“139 **** 1004”）：界面上回显律师刚输的号码时用。不是 11 位手机号原样返回。纯函数。 */
export function maskPhone(v: string): string {
  const d = v.replace(/\D/g, "");
  return /^1\d{10}$/.test(d) ? `${d.slice(0, 3)} **** ${d.slice(7)}` : v;
}

/** 密码登录的账号一栏（第 69 批）：云端支持时手机号或邮箱都行。纯函数。 */
export function passwordIdOk(v: string, meta: RegistrationMeta | null | undefined): boolean {
  return emailLooksValid(v) || (meta?.password_by_phone === true && !v.includes("@") && phoneLooksValid(v));
}

/**
 * 注册页显示哪些字段（第 62 批，按云端能力字段做特性检测）：取不到策略或旧云端（legacy）→ 照旧流程（不显示手机号，码可勾选填写）；
 * 新云端 → 短信可用才显示手机号（要求时必填，否则选填）；仅凭码注册时码必填、不再用勾选框。纯函数。
 */
export function registrationFields(m: RegistrationMeta | null | undefined): { legacy: boolean; phone: "hidden" | "optional" | "required"; code: "checkbox" | "required"; codeLength: number; resendSeconds: number; phoneReset: boolean } {
  if (!m || m.legacy) return { legacy: true, phone: "hidden", code: "checkbox", codeLength: 6, resendSeconds: 60, phoneReset: false };
  const phone = m.require_phone ? "required" : m.sms_available ? "optional" : "hidden";
  return { legacy: false, phone, code: m.invite_required ? "required" : "checkbox", codeLength: m.sms?.code_length ?? 6, resendSeconds: m.sms?.resend_seconds ?? 60, phoneReset: m.phone_reset === true };
}

/** 短信验证码的用途（第 63 批扩为四种）：注册、找回密码、验证码登录、绑定 / 更换手机号。码与用途绑定，不能混用。 */
export type SmsPurpose = "register" | "reset" | "login" | "bind";

/** 登录方式：手机号 + 短信验证码，或邮箱 + 密码。 */
export type LoginMethod = "phone" | "password";

/** 第 63 批：登录页能用哪些方式。旧云端、取不到策略（legacy）或云端没开验证码登录 → 只有密码登录（与第 62 批相同）。纯函数。 */
export function loginMethods(m: RegistrationMeta | null | undefined): { phone: boolean; password: true } {
  return { phone: !!m && !m.legacy && m.phone_login === true, password: true };
}

/** 本机记住的“上次用过的登录方式”（只记方式，不记手机号、邮箱）。 */
export const LOGIN_METHOD_KEY = "kwl.login.method";

type MethodStore = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const defaultStore = (): MethodStore | undefined => (globalThis as { localStorage?: MethodStore }).localStorage;

/** 读上次用过的登录方式；没有记录、记录不认识或读不了（隐私模式、存储被禁用）一律按没有记录。 */
export function rememberedLoginMethod(store?: MethodStore | null): LoginMethod | null {
  try {
    const v = (store ?? defaultStore())?.getItem(LOGIN_METHOD_KEY);
    return v === "phone" || v === "password" ? v : null;
  } catch {
    return null;
  }
}

/** 登录成功后记下这次用的方式；存不下就算了（下次按缺省）。 */
export function saveLoginMethod(m: LoginMethod, store?: MethodStore | null): void {
  try {
    (store ?? defaultStore())?.setItem(LOGIN_METHOD_KEY, m);
  } catch {
    // 存不下：下次按缺省方式显示，不影响登录
  }
}

/** 登录框先显示哪种方式：云端没开验证码登录 → 密码；开了 → 上次用过的，没有记录 → 验证码登录。纯函数。 */
export function initialLoginMethod(methods: { phone: boolean }, remembered: LoginMethod | null): LoginMethod {
  if (!methods.phone) return "password";
  return remembered ?? "phone";
}

/** 内核报的失败原因代码（DomainError.detail.reason）。 */
export function errorReason(e: unknown): string | null {
  const r = (e as { detail?: { reason?: unknown } } | null)?.detail?.reason;
  return typeof r === "string" ? r : null;
}

/** 验证码登录时手机号还没有对应的账号（发码或登录时都可能报）。 */
export function phoneNotRegistered(e: unknown): boolean {
  return errorReason(e) === "phone_not_registered";
}

/**
 * 第 74 批（QB-7）：“使用开通码”时云端答“这个码要在注册账号时一起填写”（account_required：律所要求账号登录，码没有认领、没有用掉）——
 * 开通页据此带着这个码转到注册页。纯函数。
 */
export function needsAccountFor(e: unknown): boolean {
  return errorReason(e) === "account_required";
}

/**
 * 手机号没注册时表单里给哪些动作：开通页（还没激活）可以“用这个手机号注册”或“改用密码登录”；
 * 已激活电脑的重新登录框只能登这台电脑已登记的成员，不能在这里注册新账号，只给“改用密码登录”。纯函数。
 */
export function notRegisteredActions(where: "activate" | "relogin"): ("register" | "password")[] {
  return where === "activate" ? ["register", "password"] : ["password"];
}

/**
 * 第 71 批（V45）：这台已登记的电脑上重新登录、发验证码到账号绑定手机号（account.smsSendRelogin）失败时怎么办：
 * 限频（要等一会儿再发）→ "wait"，照常倒计时并说明；其余一切失败（没绑手机号 phone_unbound、旧云端不认 relogin 回 400、设备签名不通过等）
 * → "fallback"，退回可输入手机号的原流程，不把失败原因甩给律师。纯函数。
 */
export function reloginSmsFailure(e: unknown): "wait" | "fallback" {
  const d = (e as { detail?: { reason?: unknown; retry_after_s?: unknown } } | null)?.detail;
  const r = errorReason(e) ?? (typeof (e as { code?: unknown } | null)?.code === "string" ? String((e as { code: string }).code) : "");
  if (typeof d?.retry_after_s === "number" && d.retry_after_s > 0) return "wait";
  return /rate_limit|too_many|sms_frequent|sms_daily/.test(r) ? "wait" : "fallback";
}

/** 第 71 批（V45）：找回密码那一个框里填的是什么——11 位手机号（云端开了手机号找回时）、邮箱，或还认不出（null）。纯函数。 */
export function resetIdKind(v: string, phoneReset: boolean): "phone" | "email" | null {
  const s = v.trim();
  if (phoneReset && !s.includes("@") && phoneLooksValid(s)) return "phone";
  return emailLooksValid(s) ? "email" : null;
}

/** 手机号打码成紧凑写法“138****0000”（云端给的已打码的原样去空格）；不是 11 位手机号的原样返回。纯函数。 */
export function maskPhoneTight(v: string): string {
  const s = v.replace(/\s+/g, "");
  if (s.includes("*")) return s;
  const d = s.replace(/\D/g, "");
  return /^1\d{10}$/.test(d) ? `${d.slice(0, 3)}****${d.slice(7)}` : s;
}

/**
 * 第 75 批（V49，O-2）：获取验证码之后验证码框下面那一句（注册、验证码登录、找回密码、绑定 / 更换手机号、重新登录共用）。
 * - 测试环境（云端 dry-run）：直接给出验证码；
 * - delivery = "unconfirmed"（短信平台没有及时回应，云端已保留这条验证码）：不说“发送失败”，说可能已发出、收到即可用、没收到稍后再试；
 * - 其余：已发送到哪个号、几分钟内有效。
 * phone 为 null 时不写号码（重新登录页上面已写了发到哪个号）。纯函数。
 */
export function smsSentHint(r: { phone?: string | null; expires_in_s?: number; dry_run?: true; debug_code?: string; delivery?: string }, phone: string | null): string {
  if (r.dry_run && r.debug_code) return `测试环境：验证码是 ${r.debug_code}（正式环境会发到手机）`;
  const mins = Math.max(1, Math.round((r.expires_in_s || 600) / 60));
  if (r.delivery === "unconfirmed") return `短信平台没有及时回应，验证码可能已发出${phone ? `到 ${phone}` : ""}：收到即可用（${mins} 分钟内有效）；没收到请稍后重试`;
  return `验证码已发送${phone ? `到 ${phone}` : ""}，${mins} 分钟内有效`;
}

/**
 * 第 75 批（V49 评审 §4 第 19 条）：“可能已发出”（delivery = unconfirmed）不知道发没发出，用提醒色（.sms-hint-warn，警示文字令牌），
 * 不用灰色说明样式；已发送、测试环境给码仍是灰色说明。纯函数。
 */
export function smsHintWarn(r: { delivery?: string }): boolean {
  return r.delivery === "unconfirmed";
}
/** 验证码框下那一句的样式类。 */
export function smsHintClass(warn: boolean): string {
  return warn ? "sms-hint sms-hint-warn" : "muted sms-hint";
}

/**
 * 第 71 批（V45）：称呼本人——“姓名（138****0000）”（登录以手机号为主，邮箱不一定认得）；没有手机号写姓名，再没有写邮箱。纯函数。
 */
export function accountWho(o: { name?: string | null; phone?: string | null; email?: string | null } | null | undefined): string | null {
  const name = (o?.name ?? "").trim();
  const phone = o?.phone && o.phone.trim() ? maskPhoneTight(o.phone) : "";
  if (name && phone) return `${name}（${phone}）`;
  return name || phone || (o?.email ?? "").trim() || null;
}

/** 账号卡上的手机号一栏：打码后的号码，或“未绑定”。 */
export function phoneLabel(phone: string | null | undefined): string {
  return phone && phone.trim() ? phone.trim() : "未绑定";
}

/**
 * 绑定 / 更换手机号对话框（第 63 批）：账号还没有手机号 → 绑定，不要密码；已有 → 更换，须输入当前密码。
 * done = 成功后的提示（云端开了验证码登录才说“可以用手机号验证码登录”）。纯函数。
 */
export function phoneBindForm(current: string | null | undefined, phoneLogin = false): { change: boolean; title: string; needPassword: boolean; phoneField: string; lead: string; done: string } {
  const change = !!(current && current.trim());
  return change
    ? {
        change,
        title: "更换手机号",
        needPassword: true,
        phoneField: "新手机号",
        lead: `现在绑定的是 ${current!.trim()}。换成新手机号后，原来的号码不能再用来登录或找回密码；为确认是你本人，请输入当前密码。`,
        done: phoneLogin ? "已更换手机号，之后用新手机号验证码登录。" : "已更换手机号。",
      }
    : {
        change,
        title: "绑定手机号",
        // 第 63 批安全审查：首次绑定也要当前密码（云端同样要求）——手机号可以登录、找回密码，属于凭据变更
        needPassword: true,
        phoneField: "手机号",
        lead: phoneLogin ? "绑定后，在登录页可以用手机号和短信验证码登录，不用记密码；邮箱和密码照常可用。为确认是你本人，请输入当前密码。" : "绑定后，这个手机号与你的账号关联；邮箱和密码照常可用。为确认是你本人，请输入当前密码。",
        done: phoneLogin ? "已绑定，之后可以用手机号验证码登录。" : "已绑定手机号。",
      };
}

export const ROLE_LABEL: Readonly<Record<string, string>> = { admin: "管理员", firm_admin: "管理员", partner: "合伙人", lawyer: "律师", assistant: "助理" };

export function roleLabel(r: string | null | undefined): string {
  return (r && ROLE_LABEL[r]) || "成员";
}

/** ISO 时间或“YYYY-MM-DD” → “11 月 14 日”（北京时间；今年不写年份）。 */
export function dayLabel(v: string | null | undefined, now = Date.now()): string {
  if (!v) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const t = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - 8 * 3600_000 : Date.parse(v);
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t + 8 * 3600_000);
  const y = new Date(now + 8 * 3600_000).getUTCFullYear();
  return `${d.getUTCFullYear() === y ? "" : `${d.getUTCFullYear()} 年 `}${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日`;
}

/** 平台代码 → 电脑类型。 */
export function platformLabel(p: string | null | undefined): string {
  return p === "win32" ? "Windows 电脑" : p === "darwin" ? "Mac 电脑" : p === "linux" ? "Linux 电脑" : "电脑";
}

/** 设备编号的简写（第 n 台）：dev_<律所>_<成员> 为第 1 台，…_D<n> 为第 n 台。 */
export function deviceOrdinal(deviceId: string): number {
  // 第 69 批：编号可到 _D999（个人账号自第 66 批、团队成员自第 69 批），原来只认一位数，第 10 台起显示成“第 1 台”
  const m = /_D(\d{1,3})$/.exec(deviceId);
  return m ? Number(m[1]) : 1;
}

export interface AccountDevice {
  device_id: string;
  registered_at: string | null;
  revoked_at?: string | null;
  client_version: string | null;
  last_seen_on: string | null;
  current?: boolean;
  session?: "active" | "none";
  /** 第 69 批（D-297）：云端补的平台（这个账号在那台电脑上最近一次会话报的）与最近使用时刻（会话级，比只到日的 last_seen_on 细）。旧云端没有。 */
  platform?: string | null;
  last_seen_at?: string | null;
  /** 第 70 批（V44）：律师给这台电脑起的名字（云端 1.5.1 起；没起过为 null，旧云端没有这一字段）。 */
  name?: string | null;
  /** 第 71 批（V45，D-298）：登录中（占名额）/ 已退出登录（资料还在那台电脑上，可再登录）/ 已移除。旧云端没有时按 session 推断。 */
  state?: "signed_in" | "signed_out" | "revoked";
  /** 第 71 批：被本人在别的电脑上让出登录的时刻（没有为 null）。 */
  signed_out_at?: string | null;
}

/** 第 71 批（D-298）：这台电脑此刻的状态（云端没给 state 时按 session / revoked_at 推断）。纯函数。 */
export function deviceState(d: AccountDevice): "signed_in" | "signed_out" | "revoked" {
  if (d.state === "signed_in" || d.state === "signed_out" || d.state === "revoked") return d.state;
  return d.revoked_at ? "revoked" : d.session === "active" ? "signed_in" : "signed_out";
}

/**
 * 第 71 批（D-298）：同时登录已满时默认预选“让哪台退出登录”——登录中的电脑里最久没用的一台（不是这台正在登录的电脑）。
 * 只有登录中的电脑占名额，选已退出登录的那台没有用；律师可以改选。没有可让出的返回 null。纯函数。
 */
export function defaultSignoutPick(devices: readonly AccountDevice[], thisDevice: string | null = null): string | null {
  const at = (d: AccountDevice) => d.last_seen_at ?? d.last_seen_on ?? d.registered_at ?? "";
  const pool = devices.filter((d) => deviceState(d) === "signed_in" && d.device_id !== thisDevice);
  return pool.length ? [...pool].sort((x, y) => at(x).localeCompare(at(y)))[0]!.device_id : null;
}

/** 相对时间：刚刚 / N 分钟前 / 今天 14:20 / 昨天 / 11 月 3 日（北京时间）。纯函数。 */
export function agoLabel(v: string | null | undefined, now = Date.now()): string {
  if (!v) return "";
  const t = /^\d{4}-\d{2}-\d{2}$/.test(v) ? null : Date.parse(v);
  if (t === null) {
    const today = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
    const yest = new Date(now + 8 * 3600_000 - 86400_000).toISOString().slice(0, 10);
    return v === today ? "今天" : v === yest ? "昨天" : dayLabel(v, now);
  }
  if (!Number.isFinite(t)) return "";
  const min = Math.floor((now - t) / 60_000);
  if (min < 2) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const day = (x: number) => new Date(x + 8 * 3600_000).toISOString().slice(0, 10);
  const hm = new Date(t + 8 * 3600_000).toISOString().slice(11, 16);
  if (day(t) === day(now)) return `今天 ${hm}`;
  if (day(t) === day(now - 86400_000)) return `昨天 ${hm}`;
  return dayLabel(v, now);
}

/**
 * 电脑数已满时“选一台移除”的一行（第 69 批，D-297）：标题是电脑类型（Mac / Windows，云端没给平台时写“第 n 台电脑”），
 * 说明是“最近使用 … · 版本 …”，正在登录的另标“登录中”（移除会让那台电脑立即退出）。纯函数。
 */
export function deviceChoiceLine(d: AccountDevice, now = Date.now()): { title: string; meta: string; active: boolean } {
  const n = deviceOrdinal(d.device_id);
  // 第三轮（独立评审 R2-2）：同型号的几台都叫“Mac 电脑”时靠编号区分（第几台登记的）
  // 第 70 批（V44）：律师起过名字的用名字（“办公室 iMac”），电脑类型挪到说明行开头
  const named = deviceName(d);
  const kind = named ?? (d.platform ? `${platformLabel(d.platform)} · 第 ${n} 台` : `第 ${n} 台电脑`);
  const seen = agoLabel(d.last_seen_at ?? d.last_seen_on, now);
  const version = d.client_version && d.client_version !== "legacy" ? d.client_version : null;
  // 第二轮（独立评审）：另写登记日期——两台同型号电脑时，靠“哪天登记的”认出是哪一台
  // 第四轮（独立评审 R3-3）：最近使用用相对时间，登记用日期（今天的写时刻）——两种说法各管一件事；登记后再没用过（两个时刻相差不到 2 分钟）只写一次
  const regMs = d.registered_at ? Date.parse(d.registered_at) : NaN;
  const seenMs = d.last_seen_at ? Date.parse(d.last_seen_at) : NaN;
  const sameAsReg = Number.isFinite(regMs) && Number.isFinite(seenMs) && Math.abs(seenMs - regMs) < 120_000;
  const regDay = Number.isFinite(regMs) ? new Date(regMs + 8 * 3600_000).toISOString().slice(0, 10) : "";
  const todayDay = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
  const reg = !Number.isFinite(regMs) ? "" : regDay === todayDay ? `今天 ${new Date(regMs + 8 * 3600_000).toISOString().slice(11, 16)} 登记` : `${dayLabel(d.registered_at, now)}登记`;
  // 第五轮（独立评审 R4-1）：两者相近时留“最近使用”（“最久没用”的依据就是它），省掉登记
  const meta = [named && d.platform ? platformLabel(d.platform) : "", seen ? `最近使用 ${seen}` : "", sameAsReg ? "" : reg, version ? `版本 ${version}` : ""].filter(Boolean).join(" · ");
  return { title: kind, meta, active: deviceState(d) === "signed_in" };
}

/** 第 70 批（V44）：律师给电脑起的名字（规整后；没起过或旧云端为 null）。纯函数。 */
export function deviceName(d: Pick<AccountDevice, "name"> | null | undefined): string | null {
  const v = typeof d?.name === "string" ? d.name.replace(/\s+/g, " ").trim() : "";
  return v ? v : null;
}

/** 第 70 批（V44）：云端支不支持给电脑起名字——1.5.1 起设备列表每台都带 name（没起过为 null），旧云端没有这一字段。纯函数。 */
export function canRenameDevices(devices: readonly AccountDevice[] | null | undefined): boolean {
  return Array.isArray(devices) && devices.length > 0 && devices.every((d) => Object.prototype.hasOwnProperty.call(d, "name"));
}

/** 电脑名称最多几个字（与云端同一上限）。 */
export const DEVICE_NAME_MAX = 20;

/** 电脑名称输入的检查（与云端同一口径：去首尾空白、并空白；空 = 去掉名字；超长或含控制字符给一句原因）。纯函数。 */
export function checkDeviceName(v: string): { ok: true; name: string } | { ok: false; why: string } {
  if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(v)) return { ok: false, why: "名称里有换行等不能显示的字符" };
  const t = v.replace(/\s+/g, " ").trim();
  if ([...t].length > DEVICE_NAME_MAX) return { ok: false, why: `最多 ${DEVICE_NAME_MAX} 个字` };
  return { ok: true, name: t };
}

/**
 * 默认预选哪一台（第 69 批，D-297）：最久没用的那台——律师多半就是要换掉它，一次点击即可；但仍由律师确认、可改选，
 * 不替律师自动移除（自动替换会在不知情时让正在用的电脑掉线，也会让盗用者悄悄挤掉真主人的电脑）。纯函数。
 */
export function defaultRemovalPick(devices: readonly AccountDevice[]): string | null {
  if (devices.length === 0) return null;
  const at = (d: AccountDevice) => d.last_seen_at ?? d.last_seen_on ?? d.registered_at ?? "";
  // 先挑不在登录中的；都在登录中时挑最久没用的
  const pool = devices.some((d) => d.session !== "active") ? devices.filter((d) => d.session !== "active") : [...devices];
  return [...pool].sort((x, y) => at(x).localeCompare(at(y)))[0]!.device_id;
}

/** “我的设备”一行：第几台、本机标记、登记日、最近使用、版本、是否登录中。 */
/**
 * 第 71 批第三轮（独立评分区域 4-4）：一台电脑在客户端各处只有一个名字——起过名字用名字，没起过写“Mac 电脑 · 第 2 台”（旧云端没有平台时“第 2 台电脑”）；
 * “这台电脑”不再顶替名字，改为名字旁的标签（设备卡）或名字后的“ · 这台电脑”（最近登录）。纯函数。
 */
export function deviceDisplayName(d: Pick<AccountDevice, "device_id" | "name" | "platform">): string {
  const named = deviceName(d);
  if (named) return named;
  const n = deviceOrdinal(d.device_id);
  return d.platform ? `${platformLabel(d.platform)} · 第 ${n} 台` : `第 ${n} 台电脑`;
}

/** 第 71 批第三轮（独立评分区域 4-1）：时刻的中文写法（北京时间）：今天 20:41 / 昨天 20:41 / 11 月 26 日 20:41（跨年写年份）。纯函数。 */
export function momentLabel(v: string | null | undefined, now = Date.now()): string {
  const t = v ? Date.parse(v) : NaN;
  if (!Number.isFinite(t)) return "";
  const bj = (x: number) => new Date(x + 8 * 3600_000).toISOString();
  const d = bj(t);
  const hm = d.slice(11, 16);
  if (d.slice(0, 10) === bj(now).slice(0, 10)) return `今天 ${hm}`;
  if (d.slice(0, 10) === bj(now - 86400_000).slice(0, 10)) return `昨天 ${hm}`;
  const [y, m, dd] = d.slice(0, 10).split("-").map(Number);
  return `${y !== Number(bj(now).slice(0, 4)) ? `${y} 年 ` : ""}${m} 月 ${dd} 日 ${hm}`;
}

/** “最近登录”的一条（云端 recent_logins，新的在前）。 */
export interface RecentLogin {
  at: string;
  kind: "login" | "enroll";
  device_id: string | null;
  platform: string | null;
  version?: string | null;
  net: string;
}

/**
 * 第 71 批第三轮（独立评分区域 4-2/4-3）：“最近登录”各行。
 * - 名字与设备卡同一个（deviceDisplayName），这台电脑写“名字 · 这台电脑 · 登录”（不再“名字（这台电脑） · 登录”）；时刻用 momentLabel；
 * - 新电脑先登录、随后登记的那次登录（云端记录里还没有电脑编号）：与紧接着的“新电脑登记”（10 分钟内、同平台）合并成一行“… · 新电脑登录并登记”；
 *   对不上的写“新电脑登录（没有完成登记）”——不再出现让人以为是陌生人的“还没登记的电脑 · 登录”。纯函数。
 */
export function recentLoginRows(list: readonly RecentLogin[], devices: readonly AccountDevice[], now = Date.now()): { title: string; meta: string }[] {
  const plat = (p: string | null) => (p === "win32" ? "Windows" : p === "darwin" ? "macOS" : p === "web" ? "浏览器" : p === "linux" ? "Linux" : "");
  const nameOf = (d: AccountDevice) => `${deviceDisplayName(d)}${d.current ? " · 这台电脑" : ""}`;
  const out: { title: string; meta: string }[] = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i]!;
    const d = x.device_id ? devices.find((y) => y.device_id === x.device_id) : undefined;
    let title: string;
    if (d) title = `${nameOf(d)} · ${x.kind === "enroll" ? "新电脑登记" : "登录"}`;
    else if (x.platform === "web") title = "网页 · 登录";
    else if (x.device_id) title = `已不在列表里的电脑 · ${x.kind === "enroll" ? "新电脑登记" : "登录"}`;
    else {
      const next = i > 0 ? list[i - 1]! : null;
      const nd = next && next.kind === "enroll" && next.device_id ? devices.find((y) => y.device_id === next.device_id) : undefined;
      const close = !!next && Math.abs(Date.parse(next.at) - Date.parse(x.at)) <= 10 * 60_000 && (!x.platform || !next.platform || x.platform === next.platform);
      if (nd && close && out.length > 0) {
        out[out.length - 1] = { ...out[out.length - 1]!, title: `${nameOf(nd)} · 新电脑登录并登记` };
        continue;
      }
      title = "新电脑登录（没有完成登记）";
    }
    out.push({ title, meta: [momentLabel(x.at, now), plat(x.platform), x.net && x.net !== "未知" ? `网段 ${x.net}` : ""].filter(Boolean).join(" · ") });
  }
  return out;
}

export function deviceLine(d: AccountDevice, now = Date.now()): { title: string; meta: string; state: { text: string; tone: "ok" | "gray" | "bad" } } {
  const n = deviceOrdinal(d.device_id);
  // 第 69 批（D-297）：云端给了平台时写电脑类型（“Mac 电脑”），与电脑数已满时的选择列表同一说法；旧云端仍写第几台
  // 第 70 批（V44）：起过名字的用名字，这台电脑写“名字（这台电脑）”，电脑类型挪到说明行开头
  const named = deviceName(d);
  // 第 71 批第三轮：标题就是这台电脑在各处的名字（deviceDisplayName）；“这台电脑”由界面在名字旁加标签
  void n;
  const title = deviceDisplayName(d);
  // 第 55 批（真实控制面复评）：①“最近使用”是服务器按 UTC 记的日子，北京时间 0～8 点登记的电脑会显示成“登记 22 日 · 最近使用 21 日”——
  // 不早于登记日（按北京时间的日子比）；②没有上报版本的客户端，服务器记占位值 legacy，不显示给律师看。
  const regDay = d.registered_at && Number.isFinite(Date.parse(d.registered_at)) ? new Date(Date.parse(d.registered_at) + 8 * 3600_000).toISOString().slice(0, 10) : null;
  const seen = d.last_seen_on && regDay && /^\d{4}-\d{2}-\d{2}$/.test(d.last_seen_on) && d.last_seen_on < regDay ? regDay : d.last_seen_on;
  const version = d.client_version && d.client_version !== "legacy" ? d.client_version : null;
  // 第 70 批（V44）：“最近使用”与电脑数已满的列表同一种写法（相对时间：刚刚 / N 分钟前 / 今天 14:20 / 昨天 / 日期），云端给了会话时刻时用它
  const seenText = d.last_seen_at && Number.isFinite(Date.parse(d.last_seen_at)) ? agoLabel(d.last_seen_at, now) : seen ? agoLabel(seen, now) : "";
  const meta = [named && d.platform ? platformLabel(d.platform) : "", `${dayLabel(d.registered_at, now)}登记`, seenText ? `最近使用 ${seenText}` : "", version ? `版本 ${version}` : ""].filter(Boolean).join(" · ");
  // 第 71 批（D-298）：“登录中”占名额；“已退出登录”的电脑资料还在、回去重新登录即可
  const st = deviceState(d);
  const state = st === "revoked" ? { text: "已移除", tone: "bad" as const } : st === "signed_in" ? { text: "登录中", tone: "ok" as const } : { text: "已退出登录", tone: "gray" as const };
  return { title, meta, state };
}

export interface AccountSession {
  sid: string;
  kind: "desktop" | "web";
  device_id: string | null;
  created_at: string;
  last_seen_at: string | null;
  idle_expires_at: string;
  client?: { version?: string | null; platform?: string | null } | null;
  current?: boolean;
}

/**
 * 第 75 批（V49，U-2）：设置 → 账号的“仍有效的登录”只列上面“登录过的电脑”里没有的那些（网页上的登录等）——
 * 电脑的登录状态、“让它退出登录”已在电脑列表里；原来同一台电脑上下各列一遍，两个按钮（“让它退出登录”“下线”）做同一件事。
 * 旧云端（电脑不带登录状态 state，电脑列表里没有“让它退出登录”）照旧全列。纯函数。
 */
export function otherSessions(sessions: readonly AccountSession[], devices: readonly AccountDevice[]): AccountSession[] {
  if (!devices.some((d) => typeof d.state === "string")) return [...sessions];
  const listed = new Set(devices.map((d) => d.device_id));
  return sessions.filter((s) => s.kind === "web" || !s.device_id || !listed.has(s.device_id));
}

/** “登录记录”一行：在哪儿登录、何时登录、最近活动、多久不用会自动退出。 */
export function sessionLine(s: AccountSession, now = Date.now(), devices: readonly AccountDevice[] = []): { title: string; meta: string } {
  // 第 70 批（V44）：那台电脑起过名字的写名字
  const named = s.device_id ? deviceName(devices.find((d) => d.device_id === s.device_id)) : null;
  const where = s.kind === "web" ? "网页" : named ?? `${platformLabel(s.client?.platform)}${s.device_id ? ` · 第 ${deviceOrdinal(s.device_id)} 台` : ""}`;
  const title = s.current ? `${where} · 当前这次登录` : where;
  const meta = [`${dayLabel(s.created_at, now)}登录`, s.last_seen_at ? `最近活动 ${agoLabel(s.last_seen_at, now)}` : "", `不使用到 ${dayLabel(s.idle_expires_at, now)}会自动退出`].filter(Boolean).join(" · ");
  return { title, meta };
}

/** 登录失效的原因代码 → 一句说明（设置 · 账号一栏用；整窗重新登录页另用 reloginView）。 */
export function loginRequiredText(reason: string | null | undefined): string {
  const why =
    reason === "account_disabled"
      ? "账号已停用，请联系律所管理员或客服"
      : reason === "session_member_mismatch"
        ? "登录状态与这台电脑上打开的账号不一致"
        : reason === "session_required"
          ? "你已退出登录"
          : reason === "session_signed_out"
            ? "这个账号在另一台电脑上登录，这台电脑已退出登录"
            : reason === "session_signed_out_admin"
              ? "律所管理员让这台电脑退出了登录"
              : reason === "session_signed_out_support"
                ? "客服协助让这台电脑退出了登录"
                : reason === "session_device_limit"
                  ? "这个账号同时登录的电脑已达上限"
                  : reason === "session_team_removed" || reason === "session_team_left"
                    ? "你已不在这个团队"
                  : "登录已失效";
  // 第 76 批第二轮评分 2-4：D-357 起要重新登录时工作区先锁定，不再说“本机资料照常可用”
  return `${why}，请重新登录（AI 暂停；事项、文件和成果都保留在本机）`;
}

/**
 * 整窗重新登录页的标题与说明（第 64 批：退出登录、登录失效后不再在工作区顶部嵌横幅）。
 * 标题按原因：主动退出 → “你已退出登录”；账号停用 → 写明联系谁；其余 → “登录已失效”。纯函数。
 * 第 68 批（V42，D-294）：这台电脑不再只许某位成员登录——任何合法账号都可以在这里登录：登录的是刚才那个账号就回到原来的工作空间，
 * 是别的账号就打开那个账号自己的工作空间（这台电脑上第一次登录的，按云端的设备策略登记）。说明里讲清“各账号的资料互不可见”。
 */
/**
 * 第 74 批（D-317，U-5）：被移出 / 退出团队时的去处——other = 上次登录时这个人还有几个别的可用工作空间（内核 account.status.other_workspaces；不知道为 null）；
 * studio = 云端会为没有别的工作空间的人开个人工作室（/v1/meta team_exit_studio；不知道为 null）。
 * 第 74 批 FX2（D-329）：trial = 云端说的“这个工作室带不带试用额度”（上次应答的 person.exit_studio_trial；不知道为 null，那时不提额度）——
 * 试用按人只给一次：领过试用、或平台注册不开放时，工作室没有 AI 额度。
 */
export interface LeaveContext {
  other?: number | null;
  studio?: boolean | null;
  /** 第 74 批（D-325）：这台电脑上的团队空间已锁定（account.status 的 departed_lock）。被移出 / 退出团队时一律锁定；账号停用时按它写。 */
  locked?: boolean | null;
  /** 第 74 批 FX2（D-329）：离所工作室有没有试用额度（不知道为 null）。 */
  trial?: boolean | null;
}

/** 第 74 批（D-325）：团队空间锁定的说法（与内核 LOCK_TEXT 同一句）。 */
export const DEPARTED_LOCK_TEXT = "团队空间的资料已锁定；30 天内团队重新启用你可恢复，到期后这台电脑联网时自动清除";
/** 第 74 批（D-325 拍板）：停用（平台停用、团队停用成员）只锁定、不清除。 */
export const DISABLED_LOCK_TEXT = "团队空间的资料已锁定；恢复后可继续使用";
/** 第 74 批 FX2（D-329）：没有 AI 额度时的一句（工作室可登录、看本机内容）。 */
export const STUDIO_NO_AI = "工作室没有 AI 额度：要用 AI 请购买套餐或联系中软";
/**
 * 第 74 批 FX9（设计评分 P16）：离开团队后重新登录页拆成两行——“你的去处：……”“团队资料：……”（原来一段话讲两件事）。纯函数。
 */
export function leaveLinesOf(ctx: LeaveContext): [string, string] {
  const quota = ctx.trial === true ? "（带试用额度）" : "";
  const noAi = ctx.trial === false ? `；${STUDIO_NO_AI}` : "";
  const where =
    typeof ctx.other === "number" && ctx.other > 0
      ? "重新登录会进入你的其他工作空间"
      : ctx.other === 0 && ctx.studio === true
        ? `个人工作室${quota}，用原手机号登录${noAi}`
        : ctx.other === 0 && ctx.studio === false
          ? "这是你唯一的工作空间，重新登录也进不去：请联系团队管理员重新启用你"
          : ctx.studio === true
            ? `重新登录会进入你的其他工作空间；原先只有这个团队的，已为你开好个人工作室${quota}，用原手机号登录${noAi}`
            : "重新登录会进入你还能用的工作空间";
  return [`你的去处：${where}`, "团队资料：已锁定 · 30 天内团队重新启用可恢复 · 到期后这台电脑联网时清除"];
}

export function reloginView(reason: string | null | undefined, team?: string | null, ctx: LeaveContext = {}): { title: string; lead: string; lines?: [string, string] } {
  const keep = "这台电脑上的事项、材料和成果都还在；登录后 AI 恢复可用。";
  // 第 69 批（V43）：主动退出时不再解释——律师刚点了退出，标题已说明一切；其余原因各一句，只说律师需要知道的
  void keep;
  // 第 74 批（D-325）：停用了他（签名目录列出本人、方式为停用）→ 团队空间已锁定、不清除，恢复后可继续使用
  if (reason === "account_disabled") return { title: "账号已停用", lead: ctx.locked ? `请联系团队管理员或客服启用后再登录。${DISABLED_LOCK_TEXT}。` : "请联系律所管理员或客服启用后再登录。本机的事项与成果都还在。" };
  if (reason === "session_member_mismatch") return { title: "请重新登录", lead: "登录状态与这台电脑上打开的账号不一致。" };
  if (reason === "session_required") return { title: "你已退出登录", lead: "" };
  // 第 71 批（V45，D-298）：被本人在别的电脑上选了“让它退出登录”——写清原因，资料都在，重新登录即可（满额时会请你选一台让出）
  if (reason === "session_signed_out") return { title: "这台电脑已退出登录", lead: "这个账号在另一台电脑上登录，选了让这台退出。事项和成果都还在这台电脑上，重新登录即可继续。" };
  // 第 71 批（安全审查 S-06）：律所管理员、客服协助让这台退出——与本人让出同一种写法，只换“谁让它退出的”
  if (reason === "session_signed_out_admin") return { title: "这台电脑已退出登录", lead: "律所管理员让这台电脑退出了登录。事项和成果都还在这台电脑上，重新登录即可继续。" };
  if (reason === "session_signed_out_support") return { title: "这台电脑已退出登录", lead: "客服协助让这台电脑退出了登录。事项和成果都还在这台电脑上，重新登录即可继续。" };
  // 新口径（D-298）：标题与电脑数已满选择卡同一句；说明只讲下一步与“资料都在”
  if (reason === "session_device_limit") return { title: "同时登录的电脑已达上限", lead: "重新登录后选一台让它退出登录，就能在这台电脑上继续。事项和成果都还在这台电脑上。" };
  // 第 69 批真实验收：被移除的电脑上同一账号不能再登录（云端吊销是终局的）——不写“重新登录即可”，给出还能做的事
  // 第 72 批（impl-U2）：被移出团队 / 自己退出团队后这个团队空间的会话失效——云端回专门原因码后（03 契约变更记录 U-1）如实说，不说“过期”
  // 第 72 批评分 C16：标题写出团队名（重新登录页从本机记录取到时）；说明讲清是谁做的、下一步落到哪里
  if (reason === "session_team_removed" || reason === "session_team_left") {
    const t = (team ?? "").trim();
    return {
      title: t ? `你已不在「${t}」` : "你已不在这个团队",
      lead: `${reason === "session_team_left" ? "你已退出这个团队" : "团队管理员把你移出了这个团队"}。${leaveWhere(ctx)}`,
      lines: leaveLinesOf(ctx),
    };
  }
  // 第 75 批（V49，A1）：云端登记的这台电脑的密钥与本机不一致（设备签名持续无效）——用手机号 + 验证码重新验证即可恢复，资料都在
  if (reason === "device_recovery_unavailable") return { title: "账号已登录，设备等待授权", lead: "这台电脑的凭据需要重新签发，请联系工作空间管理员或中软客服。事项和成果仍加密保存在本机。" };
  if (reason === "device_recovery_sms_required" || reason === "device_credential_pending") return { title: "账号已登录，请授权这台电脑", lead: "请使用账号绑定手机号的验证码完成授权，之后即可打开本机工作空间和使用云端服务。" };
  if (reason === "device_reverify_required") return { title: "这台电脑需要重新验证", lead: "云端登记的这台电脑的验证信息与本机不一致，暂时取不到模型列表和 AI 额度。请用账号绑定的手机号接收验证码重新验证；本机的事项与成果都还在。" };
  if (reason === "device_revoked") return { title: "这台电脑已从账号移除", lead: "这个账号不能再在这台电脑上使用，本机资料仍加密保存在这里。如果不是你本人移除的，请尽快在另一台电脑上修改密码。" };
  // 真的过期才说“过期”；原因还没取到或不认识时说中性的“需要重新登录”（第 72 批评分 C16：不把别的原因说成过期或安全事件）
  if (reason === "session_expired") return { title: "登录已过期", lead: "很久没有使用，请重新登录。本机的事项与成果都还在。" };
  return { title: "需要重新登录", lead: "重新登录后继续。本机的事项与成果都还在。" };
}

/**
 * 第 74 批（D-317，U-5）：离开团队之后去哪（重新登录页说明的后半句）。按事实写：还有别的工作空间 → 进那里；原先只有这个团队、云端会开个人工作室 →
 * 已开好、用原手机号登录；旧云端 → 登录不进去、要管理员重新启用。团队空间里的事项与成果不删除，加密留在这台电脑上（团队档案原样保留）。纯函数。
 */
export function leaveWhere(ctx: LeaveContext): string {
  // 第 74 批（D-325）：离开团队后团队空间立即锁定、30 天后清除——不再说“仍加密留在本机”
  const keep = DEPARTED_LOCK_TEXT;
  if (typeof ctx.other === "number" && ctx.other > 0) return `重新登录会进入你的其他工作空间；${keep}。`;
  // 第 74 批 FX2（D-329）：按“工作室有没有试用额度”如实写；不知道时不提额度
  const quota = ctx.trial === true ? "（带试用额度）" : "";
  const noAi = ctx.trial === false ? `；${STUDIO_NO_AI}` : "";
  // 第 74 批 FX9（设计评分 P16）：去掉“（这台电脑会为它重新登记）”（实现细节）
  if (ctx.other === 0 && ctx.studio === true) return `已为你开好个人工作室${quota}，用原手机号登录即可${noAi}；${keep}。`;
  if (ctx.other === 0 && ctx.studio === false) return `这是你唯一的工作空间，重新登录也进不去：请联系团队管理员重新启用你；${keep}。`;
  if (ctx.studio === true) return `重新登录会进入你的其他工作空间（原先只有这个团队的，已为你开好个人工作室${quota}，用原手机号登录即可${noAi}）；${keep}。`;
  return `重新登录会进入你还能用的工作空间；${keep}。`;
}

/** 第 68 批：换账号登录后的过渡说明（切换到那个账号自己的工作空间；新账号按云端设备策略登记）。纯函数。 */
export function switchingText(r: { enrolling?: boolean; account?: { name?: string | null; email?: string | null } | null } | null | undefined): string {
  const who = (r?.account?.name || r?.account?.email || "").trim();
  return r?.enrolling ? `正在为${who ? `「${who}」` : "这个账号"}登记这台电脑…` : `正在打开${who ? `「${who}」` : "这个账号"}的工作空间…`;
}

/** Account identity may be valid while device authorization still gates the workspace. */
export function workspaceLockReason(status: { login_required?: boolean; reason?: string | null; device_authorization?: { state: string; reason: string } } | null | undefined): string | null {
  if (status?.login_required) return status.reason ?? "session_required";
  if (status?.device_authorization?.state !== "pending") return null;
  const reason = status.device_authorization.reason;
  return reason === "device_recovery_unavailable" || reason === "device_recovery_sms_required" ? reason : "device_credential_pending";
}

/**
 * 退出登录的说明与确认（第 76 批，D-357 退出即锁本机）。设置·账号与头像菜单两处共用——第二轮评分 2-1′：头像菜单里还是第 47 批的
 * “本机的事项……照常保留”，让人以为退出后还能离线继续办。
 */
export const LOGOUT_HINT = "退出后这台电脑上的工作区会锁定、AI 处理暂停；事项、文件和成果都保留在本机，重新登录即可继续。";
export const LOGOUT_CONFIRM = "退出后这台电脑上的工作区会锁定、AI 处理暂停，直到你重新登录；事项、文件和成果都保留在本机，不会删除。";

/** kernel.status / account.status 里是否要求重新登录。 */
export function needsLogin(st: { account?: { login_required?: boolean } | null; login_required?: boolean } | null | undefined): boolean {
  return !!(st && (st.account?.login_required || st.login_required));
}

/**
 * 账号新电脑等待批准时的说明（D-186：没有邀请可对，人工核对）。第 46 批：“设置 → 管理”只有律所管理员看得到、批准要用管理员电脑上的律所密钥，
 * 所以非管理员只能请管理员在其电脑上批准；管理员本人保留原说法（在自己已登录的另一台电脑上批准）。
 */
export function waitApprovalLead(o: { firm: string; who: string; viaAccount: boolean; admin?: boolean; name?: string | null }): string {
  // 第 76 批第二轮评分 9-1/9-2：写明这台电脑在为谁等待批准（共用电脑上后来的人要知道这是别人的申请）；批准入口第 72 批起在
  // “设置 → 团队 → 电脑待确认”（原写的“设置 → 管理 → 成员”已不存在）；律所版与团队版都只写“管理员”
  const whose = o.name ? `这台电脑正在为「${o.name}」等待批准。` : "";
  if (o.viaAccount && o.admin) return `${whose}这个账号在「${o.firm}」已有登记的电脑：请在你已登录的另一台电脑上（或请另一位管理员）打开「设置 → 团队 → 电脑待确认」，批准这台电脑，并核对这 12 位数字。`;
  if (o.viaAccount) return `${whose}这个账号在「${o.firm}」已有登记的电脑：请管理员在其电脑上的「设置 → 团队 → 电脑待确认」里批准这台电脑，并与管理员核对这 12 位数字。`;
  return `已向「${o.firm}」申请加入${o.who ? `（${o.who}）` : ""}。请打电话或当面联系管理员，把下面的入组核对码读给他；管理员核对一致后批准，这里会自动进入。`;
}

/** 找回密码的第一步回复 → 下一步说明。channel=email：验证码发到邮箱；admin：没有邮件通道，找管理员或客服要重置码。 */
export function resetNextText(r: { channel?: string; message?: string } | null | undefined): string {
  if (r?.message) return r.message;
  return r?.channel === "email" ? "如果这个邮箱已注册，验证码已发到邮箱（15 分钟内有效）。请把验证码填在下面。" : "请向律所管理员或客服要一个重置码，填在下面。";
}

/**
 * 设备卡第二行（第 72 批；第二轮设计评分 C5）：“8 分钟前用过 · 11 月 20 日登记”。不写版本号（对律师没有意义）；
 * 写登记日期，同型号、同编号的两台也能区分（登记日期不同）。起过名字的电脑前面加类型。
 */
export function deviceMetaShort(d: AccountDevice, now = Date.now()): string {
  const seen = agoLabel(d.last_seen_at ?? d.last_seen_on, now);
  const line = deviceChoiceLine(d, now);
  const kind = line.meta.startsWith("Mac") || line.meta.startsWith("Windows") ? line.meta.split(" · ")[0] : "";
  const reg = d.registered_at ? `${dayLabel(d.registered_at, now)}登记` : "";
  return [kind, seen ? (/\d$/.test(seen) ? `${seen} 用过` : `${seen}用过`) : "", reg].filter(Boolean).join(" · ");
}

/** “这台电脑”的说明行（第二轮 C5）：类型 + 正在使用——名字不与列表里别的电脑撞。 */
export function thisDeviceLine(d: AccountDevice, now = Date.now()): string {
  const l = deviceChoiceLine(d, now);
  const kind = d.platform ? l.title.split(" · ")[0] : "";
  return [kind, "你正在用这台登录"].filter(Boolean).join(" · ");
}

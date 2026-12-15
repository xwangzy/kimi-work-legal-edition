/**
 * 两步验证（第 46 批加，第 53 批 D-218 取消，V55 G0① 恢复并扩到团队管理员）：TOTP（RFC 6238 / RFC 4226，HMAC-SHA-1、6 位、
 * 30 秒一步，前后各容 1 步）与恢复码。
 *
 * - 只用 node:crypto，不引依赖；比对恒定时间。
 * - 同一步不得重复使用：记“最后一次用过的步号”，只接受比它大的步。
 * - 恢复码 10 个、12 位（与一次性码同一字母表，显示为 4-4-4），服务端只存 HMAC；用过即删。
 * - 密钥（20 字节）**加密后**落库（AES-256-GCM，密钥由部署胡椒派生、绑定到人员 / 账号编号）：状态文件泄露不等于第二因素泄露。
 * - 次数限制单独计（second_factor.failed）：密码输对会清零密码的失败计数，不能借它清掉动态码的。
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { newOneTimeCode, normalizeOneTimeCode, noteFailure, type FailureCounter } from "./accounts.ts";
import { openText, sealText } from "./sms.ts";

export const TOTP_STEP_MS = 30_000;
export const TOTP_DIGITS = 6;
export const TOTP_WINDOW = 1;
export const RECOVERY_CODES = 10;
/** 生成绑定二维码之后 15 分钟内要完成绑定。 */
export const MFA_PENDING_MS = 15 * 60_000;
/** 同一次登录里动态码至多错 5 次，之后这次登录作废、要重新输密码。 */
export const MFA_SESSION_TRIES = 5;

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Uint8Array): string {
  let bits = 0;
  let val = 0;
  let out = "";
  for (const b of buf) {
    val = (val << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  if (!/^[A-Z2-7]*$/.test(clean)) throw new Error("base32 字符不合法");
  let bits = 0;
  let val = 0;
  const out: number[] = [];
  for (const c of clean) {
    val = (val << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const newTotpSecret = (): string => base32Encode(randomBytes(20));
export const totpStep = (t: number): number => Math.floor(t / TOTP_STEP_MS);

/** RFC 4226 HOTP（动态截断）；TOTP = HOTP(密钥, 步号)。 */
export function hotp(secret: Buffer, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", secret).update(msg).digest();
  const off = h[h.length - 1]! & 0x0f;
  const bin = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(bin % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export const totpAt = (secretB32: string, t: number): string => hotp(base32Decode(secretB32), totpStep(t));

/**
 * 核对 6 位码：在 [当前步 −1, 当前步 +1] 里找命中的步，且必须大于 lastStep（同一步不得重用）。
 * 返回命中的步号；不中返回 null。每一步都算（不因提前命中而少算，耗时不随命中位置变化）。
 */
export function verifyTotp(secretB32: string, code: unknown, t: number, lastStep: number | null): number | null {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return null;
  const key = base32Decode(secretB32);
  const now = totpStep(t);
  let hit: number | null = null;
  for (let s = now - TOTP_WINDOW; s <= now + TOTP_WINDOW; s++) {
    const ok = timingSafeEqual(Buffer.from(hotp(key, s)), Buffer.from(code));
    if (ok && (lastStep === null || s > lastStep) && hit === null) hit = s;
  }
  return hit;
}

export function otpauthUri(secretB32: string, account: string, issuer = "Kimi Work 法律版"): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_MS / 1000}`;
}

/** 恢复码：12 位（同一次性码字母表），HMAC 绑定人员编号。 */
export const newRecoveryCodes = (): string[] => Array.from({ length: RECOVERY_CODES }, () => newOneTimeCode());
export const recoveryMac = (pepper: Buffer, aid: string, code: string): string => createHmac("sha256", pepper).update(`kwl-mfa-recovery/1\n${aid}\n${code}`).digest("hex");

// ─── 第二因素的状态与核对（V55 G0①）：平台人员与账号（人）共用 ───

/** 落在平台人员或主账号（人）上的第二因素。字段名不用 mfa：第 53 批之前的旧代码按另一种形状读 mfa。 */
export interface SecondFactor extends FailureCounter {
  sealed: string;
  enabled_at: string;
  last_step: number | null;
  /** 恢复码的 HMAC（用过即删）。 */
  recovery: string[];
}
/** 正在绑定（还没用动态码确认过）。 */
export interface PendingFactor {
  sealed: string;
  created_at: string;
}
export interface FactorHolder {
  aid: string;
  second_factor?: SecondFactor | null;
  second_factor_pending?: PendingFactor | null;
}
export interface MfaKeys {
  seal: Buffer;
  pepper: Buffer;
}

const aadOf = (aid: string) => `kwl-mfa/1\n${aid}`;

/** 起一把待绑定的密钥（覆盖之前没绑完的）。返回明文，只给这一次。 */
export function beginEnroll(h: FactorHolder, k: MfaKeys, t: number): string {
  const secret = newTotpSecret();
  h.second_factor_pending = { sealed: sealText(k.seal, secret, aadOf(h.aid)), created_at: new Date(t).toISOString() };
  return secret;
}

/** 用动态码确认绑定：成功返回恢复码（只给这一次）；没有待绑定的或已过期 = "setup_required"；码不对 = "invalid"。 */
export function finishEnroll(h: FactorHolder, k: MfaKeys, code: unknown, t: number): { codes: string[] } | "setup_required" | "invalid" {
  const p = h.second_factor_pending;
  const secret = p && Date.parse(p.created_at) + MFA_PENDING_MS > t ? openText(k.seal, p.sealed, aadOf(h.aid)) : null;
  if (!p || !secret) return "setup_required";
  const step = verifyTotp(secret, code, t, null);
  if (step === null) return "invalid";
  const codes = newRecoveryCodes();
  h.second_factor = { sealed: p.sealed, enabled_at: new Date(t).toISOString(), last_step: step, recovery: codes.map((c) => recoveryMac(k.pepper, h.aid, c)), failed: { count: 0, first_at: null, locked_until: null } };
  h.second_factor_pending = null;
  return { codes };
}

/** 换一批恢复码（旧的全部作废）。 */
export function renewRecovery(h: FactorHolder, k: MfaKeys): string[] {
  const codes = newRecoveryCodes();
  h.second_factor!.recovery = codes.map((c) => recoveryMac(k.pepper, h.aid, c));
  return codes;
}

/**
 * 核对第二因素：6 位动态码，或一个恢复码（用掉即删）。不对即记一次失败（15 分钟内 10 次锁 15 分钟，与密码同一规则、分开计数）。
 * 调用方先看 locked(second_factor)。totpOnly：只认动态码（重发恢复码时用）。
 */
export function checkSecondFactor(h: FactorHolder, k: MfaKeys, code: unknown, t: number, totpOnly = false): "totp" | "recovery" | null {
  const f = h.second_factor;
  if (!f) return null;
  const raw = typeof code === "string" ? code.replace(/\s/g, "") : "";
  let how: "totp" | "recovery" | null = null;
  if (/^\d{6}$/.test(raw)) {
    const secret = openText(k.seal, f.sealed, aadOf(h.aid));
    const step = secret ? verifyTotp(secret, raw, t, f.last_step) : null;
    if (step !== null) {
      f.last_step = step;
      how = "totp";
    }
  } else if (!totpOnly) {
    const c = normalizeOneTimeCode(raw);
    const mac = c ? Buffer.from(recoveryMac(k.pepper, h.aid, c), "hex") : null;
    let hit = -1;
    if (mac) f.recovery.forEach((r, i) => { if (timingSafeEqual(Buffer.from(r, "hex"), mac)) hit = i; });
    if (hit >= 0) {
      f.recovery.splice(hit, 1);
      how = "recovery";
    }
  }
  if (how) f.failed = { count: 0, first_at: null, locked_until: null };
  else noteFailure(f, t);
  return how;
}

export const factorView = (h: FactorHolder, required: boolean) => ({ required, enrolled: !!h.second_factor, enrolled_at: h.second_factor?.enabled_at ?? null, recovery_left: h.second_factor?.recovery.length ?? 0 });

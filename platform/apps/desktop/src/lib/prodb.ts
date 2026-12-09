/** 第 78 批（D-378）：设置 · 专业数据库的纯函数（便于用例）。 */
import type { ProdbStatus } from "../api.ts";
import { fmtTime } from "./labels.ts";

/** 到期说明（纯函数，便于用例）：授权有效期与刷新。 */
export function prodbExpiryLine(s: Pick<ProdbStatus, "state" | "access_expires_at" | "refresh_expires_at">, now = Date.now()): string | null {
  if (s.state !== "connected") return null;
  const r = s.refresh_expires_at ? Date.parse(s.refresh_expires_at) : null;
  const a = s.access_expires_at ? Date.parse(s.access_expires_at) : null;
  if (r !== null && Number.isFinite(r)) return r - now < 2 * 86_400_000 ? `授权将于 ${fmtTime(s.refresh_expires_at!)} 失效，期间用一次即自动续期` : `授权有效，用到时自动续期（最迟 ${fmtTime(s.refresh_expires_at!)} 前用一次）`;
  if (a !== null && Number.isFinite(a)) return "授权有效，用到时自动续期";
  return "授权有效";
}

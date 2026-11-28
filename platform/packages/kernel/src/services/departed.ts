/**
 * 第 74 批（V48，D-313）：离开团队的成员在内核这一侧的统一判定 departed(uid)。
 *
 * 两个来源：
 * - **签名**：控制面签名设备目录里的 departed_members（governance.applyDirectory 存进 cp_documents 的 directory 一行；1.9.0 起）；
 * - **名单**：同事名单 GET /v1/team/roster 的本机缓存（keys/team-roster.json），状态不是 active。名单不是签名文件。
 *
 * 用法分两类（A6 §7“实现时不能破的约束”第 2 条）：
 * - 收紧（任一来源即可）：不再给他包新纪元、不补包裹（member-log liveDevicesOf）、不选他做处置者（defaultRotator）、
 *   不算“能接收团队共享”（canReceiveOf）、进“已离开成员”提醒（members.departed_in_matters）。可逆：重新启用后两个来源都撤出，补包裹随之恢复；
 * - 放宽（在册负责人移出已离开的负责人、接手已离开成员的同步管理）：只认签名来源，且本机这份目录未过期（signedDeparted）；
 *   第 74 批（D-330 第 5 条，复核 SR-P2-2）另要求目录在 10 分钟内签发（recent，与中继订阅的新鲜度一致）——不新鲜先同步一次控制面，仍不新鲜即拒（departed_stale）。
 *
 * 本机用户自己不按离开处理：他自己写的新纪元照常包给自己的电脑（被移出的人本机会话已撤，不会走到这里）。
 * 本模块只读本机库与本机缓存，不联网。
 */
import { statSync } from "node:fs";
import { departedMembersOf, DEPARTED_REASONS, type DepartedReason } from "@zr-legal/firm-trust";
import type { KernelDb } from "../db.ts";
import { readRosterCache, rosterCachePath, type RosterMember } from "./team-roster.ts";

export type { DepartedReason };

export interface DepartedInfo {
  reason: DepartedReason;
  /** 控制面第一次看到他离开的时刻（只有签名来源有）。 */
  at: string | null;
  /** 签名来源（控制面签名的设备目录）列出了他。 */
  signed: boolean;
  /** 签名来源列出了他、且本机这份目录未过期。 */
  confirmed: boolean;
  /** 第 74 批（D-330 第 5 条）：confirmed 且本机这份目录 10 分钟内签发（放宽类判定只认这一项）。 */
  recent: boolean;
}

/** 第 74 批（D-330 第 5 条）：放宽类判定要求签名目录在这段时间内签发（与中继订阅 feed-subscriber 的新鲜度同为 10 分钟）。 */
export const DEPARTED_FRESH_MS = 10 * 60_000;

/** 本机这份签名目录里的离开名单、是否未过期（fresh）与是否 10 分钟内签发（recent）；没有目录 = 空、都不成立。纯读库。 */
export function signedDepartedOf(db: KernelDb, tenantId: string, now = Date.now()): { list: Map<string, { reason: DepartedReason; at: string }>; fresh: boolean; recent: boolean } {
  const row = db.get<{ body_json: string }>(`SELECT body_json FROM cp_documents WHERE tenant_id = ? AND kind = 'directory'`, [tenantId]);
  if (!row) return { list: new Map(), fresh: false, recent: false };
  let body: { expires_at?: unknown; issued_at?: unknown; departed_members?: unknown } = {};
  try {
    body = JSON.parse(row.body_json) as typeof body;
  } catch {
    return { list: new Map(), fresh: false, recent: false };
  }
  const exp = typeof body.expires_at === "string" ? Date.parse(body.expires_at) : NaN;
  // 签发时刻是控制面签名范围内的（governance 已拒收签发在未来超过时钟偏差的目录）；旧版本存下的没有这一项 = 不新鲜
  const iat = typeof body.issued_at === "string" ? Date.parse(body.issued_at) : NaN;
  const list = new Map(departedMembersOf(body.departed_members).map((d) => [d.uid, { reason: d.reason, at: d.at }] as const));
  const fresh = Number.isFinite(exp) && exp > now;
  return { list, fresh, recent: fresh && Number.isFinite(iat) && now - iat <= DEPARTED_FRESH_MS };
}

/** 名单缓存按文件的修改时刻与大小记一份（同步时每个事项都要问一次，不必每次解封文件）。 */
const rosterMemo = new Map<string, { key: string; members: RosterMember[] }>();
function rosterOf(keysDir: string | undefined, tenantId: string): RosterMember[] {
  if (!keysDir) return [];
  const p = rosterCachePath(keysDir);
  let key: string;
  try {
    const st = statSync(p);
    key = `${tenantId}\u0000${st.mtimeMs}\u0000${st.size}`;
  } catch {
    rosterMemo.delete(keysDir);
    return [];
  }
  const hit = rosterMemo.get(keysDir);
  if (hit && hit.key === key) return hit.members;
  const members = readRosterCache(keysDir, tenantId)?.members ?? [];
  rosterMemo.set(keysDir, { key, members });
  return members;
}

/**
 * 本机知道的离开团队的成员（成员编号 → 原因、时刻、来源）。签名与名单都列出时按签名（原因、时刻取签名的）。
 * self：本机用户（不算离开）。
 */
export function departedMembers(db: KernelDb, keysDir: string | undefined, tenantId: string, o: { self?: string | null; now?: number } = {}): Map<string, DepartedInfo> {
  const out = new Map<string, DepartedInfo>();
  for (const m of rosterOf(keysDir, tenantId)) {
    if (m.status === "active" || m.user_id === o.self) continue;
    const reason = (DEPARTED_REASONS as readonly string[]).includes(m.status) ? (m.status as DepartedReason) : "disabled";
    out.set(m.user_id, { reason, at: null, signed: false, confirmed: false, recent: false });
  }
  const sig = signedDepartedOf(db, tenantId, o.now);
  for (const [uid, d] of sig.list) {
    if (uid === o.self) continue;
    out.set(uid, { reason: d.reason, at: d.at, signed: true, confirmed: sig.fresh, recent: sig.recent });
  }
  return out;
}

/** 一位成员的离开判定（不是离开为 null）。 */
export function departedOf(db: KernelDb, keysDir: string | undefined, tenantId: string, uid: string, self?: string | null): DepartedInfo | null {
  if (uid === self) return null;
  return departedMembers(db, keysDir, tenantId, { self: self ?? null }).get(uid) ?? null;
}

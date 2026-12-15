/**
 * 本机的设备目录表（V55 G0⑧；迁移 0104）。
 *
 * 一条不变式，不逐列补：**凡是“某台设备、某个成员能做什么”的判断，依据只来自律所根签发、并且进了控制面设备目录的证书**——
 * 给谁包事项密钥、谁写的成员事件算数、谁签发的同步段能收、记录是不是某位成员写的。设备编号、归属成员、角色、两把公钥、是否有效都从这张表读；
 * 表只由目录摄取写入（control-plane/governance.ts applyDirectory），本机自己那一行另行写入（recordOwnDevice）。
 * 同步来的设备行（devices 表）、事件与段里自带的证书只用来验签名，不作“能做什么”的依据。
 *
 * 门控按租户启用（核对台账 D-02）：只用共享目录同步、没有云端目录的律所，一律“只按目录选设备”会让团队事项停止给任何新设备包密钥。
 * 所以有没有 device_directory_state 这一行决定规则：
 * - 新装、接控制面、还没收过目录的电脑：启动即启用（收到目录之前只给自己包）；
 * - 从旧版本升级、以前已经接受过目录的：等升级后第一次成功摄取目录（哪怕版本没变）把表填满时才启用，之前照旧规则——
 *   否则升级后第一次联网之前，同事写过的全部成员事件会一起变成待定；
 * - 没接过控制面的：永远不启用，行为与以前一致。
 * 启用后不再退回（与控制面闩锁同一口径）。
 *
 * 目录过期或控制面不可用：表按最后一次有效内容使用，只影响新出现的设备；已经承认的事件不因此失效。
 * 吊销：只改状态、不删行；历史事件是否有效仍按成员链上的位置判（member-log.ts），这张表只回答“这台设备是否合法进过目录”，
 * 按设备编号、归属成员、两把公钥比对，不按证书编号（证书每年续签一次，换编号不换钥）。
 */
import { createHash } from "node:crypto";
import type { DirectoryStamp } from "@zr-legal/firm-trust";
import type { DeviceCertificate } from "@zr-legal/keys";
import type { KernelDb } from "./db.ts";

export type DirectoryTrust = "firm_root" | "account_ca";
export type UnlistedWhere = "segment" | "member_event" | "record" | "device_row";

export interface DirectoryDevice {
  device_id: string;
  member_id: string;
  role: string;
  sign_pub_pem: string;
  enc_pub_pem: string;
  trust: DirectoryTrust;
  status: "active" | "expired" | "revoked";
}

/** 比对用的摘要：设备编号、归属成员、两把公钥（不含证书编号、有效期、角色）。 */
export function directoryKeyDigest(c: Pick<DeviceCertificate, "deviceId" | "memberId" | "signPublicKeyPem" | "encPublicKeyPem">): string {
  return createHash("sha256")
    .update(`kwl-device-directory-row/1\n${JSON.stringify([c.deviceId, c.memberId, c.signPublicKeyPem.trim(), c.encPublicKeyPem.trim()])}`)
    .digest("hex");
}

export interface DirectoryState {
  gated_at: string;
  rev: number;
  directory_version: number | null;
  directory_issued_at: string | null;
  directory_expires_at: string | null;
  applied_at: string | null;
}

export function directoryState(db: KernelDb, tenantId: string): DirectoryState | null {
  return (
    db.get<DirectoryState>(`SELECT gated_at, rev, directory_version, directory_issued_at, directory_expires_at, applied_at FROM device_directory_state WHERE tenant_id = ?`, [tenantId]) ?? null
  );
}

/** 这个租户是否已启用“只按目录判断”。 */
export function directoryGated(db: KernelDb, tenantId: string): boolean {
  return !!db.get(`SELECT 1 AS x FROM device_directory_state WHERE tenant_id = ?`, [tenantId]);
}

/** 启用门控（幂等）。 */
export function enableDirectoryGate(db: KernelDb, tenantId: string, at: string): void {
  db.run(`INSERT OR IGNORE INTO device_directory_state (tenant_id, gated_at) VALUES (?,?)`, [tenantId, at]);
}

export function bumpDirectoryRev(db: KernelDb, tenantId: string): void {
  db.run(`UPDATE device_directory_state SET rev = rev + 1 WHERE tenant_id = ?`, [tenantId]);
}

/** 一次目录摄取完成：记下版本与签发、到期时刻。 */
export function noteDirectoryApplied(db: KernelDb, tenantId: string, o: { version: number; issuedAt: string; expiresAt: string; at: string }): void {
  db.run(`UPDATE device_directory_state SET directory_version = ?, directory_issued_at = ?, directory_expires_at = ?, applied_at = ? WHERE tenant_id = ?`, [o.version, o.issuedAt, o.expiresAt, o.at, tenantId]);
}

/**
 * 写一台设备（只给目录摄取、公钥变更确认与本机自己那一行用）。同一台设备换了密钥或归属：旧行留下、不再是现行。
 * 返回是否有变化（新设备、换钥、状态变化）。
 */
export function upsertDirectoryDevice(
  db: KernelDb,
  tenantId: string,
  cert: DeviceCertificate,
  o: { trust: DirectoryTrust; source: "self" | "directory"; status: "active" | "expired" | "revoked"; version?: number | null; at: string },
): { changed: boolean; isNew: boolean } {
  const digest = directoryKeyDigest(cert);
  const cur = db.get<{ key_digest: string; status: string; trust: string; cert_id: string; role: string; is_current: number }>(
    `SELECT key_digest, status, trust, cert_id, role, is_current FROM device_directory WHERE tenant_id = ? AND device_id = ? AND key_digest = ?`,
    [tenantId, cert.deviceId, digest],
  );
  const known = !!db.get(`SELECT 1 AS x FROM device_directory WHERE tenant_id = ? AND device_id = ?`, [tenantId, cert.deviceId]);
  if (cur) {
    // 吊销是粘滞的；账号证书换成律所根证书（管理员事后确认）是升级，反过来不降级
    const status = cur.status === "revoked" ? "revoked" : o.status;
    const trust = cur.trust === "firm_root" ? "firm_root" : o.trust;
    if (cur.status === status && cur.trust === trust && cur.cert_id === cert.certId && cur.role === cert.role && cur.is_current === 1) return { changed: false, isNew: false };
    db.run(`UPDATE device_directory SET is_current = 0 WHERE tenant_id = ? AND device_id = ? AND key_digest <> ?`, [tenantId, cert.deviceId, digest]);
    db.run(`UPDATE device_directory SET status = ?, trust = ?, cert_id = ?, cert_json = ?, role = ?, is_current = 1, directory_version = COALESCE(?, directory_version), updated_at = ? WHERE tenant_id = ? AND device_id = ? AND key_digest = ?`, [
      status,
      trust,
      cert.certId,
      JSON.stringify(cert),
      cert.role,
      o.version ?? null,
      o.at,
      tenantId,
      cert.deviceId,
      digest,
    ]);
    bumpDirectoryRev(db, tenantId);
    return { changed: true, isNew: false };
  }
  db.run(`UPDATE device_directory SET is_current = 0 WHERE tenant_id = ? AND device_id = ?`, [tenantId, cert.deviceId]);
  db.run(
    `INSERT INTO device_directory (tenant_id, device_id, key_digest, member_id, role, sign_pub_pem, enc_pub_pem, cert_id, cert_json, trust, source, status, is_current, directory_version, first_seen_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)`,
    [tenantId, cert.deviceId, digest, cert.memberId, cert.role, cert.signPublicKeyPem, cert.encPublicKeyPem, cert.certId, JSON.stringify(cert), o.trust, o.source, o.status, o.version ?? null, o.at, o.at],
  );
  bumpDirectoryRev(db, tenantId);
  return { changed: true, isNew: !known };
}

/** 本机自己的设备：不经目录，另行写入（启动时、换证时）。账号签发钥的证书如实记为 account_ca——它收不到团队事项的密钥，这是现有规则。 */
export function recordOwnDevice(db: KernelDb, tenantId: string, cert: DeviceCertificate, at = new Date().toISOString()): void {
  upsertDirectoryDevice(db, tenantId, cert, { trust: cert.issuer === "account_ca" ? "account_ca" : "firm_root", source: "self", status: "active", at });
}

/** 吊销：只改状态、不删行（按链上位置验它写过的历史事件要用）。 */
export function markDirectoryRevoked(db: KernelDb, tenantId: string, deviceId: string, at: string): void {
  const r = db.run(`UPDATE device_directory SET status = 'revoked', updated_at = ? WHERE tenant_id = ? AND device_id = ? AND status <> 'revoked'`, [at, tenantId, deviceId]);
  if (r.changes > 0) bumpDirectoryRev(db, tenantId);
}

/** 这张证书代表的设备是否合法进过目录（编号、归属成员、两把公钥逐项相同；换过钥的旧行也算）。没启用门控的租户一律算。 */
export function certInDirectory(db: KernelDb, tenantId: string, cert: DeviceCertificate): boolean {
  if (!directoryGated(db, tenantId)) return true;
  return !!db.get(`SELECT 1 AS x FROM device_directory WHERE tenant_id = ? AND device_id = ? AND key_digest = ? AND trust = 'firm_root'`, [tenantId, cert.deviceId, directoryKeyDigest(cert)]);
}

/** 设备归谁：启用门控的只按目录表现行行；没启用的按设备表。查不到 = null。 */
export function memberOfDevice(db: KernelDb, tenantId: string, deviceId: string): string | null {
  if (directoryGated(db, tenantId))
    return db.get<{ member_id: string }>(`SELECT member_id FROM device_directory WHERE tenant_id = ? AND device_id = ? AND is_current = 1 AND trust = 'firm_root'`, [tenantId, deviceId])?.member_id ?? null;
  return db.get<{ member_id: string }>(`SELECT member_id FROM devices WHERE device_id = ?`, [deviceId])?.member_id ?? null;
}

export interface WrapDevice {
  device_id: string;
  enc_pub_pem: string;
  member_id: string;
}

/**
 * 可以给哪些设备包密钥：这些成员名下、未吊销的设备（包密钥、提醒加密、“能不能接收”共用这一处）。
 * - 启用门控：目录表里的现行行、律所根签发、状态在用、不是所内节点，且不在吊销墓碑里；
 * - 没启用：照旧按本机设备表（律所自己的共享目录同步没有云端目录可对）。
 */
export function wrappableDevices(db: KernelDb, tenantId: string, users: readonly string[]): WrapDevice[] {
  if (users.length === 0) return [];
  const marks = users.map(() => "?").join(",");
  const notRevoked = `AND NOT EXISTS (SELECT 1 FROM cp_revoked_devices r WHERE r.device_id = d.device_id)`;
  if (directoryGated(db, tenantId))
    return db.all<WrapDevice>(
      `SELECT d.device_id, d.enc_pub_pem, d.member_id FROM device_directory d
        WHERE d.tenant_id = ? AND d.is_current = 1 AND d.trust = 'firm_root' AND d.status = 'active' AND d.role <> 'node' AND d.member_id IN (${marks})
          AND NOT EXISTS (SELECT 1 FROM devices x WHERE x.device_id = d.device_id AND x.status = 'revoked') ${notRevoked}
        ORDER BY d.device_id`,
      [tenantId, ...users],
    );
  return db.all<WrapDevice>(`SELECT d.device_id, d.enc_pub_pem, d.member_id FROM devices d WHERE d.tenant_id = ? AND d.status = 'active' AND d.member_id IN (${marks}) ${notRevoked} ORDER BY d.device_id`, [tenantId, ...users]);
}

/**
 * 记下一台目录里没有的设备；第一次见到返回 true（调用方据此告警一次）。已进目录的不记。
 */
export function noteUnlistedDevice(db: KernelDb, tenantId: string, cert: Pick<DeviceCertificate, "deviceId" | "memberId">, where: UnlistedWhere, at = new Date().toISOString()): boolean {
  const had = db.get<{ listed_at: string | null }>(`SELECT listed_at FROM unlisted_devices WHERE tenant_id = ? AND device_id = ?`, [tenantId, cert.deviceId]);
  if (had) {
    db.run(`UPDATE unlisted_devices SET last_seen_at = ?, listed_at = NULL WHERE tenant_id = ? AND device_id = ?`, [at, tenantId, cert.deviceId]);
    return had.listed_at !== null;
  }
  db.run(`INSERT INTO unlisted_devices (tenant_id, device_id, member_id, seen_in, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?)`, [tenantId, cert.deviceId, cert.memberId, where, at, at]);
  return true;
}

/** 目录摄取之后：已经进了目录的不再算“目录里没有的设备”。 */
export function settleUnlistedDevices(db: KernelDb, tenantId: string, at: string): void {
  db.run(
    `UPDATE unlisted_devices SET listed_at = ? WHERE tenant_id = ? AND listed_at IS NULL
        AND EXISTS (SELECT 1 FROM device_directory d WHERE d.tenant_id = unlisted_devices.tenant_id AND d.device_id = unlisted_devices.device_id AND d.trust = 'firm_root')`,
    [at, tenantId],
  );
}

export function unlistedDevices(db: KernelDb, tenantId: string): { device_id: string; member_id: string; first_seen_at: string; last_seen_at: string }[] {
  return db.all(`SELECT device_id, member_id, first_seen_at, last_seen_at FROM unlisted_devices WHERE tenant_id = ? AND listed_at IS NULL ORDER BY first_seen_at`, [tenantId]);
}

/**
 * 目录有没有机会说话：本机最近一次摄取的目录，签发时刻晚于给定时刻（留出时钟偏差）。
 * 是 = 目录已经看过这之后的情形，仍不在里面的设备就是没登记；否 = 可能只是目录还没到，先等。
 */
export function directoryNewerThan(db: KernelDb, tenantId: string, at: string, skewMs = 10 * 60_000): boolean {
  const iat = Date.parse(directoryState(db, tenantId)?.directory_issued_at ?? "");
  const t = Date.parse(at);
  return Number.isFinite(iat) && Number.isFinite(t) && iat > t + skewMs;
}

// ─── 同所电脑彼此比对目录（V55 04 §9.3 第 8 项） ───

/**
 * 记下某台电脑手里某一版目录的摘要。同一版本见到第二种摘要：有人收到的是另一份目录（控制面出错，或只对这台电脑给了假的一份）。
 * 只告警、不停用：摘要由对方自报，成员电脑可以乱报，不能据此让别人停下来。
 */
export function noteDirectoryStamp(db: KernelDb, tenantId: string, s: DirectoryStamp, deviceId: string, o: { own?: boolean; at?: string } = {}): void {
  db.run(`INSERT INTO directory_seen (tenant_id, version, digest, device_id, own, seen_at) VALUES (?,?,?,?,?,?) ON CONFLICT DO UPDATE SET own = MAX(own, excluded.own)`, [
    tenantId,
    s.version,
    s.digest,
    deviceId,
    o.own ? 1 : 0,
    o.at ?? new Date().toISOString(),
  ]);
}

/** 本机现行目录的版本与摘要：写同步段时带在段头。没有收到过目录的为空。 */
export function ownStamp(db: KernelDb, tenantId: string): { directory?: DirectoryStamp } {
  const r = db.get<DirectoryStamp>(`SELECT version, digest FROM directory_seen WHERE tenant_id = ? AND own = 1 ORDER BY version DESC LIMIT 1`, [tenantId]);
  return r ? { directory: { version: r.version, digest: r.digest } } : {};
}

export interface DirectoryConflict {
  version: number;
  mine: string;
  theirs: string;
  peer_device: string;
  seen_at: string;
}

/** 与本机同一版本、内容却不同的目录。 */
export function directoryConflicts(db: KernelDb, tenantId: string): DirectoryConflict[] {
  return db.all<DirectoryConflict>(
    `SELECT a.version, a.digest AS mine, b.digest AS theirs, b.device_id AS peer_device, b.seen_at
       FROM directory_seen a JOIN directory_seen b ON b.tenant_id = a.tenant_id AND b.version = a.version AND b.digest <> a.digest AND b.own = 0
      WHERE a.tenant_id = ? AND a.own = 1 ORDER BY b.seen_at DESC LIMIT 50`,
    [tenantId],
  );
}

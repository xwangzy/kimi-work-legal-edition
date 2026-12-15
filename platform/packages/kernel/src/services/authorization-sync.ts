/**
 * 团队共享事项的客户授权随同步（第 74 批，V48，修复 FX5；真实端到端验收 A·P2-1，迁移 0089）。
 *
 * 问题：客户授权记在事项行的五列（consent_status、basis、basis_source、basis_ref、basis_notice_version）。事项行以建事项那台电脑为准——
 * 一起办成员记录的授权只改他自己电脑上的事项行，负责人与其他成员仍是“尚未记录”，各自开跑时又被要求记一次；
 * 负责人的事项行下一次到达，记录人自己电脑上的也被改回待记录（11-28 四台实测：乙、丙 valid，甲、丁 pending）。
 *
 * 口径：团队共享事项的客户授权按**事项**记录，不按人、不按电脑——
 *   任一能写的在册成员（负责人、一起办、可签发）记录或改动客户授权，其他成员电脑在收到并核验这条记录后即按它显示与判定（显示记录人）；
 *   撤回（改回待确认）同样随同步，最新一条为准。
 *
 * 做法：
 * - 能写的成员在本机改动客户授权（matters.create / matters.update 改动了五列）之后，写一条“改动之后的授权快照”（recordAuthorization），
 *   由本机设备签名，带本机此刻的成员链链头；放进事项段“总是附带的行”，任何成员电脑原样转发。
 * - 收到的电脑逐条核验后才收（importAuthorizationRows）：属于本段事项与租户；快照合规（validateSnapshot：必须有四项；记了依据类型的
 *   必须有出处与次处理者清单版本、且“委托/保密授权”已确认；同意状态与四项一致；不收“当事人拒绝”）；记录时刻规整、不晚于本机时间 5 分钟以上；
 *   证书由律所根签发、设备编号 = 记录的电脑、证书成员 = 记录人；签名覆盖全部字段（含链头）；记录的电脑在记录时刻之前没有停用；
 *   记录人在记录时是本事项能写的在册成员（按链头的因果过去），且按本机当前成员链此刻仍是能写的在册成员（第 74 批 SR3-P2-1：链头与时刻由作者自报，
 *   被降级的人可以倒填到降级之前；此刻已不能写的一律不收，已收下的不回溯）。
 *   链头本机还没有 → 先不收（每段都带，下一段再判）。不合规的记告警、不收：宁可显示“尚未记录”，也不按伪造的记录放开 AI。
 * - 事项的客户授权 = 最新一条（按 min(记录时刻, 本机收下时刻) 取新、同刻按本机收下的先后），写回本机事项行的五列（applyCurrentAuthorization）。
 *   出站闸门、宿主事项策略、网关摘要、内核前置检查照旧只读事项行、只经 aiAuthorizedOf 判定——放开模型推理的依据只来自本机写的或核验过的记录。
 *   有授权记录的团队事项，同步来的事项行不再改这五列（sync-engine applyRow）。本机是“当事人拒绝”的旧事项不被记录改写（复核 S5-A09 口径）；
 *   记录里“转委托与次处理者”是“不适用”而本机事项端点有第三方处理者时，按待确认写回（失败关闭）。
 *
 * 残余（如实登记）：两台电脑在本机时钟差 5 分钟以内、又在这几分钟里先后改动同一事项的授权时，两台可能各认一条（同共享依据）；
 * 0.12.0 客户端改的授权不写记录（旧版本不认这张表），有记录的事项在新版本电脑上以记录为准。
 */
import { randomUUID } from "node:crypto";
import { canonicalJson, signSyncWith, verifyBytes, type DeviceCertificate } from "@zr-legal/keys";
import type { KernelDb } from "../db.ts";
import type { KernelKeyContext } from "../devices.ts";
import { certInDirectory } from "../device-directory.ts";
import { verifyCertSignature } from "../ledger-signer.ts";
import { chainView, hasChain, revokedAtOf, roleAtHeads } from "../member-log.ts";
import { BASIS_KEYS, basisCompleteOf, parseBasis } from "../egress/gate-host.ts";
import { BASIS_SOURCES, normalizeRef } from "./ai-authorization.ts";
import { WRITE_ROLES } from "./review-flow.ts";

export const AUTH_RECORD_TABLE = "matter_ai_authorizations";
export const AUTH_RECORD_V = "kwl-ai-authorization/1";
/** 客户授权在事项行上的五列（快照与写回都只动这五列）。 */
export const AUTH_COLUMNS = ["consent_status", "basis", "basis_source", "basis_ref", "basis_notice_version"] as const;
/** 导入时容许的时钟偏差：记录时刻晚于本机时间超过这么久即拒收。 */
export const AUTH_RECORD_FUTURE_SKEW_MS = 5 * 60_000;
const HEAD_RE = /^[0-9a-f]{64}$/;
const MAX_HEADS = 64;
const NOTICE_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface AuthSnapshot {
  consent_status: string;
  basis: string;
  basis_source: string | null;
  basis_ref: string | null;
  basis_notice_version: string | null;
}

export interface AuthRecordRow extends AuthSnapshot {
  record_id: string;
  matter_id: string;
  tenant_id: string;
  recorded_by: string;
  recorded_at: string;
  author_device: string;
  author_sig: string;
  author_cert: string;
  /** 记录时本机成员链的链头（规整 JSON 数组；没有链的事项为 "[]"）。 */
  chain_heads: string;
}

interface StoredAuthRecordRow extends AuthRecordRow {
  accepted_at: string;
  seq: number;
}

type Deps = { db: KernelDb; keyctx: KernelKeyContext; tenantId: string };

/** 事项行 → 五列快照（缺列按 null）。纯函数。 */
export function authSnapshotOf(m: Record<string, unknown> | null | undefined): { consent_status: string | null; basis: string | null; basis_source: string | null; basis_ref: string | null; basis_notice_version: string | null } {
  const s = (k: string) => (m && typeof m[k] === "string" ? (m[k] as string) : null);
  return { consent_status: s("consent_status"), basis: s("basis"), basis_source: s("basis_source"), basis_ref: s("basis_ref"), basis_notice_version: s("basis_notice_version") };
}

/** 两份快照的五列是否相同。纯函数。 */
export function sameAuth(a: Record<string, unknown> | null | undefined, b: Record<string, unknown> | null | undefined): boolean {
  const x = authSnapshotOf(a);
  const y = authSnapshotOf(b);
  return AUTH_COLUMNS.every((k) => x[k] === y[k]);
}

/**
 * 快照合规（导入时逐条核；本机写之前同样核，写不出不合规的记录）。不合规返回原因。纯函数。
 * - 必须有四项（没有四项的最早期事项按 consent_status 判定、不要求出处——不能借记录把它带到别的电脑上，“不放宽到无依据”）；
 *   四项的写法与事项行一致（按 BASIS_KEYS 顺序的 JSON），“委托/保密授权”不能是“不适用”；
 * - 同意状态与四项一致（四项齐 = agreed，否则 pending）；不收“当事人拒绝”（团队共享事项不能是客户要求不上云）；
 * - 没记依据类型：出处与清单版本也为空（改四项、撤回）；记了依据类型：类型是三种之一、出处非空且合规（≤200 字）、清单版本合规，
 *   且“委托/保密授权”已确认（与 basisRecordFrom 同一前提）。
 */
export function validateSnapshot(s: Partial<Record<keyof AuthSnapshot, unknown>>): string | null {
  if (typeof s.basis !== "string") return "没有四项依据";
  const b = parseBasis(s.basis);
  if (!b) return "四项依据不合规";
  if (JSON.stringify(Object.fromEntries(BASIS_KEYS.map((k) => [k, b[k]]))) !== s.basis) return "四项依据写法不合规";
  if (b.engagement === "not_applicable") return "委托/保密授权不能为“不适用”";
  const expect = basisCompleteOf({ basis: s.basis }) ? "agreed" : "pending";
  if (s.consent_status !== expect) return "同意状态与四项依据不一致";
  const src = s.basis_source ?? null;
  const ref = s.basis_ref ?? null;
  const ver = s.basis_notice_version ?? null;
  if (src === null) return ref === null && ver === null ? null : "没有依据类型却带了出处或清单版本";
  if (!(BASIS_SOURCES as readonly unknown[]).includes(src)) return "依据类型不合规";
  const r = normalizeRef(ref, "出处");
  if (!r.ok || r.value === null || r.value !== ref) return "出处不合规";
  if (typeof ver !== "string" || !NOTICE_RE.test(ver)) return "次处理者清单版本不合规";
  if (b.engagement !== "confirmed") return "委托/保密授权未确认却记了依据类型";
  return null;
}

function headsOf(v: unknown): string[] | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const a = JSON.parse(v) as unknown;
    if (!Array.isArray(a) || a.length > MAX_HEADS || !a.every((x) => typeof x === "string" && HEAD_RE.test(x))) return undefined;
    return canonicalJson([...a].sort()) === v ? (a as string[]) : undefined;
  } catch {
    return undefined;
  }
}

function payload(tenantId: string, r: Omit<AuthRecordRow, "author_sig" | "author_cert" | "tenant_id">): Uint8Array {
  return new TextEncoder().encode(
    canonicalJson({
      v: AUTH_RECORD_V,
      tenant: tenantId,
      matter_id: r.matter_id,
      record_id: r.record_id,
      consent_status: r.consent_status,
      basis: r.basis,
      basis_source: r.basis_source ?? null,
      basis_ref: r.basis_ref ?? null,
      basis_notice_version: r.basis_notice_version ?? null,
      recorded_by: r.recorded_by,
      recorded_at: r.recorded_at,
      author_device: r.author_device,
      heads: JSON.parse(r.chain_heads) as string[],
    }),
  );
}

/**
 * 本机改动客户授权之后记一条（调用方已核验：本人是能写的在册成员、事项进行中）。只记团队共享事项、事项行有四项且快照合规的；
 * 否则返回 null（个人事项不出段；没有四项的最早期写法不随同步）。写完按最新一条写回事项行（通常就是本机这一条）。
 */
export function recordAuthorization(d: Deps, args: { matterId: string; userId: string; at?: string }): AuthRecordRow | null {
  const { db, keyctx, tenantId } = d;
  const m = db.get<Record<string, unknown>>(`SELECT * FROM matters WHERE matter_id = ? AND tenant_id = ?`, [args.matterId, tenantId]);
  if (!m || m.collab_scope !== "team") return null;
  const snap = authSnapshotOf(m);
  if (validateSnapshot(snap) !== null) return null;
  const heads = hasChain(db, args.matterId) ? [...chainView(d, args.matterId).heads].sort() : [];
  const row: AuthRecordRow = {
    record_id: `aua_${randomUUID()}`,
    matter_id: args.matterId,
    tenant_id: tenantId,
    consent_status: snap.consent_status!,
    basis: snap.basis!,
    basis_source: snap.basis_source,
    basis_ref: snap.basis_ref,
    basis_notice_version: snap.basis_notice_version,
    recorded_by: args.userId,
    recorded_at: args.at ?? new Date().toISOString(),
    author_device: keyctx.device.deviceId,
    author_sig: "",
    author_cert: JSON.stringify(keyctx.device.cert),
    chain_heads: canonicalJson(heads),
  };
  row.author_sig = signSyncWith(keyctx.device.signer, payload(tenantId, row));
  insert(db, row, new Date().toISOString());
  applyCurrentAuthorization(db, args.matterId);
  return row;
}

function insert(db: KernelDb, r: AuthRecordRow, acceptedAt: string): void {
  db.run(
    `INSERT OR IGNORE INTO matter_ai_authorizations (record_id, matter_id, tenant_id, consent_status, basis, basis_source, basis_ref, basis_notice_version, recorded_by, recorded_at, author_device, author_sig, author_cert, chain_heads, accepted_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [r.record_id, r.matter_id, r.tenant_id, r.consent_status, r.basis, r.basis_source, r.basis_ref, r.basis_notice_version, r.recorded_by, r.recorded_at, r.author_device, r.author_sig, r.author_cert, r.chain_heads, acceptedAt],
  );
}

/** 排序用的时刻：min(记录时刻, 本机收下时刻)。 */
function effectiveAt(r: Pick<StoredAuthRecordRow, "recorded_at" | "accepted_at">): number {
  const rec = Date.parse(r.recorded_at);
  const acc = Date.parse(r.accepted_at);
  if (!Number.isFinite(acc)) return Number.isFinite(rec) ? rec : 0;
  return Number.isFinite(rec) ? Math.min(rec, acc) : acc;
}

/** 事项的授权记录（新的在前：按 min(记录时刻, 本机收下时刻)，同刻按本机收下的先后）。不带本机列。 */
export function authorizationRecords(db: KernelDb, matterId: string): AuthRecordRow[] {
  return db
    .all<StoredAuthRecordRow>(`SELECT *, rowid AS seq FROM matter_ai_authorizations WHERE matter_id = ?`, [matterId])
    .sort((a, b) => effectiveAt(b) - effectiveAt(a) || b.seq - a.seq)
    .map(({ accepted_at: _a, seq: _s, ...r }) => r);
}

/** 当前的授权记录（最新一条）；没有返回 null。 */
export function currentAuthorizationRecord(db: KernelDb, matterId: string): AuthRecordRow | null {
  return authorizationRecords(db, matterId)[0] ?? null;
}

/** 这个事项的客户授权是否由授权记录决定（有任何一条）：同步来的事项行不再改那五列。 */
export function authorizationGoverned(db: KernelDb, matterId: string): boolean {
  return !!db.get(`SELECT 1 AS x FROM matter_ai_authorizations WHERE matter_id = ? LIMIT 1`, [matterId]);
}

/**
 * 按最新一条授权记录写回本机事项行的五列。只写团队共享、未删除、本机不是“当事人拒绝”的事项；
 * 记录里“转委托与次处理者”是“不适用”而本机事项端点有第三方处理者（标准端点、自带密钥）时按待确认写回（失败关闭）。
 * 返回是否改了事项行。
 */
export function applyCurrentAuthorization(db: KernelDb, matterId: string): boolean {
  const cur = currentAuthorizationRecord(db, matterId);
  if (!cur) return false;
  const m = db.get<Record<string, unknown>>(`SELECT collab_scope, lifecycle, model_endpoint, consent_status, basis, basis_source, basis_ref, basis_notice_version FROM matters WHERE matter_id = ?`, [matterId]);
  if (!m || m.collab_scope !== "team" || m.lifecycle === "purged" || m.consent_status === "refused") return false;
  let next: AuthSnapshot = { consent_status: cur.consent_status, basis: cur.basis, basis_source: cur.basis_source, basis_ref: cur.basis_ref, basis_notice_version: cur.basis_notice_version };
  const b = parseBasis(next.basis);
  if (b && b.subprocessor === "not_applicable" && m.model_endpoint !== "private" && m.model_endpoint !== "none") {
    next = { consent_status: "pending", basis: JSON.stringify(Object.fromEntries(BASIS_KEYS.map((k) => [k, k === "subprocessor" ? "pending" : b[k]]))), basis_source: null, basis_ref: null, basis_notice_version: null };
  }
  if (sameAuth(m, next as unknown as Record<string, unknown>)) return false;
  db.run(`UPDATE matters SET consent_status = ?, basis = ?, basis_source = ?, basis_ref = ?, basis_notice_version = ? WHERE matter_id = ?`, [
    next.consent_status,
    next.basis,
    next.basis_source,
    next.basis_ref,
    next.basis_notice_version,
    matterId,
  ]);
  return true;
}

/** 导出：这个事项的全部授权记录（总是附带的行——行数很少；迟到加入的同事也能拿到）。本机收下时刻不随同步。 */
export function authorizationExportRows(db: KernelDb, matterId: string): AuthRecordRow[] {
  return db.all<AuthRecordRow>(
    `SELECT record_id, matter_id, tenant_id, consent_status, basis, basis_source, basis_ref, basis_notice_version, recorded_by, recorded_at, author_device, author_sig, author_cert, chain_heads
       FROM matter_ai_authorizations WHERE matter_id = ? ORDER BY recorded_at, record_id`,
    [matterId],
  );
}

/**
 * 摄取：逐条核验后才收（规则见文件头），收下之后按最新一条写回事项行。
 * 返回收下的条数与事项行是否因此改变（调用方据此重报网关摘要）。
 */
export function importAuthorizationRows(d: Deps, matterId: string, rows: readonly Record<string, unknown>[], ctx: { warnings: string[] }): { applied: number; changed: boolean } {
  const { db, keyctx, tenantId } = d;
  let applied = 0;
  const now = Date.now();
  const view = hasChain(db, matterId) ? chainView(d, matterId) : null;
  for (const raw of rows) {
    const r = raw as Partial<AuthRecordRow>;
    const id = String(r.record_id ?? "");
    const bad = (why: string) => ctx.warnings.push(`ai_authorization_rejected:${matterId}/${id.slice(0, 16)}（${why}）`);
    if (!/^aua_[0-9a-f-]{36}$/.test(id) || r.matter_id !== matterId || r.tenant_id !== tenantId) {
      bad("事项或租户不符");
      continue;
    }
    if (db.get(`SELECT 1 AS x FROM matter_ai_authorizations WHERE record_id = ?`, [id])) continue;
    const why = validateSnapshot(r);
    if (why) {
      bad(why);
      continue;
    }
    if (typeof r.recorded_by !== "string" || typeof r.recorded_at !== "string" || typeof r.author_device !== "string" || typeof r.author_sig !== "string" || typeof r.author_cert !== "string") {
      bad("字段不全");
      continue;
    }
    const heads = headsOf(r.chain_heads);
    const t = Date.parse(r.recorded_at);
    if (heads === undefined || !Number.isFinite(t) || new Date(t).toISOString() !== r.recorded_at) {
      bad("字段不合规");
      continue;
    }
    if (t > now + AUTH_RECORD_FUTURE_SKEW_MS) {
      bad("记录时刻晚于本机时间");
      continue;
    }
    let cert: DeviceCertificate | null = null;
    try {
      cert = JSON.parse(r.author_cert) as DeviceCertificate;
    } catch {
      cert = null;
    }
    if (!cert || cert.deviceId !== r.author_device || cert.memberId !== r.recorded_by || !verifyCertSignature(cert, keyctx.firm.rootPublicKeyPem) || !certInDirectory(db, tenantId, cert)) {
      bad("证书核验不通过");
      continue;
    }
    const row = {
      record_id: id,
      matter_id: matterId,
      tenant_id: tenantId,
      consent_status: r.consent_status!,
      basis: r.basis!,
      basis_source: r.basis_source ?? null,
      basis_ref: r.basis_ref ?? null,
      basis_notice_version: r.basis_notice_version ?? null,
      recorded_by: r.recorded_by,
      recorded_at: r.recorded_at,
      author_device: r.author_device,
      author_sig: r.author_sig,
      author_cert: r.author_cert,
      chain_heads: r.chain_heads!,
    } satisfies AuthRecordRow;
    if (!verifyBytes(cert.signPublicKeyPem, payload(tenantId, row), row.author_sig)) {
      bad("签名核验不通过");
      continue;
    }
    const revokedAt = revokedAtOf(db, row.author_device);
    if (revokedAt && Date.parse(revokedAt) <= t) {
      bad("记录的电脑当时已停用");
      continue;
    }
    const who = writerAtRecording(db, matterId, view, row.recorded_by, heads, row.recorded_at);
    if (who === "pending") {
      ctx.warnings.push(`ai_authorization_pending:${matterId}/${id.slice(0, 16)}`);
      continue;
    }
    if (who !== "ok") {
      bad(who.why);
      continue;
    }
    insert(db, row, new Date(now).toISOString());
    applied += 1;
  }
  const changed = applied > 0 ? applyCurrentAuthorization(db, matterId) : false;
  return { applied, changed };
}

/**
 * 记录人在记录时是不是本事项能写的在册成员（负责人、一起办、可签发；只看与服务成员不算）。
 * - 有成员链：按链头的因果过去（链头为空 = 记录时本机还没有链，按成员链起点）；另按本机当前成员链，记录人此刻已不能写（改为只看、移出）→ 不收（SR3-P2-1）。
 * - 没有成员链（未锚定的旧团队事项）：本机在册成员行。
 */
function writerAtRecording(db: KernelDb, matterId: string, view: ReturnType<typeof chainView> | null, user: string, heads: string[], at: string): "ok" | "pending" | { why: string } {
  if (!view) {
    const role = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matterId, user])?.matter_role;
    return role && WRITE_ROLES.has(role) ? "ok" : { why: "记录人不是这个事项能写的在册成员" };
  }
  if (!view.root) return "pending";
  const r = roleAtHeads(view, heads.length > 0 ? heads : [view.root.id], user);
  if (!r.known) return "pending";
  if (!r.role || !WRITE_ROLES.has(r.role)) return { why: "记录时记录人不是这个事项能写的成员" };
  // 第 74 批（SR3-P2-1）：再按本机**当前**成员链，记录人此刻仍须是能写的在册成员——链头与记录时刻都由作者自报，被改为只看 / 移出的人
  // 可以把两者倒填到降级之前（原来只在“决定他现角色的链上事件写于记录之前”时才拒，倒填即可绕过）。已收下的不回溯（只管导入）。
  const cur = view.members.get(user);
  if (!(cur?.role && WRITE_ROLES.has(cur.role))) return { why: "记录人现在已不是这个事项能写的成员（已被移出或改为只看），不收他的授权记录" };
  return "ok";
}

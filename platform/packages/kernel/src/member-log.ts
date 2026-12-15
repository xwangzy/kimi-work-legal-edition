/**
 * 带因果链的成员日志（第 12 批；设计见 docs/第12批-成员日志设计.md）。
 *
 * 每个团队事项一条成员事件的有向无环图：事件由作者设备签名、引用作者写它时本机的链头（前序事件编号）、带按事项合并的逻辑时钟。
 * 接收方存下签名与证书核验通过的全部事件，每次变化后确定性地重算“有效集”（与到达顺序无关）：
 * - 起点（genesis / anchor）每个事项只有一个，本机已有起点时不切换到别的起点（防抢占）；
 * - 作者资格按该事件的**因果过去**投影判断（是未移出的负责人）；
 * - 吊销按链上位置：作者设备已吊销时，只有被在用设备写的有效事件引用过（是其祖先）的才有效；已有吊销标记（mark）之后其余的拒收；
 * - 成员关系 = 有效集的投影（每人取“最新的并发集合”，并发时移出优先）；`matter_members` 只是投影；
 * - 纪元由链上事件声明（纪元号 + 签发者 + 密钥指纹 + 各包裹摘要），同号分叉按 (lamport, 事件编号) 最小者胜出；包裹按声明的摘要落库。
 * 本模块只读写本机库，不碰介质；介质收发见 sync-engine.ts。
 */
import { createHash } from "node:crypto";
import { canonicalJson, generateMatterKey, signSyncWith, unwrapMatterKey, verifyBytes, type DeviceCertificate } from "@zr-legal/keys";
import type { KernelDb } from "./db.ts";
import type { KernelKeyContext } from "./devices.ts";
import { DomainError } from "@zr-legal/domain";
import { deviceTombstoned, verifyCertSignature } from "./ledger-signer.ts";
import { departedMembers } from "./services/departed.ts";
import { certInDirectory, directoryGated, directoryNewerThan, memberOfDevice, wrappableDevices, type WrapDevice } from "./device-directory.ts";
import { wrapForEscrow, wrapForMembers } from "./key-wrap.ts";

export interface ChainDeps {
  db: KernelDb;
  keyctx: KernelKeyContext;
  tenantId: string;
}

export const MEMBER_EVENT_V = "kwl-member-event/1";
export const MEMBER_EVENTS_TABLE = "member_events";
const ROLES = new Set(["owner", "editor", "reviewer", "issuer", "viewer"]);
const ID_RE = /^[0-9a-f]{64}$/;
const NAME_RE = /^[A-Za-z0-9_.:@-]{1,200}$/;
/** 一个事件最多引用的前序（链头）个数。 */
const MAX_PREV = 64;
/** 一个事件最多声明的包裹个数（设备 + 恢复托管）。 */
const MAX_WRAPS = 512;

/**
 * 第 74 批（D-330 第 2 条）：deleted = 负责人删除事项的声明（作者须是因果过去里的在册负责人，同其他非起点事件；body 为空对象；不改成员与纪元）。
 * 它不写进本机成员链、不随同步段发出（事项随即被擦除）：只作删除声明交给中继、由同事电脑核验（deleteStatementOf / verifyDeleteStatement）。
 * 0.12.0 内核不认这一种类：段里真出现时按核验不通过计数、告警（member_event_rejected），不崩、不影响同一段的其他事件——见 impl-FX1 进度。
 */
export type EventKind = "genesis" | "anchor" | "member" | "rekey" | "wrap" | "mark" | "control" | "deleted";

/** 新纪元声明：纪元号、密钥指纹、各包裹密文的摘要（设备编号或 recovery → 摘要）。 */
export interface KeyDecl {
  epoch: number;
  fp: string | null;
  wraps: Record<string, string>;
  /** 轮换时特意排除的设备（恢复轮换的吊销候选；复核 S12B-09：自动补包裹跳过它们）。 */
  excluded?: string[];
}

export interface MemberEventPayload {
  v: typeof MEMBER_EVENT_V;
  tenant: string;
  matter_id: string;
  kind: EventKind;
  prev: string[];
  lamport: number;
  author_device: string;
  at: string;
  body: Record<string, unknown>;
}

export interface StoredEvent {
  id: string;
  p: MemberEventPayload;
  sig: string;
  certJson: string;
  member: string;
  /** 本机收下（或写下）的时刻：吊销标记只固定在设备被吊销之前收下的事件。 */
  received: string;
}

/** 同步段里的一行（段体内，随事项密钥加密）。 */
export interface MemberEventRow {
  event_id: string;
  payload: string;
  sig: string;
  author_cert: string;
}

function sha256Hex(s: string | Uint8Array): string {
  return createHash("sha256").update(s).digest("hex");
}

/** 事项密钥指纹（域分隔；只用来核对“这把密钥是不是链上声明的那把”）。 */
export function keyFingerprint(key: Uint8Array): string {
  return createHash("sha256").update("kwl-matter-key-fp/1").update(key).digest("hex").slice(0, 32);
}

/** 包裹密文的摘要（链上声明的就是它）。 */
export function wrapDigest(wrapped: string): string {
  return sha256Hex(`kwl-matter-wrap/1\n${wrapped}`);
}

function eventIdOf(p: MemberEventPayload): string {
  return sha256Hex(canonicalJson(p));
}

function sigBytes(id: string): Uint8Array {
  return new TextEncoder().encode(`${MEMBER_EVENT_V}\n${id}`);
}

function nowIso(): string {
  return new Date().toISOString();
}

// ─── 存储 ───

export function hasChain(db: KernelDb, matterId: string): boolean {
  return !!db.get(`SELECT 1 AS x FROM member_chain WHERE matter_id = ? AND root_id IS NOT NULL`, [matterId]);
}

/** 本机被要求重新引导该事项（下一次收到的链按首同步规则采用）。 */
export function rebootstrapPending(db: KernelDb, matterId: string): boolean {
  return !!db.get(`SELECT 1 AS x FROM member_chain WHERE matter_id = ? AND root_id IS NULL`, [matterId]);
}

function loadEvents(db: KernelDb, matterId: string): StoredEvent[] {
  return db
    .all<{ event_id: string; payload: string; sig: string; author_cert: string; author_member: string; received_at: string }>(
      `SELECT event_id, payload, sig, author_cert, author_member, received_at FROM member_events WHERE matter_id = ?`,
      [matterId],
    )
    .map((r) => ({ id: r.event_id, p: JSON.parse(r.payload) as MemberEventPayload, sig: r.sig, certJson: r.author_cert, member: r.author_member, received: r.received_at }));
}

/**
 * 段里的成员事件行导出形态：只转发有效的，以及作者按本机投影是在册负责人的待定事件（复核 S12A-05、S12B-07：拒收的、
 * 成员或所内任意设备签的缺前序事件不转发——否则被全员无限转发）。
 */
export function exportEventRows(deps: ChainDeps, matterId: string): MemberEventRow[] {
  const rows = deps.db.all<MemberEventRow>(`SELECT event_id, payload, sig, author_cert FROM member_events WHERE matter_id = ? ORDER BY lamport, event_id`, [matterId]);
  if (rows.length === 0 || !hasChain(deps.db, matterId)) return rows;
  const v = chainView(deps, matterId);
  return rows.filter((r) => {
    const st = v.status.get(r.event_id);
    if (st?.s === "valid") return true;
    if (st?.s !== "pending") return false;
    const e = v.events.get(r.event_id)!;
    // V55 G0⑧：作者设备不在本机目录里的事件不转发——同事的电脑自己会按他那份目录判；后代同理
    if (st.why === "author_unlisted" || causedByUnlisted(v, e)) return false;
    return v.members.get(e.member)?.role === "owner" || st.why === "revoked_unvouched";
  });
}

/** 每个事项本机最多存的成员事件条数（复核 S12B-07：成员可以签大量无效事件；超过后只收作者是在册负责人的）。 */
export const MAX_EVENTS_PER_MATTER = 5000;
/** 每个事项本机最多存的成员事件字节数（载荷 + 证书）。 */
export const MAX_EVENT_BYTES_PER_MATTER = 32 * 1024 * 1024;

function insertEvent(db: KernelDb, e: StoredEvent, viaMember: string | null): boolean {
  const r = db.run(
    `INSERT OR IGNORE INTO member_events (event_id, matter_id, lamport, kind, author_device, author_member, payload, sig, author_cert, via_member, received_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [e.id, e.p.matter_id, e.p.lamport, e.p.kind, e.p.author_device, e.member, canonicalJson(e.p), e.sig, e.certJson, viaMember, e.received],
  );
  return r.changes > 0;
}

// ─── 核验（形状、编号、证书、签名） ───

function isKeyDecl(x: unknown, allowNullFp: boolean): x is KeyDecl {
  const k = x as KeyDecl;
  if (!k || typeof k !== "object" || !Number.isSafeInteger(k.epoch) || k.epoch < 1) return false;
  if (!(typeof k.fp === "string" ? /^[0-9a-f]{32}$/.test(k.fp) : allowNullFp && k.fp === null)) return false;
  if (k.excluded !== undefined && !(Array.isArray(k.excluded) && k.excluded.length <= MAX_WRAPS && k.excluded.every((d) => typeof d === "string" && NAME_RE.test(d)))) return false;
  return isWraps(k.wraps);
}

function isWraps(w: unknown): w is Record<string, string> {
  if (!w || typeof w !== "object" || Array.isArray(w)) return false;
  const ents = Object.entries(w as Record<string, unknown>);
  return ents.length <= MAX_WRAPS && ents.every(([d, h]) => NAME_RE.test(d) && typeof h === "string" && ID_RE.test(h));
}

function bodyShapeOk(p: MemberEventPayload): boolean {
  const b = p.body;
  if (!b || typeof b !== "object" || Array.isArray(b)) return false;
  const members = (x: unknown, allowRemoved: boolean) =>
    Array.isArray(x) &&
    x.length >= 1 &&
    x.length <= 2048 &&
    x.every((m) => m && typeof m === "object" && NAME_RE.test(String((m as any).user)) && ROLES.has(String((m as any).role)) && (allowRemoved ? typeof (m as any).removed === "boolean" : (m as any).removed === undefined)) &&
    new Set(x.map((m) => (m as any).user)).size === x.length;
  switch (p.kind) {
    case "genesis":
      return NAME_RE.test(String(b.creator)) && members(b.members, false) && (b.members as any[]).every((m) => m.role === "owner") && isKeyDecl(b.key, false) && (b.key as KeyDecl).epoch === 1;
    case "anchor":
      return (
        members(b.members, true) &&
        isKeyDecl(b.key, false) &&
        (b.legacy === undefined || (Array.isArray(b.legacy) && b.legacy.length <= 1024 && b.legacy.every((k) => isKeyDecl(k, true) && k.epoch < (b.key as KeyDecl).epoch)))
      );
    case "member":
      return (
        NAME_RE.test(String(b.user)) &&
        (b.role === null || ROLES.has(String(b.role))) &&
        (b.key === undefined || isKeyDecl(b.key, false)) &&
        (b.wraps === undefined || (!!b.wraps && typeof b.wraps === "object" && Number.isSafeInteger((b.wraps as any).epoch) && isWraps((b.wraps as any).wraps)))
      );
    case "rekey":
      return isKeyDecl(b.key, false) && typeof b.reason === "string" && b.reason.length <= 300;
    case "wrap":
      return !!b.wraps && typeof b.wraps === "object" && Number.isSafeInteger((b.wraps as any).epoch) && isWraps((b.wraps as any).wraps);
    case "mark":
      return NAME_RE.test(String(b.device));
    case "control":
      return NAME_RE.test(String(b.to));
    case "deleted":
      return Object.keys(b).length === 0;
    default:
      return false;
  }
}

/**
 * 段里收到的一行成员事件：形状、编号（= 载荷摘要）、作者证书（律所根签发、设备编号对得上）、签名都对才返回。
 * 只说明“这条事件确由所内这台设备签发”；它在链上是否有效由 chainView 判断。
 */
export function verifyEventRow(deps: ChainDeps, matterId: string, raw: unknown): StoredEvent | null {
  const r = raw as MemberEventRow;
  if (!r || typeof r.event_id !== "string" || typeof r.payload !== "string" || typeof r.sig !== "string" || typeof r.author_cert !== "string") return null;
  if (r.payload.length > 256 * 1024 || r.author_cert.length > 16 * 1024) return null;
  let p: MemberEventPayload;
  let cert: DeviceCertificate;
  try {
    p = JSON.parse(r.payload) as MemberEventPayload;
    cert = JSON.parse(r.author_cert) as DeviceCertificate;
  } catch {
    return null;
  }
  if (!p || p.v !== MEMBER_EVENT_V || p.tenant !== deps.tenantId || p.matter_id !== matterId) return null;
  if (!["genesis", "anchor", "member", "rekey", "wrap", "mark", "control", "deleted"].includes(p.kind)) return null;
  if (!Array.isArray(p.prev) || p.prev.length > MAX_PREV || p.prev.some((x) => typeof x !== "string" || !ID_RE.test(x))) return null;
  if (new Set(p.prev).size !== p.prev.length || [...p.prev].sort().join() !== p.prev.join()) return null;
  if (!Number.isSafeInteger(p.lamport) || p.lamport < 1 || typeof p.at !== "string" || typeof p.author_device !== "string") return null;
  if (!bodyShapeOk(p)) return null;
  // 按种类收紧单条体积（复核 S12B-25/38）：按解析后的规范形态量，成员、包裹追加、标记与移交事件不超过 64 KiB（起点与轮换另按 256 KiB）
  if (["member", "wrap", "mark", "control", "deleted"].includes(p.kind) && canonicalJson(p).length > 64 * 1024) return null;
  if (eventIdOf(p) !== r.event_id) return null;
  if (!cert || cert.deviceId !== p.author_device || !verifyCertSignature(cert, deps.keyctx.firm.rootPublicKeyPem)) return null;
  if (!verifyBytes(cert.signPublicKeyPem, sigBytes(r.event_id), r.sig)) return null;
  return { id: r.event_id, p, sig: r.sig, certJson: r.author_cert, member: cert.memberId, received: nowIso() };
}

/** 收到的成员事件行入库（核验通过的；已有的忽略）。返回新存下的条数。 */
export function storeIncomingEvents(deps: ChainDeps, matterId: string, rows: unknown[], viaMember: string): { stored: number; bad: number } {
  let stored = 0;
  let bad = 0;
  const agg = deps.db.get<{ n: number; b: number | null }>(`SELECT COUNT(*) AS n, SUM(length(payload) + length(author_cert)) AS b FROM member_events WHERE matter_id = ?`, [matterId]);
  let count = agg?.n ?? 0;
  let bytes = agg?.b ?? 0;
  for (const raw of rows) {
    const e = verifyEventRow(deps, matterId, raw);
    if (!e) {
      bad += 1;
      continue;
    }
    // 条数或字节数超过上限后只收在册负责人写的（复核 S12B-25：也按字节数）
    if ((count >= MAX_EVENTS_PER_MATTER || bytes >= MAX_EVENT_BYTES_PER_MATTER) && !deps.db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND matter_role = 'owner' AND removed_at IS NULL`, [matterId, e.member])) {
      bad += 1;
      continue;
    }
    count += 1;
    bytes += canonicalJson(e.p).length + e.certJson.length;
    if (insertEvent(deps.db, e, viaMember)) stored += 1;
  }
  return { stored, bad };
}

// ─── 有效集与投影 ───

export type EventStatus = { s: "valid" } | { s: "pending"; why: "missing_parents" | "revoked_unvouched" | "parent_pending" | "author_unlisted" } | { s: "rejected"; why: string };

export interface MemberState {
  role: string | null;
  decider: StoredEvent;
  /** 链上给过他的最后一个角色（按先后；已移出时作投影行的角色，确定、与本机旧行无关）。 */
  lastRole: string;
}

export interface EpochInfo {
  winner: StoredEvent;
  decl: KeyDecl;
  losers: StoredEvent[];
  /** 该纪元落库认可的包裹：设备（或 recovery）→ 包裹摘要的集合。 */
  wraps: Map<string, Set<string>>;
}

export interface ChainView {
  root: StoredEvent | null;
  events: Map<string, StoredEvent>;
  status: Map<string, EventStatus>;
  anc: Map<string, Set<string>>;
  /** 有效事件，按 (lamport, 编号) 先后。 */
  valid: StoredEvent[];
  heads: string[];
  members: Map<string, MemberState>;
  epochs: Map<number, EpochInfo>;
  maxEpoch: number;
  /** 链上最近一次控制成员移交的接收者（只作显示；中继是准绳）。 */
  controlTo: string | null;
  foreignRoots: StoredEvent[];
  /** 有效、但其中的纪元声明与包裹不算的事件（作者被并发降级的报复事件）。 */
  keyIgnored: Set<string>;
}

const order = (a: StoredEvent, b: StoredEvent) => a.p.lamport - b.p.lamport || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function isRootKind(k: EventKind): boolean {
  return k === "genesis" || k === "anchor";
}

/** 有效事件集合（按先后）的成员投影：每人取最新的并发集合，其中有移出即已移出，否则取最晚者的角色。 */
function project(evs: StoredEvent[], anc: Map<string, Set<string>>): Map<string, MemberState> {
  const about = new Map<string, { e: StoredEvent; role: string | null }[]>();
  const push = (u: string, e: StoredEvent, role: string | null) => {
    const l = about.get(u) ?? [];
    l.push({ e, role });
    about.set(u, l);
  };
  for (const e of evs) {
    if (isRootKind(e.p.kind)) for (const m of e.p.body.members as { user: string; role: string; removed?: boolean }[]) push(m.user, e, m.removed ? null : m.role);
    else if (e.p.kind === "member") push(String(e.p.body.user), e, (e.p.body.role as string | null) ?? null);
  }
  const out = new Map<string, MemberState>();
  for (const [u, items] of about) {
    const maximal = items.filter((x) => !items.some((y) => y.e.id !== x.e.id && anc.get(y.e.id)?.has(x.e.id)));
    const roled = items.filter((x) => x.role !== null).sort((a, b) => order(a.e, b.e));
    const lastRole = roled.length > 0 ? roled[roled.length - 1]!.role! : "viewer";
    const removal = maximal.filter((x) => x.role === null).sort((a, b) => order(a.e, b.e));
    if (removal.length > 0) {
      out.set(u, { role: null, decider: removal[removal.length - 1]!.e, lastRole });
      continue;
    }
    const last = maximal.sort((a, b) => order(a.e, b.e))[maximal.length - 1]!;
    out.set(u, { role: last.role, decider: last.e, lastRole });
  }
  return out;
}

function deviceRevoked(db: KernelDb, deviceId: string): boolean {
  return !!db.get(`SELECT 1 AS x FROM devices WHERE device_id = ? AND status = 'revoked'`, [deviceId]) || deviceTombstoned(db, deviceId);
}

/** 设备被吊销的时刻（本机吊销记录与控制面墓碑取较早者；不知道时为 null）。 */
export function revokedAtOf(db: KernelDb, deviceId: string): string | null {
  const a = db.get<{ t: string | null }>(`SELECT revoked_at AS t FROM devices WHERE device_id = ? AND status = 'revoked'`, [deviceId])?.t ?? null;
  // 墓碑可能有多条：全部取出、规范化之后再取最早（第五轮复核 S12A-31/S12A-18 残留：SQL 里按字符串取 MIN 发生在规范化之前）
  const bs = db.all<{ t: string | null }>(`SELECT revoked_at AS t FROM cp_revoked_devices WHERE device_id = ?`, [deviceId]).map((r) => r.t);
  // 只认合格的时刻（复核 S12A-18：墓碑时刻不合格时不用）
  // 规范成 UTC 再比较（第四轮复核 S12A-18：带时区偏移的时刻按字符串比较会错）
  return [a, ...bs].filter((x): x is string => !!x && Number.isFinite(Date.parse(x))).map((x) => new Date(x).toISOString()).sort()[0] ?? null;
}

/**
 * 重算有效集（确定性）。`liveBefore`：设备 → 时刻，该设备写的、本机在此时刻之前收下的事件按“未吊销”对待
 * （负责人写吊销标记时用：把本机在设备被吊销之前收下的事件固定下来）。
 */
export function chainView(deps: ChainDeps, matterId: string, opts: { liveBefore?: Map<string, string> } = {}): ChainView {
  const { db } = deps;
  // 缓存（导出每 5 秒对每个团队事项都要看链）：链、起点与吊销状态都没变时复用；带 liveBefore 的不缓存
  if (!opts.liveBefore) {
    const key = viewKey(db, matterId);
    let per = viewCache.get(db);
    if (!per) viewCache.set(db, (per = new Map()));
    const hit = per.get(matterId);
    if (hit && hit.key === key) return hit.view;
    const view = computeView(deps, matterId, opts);
    per.set(matterId, { key, view });
    return view;
  }
  return computeView(deps, matterId, opts);
}

/** 链视图缓存（按库、按事项）。视图只读，调用方不改。 */
const viewCache = new WeakMap<KernelDb, Map<string, { key: string; view: ChainView }>>();

function viewKey(db: KernelDb, matterId: string): string {
  // 条数 + 最后写入的那一行（rowid 最大者）的编号：回滚后再写入的是另一条事件，编号不同（复核 S12B-04：原先按收下时刻，本机时钟回拨时命中过期视图）
  const ev = db.get<{ n: number; r: string | null }>(
    `SELECT COUNT(*) AS n, (SELECT event_id FROM member_events WHERE matter_id = ? ORDER BY rowid DESC LIMIT 1) AS r FROM member_events WHERE matter_id = ?`,
    [matterId, matterId],
  );
  const ch = db.get<{ root_id: string | null; adopted_at: string }>(`SELECT root_id, adopted_at FROM member_chain WHERE matter_id = ?`, [matterId]);
  // 起点与采用时刻都进键（复核 S12B-18：重新引导后重新采用同一起点时也换键）
  const root = `${ch?.root_id ?? ""}@${ch?.adopted_at ?? ""}`;
  const rv = db.get<{ a: number; b: number }>(`SELECT (SELECT COUNT(*) FROM devices WHERE status = 'revoked') AS a, (SELECT COUNT(*) FROM cp_revoked_devices) AS b`, []);
  // V55 G0⑧：设备目录表有变化（目录后来到了、吊销、换钥）即重算——作者设备在不在目录里决定事件是有效还是待定
  const dir = db.get<{ r: number | null }>(`SELECT SUM(rev + 1) AS r FROM device_directory_state`, [])?.r ?? 0;
  return `${root}|${ev?.n ?? 0}|${ev?.r ?? ""}|${rv?.a ?? 0}|${rv?.b ?? 0}|${dir}`;
}

/**
 * V55 G0⑧：成员事件的作者设备须在本机设备目录表里，且证书与表里一致（设备编号、归属成员、两把公钥）。
 * 只验律所根的签名不够：持根私钥的人可以离线签一张冒充事项负责人的证书，不进目录、没有通知，写一条“加人”，负责人的电脑同步后会自动把密钥补包给被加的人。
 * 核对放在有效性判定里，不放在入库核验（verifyEventRow）里——被拒的事件不存、目录后来到了也不会重算，而成员电脑的目录落后于链上事件是常态。
 */
function authorListed(deps: ChainDeps, e: StoredEvent): boolean {
  let cert: DeviceCertificate;
  try {
    cert = JSON.parse(e.certJson) as DeviceCertificate;
  } catch {
    return false;
  }
  return certInDirectory(deps.db, deps.tenantId, cert);
}

/** 这条待定事件是不是因为某个祖先的作者设备不在目录里才待定（待定事件没有祖先集，沿前序走）。 */
function causedByUnlisted(v: ChainView, e: StoredEvent): boolean {
  const seen = new Set<string>();
  const todo = [e.id];
  while (todo.length > 0) {
    const id = todo.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const st = v.status.get(id);
    if (st?.s !== "pending") continue;
    if (st.why === "author_unlisted") return true;
    todo.push(...(v.events.get(id)?.p.prev ?? []));
  }
  return false;
}

function computeView(deps: ChainDeps, matterId: string, opts: { liveBefore?: Map<string, string> }): ChainView {
  const { db } = deps;
  const rootId = db.get<{ root_id: string | null }>(`SELECT root_id FROM member_chain WHERE matter_id = ?`, [matterId])?.root_id ?? null;
  const all = loadEvents(db, matterId).sort(order);
  const events = new Map(all.map((e) => [e.id, e]));
  const status = new Map<string, EventStatus>();
  const anc = new Map<string, Set<string>>();
  const root = rootId ? (events.get(rootId) ?? null) : null;
  const foreignRoots: StoredEvent[] = [];
  const view: ChainView = { root, events, status, anc, valid: [], heads: [], members: new Map(), epochs: new Map(), maxEpoch: 0, controlTo: null, foreignRoots, keyIgnored: new Set() };
  if (!root) {
    for (const e of all) status.set(e.id, { s: "pending", why: "missing_parents" });
    return view;
  }
  // 第一遍：结构、作者资格、纪元号（假定所有设备都在用）
  const gated = directoryGated(db, deps.tenantId);
  const tentative: StoredEvent[] = [];
  const projMemo = new Map<string, Map<string, MemberState>>();
  for (const e of all) {
    if (e.id === root.id) {
      status.set(e.id, { s: "valid" });
      anc.set(e.id, new Set());
      tentative.push(e);
      continue;
    }
    if (isRootKind(e.p.kind)) {
      status.set(e.id, { s: "rejected", why: "foreign_root" });
      foreignRoots.push(e);
      continue;
    }
    if (e.p.prev.length === 0) {
      status.set(e.id, { s: "rejected", why: "no_prev" });
      continue;
    }
    let st: EventStatus | null = null;
    let maxL = 0;
    for (const pid of e.p.prev) {
      const pe = events.get(pid);
      if (!pe) {
        st ??= { s: "pending", why: "missing_parents" };
        continue;
      }
      maxL = Math.max(maxL, pe.p.lamport);
      const ps = status.get(pid);
      if (!ps) st = { s: "rejected", why: "bad_lamport" }; // 前序的 lamport 不比它小（排序后尚未处理）
      else if (ps.s === "rejected") st = { s: "rejected", why: "parent_rejected" };
      else if (ps.s === "pending" && st?.s !== "rejected") st = { s: "pending", why: ps.why === "missing_parents" ? "missing_parents" : "parent_pending" };
    }
    if (!st && e.p.lamport !== maxL + 1) st = { s: "rejected", why: "bad_lamport" };
    if (st) {
      status.set(e.id, st);
      continue;
    }
    const a = new Set<string>();
    for (const pid of e.p.prev) {
      a.add(pid);
      for (const x of anc.get(pid)!) a.add(x);
    }
    anc.set(e.id, a);
    const past = tentative.filter((x) => a.has(x.id));
    const key = [...a].sort().join();
    let proj = projMemo.get(key);
    if (!proj) projMemo.set(key, (proj = project(past, anc)));
    if (proj.get(e.member)?.role !== "owner") {
      status.set(e.id, { s: "rejected", why: "author_not_owner" });
      continue;
    }
    // 新纪元须高于因果过去里声明过的全部纪元；追加包裹须落在因果过去里声明过的纪元上
    const pastMax = Math.max(0, ...past.flatMap((x) => declsOf(x).map((d) => d.epoch)));
    const k = e.p.body.key as KeyDecl | undefined;
    if (k && k.epoch <= pastMax) {
      status.set(e.id, { s: "rejected", why: "epoch_not_newer" });
      continue;
    }
    const w = e.p.body.wraps as { epoch: number } | undefined;
    if (w && !past.some((x) => declsOf(x).some((d) => d.epoch === w.epoch))) {
      status.set(e.id, { s: "rejected", why: "wraps_epoch_undeclared" });
      continue;
    }
    // V55 G0⑧：结构与作者资格都成立，但作者设备不在目录里——待定，不进成员关系、不据此移出任何人；每次目录摄取之后重算。
    // 起点不在此列：本机已采用的起点照旧，新采用的起点在 rootAcceptable 里核
    if (gated && !authorListed(deps, e)) {
      status.set(e.id, { s: "pending", why: "author_unlisted" });
      continue;
    }
    status.set(e.id, { s: "valid" });
    tentative.push(e);
  }
  // 第二遍：吊销按链上位置（根事件不受影响——它的有效性在采用时确定）。被吊销设备 d 写的事件 x：
  // ① 本机在吊销时刻之前收下的照收（复核 S12B-06）；
  // ② 否则须有未吊销设备写的事件 v 认可：x 是 v 的祖先，且 v 的因果过去里没有给 d 的在用标记、或 x 在其中某条标记的祖先里
  //    （复核 S12A-09：标记的“链上位置”——不知道吊销的负责人设备在标记之后写的事件，不能替标记之后才出现的 x 担保）；
  // ③ 链上有给 d 的在用标记 → 拒收，没有 → 待定。“在用”与“认可”同一判据：作者设备未吊销（复核 S12B-35）。
  // 是否吊销只看本机的吊销记录与控制面墓碑——链上的标记本身不算吊销依据（第四轮复核 S12A-19/S12B-43：否则任何负责人、
  // 包括正被移出的负责人，给在用同事的设备写一条标记就能撤销对方的移出；本机还不知道吊销的窗口登记为残余）
  const localRevoked = new Map<string, boolean>();
  const isLocallyRevoked = (dev: string) => {
    let v = localRevoked.get(dev);
    if (v === undefined) localRevoked.set(dev, (v = deviceRevoked(db, dev)));
    return v;
  };
  const liveMarks = new Map<string, StoredEvent[]>();
  for (const x of tentative) {
    if (x.p.kind !== "mark" || isLocallyRevoked(x.p.author_device)) continue;
    const d = String(x.p.body.device);
    const l = liveMarks.get(d) ?? [];
    l.push(x);
    liveMarks.set(d, l);
  }
  const liveMemo = new Map<string, { revoked: boolean; at: string | null }>();
  const devState = (dev: string) => {
    let v = liveMemo.get(dev);
    if (v === undefined) {
      const revoked = isLocallyRevoked(dev);
      liveMemo.set(dev, (v = { revoked, at: revoked ? (opts.liveBefore?.get(dev) ?? revokedAtOf(db, dev)) : null }));
    }
    return v;
  };
  const isLive = (e: StoredEvent) => {
    const st = devState(e.p.author_device);
    return !st.revoked || (!!st.at && e.received < st.at);
  };
  /** v 替哪些被吊销设备的事件担保（按标记位置）。 */
  const vouchesFrom = (v: StoredEvent, into: Set<string>) => {
    const a = anc.get(v.id)!;
    for (const xid of a) {
      const x = events.get(xid)!;
      if (!devState(x.p.author_device).revoked) continue;
      const ms = (liveMarks.get(x.p.author_device) ?? []).filter((m) => m.id === v.id || a.has(m.id));
      if (ms.length === 0 || ms.some((m) => m.id !== v.id ? anc.get(m.id)!.has(xid) : a.has(xid))) into.add(xid);
    }
  };
  const withDescendants = (seed: Map<string, EventStatus>, among: StoredEvent[]) => {
    for (const e of among) {
      if (seed.has(e.id)) continue;
      for (const x of anc.get(e.id) ?? []) {
        const b = seed.get(x);
        if (b) {
          seed.set(e.id, b.s === "rejected" ? { s: "rejected", why: "parent_rejected" } : { s: "pending", why: "parent_pending" });
          break;
        }
      }
    }
  };
  /** 第二遍：被吊销设备的事件，按给定的认可者集合判（null = 全部未吊销设备写的事件）。 */
  const revocationPass = (vouchers: Set<string> | null) => {
    const vouched = new Set<string>();
    for (const v of tentative) if (!devState(v.p.author_device).revoked && (!vouchers || vouchers.has(v.id))) vouchesFrom(v, vouched);
    const nb = new Map<string, EventStatus>();
    for (const e of tentative) {
      if (e.id === root.id || isLive(e) || vouched.has(e.id)) continue;
      nb.set(e.id, liveMarks.has(e.p.author_device) ? { s: "rejected", why: "revoked_after_mark" } : { s: "pending", why: "revoked_unvouched" });
    }
    withDescendants(nb, tentative);
    return nb;
  };
  // 第三遍：移出优先于被移出者的并发操作——最终不是负责人的成员，他写的、与降级或移出他的事件并发（互不为祖先）的事件拒收，后代随之。
  // 例外（报复）：把“降级他的那个人”降为非负责人，或移出已不是负责人的他——互相降级时两条都成立（失败即关闭，复核 S12A-02）；
  // 这类事件里的纪元声明与包裹一律不算（复核 S12B-23）。迭代到不动点（复核 S12B-01），至多 8 轮；不收敛（循环降级，复核 S12B-19）时
  // 取保守结果：全部降级都成立，被降级者与之并发的其他事件（真正的降级除外，复核 S12B-34）一律拒收
  const demotionsOf = (set: StoredEvent[]) => {
    const p = project(set, anc);
    const out = new Map<string, StoredEvent[]>();
    for (const e of set) {
      if (e.p.kind !== "member") continue;
      const u = String(e.p.body.user);
      if (e.p.body.role === "owner" || p.get(u)?.role === "owner") continue;
      const l = out.get(u) ?? [];
      l.push(e);
      out.set(u, l);
    }
    return out;
  };
  const concurrent = (x: StoredEvent, y: StoredEvent) => x.id !== y.id && !anc.get(x.id)!.has(y.id) && !anc.get(y.id)!.has(x.id);
  const ownerInPast = (e: StoredEvent, user: string) => {
    const a = anc.get(e.id)!;
    return project(tentative.filter((x) => a.has(x.id)), anc).get(user)?.role === "owner";
  };
  // 报复另须“看见了降级者在降级之前的全部作为”（第五轮复核 S12A-26：否则被降级者把报复的前序选在降级者另一条事件之前，
  // 那条事件按“移出优先”被拒收、降级他的事件作为后代一并失效——他仍是负责人）。普通的互相降级双方历史相同，两条照样都成立
  // 以降级者对他的第一次降级为准（先降级、再移出的两步里，第二步晚于报复本就看不到）
  const sawPrior = (e: StoredEvent, d: StoredEvent) => {
    const ad = anc.get(d.id)!;
    let first = d;
    for (const x of ad) {
      const xe = events.get(x)!;
      if (xe.member === d.member && xe.p.kind === "member" && String(xe.p.body.user) === e.member && xe.p.body.role !== "owner" && anc.get(first.id)!.has(x)) first = xe;
    }
    const ae = anc.get(e.id)!;
    for (const x of anc.get(first.id)!) if (events.get(x)!.member === d.member && !ae.has(x)) return false;
    return true;
  };
  const retaliation = (e: StoredEvent, d: StoredEvent) =>
    e.p.kind === "member" &&
    String(e.p.body.user) === d.member &&
    e.p.body.role !== "owner" &&
    (typeof e.p.body.role === "string" || (e.p.body.role === null && !ownerInPast(e, d.member))) &&
    sawPrior(e, d);
  const pass3 = (allBase: StoredEvent[]) => {
    // 先剔除“没看见降级者此前作为”的反向降级（第五轮复核 S12A-26）：Y 对 X 的降级 e 与 X 对 Y 的降级 d 并发，而 e 的因果过去里缺少
    // X 在 d 之前的事件——e 不算降级、直接拒收（否则它会让 X 那些事件按“移出优先”被拒，d 作为后代一并失效）
    const pre = new Map<string, EventStatus>();
    const trueDemotion = (e: StoredEvent) => e.p.kind === "member" && e.p.body.role !== "owner" && ownerInPast(e, String(e.p.body.user));
    const dems = allBase.filter(trueDemotion);
    for (const e of dems) {
      for (const d of dems) {
        if (String(e.p.body.user) !== d.member || String(d.p.body.user) !== e.member || !concurrent(e, d)) continue;
        if (!sawPrior(e, d)) pre.set(e.id, { s: "rejected", why: "author_demoted_concurrently" });
        // 第三位负责人看到 d 之后已对这两人之一做过成员操作，e 却不在其因果过去里：不再成立（第五轮复核 S12A-28：
        // 冲突解除之后，被降级者再补写一条报复就能重新制造冲突、或在解除者的决定之后悄悄降级对方）
        else if (allBase.some((v) => v.p.kind === "member" && (String(v.p.body.user) === e.member || String(v.p.body.user) === d.member) &&
          v.member !== e.member && v.member !== d.member && ownerInPast(v, v.member) && anc.get(v.id)!.has(d.id) && !anc.get(v.id)!.has(e.id)))
          pre.set(e.id, { s: "rejected", why: "author_demoted_concurrently" });
      }
    }
    withDescendants(pre, allBase);
    const base = allBase.filter((e) => !pre.has(e.id));
    const judge = (demotions: Map<string, StoredEvent[]>, exemptDemotions: boolean) => {
      const nb = new Map<string, EventStatus>();
      for (const e of base) {
        if (e.id === root.id) continue;
        const ds = demotions.get(e.member);
        if (!ds) continue;
        if (exemptDemotions && e.p.kind === "member" && typeof e.p.body.role === "string" && e.p.body.role !== "owner" && ownerInPast(e, String(e.p.body.user))) continue;
        if (ds.some((d) => concurrent(e, d) && !retaliation(e, d))) nb.set(e.id, { s: "rejected", why: "author_demoted_concurrently" });
      }
      withDescendants(nb, base);
      return nb;
    };
    let alive = base;
    for (let iter = 0; iter < 8; iter++) {
      const nb = judge(demotionsOf(alive), false);
      const next = base.filter((e) => !nb.has(e.id));
      if (next.length === alive.length && next.every((e, i) => e.id === alive[i]!.id)) return new Map([...pre, ...nb]);
      alive = next;
    }
    return new Map([...pre, ...judge(demotionsOf(base), true)]);
  };
  // 第二、三遍合起来迭代（复核 S12A-14/23、S12B-49）：认可只算上一轮最终成立的事件；第三遍据以拒收的降级若改判不成立，它造成的拒收随之撤回。至多 4 轮
  let bad = new Map<string, EventStatus>();
  let vouchers: Set<string> | null = null;
  for (let round = 0; round < 4; round++) {
    const b2 = revocationPass(vouchers);
    const b3 = pass3(tentative.filter((e) => !b2.has(e.id)));
    bad = new Map([...b2, ...b3]);
    const next = new Set(tentative.filter((e) => !bad.has(e.id) && !devState(e.p.author_device).revoked).map((e) => e.id));
    const prev = vouchers ?? new Set(tentative.filter((e) => !devState(e.p.author_device).revoked).map((e) => e.id));
    if (next.size === prev.size && [...next].every((id) => prev.has(id))) break;
    vouchers = next;
  }
  for (const [id, st] of bad) status.set(id, st);
  view.valid = tentative.filter((e) => !bad.has(e.id));
  const covered = new Set<string>();
  for (const e of view.valid) for (const x of anc.get(e.id)!) covered.add(x);
  view.heads = view.valid.filter((e) => !covered.has(e.id)).map((e) => e.id).sort();
  view.members = project(view.valid, anc);
  // 作者有与之并发、且成立的降级的事件（只剩报复的降级与保守结果里的降级）：其中的纪元声明与包裹不算（复核 S12B-23）
  const finalDemotions = demotionsOf(view.valid);
  for (const e of view.valid) if (e.id !== root.id && finalDemotions.get(e.member)?.some((d) => concurrent(e, d))) view.keyIgnored.add(e.id);
  // 纪元：胜者 = 同号声明里 (lamport, 编号) 最小者，与之后的成员变化无关（复核 S12B-03：原先“作者此刻仍是负责人的优先”，
  // 胜者作者之后被正常降级时胜者翻转，已无人持有新胜者的密钥；被移出者并发的轮换已由第三遍拒收）；包裹 = 胜者声明 + 因果过去含胜者的追加
  const decls: { e: StoredEvent; d: KeyDecl }[] = [];
  for (const e of view.valid) if (!view.keyIgnored.has(e.id)) for (const d of declsOf(e)) decls.push({ e, d });
  decls.sort((a, b) => order(a.e, b.e));
  for (const { e, d } of decls) {
    const cur = view.epochs.get(d.epoch);
    if (!cur) {
      view.epochs.set(d.epoch, { winner: e, decl: d, losers: [], wraps: new Map(Object.entries(d.wraps).map(([k, v]) => [k, new Set([v])])) });
    } else if (cur.winner.id !== e.id) cur.losers.push(e);
    view.maxEpoch = Math.max(view.maxEpoch, d.epoch);
  }
  for (const e of view.valid) {
    const w = e.p.body.wraps as { epoch: number; wraps: Record<string, string> } | undefined;
    if (!w || view.keyIgnored.has(e.id)) continue;
    const ep = view.epochs.get(w.epoch);
    if (!ep || !(anc.get(e.id)!.has(ep.winner.id) || ep.winner.id === e.id)) continue;
    for (const [dev, h] of Object.entries(w.wraps)) {
      const s = ep.wraps.get(dev) ?? new Set<string>();
      s.add(h);
      ep.wraps.set(dev, s);
    }
  }
  const ctl = view.valid.filter((e) => e.p.kind === "control");
  view.controlTo = ctl.length > 0 ? String(ctl[ctl.length - 1]!.p.body.to) : null;
  return view;
}

/** 一个事件声明的纪元（新纪元；锚定事件另带升级前的旧纪元）。 */
function declsOf(e: StoredEvent): KeyDecl[] {
  const out: KeyDecl[] = [];
  const k = e.p.body.key as KeyDecl | undefined;
  if (k) out.push(k);
  if (e.p.kind === "anchor" && Array.isArray(e.p.body.legacy)) out.push(...(e.p.body.legacy as KeyDecl[]));
  return out;
}

/** 链上声明认可这一包裹（纪元胜者的声明或其后的追加里有这台设备的这一摘要）。 */
export function wrapDeclared(view: ChainView, epoch: number, wrappedFor: string, wrapped: string): boolean {
  return !!view.epochs.get(epoch)?.wraps.get(wrappedFor)?.has(wrapDigest(wrapped));
}

// ─── 投影写回 ───

/** 把链的投影写回 matter_members（链模式下它只是投影；作者签名列置空）。不在投影里的本机行标为已移出。 */
export function applyProjection(deps: ChainDeps, matterId: string, view: ChainView): void {
  const { db, tenantId } = deps;
  if (!view.root) return;
  // 会暂停发出的待定事件（被吊销设备写的待定、作者是在册负责人的缺前序）涉及的成员：投影要把他移出或查无此人时，本机行先不动
  // （复核 S12B-06：不据待定把人从本机移出——移出会触发本机数据擦除）；加人、改角色与成立的移出照常写回（复核 S12B-21：
  // 原先任意待定事件都冻结整行，成员伪造一条缺前序事件就能让负责人移不掉人）
  const h = chainHealth(deps, matterId, view);
  const named = (evs: StoredEvent[], into: Set<string>) => {
    for (const e of evs) {
      if (e.p.kind === "member") into.add(String(e.p.body.user));
      if (isRootKind(e.p.kind)) for (const m of (e.p.body.members as { user: string }[]) ?? []) into.add(m.user);
    }
    return into;
  };
  // V55 G0⑧：作者设备不在目录里的事件同一口径，但只在“目录还没来得及说话”时拦移出——目录看过仍不在的，伪造一条就不能让负责人移不掉人
  const pendingUsers = named([...h.pendingRevoked, ...h.pendingMissing, ...(h.unlistedWaiting ? h.pendingUnlisted : [])], new Set<string>());
  // 只在待定的这类事件里出现过的人：本机行原样留着，不当作“查无此人”移出（移出会触发本机擦除，擦除只凭成立的移出事件）
  const unlistedUsers = named(h.pendingUnlisted, new Set<string>());
  // 互相降级或移出、尚无第三位负责人处置的两人：不据此把他们从本机移出（复核 S12B-33：否则移出者本机被擦除；内容由告警暂停）
  for (const [a, b] of h.memberConflict) {
    pendingUsers.add(a);
    pendingUsers.add(b);
  }
  for (const [user, st] of view.members) {
    if (st.role === null && pendingUsers.has(user)) continue;
    const d = st.decider;
    db.run(`INSERT OR IGNORE INTO users (user_id, tenant_id, display_name) VALUES (?,?,?)`, [user, tenantId, user]);
    const local = db.get<{ matter_role: string; removed_at: string | null; author_device: string; row_lamport: number }>(
      `SELECT matter_role, removed_at, author_device, row_lamport FROM matter_members WHERE matter_id = ? AND user_id = ?`,
      [matterId, user],
    );
    const role = st.role ?? st.lastRole;
    const removedAt = st.role === null ? (local?.removed_at ?? d.p.at) : null;
    const removedL = st.role === null ? d.p.lamport : null;
    if (local && local.matter_role === role && (local.removed_at === null) === (removedAt === null) && local.author_device === d.p.author_device && local.row_lamport === d.p.lamport) continue;
    if (local) {
      db.run(
        `UPDATE matter_members SET matter_role = ?, added_by = ?, removed_at = ?, removed_lamport = ?, author_device = ?, row_lamport = ?, author_sig = NULL, author_cert = NULL,
           added_at = CASE WHEN removed_at IS NOT NULL AND ? IS NULL THEN ? ELSE added_at END
         WHERE matter_id = ? AND user_id = ?`,
        [role, d.member, removedAt, removedL, d.p.author_device, d.p.lamport, removedAt, nowIso(), matterId, user],
      );
    } else {
      db.run(
        `INSERT INTO matter_members (matter_id, user_id, matter_role, added_by, removed_at, removed_lamport, author_device, row_lamport) VALUES (?,?,?,?,?,?,?,?)`,
        [matterId, user, role, d.member, removedAt, removedL, d.p.author_device, d.p.lamport],
      );
    }
  }
  // 起点没有列出、链上也从未出现的本机行：按已移出处理（锚定者的成员关系为准）。
  // 例外是本机用户自己的行：链上出现过、只是加他的事件不成立（被拒收）时不动（第五轮复核 S12A-26 第 3 条：本机行被标为已移出
  // 即触发本机擦除，擦除只凭成立的移出事件）。他不在投影里，轮换与补包裹都按投影，不会包给他
  const self = deps.keyctx?.device.cert.memberId;
  const selfNamed = !!self && [...view.events.values()].some((e) => e.p.kind === "member" && String(e.p.body.user) === self);
  for (const r of db.all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND removed_at IS NULL`, [matterId])) {
    if (view.members.has(r.user_id) || pendingUsers.has(r.user_id) || unlistedUsers.has(r.user_id) || (r.user_id === self && selfNamed)) continue;
    db.run(`UPDATE matter_members SET removed_at = ?, removed_lamport = ?, author_sig = NULL, author_cert = NULL WHERE matter_id = ? AND user_id = ?`, [nowIso(), view.root.p.lamport, matterId, r.user_id]);
  }
}

// ─── 起点 ───

/**
 * 采用起点（本机还没有起点时）。本机已有起点时**一律不切换**（复核 S12A-01：同一作者编号更小的起点也不换——被移出的创建者可以再签一个）。
 * `bootstrap`：本机还没有这个事项（不看本机成员行）；否则（含“本机重新引导”，复核 S12A-03）作者须是本机成员行里在册的负责人。
 * `candidates`：只考虑这些事件（本段带来的起点——首同步与重新引导时不从以前存下的、可能是伪造的起点里挑）。
 * - genesis：作者成员 = creator，本机有事项行时另须 = 事项行的创建者；
 * - anchor：作者在锚定里列为在册负责人。
 */
export function adoptRoot(deps: ChainDeps, matterId: string, bootstrap: boolean, candidates?: Set<string>): StoredEvent | null {
  const { db } = deps;
  const current = db.get<{ root_id: string | null }>(`SELECT root_id FROM member_chain WHERE matter_id = ?`, [matterId]);
  if (current?.root_id) return loadEvents(db, matterId).find((e) => e.id === current.root_id) ?? null;
  const dismissed = new Set(db.all<{ event_id: string }>(`SELECT event_id FROM member_dismissed_roots WHERE matter_id = ?`, [matterId]).map((r) => r.event_id));
  const rows = loadEvents(db, matterId)
    .filter((e) => isRootKind(e.p.kind) && e.p.prev.length === 0 && e.p.lamport === 1 && (!candidates || candidates.has(e.id)) && !dismissed.has(e.id))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const e of rows) {
    if (!rootAcceptable(deps, matterId, e, bootstrap)) continue;
    db.run(`INSERT INTO member_chain (matter_id, root_id, adopted_at) VALUES (?,?,?) ON CONFLICT(matter_id) DO UPDATE SET root_id = excluded.root_id, adopted_at = excluded.adopted_at`, [matterId, e.id, nowIso()]);
    return e;
  }
  return null;
}

function rootAcceptable(deps: ChainDeps, matterId: string, e: StoredEvent, bootstrap: boolean): boolean {
  const { db } = deps;
  // V55 G0⑧：起点的作者设备同样须在设备目录里；目录还没到的，首同步延后、之后再试
  if (!authorListed(deps, e)) return false;
  const b = e.p.body as { creator?: string; members: { user: string; role: string; removed?: boolean }[] };
  if (e.p.kind === "genesis") {
    if (e.member !== b.creator) return false;
    const createdBy = db.get<{ created_by: string }>(`SELECT created_by FROM matters WHERE matter_id = ?`, [matterId])?.created_by;
    if (createdBy && createdBy !== b.creator) return false;
  }
  else if (!b.members.some((m) => m.user === e.member && m.role === "owner" && !m.removed)) return false;
  if (bootstrap) return true;
  return !!db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND matter_role = 'owner' AND removed_at IS NULL`, [matterId, e.member]);
}

// ─── 写事件（本机） ───

/** 本机写一条事件（引用当前链头）。调用方须已确认本机成员是负责人（链会再按因果过去核一次）。 */
export function writeEvent(deps: ChainDeps, matterId: string, kind: EventKind, body: Record<string, unknown>, view?: ChainView): StoredEvent {
  const { db, keyctx, tenantId } = deps;
  const v = view ?? chainView(deps, matterId);
  const prev = isRootKind(kind) ? [] : [...v.heads].sort();
  if (!isRootKind(kind) && prev.length === 0) throw new Error(`事项 ${matterId} 的成员链没有可引用的链头`);
  const lamport = isRootKind(kind) ? 1 : Math.max(...prev.map((id) => v.events.get(id)!.p.lamport)) + 1;
  const p: MemberEventPayload = { v: MEMBER_EVENT_V, tenant: tenantId, matter_id: matterId, kind, prev, lamport, author_device: keyctx.device.deviceId, at: nowIso(), body };
  const id = eventIdOf(p);
  const e: StoredEvent = { id, p, sig: signSyncWith(keyctx.device.signer, sigBytes(id)), certJson: JSON.stringify(keyctx.device.cert), member: keyctx.device.cert.memberId, received: nowIso() };
  insertEvent(db, e, null);
  if (isRootKind(kind)) {
    db.run(`INSERT INTO member_chain (matter_id, root_id, adopted_at) VALUES (?,?,?) ON CONFLICT(matter_id) DO UPDATE SET root_id = excluded.root_id, adopted_at = excluded.adopted_at`, [matterId, id, nowIso()]);
    return e;
  }
  // 写完即按链核一次（复核 S12B-01/02：原先链上不成立的变更 API 照样返回成功、本机还用它的新纪元加密，别人永远收不到）：
  // 不成立就删掉这一条并抛错——调用方的事务回滚（连同本机已写的包裹），接口如实返回失败
  const st = chainView(deps, matterId).status.get(id);
  if (st?.s !== "valid") {
    db.run(`DELETE FROM member_events WHERE event_id = ?`, [id]);
    // 第 73 批（D-310）：律师层的话；链上不成立的原因代码放 detail
    throw new DomainError("conflict", "这次调整同事没有生效：多半是你的负责人身份已被另一位负责人取消，请同步后再看", 409, { reason: "member_event_invalid", why: st ? st.why : "unknown" });
  }
  return e;
}

/** 本机库里该事项某纪元全部包裹的摘要（设备或 recovery → 摘要）。 */
function localWraps(db: KernelDb, matterId: string, epoch: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of db.all<{ wrapped_for: string; wrapped_key: string }>(`SELECT wrapped_for, wrapped_key FROM matter_keys WHERE matter_id = ? AND epoch = ?`, [matterId, epoch])) {
    out[r.wrapped_for] = wrapDigest(r.wrapped_key);
  }
  return out;
}

function ownKey(deps: ChainDeps, matterId: string, epoch: number): Uint8Array | null {
  const row = deps.db.get<{ wrapped_key: string }>(`SELECT wrapped_key FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`, [matterId, epoch, deps.keyctx.device.deviceId]);
  if (!row) return null;
  try {
    return unwrapMatterKey(row.wrapped_key, deps.keyctx.device.keys.encPrivateKeyPem);
  } catch {
    return null;
  }
}

/** 新建团队事项时的起点（纪元 1 的包裹已写入本机库）。 */
export function writeGenesis(deps: ChainDeps, matterId: string, creator: string, matterKey: Uint8Array): StoredEvent {
  const e = writeEvent(deps, matterId, "genesis", { creator, members: [{ user: creator, role: "owner" }], key: { epoch: 1, fp: keyFingerprint(matterKey), wraps: localWraps(deps.db, matterId, 1) } });
  applyProjection(deps, matterId, chainView(deps, matterId));
  return e;
}

/**
 * 存量事项锚定：本机在册负责人把现有成员关系（含已移出的）与当前纪元（及本机持有的旧纪元）重新签署一次，作为链的起点。
 * 本机没有当前纪元的密钥时不锚定（返回 null）。
 */
export function writeAnchor(deps: ChainDeps, matterId: string): StoredEvent | null {
  const { db } = deps;
  const members = db.all<{ user_id: string; matter_role: string; removed_at: string | null }>(`SELECT user_id, matter_role, removed_at FROM matter_members WHERE matter_id = ? ORDER BY user_id`, [matterId]);
  if (!members.some((m) => m.user_id === deps.keyctx.device.cert.memberId && m.matter_role === "owner" && !m.removed_at)) return null;
  const epoch = db.get<{ e: number | null }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ? AND wrapped_for = ?`, [matterId, deps.keyctx.device.deviceId])?.e ?? null;
  if (!epoch) return null;
  const key = ownKey(deps, matterId, epoch);
  if (!key) return null;
  const legacy: KeyDecl[] = [];
  for (const r of db.all<{ epoch: number }>(`SELECT DISTINCT epoch FROM matter_keys WHERE matter_id = ? AND epoch < ? ORDER BY epoch`, [matterId, epoch])) {
    const k = ownKey(deps, matterId, r.epoch);
    legacy.push({ epoch: r.epoch, fp: k ? keyFingerprint(k) : null, wraps: localWraps(db, matterId, r.epoch) });
  }
  const e = writeEvent(deps, matterId, "anchor", {
    members: members.map((m) => ({ user: m.user_id, role: m.matter_role, removed: !!m.removed_at })),
    key: { epoch, fp: keyFingerprint(key), wraps: localWraps(db, matterId, epoch) },
    ...(legacy.length > 0 ? { legacy } : {}),
  });
  applyProjection(deps, matterId, chainView(deps, matterId));
  return e;
}

/** 链模式下当前纪元（链上声明的最高纪元；本机持有面向自己包裹的最高纪元另见 sync-engine）。 */
export function chainEpoch(view: ChainView): number {
  return view.maxEpoch;
}

/**
 * 可以收新密钥的成员。
 * 第 74 批（D-313）：已离开团队的成员（见 services/departed.ts；本机用户自己除外）不算。V55 第 8 项：只认签名的离开名单——
 * 同事名单不是签名文件，改得动它的人就能让一位在岗的同事收不到新密钥——
 * 轮换、加人改角色、补包裹都不再包给他的电脑，自动处置者也不选他（defaultRotator）。只收紧、可逆：重新启用后补包裹恢复。
 */
function keyRecipients(deps: ChainDeps, users: string[]): string[] {
  if (users.length === 0) return [];
  const gone = departedMembers(deps.db, deps.keyctx?.keysDir, deps.tenantId, { self: deps.keyctx?.device.cert.memberId ?? null });
  return gone.size > 0 ? users.filter((u) => !gone.get(u)?.signed) : users;
}

/** 在用、未吊销、登记在设备目录里的设备（V55 G0⑧：选设备只认目录表，见 device-directory.ts）。 */
function liveDevicesOf(deps: ChainDeps, users: string[]): WrapDevice[] {
  return wrappableDevices(deps.db, deps.tenantId, keyRecipients(deps, users));
}

/**
 * 轮换到新纪元（链模式）：新密钥只包裹给投影里未移出成员的在用设备（减去 exclude）+ 恢复托管；新纪元号高于链上与本机见过的全部纪元。
 * `memberChange` 给出时与成员变更写在同一事件里（移出即轮换）。在调用方的事务里执行。
 */
export function rotateChainKey(
  deps: ChainDeps,
  matterId: string,
  o: { reason: string; exclude?: Set<string>; memberChange?: { user: string; role: string | null } },
): { epoch: number; wrapped: number; event: StoredEvent } {
  const { db, keyctx, tenantId } = deps;
  writeDueMarks(deps, matterId);
  const view = chainView(deps, matterId);
  const localMax = db.get<{ e: number | null }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ?`, [matterId])?.e ?? 0;
  const epoch = Math.max(view.maxEpoch, localMax) + 1;
  const members = new Map([...view.members].map(([u, s]) => [u, s.role]));
  if (o.memberChange) members.set(o.memberChange.user, o.memberChange.role);
  const users = [...members].filter(([, r]) => r !== null).map(([u]) => u);
  const everExcluded = excludedDevices(view);
  const key = generateMatterKey();
  const devices = wrapForMembers(db, tenantId, keyRecipients(deps, users), key, { skip: (d) => !!o.exclude?.has(d) || everExcluded.has(d) });
  for (const d of devices) db.run(`INSERT OR REPLACE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [matterId, epoch, d.device_id, d.wrapped_key]);
  db.run(`INSERT OR REPLACE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,'recovery',?)`, [matterId, epoch, wrapForEscrow(key, keyctx.firm)]);
  db.run(`INSERT OR IGNORE INTO key_epochs (scope, scope_id, epoch, reason) VALUES ('matter', ?, ?, ?)`, [matterId, epoch, o.reason.slice(0, 300)]);
  const decl: KeyDecl = { epoch, fp: keyFingerprint(key), wraps: localWraps(db, matterId, epoch), ...(o.exclude && o.exclude.size > 0 ? { excluded: [...o.exclude].sort() } : {}) };
  const event = o.memberChange
    ? writeEvent(deps, matterId, "member", { user: o.memberChange.user, role: o.memberChange.role, key: decl }, view)
    : writeEvent(deps, matterId, "rekey", { key: decl, reason: o.reason.slice(0, 300) }, view);
  // 轮换出新纪元：本机的纪元告警随之解除（并发轮换的出路，沿用第七轮 S11B-55）
  db.run(`DELETE FROM sync_alerts WHERE matter_id = ? AND kind IN ('epoch_conflict', 'epoch_superseded', 'rekey_needed')`, [matterId]);
  applyProjection(deps, matterId, chainView(deps, matterId));
  return { epoch, wrapped: devices.length, event };
}

/**
 * 加人或改角色（链模式）：成员事件带对方在用设备在当前纪元的包裹（本机须持有当前纪元密钥）。在调用方的事务里执行。
 */
export function addOrUpdateMember(deps: ChainDeps, matterId: string, user: string, role: string): { epoch: number; wrapped: number } {
  const { db, keyctx, tenantId } = deps;
  writeDueMarks(deps, matterId);
  const view = chainView(deps, matterId);
  // 链上没有可用纪元时不包（第四轮复核 S12B-50：不退回非链上的纪元），由处置者补包裹
  const enc = chainEncryptEpoch(deps, matterId, view);
  const epoch = enc ?? ownEpoch(db, matterId, keyctx.device.deviceId);
  // 本机这把落选（等胜者的包裹期间）：不用它包给新设备、也不在链上声明（复核 S12B-11）
  const key = enc !== null && ownKeyIsWinner(deps, matterId, view, epoch) ? ownKey(deps, matterId, epoch) : null;
  const excluded = excludedDevices(view);
  const wraps: Record<string, string> = {};
  let wrapped = 0;
  if (key) {
    const reuse = (dev: string): string | null => {
      const w = db.get<{ wrapped_key: string }>(`SELECT wrapped_key FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`, [matterId, epoch, dev])?.wrapped_key;
      return w && wrapDeclared(view, epoch, dev, w) ? w : null;
    };
    for (const d of wrapForMembers(db, tenantId, keyRecipients(deps, [user]), key, { skip: (x) => excluded.has(x), reuse })) {
      const w = d.wrapped_key;
      wrapped += 1;
      db.run(`INSERT OR REPLACE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [matterId, epoch, d.device_id, w]);
      if (!wrapDeclared(view, epoch, d.device_id, w)) wraps[d.device_id] = wrapDigest(w);
    }
  }
  writeEvent(deps, matterId, "member", { user, role, ...(Object.keys(wraps).length > 0 ? { wraps: { epoch, wraps } } : {}) }, view);
  applyProjection(deps, matterId, chainView(deps, matterId));
  return { epoch, wrapped };
}

/**
 * 链模式下本机加密用的纪元：链上已声明、本机持有胜者密钥的最高纪元（复核 S12B-02/20：本机写过、链上不成立的轮换不用，也不删——它可能重新成立）。
 * 没有则 null。
 */
export function chainEncryptEpoch(deps: ChainDeps, matterId: string, view?: ChainView): number | null {
  const v = view ?? chainView(deps, matterId);
  const eps = [...v.epochs.keys()].sort((a, b) => b - a);
  for (const e of eps) {
    const k = ownKey(deps, matterId, e);
    if (!k) continue;
    const fp = v.epochs.get(e)!.decl.fp;
    if (!fp || keyFingerprint(k) === fp) return e;
  }
  return null;
}

/** 链上所有成立的纪元声明里特意排除的设备（复核 S12B-22：此后的加人、改角色、轮换与补包裹都不再包给它们）。 */
export function excludedDevices(view: ChainView): Set<string> {
  const out = new Set<string>();
  for (const info of view.epochs.values()) for (const d of info.decl.excluded ?? []) out.add(d);
  return out;
}

/** 本机持有面向自己包裹的最高纪元。 */
function ownEpoch(db: KernelDb, matterId: string, deviceId: string): number {
  return db.get<{ e: number | null }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ? AND wrapped_for = ?`, [matterId, deviceId])?.e ?? 1;
}

// ─── 收包裹 ───

/**
 * 链模式下段里的包裹行落库：链上声明认可的才收；面向本机的另须解开后指纹 = 该纪元胜出声明的指纹（旧纪元没有指纹的只看摘要）。
 * 本机已有该纪元的另一把（分叉的输家）且收到胜者的 → 替换，返回 replacedSelf（调用方据此重发本机写的内容）。
 */
export function acceptKeyRows(
  deps: ChainDeps,
  matterId: string,
  view: ChainView,
  keyRows: { matter_id: string; epoch: number; wrapped_for: string; wrapped_key: string; created_at?: string }[],
): { stored: number; replacedSelf: number[] } {
  const { db, keyctx } = deps;
  const me = keyctx.device.deviceId;
  let stored = 0;
  const replacedSelf: number[] = [];
  for (const kr of keyRows) {
    if (kr.matter_id !== matterId || !Number.isSafeInteger(kr.epoch) || kr.epoch < 1 || typeof kr.wrapped_key !== "string") continue;
    if (!wrapDeclared(view, kr.epoch, kr.wrapped_for, kr.wrapped_key)) continue;
    const fp = view.epochs.get(kr.epoch)!.decl.fp;
    if (kr.wrapped_for === me && fp) {
      let k: Uint8Array | null = null;
      try {
        k = unwrapMatterKey(kr.wrapped_key, keyctx.device.keys.encPrivateKeyPem);
      } catch {
        k = null;
      }
      if (!k || keyFingerprint(k) !== fp) continue;
    }
    const had = db.get<{ wrapped_key: string }>(`SELECT wrapped_key FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`, [matterId, kr.epoch, kr.wrapped_for]);
    if (had?.wrapped_key === kr.wrapped_key) continue;
    if (had) {
      // 本机已有的那一行：链上认可（面向本机的另核指纹）就不换
      if (kr.wrapped_for === me) {
        const k = ownKey(deps, matterId, kr.epoch);
        if (k && (!fp || keyFingerprint(k) === fp)) continue;
      } else if (wrapDeclared(view, kr.epoch, kr.wrapped_for, had.wrapped_key)) continue;
      // 原先那把留进历史（第四轮复核 S12A-24/S12B-44：用它封过的材料块仍要解得开、导出前按段的纪元重封）
      db.run(`INSERT OR IGNORE INTO matter_key_history (matter_id, epoch, wrapped_for, wrapped_key, replaced_at) VALUES (?,?,?,?,?)`, [matterId, kr.epoch, kr.wrapped_for, had.wrapped_key, nowIso()]);
      db.run(`UPDATE matter_keys SET wrapped_key = ? WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`, [kr.wrapped_key, matterId, kr.epoch, kr.wrapped_for]);
      if (kr.wrapped_for === me) replacedSelf.push(kr.epoch);
      stored += 1;
      continue;
    }
    db.run(`INSERT INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key, created_at) VALUES (?,?,?,?,?)`, [matterId, kr.epoch, kr.wrapped_for, kr.wrapped_key, kr.created_at ?? nowIso()]);
    stored += 1;
  }
  return { stored, replacedSelf };
}

/** 段解密用的、来自段里的面向本机包裹，链上是否认可（含指纹）。 */
export function segmentKeyDeclared(deps: ChainDeps, view: ChainView, epoch: number, wrapped: string, key: Uint8Array): boolean {
  if (!wrapDeclared(view, epoch, deps.keyctx.device.deviceId, wrapped)) return false;
  const fp = view.epochs.get(epoch)!.decl.fp;
  return !fp || keyFingerprint(key) === fp;
}

/** 本机该纪元的密钥是不是链上的胜者（没有声明或没有指纹时视为是）。 */
export function ownKeyIsWinner(deps: ChainDeps, matterId: string, view: ChainView, epoch: number): boolean {
  const fp = view.epochs.get(epoch)?.decl.fp;
  if (!fp) return true;
  const k = ownKey(deps, matterId, epoch);
  return !k || keyFingerprint(k) === fp;
}

/** 这台设备是不是某纪元分叉的输家（它的段用输家的密钥加密，胜者的密钥解不开——静默略过，不记告警）。 */
export function deviceLostEpoch(view: ChainView, epoch: number, deviceId: string): boolean {
  return !!view.epochs.get(epoch)?.losers.some((e) => e.p.author_device === deviceId);
}

// ─── 告警与自动处置 ───

export type ChainAlertKind = "chain_pending" | "rekey_needed" | "epoch_superseded" | "root_conflict" | "member_conflict" | "revoked_change";

export interface ChainHealth {
  pendingRevoked: StoredEvent[];
  pendingMissing: StoredEvent[];
  /** V55 G0⑧：作者设备不在设备目录里的事件（及其后代）。 */
  pendingUnlisted: StoredEvent[];
  /** 其中还要等目录的（收下之后还没有更新的目录来过）：暂停发出；目录已经看过仍不在里面的不再拦，只留告警。 */
  unlistedWaiting: boolean;
  rekeyNeeded: boolean;
  superseded: boolean;
  rootConflict: StoredEvent | null;
  /** rekey_needed 时在等哪位成员处置（界面写明）。 */
  waitingFor?: string | null;
  /** 两位负责人互相降级或移出、尚无第三位在册负责人在两条之后写过事件（复核 S12B-33/36）：涉及的两人。 */
  memberConflict: [string, string][];
  /** 被吊销设备写的、因吊销标记拒收的移出或轮换（复核 S12A-10）：须负责人重做。 */
  revokedChanges: StoredEvent[];
}

/** 判断该事项链的健康状况（不写库）。 */
export function chainHealth(deps: ChainDeps, matterId: string, view: ChainView): ChainHealth {
  const { db, keyctx } = deps;
  const h: ChainHealth = { pendingRevoked: [], pendingMissing: [], pendingUnlisted: [], unlistedWaiting: false, rekeyNeeded: false, superseded: false, rootConflict: null, memberConflict: [], revokedChanges: [] };
  if (!view.root) return h;
  const effectiveMembers = new Set([...view.members].filter(([, s]) => s.role !== null).map(([u]) => u));
  for (const e of view.events.values()) {
    const st = view.status.get(e.id);
    if (st?.s !== "pending") continue;
    if (st.why === "author_unlisted" || causedByUnlisted(view, e)) {
      h.pendingUnlisted.push(e);
      // 本机收下之后还没有更新的目录来过：可能只是目录落后，先按待定处理、暂停发出（这条事件可能正是移出或换密钥）。
      // 之后的目录仍没有这台设备：它就是没登记——不再让一条伪造的事件把整个事项一直停着，告警照留
      if (!directoryNewerThan(db, deps.tenantId, e.received)) h.unlistedWaiting = true;
      continue;
    }
    if (st.why === "revoked_unvouched" || (st.why === "parent_pending" && [...(view.anc.get(e.id) ?? [])].some((x) => (view.status.get(x) as any)?.why === "revoked_unvouched"))) h.pendingRevoked.push(e);
    else {
      // 缺前序：只有作者是本链在册负责人、且经本链在册成员转发来的才算——成员或所内任意设备伪造缺前序的事件不能让全员停发
      const via = db.get<{ via_member: string | null }>(`SELECT via_member FROM member_events WHERE event_id = ?`, [e.id])?.via_member;
      if (via && effectiveMembers.has(via) && view.members.get(e.member)?.role === "owner") h.pendingMissing.push(e);
    }
  }
  // 起点冲突：别的起点本身按起点规则可以采用（创建者的创世、在册负责人的锚定）——成员伪造的起点只计不停
  // 同一作者的另一个起点也算（同一人两台设备各自锚定；不自动切换，复核 S12A-01）；按本机投影作者须是在册负责人——被移出的创建者再签的创世只计不停
  const dismissed = new Set(db.all<{ event_id: string }>(`SELECT event_id FROM member_dismissed_roots WHERE matter_id = ?`, [matterId]).map((r) => r.event_id));
  h.rootConflict = view.foreignRoots.find((r) => !dismissed.has(r.id) && rootAcceptable(deps, matterId, r, false)) ?? null;
  // 当前最高纪元、以及本机实际用来加密的纪元，其包裹里还有已移出成员（或不再是成员）的设备（复核 S12B-20：本机加密纪元低于链上纪元时也要看）
  const enc = chainEncryptEpoch(deps, matterId, view);
  for (const ep of new Set([view.maxEpoch, enc ?? view.maxEpoch])) {
    const info = view.epochs.get(ep);
    if (!info || h.rekeyNeeded) continue;
    for (const dev of info.wraps.keys()) {
      if (dev === "recovery") continue;
      const m = memberOfDevice(db, deps.tenantId, dev);
      if (m && !effectiveMembers.has(m)) {
        h.rekeyNeeded = true;
        break;
      }
    }
  }
  // 本机是在册成员，却没有链上最高纪元的胜者密钥（落选、或那次轮换还没送来本机的包裹）：暂停，等胜者的包裹
  // 本机设备被轮换特意排除的（恢复轮换的吊销候选）不报（复核 S12B-39：它本就不该有新密钥）
  if (effectiveMembers.has(keyctx.device.cert.memberId) && view.maxEpoch > 0 && (enc === null || enc < view.maxEpoch) && !excludedDevices(view).has(keyctx.device.deviceId)) h.superseded = true;
  // 互相降级或移出（复核 S12B-33/36）：两条都成立（失败即关闭），直到第三位在册负责人在两条之后写过事件
  const ownerAt = (e: StoredEvent, user: string) => {
    const a = view.anc.get(e.id) ?? new Set<string>();
    return project(view.valid.filter((x) => a.has(x.id)), view.anc).get(user)?.role === "owner";
  };
  const demotes = view.valid.filter((e) => e.p.kind === "member" && e.p.body.role !== "owner" && ownerAt(e, String(e.p.body.user)));
  for (const d1 of demotes) {
    for (const d2 of demotes) {
      if (d1.id >= d2.id || d1.member !== String(d2.p.body.user) || d2.member !== String(d1.p.body.user)) continue;
      if (view.anc.get(d1.id)!.has(d2.id) || view.anc.get(d2.id)!.has(d1.id)) continue;
      // 解除只认第三位在册负责人在两条之后、针对冲突双方之一亲手做的成员操作（第四轮复核 S12B-46；第五轮 S12A-28/S12B-58：
      // 给无关的人改角色、授权节点不算——第三位负责人须明确决定留谁）
      const resolved = view.valid.some(
        (v) =>
          v.p.kind === "member" &&
          (String(v.p.body.user) === d1.member || String(v.p.body.user) === d2.member) &&
          v.member !== d1.member &&
          v.member !== d2.member &&
          view.members.get(v.member)?.role === "owner" &&
          view.anc.get(v.id)!.has(d1.id) &&
          view.anc.get(v.id)!.has(d2.id),
      );
      if (!resolved) h.memberConflict.push([d1.member, d2.member].sort() as [string, string]);
    }
  }
  // 被吊销设备在吊销前做的移出或轮换，因吊销标记拒收（复核 S12A-10）：没有更晚的、成立的同一成员的事件或更高纪元的声明之前，须负责人重做
  for (const e of view.events.values()) {
    const st = view.status.get(e.id);
    if (st?.s !== "rejected" || st.why !== "revoked_after_mark") continue;
    const k = e.p.body.key as KeyDecl | undefined;
    const removal = e.p.kind === "member" && e.p.body.role === null;
    if (!removal && !k) continue;
    // 只记经本链在册成员转发来的（被吊销设备自己的段整段拒收；伪造的移出要借在册成员之手才进得来）
    const via = db.get<{ via_member: string | null }>(`SELECT via_member FROM member_events WHERE event_id = ?`, [e.id])?.via_member;
    if (!via || !effectiveMembers.has(via)) continue;
    // 负责人此后对同一成员做过成员操作（重做或确认保留），或轮换出了更高的纪元，即不再提示（第四轮复核 S12A-22/S12B-48：不再是“任何负责人写过任何事件”）
    // 第五轮复核 S12A-30/S12B-60：按因果（v 写在 F 所依据的状态之后：以 F 的全部前序为祖先），不按 lamport；
    // 轮换类只认新纪元确实排除了 F 要排除的设备
    const afterBasis = (v: StoredEvent) => e.p.prev.every((x) => view.anc.get(v.id)!.has(x));
    const fExcluded = (k?.excluded ?? []).map(String);
    const handled =
      (removal &&
        view.valid.some(
          (v) =>
            v.p.kind === "member" &&
            String(v.p.body.user) === String(e.p.body.user) &&
            v.member !== String(e.p.body.user) &&
            afterBasis(v) &&
            view.members.get(v.member)?.role === "owner" &&
            !deviceRevoked(db, v.p.author_device),
        )) ||
      (!removal &&
        !!k &&
        [...view.epochs.entries()].some(
          ([n, info]) => n > k.epoch && afterBasis(info.winner) && fExcluded.every((d) => !info.wraps.has(d)),
        ));
    if (!handled) h.revokedChanges.push(e);
  }
  return h;
}

/** 按链的健康状况重写该事项的链告警（sync_alerts；有告警即暂停发出，沿用第六轮的失败即关闭）。 */
export function refreshChainAlerts(deps: ChainDeps, matterId: string, h: ChainHealth): void {
  const { db } = deps;
  const want = new Map<ChainAlertKind, { detail: string; peerDevice: string | null; peerMember: string | null }>();
  if (h.pendingRevoked.length > 0) {
    const e = h.pendingRevoked[0]!;
    want.set("chain_pending", { detail: `已停用设备 ${e.p.author_device} 写的 ${h.pendingRevoked.length} 条成员事件还没有在用的负责人设备确认`, peerDevice: e.p.author_device, peerMember: e.member });
  } else if (h.pendingMissing.length > 0) {
    const e = h.pendingMissing[0]!;
    want.set("chain_pending", { detail: `${h.pendingMissing.length} 条成员事件缺少前序事件，等待其余同步段`, peerDevice: e.p.author_device, peerMember: e.member });
  }
  if (h.unlistedWaiting && !want.has("chain_pending")) {
    const e = h.pendingUnlisted[0]!;
    want.set("chain_pending", { detail: `设备 ${e.p.author_device} 还不在本机的设备目录里，它写的 ${h.pendingUnlisted.length} 条成员事件暂不生效：等设备目录更新`, peerDevice: e.p.author_device, peerMember: e.member });
  }
  if (h.rekeyNeeded) want.set("rekey_needed", { detail: "当前纪元的密钥包裹里仍有已移出成员的设备，等待负责人轮换", peerDevice: null, peerMember: h.waitingFor ?? null });
  if (h.superseded) want.set("epoch_superseded", { detail: "本机当前纪元的密钥在并发轮换中落选，等待采用胜出的密钥或再次轮换", peerDevice: null, peerMember: null });
  if (h.memberConflict.length > 0) {
    const [a, b] = h.memberConflict[0]!;
    want.set("member_conflict", { detail: `负责人 ${a} 与 ${b} 同时互相降级或移出，两条都已生效：等其他负责人处理`, peerDevice: null, peerMember: b });
  }
  if (h.revokedChanges.length > 0) {
    const e = h.revokedChanges[0]!;
    want.set("revoked_change", { detail: `已停用设备 ${e.p.author_device} 在停用前做的移出或换密钥没有生效，须负责人重做`, peerDevice: e.p.author_device, peerMember: e.member });
  }
  if (h.rootConflict) want.set("root_conflict", { detail: `收到与本机不同的成员链起点（作者 ${h.rootConflict.member}）`, peerDevice: h.rootConflict.p.author_device, peerMember: h.rootConflict.member });
  const kinds: ChainAlertKind[] = ["chain_pending", "rekey_needed", "epoch_superseded", "root_conflict", "member_conflict", "revoked_change"];
  const at = nowIso();
  for (const k of kinds) {
    const w = want.get(k);
    if (!w) {
      db.run(`DELETE FROM sync_alerts WHERE matter_id = ? AND kind = ?`, [matterId, k]);
      continue;
    }
    db.run(
      `INSERT INTO sync_alerts (matter_id, kind, epoch, detail, first_at, last_at, hits, peer_device, peer_member) VALUES (?,?,0,?,?,?,1,?,?)
       ON CONFLICT(matter_id, kind, epoch) DO UPDATE SET detail = excluded.detail, last_at = excluded.last_at, peer_device = excluded.peer_device, peer_member = excluded.peer_member`,
      [matterId, k, w.detail.slice(0, 300), at, at, w.peerDevice, w.peerMember],
    );
  }
  noteLateEvents(deps, matterId, h);
  // 链模式下不再用第 11 批的两种告警（由链判断）
  db.run(`DELETE FROM sync_alerts WHERE matter_id = ? AND kind IN ('epoch_conflict', 'owner_unverifiable')`, [matterId]);
}

/**
 * 作者电脑没进目录、因而不生效的成员改动：记下来；后来这台电脑进了目录、这条生效了，标上时刻，由 services/firm-duties.ts 报给风控。
 * 只记目录已经看过、里面仍没有这台电脑的——目录只是晚到一步（新电脑刚登记的常态）不算。
 */
function noteLateEvents(deps: ChainDeps, matterId: string, h: ChainHealth): void {
  const { db } = deps;
  for (const e of h.pendingUnlisted) {
    if (!directoryNewerThan(db, deps.tenantId, e.received)) continue;
    const kind = e.p.kind === "member" || e.p.kind === "control" ? e.p.kind : isRootKind(e.p.kind) ? "root" : "other";
    db.run(`INSERT OR IGNORE INTO chain_late_events (event_id, matter_id, kind, author_device, author, received_at) VALUES (?,?,?,?,?,?)`, [e.id, matterId, kind, e.p.author_device, e.member, e.received]);
  }
  const waiting = db.all<{ event_id: string }>(`SELECT event_id FROM chain_late_events WHERE matter_id = ? AND effective_at IS NULL`, [matterId]);
  if (waiting.length === 0) return;
  const view = chainView(deps, matterId);
  for (const w of waiting) if (view.status.get(w.event_id)?.s === "valid") db.run(`UPDATE chain_late_events SET effective_at = ? WHERE event_id = ?`, [nowIso(), w.event_id]);
}

/**
 * 吊销标记（本机是在用的负责人设备时）：链上有被吊销设备写的、按本机判定成立、却不在任何在用标记祖先里的事件，就给该设备写一条标记
 * （复核 S12A-10：原先“已有一条标记即不再写”，其他负责人设备在吊销前收下的事件无人固定，在部分设备上被静默拒收）。
 * 标记取此刻的链头，本机认为成立的这些事件由它固定。本机任何成员链写入之前都先调用。返回是否写了。
 */
export function writeDueMarks(deps: ChainDeps, matterId: string): boolean {
  const { db, keyctx } = deps;
  if (!hasChain(db, matterId) || deviceRevoked(db, keyctx.device.deviceId)) return false;
  const view = chainView(deps, matterId);
  if (view.members.get(keyctx.device.cert.memberId)?.role !== "owner") return false;
  const liveMarks = view.valid.filter((e) => e.p.kind === "mark" && !deviceRevoked(db, e.p.author_device));
  const due = new Set<string>();
  for (const e of view.valid) {
    const d = e.p.author_device;
    if (d === keyctx.device.deviceId || e.id === view.root?.id || !deviceRevoked(db, d)) continue;
    if (liveMarks.some((m) => String(m.p.body.device) === d && view.anc.get(m.id)!.has(e.id))) continue;
    due.add(d);
  }
  if (due.size === 0) return false;
  try {
    db.tx(() => {
      // 标记里记下本机所用的吊销时刻（复核 S12B-17：事后可核对时钟依据）
      for (const d of [...due].sort()) {
        const t = revokedAtOf(db, d);
        writeEvent(deps, matterId, "mark", { device: d, ...(t ? { revoked_at: t } : {}) });
      }
      applyProjection(deps, matterId, chainView(deps, matterId));
    });
  } catch {
    return false;
  }
  return true;
}

/**
 * 本机成员操作之前：补写到期的吊销标记并刷新投影（权限检查读的是投影）。
 */
export function refreshChain(deps: ChainDeps, matterId: string): void {
  if (!hasChain(deps.db, matterId)) return;
  if (!writeDueMarks(deps, matterId)) applyProjection(deps, matterId, chainView(deps, matterId));
}

/**
 * 链的自动处置（导出前、摄取后调用）：
 * - 本机是在用的负责人设备：给链上写过事件、已被吊销、还没有标记的设备写吊销标记（引用本机得知吊销之前收下的事件）；
 * - 当前纪元仍包裹给已移出成员、或本机当前纪元的密钥落选：本机可以轮换（`mayRotate`：中继事项须是控制成员）即轮换；
 * - 最后按健康状况重写告警。
 * 返回本机是否写了新事件（调用方据此决定是否需要重发）。
 */
export function maintainChain(
  deps: ChainDeps,
  matterId: string,
  o: { mayRotate: boolean; rotator?: string | null },
): { wrote: boolean; rotated: boolean; rewindSince: string | null; failed: string | null } {
  const { db, keyctx, tenantId } = deps;
  let wrote = false;
  let rotated = false;
  let rewindSince: string | null = null;
  let failed: string | null = null;
  if (!hasChain(db, matterId)) return { wrote, rotated, rewindSince, failed };
  if (writeDueMarks(deps, matterId)) wrote = true;
  let view = chainView(deps, matterId);
  const sinces: string[] = [];
  // 本机写过、合并后在链上不成立的轮换（复核 S12B-02）：它声明的纪元链上没有，本机若继续用它加密，别人永远收不到——
  // 收回该纪元本机的全部包裹，从那次轮换起重发本机写的内容（改用链上已声明的纪元）
  // 不删密钥（复核 S12B-20/28：这次轮换可能在合并更多事件后重新成立）——加密改用链上已声明的纪元（chainEncryptEpoch），
  // 用不成立的那把发出过的内容从那次轮换起重发一次（member_rewinds 记下，只退一次）
  // 每次由“胜出”转为“不成立”都退一次（复核 S12B-37：原先只退一次，“不成立→成立→再不成立”时成立期间发出的内容永远送不到）
  for (const e of view.events.values()) {
    if (e.p.author_device !== keyctx.device.deviceId) continue;
    const k = e.p.body.key as KeyDecl | undefined;
    if (!k) continue;
    const winner = view.epochs.get(k.epoch)?.winner.id === e.id;
    const row = db.get<{ active: number }>(`SELECT active FROM member_rewinds WHERE event_id = ?`, [e.id]);
    if (winner) {
      if (row?.active === 1) db.run(`UPDATE member_rewinds SET active = 0, at = ? WHERE event_id = ?`, [nowIso(), e.id]);
      continue;
    }
    if (row?.active === 1) continue;
    db.run(
      `INSERT INTO member_rewinds (event_id, matter_id, at, active) VALUES (?,?,?,1) ON CONFLICT(event_id) DO UPDATE SET active = 1, at = excluded.at`,
      [e.id, matterId, nowIso()],
    );
    sinces.push(e.p.at);
  }
  rewindSince = sinces.sort()[0] ?? null;
  let h = chainHealth(deps, matterId, view);
  const me = keyctx.device.cert.memberId;
  const rotator = o.rotator ?? defaultRotator(deps, view);
  // 处置者长时间不处置（告警超过 24 小时），其他在册负责人可以接手（复核 S12B-10；中继事项仍只有控制成员能提升纪元，由 mayRotate 把关）
  const stale = !!db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind = 'rekey_needed' AND first_at < ?`, [matterId, new Date(Date.now() - 24 * 3600_000).toISOString()]);
  const iAmOwner = view.members.get(me)?.role === "owner";
  // 互相降级或移出未解除时不自动处置（第四轮复核 S12B-46：交由第三位负责人人工调整）
  const iRotate =
    (rotator === me || (stale && !o.rotator)) &&
    iAmOwner &&
    o.mayRotate &&
    !deviceRevoked(db, keyctx.device.deviceId) &&
    h.pendingRevoked.length === 0 &&
    h.pendingMissing.length === 0 &&
    !h.unlistedWaiting &&
    h.memberConflict.length === 0;
  try {
    if (h.rekeyNeeded && iRotate) {
      db.tx(() => rotateChainKey(deps, matterId, { reason: "member_log.rekey_removed" }));
      wrote = true;
      rotated = true;
      view = chainView(deps, matterId);
      h = chainHealth(deps, matterId, view);
    } else if (iRotate && !h.superseded) {
      // 在册成员的在用设备在当前纪元没有包裹（并发加人与轮换、成员后登记的新设备）：补包裹；轮换时特意排除的设备不补（复核 S12B-09）
      const top = view.epochs.get(view.maxEpoch);
      const key = top ? ownKey(deps, matterId, view.maxEpoch) : null;
      if (top && key && ownKeyIsWinner(deps, matterId, view, view.maxEpoch)) {
        const excluded = excludedDevices(view);
        const users = [...view.members].filter(([, s]) => s.role !== null).map(([u]) => u);
        const lacks = (dev: string) => !top.wraps.has(dev) && !excluded.has(dev);
        if (liveDevicesOf(deps, users).some((d) => lacks(d.device_id))) {
          db.tx(() => {
            const wraps: Record<string, string> = {};
            for (const d of wrapForMembers(db, tenantId, keyRecipients(deps, users), key, { skip: (x) => !lacks(x) })) {
              db.run(`INSERT OR REPLACE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [matterId, view.maxEpoch, d.device_id, d.wrapped_key]);
              wraps[d.device_id] = wrapDigest(d.wrapped_key);
            }
            writeEvent(deps, matterId, "wrap", { wraps: { epoch: view.maxEpoch, wraps } }, view);
          });
          wrote = true;
          view = chainView(deps, matterId);
          h = chainHealth(deps, matterId, view);
        }
      }
    }
  } catch (e) {
    // 本机的处置在链上不成立（writeEvent 已回滚）：不重写、不出段，告警照常（复核 S12B-01）；原因交调用方记下（复核 S12B-26）
    failed = e instanceof Error ? e.message.slice(0, 200) : String(e);
  }
  h.waitingFor = h.rekeyNeeded ? rotator : null;
  // 投影随链写回（链可能经内容延后的段更新过，那条路径不写投影）
  applyProjection(deps, matterId, view);
  refreshChainAlerts(deps, matterId, h);
  return { wrote, rotated, rewindSince, failed };
}

/**
 * 缺省的自动处置者：当前纪元胜出声明的作者（仍是负责人、且还有在用设备时），否则有在用设备的负责人里成员编号最小者（复核 S12B-10）。
 * 第 74 批（D-313）：已离开团队的负责人没有“在用设备”（liveDevicesOf 不算他），不会被选为处置者。
 */
function defaultRotator(deps: ChainDeps, view: ChainView): string | null {
  const hasLive = (u: string) => liveDevicesOf(deps, [u]).length > 0;
  const top = view.epochs.get(view.maxEpoch);
  if (top && view.members.get(top.winner.member)?.role === "owner" && hasLive(top.winner.member)) return top.winner.member;
  return [...view.members].filter(([u, s]) => s.role === "owner" && hasLive(u)).map(([u]) => u).sort()[0] ?? null;
}

/**
 * 本机重新引导该事项（人工）：清掉本机的成员链与已摄取标记，下次收到时按首同步规则重新采用起点（中继仍只从控制成员签发的段引导）。
 * 成员投影保留为当前视图直到新起点被采用；内容与密钥不动。
 */
export function rebootstrapMatter(db: KernelDb, matterId: string): void {
  db.tx(() => {
    // 不删已存下的事件（复核 S12B-18：保留本机收下的时刻——吊销判定按它；采用起点仍只从下一段带来的起点里挑）；放弃的起点记下，不再采用、不再记冲突
    const cur = db.get<{ root_id: string | null }>(`SELECT root_id FROM member_chain WHERE matter_id = ?`, [matterId])?.root_id;
    // 只在起点冲突时放弃本机的起点（要换成另一位负责人的那一份）；其他情形重新引导后可以重新采用同一起点
    if (cur && db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind = 'root_conflict'`, [matterId])) {
      db.run(`INSERT OR IGNORE INTO member_dismissed_roots (event_id, matter_id, at) VALUES (?,?,?)`, [cur, matterId, nowIso()]);
    }
    db.run(`INSERT INTO member_chain (matter_id, root_id, adopted_at) VALUES (?, NULL, ?) ON CONFLICT(matter_id) DO UPDATE SET root_id = NULL, adopted_at = excluded.adopted_at`, [matterId, nowIso()]);
    db.run(`DELETE FROM sync_segments_seen WHERE matter_id = ?`, [matterId]);
    db.run(`DELETE FROM sync_alerts WHERE matter_id = ?`, [matterId]);
    // 重新采用起点之前暂停发出该事项（复核 S12A-04：原先清掉告警即解除暂停，被移出者能读到这期间的内容）；采用起点后由链的告警重算清除
    const at = nowIso();
    db.run(`INSERT INTO sync_alerts (matter_id, kind, epoch, detail, first_at, last_at, hits) VALUES (?, 'chain_pending', 0, ?, ?, ?, 1)`, [matterId, "本机正在重新引导该事项，收到负责人的成员链之前暂停发出", at, at]);
  });
}

/** 界面与状态用：该事项链的概况。 */
export function chainSummary(
  deps: ChainDeps,
  matterId: string,
): { anchored: boolean; rebootstrap: boolean; events: number; valid: number; pending: number; epoch: number; encrypt_epoch: number | null; control_to: string | null } {
  const { db } = deps;
  if (!hasChain(db, matterId)) return { anchored: false, rebootstrap: rebootstrapPending(db, matterId), events: 0, valid: 0, pending: 0, epoch: 0, encrypt_epoch: null, control_to: null };
  const v = chainView(deps, matterId);
  return {
    anchored: true,
    rebootstrap: false,
    events: v.events.size,
    valid: v.valid.length,
    pending: [...v.status.values()].filter((s) => s.s === "pending").length,
    epoch: v.maxEpoch,
    // 本机实际用来加密的纪元（低于链上纪元即本机在等胜者的密钥，复核 S12B-27）
    encrypt_epoch: chainEncryptEpoch(deps, matterId, v),
    control_to: v.controlTo,
  };
}

/**
 * 第 74 批（V48，D-327）：某人在给定链头的因果过去里的角色——复核签发事件（提交、退回、签发）写下作者当时本机的链头，
 * 接收方按它判断“签的时候是不是负责人 / 可签发”（与到达顺序无关）。链头本机还没有、或不是有效事件 → known = false（先不算）。
 */
export function roleAtHeads(view: ChainView, heads: readonly string[], user: string): { known: boolean; role: string | null } {
  if (!view.root || heads.length === 0) return { known: false, role: null };
  const past = new Set<string>();
  for (const h of heads) {
    if (view.status.get(h)?.s !== "valid") return { known: false, role: null };
    past.add(h);
    for (const a of view.anc.get(h) ?? []) past.add(a);
  }
  return { known: true, role: project(view.valid.filter((e) => past.has(e.id)), view.anc).get(user)?.role ?? null };
}

// ─── 第 74 批（D-330 第 2 条）：负责人删除团队共享事项的删除声明 ───

/** 删除声明的上限（与中继 RELAY_STATEMENT_MAX、出站闸门一致）。 */
export const DELETE_STATEMENT_MAX = 4096;

/**
 * 负责人删除团队共享事项时的删除声明：一条成员链 deleted 事件（引用本机链头、作者是本机设备、与其他成员事件同一签名域），
 * 序列化为 `{"p":载荷,"sig":签名,"cert":作者证书}`。不写进本机成员链（事项随即被擦除，链一并删除；写进去还可能被导出给同事）——
 * 随删除请求交给中继，中继随墓碑保存、410 时原样返回，同事电脑据此核验（verifyDeleteStatement）。
 * 链头很多、声明超过上限时只引用最新的一个链头（因果过去照样含本人成为负责人的那条事件）。
 * 没有成员链的事项（旧开发形态）prev 为空：同事电脑核验不通过，按“原因未确认”处理。
 */
export function deleteStatementOf(deps: ChainDeps, matterId: string, at = nowIso()): string {
  const { keyctx, tenantId } = deps;
  const v = hasChain(deps.db, matterId) ? chainView(deps, matterId) : null;
  const build = (prev: string[]) => {
    const lamport = prev.length > 0 && v ? Math.max(...prev.map((id) => v.events.get(id)!.p.lamport)) + 1 : 1;
    const p: MemberEventPayload = { v: MEMBER_EVENT_V, tenant: tenantId, matter_id: matterId, kind: "deleted", prev, lamport, author_device: keyctx.device.deviceId, at, body: {} };
    return JSON.stringify({ p, sig: signSyncWith(keyctx.device.signer, sigBytes(eventIdOf(p))), cert: keyctx.device.cert });
  };
  const heads = v ? [...v.heads].sort() : [];
  const full = build(heads.slice(0, MAX_PREV));
  if (Buffer.byteLength(full, "utf8") <= DELETE_STATEMENT_MAX || heads.length <= 1 || !v) return full;
  const latest = [...heads].sort((a, b) => order(v.events.get(b)!, v.events.get(a)!))[0]!;
  return build([latest]);
}

export type DeleteStatementCheck = { ok: true; member: string; device: string; at: string } | { ok: false; why: string };

/**
 * 同事电脑核验中继 410 带回的删除声明（D-330 第 2 条）：形状与大小、租户与事项编号一致、事件编号 = 载荷摘要、作者证书由本所律所根签发且设备对得上、
 * 设备签名可验（verifyEventRow，与段里的成员事件同一套）；链头本机都有且有效、lamport 接得上；作者在声明的因果过去里是在册负责人；作者设备本机未吊销。
 * 任何一项不成立 → ok = false（界面写“中软上的副本被异常删除（原因未确认）”，不转只读、不引导删本机副本）。只读本机库。
 */
export function verifyDeleteStatement(deps: ChainDeps, matterId: string, statement: unknown): DeleteStatementCheck {
  const bad = (why: string): DeleteStatementCheck => ({ ok: false, why });
  if (typeof statement !== "string" || statement.length === 0) return bad("missing");
  if (Buffer.byteLength(statement, "utf8") > DELETE_STATEMENT_MAX) return bad("too_large");
  let x: { p?: unknown; sig?: unknown; cert?: unknown };
  try {
    x = JSON.parse(statement) as typeof x;
  } catch {
    return bad("malformed");
  }
  if (!x || typeof x !== "object" || Array.isArray(x) || Object.keys(x).sort().join(",") !== "cert,p,sig") return bad("malformed");
  const p = x.p as MemberEventPayload;
  if (!p || typeof p !== "object" || Array.isArray(p) || !x.cert || typeof x.cert !== "object") return bad("malformed");
  if (p.kind !== "deleted") return bad("wrong_kind");
  if (p.matter_id !== matterId) return bad("wrong_matter");
  let e: StoredEvent | null;
  try {
    e = verifyEventRow(deps, matterId, { event_id: eventIdOf(p), payload: canonicalJson(p), sig: x.sig as string, author_cert: JSON.stringify(x.cert) });
  } catch {
    e = null;
  }
  if (!e) return bad("signature");
  if (!hasChain(deps.db, matterId)) return bad("no_chain");
  const v = chainView(deps, matterId);
  if (!v.root || e.p.prev.length === 0) return bad("no_chain");
  if (e.p.prev.some((id) => v.status.get(id)?.s !== "valid")) return bad("parents_unknown");
  if (e.p.lamport !== Math.max(...e.p.prev.map((id) => v.events.get(id)!.p.lamport)) + 1) return bad("bad_lamport");
  if (roleAtHeads(v, e.p.prev, e.member).role !== "owner") return bad("author_not_owner");
  if (!authorListed(deps, e)) return bad("author_unlisted");
  if (deviceRevoked(deps.db, e.p.author_device)) return bad("author_revoked");
  return { ok: true, member: e.member, device: e.p.author_device, at: e.p.at };
}

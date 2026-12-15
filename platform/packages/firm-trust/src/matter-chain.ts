/**
 * 事项成员链的核验与投影（V55 C4，根治 D-330）：中继用它判断“这个成员此刻是不是这个事项的现任成员、什么角色”。
 *
 * 判定规则与内核 `packages/kernel/src/member-log.ts` 逐条相同（起点唯一、作者资格看因果过去、吊销按链上位置、并发时移出优先、
 * 报复的例外），只是把数据库换成传进来的事件与两个查询函数。两边必须给出同一个答案——`services/relay-api/test` 的对照用例
 * 拿内核算出的视图逐条比。改规则时两处一起改。
 *
 * 中继看到的只有：成员编号、角色、设备编号、密钥纪元号、密钥指纹与包裹摘要、时刻；没有事项名称、没有密钥、没有内容。
 */
import { createHash } from "node:crypto";
import { canonicalJson, certSignAlgConsistent, verifyBytes, type DeviceCertificate } from "@zr-legal/keys";
import { certIssuerOf } from "./device-anchors.ts";

export const MEMBER_EVENT_V = "kwl-member-event/1";
export type MatterRole = "owner" | "editor" | "reviewer" | "issuer" | "viewer";
/** 可以写（登记段、上传块）的角色：只读成员不行。 */
export const WRITER_ROLES: ReadonlySet<string> = new Set(["owner", "editor", "reviewer", "issuer"]);
const ROLES = new Set(["owner", "editor", "reviewer", "issuer", "viewer"]);
const ID_RE = /^[0-9a-f]{64}$/;
const NAME_RE = /^[A-Za-z0-9_.:@-]{1,200}$/;
const MAX_PREV = 64;
const MAX_WRAPS = 512;

type EventKind = "genesis" | "anchor" | "member" | "rekey" | "wrap" | "mark" | "control" | "deleted";
interface KeyDecl {
  epoch: number;
  fp: string | null;
  wraps: Record<string, string>;
  excluded?: string[];
}
interface MemberEventPayload {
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
/** 核过形状、证书与签名的一条成员事件。 */
export interface ChainEvent {
  id: string;
  p: MemberEventPayload;
  /** 作者（证书上的成员编号）。 */
  member: string;
  /** 本方收下它的时刻（吊销按“收下在吊销之前”判）。 */
  received: string;
}
/** 上交的一行（与内核同步段里的成员事件行同一形状）。 */
export interface ChainEventRow {
  event_id: string;
  payload: string;
  sig: string;
  author_cert: string;
}

const sha256Hex = (s: string) => createHash("sha256").update(s).digest("hex");

const order = (a: ChainEvent, b: ChainEvent) => a.p.lamport - b.p.lamport || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const isRootKind = (k: EventKind): boolean => k === "genesis" || k === "anchor";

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

/** 证书由这家律所的根签发（账号设备签发钥签的不算：团队事项只认律所根，D-292）。 */
function certByRoot(cert: DeviceCertificate, rootPem: string): boolean {
  if (!cert || typeof cert !== "object" || certIssuerOf(cert) !== "firm_root") return false;
  try {
    if (!certSignAlgConsistent(cert)) return false;
    const { signature, ...rest } = cert;
    return typeof signature === "string" && verifyBytes(rootPem, new TextEncoder().encode(canonicalJson(rest)), signature);
  } catch {
    return false;
  }
}

export interface ChainAnchors {
  tid: string;
  matterId: string;
  rootPublicKeyPem: string;
  /** 这台设备、这名成员、这把签名公钥是否进过本所设备目录（含已吊销的）。 */
  listed(cert: DeviceCertificate): boolean;
}
export type EventRowCheck = { ok: true; event: ChainEvent } | { ok: false; why: "malformed" | "tenant" | "matter" | "body" | "id" | "certificate" | "unlisted" | "signature" };

/** 一行成员事件：形状、编号（= 载荷摘要）、作者证书（律所根签、进过目录）、签名都对才算数。 */
export function checkEventRow(raw: unknown, a: ChainAnchors, received: string): EventRowCheck {
  const bad = (why: Extract<EventRowCheck, { ok: false }>["why"]): EventRowCheck => ({ ok: false, why });
  const r = raw as ChainEventRow;
  if (!r || typeof r !== "object" || typeof r.event_id !== "string" || typeof r.payload !== "string" || typeof r.sig !== "string" || typeof r.author_cert !== "string") return bad("malformed");
  if (r.payload.length > 256 * 1024 || r.author_cert.length > 16 * 1024) return bad("malformed");
  let p: MemberEventPayload;
  let cert: DeviceCertificate;
  try {
    p = JSON.parse(r.payload) as MemberEventPayload;
    cert = JSON.parse(r.author_cert) as DeviceCertificate;
  } catch {
    return bad("malformed");
  }
  if (!p || typeof p !== "object" || p.v !== MEMBER_EVENT_V) return bad("malformed");
  if (p.tenant !== a.tid) return bad("tenant");
  if (p.matter_id !== a.matterId) return bad("matter");
  if (!["genesis", "anchor", "member", "rekey", "wrap", "mark", "control", "deleted"].includes(p.kind)) return bad("malformed");
  if (!Array.isArray(p.prev) || p.prev.length > MAX_PREV || p.prev.some((x) => typeof x !== "string" || !ID_RE.test(x))) return bad("malformed");
  if (new Set(p.prev).size !== p.prev.length || [...p.prev].sort().join() !== p.prev.join()) return bad("malformed");
  if (!Number.isSafeInteger(p.lamport) || p.lamport < 1 || typeof p.at !== "string" || typeof p.author_device !== "string") return bad("malformed");
  if (!bodyShapeOk(p)) return bad("body");
  if (["member", "wrap", "mark", "control", "deleted"].includes(p.kind) && canonicalJson(p).length > 64 * 1024) return bad("body");
  if (sha256Hex(canonicalJson(p)) !== r.event_id) return bad("id");
  if (!cert || cert.deviceId !== p.author_device || !certByRoot(cert, a.rootPublicKeyPem)) return bad("certificate");
  if (!a.listed(cert)) return bad("unlisted");
  if (!verifyBytes(cert.signPublicKeyPem, new TextEncoder().encode(`${MEMBER_EVENT_V}\n${r.event_id}`), r.sig)) return bad("signature");
  return { ok: true, event: { id: r.event_id, p, member: cert.memberId, received } };
}

export type EventStatus = { s: "valid" } | { s: "pending"; why: "missing_parents" | "revoked_unvouched" | "parent_pending" } | { s: "rejected"; why: string };

export interface MemberState {
  role: string | null;
  decider: ChainEvent;
  /** 链上给过他的最后一个角色（按先后；已移出时作投影行的角色，确定、与本机旧行无关）。 */
  lastRole: string;
}

export interface EpochInfo {
  winner: ChainEvent;
  decl: KeyDecl;
  losers: ChainEvent[];
  /** 该纪元落库认可的包裹：设备（或 recovery）→ 包裹摘要的集合。 */
  wraps: Map<string, Set<string>>;
}

export interface MatterChainView {
  root: ChainEvent | null;
  events: Map<string, ChainEvent>;
  status: Map<string, EventStatus>;
  anc: Map<string, Set<string>>;
  /** 有效事件，按 (lamport, 编号) 先后。 */
  valid: ChainEvent[];
  heads: string[];
  members: Map<string, MemberState>;
  epochs: Map<number, EpochInfo>;
  maxEpoch: number;
  /** 链上最近一次控制成员移交的接收者（只作显示；中继是准绳）。 */
  controlTo: string | null;
  foreignRoots: ChainEvent[];
  /** 有效、但其中的纪元声明与包裹不算的事件（作者被并发降级的报复事件）。 */
  keyIgnored: Set<string>;
}

/** 有效事件集合（按先后）的成员投影：每人取最新的并发集合，其中有移出即已移出，否则取最晚者的角色。 */
function project(evs: ChainEvent[], anc: Map<string, Set<string>>): Map<string, MemberState> {
  const about = new Map<string, { e: ChainEvent; role: string | null }[]>();
  const push = (u: string, e: ChainEvent, role: string | null) => {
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

export interface ChainDevices {
  revoked(deviceId: string): boolean;
  /** 吊销时刻（UTC ISO）；不知道 = null。 */
  revokedAt(deviceId: string): string | null;
}

/** 重算有效集与投影（确定性，与到达先后无关）。rootId = 采用的起点。 */
export function computeMatterChain(input: readonly ChainEvent[], rootId: string | null, devices: ChainDevices): MatterChainView {
  const all = [...input].sort(order);
  const events = new Map(all.map((e) => [e.id, e]));
  const status = new Map<string, EventStatus>();
  const anc = new Map<string, Set<string>>();
  const root = rootId ? (events.get(rootId) ?? null) : null;
  const foreignRoots: ChainEvent[] = [];
  const view: MatterChainView = { root, events, status, anc, valid: [], heads: [], members: new Map(), epochs: new Map(), maxEpoch: 0, controlTo: null, foreignRoots, keyIgnored: new Set() };
  if (!root) {
    for (const e of all) status.set(e.id, { s: "pending", why: "missing_parents" });
    return view;
  }
  // 第一遍：结构、作者资格、纪元号（假定所有设备都在用）
  const tentative: ChainEvent[] = [];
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
    if (v === undefined) localRevoked.set(dev, (v = devices.revoked(dev)));
    return v;
  };
  const liveMarks = new Map<string, ChainEvent[]>();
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
      liveMemo.set(dev, (v = { revoked, at: revoked ? devices.revokedAt(dev) : null }));
    }
    return v;
  };
  const isLive = (e: ChainEvent) => {
    const st = devState(e.p.author_device);
    return !st.revoked || (!!st.at && e.received < st.at);
  };
  /** v 替哪些被吊销设备的事件担保（按标记位置）。 */
  const vouchesFrom = (v: ChainEvent, into: Set<string>) => {
    const a = anc.get(v.id)!;
    for (const xid of a) {
      const x = events.get(xid)!;
      if (!devState(x.p.author_device).revoked) continue;
      const ms = (liveMarks.get(x.p.author_device) ?? []).filter((m) => m.id === v.id || a.has(m.id));
      if (ms.length === 0 || ms.some((m) => m.id !== v.id ? anc.get(m.id)!.has(xid) : a.has(xid))) into.add(xid);
    }
  };
  const withDescendants = (seed: Map<string, EventStatus>, among: ChainEvent[]) => {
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
  const demotionsOf = (set: ChainEvent[]) => {
    const p = project(set, anc);
    const out = new Map<string, ChainEvent[]>();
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
  const concurrent = (x: ChainEvent, y: ChainEvent) => x.id !== y.id && !anc.get(x.id)!.has(y.id) && !anc.get(y.id)!.has(x.id);
  const ownerInPast = (e: ChainEvent, user: string) => {
    const a = anc.get(e.id)!;
    return project(tentative.filter((x) => a.has(x.id)), anc).get(user)?.role === "owner";
  };
  // 报复另须“看见了降级者在降级之前的全部作为”（第五轮复核 S12A-26：否则被降级者把报复的前序选在降级者另一条事件之前，
  // 那条事件按“移出优先”被拒收、降级他的事件作为后代一并失效——他仍是负责人）。普通的互相降级双方历史相同，两条照样都成立
  // 以降级者对他的第一次降级为准（先降级、再移出的两步里，第二步晚于报复本就看不到）
  const sawPrior = (e: ChainEvent, d: ChainEvent) => {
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
  const retaliation = (e: ChainEvent, d: ChainEvent) =>
    e.p.kind === "member" &&
    String(e.p.body.user) === d.member &&
    e.p.body.role !== "owner" &&
    (typeof e.p.body.role === "string" || (e.p.body.role === null && !ownerInPast(e, d.member))) &&
    sawPrior(e, d);
  const pass3 = (allBase: ChainEvent[]) => {
    // 先剔除“没看见降级者此前作为”的反向降级（第五轮复核 S12A-26）：Y 对 X 的降级 e 与 X 对 Y 的降级 d 并发，而 e 的因果过去里缺少
    // X 在 d 之前的事件——e 不算降级、直接拒收（否则它会让 X 那些事件按“移出优先”被拒，d 作为后代一并失效）
    const pre = new Map<string, EventStatus>();
    const trueDemotion = (e: ChainEvent) => e.p.kind === "member" && e.p.body.role !== "owner" && ownerInPast(e, String(e.p.body.user));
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
    const judge = (demotions: Map<string, ChainEvent[]>, exemptDemotions: boolean) => {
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
  const decls: { e: ChainEvent; d: KeyDecl }[] = [];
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

function declsOf(e: ChainEvent): KeyDecl[] {
  const out: KeyDecl[] = [];
  const k = e.p.body.key as KeyDecl | undefined;
  if (k) out.push(k);
  if (e.p.kind === "anchor" && Array.isArray(e.p.body.legacy)) out.push(...(e.p.body.legacy as KeyDecl[]));
  return out;
}


/** 起点算不算数：创始起点的作者就是创始人；锚定起点的作者在锚定里列为在册负责人。 */
export function rootAuthorOk(e: ChainEvent): boolean {
  if (e.p.prev.length !== 0) return false;
  if (e.p.kind === "genesis") return e.member === e.p.body.creator && (e.p.body.members as { user: string }[]).some((m) => m.user === e.member);
  if (e.p.kind === "anchor") return (e.p.body.members as { user: string; role: string; removed?: boolean }[]).some((m) => m.user === e.member && m.role === "owner" && m.removed !== true);
  return false;
}

/** 某些链头的因果过去里，这名成员是什么角色（链头不全有效 = 不知道）。 */
export function matterRoleAt(view: MatterChainView, heads: readonly string[], user: string): { known: boolean; role: string | null } {
  if (!view.root || heads.length === 0) return { known: false, role: null };
  const past = new Set<string>();
  for (const h of heads) {
    if (view.status.get(h)?.s !== "valid") return { known: false, role: null };
    past.add(h);
    for (const a of view.anc.get(h) ?? []) past.add(a);
  }
  return { known: true, role: project(view.valid.filter((e) => past.has(e.id)), view.anc).get(user)?.role ?? null };
}

/** 链上出现过的全部负责人（任何时候当过；用来核对“现任控制成员是不是这条链上的人”）。 */
export function everOwners(view: { valid: readonly { p: MatterChainView["valid"][number]["p"] }[] }): Set<string> {
  const out = new Set<string>();
  for (const e of view.valid) {
    if (isRootKind(e.p.kind)) for (const m of e.p.body.members as { user: string; role: string; removed?: boolean }[]) if (m.role === "owner" && m.removed !== true) out.add(m.user);
    if (e.p.kind === "member" && e.p.body.role === "owner") out.add(String(e.p.body.user));
  }
  return out;
}

export const DELETE_STATEMENT_MAX_BYTES = 4096;
/**
 * 删除声明（成员链 deleted 事件）的完整核验：形状、租户与事项、证书与签名、链头都在且有效、逻辑时钟接得上、作者在声明的因果过去里
 * 与此刻都是在册负责人、作者设备没有吊销。与内核 verifyDeleteStatement 同一套，多核一条“此刻仍是负责人”（中继有整条链）。
 */
export function checkDeleteStatement(statement: unknown, view: MatterChainView, a: ChainAnchors, devices: ChainDevices): { ok: true; member: string; device: string; at: string } | { ok: false; why: string } {
  const bad = (why: string): { ok: false; why: string } => ({ ok: false, why });
  if (typeof statement !== "string" || !statement || Buffer.byteLength(statement, "utf8") > DELETE_STATEMENT_MAX_BYTES) return bad("malformed");
  let x: { p?: MemberEventPayload; sig?: unknown; cert?: unknown };
  try {
    x = JSON.parse(statement) as typeof x;
  } catch {
    return bad("malformed");
  }
  if (!x || typeof x !== "object" || Array.isArray(x) || Object.keys(x).sort().join(",") !== "cert,p,sig" || !x.p || typeof x.p !== "object" || x.p.kind !== "deleted") return bad("malformed");
  let canon: string;
  try {
    canon = canonicalJson(x.p);
  } catch {
    return bad("malformed");
  }
  const r = checkEventRow({ event_id: sha256Hex(canon), payload: canon, sig: x.sig, author_cert: JSON.stringify(x.cert) }, a, x.p.at);
  if (!r.ok) return bad(r.why);
  const e = r.event;
  if (!view.root || e.p.prev.length === 0) return bad("no_chain");
  if (e.p.prev.some((id) => view.status.get(id)?.s !== "valid")) return bad("parents_unknown");
  if (e.p.lamport !== Math.max(...e.p.prev.map((id) => view.events.get(id)!.p.lamport)) + 1) return bad("bad_lamport");
  if (matterRoleAt(view, e.p.prev, e.member).role !== "owner" || view.members.get(e.member)?.role !== "owner") return bad("author_not_owner");
  if (devices.revoked(e.p.author_device)) return bad("author_revoked");
  return { ok: true, member: e.member, device: e.p.author_device, at: e.p.at };
}

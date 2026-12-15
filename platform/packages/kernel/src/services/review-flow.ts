/**
 * 第 74 批（V48，D-327）：团队共享事项里成果复核与签发跨成员闭环。
 *
 * 只追加、设备签名的记录随事项段同步，成果状态在每台电脑上按这些记录推算（云端不存状态；成果行本身仍不可变）：
 * - 复核事件 artifact_review_events：提交（交给谁复核）/ 改交给 / 撤回 / 退回意见（≤200 字）。载荷由作者设备签名、编号即载荷摘要；
 *   带作者写它时本机成员链的链头（资格按链上的因果过去判断）与按成果合并的序号 seq（判断先后：新的提交之前的批准、退回不算）。
 * - 签发沿用 approvals（设备签名）；团队事项的签发载荷另带 chain_heads 与 review_seq。退回另写一条签名的“退回”事件（意见随它走）。
 * - 已发出 deliveries（external_send）：登记人设备签名；只同步元数据（note 不同步）。第 74 批 FX3（SR2-P2-5）：载荷另带登记人写它时的链头；
 *   同事电脑按链头核登记人当时是负责人或可签发（与签发同一资格），成果或登记的受众是内部稿的一律不计入——不合格不推进、记同步告警。
 * 推算（reconcile，导入后与本机动作后各调一次）：
 *   有有效的已发出 → issued；否则看最近一次有效提交之后：有有效退回或撤回 → draft（保守：与签发并发时也退回）；有有效签发 → approved；
 *   只有提交 → pending_review。没有任何有效记录：本机写的成果保持本机状态；同事电脑来的成果不认它自带的“待复核 / 已签发”（回到草稿）。
 * 资格（失败即不推进，记同步告警 sync_conflicts.kind = review_invalid）：
 *   签发须设备签名可验，签发人在签发时的链头上是负责人或可签发；提交、撤回须是非“只看”成员；退回须是负责人或可签发；
 *   提交、改交给的被指派人须是负责人或可签发。作者此刻已不具备资格、且降级（移出）他的链上事件写于签名之前 → 不算（他用的是过时的链头）。
 *   残余（如实登记）：被降级的人在降级之前就签下、或改本机时钟回填签名时刻的，与正常签发不可区分。
 * 第 74 批 FX3：复核序号（SR2-P3-3）——推算时按序号从小到大走，比上一条有效记录大出 1000 以上的不计入（seq_jump，记同步告警），
 *   下一条序号只按有效（与等链事件到齐的）记录算，序号超过 10 亿的导入即拒收：顶到安全整数上限也冻结不了一份成果。
 *   可改的行（SR2-P3-2）——引用确认、论点确认、材料用途按写的人自报的时刻“较新者胜”：导入时拒收晚于本机时钟 5 分钟以上的时刻。
 * 个人事项不写这些记录，行为与之前完全一样。
 */
import { createHash } from "node:crypto";
import { canonicalJson, verifyBytes, type DeviceCertificate } from "@zr-legal/keys";
import type { SyncRow } from "@zr-legal/sync";
import type { KernelDb } from "../db.ts";
import type { KernelKeyContext } from "../devices.ts";
import { certInDirectory } from "../device-directory.ts";
import { certVerifying, verifyCertSignature } from "../ledger-signer.ts";
import { chainView, hasChain, revokedAtOf, roleAtHeads, type ChainView } from "../member-log.ts";

export interface FlowDeps {
  db: KernelDb;
  keyctx: KernelKeyContext;
  tenantId: string;
}

export const REVIEW_EVENT_V = "kwl-review-event/1";
export const DELIVERY_V = "kwl-delivery/1";
export const REVIEW_NOTE_MAX = 200;
export type ReviewEventKind = "submit" | "assign" | "withdraw" | "return";
const KINDS: readonly ReviewEventKind[] = ["submit", "assign", "withdraw", "return"];

/** FX3（SR2-P3-3）：一条复核记录的序号至多比上一条有效记录大这么多（超出的不计入）。 */
export const REVIEW_SEQ_STEP_MAX = 1000;
/** FX3（SR2-P3-3）：序号的绝对上限（导入即拒收；正常一份成果远到不了）。 */
export const REVIEW_SEQ_MAX = 1_000_000_000;
/** FX3（SR2-P3-2）：可改的行自报的时刻至多比本机时钟快这么多（更晚的拒收）。 */
export const ROW_FUTURE_SKEW_MS = 5 * 60_000;

/** 能签发（复核签发、退回、被指派复核）的角色。 */
export const SIGN_ROLES: ReadonlySet<string> = new Set(["owner", "issuer"]);
/** 能写（提交复核、撤回）的角色。 */
export const WRITE_ROLES: ReadonlySet<string> = new Set(["owner", "editor", "reviewer", "issuer"]);

/** 随同步的表（sync-engine 的同步表清单里只加这几张；规则在本模块）。 */
export const REVIEW_SYNC_TABLES: ReadonlySet<string> = new Set(["artifact_review_events", "deliveries", "citation_decisions", "argument_outlines", "document_roles"]);

export interface ReviewEventPayload {
  v: typeof REVIEW_EVENT_V;
  tenant: string;
  matter_id: string;
  artifact_version_id: string;
  artifact_sha256: string;
  kind: ReviewEventKind;
  author: string;
  author_device: string;
  assignee: string | null;
  note: string | null;
  seq: number;
  at: string;
  heads: string[];
}

function sha256Hex(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

const sigBytes = (v: string, id: string) => new TextEncoder().encode(`${v}\n${id}`);

function parseJson<T>(s: unknown): T | null {
  if (typeof s !== "string") return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

export function isTeamMatter(db: KernelDb, matterId: string): boolean {
  return db.get<{ collab_scope: string }>(`SELECT collab_scope FROM matters WHERE matter_id = ?`, [matterId])?.collab_scope === "team";
}

/** 本机此刻该事项成员链的链头（没有链的事项为空）。 */
export function headsNow(deps: FlowDeps, matterId: string): string[] {
  return hasChain(deps.db, matterId) ? [...chainView(deps, matterId).heads] : [];
}

/**
 * 这份成果下一条复核记录的序号（FX3，SR2-P3-3）：按推算时计入的记录（有效的，与等链事件到齐的）里最大的序号 + 1——
 * 资格不通过、序号跳得过远的记录（例如有人顶到安全整数上限）不抬高它，流程照常推进。
 */
export function nextReviewSeq(deps: FlowDeps, art: { artifact_version_id: string; matter_id: string; sha256: string }): number {
  return deriveReviewFlow(deps, art).max_seq + 1;
}

/** 意见：压成一行、至多 200 字；空为 null。 */
export function reviewNoteOf(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  if (!s) return null;
  return [...s].slice(0, REVIEW_NOTE_MAX).join("");
}

/** 写一条复核事件（本机设备签名）；调用方在事务里、已核过权限。 */
export function writeReviewEvent(
  deps: FlowDeps,
  a: { matterId: string; artifactVersionId: string; sha256: string; kind: ReviewEventKind; author: string; assignee?: string | null; note?: string | null },
): ReviewEventPayload & { event_id: string } {
  const { db, keyctx, tenantId } = deps;
  const p: ReviewEventPayload = {
    v: REVIEW_EVENT_V,
    tenant: tenantId,
    matter_id: a.matterId,
    artifact_version_id: a.artifactVersionId,
    artifact_sha256: a.sha256,
    kind: a.kind,
    author: a.author,
    author_device: keyctx.device.deviceId,
    assignee: a.assignee ?? null,
    note: reviewNoteOf(a.note),
    seq: nextReviewSeq(deps, { artifact_version_id: a.artifactVersionId, matter_id: a.matterId, sha256: a.sha256 }),
    at: new Date().toISOString(),
    heads: headsNow(deps, a.matterId),
  };
  const payload = canonicalJson(p);
  const id = sha256Hex(payload);
  const signature = keyctx.device.signer.signSync(sigBytes(REVIEW_EVENT_V, id));
  db.run(
    `INSERT INTO artifact_review_events (event_id, tenant_id, matter_id, artifact_version_id, artifact_sha256, kind, author_id, author_device, assignee_id, note, seq, at, payload, signature, author_cert, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, tenantId, p.matter_id, p.artifact_version_id, p.artifact_sha256, p.kind, p.author, p.author_device, p.assignee, p.note, p.seq, p.at, payload, signature, JSON.stringify(keyctx.device.cert), p.at],
  );
  return { ...p, event_id: id };
}

/** 设备证书核验（律所根签发、设备编号与成员对得上）。 */
export function certOk(deps: FlowDeps, certJson: unknown, deviceId: string, member: string): DeviceCertificate | null {
  const c = parseJson<DeviceCertificate>(certJson);
  if (!c || c.deviceId !== deviceId || c.memberId !== member) return null;
  // V55 G0⑧：只验律所根的签名不够（持根私钥的人能离线签一张冒充他人的证书）——还须是进过设备目录的设备
  return verifyCertSignature(c, deps.keyctx.firm.rootPublicKeyPem) && certInDirectory(deps.db, deps.tenantId, c) ? c : null;
}

/** 签名时刻之前设备已被吊销 → 不算。 */
export function revokedBefore(db: KernelDb, deviceId: string, at: string): boolean {
  const r = revokedAtOf(db, deviceId);
  return !!r && Date.parse(r) <= Date.parse(at);
}

/** 复核事件行的结构、编号、证书与签名（不看资格；资格依赖链，推算时再判）。 */
export function verifyReviewEventRow(deps: FlowDeps, row: Record<string, unknown>): { ok: true; p: ReviewEventPayload } | { ok: false; why: string } {
  const p = parseJson<ReviewEventPayload>(row.payload);
  if (!p || p.v !== REVIEW_EVENT_V) return { ok: false, why: "payload" };
  if (p.tenant !== deps.tenantId) return { ok: false, why: "tenant" };
  if (sha256Hex(canonicalJson(p)) !== row.event_id) return { ok: false, why: "event_id" };
  if (!KINDS.includes(p.kind) || !Number.isSafeInteger(p.seq) || p.seq < 1 || p.seq > REVIEW_SEQ_MAX || !Array.isArray(p.heads) || p.heads.length > 64 || !Number.isFinite(Date.parse(p.at))) return { ok: false, why: "shape" };
  if ((p.kind === "submit" || p.kind === "assign") && !p.assignee) return { ok: false, why: "assignee" };
  if (p.note !== null && (typeof p.note !== "string" || [...p.note].length > REVIEW_NOTE_MAX)) return { ok: false, why: "note" };
  const cols: [string, unknown][] = [
    ["matter_id", p.matter_id],
    ["artifact_version_id", p.artifact_version_id],
    ["artifact_sha256", p.artifact_sha256],
    ["kind", p.kind],
    ["author_id", p.author],
    ["author_device", p.author_device],
    ["assignee_id", p.assignee],
    ["note", p.note],
    ["seq", p.seq],
    ["at", p.at],
  ];
  if (cols.some(([c, v]) => (row[c] ?? null) !== v)) return { ok: false, why: "columns" };
  const cert = certOk(deps, row.author_cert, p.author_device, p.author);
  if (!cert) return { ok: false, why: "cert" };
  if (typeof row.signature !== "string" || !verifyBytes(cert.signPublicKeyPem, sigBytes(REVIEW_EVENT_V, String(row.event_id)), row.signature)) return { ok: false, why: "signature" };
  if (revokedBefore(deps.db, p.author_device, p.at)) return { ok: false, why: "revoked" };
  return { ok: true, p };
}

/** 团队事项的“已发出”登记：设备签名的载荷（FX3：带登记人此刻的链头，同事电脑据此核当时的角色）。 */
export function signDelivery(
  deps: FlowDeps,
  d: { delivery_id: string; matter_id: string; artifact_version_id: string; package_sha256: string; audience: string; action: string; approval_id: string | null; actor: string; at: string },
): { signer_device_id: string; signature: string; signed_payload: string } {
  const signed_payload = canonicalJson({ v: DELIVERY_V, tenant: deps.tenantId, ...d, device: deps.keyctx.device.deviceId, chain_heads: headsNow(deps, d.matter_id) });
  return { signer_device_id: deps.keyctx.device.deviceId, signature: deps.keyctx.device.signer.signSync(new TextEncoder().encode(signed_payload)), signed_payload };
}

/** 按设备表与留档证书找出验得过这段签名的设备证书（与 approvals.verify 同一口径）。 */
function signerCert(deps: FlowDeps, deviceId: string, data: Uint8Array, signature: string, witnessSeq: number | null): DeviceCertificate | null {
  const { db } = deps;
  const dev = db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [deviceId]);
  const cur = parseJson<DeviceCertificate>(dev?.cert_json ?? null);
  const root = deps.keyctx.firm.rootPublicKeyPem;
  if (cur && cur.deviceId === deviceId && verifyCertSignature(cur, root) && verifyBytes(cur.signPublicKeyPem, data, signature)) return certInDirectory(db, deps.tenantId, cur) ? cur : null;
  const old = certVerifying(db, deviceId, cur, root, data, signature, witnessSeq);
  return old && certInDirectory(db, deps.tenantId, old) ? old : null;
}

/** 已发出登记行的签名（不看批准是否有效）。 */
export function verifyDeliveryRow(deps: FlowDeps, row: Record<string, unknown>): { ok: true; p: Record<string, unknown> } | { ok: false; why: string } {
  if (typeof row.signed_payload !== "string" || typeof row.signature !== "string" || typeof row.signer_device_id !== "string") return { ok: false, why: "unsigned" };
  const p = parseJson<Record<string, unknown>>(row.signed_payload);
  if (!p || p.v !== DELIVERY_V || p.tenant !== deps.tenantId) return { ok: false, why: "payload" };
  for (const [c, k] of [
    ["delivery_id", "delivery_id"],
    ["matter_id", "matter_id"],
    ["artifact_version_id", "artifact_version_id"],
    ["package_sha256", "package_sha256"],
    ["action", "action"],
    ["actor_id", "actor"],
    ["approval_id", "approval_id"],
    ["signer_device_id", "device"],
    ["audience", "audience"],
  ] as const)
    if ((row[c] ?? null) !== (p[k] ?? null)) return { ok: false, why: "columns" };
  const cert = signerCert(deps, row.signer_device_id, new TextEncoder().encode(row.signed_payload), row.signature, null);
  if (!cert || cert.memberId !== row.actor_id) return { ok: false, why: "signature" };
  if (revokedBefore(deps.db, row.signer_device_id, String(p.at ?? ""))) return { ok: false, why: "revoked" };
  return { ok: true, p };
}

export type Verdict = "ok" | "pending" | { invalid: string };

/**
 * 作者在签名时刻的资格：有链的按签名里的链头（因果过去）判断；作者此刻已不具备资格、且决定他现在角色的链上事件写于签名之前 → 不算。
 * 没有链的团队事项（未锚定的旧事项）按本机成员行。
 */
export function authorized(deps: FlowDeps, matterId: string, view: ChainView | null, user: string, heads: readonly string[] | null, at: string, allowed: ReadonlySet<string>): Verdict {
  if (!view) {
    const role = deps.db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matterId, user])?.matter_role ?? null;
    return role && allowed.has(role) ? "ok" : { invalid: `role:${role ?? "none"}` };
  }
  const cur = view.members.get(user);
  if (!heads) return cur?.role && allowed.has(cur.role) ? "ok" : { invalid: `role:${cur?.role ?? "none"}` };
  const r = roleAtHeads(view, heads, user);
  if (!r.known) return "pending";
  if (!r.role || !allowed.has(r.role)) return { invalid: `role_at_signing:${r.role ?? "none"}` };
  if (!(cur?.role && allowed.has(cur.role)) && cur && Date.parse(cur.decider.p.at) <= Date.parse(at)) return { invalid: "stale_heads" };
  return "ok";
}

interface ApprovalRow {
  approval_id: string;
  artifact_version_id: string;
  artifact_sha256: string;
  approver_id: string;
  decision: string;
  assurance_level: string;
  signer_device_id: string | null;
  signature: string | null;
  signed_payload: string | null;
  created_at: string;
}

/** 一条签发记录能不能推进状态。 */
function approvalVerdict(deps: FlowDeps, matterId: string, view: ChainView | null, ap: ApprovalRow, art: { artifact_version_id: string; sha256: string }): { v: Verdict; seq: number | null; at: string } {
  const p = parseJson<Record<string, any>>(ap.signed_payload);
  const at = typeof p?.signed_at === "string" ? p.signed_at : ap.created_at;
  const bad = (why: string) => ({ v: { invalid: why } as Verdict, seq: null, at });
  if (ap.decision !== "approved" || ap.assurance_level !== "device_signature" || !p || typeof ap.signature !== "string" || !ap.signer_device_id) return bad("unsigned");
  if (p.artifact_version_id !== art.artifact_version_id || p.artifact_sha256 !== art.sha256 || ap.artifact_sha256 !== art.sha256) return bad("hash");
  if (p.signer?.member_id !== ap.approver_id || p.signer?.device_id !== ap.signer_device_id) return bad("signer");
  const witness = deps.db.get<{ seq: number }>(`SELECT seq FROM signed_events WHERE kind = 'approval' AND ref_id = ?`, [ap.approval_id])?.seq ?? null;
  const cert = signerCert(deps, ap.signer_device_id, new TextEncoder().encode(ap.signed_payload!), ap.signature, witness);
  if (!cert || cert.memberId !== ap.approver_id) return bad("signature");
  if (revokedBefore(deps.db, ap.signer_device_id, at)) return bad("revoked");
  const seq = Number.isSafeInteger(p.review_seq) ? (p.review_seq as number) : null;
  if (seq !== null && (seq < 1 || seq > REVIEW_SEQ_MAX)) return bad("seq");
  // 链头为空（签发那台电脑当时还没有链）按此刻角色
  const heads = Array.isArray(p.chain_heads) && p.chain_heads.length > 0 ? (p.chain_heads as string[]) : null;
  // 不带链头的旧式签发：本机签的（本机签发时已核过角色）照算；同事电脑来的按此刻角色
  if (!heads && ap.signer_device_id === deps.keyctx.device.deviceId) return { v: "ok", seq, at };
  return { v: authorized(deps, matterId, view, ap.approver_id, heads, at, SIGN_ROLES), seq, at };
}

/** 推算结果（界面与待办用）。 */
export interface ReviewFlow {
  /** 推算出的状态；null = 没有任何有效记录（不改本机状态）。 */
  status: "draft" | "pending_review" | "approved" | "issued" | null;
  submitted_by: string | null;
  submitted_at: string | null;
  /** 送签发时写的一句话 */
  submit_note: string | null;
  assignee_id: string | null;
  approved_by: string | null;
  approved_at: string | null;
  returned_by: string | null;
  returned_at: string | null;
  return_note: string | null;
  withdrawn_by: string | null;
  sent_by: string | null;
  sent_at: string | null;
  /** 核对不通过、不计入的记录（编号 → 原因代码）。 */
  invalid: { ref: string; kind: "event" | "approval" | "delivery"; why: string }[];
  /** 等链上事件到齐再判的记录数。 */
  pending: number;
  /** 有没有任何复核记录（有效或无效）。 */
  any: boolean;
  /** FX3（SR2-P3-3）：计入的记录（有效的，与等链事件到齐的）里最大的序号；没有为 0（下一条 = 它 + 1）。 */
  max_seq: number;
}

interface Item {
  kind: ReviewEventKind | "approve";
  seq: number | null;
  at: string;
  id: string;
  author: string;
  assignee?: string | null;
  note?: string | null;
}

const cmp = (a: Item, b: Item) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER) || a.at.localeCompare(b.at) || a.id.localeCompare(b.id);

/** 按复核事件、签发与已发出推算一份成果的复核进度。 */
export function deriveReviewFlow(deps: FlowDeps, art: { artifact_version_id: string; matter_id: string; sha256: string }): ReviewFlow {
  const { db } = deps;
  const view = hasChain(db, art.matter_id) ? chainView(deps, art.matter_id) : null;
  const out: ReviewFlow = { status: null, submitted_by: null, submitted_at: null, submit_note: null, assignee_id: null, approved_by: null, approved_at: null, returned_by: null, returned_at: null, return_note: null, withdrawn_by: null, sent_by: null, sent_at: null, invalid: [], pending: 0, any: false, max_seq: 0 };
  /** 等链事件到齐的记录的序号（下一条序号要避开它们）。 */
  const pendingSeqs: number[] = [];
  const items: Item[] = [];
  const evRows = db.all<Record<string, unknown>>(`SELECT * FROM artifact_review_events WHERE artifact_version_id = ? AND matter_id = ?`, [art.artifact_version_id, art.matter_id]);
  // 先找出全部有效的提交（撤回只认最近一次提交的人或负责人 / 可签发）
  const parsed: { row: Record<string, unknown>; p: ReviewEventPayload }[] = [];
  for (const row of evRows) {
    out.any = true;
    const v = verifyReviewEventRow(deps, row);
    if (!v.ok) {
      out.invalid.push({ ref: String(row.event_id), kind: "event", why: v.why });
      continue;
    }
    if (v.p.artifact_sha256 !== art.sha256) {
      out.invalid.push({ ref: String(row.event_id), kind: "event", why: "hash" });
      continue;
    }
    parsed.push({ row, p: v.p });
  }
  const judge = (p: ReviewEventPayload, user: string, allowed: ReadonlySet<string>): boolean => {
    const r = authorized(deps, art.matter_id, view, user, view && p.heads.length > 0 ? p.heads : null, p.at, allowed);
    if (r === "pending") {
      out.pending += 1;
      pendingSeqs.push(p.seq);
      return false;
    }
    if (r !== "ok") {
      out.invalid.push({ ref: sha256Hex(canonicalJson(p)), kind: "event", why: `${user === p.author ? "author" : "assignee"}_${r.invalid}` });
      return false;
    }
    return true;
  };
  for (const { p } of parsed) {
    const ok =
      p.kind === "return"
        ? judge(p, p.author, SIGN_ROLES)
        : p.kind === "submit" || p.kind === "assign"
          ? judge(p, p.author, WRITE_ROLES) && judge(p, p.assignee!, SIGN_ROLES)
          : judge(p, p.author, WRITE_ROLES);
    if (ok) items.push({ kind: p.kind, seq: p.seq, at: p.at, id: sha256Hex(canonicalJson(p)), author: p.author, assignee: p.assignee, note: p.note });
  }
  for (const ap of db.all<ApprovalRow>(`SELECT * FROM approvals WHERE artifact_version_id = ? AND decision = 'approved'`, [art.artifact_version_id])) {
    out.any = true;
    const r = approvalVerdict(deps, art.matter_id, view, ap, art);
    if (r.v === "pending") {
      out.pending += 1;
      if (r.seq !== null) pendingSeqs.push(r.seq);
    }
    else if (r.v !== "ok") out.invalid.push({ ref: ap.approval_id, kind: "approval", why: r.v.invalid });
    else items.push({ kind: "approve", seq: r.seq, at: r.at, id: ap.approval_id, author: ap.approver_id });
  }
  // FX3（SR2-P3-3）：按序号从小到大走，比上一条计入的记录大出 1000 以上的不计入（不带序号的旧式签发不参与）
  {
    let prev = 0;
    const jumped = new Set<Item>();
    for (const i of [...items].filter((x) => x.seq !== null).sort((a, b) => a.seq! - b.seq!)) {
      if (i.seq! > prev + REVIEW_SEQ_STEP_MAX) {
        jumped.add(i);
        out.invalid.push({ ref: i.id, kind: i.kind === "approve" ? "approval" : "event", why: "seq_jump" });
        continue;
      }
      prev = Math.max(prev, i.seq!);
    }
    if (jumped.size > 0) items.splice(0, items.length, ...items.filter((i) => !jumped.has(i)));
    for (const s of pendingSeqs.sort((a, b) => a - b)) if (s <= prev + REVIEW_SEQ_STEP_MAX) prev = Math.max(prev, s);
    out.max_seq = prev;
  }
  const validApprovals = new Set(items.filter((i) => i.kind === "approve").map((i) => i.id));
  // FX3（SR2-P2-5）：内部稿不得外发——成果本身是内部稿的，已发出一律不计入（同事电脑按本机的成果行判，改过的客户端改不了别人电脑上的成果行）
  const artAudience = db.get<{ audience: string | null }>(`SELECT audience FROM artifact_versions WHERE artifact_version_id = ?`, [art.artifact_version_id])?.audience ?? null;
  // 已发出：签名有效、引用的签发有效；本机登记的旧式（不签名）行只可能是本机写的（导入不收不签名的）
  for (const d of db.all<Record<string, unknown>>(`SELECT * FROM deliveries WHERE artifact_version_id = ? AND action = 'external_send' ORDER BY created_at`, [art.artifact_version_id])) {
    out.any = true;
    let approvalId = (d.approval_id as string | null) ?? null;
    let at = String(d.created_at ?? "");
    if (typeof d.signature === "string") {
      const v = verifyDeliveryRow(deps, d);
      if (!v.ok) {
        out.invalid.push({ ref: String(d.delivery_id), kind: "delivery", why: v.why });
        continue;
      }
      approvalId = (v.p.approval_id as string | null) ?? null;
      at = String(v.p.at ?? at);
      // FX3（SR2-P2-5）：登记人当时须是负责人或可签发（与签发同一资格，按签名里的链头；没有链头的按此刻角色）——“只看”登记的不推进
      const heads = Array.isArray(v.p.chain_heads) && v.p.chain_heads.length > 0 ? (v.p.chain_heads as string[]) : null;
      const r = authorized(deps, art.matter_id, view, String(d.actor_id), heads, at, SIGN_ROLES);
      if (r === "pending") {
        out.pending += 1;
        continue;
      }
      if (r !== "ok") {
        out.invalid.push({ ref: String(d.delivery_id), kind: "delivery", why: `actor_${r.invalid}` });
        continue;
      }
    }
    if (artAudience === "internal" || d.audience === "internal") {
      out.invalid.push({ ref: String(d.delivery_id), kind: "delivery", why: "audience" });
      continue;
    }
    if (d.package_sha256 !== art.sha256 || !approvalId || !validApprovals.has(approvalId)) {
      out.invalid.push({ ref: String(d.delivery_id), kind: "delivery", why: "approval" });
      continue;
    }
    if (!out.sent_at || at < out.sent_at) {
      out.sent_by = String(d.actor_id);
      out.sent_at = at;
    }
  }
  items.sort(cmp);
  const submits = items.filter((i) => i.kind === "submit");
  const last = submits[submits.length - 1] ?? null;
  // 窗口：最近一次有效提交之后（序号更大）的记录；没有提交（本机旧流程）时全部算。不带序号的旧式签发按签发时刻
  const inWindow = (i: Item) => !last || (i.seq !== null ? i.seq > last.seq! : i.at >= last.at);
  const win = items.filter((i) => i !== last && inWindow(i));
  if (last) {
    out.submitted_by = last.author;
    out.submitted_at = last.at;
    out.submit_note = last.note ?? null;
    out.assignee_id = last.assignee ?? null;
    for (const a of win) if (a.kind === "assign") out.assignee_id = a.assignee ?? out.assignee_id;
  }
  const back = win.filter((i) => i.kind === "return" || i.kind === "withdraw");
  const appr = win.filter((i) => i.kind === "approve");
  // 撤回只认最近一次提交的人，或负责人 / 可签发（同事随手撤回别人的提交不算）
  const backOk = back.filter((i) => i.kind === "return" || !last || i.author === last.author || authorized(deps, art.matter_id, view, i.author, null, i.at, SIGN_ROLES) === "ok");
  const lastBack = backOk[backOk.length - 1];
  if (lastBack?.kind === "return") {
    out.returned_by = lastBack.author;
    out.returned_at = lastBack.at;
    out.return_note = lastBack.note ?? null;
  } else if (lastBack) out.withdrawn_by = lastBack.author;
  // 最近一次被退回（不在窗口里也写出，界面给提交人看“上次丙退回：…”）
  if (!lastBack) {
    const prevReturn = items.filter((i) => i.kind === "return").pop();
    if (prevReturn && !(last && prevReturn.seq !== null && prevReturn.seq > last.seq!)) {
      out.returned_by = prevReturn.author;
      out.returned_at = prevReturn.at;
      out.return_note = prevReturn.note ?? null;
    }
  }
  const firstAppr = appr[0];
  if (firstAppr) {
    out.approved_by = firstAppr.author;
    out.approved_at = firstAppr.at;
  }
  if (out.sent_at) out.status = "issued";
  else if (backOk.length > 0) out.status = "draft";
  else if (firstAppr) out.status = "approved";
  else if (last) out.status = "pending_review";
  // 已发出之后：签发人取发出所依据的那一次（窗口外的也写出）
  if (out.status === "issued" && !out.approved_by) {
    const a = items.find((i) => i.kind === "approve");
    if (a) {
      out.approved_by = a.author;
      out.approved_at = a.at;
    }
  }
  return out;
}

/** 推算时保持本机状态、不覆盖的状态（核验中、受阻、被新版或重新运行取代、撤回）。 */
const KEEP_STATUSES = new Set(["pending_verification", "blocked", "superseded", "withdrawn"]);
/** 要凭有效记录才能有的状态。 */
const EVIDENCE_STATUSES = new Set(["pending_review", "approved", "issued"]);

/**
 * 按记录推算团队事项里成果的状态，写回本机 artifact_versions.status 与进度缓存 artifact_review_state；
 * 核对不通过的签发与事件记同步告警（sync_conflicts，同一条只记一次）。个人事项不处理。
 */
export function reconcileArtifactStatus(deps: FlowDeps, matterId: string, only?: string): { changed: number; invalid: number } {
  const { db, keyctx } = deps;
  if (!isTeamMatter(db, matterId)) return { changed: 0, invalid: 0 };
  const arts = db.all<{ artifact_version_id: string; matter_id: string; sha256: string; status: string }>(
    `SELECT artifact_version_id, matter_id, sha256, status FROM artifact_versions a
      WHERE a.matter_id = ? ${only ? "AND a.artifact_version_id = ?" : ""}
        AND (a.status IN ('pending_review','approved','issued')
          OR EXISTS (SELECT 1 FROM artifact_review_events e WHERE e.artifact_version_id = a.artifact_version_id)
          OR EXISTS (SELECT 1 FROM approvals p WHERE p.artifact_version_id = a.artifact_version_id)
          OR EXISTS (SELECT 1 FROM deliveries d WHERE d.artifact_version_id = a.artifact_version_id AND d.action = 'external_send'))`,
    only ? [matterId, only] : [matterId],
  );
  let changed = 0;
  let invalid = 0;
  const now = new Date().toISOString();
  for (const a of arts) {
    const f = deriveReviewFlow(deps, a);
    let next: string = a.status;
    if (!KEEP_STATUSES.has(a.status)) {
      if (f.status) next = f.status;
      else if (EVIDENCE_STATUSES.has(a.status)) {
        // 没有任何有效记录：同事电脑来的成果不认它自带的进度（伪造的“已签发”不推进）；本机写的保持本机状态（旧流程）
        const origin = db.get<{ origin_device: string }>(`SELECT origin_device FROM sync_row_origin WHERE table_name = 'artifact_versions' AND row_pk = ?`, [a.artifact_version_id])?.origin_device;
        if (origin && origin !== keyctx.device.deviceId) next = "draft";
      }
    }
    if (next !== a.status) {
      db.run(`UPDATE artifact_versions SET status = ? WHERE artifact_version_id = ?`, [next, a.artifact_version_id]);
      changed += 1;
    }
    for (const x of f.invalid) {
      const cid = `rvw_${sha256Hex(`${x.kind}|${x.ref}`).slice(0, 32)}`;
      const r = db.run(`INSERT OR IGNORE INTO sync_conflicts (conflict_id, matter_id, kind, detail) VALUES (?,?,?,?)`, [
        cid,
        matterId,
        "review_invalid",
        JSON.stringify({ artifact_version_id: a.artifact_version_id, kind: x.kind, ref: x.ref, why: x.why }),
      ]);
      if (r.changes > 0) invalid += 1;
    }
    if (f.any) {
      db.run(
        `INSERT INTO artifact_review_state (artifact_version_id, matter_id, status, submitted_by, submitted_at, assignee_id, approved_by, approved_at, returned_by, returned_at, return_note, sent_by, sent_at, invalid, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(artifact_version_id) DO UPDATE SET status = excluded.status, submitted_by = excluded.submitted_by, submitted_at = excluded.submitted_at, assignee_id = excluded.assignee_id,
           approved_by = excluded.approved_by, approved_at = excluded.approved_at, returned_by = excluded.returned_by, returned_at = excluded.returned_at, return_note = excluded.return_note,
           sent_by = excluded.sent_by, sent_at = excluded.sent_at, invalid = excluded.invalid, updated_at = excluded.updated_at`,
        [a.artifact_version_id, matterId, next, f.submitted_by, f.submitted_at, f.assignee_id, f.approved_by, f.approved_at, f.returned_by, f.returned_at, f.return_note, f.sent_by, f.sent_at, f.invalid.length, now],
      );
    }
  }
  return { changed, invalid };
}

// ─── 同步：导出与摄取（sync-engine 只在同步表清单里挂这几张表） ───

/** 本机写了一行可改的同步行（引用决定、论点确认、材料用途）：去掉“经同步收下”的标记，下次照常经中继发出。 */
export function markLocalWrite(db: KernelDb, table: string, pk: string): void {
  db.run(`DELETE FROM relay_imported WHERE t = ? AND pk = ?`, [table, pk]);
}

/** 导出：事项段里附上这几张表（w 为水位；只在团队事项段里调用）。 */
export function collectReviewRows(db: KernelDb, matterId: string, w: string, push: (t: string, pk: string, row: Record<string, unknown>) => void): void {
  for (const r of db.all<Record<string, unknown>>(`SELECT * FROM artifact_review_events WHERE matter_id = ? AND created_at > ?`, [matterId, w])) push("artifact_review_events", String(r.event_id), r);
  // 已发出：只同步签了名的对外发出登记；只同步元数据（note 不同步）
  for (const r of db.all<Record<string, unknown>>(`SELECT * FROM deliveries WHERE matter_id = ? AND action = 'external_send' AND signature IS NOT NULL AND created_at > ?`, [matterId, w])) {
    const { note: _n, ...meta } = r;
    push("deliveries", String(r.delivery_id), meta);
  }
  for (const r of db.all<Record<string, unknown>>(
    `SELECT cd.* FROM citation_decisions cd JOIN artifact_versions av ON av.artifact_version_id = cd.artifact_version_id WHERE av.matter_id = ? AND cd.decided_at > ?`,
    [matterId, w],
  ))
    push("citation_decisions", `${r.artifact_version_id}|${r.cite_key}`, r);
  // 论点与依据：确认结果与确认人随同步（律师写给自己的备注不同步）
  for (const r of db.all<Record<string, unknown>>(`SELECT * FROM argument_outlines WHERE matter_id = ? AND COALESCE(decided_at, created_at) > ?`, [matterId, w])) {
    const { lawyer_note: _l, ...rest } = r;
    push("argument_outlines", String(r.outline_id), rest);
  }
  for (const r of db.all<Record<string, unknown>>(`SELECT * FROM document_roles WHERE matter_id = ? AND replace(set_at, ' ', 'T') > ?`, [matterId, w])) push("document_roles", String(r.document_version_id), r);
}

/** 写这一行的人是不是本事项里能写的成员（非只看、未移出）。第 74 批 D9：事实确认同一口径（services/fact-sync.ts）。 */
export function writerMember(db: KernelDb, matterId: string, user: unknown): boolean {
  const role = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matterId, String(user ?? "")])?.matter_role;
  return !!role && WRITE_ROLES.has(role);
}

/** 时刻规范成可比较的 ISO（document_roles.set_at 旧行是 SQLite 的“YYYY-MM-DD HH:MM:SS”）。 */
export const isoOf = (s: unknown): string => {
  const str = String(s ?? "");
  const t = Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(str) ? `${str.replace(" ", "T")}Z` : str);
  return Number.isFinite(t) ? new Date(t).toISOString() : "";
};
/** FX3（SR2-P3-2）：自报的时刻晚于本机时钟 5 分钟以上（时钟快了、或有意写成将来的时刻好一直压过别人）。 */
export const fromFuture = (at: unknown, now = Date.now()): boolean => {
  const t = Date.parse(isoOf(at));
  return !Number.isFinite(t) || t > now + ROW_FUTURE_SKEW_MS;
};
/** 较新者胜：时刻更晚，同一时刻按写的人编号。 */
export const newer = (inAt: unknown, inBy: unknown, localAt: unknown, localBy: unknown): boolean => {
  const a = isoOf(inAt);
  const b = isoOf(localAt);
  return a > b || (a === b && String(inBy ?? "") > String(localBy ?? ""));
};

/**
 * 摄取（sync-engine.applyRow 对这几张表调这里）：返回是否落了库。
 * segMember：段签发设备的成员（证书已核）——可改的行（引用决定、论点确认、材料用途）只收写这一行的本人从自己电脑发出的。
 */
export function applyReviewRow(deps: FlowDeps, r: SyncRow, ctx: { matterId: string; segMember: string | null; warnings: string[] }): boolean {
  const { db } = deps;
  const row = r.row as Record<string, unknown>;
  const reject = (why: string) => {
    ctx.warnings.push(`review_row_rejected:${r.t}/${String(r.pk).slice(0, 60)}（${why}）`);
    return false;
  };
  const artOf = (id: unknown) => db.get<{ matter_id: string }>(`SELECT matter_id FROM artifact_versions WHERE artifact_version_id = ?`, [String(id ?? "")]);
  switch (r.t) {
    case "artifact_review_events": {
      if (row.matter_id !== ctx.matterId) return reject("不属于本段事项");
      const v = verifyReviewEventRow(deps, row);
      if (!v.ok) return reject(v.why);
      const cols = ["event_id", "tenant_id", "matter_id", "artifact_version_id", "artifact_sha256", "kind", "author_id", "author_device", "assignee_id", "note", "seq", "at", "payload", "signature", "author_cert", "created_at"];
      return db.run(`INSERT OR IGNORE INTO artifact_review_events (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, cols.map((c) => row[c] ?? null)).changes > 0;
    }
    case "deliveries": {
      if (row.matter_id !== ctx.matterId || row.action !== "external_send") return reject("不属于本段事项或不是对外发出");
      const v = verifyDeliveryRow(deps, row);
      if (!v.ok) return reject(v.why);
      if (db.get(`SELECT 1 AS x FROM deliveries WHERE delivery_id = ?`, [row.delivery_id])) return false;
      const a = artOf(row.artifact_version_id);
      // 成果还没到：整段延后重试（外键也会拦）
      if (!a) throw new Error("delivery_artifact_pending");
      if (a.matter_id !== ctx.matterId) return reject("成果不属于本段事项");
      const cols = ["delivery_id", "artifact_version_id", "tenant_id", "matter_id", "audience", "package_sha256", "action", "approval_id", "actor_id", "created_at", "signer_device_id", "signature", "signed_payload"];
      db.run(`INSERT INTO deliveries (${cols.join(",")}, note) VALUES (${cols.map(() => "?").join(",")}, NULL)`, cols.map((c) => row[c] ?? null));
      return true;
    }
    case "citation_decisions": {
      const a = artOf(row.artifact_version_id);
      if (!a) throw new Error("citation_artifact_pending");
      if (a.matter_id !== ctx.matterId) return reject("成果不属于本段事项");
      if (!["supported", "unsupported", "acknowledged"].includes(String(row.decision))) return reject("decision");
      if (!ctx.segMember || row.decided_by !== ctx.segMember) return reject("只收确认人自己电脑发出的");
      if (!writerMember(db, ctx.matterId, row.decided_by)) return reject("确认人不是本事项能写的成员");
      if (fromFuture(row.decided_at)) return reject("确认时刻晚于本机时钟 5 分钟以上");
      const local = db.get<Record<string, unknown>>(`SELECT * FROM citation_decisions WHERE artifact_version_id = ? AND cite_key = ?`, [row.artifact_version_id, row.cite_key]);
      if (local && !newer(row.decided_at, row.decided_by, local.decided_at, local.decided_by)) return false;
      db.run(
        `INSERT INTO citation_decisions (artifact_version_id, cite_key, decision, decided_by, decided_at) VALUES (?,?,?,?,?)
         ON CONFLICT (artifact_version_id, cite_key) DO UPDATE SET decision = excluded.decision, decided_by = excluded.decided_by, decided_at = excluded.decided_at`,
        [row.artifact_version_id, row.cite_key, row.decision, row.decided_by, row.decided_at],
      );
      return true;
    }
    case "argument_outlines": {
      if (row.matter_id !== ctx.matterId) return reject("不属于本段事项");
      const local = db.get<Record<string, unknown>>(`SELECT * FROM argument_outlines WHERE outline_id = ?`, [row.outline_id]);
      if (!local) {
        if (row.run_id && !db.get(`SELECT 1 AS x FROM runs WHERE run_id = ? AND matter_id = ?`, [row.run_id, ctx.matterId])) throw new Error("outline_run_pending");
        // 带着确认的：确认人须是本事项能写的成员、且就是发出这一段的人；否则只收提纲本身（待确认）
        const decidedOk = row.status === "confirmed" && row.decided_by === ctx.segMember && writerMember(db, ctx.matterId, row.decided_by);
        const cols = ["outline_id", "tenant_id", "matter_id", "run_id", "seq", "doc_kind", "title", "items", "created_at"];
        db.run(
          `INSERT INTO argument_outlines (${cols.join(",")}, status, decisions, decided_by, decided_at) VALUES (${cols.map(() => "?").join(",")},?,?,?,?)`,
          [...cols.map((c) => row[c] ?? null), decidedOk ? "confirmed" : "proposed", decidedOk ? (row.decisions ?? null) : null, decidedOk ? row.decided_by : null, decidedOk ? row.decided_at : null],
        );
        return true;
      }
      // 只增：待确认 → 已确认；确认人须是本事项能写的成员、就是发出这一段的人；已确认的以较新的确认为准
      if (row.status !== "confirmed" || !row.decided_by || !row.decided_at) return false;
      if (row.decided_by !== ctx.segMember || !writerMember(db, ctx.matterId, row.decided_by)) return reject("确认人不是本事项能写的成员或不是本人发出的");
      if (fromFuture(row.decided_at)) return reject("确认时刻晚于本机时钟 5 分钟以上");
      if (local.status === "withdrawn") return false;
      if (local.status === "confirmed" && !newer(row.decided_at, row.decided_by, local.decided_at, local.decided_by)) return false;
      db.run(`UPDATE argument_outlines SET status = 'confirmed', decisions = ?, decided_by = ?, decided_at = ? WHERE outline_id = ?`, [row.decisions ?? null, row.decided_by, row.decided_at, row.outline_id]);
      return true;
    }
    case "document_roles": {
      if (row.matter_id !== ctx.matterId) return reject("不属于本段事项");
      const doc = db.get<{ matter_id: string }>(`SELECT matter_id FROM document_versions WHERE document_version_id = ?`, [row.document_version_id]);
      if (!doc) throw new Error("role_document_pending");
      if (doc.matter_id !== ctx.matterId) return reject("材料不属于本段事项");
      if (row.role !== null && !["ours", "theirs", "reference"].includes(String(row.role))) return reject("role");
      if (!ctx.segMember || row.set_by !== ctx.segMember || !writerMember(db, ctx.matterId, row.set_by)) return reject("只收能写的成员从自己电脑改的用途");
      if (fromFuture(row.set_at)) return reject("设定时刻晚于本机时钟 5 分钟以上");
      const local = db.get<Record<string, unknown>>(`SELECT * FROM document_roles WHERE document_version_id = ?`, [row.document_version_id]);
      if (local && !newer(row.set_at, row.set_by, local.set_at, local.set_by)) return false;
      db.run(
        `INSERT INTO document_roles (document_version_id, matter_id, role, set_by, set_at) VALUES (?,?,?,?,?)
         ON CONFLICT (document_version_id) DO UPDATE SET role = excluded.role, set_by = excluded.set_by, set_at = excluded.set_at`,
        [row.document_version_id, ctx.matterId, row.role ?? null, row.set_by, isoOf(row.set_at) || String(row.set_at)],
      );
      return true;
    }
  }
  return false;
}

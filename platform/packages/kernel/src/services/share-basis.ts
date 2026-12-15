/**
 * 团队共享的“共享依据”（第 74 批，V48，D-324；D-312 独立复核 `20-D312团队共享与AI授权-合规复核方案.md` §4）。
 *
 * 把事项设为团队共享（新建时或转换时），负责人记一项依据：凭什么可以让这几位同事看到全部材料与成果——
 *   engagement_team 委托合同 / 授权委托书约定由本所律师团队承办；
 *   client_consent  已另行告知客户并取得同意；
 *   other           其他（必填一句说明，例如“法律援助指派，所内规定”）。
 * 可选填出处（合同编号或文件名，至多 60 字）。
 *
 * 这**不是**客户授权闸门：是否允许同事之间同步仍由律所规则（管理员签名）决定；它也不能替代 AI 授权（D-216）。
 * 它是律所内部问责与事后核对的记录：没有依据的团队事项（第 73 批建的）照常同步，负责人打开事项时提示补记。
 *
 * 存放（迁移 0082）：matter_share_basis 只增不改，最新一条为当前依据；每条由记录它的负责人电脑做设备签名（证书由律所根签发），
 * 放在事项段“总是附带的行”里（按事项密钥加密，中继只见密文），任何成员电脑原样转发；收到的电脑核验证书链、签名、
 * “证书成员 = 记录人”、记录人是这个事项的负责人（或建事项的人）之后才收下——同事电脑上只读显示，记录人是设置它的负责人。
 * 另写一条签名审计 matter.share_basis（事项操作记录：依据类型明文；说明与出处只记摘要，明文只在这张表里，删除事项时一并清除）。
 * 不加 matters 的列：0.12.0 的内核收到带新列的事项行会整段回滚（同步段里每段都带事项行），新表它不认识、直接忽略。
 * 个人事项不出段（零字节出本机），也不记共享依据。
 *
 * 第 74 批安全修复 FX2（SR-P3-4，迁移 0085）——导入与“当前依据”收紧：
 *   ① 载荷第二版 kwl-share-basis/2 另带记录人电脑写它时本机成员链的链头（chain_heads，随签名）；收到的电脑按链头的因果过去判断
 *      “记录时是在册负责人”（roleAtHeads，与 D-327 复核事件同一做法）：链头本机还没有 → 先不收（这类行每段都附带，下一段再判）；
 *      链头为空（记录时本机还没有成员链，如转团队共享时由另一位负责人锚定）按成员链起点的成员判断；第一版（没有链头）的按此刻在册负责人判断。
 *      记录人此刻已不是负责人、且决定他现在角色的链上事件写于记录时刻之前 → 拒收（他用的是过时的链头）。没有成员链的事项按本机在册负责人（removed_at IS NULL）。
 *   ② 记录的电脑在记录时刻之前已停用（本机吊销记录或控制面墓碑）→ 拒收。
 *   ③ 记录时刻晚于本机时间 5 分钟以上 → 拒收；记录时刻须是规整的 UTC 时刻（toISOString 形态）。
 *   ④ “当前依据”：按 min(记录时刻, 本机收下时刻) 取最新，同刻按本机收下的先后（rowid）——自报的时刻不能把一条依据排到本机见到它之前，
 *      回填过去时刻的也盖不过之后记下的。诚实的记录（记录时刻 ≤ 收下时刻）各台电脑上排序相同；本机时钟相差在 5 分钟以内、又在这几分钟里并发补记时，
 *      两台电脑可能各认一条（残余，如实登记）。
 *   残余（同 D-327）：已停用电脑或被移出的负责人在停用 / 移出之前签下、或改本机时钟回填记录时刻的，与正常记录不可区分；它只是问责记录，不是访问控制闸门。
 */
import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, signSyncWith, verifyBytes, type DeviceCertificate } from "@zr-legal/keys";
import type { KernelDb } from "../db.ts";
import type { KernelKeyContext } from "../devices.ts";
import { certInDirectory } from "../device-directory.ts";
import { verifyCertSignature } from "../ledger-signer.ts";
import { chainView, hasChain, revokedAtOf, roleAtHeads } from "../member-log.ts";

export const SHARE_BASIS_TABLE = "matter_share_basis";
export const SHARE_BASIS_KINDS = ["engagement_team", "client_consent", "other"] as const;
export type ShareBasisKind = (typeof SHARE_BASIS_KINDS)[number];
/** 三项依据的说法（内核审计、归档与界面同一口径）。 */
export const SHARE_BASIS_LABELS: Record<ShareBasisKind, string> = {
  engagement_team: "委托合同 / 授权委托书约定由本所律师团队承办",
  client_consent: "已另行告知客户并取得同意",
  other: "其他",
};
/** 出处（合同编号或文件名）至多 60 字；“其他”的说明至多 100 字。 */
export const SHARE_BASIS_REF_MAX = 60;
export const SHARE_BASIS_NOTE_MAX = 100;
/** 记录或补记共享依据时追加的签名审计（detail 列存规整 JSON 明文：依据、说明、出处）。 */
export const SHARE_BASIS_AUDIT_ACTION = "matter.share_basis";
/** 载荷版本：第一版没有链头；第二版（第 74 批 FX2）带记录时本机成员链的链头。 */
export const SHARE_BASIS_V1 = "kwl-share-basis/1";
export const SHARE_BASIS_V2 = "kwl-share-basis/2";
/** 导入时容许的时钟偏差：记录时刻晚于本机时间超过这么久即拒收。 */
export const SHARE_BASIS_FUTURE_SKEW_MS = 5 * 60_000;
const HEAD_RE = /^[0-9a-f]{64}$/;
const MAX_HEADS = 64;

export interface ShareBasisInput {
  basis: ShareBasisKind;
  note: string | null;
  ref: string | null;
}

export interface ShareBasisRow {
  record_id: string;
  matter_id: string;
  tenant_id: string;
  basis: ShareBasisKind;
  note: string | null;
  ref: string | null;
  recorded_by: string;
  recorded_at: string;
  author_device: string;
  author_sig: string;
  author_cert: string;
  /** 第二版：记录时本机成员链的链头（规整 JSON 数组）；第一版为 null。 */
  chain_heads: string | null;
}

/** 本机库里的一行（多出本机收下时刻与本机先后；都不随同步）。 */
interface StoredShareBasisRow extends ShareBasisRow {
  accepted_at: string | null;
  seq: number;
}

/** 事项页、授权卡与数据去向页用的一条（记录人按成员姓名）。 */
export interface ShareBasisView {
  basis: ShareBasisKind;
  label: string;
  note: string | null;
  ref: string | null;
  recorded_by: string;
  recorded_by_name: string | null;
  recorded_at: string;
}

const len = (s: string) => Array.from(s).length;

/** 入参规整：依据须是三项之一（没有缺省）；“其他”须写一句说明；出处、说明去首尾空白、限长。失败返回说明（调用方抛 validation）。纯函数。 */
export function normalizeShareBasis(v: unknown): { ok: true; value: ShareBasisInput } | { ok: false; message: string } {
  if (!v || typeof v !== "object") return { ok: false, message: "请选择共享依据：委托合同约定由本所律师团队承办、已另行告知客户并取得同意，或其他（写一句说明）" };
  const o = v as Record<string, unknown>;
  if (!(SHARE_BASIS_KINDS as readonly unknown[]).includes(o.basis)) return { ok: false, message: "请选择共享依据：委托合同约定由本所律师团队承办、已另行告知客户并取得同意，或其他（写一句说明）" };
  const text = (x: unknown, what: string, max: number): { ok: true; value: string | null } | { ok: false; message: string } => {
    if (x === undefined || x === null) return { ok: true, value: null };
    if (typeof x !== "string") return { ok: false, message: `${what}须为文字` };
    const s = x.replace(/\s+/g, " ").trim();
    if (!s) return { ok: true, value: null };
    if (len(s) > max) return { ok: false, message: `${what}至多 ${max} 字` };
    return { ok: true, value: s };
  };
  const note = text(o.note, "共享依据的说明", SHARE_BASIS_NOTE_MAX);
  if (!note.ok) return note;
  const ref = text(o.ref, "共享依据的出处", SHARE_BASIS_REF_MAX);
  if (!ref.ok) return ref;
  const basis = o.basis as ShareBasisKind;
  if (basis === "other" && !note.value) return { ok: false, message: "选“其他”时请写一句说明，例如：法律援助指派，所内规定" };
  // 只有“其他”留说明：另两项是固定说法，带着的说明不记（免得同一件事两种写法）
  return { ok: true, value: { basis, note: basis === "other" ? note.value : null, ref: ref.value } };
}

/** 链头列 → 数组（不合格为 undefined；null / 缺省 = 第一版）。 */
function headsOf(v: unknown): string[] | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return undefined;
  try {
    const a = JSON.parse(v) as unknown;
    if (!Array.isArray(a) || a.length > MAX_HEADS || !a.every((x) => typeof x === "string" && HEAD_RE.test(x))) return undefined;
    return canonicalJson([...a].sort()) === v ? (a as string[]) : undefined;
  } catch {
    return undefined;
  }
}

function payload(tenantId: string, r: Pick<ShareBasisRow, "matter_id" | "record_id" | "basis" | "note" | "ref" | "recorded_by" | "recorded_at" | "author_device" | "chain_heads">): Uint8Array {
  const heads = headsOf(r.chain_heads);
  return new TextEncoder().encode(
    canonicalJson({
      v: heads ? SHARE_BASIS_V2 : SHARE_BASIS_V1,
      tenant: tenantId,
      matter_id: r.matter_id,
      record_id: r.record_id,
      basis: r.basis,
      note: r.note ?? null,
      ref: r.ref ?? null,
      recorded_by: r.recorded_by,
      recorded_at: r.recorded_at,
      author_device: r.author_device,
      ...(heads ? { heads } : {}),
    }),
  );
}

/** 记一条共享依据（调用方已核验：团队共享事项、本人是负责人、事项进行中）。返回新行。 */
export function insertShareBasis(d: { db: KernelDb; keyctx: KernelKeyContext }, args: { tenantId: string; matterId: string; userId: string; input: ShareBasisInput; at?: string }): ShareBasisRow {
  const { db, keyctx } = d;
  // 第 74 批 FX2（SR-P3-4）：带上本机此刻的成员链链头（第二版载荷；没有链的事项为空数组）
  const heads = hasChain(db, args.matterId) ? [...chainView({ db, keyctx, tenantId: args.tenantId }, args.matterId).heads].sort() : [];
  const row: ShareBasisRow = {
    record_id: `shb_${randomUUID()}`,
    matter_id: args.matterId,
    tenant_id: args.tenantId,
    basis: args.input.basis,
    note: args.input.note,
    ref: args.input.ref,
    recorded_by: args.userId,
    recorded_at: args.at ?? new Date().toISOString(),
    author_device: keyctx.device.deviceId,
    author_sig: "",
    author_cert: JSON.stringify(keyctx.device.cert),
    chain_heads: canonicalJson(heads),
  };
  row.author_sig = signSyncWith(keyctx.device.signer, payload(args.tenantId, row));
  db.run(
    `INSERT INTO matter_share_basis (record_id, matter_id, tenant_id, basis, note, ref, recorded_by, recorded_at, author_device, author_sig, author_cert, chain_heads, accepted_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [row.record_id, row.matter_id, row.tenant_id, row.basis, row.note, row.ref, row.recorded_by, row.recorded_at, row.author_device, row.author_sig, row.author_cert, row.chain_heads, new Date().toISOString()],
  );
  return row;
}

/**
 * 审计 detail（规整 JSON；只增不改，随签名链、事项同步与归档 ledger 一起走）：依据类型与说法明文，说明与出处只记摘要——
 * 它们可能含当事人名称（如“法律援助指派（某某案）”、文件名），明文只在 matter_share_basis（删除事项时一并清除），
 * 审计里留摘要即可核对“记录没被改过”。
 */
export function shareBasisAuditDetail(r: Pick<ShareBasisRow, "record_id" | "basis" | "note" | "ref">): string {
  const digest = createHash("sha256").update(canonicalJson({ note: r.note ?? null, ref: r.ref ?? null })).digest("hex");
  return canonicalJson({ v: 1, record_id: r.record_id, basis: r.basis, label: SHARE_BASIS_LABELS[r.basis], has_note: !!r.note, has_ref: !!r.ref, text_sha256: digest });
}

/** 排序用的时刻：min(记录时刻, 本机收下时刻)（第 74 批 FX2，SR-P3-4；收下时刻缺省按记录时刻）。 */
function effectiveAt(r: Pick<StoredShareBasisRow, "recorded_at" | "accepted_at">): number {
  const rec = Date.parse(r.recorded_at);
  const acc = r.accepted_at ? Date.parse(r.accepted_at) : NaN;
  return Number.isFinite(acc) ? Math.min(Number.isFinite(rec) ? rec : acc, acc) : Number.isFinite(rec) ? rec : 0;
}

/**
 * 事项的共享依据记录（新的在前）。第 74 批 FX2（SR-P3-4）：不只按自报的记录时刻——按 min(记录时刻, 本机收下时刻) 取新、同刻按本机收下的先后；
 * 返回的行不带本机列（收下时刻、先后）。
 */
export function shareBasisHistory(db: KernelDb, matterId: string): ShareBasisRow[] {
  const rows = db.all<StoredShareBasisRow>(`SELECT *, rowid AS seq FROM matter_share_basis WHERE matter_id = ?`, [matterId]);
  return rows
    .sort((a, b) => effectiveAt(b) - effectiveAt(a) || b.seq - a.seq)
    .map(({ accepted_at: _a, seq: _s, ...r }) => r);
}

/** 当前的共享依据（最新一条）；没有返回 null。 */
export function currentShareBasis(db: KernelDb, matterId: string): ShareBasisRow | null {
  return shareBasisHistory(db, matterId)[0] ?? null;
}

/** 行 → 界面一条（记录人姓名由调用方给）。 */
export function shareBasisViewOf(r: ShareBasisRow, nameOf: (userId: string) => string | null): ShareBasisView {
  return { basis: r.basis, label: SHARE_BASIS_LABELS[r.basis] ?? r.basis, note: r.note, ref: r.ref, recorded_by: r.recorded_by, recorded_by_name: nameOf(r.recorded_by), recorded_at: r.recorded_at };
}

/** 导出：这个事项的全部共享依据行（总是附带的行——行数很少；迟到加入的同事也能拿到）。本机收下时刻不随同步。 */
export function shareBasisExportRows(db: KernelDb, matterId: string): ShareBasisRow[] {
  return db.all<ShareBasisRow>(
    `SELECT record_id, matter_id, tenant_id, basis, note, ref, recorded_by, recorded_at, author_device, author_sig, author_cert, chain_heads FROM matter_share_basis WHERE matter_id = ? ORDER BY recorded_at, record_id`,
    [matterId],
  );
}

/**
 * 摄取：每条核验后才收（INSERT OR IGNORE）——
 * 属于本段的事项与租户；依据与长度合规；记录时刻规整、不晚于本机时间 5 分钟以上；证书由律所根签发、设备编号 = 记录的电脑、证书成员 = 记录人；
 * 签名覆盖全部字段（第二版含链头）；记录的电脑在记录时刻之前没有停用；记录人在记录时刻是这个事项的在册负责人（按成员链因果，见文件头 ①）。
 * 不合规的记一条告警、不收（宁可显示“负责人还没补记”，也不显示伪造的依据）；链头本机还没有的记 share_basis_pending、先不收（下一段再判）。
 * 返回收下的条数。
 */
export function importShareBasisRows(
  d: { db: KernelDb; keyctx: KernelKeyContext; tenantId: string },
  matterId: string,
  rows: readonly Record<string, unknown>[],
  ctx: { warnings: string[] },
): number {
  const { db, keyctx, tenantId } = d;
  let applied = 0;
  const now = Date.now();
  const chain = hasChain(db, matterId);
  const view = chain ? chainView({ db, keyctx, tenantId }, matterId) : null;
  for (const raw of rows) {
    const r = raw as Partial<ShareBasisRow>;
    const id = String(r.record_id ?? "");
    const bad = (why: string) => ctx.warnings.push(`share_basis_rejected:${matterId}/${id.slice(0, 16)}（${why}）`);
    if (!/^shb_[0-9a-f-]{36}$/.test(id) || r.matter_id !== matterId || r.tenant_id !== tenantId) {
      bad("事项或租户不符");
      continue;
    }
    if (db.get(`SELECT 1 AS x FROM matter_share_basis WHERE record_id = ?`, [id])) continue;
    const norm = normalizeShareBasis({ basis: r.basis, note: r.note, ref: r.ref });
    if (!norm.ok || norm.value.note !== (r.note ?? null) || norm.value.ref !== (r.ref ?? null)) {
      bad("依据或长度不合规");
      continue;
    }
    if (typeof r.recorded_by !== "string" || typeof r.recorded_at !== "string" || !Number.isFinite(Date.parse(r.recorded_at)) || typeof r.author_device !== "string" || typeof r.author_sig !== "string" || typeof r.author_cert !== "string") {
      bad("字段不全");
      continue;
    }
    const heads = headsOf(r.chain_heads);
    if (heads === undefined || new Date(Date.parse(r.recorded_at)).toISOString() !== r.recorded_at) {
      bad("字段不合规");
      continue;
    }
    // 第 74 批 FX2（SR-P3-4 ③）：记录时刻晚于本机时间 5 分钟以上——拒收（否则它会一直排在之后补记的依据前面）
    if (Date.parse(r.recorded_at) > now + SHARE_BASIS_FUTURE_SKEW_MS) {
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
    const row = { ...r, chain_heads: r.chain_heads ?? null } as ShareBasisRow;
    if (!verifyBytes(cert.signPublicKeyPem, payload(tenantId, row), row.author_sig)) {
      bad("签名核验不通过");
      continue;
    }
    // ② 记录的电脑在记录时刻之前已停用（本机吊销记录或控制面墓碑）
    const revokedAt = revokedAtOf(db, row.author_device);
    if (revokedAt && Date.parse(revokedAt) <= Date.parse(row.recorded_at)) {
      bad("记录的电脑当时已停用");
      continue;
    }
    // ① 记录人在记录时刻是在册负责人
    const who = ownerAtRecording(db, matterId, view, row.recorded_by, heads, row.recorded_at);
    if (who === "pending") {
      ctx.warnings.push(`share_basis_pending:${matterId}/${id.slice(0, 16)}`);
      continue;
    }
    if (who !== "ok") {
      bad(who.why);
      continue;
    }
    db.run(
      `INSERT OR IGNORE INTO matter_share_basis (record_id, matter_id, tenant_id, basis, note, ref, recorded_by, recorded_at, author_device, author_sig, author_cert, chain_heads, accepted_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [row.record_id, row.matter_id, row.tenant_id, row.basis, row.note ?? null, row.ref ?? null, row.recorded_by, row.recorded_at, row.author_device, row.author_sig, row.author_cert, row.chain_heads, new Date(now).toISOString()],
    );
    applied += 1;
  }
  return applied;
}

/**
 * 第 74 批 FX2（SR-P3-4 ①）：记录人在记录时刻是不是在册负责人。
 * - 有成员链：第二版按链头的因果过去（链头为空 = 记录时本机还没有链，按成员链起点的成员）；第一版按此刻的链上角色。
 *   记录人此刻已不是负责人、且决定他现在角色的链上事件写于记录时刻之前 → 不算（过时的链头）。
 * - 没有成员链（未锚定的团队事项）：本机在册负责人（removed_at IS NULL）。
 */
function ownerAtRecording(db: KernelDb, matterId: string, view: ReturnType<typeof chainView> | null, user: string, heads: string[] | null, at: string): "ok" | "pending" | { why: string } {
  if (!view) {
    const owner = !!db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND matter_role = 'owner' AND removed_at IS NULL`, [matterId, user]);
    return owner ? "ok" : { why: "记录人不是这个事项的在册负责人" };
  }
  const cur = view.members.get(user);
  if (heads === null) return cur?.role === "owner" ? "ok" : { why: "记录人不是这个事项的在册负责人" };
  if (!view.root) return "pending";
  const r = roleAtHeads(view, heads.length > 0 ? heads : [view.root.id], user);
  if (!r.known) return "pending";
  if (r.role !== "owner") return { why: "记录时记录人不是这个事项的负责人" };
  if (cur?.role !== "owner" && cur && Date.parse(cur.decider.p.at) <= Date.parse(at)) return { why: "记录人记录时已被移出或改为非负责人（过时的成员链）" };
  return "ok";
}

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
 */
import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, signSyncWith, verifyBytes, type DeviceCertificate } from "@zr-legal/keys";
import type { KernelDb } from "../db.ts";
import type { KernelKeyContext } from "../devices.ts";
import { verifyCertSignature } from "../ledger-signer.ts";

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

function payload(tenantId: string, r: Pick<ShareBasisRow, "matter_id" | "record_id" | "basis" | "note" | "ref" | "recorded_by" | "recorded_at" | "author_device">): Uint8Array {
  return new TextEncoder().encode(
    canonicalJson({
      v: "kwl-share-basis/1",
      tenant: tenantId,
      matter_id: r.matter_id,
      record_id: r.record_id,
      basis: r.basis,
      note: r.note ?? null,
      ref: r.ref ?? null,
      recorded_by: r.recorded_by,
      recorded_at: r.recorded_at,
      author_device: r.author_device,
    }),
  );
}

/** 记一条共享依据（调用方已核验：团队共享事项、本人是负责人、事项进行中）。返回新行。 */
export function insertShareBasis(d: { db: KernelDb; keyctx: KernelKeyContext }, args: { tenantId: string; matterId: string; userId: string; input: ShareBasisInput; at?: string }): ShareBasisRow {
  const { db, keyctx } = d;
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
  };
  row.author_sig = signSyncWith(keyctx.device.signer, payload(args.tenantId, row));
  db.run(
    `INSERT INTO matter_share_basis (record_id, matter_id, tenant_id, basis, note, ref, recorded_by, recorded_at, author_device, author_sig, author_cert)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [row.record_id, row.matter_id, row.tenant_id, row.basis, row.note, row.ref, row.recorded_by, row.recorded_at, row.author_device, row.author_sig, row.author_cert],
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

/** 事项的共享依据记录（新的在前）。 */
export function shareBasisHistory(db: KernelDb, matterId: string): ShareBasisRow[] {
  return db.all<ShareBasisRow>(`SELECT * FROM matter_share_basis WHERE matter_id = ? ORDER BY recorded_at DESC, record_id DESC`, [matterId]);
}

/** 当前的共享依据（最新一条）；没有返回 null。 */
export function currentShareBasis(db: KernelDb, matterId: string): ShareBasisRow | null {
  return shareBasisHistory(db, matterId)[0] ?? null;
}

/** 行 → 界面一条（记录人姓名由调用方给）。 */
export function shareBasisViewOf(r: ShareBasisRow, nameOf: (userId: string) => string | null): ShareBasisView {
  return { basis: r.basis, label: SHARE_BASIS_LABELS[r.basis] ?? r.basis, note: r.note, ref: r.ref, recorded_by: r.recorded_by, recorded_by_name: nameOf(r.recorded_by), recorded_at: r.recorded_at };
}

/** 导出：这个事项的全部共享依据行（总是附带的行——行数很少；迟到加入的同事也能拿到）。 */
export function shareBasisExportRows(db: KernelDb, matterId: string): ShareBasisRow[] {
  return db.all<ShareBasisRow>(`SELECT * FROM matter_share_basis WHERE matter_id = ? ORDER BY recorded_at, record_id`, [matterId]);
}

/**
 * 摄取：每条核验后才收（INSERT OR IGNORE）——
 * 属于本段的事项与租户；依据与长度合规；证书由律所根签发、设备编号 = 记录的电脑、证书成员 = 记录人；签名覆盖全部字段；
 * 记录人是这个事项的负责人（在册或曾在册）或建事项的人。不合规的记一条告警、不收（宁可显示“负责人还没补记”，也不显示伪造的依据）。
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
  const creator = db.get<{ created_by: string }>(`SELECT created_by FROM matters WHERE matter_id = ?`, [matterId])?.created_by ?? null;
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
    let cert: DeviceCertificate | null = null;
    try {
      cert = JSON.parse(r.author_cert) as DeviceCertificate;
    } catch {
      cert = null;
    }
    if (!cert || cert.deviceId !== r.author_device || cert.memberId !== r.recorded_by || !verifyCertSignature(cert, keyctx.firm.rootPublicKeyPem)) {
      bad("证书核验不通过");
      continue;
    }
    const row = r as ShareBasisRow;
    if (!verifyBytes(cert.signPublicKeyPem, payload(tenantId, row), row.author_sig)) {
      bad("签名核验不通过");
      continue;
    }
    const owner = row.recorded_by === creator || !!db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND matter_role = 'owner'`, [matterId, row.recorded_by]);
    if (!owner) {
      bad("记录人不是这个事项的负责人");
      continue;
    }
    db.run(
      `INSERT OR IGNORE INTO matter_share_basis (record_id, matter_id, tenant_id, basis, note, ref, recorded_by, recorded_at, author_device, author_sig, author_cert)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [row.record_id, row.matter_id, row.tenant_id, row.basis, row.note ?? null, row.ref ?? null, row.recorded_by, row.recorded_at, row.author_device, row.author_sig, row.author_cert],
    );
    applied += 1;
  }
  return applied;
}

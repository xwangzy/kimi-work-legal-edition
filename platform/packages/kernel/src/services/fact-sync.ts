/**
 * 第 74 批（V48，D9；A8 缺口矩阵 #11）：团队共享事项里的事实行与事实确认随事项段同步。
 *
 * 问题（D6 本机对跑实测）：负责人电脑上律师函预览里 6 处日期带“未确认”事实角标，签发人（同事）电脑上同一份预览一个都没有——
 * 事实行（matter_facts）原来不在同步表里：同事电脑的事实页为空，成果预览的角标按日期对不上任何事实，复核签发的人看不到哪些事实还没核。
 *
 * 规则（与 D5b 引用确认同一口径，见 services/review-flow.ts）：
 * - 事实行随事项段同步（按事项密钥加密；个人事项不出段、零字节出本机）。导出本机写的事实行：新提交的、本机确认或驳回的、
 *   所属任务有更新的（助手在任务里更正事实不改任何时间戳，按任务的更新时刻再带一次）；经同步收下的不发回（relay_imported），
 *   本机又确认 / 驳回过的照常发出（markFactWrite）。升级后第一次导出把本机已有的事实行全部发出一次（fact_sync_state，迁移 0087）。
 *   按本机行序导出，同事电脑按同一顺序落库——“事实 n”的序号（本事项内的行序）在两台电脑上一致。
 * - 事实内容：新的一行须属于本段事项与租户、字段合规、所属任务与材料（有的话）已在本机且属于本事项（还没到 → 整段延后重试），
 *   发出这一段的成员须是本事项能写的成员（非只看、未移出）。已有的一行只有任务所在的电脑（任务行的来源电脑）能更正内容，
 *   且本机这一行还是待确认（已确认、已驳回的不被改回）。没有任务的事实行（律师从审查表推的）内容不更正。
 * - 确认记录（确认 / 驳回、确认人、时刻；确认时律师改过的陈述随确认一起走）：只收确认人本人从自己电脑发出的（段签发成员 = 确认人）、
 *   确认人须是本事项能写的成员、时刻不晚于本机时钟 5 分钟以上；只增（撤销确认不同步）、同一条以较新的确认为准。
 *   核对不通过的确认不收（新的一行照收内容，按待确认落库），记同步告警（sync_conflicts.kind = fact_invalid，同一条只记一次；
 *   不用 sync_alerts——它会暂停整个事项的同步）。不能写的成员发来的新事实行同样不收、记告警。
 * 不改成员链、中继、删除 / 接手、令牌钥匙的任何逻辑。
 */
import { createHash } from "node:crypto";
import type { SyncRow } from "@zr-legal/sync";
import type { KernelDb } from "../db.ts";
import { fromFuture, isTeamMatter, markLocalWrite, newer, writerMember, type FlowDeps } from "./review-flow.ts";
import { scrubOutlineFacts } from "./argument-outlines.ts";

/** 材料在本机已隔离（律师移除或国家秘密标志）或已收下移除记录（第 76 批 R4-02；与 services/material-removal.ts materialGone 同一口径，这里不引那个模块）。 */
const GONE_DOC = `(EXISTS (SELECT 1 FROM document_versions g WHERE g.document_version_id = ? AND g.quarantined_at IS NOT NULL) OR EXISTS (SELECT 1 FROM material_removals g WHERE g.document_version_id = ?))`;

export const FACT_TABLE = "matter_facts";
/** 与 review-cards.ts FACT_LIMITS.field 同一上限（这里不引 review-cards，免得同步引擎带进整套审查工具）。 */
const FIELD_MAX = 2_000;
const KINDS: ReadonlySet<string> = new Set(["claimed", "inferred", "to_confirm", "confirmed"]);
const ANCHORS: ReadonlySet<string> = new Set(["located", "ambiguous", "not_found", "no_document"]);
const STATUSES: ReadonlySet<string> = new Set(["proposed", "confirmed", "rejected"]);
const CONTENT_COLS = ["statement", "kind", "occurred_on", "amount_yuan", "party", "document_version_id", "quote", "anchor_start", "anchor_end", "anchor_status"] as const;

/** 这个事项、这种介质有没有把本机已有的事实行补发过一次（迁移 0087）。 */
export function factsBackfilled(db: KernelDb, matterId: string, medium: "relay" | "folder"): boolean {
  return !!db.get(`SELECT 1 AS x FROM fact_sync_state WHERE matter_id = ? AND medium = ?`, [matterId, medium]);
}
export function markFactsBackfilled(db: KernelDb, matterId: string, medium: "relay" | "folder"): void {
  db.run(`INSERT OR IGNORE INTO fact_sync_state (matter_id, medium, backfilled_at) VALUES (?,?,?)`, [matterId, medium, new Date().toISOString()]);
}
/** 中继上的事项被重置、本机导出状态清空：下一次导出重新补发。 */
export function resetFactBackfill(db: KernelDb, matterId: string, medium: "relay" | "folder"): void {
  db.run(`DELETE FROM fact_sync_state WHERE matter_id = ? AND medium = ?`, [matterId, medium]);
}

/**
 * 导出：本事项里水位之后有变化的事实行（按本机行序）。backfill 时不看水位（升级后第一次）。
 * 中继介质上经同步收下的行由调用方按 relay_imported 去掉。
 */
export function factExportRows(db: KernelDb, matterId: string, since: string | null, backfill: boolean): Record<string, unknown>[] {
  const w = backfill || !since ? "0000" : since;
  // 据已隔离材料提取的事实不发出（第 76 批 R4-02；隔离时本机已删，这里防本机仍留着的经本机再传出去）
  return db.all<Record<string, unknown>>(
    `SELECT f.* FROM matter_facts f LEFT JOIN runs r ON r.run_id = f.run_id
      WHERE f.matter_id = ? AND (f.created_at > ? OR COALESCE(f.decided_at, '') > ? OR COALESCE(r.updated_at, '') > ?)
        AND NOT EXISTS (SELECT 1 FROM document_versions q WHERE q.document_version_id = f.document_version_id AND q.quarantined_at IS NOT NULL)
      ORDER BY f.rowid`,
    [matterId, w, w, w],
  );
}

/** 本机确认 / 驳回了一条事实（团队事项）：去掉“经同步收下”的标记，下次照常发给同事。 */
export function markFactWrite(db: KernelDb, matterId: string, factId: string): void {
  if (isTeamMatter(db, matterId)) markLocalWrite(db, FACT_TABLE, factId);
}

type Content = {
  run_id: string | null;
  seq: number;
  statement: string;
  kind: string;
  occurred_on: string | null;
  amount_yuan: number | null;
  party: string | null;
  document_version_id: string | null;
  quote: string | null;
  anchor_start: number | null;
  anchor_end: number | null;
  anchor_status: string;
  status: string;
  created_at: string;
};

const optText = (v: unknown, max: number): string | null | false => (v === null || v === undefined ? null : typeof v === "string" && v.length <= max ? v : false);
const optInt = (v: unknown): number | null | false => (v === null || v === undefined ? null : Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : false);

/** 入段事实行的字段核对（不合规的整条拒收，不让表约束在摄取事务里抛错、拖住整段）。 */
function contentOf(row: Record<string, unknown>): { ok: true; v: Content } | { ok: false; why: string } {
  const statement = typeof row.statement === "string" ? row.statement : "";
  if (!statement.trim() || statement.length > FIELD_MAX) return { ok: false, why: "statement" };
  if (!KINDS.has(String(row.kind))) return { ok: false, why: "kind" };
  if (!ANCHORS.has(String(row.anchor_status))) return { ok: false, why: "anchor_status" };
  if (!STATUSES.has(String(row.status))) return { ok: false, why: "status" };
  const occurred = optText(row.occurred_on, 10);
  if (occurred === false || (occurred !== null && !/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(occurred))) return { ok: false, why: "occurred_on" };
  const amount = row.amount_yuan === null || row.amount_yuan === undefined ? null : typeof row.amount_yuan === "number" && Number.isFinite(row.amount_yuan) ? row.amount_yuan : false;
  if (amount === false) return { ok: false, why: "amount_yuan" };
  const party = optText(row.party, 200);
  const doc = optText(row.document_version_id, 80);
  const quote = optText(row.quote, FIELD_MAX);
  const run = optText(row.run_id, 80);
  if (party === false || doc === false || quote === false || run === false) return { ok: false, why: "字段长度" };
  const as = optInt(row.anchor_start);
  const ae = optInt(row.anchor_end);
  const seq = optInt(row.seq);
  if (as === false || ae === false || seq === false || seq === null) return { ok: false, why: "位置或序号" };
  const created = typeof row.created_at === "string" && Number.isFinite(Date.parse(row.created_at)) ? row.created_at : new Date().toISOString();
  return {
    ok: true,
    v: { run_id: run, seq, statement, kind: String(row.kind), occurred_on: occurred, amount_yuan: amount, party, document_version_id: doc, quote, anchor_start: as, anchor_end: ae, anchor_status: String(row.anchor_status), status: String(row.status), created_at: created },
  };
}

/** 任务所在的电脑（任务行的来源电脑；本机的任务没有来源记录 = 本机）。没有任务的事实行为 null（内容不更正）。 */
function authorityOf(db: KernelDb, runId: string | null, self: string): string | null {
  if (!runId) return null;
  return db.get<{ origin_device: string }>(`SELECT origin_device FROM sync_row_origin WHERE table_name = 'runs' AND row_pk = ?`, [runId])?.origin_device ?? self;
}

/**
 * 摄取（成员链与成员行处理之后、同一事务）：返回实际落了库的事实编号（调用方记 relay_imported）。
 * 所属任务或材料还没到本机 → 抛错，整段回滚、延后重试（与引用确认、材料用途同一做法）。
 */
export function importFactRows(deps: FlowDeps, matterId: string, rows: readonly SyncRow[], ctx: { segDevice: string; segMember: string; warnings: string[] }): string[] {
  const { db } = deps;
  const self = deps.keyctx.device.deviceId;
  const tenant = db.get<{ tenant_id: string }>(`SELECT tenant_id FROM matters WHERE matter_id = ?`, [matterId])?.tenant_id ?? null;
  const segWriter = writerMember(db, matterId, ctx.segMember);
  const out: string[] = [];
  /** 据本机已隔离 / 已移除的材料提取的事实：不收（R4-02），收尾时把同一段里带来的论点提纲中抄着的这些事实抹去。 */
  const gone: string[] = [];
  const reject = (pk: unknown, why: string) => ctx.warnings.push(`fact_row_rejected:${String(pk).slice(0, 60)}（${why}）`);
  // 冒名、无资格、将来时刻的确认与不能写的成员发来的事实：另记同步告警（只记编号、来源与原因，不记事实原文）
  const invalid = (factId: string, why: string, by: string | null) => {
    reject(factId, why);
    const cid = `fct_${createHash("sha256").update(`${factId}|${why}|${by ?? ""}|${ctx.segDevice}`).digest("hex").slice(0, 32)}`;
    db.run(`INSERT OR IGNORE INTO sync_conflicts (conflict_id, matter_id, kind, detail) VALUES (?,?,?,?)`, [cid, matterId, "fact_invalid", JSON.stringify({ fact_id: factId, why, by, from_device: ctx.segDevice, from_member: ctx.segMember })]);
  };
  for (const r of rows) {
    const row = r.row as Record<string, unknown>;
    const id = typeof row.fact_id === "string" ? row.fact_id : "";
    if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(id) || String(r.pk) !== id) {
      reject(r.pk, "编号");
      continue;
    }
    if (row.matter_id !== matterId || !tenant || row.tenant_id !== tenant) {
      reject(id, "不属于本段事项");
      continue;
    }
    const c = contentOf(row);
    if (!c.ok) {
      reject(id, c.why);
      continue;
    }
    const v = c.v;
    if (v.run_id) {
      const run = db.get<{ matter_id: string }>(`SELECT matter_id FROM runs WHERE run_id = ?`, [v.run_id]);
      if (!run) throw new Error("fact_run_pending");
      if (run.matter_id !== matterId) {
        reject(id, "任务不属于本段事项");
        continue;
      }
    }
    if (v.document_version_id) {
      const doc = db.get<{ matter_id: string }>(`SELECT matter_id FROM document_versions WHERE document_version_id = ?`, [v.document_version_id]);
      if (!doc) throw new Error("fact_document_pending");
      if (doc.matter_id !== matterId) {
        reject(id, "材料不属于本段事项");
        continue;
      }
      // 第 76 批 R4-02：材料在本机已隔离或已移除——同事电脑在收到移除之前发出的事实（含逐字引文）不写回来；不是冲突，不记告警
      if (db.get(`SELECT 1 AS x WHERE ${GONE_DOC}`, [v.document_version_id, v.document_version_id])) {
        gone.push(id);
        continue;
      }
    }
    // 确认记录：只收确认人本人从自己电脑发出的、确认人是能写的成员、时刻不在将来
    let decided = false;
    const by = typeof row.decided_by === "string" ? row.decided_by : "";
    const at = typeof row.decided_at === "string" ? row.decided_at : "";
    if ((v.status === "confirmed" || v.status === "rejected") && by && at) {
      if (by !== ctx.segMember) invalid(id, "确认只收确认人自己电脑发出的", by);
      else if (!writerMember(db, matterId, by)) invalid(id, "确认人不是本事项能写的成员", by);
      else if (fromFuture(at)) invalid(id, "确认时刻晚于本机时钟 5 分钟以上", by);
      else decided = true;
    }
    const local = db.get<Record<string, unknown>>(`SELECT * FROM matter_facts WHERE fact_id = ?`, [id]);
    if (!local) {
      if (!segWriter) {
        invalid(id, "发出这一段的成员不是本事项能写的成员", null);
        continue;
      }
      const status = decided ? v.status : "proposed";
      const kind = decided ? (v.status === "confirmed" ? "confirmed" : v.kind) : v.kind === "confirmed" ? "to_confirm" : v.kind;
      db.run(
        `INSERT INTO matter_facts (fact_id, tenant_id, matter_id, run_id, seq, statement, kind, occurred_on, amount_yuan, party, document_version_id, quote, anchor_start, anchor_end, anchor_status, status, decided_by, decided_at, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id, tenant, matterId, v.run_id, v.seq, v.statement, kind, v.occurred_on, v.amount_yuan, v.party, v.document_version_id, v.quote, v.anchor_start, v.anchor_end, v.anchor_status, status, decided ? by : null, decided ? at : null, v.created_at],
      );
      out.push(id);
      continue;
    }
    if (local.matter_id !== matterId || (local.run_id ?? null) !== v.run_id) {
      reject(id, "本机同编号的事实属于别的事项或任务");
      continue;
    }
    let changed = false;
    // 内容更正：只认任务所在的电脑，且本机这一行还待确认（确认没收下时，“律师确认”这一类别不跟过来）
    const next = { ...v, kind: v.kind === "confirmed" && !(decided && v.status === "confirmed") ? "to_confirm" : v.kind };
    if (local.status === "proposed" && authorityOf(db, v.run_id, self) === ctx.segDevice && CONTENT_COLS.some((k) => (local[k] ?? null) !== (next[k] ?? null))) {
      db.run(`UPDATE matter_facts SET ${CONTENT_COLS.map((k) => `${k} = ?`).join(", ")} WHERE fact_id = ?`, [...CONTENT_COLS.map((k) => next[k]), id]);
      changed = true;
    }
    // 确认：只增；本机已有确认的以较新的为准
    const localDecided = local.status === "confirmed" || local.status === "rejected";
    if (decided && (!localDecided || newer(at, by, local.decided_at, local.decided_by)) && !(local.status === v.status && local.decided_by === by && local.decided_at === at)) {
      if (v.status === "confirmed") db.run(`UPDATE matter_facts SET status = 'confirmed', kind = 'confirmed', statement = ?, decided_by = ?, decided_at = ? WHERE fact_id = ?`, [v.statement, by, at, id]);
      else db.run(`UPDATE matter_facts SET status = 'rejected', kind = ?, decided_by = ?, decided_at = ? WHERE fact_id = ?`, [v.kind, by, at, id]);
      changed = true;
    }
    if (changed) out.push(id);
  }
  if (gone.length > 0) scrubOutlineFacts(db, matterId, gone);
  return out;
}

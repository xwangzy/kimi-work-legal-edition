/**
 * 本所治理（V55 G0⑤⑥⑦⑧、G1a、G1c，内核侧）：控制面签发的治理文件在本机的留存与使用，以及要可靠送到控制面的几类上报。
 *
 * - 治理文件（信封 kwl-firm-governance，签发后 7 天有效）：风控名单、删除与解除保全的确认记录、保留期缺省、离职停用……
 *   过期后照样显示，但**不能据此放行**删除与解除保全（放行类依据过期就不算）。
 * - 风控任命由两个人完成（控制台上一位提名、另一位确认）；内核不照单全收：被任命人是提名人或确认人、提名人与确认人是同一人、
 *   被任命人在本机记录里是管理员或信息角色的，一律不认并告警。
 * - 风控身份只给“确认”的权力，不给内容：事项访问仍只看事项成员（api requireMatterAccess），这里不碰。
 * - 上报走 cp_outbox：发成之前一直留着、退避重试；云端还没有这项能力（404）也留着，不当作已发送。
 */
import { projectIsolations } from "./isolation.ts";
import { createHash } from "node:crypto";
import { canonicalJson } from "@zr-legal/keys";
import { confirmationFor, validateGovernance, verifyAuditHeads, verifyHeadsAgainstRecords, auditHeadsProblem, type AuditDailyHead, type AuditHeadsBody, type ConfirmAction, type ConfirmedMatterAction, type CpAuditRecord, type FirmGovernanceBody, type RiskMember } from "@zr-legal/firm-trust";
import type { KernelDb } from "../db.ts";

/** 再报也一样的返还答复。账本里还没有（refund_rows_unknown）的照常退避重试，入账有延迟。 */
const REFUND_FINAL: ReadonlySet<string> = new Set(["refund_nothing", "refund_conflict", "refund_invalid", "contract_plan_period"]);
export type OutboxKind = "device_receipt" | "member_removal" | "escrow_use" | "join_check" | "office" | "label" | "device_counts" | "key_wipe" | "late_event" | "directory_conflict" | "refund";
export type CpCall = (method: string, path: string, body?: unknown) => Promise<{ ok: true; status: number; json: Record<string, unknown> } | { ok: false; error: string; status?: number; detail?: Record<string, unknown> }>;

export interface FirmGovernanceDeps {
  db: KernelDb;
  tenantId: string;
  userId: string;
  call: CpCall | null;
  openSigned: <T>(envelope: unknown, kind: string) => T | null;
  alert: (area: string, code: string, subject: string | null, detail: string) => void;
  audit: (action: string, kind: string, objectId: string, detail?: unknown) => void;
  /** 本机成员链上的负责人（核撤销隔离的提出人）；本机没有这个事项时返回空 */
  everOwnersOf?: (matterId: string) => readonly string[];
  /** 每轮发件之前（放进当天的计数） */
  beforeFlush?: () => void;
  now?: () => number;
  /** 治理文件有变化（版本升高）之后：离职停用的人移出并轮换等。 */
  onChanged?: (body: FirmGovernanceBody) => void;
  /** 某条上报被控制面确认（回 200）之后。 */
  onSent?: (kind: OutboxKind, ref: string, reply: Record<string, unknown>) => void;
}

const HEADS_EVERY_MS = 20 * 3600_000;
const digestOf = (x: unknown) => createHash("sha256").update(canonicalJson(x)).digest("hex");

// ─── 只读库的判定（同步引擎、成员链、接口共用） ───

export function governanceBody(db: KernelDb, tenantId: string): FirmGovernanceBody | null {
  const r = db.get<{ body_json: string }>(`SELECT body_json FROM firm_governance WHERE tenant_id = ?`, [tenantId]);
  return r ? (JSON.parse(r.body_json) as FirmGovernanceBody) : null;
}

/** 两人任命的规则（G0⑦）：被任命人不能是提名人或确认人，提名人与确认人不能是同一个人；被任命人不能同时是律所管理员或信息角色。 */
export function riskEntryProblem(db: KernelDb, tenantId: string, r: RiskMember): string | null {
  if (r.uid === r.appointed_by) return "appointee_is_proposer";
  if (r.uid === r.confirmed_by) return "appointee_is_confirmer";
  if (r.appointed_by === r.confirmed_by) return "one_person";
  const role = db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [tenantId, r.uid])?.role;
  if (role === "firm_admin" || role === "it") return "appointee_is_admin";
  return null;
}

/** 现任风控（本机核过两人任命规则的）。 */
export function riskMembers(db: KernelDb, tenantId: string, body = governanceBody(db, tenantId)): RiskMember[] {
  return (body?.risk ?? []).filter((r) => riskEntryProblem(db, tenantId, r) === null);
}
export function isRisk(db: KernelDb, tenantId: string, userId: string): boolean {
  return riskMembers(db, tenantId).some((r) => r.uid === userId);
}

/** 一条确认记录在某一时刻是否成立：确认人当时是风控、不是发起人、不是（发起时报的与链上的）负责人。 */
function recordOk(db: KernelDb, tenantId: string, c: ConfirmedMatterAction, chainOwners: readonly string[]): boolean {
  if (c.confirmed_by === c.requested_by || c.owners.includes(c.confirmed_by) || chainOwners.includes(c.confirmed_by)) return false;
  return !!db.get(`SELECT 1 AS x FROM risk_appointments WHERE tenant_id = ? AND user_id = ? AND at <= ? AND (ended_at IS NULL OR ended_at >= ?)`, [tenantId, c.confirmed_by, c.confirmed_at, c.confirmed_at]);
}

/**
 * 此刻能不能做（本机要动手的一方用）：治理文件没过期、里面有这个事项这个动作的确认、确认人合规。
 * chainOwners = 成员链上的全部在册负责人；actor = 动手的人（确认人就是他自己的不算）。
 */
export function liveConfirmation(db: KernelDb, tenantId: string, o: { matterId: string; action: ConfirmAction; chainOwners: readonly string[]; actor: string; now?: number }): { ok: true; confirmation: ConfirmedMatterAction } | { ok: false; reason: "governance_missing" | "governance_stale" | "no_confirmation" } {
  const body = governanceBody(db, tenantId);
  if (!body) return { ok: false, reason: "governance_missing" };
  const now = o.now ?? Date.now();
  if (!(Date.parse(body.expires_at) > now)) return { ok: false, reason: "governance_stale" };
  // 用过的（解除保全只用一次）与不合规的逐条剔掉再找：后面若还有一份有效的，不被前面那条挡住
  // 带 executed_at 的是“已经按它删过一次”的凭证（云端再列 180 天给离线的同事核对用），不是放行依据
  const usable = body.confirmations.filter((c) => !c.executed_at && !db.get(`SELECT 1 AS x FROM matter_confirmation_uses WHERE confirmation_id = ?`, [c.id]) && recordOk(db, tenantId, c, o.chainOwners));
  const c = confirmationFor({ ...body, confirmations: usable }, { matterId: o.matterId, action: o.action, now, notBy: o.actor });
  return c ? { ok: true, confirmation: c } : { ok: false, reason: "no_confirmation" };
}

/** 记下这份确认用过了（须与动作本身同一事务；同一编号第二次写入即报错回滚）。 */
export function noteConfirmationUsed(db: KernelDb, tenantId: string, c: ConfirmedMatterAction): void {
  db.run(`INSERT INTO matter_confirmation_uses (confirmation_id, tenant_id, matter_id, action, used_at) VALUES (?,?,?,?,?)`, [c.id, tenantId, c.matter_id, c.action, new Date().toISOString()]);
}

/** 收到同事的删除声明时：声明那一刻有没有有效的确认记录（见过的记录都留着，声明晚到也能判）。 */
export function confirmationAt(db: KernelDb, tenantId: string, o: { matterId: string; action: ConfirmAction; at: string; author: string; chainOwners: readonly string[] }): ConfirmedMatterAction | null {
  const t = Date.parse(o.at);
  const skew = 10 * 60_000;
  for (const r of db.all<{ confirmation_id: string; matter_id: string; requested_by: string; owners_json: string; confirmed_by: string; confirmed_at: string; expires_at: string }>(
    `SELECT confirmation_id, matter_id, requested_by, owners_json, confirmed_by, confirmed_at, expires_at FROM matter_confirmation_records WHERE tenant_id = ? AND matter_id = ? AND action = ?`,
    [tenantId, o.matterId, o.action],
  )) {
    const c: ConfirmedMatterAction = { id: r.confirmation_id, action: o.action, matter_id: r.matter_id, requested_by: r.requested_by, owners: JSON.parse(r.owners_json) as string[], confirmed_by: r.confirmed_by, confirmed_at: r.confirmed_at, expires_at: r.expires_at };
    if (!(Date.parse(c.confirmed_at) <= t + skew && Date.parse(c.expires_at) > t) || c.confirmed_by === o.author) continue;
    if (recordOk(db, tenantId, c, o.chainOwners)) return c;
  }
  return null;
}

/** 放进发件箱（同一件事只放一次）。 */
export function enqueueOutbox(db: KernelDb, tenantId: string, o: { kind: OutboxKind; ref: string; path: string; body: unknown; now?: number }): void {
  db.run(`INSERT OR IGNORE INTO cp_outbox (tenant_id, kind, dedupe_key, path, body_json, created_at) VALUES (?,?,?,?,?,?)`, [tenantId, o.kind, o.ref, o.path, JSON.stringify(o.body), new Date(o.now ?? Date.now()).toISOString()]);
}
export function outboxState(db: KernelDb, tenantId: string, kind: OutboxKind, ref: string): { sent_at: string | null; attempts: number; last_error: string | null } | null {
  return db.get(`SELECT sent_at, attempts, last_error FROM cp_outbox WHERE tenant_id = ? AND kind = ? AND dedupe_key = ?`, [tenantId, kind, ref]) ?? null;
}

export class FirmGovernanceService {
  private readonly d: FirmGovernanceDeps;
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  /** 云端有没有治理文件这项能力：null = 还没问到。 */
  supported: boolean | null = null;
  lastError: string | null = null;

  constructor(d: FirmGovernanceDeps) {
    this.d = d;
  }
  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
  private iso(t = this.now()): string {
    return new Date(t).toISOString();
  }

  /** 治理文件验签、核对后留存：只收更高或相同版本（相同版本取签发更晚的，有效期随之延长）。 */
  apply(envelope: unknown): { accepted: boolean; changed: boolean; code?: string } {
    const { db, tenantId } = this.d;
    const raw = this.d.openSigned<FirmGovernanceBody>(envelope, "kwl-firm-governance");
    if (!raw) return this.reject("governance_signature", "本所治理文件的控制面签名核对不通过");
    const v = validateGovernance(raw, tenantId);
    if (!v.ok) return this.reject(v.reason, "本所治理文件格式不合格，或不是本所的");
    const b = v.value;
    const now = this.now();
    if (Date.parse(b.issued_at) > now + 10 * 60_000) return this.reject("issued_in_future", "本所治理文件的签发时刻在未来");
    if (!(Date.parse(b.expires_at) > now)) return this.reject("governance_expired", "本所治理文件已过期");
    const cur = governanceBody(db, tenantId);
    if (cur && b.version < cur.version) return this.reject("governance_version_regressed", `本所治理文件版本从 ${cur.version} 变为 ${b.version}（控制面数据可能被回退），未采用`);
    if (cur && b.version === cur.version) {
      const core = (x: FirmGovernanceBody) => digestOf({ ...x, issued_at: "", expires_at: "", confirmations: [...x.confirmations].sort((p, q) => (p.id < q.id ? -1 : 1)) });
      // 同版本内容不同：只许“到期的确认记录不再列出”（由时间推移造成），其余一律不收
      const still = new Set(b.confirmations.map((c) => c.id));
      const trimmed = { ...cur, confirmations: cur.confirmations.filter((c) => still.has(c.id) || Date.parse(c.expires_at) > Date.parse(b.issued_at)) };
      if (core(b) !== core(trimmed)) return this.reject("governance_content_conflict", "同一版本的本所治理文件内容不同，未采用");
      if (Date.parse(b.issued_at) <= Date.parse(cur.issued_at)) return { accepted: true, changed: false };
    }
    const at = this.iso();
    const bad: RiskMember[] = [];
    db.tx(() => {
      db.run(
        `INSERT INTO firm_governance (tenant_id, version, body_json, accepted_at) VALUES (?,?,?,?)
         ON CONFLICT(tenant_id) DO UPDATE SET version = excluded.version, body_json = excluded.body_json, accepted_at = excluded.accepted_at`,
        [tenantId, b.version, JSON.stringify(b), at],
      );
      const good: RiskMember[] = [];
      for (const r of b.risk) (riskEntryProblem(db, tenantId, r) === null ? good : bad).push(r);
      for (const r of good) {
        const had = db.get(`SELECT 1 AS x FROM risk_appointments WHERE tenant_id = ? AND user_id = ? AND at = ?`, [tenantId, r.uid, r.at]);
        if (had) continue;
        db.run(`INSERT INTO risk_appointments (tenant_id, user_id, appointed_by, confirmed_by, at) VALUES (?,?,?,?,?)`, [tenantId, r.uid, r.appointed_by, r.confirmed_by, r.at]);
        this.d.audit("governance.risk_appointed", "user", r.uid, { appointed_by: r.appointed_by, confirmed_by: r.confirmed_by, at: r.at });
      }
      for (const o of db.all<{ user_id: string; at: string }>(`SELECT user_id, at FROM risk_appointments WHERE tenant_id = ? AND ended_at IS NULL`, [tenantId])) {
        if (good.some((r) => r.uid === o.user_id && r.at === o.at)) continue;
        db.run(`UPDATE risk_appointments SET ended_at = ? WHERE tenant_id = ? AND user_id = ? AND at = ?`, [at, tenantId, o.user_id, o.at]);
        this.d.audit("governance.risk_ended", "user", o.user_id, { at });
      }
      for (const c of b.confirmations) {
        const r = db.run(
          `INSERT OR IGNORE INTO matter_confirmation_records (confirmation_id, tenant_id, matter_id, action, requested_by, owners_json, confirmed_by, confirmed_at, expires_at, seen_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
          [c.id, tenantId, c.matter_id, c.action, c.requested_by, JSON.stringify(c.owners), c.confirmed_by, c.confirmed_at, c.expires_at, at],
        );
        if (r.changes > 0) this.d.audit("matter.confirmation_seen", "matter", c.matter_id, { id: c.id, action: c.action, confirmed_by: c.confirmed_by, requested_by: c.requested_by });
      }
    });
    for (const r of bad) this.d.alert("governance", "risk_entry_invalid", r.uid, `风控任命不合规（${riskEntryProblem(db, tenantId, r) ?? "?"}）：本机不认`);
    this.projectIsolation();
    const changed = !cur || cur.version !== b.version;
    if (changed) this.d.onChanged?.(b);
    return { accepted: true, changed };
  }
  /** 隔离名单投影到本机；成员链后到的，下一轮同步再核一次撤销 */
  private projectIsolation(): void {
    projectIsolations(this.d.db, this.d.tenantId, governanceBody(this.d.db, this.d.tenantId), this.d.everOwnersOf ?? (() => []));
  }
  private reject(code: string, detail: string): { accepted: false; changed: false; code: string } {
    this.d.alert("governance", code, null, detail);
    return { accepted: false, changed: false, code };
  }

  /** 一轮：取治理文件、每天取一次审计链头、发出待上报的。失败不抛（下次同步再来）；同一时刻只跑一轮。 */
  sync(): Promise<void> {
    if (!this.d.call) return Promise.resolve();
    if (this.running) {
      // 进行中的那一轮可能是变更之前取的：排一轮在后面，调用的人等到的是此刻之后的结果（多次叫到只排一轮）
      this.queued ??= this.running.catch(() => undefined).then(() => {
        this.queued = null;
        return this.sync();
      });
      return this.queued;
    }
    this.running = this.doSync().finally(() => {
      this.running = null;
    });
    return this.running;
  }
  private async doSync(): Promise<void> {
    const call = this.d.call!;
    const g = await call("GET", "/v1/firm-governance").catch(() => null);
    if (g?.ok) {
      this.supported = true;
      const r = this.apply(g.json);
      this.lastError = r.accepted ? null : (r.code ?? "rejected");
    } else if (g && (g.status === 404 || g.error === "cp_path_not_allowed")) {
      this.supported = false;
      this.lastError = "unsupported";
    } else this.lastError = g?.error ?? "unreachable";
    this.projectIsolation();
    if (this.supported) this.d.beforeFlush?.();
    await this.syncAuditHeads().catch(() => undefined);
    await this.flush().catch(() => undefined);
  }

  // ─── 发件箱 ───

  async flush(kind?: OutboxKind): Promise<{ sent: number; left: number }> {
    const { db, tenantId } = this.d;
    if (!this.d.call) return { sent: 0, left: 0 };
    let sent = 0;
    for (const r of db.all<{ outbox_id: number; kind: OutboxKind; dedupe_key: string; method: string; path: string; body_json: string; attempts: number }>(
      `SELECT outbox_id, kind, dedupe_key, method, path, body_json, attempts FROM cp_outbox WHERE tenant_id = ? AND sent_at IS NULL AND ${kind ? "kind = ?" : "(next_at IS NULL OR next_at <= ?)"} ORDER BY outbox_id LIMIT 100`,
      // 点名要发某一类（有人在等结果）时不看退避时刻
      [tenantId, kind ?? this.iso()],
    )) {
      const a = await this.d.call(r.method, r.path, JSON.parse(r.body_json)).catch((e: unknown) => ({ ok: false as const, error: String((e as Error)?.message ?? e).slice(0, 80), status: undefined }));
      if (a.ok) {
        db.run(`UPDATE cp_outbox SET sent_at = ?, reply_json = ?, attempts = attempts + 1, last_error = NULL WHERE outbox_id = ?`, [this.iso(), JSON.stringify(a.json).slice(0, 4000), r.outbox_id]);
        sent += 1;
        this.d.onSent?.(r.kind, r.dedupe_key, a.json);
        continue;
      }
      // 云端没有这个人的账号（没有启用账号的旧律所）、或不是团队：这条记不进去，再发也一样——按“已送到、云端不记”了结，否则被移出的副本永远擦不掉
      if (r.kind === "member_removal" && (a.error === "member_unknown" || a.error === "not_team")) {
        db.run(`UPDATE cp_outbox SET sent_at = ?, reply_json = ?, attempts = attempts + 1, last_error = ? WHERE outbox_id = ?`, [this.iso(), JSON.stringify({ refused: a.error }), a.error, r.outbox_id]);
        this.d.onSent?.(r.kind, r.dedupe_key, {});
        continue;
      }
      // 本人回执被明确拒收，再发也一样：了结这条、撤回本机记下的回答，提醒重新挂出来（原因由 devices.own_answer 说给本人）
      if (r.kind === "device_receipt" && ["receipt_older_device", "receipt_final", "receipt_same_device", "device_unknown"].includes(a.error)) {
        db.tx(() => {
          db.run(`UPDATE cp_outbox SET sent_at = ?, attempts = attempts + 1, last_error = ? WHERE outbox_id = ?`, [this.iso(), a.error, r.outbox_id]);
          db.run(`UPDATE own_device_notices SET answer = NULL, answered_at = NULL WHERE tenant_id = ? AND device_id = ?`, [tenantId, r.dedupe_key.slice(0, r.dedupe_key.lastIndexOf(":"))]);
        });
        continue;
      }
      // 返还申请被明确答复“没有可返还的”：了结，不反复报
      if (r.kind === "refund" && (REFUND_FINAL.has(a.error) || (a.error === "refund_rows_unknown" && r.attempts >= 8))) {
        db.run(`UPDATE cp_outbox SET sent_at = ?, attempts = attempts + 1, last_error = ? WHERE outbox_id = ?`, [this.iso(), a.error, r.outbox_id]);
        continue;
      }
      db.run(`UPDATE cp_outbox SET attempts = attempts + 1, last_error = ?, next_at = ? WHERE outbox_id = ?`, [a.error.slice(0, 80), this.iso(this.now() + Math.min(60_000 * 2 ** Math.min(r.attempts, 8), 3600_000)), r.outbox_id]);
      // 连不上就不逐条试了
      if (a.status === undefined) break;
    }
    const left = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM cp_outbox WHERE tenant_id = ? AND sent_at IS NULL`, [tenantId])?.n ?? 0;
    return { sent, left };
  }

  // ─── 审计链头（G1a）：每天取一次、存本机；已存过的不许变，也要与本机留存的操作记录对得上 ───

  storedHeads(): AuditDailyHead[] {
    return this.d.db.all<AuditDailyHead>(`SELECT date, seq, hash, signed_at FROM cp_audit_heads WHERE tenant_id = ? ORDER BY date`, [this.d.tenantId]);
  }

  async syncAuditHeads(force = false): Promise<{ ok: boolean; reason?: string; stored: number } | null> {
    const { db, tenantId } = this.d;
    if (!this.d.call) return null;
    const last = db.get<{ at: string | null }>(`SELECT MAX(stored_at) AS at FROM cp_audit_heads WHERE tenant_id = ?`, [tenantId])?.at;
    if (!force && last && this.now() - Date.parse(last) < HEADS_EVERY_MS) return null;
    const r = await this.d.call("GET", "/v1/audit/heads").catch(() => null);
    if (!r?.ok) return null;
    return this.applyAuditHeads(r.json);
  }

  applyAuditHeads(envelope: unknown): { ok: boolean; reason?: string; stored: number } {
    const { db, tenantId } = this.d;
    const fail = (reason: string, date: string | null, detail: string) => {
      this.d.alert("audit", `cloud_audit_${reason}`, date, detail);
      return { ok: false, reason, stored: 0 };
    };
    const b = this.d.openSigned<AuditHeadsBody>(envelope, "kwl-audit-heads");
    if (!b || b.tid !== tenantId) return fail("heads_signature", null, "中软操作记录的每日链头签名核对不通过");
    if (auditHeadsProblem(b.heads)) return fail("heads_malformed", null, "中软操作记录的每日链头格式不合格");
    const stored = this.storedHeads();
    const cmp = verifyAuditHeads(stored, b.heads);
    if (!cmp.ok) return fail(cmp.reason, cmp.date, `中软操作记录与本机留存的每日链头对不上（${cmp.date ?? "?"}）：已给出的记录可能被改过。请联系中软核实，并保留本机导出的记录`);
    const have = new Set(stored.map((h) => h.date));
    const at = this.iso();
    let n = 0;
    db.tx(() => {
      for (const h of b.heads) {
        if (have.has(h.date)) continue;
        db.run(`INSERT INTO cp_audit_heads (tenant_id, date, seq, hash, signed_at, stored_at) VALUES (?,?,?,?,?,?)`, [tenantId, h.date, h.seq, h.hash, h.signed_at, at]);
        n += 1;
      }
      if (n === 0 && stored.length > 0) db.run(`UPDATE cp_audit_heads SET stored_at = ? WHERE tenant_id = ? AND date = ?`, [at, tenantId, stored[stored.length - 1]!.date]);
    });
    const against = this.checkHeadsAgainstStored();
    if (!against.ok) return fail(against.reason!, against.date ?? null, `本机留存的中软操作记录与每日链头对不上（${against.date ?? "?"}）：请联系中软核实`);
    return { ok: true, stored: n };
  }

  /** 拿本机留存的操作记录核每日链头（管理员、合伙人、风控的电脑取过流水才有记录；没取全的只核取到的那一段）。 */
  checkHeadsAgainstStored(): { ok: boolean; reason?: string; date?: string | null; records: number } {
    const { db, tenantId } = this.d;
    const rows = db.all<{ seq: number; at: string; actor_kind: string; actor_id: string; actor_fp: string | null; action: string; target: string | null; result: string; prev: string; hash: string; detail_json: string | null }>(
      `SELECT seq, at, actor_kind, actor_id, actor_fp, action, target, result, prev, hash, detail_json FROM cp_audit_records WHERE tenant_id = ? ORDER BY seq`,
      [tenantId],
    );
    if (rows.length === 0 || rows[0]!.seq !== 1) return { ok: true, records: rows.length };
    const recs: CpAuditRecord[] = [];
    for (const r of rows) {
      if (r.seq !== recs.length + 1) break;
      recs.push({ tid: tenantId, seq: r.seq, at: r.at, actor: { kind: r.actor_kind as never, id: r.actor_id, ...(r.actor_fp ? { fp: r.actor_fp } : {}) }, action: r.action, target: r.target, result: r.result, prev: r.prev, hash: r.hash, ...(r.detail_json ? { detail: JSON.parse(r.detail_json) as Record<string, number> } : {}) });
    }
    const heads = this.storedHeads().filter((h) => h.seq <= recs.length);
    const v = verifyHeadsAgainstRecords(heads, recs, tenantId);
    return v.ok ? { ok: true, records: recs.length } : { ok: false, reason: v.reason, date: v.date, records: recs.length };
  }
}

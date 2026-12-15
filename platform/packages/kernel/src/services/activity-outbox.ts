/**
 * 使用统计发件箱（第 75 批，V49 客户活跃与留存指标 P1；设计 A3 §3.3、§3.8、§5.6 P1/P2/P6）。
 *
 * 律师端只记 4 种事件，随控制面同步发给平台运营（POST /v1/devices/activity，与设备登记同一设备签名通道），用于服务跟进与产品改进：
 *
 * | 类型 | 何时写（与业务状态变更同一 SQLite 事务） | 字段（全部枚举 / 小整数） |
 * |---|---|---|
 * | task.started | runs.start 写任务行；runs.node_enqueue 转交节点（由发起成员的电脑在入队时写） | matter_first：本机这个事项的第一个任务 |
 * | task.finished | 任务进入终态：执行器结算（succeeded / partial）、终态迁移（failed / cancelled / timed_out / expired）、
 * |   | 人工对账迁出 reconciling、律师取消、内核自身终止（移出事项 / 本机吊销） | result、deliverables（本次运行的成果版本数，0～20）、attempt（第几次运行，1～20） |
 * | deliverable.approved | review.approve 且 decision = approved | 无 |
 * | deliverable.exported | deliveries.create，action ∈ {download, external_send}（archive 与应用内预览不算） | action |
 *
 * 隐私（硬约束）：事件里没有事项 / 任务 / 成果编号、标题、文件名、文本、当事人、对话、方法代码；只有事件编号、类型、截到分钟的时刻和上表的
 * 枚举 / 小整数（写入按类型白名单重新组装，发送前再按白名单复核一次）。事件编号 = base64url(HMAC-SHA256(activity_key, 标签 ‖ 本机对象编号 ‖ 变体))
 * 前 22 字符：同一业务事实无论重试几次都是同一编号（INSERT OR IGNORE），云端看不到、也反推不出本机编号，不同电脑、不同账号档案之间不可关联。
 *
 * activity_key：每个账号档案在本机生成的 32 字节随机数，存在本档案工作区的 keys/activity-key.json（kwl-sealed/1：数据库主密钥派生的密钥封装，
 * 与设备私钥同一做法）。不上云、不在账本里（账本快照随加密备份）、不进备份（services/backup.ts 的 SKIP）、不进恢复包与设备导出
 * （那两处只取设备密钥与律所根）。从备份恢复到新电脑：恢复出的发件箱清空（原电脑记的事件不由新电脑代发，index.ts 恢复标记处），
 * 新电脑生成新的一把。
 *
 * 排除：示例事项（sample_matters，放过的都算，含已移除的）、幂等键以 sample- 开头的任务、所内节点（证书角色 node：上下文为空，什么都不写）。
 * 同事电脑上发起、经同步收到的任务不在本机迁移状态，也就不写（由发起它的电脑写）。
 *
 * 本批缺省（待拍板，可改）：使用统计上报缺省开启，在律师端“数据去向”如实披露；不做律所管理员关闭开关；task.started 不带方法代码。
 */
import { createHmac, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { KernelDb } from "../db.ts";
import { readSecretFile, writeStagedSecret } from "../devices.ts";
import { LIVE_ARTIFACT } from "./attempt-supersede.ts";
import { localRunSql } from "./run-ownership.ts";

export const ACTIVITY_TYPES = ["task.started", "task.finished", "deliverable.approved", "deliverable.exported"] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
export const ACTIVITY_RESULTS = ["succeeded", "partial", "failed", "cancelled", "timed_out", "expired"] as const;
export type ActivityResult = (typeof ACTIVITY_RESULTS)[number];
export const ACTIVITY_EXPORT_ACTIONS = ["download", "external_send"] as const;
export type ActivityExportAction = (typeof ACTIVITY_EXPORT_ACTIONS)[number];

/** 每批至多（与云端契约同一口径）。 */
export const ACTIVITY_BATCH_MAX = 200;
/** deliverables / attempt 的封顶。 */
export const ACTIVITY_DELIVERABLES_MAX = 20;
export const ACTIVITY_ATTEMPT_MAX = 20;
/** 已发送（或丢弃）的保留多久后删。 */
export const ACTIVITY_KEEP_MS = 7 * 24 * 3600_000;
/** 超过多久没发出的标 dropped = too_old（云端也拒收早于 40 天的）。 */
export const ACTIVITY_MAX_AGE_MS = 40 * 24 * 3600_000;
/** 整批被云端判为不合格（400 activity_invalid）几次后丢弃（防一批坏数据永远堵住发件箱）。 */
export const ACTIVITY_REJECT_STRIKES = 3;
/** 事件编号格式（与云端契约同一口径）。 */
export const ACTIVITY_ID_RE = /^[A-Za-z0-9_-]{22}$/;
/** 本机丢弃原因代码（云端给的只认 too_old / rate_limited，其余记 rejected）。 */
export const ACTIVITY_DROP_REASONS = ["too_old", "rate_limited", "rejected", "invalid"] as const;
export type ActivityDropReason = (typeof ACTIVITY_DROP_REASONS)[number];

/** activity_key 文件（工作区 keys/ 下；不进备份，见 services/backup.ts 的 SKIP）。 */
export const ACTIVITY_KEY_FILE = "activity-key.json";

/**
 * 写事件的上下文（每个账号档案一份；内核进程只打开一个档案）。为空 = 不写：所内节点（证书角色 node）、待激活形态。
 */
export interface ActivityContext {
  /** 本账号档案的 32 字节随机钥。 */
  key: Buffer;
  /** 本机设备编号：matter_first 只看这台电脑发起的任务（同事电脑上发起、经同步收到的不算）。未给出 = 单机用例，全部按本机。 */
  selfDeviceId?: string | undefined;
  /** 用例调时钟。 */
  now?: (() => number) | undefined;
  /** V55 G0④：本所关闭了使用统计（治理文件 usage_stats = off）——不采集。 */
  off?: (() => boolean) | undefined;
}

/** 发给云端的一条事件（顶层键严格按类型白名单）。 */
export type ActivityWireEvent =
  | { id: string; type: "task.started"; at: string; matter_first: boolean }
  | { id: string; type: "task.finished"; at: string; result: ActivityResult; deliverables: number; attempt: number }
  | { id: string; type: "deliverable.approved"; at: string }
  | { id: string; type: "deliverable.exported"; at: string; action: ActivityExportAction };

const TAG: Readonly<Record<ActivityType, string>> = { "task.started": "ts", "task.finished": "tf", "deliverable.approved": "da", "deliverable.exported": "de" };

/** 读（或首次生成）本档案的 activity_key。文件损坏或解封失败时换一把新的（已写入的事件带着原编号照常补发）。 */
export function loadOrCreateActivityKey(keysDir: string): Buffer {
  const path = join(keysDir, ACTIVITY_KEY_FILE);
  if (existsSync(path)) {
    try {
      const f = readSecretFile<{ v?: unknown; key?: unknown }>(path);
      const k = typeof f?.key === "string" ? Buffer.from(f.key, "base64") : Buffer.alloc(0);
      if (k.length === 32) return k;
    } catch {
      // 解封失败或格式不对：下面换一把新的
    }
  }
  const key = randomBytes(32);
  writeStagedSecret(path, { v: 1, key: key.toString("base64"), created_at: new Date().toISOString() });
  return key;
}

/** 事件编号：base64url(HMAC-SHA256(key, 标签 + "\n" + 本机对象编号 [+ "\n" + 变体])) 前 22 字符。 */
export function activityEventId(key: Buffer, type: ActivityType, localId: string, variant?: string): string {
  const msg = variant === undefined ? `${TAG[type]}\n${localId}` : `${TAG[type]}\n${localId}\n${variant}`;
  return createHmac("sha256", key).update(msg, "utf8").digest("base64url").slice(0, 22);
}

/** 时刻截到分钟（ISO）。 */
export function activityMinute(ms: number): string {
  return new Date(Math.floor(ms / 60_000) * 60_000).toISOString();
}

const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.trunc(Number.isFinite(n) ? n : lo)));

/** 按类型白名单组装字段；不合格返回 null（不写、不发）。 */
export function activityAttrsOf(type: ActivityType, raw: Record<string, unknown>): Record<string, unknown> | null {
  switch (type) {
    case "task.started":
      return typeof raw.matter_first === "boolean" ? { matter_first: raw.matter_first } : null;
    case "task.finished":
      if (!(ACTIVITY_RESULTS as readonly unknown[]).includes(raw.result)) return null;
      if (!isInt(raw.deliverables, 0, ACTIVITY_DELIVERABLES_MAX) || !isInt(raw.attempt, 1, ACTIVITY_ATTEMPT_MAX)) return null;
      return { result: raw.result, deliverables: raw.deliverables, attempt: raw.attempt };
    case "deliverable.approved":
      return {};
    case "deliverable.exported":
      return (ACTIVITY_EXPORT_ACTIONS as readonly unknown[]).includes(raw.action) ? { action: raw.action } : null;
    default:
      return null;
  }
}

/**
 * 写一条事件（须在业务状态变更的同一事务里调用；本函数自身不开事务）。上下文为空即不写。
 * 返回事件编号（写入或已存在）；字段不合白名单返回 null。
 */
export function noteActivity(db: KernelDb, ctx: ActivityContext | null | undefined, type: ActivityType, localId: string, attrs: Record<string, unknown>, variant?: string): string | null {
  if (!ctx || ctx.off?.()) return null;
  const clean = activityAttrsOf(type, attrs);
  if (!clean || !localId) return null;
  const now = ctx.now?.() ?? Date.now();
  const id = activityEventId(ctx.key, type, localId, variant);
  db.run(`INSERT OR IGNORE INTO activity_outbox (event_id, type, at, attrs, created_at) VALUES (?,?,?,?,?)`, [id, type, activityMinute(now), JSON.stringify(clean), new Date(now).toISOString()]);
  return id;
}

/** 示例事项（放过的都算，含已移除的）。 */
function isSampleMatter(db: KernelDb, matterId: string): boolean {
  return !!db.get(`SELECT 1 AS x FROM sample_matters WHERE matter_id = ?`, [matterId]);
}

const sampleKey = (k: string | null | undefined) => typeof k === "string" && k.startsWith("sample-");

/**
 * 本机这个事项里除 excludeRunId / excludeTaskId 之外还有没有（计入统计的）任务：本机发起的任务（幂等键 sample- 开头的不算），
 * 或本人转交节点的任务。
 */
function matterHasEarlierTask(db: KernelDb, ctx: ActivityContext, matterId: string, userId: string, o: { excludeRunId?: string; excludeTaskId?: string }): boolean {
  const notSample = `r.idempotency_key NOT LIKE 'sample-%'`;
  const run = ctx.selfDeviceId
    ? db.get(`SELECT 1 AS x FROM runs r WHERE r.matter_id = ? AND r.run_id <> ? AND ${notSample} AND ${localRunSql("r")} LIMIT 1`, [matterId, o.excludeRunId ?? "", ctx.selfDeviceId])
    : db.get(`SELECT 1 AS x FROM runs r WHERE r.matter_id = ? AND r.run_id <> ? AND ${notSample} LIMIT 1`, [matterId, o.excludeRunId ?? ""]);
  if (run) return true;
  return !!db.get(`SELECT 1 AS x FROM node_tasks WHERE matter_id = ? AND created_by = ? AND task_id <> ? LIMIT 1`, [matterId, userId, o.excludeTaskId ?? ""]);
}

/** task.started（runs.start 插入任务行之后、同一事务里调用）。 */
export function noteTaskStarted(db: KernelDb, ctx: ActivityContext | null | undefined, runId: string): string | null {
  if (!ctx) return null;
  const run = db.get<{ matter_id: string; idempotency_key: string; created_by: string }>(`SELECT matter_id, idempotency_key, created_by FROM runs WHERE run_id = ?`, [runId]);
  if (!run || sampleKey(run.idempotency_key) || isSampleMatter(db, run.matter_id)) return null;
  const first = !matterHasEarlierTask(db, ctx, run.matter_id, run.created_by, { excludeRunId: runId });
  return noteActivity(db, ctx, "task.started", runId, { matter_first: first });
}

/** task.started（runs.node_enqueue 登记节点任务之后、同一事务里调用：节点上代跑的任务由发起成员的电脑在入队时写）。 */
export function noteNodeTaskStarted(db: KernelDb, ctx: ActivityContext | null | undefined, taskId: string, matterId: string, userId: string, idempotencyKey: string): string | null {
  if (!ctx || sampleKey(idempotencyKey) || isSampleMatter(db, matterId)) return null;
  const first = !matterHasEarlierTask(db, ctx, matterId, userId, { excludeTaskId: taskId });
  return noteActivity(db, ctx, "task.started", taskId, { matter_first: first });
}

/**
 * 第几次运行：1 + 律师“重新运行”（runs.retry，failed → queued）的次数（审计 run.retry 按任务计）。崩溃后恢复执行不算新的一次——
 * 同一 run、同一次运行的结束事件只有一条（A3 §3.8“恢复执行”）。
 */
export function runAttemptNo(db: KernelDb, runId: string): number {
  const n = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'run.retry' AND object_kind = 'run' AND object_id = ?`, [runId])?.n ?? 0;
  return clamp(1 + n, 1, ACTIVITY_ATTEMPT_MAX);
}

/** task.finished（任务进入终态的同一事务里调用；调用方只在这一次迁移确实生效时调用）。 */
export function noteTaskFinished(db: KernelDb, ctx: ActivityContext | null | undefined, runId: string, result: ActivityResult): string | null {
  if (!ctx) return null;
  const run = db.get<{ matter_id: string; idempotency_key: string }>(`SELECT matter_id, idempotency_key FROM runs WHERE run_id = ?`, [runId]);
  if (!run || sampleKey(run.idempotency_key) || isSampleMatter(db, run.matter_id)) return null;
  const attempt = runAttemptNo(db, runId);
  // 本次运行的成果版本数：已被重新运行取代的旧草稿不算（LIVE_ARTIFACT）
  const n = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM artifact_versions WHERE run_id = ? AND ${LIVE_ARTIFACT}`, [runId])?.n ?? 0;
  return noteActivity(db, ctx, "task.finished", runId, { result, deliverables: clamp(n, 0, ACTIVITY_DELIVERABLES_MAX), attempt }, String(attempt));
}

/** 成果所属事项与任务是不是示例。 */
function sampleArtifact(db: KernelDb, artifactVersionId: string): boolean {
  const a = db.get<{ matter_id: string; idempotency_key: string | null }>(
    `SELECT a.matter_id, r.idempotency_key FROM artifact_versions a LEFT JOIN runs r ON r.run_id = a.run_id WHERE a.artifact_version_id = ?`,
    [artifactVersionId],
  );
  return !a || sampleKey(a.idempotency_key) || isSampleMatter(db, a.matter_id);
}

/** deliverable.approved（review.approve 批准写入的同一事务里调用；驳回不调用）。 */
export function noteDeliverableApproved(db: KernelDb, ctx: ActivityContext | null | undefined, artifactVersionId: string): string | null {
  if (!ctx || sampleArtifact(db, artifactVersionId)) return null;
  return noteActivity(db, ctx, "deliverable.approved", artifactVersionId, {});
}

/** deliverable.exported（deliveries.create 写交付记录的同一事务里调用；archive 不调用）。 */
export function noteDeliverableExported(db: KernelDb, ctx: ActivityContext | null | undefined, deliveryId: string, artifactVersionId: string, action: string): string | null {
  if (!ctx || !(ACTIVITY_EXPORT_ACTIONS as readonly string[]).includes(action) || sampleArtifact(db, artifactVersionId)) return null;
  return noteActivity(db, ctx, "deliverable.exported", deliveryId, { action });
}

// ─── 发件箱：取待发、标已发 / 丢弃、清理（控制面同步的 activity 一步用） ───

interface OutboxRow {
  event_id: string;
  type: string;
  at: string;
  attrs: string;
}

/** 发送前按白名单复核一行（库被改过、或旧版本写的不合格行：不发，标 invalid）。 */
export function wireOf(row: OutboxRow): ActivityWireEvent | null {
  if (!ACTIVITY_ID_RE.test(row.event_id) || !(ACTIVITY_TYPES as readonly string[]).includes(row.type)) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(row.at) || !Number.isFinite(Date.parse(row.at))) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(row.attrs);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const type = row.type as ActivityType;
  const clean = activityAttrsOf(type, raw as Record<string, unknown>);
  if (!clean || Object.keys(raw as object).length !== Object.keys(clean).length) return null;
  return { id: row.event_id, type, at: row.at, ...clean } as ActivityWireEvent;
}

export function pendingActivity(db: KernelDb, limit = ACTIVITY_BATCH_MAX, now = Date.now()): ActivityWireEvent[] {
  const out: ActivityWireEvent[] = [];
  const bad: string[] = [];
  for (const r of db.all<OutboxRow>(`SELECT event_id, type, at, attrs FROM activity_outbox WHERE sent_at IS NULL AND dropped IS NULL ORDER BY created_at, rowid LIMIT ?`, [Math.max(1, Math.min(ACTIVITY_BATCH_MAX, limit))])) {
    const w = wireOf(r);
    if (w) out.push(w);
    else bad.push(r.event_id);
  }
  if (bad.length > 0) markActivityDropped(db, bad.map((id) => ({ id, reason: "invalid" })), now);
  return out;
}

export function markActivitySent(db: KernelDb, ids: readonly string[], now = Date.now()): number {
  const at = new Date(now).toISOString();
  return db.tx(() => ids.reduce((n, id) => n + db.run(`UPDATE activity_outbox SET sent_at = ? WHERE event_id = ? AND sent_at IS NULL`, [at, id]).changes, 0));
}

export function markActivityDropped(db: KernelDb, items: readonly { id: string; reason: string }[], now = Date.now()): number {
  const at = new Date(now).toISOString();
  return db.tx(() =>
    items.reduce((n, x) => {
      const reason: ActivityDropReason = (ACTIVITY_DROP_REASONS as readonly string[]).includes(x.reason) ? (x.reason as ActivityDropReason) : "rejected";
      return n + db.run(`UPDATE activity_outbox SET dropped = ?, dropped_at = ? WHERE event_id = ? AND sent_at IS NULL AND dropped IS NULL`, [reason, at, x.id]).changes;
    }, 0),
  );
}

/** 这批得到了云端答复（不论结果）：次数加一。 */
export function markActivityAttempted(db: KernelDb, ids: readonly string[]): void {
  db.tx(() => {
    for (const id of ids) db.run(`UPDATE activity_outbox SET attempts = attempts + 1 WHERE event_id = ? AND sent_at IS NULL AND dropped IS NULL`, [id]);
  });
}

/** 整批被判不合格：已被拒满 ACTIVITY_REJECT_STRIKES 次的丢弃（rejected），其余下次再试。返回丢弃条数。 */
export function markActivityRejected(db: KernelDb, ids: readonly string[], now = Date.now()): number {
  const out = ids.filter((id) => (db.get<{ attempts: number }>(`SELECT attempts FROM activity_outbox WHERE event_id = ?`, [id])?.attempts ?? 0) >= ACTIVITY_REJECT_STRIKES);
  return markActivityDropped(db, out.map((id) => ({ id, reason: "rejected" })), now);
}

/** 清理：超过 40 天没发出的标 too_old；已发送或已丢弃满 7 天的删。 */
export function pruneActivity(db: KernelDb, now = Date.now()): { too_old: number; deleted: number } {
  const old = new Date(now - ACTIVITY_MAX_AGE_MS).toISOString();
  const keep = new Date(now - ACTIVITY_KEEP_MS).toISOString();
  const at = new Date(now).toISOString();
  return db.tx(() => {
    const tooOld = db.run(`UPDATE activity_outbox SET dropped = 'too_old', dropped_at = ? WHERE sent_at IS NULL AND dropped IS NULL AND at < ?`, [at, old]).changes;
    const deleted = db.run(`DELETE FROM activity_outbox WHERE (sent_at IS NOT NULL AND sent_at < ?) OR (dropped IS NOT NULL AND dropped_at < ?)`, [keep, keep]).changes;
    return { too_old: tooOld, deleted };
  });
}

/** 诊断与同步日志用的计数（只有数字）。 */
export function activityCounts(db: KernelDb): { pending: number; sent: number; dropped: Record<ActivityDropReason, number> } {
  const rows = db.all<{ k: string; n: number }>(
    `SELECT CASE WHEN sent_at IS NOT NULL THEN 'sent' WHEN dropped IS NOT NULL THEN 'dropped:' || dropped ELSE 'pending' END AS k, COUNT(*) AS n FROM activity_outbox GROUP BY k`,
    [],
  );
  const m = new Map(rows.map((r) => [r.k, r.n]));
  const dropped = Object.fromEntries(ACTIVITY_DROP_REASONS.map((r) => [r, m.get(`dropped:${r}`) ?? 0])) as Record<ActivityDropReason, number>;
  return { pending: m.get("pending") ?? 0, sent: m.get("sent") ?? 0, dropped };
}

/** 控制面客户端用的发件箱接口（client.ts 只认这几项，不碰账本）。 */
export interface ActivityOutboxPort {
  pending(limit: number): ActivityWireEvent[];
  sent(ids: readonly string[]): number;
  dropped(items: readonly { id: string; reason: string }[]): number;
  attempted(ids: readonly string[]): void;
  rejected(ids: readonly string[]): number;
  prune(): void;
  pendingCount(): number;
}

export class ActivityOutbox implements ActivityOutboxPort {
  readonly #db: KernelDb;
  readonly #now: () => number;
  constructor(db: KernelDb, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }
  pending(limit: number): ActivityWireEvent[] {
    return pendingActivity(this.#db, limit, this.#now());
  }
  sent(ids: readonly string[]): number {
    return markActivitySent(this.#db, ids, this.#now());
  }
  dropped(items: readonly { id: string; reason: string }[]): number {
    return markActivityDropped(this.#db, items, this.#now());
  }
  attempted(ids: readonly string[]): void {
    markActivityAttempted(this.#db, ids);
  }
  rejected(ids: readonly string[]): number {
    return markActivityRejected(this.#db, ids, this.#now());
  }
  prune(): void {
    pruneActivity(this.#db, this.#now());
  }
  pendingCount(): number {
    return this.#db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM activity_outbox WHERE sent_at IS NULL AND dropped IS NULL`, [])?.n ?? 0;
  }
}

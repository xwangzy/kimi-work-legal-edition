/** 不经引擎的短任务登记（V55）：出站闸门按这张表核对令牌，任务一结束或被停止，同一令牌不能再发请求。 */
import type { EgressPurpose } from "@zr-legal/firm-trust/purposes";
import type { KernelDb } from "../db.ts";

export const SHORT_TASK_KINDS = ["edit", "method", "point", "intent", "analysis", "batch"] as const;
export type ShortTaskKind = (typeof SHORT_TASK_KINDS)[number];
export const SHORT_TASK_LABEL: Readonly<Record<ShortTaskKind, string>> = { edit: "按意见修改", method: "整理成方法", point: "改写要点", intent: "认出要用的方法", analysis: "分析台", batch: "批量同类文书" };
/** 每类短任务的出站用途（V55 S1）。读材料、整理与评估都是逐份或逐块的有界映射，归“映射”。 */
export const SHORT_TASK_USE: Readonly<Record<ShortTaskKind, EgressPurpose>> = { edit: "edit", method: "method", point: "learn", intent: "task", analysis: "mapping", batch: "mapping" };
export const isShortTaskId = (id: unknown): id is string => typeof id === "string" && /^(?:edit|stk)_/.test(id);

export function beginShortTask(db: KernelDb, t: { task_id: string; tenant_id: string; user_id: string; matter_id: string; kind: ShortTaskKind; subject_id?: string | null }): void {
  db.run(`INSERT INTO short_tasks (task_id, tenant_id, user_id, matter_id, kind, subject_id, status, created_at) VALUES (?,?,?,?,?,?,'running',?)`, [t.task_id, t.tenant_id, t.user_id, t.matter_id, t.kind, t.subject_id ?? null, new Date().toISOString()]);
}
export function endShortTask(db: KernelDb, taskId: string, status: "done" | "failed" | "stopped"): void {
  db.run(`UPDATE short_tasks SET status = ?, finished_at = ? WHERE task_id = ? AND status = 'running'`, [status, new Date().toISOString(), taskId]);
}
/** 启动时：上次退出没做完的不会自己续上。 */
export const recoverShortTasks = (db: KernelDb): number => db.run(`UPDATE short_tasks SET status = 'stopped', finished_at = ? WHERE status = 'running'`, [new Date().toISOString()]).changes;

export function shortTaskForClaims(db: KernelDb, claims: { rid?: string | undefined; uid?: string | undefined; tid?: string | undefined; mid?: string | undefined; jti?: string | undefined }, revoked: { rids: ReadonlySet<string>; jtis: ReadonlySet<string> }): { runId: string; matterId: string; tenantId: string } | string {
  if (claims.jti && revoked.jtis.has(claims.jti)) return "token_revoked";
  if (revoked.rids.has(claims.rid!)) return "run_cancelled";
  const row = db.get<{ status: string; tenant_id: string; user_id: string; matter_id: string }>(`SELECT status, tenant_id, user_id, matter_id FROM short_tasks WHERE task_id = ?`, [claims.rid!]);
  if (!row) return "short_task_unknown";
  if (row.status !== "running") return "short_task_not_running";
  if (row.user_id !== claims.uid || row.tenant_id !== claims.tid || (claims.mid !== undefined && claims.mid !== row.matter_id)) return "claims_mismatch";
  return { runId: claims.rid!, matterId: row.matter_id, tenantId: row.tenant_id };
}

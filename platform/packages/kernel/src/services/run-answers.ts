/** 一个任务（含追问链）里律师说过什么：executor 的独立复核与任务结束时的写回共用。纯查询。 */
import type { KernelDb } from "../db.ts";

/**
 * 律师在这些任务里的作答与退回计划的意见（代号形态），按账本先后（第 55 批 K2）：取自镜像进 run_events 的
 * agent.question_answered / agent.approval_decided 载荷里的 answer_lines。纯查询。
 */
export function ledgerAnswers(db: KernelDb, runIds: readonly string[]): string[] {
  if (runIds.length === 0) return [];
  const rows = db.all<{ payload: string }>(
    `SELECT payload FROM run_events WHERE run_id IN (${runIds.map(() => "?").join(",")}) AND type IN ('agent.question_answered','agent.approval_decided') ORDER BY event_id`,
    [...runIds],
  );
  const out: string[] = [];
  for (const r of rows) {
    let lines: unknown = null;
    try {
      lines = JSON.parse(r.payload)?.answer_lines;
    } catch {
      lines = null;
    }
    if (Array.isArray(lines)) for (const l of lines) if (typeof l === "string" && l) out.push(l);
  }
  return out;
}

/** 追问链上的各次任务，从最初那次到本次（沿 input_snapshot.followup_of 回溯；防环，至多 100 步）。不是追问时只有本次。 */
export function followUpChain(db: KernelDb, runId: string): string[] {
  const chain: string[] = [];
  let cur: string | null = runId;
  while (cur && chain.length < 100 && !chain.includes(cur)) {
    chain.unshift(cur);
    const raw: string | null | undefined = db.get<{ input_snapshot: string | null }>(`SELECT input_snapshot FROM runs WHERE run_id = ?`, [cur])?.input_snapshot;
    let prev: unknown = null;
    try {
      prev = JSON.parse(raw ?? "{}")?.followup_of;
    } catch {
      prev = null;
    }
    cur = typeof prev === "string" && prev ? prev : null;
  }
  return chain;
}

/** 只留律师自己说的那一半：作答去掉助手写的问题，退回意见去掉系统加的前缀（写回事项记录只认律师的话）。 */
export const lawyerAnswers = (db: KernelDb, runIds: readonly string[]): string[] =>
  ledgerAnswers(db, runIds).map((l) => l.replace(/^问：[\s\S]*?　答：/, "").replace(/^律师退回计划时的修改意见：/, ""));

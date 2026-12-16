/**
 * 账本上每个任务的四个数（V55 02 §4.7、04 §9.2 A3）：首次写入之后的命中率、过期重写次数、输出占比、回读原文的量。
 * 都从已有的记录算出来，不另存：每次模型调用的用量（usage_records）、这次调用的用途（egress_records 的签名备注）、工具操作摘要。
 *
 * 同一个任务里不同用途各是各的会话（正文与独立复核的前缀不同），分开算再合计，否则复核的首次写入会被当成“重写”。
 */
import type { KernelDb } from "../db.ts";
import { MATERIAL_READ_TOOL } from "../tools/result-summary.ts";

/** 缺省缓存时长：两次请求（上一次结束到这一次开始）隔得比它久，前缀要重新写。 */
export const CACHE_TTL_MS = 5 * 60_000;
/** 正文任务的主对话缺省用 1 小时档（V55 恢复第 10 项，D-413）：律师看稿、答问常隔十几分钟，5 分钟档要整段重写；1 小时档写入单价更高，要控成本时配 5m。 */
export const mainCacheTtlOf = (env: Readonly<Record<string, string | undefined>>): "1h" | undefined => (env.ZR_MODEL_CACHE_TTL === "5m" ? undefined : "1h");
const HOUR_MS = 60 * 60_000;
/** 命中不到上一次输入的一半，就算前缀重写了。 */
const REWRITE_BELOW = 0.5;
/** 回读原文按字数折算 token（中文法律文本约每 token 1.6 字）。 */
const CHARS_PER_TOKEN = 1.6;

export interface RunLedger {
  calls: number;
  input: number;
  cached: number;
  output: number;
  /** 首次写入之后各次调用的合计命中率；只有一次调用的为 null */
  hit_rate: number | null;
  /** 隔得太久、前缀过期重写的次数 */
  expired_rewrites: number;
  /** 没过期也重写了的次数（前缀变了：说明有会变的内容排在了前面） */
  other_rewrites: number;
  /** 输出占全部 token 的比例 */
  output_share: number | null;
  /** 任务里回头读材料原文的 token（按字数折算）；老账本没有记字数的为 null */
  reread_tokens: number | null;
}

interface Call { uncached: number; cached: number; output: number; end: number; start: number; use: string }

export function ledgerOfCalls(calls: readonly Call[], reread: number | null, mainTtl?: "1h"): RunLedger {
  const groups = new Map<string, Call[]>();
  for (const c of [...calls].sort((a, b) => a.start - b.start)) groups.set(c.use, [...(groups.get(c.use) ?? []), c]);
  let later = 0;
  let hit = 0;
  let expired = 0;
  let other = 0;
  for (const [use, g] of groups)
    for (let i = 1; i < g.length; i += 1) {
      const c = g[i]!;
      const prev = g[i - 1]!;
      const input = c.uncached + c.cached;
      later += input;
      hit += c.cached;
      if (c.cached < (prev.uncached + prev.cached) * REWRITE_BELOW) c.start - prev.end > (mainTtl && use === "task" ? HOUR_MS : CACHE_TTL_MS) ? (expired += 1) : (other += 1);
    }
  const input = calls.reduce((n, c) => n + c.uncached + c.cached, 0);
  const output = calls.reduce((n, c) => n + c.output, 0);
  return { calls: calls.length, input, cached: calls.reduce((n, c) => n + c.cached, 0), output, hit_rate: later > 0 ? Math.round((hit / later) * 1000) / 1000 : null, expired_rewrites: expired, other_rewrites: other, output_share: input + output > 0 ? Math.round((output / (input + output)) * 1000) / 1000 : null, reread_tokens: reread };
}

export function runLedger(db: KernelDb, runId: string, mainTtl?: "1h"): RunLedger {
  const uses = new Map<string, string>();
  for (const e of db.all<{ request_id: string | null; note: string | null }>(`SELECT request_id, note FROM egress_records WHERE run_id = ? AND request_id IS NOT NULL`, [runId])) {
    try {
      const u = (JSON.parse(e.note ?? "{}") as { use?: unknown }).use;
      if (typeof u === "string") uses.set(e.request_id!, u);
    } catch {
      // 老记录没有用途：按一个会话算
    }
  }
  const calls = db
    .all<{ request_id: string; u: number; c: number; w: number; o: number; latency_ms: number | null; created_at: string }>(`SELECT request_id, tokens_uncached_input AS u, tokens_cached_input AS c, tokens_cache_write AS w, tokens_output AS o, latency_ms, created_at FROM usage_records WHERE run_id = ?`, [runId])
    .map((r): Call => {
      const end = Date.parse(r.created_at);
      return { uncached: r.u, cached: r.c, output: r.o, end, start: end - (r.latency_ms ?? 0), use: uses.get(r.request_id) ?? "" };
    });
  let chars: number | null = null;
  for (const t of db.all<{ result_summary: string | null }>(`SELECT result_summary FROM tool_operations WHERE run_id = ? AND tool = ? AND status = 'succeeded'`, [runId, MATERIAL_READ_TOOL])) {
    const n = Number((JSON.parse(t.result_summary ?? "{}") as { chars?: unknown }).chars);
    if (Number.isFinite(n)) chars = (chars ?? 0) + n;
  }
  const reads = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM tool_operations WHERE run_id = ? AND tool = ?`, [runId, MATERIAL_READ_TOOL])!.n;
  return ledgerOfCalls(calls, chars !== null ? Math.round(chars / CHARS_PER_TOKEN) : reads === 0 ? 0 : null, mainTtl);
}

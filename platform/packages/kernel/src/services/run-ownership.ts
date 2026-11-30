/**
 * 任务归属（第 74 批 FX4；10-真实端到端验收-A P0-1）：任务只在发起它的那台电脑上执行、恢复、改状态、写运行事件。
 *
 * 团队共享事项的任务行与运行事件随事项段同步给同事（只读显示进度与结果）。修前同事电脑把同步来的、状态为 running 的别人的任务
 * 当成自己的：内核启动恢复（queue.recover）把它重新排队并执行——模型请求记在同事的席位上，失败事件写进别人的任务并同步回去，
 * 发起人的页面在任务仍在跑时显示“失败”。
 *
 * 判定（与 services/egress-origin.ts 的 runForeign 同一口径）：经同步收到的任务行在 sync_row_origin 里记着来源电脑（摄取时记下）；
 * 没有来源记录、或来源就是本机 = 这台电脑发起的。本机自己的任务从不经同步收回（本机的段不摄取；别人转发回来的本机任务行
 * 因来源不同按冲突保留本机行，不记来源）。
 *
 * 用在：启动恢复与排队（queue.ts）、执行器入口与写事件（executor.ts）、等待中任务的重启收尾、出站闸门与本机工具端点的令牌活性、
 * 执行类接口（重新运行、继续 / 回答、批准、取消、人工对账、追问），以及摄取时拒收非发起电脑写的运行事件（sync-engine.ts）。
 */
import { DomainError } from "@zr-legal/domain";
import type { KernelDb } from "../db.ts";
import { runForeign } from "./egress-origin.ts";

/** 执行类接口在同事电脑上被调用时的拒绝原因码（detail.reason）。 */
export const FOREIGN_RUN = "foreign_run";

/** SQL 条件：别名 a 的任务是这台电脑发起的（一个占位参数：本机设备编号）。 */
export function localRunSql(a: string): string {
  return `NOT EXISTS (SELECT 1 FROM sync_row_origin o WHERE o.table_name = 'runs' AND o.row_pk = ${a}.run_id AND o.origin_device <> ?)`;
}

/** 任务是不是这台电脑发起的。 */
export function runIsLocal(db: KernelDb, runId: string, selfDevice: string): boolean {
  return !runForeign(db, runId, selfDevice);
}

/** 发起这个任务的电脑（经同步收到的任务记着来源电脑；本机的返回本机编号）。 */
export function runOriginDevice(db: KernelDb, runId: string, selfDevice: string): string {
  return db.get<{ origin_device: string }>(`SELECT origin_device FROM sync_row_origin WHERE table_name = 'runs' AND row_pk = ?`, [runId])?.origin_device ?? selfDevice;
}

/**
 * 同事电脑上调用执行类入口时给律师的说法：说清是谁的任务、到哪台电脑上操作；这里照常显示进度与结果。
 * mine：同一位律师在自己的另一台电脑上发起的。
 */
export function foreignRunMessage(byName: string | null, mine: boolean): string {
  if (mine) return "这是你在另一台电脑上发起的任务：继续、回答、批准、取消、重新运行都请在那台电脑上操作；这里只显示进度与结果。";
  const who = byName ?? "同事";
  return `这是${who}在自己的电脑上发起的任务：继续、回答、批准、取消、重新运行都请在${byName ?? "他"}的电脑上操作；这里只显示进度与结果。`;
}

/** 执行类入口的统一拒绝：同事电脑上的任务只读。 */
export function assertLocalRun(
  db: KernelDb,
  run: { run_id: string; created_by: string },
  selfDevice: string,
  viewerUserId: string,
  nameOf: (userId: string) => string | null,
): void {
  if (runIsLocal(db, run.run_id, selfDevice)) return;
  const mine = run.created_by === viewerUserId;
  const byName = mine ? null : nameOf(run.created_by);
  throw new DomainError("forbidden", foreignRunMessage(byName, mine), 403, { reason: FOREIGN_RUN, by_name: byName, mine });
}

/**
 * 已经写坏的数据（第 74 批 FX4 处理口径，P0-1 修前留下的）：同事电脑往这台电脑发起的任务里写过运行事件（假“失败”“过期”等），
 * 经同步收下后混在本机任务的过程里。任务状态本来就不受影响（任务行只认发起电脑），但任务页按事件显示过程，会显示成失败。
 *
 * 处理：内核启动时删除这类事件——这台电脑发起的任务里、经同步收下（relay_imported 有记）、且本机账本没有签名见证的运行事件
 * （本机写的事件都与签名见证同事务追加，见 executor.ts appendEvent）。三个条件同时满足才删，本机写的一条不动；每个任务记一条审计。
 * 只在有签名事件链的内核上做（生产内核一律有；没有链的单机用例无从区分，不动）。
 *
 * 不做（如实）：被假事件占了同一序号而当时没写进去的本机事件找不回来（事件按“任务 + 序号”去重）；同事电脑上（别人发起的任务）
 * 混进的第三台电脑写的事件分不出是谁写的，不动——那里的任务状态同样以发起电脑为准，修后不再有新的。
 */
export function purgeForeignEventsOnLocalRuns(db: KernelDb, selfDevice: string, audit: (runId: string, matterId: string, removed: number) => void): number {
  if (!db.get(`SELECT 1 AS x FROM signed_events WHERE kind = 'run_event' LIMIT 1`, [])) return 0;
  const rows = db.all<{ event_id: number; run_id: string; matter_id: string }>(
    `SELECT re.event_id, re.run_id, r.matter_id FROM run_events re
       JOIN runs r ON r.run_id = re.run_id
       JOIN relay_imported ri ON ri.t = 'run_events' AND ri.pk = CAST(re.event_id AS TEXT)
      WHERE ${localRunSql("r")}
        AND NOT EXISTS (SELECT 1 FROM signed_events s WHERE s.kind = 'run_event' AND s.ref_id = CAST(re.event_id AS TEXT))`,
    [selfDevice],
  );
  if (rows.length === 0) return 0;
  const byRun = new Map<string, { matterId: string; ids: number[] }>();
  for (const r of rows) {
    const e = byRun.get(r.run_id) ?? { matterId: r.matter_id, ids: [] };
    e.ids.push(r.event_id);
    byRun.set(r.run_id, e);
  }
  db.tx(() => {
    for (const [runId, e] of byRun) {
      for (const id of e.ids) db.run(`DELETE FROM run_events WHERE event_id = ?`, [id]);
      audit(runId, e.matterId, e.ids.length);
    }
  });
  return rows.length;
}

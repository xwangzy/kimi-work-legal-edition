/**
 * 去向记录是不是这台电脑写的（第 74 批；D5a 两机复现的既有问题）。
 *
 * 团队共享事项的去向记录（egress_records）随事项段同步给成员——同事在事项里发起的任务，他电脑上的去向记录也会到我这里，只读显示。
 * 修前：同事的任务还在跑时导出的记录是“预写、还没补全”（completed = 0）；补全只改他本机那一行、不再随同步发出（去向记录只增，
 * 摄取是 INSERT OR IGNORE）。我的内核启动时清扫“未补全的预写”（KernelGate.sweepUnresolved）把这些同事的记录也标成“结果不明、待核对”，
 * 侧栏于是写“有联网记录需要核对”、事项与任务的数据去向里出现“请逐条核实”——而这些记录不是我发出的，我也无从核对。
 *
 * 判定（与 services/matter-folder.ts 的 LOCAL_ORIGIN 同一做法）：经同步收到的去向记录在 sync_row_origin 里记着别的电脑（摄取时记下）；
 * 升级前已收到、没记来源的，按它所属任务的来源判断（任务行收到时一向记来源）。两者都不是别的电脑 = 这台电脑写的。
 * 只有这台电脑写的才清扫、计数、要求核对；同事电脑上的只读显示，结果以他电脑上的为准。
 */
import type { KernelDb } from "../db.ts";

/** SQL 条件：别名 a 的去向记录是这台电脑写的（两个占位参数，都填本机设备编号）。 */
export function localEgressSql(a: string): string {
  return (
    `NOT EXISTS (SELECT 1 FROM sync_row_origin o WHERE o.table_name = 'egress_records' AND o.row_pk = ${a}.record_id AND o.origin_device <> ?)` +
    ` AND NOT EXISTS (SELECT 1 FROM sync_row_origin o WHERE o.table_name = 'runs' AND o.row_pk = ${a}.run_id AND o.origin_device <> ?)`
  );
}

/** 一条去向记录是不是同事电脑上写的（经同步收到）。 */
export function egressRecordForeign(db: KernelDb, rec: { record_id: string; run_id?: string | null }, selfDevice: string): boolean {
  if (db.get(`SELECT 1 AS x FROM sync_row_origin WHERE table_name = 'egress_records' AND row_pk = ? AND origin_device <> ?`, [rec.record_id, selfDevice])) return true;
  return !!rec.run_id && runForeign(db, rec.run_id, selfDevice);
}

/** 任务是不是同事电脑上发起的（任务行经同步收到时记着来源电脑）。 */
export function runForeign(db: KernelDb, runId: string, selfDevice: string): boolean {
  return !!db.get(`SELECT 1 AS x FROM sync_row_origin WHERE table_name = 'runs' AND row_pk = ? AND origin_device <> ?`, [runId, selfDevice]);
}

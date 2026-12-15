/**
 * 上报给律所后台的两类去向记录（V55 G1a，契约 §6）：通用办公的文件去向、对外版导出的标识日志。
 * 都走 firm-governance 的发件箱（发成之前一直留着、退避重试），这里只负责把形状做对。
 */
import { randomBytes } from "node:crypto";
import { isLabelRecord, isOfficeRecord, type LabelRecord, type OfficeRecord } from "@zr-legal/firm-trust";
import type { KernelDb } from "../db.ts";
import { enqueueOutbox } from "./firm-governance.ts";

/** 文件名里的控制字符与方向控制符去掉（导出到表格里会错位），截到 200 字。 */
const cleanName = (s: string): string => s.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, "").slice(0, 200) || "未命名";

export interface OfficeTrace {
  job: string;
  turn: number;
  mode: OfficeRecord["mode"];
  dir: "out" | "in";
  files: readonly { name: string; sha256: string; size: number }[];
}

/** 一轮发出或取回一次；同一轮同一方向只记一条。 */
export function recordOfficeTrace(db: KernelDb, tenantId: string, t: OfficeTrace): void {
  if (t.files.length === 0) return;
  // 一轮产出至多 60 个文件、一条记录至多 50 个：分条
  for (let i = 0; i < t.files.length; i += 50) {
    const r: OfficeRecord = { id: `off_${randomBytes(16).toString("hex")}`, at: new Date().toISOString(), job: t.job, turn: t.turn, mode: t.mode, files: t.files.slice(i, i + 50).map((f) => ({ name: cleanName(f.name), sha256: f.sha256, size: f.size, dir: t.dir })) };
    if (!isOfficeRecord(r)) throw new Error("office_record_invalid");
    enqueueOutbox(db, tenantId, { kind: "office", ref: `${t.job}:${t.turn}:${t.dir}:${i / 50}`, path: "/v1/firm-records/office", body: { records: [r] } });
  }
}

export function recordLabel(db: KernelDb, tenantId: string, f: { sha256: string; size: number }): void {
  const r: LabelRecord = { id: `lbl_${randomBytes(16).toString("hex")}`, at: new Date().toISOString(), sha256: f.sha256, size: f.size };
  if (!isLabelRecord(r)) throw new Error("label_record_invalid");
  enqueueOutbox(db, tenantId, { kind: "label", ref: r.id, path: "/v1/firm-records/labels", body: { records: [r] } });
}

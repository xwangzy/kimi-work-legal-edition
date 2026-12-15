/**
 * 律所电脑上报的两类记录（V55 G1a）：通用办公每次任务的去向（附件名、摘要值、大小，不含内容），对外版导出的标识日志（时刻、文件摘要、大小，
 * 不含文件名与内容）。每家每类按北京时间月一个 JSON Lines 文件，只追加；幂等键 = 记录编号。
 *
 * - 留存：标识日志 400 天（《生成合成内容标识》要求不少于六个月），办公去向 1100 天；按整月删除，整个月都过了期才删。
 * - 写失败即抛（调用方回 500，客户端稍后重发）：不先答应再丢。
 * - 不给目录（用例、演练）时只在内存。
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isLabelRecord, isOfficeRecord, type LabelRecord, type OfficeRecord } from "@zr-legal/firm-trust";

export type RecordKind = "office" | "labels";
export const RECORD_KEEP_DAYS: Readonly<Record<RecordKind, number>> = { office: 1100, labels: 400 };
/** 上报者由设备签名得出，不取请求体里的。 */
export type StoredRecord<K extends RecordKind> = (K extends "office" ? OfficeRecord : LabelRecord) & { uid: string; dev: string; recv_at: string };

const DAY = 24 * 3600_000;
const TID_RE = /^ten_[A-Za-z0-9_-]{1,64}$/;
const monthOf = (ms: number): string => new Date(ms + 8 * 3600_000).toISOString().slice(0, 7);

export class RecordsBook {
  private readonly dir: string | null;
  private readonly cache = new Map<string, Map<string, StoredRecord<RecordKind>>>();
  constructor(dir: string | null) {
    this.dir = dir;
    if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  private tenantDir(tid: string): string | null {
    if (!TID_RE.test(tid)) throw new Error("租户编号不合规");
    return this.dir ? join(this.dir, tid) : null;
  }
  private load(tid: string, kind: RecordKind): Map<string, StoredRecord<RecordKind>> {
    const key = `${tid}\u0000${kind}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const out = new Map<string, StoredRecord<RecordKind>>();
    const d = this.tenantDir(tid);
    if (d && existsSync(d)) {
      for (const f of readdirSync(d).filter((x) => x.startsWith(`${kind}-`) && x.endsWith(".jsonl")).sort()) {
        for (const line of readFileSync(join(d, f), "utf8").split("\n")) {
          if (!line) continue;
          try {
            const r = JSON.parse(line) as StoredRecord<RecordKind>;
            if (typeof r.id === "string") out.set(r.id, r);
          } catch {
            // 半行（掉电）：那一条没有回过“已收下”，客户端会重发
          }
        }
      }
    }
    this.cache.set(key, out);
    return out;
  }
  /** 追加（去重）。返回收下的与重复的编号。 */
  append<K extends RecordKind>(tid: string, kind: K, rows: readonly (K extends "office" ? OfficeRecord : LabelRecord)[], who: { uid: string; dev: string }, nowMs: number): { accepted: string[]; duplicate: string[] } {
    const have = this.load(tid, kind);
    const accepted: string[] = [];
    const duplicate: string[] = [];
    const fresh: StoredRecord<RecordKind>[] = [];
    for (const r of rows) {
      if (have.has(r.id) || fresh.some((x) => x.id === r.id)) {
        duplicate.push(r.id);
        continue;
      }
      fresh.push({ ...r, uid: who.uid, dev: who.dev, recv_at: new Date(nowMs).toISOString() } as StoredRecord<RecordKind>);
      accepted.push(r.id);
    }
    if (fresh.length) {
      const d = this.tenantDir(tid);
      if (d) {
        mkdirSync(d, { recursive: true, mode: 0o700 });
        // 按收到的月份分文件（上报方自填的时刻不决定它什么时候过期）；前面补一个换行：上次若留下半行，不会和这一批粘在一起
        const f = join(d, `${kind}-${monthOf(nowMs)}.jsonl`);
        appendFileSync(f, `\n${fresh.map((x) => JSON.stringify(x)).join("\n")}\n`, { mode: 0o600 });
        chmodSync(f, 0o600);
      }
      for (const r of fresh) have.set(r.id, r);
    }
    return { accepted, duplicate };
  }
  /** 某段时间（按收到的时刻）的记录，按先后。 */
  list<K extends RecordKind>(tid: string, kind: K, fromMs: number, toMs: number): StoredRecord<K>[] {
    return [...this.load(tid, kind).values()].filter((r) => ((t) => t >= fromMs && t < toMs)(Date.parse(r.recv_at))).sort((a, b) => a.recv_at.localeCompare(b.recv_at) || a.id.localeCompare(b.id)) as unknown as StoredRecord<K>[];
  }
  /** 删掉整月都过了留存期的文件。返回删了几个。 */
  prune(nowMs: number): number {
    let n = 0;
    for (const kind of ["office", "labels"] as const) {
      const floor = monthOf(nowMs - RECORD_KEEP_DAYS[kind] * DAY);
      if (this.dir)
        for (const tid of readdirSync(this.dir)) {
          if (!TID_RE.test(tid)) continue;
          for (const f of readdirSync(join(this.dir, tid))) {
            const m = new RegExp(`^${kind}-(\\d{4}-\\d{2})\\.jsonl$`).exec(f);
            if (!m || m[1]! >= floor) continue;
            rmSync(join(this.dir, tid, f), { force: true });
            n += 1;
          }
        }
      for (const [key, map] of this.cache) if (key.endsWith(`\u0000${kind}`)) for (const [id, r] of map) if (monthOf(Date.parse(r.recv_at)) < floor) map.delete(id);
    }
    return n;
  }
}

/** 整批校验：一条不合格就整批不收（不含内容是靠“多一个字段就不收”守住的，不能只挑好的收）。 */
export function parseRecords<K extends RecordKind>(kind: K, body: unknown, nowMs: number): (K extends "office" ? OfficeRecord : LabelRecord)[] | null {
  const b = body as { records?: unknown } | null;
  if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => k !== "records") || !Array.isArray(b.records) || b.records.length < 1 || b.records.length > 100) return null;
  const ok = kind === "office" ? isOfficeRecord : isLabelRecord;
  if (!b.records.every((r) => ok(r) && Date.parse((r as { at: string }).at) <= nowMs + 10 * 60_000)) return null;
  return b.records as (K extends "office" ? OfficeRecord : LabelRecord)[];
}

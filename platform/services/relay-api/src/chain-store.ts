/**
 * V55 C4（根治 D-330）：中继保存每个团队事项的成员链，用它回答“这个成员此刻是不是这个事项的在册成员、什么角色”。
 *
 * 存法：`<租户目录>/c/<事项>.jsonl`，第一行是采用的起点，之后每行一条核验过的成员事件与中继收下它的时刻；只追加、fsync 后才算数。
 * 与登记日志分开放：只回滚中继代码时旧版不认识 `c/`、照常工作；重新升级后链照旧生效。
 * 只存“结构成立、作者当时是负责人”的事件——伪造、冒名、缺前序的在入口就丢，不占存储。
 * 看得到的只有成员编号、角色、设备编号、密钥纪元号与摘要；没有事项名称、没有内容。
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, truncateSync } from "node:fs";
import { join } from "node:path";
import type { DeviceCertificate } from "@zr-legal/keys";
import { computeMatterChain, rootAuthorOk, type ChainDevices, type ChainEvent, type ChainEventRow, type MatterChainView } from "@zr-legal/firm-trust";

/** 一个事项的链至多这么多字节（正常事项几十 KB）。 */
export const CHAIN_MAX_BYTES = 16 * 1024 * 1024;
export const CHAIN_ROWS_MAX = 500;
/**
 * 一个事项的链至多这么多条成员事件。核验时每条要记全部祖先：1,000 条约 0.3 秒，2,000 条约 2 秒，4,000 条要 20 多秒、近 1 GB 内存（实测），
 * 再多会把中继卡住。正常事项只有几十条。
 */
export const CHAIN_EVENTS_MAX = 2000;
/** 不再是负责人的作者，没生效的事件每人至多收这么多；现任负责人在上限之外另留的条数。 */
export const CHAIN_IDLE_PER_AUTHOR = 50;
export const CHAIN_OWNER_RESERVE = 200;
/** 换过钥的电脑，旧钥签的事件在换钥后多久之内还收。 */
export const OLD_KEY_GRACE_MS = 30 * 86_400_000;
/** 分批首交：没有下一批即作废的时限，与每家律所暂存的字节上限。 */
export const CHAIN_STAGING_TTL_MS = 10 * 60_000;
export const CHAIN_STAGING_TENANT_BYTES = 2 * CHAIN_MAX_BYTES;
const CHAIN_STAGING_TOTAL_BYTES = 16 * CHAIN_MAX_BYTES;
const ID_RE = /^[0-9a-f]{64}$/;

export interface ChainState {
  root: string;
  rows: Map<string, { at: string; row: ChainEventRow }>;
  events: ChainEvent[];
  bytes: number;
  memo: { key: string; view: MatterChainView } | null;
}

export const chainPath = (tenantDir: string, mid: string): string => join(tenantDir, "c", `${mid}.jsonl`);

/** 第一遍就判死的事件（作者当时不是负责人、没有前序、逻辑时钟不对、别的起点……）：与吊销、并发无关，永远不会翻案，不存。 */
const PERMANENT = new Set(["foreign_root", "no_prev", "bad_lamport", "parent_rejected", "author_not_owner", "epoch_not_newer", "wraps_epoch_undeclared"]);

/**
 * 从一组核验过的事件里挑出值得存的：前序齐全、没有被第一遍判死。吊销与并发造成的待定、拒收照存（吊销记录后来到了或有人接续时会翻）。
 * devices 传“都没吊销”，只看结构。
 */
export function structurallySound(events: readonly ChainEvent[], rootId: string): { keep: Set<string>; dropped: Map<string, string> } {
  const v = computeMatterChain(events, rootId, { revoked: () => false, revokedAt: () => null });
  const keep = new Set<string>();
  const dropped = new Map<string, string>();
  for (const [id, st] of v.status) {
    if (st.s === "valid" || (st.s === "rejected" && !PERMANENT.has(st.why))) keep.add(id);
    else dropped.set(id, st.why);
  }
  // 并发降级造成的 parent_rejected 不是判死：祖先都在就留着
  for (const [id, why] of [...dropped]) {
    if (why !== "parent_rejected") continue;
    const anc = v.anc.get(id);
    if (anc && [...anc].every((x) => keep.has(x) || dropped.get(x) === "parent_rejected")) {
      keep.add(id);
      dropped.delete(id);
    }
  }
  return { keep, dropped };
}

/** 当前视图（按作者设备的吊销状态缓存：吊销一变就重算）。 */
export function viewOf(ch: ChainState, devices: ChainDevices): MatterChainView {
  const devs = [...new Set(ch.events.map((e) => e.p.author_device))].sort();
  const key = `${ch.events.length}|${devs.map((d) => (devices.revoked(d) ? `${d}:${devices.revokedAt(d) ?? "-"}` : "")).join("|")}`;
  if (ch.memo?.key !== key) ch.memo = { key, view: computeMatterChain(ch.events, ch.root, devices) };
  return ch.memo.view;
}

/** 起点候选：形状与作者都成立的创始 / 锚定事件。 */
export const rootCandidates = (events: readonly ChainEvent[]): ChainEvent[] => events.filter((e) => rootAuthorOk(e));

export const rootLine = (root: string, at: string): string => `${JSON.stringify({ k: "root", root, at })}\n`;
export const rowLine = (at: string, row: ChainEventRow): string => `${JSON.stringify({ k: "ev", at, row })}\n`;

/** 读回一个租户的全部链；写了一半的最后一行截掉；坏行抛错（由调用方让这个租户暂不可用）。 */
export function loadChains(tenantDir: string, drop: (mid: string) => boolean): Map<string, ChainState> {
  const out = new Map<string, ChainState>();
  const dir = join(tenantDir, "c");
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    const mid = f.replace(/\.jsonl$/, "");
    const p = join(dir, f);
    if (drop(mid)) {
      rmSync(p, { force: true });
      continue;
    }
    const raw = readFileSync(p, "utf8");
    const lines = raw.split("\n");
    const tail = lines.pop() ?? "";
    if (tail !== "") truncateSync(p, Buffer.byteLength(raw) - Buffer.byteLength(tail));
    if (lines.length === 0) {
      rmSync(p, { force: true });
      continue;
    }
    let ch: ChainState | null = null;
    for (const line of lines) {
      const x = JSON.parse(line) as { k?: string; root?: string; at?: string; row?: ChainEventRow };
      if (!ch) {
        if (x.k !== "root" || !ID_RE.test(String(x.root))) throw new Error("成员链文件格式不符");
        ch = { root: x.root!, rows: new Map(), events: [], bytes: 0, memo: null };
        continue;
      }
      // 编号 = 载荷摘要：本机磁盘上的内容被改过即不认
      if (x.k !== "ev" || !x.row || createHash("sha256").update(x.row.payload).digest("hex") !== x.row.event_id) throw new Error("成员链文件有不合格的行");
      put(ch, { at: String(x.at), row: x.row });
    }
    if (ch && ch.events.length > 0) out.set(mid, ch);
  }
  return out;
}

/** 加一条核验过的事件（内存）。 */
export function put(ch: ChainState, x: { at: string; row: ChainEventRow }): void {
  if (ch.rows.has(x.row.event_id)) return;
  ch.rows.set(x.row.event_id, x);
  ch.events.push({ id: x.row.event_id, p: JSON.parse(x.row.payload) as ChainEvent["p"], member: (JSON.parse(x.row.author_cert) as DeviceCertificate).memberId, received: x.at });
  ch.bytes += x.row.payload.length + x.row.author_cert.length + 300;
  ch.memo = null;
}

/** 这一批像不像“后面还有”：满 500 条，或已接近客户端单批的字节上限（约 1.5 MiB）。 */
export const isPartialBatch = (rows: readonly unknown[]): boolean =>
  rows.length >= CHAIN_ROWS_MAX || rows.reduce<number>((n, r) => n + String((r as ChainEventRow)?.payload ?? "").length + String((r as ChainEventRow)?.author_cert ?? "").length, 0) >= 1024 * 1024;

export interface StagedRow {
  event: ChainEvent;
  row: ChainEventRow;
}
/**
 * 分批首交的暂存：只在内存里、只给交来的那台电脑自己接着用，建成之前不影响任何判定。
 * 一台电脑同时只有一个事项在暂存（换事项即丢掉前一个）；中继重启即清空，客户端从头再交。
 */
export class ChainStaging {
  private readonly m = new Map<string, { tid: string; mid: string; at: number; bytes: number; rows: Map<string, StagedRow> }>();
  private readonly key = (tid: string, dev: string) => `${tid}\u0000${dev}`;
  private expire(now: number): void {
    for (const [k, x] of this.m) if (now - x.at > CHAIN_STAGING_TTL_MS) this.m.delete(k);
  }
  get(tid: string, mid: string, dev: string, now: number): { rows: Map<string, StagedRow> } | null {
    this.expire(now);
    const x = this.m.get(this.key(tid, dev));
    return x?.mid === mid ? x : null;
  }
  /** 收下；返回 true = 放不下（这家或全部的暂存已满），什么都不改。 */
  put(tid: string, mid: string, dev: string, rows: readonly StagedRow[], now: number): boolean {
    this.expire(now);
    const bytes = rows.reduce((n, r) => n + r.row.payload.length + r.row.author_cert.length + 300, 0);
    const k = this.key(tid, dev);
    const others = [...this.m].filter(([x]) => x !== k).map(([, x]) => x);
    const sum = (xs: { bytes: number }[]) => xs.reduce((n, x) => n + x.bytes, 0);
    if (bytes > CHAIN_MAX_BYTES || sum(others.filter((x) => x.tid === tid)) + bytes > CHAIN_STAGING_TENANT_BYTES || sum(others) + bytes > CHAIN_STAGING_TOTAL_BYTES) return true;
    this.m.set(k, { tid, mid, at: now, bytes, rows: new Map(rows.map((r) => [r.event.id, r])) });
    return false;
  }
  drop(tid: string, mid: string, dev: string): void {
    if (this.m.get(this.key(tid, dev))?.mid === mid) this.m.delete(this.key(tid, dev));
  }
}

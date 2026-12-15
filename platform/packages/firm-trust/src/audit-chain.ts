/**
 * 中软云端运营审计流水（v9.2 §5.1 S14；调研 Y2 §3.14“谁、何时、对哪个租户、做了什么、结果；追加写 + 哈希链；律所管理员可导出本所流水”）。
 *
 * 格式与核验放在这里（不含联网代码）：控制面写、律所侧（内核）读与核验共用。
 * - 每租户一条哈希链：`hash = sha256(域前缀 + canonicalJson(记录去掉 hash))`，`prev` 为上一条的 hash（第一条为 64 个 0）；
 * - 记录只有动作代码、执行者（设备编号与证书指纹 / 运营 / 服务）、目标的编号（设备、席位、草稿、连接器、匿名事项编号）与结果代码——
 *   **没有任何客户内容**；
 * - 律所侧记下见过的最高序号与它的 hash：之后取到的流水在该序号上 hash 不同 = 云端改写了已给出的历史（告警）。
 *   单靠哈希链挡不住“整条链重算”，挡得住的是**对已给律所看过的部分**做改动——这正是律所监督受托人所需要的。
 */
import { createHash } from "node:crypto";
import { canonicalJson } from "@zr-legal/keys";

export const AUDIT_GENESIS = "0".repeat(64);

export interface CpAuditActor {
  /** claimant：出示开通码 / 邀请码或认领凭据、尚未登记设备的一方（第 13 批开通与入组），id 为码记录编号；account：账号本人（第 44 批，id 为账号编号）。 */
  kind: "device" | "root" | "ops" | "service" | "claimant" | "account";
  /** 设备编号 / 运营账号 / 服务名 / 码记录编号（[A-Za-z0-9_.:-]）。 */
  id: string;
  /** 设备证书指纹（设备类执行者）。 */
  fp?: string;
}

export interface CpAuditRecord {
  tid: string;
  seq: number;
  at: string;
  actor: CpAuditActor;
  action: string;
  target: string | null;
  /** `ok` / `rejected:<代码>` / `rolled_back:<代码>`（已记为成功、随后写盘失败而撤销）。 */
  result: string;
  /** 数值明细（复核 S9A-09：如设上限的点数、加量点数、席位数）：只有小写键与安全整数，至多 4 项。 */
  detail?: Record<string, number>;
  prev: string;
  hash: string;
}

export interface CpAuditPage {
  tid: string;
  records: CpAuditRecord[];
  head: { seq: number; hash: string };
  issued_at: string;
}

const DOMAIN = "kwl-cp-audit/1\n";
const RESULT_RE = /^(ok|rejected:[a-z0-9_.:-]{1,80}|rolled_back:[a-z0-9_.:-]{1,80})$/;

export function auditHash(r: Omit<CpAuditRecord, "hash">): string {
  const { tid, seq, at, actor, action, target, result, prev, detail } = r;
  return createHash("sha256")
    .update(DOMAIN + canonicalJson({ tid, seq, at, actor, action, target, result, prev, ...(detail !== undefined ? { detail } : {}) }))
    .digest("hex");
}

/** 写入侧与读取侧共用的字段规则（复核 S9A-01：写入时不校验、读回时严格校验，会让一条记录拖垮启动）。 */
export const AUDIT_ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
export const AUDIT_CODE_RE = /^[a-z][a-z0-9_.:-]{0,79}$/;

export function validAuditDetail(d: unknown): d is Record<string, number> {
  if (!d || typeof d !== "object" || Array.isArray(d)) return false;
  const e = Object.entries(d as Record<string, unknown>);
  return e.length >= 1 && e.length <= 4 && e.every(([k, v]) => /^[a-z_]{1,20}$/.test(k) && typeof v === "number" && Number.isSafeInteger(v));
}

/**
 * 结果代码规范化（复核 S9A-01）：只保留 `ok` 或 `<种类>:<固定代码>`；拒绝代码里拼接的动态后缀（如 `summary_unknown_field:<键名>`）
 * 一律截掉，不合规的代码写 `invalid_request`——请求方能控制的文字进不了流水。
 */
export function normalizeAuditResult(result: string): string {
  if (result === "ok") return "ok";
  const i = result.indexOf(":");
  const kind = i > 0 ? result.slice(0, i) : "";
  if (kind !== "rejected" && kind !== "rolled_back") return "rejected:invalid_request";
  const code = result.slice(i + 1).split(":")[0] ?? "";
  return `${kind}:${/^[a-z0-9_.-]{1,80}$/.test(code) ? code : "invalid_request"}`;
}

/** 单条记录形态（不验链）。 */
export function validAuditRecord(x: unknown): x is CpAuditRecord {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const r = x as Record<string, unknown>;
  const keys = Object.keys(r).sort().join(",");
  if (keys !== "action,actor,at,hash,prev,result,seq,target,tid" && keys !== "action,actor,at,detail,hash,prev,result,seq,target,tid") return false;
  if ("detail" in r && !validAuditDetail(r.detail)) return false;
  const a = r.actor as Record<string, unknown> | null;
  if (!a || typeof a !== "object" || Array.isArray(a)) return false;
  const ak = Object.keys(a).sort().join(",");
  if (ak !== "id,kind" && ak !== "fp,id,kind") return false;
  if (!["device", "root", "ops", "service", "claimant", "account"].includes(a.kind as string) || typeof a.id !== "string" || !AUDIT_ID_RE.test(a.id)) return false;
  if (a.fp !== undefined && (typeof a.fp !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(a.fp))) return false;
  return (
    typeof r.tid === "string" &&
    AUDIT_ID_RE.test(r.tid) &&
    typeof r.seq === "number" &&
    Number.isSafeInteger(r.seq) &&
    r.seq >= 1 &&
    typeof r.at === "string" &&
    Number.isFinite(Date.parse(r.at)) &&
    typeof r.action === "string" &&
    AUDIT_CODE_RE.test(r.action) &&
    (r.target === null || (typeof r.target === "string" && AUDIT_ID_RE.test(r.target))) &&
    typeof r.result === "string" &&
    RESULT_RE.test(r.result) &&
    typeof r.prev === "string" &&
    /^[0-9a-f]{64}$/.test(r.prev) &&
    typeof r.hash === "string" &&
    /^[0-9a-f]{64}$/.test(r.hash)
  );
}

/**
 * V55 G1a：每日链头。控制面每天把每家律所操作记录的最后一条（序号、摘要）记下并随信封签名下发，律所电脑每天取一次存本机——
 * 云端之后改写、删掉已有的记录，就与律所手里的头对不上。
 */
export interface AuditDailyHead {
  /** 北京时间日期。 */
  date: string;
  seq: number;
  hash: string;
  signed_at: string;
}
export interface AuditHeadsBody {
  tid: string;
  issued_at: string;
  heads: AuditDailyHead[];
}
export const AUDIT_HEADS_MAX = 400;

export function auditHeadsProblem(x: unknown): string | null {
  if (!Array.isArray(x) || x.length > AUDIT_HEADS_MAX) return "heads_malformed";
  let prev: AuditDailyHead | null = null;
  for (const h of x as AuditDailyHead[]) {
    if (!h || typeof h !== "object" || typeof h.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(h.date) || !Number.isSafeInteger(h.seq) || h.seq < 0 || typeof h.hash !== "string" || !/^[0-9a-f]{64}$/.test(h.hash) || typeof h.signed_at !== "string" || !Number.isFinite(Date.parse(h.signed_at))) return "heads_malformed";
    if (prev && (h.date <= prev.date || h.seq < prev.seq || (h.seq === prev.seq && h.hash !== prev.hash))) return "heads_out_of_order";
    prev = h;
  }
  return null;
}

/** 已存的头与新取到的头对照：同一天的序号与摘要不许变，已存的日期不许消失（超出 400 天的除外），序号不许倒退。 */
export function verifyAuditHeads(stored: readonly AuditDailyHead[], fresh: readonly AuditDailyHead[]): { ok: true } | { ok: false; reason: string; date: string | null } {
  const p = auditHeadsProblem(fresh);
  if (p) return { ok: false, reason: p, date: null };
  const by = new Map(fresh.map((h) => [h.date, h]));
  const first = fresh[0]?.date ?? null;
  for (const s of stored) {
    const n = by.get(s.date);
    if (!n) {
      if (first !== null && s.date < first && fresh.length >= AUDIT_HEADS_MAX) continue;
      return { ok: false, reason: "head_missing", date: s.date };
    }
    if (n.seq !== s.seq || n.hash !== s.hash) return { ok: false, reason: "head_changed", date: s.date };
  }
  return { ok: true };
}

/** 拿操作记录（从 start 的下一条起、连续；缺省从第 1 条起）逐条重算，核每个头指到的那一条摘要相同。start 之前的头不看。 */
export function verifyHeadsAgainstRecords(heads: readonly AuditDailyHead[], records: readonly CpAuditRecord[], tid: string, start: { seq: number; hash: string } = { seq: 0, hash: AUDIT_GENESIS }): { ok: true } | { ok: false; reason: string; date: string | null } {
  const chain = verifyAuditChain(records, tid, start);
  if (!chain.ok) return { ok: false, reason: chain.reason, date: null };
  for (const h of heads) {
    if (h.seq < start.seq) continue;
    const at = h.seq === start.seq ? start.hash : records[h.seq - start.seq - 1]?.hash;
    if (at === undefined) return { ok: false, reason: "records_truncated", date: h.date };
    if (at !== h.hash) return { ok: false, reason: "head_mismatch", date: h.date };
  }
  return { ok: true };
}

export type AuditChainCheck = { ok: true } | { ok: false; reason: string; seq: number | null };

/**
 * 核验一段连续的流水：形态、租户、序号连续、每条 hash 正确、prev 相接。
 * `anchor` = 这段之前一条的（序号, hash）：从第 1 条开始时为 {seq:0, hash:AUDIT_GENESIS}。
 */
export function verifyAuditChain(records: readonly unknown[], tid: string, anchor: { seq: number; hash: string }): AuditChainCheck {
  let prevSeq = anchor.seq;
  let prevHash = anchor.hash;
  for (const x of records) {
    if (!validAuditRecord(x)) return { ok: false, reason: "record_malformed", seq: typeof (x as { seq?: unknown })?.seq === "number" ? (x as { seq: number }).seq : null };
    if (x.tid !== tid) return { ok: false, reason: "tenant_mismatch", seq: x.seq };
    if (x.seq !== prevSeq + 1) return { ok: false, reason: "seq_gap", seq: x.seq };
    if (x.prev !== prevHash) return { ok: false, reason: "prev_mismatch", seq: x.seq };
    if (auditHash(x) !== x.hash) return { ok: false, reason: "hash_mismatch", seq: x.seq };
    prevSeq = x.seq;
    prevHash = x.hash;
  }
  return { ok: true };
}

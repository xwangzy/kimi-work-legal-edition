/**
 * 本所对每台电脑的几项要求（V55 04 §9.3 恢复范围第 8 项），都由治理文件或控制面签名的指令给出：
 * - 律所开关：新建事项一律为团队事项、团队事项不走共享文件夹（firmSwitchOn 在 firm-trust，收紧类过期照样生效）。
 * - 每日计数：本人的个人事项有几个、用没用过共享文件夹、见过几台目录里没有的电脑。只有三个数。
 * - 停用或移出团队后：下次联网时取到“删除本机团队事项密钥”的指令，删掉之后这台电脑上的团队事项打不开了；个人事项不动。
 *   合作式：不联网就删不了——界面与说明书都要照实说。
 */
import { custodyBytes, eraseAllowed, firmSwitchOn, keyWipeProblem, type DeviceCounts, type FirmSwitchKey, type KeyWipeBody } from "@zr-legal/firm-trust";
import { createHash } from "node:crypto";
import { DomainError } from "@zr-legal/domain";
import type { SessionSigner } from "@zr-legal/keys";
import type { KernelDb } from "../db.ts";
import { LIVE_ARTIFACT } from "./attempt-supersede.ts";
import { directoryConflicts, unlistedDevices } from "../device-directory.ts";
import { enqueueOutbox, governanceBody, riskMembers, type CpCall } from "./firm-governance.ts";

export const firmSwitch = (db: KernelDb, tenantId: string, key: FirmSwitchKey): boolean => firmSwitchOn(governanceBody(db, tenantId), key);

/** 本所要求新建一律为团队事项。“客户要求不上云”的例外：它本来就不能共享，也不发给 AI。 */
export function assertPersonalMatterAllowed(db: KernelDb, tenantId: string, confidentiality: string): void {
  if (confidentiality === "strict" || !firmSwitch(db, tenantId, "team_matters_only")) return;
  throw new DomainError("forbidden", "本所规定新建事项一律为团队事项，不能建只有自己看得到的事项。请选“和同事一起办”；同事可以以后再加", 403, { reason: "team_matters_only" });
}

/** 今天的计数放进发件箱：一天一条，同一天重复调用不重复放。 */
export function noteDailyCounts(db: KernelDb, tenantId: string, userId: string, now = Date.now()): void {
  const day = new Date(now).toISOString().slice(0, 10);
  if (db.get(`SELECT 1 AS x FROM cp_outbox WHERE tenant_id = ? AND kind = 'device_counts' AND dedupe_key = ?`, [tenantId, day])) return;
  const body: DeviceCounts = {
    personal_matters: db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM matters WHERE tenant_id = ? AND created_by = ? AND collab_scope = 'personal' AND lifecycle <> 'purged'
          AND matter_id NOT IN (SELECT matter_id FROM sample_matters WHERE removed_at IS NULL)`,
      [tenantId, userId],
    )!.n,
    shared_folder_sync: !!db.get(`SELECT 1 AS x FROM audit_events WHERE tenant_id = ? AND action IN ('sync.export','sync.import') AND created_at > ? LIMIT 1`, [tenantId, new Date(now - 30 * 86400_000).toISOString()]),
    unlisted_devices: unlistedDevices(db, tenantId).length,
  };
  enqueueOutbox(db, tenantId, { kind: "device_counts", ref: day, path: "/v1/firm-records/device-counts", body, now });
}

/**
 * 两件要让风控知道的事放进发件箱：没进目录的电脑写的成员改动，后来因为它进了目录而生效；同事的电脑与本机收到的设备目录不一样。
 * 各报一次，只有编号与时刻，不含事项名。
 */
export function noteTrustReports(db: KernelDb, tenantId: string): void {
  for (const e of db.all<{ event_id: string; matter_id: string; kind: string; author_device: string; author: string; received_at: string; effective_at: string }>(
    `SELECT e.* FROM chain_late_events e WHERE e.effective_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cp_outbox o WHERE o.tenant_id = ? AND o.kind = 'late_event' AND o.dedupe_key = e.event_id)`,
    [tenantId],
  ))
    enqueueOutbox(db, tenantId, { kind: "late_event", ref: e.event_id, path: "/v1/late-events", body: { events: [e] } });
  for (const c of directoryConflicts(db, tenantId)) {
    const ref = `${c.version}:${c.mine}:${c.theirs}`;
    if (db.get(`SELECT 1 AS x FROM cp_outbox WHERE tenant_id = ? AND kind = 'directory_conflict' AND dedupe_key = ?`, [tenantId, ref])) continue;
    enqueueOutbox(db, tenantId, { kind: "directory_conflict", ref, path: "/v1/directory-conflicts", body: { conflicts: [c] } });
  }
}

/**
 * 开通律所的电脑：恢复份额交好没有，变了才报一次（同事的电脑凭治理文件里的这一项决定能不能建团队事项）。
 * 用律所根签名并带时刻：只有持根的电脑报得了，乱序到达的旧状态云端不收；还没送出去的旧状态直接作废。
 */
export function noteEscrowCustody(db: KernelDb, tenantId: string, settled: boolean, rootSigner: () => SessionSigner, now = Date.now()): void {
  const state = settled ? "settled" : "pending";
  const last = db.get<{ body_json: string; at: string }>(`SELECT body_json, created_at AS at FROM cp_outbox WHERE tenant_id = ? AND kind = 'escrow_use' AND dedupe_key LIKE 'custody:%' ORDER BY created_at DESC, rowid DESC LIMIT 1`, [tenantId]);
  if (last && (JSON.parse(last.body_json) as { state?: string }).state === state) return;
  const at = new Date(last ? Math.max(now, Date.parse(last.at) + 1) : now).toISOString();
  db.tx(() => {
    db.run(`DELETE FROM cp_outbox WHERE tenant_id = ? AND kind = 'escrow_use' AND dedupe_key LIKE 'custody:%' AND sent_at IS NULL`, [tenantId]);
    enqueueOutbox(db, tenantId, { kind: "escrow_use", ref: `custody:${at}`, path: "/v1/escrow-custody", body: { state, at, proof: rootSigner().signSync(custodyBytes(state, at)) }, now: Date.parse(at) });
  });
}

/**
 * 被移出的这一份副本是不是封存着：有风控负责人的团队，移出之后这台电脑上的副本只是打不开，不清除；风控允许之后才清。
 * 移出是负责人一个人能做的日常操作，不能让它顺带成为抹掉同事那份证据的办法。没有风控负责人的所没有人能允许，照旧报到中软之后清除。
 * eventIds：这台电脑报过的移出编号（成员链上的，或经中继得知时算出的）。
 */
export function removedCopySealed(db: KernelDb, tenantId: string, matterId: string, uid: string, eventIds: readonly string[], now = Date.now()): boolean {
  const body = governanceBody(db, tenantId);
  if (!body?.team || riskMembers(db, tenantId, body).length === 0) return false;
  return !eventIds.some((id) => eraseAllowed(body, matterId, uid, id, now));
}

export interface KeyWipeDeps {
  db: KernelDb;
  tenantId: string;
  deviceId: string;
  call: CpCall;
  openSigned: <T>(envelope: unknown, kind: string) => T | null;
  /** 关掉这个事项的 Agent 引擎并删掉它的工作区与工作区密钥；有任务在跑时抛错 */
  purgeAgent: (matterId: string) => Promise<void>;
  /** 停掉这个事项在本机跑着的任务 */
  stopRuns: (matterId: string) => void;
  /** 删掉升级前自动留的账本副本：里面也有这些密钥。删不掉抛错 */
  dropCopies: () => void;
  audit: (action: string, objectId: string, detail: unknown) => void;
  now?: () => number;
}

/** 问一次有没有“删除本机团队事项密钥”的指令，有就照做并回执。做不完的（任务刚停、还没收尾）留到下次再做，不回执。 */
export async function runKeyWipe(d: KeyWipeDeps): Promise<{ wiped: number } | null> {
  const { db, tenantId, deviceId } = d;
  const r = await d.call("GET", "/v1/device/key-wipe").catch(() => null);
  if (!r?.ok) return null;
  const b = d.openSigned<KeyWipeBody>(r.json, "kwl-key-wipe");
  if (!b || keyWipeProblem(b, { tid: tenantId, deviceId, now: d.now?.() ?? Date.now() }) !== null || !b.wipe) return null;
  const ref = b.wipe.id;
  if (db.get(`SELECT 1 AS x FROM cp_outbox WHERE tenant_id = ? AND kind = 'key_wipe' AND dedupe_key = ?`, [tenantId, ref])) return null;
  const mids = db.all<{ m: string }>(`SELECT matter_id AS m FROM matters WHERE tenant_id = ? AND collab_scope = 'team' ORDER BY matter_id`, [tenantId]).map((x) => x.m);
  for (const m of mids) d.stopRuns(m);
  let left = 0;
  for (const m of mids) await d.purgeAgent(m).catch(() => (left += 1));
  // 副本还在，就不算删干净：不回执，下次再来
  try {
    d.dropCopies();
  } catch {
    left += 1;
  }
  let n = 0;
  db.tx(() => {
    for (const m of mids) {
      n += db.run(`DELETE FROM matter_keys WHERE matter_id = ? AND wrapped_for = ?`, [m, deviceId]).changes;
      db.run(`DELETE FROM matter_key_history WHERE matter_id = ? AND wrapped_for = ?`, [m, deviceId]);
    }
    if (left === 0) enqueueOutbox(db, tenantId, { kind: "key_wipe", ref, path: "/v1/device/key-wipe/done", body: { id: ref, removed: n } });
  });
  if (n > 0) d.audit("device.team_keys_wiped", deviceId, { id: ref, reason: b.wipe.reason, removed: n });
  return { wiped: n };
}

// ─── 系统失败的用量返还（R-40） ───

const refundRef = (runId: string, attempt: number): string => `rfd_${createHash("sha256").update(`${runId}\u0000${attempt}`).digest("hex").slice(0, 32)}`;

/**
 * 任务收尾时：因系统原因没做完、又一份文件都没交出来的，把这一次用过的请求编号报给控制面，由它按账本核实后返还。
 * 交出过文件的不报——文件留着能用。只有请求编号与原因代号，没有事项与案情。
 */
export function queueRefund(db: KernelDb, tenantId: string, runId: string, attempt: number, reason: "upstream_failed" | "timed_out", now = Date.now()): boolean {
  if (db.get(`SELECT 1 AS x FROM artifact_versions WHERE run_id = ? AND ${LIVE_ARTIFACT} AND kind NOT IN ('a1_agent_draft','a1_review_note') LIMIT 1`, [runId])) return false;
  const from = db.get<{ at: string | null }>(`SELECT MAX(created_at) AS at FROM audit_events WHERE action = 'run.retry' AND object_kind = 'run' AND object_id = ?`, [runId])?.at ?? "";
  const ids = db
    .all<{ r: string }>(`SELECT DISTINCT request_id AS r FROM egress_records WHERE run_id = ? AND destination_kind = 'legal_gateway' AND request_id IS NOT NULL AND created_at >= ? ORDER BY created_at DESC, record_id DESC LIMIT 500`, [runId, from])
    .map((x) => x.r)
    .reverse();
  if (ids.length === 0) return false;
  const ref = refundRef(runId, attempt);
  enqueueOutbox(db, tenantId, { kind: "refund", ref, path: "/v1/usage/refunds", body: { refund_id: ref, at: new Date(now).toISOString(), reason, request_ids: ids }, now });
  return true;
}

/** 任务页：这一次的返还走到哪了。share 是占每席额度的比例。 */
export function refundOf(db: KernelDb, tenantId: string, runId: string, attempt: number): { state: "sending" | "done" | "pending" | "rejected" | "none"; share: number | null } | null {
  const r = db.get<{ sent_at: string | null; reply_json: string | null; last_error: string | null }>(`SELECT sent_at, reply_json, last_error FROM cp_outbox WHERE tenant_id = ? AND kind = 'refund' AND dedupe_key = ?`, [tenantId, refundRef(runId, attempt)]);
  if (!r) return null;
  if (!r.sent_at) return { state: "sending", share: null };
  if (r.last_error) return { state: "none", share: null };
  const x = (JSON.parse(r.reply_json ?? "{}") as { refund?: { status?: string; share?: number } | null }).refund;
  const state = x?.status === "done" || x?.status === "pending" || x?.status === "rejected" ? x.status : "pending";
  return { state, share: typeof x?.share === "number" ? x.share : null };
}

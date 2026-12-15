/**
 * 通用办公代理（第 78 批，D-379）：与专业数据库检索代理同一进程、同一端口、同一张席位令牌（受众 search）。
 *
 * 律师端内核 → 出站闸门（/o/<本机任务>/office：筛查、去向记录）→ **本模块** → 月之暗面托管智能体 kwl-office 会话
 * （K3.1 Pro + 官方一方技能 ha-slides-pptx、docx、xlsx-author、pdf、deep-research、kimi-design）。
 *
 * - 一个办公任务 = 一个托管会话；多轮修改在同一会话里继续（turn 递增），每轮各领一次租约、各入一次账（别名 kha-office，
 *   按该轮会话用量的增量 + 沙箱时长），失败与超时也照实入账；
 * - 图片类附件一律不收（V55 G0②，按名字的在 validateOfficeRequest、按内容的在 office-image.ts）：不上传、不领租约、不计费；
 * - 附件先上传为托管文件、挂进会话（只读，/mnt/agents/upload/）；
 * - 每轮结束从会话文件系统取回 output/ 下的主交付物与预览图（只取白名单路径、类型与大小上限），按 SHA-256 登记，
 *   暂存到律师端取走（ack）或 24 小时；
 * - 会话空闲 2 小时或律师关闭：归档并删除会话与上传文件（云端不留）；
 * - 日志只有任务编号、状态与耗时：不记要求原文与文件名。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SeatClaims } from "@zr-legal/seat-token";
import { KHA_PRICES, type ResearchFees } from "@zr-legal/research-contract";
import { buildOfficeTask, cleanOfficeReply, OFFICE_IMAGE_REFUSED, OFFICE_JOB_RE, OFFICE_LIMITS, officeEstimate, officeOutputKindOf, validateOfficeRequest, type OfficeMode, type OfficeOutputFile, type OfficeRequestV1 } from "@zr-legal/research-contract/office";
import { imageAttachment } from "./office-image.ts";
import { KhaError, type KhaEvent, type KhaSession } from "./kha-client.ts";

/** 办公需要的托管接口（KhaClient 实现；用例里换成回放）。 */
export interface OfficeKhaApi {
  createSession(i: { agentId: string; environmentId: string; title: string; resources?: unknown[] }): Promise<KhaSession>;
  sendMessage(sessionId: string, text: string): Promise<unknown>;
  interrupt(sessionId: string): Promise<unknown>;
  getSession(sessionId: string): Promise<KhaSession>;
  listEvents(sessionId: string): Promise<KhaEvent[]>;
  archive(sessionId: string): Promise<unknown>;
  deleteSession(sessionId: string): Promise<unknown>;
  uploadFile(name: string, bytes: Uint8Array): Promise<{ id: string }>;
  deleteFile(fileId: string): Promise<unknown>;
  mountFile(sessionId: string, fileId: string): Promise<unknown>;
  listFs(sessionId: string, prefix: string): Promise<{ path: string; name: string; is_dir: boolean; size_bytes?: number }[]>;
  rawFs(sessionId: string, path: string, maxBytes: number): Promise<Buffer>;
}

export interface OfficeLedger {
  lease(i: { tid: string; sid: string; holder: string; kind: "office"; estimate: { input: number; cached?: number; output: number; fee_micro: number } }): Promise<{ lease_id: string | null; price_version: number | null }>;
  settle(i: { tid: string; lease_id: string | null; holder: string; record: Record<string, unknown> }): Promise<void>;
}

export class OfficeDenied extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type TurnStatus = "running" | "done" | "failed" | "cancelled";
interface TurnRecord {
  n: number;
  status: TurnStatus;
  created_at: string;
  sent_at: string | null;
  finished_at: string | null;
  seen_running: boolean;
  lease_id: string | null;
  price_version: number | null;
  /** 本轮开始时会话的累计用量（本轮用量 = 结束时 − 开始时）。 */
  base_usage: { input: number; cached: number; output: number; reasoning: number };
  usage: { input: number; cached: number; output: number; reasoning: number } | null;
  fees: ResearchFees | null;
  settled: boolean;
  error: { code: string; message: string } | null;
  problems: string[];
  /** 产出清单（只有元数据；内容另存 <任务>.t<轮>.out.json，取走或过期即删）。 */
  outputs: { path: string; kind: "main" | "preview"; size: number; sha256: string }[];
  reply: string | null;
  acked: boolean;
}
interface OfficeJob {
  v: 1;
  id: string;
  tid: string;
  uid: string;
  sid: string;
  dev: string;
  holder: string;
  mode: OfficeMode;
  kha_session: string | null;
  file_ids: string[];
  closed: boolean;
  closed_at: string | null;
  last_active_at: string;
  turns: TurnRecord[];
}

export interface OfficeOptions {
  kha: OfficeKhaApi;
  agentId: string;
  environmentId: string;
  dir: string;
  ledger: OfficeLedger | null;
  holder: string;
  now: () => number;
  turnTimeoutMs?: number;
  idleCloseMs?: number;
  resultTtlMs?: number;
  maxRunningPerTenant?: number;
  maxRunning?: number;
  meter?: (r: { at: string; tid: string; job: string; turn: number; status: TurnStatus; latency_ms: number | null }) => void;
}

const ZERO = { input: 0, cached: 0, output: 0, reasoning: 0 };
const usageOf = (s: KhaSession) => {
  const u = s.usage ?? {};
  return { input: u.input_tokens ?? 0, cached: u.cached_input_tokens ?? 0, output: u.output_tokens ?? 0, reasoning: u.reasoning_output_tokens ?? 0 };
};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** 托管智能体本轮最后一条回复（给律师看：做了什么、放在哪、做了哪些假设）。 */
export function lastAgentReply(events: readonly KhaEvent[], sinceIso: string | null): string | null {
  const since = sinceIso ? Date.parse(sinceIso) : 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type !== "agent.message") continue;
    if (since && Date.parse(e.processed_at ?? "") < since) return null;
    const c = (e.data?.content ?? []) as { type?: string; text?: string }[];
    const t = c.map((x) => (typeof x.text === "string" ? x.text : "")).join("").trim();
    if (t) return cleanOfficeReply(t).slice(0, 4000);
  }
  return null;
}

export function createOfficeJobs(o: OfficeOptions) {
  const now = o.now;
  const iso = (t = now()) => new Date(t).toISOString();
  // 第 78 批：原 40 分钟——深度研究（≥10 轮检索、逐轮反思）正常就要几十分钟；这里只作失控兜底，按实际进展另有托管侧的模型重试与空闲关闭
  const turnTimeoutMs = o.turnTimeoutMs ?? 120 * 60_000;
  const idleCloseMs = o.idleCloseMs ?? 2 * 3600_000;
  const resultTtlMs = o.resultTtlMs ?? 24 * 3600_000;
  const perTenant = o.maxRunningPerTenant ?? 2;
  const maxRunning = o.maxRunning ?? 8;
  mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  const jobs = new Map<string, OfficeJob>();
  const fileOf = (id: string) => join(o.dir, `${id}.json`);
  const outFile = (id: string, n: number) => join(o.dir, `${id}.t${n}.out.json`);
  const save = (j: OfficeJob) => {
    const f = fileOf(j.id);
    writeFileSync(`${f}.tmp`, JSON.stringify(j), { mode: 0o600 });
    renameSync(`${f}.tmp`, f);
  };
  const drop = (j: OfficeJob) => {
    jobs.delete(j.id);
    for (const t of j.turns) rmSync(outFile(j.id, t.n), { force: true });
    rmSync(fileOf(j.id), { force: true });
  };
  for (const n of readdirSync(o.dir)) {
    if (!/^oj_[0-9a-f]{32}\.json$/.test(n)) continue;
    try {
      const j = JSON.parse(readFileSync(join(o.dir, n), "utf8")) as OfficeJob;
      if (j.v === 1 && OFFICE_JOB_RE.test(j.id)) jobs.set(j.id, j);
    } catch {
      rmSync(join(o.dir, n), { force: true });
    }
  }
  const metrics = { started: 0, turns: 0, done: 0, failed: 0, cancelled: 0, closed: 0, denied: {} as Record<string, number>, settle_failed: 0 };
  const deny = (code: string) => (metrics.denied[code] = (metrics.denied[code] ?? 0) + 1);
  const cur = (j: OfficeJob) => j.turns[j.turns.length - 1]!;
  const running = () => [...jobs.values()].filter((j) => !j.closed && j.turns.length && cur(j).status === "running");

  const settle = async (j: OfficeJob, t: TurnRecord): Promise<void> => {
    if (t.settled || !o.ledger) return;
    const record: Record<string, unknown> = {
      request_id: `${j.id}.t${t.n}`,
      at: t.finished_at ?? iso(),
      started_at: t.created_at,
      uid: j.uid,
      sid: j.sid,
      dev: j.dev,
      alias: "kha-office",
      provider: "kha",
      upstream_model: KHA_PRICES.model,
      stream: false,
      status: t.status === "done" ? 200 : null,
      outcome: t.status === "done" ? "ok" : t.error?.code === "office_timeout" ? "timeout" : "upstream_error",
      usage: t.usage,
      usage_source: t.usage ? "upstream" : "none",
      latency_ms: t.sent_at && t.finished_at ? Date.parse(t.finished_at) - Date.parse(t.sent_at) : null,
      lease_id: t.lease_id,
      ...(t.price_version !== null ? { price_version: t.price_version } : {}),
      ...(t.fees ? { fees: t.fees } : {}),
    };
    try {
      await o.ledger.settle({ tid: j.tid, lease_id: t.lease_id, holder: j.holder, record });
      t.settled = true;
      save(j);
    } catch {
      metrics.settle_failed += 1;
    }
  };

  /** 结束本轮：取用量增量与沙箱时长、入账。 */
  const finishTurn = async (j: OfficeJob, status: TurnStatus, err: { code: string; message: string } | null): Promise<void> => {
    const t = cur(j);
    t.status = status;
    t.error = err;
    t.finished_at = iso();
    j.last_active_at = t.finished_at;
    if (j.kha_session) {
      try {
        const u = usageOf(await o.kha.getSession(j.kha_session));
        t.usage = { input: Math.max(0, u.input - t.base_usage.input), cached: Math.max(0, u.cached - t.base_usage.cached), output: Math.max(0, u.output - t.base_usage.output), reasoning: Math.max(0, u.reasoning - t.base_usage.reasoning) };
      } catch {
        t.problems.push("取托管会话用量失败：本轮按已知部分入账，待与供应商账单对账");
      }
    }
    t.fees = { calls: {}, sandbox_ms: t.sent_at ? Math.max(0, now() - Date.parse(t.sent_at)) : 0 };
    save(j);
    await settle(j, t);
    metrics[status === "done" ? "done" : status === "cancelled" ? "cancelled" : "failed"] += 1;
    o.meter?.({ at: iso(), tid: j.tid, job: j.id, turn: t.n, status, latency_ms: t.sent_at ? now() - Date.parse(t.sent_at) : null });
  };

  /** 关闭任务：删除托管会话与上传文件（云端不留）。 */
  const close = async (j: OfficeJob): Promise<void> => {
    if (j.closed) return;
    const t = j.turns.length ? cur(j) : null;
    if (t && t.status === "running") {
      if (j.kha_session) await o.kha.interrupt(j.kha_session).catch(() => undefined);
      await finishTurn(j, "cancelled", { code: "office_cancelled", message: "律师关闭了这个办公任务" });
    }
    if (j.kha_session) {
      await o.kha.archive(j.kha_session).catch(() => undefined);
      await o.kha.deleteSession(j.kha_session).catch(() => undefined);
    }
    for (const f of j.file_ids) await o.kha.deleteFile(f).catch(() => undefined);
    j.file_ids = [];
    j.closed = true;
    j.closed_at = iso();
    metrics.closed += 1;
    save(j);
  };

  /** 递归列出 output/（至多三层、至多 400 项）。 */
  const listOutput = async (sid: string): Promise<{ path: string; size: number }[]> => {
    const out: { path: string; size: number }[] = [];
    const walk = async (prefix: string, depth: number): Promise<void> => {
      if (depth > 3 || out.length > 400) return;
      for (const it of await o.kha.listFs(sid, prefix)) {
        if (it.is_dir) await walk(it.path, depth + 1);
        else out.push({ path: it.path, size: it.size_bytes ?? 0 });
      }
    };
    await walk("output", 0);
    return out;
  };

  const collect = async (j: OfficeJob): Promise<void> => {
    const sid = j.kha_session!;
    const t = cur(j);
    const events = await o.kha.listEvents(sid);
    const since = t.sent_at ? Date.parse(t.sent_at) : 0;
    const mine = events.filter((e) => !since || (Date.parse(e.processed_at ?? "") || 0) >= since - 1000);
    const errEv = mine.find((e) => e.type === "session.error");
    const lastIdle = [...mine].reverse().find((e) => e.type === "session.status" && e.data?.status === "idle");
    const stop = String(lastIdle?.data?.stop_reason?.type ?? "");
    if (errEv) return finishTurn(j, "failed", { code: "kha_session_error", message: `托管会话出错：${String(errEv.data?.error_type ?? errEv.data?.type ?? "").slice(0, 60)}` });
    if (stop && stop !== "end_turn") return finishTurn(j, "failed", { code: `kha_stopped_${stop.replace(/[^a-z_]/g, "").slice(0, 30)}`, message: "托管会话没有正常结束" });
    t.reply = lastAgentReply(events, t.sent_at);
    const listed = await listOutput(sid);
    const files: OfficeOutputFile[] = [];
    let total = 0;
    // 主交付物在前，预览图在后（超出上限时先舍预览图）
    const picked = listed
      .map((f) => ({ ...f, kind: officeOutputKindOf(f.path) }))
      .filter((f): f is { path: string; size: number; kind: "main" | "preview" } => f.kind !== null)
      .sort((a, b) => (a.kind === b.kind ? a.path.localeCompare(b.path) : a.kind === "main" ? -1 : 1));
    for (const f of picked) {
      if (files.length >= OFFICE_LIMITS.outputMaxFiles) {
        t.problems.push("产出文件过多：其余预览图没有取回");
        break;
      }
      if (f.size > OFFICE_LIMITS.outputFileMaxBytes || total + f.size > OFFICE_LIMITS.outputMaxTotal) {
        t.problems.push(f.kind === "main" ? `文件 ${f.path.split("/").pop()} 过大，没有取回` : "预览图过多，部分没有取回");
        continue;
      }
      const buf = await o.kha.rawFs(sid, f.path, OFFICE_LIMITS.outputFileMaxBytes);
      total += buf.byteLength;
      if (total > OFFICE_LIMITS.outputMaxTotal) {
        t.problems.push("产出合计超出单次上限，部分没有取回");
        continue;
      }
      files.push({ path: f.path.replace(/^output\//, ""), kind: f.kind, size: buf.byteLength, sha256: sha(buf), b64: buf.toString("base64") });
    }
    if (!files.some((f) => f.kind === "main")) return finishTurn(j, "failed", { code: "office_output_missing", message: "托管智能体这一轮没有交付文件" });
    writeFileSync(outFile(j.id, t.n), JSON.stringify(files), { mode: 0o600 });
    t.outputs = files.map(({ path, kind, size, sha256 }) => ({ path, kind, size, sha256 }));
    return finishTurn(j, "done", null);
  };

  /** 开始一轮：领租约、上传并挂载附件、发出任务正文。失败时本轮记为失败（已发生的成本照实入账）。 */
  const startTurn = async (j: OfficeJob, req: OfficeRequestV1, seat: SeatClaims): Promise<{ status: number; error?: { code: string; message: string } }> => {
    const est = officeEstimate(req.mode);
    let lease: { lease_id: string | null; price_version: number | null } = { lease_id: null, price_version: null };
    if (o.ledger) {
      try {
        lease = await o.ledger.lease({ tid: seat.tid, sid: seat.sid, holder: o.holder, kind: "office", estimate: { ...est, fee_micro: KHA_PRICES.sandbox_hour_micro } });
      } catch (e) {
        // 控制面拒绝（检索代理的 ResearchDenied 与本模块的 OfficeDenied 同形：status + code + message）
        const x = e as { status?: unknown; code?: unknown; message?: unknown };
        const d = typeof x?.status === "number" && typeof x?.code === "string" ? new OfficeDenied(x.status, x.code, String(x.message ?? "")) : new OfficeDenied(503, "control_plane_error", "额度服务出错");
        deny(d.code);
        return { status: d.status, error: { code: d.code, message: d.message } };
      }
    }
    const t: TurnRecord = {
      n: j.turns.length + 1,
      status: "running",
      created_at: iso(),
      sent_at: null,
      finished_at: null,
      seen_running: false,
      lease_id: lease.lease_id,
      price_version: lease.price_version,
      base_usage: { ...ZERO },
      usage: null,
      fees: null,
      settled: false,
      error: null,
      problems: [],
      outputs: [],
      reply: null,
      acked: false,
    };
    j.turns.push(t);
    j.last_active_at = t.created_at;
    jobs.set(j.id, j);
    save(j);
    try {
      const fileIds: string[] = [];
      for (const a of req.attachments) {
        const f = await o.kha.uploadFile(a.name, Buffer.from(a.b64, "base64"));
        fileIds.push(f.id);
        j.file_ids.push(f.id);
        save(j);
      }
      if (!j.kha_session) {
        // 会话标题只有任务编号（不含律所、成员或要求内容）
        const s = await o.kha.createSession({ agentId: o.agentId, environmentId: o.environmentId, title: `kwl ${j.id}`, ...(fileIds.length ? { resources: fileIds.map((id) => ({ type: "file", file_id: id })) } : {}) });
        j.kha_session = s.id;
        save(j);
      } else {
        t.base_usage = usageOf(await o.kha.getSession(j.kha_session));
        for (const id of fileIds) await o.kha.mountFile(j.kha_session, id);
      }
      await o.kha.sendMessage(j.kha_session, buildOfficeTask(req, t.n));
      t.sent_at = iso();
      save(j);
      metrics.turns += 1;
      return { status: 202 };
    } catch (e) {
      const code = e instanceof KhaError ? e.code : "kha_error";
      await finishTurn(j, "failed", { code, message: "托管智能体没能开始这一轮" });
      return { status: 502, error: { code, message: "通用办公暂时不可用（托管服务没有响应）" } };
    }
  };

  let ticking = false;
  const tick = async (): Promise<void> => {
    if (ticking) return;
    ticking = true;
    try {
      const n = now();
      for (const j of [...jobs.values()]) {
        if (j.closed) {
          if (j.turns.some((t) => !t.settled)) for (const t of j.turns) await settle(j, t);
          if (j.closed_at && n - Date.parse(j.closed_at) > resultTtlMs) drop(j);
          continue;
        }
        const t = j.turns.length ? cur(j) : null;
        if (!t) continue;
        if (t.status !== "running") {
          if (!t.settled) await settle(j, t);
          // 取走的或过期的产出内容删掉；会话空闲 2 小时关闭
          for (const x of j.turns) if ((x.acked || (x.finished_at && n - Date.parse(x.finished_at) > resultTtlMs)) && existsSync(outFile(j.id, x.n))) rmSync(outFile(j.id, x.n), { force: true });
          if (n - Date.parse(j.last_active_at) > idleCloseMs) await close(j);
          continue;
        }
        if (!j.kha_session || !t.sent_at) continue;
        try {
          if (n - Date.parse(t.sent_at) > turnTimeoutMs) {
            await o.kha.interrupt(j.kha_session).catch(() => undefined);
            await finishTurn(j, "failed", { code: "office_timeout", message: `这一轮超过 ${Math.round(turnTimeoutMs / 60_000)} 分钟没有完成，已中断` });
            continue;
          }
          const s = await o.kha.getSession(j.kha_session);
          if (s.status === "running" || s.status === "stopping") {
            if (!t.seen_running) {
              t.seen_running = true;
              save(j);
            }
            continue;
          }
          const updated = Date.parse(s.updated_at ?? "");
          if (s.status === "idle" && (t.seen_running || updated > Date.parse(t.sent_at) + 1_000)) await collect(j);
        } catch (e) {
          if (e instanceof KhaError && e.status === 404) {
            await finishTurn(j, "failed", { code: "kha_session_gone", message: "托管会话已不存在" });
            j.kha_session = null;
            j.closed = true;
            j.closed_at = iso();
            save(j);
          }
        }
      }
    } finally {
      ticking = false;
    }
  };

  const view = (j: OfficeJob, withFiles: boolean) => {
    const t = j.turns.length ? cur(j) : null;
    let files: OfficeOutputFile[] | undefined;
    if (withFiles && t && t.status === "done" && !t.acked && existsSync(outFile(j.id, t.n))) {
      try {
        files = JSON.parse(readFileSync(outFile(j.id, t.n), "utf8")) as OfficeOutputFile[];
      } catch {
        files = undefined;
      }
    }
    return {
      job_id: j.id,
      mode: j.mode,
      closed: j.closed,
      turn: t?.n ?? 0,
      status: t?.status ?? "failed",
      created_at: j.turns[0]?.created_at ?? null,
      finished_at: t?.finished_at ?? null,
      error: t?.error ?? null,
      ...(t && t.status !== "running" ? { usage: t.usage, fees: t.fees, reply: t.reply, problems: t.problems, outputs: t.outputs } : {}),
      ...(files ? { files } : {}),
    };
  };

  const readJson = async (req: IncomingMessage, max: number): Promise<{ ok: true; body: any } | { ok: false; status: number; code: string; message: string }> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > max) return { ok: false, status: 413, code: "body_too_large", message: "请求体过大" };
      chunks.push(c as Buffer);
    }
    try {
      return { ok: true, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
    } catch {
      return { ok: false, status: 400, code: "body_not_json", message: "请求体不是 JSON" };
    }
  };
  // 附件 base64 后约为 4/3：30 MB 附件 + 要求正文
  const MAX_BODY = Math.ceil(OFFICE_LIMITS.attachmentsMaxTotal * 1.4) + 64 * 1024;

  /** 附件内容是图片：拒绝并说明（返回 true = 已应答）。 */
  const noImage = (q: OfficeRequestV1, send: (status: number, body: unknown) => void): boolean => {
    const name = imageAttachment(q.attachments);
    if (name === null) return false;
    deny("office_attachment_image");
    send(400, { error: { code: "office_attachment_image", message: `${OFFICE_IMAGE_REFUSED}（“${name.slice(0, 60)}”的内容是图片）` } });
    return true;
  };

  /** 路由（返回 false 表示不是办公路由）。 */
  const handle = async (req: IncomingMessage, res: ServerResponse, seat: SeatClaims, p: string, send: (status: number, body: unknown) => void): Promise<boolean> => {
    if (p === "/v1/office/jobs" && req.method === "POST") {
      const b = await readJson(req, MAX_BODY);
      if (!b.ok) return (send(b.status, { error: { code: b.code, message: b.message } }), true);
      const v = validateOfficeRequest(b.body?.request, sha);
      if (!v.ok) {
        deny(v.reason);
        return (send(400, { error: { code: v.reason, message: v.message } }), true);
      }
      if (noImage(v.request, send)) return true;
      const r = running();
      if (r.length >= maxRunning) return (deny("busy"), send(429, { error: { code: "office_busy", message: "通用办公正忙，请稍后再试" } }), true);
      if (r.filter((j) => j.tid === seat.tid).length >= perTenant) return (deny("tenant_busy"), send(429, { error: { code: "office_tenant_busy", message: `本所同时至多 ${perTenant} 个办公任务在做：请等前面的完成` } }), true);
      const j: OfficeJob = { v: 1, id: `oj_${randomBytes(16).toString("hex")}`, tid: seat.tid, uid: seat.uid, sid: seat.sid, dev: seat.dev, holder: o.holder, mode: v.request.mode, kha_session: null, file_ids: [], closed: false, closed_at: null, last_active_at: iso(), turns: [] };
      const st = await startTurn(j, v.request, seat);
      if (st.error && j.turns.length === 0) return (send(st.status, { error: st.error }), true);
      if (st.error) {
        await close(j);
        return (send(st.status, { error: st.error, job_id: j.id }), true);
      }
      metrics.started += 1;
      return (send(202, view(j, false)), true);
    }
    const m = /^\/v1\/office\/jobs\/(oj_[0-9a-f]{32})(\/messages|\/ack)?$/.exec(p);
    if (!m) return false;
    const j = jobs.get(m[1]!);
    // 只有发起的这位成员能看（同所他人、别所一律 404，不暴露是否存在）
    if (!j || j.tid !== seat.tid || j.uid !== seat.uid) return (send(404, { error: { code: "office_job_not_found", message: "没有这个办公任务（可能已关闭超过 24 小时）" } }), true);
    if (m[2] === "/messages") {
      if (req.method !== "POST") return (send(405, { error: { code: "method_not_allowed", message: "只允许 POST" } }), true);
      if (j.closed || !j.kha_session) return (send(409, { error: { code: "office_job_closed", message: "这个办公任务已经关闭（空闲超过 2 小时或已关闭）：请新建一个任务" } }), true);
      if (cur(j).status === "running") return (send(409, { error: { code: "office_turn_running", message: "上一轮还在做：等它完成再提修改" } }), true);
      const b = await readJson(req, MAX_BODY);
      if (!b.ok) return (send(b.status, { error: { code: b.code, message: b.message } }), true);
      const v = validateOfficeRequest(b.body?.request, sha);
      if (!v.ok) return (send(400, { error: { code: v.reason, message: v.message } }), true);
      if (noImage(v.request, send)) return true;
      if (v.request.mode !== j.mode) return (send(400, { error: { code: "office_mode_mismatch", message: "修改轮的类型须与任务一致" } }), true);
      if (running().filter((x) => x.tid === seat.tid).length >= perTenant) return (send(429, { error: { code: "office_tenant_busy", message: `本所同时至多 ${perTenant} 个办公任务在做：请等前面的完成` } }), true);
      const st = await startTurn(j, v.request, seat);
      if (st.error) return (send(st.status, { error: st.error, job_id: j.id }), true);
      return (send(202, view(j, false)), true);
    }
    if (m[2] === "/ack") {
      if (req.method !== "POST") return (send(405, { error: { code: "method_not_allowed", message: "只允许 POST" } }), true);
      const b = await readJson(req, 1024);
      const n = b.ok ? Number(b.body?.turn) : NaN;
      const t = j.turns.find((x) => x.n === n);
      if (!t) return (send(400, { error: { code: "office_turn_invalid", message: "没有这一轮" } }), true);
      t.acked = true;
      rmSync(outFile(j.id, t.n), { force: true });
      save(j);
      return (send(200, { ok: true, job_id: j.id, turn: t.n }), true);
    }
    if (req.method === "GET") return (send(200, view(j, true)), true);
    if (req.method === "DELETE") {
      await close(j);
      if (j.turns.every((t) => t.settled) || !o.ledger) drop(j);
      return (send(200, { ok: true, job_id: j.id, closed: true }), true);
    }
    return (send(405, { error: { code: "method_not_allowed", message: "只允许 GET / DELETE" } }), true);
  };

  return {
    handle,
    tick,
    metrics: () => ({ ...metrics, running: running().length, stored: jobs.size }),
    has: (id: string) => jobs.has(id) && existsSync(fileOf(id)),
  };
}

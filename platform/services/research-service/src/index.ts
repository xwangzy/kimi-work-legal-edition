/**
 * 专业数据库检索代理（第 77 批，D-374～D-377）。
 *
 * 位置：律师端内核 → 出站闸门（/m/<事项>/research，筛查、去向记录）→ **本服务**（席位令牌鉴权，不接收事项编号）→ 月之暗面托管 Agent（KHA）
 * 会话（挂天眼查、华宇元典官方插件；律所自有北大法宝、威科先行订阅时另挂）。
 *
 * - 请求是结构化的 kwl.research 请求（@zr-legal/research-contract 校验），本服务按固定模板写成给托管 Agent 的任务；
 * - 一个检索任务 = 一个托管会话：异步执行（一般 2～8 分钟），本服务后台轮询，律师端按任务编号取结果；
 * - 结束后下载 research.json 与原始数据文件、逐项校验（原始文件按 SHA-256 登记；声称有文件却没有的降为“调用失败”），
 *   然后**删除托管会话**（云端不留会话与沙箱文件）；结果只在本服务暂存到律师端取走（DELETE）或 24 小时，先到为准；
 * - 计量：开始前向控制面领租约（同时核对这家律所是否开通了专业数据库检索、可用哪些数据源），结束后按托管会话的**真实 token 用量**
 *   与插件实际调用次数、沙箱时长回报控制面用量账本（别名 kha-research），失败与超时也照实入账（成本已发生）；
 * - 并发：每家律所同时至多 2 个、全局至多 8 个运行中任务；任务 25 分钟未结束即中断；本服务重启后从任务目录恢复轮询。
 * - 日志与访问记录只有任务编号、状态与耗时：不记查询主体与检索词。
 */
import { createServer, type Server } from "node:http";
import { createHash, randomBytes, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifySeatToken, SeatTokenError, type SeatClaims } from "@zr-legal/seat-token";
import type { GatewayFeedView } from "@zr-legal/firm-trust";
import {
  buildResearchTask,
  KHA_PRICES,
  RESEARCH_JOB_RE,
  SOURCE_LABELS,
  sourcesOf,
  validateResearchRequest,
  validateResearchResult,
  type ResearchFees,
  type ResearchRequestV1,
  type ResearchResultV1,
  type ResearchSource,
} from "@zr-legal/research-contract";
import { KhaError, type KhaArtifact, type KhaEvent, type KhaSession } from "./kha-client.ts";
import { createOfficeJobs, type OfficeKhaApi } from "./office.ts";

export { KhaClient, KhaError } from "./kha-client.ts";
export { createOfficeJobs, lastAgentReply } from "./office.ts";

/** 托管 Agent 的最小接口（KhaClient 实现；用例里可换成录好的回放）。 */
export interface KhaApi {
  createSession(i: { agentId: string; environmentId: string; title: string; agentOverrides?: Record<string, unknown> }): Promise<KhaSession>;
  sendMessage(sessionId: string, text: string): Promise<unknown>;
  interrupt(sessionId: string): Promise<unknown>;
  getSession(sessionId: string): Promise<KhaSession>;
  listEvents(sessionId: string): Promise<KhaEvent[]>;
  listArtifacts(sessionId: string): Promise<KhaArtifact[]>;
  artifactContent(id: string, maxBytes: number): Promise<Buffer>;
  archive(sessionId: string): Promise<unknown>;
  deleteSession(sessionId: string): Promise<unknown>;
}

/** 控制面额度与用量账本（服务间凭据）。 */
export interface ResearchLedger {
  /** 领租约并取这家律所的检索开通情况。抛 ResearchDenied 表示不放行。 */
  /** kind 缺省 research；第 78 批通用办公为 office（控制面按本所是否开通通用办公放行，计费别名 kha-office）。 */
  lease(i: { tid: string; sid: string; holder: string; kind?: "research" | "office"; estimate: { input: number; cached?: number; output: number; fee_micro: number } }): Promise<{ lease_id: string | null; sources: ResearchSource[]; price_version: number | null }>;
  settle(i: { tid: string; lease_id: string | null; holder: string; record: Record<string, unknown> }): Promise<void>;
}

export class ResearchDenied extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 控制面通道（POST /v1/quota/lease、/v1/quota/settle，服务间凭据）。 */
export function httpResearchLedger(o: { baseUrl: string; serviceSecret: string; fetchImpl?: typeof fetch; timeoutMs?: number }): ResearchLedger {
  const call = async (path: string, body: unknown): Promise<{ status: number; json: any }> => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? 10_000);
    try {
      const r = await (o.fetchImpl ?? fetch)(`${o.baseUrl.replace(/\/+$/, "")}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${o.serviceSecret}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: ac.signal,
      });
      const text = await r.text();
      let json: any = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = {};
      }
      return { status: r.status, json };
    } catch {
      throw new ResearchDenied(503, "control_plane_unreachable", "额度服务暂时不可达：检索没有开始");
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    async lease(i) {
      const r = await call("/v1/quota/lease", { tid: i.tid, sid: i.sid, holder: i.holder, need_estimate: { kind: i.kind ?? "research", input: i.estimate.input, ...(i.estimate.cached ? { cached: i.estimate.cached } : {}), output: i.estimate.output, fee_micro: i.estimate.fee_micro }, ttl_ms: 30 * 60_000 });
      if (r.status !== 200) throw new ResearchDenied(r.status === 402 ? 402 : r.status === 403 ? 403 : 503, String(r.json?.error?.code ?? `quota_${r.status}`), String(r.json?.error?.message ?? (i.kind === "office" ? "额度服务拒绝了这次办公任务" : "额度服务拒绝了这次检索")));
      const sources = Array.isArray(r.json?.research?.sources) ? (r.json.research.sources as ResearchSource[]) : [];
      return { lease_id: typeof r.json.lease_id === "string" ? r.json.lease_id : null, sources, price_version: typeof r.json.price_version === "number" ? r.json.price_version : null };
    },
    async settle(i) {
      const r = await call("/v1/quota/settle", { tid: i.tid, lease_id: i.lease_id ?? "", holder: i.holder, records: [i.record], final: true });
      if (r.status !== 200) throw new Error(`settle ${r.status} ${String(r.json?.error?.code ?? "")}`);
    },
  };
}

export type JobStatus = "running" | "done" | "failed" | "cancelled";

export interface ResearchFile {
  name: string;
  sha256: string;
  size: number;
  b64: string;
}

interface JobRecord {
  v: 1;
  id: string;
  tid: string;
  uid: string;
  sid: string;
  dev: string;
  holder: string;
  lease_id: string | null;
  price_version: number | null;
  sources: ResearchSource[];
  kha_session: string | null;
  status: JobStatus;
  created_at: string;
  sent_at: string | null;
  finished_at: string | null;
  seen_running: boolean;
  error: { code: string; message: string } | null;
  result: ResearchResultV1 | null;
  problems: string[];
  files: ResearchFile[];
  usage: { input: number; cached: number; output: number; reasoning: number } | null;
  fees: ResearchFees | null;
  settled: boolean;
  /** 请求摘要（只有哈希与计数：不留查询主体、检索词）。 */
  request_digest: string;
  counts: { subjects: number; checks: number; law: number; case: number };
}

export interface ResearchMeterRecord {
  at: string;
  tid: string;
  job: string;
  status: JobStatus;
  latency_ms: number | null;
  calls: number;
}

export interface ResearchAccessRecord {
  at: string;
  method: string;
  path: string;
  status: number;
  clientRequestId: string | null;
}

export interface ResearchServiceOptions {
  keys: ReadonlyMap<string, KeyObject>;
  revokedDevices?: ReadonlySet<string>;
  revokedSeats?: ReadonlySet<string>;
  feed?: Pick<GatewayFeedView, "revokedDevice" | "revokedSeat" | "staleDeviceCredential">;
  kha: KhaApi;
  agentId: string;
  environmentId: string;
  /** 任务状态目录（0700；每个任务一个 JSON 文件，取走或 24 小时后删除）。 */
  dir: string;
  /** 控制面（额度、开通、用量入账）。null 只用于开发：此时 devSources 必须显式给出。 */
  ledger: ResearchLedger | null;
  devSources?: ResearchSource[];
  /** 本实例标识（租约持有者；缺省随机）。 */
  holder?: string;
  pollMs?: number;
  jobTimeoutMs?: number;
  resultTtlMs?: number;
  maxRunningPerTenant?: number;
  maxRunning?: number;
  meter?: (r: ResearchMeterRecord) => void;
  accessLog?: (r: ResearchAccessRecord) => void;
  now?: () => number;
  /**
   * 第 78 批（D-379）：通用办公（/v1/office/jobs）。托管智能体 kwl-office 的编号与任务目录（缺省 <dir>/office）；
   * 不给即不提供办公路由（404）。托管接口须实现附件上传与会话文件系统读取。
   */
  office?: { agentId: string; kha?: OfficeKhaApi; dir?: string; turnTimeoutMs?: number; idleCloseMs?: number };
}

const MAX_FILES = 40;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 6 * 1024 * 1024;
const RAW_NAME_RE = /^[A-Za-z0-9_.-]{1,100}\.(csv|json|txt|md)$/;
/** 预占用估算（按 12-07 实测一单约 62 万输入、1.5 万输出、20 次插件调用放宽）。 */
const ESTIMATE = { input: 800_000, output: 30_000, fee_micro: 30 * KHA_PRICES.yuandian_law_call_micro + KHA_PRICES.sandbox_hour_micro };

/** 托管 Agent 执行的插件调用次数（按 bash 命令里的 `<插件>_tool.py call` 计；describe / ensure-deps 不计费）。 */
export function countPluginCalls(events: readonly KhaEvent[]): Partial<Record<ResearchSource, number>> {
  const out: Partial<Record<ResearchSource, number>> = {};
  for (const e of events) {
    if (e.type !== "agent.tool_use") continue;
    const tu = (e.data?.tool_use ?? e.data) as { name?: string; input?: { command?: unknown } } | undefined;
    const cmd = typeof tu?.input?.command === "string" ? tu.input.command : "";
    if (!cmd) continue;
    // 也认脚本里的子进程写法（"yuandian_law_tool.py", "call"）
    for (const m of cmd.matchAll(/(tianyancha|yuandian_law)_tool\.py["']?\s*,?\s*["']?call\b/g)) {
      const k = m[1] as ResearchSource;
      out[k] = (out[k] ?? 0) + 1;
    }
  }
  return out;
}

/**
 * 计费次数取“命令里数到的次数”与“结果里该来源的记录数”二者较大：每条记录都对应一次真实调用（查到的有原始文件、经 SHA-256 核对）。
 * 第 77 批法规研究实测：托管 Agent 没有按命令行逐次调用元典，命令里数到 0 次，结果却有 3 条查到的记录——只按命令数会少计费。
 * 不确定的情形（错误清单、未检出清单）不加计，宁少勿多。
 */
export function billableCalls(fromCommands: Partial<Record<ResearchSource, number>>, result: ResearchResultV1 | null): { calls: Partial<Record<ResearchSource, number>>; floored: ResearchSource[] } {
  const calls: Partial<Record<ResearchSource, number>> = { ...fromCommands };
  const floored: ResearchSource[] = [];
  const perSource = new Map<ResearchSource, number>();
  for (const r of result?.records ?? []) if (r.source === "tianyancha" || r.source === "yuandian_law") perSource.set(r.source, (perSource.get(r.source) ?? 0) + 1);
  for (const [k, n] of perSource) {
    if (n > (calls[k] ?? 0)) {
      calls[k] = n;
      floored.push(k);
    }
  }
  return { calls, floored };
}

export function createResearchService(o: ResearchServiceOptions) {
  const now = o.now ?? Date.now;
  const holder = o.holder ?? `research-${randomBytes(4).toString("hex")}`;
  const pollMs = o.pollMs ?? 5_000;
  const jobTimeoutMs = o.jobTimeoutMs ?? 25 * 60_000;
  const resultTtlMs = o.resultTtlMs ?? 24 * 3600_000;
  const perTenant = o.maxRunningPerTenant ?? 2;
  const maxRunning = o.maxRunning ?? 8;
  if (!o.ledger && !o.devSources?.length) throw new Error("检索代理没有控制面：只有开发形态可以显式给 devSources");
  mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  const jobs = new Map<string, JobRecord>();
  const iso = (t = now()) => new Date(t).toISOString();
  const fileOf = (id: string) => join(o.dir, `${id}.json`);
  const save = (j: JobRecord) => {
    const f = fileOf(j.id);
    writeFileSync(`${f}.tmp`, JSON.stringify(j), { mode: 0o600 });
    renameSync(`${f}.tmp`, f);
  };
  const drop = (id: string) => {
    jobs.delete(id);
    rmSync(fileOf(id), { force: true });
  };
  // 重启恢复：运行中的任务继续轮询；已结束的留到被取走或过期
  for (const n of readdirSync(o.dir)) {
    if (!/^rj_[0-9a-f]{32}\.json$/.test(n)) continue;
    try {
      const j = JSON.parse(readFileSync(join(o.dir, n), "utf8")) as JobRecord;
      if (j.v === 1 && RESEARCH_JOB_RE.test(j.id)) jobs.set(j.id, j);
    } catch {
      rmSync(join(o.dir, n), { force: true });
    }
  }
  const metrics = { started: 0, done: 0, failed: 0, cancelled: 0, denied: {} as Record<string, number>, settle_failed: 0 };
  const deny = (code: string) => (metrics.denied[code] = (metrics.denied[code] ?? 0) + 1);

  const finish = async (j: JobRecord, status: JobStatus, err: { code: string; message: string } | null): Promise<void> => {
    j.status = status;
    j.error = err;
    j.finished_at = iso();
    const sid = j.kha_session;
    if (sid) {
      // 用量（真实）与插件调用次数
      try {
        const s = await o.kha.getSession(sid);
        const u = s.usage ?? {};
        j.usage = { input: u.input_tokens ?? 0, cached: u.cached_input_tokens ?? 0, output: u.output_tokens ?? 0, reasoning: u.reasoning_output_tokens ?? 0 };
        const events = await o.kha.listEvents(sid);
        const created = Date.parse(s.created_at ?? j.sent_at ?? j.created_at);
        const last = events.reduce((m, e) => Math.max(m, Date.parse(e.processed_at ?? "") || 0), 0);
        const bc = billableCalls(countPluginCalls(events), j.result);
        if (bc.floored.length) j.problems.push(`插件调用次数按检索记录数计（${bc.floored.map((k) => SOURCE_LABELS[k]).join("、")}：命令里数到的次数少于记录数）`);
        j.fees = { calls: bc.calls, sandbox_ms: Math.max(0, (last || now()) - (Number.isFinite(created) ? created : now())) };
      } catch {
        j.problems.push("取托管会话用量失败：本单按已知部分入账，待与供应商账单对账");
      }
    }
    save(j);
    await settle(j);
    // 云端不留托管会话（交付件与沙箱随会话删除）
    if (sid) {
      await o.kha.archive(sid).catch(() => undefined);
      await o.kha.deleteSession(sid).catch(() => undefined);
    }
    metrics[status === "done" ? "done" : status === "cancelled" ? "cancelled" : "failed"] += 1;
    const calls = Object.values(j.fees?.calls ?? {}).reduce((a, b) => a + (b ?? 0), 0);
    o.meter?.({ at: iso(), tid: j.tid, job: j.id, status, latency_ms: j.sent_at ? now() - Date.parse(j.sent_at) : null, calls });
  };

  const settle = async (j: JobRecord): Promise<void> => {
    if (j.settled || !o.ledger) return;
    const usage = j.usage;
    const record: Record<string, unknown> = {
      request_id: j.id,
      at: j.finished_at ?? iso(),
      started_at: j.created_at,
      uid: j.uid,
      sid: j.sid,
      dev: j.dev,
      alias: "kha-research",
      provider: "kha",
      upstream_model: KHA_PRICES.model,
      stream: false,
      status: j.status === "done" ? 200 : null,
      outcome: j.status === "done" ? "ok" : j.error?.code === "research_timeout" ? "timeout" : "upstream_error",
      usage: usage ? { input: usage.input, cached: usage.cached, output: usage.output, reasoning: usage.reasoning } : null,
      usage_source: usage ? "upstream" : "none",
      latency_ms: j.sent_at && j.finished_at ? Date.parse(j.finished_at) - Date.parse(j.sent_at) : null,
      lease_id: j.lease_id,
      ...(j.price_version !== null ? { price_version: j.price_version } : {}),
      ...(j.fees ? { fees: j.fees } : {}),
    };
    try {
      await o.ledger.settle({ tid: j.tid, lease_id: j.lease_id, holder: j.holder, record });
      j.settled = true;
      save(j);
    } catch {
      metrics.settle_failed += 1; // 下一轮轮询重试（按任务编号去重，重复回报只入一次）
    }
  };

  const collect = async (j: JobRecord): Promise<void> => {
    const sid = j.kha_session!;
    const events = await o.kha.listEvents(sid);
    const errEv = events.find((e) => e.type === "session.error");
    const lastStatus = [...events].reverse().find((e) => e.type === "session.status" && e.data?.status === "idle");
    const stop = String(lastStatus?.data?.stop_reason?.type ?? "");
    if (errEv) return finish(j, "failed", { code: "kha_session_error", message: `托管会话出错：${String(errEv.data?.error_type ?? errEv.data?.type ?? "").slice(0, 60)}` });
    if (stop && stop !== "end_turn") return finish(j, "failed", { code: `kha_stopped_${stop.replace(/[^a-z_]/g, "").slice(0, 30)}`, message: "托管会话没有正常结束" });
    const arts = await o.kha.listArtifacts(sid);
    const main = arts.find((a) => a.name === "research.json");
    if (!main) return finish(j, "failed", { code: "research_result_missing", message: "托管智能体没有交付 research.json" });
    const files: ResearchFile[] = [];
    const shas = new Map<string, string>();
    let total = 0;
    for (const a of arts) {
      if (a.name === "research.json" || !RAW_NAME_RE.test(a.name) || files.length >= MAX_FILES) continue;
      if ((a.size_bytes ?? 0) > MAX_FILE_BYTES || total + (a.size_bytes ?? 0) > MAX_TOTAL_BYTES) {
        j.problems.push(`原始文件 ${a.name} 过大，未取回`);
        continue;
      }
      const buf = await o.kha.artifactContent(a.id, MAX_FILE_BYTES);
      total += buf.byteLength;
      if (total > MAX_TOTAL_BYTES) {
        j.problems.push(`原始文件 ${a.name} 超出单次上限，未取回`);
        continue;
      }
      const sha = createHash("sha256").update(buf).digest("hex");
      shas.set(a.name, sha);
      files.push({ name: a.name, sha256: sha, size: buf.byteLength, b64: buf.toString("base64") });
    }
    const raw = await o.kha.artifactContent(main.id, MAX_FILE_BYTES);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch {
      return finish(j, "failed", { code: "research_result_invalid", message: "research.json 不是合法 JSON" });
    }
    const chk = validateResearchResult(parsed, { allowedSources: j.sources, rawFiles: shas });
    if (!chk.ok || !chk.result) return finish(j, "failed", { code: "research_result_invalid", message: chk.problems.join("；").slice(0, 300) });
    j.result = chk.result;
    j.problems.push(...chk.problems);
    // 只交回被记录引用的原始文件（其余是托管 Agent 的中间文件）
    const used = new Set(chk.result.records.map((r) => r.raw_file).filter((x): x is string => !!x));
    j.files = files.filter((f) => used.has(f.name));
    return finish(j, "done", null);
  };

  let ticking = false;
  const tick = async (): Promise<void> => {
    if (ticking) return;
    ticking = true;
    try {
      const t = now();
      for (const j of [...jobs.values()]) {
        if (j.status !== "running") {
          if (!j.settled) await settle(j);
          if (j.finished_at && t - Date.parse(j.finished_at) > resultTtlMs) drop(j.id);
          continue;
        }
        if (!j.kha_session) continue;
        try {
          if (j.sent_at && t - Date.parse(j.sent_at) > jobTimeoutMs) {
            await o.kha.interrupt(j.kha_session).catch(() => undefined);
            await finish(j, "failed", { code: "research_timeout", message: "检索超过 25 分钟没有完成，已中断" });
            continue;
          }
          const s = await o.kha.getSession(j.kha_session);
          if (s.status === "running" || s.status === "stopping") {
            if (!j.seen_running) {
              j.seen_running = true;
              save(j);
            }
            continue;
          }
          // 空闲：须先见过运行（或会话在发消息之后有更新）——刚建好、消息未处理的空闲不算结束
          const updated = Date.parse(s.updated_at ?? "");
          if (s.status === "idle" && (j.seen_running || (j.sent_at && updated > Date.parse(j.sent_at) + 1_000))) await collect(j);
        } catch (e) {
          // 托管接口暂时出错：下一轮重试；404 = 会话已不在（被删除或过期）
          if (e instanceof KhaError && e.status === 404) await finish(j, "failed", { code: "kha_session_gone", message: "托管会话已不存在" });
        }
      }
    } finally {
      ticking = false;
    }
  };
  const office = o.office
    ? createOfficeJobs({
        kha: o.office.kha ?? (o.kha as unknown as OfficeKhaApi),
        agentId: o.office.agentId,
        environmentId: o.environmentId,
        dir: o.office.dir ?? join(o.dir, "office"),
        ledger: o.ledger ? { lease: (i) => o.ledger!.lease(i), settle: (i) => o.ledger!.settle(i) } : null,
        holder,
        now,
        ...(o.office.turnTimeoutMs ? { turnTimeoutMs: o.office.turnTimeoutMs } : {}),
        ...(o.office.idleCloseMs ? { idleCloseMs: o.office.idleCloseMs } : {}),
      })
    : null;
  const timer = setInterval(() => {
    void tick();
    void office?.tick();
  }, pollMs);
  timer.unref();

  const view = (j: JobRecord, full: boolean) => ({
    job_id: j.id,
    status: j.status,
    created_at: j.created_at,
    finished_at: j.finished_at,
    sources: j.sources,
    error: j.error,
    ...(full && j.status === "done" ? { result: j.result, files: j.files, problems: j.problems } : {}),
    ...(j.status !== "running" ? { usage: j.usage, fees: j.fees } : {}),
  });

  const server: Server = createServer((req, res) => {
    if (o.accessLog) {
      const at = iso();
      const path = new URL(req.url ?? "/", "http://s").pathname.replace(/rj_[0-9a-f]{32}/, "rj_*").replace(/oj_[0-9a-f]{32}/, "oj_*").slice(0, 200);
      const rid = req.headers["x-kwl-request-id"];
      const clientRequestId = typeof rid === "string" && /^[A-Za-z0-9_-]{1,96}$/.test(rid) ? rid : null;
      res.once("close", () => o.accessLog!({ at, method: String(req.method ?? ""), path, status: res.statusCode, clientRequestId }));
    }
    const send = (status: number, body: unknown) => {
      const s = JSON.stringify(body);
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(s), "cache-control": "no-store" });
      res.end(s);
    };
    void (async () => {
      const tok = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ""))?.[1];
      let seat: SeatClaims;
      try {
        if (!tok) throw new SeatTokenError("missing");
        // 与检索服务同一受众（search）：律师端出站闸门只持一张席位令牌
        seat = verifySeatToken(tok, o.keys, { audience: "search", ...(o.revokedDevices ? { revokedDevices: o.revokedDevices } : {}), ...(o.revokedSeats ? { revokedSeats: o.revokedSeats } : {}) });
        if (o.feed?.revokedDevice(seat.tid, seat.dev)) throw new SeatTokenError("device_revoked");
        if (o.feed?.revokedSeat(seat.sid)) throw new SeatTokenError("seat_revoked");
        if (o.feed?.staleDeviceCredential?.(seat.tid, seat.dev, seat.iat)) throw new SeatTokenError("credential_rotated");
      } catch (e) {
        return send(401, { error: { code: `seat_${e instanceof SeatTokenError ? e.reason : "invalid"}`, message: "席位令牌无效" } });
      }
      const p = new URL(req.url ?? "/", "http://s").pathname;
      if (p === "/v1/research/jobs" && req.method === "POST") {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) {
          size += (c as Buffer).length;
          if (size > 16 * 1024) return send(413, { error: { code: "body_too_large", message: "请求体过大" } });
          chunks.push(c as Buffer);
        }
        let body: { request?: unknown };
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { request?: unknown };
        } catch {
          return send(400, { error: { code: "body_not_json", message: "请求体不是 JSON" } });
        }
        const v = validateResearchRequest(body?.request);
        if (!v.ok) {
          deny(v.reason);
          return send(400, { error: { code: v.reason, message: v.message } });
        }
        const req1: ResearchRequestV1 = v.request;
        const running = [...jobs.values()].filter((j) => j.status === "running");
        if (running.length >= maxRunning) {
          deny("busy");
          return send(429, { error: { code: "research_busy", message: "检索服务正忙，请稍后再试" } });
        }
        if (running.filter((j) => j.tid === seat.tid).length >= perTenant) {
          deny("tenant_busy");
          return send(429, { error: { code: "research_tenant_busy", message: `本所同时至多 ${perTenant} 个检索任务：请等前面的完成` } });
        }
        // 额度与开通（控制面）：不开通、额度用完即不发出
        let lease: { lease_id: string | null; sources: ResearchSource[]; price_version: number | null };
        try {
          lease = o.ledger ? await o.ledger.lease({ tid: seat.tid, sid: seat.sid, holder, estimate: ESTIMATE }) : { lease_id: null, sources: [...o.devSources!], price_version: null };
        } catch (e) {
          const d = e instanceof ResearchDenied ? e : new ResearchDenied(503, "control_plane_error", "额度服务出错");
          deny(d.code);
          return send(d.status, { error: { code: d.code, message: d.message } });
        }
        if (lease.sources.length === 0) {
          deny("research_disabled");
          return send(403, { error: { code: "research_disabled", message: "本所还没有开通专业数据库检索（请联系管理员在云端控制台开通）" } });
        }
        const use = sourcesOf(req1, lease.sources);
        if (use.length === 0) {
          deny("research_source_unavailable");
          return send(403, { error: { code: "research_source_unavailable", message: "本所开通的数据源不含这次检索需要的数据库" } });
        }
        const id = `rj_${randomBytes(16).toString("hex")}`;
        const j: JobRecord = {
          v: 1,
          id,
          tid: seat.tid,
          uid: seat.uid,
          sid: seat.sid,
          dev: seat.dev,
          holder,
          lease_id: lease.lease_id,
          price_version: lease.price_version,
          sources: use,
          kha_session: null,
          status: "running",
          created_at: iso(),
          sent_at: null,
          finished_at: null,
          seen_running: false,
          error: null,
          result: null,
          problems: [],
          files: [],
          usage: null,
          fees: null,
          settled: false,
          request_digest: createHash("sha256").update(JSON.stringify(req1)).digest("hex"),
          counts: { subjects: req1.subjects.length, checks: req1.checks.length, law: req1.law_queries.length, case: req1.case_queries.length },
        };
        jobs.set(id, j);
        save(j);
        try {
          // 会话标题只有任务编号（不含律所、成员或查询内容）
          const s = await o.kha.createSession({ agentId: o.agentId, environmentId: o.environmentId, title: `kwl ${id}` });
          j.kha_session = s.id;
          save(j);
          await o.kha.sendMessage(s.id, buildResearchTask(req1, use));
          j.sent_at = iso();
          save(j);
        } catch (e) {
          const code = e instanceof KhaError ? e.code : "kha_error";
          await finish(j, "failed", { code, message: "托管智能体没能开始这次检索" });
          drop(id);
          return send(502, { error: { code, message: "专业数据库检索暂时不可用（托管服务没有响应），没有产生查询" } });
        }
        metrics.started += 1;
        return send(202, view(j, false));
      }
      const m = /^\/v1\/research\/jobs\/(rj_[0-9a-f]{32})$/.exec(p);
      if (m) {
        const j = jobs.get(m[1]!);
        // 只有发起的这位成员能取（同一律所的其他人、别的律所一律 404，不暴露是否存在）
        if (!j || j.tid !== seat.tid || j.uid !== seat.uid) return send(404, { error: { code: "research_job_not_found", message: "没有这个检索任务（可能已取走或超过 24 小时）" } });
        if (req.method === "GET") return send(200, view(j, true));
        if (req.method === "DELETE") {
          if (j.status === "running") {
            if (j.kha_session) await o.kha.interrupt(j.kha_session).catch(() => undefined);
            await finish(j, "cancelled", { code: "research_cancelled", message: "律师取消了这次检索" });
          }
          if (!j.settled) await settle(j);
          // 已结束：结果已由律师端取走——删除云端暂存（未入账的先留着等入账重试）
          if (j.settled || !o.ledger) drop(j.id);
          return send(200, { ok: true, job_id: j.id, status: j.status });
        }
        return send(405, { error: { code: "method_not_allowed", message: "只允许 GET / DELETE" } });
      }
      if (office && p.startsWith("/v1/office/") && (await office.handle(req, res, seat, p, send))) return;
      return send(404, { error: { code: "not_found", message: "没有这条路由" } });
    })().catch(() => {
      if (!res.headersSent) send(500, { error: { code: "research_error", message: "检索服务错误" } });
    });
  });
  server.on("close", () => clearInterval(timer));
  return {
    server,
    tick,
    metrics: () => ({ ...metrics, running: [...jobs.values()].filter((j) => j.status === "running").length, stored: jobs.size, ...(office ? { office: office.metrics() } : {}) }),
    /** 第 78 批：办公任务的一轮轮询（用例）。 */
    officeTick: () => office?.tick() ?? Promise.resolve(),
    hasOffice: (id: string) => office?.has(id) ?? false,
    /** 用例与运维：任务目录是否存在这个任务。 */
    has: (id: string) => jobs.has(id) && existsSync(fileOf(id)),
  };
}

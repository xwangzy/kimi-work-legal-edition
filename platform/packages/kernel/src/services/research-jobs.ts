/**
 * 专业数据库检索任务（第 77 批，D-374～D-376）：内核一侧的任务登记、后台取结果与本机留存。
 *
 * 流程：Agent 调 research.start（宿主按 network 类工具出确认卡，律师逐次确认）→ 本服务登记任务、经出站闸门 /m/<事项>/research（op=start）
 * 发往云端检索代理 → 云端异步执行（托管 Agent + 天眼查、华宇元典等）→ 本服务每 15 秒经闸门取一次结果（op=poll，后台令牌只绑事项、不带运行）
 * → 结束即把结果与原始数据文件存进本机（加密存储），再通知云端删除暂存（op=ack）。
 *
 * 结果是**外部查询记录**，不是律师确认的事实：Agent 引用时写“外部查询结果（来源库·接口·查询日）”，不得自动进事实清单的“已确认”；
 * “无记录”只说明该库该接口未检出（D-376）。
 */
import { request } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { DomainError } from "@zr-legal/domain";
import { describeRequest, RESEARCH_JOB_RE, validateResearchResult, type ResearchRequestV1, type ResearchResultV1, type ResearchSource } from "@zr-legal/research-contract";
import { errFields, slog } from "@zr-legal/safe-log";
import type { KernelDb } from "../db.ts";
import type { BlobStore } from "../blobs.ts";

export type ResearchJobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface ResearchTask {
  tid: string;
  uid: string;
  mid: string;
  rid?: string;
  aid?: string;
}

/** 闸门通道（内核进程内：本机套接字 + 内核自己签发的任务令牌）。 */
export interface ResearchGatePort {
  call(task: ResearchTask, body: { op: "start" | "poll" | "ack"; request?: ResearchRequestV1; job_id?: string }, o?: { background?: boolean }): Promise<{ status: number; json: any }>;
}

interface JobRow {
  job_id: string;
  remote_job_id: string | null;
  tenant_id: string;
  matter_id: string;
  run_id: string | null;
  user_id: string;
  request: string;
  summary: string;
  status: ResearchJobStatus;
  sources: string | null;
  error_code: string | null;
  error_message: string | null;
  result: string | null;
  files: string | null;
  problems: string | null;
  usage: string | null;
  artifact_id: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  acked_at: string | null;
}

export interface ResearchFileRef {
  name: string;
  sha256: string;
  size: number;
  storage_uri: string;
}

export interface ResearchJobView {
  job_id: string;
  status: ResearchJobStatus;
  summary: string;
  request: ResearchRequestV1;
  sources: ResearchSource[];
  created_at: string;
  finished_at: string | null;
  error: { code: string; message: string } | null;
  result: ResearchResultV1 | null;
  files: ResearchFileRef[];
  problems: string[];
  usage: { input: number; cached: number; output: number; reasoning: number } | null;
  fees: { calls: Partial<Record<ResearchSource, number>>; sandbox_ms: number } | null;
  artifact_id: string | null;
  run_id: string | null;
}

const TERMINAL = new Set<ResearchJobStatus>(["done", "failed", "cancelled"]);

/** 本机套接字上的闸门调用（POST /m/<事项>/research；响应 ≤ 16 MiB）。 */
export function socketGatePort(o: { socket: () => Promise<string>; token: (task: ResearchTask, background: boolean) => string; timeoutMs?: number }): ResearchGatePort {
  return {
    async call(task, body, opt) {
      const socketPath = await o.socket();
      const payload = Buffer.from(JSON.stringify(body));
      return new Promise((resolve, reject) => {
        const req = request(
          {
            socketPath,
            path: `/m/${encodeURIComponent(task.mid)}/research`,
            method: "POST",
            headers: { "content-type": "application/json", "content-length": payload.byteLength, authorization: `Bearer ${o.token(task, opt?.background === true)}`, host: "gate.kwl" },
            timeout: o.timeoutMs ?? 70_000,
          },
          (res) => {
            const chunks: Buffer[] = [];
            let size = 0;
            res.on("data", (c: Buffer) => {
              size += c.byteLength;
              if (size > 16 * 1024 * 1024) {
                req.destroy(new Error("research_response_too_large"));
                return;
              }
              chunks.push(c);
            });
            res.on("end", () => {
              let json: any = {};
              try {
                json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              } catch {
                json = {};
              }
              resolve({ status: res.statusCode ?? 0, json });
            });
            res.on("error", reject);
          },
        );
        req.on("timeout", () => req.destroy(new Error("gate_timeout")));
        req.on("error", reject);
        req.end(payload);
      });
    },
  };
}

export interface ResearchJobsDeps {
  db: KernelDb;
  blobs: BlobStore;
  gate: ResearchGatePort;
  now?: () => number;
  pollMs?: number;
  /** 任务结束（成功、失败、取消）时通知界面刷新。 */
  onChange?: (matterId: string, jobId: string, status: ResearchJobStatus) => void;

}

export class ResearchJobs {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private readonly waiters = new Map<string, Set<() => void>>();

  private readonly d: ResearchJobsDeps;
  constructor(d: ResearchJobsDeps) {
    this.d = d;
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** 后台取结果（每 15 秒；只有运行中的任务时才发请求）。 */
  startPolling(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.d.pollMs ?? 15_000);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 发起（research.start 工具在律师确认后调用）。 */
  async start(task: Required<Pick<ResearchTask, "tid" | "uid" | "mid">> & ResearchTask, request: ResearchRequestV1): Promise<ResearchJobView> {
    const running = this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM research_jobs WHERE matter_id = ? AND status IN ('queued','running')`, [task.mid])!.n;
    if (running >= 2) throw new DomainError("research_busy", "本事项已有 2 个检索任务在进行：请先用 research.result 取回结果", 429);
    const jobId = `lrj_${randomUUID().replace(/-/g, "")}`;
    const at = new Date(this.now()).toISOString();
    const summary = describeRequest(request);
    this.d.db.run(`INSERT INTO research_jobs (job_id, tenant_id, matter_id, run_id, user_id, request, summary, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)`, [
      jobId,
      task.tid,
      task.mid,
      task.rid ?? null,
      task.uid,
      JSON.stringify(request),
      summary,
      at,
    ]);
    let r: { status: number; json: any };
    try {
      r = await this.d.gate.call(task, { op: "start", request });
    } catch (e) {
      this.fail(jobId, "research_gate_unreachable", "出站闸门不可用：检索没有发出");
      slog.event("KERNEL_RESEARCH_START_FAILED", errFields(e));
      throw new DomainError("research_unavailable", "出站闸门不可用：检索没有发出", 503);
    }
    if (r.status !== 202 || !RESEARCH_JOB_RE.test(String(r.json?.job_id ?? ""))) {
      // 云端没有检索代理（1.11.0 及以前，或没配 research 段）时检索服务回通用 404“没有这条路由”：换成律师看得懂的话
      const noRoute = r.status === 404 && (r.json?.error?.code === "not_found" || !r.json?.error);
      const code = noRoute ? "research_not_available" : String(r.json?.error?.code ?? `research_http_${r.status}`).slice(0, 60);
      const msg = noRoute ? "本所的云端服务还不支持专业数据库检索（需要云端 1.12.0 或以上并配置检索代理），这次没有发出，不计费" : String(r.json?.error?.message ?? "专业数据库检索没有开始").slice(0, 300);
      this.fail(jobId, code, msg);
      throw new DomainError("research_unavailable", msg, r.status >= 400 && r.status < 600 ? r.status : 502, { code });
    }
    this.d.db.run(`UPDATE research_jobs SET remote_job_id = ?, status = 'running', sources = ?, started_at = ? WHERE job_id = ?`, [r.json.job_id, JSON.stringify(r.json.sources ?? []), new Date(this.now()).toISOString(), jobId]);
    this.startPolling();
    return this.get(task.mid, jobId)!;
  }

  private fail(jobId: string, code: string, message: string): void {
    this.d.db.run(`UPDATE research_jobs SET status = 'failed', error_code = ?, error_message = ?, finished_at = ? WHERE job_id = ? AND status IN ('queued','running')`, [code, message, new Date(this.now()).toISOString(), jobId]);
  }

  get(matterId: string, jobId: string): ResearchJobView | null {
    const row = this.d.db.get<JobRow>(`SELECT * FROM research_jobs WHERE job_id = ? AND matter_id = ?`, [jobId, matterId]);
    return row ? viewOf(row) : null;
  }

  list(matterId: string, limit = 50): ResearchJobView[] {
    return this.d.db.all<JobRow>(`SELECT * FROM research_jobs WHERE matter_id = ? ORDER BY created_at DESC LIMIT ?`, [matterId, limit]).map(viewOf);
  }

  setArtifact(jobId: string, artifactId: string): void {
    this.d.db.run(`UPDATE research_jobs SET artifact_id = ? WHERE job_id = ? AND artifact_id IS NULL`, [artifactId, jobId]);
  }

  /** 等到结束或超时（research.result 用；工具调用整体不超过 60 秒）。 */
  async wait(matterId: string, jobId: string, ms: number): Promise<ResearchJobView | null> {
    const first = this.get(matterId, jobId);
    if (!first || TERMINAL.has(first.status) || ms <= 0) return first;
    await this.pollOne(jobId).catch(() => undefined);
    const now = this.get(matterId, jobId);
    if (!now || TERMINAL.has(now.status)) return now;
    await new Promise<void>((resolve) => {
      const set = this.waiters.get(jobId) ?? new Set();
      const done = () => {
        clearTimeout(t);
        set.delete(done);
        resolve();
      };
      const t = setTimeout(done, ms);
      set.add(done);
      this.waiters.set(jobId, set);
    });
    return this.get(matterId, jobId);
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const rows = this.d.db.all<{ job_id: string }>(`SELECT job_id FROM research_jobs WHERE (status = 'running' AND remote_job_id IS NOT NULL) OR (status IN ('done','failed','cancelled') AND remote_job_id IS NOT NULL AND acked_at IS NULL) ORDER BY created_at LIMIT 20`, []);
      for (const r of rows) await this.pollOne(r.job_id).catch((e) => slog.event("KERNEL_RESEARCH_POLL_FAILED", errFields(e)));
      const left = this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM research_jobs WHERE remote_job_id IS NOT NULL AND (status = 'running' OR acked_at IS NULL)`, [])!.n;
      if (left === 0) this.stop();
    } finally {
      this.ticking = false;
    }
  }

  /** 取一次：运行中 → 不变；结束 → 落本机并通知云端删除暂存。 */
  async pollOne(jobId: string): Promise<void> {
    const row = this.d.db.get<JobRow>(`SELECT * FROM research_jobs WHERE job_id = ?`, [jobId]);
    if (!row?.remote_job_id) return;
    const task: ResearchTask = { tid: row.tenant_id, uid: row.user_id, mid: row.matter_id };
    if (row.status !== "running") {
      if (!row.acked_at) await this.ack(row, task);
      return;
    }
    const r = await this.d.gate.call(task, { op: "poll", job_id: row.remote_job_id }, { background: true });
    if (r.status === 404) {
      this.fail(jobId, "research_job_lost", "云端已没有这个检索任务（超过 24 小时或服务重建）：请重新发起");
      this.d.db.run(`UPDATE research_jobs SET acked_at = ? WHERE job_id = ?`, [new Date(this.now()).toISOString(), jobId]);
      this.notify(row.matter_id, jobId, "failed");
      return;
    }
    if (r.status !== 200) return; // 暂时性错误：下一轮再取
    const st = r.json?.status;
    if (st === "running") return;
    const at = new Date(this.now()).toISOString();
    if (st === "done") {
      const files: ResearchFileRef[] = [];
      const local: string[] = [];
      for (const f of Array.isArray(r.json.files) ? r.json.files : []) {
        if (!f || typeof f.name !== "string" || typeof f.b64 !== "string" || !/^[A-Za-z0-9_.-]{1,100}$/.test(f.name)) continue;
        const buf = Buffer.from(f.b64, "base64");
        // 摘要以本机按实际字节重算为准；与云端声明不符即不收这份文件，并记问题（引用它的记录在下面降为调用失败）
        const sha = createHash("sha256").update(buf).digest("hex");
        if (typeof f.sha256 === "string" && f.sha256 !== sha) {
          local.push(`原始文件 ${f.name} 的摘要与云端声明不符，未收存`);
          continue;
        }
        const put = this.d.blobs.put(buf, row.matter_id);
        files.push({ name: f.name, sha256: put.sha256, size: buf.byteLength, storage_uri: put.storage_uri });
      }
      // 本机再校验一遍（不只信云端）：来源须在这次发出的数据源内；声称“查到”的记录须有本机收存的原始文件，否则降为调用失败
      const chk = validateResearchResult(r.json.result, { allowedSources: viewOf(row).sources, rawFiles: new Map(files.map((f) => [f.name, f.sha256])) });
      if (!chk.ok || !chk.result) {
        this.d.db.run(`UPDATE research_jobs SET status = 'failed', error_code = 'research_result_invalid', error_message = ?, usage = ?, finished_at = ? WHERE job_id = ? AND status = 'running'`, [
          `检索结果没有通过本机校验：${chk.problems.join("；")}`.slice(0, 300),
          JSON.stringify({ usage: r.json.usage ?? null, fees: r.json.fees ?? null }),
          at,
          jobId,
        ]);
        this.notify(row.matter_id, jobId, "failed");
        const failed = this.d.db.get<JobRow>(`SELECT * FROM research_jobs WHERE job_id = ?`, [jobId]);
        if (failed) await this.ack(failed, task);
        return;
      }
      const cloudProblems = Array.isArray(r.json.problems) ? r.json.problems.filter((x: unknown): x is string => typeof x === "string") : [];
      this.d.db.run(`UPDATE research_jobs SET status = 'done', result = ?, files = ?, problems = ?, usage = ?, finished_at = ? WHERE job_id = ? AND status = 'running'`, [
        JSON.stringify(chk.result),
        JSON.stringify(files),
        JSON.stringify([...new Set([...cloudProblems, ...local, ...chk.problems])].slice(0, 50)),
        JSON.stringify({ usage: r.json.usage ?? null, fees: r.json.fees ?? null }),
        at,
        jobId,
      ]);
      this.notify(row.matter_id, jobId, "done");
    } else if (st === "failed" || st === "cancelled") {
      this.d.db.run(`UPDATE research_jobs SET status = ?, error_code = ?, error_message = ?, usage = ?, finished_at = ? WHERE job_id = ? AND status = 'running'`, [
        st,
        String(r.json.error?.code ?? "research_failed").slice(0, 60),
        String(r.json.error?.message ?? "检索没有完成").slice(0, 300),
        JSON.stringify({ usage: r.json.usage ?? null, fees: r.json.fees ?? null }),
        at,
        jobId,
      ]);
      this.notify(row.matter_id, jobId, st);
    } else return;
    const fresh = this.d.db.get<JobRow>(`SELECT * FROM research_jobs WHERE job_id = ?`, [jobId]);
    if (fresh) await this.ack(fresh, task);
  }

  private async ack(row: JobRow, task: ResearchTask): Promise<void> {
    const r = await this.d.gate.call(task, { op: "ack", job_id: row.remote_job_id! }, { background: true }).catch(() => null);
    if (r && (r.status === 200 || r.status === 404)) this.d.db.run(`UPDATE research_jobs SET acked_at = ? WHERE job_id = ?`, [new Date(this.now()).toISOString(), row.job_id]);
  }

  /** 取消（律师在界面上取消，或任务被停止）。 */
  async cancel(matterId: string, jobId: string, task: ResearchTask): Promise<ResearchJobView | null> {
    const row = this.d.db.get<JobRow>(`SELECT * FROM research_jobs WHERE job_id = ? AND matter_id = ?`, [jobId, matterId]);
    if (!row) return null;
    if (row.status === "running" && row.remote_job_id) {
      const r = await this.d.gate.call(task, { op: "ack", job_id: row.remote_job_id }, { background: true }).catch(() => null);
      this.d.db.run(`UPDATE research_jobs SET status = 'cancelled', error_code = 'research_cancelled', error_message = '律师取消了这次检索', finished_at = ?, acked_at = ? WHERE job_id = ? AND status = 'running'`, [
        new Date(this.now()).toISOString(),
        r && (r.status === 200 || r.status === 404) ? new Date(this.now()).toISOString() : null,
        jobId,
      ]);
      this.notify(matterId, jobId, "cancelled");
    }
    return this.get(matterId, jobId);
  }

  private notify(matterId: string, jobId: string, status: ResearchJobStatus): void {
    for (const w of this.waiters.get(jobId) ?? []) w();
    this.waiters.delete(jobId);
    try {
      this.d.onChange?.(matterId, jobId, status);
    } catch {
      /* 通知失败不影响结果落库 */
    }
  }
}

function viewOf(r: JobRow): ResearchJobView {
  const parse = <T>(s: string | null, d: T): T => {
    if (!s) return d;
    try {
      return JSON.parse(s) as T;
    } catch {
      return d;
    }
  };
  const u = parse<{ usage?: ResearchJobView["usage"]; fees?: ResearchJobView["fees"] } | null>(r.usage, null);
  return {
    job_id: r.job_id,
    status: r.status,
    summary: r.summary,
    request: parse(r.request, {} as ResearchRequestV1),
    sources: parse<ResearchSource[]>(r.sources, []),
    created_at: r.created_at,
    finished_at: r.finished_at,
    error: r.error_code ? { code: r.error_code, message: r.error_message ?? "" } : null,
    result: parse<ResearchResultV1 | null>(r.result, null),
    files: parse<ResearchFileRef[]>(r.files, []),
    problems: parse<string[]>(r.problems, []),
    usage: u?.usage ?? null,
    fees: u?.fees ?? null,
    artifact_id: r.artifact_id,
    run_id: r.run_id,
  };
}

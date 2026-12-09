/**
 * 月之暗面托管 Agent（Kimi Hosted Agents，KHA）最小客户端（第 77 批）。只用公开 API（2026-09-01-beta）：
 * 会话创建、发消息、读会话与事件、列交付件与下载、中断、归档、删除。插件不能直调（没有“直接调用插件”的公开接口），
 * 一律经托管 Agent 的会话执行；密钥只在本进程内存，不进日志与错误信息。
 */

export interface KhaSession {
  id: string;
  status: string;
  created_at?: string;
  updated_at?: string;
  usage?: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number; reasoning_output_tokens?: number; total_tokens?: number } | null;
  stop_reason?: { type?: string } | null;
}

export interface KhaEvent {
  id: string;
  type: string;
  processed_at?: string;
  data?: Record<string, any>;
}

export interface KhaArtifact {
  id: string;
  name: string;
  path?: string;
  size_bytes?: number;
  mime_type?: string;
}

export class KhaError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface KhaClientOptions {
  apiKey: string;
  baseUrl?: string;
  apiVersion?: string;
  fetchImpl?: typeof fetch;
  /** 单次 HTTP 请求的超时（缺省 30 秒）。 */
  timeoutMs?: number;
}

export class KhaClient {
  private readonly base: string;
  private readonly key: string;
  private readonly version: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  constructor(o: KhaClientOptions) {
    if (!o.apiKey || !/^sk-[A-Za-z0-9_-]{20,200}$/.test(o.apiKey)) throw new Error("托管智能体密钥未配置或格式不对");
    this.key = o.apiKey;
    this.base = (o.baseUrl ?? "https://api.moonshot.cn").replace(/\/+$/, "");
    this.version = o.apiVersion ?? "2026-09-01-beta";
    this.fetchImpl = o.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = o.timeoutMs ?? 30_000;
  }

  private async req(method: string, path: string, body?: unknown, o: { raw?: boolean; maxBytes?: number } = {}): Promise<any> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    let r: Response;
    try {
      r = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.key}`, "kimi-api-version": this.version, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: ac.signal,
      });
    } catch (e) {
      throw new KhaError(0, ac.signal.aborted ? "kha_timeout" : "kha_unreachable", ac.signal.aborted ? "托管智能体接口超时" : "托管智能体接口不可达");
    } finally {
      clearTimeout(timer);
    }
    const max = o.maxBytes ?? 4 * 1024 * 1024;
    const len = Number(r.headers.get("content-length") ?? 0);
    if (len > max) throw new KhaError(r.status, "kha_response_too_large", "托管智能体返回内容过大");
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.byteLength > max) throw new KhaError(r.status, "kha_response_too_large", "托管智能体返回内容过大");
    if (!r.ok) {
      let code = `kha_http_${r.status}`;
      let msg = `托管智能体接口返回 ${r.status}`;
      try {
        const j = JSON.parse(buf.toString("utf8")) as { error?: { type?: string; message?: string } };
        if (j.error?.type && /^[a-z_]{1,60}$/.test(j.error.type)) code = `kha_${j.error.type}`;
        if (typeof j.error?.message === "string") msg = `${msg}：${j.error.message.slice(0, 200)}`;
      } catch {
        /* 非 JSON 错误体：只报状态码 */
      }
      throw new KhaError(r.status, code, msg);
    }
    if (o.raw) return buf;
    return buf.length ? JSON.parse(buf.toString("utf8")) : {};
  }

  createSession(i: { agentId: string; environmentId: string; title: string; agentOverrides?: Record<string, unknown>; resources?: unknown[] }): Promise<KhaSession> {
    return this.req("POST", "/v1/sessions", { agent_id: i.agentId, environment_id: i.environmentId, title: i.title, ...(i.agentOverrides ? { agent_overrides: i.agentOverrides } : {}), ...(i.resources ? { resources: i.resources } : {}) });
  }

  sendMessage(sessionId: string, text: string): Promise<unknown> {
    return this.req("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/events`, { events: [{ type: "user.message", data: { content: [{ type: "text", text }] } }] });
  }

  interrupt(sessionId: string): Promise<unknown> {
    return this.req("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/events`, { events: [{ type: "user.interrupt", data: {} }] });
  }

  getSession(sessionId: string): Promise<KhaSession> {
    return this.req("GET", `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  /** 全部事件（升序翻页；至多 maxPages 页）。 */
  async listEvents(sessionId: string, maxPages = 50): Promise<KhaEvent[]> {
    const out: KhaEvent[] = [];
    let token: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const q = new URLSearchParams({ page_size: "100" });
      if (token) q.set("page_token", token);
      const d = (await this.req("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/events?${q}`)) as { data?: KhaEvent[]; items?: KhaEvent[]; next_page_token?: string };
      out.push(...(d.data ?? d.items ?? []));
      token = d.next_page_token || undefined;
      if (!token) break;
    }
    return out;
  }

  async listArtifacts(sessionId: string): Promise<KhaArtifact[]> {
    const d = (await this.req("GET", `/v1/artifacts?session_id=${encodeURIComponent(sessionId)}`)) as { items?: KhaArtifact[]; data?: KhaArtifact[] };
    return d.items ?? d.data ?? [];
  }

  artifactContent(id: string, maxBytes: number): Promise<Buffer> {
    return this.req("GET", `/v1/artifacts/${encodeURIComponent(id)}/content`, undefined, { raw: true, maxBytes });
  }

  archive(sessionId: string): Promise<unknown> {
    return this.req("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/archive`, {});
  }

  deleteSession(sessionId: string): Promise<unknown> {
    return this.req("DELETE", `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  /** 第 78 批（通用办公）：上传一个文件（multipart），返回文件编号。 */
  async uploadFile(name: string, bytes: Uint8Array): Promise<{ id: string }> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), Math.max(this.timeoutMs, 120_000));
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)]), name);
    let r: Response;
    try {
      r = await this.fetchImpl(`${this.base}/v1/files`, { method: "POST", headers: { authorization: `Bearer ${this.key}`, "kimi-api-version": this.version }, body: form, redirect: "error", signal: ac.signal });
    } catch {
      throw new KhaError(0, ac.signal.aborted ? "kha_timeout" : "kha_unreachable", ac.signal.aborted ? "托管智能体接口超时" : "托管智能体接口不可达");
    } finally {
      clearTimeout(timer);
    }
    const text = await r.text();
    if (!r.ok) throw new KhaError(r.status, `kha_http_${r.status}`, `上传文件被拒（${r.status}）`);
    const j = JSON.parse(text) as { id?: string };
    if (typeof j.id !== "string") throw new KhaError(r.status, "kha_upload_invalid", "上传文件没有返回编号");
    return { id: j.id };
  }

  deleteFile(fileId: string): Promise<unknown> {
    return this.req("DELETE", `/v1/files/${encodeURIComponent(fileId)}`);
  }

  /** 把已上传的文件挂进会话（出现在 /mnt/agents/upload/ 下）。 */
  mountFile(sessionId: string, fileId: string): Promise<unknown> {
    return this.req("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/resources`, { type: "file", file_id: fileId });
  }

  /** 会话文件系统一个目录的直接子项（不递归）。 */
  async listFs(sessionId: string, prefix: string): Promise<{ path: string; name: string; is_dir: boolean; size_bytes?: number }[]> {
    const d = (await this.req("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/filesystem?prefix=${encodeURIComponent(prefix)}`)) as { items?: { path: string; name: string; is_dir: boolean; size_bytes?: number }[] };
    return d.items ?? [];
  }

  rawFs(sessionId: string, path: string, maxBytes: number): Promise<Buffer> {
    return this.req("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/filesystem/raw?path=${encodeURIComponent(path)}`, undefined, { raw: true, maxBytes });
  }

  getAgent(agentId: string): Promise<{ id: string; version?: number | string; model?: { id?: string }; plugins?: { plugin_id: string }[] }> {
    return this.req("GET", `/v1/agents/${encodeURIComponent(agentId)}`);
  }
}

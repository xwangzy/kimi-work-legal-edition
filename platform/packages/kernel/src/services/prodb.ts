/**
 * 律所自有订阅的专业数据库（第 78 批，D-378）：北大法宝、威科先行官方 MCP 的连接管理与查询。
 *
 * 连接（设置 → 专业数据库）：
 *   1. 律师点“连接”→ 本服务在 127.0.0.1 随机端口起一次性回调（prodb-callback.ts），经出站闸门 IPC 做发现 + 动态注册（只认固定主机），
 *      生成 PKCE（S256）与 state，返回授权地址；界面用系统浏览器打开，律师本人用本所订阅账号登录、同意授权。
 *   2. 回调带回授权码 → 经闸门换令牌 → 写入本档案工作区数据库（页级加密；不上传云端、不交托管智能体）。
 *   3. 查询前访问令牌将到期即刷新；刷新令牌失效 → 标 needs_reauth，界面提示重新授权。断开 = 先尽力撤销、再删本机记录。
 *
 * 查询（prodb.query 工具，律师逐次确认）：经闸门 /m/<事项>/prodb（任务令牌 scope egress:prodb，须在途运行），闸门按联网检索同一份规则筛查后
 * 带律师本人的访问令牌发往官方主机。结果是外部数据库的查询记录：不自动成为已确认事实。
 *
 * 律所管理：控制面下发本所允许的自有订阅库（用量视图 research.prodb；缺省允许）——不允许的数据源不能连接、已连接的不能查询。
 */
import { createHash, randomBytes } from "node:crypto";
import { request } from "node:http";
import { DomainError } from "@zr-legal/domain";
import { PRODB_SOURCE_IDS, PRODB_SOURCES, type ProdbQuery, type ProdbResult, type ProdbSource } from "@zr-legal/research-contract/prodb";
import { errFields, slog } from "@zr-legal/safe-log";
import type { KernelDb } from "../db.ts";
import type { GateProdbRequest, GateProdbResult } from "../egress/gate-host.ts";
import { startOAuthCallback, type OAuthCallbackHandle } from "./prodb-callback.ts";

export interface ProdbTask {
  tid: string;
  uid: string;
  mid: string;
  rid: string;
  aid?: string;
}

export interface ProdbDeps {
  db: KernelDb;
  /** 闸门授权通道（IPC）。 */
  gate: (req: GateProdbRequest) => Promise<GateProdbResult>;
  /** 闸门查询通道（本机套接字 /m/<事项>/prodb，带任务令牌）。 */
  query: (task: ProdbTask, body: { query: ProdbQuery; auth: string }, toolCallId?: string) => Promise<{ status: number; json: any }>;
  /** 本所允许的自有订阅库（null = 控制面未下发，按缺省全部允许）。 */
  allowedSources?: () => readonly ProdbSource[] | null;
  now?: () => number;
  /** 状态变化（连接、断开、需重新授权）通知界面刷新。 */
  onChange?: (source: ProdbSource) => void;
  /** 测试钩子：回调监听（缺省 127.0.0.1 随机端口）。 */
  callback?: typeof startOAuthCallback;
}

interface Row {
  source: ProdbSource;
  status: "connected" | "needs_reauth";
  client_id: string;
  endpoints: string;
  scope: string | null;
  access_token: string;
  refresh_token: string | null;
  access_expires_at: string | null;
  refresh_expires_at: string | null;
  connected_at: string;
  refreshed_at: string | null;
  last_used_at: string | null;
  last_error: string | null;
  calls: number;
}

interface Endpoints {
  token_endpoint: string;
  revocation_endpoint: string | null;
  resource: string;
  issuer: string;
}

export interface ProdbStatus {
  source: ProdbSource;
  label: string;
  vendor: string;
  allowed: boolean;
  state: "not_connected" | "connecting" | "connected" | "needs_reauth";
  connected_at: string | null;
  access_expires_at: string | null;
  refresh_expires_at: string | null;
  last_used_at: string | null;
  last_error: string | null;
  calls: number;
  scope: string | null;
  billing_note: string;
  console_url: string;
}

interface Pending {
  source: ProdbSource;
  state: string;
  verifier: string;
  redirect: string;
  clientId: string;
  endpoints: Endpoints;
  scope: string;
  cb: OAuthCallbackHandle;
  expiresAt: number;
  done: Promise<void>;
}

const CONNECT_TTL_MS = 10 * 60_000;
const REFRESH_SKEW_MS = 90_000;

const REASON_TEXT: Record<string, string> = {
  prodb_reauth_required: "授权已失效（刷新令牌过期或在数据库一侧被撤销）：请重新授权",
  prodb_auth_expired: "数据库拒绝了这次授权：请重新授权",
  prodb_quota_exhausted: "本所在数据库一侧的查询额度（积分或调用次数）已用完：请联系本所管理员补充",
  prodb_unreachable: "连不上数据库服务：请检查网络后重试",
  prodb_timeout: "数据库服务响应超时：请稍后重试",
  prodb_discovery_untrusted: "数据库返回的授权地址不在允许名单里：已停止连接（请联系本所管理员）",
  prodb_register_failed: "数据库拒绝了客户端注册：请稍后重试，仍不行请联系数据库客服",
  prodb_redirect_invalid: "回调地址不合格：请重试",
  gate_unavailable: "出站闸门没有启动：请重新打开程序后再试",
  gate_exited: "出站闸门已退出：请重试",
  prodb_connect_timeout: "10 分钟内没有完成授权：请再点一次“连接”",
  prodb_access_denied: "在数据库页面上没有同意授权：需要时再点一次“连接”",
  prodb_callback_error: "数据库页面没有完成授权：请再点一次“连接”",
  prodb_token_invalid_grant: "授权码已用过或已过期：请再点一次“连接”",
  prodb_token_not_allowed: "数据库拒绝签发授权（这个账号或客户端不允许长期授权）：请再点一次“连接”，仍不行请联系数据库客服确认订阅账号",
};

export function prodbReasonText(reason: string): string {
  if (REASON_TEXT[reason]) return REASON_TEXT[reason]!;
  if (reason.startsWith("prodb_token_")) return "数据库没有签发授权令牌：请再点一次“连接”，仍不行请联系数据库客服";
  if (reason.startsWith("prodb_tls_")) return "数据库服务的证书校验未通过（可能存在网络拦截）：已停止";
  return "连接没有完成：请重试";
}

const iso = (ms: number) => new Date(ms).toISOString();

export class ProdbService {
  private readonly pending = new Map<ProdbSource, Pending>();
  private readonly refreshing = new Map<ProdbSource, Promise<string>>();
  /** 最近一次连接没有完成的原因（只在内存；再次连接、连上或断开即清）——卡片上如实写，不再只回到“未连接”。 */
  private readonly failures = new Map<ProdbSource, { reason: string; detail?: string }>();
  private readonly d: ProdbDeps;
  constructor(d: ProdbDeps) {
    this.d = d;
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private row(source: ProdbSource): Row | undefined {
    return this.d.db.get<Row>(`SELECT * FROM prodb_connections WHERE source = ?`, [source]);
  }

  allowed(source: ProdbSource): boolean {
    const a = this.d.allowedSources?.() ?? null;
    return a === null || a.includes(source);
  }

  status(): ProdbStatus[] {
    return PRODB_SOURCE_IDS.map((source) => {
      const r = this.row(source);
      const def = PRODB_SOURCES[source];
      const p = this.pending.get(source);
      return {
        source,
        label: def.label,
        vendor: def.vendor,
        allowed: this.allowed(source),
        state: p && p.expiresAt > this.now() ? "connecting" : r ? r.status : "not_connected",
        connected_at: r?.connected_at ?? null,
        access_expires_at: r?.access_expires_at ?? null,
        refresh_expires_at: r?.refresh_expires_at ?? null,
        last_used_at: r?.last_used_at ?? null,
        last_error: r?.last_error ? prodbReasonText(r.last_error) : this.failureText(source),
        calls: r?.calls ?? 0,
        scope: r?.scope ?? null,
        billing_note: def.billingNote,
        console_url: def.consoleUrl,
      };
    });
  }

  private failureText(source: ProdbSource): string | null {
    if (this.pending.has(source)) return null;
    const f = this.failures.get(source);
    if (!f) return null;
    return f.detail ? `${prodbReasonText(f.reason)}（${PRODB_SOURCES[source].label}说明：${f.detail}）` : prodbReasonText(f.reason);
  }

  /** 已连接且本所允许的数据源（写进任务提示词）。 */
  connectedSources(): ProdbSource[] {
    return PRODB_SOURCE_IDS.filter((s) => this.allowed(s) && this.row(s)?.status === "connected");
  }

  /** 开始连接：返回授权地址（界面用系统浏览器打开）。同一数据源再次点击会取消上一次未完成的连接。 */
  async begin(source: ProdbSource): Promise<{ authorize_url: string; expires_at: string }> {
    if (!PRODB_SOURCE_IDS.includes(source)) throw new DomainError("validation", "不认识的数据库", 422);
    if (!this.allowed(source)) throw new DomainError("forbidden", `本所没有允许连接${PRODB_SOURCES[source].label}（由本所管理员在云端控制台设置）`, 403);
    this.cancel(source);
    this.failures.delete(source);
    const cb = await (this.d.callback ?? startOAuthCallback)(source);
    let disc: GateProdbResult;
    try {
      disc = await this.d.gate({ op: "discover", source, redirect_uri: cb.redirectUri });
    } catch {
      disc = { ok: false, reason: "gate_unavailable" };
    }
    if (!disc.ok || !disc.discovery) {
      cb.close();
      const reason = disc.ok ? "prodb_discovery_untrusted" : disc.reason;
      throw new DomainError("prodb_unavailable", prodbReasonText(reason), 502, { code: reason });
    }
    const d = disc.discovery as { authorization_endpoint: string; token_endpoint: string; revocation_endpoint: string | null; client_id: string; scope: string; resource: string; issuer: string };
    const verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(24).toString("base64url");
    // 授权请求按本程序要的范围写（第 78 批真实联调：北大法宝动态注册回的 scope 不含 openid，照它请求时换令牌被拒 not_allowed；
    // 请求 openid + 资源服务器公布的范围；北大法宝不要 offline_access，见 PRODB_SOURCES）
    const scope = PRODB_SOURCES[source].scopes.join(" ");
    const u = new URL(d.authorization_endpoint);
    for (const [k, v] of Object.entries({ response_type: "code", client_id: d.client_id, redirect_uri: cb.redirectUri, scope, state, code_challenge: challenge, code_challenge_method: "S256", resource: d.resource })) u.searchParams.set(k, v);
    const expiresAt = this.now() + CONNECT_TTL_MS;
    const endpoints: Endpoints = { token_endpoint: d.token_endpoint, revocation_endpoint: d.revocation_endpoint, resource: d.resource, issuer: d.issuer };
    const p: Pending = { source, state, verifier, redirect: cb.redirectUri, clientId: d.client_id, endpoints, scope, cb, expiresAt, done: Promise.resolve() };
    p.done = cb.wait(state, CONNECT_TTL_MS, (code) => this.finish(p, code)).then(
      () => {},
      (e: Error) => {
        if (this.pending.get(source) === p) this.pending.delete(source);
        const reason = String((e as { code?: string }).code ?? "callback_failed");
        if (reason !== "prodb_connect_cancelled") this.failures.set(source, { reason });
        slog.event("KERNEL_PRODB", { action: "connect_aborted", source, reason });
        this.d.onChange?.(source);
      },
    );
    this.pending.set(source, p);
    this.d.onChange?.(source);
    return { authorize_url: u.toString(), expires_at: iso(expiresAt) };
  }

  /** 等待本次连接结束（测试与界面轮询用）。 */
  async waitConnect(source: ProdbSource): Promise<void> {
    await this.pending.get(source)?.done;
  }

  cancel(source: ProdbSource): void {
    const p = this.pending.get(source);
    if (!p) return;
    this.pending.delete(source);
    p.cb.close();
    this.d.onChange?.(source);
  }

  private async finish(p: Pending, code: string): Promise<boolean> {
    if (this.pending.get(p.source) !== p) return false;
    this.pending.delete(p.source);
    let r: GateProdbResult;
    try {
      r = await this.d.gate({ op: "token", source: p.source, token_endpoint: p.endpoints.token_endpoint, client_id: p.clientId, code, code_verifier: p.verifier, redirect_uri: p.redirect, resource: p.endpoints.resource });
    } catch {
      r = { ok: false, reason: "gate_unavailable" };
    }
    if (!r.ok || !r.tokens) {
      const reason = r.ok ? "prodb_token_missing" : r.reason;
      this.failures.set(p.source, { reason, ...(!r.ok && r.detail ? { detail: r.detail } : {}) });
      slog.event("KERNEL_PRODB", { action: "token_failed", source: p.source, reason });
      this.d.onChange?.(p.source);
      return false;
    }
    const t = r.tokens as { access_token: string; refresh_token: string | null; expires_in: number | null; refresh_expires_in: number | null; scope: string | null };
    const at = this.now();
    // 旧连接（重新授权）先尽力撤销
    const old = this.row(p.source);
    if (old) void this.revokeRow(old).catch(() => {});
    this.d.db.run(
      `INSERT INTO prodb_connections (source, status, client_id, endpoints, scope, access_token, refresh_token, access_expires_at, refresh_expires_at, connected_at, refreshed_at, last_used_at, last_error, calls)
       VALUES (?, 'connected', ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 0)
       ON CONFLICT(source) DO UPDATE SET status = 'connected', client_id = excluded.client_id, endpoints = excluded.endpoints, scope = excluded.scope,
         access_token = excluded.access_token, refresh_token = excluded.refresh_token, access_expires_at = excluded.access_expires_at,
         refresh_expires_at = excluded.refresh_expires_at, connected_at = excluded.connected_at, refreshed_at = NULL, last_error = NULL`,
      [
        p.source,
        p.clientId,
        JSON.stringify(p.endpoints),
        t.scope ?? p.scope,
        t.access_token,
        t.refresh_token,
        t.expires_in ? iso(at + t.expires_in * 1000) : null,
        t.refresh_expires_in ? iso(at + t.refresh_expires_in * 1000) : null,
        iso(at),
      ],
    );
    this.failures.delete(p.source);
    slog.event("KERNEL_PRODB", { action: "connected", source: p.source });
    this.d.onChange?.(p.source);
    return true;
  }

  private async revokeRow(r: Row): Promise<boolean> {
    const e = JSON.parse(r.endpoints) as Endpoints;
    if (!e.revocation_endpoint) return false;
    const tok = r.refresh_token ?? r.access_token;
    const res = await this.d.gate({ op: "revoke", source: r.source, revocation_endpoint: e.revocation_endpoint, client_id: r.client_id, token: tok, token_type_hint: r.refresh_token ? "refresh_token" : "access_token" });
    return res.ok;
  }

  /** 断开：尽力在数据库一侧撤销，再删本机记录（撤销失败也删——本机不再持有任何令牌）。 */
  async disconnect(source: ProdbSource): Promise<{ revoked: boolean }> {
    this.cancel(source);
    this.failures.delete(source);
    const r = this.row(source);
    if (!r) return { revoked: false };
    let revoked = false;
    try {
      revoked = await this.revokeRow(r);
    } catch {
      revoked = false;
    }
    this.d.db.run(`DELETE FROM prodb_connections WHERE source = ?`, [source]);
    slog.event("KERNEL_PRODB", { action: "disconnected", source, revoked });
    this.d.onChange?.(source);
    return { revoked };
  }

  /** 检查连接：握手（不调计费工具）；访问令牌过期先刷新。 */
  async check(source: ProdbSource): Promise<ProdbStatus> {
    const r = this.row(source);
    if (r && r.status === "connected") {
      try {
        const tok = await this.accessToken(source);
        const ping = await this.d.gate({ op: "ping", source, access_token: tok });
        if (!ping.ok) {
          if (ping.reason === "prodb_auth_expired") await this.refresh(source, true).catch(() => {});
          else this.d.db.run(`UPDATE prodb_connections SET last_error = ? WHERE source = ?`, [ping.reason.slice(0, 60), source]);
        } else this.d.db.run(`UPDATE prodb_connections SET last_error = NULL WHERE source = ?`, [source]);
      } catch {
        /* 状态里已写明 */
      }
    }
    return this.status().find((s) => s.source === source)!;
  }

  /** 取可用的访问令牌（将到期即刷新；单飞）。 */
  private async accessToken(source: ProdbSource): Promise<string> {
    const r = this.row(source);
    if (!r) throw new DomainError("prodb_not_connected", `还没有连接${PRODB_SOURCES[source].label}：请律师在“设置 → 专业数据库”里用本所订阅账号授权`, 409);
    if (r.status === "needs_reauth") throw new DomainError("prodb_reauth_required", `${PRODB_SOURCES[source].label}的授权已失效：请律师在“设置 → 专业数据库”里重新授权`, 409);
    const exp = r.access_expires_at ? Date.parse(r.access_expires_at) : null;
    if (exp !== null && exp - REFRESH_SKEW_MS <= this.now()) return this.refresh(source, false);
    return r.access_token;
  }

  private refresh(source: ProdbSource, force: boolean): Promise<string> {
    const inflight = this.refreshing.get(source);
    if (inflight) return inflight;
    const run = (async () => {
      const r = this.row(source);
      if (!r) throw new DomainError("prodb_not_connected", `还没有连接${PRODB_SOURCES[source].label}`, 409);
      if (!force && r.access_expires_at && Date.parse(r.access_expires_at) - REFRESH_SKEW_MS > this.now()) return r.access_token;
      const e = JSON.parse(r.endpoints) as Endpoints;
      const markReauth = (why: string) => {
        this.d.db.run(`UPDATE prodb_connections SET status = 'needs_reauth', last_error = ? WHERE source = ?`, [why, source]);
        this.d.onChange?.(source);
        throw new DomainError("prodb_reauth_required", `${PRODB_SOURCES[source].label}的授权已失效：请律师在“设置 → 专业数据库”里重新授权`, 409);
      };
      if (!r.refresh_token) return markReauth("prodb_reauth_required");
      let res: GateProdbResult;
      try {
        res = await this.d.gate({ op: "refresh", source, token_endpoint: e.token_endpoint, client_id: r.client_id, refresh_token: r.refresh_token, resource: e.resource });
      } catch {
        res = { ok: false, reason: "gate_unavailable" };
      }
      if (!res.ok || !res.tokens) {
        const reason = res.ok ? "prodb_token_malformed" : res.reason;
        if (reason === "prodb_reauth_required" || reason.startsWith("prodb_token_")) return markReauth(reason);
        this.d.db.run(`UPDATE prodb_connections SET last_error = ? WHERE source = ?`, [reason.slice(0, 60), source]);
        throw new DomainError("prodb_unavailable", prodbReasonText(reason), 503, { code: reason });
      }
      const t = res.tokens as { access_token: string; refresh_token: string | null; expires_in: number | null; refresh_expires_in: number | null; scope: string | null };
      const at = this.now();
      this.d.db.run(
        `UPDATE prodb_connections SET status = 'connected', access_token = ?, refresh_token = COALESCE(?, refresh_token), access_expires_at = ?,
           refresh_expires_at = COALESCE(?, refresh_expires_at), refreshed_at = ?, last_error = NULL WHERE source = ?`,
        [t.access_token, t.refresh_token, t.expires_in ? iso(at + t.expires_in * 1000) : null, t.refresh_expires_in ? iso(at + t.refresh_expires_in * 1000) : null, iso(at), source],
      );
      return t.access_token;
    })();
    this.refreshing.set(source, run);
    return run.finally(() => this.refreshing.delete(source));
  }

  /** 查询（prodb.query 工具在律师确认后调用）：401 → 刷新后重试一次。 */
  async query(task: ProdbTask, q: ProdbQuery, toolCallId?: string): Promise<ProdbResult> {
    if (!this.allowed(q.source)) throw new DomainError("forbidden", `本所没有允许使用${PRODB_SOURCES[q.source].label}`, 403);
    let tok = await this.accessToken(q.source);
    for (let attempt = 0; attempt < 2; attempt++) {
      let r: { status: number; json: any };
      try {
        r = await this.d.query(task, { query: q, auth: tok }, toolCallId);
      } catch (e) {
        slog.event("KERNEL_PRODB", { action: "query_failed", source: q.source, ...errFields(e) });
        throw new DomainError("prodb_unavailable", "出站闸门不可用：查询没有发出", 503);
      }
      if (r.status === 200 && r.json?.result) {
        this.d.db.run(`UPDATE prodb_connections SET last_used_at = ?, calls = calls + 1, last_error = NULL WHERE source = ?`, [iso(this.now()), q.source]);
        return r.json.result as ProdbResult;
      }
      const code = String(r.json?.error?.code ?? `prodb_http_${r.status}`).slice(0, 60);
      if (code === "prodb_auth_expired" && attempt === 0) {
        tok = await this.refresh(q.source, true);
        continue;
      }
      const msg = String(r.json?.error?.message ?? "");
      if (r.status === 403) throw new DomainError("prodb_denied", msg || "闸门拒绝了这次查询", 403, { code });
      this.d.db.run(`UPDATE prodb_connections SET last_error = ? WHERE source = ?`, [code, q.source]);
      // 订阅额度用完：说清是本所在数据库一侧的额度，不是没查到（Agent 不得把它当“无结果”或依据）
      if (code === "prodb_quota_exhausted") throw new DomainError("prodb_quota_exhausted", `本所${PRODB_SOURCES[q.source].label}订阅的查询额度已用完（数据库原话：${msg.slice(0, 120) || "额度不足"}）：这次没有查到任何内容，不能当作“没有相关规定或案例”。请联系本所管理员在数据库一侧补充额度，或改用其他数据库、内置法规库`, 402, { code });
      throw new DomainError("prodb_unavailable", code === "prodb_tool_error" && msg ? `${PRODB_SOURCES[q.source].label}返回错误：${msg}` : prodbReasonText(code), 502, { code });
    }
    throw new DomainError("prodb_reauth_required", `${PRODB_SOURCES[q.source].label}的授权已失效：请律师重新授权`, 409);
  }

  close(): void {
    for (const s of [...this.pending.keys()]) this.cancel(s);
  }
}

/** 本机套接字上的闸门查询（POST /m/<事项>/prodb；响应 ≤ 2 MiB）。 */
export function socketProdbPort(o: { socket: () => Promise<string>; token: (task: ProdbTask) => string; timeoutMs?: number }): ProdbDeps["query"] {
  return async (task, body, toolCallId) => {
    const socketPath = await o.socket();
    const payload = Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const req = request(
        {
          socketPath,
          path: `/m/${encodeURIComponent(task.mid)}/prodb`,
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": payload.byteLength,
            authorization: `Bearer ${o.token(task)}`,
            host: "gate.kwl",
            ...(toolCallId && /^[A-Za-z0-9_:.-]{1,128}$/.test(toolCallId) ? { "x-kwl-tool-call": toolCallId } : {}),
          },
          timeout: o.timeoutMs ?? 90_000,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.byteLength;
            if (size > 2 * 1024 * 1024) {
              req.destroy(new Error("prodb_response_too_large"));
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
  };
}

/**
 * 律所自有订阅的专业数据库通道（第 78 批，D-378）：北大法宝、威科先行官方 MCP。
 *
 * 两类请求，目的地都只能是 @zr-legal/research-contract/prodb 的固定主机白名单（https、443、不跟随跳转、证书校验不放宽、公共根证书）：
 * - **授权**（内核经 IPC {t:"prodb"} 交来，与 cp/dist 等通道同一做法：只有内核持有 IPC）：发现（RFC 9728 受保护资源元数据 → RFC 8414 / OIDC
 *   授权服务器元数据）+ 动态注册公开客户端；授权码换令牌（PKCE）；刷新；撤销。发现文档里任何指向白名单以外主机的地址一律拒绝。
 * - **调用**（闸门服务 /m/<事项>/prodb，先过 prodb 筛查）：MCP initialize → notifications/initialized → tools/call，只发白名单工具。
 *
 * 令牌由内核按账号档案加密保存、每次随请求交来；闸门不落盘、不记录令牌与结果正文。
 */
import { createHash } from "node:crypto";
import { PRODB_SOURCES, PRODB_SOURCE_IDS, prodbCallAllowed, prodbHostAllowed, prodbQuotaExhausted, type ProdbSource } from "@zr-legal/research-contract/prodb";
import { transportFailureReason, upstreamFetch } from "./tls-policy.ts";

const MAX_RESPONSE = 4 * 1024 * 1024;
const MCP_PROTOCOL = "2025-06-18";

export type ProdbOAuthRequest =
  | { op: "discover"; source: ProdbSource; redirect_uri: string }
  | { op: "token"; source: ProdbSource; token_endpoint: string; client_id: string; code: string; code_verifier: string; redirect_uri: string; resource: string }
  | { op: "refresh"; source: ProdbSource; token_endpoint: string; client_id: string; refresh_token: string; resource: string }
  | { op: "revoke"; source: ProdbSource; revocation_endpoint: string; client_id: string; token: string; token_type_hint: "refresh_token" | "access_token" };

export interface ProdbDiscovery {
  resource: string;
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  revocation_endpoint: string | null;
  client_id: string;
  scope: string;
}

export interface ProdbTokens {
  access_token: string;
  refresh_token: string | null;
  expires_in: number | null;
  refresh_expires_in: number | null;
  scope: string | null;
}

export type ProdbOAuthResult = { ok: true; discovery?: ProdbDiscovery; tokens?: ProdbTokens; revoked?: boolean } | { ok: false; reason: string; status?: number; detail?: string };

/** 授权服务器的错误说明（error_description）：只留可打印 ASCII、至多 160 字，便于界面与支持排查（不含令牌与授权码）。 */
export function errorDetailOf(b: Record<string, unknown> | null): string | undefined {
  const d = typeof b?.error_description === "string" ? b.error_description.replace(/[^\x20-\x7e]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160) : "";
  return d || undefined;
}

export interface ProdbTransport {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

let sharedFetch: typeof fetch | null = null;
/** 官方数据库走公共根证书（不用中软私有 CA、不钉住）；证书校验不放宽、不跟随跳转。 */
function fetchOf(t?: ProdbTransport): typeof fetch {
  if (t?.fetchImpl) return t.fetchImpl;
  sharedFetch ??= upstreamFetch({ pins: [], caPem: null });
  return sharedFetch;
}

async function readCapped(r: Response): Promise<string> {
  const declared = Number(r.headers.get("content-length") ?? "0");
  if (declared > MAX_RESPONSE) {
    await r.body?.cancel().catch(() => {});
    throw Object.assign(new Error("prodb_response_too_large"), { code: "prodb_response_too_large" });
  }
  const reader = r.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE) {
      await reader.cancel().catch(() => {});
      throw Object.assign(new Error("prodb_response_too_large"), { code: "prodb_response_too_large" });
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function call(source: ProdbSource, url: string, init: RequestInit, t?: ProdbTransport): Promise<{ status: number; headers: Headers; text: string }> {
  if (!prodbHostAllowed(source, url)) throw Object.assign(new Error("prodb_host_not_allowed"), { code: "prodb_host_not_allowed" });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), t?.timeoutMs ?? 45_000);
  try {
    const r = await fetchOf(t)(url, { ...init, redirect: "error", signal: ac.signal });
    return { status: r.status, headers: r.headers, text: await readCapped(r) };
  } catch (e) {
    if ((e as { code?: string }).code?.startsWith("prodb_")) throw e;
    const why = ac.signal.aborted ? "prodb_timeout" : transportFailureReason(e, false);
    throw Object.assign(new Error(why), { code: why.startsWith("tls_") || why === "upstream_redirect_refused" ? `prodb_${why}` : why === "prodb_timeout" ? why : "prodb_unreachable" });
  } finally {
    clearTimeout(timer);
  }
}

const jsonOf = (s: string): any => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

const LOOPBACK_REDIRECT = /^http:\/\/127\.0\.0\.1:\d{2,5}\/oauth\/callback\/(pkulaw|wkinfo)$/;

function errOf(e: unknown): { ok: false; reason: string } {
  const code = (e as { code?: unknown })?.code;
  return { ok: false, reason: typeof code === "string" && /^[a-z0-9_]{1,60}$/.test(code) ? code : "prodb_unreachable" };
}

function tokensOf(b: any): ProdbTokens | null {
  if (!b || typeof b.access_token !== "string" || !b.access_token) return null;
  if (typeof b.token_type === "string" && b.token_type.toLowerCase() !== "bearer") return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : null);
  return {
    access_token: b.access_token,
    refresh_token: typeof b.refresh_token === "string" && b.refresh_token ? b.refresh_token : null,
    expires_in: num(b.expires_in),
    refresh_expires_in: num(b.refresh_expires_in),
    scope: typeof b.scope === "string" ? b.scope.slice(0, 200) : null,
  };
}

/** 授权类请求（内核经 IPC 交来）。 */
export async function relayProdbOAuth(req: ProdbOAuthRequest, t?: ProdbTransport): Promise<ProdbOAuthResult> {
  if (!req || typeof req !== "object" || !PRODB_SOURCE_IDS.includes((req as { source?: ProdbSource }).source as ProdbSource)) return { ok: false, reason: "prodb_source_invalid" };
  const source = req.source;
  const def = PRODB_SOURCES[source];
  try {
    if (req.op === "discover") {
      if (typeof req.redirect_uri !== "string" || !LOOPBACK_REDIRECT.test(req.redirect_uri) || !req.redirect_uri.endsWith(`/${source}`)) return { ok: false, reason: "prodb_redirect_invalid" };
      // ① 未带令牌访问 MCP，从 401 的 WWW-Authenticate 取受保护资源元数据地址（缺省按 RFC 9728 的固定路径）
      const probe = await call(source, def.mcpUrl, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" }, t);
      const wa = probe.headers.get("www-authenticate") ?? "";
      const mcp = new URL(def.mcpUrl);
      const rmUrl = /resource_metadata="([^"]+)"/.exec(wa)?.[1] ?? `${mcp.origin}/.well-known/oauth-protected-resource${mcp.pathname.replace(/\/$/, "")}`;
      const rm = jsonOf((await call(source, rmUrl, { method: "GET", headers: { accept: "application/json" } }, t)).text);
      const as = Array.isArray(rm?.authorization_servers) ? String(rm.authorization_servers[0] ?? "") : "";
      const resource = typeof rm?.resource === "string" ? rm.resource : "";
      if (!as || !prodbHostAllowed(source, as) || !resource || !prodbHostAllowed(source, resource)) return { ok: false, reason: "prodb_discovery_untrusted" };
      // ② 授权服务器元数据（RFC 8414，退回 OIDC）
      const base = as.replace(/\/+$/, "");
      let meta = await call(source, `${base}/.well-known/oauth-authorization-server`, { method: "GET", headers: { accept: "application/json" } }, t);
      if (meta.status !== 200) meta = await call(source, `${base}/.well-known/openid-configuration`, { method: "GET", headers: { accept: "application/json" } }, t);
      const m = jsonOf(meta.text);
      const endpoints = ["authorization_endpoint", "token_endpoint", "registration_endpoint"] as const;
      for (const k of endpoints) if (typeof m?.[k] !== "string" || !prodbHostAllowed(source, m[k])) return { ok: false, reason: "prodb_discovery_untrusted" };
      const revocation = typeof m.revocation_endpoint === "string" && prodbHostAllowed(source, m.revocation_endpoint) ? (m.revocation_endpoint as string) : null;
      if (Array.isArray(m.code_challenge_methods_supported) && !m.code_challenge_methods_supported.includes("S256")) return { ok: false, reason: "prodb_pkce_unsupported" };
      // ③ 动态注册公开客户端（每次连接注册一次；回调只认本机回环）
      const scope = def.scopes.join(" ");
      const reg = await call(
        source,
        m.registration_endpoint,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ client_name: "Kimi Work Legal", redirect_uris: [req.redirect_uri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope }),
        },
        t,
      );
      const rb = jsonOf(reg.text);
      if (reg.status >= 300 || typeof rb?.client_id !== "string") return { ok: false, reason: "prodb_register_failed", status: reg.status };
      return {
        ok: true,
        discovery: {
          resource,
          issuer: typeof m.issuer === "string" ? m.issuer : as,
          authorization_endpoint: m.authorization_endpoint,
          token_endpoint: m.token_endpoint,
          revocation_endpoint: revocation,
          client_id: rb.client_id,
          scope: typeof rb.scope === "string" && rb.scope ? rb.scope : scope,
        },
      };
    }
    if (req.op === "token" || req.op === "refresh") {
      if (!prodbHostAllowed(source, req.token_endpoint) || !prodbHostAllowed(source, req.resource)) return { ok: false, reason: "prodb_host_not_allowed" };
      const form =
        req.op === "token"
          ? { grant_type: "authorization_code", code: String(req.code), redirect_uri: String(req.redirect_uri), client_id: String(req.client_id), code_verifier: String(req.code_verifier), resource: req.resource }
          : { grant_type: "refresh_token", refresh_token: String(req.refresh_token), client_id: String(req.client_id), resource: req.resource };
      if (req.op === "token" && !LOOPBACK_REDIRECT.test(form.redirect_uri!)) return { ok: false, reason: "prodb_redirect_invalid" };
      const r = await call(source, req.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(form as Record<string, string>).toString() }, t);
      const b = jsonOf(r.text);
      if (r.status !== 200) {
        const err = typeof b?.error === "string" && /^[a-z_]{1,40}$/.test(b.error) ? b.error : `http_${r.status}`;
        const detail = errorDetailOf(b);
        return { ok: false, reason: req.op === "refresh" && err === "invalid_grant" ? "prodb_reauth_required" : `prodb_token_${err}`, status: r.status, ...(detail ? { detail } : {}) };
      }
      const tok = tokensOf(b);
      if (!tok) return { ok: false, reason: "prodb_token_malformed" };
      return { ok: true, tokens: tok };
    }
    if (req.op === "revoke") {
      if (!prodbHostAllowed(source, req.revocation_endpoint)) return { ok: false, reason: "prodb_host_not_allowed" };
      const r = await call(
        source,
        req.revocation_endpoint,
        { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: String(req.token), token_type_hint: req.token_type_hint === "access_token" ? "access_token" : "refresh_token", client_id: String(req.client_id) }).toString() },
        t,
      );
      return r.status === 200 || r.status === 204 ? { ok: true, revoked: true } : { ok: false, reason: `prodb_revoke_http_${r.status}`, status: r.status };
    }
    return { ok: false, reason: "prodb_op_invalid" };
  } catch (e) {
    return errOf(e);
  }
}

/** Streamable HTTP 响应：JSON 或 SSE（取最后一条 data）。 */
function rpcBody(text: string): any {
  if (text.includes("data:")) {
    const data = text
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter(Boolean)
      .pop();
    return data ? jsonOf(data) : null;
  }
  return jsonOf(text);
}

/** MCP 会话缓存（同一数据源、同一令牌 10 分钟内复用；令牌只以摘要作键）。 */
const sessions = new Map<string, { sid: string | null; at: number }>();
const SESSION_TTL = 10 * 60_000;

export type ProdbCallResult = { ok: true; status: number; result: unknown } | { ok: false; reason: string; status?: number; message?: string };

/** 调一个工具（闸门服务在筛查通过后调用）。auth 失效回 prodb_auth_expired，由内核刷新后重试一次。 */
export async function callProdbTool(source: ProdbSource, accessToken: string, tool: string, args: Record<string, unknown>, t?: ProdbTransport): Promise<ProdbCallResult> {
  if (!prodbCallAllowed(source, tool, args)) return { ok: false, reason: "prodb_tool_not_allowed" };
  if (typeof accessToken !== "string" || accessToken.length < 8 || accessToken.length > 8192 || /\s/.test(accessToken)) return { ok: false, reason: "prodb_auth_missing" };
  const url = PRODB_SOURCES[source].mcpUrl;
  const key = `${source}:${createHash("sha256").update(accessToken).digest("hex").slice(0, 32)}`;
  const H = { authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": MCP_PROTOCOL };
  try {
    const open = async (): Promise<string | null | ProdbCallResult> => {
      const init = await call(source, url, { method: "POST", headers: H, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: "kimi-work-legal", version: "1" } } }) }, t);
      if (init.status === 401 || init.status === 403) return { ok: false, reason: "prodb_auth_expired", status: init.status };
      if (init.status !== 200) return { ok: false, reason: `prodb_http_${init.status}`, status: init.status };
      const sid = init.headers.get("mcp-session-id");
      await call(source, url, { method: "POST", headers: { ...H, ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }, t);
      sessions.set(key, { sid, at: Date.now() });
      return sid;
    };
    let cached = sessions.get(key);
    if (!cached || Date.now() - cached.at > SESSION_TTL) {
      const o = await open();
      if (o && typeof o === "object") return o;
      cached = sessions.get(key)!;
    }
    const doCall = () => call(source, url, { method: "POST", headers: { ...H, ...(cached!.sid ? { "mcp-session-id": cached!.sid } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } }) }, { ...t, timeoutMs: t?.timeoutMs ?? 60_000 });
    let r = await doCall();
    // 会话过期（服务端重启或超时）：重开一次
    if (r.status === 404 || r.status === 400) {
      sessions.delete(key);
      const o = await open();
      if (o && typeof o === "object") return o;
      cached = sessions.get(key)!;
      r = await doCall();
    }
    if (r.status === 401 || r.status === 403) {
      sessions.delete(key);
      return { ok: false, reason: "prodb_auth_expired", status: r.status };
    }
    if (r.status !== 200) return { ok: false, reason: `prodb_http_${r.status}`, status: r.status };
    const b = rpcBody(r.text);
    if (b?.error) {
      const msg = typeof b.error.message === "string" ? b.error.message.slice(0, 300) : "";
      return { ok: false, reason: "prodb_tool_error", status: 200, message: msg };
    }
    // 订阅额度用完（HTTP 200 而正文是额度提示）：按失败回，不当检索结果
    const quota = prodbQuotaExhausted(b?.result);
    if (quota !== null) return { ok: false, reason: "prodb_quota_exhausted", status: 200, message: quota };
    return { ok: true, status: 200, result: b?.result ?? null };
  } catch (e) {
    return errOf(e);
  }
}

/** 连接检查：只握手（不调任何计费工具）。 */
export async function pingProdb(source: ProdbSource, accessToken: string, t?: ProdbTransport): Promise<{ ok: boolean; reason?: string; server?: string }> {
  try {
    const init = await call(
      source,
      PRODB_SOURCES[source].mcpUrl,
      { method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: "kimi-work-legal", version: "1" } } }) },
      { ...t, timeoutMs: t?.timeoutMs ?? 20_000 },
    );
    if (init.status === 401 || init.status === 403) return { ok: false, reason: "prodb_auth_expired" };
    if (init.status !== 200) return { ok: false, reason: `prodb_http_${init.status}` };
    const b = rpcBody(init.text);
    const name = b?.result?.serverInfo?.name;
    return { ok: true, ...(typeof name === "string" ? { server: name.slice(0, 60) } : {}) };
  } catch (e) {
    return errOf(e);
  }
}

export function _resetProdbSessions(): void {
  sessions.clear();
}

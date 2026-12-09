/**
 * 专业数据库授权页（第 78 批，D-378）：主进程唯一一处用系统浏览器打开外部网址的地方。
 *
 * 律师用本所订阅账号连接北大法宝、威科先行时，OAuth 2.1 要求在系统浏览器里登录（RFC 8252：本机应用不得内嵌登录页，
 * 账号口令只在数据库自己的页面上输入，本程序看不到）。为不把“打开任意网址”的能力交给渲染进程，这里只放行**授权请求本身**：
 * - https、标准端口、不带用户名口令；主机与路径是两家授权服务器的固定授权端点；
 * - 必须是授权码 + PKCE（response_type=code、code_challenge_method=S256、带 code_challenge 与 state）；
 * - 回调必须是本机回环 http://127.0.0.1:<端口>/oauth/callback/<数据源>，且数据源与授权服务器对得上。
 * 其余一律拒绝（不打开）。授权地址由内核经闸门发现得到（闸门已核对主机白名单），这里再独立核一遍。
 */
"use strict";

/** 数据源 → 授权端点（主机 + 路径）。 */
const AUTH_ENDPOINTS = Object.freeze({
  pkulaw: { host: "cas.pkulaw.com", path: "/auth/realms/fabao/protocol/openid-connect/auth" },
  wkinfo: { host: "mcp.wkinfo.com.cn", path: "/connect/authorize" },
});

const REDIRECT_RE = /^http:\/\/127\.0\.0\.1:(\d{2,5})\/oauth\/callback\/(pkulaw|wkinfo)$/;

/** 是否为允许打开的授权请求；返回数据源或 null。纯函数。 */
function authUrlSource(raw) {
  if (typeof raw !== "string" || raw.length > 4096) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port !== "" && u.port !== "443") || u.hash) return null;
  const source = Object.keys(AUTH_ENDPOINTS).find((k) => AUTH_ENDPOINTS[k].host === u.hostname && AUTH_ENDPOINTS[k].path === u.pathname);
  if (!source) return null;
  const q = u.searchParams;
  if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256") return null;
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(q.get("code_challenge") ?? "") || !/^[A-Za-z0-9_-]{16,128}$/.test(q.get("state") ?? "")) return null;
  if (!q.get("client_id")) return null;
  const m = REDIRECT_RE.exec(q.get("redirect_uri") ?? "");
  if (!m || m[2] !== source || Number(m[1]) < 1024 || Number(m[1]) > 65535) return null;
  return source;
}

/** 打开授权页（系统浏览器）。不合格的地址不打开。 */
async function openAuthUrl(raw, shell) {
  const source = authUrlSource(raw);
  if (!source) return { ok: false, reason: "auth_url_not_allowed" };
  await shell.openExternal(raw, { activate: true });
  return { ok: true, source };
}

module.exports = { authUrlSource, openAuthUrl, AUTH_ENDPOINTS };

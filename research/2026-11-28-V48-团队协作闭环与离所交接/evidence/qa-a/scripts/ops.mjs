// 本机栈系统管理员调用 ops 接口（与控制台同一条路）。用法：node ops.mjs METHOD PATH [JSON]
import { readFileSync } from "node:fs";
const S = "/private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/";
const login = readFileSync(S + "stack/console-login.txt", "utf8");
const email = /([\w.+-]+@[\w.-]+)/.exec(login)[1];
const pw = /密码[：:]\s*(\S+)/.exec(login)?.[1] ?? /password[：:=]\s*(\S+)/i.exec(login)?.[1];
const base = "http://127.0.0.1:18751";
async function http(method, path, body, token) {
  const r = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(`${method} ${path} → ${r.status} ${JSON.stringify(j?.error ?? j)}`), { code: j?.error?.code });
  return j;
}
const tok = (await http("POST", "/v1/auth/login", { email, password: pw, client: { platform: "web", version: "dev" } })).session_token;
const [m, p, b] = process.argv.slice(2);
const body = b ? JSON.parse(b) : undefined;
let out;
try { out = await http(m, p, body, tok); } catch (e) { if (e.code !== "reauth_required") throw e; await http("POST", "/v1/auth/reauth", { password: pw }, tok); out = await http(m, p, body, tok); }
console.log(JSON.stringify(out));

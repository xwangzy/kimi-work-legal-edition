// SR 实测（本机栈 18791，注册只收邀请码）：离所工作室试用循环。node stack-studio-loop.mjs
import { sign } from "node:crypto";
import { execFileSync } from "node:child_process";
const P = "/Users/wangzeyu/Documents/Coding/Kimi Work Legal/.claude/worktrees/kimi-legal-b72/platform";
const { generateFirmRoot } = await import(`${P}/packages/keys/src/index.ts`);
const { enrollProofBytes, firmBundleBytes } = await import(`${P}/packages/firm-trust/src/index.ts`);
const base = "http://127.0.0.1:18791";
const here = new URL(".", import.meta.url).pathname;
const ops = (m, p, b) => JSON.parse(execFileSync("node", [`${here}ops.mjs`, m, p, ...(b ? [JSON.stringify(b)] : [])], { encoding: "utf8" }));
const req = async (method, path, body, session) => {
  const r = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(session ? { "x-kwl-session": session } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const must = (r, what) => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
const W = { version: "0.13.0", platform: "darwin" };
const PW = "Lawyer2026secure";
const sfx = Date.now().toString().slice(-5);
async function founder(onb) {
  const root = generateFirmRoot(), recovery = generateFirmRoot(), ts = Date.now(), tid = onb.claim.tid;
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  return must(await req("POST", "/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle }), "enroll");
}
const batch = ops("POST", "/v1/ops/registration/invite-batches", { name: `sr-${sfx}`, count: 2 });
const codes = batch.codes.map((c) => c.code);
async function reg(email, name, phone, code) {
  const sc = must(await req("POST", "/v1/auth/sms/send", { phone, purpose: "register" }), "sms");
  return must(await req("POST", "/v1/auth/register", { email, password: PW, name, phone, sms_code: sc.debug_code, code, client: W }), "register");
}
const xr = await reg(`x${sfx}@example.cn`, "张律师", `1390009${sfx.slice(0, 4)}`, codes[0]);
const yr = await reg(`y${sfx}@example.cn`, "李律师", `1390008${sfx.slice(0, 4)}`, codes[1]);
await founder(xr.onboarding);
let xs = xr.session_token; const ys = yr.session_token;
const seen = [xr.account.tid];
for (let i = 0; i < 2; i++) {
  const up = must(await req("POST", "/v1/workspace/upgrade", { name: `张律师事务所${sfx}${i}` }, xs), "upgrade");
  xs = up.session_token ?? xs;
  const inv = must(await req("POST", "/v1/team/invites", { name: "李律师", role: "admin" }, xs), "invite");
  must(await req("POST", "/v1/teams/join", { code: inv.code, client: W }, ys), "join");
  const lv = must(await req("POST", "/v1/teams/leave", { client: W }, xs), "leave");
  seen.push(lv.account.tid);
  const li = must(await req("POST", "/v1/auth/login", { email: `x${sfx}@example.cn`, password: PW, client: W }), "login");
  xs = li.session_token;
  if (li.onboarding?.claim) await founder(li.onboarding);
}
const tenants = ops("GET", "/v1/ops/customers").customers.filter((c) => seen.includes(c.tid)).map((c) => ({ tid: c.tid, kind: c.kind, plan: c.plan, status: c.status, until: c.subscription_until, created_via: c.created_via }));
console.log(JSON.stringify({ registration: "code", platform_invites_used: 2, x_tenants: seen.length, tenants }, null, 1));

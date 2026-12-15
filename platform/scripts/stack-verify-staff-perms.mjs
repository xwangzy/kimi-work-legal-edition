#!/usr/bin/env node
/**
 * 第 75 批（A2）本机真实栈核验：平台人员权限（系统管理员 = 全部平台权限；其他角色不放大；平台人员进不了律师端）。
 *
 *   node scripts/stack-verify-staff-perms.mjs --data <目录> [--label before|after]
 *
 * - 经生产入口 scripts/cloud-serve.mjs 起两个独立进程：签名服务（cp-signer）与控制面（control-plane，http 仅回环测试形态），
 *   数据落在 <目录>（同一目录再跑即沿用原有状态：用来验证“升级前建的系统管理员账号升级后直接生效、不需迁移”）。
 * - 首个系统管理员由 console.bootstrap_admin 引导（只有 sysadmin 一个角色），读设置码文件设密码；只读、财务两名人员由系统管理员经
 *   人员接口建。账号与密码都是本脚本里的**测试夹具**，只用于本机回环栈，不对应任何真实账号。
 * - 逐一调用系统管理员此前被拒的运营接口、只读 / 财务角色的越权探测、平台人员调律师端接口、律师账号调运营接口；
 *   输出每个请求的方法、路径、状态码与错误码摘要，以及内部访问审计（ops/access.jsonl）与律所可见流水（audit.jsonl）中的相应记录。
 * 只连 127.0.0.1，不连任何线上服务。
 */
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const DATA = arg("--data");
const LABEL = arg("--label", "run");
if (!DATA) throw new Error("用法：--data <目录> [--label before|after]");
mkdirSync(DATA, { recursive: true });
const script = fileURLToPath(new URL("./cloud-serve.mjs", import.meta.url));

// ─── 测试夹具（只用于本机回环栈） ───
const ADMIN = { email: "admin@b75-stack.example", name: "系统管理员（本机验证）", password: "Probe-Quartz-2026ax" };
const VIEWER = { email: "viewer@b75-stack.example", name: "只读（本机验证）", roles: ["viewer"], password: "Probe-Lumen-2026bx" };
const FINANCE = { email: "finance@b75-stack.example", name: "财务（本机验证）", roles: ["finance"], password: "Probe-Cedar-2026cx" };
const MEMBER_PW = "Probe-Maple-2026dx";

const file = (name, make) => {
  const p = join(DATA, name);
  if (!existsSync(p)) writeFileSync(p, make(), { mode: 0o600 });
  return p;
};
const pem = (k) => String(k.export({ format: "pem", type: "pkcs8" }));
const spkiPem = (k) => String(k.export({ format: "pem", type: "spki" }));
if (!existsSync(join(DATA, "env.pem"))) {
  const env1 = generateKeyPairSync("ed25519");
  const seat1 = generateKeyPairSync("ed25519");
  file("env.pem", () => pem(env1.privateKey));
  file("seat.pem", () => pem(seat1.privateKey));
  file("cp-keys.json", () => JSON.stringify({ "cp-test-t1": spkiPem(env1.publicKey) }));
  file("seat-keys.json", () => JSON.stringify({ "seat-test-t1": spkiPem(seat1.publicKey) }));
}
const hex32 = () => randomBytes(32).toString("hex");
const secret = file("ss", hex32);
const stateKey = file("state.key", hex32);
const pepper = file("pepper.key", hex32);

const kids = [];
const start = (name, cfg) => {
  const cfgPath = join(DATA, `${name}.config.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg), { mode: 0o600 });
  const proc = spawn(process.execPath, [script, "--config", cfgPath], { stdio: ["ignore", "pipe", "pipe"] });
  kids.push(proc);
  return new Promise((ok, no) => {
    let out = "";
    proc.stdout.on("data", (d) => {
      out += d;
      const m = /已就绪（http 仅测试 [^:]+:(\d+)/.exec(out);
      if (m) ok({ port: Number(m[1]), out: () => out });
    });
    proc.stderr.on("data", (d) => (out += d));
    proc.on("exit", (c) => no(new Error(`${name} 退出 ${c}：${out}`)));
  });
};
const stopAll = () => Promise.all(kids.map((k) => new Promise((r) => (k.exitCode !== null ? r() : (k.once("exit", () => r()), k.kill("SIGTERM"))))));

const signer = await start("signer", {
  role: "cp-signer",
  environment: "test",
  init_ledger: true,
  listen: { host: "127.0.0.1", port: 0 },
  insecure_loopback_for_test: true,
  data_dir: join(DATA, "signer"),
  keys: { envelope: { kid: "cp-test-t1", private_key_file: join(DATA, "env.pem") }, seat: { kid: "seat-test-t1", private_key_file: join(DATA, "seat.pem") } },
});
const cp = await start("control-plane", {
  role: "control-plane",
  listen: { host: "127.0.0.1", port: 0 },
  insecure_loopback_for_test: true,
  service_secret_file: secret,
  data_dir: join(DATA, "cp"),
  signer: { url: `http://127.0.0.1:${signer.port}` },
  state_key_file: stateKey,
  code_pepper_file: pepper,
  console: { bootstrap_admin: { email: ADMIN.email, name: ADMIN.name } },
});
const BASE = `http://127.0.0.1:${cp.port}`;
const CP_DIR = join(DATA, "cp", "control-plane");

const log = [];
const RUN_AT = new Date().toISOString();
const call = async (who, method, path, body, token) => {
  const r = await fetch(`${BASE}${path}`, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const row = { who, method, path, status: r.status, code: json?.error?.code ?? null, need: json?.error?.need ?? null };
  log.push(row);
  return { status: r.status, json };
};
const login = async (who, email, password) => {
  const r = await call(who, "POST", "/v1/auth/login", { email, password, client: { platform: "web" } });
  if (r.status !== 200) throw new Error(`${who} 登录失败 ${r.status} ${JSON.stringify(r.json)}`);
  if (r.json.session?.restricted) throw new Error(`${who} 要两步验证：本脚本只对缺省（演练口径）的本机栈跑，请不要带 KWL_STACK_MFA=on 启动`);
  return r.json.session_token;
};
const reauth = (who, token, password) => call(who, "POST", "/v1/auth/reauth", { password }, token);

try {
  // ─── 首个系统管理员（引导：只有 sysadmin 一个角色） ───
  const bootFile = join(CP_DIR, "bootstrap-admin.txt");
  if (existsSync(bootFile)) {
    const code = /setup_code: (\S+)/.exec(readFileSync(bootFile, "utf8"))?.[1];
    const r = await call("admin", "POST", "/v1/auth/password-reset/confirm", { email: ADMIN.email, code, password: ADMIN.password });
    if (r.status !== 200) throw new Error(`设置系统管理员密码失败 ${r.status} ${JSON.stringify(r.json)}`);
  }
  const S = await login("admin", ADMIN.email, ADMIN.password);
  const me = (await call("admin", "GET", "/v1/auth/me", undefined, S)).json.account;
  // ─── 只读、财务（系统管理员经人员接口建；已存在就跳过） ───
  await reauth("admin", S, ADMIN.password);
  for (const p of [VIEWER, FINANCE]) {
    const c = await call("admin", "POST", "/v1/ops/staff", { email: p.email, name: p.name, roles: p.roles }, S);
    if (c.status === 200) await call("admin", "POST", "/v1/auth/password-reset/confirm", { email: p.email, code: c.json.setup_code, password: p.password });
  }
  const V = await login("viewer", VIEWER.email, VIEWER.password);
  const F = await login("finance", FINANCE.email, FINANCE.password);
  const meV = (await call("viewer", "GET", "/v1/auth/me", undefined, V)).json.account;
  const meF = (await call("finance", "GET", "/v1/auth/me", undefined, F)).json.account;

  // ─── 系统管理员：此前被拒的运营接口（新会话，先不复核，看职责分离兜底；再复核后逐一调用） ───
  const S2 = await login("admin", ADMIN.email, ADMIN.password);
  const tag = Date.now().toString(36);
  const tid = `ten_b75p${tag}`;
  const noReauth = await call("admin(未复核)", "POST", "/v1/ops/tenants", { tid, edition: "team", seats: 3, name: "权限验证律所" }, S2);
  await reauth("admin", S2, ADMIN.password);
  const created = await call("admin", "POST", "/v1/ops/tenants", { tid, edition: "team", seats: 3, name: "权限验证律所" }, S2);
  const code = await call("admin", "POST", `/v1/ops/tenants/${tid}/activation-codes`, {}, S2);
  const acc = await call("admin", "POST", "/v1/ops/accounts", { tid, email: `founder-${tag}@b75-stack.example`, name: "创始管理员", role: "admin" }, S2);
  const aid = acc.json?.account?.aid ?? "acc_AAAAAAAAAAAAAAAA";
  // 律师账号（刚代建的创始管理员，先用设置码设密码）登录网页后调运营接口：应一律 staff_required
  let memberChecked = false;
  if (acc.json?.setup_code) {
    const fe = `founder-${tag}@b75-stack.example`;
    const set = await call("member", "POST", "/v1/auth/password-reset/confirm", { email: fe, code: acc.json.setup_code, password: MEMBER_PW });
    if (set.status === 200) {
      const ml = await call("member", "POST", "/v1/auth/login", { email: fe, password: MEMBER_PW, client: { platform: "web" } });
      if (ml.status === 200) {
        memberChecked = true;
        await call("member", "GET", "/v1/ops/tenants", undefined, ml.json.session_token);
        await call("member", "POST", "/v1/ops/tenants", { tid: `ten_b75m${tag}`, edition: "team", seats: 1 }, ml.json.session_token);
      }
    }
  }

  await call("admin", "POST", `/v1/ops/tenants/${tid}/renew`, { days: 30 }, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/plan`, { seats: 4 }, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/accounts-required`, { required: true }, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/boost`, { pct: 10 }, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/cap`, { cap_pct: 80 }, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/cap/clear`, {}, S2);
  await call("admin", "POST", `/v1/ops/accounts/${aid}/limits`, { device_limit: 2 }, S2);
  await call("admin", "POST", `/v1/ops/accounts/${aid}/reset-code`, {}, S2);
  await call("admin", "POST", `/v1/ops/accounts/${aid}/sessions/revoke`, {}, S2);
  await call("admin", "POST", `/v1/ops/accounts/${aid}/disable`, { reason: "权限验证" }, S2);
  await call("admin", "POST", `/v1/ops/accounts/${aid}/enable`, {}, S2);
  await call("admin", "POST", `/v1/ops/accounts/${aid}/devices/dev_b75none/signout`, {}, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/devices/dev_b75none/revoke`, {}, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/seats/${aid}/assign`, {}, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/seats/sea_b75none/revoke`, {}, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/invites`, { name: "受邀律师", role: "lawyer" }, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/members/${aid}/role`, { role: "partner" }, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/upgrade-team`, {}, S2);
  if (code.json?.activation_id) await call("admin", "POST", `/v1/ops/tenants/${tid}/activation-codes/${code.json.activation_id}/revoke`, {}, S2);
  else await call("admin", "POST", `/v1/ops/tenants/${tid}/activation-codes/act_AAAAAAAAAAAAAAAA/revoke`, {}, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/activation-reset`, {}, S2);
  await call("admin", "POST", `/v1/ops/tenants/${tid}/terminate`, {}, S2);

  // ─── 只读、财务：不放大 ───
  for (const [who, tok] of [["viewer", V], ["finance", F]]) {
    await call(who, "POST", "/v1/ops/tenants", { tid: `ten_b75x${tag}`, edition: "team", seats: 1 }, tok);
    await call(who, "POST", `/v1/ops/tenants/${tid}/boost`, { pct: 10 }, tok);
    await call(who, "POST", `/v1/ops/tenants/${tid}/activation-codes`, {}, tok);
    await call(who, "POST", `/v1/ops/accounts/${aid}/disable`, { reason: "x" }, tok);
    await call(who, "GET", "/v1/ops/staff", undefined, tok);
    await call(who, "GET", "/v1/ops/tenants", undefined, tok);
  }
  await call("finance", "GET", "/v1/ops/billing", undefined, F);
  await call("viewer", "GET", "/v1/ops/system", undefined, V);

  // ─── 律所私有接口：平台人员进不去；律师账号进不了运营接口 ───
  for (const p of ["/v1/firm/members", "/v1/firm/overview", "/v1/me/usage"]) await call("admin", "GET", p, undefined, S2);
  await call("admin", "GET", "/v1/drafts", undefined, S2);
  await call("admin", "PUT", "/v1/anon-matters/m1", { anon: "m1" }, S2);
  // ─── 审计证据 ───
  const lines = (p) => (existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const access = lines(join(CP_DIR, "ops", "access.jsonl")).filter((r) => r.operator === me.aid && r.at >= RUN_AT && (r.tid === tid || String(r.result).startsWith("rejected")));
  const firmAudit = lines(join(CP_DIR, "audit.jsonl")).filter((r) => r.tid === tid && r.actor?.kind === "ops");
  const out = {
    label: LABEL,
    base: BASE,
    roles: { admin: { roles: me.roles, perms: me.perms.length }, viewer: { roles: meV.roles, perms: meV.perms }, finance: { roles: meF.roles, perms: meF.perms } },
    no_reauth_create: { status: noReauth.status, code: noReauth.json?.error?.code ?? null },
    created: created.status,
    member_checked: memberChecked,
    member_auth: log.filter((r) => r.who === "member" && /^\/v1\/auth\//.test(r.path)).map((r) => [r.path, r.status, r.code]),
    calls: log.filter((r) => !/^\/v1\/auth\//.test(r.path)),
    ops_access: access.map((r) => [r.action, r.result, r.sod ?? null]),
    firm_audit: firmAudit.map((r) => [r.action, r.actor?.id === me.aid ? "admin" : r.actor?.id, r.result]),
  };
  console.log(JSON.stringify(out, null, 1));
} finally {
  await stopAll();
}

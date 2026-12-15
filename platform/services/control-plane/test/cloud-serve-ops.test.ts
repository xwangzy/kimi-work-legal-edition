/**
 * v9.3 A-10 运营按人鉴权，经生产入口（scripts/cloud-serve.mjs）与最小运营命令行（scripts/ops-cli.mjs）端到端：
 * 安全管理员生成名册签名密钥、运营人员各自生成密钥 → 名册登记（只收公钥、核对指纹）→ 运营用自己的私钥开通租户、发开通码 →
 * 律所可见的流水记到运营编号；吊销即时生效、回滚旧名册运营接口 503（重启后仍不认，但业务照常启动）；
 * 共享运营口令配置、名册签名公钥表里放私钥一律拒绝启动；通知服务经入口挂运营守卫。
 * D-218（取消 IP 白名单准入与平台人员两步验证）：带 ops.allow_cidrs / console.staff_mfa 的老配置照常启动、只提示“已废弃、已忽略”；
 * 入口不再按来源地址拦——来源不在老网段里也能到达控制面运营接口；控制面没配 ops 段时 /v1/ops/* 照样交给服务；支持、中继、通知没配 ops 段时运营路径仍 404（功能没开）。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../scripts/cloud-serve.mjs", import.meta.url));
const cliScript = fileURLToPath(new URL("../../../scripts/ops-cli.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "kwl-cloud-ops-"));
const kids: ChildProcess[] = [];
after(() => {
  for (const k of kids) k.kill("SIGTERM");
});

const write = (name: string, content: string) => {
  const p = join(dir, name);
  writeFileSync(p, content, { mode: 0o600 });
  return p;
};
const cfgFile = (cfg: unknown) => write(`c-${Math.random().toString(36).slice(2)}.json`, JSON.stringify(cfg));
const runOnce = (cfg: unknown) => spawnSync(process.execPath, [script, "--config", cfgFile(cfg)], { encoding: "utf8", timeout: 30_000 });
const PASS = "e2e-passphrase-for-op1";
const cli = (...args: string[]) => {
  const r = spawnSync(process.execPath, [cliScript, ...args], { encoding: "utf8", timeout: 40_000, env: { ...process.env, KWL_E2E_PASS: PASS } });
  let json: any = null;
  try {
    json = JSON.parse(r.stdout.trim().startsWith("{\n") ? r.stdout : (r.stdout.trim().split("\n").at(-1) ?? ""));
  } catch {
    json = null;
  }
  return { status: r.status, json, stderr: r.stderr };
};
function start(cfg: unknown): Promise<{ port: number; proc: ChildProcess; out: () => string }> {
  const proc = spawn(process.execPath, [script, "--config", cfgFile(cfg)], { stdio: ["ignore", "pipe", "pipe"] });
  kids.push(proc);
  return new Promise((ok, no) => {
    let out = "";
    proc.stdout!.on("data", (d) => {
      out += d;
      const m = /已就绪（http 仅测试 [^:]+:(\d+)/.exec(out);
      if (m) ok({ port: Number(m[1]), proc, out: () => out });
    });
    proc.stderr!.on("data", (d) => (out += d));
    proc.on("exit", (c) => no(new Error(`退出 ${c}：${out}`)));
  });
}
const stop = (p: ChildProcess) => new Promise<void>((r) => (p.exitCode !== null ? r() : (p.once("exit", () => r()), p.kill("SIGTERM"))));
/** 原样发出（不经 fetch 的规范化）：路径可以是点段或绝对形式。 */
const rawGet = (port: number, path: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: string }>((ok, no) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      res.on("end", () => ok({ status: res.statusCode ?? 0, body: b }));
    });
    req.on("error", no);
    req.end();
  });
const once = (name: string) => (existsSync(join(dir, name)) ? join(dir, name) : write(name, randomBytes(32).toString("hex")));
const lines = (p: string) => (existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

test("运营鉴权端到端：命令行名册与私钥（support / relay / notify）按人核验、吊销即时、回滚 503；控制面改为控制台账号（引导首个系统管理员、角色、流水记人员编号）；配置不对拒绝启动", { timeout: 180_000 }, async () => {
  // ─── 安全管理员与三位运营人员各自生成密钥 ───
  const keysFile = join(dir, "pub", "ops-roster-keys.json");
  const sec = cli("roster-keygen", "--kid", "sec-1", "--out", join(dir, "sec"), "--keys-file", keysFile);
  assert.equal(sec.status, 0, sec.stderr);
  assert.match(sec.json.fingerprint, /^[A-Za-z0-9_-]{16}$/);
  assert.equal(readFileSync(sec.json.private_key, "utf8").includes("PRIVATE KEY"), true);
  assert.equal(readFileSync(keysFile, "utf8").includes("PRIVATE"), false, "公钥表与离线私钥分开放");
  assert.equal(cli("keygen", "--id", "op_zhangsan", "--kid", "k1", "--out", join(dir, "x")).status, 2, "运营编号须为 op_ 加数字工号");
  const fp: Record<string, string> = {};
  for (const id of ["op_0001", "op_0002", "op_0003"]) {
    const r = cli("keygen", "--id", id, "--kid", "k1", "--out", join(dir, id), ...(id === "op_0001" ? ["--passphrase-env", "KWL_E2E_PASS"] : []));
    assert.equal(r.status, 0, r.stderr);
    fp[id] = r.json.fingerprint;
  }
  assert.match(readFileSync(join(dir, "op_0001", "op_0001.k1.key.pem"), "utf8"), /ENCRYPTED PRIVATE KEY/, "带口令的私钥加密落盘");
  assert.equal(cli("keygen", "--id", "op_0001", "--kid", "k1", "--out", join(dir, "op_0001")).status, 2, "不覆盖已有私钥");
  const roster = join(dir, "ops-roster.json");
  const signArgs = ["--sign-key", join(dir, "sec", "sec-1.key.pem"), "--sign-kid", "sec-1"];
  assert.equal(cli("roster", "add", "--roster", roster, "--id", "op_0001", "--perms", "tenant.read", "--pub", join(dir, "op_0001", "op_0001.k1.pub.pem"), "--fingerprint", fp.op_0001!, ...signArgs, "--out", roster).status, 2, "没有名册时不能 add（须先 init）");
  assert.equal(cli("roster", "init", "--deployment", "e2e", ...signArgs, "--out", roster).status, 0);
  assert.equal(cli("roster", "init", "--deployment", "e2e", ...signArgs, "--out", roster).status, 2, "init 不覆盖已有名册");
  const add = (id: string, perms: string, extra: string[] = []) => cli("roster", "add", "--roster", roster, "--id", id, "--perms", perms, "--pub", join(dir, id, `${id}.k1.pub.pem`), "--fingerprint", fp[id]!, ...signArgs, "--out", roster, ...extra);
  // 只收公钥、指纹须一致（复核 RA10A-01 / RA10B-01）
  const leaked = cli("roster", "add", "--roster", roster, "--id", "op_0002", "--perms", "tenant.read", "--pub", join(dir, "op_0002", "op_0002.k1.key.pem"), "--kid", "k1", "--fingerprint", fp.op_0002!, ...signArgs, "--out", roster);
  assert.equal(leaked.status, 2);
  assert.match(leaked.stderr, /不是公钥/);
  assert.equal(readFileSync(roster, "utf8").includes("PRIVATE"), false);
  assert.match(add("op_0002", "tenant.read", []).stderr, /^$/);
  assert.equal(cli("roster", "add", "--roster", roster, "--id", "op_0003", "--perms", "activation.issue", "--pub", join(dir, "op_0003", "op_0003.k1.pub.pem"), "--fingerprint", "AAAAAAAAAAAAAAAA", ...signArgs, "--out", roster).status, 2, "指纹不符");
  assert.equal(add("op_0003", "activation.issue,tenant.purge").status, 0);
  assert.equal(add("op_0001", "tenant.read,tenant.manage,activation.issue").status, 2, "开通与发码不能是同一人（职责冲突）");
  assert.equal(add("op_0001", "tenant.read,tenant.manage").status, 0);
  // --out 指向别的已有文件：不覆盖
  writeFileSync(join(dir, "other.json"), "{}");
  assert.equal(cli("roster", "renew", "--roster", roster, ...signArgs, "--out", join(dir, "other.json")).status, 2);
  const shown = cli("roster", "show", "--roster", roster, "--keys", keysFile);
  assert.equal(shown.status, 0, shown.stderr);
  assert.deepEqual([shown.json.deployment, shown.json.version], ["e2e", 4]);
  assert.deepEqual(shown.json.operators.map((o: any) => [o.id, o.status, o.keys[0].fingerprint]), [["op_0002", "active", fp.op_0002], ["op_0003", "active", fp.op_0003], ["op_0001", "active", fp.op_0001]]);
  // 用别的名册签名密钥改名册：命令行拒绝在来历不明的名册上修改
  const other = cli("roster-keygen", "--kid", "sec-x", "--out", join(dir, "secx"), "--keys-file", join(dir, "secx", "keys.json"));
  assert.equal(cli("roster", "perms", "--roster", roster, "--id", "op_0002", "--perms", "tenant.manage", "--sign-key", other.json.private_key, "--sign-kid", "sec-1", "--out", roster).status, 1);
  const v4 = join(dir, "ops-roster-v4.json");
  copyFileSync(roster, v4);

  // ─── 生产入口配置 ───
  const pem = (k: { privateKey: { export(o: object): string | Buffer } }) => String(k.privateKey.export({ format: "pem", type: "pkcs8" }));
  const env1 = generateKeyPairSync("ed25519");
  const seat1 = generateKeyPairSync("ed25519");
  const secret = write("ss", randomBytes(32).toString("hex"));
  const cpKeysFile = write("cp-keys.json", JSON.stringify({ "cp-test-t1": String(env1.publicKey.export({ format: "pem", type: "spki" })) }));
  const seatKeysFile = write("seat-keys.json", JSON.stringify({ "seat-test-t1": String(seat1.publicKey.export({ format: "pem", type: "spki" })) }));
  // 签名服务（A-8）：控制面进程不持签名私钥（回环测试例外下走明文）
  const signer = await start({
    role: "cp-signer",
    environment: "test",
    init_ledger: true,
    listen: { host: "127.0.0.1", port: 0 },
    insecure_loopback_for_test: true,
    data_dir: join(dir, "signer"),
    keys: { envelope: { kid: "cp-test-t1", private_key_file: write("env.pem", pem(env1)) }, seat: { kid: "seat-test-t1", private_key_file: write("seat.pem", pem(seat1)) } },
  });
  assert.match(runOnce({ role: "cp-signer", environment: "test", init_ledger: true, listen: { host: "127.0.0.1", port: 0 }, insecure_loopback_for_test: true, data_dir: join(dir, "signer2"), ops: { deployment: "e2e" }, keys: {} }).stderr, /cp-signer 没有运营接口/);
  const cpCfg = (dataDir: string, ops: unknown) => ({
    role: "control-plane",
    listen: { host: "127.0.0.1", port: 0 },
    insecure_loopback_for_test: true,
    service_secret_file: secret,
    data_dir: join(dir, dataDir),
    signer: { url: `http://127.0.0.1:${signer.port}` },
    // 同一数据目录重启时沿用同一把状态封装密钥与胡椒
    state_key_file: once(`state-${dataDir}.key`),
    code_pepper_file: once(`pep-${dataDir}.key`),
    ...(ops === undefined ? {} : { ops }),
  });
  const ops = { deployment: "e2e", roster_file: roster, roster_keys_file: keysFile };
  /** D-218 之前的老配置：运维网段（故意不含本机回环来源 127.0.0.1）——现在只提示已忽略、不再按它拦。 */
  const OLD_CIDRS = ["10.20.0.0/24", "fd00::/32"];
  /** 通知服务（第 46 批起运营名册与私钥签名只给 support / relay / notify）。 */
  const nfCfg = (dataDir: string, o: unknown, cpUrl = "http://127.0.0.1:1") => ({ role: "notify", listen: { host: "127.0.0.1", port: 0 }, insecure_loopback_for_test: true, service_secret_file: secret, control_plane: { url: cpUrl, keys_file: cpKeysFile }, seat_keys_file: seatKeysFile, data_dir: join(dir, dataDir), ops: o });
  // 拒绝启动：共享运营口令配置、没有运营接口的角色配 ops、缺部署标识、名册签名公钥表里放私钥（复核 RA10A-01）。网段校验（RA10A-10）随 D-218 取消
  assert.match(runOnce({ ...cpCfg("r1", ops), ops_secret_file: write("ops-secret", randomBytes(32).toString("hex")) }).stderr, /ops_secret_file 已停用/);
  assert.match(runOnce({ role: "dist", listen: { host: "127.0.0.1", port: 0 }, insecure_loopback_for_test: true, ops }).stderr, /dist 没有运营接口/);
  // 老配置里的网段不论写成什么都不再是拒绝启动的理由：生产形态（TLS）下照样走到证书读取，失败原因是证书、不是网段
  const tlsCfg = (allow: string[]) => ({ ...cpCfg("r6", { ...ops, allow_cidrs: allow }), insecure_loopback_for_test: undefined, listen: { host: "0.0.0.0", port: 0 }, tls: { cert_file: write("fake.crt", "x"), key_file: write("fake.key", "x") } });
  for (const old of [["0.0.0.0/0"], ["127.0.0.1/32"], []]) {
    const r = runOnce(tlsCfg(old));
    assert.match(r.stderr, /ops\.allow_cidrs（运维网段）已废弃.*已忽略/, old.join(","));
    assert.doesNotMatch(r.stderr, /前缀长度不合法|合计覆盖过宽|含回环、未指定或链路本地地址|须列出运维网段/, old.join(","));
  }
  assert.match(runOnce(nfCfg("r3", { ...ops, deployment: undefined })).stderr, /ops\.deployment/);
  const privKeys = write("priv-keys.json", JSON.stringify({ "sec-1": readFileSync(join(dir, "sec", "sec-1.key.pem"), "utf8") }));
  assert.match(runOnce(nfCfg("r4", { ...ops, roster_keys_file: privKeys })).stderr, /不是公钥/);
  assert.match(runOnce(nfCfg("r4", { ...ops, roster_keys_file: write("not-json", "{") })).stderr, /不是 JSON/);
  assert.match(runOnce({ ...cpCfg("r7", ops), dev_staff: [{ email: "a@b.cn" }] }).stderr, /dev_staff 只给开发与测试/);

  // ─── 控制面（第 46 批）：ops 里的名册与密码登录项只提示“已废弃”；首个系统管理员由 console.bootstrap_admin 引导，运营接口用控制台账号 ───
  // D-218：老配置带运维网段（不含本机来源）与 staff_mfa = required——照常启动、只提示已忽略；下面本机来源的登录与运营请求都照常进控制面
  const ADMIN = "admin@csi.example.cn";
  const cpOps = { ...ops, password_login: true, allow_cidrs: OLD_CIDRS };
  const cp = await start({ ...cpCfg("cp", cpOps), console: { bootstrap_admin: { email: ADMIN, name: "系统管理员" }, staff_mfa: "required", mfa: "off" } });
  assert.match(cp.out(), /ops\.roster_file 对控制面已废弃/);
  assert.match(cp.out(), /ops\.password_login 对控制面已废弃/);
  assert.match(cp.out(), /ops\.allow_cidrs（运维网段）已废弃.*已忽略/);
  assert.match(cp.out(), /console\.staff_mfa（平台人员两步验证）已废弃.*已忽略/);
  // V55 G0①：关两步验证只许演练部署——生产部署、没写明部署标识、写错值一律拒绝启动
  assert.match(cp.out(), /告警：console\.mfa 已关闭——只用于演练部署/);
  for (const [console_, deployment, why] of [[{ mfa: "off" }, "prod", /生产部署.*不能关闭 console\.mfa/], [{ upstream_review: "off" }, "prod-gd", /生产部署.*不能关闭 console\.upstream_review/], [{ mfa: "off" }, undefined, /请同时写明 ops\.deployment/], [{ mfa: "optional" }, "drill", /console\.mfa 须为/]] as const) {
    const f = join(dir, `mfa-${Math.random().toString(36).slice(2)}.json`);
    const c = cpCfg("cpbad", deployment === undefined ? undefined : { deployment });
    writeFileSync(f, JSON.stringify({ ...c, console: console_ }));
    const r = spawnSync(process.execPath, [script, "--config", f], { encoding: "utf8", timeout: 30_000 });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, why);
  }
  const url = `http://127.0.0.1:${cp.port}`;
  const cpDir = join(dir, "cp", "control-plane");
  const boot = readFileSync(join(cpDir, "bootstrap-admin.txt"), "utf8");
  assert.equal(statSync(join(cpDir, "bootstrap-admin.txt")).mode & 0o777, 0o600);
  assert.equal(cp.out().includes(/setup_code: (\S+)/.exec(boot)![1]!), false, "启动日志不含设置码");
  const j = async (method: string, path: string, body?: unknown, token?: string) => {
    const r = await fetch(`${url}${path}`, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, json: (await r.json()) as any };
  };
  assert.equal((await j("POST", "/v1/auth/password-reset/confirm", { email: ADMIN, code: /setup_code: (\S+)/.exec(boot)![1], password: "Console2026secure" })).status, 200);
  const login = await j("POST", "/v1/auth/login", { email: ADMIN, password: "Console2026secure", client: { platform: "web" } });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  assert.equal(login.json.mfa_required, undefined, "账号密码对即发会话（D-218 取消两步验证）");
  const tok = login.json.session_token as string;
  const created = await j("POST", "/v1/ops/tenants", { tid: "ten_e2e", edition: "team", seats: 3, name: "端到端律师事务所" }, tok);
  // 第 75 批（A2）：系统管理员 = 全部平台权限（含开通）；他同时持有“开通 ⟂ 发码”两端，开通按职责分离兜底一律要复核
  assert.deepEqual([created.status, created.json.error?.code], [401, "reauth_required"], "系统管理员开通要先复核（职责分离兜底）");
  assert.equal((await j("POST", "/v1/auth/reauth", { password: "Console2026secure" }, tok)).status, 200);
  const adm = await j("POST", "/v1/ops/tenants", { tid: "ten_e2eadm", edition: "team", seats: 1, name: "系统管理员开通" }, tok);
  assert.equal(adm.status, 200, JSON.stringify(adm.json));
  const opStaff = await j("POST", "/v1/ops/staff", { email: "op@csi.example.cn", name: "客户运营", roles: ["operator"] }, tok);
  assert.equal(opStaff.status, 200, JSON.stringify(opStaff.json));
  assert.equal((await j("POST", "/v1/auth/password-reset/confirm", { email: "op@csi.example.cn", code: opStaff.json.setup_code, password: "Operator2026secure" })).status, 200);
  const opTok = (await j("POST", "/v1/auth/login", { email: "op@csi.example.cn", password: "Operator2026secure", client: { platform: "web" } })).json.session_token as string;
  assert.equal((await j("POST", "/v1/ops/tenants", { tid: "ten_e2e", edition: "team", seats: 3, name: "端到端律师事务所" }, opTok)).status, 200);
  const opAid = opStaff.json.staff.aid as string;
  assert.deepEqual(lines(join(cpDir, "audit.jsonl")).filter((r) => r.tid === "ten_e2e").map((r) => [r.action, r.actor.id]), [["tenant.create", opAid]]);
  const acc = lines(join(cpDir, "ops", "access.jsonl"));
  assert.ok(acc.some((r) => r.action === "tenant.create" && r.tid === "ten_e2eadm" && r.result === "ok" && r.sod === "admin_override"), "系统管理员开通在访问审计里标 sod");
  assert.ok(acc.some((r) => r.action === "tenant.create" && r.result === "rejected:reauth_required" && r.sod === "admin_override"), "未复核被拦也留痕");
  assert.ok(acc.some((r) => r.operator === opAid && r.email === "op@csi.example.cn" && r.via === "session" && r.action === "tenant.create" && r.result === "ok"));
  assert.equal(readFileSync(join(cpDir, "ops", "access.jsonl"), "utf8").includes(tok), false, "访问审计不记会话令牌");
  // 控制面不再认私钥签名（命令行 call 只给 support / relay / notify）
  const call = (id: string, method: string, path: string, body?: unknown, o: { aud?: string; at?: string } = {}) =>
    cli("call", "--url", o.at ?? url, "--deployment", "e2e", "--aud", o.aud ?? "control-plane", "--id", id, "--kid", "k1", "--key", join(dir, id, `${id}.k1.key.pem`), "--method", method, "--path", path, ...(body === undefined ? [] : ["--body", JSON.stringify(body)]), ...(id === "op_0001" ? ["--passphrase-env", "KWL_E2E_PASS"] : []));
  assert.equal(call("op_0002", "GET", "/v1/ops/tenants/ten_e2e").json.status, 401);
  assert.equal(cli("call", "--url", url, "--deployment", "e2e", "--aud", "billing", "--id", "op_0002", "--kid", "k1", "--key", join(dir, "op_0002", "op_0002.k1.key.pem"), "--path", "/v1/ops/tenants/ten_e2e").status, 2, "--aud 写错直接报错");
  assert.equal(cli("call", "--url", url, "--deployment", "e2e", "--aud", "control-plane", "--id", "op_0002", "--kid", "k1", "--key", join(dir, "op_0002", "op_0002.k1.key.pem"), "--method", "DELETE", "--path", "/v1/ops/x", "--body", "{}").status, 2, "DELETE 不带请求体");
  assert.equal(cli("password", "set", "--credentials", join(dir, "creds.json"), "--id", "op_0001", "--login", "zhang").status, 2, "password 子命令已停用");
  // 点段与绝对形式：入口不再拦（不论来源），交给控制面，控制面按原样路径不认（404）
  for (const p of ["/v1/x/../ops/tenants/ten_e2e", `http://127.0.0.1:${cp.port}/v1/ops/tenants/ten_e2e`]) assert.equal((await rawGet(cp.port, p, { authorization: `Bearer ${opTok}` })).status, 404, p);

  // ─── 通知服务经生产入口挂运营守卫（复核 RA10B-12）：名册 + 私钥签名照旧 ───
  const notify = await start(nfCfg("nf", ops, url));
  const nurl = `http://127.0.0.1:${notify.port}`;
  const purge = (id: string, aud = "notify") => call(id, "DELETE", "/v1/notify/ops/tenants/ten_e2e", undefined, { aud, at: nurl });
  assert.equal(purge("op_0002").json.status, 403);
  assert.equal(purge("op_0003", "control-plane").json.status, 401, "签给控制面的不能拿到通知服务用");
  const purged = purge("op_0003");
  assert.deepEqual([purged.json.status, purged.json.body], [200, { ok: true, removed: 0 }]);
  assert.deepEqual(lines(join(dir, "nf", "notify", "access.jsonl")).map((r) => [r.action, r.operator, r.roster_version]), [["tenant_purge", "op_0003", 4]]);
  // 吊销 op_0001（不重启即生效）：之前是“没有权限”，之后是“凭据无效”
  assert.equal(purge("op_0001").json.body.error, "ops_permission_denied");
  assert.equal(cli("roster", "revoke", "--roster", roster, "--id", "op_0001", ...signArgs, "--out", roster).status, 0);
  assert.equal(cli("roster", "revoke", "--roster", roster, "--id", "op_0001", ...signArgs, "--out", roster).status, 2, "已吊销的不能再改（不覆盖吊销时刻）");
  const gone = purge("op_0001");
  assert.deepEqual([gone.json.status, gone.json.body.error], [401, "ops_auth_invalid"]);
  // 回滚到 v4：运营接口 503；重启后业务照常启动、运营接口仍 503；换回新名册即恢复
  const v5 = join(dir, "ops-roster-v5.json");
  copyFileSync(roster, v5);
  copyFileSync(v4, roster);
  assert.equal(purge("op_0003").json.status, 503);
  await stop(notify.proc);
  const again = await start(nfCfg("nf", ops, url));
  assert.match(again.out(), /运营名册不可用（roster_rollback）/, "重启后回滚保护仍在");
  copyFileSync(v5, roster);
  assert.equal(call("op_0003", "DELETE", "/v1/notify/ops/tenants/ten_e2e", undefined, { aud: "notify", at: `http://127.0.0.1:${again.port}` }).json.status, 200, "换回新名册即恢复");
  await stop(again.proc);
  // 被改过的名册：业务照常启动，运营接口 503（复核 RA10A-03），错误日志记一条
  const tampered = JSON.parse(readFileSync(roster, "utf8"));
  tampered.body.operators[0].perms = ["tenant.read", "tenant.manage"];
  const t5 = await start(nfCfg("r5", { ...ops, roster_file: write("tampered.json", JSON.stringify(tampered)) }, url));
  assert.match(t5.out(), /运营名册不可用（roster_signature_invalid）：运营接口暂停，业务照常/);
  assert.equal((await rawGet(t5.port, "/healthz")).status, 200);
  const errLog = readdirSync(join(dir, "r5", "obs")).find((f) => f.startsWith("error-"));
  assert.ok(errLog && lines(join(dir, "r5", "obs", errLog)).some((r) => r.kind === "ops_roster" && r.code === "roster_signature_invalid"));
  await stop(t5.proc);

  // ─── D-218：入口不按来源地址拦。本机来源（127.0.0.1）不在老配置的运维网段里，运营接口照样进控制面（按会话 + 角色鉴权） ───
  const r = await rawGet(cp.port, "/v1/ops/tenants/ten_e2e", { authorization: `Bearer ${opTok}` });
  assert.equal(r.status, 200, r.body);
  assert.notEqual(r.body, '{"error":"not_found"}', "不是入口的 404");
  assert.ok(lines(join(cpDir, "ops", "access.jsonl")).length > 0, "进到了控制面的运营路由（有访问审计）");
  const noSession = await rawGet(cp.port, "/v1/ops/tenants/ten_e2e");
  assert.equal(noSession.status, 401, "没有会话：控制面的 401，不是入口的 404");
  assert.equal((await rawGet(cp.port, "/healthz")).status, 200);
  const meta = await rawGet(cp.port, "/v1/meta");
  assert.equal(meta.status, 200);
  assert.equal(JSON.parse(meta.body).staff_mfa, undefined, "/v1/meta 不再返回 staff_mfa");
  // 没有配置 ops 的控制面：/v1/ops/* 照样交给服务（平台运营只靠账号 + 角色，不需要 ops 段）
  const plain = await start(cpCfg("plain", undefined));
  const pr = await rawGet(plain.port, "/v1/ops/tenants/ten_e2e");
  assert.equal(pr.status, 401, `没有会话：控制面的 401（不是入口 404）：${pr.body}`);
  await stop(plain.proc);
  // 通知服务没配 ops 段：运营功能没开，运营路径在入口 404（不是按来源地址）
  const nfOff = await start(nfCfg("nf-off", undefined, url));
  assert.deepEqual([(await rawGet(nfOff.port, "/v1/notify/ops/tenants/ten_e2e")).status, (await rawGet(nfOff.port, "/v1/notify/ops/tenants/ten_e2e")).body], [404, '{"error":"not_found"}']);
  await stop(nfOff.proc);

  // ─── 名册签名密钥轮换（复核 RA10B-04）：新公钥合并进公钥表 → 用旧公钥核验现有名册、新密钥签发 → 服务（重启后读新公钥表）接受，换版记录里有一条公钥表变化 ───
  const sec2 = cli("roster-keygen", "--kid", "sec-2", "--out", join(dir, "sec2"), "--keys-file", keysFile);
  assert.equal(sec2.status, 0, sec2.stderr);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(keysFile, "utf8"))).sort(), ["sec-1", "sec-2"], "公钥表合并写入，旧编号不丢");
  const rot = cli("roster", "renew", "--roster", roster, "--keys", keysFile, "--sign-key", join(dir, "sec2", "sec-2.key.pem"), "--sign-kid", "sec-2", "--out", roster);
  assert.equal(rot.status, 0, rot.stderr);
  assert.equal(JSON.parse(readFileSync(roster, "utf8")).kid, "sec-2");
  assert.equal(cli("roster", "show", "--roster", roster, "--keys", keysFile).status, 0);
  // 带老运维网段（不含本机来源）的通知服务：照常启动、只提示已忽略；本机来源的签名请求照样交给运营守卫
  const rotated = await start(nfCfg("nf", { ...ops, allow_cidrs: OLD_CIDRS }, url));
  assert.match(rotated.out(), /ops\.allow_cidrs（运维网段）已废弃.*已忽略/);
  assert.equal(call("op_0003", "DELETE", "/v1/notify/ops/tenants/ten_e2e", undefined, { aud: "notify", at: `http://127.0.0.1:${rotated.port}` }).json.status, 200);
  assert.deepEqual(lines(join(dir, "nf", "notify", "ops", "roster-history.jsonl")).map((r) => r.event).slice(-2), ["roster_keys_changed", "roster_accepted"]);
});

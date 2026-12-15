/**
 * 第 75 批（V49，O-2）：赛邮云超时（不知道发没发出）不再删验证码。
 *
 * 12-02 线上真实发生：短信平台的答复没在时限内回来，控制面当作发送失败把刚生成的验证码删了——律师随后收到短信，码却用不了，界面写“发送超时”。
 * 现在：超时 → 验证码保留（收到即可用），答复 200 + delivery: "unconfirmed"；同号重发间隔、每日次数、有效期照常（不放宽）；
 * 发送记录写 unconfirmed（代码 sms_timeout）、每日统计另计“未确认”，不算失败。赛邮云明确回了错误（余额、模板…）才作废验证码。
 * 覆盖注册、验证码登录、找回密码、绑定 / 更换手机号、团队管理员给成员发找回密码短信；（重新登录 relogin 与登录同一段发码代码，只是手机号取自设备签名。）
 *
 * 假的赛邮云：deliver_hang = 收下短信（记下验证码，等于真的发到了手机）但不答复，让控制面超时；hang = 不收也不答复；error = 明确失败。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createControlPlane, devControlPlaneKeys, type ControlPlane, type StateStore } from "../src/index.ts";
import { smsDeliveryUnknown, submailSignature } from "../src/sms.ts";
import { call, devStaffOf, staffEmail, staffToken } from "./staff-fixture.ts";

const SECRET = "b75-sms-timeout-service-secret-0123456789";
const PW = "Lawyer2026secure";
const APP_KEY = "b75testappkey0123456789abcdefABCD";

type Mode = { kind: "ok" } | { kind: "deliver_hang" } | { kind: "hang" } | { kind: "error"; code: string };
let mode: Mode = { kind: "ok" };
/** 真正“到了手机”的短信（ok 与 deliver_hang 都记）。 */
const delivered: { to: string; code: string }[] = [];
let submail: Server;
const formOf = async (req: IncomingMessage) => {
  let raw = "";
  for await (const c of req) raw += c;
  return Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>;
};

let T = Date.parse("2026-12-03T02:00:00.000Z");
const now = () => T;
const saved: string[] = [];
const store: StateStore = { load: () => saved.at(-1) ?? null, save: (j) => void saved.push(j) };
let cp: ControlPlane;
let base = "";
const tokens = new Map<string, { token: string; at: number }>();

before(async () => {
  submail = createServer(async (req, res) => {
    const reply = (j: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(j));
    };
    if (req.method === "GET" && req.url === "/service/timestamp") return reply({ timestamp: Math.floor(T / 1000) });
    const f = await formOf(req);
    const { signature, ...params } = f;
    if (signature !== submailSignature(f.appid!, APP_KEY, params)) return reply({ status: "error", code: "108" });
    if (req.url !== "/sms/xsend") return reply({ status: "success", balance: "100", transactional_balance: "100" });
    if (mode.kind === "error") return reply({ status: "error", code: mode.code });
    if (mode.kind === "hang") return; // 不收、不答
    delivered.push({ to: f.to!, code: JSON.parse(f.vars!).code });
    if (mode.kind === "deliver_hang") return; // 收下了（短信已到手机），答复丢了
    reply({ status: "success", send_id: "s1", fee: 1 });
  });
  await new Promise<void>((r) => submail.listen(0, "127.0.0.1", () => r()));
  const submailBase = `http://127.0.0.1:${(submail.address() as AddressInfo).port}`;
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys: devControlPlaneKeys(), serviceSecret: SECRET, now, stateStore: store, devStaff: devStaffOf({ op_7501: ["sysadmin"] }), sms: { allowDryRun: false, base: submailBase, timeoutMs: 300 } });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  for (const s of [cp.server, submail]) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});

const tokenOf = async (who: string) => {
  const c = tokens.get(who);
  if (c && T - c.at < 5 * 60_000) return c.token;
  const token = await staffToken(base, staffEmail(who));
  tokens.set(who, { token, at: T });
  return token;
};
const ops = async (who: string, method: string, path: string, body?: unknown) => call(base, method, path, body, { authorization: `Bearer ${await tokenOf(who)}` });
const pub = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => call(base, method, path, body, headers);
/** 越过每分钟入口限速与 60 秒重发间隔。 */
const tick = (ms = 61_000) => void (T += ms);
const send = async (phone: string, purpose: string, headers: Record<string, string> = {}) => {
  tick();
  return pub("POST", "/v1/auth/sms/send", { phone, purpose }, headers);
};
const lastDelivered = (to: string) => delivered.filter((d) => d.to === to).at(-1)!.code;
const desktop = { platform: "darwin", version: "0.14.0" };
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

test("纯函数：只有超时算“不知道发没发出”；连不上、赛邮云回的错误都是明确失败", () => {
  assert.equal(smsDeliveryUnknown("sms_timeout"), true);
  for (const c of ["sms_network_error", "sms_provider_error", "sms_balance_insufficient", "sms_template_invalid", "sms_phone_rejected", "sms_auth_failed"] as const) assert.equal(smsDeliveryUnknown(c), false, c);
});

test("配置真实短信通道（非 dry-run）", async () => {
  const put = await ops("op_7501", "PUT", "/v1/ops/registration/sms", { enabled: true, app_id: "100075", app_key: APP_KEY, sign_name: "测试签名", projects: { register: "ProjReg75" }, daily_limit_per_phone: 4 });
  assert.equal(put.status, 200, put.text);
  const m = (await pub("GET", "/v1/meta")).json.registration_policy;
  assert.deepEqual([m.sms_available, m.phone_login, m.phone_bind, m.phone_reset], [true, true, true, true]);
});

let session = "";
test("注册：短信平台超时 → 200 + delivery unconfirmed（不是 504）；收到的码能注册；60 秒内重发仍被拦（不放宽）", async () => {
  mode = { kind: "deliver_hang" };
  const t0 = Date.now();
  const r = await send("13900750001", "register");
  assert.ok(Date.now() - t0 >= 250, "确实等到了超时");
  assert.deepEqual([r.status, r.json.delivery, r.json.phone, r.json.expires_in_s, r.json.resend_after_s, "debug_code" in r.json], [200, "unconfirmed", "139****0001", 600, 60, false], r.text);
  // 重发间隔照常：同一分钟内再要 → 429（只拨过入口限速，不拨过 60 秒）
  T += 5_000;
  const again = await pub("POST", "/v1/auth/sms/send", { phone: "13900750001", purpose: "register" });
  assert.deepEqual([again.status, again.json.error.code, again.json.error.retry_after_s > 0], [429, "sms_too_frequent", true], again.text);
  // 收到的那条（超时前赛邮云已收下）能用
  tick();
  const a = await pub("POST", "/v1/auth/register", { email: "o2-a@example.cn", password: PW, name: "超时律师", phone: "13900750001", sms_code: lastDelivered("13900750001"), client: { platform: "web" } });
  assert.equal(a.status, 200, a.text);
  session = a.json.session_token;
});

test("验证码登录：超时保留的码可登录；一次性照旧", async () => {
  mode = { kind: "deliver_hang" };
  const r = await send("13900750001", "login");
  assert.deepEqual([r.status, r.json.delivery], [200, "unconfirmed"], r.text);
  tick();
  const code = lastDelivered("13900750001");
  const ok = await pub("POST", "/v1/auth/login", { phone: "13900750001", sms_code: code, client: desktop });
  assert.equal(ok.status, 200, ok.text);
  tick();
  const reuse = await pub("POST", "/v1/auth/login", { phone: "13900750001", sms_code: code, client: desktop });
  assert.equal(reuse.json.error.code, "sms_code_expired", "用过即作废");
});

test("找回密码：超时保留的码可重设密码", async () => {
  mode = { kind: "deliver_hang" };
  const r = await send("13900750001", "reset");
  assert.deepEqual([r.status, r.json.delivery], [200, "unconfirmed"], r.text);
  tick();
  const ok = await pub("POST", "/v1/auth/password-reset/confirm", { phone: "13900750001", code: lastDelivered("13900750001"), password: "Brandnew2026pass" });
  assert.equal(ok.status, 200, ok.text);
  tick();
  const li = await pub("POST", "/v1/auth/login", { email: "o2-a@example.cn", password: "Brandnew2026pass", client: desktop });
  assert.equal(li.status, 200, li.text);
  session = li.json.session_token;
});

test("更换手机号：超时保留的码可绑定新号", async () => {
  mode = { kind: "deliver_hang" };
  const r = await send("13900750002", "bind", bearer(session));
  assert.deepEqual([r.status, r.json.delivery], [200, "unconfirmed"], r.text);
  tick();
  const b = await pub("POST", "/v1/auth/phone", { phone: "13900750002", sms_code: lastDelivered("13900750002"), password: "Brandnew2026pass" }, bearer(session));
  assert.equal(b.status, 200, b.text);
  assert.equal(b.json.account.phone, "139****0002");
});

test("有效期不放宽：超时保留的码过了 10 分钟照样作废", async () => {
  mode = { kind: "deliver_hang" };
  const r = await send("13900750003", "register");
  assert.equal(r.json.delivery, "unconfirmed");
  T += 10 * 60_000 + 1_000;
  const late = await pub("POST", "/v1/auth/register", { email: "o2-late@example.cn", password: PW, name: "过期律师", phone: "13900750003", sms_code: lastDelivered("13900750003"), client: { platform: "web" } });
  assert.deepEqual([late.status, late.json.error.code], [400, "sms_code_expired"], late.text);
});

test("每日次数不放宽：超时的发送也计入同号每日上限（运营设为 4 次）", async () => {
  mode = { kind: "hang" };
  // 换到北京时间第二天的上午（避开前面用例的当天计数）
  T = Date.parse("2026-12-04T01:00:00.000Z");
  for (let i = 0; i < 4; i++) {
    const r = await send("13900750004", "register");
    assert.deepEqual([r.status, r.json.delivery], [200, "unconfirmed"], `第 ${i + 1} 次：${r.text}`);
  }
  const fifth = await send("13900750004", "register");
  assert.deepEqual([fifth.status, fifth.json.error.code], [429, "sms_daily_limit"], fifth.text);
});

test("明确失败照旧作废验证码、不占重发间隔：余额不足 503，紧接着可以再发", async () => {
  mode = { kind: "error", code: "904" };
  const f = await send("13900750005", "register");
  assert.deepEqual([f.status, f.json.error.code], [503, "sms_balance_insufficient"], f.text);
  mode = { kind: "ok" };
  T += 2_000;
  const ok = await pub("POST", "/v1/auth/sms/send", { phone: "13900750005", purpose: "register" });
  assert.equal(ok.status, 200, `失败不占重发间隔：${ok.text}`);
  assert.equal("delivery" in ok.json, false, "正常发送的答复不带 delivery（旧客户端口径不变）");
});

test("团队管理员给成员发找回密码短信：超时如实回 unconfirmed（不写 sent），码保留可用", async () => {
  const up = await pub("POST", "/v1/workspace/upgrade", { name: "超时测试律师事务所" }, { "x-kwl-session": session });
  assert.equal(up.status, 200, up.text);
  const me = (await pub("GET", "/v1/auth/me", undefined, { "x-kwl-session": session })).json.account.aid as string;
  mode = { kind: "deliver_hang" };
  tick();
  const r = await pub("POST", `/v1/firm/members/${me}/reset-code`, {}, { "x-kwl-session": session });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.channel, r.json.delivery, "sent" in r.json, r.json.phone_masked], ["sms", "unconfirmed", false, "139****0002"]);
  tick();
  const ok = await pub("POST", "/v1/auth/password-reset/confirm", { phone: "13900750002", code: lastDelivered("13900750002"), password: "Thirdpass2026ok" });
  assert.equal(ok.status, 200, ok.text);
});

test("发送记录与每日统计：超时记 unconfirmed（代码 sms_timeout，手机号打码），统计另计、不算失败；快照读回", async () => {
  const logs = (await ops("op_7501", "GET", "/v1/ops/registration/sms/logs?result=unconfirmed")).json;
  assert.ok(logs.logs.length >= 9, JSON.stringify(logs.logs.length));
  assert.ok(logs.logs.every((x: any) => x.result === "unconfirmed" && x.code === "sms_timeout" && /^\d{3}\*{4}\d{4}$/.test(x.phone)));
  assert.equal(JSON.stringify(logs).includes("13900750001"), false, "记录里没有完整手机号");
  const days = logs.stats as any[];
  const total = (k: string) => days.reduce((a, d) => a + (Number(d[k]) || 0), 0);
  assert.ok(total("unconfirmed") >= 9, JSON.stringify(days));
  assert.equal(total("failed"), 1, "只有余额不足那一次算失败");
  assert.equal(JSON.stringify(days.map((d) => d.fail_codes)).includes("sms_timeout"), false, "超时不进失败原因");
  // 重启读回（每日统计随快照）
  const snap = JSON.parse(saved.at(-1)!);
  assert.ok(snap.sms_stats.some((d: any) => d.unconfirmed > 0));
});

// 读律师端 / 内核源码：云端独立仓库（cloud-repo 导出）里没有这些文件，此条只在 monorepo 跑
test("源码：律师端各处发码的提示走同一个函数，超时写“可能已发出，收到即可用；没收到请稍后重试”；内核透传 delivery", { skip: existsSync(new URL("../../../apps/desktop/src/lib/account.ts", import.meta.url)) ? false : "云端独立仓库没有客户端源码（只在 monorepo 跑）" }, () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const lib = read("../../../apps/desktop/src/lib/account.ts");
  assert.match(lib, /export function smsSentHint/);
  assert.match(lib, /验证码可能已发出.*收到即可用.*没收到请稍后重试/);
  for (const f of ["../../../apps/desktop/src/components/SmsCodeFields.tsx", "../../../apps/desktop/src/components/AccountPanel.tsx"]) {
    const s = read(f);
    assert.doesNotMatch(s, /`验证码已发送/, `${f} 不再自己拼“已发送”`);
  }
  assert.equal((read("../../../apps/desktop/src/components/AccountPanel.tsx").match(/smsSentHint\(/g) ?? []).length, 2, "重新登录、找回密码两处");
  assert.match(read("../../../packages/kernel/src/services/onboarding.ts"), /j\.delivery === "unconfirmed" \? \{ delivery: "unconfirmed" \}/);
});

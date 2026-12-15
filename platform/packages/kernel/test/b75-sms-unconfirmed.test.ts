/**
 * 第 75 批（V49，O-2）：赛邮云超时时云端保留验证码、答复 delivery = "unconfirmed"——内核把这一项原样交给界面；
 * 旧云端仍回 504 sms_timeout（那时验证码已作废）——律师话如实说“已作废，稍后收到也不能用”，连不上短信平台说“没有发出”。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { smsSendResult } from "../src/services/onboarding.ts";
import { accountErrorText, accountFailure } from "../src/account-session.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import type { Kernel } from "../src/index.ts";

test("发码应答：delivery = unconfirmed 透传；别的值或没有都不带（不透传云端原文）", () => {
  const base = { ok: true, phone: "139****0001", resend_after_s: 60, expires_in_s: 600, code_length: 6 };
  assert.deepEqual(smsSendResult({ ...base, delivery: "unconfirmed" }), { ...base, delivery: "unconfirmed" });
  assert.deepEqual(smsSendResult(base), base);
  assert.deepEqual(smsSendResult({ ...base, delivery: "<script>" }), base);
  // dry-run 与 unconfirmed 互不影响
  assert.deepEqual(smsSendResult({ ...base, dry_run: true, debug_code: "123456" }), { ...base, dry_run: true, debug_code: "123456" });
});

test("旧云端的超时 / 连不上：律师话分开说，都不叫“发送失败”；仍归短信服务类（502）", () => {
  assert.match(accountErrorText("sms_timeout"), /没有及时回应.*已作废.*重新获取/);
  assert.match(accountErrorText("sms_network_error"), /连不上短信平台.*没有发出/);
  for (const c of ["sms_timeout", "sms_network_error"]) {
    assert.doesNotMatch(accountErrorText(c), /发送失败/);
    assert.equal(accountFailure(c).status, 502);
  }
});

// ─── 端到端：内核 → 出站闸门 → 控制面（真 HTTP）→ 假赛邮云（收下短信、不回答复）───
const STAFF = { email: "sysadmin75@csi.example.cn", name: "系统管理员", roles: ["sysadmin" as const], password: "Staff2026secure" };
const delivered: { to: string; code: string }[] = [];
let submail: Server | null = null;
let cloud: CloudCp | null = null;
const kernels: Kernel[] = [];
after(async () => {
  for (const k of kernels) await k.close().catch(() => {});
  await cloud?.close();
  await new Promise<void>((r) => (submail ? submail.close(() => r()) : r()));
});

test("端到端：赛邮云收下短信但没答复——内核 account.sms_send 回 delivery = unconfirmed；收到的码能注册（云端没删码）", { timeout: 180_000 }, async () => {
  submail = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const f = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>;
    const reply = (j: unknown) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(j)));
    if (req.method === "GET" && req.url === "/service/timestamp") return reply({ timestamp: Math.floor(Date.now() / 1000) });
    if (req.url !== "/sms/xsend") return reply({ status: "success", balance: "100", transactional_balance: "100" });
    delivered.push({ to: f.to!, code: JSON.parse(f.vars!).code });
    // 收下了（短信已到手机），答复丢了：不回
  });
  await new Promise<void>((r) => submail!.listen(0, "127.0.0.1", () => r()));
  const smsBase = `http://127.0.0.1:${(submail.address() as AddressInfo).port}`;
  cloud = await startCloudCp({ tenant: "ten_b75-sms-unused", cp: { consoleMfa: "off" /* V55 G0①：这里验的是注册与短信，不走控制台两步验证 */, devStaff: [STAFF], sms: { allowDryRun: false, base: smsBase, timeoutMs: 400 } } });
  const post = async (path: string, body: unknown, h: Record<string, string> = {}) => (await fetch(`${cloud!.base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify(body) })).json() as Promise<any>;
  const tok = (await post("/v1/auth/login", { email: STAFF.email, password: STAFF.password, client: { platform: "web" } })).session_token as string;
  await post("/v1/auth/reauth", { password: STAFF.password }, { authorization: `Bearer ${tok}` });
  const ops = async (method: string, path: string, body: unknown) => {
    const r = await fetch(`${cloud!.base}${path}`, { method, headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(r.status, 200, `${method} ${path}：${await r.text()}`);
  };
  await ops("PUT", "/v1/ops/registration/sms", { enabled: true, app_id: "100075", app_key: "b75testappkey0123456789abcdefABCD", sign_name: "测试签名", projects: { register: "ProjReg75" } });
  await ops("PUT", "/v1/ops/registration/policy", { registration: "open", phone_required: true });

  const { createKernel } = await import("../src/index.ts");
  const env: Record<string, string | undefined> = { ...process.env, ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off" };
  delete env.ZR_FIRM_SLUG;
  delete env.ZR_USER_SLUG;
  delete env.ZR_SEAT_TOKEN;
  const k = await createKernel({ dataDir: mkdtempSync(join(tmpdir(), "kwl-b75-sms-")), env: env as NodeJS.ProcessEnv });
  kernels.push(k);
  const t0 = Date.now();
  const s = (await k.invoke("account.sms_send", { phone: "13900750009", purpose: "register" })) as any;
  assert.ok(Date.now() - t0 >= 350, "确实等到了短信平台超时");
  assert.deepEqual([s.ok, s.delivery, s.phone, s.expires_in_s, s.resend_after_s, "debug_code" in s], [true, "unconfirmed", "139****0009", 600, 60, false], JSON.stringify(s));
  // 重发间隔不放宽
  await assert.rejects(k.invoke("account.sms_send", { phone: "13900750009", purpose: "register" }), (e: any) => e.code === "rate_limited");
  // 手机上收到的那条能注册
  const code = delivered.filter((d) => d.to === "13900750009").at(-1)!.code;
  const r = (await k.invoke("account.register", { email: "o2-e2e@example.cn", password: "Lawyer2026secure", name: "超时律师", phone: "13900750009", sms_code: code })) as any;
  assert.equal(r.kind, "founder", JSON.stringify(r));
});

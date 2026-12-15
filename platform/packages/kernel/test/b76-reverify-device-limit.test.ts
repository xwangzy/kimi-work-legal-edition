/**
 * 第 76 批（独立复核 P2-3）：这台电脑的证书被云端拒（要重新验证 / 恢复凭据），律师用验证码重新登录时同一账号同时登录已满——
 * 原来直接出电脑列表、会话没记成“待授权”，让另一台退出后跳过了重新登记，登录“成功”而下一次同步又是证书被拒（来回打转）。
 * 现在：先记成待授权的会话，让出之后照样重新登记、必要时恢复凭据；工作区资料原样在。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b76-reverify-limit-secret-0123456789";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { issueDeviceCertificate, type DeviceCertificate } from "@zr-legal/keys";
import { getFirmRootPrivateKey, keysDirOf } from "../src/devices.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import type { Kernel } from "../src/index.ts";

const PW = "Lawyer2026secure";
const EMAIL = "reverify-limit@example.cn";
const PHONE = "13900139613";
const STAFF = { email: "reverify-limit@csi.example.cn", name: "测试管理员", roles: ["sysadmin" as const], password: "Staff2026secure" };
const clouds: CloudCp[] = [];
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  for (const c of clouds) await c.close();
});

async function boot(cloud: CloudCp, dir: string): Promise<Kernel> {
  const { createKernel } = await import("../src/index.ts");
  const env: Record<string, string | undefined> = { ...process.env, ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_SESSION_CHECK_MS: "off", ZR_BACKUP_TIMER: "off" };
  delete env.ZR_FIRM_SLUG;
  delete env.ZR_USER_SLUG;
  delete env.ZR_SEAT_TOKEN;
  const k = await createKernel({ dataDir: dir, env: env as NodeJS.ProcessEnv });
  open.push(k);
  return k;
}
async function close(k: Kernel): Promise<void> {
  await k.close();
  open.splice(open.indexOf(k), 1);
}
const nextBroadcast = (k: Kernel, type: string) => new Promise<Record<string, any>>((resolve) => k.onBroadcast((m) => m.type === type && resolve(m as Record<string, any>)));

test("P2-3：证书被拒的电脑用验证码重新登录时同时登录已满 → 让另一台退出后照样恢复凭据，登记通过、资料都在", { timeout: 300_000 }, async () => {
  let adv = 0;
  const cloud = await startCloudCp({ tenant: "b76limitseed", accountCa: true, cp: { now: () => Date.now() + adv, devStaff: [STAFF], sms: { dryRunRevealAll: true }, consoleMfa: "off" /* V55 G0①：这里验的是律师端，控制台两步验证由控制面自己的用例覆盖 */ } });
  clouds.push(cloud);
  const headers = { "content-type": "application/json" };
  const sl = await fetch(`${cloud.base}/v1/auth/login`, { method: "POST", headers, body: JSON.stringify({ email: STAFF.email, password: STAFF.password, client: { platform: "web" } }) });
  const { session_token } = (await sl.json()) as { session_token: string };
  const sh = { ...headers, authorization: `Bearer ${session_token}` };
  assert.equal((await fetch(`${cloud.base}/v1/auth/reauth`, { method: "POST", headers: sh, body: JSON.stringify({ password: STAFF.password }) })).status, 200);
  assert.equal((await fetch(`${cloud.base}/v1/ops/registration/sms`, { method: "PUT", headers: sh, body: JSON.stringify({ enabled: true, dry_run: true }) })).status, 200);

  // A：自助注册（带手机号）开通的创始电脑
  const dirA = mkdtempSync(join(tmpdir(), "kwl-b76-lim-a-"));
  let a = await boot(cloud, dirA);
  const ra = nextBroadcast(a, "kernel.restart_for_identity");
  const rs = (await a.invoke("account.sms_send", { phone: PHONE, purpose: "register" })) as { debug_code: string };
  await a.invoke("account.register", { email: EMAIL, name: "测试律师", password: PW, phone: PHONE, sms_code: rs.debug_code });
  await ra;
  await close(a);
  a = await boot(cloud, dirA);
  assert.equal(((await a.invoke("control_plane.sync")) as any).report.steps.register, "ok");
  const matter = (await a.invoke("matters.create", { title: "满额恢复回归用事项", stance: "原告", client_name: "甲方", counterparty: "乙方", consent_status: "not_required" })) as { matter: { matter_id: string } };
  const tid = ((await a.invoke("kernel.status")) as any).tenant_id as string;
  cloud.cp.ops.account(EMAIL)!.device_limit = 1;

  // B：新电脑登录满额 → 让 A 退出登录 → B 自动登记
  const dirB = mkdtempSync(join(tmpdir(), "kwl-b76-lim-b-"));
  let b = await boot(cloud, dirB);
  const blocked = (await b.invoke("account.login", { email: EMAIL, password: PW })) as any;
  assert.equal(blocked.reason, "device_limit", JSON.stringify(blocked));
  const devA = blocked.devices[0].device_id as string;
  const rb = nextBroadcast(b, "kernel.restart_for_identity");
  await b.invoke("onboarding.signout_device", { device_id: devA });
  await rb;
  await close(b);
  b = await boot(cloud, dirB);
  assert.equal(((await b.invoke("control_plane.sync")) as any).report.steps.register, "ok");
  const devB = [...cloud.cp.ops.tenant(tid)!.devices.keys()].find((id) => id !== devA)!;

  // A 的证书被云端拒（律所根移开：不能本机续发，只能恢复）
  const keysDir = keysDirOf(a.config.workspaceDir);
  const row = a.db.get<{ cert_json: string }>("SELECT cert_json FROM devices WHERE device_id = ?", [devA])!;
  const original = JSON.parse(row.cert_json) as DeviceCertificate;
  const { signature: _s, ...fields } = original;
  const expired = issueDeviceCertificate(getFirmRootPrivateKey(keysDir).privateKeyPem, { ...fields, issuedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), expiresAt: new Date(Date.now() - 86_400_000).toISOString() });
  a.db.run("UPDATE devices SET cert_json = ? WHERE device_id = ?", [JSON.stringify(expired), devA]);
  await close(a);
  renameSync(join(keysDir, "firm-root.json"), join(keysDir, "firm-root.json.aside"));
  a = await boot(cloud, dirA);
  assert.equal(((await a.invoke("control_plane.sync")) as any).report.steps.register, "cert_invalid");

  // A 用验证码重新登录：B 登录中且已满 → 同一账号的选择
  adv = 61_000;
  const ls = (await a.invoke("account.sms_send", { phone: PHONE, purpose: "login" })) as { debug_code: string };
  let limit: any = null;
  try {
    await a.invoke("account.login", { phone: PHONE, sms_code: ls.debug_code });
  } catch (e) {
    limit = e;
  }
  assert.ok(limit, "满额时不应直接登录成功");
  assert.deepEqual([limit.detail?.reason, limit.detail?.same_account], ["device_limit", true], JSON.stringify(limit.detail));
  // 让 B 退出 → 本档案继续：照样重新登记并恢复凭据
  const ok = (await a.invoke("account.signout_for_login", { device_id: devB })) as any;
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(cloud.cp.ops.tenant(tid)!.devices.get(devA)!.cert.issuer, "account_ca", "云端换成了恢复出的证书");
  assert.equal(((await a.invoke("control_plane.sync")) as any).report.steps.register, "ok", "让出之后不再是证书被拒");
  const st = (await a.invoke("account.status")) as any;
  assert.deepEqual([st.logged_in, st.login_required, st.device_authorization ?? null], [true, false, null], JSON.stringify(st));
  assert.match(JSON.stringify(await a.invoke("matters.list")), new RegExp(matter.matter.matter_id));
  await close(a);
  await close(b);
});

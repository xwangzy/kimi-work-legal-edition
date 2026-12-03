import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { issueDeviceCertificate, type DeviceCertificate } from "@zr-legal/keys";
import { getFirmRootPrivateKey, keysDirOf } from "../src/devices.ts";
import { createKernel, type Kernel } from "../src/index.ts";
import { startCloudCp } from "./cloud-cp.ts";

const STAFF = { email: "credential-review@csi.example.cn", name: "测试管理员", roles: ["sysadmin" as const], password: "Staff2026secure" };
const EMAIL = "credential-review@example.cn";
const PASSWORD = "Lawyer2026secure";
const PHONE = "13900139678";

test("过期设备证书：密码完成身份认证但工作区保持锁定，短信恢复云端凭据并保留原加密工作区", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-device-credential-"));
  let cloudClockAdvance = 0;
  const cloud = await startCloudCp({ tenant: "ten_credential_unused", accountCa: true, cp: {
    now: () => Date.now() + cloudClockAdvance, devStaff: [STAFF], sms: { dryRunRevealAll: true },
  } });
  const headers = { "content-type": "application/json" };
  let kernel: Kernel | null = null;
  // sync：开着控制面同步循环启动（首轮退避重试与“首次登记”等待都在场，同安装包）
  const boot = async (o: { sync?: boolean } = {}) => createKernel({
    dataDir: dir,
    dbKey: "credential-review-encrypted-fixture-key",
    env: {
      ...process.env, ...cloud.env, ZR_FIRM_SLUG: undefined, ZR_USER_SLUG: undefined,
      ZR_INTERNAL_SECRET: "credential-review-internal-secret-2026", ZR_MODEL_PROVIDER: "upstream",
      ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_BACKUP_TIMER: "off",
      ...(o.sync ? { ZR_CONTROL_PLANE_SYNC_MS: "600000", ZR_MODEL_CATALOG_MS: "off" } : {}),
    },
  });

  try {
    const staffLogin = await fetch(`${cloud.base}/v1/auth/login`, { method: "POST", headers, body: JSON.stringify({ email: STAFF.email, password: STAFF.password, client: { platform: "web" } }) });
    assert.equal(staffLogin.status, 200);
    const { session_token } = await staffLogin.json() as { session_token: string };
    const staffHeaders = { ...headers, authorization: `Bearer ${session_token}` };
    const reauth = await fetch(`${cloud.base}/v1/auth/reauth`, { method: "POST", headers: staffHeaders, body: JSON.stringify({ password: STAFF.password }) });
    assert.equal(reauth.status, 200);
    const smsConfig = await fetch(`${cloud.base}/v1/ops/registration/sms`, { method: "PUT", headers: staffHeaders, body: JSON.stringify({ enabled: true, dry_run: true }) });
    assert.equal(smsConfig.status, 200);

    kernel = await boot();
    const restart = new Promise<void>((resolve) => kernel!.onBroadcast((event) => {
      if (event.type === "kernel.restart_for_identity") resolve();
    }));
    const registerSms = await kernel.invoke("account.sms_send", { phone: PHONE, purpose: "register" }) as { debug_code: string };
    await kernel.invoke("account.register", { email: EMAIL, name: "测试律师", password: PASSWORD, phone: PHONE, sms_code: registerSms.debug_code });
    await restart;
    await kernel.close();
    kernel = await boot();
    const initialSync = await kernel.invoke("control_plane.sync") as { report: { steps: Record<string, string> } };
    assert.equal(initialSync.report.steps.seat, "accepted");
    const matter = await kernel.invoke("matters.create", { title: "仅供回归测试的保密事项", stance: "原告", client_name: "甲方", counterparty: "乙方", consent_status: "not_required" }) as { matter: { matter_id: string } };
    assert.ok(matter.matter.matter_id);

    const keysDir = keysDirOf(kernel.config.workspaceDir);
    const row = kernel.db.get<{ device_id: string; cert_json: string }>("SELECT device_id, cert_json FROM devices WHERE member_id = ?", [kernel.identity.userId]);
    assert.ok(row);
    const original = JSON.parse(row.cert_json) as DeviceCertificate;
    const { signature: _signature, ...fields } = original;
    const old = issueDeviceCertificate(getFirmRootPrivateKey(keysDir).privateKeyPem, {
      ...fields, issuedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), expiresAt: new Date(Date.now() - 86_400_000).toISOString(),
    });
    kernel.db.run("UPDATE devices SET cert_json = ? WHERE device_id = ?", [JSON.stringify(old), row.device_id]);
    await kernel.close();
    kernel = await boot({ sync: true });
    assert.equal((await kernel.invoke("control_plane.sync") as typeof initialSync).report.steps.register, "cert_invalid");
    // 第 76 批（真实复现）：云端已明确拒绝登记时，账号接口不再等“首次登记”的 8 秒封顶
    const loginStarted = Date.now();
    const pending = await kernel.invoke("account.login", { email: EMAIL, password: PASSWORD }) as { ok: boolean; device_authorization?: { state: string; reason: string } };
    assert.ok(Date.now() - loginStarted < 4000, `重新验证的密码登录用了 ${Date.now() - loginStarted} 毫秒`);
    assert.equal(pending.ok, true);
    assert.deepEqual(pending.device_authorization, { state: "pending", reason: "device_recovery_sms_required" });
    assert.equal((await kernel.invoke("account.status") as Record<string, unknown>).logged_in, true);
    await assert.rejects(kernel.invoke("matters.list"), { code: "forbidden" });

    await kernel.close();
    kernel = await boot();
    assert.equal((await kernel.invoke("account.status") as Record<string, unknown>).login_required, false);
    await assert.rejects(kernel.invoke("matters.list"), { code: "forbidden" });

    // 推进测试服务时钟跨过短信重发间隔，短信仍经标准生成和消费流程。
    cloudClockAdvance = 61_000;
    const loginSms = await kernel.invoke("account.sms_send", { phone: PHONE, purpose: "login" }) as { debug_code: string };
    const recovered = await kernel.invoke("account.login", { phone: PHONE, sms_code: loginSms.debug_code }) as { reverified: boolean };
    assert.equal(recovered.reverified, true, JSON.stringify(recovered));
    const cloudCert = cloud.cp.ops.tenant(kernel.identity.tenantId)!.devices.get(row.device_id)!.cert;
    assert.equal(cloudCert.issuer, "account_ca");
    assert.equal(cloudCert.signPublicKeyPem, original.signPublicKeyPem);
    assert.equal(cloudCert.encPublicKeyPem, original.encPublicKeyPem);
    assert.equal(kernel.db.get<{ cert_json: string }>("SELECT cert_json FROM devices WHERE device_id = ?", [row.device_id])!.cert_json, JSON.stringify(old));
    assert.equal(JSON.parse(readFileSync(join(keysDir, "device-cloud-certificate.json"), "utf8")).format, "kwl-sealed/1");
    assert.match(JSON.stringify(await kernel.invoke("matters.list")), new RegExp(matter.matter.matter_id));

    await kernel.close();
    kernel = await boot();
    assert.equal((await kernel.invoke("control_plane.sync") as typeof initialSync).report.steps.register, "ok");
    await kernel.invoke("account.logout");
    await assert.rejects(kernel.invoke("matters.list"), { code: "forbidden" });
  } finally {
    await kernel?.close();
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

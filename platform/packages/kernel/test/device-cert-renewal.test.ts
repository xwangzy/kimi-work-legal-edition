// 第 76 批（D-362，独立复核 P1-1）：持有律所根的电脑自己续发本机证书。
// 原来证书满一年即被云端拒（cert_invalid），律师只能用短信恢复，换来的是账号签发的证书——律所根电脑专属的管理动作（设月度上限、团队管理）从此被拒。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { issueDeviceCertificate, type DeviceCertificate } from "@zr-legal/keys";
import { DEVICE_CERT_RENEW_BEFORE_MS, getFirmRootPrivateKey, keysDirOf, renewOwnDeviceCertificate } from "../src/devices.ts";
import { createKernel, type Kernel } from "../src/index.ts";
import { startCloudCp } from "./cloud-cp.ts";

const STAFF = { email: "cert-renewal@csi.example.cn", name: "测试管理员", roles: ["sysadmin" as const], password: "Staff2026secure" };
const EMAIL = "cert-renewal@example.cn";
const PASSWORD = "Lawyer2026secure";
const PHONE = "13900139612";

test("持有律所根的电脑：证书过期后启动即自己续发（同一编号与密钥），登记通过、不用短信、管理动作照常；未到续发期不动", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-cert-renewal-"));
  const cloud = await startCloudCp({ tenant: "ten_renewal_unused", accountCa: true, cp: { devStaff: [STAFF], sms: { dryRunRevealAll: true }, consoleMfa: "off" /* V55 G0①：这里验的是律师端，控制台两步验证由控制面自己的用例覆盖 */ } });
  const headers = { "content-type": "application/json" };
  let kernel: Kernel | null = null;
  const boot = async () => createKernel({
    dataDir: dir,
    dbKey: "cert-renewal-encrypted-fixture-key",
    env: {
      ...process.env, ...cloud.env, ZR_FIRM_SLUG: undefined, ZR_USER_SLUG: undefined,
      ZR_INTERNAL_SECRET: "cert-renewal-internal-secret-2026", ZR_MODEL_PROVIDER: "upstream",
      ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_BACKUP_TIMER: "off",
    },
  });
  try {
    const staffLogin = await fetch(`${cloud.base}/v1/auth/login`, { method: "POST", headers, body: JSON.stringify({ email: STAFF.email, password: STAFF.password, client: { platform: "web" } }) });
    const { session_token } = await staffLogin.json() as { session_token: string };
    const staffHeaders = { ...headers, authorization: `Bearer ${session_token}` };
    assert.equal((await fetch(`${cloud.base}/v1/auth/reauth`, { method: "POST", headers: staffHeaders, body: JSON.stringify({ password: STAFF.password }) })).status, 200);
    assert.equal((await fetch(`${cloud.base}/v1/ops/registration/sms`, { method: "PUT", headers: staffHeaders, body: JSON.stringify({ enabled: true, dry_run: true }) })).status, 200);

    kernel = await boot();
    const restart = new Promise<void>((resolve) => kernel!.onBroadcast((e) => {
      if (e.type === "kernel.restart_for_identity") resolve();
    }));
    const rs = await kernel.invoke("account.sms_send", { phone: PHONE, purpose: "register" }) as { debug_code: string };
    await kernel.invoke("account.register", { email: EMAIL, name: "测试律师", password: PASSWORD, phone: PHONE, sms_code: rs.debug_code });
    await restart;
    await kernel.close();
    kernel = await boot();
    assert.equal((await kernel.invoke("control_plane.sync") as { report: { steps: Record<string, string> } }).report.steps.register, "ok");
    const matter = await kernel.invoke("matters.create", { title: "续发证书回归用事项", stance: "原告", client_name: "甲方", counterparty: "乙方", consent_status: "not_required" }) as { matter: { matter_id: string } };

    const tid = kernel.identity.tenantId;
    const keysDir = keysDirOf(kernel.config.workspaceDir);
    const row = kernel.db.get<{ device_id: string; cert_json: string }>("SELECT device_id, cert_json FROM devices WHERE member_id = ?", [kernel.identity.userId])!;
    const current = JSON.parse(row.cert_json) as DeviceCertificate;
    assert.notEqual(current.issuer, "account_ca");

    // 未到续发期：不动（同一张证书、不留档）
    const ctx = { deviceId: row.device_id, memberId: kernel.identity.userId, cert: current, keys: { signPublicKeyPem: current.signPublicKeyPem, encPublicKeyPem: current.encPublicKeyPem } } as unknown as Parameters<typeof renewOwnDeviceCertificate>[2];
    assert.equal(renewOwnDeviceCertificate(kernel.db, keysDir, ctx), null);
    // 账号签发的证书不归本机律所根续发
    assert.equal(renewOwnDeviceCertificate(kernel.db, keysDir, { ...ctx, cert: { ...current, issuer: "account_ca" } } as typeof ctx, Date.parse(current.expiresAt)), null);
    // 公钥不是本机的：不续发
    assert.equal(renewOwnDeviceCertificate(kernel.db, keysDir, { ...ctx, keys: { ...ctx.keys, encPublicKeyPem: "x" } } as typeof ctx, Date.parse(current.expiresAt)), null);

    // 把本机证书换成已过期的（同一律所根签发、同一编号与密钥）
    const { signature: _s, ...fields } = current;
    const expired = issueDeviceCertificate(getFirmRootPrivateKey(keysDir).privateKeyPem, { ...fields, certId: `${fields.certId}_old`, issuedAt: new Date(Date.now() - 400 * 86_400_000).toISOString(), expiresAt: new Date(Date.now() - 86_400_000).toISOString() });
    kernel.db.run("UPDATE devices SET cert_json = ? WHERE device_id = ?", [JSON.stringify(expired), row.device_id]);
    await kernel.close();

    kernel = await boot();
    const renewed = JSON.parse(kernel.db.get<{ cert_json: string }>("SELECT cert_json FROM devices WHERE device_id = ?", [row.device_id])!.cert_json) as DeviceCertificate;
    assert.notEqual(renewed.signature, expired.signature);
    assert.equal(renewed.deviceId, expired.deviceId);
    assert.equal(renewed.memberId, expired.memberId);
    assert.equal(renewed.role, expired.role);
    assert.equal(renewed.signPublicKeyPem, expired.signPublicKeyPem);
    assert.equal(renewed.encPublicKeyPem, expired.encPublicKeyPem);
    assert.ok(Date.parse(renewed.expiresAt) - Date.now() > 360 * 86_400_000);
    // 旧证书留档：旧证书签过的历史仍可验签
    assert.ok(kernel.db.get("SELECT 1 AS x FROM device_cert_history WHERE device_id = ? AND cert_id = ?", [row.device_id, expired.certId]));

    // 不用短信：登记直接通过，云端记录仍是律所根签发的证书，管理动作照常
    assert.equal((await kernel.invoke("control_plane.sync") as { report: { steps: Record<string, string> } }).report.steps.register, "ok");
    assert.equal((await kernel.invoke("account.status") as Record<string, unknown>).login_required, false);
    const cloudCert = cloud.cp.ops.tenant(tid)!.devices.get(row.device_id)!.cert;
    assert.notEqual(cloudCert.issuer, "account_ca");
    assert.equal(cloudCert.signature, renewed.signature);
    await kernel.invoke("quota.set_cap", { monthly_cap_pct: 50 });
    assert.match(JSON.stringify(await kernel.invoke("matters.list")), new RegExp(matter.matter.matter_id));

    // 再启动一次：已续发、离到期远，不再续发
    await kernel.close();
    kernel = await boot();
    assert.equal(kernel.db.get<{ cert_json: string }>("SELECT cert_json FROM devices WHERE device_id = ?", [row.device_id])!.cert_json, JSON.stringify(renewed));

    // 续发期边界：到期前 30 天内续发
    const ctx2 = { ...ctx, cert: renewed } as typeof ctx;
    assert.equal(renewOwnDeviceCertificate(kernel.db, keysDir, ctx2, Date.parse(renewed.expiresAt) - DEVICE_CERT_RENEW_BEFORE_MS - 60_000), null);
    const due = renewOwnDeviceCertificate(kernel.db, keysDir, ctx2, Date.parse(renewed.expiresAt) - DEVICE_CERT_RENEW_BEFORE_MS + 60_000);
    assert.ok(due && due.signature !== renewed.signature);
  } finally {
    await kernel?.close();
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 第 75 批（V49，A1）：Mac“选不了模型”的根因与自愈。真实控制面（带账号设备签发钥）+ 真实内核，全程经闸门的控制面通道。
 *
 * 用户机器上的事实：老格式档案（无 device_id）按确定性编号 dev_<律所>_<成员> 签名，本机 device.json 从开通起没变；云端目录里同一编号
 * 挂着另一把公钥 → 每个设备签名请求都是 device_auth_signature_invalid；内核静默用 11-26 的缓存目录（任务入口只剩 K3），账号显示“已登录”。
 *
 * 本用例：
 * - 分叉：云端目录里 A 的同一编号换成另一把公钥（等价于另一个持有这家律所根、按同一编号起内核的实例登记了自己的钥）；
 * - 防再分叉：A 自己的登记不再“谁后登记谁赢”地把目录覆盖回来（也就不会反过来把另一个实例挤掉）——云端答 device_key_conflict；
 * - 如实：A 转入“这台电脑需要重新验证”（account.status.login_required、原因 device_reverify_required），models.list 带 problem，
 *   不写死、不补模型；
 * - 自愈：A 用密码（验证码同一条路）登录 → 内核带新会话 reverify 重新登记本机证书 → 云端目录换回 A 的公钥（本机密钥不变）→ 同步、目录恢复。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b75-device-reverify-secret-0123456789";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import type { Kernel } from "../src/index.ts";
import { ModelCatalogService, catalogErrorCode, catalogProblemText } from "../src/services/model-catalog.ts";
import { registerCodeOf } from "../src/control-plane/client.ts";

const PW = "Lawyer2026secure";
let cloud: CloudCp | null = null;
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  await cloud?.close();
});

async function boot(dir: string): Promise<Kernel> {
  const { createKernel } = await import("../src/index.ts");
  const env: Record<string, string | undefined> = { ...process.env, ...cloud!.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_BACKUP_TIMER: "off" };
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
const nextBroadcast = (k: Kernel, type: string) => new Promise<Record<string, unknown>>((resolve) => k.onBroadcast((m) => m.type === type && resolve(m)));

test("设备签名与云端分叉：不再静默覆盖、如实转入“需要重新验证”、模型目录如实报原因；验证码 / 密码重新验证后自愈", { timeout: 300_000 }, async () => {
  cloud = await startCloudCp({ tenant: "b75seed", accountCa: true });
  const dir = mkdtempSync(join(tmpdir(), "kwl-b75-"));
  let k = await boot(dir);
  const ra = nextBroadcast(k, "kernel.restart_for_identity");
  await k.invoke("account.register", { email: "a-b75@example.cn", password: PW, name: "甲律师" });
  await ra;
  await close(k);
  k = await boot(dir);
  assert.equal(((await k.invoke("control_plane.sync")) as any).report.steps.seat, "accepted");
  const st = (await k.invoke("kernel.status")) as any;
  const tid = st.tenant_id as string;
  const t = cloud.cp.ops.tenant(tid)!;
  const live = [...t.devices.values()].filter((d) => !d.revoked_at);
  assert.equal(live.length, 1, "创始电脑一台");
  const dev = live[0]!;
  const myPub = dev.cert.signPublicKeyPem;
  const okList = (await k.invoke("models.list", { scope: "task", refresh: true })) as any;
  assert.equal(okList.problem, undefined, "取到目录时没有 problem");
  const before = okList.models.map((m: any) => m.id);

  // ── 分叉：云端目录里同一编号挂上另一把公钥 ──
  const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
  t.devices.set(dev.cert.deviceId, { ...dev, cert: { ...dev.cert, signPublicKeyPem: other, signature: `${dev.cert.signature}x` } });

  // 修复前：每个签名请求 device_auth_signature_invalid、account.status 仍“已登录”、models.list 不报任何问题（用户机器上的样子）
  // 修复后：A 的登记不覆盖目录（device_key_conflict），转入“需要重新验证”
  const lr = nextBroadcast(k, "account.login_required");
  const sync1 = (await k.invoke("control_plane.sync")) as any;
  assert.equal(sync1.report.steps.register, "device_key_conflict", JSON.stringify(sync1.report.steps));
  assert.equal(t.devices.get(dev.cert.deviceId)!.cert.signPublicKeyPem, other, "云端目录没有被这台电脑静默改回（不会反过来挤掉另一个实例）");
  assert.equal(((await lr) as any).reason, "device_reverify_required");
  const s1 = (await k.invoke("account.status")) as any;
  assert.equal(s1.login_required, true);
  assert.equal(s1.reason, "device_reverify_required");
  assert.match(String(s1.message), /重新验证/);
  const bad = (await k.invoke("models.list", { scope: "task", refresh: true })) as any;
  assert.ok(bad.problem, "目录没更新成功要如实给出");
  assert.equal(bad.problem.code, "device_reverify_required");
  assert.match(bad.problem.text, /这台电脑在云端的验证已失效/);
  assert.deepEqual(bad.models.map((m: any) => m.id), before, "列表内容不变：不写死、不补模型");

  // ── 自愈：本人登录（不签名重试拿新会话）→ reverify 重新登记 → 云端目录换回本机公钥 ──
  const r = (await k.invoke("account.login", { email: "a-b75@example.cn", password: PW })) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.reverified, true);
  assert.equal(t.devices.get(dev.cert.deviceId)!.cert.signPublicKeyPem, myPub, "云端目录换回这台电脑的公钥（本机密钥不变）");
  const s2 = (await k.invoke("account.status")) as any;
  assert.equal(s2.logged_in, true, JSON.stringify(s2));
  assert.equal(s2.login_required, false);
  const sync2 = (await k.invoke("control_plane.sync")) as any;
  assert.equal(sync2.report.steps.register, "ok", JSON.stringify(sync2.report.steps));
  assert.ok(["accepted", "valid", "unchanged"].includes(sync2.report.steps.seat), JSON.stringify(sync2.report.steps));
  const good = (await k.invoke("models.list", { scope: "task", refresh: true })) as any;
  assert.equal(good.problem, undefined, JSON.stringify(good.problem));
  assert.equal(good.source, "cloud");

  // ── 云端：同一编号换钥而没有新会话 + reverify → 一律 409（只用证书自带公钥核签名就覆盖的旧口径已去掉）──
  t.devices.set(dev.cert.deviceId, { ...t.devices.get(dev.cert.deviceId)!, cert: { ...dev.cert, signPublicKeyPem: other, signature: `${dev.cert.signature}y` } });
  const sync3 = (await k.invoke("control_plane.sync")) as any;
  assert.equal(sync3.report.steps.register, "device_key_conflict");
  await close(k);
});

test("模型目录：取失败如实记原因（成功即清除），说明区分“要重新验证这台电脑”与“暂时连不上”；登记失败代码进日志", () => {
  let fail: unknown = Object.assign(new Error("x"), { code: "cp_unreachable" });
  const svc = new ModelCatalogService({ pull: async () => { if (fail) throw fail; return { ok: 1 }; }, open: () => null, tenantId: "ten_x", cacheFile: null, now: () => Date.parse("2026-12-03T04:00:00Z") });
  assert.equal(svc.problem(), null);
  return svc.refresh("manual").then(async (r) => {
    assert.equal(r, "failed");
    assert.deepEqual(svc.problem(), { code: "cp_unreachable", at: "2026-12-03T04:00:00.000Z", cached_at: null });
    assert.match(catalogProblemText("cp_unreachable", null), /暂时连不上云端.*内置的默认列表/);
    assert.match(catalogProblemText("device_auth_signature_invalid", "2026-11-26T07:06:18.000Z"), /验证已失效.*11月26日取到的版本.*重新验证/);
    assert.equal(catalogErrorCode("enroll:root_already_enrolled"), "root_already_enrolled");
    assert.equal(catalogErrorCode("Some Message!"), "fetch_failed");
    assert.equal(registerCodeOf("device_auth_signature_invalid"), "device_auth_signature_invalid");
    assert.equal(registerCodeOf("error:socket hang up"), "error");
    // 验签不过的答复算“取到了但不合格”：原因写 catalog_invalid
    fail = null;
    assert.equal(await svc.refresh("manual"), "invalid");
    assert.equal(svc.problem()?.code, "catalog_invalid");
  });
});

test("旧云端（登记仍会被拒、只回签名不符）：自上次登记成功以来累计 2 次 device_auth_signature_invalid 才判定，一次不判；登记成功清零", async () => {
  const { ControlPlaneClient } = await import("../src/control-plane/client.ts");
  const { SoftwareSigner } = await import("@zr-legal/keys");
  const priv = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  let answer: { status: number; body: string } = { status: 401, body: JSON.stringify({ error: { code: "device_auth_signature_invalid" } }) };
  const broken: string[] = [];
  const c = new ControlPlaneClient({
    tenantId: "ten_x",
    device: { deviceId: "dev_x_x", cert: {} as any, signer: new SoftwareSigner(priv) as any },
    gov: {} as any,
    relay: async () => ({ ok: true, status: answer.status, body: answer.body }),
    onDeviceAuthBroken: (code: string) => broken.push(code),
  } as any);
  await c.request("GET", "/v1/models");
  assert.deepEqual(broken, [], "一次不判（可能正赶上换钥的瞬间）");
  await c.request("GET", "/v1/policy");
  assert.deepEqual(broken, ["device_auth_signature_invalid"]);
  // 时钟偏差、重放各有代码，不算
  answer = { status: 401, body: JSON.stringify({ error: { code: "device_auth_stale", server_time: new Date().toISOString() } }) };
  broken.length = 0;
  await c.request("GET", "/v1/models").catch(() => undefined);
  assert.deepEqual(broken, []);
  // 登记成功 → 清零：之后又一次签名不符不立即判
  answer = { status: 200, body: JSON.stringify({ ok: true }) };
  assert.deepEqual(await c.reverifyDevice("kws1.ses_x.y"), { ok: true });
  answer = { status: 401, body: JSON.stringify({ error: { code: "device_auth_signature_invalid" } }) };
  await c.request("GET", "/v1/models");
  assert.deepEqual(broken, []);
  // 登记被拒为“同一编号换钥须重新验证”：当场判定
  answer = { status: 409, body: JSON.stringify({ error: { code: "device_key_conflict" } }) };
  assert.deepEqual(await c.reverifyDevice("kws1.ses_x.y"), { ok: false, code: "device_key_conflict" });
  assert.deepEqual(broken, ["device_key_conflict"]);
});

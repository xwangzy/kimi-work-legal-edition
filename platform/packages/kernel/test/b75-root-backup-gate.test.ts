/**
 * 第 75 批（V49）S-3 方案 A + S-4 的内核部分：
 * - 持有律所根的电脑没导出过整机恢复包：开通“同事之间同步”被拒（409 firm_root_backup_required），规则不变；导出后照常开通；
 * - 设备登记（每次同步都会登记）带“持根上报”：律所根签名 + 导出份数（只有计数）；控制面验签后记进设备记录，运营控制台按它判定风险；
 * - 不持根的电脑不报、不拦。
 * 真实控制面（进程内回环端口），不打桩。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { exportRootBackup, makeKernel, type TestKernel } from "./helpers.ts";
import type { Kernel } from "../src/index.ts";

const clouds: CloudCp[] = [];
const kernels: Kernel[] = [];
after(async () => {
  for (const k of kernels) await k.close().catch(() => {});
  for (const c of clouds) await c.close().catch(() => {});
});

const fault = (code: string, reason?: string) => (e: any) => {
  assert.equal(e?.code, code, `${e?.code}：${e?.message}`);
  if (reason) assert.equal(e?.detail?.reason, reason, JSON.stringify(e?.detail));
  return true;
};

test("S-3A：持根电脑没导出整机恢复包——开通被拒且规则不变；导出后开通；控制面记下持根与导出份数（0 → 1）", { timeout: 300_000 }, async () => {
  const F = "b75g-firm";
  const c = await startCloudCp({ tenant: `ten_${F}` });
  clouds.push(c);
  const k: TestKernel = await makeKernel({ ...c.env, ZR_MODEL_PROVIDER: "upstream" }, F);
  kernels.push(k.kernel);
  assert.equal((await k.inv("control_plane.sync")).report.ok, true);
  const devId = (await k.inv("devices.list")).my_device_id as string;
  const rec = () => c.cp.ops.tenant(`ten_${F}`)!.devices.get(devId)!;

  // 持根、没导出：控制面知道“这台电脑握着律所根、导出 0 份”
  assert.deepEqual((await k.inv("backup.status")).firm_root, { held: true, packaged_at: null });
  assert.equal(rec().root_held?.packaged, 0, JSON.stringify(rec().root_held));

  // 开通被拒：如实说先导出整机恢复包；规则不变
  const before = await k.inv("firm_policy.share_relay_status");
  assert.equal(before.state, "not_allowed");
  await assert.rejects(k.inv("firm_policy.share_relay_enable"), (e: any) => fault("conflict", "firm_root_backup_required")(e) && /导出整机恢复包/.test(e.message) && /律所根只在这台电脑上/.test(e.message));
  const still = await k.inv("firm_policy.share_relay_status");
  assert.deepEqual([still.state, still.pending], ["not_allowed", null], "被拒时不起草、不签");

  // 导出后：本机记下导出时刻；下次同步控制面记 1 份；开通照常
  assert.equal(await exportRootBackup(k), true);
  assert.equal(await exportRootBackup(k), false, "已导出过：不再导出");
  assert.equal((await k.inv("control_plane.sync")).report.ok, true);
  assert.equal(rec().root_held?.packaged, 1);
  const en = await k.inv("firm_policy.share_relay_enable");
  assert.deepEqual([en.published, en.state], [true, "allowed"], JSON.stringify(en));
});

test("S-3A：不持根的管理员电脑不拦、不上报持根；持根那台照常上报", { timeout: 300_000 }, async () => {
  const F = "b75h-firm";
  const c = await startCloudCp({ tenant: `ten_${F}` });
  clouds.push(c);
  const kA: TestKernel = await makeKernel({ ...c.env, ZR_MODEL_PROVIDER: "upstream" }, F);
  kernels.push(kA.kernel);
  assert.equal((await kA.inv("control_plane.sync")).report.ok, true);
  // 第二台电脑：先带上律所根完成登记（模拟持根管理员电脑），再拿掉律所根——之后它就是“不持根的管理员电脑”
  const ws = mkdtempSync(join(tmpdir(), "kwl-b75h-bob-"));
  mkdirSync(join(ws, F, "keys"), { recursive: true });
  const rootFile = join(ws, F, "keys", "firm-root.json");
  copyFileSync(join(kA.dir, F, "keys", "firm-root.json"), rootFile);
  const { createKernel } = await import("../src/index.ts");
  const kb = await createKernel({ dataDir: ws, firmSlug: F, userSlug: "bob", env: { ...process.env, ...c.env, ZR_MODEL_PROVIDER: "upstream" } });
  kernels.push(kb);
  const invB = (m: string, p?: unknown) => kb.invoke(m, p) as Promise<any>;
  assert.equal((await invB("control_plane.sync")).report.ok, true);
  const devB = (await invB("devices.list")).my_device_id as string;
  const recB = () => c.cp.ops.tenant(`ten_${F}`)!.devices.get(devB)!;
  assert.equal(recB().root_held?.packaged, 0, "带着律所根时上报");
  assert.ok(readFileSync(rootFile).length > 0);
  rmSync(rootFile);
  assert.deepEqual((await invB("backup.status")).firm_root, { held: false, packaged_at: null });
  assert.equal((await invB("control_plane.sync")).report.ok, true);
  assert.equal(recB().root_held, undefined, "拿掉律所根后不再上报：控制面清掉这台的持根记录");
  // 不持根：开通不因备份拦（团队版门限 1，一步发布）
  const en = await invB("firm_policy.share_relay_enable");
  assert.deepEqual([en.published, en.state], [true, "allowed"], JSON.stringify(en));
});

test("源码：门只包“开通”，续期不拦；登记与复核两处请求体都带持根上报；上报只有份数与签名", () => {
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(src, /api\["firm_policy\.share_relay_enable"\] = async \(p, id\) => \{\s*const fr = firmRootBackup\(\);/);
  assert.doesNotMatch(src, /api\["firm_policy\.share_relay_renew"\] = async \(p, id\) => \{\s*const fr = firmRootBackup/);
  assert.match(src, /reason: "firm_root_backup_required"/);
  const cli = readFileSync(new URL("../src/control-plane/client.ts", import.meta.url), "utf8");
  assert.equal((cli.match(/\.\.\.\(fr \? \{ firm_root: fr \} : \{\}\)/g) ?? []).length, 2, "register 与 reverifyDevice 两处");
  assert.match(cli, /firmRootReport\?: \(\) => \{ packaged: number; sig: string \} \| null/);
});

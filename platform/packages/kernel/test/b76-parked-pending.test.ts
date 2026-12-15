/**
 * 第 76 批（D-351，对抗式审查 R2-F1）：等批准的申请属于发起它的账号——共用电脑上别人接手后，不在别人面前显示、不被自动取回；
 * 申请人本人再登录时取回（已批准即按本人身份打开）。
 *
 * 修复前（基线 a1098d8f）：P 在共用电脑上等批准；Z 回来登录回自己的档案，P 的申请原样留在数据根下；P 的管理员批准后，
 * Z 换新账号 Q 而交接没走完 → 下次待激活启动时激活页显示 P 的姓名与核对码，15 秒定时器取回批准、写 P 的激活记录并重启——
 * 下一次启动这台电脑就是“已登录的 P”。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b76-parked-pending-secret-0123456789";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, renameSync, utimesSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import type { Kernel } from "../src/index.ts";

const PW = "Lawyer2026secure";
const clouds: CloudCp[] = [];
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  for (const c of clouds) await c.close();
});
async function boot(cloud: CloudCp, dir: string, o: { keySlot?: "legacy" | "pending" | "profile"; handoff?: unknown } = {}): Promise<Kernel> {
  const { createKernel } = await import("../src/index.ts");
  const env: Record<string, string | undefined> = { ...process.env, ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_SESSION_CHECK_MS: "off", ZR_BACKUP_TIMER: "off" };
  delete env.ZR_FIRM_SLUG;
  delete env.ZR_USER_SLUG;
  delete env.ZR_SEAT_TOKEN;
  const k = await createKernel({ dataDir: dir, env: env as NodeJS.ProcessEnv, ...(o.keySlot ? { keySlot: o.keySlot } : {}), ...(o.handoff ? { handoff: o.handoff } : {}) });
  open.push(k);
  return k;
}
async function close(k: Kernel): Promise<void> {
  await k.close();
  open.splice(open.indexOf(k), 1);
}
const inv = (k: Kernel, m: string, a?: unknown): Promise<any> => (k as any).invoke(m, a) as Promise<any>;
const nextBroadcast = (k: Kernel, type: string) => new Promise<any>((resolve) => (k as any).onBroadcast((m: any) => m.type === type && resolve(m)));
async function founder(cloud: CloudCp, dir: string, email: string, name: string): Promise<Kernel> {
  let k = await boot(cloud, dir);
  const r = nextBroadcast(k, "kernel.restart_for_identity");
  await inv(k, "account.register", { email, password: PW, name });
  await r;
  await close(k);
  k = await boot(cloud, dir);
  assert.equal((await inv(k, "control_plane.sync")).report.steps.seat, "accepted");
  return k;
}
const parkedFiles = (dir: string) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "onboarding-parked.json")))
    .map((e) => join(dir, e.name, "onboarding-parked.json"));

test("别人接手后 P 的申请不显示、不自动取回；P 本人回来登录即按已批准打开", { timeout: 300_000 }, async () => {
  const cloud = await startCloudCp({ tenant: "b76park", accountCa: false });
  clouds.push(cloud);
  const dirP = mkdtempSync(join(tmpdir(), "kwl-b76-p-"));
  const p = await founder(cloud, dirP, "p-b76@example.cn", "丙律师");
  cloud.cp.ops.account("p-b76@example.cn")!.device_limit = 2;
  const dirC = mkdtempSync(join(tmpdir(), "kwl-b76-c-"));
  let c = await founder(cloud, dirC, "z-b76@example.cn", "丁律师");
  const stZ0 = await inv(c, "kernel.status");
  await inv(c, "account.logout", {});
  // P 在共用电脑上登录 → 待激活内核为 P 提交“等批准”
  let sw = nextBroadcast(c, "kernel.switch_profile");
  const r = await inv(c, "account.login", { email: "p-b76@example.cn", password: PW });
  assert.deepEqual([r.switched, r.enrolling], [true, true], JSON.stringify(r));
  const h1 = (await sw).handoff;
  await close(c);
  c = await boot(cloud, dirC, { keySlot: "pending", handoff: h1 });
  let st: any = null;
  for (let i = 0; i < 100; i++) {
    st = await inv(c, "onboarding.status");
    if (st?.mode === "member_pending" || (st?.handoff && st.handoff.next !== "working")) break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(st.mode, "member_pending", JSON.stringify(st));
  const checkCode = st.check_code;
  // Z 回来登录回自己的档案 → P 的申请移进 P 自己的工作区
  sw = nextBroadcast(c, "kernel.switch_profile");
  const rz = await inv(c, "account.login", { email: "z-b76@example.cn", password: PW });
  assert.equal(rz.next, "switch", JSON.stringify(rz));
  const h2 = (await sw).handoff;
  await close(c);
  assert.equal(existsSync(join(dirC, "onboarding.json")), false, "数据根下不再留着 P 的申请");
  assert.equal(parkedFiles(dirC).length, 1, "移进了 P 自己的工作区");
  c = await boot(cloud, dirC, { handoff: h2 });
  const stZ = await inv(c, "kernel.status");
  assert.equal(stZ.account.logged_in, true);
  assert.equal(stZ.tenant_id, stZ0.tenant_id);
  // P 的管理员批准
  const list = await inv(p, "members.list");
  const jr = list.join_requests.find((x: any) => x.via === "account");
  assert.ok(jr, JSON.stringify(list.join_requests));
  await inv(p, "members.approve", { join_request_id: jr.id, check_code: String(checkCode).replace(/ /g, ""), verified_how: "in_person" });
  // Z 换新账号 Q，交接没走完（应用被关）→ 下次启动待激活、没有交接
  const regQ = await fetch(`${cloud.base}/v1/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "q-b76@example.cn", password: PW, name: "戊律师", client: { platform: "web" } }) });
  assert.equal(regQ.status, 200);
  await inv(c, "account.logout", {});
  sw = nextBroadcast(c, "kernel.switch_profile");
  const rq = await inv(c, "account.login", { email: "q-b76@example.cn", password: PW });
  assert.equal(rq.switched, true);
  await sw;
  await close(c);
  assert.ok(!existsSync(join(dirC, "activation.json")));
  c = await boot(cloud, dirC, { keySlot: "pending" });
  const shown = await inv(c, "onboarding.status");
  assert.notEqual(shown.mode, "member_pending", JSON.stringify(shown));
  assert.equal(JSON.stringify(shown).includes("丙律师"), false, "激活页不显示 P 的姓名");
  assert.equal(JSON.stringify(shown).includes(String(checkCode)), false, "也不显示 P 的核对码");
  // 定时器 / 界面再取结果都不会把这台电脑开成 P
  await inv(c, "onboarding.check").catch(() => null);
  await new Promise((res) => setTimeout(res, 500));
  assert.equal(existsSync(join(dirC, "activation.json")), false, "没有写 P 的激活记录");
  // P 本人回来，在激活页登录 → 取回申请，管理员已批准 → 按 P 的身份打开（不必再批一次）
  const back = nextBroadcast(c, "kernel.restart_for_identity");
  const rp = await inv(c, "account.login", { email: "p-b76@example.cn", password: PW });
  assert.equal(rp.next, "restart", JSON.stringify(rp));
  assert.equal(rp.via_account, true, "账号新电脑入组（界面据此不写“开通”）");
  await back;
  await close(c);
  assert.equal(parkedFiles(dirC).length, 0);
  c = await boot(cloud, dirC, { keySlot: "profile" });
  const stP = await inv(c, "kernel.status");
  assert.equal(stP.account.logged_in, true);
  assert.equal(stP.account.email, "p-b76@example.cn");
  // 第 76 批第四轮评分 9-10：取回已批准的申请（登录路径）后，打开前照样要比对团队识别码——号码与管理员电脑上的一致；点“一致，打开”后清掉
  const adminCode = (await inv(p, "members.list")).firm_check_code;
  assert.equal(stP.join_confirm?.firm_check_code, adminCode, JSON.stringify(stP.join_confirm));
  assert.deepEqual(await inv(c, "onboarding.confirm_join"), { ok: true, cleared: true });
  assert.equal((await inv(c, "kernel.status")).join_confirm, null);
  assert.deepEqual(await inv(c, "onboarding.confirm_join"), { ok: true, cleared: false }, "再点一次不报错");
  assert.ok(c.db.get(`SELECT 1 AS x FROM audit_events WHERE action = 'device.join_firm_code_confirmed'`), "记操作记录");
  await close(c);
  await close(p);
});

test("升级前留下的旧状态：申请之后别的档案又被用过——待激活启动时移走，不在别人面前显示", { timeout: 300_000 }, async () => {
  const cloud = await startCloudCp({ tenant: "b76stale", accountCa: false });
  clouds.push(cloud);
  const dirP = mkdtempSync(join(tmpdir(), "kwl-b76-sp-"));
  const p = await founder(cloud, dirP, "p2-b76@example.cn", "己律师");
  cloud.cp.ops.account("p2-b76@example.cn")!.device_limit = 2;
  const dirC = mkdtempSync(join(tmpdir(), "kwl-b76-sc-"));
  let c = await founder(cloud, dirC, "z2-b76@example.cn", "庚律师");
  await inv(c, "account.logout", {});
  let sw = nextBroadcast(c, "kernel.switch_profile");
  await inv(c, "account.login", { email: "p2-b76@example.cn", password: PW });
  const h1 = (await sw).handoff;
  await close(c);
  c = await boot(cloud, dirC, { keySlot: "pending", handoff: h1 });
  for (let i = 0; i < 100; i++) {
    const st = await inv(c, "onboarding.status");
    if (st?.mode === "member_pending") break;
    await new Promise((res) => setTimeout(res, 100));
  }
  await close(c);
  // 模拟升级前：申请记录仍在数据根下（旧版不移走），之后 Z 的档案又被用过（账本更新时间晚于申请时间）
  const rec = JSON.parse(readFileSync(join(dirC, "onboarding.json"), "utf8"));
  rec.created_at = new Date(Date.now() - 3600_000).toISOString();
  writeFileSync(join(dirC, "onboarding.json"), JSON.stringify(rec));
  const zWs = readdirSync(dirC, { withFileTypes: true }).find((e) => e.isDirectory() && existsSync(join(dirC, e.name, "ledger.db")))!.name;
  const t = new Date();
  utimesSync(join(dirC, zWs, "ledger.db"), t, t);
  c = await boot(cloud, dirC, { keySlot: "pending" });
  const shown = await inv(c, "onboarding.status");
  assert.notEqual(shown.mode, "member_pending", JSON.stringify(shown));
  assert.equal(JSON.stringify(shown).includes("己律师"), false);
  assert.equal(existsSync(join(dirC, "onboarding.json")), false);
  assert.equal(parkedFiles(dirC).length, 1);
  await close(c);
  // 对照：申请人自己重启应用（期间没有别的档案被用过）——照常等批准
  const parked = parkedFiles(dirC)[0]!;
  const fresh = JSON.parse(readFileSync(parked, "utf8"));
  fresh.created_at = new Date(Date.now() + 120_000).toISOString();
  writeFileSync(parked, JSON.stringify(fresh));
  renameSync(parked, join(dirC, "onboarding.json"));
  c = await boot(cloud, dirC, { keySlot: "pending" });
  const own = await inv(c, "onboarding.status");
  assert.equal(own.mode, "member_pending", "申请人自己的等批准不受影响");
  await close(c);
  await close(p);
});

test("第三轮评分 9-4：P 的申请留给本人后 Z 接着用这台电脑（Z 的档案在申请之后被写过）；管理员批准；Z 退出登录、换 P 登录（交接路径）——取回已批准的申请按 P 打开，不另起新申请", { timeout: 300_000 }, async () => {
  const cloud = await startCloudCp({ tenant: "b76park3", accountCa: false });
  clouds.push(cloud);
  const dirP = mkdtempSync(join(tmpdir(), "kwl-b76-p3-"));
  const p = await founder(cloud, dirP, "p3-b76@example.cn", "辛律师");
  cloud.cp.ops.account("p3-b76@example.cn")!.device_limit = 3;
  const dirC = mkdtempSync(join(tmpdir(), "kwl-b76-c3-"));
  let c = await founder(cloud, dirC, "z3-b76@example.cn", "壬律师");
  await inv(c, "account.logout", {});
  // P 在共用电脑上登录 → 等批准
  let sw = nextBroadcast(c, "kernel.switch_profile");
  await inv(c, "account.login", { email: "p3-b76@example.cn", password: PW });
  const h1 = (await sw).handoff;
  await close(c);
  c = await boot(cloud, dirC, { keySlot: "pending", handoff: h1 });
  let st: any = null;
  for (let i = 0; i < 100; i++) {
    st = await inv(c, "onboarding.status");
    if (st?.mode === "member_pending") break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(st.mode, "member_pending", JSON.stringify(st));
  const checkCode = String(st.check_code).replace(/ /g, "");
  // Z 回来登录回自己的档案（P 的申请移进 P 自己的工作区）
  sw = nextBroadcast(c, "kernel.switch_profile");
  assert.equal((await inv(c, "account.login", { email: "z3-b76@example.cn", password: PW })).next, "switch");
  const h2 = (await sw).handoff;
  await close(c);
  c = await boot(cloud, dirC, { handoff: h2 });
  assert.equal((await inv(c, "kernel.status")).account.logged_in, true);
  // 时间过去：P 的申请是一小时前的，Z 的档案之后又被写过（D-351 的场景里总是这样）
  const parked = parkedFiles(dirC)[0]!;
  const rec = JSON.parse(readFileSync(parked, "utf8"));
  rec.created_at = new Date(Date.now() - 3600_000).toISOString();
  writeFileSync(parked, JSON.stringify(rec));
  const zWs = readdirSync(dirC, { withFileTypes: true }).find((e) => e.isDirectory() && existsSync(join(dirC, e.name, "ledger.db")))!.name;
  utimesSync(join(dirC, zWs, "ledger.db"), new Date(), new Date());
  // P 的管理员批准
  const jr = (await inv(p, "members.list")).join_requests.find((x: any) => x.via === "account");
  assert.ok(jr);
  await inv(p, "members.approve", { join_request_id: jr.id, check_code: checkCode, verified_how: "in_person" });
  const t = cloud.cp.ops.tenant((await inv(p, "kernel.status")).tenant_id)!;
  const before = [...t.joinRequests.values()].length;
  // Z 退出登录 → “换个账号”用 P 登录（交接到待激活内核）
  await inv(c, "account.logout", {});
  sw = nextBroadcast(c, "kernel.switch_profile");
  const rp = await inv(c, "account.login", { email: "p3-b76@example.cn", password: PW });
  assert.equal(rp.switched, true, JSON.stringify(rp));
  const h3 = (await sw).handoff;
  await close(c);
  c = await boot(cloud, dirC, { keySlot: "pending", handoff: h3 });
  let hs: any = null;
  for (let i = 0; i < 100; i++) {
    hs = await inv(c, "onboarding.status");
    if (hs?.handoff && hs.handoff.next !== "working") break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(hs?.handoff?.next, "restart", `取回已批准的申请：${JSON.stringify(hs)}`);
  assert.equal([...t.joinRequests.values()].length, before, "没有另起新申请（管理员不必再批一次）");
  assert.equal(parkedFiles(dirC).length, 0, "暂存已取回");
  await close(c);
  // 第 76 批第四轮评分 9-10：交接路径上内核 300 ms 后就按新身份重启，界面可能来不及显示核对页——标记在新工作区里，重启后照样先核对
  c = await boot(cloud, dirC, { keySlot: "profile" });
  const stP3 = await inv(c, "kernel.status");
  assert.equal(stP3.account.logged_in, true);
  assert.equal(stP3.join_confirm?.firm_check_code, (await inv(p, "members.list")).firm_check_code, JSON.stringify(stP3.join_confirm));
  await close(c);
  await close(p);
});

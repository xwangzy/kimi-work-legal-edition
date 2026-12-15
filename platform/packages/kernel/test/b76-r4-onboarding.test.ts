/**
 * 第 76 批（独立审查 R4-05 / R4-09 / R4-13 第 3 条）：等批准的申请属于发起它的账号（与 D-351 同一原则）。
 *
 * - R4-05：申请人 P 在别人（Z）的档案里“登录别的账号”回来（交接给待激活内核）——取回他暂存的申请（已批准即按 P 打开），
 *   不另起一次登记（原来另起新编号，已批准的那台用不上，暂存成了孤儿）。
 * - R4-09：取回批准结果等云端期间，Z 登录回自己的档案把 P 的申请移走——返回后不得再按开头读到的那份写 P 的激活记录
 *   （否则 Z 面前这台电脑下次启动就是“已登录的 P”，P 的暂存也因 join-pending 被删而取不回）。
 * - R4-13 第 3 条：等批准期间别的账号 Q 登录并确认“继续”——不再替 P 撤回云端申请，而是把它留给 P 本人（移进 P 的工作区）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b76-r4-onboarding-secret-0123456789";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import type { Kernel } from "../src/index.ts";

const PW = "Lawyer2026secure";
const clouds: CloudCp[] = [];
const servers: Server[] = [];
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  for (const c of clouds) await c.close();
  for (const s of servers) await new Promise((r) => s.close(() => r(null)));
});
async function boot(cloud: CloudCp, dir: string, o: { keySlot?: "legacy" | "pending" | "profile"; handoff?: unknown; cpBase?: string } = {}): Promise<Kernel> {
  const { createKernel } = await import("../src/index.ts");
  const env: Record<string, string | undefined> = { ...process.env, ...cloud.env, ...(o.cpBase ? { ZR_CONTROL_PLANE_BASE: o.cpBase } : {}), ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_SESSION_CHECK_MS: "off", ZR_BACKUP_TIMER: "off" };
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
const joinPendingFiles = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true }) as string[]).filter((f) => String(f).endsWith("join-pending.json")).map((f) => join(dir, String(f)));
async function waitPending(c: Kernel, untilHandoffDone = false): Promise<any> {
  let st: any = null;
  for (let i = 0; i < 150; i++) {
    st = await inv(c, "onboarding.status");
    if (st?.handoff && st.handoff.next !== "working") break;
    if (!untilHandoffDone && st?.mode === "member_pending") break;
    await new Promise((res) => setTimeout(res, 100));
  }
  return st;
}

/** 共用电脑 C：Z 已有档案并退出；P 在 C 上登录 → 交接给待激活内核 → P 等批准。返回待激活内核与核对码。 */
async function pOnShared(cloud: CloudCp, tag: string, cpBase?: string) {
  const dirP = mkdtempSync(join(tmpdir(), `kwl-${tag}-p-`));
  const p = await founder(cloud, dirP, `p-${tag}@example.cn`, "丙律师");
  cloud.cp.ops.account(`p-${tag}@example.cn`)!.device_limit = 2;
  const dirC = mkdtempSync(join(tmpdir(), `kwl-${tag}-c-`));
  let c = await founder(cloud, dirC, `z-${tag}@example.cn`, "丁律师");
  await inv(c, "account.logout", {});
  const sw = nextBroadcast(c, "kernel.switch_profile");
  await inv(c, "account.login", { email: `p-${tag}@example.cn`, password: PW });
  const h1 = (await sw).handoff;
  await close(c);
  c = await boot(cloud, dirC, { keySlot: "pending", handoff: h1, ...(cpBase ? { cpBase } : {}) });
  const st = await waitPending(c);
  assert.equal(st.mode, "member_pending", JSON.stringify(st));
  return { p, c, dirC, checkCode: String(st.check_code) };
}
async function approve(p: Kernel, checkCode: string): Promise<void> {
  const list = await inv(p, "members.list");
  const jr = list.join_requests.find((x: any) => x.via === "account");
  assert.ok(jr, JSON.stringify(list.join_requests));
  await inv(p, "members.approve", { join_request_id: jr.id, check_code: checkCode.replace(/ /g, ""), verified_how: "in_person" });
}

test("R4-05：P 在 Z 的档案里“登录别的账号”回来——取回已批准的暂存申请、按 P 打开，不另起一次登记", { timeout: 300_000 }, async () => {
  const cloud = await startCloudCp({ tenant: "r4hand", accountCa: false });
  clouds.push(cloud);
  let { p, c, dirC, checkCode } = await pOnShared(cloud, "r4hand");
  // Z 回来登录回自己的档案 → P 的申请移进 P 的工作区
  let sw = nextBroadcast(c, "kernel.switch_profile");
  await inv(c, "account.login", { email: "z-r4hand@example.cn", password: PW });
  const h2 = (await sw).handoff;
  await close(c);
  assert.equal(parkedFiles(dirC).length, 1);
  c = await boot(cloud, dirC, { handoff: h2 });
  await approve(p, checkCode);
  // P 回来：在 Z 的档案里退出、登录 P（交接给待激活内核）
  await inv(c, "account.logout", {});
  sw = nextBroadcast(c, "kernel.switch_profile");
  await inv(c, "account.login", { email: "p-r4hand@example.cn", password: PW });
  const h3 = (await sw).handoff;
  await close(c);
  c = await boot(cloud, dirC, { keySlot: "pending", handoff: h3 });
  const st = await waitPending(c, true);
  assert.equal(st?.handoff?.next, "restart", `已批准的暂存申请直接取回、按 P 打开：${JSON.stringify(st)}`);
  assert.equal(parkedFiles(dirC).length, 0, "暂存被用掉，没有成为孤儿");
  assert.equal(existsSync(join(dirC, "onboarding.json")), false, "没有另起一次登记");
  await close(c);
  c = await boot(cloud, dirC, { keySlot: "profile" });
  const stP = await inv(c, "kernel.status");
  assert.equal(stP.account.logged_in, true);
  assert.equal(stP.account.email, "p-r4hand@example.cn");
  await close(c);
  await close(p);
});

test("R4-09：取回批准结果等云端期间 Z 登录回自己的档案——返回后不写 P 的激活记录，P 的暂存仍可取回", { timeout: 300_000 }, async () => {
  const cloud = await startCloudCp({ tenant: "r4race", accountCa: false });
  clouds.push(cloud);
  // 控制面前加一层转发：把“取回申请结果”扣住，直到放行（确定地复现竞态）
  const target = new URL(cloud.base);
  let hold: Promise<void> | null = null;
  let release: () => void = () => {};
  let held: () => void = () => {};
  const seenHeld = new Promise<void>((r) => (held = r));
  const proxy = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (hold && /\/v1\/join-requests\/[^/]+\/fetch$/.test(req.url ?? "")) {
      held();
      await hold;
    }
    const up = httpRequest({ hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers: req.headers }, (ur) => {
      res.writeHead(ur.statusCode ?? 502, ur.headers);
      ur.pipe(res);
    });
    up.on("error", () => res.destroy());
    req.pipe(up);
  });
  servers.push(proxy);
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", () => r()));
  const proxyBase = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}${target.pathname === "/" ? "" : target.pathname}`;
  let { p, c, dirC, checkCode } = await pOnShared(cloud, "r4race", proxyBase);
  await approve(p, checkCode);
  hold = new Promise<void>((r) => (release = r));
  const checking = inv(c, "onboarding.check").catch((e) => ({ error: String(e?.message ?? e) }));
  await seenHeld;
  // 云端还没答复时，Z 登录回自己的档案 → P 的申请移进 P 的工作区
  const sw = nextBroadcast(c, "kernel.switch_profile");
  const rz = await inv(c, "account.login", { email: "z-r4race@example.cn", password: PW });
  assert.equal(rz.next, "switch", JSON.stringify(rz));
  assert.equal(parkedFiles(dirC).length, 1);
  release();
  const r = await checking;
  const h2 = (await sw).handoff;
  assert.notEqual((r as any).next, "restart", `移走后的申请不再按批准处理：${JSON.stringify(r)}`);
  await close(c);
  const act = existsSync(join(dirC, "activation.json")) ? JSON.parse(readFileSync(join(dirC, "activation.json"), "utf8")) : null;
  assert.notEqual(act?.member_name, "丙律师", `没有写 P 的激活记录（Z 面前不会变成 P）：${JSON.stringify(act)}`);
  assert.equal(joinPendingFiles(dirC).length, 1, "P 的申请密钥仍在，P 本人回来可取回");
  // Z 照常打开自己的档案
  c = await boot(cloud, dirC, { handoff: h2 });
  const stZ = await inv(c, "kernel.status");
  assert.equal(stZ.account.email, "z-r4race@example.cn");
  // P 本人回来：Z 退出、P 登录 → 交接给待激活内核 → 取回、已批准 → 按 P 打开
  await inv(c, "account.logout", {});
  const sw3 = nextBroadcast(c, "kernel.switch_profile");
  await inv(c, "account.login", { email: "p-r4race@example.cn", password: PW });
  const h3 = (await sw3).handoff;
  await close(c);
  c = await boot(cloud, dirC, { keySlot: "pending", handoff: h3 });
  const st3 = await waitPending(c, true);
  assert.equal(st3?.handoff?.next, "restart", JSON.stringify(st3));
  await close(c);
  assert.equal(parkedFiles(dirC).length, 0);
  await close(p);
});

test("R4-13 第 3 条：等批准期间 Q 登录并确认继续——P 的申请留给 P 本人（移进 P 的工作区），云端申请不撤回", { timeout: 300_000 }, async () => {
  const cloud = await startCloudCp({ tenant: "r4cont", accountCa: false });
  clouds.push(cloud);
  let { p, c, dirC } = await pOnShared(cloud, "r4cont");
  const regQ = await fetch(`${cloud.base}/v1/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "q-r4cont@example.cn", password: PW, name: "戊律师", client: { platform: "web" } }) });
  assert.equal(regQ.status, 200);
  await assert.rejects(inv(c, "account.login", { email: "q-r4cont@example.cn", password: PW }), (e: any) => e.detail?.reason === "pending_other" && /留给他本人/.test(e.message));
  const r = await inv(c, "onboarding.abandon_pending");
  assert.notEqual(r.next, "error", JSON.stringify(r));
  assert.equal(parkedFiles(dirC).length, 1, "P 的申请移进 P 自己的工作区，没有删");
  const parked = JSON.parse(readFileSync(parkedFiles(dirC)[0]!, "utf8"));
  assert.match(String(parked.member_name ?? ""), /丙/);
  const list = await inv(p, "members.list");
  assert.ok(
    list.join_requests.some((x: any) => x.via === "account"),
    `P 的管理员那边申请还在（没有替 P 撤回）：${JSON.stringify(list.join_requests)}`,
  );
  await close(c);
  await close(p);
});

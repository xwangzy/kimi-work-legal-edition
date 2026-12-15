/**
 * 第 74 批（V48，D-325）：成员离开团队后，这台电脑上的团队空间“立即锁定、30 天后清除”（真实控制面带账号设备签发钥，全程经内核方法与核对进程同一函数）。
 *
 * 一、锁定：丙被移出 → 团队档案的内核立即锁定：事项、材料等方法一律拒绝（同一句话），登录、状态、诊断、控制面同步照常；锁定记录在本机、不含案件信息；
 *     签名设备目录列出他之后记下目录所记的离开时刻。
 * 二、清除只认这一次取到的签名目录：不满 30 天不删；连不上中软（拿不到签名）不删；本机记录被改成“早已离开”也不删（按签名目录的离开时刻算）。
 * 三、重新启用：签名目录不再列出他 → 满 30 天也不删；重新登录团队账号即解锁，事项都在。
 * 四、再次被移出、登录进个人工作室后：满 30 天且签名确认 → 只清这个团队空间（个人工作室与别的档案不动），留一条不含案件信息的清除记录；
 *     个人工作室即使有锁定记录也不清。
 * “满 30 天”用可注入的时钟模拟：控制面与核对用同一个偏移后的时钟（签名请求、目录签发与验签一致）；产品入口不传时钟。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-departed-purge-secret-0123456789";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel, LOCKED_METHODS, type Kernel } from "../src/index.ts";
import { listProfiles, type ProfileHandoff } from "../src/profiles.ts";
import { runDepartedCheck } from "../src/services/departed-check.ts";
import { LOCK_FILE, LOCK_TEXT, LOCK_TEXT_DISABLED, PURGE_AFTER_MS, PURGE_LOG_FILE, purgeAfterOf, purgeVerdict, readLock, readPurgeLog, validLock } from "../src/services/departed-lock.ts";

const PW = "Lawyer2026secure";
const DAY = 86_400_000;
let cloud: CloudCp | null = null;
let skew = 0;
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  await cloud?.close();
});
const envOf = (): Record<string, string | undefined> => {
  const env: Record<string, string | undefined> = { ...process.env, ...cloud!.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_BACKUP_TIMER: "off", ZR_SESSION_CHECK_MS: "off", ZR_MODEL_CATALOG_MS: "off", ZR_RELAY_SYNC_MS: "off", ZR_HANDOVER_REPORT_MS: "off" };
  delete env.ZR_FIRM_SLUG;
  delete env.ZR_USER_SLUG;
  delete env.ZR_SEAT_TOKEN;
  return env;
};
async function boot(dir: string, o: { keySlot?: "legacy" | "pending" | "profile"; handoff?: unknown } = {}): Promise<Kernel> {
  const k = await createKernel({ dataDir: dir, env: envOf() as NodeJS.ProcessEnv, ...(o.keySlot ? { keySlot: o.keySlot } : {}), ...(o.handoff ? { handoff: o.handoff } : {}) });
  open.push(k);
  return k;
}
async function close(k: Kernel): Promise<void> {
  await k.close();
  open.splice(open.indexOf(k), 1);
}
const nextBroadcast = (k: Kernel, type: string) => new Promise<Record<string, unknown>>((resolve) => k.onBroadcast((m) => m.type === type && resolve(m)));
const call = (k: Kernel, m: string, p?: unknown) => k.invoke(m, p) as Promise<any>;
async function registerOn(dir: string, body: Record<string, unknown>): Promise<Kernel> {
  let k = await boot(dir);
  const ra = nextBroadcast(k, "kernel.restart_for_identity");
  await k.invoke("account.register", { password: PW, ...body });
  await ra;
  await close(k);
  return boot(dir);
}
/** 设备签名的同步先回笼统的 account_disabled，内核随即问一次会话拿到具体原因。 */
async function waitReason(k: Kernel, reason: string): Promise<any> {
  await call(k, "control_plane.sync").catch(() => null);
  let st = await call(k, "account.status");
  for (let i = 0; i < 50 && st.reason !== reason; i++) {
    await new Promise((r) => setTimeout(r, 100));
    st = await call(k, "account.status");
  }
  return st;
}
/** 核对（与核对进程同一函数）：时钟 = 控制面的时钟（真实时钟 + skew）。 */
const check = (dir: string, workspace: string, o: { allowCurrent?: boolean } = {}) => runDepartedCheck({ dataRoot: dir, workspace, env: envOf() as NodeJS.ProcessEnv, now: () => Date.now() + skew, ...o });

test("纯函数：清除判定只认刚签发、未过期、列出本人且满 30 天的签名目录；个人工作室与拿不到签名一律保留", () => {
  const now = Date.parse("2026-12-30T00:00:00Z");
  const dir = (at: string) => ({ issued_at: new Date(now - 60_000).toISOString(), expires_at: new Date(now + 7 * DAY).toISOString(), departed: new Map([["usr_t_c", { at, reason: "removed" as const }]]) });
  const old = new Date(now - 31 * DAY).toISOString();
  assert.deepEqual(purgeVerdict({ kind: "team", self: "usr_t_c", fetched: dir(old), now }), { verdict: "purge", departed_at: old, reason: "removed" });
  assert.equal(purgeVerdict({ kind: "team", self: "usr_t_c", fetched: dir(new Date(now - 29 * DAY).toISOString()), now }).verdict, "wait");
  assert.deepEqual(purgeVerdict({ kind: "team", self: "usr_t_c", fetched: null, now }), { verdict: "keep", why: "unconfirmed" }, "拿不到签名不删");
  assert.deepEqual(purgeVerdict({ kind: "personal", self: "usr_t_c", fetched: dir(old), now }), { verdict: "keep", why: "not_team" }, "个人工作室不删");
  assert.deepEqual(purgeVerdict({ kind: null, self: "usr_t_c", fetched: dir(old), now }), { verdict: "keep", why: "not_team" }, "类型不明不删");
  assert.deepEqual(purgeVerdict({ kind: "team", self: "usr_t_x", fetched: dir(old), now }), { verdict: "not_listed" }, "没列出本人（重新启用）不删");
  assert.deepEqual(purgeVerdict({ kind: "team", self: "usr_t_c", fetched: { ...dir(old), issued_at: new Date(now - 2 * 3600_000).toISOString() }, now }), { verdict: "keep", why: "stale_issue" }, "不是这一次刚签发的目录不作依据");
  assert.deepEqual(purgeVerdict({ kind: "team", self: "usr_t_c", fetched: { ...dir(old), expires_at: new Date(now - 1).toISOString() }, now }), { verdict: "keep", why: "not_fresh" });
  assert.equal(PURGE_AFTER_MS, 30 * DAY);
  // 拍板：停用（平台停用、团队停用成员）只锁不清——满 30 天也不删；退出团队与移出一样清除
  const dis = { ...dir(old), departed: new Map([["usr_t_c", { at: old, reason: "disabled" as const }]]) };
  assert.deepEqual(purgeVerdict({ kind: "team", self: "usr_t_c", fetched: dis, now }), { verdict: "disabled", departed_at: old, reason: "disabled" });
  const left = { ...dir(old), departed: new Map([["usr_t_c", { at: old, reason: "left" as const }]]) };
  assert.equal(purgeVerdict({ kind: "team", self: "usr_t_c", fetched: left, now }).verdict, "purge");
  assert.equal(purgeAfterOf({ signed_at: old, reason: "disabled" }), null, "停用没有清除时刻");
  // 锁定记录格式：不合规一律不认
  assert.equal(validLock({ v: 1, tid: "ten_x", member_slug: "c", reason: "removed", locked_at: "2026-11-28T00:00:00Z", signed_at: null, checked_at: null, source: "session" })?.source, "session");
  for (const bad of [{}, { v: 1, tid: "x", member_slug: "c", locked_at: "2026-11-28T00:00:00Z", source: "session" }, { v: 1, tid: "ten_x", member_slug: "c", locked_at: "2026-11-28T00:00:00Z", source: "forged" }, { v: 1, tid: "ten_x", member_slug: "c", reason: "fired", locked_at: "2026-11-28T00:00:00Z", source: "hint" }]) assert.equal(validLock(bad), null);
  // 锁定期间仍可调用的方法：只有登录、状态、诊断、控制面同步
  for (const m of ["account.login", "account.status", "kernel.status", "diagnostics.export", "control_plane.sync"]) assert.ok(LOCKED_METHODS(m), m);
  for (const m of ["matters.list", "materials.list", "artifacts.list", "runs.start", "chat.send", "workspaces.switch", "backup.run", "export.file"]) assert.ok(!LOCKED_METHODS(m), m);
});

let ctx: { dirB: string; dirC: string; aidC: string; teamWs: string; matter: string; title: string } | null = null;

test("锁定：被移出 → 团队空间在内核接口上立即打不开（同一句话），登录与状态照常；签名目录列出本人后记下离开时刻；不满 30 天、拿不到签名、本机记录被改都不删", { timeout: 300_000 }, async () => {
  cloud = await startCloudCp({ tenant: "b74purgeseed", accountCa: true, cp: { now: () => Date.now() + skew } });
  const dirB = mkdtempSync(join(tmpdir(), "kwl-b74purge-b-"));
  let kb = await registerOn(dirB, { email: "b-b74purge@example.cn", name: "乙律师" });
  // V55 G0①：本所管理的写操作要在登记过的电脑上做（生产里开机即同步登记；用例关了定时同步，这里补一次）
  await call(kb, "control_plane.sync");
  assert.equal((await call(kb, "workspace.upgrade", { name: "乙律师事务所" })).ok, true);
  const inv = await call(kb, "team.invites.create", { name: "丙律师", role: "lawyer" });
  await close(kb);
  const dirC = mkdtempSync(join(tmpdir(), "kwl-b74purge-c-"));
  let kc = await registerOn(dirC, { email: "c-b74purge@example.cn", name: "丙", code: inv.code });
  // 界面启动时取工作空间列表，本机随之记下“这是团队空间”（清除只对团队空间）
  await call(kc, "workspaces.list");
  assert.equal((await call(kc, "kernel.status")).workspace_kind, "team");
  const title = "丙在团队空间里的事项（标题不得进清除记录）";
  const matter = (await call(kc, "matters.create", { title, stance: "原告", consent_status: "not_required" })).matter.matter_id as string;
  assert.equal((await call(kc, "kernel.status")).departed_lock, null, "在团队里时不锁");
  const teamWs = listProfiles(dirC)[0]!.workspace ?? listProfiles(dirC)[0]!.firm_slug;
  kb = await boot(dirB);
  const aidC = ((await call(kb, "team.members.list")).members as any[]).find((m) => m.name === "丙律师").aid as string;
  assert.equal((await call(kb, "team.members.remove", { aid: aidC })).ok, true);
  await close(kb);

  // 丙的电脑得知被移出 → 立即锁定
  const st = await waitReason(kc, "session_team_removed");
  assert.equal(st.reason, "session_team_removed", JSON.stringify(st));
  assert.ok(st.departed_lock, "account.status 带锁定");
  for (const m of ["matters.list", "matters.get"]) {
    await assert.rejects(call(kc, m, { matter_id: matter }), (e: any) => e.code === "forbidden" && e.detail?.reason === "departed_locked" && e.message === `${LOCK_TEXT}。`, m);
  }
  assert.equal(LOCK_TEXT, "团队空间的资料已锁定；30 天内团队重新启用你可恢复，到期后这台电脑联网时自动清除");
  assert.ok((await call(kc, "kernel.status")).departed_lock, "kernel.status 照常、带锁定");
  const lockRaw = readFileSync(join(dirC, teamWs, LOCK_FILE), "utf8");
  assert.doesNotMatch(lockRaw, /丙在团队空间|乙律师事务所|c-b74purge/, "锁定记录不含案件信息、团队名称与邮箱");
  // 控制面同步（锁定期间仍可）：签名设备目录列出本人 → 记下目录所记的离开时刻
  await call(kc, "control_plane.sync").catch(() => null);
  let lock = readLock(join(dirC, teamWs));
  if (!lock?.signed_at) {
    // 设备登记一步因会话失效没走到取目录：核对进程会自己取（下面）
    assert.equal(lock?.source, "session");
  } else assert.equal(lock.source, "directory");
  await close(kc);

  // 不满 30 天：核对取到签名、记下离开时刻，但不删
  const r1 = await check(dirC, teamWs);
  assert.deepEqual([r1.outcome, r1.code], ["waiting", "too_early"], JSON.stringify(r1));
  lock = readLock(join(dirC, teamWs))!;
  assert.equal(lock.source, "directory");
  assert.ok(lock.signed_at && Math.abs(Date.parse(lock.signed_at) - Date.now()) < 120_000, "离开时刻来自签名目录（刚才）");
  assert.equal(Date.parse(r1.purge_after!) - Date.parse(lock.signed_at!), PURGE_AFTER_MS);
  assert.ok(existsSync(join(dirC, teamWs, "ledger.db")));
  // 本机记录被改成“40 天前就离开了”：仍按签名目录的离开时刻算，不删
  writeFileSync(join(dirC, teamWs, LOCK_FILE), JSON.stringify({ ...lock, signed_at: new Date(Date.now() - 40 * DAY).toISOString(), checked_at: null }));
  assert.equal((await check(dirC, teamWs)).outcome, "waiting", "改本机记录不能促成清除");
  // 满 30 天，但连不上中软（拿不到签名信号）：不删
  skew = 31 * DAY;
  cloud.setControlPlaneAvailable(false);
  const r2 = await check(dirC, teamWs);
  cloud.setControlPlaneAvailable(true);
  assert.equal(r2.outcome, "kept", JSON.stringify(r2));
  assert.match(r2.code, /^fetch_failed\./);
  assert.ok(existsSync(join(dirC, teamWs, "ledger.db")), "拿不到签名确认时不删");
  skew = 0;
  ctx = { dirB, dirC, aidC, teamWs, matter, title };
});

test("重新启用：签名目录不再列出他 → 满 30 天也不删；重新登录团队账号即解锁，事项都在", { timeout: 300_000 }, async () => {
  const { dirB, dirC, aidC, teamWs, matter } = ctx!;
  let kb = await boot(dirB);
  assert.equal((await call(kb, "team.members.enable", { aid: aidC })).ok, true);
  await close(kb);
  skew = 31 * DAY;
  const r = await check(dirC, teamWs);
  skew = 0;
  assert.deepEqual([r.outcome, r.code], ["not_listed", "not_listed"], JSON.stringify(r));
  const lock = readLock(join(dirC, teamWs))!;
  assert.equal(lock.signed_at, null, "离开时刻清掉（到期重新起算）");
  assert.ok(existsSync(join(dirC, teamWs, "ledger.db")), "没删");
  // 团队档案仍锁定（还没重新登录）；用丙的账号登录：云端回团队账号 → 解锁；回到个人工作室 → 从工作空间切回团队，团队档案按交接的会话解锁
  let kc = await boot(dirC, { keySlot: "profile" });
  await assert.rejects(call(kc, "matters.list"), (e: any) => e.detail?.reason === "departed_locked");
  const sw = nextBroadcast(kc, "kernel.switch_profile");
  const li = await call(kc, "account.login", { email: "c-b74purge@example.cn", password: PW });
  if (li.switched) {
    let h = (await sw).handoff as ProfileHandoff;
    await close(kc);
    kc = await boot(dirC, { keySlot: h.kind === "auth" ? "pending" : "profile", handoff: h });
    if (h.kind === "auth") {
      await nextBroadcast(kc, "kernel.restart_for_identity");
      await close(kc);
      kc = await boot(dirC, { keySlot: "profile" });
    }
    const ws = await call(kc, "workspaces.list");
    const team = (ws.workspaces as any[]).find((w) => w.kind === "team" && w.status === "active");
    assert.ok(team, JSON.stringify(ws.workspaces));
    const sw2 = nextBroadcast(kc, "kernel.switch_profile");
    assert.equal((await call(kc, "workspaces.switch", { aid: team.aid })).switched, true);
    h = (await sw2).handoff as ProfileHandoff;
    assert.equal(h.kind, "session", "团队档案就在这台电脑上：带会话打开");
    await close(kc);
    kc = await boot(dirC, { keySlot: "profile", handoff: h });
  }
  assert.equal((await call(kc, "kernel.status")).departed_lock, null, "重新启用后解锁");
  assert.equal(readLock(join(dirC, teamWs)), null, "锁定记录已删");
  assert.ok((await call(kc, "matters.list")).matters.some((m: any) => m.matter_id === matter), "事项都在");
  await close(kc);
});

test("平台停用（签名名单 reason = disabled）：只锁定，满 30 天也不删；恢复后重新登录即可继续使用", { timeout: 300_000 }, async () => {
  const { dirC, teamWs, matter } = ctx!;
  const acc = cloud!.cp.ops.account("c-b74purge@example.cn")!;
  acc.status = "disabled";
  (acc as any).disabled_by = "platform";
  let kc = await boot(dirC, { keySlot: "profile" });
  await call(kc, "control_plane.sync").catch(() => null);
  const lock = readLock(join(dirC, teamWs))!;
  assert.deepEqual([lock.source, lock.reason], ["directory", "disabled"], JSON.stringify(lock));
  await assert.rejects(call(kc, "matters.list"), (e: any) => e.detail?.reason === "departed_locked" && e.message === `${LOCK_TEXT_DISABLED}。`, "停用的说法不讲自动清除");
  assert.equal(LOCK_TEXT_DISABLED, "团队空间的资料已锁定；恢复后可继续使用");
  assert.deepEqual((await call(kc, "kernel.status")).departed_lock, { reason: "disabled", purge_after: null });
  await close(kc);
  skew = 31 * DAY;
  const r = await check(dirC, teamWs);
  skew = 0;
  assert.deepEqual([r.outcome, r.code], ["kept", "disabled"], JSON.stringify(r));
  assert.ok(existsSync(join(dirC, teamWs, "ledger.db")), "平台停用满 30 天也不删");
  // 平台恢复：重新登录即解锁，事项都在
  acc.status = "active";
  delete (acc as any).disabled_by;
  kc = await boot(dirC, { keySlot: "profile" });
  const li = await call(kc, "account.login", { email: "c-b74purge@example.cn", password: PW });
  assert.equal(li.ok, true, JSON.stringify(li));
  assert.equal((await call(kc, "kernel.status")).departed_lock, null);
  assert.ok((await call(kc, "matters.list")).matters.some((m: any) => m.matter_id === matter));
  await close(kc);
});

test("再次被移出、进了个人工作室：满 30 天且签名确认 → 只清这个团队空间，留一条不含案件信息的清除记录；个人工作室与别的档案不动", { timeout: 300_000 }, async () => {
  const { dirB, dirC, aidC, teamWs, title } = ctx!;
  let kb = await boot(dirB);
  assert.equal((await call(kb, "team.members.remove", { aid: aidC })).ok, true);
  await close(kb);
  let kc = await boot(dirC, { keySlot: "profile" });
  assert.equal((await waitReason(kc, "session_team_removed")).reason, "session_team_removed");
  await assert.rejects(call(kc, "matters.list"), (e: any) => e.detail?.reason === "departed_locked");
  // 用原账号登录 → 个人工作室（团队档案不再是当前档案）
  const sw = nextBroadcast(kc, "kernel.switch_profile");
  const li = await call(kc, "account.login", { email: "c-b74purge@example.cn", password: PW });
  assert.equal(li.switched, true, JSON.stringify(li));
  const h = (await sw).handoff as ProfileHandoff;
  await close(kc);
  kc = await boot(dirC, { keySlot: h.kind === "auth" ? "pending" : "profile", handoff: h });
  if (h.kind === "auth") {
    await nextBroadcast(kc, "kernel.restart_for_identity");
    await close(kc);
    kc = await boot(dirC, { keySlot: "profile" });
  }
  // 个人工作室的工作空间列表里团队已停用、这台电脑上有它的档案 → 给主进程一条核对提示（只给主进程）
  const hint = nextBroadcast(kc, "kernel.departed_hint");
  await call(kc, "workspaces.list");
  const hm = await Promise.race([hint, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
  assert.ok(hm, "有核对提示");
  assert.equal((await call(kc, "kernel.status")).workspace_kind, "personal");
  assert.equal((await call(kc, "kernel.status")).departed_lock, null, "个人工作室不锁");
  const studio = listProfiles(dirC).find((p) => p.tid !== readLock(join(dirC, teamWs))!.tid)!;
  const studioWs = studio.workspace ?? studio.firm_slug;
  assert.deepEqual([hm!.tid, hm!.member_slug], [readLock(join(dirC, teamWs))!.tid, readLock(join(dirC, teamWs))!.member_slug]);
  await close(kc);
  // 别的档案（模拟另一个团队，带一份锁定记录）与个人工作室里的锁定记录（被人放进去的）
  const otherWs = "otherteam";
  mkdirSync(join(dirC, otherWs), { recursive: true });
  writeFileSync(join(dirC, otherWs, "profile.json"), JSON.stringify({ v: 1, tid: "ten_otherteam", firm_slug: "otherteam", firm_name: "别的团队", member_slug: "c", member_name: "丙", role: "lawyer", kind: "member", activated_at: "2026-11-01T00:00:00Z" }));
  writeFileSync(join(dirC, otherWs, "ledger.db"), "not-a-real-ledger");
  writeFileSync(join(dirC, otherWs, LOCK_FILE), JSON.stringify({ v: 1, tid: "ten_otherteam", member_slug: "c", reason: "removed", locked_at: "2026-10-01T00:00:00Z", signed_at: "2026-10-01T00:00:00Z", checked_at: null, source: "directory" }));
  writeFileSync(join(dirC, studioWs, LOCK_FILE), JSON.stringify({ v: 1, tid: studio.tid, member_slug: studio.member_slug, reason: "removed", locked_at: "2026-10-01T00:00:00Z", signed_at: "2026-10-01T00:00:00Z", checked_at: null, source: "directory" }));

  skew = 31 * DAY;
  const r = await check(dirC, teamWs);
  const rs = await check(dirC, studioWs, { allowCurrent: true });
  skew = 0;
  assert.deepEqual([r.outcome, r.code], ["purged", "purged"], JSON.stringify(r));
  assert.ok(!existsSync(join(dirC, teamWs)), "团队空间整个工作区已清除（账本、材料与成果块、密钥、缓存、同步队列都在里面）");
  assert.deepEqual([rs.outcome, rs.code], ["kept", "not_team"], "个人工作室即使有锁定记录也不清");
  assert.ok(existsSync(join(dirC, studioWs, "ledger.db")), "个人工作室还在");
  assert.ok(existsSync(join(dirC, otherWs, "ledger.db")), "别的档案不动");
  assert.equal(JSON.parse(readFileSync(join(dirC, "activation.json"), "utf8")).tid, studio.tid, "当前档案仍是个人工作室");
  assert.deepEqual(listProfiles(dirC).map((p) => p.tid).sort(), [studio.tid, "ten_otherteam"].sort());
  // 清除记录：时刻、工作区、团队名称、原因；不含事项标题等案件信息
  const log = readPurgeLog(dirC);
  assert.equal(log.length, 1);
  assert.deepEqual([log[0]!.workspace, log[0]!.team, log[0]!.reason, log[0]!.backup], [teamWs, "乙律师事务所", "removed", "none"]);
  assert.ok(Date.parse(log[0]!.departed_at) > 0 && Date.parse(log[0]!.at) - Date.parse(log[0]!.departed_at) >= PURGE_AFTER_MS);
  const raw = readFileSync(join(dirC, PURGE_LOG_FILE), "utf8");
  assert.ok(!raw.includes(title) && !raw.includes("丙律师") && !raw.includes("c-b74purge"), "清除记录不含案件信息、成员与邮箱");
  // 已清除后再核对：没有这个档案，什么也不做
  assert.equal((await check(dirC, teamWs)).code, "no_profile");
  // 个人工作室照常打开
  kc = await boot(dirC, { keySlot: "profile" });
  assert.equal((await call(kc, "kernel.status")).workspace_kind, "personal");
  await call(kc, "matters.list");
  await close(kc);
});

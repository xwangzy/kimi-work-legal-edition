/**
 * 第 74 批（V48）安全审查第二轮（09b，SR2-P2-4）的回归：本机锁定与清除不再以“本人可改的明文文件”为前提（FX3）。
 *
 * 一、封装副本（keys/ 下，kwl-sealed/1）：锁定记录与工作空间类型各存一份——删掉或改一个字段的明文记录解不了锁；封装副本被改动按“已锁定”、类型按团队（失败即保守）；
 *     类型只往“团队”走（记过 team 不被 personal 覆盖）；解除锁定连同封装副本一起删。
 * 二、真实控制面 + 带数据库主密钥的内核（真实封装）：丙被移出后——
 *     攻击：把明文 account-meta.json 的 workspace_kind 改成 personal、删掉明文 departed-lock.json → 重启后照旧锁定（明文按封装副本补回）；
 *     满 30 天、签名确认：核对进程照旧清除（类型取封装副本 / 签名目录，不看明文）；封装副本也被删掉、只剩明文改成 personal 时，
 *     照旧锁定（“是个人工作室”只认封装副本），签名目录列出本人“被移出”本身就证明是团队空间，照旧清除。
 * 正常路径：个人工作室（封装副本记 personal）照旧不锁不清（见 b74-departed-purge 第四条）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-sr2-lock-secret-0123456789abcd";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel, type Kernel } from "../src/index.ts";
import { configureSecretSealing } from "../src/devices.ts";
import { listProfiles } from "../src/profiles.ts";
import { runDepartedCheck } from "../src/services/departed-check.ts";
import { dropLock, governedKindOf, hasSealedLock, LOCK_FILE, noteLock, noteSealedKind, PURGE_AFTER_MS, readEffectiveLock, readLock, SEALED_KIND_FILE, SEALED_LOCK_FILE, sealedKindOf } from "../src/services/departed-lock.ts";

const PW = "Lawyer2026secure";
const DAY = 86_400_000;
const KEY = randomBytes(32).toString("base64");
const who = { tid: "ten_sr2lock", member_slug: "c" };

test("一、封装副本：删掉 / 改坏明文解不了锁；封装副本被改动按已锁定、类型按团队；类型只往团队走；解除锁定连同封装副本", () => {
  const ws = mkdtempSync(join(tmpdir(), "kwl-sr2lock-unit-"));
  const keysDir = join(ws, "keys");
  mkdirSync(keysDir, { recursive: true });
  configureSecretSealing(keysDir, KEY);
  const l = noteLock(ws, who, { source: "session", reason: "removed", now: Date.parse("2026-11-28T00:00:00Z") }, keysDir);
  const raw = readFileSync(join(keysDir, SEALED_LOCK_FILE), "utf8");
  assert.equal(JSON.parse(raw).format, "kwl-sealed/1", "封装形态");
  assert.doesNotMatch(raw, /removed|ten_sr2lock/, "封装副本看不到内容");
  assert.deepEqual(readEffectiveLock(ws, keysDir, who), l);
  // 删掉明文：照旧锁定（按封装副本）
  rmSync(join(ws, LOCK_FILE));
  assert.equal(readLock(ws, who), null);
  assert.deepEqual(readEffectiveLock(ws, keysDir, who), l, "明文删掉照旧锁定");
  // 改坏明文的一个字段：照旧按封装副本
  writeFileSync(join(ws, LOCK_FILE), JSON.stringify({ ...l, v: 2 }));
  assert.deepEqual(readEffectiveLock(ws, keysDir, who), l);
  // 改动封装副本：解封失败 → 按已锁定（失败即保守）
  const sealed = JSON.parse(raw);
  const ct = Buffer.from(sealed.ct, "base64");
  ct[0] = ct[0]! ^ 1;
  writeFileSync(join(keysDir, SEALED_LOCK_FILE), JSON.stringify({ ...sealed, ct: ct.toString("base64") }));
  rmSync(join(ws, LOCK_FILE));
  const tampered = readEffectiveLock(ws, keysDir, who);
  assert.ok(tampered, "封装副本被改动：按已锁定");
  assert.deepEqual([tampered!.tid, tampered!.member_slug, tampered!.signed_at], [who.tid, who.member_slug, null], "没有签名离开时刻（不作清除依据）");
  // 别的账号的封装副本（被拷进来）：同样按已锁定
  noteLock(ws, { tid: "ten_other", member_slug: "x" }, { source: "directory", reason: "left" }, keysDir);
  assert.ok(readEffectiveLock(ws, keysDir, who));
  // 解除锁定：两份都删
  dropLock(ws, keysDir);
  assert.equal(hasSealedLock(keysDir), false);
  assert.equal(readEffectiveLock(ws, keysDir, who), null);
  // 类型：只往团队走
  assert.equal(sealedKindOf(keysDir, who), null);
  assert.equal(governedKindOf(keysDir, who, "personal"), "personal", "没有封装副本（旧档案）才用明文");
  noteSealedKind(keysDir, who, "personal");
  assert.equal(sealedKindOf(keysDir, who), "personal");
  noteSealedKind(keysDir, who, "team");
  assert.equal(sealedKindOf(keysDir, who), "team", "个人工作室就地升级为团队");
  noteSealedKind(keysDir, who, "personal");
  assert.equal(governedKindOf(keysDir, who, "personal"), "team", "记过团队不被个人覆盖；明文改成个人也不算");
  const k = JSON.parse(readFileSync(join(keysDir, SEALED_KIND_FILE), "utf8"));
  assert.equal(k.format, "kwl-sealed/1");
  const kct = Buffer.from(k.ct, "base64");
  kct[kct.length - 1] = kct[kct.length - 1]! ^ 1;
  writeFileSync(join(keysDir, SEALED_KIND_FILE), JSON.stringify({ ...k, ct: kct.toString("base64") }));
  assert.equal(sealedKindOf(keysDir, who), "team", "类型封装副本被改动：按团队");
  // 没有主密钥（开发形态）：明文，规则相同
  const ws2 = mkdtempSync(join(tmpdir(), "kwl-sr2lock-dev-"));
  const kd2 = join(ws2, "keys");
  configureSecretSealing(kd2, undefined);
  noteLock(ws2, who, { source: "session", reason: "left" }, kd2);
  rmSync(join(ws2, LOCK_FILE));
  assert.equal(readEffectiveLock(ws2, kd2, who)?.reason, "left");
});

// ───────────────────────── 二、真实控制面 + 真实封装 ─────────────────────────
let cloud: CloudCp | null = null;
let skew = 0;
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  await cloud?.close();
});
const envOf = (): Record<string, string | undefined> => {
  const env: Record<string, string | undefined> = { ...process.env, ...cloud!.env, ZR_DB_KEY: KEY, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_BACKUP_TIMER: "off", ZR_SESSION_CHECK_MS: "off", ZR_MODEL_CATALOG_MS: "off", ZR_RELAY_SYNC_MS: "off", ZR_HANDOVER_REPORT_MS: "off" };
  delete env.ZR_FIRM_SLUG;
  delete env.ZR_USER_SLUG;
  delete env.ZR_SEAT_TOKEN;
  return env;
};
async function boot(dir: string, o: { keySlot?: "legacy" | "pending" | "profile" } = {}): Promise<Kernel> {
  const k = await createKernel({ dataDir: dir, env: envOf() as NodeJS.ProcessEnv, ...(o.keySlot ? { keySlot: o.keySlot } : {}) });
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
  const k = await boot(dir);
  const ra = nextBroadcast(k, "kernel.restart_for_identity");
  await k.invoke("account.register", { password: PW, ...body });
  await ra;
  await close(k);
  return boot(dir);
}
async function waitReason(k: Kernel, reason: string): Promise<any> {
  await call(k, "control_plane.sync").catch(() => null);
  let st = await call(k, "account.status");
  for (let i = 0; i < 50 && st.reason !== reason; i++) {
    await new Promise((r) => setTimeout(r, 100));
    st = await call(k, "account.status");
  }
  return st;
}
/** 核对（与核对进程同一函数）；这台电脑当前打开的就是团队档案——同主进程拉起正常内核之前为当前档案核对（allowCurrent）。 */
const check = (dir: string, workspace: string) => runDepartedCheck({ dataRoot: dir, workspace, dbKey: KEY, env: envOf() as NodeJS.ProcessEnv, now: () => Date.now() + skew, allowCurrent: true });
/** 本人改明文：account-meta 的类型改成个人、删掉明文锁定记录。 */
function tamperPlain(wsDir: string): void {
  const metaPath = join(wsDir, "account-meta.json");
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  writeFileSync(metaPath, JSON.stringify({ ...meta, workspace_kind: "personal" }));
  rmSync(join(wsDir, LOCK_FILE), { force: true });
}

test("二、被移出后改明文 account-meta 为个人、删掉明文锁定记录：重启照旧锁定；满 30 天签名确认照旧清除（封装副本也删掉时凭签名目录）", { timeout: 300_000 }, async () => {
  cloud = await startCloudCp({ tenant: "b74sr2lockseed", accountCa: true, cp: { now: () => Date.now() + skew } });
  const dirB = mkdtempSync(join(tmpdir(), "kwl-sr2lock-b-"));
  let kb = await registerOn(dirB, { email: "b-sr2lock@example.cn", name: "乙律师" });
  // V55 G0①：管理员在电脑上做管理动作，这台电脑须先登记过（律所根签发的证书）
  await call(kb, "control_plane.sync");
  assert.equal((await call(kb, "workspace.upgrade", { name: "乙律师事务所" })).ok, true);
  const inv1 = await call(kb, "team.invites.create", { name: "丙律师", role: "lawyer" });
  const inv2 = await call(kb, "team.invites.create", { name: "丁律师", role: "lawyer" });
  await close(kb);
  // 丙、丁各一台电脑（带数据库主密钥：封装副本是真实加密）
  const members: { dir: string; ws: string; email: string }[] = [];
  for (const [inv, email, name] of [[inv1, "c-sr2lock@example.cn", "丙"], [inv2, "d-sr2lock@example.cn", "丁"]] as const) {
    const dir = mkdtempSync(join(tmpdir(), "kwl-sr2lock-m-"));
    const k = await registerOn(dir, { email, name, code: inv.code });
    await call(k, "workspaces.list");
    assert.equal((await call(k, "kernel.status")).workspace_kind, "team");
    await call(k, "matters.create", { title: `${name}在团队空间里的事项`, stance: "原告", consent_status: "not_required" });
    const ws = listProfiles(dir)[0]!.workspace ?? listProfiles(dir)[0]!.firm_slug;
    assert.equal(JSON.parse(readFileSync(join(dir, ws, "keys", SEALED_KIND_FILE), "utf8")).format, "kwl-sealed/1", "类型的封装副本已记下");
    await close(k);
    members.push({ dir, ws, email });
  }
  kb = await boot(dirB);
  for (const name of ["丙律师", "丁律师"]) {
    const aid = ((await call(kb, "team.members.list")).members as any[]).find((m) => m.name === name).aid as string;
    assert.equal((await call(kb, "team.members.remove", { aid })).ok, true);
  }
  await close(kb);

  for (const m of members) {
    const k = await boot(m.dir, { keySlot: "profile" });
    assert.equal((await waitReason(k, "session_team_removed")).reason, "session_team_removed");
    await assert.rejects(call(k, "matters.list"), (e: any) => e.detail?.reason === "departed_locked");
    assert.ok(hasSealedLock(join(m.dir, m.ws, "keys")), "锁定的封装副本已记下");
    await call(k, "control_plane.sync").catch(() => null);
    await close(k);
  }

  // 攻击（丙）：改明文类型为个人、删明文锁定记录 → 重启照旧锁定，明文按封装副本补回
  const C = members[0]!;
  tamperPlain(join(C.dir, C.ws));
  let kc = await boot(C.dir, { keySlot: "profile" });
  await assert.rejects(call(kc, "matters.list"), (e: any) => e.detail?.reason === "departed_locked", "改一个字段 + 删明文记录：照旧锁定");
  assert.ok((await call(kc, "kernel.status")).departed_lock, "kernel.status 带锁定");
  assert.ok(readLock(join(C.dir, C.ws)), "明文锁定记录已按封装副本补回（主进程据它安排核对）");
  await close(kc);
  // 满 30 天、签名确认：再改一次明文（类型个人、删明文锁定记录）→ 核对进程照旧清除
  tamperPlain(join(C.dir, C.ws));
  skew = 31 * DAY;
  const r = await check(C.dir, C.ws);
  skew = 0;
  assert.deepEqual([r.outcome, r.code], ["purged", "purged"], JSON.stringify(r));
  assert.equal(existsSync(join(C.dir, C.ws)), false, "团队空间已清除");

  // 丁：连封装副本也删掉（只剩改成个人的明文）——签名目录列出本人“被移出”本身证明是团队空间，满 30 天照旧清除
  const D = members[1]!;
  const kd = join(D.dir, D.ws, "keys");
  assert.ok(readLock(join(D.dir, D.ws)), "丁的明文锁定记录还在（主进程据它安排核对）");
  const meta = JSON.parse(readFileSync(join(D.dir, D.ws, "account-meta.json"), "utf8"));
  writeFileSync(join(D.dir, D.ws, "account-meta.json"), JSON.stringify({ ...meta, workspace_kind: "personal" }));
  rmSync(join(kd, SEALED_KIND_FILE));
  rmSync(join(kd, SEALED_LOCK_FILE));
  // 重启：明文说个人、类型的封装副本不在——“是个人工作室”只认封装副本，照旧锁定；明文也不会被洗成个人工作室的封装副本
  const kdk = await boot(D.dir, { keySlot: "profile" });
  await assert.rejects(call(kdk, "matters.list"), (e: any) => e.detail?.reason === "departed_locked", "删掉类型封装副本 + 改明文：照旧锁定");
  await close(kdk);
  assert.equal(existsSync(join(kd, SEALED_KIND_FILE)), false, "明文的“个人”不会被补记成封装副本");
  skew = 31 * DAY;
  const r2 = await check(D.dir, D.ws);
  skew = 0;
  assert.deepEqual([r2.outcome, r2.code], ["purged", "purged"], JSON.stringify(r2));
  assert.ok(PURGE_AFTER_MS === 30 * DAY);
});

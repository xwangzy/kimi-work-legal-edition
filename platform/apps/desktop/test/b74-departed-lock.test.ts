/**
 * 第 74 批（V48，D-325）：成员离开团队后本机团队空间“立即锁定、30 天后清除”——主进程这一侧（electron/departed-purge.cjs）、
 * 主进程与内核入口的接线、界面说法。
 *
 * - 提示只记在对得上的、不是当前打开的团队档案里，已有锁定记录不动；与内核同一记录格式；
 * - 什么时候核对：有签名离开时刻的满 30 天才核对（至多每 6 小时一次），没有签名时刻的每天核对一次以取得它；当前打开的档案只在拉起正常内核之前核对；
 * - 清除后只删这个档案自己的数据库主密钥包裹（第一个档案的 ledger-key 别的档案还在用时不删）；核对进程没清（保留、拿不到签名、超时）一律不删密钥；
 * - 内核入口的核对消息不带时钟；提示与“到期”只给主进程，不转发界面；
 * - 界面：重新登录页、侧栏一次性提示、移出与停用确认框都写“锁定、30 天后自动清除、期间重新启用可恢复”。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validLock as kernelValidLock, LOCK_TEXT, LOCK_TEXT_DISABLED } from "../../../packages/kernel/src/services/departed-lock.ts";
import { DEPARTED_LOCK_TEXT, DISABLED_LOCK_TEXT, leaveWhere, reloginView } from "../src/lib/account.ts";
import { disableLines, removeDetails, removeLines } from "../src/lib/team-admin.ts";
import { leftNoticeText } from "../src/lib/workspace.ts";

const require = createRequire(import.meta.url);
const dp = require("../electron/departed-purge.cjs") as {
  LOCK_FILE: string;
  PURGE_AFTER_MS: number;
  validLock(x: unknown): any;
  dueForCheck(lock: any, now: number): boolean;
  planChecks(dataDir: string, now: number, o?: { current?: boolean }): { workspace: string; slot: string; current: boolean }[];
  noteHint(dataDir: string, h: unknown, now?: number): "noted" | "ignored";
  deleteKeyFor(userDataDir: string, dataDir: string, slot: string): number;
  createDepartedSweeper(d: any): { sweep(o?: { current?: boolean }): Promise<{ workspace: string; outcome: string; code: string }[]>; busy(): Promise<unknown> | null };
};
const DAY = 86_400_000;
const src = (rel: string) => readFileSync(join(import.meta.dirname, "..", rel), "utf8");

/** 一台电脑：团队档案（第一个，legacy 格）、个人工作室（p 格，当前打开）、另一个团队档案（p 格）。 */
function machine() {
  const root = mkdtempSync(join(tmpdir(), "kwl-b74lock-"));
  const dataDir = join(root, "data");
  const userData = join(root, "user");
  mkdirSync(dataDir);
  mkdirSync(userData);
  const prof = (ws: string, tid: string, firm: string, extra: Record<string, unknown> = {}) => {
    mkdirSync(join(dataDir, ws), { recursive: true });
    const rec = { v: 1, tid, firm_slug: firm, firm_name: firm, member_slug: "c", member_name: "丙", role: "lawyer", kind: "member", activated_at: "2026-11-01T00:00:00Z", ...extra };
    writeFileSync(join(dataDir, ws, "profile.json"), JSON.stringify(rec));
    writeFileSync(join(dataDir, ws, "ledger.db"), "x");
    return rec;
  };
  prof("teama", "ten_teama", "teama");
  const studio = prof("studio", "ten_studio", "studio", { workspace: "studio", key_slot: "studio", kind: "founder" });
  prof("teamb", "ten_teamb", "teamb", { workspace: "teamb", key_slot: "teamb" });
  writeFileSync(join(dataDir, "activation.json"), JSON.stringify(studio));
  for (const f of ["ledger-key", "ledger-key.p.studio", "ledger-key.p.teamb", "ledger-key.p.teamb.stale-2026", "ledger-key.p.teamb2"]) writeFileSync(join(userData, f), "sealed");
  return { dataDir, userData };
}
const lockOf = (dataDir: string, ws: string) => dp.validLock(JSON.parse(readFileSync(join(dataDir, ws, dp.LOCK_FILE), "utf8")));
const putLock = (dataDir: string, ws: string, tid: string, o: Record<string, unknown> = {}) =>
  writeFileSync(join(dataDir, ws, dp.LOCK_FILE), JSON.stringify({ v: 1, tid, member_slug: "c", reason: "removed", locked_at: "2026-11-01T00:00:00Z", signed_at: null, checked_at: null, source: "session", ...o }));

test("提示：只记在对得上、不是当前打开的团队档案里；已有锁定记录不动；与内核同一记录格式", () => {
  const { dataDir } = machine();
  assert.equal(dp.noteHint(dataDir, { tid: "ten_teamb", member_slug: "c" }, Date.parse("2026-11-28T00:00:00Z")), "noted");
  const l = lockOf(dataDir, "teamb");
  assert.deepEqual([l.source, l.signed_at, l.reason], ["hint", null, null]);
  assert.deepEqual(kernelValidLock(JSON.parse(readFileSync(join(dataDir, "teamb", dp.LOCK_FILE), "utf8"))), l, "内核认得主进程写的提示，字段一致");
  assert.equal(dp.noteHint(dataDir, { tid: "ten_teamb", member_slug: "c" }), "ignored", "已有记录不动");
  assert.equal(dp.noteHint(dataDir, { tid: "ten_studio", member_slug: "c" }), "ignored", "当前打开的档案不记");
  assert.equal(dp.noteHint(dataDir, { tid: "ten_teamb", member_slug: "d" }), "ignored", "别人的档案不记");
  assert.equal(dp.noteHint(dataDir, { tid: "../x", member_slug: "c" }), "ignored");
  assert.equal(existsSync(join(dataDir, "studio", dp.LOCK_FILE)), false);
  // 记录格式两边同一规则
  for (const bad of [{ v: 1, tid: "ten_x", member_slug: "c", locked_at: "x", source: "hint" }, { v: 2 }, { v: 1, tid: "ten_x", member_slug: "c", locked_at: "2026-11-01T00:00:00Z", source: "hint", reason: "fired" }]) {
    assert.equal(dp.validLock(bad), null);
    assert.equal(kernelValidLock(bad), null);
  }
});

test("什么时候核对：有签名离开时刻的满 30 天才核对（至多每 6 小时）；没有签名时刻的每天一次；当前档案只在拉起正常内核之前", () => {
  const now = Date.parse("2026-12-30T00:00:00Z");
  const iso = (ms: number) => new Date(ms).toISOString();
  const base = { v: 1, tid: "ten_x", member_slug: "c", reason: "removed", locked_at: iso(now - 40 * DAY), source: "directory" };
  assert.equal(dp.dueForCheck({ ...base, signed_at: iso(now - 29 * DAY), checked_at: null }, now), false, "不满 30 天不核对");
  assert.equal(dp.dueForCheck({ ...base, signed_at: iso(now - 31 * DAY), checked_at: null }, now), true);
  assert.equal(dp.dueForCheck({ ...base, signed_at: iso(now - 31 * DAY), checked_at: iso(now - 3600_000) }, now), false, "刚核对过（6 小时内）不再核对");
  assert.equal(dp.dueForCheck({ ...base, signed_at: null, checked_at: iso(now - 2 * DAY) }, now), true, "没有签名时刻：每天核对一次以取得它");
  assert.equal(dp.dueForCheck({ ...base, signed_at: null, checked_at: iso(now - 3600_000) }, now), false);
  assert.equal(dp.dueForCheck(null, now), false);
  // 停用（平台停用、团队停用成员）只锁不清：满 30 天不加紧核对，每天看一次方式变没变
  assert.equal(dp.dueForCheck({ ...base, reason: "disabled", signed_at: iso(now - 31 * DAY), checked_at: iso(now - 3 * 3600_000) }, now), false);
  assert.equal(dp.dueForCheck({ ...base, reason: "disabled", signed_at: iso(now - 31 * DAY), checked_at: iso(now - 2 * DAY) }, now), true);
  const { dataDir } = machine();
  putLock(dataDir, "teama", "ten_teama", { signed_at: iso(now - 31 * DAY) });
  putLock(dataDir, "studio", "ten_studio", { signed_at: iso(now - 31 * DAY) });
  putLock(dataDir, "teamb", "ten_other", { signed_at: iso(now - 31 * DAY) }); // 账号对不上的记录不认
  assert.deepEqual(dp.planChecks(dataDir, now).map((p) => [p.workspace, p.slot, p.current]), [["teama", "legacy", false]], "别的档案：只有记录对得上、到了时间的");
  assert.deepEqual(dp.planChecks(dataDir, now, { current: true }).map((p) => [p.workspace, p.current]), [["studio", true]], "拉起正常内核之前：只看当前打开的那一个");
});

test("FX3（SR2-P2-4）：明文锁定记录被删或改坏、封装副本（keys/departed-lock.json）还在——照样安排核对；都不在不核对", () => {
  const now = Date.parse("2026-12-30T00:00:00Z");
  const { dataDir } = machine();
  mkdirSync(join(dataDir, "teama", "keys"), { recursive: true });
  writeFileSync(join(dataDir, "teama", "keys", dp.LOCK_FILE), JSON.stringify({ format: "kwl-sealed/1", iv: "x", tag: "y", ct: "z" }));
  assert.deepEqual(dp.planChecks(dataDir, now).map((p) => p.workspace), ["teama"], "明文不在、封装副本在：安排核对（核对进程补回明文）");
  putLock(dataDir, "teama", "ten_teama", { v: 2 });
  assert.deepEqual(dp.planChecks(dataDir, now).map((p) => p.workspace), ["teama"], "明文改坏：同样安排");
  putLock(dataDir, "teama", "ten_teama", { signed_at: null, checked_at: new Date(now - 3600_000).toISOString() });
  assert.deepEqual(dp.planChecks(dataDir, now), [], "明文完好：按明文的节奏（刚核对过不再核对）");
  assert.deepEqual(dp.planChecks(dataDir, now, { current: true }), [], "当前档案（个人工作室）没有任何锁定记录：不核对");
});

test("清除后只删这个档案自己的密钥包裹；没清（保留、拿不到签名、超时）不删；没有密钥文件不核对、不新生成", async () => {
  const { dataDir, userData } = machine();
  const now = Date.parse("2026-12-30T00:00:00Z");
  putLock(dataDir, "teamb", "ten_teamb", { signed_at: new Date(now - 31 * DAY).toISOString() });
  putLock(dataDir, "teama", "ten_teama", { signed_at: new Date(now - 31 * DAY).toISOString() });
  const spawned: any[] = [];
  const logs: [string, boolean][] = [];
  let verdict: Record<string, string> = { teamb: "kept", teama: "kept" };
  const sw = dp.createDepartedSweeper({
    dataDir,
    userDataDir: userData,
    now: () => now,
    loadKey: async (slot: string) => `key-of-${slot}`,
    spawnCheck: async (o: any) => {
      spawned.push(o);
      if (verdict[o.workspace] === "purged") {
        const { rmSync } = require("node:fs") as typeof import("node:fs");
        rmSync(join(dataDir, o.workspace), { recursive: true, force: true });
      }
      return verdict[o.workspace] === "timeout" ? null : { outcome: verdict[o.workspace], code: verdict[o.workspace], workspace: o.workspace };
    },
    log: (o: string, c: boolean) => logs.push([o, c]),
  });
  // 保留：不删任何密钥
  let r = await sw.sweep();
  assert.deepEqual(r.map((x) => [x.workspace, x.outcome]).sort(), [["teama", "kept"], ["teamb", "kept"]]);
  assert.deepEqual(spawned.map((s) => [s.workspace, s.dbKey, s.allowCurrent]).sort(), [["teama", "key-of-legacy", false], ["teamb", "key-of-p:teamb", false]].sort(), "只交那个档案自己的密钥；不许清当前档案");
  assert.ok(existsSync(join(userData, "ledger-key.p.teamb")));
  // 超时：不删
  verdict = { teamb: "timeout", teama: "kept" };
  spawned.length = 0;
  r = await sw.sweep();
  assert.equal(r.find((x) => x.workspace === "teamb")!.outcome, "timeout");
  assert.ok(existsSync(join(userData, "ledger-key.p.teamb")));
  // 清除：只删 teamb 自己的密钥（连同 .stale-*），teamb2、个人工作室、第一个档案的 ledger-key 不动
  verdict = { teamb: "purged", teama: "kept" };
  r = await sw.sweep();
  assert.equal(r.find((x) => x.workspace === "teamb")!.outcome, "purged");
  assert.ok(!existsSync(join(userData, "ledger-key.p.teamb")) && !existsSync(join(userData, "ledger-key.p.teamb.stale-2026")));
  for (const f of ["ledger-key", "ledger-key.p.studio", "ledger-key.p.teamb2"]) assert.ok(existsSync(join(userData, f)), f);
  assert.ok(logs.some(([o, c]) => o === "purged" && c === false), "主进程记下结果（只有枚举）");
  // 直接调用：只删给定的那一格
  assert.equal(dp.deleteKeyFor(userData, dataDir, "p:studio"), 1);
  writeFileSync(join(userData, "ledger-key.p.studio"), "sealed");
  // 核对进程说清了、工作区却还在（结果不可信）：不删密钥
  const sw3 = dp.createDepartedSweeper({ dataDir, userDataDir: userData, now: () => now, loadKey: async () => "k", spawnCheck: async (o: any) => ({ outcome: "purged", code: "purged", workspace: o.workspace }) });
  await sw3.sweep();
  assert.ok(existsSync(join(userData, "ledger-key")), "工作区还在：不删密钥");
  // 第一个档案（legacy 格）：别的档案还用 legacy 时不删；没人用了才删
  assert.equal(dp.deleteKeyFor(userData, dataDir, "legacy"), 0, "teama 还在用 ledger-key");
  // 没有密钥文件：不核对（绝不为它新生成一把）
  const m2 = machine();
  putLock(m2.dataDir, "teamb", "ten_teamb", { signed_at: new Date(now - 31 * DAY).toISOString() });
  const { rmSync } = require("node:fs") as typeof import("node:fs");
  rmSync(join(m2.userData, "ledger-key.p.teamb"));
  let called = 0;
  const sw2 = dp.createDepartedSweeper({ dataDir: m2.dataDir, userDataDir: m2.userData, now: () => now, loadKey: async () => { called += 1; return "k"; }, spawnCheck: async () => { called += 1; return null; } });
  assert.deepEqual((await sw2.sweep()).map((x) => [x.workspace, x.code]), [["teamb", "no_key"]]);
  assert.equal(called, 0);
});

test("接线：主进程拉起正常内核前先为当前档案核对；提示与到期只给主进程（不转发界面）；内核入口的核对消息不带时钟", () => {
  const main = src("electron/main.cjs");
  assert.match(main, /async function startKernel\(\) \{\n  const bundle = path\.join\(__dirname, "kernel\.bundle\.cjs"\);\n[^\n]*\n  await departedPreStart\(\);/, "拉起正常内核之前先核对当前档案");
  assert.match(main, /msg\.type === "kernel\.departed_hint"[\s\S]{0,200}noteDepartedHint\(DATA_DIR, \{ tid: msg\.tid, member_slug: msg\.member_slug \}\)/);
  assert.match(main, /msg\.type === "kernel\.departed_due"[\s\S]{0,200}restartKernelForIdentity\("正在核对团队空间的资料…", "departed"\)/);
  assert.match(main, /departedCheck: \{ workspace, allow_current: allowCurrent === true \}/);
  assert.doesNotMatch(main, /departedCheck: \{[^}]*now/, "产品入口不传时钟");
  // 转发界面的白名单没有变（这两类消息不会到达渲染进程）
  assert.match(main, /if \(msg && \(msg\.type === "run\.updated" \|\| msg\.type === "run\.settled" \|\| msg\.type === "kernel\.event"\)\)/);
  const entry = src("../../packages/kernel/src/electron-entry.ts");
  assert.match(entry, /runDepartedCheck\(\{ dataRoot: defaultDataDir\(process\.env\), workspace: init\.departedCheck\.workspace, dbKey: init\.dbKey, env: process\.env, allowCurrent: init\.departedCheck\.allowCurrent \}\)/);
  assert.doesNotMatch(entry, /runDepartedCheck\([^)]*now/, "入口不注入时钟");
  assert.match(entry, /msg\.type === "kernel\.departed_hint"\n\s+\? \{ type: "kernel\.departed_hint", tid: msg\.tid, member_slug: msg\.member_slug \}/);
  const k = src("../../packages/kernel/src/index.ts");
  assert.match(k, /if \(departedLock && !LOCKED_METHODS\(method\)\) throw new DomainError\("forbidden", `\$\{lockTextOf\(departedLock\)\}。`, 403, \{ reason: "departed_locked" \}\);/);
  assert.match(k, /shareRelay\.blocked\(\) \|\| departedLock \? null/, "锁定期间不再与同事之间同步");
  assert.match(k, /if \(revoked\(\) \|\| departedLock \|\| !st\.dir/, "锁定期间不再自动备份");
});

test("界面：重新登录页、侧栏提示、移出与停用确认框都写“锁定、30 天后（联网核对时）自动清除、期间重新启用可恢复”；管理员侧写明断网或改本机文件时无法保证、已复制走的收不回（FX3）", () => {
  assert.equal(DEPARTED_LOCK_TEXT, LOCK_TEXT, "界面与内核同一句");
  assert.equal(DEPARTED_LOCK_TEXT, "团队空间的资料已锁定；30 天内团队重新启用你可恢复，到期后这台电脑联网时自动清除");
  const v = reloginView("session_team_removed", "陈氏律师事务所", { other: 0, studio: true, locked: true });
  assert.equal(v.title, "你已不在「陈氏律师事务所」");
  assert.ok(v.lead.endsWith(`${DEPARTED_LOCK_TEXT}。`), v.lead);
  assert.doesNotMatch(v.lead, /仍加密留在本机|都还在/);
  assert.ok(leaveWhere({}).includes(DEPARTED_LOCK_TEXT));
  // 停用了他（签名目录列出本人、方式为停用）：只锁不清——账号已停用页写“恢复后可继续使用”，不说自动清除
  assert.equal(DISABLED_LOCK_TEXT, LOCK_TEXT_DISABLED);
  assert.equal(reloginView("account_disabled", null, { locked: true }).lead, `请联系团队管理员或客服启用后再登录。${DISABLED_LOCK_TEXT}。`);
  assert.doesNotMatch(reloginView("account_disabled", null, { locked: true }).lead, /清除/);
  assert.match(reloginView("account_disabled").lead, /本机的事项与成果都还在/, "没锁定（不是团队停用）照旧");
  const rl = src("src/pages/Relogin.tsx");
  assert.match(rl, /locked: !!x\.departed_lock/);
  // 管理员侧：移出与停用确认框
  // 第 74 批 FX9（设计评分 P6）：三条短句（他会怎样 / 团队资料 / 去处），断网与已复制走的细节收进折叠（removeDetails）
  const rm = removeLines("乙律师", true, { handoverKnown: true });
  assert.equal(rm.length, 3, "知道交接状态时三条");
  assert.equal(rm[1], "他电脑上的团队资料会锁定；30 天后在他电脑联网核对时自动清除，期间重新启用可恢复。");
  assert.equal(removeDetails()[0], "他断网或改动本机文件时无法保证清除，离开前已复制走的内容也收不回；锁定期间管理员也看不到这些资料。");
  assert.doesNotMatch(rm.join(""), /不会被删除/, "原“不会被删除”与 D-325 冲突，已改");
  assert.match(disableLines("乙律师")[0]!, /他电脑上的团队资料会锁定，重新启用后可继续使用。$/, "团队停用成员：只锁不清");
  assert.doesNotMatch(disableLines("乙律师").join(""), /清除/);
  // 运营控制台：平台停用（团队工作空间）只锁不清；团队管理员网页的停用 / 移出与客户端同一口径
  const people = src("../console/pages/people.js");
  assert.match(people, /\.\.\.\(team \? \["他电脑上的团队资料会锁定；恢复后可继续使用；"\] : \[\]\)/);
  const fm = src("../console/pages/firm-members.js");
  assert.match(fm, /他电脑上的团队资料会锁定，重新启用后可继续使用；/);
  assert.match(fm, /他电脑上的团队资料会锁定，30 天后在他电脑联网核对时自动清除，期间重新启用可恢复（离所交接在客户端完成）；他断网或改动本机文件时无法保证，离开前已复制走的内容也收不回；/);
  assert.doesNotMatch(fm, /本地材料不删除|事项与材料在他自己的电脑上/);
  assert.match(leftNoticeText({ team: "某所", how: "removed" }, "我的工作室"), /团队空间的资料已锁定；30 天内团队重新启用你可恢复，到期后这台电脑联网时自动清除。$/);
  for (const l of [...rm, ...disableLines("乙律师"), v.lead]) assert.doesNotMatch(l, /签名|目录|律所根|密钥/, "律师层不出现术语");
});

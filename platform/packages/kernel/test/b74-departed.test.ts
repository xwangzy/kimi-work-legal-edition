/**
 * 第 74 批（V48，D-313 / K-3 / D-315）：离开团队的成员在内核一侧——只收紧；移出已离开的负责人；接手已离开成员的同步管理。
 *
 * 一、纯函数：签名的离开名单（cp_documents 的 directory 一行）与同事名单缓存合并；本人不算；签名且目录未过期才算 confirmed；
 *     0.12.0 接受过的同一版本目录、升级后再收到带离开名单的同一版本不误报“内容不同”。
 * 二、账号体系端到端（真实控制面 1.9.0 + 中继，全程经内核方法）：乙（团队管理员）建团队共享事项一，甲（确认过的电脑）是共同负责人，丙只在名单里；
 *     甲建团队共享事项二（甲负责同步管理），乙是共同负责人。
 *     D-313：甲被移出团队 → 乙的“已离开成员”提醒列出甲（removed、已确认）；事项成员标“已离开团队”、不能接收；名单说离开、签名还没到时只收紧不放宽；
 *     D-315：甲还在团队里时乙不能接手；甲离开后事项二的报错给“由你接手”的出路（不再叫人去找已离开的人、联系中软客服）；乙接手 → 中继与成员链都记乙，
 *     重试回“已由你管理”；接手后乙把甲（负责人）移出、换新密钥，中继读者随之换掉；
 *     乙移出丙（换新密钥）→ 事项一新纪元不包给甲的电脑（甲仍是成员）；甲被重新启用 → 补包裹恢复；再被移出 → K-3 乙确认后把甲（负责人）移出、换新密钥。
 * 三、D-318：整机恢复包不再带恢复托管份额（创始设备的 keys/recovery-shares/ 不读、不带）；旧包（带份额）照样打得开。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-departed-secret-0123456789abcd";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { TEAM_BASIS, exportRootBackup, importText } from "./helpers.ts";
import type { Kernel } from "../src/index.ts";
import type { ProfileHandoff } from "../src/profiles.ts";
import { departedMembers, signedDepartedOf } from "../src/services/departed.ts";
import { FirmGovernance } from "../src/index.ts";
import { parsePublicKeyMap } from "@zr-legal/firm-trust";
import { generateDeviceKeys, generateFirmRoot } from "@zr-legal/keys";
import { mkdirSync, writeFileSync } from "node:fs";
import { collectRecoveryContent, openRecoveryPackage, sealRecoveryPackage, type RecoveryContent } from "../src/services/recovery-package.ts";
import { readRosterCache, writeRosterCache } from "../src/services/team-roster.ts";
import { keysDirOf } from "../src/devices.ts";

/** 律师层的话不讲这些词（D-310）。 */
const JARGON = /中继|控制成员|纪元|包裹|证书|成员链/;
const fault = (code: string, reason?: string) => (e: any) => {
  assert.equal(e?.code, code, `${e?.code}：${e?.message}`);
  if (reason) assert.equal(e?.detail?.reason, reason, JSON.stringify(e?.detail));
  return true;
};

// ───────────────────────── 一、纯函数 ─────────────────────────

test("离开判定：签名名单与同事名单缓存合并；本人不算；签名且目录未过期才算 confirmed；不认识的名单状态按停用", () => {
  const tid = "ten_b74unit";
  const now = Date.parse("2026-11-28T00:00:00Z");
  let body: Record<string, unknown> | null = null;
  const db = { get: () => (body ? { body_json: JSON.stringify(body) } : undefined) } as any;
  const keysDir = mkdtempSync(join(tmpdir(), "kwl-b74-keys-"));
  assert.deepEqual([...departedMembers(db, keysDir, tid, { now })], [], "没有目录、没有名单：空");
  assert.equal(signedDepartedOf(db, tid, now).fresh, false);
  writeRosterCache(keysDir, tid, [
    { user_id: "usr_b74unit_a", member_slug: "a", name: "甲", role: "lawyer", status: "removed", seat: false },
    { user_id: "usr_b74unit_b", member_slug: "b", name: "乙", role: "admin", status: "active", seat: true },
    { user_id: "usr_b74unit_c", member_slug: "c", name: "丙", role: "lawyer", status: "left", seat: false },
    { user_id: "usr_b74unit_me", member_slug: "me", name: "我", role: "lawyer", status: "disabled", seat: false },
  ]);
  const r1 = departedMembers(db, keysDir, tid, { self: "usr_b74unit_me", now });
  assert.deepEqual([...r1.keys()].sort(), ["usr_b74unit_a", "usr_b74unit_c"], "名单里不是 active 的（本人除外）");
  assert.deepEqual(r1.get("usr_b74unit_a"), { reason: "removed", at: null, signed: false, confirmed: false, recent: false }, "只有名单：不算确认");
  body = { expires_at: new Date(now + 86400_000).toISOString(), departed_members: [{ uid: "usr_b74unit_a", at: "2026-11-27T00:00:00.000Z", reason: "disabled" }, { uid: "usr_b74unit_d", at: "2026-11-27T00:00:00.000Z", reason: "left" }, { uid: "bad", at: "x", reason: "left" }] };
  const r2 = departedMembers(db, keysDir, tid, { self: "usr_b74unit_me", now });
  assert.deepEqual(r2.get("usr_b74unit_a"), { reason: "disabled", at: "2026-11-27T00:00:00.000Z", signed: true, confirmed: true, recent: false }, "签名的优先（原因、时刻取签名的）；没记签发时刻的旧目录不算新鲜");
  assert.equal(r2.get("usr_b74unit_d")?.confirmed, true);
  // 第 74 批（D-330 第 5 条，复核 SR-P2-2）：放宽类判定另要求目录 10 分钟内签发
  body = { ...body, issued_at: new Date(now - 10 * 60_000).toISOString() };
  assert.equal(departedMembers(db, keysDir, tid, { now }).get("usr_b74unit_a")?.recent, true, "整 10 分钟内签发：新鲜");
  body = { ...body, issued_at: new Date(now - 10 * 60_000 - 1).toISOString() };
  assert.deepEqual([departedMembers(db, keysDir, tid, { now }).get("usr_b74unit_a")?.confirmed, departedMembers(db, keysDir, tid, { now }).get("usr_b74unit_a")?.recent], [true, false], "超过 10 分钟：仍算确认（收紧照旧），放宽类不认");
  assert.equal(r2.has("bad"), false);
  // 目录过期：仍收紧，但不再算确认
  body = { ...body, expires_at: new Date(now - 1).toISOString() };
  const r3 = departedMembers(db, keysDir, tid, { now });
  assert.deepEqual([r3.get("usr_b74unit_a")?.signed, r3.get("usr_b74unit_a")?.confirmed, r3.get("usr_b74unit_a")?.recent], [true, false, false]);
  assert.equal(r3.has("usr_b74unit_me"), true, "不给 self 时本人也按名单算");
});

// ───────────────────────── 二、账号体系端到端 ─────────────────────────

const PW = "Lawyer2026secure";
let cloud: CloudCp | null = null;
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  await cloud?.close();
});

async function boot(dir: string, o: { keySlot?: "legacy" | "pending" | "profile"; handoff?: unknown } = {}): Promise<Kernel> {
  const { createKernel } = await import("../src/index.ts");
  const env: Record<string, string | undefined> = { ...process.env, ...cloud!.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_BACKUP_TIMER: "off", ZR_SESSION_CHECK_MS: "off", ZR_MODEL_CATALOG_MS: "off", ZR_RELAY_PROBE_MS: "0" };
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
const nextBroadcast = (k: Kernel, type: string) => new Promise<Record<string, unknown>>((resolve) => k.onBroadcast((m) => m.type === type && resolve(m)));
const call = (k: Kernel, m: string, p?: unknown) => k.invoke(m, p) as Promise<any>;

async function registerOn(dir: string, email: string, name: string): Promise<Kernel> {
  let k = await boot(dir);
  const ra = nextBroadcast(k, "kernel.restart_for_identity");
  await k.invoke("account.register", { email, password: PW, name });
  await ra;
  await close(k);
  k = await boot(dir);
  assert.equal((await call(k, "control_plane.sync")).report.steps.seat, "accepted");
  return k;
}

/** 注册个人工作室 → 接受团队邀请 → 换到团队空间档案（账号签发钥直接登记）。返回关着的数据根（之后 boot(dir, { keySlot: "profile" })）。 */
async function joinTeamOn(dir: string, email: string, name: string, code: string): Promise<void> {
  let k = await registerOn(dir, email, name);
  const sw = nextBroadcast(k, "kernel.switch_profile");
  const j = await call(k, "teams.join", { code });
  assert.deepEqual([j.switched, j.enrolling], [true, true], JSON.stringify(j));
  const h1 = (await sw).handoff as ProfileHandoff;
  await close(k);
  k = await boot(dir, { keySlot: "pending", handoff: h1 });
  await nextBroadcast(k, "kernel.restart_for_identity");
  await close(k);
  k = await boot(dir, { keySlot: "profile" });
  assert.equal((await call(k, "control_plane.sync")).report.steps.register, "ok");
  await close(k);
}

/** 成员电脑申请接收团队共享事项 → 管理员确认 → 成员取回换证、重启：返回已是律所根电脑的成员内核。 */
async function confirmDevice(dir: string, admin: Kernel): Promise<Kernel> {
  let k = await boot(dir, { keySlot: "profile" });
  const rq = await call(k, "team.deviceShare.request");
  assert.equal(rq.state, "pending", JSON.stringify(rq));
  await close(k);
  assert.equal((await call(admin, "control_plane.sync")).report.steps.register, "ok");
  // 管理员先看一眼成员页（本机按快照核对申请，才能批准）
  assert.ok((await call(admin, "members.list")).join_requests.some((x: any) => x.id === rq.request_id));
  const ap = await call(admin, "members.approve", { join_request_id: rq.request_id, check_code: rq.check_code.replace(/ /g, ""), verified_how: "in_person" });
  assert.equal(ap.ok, true, JSON.stringify(ap));
  k = await boot(dir, { keySlot: "profile" });
  const restart = nextBroadcast(k, "kernel.restart_for_identity");
  await call(k, "control_plane.sync");
  await restart;
  await close(k);
  k = await boot(dir, { keySlot: "profile" });
  assert.equal((await call(k, "kernel.status")).device_issuer, "firm_root");
  assert.equal((await call(k, "control_plane.sync")).report.steps.register, "ok");
  return k;
}

const keysOf = (k: Kernel, mid: string, epoch: number) => k.db.all<{ wrapped_for: string }>(`SELECT wrapped_for FROM matter_keys WHERE matter_id = ? AND epoch = ?`, [mid, epoch]).map((r) => r.wrapped_for).sort();
const maxEpoch = (k: Kernel, mid: string) => k.db.get<{ e: number }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ?`, [mid])!.e;
/** 管理员端：取最新的签名目录、同事名单（离开名单两路都更新），中继订阅也刷新。 */
async function refreshSignals(k: Kernel): Promise<void> {
  assert.equal((await call(k, "control_plane.sync")).report.ok, true);
  assert.equal((await call(k, "team.roster")).available, true);
  await cloud!.feed.refresh();
}

let kB: Kernel; // 乙：团队管理员（开通团队的律所根电脑）
let dirA = "";
let kA: Kernel; // 甲：确认过的成员电脑（之后是共同负责人）
let userA = "";
let userC = "";
let aidA = "";
let devA = "";
let mid = "";
let mid2 = "";

test("准备：乙开团队、开通同事之间同步；甲（确认过电脑）与丙加入；乙建团队共享事项，甲为共同负责人、丙一起办；乙先同步（同步管理由乙负责）", { timeout: 600_000 }, async () => {
  cloud = await startCloudCp({ tenant: "b74seed", accountCa: true });
  const dirB = mkdtempSync(join(tmpdir(), "kwl-b74-b-"));
  kB = await registerOn(dirB, "b-b74@example.cn", "乙律师");
  assert.equal((await call(kB, "workspace.upgrade", { name: "乙律师事务所" })).ok, true);
  const invA = await call(kB, "team.invites.create", { name: "甲律师", role: "lawyer" });
  const invC = await call(kB, "team.invites.create", { name: "丙律师", role: "lawyer" });
  await exportRootBackup(kB);
  assert.equal((await call(kB, "firm_policy.share_relay_enable")).published, true);
  await close(kB);

  dirA = mkdtempSync(join(tmpdir(), "kwl-b74-a-"));
  await joinTeamOn(dirA, "a-b74@example.cn", "甲律师", invA.code);
  const dirC = mkdtempSync(join(tmpdir(), "kwl-b74-c-"));
  await joinTeamOn(dirC, "c-b74@example.cn", "丙律师", invC.code);

  kB = await boot(dirB);
  kA = await confirmDevice(dirA, kB);
  const stA = await call(kA, "kernel.status");
  userA = stA.user_id;
  devA = (await call(kA, "devices.list")).my_device_id;
  await refreshSignals(kB);
  const r = await call(kB, "team.roster");
  userC = r.members.find((m: any) => m.name === "丙律师").user_id;
  assert.equal(r.members.find((m: any) => m.user_id === userA)?.can_receive, true, "甲的电脑确认过：能接收");
  aidA = (await call(kB, "team.members.list")).members.find((m: any) => m.name === "甲律师").aid;

  const made = await call(kB, "matters.create", { title: "离开团队的负责人", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS, members: [{ user_id: userA, matter_role: "editor" }, { user_id: userC, matter_role: "editor" }] });
  mid = made.matter.matter_id;
  assert.equal((await call(kB, "matters.members.add", { matter_id: mid, user_id: userA, matter_role: "owner" })).devices_wrapped, 1);
  await call(kB, "relay.sync");
  assert.equal((await call(kB, "matters.members.list", { matter_id: mid })).relay_controller, (await call(kB, "kernel.status")).user_id, "乙负责同步管理");
  // 甲收到并写一段（登记过段）
  await call(kA, "control_plane.sync");
  await call(kA, "relay.sync");
  assert.ok((await call(kA, "matters.list")).matters.some((m: any) => m.matter_id === mid), "甲收到了团队共享事项");
  await importText((m, p) => call(kA, m, p), mid, "甲写的.txt", "甲加的材料");
  await call(kA, "relay.sync");
  assert.ok(keysOf(kB, mid, maxEpoch(kB, mid)).includes(devA), "当前纪元包给了甲的电脑");
  // 事项二：甲建、甲先同步（甲负责同步管理），乙是共同负责人；乙收到并写一段（登记过段）
  await call(kA, "team.roster");
  const userB = (await call(kB, "kernel.status")).user_id;
  mid2 = (await call(kA, "matters.create", { title: "甲负责同步的事项", stance: "被告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id;
  assert.equal((await call(kA, "matters.members.add", { matter_id: mid2, user_id: userB, matter_role: "owner" })).devices_wrapped, 1);
  await call(kA, "relay.sync");
  await call(kB, "relay.sync");
  assert.ok((await call(kB, "matters.list")).matters.some((m: any) => m.matter_id === mid2), "乙收到了事项二");
  await importText((m, p) => call(kB, m, p), mid2, "乙写的.txt", "乙加的材料");
  await call(kB, "relay.sync");
  assert.equal((await call(kB, "matters.members.list", { matter_id: mid2 })).relay_controller, userA, "事项二由甲负责同步管理");
  // 甲还在团队里：乙不能接手
  assert.equal((await call(kB, "matters.members.list", { matter_id: mid2 })).takeover, null);
  await assert.rejects(call(kB, "matters.relay_takeover", { matter_id: mid2 }), (e: any) => fault("validation", "controller_active")(e) && /还在团队里/.test(e.message) && !JARGON.test(e.message));
  await assert.rejects(call(kB, "matters.members.add", { matter_id: mid2, user_id: userC }), fault("forbidden", "relay_controller_other"));
});

test("D-313：甲被移出团队——提醒列出、事项成员标已离开且不能接收；名单说离开、签名还没到时只收紧不放宽", { timeout: 300_000 }, async () => {
  await call(kB, "team.members.remove", { aid: aidA });
  // 先只更新名单（签名目录还没取）：收紧照样生效
  assert.equal((await call(kB, "team.roster")).members.find((m: any) => m.user_id === userA)?.status, "removed");
  {
    // 修复 FX5（真实端到端验收 A·P2-3）：本机磁盘上的名单缓存还是旧的（没打开过团队页的负责人电脑上常见）——提醒与事项成员页同一来源，照样列出已离开的负责人
    const kd = keysDirOf(kB.config.workspaceDir);
    const tid = kB.identity.tenantId;
    const fresh = readRosterCache(kd, tid)!;
    writeRosterCache(kd, tid, fresh.members.map((m) => (m.user_id === userA ? { ...m, status: "active" as const } : m)));
    try {
      const d = (await call(kB, "members.departed_in_matters")).items.find((x: any) => x.user_id === userA && x.matter_id === mid);
      assert.deepEqual([d?.reason, d?.matter_role, d?.confirmed], ["removed", "owner", false], JSON.stringify(d));
    } finally {
      writeRosterCache(kd, tid, fresh.members);
    }
  }
  cloud!.setControlPlaneAvailable(false);
  try {
    const l0 = await call(kB, "matters.members.list", { matter_id: mid });
    const a0 = l0.members.find((m: any) => m.user_id === userA);
    assert.deepEqual([a0.departed, a0.departed_reason, a0.departed_confirmed, a0.can_receive], [true, "removed", false, false], JSON.stringify(a0));
    const d0 = (await call(kB, "members.departed_in_matters")).items.find((x: any) => x.user_id === userA && x.matter_id === mid);
    assert.deepEqual([d0?.reason, d0?.confirmed, d0?.matter_role], ["removed", false, "owner"], JSON.stringify(d0));
    // 放宽类（移出负责人）只认签名：连不上中软、只有名单 → 不放行
    await assert.rejects(call(kB, "matters.members.remove", { matter_id: mid, user_id: userA, confirm_departed: true }), (e: any) => fault("validation", "departed_unsigned")(e) && !JARGON.test(e.message));
  } finally {
    cloud!.setControlPlaneAvailable(true);
  }
  await refreshSignals(kB);
  const items = (await call(kB, "members.departed_in_matters")).items.filter((x: any) => x.user_id === userA);
  assert.deepEqual(
    items.map((x: any) => [x.matter_id, x.reason, x.confirmed, x.name]).sort(),
    [
      [mid, "removed", true, "甲律师"],
      [mid2, "removed", true, "甲律师"],
    ].sort(),
    JSON.stringify(items),
  );
  const l1 = await call(kB, "matters.members.list", { matter_id: mid });
  const a1 = l1.members.find((m: any) => m.user_id === userA);
  assert.deepEqual([a1.departed, a1.departed_reason, a1.departed_confirmed, a1.can_receive, a1.matter_role], [true, "removed", true, false, "owner"]);
  assert.equal(l1.members.find((m: any) => m.user_id === userC)?.departed, false);
  assert.equal(l1.takeover, null, "同步管理是乙自己：不用接手");
  assert.equal((await call(kB, "team.roster")).members.find((m: any) => m.user_id === userA)?.can_receive, false);
  assert.equal(kB.db.get<{ status: string }>(`SELECT status FROM devices WHERE device_id = ?`, [devA])?.status, "active", "设备没有吊销（停用可随时启用）");
});

test("D-315：甲负责同步的事项二——报错给“由你接手”的出路；乙接手（中继、成员链都记乙）；重试回已由你管理；接手后移出甲、换新密钥，中继读者换掉", { timeout: 300_000 }, async () => {
  const userB = (await call(kB, "kernel.status")).user_id;
  const l0 = await call(kB, "matters.members.list", { matter_id: mid2 });
  assert.equal(l0.can_manage, false);
  assert.deepEqual(l0.takeover, { available: true, controller_user_id: userA, controller_name: "甲律师", confirmed: true }, JSON.stringify(l0.takeover));
  for (const [m, what] of [["matters.members.add", "加人"], ["matters.members.remove", "移出同事"]] as const) {
    await assert.rejects(call(kB, m, { matter_id: mid2, user_id: m === "matters.members.add" ? userC : userA, confirm_departed: true }), (e: any) => {
      fault("forbidden", "relay_controller_departed")(e);
      assert.equal(e.message, `这个事项的同事之间同步由甲律师负责，他已离开团队：先改由你负责同步，再${what}`);
      assert.doesNotMatch(e.message, /同步管理/, "第 76 批 T-10：律师看到的原句不说“同步管理”");
      assert.doesNotMatch(e.message, /请他来|联系中软客服|办理交接/);
      assert.doesNotMatch(e.message, JARGON);
      assert.deepEqual([e.detail.takeover, e.detail.takeover_confirmed], [true, true]);
      return true;
    });
  }
  // 旧中继（1.8.0 没有接手接口，回 404）：如实说明还没升级，不改任何状态
  const srv = cloud!.relay.server;
  const handlers = srv.listeners("request") as ((req: any, res: any) => void)[];
  srv.removeAllListeners("request");
  srv.on("request", (req, res) => {
    if (String(req.url).endsWith("/control/claim")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    for (const h of handlers) h(req, res);
  });
  try {
    await assert.rejects(call(kB, "matters.relay_takeover", { matter_id: mid2, confirm: true }), (e: any) => fault("provider_unavailable", "relay_claim_unsupported")(e) && !JARGON.test(e.message));
  } finally {
    srv.removeAllListeners("request");
    for (const h of handlers) srv.on("request", h);
  }
  assert.equal((await call(kB, "matters.members.list", { matter_id: mid2 })).relay_controller, userA, "没接手成：仍是甲");
  const t = await call(kB, "matters.relay_takeover", { matter_id: mid2, confirm: true });
  assert.deepEqual([t.controller, t.previous, t.already, t.chain_recorded], [userB, userA, false, true], JSON.stringify(t));
  assert.match(t.lawyer_note, /^已改由你负责这个事项的同事之间同步/);
  assert.match(t.lawyer_note, /甲律师已离开团队，可以把他从事项移出/);
  assert.doesNotMatch(t.lawyer_note, JARGON);
  const tid = (await call(kB, "kernel.status")).tenant_id;
  assert.equal(cloud!.relay.server.tenant(tid)!.controller(mid2), userB, "中继上的控制成员换成乙");
  assert.equal((await call(kB, "matters.member_log", { matter_id: mid2 })).control_to, userB, "成员链上记了 control → 乙");
  assert.ok(kB.db.get(`SELECT 1 AS x FROM audit_events WHERE action = 'matter.relay_takeover' AND object_id = ?`, [mid2]), "操作记录");
  // 回复丢失重试：已由你管理
  const again = await call(kB, "matters.relay_takeover", { matter_id: mid2, confirm: true });
  assert.deepEqual([again.already, again.controller], [true, userB]);
  const l1 = await call(kB, "matters.members.list", { matter_id: mid2 });
  assert.deepEqual([l1.can_manage, l1.takeover, l1.relay_controller], [true, null, userB]);
  // 接手后把甲（已离开的负责人）移出：换新密钥；乙同步后中继读者不含甲的电脑
  const e0 = maxEpoch(kB, mid2);
  const rm = await call(kB, "matters.members.remove", { matter_id: mid2, user_id: userA, confirm_departed: true });
  assert.equal(rm.new_epoch, e0 + 1);
  await call(kB, "relay.sync");
  const seg = cloud!.relay.server.tenant(tid)!.entries.filter((e) => e.mid === mid2).at(-1)!;
  assert.deepEqual([seg.epoch, seg.readers.includes(devA)], [e0 + 1, false], JSON.stringify(seg));
});

test("D-313：甲仍在事项里、乙移出丙（换新密钥）→ 新纪元不包给甲的电脑；甲被重新启用 → 乙同步时补包裹恢复", { timeout: 300_000 }, async () => {
  const e0 = maxEpoch(kB, mid);
  const rm = await call(kB, "matters.members.remove", { matter_id: mid, user_id: userC });
  assert.equal(rm.new_epoch, e0 + 1);
  const ks = keysOf(kB, mid, e0 + 1);
  const devB = (await call(kB, "devices.list")).my_device_id;
  assert.ok(ks.includes(devB) && ks.includes("recovery"), JSON.stringify(ks));
  assert.ok(!ks.includes(devA), `已离开团队的甲的电脑不在新纪元里：${JSON.stringify(ks)}`);
  await call(kB, "relay.sync");
  const seg = cloud!.relay.server.tenant((await call(kB, "kernel.status")).tenant_id)!.entries.filter((e) => e.mid === mid).at(-1)!;
  assert.equal(seg.epoch, e0 + 1);
  assert.ok(!seg.readers.includes(devA), "中继上的读者随之不含甲的电脑");
  // 重新启用：两路信号都撤出 → 乙（处置者）同步时给甲的电脑补包当前纪元
  await call(kB, "team.members.enable", { aid: aidA });
  await refreshSignals(kB);
  assert.equal((await call(kB, "matters.members.list", { matter_id: mid })).members.find((m: any) => m.user_id === userA)?.departed, false);
  await call(kB, "relay.sync");
  assert.ok(keysOf(kB, mid, e0 + 1).includes(devA), "重新启用后补包裹恢复（可逆）");
});

test("K-3：甲又被移出团队 → 乙确认后把甲（负责人）从事项移出：不确认不移、确认即换新密钥；说明不讲术语", { timeout: 300_000 }, async () => {
  await call(kB, "team.members.remove", { aid: aidA });
  await refreshSignals(kB);
  await assert.rejects(call(kB, "matters.members.remove", { matter_id: mid, user_id: userA }), (e: any) => fault("validation", "departed_unconfirmed")(e) && /换新密钥/.test(e.message) && /收不回/.test(e.message) && !JARGON.test(e.message));
  // 第 74 批（D-330 第 5 条，复核 SR-P2-2）：本机这份签名目录是 11 分钟前签发的、又连不上中软（同步不到新的）→ 不移出（departed_stale）；连上后照常
  const dirRow = () => kB.db.get<{ body_json: string }>(`SELECT body_json FROM cp_documents WHERE kind = 'directory'`)!;
  const realBody = dirRow().body_json;
  kB.db.run(`UPDATE cp_documents SET body_json = ? WHERE kind = 'directory'`, [JSON.stringify({ ...JSON.parse(realBody), issued_at: new Date(Date.now() - 11 * 60_000).toISOString() })]);
  cloud!.setControlPlaneAvailable(false);
  try {
    await assert.rejects(call(kB, "matters.members.remove", { matter_id: mid, user_id: userA, confirm_departed: true }), (e: any) => fault("validation", "departed_stale")(e) && /超过 10 分钟没有更新/.test(e.message) && !JARGON.test(e.message));
    assert.equal((await call(kB, "matters.members.list", { matter_id: mid })).members.some((m: any) => m.user_id === userA), true, "没移出");
  } finally {
    cloud!.setControlPlaneAvailable(true);
  }
  const e1 = maxEpoch(kB, mid);
  const rm = await call(kB, "matters.members.remove", { matter_id: mid, user_id: userA, confirm_departed: true });
  assert.equal(rm.new_epoch, e1 + 1);
  assert.match(rm.lawyer_note, /^已把甲律师移出这个事项，并换了新密钥/);
  assert.match(rm.lawyer_note, /已有的副本收不回/);
  assert.doesNotMatch(rm.lawyer_note, JARGON);
  assert.ok(!keysOf(kB, mid, e1 + 1).includes(devA));
  const l = await call(kB, "matters.members.list", { matter_id: mid });
  assert.ok(!l.members.some((m: any) => m.user_id === userA), "甲已不在事项成员里");
  assert.ok(!(await call(kB, "members.departed_in_matters")).items.some((x: any) => x.user_id === userA && x.matter_id === mid), "提醒随之消失");
  const au = kB.db.get(`SELECT 1 AS x FROM audit_events WHERE action = 'matter.member_remove_departed' AND object_id = ?`, [mid]);
  assert.ok(au, "按“移出已离开的负责人”记操作记录");
});

test("D-313 兼容：0.12.0 已接受过的同一版本（不带离开名单）→ 升级后再收到带离开名单的同一版本按“内容未变”接受、记下名单；新版本照常", () => {
  // 独立租户（不抬高乙本所租户的目录高水位）
  const T = "ten_b74compat";
  kB.db.run(`INSERT OR IGNORE INTO tenants (tenant_id, name) VALUES (?, ?)`, [T, T]);
  const g = new FirmGovernance({
    db: kB.db,
    tenantId: T,
    userId: "usr_b74compat_me",
    deviceId: "dev_b74compat_me",
    rootPublicKeyPem: generateFirmRoot().publicKeyPem,
    signer: kB.signer,
    env: {},
    controlPlaneBase: cloud!.base,
    cpKeys: parsePublicKeyMap(cloud!.env.ZR_CONTROL_PLANE_KEYS),
    seatKeys: parsePublicKeyMap(cloud!.env.ZR_SEAT_KEYS),
  });
  const now = Date.now();
  const base = { tid: T, version: 7, issued_at: new Date(now - 1000).toISOString(), expires_at: new Date(now + 10 * 86400_000).toISOString(), devices: [], revoked_devices: [], revoked_seats: [] };
  const seal = (b: unknown) => cloud!.cp.ops.seal("kwl-device-directory", b);
  // 1.8.0 控制面签的这一版（没有 departed_members；0.12.0 / 0.13.0 算同一个摘要）
  assert.deepEqual(g.applyDirectory(seal(base)), { accepted: true, changed: false });
  assert.equal(signedDepartedOf(kB.db, T).list.size, 0);
  const dm = [{ uid: "usr_b74compat_x", at: new Date(now - 5000).toISOString(), reason: "left" }];
  const same = g.applyDirectory(seal({ ...base, departed_members: dm }));
  assert.deepEqual(same, { accepted: true, changed: false }, "同一版本：不报“内容不同”");
  assert.equal(signedDepartedOf(kB.db, T).list.get("usr_b74compat_x")?.reason, "left", "名单记下了");
  assert.equal(g.applyDirectory(seal({ ...base, version: 8, departed_members: [] })).accepted, true);
  assert.equal(signedDepartedOf(kB.db, T).list.size, 0, "新版本撤出即撤出");
  assert.equal(g.applyDirectory(seal({ ...base, version: 7, departed_members: dm })).code, "replayed", "回放的旧版本照旧拒收（名单不能借旧目录回来）");
});

test("D-318：整机恢复包不再带恢复托管份额（创始设备的份额文件不读、不带）；旧恢复包（带 5 份份额）照样打得开", () => {
  const keysDir = mkdtempSync(join(tmpdir(), "kwl-b74-rp-"));
  const dk = generateDeviceKeys();
  writeFileSync(join(keysDir, "device.json"), JSON.stringify(dk));
  const root = generateFirmRoot();
  writeFileSync(join(keysDir, "firm-root.json"), JSON.stringify({ publicKeyPem: root.publicKeyPem, privateKeyPem: root.privateKeyPem, recoveryCode: "x" }));
  mkdirSync(join(keysDir, "recovery-shares"));
  for (let i = 1; i <= 5; i++) writeFileSync(join(keysDir, "recovery-shares", `share-${i}.json`), JSON.stringify({ x: i, y: "secret-share" }));
  const cert = { deviceId: "dev_b74rp_me", memberId: "usr_b74rp_me", signPublicKeyPem: dk.signPublicKeyPem, encPublicKeyPem: dk.encPublicKeyPem } as any;
  const c = collectRecoveryContent({ keysDir, activation: null, tenantId: "ten_b74rp", firmSlug: "b74rp", userSlug: "me", dbKey: "k".repeat(64), device: { deviceId: cert.deviceId, cert }, firm: { rootPublicKeyPem: root.publicKeyPem, recoveryPublicKeyPem: "recovery-pub" } });
  assert.deepEqual(c.recovery_shares, [], "新包不带份额");
  assert.ok(c.firm_root, "创始设备照旧带律所根（管理钥匙）");
  const sealed = sealRecoveryPackage(c, "测试所");
  assert.ok(!sealed.bytes.toString("utf8").includes("secret-share"));
  const opened = openRecoveryPackage(sealed.bytes, sealed.codeText);
  assert.deepEqual(opened.recovery_shares, []);
  assert.ok(!JSON.stringify(opened).includes("secret-share"), "打开后也没有份额");
  // 旧包：第 14～73 批的创始设备恢复包带 5 份份额——照样打得开（导入不读份额，身份与数据从备份恢复）
  const old: RecoveryContent = { ...c, recovery_shares: [1, 2, 3, 4, 5].map((i) => ({ file: `share-${i}.json`, content: { x: i, y: "old" } })) };
  const so = sealRecoveryPackage(old, "测试所");
  const oo = openRecoveryPackage(so.bytes, so.codeText);
  assert.equal(oo.recovery_shares?.length, 5);
  assert.equal(oo.device.device_id, cert.deviceId);
  assert.equal(oo.db_master_key, c.db_master_key);
});

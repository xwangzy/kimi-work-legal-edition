/**
 * 第 74 批（V48，D-314、D-316，A6 K-2 / K-8 / U-6）：负责人转让与离所交接如实。
 *
 * 一、旧律所体系（三台律所根电脑 + 真实控制面与中继，全程经内核方法）：
 *     matters.owner_transfer 的门禁（不是团队共享、不是事项成员、交给自己、角色不对、结案）；
 *     对方还没在这个事项里同步过自己的改动 → 停在“等对方同步一次”（本人仍是负责人、控制权不动）；对方同步后再调 → 交出控制权、本人降为只看；
 *     链上三条成员事件都由本人负责人设备签；之后本人不能再转让、不能再改同事；接手的同事能加人；
 *     控制权交出之前不能把自己降级（members.add 的保护保留）。
 * 二、账号体系（真实控制面 + 账号签发钥；甲的电脑经管理员确认为律所根）：
 *     U-6——交给名单里在用的同事照常；同事被移出团队后，离所交接清单不再把他算作可接手人或“另有负责人”，转让与离所交接如实说“他已不在团队里”；
 *     D-316——members.handover_report 只报两个计数（唯一负责人的进行中团队共享事项数、管同步的事项数），没变不再发；管理员看到成员行的计数，计数 > 0 时要 waive_handover。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-owner-transfer-secret-0123456789";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEAM_BASIS, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel, type Kernel } from "../src/index.ts";
import type { ProfileHandoff } from "../src/profiles.ts";

/** 律师层的话不讲这些词（D-310）。 */
const JARGON = /中继|控制成员|纪元|包裹|证书|密钥/;
const fault = (code: string, reason?: string) => (e: any) => {
  assert.equal(e?.code, code, `${e?.code}：${e?.message}`);
  if (reason) assert.equal(e?.detail?.reason, reason, JSON.stringify(e?.detail));
  return true;
};

// ───────────────────────── 一、旧律所体系 ─────────────────────────

const FIRM = "b74t-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
type K = { kernel: Awaited<ReturnType<typeof createKernel>>; dir: string; inv: (m: string, p?: any) => Promise<any> };
let cloud: CloudCp;
let kA: TestKernel;
let kB: K;
let kC: K;

before(async () => {
  cloud = await startCloudCp({ tenant: TID });
  kA = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" }, FIRM);
  await kA.inv("control_plane.sync");
  const second = async (slug: string): Promise<K> => {
    const ws = mkdtempSync(join(tmpdir(), `kwl-b74t-${slug}-`));
    mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
    copyFileSync(join(kA.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
    const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: slug, env: { ...process.env, ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" } });
    return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) };
  };
  kB = await second("bob");
  kC = await second("carol");
  for (const k of [kB, kC, kA, kB, kC]) await k.inv("control_plane.sync");
  const body = { max_mode: "default", auto_preauthorizations: [], fetch_allowlist_extra: [], l3a_standard_model: "deny", share_relay: "allow" };
  const { draft } = await kA.inv("firm_policy.create_draft", { kind: "policy", body });
  await kA.inv("firm_policy.sign", { draft_id: draft.draft_id, expected_digest: draft.digest });
  await kA.inv("firm_policy.publish", { draft_id: draft.draft_id });
  await cloud.feed.refresh();
  for (const k of [kA, kB, kC]) await k.inv("control_plane.sync");
});
after(async () => {
  for (const k of [kB, kC]) await k.kernel.close().catch(() => {});
  await kA.kernel.close();
  await cloud.close();
});

const imp = (k: K | TestKernel, mid: string, fn: string, t: string) =>
  k.inv("materials.import", { matter_id: mid, filename: fn, data_base64: Buffer.from(t, "utf8").toString("base64"), mime: "text/plain" });
const syncAll = async () => {
  for (let i = 0; i < 2; i++) for (const k of [kC, kB, kA]) await k.inv("relay.sync");
};
const roleOf = (k: K | TestKernel, mid: string, u: string) => k.kernel.db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [mid, u])?.matter_role ?? null;

test("负责人转让：门禁；对方没同步过 → 如实停在“等对方同步一次”（本人仍是负责人）；同步后续做 → 交出同步管理、本人降为只看；之后接手的同事能加人", { timeout: 300_000 }, async () => {
  const m = (await kC.inv("matters.create", { title: "转让负责人的合同纠纷", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id as string;
  await kC.inv("matters.members.add", { matter_id: m, user_id: usr("bob"), matter_role: "editor" });
  await imp(kC, m, "丙的材料.txt", "丙");
  await syncAll();
  assert.equal(cloud.relay.server.tenant(TID)!.controller(m), usr("carol"), "丙最先同步：同步由丙管理");

  // 门禁
  const solo = (await kC.inv("matters.create", { title: "只有我", stance: "原告", consent_status: "not_required" })).matter.matter_id as string;
  await assert.rejects(kC.inv("matters.owner_transfer", { matter_id: solo, to_user: usr("bob") }), fault("validation", "not_team"));
  await assert.rejects(kC.inv("matters.owner_transfer", { matter_id: m, to_user: usr("carol") }), fault("validation", "to_invalid"));
  await assert.rejects(kC.inv("matters.owner_transfer", { matter_id: m, to_user: usr("test-lawyer") }), (e: any) => fault("validation", "not_matter_member")(e) && /先把他加进事项/.test(e.message));
  await assert.rejects(kC.inv("matters.owner_transfer", { matter_id: m, to_user: usr("bob"), my_role_after: "owner" }), fault("validation", "my_role_after_invalid"));
  await assert.rejects(kB.inv("matters.owner_transfer", { matter_id: m, to_user: usr("carol") }), (e: any) => e.code === "forbidden" && /只有事项负责人/.test(e.message), "非负责人不能转让");
  // 控制权交出之前不能把自己降级（原保护保留）
  await assert.rejects(kC.inv("matters.members.add", { matter_id: m, user_id: usr("carol"), matter_role: "editor" }), fault("forbidden", "relay_controller_role_change"));

  // ①②：乙设为负责人；③ 乙还没在这个事项里同步过自己的改动 → 停在这一步，丙仍是负责人
  const t0 = await kC.inv("matters.owner_transfer", { matter_id: m, to_user: usr("bob"), my_role_after: "viewer" });
  assert.deepEqual([t0.state, t0.owner_set, t0.control, t0.my_role], ["waiting_sync", true, "waiting_sync", "owner"], JSON.stringify(t0));
  assert.match(t0.lawyer_note, /还差一步：要等.+的电脑在这个事项里同步过一次自己的改动.*再点一次“继续”；在那之前你仍是负责人/);
  assert.doesNotMatch(t0.lawyer_note, JARGON);
  assert.equal(roleOf(kC, m, usr("carol")), "owner", "控制权没交出：不降级本人");
  assert.equal(roleOf(kC, m, usr("bob")), "owner");
  assert.equal(cloud.relay.server.tenant(TID)!.controller(m), usr("carol"));
  // 等待期间再点一次：照样停在这一步（不重复设负责人）
  const t1 = await kC.inv("matters.owner_transfer", { matter_id: m, to_user: usr("bob"), my_role_after: "viewer" });
  assert.deepEqual([t1.state, t1.owner_set], ["waiting_sync", false]);
  // 修复 FX5（A·P2-4）：重进事项成员页仍看得到“还没交完、等谁、怎么继续”（交给谁、交出后自己是什么都记着；对方还没同步过）
  const p0 = (await kC.inv("matters.members.list", { matter_id: m })).transfer_pending;
  assert.deepEqual([p0?.to_user, p0?.my_role_after, p0?.peer_synced], [usr("bob"), "viewer", false], JSON.stringify(p0));
  assert.equal((await kB.inv("matters.members.list", { matter_id: m })).transfer_pending ?? null, null, "只在发起转让的负责人电脑上");
  assert.equal(p0?.departed, false, "对方仍在团队里");
  // 第 74 批 FX9（设计评分 P3-2）：平时也能撤销这次交接——只记一条本机审计、收起待续状态，不改同事名单（乙仍是负责人，如实说）
  await assert.rejects(kB.inv("matters.owner_transfer_cancel", { matter_id: m }), (e: any) => e.code === "forbidden");
  const cx = await kC.inv("matters.owner_transfer_cancel", { matter_id: m });
  assert.deepEqual([cx.cancelled, cx.to_user, cx.departed, cx.to_still_owner], [true, usr("bob"), false, true]);
  assert.equal((await kC.inv("matters.members.list", { matter_id: m })).transfer_pending ?? null, null, "撤销后不再显示");
  await assert.rejects(kC.inv("matters.owner_transfer_cancel", { matter_id: m }), fault("conflict", "no_pending_transfer"));
  assert.equal(roleOf(kC, m, usr("bob")), "owner", "撤销不改同事名单");
  // 重新发起：又停在“等对方同步一次”
  assert.equal((await kC.inv("matters.owner_transfer", { matter_id: m, to_user: usr("bob"), my_role_after: "viewer" })).state, "waiting_sync");
  assert.equal((await kC.inv("matters.members.list", { matter_id: m })).transfer_pending?.to_user, usr("bob"));

  // 乙同步、改一处内容 → 丙再点：交出同步管理，丙降为只看
  await syncAll();
  await imp(kB, m, "乙的材料.txt", "乙");
  await syncAll();
  assert.equal((await kC.inv("matters.members.list", { matter_id: m })).transfer_pending?.peer_synced, true, "收到过乙的改动：提示可以继续");
  const t2 = await kC.inv("matters.owner_transfer", { matter_id: m, to_user: usr("bob"), my_role_after: "viewer" });
  assert.deepEqual([t2.state, t2.owner_set, t2.control, t2.my_role], ["done", false, "done", "viewer"], JSON.stringify(t2));
  assert.match(t2.lawyer_note, /^已把负责人交给.+：你现在是“只看”。以后加人、移出、改角色都由.+来做，同事之间同步的管理也已交给他。$/);
  assert.doesNotMatch(t2.lawyer_note, JARGON);
  assert.equal(cloud.relay.server.tenant(TID)!.controller(m), usr("bob"));
  assert.equal(roleOf(kC, m, usr("carol")), "viewer");
  // 链上：三条成员事件（设乙为负责人、移交、本人降级）都由丙的电脑签、作者是丙
  const log = await kC.inv("matters.member_log", { matter_id: m });
  const mine = log.events.filter((e: any) => e.author_member === usr("carol") && e.status === "valid");
  assert.ok(mine.some((e: any) => e.kind === "member" && e.user === usr("bob") && e.role === "owner"), "设乙为负责人");
  assert.ok(mine.some((e: any) => e.kind === "control"), "移交记入成员链");
  assert.ok(mine.some((e: any) => e.kind === "member" && e.user === usr("carol") && e.role === "viewer"), "本人降为只看");
  assert.ok(log.events.every((e: any) => e.author_member !== usr("test-lawyer")), "管理员不经任何成员事件");
  const au = kC.kernel.db.all<{ action: string }>(`SELECT action FROM audit_events WHERE object_id = ? AND action LIKE 'matter.owner_transfer%'`, [m]).map((r) => r.action);
  assert.deepEqual(au.sort(), ["matter.owner_transfer", "matter.owner_transfer_cancelled", "matter.owner_transfer_waiting", "matter.owner_transfer_waiting", "matter.owner_transfer_waiting"]);
  assert.equal((await kC.inv("matters.members.list", { matter_id: m })).transfer_pending ?? null, null, "交完后不再显示");

  // 交出之后：丙不能再转让、不能再改同事；乙同步后是负责人且能加人
  await assert.rejects(kC.inv("matters.owner_transfer", { matter_id: m, to_user: usr("bob") }), (e: any) => e.code === "forbidden" && /只有事项负责人/.test(e.message));
  await assert.rejects(kC.inv("matters.members.add", { matter_id: m, user_id: usr("test-lawyer"), matter_role: "editor" }), (e: any) => e.code === "forbidden");
  await syncAll();
  assert.equal(roleOf(kB, m, usr("carol")), "viewer", "乙的电脑上丙也是只看");
  const lB = await kB.inv("matters.members.list", { matter_id: m });
  assert.deepEqual([lB.my_role, lB.is_owner, lB.can_manage, lB.relay_controller], ["owner", true, true, usr("bob")], JSON.stringify(lB));
  const add = await kB.inv("matters.members.add", { matter_id: m, user_id: usr("test-lawyer"), matter_role: "editor" });
  assert.equal(add.matter_id, m);
  // 丙只看：不能再写
  await syncAll();
  await assert.rejects(imp(kC, m, "只看还写.txt", "x"), (e: any) => /只看|没有|不能/.test(e.message));
});

test("负责人转让：交给已是负责人的同事（不必再设）且本人不管同步时，只把本人降为一起办；结案的不能转", { timeout: 300_000 }, async () => {
  // 乙建事项、丙为负责人；乙最先同步（同步由乙管理）。丙把负责人“交给”乙：② 不必再设，③ 丙不是管理同步的人，④ 丙降为一起办
  const m = (await kB.inv("matters.create", { title: "共同负责的事项", stance: "被告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id as string;
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("carol"), matter_role: "owner" });
  await imp(kB, m, "乙.txt", "乙");
  await syncAll();
  assert.equal(cloud.relay.server.tenant(TID)!.controller(m), usr("bob"));
  assert.equal(roleOf(kC, m, usr("carol")), "owner");
  const t = await kC.inv("matters.owner_transfer", { matter_id: m, to_user: usr("bob") });
  assert.deepEqual([t.state, t.owner_set, t.control, t.my_role], ["done", false, "not_needed", "editor"], JSON.stringify(t));
  assert.match(t.lawyer_note, /你现在是“一起办”。以后加人、移出、改角色都由.+来做。$/);
  assert.equal(roleOf(kC, m, usr("carol")), "editor");
  await syncAll();
  assert.equal(roleOf(kB, m, usr("carol")), "editor", "乙的电脑认这条降级（丙在因果过去里是负责人）");
  // 结案的不能转：先请重新打开
  const m2 = (await kB.inv("matters.create", { title: "结案的事项", stance: "被告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id as string;
  await kB.inv("matters.members.add", { matter_id: m2, user_id: usr("carol"), matter_role: "editor" });
  await kB.inv("matters.close", { matter_id: m2 });
  await assert.rejects(kB.inv("matters.owner_transfer", { matter_id: m2, to_user: usr("carol") }), (e: any) => e.code === "conflict" && /已结案/.test(e.message));
  assert.equal(roleOf(kB, m2, usr("bob")), "owner");
});

// ───────────────────────── 二、账号体系（真实控制面带账号设备签发钥；甲的电脑经管理员确认为律所根） ─────────────────────────

const PW = "Lawyer2026secure";
let acloud: CloudCp | null = null;
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  await acloud?.close();
});
async function boot(dir: string, o: { keySlot?: "legacy" | "pending" | "profile"; handoff?: unknown } = {}): Promise<Kernel> {
  const env: Record<string, string | undefined> = { ...process.env, ...acloud!.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_BACKUP_TIMER: "off", ZR_SESSION_CHECK_MS: "off", ZR_MODEL_CATALOG_MS: "off", ZR_RELAY_SYNC_MS: "off", ZR_HANDOVER_REPORT_MS: "off" };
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

/**
 * 团队：乙（管理员，律所根电脑）邀请甲；甲接受邀请、申请接收团队共享事项、乙核对后确认、甲换上律所根证书。返回两边的数据根与甲的成员编号。
 * 与 b72-device-share-confirm 同一流程（这里只取结果）。
 */
async function teamOfTwo(tag: string): Promise<{ dirA: string; dirB: string; userA: string; userB: string; tid: string }> {
  const dirB = mkdtempSync(join(tmpdir(), `kwl-b74-${tag}-b-`));
  let kb = await registerOn(dirB, `b-${tag}@example.cn`, "乙律师");
  assert.equal((await call(kb, "workspace.upgrade", { name: "乙律师事务所" })).ok, true);
  const inv = await call(kb, "team.invites.create", { name: "甲律师", role: "lawyer" });
  const userB = (await call(kb, "kernel.status")).user_id as string;
  await close(kb);
  const dirA = mkdtempSync(join(tmpdir(), `kwl-b74-${tag}-a-`));
  let k = await registerOn(dirA, `a-${tag}@example.cn`, "甲律师");
  const sw = nextBroadcast(k, "kernel.switch_profile");
  const j = await call(k, "teams.join", { code: inv.code });
  assert.deepEqual([j.switched, j.enrolling], [true, true], JSON.stringify(j));
  const h1 = (await sw).handoff as ProfileHandoff;
  await close(k);
  k = await boot(dirA, { keySlot: "pending", handoff: h1 });
  await nextBroadcast(k, "kernel.restart_for_identity");
  await close(k);
  k = await boot(dirA, { keySlot: "profile" });
  assert.equal((await call(k, "control_plane.sync")).report.steps.register, "ok");
  const stA = await call(k, "kernel.status");
  const rq = await call(k, "team.deviceShare.request");
  assert.equal(rq.state, "pending", JSON.stringify(rq));
  await close(k);
  kb = await boot(dirB);
  assert.equal((await call(kb, "control_plane.sync")).report.steps.register, "ok");
  assert.ok((await call(kb, "members.list")).join_requests.some((x: any) => x.id === rq.request_id), "乙先看到申请（批准前须刷新成员页）");
  const ap = await call(kb, "members.approve", { join_request_id: rq.request_id, check_code: rq.check_code.replace(/ /g, ""), verified_how: "in_person" });
  assert.equal(ap.ok, true, JSON.stringify(ap));
  await close(kb);
  k = await boot(dirA, { keySlot: "profile" });
  const restart = nextBroadcast(k, "kernel.restart_for_identity");
  await call(k, "control_plane.sync");
  await restart;
  await close(k);
  k = await boot(dirA, { keySlot: "profile" });
  assert.equal((await call(k, "kernel.status")).device_issuer, "firm_root");
  assert.equal((await call(k, "control_plane.sync")).report.steps.register, "ok");
  await close(k);
  return { dirA, dirB, userA: stA.user_id as string, userB, tid: stA.tenant_id as string };
}

test("账号体系（U-6、D-316）：交给名单里在用的同事照常；交接计数上报（只有两个数）、移出时计数 > 0 要勾选放弃交接；同事被移出团队后——离所交接清单不再把他算作可接手人或“另有负责人”，转让与离所交接都如实说“他已不在团队里”", { timeout: 600_000 }, async () => {
  acloud = await startCloudCp({ tenant: "b74seed", accountCa: true });
  const t = await teamOfTwo("u6");
  const kb = await boot(t.dirB);
  assert.equal((await call(kb, "control_plane.sync")).report.ok, true);
  const mk = async (title: string, role: "editor" | "owner" = "editor") =>
    (await call(kb, "matters.create", { title, stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS, members: role === "editor" ? [{ user_id: t.userA, matter_role: "editor" }] : [] })).matter.matter_id as string;
  const m1 = await mk("交给甲的事项");
  const m2 = await mk("甲离开后还没交的事项");
  const m3 = await mk("另有甲做负责人的事项");
  await call(kb, "matters.members.add", { matter_id: m3, user_id: t.userA, matter_role: "owner" });
  // 交接清单：甲在用、电脑能接收 → 可接手；m3 另有负责人（甲）
  let off = await call(kb, "members.offboarding");
  const item = (r: any, mid: string) => r.matters.find((x: any) => x.matter_id === mid);
  assert.deepEqual([item(off, m2).status, item(off, m2).colleagues.map((c: any) => [c.user_id, c.name])], ["needs_owner", [[t.userA, "甲律师"]]], JSON.stringify(item(off, m2)));
  assert.equal(item(off, m3).status, "ok", "另有在用的负责人");
  // 账号体系里转让（没开通同事之间同步：不涉及同步管理）
  const tr = await call(kb, "matters.owner_transfer", { matter_id: m1, to_user: t.userA });
  assert.deepEqual([tr.state, tr.owner_set, tr.control, tr.my_role, tr.name], ["done", true, "not_needed", "editor", "甲律师"], JSON.stringify(tr));
  assert.equal(item(await call(kb, "members.offboarding"), m1), undefined, "交出后不再是负责人：不在清单里");

  // D-316：乙上报交接计数（只有两个数）：m2 只有乙一位负责人 → 1；m3 另有在用的甲 → 不算；m1 乙已不是负责人
  const rb = await call(kb, "members.handover_report", { force: true });
  assert.deepEqual([rb.sent, rb.counts], [true, { sole_owner_matters: 1, controller_matters: 0 }], JSON.stringify(rb));
  assert.equal((await call(kb, "members.handover_report", {})).reason, "unchanged", "没变：不再发");
  await close(kb);
  // 甲在自己电脑上建了一个只有他负责的团队共享事项并上报
  let ka = await boot(t.dirA, { keySlot: "profile" });
  await call(ka, "matters.create", { title: "甲自己的团队事项", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS });
  const ra = await call(ka, "members.handover_report", { force: true });
  assert.deepEqual([ra.sent, ra.counts.sole_owner_matters], [true, 1], JSON.stringify(ra));
  await close(ka);
  const kb2 = await boot(t.dirB);
  const tm = await call(kb2, "team.members.list");
  assert.equal(tm.handover_supported, true);
  const aRow = (tm.members as any[]).find((m) => m.name === "甲律师");
  assert.deepEqual([aRow.handover.sole_owner_matters, aRow.handover.controller_matters], [1, 0], JSON.stringify(aRow.handover));
  assert.ok(!JSON.stringify(aRow.handover).includes("甲自己的团队事项"), "只有计数，不带标题");
  // 甲被移出团队：计数 > 0 → 要勾选“放弃交接”
  await assert.rejects(call(kb2, "team.members.remove", { aid: aRow.aid }), (e: any) => e?.detail?.reason === "handover_pending");
  const rmA = await call(kb2, "team.members.remove", { aid: aRow.aid, waive_handover: true });
  assert.equal(rmA.ok, true, JSON.stringify(rmA));
  assert.equal(rmA.handover.sole_owner_matters, 1);
  await close(kb2);
  const kb3 = await boot(t.dirB);
  ka = kb3;
  off = await call(ka, "members.offboarding");
  assert.deepEqual([item(off, m2).status, item(off, m2).colleagues], ["needs_archive", []], "已离开的同事不算可接手人：按只在这台电脑上的事项导出归档");
  assert.equal(item(off, m3).status, "needs_archive", "已离开的负责人不算“另有负责人”（原来显示“已交接好”）");
  await assert.rejects(call(ka, "matters.owner_transfer", { matter_id: m2, to_user: t.userA }), (e: any) => fault("member_not_in_team", "removed")(e) && /^甲律师已不在团队里（已离开团队）：不能把负责人交给他$/.test(e.message));
  await assert.rejects(call(ka, "members.offboard_handoff", { matter_id: m2, to_user: t.userA }), (e: any) => fault("member_not_in_team", "removed")(e) && /已不在团队里：不能交给他，请选另一位同事/.test(e.message) && !/同步暂时有异常/.test(e.message));
  // D-316：甲离开后 m3 只剩乙一位负责人 → 乙的计数随之变为 2
  const rb2 = await call(ka, "members.handover_report", {});
  assert.deepEqual([rb2.sent, rb2.counts], [true, { sole_owner_matters: 2, controller_matters: 0 }], JSON.stringify(rb2));
  await close(ka);
});

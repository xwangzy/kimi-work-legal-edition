/**
 * 第 74 批（V48，D-314、D-316，A6 K-2 / K-8 / U-6）：负责人转让与离所交接如实。
 *
 * 一、旧律所体系（三台律所根电脑 + 真实控制面与中继，全程经内核方法）：
 *     matters.owner_transfer 的门禁（不是团队共享、不是事项成员、交给自己、角色不对、结案）；
 *     对方还没在这个事项里同步过自己的改动 → 停在“等对方同步一次”（本人仍是负责人、控制权不动）；对方同步后再调 → 交出控制权、本人降为只看；
 *     链上三条成员事件都由本人负责人设备签；之后本人不能再转让、不能再改同事；接手的同事能加人；
 *     控制权交出之前不能把自己降级（members.add 的保护保留）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-owner-transfer-secret-0123456789";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel } from "../src/index.ts";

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
  const m = (await kC.inv("matters.create", { title: "转让负责人的合同纠纷", stance: "原告", consent_status: "not_required", collab_scope: "team" })).matter.matter_id as string;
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

  // 乙同步、改一处内容 → 丙再点：交出同步管理，丙降为只看
  await syncAll();
  await imp(kB, m, "乙的材料.txt", "乙");
  await syncAll();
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
  assert.deepEqual(au.sort(), ["matter.owner_transfer", "matter.owner_transfer_waiting", "matter.owner_transfer_waiting"]);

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
  const m = (await kB.inv("matters.create", { title: "共同负责的事项", stance: "被告", consent_status: "not_required", collab_scope: "team" })).matter.matter_id as string;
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
  const m2 = (await kB.inv("matters.create", { title: "结案的事项", stance: "被告", consent_status: "not_required", collab_scope: "team" })).matter.matter_id as string;
  await kB.inv("matters.members.add", { matter_id: m2, user_id: usr("carol"), matter_role: "editor" });
  await kB.inv("matters.close", { matter_id: m2 });
  await assert.rejects(kB.inv("matters.owner_transfer", { matter_id: m2, to_user: usr("carol") }), (e: any) => e.code === "conflict" && /已结案/.test(e.message));
  assert.equal(roleOf(kB, m2, usr("bob")), "owner");
});

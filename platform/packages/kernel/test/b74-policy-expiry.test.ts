/**
 * 第 74 批（V48，D-319，A7 K-1 / K-2）：同事之间同步的规则到期与过期，成员与管理员都说得清。
 *
 * 一、纯函数：shareRelayReminderOf（生效中 7 天内 / 已过期 / 其余 null）、pendingSignatureOf（只给“别人已签、我还没签、未达门限”）。
 * 二、旧律所体系（律所版门限 2；真实控制面 + 中继，全程经内核方法）：
 *     - 管理员 A 发起开通 → 管理员 B 的 kernel.status 出现 share_relay_pending_signature（按需取草稿、缓存；A 自己不出现）；B 确认后清掉；
 *     - 续期 5 天 → 到期前 7 天提醒 { days_left: 5 }，成员（非管理员）同样给，但成员没有“等你确认”；
 *     - 规则过期（改本机已接受规则的到期时刻模拟时钟走过）：relay.status 带 policy_fallback_reason = expired；事项成员页 sync = expired；
 *       kernel.status.share_relay_expiring 仍给出（state = expired，原来过期那一刻变 null）；relay.status 同样带上；team.refresh_share_state 按节流同步；
 *       签名人不足照旧是 unknown（不是 expired）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-policy-expiry-secret-0123456789";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { TEAM_BASIS, exportRootBackup, makeKernel, type TestKernel } from "./helpers.ts";
import type { Kernel } from "../src/index.ts";
import { pendingSignatureOf, shareRelayManageReason, shareRelayReminderOf } from "../src/services/share-relay-policy.ts";

const DAY = 86_400_000;

test("纯函数：到期提醒——生效中 7 天内给天数；过期且过期前允许同步给 state = expired；没开通、签名人不足、还早为 null", () => {
  const now = Date.parse("2026-11-28T00:00:00Z");
  const base = { source: "control_plane", fallbackReason: null, effectiveAllows: true, effectiveExpiresAt: "2026-12-03T00:00:00Z", latestAllows: true, latestExpiresAt: "2026-12-03T00:00:00Z" };
  assert.deepEqual(shareRelayReminderOf(base, now), { days_left: 5 }, "与第 73 批同形");
  assert.equal(shareRelayReminderOf({ ...base, effectiveExpiresAt: "2026-12-20T00:00:00Z" }, now), null, "还早");
  assert.equal(shareRelayReminderOf({ ...base, effectiveAllows: false }, now), null, "没开通");
  const expired = { ...base, source: "strictest_fallback", fallbackReason: "expired", effectiveAllows: false, latestExpiresAt: "2026-11-27T00:00:00Z" };
  assert.deepEqual(shareRelayReminderOf(expired, now), { days_left: 0, state: "expired", expired_at: "2026-11-27T00:00:00Z" });
  assert.equal(shareRelayReminderOf({ ...expired, latestAllows: false }, now), null, "过期前本来就没开通同步：不说“同步已过期”");
  assert.equal(shareRelayReminderOf({ ...expired, fallbackReason: "signers_insufficient" }, now), null, "签名人不足不是过期");
  assert.equal(shareRelayReminderOf({ ...expired, fallbackReason: "none_received" }, now), null);
  assert.equal(shareRelayReminderOf({ ...base, source: "local_dev" }, now), null, "开发形态");
});

test("纯函数：等你确认——别人签了、我没签、未达门限才给；团队版（门限 1）不会出现", () => {
  const draft = (signed: string[], mine = false) => ({ kind: "renew" as const, draft: { draft_id: "drf_1", signed_by: signed.map((member_id) => ({ member_id })), signed_by_me: mine } });
  assert.deepEqual(pendingSignatureOf(draft(["usr_a"]), 2), { kind: "renew", draft_id: "drf_1", signatures: 1, threshold: 2 });
  assert.equal(pendingSignatureOf(draft(["usr_a"], true), 2), null, "我已签：不提醒我");
  assert.equal(pendingSignatureOf(draft(["usr_a", "usr_a"]), 3)?.signatures, 1, "同一成员两台电脑只算一个");
  assert.equal(pendingSignatureOf(draft(["usr_a", "usr_b"]), 2), null, "已达门限");
  assert.equal(pendingSignatureOf(draft([]), 2), null, "还没人签");
  assert.equal(pendingSignatureOf(draft(["usr_a"]), 1), null, "团队版门限 1");
  assert.equal(pendingSignatureOf(null, 2), null);
});

test("纯函数（10a F-2）：没经团队确认的管理员电脑（账号直接登记）不能开通 / 续期，如实给原因", () => {
  assert.equal(shareRelayManageReason(true, "firm_root"), null);
  assert.equal(shareRelayManageReason(true, "account_ca"), "device_not_confirmed");
  assert.equal(shareRelayManageReason(false, "firm_root"), "not_admin");
  assert.equal(shareRelayManageReason(false, "account_ca"), "not_admin");
});

// ───────────────────────── 二、旧律所体系（律所版，门限 2） ─────────────────────────

const FIRM = "b74e-firm";
const usr = (s: string) => `usr_${FIRM}_${s}`;
let cloud: CloudCp | null = null;
let kA: TestKernel | null = null;
const others: Kernel[] = [];
after(async () => {
  for (const k of others) await k.close().catch(() => {});
  await kA?.kernel.close().catch(() => {});
  await cloud?.close();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** kernel.status 的“等你确认”是后台取草稿的缓存：第一次调用触发，稍后再读。 */
async function pendingOf(inv: TestKernel["inv"]): Promise<any> {
  await inv("kernel.status");
  for (let i = 0; i < 40; i++) {
    await wait(100);
    const p = (await inv("kernel.status")).share_relay_pending_signature;
    if (p) return p;
  }
  return (await inv("kernel.status")).share_relay_pending_signature;
}

test("律所版：另一位管理员发起后，第二位管理员的 kernel.status 有“等你确认”；确认后清掉；续期 5 天两边都有到期提醒；成员也给到期提醒、不给“等你确认”；过期后各处如实", { timeout: 300_000 }, async () => {
  cloud = await startCloudCp({ tenant: `ten_${FIRM}`, edition: "firm" });
  const env = { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_PENDING_SIG_MS: "1000", ZR_SHARE_REFRESH_MS: "1000" };
  kA = await makeKernel(env, FIRM);
  const inv = kA.inv;
  assert.equal((await inv("control_plane.sync")).report.ok, true);
  const ws = mkdtempSync(join(tmpdir(), "kwl-b74e-bob-"));
  mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
  copyFileSync(join(kA.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
  const { createKernel } = await import("../src/index.ts");
  const kb = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: "bob", env: { ...process.env, ...env } });
  others.push(kb);
  const invB = (m: string, p?: any) => kb.invoke(m, p) as Promise<any>;
  assert.equal((await invB("control_plane.sync")).report.ok, true);
  assert.equal((await inv("control_plane.sync")).report.ok, true);

  // 还没有任何草稿：两边都没有“等你确认”，也没有到期提醒
  assert.equal(await pendingOf(invB), null);
  assert.equal((await invB("kernel.status")).share_relay_expiring, null);

  // A 发起开通（门限 2：等 B）
  for (const x of [inv, invB]) await exportRootBackup(x); // 第 75 批 S-3A：持根电脑开通前先导出整机恢复包
  const e1 = await inv("firm_policy.share_relay_enable");
  assert.deepEqual([e1.published, e1.state, e1.signatures, e1.threshold], [false, "pending_second_signature", 1, 2], JSON.stringify(e1));
  const pB = await pendingOf(invB);
  assert.deepEqual([pB?.kind, pB?.signatures, pB?.threshold, pB?.draft_id], ["enable", 1, 2, e1.draft_id], JSON.stringify(pB));
  assert.equal(await pendingOf(inv), null, "发起人自己不出现“等你确认”");
  // 不是管理员（合伙人、律师）的电脑不给
  kb.db.run(`UPDATE memberships SET role = 'lawyer' WHERE user_id = ?`, [usr("bob")]);
  assert.equal((await invB("kernel.status")).share_relay_pending_signature, null, "只给管理员电脑");
  kb.db.run(`UPDATE memberships SET role = 'firm_admin' WHERE user_id = ?`, [usr("bob")]);
  // kernel.status 只读缓存，不自动签：B 的签名数仍是 1
  assert.equal((await invB("firm_policy.share_relay_status")).signatures, 1);

  // B 确认 → 发布；“等你确认”清掉
  const eB = await invB("firm_policy.share_relay_enable");
  assert.deepEqual([eB.published, eB.state], [true, "allowed"], JSON.stringify(eB));
  await cloud.feed.refresh();
  assert.equal((await inv("control_plane.sync")).report.ok, true);
  assert.equal((await invB("kernel.status")).share_relay_pending_signature, null, "签过即清");
  assert.equal((await inv("kernel.status")).share_relay_expiring, null, "还有 30 天：不提醒");

  // 续期 5 天（A 发起、B 确认）：到期前 7 天提醒
  const r1 = await inv("firm_policy.share_relay_renew", { ttl_days: 5 });
  // 10a F-3（P1）：生效中发起的续期——state 仍是 allowed（同步照常），没发布、等 B：pending 如实给出（界面据此说“已发起续期，还需另一位管理员确认”）
  assert.deepEqual([r1.published, r1.state, r1.pending?.kind, r1.pending?.signed_by_me, r1.pending?.signatures], [false, "allowed", "renew", true, 1], JSON.stringify(r1));
  assert.match(r1.lawyer_note, /还需另一位管理员/);
  assert.equal((await pendingOf(invB))?.kind, "renew", "续期同样提醒第二位管理员");
  // 10a F-4：B 看到的是这一份自己的到期时刻（5 天，不是 30 天），并知道它会把现行的到期日提前
  const sB = await invB("firm_policy.share_relay_status");
  assert.deepEqual([sB.state, sB.pending?.kind, sB.pending?.signed_by_me], ["allowed", "renew", false], JSON.stringify(sB));
  const pendDays = Math.round((Date.parse(sB.pending.expires_at) - Date.now()) / DAY);
  assert.equal(pendDays, 5, sB.pending.expires_at);
  assert.equal(sB.pending.shortens_from, sB.expires_at, "现行 30 天的规则会被提前到 5 天后");
  // 确认的必须是界面上看到的那一份：带错编号即拒，不签
  await assert.rejects(invB("firm_policy.share_relay_renew", { draft_id: "drf_0000000000000000" }), (e: any) => e.code === "conflict" && e.detail?.reason === "draft_changed");
  await assert.rejects(invB("firm_policy.share_relay_renew", { draft_id: "bad" }), (e: any) => e.code === "validation");
  assert.equal((await invB("firm_policy.share_relay_status")).pending?.signatures, 1, "没签");
  const r2 = await invB("firm_policy.share_relay_renew", { draft_id: sB.pending.draft_id });
  assert.deepEqual([r2.published, r2.days_left], [true, 5], JSON.stringify(r2));
  // 10a F-6：发起人 A 打开团队页（policy = true）即同步到 B 刚发布的那一版，不必等下一次例行同步
  assert.notEqual((await inv("firm_policy.share_relay_status")).days_left, 5, "A 还停在旧版本");
  assert.deepEqual(await inv("team.refresh_share_state"), { refreshed: false, sync: "ok" }, "不带 policy：已开通照旧不同步");
  await wait(1_100);
  const rfA = await inv("team.refresh_share_state", { policy: true });
  assert.equal(rfA.refreshed, true, JSON.stringify(rfA));
  assert.equal((await inv("firm_policy.share_relay_status")).days_left, 5, "打开团队页即看到新有效期");
  assert.deepEqual(await inv("team.refresh_share_state", { policy: true }), { refreshed: false, sync: "ok" }, "节流内不再同步");
  assert.deepEqual((await inv("kernel.status")).share_relay_expiring, { days_left: 5 });
  assert.deepEqual((await inv("relay.status")).share_relay_expiring, { days_left: 5 }, "团队页那一行从 relay.status 拿到同一份");
  // 成员（非管理员）同样有到期提醒，没有“等你确认”
  kA.kernel.db.run(`UPDATE memberships SET role = 'lawyer' WHERE user_id = ?`, [usr("test-lawyer")]);
  const stM = await inv("kernel.status");
  assert.deepEqual([stM.member_role, stM.share_relay_expiring, stM.share_relay_pending_signature], ["lawyer", { days_left: 5 }, null]);
  kA.kernel.db.run(`UPDATE memberships SET role = 'firm_admin' WHERE user_id = ?`, [usr("test-lawyer")]);

  // 团队共享事项（加 B），同步一次
  const made = await inv("matters.create", { title: "到期演练的事项", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS, members: [{ user_id: usr("bob"), matter_role: "editor" }] });
  const mid = made.matter.matter_id as string;
  assert.deepEqual((await inv("relay.sync")).push.errors, []);
  assert.equal((await inv("matters.members.list", { matter_id: mid })).sync, "ok");
  const okSt = await inv("relay.status");
  assert.deepEqual([okSt.blocked, okSt.policy_fallback, okSt.policy_fallback_reason], [null, false, null]);

  // ── 规则过期：把本机已接受的最后一份规则的到期时刻改到一小时前（模拟时钟走过；生产入口不能注入时钟，A7 §4.2） ──
  const past = new Date(Date.now() - 3600_000).toISOString();
  kA.kernel.db.run(`UPDATE firm_policies SET doc_json = json_set(doc_json, '$.expires_at', ?) WHERE version = (SELECT MAX(version) FROM firm_policies)`, [past]);
  const rs = await inv("relay.status");
  assert.deepEqual([rs.blocked, rs.policy_fallback, rs.policy_fallback_reason], ["not_allowed", true, "expired"], JSON.stringify(rs));
  assert.deepEqual(rs.share_relay_expiring, { days_left: 0, state: "expired", expired_at: past });
  const st = await inv("kernel.status");
  assert.deepEqual(st.share_relay_expiring, { days_left: 0, state: "expired", expired_at: past }, "过期后提醒不消失（原来回 null）");
  const lm = await inv("matters.members.list", { matter_id: mid });
  assert.equal(lm.sync, "expired", "事项成员页如实是“已过期”，不是没有说明的 unknown");
  const sv = await inv("firm_policy.share_relay_status");
  assert.deepEqual([sv.state, sv.fallback_reason], ["expired", "expired"]);
  // 成员打开团队页：按节流同步一次（管理员可能刚续期）；控制面上仍是同一版本，sync 仍是 expired
  const rf = await inv("team.refresh_share_state", { matter_id: mid });
  assert.equal(rf.sync, "expired", JSON.stringify(rf));
  // 本机照常写，改动留到续期后再发：发件不收发（not_allowed），不报错
  const push = await inv("relay.sync").catch((e: any) => e);
  assert.ok(!push?.push?.uploaded, "过期期间不发出");

  // 签名人不足（不是过期）照旧是 unknown：恢复到期时刻、停用 B 的电脑
  kA.kernel.db.run(`UPDATE firm_policies SET doc_json = json_set(doc_json, '$.expires_at', ?) WHERE version = (SELECT MAX(version) FROM firm_policies)`, [new Date(Date.now() + 5 * DAY).toISOString()]);
  assert.equal((await inv("matters.members.list", { matter_id: mid })).sync, "ok");
  await inv("devices.revoke", { device_id: `dev_${FIRM}_bob`, reason: "用例：签名人不足" });
  const rs2 = await inv("relay.status");
  assert.deepEqual([rs2.policy_fallback, rs2.policy_fallback_reason], [true, "signers_insufficient"]);
  assert.equal((await inv("matters.members.list", { matter_id: mid })).sync, "unknown");
  assert.equal((await inv("kernel.status")).share_relay_expiring, null, "签名人不足不说“已过期”（团队页策略行另有说明）");
});

/**
 * V55 G0⑧ f、e（内核侧，真实控制面）：
 * - 加电脑 / 入组的 12 位核对码：只能输入对方屏幕上的，核对方式必选；连续三次不一致自动拒绝并通知；次数记在本机库里，刷新、重启都不清零。
 * - 本人名下多了一台电脑：在原来的电脑上一直提示到本人回答；“不是我的”→ 那台电脑被移除、风控与管理员收到通知；连不上时先记下、联网补送。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-join-check-secret-0123456789ab";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TeamCloud, call, type Member } from "./team-cloud.ts";
import type { Kernel } from "../src/index.ts";

let t: TeamCloud;
let mate: Member;
let risk: Member;
before(async () => {
  t = await TeamCloud.start("v55jc");
  mate = await t.join("bing", "律师丙", "lawyer", false);
  risk = await t.join("ding", "律师丁");
  const partner = await t.join("yi", "合伙人乙", "partner", false);
  t.appointRisk(risk.uid, t.admin.uid, partner.uid);
  await t.syncAll(t.admin, mate, risk);
});
after(async () => t?.close());
const reason = (code: string, r: string) => (e: any) => {
  assert.deepEqual([e.code, e.detail?.reason], [code, r], e.message);
  return true;
};
const other = (code: string) => code.replace(/\d$/, (x) => String((Number(x) + 1) % 10));
const notices = async (k: Kernel, kind: string) => (await call(k, "governance.notices")).notices.filter((n: any) => n.kind === kind);

test("核对码：界面拿不到；核对方式必选；三次不一致自动拒绝、重启也不清零、通知风控；重新申请后照常能批", { timeout: 600_000 }, async () => {
  const rq = await call(mate.k, "team.deviceShare.request");
  await call(t.admin.k, "control_plane.sync");
  const row = async (id: string) => (await call(t.admin.k, "members.list")).join_requests.find((x: any) => x.id === id);
  const r0 = await row(rq.request_id);
  assert.deepEqual([r0.check_code, r0.code_required, r0.code_locked ?? false, r0.code_mismatches], [null, true, false, 0], JSON.stringify(r0));
  const ap = (code: string | undefined, how?: string) => call(t.admin.k, "members.approve", { join_request_id: rq.request_id, ...(code ? { check_code: code } : {}), ...(how ? { verified_how: how } : {}) });
  await assert.rejects(ap(undefined, "phone"), reason("validation", "check_code_required"));
  await assert.rejects(ap(rq.check_code), reason("validation", "verified_how_required"));
  await assert.rejects(ap(rq.check_code, "email"), reason("validation", "verified_how_required"));
  assert.equal((await row(rq.request_id)).code_mismatches, 0, "没填全的不算一次核对");

  await assert.rejects(ap(other(rq.check_code), "phone"), (e: any) => reason("conflict", "check_code_mismatch")(e) && e.detail.left === 2 && /风控律师丁/.test(e.message));
  // 管理员电脑重启：次数还在
  await t.shut(t.admin.k);
  t.admin.k = await t.boot(t.admin.dir);
  await call(t.admin.k, "control_plane.sync");
  assert.equal((await row(rq.request_id)).code_mismatches, 1);
  await assert.rejects(ap(other(rq.check_code), "phone"), (e: any) => e.detail.left === 1);
  await assert.rejects(ap(other(rq.check_code), "phone"), reason("check_code_locked", "check_code_locked"));
  await assert.rejects(ap(rq.check_code, "in_person"), (e: any) => ["check_code_locked", "conflict", "not_found"].includes(e.code), "锁定后给对的码也不批");
  const jr = t.tenant.joinRequests.get(rq.request_id);
  assert.deepEqual([jr.status, jr.decided_by], ["rejected", "check_code"]);
  // 云端把这份申请又列成待批（出错或被改动）：这台电脑记着已锁定，照样不批
  Object.assign(jr, { status: "pending", decided_by: null });
  assert.equal((await row(rq.request_id)).code_locked, true);
  await assert.rejects(ap(rq.check_code, "in_person"), reason("check_code_locked", "check_code_locked"));
  Object.assign(jr, { status: "rejected", decided_by: "check_code" });
  const n = await notices(risk.k, "check_code_locked");
  assert.equal(n.length, 1, "风控收到通知");
  assert.ok(!JSON.stringify(n).includes(rq.check_code), "通知里没有核对码");
  const acts = t.admin.k.db.all<{ action: string }>(`SELECT action FROM audit_events WHERE action LIKE 'member.join_check%'`).map((x) => x.action);
  assert.deepEqual(acts, ["member.join_check_mismatch", "member.join_check_mismatch", "member.join_check_mismatch", "member.join_check_locked"]);

  // 重新申请：新的申请从零数；一致、写明方式 → 批准，方式进审计与控制面
  await call(mate.k, "control_plane.sync");
  const again = await call(mate.k, "team.deviceShare.request");
  assert.notEqual(again.request_id, rq.request_id);
  await call(t.admin.k, "control_plane.sync");
  assert.equal((await row(again.request_id)).code_mismatches, 0);
  assert.equal((await call(t.admin.k, "members.approve", { join_request_id: again.request_id, check_code: again.check_code.replace(/ /g, ""), verified_how: "phone" })).ok, true);
  assert.ok(t.admin.k.db.get(`SELECT 1 AS x FROM audit_events WHERE action = 'member.verified_phone'`));
  assert.ok((await notices(risk.k, "device_added")).some((x: any) => x.refs.member === mate.uid && /核对方式/.test(x.text)));
});

test("本人名下多了一台电脑：一直提示到回答；离线先记下、联网补送；“不是我的”→ 那台被移除、风控收到红色通知", { timeout: 600_000 }, async () => {
  t.cloud.cp.ops.account("admin-v55jc@example.cn")!.device_limit = 3;
  const login = async (): Promise<{ k: Kernel; dev: string }> => {
    const dir = mkdtempSync(join(tmpdir(), "kwl-v55jc-second-"));
    let k = await t.boot(dir);
    const r = new Promise((res) => k.onBroadcast((m) => m.type === "kernel.restart_for_identity" && res(m)));
    await call(k, "account.login", { email: "admin-v55jc@example.cn", password: "Lawyer2026secure" });
    await r;
    await t.shut(k);
    k = await t.boot(dir);
    await call(k, "control_plane.sync");
    return { k, dev: (await call(k, "devices.list")).my_device_id };
  };
  const a = await login();
  await call(t.admin.k, "control_plane.sync");
  const pend = async () => (await call(t.admin.k, "devices.own_pending")).items;
  const p = (await pend()).find((x: any) => x.device_id === a.dev);
  assert.ok(p, JSON.stringify(await pend()));
  assert.deepEqual([p.text, p.receives_team_matters], ["你的名下新登记了一台电脑。", false]);
  assert.ok((await pend()).some((x: any) => x.device_id === a.dev), "不点不消失");
  // 冒名加进来的那台反过来否认本人原来的电脑：云端不收，本机把回答撤回、说清原因，原来的电脑没被移除
  const first = (await call(t.admin.k, "devices.list")).my_device_id;
  // 这台电脑第一次取名单时就认识它，平时不会提示；这里直接放一条提示进去，等同于改装过的客户端
  a.k.db.run(`INSERT OR IGNORE INTO own_device_notices (tenant_id, device_id, key_digest, kind, trust, seen_at) SELECT tenant_id, device_id, key_digest, 'existing', trust, ? FROM device_directory WHERE device_id = ? AND is_current = 1`, [new Date().toISOString(), first]);
  assert.ok((await call(a.k, "devices.own_pending")).items.some((x: any) => x.device_id === first));
  await assert.rejects(call(a.k, "devices.own_answer", { device_id: first, answer: "not_mine" }), reason("conflict", "receipt_older_device"));
  assert.equal(t.tenant.devices.get(first).revoked_at ?? null, null);
  assert.ok((await call(a.k, "devices.own_pending")).items.some((x: any) => x.device_id === first), "没收的回答不算数，照旧提示");
  // 别人名下的、自己这台都不能答
  await assert.rejects(call(risk.k, "devices.own_answer", { device_id: a.dev, answer: "not_mine" }), (e: any) => e.code === "not_found");
  const mine = await call(t.admin.k, "devices.own_answer", { device_id: a.dev, answer: "mine" });
  assert.deepEqual([mine.sent, (await pend()).length], [true, 0]);
  assert.equal(t.tenant.devices.get(a.dev).revoked_at ?? null, null);

  // 再来一台不认识的：离线回答 → 记下、如实说没送到；联网同步后补送、那台被移除
  const b = await login();
  await call(t.admin.k, "control_plane.sync");
  t.cloud.setControlPlaneAvailable(false);
  const off = await call(t.admin.k, "devices.own_answer", { device_id: b.dev, answer: "not_mine" });
  assert.equal(off.sent, false);
  assert.match(off.text, /还没有通知到.*联网后会自动补送.*打电话告诉合伙人乙/);
  assert.equal((await pend()).some((x: any) => x.device_id === b.dev), false, "已回答过的不再提示");
  t.cloud.setControlPlaneAvailable(true);
  t.admin.k.db.run(`UPDATE cp_outbox SET next_at = NULL`); // 退避时刻到了
  await call(t.admin.k, "control_plane.sync");
  assert.ok(t.tenant.devices.get(b.dev).revoked_at, "那台电脑被移除");
  assert.ok((await notices(risk.k, "device_denied")).some((x: any) => x.level === "critical" && x.refs.device_id === b.dev));
  await assert.rejects(call(t.admin.k, "devices.own_answer", { device_id: b.dev, answer: "mine" }), (e: any) => ["conflict", "not_found"].includes(e.code), "说过不是自己的，不能再改口");
});

/**
 * V55 G0⑥⑦、G1a、G1c（内核侧，真实控制面 + 真实中继）：
 * - 团队事项的删除与解除保全要本所风控确认：没有记录做不了；发起人、负责人确认不了；确认后 14 天内能做；同事那边没有确认记录的删除声明不执行。
 * - 风控只有“确认”的权力：看不到没被加入的事项；两人任命不合规的，本机不认。
 * - 被移出的电脑先把移出的计数报到中软再擦；离线就不擦。离职停用 → 负责人的电脑自动移出并换密钥。
 * - 保留期：团队缺省、负责人只能延长。审计导出与每日链头。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-second-person-secret-0123456789";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { exportEventRows, refreshChain, storeIncomingEvents } from "../src/member-log.ts";
import { TEAM_BASIS, importText, makeKernel } from "./helpers.ts";
import { TeamCloud, call, type Member } from "./team-cloud.ts";
import { governanceBody, isRisk, liveConfirmation } from "../src/services/firm-governance.ts";
import { noteActivity } from "../src/services/activity-outbox.ts";

let t: TeamCloud;
let owner: Member; // 合伙人乙：事项负责人
let mate: Member; // 律师丙：事项成员
let risk: Member; // 律师丁：风控，不在事项里
let gone: Member; // 律师戊：后来离职
before(async () => {
  t = await TeamCloud.start("v55sp");
  owner = await t.join("yi", "合伙人乙", "partner");
  mate = await t.join("bing", "律师丙");
  risk = await t.join("ding", "律师丁");
  gone = await t.join("wu", "律师戊");
  await t.syncAll(t.admin, owner, mate, risk, gone);
});
after(async () => t?.close());

const fault = (code: string, reason: string) => (e: any) => {
  assert.equal(e?.code, code, `${e?.code}：${e?.message}`);
  assert.equal(e?.detail?.reason, reason, `${e?.message} ${JSON.stringify(e?.detail)}`);
  return true;
};
async function shared(title: string): Promise<string> {
  const mid = (await call(owner.k, "matters.create", { title, stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS, members: [{ user_id: mate.uid, matter_role: "editor" }] })).matter.matter_id as string;
  await importText((m, p) => call(owner.k, m, p), mid, "材料.txt", `${title}的材料`);
  assert.deepEqual((await call(owner.k, "relay.sync")).push.errors, []);
  await call(mate.k, "relay.sync");
  assert.ok((await call(mate.k, "matters.list")).matters.some((m: any) => m.matter_id === mid), "同事收到了");
  return mid;
}
const lifecycle = (m: Member, mid: string) => call(m.k, "matters.lifecycle", { matter_id: mid });
const epoch = (m: Member, mid: string) => m.k.db.get<{ e: number }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ?`, [mid])!.e;

test("还没有风控：团队事项删不了、提不了申请，如实说该怎么办；个人事项不受影响", { timeout: 600_000 }, async () => {
  const title = "甲公司与乙公司买卖合同纠纷";
  const mid = await shared(title);
  await call(owner.k, "matters.close", { matter_id: mid });
  const lc = await lifecycle(owner, mid);
  assert.deepEqual([lc.second_person.needed, lc.second_person.risk_names, lc.second_person.delete.ok], [true, [], false], JSON.stringify(lc.second_person));
  await assert.rejects(call(owner.k, "matters.purge", { matter_id: mid, confirm_title: title, early: true, reason: "客户要求" }), fault("risk_confirm_required", "no_confirmation"));
  await assert.rejects(call(owner.k, "matters.confirmation_request", { matter_id: mid, action: "delete", reason: "early" }), (e: any) => fault("conflict", "risk_role_missing")(e) && /一位管理员或合伙人提名，另一位确认/.test(e.message));
  assert.equal((await lifecycle(owner, mid)).lifecycle.lifecycle, "closed", "什么都没动");
  // 个人事项：照旧本人就能删
  const solo = (await call(owner.k, "matters.create", { title: "只有我的事项", stance: "原告", consent_status: "not_required" })).matter.matter_id;
  await call(owner.k, "matters.close", { matter_id: solo });
  assert.deepEqual((await lifecycle(owner, solo)).second_person, { needed: false });
  assert.equal((await call(owner.k, "matters.purge", { matter_id: solo, confirm_title: "只有我的事项", early: true, reason: "建错了" })).lifecycle.lifecycle, "purged");
});

test("风控确认后才能删：发起人与负责人确认不了、风控看不到内容；确认 → 删除 → 同事那边照样停止同步", { timeout: 600_000 }, async () => {
  t.appointRisk(risk.uid, t.admin.uid, owner.uid);
  await t.syncAll(t.admin, owner, mate, risk);
  assert.ok(isRisk(owner.k.db, owner.k.identity.tenantId, risk.uid));
  const ov = await call(risk.k, "governance.overview");
  assert.deepEqual([ov.me_risk, ov.risk.map((r: any) => r.name)], [true, ["律师丁"]], JSON.stringify(ov));

  const title = "丙公司股权转让纠纷";
  const mid = await shared(title);
  await call(owner.k, "matters.close", { matter_id: mid });
  const rq = await call(owner.k, "matters.confirmation_request", { matter_id: mid, action: "delete", reason: "early" });
  assert.equal(rq.confirmation.status, "pending");
  assert.equal(rq.confirmation.why_not, "这是你自己发起的，须由风控确认");
  assert.equal((await call(owner.k, "matters.confirmation_request", { matter_id: mid, action: "delete", reason: "early" })).duplicate, true, "重复提不再发一份");
  await assert.rejects(call(owner.k, "matters.purge", { matter_id: mid, confirm_title: title, early: true, reason: "x" }), fault("risk_confirm_required", "no_confirmation"));
  await assert.rejects(call(owner.k, "matters.confirmation_decide", { confirmation_id: rq.confirmation.id, decision: "confirm", checked: true }), fault("forbidden", "confirm_self"));
  await assert.rejects(call(mate.k, "matters.confirmation_decide", { confirmation_id: rq.confirmation.id, decision: "confirm", checked: true }), (e: any) => ["not_found", "forbidden"].includes(e.code));

  // 风控：收到申请与通知，但看不到事项名与内容
  const mine = (await call(risk.k, "matters.confirmations")).items.find((c: any) => c.id === rq.confirmation.id);
  assert.deepEqual([mine.can_decide, mine.title, mine.requested_by_name], [true, null, "合伙人乙"], JSON.stringify(mine));
  const notes = await call(risk.k, "governance.notices");
  const n = notes.notices.find((x: any) => x.kind === "confirm_requested");
  assert.ok(n && n.matter_title === null && !JSON.stringify(n).includes("股权转让"), JSON.stringify(n));
  assert.ok(!(await call(risk.k, "matters.list")).matters.some((m: any) => m.matter_id === mid));
  for (const m of ["matters.members.list", "matters.lifecycle", "matters.get"]) await assert.rejects(call(risk.k, m, { matter_id: mid }), (e: any) => ["not_found", "forbidden"].includes(e.code), m);
  await call(risk.k, "relay.sync");
  assert.equal(risk.k.db.get(`SELECT 1 AS x FROM matters WHERE matter_id = ?`, [mid]), undefined, "同步之后本机也没有这个事项");
  assert.equal(owner.k.db.all<{ wrapped_for: string }>(`SELECT wrapped_for FROM matter_keys WHERE matter_id = ?`, [mid]).some((r) => r.wrapped_for.includes("ding")), false);

  await assert.rejects(call(risk.k, "matters.confirmation_decide", { confirmation_id: rq.confirmation.id, decision: "confirm" }), /请先勾选/);
  const done = await call(risk.k, "matters.confirmation_decide", { confirmation_id: rq.confirmation.id, decision: "confirm", checked: true });
  assert.equal(done.confirmation.status, "confirmed");
  await t.syncAll(owner, mate);
  const g = (await lifecycle(owner, mid)).second_person.delete;
  assert.deepEqual([g.ok, g.confirmed_by_name], [true, "律师丁"], JSON.stringify(g));
  assert.equal((await lifecycle(owner, mid)).second_person.release_hold.ok, false, "确认删除不等于确认解除保全");
  const p = await call(owner.k, "matters.purge", { matter_id: mid, confirm_title: title, early: true, reason: "客户书面要求" });
  assert.equal(p.lifecycle.lifecycle, "purged");
  await t.cloud.feed.refresh();
  await call(mate.k, "relay.sync");
  assert.equal((await call(mate.k, "matters.members.list", { matter_id: mid })).sync, "deleted", "同事那边有同一份确认记录：认这次删除");
  // 中继把“已执行”报给控制面：治理文件继续列着这份确认（给离线的同事核对），但不能凭它再删一次
  const listed = () => governanceBody(mate.k.db, mate.k.identity.tenantId)!.confirmations.find((c) => c.matter_id === mid);
  for (let i = 0; i < 50 && !listed()?.executed_at; i++) {
    await new Promise((r) => setTimeout(r, 100));
    await call(mate.k, "control_plane.sync");
  }
  assert.ok(listed()?.executed_at && Date.parse(listed()!.expires_at) > Date.now());
  assert.deepEqual(liveConfirmation(mate.k.db, mate.k.identity.tenantId, { matterId: mid, action: "delete", chainOwners: [owner.uid], actor: owner.uid }), { ok: false, reason: "no_confirmation" });
});

test("没有确认记录的删除声明（绕过本机门禁的改装客户端）：同事那边不执行，留着内容并说明", { timeout: 600_000 }, async () => {
  const title = "丁公司建设工程合同纠纷";
  const mid = await shared(title);
  await call(owner.k, "matters.close", { matter_id: mid });
  // 改装的负责人客户端：在自己电脑上伪造一份确认就删（只放进自己的库，没有经过控制面）
  const db = owner.k.db;
  const tid = owner.k.identity.tenantId;
  const row = db.get<{ body_json: string; version: number }>(`SELECT body_json, version FROM firm_governance WHERE tenant_id = ?`, [tid])!;
  const body = JSON.parse(row.body_json);
  const fake = { id: "mcf_forged00000001", action: "delete", matter_id: mid, requested_by: owner.uid, owners: [owner.uid], confirmed_by: risk.uid, confirmed_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400_000).toISOString() };
  db.run(`UPDATE firm_governance SET body_json = ? WHERE tenant_id = ?`, [JSON.stringify({ ...body, confirmations: [fake] }), tid]);
  // 中继也被骗过（它以为有确认）：真的把中软上的副本删了，并把负责人签的声明交给同事电脑——只剩同事电脑自己这一道
  const feed = t.cloud.feed as unknown as { deleteConfirmation: (...a: unknown[]) => unknown };
  const real = feed.deleteConfirmation;
  feed.deleteConfirmation = () => fake;
  try {
    await call(owner.k, "matters.purge", { matter_id: mid, confirm_title: title, early: true, reason: "绕过" });
    await call(owner.k, "relay.sync");
  } finally {
    feed.deleteConfirmation = real;
  }
  db.run(`UPDATE firm_governance SET body_json = ? WHERE tenant_id = ?`, [row.body_json, tid]);
  await t.cloud.feed.refresh();
  await call(mate.k, "relay.sync");
  const ml = await call(mate.k, "matters.members.list", { matter_id: mid });
  assert.notEqual(ml.sync, "deleted", JSON.stringify(ml.sync));
  assert.ok(mate.k.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM document_versions WHERE matter_id = ?`, [mid])!.n > 0, "丙的内容还在");
  await importText((m, p) => call(mate.k, m, p), mid, "照常写.txt", "没有转只读");
  await call(mate.k, "relay.sync");
  const warn = mate.k.db.get<{ v: string }>(`SELECT v FROM relay_kv WHERE k = ?`, [`delwarn:${mid}`]);
  assert.equal(JSON.parse(warn?.v ?? "{}").why, "unconfirmed", "中继说删了，这台电脑没见到风控确认，不认");
  assert.equal(mate.k.db.get(`SELECT 1 AS x FROM relay_kv WHERE k = ?`, [`deleted:${mid}`]), undefined);
});

test("解除保全：设置照旧，解除要风控确认；个人事项照旧", { timeout: 600_000 }, async () => {
  const mid = await shared("戊公司租赁合同纠纷");
  await call(owner.k, "matters.hold", { matter_id: mid, on: true, reason: "法院调取" });
  await assert.rejects(call(owner.k, "matters.hold", { matter_id: mid, on: false }), fault("risk_confirm_required", "no_confirmation"));
  assert.equal((await lifecycle(owner, mid)).lifecycle.legal_hold, true, "保全还在");
  const rq = await call(owner.k, "matters.confirmation_request", { matter_id: mid, action: "release_hold", reason: "other" });
  await call(risk.k, "matters.confirmation_decide", { confirmation_id: rq.confirmation.id, decision: "confirm", checked: true });
  await call(owner.k, "control_plane.sync");
  assert.equal((await call(owner.k, "matters.hold", { matter_id: mid, on: false })).lifecycle.legal_hold, false);
  // 同一份确认只用一次：14 天内再设保全，不能拿它再解除
  await call(owner.k, "matters.hold", { matter_id: mid, on: true, reason: "又有新的调取" });
  await assert.rejects(call(owner.k, "matters.hold", { matter_id: mid, on: false }), fault("risk_confirm_required", "no_confirmation"));
  const again = await call(owner.k, "matters.confirmation_request", { matter_id: mid, action: "release_hold", reason: "other" });
  assert.notEqual(again.confirmation.id, rq.confirmation.id);
  await call(risk.k, "matters.confirmation_decide", { confirmation_id: again.confirmation.id, decision: "confirm", checked: true });
  await call(owner.k, "control_plane.sync");
  assert.equal((await call(owner.k, "matters.hold", { matter_id: mid, on: false })).lifecycle.legal_hold, false, "重新确认后可以，前一份用过的不挡着");
  const solo = (await call(owner.k, "matters.create", { title: "个人事项", stance: "原告", consent_status: "not_required" })).matter.matter_id;
  await call(owner.k, "matters.hold", { matter_id: solo, on: true, reason: "x" });
  assert.equal((await call(owner.k, "matters.hold", { matter_id: solo, on: false })).lifecycle.legal_hold, false);
});

test("治理文件：两人任命不合规的不认、同版本换内容与版本回退都不收、过期后不能据此删除", { timeout: 300_000 }, async () => {
  const { db, identity } = owner.k;
  const cur = governanceBody(db, identity.tenantId)!;
  const g = (await import("../src/services/firm-governance.ts")).FirmGovernanceService;
  const alerts: string[] = [];
  const make = (now = Date.now()) => new g({ db, tenantId: identity.tenantId, userId: identity.userId, call: null, openSigned: (e) => e as never, alert: (_a, c, s) => void alerts.push(`${c}:${s ?? ""}`), audit: () => {}, now: () => now });
  const save = db.get<{ body_json: string; version: number }>(`SELECT body_json, version FROM firm_governance WHERE tenant_id = ?`, [identity.tenantId])!;
  const at = new Date().toISOString();
  const r = (uid: string, a: string, c: string) => ({ uid, appointed_by: a, confirmed_by: c, at });
  const next = { ...cur, version: cur.version + 1, issued_at: at, risk: [r(mate.uid, mate.uid, owner.uid), r(risk.uid, owner.uid, risk.uid), r(mate.uid, owner.uid, owner.uid)] };
  assert.equal(make().apply(next).accepted, true);
  assert.deepEqual([isRisk(db, identity.tenantId, mate.uid), isRisk(db, identity.tenantId, risk.uid)], [false, false], "自己提自己、自己确认自己、一人两签都不算");
  assert.equal(alerts.filter((a) => a.startsWith("risk_entry_invalid")).length, 3, alerts.join("\n"));
  assert.equal(make().apply({ ...next, risk: [r(mate.uid, owner.uid, t.admin.uid)] }).code, "governance_content_conflict");
  assert.equal(make().apply({ ...next, version: cur.version - 1 }).code, "governance_version_regressed");
  assert.equal(make(Date.parse(next.expires_at) + 1).apply({ ...next, version: next.version + 1 }).code, "governance_expired");
  // 确认记录本身不合规（控制面出错或被改动）：确认人是发起人、是事项负责人、没有风控任命——一律不算
  const confirm = (over: Record<string, unknown>) => ({ id: "mcf_sample00000001", action: "delete", matter_id: "mat_x", requested_by: owner.uid, owners: [owner.uid], confirmed_by: risk.uid, confirmed_at: at, expires_at: new Date(Date.now() + 86400_000).toISOString(), ...over });
  const live = (c: Record<string, unknown>, chainOwners: string[] = [owner.uid]) => {
    db.run(`UPDATE firm_governance SET body_json = ? WHERE tenant_id = ?`, [JSON.stringify({ ...JSON.parse(save.body_json), confirmations: [c] }), identity.tenantId]);
    return liveConfirmation(db, identity.tenantId, { matterId: "mat_x", action: "delete", chainOwners, actor: owner.uid }).ok;
  };
  db.run(`UPDATE firm_governance SET version = ? WHERE tenant_id = ?`, [save.version, identity.tenantId]);
  db.run(`UPDATE risk_appointments SET ended_at = NULL WHERE user_id = ?`, [risk.uid]);
  db.run(`UPDATE risk_appointments SET at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?`, [risk.uid]);
  assert.equal(live(confirm({})), true);
  assert.equal(live(confirm({ requested_by: risk.uid })), false, "发起人自己确认");
  assert.equal(live(confirm({ owners: [owner.uid, risk.uid] })), false, "申请时是负责人");
  assert.equal(live(confirm({}), [owner.uid, risk.uid]), false, "成员链上是负责人");
  assert.equal(live(confirm({ confirmed_by: mate.uid })), false, "没有风控任命");
  db.run(`UPDATE firm_governance SET body_json = ?, version = ? WHERE tenant_id = ?`, [save.body_json, save.version, identity.tenantId]);
});

test("保留期：团队缺省、负责人只能选更长的；重新打开再结案也不能变短；个人事项照旧", { timeout: 600_000 }, async () => {
  t.tenant.governance.retention_days = 1825;
  await t.syncAll(owner);
  const mid = await shared("己公司劳动争议");
  assert.equal((await lifecycle(owner, mid)).retention_default_days, 1825);
  await assert.rejects(call(owner.k, "matters.close", { matter_id: mid, retention_years: 1 }), fault("validation", "retention_below_firm"));
  const days = (iso: string) => Math.round((Date.parse(iso) - Date.now()) / 86400_000);
  const c1 = (await call(owner.k, "matters.close", { matter_id: mid })).lifecycle.retention_until;
  assert.equal(days(c1), 1825);
  await call(owner.k, "matters.reopen", { matter_id: mid });
  const c2 = (await call(owner.k, "matters.close", { matter_id: mid, retention_years: 20 })).lifecycle.retention_until;
  assert.ok(days(c2) > 7000);
  await call(owner.k, "matters.reopen", { matter_id: mid });
  assert.equal((await call(owner.k, "matters.close", { matter_id: mid })).lifecycle.retention_until, c2, "上一次定到 20 年：不能借重新打开缩短");
  const solo = (await call(owner.k, "matters.create", { title: "个人事项二", stance: "原告", consent_status: "not_required" })).matter.matter_id;
  assert.ok(days((await call(owner.k, "matters.close", { matter_id: solo, retention_years: 1 })).lifecycle.retention_until) <= 366);
});

/** 风控在控制台点“允许清除”（接口本身由控制面用例验证），随治理文件下发。 */
async function allowErase(mid: string, uid: string): Promise<void> {
  const g = t.tenant.governance;
  g.erase_removed.push({ matter_id: mid, uid, events: g.removals[mid].map((x: any) => x.event_id), by: risk.uid, at: new Date().toISOString() });
}

test("被移出的电脑：连不上就不擦，报到中软之后也只是封存，风控允许了才擦；上报只有编号、时刻与人数", { timeout: 600_000 }, async () => {
  const mid = await shared("庚公司知识产权纠纷");
  const r = await call(owner.k, "matters.members.remove", { matter_id: mid, user_id: mate.uid });
  assert.equal(r.removed, mate.uid);
  await call(owner.k, "relay.sync");
  await importText((m, p) => call(mate.k, m, p), mid, "移出后还写.txt", "发不出去");
  await call(mate.k, "relay.sync"); // 发件时中继说他已不是读者：本机由此得知被移出
  t.cloud.setControlPlaneAvailable(false);
  await assert.rejects(call(mate.k, "matters.remove_local_copy", { matter_id: mid, confirm_title: "庚公司知识产权纠纷" }), fault("provider_unavailable", "removal_not_reported"));
  assert.ok(mate.k.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM document_versions WHERE matter_id = ?`, [mid])!.n > 0, "没报到：还没擦");
  t.cloud.setControlPlaneAvailable(true);
  // 负责人那边的上报已送到与否都不影响：被移出的电脑自己报到了才擦
  await call(owner.k, "control_plane.sync");
  const sealed = fault("forbidden", "removed_copy_sealed");
  await assert.rejects(call(mate.k, "matters.remove_local_copy", { matter_id: mid, confirm_title: "庚公司知识产权纠纷" }), sealed);
  assert.equal((await call(mate.k, "matters.get", { matter_id: mid })).matter.removed_sealed, true);
  await allowErase(mid, mate.uid);
  await t.syncAll(mate);
  assert.equal((await call(mate.k, "matters.get", { matter_id: mid })).matter.removed_sealed, false);
  await call(mate.k, "matters.remove_local_copy", { matter_id: mid, confirm_title: "庚公司知识产权纠纷" });
  const got = t.tenant.governance.removals[mid];
  assert.deepEqual([got.length, new Set(got.map((x: any) => x.removed)).size], [2, 1], "负责人与被移出的电脑各报一条，说的是同一个人");
  assert.deepEqual(Object.keys(got[0]).sort(), ["at", "event_id", "lamport", "matter_id", "remaining", "removed"]);
  for (const x of got) assert.deepEqual([x.removed, x.remaining], [mate.uid, 1]);
  assert.ok(!JSON.stringify(t.tenant.governance).includes("庚公司"), "控制面上没有事项名");
  assert.ok((await call(risk.k, "governance.notices")).notices.some((n: any) => n.kind === "members_removed" && n.refs.matter_id === mid), "移出后只剩一个人：风控收到通知");
});

test("自动擦除（经成员链得知被移出）：先报、再封存，风控允许后下次同步自动擦", { timeout: 600_000 }, async () => {
  const mid = await shared("己公司仓储合同纠纷");
  const ws = () => mate.k.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM matter_ws_keys WHERE matter_id = ?`, [mid])!.n;
  const dev = mate.k.db.get<{ device_id: string }>(`SELECT device_id FROM devices WHERE member_id = ? AND status = 'active'`, [mate.uid])!.device_id;
  mate.k.db.run(`INSERT INTO matter_ws_keys (matter_id, gen, device_id, wrapped_key) VALUES (?,1,?,'x')`, [mid, dev]);
  await call(owner.k, "matters.members.remove", { matter_id: mid, user_id: mate.uid });
  // 换新密钥之后的段他解不开，这里直接把成员链事件给到他的电脑（例如同一事项的旧介质里带到的）
  const chain = exportEventRows(owner.k.syncDeps() as never, mid);
  const d = mate.k.syncDeps() as never;
  mate.k.db.tx(() => {
    storeIncomingEvents(d, mid, chain, owner.uid);
    refreshChain(d, mid);
  });
  assert.ok(mate.k.db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NOT NULL`, [mid, mate.uid]), "本机从成员链得知被移出");
  const tick = () => call(mate.k, "control_plane.sync").catch(() => null);
  const settle = () => new Promise((r) => setTimeout(r, 300));
  t.cloud.setControlPlaneAvailable(false);
  await tick();
  await settle();
  assert.equal(ws(), 1, "连不上：没擦");
  t.cloud.setControlPlaneAvailable(true);
  const sent = () => t.tenant.governance.removals[mid]?.some((x: any) => x.removed === mate.uid);
  for (let i = 0; i < 20 && (i < 3 || !sent()); i++) {
    mate.k.db.run(`UPDATE cp_outbox SET next_at = NULL`); // 退避时刻到了
    await tick();
    await settle();
  }
  assert.ok(sent());
  assert.equal(ws(), 1, "报到了也只是封存");
  await allowErase(mid, mate.uid);
  for (let i = 0; i < 20 && ws() > 0; i++) {
    await t.syncAll(mate);
    await settle();
  }
  assert.equal(ws(), 0, "风控允许之后擦了");
  const w = mate.k.db.get<{ noted_at: string; wiped_at: string | null }>(`SELECT noted_at, wiped_at FROM pending_wipes WHERE matter_id = ?`, [mid])!;
  assert.ok(w.wiped_at);
  assert.ok(t.tenant.governance.removals[mid].some((x: any) => x.removed === mate.uid));
});

test("审计导出与每日链头：管理员、合伙人、风控可导出；链头对不上告警", { timeout: 300_000 }, async () => {
  await assert.rejects(call(mate.k, "governance.audit_export", { format: "json" }), (e: any) => e.code === "forbidden");
  const x = await call(owner.k, "governance.audit_export", { format: "json" });
  const doc = JSON.parse(Buffer.from(x.data_base64, "base64").toString("utf8"));
  assert.ok(doc.body.local.some((r: any) => r.action === "matter.delete_confirmed_by"), "删除时用了哪份确认在记录里");
  assert.match(doc.body.scope, /别的同事电脑上的本机记录不在内/);
  const { canonicalJson, verifyBytes } = await import("@zr-legal/keys");
  assert.equal(createHash("sha256").update(canonicalJson(doc.body)).digest("hex"), doc.sha256);
  void verifyBytes;
  const csv = Buffer.from((await call(risk.k, "governance.audit_export", { format: "csv", from: "2020-01-01", to: "2099-01-01" })).data_base64, "base64").toString("utf8");
  assert.ok(csv.startsWith("﻿\"来源\""));
  assert.match(csv, /"收到新电脑的登记".*"device\.directory_added"/);

  const svc = (await import("../src/services/firm-governance.ts")).FirmGovernanceService;
  const { db, identity } = owner.k;
  const alerts: string[] = [];
  const s = new svc({ db, tenantId: identity.tenantId, userId: identity.userId, call: null, openSigned: (e) => e as never, alert: (_a, c) => void alerts.push(c), audit: () => {} });
  db.run(`DELETE FROM cp_audit_heads WHERE tenant_id = ?`, [identity.tenantId]);
  const h = (date: string, seq: number, c: string) => ({ date, seq, hash: c.repeat(64), signed_at: `${date}T16:00:00.000Z` });
  const env = (...heads: unknown[]) => ({ tid: identity.tenantId, issued_at: new Date().toISOString(), heads });
  // 本机没有取过流水时只核链头之间
  const recs = db.all(`SELECT * FROM cp_audit_records WHERE tenant_id = ?`, [identity.tenantId]);
  db.run(`DELETE FROM cp_audit_records WHERE tenant_id = ?`, [identity.tenantId]);
  assert.deepEqual(s.applyAuditHeads(env(h("2026-12-01", 5, "a"), h("2026-12-02", 9, "b"))), { ok: true, stored: 2 });
  assert.equal(s.applyAuditHeads(env(h("2026-12-01", 5, "c"), h("2026-12-02", 9, "b"))).ok, false, "已经留存的一天变了：告警");
  assert.equal(alerts.length, 1, alerts.join());
  assert.equal(s.storedHeads()[0]!.hash, "a".repeat(64), "留存的不被覆盖");
  void recs;
});

test("离职停用：负责人的电脑下次同步时把他移出并换新密钥", { timeout: 600_000 }, async () => {
  const mid = (await call(owner.k, "matters.create", { title: "辛公司仲裁案", stance: "申请人", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS, members: [{ user_id: gone.uid, matter_role: "editor" }] })).matter.matter_id as string;
  await call(owner.k, "relay.sync");
  const e0 = epoch(owner, mid);
  // 控制面：离职停用 = 账号停用 + 名下电脑全部吊销 + 记入 offboarded（控制台上的操作由控制面用例覆盖）
  const st = t.tenant;
  const acc = t.cloud.cp.ops.account("wu-v55sp@example.cn") as any;
  const dev = gone.k.db.get<{ device_id: string }>(`SELECT device_id FROM devices WHERE member_id = ? AND role <> 'node' ORDER BY rowid DESC`, [gone.uid])!.device_id;
  await call(t.admin.k, "team.members.remove", { aid: (await call(t.admin.k, "team.members.list")).members.find((m: any) => m.name === "律师戊").aid });
  if (!st.devices.get(dev)?.revoked_at) t.cloud.cp.ops.revokeDevice(st.tid, dev);
  void acc;
  st.governance.offboarded = [{ uid: gone.uid, at: new Date().toISOString() }];
  // 中继那边也看得出来（读者里还有他的电脑）：还没处理时“本所”页列着
  const pendingRekey = async () => {
    owner.k.db.run(`DELETE FROM relay_kv WHERE k = 'rekey_needed'`); // 平时每 6 小时问一次
    await call(owner.k, "relay.sync");
    return (await call(owner.k, "governance.overview")).rekey_pending.filter((x: any) => x.matter_id === mid);
  };
  await t.cloud.feed.refresh();
  assert.equal((await pendingRekey())[0]?.devices, 1);
  await t.syncAll(owner);
  await call(owner.k, "control_plane.sync");
  for (let i = 0; i < 50 && epoch(owner, mid) === e0; i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(epoch(owner, mid) > e0, `换了新密钥：${JSON.stringify((await call(owner.k, "governance.overview")).offboard_pending)}`);
  const wrapped = owner.k.db.all<{ wrapped_for: string }>(`SELECT wrapped_for FROM matter_keys WHERE matter_id = ? AND epoch = ?`, [mid, epoch(owner, mid)]).map((r) => r.wrapped_for);
  assert.ok(!wrapped.includes(dev), "新密钥没有给他的电脑");
  assert.ok(!(await call(owner.k, "matters.members.list", { matter_id: mid })).members.some((m: any) => m.user_id === gone.uid && !m.removed_at));
  assert.deepEqual((await call(owner.k, "governance.overview")).offboard_pending, []);
  assert.deepEqual(await pendingRekey(), [], "换了新密钥并发出新段之后不再列");
});

test("开发形态（没有控制面）：团队事项照旧不要第二人确认", { timeout: 120_000 }, async () => {
  const k = await makeKernel({}, "v55sp-dev");
  try {
    const mid = (await k.inv("matters.create", { title: "开发形态", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id;
    await k.inv("matters.close", { matter_id: mid });
    assert.equal((await k.inv("matters.purge", { matter_id: mid, confirm_title: "开发形态", early: true, reason: "x" })).lifecycle.lifecycle, "purged");
  } finally {
    await k.kernel.close();
  }
});

test("只看的成员：收得到、本机写不了；编辑者改成只看之后，同步不报错、不留堵着的段", { timeout: 600_000 }, async () => {
  const write = (mid: string) => importText((m, p) => call(mate.k, m, p), mid, "丙写的.txt", "同事写的材料");
  const quiet = async (mid: string) => {
    for (let i = 0; i < 2; i++) {
      const r = await call(mate.k, "relay.sync");
      assert.deepEqual([r.push.errors.filter((x: string) => x !== "relay_copy_missing"), r.status.stuck], [[], 0]); // 前面“中继被骗过”的那个事项照常报副本异常
    }
    assert.equal(mate.k.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM relay_outbox WHERE matter_id = ?`, [mid])!.n, 0);
  };
  const a = (await call(owner.k, "matters.create", { title: "一开始就只看", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS, members: [{ user_id: mate.uid, matter_role: "viewer" }] })).matter.matter_id as string;
  assert.deepEqual((await call(owner.k, "relay.sync")).push.errors, []);
  await call(mate.k, "relay.sync");
  assert.ok((await call(mate.k, "matters.list")).matters.some((m: any) => m.matter_id === a));
  await assert.rejects(write(a));
  await quiet(a);

  const b = await shared("后来改成只看");
  await write(b);
  await call(mate.k, "relay.sync");
  await call(owner.k, "matters.members.add", { matter_id: b, user_id: mate.uid, matter_role: "viewer" });
  assert.deepEqual((await call(owner.k, "relay.sync")).push.errors, []);
  await call(mate.k, "relay.sync");
  await assert.rejects(write(b));
  await quiet(b);
  // 改回编辑者：他能写的照常送到负责人
  await call(owner.k, "matters.members.add", { matter_id: b, user_id: mate.uid, matter_role: "editor" });
  await call(owner.k, "relay.sync");
  await call(mate.k, "relay.sync");
  const doc = (await importText((m, p) => call(mate.k, m, p), b, "改回之后.txt", "改回编辑者之后写的")) as any;
  assert.deepEqual((await call(mate.k, "relay.sync")).push.errors.filter((x: string) => x !== "relay_copy_missing"), []);
  await call(owner.k, "relay.sync");
  assert.ok(owner.k.db.get(`SELECT 1 AS x FROM document_versions WHERE document_version_id = ?`, [doc.document_version_id]), JSON.stringify(doc));
});

test("本所关掉使用统计：已记下没发出的清掉、之后不再记；重新打开后照常", { timeout: 600_000 }, async () => {
  const db = owner.k.db;
  const tid = owner.k.identity.tenantId;
  const ctx = { key: Buffer.alloc(32, 1), off: () => governanceBody(db, tid)?.usage_stats === "off" };
  const pending = () => db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM activity_outbox WHERE sent_at IS NULL AND dropped_at IS NULL`)!.n;
  const before = noteActivity(db, ctx, "deliverable.approved", "art_1", {});
  assert.ok(before);
  assert.ok(pending() >= 1);
  t.tenant.governance = { ...t.tenant.governance, usage_stats_off: { at: new Date().toISOString(), by: t.admin.uid } };
  await call(owner.k, "control_plane.sync");
  assert.equal(governanceBody(db, tid)!.usage_stats, "off");
  assert.equal(noteActivity(db, ctx, "deliverable.approved", "art_2", {}), null);
  assert.equal(pending(), 0);
  assert.equal(db.get(`SELECT 1 AS x FROM activity_outbox WHERE event_id = ?`, [before]), undefined, "关掉之前记下的没有再发出去，直接清掉");
  t.tenant.governance = { ...t.tenant.governance, usage_stats_off: null };
  await call(owner.k, "control_plane.sync");
  assert.ok(noteActivity(db, ctx, "deliverable.approved", "art_3", {}));
});

test("治理文件同步：进行中的一轮取的是变更之前的内容时，后来的调用等到的是新的一轮", async () => {
  const { FirmGovernanceService } = await import("../src/services/firm-governance.ts");
  let n = 0;
  const gates: (() => void)[] = [];
  const svc = new FirmGovernanceService({
    db: { get: () => undefined, all: () => [], run: () => ({ changes: 0 }), tx: (f: () => unknown) => f() } as any, tenantId: "ten_x", userId: "usr_x", openSigned: () => null, alert: () => {}, audit: () => {},
    call: async (_m, path) => {
      if (path === "/v1/firm-governance") { n++; await new Promise<void>((r) => gates.push(r)); }
      return { ok: false, error: "x", status: 404 };
    },
  });
  const first = svc.sync();
  const late = [svc.sync(), svc.sync()];
  assert.equal(n, 1, "不并行跑");
  gates[0]!();
  await first;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(n, 2, "排了一轮，且只排一轮");
  gates[1]!();
  await Promise.all(late);
  assert.equal(n, 2);
});

/**
 * 第 74 批（V48）D7：D-323 两张清单分开、D-324 共享依据、同事电脑上的去向记录不要求本机核对。
 *
 * 一、D-323：团队共享事项的 AI 次处理者清单与只有我相同；按旧团队清单 sp-2026-11-team 记录的授权视为已覆盖（四个强制点同一判定）；
 *     只有我转团队共享不再触发 AI 重新确认；中软作为“同事之间同步的服务方”只在 on_team_share 一段；别的旧版本、为空照旧须重新确认。
 * 二、D-324：设为团队共享（新建 / 转换）时记共享依据（无缺省、“其他”须说明、出处 ≤60 字）；补记（负责人、进行中）；签名审计只留依据类型与摘要；
 *     不是客户授权闸门（有依据不放开 AI、没有依据不拦 AI 与同步）；个人事项不记。
 * 三、共享文件夹两台内核：依据随事项段到同事电脑（只读，记录人是负责人）；同事改不了；篡改、冒名的依据行拒收并告警。
 * 四、去向记录来源：同事任务的预写记录同步过来后，本机清扫不动它、不计入“需要核对”、不能在本机登记对账；升级前已被误标的按任务来源同样排除；
 *     本机自己的结果不明照旧计入、照旧可核对。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-share-basis-secret-0123456789abcdef";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEAM_BASIS, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import type { Kernel } from "../src/index.ts";
import { kapMatterPolicy } from "../src/index.ts";
import { AI_SUBPROCESSORS, LEGACY_TEAM_NOTICE_VERSION, SHARE_SYNC_SERVICE, basisNoticeStale, dataFlowsFor, noticeCovered, subprocessorsFor } from "../src/services/ai-authorization.ts";
import { aiAuthorizedOf, authorizationStateOf } from "../src/egress/gate-host.ts";
import { normalizeShareBasis, SHARE_BASIS_AUDIT_ACTION } from "../src/services/share-basis.ts";

const FULL = { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" };
const REF = "委托代理合同 第 12 条";
const kernels: Kernel[] = [];
after(async () => {
  for (const k of kernels) await k.close().catch(() => {});
});

// ───────────────────────── 一、D-323 ─────────────────────────

test("D-323 纯函数：团队与只有我同一份 AI 次处理者清单；旧团队清单视为已覆盖；同步服务方单列在 on_team_share", () => {
  assert.equal(subprocessorsFor("team"), AI_SUBPROCESSORS);
  assert.equal(subprocessorsFor("personal"), AI_SUBPROCESSORS);
  assert.doesNotMatch(JSON.stringify(AI_SUBPROCESSORS), /加密副本|同事之间同步/, "AI 次处理者里不再有同步的加密副本");
  assert.equal(LEGACY_TEAM_NOTICE_VERSION, "sp-2026-11-team");
  assert.deepEqual([noticeCovered("sp-2026-11"), noticeCovered("sp-2026-11-team"), noticeCovered("sp-2025-01"), noticeCovered(null), noticeCovered("")], [true, true, false, false, false]);
  assert.equal(basisNoticeStale({ basis_notice_version: "sp-2026-11-team", collab_scope: "team" }), false);
  assert.equal(basisNoticeStale({ basis_notice_version: "sp-2026-11-team", collab_scope: "personal" }), false);
  assert.equal(basisNoticeStale({ basis_notice_version: "sp-2025-01", collab_scope: "team" }), true);
  const relay = dataFlowsFor("team", 2).find((f) => f.key === "zr_relay")!;
  assert.deepEqual([relay.label, relay.text, relay.when], ["中软", SHARE_SYNC_SERVICE.role, "on_team_share"]);
  assert.match(SHARE_SYNC_SERVICE.role, /^同事之间同步的服务方：保存加密副本，打不开内容；负责人删除事项后 7 天内清除，备份里的旧副本再过 14 天内清除$/);
  // 四个强制点共用的判定：旧团队清单有效；别的旧版本、为空照旧须重新确认
  const m = (v: string | null, scope: string) => ({ basis: JSON.stringify(FULL), consent_status: "agreed", model_endpoint: "standard", basis_source: "engagement_terms", basis_ref: REF, basis_notice_version: v, collab_scope: scope });
  assert.equal(authorizationStateOf(m("sp-2026-11-team", "team")), "valid");
  assert.equal(authorizationStateOf(m("sp-2026-11-team", "personal")), "valid");
  assert.equal(aiAuthorizedOf(m("sp-2026-11-team", "team")), true);
  assert.equal(authorizationStateOf(m("sp-2026-11", "team")), "valid");
  assert.equal(authorizationStateOf(m("sp-2025-01", "team")), "reconfirm");
  assert.equal(authorizationStateOf(m(null, "team")), "reconfirm");
});

test("D-323 内核：按旧团队清单记录的事项照常可用 AI（事项头、宿主策略、估价）；只有我转团队共享不触发重新确认；授权记录不含同步服务方", async () => {
  const tk = await makeKernel({}, "b74sb-firm");
  kernels.push(tk.kernel);
  const team = (await tk.inv("matters.create", { title: "旧团队清单", stance: "原告", collab_scope: "team", basis: FULL, basis_source: "engagement_terms", basis_ref: REF, share_basis: { basis: "engagement_team" } })).matter;
  assert.equal(team.basis_notice_version, AI_SUBPROCESSORS.version, "新记录按同一份清单");
  // 第 73 批留下的记录（团队清单版本）
  tk.kernel.db.run(`UPDATE matters SET basis_notice_version = ? WHERE matter_id = ?`, [LEGACY_TEAM_NOTICE_VERSION, team.matter_id]);
  const g = (await tk.inv("matters.get", { matter_id: team.matter_id })).matter;
  assert.deepEqual([g.basis_state, g.basis_reconfirm], ["valid", false]);
  assert.equal(g.subprocessors.version, AI_SUBPROCESSORS.version);
  assert.equal(kapMatterPolicy(tk.kernel.db, team.matter_id).basisComplete, true, "宿主事项策略同一口径");
  const est = await tk.inv("runs.estimate", { matter_id: team.matter_id, scenario: "a1.agent_task", goal: "审一下" });
  assert.notEqual(est.data_where.reconfirm, true, JSON.stringify(est.data_where));
  // 别的旧版本照旧拦（不放宽）
  tk.kernel.db.run(`UPDATE matters SET basis_notice_version = 'sp-2025-01' WHERE matter_id = ?`, [team.matter_id]);
  assert.equal((await tk.inv("matters.get", { matter_id: team.matter_id })).matter.basis_state, "reconfirm");
  assert.equal(kapMatterPolicy(tk.kernel.db, team.matter_id).basisComplete, false);

  // 只有我转团队共享：授权照旧有效，转换本身不进 AI 授权记录；同步服务方只在“选团队共享时已发生”
  const solo = (await tk.inv("matters.create", { title: "只有我转团队", stance: "原告", basis: FULL, basis_source: "engagement_terms", basis_ref: REF })).matter;
  const histBefore = (await tk.inv("matters.get", { matter_id: solo.matter_id })).matter.authorization_history.length;
  const up = await tk.inv("matters.update", { matter_id: solo.matter_id, patch: { collab_scope: "team", share_basis: { basis: "client_consent", ref: "2026-11-28 客户邮件" } } });
  assert.equal(up.matter.basis_state, "valid");
  assert.equal(up.share_basis.basis, "client_consent");
  const gs = (await tk.inv("matters.get", { matter_id: solo.matter_id })).matter;
  assert.equal(gs.authorization_history.length, histBefore, "转团队共享不追加 AI 授权记录");
  assert.ok(gs.authorization_history.every((h: any) => h.current_version), "原来的授权仍是当前清单");
  const aa = await tk.inv("ai_authorization.get", { matter_id: solo.matter_id });
  assert.equal(aa.subprocessors.version, AI_SUBPROCESSORS.version);
  assert.deepEqual(aa.data_flows.map((f: any) => [f.key, f.when]), [["colleagues", "on_team_share"], ["zr_relay", "on_team_share"], ["ai_forward", "on_ai_use"]]);
  assert.equal(aa.share_basis.basis, "client_consent", "授权卡另带共享依据一行");
  const est2 = await tk.inv("runs.estimate", { matter_id: solo.matter_id, scenario: "a1.agent_task", goal: "审一下" });
  assert.notEqual(est2.data_where.reconfirm, true);
});

// ───────────────────────── 二、D-324 ─────────────────────────

test("D-324 入参：没有缺省；“其他”须写说明；出处至多 60 字、说明至多 100 字；另两项不带说明", () => {
  assert.equal(normalizeShareBasis(undefined).ok, false);
  assert.equal(normalizeShareBasis({}).ok, false);
  assert.equal(normalizeShareBasis({ basis: "default" }).ok, false);
  const other = normalizeShareBasis({ basis: "other" });
  assert.equal(other.ok, false);
  assert.match((other as { message: string }).message, /其他.*说明/);
  assert.equal(normalizeShareBasis({ basis: "other", note: "   " }).ok, false);
  assert.deepEqual(normalizeShareBasis({ basis: "other", note: " 法律援助指派，所内规定 " }), { ok: true, value: { basis: "other", note: "法律援助指派，所内规定", ref: null } });
  assert.deepEqual(normalizeShareBasis({ basis: "engagement_team", note: "多写的", ref: "  委托合同 2026-018 号 " }), { ok: true, value: { basis: "engagement_team", note: null, ref: "委托合同 2026-018 号" } });
  assert.equal(normalizeShareBasis({ basis: "client_consent", ref: "字".repeat(61) }).ok, false);
  assert.equal(normalizeShareBasis({ basis: "client_consent", ref: "字".repeat(60) }).ok, true);
  assert.equal(normalizeShareBasis({ basis: "other", note: "字".repeat(101) }).ok, false);
});

test("D-324 内核：新建团队事项记依据并写签名审计（只留类型与摘要）；补记与更正（负责人、进行中）；个人事项不记；不是授权闸门", async () => {
  const tk = await makeKernel({}, "b74sc-firm");
  kernels.push(tk.kernel);
  // 个人事项不记
  await assert.rejects(tk.inv("matters.create", { title: "个人", stance: "原告", share_basis: { basis: "engagement_team" } }), /只有团队共享事项才记录共享依据/);
  // 依据不合规：整件不建
  const before = tk.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM matters`)!.n;
  await assert.rejects(tk.inv("matters.create", { title: "其他没说明", stance: "原告", collab_scope: "team", share_basis: { basis: "other" } }), /说明/);
  assert.equal(tk.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM matters`)!.n, before);
  // 新建团队事项 + 依据（四项依据还是待确认：共享依据不放开 AI）
  const c = await tk.inv("matters.create", { title: "法援指派案", stance: "被告", collab_scope: "team", share_basis: { basis: "other", note: "法律援助指派，所内规定", ref: "援指〔2026〕18 号" } });
  const mid = c.matter.matter_id as string;
  assert.deepEqual([c.share_basis.basis, c.share_basis.note, c.share_basis.ref], ["other", "法律援助指派，所内规定", "援指〔2026〕18 号"]);
  const g = (await tk.inv("matters.get", { matter_id: mid })).matter;
  assert.equal(g.share_basis.recorded_by, tk.kernel.identity.userId);
  assert.ok(g.share_basis.recorded_at && g.share_basis_history.length === 1);
  assert.notEqual(g.basis_state, "valid", "共享依据不是客户授权");
  assert.equal(kapMatterPolicy(tk.kernel.db, mid).basisComplete, false);
  const audit = tk.kernel.db.get<{ detail_hash: string; actor_id: string }>(`SELECT detail_hash, actor_id FROM audit_events WHERE action = ? AND object_id = ?`, [SHARE_BASIS_AUDIT_ACTION, mid])!;
  const d = JSON.parse(audit.detail_hash);
  assert.deepEqual([d.basis, d.has_note, d.has_ref, audit.actor_id], ["other", true, true, tk.kernel.identity.userId]);
  assert.match(d.text_sha256, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(audit.detail_hash, /法律援助|援指/, "说明与出处明文不进审计");
  // 更正（只增不改，最新一条为当前）
  const fix = await tk.inv("matters.share_basis.set", { matter_id: mid, share_basis: { basis: "engagement_team", ref: "委托合同 2026-018 号" } });
  assert.equal(fix.share_basis.basis, "engagement_team");
  const g2 = (await tk.inv("matters.get", { matter_id: mid })).matter;
  assert.deepEqual(g2.share_basis_history.map((h: any) => h.basis), ["engagement_team", "other"]);
  assert.equal(g2.policy_version ?? g.policy_version, g.policy_version, "只记依据不动策略版本");
  await assert.rejects(tk.inv("matters.share_basis.set", { matter_id: mid }), /请选择共享依据/);
  // 已有团队事项没有依据（第 73 批建的）：matters.get 为 null，不拦 AI
  // 第 74 批 FX2（SR-P3-5）：内核已要求新建团队事项带依据——第 73 批建的（没有依据）用“建好后删掉依据行”模拟
  const old = (await tk.inv("matters.create", { title: "第 73 批的团队事项", stance: "原告", collab_scope: "team", share_basis: TEAM_BASIS, basis: FULL, basis_source: "engagement_terms", basis_ref: REF })).matter;
  tk.kernel.db.run(`DELETE FROM matter_share_basis WHERE matter_id = ?`, [old.matter_id]);
  const go = (await tk.inv("matters.get", { matter_id: old.matter_id })).matter;
  assert.deepEqual([go.share_basis, go.basis_state], [null, "valid"], "没有共享依据不影响 AI 授权");
  assert.equal((await tk.inv("ai_authorization.get", { matter_id: old.matter_id })).share_basis, null);
  assert.equal((await tk.inv("matters.get", { matter_id: (await tk.inv("matters.create", { title: "个人2", stance: "原告" })).matter.matter_id })).matter.share_basis, undefined, "个人事项没有这一项");
  // 补记
  const rec = await tk.inv("matters.share_basis.set", { matter_id: old.matter_id, share_basis: { basis: "engagement_team" } });
  assert.match(rec.lawyer_note, /已记下共享依据/);
  // 已结案的不补记
  await tk.inv("matters.close", { matter_id: old.matter_id, retention_years: 1 });
  await assert.rejects(tk.inv("matters.share_basis.set", { matter_id: old.matter_id, share_basis: { basis: "client_consent" } }));
  // 删除事项时一并清除
  await tk.inv("matters.purge", { matter_id: old.matter_id, confirm_title: "第 73 批的团队事项", early: true, reason: "用例" });
  assert.equal(tk.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM matter_share_basis WHERE matter_id = ?`, [old.matter_id])!.n, 0);
});

// ───────────────────────── 三、共享文件夹两台内核 ─────────────────────────

const FF = "b74sf-firm";
let fA: TestKernel;
let fB: TestKernel;
let share: string;

async function second(first: TestKernel, firm: string, slug: string): Promise<TestKernel> {
  const ws = mkdtempSync(join(tmpdir(), `kwl-b74sb-${slug}-`));
  mkdirSync(join(ws, firm, "keys"), { recursive: true });
  copyFileSync(join(first.dir, firm, "keys", "firm-root.json"), join(ws, firm, "keys", "firm-root.json"));
  const { createKernel } = await import("../src/index.ts");
  const kernel = await createKernel({ dataDir: ws, firmSlug: firm, userSlug: slug, env: { ...process.env, ZR_MODEL_PROVIDER: "mock" } });
  kernels.push(kernel);
  return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
}
async function folderPair(): Promise<void> {
  if (fA) return;
  share = mkdtempSync(join(tmpdir(), "kwl-b74sb-share-"));
  fA = await makeKernel({}, FF);
  kernels.push(fA.kernel);
  fB = await second(fA, FF, "bob");
  const bobDev = fB.kernel.db.get<any>(`SELECT * FROM devices WHERE device_id = ?`, [`dev_${FF}_bob`]);
  fA.kernel.db.run(
    `INSERT OR IGNORE INTO devices (device_id, tenant_id, member_id, role, sign_pub_pem, enc_pub_pem, cert_json, status, key_epoch_at_issue) VALUES (?,?,?,?,?,?,?, 'active', 1)`,
    [bobDev.device_id, bobDev.tenant_id, bobDev.member_id, bobDev.role, bobDev.sign_pub_pem, bobDev.enc_pub_pem, bobDev.cert_json],
  );
}
const xA = async () => {
  await fA.inv("sync.export", { share_dir: share });
  return fB.inv("sync.import", { share_dir: share });
};
const xB = async () => {
  await fB.inv("sync.export", { share_dir: share });
  return fA.inv("sync.import", { share_dir: share });
};
function anyFileContains(dir: string, needle: string): boolean {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory() ? anyFileContains(p, needle) : readFileSync(p).includes(Buffer.from(needle, "utf8"))) return true;
  }
  return false;
}

test("共享文件夹：依据随事项段到同事电脑（只读、记录人是负责人）；同事改不了；篡改与冒名的依据行拒收；中继介质上只有密文；个人事项不出段", { timeout: 300_000 }, async () => {
  await folderPair();
  const { matter } = await fA.inv("matters.create", { title: "云帆物流运输合同纠纷", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: { basis: "engagement_team", ref: "委托合同 YF-2026-018" } });
  const mid = matter.matter_id as string;
  await fA.inv("matters.members.add", { matter_id: mid, user_id: `usr_${FF}_bob`, matter_role: "editor" });
  const solo = (await fA.inv("matters.create", { title: "个人事项不出段", stance: "原告", consent_status: "not_required" })).matter;
  const im = await xA();
  assert.ok(im.segmentsApplied >= 1, JSON.stringify(im).slice(0, 400));
  const gB = (await fB.inv("matters.get", { matter_id: mid })).matter;
  assert.deepEqual([gB.share_basis.basis, gB.share_basis.ref, gB.share_basis.recorded_by], ["engagement_team", "委托合同 YF-2026-018", `usr_${FF}_test-lawyer`]);
  assert.ok(gB.share_basis.recorded_by_name, "记录人按姓名显示");
  assert.ok(!anyFileContains(share, "YF-2026-018"), "共享介质上只有密文");
  assert.ok(!anyFileContains(share, solo.matter_id), "个人事项零字节出本机");
  // 同事（一起办）改不了
  await assert.rejects(fB.inv("matters.share_basis.set", { matter_id: mid, share_basis: { basis: "client_consent" } }), /负责人/);
  // 冒名：乙电脑直接写一条“记录人 = 甲”的依据行（带的是乙的证书）→ 甲拒收
  const forged = { record_id: "shb_00000000-0000-4000-8000-000000000001" };
  const bobCert = fB.kernel.db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [`dev_${FF}_bob`])!.cert_json;
  fB.kernel.db.run(
    `INSERT INTO matter_share_basis (record_id, matter_id, tenant_id, basis, note, ref, recorded_by, recorded_at, author_device, author_sig, author_cert) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [forged.record_id, mid, fB.kernel.identity.tenantId, "other", "冒名的依据", null, `usr_${FF}_test-lawyer`, new Date().toISOString(), `dev_${FF}_bob`, "AAAA", bobCert],
  );
  // 篡改：甲电脑上已签的依据行出处被改
  const mine = fA.kernel.db.get<{ record_id: string }>(`SELECT record_id FROM matter_share_basis WHERE matter_id = ?`, [mid])!;
  const back = await xB();
  assert.ok(back.originConflicts.some((w: string) => w.startsWith(`share_basis_rejected:${mid}/${forged.record_id.slice(0, 16)}`) && w.includes("证书")), JSON.stringify(back.originConflicts));
  assert.equal(fA.kernel.db.get(`SELECT 1 AS x FROM matter_share_basis WHERE record_id = ?`, [forged.record_id]), undefined, "冒名的不收");
  assert.equal((await fA.inv("matters.get", { matter_id: mid })).matter.share_basis.basis, "engagement_team");
  // 甲补一条新依据，乙电脑上被篡改出处的那条拒收、新的一条收下
  fB.kernel.db.run(`DELETE FROM matter_share_basis WHERE record_id = ?`, [forged.record_id]);
  await fA.inv("matters.share_basis.set", { matter_id: mid, share_basis: { basis: "client_consent", ref: "2026-11-28 客户邮件" } });
  fA.kernel.db.run(`UPDATE matter_share_basis SET ref = '改过的出处' WHERE record_id = ?`, [mine.record_id]);
  fB.kernel.db.run(`DELETE FROM matter_share_basis WHERE record_id = ?`, [mine.record_id]);
  const again = await xA();
  assert.ok(again.originConflicts.some((w: string) => w.startsWith(`share_basis_rejected:${mid}/${mine.record_id.slice(0, 16)}`) && w.includes("签名")), JSON.stringify(again.originConflicts));
  const gB2 = (await fB.inv("matters.get", { matter_id: mid })).matter;
  assert.equal(gB2.share_basis.basis, "client_consent", "新的一条收下");
  assert.ok(!gB2.share_basis_history.some((h: any) => h.ref === "改过的出处"), "篡改的不收");
});

// ───────────────────────── 四、同事电脑上的去向记录 ─────────────────────────

const insertEgress = (tk: TestKernel, mid: string, runId: string, id: string, completed: 0 | 1, outcome = "sent") =>
  tk.kernel.db.run(
    `INSERT INTO egress_records (record_id, tenant_id, matter_id, run_id, destination_kind, destination_host, note, outcome, completed) VALUES (?,?,?,?, 'legal_gateway', 'gw.example', ?, ?, ?)`,
    [id, tk.kernel.identity.tenantId, mid, runId, JSON.stringify({ purpose: "model", phase: completed ? "end" : "start" }), outcome, completed],
  );

test("去向记录来源：同事任务的预写记录同步过来后不被本机清扫、不计入“需要核对”、不能在本机登记；升级前已误标的按任务来源排除；本机自己的照旧", { timeout: 300_000 }, async () => {
  await folderPair();
  const { matter } = await fA.inv("matters.create", { title: "去向记录来源", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: { basis: "engagement_team" } });
  const mid = matter.matter_id as string;
  await fA.inv("matters.members.add", { matter_id: mid, user_id: `usr_${FF}_bob`, matter_role: "editor" });
  // 甲的任务正在跑：一条预写（completed = 0）、一条已补全
  const live = liveTaskIdentity(fA, mid, "egr");
  insertEgress(fA, mid, live.rid, "egr_b74sb_inflight", 0);
  insertEgress(fA, mid, live.rid, "egr_b74sb_done", 1);
  await xA();
  const egrOrigin = fB.kernel.db.get<{ origin_device: string }>(`SELECT origin_device FROM sync_row_origin WHERE table_name = 'egress_records' AND row_pk = ?`, ["egr_b74sb_inflight"]);
  assert.equal(egrOrigin?.origin_device, `dev_${FF}_test-lawyer`, "收到时记下来源");
  // 乙的内核重启时清扫：同事的预写不动（修前：标成结果不明、待核对）
  fB.kernel.gate.sweepUnresolved();
  const row = fB.kernel.db.get<{ outcome: string; completed: number; note: string }>(`SELECT outcome, completed, note FROM egress_records WHERE record_id = ?`, ["egr_b74sb_inflight"])!;
  assert.deepEqual([row.outcome, row.completed], ["sent", 0]);
  assert.doesNotMatch(row.note, /reconcile/);
  assert.equal((await fB.inv("egress.unresolved", { matter_id: mid })).records.length, 0);
  const st = await fB.inv("kernel.status");
  assert.equal(st.egress_gate?.unresolved ?? 0, 0, "侧栏不再说“有联网记录需要核对”");
  const recs = (await fB.inv("egress.records", { matter_id: mid })).records;
  assert.ok(recs.length === 2 && recs.every((r: any) => r.foreign === true && r.by_name), JSON.stringify(recs));
  const sum = await fB.inv("egress.summary", { run_id: live.rid });
  assert.equal(sum.foreign, true);
  assert.equal(sum.unresolved, 0);
  assert.match(sum.sentence, /^这是同事在他电脑上发起的任务/);
  // 升级前已被误标的（结果不明、待核对、没记记录来源）：按任务来源同样排除，也不能在本机登记
  fB.kernel.db.run(`UPDATE egress_records SET outcome = 'unknown', completed = 1, note = ? WHERE record_id = ?`, [JSON.stringify({ purpose: "model", phase: "unresolved", reconcile: "pending" }), "egr_b74sb_inflight"]);
  fB.kernel.db.run(`DELETE FROM sync_row_origin WHERE table_name = 'egress_records' AND row_pk = ?`, ["egr_b74sb_inflight"]);
  assert.equal((await fB.inv("egress.unresolved")).records.filter((r: any) => r.matter_id === mid).length, 0);
  assert.equal((await fB.inv("kernel.status")).egress_gate?.unresolved ?? 0, 0);
  await assert.rejects(fB.inv("egress.reconcile", { record_id: "egr_b74sb_inflight", resolution: "confirmed_sent" }), /同事电脑上发起的任务/);
  assert.equal((await fB.inv("egress.records", { matter_id: mid })).records.find((r: any) => r.record_id === "egr_b74sb_inflight").foreign, true);
  // 本机自己的：乙在同一事项发起的任务，预写后中断 → 照旧清扫、计入、可核对（不放宽）
  const mineRun = liveTaskIdentity(fB, mid, "egrb");
  insertEgress(fB, mid, mineRun.rid, "egr_b74sb_mine", 0);
  assert.equal(fB.kernel.gate.sweepUnresolved(), 1);
  const un = (await fB.inv("egress.unresolved", { matter_id: mid })).records;
  assert.deepEqual(un.map((r: any) => r.record_id), ["egr_b74sb_mine"]);
  assert.equal((await fB.inv("kernel.status")).egress_gate?.unresolved ?? 1, 1);
  assert.equal((await fB.inv("egress.summary", { run_id: mineRun.rid })).unresolved, 1);
  await fB.inv("egress.reconcile", { record_id: "egr_b74sb_mine", resolution: "not_sent" });
  // 乙的记录回到甲：甲那边同样只读（甲不清扫、不计入）；甲自己那条中断的预写照旧由甲清扫、要甲核对
  await xB();
  fA.kernel.gate.sweepUnresolved();
  assert.deepEqual((await fA.inv("egress.unresolved", { matter_id: mid })).records.map((r: any) => r.record_id), ["egr_b74sb_inflight"]);
  assert.equal((await fA.inv("egress.records", { matter_id: mid })).records.find((r: any) => r.record_id === "egr_b74sb_mine")?.foreign, true);
});

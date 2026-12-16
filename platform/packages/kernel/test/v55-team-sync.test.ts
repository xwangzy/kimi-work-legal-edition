/**
 * V55：团队事项里的工作记录与知识库，真实控制面与共享中继（HTTP 服务）+ 四台律所根电脑。
 * 乙 负责人、甲 一起办、丙 一起办 · 可签发、丁 只看。人名、公司名全部虚构。
 * 正向：甲提的意见、丙定的争点随事项同步，各台折叠出同一结果；知识库提交 → 别人批准 → 全体可用 → 停用即不再用。
 * 负向：只看成员改客户端写的记录、冒别人名写的记录、篡改过内容的记录、自己批准自己提交的、没批准的，都不算数；没确认的外部批注（held）不出本机；不在成员名单里的人看不到知识库。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-team-sync-secret-0123456789abc";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importText, LAWDB_FIXTURE, makeKernel, TEAM_BASIS, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel } from "../src/index.ts";
import { SoftwareSigner } from "@zr-legal/keys";
import { getDeviceKeys } from "../src/devices.ts";
import type { FlowDeps } from "../src/services/review-flow.ts";
import { editBlockText, projectDocx } from "@zr-legal/docx-engine";
import { answerDocx, blockWith, putArtifact } from "./v55-helpers.ts";
import { listRecords, writeRecord } from "../src/services/work-records.ts";
import { projectIsolations } from "../src/services/isolation.ts";
import { ownersOf } from "../src/services/firm-governance-api.ts";

const FIRM = "v55ts-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string): string => `usr_${FIRM}_${s}`;
const [YI, JIA, BING, DING] = [usr("test-lawyer"), usr("jia"), usr("bing"), usr("ding")];
type K = { kernel: any; dir: string; inv: (m: string, p?: any) => Promise<any> };
let cloud: CloudCp;
let yi: TestKernel;
let jia: K;
let bing: K;
let ding: K;
let M = "";
const FULL = { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" };

before(async () => {
  cloud = await startCloudCp({ tenant: TID });
  const env = { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" };
  yi = await makeKernel(env, FIRM);
  await yi.inv("control_plane.sync");
  const second = async (slug: string): Promise<K> => {
    const ws = mkdtempSync(join(tmpdir(), `kwl-v55ts-${slug}-`));
    mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
    copyFileSync(join(yi.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
    const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: slug, env: { ...process.env, ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ...env } as NodeJS.ProcessEnv });
    return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
  };
  jia = await second("jia");
  bing = await second("bing");
  ding = await second("ding");
  for (const k of [jia, bing, ding, yi, jia, bing, ding]) await k.inv("control_plane.sync");
  const body = { max_mode: "default", auto_preauthorizations: [], fetch_allowlist_extra: [], l3a_standard_model: "deny", share_relay: "allow" };
  const { draft } = await yi.inv("firm_policy.create_draft", { kind: "policy", body });
  await yi.inv("firm_policy.sign", { draft_id: draft.draft_id, expected_digest: draft.digest });
  await yi.inv("firm_policy.publish", { draft_id: draft.draft_id });
  await cloud.feed.refresh();
  for (const k of [yi, jia, bing, ding]) await k.inv("control_plane.sync");
  M = (await yi.inv("matters.create", { title: "买卖合同纠纷（虚构）", stance: "被告", collab_scope: "team", share_basis: TEAM_BASIS, basis: FULL, basis_source: "engagement_terms", basis_ref: "委托代理合同 第 9 条" })).matter.matter_id;
  await yi.inv("matters.members.add", { matter_id: M, user_id: JIA, matter_role: "editor" });
  await yi.inv("matters.members.add", { matter_id: M, user_id: BING, matter_role: "issuer" });
  await yi.inv("matters.members.add", { matter_id: M, user_id: DING, matter_role: "viewer" });
  await sync();
});
after(async () => {
  for (const k of [jia, bing, ding]) await k?.kernel.close().catch(() => {});
  await yi?.kernel.close();
  await cloud?.close();
});
async function sync(): Promise<void> {
  for (let i = 0; i < 2; i++) for (const k of [yi, jia, bing, ding]) await k.inv("relay.sync");
}
/** 绕开接口直接用这台电脑的设备密钥写记录（模拟改过的客户端）。 */
function depsOf(k: any): FlowDeps {
  const db = k.kernel.db;
  const me = k.kernel.identity.userId;
  const dev = db.get(`SELECT device_id, cert_json FROM devices WHERE member_id = ? AND role <> 'node' AND status = 'active' ORDER BY rowid DESC LIMIT 1`, [me]);
  const root = db.get(`SELECT root_public_key_pem FROM firm_identity WHERE tenant_id = ?`, [TID]);
  const signer = new SoftwareSigner(getDeviceKeys(join(k.dir, FIRM, "keys")).signPrivateKeyPem);
  return { db, tenantId: TID, keyctx: { device: { deviceId: dev.device_id, memberId: me, cert: JSON.parse(dev.cert_json), signer }, firm: { rootPublicKeyPem: root.root_public_key_pem } } } as unknown as FlowDeps;
}
const ins = async (k: any): Promise<string[]> => (await k.inv("matter.record", { matter_id: M })).instructions.map((x: any) => x.text);

test("争点的决定、本案指示随事项同步：四台电脑折叠出同一结果", { timeout: 300_000 }, async () => {
  await jia.inv("issues.set", { matter_id: M, type: "ours", text: "付款条件没有成就" });
  await jia.inv("matter.instruction", { matter_id: M, text: "不主动提调解" });
  await sync();
  const i = (await bing.inv("issues.list", { matter_id: M })).issues.find((x: any) => x.text === "付款条件没有成就");
  assert.ok(i, "丙收到甲列的争点");
  await bing.inv("issues.decide", { matter_id: M, issue_id: i.issue_id, choice: "lead" });
  await sync();
  for (const k of [yi, jia, bing, ding]) {
    const x = (await k.inv("issues.list", { matter_id: M })).issues.find((y: any) => y.issue_id === i.issue_id);
    assert.deepEqual([x.choice, x.decided_by], ["lead", BING]);
    assert.deepEqual(await ins(k), ["不主动提调解"]);
  }
});

test("负向：只看成员改客户端写的、冒名写的、改过内容的记录，别人的电脑一律不认；held 的不出本机", { timeout: 300_000 }, async () => {
  await assert.rejects(ding.inv("matter.instruction", { matter_id: M, text: "丁写的" }), (e: any) => e.code === "forbidden");
  // 绕开界面与权限检查直接写库（签名有效，资格不够）
  ding.kernel.db.tx(() => writeRecord(depsOf(ding), { matterId: M, kind: "instruction.set", subjectId: "wi_forged_role", author: DING, body: { text: "只看成员写的", active: true } }));
  // 冒名：丁的设备签、作者写成丙
  ding.kernel.db.tx(() => writeRecord(depsOf(ding), { matterId: M, kind: "instruction.set", subjectId: "wi_forged_name", author: BING, body: { text: "冒名写的", active: true } }));
  // 篡改：甲的一条记录改了正文没法重签
  jia.kernel.db.tx(() => writeRecord(depsOf(jia), { matterId: M, kind: "instruction.set", subjectId: "wi_tampered", author: JIA, body: { text: "原来的指示", active: true } }));
  assert.throws(() => jia.kernel.db.run(`UPDATE work_records SET at = at`, []), /只追加/);
  for (const t of jia.kernel.db.all(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'work_records'`, [])) jia.kernel.db.run(`DROP TRIGGER ${t.name}`, []);
  jia.kernel.db.run(`UPDATE work_records SET payload = replace(payload, '原来的指示', '改过的指示') WHERE subject_id = 'wi_tampered'`, []);
  // 没确认的外部批注
  jia.kernel.db.tx(() => writeRecord(depsOf(jia), { matterId: M, kind: "instruction.set", subjectId: "wi_held", author: JIA, body: { text: "还没确认的", active: true }, held: true }));
  await sync();
  for (const k of [yi, bing]) assert.deepEqual(await ins(k), ["不主动提调解"]);
  assert.equal(bing.kernel.db.get(`SELECT 1 AS x FROM work_records WHERE subject_id IN ('wi_held','wi_forged_name','wi_tampered')`, []), undefined, "冒名、篡改、held 的连库都没进");
  assert.ok(!listRecords(depsOf(bing), M, ["instruction.set"]).some((r) => r.subject_id === "wi_forged_role"));
});

test("知识库：提交 → 别人批准 → 成员发起任务时用得上 → 停用即不用；自己批自己、改客户端批都不算；案情与高保密来源挡在外面", { timeout: 300_000 }, async () => {
  const lib = await yi.inv("library.create", { name: "商事组", scope: "team" });
  const L = lib.matter_id;
  assert.ok(!(await yi.inv("matters.list")).matters.some((m: any) => m.matter_id === L), "知识库不混进事项列表");
  await yi.inv("matters.members.add", { matter_id: L, user_id: JIA, matter_role: "editor" });
  await yi.inv("matters.members.add", { matter_id: L, user_id: BING, matter_role: "issuer" });
  await sync();
  const { item } = await jia.inv("learned.save_point", { text: "对方主张质量异议的，先核对验收单有没有签字。", basis_type: "client", source_matter_id: M });
  const s = await jia.inv("library.submit", { matter_id: L, item_id: item.item_id, note: "用过两次" });
  await sync();
  const forRun = async (k: any): Promise<any[]> => (await k.inv("learned.for_run", { matter_id: M, goal: "写答辩状" })).use.filter((x: any) => x.from_library);
  assert.deepEqual(await forRun(bing), [], "没批准的不用");
  await assert.rejects(jia.inv("library.decide", { matter_id: L, entry_id: s.entry_id, submission: s.submission, action: "approve" }), (e: any) => e.code === "forbidden");
  // 甲绕开界面给自己批准：资格不够，且作者就是提交人
  jia.kernel.db.tx(() => writeRecord(depsOf(jia), { matterId: L, kind: "library.decide", subjectId: s.entry_id, author: JIA, body: { action: "approve", submission: s.submission, must: false, note: null } }));
  await sync();
  assert.deepEqual(await forRun(bing), []);
  // 首页“待我决定”：只给能批准的人，自己交的不算
  const waiting = async (k: any): Promise<string[]> => (await k.inv("home.inbox")).decide.filter((x: any) => x.kind === "library").map((x: any) => x.entry_id);
  assert.deepEqual([await waiting(bing), await waiting(jia)], [[s.entry_id], []]);
  await bing.inv("library.decide", { matter_id: L, entry_id: s.entry_id, submission: s.submission, action: "approve", must: true });
  await sync();
  for (const k of [yi, jia, bing]) {
    const u = await forRun(k);
    assert.equal(u.length, 1);
    assert.match(u[0].text, /先核对验收单有没有签字。（必须遵守）/);
    assert.equal(u[0].from_library, "商事组");
  }
  // 同一句话既是自己的要点、又已批准进知识库：只算一遍；自己改过文字以后才另算一条
  const own = async (): Promise<number> => {
    const r = await jia.inv("learned.for_run", { matter_id: M, goal: "写答辩状" });
    return [...r.use, ...r.ask].filter((x: any) => x.item_id === item.item_id).length;
  };
  assert.equal(await own(), 0);
  const lv = (await bing.inv("library.list")).libraries[0];
  assert.deepEqual(lv.members.map((x: any) => [x.user_id, x.can_approve]).sort(), [[BING, true], [JIA, false], [YI, true]].sort());
  assert.deepEqual((await jia.inv("learned.used_in", { item_id: s.entry_id })).used_in, [], "知识库条目也能反查，没用过就是空");
  await assert.rejects(ding.inv("learned.used_in", { item_id: s.entry_id }), (e: any) => e.code === "not_found");
  // 丁不在知识库里
  await assert.rejects(ding.inv("library.get", { matter_id: L }), (e: any) => ["not_found", "forbidden"].includes(e.code));
  assert.deepEqual((await ding.inv("library.list")).libraries, []);
  // 改一版：新版批准前仍用旧版；退回旧版就是回滚
  await jia.inv("learned.save_point", { item_id: item.item_id, text: "对方主张质量异议的，先核对验收单的签字与日期。", basis_type: "client" });
  assert.equal(await own(), 1);
  const s2 = await jia.inv("library.submit", { matter_id: L, item_id: item.item_id });
  assert.equal(s2.entry_id, s.entry_id, "同一条的新版本");
  await sync();
  assert.match((await forRun(bing))[0].text, /有没有签字/);
  await yi.inv("library.decide", { matter_id: L, entry_id: s.entry_id, submission: s2.submission, action: "approve" });
  await sync();
  assert.match((await forRun(jia))[0].text, /签字与日期/);
  await yi.inv("library.decide", { matter_id: L, entry_id: s.entry_id, submission: s.submission, action: "approve" });
  await sync();
  assert.match((await forRun(jia))[0].text, /有没有签字/, "批准较早的一版即回滚");
  await yi.inv("library.decide", { matter_id: L, entry_id: s.entry_id, submission: s.submission, action: "retire" });
  await sync();
  for (const k of [yi, jia, bing]) assert.deepEqual(await forRun(k), []);
  // 高保密来源不能提交；任务不能在知识库里发起
  const H = (await jia.inv("matters.create", { title: "敏感事项（虚构）", stance: "原告", confidentiality: "high" })).matter.matter_id;
  const { item: hi } = await jia.inv("learned.save_point", { text: "先核对保全期限。", source_matter_id: H });
  await assert.rejects(jia.inv("library.submit", { matter_id: L, item_id: hi.item_id }), (e: any) => e.code === "forbidden");
});

test("来源事项成员不都在时：用到团队事项前逐次问本人，列出是谁；确认后记下", { timeout: 300_000 }, async () => {
  const P = (await jia.inv("matters.create", { title: "甲自己的案子（虚构）", stance: "被告" })).matter.matter_id;
  const { item } = await jia.inv("learned.save_point", { text: "违约金条款先看有没有约定计算基数。", source_matter_id: P });
  const ask = async () => jia.inv("learned.for_run", { matter_id: M, goal: "写答辩状" });
  // 来源事项设了隔离、本事项里有名单外的同事：连问都不问，直接不带；自己的方法也一样
  projectIsolations(jia.kernel.db, TID, { isolations: [{ matter_id: P, allowed: [JIA], at: new Date().toISOString(), by: DING, release: null }] } as any, () => []);
  const walled = await ask();
  assert.ok(![...walled.use, ...walled.ask].some((x: any) => x.item_id === item.item_id), "隔离事项的要点不带给名单外的人");
  const { item: meth } = await jia.inv("learned.save_method", { title: "违约金核对", steps: ["先看有没有约定计算基数"], source_matter_id: P });
  const est0 = await jia.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [] });
  await assert.rejects(jia.inv("runs.start", { matter_id: M, estimate_id: est0.estimate_id, idempotency_key: `v55wall-${Date.now()}`, goal: "写答辩状", plan_first: false, method_id: meth.item_id }), /名单外的同事/);
  projectIsolations(jia.kernel.db, TID, { isolations: [] } as any, () => []);
  const r = await ask();
  const a = r.ask.find((x: any) => x.item_id === item.item_id);
  assert.ok(a, "不自动用");
  assert.equal(a.members.length, 3);
  assert.ok(!r.use.some((x: any) => x.item_id === item.item_id));
  const est = await jia.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [] });
  const run = await jia.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `v55ts-${Date.now()}`, goal: "写答辩状", plan_first: false, learned: { use: [item.item_id] } });
  await jia.inv("runs.cancel", { run_id: run.run_id, expected_version: jia.kernel.db.get(`SELECT status_version AS v FROM runs WHERE run_id = ?`, [run.run_id]).v, reason: "用例到此为止" });
  const rec = listRecords(depsOf(jia), M, ["learned.used"], run.run_id).at(-1)!;
  assert.ok(rec.body.shared.some((x: any) => /计算基数/.test(x.text)));
  assert.equal(JSON.stringify(rec.body).includes("甲自己的案子"), false, "来源事项不写进记录");
  // 同事的电脑：任务记录里不带甲的要点、写法；签发人看得到文字，其余成员只看到条数
  await sync();
  for (const k of [yi, bing, ding]) {
    const snap = k.kernel.db.get(`SELECT input_snapshot AS s FROM runs WHERE run_id = ?`, [run.run_id])?.s;
    assert.ok(snap, "同事收到任务记录");
    assert.doesNotMatch(String(snap), /计算基数|"learned"/);
  }
  const seenBy = async (k: any) => k.inv("learned.of_run", { run_id: run.run_id });
  assert.deepEqual([(await seenBy(bing)).items.length > 0, (await seenBy(ding)).items, (await seenBy(ding)).points > 0], [true, [], true]);
  assert.equal(JSON.stringify(await seenBy(bing)).includes("甲自己的案子"), false);
  assert.equal(JSON.parse(jia.kernel.db.get(`SELECT confirmed_members AS c FROM learned_uses WHERE run_id = ? AND item_id = ?`, [run.run_id, item.item_id]).c).length, 3);
});

test("外部回稿：导入者没点“给同事看”之前，版本、批注、在它上面接着改的版本都不出本机；点了之后全员收到", { timeout: 300_000 }, async () => {
  const A = putArtifact(jia, M, answerDocx(), { tenant: TID, user: JIA, lineage: "ext1" });
  await sync();
  const has = (k: any, id: string) => !!k.kernel.db.get(`SELECT 1 AS x FROM artifact_versions WHERE artifact_version_id = ?`, [id]);
  assert.ok(has(bing, A));
  const f = Buffer.from((await jia.inv("artifacts.download", { artifact_version_id: A })).data_base64, "base64");
  const i = projectDocx(f).blocks.find((b) => b.text.includes("未举证"))!;
  const back = editBlockText(f, i.index, `${i.text}（对方加的一句）`, { author: "对方经办", comment: "外部批注：请确认" });
  const v = await jia.inv("imports.open", { artifact_version_id: A, filename: "对方回稿.docx", external: true, data_base64: back.toString("base64") });
  const r = await jia.inv("imports.apply", { import_id: v.import_id, options: { who: { name: "对方律师" } }, seen: v.plan.look.map((l: any) => l.id) });
  const p = await jia.inv("drafts.open", { artifact_version_id: r.artifact_version_id });
  const b = blockWith(p, "万分之五");
  await jia.inv("drafts.edit", { artifact_version_id: r.artifact_version_id, rev: 0, ops: [{ op: "replace", block: b.key, text: `${b.text}（甲补）` }] });
  const c = (await jia.inv("drafts.commit", { artifact_version_id: r.artifact_version_id })).artifact_version_id;
  await assert.rejects(jia.inv("review.submit", { artifact_version_id: c, assignee: BING }), (e: any) => e.detail?.reason === "held");
  await sync();
  for (const k of [yi, bing, ding]) {
    assert.equal(has(k, r.artifact_version_id) || has(k, c), false, "没放出的版本不在同事电脑上");
    assert.equal(k.kernel.db.all(`SELECT payload FROM work_records WHERE matter_id = ?`, [M]).some((x: any) => /外部批注/.test(x.payload)), false);
  }
  await jia.inv("imports.share", { artifact_version_id: c });
  await sync();
  for (const k of [yi, bing, ding]) {
    assert.ok(has(k, r.artifact_version_id) && has(k, c));
    const q = (await k.inv("drafts.open", { artifact_version_id: c })).requests;
    assert.deepEqual(q.map((x: any) => [x.text, x.status, x.raised_name]), [["外部批注：请确认", "pending_adoption", "对方律师"]]);
  }
});

test("甲、丙同时从第一版各改一段：各自都看得到两版；丙合并后全员只剩一条线，甲的改动是待处理的同事修改", { timeout: 300_000 }, async () => {
  const A = putArtifact(jia, M, answerDocx(), { tenant: TID, user: JIA, lineage: "con1" });
  await sync();
  const change = async (k: any, has: string, add: string) => {
    const p = await k.inv("drafts.open", { artifact_version_id: A });
    const b = blockWith(p, has);
    await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: b.key, text: b.text + add }] });
    return (await k.inv("drafts.commit", { artifact_version_id: A })).artifact_version_id;
  };
  // 甲开始改：丙那边看得到“甲正在改”；甲保存后提示消失
  const p0 = await jia.inv("drafts.open", { artifact_version_id: A });
  const k0 = blockWith(p0, "验收合格");
  const e0 = await jia.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: k0.key, text: `${k0.text}x` }] });
  await sync();
  assert.deepEqual((await bing.inv("drafts.open", { artifact_version_id: A })).editing.map((x: any) => x.user_id), [JIA]);
  assert.deepEqual((await jia.inv("drafts.open", { artifact_version_id: A })).editing, [], "自己不提示自己");
  assert.ok(e0.rev > 0);
  await jia.inv("drafts.discard", { artifact_version_id: A });
  await sync();
  assert.deepEqual((await bing.inv("drafts.status", { artifact_version_id: A })).editing, []);
  const a1 = await change(jia, "未举证", "（甲的补充）");
  const b1 = await change(bing, "万分之五", "（丙的补充）");
  await sync();
  for (const k of [jia, bing, yi]) assert.deepEqual((await k.inv("drafts.open", { artifact_version_id: b1 })).concurrent.map((x: any) => x.artifact_version_id).sort(), [a1, b1].sort());
  // 电话里说“看第 2 版”，各台说的是同一份：甲先存的是第 2 版，丙后存的是第 3 版（真实多人走查：原来各自的电脑都把自己那份叫第 2 版）
  for (const k of [jia, bing, yi, ding]) {
    const no = new Map((await k.inv("drafts.open", { artifact_version_id: b1 })).concurrent.map((x: any) => [x.artifact_version_id, x.version]));
    assert.deepEqual([no.get(a1), no.get(b1)], [2, 3]);
  }
  const df = await bing.inv("versions.diff", { artifact_version_id: a1 });
  assert.deepEqual(df.changes.map((x: any) => [x.kind, x.after.endsWith("（甲的补充）")]), [["changed", true]]);
  const v = await bing.inv("versions.merge_preview", { artifact_version_id: b1 });
  assert.equal(v.others[0].conflicts.length, 0);
  const m = (await bing.inv("versions.merge", { artifact_version_id: b1 })).artifact_version_id;
  await sync();
  for (const k of [jia, bing, yi, ding]) {
    const p = await k.inv("drafts.open", { artifact_version_id: m });
    assert.equal(p.concurrent.length, 0);
    assert.equal(p.latest_artifact_version_id, m);
    const of = (t: string) => p.blocks.flatMap((b: any) => b.changes).find((c: any) => c.after.includes(t));
    assert.equal(of("甲的补充").author_id, JIA);
    assert.equal(of("丙的补充").author_id, BING);
  }
});

test("本所知识库：只有律所指定的批准人能建和批；“必须”只有管理合伙人一档能定；停任前批的仍算数，没被指定过的人批了不算", { timeout: 300_000 }, async () => {
  const setGov = (list: unknown[] | null): void => {
    const day = 86_400_000;
    const tid = yi.kernel.identity.tenantId;
    const body = { v: 1, tid, version: 5_000_000 + Math.floor(performance.now()), issued_at: new Date(Date.now() - 1000).toISOString(), expires_at: new Date(Date.now() + 7 * day).toISOString(), team: true, usage_stats: "off", retention_default_days: null, member_chain: "transition", risk: [], governance_recipients: [], office: { enabled: false, members: null }, confirmations: [], offboarded: [], ...(list ? { knowledge_approvers: list } : {}) };
    for (const k of [jia, yi, bing]) k.kernel.db.run(`INSERT INTO firm_governance (tenant_id, version, body_json, accepted_at) VALUES (?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET version = excluded.version, body_json = excluded.body_json`, [tid, body.version, JSON.stringify(body), body.issued_at]);
  };
  const t0 = new Date(Date.now() - 60_000).toISOString();
  setGov(null);
  await assert.rejects(yi.inv("library.create", { name: "本所规定", scope: "firm" }), /还没有指定知识库的批准人/);
  setGov([{ uid: YI, must: false, at: t0, ended_at: null }, { uid: BING, must: true, at: t0, ended_at: null }]);
  await assert.rejects(jia.inv("library.create", { name: "本所规定", scope: "firm" }), /由律所指定的批准人来建/);
  const L = (await yi.inv("library.create", { name: "本所规定", scope: "firm" })).matter_id;
  await yi.inv("matters.members.add", { matter_id: L, user_id: JIA, matter_role: "issuer" });
  await yi.inv("matters.members.add", { matter_id: L, user_id: BING, matter_role: "issuer" });
  await sync();
  const { item } = await jia.inv("learned.save_point", { text: "答辩状里承认对方主张的，逐项写明承认到哪一部分。", basis_type: "client", no_source: true });
  const s = await jia.inv("library.submit", { matter_id: L, item_id: item.item_id });
  await sync();
  // 事项角色高不等于能批：甲是签发人，但不在本所指定的名单里
  const view = (k: any): Promise<any> => k.inv("library.get", { matter_id: L });
  assert.equal((await view(jia)).can_approve, false);
  jia.kernel.db.tx(() => writeRecord(depsOf(jia), { matterId: L, kind: "library.decide", subjectId: s.entry_id, author: JIA, body: { action: "approve", submission: s.submission, must: true, note: null } }));
  const entry = async (k: any): Promise<any> => (await view(k)).entries.find((e: any) => e.entry_id === s.entry_id);
  assert.equal((await entry(jia)).current, null, "直接写库的批准不算");
  assert.deepEqual([(await view(yi)).can_approve, (await view(yi)).can_must], [true, false]);
  await assert.rejects(yi.inv("library.decide", { matter_id: L, entry_id: s.entry_id, submission: s.submission, action: "approve", must: true }), /管理合伙人/);
  await yi.inv("library.decide", { matter_id: L, entry_id: s.entry_id, submission: s.submission, action: "approve" });
  assert.equal((await entry(yi)).must, false);
  await sync();
  await bing.inv("library.decide", { matter_id: L, entry_id: s.entry_id, submission: s.submission, action: "approve", must: true });
  await sync();
  for (const k of [jia, yi, bing]) assert.equal((await entry(k)).must, true);
  // 不能借停用或换版把“必须”降下来
  await assert.rejects(yi.inv("library.decide", { matter_id: L, entry_id: s.entry_id, action: "retire" }), /现在是“必须”/);
  // 停任：之前批的仍算数，之后不能再批
  setGov([{ uid: YI, must: false, at: t0, ended_at: null }, { uid: BING, must: true, at: t0, ended_at: new Date().toISOString() }]);
  assert.equal((await entry(jia)).must, true);
  await assert.rejects(bing.inv("library.decide", { matter_id: L, entry_id: s.entry_id, action: "retire" }), /律所指定的批准人/);
});

test("批量同类文书：甲建的一批随事项同步，乙接着核对、生成；只看的丁能看不能改、不能让 AI 读；外人与别的律所看不到", { timeout: 300_000 }, async () => {
  const { SHEETS, extract, materialOf } = await import("./v55-batch-fixtures.ts");
  cloud.model.script = (body: any) => ({ content: JSON.stringify(extract(materialOf(body) ?? "")) });
  const d = (await jia.inv("materials.import", { matter_id: M, filename: SHEETS[2]!.name, data_base64: Buffer.from(SHEETS[2]!.text).toString("base64"), mime: "text/plain" })).document_version_id;
  const b = (await jia.inv("batches.create", { matter_id: M, docs: [d] })).batch.batch_id;
  for (let i = 0; i < 200 && (await jia.inv("batches.view", { matter_id: M, batch_id: b })).rows[0].state === "reading"; i++) await new Promise((r) => setTimeout(r, 50));
  await jia.inv("batches.field", { matter_id: M, batch_id: b, document_version_id: d, key: "paid", action: "set", value: "0" });
  await sync();
  const q = { matter_id: M, batch_id: b, document_version_id: d };
  const seen = await ding.inv("batches.view", q);
  assert.equal(seen.rows[0].fields.find((f: any) => f.key === "case_no").value, "（2026）虚0102民初88号");
  for (const [m, p] of [["batches.create", { docs: [d] }], ["batches.read", { docs: [d] }], ["batches.field", { key: "court", action: "set", value: "云州市青石区人民法院" }], ["batches.check", { rev: seen.rows[0].rev }], ["batches.make", {}], ["batches.update", { active: false }], ["batches.stop", {}]] as const) await assert.rejects(ding.inv(m, { ...q, ...p }), (e: any) => e.code === "forbidden", m);
  // 丁改客户端硬写一条：别人那里不算数
  ding.kernel.db.tx(() => writeRecord(depsOf(ding), { matterId: M, kind: "batch.edit", subjectId: `${b}/${d}`, author: DING, body: { key: "case_no", action: "set", value: "（2026）虚0102民初999号", was: null } }));
  await sync();
  let v = await yi.inv("batches.field", { ...q, key: "court", action: "set", value: "云州市青石区人民法院" });
  assert.deepEqual([v.rows[0].fields.find((f: any) => f.key === "case_no").state, v.rows[0].open], ["ok", 0]);
  v = await yi.inv("batches.check", { ...q, rev: v.rows[0].rev });
  v = await yi.inv("batches.make", { ...q });
  assert.equal(v.rows[0].state, "made", JSON.stringify(v.results));
  await sync();
  const j = await jia.inv("batches.view", q);
  assert.deepEqual([j.rows[0].state, j.rows[0].checked.by_name !== null], ["made", true], "甲看到的是同一结果");
  // 不在名单里的人
  const own = (await yi.inv("matters.create", { title: "乙自己的事项（虚构）", stance: "原告", basis: FULL, basis_source: "engagement_terms", basis_ref: "委托代理合同 第 9 条" })).matter.matter_id;
  await assert.rejects(jia.inv("batches.list", { matter_id: own }), (e: any) => e.code === "not_found" || e.code === "forbidden");
  await assert.rejects(yi.inv("batches.view", { matter_id: own, batch_id: b }), (e: any) => e.code === "not_found", "换个事项拿同一编号也看不到");
});

test("隔离：不在名单里的人整个事项都看不到、加不进来；要点不能提交到知识库；负责人收到“请移出”；撤销要负责人提出才算", { timeout: 300_000 }, async () => {
  const X = (await yi.inv("matters.create", { title: "隔离的案子（虚构）", stance: "被告", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id;
  await yi.inv("matters.members.add", { matter_id: X, user_id: JIA, matter_role: "editor" });
  await yi.inv("matters.members.add", { matter_id: X, user_id: BING, matter_role: "editor" });
  await sync();
  const sees = async (k: any): Promise<boolean> => (await k.inv("matters.list")).matters.some((m: any) => m.matter_id === X);
  assert.deepEqual([await sees(jia), await sees(bing)], [true, true]);
  const { item } = await bing.inv("learned.save_point", { text: "验收条款先看有没有约定逾期视为合格。", source_matter_id: X });
  const mine = await yi.inv("learned.save_point", { text: "交货单先核对签收人有没有授权。", source_matter_id: X });

  const at = new Date().toISOString();
  const set = (release: unknown): void => {
    for (const k of [yi, jia, bing, ding] as any[]) projectIsolations(k.kernel.db, TID, { isolations: [{ matter_id: X, allowed: [YI, JIA], at, by: DING, release }] } as any, (mid) => ownersOf(depsOf(k) as any, mid));
  };
  set(null);
  // 名单外的丙：列表、事项页、搜索、首页、任务都没有它；名单里的照旧
  assert.deepEqual([await sees(yi), await sees(jia), await sees(bing)], [true, true, false]);
  await assert.rejects(bing.inv("matter.record", { matter_id: X }), (e: any) => e.code === "not_found");
  for (const m of ["search.titles", "work.inbox", "home.inbox"]) assert.doesNotMatch(JSON.stringify(await bing.inv(m, { q: "隔离的案子" })), /隔离的案子/, m);
  assert.match(JSON.stringify(await jia.inv("search.titles", { q: "隔离的案子" })), /隔离的案子/);
  // 加不进来
  await assert.rejects(yi.inv("matters.members.add", { matter_id: X, user_id: DING, matter_role: "viewer" }), (e: any) => e.detail?.reason === "matter_isolated");
  // 负责人首页：请把丙移出
  const todo = (await yi.inv("home.inbox")).decide.find((d: any) => d.kind === "isolation");
  assert.equal(todo?.matter_id, X);
  const v = (await yi.inv("matters.isolation", { matter_id: X })).isolation;
  assert.deepEqual([v.allowed.length, v.outside.map((o: any) => o.user_id), v.is_owner], [2, [BING], true]);
  // 丙自己那条要点：来源对他隔离了，别的任务里不再用
  const pick = await bing.inv("learned.for_run", { matter_id: M, goal: "写答辩状" });
  assert.ok(![...pick.use, ...pick.ask].some((x: any) => x.item_id === item.item_id), JSON.stringify(pick));
  // 名单内的乙：自己照用，但提交不了
  const L = (await yi.inv("library.create", { name: "隔离用例库", scope: "team" })).matter_id;
  await assert.rejects(yi.inv("library.submit", { matter_id: L, item_id: mine.item.item_id }), /隔离/);

  // 移出丙之后，首页那条消失
  await yi.inv("matters.members.remove", { matter_id: X, user_id: BING });
  assert.ok(!(await yi.inv("home.inbox")).decide.some((d: any) => d.kind === "isolation"));
  // 撤销：提出人是甲（不是负责人）不算；是负责人乙才算
  const rel = (who: string) => ({ requested_by: who, confirmed_by: DING, at: new Date().toISOString() });
  set(rel(JIA));
  assert.ok((await yi.inv("matters.isolation", { matter_id: X })).isolation.bad_release);
  set(rel(YI));
  assert.equal((await yi.inv("matters.isolation", { matter_id: X })).isolation, null);
  await yi.inv("matters.members.add", { matter_id: X, user_id: DING, matter_role: "viewer" });
});

const plus = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("期限：同事更正、撤销送达，登记人电脑上的提醒跟着变；同时改负责人不会把日期带回旧的", { timeout: 300_000 }, async () => {
  const rem = (k: any): string[] => k.kernel.db.all(`SELECT due_date AS d FROM reminders WHERE matter_id = ? AND status = 'active'`, [M]).map((x: any) => x.d);
  const dl = async (k: any) => (await k.inv("deadlines.board", { matter_id: M })).deadlines;
  const J = { matter_id: M, doc_type: "judgment", served_to: "当事人本人", served_how: "直接送达" };
  const r = await yi.inv("services.set", { ...J, served_on: plus(-1) });
  await sync();
  const before = (await dl(yi))[0];
  assert.deepEqual(rem(yi), [before.due]);
  await jia.inv("services.set", { ...J, service_id: r.service_id, served_on: plus(-8) });
  await sync();
  const moved = (await dl(yi))[0];
  assert.ok(moved.due < before.due);
  assert.deepEqual(rem(yi), [moved.due], "乙没有任何操作，提醒也要改");
  await jia.inv("services.remove", { matter_id: M, service_id: r.service_id });
  await sync();
  assert.deepEqual([await dl(yi), rem(yi)], [[], []]);

  // 乙更正送达日的同时，甲（还没收到）改了负责人
  const r2 = await yi.inv("services.set", { ...J, served_on: plus(-1), checker: BING });
  await sync();
  await yi.inv("services.set", { ...J, service_id: r2.service_id, served_on: plus(-8), checker: BING });
  await jia.inv("deadlines.save", { matter_id: M, deadline_id: r2.deadlines[0].deadline_id, owner: JIA });
  await sync();
  for (const k of [yi, jia]) {
    const d = (await dl(k))[0];
    assert.deepEqual([d.due, d.start, d.owner], [moved.due, plus(-8), JIA]);
  }
  // 指定了丙核对：甲看得到日期，填了不算；丙核过才算两人确认
  await assert.rejects(jia.inv("services.check", { matter_id: M, service_id: r2.service_id, doc_type: "judgment", served_on: plus(-8) }), /指定了另一位/);
  await bing.inv("services.check", { matter_id: M, service_id: r2.service_id, doc_type: "judgment", served_on: plus(-8) });
  await sync();
  assert.equal((await dl(yi))[0].confirm_state, "ok");
  // 只看的人填不了核对，不能指定
  await assert.rejects(yi.inv("services.set", { ...J, served_on: plus(-2), checker: DING }), /能编辑/);
  await yi.inv("services.remove", { matter_id: M, service_id: r2.service_id });
  await sync();
});

test("对方文书逐段对照：两个人各对一段，合在一起谁的都不丢；后到的初始建议不盖人定的", { timeout: 300_000 }, async () => {
  await importText(yi.inv, M, "起诉状（对照）.txt", "民事起诉状\n被告尚欠原告货款至今未付清。\n被告已经签收全部设备无异议。\n被告应当承担本案全部费用。");
  const iid = (await yi.inv("issues.set", { matter_id: M, type: "opponent", text: "被告逾期付款（对照用）" })).issue_id;
  await sync();
  const D = yi.kernel.db.get<{ d: string }>(`SELECT document_version_id AS d FROM document_versions WHERE matter_id = ? ORDER BY rowid DESC LIMIT 1`, [M])!.d;
  const at = { matter_id: M, document_version_id: D };
  const v = await yi.inv("opponent.view", { ...at, start: true });
  const ps = v.paras.filter((p: any) => p.open);
  assert.equal(ps.length, 3);
  const id = iid ?? v.issues.at(-1).issue_id;
  // 丙还没收到乙的初始建议，自己也打开了一遍
  await bing.inv("opponent.view", { ...at, start: true });
  await yi.inv("opponent.set", { ...at, changes: [{ i: ps[0].i, hash: ps[0].hash, issues: [id] }] });
  await bing.inv("opponent.set", { ...at, changes: [{ i: ps[1].i, hash: ps[1].hash, issues: [id] }] });
  await sync();
  for (const k of [yi, bing]) {
    const w = await k.inv("opponent.view", at);
    assert.equal(w.unmapped, 1);
    assert.deepEqual([ps[0], ps[1]].map((p: any) => w.paras.find((x: any) => x.i === p.i)).map((p: any) => [p.issues.length, p.by]), [[1, YI], [1, BING]]);
  }
});

test("知识库：批准之后又被退回的那一版不再用；来源事项后来设了隔离，名单外的人不再用、也看不到内容", { timeout: 300_000 }, async () => {
  const L = (await yi.inv("library.create", { name: "退回用例库", scope: "team" })).matter_id;
  await yi.inv("matters.members.add", { matter_id: L, user_id: JIA, matter_role: "editor" });
  await yi.inv("matters.members.add", { matter_id: L, user_id: BING, matter_role: "editor" });
  await sync();
  const X = (await jia.inv("matters.create", { title: "后来隔离的案子（虚构）", stance: "被告" })).matter.matter_id;
  const { item } = await jia.inv("learned.save_point", { text: "质保期内的通知要留书面记录。", basis_type: "client", source_matter_id: X });
  const s = await jia.inv("library.submit", { matter_id: L, item_id: item.item_id });
  await sync();
  const used = async (k: any): Promise<number> => (await k.inv("learned.for_run", { matter_id: M, goal: "写答辩状" })).use.filter((x: any) => x.item_id === s.entry_id).length;
  const decide = (action: string) => yi.inv("library.decide", { matter_id: L, entry_id: s.entry_id, submission: s.submission, action, ...(action === "reject" ? { note: "这一条不对，别再用" } : {}) });
  await decide("approve");
  assert.equal(await used(yi), 1);
  await decide("reject");
  assert.equal(await used(yi), 0, "退回之后不能还在用");
  await decide("approve");
  await sync();
  assert.deepEqual([await used(jia), await used(bing)], [1, 1]);
  for (const k of [yi, jia, bing] as any[]) projectIsolations(k.kernel.db, TID, { isolations: [{ matter_id: X, allowed: [JIA], at: new Date().toISOString(), by: DING, release: null }] } as any, () => []);
  assert.deepEqual([await used(jia), await used(bing)], [1, 0]);
  assert.doesNotMatch(JSON.stringify(await bing.inv("library.get", { matter_id: L })), /书面记录/);
  for (const k of [yi, jia, bing] as any[]) projectIsolations(k.kernel.db, TID, { isolations: [] } as any, () => []);
});

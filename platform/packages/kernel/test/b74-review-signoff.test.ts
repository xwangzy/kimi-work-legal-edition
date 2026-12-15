/**
 * 第 74 批（V48，D-327；A8 §4 B 的验收口径）：团队共享事项里成果复核与签发跨成员闭环；F-5 材料用途随团队事项同步。
 *
 * 四台律所根电脑 + 真实控制面与共享中继（HTTP 服务），全程经内核方法：
 *   乙 负责人（建事项）、甲 一起办（出稿）、丙 一起办 · 可签发、丁 只看。
 *   甲出稿后交给丙复核 → 一个同步周期内丙电脑出现“等你复核”（待办与首页），乙电脑显示“等丙复核”、不在乙的待复核里；
 *   丙逐条确认引用并签发 → 三台都是已签发、引用确认随成果到了甲的电脑；丙登记“已发出”（客户版）→ 全员“已发送（丙）”；
 *   甲再出新版 → 旧签发不带到新版；退回带一句意见 → 甲电脑回到草稿、看到意见，再提交后又到乙那里；
 *   负向：一起办成员签的签发（改过的客户端）、签名伪造的签发、伪造的“已签发”成果行都不推进状态并记同步告警；
 *   只看成员看得到流程，不能提交、不能签发；只能交给负责人或可签发成员；个人事项不写复核记录、零字节出本机；
 *   材料用途：甲设为“我方”→ 乙电脑同步；乙清除 → 甲电脑也清除；论点确认随同步。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-review-signoff-secret-0123456789";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { TEAM_BASIS, decideAllCitations, DEMO_CONTRACT, importText, makeKernel, runScenario, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel } from "../src/index.ts";

const FIRM = "b74r-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
type K = { kernel: Awaited<ReturnType<typeof createKernel>>; dir: string; inv: (m: string, p?: any) => Promise<any> };
let cloud: CloudCp;
/** 乙：负责人（律所根所在的电脑，成员编号 test-lawyer）。 */
let yi: TestKernel;
let jia: K;
let bing: K;
let ding: K;
const YI = usr("test-lawyer");
const JIA = usr("jia");
const BING = usr("bing");
const DING = usr("ding");
let M = "";
/** 第 74 批 FX9（M6）：各台电脑收到的 review.notice 广播（主进程据此发系统通知）。 */
const notices: Record<string, any[]> = { jia: [], bing: [], yi: [] };
/** 通知在同步收下之后异步广播（先按首页同一来源取姓名）：至多等 5 秒。 */
async function waitNotice(who: string, ok: (m: any) => boolean): Promise<any | null> {
  for (let i = 0; i < 50; i++) {
    const m = notices[who]!.find(ok);
    if (m) return m;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

before(async () => {
  cloud = await startCloudCp({ tenant: TID });
  const env = { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" };
  yi = await makeKernel(env, FIRM);
  await yi.inv("control_plane.sync");
  const second = async (slug: string): Promise<K> => {
    const ws = mkdtempSync(join(tmpdir(), `kwl-b74r-${slug}-`));
    mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
    copyFileSync(join(yi.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
    const { LAWDB_FIXTURE } = await import("./helpers.ts");
    const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: slug, env: { ...process.env, ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ZR_INDEPENDENT_REVIEW: "off", ...env } });
    return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
  };
  jia = await second("jia");
  bing = await second("bing");
  ding = await second("ding");
  for (const [k, n] of [[jia, "jia"], [bing, "bing"], [yi, "yi"]] as const) k.kernel.onBroadcast((m: any) => m?.type === "review.notice" && notices[n]!.push(m));
  for (const k of [jia, bing, ding, yi, jia, bing, ding]) await k.inv("control_plane.sync");
  const body = { max_mode: "default", auto_preauthorizations: [], fetch_allowlist_extra: [], l3a_standard_model: "deny", share_relay: "allow" };
  const { draft } = await yi.inv("firm_policy.create_draft", { kind: "policy", body });
  await yi.inv("firm_policy.sign", { draft_id: draft.draft_id, expected_digest: draft.digest });
  await yi.inv("firm_policy.publish", { draft_id: draft.draft_id });
  await cloud.feed.refresh();
  for (const k of [yi, jia, bing, ding]) await k.inv("control_plane.sync");
  // 乙建团队共享事项：甲一起办、丙一起办 · 可签发、丁只看
  M = (await yi.inv("matters.create", { title: "复核签发分工的买卖合同纠纷", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id;
  await yi.inv("matters.members.add", { matter_id: M, user_id: JIA, matter_role: "editor" });
  await yi.inv("matters.members.add", { matter_id: M, user_id: BING, matter_role: "issuer" });
  await yi.inv("matters.members.add", { matter_id: M, user_id: DING, matter_role: "viewer" });
  await syncAll();
});
after(async () => {
  for (const k of [jia, bing, ding]) await k?.kernel.close().catch(() => {});
  await yi?.kernel.close();
  await cloud?.close();
});

const ALL = () => [yi, jia, bing, ding] as const;
/** 一个同步周期：每台电脑各发一次、各收一次。 */
async function cycle(order: readonly (K | TestKernel)[] = ALL()): Promise<void> {
  for (const k of order) await k.inv("relay.sync");
}
async function syncAll(): Promise<void> {
  for (let i = 0; i < 2; i++) await cycle();
}
const statusOf = (k: K | TestKernel, aid: string) => k.kernel.db.get<{ status: string }>(`SELECT status FROM artifact_versions WHERE artifact_version_id = ?`, [aid])?.status ?? null;
const flowOf = async (k: K | TestKernel, aid: string) => (await k.inv("review.completeness", { artifact_version_id: aid })).review_flow;
const fault = (code: string, re?: RegExp) => (e: any) => {
  assert.equal(e?.code, code, `${e?.code}：${e?.message}`);
  if (re) assert.match(String(e?.message), re);
  return true;
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** 甲出一份“客户版”成果（产品里 AI 成果都是内部稿；对外发出要非内部受众——这里按客户版直接落一份，走同一条同步与签发路径）。 */
function clientArtifact(k: K, version: number, lineage: string): { artifact_version_id: string; sha256: string } {
  const bytes = Buffer.from(`致客户函（第 ${version} 版）\n\n经审查，合同第三条约定的交付期限已届满。\n`, "utf8");
  const put = k.kernel.blobs.put(bytes, M);
  const id = `av_${randomUUID()}`;
  const dbVersion = k.kernel.db.get<{ v: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS v FROM artifact_versions WHERE matter_id = ? AND kind = 'client_letter' AND audience = 'client'`, [M])!.v;
  k.kernel.db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
     VALUES (?,?,?,NULL,'client_letter',?,'client','draft',?,?,?,'[]','{}',?,?)`,
    [id, TID, M, dbVersion, `致客户函-第${version}版.md`, put.sha256 ?? sha(bytes), put.storage_uri, JIA, lineage],
  );
  return { artifact_version_id: id, sha256: put.sha256 ?? sha(bytes) };
}

let opinion: any;

test("交给谁复核：候选只有负责人与可签发成员（缺省负责人）；甲交给丙 → 一个周期内丙“等你复核”、乙显示“等丙复核”；只看成员看得到、不能提交也不能签发", { timeout: 300_000 }, async () => {
  const doc = await importText(jia.inv, M, "买卖合同.txt", DEMO_CONTRACT);
  const d = await runScenario(jia.inv, M, "s1.contract_review", { document_version_ids: [doc.document_version_id], topic_hint: "交付期限" }, 180_000);
  opinion = d.artifacts.find((a: any) => a.kind === "s1_opinion");
  assert.ok(opinion, JSON.stringify(d.artifacts.map((a: any) => a.kind)));
  const f0 = await flowOf(jia, opinion.artifact_version_id);
  assert.equal(f0.team, true);
  assert.deepEqual(f0.candidates.map((c: any) => [c.user_id, c.role]), [[YI, "owner"], [BING, "issuer"]], "候选只有负责人与可签发");
  assert.equal(f0.default_assignee, YI, "缺省负责人");
  // 只能交给负责人或可签发成员：只看、一起办（含自己）都不行
  await assert.rejects(jia.inv("review.submit", { artifact_version_id: opinion.artifact_version_id, assignee: DING }), fault("validation", /负责人或“一起办 · 可签发”/));
  await assert.rejects(jia.inv("review.submit", { artifact_version_id: opinion.artifact_version_id, assignee: JIA }), fault("validation"));
  assert.equal(statusOf(jia, opinion.artifact_version_id), "draft");
  const sub = await jia.inv("review.submit", { artifact_version_id: opinion.artifact_version_id, assignee: BING, note: "  重点看  第三条 " });
  assert.deepEqual([sub.status, sub.assignee], ["pending_review", BING]);
  assert.match(sub.lawyer_note, /^已交给.+复核/);
  const ev = jia.kernel.db.get<{ kind: string; author_id: string; assignee_id: string; signature: string }>(`SELECT kind, author_id, assignee_id, signature FROM artifact_review_events WHERE artifact_version_id = ?`, [opinion.artifact_version_id])!;
  assert.deepEqual([ev.kind, ev.author_id, ev.assignee_id, typeof ev.signature], ["submit", JIA, BING, "string"], "提交事件由甲的电脑签名");

  // 一个同步周期（甲先发，其余收）
  await cycle([jia, yi, bing, ding]);
  for (const k of [yi, bing, ding]) assert.equal(statusOf(k, opinion.artifact_version_id), "pending_review", "三台都收敛到待复核");
  assert.equal((await flowOf(bing, opinion.artifact_version_id)).submit_note, "重点看 第三条", "附言随事件到对方电脑");
  assert.equal((await flowOf(yi, opinion.artifact_version_id)).default_assignee, BING, "负责人自己送签发时缺省交给别人");
  // 丙：等你复核（事项待办 + 首页“待你复核”）
  const todosB = await bing.inv("todos.list", { matter_id: M });
  const mine = todosB.derived.filter((t: any) => t.kind === "to_sign" && t.artifact_version_id === opinion.artifact_version_id);
  assert.equal(mine.length, 1, "丙的事项待办里有这份");
  assert.ok((await bing.inv("pending.list")).pending.some((p: any) => p.artifact_version_id === opinion.artifact_version_id), "丙的首页待你复核");
  // 第 74 批 FX9（M6）：同步收下后丙的电脑广播一次“等你复核”（主进程据此发系统通知）——只带种类、份数、人名与成果编号
  assert.ok(await waitNotice("bing", (m) => m.kind === "assigned"), JSON.stringify(notices.bing));
  const nb = notices.bing!.filter((m) => m.kind === "assigned");
  assert.equal(nb.length, 1, JSON.stringify(notices.bing));
  assert.equal(nb[0].from_name, (await bing.inv("pending.list")).pending.find((p: any) => p.artifact_version_id === opinion.artifact_version_id).submitted_by_name, "与首页同一个名字");
  assert.deepEqual([nb[0].count, nb[0].artifact_version_id], [1, opinion.artifact_version_id]);
  assert.deepEqual(Object.keys(nb[0]).sort(), ["artifact_version_id", "count", "from_name", "kind", "type"], "通知不带事项名称、文件名");
  assert.equal(notices.yi!.length, 0, "交给丙的不通知乙");
  await cycle([jia, yi, bing, ding]);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(notices.bing!.filter((m) => m.kind === "assigned").length, 1, "同一份不重复通知");
  // 乙：不在乙的待复核里，流程写“等丙复核”
  assert.ok(!(await yi.inv("pending.list")).pending.some((p: any) => p.artifact_version_id === opinion.artifact_version_id), "交给丙的不算乙的待复核");
  assert.ok(!(await yi.inv("todos.list", { matter_id: M })).derived.some((t: any) => t.kind === "to_sign" && t.artifact_version_id === opinion.artifact_version_id));
  const fy = await flowOf(yi, opinion.artifact_version_id);
  assert.deepEqual([fy.submitted_by.user_id, fy.assignee.user_id, fy.assignee.is_me], [JIA, BING, false]);
  const listY = await yi.inv("artifacts.list", { matter_id: M });
  assert.equal(listY.artifacts.find((a: any) => a.artifact_version_id === opinion.artifact_version_id).review.assignee_is_me, false);
  // 只看成员：看得到流程，不能提交、不能签发、不能撤回
  const fd = await flowOf(ding, opinion.artifact_version_id);
  assert.deepEqual([fd.assignee.user_id, fd.can_sign, fd.can_withdraw], [BING, false, false]);
  await assert.rejects(ding.inv("review.approve", { artifact_version_id: opinion.artifact_version_id, decision: "approved", expected_sha256: opinion.sha256, checklist: {} }), (e: any) => e.code === "forbidden");
  await assert.rejects(ding.inv("review.withdraw", { artifact_version_id: opinion.artifact_version_id }), (e: any) => e.code === "forbidden");
  await assert.rejects(ding.inv("citations.decide", { artifact_version_id: opinion.artifact_version_id, cite_key: "x", decision: "supported" }), (e: any) => e.code === "forbidden");
});

test("丙逐条确认引用并签发 → 三台都是已签发（签发人丙），引用确认随成果到了甲的电脑", { timeout: 300_000 }, async () => {
  const n = await decideAllCitations(bing.inv, opinion.artifact_version_id);
  const ok = await bing.inv("review.approve", { artifact_version_id: opinion.artifact_version_id, decision: "approved", expected_sha256: opinion.sha256, checklist: { reviewed_open_items: true } });
  assert.equal(ok.status, "approved");
  const pl = JSON.parse(bing.kernel.db.get<{ signed_payload: string }>(`SELECT signed_payload FROM approvals WHERE approval_id = ?`, [ok.approval_id])!.signed_payload);
  assert.ok(Array.isArray(pl.chain_heads) && pl.chain_heads.length > 0 && Number.isInteger(pl.review_seq), "团队事项的签发带链头与复核序号");
  await cycle([bing, jia, yi, ding]);
  for (const k of ALL()) assert.equal(statusOf(k, opinion.artifact_version_id), "approved", "全员已签发");
  const fj = await flowOf(jia, opinion.artifact_version_id);
  assert.deepEqual([fj.approved_by.user_id, fj.submitted_by.user_id, fj.invalid], [BING, JIA, 0]);
  if (n > 0) {
    const cd = jia.kernel.db.all<{ decided_by: string }>(`SELECT decided_by FROM citation_decisions WHERE artifact_version_id = ?`, [opinion.artifact_version_id]);
    assert.equal(cd.length, n, "引用确认随成果同步");
    assert.ok(cd.every((r) => r.decided_by === BING));
  }
  // 丙的待办里不再有这份
  assert.ok(!(await bing.inv("todos.list", { matter_id: M })).derived.some((t: any) => t.kind === "to_sign" && t.artifact_version_id === opinion.artifact_version_id));
});

test("客户版：甲交给丙、丙签发并登记已发出 → 三台都“已发送（丙）”；甲再出新版 → 旧签发不带到新版", { timeout: 300_000 }, async () => {
  const lineage = `doc:client-letter-${randomUUID().slice(0, 8)}`;
  const v1 = clientArtifact(jia, 1, lineage);
  await jia.inv("review.submit", { artifact_version_id: v1.artifact_version_id, assignee: BING });
  await cycle([jia, bing]);
  assert.equal(statusOf(bing, v1.artifact_version_id), "pending_review");
  await decideAllCitations(bing.inv, v1.artifact_version_id);
  await bing.inv("review.approve", { artifact_version_id: v1.artifact_version_id, decision: "approved", expected_sha256: v1.sha256, checklist: { reviewed_open_items: true } });
  const sent = await bing.inv("deliveries.create", { artifact_version_id: v1.artifact_version_id, action: "external_send", note: "邮件发给客户法务（不同步）" });
  assert.equal(sent.status, "issued");
  await cycle([bing, jia, yi, ding]);
  for (const k of ALL()) assert.equal(statusOf(k, v1.artifact_version_id), "issued", `全员已发送：${k.kernel.identity.userId} ${JSON.stringify(await flowOf(k, v1.artifact_version_id))} ${JSON.stringify(k.kernel.db.all(`SELECT detail FROM sync_conflicts WHERE kind = 'review_invalid'`))}`);
  const fy = await flowOf(yi, v1.artifact_version_id);
  assert.deepEqual([fy.sent_by.user_id, typeof fy.sent_at, fy.approved_by.user_id], [BING, "string", BING]);
  assert.equal(yi.kernel.db.get<{ note: string | null }>(`SELECT note FROM deliveries WHERE delivery_id = ?`, [sent.delivery_id])!.note, null, "备注不同步");
  // 甲再出新版：第 2 版是草稿；第 1 版的签发不带过去
  const v2 = clientArtifact(jia, 2, lineage);
  await cycle([jia, bing, yi]);
  for (const k of [jia, bing, yi]) {
    assert.equal(statusOf(k, v2.artifact_version_id), "draft");
    const f = await flowOf(k, v2.artifact_version_id);
    assert.equal(f.approved_by, null, "旧签发不带到新版");
  }
  await assert.rejects(bing.inv("review.approve", { artifact_version_id: v2.artifact_version_id, decision: "approved", expected_sha256: v2.sha256, checklist: {} }), (e: any) => e.code === "conflict", "新版须重新提交");
});

test("退回带一句意见 → 甲电脑回到草稿并看到意见；再提交后又到乙那里（新的提交之前的退回不算）；撤回只给提交人与负责人 / 可签发", { timeout: 300_000 }, async () => {
  const a = clientArtifact(jia, 1, `doc:return-${randomUUID().slice(0, 8)}`);
  await jia.inv("review.submit", { artifact_version_id: a.artifact_version_id });
  await cycle([jia, yi]);
  assert.equal(statusOf(yi, a.artifact_version_id), "pending_review");
  assert.equal((await flowOf(yi, a.artifact_version_id)).assignee.user_id, YI, "没选人：交给负责人");
  await yi.inv("review.approve", { artifact_version_id: a.artifact_version_id, decision: "rejected", expected_sha256: a.sha256, note: "第三条的依据再补一条司法解释，\n其余可以。", checklist: {} });
  await cycle([yi, jia, bing]);
  assert.equal(statusOf(jia, a.artifact_version_id), "draft", "甲电脑回到草稿");
  const fj = await flowOf(jia, a.artifact_version_id);
  assert.deepEqual([fj.returned_by.user_id, fj.return_note], [YI, "第三条的依据再补一条司法解释， 其余可以。"]);
  // 第 74 批 FX9（A·P3-2）：甲的首页与事项待办出现“乙退回了 1 份”（带意见）；甲的电脑广播一次“被退回”
  const ret = (await jia.inv("pending.list")).returned;
  assert.ok(ret.some((r: any) => r.artifact_version_id === a.artifact_version_id && r.note === "第三条的依据再补一条司法解释， 其余可以。"), JSON.stringify(ret));
  assert.ok(!(await yi.inv("pending.list")).returned.some((r: any) => r.artifact_version_id === a.artifact_version_id), "退回人自己那里不算");
  const dj = (await jia.inv("todos.list", { matter_id: M })).derived;
  assert.ok(dj.some((t: any) => t.kind === "returned" && t.artifact_version_id === a.artifact_version_id), JSON.stringify(dj.map((t: any) => t.kind)));
  assert.ok(await waitNotice("jia", (m) => m.kind === "returned" && m.artifact_version_id === a.artifact_version_id), JSON.stringify(notices.jia));
  assert.equal(statusOf(bing, a.artifact_version_id), "draft");
  // 再提交：又到乙那里
  await jia.inv("review.submit", { artifact_version_id: a.artifact_version_id });
  await cycle([jia, yi]);
  assert.equal(statusOf(yi, a.artifact_version_id), "pending_review", "新的提交之前的退回不算");
  assert.ok(!(await jia.inv("pending.list")).returned.some((r: any) => r.artifact_version_id === a.artifact_version_id), "重新提交后“被退回”消失");
  // 撤回：只看不能；一起办的非提交人不能（这里没有第二位一起办——用只看验证）；提交人能
  await cycle([ding]);
  await assert.rejects(ding.inv("review.withdraw", { artifact_version_id: a.artifact_version_id }), (e: any) => e.code === "forbidden");
  const w = await jia.inv("review.withdraw", { artifact_version_id: a.artifact_version_id });
  assert.equal(w.status, "draft");
  await cycle([jia, yi]);
  assert.equal(statusOf(yi, a.artifact_version_id), "draft", "撤回后乙电脑也回到草稿");
  // 改交给：提交后乙改交给丙
  await jia.inv("review.submit", { artifact_version_id: a.artifact_version_id, assignee: YI });
  await cycle([jia, yi]);
  // 第 74 批 FX9（M6）：丙在设置里关了这类通知——照样进“待你复核”，但不广播
  assert.deepEqual(await bing.inv("notify_prefs.get"), { review: true }, "缺省开");
  await bing.inv("notify_prefs.set", { review: false });
  await assert.rejects(bing.inv("notify_prefs.set", { review: "no" }), (e: any) => e.code === "validation");
  const before = notices.bing!.length;
  await yi.inv("review.assign", { artifact_version_id: a.artifact_version_id, assignee: BING });
  await cycle([yi, bing, jia]);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(notices.bing!.length, before, "关了就不通知");
  await bing.inv("notify_prefs.set", { review: true });
  assert.equal((await flowOf(bing, a.artifact_version_id)).assignee.user_id, BING);
  assert.ok((await bing.inv("pending.list")).pending.some((p: any) => p.artifact_version_id === a.artifact_version_id), "改交给后出现在丙的待复核");
  assert.ok(!(await yi.inv("pending.list")).pending.some((p: any) => p.artifact_version_id === a.artifact_version_id));
});

test("负向：一起办成员签的签发（改过的客户端）、签名伪造的签发、伪造的“已签发”成果行都不推进状态，记同步告警", { timeout: 300_000 }, async () => {
  // ① 甲（一起办）改了本机客户端：把自己在本机的角色改成可签发后签发——链上他签的时候是一起办
  const a = clientArtifact(jia, 1, `doc:forge-${randomUUID().slice(0, 8)}`);
  await jia.inv("review.submit", { artifact_version_id: a.artifact_version_id, assignee: BING });
  jia.kernel.db.run(`UPDATE matter_members SET matter_role = 'issuer' WHERE matter_id = ? AND user_id = ?`, [M, JIA]);
  await decideAllCitations(jia.inv, a.artifact_version_id);
  await jia.inv("review.approve", { artifact_version_id: a.artifact_version_id, decision: "approved", expected_sha256: a.sha256, checklist: { reviewed_open_items: true } });
  jia.kernel.db.run(`UPDATE matter_members SET matter_role = 'editor' WHERE matter_id = ? AND user_id = ?`, [M, JIA]);
  assert.equal(statusOf(jia, a.artifact_version_id), "pending_review", "甲本机按链推算：他签的不算");
  await cycle([jia, yi, bing]);
  for (const k of [yi, bing]) {
    assert.equal(statusOf(k, a.artifact_version_id), "pending_review", "一起办签的签发不推进");
    const f = await flowOf(k, a.artifact_version_id);
    assert.equal(f.invalid, 1);
    assert.equal(f.approved_by, null);
    const c = k.kernel.db.get<{ detail: string }>(`SELECT detail FROM sync_conflicts WHERE matter_id = ? AND kind = 'review_invalid'`, [M]);
    assert.match(c!.detail, /role_at_signing:editor/, "记同步告警");
  }
  // ② 签名伪造：甲的电脑塞一条“丙签发”的记录（签名是乱的）
  const b = clientArtifact(jia, 1, `doc:forge2-${randomUUID().slice(0, 8)}`);
  await jia.inv("review.submit", { artifact_version_id: b.artifact_version_id, assignee: BING });
  const bingDev = bing.kernel.db.get<{ device_id: string }>(`SELECT device_id FROM devices WHERE member_id = ? AND status = 'active'`, [BING])!.device_id;
  const forged = JSON.stringify({ approval_id: "approval_forged", artifact_version_id: b.artifact_version_id, artifact_sha256: b.sha256, signer: { member_id: BING, device_id: bingDev }, review_seq: 99, chain_heads: [], signed_at: new Date().toISOString() });
  jia.kernel.db.run(
    `INSERT INTO approvals (approval_id, artifact_version_id, artifact_sha256, approver_id, decision, audience, assurance_level, checklist, signer_device_id, signature, completeness_hash, key_epoch, signed_payload)
     VALUES ('approval_forged', ?, ?, ?, 'approved', 'client', 'device_signature', '{}', ?, ?, 'x', 1, ?)`,
    [b.artifact_version_id, b.sha256, BING, bingDev, Buffer.from("not a signature").toString("base64"), forged],
  );
  // ③ 伪造的“已签发”成果行：甲的电脑直接把一份成果写成 approved 发出
  const c = clientArtifact(jia, 1, `doc:forge3-${randomUUID().slice(0, 8)}`);
  jia.kernel.db.run(`UPDATE artifact_versions SET status = 'approved' WHERE artifact_version_id = ?`, [c.artifact_version_id]);
  await cycle([jia, yi, bing]);
  for (const k of [yi, bing]) {
    assert.equal(statusOf(k, b.artifact_version_id), "pending_review", "签名伪造的签发不推进");
    assert.equal((await flowOf(k, b.artifact_version_id)).invalid, 1);
    assert.equal(statusOf(k, c.artifact_version_id), "draft", "成果行自带的“已签发”不认");
  }
});

test("个人事项：行为不变——不写复核记录、不出本机；没有“交给谁复核”", { timeout: 300_000 }, async () => {
  const p = (await jia.inv("matters.create", { title: "只有我的事项", stance: "原告", consent_status: "not_required" })).matter.matter_id as string;
  const doc = await importText(jia.inv, p, "协议.txt", DEMO_CONTRACT);
  const d = await runScenario(jia.inv, p, "s1.contract_review", { document_version_ids: [doc.document_version_id] }, 180_000);
  const art = d.artifacts.find((x: any) => x.kind === "s1_opinion");
  const r = await jia.inv("review.submit", { artifact_version_id: art.artifact_version_id, assignee: BING });
  assert.deepEqual(r, { artifact_version_id: art.artifact_version_id, status: "pending_review" }, "个人事项的提交原样");
  assert.equal((await flowOf(jia, art.artifact_version_id)), null);
  assert.equal(jia.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM artifact_review_events WHERE matter_id = ?`, [p])!.n, 0);
  await assert.rejects(jia.inv("review.withdraw", { artifact_version_id: art.artifact_version_id }), fault("validation"));
  await cycle([jia, yi]);
  assert.equal(yi.kernel.db.get(`SELECT 1 AS x FROM matters WHERE matter_id = ?`, [p]), undefined, "个人事项不出本机");
  assert.ok((await jia.inv("pending.list")).pending.some((x: any) => x.artifact_version_id === art.artifact_version_id), "个人事项的待复核照旧");
});

test("材料用途（F-5）：甲设为“我方”→ 乙电脑同步；乙清除 → 甲电脑也清除；只看不能改；论点确认随同步", { timeout: 300_000 }, async () => {
  const doc = await importText(jia.inv, M, "起诉要点.txt", "原告主张被告逾期交付。");
  await cycle([jia, yi]);
  await jia.inv("materials.set_role", { document_version_id: doc.document_version_id, role: "ours" });
  await cycle([jia, yi]);
  const roleOn = (k: K | TestKernel) => k.kernel.db.get<{ role: string | null }>(`SELECT role FROM document_roles WHERE document_version_id = ?`, [doc.document_version_id])?.role ?? null;
  assert.equal(roleOn(yi), "ours", "乙电脑同步了用途");
  await yi.inv("materials.set_role", { document_version_id: doc.document_version_id, role: null });
  await cycle([yi, jia]);
  assert.equal(roleOn(jia), null, "清除也同步");
  await cycle([ding]);
  await assert.rejects(ding.inv("materials.set_role", { document_version_id: doc.document_version_id, role: "theirs" }), (e: any) => e.code === "forbidden");
  // 论点确认：甲的任务上有一份待确认的提纲，甲确认 → 乙电脑看到已确认、确认人甲
  const runId = opinion.run_id as string;
  const oid = `outline_${randomUUID()}`;
  jia.kernel.db.run(`INSERT INTO argument_outlines (outline_id, tenant_id, matter_id, run_id, seq, doc_kind, title, items) VALUES (?,?,?,?,1,'complaint','起诉状论点',?)`, [
    oid,
    TID,
    M,
    runId,
    JSON.stringify([{ arg_id: "a1", claim: "被告逾期交付构成违约", basis: [], facts: [], counter: null }]),
  ]);
  await cycle([jia, yi]);
  assert.equal(yi.kernel.db.get<{ status: string }>(`SELECT status FROM argument_outlines WHERE outline_id = ?`, [oid])?.status, "proposed");
  await jia.inv("outlines.decide", { matter_id: M, outline_id: oid, decisions: [{ arg_id: "a1", keep: true }], note: "只给自己看的备注" });
  await cycle([jia, yi]);
  const o = yi.kernel.db.get<{ status: string; decided_by: string; lawyer_note: string | null }>(`SELECT status, decided_by, lawyer_note FROM argument_outlines WHERE outline_id = ?`, [oid])!;
  assert.deepEqual([o.status, o.decided_by, o.lawyer_note], ["confirmed", JIA, null], "确认结果与确认人随同步，备注不同步");
});

test("负向：被降级的可签发成员用降级前的链头签发（他的电脑还没收到降级）→ 不推进；改过的复核事件（意见被改）整条拒收", { timeout: 300_000 }, async () => {
  const a = clientArtifact(jia, 1, `doc:stale-${randomUUID().slice(0, 8)}`);
  await jia.inv("review.submit", { artifact_version_id: a.artifact_version_id, assignee: BING });
  await cycle([jia, bing, yi]);
  // 乙把丙降为一起办；丙的电脑还没收到（不同步）就签发
  await yi.inv("matters.members.add", { matter_id: M, user_id: BING, matter_role: "editor" });
  await new Promise((r) => setTimeout(r, 5));
  await decideAllCitations(bing.inv, a.artifact_version_id);
  await bing.inv("review.approve", { artifact_version_id: a.artifact_version_id, decision: "approved", expected_sha256: a.sha256, checklist: { reviewed_open_items: true } });
  assert.equal(statusOf(bing, a.artifact_version_id), "approved", "丙本机还以为自己可签发");
  await cycle([yi, bing, jia, yi]);
  assert.ok(yi.kernel.db.get(`SELECT 1 AS x FROM approvals WHERE artifact_version_id = ?`, [a.artifact_version_id]), "丙的签发到了乙的电脑");
  for (const k of [yi, jia, bing]) {
    assert.equal(statusOf(k, a.artifact_version_id), "pending_review", "降级之后用过时的链头签的不算（丙收到降级后本机也改回）");
    const c = k.kernel.db.all<{ detail: string }>(`SELECT detail FROM sync_conflicts WHERE matter_id = ? AND kind = 'review_invalid'`, [M]).map((r) => r.detail).join("\n");
    assert.match(c, /stale_heads/);
  }
  // 恢复丙为可签发（后面的用例不依赖，但留着一致）
  await yi.inv("matters.members.add", { matter_id: M, user_id: BING, matter_role: "issuer" });
  await cycle([yi, bing, jia]);
  // 改过的复核事件：甲电脑上把一条提交事件的“交给谁”改成乙 → 同事电脑拒收（列与签名载荷对不上）
  const b = clientArtifact(jia, 1, `doc:tamper-${randomUUID().slice(0, 8)}`);
  await jia.inv("review.submit", { artifact_version_id: b.artifact_version_id, assignee: BING });
  jia.kernel.db.run(`UPDATE artifact_review_events SET assignee_id = ? WHERE artifact_version_id = ?`, [YI, b.artifact_version_id]);
  await cycle([jia, yi]);
  assert.equal(yi.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM artifact_review_events WHERE artifact_version_id = ?`, [b.artifact_version_id])!.n, 0, "改过的事件不落库");
  assert.equal(statusOf(yi, b.artifact_version_id), "draft", "成果行自带的“待复核”不认");
});

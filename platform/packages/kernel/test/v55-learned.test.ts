/**
 * V55 B3、C3、R-29：学到的东西。只从本人改助手写的稿子里学；格式自动、措辞要本人确认；
 * 用到别的事项前拿来源事项的当事人再扫一遍；真实引擎跑任务，断言发给模型的提示词里有什么、没有什么。人名、公司名全部虚构。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-learned-secret-0123456789abcdef";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx } from "@zr-legal/docx-engine";
import { newId } from "@zr-legal/domain";
import { makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { blockWith, newMatter, putArtifact } from "./v55-helpers.ts";
import { parseMethod } from "../src/services/learned-api.ts";
import { baseMoved, FORMAT_RULES, inScope, phraseSwaps, wordingOf } from "../src/services/learned.ts";

const SLUG = "v55-learned";
const who = { tenant: `ten_${SLUG}`, user: `usr_${SLUG}_test-lawyer` };
let k: TestKernel;
let cloud: CloudV0;
let M = "";
before(async () => {
  cloud = await startCloudV0({ tenant: who.tenant });
  k = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off" }, SLUG);
  M = await newMatter(k, { client_name: "云栖机电有限公司", counterparty: "石桥重工有限公司" });
});
after(async () => {
  await k.kernel.close();
  await cloud.close();
});

const doc = (): Buffer =>
  createDocx("答辩状", [
    { heading: "一、关于付款条件", paragraphs: ["依据合同第五条，付款条件尚未成就。", "原告之主张没有依据，依法应当予以驳回。", "综上所述，原告的诉请不能成立。"] },
    { heading: "二、关于违约金", paragraphs: ["依据合同第八条，违约金标准过高。", "原告之诉请没有证据，依法应当予以驳回。", "综上所述，请求驳回。"] },
  ]);
/** 助手写的稿子：有任务来源。 */
function draft(mid: string, lineage: string, bytes = doc()): string {
  const run = newId("run");
  k.kernel.db.run(`INSERT INTO runs (run_id, tenant_id, matter_id, scenario, workflow_version, status, idempotency_key, input_snapshot, budget_points, points_reserved, created_by) VALUES (?,?,?,'a1.agent_task','t','succeeded',?,?,1,0,?)`, [run, who.tenant, mid, run, JSON.stringify({ goal: "写答辩状" }), who.user]);
  const id = putArtifact(k, mid, bytes, { ...who, lineage });
  k.kernel.db.run(`UPDATE artifact_versions SET run_id = ? WHERE artifact_version_id = ?`, [run, id]);
  return id;
}
async function rewrite(artId: string, edits: [string, string][]): Promise<any> {
  let p = await k.inv("drafts.open", { artifact_version_id: artId });
  for (const [find, text] of edits) p = (await k.inv("drafts.edit", { artifact_version_id: artId, rev: p.rev, ops: [{ op: "replace", block: blockWith(p, find).key, text }] })).page;
  return k.inv("drafts.commit", { artifact_version_id: artId });
}
const list = async (kind?: string): Promise<any[]> => (await k.inv("learned.list", {})).items.filter((x: any) => !kind || x.kind === kind);

test("改动归类是确定的：格式规则只认方向一致的；称谓、承认与否、数字不当写法", () => {
  const hit = (b: string, a: string): string[] => FORMAT_RULES.filter((r) => r.hit(b, a)).map((r) => r.key);
  assert.deepEqual(hit("综上所述，原告诉请不成立。", "原告诉请不成立。"), ["no_closer"]);
  assert.deepEqual(hit("依据合同第五条，尚未到期。", "依据合同第 5 条，尚未到期。"), ["clause_digits"]);
  assert.deepEqual(hit("货款1234567元。", "货款1,234,567元。"), ["amount_thousands"]);
  assert.deepEqual(hit("依《中华人民共和国民法典》第五百条。", "依《民法典》第五百条。"), ["law_short"]);
  assert.deepEqual(hit("货款1234567元。", "货款2234567元。"), []);
  assert.deepEqual(phraseSwaps("应当予以驳回", "应予驳回"), [{ from: "应当予以", to: "应予" }]);
  assert.deepEqual(wordingOf("原告主张属实。", "原告主张不属实。"), [], "承认与否不是写法");
  assert.deepEqual(wordingOf("被告同意付款。", "申请人同意付款。"), [], "称谓不是写法");
  assert.deepEqual(wordingOf("货款显然没有付清。", "货款没有付清。"), [{ from: "显然", to: "" }]);
});

test("格式改过两次自动生效；措辞改过两次成候选、不自动用；粘贴的、别人的稿子不学", { timeout: 60_000 }, async () => {
  const A = draft(M, "a1");
  const r = await rewrite(A, [
    ["综上所述，原告的诉请", "原告的诉请不能成立。"],
    ["综上所述，请求", "请求驳回。"],
    ["原告之主张", "原告主张没有依据，依法应当予以驳回。"],
    ["原告之诉请", "原告诉请没有证据，依法应当予以驳回。"],
  ]);
  assert.deepEqual(r.learned.learned.map((x: any) => x.text), ["结尾不写“综上所述”“综上”"]);
  const items = await list("style");
  assert.equal(items.find((x) => x.tier === "format")!.status, "active");
  // 单字的“之”、格式规则已经管到的“综上所述”都不另成措辞候选
  assert.deepEqual(items.filter((x) => x.tier === "wording"), []);
  // 来历：哪份文书、哪次修改、改前改后
  const from = (await k.inv("learned.origin", { item_id: items.find((x) => x.tier === "format")!.item_id })).origins;
  assert.equal(from.length, 1);
  assert.deepEqual([from[0].matter_id, from[0].n, from[0].artifact_version_id], [M, 2, r.artifact_version_id]);
  assert.ok(from[0].edits.length === 2 && from[0].edits.every((e: any) => /综上所述/.test(e.before) && !/综上所述/.test(e.after)));
  // 没有任务来源的（对方稿、律师自己的原件）不学
  const before = (await list()).length;
  const B = putArtifact(k, M, doc(), { ...who, lineage: "ext" });
  const rb = await rewrite(B, [["依据合同第五条", "依据合同第 5 条，付款条件尚未成就。"], ["依据合同第八条", "依据合同第 8 条，违约金标准过高。"]]);
  assert.deepEqual(rb.learned, { learned: [], candidates: [], paused: [] });
  // 一段变成一大段：当作贴进来的，不学
  const C = draft(M, "c1");
  const long = `显然${"本段为贴入的文字，".repeat(40)}`;
  const rc = await rewrite(C, [["依据合同第五条", long]]);
  assert.equal(rc.learned.learned.length + rc.learned.candidates.length, 0);
  assert.equal((await list()).length, before);
});

test("措辞候选：以后都这样才生效；被本人改回两次自动暂停并说明", { timeout: 60_000 }, async () => {
  const d1 = createDocx("代理词", [{ heading: "一、意见", paragraphs: ["货物显然没有交付，付款条件不具备。", "对方显然没有催告，期限没有起算。", "第三段。"] }]);
  const A = draft(M, "w1", d1);
  const r = await rewrite(A, [["货物显然", "货物没有交付，付款条件不具备。"], ["对方显然", "对方没有催告，期限没有起算。"]]);
  assert.deepEqual(r.learned.candidates.map((x: any) => x.text), ["不用“显然”"]);
  const id = r.learned.candidates[0].item_id;
  let it = (await list("style")).find((x) => x.item_id === id)!;
  assert.equal(it.status, "candidate");
  assert.ok(!(await k.inv("learned.for_run", { matter_id: M, goal: "写代理词" })).use.some((x: any) => x.item_id === id), "没确认前不用");
  await k.inv("learned.keep_style", { item_id: id });
  assert.ok((await k.inv("learned.for_run", { matter_id: M, goal: "写代理词" })).use.some((x: any) => x.item_id === id));
  await k.inv("learned.set_status", { item_id: id, status: "paused" });
  assert.ok(!(await k.inv("learned.for_run", { matter_id: M, goal: "写代理词" })).use.some((x: any) => x.item_id === id));
  await k.inv("learned.set_status", { item_id: id, status: "active" });
  // 换词的一条，改回两次
  const d2 = createDocx("代理词", [{ heading: "一、意见", paragraphs: ["对方提交的材料足以说明情况。", "我们提交的材料足以说明情况。"] }]);
  const r2 = await rewrite(draft(M, "w2", d2), [["对方提交", "对方提交的材料可以说明情况。"], ["我们提交", "我们提交的材料可以说明情况。"]]);
  const c2 = r2.learned.candidates[0];
  assert.equal(c2.text, "把“足以”写成“可以”");
  await k.inv("learned.keep_style", { item_id: c2.item_id });
  const d3 = createDocx("代理词", [{ heading: "一、意见", paragraphs: ["对方提交的材料可以说明情况。"] }]);
  for (const n of [1, 2]) {
    const rr = await rewrite(draft(M, `w3${n}`, d3), [["对方提交", "对方提交的材料足以说明情况。"]]);
    assert.equal(rr.learned.paused.length, n - 1);
  }
  it = (await list("style")).find((x) => x.item_id === c2.item_id)!;
  assert.deepEqual([it.status, it.pause_reason], ["paused", "被你改回了两次"]);
});

test("要点与方法：带案情的不收；存下之后改过库的行不再出现", { timeout: 60_000 }, async () => {
  for (const text of ["石桥重工有限公司的案子要先提管辖异议", "石桥重工的案子要先提管辖异议", "（2026）沪0105民初1234号的做法照用", "金额超过 1,200,000 元的先报合伙人"]) await assert.rejects(k.inv("learned.save_point", { text, no_source: true }), (e: any) => e.code === "validation" && e.detail?.reason !== "source_required", text);
  // 不写来源要本人明说：来源决定以后核不核对成员、隔离与当事人
  await assert.rejects(k.inv("learned.save_point", { text: "先核对保全期限。" }), (e: any) => e.detail?.reason === "source_required");
  assert.equal((await k.inv("learned.save_point", { text: "先核对保全期限。", no_source: true })).item.source_state ?? "none", "none");
  const { item } = await k.inv("learned.save_point", { text: "买卖合同里对方主张质量异议的，先核对验收单有没有签字。", basis_type: "judgment", scope: { side: "被告" }, source_matter_id: M });
  assert.equal(item.status, "active");
  await assert.rejects(k.inv("learned.save_method", { title: "付款抗辩", steps: ["先看石桥重工的催款函"] }), (e: any) => e.code === "validation");
  const row = k.kernel.db.get<any>(`SELECT body FROM learned_items WHERE item_id = ?`, [item.item_id])!;
  k.kernel.db.run(`UPDATE learned_items SET body = ? WHERE item_id = ?`, [row.body.replace("先核对", "不用核对"), item.item_id]);
  assert.ok(!(await list("point")).some((x) => x.item_id === item.item_id), "签名对不上的不用");
  k.kernel.db.run(`UPDATE learned_items SET body = ? WHERE item_id = ?`, [row.body, item.item_id]);
});

test("用到别的事项：来源事项后来登记的当事人出现在条目里即不用；适用地位不同的不用", { timeout: 60_000 }, async () => {
  const src = await newMatter(k, { title: "来源（虚构）" });
  const { item } = await k.inv("learned.save_point", { text: "遇到青禾精工这类供货方，先查付款凭证。", source_matter_id: src });
  const T = await newMatter(k, { title: "另一件买卖合同纠纷（虚构）" });
  const use = async (mid: string) => k.inv("learned.for_run", { matter_id: mid, goal: "写答辩状" });
  assert.ok((await use(T)).use.some((x: any) => x.item_id === item.item_id));
  await k.inv("matters.update", { matter_id: src, patch: { counterparty: "青禾精工有限公司" } });
  const r = await use(T);
  assert.ok(!r.use.some((x: any) => x.item_id === item.item_id));
  assert.equal(r.blocked[0].item_id, item.item_id);
  const { item: p2 } = await k.inv("learned.save_point", { text: "代表原告时，诉请里写明利息起算日。", scope: { side: "原告" }, source_matter_id: src });
  assert.ok(!(await use(T)).use.some((x: any) => x.item_id === p2.item_id), "我方是被告");
});

test("真实引擎：写法、要点、本案指示、自己的方法进提示词，候选与停用的不进；依据记在任务上，撤回后查得到用过它的文书", { timeout: 180_000 }, async () => {
  const T = await newMatter(k, { title: "注入检查（虚构）" });
  const { item: pt } = await k.inv("learned.save_point", { text: "对方主张利息的，先核对起算日有没有约定。", basis: "合同通常约定", basis_type: "client", source_matter_id: M });
  const { item: me } = await k.inv("learned.save_method", { title: "短篇意见", purpose: "写一页纸的意见", steps: [{ text: "先写结论，再写理由", from: "你的改动" }], checks: ["每条理由都有出处"] });
  await k.inv("matter.instruction", { matter_id: T, text: "不主动提调解" });
  const off = await k.inv("matter.instruction", { matter_id: T, text: "这条后来撤了" });
  await k.inv("matter.instruction", { matter_id: T, id: off.instructions.find((x: any) => x.text === "这条后来撤了").id, active: false });
  const seen: string[] = [];
  cloud.model.script = (body: any) => {
    const u = JSON.stringify((body.messages ?? []).filter((m: any) => m.role === "user").map((m: any) => m.content));
    if (u.includes("V55LEARN")) seen.push(u);
    return u.includes("V55LEARN") ? { content: "已完成。" } : null;
  };
  const est = await k.inv("runs.estimate", { matter_id: T, scenario: "a1.agent_task", document_version_ids: [] });
  const run = await k.inv("runs.start", { matter_id: T, estimate_id: est.estimate_id, idempotency_key: `v55l-${Date.now()}`, goal: "V55LEARN 写一页意见", method_id: me.item_id, plan_first: false });
  await waitRun(k.inv, run.run_id, 120_000);
  cloud.model.script = null as never;
  assert.ok(seen.length > 0);
  assert.match(seen[0]!, /律师自己的方法〈短篇意见〉/);
  assert.match(seen[0]!, /先写结论，再写理由/);
  assert.match(seen[0]!, /先核对起算日有没有约定/);
  assert.match(seen[0]!, /结尾不写“综上所述”/);
  assert.match(seen[0]!, /本案指示[\s\S]*不主动提调解/);
  assert.doesNotMatch(seen[0]!, /这条后来撤了/);
  assert.doesNotMatch(seen[0]!, /足以/, "停用的写法不进提示词");
  const u = await k.inv("learned.used_in", { item_id: pt.item_id });
  assert.deepEqual(u.used_in.map((x: any) => x.run_id), [run.run_id]);
  const of = await k.inv("learned.of_run", { run_id: run.run_id });
  assert.deepEqual([of.mine, of.method], [true, { item_id: me.item_id, title: "短篇意见", own: true }]);
  assert.ok(of.items.some((x: any) => x.item_id === pt.item_id && x.source_title.title));
  assert.equal(of.styles + of.points, of.items.length);
  assert.deepEqual((await k.inv("learned.used_in", { item_id: me.item_id })).used_in.map((x: any) => x.run_id), [run.run_id], "方法也查得到用它做过的任务");
  const rs = await k.inv("learned.set_status", { item_id: pt.item_id, status: "retired" });
  assert.equal(rs.used_in.length, 1, "撤回时列出用过它的任务");
});

test("任务存成我的方法：只整理成草稿，案情带着标出来，律师改完才存得下", { timeout: 120_000 }, async () => {
  const run = k.kernel.db.get<{ r: string }>(`SELECT run_id AS r FROM runs WHERE matter_id = ? AND status = 'succeeded' AND workflow_version = 't' LIMIT 1`, [M])!.r;
  cloud.model.script = (body: any) => (JSON.stringify(body.messages).includes("整理成以后可以重复用的方法") ? { content: "名称：付款抗辩\n用途：对方催货款时\n步骤：先核对验收单〔来自：你的意见〕\n步骤：看石桥重工的催款函有没有送达〔来自：任务说明〕\n核对：每个日期都有材料" } : null);
  const dr = await k.inv("learned.draft_method", { run_id: run });
  cloud.model.script = null as never;
  assert.deepEqual(dr.steps.map((s: any) => [s.from, s.problem === null]), [["你的意见", true], ["任务说明", false]]);
  await assert.rejects(k.inv("learned.save_method", dr), (e: any) => e.code === "validation");
  const ok = await k.inv("learned.save_method", { ...dr, steps: [dr.steps[0], { text: "看催款函有没有送达", from: "任务说明" }] });
  assert.equal(ok.item.body.version, 1);
  assert.equal((await k.inv("learned.methods", {})).mine.some((x: any) => x.item_id === ok.item.item_id), true);
  assert.deepEqual(parseMethod("没有按格式").steps, []);
  // 来源事项后来登记的当事人出现在方法里：列给本人改，改之前别的事项里用不了
  const src = await newMatter(k, { title: "方法的来源（虚构）" });
  const { item: m2 } = await k.inv("learned.save_method", { title: "看货方资料", steps: ["先看青峰铸造的送货单"], source_matter_id: src });
  await k.inv("matters.update", { matter_id: src, patch: { counterparty: "青峰铸造有限公司" } });
  const seen = (await list("method")).find((x) => x.item_id === m2.item_id)!;
  assert.deepEqual([seen.source_state, seen.source_names], ["ok", ["青峰铸造"]]);
  const est = await k.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [] });
  await assert.rejects(k.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `v55m-${Date.now()}`, goal: "看资料", method_id: m2.item_id, plan_first: false }), (e: any) => e.code === "validation" && /来源案件的当事人/.test(e.message));
});

test("清除本人数据：写法、要点、方法一起清", async () => {
  await k.inv("members.offboard_clear_personal", {});
  assert.deepEqual(await list(), []);
});

test("自己的方法记着底版是哪一版：底版升级后提示核对，没有底版或旧数据不提示", async () => {
  const { skills } = await k.inv("skills.list");
  const v = skills.find((x: any) => x.id === "defense-draft").version;
  const { item } = await k.inv("learned.save_method", { title: "简易答辩", base_skill: "defense-draft", steps: ["先列程序问题，再逐项回应"] });
  assert.equal(item.body.base_version, v);
  assert.equal(item.base_moved, null);
  assert.deepEqual(baseMoved(item.body, () => "9.9.9"), { from: v, to: "9.9.9" });
  assert.equal(baseMoved({ base_skill: "defense-draft" }, () => "9.9.9"), null);
  assert.equal(baseMoved({ base_skill: null, base_version: null }, () => "9.9.9"), null);
});

test("诉讼地位按词比：申请人的要点不给被申请人用；反义词、情态词不当成措辞学", () => {
  const c = (stance: string) => ({ matter_id: "m", stance, case_type: "", text: "", doc_type: "other" }) as any;
  for (const [a, b] of [["申请人", "被申请人"], ["上诉人", "被上诉人"], ["原告", "被告"], ["申请执行人", "被执行人"]] as const) {
    assert.equal(inScope({ side: a }, c(b)), false, `${a} → ${b}`);
    assert.equal(inScope({ side: b }, c(a)), false, `${b} → ${a}`);
    assert.equal(inScope({ side: a }, c(a)), true);
  }
  assert.equal(inScope({ side: "申请人" }, c("申请人（劳动者）")), true);
  assert.equal(inScope({ side: "申请人、被申请人" }, c("被申请人")), true);
  for (const [b, a] of [["货物已经交付。", "货物尚未交付。"], ["该条款可以适用。", "该条款不得适用。"], ["双方应当对账。", "双方可以对账。"], ["原告可以主张该项费用。", "原告不得主张该项费用。"], ["本公司没有收到。", "本公司曾经收到。"]] as const) assert.deepEqual(wordingOf(b, a), [], b);
});

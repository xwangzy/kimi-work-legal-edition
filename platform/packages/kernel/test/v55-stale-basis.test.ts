/**
 * V55 06 §5.2：“依据已变”。事实改过或驳回、依据停用、争点决定变了之后，稿子里照旧写着的段落标出来；改掉或点“知道了”就不再提示。
 * 另：排队中的单条意见可以撤下；采用建议后原意见算处理过。全部虚构。
 */
process.env.ZR_MOCK_SCRIPT = "1";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createStyledDocx } from "@zr-legal/docx-engine";
import { __setMockScriptForTests } from "../../model-broker/src/providers/mock.ts";
import { ModelBroker } from "@zr-legal/model-broker";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { answerDocx, blockWith, newMatter, putArtifact, until } from "./v55-helpers.ts";
import { artOf, setDraftRefs } from "../src/services/doc-page.ts";
import { writesOldFact } from "../src/services/stale-basis.ts";

let k: TestKernel;
const who = { tenant: "ten_test-firm", user: "usr_test-firm_test-lawyer" };
before(async () => {
  k = await makeKernel();
});
after(async () => {
  __setMockScriptForTests(null);
  await k.kernel.close();
});
const open = (id: string) => k.inv("drafts.open", { artifact_version_id: id });
const staleOf = (p: any) => p.blocks.filter((b: any) => b.stale).map((b: any) => [b.text.slice(0, 12), b.stale.reasons]);
const docOf = (...ps: string[]): Buffer => createStyledDocx([{ kind: "title", text: "代理词" }, ...ps.map((t) => ({ kind: "p" as const, runs: [{ text: t }] }))]);
let seq = 0;
const fact = (M: string, statement: string): string => {
  const id = `fact_t${++seq}`;
  k.kernel.db.run(`INSERT INTO matter_facts (fact_id, tenant_id, matter_id, seq, statement, kind, anchor_status, created_at) VALUES (?,?,?,?,?,'claimed','no_document','2026-01-01T00:00:00.000Z')`, [id, who.tenant, M, seq, statement]);
  return id;
};

test("对得上才提示：旧的日期还在、新的没写上；只改措辞、写的是别的事不提示", () => {
  const was = "2026 年 3 月 1 日甲公司交付第一批货物";
  const now = "2026 年 3 月 8 日甲公司交付第一批货物";
  assert.equal(writesOldFact("甲公司于 2026 年 3 月 1 日交付第一批货物，乙公司签收。", was, now), true);
  assert.equal(writesOldFact("甲公司于 2026 年 3 月 8 日交付第一批货物，乙公司签收。", was, now), false);
  assert.equal(writesOldFact("2026 年 3 月 1 日双方签订仓库租赁合同。", was, now), false, "同一天的别的事");
  assert.equal(writesOldFact("甲公司于 2026 年 3 月 1 日交付第一批货物。", was, "2026 年 3 月 1 日甲公司已交付第一批货物"), false, "只改措辞");
});

test("事实改了、依据停用、决定变了：各标各的；改掉就消失，“知道了”不再提示，再变一次又提示", async () => {
  const M = await newMatter(k);
  const f = fact(M, "2026 年 3 月 1 日甲公司交付第一批货物");
  const issue = (await k.inv("issues.set", { matter_id: M, type: "opponent", text: "被告逾期付款", choice: "deny" })).issue_id;
  const au = (await k.inv("matter.authority", { matter_id: M, name: "《民法典》第五百二十六条" })).authorities[0].id;
  const A = putArtifact(k, M, docOf("甲公司于 2026 年 3 月 1 日交付第一批货物，乙公司已签收。", "依照《民法典》第五百二十六条，被告有权拒绝付款。", "被告没有逾期付款。"), { ...who, lineage: "sb1", filename: "代理词.docx" });
  let p = await open(A);
  assert.deepEqual(staleOf(p), []);
  const deps = (k.kernel as any).workDeps(who.tenant);
  k.kernel.db.tx(() => setDraftRefs(deps, artOf(deps, A)!, who.user, [{ text: "被告没有逾期付款。", issues: [issue] }]));

  await new Promise((r) => setTimeout(r, 5));
  await k.inv("facts.decide", { matter_id: M, fact_id: f, decision: "confirm", statement: "2026 年 3 月 8 日甲公司交付第一批货物" });
  await k.inv("matter.authority", { matter_id: M, id: au, active: false });
  await k.inv("issues.decide", { matter_id: M, issue_id: issue, choice: "admit" });
  p = await open(A);
  const got = staleOf(p);
  assert.equal(got.length, 3, JSON.stringify(got));
  assert.match(got[0][1][0], /3 月 1 日.*现在.*3 月 8 日/);
  assert.match(got[1][1][0], /第五百二十六条”已停用/);

  assert.match(got[2][1][0], /第 1 项“被告逾期付款”后来定为：承认/);

  const b1 = blockWith(p, "第一批货物");
  p = (await k.inv("drafts.edit", { artifact_version_id: A, rev: p.rev, ops: [{ op: "replace", block: b1.key, text: "甲公司于 2026 年 3 月 8 日交付第一批货物，乙公司已签收。" }] })).page;
  assert.equal(staleOf(p).length, 2, "改掉的那段不再提示");
  const [b2, b3] = p.blocks.filter((b: any) => b.stale);
  await assert.rejects(k.inv("drafts.stale_ack", { artifact_version_id: A, block: b2.key, state: "旧" }), /又变了一次/);
  p = (await k.inv("drafts.stale_ack", { artifact_version_id: A, block: b2.key, state: b2.stale.state })).page;
  p = (await k.inv("drafts.stale_ack", { artifact_version_id: A, block: b3.key, state: b3.stale.state })).page;
  assert.equal(staleOf(p).length, 0);
  const v2 = (await k.inv("drafts.commit", { artifact_version_id: A })).artifact_version_id;
  assert.equal(staleOf(await open(v2)).length, 0, "新版本沿用“知道了”");
  await k.inv("facts.decide", { matter_id: M, fact_id: f, decision: "reject" });
  assert.match(staleOf(await open(v2))[0][1][0], /已被驳回/);
});

test("排队中的单条意见可以撤下；采用建议后原意见算处理过", async () => {
  const M = await newMatter(k);
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "sb2" });
  let p = await open(A);
  const one = (await k.inv("requests.add", { artifact_version_id: A, blocks: [blockWith(p, "全部货物").key], text: "第一条" })).request_id;
  const two = (await k.inv("requests.add", { artifact_version_id: A, blocks: [blockWith(p, "违约金按").key], text: "第二条" })).request_id;
  const no = p.blocks.findIndex((b: any) => b.text.includes("违约金按")) + 1;
  __setMockScriptForTests((req) =>
    req.messages.some((m) => m.role === "tool")
      ? { content: "已建议。" }
      : { toolCalls: [{ id: "s1", type: "function", function: { name: "suggest_change", arguments: JSON.stringify({ block: `P${no}`, text: "违约金应予调减。", reason: "过高" }) } }] },
  );
  const orig = (ModelBroker.prototype as any).chat;
  let go = (): void => {};
  const gate = new Promise<void>((r) => (go = r));
  (ModelBroker.prototype as any).chat = async function (...a: unknown[]) {
    await gate;
    return orig.apply(this, a);
  };
  await k.inv("requests.run", { artifact_version_id: A, request_ids: [one, two] });
  await until(async () => (await open(A)).running?.request_id === one);
  assert.equal((await k.inv("requests.unqueue", { artifact_version_id: A, request_id: two })).removed, true);
  assert.equal((await k.inv("requests.unqueue", { artifact_version_id: A, request_id: one })).removed, false, "正在改的只能停任务");
  (ModelBroker.prototype as any).chat = orig;
  go();
  await until(async () => (await k.inv("drafts.status", { artifact_version_id: A })).running === null);
  p = await open(A);
  assert.equal(p.requests.find((r: any) => r.request_id === two).status, "open");
  assert.equal(p.requests.find((r: any) => r.request_id === one).status, "open", "只给了建议，意见还没处理");
  p = (await k.inv("suggestions.use", { artifact_version_id: A, suggestion_id: p.suggestions[0].suggestion_id })).page;
  assert.equal(p.requests.find((r: any) => r.request_id === one).status, "done");
});

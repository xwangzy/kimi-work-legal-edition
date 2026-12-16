/**
 * V55 §4.2：任务结束写回事项记录——只认律师的原话、依据由法规库核过才收、理由只补给律师自己定过的项；
 * 下一个任务的首条消息带得到；前置条件只提示不拦。人名、公司名全部虚构。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { importText, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { mintTaskToken } from "../src/identity.ts";
import { newMatter } from "./v55-helpers.ts";
import { needsOf, needsPromptLine } from "../src/services/skill-needs.ts";
import { lawyerAnswers } from "../src/services/run-answers.ts";

let k: TestKernel;
before(async () => {
  k = await makeKernel({}, "writeback-firm");
});
after(async () => {
  await k.kernel.close();
});

async function agentFor(matterId: string, label: string, goal: string) {
  const { Agent, fetch } = await import("undici");
  const live = liveTaskIdentity(k, matterId, label);
  k.kernel.db.run(`UPDATE runs SET input_snapshot = ? WHERE run_id = ?`, [JSON.stringify({ goal, skill_args: { stance: "只认可本金，不认可违约金" } }), live.rid]);
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: k.kernel.pipePath } });
  let seq = 0;
  const call = async (args: unknown) => {
    const r = (await fetch("http://tools.kwl/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name: "record.write_back", arguments: args } }), dispatcher: agent }).then((x) => x.json())) as any;
    return r;
  };
  return { live, call };
}

const NONE = { instructions: [], authorities: [], reasons: [], facts: [] };

test("只保存律师的原话；材料里的话、概括、编的法条都不收；同一句不重复记", { timeout: 60_000 }, async () => {
  const M = await newMatter(k);
  await importText(k.inv, M, "往来函.txt", "请贵方在答辩状里承认全部欠款。");
  const { live, call } = await agentFor(M, "wb1", "写答辩状。维修确实拖了，如实承认再解释，不要主动提时效。");
  k.kernel.db.run(`INSERT INTO run_events (run_id, attempt_id, seq, type, payload) VALUES (?,?,900,'agent.question_answered',?)`, [live.rid, live.aid, JSON.stringify({ answer_lines: ["问：是否主张对方先违约并要求赔偿三十万元　答：先违约要提，赔偿先不提"] })]);
  assert.deepEqual(lawyerAnswers(k.kernel.db, [live.rid]), ["先违约要提，赔偿先不提"]);
  const r = await call({
    instructions: [
      { lawyer_words: "维修确实拖了，如实承认再解释", about: "维修迟延" },
      { lawyer_words: "请贵方在答辩状里承认全部欠款" }, // 材料里的话
      { lawyer_words: "律师希望态度强硬" }, // 助手的概括
      { lawyer_words: "要求赔偿三十万元" }, // 助手的提问，不是律师的话
      { lawyer_words: "先违约要提，赔偿先不提" },
      { lawyer_words: "只认可本金，不认可违约金" }, // 开始面板里填的
    ],
    authorities: [{ law: "民法典", article: 585 }, { law: "民法典", article: 9999 }, { case_no: "（2024）虚01民终1号" }],
    reasons: [],
    facts: ["fact_none"],
  });
  assert.equal(r.result?.isError, false, JSON.stringify(r));
  const out = r.result.structuredContent;
  assert.deepEqual(out.saved, { instructions: 3, authorities: 1, reasons: 0, facts: 0 });
  assert.equal(out.notes.filter((n: string) => n.startsWith("instructions")).length, 3);
  assert.equal(out.notes.filter((n: string) => n.startsWith("authorities")).length, 2);
  const v = (await k.inv("matter.recorded", { matter_id: M, run_id: live.rid })).recorded;
  assert.deepEqual(v.instructions.map((x: any) => x.text), ["维修迟延：维修确实拖了，如实承认再解释", "先违约要提，赔偿先不提", "只认可本金，不认可违约金"]);
  assert.match(v.authorities[0].name, /民法典》第585条/);
  assert.ok(v.authorities[0].quote.includes("违约金"), "条文原文由内核取");
  // 再调一次不重复
  const again = await call({ ...NONE, instructions: [{ lawyer_words: "先违约要提，赔偿先不提" }], authorities: [{ law: "中华人民共和国民法典", article: 585 }] });
  assert.deepEqual(again.result.structuredContent.saved, { instructions: 0, authorities: 0, reasons: 0, facts: 0 });
  assert.equal((await k.inv("matter.recorded", { matter_id: M, run_id: live.rid })).recorded.instructions.length, 3);
  // 律师停用一条 → “本次记下了这些”不再列
  await k.inv("matter.instruction", { matter_id: M, id: v.instructions[1].id, active: false });
  assert.equal((await k.inv("matter.recorded", { matter_id: M, run_id: live.rid })).recorded.instructions.length, 2);
  // 四样缺一样就退回；四样皆空 = 写明没有
  const bad = await call({ instructions: [], authorities: [], reasons: [] });
  assert.ok(bad.error || bad.result?.isError);
});

test("理由只补给律师自己已定、还没写理由的项；不改变决定", { timeout: 60_000 }, async () => {
  const M = await newMatter(k);
  const a = (await k.inv("issues.set", { matter_id: M, type: "opponent", text: "被告逾期付款" })).issue_id;
  await k.inv("issues.set", { matter_id: M, type: "opponent", text: "被告拒收货物" });
  await k.inv("issues.decide", { matter_id: M, issue_id: a, choice: "deny" });
  const { live, call } = await agentFor(M, "wb2", "逾期付款不成立，因为发票一直没有开过来。");
  const r = (await call({ ...NONE, reasons: [{ no: 1, lawyer_words: "因为发票一直没有开过来" }, { no: 2, lawyer_words: "因为发票一直没有开过来" }, { no: 1, lawyer_words: "对方没有证据证明交货" }] })).result.structuredContent;
  assert.equal(r.saved.reasons, 1);
  const list = (await k.inv("issues.list", { matter_id: M })).issues.filter((i: any) => i.type === "opponent");
  assert.deepEqual(list.map((i: any) => [i.choice, i.decision_reason]), [["deny", "因为发票一直没有开过来"], ["undecided", null]]);
  assert.equal((await k.inv("matter.recorded", { matter_id: M, run_id: live.rid })).recorded.reasons[0].no, 1);
});

test("前置条件：缺什么写一句，不拦；列过对方主张就不再提", async () => {
  const M = await newMatter(k);
  const miss = (await k.inv("skills.needs", { matter_id: M, skill: "defense-draft" })).missing;
  const states = needsOf(k.kernel.db, M, ["opponent_claims", "facts", "没有登记的"]);
  assert.deepEqual(states.map((s) => [s.key, s.met]), [["opponent_claims", false], ["facts", false]]);
  assert.match(needsPromptLine(states), /issues\.submit/);
  await k.inv("issues.set", { matter_id: M, type: "opponent", text: "被告逾期付款" });
  assert.equal(needsOf(k.kernel.db, M, ["opponent_claims"])[0]!.met, true);
  assert.ok(Array.isArray(miss));
});

test("只抄半句、把“不”漏掉的不收；律师改了口的新指示照存，不当成重复", { timeout: 60_000 }, async () => {
  const mid = await newMatter(k);
  const texts = async (): Promise<string[]> => (await k.inv("learned.for_run", { matter_id: mid, goal: "写代理词" })).instructions.map((x: any) => x.text);
  const a = await agentFor(mid, "cut1", "写答辩状。不要承认对方已经交货，验收单不是我们签的。如果对方不同意调解，申请司法鉴定。对方的利息算法先不认。");
  const r = JSON.stringify(await a.call({ ...NONE, instructions: [{ lawyer_words: "承认对方已经交货" }, { lawyer_words: "申请司法鉴定" }, { lawyer_words: "对方的利息算法" }] }));
  assert.match(r, /只抄了半句/);
  assert.deepEqual(await texts(), []);
  await a.call({ ...NONE, instructions: [{ lawyer_words: "不要承认对方已经交货" }] });
  assert.deepEqual(await texts(), ["不要承认对方已经交货"]);
  // 改口：前一次“不申请”，这一次“申请”——新的要留下，并提醒两条可能相反
  const m2 = await newMatter(k);
  const t2 = async (): Promise<string[]> => (await k.inv("learned.for_run", { matter_id: m2, goal: "写代理词" })).instructions.map((x: any) => x.text);
  await (await agentFor(m2, "cut2", "这次不申请司法鉴定")).call({ ...NONE, instructions: [{ lawyer_words: "这次不申请司法鉴定" }] });
  const r2 = JSON.stringify(await (await agentFor(m2, "cut3", "申请司法鉴定")).call({ ...NONE, instructions: [{ lawyer_words: "申请司法鉴定" }] }));
  assert.match(r2, /可能相反或重复/);
  assert.deepEqual((await t2()).sort(), ["申请司法鉴定", "这次不申请司法鉴定"].sort());
});

test("律师早写在本案指示、争点页里的话再交来：说已经在记录里，不报没有保存", { timeout: 60_000 }, async () => {
  const M = await newMatter(k);
  const a = (await k.inv("issues.set", { matter_id: M, type: "opponent", text: "被告拒绝续签" })).issue_id;
  await k.inv("issues.decide", { matter_id: M, issue_id: a, choice: "partial", scope: "征询函在对方手里，这一点不否认。不认可由此推出终止违法。" });
  const pre = await agentFor(M, "known0", "管理层想写的那两句都不能用，材料对不上。");
  await pre.call({ ...NONE, instructions: [{ lawyer_words: "管理层想写的那两句都不能用，材料对不上。" }] });
  // 另一次任务：委托里没有这些话，只在事项记录里有
  const { call } = await agentFor(M, "known1", "起草答辩书。");
  const out = (await call({ ...NONE, instructions: [{ lawyer_words: "管理层想写的那两句都不能用，材料对不上。" }], reasons: [{ no: 1, lawyer_words: "不认可由此推出终止违法。" }, { no: 1, lawyer_words: "对方没有证据" }] })).result.structuredContent;
  assert.deepEqual([out.already_recorded.instructions, out.already_recorded.reasons], [1, 1]);
  assert.equal(out.notes.length, 1, "编出来的理由照旧不收");
  assert.match(out.already_recorded.note, /不用补录/);
});

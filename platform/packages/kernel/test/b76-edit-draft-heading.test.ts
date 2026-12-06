/**
 * 第 76 批第四轮重跑 L-cr4（评分 18）：修改轮锚点只写了二级标题里的“问题2”，新文字是约 1,300 字的
 * “复核后首选修改（替换本问题原首选修改，以下条文均已写入修订稿）：……”，整段写进了标题，原来的“首选修改”段也没删，
 * 问题 2 前后两套方案。替换落在标题段时，改完仍须是一行标题（≤ 60 字、不换行）；正文的修改与标题后插段照常。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { mintTaskToken } from "../src/identity.ts";

let tk: TestKernel;
before(async () => {
  tk = await makeKernel({}, "b76-edit-heading-firm");
});
after(async () => {
  await tk.kernel.close();
});

const LONG = "复核后首选修改（替换本问题原首选修改，以下条文均已写入修订稿）：第4.2条修改为：第二期增资款人民币20,000,000元，于乙方完成本次增资的市场监督管理部门变更登记并向甲方交付新营业执照及变更后的公司章程之日起10个工作日内支付。";

test("锚点在标题里、新文字是一大段：退回 heading_overflow，不写入；改标题文字、改正文、标题后插段照常", { timeout: 120_000 }, async () => {
  const { Agent, fetch } = await import("undici");
  const { matter } = await tk.inv("matters.create", { title: "标题溢出", stance: "投资方", consent_status: "agreed" });
  const live = liveTaskIdentity(tk, matter.matter_id, "b76_head");
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: tk.kernel.pipePath } });
  let seq = 0;
  const call = async (name: string, args: unknown) => ((await fetch("http://tools.kwl/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name, arguments: args } }), dispatcher: agent }).then((x) => x.json())) as any).result.structuredContent;
  const r1 = await call("docx.render_report", { title: "审查意见书（内部稿）-栖桐智能增资协议", sections: [{ heading: "四、逐条意见", paragraphs: [] }, { heading: "问题2 第二期增资款支付条件", paragraphs: ["首选修改：第二期增资款于变更登记完成之日起10个工作日内支付。", "可退让：第二期增资款于变更登记完成之日起15个工作日内支付。"] }] });
  const id = r1.artifact_version_id;

  const bad = await call("docx.edit_draft", { artifact_version_id: id, patches: [{ anchor: "问题2", proposed_text: LONG }] });
  assert.equal(bad.status, "not_applied", JSON.stringify(bad));
  assert.equal(bad.conflicts[0].reason, "heading_overflow", JSON.stringify(bad));
  assert.match(bad.conflicts[0].fix, /锚点写正文段落里的原文/);
  const nl = await call("docx.edit_draft", { artifact_version_id: id, patches: [{ anchor: "第二期增资款支付条件", proposed_text: "第二期增资款支付条件\n首选修改：……" }] });
  assert.equal(nl.conflicts?.[0]?.reason, "heading_overflow", JSON.stringify(nl));

  const title = await call("docx.edit_draft", { artifact_version_id: id, patches: [{ anchor: "第二期增资款支付条件", proposed_text: "第二期增资款支付条件与暂扣安排" }] });
  assert.equal(title.status, "applied", JSON.stringify(title));
  const body = await call("docx.edit_draft", { artifact_version_id: id, patches: [{ anchor: "首选修改：第二期增资款于变更登记完成之日起10个工作日内支付。", proposed_text: LONG.replace(/^复核后首选修改（[^）]*）：/, "首选修改：") }] });
  assert.equal(body.status, "applied", JSON.stringify(body));
  const ins = await call("docx.edit_draft", { artifact_version_id: id, patches: [{ anchor: "问题2 第二期增资款支付条件", insert_after: true, proposed_text: "补充说明：对方回稿删去了暂扣安排。" }] });
  assert.equal(ins.status, "applied", JSON.stringify(ins));
});

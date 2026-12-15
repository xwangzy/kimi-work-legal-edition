/**
 * V55 §4.2：任务结束时内核核对四样有没有写回；助手没主动写的，接着原会话固定追问一次；还是没写也不影响任务结果，如实记一条事件。
 * 经真实闸门与中软网关（云端 v0），模型回答由脚本给。人名、公司名全部虚构。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-writeback-secret-0123456789abcd";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { importText, makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { newMatter } from "./v55-helpers.ts";

let tk: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_v55-wb-firm" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "off" }, "v55-wb-firm");
});
after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

type Msg = { role?: string; tool_call_id?: string; content?: unknown };
async function go(marker: string, when: "self" | "asked" | "never") {
  const M = await newMatter(tk, { model_endpoint: "standard" });
  await tk.inv("issues.set", { matter_id: M, type: "opponent", text: "被告逾期付款", choice: "deny" });
  const doc = await importText(tk.inv, M, "起诉状.txt", "原告诉称被告逾期付款。");
  const seen: string[] = [];
  cloud.model.script = (body: Record<string, unknown>) => {
    const ms = (Array.isArray(body.messages) ? body.messages : []) as Msg[];
    const users = ms.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content ?? ""));
    if (!users.some((u) => u.includes(marker))) return null;
    seen.push(users.join("\n"));
    const did = (id: string): boolean => ms.some((m) => m.role === "tool" && m.tool_call_id === id);
    const back = { toolCalls: [{ id: "wb_1", name: "mcp__legal__record_write_back", args: { instructions: [{ lawyer_words: "不要主动提时效" }], authorities: [], reasons: [], facts: [] } }] };
    if (!did("render_1")) return { toolCalls: [{ id: "render_1", name: "mcp__legal__docx_render_report", args: { title: "案情分析备忘录（内部稿）", sections: [{ heading: "一、基本案情", paragraphs: ["原告主张被告逾期付款。"] }] } }] };
    if (!did("wb_1") && (when === "self" || (when === "asked" && users.some((u) => u.includes("【补记本次】"))))) return back;
    return { content: users.some((u) => u.includes("【补记本次】")) ? "已记下" : "备忘录已出。" };
  };
  try {
    const est = await tk.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [doc.document_version_id ?? doc.documents?.[0]?.document_version_id] });
    const run = await tk.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `v55wb-${marker}-${Date.now()}`, goal: `${marker} 分析一下这个案子，不要主动提时效`, skill: "case-analysis" });
    const done = await waitRun(tk.inv, run.run_id, 120_000);
    return { M, run, done, seen, recorded: (await tk.inv("matter.recorded", { matter_id: M, run_id: run.run_id })).recorded };
  } finally {
    cloud.model.script = null;
  }
}

test("助手主动写回的不追问；首条消息带事项记录摘要与写回要求", { timeout: 150_000 }, async () => {
  const r = await go("V55WBA", "self");
  assert.equal(r.done.run.status, "succeeded", JSON.stringify(r.done.events.map((e: any) => e.type)));
  assert.equal(r.recorded.instructions[0].text, "不要主动提时效");
  assert.ok(!r.seen.some((u) => u.includes("【补记本次】")));
  assert.ok(!r.done.events.some((e: any) => e.type === "record.asked"));
  assert.match(r.seen[0]!, /【事项记录[\s\S]*被告逾期付款 —— 律师的决定：否认/);
  assert.match(r.seen[0]!, /【结束前记下本次】/);
});

test("没写回的固定追问一次；文书与最终答复不因此变", { timeout: 150_000 }, async () => {
  const r = await go("V55WBB", "asked");
  assert.equal(r.done.run.status, "succeeded");
  assert.equal(r.recorded.instructions.length, 1);
  assert.equal(r.done.events.find((e: any) => e.type === "record.outcome")?.payload.status, "recorded");
  assert.equal(r.done.artifacts.filter((a: any) => a.kind === "a1_agent_draft").length, 1, "补记那一句不算最终答复");
});

test("追问了也没写：任务照常完成，记一条没记下", { timeout: 150_000 }, async () => {
  const r = await go("V55WBC", "never");
  assert.equal(r.done.run.status, "succeeded");
  assert.equal(r.recorded, null);
  assert.equal(r.done.events.find((e: any) => e.type === "record.outcome")?.payload.status, "missing");
});

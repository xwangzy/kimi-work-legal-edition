/**
 * 第 35 批真实走查 N1：《股权转让协议》已交出（同一任务 5 版），助手还在自查，25 分钟到点任务记“已超时、需要重试”、不扣点——
 * 律师看到的是失败。改为：到工作时限时主交付物已交出 → 按部分完成结算，写明“已交出《…》、收尾没完成”；什么都没交出的照常记超时。
 * 工作时限调到 4 秒：假模型先生成文书，之后一直调用只读工具不收尾，由宿主按时限判超时。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b35-deadline-secret-0123456789abcdef";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";

let tk: TestKernel;
let cloud: CloudV0;

before(async () => {
  cloud = await startCloudV0({ tenant: "ten_b35-deadline-firm" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_AGENT_WORK_LIMIT_MS: "4000" }, "b35-deadline-firm");
});

after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

type Msg = { role?: string; tool_call_id?: string; content?: unknown };
const msgs = (body: Record<string, unknown>): Msg[] => (Array.isArray(body.messages) ? (body.messages as Msg[]) : []);

async function startRun(marker: string) {
  const { matter } = await tk.inv("matters.create", {
    title: `时限测试 ${marker}`,
    stance: "受让方",
    basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同第 9 条",
    model_endpoint: "standard",
  });
  const est = await tk.inv("runs.estimate", { matter_id: matter.matter_id, scenario: "a1.agent_task", document_version_ids: [] });
  return tk.inv("runs.start", { matter_id: matter.matter_id, estimate_id: est.estimate_id, idempotency_key: `b35-${marker}-${Date.now()}`, goal: `${marker} 起草一份协议`, mode: "default", plan_first: false });
}

/** 先按需生成文书，之后每一步都再调一次只读检索（永不收尾）。 */
function busyScript(marker: string, render: boolean) {
  let n = 0;
  return (body: Record<string, unknown>) => {
    const first = JSON.stringify(msgs(body).find((m) => m.role === "user")?.content ?? "");
    if (!first.includes(marker)) return null;
    const rendered = msgs(body).some((m) => m.role === "tool" && m.tool_call_id === "render_1");
    if (render && !rendered) {
      return { toolCalls: [{ id: "render_1", name: "mcp__legal__docx_render_report", args: { title: "股权转让协议", sections: [{ heading: "第一条 标的股权", paragraphs: ["1.1 转让方同意转让、受让方同意受让标的股权。"] }] } }] };
    }
    n += 1;
    // 每次参数都不同（同一调用反复出现会被引擎当作打转而停下）
    return { toolCalls: [{ id: `busy_${n}`, name: "mcp__legal__law_search", args: { query: `股权转让 第${n}次检索` } }] };
  };
}

test("到工作时限时文书已交出：按部分完成结算，写明已交出与收尾没完成（不记“已超时、需要重试”）", { timeout: 120_000 }, async () => {
  cloud.model.script = busyScript("B35DLV", true);
  try {
    const run = await startRun("B35DLV");
    const done = await waitRun(tk.inv, run.run_id, 90_000);
    const types = done.events.map((e: any) => e.type);
    assert.equal(done.run.status, "partial", JSON.stringify(types));
    const ev = done.events.find((e: any) => e.type === "agent.deadline_delivered");
    assert.ok(ev, `有“到时限已交出”事件：${JSON.stringify(types)}`);
    assert.deepEqual(ev.payload.files, ["股权转让协议.docx"]);
    const settled = done.events.find((e: any) => e.type === "run.partial");
    assert.match(String(settled.payload.remaining?.[0] ?? ""), /已交出《股权转让协议》.*没有收尾/);
    assert.equal(types.includes("run.timed_out"), false);
    assert.ok(done.artifacts.some((a: any) => a.kind === "agent_report" && a.filename === "股权转让协议.docx"), "文书在交付件里");
  } finally {
    cloud.model.script = null;
  }
});

test("到工作时限时什么都没交出：照常记超时", { timeout: 120_000 }, async () => {
  cloud.model.script = busyScript("B35NONE", false);
  try {
    const run = await startRun("B35NONE");
    const done = await waitRun(tk.inv, run.run_id, 90_000);
    assert.equal(done.run.status, "timed_out", JSON.stringify(done.events.map((e: any) => e.type)));
    assert.equal(done.events.some((e: any) => e.type === "agent.deadline_delivered"), false);
  } finally {
    cloud.model.script = null;
  }
});

test("第 78 批“接着做”：超时的任务在原会话上续跑（不从头重来），续跑那一轮交出文书即完成；没带 resume 的追问仍只能接在已完成的任务后面", { timeout: 180_000 }, async () => {
  const marker = "B78RESUME";
  const busy = busyScript(marker, false);
  cloud.model.script = (body) => {
    const all = msgs(body);
    const users = all.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content ?? ""));
    if (!users.some((u) => u.includes(marker))) return null;
    if (!users.some((u) => u.includes("【接着做】"))) return busy(body);
    // 续跑那一轮：会话里有上一轮的全部上下文（第一条用户消息仍是原任务）；生成文书后收尾
    const rendered = all.some((m) => m.role === "tool" && m.tool_call_id === "render_resume");
    if (!rendered) return { toolCalls: [{ id: "render_resume", name: "mcp__legal__docx_render_report", args: { title: "股权转让协议", sections: [{ heading: "第一条 标的股权", paragraphs: ["1.1 转让方同意转让、受让方同意受让标的股权。"] }] } }] };
    return { content: "已接着上一轮完成《股权转让协议》。" };
  };
  try {
    const run = await startRun(marker);
    const first = await waitRun(tk.inv, run.run_id, 90_000);
    assert.equal(first.run.status, "timed_out");
    const matterId = first.run.matter_id;
    const est = await tk.inv("runs.estimate", { matter_id: matterId, scenario: "a1.agent_task", document_version_ids: [] });
    // 普通追问不能接在超时的任务后面
    await assert.rejects(tk.inv("runs.start", { matter_id: matterId, estimate_id: est.estimate_id, idempotency_key: `b78-f-${Date.now()}`, goal: "再看看", plan_first: false, followup_of: run.run_id }), /只能在已完成的 Agent 任务上追问/);
    const est2 = await tk.inv("runs.estimate", { matter_id: matterId, scenario: "a1.agent_task", document_version_ids: [] });
    const r2 = await tk.inv("runs.start", { matter_id: matterId, estimate_id: est2.estimate_id, idempotency_key: `b78-r-${Date.now()}`, goal: "接着上一轮没做完的部分继续做", plan_first: false, followup_of: run.run_id, resume: true });
    const second = await waitRun(tk.inv, r2.run_id, 90_000);
    assert.equal(second.run.input_snapshot.resume, true);
    assert.equal(second.run.input_snapshot.followup_of, run.run_id);
    assert.ok(["succeeded", "partial"].includes(second.run.status), `${second.run.status} ${JSON.stringify(second.events.map((e: any) => e.type))}`);
    assert.ok(second.artifacts.some((a: any) => a.filename === "股权转让协议.docx"), "续跑那一轮交出了文书");
    // 已完成的任务不能“接着做”
    const est3 = await tk.inv("runs.estimate", { matter_id: matterId, scenario: "a1.agent_task", document_version_ids: [] });
    await assert.rejects(tk.inv("runs.start", { matter_id: matterId, estimate_id: est3.estimate_id, idempotency_key: `b78-r2-${Date.now()}`, goal: "接着做", plan_first: false, followup_of: r2.run_id, resume: true }), /只有停下的、卡住、超时或中途失败的任务可以接着做/);
  } finally {
    cloud.model.script = null;
  }
});

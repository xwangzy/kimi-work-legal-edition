/**
 * 第 79 批 D-408：生成交付律师文件的法律工具（Word 出稿、表格出稿、修订稿、诉讼全景）只由主助手调用；子任务调用被宿主拒绝并说明怎么做。
 * 小改已出的文书（docx.edit_draft）与读材料、检索类工具照旧。T1 实测：子任务（低价模型）出文书，整份重出 7 次。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ManifestRegistry, mcpManifest } from "@zr-legal/host-policy";
import { HostPolicy, SUBAGENT_NO_DELIVERABLE, type RunPolicyContext } from "../src/policy.ts";

const def = (name: string, sideEffect: "read" | "write_draft") => ({ name, inputSchema: { type: "object" }, sideEffect, resource: "matter_work" as const, version: "1", purposes: ["legal_analysis"] });
const manifests = new ManifestRegistry([def("docx.render_report", "write_draft"), def("viz.case_board", "write_draft"), def("docx.edit_draft", "write_draft"), def("law.search", "read")].map((d) => mcpManifest("legal", d as never)));

const ctx: RunPolicyContext = {
  runId: "r1",
  matterId: "m1",
  mode: "default",
  channel: "desktop",
  purpose: "legal_analysis",
  dataLevel: "L2",
  basisComplete: true,
  preauthorized: new Set(),
  fetchAllowlist: [],
  budget: { maxToolCalls: 100, maxSubagents: 4 },
  planFirst: false,
};

test("子任务调用出稿工具被拒绝并给出做法；主助手照常；子任务小改与检索照常", () => {
  const p = new HostPolicy({ broker: { locate: () => null } as never, workDir: "/nonexistent", manifests, execDomainAvailable: () => false });
  p.bindSession("s1", ctx);
  const ev = (agentId: string, tool: string) =>
    p.evaluate({ sessionId: "s1", agentId, turnId: 1, toolCallId: `${agentId}-${tool}`, toolName: `mcp__legal__${tool.replace(".", "_")}`, args: {}, description: undefined, display: undefined }) as { kind: string; message?: string; reason?: Record<string, unknown> };

  const sub = ev("sub_1", "docx.render_report");
  assert.equal(sub.kind, "deny");
  assert.equal(sub.reason?.host_policy, "subagent_cannot_render_deliverable");
  assert.match(sub.message ?? "", /只由主助手调用.*交回.*docx\.edit_draft/);
  assert.equal(ev("sub_1", "viz.case_board").kind, "deny");
  assert.equal(ev("main", "docx.render_report").kind, "approve");
  assert.equal(ev("sub_1", "docx.edit_draft").kind, "approve");
  assert.equal(ev("sub_1", "law.search").kind, "approve");
  assert.ok(SUBAGENT_NO_DELIVERABLE.has("xlsx.render_table") && SUBAGENT_NO_DELIVERABLE.has("docx.revise"));
});

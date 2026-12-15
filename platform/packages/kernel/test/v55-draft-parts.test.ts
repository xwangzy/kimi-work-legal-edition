/**
 * V55 B2b：起草按节交付。写好几节先交，律师马上看得到；最后一次合成一份文书；停下后可以存成草稿，也可以改个方向接着写。
 * 经真实闸门，模型回答由脚本给。人名、公司名全部虚构。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-draftparts-secret-0123456789abc";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { importText, makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { newMatter } from "./v55-helpers.ts";

let tk: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_v55-dp-firm" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "off" }, "v55-dp-firm");
});
after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

type Msg = { role?: string; tool_call_id?: string; content?: unknown };
type Step = (ms: Msg[], did: (id: string) => string | null) => unknown;
const part = (id: string, p: string | undefined, heading: string, text: string, title = "情况说明") => ({
  toolCalls: [{ id, name: "mcp__legal__docx_render_report", args: { title, ...(p ? { part: p } : {}), sections: [{ heading, paragraphs: [text] }] } }],
});
function script(step: Step): void {
  cloud.model.script = (body: Record<string, unknown>) => {
    const ms = (Array.isArray(body.messages) ? body.messages : []) as Msg[];
    if (!ms.some((m) => m.role === "user" && JSON.stringify(m.content ?? "").includes("V55DP"))) return null;
    return step(ms, (id) => {
      const m = ms.find((x) => x.role === "tool" && x.tool_call_id === id);
      return m ? JSON.stringify(m.content) : null;
    }) as never;
  };
}
async function start(M: string, goal: string, extra: Record<string, unknown> = {}): Promise<string> {
  const est = await tk.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [], goal });
  return (await tk.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `v55dp-${goal}-${Date.now()}`, goal, ...extra })).run_id;
}
const textOf = async (id: string): Promise<string> => JSON.stringify(await tk.inv("artifacts.render_html", { artifact_version_id: id }).catch((e: Error) => e.message));
const until = async <T>(f: () => Promise<T | null | false | undefined>, ms = 40_000): Promise<T> => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; ) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("等不到");
};

test("按节交：第一次交完律师就看得到；最后合成一份，顺序不变，没写完的记录清掉", { timeout: 120_000 }, async () => {
  const M = await newMatter(tk, { model_endpoint: "standard" });
  let release = (): void => {};
  const gate = new Promise<void>((r) => (release = r));
  let seen: unknown = null;
  script((_ms, did) => {
    if (!did("p1")) return part("p1", "first", "一、经过", "甲公司于三月交货。");
    if (!did("p2")) return gate.then(() => part("p2", "next", "二、争议", "乙公司称迟延。"));
    if (!did("p3")) return part("p3", "last", "三、意见", "建议先协商。");
    return { content: "已写好。" };
  });
  const run = await start(M, "V55DP 写一份情况说明");
  try {
    seen = await until(async () => (await tk.inv("drafts.parts", { matter_id: M, run_id: run })).drafts[0]);
    assert.deepEqual((seen as any).sections.map((s: any) => s.heading), ["一、经过"]);
    await assert.rejects(tk.inv("drafts.parts_save", { matter_id: M, run_id: run, title: "情况说明" }), /还在写/);
  } finally {
    release();
  }
  const done = await waitRun(tk.inv, run, 90_000);
  assert.equal(done.run.status, "succeeded", JSON.stringify(done.events.slice(-4)));
  const arts = done.artifacts.filter((a: any) => a.kind === "agent_report");
  assert.equal(arts.length, 1, "中间几次不留半成品");
  assert.deepEqual((await tk.inv("drafts.parts", { matter_id: M, run_id: run })).drafts, []);
  const html = await textOf(arts[0].artifact_version_id);
  assert.ok(html.indexOf("三月交货") < html.indexOf("称迟延") && html.indexOf("称迟延") < html.indexOf("先协商") && html.includes("三月交货"), html.slice(0, 600));
});

test("停下改方向：已写的还在、可以存成草稿；接着原会话重写，按新的从头算", { timeout: 150_000 }, async () => {
  const M = await newMatter(tk, { model_endpoint: "standard" });
  let hold = true;
  script((ms, did) => {
    const again = ms.some((m) => m.role === "user" && JSON.stringify(m.content).includes("只写一节"));
    if (again) return did("q1") ? { content: "按你说的重写了。" } : part("q1", undefined, "", "只说结论：应当付款。");
    if (!did("p1")) return part("p1", "first", "一、经过", "甲公司于三月交货。");
    return hold ? new Promise(() => {}) : { content: "x" };
  });
  const run = await start(M, "V55DP 再写一份情况说明");
  await until(async () => (await tk.inv("drafts.parts", { matter_id: M, run_id: run })).drafts[0]);
  await until(async () => (await tk.inv("runs.events", { run_id: run })).events.some((e: any) => e.type === "agent.started"));
  const cur = await tk.inv("runs.get", { run_id: run });
  await tk.inv("runs.cancel", { run_id: run, expected_version: cur.run.status_version });
  hold = false;
  assert.equal((await tk.inv("drafts.parts", { matter_id: M, run_id: run })).drafts.length, 1, "停下后已写的还在");

  const next = await start(M, "V55DP 停下，只写一节结论", { followup_of: run, resume: true });
  const done = await waitRun(tk.inv, next, 90_000);
  assert.equal(done.run.status, "succeeded", JSON.stringify(done.events.slice(-4)));
  const a = done.artifacts.find((x: any) => x.kind === "agent_report");
  const html = await textOf(a.artifact_version_id);
  assert.ok(html.includes("应当付款") && !html.includes("三月交货"));
  assert.deepEqual((await tk.inv("drafts.parts", { matter_id: M, run_id: run })).drafts, [], "同名文书写成了，旧的几节作废");
});

test("写到一半就收尾：记部分完成并说清写到哪；律师把已写的存成草稿", { timeout: 120_000 }, async () => {
  const M = await newMatter(tk, { model_endpoint: "standard" });
  const doc = await importText(tk.inv, M, "材料.txt", "甲公司于三月交货，乙公司未付款。");
  void doc;
  script((_ms, did) => (did("p1") ? { content: "先写到这里。" } : part("p1", "first", "一、基本案情", "甲公司于三月交货。", "案情分析备忘录（内部稿）")));
  const run = await start(M, "V55DP 分析案情", { skill: "case-analysis" });
  const done = await waitRun(tk.inv, run, 90_000);
  assert.equal(done.run.status, "partial", JSON.stringify(done.events.map((e: any) => e.type)));
  assert.equal(done.events.find((e: any) => e.type === "agent.primary_missing")?.payload.cause, "draft_unfinished");
  const r = await tk.inv("drafts.parts_save", { matter_id: M, run_id: run, title: "案情分析备忘录（内部稿）" });
  assert.match(r.filename, /没写完/);
  assert.ok((await textOf(r.artifact_version_id)).includes("三月交货"));
  await assert.rejects(tk.inv("drafts.parts_save", { matter_id: M, run_id: run, title: "案情分析备忘录（内部稿）" }), /已经存成文书/);
});

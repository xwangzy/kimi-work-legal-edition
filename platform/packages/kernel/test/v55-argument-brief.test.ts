/**
 * V55 说理参考：诉讼文书开工时另起一次只想说理的请求，起草前随 issues.get 交给助手。
 * 核对：请求里没有当事人真名；助手读得到正文与用法说明；没做成、不是诉讼文书、关掉时任务照常、不多发请求。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-argument-brief-secret-0123456789abcdef";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { importBytes, makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { reviewMessages } from "../src/services/independent-review.ts";
import { quarantineRows } from "../src/services/material-removal.ts";
import { BRIEF_EVENT, briefMessages, readBrief, saveBrief, startBrief } from "../src/services/argument-brief.ts";

let tk: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_v55-argument-brief" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "on", ZR_REVIEW_LIMIT_MS: "20000", ZR_REVIEW_FIX_LIMIT_MS: "20000", ZR_REVIEW_RETRY_WAIT_MS: "0" }, "v55-argument-brief");
});
after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

const NOTES = "【逐项说理】检测只做了四十分钟，验收时连续运行两小时，两个数不可比。\n【不要写进对外文件】四月曾降到约14箱。";
type Msg = { role?: string; tool_call_id?: string; content?: unknown };

async function run(marker: string, skill: string | undefined, brief: string | null) {
  const briefs: string[] = [];
  let read = "";
  cloud.model.script = (body: Record<string, unknown>) => {
    const ms = (Array.isArray(body.messages) ? body.messages : []) as Msg[];
    const all = JSON.stringify(ms);
    const sys = ms.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    if (sys.includes("只把说理想透")) {
      briefs.push(all);
      return { content: brief ?? "" };
    }
    if (sys.includes("现在独立复核")) return { content: "未发现实质问题。" };
    if (!all.includes(marker)) return null;
    const of = (id: string) => ms.find((m) => m.role === "tool" && m.tool_call_id === id);
    if (!of("g1")) return { toolCalls: [{ id: "g1", name: "mcp__legal__issues_get", args: {} }] };
    read = JSON.stringify(of("g1")!.content);
    return { content: "材料不足，先不起草。" };
  };
  const { matter } = await tk.inv("matters.create", { title: `说理 ${marker}`, stance: "被告（卖方）苏州锐川精密机械有限公司", basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同第 1 条", model_endpoint: "standard" });
  const doc = await importBytes(tk.inv, matter.matter_id, "原告证据.txt", Buffer.from("原告嘉兴禾丰包装科技有限公司提交检测报告一份。被告苏州锐川精密机械有限公司未到场。检测连续运行时间四十分钟。经办人周海明签字。"), "text/plain");
  const est = await tk.inv("runs.estimate", { matter_id: matter.matter_id, scenario: "a1.agent_task", document_version_ids: [doc.document_version_id], ...(skill ? { skill } : {}) });
  const r = await tk.inv("runs.start", { matter_id: matter.matter_id, estimate_id: est.estimate_id, idempotency_key: `${marker}-${Date.now()}`, goal: `${marker} 起草质证意见`, document_version_ids: [doc.document_version_id], ...(skill ? { skill } : {}) });
  const d = await waitRun(tk.inv, r.run_id, 120_000);
  return { d, matter, doc, briefs, read, events: d.events.filter((e: any) => e.type === BRIEF_EVENT).map((e: any) => e.payload) };
}

test("质证意见：开工时发一次、只发一次；材料里的姓名是代号；助手读争点时拿到正文与用法", { timeout: 150_000 }, async () => {
  const { briefs, read, events } = await run("V55BRIEF", "cross-exam-opinion", NOTES);
  assert.equal(briefs.length, 1);
  assert.doesNotMatch(briefs[0]!, /周海明/);
  assert.match(briefs[0]!, /经办人〔自然人·/);
  assert.doesNotMatch(briefs[0]!, /docx\.render_report/, "只带律师的原话，不带整段起草规则");
  assert.match(briefs[0]!, /检测连续运行时间四十分钟/);
  assert.equal(events.length, 1);
  assert.match(read, /两个数不可比/);
  assert.match(read, /不是律师的决定/);
});

test("没做成（模型没给正文）当作没有；不是诉讼文书的任务不发这次请求", { timeout: 200_000 }, async () => {
  const a = await run("V55BRIEFNONE", "cross-exam-opinion", null);
  assert.equal(a.briefs.length, 1);
  assert.equal(a.events.length, 0);
  assert.doesNotMatch(a.read, /argument_notes/);
  const b = await run("V55BRIEFOFF", undefined, NOTES);
  assert.equal(b.briefs.length, 0);
  assert.doesNotMatch(b.read, /argument_notes/);
});

test("还没想好：先回“没写好”，想好后再读就有；同一任务不重复发起；失败不抛出", async () => {
  const db = { rows: [] as string[], get: () => (db.rows.length > 0 ? { body: db.rows.at(-1)! } : undefined) };
  let finish!: (t: string) => void;
  let calls = 0;
  const go = () => startBrief("run_wait", () => { calls += 1; return new Promise<string>((r) => (finish = r)); }, (text) => void db.rows.push(text));
  go();
  go();
  assert.equal(calls, 1);
  assert.equal((await readBrief(db as never, "run_wait", 20)).argument_notes_pending, true);
  const later = readBrief(db as never, "run_wait", 5_000);
  finish(NOTES);
  assert.equal((await later).argument_notes, NOTES);
  db.rows.length = 0;
  startBrief("run_fail", () => Promise.reject(new Error("上游断开")), () => assert.fail("失败不该存"));
  assert.deepEqual(await readBrief(db as never, "run_fail", 1_000), {});
  assert.deepEqual(await readBrief(db as never, undefined), {});
});

test("材料移除或因涉密隔离：说理参考一并删掉，读事件、起草、复核都拿不到；正文从不进会同步的事件", { timeout: 200_000 }, async () => {
  for (const how of ["remove", "secret"] as const) {
    const a = await run(`V55BRIEF${how.toUpperCase()}`, "cross-exam-opinion", NOTES);
    const rid = a.d.run.run_id as string;
    assert.equal(a.events[0]?.text, NOTES, "移除之前界面读得到");
    assert.doesNotMatch(tk.kernel.db.all<{ payload: string }>(`SELECT payload FROM run_events WHERE run_id = ? AND type = ?`, [rid, BRIEF_EVENT]).map((r) => r.payload).join(), /不可比/);
    if (how === "remove") await tk.inv("materials.remove", { document_version_id: a.doc.document_version_id });
    else quarantineRows(tk.kernel.db, { document_version_id: a.doc.document_version_id, matter_id: a.matter.matter_id, sha256: "" }, "state_secret_marking");
    const after = (await tk.inv("runs.events", { run_id: rid, limit: 500 })).events.filter((e: any) => e.type === BRIEF_EVENT);
    assert.deepEqual(after.map((e: any) => e.payload.text ?? null), [null]);
    assert.deepEqual(await readBrief(tk.kernel.db, rid, 0), {});
    assert.equal(saveBrief(tk.kernel.db, rid, a.matter.matter_id, [a.doc.document_version_id], "迟到的说理"), false, "隔离之后才想好的不存");
  }
});

test("材料超长按份数均分并写明没给全", () => {
  const u = briefMessages({ stance: "被告", jurisdiction: "内地", asOf: "2026-11-09", goal: "质证", materials: [{ filename: "甲", text: "字".repeat(80_000) }, { filename: "乙", text: "短" }] })[1]!.content;
  assert.match(u, /以下 30000 字未提供，不要推断/);
});

test("复核人拿到说理参考：对照哪条有力的理由没用上、哪条不该写的写进了正文；没有的不出现这一节", () => {
  const base = { kind: "pleading" as const, stance: "原告", jurisdiction: "内地", asOf: "2026-09-16", goal: "起草代理词", materials: [], docs: [{ filename: "代理词.docx", text: "正文" }] };
  const u = reviewMessages({ ...base, argumentNotes: NOTES })[1]!.content;
  assert.match(u, /【说理参考】[\s\S]*两个数不可比/);
  assert.match(u, /没有用上的理由/);
  assert.doesNotMatch(reviewMessages(base)[1]!.content, /【说理参考】/);
});

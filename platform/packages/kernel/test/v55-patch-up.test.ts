/**
 * V55 补改一次（真实任务 m07：七条必须改落实了六条，第六条表格里漏改一列，任务停在“部分完成”，漏的一格留给律师自己改）。
 * - 修改轮漏了：回看判没落实 → 交回同一会话只补这一处 → 改到了，任务成功，《独立复核意见》写的是补改后的结论；
 * - 修改轮新带进来夹杂的英文与重复句：系统重新核对出来，同样交回补改；
 * - 补改仍没改：部分完成，只补一次，不来回。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-patch-up-secret-0123456789abcdef";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { importBytes, makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { leftoverWording } from "../src/services/deliverable-check.ts";
import { repeatIssues } from "../src/services/repeat-check.ts";

let tk: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_v55-patch-up" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "on", ZR_REVIEW_LIMIT_MS: "20000", ZR_REVIEW_FIX_LIMIT_MS: "20000", ZR_REVIEW_RETRY_WAIT_MS: "0" }, "v55-patch-up");
});
after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

type Msg = { role?: string; tool_call_id?: string; content?: unknown };
const BAD = "第一段违约金：810,000×0.0005×22＝9,910 元。";
const GOOD = "第一段违约金：810,000×0.0005×22＝8,910 元。";
const MIXED = "第一段违约金：810,000×0.0005×22＝8,910 元，对应的 evidence，见收款记录。";
type Mode = "late" | "never" | "mixed" | "down";

function script(marker: string, mode: Mode, asks: string[]) {
  return (body: Record<string, unknown>) => {
    const ms = (Array.isArray(body.messages) ? body.messages : []) as Msg[];
    const sys = ms.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    if (sys.includes("现在独立复核")) return { content: mode === "down" ? "【1】违约金测算说明·一、测算｜没有写明违约金起算日的事实依据｜收款记录｜补一句起算日依据｜必须改" : "未发现实质问题。" };
    const users = ms.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content ?? ""));
    if (mode === "down" && (users[0] ?? "").includes("你标为“必须改”的意见")) return { content: "" }; // 回看一直没有答复
    if (!(users[0] ?? "").includes(marker)) return null;
    const done = (id: string) => ms.some((m) => m.role === "tool" && m.tool_call_id === id);
    const cur = [...users].reverse().find((u) => /【独立复核】|【补改】/.test(u)) ?? "";
    if (!done("r1")) return { toolCalls: [{ id: "r1", name: "mcp__legal__docx_render_report", args: { title: "违约金测算说明", sections: [{ heading: "一、测算", paragraphs: [BAD, "本金余额 310,000 元。"] }] } }] };
    if (!cur) return { content: "已出具《违约金测算说明》。" };
    if (!asks.includes(cur)) asks.push(cur);
    const id = /成果编号 (artv_[0-9a-f-]+)/.exec(cur)?.[1];
    const patchUp = cur.includes("【补改】");
    const edit = (cid: string, anchor: string, text: string) => (done(cid) ? null : { toolCalls: [{ id: cid, name: "mcp__legal__docx_edit_draft", args: { artifact_version_id: id, patches: [{ anchor, proposed_text: text }] } }] });
    const call = (mode === "late" || mode === "down") && patchUp ? edit("e2", BAD, GOOD) : mode === "mixed" ? (patchUp ? edit("e2", MIXED, GOOD) : edit("e1", BAD, MIXED)) : null;
    return call ?? { content: `独立复核处理情况：\n1｜${patchUp ? "补改已处理" : "已改"}` };
  };
}

async function run(marker: string, mode: Mode) {
  const asks: string[] = [];
  cloud.model.script = script(marker, mode, asks);
  const { matter } = await tk.inv("matters.create", { title: `补改 ${marker}`, stance: "卖方", basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同第 1 条", model_endpoint: "standard" });
  const doc = await importBytes(tk.inv, matter.matter_id, "收款记录.txt", Buffer.from("验收款 810,000 元；2025-12-26 收 300,000 元；2026-03-10 收 200,000 元。违约金每日万分之五。第一段 8,910 元。", "utf8"), "text/plain");
  const est = await tk.inv("runs.estimate", { matter_id: matter.matter_id, scenario: "a1.agent_task", document_version_ids: [doc.document_version_id] });
  const r = await tk.inv("runs.start", { matter_id: matter.matter_id, estimate_id: est.estimate_id, idempotency_key: `${marker}-${Date.now()}`, goal: `${marker} 测算逾期违约金并出一份测算说明`, document_version_ids: [doc.document_version_id], skill: "client-advice", mode: "default", plan_first: false });
  const d = await waitRun(tk.inv, r.run_id, 120_000);
  const note = tk.kernel.db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE run_id = ? AND kind = 'a1_review_note' ORDER BY created_at DESC, version DESC LIMIT 1`, [r.run_id])!;
  return { d, asks, note: tk.kernel.blobs.read(note.storage_uri).toString("utf8"), of: (type: string) => d.events.filter((e: any) => e.type === type).map((e: any) => e.payload) };
}

test("修改轮漏改：只把没落实的一条交回补改，改到了任务成功，复核意见写补改后的结论", { timeout: 150_000 }, async () => {
  const { d, asks, note, of } = await run("V55LATE", "late");
  assert.equal(d.run.status, "succeeded", JSON.stringify(d.events.map((e: any) => e.type)));
  assert.equal(asks.length, 2);
  assert.match(asks[1]!, /【补改】/);
  assert.match(asks[1]!, /回看：系统重新核对：这处不一致还在最新版文件里/);
  assert.deepEqual(of("review.followup").map((p: any) => p.open), [[1], []]);
  assert.equal(of("review.fix_started").length, 2);
  assert.equal(of("review.fix_started")[1].patch_up, true);
  assert.match(note, /1 \| 已落实/);
});

test("回看时 AI 服务没有答复：程序自己查得出的照样交回补改；没核对成的照实写，不当成已落实（第 28 轮真实任务）", { timeout: 150_000 }, async () => {
  const { d, asks, note, of } = await run("V55DOWN", "down");
  assert.equal(d.run.status, "succeeded", JSON.stringify(of("review.followup")));
  assert.equal(asks.length, 2, "算错的一条交回了补改");
  assert.match(asks[1]!, /【补改】/);
  assert.doesNotMatch(asks[1]!, /起算日/, "没核对成的不算没落实，不交回去改");
  const [first, second] = of("review.followup");
  assert.deepEqual([first.failed, first.open, first.unknown], [true, [2], [1]]);
  assert.deepEqual([second.failed, second.open, second.unknown], [undefined, [], [1]]);
  assert.match(JSON.stringify(of("run.succeeded")), /第 1 条的处理结果没有核对出来/);
  assert.match(note, /2 \| 已落实/);
  const art = tk.kernel.db.get<{ id: string }>(`SELECT artifact_version_id AS id FROM artifact_versions WHERE run_id = ? AND filename LIKE '%.docx' ORDER BY version DESC LIMIT 1`, [d.run.run_id])!.id;
  const reqs = (await tk.inv("drafts.open", { artifact_version_id: art })).requests.filter((x: any) => /起算日/.test(x.text)).map((x: any) => x.text).join("\n");
  assert.match(reqs, /没能回看/);
});

test("修改轮新带进来夹杂的英文：系统核出来，交回补改；改好后任务成功", { timeout: 150_000 }, async () => {
  const { d, asks, note, of } = await run("V55MIXED", "mixed");
  assert.equal(d.run.status, "succeeded", JSON.stringify(of("review.followup")));
  assert.match(asks[1]!, /夹着英文“evidence”/);
  assert.match(note, /2 \| 已落实/, "新编号的一条也写进复核意见");
  assert.match(note, /夹着英文/);
});

test("补改仍没改到：部分完成，不再来回", { timeout: 150_000 }, async () => {
  const { d, asks, of } = await run("V55NEVER", "never");
  assert.equal(d.run.status, "partial");
  assert.equal(asks.length, 2);
  assert.deepEqual(of("review.followup").map((p: any) => p.open), [[1], [1]]);
  assert.match(JSON.stringify(d.events), /第 1 条没有落实到最新版文件/);
});

test("换了几个字的重复：同一段、相邻两段；分段计息与并列的上限不算", () => {
  const p = (...t: string[]) => t.map((text, i) => ({ where: `第 ${i + 1} 段`, text }));
  assert.equal(repeatIssues(p("但已付款总额与是否按约付清到期验收款属于不同事实，不能仅以已付金额认定履行完毕；已付款总额与是否按约履行到期付款义务属于不同事实，不能混同。")).length, 1, "开头多一个“但”也是重复");
  assert.equal(repeatIssues(p("使用合格原纸时，单机连续运行产能不低于18箱/分钟，验收应由买卖双方人员共同在场，产能指标应与测试条件一并理解。", "产能指标须与测试条件完整理解，单机连续运行产能不低于18箱/分钟，验收由买卖双方人员共同在场。")).length, 1);
  assert.equal(repeatIssues(p("担保人赔偿不超过债务人不能清偿部分的二分之一；赔偿不超过债务人不能清偿部分的三分之一。")).length, 0);
  assert.equal(repeatIssues(p("第一批逾期违约金252,000元×0.05%×3日＝378元，第二批逾期违约金411,300元×0.05%×9日＝1,850.85元。")).length, 0);
});

test("夹杂英文：句读前的也认；材料里本来就有的名称不算", () => {
  const s = [{ heading: "一、理由", paragraphs: ["原告未提交足以证明外协必要性的 evidence，现有合同未约定数量。", "双方通过 teamgo，沟通过交期。"] }];
  assert.deepEqual(leftoverWording("民事答辩状", s, (w) => w === "teamgo").map((x) => x.problem.slice(0, 16)), ["正文里夹着英文“evidence”"].map((x) => x.slice(0, 16)));
  const twice = leftoverWording("民事答辩状", [{ heading: "一、付款", paragraphs: ["已付款总额与是否按约付清到期验收款属于不同事实，不能仅以已付金额认定履行完毕；已付款总额与是否按约履行到期付款义务属于不同事实。"] }], () => false);
  assert.deepEqual(twice.map((x) => [/同一件事/.test(x.problem), x.judge ?? false]), [[true, true]], "重复只作提示，由复核人看是不是并列的两件事");
});

test("修改轮把对方一句聊天的回应连引文一起删掉：系统核出来交回补改，补上后任务成功（真实任务 m13）", { timeout: 150_000 }, async () => {
  const marker = "V55LOST";
  const asks: string[] = [];
  const REPLY = "证明目的：2026年5月8日一句只是转述，没有说明具体故障；减价金额按810,000×0.0005×22＝9,910 元计算没有依据。";
  const LOST = "证明目的：该组聊天不能证明设备交付时不合格；减价金额按810,000×0.0005×22＝8,910 元计算没有依据。";
  const BACK = "证明目的：2026年5月8日一句只是转述，没有说明具体故障，该组聊天不能证明设备交付时不合格；减价金额按810,000×0.0005×22＝8,910 元计算没有依据。";
  cloud.model.script = (body: Record<string, unknown>) => {
    const ms = (Array.isArray(body.messages) ? body.messages : []) as Msg[];
    const sys = ms.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    const users = ms.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content ?? ""));
    if (sys.includes("现在独立复核")) return { content: "未发现实质问题。" };
    if ((users[0] ?? "").includes("你标为“必须改”的意见")) return { content: [...users[0]!.matchAll(/【(\d+)】/g)].map((m) => `【${m[1]}】已落实｜已写回应`).join("\n") };
    if (!(users[0] ?? "").includes(marker)) return null;
    const done = (id: string) => ms.some((m) => m.role === "tool" && m.tool_call_id === id);
    const cur = [...users].reverse().find((u) => /【独立复核】|【补改】/.test(u)) ?? "";
    if (!done("r1")) return { toolCalls: [{ id: "r1", name: "mcp__legal__docx_render_report", args: { title: "质证意见", sections: [{ heading: "证据1《微信聊天记录》", paragraphs: ["真实性：对聊天内容的真实性无异议。", REPLY] }] } }] };
    if (!cur) return { content: "已出具《质证意见》。" };
    if (!asks.includes(cur)) asks.push(cur);
    const id = /成果编号 (artv_[0-9a-f-]+)/.exec(cur)?.[1];
    const [cid, anchor, text] = cur.includes("【补改】") ? ["e2", LOST, BACK] : ["e1", REPLY, LOST];
    return done(cid!) ? { content: "独立复核处理情况：\n1｜已改" } : { toolCalls: [{ id: cid!, name: "mcp__legal__docx_edit_draft", args: { artifact_version_id: id, patches: [{ anchor, proposed_text: text }] } }] };
  };
  const { matter } = await tk.inv("matters.create", { title: `补改 ${marker}`, stance: "卖方", basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同" });
  const doc = await importBytes(tk.inv, matter.matter_id, "原告证据清单.txt", Buffer.from("证据1 微信聊天记录截图：2026-05-08 “老板说3号机还是不稳定”。货款 810,000 元。", "utf8"), "text/plain");
  const est = await tk.inv("runs.estimate", { matter_id: matter.matter_id, scenario: "a1.agent_task", document_version_ids: [doc.document_version_id] });
  const r = await tk.inv("runs.start", { matter_id: matter.matter_id, estimate_id: est.estimate_id, idempotency_key: `${marker}-${Date.now()}`, goal: `${marker} 起草质证意见`, document_version_ids: [doc.document_version_id], skill: "cross-exam-opinion", mode: "default", plan_first: false });
  const d = await waitRun(tk.inv, r.run_id, 120_000);
  assert.equal(asks.length, 2, JSON.stringify(d.events.map((e: any) => e.type)));
  assert.doesNotMatch(asks[0]!, /正文没有回应/);
  assert.match(asks[1]!, /正文没有回应：2026-05-08/);
  assert.equal(d.run.status, "succeeded");
});

/**
 * 第 76 批 L-3：修改引入择一冲突——回看不只核“改没改”，还核修改有没有改出相反的前提。
 * - 起诉状原本写“如第1项请求不予支持，则请求……违约金”（定金与违约金择一）；修改轮为落实一条必须改意见重写了第 2 项，
 *   顺手删掉了择一写法，定金与违约金成了并列请求（民法典第五百八十八条第一款只能选择适用）。回看判“已落实”，任务原来记成功；
 *   现在列为“修改引入冲突”交律师判断，不改文字，任务记部分完成，系统核对结论、《独立复核意见》与“还差什么”都写明。
 * - 修改保留了择一写法的，不报，任务照常成功；初稿里本来就并列、不是这一轮改出来的，也不算修改引入。
 * - 接线（L-2）：答辩状同一文件里一处以 2021 版手册为解除依据、另一处写它不作为依据——复核模型没发现，内核并入必须改；
 *   修改轮改成一个口径后内核重跑判落实，任务成功。
 * 模型一律用脚本应答（不是真实模型验收）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b76-introduced-conflict-secret-0123456789";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { importBytes, makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import * as ir from "../src/services/independent-review.ts";

/** 第 76 批新增（改动前不存在：调用即失败，作反向验证）。 */
const introducedConflictSection = (lines: string[]): string => (ir as unknown as { introducedConflictSection: (l: string[]) => string }).introducedConflictSection(lines);

let tk: TestKernel;
let cloud: CloudV0;

before(async () => {
  cloud = await startCloudV0({ tenant: "ten_b76-introduced-conflict" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "on", ZR_REVIEW_LIMIT_MS: "20000", ZR_REVIEW_FIX_LIMIT_MS: "20000", ZR_REVIEW_RETRY_WAIT_MS: "0" }, "b76-introduced-conflict");
});

after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

type Msg = { role?: string; tool_call_id?: string; content?: unknown };
const msgs = (body: Record<string, unknown>): Msg[] => (Array.isArray(body.messages) ? (body.messages as Msg[]) : []);
const REVIEWER = "现在独立复核";
const LOOK_BACK = "逐条核对你标为“必须改”的意见";
type Seen = { review: number; lookBack: number; fixUser: string[] };

const ITEM2_BEFORE = "2. 如第1项请求不予支持，则请求判令被告支付逾期交货违约金5万元；";
const ITEM2_DROPS_ALT = "2. 判令被告按《买卖合同》第8条支付逾期交货违约金5万元；";
const ITEM2_KEEPS_ALT = "2. 如第1项请求不予支持，则请求判令被告按《买卖合同》第8条支付逾期交货违约金5万元；";

/** 起诉状一单：复核提一条必须改（第 2 项没写违约金的合同依据）；初稿第 2 项写 original，修改轮按 replacement 重写第 2 项。 */
function complaintScript(marker: string, seen: Seen, replacement: string, original = ITEM2_BEFORE) {
  return (body: Record<string, unknown>) => {
    const ms = msgs(body);
    const sys = ms.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    if (sys.includes(LOOK_BACK)) {
      seen.lookBack += 1;
      return { content: "【1】已落实｜第 2 项已写明按《买卖合同》第8条" };
    }
    if (sys.includes(REVIEWER)) {
      seen.review += 1;
      return { content: "【1】诉讼请求第 2 项｜违约金请求没有写明合同依据｜《买卖合同》第8条｜写明“按《买卖合同》第8条”｜必须改" };
    }
    const users = ms.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content ?? ""));
    if (!(users[0] ?? "").includes(marker)) return null;
    const done = (id: string) => ms.some((m) => m.role === "tool" && m.tool_call_id === id);
    const cur = [...users].reverse().find((u) => /【独立复核】/.test(u)) ?? users[0]!;
    const render = ms.find((m) => m.role === "tool" && m.tool_call_id === "render_1");
    if (!render) {
      return {
        toolCalls: [{
          id: "render_1",
          name: "mcp__legal__docx_render_report",
          args: {
            title: "民事起诉状",
            sections: [
              { heading: "诉讼请求", paragraphs: ["1. 判令被告双倍返还定金20万元；", original, "3. 本案诉讼费用由被告承担。"] },
              { heading: "事实与理由", paragraphs: ["原告与被告签订《买卖合同》，原告已付定金10万元。被告逾期交货，按合同第8条应付违约金5万元。"] },
            ],
          },
        }],
      };
    }
    if (!cur.includes("【独立复核】")) return { content: "已起草《民事起诉状》。" };
    seen.fixUser.push(cur);
    if (!done("edit_1")) {
      const id = /《民事起诉状\.docx》——用 docx\.edit_draft，成果编号 (artv_[0-9a-f-]+)/.exec(cur.replace(/\\"/g, '"'))?.[1] ?? /artv_[0-9a-f-]+/.exec(JSON.stringify(render.content ?? ""))?.[0];
      return { toolCalls: [{ id: "edit_1", name: "mcp__legal__docx_edit_draft", args: { artifact_version_id: id, patches: [{ anchor: original, proposed_text: replacement }] } }] };
    }
    return { content: "已按独立复核意见改正。\n\n独立复核处理情况：\n1｜已改（第 2 项写明按《买卖合同》第8条）" };
  };
}

async function newMatter(title: string, material: string) {
  const { matter } = await tk.inv("matters.create", { title, stance: "原告", basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同第 9 条", model_endpoint: "standard" });
  const doc = await importBytes(tk.inv, matter.matter_id, "案情.txt", Buffer.from(material, "utf8"), "text/plain");
  return { matter, doc };
}

async function start(matterId: string, docId: string, goal: string) {
  const est = await tk.inv("runs.estimate", { matter_id: matterId, scenario: "a1.agent_task", document_version_ids: [docId] });
  const r = await tk.inv("runs.start", { matter_id: matterId, estimate_id: est.estimate_id, idempotency_key: `b76-${Date.now()}-${Math.random()}`, goal, document_version_ids: [docId], skill: "client-advice", mode: "default", plan_first: false });
  return waitRun(tk.inv, r.run_id, 120_000);
}

const types = (d: any) => d.events.map((e: any) => e.type);
const payload = (d: any, type: string) => d.events.find((e: any) => e.type === type)?.payload;
const latestText = (runId: string, kinds: string) => {
  const row = tk.kernel.db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE run_id = ? AND kind IN (${kinds}) ORDER BY created_at DESC, version DESC LIMIT 1`, [runId]);
  return row ? tk.kernel.blobs.read(row.storage_uri).toString("utf8") : "";
};
const COMPLAINT_MATERIAL = "原告与被告签订买卖合同，原告已付定金10万元，被告应双倍返还20万元。被告逾期交货，按合同第8条违约金5万元。";

test("修改引入择一冲突：修改轮重写第 2 项删掉了“如第1项不予支持，则……”，定金与违约金成了并列请求——回看判已落实，仍列为修改引入冲突、任务部分完成，文字不改", { timeout: 150_000 }, async () => {
  const seen: Seen = { review: 0, lookBack: 0, fixUser: [] };
  cloud.model.script = complaintScript("B76INTRO", seen, ITEM2_DROPS_ALT);
  const { matter, doc } = await newMatter("修改引入冲突", COMPLAINT_MATERIAL);
  const done = await start(matter.matter_id, doc.document_version_id, "B76INTRO 起草民事起诉状");
  assert.equal(seen.review, 1);
  assert.equal(seen.lookBack, 1, "模型回看照常做了");
  assert.equal(done.run.status, "partial", JSON.stringify(types(done)));
  const fu = payload(done, "review.followup");
  assert.deepEqual([fu.done, fu.open, fu.introduced_conflicts], [1, [], 1], JSON.stringify(fu));
  // 最终答复最前面的系统核对结论写明修改引入的冲突、交律师判断
  const reply = latestText(done.run.run_id, "'a1_agent_draft','a1_agent_draft_partial'");
  assert.match(reply, /^> \*\*系统核对\*\*：修改引入冲突（交你判断，系统没有改动文字）/);
  assert.match(reply, /《民事起诉状\.docx》诉讼请求第 1 段、诉讼请求第 2 段/);
  assert.match(reply, /定金与违约金只能选择适用（民法典第五百八十八条第一款）/);
  // 《独立复核意见》回看之后另列一节
  const note = latestText(done.run.run_id, "'a1_review_note'");
  assert.match(note, /## 回看：必须改的意见是否落到了文件里/);
  assert.match(note, /## 修改引入冲突（交律师判断）\n\n对照修改轮开始之前的版本/);
  // “还差什么”
  assert.match(JSON.stringify(done.events), /修改引入冲突 1 处（交你判断，系统没有改动文字）/);
  // 文字没被系统改：最新版第 2 项就是修改轮写的那句
  const latestDocx = tk.kernel.db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE run_id = ? AND filename = '民事起诉状.docx' ORDER BY created_at DESC, version DESC LIMIT 1`, [done.run.run_id]);
  const { sectionsOfDocx } = await import("../src/tools/tools/edit-draft.ts");
  const secs = sectionsOfDocx(tk.kernel.blobs.read(latestDocx!.storage_uri)).sections;
  assert.ok(secs.some((s) => (s.paragraphs ?? []).includes(ITEM2_DROPS_ALT)), JSON.stringify(secs));
});

test("修改引入择一冲突：修改保留了择一写法——不报，任务照常成功", { timeout: 150_000 }, async () => {
  const seen: Seen = { review: 0, lookBack: 0, fixUser: [] };
  cloud.model.script = complaintScript("B76KEEP", seen, ITEM2_KEEPS_ALT);
  const { matter, doc } = await newMatter("修改保留择一", COMPLAINT_MATERIAL);
  const done = await start(matter.matter_id, doc.document_version_id, "B76KEEP 起草民事起诉状");
  assert.equal(done.run.status, "succeeded", JSON.stringify(types(done)));
  const fu = payload(done, "review.followup");
  assert.equal(fu.introduced_conflicts, undefined, JSON.stringify(fu));
  assert.doesNotMatch(latestText(done.run.run_id, "'a1_review_note'"), /修改引入冲突/);
});

test("修改引入择一冲突：初稿里已经并列（不是这一轮改出来的）——不算修改引入，不报", { timeout: 150_000 }, async () => {
  const seen: Seen = { review: 0, lookBack: 0, fixUser: [] };
  cloud.model.script = complaintScript("B76PRE", seen, ITEM2_DROPS_ALT, "2. 判令被告支付逾期交货违约金5万元；");
  const { matter, doc } = await newMatter("初稿已并列", COMPLAINT_MATERIAL);
  const done = await start(matter.matter_id, doc.document_version_id, "B76PRE 起草民事起诉状");
  assert.equal(seen.lookBack, 1);
  const fu = payload(done, "review.followup");
  assert.equal(fu.introduced_conflicts, undefined, JSON.stringify(fu));
  assert.doesNotMatch(latestText(done.run.run_id, "'a1_review_note'"), /修改引入冲突/);
  assert.equal(done.run.status, "succeeded", JSON.stringify(types(done)));
});

test("修改引入择一冲突：《独立复核意见》里的一节——没有就不写，有就逐条编号", () => {
  assert.equal(introducedConflictSection([]), "");
  const s = introducedConflictSection(["《民事起诉状.docx》诉讼请求第 1 段、诉讼请求第 2 段“……”——定金与违约金只能选择适用"]);
  assert.match(s, /^\n## 修改引入冲突（交律师判断）/);
  assert.match(s, /\n1\. 《民事起诉状\.docx》/);
});

test("同依据多处不一致（接线）：答辩状一处以 2021 版手册为解除依据、另一处写它不作为依据——复核模型没发现，内核并入必须改；改成一个口径后内核重跑判落实，任务成功", { timeout: 150_000 }, async () => {
  const M = "B76SELF";
  const NEG = "二、《员工手册（2021版）》已于2023年废止，不作为本案依据。";
  const seen: Seen = { review: 0, lookBack: 0, fixUser: [] };
  cloud.model.script = (body) => {
    const ms = msgs(body);
    const sys = ms.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    if (sys.includes(LOOK_BACK)) {
      seen.lookBack += 1;
      return { content: "【1】已落实｜已改" };
    }
    if (sys.includes(REVIEWER)) {
      seen.review += 1;
      return { content: "未发现实质问题。" };
    }
    const users = ms.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content ?? ""));
    if (!(users[0] ?? "").includes(M)) return null;
    const done = (id: string) => ms.some((m) => m.role === "tool" && m.tool_call_id === id);
    const cur = [...users].reverse().find((u) => /【独立复核】/.test(u)) ?? users[0]!;
    const render = ms.find((m) => m.role === "tool" && m.tool_call_id === "render_1");
    if (!render) {
      return { toolCalls: [{ id: "render_1", name: "mcp__legal__docx_render_report", args: { title: "劳动仲裁答辩书", sections: [{ heading: "答辩意见", paragraphs: ["一、答辩人以《员工手册（2021版）》第5.3条为解除依据，申请人连续旷工三日，符合该条规定的解除条件。", NEG] }] } }] };
    }
    if (!cur.includes("【独立复核】")) return { content: "已起草《劳动仲裁答辩书》。" };
    seen.fixUser.push(cur);
    if (!done("edit_1")) {
      const id = /artv_[0-9a-f-]+/.exec(JSON.stringify(render.content ?? ""))?.[0];
      return { toolCalls: [{ id: "edit_1", name: "mcp__legal__docx_edit_draft", args: { artifact_version_id: id, patches: [{ anchor: NEG, proposed_text: "二、申请人对连续三日未到岗的事实没有异议。" }] } }] };
    }
    return { content: "已按独立复核意见改正。\n\n独立复核处理情况：\n1｜已改（删去“不作为本案依据”的说法）" };
  };
  const { matter, doc } = await newMatter("同文书口径", "申请人2026年8月17日至19日连续三日未到岗。公司2021版员工手册第5.3条规定连续旷工3日以上属严重违纪。");
  const done = await start(matter.matter_id, doc.document_version_id, `${M} 起草劳动仲裁答辩书`);
  assert.equal(done.run.status, "succeeded", JSON.stringify(types(done)));
  const completed = payload(done, "review.completed");
  const item = (completed.items as any[]).find((i) => /同一份文件里口径不一/.test(i.problem));
  assert.ok(item, JSON.stringify(completed));
  assert.equal(completed.must >= 1, true);
  assert.match(seen.fixUser[0] ?? "", /同一份文件里口径不一/);
  assert.equal(seen.lookBack, 0, "机器核对的意见由内核重跑，不调模型回看");
  const fu = payload(done, "review.followup");
  assert.deepEqual([fu.open, fu.machine], [[], completed.machine], JSON.stringify(fu));
});

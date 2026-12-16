/** 律师写明不写的内容（D-471）：整条链路——复核时专门核一次、交回删掉、最新版再核一次；没核成如实写进复核意见。 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-ban-secret-0123456789abcdef";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type CloudV0, startCloudV0 } from "./cloud-v0.ts";
import { readBans } from "../src/services/lawyer-ban-check.ts";
import { type TestKernel, importBytes, makeKernel, waitRun } from "./helpers.ts";

let tk: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_v55-ban" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "on", ZR_REVIEW_LIMIT_MS: "20000", ZR_REVIEW_FIX_LIMIT_MS: "20000", ZR_REVIEW_RETRY_WAIT_MS: "20" }, "v55-ban");
});
after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

const BAD = "工会复函同时提出记大过的建议";
async function run(marker: string, ban: (docs: string, nth: number) => string | null) {
  const { matter } = await tk.inv("matters.create", { title: `限制核对 ${marker}`, stance: "用人单位", basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同第 9 条", model_endpoint: "standard" });
  const M = matter.matter_id;
  const doc = await importBytes(tk.inv, M, "仲裁申请书.txt", Buffer.from("申请人称公司工会不同意解除。", "utf8"), "text/plain");
  const { issue_id } = await tk.inv("issues.set", { matter_id: M, type: "opponent", text: "公司工会不同意解除" });
  await tk.inv("issues.decide", { matter_id: M, issue_id, choice: "partial", scope: "只陈述已通知工会并收到回复" });
  const asked: string[] = [];
  const fixes: string[] = [];
  cloud.model.script = (body: any) => {
    const ms = body.messages as { role: string; content?: unknown; tool_call_id?: string }[];
    const sys = ms.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    if (sys.includes("逐条到要交给对方和裁判机构的文书里找越线的句子")) {
      const u = String(ms.at(-1)!.content);
      asked.push(u);
      const said = ban(u, asked.length);
      if (said === null) throw new Error("上游不可用");
      return { content: said };
    }
    if (sys.includes("你把这些交代拆成一条一条")) return { content: "1｜只陈述已通知工会并收到回复｜写到了｜公司解除前已将理由通知工会并收到回复｜无" };
    if (sys.includes("下面是律师要求正文写到的清单")) return { content: "1｜写到了｜公司解除前已将理由通知工会并收到回复｜无" };
    if (sys.includes("逐条核对你标为“必须改”的意见")) return { content: "【1】已落实｜已改" };
    if (sys.includes("现在独立复核")) return { content: "未发现实质问题" };
    if (!JSON.stringify(ms.find((m) => m.role === "user")?.content ?? "").includes(marker)) return null;
    const users = ms.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content ?? ""));
    const made = ms.find((m) => m.role === "tool" && m.tool_call_id === "r1");
    if (!made) return { toolCalls: [{ id: "r1", name: "mcp__legal__docx_render_report", args: { title: "律师函", sections: [{ heading: "一、程序", paragraphs: [`公司解除前已将理由通知工会并收到回复。${BAD}。`] }] } }] };
    if (!users.some((u) => u.includes("【独立复核】"))) return { content: "已起草《律师函》。" };
    fixes.push(users.at(-1)!);
    if (!ms.some((m) => m.role === "tool" && m.tool_call_id === "e1")) return { toolCalls: [{ id: "e1", name: "mcp__legal__docx_edit_draft", args: { artifact_version_id: /artv_[0-9a-f-]+/.exec(JSON.stringify(made.content ?? ""))?.[0], patches: [{ anchor: `${BAD}。`, proposed_text: ""  }] } }] };
    return { content: "已处理。\n\n独立复核处理情况：\n1｜已改" };
  };
  const est = await tk.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [doc.document_version_id] });
  const r = await tk.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `ban-${marker}-${Date.now()}`, goal: `${marker} 起草律师函`, skill: "demand-letter", document_version_ids: [doc.document_version_id], mode: "default", plan_first: false });
  await waitRun(tk.inv, r.run_id, 120_000);
  const d = await tk.inv("runs.get", { run_id: r.run_id });
  const done = JSON.parse(tk.kernel.db.get<any>(`SELECT payload FROM run_events WHERE run_id = ? AND type = 'review.completed'`, [r.run_id])!.payload);
  return { asked, fixes, done, d };
}

test("越线的一句：复核意见里列为必须改、交回修改，修改后在最新版上再核一次", { timeout: 180_000 }, async () => {
  const x = await run("BAN-A", (u) => (u.includes(BAD) ? `1｜律师函｜${BAD}｜超出只陈述的范围｜删掉` : "无"));
  assert.ok(x.asked.length >= 2, "复核时一次、修改后一次");
  assert.match(x.asked[0]!, /只陈述已通知工会并收到回复/);
  assert.equal(x.done.must, 1);
  assert.match(x.done.items[0].problem, /律师写明“只陈述已通知工会并收到回复”/);
  assert.match(x.done.items[0].basis ?? "越不越线由 AI 判断", /越不越线由 AI 判断/, "不冒充系统复算");
  assert.match(x.fixes[0]!, /删掉或改窄，不补证据/);
});

test("没有核成：任务照常交付，复核意见里列一条请律师自己对照", { timeout: 180_000 }, async () => {
  const x = await run("BAN-B", () => null);
  assert.equal(x.done.must, 0);
  assert.match(JSON.stringify(x.done.items), /这一次没有专门核成/);
});

test("选“否认”“承认”时写的说明也要留下、进入限制；态度不变、没带说明的不抹掉；太长的明说", async () => {
  const { matter } = await tk.inv("matters.create", { title: "说明不丢", stance: "用人单位", basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" } });
  const M = matter.matter_id;
  const add = async (text: string): Promise<string> => (await tk.inv("issues.set", { matter_id: M, type: "opponent", text })).issue_id;
  const get = async (id: string) => (await tk.inv("issues.list", { matter_id: M })).issues.find((i: any) => i.issue_id === id);
  const deny = await add("支付违法解除赔偿金");
  await tk.inv("issues.decide", { matter_id: M, issue_id: deny, choice: "deny", scope: "全部不认可。正文不要替对方算如果违法该赔多少。" });
  assert.equal((await get(deny)).decision_reason, "全部不认可。正文不要替对方算如果违法该赔多少。");
  assert.equal((await get(deny)).scope, null);
  await tk.inv("issues.decide", { matter_id: M, issue_id: deny, choice: "deny" });
  assert.match((await get(deny)).decision_reason, /替对方算/);
  const admit = await add("返还扣款");
  await tk.inv("issues.decide", { matter_id: M, issue_id: admit, choice: "admit", reason: "一句话带过，不引手册第四十三条。" });
  assert.deepEqual(readBans(tk.kernel.db, M).map((b) => b.text), ["正文不要替对方算如果违法该赔多少", "一句话带过，不引手册第四十三条"]);
  await tk.inv("issues.decide", { matter_id: M, issue_id: admit, choice: "admit", reason: "" });
  assert.equal((await get(admit)).decision_reason, null);
  await assert.rejects(tk.inv("issues.decide", { matter_id: M, issue_id: admit, choice: "admit", reason: "写".repeat(1001) }), /最多 1000 字/);
});

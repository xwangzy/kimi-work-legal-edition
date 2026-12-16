/**
 * V55 分析台二期：后台读材料、证据、要件与证明、事实状态、下一步、风险评估；以及任务里的 materials.digest（代替引擎子任务）。
 * 模型请求全部经真实出站闸门。人名、公司名、案情全部虚构。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-analysis-secret-0123456789abcdef";
import { recordBlock } from "../src/services/matter-record.ts";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { projectDocx } from "@zr-legal/docx-engine";
import { makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { newMatter, until } from "./v55-helpers.ts";
import { jsonOf, partsOf, READ_CHARS, READ_PARTS, takePart, writesOdds } from "../src/services/analysis.ts";
import { guessCaseType, packClaimFor, PACKS } from "../src/services/case-packs.ts";

const SLUG = "v55-analysis";
let k: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: `ten_${SLUG}` });
  k = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off" }, SLUG);
});
after(async () => {
  await k.kernel.close();
  await cloud.close();
});
const put = async (M: string, name: string, text: string): Promise<string> => (await k.inv("materials.import", { matter_id: M, filename: name, data_base64: Buffer.from(text).toString("base64"), mime: "text/plain" })).document_version_id;
const userOf = (body: any): string => String(body.messages.findLast((m: any) => m.role === "user")?.content ?? "");
const reads = (body: any): boolean => JSON.stringify(body.messages[0] ?? "").includes("只读给你的这一份");

/** 把材料第一行当成要点与摘句的模型。 */
const reader = (over: (line: string, body: any) => Record<string, unknown> = () => ({})) => (body: any) => {
  if (!reads(body)) return null;
  const text = /<材料>\n([\s\S]*)\n<\/材料>/.exec(userOf(body))![1]!;
  const line = text.split("\n").find((x) => x.trim())!.trim();
  return { content: "```json\n" + JSON.stringify({ doc_type: "送货单", gist: line, points: [{ text: line, quote: line.slice(0, 40), on: "2024-04-20" }, { text: "原告已全部交付", quote: "这句原文里没有", on: "2024-05-01" }], unclear: [], purpose: "证明交付数量", original: "copy", nature: "first", link: "direct", form: "没有盖章", ...over(line, body) }) + "\n```" };
};

test("后台读材料：摘句逐字核对、真名不出门、带日期的进时间线；读过的不再读", { timeout: 60_000 }, async () => {
  const M = await newMatter(k, { client_name: "柏青禾", counterparty: "石桥重工有限公司" });
  const a = await put(M, "送货单.txt", "2024年4月20日 石桥重工有限公司向柏青禾交付第一批货物六十件，签收人欧阳明远。\n备注：第二批未到。");
  const b = await put(M, "催告函.txt", "2024年5月8日 柏青禾致函石桥重工有限公司，指出第二批货物没有送到。");
  const sent: string[] = [];
  cloud.model.script = (body: any) => {
    if (reads(body)) sent.push(JSON.stringify(body));
    return reader()(body);
  };
  let v = await k.inv("analysis.view", { matter_id: M });
  assert.deepEqual([v.unread.sort(), v.reading, v.case.read_ahead], [[a, b].sort(), [], false], "没有律所缺省时不自动读");
  v = await k.inv("analysis.read", { matter_id: M });
  assert.equal(v.reading.length, 2);
  await until(async () => (await k.inv("analysis.view", { matter_id: M })).reading.length === 0);
  v = await k.inv("analysis.view", { matter_id: M });
  const e = v.evidence.find((x: any) => x.document_version_id === a);
  assert.deepEqual(v.failed, {});
  assert.match(e.digest.points[0].text, /石桥重工有限公司向柏青禾交付/, "落库的是真名");
  assert.deepEqual(e.digest.points.map((p: any) => p.located), [true, false], "原文里没有的摘句如实标出");
  assert.deepEqual([e.purpose, e.original, e.form, e.ai], ["证明交付数量", "copy", "没有盖章", true]);
  assert.equal(sent.length, 2);
  for (const s of sent) for (const name of ["柏青禾", "欧阳明远"]) assert.equal(s.includes(name), false, `${name} 没有明文发出`);
  const facts = (await k.inv("facts.list", { matter_id: M })).facts;
  assert.equal(facts.length, 2, "只有原文里找得到的进时间线");
  assert.ok(facts.every((f: any) => f.status === "proposed" && f.anchor_status === "located" && f.run_id === null));
  await k.inv("analysis.read", { matter_id: M });
  await until(async () => (await k.inv("analysis.view", { matter_id: M })).reading.length === 0);
  assert.equal(sent.length, 2, "读过的不再花钱");
  assert.equal(k.kernel.db.get<any>(`SELECT COUNT(*) AS n FROM short_tasks WHERE matter_id = ? AND kind = 'analysis' AND status = 'done'`, [M])!.n, 2, "每份一条登记，费用记在本事项");
});

test("先读一份建立缓存，再并行其余；停止之后不落库；没有 AI 依据的读不了", { timeout: 60_000 }, async () => {
  const M = await newMatter(k);
  for (let i = 0; i < 9; i++) await put(M, `单据${i}.txt`, `第${i}号单据：交付钢板${i + 1}吨，双方签字。`);
  let live = 0;
  let peak = 0;
  let firstDone = false;
  let beforeFirst = 0;
  cloud.model.script = async (body: any) => {
    if (!reads(body)) return null;
    if (!firstDone) beforeFirst += 1;
    live += 1;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 80));
    live -= 1;
    firstDone = true;
    return reader()(body);
  };
  await k.inv("analysis.read", { matter_id: M });
  await until(async () => (await k.inv("analysis.view", { matter_id: M })).reading.length === 0);
  assert.equal(beforeFirst, 1, "第一份读完之前没有别的请求");
  assert.ok(peak > 1 && peak <= 6, `并行 ${peak}`);
  const N = await newMatter(k);
  await put(N, "长材料.txt", "双方于2024年签订合同，约定分三批交货。");
  cloud.model.script = async (body: any) => {
    await new Promise((r) => setTimeout(r, 400));
    return reader()(body);
  };
  await k.inv("analysis.read", { matter_id: N });
  await k.inv("analysis.stop", { matter_id: N });
  await until(async () => (await k.inv("analysis.view", { matter_id: N })).reading.length === 0);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await k.inv("analysis.view", { matter_id: N })).evidence[0].digest, null);
  const X = (await k.inv("matters.create", { title: "没有依据（虚构）", stance: "被告" })).matter.matter_id;
  await put(X, "单据.txt", "交付钢板两吨，双方签字确认。");
  await assert.rejects(k.inv("analysis.read", { matter_id: X }), /还没有记录 AI 使用依据/);
});

async function withIssues(): Promise<{ M: string; docs: string[]; ours: string; opp: string }> {
  const M = await newMatter(k, { client_name: "柏青禾", counterparty: "石桥重工有限公司" });
  const docs = [await put(M, "送货单.txt", "2024年4月20日交付第一批货物六十件，签收人欧阳明远。"), await put(M, "回单.txt", "2024年6月1日付款一百二十万元，附言货款。")];
  cloud.model.script = reader();
  await k.inv("analysis.read", { matter_id: M });
  await until(async () => (await k.inv("analysis.view", { matter_id: M })).reading.length === 0);
  await k.inv("issues.set", { matter_id: M, type: "opponent", text: "请求支付剩余货款八十万元" });
  await k.inv("issues.set", { matter_id: M, type: "ours", text: "已支付一百二十万元，不再欠款" });
  const is = (await k.inv("issues.list", { matter_id: M })).issues;
  return { M, docs, opp: is.find((x: any) => x.type === "opponent").issue_id, ours: is.find((x: any) => x.type === "ours").issue_id };
}

test("要件与证明：按案件类型列出、举证责任随我方地位、没有证据不能标“在手”、缺口变成下一步", { timeout: 60_000 }, async () => {
  const { M, docs, opp, ours } = await withIssues();
  let v = await k.inv("analysis.view", { matter_id: M });
  assert.equal(v.case.guess, "sale", "按名称给建议，不替律师定");
  await assert.rejects(k.inv("analysis.seed", { matter_id: M }), /还没有要件清单/);
  await k.inv("analysis.case", { matter_id: M, case_type: "sale" });
  v = await k.inv("analysis.seed", { matter_id: M });
  const of = (i: string) => v.elements.filter((e: any) => e.issue_id === i);
  assert.deepEqual([of(opp).length, of(ours).length], [4, 2]);
  assert.ok(of(opp).every((e: any) => e.burden === "them"), "对方的请求由对方举证");
  assert.ok(of(ours).every((e: any) => e.burden === "us"), "我方的付款抗辩由我方举证");
  assert.ok(v.elements.every((e: any) => e.state === "none" && e.ai && e.from_list), "来源写明是清单，不说成 AI 列的");
  assert.equal(v.steps.length, 2, "只把我方要证明的列进下一步");
  assert.match(v.steps[0].how, /律师调查令/);
  const el = of(ours)[0];
  v = await k.inv("analysis.element", { matter_id: M, element_id: el.element_id, state: "in_hand" });
  assert.equal(v.elements.find((e: any) => e.element_id === el.element_id).state, "none", "一份证据都没勾的不能标在手");
  v = await k.inv("analysis.element", { matter_id: M, element_id: el.element_id, evidence: [docs[1]], state: "in_hand" });
  assert.deepEqual(Object.fromEntries(Object.entries(v.elements.find((e: any) => e.element_id === el.element_id)).filter(([x]) => ["state", "ai"].includes(x))), { state: "in_hand", ai: false });
  await assert.rejects(k.inv("analysis.element", { matter_id: M, element_id: of(ours)[1].element_id, state: "exempt" }), /为什么/);
  // 再点一次清单：已经有要件的争点不动
  const n = v.elements.length;
  v = await k.inv("analysis.seed", { matter_id: M });
  assert.deepEqual([v.seeded.added, v.elements.length], [0, n]);
  // 材料移走以后，靠它的要件回到“没有证据”
  k.kernel.db.run(`UPDATE document_versions SET quarantined_at = ? WHERE document_version_id = ?`, [new Date().toISOString(), docs[1]]);
  v = await k.inv("analysis.view", { matter_id: M });
  assert.equal(v.elements.find((e: any) => e.element_id === el.element_id).state, "none");
});

test("让 AI 整理：只认给出的编号、不动律师定过的、没有依据的“不用证明”不收", { timeout: 60_000 }, async () => {
  const { M, docs, opp, ours } = await withIssues();
  await k.inv("analysis.case", { matter_id: M, case_type: "sale" });
  let v = await k.inv("analysis.seed", { matter_id: M });
  const mine = v.elements.find((e: any) => e.issue_id === ours);
  await k.inv("analysis.element", { matter_id: M, element_id: mine.element_id, evidence: [docs[1]], state: "weak", gap: "附言只写货款" });
  const f0 = (await k.inv("facts.list", { matter_id: M })).facts;
  await k.inv("analysis.fact", { matter_id: M, fact_id: f0[0].fact_id, stance: "admitted" });
  let asked = "";
  cloud.model.script = (body: any) => {
    if (!JSON.stringify(body.messages[0]).includes("整理案件的证明情况")) return null;
    asked = userOf(body);
    const ls = [...asked.matchAll(/^(L\d+)（/gm)].map((m) => m[1]);
    return { content: JSON.stringify({ elements: ls.map((id, i) => (i === 0 ? { id, evidence: ["E1", "E99"], state: "in_hand", gap: "" } : { id, evidence: [], state: "exempt", gap: "" })), new_elements: [{ issue: "A1", text: "不该加的", burden: "us", evidence: [], state: "none" }], facts: [{ id: "F1", stance: "denied", issues: ["A1", "A9"] }] }) };
  };
  v = await k.inv("analysis.arrange", { matter_id: M });
  for (const name of ["柏青禾", "欧阳明远"]) assert.equal(asked.includes(name), false);
  assert.equal(v.arranged.added, 0, "已经有要件的争点不再加");
  assert.ok(v.elements.every((e: any) => !e.from_list), "律师或 AI 动过以后，不再算清单原样");
  assert.deepEqual([v.elements.find((e: any) => e.element_id === mine.element_id).state, v.elements.find((e: any) => e.element_id === mine.element_id).ai], ["weak", false], "律师定过的不动");
  const theirs = v.elements.filter((e: any) => e.issue_id === opp);
  assert.deepEqual(theirs.filter((e: any) => e.state === "in_hand").map((e: any) => e.evidence), [[docs[0]]], "编出来的证据编号不收");
  assert.equal(v.elements.some((e: any) => e.state === "exempt"), false, "没写依据的“不用证明”按没有证据处理");
  assert.equal(v.facts[f0[0].fact_id].stance, "admitted", "律师定过的事实状态不动");
  assert.equal(v.facts[f0[1].fact_id].stance, "denied");
  cloud.model.script = () => ({ content: "抱歉，我不能输出。" });
  await assert.rejects(k.inv("analysis.arrange", { matter_id: M }), /没有得到可用的整理结果/);
});

test("证据四项质证意见没写全的列出来；材料页标过我方、对方的沿用", { timeout: 60_000 }, async () => {
  const { M, docs } = await withIssues();
  await k.inv("materials.set_role", { document_version_id: docs[0], role: "theirs" });
  let v = await k.inv("analysis.evidence", { matter_id: M, document_version_id: docs[0], listed: true, cross: { authenticity: { choice: "accept" }, relevance: { choice: "dispute", note: "送的是另一份合同的货" } } });
  const e = v.evidence.find((x: any) => x.document_version_id === docs[0]);
  assert.deepEqual([e.party, e.cross.relevance.note, e.ai, e.purpose], ["theirs", "送的是另一份合同的货", false, "证明交付数量"]);
  assert.deepEqual(v.cross_gaps, [{ filename: "送货单.txt", missing: ["合法性", "证明目的"] }]);
  assert.ok(v.steps.some((s: any) => s.text.includes("还差质证意见")));
  v = await k.inv("analysis.evidence", { matter_id: M, document_version_id: docs[0], cross: { legality: { choice: "accept" }, purpose: { choice: "dispute" } } });
  assert.deepEqual(v.cross_gaps, []);
});

test("风险评估：不收百分比；AI 给的标未确认；确认要先有律师自己写的话", { timeout: 60_000 }, async () => {
  const { M, opp, ours, docs } = await withIssues();
  await assert.rejects(k.inv("analysis.assess", { matter_id: M }), /先整理要件与证明/);
  await k.inv("analysis.case", { matter_id: M, case_type: "sale" });
  await k.inv("analysis.seed", { matter_id: M });
  cloud.model.script = (body: any) => (JSON.stringify(body.messages[0]).includes("内部的风险判断") ? { content: JSON.stringify({ risks: [{ issue: "A1", level: "favorable", why: "胜诉可能性约 80%", factors: [] }, { issue: "A2", level: "unfavorable", why: "只有一份回单，附言没写合同号。", factors: ["有没有对账单", "另有交易往来"] }] }) } : null);
  let v = await k.inv("analysis.assess", { matter_id: M });
  assert.deepEqual([v.assessed.written, v.assessed.dropped, v.risks.length], [1, 1, 1], "写了百分比的整条不要");
  // 真实模型走查：只给文件名时，模型把“原告的截图缺某一条”说成我方聊天记录缺。现在连同每份写了什么、谁提交的一起给
  await k.inv("materials.set_role", { document_version_id: docs[0], role: "theirs" });
  await k.inv("analysis.element", { matter_id: M, element_id: v.elements[0].element_id, evidence: [docs[0]], state: "in_hand" });
  const answer = cloud.model.script!;
  let asked = "";
  cloud.model.script = (body: any) => {
    if (JSON.stringify(body.messages[0]).includes("内部的风险判断")) asked = userOf(body);
    return answer(body);
  };
  await k.inv("analysis.assess", { matter_id: M });
  const about = asked.slice(asked.indexOf("【证据要点】"));
  assert.match(about, /《送货单\.txt》（对方）.*交付第一批货物/);
  assert.equal(asked.includes("柏青禾"), false, "要点照样换代号");
  const r = v.risks[0];
  assert.deepEqual([r.confirmed, r.ai, r.client_text], [false, true, null]);
  await assert.rejects(k.inv("analysis.risk", { matter_id: M, issue_id: r.issue_id, confirmed: true }), /自己的话/);
  await assert.rejects(k.inv("analysis.risk", { matter_id: M, issue_id: r.issue_id, why: "大概七成把握" }), /不写胜诉率/);
  v = await k.inv("analysis.risk", { matter_id: M, issue_id: r.issue_id, confirmed: true, client_text: "目前的付款证据还不够，建议先补对账单。" });
  assert.deepEqual([v.risks[0].confirmed, v.risks[0].ai], [true, false]);
  assert.ok([opp, ours].includes(r.issue_id));
});

test("任务里用 materials.digest 通读：没读过的由内核逐份读、交回代号、记进材料读取；引擎没有子任务工具", { timeout: 120_000 }, async () => {
  const M = await newMatter(k, { client_name: "柏青禾", counterparty: "石桥重工有限公司" });
  const ids = [await put(M, "送货单.txt", "2024年4月20日石桥重工有限公司向柏青禾交付第一批货物六十件。"), await put(M, "回单.txt", "2024年6月1日柏青禾付款一百二十万元。")];
  let tools: string[] = [];
  let result = "";
  const read = reader();
  cloud.model.script = (body: any) => {
    if (reads(body)) return read(body);
    if (!Array.isArray(body.tools) || body.tools.length === 0) return null;
    tools = body.tools.map((t: any) => t.function?.name ?? t.name);
    const back = body.messages.find((m: any) => m.role === "tool" && m.tool_call_id === "d1");
    if (!back) return { toolCalls: [{ id: "d1", name: "mcp__legal__materials_digest", args: { document_version_ids: ids } }] };
    result = JSON.stringify(back.content);
    return { content: "两份材料都读过了。" };
  };
  const est = await k.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: ids });
  const r = await k.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: "digest-1", goal: "把材料通读一遍，告诉我有哪些。", document_version_ids: ids });
  await waitRun(k.inv, r.run_id, 90_000);
  assert.ok(tools.includes("mcp__legal__materials_digest"));
  assert.deepEqual(tools.filter((t) => /^Agent/.test(t)), [], "引擎里没有派子任务的工具");
  assert.match(result, /交付第一批货物/);
  assert.equal(result.includes("柏青禾"), false, "交回给助手的是代号");
  const op = k.kernel.db.get<any>(`SELECT result_summary FROM tool_operations WHERE run_id = ? AND tool = 'materials.digest'`, [r.run_id]);
  assert.deepEqual(JSON.parse(op.result_summary).docs.sort(), [...ids].sort());
  assert.equal(k.kernel.db.get<any>(`SELECT COUNT(*) AS n FROM short_tasks WHERE matter_id = ? AND kind = 'analysis'`, [M])!.n, 2);
});

test("规则本身：切块、解析、案件类型与争点对应、百分比识别", () => {
  const long = Array.from({ length: 9000 }, (_, i) => `第${i}行内容，双方确认。`).join("\n");
  const ps = partsOf(long);
  assert.equal(ps.length, READ_PARTS);
  assert.ok(ps.every((p) => p.length <= READ_CHARS));
  assert.equal(ps.join(""), long.slice(0, ps.join("").length), "只在段落边界切，不丢字");
  assert.equal(jsonOf("没有对象"), null);
  assert.deepEqual(jsonOf('好的：{"a":1} 完'), { a: 1 });
  assert.equal(takePart("双方签字", { points: [{ text: "x", quote: "双方签字", on: "2024-13-01" }], original: "胡写" }).points[0]!.on, null);
  assert.equal(guessCaseType(["甲公司诉乙公司买卖合同纠纷"]), "sale");
  assert.equal(guessCaseType(["违法解除劳动合同仲裁"]), "labor");
  assert.equal(guessCaseType(["某事项"]), null);
  assert.equal(packClaimFor("sale", "ours", "respondent", "违约金约定过高，请求调减")?.key, "penalty");
  assert.equal(packClaimFor("sale", "opponent", "respondent", "请求支付逾期付款违约金")?.key, "breach");
  assert.equal(packClaimFor("labor", "opponent", "respondent", "违法解除赔偿金")?.key, "dismissal");
  assert.equal(packClaimFor("sale", "ours", "respondent", "与本案无关的话"), null);
  for (const t of ["胜诉率较高", "约 70%", "百分之六十", "八成把握", "有七成可能"]) assert.ok(writesOdds(t, ""), t);
  for (const t of ["三成新设备", "违约金为日万分之五", "构成违约"]) assert.equal(writesOdds(t, ""), false, t);
  const known = "原告请求就3号机减价30%，即115,800元";
  assert.equal(writesOdds("30%的减价幅度没有评估依据", known), false, "案子里本来就有的百分比照写");
  for (const t of ["有 30% 的可能得到支持", "把握约 30%", "约 70%"]) assert.ok(writesOdds(t, known), t);
  for (const p of Object.values(PACKS)) for (const c of p!.claims) for (const e of c.elements) assert.ok(e.basis && e.usual && e.text, `${c.key}.${e.key}`);
  assert.ok(Object.values(PACKS).every((p) => p!.reviewed_by === null), "没有外部律师书面审定前如实为空");
});

test("按法庭焦点归拢：律师归的才算、焦点删掉就不算、建议只比文字；敏感事项如实带出", { timeout: 60_000 }, async () => {
  const { M, opp, ours } = await withIssues();
  for (const text of ["剩余货款的数额是多少", "第一批货物有没有验收"]) await k.inv("issues.set", { matter_id: M, type: "court", text });
  let v = await k.inv("analysis.view", { matter_id: M });
  const court = v.issues.filter((i: any) => i.type === "court").map((i: any) => i.issue_id);
  assert.deepEqual([v.focus, v.focus_guess], [{}, { [opp]: court[0] }], "只给对得上的一项建议，不替律师归");
  assert.deepEqual([v.case.sensitive, v.case.firm_default], [false, false]);
  v = await k.inv("analysis.focus", { matter_id: M, issue_id: opp, focus: [court[0], court[1], "没有的"] });
  v = await k.inv("analysis.focus", { matter_id: M, issue_id: ours, focus: [court[0]] });
  assert.deepEqual(v.focus, { [opp]: court, [ours]: [court[0]] });
  const brief = recordBlock((k.kernel as any).workDeps(k.kernel.db.get<any>(`SELECT tenant_id AS t FROM matters WHERE matter_id = ?`, [M])!.t), M);
  assert.match(brief, /律师归到这个焦点的：我方主张第 \d+ 项；对方主张第 \d+ 项/, "按焦点起草要看得到归属");
  await k.inv("issues.remove", { matter_id: M, issue_id: court[0] });
  v = await k.inv("analysis.view", { matter_id: M });
  assert.deepEqual(v.focus, { [opp]: [court[1]] });
  await assert.rejects(k.inv("analysis.focus", { matter_id: M, issue_id: court[1], focus: [] }), /找不到/);
});

test("律师自己加事实：算已确认、原句在材料里核对、重复的不再加；质证意见表只排已有内容，没写的标待定", { timeout: 60_000 }, async () => {
  const { M, docs } = await withIssues();
  let v = await k.inv("analysis.fact_add", { matter_id: M, statement: "柏青禾付清第一批货款", occurred_on: "2024-06-01", document_version_id: docs[1], quote: "2024年6月1日付款一百二十万元" });
  assert.deepEqual([v.added.duplicate, v.added.located], [false, true]);
  const f = (await k.inv("facts.list", { matter_id: M })).facts.find((x: any) => x.fact_id === v.added.fact_id);
  assert.deepEqual([f.status, f.occurred_on, f.statement], ["confirmed", "2024-06-01", "柏青禾付清第一批货款"]);
  v = await k.inv("analysis.fact_add", { matter_id: M, statement: "柏青禾付清第一批货款", occurred_on: "2024-06-01" });
  assert.equal(v.added.duplicate, true);
  await assert.rejects(k.inv("analysis.fact_add", { matter_id: M, statement: "日期乱写", occurred_on: "6月1日" }), /日期写成/);
  await assert.rejects(k.inv("analysis.cross_sheet", { matter_id: M }), /还没有要质证的证据/);
  await k.inv("analysis.evidence", { matter_id: M, document_version_id: docs[0], party: "theirs", listed: true, purpose: "证明已经交付", cross: { authenticity: { choice: "accept" }, relevance: { choice: "dispute", note: "送的是另一份合同的货" } } });
  const r = await k.inv("analysis.cross_sheet", { matter_id: M });
  assert.equal(r.filename, "质证意见表.docx");
  const html = projectDocx(k.kernel.blobs.read(k.kernel.db.get<any>(`SELECT storage_uri FROM artifact_versions WHERE artifact_version_id = ?`, [r.artifact_version_id]).storage_uri)).blocks.map((b) => b.text).join("\n");
  for (const t of ["证明已经交付", "不认可：送的是另一份合同的货", "【待定】", "还有没写的意见"]) assert.ok(html.includes(t), t);
  assert.equal(html.includes("回单"), false, "没勾要质证的不进表");
});

test("读到一半事项被删除：读完也不再留下任何记录", { timeout: 60_000 }, async () => {
  const M = await newMatter(k, { title: "读到一半删除（虚构）" });
  await put(M, "送货单.txt", "2024年4月20日 石桥重工有限公司交付第一批货物六十件，签收人在场。");
  let release = (): void => {};
  let asked = false;
  cloud.model.script = async (body: any) => {
    if (!reads(body)) return null;
    asked = true;
    await new Promise<void>((r) => (release = r));
    return reader()(body);
  };
  await k.inv("analysis.read", { matter_id: M });
  await until(async () => asked);
  const n = () => k.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM work_records WHERE matter_id = ?`, [M])!.n;
  const before = n();
  await k.inv("matters.close", { matter_id: M, reason: "已结案", retention_days: 0 });
  await k.inv("matters.purge", { matter_id: M, confirm_title: "读到一半删除（虚构）", early: true, reason: "客户书面要求提前删除" });
  const after = n();
  assert.ok(after <= before);
  release();
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(n(), after);
  cloud.model.script = null;
});

test("律师写明不写的：进任务首条消息的最前面；改了决定、删了争点就跟着变", { timeout: 60_000 }, async () => {
  const { readBans } = await import("../src/services/lawyer-ban-check.ts");
  const M = await newMatter(k, { client_name: "柏青禾", counterparty: "石桥重工有限公司" });
  const id = async (text: string): Promise<string> => { await k.inv("issues.set", { matter_id: M, type: "opponent", text }); return (await k.inv("issues.list", { matter_id: M })).issues.find((x: any) => x.text === text).issue_id; };
  const a = await id("一次减员近二十人"), b = await id("请求代通知金");
  await k.inv("issues.decide", { matter_id: M, issue_id: a, choice: "partial", scope: "逐人协商，不构成裁员。答辩书不写具体人数，等我核实口径后再定。" });
  await k.inv("issues.decide", { matter_id: M, issue_id: b, choice: "deny", scope: "已经付过了" });
  const db = k.kernel.db;
  assert.deepEqual(readBans(db, M).map((x) => [x.at, x.text]), [["一次减员近二十人", "答辩书不写具体人数，等我核实口径后再定"]]);
  const brief = recordBlock((k.kernel as any).workDeps(db.get<any>(`SELECT tenant_id AS t FROM matters WHERE matter_id = ?`, [M])!.t), M);
  assert.ok(brief.startsWith("【律师写明不进对外文书的】"), "排在最前");
  assert.ok(brief.indexOf("不写具体人数") < brief.indexOf("【事项记录"));
  await k.inv("issues.decide", { matter_id: M, issue_id: a, choice: "partial", scope: "认可减员九人" });
  assert.equal(readBans(db, M).length, 0, "律师改定之后不再禁止");
  await k.inv("issues.decide", { matter_id: M, issue_id: b, choice: "deny", scope: "是否足额不表态" });
  await k.inv("issues.remove", { matter_id: M, issue_id: b });
  assert.equal(readBans(db, M).length, 0, "删掉的争点不再算");
});

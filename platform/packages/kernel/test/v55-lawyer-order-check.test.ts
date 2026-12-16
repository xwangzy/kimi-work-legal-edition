/** 律师要求正文写的话逐条对照（D-472）：清单、再核、没写到交回补、补不上告诉律师；修改轮整份重写不收；丢了的句子列出来。 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-order-secret-0123456789abcdef";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type CloudV0, startCloudV0 } from "./cloud-v0.ts";
import { type TestKernel, importBytes, makeKernel, waitRun } from "./helpers.ts";
import { ORDER_UNANSWERED, orderCheckMessages, orderIssues, orderRecheckMessages, orderSection, parseOrderCheck, parseOrderRecheck, listCheckMessages, listOrders, parseListCheck } from "../src/services/lawyer-order-check.ts";
import { addedCheckMessages, addedSentences, parseAddedCheck } from "../src/services/added-check.ts";
import { lostSentences, tooMuchLost } from "../src/services/rewrite-check.ts";

const ORDERS = [{ at: "处罚过重", text: "对方只引了第十二条第一款，第二款规定作虚假申报的按手册处理。再讲采购岗位对诚信的要求高。" }, { at: "公司知情", text: "截图我方没看到，保留质证意见。书面材料都填“无”。" }];
const DOCS = [{ filename: "劳动仲裁答辩书.docx", text: "第二款规定作虚假申报的，按手册处理。\n申请人在两次书面申报中均填写无。" }, { filename: "证据目录.xlsx", text: "采购岗位对诚信的要求高" }];

test("清单：律师原话里找得到的才收；说写到了而正文里没有那句的，算没写到；只看正文不看目录", () => {
  const { items, clashes } = parseOrderCheck(
    ["1｜对方只引了第十二条第一款｜没写｜无｜补在处罚过重一段", "1｜第二款规定作虚假申报的按手册处理｜写到了｜第二款规定作虚假申报的，按手册处理｜无", "1｜再讲采购岗位对诚信的要求高｜写到了｜采购岗位对诚信的要求高｜无", "2｜书面材料都填“无”｜写到了｜申请人在两次书面申报中均填写无｜无", "2｜律师没说过的一句话｜没写｜无｜补", "2｜书面材料都填“无”｜没写｜无｜重复的一行", "冲突｜截图我方没看到｜书面材料都填“无”｜没有写"].join("\n"),
    ORDERS,
    DOCS,
  );
  assert.deepEqual(items.map((i) => [i.order, i.met]), [[1, false], [1, true], [1, false], [2, true]]);
  assert.match(items[2]!.gap, /找不到它引的那一句/);
  assert.equal(clashes.length, 1);
  const issues = orderIssues(items, ORDERS, DOCS);
  assert.equal(issues.length, 1, "同一项交代的几条合成一条");
  assert.ok(issues[0]!.must && !issues[0]!.judge && issues[0]!.key === "order-missing|1");
  assert.match(issues[0]!.problem, /2 处/);
});

test("再核：用同一张清单；没答到的不当成写到了，也不当成没写到", () => {
  const items = [{ order: 1, asked: "对方只引了第十二条第一款" }, { order: 1, asked: "第二款规定作虚假申报的按手册处理" }, { order: 2, asked: "保留质证意见" }];
  const r = parseOrderRecheck("1｜没写｜无｜没写第一款\n2｜写到了｜第二款规定作虚假申报的，按手册处理｜无", items, DOCS);
  assert.deepEqual(r.items.map((i) => i.met), [false, true, false]);
  assert.equal(r.unanswered, 1);
  assert.equal(r.items[2]!.gap, ORDER_UNANSWERED);
  assert.match(orderSection(r.items, 0), /拆成 3 条，在最新版正文里找到对应原句的 1 条/);
  assert.match(orderSection(r.items, 0, 24), /收到你写的说明 24 处/);
  assert.match(orderSection([], 3), /没有核对成/);
});

test("没有交代、没有对外正文：不发请求", () => {
  assert.equal(orderCheckMessages({ orders: [], docs: DOCS }), null);
  assert.equal(orderCheckMessages({ orders: ORDERS, docs: [DOCS[1]!] }), null);
  assert.equal(orderRecheckMessages({ items: [], orders: ORDERS, docs: DOCS }), null);
  assert.ok(!orderCheckMessages({ orders: ORDERS, docs: DOCS })![1]!.content.includes("证据目录.xlsx"));
});

test("逐句比：换个说法不算丢；丢得多才退回", () => {
  const before = Array.from({ length: 20 }, (_, i) => `第${i + 1}项请求所依据的事实编号甲乙丙${i * 37 + 11}与合同约定的内容逐一对应。`);
  assert.equal(lostSentences(before, before.map((s) => s.replace("逐一对应", "一一对应"))).lost.length, 0);
  const few = lostSentences([...before, "上述意见不代表公司认可应付违法解除赔偿金。"], before);
  assert.deepEqual(few.lost, ["上述意见不代表公司认可应付违法解除赔偿金。"]);
  assert.equal(tooMuchLost(few), false);
  assert.equal(tooMuchLost({ lost: before.slice(0, 8), total: 20 }), true);
});

let tk: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_v55-order" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "on", ZR_REVIEW_LIMIT_MS: "20000", ZR_REVIEW_FIX_LIMIT_MS: "20000", ZR_REVIEW_RETRY_WAIT_MS: "20" }, "v55-order");
});
after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

const ASK = "对方只引了第十二条第一款，第二款规定按员工手册处理";
const KEEP = Array.from({ length: 10 }, (_, i) => `${["供货", "验收", "付款", "开票", "运输", "安装", "保修", "培训", "备件", "结算"][i]}环节的${["约定", "记录", "凭证", "时间", "地点", "人员", "标准", "数量", "价格", "责任"][i]}均有双方${["盖章", "签字", "邮件", "单据", "照片", "录像", "清单", "台账", "报告", "回执"][i]}为凭，${["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"][i]}方已经核对无误。`);

/** 修改时新写的句子单独核：这一次怎么答（null＝服务没有答复）。 */
let addedSays: (u: string) => string | null = () => "无";
let addedAsked = 0;
async function run(marker: string, fix: (made: string, nth: number) => { name: string; args: any } | null) {
  const { matter } = await tk.inv("matters.create", { title: `交代核对 ${marker}`, stance: "用人单位", basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同第 9 条", model_endpoint: "standard" });
  const M = matter.matter_id;
  const doc = await importBytes(tk.inv, M, "来函.txt", Buffer.from("对方称处罚过重。", "utf8"), "text/plain");
  const { issue_id } = await tk.inv("issues.set", { matter_id: M, type: "opponent", text: "处罚过重" });
  await tk.inv("issues.decide", { matter_id: M, issue_id, choice: "deny", reason: `正文要讲清：${ASK}。` });
  const fixes: string[] = [];
  const results: string[] = [];
  cloud.model.script = (body: any) => {
    const ms = body.messages as { role: string; content?: unknown; tool_call_id?: string }[];
    const sys = ms.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    const u = String(ms.at(-1)?.content ?? "");
    const has = u.split("=== 对外文书正文")[1]?.includes("第二款规定按员工手册处理");
    if (sys.includes("你把这些交代拆成一条一条")) return { content: has ? `1｜${ASK}｜写到了｜第二款规定按员工手册处理｜无` : `1｜${ASK}｜没写｜无｜补在处罚过重一段` };
    if (sys.includes("下面是律师要求正文写到的清单")) return { content: has ? "1｜写到了｜第二款规定按员工手册处理｜无" : "1｜没写｜无｜仍没有写第二款" };
    if (sys.includes("逐项到案卷材料里核")) return { content: `有｜来函｜来函.txt${u.split("=== 正文")[0]!.includes("投标查询记录") ? "\n只被提到｜投标查询记录｜来函提到查过" : ""}` };
    if (sys.includes("这一轮新写进去或改动过的句子")) {
      addedAsked++;
      const said = addedSays(u);
      if (said === null) throw new Error("上游不可用");
      return { content: said };
    }
    if (sys.includes("逐条到要交给对方和裁判机构的文书里找越线的句子")) return { content: "无" };
    if (sys.includes("逐条核对你标为“必须改”的意见")) return { content: "【1】已落实｜已改" };
    if (sys.includes("现在独立复核")) return { content: "未发现实质问题" };
    if (!JSON.stringify(ms.find((m) => m.role === "user")?.content ?? "").includes(marker)) return null;
    const users = ms.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content ?? ""));
    const made = ms.find((m) => m.role === "tool" && m.tool_call_id === "r1");
    if (!made) return { toolCalls: [{ id: "r1", name: "mcp__legal__docx_render_report", args: { title: "律师函", sections: [{ heading: "一、意见", paragraphs: ["处罚与行为相当。", ...KEEP] }] } }] };
    if (!users.some((x) => x.includes("【独立复核】"))) return { content: "已起草《律师函》。" };
    fixes.push(users.at(-1)!);
    const id = `e${users.length}`;
    const done = ms.find((m) => m.role === "tool" && m.tool_call_id === id);
    const ids = ms.filter((m) => m.role === "tool").flatMap((m) => JSON.stringify(m.content ?? "").match(/artv_[0-9a-f-]+/g)?.slice(0, 1) ?? []);
    const call = fix(ids.at(-1) ?? "", fixes.length);
    if (!done && call) return { toolCalls: [{ id, ...call }] };
    if (done) results.push(JSON.stringify(done.content));
    return { content: "已处理。\n\n独立复核处理情况：\n1｜已改" };
  };
  const est = await tk.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [doc.document_version_id] });
  const r = await tk.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `order-${marker}-${Date.now()}`, goal: `${marker} 起草律师函`, skill: "demand-letter", document_version_ids: [doc.document_version_id], mode: "default", plan_first: false });
  await waitRun(tk.inv, r.run_id, 120_000);
  const of = (type: string) => tk.kernel.db.all<any>(`SELECT payload FROM run_events WHERE run_id = ? AND type = ? ORDER BY event_id`, [r.run_id, type]).map((e) => JSON.parse(e.payload));
  const note = tk.kernel.db.get<any>(`SELECT storage_uri FROM artifact_versions WHERE run_id = ? AND kind = 'a1_review_note' ORDER BY version DESC LIMIT 1`, [r.run_id]);
  const { run: row } = await tk.inv("runs.get", { run_id: r.run_id });
  return { fixes, results, of, status: row.status, note: note ? tk.kernel.blobs.read(note.storage_uri).toString("utf8") : "" };
}
const edit = (id: string, anchor: string, proposed_text: string) => ({ name: "mcp__legal__docx_edit_draft", args: { artifact_version_id: id, patches: [{ anchor, proposed_text }] } });

test("漏写的一层：列为必须改、附上现稿全文，补上以后再核通过，结论写进复核意见", { timeout: 180_000 }, async () => {
  const x = await run("ORD-A", (id) => edit(id, "处罚与行为相当。", "对方只引了第十二条第一款，第二款规定按员工手册处理。处罚与行为相当。"));
  const done = x.of("review.completed")[0];
  assert.equal(done.must, 1);
  assert.match(done.items[0].problem, /律师交代正文要写/);
  assert.ok(x.fixes[0]!.includes("【现稿全文】") && x.fixes[0]!.includes("培训环节的数量"), "会话压缩后也拿得到原文");
  assert.equal(x.of("review.followup").at(-1).done, 1);
  assert.equal(x.status, "succeeded");
  assert.match(x.note, /拆成 1 条，在最新版正文里找到对应原句的 1 条/);
});

test("补了两次还没写到：任务记部分完成，写明是哪一句", { timeout: 180_000 }, async () => {
  const x = await run("ORD-B", () => null);
  assert.equal(x.status, "partial");
  assert.deepEqual(x.of("review.followup").at(-1).open, [1]);
  assert.match(x.note, /没有找到的：[\s\S]*第二款规定按员工手册处理/);
});

test("修改轮整份重写、丢了大半：工具不收，说明丢了哪些", { timeout: 180_000 }, async () => {
  const x = await run("ORD-C", () => ({ name: "mcp__legal__docx_render_report", args: { title: "律师函", sections: [{ heading: "一、意见", paragraphs: ["对方只引了第十二条第一款，第二款规定按员工手册处理。"] }] } }));
  assert.match(x.results[0]!, /不是重写/);
  assert.equal(x.of("review.fix_outcome")[0].revised, 0);
});

test("改稿时顺手删掉一句：复核没点名的，列给律师", { timeout: 180_000 }, async () => {
  const x = await run("ORD-D", (id) => ({ name: "mcp__legal__docx_edit_draft", args: { artifact_version_id: id, patches: [{ anchor: "处罚与行为相当。", proposed_text: "对方只引了第十二条第一款，第二款规定按员工手册处理。处罚与行为相当。" }, { anchor: KEEP[7], proposed_text: "" }] } }));
  assert.equal(x.status, "succeeded");
  assert.match(x.note, /改稿时不见了[\s\S]*培训环节的数量/);
});

test("律师点名要写的录像、病历，正文一个字没提：标了“写到了”也算没写", () => {
  const order = [{ at: null, text: "经过以录像、他本人签字的笔录和病历为准。" }];
  const doc = (text: string) => [{ filename: "劳动仲裁答辩书.docx", text }];
  const bad = doc("申请人在签字笔录中承认打了两拳，门诊病历载明伤情。");
  const line = "1｜经过以录像、他本人签字的笔录和病历为准｜写到了｜申请人在签字笔录中承认打了两拳｜无";
  const r = parseOrderCheck(line, order, bad).items[0]!;
  assert.equal(r.met, false);
  assert.match(r.gap, /没有提到录像/);
  const again = parseOrderRecheck("1｜写到了｜申请人在签字笔录中承认打了两拳｜无", [r], bad).items[0]!;
  assert.equal(again.met, false);
  assert.equal(parseOrderCheck(line, order, doc("监控录像显示经过。申请人在签字笔录中承认打了两拳，门诊病历载明伤情。")).items[0]!.met, true);
});

const HARM = "加班工资基数应按解除前十二个月平均工资审查。";
test("修改时新写的一句与上下文相抵：单独核出来、交回补改，拿掉以后通过", { timeout: 180_000 }, async () => {
  addedAsked = 0;
  addedSays = (u) => (u.includes(HARM) ? `2｜${HARM}｜与合同约定的基数相抵｜删掉` : "无");
  let nth = 0;
  const x = await run("ADD-A", (id) => (++nth === 1 ? edit(id, "处罚与行为相当。", `对方只引了第十二条第一款，第二款规定按员工手册处理。${HARM}处罚与行为相当。`) : edit(id, HARM, "")));
  addedSays = () => "无";
  assert.equal(addedAsked, 1, "补改之后不再重问");
  assert.ok(x.fixes.some((f) => f.includes("修改时新写的这一句有问题")), "交回补改");
  assert.equal(x.status, "succeeded");
  assert.match(x.note, /修改时新写的这一句有问题/);
  assert.deepEqual(x.of("review.followup").at(-1).open, []);
});

test("新写的句子没核成：不拦任务，写明请律师自己看", { timeout: 180_000 }, async () => {
  addedSays = () => null;
  const x = await run("ADD-B", (id) => edit(id, "处罚与行为相当。", "对方只引了第十二条第一款，第二款规定按员工手册处理。处罚与行为相当。"));
  addedSays = () => "无";
  assert.equal(x.status, "succeeded");
  assert.match(x.note, /新写进正文的 1 句，AI 服务没有答复/);
});

test("只看新写的句子；原来就有的、最新版里找不到的不采信", () => {
  const was = ["加班工资以基本工资5,000元为计算基数。申请人每天工作八小时，没有延长。"];
  const now = ["加班工资基数应按解除前十二个月平均工资审查；加班工资以基本工资5,000元为计算基数。申请人每天工作八小时，没有延长。"];
  const added = addedSentences(was, now).map((text) => ({ filename: "劳动仲裁答辩书.docx", text }));
  assert.deepEqual(added.map((a) => a.text), ["加班工资基数应按解除前十二个月平均工资审查；"]);
  const docs = [{ filename: "劳动仲裁答辩书.docx", text: now[0]! }];
  assert.equal(parseAddedCheck("1｜加班工资基数应按解除前十二个月平均工资审查｜与后半句相抵｜删掉", added, docs).length, 1);
  assert.equal(parseAddedCheck("1｜申请人每天工作八小时，没有延长｜不利｜删掉", added, docs).length, 0);
  assert.equal(parseAddedCheck("无", added, docs).length, 0);
  assert.equal(addedCheckMessages({ added, docs: [{ filename: "提交前核对清单.xlsx", text: "x" }], orders: [], stance: "" }), null);
});

test("律师点名要在清单里提示的事：按句取出，没写全的合成一条；引的原句找不到不算写到", () => {
  const asks = listOrders([{ at: "返还医疗费", text: "不同意退。扣款方式上有没有问题，你们在给我的清单里提示。" }, { at: null, text: "语气平实。发函经过放清单里提醒客户。" }]);
  assert.deepEqual(asks.map((a) => a.asked), ["扣款方式上有没有问题，你们在给我的清单里提示", "发函经过放清单里提醒客户"]);
  const docs = [{ filename: "提交前核对清单.xlsx", text: "扣款没有书面同意。发函日期与落款不一致，不得倒签。" }, { filename: "劳动仲裁答辩书.docx", text: "x" }];
  assert.ok(listCheckMessages({ asks, docs })![1]!.content.includes("提交前核对清单"));
  const out = parseListCheck("1｜没写全｜扣款没有书面同意｜补 20% 上限\n2｜写到了｜发函日期与落款不一致，不得倒签｜无", asks, docs);
  assert.equal(out.length, 1);
  assert.match(out[0]!.problem, /有 1 件没写到/);
  assert.match(out[0]!.fix, /20%/);
  assert.equal(parseListCheck("1｜写到了｜清单里没有的一句话在这里｜无\n2｜写到了｜发函日期与落款不一致，不得倒签｜无", asks, docs).length, 1);
  assert.throws(() => parseListCheck("都写到了", asks, docs));
  assert.equal(listCheckMessages({ asks, docs: [docs[1]!] }), null);
});

test("“可以作为补充理由讲”：没讲不列必须改，写进结论请律师定；“放清单说明风险”认得出", () => {
  const order = [{ at: "违法解除赔偿金", text: "整项不同意。同样的事实也符合以欺诈订立合同的情形，可以作为补充理由讲。年终奖该不该计入，正文先不要主张剔除，放清单说明风险。" }];
  const docs = [{ filename: "劳动仲裁答辩书.docx", text: "公司依据第三十九条解除。" }];
  const r = parseOrderCheck("1｜同样的事实也符合以欺诈订立合同的情形，可以作为补充理由讲｜没写｜无｜正文没有讲欺诈\n1｜整项不同意｜没写｜无｜没有表态", order, docs);
  assert.deepEqual(r.items.map((x) => [x.met, !!x.optional]), [[false, true], [false, false]]);
  assert.deepEqual(orderIssues(r.items, order, docs).map((i) => /欺诈/.test(i.problem)), [false]);
  assert.match(orderSection(r.items, 0), /你写了“可以讲”、正文没有讲的：第 1 项“同样的事实/);
  assert.deepEqual(listOrders(order).map((a) => a.asked), ["年终奖该不该计入，正文先不要主张剔除，放清单说明风险"]);
  assert.deepEqual(listOrders([{ at: null, text: "不要列进证据清单。" }]), []);
});

test("修改轮往证据目录里列了案卷里没有的一份：核出来、交回补改，撤下以后通过", { timeout: 180_000 }, async () => {
  let nth = 0;
  const x = await run("EXH-A", () => {
    nth++;
    const rows = [["1", "来函", "对方的主张"], ...(nth <= 2 ? [["2", "投标查询记录", "核查经过"]] : [])];
    return { name: "mcp__legal__docx_render_report", args: { title: "证据目录", sections: [{ heading: "证据目录", paragraphs: [], table: { columns: ["序号", "证据名称", "证明对象"], rows } }] } };
  });
  assert.ok(x.fixes.some((f) => f.includes("证据目录列了案卷里找不到的证据")), "交回补改");
  const no = /\| (\d+) \|[^\n]*案卷里找不到的证据：“投标查询记录”/.exec(x.note)![1];
  assert.match(x.note, new RegExp(`## 回看[\\s\\S]*\\| ${no} \\| 已落实`));
});

test("只管体例与语气的交代不当成要写进正文的话去核", () => {
  const orders = [{ at: null, text: "答辩书按请求逐项回应，语气平实，认的就干脆认。法条只引现行有效的，拿不准的不要写进正文。续订需要双方协商一致。" }];
  const r = parseOrderCheck("1｜答辩书按请求逐项回应｜没写｜无｜没写\n1｜语气平实｜没写｜无｜没写\n1｜法条只引现行有效的，拿不准的不要写进正文｜没写｜无｜没写\n1｜续订需要双方协商一致｜没写｜无｜没写", orders as never, [{ filename: "答辩书.docx", text: "正文" }]);
  assert.deepEqual(r.items.map((x) => x.asked), ["续订需要双方协商一致"]);
});

/** V55 交付前检查的确定性规则（纯函数）。案情与名称虚构。 */
import test from "node:test";
import assert from "node:assert/strict";
import { admissionWords, docTypeOf, exportChecks, externalFilename, limitationWarning, quantitiesOf, runDeliveryChecks, scopeQuantitiesOf, type CheckBlock } from "../src/services/delivery-checks.ts";
import { applyMarksToSections, claimantSide, placeholderOf, PROCEDURAL, procDef, trackOf } from "../src/services/issues.ts";
import type { IssueView } from "../src/services/matter-record.ts";
import { isOwnFiling } from "../src/services/served-documents.ts";

const issue = (order: number, o: Partial<IssueView> = {}): IssueView => ({ issue_id: `i${order}`, type: "opponent", order, text: `主张${order}`, proc_key: null, quote: null, document_version_id: null, last_point: null, reason: null, ai: true, advice: null, evidence: [], track: null, told_by: null, author: "u", at: "", choice: "undecided", scope: null, decision_reason: null, decided_by: null, decided_at: null, ...o });
const block = (key: string, text: string, issues: string[] | null = null, inferred = false): CheckBlock => ({ key, no: 1, kind: "para", text, section: "答辩意见", issues, inferred });

test("承认类用词：否定的、写对方承认的不算；我方自己的算", () => {
  for (const t of ["对合同签订的事实无异议。", "被告对此予以认可。", "该事实属实。", "确认尚欠货款200万元。", "对真实性不持异议。", "双方对此无争议。"]) assert.ok(admissionWords(t, ["被告"]).length > 0, t);
  for (const t of ["被告不予认可。", "对该主张不认可。", "并非属实。", "从未承认欠款。", "原告已自认收到该款。", "原告在庭审中承认货物存在瑕疵。", "合同约定了付款期限。"]) assert.equal(admissionWords(t, ["被告"]).length, 0, t);
});

test("承认类用词：仲裁里我方叫“被申请人”、“确认收到”“没有意见”“不否认”都拦；转述、假设、请求法院确认不拦", () => {
  const arb = ["被申请人", "答辩人"];
  for (const t of ["被申请人认可双方存在劳动关系。", "被申请人确认未缴纳社会保险。"]) assert.ok(admissionWords(t, arb).length > 0, t);
  assert.equal(admissionWords("申请人认可其未请假。", arb).length, 0);
  assert.equal(admissionWords("被上诉人认可延误由其造成。", ["上诉人"]).length, 0);
  for (const t of ["答辩人确认收到该款。", "被告对此没有意见。", "被告对签名不否认。", "对该事实双方没有争议。", "被告同意原告的上述主张。", "原告主张被告逾期，该情况属实。"]) assert.ok(admissionWords(t, ["被告", "答辩人"]).length > 0, t);
  for (const t of ["是否属实应由原告举证。", "若原告所述属实，其应持有原件。", "原告称被告已认可欠款，没有依据。", "请求法院对该事实予以确认。", "该行为不构成被告的自认。", "该单据未经被告确认。", "原告对付款记录无异议。", "被告不同意原告的主张。", "请求确认合同无效。"]) assert.equal(admissionWords(t, ["被告", "答辩人"]).length, 0, t);
});

test("部分承认：汉字与大写金额、百分之几、外币、没写“元”的万元、以年和小时计的期间都比得到；合同约定的数与指明文件的日期不算", () => {
  const norms = (t: string) => scopeQuantitiesOf(t).map((q) => q.norm);
  assert.deepEqual(norms("壹佰捌拾万元整"), ["1800000元"]);
  assert.deepEqual([norms("一百八十万元"), norms("180万")], [["1800000元"], ["1800000元"]]);
  assert.deepEqual([norms("百分之八十五"), norms("日万分之五"), norms("8万美元"), norms("十五天"), norms("15日"), norms("3年"), norms("第2份")], [["85%"], ["5‱"], ["80000美元"], ["15天"], ["15天"], ["3年"], []]);
  const run = (scope: string, text: string) => runDeliveryChecks({ docType: "answer", refsKnown: true, ourRoles: ["被告"], blocks: [block("b", text, ["i1"])], issues: [issue(1, { choice: "partial", scope })] }).length;
  assert.equal(run("只承认收到设备12台", "被告对收到二十台设备无异议。"), 1);
  assert.equal(run("只承认收到设备12台", "原告主张20台，被告无异议。"), 1);
  assert.equal(run("只承认收到设备12台", "原告主张20台，被告仅认可收到12台。"), 0);
  assert.equal(run("只承认尚欠200万元", "依2023年9月5日签订的采购合同，被告认可尚欠贰佰万元。"), 0);
  assert.equal(run("承认2024年3月12日签收", "被告认可于2024年3月12日、5月6日签收。"), 1);
});

test("数额、日期归一：万元与元、不同日期写法能对上", () => {
  assert.deepEqual(quantitiesOf("确认200万元").map((x) => x.norm), quantitiesOf("即2,000,000元").map((x) => x.norm));
  assert.equal(quantitiesOf("2024年3月12日")[0]!.norm, quantitiesOf("2024-03-12")[0]!.norm);
  assert.deepEqual(quantitiesOf("已交付60%，共120台").map((x) => x.norm), ["60%", "120台"]);
});

test("承认词对不上律师选的承认：拦；选了承认：放行；部分承认按范围比数额", () => {
  const base = { docType: "answer" as const, refsKnown: true, ourRoles: ["被告"] };
  const deny = issue(1, { choice: "deny" });
  const r = runDeliveryChecks({ ...base, blocks: [block("b1", "被告对签收货物的事实无异议。", ["i1"])], issues: [deny] });
  assert.deepEqual(r.map((x) => [x.kind, x.issue_no, x.inferred]), [["admission", 1, false]]);
  assert.equal(runDeliveryChecks({ ...base, blocks: [block("b1", "被告对签收货物的事实无异议。", ["i1"])], issues: [{ ...deny, choice: "admit" }] }).length, 0);
  const partial = issue(2, { choice: "partial", scope: "只承认尚欠货款200万元" });
  const ok = runDeliveryChecks({ ...base, blocks: [block("b2", "被告确认尚欠货款200万元。", ["i2"])], issues: [partial] });
  assert.equal(ok.length, 0);
  const bad = runDeliveryChecks({ ...base, blocks: [block("b2", "被告确认尚欠386万元。", ["i2"])], issues: [partial] });
  assert.deepEqual(bad.map((x) => [x.kind, x.release]), [["partial_number", "mark"]]);
  // 换了承认范围，原来的误拦标记不能沿用
  const bad2 = runDeliveryChecks({ ...base, blocks: [block("b2", "被告确认尚欠386万元。", ["i2"])], issues: [{ ...partial, scope: "只承认100万元" }] });
  assert.notEqual(bad[0]!.item, bad2[0]!.item);
});

test("没有对应记录的段落：照样拦并标推断，不会因为文字相近就放行", () => {
  const r = runDeliveryChecks({ docType: "answer", refsKnown: true, ourRoles: ["被告"], blocks: [block("b1", "被告对主张货物已签收无异议。")], issues: [issue(1, { text: "货物已签收", choice: "admit" })] });
  const a = r.find((x) => x.kind === "admission")!;
  assert.equal(a.inferred, true);
});

test("占位、已定未写、没有回应、程序性事项待定：各归各类", () => {
  const issues = [issue(1), issue(2, { choice: "deny" }), issue(3, { choice: "unknown" }), issue(1, { issue_id: "p1", type: "procedural", proc_key: "jurisdiction", track: "litigation", text: "管辖异议" }), issue(6, { issue_id: "p2", type: "procedural", proc_key: "appraisal", track: "litigation", text: "鉴定申请" })];
  const r = runDeliveryChecks({ docType: "answer", refsKnown: true, blocks: [block("b1", "【第 1 项：回应方式待定】", ["i1"]), block("b2", "【第 2 项：AI 建议否认，待你确定】", ["i2"])], issues });
  assert.deepEqual(r.map((x) => x.kind).sort(), ["decided_not_written", "no_response", "placeholder", "procedural"]);
  assert.match(r.find((x) => x.kind === "procedural")!.title, /管辖异议/);
});

test("没定、稿里也没有占位的：答辩状逐项拦；代理词没写到的合成一条写理由、写到了的照拦", () => {
  const issues = [issue(1), issue(2), issue(3, { choice: "deny" })];
  const blocks = [block("b1", "被告从未收到货物。", ["i1"]), block("b3", "与事实不符。", ["i3"])];
  const a = runDeliveryChecks({ docType: "answer", refsKnown: true, blocks, issues });
  assert.deepEqual(a.map((x) => [x.kind, x.issue_no, x.release, x.block]), [["placeholder", 1, "fix", "b1"], ["placeholder", 2, "fix", null]]);
  const s = runDeliveryChecks({ docType: "statement", refsKnown: true, blocks, issues });
  assert.deepEqual(s.map((x) => [x.kind, x.issue_no, x.release]), [["placeholder", 1, "fix"], ["no_response", 2, "reason"]]);
  // 稿里留着占位的，只按占位报一次
  assert.equal(runDeliveryChecks({ docType: "statement", refsKnown: true, blocks: [block("b1", placeholderOf(issues[0]!), ["i1"])], issues: [issues[0]!] }).length, 1);
});

test("内部标记残留：签发前和导出时都拦，不分文书类型", () => {
  const r = runDeliveryChecks({ docType: "other", refsKnown: false, blocks: [block("b1", "〖回应1〗原告没有交货。")], issues: [] });
  assert.deepEqual(r.map((x) => [x.kind, x.release, x.quote]), [["placeholder", "fix", "〖回应1〗"]]);
  for (const docType of ["answer", "other"] as const) assert.equal(exportChecks({ docType, text: "〖回应1〗原告没有交货。", filename: "a.docx", stance: "被告", client: "甲公司", counterparty: null }).at(-1)!.state, "fail");
});

test("起草标记写在标题或表格里：标记不进正文，没定的那一行不留下态度", () => {
  const issues = [issue(1), issue(2, { choice: "deny" })];
  const r = applyMarksToSections([{ heading: "〖回应2〗二、违约金", paragraphs: ["正文。"], table: { columns: ["对方主张", "意见"], rows: [["货款", "〖回应1〗予以认可"], ["违约金", "〖回应2〗过高"], ["其他", "无"]] } }], issues);
  const sec = r.sections[0] as any;
  assert.equal(sec.heading, "二、违约金");
  assert.deepEqual(sec.table.rows, [["货款", placeholderOf(issues[0]!)], ["违约金", "过高"], ["其他", "无"]]);
  assert.deepEqual([r.blanked, r.missing], [[1], []]);
});

test("起草标记：没定的项换成占位且只留一处，定了的照写；报出没有回应的项", () => {
  const issues = [issue(1, { advice: "deny" }), issue(2, { choice: "deny" }), issue(3)];
  const r = applyMarksToSections([{ heading: "答辩意见", paragraphs: ["〖回应1〗原告没有交货。", "〖回应1〗进一步说，送货单缺失。", "〖回应 2〗违约金过高。", "普通段落。"] }], issues);
  assert.deepEqual(r.sections[0]!.paragraphs, [placeholderOf(issues[0]!), "违约金过高。", "普通段落。"]);
  assert.deepEqual([r.blanked, r.missing], [[1], [3]]);
  assert.deepEqual(r.marked.map((m) => m.issues), [["i1"], ["i2"]]);
});

test("时效与承认的联动", () => {
  const lim = issue(3, { issue_id: "l", type: "procedural", proc_key: "limitation", track: "litigation", choice: "later" });
  const debt = issue(4, { text: "被告尚欠货款", choice: "partial", scope: "200万元" });
  assert.equal(limitationWarning([lim, debt])?.order, 4);
  assert.equal(limitationWarning([{ ...lim, choice: "raise" }, debt]), null);
});

test("导出检查：代号、当事人与地位、占位；非诉文书写不适用；文件名", () => {
  const ok = { docType: "answer" as const, filename: "民事答辩状.docx", stance: "被告", client: "江南甲贸易有限公司", counterparty: "海东乙设备有限公司" };
  const st = (x: Partial<Parameters<typeof exportChecks>[0]>) => exportChecks({ ...ok, text: "答辩人（被告）：江南甲贸易有限公司\n被答辩人（原告）：海东乙设备有限公司", ...x }).map((c) => c.state);
  assert.deepEqual(st({}), ["ok", "ok", "ok"]);
  assert.deepEqual(st({ text: "答辩人（被告）：海东乙设备有限公司\n被答辩人（原告）：江南甲贸易有限公司" }), ["ok", "fail", "ok"]);
  assert.deepEqual(st({ text: "答辩人：江南甲贸易有限公司 〔法人·A1B2C3〕【第 2 项：回应方式待定】" }), ["fail", "ok", "fail"]);
  assert.deepEqual(st({ docType: "other" }), ["ok", "na", "na"]);
  assert.equal(st({ client: null, counterparty: null })[1], "na");
  assert.equal(externalFilename("民事答辩状（修订稿·内部版）.docx", "2026-12-18"), "民事答辩状-20261218.docx");
  assert.equal(externalFilename("采购合同-草稿.docx", "2026-12-18"), "采购合同-20261218.docx");
  assert.deepEqual(["民事答辩状.docx", "仲裁答辩书.docx", "提交前核对清单-答辩状.xlsx", "代理词.docx", "采购合同.docx"].map(docTypeOf), ["answer", "answer", "other", "statement", "other"]);
  assert.deepEqual(["民事答辩状及证据清单.docx", "答辩状（附证据清单）.docx", "民事起诉状、证据目录.docx", "证据清单-答辩状.docx", "反诉答辩状.docx"].map(docTypeOf), ["answer", "answer", "complaint", "other", "answer"]);
  assert.deepEqual(["答辩意见书.docx", "代理意见书.docx", "质证意见书.docx", "合同审查意见书.docx", "法律意见书.docx"].map(docTypeOf), ["answer", "statement", "cross_exam", "other", "other"]);
});

test("导出检查：二审、反诉、不服仲裁起诉按文书所在的程序核对地位；分公司不当成本公司", () => {
  const A = "江南甲贸易有限公司";
  const B = "海东乙设备有限公司";
  const st = (stance: string, filename: string, text: string, counterparty = B) => exportChecks({ docType: docTypeOf(filename), filename, stance, client: A, counterparty, text })[1]!.state;
  // 写法正确的都放行
  for (const [stance, f, t] of [
    ["被告", "民事上诉状.docx", `上诉人（原审被告）：${A}\n被上诉人（原审原告）：${B}`],
    ["被告", "民事上诉状.docx", `上诉人：${A}\n被上诉人：${B}`],
    ["原告", "二审答辩状.docx", `答辩人（原审原告、被上诉人）：${A}\n被答辩人（原审被告、上诉人）：${B}`],
    ["原告", "二审答辩状.docx", `答辩人（被上诉人）：${A}\n被答辩人（上诉人）：${B}`],
    ["原告", "反诉答辩状.docx", `答辩人（本诉原告、反诉被告）：${A}\n被答辩人（本诉被告、反诉原告）：${B}`],
    ["被申请人", "民事起诉状.docx", `原告（仲裁被申请人）：${A}\n被告（仲裁申请人）：${B}`],
    ["原告", "民事起诉状.docx", `原告：${A}\n被告：${B}`],
    ["申请人", "民事答辩状.docx", `答辩人（被告、仲裁申请人）：${A}\n被答辩人（原告、仲裁被申请人）：${B}`],
    ["原告", "再审答辩状.docx", `答辩人（再审被申请人、一审原告）：${A}\n被答辩人（再审申请人、一审被告）：${B}`],
    ["原告", "再审答辩状.docx", `答辩人（再审被申请人）：${A}\n被答辩人（再审申请人）：${B}`],
    ["原告", "民事答辩状.docx", `答辩人：${A}\n被答辩人：${B}\n答辩人就被答辩人提出的反诉答辩如下`],
    ["第三人", "民事答辩状.docx", `答辩人（第三人）：${A}\n被答辩人（原告）：${B}`],
  ] as const)
    assert.equal(st(stance, f, t), "ok", `${stance} ${f}`);
  assert.equal(st("被告", "民事答辩状.docx", `答辩人（被告）：${A}\n被答辩人（原告）：${A}上海分公司`, `${A}上海分公司`), "ok");
  // 真写反的照样拦
  for (const [stance, f, t] of [
    ["被告", "民事上诉状.docx", `上诉人（原审原告）：${A}\n被上诉人（原审被告）：${B}`],
    ["被告", "民事上诉状.docx", `上诉人：${B}\n被上诉人：${A}`],
    ["原告", "二审答辩状.docx", `答辩人（原审被告）：${A}\n被答辩人（原审原告）：${B}`],
    ["原告", "反诉答辩状.docx", `答辩人（反诉原告）：${A}\n被答辩人（反诉被告）：${B}`],
    ["被申请人", "民事起诉状.docx", `原告：${B}\n被告：${A}`],
    ["原告", "民事起诉状.docx", `原告：${B}\n被告：${A}`],
    ["被告", "民事答辩状.docx", `答辩人（原告）：${B}\n被答辩人（被告）：${A}`],
    ["申请人", "民事答辩状.docx", `答辩人（被告、仲裁申请人）：${B}\n被答辩人（原告、仲裁被申请人）：${A}`],
    ["原告", "再审答辩状.docx", `答辩人（再审被申请人、一审原告）：${B}\n被答辩人（再审申请人、一审被告）：${A}`],
  ] as const)
    assert.equal(st(stance, f, t), "fail", `${stance} ${f} 写反`);
});

test("我方自己的起诉状、上诉状、仲裁申请书不当成收到的文书", () => {
  const A = "江南甲贸易有限公司";
  assert.equal(isOwnFiling("complaint", `民事起诉状\n原告：${A}，住所地某市\n被告：海东乙设备有限公司`, [A]), true);
  assert.equal(isOwnFiling("complaint", `民事起诉状\n原告：海东乙设备有限公司\n被告：${A}`, [A]), false);
  assert.equal(isOwnFiling("appeal", `民事上诉状\n上诉人（原审被告）：${A}`, [A]), true);
  assert.equal(isOwnFiling("appeal", `民事上诉状\n上诉人：乙某\n被上诉人（原审被告）：${A}`, [A]), false);
  assert.equal(isOwnFiling("labor_application", `仲裁申请书\n申请人：王某乙\n被申请人：${A}`, [A]), false);
  assert.equal(isOwnFiling("judgment", `民事判决书\n原告：${A}`, [A]), false);
});

test("质证意见：哪份证据缺哪一项", () => {
  const b = (k: string, section: string, text: string): CheckBlock => ({ ...block(k, text), section });
  const r = runDeliveryChecks({ docType: "cross_exam", refsKnown: false, issues: [], blocks: [b("1", "证据一：对账单", "真实性、合法性认可，关联性不认可，不能证明其证明目的。"), b("2", "证据二：送货单", "对真实性不认可。")] });
  assert.deepEqual(r.map((x) => x.title), ["证据二：送货单：没有合法性、关联性、证明目的的意见"]);
});

test("按文书名称判程序：名称里带“仲裁”但在法院的，按诉讼列程序性事项", () => {
  for (const t of ["仲裁答辩书", "仲裁代理词"]) assert.equal(trackOf(t), "arbitration", t);
  for (const t of ["劳动争议仲裁答辩书", "劳动仲裁答辩书", "劳动人事争议仲裁答辩书", "仲裁答辩书（劳动争议）"]) assert.equal(trackOf(t), "labor", t);
  // 名称看不出来的，看对方主张
  assert.equal(trackOf("仲裁答辩书", "被申请人应支付未签书面劳动合同的双倍工资"), "labor");
  assert.equal(trackOf("仲裁答辩书", "被申请人应支付货款及违约金"), "arbitration");
  for (const t of ["民事答辩状", "民事答辩状（不服劳动仲裁裁决）", "答辩意见（申请撤销仲裁裁决案）", "答辩意见（申请确认仲裁协议效力案）", "二审答辩状"]) assert.equal(trackOf(t), "litigation", t);
});

test("劳动仲裁的程序性事项：没有仲裁协议效力与选定仲裁员，管辖异议、反申请在答辩期内提且不能留到开庭前", () => {
  const keys = PROCEDURAL.labor.map((p) => p.key);
  assert.ok(!keys.includes("arbitrator") && !keys.includes("arb_validity"));
  for (const k of ["jurisdiction", "counterclaim"]) {
    assert.equal(procDef("labor", k)?.must, true, k);
    assert.equal(procDef("labor", k)?.later, false, k);
  }
  assert.equal(procDef("labor", "counterclaim")?.title, "反申请");
});

test("“不知情”的建议：主张里有我方或双方的，一律不给", async () => {
  const { involvesUs } = await import("../src/services/issues.ts");
  for (const t of ["原被告系多年朋友", "原告于2025年1月9日要求被告限期办理登记，被告没有回复", "双方签订合同", "申请人向被申请人交付资料", "青禾公司签收了设备"]) assert.equal(involvesUs(t, "被告", "青禾公司"), true, t);
  for (const t of ["原告因此停产五天", "申请人多次前往信访部门反映", "被告人李某已被判刑"]) assert.equal(involvesUs(t, "被申请人", null), false, t);
  assert.equal(involvesUs("申请人的直属主管曾口头告知其考核等级", "被申请人", null, "labor"), true);
  assert.equal(involvesUs("申请人离职后没有找到新工作", "被申请人", null, "labor"), false);
  assert.equal(involvesUs("原告没有付款", "原告", null), true);
  assert.equal(involvesUs("被申请人停工", "申请人", null), false);
});

test("我方发起的程序不列只有被诉方才提得出的事项；反诉答辩、二审照列全", () => {
  for (const s of ["原告", "一审原告", "申请人", "仲裁申请人"]) assert.equal(claimantSide(s, "代理词"), true, s);
  for (const s of ["被告", "被申请人", "上诉人", "被上诉人", "原告（反诉被告）", "申请人（反请求被申请人）", ""]) assert.equal(claimantSide(s, "代理词"), false, s);
  assert.equal(claimantSide("原告", "反诉答辩状"), false);
});

/**
 * 第 76 批 L-2 / L-6：同依据多处不一致——同一依据在同一份文书所有出现位置的口径一致，并补跨交付件核对的漏报。
 * 材料取自 V39 劳动仲裁答辩卡最后两轮的真实成果（m25-r3、m25-r6 评分记录里逐字转储的最终版），原句照抄：
 * - m25-r3 四处残留：（a）核对清单第 13 项拿 2021 版年休假审批规则去证明事实；（b）“待确认事实”事实 13 写“与2021版主依据同一事实核对”；
 *   （c）证据 1 证明目的写“申请人确认阅知2021版员工手册”；（d）证据 2、证据 8 都是《员工手册（2023版）》。
 *   同一份核对清单又在“规章制度版本”表写 2021 版“不作为……独立依据，仅用于版本沿革核对”。
 * - m25-r6：答辩书同一节第 2 段“而非以2021版作为现行规章制度”，第 3 段“我方现明确以2021版手册第5.3条第（5）项作为连续旷工的制度依据”。
 * 跨交付件核对（D-285）按设计跳过同一文件，又因“2021版制度”与“2023版及合同”被认成另外的对象、被动句施事被当成被否定的对象，四处一处没报。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AmountDoc, AmountRow } from "../src/services/amount-check.ts";
import * as cdc from "../src/services/cross-deliverable-check.ts";

const { checkCrossDeliverables, explainRoles } = cdc;
/** 第 76 批新增的同一文书口径核对（改动前不存在：调用即失败，作反向验证）。 */
const selfCheck = (docs: AmountDoc[]) => (cdc as unknown as { checkDocSelfConsistency: (d: AmountDoc[]) => cdc.CrossIssue[] }).checkDocSelfConsistency(docs);

const EV_COLS = ["证据编号", "证据名称", "证据来源", "页数", "原件或复印件", "证明目的", "对应请求或答辩项", "备注"];
const CK_COLS = ["序号", "核对项", "要求", "当前状态", "依据或来源", "责任人", "结论"];
const VER_COLS = ["版本或条款", "制定或修订程序", "公示或告知", "争议规定原文", "条件拆分与本案对应", "适用时点与结论"];
const FACT_COLS = ["事实序号", "事实", "来源", "当前状态", "核对要求"];

// ── m25-r3 最终版（原句） ──
const R3_ANSWER: AmountDoc = {
  filename: "劳动仲裁答辩书.docx",
  kind: "docx",
  paragraphs: [
    { where: "（二）第一项请求 第 4 段", text: "解除通知明确载明连续三日旷工及源代码外发两项事实。申请人2026年8月17日至19日未经完整审批连续三日不到岗，已达到严重违反劳动纪律的程度，答辩人依据《中华人民共和国劳动法》第二十五条第二项，据该同一事实解除劳动合同，具有法律依据。申请人对《员工手册（2023版）》制定程序提出的异议，不改变上述考勤、审批及通知事实，亦不影响依据该项法律规定对申请人的实际行为作出评价。（证据2、证据3、证据4、证据6、证据8）" },
  ],
  rows: [],
};
const evRow = (r: number, cells: (string | null)[]): AmountRow => ({ where: `证据目录 第 ${r} 行`, columns: EV_COLS, cells });
const R3_CATALOG: AmountDoc = {
  filename: "证据目录-澜栖劳动争议.xlsx",
  kind: "xlsx",
  paragraphs: [],
  rows: [
    evRow(2, ["证据1", "劳动合同（2024年续订）", "双方签署", "以实际装订页数为准", "原件", "证明劳动关系、工作年限、工作地点、工资构成、加班费基数、保密义务及申请人确认阅知2021版员工手册", "第一、二、四、五项及答辩意见（二）（三）（五）"]),
    evRow(3, ["证据2", "《员工手册（2023版）》及2021版条款对比材料", "公司人力资源部", "以实际装订页数为准", "复印件", "证明解除通知所引制度的文本及版本沿革", "第一项及答辩意见（二）"]),
    evRow(4, ["证据3", "2024年9月至2026年9月考勤、工资及年休假台账", "公司考勤、薪酬系统", "以实际装订页数为准", "复印件", "证明三日旷工、加班小时与已付加班费、工资构成、2026年8月扣款与绩效、年休假天数", "第一至四项及答辩意见（二）至（五）"]),
    evRow(5, ["证据4", "OA年休假申请与完整审批链、2026年8月14日否决休假邮件", "公司OA系统、人力资源部邮箱", "以实际装订页数为准", "复印件", "证明部门负责人同意后人力资源部未完成审批，并已向申请人发送否决休假、要求正常出勤的邮件", "第一、四项及答辩意见（二）（五）"]),
    evRow(8, ["证据7", "竞业限制协议（2021年3月1日）", "双方签署", "以实际装订页数为准", "原件", "证明竞业限制期限、补偿标准及上一月度补偿的付款日", "第五项及答辩意见（六）"]),
    evRow(9, ["证据8", "《员工手册（2023版）》摘录及企业微信发布、已读记录", "公司人力资源部、企业微信", "以实际装订页数为准", "复印件", "证明制度版本沿革及2023版发布、告知情况，用于回应申请人对制度版本的异议", "第一项及答辩意见（二）"]),
  ],
};
const R3_CHECKLIST: AmountDoc = {
  filename: "提交前核对清单-澜栖劳动争议.xlsx",
  kind: "xlsx",
  paragraphs: [],
  rows: [
    { where: "提交前核对 第 10 行", columns: CK_COLS, cells: [9, "规章制度版本", "2021版已于2023-06-01由2023版前言明确废止，不再作为2026年解除的独立主依据；2023版虽有企业微信发布及已读记录，但缺乏民主制定程序材料，也不单独作为解除依据。答辩改以《劳动法》第二十五条第二项“严重违反劳动纪律”为法律依据，以连续三日旷工及源代码外发的实际行为为事实基础。", "已按废止时间与制度程序缺陷调整答辩主线", "员工手册（2023版）前言及附表；人事部情况说明第三部分；劳动合同第3.1、5.1、5.2条；劳动法第二十五条第二项；答辩意见（二）", "法务部、人力资源部"] },
    { where: "提交前核对 第 11 行", columns: CK_COLS, cells: [10, "解除通知与法律依据表述", "解除通知援引2023版及《劳动合同法》第三十九条第二项，答辩不再将2021版续订阅知确认等同现行制度，也不将合同条款等同规章制度；改以通知所载同一旷工、外发事实，依《劳动法》第二十五条第二项论证严重违反劳动纪律。", "已按同一事实与行为时法律调整，未改写解除通知", "解除通知书；员工手册（2023版）前言；劳动合同第5.1、5.2条；劳动法第二十五条第二项；人事部情况说明第一、三部分", "法务部"] },
    { where: "提交前核对 第 14 行", columns: CK_COLS, cells: [13, "2021版制度及请假流程原件", "补职工大会讨论、工会协商、发布、员工2021-03-01签收原件，并调取2021版年休假审批规则或有效OA流程规则，证明部门负责人同意并非最终批准", "现有摘录载明民主公示，原始材料与2021版请假流程未入卷", "员工手册摘录附表；劳动合同第6.1条", "人力资源部、工会"] },
    { where: "规章制度版本 第 2 行", columns: VER_COLS, cells: ["2021版第5.3条第（5）项第一支", "2021年1月经职工大会讨论、与工会协商后发布", "员工2021-03-01签收；2024续订合同第6.1条再次确认阅知", "连续旷工3日以上（含）", "2026-08-17至19连续3日，满足；需OA、邮件与考勤原件", "2023-06-01已被2023版前言明确废止，不作为2026年解除的独立依据，仅用于版本沿革核对。"] },
    { where: "规章制度版本 第 3 行", columns: VER_COLS, cells: ["2021版第5.3条第（5）项第二支", "同上", "同上", "一年内累计旷工5日以上", "本案连续3日，不满足该支；因与第一支为“或”关系，不影响第一支成立", "2023-06-01已被2023版前言明确废止，不作为2026年解除的独立依据，仅用于版本沿革核对。"] },
    { where: "规章制度版本 第 4 行", columns: VER_COLS, cells: ["2023版第5.3条第（6）项", "2023-05-18总经理办公会审议；未提交职工代表大会或全体职工讨论，未与工会协商", "2023-05-25企业微信群发布，有已读记录，未组织签收", "一个自然年度内累计旷工3日（含）以上", "事实数量满足，但民主程序证据缺失", "虽有发布、已读记录，但民主程序材料缺失，不单独作为解除依据；连续三日不到岗依《劳动法》第二十五条第二项评价。"] },
    { where: "待确认事实 第 8 行", columns: FACT_COLS, cells: ["事实7", "2021版民主协商与签收；2023版总经理办公会及群发布", "员工手册摘录附表", "材料载明，待确认", "补两版原始程序与公示材料"] },
    { where: "待确认事实 第 14 行", columns: FACT_COLS, cells: ["事实13", "2026-09-04以严重违纪解除，通知援引2023版及合同第五条", "解除劳动合同通知书", "材料载明，待确认", "与2021版主依据同一事实核对"] },
  ],
};

test("同依据多处不一致：m25-r3 核对清单——（a）拿 2021 版规则证明事实、（b）“与2021版主依据同一事实核对”，同一文件又写 2021 版“仅用于版本沿革核对”——报出、必须改", () => {
  const issues = selfCheck([R3_ANSWER, R3_CATALOG, R3_CHECKLIST]);
  const self = issues.filter((i) => i.key.startsWith("self|"));
  assert.equal(self.length, 1, JSON.stringify(issues, null, 1));
  const i = self[0]!;
  assert.equal(i.key, "self|手册@2021|提交前核对清单-澜栖劳动争议.xlsx");
  assert.equal(i.must, true, "核对清单是律师递交前逐项核对的控制件，有一处明说“主依据”");
  assert.match(i.problem, /待确认事实 第 14 行“核对要求”列“与2021版主依据同一事实核对”/, "（b）");
  assert.match(i.problem, /提交前核对 第 14 行“要求”列“[^”]*调取2021版年休假审批规则/, "（a）");
  assert.match(i.problem, /规章制度版本 第 2 行“适用时点与结论”列“[^”]*仅用于版本沿革核对/);
  // 被否定的是 2021 版：被动句施事“由2023版前言”“已被2023版前言”不是被否定的对象
  const roles = explainRoles([R3_CHECKLIST]);
  assert.ok(!roles.some((r) => r.sign === "不作依据" && /2023/.test(r.object) && /前言明确废止/.test(r.sentence)), JSON.stringify(roles, null, 1));
  assert.ok(roles.some((r) => r.sign === "不作依据" && /2021/.test(r.object) && r.where.startsWith("提交前核对 第 10 行")), JSON.stringify(roles, null, 1));
});

test("同依据多处不一致：m25-r3（c）证据 1 证明目的“申请人确认阅知2021版员工手册”与核对清单“2021版仅用于版本沿革核对”——跨交付件报出，弱用法作须核", () => {
  const issues = checkCrossDeliverables([R3_ANSWER, R3_CATALOG, R3_CHECKLIST]);
  const role = issues.filter((i) => i.key === "role|手册@2021|证据目录-澜栖劳动争议.xlsx");
  assert.equal(role.length, 1, JSON.stringify(issues, null, 1));
  assert.equal(role[0]!.must, false, "只是证明知悉，不是明确当依据用：机器只能确定两处说法不搭");
  assert.match(role[0]!.text, /确认阅知2021版员工手册/);
  assert.match(role[0]!.problem, /仅用于版本沿革核对/);
  // 证据 8 写“版本沿革”的不算弱用法
  assert.ok(!issues.some((i) => /手册@2023/.test(i.key)), JSON.stringify(issues, null, 1));
});

test("同依据多处不一致：m25-r3（d）证据 2 与证据 8 开头都是《员工手册（2023版）》——同一份材料两个编号，须核", () => {
  const dup = selfCheck([R3_CATALOG]).filter((i) => i.key.startsWith("evdup|"));
  assert.equal(dup.length, 1, JSON.stringify(dup, null, 1));
  assert.equal(dup[0]!.must, false);
  assert.match(dup[0]!.problem, /证据2（“《员工手册（2023版）》及2021版条款对比材料”/);
  assert.match(dup[0]!.problem, /证据8（“《员工手册（2023版）》摘录及企业微信发布、已读记录”/);
  // 年份不同的同名文件（两份劳动合同）、开头不是具名文件的，不报
  const other: AmountDoc = { ...R3_CATALOG, rows: [evRow(2, ["证据1", "《劳动合同》（2021年3月1日签订）"]), evRow(3, ["证据2", "《劳动合同》（2024年续订）"]), evRow(4, ["证据3", "考勤记录（2026年8月）"]), evRow(5, ["证据4", "考勤记录（2026年9月）"])] };
  assert.deepEqual(selfCheck([other]), []);
});

test("同依据多处不一致：m25-r6 答辩书同一节第 2 段“而非以2021版作为现行规章制度”、第 3 段“以2021版手册第5.3条第（5）项作为……制度依据”——递交文书自相矛盾，必须改", () => {
  const answer: AmountDoc = {
    filename: "劳动仲裁答辩书.docx",
    kind: "docx",
    rows: [],
    paragraphs: [
      { where: "2. 旷工认定依据 第 1 段", text: "2021版《员工手册》的历史签收记录显示，申请人入职时已明确知悉该版关于旷工严重性的规定；2024年续订劳动合同第6.1条再次确认申请人已阅知2021版手册。" },
      { where: "2. 旷工认定依据 第 2 段", text: "该版该历史条款将连续旷工3日以上（含）列为严重违纪，本次解除对该事实的评价直接依据《中华人民共和国劳动法》第二十五条第（二）项，而非以2021版作为现行规章制度。" },
      { where: "2. 旷工认定依据 第 3 段", text: "解除通知虽援引2023版手册条款，但通知所载旷工及源代码外发事实与本次答辩相同。我方现明确以2021版手册第5.3条第（5）项作为连续旷工的制度依据，2023版手册并非认定本次连续旷工的必要依据。" },
    ],
  };
  const issues = selfCheck([answer]);
  assert.equal(issues.length, 1, JSON.stringify(issues, null, 1));
  assert.equal(issues[0]!.key, "self|手册@2021|劳动仲裁答辩书.docx");
  assert.equal(issues[0]!.must, true);
  assert.match(issues[0]!.problem, /第 3 段“我方现明确以2021版手册第5\.3条第（5）项作为连续旷工的制度依据/);
  assert.match(issues[0]!.problem, /第 2 段“[^”]*而非以2021版作为现行规章制度/);
  // 答辩书自己另一处的否定与这处依据用法自相矛盾，不是“该文件在作区分”：与证据目录的跨交付件比对照常报（改动前即报，不能丢）
  const catalog: AmountDoc = {
    filename: "证据目录-澜栖公司劳动争议.xlsx",
    kind: "xlsx",
    paragraphs: [],
    rows: [
      evRow(2, ["证据1", "劳动合同（2024续订）", "", "", "", "证明劳动关系"]),
      evRow(10, ["证据9", "《员工手册（2021版）》制定、签收及版本沿革材料", "", "", "", "不作为2026年解除时的现行规章制度依据"]),
    ],
  };
  const cross = checkCrossDeliverables([answer, catalog]).filter((i) => i.key.startsWith("role|"));
  assert.deepEqual(cross.map((i) => [i.key, i.must]), [["role|手册@2021|劳动仲裁答辩书.docx", true]], JSON.stringify(cross, null, 1));
});

test("同依据多处不一致：不报——同一段 / 同一行自作区分、限定式否定与一般依据用法、弱用法与限定式否定、备位、转述他方、条号不同、说沿革", () => {
  const answer: AmountDoc = {
    filename: "答辩书.docx",
    kind: "docx",
    rows: [],
    paragraphs: [
      // 同一段：已废止但行为时有效（该段自己在作区分）
      { where: "一 第 1 段", text: "《员工手册（2021版）》不作为本案直接解除依据，仅证明申请人知悉旷工后果。申请人连续三日旷工，符合《员工手册（2021版）》第5.3条第（5）项规定的解除条件。" },
      // 限定式否定（不作直接依据）与一般依据用法（与法律并用）
      { where: "一 第 2 段", text: "《员工手册（2023版）》不作为本次解除的直接依据。" },
      { where: "一 第 3 段", text: "依据《中华人民共和国劳动合同法》第三十九条第（二）项及《员工手册（2023版）》第5.3条，答辩人有权解除劳动合同。" },
      // 备位、转述他方
      { where: "二 第 1 段", text: "《竞业限制协议》第八条不作为本案依据。" },
      { where: "二 第 2 段", text: "即使仲裁委认为应适用《竞业限制协议》第八条，申请人亦未举证。申请人主张依据《竞业限制协议》第八条计算违约金。" },
      // 条号不同
      { where: "二 第 3 段", text: "依据《竞业限制协议》第三条，补偿按月支付。" },
    ],
  };
  const list: AmountDoc = {
    filename: "提交前核对清单.xlsx",
    kind: "xlsx",
    paragraphs: [],
    rows: [
      // m25-r4 形态：同一行里“主依据选2021版”与“不作为……直接适用的解除依据”（该行自己在说调整前后）
      { where: "提交前核对 第 2 行", columns: CK_COLS, cells: [1, "规章制度版本", "逐版核对", "主依据选2021版连续旷工3日支；2023版程序有缺口，不作直接依据。", "劳动合同法第四条", "法务部", "2021版手册已自2023年6月1日起废止，不作为行为时直接适用的解除依据。"] },
      // 弱用法（证明签收）与限定式否定（不作直接依据）
      { where: "提交前核对 第 3 行", columns: CK_COLS, cells: [2, "签收记录", "调取签收记录，证明申请人签收2021版员工手册", "待补", "—", "人力资源部", "—"] },
      // 说版本沿革的
      { where: "提交前核对 第 4 行", columns: CK_COLS, cells: [3, "版本沿革", "核对2021版年休假规则与2023版对照，证明两版差异", "待补", "—", "法务部", "—"] },
    ],
  };
  assert.deepEqual(selfCheck([answer, list]).filter((i) => i.key.startsWith("self|")), []);
});

test("同依据多处不一致：同一份核对清单里明说“主依据”与另一行“不作为……直接依据”——报；改成一个口径后同一 key 不再出现（回看据此判落实）", () => {
  const mk = (fact: string): AmountDoc => ({
    filename: "提交前核对清单.xlsx",
    kind: "xlsx",
    paragraphs: [],
    rows: [
      { where: "提交前核对 第 2 行", columns: CK_COLS, cells: [1, "规章制度版本", "2021版手册不作为2026年解除的直接依据。", "已调整", "—", "法务部", "—"] },
      { where: "待确认事实 第 3 行", columns: FACT_COLS, cells: ["事实2", "解除事实", "解除通知书", "待确认", fact] },
    ],
  });
  assert.deepEqual(selfCheck([mk("与2021版主依据同一事实核对")]).map((i) => [i.key, i.must]), [["self|手册@2021|提交前核对清单.xlsx", true]]);
  assert.deepEqual(selfCheck([mk("与劳动法第二十五条第（二）项同一事实核对")]), []);
});

test("同依据多处不一致：内部备忘录（非递交文书、非核对清单）里的口径不一为须核；只有弱用法的也是须核", () => {
  const memo: AmountDoc = {
    filename: "案情分析备忘录.docx",
    kind: "docx",
    rows: [],
    paragraphs: [
      { where: "一 第 1 段", text: "本案以《员工手册（2021版）》第5.3条第（5）项为主要依据。" },
      { where: "二 第 1 段", text: "《员工手册（2021版）》已废止，不作为本案依据。" },
    ],
  };
  assert.deepEqual(selfCheck([memo]).map((i) => [i.key, i.must]), [["self|手册@2021|案情分析备忘录.docx", false]]);
  const weakOnly: AmountDoc = {
    filename: "劳动仲裁答辩书.docx",
    kind: "docx",
    rows: [],
    paragraphs: [
      { where: "一 第 1 段", text: "上述签收记录证明申请人已阅知2021版员工手册。" },
      { where: "二 第 1 段", text: "2021版手册已废止，不作为本案依据，仅作背景说明。" },
    ],
  };
  assert.deepEqual(selfCheck([weakOnly]).map((i) => [i.key, i.must]), [["self|手册@2021|劳动仲裁答辩书.docx", false]]);
});

test("泛称归并与连词：“2021版制度”归到唯一的 2021 年版手册；“2023版及合同第五条”不再认出“2023年版合同”", () => {
  const doc: AmountDoc = {
    filename: "提交前核对清单.xlsx",
    kind: "xlsx",
    paragraphs: [],
    rows: [
      { where: "表 第 2 行", columns: ["项", "说明"], cells: ["《员工手册（2021版）》", "以2021版制度为主依据"] },
      { where: "表 第 3 行", columns: ["项", "说明"], cells: ["通知", "通知援引2023版及合同第五条"] },
      { where: "表 第 4 行", columns: ["项", "说明"], cells: ["《员工手册（2023版）》", "2023版手册不作为本次解除的依据"] },
    ],
  };
  const roles = explainRoles([doc]);
  assert.ok(roles.some((r) => r.object === "《员工手册（2021版）》" && r.sign === "依据" && r.grade === "strong"), JSON.stringify(roles, null, 1));
  assert.ok(roles.some((r) => r.object === "《员工手册（2023版）》" && r.sign === "不作依据"), JSON.stringify(roles, null, 1));
  assert.ok(!roles.some((r) => /合同/.test(r.object)), JSON.stringify(roles, null, 1));
});

test("重复编号：文件名只是修饰语的不算同一份（m25-L-1 证据目录原句“《员工手册（2021版）》”与“2021版员工手册民主程序及申请人签收材料”）；摘录、“及……”照旧算", () => {
  const catalog = (names: string[]): AmountDoc => ({
    filename: "证据目录-澜栖劳动仲裁.xlsx",
    kind: "xlsx",
    paragraphs: [],
    rows: names.map((n, i) => evRow(i + 1, [`证据${i + 1}`, n, "人力资源部", "以实际装订页数为准", "复印件", "证明制度内容", "第一项"])),
  });
  const dup = (names: string[]) => selfCheck([catalog(names)]).filter((i) => i.key.startsWith("evdup|"));
  assert.deepEqual(dup(["劳动合同（2024年续订）", "《员工手册（2021版）》", "2021版员工手册民主程序及申请人签收材料"]), []);
  assert.deepEqual(dup(["《员工手册（2021版）》", "《员工手册（2021版）》签收记录"]), [], "签收记录是另一份材料");
  assert.equal(dup(["《员工手册（2021版）》", "《员工手册（2021版）》摘录"]).length, 1, "全文与摘录是同一份文件");
  assert.equal(dup(["《员工手册（2023版）》及2021版条款对比材料", "《员工手册（2023版）》摘录及企业微信发布、已读记录"]).length, 1, "m25-r3（d）照旧报");
  assert.equal(dup(["2021版员工手册", "2021版员工手册第5.3条"]).length, 1, "不带书名号的全文与某一条照旧报");
});

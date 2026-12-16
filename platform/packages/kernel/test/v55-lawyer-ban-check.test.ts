/** 律师写明不进对外文书的内容（D-471）：取得准、核得到、复核要求也压不过。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AmountDoc } from "../src/services/amount-check.ts";
import { checkAnswerGaps } from "../src/services/answer-gap-check.ts";
import { AGAINST_LAWYER, type ReviewFinding, followUpMessages, fixPrompt } from "../src/services/independent-review.ts";
import { banCheckMessages, bansBlock, bansIn, checkInternalExhibits, checkLawyerBans, downgradeAgainstBans, parseBanCheck, totalledForThem } from "../src/services/lawyer-ban-check.ts";

const word = (filename: string, text: string): AmountDoc => ({ filename, kind: "docx", paragraphs: [{ where: "一、", text }] }) as AmountDoc;
const sheet = (filename: string, rows: string[][]): AmountDoc => ({ filename, kind: "xlsx", rows: rows.map((cells, i) => ({ where: `第${i + 2}行`, cells })) }) as AmountDoc;
const SCOPE = "公司是就岗位逐人协商，不构成第四十一条的裁员。减员人数不就其表态，答辩书不写具体人数，等我核实口径后再定。";
const PAY = "不足三十日，公司选择额外支付一个月工资；认可已付8,000元。已付数额是否足额，答辩书不表态，另行提示我。";
const bans = bansIn([{ at: "一次减员近二十人，应当履行裁员程序", text: SCOPE }, { at: "支付代通知金", text: PAY }, { at: "违法解除", text: "解除有法定依据，不应支付赔偿金；不认可申请人的算法" }]);

test("从律师的范围里取出“不写”的那几句，普通的否认不算", () => {
  assert.deepEqual(bans.map((b) => b.text), ["减员人数不就其表态，答辩书不写具体人数，等我核实口径后再定", "已付数额是否足额，答辩书不表态，另行提示我"]);
  const t = bansBlock(bans);
  assert.match(t, /优先于论点提纲、说理参考、复核意见/);
  assert.match(t, /关于“一次减员近二十人/);
  assert.equal(bansBlock([]), "");
});

test("写出人数：必改；没有这道禁令、对方自己写的数、核对清单里写的，不报", () => {
  const bad = word("劳动仲裁答辩书.docx", "本次关库9人系个别解除，3人系协商一致离职，按在册120人计算占7.5%。");
  const hit = checkLawyerBans([bad], bans, "一次减员近二十人");
  assert.equal(hit[0]?.key, "ban-headcount|劳动仲裁答辩书.docx");
  assert.ok(hit[0]!.must && hit[0]!.regress && !hit[0]!.judge);
  assert.equal(checkLawyerBans([bad], [], "").length, 0);
  assert.equal(checkLawyerBans([word("劳动仲裁答辩书.docx", "申请人称一次解除12人，与本人解除依据无关。")], bans, "一次解除12人").length, 0);
  assert.equal(checkLawyerBans([{ ...bad, filename: "提交前核对清单.docx" } as AmountDoc], bans, "").length, 0);
  assert.equal(checkLawyerBans([word("劳动仲裁答辩书.docx", "公司与各岗位人员逐人协商，分别处理。")], bans, "").length, 0);
});

test("是否足额不表态：应付标准与已付数并列就是露底；只写已付不报", () => {
  const paid = "公司已于11月支付额外一个月工资8,000元。";
  const hit = checkLawyerBans([word("劳动仲裁答辩书.docx", `申请人上一个月应发工资为9,600.00元，并非其按十二个月平均工资计算的11,300.00元。${paid}`)], bans, "");
  assert.equal(hit[0]?.key, "ban-pay-gap|劳动仲裁答辩书.docx");
  assert.equal(checkLawyerBans([word("劳动仲裁答辩书.docx", paid)], bans, "").length, 0);
  assert.equal(checkLawyerBans([word("劳动仲裁答辩书.docx", `申请人主张标准为9,600.00元。${paid}`)], bans, "按9,600.00元支付").length, 0);
  assert.equal(checkLawyerBans([word("劳动仲裁答辩书.docx", `申请人不能在不区分法定工资标准的情况下，再按9,600.00元请求一笔全额代通知金。${paid}`)], bans, "").length, 0);
});

test("标着内部的会议纪要进了证据目录：必改；制度带保密字样、没进目录的不报", () => {
  const ms = [{ filename: "04-东仓搬迁专题会议纪要.docx", content: "东仓搬迁专题会议纪要\n密级：内部\n人工成本力争下降" }, { filename: "02-员工手册.docx", content: "员工手册\n内部资料，请勿外传" }];
  const hit = checkInternalExhibits([sheet("证据目录.xlsx", [["证据二", "员工手册", "制度依据"], ["证据三", "《东仓搬迁专题会议纪要》", "证明搬迁"]])], ms);
  assert.equal(hit.length, 1);
  assert.equal(hit[0]!.where, "第3行");
  assert.equal(checkInternalExhibits([sheet("提交前核对清单.xlsx", [["3", "东仓搬迁专题会议纪要", "不交"]])], ms).length, 0);
});

test("复核要求把人数写进去：降为建议、标明与律师冲突；要求删掉的照改", () => {
  const f = (fix: string): ReviewFinding => ({ no: 2, where: "一（三）", problem: "裁员抗辩太抽象", basis: "材料载明", fix, must: true, level: "must" }) as ReviewFinding;
  const [down] = downgradeAgainstBans([f("在本段补入公司的归集口径及算式，写明个别解除9人、未达裁减人数标准")], bans, AGAINST_LAWYER);
  assert.equal(down!.must, false);
  assert.ok(down!.problem.startsWith(AGAINST_LAWYER));
  assert.equal(downgradeAgainstBans([f("删去正文写出的9人与比例")], bans, AGAINST_LAWYER)[0]!.must, true);
  assert.equal(downgradeAgainstBans([f("补入写明9人的算式")], [], AGAINST_LAWYER)[0]!.must, true);
});

test("修改轮与回看都带着禁令", () => {
  const f = { no: 1, where: "一", problem: "没写人数", basis: "", fix: "补入", must: true } as ReviewFinding;
  const block = bansBlock(bans);
  assert.match(fixPrompt("pleading", [f], "", 600_000, [], [], [], 0, block), /答辩书不写具体人数/);
  const user = followUpMessages({ findings: [f], handling: "已改", docs: [{ filename: "a.docx", text: "x" }], hints: [], bans: block })[1]!.content;
  assert.match(user, /判“理由成立”；文件照意见写了，判“未落实”/);
});

test("律师交代起草人的话抄进正文：“不作绝对否认”“仍在核对”也算", () => {
  const run = (s: string) => checkAnswerGaps([word("劳动仲裁答辩书.docx", s)], []).filter((x) => x.key.startsWith("stance-echo")).length;
  assert.equal(run("对考勤系统之外的到岗情况，公司结合现有记录继续核查，不作无依据的绝对否认。"), 1);
  assert.equal(run("公司不予否认该笔款项已经发放。"), 0);
  assert.equal(run("申请人应就超出审批记录的日期与工时举证。"), 0);
});

test("“只陈述”“不得写相反的话”“放到提示里”都算律师的限制", () => {
  const got = bansIn([{ at: null, text: "只陈述公司已将理由通知工会并收到回复。不得写工会同意。公司没有书面答复一事不主动写，放到提示里。说明系本人手写。只写明日期即可。" }]).map((b) => b.text);
  assert.deepEqual(got, ["只陈述公司已将理由通知工会并收到回复", "不得写工会同意", "公司没有书面答复一事不主动写，放到提示里"]);
});

test("专门核一次：没有限制、没有对外文书就不发请求；内部说明只作对照", () => {
  const docs = [{ filename: "劳动仲裁答辩书.docx", text: "工会建议记过。" }, { filename: "庭前待办与风险清单-劳动仲裁答辩书.docx", text: "清单原文" }];
  assert.equal(banCheckMessages({ bans: [], docs, materials: [] }), null);
  assert.equal(banCheckMessages({ bans, docs: [docs[1]!], materials: [] }), null);
  const user = banCheckMessages({ bans, docs, materials: [{ filename: "10-情况说明（致法务部）.docx", text: "给过提纲" }, { filename: "02-员工手册.docx", text: "手册原文" }] })![1]!.content;
  assert.ok(user.includes("给过提纲") && user.includes("工会建议记过"));
  assert.ok(!user.includes("手册原文") && !user.includes("清单原文"));
});

test("小核对的结论：原句在文书里找得到才算；同一条在同一份文件里合成一条；“无”不算", () => {
  const docs = [{ filename: "劳动仲裁答辩书.docx", text: "书面说明又独立重复主要事实。工会复函同时提出记大过的建议。工会的建议不等于公司接受。" }];
  const got = parseBanCheck("1｜劳动仲裁答辩书.docx｜工会复函同时提出记大过的建议｜超出｜删掉\n1｜《劳动仲裁答辩书》｜“工会的建议不等于公司接受”｜超出｜删掉\n2｜劳动仲裁答辩书.docx｜文书里没有的一句话编出来的｜超出｜删掉\n9｜劳动仲裁答辩书.docx｜书面说明又独立重复主要事实｜没有这一条｜删掉", bans, docs);
  assert.equal(got.length, 1);
  assert.equal(got[0]!.key, "ban-said|1|劳动仲裁答辩书.docx");
  assert.ok(got[0]!.must && got[0]!.regress && got[0]!.problem.includes("不等于公司接受"));
  assert.equal(parseBanCheck("无", bans, docs).length, 0);
});

test("工会复函建议改作别的处分：进证据目录要提；只列通知工会的函不提", () => {
  const ms = [{ filename: "06-工会往来函件.docx", content: "工会复函\n工会认为报销行为确有违纪，建议改作记大过处分。" }];
  const run = (name: string) => checkAnswerGaps([word("劳动仲裁答辩书.docx", "答辩人依法解除劳动合同，解除合法。"), sheet("证据目录.xlsx", [["证据五", name, "证明已通知工会"]])], [], [], ms).filter((x) => x.key.startsWith("catalog-union-reply")).length;
  assert.equal(run("征求工会意见的函及工会复函"), 1);
  assert.equal(run("关于拟解除劳动合同征求工会意见的函"), 0);
});

test("核对清单引的证据编号超出目录：报出；引对方的证据、编号在内的不报", () => {
  const catalog = sheet("证据目录.xlsx", [["1", "劳动合同", "证明关系"], ["2", "员工手册", "证明制度"], ["3", "谈话笔录", "证明承认"]]);
  const run = (cell: string) => checkAnswerGaps([word("劳动仲裁答辩书.docx", "答辩人依法解除劳动合同，解除合法。"), catalog, sheet("提交前核对清单.xlsx", [["1", cell, "递交前"]])], [], [], []).filter((x) => x.key.startsWith("exhibit-beyond")).length;
  assert.equal(run("证据二、三、十三原件"), 1);
  assert.equal(run("证据二、三原件"), 0);
  assert.equal(run("核对申请人证据12"), 0);
});

test("律师写明不替对方算总额：乘出来的必改；只驳基数、算年休假、没有这道限制的不报", () => {
  const no = bansIn([{ at: "支付违法解除赔偿金", text: "全部不认可。正文不要替对方算如果违法该赔多少。" }]);
  assert.equal(no.length, 1);
  const sum = word("劳动仲裁答辩书.docx", "月平均工资为17,887.26元；赔偿金17,887.26元×6个月×2倍＝214,647.12元。以上不代表认可应付。");
  assert.equal(checkLawyerBans([sum], no, "")[0]?.key, "ban-total|劳动仲裁答辩书.docx");
  assert.equal(checkLawyerBans([sum], [], "").length, 0);
  assert.equal(checkLawyerBans([{ ...sum, filename: "提交前核对清单.docx" } as AmountDoc], no, "").length, 0);
  assert.equal(checkLawyerBans([word("劳动仲裁答辩书.docx", "月平均工资为214,647.13÷12＝17,887.26元。未休年休假工资17,408.33÷21.75×9×200%＝14,406.84元。")], no, "").length, 0);
  assert.ok(totalledForThem("按6个月工资的二倍计算＝214,647.12元", no));
  const him = bansIn([{ at: "月平均工资10,450.80元", text: "点明口径错在哪里就行，不要替他重算一个赔偿总额。" }]);
  assert.ok(totalledForThem("赔偿金应按9,319.17元×8个月×2计算，为149,106.72元。", him));
  assert.equal(totalledForThem("申请人工作年限折为8个月工资，月平均工资为9,319.17元。", him), null);
  assert.equal(totalledForThem("2026年10月30日解除，工作2026天，为违法解除争议。", him), null);
});

test("“不要拿来抗辩”“正文不提”“不引”“等看到原件再质证”都算限制", () => {
  const t = "手册第二十二条不要拿来抗辩。电脑没有归还的事正文不提。正文一句话带过，不引手册第四十三条。微信截图等看到原件再质证。解除有法定依据，不应支付赔偿金。奖金不从工资里剔除。";
  assert.deepEqual(bansIn([{ at: null, text: t }]).map((b) => b.text.slice(0, 6)), ["手册第二十二", "电脑没有归还", "正文一句话带", "微信截图等看"]);
});

test("答辩书认可给付、清单没先问客户同不同意：必改；问了的、没有认可给付的不报", () => {
  const run = (para: string, row: string) => checkAnswerGaps([word("劳动仲裁答辩书.docx", para), sheet("提交前核对清单.xlsx", [["1", "付款", row]])], [], [], []).filter((x) => x.key.startsWith("pay-unasked")).length;
  assert.equal(run("公司同意支付未休年休假工资14,406.84元。", "认可合计14,406.84元，决定支付日期、批次并留存凭证"), 1);
  assert.equal(run("公司同意支付未休年休假工资14,406.84元。", "认可支付14,406.84元：是否同意？最晚11月18日答复"), 0);
  assert.equal(run("请求驳回申请人的全部仲裁请求。", "核对原件"), 0);
});

test("对方要求返还工资扣款、清单没提两成上限：交复核看；正文引“起诉前补正”却没说已经补正：交复核看", () => {
  const run = (para: string, row: string, claims: string[]) => checkAnswerGaps([word("劳动仲裁答辩书.docx", para), sheet("提交前核对清单.xlsx", [["1", "扣款", row]])], claims).map((x) => [x.key.split("|")[0], x.judge]);
  assert.deepEqual(run("不同意返还。", "没有书面同意扣款", ["公司应返还从工资中扣除的1,860元医疗费"]), [["deduct-cap", true]]);
  assert.deepEqual(run("不同意返还。", "当月工资 20% 为1,236.59元，实际扣了1,860元", ["公司应返还从工资中扣除的1,860元医疗费"]), []);
  assert.deepEqual(run("关于工会程序，司法解释第四十七条规定了起诉前补正的情形。", "x", []), [["union-cure-hint", true]]);
  assert.deepEqual(run("关于工会程序，解释第四十七条规定，未事先通知工会的应支付赔偿金，但起诉前用人单位已经补正有关程序的除外。", "x", []), [["union-cure-hint", true]], "法条原文里的“已经补正”不算我方说过已补正");
  assert.deepEqual(run("公司已将理由书面通知工会，起诉前已经补正有关程序，工会复函无异议。", "x", []), []);
  assert.deepEqual(run("公司工会已于2026年9月22日出具书面意见，程序在起诉前已经补正。", "x", []), []);
});

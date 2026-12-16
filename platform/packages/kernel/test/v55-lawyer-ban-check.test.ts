/** 律师写明不进对外文书的内容（D-471）：取得准、核得到、复核要求也压不过。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AmountDoc } from "../src/services/amount-check.ts";
import { checkAnswerGaps } from "../src/services/answer-gap-check.ts";
import { AGAINST_LAWYER, type ReviewFinding, followUpMessages, fixPrompt } from "../src/services/independent-review.ts";
import { banCheckMessages, bansBlock, bansIn, checkInternalExhibits, checkLawyerBans, downgradeAgainstBans, parseBanCheck } from "../src/services/lawyer-ban-check.ts";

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

test("律师要求写的话没写到：原话在律师的交代里找得到才算，交复核判断；认可、不认可这类表态不列", () => {
  const docs = [{ filename: "劳动仲裁答辩书.docx", text: "公司已赔付客户。" }, { filename: "证据目录.xlsx", text: "赔付协议" }];
  const orders = [{ at: "保险已赔付", text: "不认可事后的保险理赔能否定失职行为造成了损害。是否投保不写进答辩书。" }];
  const got = parseBanCheck("缺｜劳动仲裁答辩书.docx｜不认可事后的保险理赔能否定失职行为造成了损害｜只说与协议不符｜补在损失一段\n缺｜劳动仲裁答辩书.docx｜律师从没说过的一句话在这里｜无｜补", bans, docs, orders);
  assert.equal(got.length, 1);
  assert.ok(got[0]!.judge && got[0]!.must && !got[0]!.regress);
  const [sys, user] = banCheckMessages({ bans, docs, materials: [], orders })!;
  assert.match(sys!.content, /缺｜文件名/);
  assert.match(user!.content, /律师对各项主张的交代/);
  assert.doesNotMatch(banCheckMessages({ bans, docs, materials: [] })![0]!.content, /缺｜文件名/);
});

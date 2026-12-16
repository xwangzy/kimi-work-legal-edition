/** 答辩类文书收尾的几处漏写、写反（V55 第 26 轮真实复验查出来的）：每条都有真实原句与不该报的反例。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AmountDoc } from "../src/services/amount-check.ts";
import { checkAnswerGaps } from "../src/services/answer-gap-check.ts";
import { admitPart, checkLaborAnswer } from "../src/services/cross-exam-check.ts";
import { checkOwnRecord } from "../src/services/own-record-check.ts";

const doc = (filename: string, ...t: string[]): AmountDoc => ({ filename, kind: "docx", paragraphs: t.map((text, i) => ({ where: `第 ${i + 1} 段`, text })), rows: [] }) as AmountDoc;
const sheet = (filename: string, ...rows: string[][]): AmountDoc => ({ filename, kind: "xlsx", paragraphs: [], rows: rows.map((cells, i) => ({ where: `第 ${i + 1} 行`, cells, columns: [] })) }) as unknown as AmountDoc;
const keys = (docs: AmountDoc[], theirs: string[] = [], notices: string[] = []) => checkAnswerGaps(docs, theirs, notices).map((x) => x.key.split("|")[0]);
const CLAIM = "申请人的年休假申请已由部门负责人在系统中点击同意。";

test("主语写反：对方的主张写成“申请人认可”；对方真的自认、我方认可的不报", () => {
  const f = "劳动仲裁答辩书.docx";
  assert.deepEqual(keys([doc(f, "申请人认可部门负责人在系统中点击同意，但单一环节意见不等于已完成审批。")], [CLAIM]), ["they-admit"]);
  assert.deepEqual(keys([doc(f, "被申请人认可部门负责人在系统中点击同意。", "申请人认可已收到2021版员工手册并签字确认。")], [CLAIM]), []);
});

test("第一百零八条说的是证明标准：拿来说由谁举证的必改；与第九十条并引、讲高度可能性的不报", () => {
  const law = "《最高人民法院关于适用〈中华人民共和国民事诉讼法〉的解释》";
  assert.deepEqual(keys([doc("民事答辩状.docx", `依照${law}第一百零八条，被答辩人应对其主张的违约事实承担举证证明责任。`)]), ["burden-article"]);
  assert.deepEqual(keys([doc("民事答辩状.docx", `依照${law}第九十条、第一百零八条，被答辩人应承担举证证明责任。`, `依照${law}第一百零八条，其证据没有达到高度可能性，应承担举证证明责任不能完成的后果。`, "依照《中华人民共和国民法典》第一百零八条，承担举证证明责任。")]), []);
});

test("“此致”并进前一段、证据写在目录表外：必改；单独成段的不报", () => {
  const table = { rows: [["证据1", "合同", "x"], ["证据2", "送货单", "y"]].map((cells, i) => ({ where: `第 ${i + 1} 行`, cells })) };
  const bad = { ...doc("民事答辩状.docx", "证据8：送达回证，证明答辩期起算事实。此致", "某某人民法院"), ...table } as unknown as AmountDoc;
  const good = { ...doc("民事答辩状.docx", "送达情况见证据2。", "此致", "某某人民法院"), ...table } as unknown as AmountDoc;
  assert.deepEqual(keys([bad]), ["closing-glued", "catalog-row-outside"]);
  assert.deepEqual(keys([good]), []);
  assert.ok(keys([{ ...doc("民事答辩状.docx", "证据8：送达回证；证明目的：答辩期起算日。"), ...table } as unknown as AmountDoc]).includes("catalog-row-outside"), "我方证据写了证明目的，仍是漏在表外");
  // 对原告证据的意见也按“证据1：”起头：不是漏在表外的我方证据
  const theirs = { ...doc("民事答辩状.docx", "证据1：采购合同，真实性、合法性认可，不能证明答辩人逾期。", "此致"), ...table } as unknown as AmountDoc;
  const section = { filename: "代理词.docx", kind: "docx", paragraphs: [{ where: "二、对原告证据的意见 第 1 段", text: "证据3：检测报告，单方委托形成。" }], ...table } as unknown as AmountDoc;
  assert.deepEqual([keys([theirs]), keys([section])], [[], []]);
});

test("交了证据目录、正文没有一处编号：交复核；写了编号的、没有目录的不报", () => {
  const body = Array.from({ length: 9 }, (_, i) => `第${i + 1}点，答辩人已经按约履行。`);
  const cat = sheet("证据目录.xlsx", ["1", "合同"], ["2", "送货单"], ["3", "验收单"], ["4", "记录"]);
  assert.deepEqual(keys([doc("民事答辩状.docx", ...body), cat]), ["evidence-uncited"]);
  assert.deepEqual(keys([doc("民事答辩状.docx", ...body, "详见（证据2）。"), cat]), []);
  assert.deepEqual(keys([doc("民事答辩状.docx", ...body)]), []);
});

test("解除通知：全文没提、依据换了版本没提醒律师，各报一条；写了通知、清单提醒过的不报", () => {
  const notice = ["你违反《员工手册（2023版）》第5.3条第（6）项及《劳动合同》第五条，公司决定解除劳动合同。"];
  const main = "2021版《员工手册》第5.3条是本次解除劳动合同的依据，解除合法。";
  const list = (t: string) => sheet("提交前核对清单.xlsx", ["1", t]);
  assert.deepEqual(keys([doc("劳动仲裁答辩书.docx", main), list("核对考勤原件")], [], notice), ["notice-untold", "notice-basis-shift"]);
  assert.deepEqual(keys([doc("劳动仲裁答辩书.docx", main, "解除劳动合同通知书于2026年9月4日发出，次日签收，援引了劳动合同第五条。"), list("解除通知没有援引2021版，对方会说依据是事后更换的")], [], notice), []);
  assert.deepEqual(keys([doc("民事答辩状.docx", "双方已协商解除合同。")], [], notice), [], "不是劳动争议的不查");
});

test("只经管理层审议的材料：对方说没经民主程序时，不该列进证据目录；同一项写了职工大会的不报", () => {
  const a = doc("劳动仲裁答辩书.docx", "解除劳动合同合法，解除通知已送达。");
  const claim = ["该手册未经民主程序制定。"];
  assert.deepEqual(keys([a, sheet("证据目录.xlsx", ["10", "2023版《员工手册》、总经理办公会审议材料"])], claim), ["catalog-self-proof"]);
  assert.deepEqual(keys([a, sheet("证据目录.xlsx", ["10", "2021版《员工手册》、总经理办公会审议材料、职工大会记录"])], claim), []);
  assert.deepEqual(keys([a, sheet("证据目录.xlsx", ["10", "2023版《员工手册》、总经理办公会审议材料"])]), []);
});

test("仲裁答辩的十日写成自然日：必改；并列了工作日的、民事案件的不报", () => {
  const a = doc("劳动仲裁答辩书.docx", "驳回全部仲裁请求。");
  assert.deepEqual(keys([a, sheet("提交前核对清单.xlsx", ["1", "提交答辩书", "按十日自然日计算，11月9日届满"])]), ["answer-days"]);
  assert.deepEqual(keys([a, sheet("提交前核对清单.xlsx", ["1", "提交答辩书", "十个工作日，11月13日届满；按十日自然日算为11月9日，作保守控制日"])]), []);
  assert.deepEqual(keys([a, sheet("提交前核对清单.xlsx", ["1", "提交答辩书，十个工作日，11月13日届满"], ["2", "答辩的保守控制日：按自然日10日算，11月9日"])]), [], "分两行写的");
  assert.deepEqual(keys([doc("民事答辩状.docx", "驳回。"), sheet("提交前核对清单.xlsx", ["1", "提交答辩状", "按十日自然日计算"])]), []);
});

test("引我方聊天原话带出没写单位的数（“产能17.5”）：照样报；达到约定的、对方材料里有的、百分比与日期不报", () => {
  const mats = [{ filename: "01-买卖合同.docx", content: "单机连续运行产能不低于18箱/分钟。" }, { filename: "07-微信聊天摘录.txt", content: "我方：产能17.5，你们原纸还是偏湿" }];
  const own = (t: string, theirs = "") => checkOwnRecord([doc("民事答辩状.docx", t)], theirs, mats).map((x) => `${x.key.split("|")[0]}:${x.mark}`);
  assert.deepEqual(own("应结合同次沟通中答辩人关于“产能17.5，你们原纸还是偏湿”的回复审查。"), ["own-below:产能17.5"]);
  assert.deepEqual(own("应结合答辩人关于“产能17.5”的回复审查。", "截图：产能17.5"), []);
  assert.deepEqual(own("调整后产能18.3，运行正常；产能10%的波动属正常；产能17日恢复。"), []);
});

test("第 27 轮查出的五处：词写重、先认没付又说在付、自己写我方举证、开庭前就到期的“未到期”、证明目的写成“是否”", () => {
  const f = "劳动仲裁答辩书.docx";
  assert.deepEqual(keys([doc(f, "申请人任任视觉算法组高级算法工程师。")]), ["dup-word"]);
  assert.deepEqual(keys([doc(f, "申请人担任任何职务均须遵守制度；前任任职期间另计；逐一一一核对。")]), []);

  assert.deepEqual(keys([doc(f, "竞业限制补偿尚未支付属实。", "双方协议继续履行，答辩人依约按月支付补偿。")]), ["unpaid-vs-paying"]);
  assert.deepEqual(keys([doc(f, "竞业限制补偿尚未支付属实。", "自11月起，答辩人将按约定支付。")]), []);
  assert.deepEqual(keys([doc(f, "加班工资答辩人按月支付，有台账为证。")]), []);

  assert.deepEqual(keys([doc(f, "答辩人就减少劳动报酬所依据的考勤及绩效考核事实承担相应举证责任。")]), ["own-burden"]);
  assert.deepEqual(keys([doc(f, "申请人就加班事实承担举证责任。", "答辩人对委托过程不清楚，原告应就委托、检测过程承担举证责任。", "答辩人对考勤事实负有举证责任，现已提交考勤记录（证据七）。")]), []);

  const list = (t: string) => sheet("提交前核对清单.xlsx", ["1", "开庭：2026年12月3日 9:30"], ["2", t]);
  const body = doc(f, "10月补偿依约应于2026年11月15日前支付，截至2026年11月9日尚未届支付期。");
  assert.deepEqual(keys([body, list("核对考勤")]), ["due-before-hearing"]);
  assert.deepEqual(keys([body, list("10月补偿在开庭前已到期，到期即付")]), []);
  assert.deepEqual(keys([doc(f, "该笔补偿应于2026年12月15日前支付，尚未届支付期。"), list("核对考勤")]), []);

  const a = doc(f, "驳回全部仲裁请求。");
  assert.deepEqual(keys([a, sheet("证据目录.xlsx", ["15", "微信记录", "证明安排在家准备演示的内容及其是否包含上传的同意。"])]), ["catalog-purpose-open"]);
  assert.deepEqual(keys([a, sheet("证据目录.xlsx", ["15", "微信记录", "证明部门负责人仅安排在家准备演示。"])]), []);
});

test("标题编号倒了：先（一）后“一、”", () => {
  const at = (...hs: string[]): AmountDoc => ({ kind: "docx", filename: "民事答辩状.docx", paragraphs: hs.map((h) => ({ where: `${h} 第 1 段`, text: "不予认可。" })) });
  assert.deepEqual(keys([at("答辩意见", "（一）履行经过", "（二）维修", "一、关于第一项请求", "二、关于第二项请求")]), ["heading-flip"]);
  assert.deepEqual(keys([at("一、答辩请求", "二、事实与理由", "（一）履行经过", "（二）维修", "三、结论")]), []);
  assert.deepEqual(keys([at("（一）履行经过", "（二）维修")]), []);
});

test("首部漏案号；合同写明不属于质保范围的约定没用上", () => {
  const ms = [
    { filename: "09-应诉通知书.docx", content: "本院已受理，案号（2026）测0402民初88号。" },
    { filename: "01-设备买卖合同.docx", content: "5.4 买方应使用合格原纸（含水率8%～14%）。因原纸不合格造成的故障，不属于质保范围，卖方可提供有偿维修。" },
  ];
  const gap = (...t: string[]) => checkAnswerGaps([doc("民事答辩状.docx", ...t)], [], [], ms).map((x) => x.key.split("|")[0]);
  const over = "次日到场实测原纸含水率16.5%，超出合同约定的8%～14%范围。";
  assert.deepEqual(gap("答辩人：甲公司。", "因买卖合同纠纷一案，提出答辩。", over, "请求驳回。"), ["case-no", "exclusion-unused"]);
  assert.deepEqual(gap("答辩人：甲公司。", "因（2026）测0402民初88号买卖合同纠纷一案，提出答辩。", over, "依合同第5.4条，该故障不属于质保范围。"), []);
  assert.deepEqual(gap("答辩人：甲公司。", "因(2026)测0402民初88号一案，提出答辩。", "验收时原纸含水率12.6%，符合8%～14%的约定。", "请求驳回。"), []);
  // 应诉材料里有两个不同案号的，不猜
  assert.deepEqual(checkAnswerGaps([doc("民事答辩状.docx", "甲", "乙", "丙", "丁")], [], [], [ms[0]!, { filename: "传票.docx", content: "（2026）测0402民初99号" }]), []);
});

test("立论的条款出自对方质疑的那一版；劳动仲裁全套没提一裁终局", () => {
  const f = "劳动仲裁答辩书.docx";
  const claims = ["《员工手册（2023版）》未经民主程序制定。"];
  const body = doc(f, "《员工手册（2023版）》第4.7条规定年休假须经两级审批。", "答辩人依《员工手册（2021版）》第5.3条解除劳动合同合法。", "通知书于9月4日发出，即解除劳动合同通知。");
  const list = (...t: string[]) => sheet("提交前核对清单.xlsx", ...t.map((x, i): [string, string] => [String(i + 1), x]));
  const only = (docs: AmountDoc[]) => keys(docs, claims).filter((k) => /rule-version|final-award/.test(k ?? ""));
  assert.deepEqual(only([body, list("核对考勤", "核对工资台账")]), ["rule-version-split", "final-award"]);
  assert.deepEqual(only([body, list("第4.7条只见于2023版，这一版不被采纳时，改靠人力资源部事前否决的邮件", "年休假一项可能一裁终局，公司只能申请撤销")]), []);
  // 只用一版制度的，没有“两版打架”
  assert.deepEqual(only([doc(f, "《员工手册（2023版）》第4.7条规定年休假须经两级审批。", "解除劳动合同合法，已发解除劳动合同通知。"), list("一裁终局：待核")]), []);
});

test("律师定的是我方认可，正文写成“申请人认可”：必改；主语对的不报", () => {
  const f = "劳动仲裁答辩书.docx";
  const run = (t: string) => checkAnswerGaps([doc(f, t)], [], [], [], ["认可部门负责人在系统里点了同意；不认可已完成制度要求的审批\n"]).filter((x) => x.key.startsWith("we-admit")).map((x) => !!x.judge);
  assert.deepEqual(run("申请人认可部门负责人在系统中点击同意，但部门负责人单个环节的同意不等于审批完成。"), [false]);
  assert.deepEqual(run("答辩人认可部门负责人在系统中点击同意，但部门负责人单个环节的同意不等于审批完成。"), []);
  assert.deepEqual(run("申请人认可已收到2021版员工手册并签字确认。"), []);
});

test("工会没补正的代价、加回扣款没另列的数、写着“总经理办公会”的版本比对表：各报一条；写清楚的不报", () => {
  const f = "劳动仲裁答辩书.docx";
  const claims = ["公司解除前未通知工会。", "《员工手册（2023版）》未经民主程序制定。"];
  const body = doc(f, "解除劳动合同合法，已送达解除劳动合同通知书。", "计入加班费、将2026年8月旷工扣款3,310.34元作为应得项目还原的口径，赔偿金为421,948.32元。");
  const ms = [{ filename: "02-员工手册（2023版）摘录及版本比对.docx", content: "2023版经总经理办公会审议通过。" }];
  const run = (list: string[], cat: string) => checkAnswerGaps([body, sheet("提交前核对清单.xlsx", ...list.map((x) => [x]), ["一裁终局：待核"]), sheet("证据目录.xlsx", ["3", cat])], claims, [], ms).map((x) => x.key.split("|")[0]!).filter((k) => /union|addback|catalog-self/.test(k));
  assert.deepEqual(run(["工会通知：立即书面通知工会主席", "剔除加班费且不加回旷工扣款，赔偿金为369,189.72元"], "《员工手册（2023版）》摘录及版本比对材料"), ["union-cost", "addback-split", "catalog-self-proof"]);
  assert.deepEqual(run(["工会通知：违纪成立也要在一审起诉前补正，补不上仍可能付赔偿金421,948.32元", "计入加班费、不加回旷工扣款为418,637.88元"], "《员工手册（2023版）》摘录"), []);
});

test("清单换个叫法（“复核与提交清单”）照样查；证据清单、问题清单不算", () => {
  const body = doc("劳动仲裁答辩书.docx", "解除劳动合同合法，已送达解除劳动合同通知书。");
  const run = (name: string) => checkAnswerGaps([body, sheet(name, ["工会通知：立即书面通知"], ["核对台账"])], ["公司解除前未通知工会。"]).some((x) => x.key.startsWith("union-cost"));
  // 工会已答复无异议、合同期满终止的，不挂这个代价
  const union = (claims: string[], materials: { filename: string; content: string }[] = []) => checkAnswerGaps([body, sheet("核对清单.docx", ["工会通知：立即书面通知"], ["核对台账"])], claims, [], materials).some((x) => x.key.startsWith("union-cost"));
  assert.equal(union(["公司应支付违法终止劳动合同赔偿金。", "公司终止劳动合同前未通知工会。"]), false);
  assert.equal(union(["公司解除前未通知工会。"], [{ filename: "工会答复.docx", content: "工会委员会复函：对解除贺某劳动合同的决定无异议。" }]), false);
  assert.equal(union(["公司解除前未通知工会。"]), true);
  assert.deepEqual(["劳动仲裁答辩复核与提交清单（内部）.xlsx", "递交前待办清单.xlsx", "提交前核对清单.xlsx", "证据清单.xlsx", "问题清单.xlsx"].map(run), [true, true, true, false, false]);
});

test("对外证据目录写“原件待取得”＝告诉对方证据没到手；附在正文后的目录一样查，留空的不报", () => {
  const run = (cell: string) => {
    const d = doc("劳动仲裁答辩书.docx", "解除劳动合同合法，已送达解除劳动合同通知书。");
    const rows = [["序号", "证据名称", "证明目的", "原件或复印件"], ["1", "劳动合同", "证明劳动关系", "复印件"], ["2", "考勤表", "证明未到岗", "复印件"], ["3", "人事邮件", "证明已通知", cell]].map((cells, i) => ({ where: `表格第 ${i + 1} 行`, cells }));
    return checkAnswerGaps([{ ...d, rows }], []).filter((x) => x.key.startsWith("catalog-not-in-hand"));
  };
  assert.equal(run("原件待取得").length, 1);
  assert.equal(run("").length, 0);
});

test("律师定了按 2021 版解除，正文写“符合 2023 版”→ 必改；只在转述通知时提到另一版的不报", () => {
  const run = (s: string) => checkAnswerGaps([doc("劳动仲裁答辩书.docx", `申请人连续旷工，${s}`)], ["2023版手册未经民主程序。"], [], [], ["不就该版制定程序作认可；解除依据为2021版第5.3条与劳动合同第五条"]).filter((x) => x.key.startsWith("basis-against-lawyer"));
  assert.equal(run("符合《员工手册（2023版）》第5.3条第（6）项累计旷工3日的情形。").length, 1);
  assert.equal(run("符合《员工手册（2021版）》第5.3条第（5）项连续旷工3日的情形。").length, 0);
  assert.equal(run("解除通知援引的《员工手册（2023版）》第5.3条与2021版同条一致。").length, 0);
});

test("正文替我方认可了律师没定过的事 → 交复核判断；定过的、写“即使”的、金额请求不报；一项都没定过不查", () => {
  const run = (s: string, admitted: string[] = ["公司解除前未通知工会。", "认可部门负责人安排过在家准备演示"]) => checkAnswerGaps([doc("劳动仲裁答辩书.docx", s)], [], [], [], [], admitted).filter((x) => x.key.startsWith("own-admit-undecided"));
  const r = run("公司认可员工手册没有经过职工代表大会讨论。");
  assert.equal(r.length, 1);
  assert.equal(r[0]!.judge, true);
  assert.equal(run("公司认可解除通知作出前未将解除理由通知工会。").length, 0);
  assert.equal(run("即使员工手册没有经过职工代表大会讨论，也不影响合同约定。").length, 0);
  assert.equal(run("公司认可第三项请求中的19,803.28元。").length, 0);
  assert.equal(run("公司认可员工手册没有经过职工代表大会讨论。", []).length, 0);
});

test("“尚未届至付款日”也算拿没到期作抗辩；主语写“公司”的举证责任一样报", () => {
  const d = doc("劳动仲裁答辩书.docx", "10月补偿应于2026年11月15日前支付，截至目前尚未届至付款日。", "公司对解除所依据的事实承担举证责任。");
  const k = keys([d, sheet("提交前核对清单.xlsx", ["开庭", "2026年12月3日14时开庭"], ["补偿", "按期支付"])]);
  assert.ok(k.includes("due-before-hearing"), k.join(","));
  assert.ok(k.includes("own-burden"), k.join(","));
});

test("律师交代起草人的“不就……作认可”抄进正文 → 必改；写“不予认可”“不构成认可”的不报", () => {
  const run = (s: string) => checkAnswerGaps([doc("劳动仲裁答辩书.docx", s)], []).filter((x) => x.key.startsWith("stance-echo"));
  assert.equal(run("对申请人提出的未通知工会主张，公司不就是否通知作认可。").length, 1);
  assert.equal(run("公司不就制定程序作认可。")[0]!.judge, undefined);
  assert.equal(run("对超出部分不予认可，该核算不构成对违法解除的认可。").length, 0);
});

test("“经通知后连续 3 日不到岗”：正文自己写的通知日在中间，不够 3 日 → 必改；起止日写清、通知在缺勤前的不报", () => {
  const run = (...t: string[]) => checkAnswerGaps([doc("劳动仲裁答辩书.docx", ...t)], []).filter((x) => x.key.startsWith("after-notice-days"));
  const facts = "公司并于9月9日电话通知申请人返岗。申请人9月8日至10日连续3日未打卡到岗，9月11日返岗。";
  const r = run(facts, "申请人在病假申请被驳回并经通知返岗后连续3日不到岗，符合第7.1款的情形。");
  assert.equal(r.length, 1);
  assert.equal(r[0]!.judge, undefined);
  assert.match(r[0]!.problem, /最多 2 日/);
  assert.equal(run(facts, "申请人9月8日至10日连续3日未到岗，符合第7.1款的情形。").length, 0);
  assert.equal(run("公司于9月7日电话通知申请人返岗。申请人9月8日至10日未到岗。", "申请人经通知返岗后连续3日不到岗。").length, 0);
});

test("转述解除理由时写进通知书没有的事 → 必改；照原话写、另起一句写经过的不报", () => {
  const notice = "你于9月8日、9日、10日连续3日未到岗，所提交的病假申请因未提供二级以上医院诊断证明，未获批准，按旷工处理。";
  const run = (s: string) => checkAnswerGaps([doc("劳动仲裁答辩书.docx", s)], [], [notice]).filter((x) => x.key.startsWith("notice-reason-added"));
  assert.equal(run("公司于9月15日以申请人病假申请被驳回、经电话通知返岗仍不到岗而连续3日缺勤为由，依据员工手册通知申请人解除劳动合同。").length, 1);
  assert.equal(run("公司于9月15日以申请人连续3日未到岗、病假申请未获批准并按旷工处理为由，通知申请人解除劳动合同。").length, 0);
  assert.equal(run("其间公司曾电话通知申请人返岗。公司以申请人连续3日未到岗为由解除劳动合同。").length, 0);
});

test("证据目录单列“手册修订记录”，材料里写的是只经办公会审议 → 交复核判断；材料没有这一句的不报", () => {
  const run = (content: string) =>
    checkAnswerGaps(
      [doc("劳动仲裁答辩书.docx", "答辩人以严重违反规章制度为由解除劳动合同，解除合法。"), sheet("证据目录.xlsx", ["证据八", "《员工手册（2022年修订版）》修订记录", "证明公示施行时间"])],
      ["员工手册未经民主程序制定"],
      [],
      [{ filename: "02-员工手册摘录.docx", content }],
    ).filter((x) => x.key.startsWith("catalog-self-proof"));
  assert.equal(run("本手册经2022年3月28日公司总经理办公会审议通过。").length, 1);
  assert.equal(run("本手册经职工代表大会讨论通过。").length, 0);
});

test("自己引“用人单位负举证责任” → 交复核判断；说已经提交证据的、转述对方说法的不报", () => {
  const run = (s: string) => checkAnswerGaps([doc("劳动仲裁答辩书.docx", s)], []).filter((x) => /burden/.test(x.key));
  assert.deepEqual(run("第四十四条规定，因减少劳动报酬发生的争议，用人单位负举证责任。").map((x) => [x.key.split("|")[0], x.judge]), [["employer-burden-quoted", true]]);
  assert.equal(run("关于用人单位应承担的举证责任，公司已提交考核记录（证据五）。").length, 0);
});

test("认可比对认数字：律师写“2024年未休5天”，正文写“2024年未休年休假5天、2025年未休10天”不算没定过", () => {
  const run = (admitted: string[]) => checkAnswerGaps([doc("劳动仲裁答辩书.docx", "公司认可申请人2024年未休年休假5天、2025年未休10天。")], [], [], [], [], admitted).filter((x) => x.key.startsWith("own-admit"));
  assert.equal(run(["认可2024年未休5天、2025年未休10天"]).length, 0);
  assert.equal(run(["认可收到应诉通知书"]).length, 1);
});

test("清单是表格、开庭与日期分在两格，也取得到开庭日；证据目录是 Word 时正文没写编号也报", () => {
  const d = doc("劳动仲裁答辩书.docx", "10月补偿应于2026年11月15日前支付，尚未届支付期。", ...Array.from({ length: 8 }, (_, i) => `第${i}段事实。`));
  const list = sheet("提交前核对清单.xlsx", ["开庭", "2026-12-03 14:00", "第六仲裁庭"], ["补偿", "按期支付"]);
  const cat = { ...doc("证据目录.docx", "目录"), rows: ["一", "二", "三", "四"].map((n, i) => ({ where: `第 ${i + 1} 行`, cells: [`证据${n}`, "合同", "证明约定"] })) } as unknown as AmountDoc;
  const k = keys([d, list, cat]);
  assert.ok(k.includes("due-before-hearing"), k.join(","));
  assert.ok(k.includes("evidence-uncited"), k.join(","));
});

test("律师写的“不就……作认可”“即使……”不算定过认可", () => {
  assert.equal(admitPart("不就部门负责人是否安排作认可；即使安排过在家准备演示，也不等于同意上传代码"), "");
  assert.equal(admitPart("认可提交过病假申请；不认可证明符合手册").trim(), "认可提交过病假申请");
});

test("请了病假、交了证明被公司驳回：清单没写旷工可能不成立 → 交复核判断；写了的不报", () => {
  const d = doc("劳动仲裁答辩书.docx", "人力资源部以证明并非二级以上医院出具为由驳回病假申请，申请人连续3日旷工，构成严重违纪。解除劳动合同合法。");
  const run = (t: string) => checkLaborAnswer([d, sheet("提交前核对清单.xlsx", ["风险", t])], [], []).filter((x) => x.key.startsWith("labor-weak"));
  const r = run("补交期是解除合法性的风险点");
  assert.equal(r.length, 1);
  assert.match(r[0]!.problem, /公司驳回/);
  assert.equal(run("旷工可能不被认定，届时赔偿金168,000元").length, 0);
});

test("工会复函要求先核实：单列进证据目录 → 交复核判断；复函说没有意见、目录只列通知函的不报", () => {
  const run = (row: string, reply: string) =>
    checkAnswerGaps([doc("劳动仲裁答辩书.docx", "答辩人依法解除劳动合同，解除合法。"), sheet("证据目录.xlsx", ["证据六", row, "证明已事先通知工会"])], [], [], [{ filename: "06-工会往来函.docx", content: `通知工会函：现将理由通知工会。工会复函：${reply}公司工会委员会` }]).filter((x) => x.key.startsWith("catalog-union-reply"));
  const ask = "她提出过书面异议，请公司先核实业绩归属并书面答复后再作决定。";
  assert.equal(run("通知工会函及工会复函", ask).length, 1);
  assert.equal(run("通知工会函", ask).length, 0);
  assert.equal(run("通知工会函及工会复函", "没有意见。").length, 0);
});

test("残月当整月除、让对方交我方掌握的记录、删词删成半句：各报一条；写对的不报（D-479）", () => {
  const f = "劳动仲裁答辩书.docx";
  const keys = (...ps: string[]) => checkAnswerGaps([doc(f, "解除劳动合同合法，已送达解除劳动合同通知书。", ...ps)], []).map((x) => x.key.split("|")[0]!).filter((k) => ["partial-month", "ask-our-record", "half-sentence"].includes(k));
  assert.deepEqual(keys("七个月应得工资合计85,253.56元，月平均工资为85,253.56元÷7＝12,179.08元；工作不满六个月，经济补偿按0.5个月工资计算。"), ["partial-month"]);
  assert.deepEqual(keys("2026年5月至9月五个整月的应得工资合计72,040.00元÷5＝14,408.00元；工作不满六个月，经济补偿按0.5个月工资计算。"), []);
  assert.deepEqual(keys("申请人应出示原始手机及完整门禁记录供核对。"), ["ask-our-record"]);
  assert.deepEqual(keys("申请人应就其主张的加班事实举证；现有门禁记录只能反映进出仓时间。"), []);
  assert.deepEqual(keys("由人事取得原件；没有则。"), ["half-sentence"]);
  assert.deepEqual(keys("双方应遵守诚信原则。没有原件的，如实说明，否则。"), []);
});

test("算钱的口径：认了补发工资没计入平均、2025 年后还用旧标准工时、替对方点名已废止的办法（D-481）", () => {
  const f = "劳动仲裁答辩书.docx";
  const end = "解除劳动合同合法，已送达解除劳动合同通知书。";
  const keys = (ds: Parameters<typeof checkAnswerGaps>[0], theirs: string[] = [], mats: { filename: string; content: string }[] = []) => checkAnswerGaps(ds, theirs, [], mats).map((x) => x.key.split("|")[0]!).filter((k) => ["arrears-not-in-base", "old-standard-hours", "repealed-for-them"].includes(k));
  const owed = "公司同意补足病假工资差额4,007.41元，超出部分应予驳回。";
  assert.deepEqual(keys([doc(f, end, owed, "申请人应发工资合计42,193.78元，月平均工资为42,193.78元÷12＝3,516.15元。")]), ["arrears-not-in-base"]);
  assert.deepEqual(keys([doc(f, end, owed, "计入本次补发的病假工资后，月平均工资为（42,193.78＋4,007.41）÷12＝3,850.10元。")]), []);
  assert.deepEqual(keys([doc(f, end, "答辩人认可未休年休假工资3,349.68元。", "月平均工资为124,731.03÷12＝10,394.25元。")]), []);
  const list = (t: string) => ({ ...doc("提交前核对清单.docx", t), filename: "提交前核对清单.docx" });
  const table = { filename: "06-排班与工时确认汇总表.docx", content: "按季度汇总 2025年第四季度 公司采用的季度标准工时（小时） 500 超出 0" };
  assert.deepEqual(keys([doc(f, end), list("延时加班按每季实际工时核算。")], [], [table]), ["old-standard-hours"]);
  assert.deepEqual(keys([doc(f, end), list("公司汇总表用的是旧数，2025年起季度标准工时为496小时。")], [], [table]), []);
  const comp = "该项请求见《违反和解除劳动合同的经济补偿办法》第六条。";
  assert.deepEqual(keys([doc(f, end, comp)]), ["repealed-for-them"]);
  assert.deepEqual(keys([doc(f, end, "2008年1月1日以前的工作年限，按当时有效的《违反和解除劳动合同的经济补偿办法》计算。")]), []);
  assert.deepEqual(keys([doc(f, end, comp)], ["依据《违反和解除劳动合同的经济补偿办法》第六条支付医疗补助费"]), []);
});

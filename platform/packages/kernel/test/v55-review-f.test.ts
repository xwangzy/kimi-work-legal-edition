/** V55 第二次对抗审查查出的误报与错误：每条按审查人给的触发写法复现。 */
import test from "node:test";
import assert from "node:assert/strict";
import { checkDeliverable, wagePeriodIssue, numberRequests } from "../src/services/deliverable-check.ts";
import { checkAmounts, type AmountDoc } from "../src/services/amount-check.ts";
import { checkCrossExam, checkOwnBelow, checkPrincipal } from "../src/services/cross-exam-check.ts";
import { commentKey, addComments, projectDocx, resolveComments } from "@zr-legal/docx-engine";
import { alignArtifactOrder } from "../src/sync-engine.ts";
import { answerDocx } from "./v55-helpers.ts";
import { clipBrief } from "../src/services/argument-brief.ts";

const wage = (...t: string[]) => wagePeriodIssue([{ where: "正文", text: "请求支付经济补偿。" }, ...t.map((text) => ({ where: "正文", text }))]);

test("月均工资没写期间：对方主张的数、社会平均工资、已写明期间的写法、不是劳动案件的都不报；真没写的仍报", () => {
  for (const ok of [
    "申请人主张其月平均工资为15,000元，但未提交任何工资发放记录。",
    "上海市2024年度全口径城镇单位就业人员月平均工资为12,434元。",
    "北京市2024年职工月平均工资为11,937元。",
    "离职之前的十二个月，月平均工资为15,000元。",
    "被辞退前十二个月的月平均工资为15,000元。",
    "2024年1-12月工资合计180,000元，月平均工资为15,000元。",
    "2024年7月1日起至2025年6月30日止的工资，月平均工资为15,000元。",
  ])
    assert.equal(wage(ok), null, ok);
  assert.equal(wagePeriodIssue([{ where: "正文", text: "原告因交通事故误工三十日，事故前月平均工资8,600元。" }]), null, "不是劳动案件");
  assert.ok(wage("经核算，申请人月平均工资为15,000元。"));
});

test("请求编号：说明句、引导句、合计句不编；拿不准的整节不动；给律师看的叙述不编", () => {
  const go = (paragraphs: string[], heading = "答辩请求") => numberRequests([{ heading, paragraphs }])[0]!.paragraphs;
  assert.deepEqual(go(["驳回第一项请求。", "驳回第二项请求。", "以上请求，恳请仲裁庭予以支持。"]), ["1. 驳回第一项请求。", "2. 驳回第二项请求。", "以上请求，恳请仲裁庭予以支持。"]);
  for (const same of [
    ["申请人因劳动争议，提出如下仲裁请求。", "裁决支付加班费。", "裁决支付经济补偿。"].slice(1).map((x) => `第一，${x}`),
    ["裁决支付违约金。", "（暂计至2026年12月1日为9,120元，此后另计）", "以上暂合计240,000元。"],
    ["原告起诉要求支付货款和违约金。", "其中货款部分有合同依据。"],
    ["判令被告支付货款。", "其中利息部分另行说明计算方法。", "判令被告支付律师费。"],
  ])
    assert.deepEqual(go(same, "诉讼请求"), same);
});

const rows = [1200.5, 1300.25, 1100.75, 1400.2];
const src = ["[行1]\t月份\t应发合计", ...rows.map((n, i) => `[行${i + 2}]\t2025-0${i + 1}\t${n}`)].join("\n");
const orphan = (text: string) =>
  checkAmounts({ docs: [{ filename: "答辩书.docx", kind: "docx", paragraphs: [{ where: "正文", text }], rows: [] }, { filename: "表.xlsx", kind: "xlsx", paragraphs: [], rows: [] }], sources: [src] }).issues.filter((i) => i.kind === "orphan_amount").length;
test("写了四个月合计却只加了三个月的，仍报；月数对得上的不报", () => {
  assert.equal(orphan("四个月应发合计5,001.70元。"), 0);
  assert.equal(orphan("四个月应发合计3,601.50元。"), 1);
  assert.equal(orphan("三个月应发合计3,601.50元。"), 0);
});

const exam = (group: string, body: string): AmountDoc => ({ filename: "质证意见.docx", kind: "docx", paragraphs: [{ where: `证据1 ${group} 第 1 段`, text: "真实性：对形式真实性无异议，对所载内容不予认可。" }, { where: `证据1 ${group} 第 2 段`, text: body }], rows: [] });
const keys = (d: AmountDoc, excerpts: string[] = []): string[] => checkCrossExam([d], ["设备产能下降", "【证据清单】检测报告"], excerpts).map((i) => i.key.split("|")[0]!);
test("质证：有力的反驳不误报", () => {
  for (const body of [
    "证明目的：经查阅，合同未见关于检测方法的约定，其标准没有依据。",
    "证明目的：该协议未提供减价的计算方法，减价三成没有依据。",
    "证明目的：实测19.2箱/分钟，不存在低于约定的情形。",
    "证明目的：所谓“未解决”与服务单上原告签字的“已恢复正常”相反。",
  ])
    assert.deepEqual(keys(exam("《检测报告》", body)).filter((k) => /notext|no-text|own|below/i.test(k)), [], body);
  // 反过来：真的不该对法庭说的仍拦
  assert.ok(checkCrossExam([exam("《买卖合同》", "证明目的：合同全文尚未提供，无法核对。")], ["设备产能下降"], []).some((i) => /尚未提供/.test(i.problem)));
  assert.ok(checkCrossExam([exam("《照片》", "证明目的：2026年4月处理后为17.5箱/分钟，低于合同约定。")], ["设备产能下降"], []).length > 0);
  assert.ok(!keys(exam("《微信记录》", "证明目的：原告应当提交全部聊天记录以供核对。"), ["微信摘录.txt"]).includes("xexam-excerpt"));
});

test("低于约定的数：倒着写的算提醒过；试机升速与次品数不算产能", () => {
  const inner = (t: string): AmountDoc => ({ filename: "质证意见表.xlsx", kind: "xlsx", paragraphs: [{ where: "提交前核对", text: t }], rows: [] });
  const mats = (line: string) => [{ filename: "技术协议.docx", content: "产能不低于18箱/分钟" }, { filename: "售后服务记录.xlsx", content: line }];
  const go = (t: string, line: string) => checkOwnBelow([exam("《照片》", "证明目的：不能成立。"), inner(t)], mats(line)).length;
  assert.equal(go("2026-04-13 产能降至每分钟约14箱，有对方签字，请律师决定。", "2026-04-13 产能下降至约14箱/分钟"), 0);
  assert.equal(go("无", "2026-04-13 产能下降至约14箱/分钟"), 1);
  assert.equal(go("无", "由5箱/分钟逐级升速至20箱/分钟，合格"), 0);
  assert.equal(go("无", "剔除不合格1箱/分钟以内，产能20箱/分钟，合格"), 0);
});

test("本金来历：写成“76万元、53.2万元”的算写了；大对账单不拖住主线程", () => {
  const d = (text: string): AmountDoc[] => [{ filename: "代理词.docx", kind: "docx", paragraphs: [{ where: "正文", text }], rows: [] }];
  const m = ["合同总价760,000元，已付532,000元。"];
  assert.equal(checkPrincipal(d("总价76万元，已付53.2万元，尚欠228,000元。"), m).length, 0);
  assert.equal(checkPrincipal(d("被告应付尾款228,000元。"), m).length, 1);
  const big = [Array.from({ length: 200 }, (_, i) => `合同总价${1_000_000 + i}元`).join("。"), Array.from({ length: 5_000 }, (_, i) => `已付${2_000 + i}.5元`).join("。")];
  const t = performance.now();
  checkPrincipal(d("被告应付尾款228,000元。"), big);
  assert.ok(performance.now() - t < 400, `${performance.now() - t} 毫秒`);
});

test("说理参考写长了：截前面的，“不要写进对外文件”一节整段留着", () => {
  const t = clipBrief(`${"理由充分。".repeat(3_000)}\n【不要写进对外文件】四月曾降到约14箱。`, 6_000);
  assert.ok(t.length <= 6_000);
  assert.match(t, /【不要写进对外文件】四月曾降到约14箱。$/);
});

test("合并好的版本排在它合掉的两版之后：哪怕其中一版是钟快的电脑写的", () => {
  const rows = [
    { artifact_version_id: "v0", version: 1, created_at: "2026-12-16T01:00:00.000Z", baseline_id: null, manifest: null },
    { artifact_version_id: "bing", version: 2, created_at: "2026-12-16T01:05:00.000Z", baseline_id: "v0", manifest: null },
    { artifact_version_id: "merged", version: 3, created_at: "2026-12-16T01:10:00.000Z", baseline_id: "bing", manifest: JSON.stringify({ draft: { over: ["jia"] } }) },
    { artifact_version_id: "jia", version: 4, created_at: "2026-12-16T01:33:00.000Z", baseline_id: "v0", manifest: null },
  ];
  const db = {
    all: () => [...rows].sort((a, b) => a.version - b.version),
    run: (_: string, [v, id]: [number, string]) => void (rows.find((r) => r.artifact_version_id === id)!.version = v),
  };
  alignArtifactOrder(db as never, { matter_id: "m", kind: "k", audience: "internal" });
  const order = () => [...rows].sort((a, b) => a.version - b.version).map((r) => r.artifact_version_id);
  assert.deepEqual(order(), ["v0", "bing", "jia", "merged"]);
  alignArtifactOrder(db as never, { matter_id: "m", kind: "k", audience: "internal" });
  assert.deepEqual(order(), ["v0", "bing", "jia", "merged"], "再同步一次不变");
});

test("导出时标已解决：同一人同一分钟写的同样两条，一条解决一条没解决，没解决的不跟着变", () => {
  let d = answerDocx();
  const two = projectDocx(d).blocks.filter((b) => b.text.trim().length > 12).slice(0, 2);
  two.forEach((b, i) => (d = addComments(d, [{ author: "王律师", date: `2026-12-16T09:30:${i ? 40 : 10}Z`, text: "请核对", quote: "", resolved: i === 0, key: { base: b.base, nth: 0 } }] as never)));
  const cs = projectDocx(d).comments;
  assert.deepEqual(cs.map((c) => c.resolved), [true, false]);
  const out = resolveComments(d, new Set(cs.filter((c) => c.resolved).map(commentKey)));
  assert.deepEqual(projectDocx(out).comments.map((c) => c.resolved), [true, false]);
});

test("证据目录：告诉对方“只交哪几页、不交什么”或带案卷文件名的拦；正常的目录不拦", () => {
  const go = (note: string, source = "本公司人力资源部", purpose = "证明请假流程") =>
    checkDeliverable("证据目录-某某劳动争议", [{ heading: "证据目录", paragraphs: [], table: { columns: ["证据编号", "证据名称", "证据来源", "证明目的", "备注"], rows: [["证据十二", "《员工手册（2023版）》第4.7条", source, purpose, note]] } }], { table: true }).issues.filter((i) => /会送到对方手里/.test(i.fix));
  assert.equal(go("仅提交第4.7条原文及发布、已读记录，不提交前言、其他条款或内部比对附页").length, 1);
  assert.equal(go("", "《03-考勤与工资明细（2024-09至2026-09）》").length, 1);
  for (const ok of ["", "共3页", "与证据一一并提交", "原件庭审时出示", "附件见后", "2026-05-12", "原告不提交原件"]) assert.equal(go(ok).length, 0, ok);
  assert.equal(go("", "本公司", "证明申请人不提交请假材料、仅提交微信截图").length, 0);
});

test("质证：检测距验收三百多天不当成“很快就反映”；没见过原件的票据留一句不算重复；通篇没写举证责任的提醒", () => {
  const g = (n: number, name: string, t: string) => [{ where: `证据${n} ${name} 第 1 段`, text: t }];
  const doc = (more: string): AmountDoc => ({
    filename: "质证意见.docx",
    kind: "docx",
    rows: [],
    paragraphs: [
      { where: "第 1 段", text: "被告保留核对原件后补充质证意见的权利。" },
      ...g(1, "《检测报告》", "真实性：对报告的形式真实性无异议，以当庭核对原件为准。关联性：检测距2025年11月3日验收已318天，不能反映交付时的质量。"),
      ...g(2, "《加工费发票》", `真实性：对发票的形式真实性无异议，以当庭核对原件为准。${more}`),
      ...g(3, "《付款凭证》", "真实性：对凭证的形式真实性无异议，以当庭核对原件为准。"),
    ],
  });
  const ks = (d: AmountDoc) => checkCrossExam([d], ["设备产能下降"], []).map((i) => `${i.key.split("|")[0]} ${i.problem}`);
  const bad = ks(doc("证明目的：不予认可。"));
  assert.ok(!bad.some((k) => /xexam-reserve|很短时间内/.test(k)), bad.join("\n"));
  assert.ok(bad.some((k) => k.startsWith("xexam-burden")));
  assert.ok(!ks(doc("证明目的：损失金额由原告承担举证责任。")).some((k) => k.startsWith("xexam-burden")));
});

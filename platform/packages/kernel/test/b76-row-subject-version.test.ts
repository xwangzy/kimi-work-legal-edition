/**
 * 第 76 批第五轮 m25-L-1（评分 19 分，未过）：《提交前核对清单》“规章制度版本”表“2023版：旷工”一行，“答辩处理”列写
 * “解除通知虽援引，本答辩仅澄清为2021版依据；不作直接依据。”——“不作直接依据”说的是这一行的 2023 版。
 * 核对把分号后没写对象的否定承上一句落成 2021 版，与答辩书“本案以2021版作为旷工解除依据”、核对清单第 11 行报成两条“必须改”，
 * 起草方说明不成立后回看仍判未落实，任务落为部分完成，答复顶部挂与事实相反的警示。
 * 表格行的行标签写的是同一文件的另一版时，没写对象的否定承上一句说不准指哪一版：不落成提及（宁可漏报）。材料为本轮成果原文。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AmountDoc } from "../src/services/amount-check.ts";
import { checkCrossDeliverables, explainRoles } from "../src/services/cross-deliverable-check.ts";

const VCOLS = ["版本与事项", "条款原文", "并列条件及事实对照", "制定与协商程序", "公示与告知", "适用时点", "答辩处理"];
const versions = (row4Handling: string, row4Label = "2023版：旷工"): AmountDoc => ({
  filename: "提交前核对清单-澜栖公司劳动争议答辩.xlsx",
  kind: "xlsx",
  paragraphs: [],
  rows: [
    { where: "规章制度版本 第 1 行", columns: VCOLS, cells: ["2021版：旷工", "第5.3条第（5）项：“连续旷工3日以上（含）或一年内累计旷工5日以上的”。", "第一支连续3日：2026年8月17日至19日连续三日，满足；第二支年度累计5日：与第一支为“或”的关系，本案无须另证。", "2021年1月经职工大会讨论、与工会协商后发布。", "申请人2021年3月1日签收；2024年续订合同第6.1条再次确认阅知。", "争议行为发生于2026年8月；续订确认晚于2023版发布。", "作为本次连续三日旷工解除的直接制度依据。"] },
    { where: "规章制度版本 第 4 行", columns: VCOLS, cells: [row4Label, "第5.3条第（6）项：“一个自然年度内累计旷工3日（含）以上的”。", "争议三日计入后字数上可满足该项，但本答辩不依赖该版。", "总经理办公会2023年5月18日审议；材料未载职工大会讨论及工会协商。", "2023年5月25日企业微信群发布，未组织签收。", "前言称2023年6月1日施行并废止2021版。", row4Handling] },
  ],
});
const answer: AmountDoc = {
  filename: "劳动仲裁答辩书.docx",
  kind: "docx",
  paragraphs: [
    { where: "2. 答辩只是澄清制度依据 第 2 段", text: "申请人入职时签收《员工手册（2021版）》，2024年续订劳动合同时再次书面确认已阅知并遵守。因此，本案以2021版作为旷工解除依据，具有明确的书面告知基础。" },
    { where: "2. 答辩只是澄清制度依据 第 3 段", text: "《员工手册（2023版）》于2023年5月25日通过企业微信群发布，未组织签收。" },
  ],
  rows: [],
};
const neg2021 = (docs: AmountDoc[]) => explainRoles(docs).filter((r) => r.sign === "不作依据" && /2021/.test(r.object));

test("“2023版：旷工”行里“仅澄清为2021版依据；不作直接依据”：否定不落到 2021 版，不报跨文件与同文件冲突", () => {
  const docs = [answer, versions("解除通知虽援引，本答辩仅澄清为2021版依据；不作直接依据。")];
  assert.deepEqual(neg2021(docs), [], JSON.stringify(explainRoles(docs), null, 1));
  assert.deepEqual(checkCrossDeliverables(docs).filter((i) => /2021/.test(i.key)), []);
});

test("对照：行标签就是 2021 版时，承上一句的否定照旧落到 2021 版、冲突照旧报", () => {
  const docs = [answer, versions("解除通知虽援引，本答辩仅提及2021版；不作直接依据。", "2021版：旷工（另一口径）")];
  assert.equal(neg2021(docs).length, 1, JSON.stringify(explainRoles(docs), null, 1));
  assert.ok(checkCrossDeliverables(docs).some((i) => /2021/.test(i.key)));
});

test("对照：写明对象的否定（“2021版不作直接依据”）不受行标签影响，照旧报", () => {
  const docs = [answer, versions("解除通知虽援引，2021版不作直接依据。")];
  assert.equal(neg2021(docs).length, 1, JSON.stringify(explainRoles(docs), null, 1));
  assert.ok(checkCrossDeliverables(docs).some((i) => /2021/.test(i.key)));
});

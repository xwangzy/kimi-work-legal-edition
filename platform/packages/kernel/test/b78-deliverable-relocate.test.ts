/**
 * 第 78 批盲评 T1 第四轮：审合同意见书与问题清单写进了锚点重新定位的处理过程（“本项以重新定位后的同项意见为准，原未定位条目不重复计入”）。
 * 交付前检查报为内部用语；正文里正常的“定位”“不重复计入”（财务口径）不报。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDeliverable } from "../src/services/deliverable-check.ts";

test("重新定位、未定位条目的处理说明报为内部用语；财务口径的“不重复计入”与“市场定位”不报", () => {
  const r = checkDeliverable("问题清单-远图SAP ERP实施合同V1.0", [{ heading: "问题清单", paragraphs: [], table: { columns: ["序号", "备注"], rows: [["10", "本项以重新定位后的同项意见为准，原未定位条目不重复计入。"], ["11", "已付款项在结算时不重复计入；本项目的市场定位为中型制造企业。"]] } }]);
  const hits = r.issues.filter((i) => i.kind === "internal_term").map((i) => i.text);
  assert.ok(hits.some((t) => /重新定位后的同项意见|原未定位/.test(t)), JSON.stringify(r.issues));
  assert.equal(hits.some((t) => /市场定位|结算时不重复计入/.test(t)), false, JSON.stringify(hits));
});

test("尽调报告里的检索过程话报为内部用语（第五轮）；“（原文待核）”不报", () => {
  const r = checkDeliverable("尽调报告（内部稿）-华岳软件", [{ heading: "十二、依据核验", paragraphs: ["《首发业务若干问题解答》内置法规库未收录，原文待律师核对。", "外部检索有记录、未检出及调用失败均为 0 项。", "披露勾稽按固定对照组逐组比对。", "《监管规则适用指引——关于申请首发上市企业股东信息披露》（原文待核）。"] }]);
  const hits = r.issues.filter((i) => i.kind === "internal_term").map((i) => i.text);
  assert.ok(hits.some((t) => /内置法规库/.test(t)), JSON.stringify(hits));
  assert.ok(hits.some((t) => /调用失败均为/.test(t)), JSON.stringify(hits));
  assert.ok(hits.some((t) => /固定对照组/.test(t)), JSON.stringify(hits));
  assert.equal(hits.some((t) => /原文待核）/.test(t) && !/内置|调用|对照组/.test(t)), false);
});

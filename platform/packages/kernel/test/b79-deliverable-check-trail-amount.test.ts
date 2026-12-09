/**
 * 第 79 批盲评 T2 r10（D-400）：交付前检查报出两类问题——
 * ①修改过程留在交付件里（“原稿漏算行2，与材料不一致，现已更正”）；②金额照计算器原始浮点抄写（“9,941,513.13559633元”）。
 * “工商登记现已更正”这类事实、正常的两位小数金额与“12.3456万元”不报。用例为虚构的丙公司开发。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDeliverable } from "../src/services/deliverable-check.ts";

const hits = (paras: string[]) =>
  checkDeliverable("尽调发现表", [{ heading: "披露勾稽", paragraphs: paras }]).issues.filter((i) => i.kind === "internal_term");

test("修改过程的说明被报出；事实里的“现已更正”不报", () => {
  const h = hits(["关联交易应为18笔，原稿漏算行2，与材料不一致，现已更正。", "上一版误算利息天数。"]);
  assert.ok(h.some((i) => /原稿/.test(i.text) && /修改过程/.test(i.fix)), JSON.stringify(h));
  assert.ok(h.some((i) => /上一版误算/.test(i.text)), JSON.stringify(h));
  assert.equal(hits(["丙公司开发的股东名称在工商登记中现已更正。"]).length, 0);
});

test("金额小数位过多被报出；两位小数与万元四位小数不报", () => {
  const h = hits(["2020年发生额为4,546,404.13559633元，合计9,941,513.13559633 元。", "增资款为1.234567万元。"]);
  assert.equal(h.filter((i) => /保留到分/.test(i.fix)).length, 3, JSON.stringify(h));
  assert.equal(hits(["合计9,941,513.14元；认购价款为12.3456万元；年利率为3.850%。"]).length, 0);
});

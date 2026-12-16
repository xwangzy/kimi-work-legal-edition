import { test } from "node:test";
import assert from "node:assert/strict";
import { wagePeriodIssue } from "../src/services/deliverable-check.ts";

const one = (...t: string[]) => wagePeriodIssue(["请求支付经济补偿。", ...t].map((text) => ({ where: "「二」", text })));

test("月均工资写了数、整份没写起止月份：报出；写了期间、是当地平均工资、没有数的不报", () => {
  assert.match(one("申请人月平均工资为 30,458.33 元，日工资为 1,400.38 元。")!.problem, /哪几个月/);
  assert.equal(one("申请人 2025 年 6 月至 2026 年 5 月的月平均工资为 30,765.81 元。"), null);
  assert.equal(one("月平均工资为 30,765.81 元。", "工资期间：2025-06 至 2026-05，共十二个月"), null);
  assert.equal(one("离职前十二个月的月平均工资为 30,765.81 元。"), null);
  assert.equal(one("本市上年度职工月平均工资为 12,307.00 元。"), null);
  assert.equal(one("月平均工资的计算口径双方有争议。"), null);
  // 合同期间不算工资期间
  assert.ok(one("劳动合同期限为 2022 年 3 月至 2025 年 3 月。", "月均工资 30,458.33 元。"));
});

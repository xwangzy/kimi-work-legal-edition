/** V55 m26：金额列存成数字，律师在 Excel 里能求和、能改。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDeliverable } from "../src/services/deliverable-check.ts";
import { amountsAsNumbers } from "../src/tools/tools/review.ts";

test("整列都是“××元”的存成数字，表头补“（元）”", () => {
  const body = [["甲", "58,290.40元"], ["乙", "0元"], ["丙", null]] as (string | number | null)[][];
  assert.deepEqual(amountsAsNumbers(["情景", "金额区间"], body), ["情景", "金额区间（元）"]);
  assert.deepEqual(body.map((r) => r[1]), [58290.4, 0, null]);
});

test("表头已经写了“（元）”的，带千分位的文字转成数字，别的文字不动", () => {
  const body = [["418,637.93"], ["待核"], ["2026"]] as (string | number | null)[][];
  assert.deepEqual(amountsAsNumbers(["合计（元）"], body), ["合计（元）"]);
  assert.deepEqual(body.map((r) => r[0]), [418637.93, "待核", "2026"]);
});

test("混着说明、几个口径并列、不带单位的千分位、案号与天数：整列不动", () => {
  for (const cells of [["58,290.40元", "绩效差额待核"], ["418,637.88元／369,189.72元"], ["1,200", "3,400"], ["8816", "40"], ["5,640万元"]]) {
    const body = cells.map((c) => [c]) as (string | number | null)[][];
    assert.deepEqual(amountsAsNumbers(["金额"], body), ["金额"]);
    assert.deepEqual(body.map((r) => r[0]), cells);
  }
});

test("问题清单备注里的“检索命中……并非误报”是检查过程的说法，报出来", () => {
  const bad = checkDeliverable("问题清单", [{ heading: "问题清单", table: { columns: ["序号", "备注"], rows: [["12", "检索命中“安全措施”已复核，并非误报"]] } }], { table: true });
  assert.ok(bad.issues.some((i) => /检查过程/.test(i.fix)), JSON.stringify(bad.issues));
  const ok = checkDeliverable("问题清单", [{ heading: "问题清单", table: { columns: ["序号", "备注"], rows: [["12", "第 9.2 条只写了“安全措施”，没写标准"]] } }], { table: true });
  assert.ok(!ok.issues.some((i) => /检查过程/.test(i.fix)));
});

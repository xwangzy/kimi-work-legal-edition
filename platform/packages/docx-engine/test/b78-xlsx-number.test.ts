/** 第 78 批盲评 T2：xlsx 数值按 Excel 显示精度（15 位有效数字）读出，二进制尾差不进材料文字。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { excelNumberText } from "../src/render-html.ts";

test("数值单元格：去掉 15 位有效数字之后的尾差；整数、普通小数、金额原样", () => {
  assert.equal(excelNumberText("202312345678.39999"), "202312345678.4");
  assert.equal(excelNumberText("0.30000000000000004"), "0.3");
  assert.equal(excelNumberText("9941513.14"), "9941513.14");
  assert.equal(excelNumberText("512345"), "512345");
  assert.equal(excelNumberText("1.5E-3"), "0.0015");
  assert.equal(excelNumberText("abc"), "abc");
});

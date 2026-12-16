/** V55：复核人读错材料里的表，程序回表里核，不交回修改。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { dropMisread, fillBlanks } from "../src/services/review-misread.ts";
import { reviewNote, type ReviewFinding } from "../src/services/independent-review.ts";

const TABLE = [
  "【工资明细】",
  "[行1]\t月份\t基本工资\t加班费\t年终奖\t应发合计\t工作日延时加班（小时）\t休息日加班（小时，已付加班费）\t休息日加班（小时，已安排补休）",
  "[行2]\t2026-03\t18000\t4758.62\t\t22758.62\t20\t8\t8",
  "[行3]\t2026-04\t18000\t5068.97\t\t23068.97\t22\t8\t0",
  "[行4]\t2026-05\t18000\t4448.28\t\t22448.28\t18\t8\t0",
  "【考勤】",
  "[行1]\t日期\t记录",
].join("\n");
const ms = [{ filename: "03-工资明细.xlsx", text: TABLE }];
const f = (problem: string, basis = "工资明细"): ReviewFinding => ({ no: 1, where: "第（七）节", problem, basis, fix: "核对", must: true, level: "must" });
const misread = (problem: string, basis?: string) => dropMisread([f(problem, basis)], ms).misread.length;

test("说某月是几小时、逐月相加是多少，表里不是的，不交回修改", () => {
  const r = dropMisread([f("正文称休息日加班共24小时，但工资明细逐月相加为16小时；其中2026年5月记载延时加班18小时、休息日已付加班费0小时。"), f("引用的条号错了")], ms);
  assert.equal(r.kept.length, 1);
  assert.match(r.misread[0]!, /2026-05 的“休息日加班（小时，已付加班费）”是 8，不是 0/);
  assert.equal(misread("正文写休息日加班24小时，工资明细中休息日已付加班费时数逐月相加为16小时"), 1, "合计算错");
  const note = reviewNote("答辩书", r.kept, "", true, 0, [], r.misread);
  assert.match(note, /另有 1 条意见读错了材料里的表，没有交回修改/);
});

test("读对了的、说成果写错了的、说一段期间的、认不准哪一列的，照常交回", () => {
  assert.equal(misread("2026年5月记载延时加班18小时、休息日已付加班费8小时，清单漏写"), 0);
  assert.equal(misread("清单把2026年5月休息日已付加班费写成0小时，与工资明细不符"), 0);
  assert.equal(misread("2026年3月至2026年5月应发合计68,275.87元，正文少算"), 0);
  assert.equal(misread("2026年5月加班12小时没有依据"), 0);
  assert.equal(misread("2025年1月休息日已付加班费0小时"), 0, "表里没有这个月");
  assert.equal(dropMisread([f("2026年5月休息日已付加班费0小时")], [{ filename: "a.docx", text: "没有表" }]).misread.length, 0);
});

test("给复核人看的表：空格子写成“—”，别的文字不动", () => {
  assert.equal(fillBlanks("[行2]\t2026-03\t\t\t8\t\n正文\t\t不动"), "[行2]\t2026-03\t—\t—\t8\t—\n正文\t\t不动");
});

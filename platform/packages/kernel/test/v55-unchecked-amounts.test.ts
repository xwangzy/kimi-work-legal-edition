// V55 04 §12.3：算出来的数没有着落的标“未复算”；计算工具算过的、写了算式的、材料里有的不标。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { numbersInOrder } from "../src/services/amount-check.ts";
import { calcCentsOf, saveCalcResult, uncheckedAmounts } from "../src/services/unchecked-amounts.ts";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { newMatter } from "./v55-helpers.ts";

const blocks = (...t: string[]) => t.map((text, i) => ({ key: `b${i}`, no: i + 1, text }));
const set = (...n: number[]) => new Set(n.map((x) => Math.round(x * 100)));
const run = (b: ReturnType<typeof blocks>, calc = set(), sources = set(), rows: any[] = []) => uncheckedAmounts({ blocks: b, calc, sources, rows }).map((x) => x.amount);

test("没有着落的违约金、利息列出来，基数不列", () => {
  const b = blocks("原告按未付货款800,000元主张违约金，折合93,210.55元。", "合同总价为1,200,000元。");
  assert.deepEqual(run(b, set(), set(800000)), [93210.55]);
});
test("计算工具算过、算式成立、材料里有、同段相加的都不列", () => {
  assert.deepEqual(run(blocks("应付利息为12,345.67元。"), set(12345.67)), []);
  assert.deepEqual(run(blocks("违约金为810,000×0.0005×22＝8,910元。")), []);
  assert.deepEqual(run(blocks("原告主张利息56,000元，没有依据。"), set(), set(56000)), []);
  assert.deepEqual(run(blocks("加班费3,000元、年休假工资2,000元，暂计5,000元。"), set(3000, 2000)), []);
});
test("表格里的也看：有“诉讼费”“利息”字样的行", () => {
  const rows = [{ where: "费用 表格第 1 行", columns: ["项目", "金额（元）"], cells: ["案件受理费", "11,800"] }, { where: "费用 表格第 2 行", columns: ["项目", "金额（元）"], cells: ["律师费", "30,000"] }];
  assert.deepEqual(run(blocks("见下表"), set(), set(), rows), [11800]);
  assert.deepEqual(run(blocks("见下表"), set(11800), set(), rows), []);
});
test("同一个数只列一次", () => assert.equal(run(blocks("违约金 9,999.5 元。", "上述违约金9,999.5元应予调减。")).length, 1));

let k: TestKernel;
before(async () => {
  k = await makeKernel({}, "unchecked");
});
after(async () => {
  await k.kernel.close();
});
test("计算结果按事项留底，只有数值；别的事项看不到；删除事项的清理单里有这张表", { timeout: 60_000 }, async () => {
  const a = await newMatter(k, {});
  const b = await newMatter(k, {});
  saveCalcResult(k.kernel.db, { matterId: a, runId: "run_x", tool: "calc.interest" }, { total: 12345.67, rows: [{ 说明: "张三欠款 800,000 元", amount: 45 }] });
  const got = calcCentsOf(k.kernel.db, a);
  assert.ok(got.has(1234567) && got.has(80000000) && got.has(4500));
  assert.equal(calcCentsOf(k.kernel.db, b).size, 0);
  assert.doesNotMatch(JSON.stringify(k.kernel.db.all(`SELECT * FROM calc_results`, [])), /张三|说明/);
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../src/services/matter-lifecycle.ts", import.meta.url), "utf8"), /"calc_results"/);
  assert.deepEqual(numbersInOrder("1,000 元"), [1000]);
});

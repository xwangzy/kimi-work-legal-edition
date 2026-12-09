/**
 * 第 78 批第 6 轮 T3：34 份材料子任务额度只有 4 个，方法（case-report 1.3.4）要求“一批不超过 6 组”照做也要律师确认两次。
 * 额度按每 5 份 1 个放宽（上限 10），使方法照做时不出超额确认卡；工具调用额度不变。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runBudgetFor } from "../src/index.ts";

test("子任务额度：按材料份数每 5 份 1 个（向上取整），起步 2、上限 10", () => {
  assert.deepEqual(runBudgetFor(0), { maxToolCalls: 200, maxSubagents: 2 });
  assert.equal(runBudgetFor(1).maxSubagents, 3);
  assert.equal(runBudgetFor(15).maxSubagents, 5);
  assert.equal(runBudgetFor(20).maxSubagents, 6, "约 20 份即可一批派满方法上限的 6 组");
  assert.equal(runBudgetFor(34).maxSubagents, 9, "第 6 轮 T3 的 34 份材料");
  assert.equal(runBudgetFor(89).maxSubagents, 10);
  assert.equal(runBudgetFor(-3).maxSubagents, 2);
});

test("工具调用额度：每份 4 次，上限 1,000 次（不变）", () => {
  assert.equal(runBudgetFor(34).maxToolCalls, 336);
  assert.equal(runBudgetFor(500).maxToolCalls, 1_000);
});

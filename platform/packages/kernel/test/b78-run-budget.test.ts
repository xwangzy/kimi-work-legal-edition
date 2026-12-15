/**
 * 任务额度。第 78 批按材料份数给过子任务名额（每 5 份 1 个、上限 10）；V55 A3 起文书链路的引擎子代理一律关：
 * 通读几十份材料由内核逐份读（materials.digest，有界并行、每份一条登记），名额恒为 0；工具调用额度不变。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runBudgetFor } from "../src/index.ts";

test("子任务名额恒为 0：材料再多也不派子代理", () => {
  for (const n of [-3, 0, 1, 34, 89, 500]) assert.equal(runBudgetFor(n).maxSubagents, 0);
});

test("工具调用额度：每份 4 次，上限 1,000 次（不变）", () => {
  assert.equal(runBudgetFor(0).maxToolCalls, 200);
  assert.equal(runBudgetFor(34).maxToolCalls, 336);
  assert.equal(runBudgetFor(500).maxToolCalls, 1_000);
});

/**
 * 第 79 批 D-404：修改轮缺省不设固定时限（按停滞判定），提示里不再写“约 25 分钟到时即停止”；本机配置了时限时照旧写明。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixPrompt } from "../src/services/independent-review.ts";

test("修改轮提示：不设时限时只写先后次序，设了时限时写明分钟数", () => {
  const f = [{ no: 1, where: "第二节", problem: "金额不一致", basis: "", fix: "改为 1,000.00 元", must: true }] as never;
  const free = fixPrompt("report" as never, f, "", undefined);
  assert.ok(!free.includes("时间限制"), free);
  assert.match(free, /6\. 先改“必须改”的/);
  const capped = fixPrompt("report" as never, f, "", 25 * 60_000);
  assert.match(capped, /这一轮有时间限制（约 25 分钟/);
});

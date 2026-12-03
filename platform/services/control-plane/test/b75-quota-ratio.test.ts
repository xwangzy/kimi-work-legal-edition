import { test } from "node:test";
import assert from "node:assert/strict";
import { ratio } from "../src/quota.ts";

/** 第 75 批控制台第四轮 P2-C′：确有用量而四舍五入成 0 时比例回 0.0001（各处写“<0.1%”，不写“0%”“剩余 100%”）；其余照旧取到万分之一。 */
test("已用比例：有用量不回 0；没用量是 0；总额为 0 时有用量算满", () => {
  assert.equal(ratio(0.0129, 315), 0.0001);
  assert.equal(ratio(0, 315), 0);
  assert.equal(ratio(21, 84), 0.25);
  assert.equal(ratio(1, 3), 0.3333);
  assert.equal(ratio(5, 0), 1);
  assert.equal(ratio(0, 0), 0);
});

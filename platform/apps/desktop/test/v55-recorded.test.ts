import { test } from "node:test";
import assert from "node:assert/strict";
import { recordedHead } from "../src/lib/recorded.ts";

test("本次记下了：只写有的几样；四样都没有就不显示", () => {
  const none = { instructions: [], authorities: [], reasons: [], facts: 0 };
  assert.equal(recordedHead(none), "");
  assert.equal(recordedHead({ ...none, instructions: [{ id: "a", text: "不主动提时效" }], facts: 3 }), "本次记下了：你的要求 1 条、事实 3 条");
});

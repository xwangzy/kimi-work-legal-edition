import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { methodFacts } from "../src/lib/method-facts.ts";

test("内置方法的事实：改编的写出来源，不露文件名；没有律师审定就照实说", () => {
  assert.equal(methodFacts({ version: "1.2.0", origin: "original", license: "中软自有", not_for: [] }), "1.2.0 版 · 中软编写和维护 · 还没有请执业律师审定");
  assert.match(methodFacts({ version: "1.2.0", origin: "adapted", license: "MIT（改编自 legal-agent-skills，许可与版权见 THIRD_PARTY_LICENSES）", not_for: [] }), /部分结构参考外部方法（MIT）/);
});
test("开始面板“怎么做”里有版本、来源与不适用", () => {
  const s = readFileSync(new URL("../src/components/ScenarioStart.tsx", import.meta.url), "utf8");
  assert.match(s, /methodFacts\(facts\)/);
  assert.match(s, /不适用：\{facts\.not_for/);
});

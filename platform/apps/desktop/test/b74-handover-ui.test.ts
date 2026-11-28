/**
 * 第 74 批（V48，A6 U-4 / U-5 / U-6，D-316、D-317）客户端：离所交接清单如实、移出确认框的交接状态、离所者的去处。纯函数 + 关键接线。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { handedLine } from "../src/lib/offboarding.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("U-6：交接失败按真实原因说（不再一律“同步暂时有异常”）；交接完的事项留在清单下面写明交给了谁", () => {
  const ob = src("components/Offboarding.tsx");
  assert.match(ob, /setNotes\(\(n\) => \(\{ \.\.\.n, \[matterId\]: transferErrorText\(e\) \}\)\);/);
  assert.match(ob, /if \(r\.state === "done"\) setHanded/);
  assert.match(ob, /<li key=\{h\.matter_id\}>\{handedLine\(h\.title, h\.note\)\}<\/li>/);
  assert.equal(handedLine("某合同纠纷", "已把负责人交给乙律师：你现在是“一起办”。"), "✓「某合同纠纷」：已把负责人交给乙律师：你现在是“一起办”。");
  assert.equal(handedLine("某案", ""), "✓「某案」：已交给同事");
  assert.doesNotMatch(src("components/Offboarding.tsx"), /同步暂时有异常/);
});

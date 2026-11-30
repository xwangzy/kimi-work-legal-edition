/**
 * 第 74 批 QB-4（FX6）：新建事项“客户”一栏的占位说明如实写——一般事项只换自然人姓名、公司名称照常发送；敏感事项公司名称也换；
 * 客户要求不上云的不发给 AI。原先一律写“发给 AI 前会替换为代号”，客户是公司时不实。纯函数 + 接线（源码断言）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { clientPlaceholder } from "../src/lib/labels.ts";

const code = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");

test("客户占位说明按“怎么处理”分开写，一般事项写明公司名称照常发送", () => {
  assert.equal(clientPlaceholder("normal"), "委托人（自然人姓名发给 AI 前会换成代号；公司名称照常发送）");
  assert.match(clientPlaceholder("high"), /公司名称发给 AI 前都会换成代号/);
  assert.match(clientPlaceholder("strict"), /不发给 AI/);
  assert.doesNotMatch(clientPlaceholder("strict"), /代号/);
});

test("接线：新建事项表单用这句占位，不再写笼统的“会替换为代号”", () => {
  const nm = code("components/NewMatter.tsx");
  assert.match(nm, /placeholder=\{clientPlaceholder\(f\.confidentiality\)\}/);
  assert.doesNotMatch(nm, /发给 AI 前会替换为代号/);
});

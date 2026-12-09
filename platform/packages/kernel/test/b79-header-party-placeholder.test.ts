/**
 * 第 79 批 D-401：事项头当事人栏的占位写法不登记成当事人。
 * T3-G4 真实复跑：客户栏“（收购方，客户名称暂不披露）”按逗号切开后“（收购方”被当成自然人姓名换成代号，
 * 汇报首段还原成“我方：（收购方（收购方；”。用例为虚构的丙公司开发。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { partiesFromMatter } from "../src/egress/gate-host.ts";

test("占位与角色词不登记；两端不成对的括号去掉；名称里成对的括号保留", () => {
  assert.deepEqual(partiesFromMatter({ client_name: "（收购方，客户名称暂不披露）", counterparty: null }), []);
  assert.deepEqual(partiesFromMatter({ client_name: "（暂不披露）", counterparty: "待定" }), []);
  const p = partiesFromMatter({ client_name: "丙公司开发（深圳）有限公司", counterparty: "“张小明”、被告" });
  assert.deepEqual(p.map((x) => [x.name, x.kind]), [["丙公司开发（深圳）有限公司", "org"], ["张小明", "person"]]);
  const q = partiesFromMatter({ client_name: "（丙公司开发有限公司", counterparty: "李四）" });
  assert.deepEqual(q.map((x) => x.name), ["丙公司开发有限公司", "李四"]);
});

/**
 * 第 74 批真实端到端验收 A P1-1（FX6）：发送视图（materials.send_preview）对验收原材料不再漏出岗位、部门后的姓名与“以下简称‘赵姐’”；
 * 拿不准的职务后姓名列为疑似姓名，开始前确认的发送摘要里计入。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { makeKernel, importText } from "./helpers.ts";

process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-name-context-test-secret-0123456789";

const FULL = { engagement: "confirmed", personal_info: "confirmed", sensitive: "confirmed", subprocessor: "confirmed" };
const MATERIAL = readFileSync(fileURLToPath(new URL("../../tokenizer/test/fixtures/b74-yunqi-haiyue-material.txt", import.meta.url)), "utf8");
const PERSONS = ["陈思远", "林国栋", "周卫东", "老周", "赵丽娟", "赵姐", "孙浩然", "王晓雯"];

test("发送视图：验收原材料里八处自然人都是代号、无疑似残留；悬停还原回真名；公司名称保留", { timeout: 120_000 }, async () => {
  const tk = await makeKernel({}, "b74-name-context");
  try {
    const { matter } = await tk.inv("matters.create", { title: "云栖诉海岳买卖合同纠纷", stance: "原告", basis: FULL, basis_source: "engagement_terms", basis_ref: "委托合同第 3 条" });
    const doc = await importText(tk.inv, matter.matter_id, "云栖-海岳采购合同及履约情况说明.txt", MATERIAL);
    const pv = await tk.inv("materials.send_preview", { matter_id: matter.matter_id, document_version_id: doc.document_version_id });
    for (const n of PERSONS) assert.ok(!pv.sent_text.includes(n), `${n} 仍以原文出现在发送视图里`);
    assert.ok(pv.sent_text.includes("杭州云栖新材料有限公司") && pv.sent_text.includes("宁波海岳贸易有限公司"), "L2 机构名称保留");
    assert.deepEqual(pv.suspects, []);
    assert.ok((pv.replaced.person ?? 0) >= 13, JSON.stringify(pv.replaced));
    // 每个代号都能经受审计的还原接口还原（发送视图写回了令牌表），还原出的是原文里的人
    const seen = new Set<string>();
    for (const t of pv.tokens.filter((x: any) => x.category === "自然人")) {
      const token = pv.sent_text.slice(t.start, t.end);
      if (seen.has(token)) continue;
      seen.add(token);
      const r = await tk.inv("matters.tokens.restore", { matter_id: matter.matter_id, text: token });
      assert.ok(PERSONS.includes(r.text), `${token} → ${r.text}`);
    }
    assert.equal(seen.size, PERSONS.length, "八人八个代号");
  } finally {
    await tk.kernel.close();
  }
});

test("发送视图与估价：职务后拿不准的姓名列为疑似姓名（不直接放过）", { timeout: 120_000 }, async () => {
  const tk = await makeKernel({}, "b74-name-context-suspect");
  try {
    const { matter } = await tk.inv("matters.create", { title: "仓储合同纠纷", stance: "原告", basis: FULL, basis_source: "engagement_terms", basis_ref: "委托合同第 3 条" });
    const doc = await importText(tk.inv, matter.matter_id, "签收记录.txt", "08-21 门卫刘海代签、次日微信确认入库；业务员方明，电话另附。");
    const pv = await tk.inv("materials.send_preview", { matter_id: matter.matter_id, document_version_id: doc.document_version_id });
    const sus = pv.suspects.map((x: any) => pv.sent_text.slice(x.start, x.end)).sort();
    assert.deepEqual(sus, ["刘海", "方明"].sort(), JSON.stringify(sus));
    const est = await tk.inv("runs.estimate", { matter_id: matter.matter_id, scenario: "s1.contract_review", document_version_ids: [doc.document_version_id] });
    assert.ok(est.data_where.send_summary.suspects.unreviewed >= 2, JSON.stringify(est.data_where.send_summary.suspects));
  } finally {
    await tk.kernel.close();
  }
});

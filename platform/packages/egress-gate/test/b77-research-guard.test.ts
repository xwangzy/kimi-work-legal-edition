/**
 * 第 77 批（D-375）：专业数据库检索的出站筛查——涉密/限制事项禁止；自然人不作查询主体；法规、案例检索词不得含当事人或姓名。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatterTokenizer } from "@zr-legal/tokenizer";
import { screenResearchRequest } from "../src/research-guard.ts";

const parties = [
  { name: "甲科技有限公司", kind: "org" as const, aliases: ["甲公司"] },
  { name: "孙悦", kind: "person" as const },
];
const tz = () => new MatterTokenizer({ matterKey: Buffer.alloc(32, 5), parties });
const base = { v: 1, purpose: "due_diligence", subjects: [{ name: "甲科技有限公司" }], checks: ["profile", "litigation"], law_queries: [], case_queries: [] };
const ctx = (o: Record<string, unknown> = {}) => ({ dataLevel: "L2" as const, basisComplete: true, tokenizer: tz(), ...o });

test("合格请求放行：企业当事人名称作为查询主体允许发出（律师已逐次确认）", () => {
  const v = screenResearchRequest({ ...base, law_queries: ["股东未届出资期限转让股权后的出资责任"] }, ctx());
  assert.equal(v.decision, "allow");
  assert.match(v.decision === "allow" ? v.summary : "", /甲科技有限公司/);
});

test("涉密（L4）、当事人限制（L3b）、依据未齐备的 L2 事项一律拒绝", () => {
  assert.equal((screenResearchRequest(base, ctx({ dataLevel: "L4" })) as any).reason, "research_forbidden_l4");
  assert.equal((screenResearchRequest(base, ctx({ dataLevel: "L3b" })) as any).reason, "research_forbidden_l3b");
  assert.equal((screenResearchRequest(base, ctx({ basisComplete: false })) as any).reason, "basis_pending_no_egress");
  // L1 依据未齐备也可以（与联网检索同一口径）
  assert.equal(screenResearchRequest(base, ctx({ dataLevel: "L1", basisComplete: false })).decision, "allow");
});

test("自然人永不作为查询主体：名称里含当事人词典里的自然人即拒绝", () => {
  const v = screenResearchRequest({ ...base, subjects: [{ name: "孙悦个人独资企业有限公司" }] }, ctx());
  assert.equal((v as any).reason, "research_subject_person");
  const notOrg = screenResearchRequest({ ...base, subjects: [{ name: "孙悦" }] }, ctx());
  assert.equal((notOrg as any).reason, "research_subject_not_org");
});

test("法规、案例检索词含当事人名称、简称或自然人姓名即拒绝（不自动泛化）", () => {
  for (const q of ["甲科技有限公司 股东出资责任", "甲公司 违约金调整", "孙悦 借款纠纷"]) {
    const v = screenResearchRequest({ ...base, subjects: [], checks: [], case_queries: [q] }, ctx());
    assert.equal(v.decision, "deny", q);
    assert.equal((v as any).reason, "research_query_has_entity", q);
  }
  // L3a 也按“是否含实体”判定，一般性问题放行
  assert.equal(screenResearchRequest({ ...base, subjects: [], checks: [], case_queries: ["融资租赁合同 出租人取回权"] }, ctx({ dataLevel: "L3a" })).decision, "allow");
});

test("结构不合格直接拒绝（同一份契约校验）", () => {
  assert.equal((screenResearchRequest({ ...base, v: 2 }, ctx()) as any).reason, "research_request_version");
  assert.equal(screenResearchRequest(null, ctx()).decision, "deny");
});

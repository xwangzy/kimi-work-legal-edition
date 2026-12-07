/**
 * 专业数据库检索的出站筛查（第 77 批，D-375）。闸门对 /m/<事项>/research 的“开始检索”请求逐项核对，任何一项不合格即整单拒绝：
 *
 * - 结构：@zr-legal/research-contract 的 validateResearchRequest（同一份代码在内核与检索代理也各跑一遍）；
 * - 数据级别：涉密（L4）、当事人限制（L3b）事项禁止；四项依据未齐备的 L2 以上事项禁止（与联网检索同一口径）；
 * - 查询主体：只能是企业或机构全称（带组织后缀）或统一社会信用代码；名称里识别出自然人姓名（规则或当事人词典）即拒绝——
 *   **自然人永不作为查询主体**；企业名称本身允许发出（这正是尽调要查的对象，律师已在确认卡上逐次确认）；
 * - 法规、案例检索词：必须是一般性法律问题——用联网检索同一份筛查（screenSearchQuery）判定，只有“原样通过”才放行；
 *   含当事人名称、自然人姓名、事项代号或标识符的一律拒绝，并提示改写（检索词不做自动泛化：改写会改变检索意图，由 Agent 重写）。
 */
import { describeRequest, validateResearchRequest, type ResearchRequestV1 } from "@zr-legal/research-contract";
import type { MatterTokenizer } from "@zr-legal/tokenizer";
import { screenSearchQuery, type DataLevel } from "./search-guard.ts";

export type ResearchVerdict = { decision: "allow"; request: ResearchRequestV1; summary: string } | { decision: "deny"; reason: string; message: string };

export function screenResearchRequest(raw: unknown, ctx: { dataLevel: DataLevel; basisComplete: boolean; tokenizer: MatterTokenizer }): ResearchVerdict {
  if (ctx.dataLevel === "L4") return { decision: "deny", reason: "research_forbidden_l4", message: "涉密事项禁止专业数据库检索" };
  if (ctx.dataLevel === "L3b") return { decision: "deny", reason: "research_forbidden_l3b", message: "当事人限制事项禁止专业数据库检索" };
  if (!ctx.basisComplete && ctx.dataLevel !== "L0" && ctx.dataLevel !== "L1") return { decision: "deny", reason: "basis_pending_no_egress", message: "事项四项依据未齐备：只运行不出站的本机能力" };
  const v = validateResearchRequest(raw);
  if (!v.ok) return { decision: "deny", reason: v.reason, message: v.message };
  const r = v.request;
  for (const s of r.subjects) {
    if (!s.name) continue;
    // 名称里不得含自然人姓名（例如“张三个体工商户”“李四律师事务所”之外的个人名号）：规则识别或当事人词典里的自然人
    const persons = ctx.tokenizer.tokenize(s.name).entries.filter((e) => e.category === "person");
    const partyPersons = ctx.tokenizer.findParties(s.name).filter((p) => p.category === "person");
    if (persons.length > 0 || partyPersons.length > 0) return { decision: "deny", reason: "research_subject_person", message: "查询主体的名称里含自然人姓名：自然人不能作为专业数据库的查询主体" };
  }
  // 检索词：与联网检索同一份筛查；L3a 的逐条确认已由确认卡完成，这里按 L2 判定“是否含实体”
  const level: DataLevel = ctx.dataLevel === "L3a" ? "L2" : ctx.dataLevel;
  for (const q of [...r.law_queries, ...r.case_queries]) {
    const sv = screenSearchQuery(q, { dataLevel: level, basisComplete: ctx.basisComplete, preauthorizedGeneralize: false, tokenizer: ctx.tokenizer });
    if (sv.decision !== "pass" || sv.sent !== q) {
      return {
        decision: "deny",
        reason: "research_query_has_entity",
        message: `法规、案例检索词“${q.slice(0, 30)}”含当事人名称、自然人姓名、代号或标识符：请改写为一般性法律问题（例如“股东未届出资期限转让股权后的出资责任”）后重试`,
      };
    }
  }
  return { decision: "allow", request: r, summary: describeRequest(r) };
}

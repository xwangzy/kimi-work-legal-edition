/**
 * 第 77 批（D-374/D-375）：专业数据库检索的确认卡与任务能力。
 * - 真实联调发现：工具参数里没有版本号（内核执行时补 v: 1），确认卡却按原样校验，合格请求被显示成“请求不完整”——卡片与执行同一口径；
 * - 真实联调发现：开放任务的派生能力只有 read / write_draft，research.start（network）在端点被拒——开放任务加 network，问答档仍只读。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApprovalCard, type PendingApproval } from "../src/services/interaction-cards.ts";
import { runCapabilities } from "../src/identity.ts";

const ctx = { dataLevel: "L2", budget: { maxToolCalls: 100, maxSubagents: 3 }, screenSearch: () => ({ decision: "pass" as const }) };
const base: PendingApproval = {
  approval_id: "ap",
  tool: "mcp__legal__research_start",
  object_hash: "h",
  nonce: "n",
  expires_at: "2099-01-01T00:00:00.000Z",
  reason: "cross_boundary_network",
  cross_boundary: "③连接器写入或按次计费",
  scope_options: ["once"],
};
const card = (args: unknown, extra: Record<string, unknown> = {}) => buildApprovalCard({ ...base, input: { research: JSON.stringify(args) } } as PendingApproval, { ...ctx, ...extra }).card;

test("工具参数（不带版本号）→ 卡片写查谁、查什么、发到哪、怎么计费；只给“仅这一次”", () => {
  const c = card({ purpose: "due_diligence", subjects: [{ name: "宁德时代新能源科技股份有限公司" }], checks: ["profile", "litigation", "enforcement"] });
  assert.equal(c.kind, "connector");
  assert.match(c.title, /^专业数据库检索：.*宁德时代新能源科技股份有限公司/);
  assert.doesNotMatch(c.title, /请求不完整/);
  assert.equal(c.reject_only, undefined, "合格请求照常给“允许 / 不允许”");
  assert.match(c.destination, /中软检索服务 → 月之暗面托管智能体 → 天眼查（不带是哪个事项/);
  assert.match(c.cost ?? "", /天眼查约 4 次（每次 ¥0\.02）/);
  // “发什么”只列实际发出的文字与检查项个数，不把“会做什么”里的检查项名称再列一遍
  assert.equal(c.preview?.detail, "发出的只有：企业名称：宁德时代新能源科技股份有限公司；检查项 3 个");
  assert.deepEqual(c.scope_options, ["once"]);
  assert.match(c.why_detail ?? "", /“未检出”只说明该库在该接口下没有记录，不等于没有风险/);
});

test("法规检索词 → 华宇元典；计费按检索词数估算", () => {
  const c = card({ purpose: "legal_research", law_queries: ["股东未届出资期限转让股权后的出资责任"] });
  assert.match(c.destination, /华宇元典/);
  assert.match(c.cost ?? "", /华宇元典约 2 次（每次 ¥0\.08）/);
});

test("D-375：自然人作查询主体、多余字段、解析不了的参数 → 卡片写明不合格、不会发出", () => {
  for (const bad of [{ purpose: "due_diligence", subjects: [{ name: "张三" }], checks: ["profile"] }, { purpose: "due_diligence", subjects: [{ name: "甲科技有限公司" }], checks: ["profile"], extra: 1 }]) {
    const c = card(bad);
    assert.equal(c.title, "专业数据库检索（请求不完整）", JSON.stringify(bad));
    assert.match(c.destination, /不会发出/);
    // 允许了也不会发出：只给“退回让助手改正”，退回说明写明哪里不合格（第 77 批起诉状实测：律师点了“允许”）
    assert.equal(c.reject_only?.label, "退回让助手改正");
    assert.match(c.reject_only?.feedback ?? "", /没有发出.*重新调用 research\.start/);
  }
  const broken = buildApprovalCard({ ...base, input: { research: "{" } } as PendingApproval, ctx).card;
  assert.equal(broken.title, "专业数据库检索（请求不完整）");
});

test("代号还原只在卡片显示（本机）：标题与详情写真名", () => {
  const c = card({ purpose: "due_diligence", subjects: [{ name: "〔企业·A1〕" }], checks: ["profile"] }, { restore: (t: string) => t.replace("〔企业·A1〕", "甲科技有限公司") });
  // 与执行同一口径：主体名称先还原再校验（tools/research.ts 同经 requestFromToolArgs）
  assert.match(c.title, /^专业数据库检索：.*甲科技有限公司/);
  assert.match(c.preview?.detail ?? "", /甲科技有限公司/);
  // 没有还原能力时，代号形态不是带组织后缀的名称 → 不合格
  assert.equal(card({ purpose: "due_diligence", subjects: [{ name: "〔企业·A1〕" }], checks: ["profile"] }).title, "专业数据库检索（请求不完整）");
});

test("任务能力：开放任务含 network（只有 research.start 属此类）；问答档只读；其他场景不含", () => {
  assert.deepEqual(runCapabilities("a1.agent_task").fx, ["read", "write_draft", "network"]);
  assert.deepEqual(runCapabilities("a1.agent_task", "chat").fx, ["read"]);
  assert.ok(!runCapabilities("a1.drafting").fx.includes("network"));
  assert.ok(!runCapabilities("unknown").fx.includes("network"));
});

test("任务提示词【专业数据库】：没开通写明不调用、列为律师待办；开通写明哪几家；不知道（旧云端、没有控制面）不写这一行", async () => {
  const { researchLine, agentGoalPrompt } = await import("../src/executor/executor.ts");
  assert.equal(researchLine(null), "");
  assert.equal(researchLine(undefined), "");
  assert.match(researchLine([]), /没有开通.*不要调用 research\.start.*律师待办.*未经专业数据库核查/);
  assert.match(researchLine(["tianyancha"]), /已开通：天眼查。/);
  assert.match(researchLine(["tianyancha", "yuandian_law"]), /天眼查、华宇元典/);
  const base = { stance: "受让方", jurisdiction: "内地民商事", asOf: "2026-12-07", facts: "", goal: "尽调", methodLine: "", rulesBlock: "", prefsLine: "" };
  assert.doesNotMatch(agentGoalPrompt(base), /【专业数据库】/);
  assert.match(agentGoalPrompt({ ...base, researchSources: [] }), /【任务】尽调\n【专业数据库】本所没有开通/);
});

test("外部检索记录给律师看：查询时间写北京时间、查询日按北京日期、插件工具名换成接口名、查询参数去掉沙箱输出路径", async () => {
  const { bjTime, bjDate, apiLabel, paramsText } = await import("../src/tools/tools/research.ts");
  assert.equal(bjTime("2026-12-07T16:06:06.621Z"), "2026-12-08 00:06:06（北京时间）");
  assert.equal(bjTime("2026-12-08T00:01:58+08:00"), "2026-12-08 00:01:58（北京时间）");
  assert.equal(bjDate("2026-12-07T16:30:00Z"), "2026-12-08", "UTC 写法不能截成前一天");
  assert.equal(apiLabel("tianyancha_company_search"), "企业搜索（核准全称）");
  assert.equal(apiLabel("工商信息-企业基本信息"), "工商信息-企业基本信息");
  assert.equal(paramsText({ search_keyword: "宁德时代", file_path: "/mnt/out/company_search.csv" }), '{"search_keyword":"宁德时代"}');
  // 明细表日期列：数据库的 8 位写法与占位 0（第 77 批法规研究实测：华宇元典“施行日期”）
  const { cellText } = await import("../src/tools/tools/research.ts");
  assert.equal(cellText("施行日期", "20210101"), "2021-01-01");
  assert.equal(cellText("施行日期", "0"), "");
  assert.equal(cellText("施行日期", 0), "");
  assert.equal(cellText("条号", "20210101"), "20210101", "非日期列原样");
  assert.equal(cellText("返回条数", 0), 0);
});

test("说明按用途写：起诉状核被告身份不说成尽调", () => {
  const c = card({ purpose: "litigation", subjects: [{ name: "嘉兴禾丰包装科技有限公司" }], checks: ["profile", "abnormal"] });
  assert.match(c.why, /核对对方企业的登记名称/);
  assert.doesNotMatch(c.why, /尽调/);
  assert.match(card({ purpose: "due_diligence", subjects: [{ name: "甲科技有限公司" }], checks: ["profile"] }).why, /尽调要查的对象/);
});

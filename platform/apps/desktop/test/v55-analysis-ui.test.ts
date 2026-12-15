/** V55 分析台界面（06 §6、04 §3.4）：读到哪里、事实的状态、按争点与焦点分组、质证还差几项、要件与风险的说法；并守住几条写法约束。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { AnalysisView, Cross, FactAttr } from "../src/api-analysis.ts";
import { aiBlockText, byFocus, clientFacts, crossLine, DESK_TABS, elementCount, elementTone, purposeText, factsByIssue, failedRows, inFilter, isDeskTab, issueTag, packNote, readAheadHint, readLine, sortIssues, stanceLabel, STANCES, STATE_HINT } from "../src/lib/analysis-page.ts";
import { factSourceText } from "../src/lib/facts.ts";
import { matterTabOf, matterTabPath } from "../src/lib/matter-tab.ts";

const src = (f: string): string => readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), "utf8");
const LABELS = { admitted: "对方已认", denied: "对方否认", silent: "对方未表态", theirs: "对方说的", pending: "待核", exempt: "不用证明" };
const issue = (issue_id: string, type: "ours" | "opponent" | "court", order: number) => ({ issue_id, type, order, text: issue_id, choice: "undecided" }) as const;
const attr = (p: Partial<FactAttr>): FactAttr => ({ stance: "pending", why: null, ours: null, client: false, issues: [], ai: false, ...p });
const cross = (p: Partial<Record<keyof Cross, "accept" | "dispute">>): Cross => Object.fromEntries((["authenticity", "legality", "relevance", "purpose"] as const).map((k) => [k, { choice: p[k] ?? "unset", note: null }])) as Cross;
const CASE: AnalysisView["case"] = { case_type: "sale", case_type_label: "买卖合同纠纷", guess: null, read_ahead: false, read_ahead_by: "default", has_pack: true, pack_reviewed_by: null, sensitive: false, firm_default: false };

test("分析台五页各有地址；旧地址照常可用", () => {
  assert.deepEqual(DESK_TABS.map(([k]) => k), ["facts", "issues", "evidence", "elements", "risk"]);
  for (const [k] of DESK_TABS) assert.equal(matterTabOf(k), k);
  assert.equal(matterTabPath("m", "evidence", "d1"), "/matter/m/evidence/d1");
  assert.ok(isDeskTab("risk") && !isDeskTab("materials"));
});

test("读到哪里了：没有文字的不算进应读；在读、没读、读完说法不同；失败的写文件名和原因", () => {
  const ev = (id: string, done: boolean) => ({ document_version_id: id, filename: `${id}.pdf`, digest: done ? {} : null }) as unknown as AnalysisView["evidence"][number];
  assert.equal(readLine({ evidence: [], reading: [], no_text: [] }), "还没有材料");
  assert.equal(readLine({ evidence: [ev("a", false), ev("b", false)], reading: [], no_text: ["b"] }), "1 份材料，AI 还没开始读");
  assert.equal(readLine({ evidence: [ev("a", true), ev("b", false)], reading: ["b"], no_text: [] }), "正在读 1 份，已读 1 / 2");
  assert.equal(readLine({ evidence: [ev("a", true), ev("b", false)], reading: [], no_text: [] }), "2 份材料，读过 1 份");
  assert.equal(readLine({ evidence: [ev("a", true), ev("b", false)], reading: [], no_text: ["b"] }), "1 份材料都读过了");
  assert.equal(readLine({ evidence: [ev("b", false)], reading: [], no_text: ["b"] }), "材料里还没有可读的文字");
  assert.deepEqual(failedRows({ evidence: [ev("a", false)], failed: { a: "用时太久", 已移走: "x" } }), [{ id: "a", filename: "a.pdf", why: "用时太久" }]);
});

test("自动先读：敏感事项写明不会自动读；为本事项打开的、律所统一打开的说法不同", () => {
  assert.match(readAheadHint({ ...CASE, sensitive: true }), /敏感事项不会自动读/);
  assert.match(readAheadHint({ ...CASE, sensitive: true, read_ahead: true, read_ahead_by: "matter" }), /单独打开/);
  assert.match(readAheadHint(CASE), /缺省关着/);
  assert.match(readAheadHint({ ...CASE, read_ahead: true, firm_default: true }), /律所设为自动/);
});

test("不能用 AI 的原因说成律师能懂的话，能自己补的给入口", () => {
  for (const r of ["四项依据待确认：模型推理与联网都不会发生，只运行本机能力", "敏感事项（L3a）经标准端点推理须由律所管理员放开（或改用律所私有端点）", "当事人限制（L3b）：不使用云端模型与联网检索，只允许律所私有模型端点"]) assert.ok(!/L3|端点|推理/.test(aiBlockText(r).text), r);
  assert.equal(aiBlockText("四项依据待确认：x").basis, true);
  assert.equal(aiBlockText("敏感事项（L3a）x").basis, false);
  assert.match(aiBlockText("席位已用完").text, /席位已用完/);
});

test("事实的态度：待核不另出标签；对方说的接上我方认不认；律师能选到每一种", () => {
  assert.equal(stanceLabel(undefined, LABELS), null);
  assert.equal(stanceLabel(attr({}), LABELS), null);
  assert.deepEqual(stanceLabel(attr({ stance: "admitted" }), LABELS), { text: "对方已认", tone: "green" });
  assert.deepEqual(stanceLabel(attr({ stance: "theirs", ours: "dispute" }), LABELS), { text: "对方说的 · 我方不认", tone: "orange" });
  assert.equal(new Set(STANCES).size, 6);
});

test("给客户看的：只有律师勾了、确认过、有出处的；其余只报数", () => {
  const f = (fact_id: string, status: string, doc: string | null = "d", anchor_status = "located") => ({ fact_id, status, document_version_id: doc, anchor_status });
  const facts = [f("好", "confirmed"), f("没勾", "confirmed"), f("没确认", "proposed"), f("没出处", "confirmed", null), f("找不到", "confirmed", "d", "not_found"), f("驳回", "rejected")];
  const on = attr({ client: true });
  const r = clientFacts(facts, { 好: on, 没确认: on, 没出处: on, 找不到: on, 驳回: on });
  assert.deepEqual(r.show.map((x) => x.fact_id), ["好"]);
  assert.deepEqual(r.held.map((x) => x.fact_id), ["没确认", "没出处", "找不到"]);
});

test("按争点：一条可以在几个争点下；争点删了的回到“还没对到”", () => {
  const f = (fact_id: string) => ({ fact_id, status: "proposed", document_version_id: null, anchor_status: "" });
  const g = factsByIssue([f("a"), f("b"), f("c")], { a: attr({ issues: ["o1", "p1"] }), b: attr({ issues: ["已删"] }) }, [issue("o1", "ours", 1), issue("p1", "opponent", 1)]);
  assert.deepEqual(g.map((x) => [x.issue?.issue_id ?? null, x.facts.map((y) => y.fact_id)]), [["p1", ["a"]], ["o1", ["a"]], [null, ["b", "c"]]]);
});

test("按法庭焦点重排：同一项可在几个焦点下，没归的放最后，序号不变，一项不少", () => {
  const xs = [issue("o2", "ours", 2), issue("o1", "ours", 1), issue("p1", "opponent", 1), issue("c2", "court", 2), issue("c1", "court", 1)];
  const g = byFocus(xs, { o1: ["c1", "c2"], p1: ["c1"] });
  assert.deepEqual(g.map((x) => [x.focus?.issue_id ?? null, x.items.map((i) => i.issue_id)]), [["c1", ["p1", "o1"]], ["c2", ["o1"]], [null, ["o2"]]]);
  assert.deepEqual(new Set(g.flatMap((x) => x.items.map((i) => i.issue_id))), new Set(["o1", "o2", "p1"]));
  assert.deepEqual(sortIssues(xs).map(issueTag), ["焦点 1", "焦点 2", "对方 1", "我方 1", "我方 2"]);
});

test("质证：只算对方作为证据提交的；写明还差哪几项；四项各写各的", () => {
  const e = (p: object) => ({ party: "theirs", listed: true, cross: cross({}), ...p }) as Parameters<typeof crossLine>[0];
  assert.equal(crossLine(e({ listed: false })), null);
  assert.equal(crossLine(e({ party: "ours" })), null);
  assert.deepEqual(crossLine(e({})), { text: "质证意见还没写", open: true });
  assert.deepEqual(crossLine(e({ cross: cross({ authenticity: "accept" }) })), { text: "质证还差：合法性、关联性、证明目的", open: true });
  assert.deepEqual(crossLine(e({ cross: cross({ authenticity: "accept", legality: "accept", relevance: "dispute", purpose: "dispute" }) })), { text: "质证已写全：不认可关联性、证明目的", open: false });
  assert.ok(inFilter({ party: "court" }, "unset") && !inFilter({ party: "court" }, "theirs"));
});

test("要件：没有律师审定就照实写；有证据不等于已经证明；对方举证的不算我方缺口", () => {
  assert.match(packNote(CASE), /内容还没有律师审定/);
  assert.match(packNote({ ...CASE, pack_reviewed_by: "王律师" }), /王律师审定/);
  assert.match(STATE_HINT.in_hand, /不等于已经证明/);
  assert.deepEqual([elementTone({ burden: "them", state: "none" }), elementTone({ burden: "us", state: "none" })], ["gray", "red"], "对方没有证据不是我方的缺口");
  assert.deepEqual([purposeText("证明第一批货物已签收"), purposeText("用于证明：已付款"), purposeText("付款")], ["第一批货物已签收", "已付款", "付款"]);
  assert.equal(elementCount([{ burden: "us", state: "none" }, { burden: "them", state: "none" }, { burden: "unset", state: "in_hand" }]), "3 条要件，我方要证明的 2 条，其中 1 条没有证据或偏弱");
});

test("律师自己加的事实没摘原句，不说成“没有找到原文”；AI 找不到原句的照旧提醒", () => {
  const m = new Map([["d", "送货单.pdf"]]);
  assert.equal(factSourceText({ document_version_id: "d", anchor_status: "not_found", page: null, quote: null }, m), "送货单.pdf（没有摘原句）");
  assert.match(factSourceText({ document_version_id: "d", anchor_status: "not_found", page: null, quote: "某句" }, m), /没有找到原文/);
});

test("写法约束：AI 列的都标出来；没有一次全认可；风险不写胜诉率；给客户的话要律师确认；界面不出现工程词", () => {
  const files = ["AnalysisDesk", "EvidencePanel", "ElementsPanel", "RiskPanel", "FactForms"].map((f) => src(`components/${f}.tsx`));
  for (const f of ["FactsPanel", "EvidencePanel", "ElementsPanel", "RiskPanel"]) assert.ok(src(`components/${f}.tsx`).includes("AI 列的"), f);
  for (const s of files) {
    const ui = s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.ok(!/全部认可|一键|胜诉概率|保证不|V55|D-\d/.test(ui));
    assert.ok(!/style=\{/.test(ui), "不写内联样式");
  }
  const risk = src("components/RiskPanel.tsx");
  assert.ok(/!d\.client\.trim\(\)/.test(risk) && risk.includes("我确认，可以给客户"));
  assert.ok(src("main.tsx").indexOf("styles-analysis.css") < src("main.tsx").indexOf("styles-density.css"));
  assert.ok(/issue\|cross/.test(src("components/IssuesPanel.tsx")), "质证意见表不当成可对照的草稿");
});

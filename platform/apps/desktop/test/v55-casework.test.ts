/** V55 争点、签发、对外版、期限四组界面：纯函数与源码约束（06 §2、§4.2、§5.6～§5.8，04 §3.4～§3.6）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { adviceReady, canExplain, choiceButton, decidedLine, countLine, countOpponent, GROUP_MAX, groupable, issueKey, mostlyUndecided, opponentDocs, orderProcedural, proceduralDue, stepId, undecidedLine } from "../src/lib/issues-page.ts";
import { attention, attentionText, checkLead, confirmCell, dueWords, mergeAgenda, mismatchText, servedReady } from "../src/lib/deadline-page.ts";
import { baselineWarning, blockerGo, cardsLeftText, checkLine, choiceWords, confirmLabel, pendingLine, splitQuotes, unseenShort } from "../src/lib/signoff-page.ts";
import { decideMatterTab, matterTabOf, matterTabPath } from "../src/lib/matter-tab.ts";

const src = (f: string): string => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
const now = Date.parse("2026-12-15T02:00:00Z");
const issue = (x: Record<string, unknown>): any => ({ issue_id: "i", type: "opponent", order: 1, choice: "undecided", advice: null, reason: null, proc: null, due: null, last_point: null, ...x });

test("争点数数：已定、AI 有建议、要律师定三档互不重叠；没定完时开始写之前说一句", () => {
  const c = countOpponent([issue({ choice: "admit", advice: "deny" }), issue({ advice: "deny" }), issue({}), issue({ type: "procedural" })]);
  assert.deepEqual(c, { total: 3, decided: 1, advised: 1, need: 1 });
  assert.equal(countLine(c), "对方主张 3 项：已定 1 · AI 有建议 1 · 需要你定 1");
  assert.equal(undecidedLine(c), "对方主张里还有 2 项没定怎么回应。");
  assert.equal(undecidedLine({ total: 2, decided: 2, advised: 0, need: 0 }), null);
  const open = (total: number, decided: number) => mostlyUndecided({ total, decided, advised: 0, need: 0 });
  assert.deepEqual([open(22, 0), open(4, 1), open(4, 2), open(4, 4), open(0, 0)], [true, true, false, false, false], "一半以上没定才把“去争点页定”放成主按钮");
});

test("按键：J/K 移动、A 接受建议、1～4 选回应；回车什么都不接受；连按 A 不会变成批量接受", () => {
  assert.deepEqual(issueKey("J"), { kind: "move", step: 1 });
  assert.deepEqual(issueKey("3"), { kind: "choose", choice: "partial" });
  for (const k of ["Enter", " ", "5", "0", "y"]) assert.equal(issueKey(k), null, k);
  assert.equal(adviceReady(1000, 1200), false);
  assert.equal(adviceReady(1000, 1300), true);
  assert.equal(stepId(["a", "b"], "b", 1), "b");
  assert.equal(stepId([], null, 1), null);
});

test("要先补一句话的选项带省略号；一起定只收还没定的对方主张，每次不超过 6 项", () => {
  assert.equal(choiceButton("partial"), "部分承认…");
  assert.equal(choiceButton("deny"), "否认");
  assert.equal(GROUP_MAX, 6);
  assert.equal(groupable(issue({ choice: "deny" })), false);
  assert.equal(groupable(issue({ type: "ours" })), false);
});

test("程序性事项：有线索的在前、已定的在后；有日子写天数，没登记说清先登记什么，过期写“已过期，未提出”", () => {
  const p = [issue({ issue_id: "a", type: "procedural", order: 1, choice: "waive" }), issue({ issue_id: "b", type: "procedural", order: 2 }), issue({ issue_id: "c", type: "procedural", order: 3, reason: "合同有仲裁条款" })];
  assert.deepEqual(orderProcedural(p).map((i) => i.issue_id), ["c", "b", "a"]);
  assert.deepEqual(proceduralDue(issue({ last_point: "提交答辩状期间", due: { name: "", due: "2026-12-18" } }), now), { text: "须在提交答辩状期间提出 · 12 月 18 日截止（还有 3 天）", tone: "red" });
  assert.match(proceduralDue(issue({ last_point: "首次开庭前", proc: { due: "hearing" } }), now).text, /登记开庭日后提醒/);
  assert.match(proceduralDue(issue({ last_point: "提交答辩状期间", due: { name: "", due: "2026-12-10" } }), now).text, /已过期，未提出/);
});

test("逐段对照只列对方文书：标了“我方”的答辩状不列，标了“对方”的排最前", () => {
  const d = (id: string, filename: string, role: string | null): any => ({ document_version_id: id, filename, role });
  assert.deepEqual(opponentDocs([d("1", "民事答辩状.docx", "ours"), d("2", "民事起诉状.docx", null), d("3", "来函.docx", "theirs"), d("4", "合同.docx", null)]).map((x) => x.document_version_id), ["3", "2"]);
});

test("签发页：每一种拦截都有去处；句子对应的跳到那一段，没定的跳到那一项", () => {
  const go = (code: string, text = "", item: any = null): any => blockerGo({ code, text } as any, item, "av1", "m1");
  assert.equal(go("pending_changes", "", { block: "b/1", issue_id: null }).path, "/doc/av1?block=b%2F1");
  assert.equal(go("placeholder", "", { block: null, issue_id: "i9" }).path, "/matter/m1/issues/i9");
  assert.equal(go("unmapped").path, "/matter/m1/issues/compare");
  assert.equal(go("confirm").id, "so-confirm");
  assert.equal(go("unsaved").to, "save");
  assert.equal(go("decided_not_written").to, "write");
  assert.equal(go("以后新增的一种").path, "/doc/av1");
});

test("第二区按钮写清确认的是什么；超过 3 句先给对不上范围的", () => {
  assert.equal(confirmLabel({ kind: "procedural", choice: "不提出", quotes: [], issue_ids: ["a"] } as any), "确认不提");
  assert.equal(confirmLabel({ kind: "partial", choice: null, quotes: [], issue_ids: ["a"] } as any), "确认这个范围");
  assert.equal(confirmLabel({ kind: "unknown", choice: null, quotes: [], issue_ids: ["a", "b"] } as any), "确认这 2 项");
  assert.equal(choiceWords("稍后决定"), "开庭前再定");
  const q = [1, 2, 3, 4].map((n) => ({ text: `${n}`, off_scope: n === 3 })) as any[];
  const s = splitQuotes(q);
  assert.deepEqual([s.shown.map((x: any) => x.text), s.rest.length], [["3"], 3]);
  assert.equal(unseenShort([]), null);
  assert.equal(unseenShort([{ key: "a", title: "首部", no: 1 }]), "“首部”你还没打开过");
});

test("导出页：没查过的写不适用、不打勾；和没发出去过的版本比较要提醒；卡片没定完说还差几张", () => {
  assert.equal(checkLine({ key: "parties", label: "当事人名称与地位", state: "na", detail: null } as any).mark, "–");
  assert.equal(checkLine({ key: "tokens", label: "残留的代号", state: "ok", detail: null } as any).text, "没有残留的代号");
  assert.equal(checkLine({ key: "tokens", label: "残留的代号", state: "bad", detail: "2 处" } as any).text, "残留的代号：2 处");
  assert.equal(pendingLine({ ai: 3, member: 0, external: 1, self: 0 }), "AI 3 处 · 同事 0 处 · 外部 1 处 · 你自己 0 处");
  const v = { baselines: [{ artifact_version_id: "a", exported: true }, { artifact_version_id: "b", exported: false }] } as any;
  assert.equal(baselineWarning(v, "a"), null);
  assert.match(baselineWarning(v, "b")!, /内部删掉的内容会以删除线出现/);
  assert.equal(cardsLeftText(0), null);
  assert.match(cardsLeftText(2)!, /还有 2 张卡片没决定/);
});

test("末页那一行标识：标识日志用不了时不给去掉的选项，也不会漏传", () => {
  const p = src("pages/ExternalExport.tsx");
  assert.ok(p.includes("const withLabel = label || !view.label_optional"));
  assert.equal(p.match(/, withLabel, noteText\)/g)?.length, 2, "预览与导出用同一个选择");
});

test("期限行：天数与颜色；算不出的写要人工确定；第二人一栏区分一致、没核对、不一致", () => {
  assert.deepEqual(dueWords("2026-12-15", "open", now), { text: "今天", tone: "red" });
  assert.deepEqual(dueWords("2026-12-10", "open", now), { text: "已过 5 天", tone: "past" });
  assert.equal(dueWords(null).text, "要人工确定");
  const t = { ok: "已由两人确认", pending: "未经第二人确认", mismatch: "两人填的不一致", alone: "没有第二人", "n/a": "" } as any;
  assert.deepEqual(confirmCell({ confirm_state: "ok", confirmed_by: "u2" } as any, t, { u2: "李律师" }, "u1"), { text: "李律师已核对", tone: "ok" });
  assert.equal(confirmCell({ confirm_state: "mismatch", confirmed_by: null } as any, t, {}, "u1").tone, "bad");
  assert.equal(servedReady({ doc_type: "complaint", served_on: "2026-12-16" } as any, "2026-12-15"), "送达日不能晚于今天");
  const s = { author: "u1", check: { by: "u2", diff: ["送达日"] } } as any;
  assert.match(mismatchText(s, { u1: "王律师", u2: "李律师" }, "u1"), /^李律师独立核对的结果和你登记的不一样：送达日/);
  assert.match(mismatchText(s, { u1: "王律师", u2: "李律师" }, "u2"), /^你核对的结果和王律师登记的不一样/);
});

test("期限总表：登记的期限与它的提醒并成一行；没日期的单列；同一事项的程序性事项并成一行", () => {
  const inbox: any[] = [
    { kind: "deadline", deadline_id: "d1", matter_id: "m", matter_title: "甲诉乙", text: "答辩期", due: "2026-12-21" },
    { kind: "deadline", deadline_id: "d2", matter_id: "m", matter_title: "甲诉乙", text: "上诉期", due: null },
    { kind: "deadline", deadline_id: "d3", matter_id: "m", matter_title: "甲诉乙", text: "开庭", due: "2026-12-30" },
    { kind: "procedural", matter_id: "m", matter_title: "甲诉乙", text: "管辖异议", issue_id: "i1", due: "2026-12-21" },
    { kind: "procedural", matter_id: "m", matter_title: "甲诉乙", text: "反诉", issue_id: "i2", due: "2026-12-19" },
    { kind: "check", matter_id: "m", matter_title: "甲诉乙", service_id: "s1", from: "王律师" },
  ];
  const r = mergeAgenda([{ key: "r1", due_date: "2026-12-20", reminder: { deadline_id: "d1", due_date: "2026-12-20" } }, { key: "r2", due_date: "2026-12-22", reminder: { deadline_id: null, due_date: "2026-12-22" } }], inbox);
  assert.deepEqual(r.rows.map((x) => [x.key, x.due_date]), [["r1", "2026-12-21"], ["r2", "2026-12-22"], ["dl:d3", "2026-12-30"]], "以登记的期限为准，不出现两行");
  assert.deepEqual(r.undated.map((x) => x.deadline_id), ["d2"]);
  const a = attention(inbox);
  assert.deepEqual(a.map((x) => x.kind), ["check", "procedural"]);
  assert.deepEqual(attentionText(a[1]!), { text: "管辖异议、反诉 2 项程序性事项还待定，最早 12 月 19 日截止", go: "去定", path: "/matter/m/issues" });
  assert.equal(attentionText(a[0]!).path, "/matter/m/deadlines/s1");
  assert.equal(inbox[3].text, "管辖异议", "不改传进来的数据");
});

test("事项页签：五个在外（事实、争点合进分析台）、其余收进“更多”；地址能带到那一项；默认停在材料", () => {
  assert.equal(matterTabPath("m", "issues", "i1"), "/matter/m/issues/i1");
  assert.equal(matterTabOf("issues"), "issues");
  assert.equal(matterTabOf("没有的"), null);
  assert.equal(decideMatterTab(null, "m", 3, false).tab, "materials");
  const m = src("pages/Matter.tsx");
  for (const t of ["期限与分工", "记录", "更多"]) assert.ok(m.includes(t), t);
  assert.ok(m.includes("<AnalysisDesk") && src("components/AnalysisDesk.tsx").includes("<IssuesPanel") && m.includes("<DeadlinesPanel"));
});

test("签发只有一条路：成稿在签发页签，复核页只把人带过去；没有“全部确认”的按钮", () => {
  const s = src("pages/Signoff.tsx");
  assert.ok(/blockers\.length > 0 \|\| !!sc\.lack \|\| !ack/.test(s), "还有拦截、核对没勾完、没勾“已审阅”都不能签");
  assert.ok(!/<button[^>]*>\s*全部确认/.test(s));
  const r = src("pages/Review.tsx");
  assert.ok(r.includes("onSignoffPage") && r.includes("nav(`/signoff/${"));
  const app = src("App.tsx");
  assert.ok(app.includes('case "signoff":') && app.includes('case "export":'));
});

test("对外版、期限表经系统保存框落盘；核对之前的界面不拿登记人填的内容", () => {
  const f = readFileSync(new URL("../electron/file-dialogs.cjs", import.meta.url), "utf8");
  for (const m of ["external.export", "deadlines.export"]) assert.ok(f.includes(`"${m}"`), m);
  const sig = /export function BlindCheck\(p: \{([^}]*)\}/.exec(src("components/DeadlineForms.tsx"))?.[1] ?? "";
  assert.ok(sig.includes("serviceId") && !/ServiceRow|BoardView;/.test(sig.replace(/onDone[^;]*/, "")), "核对表单只拿到编号，拿不到登记人填的日期");
  assert.ok(src("components/Sidebar.tsx").includes('label: "期限"') && src("lib/guide-steps.ts").includes("“期限”帮你盯"), "期限只有一个入口名");
});

test("期限页开头：本所放宽了哪几类要写明，上诉期与申请撤销裁决始终两个人", () => {
  assert.match(checkLead({ second_person: true, relaxed: [] }), /上诉期、答辩期这类期限要由第二人/);
  assert.match(checkLead({ second_person: true, relaxed: ["litigation", "labor"] }), /允许诉讼、劳动仲裁的普通期限由一个人确认；上诉期.*申请撤销仲裁裁决的期限仍要第二人/);
  assert.match(checkLead({ second_person: false, relaxed: ["litigation"] }), /只有一位/);
});

test("论点确认卡：对方主张还有没定回应的，确认前先说清楚会留空，并能去争点页（真实任务：只确认了论点，拿到满篇占位）", () => {
  const card = src("components/OutlineConfirm.tsx");
  assert.match(card, /openIssues \? "，没定的留空" : ""/);
  assert.match(card, /去争点页定/);
  const run = src("pages/RunView.tsx");
  assert.match(run, /undecidedLine\(c\)/);
  assert.match(run, /most: mostlyUndecided\(c\)/);
  assert.match(run, /open=\{openIssues \? \{ \.\.\.openIssues, onGo: \(\) => nav\(`\/matter\/\$\{matterId\}\/issues`\) \} : null\}/);
});

test("承认、否认、不知情定完还能写明怎么答；写过的显示在那一项下面", () => {
  for (const choice of ["admit", "deny", "unknown"]) assert.equal(canExplain(issue({ choice })), true);
  for (const choice of ["undecided", "partial"]) assert.equal(canExplain(issue({ choice })), false);
  assert.equal(canExplain(issue({ type: "procedural", choice: "waive" })), false);
  assert.match(decidedLine(issue({ choice: "deny", decision_reason: "不评价动机", decided_by: "me" }), {}, "me"), /写明：不评价动机 · 你定的/);
  const p = src("components/IssuesPanel.tsx");
  assert.match(p, /写明怎么答/);
  assert.doesNotMatch(p, /maxLength=\{300\}/);
});

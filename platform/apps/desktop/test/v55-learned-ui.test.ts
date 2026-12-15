/** V55 写法与要点、我的方法、知识库的界面：纯函数与源码约束（06 §4.3、§7；04 §6）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { affectedText, answerAsk, approverGap, askText, canMust, carryCount, carryLine, countText, crossCheck, firmBlocked, isMust, methodCard, methodFor, methodIdOf, methodRows, methodStart, moveStep, mySubmissions, NO_CHOICE, scopeText, sourceText, styleGroups, styleMeta, toggleSkip, usedLine, versionState, waitingForMe, whoSees } from "../src/lib/learned-page.ts";
import { pendingOptions } from "../src/lib/pending-options.ts";
import { buildGoal, SCENARIOS } from "../src/lib/scenarios.ts";

const src = (f: string): string => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
const style = (x: Record<string, unknown> = {}): any => ({ item_id: "s1", kind: "style", tier: "format", status: "active", body: { text: "结尾不写“综上所述”" }, scope: {}, uses: 0, reverts: 0, source_names: [], source_state: "ok", source_title: { title: "甲公司事项" }, source_matter_id: "m1", ...x });
const point = (x: Record<string, unknown> = {}): any => style({ item_id: "p1", kind: "point", tier: null, body: { text: "先核对签证", basis: null, basis_type: "judgment" }, ...x });

test("三档分开列：候选措辞单独问，格式与措辞各一组；条数按生效与暂停写", () => {
  const g = styleGroups([style(), style({ item_id: "s2", tier: "wording" }), style({ item_id: "s3", tier: "wording", status: "candidate" }), point()]);
  assert.deepEqual([g.format.length, g.wording.length, g.asks.length], [1, 1, 1]);
  assert.equal(countText([style(), style({ status: "paused" })]), "1 条生效 · 1 条已暂停");
  assert.equal(countText([style({ status: "paused" })]), "1 条已暂停");
  assert.equal(styleMeta(style({ uses: 9, reverts: 1, scope: { doc_types: ["answer", "statement"] } })), "答辩状、代理词 · 用过 9 次 · 被我改回 1 次");
  assert.equal(scopeText({ case_type: "建设工程", side: "承包人" }), "建设工程 · 我方是承包人");
});

test("来源看不到时不说名称；来源案件的当事人还在文字里，写明用不到别的事项", () => {
  for (const s of ["gone", "left"]) assert.doesNotMatch(sourceText(point({ source_state: s, source_title: null })), /〈/);
  assert.equal(crossCheck(point({ source_names: ["青峰铸造"] })).tone, "bad");
  assert.equal(crossCheck(point({ source_state: "gone" })).tone, "warn");
  assert.equal(crossCheck(point()).tone, "ok");
});

test("开始前：逐条取消、必须项取消不了、要先问的没点“用”就不算带上", () => {
  const r: any = {
    use: [{ item_id: "a", kind: "style", text: "x" }, { item_id: "b", kind: "point", text: "y（必须遵守）", from_library: "本所规定" }, { item_id: "c", kind: "point", text: "z（必须遵守）" }],
    ask: [{ item_id: "q", kind: "point", text: "w", source_title: "甲公司事项", members: ["王律师", "赵律师"], reason: "members" }],
    blocked: [],
    instructions: [],
  };
  assert.deepEqual([isMust(r.use[1]), isMust(r.use[2])], [true, false]);
  assert.deepEqual(carryCount(r, NO_CHOICE), { styles: 1, points: 2, asks: 1 });
  let c = toggleSkip(toggleSkip(NO_CHOICE, "a", false), "b", false);
  assert.deepEqual(carryCount(r, c), { styles: 0, points: 2, asks: 1 });
  c = answerAsk(c, "q", true);
  assert.deepEqual(carryCount(r, c), { styles: 0, points: 3, asks: 0 });
  c = answerAsk(c, "q", false);
  assert.deepEqual([c.use, c.skip.includes("q")], [[], true]);
  assert.equal(carryLine({ styles: 3, points: 2, asks: 1 }, 1), "这次带上 3 条写法、2 条办案要点，取消了 1 条；1 条要先问你");
  assert.match(askText(r.ask[0]), /〈甲公司事项〉；本事项的成员王律师、赵律师不在那个事项里/);
  assert.doesNotMatch(askText({ ...r.ask[0], reason: "source_gone", source_title: null }), /王律师/);
});

test("取舍与所用方法在重新估价、记完授权之后照样带上，并真的传给内核", () => {
  const learned = { use: ["q"], skip: ["a"] };
  const o = pendingOptions({ skill: "defense-draft", learned, methodId: "m9" });
  assert.deepEqual([o.learned, o.methodId], [learned, "m9"]);
  const s = src("components/RunSheet.tsx");
  assert.match(s, /\{ learned: p\.learned \}/);
  assert.match(s, /\{ method_id: p\.methodId \}/);
});

test("用到了哪些：本人写“你的”，能签发的写是谁的，其余成员只有条数", () => {
  assert.equal(usedLine({ styles: 3, points: 2, mine: true, items: [] }), "这一稿用了 3 条写法、2 条办案要点");
  assert.equal(usedLine({ styles: 1, points: 0, mine: false, by_name: "王律师", items: [{ kind: "style", text: "x" }] }), "这一稿用了王律师带上的 1 条写法");
  assert.equal(usedLine({ styles: 1, points: 2, mine: false, items: [] }), "这一稿用了 3 条个人写法或要点");
  assert.equal(usedLine({ styles: 0, points: 0, mine: true, items: [] }), null);
  assert.match(affectedText([{ matter_id: "m", matter_title: "t", run_id: "r", at: "", artifacts: [{ artifact_version_id: "a", filename: "f", status: "" }] }]), /1 份文书/);
});

test("我的方法：以内置卡为底换上自己的名称与步骤；从头写的只问要做什么；来源写清，不冒充内置", () => {
  const base = SCENARIOS.find((c) => c.skill === "defense-draft")!;
  const body = { title: "短篇答辩", purpose: "", base_skill: "defense-draft", steps: [{ text: "先列无争议事实", from: "" }], checks: [], version: 1 };
  const c = methodCard({ item_id: "m1", body });
  assert.deepEqual([c.title, c.skill, c.steps, c.fields.length], ["短篇答辩", base.skill, ["先列无争议事实"], base.fields.length]);
  const own = methodCard({ item_id: "m2", body: { ...body, base_skill: null } });
  assert.equal(own.skill, undefined);
  assert.equal(buildGoal(own, { task: "写一份代理意见" }, ""), "写一份代理意见");
  const mine: any = { item_id: "m1", status: "active", body, base_title: "起草答辩状" };
  assert.match(methodFor({ mine: [mine], shared: [] }, "m1")!.from, /^你自己的方法，以内置方法〈起草答辩状〉为底/);
  assert.match(methodFor({ mine: [], shared: [{ ...mine, library: { scope: "firm", name: "诉讼规范" } }] }, "m1")!.from, /^来自本所知识库〈诉讼规范〉的方法/);
  assert.equal(methodFor({ mine: [{ ...mine, status: "paused" }], shared: [] }, "m1"), null);
  assert.equal(methodIdOf(methodStart("wi_1").replace("/start/", "")), "wi_1");
  assert.equal(methodIdOf("defense"), null);
  assert.deepEqual(moveStep([1, 2, 3], 0, 1), [2, 1, 3]);
  assert.deepEqual(moveStep([1, 2], 0, -1), [1, 2]);
});

const ver = (x: Record<string, unknown>): any => ({ submission: "v1", content: { text: "先核对签证", basis_type: "law" }, scope: {}, by: "u2", at: "", status: "pending", decided_by: null, decided_note: null, ...x });
const lib = (x: Record<string, unknown> = {}): any => ({ matter_id: "k", name: "商事组", scope: "team", can_approve: true, me: "u1", entries: [], members: [{ user_id: "u1", name: "王律师", can_approve: true }, { user_id: "u2", name: "赵律师", can_approve: false }], ...x });

test("知识库：自己交的不列进“等你批准”，只有自己能批时说清楚；退回与过期的列在“我交的”", () => {
  const e1 = { entry_id: "e1", type: "point", current: null, must: false, retired: false, versions: [ver({})] };
  const e2 = { entry_id: "e2", type: "point", current: null, must: false, retired: false, versions: [ver({ submission: "v2", by: "u1", status: "rejected", decided_note: "太笼统" })] };
  const l = lib({ entries: [e1, { ...e1, entry_id: "e3", versions: [ver({ submission: "v3", by: "u1" })] }, e2] });
  assert.deepEqual(waitingForMe(l).map((x) => x.entry.entry_id), ["e1"]);
  assert.deepEqual(waitingForMe({ ...l, can_approve: false }), []);
  assert.deepEqual(mySubmissions(l).map((x) => x.entry.entry_id), ["e3", "e2"]);
  assert.match(approverGap(l)!, /另一位批准人/);
  assert.equal(approverGap(lib({ me: "u2" })), null);
  assert.equal(whoSees(l), "你、赵律师能看见");
  assert.equal(whoSees(lib({ members: [{ user_id: "u1", name: "王律师" }] })), "现在只有你自己能看见");
});

test("知识库：个人判断、某地做法不能设必须、不能进本所；改了一版时标出新写与去掉的", () => {
  assert.equal(canMust(ver({ content: { basis_type: "judgment" } }), "point"), false);
  assert.equal(canMust(ver({}), "point"), true);
  assert.match(firmBlocked(point(), "firm")!, /不能进本所库/);
  assert.equal(firmBlocked(point(), "team"), null);
  const rows = methodRows({ steps: [{ text: "甲", from: "" }, { text: "乙", from: "" }] }, { steps: [{ text: "甲", from: "" }, { text: "丙", from: "" }] });
  assert.deepEqual(rows.map((r) => [r.text, r.mark]), [["甲", "same"], ["丙", "new"], ["乙", "gone"]]);
  const old = ver({ submission: "v1", status: "approved" });
  const cur = ver({ submission: "v2", status: "approved" });
  const e: any = { current: cur, versions: [old, cur] };
  assert.deepEqual([versionState(e, old).text, versionState(e, cur).text], ["以前用过", "正在用"]);
});

test("地址：方法的来源、某一条、某个知识库各有地址；侧栏只有“方法”一个入口", () => {
  const app = src("App.tsx");
  for (const x of ['case "learned":', 'case "library":', "source: a", "<LearnedPage", "<LibraryPage"]) assert.ok(app.includes(x), x);
  assert.match(src("components/Sidebar.tsx"), /key: "methods", label: "方法",/);
});

const FILES = ["pages/Learned.tsx", "pages/Library.tsx", "components/LearnedEditors.tsx", "components/LearnedForRun.tsx", "components/LearnedUsed.tsx", "components/MethodShelf.tsx", "components/RunKeep.tsx", "components/LearnedFromMatter.tsx", "components/PaceLine.tsx", "components/KnowledgeTabs.tsx", "lib/learned-page.ts"];
test("文案：不出现工程词，不许诺“保证”“不漏”，没有占位", () => {
  for (const f of FILES) {
    const text = src(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const zh = [...text.matchAll(/[^\n]*[一-鿿][^\n]*/g)].map((m) => m[0]).join("\n");
    assert.doesNotMatch(zh, /保证(?!人)|不漏|即将推出|V55|D-\d{3}|对象|状态机/, f);
    for (const s of zh.match(/["`>][^"`<>]*[一-鿿][^"`<>]*["`<]/g) ?? []) assert.doesNotMatch(s.replace(/\$\{[^}]*\}/g, ""), /\b(run|token|hash|diff|patch|id)\b/i, `${f}: ${s}`);
  }
});

test("边界：写法不能交到知识库；退回必须写原因；删掉能撤销；成果页、任务页的组件不自己改数据", () => {
  assert.match(src("pages/Learned.tsx"), /撤销/);
  assert.match(src("pages/Library.tsx"), /disabled=\{busy \|\| !note\.trim\(\)\}/);
  assert.match(src("pages/Library.tsx"), /x\.kind !== "style"/);
  assert.doesNotMatch(src("components/LearnedUsed.tsx"), /setStatus|saveP/);
});

test("走查修正钉住：只有本案指示时不说“用不了”；从头写的方法不按诉讼提示；知识库加人说“可提交”；知识库的方法不写成“你的”", () => {
  const src = (f: string): string => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  assert.match(src("components/LearnedForRun.tsx"), /r\.blocked\.length > 0 \? "有写法或要点这次用不了" : ""/);
  assert.match(src("components/ScenarioStart.tsx"), /const free = !!method && card\.id\.startsWith\("my-"\)/);
  assert.match(src("components/ScenarioStart.tsx"), /matter && !free && lineMismatchText/);
  assert.match(src("pages/Library.tsx"), /foot="加进来的人先是“可提交”/);
  assert.match(src("components/LearnedUsed.tsx"), /v\.method\.own \? "你的" : "知识库里的"/);
});

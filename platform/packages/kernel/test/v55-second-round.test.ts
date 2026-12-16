/** V55 第二轮真实复验暴露的问题：复核看得到律师的决定、与决定冲突的意见不自动改、段号不露给律师、只算余额的台账有提醒。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AGAINST_LAWYER, fixPrompt, followUpMessages, parseFindings, reviewMessages } from "../src/services/independent-review.ts";
import { downgradeMarked } from "../src/services/review-vs-outline.ts";
import { plainBlockRefs } from "../src/services/edit-run.ts";

const base = { kind: "pleading" as const, stance: "被告", jurisdiction: "中国大陆", asOf: "2026-11-04", goal: "写答辩书", materials: [], docs: [{ filename: "答辩书.docx", text: "正文" }] };
const userOf = (m: { role: string; content: string }[]) => m.find((x) => x.role === "user")!.content;

test("复核提示带律师的决定；没有决定时不出现这一段", () => {
  const withD = userOf(reviewMessages({ ...base, decided: "对方主张与回应方式：\n1. 未通知工会 —— 律师的决定：不知道，待核实" }));
  assert.match(withD, /【律师已经定下的】[\s\S]*未通知工会/);
  assert.match(withD, /【先对照律师的决定】/);
  assert.ok(!userOf(reviewMessages(base)).includes("【律师已经定下的】"));
});

test("标明与律师的决定冲突的“必须改”降为建议；同一批其余意见不受影响", () => {
  const f = parseFindings(`【1】第四部分｜${AGAINST_LAWYER}公司自己没通知工会，却写不清楚｜人事说明｜请律师重定｜必须改\n【2】第二部分｜日期写错｜合同第 3 条｜改为 8 月 14 日｜必须改`);
  const d = downgradeMarked(f);
  assert.deepEqual(d.map((x) => [x.no, x.must, x.level]), [[1, false, "should"], [2, true, "must"]]);
  assert.match(d[0]!.fix, /律师认可的/);
});

test("修改轮：有律师的决定时写明优先于复核意见并附上决定；没有时不写", () => {
  const f = parseFindings("【1】位置｜问题｜依据｜改法｜必须改");
  const p = fixPrompt("pleading", f, "", undefined, [], [], [], 0, "1. 主打旷工 —— 已确认");
  assert.match(p, /优先于复核意见/);
  assert.match(p, /主打旷工 —— 已确认/);
  assert.ok(!fixPrompt("pleading", f, "").includes("优先于复核意见"));
  assert.match(p, /其他说法一起读一遍/);
});

test("回看：只剩证据编号残留的判已落实；律师已定为由不改的判理由成立", () => {
  const sys = followUpMessages({ findings: [], handling: "", docs: [], hints: [] }).find((m) => m.role === "system")!.content;
  assert.match(sys, /实质已经消除/);
  assert.match(sys, /律师已定的内容/);
});

test("修改理由里的段号换成那一段的开头；编号、型号里的 P 不动", () => {
  const b = [{ text: "原告：甲公司" }, { text: "" }, { text: "关于违约金，被告没有举证证明约定过高。" }];
  assert.equal(plainBlockRefs("不重复P3、P2的论证", b), "不重复“关于违约金，被告没有……”一段、另一段的论证");
  assert.equal(plainBlockRefs("见 [P1]", b), "见 “原告：甲公司”一段");
  assert.equal(plainBlockRefs("型号 XP300、P3A 不变", b), "型号 XP300、P3A 不变");
});

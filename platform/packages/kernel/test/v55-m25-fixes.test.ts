/** V55 第八轮真实复验（m25 劳动仲裁答辩书，19/24）的几处修正：各月合计之和算有出处、请求逐项编号、小标题里的另一种称谓。 */
import test from "node:test";
import assert from "node:assert/strict";
import { checkAmounts, type AmountDoc } from "../src/services/amount-check.ts";
import { dropRepeatedTitle, numberRequests } from "../src/services/deliverable-check.ts";
import { checkMixedNames } from "../src/services/cross-exam-check.ts";

const months = [32448.28, 34913.79, 32137.93, 34379.31];
const table = ["【工资明细】", "[行1]\t月份\t基本工资\t应发合计", ...months.map((m, i) => `[行${i + 2}]\t2025-0${i + 5}\t18000\t${m}`)].join("\n");
const total = months.reduce((a, b) => a + b, 0);
const doc = (text: string): AmountDoc[] => [
  { filename: "答辩书.docx", kind: "docx", paragraphs: [{ where: "正文 第 1 段", text }], rows: [] },
  { filename: "计算表.xlsx", kind: "xlsx", paragraphs: [], rows: [] },
];
const orphans = (text: string) => checkAmounts({ docs: doc(text), sources: [table] }).issues.filter((i) => i.kind === "orphan_amount");

test("材料工资表里连续几个月应发合计之和算有出处，不再报成“找不到出处”；凑不出来的数照报", () => {
  const f = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  assert.deepEqual(orphans(`申请人把四个月应发合计${f(total)}元除以三。`), []);
  assert.equal(orphans(`申请人把四个月应发合计${f(total + 1.37)}元除以三。`).length, 1);
});

test("答辩请求没有序号的由系统逐项编号；引导句不编，回应标记留在最前；已有序号或只有一项的不动", () => {
  const s = numberRequests([
    { heading: "一、答辩请求", paragraphs: ["请求贵委裁决：", "依法驳回第一项请求。", "〖回应 3〗认可七天未休年休假工资，其余驳回。"] },
    { heading: "二、答辩意见", paragraphs: ["第一段。", "第二段。"] },
  ]);
  assert.deepEqual(s[0]!.paragraphs, ["请求贵委裁决：", "1. 依法驳回第一项请求。", "〖回应 3〗2. 认可七天未休年休假工资，其余驳回。"]);
  assert.deepEqual(s[1]!.paragraphs, ["第一段。", "第二段。"]);
  for (const ps of [["1. 支付货款。", "2. 支付违约金。"], ["一、支付货款。", "二、支付违约金。"], ["驳回全部诉讼请求。"]]) {
    const given = [{ heading: "诉讼请求", paragraphs: ps }];
    assert.equal(numberRequests(given), given);
  }
});

test("正文通篇“被答辩人”、几级小标题写“申请人”：报一条，位置写明是小标题", () => {
  const body = (h: string, n: number) => Array.from({ length: n }, (_, i) => ({ where: `${h} 第 ${i + 1} 段`, text: "被答辩人主张的工资基数与劳动合同约定不符，依法不应支持。" }));
  const d = (h1: string, h2: string): AmountDoc[] => [{ filename: "劳动仲裁答辩书.docx", kind: "docx", paragraphs: [...body(h1, 3), ...body(h2, 3)], rows: [] }];
  const hit = checkMixedNames(d("2. 申请人在请假未获审批后连续三日不到岗", "3. 申请人未经书面同意将源代码上传至个人网盘"));
  assert.equal(hit.length, 1);
  assert.match(hit[0]!.where, /小标题/);
  assert.equal(checkMixedNames(d("2. 被答辩人在请假未获审批后连续三日不到岗", "3. 被答辩人未经书面同意将源代码上传至个人网盘")).length, 0);
});

test("正文开头又写了一遍标题的去掉；第一段不是标题的、标题只是其中一部分的不动", () => {
  const cut = (title: string, heading: string, ...paragraphs: string[]) => dropRepeatedTitle(title, [{ heading, paragraphs }, { heading: "一、", paragraphs: [title] }]);
  assert.deepEqual(cut("劳动仲裁答辩书（草稿）", "", "劳动仲裁答辩书", "案号：甲")[0], { heading: "", paragraphs: ["案号：甲"] });
  assert.deepEqual(cut("劳动仲裁答辩书", "劳动仲裁答辩书", "案号：甲")[0], { heading: "", paragraphs: ["案号：甲"] });
  assert.deepEqual(cut("劳动仲裁答辩书", "", "关于劳动仲裁答辩书的说明")[0], { heading: "", paragraphs: ["关于劳动仲裁答辩书的说明"] });
  assert.deepEqual(cut("劳动仲裁答辩书", "", "案号：甲")[1]!.paragraphs, ["劳动仲裁答辩书"], "后面的节不动");
});

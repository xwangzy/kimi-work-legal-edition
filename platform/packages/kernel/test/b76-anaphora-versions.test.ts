/**
 * 第 76 批第四轮重跑 m25-L-2（评分 18 分）：答辩书“《员工手册（2023版）》前言虽载明原2021版同时废止，但该版仅经总经理办公会审议……，
 * 答辩人不以该版作为本案解除的直接制度依据”——“该版”承的是句首的 2023 版。核对把它落成最近提到的 2021 版，
 * 与证据目录第 3 行“为答辩人明确2021版制度依据提供对照”报成“另一份成果却写它不作为依据”，修改后系统核对据此把任务判为部分完成，
 * 给律师的答复顶部挂了错误警示。同一句里先提到同一文件两个版本时，“该版”不落成任何一版。材料为本轮成果原句。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AmountDoc } from "../src/services/amount-check.ts";
import { checkCrossDeliverables, explainRoles } from "../src/services/cross-deliverable-check.ts";

const P2 = "2. 《员工手册（2021版）》第5.3条第（5）项规定，“连续旷工3日以上（含）或一年内累计旷工5日以上的”属于严重违反规章制度。本案符合其中“连续旷工3日以上（含）”这一独立条件。该版手册经职工大会讨论、与工会协商后发布，申请人于2021年入职时签收，并在2024年续订劳动合同第6.1条再次确认已阅知。该次书面确认发生在2023版发布之后，是答辩人主张2021版在本案解除时仍约束双方的重要依据。依照《中华人民共和国劳动合同法》第四条及《最高人民法院关于审理劳动争议案件适用法律问题的解释（一）》第五十条，该版手册可以作为确定双方权利义务的依据。（见证据1、证据2）";
const P3 = "3. 《员工手册（2023版）》前言虽载明原2021版同时废止，但该版仅经总经理办公会审议并通过企业微信群发布，答辩人不以该版作为本案解除的直接制度依据。该废止表述不当然否定2021版经民主程序制定、申请人签收及2024年书面确认所产生的约束力；上述程序与后续书面确认，是答辩人主张2021版在本案解除时仍可作为确定双方权利义务依据的基础。";
const COLS = ["证据编号", "证据名称", "证据来源", "页数", "原件或复印件", "证明目的", "对应请求或答辩项", "备注"];
const answer = (p3: string): AmountDoc => ({ filename: "劳动仲裁答辩书.docx", kind: "docx", paragraphs: [{ where: "（二）第 2 段", text: P2 }, { where: "（二）第 3 段", text: p3 }], rows: [] });
const catalog: AmountDoc = {
  filename: "证据目录-澜栖公司劳动争议答辩.xlsx",
  kind: "xlsx",
  paragraphs: [],
  rows: [
    { where: "证据目录 第 2 行", columns: COLS, cells: ["2", "《员工手册（2021版）》、民主程序材料及签收记录", "公司人事档案、职工大会及工会资料", "未载明", "复印件", "证明2021版手册经职工大会讨论、与工会协商并告知申请人；连续旷工3日以上（含）属于严重违纪。", "第一项", ""] },
    { where: "证据目录 第 3 行", columns: COLS, cells: ["3", "《员工手册（2023版）》摘录及与2021版对照材料", "公司人事档案", "未载明", "复印件", "证明两版手册在制定程序、公示方式及旷工条款上的差异，以及2023版前言所载废止2021版的表述，为答辩人明确2021版制度依据提供对照。", "第一项", ""] },
  ],
};
const neg2021 = (docs: AmountDoc[]) => explainRoles(docs).filter((r) => r.sign === "不作依据" && /2021/.test(r.object));

test("“2023版……虽载明原2021版同时废止，但该版……不以该版作为依据”：不把否定落到 2021 版，也不报跨文件冲突", () => {
  const docs = [answer(P3), catalog];
  assert.deepEqual(neg2021(docs), [], JSON.stringify(explainRoles(docs), null, 1));
  assert.deepEqual(checkCrossDeliverables(docs).filter((i) => /2021/.test(i.key)), []);
  // 依法条之后的“该版手册可以作为……依据”仍落成 2021 版的依据用法（句中先提到的法律不让指代变模糊）
  assert.ok(explainRoles(docs).some((r) => r.sign !== "不作依据" && /2021/.test(r.object) && r.sentence.includes("该版手册可以作为")), JSON.stringify(explainRoles(docs), null, 1));
});

test("对照：句里只提到 2021 版时，“不以该版作为依据”照旧落到 2021 版，跨文件冲突照旧报", () => {
  const p3 = "3. 原2021版虽经民主程序制定，但答辩人不以该版作为本案解除的直接制度依据。";
  const docs = [answer(p3), catalog];
  assert.equal(neg2021(docs).length, 1, JSON.stringify(explainRoles(docs), null, 1));
  assert.ok(checkCrossDeliverables(docs).some((i) => /2021/.test(i.key)));
});

/**
 * 第 76 批 L 回归（L-cr4 增资协议回稿 v2，评分 15 未通过）：材料文字视图只给接受修订后的可见文字（质量标记 comments_revisions_ignored），
 * 对方回稿的修订审查时一处也看不见——意见书写“未显示可逐处识别的修订痕迹”，对方删掉的 8.3 款 8% 回报、9.1 款乙方连带回购被默默接受；
 * 修订阶段又说“原件另有对方修订 6 处”，两段口径不一。“重点看对方改动”的委托做不了。
 * 修法：正文仍是接受修订后的文字（修订稿、风险卡的锚点照旧对得上），正文之后附“原件中的修订痕迹”逐处列出留痕的删除与插入。
 * 用真实材料 V14/T1《增资协议（目标公司回稿v2）》。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createDocx, existingRevisions, readZipEntries, trackedChanges } from "@zr-legal/docx-engine";
import { parseDocument } from "../src/services/parser.ts";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const T1 = new URL("../../../eval/materials/V14/T1/", import.meta.url);
const v2Name = readdirSync(T1).find((f) => f.includes("回稿v2"))!;
const V2 = readFileSync(new URL(v2Name, T1));

test("对方回稿的修订痕迹逐处列在正文之后：删掉的 8% 回报、乙方连带回购都看得见；处数与修订稿工具的统计一致", () => {
  const r = parseDocument(v2Name, DOCX_MIME, V2);
  const at = r.text.indexOf("【原件中的修订痕迹】");
  assert.ok(at > 0, "附了修订痕迹");
  const body = r.text.slice(0, at);
  const appendix = r.text.slice(at);
  assert.doesNotMatch(body, /加按年化8%单利计算的/, "正文仍是接受修订后的文字");
  assert.match(body, /丙方的回购责任以其届时持有的乙方股权价值为限/);
  assert.match(appendix, /本文件带有修订痕迹 6 处/);
  assert.equal(existingRevisions(V2).total, 6, "与 docx.revise 报的“原件里已有他人的修订痕迹”同一口径");
  assert.match(appendix, /“8\.3 优先清算权[^”]*……”这一段：删除“加按年化8%单利计算的”/);
  assert.match(appendix, /“9\.1 [^”]*……”这一段：删除“及乙方连带”/);
  assert.match(appendix, /新增一段（7\.4）：“乙方应在交割日起6个月内解除/);
  assert.match(appendix, /之后原有的一段（现整段删除）：删除“乙方为杭州澄岳电子有限公司提供的全部担保已解除/);
  assert.match(appendix, /锚点写正文现有的文字/);
  assert.ok(r.qualityFlags.includes("tracked_changes_listed"));
  assert.equal(r.qualityFlags.includes("comments_revisions_ignored"), false, "不再标“修订痕迹未读”");
  assert.ok(r.qualityFlags.includes("comments_ignored"));
  assert.equal(r.parserVersion, "v0.1.5-crude");
});

test("没有修订痕迹的文件不附这一节；trackedChanges 只读不改原件", () => {
  const plain = createDocx("租赁合同", [{ heading: "合同条款", paragraphs: ["第一条 租赁物为位于上海市的房屋。", "第二条 租期三年。"] }]);
  const r = parseDocument("租赁合同.docx", DOCX_MIME, plain);
  assert.doesNotMatch(r.text, /原件中的修订痕迹/);
  assert.equal(r.qualityFlags.includes("tracked_changes_listed"), false);
  const xml = readZipEntries(V2).get("word/document.xml")!.toString("utf8");
  const before = xml.length;
  assert.equal(trackedChanges(xml).length, 6);
  assert.equal(xml.length, before);
});

test("审合同方法写明带修订痕迹的合同要逐处表态、覆盖说明写处数", () => {
  const s = readFileSync(new URL("../../../content/skills/contract-review/SKILL.md", import.meta.url), "utf8");
  assert.match(s, /【原件中的修订痕迹】/);
  assert.match(s, /意见书不得写“未显示修订痕迹”/);
});

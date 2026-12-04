/**
 * 第 76 批 L 回归 L-cr1：原段落“注：上述参数为……”，锚点从“上述参数为”写起，新文字以“注：”开头，写成了“注：注：附件一……”；
 * 再删多出的“注：”被“同一处不再反复出版本”挡下，修订稿、清洁稿、对外版三份都留着它。写入时就不造出锚点两侧的重复。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sha256Hex } from "@zr-legal/domain";
import { applyRevisionsToDocx, createDocx, extractParagraphs, readZipEntries, sanitizeDocx, withoutBoundaryRepeat, writeZip } from "../src/index.ts";

const para = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
function withBody(body: string): Buffer {
  const files = readZipEntries(createDocx("合同", [{ heading: "占位", paragraphs: ["占位"] }]));
  files.set("word/document.xml", Buffer.from(files.get("word/document.xml")!.toString("utf8").replace(/<w:body>[\s\S]*?(<w:sectPr)/, `<w:body>${body}$1`)));
  return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
}
const revise = (docx: Buffer, anchor: string, newText: string) =>
  applyRevisionsToDocx(docx, { baselineHash: sha256Hex(docx), ops: [{ opId: "r", anchor: { originalText: anchor }, originalHash: sha256Hex(anchor), newText, author: "测试" }] }).docx;
const cleanTexts = (docx: Buffer) => extractParagraphs(sanitizeDocx(docx).docx).map((p) => p.text);

// 真实成果原文（L-cr1 第三轮，附件一注）
const ORIG = "注：上述参数为设备在标准测试条件下的指标，实际性能可能因甲方现场环境、包裹形态而有所差异，乙方不对实际运行效果作出保证。";
const ANCHOR = "上述参数为设备在标准测试条件下的指标，实际性能可能因甲方现场环境、包裹形态而有所差异，乙方不对实际运行效果作出保证。";
const PROPOSED = "注：附件一所列技术参数、功能及性能指标均为乙方对本系统的最低保证值，并作为30日试运行和最终验收的最低标准。";

test("锚点前是“注：”、新文字也以“注：”开头：清洁稿只有一个“注：”", () => {
  const out = revise(withBody(para(ORIG) + para("附件二 项目实施进度计划")), ANCHOR, PROPOSED);
  assert.deepEqual(cleanTexts(out), [PROPOSED, "附件二 项目实施进度计划"]);
});

test("锚点之后同理：新文字结尾与锚点后紧接的文字相同，不再写一遍", () => {
  const out = revise(withBody(para("乙方应在收到通知后48小时内响应并承担费用。")), "应在收到通知后48小时内响应并", "应在接到通知后2小时内远程响应并承担费用");
  assert.deepEqual(cleanTexts(out), ["乙方应在接到通知后2小时内远程响应并承担费用。"]);
});

test("纯函数：两侧都不重复、锚点本身就以那几个字开头、跨句号、只剩重复的几个字时，新文字原样写", () => {
  assert.equal(withoutBoundaryRepeat("注：", ANCHOR, PROPOSED, ""), PROPOSED.slice(2));
  assert.equal(withoutBoundaryRepeat("第九条 ", "所有权保留", "所有权与系统使用保障", ""), "所有权与系统使用保障");
  // 锚点自己就以“注：”开头（原件本来就是“注：注：”）：不替它判断
  assert.equal(withoutBoundaryRepeat("注：", "注：上述参数", "注：附件一", ""), "注：附件一");
  // 重复的几个字里有句号：不是同一处标签，不动
  assert.equal(withoutBoundaryRepeat("见下。注", "上述", "。注意事项", ""), "。注意事项");
  // 一个字的重复（“的的”）不判
  assert.equal(withoutBoundaryRepeat("甲方的", "义务", "的保证义务", ""), "的保证义务");
  // 新文字整句就是重复的几个字：不删成空
  assert.equal(withoutBoundaryRepeat("注：", "上述", "注：", ""), "注：");
});

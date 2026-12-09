/**
 * 第 79 批 D-403：律师追问时网页成果（诉讼全景）也列进“此前交出的文件”，提示与 Word / Excel 口径一并改。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { followUpEditLine } from "../src/executor/executor.ts";

test("追问清单里的网页：说明一并改、同名保存，不给成果编号与编辑工具", () => {
  const line = followUpEditLine([
    { filename: "案件进展汇报.docx", artifact_version_id: "av_1", kind: "docx" },
    { filename: "诉讼全景-丙公司开发.html", artifact_version_id: "av_2", kind: "html" },
  ]);
  assert.ok(line.includes("《案件进展汇报.docx》——用 docx.edit_draft，成果编号 av_1"), line);
  assert.match(line, /《诉讼全景-丙公司开发\.html》——网页：本次改动涉及其中的案件、金额、日期或状态时，一并改这份网页/);
  assert.ok(!line.includes("av_2"), line);
});

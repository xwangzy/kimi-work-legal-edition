/**
 * 第 79 批 D-406：材料表对有识别文字的材料给“重新识别”；结果说明用律师看得懂的话。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canReocr, reocrResultText } from "../src/lib/labels.ts";

test("只有扫描、图片识别、识别不清或没读出文字的材料给“重新识别”", () => {
  assert.equal(canReocr(["pdf_pipeline", "scanned_pages:3"]), true);
  assert.equal(canReocr(["image_ocr"]), true);
  assert.equal(canReocr(["ocr_low_quality_pages:2"]), true);
  assert.equal(canReocr(["ocr_unavailable"]), true);
  assert.equal(canReocr(["pdf_pipeline", "tables_as_rows"]), false);
  assert.equal(canReocr([]), false);
});

test("重新识别结果：有问题页时给出页数说明，没有时说未见；都说明不影响已完成的任务", () => {
  const bad = reocrResultText("丙公司开发营业执照.pdf", { quality_flags: ["scanned_pages:3", "ocr_low_quality_pages:1"], pages_with_issues: 1 });
  assert.match(bad, /^《丙公司开发营业执照\.pdf》已重新识别：.*1 页识别不清，请核对原件/);
  const ok = reocrResultText("a.pdf", { quality_flags: ["scanned_pages:3"], pages_with_issues: 0 });
  assert.match(ok, /已重新识别，未见识别不清的页。之后发起的任务用新识别的文字；已完成的任务不受影响。/);
});

test("材料表接上了按钮与接口", () => {
  const page = readFileSync(new URL("../src/pages/Matter.tsx", import.meta.url), "utf8");
  assert.match(page, /canReocr\(d\.quality_flags/);
  assert.match(page, /api\.reparseMaterial\(d\.document_version_id\)/);
  const api = readFileSync(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.match(api, /"materials\.reparse"/);
});

test("读取列短说明：只写识别相关的几项", async () => {
  const { ocrShortNote } = await import("../src/lib/labels.ts");
  assert.equal(ocrShortNote(["image_ocr", "scanned_pages:1"]), "扫描件 1 页，请核对原件");
  assert.equal(ocrShortNote(["pdf_pipeline", "scanned_pages:12", "ocr_low_quality_pages:2"]), "扫描件 12 页 · 2 页识别不清，请核对原件");
  assert.equal(ocrShortNote(["image_ocr"]), "图片识别，请核对原件");
  assert.equal(ocrShortNote(["tables_as_rows"]), "");
});

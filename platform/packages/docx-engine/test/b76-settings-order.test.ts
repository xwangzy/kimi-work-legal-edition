/**
 * 第 76 批 L 回归评分（L-cr6）：修订稿打开“修订”开关时，w:trackRevisions 被插成 w:settings 的第一个子元素，排在 w:zoom 之前，
 * 不合 ECMA-376 CT_Settings 的元素顺序。改为放在最后一个须排在它之前的元素（zoom、proofState、attachedTemplate……）之后。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sha256Hex } from "@zr-legal/domain";
import { applyRevisionsToDocx, createDocx, readZipEntries, withSettingsChild, writeZip } from "../src/index.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
// 照 Word 另存的 settings.xml 的常见形态
const WORD_SETTINGS =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${W}><w:zoom w:percent="100"/><w:bordersDoNotSurroundHeader/>` +
  `<w:proofState w:spelling="clean" w:grammar="clean"/><w:attachedTemplate r:id="rId1"/><w:defaultTabStop w:val="420"/>` +
  `<w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>` +
  `<w:rsids><w:rsidRoot w:val="00A1"/><w:rsid w:val="00A1"/></w:rsids><m:mathPr><m:mathFont m:val="Cambria Math"/></m:mathPr><w:themeFontLang w:val="en-US" w:eastAsia="zh-CN"/></w:settings>`;
const BEFORE = new Set(["zoom", "bordersDoNotSurroundHeader", "proofState", "attachedTemplate", "revisionView"]);
const childOrder = (xml: string) => {
  const body = xml.replace(/^[\s\S]*?<w:settings\b[^>]*>/, "").replace(/<\/w:settings>\s*$/, "");
  const out: string[] = [];
  let depth = 0;
  for (const m of body.matchAll(/<(\/?)([\w]+:[A-Za-z]+)\b[^>]*?(\/?)>/g)) {
    if (m[1]) { depth--; continue; }
    if (depth === 0) out.push(m[2]!);
    if (!m[3]) depth++;
  }
  return out;
};

test("插在最后一个须在它之前的元素之后：zoom、proofState、attachedTemplate 之后，defaultTabStop 之前", () => {
  const got = withSettingsChild(WORD_SETTINGS, "<w:trackRevisions/>", BEFORE);
  assert.deepEqual(childOrder(got), ["w:zoom", "w:bordersDoNotSurroundHeader", "w:proofState", "w:attachedTemplate", "w:trackRevisions", "w:defaultTabStop", "w:characterSpacingControl", "w:compat", "w:rsids", "m:mathPr", "w:themeFontLang"]);
});

test("一个须在它之前的元素都没有：放在最前面；带子元素的元素不当成顶层", () => {
  const s = `<w:settings ${W}><w:defaultTabStop w:val="420"/><w:compat><w:zoom w:percent="1"/></w:compat></w:settings>`;
  assert.deepEqual(childOrder(withSettingsChild(s, "<w:trackRevisions/>", BEFORE)), ["w:trackRevisions", "w:defaultTabStop", "w:compat"]);
  assert.equal(withSettingsChild("<x/>", "<w:trackRevisions/>", BEFORE), "<x/>");
});

test("写修订稿：设置部件里的修订开关排在 zoom、proofState 之后", () => {
  const files = readZipEntries(createDocx("合同", [{ heading: "第一条", paragraphs: ["甲方应于五日内付款。"] }]));
  files.set("word/settings.xml", Buffer.from(WORD_SETTINGS.replace(/<w:attachedTemplate[^>]*\/>/, "")));
  const docx = writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
  const anchor = "五日内";
  const out = applyRevisionsToDocx(docx, { baselineHash: sha256Hex(docx), ops: [{ opId: "r", anchor: { originalText: anchor }, originalHash: sha256Hex(anchor), newText: "十日内", author: "测试" }] }).docx;
  const order = childOrder(readZipEntries(out).get("word/settings.xml")!.toString("utf8"));
  assert.ok(order.indexOf("w:trackRevisions") > order.indexOf("w:proofState") && order.indexOf("w:trackRevisions") < order.indexOf("w:defaultTabStop"), order.join(","));
});

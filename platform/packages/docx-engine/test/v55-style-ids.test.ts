import { test } from "node:test";
import assert from "node:assert/strict";
import { createDocx, projectDocx, readZipEntries, restoreStyleIds, writeZip } from "../src/index.ts";

const doc = () => createDocx("民事答辩状", [{ heading: "一、答辩请求", paragraphs: ["请求驳回原告的诉讼请求。"] }, { heading: "二、事实与理由", paragraphs: ["设备已验收合格。"] }], { mark: false });
const kinds = (b: Buffer) => projectDocx(b).blocks.map((x) => x.kind);

/** 照中文版 Word 存盘后的样子改样式编号与名字。 */
function asWord(b: Buffer, map: Record<string, [string, string, boolean]>): Buffer {
  const files = readZipEntries(b);
  for (const name of ["word/document.xml", "word/styles.xml"]) {
    let x = files.get(name)!.toString("utf8");
    for (const [id, [to, label, custom]] of Object.entries(map)) {
      x = x.replaceAll(`w:val="${id}"`, `w:val="${to}"`).replace(new RegExp(`<w:style w:type="paragraph"(?: w:customStyle="1")? w:styleId="${id}"><w:name w:val="[^"]*"/>`), `<w:style w:type="paragraph"${custom ? ` w:customStyle="1"` : ""} w:styleId="${to}"><w:name w:val="${label}"/>`);
    }
    files.set(name, Buffer.from(x, "utf8"));
  }
  return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
}

test("用内置名字的样式不标“自定义”，自己的照旧标", () => {
  const x = readZipEntries(doc()).get("word/styles.xml")!.toString("utf8");
  assert.doesNotMatch(x, /customStyle="1" w:styleId="Kwl(?:Title|Heading\d|List)"/);
  assert.match(x, /customStyle="1" w:styleId="KwlBody"/);
});

test("Word 改了编号、连名字也改成“标题1”“标题 11”的，按原文件还原；标题不再当正文", () => {
  const b = doc();
  const renamed = asWord(b, { KwlTitle: ["1", "标题1", true], KwlHeading1: ["11", "标题 11", true] });
  assert.notDeepEqual(kinds(renamed), kinds(b), "不还原就认错");
  const back = restoreStyleIds(renamed, b);
  assert.deepEqual(kinds(back), kinds(b));
  assert.match(readZipEntries(back).get("word/document.xml")!.toString("utf8"), /w:pStyle w:val="KwlTitle"/);
  const only = restoreStyleIds(asWord(b, { KwlTitle: ["a3", "Title", false], KwlHeading1: ["1", "heading 1", false] }), b);
  assert.deepEqual(kinds(only), kinds(b));
  assert.match(readZipEntries(only).get("word/document.xml")!.toString("utf8"), /w:pStyle w:val="KwlHeading1"/);
});

test("没有变、或对不上的不动", () => {
  const b = doc();
  assert.equal(restoreStyleIds(b, b), b);
  const other = createDocx("别的文书", [{ heading: "一", paragraphs: ["正文"] }], { mark: false });
  const strange = asWord(other, { KwlTitle: ["x1", "委托人自己的样式", true] });
  assert.match(readZipEntries(restoreStyleIds(strange, b)).get("word/document.xml")!.toString("utf8"), /w:pStyle w:val="x1"/);
});

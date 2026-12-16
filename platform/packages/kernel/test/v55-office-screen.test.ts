/** V55 工作包 T：通用办公附件的本机核对要覆盖随原件一起发出的所有文字，不止正文。公司名与人名全部虚构。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDocx } from "@zr-legal/docx-engine";
import { DomainError } from "@zr-legal/domain";
import { readZipEntries, writeZip } from "../../docx-engine/src/zip.ts";
import { deriveOrgAliases, findIdentifiers } from "@zr-legal/tokenizer";
import { KernelDb } from "../src/db.ts";
import { OfficeJobs, ooxmlSideText } from "../src/services/office-jobs.ts";

const NAME = "北珩智能装备集团有限公司";
const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
const withPart = (name: string, xml: string): Buffer => {
  const e = readZipEntries(createDocx("工作总结", [{ heading: "一、概况", paragraphs: ["本季度工作按计划推进。"] }]));
  e.set(name, Buffer.from(xml));
  return writeZip([...e].map(([n, data]) => ({ name: n, data })));
};

test("页眉、批注、脚注、文件属性、图表、工作表名、单元格批注、文件名里的当事人都拦；干净的文件不拦", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-v55-office-"));
  const db = new KernelDb(join(dir, "l.db"));
  db.migrate();
  const jobs = new OfficeJobs({ db, gate: { call: async () => ({ status: 500, json: {} }) }, parties: (t) => (t.includes(NAME) ? [{ matter_id: "m", title: "虚构事项" }] : []), pollMs: 3_600_000 });
  const stage = async (bytes: Buffer, filename: string): Promise<string> => {
    const path = join(dir, "f");
    writeFileSync(path, bytes);
    return jobs.stage({ path, filename }, "t", "u").then(() => "ok", (e: DomainError) => e.code);
  };
  const p = (t: string): string => `<w:p><w:r><w:t>${t.slice(0, 3)}</w:t></w:r><w:r><w:t>${t.slice(3)}</w:t></w:r></w:p>`;
  for (const [part, xml] of [
    ["word/header9.xml", `<w:hdr ${W}>${p(NAME)}</w:hdr>`],
    ["word/comments.xml", `<w:comments ${W}><w:comment w:id="0">${p(NAME)}</w:comment></w:comments>`],
    ["word/footnotes.xml", `<w:footnotes ${W}><w:footnote w:id="2">${p(NAME)}</w:footnote></w:footnotes>`],
    ["docProps/custom9.xml", `<p><dc:title>${NAME}总结</dc:title></p>`],
    ["xl/workbook.xml", `<workbook><sheets><sheet name="${NAME}" sheetId="1"/></sheets></workbook>`],
    ["xl/comments1.xml", `<comments><comment ref="A1"><text><r><t>${NAME}</t></r></text></comment></comments>`],
    ["ppt/charts/chart1.xml", `<c:chart><a:p><a:r><a:t>${NAME}</a:t></a:r></a:p></c:chart>`],
  ] as const) {
    const buf = withPart(part, xml);
    assert.ok(ooxmlSideText(buf).includes(NAME), part);
    assert.equal(await stage(buf, "总结.docx"), "office_blocked", part);
  }
  const clean = createDocx("工作总结", [{ heading: "一、概况", paragraphs: ["本季度工作按计划推进。"] }]);
  assert.equal(await stage(clean, "总结.docx"), "ok");
  assert.equal(await stage(clean, `${NAME}总结.docx`), "office_blocked", "文件名也发出去");
  jobs.stop();
  db.close();
});

test("字号派生：集团有限公司、新材料、医疗器械、地级市开头；分段写的身份证号认得出", () => {
  assert.ok(deriveOrgAliases("北珩智能装备集团有限公司").includes("北珩"));
  assert.ok(deriveOrgAliases("沄澈新材料股份有限公司").includes("沄澈"));
  assert.ok(deriveOrgAliases("屿安医疗器械有限公司").includes("屿安"));
  assert.ok(deriveOrgAliases("温州璟栎贸易有限公司").includes("璟栎"));
  assert.deepEqual(findIdentifiers("证件 110101 19900307 1234 备注", [], {}).map((h) => h.category), ["id_number"]);
  assert.equal(findIdentifiers("编号 110101 12345678 1234", [], {}).filter((h) => h.category === "id_number").length, 0);
});

test("嵌在里面的 Office 文件一并核对；本机读不了的嵌入对象整份不收；图片数出来由人看", async () => {
  const part = (files: [string, Buffer][]): Buffer => {
    const e = readZipEntries(createDocx("工作总结", [{ heading: "一、概况", paragraphs: ["本季度工作按计划推进。"] }]));
    for (const [n, d] of files) e.set(n, d);
    return writeZip([...e].map(([name, data]) => ({ name, data })));
  };
  const dir = mkdtempSync(join(tmpdir(), "kwl-v55-office-"));
  const db = new KernelDb(join(dir, "l.db"));
  db.migrate();
  const jobs = new OfficeJobs({ db, gate: { call: async () => ({ status: 500, json: {} }) }, parties: (t) => (t.includes(NAME) ? [{ matter_id: "m", title: "虚构事项" }] : []), pollMs: 3_600_000 });
  const stage = async (bytes: Buffer): Promise<any> => {
    writeFileSync(join(dir, "f"), bytes);
    return jobs.stage({ path: join(dir, "f"), filename: "总结.docx" }, "t", "u").then((r) => r.unchecked, (e: DomainError) => `${e.code}:${(e.detail as any)?.reason ?? ""}`);
  };
  const inner = (t: string): Buffer => createDocx("附表", [{ heading: "一", paragraphs: [t] }]);
  assert.match(await stage(part([["word/embeddings/附表.docx", inner(`客户：${NAME}`)]])), /^office_blocked/);
  assert.match(await stage(part([["word/embeddings/附表.docx", part([["word/embeddings/再一层.docx", inner(NAME)]])]])), /^office_blocked/);
  assert.equal(await stage(part([["word/embeddings/oleObject1.bin", Buffer.from(NAME)]])), "office_attachment:embedded");
  assert.equal(await stage(part([["word/afchunk1.html", Buffer.from(NAME)]])), "office_attachment:embedded");
  assert.deepEqual(await stage(part([["word/embeddings/附表.docx", inner("数字汇总")], ["word/media/image1.png", Buffer.from("x")], ["docProps/thumbnail.jpeg", Buffer.from("x")], ["word/printerSettings/printerSettings1.bin", Buffer.from("x")]])), { images: 2, pages: 0 });
  jobs.stop();
  db.close();
});

/**
 * 第 76 批第四轮重跑 L-cr4 独立评分：《修改对照表》“条款”栏对第三级项目只写“（一）”“（二）”，不带 3.1、9.1 等上级条号，
 * 律师对着表找不到改的是哪一条。项目号（“（一）”“(1)”“①”“a)”）前面加最近的上级条款号；条款号本身照旧。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createStyledDocx, extractParagraphs, readZipEntries, writeZip } from "@zr-legal/docx-engine";
import { importBytes, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { mintTaskToken } from "../src/identity.ts";
import { qualifiedLabels } from "../src/services/structured-patch.ts";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
let tk: TestKernel;
before(async () => {
  tk = await makeKernel({}, "b76-cmp-subitem");
});
after(async () => {
  await tk.kernel.close();
});

test("项目号前面加最近的上级条款号；条款号、没有编号的段落照旧", () => {
  const paras = ["增资协议", "交割", "交割条件", "甲方完成尽职调查。", "目标公司取得批准。", "交割日", "违约责任", "（一）手打的项目号不是自动编号"];
  const labels = [null, "第三条", "3.1", "（一）", "（二）", "3.2", "第九条", null];
  assert.deepEqual(qualifiedLabels(paras, labels), [null, "第三条", "3.1", "3.1（一）", "3.1（二）", "3.2", "第九条", null]);
  // 上级只有“第X条”的，接在“第X条”后面；条号带句点的去掉句点
  assert.deepEqual(qualifiedLabels(["a", "b", "c"], ["第五条", "(1)", "①"]), ["第五条", "第五条(1)", "第五条①"]);
  assert.deepEqual(qualifiedLabels(["a", "b"], ["4.", "（一）"]), ["4.", "4（一）"]);
  // 找不到上级的照旧
  assert.deepEqual(qualifiedLabels(["a"], ["（一）"]), ["（一）"]);
});

function threeLevels(): Buffer {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const num = (ilvl: number) => `<w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="1"/></w:numPr></w:pPr>`;
  const para = (t: string, pPr = "") => `<w:p>${pPr}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
  const body = [
    para("增资协议"),
    para("交割", num(0)),
    para("交割先决条件如下：", num(1)),
    para("甲方已完成对目标公司的尽职调查。", num(2)),
    para("目标公司已取得股东会批准。", num(2)),
    para("交割日为先决条件全部满足后第五个工作日。", num(1)),
  ].join("");
  const files = readZipEntries(createStyledDocx([{ kind: "p", runs: [{ text: "占位" }] }], undefined, null, { mark: false }));
  files.set("word/document.xml", Buffer.from(files.get("word/document.xml")!.toString("utf8").replace(/<w:body>[\s\S]*?(<w:sectPr)/, `<w:body>${body}$1`)));
  files.set(
    "word/numbering.xml",
    Buffer.from(
      `<w:numbering ${W}><w:abstractNum w:abstractNumId="0">` +
        `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="第%1条"/></w:lvl>` +
        `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:isLgl/><w:lvlText w:val="%1.%2"/></w:lvl>` +
        `<w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="（%3）"/></w:lvl>` +
        `</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    ),
  );
  return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
}

test("修改对照表“条款”栏：第三级项目写“1.1（二）”，不只写“（二）”", { timeout: 120_000 }, async () => {
  const { Agent, fetch } = await import("undici");
  const { matter } = await tk.inv("matters.create", { title: "对照表项目号", stance: "委托方", consent_status: "agreed", key_dates: { analysis_as_of: "2026-11-09" } });
  const doc = await importBytes(tk.inv, matter.matter_id, "增资协议（回稿）.docx", threeLevels(), DOCX_MIME);
  const live = liveTaskIdentity(tk, matter.matter_id, "b76_cmp_sub");
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: tk.kernel.pipePath } });
  try {
    const r = (await fetch("http://tools.kwl/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "docx.revise", arguments: { document_version_id: doc.document_version_id, patches: [
        { anchor: "已取得股东会批准", proposed_text: "已取得股东会及董事会批准", comment: "补董事会批准" },
        { anchor: "第五个工作日", proposed_text: "第三个工作日", comment: "缩短交割期" },
      ] } } }),
      dispatcher: agent,
    }).then((x) => x.json())) as any;
    const done = r.result.structuredContent;
    assert.equal(done.status, "applied", JSON.stringify(r).slice(0, 400));
    const art = tk.kernel.db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE artifact_version_id = ?`, [done.comparison.artifact_version_id])!;
    const t = extractParagraphs(tk.kernel.blobs.read(art.storage_uri)).map((x) => x.text);
    assert.ok(t.includes("1.1（二）"), t.join(" / "));
    assert.ok(!t.includes("（二）"), "不再只写项目号");
    assert.ok(t.includes("1.2"), "条款号照旧");
  } finally {
    await agent.close();
  }
});

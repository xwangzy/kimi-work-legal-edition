/**
 * 第 76 批第五轮 L-cr4（评分 18 分，未过）：回稿 v2 里对方留痕删除了第 4.1 款第（三）项。《修改对照表》的编号顺延按“原件未接受修订、
 * 修订稿接受修订后”两种口径比，把对方删除造成的（四）→（三）、（五）→（四）、（六）→（五）写成本次修订造成的，说明行还写“见第三部分”
 * （只有两部分）。复核判必须改，助手改不了系统生成的表，回看判未落实，任务部分完成。
 * 修法：对照表的条款号与编号顺延都按接受原有修订后的口径（与材料文字视图、清洁稿、意见书一致）；说明行写顺延实际所在的部分。
 * 用真实材料 V14/T1《增资协议（目标公司回稿v2）》（评测材料只在 monorepo）。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createStyledDocx, extractParagraphs, readZipEntries, writeZip } from "@zr-legal/docx-engine";
import { importBytes, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { mintTaskToken } from "../src/identity.ts";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const T1 = new URL("../../../eval/materials/V14/T1/", import.meta.url);
const v2Name = readdirSync(T1).find((f) => f.includes("回稿v2"))!;

let tk: TestKernel;
before(async () => {
  tk = await makeKernel({}, "b76-cmp-tracked");
});
after(async () => {
  await tk.kernel.close();
});

async function revise(title: string, filename: string, bytes: Buffer, patches: unknown[]): Promise<string[]> {
  const { Agent, fetch } = await import("undici");
  const { matter } = await tk.inv("matters.create", { title, stance: "投资方", consent_status: "agreed", key_dates: { analysis_as_of: "2026-11-09" } });
  const doc = await importBytes(tk.inv, matter.matter_id, filename, bytes, DOCX_MIME);
  const live = liveTaskIdentity(tk, matter.matter_id, `b76_cmp_${title.length}`);
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: tk.kernel.pipePath } });
  try {
    const r = (await fetch("http://tools.kwl/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "docx.revise", arguments: { document_version_id: doc.document_version_id, patches } } }),
      dispatcher: agent,
    }).then((x) => x.json())) as any;
    const done = r.result.structuredContent;
    assert.equal(done.status, "applied", JSON.stringify(r).slice(0, 600));
    const art = tk.kernel.db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE artifact_version_id = ?`, [done.comparison.artifact_version_id])!;
    return extractParagraphs(tk.kernel.blobs.read(art.storage_uri)).map((x) => x.text);
  } finally {
    await agent.close();
  }
}

test("回稿里对方留痕删除的条款：不算本次修订造成的编号顺延；条款号按接受修订后的口径（宁波甬策一项是（四））", { timeout: 120_000 }, async () => {
  const t = await revise("对方留痕删除", v2Name, readFileSync(new URL(v2Name, T1)), [
    { anchor: "营业收入减少30%以上", proposed_text: "营业收入减少20%以上", comment: "降低重大不利变化门槛" },
    { anchor: "宁波甬策汽车部件有限公司已书面同意本次增资", proposed_text: "宁波甬策汽车部件有限公司已出具书面确认函同意本次增资", comment: "客户同意以书面确认函为准" },
  ]);
  assert.ok(!t.some((x) => /条款编号顺延/.test(x)), `不再列对方删除造成的顺延：${t.join(" / ")}`);
  assert.ok(!t.some((x) => /自动编号顺延，见第/.test(x)), "说明行不提顺延");
  const at = t.findIndex((x) => x.startsWith("宁波甬策汽车部件有限公司已书面同意本次增资"));
  assert.ok(at > 0, t.join(" / "));
  assert.match(t[at - 1]!, /（四）$/, `条款栏是（四），不是未接受修订时的（五）：${t[at - 1]}`);
});

function numbered(): Buffer {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const num = (ilvl: number) => `<w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="1"/></w:numPr></w:pPr>`;
  const para = (t: string, pPr = "") => `<w:p>${pPr}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
  const body = [
    para("仓储服务合同"),
    para("服务内容", num(0)),
    para("乙方提供仓储服务。", num(1)),
    para("乙方可将货物调拨至其他仓库。", num(1)),
    para("乙方应每月盘点。", num(1)),
    para("保证金", num(0)),
    para("甲方支付履约保证金人民币500,000元。", num(1)),
  ].join("");
  const files = readZipEntries(createStyledDocx([{ kind: "p", runs: [{ text: "占位" }] }], undefined, null, { mark: false }));
  files.set("word/document.xml", Buffer.from(files.get("word/document.xml")!.toString("utf8").replace(/<w:body>[\s\S]*?(<w:sectPr)/, `<w:body>${body}$1`)));
  files.set(
    "word/numbering.xml",
    Buffer.from(
      `<w:numbering ${W}><w:abstractNum w:abstractNumId="0">` +
        `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="第%1条"/></w:lvl>` +
        `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:isLgl/><w:lvlText w:val="%1.%2"/></w:lvl>` +
        `</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    ),
  );
  return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
}

test("本次修订删掉一款引起的顺延照旧列出；只有两部分时说明行写“见第二部分”", { timeout: 120_000 }, async () => {
  const t = await revise("本次删款", "仓储服务合同.docx", numbered(), [{ anchor: "乙方可将货物调拨至其他仓库。", proposed_text: "", comment: "删去调拨权" }]);
  assert.ok(t.includes("二、条款编号顺延（原件 → 修订后）"), t.join(" / "));
  assert.ok(t.some((x) => /1 处条款的自动编号顺延，见第二部分。$/.test(x)), t.join(" / "));
});

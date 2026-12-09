/**
 * 第 79 批 T2 真实复跑（D-397）：修改轮把“五、交易文件条款建议\n（一）交割先决条件\n1. ……”整节作为替换文字写进 R12 正文段，
 * 换行在 Word 里只是段内折行：标题排成正文、和 R12 粘成一段 3,294 字，独立复核报“章节粘连”、回看判未落实。
 * 正文段的替换第二行起出现“一、”“（一）”式标题的退回 heading_in_replace；段内普通折行、第一行就是“（一）”的段内改、
 * 用 insert_after 加一节标题（style heading1 / heading2）照常写入，标题排成标题样式。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { mintTaskToken } from "../src/identity.ts";
import { readZipText } from "@zr-legal/docx-engine";

let tk: TestKernel;
before(async () => {
  tk = await makeKernel({}, "b79-edit-section-firm");
});
after(async () => {
  await tk.kernel.close();
});

test("正文段替换里夹另起一节的标题：退回 heading_in_replace 不写入；段内折行与 insert_after 加节照常", { timeout: 120_000 }, async () => {
  const { Agent, fetch } = await import("undici");
  const { matter } = await tk.inv("matters.create", { title: "替换夹标题", stance: "投资方", consent_status: "agreed" });
  const live = liveTaskIdentity(tk, matter.matter_id, "b79_sec");
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: tk.kernel.pipePath } });
  let seq = 0;
  const call = async (name: string, args: unknown) => ((await fetch("http://tools.kwl/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name, arguments: args } }), dispatcher: agent }).then((x) => x.json())) as any).result.structuredContent;
  const r1 = await call("docx.render_report", {
    title: "尽调报告（内部稿）-丙公司开发增资",
    sections: [{ heading: "四、主要发现", paragraphs: ["R12 资料勾稽。事实：名册分项合计与合计栏不一致。分级：一般问题。处理：由目标公司书面更正。"] }],
  });
  const id = r1.artifact_version_id;

  const bad = await call("docx.edit_draft", {
    artifact_version_id: id,
    patches: [{ anchor: "处理：由目标公司书面更正。", proposed_text: "处理：由目标公司书面更正。\n五、交易文件条款建议\n（一）交割先决条件\n1. 涉密资质书面审查列为付款前提。" }],
  });
  assert.equal(bad.status, "not_applied", JSON.stringify(bad));
  assert.equal(bad.conflicts[0].reason, "heading_in_replace", JSON.stringify(bad));
  assert.match(bad.conflicts[0].fix, /insert_after: true/);
  assert.match(bad.conflicts[0].detail, /五、交易文件条款建议/);

  // 段内普通折行（无标题）照常
  const br = await call("docx.edit_draft", { artifact_version_id: id, patches: [{ anchor: "处理：由目标公司书面更正。", proposed_text: "处理：由目标公司书面更正；\n并建立申报数据勾稽。" }] });
  assert.equal(br.status, "applied", JSON.stringify(br));

  // 正确做法：insert_after 加一节标题，标题排成一级标题样式
  const ins = await call("docx.edit_draft", {
    artifact_version_id: br.artifact_version_id,
    patches: [
      { anchor: "并建立申报数据勾稽。", insert_after: true, style: "heading1", proposed_text: "五、交易文件条款建议" },
    ],
  });
  assert.equal(ins.status, "applied", JSON.stringify(ins));
  const doc = await tk.inv("artifacts.download", { artifact_version_id: ins.artifact_version_id });
  const xml = readZipText(Buffer.from(doc.data_base64, "base64"), "word/document.xml") ?? "";
  const para = [...xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map((m) => m[0]).find((p) => p.includes("五、交易文件条款建议"));
  assert.ok(para, "新节标题写入");
  assert.match(para!, /<w:pStyle w:val="KwlHeading1"\/>/);
});

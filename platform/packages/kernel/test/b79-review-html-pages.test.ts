/**
 * 第 79 批 T3 盲评（D-394）：诉讼全景网页（.html，助手写在工作区的文件）原先不在独立复核与回看范围。
 * 复核意见与修改轮只改了 Word / Excel，网页仍是首轮口径（两案标“已结”、待付款漏计、判决写成“和解”），三份文件互相矛盾，评分 4.00。
 * 现在：同一文件名取最新一版网页，按纯文字（含 SVG 图表里的文字）与 Word / Excel 一起交复核；回看用同一份清单。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx } from "@zr-legal/docx-engine";
import { liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { htmlPlainText, reviewTargets } from "../src/executor/executor.ts";

let tk: TestKernel;
before(async () => {
  tk = await makeKernel({}, "b79-review-html-firm");
});
after(async () => {
  await tk.kernel.close();
});

test("htmlPlainText：去脚本与样式，保留表格与 SVG 里的文字", () => {
  const t = htmlPlainText(`<html><head><style>.a{color:red}</style><script>var x="不要"</script></head><body><h1>诉讼全景</h1><table><tr><th>案件</th><th>状态</th></tr><tr><td>甲案</td><td>已结</td></tr></table><svg><text x="1">和解 263 万元</text></svg><p>合计&nbsp;45&amp;38.5 万元</p></body></html>`);
  assert.doesNotMatch(t, /不要|color/);
  assert.match(t, /诉讼全景/);
  assert.match(t, /甲案\t已结/);
  assert.match(t, /和解 263 万元/);
  assert.match(t, /合计 45&38\.5 万元/);
});

test("复核对象含网页成果：同名取最新一版、排在 Word / Excel 之后；只有网页没有文书时不复核", { timeout: 120_000 }, async () => {
  const { matter } = await tk.inv("matters.create", { title: "网页成果进复核", stance: "受让方", consent_status: "agreed" });
  const db = tk.kernel.db;
  const live = liveTaskIdentity(tk, matter.matter_id, "html");
  let n = 0;
  const art = (kind: string, filename: string, bytes: Buffer, version = 1) => {
    const { sha256, storage_uri } = tk.kernel.blobs.put(bytes, matter.matter_id);
    db.run(
      `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by) VALUES (?,?,?,?,?,?,'internal','draft',?,?,?,'[]','{}',?)`,
      [`art_html_${++n}`, live.tid, matter.matter_id, live.rid, kind, version, filename, sha256, storage_uri, live.uid],
    );
  };
  // 只有网页：没有可复核的文书，照旧不复核
  art("a1_workspace_file", "诉讼全景.html", Buffer.from("<h1>诉讼全景</h1><p>丙公司开发：已结</p>"));
  assert.equal(reviewTargets({ db, blobs: tk.kernel.blobs }, live.rid, matter.matter_id, "report"), null);

  art("agent_report", "案件进展汇报.docx", createDocx("案件进展汇报", [{ heading: "一、结论", paragraphs: ["丙公司开发案判决待核，不算已结。"] }], { mark: false }));
  art("a1_workspace_file", "诉讼全景.html", Buffer.from(`<h1>诉讼全景</h1><p>丙公司开发：判决待核</p><svg><text>判决 263 万元</text></svg>`), 2);
  art("a1_workspace_file", "notes.txt", Buffer.from("工作笔记"), 3);
  const t = reviewTargets({ db, blobs: tk.kernel.blobs }, live.rid, matter.matter_id, "report")!;
  assert.deepEqual(t.docs.map((d) => d.filename), ["案件进展汇报.docx", "诉讼全景.html"]);
  const page = t.docs[1]!;
  assert.match(page.text, /丙公司开发：判决待核/);
  assert.match(page.text, /判决 263 万元/);
  assert.doesNotMatch(page.text, /已结/, "同名网页取最新一版");
});

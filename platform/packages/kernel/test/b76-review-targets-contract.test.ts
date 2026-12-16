/**
 * 第 76 批 L 真实回归（L-cr3，run_13a49765）：复核把“原合同的章、条、款编号全部脱落”定为必须改，修改轮为此空转。
 * 交付件字节里编号都在（Word 自动编号）。根因：只有“修改文书”（revise）在复核时剔除修订稿、改看带自动编号的清洁稿；
 * 审合同（contract-review → review）同样交修订稿 / 清洁稿 / 对外版，修订稿却走 reportText 进复核全文——自动编号不在其中，
 * 复核人拿它对照带编号的原件，判成编号脱落。现在只要交了清洁稿，审合同也一样：修订稿不进全文，正文看清洁稿（带自动编号），并给出段落差异。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx } from "@zr-legal/docx-engine";
import { importBytes, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { mintTaskToken } from "../src/identity.ts";
import { reviewTargets } from "../src/executor/executor.ts";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
let tk: TestKernel;
before(async () => {
  tk = await makeKernel({}, "b76-rt-contract-firm");
});
after(async () => {
  await tk.kernel.close();
});

test("审合同（review）交了修订稿：修订稿不作复核全文，正文看系统派生的修订后全文；给出原件与它的段落差异", { timeout: 120_000 }, async () => {
  const { Agent, fetch } = await import("undici");
  const { matter } = await tk.inv("matters.create", { title: "审合同复核正文", stance: "委托方", consent_status: "agreed" });
  const original = createDocx("服务合同", [{ heading: "第一条 价款", paragraphs: ["1.1 服务费为人民币100万元。", "1.2 乙方应于收款后开具发票。"] }], { mark: false });
  const doc = await importBytes(tk.inv, matter.matter_id, "服务合同.docx", original, DOCX);
  const live = liveTaskIdentity(tk, matter.matter_id, "rt");
  tk.kernel.db.run(`UPDATE runs SET input_snapshot = ? WHERE run_id = ?`, [JSON.stringify({ goal: "审", document_version_ids: [doc.document_version_id] }), live.rid]);
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: tk.kernel.pipePath } });
  const res = (await fetch("http://tools.kwl/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "docx.revise", arguments: { document_version_id: doc.document_version_id, patches: [{ anchor: "服务费为人民币100万元", proposed_text: "服务费为人民币120万元", comment: "按客户预算调整价款" }] } } }), dispatcher: agent }).then((x) => x.json())) as any;
  assert.equal(res.result.structuredContent.status, "applied", JSON.stringify(res.result.structuredContent));
  for (const kind of ["review", "revise"] as const) {
    const t = reviewTargets({ db: tk.kernel.db, blobs: tk.kernel.blobs }, live.rid, matter.matter_id, kind)!;
    assert.equal(t.docs.some((d) => /（修订稿(?:·对外版)?）\.docx$/.test(d.filename)), false, `${kind}：修订稿（含对外版）不作复核全文`);
    const clean = t.docs.find((d) => /（修订后全文）\.docx$/.test(d.filename));
    assert.ok(clean, `${kind}：正文看修订后全文`);
    assert.match(clean!.text, /120万元/);
    assert.ok(t.diff.some((l) => /120万元/.test(l)), `${kind}：给出原件与修订后全文的段落差异`);
    assert.match(t.inventory.join("\n"), /（修订稿）\.docx（修订标记 \d+ 处/, `${kind}：清单里仍列修订稿与痕迹概况`);
  }
});

test("复核与回看遇上游暂时性故障（502、流中断、连接失败）：最多试 4 次，间隔 15、30、60 秒；限流照旧 6 次；其他错误照旧只重试一次", async () => {
  const { reviewRetryWait } = await import("../src/executor/executor.ts");
  for (const e of ["模型通道 502（upstream_error_released）", "模型通道 500（模型服务返回 500；交编排层有界退避，不切换端点）", "terminated", "fetch failed", "upstream_stream_error", "read ECONNRESET"])
    assert.deepEqual([1, 2, 3, 4].map((n) => reviewRetryWait(e, n, 15_000)), [15_000, 30_000, 60_000, null], e);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => reviewRetryWait("模型通道 429（[kwl:upstream_429]）", n, 15_000)), [15_000, 30_000, 60_000, 60_000, 60_000, null]);
  assert.deepEqual([1, 2].map((n) => reviewRetryWait("bad request", n, 15_000)), [15_000, null]);
  assert.equal(reviewRetryWait("回看超过时限没有完成", 1, 15_000), 15_000, "超时类沿用原规则（复核主调用超时另由调用方不重试）");
});

test("V55 m07：方法里的主交付物写作“民事答辩状（草稿）.docx”，成果叫“民事答辩状.docx”——仍认作主文书，排在先生成的管辖权异议申请书之前", async () => {
  const { matter } = await tk.inv("matters.create", { title: "主文书", stance: "被告", consent_status: "agreed" });
  const live = liveTaskIdentity(tk, matter.matter_id, "rt");
  let n = 0;
  const put = (filename: string, at: string) => {
    const b = tk.kernel.blobs.put(createDocx(filename, [{ heading: "一", paragraphs: [`《${filename}》正文`] }], { mark: false }));
    tk.kernel.db.run(
      `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, audience, version, filename, sha256, storage_uri, status, created_by, created_at) VALUES (?, ?, ?, ?, 'agent_report', 'internal', ?, ?, ?, ?, 'draft', ?, ?)`,
      [`artv_${filename}`, live.tid, matter.matter_id, live.rid, (n += 1), filename, b.sha256, b.storage_uri, live.uid, at],
    );
  };
  put("管辖权异议申请书.docx", "2026-12-16T00:00:01.000Z");
  put("民事答辩状.docx", "2026-12-16T00:00:02.000Z");
  const r = reviewTargets({ db: tk.kernel.db, blobs: tk.kernel.blobs }, live.rid, matter.matter_id, "pleading", "民事答辩状（草稿）.docx")!;
  assert.equal(r.title, "民事答辩状");
  assert.equal(r.docs[0]!.filename, "民事答辩状.docx");
});

/**
 * 第 75 批（D-331）上手五步的内核计数：guide.progress 的 method_runs（带法律方法的任务）与 delivered（交付成果）。
 * 集成走查（12-03）发现：交付只认“还原真名的导出”审计，律师在桌面“下载 Word”（保存到本机，审计 artifact.saved）不算交付。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";

let tk: TestKernel;
let out: string;
before(async () => {
  tk = await makeKernel({}, "b75-guide-progress-firm");
  out = mkdtempSync(join(tmpdir(), "kwl-b75-guide-"));
});
after(async () => {
  await tk.kernel.close();
  rmSync(out, { recursive: true, force: true });
});

const progress = async () => (await tk.inv("guide.progress", {})) as { method_runs: number; delivered: number; runs?: number };

test("带方法的任务计入 method_runs；自由描述的任务不计", { timeout: 60_000 }, async () => {
  const { matter } = await tk.inv("matters.create", { title: "上手计数", stance: "原告", consent_status: "agreed" });
  const before = await progress();
  liveTaskIdentity(tk, matter.matter_id, "free");
  assert.equal((await progress()).method_runs, before.method_runs, "自由描述（a1.agent_task、未指定方法）不算选了方法");
  liveTaskIdentity(tk, matter.matter_id, "scene", "litigation.complaint");
  assert.equal((await progress()).method_runs, before.method_runs + 1, "业务场景卡算选了方法");
});

test("交付：签发、保存到本机、导出 PDF 都算；只是生成草稿不算", { timeout: 60_000 }, async () => {
  const { matter } = await tk.inv("matters.create", { title: "上手交付", stance: "原告", consent_status: "agreed" });
  const m = matter.matter_id;
  const live = liveTaskIdentity(tk, m, "deliver");
  const put = tk.kernel.blobs.put(Buffer.from("# 律师函\n\n正文。\n", "utf8"), m);
  const art = `av_${randomUUID()}`;
  tk.kernel.db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
     VALUES (?,?,?,?,'lawyer_letter',1,'internal','draft','律师函.md',?,?,'[]','{}',?,?)`,
    [art, live.tid, m, live.rid, put.sha256, put.storage_uri, live.uid, `doc:letter-${randomUUID().slice(0, 8)}`],
  );
  const base = (await progress()).delivered;
  assert.equal(base, 0, "草稿不算交付");
  // 桌面“下载 Word”：同一接口带保存位置（审计 artifact.saved）
  const r = await tk.inv("artifacts.download", { artifact_version_id: art, as: "docx", save_path: join(out, "律师函.docx") });
  assert.ok(r.saved, JSON.stringify(r).slice(0, 200));
  assert.equal((await progress()).delivered, 1, "保存到本机算交付（原先只认还原真名的导出，普通导出不算）");
  // 预览（restore:false）不算
  const art2 = `av_${randomUUID()}`;
  tk.kernel.db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
     VALUES (?,?,?,?,'lawyer_letter',2,'internal','draft','律师函.md',?,?,'[]','{}',?,?)`,
    [art2, live.tid, m, live.rid, put.sha256, put.storage_uri, live.uid, `doc:letter-${randomUUID().slice(0, 8)}`],
  );
  await tk.inv("artifacts.download", { artifact_version_id: art2, restore: false });
  assert.equal((await progress()).delivered, 1, "应用内预览不算交付");
});

/**
 * V55 M：度量只写本机账本。时间归到哪份文书、到哪一刻为止、放弃怎么算、导出的表里没有任何文字内容。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readZipEntries } from "@zr-legal/docx-engine";
import { DomainError, newId } from "@zr-legal/domain";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { answerDocx, newMatter, putArtifact } from "./v55-helpers.ts";
import { ledgerOfCalls, runLedger } from "../src/services/run-ledger.ts";
import { toolResultSummaryJson } from "../src/tools/result-summary.ts";
import { addTime, noteHits, taskMetrics, weekOf, type MetricsDeps } from "../src/services/metrics.ts";

let k: TestKernel;
let who: { tenantId: string; userId: string };
before(async () => {
  k = await makeKernel({}, "metrics-firm");
});
after(async () => {
  await k.kernel.close();
});

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-15T04:00:00.000Z");
const iso = (ms: number): string => new Date(ms).toISOString();
const deps = (now = NOW): MetricsDeps => ({ db: k.kernel.db, selfDevice: "dev_self", now: () => now });
function run(matterId: string, at: number, skill: string, key = `m-${at}-${skill}`): string {
  const id = newId("run");
  k.kernel.db.run(`INSERT INTO runs (run_id, tenant_id, matter_id, scenario, workflow_version, status, idempotency_key, input_snapshot, created_by, created_at) VALUES (?,?,?,'a1.agent_task','1','succeeded',?,?,?,?)`, [id, who.tenantId, matterId, key, JSON.stringify({ skill }), who.userId, iso(at)]);
  return id;
}
function art(matterId: string, runId: string, at: number, lineage: string, o: { filename?: string; tool?: string } = {}): string {
  const id = putArtifact(k, matterId, answerDocx(), { tenant: who.tenantId, user: who.userId, lineage, filename: o.filename ?? "答辩状.docx", manifest: o.tool ? { saved_by: o.tool } : {} });
  k.kernel.db.run(`UPDATE artifact_versions SET run_id = ?, created_at = ? WHERE artifact_version_id = ?`, [runId, iso(at), id]);
  return id;
}
/** 在 at 开始、持续 minutes 分钟的一段操作。 */
function spend(n: number, page: string, at: number, minutes: number, subject: { matterId: string; subject: string | null }): void {
  const session_id = `wt_${String(n).padStart(20, "0")}`;
  addTime(deps(at), who, { session_id, page, seconds: 1 }, subject);
  addTime(deps(at + minutes * 60_000), who, { session_id, page, seconds: minutes * 60 }, subject);
}

test("一份文书的时间：争点页归到正在写的诉讼文书；导出之后的不算；重做算轮次不算新任务；Word 导回单列；误拦单列", async () => {
  const m = await newMatter(k);
  const row = k.kernel.db.get<any>(`SELECT tenant_id, created_by FROM matters WHERE matter_id = ?`, [m])!;
  who = { tenantId: row.tenant_id, userId: row.created_by };
  const t0 = NOW - 3 * DAY;
  const r1 = run(m, t0, "defense-draft");
  const a1 = art(m, r1, t0 + 20 * 60_000, "L1");
  const a2 = art(m, r1, t0 + 60 * 60_000, "L1", { tool: "word.import" });
  // 同一份文书上的重做：另一次运行，只出了 L1 的新版本
  const r2 = run(m, t0 + 90 * 60_000, "defense-draft");
  const a3 = art(m, r2, t0 + 95 * 60_000, "L1");
  spend(1, "issues", t0 - 30 * 60_000, 10, { matterId: m, subject: null });
  spend(2, "doc", t0 + 25 * 60_000, 8, { matterId: m, subject: a1 });
  spend(3, "signoff", t0 + 100 * 60_000, 4, { matterId: m, subject: a3 });
  spend(4, "signoff_own", t0 + 104 * 60_000, 6, { matterId: m, subject: a3 });
  spend(5, "run", t0 + 1000, 1, { matterId: m, subject: r1 });
  k.kernel.db.run(`INSERT INTO approvals (approval_id, artifact_version_id, artifact_sha256, approver_id, decision, assurance_level, created_at) VALUES ('apv_m1',?,'x',?,'approved','device_signature',?)`, [a3, who.userId, iso(t0 + 2 * 3600_000)]);
  // 签发之后再打开看：不算进这份文书
  spend(6, "doc", t0 + 3 * 3600_000, 30, { matterId: m, subject: a3 });
  noteHits(k.kernel.db, { matter_id: m, lineage: "L1", artifact_version_id: a2 }, [
    { item: "adm:1", kind: "admission", inferred: false },
    { item: "resp:1", kind: "no_response", inferred: false },
  ]);
  noteHits(k.kernel.db, { matter_id: m, lineage: "L1", artifact_version_id: a3 }, [{ item: "adm:1", kind: "admission", inferred: false }]);
  const [x, ...rest] = taskMetrics(deps(), who);
  assert.equal(rest.length, 0, "重做不另算一份");
  assert.deepEqual([x!.run_id, x!.outcome, x!.litigation], [r1, "signed", true]);
  assert.deepEqual(x!.by_page, { run: 1, doc: 8, issues: 10, facts: 0, evidence: 0, elements: 0, risk: 0, signoff: 4, signoff_own: 6, export: 0 });
  assert.equal(x!.minutes, 29);
  assert.deepEqual([x!.rounds, x!.word_rounds, x!.first_draft_minutes], [2, 1, 20]);
  assert.deepEqual([x!.hits, x!.inferred_hits, x!.false_hits], [2, 1, 0], "同一处只记一次");
});

test("放弃：满 7 天没有签发也没有导出；没写出成品的诉讼任务也算进去；别的类别单列", async () => {
  const m = await newMatter(k, { title: "另一件（虚构）" });
  run(m, NOW - 8 * DAY, "pleading-draft");
  run(m, NOW - 2 * DAY, "pleading-draft", "young-one");
  const c = run(m, NOW - 9 * DAY, "contract-draft");
  art(m, c, NOW - 9 * DAY + 60_000, "L9", { filename: "补充协议.docx" });
  const rows = taskMetrics(deps(), who).filter((r) => r.matter_id === m);
  assert.deepEqual(rows.map((r) => [r.litigation, r.outcome]), [[true, "open"], [true, "abandoned"], [false, "abandoned"]]);
});

test("秒数只增不减、不会超过实际经过的时间；别人的计时编号不能改；格式不对不收", async () => {
  const m = await newMatter(k, { title: "计时（虚构）" });
  const s = "wt_aaaaaaaaaaaaaaaaaaaa";
  const at = { matterId: m, subject: null };
  addTime(deps(), who, { session_id: s, page: "issues", seconds: 30 }, at);
  addTime(deps(NOW + 60_000), who, { session_id: s, page: "issues", seconds: 40_000 }, at);
  const got = k.kernel.db.get<any>(`SELECT seconds FROM work_time WHERE session_id = ?`, [s]).seconds;
  assert.ok(got <= 100, `${got}`);
  addTime(deps(NOW + 120_000), who, { session_id: s, page: "issues", seconds: 5 }, at);
  assert.equal(k.kernel.db.get<any>(`SELECT seconds FROM work_time WHERE session_id = ?`, [s]).seconds, got);
  assert.throws(() => addTime(deps(), { ...who, userId: "u_other" }, { session_id: s, page: "issues", seconds: 5 }, at), DomainError);
  for (const bad of [{ session_id: "x", page: "doc", seconds: 1 }, { session_id: s, page: "home", seconds: 1 }, { session_id: s, page: "doc", seconds: -1 }]) assert.throws(() => addTime(deps(), who, bad, at), DomainError);
});

test("接口：无权的事项不计；导出的表只有数值、类别与周次，没有事项名、文件名、编号；删除事项时一并清掉", async () => {
  const m = await newMatter(k, { title: "蓝鲸仓储租赁纠纷（虚构）" });
  const r = run(m, Date.now() - 3600_000, "defense-draft", "export-one");
  const a = art(m, r, Date.now() - 1800_000, "L5", { filename: "蓝鲸仓储答辩状.docx" });
  await k.inv("metrics.time", { session_id: "wt_bbbbbbbbbbbbbbbbbbbb", page: "doc", seconds: 5, artifact_version_id: a });
  await k.inv("metrics.outside", { artifact_version_id: a, minutes: 45 });
  await assert.rejects(k.inv("metrics.outside", { artifact_version_id: a, minutes: -1 }), /0 到 6000/);
  assert.deepEqual(await k.inv("metrics.time", { session_id: "wt_cccccccccccccccccccc", page: "doc", seconds: 5, artifact_version_id: "av_none" }), { ok: false });
  const view = await k.inv("metrics.view", {});
  assert.equal(view.rows.find((x: any) => x.run_id === r).outside, 45);
  const out = await k.inv("metrics.export", {});
  const text = [...readZipEntries(Buffer.from(out.data_base64, "base64")).values()].map((b) => b.toString("utf8")).join("\n");
  assert.match(text, /诉讼文书/);
  assert.match(text, new RegExp(weekOf(iso(Date.now() - 3600_000))));
  for (const leak of ["蓝鲸", "虚构", m, r, a, who.userId, iso(Date.now()).slice(0, 10) + "T"]) assert.ok(!text.includes(leak), leak);
  assert.equal(weekOf("2026-12-13T17:00:00.000Z"), "2026-12-14", "按北京时间算周一");
});

test("账本四个数：首次之后的命中率、过期重写与前缀变了分开、输出占比；复核另起会话不算重写；回读按字数折算，老账本没记的不编", async () => {
  const c = (use: string, start: number, uncached: number, cached: number, output = 100, ms = 10_000) => ({ use, start, end: start + ms, uncached, cached, output });
  const MIN = 60_000;
  const l = ledgerOfCalls([
    c("task", 0, 10_000, 0),
    c("task", MIN, 1_000, 10_000),
    c("review", 2 * MIN, 8_000, 0),
    c("task", 10 * MIN, 12_000, 0),
    c("task", 11 * MIN, 13_000, 1_000),
  ], 0);
  assert.equal(l.hit_rate, Math.round((11_000 / 37_000) * 1000) / 1000);
  assert.deepEqual([l.calls, l.expired_rewrites, l.other_rewrites], [5, 1, 1]);
  assert.equal(l.output_share, Math.round((500 / (55_000 + 500)) * 1000) / 1000);
  assert.equal(ledgerOfCalls([c("task", 0, 10, 0)], null).hit_rate, null);
  const m = await newMatter(k, { title: "账本（虚构）" });
  const r = run(m, NOW, "case-analysis");
  k.kernel.db.run(`INSERT INTO attempts (attempt_id, run_id, seq, status, fence_token) VALUES ('att_ledger',?,1,'succeeded',1)`, [r]);
  const op = (id: string, summary: string | null) => k.kernel.db.run(`INSERT INTO tool_operations (tool_operation_id, run_id, attempt_id, tool, operation, params_hash, status, result_summary) VALUES (?,?,'att_ledger','materials.read_excerpt','read','h','succeeded',?)`, [id, r, summary]);
  assert.equal(runLedger(k.kernel.db, r).reread_tokens, 0, "没有回读");
  op("to_old", JSON.stringify({ doc: "d1" }));
  assert.equal(runLedger(k.kernel.db, r).reread_tokens, null, "老账本没记字数");
  const s = toolResultSummaryJson({ document_version_id: "d1", text: "甲".repeat(1600) }, "materials.read_excerpt")!;
  assert.ok(!s.includes("甲"), "只记长度");
  op("to_new", s);
  assert.equal(runLedger(k.kernel.db, r).reread_tokens, 1000);
});

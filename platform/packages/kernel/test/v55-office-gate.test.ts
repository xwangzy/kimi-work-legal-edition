/** V55 G0②③、G1a：通用办公谁能用、PDF 附件核对、文件去向与标识日志的上报形状、存到本机的标识。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDocx } from "@zr-legal/docx-engine";
import { isLabelRecord, isOfficeRecord } from "@zr-legal/firm-trust";
import { validateOfficeRequest } from "@zr-legal/research-contract/office";
import { KernelDb } from "../src/db.ts";
import { OfficeJobs, type OfficeAccess, type OfficeGatePort } from "../src/services/office-jobs.ts";
import { recordLabel, recordOfficeTrace } from "../src/services/firm-records.ts";
import { makeKernel } from "./helpers.ts";

const T = { tid: "ten_x", uid: "usr_x" };
const OJ = `oj_${"a".repeat(32)}`;
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? "?");

function rig(o: { access?: OfficeAccess; pdf?: { text: string; unreadablePages: number } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kwl-v55-office-"));
  const db = new KernelDb(join(dir, "l.db"));
  db.migrate();
  const calls: any[] = [];
  const gate: OfficeGatePort = { call: async (_t, body: any) => (calls.push(body), { status: body.op === "start" ? 202 : 200, json: body.op === "start" ? { job_id: OJ, status: "running", turn: 1 } : { status: "running", turn: 1 } }) };
  let access: OfficeAccess = o.access ?? { state: "open" };
  const jobs = new OfficeJobs({
    db, gate, pollMs: 3_600_000,
    parties: (t) => (t.includes("甲乙丙科技") ? [{ matter_id: "m", title: "某案" }] : []),
    access: () => access,
    readPdf: async () => ({ pageCount: 2, text: "", unreadablePages: 0, ...o.pdf }),
    trace: (t, tid) => recordOfficeTrace(db, tid, t),
  });
  const file = (n: string, b: string | Buffer) => (writeFileSync(join(dir, n), b), join(dir, n));
  return { db, jobs, calls, file, setAccess: (a: OfficeAccess) => (access = a) };
}

test("没给开通、没取到本所设置、个人没确认告知：附件不收、任务不发，闸门一次都没被调用；中途被关掉的，修改轮也发不出", async () => {
  for (const [access, want] of [[{ state: "closed", reason: "not_opened" }, "office_closed"], [{ state: "closed", reason: "not_listed" }, "office_closed"], [{ state: "closed", reason: "unknown" }, "office_closed"], [{ state: "needs_notice" }, "office_notice"]] as const) {
    const r = rig({ access });
    assert.equal(await code(r.jobs.stage({ path: r.file("a.txt", "年度总结") }, T.tid, T.uid)), want);
    assert.equal(await code(r.jobs.start({ mode: "ppt", prompt: "做一份年度总结" }, T.tid, T.uid)), want);
    assert.equal(r.calls.length, 0);
  }
  const r = rig();
  const v = await r.jobs.start({ mode: "ppt", prompt: "做一份年度总结" }, T.tid, T.uid);
  r.jobs.stop();
  r.db.run(`UPDATE office_jobs SET status = 'ready' WHERE job_id = ?`, [v.job_id]);
  r.setAccess({ state: "closed", reason: "not_opened" });
  assert.equal(await code(r.jobs.message(v.job_id, { prompt: "第 2 页加一张表" }, T.tid, T.uid)), "office_closed");
  assert.equal(r.calls.filter((c) => c.op === "message").length, 0);
  assert.equal(r.jobs.get(v.job_id, T.tid, T.uid)!.status, "ready", "已经做好的照常看得到");
});

test("PDF 附件：抽得出文字的按文字核对，命中当事人照拦；一个字也认不出的不许附；有认不出的页如实记", async () => {
  assert.equal((await rig({ pdf: { text: "年度总结", unreadablePages: 1 } }).jobs.stage({ path: rig().file("a.pdf", "%PDF-1.4") }, T.tid, T.uid)).unchecked.pages, 1);
  const hit = rig({ pdf: { text: "与甲乙丙科技有限公司的纪要", unreadablePages: 0 } });
  assert.equal(await code(hit.jobs.stage({ path: hit.file("a.pdf", "%PDF-1.4") }, T.tid, T.uid)), "office_blocked");
  const blank = rig({ pdf: { text: " \f ", unreadablePages: 2 } });
  await assert.rejects(blank.jobs.stage({ path: blank.file("a.pdf", "%PDF-1.4") }, T.tid, T.uid), /一个字也没认出来/);
});

test("图片一律不许附：本机、闸门与云端共用的请求校验都拒（改了扩展名大小写也一样）", () => {
  const b64 = Buffer.from("x").toString("base64");
  for (const name of ["a.png", "a.JPG", "a.jpeg", "a.webp"]) {
    const r = validateOfficeRequest({ v: 1, mode: "ppt", prompt: "做一份总结", attachments: [{ name, size: 1, sha256: "0".repeat(64), b64 }] });
    assert.deepEqual([r.ok, r.ok ? null : r.reason], [false, "office_attachment_image"], name);
  }
});

test("文件去向与标识日志：进发件箱的形状就是云端收的形状；同一轮同一方向只记一条；没有附件的不记", async () => {
  const r = rig();
  const s = await r.jobs.stage({ path: r.file("总结‮.txt".replace("‮", ""), "年度总结") }, T.tid, T.uid);
  const v = await r.jobs.start({ mode: "doc", prompt: "把附件写成一页说明", stage_ids: [s.stage_id] }, T.tid, T.uid);
  r.jobs.stop();
  recordOfficeTrace(r.db, T.tid, { job: v.job_id, turn: 1, mode: "doc", dir: "out", files: [{ name: "重复", sha256: "0".repeat(64), size: 1 }] });
  recordOfficeTrace(r.db, T.tid, { job: v.job_id, turn: 2, mode: "doc", dir: "out", files: [] });
  recordOfficeTrace(r.db, T.tid, { job: v.job_id, turn: 1, mode: "doc", dir: "in", files: Array.from({ length: 60 }, (_, i) => ({ name: `页‮${i}.png`, sha256: "a".repeat(64), size: i })) });
  recordLabel(r.db, T.tid, { sha256: "b".repeat(64), size: 10 });
  const rows = r.db.all<{ kind: string; path: string; body_json: string }>(`SELECT kind, path, body_json FROM cp_outbox ORDER BY outbox_id`, []);
  assert.deepEqual(rows.map((x) => [x.kind, x.path]), [["office", "/v1/firm-records/office"], ["office", "/v1/firm-records/office"], ["office", "/v1/firm-records/office"], ["label", "/v1/firm-records/labels"]]);
  for (const x of rows) for (const rec of JSON.parse(x.body_json).records) assert.ok(x.kind === "office" ? isOfficeRecord(rec) : isLabelRecord(rec), x.body_json.slice(0, 200));
  const first = JSON.parse(rows[0]!.body_json).records[0];
  assert.deepEqual(first.files, [{ name: s.name, sha256: s.sha256, size: s.size, dir: "out" }]);
  assert.ok(!rows[0]!.body_json.includes("年度总结说明") && !rows[0]!.body_json.includes("把附件写成一页说明"), "不带任务内容");
});

test("真实内核：没有后台的单机首次使用要确认告知，确认一次记一次；产出存到本机带内部稿标识", async () => {
  const { kernel, inv } = await makeKernel();
  try {
    const a: any = await inv("office.list", {});
    assert.equal(a.access.state, "needs_notice");
    assert.equal(await code(inv("office.start", { mode: "doc", prompt: "写一份使用规范" }) as Promise<unknown>), "office_notice");
    await assert.rejects(inv("office.ack_notice", { version: "旧" }) as Promise<unknown>);
    await inv("office.ack_notice", { version: a.notice_version });
    assert.equal(((await inv("office.list", {})) as any).access.state, "open");
    assert.equal(kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'office.notice_ack'`)!.n, 1);
    // 已取回的一份产出：存盘的那份带标识，预览用的还是原样
    const docx = createDocx("使用规范", [{ heading: "一", paragraphs: ["使用规范第一条"] }]);
    const who = kernel.db.get<{ tenant_id: string; user_id: string }>(`SELECT tenant_id, user_id FROM office_notice_acks`)!;
    const job = `ofc_${"1".repeat(32)}`;
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(docx).digest("hex");
    const at = new Date().toISOString();
    kernel.db.run(`INSERT INTO office_jobs (job_id, remote_job_id, tenant_id, user_id, mode, title, status, turn, created_at, updated_at) VALUES (?,?,?,?, 'doc', '规范', 'ready', 1, ?, ?)`, [job, OJ, who.tenant_id, who.user_id, at, at]);
    kernel.db.run(`INSERT INTO office_turns (job_id, turn, prompt, attachments, status, files, created_at) VALUES (?, 1, '写规范', '[]', 'done', ?, ?)`, [job, JSON.stringify([{ path: "规范.docx", kind: "main", size: docx.length, sha256: sha }]), at]);
    kernel.db.run(`INSERT INTO office_files (job_id, turn, path, kind, size, sha256, bytes) VALUES (?, 1, '规范.docx', 'main', ?, ?, ?)`, [job, docx.length, sha, docx]);
    const out = join(mkdtempSync(join(tmpdir(), "kwl-v55-save-")), "规范.docx");
    const r: any = await inv("office.file", { job_id: job, turn: 1, output: "规范.docx", save_path: out });
    assert.equal(r.saved, true);
    assert.notEqual(createHash("sha256").update(readFileSync(out)).digest("hex"), sha);
    const { readZipEntries } = await import("../../docx-engine/src/zip.ts");
    const headers = [...(readZipEntries(readFileSync(out)) as Map<string, Buffer>).entries()].filter(([n]) => /word\/header[^/]*\.xml$/.test(n)).map(([, b]) => b.toString("utf8")).join("");
    assert.match(headers, /内部稿/);
    const raw: any = await inv("office.file", { job_id: job, turn: 1, output: "规范.docx" });
    assert.equal(createHash("sha256").update(Buffer.from(raw.data_base64, "base64")).digest("hex"), sha);
  } finally {
    await kernel.close();
  }
});

/**
 * 第 78 批（D-379）：内核通用办公任务——附件本机核对、发起与修改轮经闸门、取回产出本机再校验并加密存储、通知云端删除暂存、关闭与删除。
 * 闸门在用例里是**用例替身**（ScriptedGate：按协议返回写好的应答），只用于单元用例；真实联调走 officeSocketPort → 出站闸门 → 云端办公代理。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { KernelDb } from "../src/db.ts";
import { DomainError } from "@zr-legal/domain";
import { OfficeJobs, officeMagicOk, type OfficeGatePort, type OfficeTask } from "../src/services/office-jobs.ts";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const OJ = (c: string) => `oj_${c.repeat(32)}`;
const PPTX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(300, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 2)]);
const T = { tid: "ten_x", uid: "usr_x" };

class ScriptedGate implements OfficeGatePort {
  calls: { task: OfficeTask; body: any }[] = [];
  reply: Record<string, { status: number; json: any }> = {
    start: { status: 202, json: { job_id: OJ("a"), status: "running", turn: 1 } },
    message: { status: 202, json: { job_id: OJ("a"), status: "running", turn: 2 } },
    poll: { status: 200, json: { status: "running", turn: 1 } },
    ack: { status: 200, json: { ok: true } },
    close: { status: 200, json: { ok: true, closed: true } },
  };
  starts = 0;
  async call(task: OfficeTask, body: any) {
    this.calls.push({ task, body });
    // 每次发起云端各给一个新编号（第一次为 a…a）
    if (body.op === "start" && this.reply.start!.status === 202) return { status: 202, json: { ...this.reply.start!.json, job_id: OJ("abcdef"[this.starts++ % 6]!) } };
    return this.reply[body.op]!;
  }
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b78-office-"));
  const db = new KernelDb(join(dir, "l.db"));
  db.migrate();
  const gate = new ScriptedGate();
  const changes: string[] = [];
  // 本人事项当事人词典（用例里只有一家）
  const parties = (text: string) => (text.includes("甲乙丙科技") ? [{ matter_id: "mat_1", title: "甲乙丙买卖合同纠纷" }] : []);
  const jobs = new OfficeJobs({ db, gate, parties, pollMs: 3_600_000, onChange: (_j, s) => changes.push(s) });
  const file = (name: string, body: string | Buffer) => {
    const p = join(dir, name);
    writeFileSync(p, body);
    return p;
  };
  return { db, gate, jobs, changes, file };
}
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as DomainError).code;
  }
  return null;
};
/** send() 发出后会立刻起一次后台取结果（运行中）：等它走完再改应答，避免与用例的 tick 交错。 */
const idle = () => new Promise((r) => setTimeout(r, 20));
const acode = async (p: Promise<unknown>) => p.then(() => null, (e: DomainError) => e.code);

test("附件本机核对：命中本人事项当事人、含证件号即不许附；图片一律不许附（V55 G0②）；类型不支持拒收", async () => {
  const { jobs, file } = setup();
  const ok = await jobs.stage({ path: file("总结.txt", "年度工作总结：业务收入增长 12%。") }, T.tid, T.uid);
  assert.equal(ok.checked, "text");
  assert.match(ok.stage_id, /^ofs_[0-9a-f]{24}$/);
  try {
    await jobs.stage({ path: file("纪要.md", "与甲乙丙科技有限公司的会谈纪要") }, T.tid, T.uid);
    assert.fail("应拦下");
  } catch (e) {
    assert.equal((e as DomainError).code, "office_blocked");
    assert.deepEqual((e as DomainError).detail, { matters: [{ matter_id: "mat_1", title: "甲乙丙买卖合同纠纷" }] });
  }
  assert.equal(await acode(jobs.stage({ path: file("名单.csv", "姓名,身份证\n某某,110101199003071234") }, T.tid, T.uid)), "office_blocked");
  for (const n of ["海报.png", "扫描.JPG", "照片.heic"]) await assert.rejects(jobs.stage({ path: file(n, PNG) }, T.tid, T.uid), /暂不支持图片附件/);
  assert.equal(await acode(jobs.stage({ path: file("run.exe", "MZ") }, T.tid, T.uid)), "office_attachment");
});

test("发起：要求先在本机核对（当事人、个人标识）；合格才经闸门 op=start，附件随请求发出（只这一次带内容）", async () => {
  const { jobs, gate, file } = setup();
  assert.equal(await acode(jobs.start({ mode: "ppt", prompt: "给甲乙丙科技做一份汇报 PPT" }, T.tid, T.uid)), "office_blocked");
  assert.equal(await acode(jobs.start({ mode: "ppt", prompt: "联系电话 13812345678 的客户材料做成 PPT" }, T.tid, T.uid)), "office_blocked");
  assert.equal(await acode(jobs.start({ mode: "ppt", prompt: "把（2024）京0105民初12345号案件做成汇报 PPT" }, T.tid, T.uid)), "office_blocked", "案号也拦");
  assert.equal(gate.calls.length, 0, "拦下的没有发出");
  const s = await jobs.stage({ path: file("总结.txt", "年度工作总结") }, T.tid, T.uid);
  const v = await jobs.start({ mode: "ppt", prompt: "把附件做成 8 页汇报 PPT", stage_ids: [s.stage_id] }, T.tid, T.uid);
  jobs.stop();
  assert.match(v.job_id, /^ofc_[0-9a-f]{32}$/);
  assert.equal(v.status, "running");
  assert.equal(v.title, "把附件做成 8 页汇报 PPT");
  const sent = gate.calls[0]!;
  assert.equal(sent.body.op, "start");
  assert.deepEqual(sent.task, { tid: T.tid, uid: T.uid, jobId: v.job_id });
  assert.equal(sent.body.request.attachments[0].name, "总结.txt");
  assert.equal(Buffer.from(sent.body.request.attachments[0].b64, "base64").toString(), "年度工作总结");
  // 本机只留附件名称、大小、摘要
  assert.deepEqual(v.turns![0]!.attachments, [{ name: "总结.txt", size: Buffer.byteLength("年度工作总结"), sha256: s.sha256 }]);
  assert.equal(await acode(jobs.message(v.job_id, { prompt: "第 3 页加表" }, T.tid, T.uid)), "office_turn_running", "上一轮在做不能提修改");
});

test("取回：只收路径合规、摘要一致、文件头与扩展名相符的产出（存账本，加密）；落本机后 op=ack；别人看不到", async () => {
  const { db, jobs, gate, changes } = setup();
  const v = await jobs.start({ mode: "ppt", prompt: "做一份 8 页汇报 PPT" }, T.tid, T.uid);
  await idle();
  jobs.stop();
  gate.reply.poll = {
    status: 200,
    json: {
      status: "done",
      turn: 1,
      reply: "已完成。",
      problems: [],
      usage: { input: 10, cached: 5, output: 2, reasoning: 0 },
      files: [
        { path: "汇报.pptx", kind: "main", size: PPTX.length, sha256: sha(PPTX), b64: PPTX.toString("base64") },
        { path: "preview/汇报/slide-01.png", kind: "preview", size: PNG.length, sha256: sha(PNG), b64: PNG.toString("base64") },
        { path: "../evil.pptx", kind: "main", size: PPTX.length, sha256: sha(PPTX), b64: PPTX.toString("base64") },
        { path: "假.pptx", kind: "main", size: 3, sha256: sha(Buffer.from("abc")), b64: Buffer.from("abc").toString("base64") },
        { path: "错.png", kind: "main", size: PNG.length, sha256: "0".repeat(64), b64: PNG.toString("base64") },
      ],
    },
  };
  await jobs.tick();
  const got = jobs.get(v.job_id, T.tid, T.uid)!;
  assert.equal(got.status, "ready");
  const t1 = got.turns![0]!;
  assert.equal(t1.status, "done");
  assert.deepEqual(t1.files.map((f) => f.path), ["汇报.pptx", "preview/汇报/slide-01.png"]);
  assert.equal(t1.problems.length, 3, "路径不合规、内容与扩展名不符、摘要不符各记一条");
  assert.deepEqual(t1.usage, { input: 10, cached: 5, output: 2, reasoning: 0 });
  assert.equal(jobs.file(v.job_id, 1, "汇报.pptx", T.tid, T.uid).bytes.equals(PPTX), true);
  // 文件本体在账本（SQLCipher）里，不在块存储的明文例外目录
  assert.equal(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM office_files WHERE job_id = ?`, [v.job_id])!.n, 2);
  assert.equal(code(() => jobs.file(v.job_id, 1, "汇报.pptx", T.tid, "usr_other")), "not_found", "同所他人取不到");
  assert.deepEqual(gate.calls.map((c) => c.body.op), ["start", "poll", "poll", "ack"], "发出后立刻取一次（运行中），做好后取回再 ack");
  assert.deepEqual(gate.calls[3]!.body, { op: "ack", job_id: OJ("a"), turn: 1 });
  assert.deepEqual(changes, ["running", "ready"]);
  assert.equal(jobs.get(v.job_id, T.tid, "usr_other"), null);

  // 修改轮：同一云端任务；云端说失败 → 这一轮失败、任务仍可再提要求
  const m = await jobs.message(v.job_id, { prompt: "第 3 页加一张对比表" }, T.tid, T.uid);
  await idle();
  jobs.stop();
  assert.equal(m.turn, 2);
  const sentMsg = gate.calls.filter((c) => c.body.op === "message");
  assert.equal(sentMsg.length, 1);
  assert.equal(sentMsg[0]!.body.job_id, OJ("a"), "同一云端任务");
  gate.reply.poll = { status: 200, json: { status: "failed", turn: 2, error: { code: "office_timeout", message: "超时" }, closed: false } };
  await jobs.tick();
  const f = jobs.get(v.job_id, T.tid, T.uid)!;
  assert.deepEqual([f.status, f.turns![1]!.status, f.turns![1]!.error?.code], ["failed", "failed", "office_timeout"]);
  assert.equal(f.turns![0]!.files.length, 2, "上一轮的文件还在");
});

test("云端不支持通用办公（旧版本没有路由 404）：说清楚、不计费；云端拒绝（未开通、额度）照原话；发起没成的本机不留空任务", async () => {
  const { db, jobs, gate } = setup();
  gate.reply.start = { status: 404, json: { error: { code: "not_found", message: "no route" } } };
  await assert.rejects(jobs.start({ mode: "doc", prompt: "写一份 AI 使用规范" }, T.tid, T.uid), /云端 1\.13\.0/);
  gate.reply.start = { status: 403, json: { error: { code: "office_disabled", message: "本所没有开通通用办公" } } };
  await assert.rejects(jobs.start({ mode: "doc", prompt: "写一份 AI 使用规范" }, T.tid, T.uid), /本所没有开通通用办公/);
  // 12-08 实跑：额度拒绝后列表里留下一条“已结束、做好的文件仍在这台电脑上”的空任务——发起没成就不留
  gate.reply.start = { status: 402, json: { error: { code: "quota_burst", message: "短时间内用量过多（频率窗口已满），请稍后再试" } } };
  await assert.rejects(jobs.start({ mode: "ppt", prompt: "做一份培训 PPT" }, T.tid, T.uid), /频率窗口已满/);
  assert.deepEqual(jobs.list(T.tid, T.uid), []);
  assert.equal(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM office_turns`)!.n, 0);
});

test("关闭与删除：关闭通知云端删除会话（本机文件保留）；删除连本机文件一并删除；同时至多 2 个在做", async () => {
  const { db, jobs, gate } = setup();
  const a = await jobs.start({ mode: "sheet", prompt: "做一张工时统计表" }, T.tid, T.uid);
  await jobs.start({ mode: "sheet", prompt: "做一张费用统计表" }, T.tid, T.uid);
  jobs.stop();
  // 第 78 批：第三个不再拒绝（原“office_busy 请稍后”），在本机排队，前面的做完自动发出
  const startsBefore = gate.calls.filter((x) => x.body.op === "start").length;
  const q = await jobs.start({ mode: "sheet", prompt: "再做一张统计表" }, T.tid, T.uid);
  jobs.stop();
  await idle();
  assert.equal(q.status, "queued");
  assert.equal(jobs.queuedAhead(q.job_id), 0);
  assert.equal(gate.calls.filter((x) => x.body.op === "start").length, startsBefore, "排队中不发出");
  const c = await jobs.close(a.job_id, T.tid, T.uid);
  assert.equal(c.status, "closed");
  assert.equal(c.turns![0]!.status, "cancelled");
  assert.deepEqual(gate.calls.at(-1)!.body, { op: "close", job_id: OJ("a") });
  assert.equal(await acode(jobs.message(a.job_id, { prompt: "改一下标题" }, T.tid, T.uid)), "office_job_closed");
  assert.deepEqual(await jobs.remove(a.job_id, T.tid, T.uid), { ok: true });
  assert.equal(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM office_turns WHERE job_id = ?`, [a.job_id])!.n, 0);
  assert.equal(jobs.get(a.job_id, T.tid, T.uid), null);
  // 前面空出一个：下一次轮询把排队的发出去
  await jobs.tick();
  jobs.stop();
  await idle();
  assert.equal(jobs.get(q.job_id, T.tid, T.uid)!.status, "running");
  assert.equal(jobs.queuedAhead(q.job_id), null);
});

test("第 78 批：云端回“正忙 / 本所同时在做的已满”（429）时排队重试，不当失败；关闭排队中的任务即取消；重启后排队中的按没发出收尾", async () => {
  const { db, jobs, gate } = setup();
  gate.reply.start = { status: 429, json: { error: { code: "office_tenant_busy", message: "本所同时在做的办公任务已满" } } };
  const v = await jobs.start({ mode: "ppt", prompt: "做一份培训 PPT" }, T.tid, T.uid);
  jobs.stop();
  assert.equal(v.status, "queued");
  assert.equal(v.error, null);
  await jobs.tick();
  jobs.stop();
  assert.equal(jobs.get(v.job_id, T.tid, T.uid)!.status, "queued", "云端仍忙：继续排");
  gate.reply.start = { status: 202, json: { job_id: OJ("a"), status: "running", turn: 1 } };
  await jobs.tick();
  jobs.stop();
  await idle();
  assert.equal(jobs.get(v.job_id, T.tid, T.uid)!.status, "running");
  // 别的错（非忙）照旧失败
  gate.reply.start = { status: 429, json: { error: { code: "quota_burst", message: "短时间内用量过多" } } };
  await assert.rejects(jobs.start({ mode: "doc", prompt: "写一份规范" }, T.tid, T.uid));
  // 排队中关闭 = 取消，不会再发出
  gate.reply.start = { status: 429, json: { error: { code: "office_busy", message: "正忙" } } };
  const w = await jobs.start({ mode: "doc", prompt: "写一份周报" }, T.tid, T.uid);
  jobs.stop();
  assert.equal((await jobs.close(w.job_id, T.tid, T.uid)).status, "closed");
  assert.equal(jobs.queuedAhead(w.job_id), null);
  // 重启：内存队列没了，排队中的按“没有发出、不计费”收尾
  const x = await jobs.start({ mode: "doc", prompt: "写一份月报" }, T.tid, T.uid);
  jobs.stop();
  const { OfficeJobs: OJs } = await import("../src/services/office-jobs.ts");
  const again = new OJs({ db, gate, parties: () => [], pollMs: 3_600_000 });
  again.recoverQueued();
  const after = again.get(x.job_id, T.tid, T.uid)!;
  assert.equal(after.status, "failed");
  assert.match(String(after.error?.message), /排队时客户端重启/);
});

test("officeMagicOk：文件头与扩展名一致才收", () => {
  assert.equal(officeMagicOk("a.pptx", PPTX), true);
  assert.equal(officeMagicOk("a.docx", PNG), false);
  assert.equal(officeMagicOk("a.png", PNG), true);
  assert.equal(officeMagicOk("a.pdf", Buffer.from("%PDF-1.7")), true);
  assert.equal(officeMagicOk("a.md", Buffer.from([0x41, 0x00])), false);
  assert.equal(officeMagicOk("a.exe", PPTX), false);
});

test("闸门授权（authorizeOffice）：只认办公令牌、本人本所的任务；别的用途令牌、别人的任务、吊销的令牌都拒绝；出站上下文不带令牌化材料", async () => {
  const { db, jobs } = setup();
  const { createGateAuthorizer } = await import("../src/egress/gate-host.ts");
  const { mintTaskToken, taskTokenKey } = await import("../src/identity.ts");
  const v = await jobs.start({ mode: "doc", prompt: "写一份 AI 使用规范" }, T.tid, T.uid);
  jobs.stop();
  const revoked = { rids: new Set<string>(), jtis: new Set<string>() };
  const authorize = createGateAuthorizer({ db, secret: taskTokenKey(), revoked, anonSalt: () => Buffer.alloc(32, 1), tokenizerContext: () => assert.fail("办公不取令牌化上下文"), fetchAllowlist: () => [], l3aStandardAllowed: () => false });
  const tok = (o: Record<string, unknown> = {}) => mintTaskToken({ tid: T.tid, uid: T.uid, mid: "office", rid: v.job_id, jti: "of_1", scope: ["egress:office"], ...o } as never, 300);
  const ok = authorize({ token: tok(), matterId: v.job_id, purpose: "office" });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.deepEqual([ok.ctx.dataLevel, ok.ctx.anonMatterId, ok.ctx.tokenizer.parties.length], ["L1", "office", 0]);
  }
  assert.equal((authorize({ token: tok({ scope: ["qa:chat"] }), matterId: v.job_id, purpose: "office" }) as any).reason, "token_invalid_or_scope");
  assert.equal((authorize({ token: tok(), matterId: `ofc_${"0".repeat(32)}`, purpose: "office" }) as any).reason, "matter_mismatch");
  assert.equal((authorize({ token: tok({ uid: "usr_other" }), matterId: v.job_id, purpose: "office" }) as any).reason, "office_job_unknown");
  assert.equal((authorize({ token: tok({ mid: "mat_1" }), matterId: v.job_id, purpose: "office" }) as any).reason, "matter_mismatch");
  revoked.jtis.add("of_1");
  assert.equal((authorize({ token: tok(), matterId: v.job_id, purpose: "office" }) as any).reason, "token_revoked");
});

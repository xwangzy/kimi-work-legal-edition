/**
 * V55 B2a/B2b/B1b 甲/B1a 后半：助手列争点 → 律师逐项定 → 起草时没定的项强制留空 → 对方文书逐段对照 → 复核意见落到段落 →
 * 签发两区与闸门 → 对外版导出两种形态 → 登记已发出。人名、公司名全部虚构。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx, projectDocx, readAigc } from "@zr-legal/docx-engine";
import { importText, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { mintTaskToken } from "../src/identity.ts";
import { answerDocx, newMatter, putArtifact, until } from "./v55-helpers.ts";
import { ModelBroker } from "@zr-legal/model-broker";
import { recordReviewerRequests } from "../src/services/reviewer-requests.ts";

let k: TestKernel;
before(async () => {
  k = await makeKernel({}, "signoff-firm");
});
after(async () => {
  await k.kernel.close();
});

async function agentFor(matterId: string, label: string) {
  const { Agent, fetch } = await import("undici");
  const live = liveTaskIdentity(k, matterId, label);
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: k.kernel.pipePath } });
  let seq = 0;
  const raw = async (name: string, args: unknown) =>
    (await fetch("http://tools.kwl/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name, arguments: args } }), dispatcher: agent }).then((x) => x.json())) as any;
  const call = async (name: string, args: unknown) => {
    const r = await raw(name, args);
    assert.equal(r.result?.isError, false, `${name}: ${JSON.stringify(r)}`);
    return r.result.structuredContent;
  };
  return { live, raw, call };
}

const COMPLAINT = [
  "民事起诉状",
  "原告：云岚贸易有限公司",
  "被告：青禾设备有限公司",
  "诉讼请求",
  "请求判令被告支付货款800000元。",
  "事实与理由",
  "2025年3月，原告向被告交付设备一百台。",
  "被告于2025年4月签收全部设备。",
  "被告尚欠原告货款800000元至今未付。",
  "此致",
].join("\n");

let M = "";
let DOC = "";
let A = "";
let agent: Awaited<ReturnType<typeof agentFor>>;

test("助手列对方主张：引文核原句、建议两条排除规则、重复提交不重复列、程序性事项系统列全", { timeout: 60_000 }, async () => {
  M = await newMatter(k, { client_name: "青禾设备有限公司", counterparty: "云岚贸易有限公司" });
  const imp = await importText(k.inv, M, "起诉状.txt", COMPLAINT);
  DOC = imp.document_version_id ?? imp.documents?.[0]?.document_version_id ?? k.kernel.db.get<any>(`SELECT document_version_id AS d FROM document_versions WHERE matter_id = ? ORDER BY created_at DESC LIMIT 1`, [M]).d;
  agent = await agentFor(M, "issues");
  const input = {
    doc_kind: "民事答辩状",
    opponent: [
      { claim: "原告交付设备一百台", document_version_id: DOC, quote: "原告向被告交付设备一百台", advice: "deny", proved_by_our_documents: true },
      { claim: "被告签收全部设备", document_version_id: DOC, quote: "被告于2025年4月签收全部设备", advice: "unknown", own_act: true },
      { claim: "被告尚欠货款800000元", document_version_id: DOC, quote: "这句原文里没有", advice: "deny", reason: "部分货物退回" },
    ],
    procedural_hints: [{ key: "jurisdiction", note: "合同约定由原告住所地法院管辖" }],
  };
  const r = await agent.call("issues.submit", input);
  assert.deepEqual(r.opponent.map((x: any) => [x.no, x.status]), [[1, "律师未定"], [2, "律师未定"], [3, "律师未定"]]);
  assert.equal(r.notes.filter((n: string) => n.includes("不给建议")).length, 2);
  assert.equal(r.notes.filter((n: string) => n.includes("找不到原句")).length, 1);
  await agent.call("issues.submit", { ...input, doc_kind: "答辩状" });
  // 我方可以打的点：依据核原句；主打、备用由律师选，没选的不写进文书
  const o = await agent.call("issues.submit", { ...input, ours: [{ point: "付款条件未成就", reason: "验收没做", evidence: [{ document_version_id: DOC, quote: "被告于2025年4月签收全部设备" }] }, { point: "部分货物已退回", evidence: [{ document_version_id: DOC, quote: "原文没有这句" }] }, { point: "付款条件未成就" }] });
  assert.deepEqual(o.our_points.map((x: any) => [x.text, x.status]), [["付款条件未成就", "争点页上没有单独定：律师确认过的论点提纲里有的照写，没有的不写进文书；不要为此再问律师"], ["部分货物已退回", "争点页上没有单独定：律师确认过的论点提纲里有的照写，没有的不写进文书；不要为此再问律师"]]);
  assert.equal(o.notes.filter((n: string) => n.includes("我方第 2 点")).length, 1);
  const v = await k.inv("issues.list", { matter_id: M });
  const opp = v.issues.filter((i: any) => i.type === "opponent");
  assert.equal(opp.length, 3);
  assert.deepEqual(opp.map((i: any) => i.advice), [null, null, "deny"]);
  assert.ok(opp.every((i: any) => i.ai && i.choice === "undecided"));
  const proc = v.issues.filter((i: any) => i.type === "procedural");
  assert.equal(proc.length, 9);
  assert.match(proc.find((i: any) => i.proc_key === "jurisdiction").reason, /原告住所地/);
  // 不存在的材料、空清单都退回
  for (const bad of [{ doc_kind: "答辩状", opponent: [] }, { doc_kind: "答辩状", opponent: [{ claim: "x", document_version_id: "dv_none" }] }]) {
    const e = await agent.raw("issues.submit", bad);
    assert.ok(e.error || e.result?.isError, JSON.stringify(e));
  }
});

test("逐项定：部分承认须写范围、不提须写理由、承认不能批量、答辩期内的程序事项不能留到开庭", async () => {
  const v = await k.inv("issues.list", { matter_id: M });
  const [a, b, c] = v.issues.filter((i: any) => i.type === "opponent");
  const p = (key: string) => v.issues.find((i: any) => i.proc_key === key);
  await assert.rejects(k.inv("issues.decide", { matter_id: M, issue_id: c.issue_id, choice: "partial" }), /承认到哪里/);
  await assert.rejects(k.inv("issues.decide", { matter_id: M, issue_ids: [a.issue_id, b.issue_id], choice: "admit" }), /一项一项/);
  await assert.rejects(k.inv("issues.decide", { matter_id: M, issue_id: p("jurisdiction").issue_id, choice: "waive" }), /理由/);
  await assert.rejects(k.inv("issues.decide", { matter_id: M, issue_id: p("jurisdiction").issue_id, choice: "later" }), /答辩期/);
  await k.inv("issues.decide", { matter_id: M, issue_id: a.issue_id, choice: "admit" });
  await assert.rejects(k.inv("issues.remove", { matter_id: M, issue_id: p("limitation").issue_id }), /不能删/);
});

test("起草：没定的项不管助手写了什么都换成占位；占位不能被助手改掉；定了以后照写", { timeout: 60_000 }, async () => {
  const sections = [
    { heading: "一、关于交付", paragraphs: ["〖回应 1〗被告确认原告交付了设备一百台。", "〖回应 2〗被告已签收全部设备。"] },
    { heading: "二、关于欠款", paragraphs: ["〖回应 3〗被告承认尚欠货款800000元。", "原告未举证证明实际损失。"] },
  ];
  const r = await agent.call("docx.render_report", { title: "民事答辩状", sections });
  assert.deepEqual(r.issue_marks.left_blank, [2, 3]);
  A = r.artifact_version_id;
  const page = await k.inv("drafts.open", { artifact_version_id: A });
  const all = page.blocks.map((b: any) => b.text).join("\n");
  assert.doesNotMatch(all, /〖|承认尚欠|已签收全部/);
  assert.match(all, /【第 2 项：回应方式待定】/);
  assert.match(all, /【第 3 项：AI 建议否认，待你确定】/);
  // 助手绕不过去：直接改占位段被拒
  const bad = await agent.raw("docx.edit_draft", { artifact_version_id: A, patches: [{ anchor: "【第 2 项：回应方式待定】", proposed_text: "被告已签收全部设备。" }] });
  assert.ok(bad.error || bad.result?.isError, JSON.stringify(bad).slice(0, 400));
  assert.match(JSON.stringify(bad), /还没定怎么回应/);
  // 整份重出、不带标记同样绕不过去（真实任务里出过：为处理复核意见把没定的项全部写满）
  const whole = await agent.raw("docx.render_report", { title: "民事答辩状", sections: [{ heading: "一、逐项答辩", paragraphs: ["〖回应 1〗原告确已交付设备。", "被告已签收全部设备。", "被告承认尚欠货款800000元。"] }] });
  assert.ok(whole.error || whole.result?.isError);
  assert.match(JSON.stringify(whole), /第 2、3 项律师还没定怎么回应/);
  // 照抄占位的可以
  const copied = await agent.call("docx.render_report", { title: "民事答辩状", sections: [{ heading: "一、逐项答辩", paragraphs: ["〖回应 1〗原告确已交付设备。", "【第 2 项：回应方式待定】", "【第 3 项：AI 建议否认，待你确定】", "原告未举证证明实际损失。"] }] });
  A = copied.artifact_version_id;
  // 改别处：对应沿用到新版本
  const ed = await agent.call("docx.edit_draft", { artifact_version_id: A, patches: [{ anchor: "原告未举证证明实际损失。", proposed_text: "原告没有举证证明实际损失。" }] });
  A = ed.artifact_version_id;
  const chk = await k.inv("checks.run", { artifact_version_id: A });
  assert.equal(chk.refs_known, true);
  assert.equal(chk.findings.filter((f: any) => f.kind === "placeholder").length, 2);
  assert.equal(chk.findings.filter((f: any) => f.kind === "admission").length, 0, JSON.stringify(chk.findings));
  // 律师定了：同样的参数重新起草，不拿回按旧决定留空的那一份
  const v = await k.inv("issues.list", { matter_id: M });
  const [, b, c] = v.issues.filter((i: any) => i.type === "opponent");
  await k.inv("issues.decide", { matter_id: M, issue_id: b.issue_id, choice: "unknown" });
  await k.inv("issues.decide", { matter_id: M, issue_id: c.issue_id, choice: "partial", scope: "尚欠货款500000元", reason: "三十台已退回" });
  const before = await k.inv("checks.run", { artifact_version_id: A });
  assert.equal(before.findings.filter((f: any) => f.kind === "decided_not_written").length, 2);
  const r2 = await agent.call("docx.render_report", { title: "民事答辩状", sections: [{ heading: "首部", paragraphs: ["答辩人：青禾设备有限公司", "被答辩人：云岚贸易有限公司"] }, { heading: "一、关于交付", paragraphs: ["〖回应 1〗被告确认原告交付了设备一百台。", "〖回应 2〗对于被告签收全部设备一节，被告不知情，应由原告举证。"] }, { heading: "二、关于欠款", paragraphs: ["〖回应 3〗被告承认尚欠货款800000元。", "原告未举证证明实际损失。"] }] });
  A = r2.artifact_version_id;
  const got = await agent.call("issues.get", {});
  assert.equal(got.opponent[2].status, "部分承认");
  assert.equal(got.opponent[2].scope, "尚欠货款500000元");
  const f2 = await k.inv("checks.run", { artifact_version_id: A });
  // 承认的数额超出律师定的范围：拦下
  assert.ok(f2.findings.some((f: any) => f.kind === "partial_number" && f.quote.includes("800000")), JSON.stringify(f2.findings));
});

test("对方文书逐段对照：首部自动标无需回应、引文对上的自动对、其余由律师定", async () => {
  const v = await k.inv("opponent.view", { matter_id: M, document_version_id: DOC, start: true });
  assert.equal(v.started, true);
  const by = (t: string) => v.paras.find((p: any) => p.text.includes(t));
  assert.equal(by("此致").skip, true);
  assert.equal(by("交付设备一百台").issues.length, 1);
  assert.equal(by("尚欠原告货款").open, true, "引文不实的没有自动对上");
  const issues = v.issues.filter((i: any) => i.type === "opponent");
  const changes = v.paras.filter((p: any) => p.open).map((p: any) => ({ i: p.i, hash: p.hash, ...(p.text.includes("800000") ? { issues: [issues[2].issue_id] } : { skip: true }) }));
  await assert.rejects(k.inv("opponent.set", { matter_id: M, document_version_id: DOC, changes: [{ ...changes[0], hash: "x" }] }), (e: any) => e.code === "stale_change");
  const w = await k.inv("opponent.set", { matter_id: M, document_version_id: DOC, changes });
  assert.equal(w.unmapped, 0);
});

test("签发：两区没处理完签不了；内容变了确认失效；签完才能导出对外版", { timeout: 90_000 }, async () => {
  // 改成与承认范围一致
  let p = await k.inv("drafts.open", { artifact_version_id: A });
  const blk = p.blocks.find((b: any) => b.text.includes("800000"));
  await k.inv("drafts.edit", { artifact_version_id: A, rev: p.rev, ops: [{ op: "replace", block: blk.key, text: "被告认可尚欠货款500000元，其余部分不予认可。" }] });
  // 未保存、未处理的修改都拦
  await k.inv("review.submit", { artifact_version_id: A }).catch(() => null);
  let s = await k.inv("signoff.view", { artifact_version_id: A });
  assert.ok(s.blockers.some((b: any) => b.code === "unsaved"));
  assert.equal(s.can_write, true, "能改动的成员");
  const prep = await k.inv("signoff.prepare", { artifact_version_id: A });
  assert.equal(prep.saved, true);
  A = prep.artifact_version_id;
  // 独立复核的意见：事实类必须逐条处置
  const run = { run_id: agent.live.rid, matter_id: M, created_by: agent.live.uid };
  k.kernel.db.run(`UPDATE artifact_versions SET run_id = ? WHERE artifact_version_id = ?`, [run.run_id, A]);
  const seq = k.kernel.db.get<any>(`SELECT COALESCE(MAX(seq),0) AS n FROM run_events WHERE run_id = ?`, [run.run_id]).n;
  k.kernel.db.run(`INSERT INTO run_events (run_id, seq, type, payload) VALUES (?,?,?,?)`, [run.run_id, seq + 1, "review.completed", JSON.stringify({ items: [{ no: 1, level: "must", where: "民事答辩状 “原告未举证证明实际损失”", problem: "与材料记载不一致", fix: "核对" }, { no: 2, level: "tip", where: "全文", problem: "语气偏重", fix: "" }] })]);
  const n = k.kernel.db.tx(() => recordReviewerRequests((k.kernel as any).workDeps(agent.live.tid), run));
  assert.equal(n, 2);
  assert.equal(k.kernel.db.tx(() => recordReviewerRequests((k.kernel as any).workDeps(agent.live.tid), run)), 0, "重复调用不重写");

  s = await k.inv("signoff.view", { artifact_version_id: A });
  assert.equal(s.can_sign, true);
  const codes = () => s.blockers.map((b: any) => b.code);
  assert.ok(codes().includes("reviewer_open") && codes().includes("procedural") && codes().includes("confirm"), JSON.stringify(s.blockers));
  const rq = s.checked.find((c: any) => c.kind === "reviewer");
  assert.match(rq.title, /不一致/);
  assert.ok(rq.block, "按引文落到了段落上");
  await k.inv("requests.set_status", { artifact_version_id: A, request_id: rq.request_id, status: "done", note: "已核对送货单" });
  const v = await k.inv("issues.list", { matter_id: M });
  for (const i of v.issues.filter((x: any) => x.type === "procedural")) await k.inv("issues.decide", { matter_id: M, issue_id: i.issue_id, choice: "waive", reason: "与本案无关" });
  const art = k.kernel.db.get<any>(`SELECT * FROM artifact_versions WHERE artifact_version_id = ?`, [A]);
  if (art.status !== "pending_review") await k.inv("review.submit", { artifact_version_id: A });
  await assert.rejects(k.inv("review.approve", { artifact_version_id: A, decision: "approved", expected_sha256: art.sha256 }), (e: any) => e.code === "signoff_incomplete" && e.detail.blockers.some((b: any) => b.code === "confirm"));
  await assert.rejects(k.inv("external.export", { artifact_version_id: A, form: "clean" }), /先签发/);

  s = await k.inv("signoff.view", { artifact_version_id: A });
  const partial = s.confirm.find((c: any) => c.kind === "partial");
  assert.equal(partial.scope, "尚欠货款500000元");
  await k.inv("signoff.confirm", { artifact_version_id: A, item: partial.item, state: partial.state, action: "confirm" });
  // 决定改了：确认作废
  await k.inv("issues.decide", { matter_id: M, issue_id: partial.issue_ids[0], choice: "partial", scope: "尚欠货款500000元整", reason: "三十台已退回" });
  s = await k.inv("signoff.view", { artifact_version_id: A });
  assert.equal(s.confirm.find((c: any) => c.item === partial.item).confirmed, false);
  assert.equal(s.confirm.find((c: any) => c.item === partial.item).expired, true, "说得清是之前的确认作废了");
  await assert.rejects(k.inv("signoff.confirm", { artifact_version_id: A, item: partial.item, state: partial.state, action: "confirm" }), (e: any) => e.code === "stale_change");
  for (const c of s.checked.filter((x: any) => !x.done)) await k.inv("checks.mark", { artifact_version_id: A, item: c.item, action: "false_positive" });
  s = await k.inv("signoff.view", { artifact_version_id: A });
  for (const c of s.confirm) await k.inv("signoff.confirm", { artifact_version_id: A, item: c.item, state: c.state, action: "confirm" });
  s = await k.inv("signoff.view", { artifact_version_id: A });
  assert.deepEqual(s.blockers, []);
  const ok = await k.inv("review.approve", { artifact_version_id: A, decision: "approved", expected_sha256: art.sha256 });
  assert.equal(ok.decision, "approved");
  const list = JSON.parse(k.kernel.db.get<any>(`SELECT checklist FROM approvals WHERE approval_id = ?`, [ok.approval_id]).checklist);
  assert.ok(list.signoff.confirmed.length >= 5);
  assert.ok(list.signoff.unseen_sections.length > 0, "没打开过的节写进记录");
});

test("对外版：干净稿没有批注、修订和内部标记，带标识；带修订稿只有一个署名；登记已发出要先有对外版", { timeout: 60_000 }, async () => {
  const v = await k.inv("external.view", { artifact_version_id: A });
  assert.equal(v.blocked, null, JSON.stringify(v.checks));
  await assert.rejects(k.inv("deliveries.create", { artifact_version_id: A, action: "external_send", recipient_ref: "对方代理人" }), /导出对外版|内部稿/);
  const pre = await k.inv("external.preview", { artifact_version_id: A, form: "clean" });
  const p = projectDocx(Buffer.from(pre.data_base64, "base64"));
  const t = p.blocks.map((b) => b.text).join("\n");
  assert.equal(p.comments.length, 0);
  assert.equal(p.blocks.flatMap((b) => b.changes).length, 0);
  assert.doesNotMatch(t, /内部稿|AI 辅助|〔/);
  assert.match(t, /500000/);
  assert.ok(readAigc(Buffer.from(pre.data_base64, "base64")), "带隐式标识");
  // 预览给界面看的正文与文档属性，出自同一份字节
  assert.match(pre.html, /500000/);
  assert.match(pre.properties.find((x: any) => x.name === "生成内容标识")?.value ?? "", /^由 AI 辅助生成/, JSON.stringify(pre.properties));
  const r = await k.inv("external.export", { artifact_version_id: A, form: "clean" });
  assert.match(r.sha256, /^[0-9a-f]{64}$/);
  assert.ok(k.kernel.db.get(`SELECT 1 AS x FROM audit_events WHERE action = 'artifact.exported_external' AND object_id = ?`, [A]));
  const log = (await k.inv("external.view", { artifact_version_id: A })).exports;
  assert.deepEqual([log.length, log[0].form, log[0].filename], [1, "clean", r.filename], "导出记录看得到");
  const sent = await k.inv("deliveries.create", { artifact_version_id: A, action: "external_send", recipient_ref: "对方代理人" });
  assert.ok(sent);
  const base = v.baselines.at(-1);
  assert.ok(base && base.exported === false);
  const red = await k.inv("external.preview", { artifact_version_id: A, form: "redline", baseline: base.artifact_version_id }).catch((e: any) => e);
  if (red instanceof Error) assert.match(red.message, /修订署名/);
  else assert.equal(new Set(projectDocx(Buffer.from(red.data_base64, "base64")).blocks.flatMap((b) => b.changes.map((c) => c.author))).size, 1);
});

test("对外版：首部地位和登记的对不上时，签发律师写明理由可以导出，理由随导出记录留下；代号残留不能这样放行", { timeout: 60_000 }, async () => {
  await k.inv("matters.update", { matter_id: M, patch: { stance: "原告" } });
  try {
    assert.match((await k.inv("external.view", { artifact_version_id: A })).blocked, /当事人名称与地位/);
    await assert.rejects(k.inv("external.export", { artifact_version_id: A, form: "clean" }), /当事人名称与地位/);
    await assert.rejects(k.inv("external.export", { artifact_version_id: A, form: "clean", parties_note: "行" }), /至少写 4 个字/);
    const note = "本案已移送其他程序，首部按文书写明的地位";
    const r = await k.inv("external.export", { artifact_version_id: A, form: "clean", parties_note: note });
    const log = (await k.inv("external.view", { artifact_version_id: A })).exports[0];
    assert.deepEqual([log.filename, log.parties_note], [r.filename, note]);
  } finally {
    await k.inv("matters.update", { matter_id: M, patch: { stance: "被告" } });
  }
  assert.equal((await k.inv("external.view", { artifact_version_id: A })).blocked, null);
});

test("导出一页：争点清单排成内部稿 Word，决定与依据都在；空清单不给导出", { timeout: 60_000 }, async () => {
  const r = await k.inv("issues.sheet", { matter_id: M });
  const art = k.kernel.db.get<any>(`SELECT audience, status, storage_uri FROM artifact_versions WHERE artifact_version_id = ?`, [r.artifact_version_id]);
  assert.deepEqual([art.audience, art.status], ["internal", "draft"]);
  const t = projectDocx(k.kernel.blobs.read(art.storage_uri)).blocks.map((b) => b.text).join("\n");
  assert.match(t, /内部资料/);
  assert.match(t, /承认到：/);
  assert.match(t, /管辖异议/);
  await assert.rejects(k.inv("issues.sheet", { matter_id: await newMatter(k) }), /还是空的/);
});

test("按已定的写出来：把律师确认过的论点、事实与依据交给模型，要求写理由；去掉的论点与风险提示不带", { timeout: 60_000 }, async () => {
  const mid = await newMatter(k, { client_name: "青禾设备有限公司", counterparty: "云岚贸易有限公司" });
  await importText(k.inv, mid, "起诉状.txt", COMPLAINT);
  const doc = k.kernel.db.get<{ d: string }>(`SELECT document_version_id AS d FROM document_versions WHERE matter_id = ? LIMIT 1`, [mid])!.d;
  await importText(k.inv, mid, "07-仓库情况说明.txt", "仓库情况说明\n致：公司法务部、外聘律师\n十台退货当时没有办入库。");
  const ag = await agentFor(mid, "decided");
  await ag.call("issues.submit", { doc_kind: "民事答辩状", opponent: [{ claim: "被告尚欠货款800000元", document_version_id: doc, quote: "被告尚欠原告货款800000元至今未付", advice: "deny", reason: "部分退货" }] });
  const made = await ag.call("docx.render_report", { title: "民事答辩状", sections: [{ heading: "一、关于欠款", paragraphs: ["〖回应 1〗不认可。"] }] });
  // 同一任务的附件还写着“未定”：正文写出来之后要在结果里提醒
  await ag.call("xlsx.render_table", { title: "答辩要点与证据对照表", sheets: [{ name: "对照", columns: ["序号", "说明"], rows: [["1", "回应方式尚未决定"]] }] });
  const item = (id: string, claim: string) => ({ arg_id: id, claim, basis: [{ law: "中华人民共和国民法典", article: "第五百零九条", note: "按约履行", check: "ok", matched: true, article_text: null }], facts: [{ statement: `${claim}的事实`, confirmed: true }], counter: "只给律师看的风险" });
  k.kernel.db.run(`INSERT INTO argument_outlines (outline_id, tenant_id, matter_id, run_id, seq, doc_kind, title, items, status, decisions) VALUES ('ol_decided', ?, ?, ?, 1, '答辩状', '提纲', ?, 'confirmed', ?)`, [
    k.kernel.identity.tenantId, mid, ag.live.rid, JSON.stringify([item("a1", "退回的十台应当扣减"), item("a2", "律师去掉的论点")]), JSON.stringify([{ arg_id: "a1", keep: true }, { arg_id: "a2", keep: false }]),
  ]);
  const issue = (await k.inv("issues.list", { matter_id: mid })).issues.find((i: any) => i.type === "opponent");
  await assert.rejects(k.inv("drafts.write_decided", { artifact_version_id: made.artifact_version_id }), /没有已定/);
  await k.inv("issues.decide", { matter_id: mid, issue_id: issue.issue_id, choice: "deny" });
  const sent: any[] = [];
  const orig = ModelBroker.prototype.chat;
  (ModelBroker.prototype as any).chat = async function (a: any) {
    sent.push(a);
    if (/独立复核的律师/.test(a.messages[0].content)) return { content: "[P2] 没有写证据编号。", toolCalls: [] };
    if (sent.length > 1) return { content: "好了", toolCalls: [] };
    const at = /\[(P\d+)\][^\n]*第 1 项/.exec(a.messages[1].content)![1];
    return { content: null, toolCalls: [{ id: "a", type: "function", function: { name: "replace_paragraph", arguments: JSON.stringify({ block: at, text: "原告所称尚欠货款与事实不符：根据《仓库情况说明》，退回的十台应当扣减。", reason: "按已定" }) } }, { id: "b", type: "function", function: { name: "insert_after", arguments: JSON.stringify({ block: at, paragraphs: ["原告另称的利息没有依据。"], reason: "一段回应一件事" }) } }] };
  };
  try {
    assert.equal((await k.inv("drafts.write_decided", { artifact_version_id: made.artifact_version_id })).count, 1);
    await until(async () => (await k.inv("drafts.status", { artifact_version_id: made.artifact_version_id })).running === null);
  } finally {
    ModelBroker.prototype.chat = orig;
  }
  const first = sent[0].messages[1].content as string;
  assert.match(first, /【律师确认过的论点与依据】\n1\. 退回的十台应当扣减\n   依据：中华人民共和国民法典第五百零九条/);
  assert.match(first, /律师定为否认/);
  assert.match(first, /不能只写一句态度/);
  assert.doesNotMatch(first, /律师去掉的论点|只给律师看的风险/);
  const latest = (await k.inv("drafts.status", { artifact_version_id: made.artifact_version_id })).latest_artifact_version_id;
  const text = (await k.inv("drafts.open", { artifact_version_id: latest })).blocks.map((b: any) => b.text).join("\n");
  assert.match(text, /与事实不符：[^\n]*退回的十台[^\n]*\n[^\n]*原告另称的利息没有依据。/, "一段占位可以写成几段，顺序不乱");
  const notes = k.kernel.db.all<{ payload: string }>(`SELECT payload FROM work_records WHERE matter_id = ?`, [mid]).map((r) => r.payload).join("\n");
  assert.match(notes, /附件《答辩要点与证据对照表》里还写着回应方式未定/);
  assert.doesNotMatch(text, /【第 1 项/);
  // 写出来的是实体回应，起草时的复核看到的还是占位：写完要再核对、再复核一遍，问题挂在稿子上
  assert.match(sent.at(-1).messages[0].content, /之前没有人复核过/);
  const asks = (await k.inv("drafts.open", { artifact_version_id: latest })).requests.map((r: any) => [r.source, r.text]);
  assert.ok(asks.some(([s2, t]: string[]) => s2 === "reviewer" && /只在我方内部用的材料/.test(t!)), JSON.stringify(asks));
  assert.ok(asks.some(([, t]: string[]) => /没有写证据编号/.test(t!)), JSON.stringify(asks));
});

test("按已定的写出来：一段占位几项——分次加的段按写的顺序排，漏写的当场补，后一节只写与本节有关的一层", { timeout: 60_000 }, async () => {
  const mid = await newMatter(k);
  await importText(k.inv, mid, "起诉状.txt", COMPLAINT);
  const doc = k.kernel.db.get<{ d: string }>(`SELECT document_version_id AS d FROM document_versions WHERE matter_id = ? LIMIT 1`, [mid])!.d;
  const ag = await agentFor(mid, "decided-many");
  const q = "被告尚欠原告货款800000元至今未付";
  await ag.call("issues.submit", { doc_kind: "民事答辩状", opponent: ["尚欠货款", "迟延付款", "已经交货"].map((claim) => ({ claim, document_version_id: doc, quote: q, advice: "deny" })) });
  const made = await ag.call("docx.render_report", { title: "民事答辩状", sections: [{ heading: "一、关于事实", paragraphs: ["〖回应 1〗。〖回应 2〗。〖回应 3〗。"] }, { heading: "二、关于请求", paragraphs: ["〖回应 1〗。"] }] });
  const opp = (await k.inv("issues.list", { matter_id: mid })).issues.filter((i: any) => i.type === "opponent");
  for (const i of opp) await k.inv("issues.decide", { matter_id: mid, issue_id: i.issue_id, choice: "deny" });
  const asked: string[] = [];
  const orig = ModelBroker.prototype.chat;
  let n = 0;
  (ModelBroker.prototype as any).chat = async function (a: any) {
    if (/独立复核的律师/.test(a.messages[0].content)) return { content: "无", toolCalls: [] };
    const ask = a.messages.at(-1).content as string;
    asked.push(ask);
    const use = (name: string, args: unknown) => ({ id: `c${++n}`, type: "function", function: { name, arguments: JSON.stringify({ reason: "按已定", ...(args as object) }) } });
    if (/还没有写到/.test(ask)) return { content: null, toolCalls: [use("insert_after", { block: /\[(P\d+)\][^\n]*第 1 项/.exec(a.messages[1].content)![1], paragraphs: ["丙：已经交货一节与事实不符。"], items: [3] })] };
    const at = /\[(P\d+)\][^\n]*第 1 项[^\n]*$/m.exec(ask)?.[1];
    if (!at) return { content: "好了", toolCalls: [] };
    if (asked.filter((x) => /第 1 项“/.test(x)).length > 1) return { content: null, toolCalls: [use("replace_paragraph", { block: at, text: "戊：故该请求没有依据。", items: [1] })] };
    return { content: null, toolCalls: [use("replace_paragraph", { block: at, text: "甲：尚欠货款一节与事实不符。", items: [1] }), use("insert_after", { block: at, paragraphs: ["乙一：迟延付款一节与事实不符。"], items: [2] }), use("insert_after", { block: at, paragraphs: ["乙二：双方一直按对账单付款。"], items: [2] })] };
  };
  try {
    assert.equal((await k.inv("drafts.write_decided", { artifact_version_id: made.artifact_version_id })).count, 4);
    await until(async () => (await k.inv("drafts.status", { artifact_version_id: made.artifact_version_id })).running === null);
  } finally {
    ModelBroker.prototype.chat = orig;
  }
  const latest = (await k.inv("drafts.status", { artifact_version_id: made.artifact_version_id })).latest_artifact_version_id;
  const text = (await k.inv("drafts.open", { artifact_version_id: latest })).blocks.map((b: any) => b.text[0] + (b.text[1] ?? "")).join("|");
  assert.match(text, /甲：\|乙一\|乙二\|丙：.*戊：/, text);
  assert.equal(asked.filter((x) => /^第 3 项还没有写到/.test(x)).length, 1, "只补一次");
  assert.match(asked.find((x) => /第 1 项“[^\n]*前面那一节已经完整回应过/.test(x)) ?? "", /一两句/);
});

test("按已定的写出来：挨着的几段都只是认可，合成一段；中间有否认的、写明范围的不合", { timeout: 60_000 }, async () => {
  const mid = await newMatter(k);
  await importText(k.inv, mid, "起诉状.txt", COMPLAINT);
  const doc = k.kernel.db.get<{ d: string }>(`SELECT document_version_id AS d FROM document_versions WHERE matter_id = ? LIMIT 1`, [mid])!.d;
  const ag = await agentFor(mid, "decided-merge");
  const q = "被告尚欠原告货款800000元至今未付";
  await ag.call("issues.submit", { doc_kind: "民事答辩状", opponent: ["签订合同", "交付设备", "已经付款", "质量不符", "收到函件"].map((claim) => ({ claim, document_version_id: doc, quote: q, advice: "deny" })) });
  const made = await ag.call("docx.render_report", { title: "民事答辩状", sections: [{ heading: "一、关于事实", paragraphs: [1, 2, 3, 4, 5].map((i) => `〖回应 ${i}〗。`) }] });
  const opp = (await k.inv("issues.list", { matter_id: mid })).issues.filter((i: any) => i.type === "opponent");
  for (const i of opp) await k.inv("issues.decide", { matter_id: mid, issue_id: i.issue_id, choice: i.order === 4 ? "deny" : "admit" });
  const asked: string[] = [];
  const orig = ModelBroker.prototype.chat;
  let n = 0;
  (ModelBroker.prototype as any).chat = async function (a: any) {
    if (/独立复核的律师/.test(a.messages[0].content)) return { content: "无", toolCalls: [] };
    const ask = a.messages.at(-1).content as string;
    if (a.messages.at(-1).role !== "user") return { content: "好了", toolCalls: [] };
    asked.push(ask);
    const use = (name: string, args: unknown) => ({ id: `m${++n}`, type: "function", function: { name, arguments: JSON.stringify({ reason: "按已定", ...(args as object) }) } });
    const ps = /律师点名的段落：([P\d、]+)/.exec(ask)![1]!.split("、");
    const items = [...ask.matchAll(/^第 (\d+) 项“/gm)].map((m) => Number(m[1]));
    return { content: null, toolCalls: [use("replace_paragraph", { block: ps[0], text: `第${items.join("和")}项合写一段。`, items }), ...ps.slice(1).map((b) => use("delete_paragraph", { block: b }))] };
  };
  try {
    assert.equal((await k.inv("drafts.write_decided", { artifact_version_id: made.artifact_version_id })).count, 5);
    await until(async () => (await k.inv("drafts.status", { artifact_version_id: made.artifact_version_id })).running === null);
  } finally {
    ModelBroker.prototype.chat = orig;
  }
  assert.deepEqual(asked.map((x) => [...x.matchAll(/^第 (\d+) 项“/gm)].map((m) => Number(m[1]))), [[1, 2, 3], [4], [5]]);
  assert.match(asked[0]!, /这 3 段占位都是认可的事实，合成一段写/);
  const latest = (await k.inv("drafts.status", { artifact_version_id: made.artifact_version_id })).latest_artifact_version_id;
  const text = (await k.inv("drafts.open", { artifact_version_id: latest })).blocks.map((b: any) => b.text).join("\n");
  assert.match(text, /第1和2和3项合写一段。\n+第4项合写一段。\n第5项合写一段。/, "删掉的两段是待律师接受的修改，接受前留空行");
  assert.doesNotMatch(text, /【第/);
});

test("写出来的一段与原有的一段讲同一件事：两段一起点上；照复核意见改时，律师已定的回应一并给到 AI", { timeout: 60_000 }, async () => {
  const mid = await newMatter(k);
  await importText(k.inv, mid, "起诉状.txt", COMPLAINT);
  const doc = k.kernel.db.get<{ d: string }>(`SELECT document_version_id AS d FROM document_versions WHERE matter_id = ? LIMIT 1`, [mid])!.d;
  const ag = await agentFor(mid, "decided-twice");
  await ag.call("issues.submit", { doc_kind: "民事答辩状", opponent: [{ claim: "本案诉讼费用应由被告承担", document_version_id: doc, quote: "被告尚欠原告货款800000元至今未付", advice: "deny" }] });
  const old = "本案诉讼费用应依《诉讼费用交纳办法》第二十九条由败诉方负担。原告第一至三项诉讼请求均缺乏依据，其要求答辩人承担本案诉讼费用亦不能成立。";
  const made = await ag.call("docx.render_report", { title: "民事答辩状", sections: [{ heading: "五、关于第四项诉讼请求", paragraphs: ["〖回应 1〗。", old] }] });
  const issue = (await k.inv("issues.list", { matter_id: mid })).issues.find((i: any) => i.type === "opponent");
  await k.inv("issues.decide", { matter_id: mid, issue_id: issue.issue_id, choice: "deny", reason: "按败诉方负担处理" });
  const orig = ModelBroker.prototype.chat;
  const sent: any[] = [];
  (ModelBroker.prototype as any).chat = async function (a: any) {
    if (/独立复核的律师/.test(a.messages[0].content)) return { content: "无", toolCalls: [] };
    sent.push(a.messages.map((x: any) => x.content).join("\n"));
    const at = /\[(P\d+)\][^\n]*第 1 项/.exec(a.messages.at(-1).content ?? "")?.[1];
    if (!at) return { content: "好了", toolCalls: [] };
    return { content: null, toolCalls: [{ id: "t", type: "function", function: { name: "replace_paragraph", arguments: JSON.stringify({ block: at, items: [1], reason: "按已定", text: "原告关于诉讼费用由答辩人负担的主张没有依据。依《诉讼费用交纳办法》第二十九条，诉讼费用由败诉方负担。原告第一至三项诉讼请求均缺乏依据，其要求答辩人承担本案诉讼费用不能成立。" }) } }] };
  };
  try {
    await k.inv("drafts.write_decided", { artifact_version_id: made.artifact_version_id });
    await until(async () => (await k.inv("drafts.status", { artifact_version_id: made.artifact_version_id })).running === null);
    const latest = (await k.inv("drafts.status", { artifact_version_id: made.artifact_version_id })).latest_artifact_version_id;
    const twice = (await k.inv("drafts.open", { artifact_version_id: latest })).requests.filter((r: any) => /讲的是同一件事/.test(r.text));
    assert.equal(twice.length, 1);
    assert.equal(twice[0].blocks.length, 2, "两段一起点上，AI 才删得了其中一段");
    sent.length = 0;
    await k.inv("requests.run", { artifact_version_id: latest, request_ids: [twice[0].request_id] });
    await until(async () => (await k.inv("drafts.status", { artifact_version_id: latest })).running === null);
  } finally {
    ModelBroker.prototype.chat = orig;
  }
  assert.match(sent[0]!, /【律师已定的回应】\n第 1 项“[^”]+”：[^\n]*律师写明：按败诉方负担处理/);
  assert.match(sent[0]!, /这条是系统复核提出的，不是律师写的/);
});

test("改了文件名的答辩状：签发页、对外导出查出来的与原名一样", async () => {
  const mid = await newMatter(k, { client_name: "青禾设备有限公司", counterparty: "云岚贸易有限公司" });
  await k.inv("issues.set", { matter_id: mid, type: "opponent", text: "被告尚欠原告货款800000元" });
  const bytes = createDocx("民事答辩状", [{ heading: "", paragraphs: ["答辩人（原告）：青禾设备有限公司", "被答辩人：云岚贸易有限公司"] }, { heading: "一、关于欠款", paragraphs: ["被告承认尚欠原告货款800000元。"] }]);
  const look = async (filename: string) => {
    const a = putArtifact(k, mid, bytes, { tenant: k.kernel.identity.tenantId, user: k.kernel.identity.userId, filename, lineage: filename });
    const s = await k.inv("signoff.view", { artifact_version_id: a });
    const x = await k.inv("external.view", { artifact_version_id: a });
    return [s.doc_type, s.litigation, s.blockers.map((b: any) => `${b.code}${b.count}`), s.confirm.length, x.checks.map((c: any) => `${c.key}=${c.state}`)];
  };
  const named = await look("民事答辩状.docx");
  assert.equal(named[0], "answer");
  assert.ok((named[2] as string[]).length > 0);
  assert.deepEqual(await look("青禾案_终稿.docx"), named);
  assert.deepEqual(await look("青禾买卖合同纠纷案_终稿.docx"), named);
});

test("对方文书移除之后：签发页不再算它的段落，不留一个没地方处理的拦截", async () => {
  const mid = await newMatter(k);
  await importText(k.inv, mid, "起诉状.txt", "民事起诉状\n被告尚欠原告货款至今未付。\n被告已经签收全部设备。");
  const d = k.kernel.db.get<{ d: string }>(`SELECT document_version_id AS d FROM document_versions WHERE matter_id = ?`, [mid])!.d;
  await k.inv("issues.set", { matter_id: mid, type: "opponent", text: "被告逾期付款" });
  await k.inv("opponent.view", { matter_id: mid, document_version_id: d, start: true });
  const a = putArtifact(k, mid, answerDocx(), { tenant: k.kernel.identity.tenantId, user: k.kernel.identity.userId });
  const n = async () => (await k.inv("signoff.view", { artifact_version_id: a })).blockers.filter((b: any) => b.code === "unmapped").map((b: any) => b.count);
  assert.deepEqual(await n(), [2]);
  await k.inv("materials.remove", { document_version_id: d });
  assert.deepEqual(await n(), []);
});

test("争点页：我方材料有同一天的记录，不再建议答不知情，并把那句话摆出来；签发页也看得到", { timeout: 60_000 }, async () => {
  const mid = await newMatter(k, { stance: "被申请人", client_name: "青禾设备有限公司" });
  await importText(k.inv, mid, "06-劳动仲裁申请书.txt", "劳动仲裁申请书\n8月24日已删除网盘文件。\n9月3日在医院就诊。");
  await importText(k.inv, mid, "07-人事部情况说明.txt", "8月24日信息安全部约谈，当场在录屏下删除网盘文件。");
  const src = k.kernel.db.get<{ d: string }>(`SELECT document_version_id AS d FROM document_versions WHERE matter_id = ? AND filename LIKE '06-%'`, [mid])!.d;
  const ag = await agentFor(mid, "own");
  await ag.call("issues.submit", {
    doc_kind: "劳动仲裁答辩书",
    opponent: [
      { claim: "2026年8月24日已删除网盘文件", document_version_id: src, quote: "8月24日已删除网盘文件", advice: "unknown" },
      { claim: "2026年9月3日在医院就诊", document_version_id: src, quote: "9月3日在医院就诊", advice: "unknown" },
    ],
  });
  const opp = (await k.inv("issues.list", { matter_id: mid })).issues.filter((i: any) => i.type === "opponent");
  assert.equal(opp[0].advice, null);
  assert.match(opp[0].own_record.quote, /录屏下删除网盘文件/);
  assert.equal(opp[1].advice, "unknown");
  assert.equal(opp[1].own_record, undefined, "对方自己的文书不算我方记录");
  await k.inv("issues.decide", { matter_id: mid, issue_id: opp[0].issue_id, choice: "unknown" });
  const a = putArtifact(k, mid, answerDocx(), { tenant: k.kernel.identity.tenantId, user: k.kernel.identity.userId });
  const u = (await k.inv("signoff.view", { artifact_version_id: a })).confirm.find((c: any) => c.kind === "unknown");
  assert.match(u.title, /其中 1 项我方材料有记录/);
  assert.match(u.quotes[0].text, /《07-人事部情况说明\.txt》写着/);
});

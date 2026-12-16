/**
 * V55 成果页（B1a/B1b）：直接改字、逐处取舍、意见、AI 修改任务、版本、按节看过。
 * 全程走内核方法；模型用脚本化的离线提供方，断言的是内核做了什么，不是模型说了什么。
 */
process.env.ZR_MOCK_SCRIPT = "1";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { ModelBroker } from "@zr-legal/model-broker";
import { __setMockScriptForTests } from "../../model-broker/src/providers/mock.ts";
import { createDocx, projectDocx, sanitizeDocx } from "@zr-legal/docx-engine";
import { writeRecord } from "../src/services/work-records.ts";
import { blockHash, discardDraft } from "../src/services/doc-page.ts";
import { downloadArtifact, importText, makeKernel, type TestKernel } from "./helpers.ts";
import { answerDocx, blockWith, depsOf, newMatter, putArtifact, until } from "./v55-helpers.ts";
import { AI_REVISION_AUTHOR } from "../src/services/structured-patch.ts";

let k: TestKernel;
let M = "";
const who = { tenant: "ten_test-firm", user: "usr_test-firm_test-lawyer" };
before(async () => {
  k = await makeKernel();
  M = await newMatter(k);
});
after(async () => {
  __setMockScriptForTests(null);
  await k.kernel.close();
});
const open = (id: string) => k.inv("drafts.open", { artifact_version_id: id });
const call = (name: string, args: unknown, id = "c1") => ({ toolCalls: [{ id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } }] });
/** 等修改任务跑完，返回最新版页面。 */
async function settle(id: string): Promise<any> {
  await until(async () => (await k.inv("drafts.status", { artifact_version_id: id })).running === null);
  return open((await k.inv("drafts.status", { artifact_version_id: id })).latest_artifact_version_id);
}

test("直接改字：一次会话合成一个版本，署本人名，改动是原生修订；没有改动的会话不出版本", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t1" });
  let p = await open(A);
  assert.equal(p.rev, 0);
  assert.equal(p.editable, true);
  assert.deepEqual(p.sections.map((s: any) => s.title), ["首部", "一、关于付款条件", "二、关于违约金"]);
  const b = blockWith(p, "显然与事实不符");
  p = (await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: b.key, text: "原告主张已交付全部货物，与事实不符。" }] })).page;
  const e = blockWith(p, "与事实不符");
  assert.equal(e.key, b.key, "改字不换段落键");
  assert.deepEqual(e.changes.map((c: any) => [c.before, c.after, c.origin]), [["显然", "", "self"]]);
  // 拿旧修订号再写：整体不写
  await assert.rejects(k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: b.key, text: "x" }] }), (x: any) => x.code === "stale_change");
  p = (await k.inv("drafts.edit", { artifact_version_id: A, rev: p.rev, ops: [{ op: "insert_after", block: b.key, lines: ["送货单仅记载部分货物。"] }] })).page;
  const c = await k.inv("drafts.commit", { artifact_version_id: A });
  assert.equal(c.saved, true);
  const v2 = await open(c.artifact_version_id);
  assert.equal(v2.version, 2);
  assert.equal(blockWith(v2, "与事实不符").key, b.key, "新版本沿用段落键");
  const all = v2.blocks.flatMap((x: any) => x.changes);
  assert.equal(all.length, 2, "两处修改都在");
  assert.ok(all.every((x: any) => x.origin === "self"));
  // 旧版本不能再改；空会话不出版本
  await assert.rejects(k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: b.key, text: "y" }] }), (x: any) => x.code === "stale_baseline" && x.detail.latest_artifact_version_id === c.artifact_version_id);
  assert.equal((await k.inv("drafts.commit", { artifact_version_id: c.artifact_version_id })).saved, false);
  // 改回原文：修改消失，提交也不出版本
  const inv2 = blockWith(v2, "与事实不符");
  const back = await k.inv("drafts.resolve", { artifact_version_id: c.artifact_version_id, rev: 0, decisions: inv2.changes.map((x: any) => ({ id: x.id, action: "reject" })) });
  assert.match(blockWith(back.page, "与事实不符").text, /显然/);
  await k.inv("drafts.discard", { artifact_version_id: c.artifact_version_id });
});

test("AI 改意见点名的段：署 AI、逐处待确认；越界的改动不进正文、转成建议；一轮两条意见合成一个版本", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t2" });
  await importText(k.inv, M, "送货单.txt", "送货单编号 SH-0412，签收货物为合同约定数量的 60%。");
  const p = await open(A);
  const b1 = blockWith(p, "显然与事实不符");
  const b2 = blockWith(p, "未举证");
  const other = blockWith(p, "万分之五");
  const r1 = (await k.inv("requests.add", { artifact_version_id: A, blocks: [b1.key], text: "这里要引送货单编号，删掉“显然”" })).request_id;
  const r2 = (await k.inv("requests.add", { artifact_version_id: A, blocks: [b2.key], text: "补一句应由原告承担举证责任" })).request_id;
  const seen: any[] = [];
  __setMockScriptForTests((req) => {
    seen.push(req);
    const last = req.messages[req.messages.length - 1] as any;
    const text = String(last.content);
    const no = (key: string) => `P${p.blocks.findIndex((x: any) => x.key === key) + 1}`;
    if (last.role === "user" && text.includes("送货单编号")) return call("search_materials", { query: "送货单" });
    if (last.role === "tool" && text.includes("SH-0412")) return call("replace_paragraph", { block: no(b1.key), text: "原告主张已交付全部货物，与事实不符：送货单SH-0412仅记载60%。", reason: "按意见引送货单" });
    if (last.role === "tool" && text.startsWith("已写入") && seen.length === 3) return call("replace_paragraph", { block: no(other.key), text: "违约金过高。", reason: "顺手精简" });
    if (last.role === "tool" && text.includes("没有点名")) return { content: "已引用送货单编号。" };
    if (last.role === "user" && text.includes("举证责任")) return call("replace_paragraph", { block: no(b2.key), text: "原告未举证证明实际损失，应承担举证不能的后果。", reason: "按意见" });
    return { content: "已补充。" };
  });
  await k.inv("requests.run", { artifact_version_id: A, request_ids: [r1, r2] });
  const v = await settle(A);
  assert.equal(v.version, 2, "两条意见合成一个版本");
  const e1 = blockWith(v, "SH-0412");
  assert.ok(e1.changes.length >= 1 && e1.changes.every((c: any) => c.origin === "ai" && c.author === AI_REVISION_AUTHOR));
  assert.equal(blockWith(v, "万分之五").changes.length, 0, "没点名的段落没有动");
  assert.equal(v.suggestions.length, 1);
  assert.equal(v.suggestions[0].block, other.key);
  assert.deepEqual(v.requests.map((r: any) => r.status), ["done", "done"]);
  assert.ok(seen.every((r) => r.tools === undefined || r.tools.length === 5));
  // AI 的修改只能一处一处接受；全部拒绝可以
  const ids = v.blocks.flatMap((x: any) => x.changes.map((c: any) => c.id));
  assert.ok(ids.length >= 2);
  await assert.rejects(k.inv("drafts.resolve", { artifact_version_id: v.artifact_version_id, rev: 0, decisions: ids.map((id: string) => ({ id, action: "accept" })) }), /一处一处/);
  let q = (await k.inv("drafts.resolve", { artifact_version_id: v.artifact_version_id, rev: 0, decisions: [{ id: ids[0], action: "accept" }] })).page;
  // 采用建议：写成 AI 的修改，仍要律师确认
  q = (await k.inv("suggestions.use", { artifact_version_id: v.artifact_version_id, suggestion_id: v.suggestions[0].suggestion_id })).page;
  assert.equal(blockWith(q, "违约金过高").changes[0].origin, "ai");
  assert.equal(q.suggestions.length, 0);
  q = (await k.inv("drafts.resolve", { artifact_version_id: v.artifact_version_id, rev: q.rev, scope: { action: "reject", origin: "ai" } })).page;
  assert.equal(q.blocks.flatMap((x: any) => x.changes).length, 0);
  const c = await k.inv("drafts.commit", { artifact_version_id: v.artifact_version_id });
  // 处置记录留存：接受一处、拒绝其余
  const rec = k.kernel.db.all<{ payload: string }>(`SELECT payload FROM work_records WHERE kind = 'change.disposed' AND subject_id = ?`, [c.artifact_version_id]).map((r) => JSON.parse(r.payload).body.items).flat();
  assert.equal(rec.filter((x: any) => x.action === "accept").length, 1);
  assert.ok(rec.every((x: any) => x.origin === "ai"));
});

test("任务进行中律师自己改了被点名的段：以律师的为准，AI 的改法降为建议", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t3" });
  const p = await open(A);
  const b = blockWith(p, "未举证");
  const r = (await k.inv("requests.add", { artifact_version_id: A, blocks: [b.key], text: "写得更硬" })).request_id;
  let release!: () => void;
  const gate = new Promise<void>((x) => (release = x));
  const orig = (ModelBroker.prototype as any).chat;
  let n = 0;
  (ModelBroker.prototype as any).chat = async (args: any) => {
    n++;
    if (n === 1) {
      await gate;
      return { toolCalls: [{ id: "x", type: "function", function: { name: "replace_paragraph", arguments: JSON.stringify({ block: `P${p.blocks.findIndex((y: any) => y.key === b.key) + 1}`, text: "AI 的写法。", reason: "更硬" }) } }], content: null };
    }
    return { content: "好了", toolCalls: [] };
  };
  try {
    await k.inv("requests.run", { artifact_version_id: A, request_ids: [r] });
    const st = await k.inv("drafts.open", { artifact_version_id: A });
    assert.equal(st.running.request_id, r);
    await assert.rejects(k.inv("drafts.commit", { artifact_version_id: A }), (x: any) => x.code === "conflict");
    await k.inv("drafts.edit", { artifact_version_id: A, rev: st.rev, ops: [{ op: "replace", block: b.key, text: "原告未就实际损失举证。" }] });
    release();
    await until(async () => (await k.inv("drafts.status", { artifact_version_id: A })).running === null);
  } finally {
    (ModelBroker.prototype as any).chat = orig;
  }
  const q = await open(A);
  assert.equal(q.dirty, true, "律师也在改：留在这次编辑会话里，不抢着合成版本");
  assert.equal(blockWith(q, "未就实际损失举证").changes.every((c: any) => c.origin === "self"), true);
  assert.equal(q.suggestions.length, 1);
  assert.equal(q.requests.find((x: any) => x.request_id === r).status, "open", "没按这条意见改成，意见仍未处理");
});

test("新写进来的数额、法条在原稿和材料里都没有：自动做一次针对性复核，意见挂在那一段", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t4" });
  const p = await open(A);
  const b = blockWith(p, "万分之五");
  const no = `P${p.blocks.findIndex((x: any) => x.key === b.key) + 1}`;
  const r = (await k.inv("requests.add", { artifact_version_id: A, blocks: [b.key], text: "补上依据" })).request_id;
  let reviewed = 0;
  __setMockScriptForTests((req) => {
    if (String((req.messages[0] as any).content).includes("独立复核")) {
      reviewed++;
      return { content: `[${no}] “38万元”在材料里找不到出处` };
    }
    return (req.messages[req.messages.length - 1] as any).role === "user" ? call("replace_paragraph", { block: no, text: "违约金按日万分之五计算，已达38万元，约定标准过高，应予调减。", reason: "补数额" }) : { content: "已改" };
  });
  await k.inv("requests.run", { artifact_version_id: A, request_ids: [r] });
  const v = await settle(A);
  assert.equal(reviewed, 1);
  const f = v.requests.find((x: any) => x.source === "reviewer");
  assert.equal(f.status, "open");
  assert.deepEqual(f.blocks, [b.key]);
  assert.match(f.text, /38万元/);
});

test("停止任务：在途请求中止，意见留在未处理，工作副本不留“正在改”", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t5" });
  const p = await open(A);
  const r = (await k.inv("requests.add", { artifact_version_id: A, blocks: [blockWith(p, "未举证").key], text: "改" })).request_id;
  const orig = (ModelBroker.prototype as any).chat;
  (ModelBroker.prototype as any).chat = (args: any) => new Promise((_r, rej) => args.signal.addEventListener("abort", () => rej(new Error("aborted"))));
  try {
    await k.inv("requests.run", { artifact_version_id: A, request_ids: [r] });
    assert.equal((await k.inv("requests.stop", { artifact_version_id: A })).stopped, true);
    const v = await settle(A);
    assert.equal(v.version, 1);
    assert.equal(v.requests[0].status, "open");
    assert.match(v.requests[0].note, /已停止/);
  } finally {
    (ModelBroker.prototype as any).chat = orig;
  }
});

test("停止任务：已经改了几处才停下的，写明改了几处，意见仍未处理", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t5b" });
  const p = await open(A);
  const b = blockWith(p, "未举证");
  const no = `P${p.blocks.findIndex((x: any) => x.key === b.key) + 1}`;
  const r = (await k.inv("requests.add", { artifact_version_id: A, blocks: [b.key], text: "改" })).request_id;
  const orig = (ModelBroker.prototype as any).chat;
  let round = 0;
  (ModelBroker.prototype as any).chat = async (args: any) => {
    if (round++ === 0) return call("replace_paragraph", { block: no, text: "原告对此没有举证，应承担不利后果。", reason: "说清后果" });
    return new Promise((_r, rej) => args.signal.addEventListener("abort", () => rej(new Error("aborted"))));
  };
  try {
    await k.inv("requests.run", { artifact_version_id: A, request_ids: [r] });
    while (round < 2) await new Promise((x) => setTimeout(x, 10));
    await k.inv("requests.stop", { artifact_version_id: A });
    const v = await settle(A);
    assert.equal(v.requests[0].status, "open");
    assert.match(v.requests[0].note, /已停止。停下前改了 1 处/);
  } finally {
    (ModelBroker.prototype as any).chat = orig;
  }
});

test("四项依据没齐的事项不能让 AI 改，直接改字照常", async () => {
  const m2 = (await k.inv("matters.create", { title: "依据未齐（虚构）", stance: "被告" })).matter.matter_id;
  const A = putArtifact(k, m2, answerDocx(), { ...who, lineage: "t6" });
  const p = await open(A);
  const b = blockWith(p, "未举证");
  const r = (await k.inv("requests.add", { artifact_version_id: A, blocks: [b.key], text: "改" })).request_id;
  await assert.rejects(k.inv("requests.run", { artifact_version_id: A, request_ids: [r] }), /还没有记录 AI 使用依据/);
  assert.equal((await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: b.key, text: "原告没有举证。" }] })).noop, false);
});

test("外部来源与同名作者：对方文件里作者名与本人相同，不会被认成本人的修改", async () => {
  const me = (await open(putArtifact(k, M, answerDocx(), { ...who, lineage: "t7" }))).names[who.user];
  const { editBlockText } = await import("@zr-legal/docx-engine");
  const d = answerDocx();
  const i = projectDocx(d).blocks.find((b) => b.text.includes("未举证"))!.index;
  const A = putArtifact(k, M, editBlockText(d, i, "原告已举证证明实际损失。", { author: me }), { ...who, lineage: "t8" });
  let p = await open(A);
  assert.ok(blockWith(p, "已举证").changes.every((c: any) => c.origin === "external"));
  p = (await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: blockWith(p, "显然").key, text: "原告主张不实。" }] })).page;
  const mine = blockWith(p, "主张不实").changes[0];
  assert.equal(mine.origin, "self");
  assert.notEqual(mine.author, me);
  assert.ok(blockWith(p, "已举证").changes.every((c: any) => c.origin === "external"));
});

test("整版取舍：两个版本出自同一基准时提示并可择一，落选版本保留", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t9" });
  const p = await open(A);
  await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: blockWith(p, "显然").key, text: "甲改法。" }] });
  const B = (await k.inv("drafts.commit", { artifact_version_id: A })).artifact_version_id;
  // 同事在另一台电脑上也从第 1 版改出了一版（同步过来的形态：同一基准、另一个人）
  const row = k.kernel.db.get<any>(`SELECT * FROM artifact_versions WHERE artifact_version_id = ?`, [B])!;
  const C = "artv_rival00000000000000000001";
  k.kernel.db.run(`INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, baseline_id, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage) VALUES (?,?,?,NULL,?,?,?,?,'draft',?,?,?,'[]',?,?,?)`, [C, row.tenant_id, M, row.kind, row.version + 1, A, row.audience, row.filename, row.sha256, row.storage_uri, row.manifest, who.user, row.lineage]);
  const q = await open(C);
  assert.deepEqual(q.concurrent.map((x: any) => x.artifact_version_id).sort(), [B, C].sort());
  assert.equal((await open(B)).editable, true, "没取舍之前两版都能接着看和改");
  const made = (await k.inv("drafts.choose", { artifact_version_id: B })).artifact_version_id;
  const n = await open(made);
  assert.equal(n.concurrent.length, 0);
  assert.equal(n.latest_artifact_version_id, made);
  assert.ok(k.kernel.db.get(`SELECT 1 AS x FROM artifact_versions WHERE artifact_version_id = ?`, [C]), "落选版本还在");
  // 版本清单：谁保存的、怎么来的、哪一版没有采用
  assert.deepEqual(n.versions.map((x: any) => [x.version, x.unadopted, x.how]), [[1, false, null], [2, false, "draft.save"], [3, true, "draft.save"], [4, false, "draft.choose"]]);
});

test("各自连存了两版也认得出是两个版本；没合并之前不能签发", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t9c" });
  const child = (from: string): string => putArtifact(k, M, answerDocx(), { ...who, lineage: "t9c", baseline: from });
  const b2 = child(child(A));
  const c2 = child(child(A));
  assert.deepEqual((await open(c2)).concurrent.map((x: any) => x.artifact_version_id).sort(), [b2, c2].sort());
  const s = await k.inv("signoff.view", { artifact_version_id: c2 });
  assert.ok(s.blockers.some((b: any) => b.code === "concurrent"), JSON.stringify(s.blockers.map((b: any) => b.code)));
  const made = (await k.inv("drafts.choose", { artifact_version_id: c2 })).artifact_version_id;
  assert.equal((await k.inv("signoff.view", { artifact_version_id: made })).blockers.some((b: any) => b.code === "concurrent"), false);
});

test("存成新版本中途失败：工作副本和它的文件都还在，改的字不丢", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t9d" });
  const b = blockWith(await open(A), "显然");
  await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: b.key, text: "写了一半的话。" }] });
  const deps = { db: k.kernel.db, blobs: (k.kernel as any).blobs } as any;
  const uri = k.kernel.db.get<any>(`SELECT * FROM doc_drafts WHERE base_version_id = ?`, [A]);
  assert.ok(uri);
  assert.throws(() =>
    k.kernel.db.tx(() => {
      discardDraft(deps, A, who.user);
      throw new Error("后面的步骤失败了");
    }),
  );
  assert.equal(blockWith(await open(A), "写了一半").text, "写了一半的话。");
  // 嵌套失败：里层登记的删除作废，外层的照做
  const did: string[] = [];
  k.kernel.db.tx(() => {
    k.kernel.db.afterCommit(() => did.push("外"));
    try {
      k.kernel.db.tx(() => {
        k.kernel.db.afterCommit(() => did.push("里"));
        throw new Error("x");
      });
    } catch {}
    assert.deepEqual(did, []);
  });
  assert.deepEqual(did, ["外"]);
});

test("一次处理了很多处长修改：处理记录按大小分条写，照样能存成新版本", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t9e" });
  const long = (i: number): string => `第${i}处` + "长".repeat(3900);
  const b = blockWith(await open(A), "显然");
  await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: b.key, text: "改过。" }] });
  const items = Array.from({ length: 90 }, (_, i) => ({ block: `b${i}`, action: "accept", origin: "ai", author: "AI", before: "", after: long(i) }));
  k.kernel.db.run(`UPDATE doc_drafts SET touched = json_set(touched, '$.disposed', json(?)) WHERE base_version_id = ?`, [JSON.stringify(items), A]);
  const c = await k.inv("drafts.commit", { artifact_version_id: A });
  assert.equal(c.saved, true);
  const recs = k.kernel.db.all<{ p: string }>(`SELECT payload AS p FROM work_records WHERE kind = 'change.disposed' AND subject_id = ?`, [c.artifact_version_id]).map((r) => JSON.parse(r.p).body.items);
  assert.ok(recs.length > 1);
  assert.equal(recs.flat().length, 90);
});

test("采用建议也守占位：没定的项不能靠采用建议换掉；建议里的内部标记不进正文", async () => {
  const M2 = await newMatter(k);
  const id = await k.inv("issues.set", { matter_id: M2, type: "opponent", text: "原告主张已交货" });
  const issue = (await k.inv("issues.list", { matter_id: M2 })).issues.find((i: any) => i.type === "opponent");
  assert.ok(id && issue);
  const A = putArtifact(k, M2, createDocx("答辩状", [{ heading: "一、交货", paragraphs: ["【第 1 项：回应方式待定】", "另起一段。"] }]), { ...who, lineage: "t9f" });
  const p = await open(A);
  const add = (sid: string, has: string, text: string): void => {
    const b = blockWith(p, has);
    writeRecord(depsOf(k, who.tenant, who.user), { matterId: M2, kind: "suggestion.add", subjectId: sid, author: who.user, body: { artifact_version_id: A, request_id: null, block: b.key, op: "replace", text, reason: "建议", base_hash: blockHash(b.text) } });
  };
  add("wit_sg1", "回应方式待定", "被告认可已收货。");
  add("wit_sg2", "另起一段", "〖回应1〗另起的一段。");
  await assert.rejects(k.inv("suggestions.use", { artifact_version_id: A, suggestion_id: "wit_sg1" }), /还没定怎么回应/);
  const after = blockWith((await k.inv("suggestions.use", { artifact_version_id: A, suggestion_id: "wit_sg2" })).page, "另起").text;
  assert.doesNotMatch(after, /〖/);
});

test("两台电脑各加了一项、撞了项号：后加的往后排，不会互相盖住", async () => {
  const M3 = await newMatter(k);
  for (const [i, t] of ["甲主张", "乙主张"].entries()) writeRecord(depsOf(k, who.tenant, who.user), { matterId: M3, kind: "issue.set", subjectId: `wit_dup${i}`, author: who.user, body: { type: "opponent", order: 1, text: t, ai: false } });
  const list = (await k.inv("issues.list", { matter_id: M3 })).issues.filter((i: any) => i.type === "opponent");
  assert.deepEqual(list.map((i: any) => [i.order, i.text]), [[1, "甲主张"], [2, "乙主张"]]);
});

test("页面带上界面要说的话：不能改的原因、AI 不能用的原因、签发与退回", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t9b" });
  let p = await open(A);
  assert.deepEqual([p.can_write, p.read_only, p.ai_block, p.matter_title, p.team, p.closed, p.signed, p.returned], [true, null, null, "买卖合同纠纷（虚构）", false, false, null, null]);
  const put = (d: string, list: unknown) => k.kernel.db.run(`INSERT INTO approvals (approval_id, artifact_version_id, artifact_sha256, approver_id, decision, checklist) VALUES (?,?,?,?,?,?)`, [`apr_${d}_t9b`, A, "0".repeat(64), who.user, d, JSON.stringify(list)]);
  put("rejected", { return_note: "第二段再看一下" });
  p = await open(A);
  assert.equal(p.returned.note, "第二段再看一下");
  put("approved", {});
  k.kernel.db.run(`UPDATE artifact_versions SET status = 'approved' WHERE artifact_version_id = ?`, [A]);
  p = await open(A);
  assert.ok(p.signed.name && p.signed.at);
  assert.equal(p.returned, null);
  const closed = await newMatter(k);
  const B = putArtifact(k, closed, answerDocx(), { ...who, lineage: "t9c" });
  k.kernel.db.run(`UPDATE matters SET lifecycle = 'closed', model_endpoint = 'none' WHERE matter_id = ?`, [closed]);
  p = await open(B);
  assert.equal(p.can_write, false);
  assert.ok(p.read_only && p.closed && p.ai_block);
});

test("按节看过：累计满 5 秒算看过；改了这一节就要重看", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t10" });
  let p = await open(A);
  const s = p.sections[1];
  await k.inv("drafts.viewed", { artifact_version_id: A, items: [{ key: s.key, hash: s.hash, ms: 3000 }] });
  assert.equal((await open(A)).sections[1].seen, false);
  await k.inv("drafts.viewed", { artifact_version_id: A, items: [{ key: s.key, hash: s.hash, ms: 2500 }] });
  p = await open(A);
  assert.equal(p.sections[1].seen, true);
  p = (await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: blockWith(p, "显然").key, text: "原告主张不实。" }] })).page;
  assert.equal(p.sections[1].seen, false);
  assert.equal(p.sections[2].key.length > 0, true);
});

test("导出的版本接受全部后就是律师看到的文字；事项删除后记录与工作副本一并清掉", async () => {
  const m3 = await newMatter(k);
  const A = putArtifact(k, m3, answerDocx(), { ...who, lineage: "t11" });
  const p = await open(A);
  const r = await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: blockWith(p, "显然").key, text: "原告主张不实。" }] });
  const v = (await k.inv("drafts.commit", { artifact_version_id: A })).artifact_version_id;
  const got = projectDocx(sanitizeDocx(await downloadArtifact(k.inv, v)).docx).blocks.map((b) => b.text).filter(Boolean);
  for (const t of r.page.blocks.map((b: any) => b.text).filter(Boolean)) assert.ok(got.includes(t), t);
  await k.inv("requests.add", { artifact_version_id: v, blocks: [], text: "整份再紧一点" });
  await k.inv("drafts.edit", { artifact_version_id: v, rev: 0, ops: [{ op: "delete", block: blockWith(p, "未举证").key }] });
  const n = (t: string) => k.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t} WHERE matter_id = ?`, [m3])!.n;
  assert.ok(n("work_records") > 0 && n("doc_drafts") === 1);
  await k.inv("matters.close", { matter_id: m3 });
  await k.inv("matters.purge", { matter_id: m3, confirm_title: "买卖合同纠纷（虚构）", early: true, reason: "客户书面要求提前删除" });
  for (const t of ["work_records", "doc_drafts", "doc_block_keys", "section_views"]) assert.equal(n(t), 0, t);
});

test("整句改写、插段、删段混着来：每一段的身份跟着改动走，保存成版本后不变", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "t-keys" });
  let p = await open(A);
  const k1 = blockWith(p, "显然与事实不符").key;
  const k2 = blockWith(p, "按日万分之五").key;
  const k3 = blockWith(p, "未举证证明").key;
  p = (await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: k1, text: "设备一直没有到齐。" }, { op: "insert_after", block: k1, lines: ["甲段。", "乙段。"] }, { op: "delete", block: k2 }, { op: "replace", block: k3, text: "损失多少，对方说不清。" }] })).page;
  assert.equal(blockWith(p, "设备一直没有到齐").key, k1);
  assert.equal(blockWith(p, "按日万分之五").key, k2);
  const mid = blockWith(p, "乙段").key;
  p = (await k.inv("drafts.edit", { artifact_version_id: A, rev: p.rev, ops: [{ op: "delete", block: blockWith(p, "甲段").key }] })).page;
  assert.equal(blockWith(p, "乙段").key, mid, "新加的段在会话里身份不变");
  const s = await k.inv("signoff.prepare", { artifact_version_id: A });
  const v = await open(s.artifact_version_id);
  assert.equal(blockWith(v, "设备一直没有到齐").key, k1);
  assert.equal(blockWith(v, "损失多少").key, k3);
  assert.ok(!v.blocks.some((b: any) => b.key === k2), "自己删的段已并入");
  assert.equal(new Set(v.blocks.map((b: any) => b.key)).size, v.blocks.length);
  assert.equal(v.blocks.flatMap((b: any) => b.changes).length, 0);
});

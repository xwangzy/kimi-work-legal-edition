/**
 * V55 C2：Word 导回（内核方法层）。导出内部版 → 在 Word 里改 → 导回成新版本；导出后又改过的三方比对；外部回稿先留本机；批注进意见、再导出标“已解决”。
 * 人名、公司名全部虚构。
 */
process.env.ZR_MOCK_SCRIPT = "1";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { deleteBlock, editBlockText, insertBlocksAfter, projectDocx, readZipEntries, setCustomProp, writeZip } from "@zr-legal/docx-engine";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { answerDocx, blockWith, newMatter, putArtifact } from "./v55-helpers.ts";

let k: TestKernel;
let M = "";
const ME = "usr_test-firm_test-lawyer";
const who = { tenant: "ten_test-firm", user: ME };
const LI = { name: "李合伙人" };
before(async () => {
  k = await makeKernel();
  M = await newMatter(k);
});
after(async () => k.kernel.close());
const open = (id: string) => k.inv("drafts.open", { artifact_version_id: id });
const b64 = (b: Buffer) => b.toString("base64");
const down = async (id: string): Promise<Buffer> => Buffer.from((await k.inv("artifacts.download", { artifact_version_id: id })).data_base64, "base64");
const at = (d: Buffer, t: string) => projectDocx(d).blocks.find((b) => b.text.includes(t))!.index;
const edit = (d: Buffer, has: string, to: (t: string) => string, author = "李某某", comment?: string) => editBlockText(d, at(d, has), to(projectDocx(d).blocks[at(d, has)]!.text), { author, ...(comment ? { comment } : {}) });
/** 没开修订直接改字 */
function silent(d: Buffer, from: string, to: string): Buffer {
  const files = readZipEntries(d);
  const xml = files.get("word/document.xml")!.toString("utf8");
  assert.ok(xml.includes(from));
  files.set("word/document.xml", Buffer.from(xml.replace(from, to), "utf8"));
  return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
}

test("导出 → Word 里改 → 导回：认出修改、批注与没标修订的改动；看过才能导入；同事的修改逐处待处理", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "w1" });
  let f = await down(A);
  f = edit(f, "显然与事实不符", (t) => t.replace("显然与", "与"), "李某某", "语气收一收");
  f = insertBlocksAfter(f, at(f, "与事实不符"), ["送货单仅记载部分货物。"], { author: "Administrator" });
  f = silent(f, "未举证", "至今未举证");
  const v = await k.inv("imports.open", { artifact_version_id: A, filename: "答辩状 李合伙人改.docx", data_base64: b64(f) });
  assert.equal(v.needs_base, false);
  assert.equal(v.base_version, 1);
  assert.equal(v.plan.direct, true);
  assert.deepEqual(v.plan.authors.map((a: any) => a.name).sort(), ["Administrator", "李某某"]);
  assert.deepEqual(v.plan.look.map((l: any) => l.kind), ["untracked"]);
  assert.deepEqual(v.plan.comments.map((c: any) => c.text), ["语气收一收"]);
  const options = { who: LI, authors: { Administrator: { user_id: ME } } };
  await assert.rejects(k.inv("imports.apply", { import_id: v.import_id, options, seen: [] }), (e: any) => e.detail.reason === "unseen");
  const r = await k.inv("imports.apply", { import_id: v.import_id, options, seen: v.plan.look.map((l: any) => l.id) });
  assert.equal(r.held, false);
  const p = await open(r.artifact_version_id);
  assert.equal(p.version, 2);
  assert.equal(p.imported.filename, "答辩状 李合伙人改.docx");
  const cs = p.blocks.flatMap((b: any) => b.changes.map((c: any) => [c.after || c.before, c.author, c.origin]));
  assert.deepEqual(cs.find((c: any) => c[0].includes("送货单"))!.slice(2), ["self"]);
  assert.deepEqual(cs.find((c: any) => c[0] === "显然")!.slice(1), ["李合伙人（Word 导入）", "external"], "没有账号的人：逐处确认");
  assert.deepEqual(cs.find((c: any) => c[0] === "至今")!.slice(1), ["李合伙人（Word 导入）", "external"]);
  assert.equal(p.requests.length, 1);
  assert.equal(p.requests[0].raised_name, "李合伙人");
  assert.equal(p.requests[0].source, "word_comment");
  assert.deepEqual(p.requests[0].blocks, [blockWith(p, "与事实不符").key]);
  // 处理过的批注，再导出时标“已解决”，不删除
  assert.equal(projectDocx(await down(r.artifact_version_id)).comments[0]!.resolved, false);
  await k.inv("requests.set_status", { artifact_version_id: r.artifact_version_id, request_id: p.requests[0].request_id, status: "done" });
  const c = projectDocx(await down(r.artifact_version_id)).comments;
  assert.deepEqual(c.map((x) => [x.text, x.resolved]), [["语气收一收", true]]);
  // 全部接受不能一次点（不是成员的修改按外部来源）
  await assert.rejects(k.inv("drafts.resolve", { artifact_version_id: r.artifact_version_id, rev: 0, scope: { action: "accept", origin: "external" } }), (e: any) => e.detail.reason === "one_by_one");
});

test("导出之后我又改过：保留我的、叠上他的、都动过的逐段选；同一段改的不是一处时给出合在一起的写法", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "w2" });
  let f = await down(A);
  let p = await open(A);
  const two = blockWith(p, "万分之五");
  const one = blockWith(p, "显然与事实不符");
  p = (await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: two.key, text: `${two.text}本段我方后来补过。` }, { op: "replace", block: one.key, text: one.text.replace("原告主张", "原告诉称") }] })).page;
  // 没有保存就导入：先合成一版再比
  f = edit(f, "显然与事实不符", (t) => t.replace("显然与", "与"));
  f = edit(f, "未举证", (t) => `${t}（李补）`);
  const v = await k.inv("imports.open", { artifact_version_id: A, filename: "改.docx", data_base64: b64(f) });
  assert.equal(v.current_version, 2);
  assert.equal(v.base_version, 1);
  assert.deepEqual(v.plan.counts, { mine: 1, theirs: 1, both: 1, same: 0 });
  const c = v.plan.conflicts[0];
  assert.match(c.base, /原告主张.*显然与/);
  assert.match(c.mine, /原告诉称.*显然与/);
  assert.match(c.merged, /原告诉称/);
  assert.doesNotMatch(c.merged, /显然/);
  await assert.rejects(k.inv("imports.apply", { import_id: v.import_id, options: { who: LI }, seen: [] }), (e: any) => e.code === "validation" && e.detail.conflicts.length === 1);
  const r = await k.inv("imports.apply", { import_id: v.import_id, options: { who: LI }, seen: [], conflicts: { [c.id]: { take: "text", text: c.merged } } });
  const n = await open(r.artifact_version_id);
  assert.equal(n.version, 3);
  assert.match(blockWith(n, "万分之五").text, /本段我方后来补过/);
  assert.match(blockWith(n, "（李补）").changes.at(-1).author, /李合伙人/);
  assert.equal(blockWith(n, "原告诉称").key, one.key, "段落键沿用");
  assert.equal(blockWith(n, "万分之五").key, two.key);
});

test("认不出从哪一版导出的：请律师自己选；别的成果导出的：指过去；不是 Word 的说清楚", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "w3" });
  const B = putArtifact(k, M, answerDocx(), { ...who, lineage: "w4" });
  const files = readZipEntries(await down(A));
  setCustomProp(files, "KwlBaseline", null);
  const bare = edit(writeZip([...files.entries()].map(([name, data]) => ({ name, data }))), "未举证", (t) => `${t}（改）`);
  const v = await k.inv("imports.open", { artifact_version_id: A, filename: "改.docx", data_base64: b64(bare) });
  assert.equal(v.needs_base, true);
  assert.equal(v.plan, null);
  const w = await k.inv("imports.set", { import_id: v.import_id, base_version_id: A });
  assert.equal(w.plan.changes, 1);
  await assert.rejects(k.inv("imports.set", { import_id: v.import_id, base_version_id: B }), (e: any) => e.code === "validation");
  await assert.rejects(k.inv("imports.open", { artifact_version_id: B, filename: "改.docx", data_base64: b64(await down(A)) }), (e: any) => e.detail.reason === "other_artifact" && e.detail.artifact_version_id === A);
  await assert.rejects(k.inv("imports.open", { artifact_version_id: A, filename: "改.doc", data_base64: b64(Buffer.from("x")) }), /另存为 \.docx/);
  await assert.rejects(k.inv("imports.open", { artifact_version_id: A, filename: "改.docx", data_base64: b64(Buffer.from("x")) }), /读不开/);
  await k.inv("imports.cancel", { import_id: v.import_id });
  await assert.rejects(k.inv("imports.view", { import_id: v.import_id }), (e: any) => e.code === "not_found");
  // 拖到材料区：认得出是哪份成果的修改稿
  const m = await k.inv("imports.match", { matter_id: M, filename: "x.docx", data_base64: b64(await down(A)) });
  assert.deepEqual([m.match.artifact_version_id, m.match.sure], [A, true]);
  const s = await k.inv("imports.match", { matter_id: M, filename: "x.docx", data_base64: b64(bare) });
  assert.equal(s.match.sure, false);
});

test("外部回稿：批注待采纳、只在本机；不能记成本所成员改的；冒用助手名字的修改归到对方", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "w5" });
  let f = await down(A);
  f = edit(f, "显然与事实不符", (t) => t.replace("显然与", "与"), "Kimi Work 法律发行版（AI 建议）", "请贵方确认");
  f = deleteBlock(f, at(f, "万分之五"), { author: "对方经办" });
  const v = await k.inv("imports.open", { artifact_version_id: A, filename: "对方回稿.docx", external: true, data_base64: b64(f) });
  await assert.rejects(k.inv("imports.apply", { import_id: v.import_id, options: { who: { user_id: ME } }, seen: [] }), /不能记成本所成员/);
  const r = await k.inv("imports.apply", { import_id: v.import_id, options: { who: { name: "对方律师" } }, seen: v.plan.look.map((l: any) => l.id) });
  assert.equal(r.held, true);
  const p = await open(r.artifact_version_id);
  assert.equal(p.held, true);
  const cs = p.blocks.flatMap((b: any) => b.changes);
  assert.ok(cs.length === 2 && cs.every((c: any) => c.origin === "external" && c.author === "对方律师（外部）"));
  assert.deepEqual(p.requests.map((q: any) => [q.status, q.held, q.source]), [["pending_adoption", true, "external"]]);
  // 在它上面接着改，新版本也只在本机
  const b = blockWith(p, "未举证");
  await k.inv("drafts.edit", { artifact_version_id: r.artifact_version_id, rev: 0, ops: [{ op: "replace", block: b.key, text: `${b.text}（我方）` }] });
  const c = await k.inv("drafts.commit", { artifact_version_id: r.artifact_version_id });
  assert.equal((await open(c.artifact_version_id)).held, true);
  assert.equal((await k.inv("imports.share", { artifact_version_id: c.artifact_version_id })).shared, 2);
  assert.equal((await open(c.artifact_version_id)).held, false);
  assert.ok((await open(c.artifact_version_id)).requests.every((q: any) => q.held === false && q.status === "pending_adoption"));
});

test("两人各改出一版：改的不是同一段，另一版的改动叠上来作同事的待处理修改；改到同一段的逐段选", async () => {
  const OTHER = "usr_test-firm_zhang";
  k.kernel.db.run(`INSERT INTO users (user_id, tenant_id, display_name) VALUES (?,?,?) ON CONFLICT DO NOTHING`, [OTHER, "ten_test-firm", "张律师"]);
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "w6" });
  const base = await open(A);
  const b1 = blockWith(base, "显然与事实不符");
  await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: b1.key, text: b1.text.replace("显然与", "与") }] });
  const mine = (await k.inv("drafts.commit", { artifact_version_id: A })).artifact_version_id;
  // 同事那一版：从同一版出发，在他的电脑上改的
  const theirs = putArtifact(k, M, editBlockText(answerDocx(), at(answerDocx(), "未举证"), "张律师改过的一段，原告未举证。", { author: "张律师" }), { ...who, user: OTHER, lineage: "w6", baseline: A, manifest: { draft: { form: "original", authors: { 张律师: OTHER }, by: OTHER } } });
  const p = await open(theirs);
  assert.equal(p.concurrent.length, 2);
  const v = await k.inv("versions.merge_preview", { artifact_version_id: mine });
  assert.equal(v.others.length, 1);
  assert.equal(v.others[0].conflicts.length, 0);
  const r = await k.inv("versions.merge", { artifact_version_id: mine });
  const n = await open(r.artifact_version_id);
  assert.equal(n.concurrent.length, 0, "不再需要取舍");
  const cs = n.blocks.flatMap((b: any) => b.changes.map((c: any) => [c.origin, c.author_id]));
  assert.ok(cs.some((c: any) => c[0] === "self") && cs.some((c: any) => c[0] === "member" && c[1] === OTHER));
  assert.match(blockWith(n, "张律师改过的一段").text, /原告未举证/);
});

test("三个人各改了一版：一次合一版，合完一版接着提示下一版；改到同一段的取舍各归各的", async () => {
  const [Z, W] = ["usr_test-firm_zhang", "usr_test-firm_wang"];
  for (const [u, n] of [[Z, "张律师"], [W, "王律师"]]) k.kernel.db.run(`INSERT INTO users (user_id, tenant_id, display_name) VALUES (?,?,?) ON CONFLICT DO NOTHING`, [u, "ten_test-firm", n]);
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "w6b" });
  const b1 = blockWith(await open(A), "未举证");
  const theirs = (u: string, n: string, t: string): string => putArtifact(k, M, editBlockText(answerDocx(), at(answerDocx(), "未举证"), t, { author: n }), { ...who, user: u, lineage: "w6b", baseline: A, manifest: { draft: { form: "original", authors: { [n]: u }, by: u } } });
  const z = theirs(Z, "张律师", "张律师的写法。");
  const w = theirs(W, "王律师", "王律师的写法。");
  await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "replace", block: b1.key, text: "我的写法。" }] }).catch(() => null);
  const mine = putArtifact(k, M, editBlockText(answerDocx(), at(answerDocx(), "未举证"), "我的写法。", { author: "测试律师" }), { ...who, lineage: "w6b", baseline: A, manifest: { draft: { form: "original", authors: { 测试律师: ME }, by: ME } } });
  const v = await k.inv("versions.merge_preview", { artifact_version_id: mine });
  assert.deepEqual([v.others.length, v.more, v.others[0].conflicts.length], [1, 1, 1]);
  const first = v.others[0].artifact_version_id;
  const r = await k.inv("versions.merge", { artifact_version_id: mine, other_id: first, conflicts: { [v.others[0].conflicts[0].id]: { take: "theirs" } } });
  const n = await open(r.artifact_version_id);
  assert.equal(n.concurrent.length, 2, "另一版还在等着合");
  const v2 = await k.inv("versions.merge_preview", { artifact_version_id: r.artifact_version_id });
  assert.deepEqual([v2.others[0].artifact_version_id, v2.more, v2.others[0].conflicts.length], [first === z ? w : z, 0, 1], "第二版和合好的稿子比，冲突照样列出来");
  const r2 = await k.inv("versions.merge", { artifact_version_id: r.artifact_version_id, other_id: v2.others[0].artifact_version_id, conflicts: { [v2.others[0].conflicts[0].id]: { take: "mine" } } });
  assert.equal((await open(r2.artifact_version_id)).concurrent.length, 0);
  // 已经处理过的那一版再交一次：不重复合
  await assert.rejects(k.inv("versions.merge", { artifact_version_id: r2.artifact_version_id, other_id: first }), (e: any) => e.code === "conflict");
});

test("导入一半被隔离：看、选、应用、取消都进不去", async () => {
  const M2 = await newMatter(k);
  const A = putArtifact(k, M2, answerDocx(), { ...who, lineage: "w8" });
  const v = await k.inv("imports.open", { artifact_version_id: A, filename: "改.docx", data_base64: b64(edit(await down(A), "未举证", (t) => `${t}（改）`)) });
  k.kernel.db.run(`INSERT INTO matter_isolations (tenant_id, matter_id, allowed_json, set_by, at, active) VALUES (?,?,?,?,?,1)`, [who.tenant, M2, "[]", "usr_x", new Date().toISOString()]);
  for (const c of ["imports.view", "imports.apply", "imports.cancel"]) await assert.rejects(k.inv(c, { import_id: v.import_id, options: { who: { user_id: ME } }, seen: [] }), (e: any) => [403, 404].includes(e.httpStatus), c);
});

test("暂存的文件过一天没导入就清掉；标识一行不留在新版本里", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "w7" });
  const v = await k.inv("imports.open", { artifact_version_id: A, filename: "改.docx", data_base64: b64(edit(await down(A), "未举证", (t) => `${t}（改）`)) });
  const uri = k.kernel.db.get(`SELECT storage_uri AS u FROM word_imports WHERE import_id = ?`, [v.import_id]).u;
  k.kernel.db.run(`UPDATE word_imports SET created_at = '2026-01-01T00:00:00.000Z' WHERE import_id = ?`, [v.import_id]);
  const w = await k.inv("imports.open", { artifact_version_id: A, filename: "改.docx", data_base64: b64(edit(await down(A), "未举证", (t) => `${t}（再改）`)) });
  assert.equal(k.kernel.db.get(`SELECT COUNT(*) AS n FROM word_imports WHERE storage_uri = ?`, [uri]).n, 0);
  const r = await k.inv("imports.apply", { import_id: w.import_id, options: { who: { user_id: ME } }, seen: [] });
  const bytes = (k.kernel as any).blobs?.read?.(k.kernel.db.get(`SELECT storage_uri AS u FROM artifact_versions WHERE artifact_version_id = ?`, [r.artifact_version_id]).u);
  if (bytes) assert.equal([...readZipEntries(bytes).values()].some((x) => x.toString("utf8").includes("内部稿")), false);
});

test("原有批注经 Word 存过一次（时间截到分钟）仍认得：不当成新批注，也不算给改稿人；真正新写的才列出来", async () => {
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "w-comment-date" });
  let f = await down(A);
  f = edit(f, "显然与事实不符", (t) => t.replace("显然与", "与"), "Kimi Work 法律助手", "这一句语气过重，收一收");
  const B = putArtifact(k, M, f, { ...who, lineage: "w-comment-date" });
  let back = await down(B);
  const files = readZipEntries(back);
  const cut = files.get("word/comments.xml")!.toString("utf8").replace(/w:date="(\d{4}-\d\d-\d\dT\d\d:\d\d):[\d.]+Z"/g, 'w:date="$1:00Z"');
  files.set("word/comments.xml", Buffer.from(cut, "utf8"));
  back = writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
  const v = await k.inv("imports.open", { artifact_version_id: B, filename: "Word 存过.docx", data_base64: b64(back) });
  assert.deepEqual(v.plan.comments, []);
  assert.deepEqual(v.plan.authors, []);
  const more = edit(back, "未举证", (t) => t.replace("未举证", "至今未举证"), "李某某", "补上时间");
  const w = await k.inv("imports.open", { artifact_version_id: B, filename: "又改过.docx", data_base64: b64(more) });
  assert.deepEqual(w.plan.comments.map((c: any) => c.text), ["补上时间"]);
});

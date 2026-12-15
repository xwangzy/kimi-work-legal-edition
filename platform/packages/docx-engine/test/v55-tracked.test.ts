import test from "node:test";
import assert from "node:assert/strict";
import { sha256Hex } from "@zr-legal/domain";
import { applyRevisionsToDocx, createDocx, deleteBlock, editBlockText, extractParagraphs, insertBlocksAfter, isHouseStyled, projectDocx, resolveChanges, resolveWhere } from "../src/index.ts";

const base = () =>
  createDocx("答辩状", [
    { heading: "一、事实与理由", paragraphs: ["双方于2024年3月12日签订《买卖合同》。", "被告已支付货款120万元，尚欠金额双方存在争议。"] },
    { heading: "二、违约金", paragraphs: ["违约金按日万分之五计算，自2024年6月1日起算。"], table: { columns: ["项目", "金额"], rows: [["货款", "200万元"], ["利息", "3万元"]] } },
  ]);
const find = (d: Buffer, t: string) => projectDocx(d).blocks.find((b) => b.text.includes(t) || b.base.includes(t))!;
const texts = (d: Buffer) => projectDocx(d).blocks.map((b) => b.text).filter(Boolean);

test("投影：分节、标题、表格格子、无修改", () => {
  const p = projectDocx(base());
  assert.deepEqual(p.sections.map((s) => s.title), ["首部", "一、事实与理由", "二、违约金"]);
  assert.equal(p.blocks[0]!.kind, "title");
  assert.equal(find(base(), "200万元").kind, "cell");
  assert.ok(p.blocks.every((b) => b.changes.length === 0 && b.text === b.base));
});

test("AI 改一段：逐处、可接受可拒绝；接受与拒绝都不动别的段，版式标记保留", () => {
  const d = base();
  const b = find(d, "违约金按日");
  const e = editBlockText(d, b.index, "违约金按日万分之三计算，自2024年7月1日起算。", { author: "AI", comment: "约定过高" });
  const x = projectDocx(e).blocks[b.index]!;
  assert.equal(x.changes.length, 2);
  assert.deepEqual(x.changes.map((c) => [c.kind, c.before, c.after, c.author]), [["edit", "五", "三", "AI"], ["edit", "6", "7", "AI"]]);
  assert.equal(x.changes[0]!.comment, "约定过高");
  assert.equal(x.base, b.text);
  const ok = resolveChanges(e, [{ id: x.changes[0]!.id, action: "accept" }]);
  const y = projectDocx(ok).blocks[b.index]!;
  assert.equal(y.changes.length, 1);
  assert.equal(y.base, "违约金按日万分之三计算，自2024年6月1日起算。");
  const no = resolveChanges(ok, [{ id: y.changes[0]!.id, action: "reject" }]);
  assert.equal(projectDocx(no).blocks[b.index]!.text, "违约金按日万分之三计算，自2024年6月1日起算。");
  assert.equal(projectDocx(no).comments.length, 0, "处理完理由批注一并去掉");
  assert.ok(isHouseStyled(no));
  const others = (doc: Buffer) => extractParagraphs(doc).filter((q) => q.index !== b.index).map((q) => q.text);
  assert.deepEqual(others(no), others(d));
});

test("同一人同一段改几次只留一组；改回原文则没有修改", () => {
  const d = base();
  const i = find(d, "违约金按日").index;
  const one = editBlockText(d, i, "违约金按日万分之四计算，自2024年6月1日起算。", { author: "王律师" });
  const two = editBlockText(one, i, "违约金按日万分之三计算，自2024年6月1日起算。", { author: "王律师" });
  const c = projectDocx(two).blocks[i]!.changes;
  assert.deepEqual(c.map((x) => [x.before, x.after]), [["五", "三"]]);
  const back = editBlockText(two, i, "违约金按日万分之五计算，自2024年6月1日起算。", { author: "王律师" });
  assert.equal(projectDocx(back).blocks[i]!.changes.length, 0);
});

test("段里有 AI 未处理的修改：范围外能改，范围内报 pending_change；两人的各算各的", () => {
  const d = base();
  const i = find(d, "违约金按日").index;
  const ai = editBlockText(d, i, "违约金按日万分之三计算，自2024年6月1日起算。", { author: "AI" });
  const me = editBlockText(ai, i, "违约金按日万分之三计算，自2024年7月15日起算。", { author: "王律师" });
  const c = projectDocx(me).blocks[i]!.changes;
  assert.deepEqual([...new Set(c.map((x) => x.author))].sort(), ["AI", "王律师"].sort());
  const acc = resolveWhere(me, (x) => (x.author === "王律师" ? "accept" : null));
  const left = projectDocx(acc.docx).blocks[i]!;
  assert.deepEqual(left.changes.map((x) => x.author), ["AI"]);
  assert.equal(resolveWhere(acc.docx, () => "reject").docx.length > 0, true);
  assert.equal(projectDocx(resolveWhere(acc.docx, () => "reject").docx).blocks[i]!.text, "违约金按日万分之五计算，自2024年7月15日起算。");
});

test("新增段落、删除段落：接受与拒绝都干净，不留空段", () => {
  const d = base();
  const n0 = projectDocx(d).blocks.length;
  const i = find(d, "被告已支付").index;
  const ins = insertBlocksAfter(d, i, ["原告未依约交付发票。", "被告有权暂缓付款。"], { author: "AI" });
  const p = projectDocx(ins);
  assert.equal(p.blocks.length, n0 + 2);
  const cs = p.blocks.flatMap((b) => b.changes);
  assert.deepEqual(cs.map((c) => c.kind), ["insert_block", "insert_block"]);
  const rej = resolveWhere(ins, () => "reject").docx;
  assert.equal(projectDocx(rej).blocks.length, n0);
  assert.deepEqual(texts(rej), texts(d));
  const acc = resolveWhere(ins, () => "accept").docx;
  assert.equal(projectDocx(acc).blocks.length, n0 + 2);
  assert.equal(projectDocx(acc).blocks.flatMap((b) => b.changes).length, 0);
  const del = deleteBlock(d, i, { author: "王律师" });
  assert.deepEqual(projectDocx(del).blocks.flatMap((b) => b.changes.map((c) => c.kind)), ["delete_block"]);
  assert.equal(projectDocx(resolveWhere(del, () => "accept").docx).blocks.length, n0 - 1);
  assert.deepEqual(texts(resolveWhere(del, () => "reject").docx), texts(d));
  // 只处理其中一处，另一处不受影响
  const one = resolveChanges(ins, [{ id: cs[0]!.id, action: "reject" }]);
  assert.deepEqual(projectDocx(one).blocks.flatMap((b) => b.changes.map((c) => c.after)), ["被告有权暂缓付款。"]);
});

test("本人新加的段落接着改、再删：不留删除痕迹", () => {
  const d = base();
  const i = find(d, "被告已支付").index;
  const ins = insertBlocksAfter(d, i, ["新的一段。"], { author: "王律师" });
  const e = editBlockText(ins, i + 1, "新的一段，改过。", { author: "王律师" });
  assert.deepEqual(projectDocx(e).blocks[i + 1]!.changes.map((c) => [c.kind, c.before, c.after]), [["insert_block", "", "新的一段，改过。"]]);
  const g = deleteBlock(e, i + 1, { author: "王律师" });
  assert.deepEqual(texts(g), texts(d));
});

test("表格行的新增与删除：整行一处", () => {
  const d = base();
  const rowIns = applyRevisionsToDocx(d, { baselineHash: sha256Hex(d), ops: [{ opId: "r", anchor: { originalText: "货款" , paragraphHint: "货款｜项目" , paragraphIndex: projectDocx(d).blocks.find((b) => b.text === "货款")!.index }, originalHash: sha256Hex("货款"), newText: "运费｜1万元", insertRowAfter: true, author: "AI" }] }).docx;
  const cs = projectDocx(rowIns).blocks.flatMap((b) => b.changes);
  assert.deepEqual(cs.map((c) => [c.kind, c.after]), [["insert_row", "运费｜1万元"]]);
  assert.deepEqual(texts(resolveWhere(rowIns, () => "reject").docx), texts(d));
  assert.ok(texts(resolveWhere(rowIns, () => "accept").docx).includes("运费"));
  const rowDel = applyRevisionsToDocx(d, { baselineHash: sha256Hex(d), ops: [{ opId: "r", anchor: { originalText: "利息", paragraphIndex: projectDocx(d).blocks.find((b) => b.text === "利息")!.index }, originalHash: sha256Hex("利息"), newText: "", deleteRow: true, author: "AI" }] }).docx;
  const cd = projectDocx(rowDel).blocks.flatMap((b) => b.changes);
  assert.deepEqual(cd.map((c) => c.kind), ["delete_row"]);
  assert.ok(!texts(resolveWhere(rowDel, () => "accept").docx).includes("利息"));
  assert.deepEqual(texts(resolveWhere(rowDel, () => "reject").docx), texts(d));
});

test("id 不在这一版里：整体不写", () => {
  assert.throws(() => resolveChanges(base(), [{ id: "c1-99", action: "accept" }]), (e: any) => e.code === "stale_change");
});

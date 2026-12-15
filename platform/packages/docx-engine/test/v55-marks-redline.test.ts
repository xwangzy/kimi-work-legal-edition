import test from "node:test";
import assert from "node:assert/strict";
import { createDocx, createXlsx, editBlockText, deleteBlock, insertBlocksAfter, extractParagraphs, keyedProjection, markExternal, markInternal, projectDocx, readAigc, readBaseline, readCreatedXlsx, readZipEntries, redlineBetween, resolveWhere, sanitizeDocx, shiftFormula, INTERNAL_MARK, EXTERNAL_VISIBLE_MARK } from "../src/index.ts";

const A = () =>
  createDocx("协议书", [
    { heading: "一、标的", paragraphs: ["甲方向乙方供应钢材100吨。", "交货地点为乙方仓库。"] },
    { heading: "二、价款", paragraphs: ["总价为人民币200万元，签约后三十日内付清。"], table: { columns: ["项目", "金额"], rows: [["货款", "200万元"], ["运费", "1万元"]] } },
    { heading: "三、争议解决", paragraphs: ["争议提交甲方所在地法院管辖。"] },
  ]);
const texts = (d: Buffer) => projectDocx(d).blocks.map((b) => b.text).filter((t) => t.trim());
const idx = (d: Buffer, t: string) => projectDocx(d).blocks.find((b) => b.text.includes(t))!.index;
const clean = (d: Buffer) => resolveWhere(d, () => "accept").docx;

test("由基准比较生成修订稿：全接受等于新稿，全拒绝回到基准；中间过程不出现", () => {
  const a = A();
  let b = clean(editBlockText(a, idx(a, "总价"), "总价为人民币180万元，签约后十五日内付清。", { author: "AI", comment: "写给律师的理由" }));
  b = clean(insertBlocksAfter(b, idx(b, "交货地点"), ["逾期交货的，按日支付违约金。"], { author: "AI" }));
  b = clean(deleteBlock(b, idx(b, "争议提交"), { author: "王律师" }));
  const r = redlineBetween(a, b, { author: "某某律师事务所" });
  assert.deepEqual(r.stats, { modified: 1, added: 1, deleted: 1 });
  const p = projectDocx(r.docx);
  assert.deepEqual([...new Set(p.blocks.flatMap((x) => x.changes.map((c) => c.author)))], ["某某律师事务所"]);
  assert.equal(p.comments.length, 0);
  assert.deepEqual(texts(resolveWhere(r.docx, () => "accept").docx), texts(b));
  assert.deepEqual(texts(resolveWhere(r.docx, () => "reject").docx), texts(a));
  // 用既有的整稿接受再核一次（与 Word“接受全部修订”同口径）
  assert.deepEqual(texts(sanitizeDocx(r.docx).docx), texts(b));
});

test("比较生成：表格整行增删、格子改字、整张表删除", () => {
  const a = A();
  const b = createDocx("协议书", [
    { heading: "一、标的", paragraphs: ["甲方向乙方供应钢材100吨。", "交货地点为乙方仓库。"] },
    { heading: "二、价款", paragraphs: ["总价为人民币200万元，签约后三十日内付清。"], table: { columns: ["项目", "金额"], rows: [["货款", "210万元"], ["税费", "13万元"], ["保险费", "2万元"]] } },
    { heading: "三、争议解决", paragraphs: ["争议提交甲方所在地法院管辖。"] },
  ]);
  const r = redlineBetween(a, b, { author: "甲" });
  assert.deepEqual(texts(resolveWhere(r.docx, () => "accept").docx), texts(b));
  assert.deepEqual(texts(resolveWhere(r.docx, () => "reject").docx), texts(a));
  const c = createDocx("协议书", [
    { heading: "一、标的", paragraphs: ["甲方向乙方供应钢材100吨。", "交货地点为乙方仓库。"] },
    { heading: "二、价款", paragraphs: ["总价为人民币200万元，签约后三十日内付清。"] },
    { heading: "三、争议解决", paragraphs: ["争议提交甲方所在地法院管辖。"] },
  ]);
  const t = redlineBetween(a, c, { author: "甲" });
  assert.deepEqual(texts(resolveWhere(t.docx, () => "accept").docx), texts(c));
  assert.deepEqual(texts(resolveWhere(t.docx, () => "reject").docx), texts(a));
});

test("比较生成：有修订痕迹的拒绝；没有差别的不产生修订", () => {
  const a = A();
  assert.throws(() => redlineBetween(a, editBlockText(a, idx(a, "总价"), "总价为人民币1万元。", { author: "AI" }), { author: "甲" }), (e: any) => e.code === "pending_change");
  assert.deepEqual(redlineBetween(a, a, { author: "甲" }).stats, { modified: 0, added: 0, deleted: 0 });
});

test("段落键：改字、加段、删段之后其余段落的键不变；重建得到同样的键", () => {
  const a = A();
  const k0 = keyedProjection(a);
  const i = idx(a, "总价");
  const b = insertBlocksAfter(editBlockText(a, i, "总价为人民币180万元，签约后十五日内付清。", { author: "AI" }), idx(a, "交货地点"), ["新的一段。"], { author: "AI" });
  const k1 = keyedProjection(b, k0);
  assert.equal(k1.keys[i + 1], k0.keys[i]);
  assert.equal(k1.keys.filter((k) => !k0.keys.includes(k)).length, 1);
  assert.deepEqual(keyedProjection(b, k0).keys, k1.keys);
  assert.equal(new Set(k1.keys).size, k1.keys.length);
});

test("Word 内部稿标识：页眉一行、隐式记录、基准编号；正文不动，重复加不叠；对外版不带内部标识", () => {
  const a = A();
  const m = markInternal("协议书.docx", a, { produceId: "p1", baseline: "ver_1" });
  assert.ok(m.visible);
  assert.deepEqual(extractParagraphs(m.bytes).map((p) => p.text), extractParagraphs(a).map((p) => p.text));
  const headers = (d: Buffer) => [...readZipEntries(d)].filter(([n]) => /^word\/header.*\.xml$/.test(n)).map(([, v]) => v.toString("utf8")).join("");
  assert.equal(headers(m.bytes).split(INTERNAL_MARK).length - 1 >= 1, true);
  assert.equal(readBaseline(m.bytes), "ver_1");
  assert.match(readAigc(m.bytes)!, /"Label":"1".*中软/);
  const x = readZipEntries(m.bytes);
  assert.match(x.get("[Content_Types].xml")!.toString(), /custom\.xml/);
  const twice = markInternal("协议书.docx", m.bytes, { produceId: "p1", baseline: "ver_1" });
  assert.equal(headers(twice.bytes).split(INTERNAL_MARK).length, headers(m.bytes).split(INTERNAL_MARK).length);
  const e = markExternal("协议书.docx", a, { produceId: "p2", propagator: "某某律师事务所", visibleNote: true });
  assert.ok(!headers(e).includes("内部稿"));
  assert.equal(readBaseline(e), null);
  assert.match(readAigc(e)!, /某某律师事务所/);
  assert.equal(texts(e).at(-1), EXTERNAL_VISIBLE_MARK);
  assert.match(readZipEntries(e).get("docProps/core.xml")!.toString("utf8"), /<dc:creator>由 AI 辅助生成<\/dc:creator>/);
});

test("Excel 内部稿标识：首行插入，公式、冻结、筛选、打印标题跟着下移", () => {
  const b = createXlsx([
    { name: "费用表", rows: [["项目", "金额"], ["诉讼费", 100], ["保全费", 50], ["合计", 150]], formulas: { B4: "SUM(B2:B3)" } },
    { name: "汇总", rows: [["项", "值"], ["费用", 150]], formulas: { B2: "'费用表'!B4" } },
  ]);
  const m = markInternal("费用.xlsx", b, { produceId: "p" });
  const f = readZipEntries(m.bytes);
  const s1 = f.get("xl/worksheets/sheet1.xml")!.toString();
  assert.match(s1, new RegExp(`<row r="1"[^>]*><c r="A1"[^>]*>.*${INTERNAL_MARK}`));
  assert.match(s1, /<c r="B5"[^>]*><f>SUM\(B3:B4\)<\/f>/);
  assert.match(s1, /ySplit="2" topLeftCell="A3"/);
  assert.match(s1, /<autoFilter ref="A2:B5"/);
  assert.match(f.get("xl/worksheets/sheet2.xml")!.toString(), /<f>&apos;费用表&apos;!B5<\/f>|<f>'费用表'!B5<\/f>/);
  assert.match(f.get("xl/workbook.xml")!.toString(), /\$1:\$2/);
  assert.doesNotMatch(f.get("xl/worksheets/sheet2.xml")!.toString(), new RegExp(INTERNAL_MARK));
  void readCreatedXlsx;
});

test("公式下移：只动指向这张表的引用，文字常量与函数名不动", () => {
  assert.equal(shiftFormula('IF(A1="B2",SUM($B$2:$B$9),LOG10(C3))', "表", true), 'IF(A2="B2",SUM($B$3:$B$10),LOG10(C4))');
  assert.equal(shiftFormula("'其他 表'!A1+表!A1+B1", "表", false), "'其他 表'!A1+表!A2+B1");
});

test("文本、网页、图片：能加的加，加不了的如实说明", () => {
  assert.ok(markInternal("a.md", Buffer.from("正文"), { produceId: "p" }).bytes.toString().startsWith(`> ${INTERNAL_MARK}`));
  assert.equal(markInternal("a.pdf", Buffer.from("%PDF-1.7"), { produceId: "p" }).visible, false);
  assert.ok(markInternal("a.html", Buffer.from("<html><body>x</body></html>"), { produceId: "p" }).bytes.toString().includes(INTERNAL_MARK));
});

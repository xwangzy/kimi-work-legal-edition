/** V55 C2：Word 导回的三方比对。20 份真实版式的文书 × 六类操作，逐份核对没有一处改动无声丢失。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { addComments, applyImport, commentKey, deleteBlock, docSimilarity, editBlockText, escapeXml, insertBlocksAfter, mapParagraphs, markInternal, mergeText, paragraphCells, planImport, projectDocx, readZipEntries, resolveComments, resolveWhere, stripInternalMark, writeZip, INTERNAL_MARK, type ConflictChoice } from "../src/index.ts";

const ROOT = join(import.meta.dirname, "../../../eval/materials");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : n.endsWith(".docx") ? [join(d, n)] : []));
const FILES = walk(ROOT).sort();
const norm = (s: string) => s.replace(/[\s　]+/g, "");
const clean = (d: Buffer) => resolveWhere(d, () => "accept").docx;
const reject = (d: Buffer) => resolveWhere(d, () => "reject").docx;
const texts = (d: Buffer) => projectDocx(d).blocks.map((b) => norm(b.text)).filter(Boolean);
/** 有字、不在表格里、没有域和脚注的段 */
const plain = (d: Buffer): number[] => {
  const xml = readZipEntries(d).get("word/document.xml")!.toString("utf8");
  const cells = paragraphCells(xml);
  return mapParagraphs(xml).flatMap((p, i) => (!cells[i] && norm(p.text).length >= 12 && !/<w:(?:fldChar|footnoteReference|hyperlink|drawing|sectPr|tab)\b/.test(xml.slice(p.xmlStart, p.xmlEnd)) && !p.text.includes("\t") && !p.text.includes("\n") ? [i] : []));
};
const DOCS = FILES.map((f) => ({ name: f.split("/").at(-1)!, bytes: clean(readFileSync(f)) })).filter((d) => plain(d.bytes).length >= 12).slice(0, 20);

/** 像 Word 那样直接改 XML，不经过产品的改字函数。 */
function raw(d: Buffer, f: (xml: string, ps: ReturnType<typeof mapParagraphs>) => string): Buffer {
  const files = readZipEntries(d);
  const xml = files.get("word/document.xml")!.toString("utf8");
  files.set("word/document.xml", Buffer.from(f(xml, mapParagraphs(xml)), "utf8"));
  return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
}
const setText = (i: number, g: (t: string) => string) => (xml: string, ps: ReturnType<typeof mapParagraphs>): string => {
  const s = ps[i]!.segments.find((x) => x.kind === "text" && x.text.length >= 4) ?? ps[i]!.segments[0]!;
  return xml.slice(0, s.xmlStart) + escapeXml(g(s.text)) + xml.slice(s.xmlEnd);
};

type Op = { name: string; run: (d: Buffer, at: number[]) => Buffer };
const LI = "李某某";
const OPS: Op[] = [
  { name: "开着修订改字", run: (d, at) => editBlockText(d, at[1]!, `${projectDocx(d).blocks[at[1]!]!.text.slice(0, 6)}（改过）${projectDocx(d).blocks[at[1]!]!.text.slice(9)}`, { author: LI }) },
  { name: "没开修订改字", run: (d, at) => raw(d, setText(at[2]!, (t) => `${t.slice(0, 2)}悄悄改的字${t.slice(4)}`)) },
  { name: "没开修订增段删段", run: (d, at) => raw(raw(d, (xml, ps) => xml.slice(0, ps[at[5]!]!.xmlStart) + xml.slice(ps[at[5]!]!.xmlEnd)), (xml, ps) => `${xml.slice(0, ps[at[3]!]!.xmlEnd)}<w:p><w:r><w:t>没有修订标记的新段落，补充一句。</w:t></w:r></w:p>${xml.slice(ps[at[3]!]!.xmlEnd)}`) },
  { name: "开着修订增段删段", run: (d, at) => deleteBlock(insertBlocksAfter(d, at[6]!, ["开着修订加的一段。"], { author: LI }), at[4]!, { author: LI }) },
  { name: "整段搬家", run: (d, at) => raw(d, (xml, ps) => { const p = ps[at[7]!]!; const px = xml.slice(p.xmlStart, p.xmlEnd); const t = ps[at[1]!]!; return xml.slice(0, t.xmlStart) + px + xml.slice(t.xmlStart, p.xmlStart) + xml.slice(p.xmlEnd); }) },
  { name: "批注与格式", run: (d, at) => {
    const files = readZipEntries(editBlockText(d, at[8]!, `${projectDocx(d).blocks[at[8]!]!.text}（补一句）`, { author: LI, comment: "这一句的依据是什么？" }));
    const xml = files.get("word/document.xml")!.toString("utf8");
    const p = mapParagraphs(xml)[at[9]!]!;
    const px = xml.slice(p.xmlStart, p.xmlEnd).replace(/<w:r(\s[^>]*)?>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?/, (m) => (m.includes("<w:rPr>") ? m.replace("<w:rPr>", "<w:rPr><w:b/>") : `${m}<w:rPr><w:b/></w:rPr>`));
    files.set("word/document.xml", Buffer.from(xml.slice(0, p.xmlStart) + px + xml.slice(p.xmlEnd), "utf8"));
    return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
  } },
];

test("测试材料够 20 份", () => assert.equal(DOCS.length, 20));

test("20 份 × 六类操作，导出后没再改过：全部接受等于对方的文件、全部拒绝回到导出时，一处不丢", { timeout: 600_000 }, () => {
  let n = 0;
  for (const d of DOCS) {
    const out = markInternal(d.name, d.bytes, { produceId: "p1", baseline: "av_1" }).bytes;
    const at = plain(out);
    for (const op of OPS) {
      const back = op.run(out, at);
      const r = applyImport({ base: d.bytes, incoming: back, current: d.bytes, same: true, author: LI }, new Map());
      const label = `${d.name}｜${op.name}`;
      assert.deepEqual(texts(clean(r.docx)), texts(clean(stripInternalMark(back))), `${label}：全部接受`);
      assert.deepEqual(texts(reject(r.docx)), texts(d.bytes), `${label}：全部拒绝`);
      assert.deepEqual(r.plan.look.filter((l) => l.kind === "unexplained"), [], label);
      const who = new Set(projectDocx(r.docx).blocks.flatMap((b) => b.changes.map((c) => c.author)));
      assert.ok([...who].every((a) => a === LI), `${label}：${[...who].join("、")}`);
      if (op.name.startsWith("没开修订") || op.name === "整段搬家") assert.ok(r.plan.look.length > 0, `${label}：没标修订的要列出来`);
      if (op.name === "批注与格式") assert.deepEqual(r.comments.map((c) => c.text), ["这一句的依据是什么？"], label);
      assert.ok(r.plan.aligned >= 0.9, `${label}：对齐 ${r.plan.aligned}`);
      n++;
    }
  }
  assert.equal(n, 120);
});

test("导出之后我们又改过（8 份 × 六类）：两边的改动都在；改到同一段的逐段取舍；叠不上的列出来", { timeout: 600_000 }, () => {
  for (const d of DOCS.slice(0, 8)) {
    const out = markInternal(d.name, d.bytes, { produceId: "p1", baseline: "av_1" }).bytes;
    const at = plain(out);
    const at0 = plain(d.bytes);
    // 我方：改一段、加一段、删一段（都已成为定稿），另在对方会动的一段上也改了字
    let mine = clean(editBlockText(d.bytes, at0[10]!, `${projectDocx(d.bytes).blocks[at0[10]!]!.text}（我方补充）`, { author: "我" }));
    mine = clean(insertBlocksAfter(mine, at0[10]!, ["我方后来加的一段。"], { author: "我" }));
    const clash = projectDocx(mine).blocks[at0[1]!]!.text;
    mine = clean(editBlockText(mine, at0[1]!, `${clash.slice(0, clash.length - 2)}我方尾部改动。`, { author: "我" }));
    for (const op of OPS) {
      const label = `${d.name}｜${op.name}`;
      const back = op.run(out, at);
      const i = { base: d.bytes, incoming: back, current: mine, same: false, author: LI };
      const plan = planImport(i);
      assert.deepEqual(plan.look.filter((l) => l.kind === "unexplained"), [], label);
      if (op.name === "开着修订改字") {
        assert.equal(plan.conflicts.length, 1, label);
        assert.throws(() => applyImport(i, new Map()), (e: any) => e.code === "validation");
      }
      const choices = new Map<string, ConflictChoice>(plan.conflicts.map((c) => [c.id, c.merged ? { take: "text", text: c.merged } : { take: "theirs" }]));
      const r = applyImport(i, choices);
      const now = projectDocx(r.docx).blocks.map((b) => b.text).join("\n");
      const todo = r.todo.map((t) => `${t.before}${t.after}`).join("\n");
      assert.ok(now.includes("（我方补充）") && now.includes("我方后来加的一段。"), `${label}：我方的改动还在`);
      // 全部拒绝之后就是现在的版本，没有改到别处
      assert.deepEqual(texts(reject(r.docx)), texts(mine), `${label}：拒绝回到现在的版本`);
      // 对方文件里的每一段字，要么在新版本里，要么在清单里
      const all = norm(now + todo);
      for (const t of texts(clean(stripInternalMark(back)))) {
        const changedByUs = norm(projectDocx(d.bytes).blocks[at0[10]!]!.text) === t || norm(clash) === t || plan.conflicts.some((c) => c.theirs !== null && norm(c.theirs) === t);
        if (!changedByUs) assert.ok(all.includes(t), `${label}：丢了“${t.slice(0, 40)}”`);
      }
      for (const c of plan.conflicts) if (c.theirs !== null) assert.ok(all.includes(norm(c.merged ?? c.theirs)), `${label}：取舍的结果写进去了`);
      if (op.name === "没开修订增段删段") {
        const gone = norm(projectDocx(out).blocks[at[5]!]!.text);
        assert.ok(!texts(clean(r.docx)).includes(gone), `${label}：对方删掉的段`);
        assert.ok(projectDocx(r.docx).blocks.some((b) => b.changes.some((c) => c.kind === "delete_block" && norm(c.before) === gone && c.author === LI)), label);
      }
      if (op.name === "批注与格式") assert.ok(projectDocx(r.docx).comments.some((c) => c.text === "这一句的依据是什么？" && c.author === LI && c.block !== null), `${label}：批注挂到现在的版本上`);
    }
  }
});

test("只改正文以外（页眉、页脚、脚注、文本框、隐藏文字）：5 份都列出来", () => {
  const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
  for (const d of DOCS.slice(5, 10)) {
    const put = (doc: Buffer, t: string) => {
      const files = readZipEntries(doc);
      files.set("word/footer9.xml", Buffer.from(`<w:ftr ${W}><w:p><w:r><w:t>${t}页脚</w:t></w:r></w:p></w:ftr>`));
      files.set("word/footnotes.xml", Buffer.from(`<w:footnotes ${W}><w:footnote w:id="1"><w:p><w:r><w:t>${t}脚注</w:t></w:r></w:p></w:footnote></w:footnotes>`));
      const xml = files.get("word/document.xml")!.toString("utf8");
      const at = /<\/w:body>/.exec(xml)!.index;
      const sect = xml.lastIndexOf("<w:sectPr", at);
      const pos = sect > 0 && !xml.slice(sect, at).includes("</w:p>") ? sect : at;
      files.set("word/document.xml", Buffer.from(`${xml.slice(0, pos)}<w:p><w:r><w:pict><w:txbxContent><w:p><w:r><w:t>${t}文本框</w:t></w:r></w:p></w:txbxContent></w:pict></w:r></w:p><w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>隐藏${t}</w:t></w:r></w:p>${xml.slice(pos)}`));
      return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
    };
    const base = put(d.bytes, "原");
    const plan = planImport({ base, incoming: put(d.bytes, "改"), current: base, same: true, author: LI });
    for (const w of ["页脚", "脚注", "文本框", "隐藏文字"]) assert.ok(plan.look.some((l) => l.kind === "part" && l.where === w && l.before.includes("原") && l.after.includes("改")), `${d.name}：${w}`);
    assert.ok(planImport({ base, incoming: put(d.bytes, "改"), current: editBlockText(base, plain(base)[0]!, "改成另一句话了，完全不同。", { author: "我" }), same: false, author: LI }).look.filter((l) => l.kind === "part").every((l) => l.todo));
  }
});

test("冒用名字：文件里新出现的修改自称是助手或同事，一律归到导入时指认的人；导出时就有的不动", () => {
  const d = DOCS[0]!.bytes;
  const at = plain(d);
  const AI = "Kimi Work 法律发行版（AI 建议）";
  const base = editBlockText(d, at[1]!, `${projectDocx(d).blocks[at[1]!]!.text}（助手加的）`, { author: AI });
  let back = editBlockText(base, at[3]!, `${projectDocx(d).blocks[at[3]!]!.text}（冒名）`, { author: AI });
  back = editBlockText(back, at[4]!, `${projectDocx(d).blocks[at[4]!]!.text}（不认识的人）`, { author: "Administrator" });
  const r = applyImport({ base, incoming: back, current: base, same: true, author: "对方律师", authors: new Map([["Administrator", "李合伙人"]]) }, new Map());
  const by = Object.fromEntries(projectDocx(r.docx).blocks.flatMap((b) => b.changes.map((c) => [c.after, c.author])));
  assert.deepEqual(by, { "（助手加的）": AI, "（冒名）": "对方律师", "（不认识的人）": "李合伙人" });
  assert.deepEqual(r.plan.authors.map((a) => a.name).sort(), ["Administrator", AI].sort());
});

test("原来待处理的修改在 Word 里被接受或退回：列出来，不当成没发生", () => {
  const d = DOCS[1]!.bytes;
  const at = plain(d);
  const AI = "Kimi Work 法律发行版（AI 建议）";
  const base = editBlockText(editBlockText(d, at[1]!, `${projectDocx(d).blocks[at[1]!]!.text}（甲）`, { author: AI }), at[2]!, `${projectDocx(d).blocks[at[2]!]!.text}（乙）`, { author: AI });
  const back = resolveWhere(base, (c) => (c.after === "（甲）" ? "accept" : "reject")).docx;
  const r = applyImport({ base, incoming: back, current: base, same: true, author: LI }, new Map());
  assert.deepEqual(r.plan.look.map((l) => l.kind), ["pending_resolved", "pending_resolved"]);
  assert.deepEqual(texts(clean(r.docx)), texts(back));
});

test("两边改的不是同一处能合成一句；改到一起的不合", () => {
  assert.equal(mergeText("总价二百万元，三十日内付清。", "总价一百八十万元，三十日内付清。", "总价二百万元，三十日内以转账方式付清。"), "总价一百八十万元，三十日内以转账方式付清。");
  assert.equal(mergeText("三十日内付清。", "十五日内付清。", "六十日内付清。"), null);
});

test("批注标“已解决”不删除；相似度认得出修改稿", () => {
  const d = DOCS[2]!.bytes;
  const at = plain(d);
  const c = editBlockText(d, at[2]!, `${projectDocx(d).blocks[at[2]!]!.text}（改）`, { author: LI, comment: "请核对" });
  const key = commentKey(projectDocx(c).comments[0]!);
  const done = resolveComments(c, new Set([key]));
  assert.equal(projectDocx(done).comments[0]!.resolved, true);
  assert.equal(projectDocx(done).comments.length, 1);
  assert.equal(projectDocx(resolveComments(done, new Set([key]))).comments[0]!.resolved, true);
  assert.ok(docSimilarity(d, c) > 0.9);
  assert.ok(docSimilarity(d, DOCS[12]!.bytes) < 0.3);
  assert.equal(JSON.stringify([...readZipEntries(stripInternalMark(markInternal("a.docx", d, { produceId: "p", baseline: "b" }).bytes)).values()].map(String)).includes(INTERNAL_MARK), false);
});

test("没开修订时改的格式：导出后没再改过的随文件保留；两边都改过、带不过来的要列出来", () => {
  const base = DOCS[0]!.bytes;
  const at = plain(base);
  const bold = raw(base, (xml, ps) => {
    const p = ps[at[3]!]!;
    const px = xml.slice(p.xmlStart, p.xmlEnd).replace(/<w:r(\s[^>]*)?>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?/, (m) => (m.includes("<w:rPr>") ? m.replace("<w:rPr>", "<w:rPr><w:i/>") : `${m}<w:rPr><w:i/></w:rPr>`));
    return xml.slice(0, p.xmlStart) + px + xml.slice(p.xmlEnd);
  });
  const kindsOf = (current: Buffer, same: boolean, incoming = bold) => planImport({ base, incoming, current, same, author: LI }).look.map((l) => l.kind);
  const cur = editBlockText(base, at[6]!, `${projectDocx(base).blocks[at[6]!]!.text}我后来补的。`, { author: "我" });
  assert.ok(kindsOf(cur, false).includes("format_lost"));
  assert.ok(!kindsOf(cur, false, base).includes("format_lost"), "没有改过格式的不提示");
  assert.match(readZipEntries(applyImport({ base, incoming: bold, current: base, same: true, author: LI }, new Map()).docx).get("word/document.xml")!.toString("utf8"), /<w:i\/>/);
});

test("格式改动不漏：颜色、字号、双删除线、底纹、对齐，以及同一段又改字又加删除线的，带不过来都要列", () => {
  const base = DOCS[0]!.bytes;
  const at = plain(base);
  const edit = (f: (px: string) => string, g?: (t: string) => string) =>
    raw(base, (xml, ps) => {
      const p = ps[at[3]!]!;
      const px = f(xml.slice(p.xmlStart, p.xmlEnd));
      return xml.slice(0, p.xmlStart) + (g ? g(px) : px) + xml.slice(p.xmlEnd);
    });
  const run = (inner: string) => (px: string) => px.replace(/<w:r(\s[^>]*)?>(?:<w:rPr>)?/g, (m) => (m.endsWith("<w:rPr>") ? `${m}${inner}` : `${m}<w:rPr>${inner}</w:rPr>`));
  const cur = editBlockText(base, at[6]!, `${projectDocx(base).blocks[at[6]!]!.text}我后来补的。`, { author: "我" });
  const lost = (incoming: Buffer) => planImport({ base, incoming, current: cur, same: false, author: LI }).look.find((l) => l.kind === "format_lost")?.where;
  for (const inner of ['<w:color w:val="FF0000"/>', '<w:dstrike/>', '<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>', '<w:em w:val="dot"/>']) assert.equal(lost(edit(run(inner))), "格式调整 1 处", inner);
  assert.equal(lost(edit((px) => px.replace(/<w:pPr>/, '<w:pPr><w:shd w:val="clear" w:fill="FFFF00"/>'))), "格式调整 1 处");
  assert.equal(lost(edit(run("<w:strike/>"), (px) => px.replace(/(<w:t[^>]*>[^<]{2})[^<]{2}/, "$1悄改"))), "格式调整 1 处", "同一段又改了字");
  assert.equal(lost(edit(run('<w:lang w:eastAsia="zh-CN"/><w:color w:val="auto"/><w:b w:val="0"/>'.replace('<w:b w:val="0"/>', "")))), undefined, "Word 自己补写的不算");
});

test("同一个人写了几条一样的批注：新写的认得出是新的，处理一条只标一条", () => {
  const base = DOCS[0]!.bytes;
  const at = plain(base);
  const put = (d: Buffer, k: number, date: string) => addComments(d, [{ author: "王律师", date, text: "请核对", quote: "", key: { base: projectDocx(d).blocks[k]!.base, nth: 0 } }]);
  const withOne = put(base, at[4]!, "2026-12-01T03:28:10Z");
  const plan = (incoming: Buffer) => planImport({ base: withOne, incoming, current: withOne, same: true, author: LI }).comments.map((c) => c.block);
  const trim = (d: Buffer) => {
    const files = readZipEntries(d);
    files.set("word/comments.xml", Buffer.from(files.get("word/comments.xml")!.toString("utf8").replace(/(w:date="[^"]{16}):\d\d(?:\.\d+)?Z"/g, '$1:00Z"'), "utf8"));
    return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
  };
  assert.deepEqual(plan(trim(withOne)), [], "Word 把时间截到分钟，原来的不当成新的");
  assert.deepEqual(plan(put(base, at[7]!, "2026-12-02T09:00:00Z")), [at[7]!], "删了旧的、在别处写一条同样的字：算新的");
  assert.deepEqual(plan(trim(put(withOne, at[1]!, "2026-12-02T09:00:00Z"))), [at[1]!], "新写的排在前面也不和原有的对调");
  const three = put(put(withOne, at[1]!, "2026-12-02T09:00:00Z"), at[7]!, "2026-12-02T09:00:30Z");
  const c = projectDocx(three).comments;
  const done = projectDocx(resolveComments(three, new Set([commentKey(c.find((x) => x.block === at[1]!)!)]))).comments.filter((x) => x.resolved);
  assert.deepEqual(done.map((x) => x.block), [at[1]!]);
});

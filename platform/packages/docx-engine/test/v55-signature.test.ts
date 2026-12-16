/** V55 真实任务：表名写成正文一行时落款照样右对齐；企业名义的函，单位、部门行随日期右对齐；受文单位不右对齐。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { alignSignature, type DocBlock } from "../src/house-style.ts";

const p = (t: string): DocBlock => ({ kind: "p", runs: [{ text: t }] }) as DocBlock;
const shape = (b: DocBlock[]) => b.map((x) => `${x.kind}:${"text" in x ? x.text : "runs" in x ? x.runs.map((r) => r.text).join("") : ""}`);

test("答辩状：落款 + 附 + “被告证据目录：”一行 + 表", () => {
  const out = alignSignature([p("此致"), p("某某人民法院"), p("答辩人：甲有限公司（盖章）"), p("法定代表人或授权代理人（签名）："), p("年　　月　　日"), p("附：答辩状副本1份；证据目录及证据1套。"), p("被告证据目录："), { kind: "table", rows: [[[{ text: "编号" }]]] } as DocBlock]);
  assert.deepEqual(shape(out).slice(2, 7), ["right:答辩人：甲有限公司（盖章）", "right:法定代表人或授权代理人（签名）：", "right:年　　月　　日", "p:附：答辩状副本1份；证据目录及证据1套。", "h1:被告证据目录"]);
  assert.equal((out[6] as { pageBreakBefore?: boolean }).pageBreakBefore, true);
});

test("企业催告函：单位、部门、日期都右对齐；联系方式不动", () => {
  const out = alignSignature([p("联系邮箱：a@example.com"), p("甲精密制造有限公司"), p("法务部"), p("2026年11月9日")]);
  assert.deepEqual(shape(out), ["p:联系邮箱：a@example.com", "right:甲精密制造有限公司", "right:法务部", "right:2026年11月9日"]);
});

test("“此致”下面的单位是受文方，不当作落款", () => {
  const out = alignSignature([p("此致"), p("乙有限公司"), p("2026年11月9日")]);
  assert.equal(out[1]!.kind, "p");
});

test("附页的表后面还有说明文字、附页不止一个：落款照样右对齐，附页各自另起一页", () => {
  const table = { kind: "table", rows: [[[{ text: "编号" }]]] } as DocBlock;
  const out = alignSignature([p("此致"), p("某某人民法院"), p("具状人：甲有限公司（盖章）"), p("年　　月　　日"), p("附：证据目录1份；违约金计算表1份。"), p("证据目录"), table, p("说明：以上均为复印件，原件开庭时提交。"), p("违约金计算表"), table]);
  const s = shape(out);
  assert.ok(s.includes("right:具状人：甲有限公司（盖章）") && s.includes("right:年　　月　　日"), JSON.stringify(s));
  const pages = out.filter((b) => (b as { pageBreakBefore?: boolean }).pageBreakBefore === true).map((b) => ("text" in b ? b.text : ""));
  assert.deepEqual(pages, ["证据目录", "违约金计算表"]);
});

test("“某某公司之诉讼代理人（签名）：____”认得出，和日期、受文机关同页", () => {
  const out = alignSignature([p("综上，请求支持原告的诉讼请求。"), p("此致"), p("某某市某某区人民法院"), p("原告某某精密机械有限公司之诉讼代理人（签名）：________"), p("日期：____年____月____日")]);
  assert.deepEqual(shape(out).slice(3), ["right:原告某某精密机械有限公司之诉讼代理人（签名）：________", "right:日期：____年____月____日"]);
  assert.deepEqual(out.map((b) => (b as { keepNext?: boolean }).keepNext === true), [false, true, true, true, false]);
  // 正文里提到签名的一句话不算
  assert.equal(alignSignature([p("请在本页确认后由经办人签名（签名）并寄回。"), p("2026年11月9日")])[0]!.kind, "p");
});

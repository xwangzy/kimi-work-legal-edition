/**
 * 第 76 批 L 回归（m25-L-1 答辩书，评分 18 未通过）：落款（答辩人、签署人、日期）按正文首行缩进排、没有右对齐；受文机关没有顶格。
 * 原因：落款之后的“附：1. 本答辩书副本1份；”还有续行“　　2. 证据目录1份。”——续行不以“附”开头，原先只跳过“附：”开头的行，
 * 落款没被认出；“此致”下一行的受文机关一直按正文首行缩进排。原句取自该卡成果最后几段。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { alignSignature, createDocx, readZipEntries } from "../src/index.ts";

const paras = (buf: Buffer) =>
  (readZipEntries(buf).get("word/document.xml")!.toString("utf8").match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).map((p) => ({
    text: [...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(""),
    style: /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] ?? "",
    flush: /<w:ind w:firstLineChars="0" w:firstLine="0"\/>/.test(p),
  }));

const END = [
  "综上，请上海市浦东新区劳动人事争议仲裁委员会依法支持公司的答辩请求。",
  "此致",
  "上海市浦东新区劳动人事争议仲裁委员会",
  "答辩人：上海澜栖智能科技有限公司（盖章）",
  "法定代表人或委托代理人：【待填】",
  "日期：　　　　年　　月　　日",
];

test("落款后附清单带编号续行：落款三行仍右对齐，附清单不动；受文机关顶格", () => {
  const doc = paras(createDocx("劳动仲裁答辩书", [{ heading: "答辩意见", paragraphs: [...END, "附：1. 本答辩书副本1份；", "　　2. 证据目录1份。"] }]));
  const by = (t: string) => doc.find((p) => p.text.includes(t))!;
  for (const t of ["答辩人：上海澜栖", "法定代表人或委托代理人", "日期："]) assert.equal(by(t).style, "KwlRight", t);
  assert.equal(by("附：1.").style, "KwlBody", "附清单按正文排");
  assert.equal(by("2. 证据目录").style, "KwlBody");
  assert.equal(doc.find((p) => p.text === "上海市浦东新区劳动人事争议仲裁委员会")!.flush, true, "受文机关顶格");
  assert.equal(by("综上，请上海市").flush, false, "正文照旧首行缩进");
});

test("没有附清单、只有一行“附：”的照旧；“此致”后接的是长句时不改缩进", () => {
  const a = paras(createDocx("劳动仲裁答辩书", [{ heading: "答辩意见", paragraphs: [...END, "附：本答辩书副本1份。"] }]));
  assert.equal(a.find((p) => p.text.startsWith("答辩人："))!.style, "KwlRight");
  const b = paras(createDocx("劳动仲裁答辩书", [{ heading: "答辩意见", paragraphs: ["此致", "敬礼。我方保留进一步补充答辩意见的权利，并请仲裁委员会依法审查。", "答辩人：上海澜栖智能科技有限公司"] }]));
  assert.equal(b.find((p) => p.text.startsWith("敬礼"))!.flush, false);
});

test("以“原告”“被告”起头的整句不是落款：文末的论述照正文排（V55 走查：对外版答辩状最后一句被右对齐）", () => {
  const p = (t: string) => ({ kind: "p", runs: [{ text: t }] }) as any;
  for (const t of ["原告主张的违约金过高，应予调减。", "被告已按约付款", "申请人主张的加班费，没有证据支持"]) {
    const last = alignSignature([p("二、答辩理由"), p(t)]).at(-1)!;
    assert.equal(last.kind, t === "被告已按约付款" ? "right" : "p", t);
  }
  assert.equal(alignSignature([p("正文。"), p("原告：甲公司（盖章）")]).at(-1)!.kind, "right");
  assert.equal(alignSignature([p("正文。"), p("被告 乙公司")]).at(-1)!.kind, "right");
});

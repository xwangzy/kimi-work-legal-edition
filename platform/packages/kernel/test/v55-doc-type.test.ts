/** 文书类型的认法（D-460）：文件名 → 标题 → 任务登记的主交付物。改个文件名，核对规则照样查。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assignDocTypes, plainOutput, typedMaterial, typedName, typeFromTitle } from "../src/services/doc-type.ts";
import { checkFilingForm } from "../src/services/filing-form-check.ts";
import type { AmountDoc } from "../src/services/amount-check.ts";

const para = (text: string) => [{ where: "第 1 段", text }];

test("标题当类型：以文书名收尾的短行才算，正文的一句话不算", () => {
  assert.equal(typeFromTitle("民事答辩状"), "民事答辩状");
  assert.equal(typeFromTitle("民 事 答 辩 状（草稿）"), "民事答辩状");
  assert.equal(typeFromTitle("关于甲公司证据的质证意见"), "关于甲公司证据的质证意见");
  assert.equal(typeFromTitle("请贵院收到本答辩状后，依法驳回。"), null);
  assert.equal(typeFromTitle("甲公司诉乙公司"), null);
  assert.equal(plainOutput("民事答辩状（草稿）.docx"), "民事答辩状");
});

test("成果改了文件名：标题认得出用标题；只剩一份认不出的 Word，用任务登记的主交付物", () => {
  const docs = [
    { filename: "甲案-终稿.docx", kind: "docx" as const, title: "民事答辩状" },
    { filename: "提交前核对清单.xlsx", kind: "xlsx" as const },
  ];
  assert.deepEqual(assignDocTypes(docs, null).map(typedName), ["甲案-终稿.docx 民事答辩状", "提交前核对清单.xlsx"]);
  const bare = [{ filename: "甲案-终稿.docx", kind: "docx" as const, title: "甲公司与乙公司" }, docs[1]!];
  assert.equal(typedName(assignDocTypes(bare, "民事答辩状（草稿）.docx")[0]!), "甲案-终稿.docx 民事答辩状");
  // 两份都认不出，不猜
  assert.deepEqual(assignDocTypes([bare[0]!, { ...bare[0]!, filename: "甲案-二稿.docx" }], "民事答辩状（草稿）.docx").map(typedName), ["甲案-终稿.docx", "甲案-二稿.docx"]);
  // 已经有一份是主交付物，另一份不猜
  assert.equal(typedName(assignDocTypes([bare[0]!, { filename: "民事答辩状.docx", kind: "docx" as const, title: "" }], "民事答辩状（草稿）.docx")[0]!), "甲案-终稿.docx");
});

test("案名里的“合同纠纷”不算文书名：标题、任务登记的主交付物照样认", () => {
  const f = "甲公司买卖合同纠纷案_终稿.docx";
  assert.equal(typedName(assignDocTypes([{ filename: f, kind: "docx" as const, title: "民事答辩状" }], null)[0]!), `${f} 民事答辩状`);
  assert.equal(typedName(assignDocTypes([{ filename: f, kind: "docx" as const, title: "" }], "民事答辩状（草稿）.docx")[0]!), `${f} 民事答辩状`);
  // 真是合同稿的，不因为任务登记了审查意见就改认
  assert.equal(typedName(assignDocTypes([{ filename: "增资协议（修订稿）.docx", kind: "docx" as const, title: "增资协议" }], "合同审查意见书.docx")[0]!), "增资协议（修订稿）.docx");
});

test("客户把起诉状存成“扫描件1”：按开头几行的标题认；文件名写明的不改", () => {
  assert.equal(typedName(typedMaterial({ filename: "扫描件1.pdf", content: "民事起诉状\n原告：甲公司\n" })), "扫描件1.pdf 民事起诉状");
  assert.equal(typedName(typedMaterial({ filename: "证据1.pdf", content: "甲公司与乙公司往来\n" })), "证据1.pdf");
  assert.equal(typedName(typedMaterial({ filename: "02-证据清单.docx", content: "民事起诉状\n" })), "02-证据清单.docx");
  // 泛词与案名不算写明
  assert.equal(typedName(typedMaterial({ filename: "买卖合同纠纷-扫描件.pdf", content: "民事起诉状\n" })), "买卖合同纠纷-扫描件.pdf 民事起诉状");
  assert.equal(typedName(typedMaterial({ filename: "设备买卖合同.docx", content: "设备买卖合同\n甲方：" })), "设备买卖合同.docx");
});

test("反向对照：同一段文字，文件名叫“民事答辩状”和叫“甲案-终稿”，查出的问题一样", () => {
  const text = "双方于某年签订合同。答辩人按期交货。原告已经验收。原告此后正常使用。原告从未提出异议。双方另有往来。答辩人多次催款。综上，答辩人不同意原告的主张。";
  const named: AmountDoc = { filename: "民事答辩状.docx", kind: "docx", title: "民事答辩状", paragraphs: para(text), rows: [] };
  const renamed = assignDocTypes([{ ...named, filename: "甲案-终稿.docx" }], null);
  const keys = (d: readonly AmountDoc[]) => checkFilingForm(d).map((x) => x.key.split("|")[0]);
  assert.ok(keys([named]).length > 0, "这段文字本身要能查出问题，否则对照没有意义");
  assert.deepEqual(keys(renamed), keys([named]));
  assert.deepEqual(keys([{ ...named, filename: "甲案-终稿.docx" }]), [], "不补认类型就查不出来：正是要修的毛病");
});

test("守卫：确定性核对里认文书类型不再直接用 filename", () => {
  for (const f of ["cross-exam-check", "filing-form-check", "review-opinion-check", "unseen-claim-check", "own-record-check", "outline-basis-check"])
    assert.doesNotMatch(readFileSync(new URL(`../src/services/${f}.ts`, import.meta.url), "utf8"), /\.test\(\w+\.filename\)/, f);
  // 签发页、对外导出按 docNameOf 认；只有不是 Word 的才直接看文件名
  for (const f of ["signoff", "external-export"]) assert.equal((readFileSync(new URL(`../src/services/${f}.ts`, import.meta.url), "utf8").match(/docTypeOf\(art\.filename\)/g) ?? []).length, f === "signoff" ? 1 : 0, f);
});

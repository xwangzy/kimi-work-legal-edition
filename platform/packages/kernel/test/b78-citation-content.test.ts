/**
 * 第 78 批（V52）内置法规库 A/B/C 对照 Q18：“《劳动合同法》第八十二条规定，……每月支付三倍的工资”此前判“来源与适用版本已核，内容支持待判”放过；
 * 北大法宝引用核验逐字比对能抓。现在：引用后紧跟“规定，……”或引号转述的，倍数、百分比、日数、月数与库内原文对不上 → content_mismatch 判错。
 * 律师自己的计算（“依据第八十二条，应支付 11 个月的二倍工资”）不当转述核；同一条里别处另有这个数也不算对上（公司法第五十二条）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openLawdb } from "@zr-legal/lawdb";
import { CitationState } from "@zr-legal/domain";
import { citationsVerify, quantityMismatch } from "../src/tools/tools/citations.ts";
import { reasonText } from "../src/services/artifact-citations.ts";
import { LAWDB_SHIPPED } from "./helpers.ts";

const signerPub = JSON.parse(readFileSync(fileURLToPath(new URL("../../../content/keys/content-signing-dev.pub.json", import.meta.url)), "utf8")).publicKeyPem;
const lawdb = openLawdb(LAWDB_SHIPPED, { expectedSignerPubPem: signerPub });
const one = (text: string) => citationsVerify(lawdb, { text, as_of: "2026-12-08" }).verdicts[0]!;
const L82 = "《中华人民共和国劳动合同法》第八十二条规定，用人单位自用工之日起超过一个月不满一年未与劳动者订立书面劳动合同的，应当向劳动者每月支付";

test("转述的倍数与原文不符：三倍 → 判错，写明原文是二倍；律师看的一句话也写明", () => {
  const v = one(`${L82}三倍的工资。`);
  assert.equal(v.state, CitationState.intercepted);
  assert.match(v.reasons.join(), /content_mismatch:转述里的“三倍”.*原文是“二倍”/);
  assert.match(reasonText(v) ?? "", /三倍.*二倍.*请按原文改正/);
});

test("转述与原文一致、律师自己的计算、无转述：都不判错", () => {
  assert.equal(one(`${L82}二倍的工资。`).state, CitationState.supportPending);
  assert.equal(one("依据《中华人民共和国劳动合同法》第八十二条，公司应向张某支付11个月的二倍工资差额，自2024年3月1日起算。").state, CitationState.supportPending);
  assert.equal(one("《中华人民共和国劳动合同法》第三十七条规定，劳动者提前三十日以书面形式通知用人单位，可以解除劳动合同。").state, CitationState.supportPending);
  assert.equal(one("《中华人民共和国劳动合同法》第八十二条。").state, CitationState.supportPending);
});

test("期限与比例：公司法第五十二条宽限期写成三十日（同条别处有“三十日内”也不算对上）；合同编通则解释第六十五条写成百分之五十", () => {
  const a = one("《中华人民共和国公司法》第五十二条规定，宽限期自公司发出催缴书之日起，不得少于三十日。");
  assert.equal(a.state, CitationState.intercepted);
  assert.match(a.reasons.join(), /“三十日”.*原文是“六十日”/);
  const b = one("《最高人民法院关于适用〈中华人民共和国民法典〉合同编通则若干问题的解释》第六十五条规定：“约定的违约金超过造成损失的百分之五十的，人民法院一般可以认定为过分高于造成的损失”。");
  assert.match(b.reasons.join(), /“百分之五十”.*原文是“百分之三十”/);
});

test("quantityMismatch：日期里的“1日”不算期间；原文没有这一单位不判；两、百分号同义", () => {
  assert.equal(quantityMismatch("自2024年3月1日起", "应当在三十日内"), null);
  assert.equal(quantityMismatch("违约金为三倍", "约定的违约金过分高于造成的损失的"), null);
  assert.equal(quantityMismatch("支付两倍工资", "支付二倍的工资"), null);
  assert.equal(quantityMismatch("超过损失的30%", "超过造成损失的百分之三十的"), null);
  assert.deepEqual(quantityMismatch("超过损失的50%", "超过造成损失的百分之三十的"), { said: "50%", actual: ["百分之三十"] });
});

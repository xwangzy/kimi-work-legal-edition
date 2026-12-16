/** 引号里的条文对法规库原文（V55 第 31 轮真实复验：解释（一）第四十七条的但书少写“用人单位”四个字，没有任何核对发现）。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openLawdb } from "@zr-legal/lawdb";
import type { AmountDoc } from "../src/services/amount-check.ts";
import { checkStatuteQuotes } from "../src/services/statute-quote-check.ts";

const repo = (p: string) => new URL(`../../../${p}`, import.meta.url);
const pub = Object.values(JSON.parse(readFileSync(repo("content/keys/content-signing-dev.pub.json"), "utf8")) as Record<string, string>).find((v) => /BEGIN PUBLIC/.test(v))!;
const lawdb = openLawdb(repo("content/lawdb/dist/lawdb.sqlite").pathname.replace(/%20/g, " "), { expectedSignerPubPem: pub });
const run = (text: string) => checkStatuteQuotes(lawdb, [{ filename: "劳动仲裁答辩书.docx", kind: "docx", paragraphs: [{ where: "第 1 段", text }], rows: [] } as AmountDoc]);
const ART = "《最高人民法院关于审理劳动争议案件适用法律问题的解释（一）》第四十七条规定";

test("引号里少了字 → 必改，并给出原文；中间又提到别的条也认得出是哪一条", () => {
  const r = run(`${ART}，未按照劳动合同法第四十三条规定事先通知工会的，“但起诉前已经补正有关程序的除外”。`);
  assert.equal(r.length, 1);
  assert.equal(r[0]!.must, true);
  assert.match(r[0]!.problem, /第四十七条/);
  assert.match(r[0]!.problem, /但起诉前用人单位已经补正有关程序的除外/);
});

test("照原文引、用省略号跳着引、引的是手册或别的话、库里没有的法：都不报", () => {
  assert.equal(run(`${ART}，“但起诉前用人单位已经补正有关程序的除外”。`).length, 0);
  assert.equal(run(`${ART}：“建立了工会组织的用人单位解除劳动合同符合劳动合同法第三十九条、第四十条规定……但起诉前用人单位已经补正有关程序的除外”。`).length, 0);
  assert.equal(run("依照《中华人民共和国劳动合同法》第三十九条，《员工手册》第7.1款写明“连续旷工三日以上的，公司可以解除劳动合同”。").length, 0);
  assert.equal(run("依照《中华人民共和国劳动合同法》第三十九条，申请人称“部门负责人已经同意我在家里休息三天”。").length, 0);
  assert.equal(run("《某市不存在的规定》第三条规定，“用人单位应当在三十日内办理完毕”。").length, 0);
});

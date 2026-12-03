/**
 * 第 76 批真实回归（L-cr1 设备采购合同审查）：助手写进修订稿第 10.1 条的“乙方既有……知识产权仍归乙方，但乙方应确保甲方……”
 * 在回读（docx_compare 结果送给模型）时被令牌化成“……仍归乙方，〔自然人·…〕方应确保……”——角色词“乙方”跳过逗号后，把姓氏表里的
 * “但”加上下一个代称的“乙”读成了姓名“但乙”。交付件本身的字节没有代号（导出与令牌形态都还是“但乙方”），但独立复核在令牌视图里看到
 * “〔自然人〕方应确保”当成代号漏进交付件报必须修改，修正段按锚点把它改成“乙方”，最终把“但”删掉了。
 * 修法：姓氏字后面紧接合同当事人代称时不读姓名；已学进事项令牌表的“但甲 / 但乙 / 但丙 / 但丁”退役。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { MatterTokenizer, recognizeNames, restoreTokens, stillLooksLikeName } from "../src/index.ts";

const KEY = randomBytes(32);

test("合同条款里“代称，连词/介词 + 代称”不认作姓名，原文不变", () => {
  for (const t of [
    "乙方既有通用技术、工具和基础平台的知识产权仍归乙方，但乙方应确保甲方能够完整使用、修改和维护定制成果。",
    "甲方有权解除合同，但甲方应提前十五日书面通知。",
    "本合同项下的风险自交付时转移至买方，但卖方应继续承担质量保证责任。",
    "乙方，于甲方书面确认后开始实施。",
    "甲方，向乙方支付首期款项。",
    "丙方，将乙方的履约情况书面告知甲方。",
    "转让方承诺不竞争，但受让方应支付相应补偿。",
  ]) {
    assert.deepEqual([...recognizeNames(t)], [], t);
    assert.equal(new MatterTokenizer({ matterKey: KEY }).tokenize(t).text, t, t);
  }
});

test("代称后写明的真名照常认出（含姓“但”、名里有“甲乙”的写法）", () => {
  const cases: [string, string][] = [
    ["乙方：但晓明，身份证号见附件。", "但晓明"],
    ["甲方：王乙，男，1980年生。", "王乙"],
    ["证人但明华陈述了当晚经过。", "但明华"],
    ["原告：张甲，男。", "张甲"],
  ];
  for (const [text, name] of cases) {
    assert.ok(recognizeNames(text).has(name), `${text} 认出：${[...recognizeNames(text)].join("、")}`);
    assert.ok(!new MatterTokenizer({ matterKey: KEY }).tokenize(text).text.includes(name), text);
  }
});

test("已学进事项令牌表的“但乙”：不再匹配新文字，旧代号照常还原", () => {
  assert.equal(stillLooksLikeName("但乙"), false);
  assert.equal(stillLooksLikeName("但晓明"), true);
  const old = new MatterTokenizer({ matterKey: KEY });
  const stale = old.tokenFor("person", "但乙", "recognizer");
  const t = new MatterTokenizer({ matterKey: KEY, table: old.table() });
  const text = "知识产权仍归乙方，但乙方应确保甲方能够完整使用。";
  assert.equal(t.tokenize(text).text, text);
  assert.equal(restoreTokens(`仍归乙方，${stale.token}方应确保`, t.table()).text, "仍归乙方，但乙方应确保");
});

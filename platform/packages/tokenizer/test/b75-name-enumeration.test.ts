/**
 * 第 75 批（V49）S-7：没有当事人词典时漏抓的两类姓名（第 74 批安全审查第三轮 SR3-P3，既有漏抓，不是第 74 批引入）——
 * “保安张伟、李娜在场”里顿号后的“李娜”、“上海云启科技有限公司（以下简称“云启”）与刘建国签约”里的“刘建国”以真名发给了模型。
 * 修法（names.ts 第 11 条）：已识别姓名之后用“、 / 以及 / 和 / 及 / 与”并列的姓名；“与 / 和 / 同 / 跟 + 姓名 + 共同行为”里的姓名。
 * 读名与职务那一支一样严（须含常见名字用字、词头型姓氏只认三字名、常用词与退役值不认），同一段里是机构、地名的写法不认。只收紧：原有识别不变。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatterTokenizer, findTokens, recognizeNames, suspectedNames } from "../src/index.ts";

const KEY = Buffer.alloc(32, 75);
const tz = () => new MatterTokenizer({ matterKey: KEY });
const tok = (s: string) => tz().tokenize(s).text;
const names = (s: string) => [...recognizeNames(s)].sort();
const suspects = (s: string) => suspectedNames(tok(s)).map((x) => `${x.value}:${x.cue}`);

test("审查原句一：“保安张伟、李娜在场”——顿号后的李娜也换成代号；同一人同一代号；二次检测无残留", () => {
  const s = "保安张伟、李娜在场";
  const r = tz().tokenize(s);
  assert.doesNotMatch(r.text, /张伟|李娜/, r.text);
  assert.equal(findTokens(r.text).length, 2, r.text);
  assert.deepEqual(suspectedNames(r.text), []);
  const later = tz().tokenize("保安张伟、李娜在场。经核，李娜称当晚未见车辆。");
  assert.doesNotMatch(later.text, /李娜/, later.text);
  const token = later.entries.find((e) => e.value === "李娜")!.token;
  assert.equal(later.text.split(token).length - 1, 2, "同一人两处同一代号");
});

test("审查原句二：“（以下简称“云启”）与刘建国签约”——刘建国换成代号，机构名称与简称保留；同一人同一代号", () => {
  const s = "上海云启科技有限公司（以下简称“云启”）与刘建国签约";
  const r = tz().tokenize(s);
  assert.doesNotMatch(r.text, /刘建国/, r.text);
  assert.ok(r.text.startsWith("上海云启科技有限公司（以下简称“云启”）与〔自然人·"), r.text);
  assert.ok(r.text.endsWith("〕签约"), r.text);
  assert.deepEqual(suspectedNames(r.text), []);
  const later = tz().tokenize(`${s}。刘建国此后离职，刘建国、王芳均未到庭。`);
  assert.doesNotMatch(later.text, /刘建国|王芳/, later.text);
  const token = later.entries.find((e) => e.value === "刘建国")!.token;
  assert.equal(later.text.split(token).length - 1, 3, later.text);
});

test("并列：已识别姓名之后的“、 / 以及 / 和 / 及 / 与”，可隔括注，可连续多项", () => {
  const cases: [string, string[]][] = [
    ["保安张伟、李娜、王芳在场。", ["张伟", "李娜", "王芳"]],
    ["保安张伟和李娜当场表示不知情。", ["张伟", "李娜"]],
    ["司机刘建国及王芳在场。", ["刘建国", "王芳"]],
    ["保安张伟以及李娜在场。", ["张伟", "李娜"]],
    ["保安张伟、 李娜在场。", ["张伟", "李娜"]],
    ["保安张伟（东门）、李娜（西门）在场。", ["张伟", "李娜"]],
    ["保安张伟、李娜等人在场。", ["张伟", "李娜"]],
    ["保安张伟、李娜两人在场。", ["张伟", "李娜"]],
    ["保安张伟、李娜，均称没有看到。", ["张伟", "李娜"]],
    ["证人周卫东、欧阳娜娜出庭。", ["周卫东", "欧阳娜娜"]],
    // 由“与某某签约”认出的姓名同样作并列的锚点
    ["原告与刘建国签约，刘建国、王芳、李娜在场。", ["刘建国", "王芳", "李娜"]],
  ];
  for (const [s, want] of cases) {
    assert.deepEqual(names(s), [...want].sort(), s);
    const out = tok(s);
    for (const n of want) assert.ok(!out.includes(n), `${s} → ${out}`);
    assert.deepEqual(suspectedNames(out), [], s);
  }
});

test("并列：当事人词典与事项令牌表里的姓名也作锚点（令牌化时它们已遮盖）", () => {
  const withDict = new MatterTokenizer({ matterKey: KEY, parties: [{ name: "张伟", kind: "person" }] });
  const a = withDict.tokenize("张伟、李娜在场。另，李娜、王芳均称没有看到。").text;
  assert.doesNotMatch(a, /张伟|李娜|王芳/, a);
  // 前一段学进令牌表的姓名，在后一段里作锚点
  const t = tz();
  t.tokenize("保安张伟在场。");
  const b = t.tokenize("张伟、李娜均称没有看到。").text;
  assert.doesNotMatch(b, /张伟|李娜/, b);
  // 只替换已知名单（D-157）不做规则识别，也不因并列学进新姓名
  assert.equal(tz().tokenize("保安张伟、李娜在场。", { knownOnly: true }).text, "保安张伟、李娜在场。");
});

test("“与 / 和 / 同 / 跟 + 姓名 + 共同行为”：各种右边", () => {
  const cases: [string, string][] = [
    ["甲方与刘建国签订劳动合同。", "刘建国"],
    ["甲方与刘建国于2025年3月1日签订劳动合同。", "刘建国"],
    ["甲方与刘建国于 2025 年 3 月签订《借款合同》。", "刘建国"],
    ["原告与王芳协商还款。", "王芳"],
    ["原告同李娜见面。", "李娜"],
    ["原告跟王芳联系。", "王芳"],
    ["原告与刘建国多次协商未果。", "刘建国"],
    ["原告与王芳就还款事宜达成一致。", "王芳"],
    ["原告与王芳结婚。", "王芳"],
    ["原告于2015年与王芳登记结婚，婚后育有一子。", "王芳"],
    ["原告与陈立新通话。", "陈立新"],
    ["原告与刘洋商定价格。", "刘洋"],
    ["原告与张伟发生争执。", "张伟"],
    ["与王芳同时签署补充协议。", "王芳"],
    ["与李明联系。", "李明"],
    ["与李娜一起前往。", "李娜"],
    ["被告与欧阳娜娜签约。", "欧阳娜娜"],
    ["同意与王芳协商。", "王芳"],
    ["与此同时，与王芳协商。", "王芳"],
  ];
  for (const [s, name] of cases) {
    assert.deepEqual(names(s), [name], s);
    const out = tok(s);
    assert.ok(!out.includes(name), `${s} → ${out}`);
    assert.equal(findTokens(out).length, 1, out);
  }
});

test("反例：不是姓名的不认，原文不变，二次检测不多提", () => {
  const negatives = [
    // 审查与任务清单列明的
    "本协议与本合同具有同等效力。", "与其他债权人协商一致。", "与原告协商未果。", "与被告签订借款合同。", "与对方协商解除。", "与公司签订劳动合同。",
    "与甲方签约。", "与乙方协商。", "与银行签订贷款合同。", "双方和解结案。", "双方达成和解协议并签订。", "与此同时，被告已经离职。", "与之相关的证据已提交。",
    "与上述合同一并履行。", "与本案存在利害关系。", "与有关部门联系。", "同时签订补充协议。", "同意与对方协商。",
    "合同、协议均已签订。", "原告、被告均到庭。", "甲方、乙方签字盖章。",
    // 地名、商号、机构
    "与王府井签约。", "与高新区管委会联系。", "与高新区管委会签订合作协议。", "与平安银行签订贷款合同。", "与华为签约。", "与万科签约。", "与苏州分公司签约。",
    "与国泰签约。", "与明星签约。", "与仲裁委联系。",
    // 角色、身份与单位
    "与劳动者签订劳动合同。", "与员工签订劳动合同。", "与用人单位协商。", "与施工方协商。", "与包工头协商。", "与申请人协商。",
    // 成语与词中的“与 / 和 / 同 / 跟”
    "与时俱进。", "与日俱增。", "参与谈判签约。", "合同金额签订后支付。", "本合同王芳签约后生效。", "共同签署本协议。", "跟进处理。", "鞋跟断裂。",
    "双方协商一致，与合同约定不符。",
    // 关系词、事物
    "与金额存在差异。", "与成本之间的差额。", "郑州与许昌之间的路段。", "与王芳之间的借贷关系。", "与王芳存在借贷关系。",
    // 隐名与称呼（称呼只在姓氏属于已知自然人时识别，见下一条）
    "与张某签约。", "与王某某签约。", "与王总签约。", "与李工协商。",
  ];
  for (const s of negatives) {
    assert.deepEqual(names(s), [], s);
    assert.equal(tok(s), s, s);
    assert.deepEqual(suspects(s), [], s);
  }
});

test("反例：前项是已识别姓名，后项不是姓名的不并列", () => {
  const cases: [string, string[]][] = [
    ["会计王磊和财务确认。", ["王磊"]],
    ["保安张伟与公司签订劳动合同。", ["张伟"]],
    ["保安张伟、保洁、司机在场。", ["张伟"]],
    ["证人周卫东与原告协商。", ["周卫东"]],
    ["会计王磊与平安银行签订贷款合同。", ["王磊"]],
    ["司机刘建国、高新区管委会均确认。", ["刘建国"]],
  ];
  for (const [s, want] of cases) assert.deepEqual(names(s), want, s);
});

test("同一段里是机构简称、机构字号或地名的写法：两支都不认", () => {
  for (const s of [
    "浙江吉利控股集团有限公司（以下简称“吉利”）。双方确认，原告与吉利签约。",
    "苏宁易购集团股份有限公司已付款。原告与苏宁签约。",
    "许昌市中级人民法院受理。原告与许昌签约。",
    "保安张伟、康佳在场。康佳集团另行确认。",
  ]) {
    const out = tok(s);
    for (const n of ["吉利", "苏宁", "许昌", "康佳"]) if (s.includes(n)) assert.ok(out.includes(n), `${s} → ${out}`);
  }
  // 简称定义里的另一方照常认出（审查原句的写法）
  assert.deepEqual(names("浙江吉利控股集团有限公司（以下简称“吉利”）与刘建国签约。"), ["刘建国"]);
});

test("口径与现有一致：“张三、李四”只在强上下文里认；称呼只在姓氏已知时认；规则不认的交二次检测", () => {
  // “张三”“李四”的名字不是常见名字用字：无上下文不认，角色词后照旧认（listNames），职务、并列与“与某某”两支不认
  assert.deepEqual(names("张三、李四在场。"), []);
  assert.deepEqual(names("被告：张三、李四。"), ["张三", "李四"]);
  assert.deepEqual(names("保安张伟、张三在场。"), ["张伟"]);
  assert.deepEqual(names("与张三签约。"), []);
  // 称呼：本事项已有王姓自然人时，“与王总签约”由昵称那一步换掉
  assert.doesNotMatch(tok("被告王明系公司总经理。原告与王总签约。"), /王明|王总/);
  // 词头型姓氏的两字名（高峰、方明）规则不认，仍由二次检测按“与已替换的代号并列”提示
  assert.deepEqual(names("保安张伟、高峰在场。"), ["张伟"]);
  assert.deepEqual(suspects("保安张伟、高峰在场。"), ["高峰:beside_person_token"]);
  assert.deepEqual(suspects("保安张伟、方明在场。"), ["方明:beside_person_token"]);
  assert.deepEqual(names("与高峰签约。"), []);
});

test("只收紧：原有角色词、称谓、职务与言语动词的识别不变", () => {
  assert.deepEqual(names("被告：王明、李四"), ["李四", "王明"]);
  assert.deepEqual(names("证人周杰伦、刘德华出庭作证。"), ["刘德华", "周杰伦"]);
  assert.deepEqual(names("会计王磊、出纳李娜签字。"), ["李娜", "王磊"]);
  assert.deepEqual(names("保安张伟、原告李四在场。"), ["张伟", "李四"].sort());
  assert.deepEqual(names("与刘建国签署合同。"), ["刘建国"]);
  assert.deepEqual(names("苏宁表示同意。"), ["苏宁"], "言语动词那一支照旧（不在本批改动范围）");
});

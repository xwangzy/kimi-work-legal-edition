/**
 * 第 79 批：逐框识别后的版面还原、CTC 解码、认不准的字与关键字段校验（身份证号 / 信用代码校验位、日期、大写金额）。
 * 纯函数，不加载模型；数据全部虚构。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readLowerAmount, creditCodeValid, ctcDecode, idNumberValid, keyFieldIssues, layoutLines, parseCnAmount, toRect, uncertainInLine, uncertainNote } from "../src/index.ts";

test("toRect：矩形与四点坐标都认；没有坐标返回 null", () => {
  assert.deepEqual(toRect({ x: 1, y: 2, width: 3, height: 4 }), { x: 1, y: 2, width: 3, height: 4 });
  assert.deepEqual(toRect([[10, 20], [30, 20], [30, 28], [10, 28]]), { x: 10, y: 20, width: 20, height: 8 });
  assert.equal(toRect(null), null);
});

test("layoutLines：同一水平线的框排成一行，远的写“ | ”、近的写空格；上下两行分开", () => {
  const box = (x: number, y: number, w = 40, h = 20) => ({ x, y, width: w, height: h });
  const lines = layoutLines([
    { text: "金额", score: 0.99, box: box(300, 102) },
    { text: "户名", score: 0.98, box: box(10, 100) },
    { text: "张三", score: 0.6, box: box(65, 101) },
    { text: "第二行", score: 0.97, box: box(10, 140, 60) },
  ]);
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!.text, "户名 张三 | 金额");
  assert.deepEqual(lines[0]!.offsets, [0, 3, 8]);
  assert.equal(lines[0]!.minScore, 0.6);
  assert.equal(lines[1]!.text, "第二行");
});

test("ctcDecode：去空白、合并重复、逐字记最高概率", () => {
  const dict = ["", "甲", "乙", " "];
  const C = dict.length;
  const frames = [
    [0.1, 0.9, 0, 0], // 甲
    [0.1, 0.8, 0, 0], // 甲（重复，合并）
    [0.9, 0.05, 0.05, 0], // blank
    [0.3, 0.6, 0.1, 0], // 甲（空白隔开，新字）
    [0.2, 0, 0.7, 0.1], // 乙
  ];
  const r = ctcDecode(frames.flat(), frames.length, C, dict);
  assert.equal(r.text, "甲甲乙");
  assert.deepEqual(r.chars.map((c) => c.c), ["甲", "甲", "乙"]);
  assert.equal(r.chars[0]!.p, 0.9);
  assert.equal(r.chars[1]!.p, 0.6);
});

test("uncertainInLine：金额里的数字 < 0.8 记关键字段；普通字 < 0.5 才记；标点、短行不记", () => {
  const line = "借款金额为50000元，";
  const ps = [0.99, 0.99, 0.99, 0.99, 0.99, 0.99, 0.7, 0.75, 0.99, 0.99, 0.99, 0.3];
  const spans = uncertainInLine([...line].map((c, i) => ({ c, p: ps[i]! })), line, 100);
  assert.equal(spans.length, 1);
  assert.equal(spans[0]!.text, "00");
  assert.equal(spans[0]!.start, 106);
  assert.equal(spans[0]!.key, true);
  assert.equal(spans[0]!.minP, 0.7);
  // 普通字 0.6 不记、0.4 记
  const l2 = "双方协商一致签订";
  const s2 = uncertainInLine([...l2].map((c, i) => ({ c, p: i === 2 ? 0.6 : i === 5 ? 0.4 : 0.99 })), l2, 0);
  assert.deepEqual(s2.map((s) => [s.text, s.key]), [["致", false]]);
  assert.deepEqual(uncertainInLine([{ c: "1", p: 0.1 }, { c: "2", p: 0.1 }], "12", 0), []);
  // 逐字与整行对不上（如排版插入了分隔）时不猜
  assert.deepEqual(uncertainInLine([{ c: "甲", p: 0.1 }], "乙方甲方", 0), []);
});

test("身份证号与统一社会信用代码校验位", () => {
  assert.equal(idNumberValid("11010519491231002X"), true);
  assert.equal(idNumberValid("110105194912310021"), false);
  assert.equal(creditCodeValid("91350100M000100Y43"), true);
  assert.equal(creditCodeValid("91350100M000100Y44"), false);
});

test("parseCnAmount：常见大写写法", () => {
  assert.equal(parseCnAmount("壹拾万元整"), 100_000);
  assert.equal(parseCnAmount("人民币伍万叁仟零捌拾元伍角"), 53_080.5);
  assert.equal(parseCnAmount("壹亿贰仟万元整"), 120_000_000);
  assert.equal(parseCnAmount("叁角伍分"), 0.35);
  assert.equal(parseCnAmount("伍万任元"), null);
});

test("keyFieldIssues：只在有标签时判证号；日期不存在；大写里有形近字；大写与小写不一致", () => {
  const t = [
    "身份证号码：110105194912310021",
    "银行账号 110105194912310021", // 无身份证标签，不判
    "统一社会信用代码：91350100M000100Y44",
    "签订日期：2024年2月30日",
    "借款金额50,000元（大写：伍万任元整）",
    "租金¥3000元，大写：叁仟伍佰元整",
    "保证金10000元（大写：壹万元整）", // 一致，不报
    "首期即150.000.00元（大写：壹拾伍万元整）", // 千分位逗号认成点
  ].join("\n");
  const issues = keyFieldIssues(t);
  assert.deepEqual(issues.map((i) => i.text), ["110105194912310021", "91350100M000100Y44", "2024年2月30日", "伍万任元整", "叁仟伍佰元整", "壹拾伍万元整"]);
  assert.match(issues[3]!.issue, /“任”疑为“仟”/);
  assert.match(issues[4]!.issue, /3,500 元.*3,000 元/);
  assert.match(issues[5]!.issue, /“150\.000\.00”分隔符不对.*按逗号读与大写金额一致/);
  for (const i of issues) assert.equal(t.slice(i.start, i.end), i.text);
});

test("readLowerAmount：千分位、小数、把逗号认成点的；读不出的不猜", () => {
  assert.deepEqual(readLowerAmount("55,000.00"), { value: 55_000, dotThousands: false });
  assert.deepEqual(readLowerAmount("55，000.00"), { value: 55_000, dotThousands: false });
  assert.deepEqual(readLowerAmount("6098.4"), { value: 6098.4, dotThousands: false });
  assert.deepEqual(readLowerAmount("150.000.00"), { value: 150_000, dotThousands: true });
  assert.deepEqual(readLowerAmount("1.234"), { value: 1234, dotThousands: true });
  assert.deepEqual(readLowerAmount("12.345", true), { value: 12.345, dotThousands: false });
  assert.equal(readLowerAmount("1.2.3"), null);
});

test("uncertainNote：校验不过、关键字段、其他分开说，并请对照原件", () => {
  assert.equal(uncertainNote([]), undefined);
  const note = uncertainNote([
    { start: 0, end: 2, text: "00", context: "金额为50000元", minP: 0.7, key: true },
    { start: 5, end: 6, text: "致", context: "协商一致签订", minP: 0.4, key: false },
    { start: 9, end: 14, text: "伍万任元整", context: "伍万任元整", minP: 1, key: true, issue: "大写金额里“任”疑为“仟”" },
  ])!;
  assert.match(note, /校验不过 1 处/);
  assert.match(note, /认不准的字 1 处/);
  assert.match(note, /其他认不准的字 1 处/);
  assert.match(note, /请对照原件核对$/);
});

test("大写与小写配对（复核 #4）：括注小写优先；不拿前一分句的其他金额比；千分位逗号不断句", () => {
  const issues = (t: string) => keyFieldIssues(t).map((i) => i.issue);
  assert.deepEqual(issues("定金500元，尾款大写：壹仟元整（小写：¥1,000.00）"), []);
  assert.deepEqual(issues("租金每月5000元，押金二个月，合计大写：壹万伍仟元整"), []);
  assert.deepEqual(issues("金额大写为壹万元整"), []);
  assert.deepEqual(issues("金额为1,234.56元（大写人民币壹仟贰佰叁拾肆元伍角陆分）"), []);
  assert.deepEqual(issues("合计人民币50000元，大写：伍万元整"), []);
  assert.match(issues("合计人民币50000元，大写：伍万伍仟元整")[0]!, /55,000 元）与对应的小写金额（50,000 元）不一致/);
  assert.match(issues("尾款大写：壹仟元整（小写：¥1,500.00）")[0]!, /1,000 元）与对应的小写金额（1,500 元）/);
});

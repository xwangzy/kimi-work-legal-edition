// 第 76 批真实回归 m08：上诉请求一、二、三共用“被上诉人于判决生效之日起十日内向上诉人支付”这段固定说法，
// 重复表述检查把它当成“改写后原句没删干净”报回，模型为过检查连改三版，把规范的请求改成了“请求增加判付76,000元”。
import test from "node:test";
import assert from "node:assert/strict";
import { repeatIssues } from "../src/services/repeat-check.ts";
import { checkDeliverable } from "../src/services/deliverable-check.ts";

// 真实成果原文（v1-民事上诉状.docx 上诉请求）
const REQ = [
  "一、变更江苏省苏州市虎丘区人民法院（2026）苏0505民初4417号民事判决第一项为：被上诉人于判决生效之日起十日内向上诉人支付货款228,000元，即撤销该项中减价76,000元的部分，在一审已支持的152,000元基础上增加76,000元；",
  "二、变更上述民事判决第二项为：被上诉人于判决生效之日起十日内向上诉人支付逾期付款违约金，以228,000元为基数，按日万分之五，自2024年10月15日起计算至实际清偿之日止，暂计至2026年11月9日为86,184.00元；",
  "三、变更上述民事判决第三项中驳回上诉人律师费请求的部分，改判被上诉人于判决生效之日起十日内向上诉人支付律师费25,000元；",
  "四、本案一审、二审诉讼费用由被上诉人承担。",
];

test("编号不同的并列请求共用固定说法，不算重复（分段与同段两种写法）", () => {
  const paras = REQ.map((text, i) => ({ where: `上诉请求第 ${i + 1} 段`, text }));
  assert.deepEqual(repeatIssues(paras), []);
  assert.deepEqual(repeatIssues([{ where: "上诉请求第 1 段", text: REQ.join("") }]), []);
  // 第二轮改写后的形态（“撤销……改判被上诉人……”与“二、改判被上诉人……”）也不报
  const r2 = [
    "一、撤销江苏省苏州市虎丘区人民法院（2026）苏0505民初4417号民事判决第一项中减价76,000元的部分，改判被上诉人于判决生效之日起十日内向上诉人支付货款228,000元；",
    "二、改判被上诉人于判决生效之日起十日内向上诉人支付逾期付款违约金：以228,000元为基数，按日万分之五，自2024年10月15日起计算至实际清偿之日止；",
  ];
  assert.deepEqual(repeatIssues(r2.map((text, i) => ({ where: `第 ${i + 1} 段`, text }))), []);
  const c = checkDeliverable("民事上诉状", [{ heading: "上诉请求", paragraphs: REQ }]);
  assert.equal(c.issues.filter((i) => i.kind === "repeat").length, 0);
});

test("编号不同但几乎整句相同，仍报（改编号时把上一项照抄成了下一项）", () => {
  const got = repeatIssues([
    { where: "第 1 段", text: REQ[0]! },
    { where: "第 2 段", text: REQ[0]!.replace(/^一、/, "二、") },
  ]);
  assert.equal(got.length, 1);
  assert.match(got[0]!.where, /与下一段/);
});

test("同一项里两句重复、同一编号的新旧两版并存、没有编号的正文，照旧报", () => {
  // 同一项：第二句沿用这一项的编号
  const sameItem = "一、被上诉人于判决生效之日起十日内向上诉人支付货款228,000元，即撤销该项中减价的部分。被上诉人于判决生效之日起十日内向上诉人支付货款228,000元，撤销减价部分。";
  assert.equal(repeatIssues([{ where: "第 1 段", text: sameItem }]).length, 1);
  // 改写后旧的“一、”没删：两段都以“一、”开头
  assert.equal(
    repeatIssues([
      { where: "第 1 段", text: REQ[0]! },
      { where: "第 2 段", text: "一、变更上述判决第一项为：被上诉人于判决生效之日起十日内向上诉人支付货款228,000元；" },
    ]).length,
    1,
  );
  // 一段有编号、下一段没有编号：不按并列项放宽
  assert.equal(
    repeatIssues([
      { where: "第 1 段", text: REQ[0]! },
      { where: "第 2 段", text: "被上诉人于判决生效之日起十日内向上诉人支付货款，一审认定有误。" },
    ]).length,
    1,
  );
});

test("首句与请求都写了一审法院全称与案号，不算重复（第四轮重跑 m08 原句）", () => {
  const intro = "上诉人因与被上诉人买卖合同纠纷一案，不服江苏省苏州市虎丘区人民法院（2026）苏0505民初4417号民事判决，现提起上诉。";
  const req1 = "一、变更江苏省苏州市虎丘区人民法院（2026）苏0505民初4417号民事判决第一项为：被上诉人于判决生效之日起十日内向上诉人支付货款228,000元（在原判支持的152,000元基础上增加76,000元）；";
  const req1b = "一、江苏省苏州市虎丘区人民法院（2026）苏0505民初4417号民事判决第一项确定的货款金额，由152,000元变更为228,000元；";
  assert.deepEqual(repeatIssues([{ where: "第 1 节第 6 段", text: intro }, { where: "第 1 节第 7 段", text: req1 }]), []);
  assert.deepEqual(repeatIssues([{ where: "第 1 节第 6 段", text: intro }, { where: "第 1 节第 7 段", text: req1b }]), []);
  const c = checkDeliverable("民事上诉状", [{ heading: "", paragraphs: [intro] }, { heading: "上诉请求", paragraphs: [req1, ...REQ.slice(1)] }]);
  assert.equal(c.issues.filter((i) => i.kind === "repeat").length, 0, JSON.stringify(c.issues.filter((i) => i.kind === "repeat")));
  // 法院名去掉后仍有 20 字以上相同的叙述，照旧报
  const dupe = "被上诉人于判决生效之日起十日内向上诉人支付货款并承担逾期付款违约金。";
  assert.equal(repeatIssues([{ where: "第 1 段", text: `江苏省苏州市虎丘区人民法院判决${dupe}` }, { where: "第 2 段", text: `如前所述，${dupe}` }]).length, 1);
});

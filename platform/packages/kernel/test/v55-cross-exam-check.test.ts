/** V55 真实复验 m13：质证意见三处连续三轮没被拦住的毛病，由程序查出并作为“必须改”交回。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCrossExam, checkLateNotice } from "../src/services/cross-exam-check.ts";
import { blocksOfSections, type AmountDoc } from "../src/services/amount-check.ts";

const doc = (sections: { heading: string; paragraphs: string[] }[]): AmountDoc => ({ filename: "质证意见.docx", kind: "docx", ...blocksOfSections(sections) });
const LEAD = { heading: "", paragraphs: ["我方保留核对原件后补充、变更质证意见的权利。"] };
const V = { heading: "证据1《设备验收单》", paragraphs: ["真实性：无异议，载明2025年11月3日验收合格。"] };
const kinds = (d: AmountDoc) => checkCrossExam([d]).map((i) => i.key.split("|")[0]);

test("对方拿异议函作证据、又是质量争议：没写提得晚的报；写了相隔多久的不报；不是质量争议、检测报告不报", () => {
  const letter = (t: string) => ({ heading: "证据7《关于设备质量问题的函》", paragraphs: [t] });
  assert.deepEqual(kinds(doc([V, letter("证明目的：仅凭该函不能证明设备不符合约定。")])), ["xexam-late"]);
  for (const ok of ["证明目的：验收八个月后才书面提出，恰能证明原告迟延提出异议。", "2025年11月3日验收，2026年7月15日才书面提出，已超过约定的异议期间。", "距验收近8个月后提出。"]) assert.deepEqual(kinds(doc([V, letter(ok)])), []);
  assert.deepEqual(kinds(doc([{ heading: "证据1《借条》", paragraphs: ["真实性：无异议。"] }, { heading: "证据2《催款函》", paragraphs: ["关联性：不认可。"] }])), []);
  assert.deepEqual(kinds(doc([V, { heading: "证据4《质量检测报告》及送达通知", paragraphs: ["设备不符合约定的结论不能成立。"] }])), []);
});

test("保留语：开头写过、又在三组以上重复的报一次；只有一组点明缺什么的不报；开头没写的不报", () => {
  const g = (n: number, t: string) => ({ heading: `证据${n}《材料》`, paragraphs: [t] });
  const r = "真实性：应以原件核对为准。";
  assert.deepEqual(kinds(doc([LEAD, g(1, r), g(2, r), g(3, r)])), ["xexam-reserve"]);
  assert.deepEqual(kinds(doc([LEAD, g(1, "真实性：无异议。"), g(2, "真实性：不予认可。"), g(3, r)])), []);
  assert.deepEqual(kinds(doc([g(1, r), g(2, r), g(3, r)])), []);
});

test("对法庭写“文本尚未提供”：没写是谁没提供的报；写明原告未提交的不报", () => {
  const g = (t: string) => doc([{ heading: "证据1《补充协议》", paragraphs: [t] }]);
  assert.deepEqual(kinds(g("合同及技术协议完整文本尚未提供，仅凭证据1不能证明原告的主张。")), ["xexam-notext"]);
  assert.deepEqual(kinds(g("原告对该协议文本没有提交，我方无法核对。")), []);
  assert.deepEqual(kinds(g("原告仅提交摘录，合同全文未提供。")), []);
});

test("只看质证意见；标题没有用标题样式、自成一段的也认得出", () => {
  const plain = doc([{ heading: "", paragraphs: ["质证意见", "证据1 设备验收单", "真实性：无异议，验收合格。", "证据2 关于质量问题的函", "证明目的：不能证明设备不符合约定。"] }]);
  assert.deepEqual(kinds(plain), ["xexam-late"]);
  assert.deepEqual(checkCrossExam([{ ...plain, filename: "答辩状.docx" }]), []);
});

test("答辩状、代理词：写了验收合格与对方书面异议日期却没点明相隔多久的报；点明了、对方没提质量、不是诉讼文书的不报", () => {
  const at = (filename: string, ...paragraphs: string[]): AmountDoc => ({ filename, kind: "docx", ...blocksOfSections([{ heading: "一、设备已验收合格", paragraphs }]) });
  const claims = ["设备投入使用后产能持续不足，存在质量问题。"];
  const V1 = "2024年8月15日双方签署验收单，确认验收合格。";
  const N = "对被告于2025年5月12日书面通知原告设备产能问题这一事实无异议。";
  assert.deepEqual(checkLateNotice([at("代理词.docx", V1, N)], claims).map((i) => [i.key, i.must]), [["late-notice|代理词.docx", true]]);
  assert.equal(checkLateNotice([at("民事答辩状.docx", V1, "首次以书面函件提出，为其2026年7月15日《关于设备质量问题的函》。")], claims).length, 1);
  for (const ok of ["该函在验收合格九个月后才提出。", "此时距验收已时隔近九个月。", "被告怠于提出异议。", "已超过约定的异议期间。"]) assert.deepEqual(checkLateNotice([at("代理词.docx", V1, N, ok)], claims), []);
  assert.deepEqual(checkLateNotice([at("代理词.docx", V1, N)], ["律师费不应由被告承担。"]), []);
  assert.deepEqual(checkLateNotice([at("提交前核对.docx", V1, N)], claims), []);
  assert.deepEqual(checkLateNotice([at("代理词.docx", V1, "被告逾期付款，原告多次催告。")], claims), []);
});

// 律师亲手写的话压过论点页上点的确认；复核改掉的日期金额列给律师（V55，D-480）
import assert from "node:assert/strict";
import { test } from "node:test";
import { toldToDrop } from "../src/services/added-check.ts";
import { checkAnswerGaps } from "../src/services/answer-gap-check.ts";
import type { AmountDoc } from "../src/services/amount-check.ts";
import type { ReviewFinding } from "../src/services/independent-review.ts";
import { downgradeFigureSwap } from "../src/services/lawyer-ban-check.ts";
import { changedFigures, changedSection } from "../src/services/rewrite-check.ts";

const orders = [{ at: "通知送达当日解除", text: "8月24日签收属实。辞职在前、已经生效，公司主张解除日是9月2日。" }];
const f = (over: Partial<ReviewFinding>): ReviewFinding => ({ no: 1, where: "第五部分", problem: "重开证明的解除日期写为“2026年9月2日”，未执行律师确定的日期", basis: "律师确认论点第7项写明“实际解除日期按8月24日记载”", fix: "统一改为2026年8月24日", must: true, ...over }) as ReviewFinding;
const must = (over: Partial<ReviewFinding>): boolean => downgradeFigureSwap([f(over)], orders, "【与律师的决定冲突】")[0]!.must;

test("复核拿论点页的话换掉律师亲手写的日期：不自动改，写明请律师定", () => {
  const r = downgradeFigureSwap([f({})], orders, "【与律师的决定冲突】")[0]!;
  assert.equal(r.must, false);
  assert.match(r.problem, /^【与律师的决定冲突】/);
  assert.match(r.fix, /“9月2日”是律师亲手写的.*换成“8月24日”/);
});

test("该改的照改：材料原文作依据的、换掉的日期律师没写过的、不换日期的、系统核对出来的", () => {
  assert.equal(must({ basis: "《公司回函》载明“最后工作日为2026年8月24日”" }), true);
  assert.equal(must({ problem: "签收日写为“2026年8月30日”" }), true);
  assert.equal(must({ fix: "删去这一句" }), true);
  assert.equal(must({ machine_key: "x|y" }), true);
});

test("同一份答辩书里解除日说了两个：报出；前后一致、或只是转述对方主张的不报", () => {
  const doc = (...ps: string[]): AmountDoc => ({ kind: "docx", filename: "劳动仲裁答辩书.docx", paragraphs: ps.map((text, i) => ({ where: `第 ${i + 1} 段`, text })) }) as unknown as AmountDoc;
  const hit = (...ps: string[]): boolean => checkAnswerGaps([doc(...ps)], []).some((x) => x.key.startsWith("end-date-clash"));
  const ours = "人力资源部完成审批，确定最后工作日为2026年9月2日，不认可双方劳动关系因该通知于当日解除。";
  assert.equal(hit(ours, "答辩人同意重新出具离职证明，仅载明劳动合同期限、2026年8月24日解除日期、工作岗位。"), true);
  assert.equal(hit(ours, "答辩人同意重新出具离职证明，仅载明劳动合同期限、2026年9月2日解除日期、工作岗位。"), false);
  assert.equal(hit(ours, "申请人请求出具的证明载明申请人主张的2026年8月24日解除日期，没有依据。"), false);
});

test("改稿时换掉的日期和金额逐处列出；只改措辞、整句新写的不列", () => {
  const was = ["答辩人同意重新出具离职证明，仅载明劳动合同期限、2026年9月2日解除日期及工作岗位。", "第二季度绩效奖金答辩人认可5,400.00元，按考核系数计算。"];
  const now = ["答辩人同意重新出具离职证明，仅载明劳动合同期限、2026年8月24日解除日期及工作岗位。", "第二季度绩效奖金答辩人认可5400元，按考核系数计算得出。", "申请人自2026年8月25日起未再到岗，这是新写的一整句话。"];
  const c = changedFigures(was, now);
  assert.deepEqual(c.map((x) => [x.from, x.to]), [[["2026年9月2日"], ["2026年8月24日"]]]);
  assert.match(changedSection([{ filename: "劳动仲裁答辩书.docx", changed: c }]), /改稿时换掉的日期和金额[\s\S]*2026年9月2日 \| 2026年8月24日/);
  assert.equal(changedSection([]), "");
});

test("复核点名删掉的话，下一轮不再当成漏写", () => {
  const findings = [{ must: true, problem: "正文写出“录音等质证时再发表意见”，等于告诉对方我方在回避", fix: "删除这一句" }];
  assert.equal(toldToDrop("录音等质证时再发表意见", findings), true);
  assert.equal(toldToDrop("录音等质证时再发表意见", [{ ...findings[0]!, fix: "补写一句" }]), false);
  assert.equal(toldToDrop("二季度得分82分、C级、系数0.9", findings), false);
});

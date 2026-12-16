// V55 04 §3.4：没有承认词、但等于替我方自认的，独立复核的意见归成固定一类，签发前必须逐条处置。
import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewMessages } from "../src/services/independent-review.ts";
import { categoryOf, isSelfAdmission } from "../src/services/reviewer-requests.ts";
import { CATEGORY_LABEL, REVIEWER_MUST } from "../src/services/signoff.ts";

const item = (problem: string, level = "must") => ({ no: 1, level, where: "第二部分第 3 段", problem, fix: "" });

test("“自认：”起头的、说法上等于自认的，都归“替我方自认”", () => {
  assert.equal(categoryOf(item("自认：“货物虽已交付，但数量短少”把交付写成已发生的事实，律师决定否认")), "admission");
  assert.equal(categoryOf(item("“逾期是因为对方未开票”以逾期成立为前提，与律师的决定相反")), "admission");
  assert.equal(categoryOf(item("把对方主张的质量问题写成既成事实")), "admission");
  assert.ok(REVIEWER_MUST.has("admission"));
  assert.equal(CATEGORY_LABEL.admission, "替我方自认");
});

test("说对方自认、说没有明确否认、说无法确认的，不归这一类", () => {
  for (const t of ["原告已自认收到货款，稿中没有援引", "没有明确否认第 2 项", "材料无法确认签收时间", "违约金基数 386,000 元与材料不一致", "《民法典》第五百七十七条引用有误"]) {
    assert.equal(isSelfAdmission(t), false, t);
    assert.notEqual(categoryOf(item(t)), "admission", t);
  }
});

test("答辩状的复核要求里写明逐项对照律师的决定", () => {
  const text = JSON.stringify(reviewMessages({ kind: "pleading", stance: "被告", jurisdiction: "内地民商事", asOf: "2026-03-02", goal: "起草答辩状", materials: [], docs: [{ filename: "答辩状.docx", text: "一、答辩" }] }));
  assert.match(text, /逐项对照【事项记录】里律师对每一项对方主张的决定/);
});

/**
 * V55 真实回归 m38、m43：独立复核之后意见书与清单改了，审查工作台的风险卡还是旧条文，律师按卡片生成修订稿会把旧写法带回去。
 * 风险卡可以按编号原位更正（律师处理过的不改）；修改轮的指示点名要更正；回看时卡片与文件一并核对。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx } from "@zr-legal/docx-engine";
import { importBytes, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { fixPrompt } from "../src/services/independent-review.ts";
import { openCardsText, submitRiskCards } from "../src/services/review-cards.ts";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
let tk: TestKernel;
before(async () => void (tk = await makeKernel({}, "v55-riskcard-firm")));
after(async () => tk.kernel.close());

test("按编号原位更正：编号不变、不多出一张；律师处理过的不改；别的任务的卡改不到；工作台看到的是更正后的", { timeout: 60_000 }, async () => {
  const m = (await tk.inv("matters.create", { title: "更正风险卡（虚构）", stance: "买方", consent_status: "agreed" })).matter.matter_id;
  const doc = await importBytes(tk.inv, m, "合同.docx", createDocx("合同", [{ heading: "第八条", paragraphs: ["买方应于验收合格后九十日内支付货款。", "卖方逾期交货的，买方可以解除合同。", "合同终止后，第十二条继续有效。"] }]), DOCX);
  const live = liveTaskIdentity(tk, m, "fix");
  const scope = { tenantId: live.tid, matterId: m, runId: live.rid };
  const deps = { db: tk.kernel.db, blobs: tk.kernel.blobs };
  const id = doc.document_version_id;
  const card = (anchor_text: string, issue: string, suggestion: string, more = {}) => ({ severity: "high", category: "legal", issue, anchor_text, suggestion, ...more });
  submitRiskCards(deps, scope, { document_version_id: id, cards: [card("买方应于验收合格后九十日内支付货款。", "付款期过短", "旧条文甲"), card("卖方逾期交货的，买方可以解除合同。", "解除条件不明", "旧条文乙")] });

  const r = submitRiskCards(deps, scope, { document_version_id: id, cards: [card("卖方逾期交货的，买方可以解除合同。", "解除事由没有区分", "新条文乙", { replaces: 2, fallback: "退让乙" }), card("合同终止后，第十二条继续有效。", "存续条款范围过宽", "新条文丙")] });
  assert.deepEqual(r.cards.map((c) => [c.seq, c.updated ?? null, c.anchor_status]), [[2, "replaced", "located"], [3, null, "located"]]);
  const list = (await tk.inv("riskcards.list", { matter_id: m })).cards;
  assert.deepEqual(list.map((c: any) => [c.seq, c.suggestion]), [[1, "旧条文甲"], [2, "新条文乙"], [3, "新条文丙"]]);
  assert.match(openCardsText(tk.kernel.db, m, live.rid), /第 2 张｜｜问题：解除事由没有区分｜首选条文：新条文乙｜可退让：退让乙/);

  await tk.inv("riskcards.decide", { matter_id: m, card_id: list[0].card_id, decision: "accept" });
  const locked = submitRiskCards(deps, scope, { document_version_id: id, cards: [card("买方应于验收合格后九十日内支付货款。", "付款期过短", "想改掉律师接受的", { replaces: 1 })] });
  assert.equal(locked.cards[0]!.updated, "lawyer_decided_not_updated");
  assert.equal(tk.kernel.db.get<{ s: string }>(`SELECT suggestion AS s FROM risk_cards WHERE card_id = ?`, [list[0].card_id])!.s, "旧条文甲");
  assert.equal(openCardsText(tk.kernel.db, m, live.rid).includes("第 1 张"), false, "律师处理过的不再交给助手改");

  assert.throws(() => submitRiskCards(deps, scope, { document_version_id: id, cards: [card("合同终止后，第十二条继续有效。", "x", "y", { replaces: 9 })] }), /不是本任务已提交的卡/);
  const other = liveTaskIdentity(tk, m, "other");
  assert.throws(() => submitRiskCards(deps, { ...scope, runId: other.rid }, { document_version_id: id, cards: [card("合同终止后，第十二条继续有效。", "x", "y", { replaces: 2 })] }), /不是本任务已提交的卡/);
});

test("修改轮指示：有未处理的卡才点名要求同步更正", () => {
  const f = [{ no: 1, where: "第八条", problem: "p", basis: "b", fix: "f", must: true }];
  assert.match(fixPrompt("review", f, "", undefined, [], [], [], 12), /提交了 12 张风险卡[\s\S]*replaces/);
  assert.equal(fixPrompt("review", f, "").includes("风险卡，律师按卡片"), false);
});

/** V55 R-15 批量文书界面：进度、状态、分段、接着看哪一份；入口与页签接上了。名字全部虚构。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applyLine, BATCH_CARD, canMake, cell, courtGuess, emptyCount, groupsOf, moneyText, needsYou, nextRow, progressLine, rowStatus, stateText, summaryLine, toRead } from "../src/lib/batch-page.ts";
import { matterTabOf, matterTabPath } from "../src/lib/matter-tab.ts";
import { SCENARIOS } from "../src/lib/scenarios.ts";
import type { BatchField, BatchRow, BatchView, RowState } from "../src/api-batch.ts";

const F = (key: string, value: string | null, state: BatchField["state"] = "ok"): BatchField => ({ key, label: key, kind: "text", state, value, input: value ?? "", why: null, quote: null, page: null, suggest: null, read: null, by: null, can_skip: false, can_keep: false });
const R = (id: string, state: RowState, o: Partial<BatchRow> = {}): BatchRow => ({ document_version_id: id, filename: `${id}.txt`, state, why: null, partial: false, blank: false, hand: false, rev: "r", checked: null, doc: null, fields: [], notes: [], open: 0, total_cents: null, rest_cents: null, apply_by: null, ...o });
const V = (...rows: BatchRow[]): BatchView => ({ batch: { batch_id: "b", title: "t", by_name: null, at: "" }, rows, ai_block: null, max: 30 });
const src = (p: string): string => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("进度一句话：读、没读成、待核对、核对好、已生成各有几份；全部生成了只说一句", () => {
  const ok = { by_name: "王律师", at: "" };
  assert.equal(progressLine(V(R("a", "reading"), R("b", "failed"), R("c", "open", { open: 2 }), R("d", "checked", { checked: ok }), R("e", "made", { checked: ok }))), "共 5 份：正在读 1 份，1 份没读成，1 份待核对，1 份核对好了，1 份已生成");
  assert.equal(progressLine(V(R("e", "made"), R("f", "made"))), "2 份都已生成");
  const b = { batch_id: "b", title: "", by_name: null, at: "", total: 3, made: 1, checked: 0, reading: 0, unread: 2, failed: 0, open: 0 };
  assert.equal(summaryLine(b), "3 份：还没读 2，已生成 1");
});
test("状态说清要律师做什么；没核对的、没改动的不能生成", () => {
  assert.equal(rowStatus(R("a", "open", { open: 4 })).text, "4 处要你定");
  assert.equal(rowStatus(R("a", "stale", { open: 0 })).text, "改过，要再核对");
  const redo = R("a", "stale", { checked: { by_name: null, at: "" } });
  assert.equal(rowStatus(redo).text, "要重新生成");
  assert.equal(progressLine(V(redo, R("b", "made"))), "共 2 份：1 份核对好了，1 份已生成", "改过又核对好的不再算待核对");
  assert.equal(canMake(R("a", "ready")), false);
  const ok = { by_name: null, at: "" };
  assert.equal(canMake(R("a", "checked", { checked: ok })), true);
  assert.equal(canMake(R("a", "made", { checked: ok })), false);
  assert.equal(canMake(R("a", "stale", { checked: ok, doc: { artifact_version_id: "x", status: "draft", version: 2, differs: [], edited: true } })), false, "在成果页改过的要单独确认");
  assert.deepEqual(toRead(V(R("a", "unread"), R("b", "failed"), R("c", "gone"), R("d", "open"))).map((r) => r.document_version_id), ["a", "b"]);
});
test("一格：有要处理的就标，点它直接到那一项；几名当事人合起来写", () => {
  const r = R("a", "open", { fields: [F("r1.name", "晴川设备有限公司"), F("r2.name", "江浸月", "doubt"), F("effective_on", null, "missing")] });
  assert.deepEqual(cell(r, "r"), { text: "晴川设备有限公司、江浸月", key: "r2.name", flag: true });
  assert.deepEqual(cell(r, "effective_on"), { text: "", key: "effective_on", flag: true });
});
test("分段：文书、双方、给付、款项、怎么申请；多名当事人各成一段、可以去掉", () => {
  const g = groupsOf([F("case_no", "x"), F("a1.name", "x"), F("r1.name", "x"), F("r2.name", "x"), F("orders", "x"), F("m1.label", "x"), F("m1.amount", "x"), F("court", "x")]);
  assert.deepEqual(g.map((x) => [x.title, x.drop]), [["生效文书", null], ["申请执行人", null], ["被执行人 1", "r1"], ["被执行人 2", "r2"], ["给付内容", null], ["款项", "m1"], ["怎么申请", null]]);
});
test("核对完接着看下一份：往后找，找不到从头找；都看完就停", () => {
  const rows = [R("a", "open"), R("b", "checked"), R("c", "ready"), R("d", "made")];
  assert.equal(nextRow(rows, "a"), "c");
  assert.equal(nextRow(rows, "c"), "a");
  assert.equal(nextRow([R("a", "checked"), R("b", "made")], "a"), null);
});
test("要律师定的只有三种；来历写清是谁", () => {
  assert.deepEqual((["ok", "differ", "doubt", "missing", "none", "edited", "kept", "skipped", "calc"] as const).filter((state) => needsYou({ state })), ["differ", "doubt", "missing"]);
  assert.equal(stateText({ ...F("x", "1", "edited"), by: "王律师" }), "王律师填的");
});
test("一次填到还空着的：数得对；作出文书的法院各份相同才给建议", () => {
  const c = (v: string) => [F("issuer", v), F("court", null, "missing")];
  const v = V(R("a", "open", { fields: c("云州市青石区人民法院") }), R("b", "open", { fields: c("云州市青石区人民法院") }));
  assert.equal(emptyCount(v, "court"), 2);
  assert.equal(courtGuess(v), "云州市青石区人民法院");
  assert.equal(courtGuess(V(...v.rows, R("c", "open", { fields: c("云州仲裁委员会") }))), "云州市青石区人民法院", "仲裁机构不能当执行法院");
  assert.equal(courtGuess(V(...v.rows, R("c", "open", { fields: c("云州市白石区人民法院") }))), null);
});
test("申请执行的二年：过了、快到了用提醒色", () => {
  assert.equal(applyLine(R("a", "open", { apply_by: { date: "2024-06-11", basis: "x", past: true, days: -9 } }))!.warn, true);
  assert.deepEqual(applyLine(R("a", "open", { apply_by: { date: "2028-04-07", basis: "从2026年4月7日起算二年", past: false, days: 800 } })), { text: "最晚2028年4月7日申请执行（从2026年4月7日起算二年）", warn: false });
  assert.equal(moneyText(12_270_050), "122,700.50");
});
test("入口接上：更多菜单、地址、强制执行申请的开始面板", () => {
  assert.equal(matterTabOf("batch"), "batch");
  assert.equal(matterTabPath("m1", "batch", "new"), "/matter/m1/batch/new");
  assert.ok(SCENARIOS.some((c) => c.id === BATCH_CARD));
  assert.match(src("pages/Matter.tsx"), /\["batch", "批量文书"\]/);
  assert.match(src("components/ScenarioStart.tsx"), /matterTabPath\(matter\.matter_id, "batch", "new"\)/);
  assert.match(src("main.tsx"), /styles-batch\.css/);
});
test("界面里没有“全部确认”这一类一键通过，也不写内部词", () => {
  const t = src("components/BatchDocs.tsx") + src("components/BatchRowPanel.tsx");
  const shown = t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(shown, /全部确认|全部核对|一键/);
  assert.doesNotMatch(shown, /[“>"'][^<>"']*(?:字段|令牌|代号|模型|内核|闸门|摘句|令牌化)[^<>"']*[<"']/);
});

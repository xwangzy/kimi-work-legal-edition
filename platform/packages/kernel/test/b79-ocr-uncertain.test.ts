/**
 * 第 79 批：扫描件认不准 / 校验不过的字（parse_ocr_uncertain）
 * - 材料快照末尾附“系统注明”，校验不过的排前面；没有记录不附；
 * - 事实引文压到认不准的字（带前后各两字比对，免得单个数字到处命中）或校验不过的整段时标出来；只看材料最新一版解析。
 * 数据全部虚构。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KernelDb } from "../src/db.ts";
import { randomBytes } from "node:crypto";
import { MatterTokenizer } from "@zr-legal/tokenizer";
import { uncertainNote } from "@zr-legal/parse-ocr";
import { OCR_WARNINGS_NOTE, factOcrFlags } from "../src/services/ocr-uncertain.ts";
import { ocrUncertainFooter } from "../src/executor/executor.ts";

function setup() {
  const db = new KernelDb(join(mkdtempSync(join(tmpdir(), "kwl-b79-ocr-")), "l.db"));
  db.migrate();
  db.db.pragma("foreign_keys = OFF");
  const pv = (id: string, dv: string, at: string) =>
    db.run(`INSERT INTO parse_versions (parse_version_id, document_version_id, parser, parser_version, text_uri, created_at) VALUES (?,?,?,?,?,?)`, [id, dv, "pdf", "v0.3.0-pdf-ocr", `mem:${id}`, at]);
  const span = (pvId: string, page: number, text: string, context: string, key: 0 | 1, issue: string | null = null) =>
    db.run(`INSERT INTO parse_ocr_uncertain (parse_version_id, page_no, char_start, char_end, text, context, min_p, key_field, issue) VALUES (?,?,?,?,?,?,?,?,?)`, [pvId, page, 0, text.length, text, context, 0.5, key, issue]);
  return { db, pv, span };
}

test("ocrUncertainFooter：校验不过排前面；没有记录返回空串", () => {
  const { db, pv, span } = setup();
  pv("psv_a", "dv_a", "2026-01-01T00:00:00.000Z");
  assert.equal(ocrUncertainFooter(db, "psv_a"), "");
  span("psv_a", 2, "08", "借款金额为50008元", 1);
  span("psv_a", 3, "伍万任元整", "伍万任元整", 1, "大写金额里“任”疑为“仟”");
  const f = ocrUncertainFooter(db, "psv_a");
  assert.match(f, /系统注明：本材料是扫描件/);
  assert.match(f, /原件此处识别不清，请对照原件核对/);
  const lines = f.trim().split("\n").filter((l) => l.startsWith("- "));
  assert.deepEqual(lines, ["- 第 3 页“伍万任元整”：大写金额里“任”疑为“仟”", "- 第 2 页“借款金额为50008元”中的“08”（金额、日期或编号）认不准"]);
});

test("factOcrFlags：引文压到认不准的字才标；只看最新一版解析；不是关键字段的不标", () => {
  const { db, pv, span } = setup();
  pv("psv_old", "dv_a", "2026-01-01T00:00:00.000Z");
  pv("psv_new", "dv_a", "2026-02-01T00:00:00.000Z");
  span("psv_old", 1, "99", "旧版本里的99元", 1);
  span("psv_new", 2, "08", "借款金额为50008元，期限", 1);
  span("psv_new", 2, "致", "双方协商一致签订", 0);
  span("psv_new", 4, "伍万任元整", "伍万任元整", 1, "大写金额里“任”疑为“仟”");
  const flags = factOcrFlags(db, [
    { fact_id: "f1", document_version_id: "dv_a", quote: "借款金额为 50008 元" },
    { fact_id: "f2", document_version_id: "dv_a", quote: "还款金额为 08 元" }, // 只是同样的数字，前后文不同
    { fact_id: "f3", document_version_id: "dv_a", quote: "（大写：伍万任元整）" },
    { fact_id: "f4", document_version_id: "dv_a", quote: "双方协商一致签订本合同" }, // 普通字不进事实提醒
    { fact_id: "f5", document_version_id: "dv_a", quote: "旧版本里的99元" }, // 旧版解析的记录不算
    { fact_id: "f6", document_version_id: null, quote: "借款金额为50008元" },
  ]);
  assert.deepEqual([...flags.keys()], ["f1", "f3"]);
  assert.deepEqual(flags.get("f1")!.map((x) => [x.text, x.page_no]), [["08", 2]]);
  assert.equal(flags.get("f3")![0]!.issue, "大写金额里“任”疑为“仟”");
});

test("factOcrFlags：引文按令牌形态存时先还原再比对（复核 #3：校验位不符的证号在引文里是代号）", () => {
  const { db, pv, span } = setup();
  pv("psv_c", "dv_c", "2026-01-01T00:00:00.000Z");
  span("psv_c", 1, "110101199003071234", "身份证号：110101199003071234", 1, "身份证号校验位不符，可能有字认错");
  const facts = [{ fact_id: "f1", document_version_id: "dv_c", quote: "身份证号：〔身份证号·AB12CD〕" }];
  assert.equal(factOcrFlags(db, facts).size, 0, "不还原就对不上");
  const restore = (q: string) => q.replace("〔身份证号·AB12CD〕", "110101199003071234");
  assert.deepEqual([...factOcrFlags(db, facts, restore).keys()], ["f1"]);
  // 还原抛错时按原样比对，不让事实列表整个失败
  assert.equal(factOcrFlags(db, facts, () => { throw new Error("x"); }).size, 0);
});

test("系统注明与提交说明经事项令牌化器：没有一处被认成自然人姓名", () => {
  const { db, pv, span } = setup();
  pv("psv_a", "dv_a", "2026-01-01T00:00:00.000Z");
  span("psv_a", 2, "08", "借款金额为50008元", 1);
  span("psv_a", 3, "伍万任元整", "伍万任元整", 1, "大写金额里“任”疑为“仟”");
  span("psv_a", 5, "致", "双方协商一致签订", 0);
  const pageNote = uncertainNote([
    { start: 0, end: 2, text: "08", context: "借款金额为50008元", minP: 0.7, key: true },
    { start: 5, end: 6, text: "致", context: "协商一致签订", minP: 0.4, key: false },
    { start: 9, end: 14, text: "伍万任元整", context: "伍万任元整", minP: 1, key: true, issue: "大写金额里“任”疑为“仟”" },
  ])!;
  for (const text of [ocrUncertainFooter(db, "psv_a"), OCR_WARNINGS_NOTE, pageNote]) {
    const r = new MatterTokenizer({ matterKey: randomBytes(32) }).tokenize(text);
    assert.deepEqual(r.entries.filter((e) => e.category === "person").map((e) => e.value), [], text);
  }
});

/**
 * 第 75 批（V49，D-332）：事实确认状态角标——事实所在段落（内容区域）右上角一枚“已确认事实 / 未确认事实”；
 * 段内有一处未确认即“未确认”；悬停先写含义（与证据是否充分、法律判断分开），再逐条列事实；
 * 框架内的手抄色值与设计令牌一致；角标只在界面层，导出不经过预览 HTML（内核与 docx 引擎里没有角标文字）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FACT_BADGE, factBadgeOf } from "../src/lib/safe-preview.ts";
import { previewFactMarks } from "../src/lib/citation-review.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = (f: string) => readFileSync(join(root, "src", f), "utf8");
const tokens = readFileSync(join(root, "../../packages/design-tokens/src/tokens.css"), "utf8");
const tok = (name: string): string => {
  const light = tokens.split(':root[data-theme="dark"] {')[0]!;
  const m = new RegExp(`${name}:\\s*([^;]+);`).exec(light);
  assert.ok(m, name);
  const v = m![1]!.trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  return ref ? tok(ref[1]!) : v.toLowerCase();
};

test("段落角标：任一未确认即未确认；全部确认才是已确认；空段没有角标", () => {
  assert.equal(factBadgeOf([]), null);
  const ok = factBadgeOf([{ fact: "confirmed", title: "· 甲" }, { fact: "confirmed", title: "· 乙" }])!;
  assert.deepEqual([ok.status, ok.label], ["confirmed", "已确认事实"]);
  const mix = factBadgeOf([{ fact: "confirmed", title: "· 甲" }, { fact: "proposed", title: "· 乙（未确认）" }])!;
  assert.deepEqual([mix.status, mix.label], ["proposed", "未确认事实"], "不把未确认的说成已确认");
  assert.match(mix.title, /^未确认事实：本段写到的事实有律师还没确认的，或写了已确认事实里没有的内容/);
  assert.match(ok.title, /^已确认事实：本段写到的事实，律师都已在事项“事实”里核对、确认属实。不代表证据已经充分/);
  assert.match(mix.title, /· 甲\n· 乙（未确认）$/);
  const dup = factBadgeOf([{ fact: "confirmed", title: "· 甲" }, { fact: "confirmed", title: "· 甲" }])!;
  assert.equal(dup.title.split("\n").length, 2, "同一事实在一段里写两次，悬停只列一次");
});

test("第 75 批复评 P0：段内写了已确认事实里没有的内容（推算的日期）——悬停逐条写明，告诉律师怎么处理", () => {
  const p = previewFactMarks([
    {
      raw: "2026年3月15日",
      nth: 1,
      status: "proposed",
      facts: [{ fact_id: "f5", statement: "原告于2026年3月15日交付设备，被告验收合格", status: "confirmed", filename: null, quote: null }],
      unmatched: ["2026年4月14日"],
    },
  ]);
  assert.equal(p[0]!.fact, "proposed");
  assert.match(p[0]!.title, /· 原告于2026年3月15日交付设备，被告验收合格\n· 段内“2026年4月14日”不在已确认的事实里（可能是推算或尚未核对的内容）：属实的话，到事项“事实”里补上或改正后确认$/);
  const b = factBadgeOf([{ fact: p[0]!.fact!, title: p[0]!.title }])!;
  assert.equal(b.label, "未确认事实", "列出的事实都已确认，但段内有推算内容，仍不显示“已确认事实”");
});

test("含义说明：已确认 = 律师核对过属实，不代表证据充分、不是法律判断", () => {
  assert.match(FACT_BADGE.confirmed.meaning, /律师在事项“事实”里核对过、确认属实。不代表证据已经充分，也不是法律判断。/);
  assert.match(FACT_BADGE.proposed.meaning, /签发前请到事项“事实”里确认或改正/);
});

test("内核标记 → 预览标记：带事实状态，日期后不再加上标", () => {
  const p = previewFactMarks([{ raw: "2026 年 3 月 1 日", nth: 1, status: "proposed", facts: [{ fact_id: "f", statement: "签收", status: "proposed", filename: null, quote: null }] }]);
  assert.equal(p[0]!.fact, "proposed");
  const sp = src("lib/safe-preview.ts");
  assert.match(sp, /if \(c\?\.fact\) \{[\s\S]*?kwl-fact-at kwl-fact-at-\$\{c\.fact\}[\s\S]*?continue;/, "事实处加细虚下划线后跳过上标");
  assert.match(sp, /closest\(FACT_BLOCK\)/);
  assert.match(sp, /block\.prepend\(badge\)/, "角标放在段首（浮在右上角）");
  const md = src("components/Markdown.tsx");
  assert.match(md, /withFactBadge\(cx, \(\) => inline\(b\.text, map, cx\)\)/);
  assert.match(md, /fact-badge fact-badge-\$\{b\.status\}/);
});

test("框架内手抄色值与设计令牌一致（浅色纸面）", () => {
  const base = /const BASE_STYLE = "([^"]+)"/.exec(src("lib/safe-preview.ts"))![1]!;
  assert.match(base, new RegExp(`\\.kwl-fact-badge-confirmed\\{color:${tok("--fact-confirmed-text")};background:${tok("--fact-confirmed-bg")};border-color:${tok("--fact-confirmed-border")};\\}`, "i"));
  assert.match(base, new RegExp(`\\.kwl-fact-badge-proposed\\{color:${tok("--fact-proposed-text")};background:${tok("--fact-proposed-bg")};border-color:${tok("--fact-proposed-border")};\\}`, "i"));
  assert.match(base, new RegExp(`\\.kwl-fact-at-proposed\\{text-decoration-color:${tok("--fact-proposed-underline")};\\}`, "i"));
  assert.match(base, /\.kwl-fact-badge\{float:right;[^}]*user-select:none;/, "浮在右上角、不可选中（复制正文不带走）");
  assert.match(base, /@media print\{\.kwl-fact-badge,\.kwl-fact-badge-row\{display:none;\}/, "打印预览也不带角标");
  // 第三轮复核 N9：两端对齐的段落，角标放进整行宽的浮动行——不做段落的块级子元素（那样首行缩进会落到角标上、正文丢了缩进）
  assert.match(base, /\.kwl-fact-badge-row\{float:right;width:100%;display:flex;justify-content:flex-end;[^}]*\}/);
  const sp = src("lib/safe-preview.ts");
  assert.match(sp, /text-align\\s\*:\\s\*justify[\s\S]{0,120}row\.className = "kwl-fact-badge-row";\s*row\.append\(badge\);\s*block\.prepend\(row\);/);
  assert.doesNotMatch(base, /display:block;width:max-content/, "不再用块级角标");
});

test("角标不进正式文书：内核导出与 docx 引擎里没有角标文字，也不经过预览 HTML", () => {
  const files = ["../../packages/docx-engine/src/index.ts", "../../packages/kernel/src/api/index.ts"];
  for (const f of files) {
    const s = readFileSync(join(root, f), "utf8");
    assert.doesNotMatch(s, /已确认事实”|未确认事实”|kwl-fact-badge|buildPreviewDoc/, f);
  }
});

test("事项 · 事实：每条右上角同款角标；确认 / 驳回后通知预览与复核页重新取角标", () => {
  const fp = src("components/FactsPanel.tsx");
  assert.match(fp, /fact-badge fact-badge-\$\{f\.status\}/);
  assert.match(fp, /notifyDataChanged\(\)/);
  assert.match(src("pages/Review.tsx"), /\[data\?\.artifact_version_id, factsNonce\]/);
  assert.match(src("pages/RunView.tsx"), /\[selected, factsNonce\]/);
});

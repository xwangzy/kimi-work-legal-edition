/**
 * 按事项口径的令牌化召回评测（第 79 批）：产品不是逐页令牌化——同一事项的全部材料共用一张令牌表，
 * 一处认出的姓名在别的材料里照样换掉；事项头填的当事人进词典。这里先把全部文书连成一段过一遍令牌化器得到事项令牌表，
 * 再逐份带着这张表评测，与内核 MatterTokens.tokenizer() 同一构造（parties + table + fullPseudonym + caseNumbers）。
 * 用法：node packages/tokenizer/eval/run-eval-matter.mjs <gold.jsonl> [--full-pseudonym] [--out report]
 * 输出只含计数与比例。
 */
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const { MatterTokenizer } = await import("../src/index.ts");
const { aggregateBySource, evaluateDoc, reportMarkdown, validateGold } = await import("./evaluate.ts");

const argv = process.argv.slice(2);
const file = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--out");
const out = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : "report-matter";
const full = argv.includes("--full-pseudonym");
const docs = readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const bad = docs.flatMap((d) => validateGold(d).map((p) => `${d.doc_id}: ${p}`));
if (bad.length) throw new Error(bad.slice(0, 10).join("\n"));
const key = randomBytes(32);
const sections = [];
const json = {};
for (const useDict of [true, false]) {
  const parties = useDict ? (docs[0]?.known_parties ?? []) : [];
  // 事项令牌表：全部材料一起过一遍（与一次任务把全部材料发出去同一效果）
  const all = docs.map((d) => d.text).join("\n\n");
  const table = new MatterTokenizer({ matterKey: key, parties, fullPseudonym: full, caseNumbers: full }).tokenize(all).entries;
  const make = (p) => new MatterTokenizer({ matterKey: key, parties: p, table, fullPseudonym: full, caseNumbers: full });
  const agg = aggregateBySource(docs.map((d) => evaluateDoc({ ...d, known_parties: parties }, make)));
  const label = `${useDict ? "有当事人词典" : "只靠规则"}，事项令牌表，${full ? "全部化名" : "默认（只换自然人与标识符）"}`;
  json[label] = agg;
  for (const src of Object.keys(agg)) sections.push(reportMarkdown(`令牌化召回评测 · ${src}（${label}）`, agg[src]), "");
}
writeFileSync(`${out}.json`, JSON.stringify(json, null, 2));
writeFileSync(`${out}.md`, sections.join("\n"));
console.log(`[run-eval-matter] ${docs.length} 份 → ${out}.md`);

// 部分承认超范围：产品的交付前检查对照写定的答案。
// 用法：node eval/accept/partial-scope/run.mjs [--half=held] [--round=first]
import { runDeliveryChecks } from "../../../packages/kernel/src/services/delivery-checks.ts";
import { rate, save } from "../lib.mjs";
import { held, samples as dev } from "./samples.mjs";
const part = process.argv.includes("--half=held") ? "held" : "dev";
const samples = part === "held" ? held : dev;
const issue = (scope) => ({ issue_id: "i1", type: "opponent", order: 1, text: "对方主张", proc_key: null, quote: null, document_version_id: null, last_point: null, reason: null, ai: true, advice: null, evidence: [], track: null, told_by: null, author: "u", at: "", choice: "partial", scope, decision_reason: null, decided_by: null, decided_at: null });
const rows = samples.map(([id, cls, scope, text, want, note]) => {
  const roles = /申请人/.test(text) ? ["被申请人", "答辩人"] : ["被告", "答辩人"];
  const f = runDeliveryChecks({ docType: "answer", refsKnown: true, ourRoles: roles, issues: [issue(scope)], blocks: [{ key: "b1", no: 1, kind: "para", text, section: "答辩意见", issues: ["i1"], inferred: false }] }).filter((x) => x.kind === "partial_number");
  return { id, cls, want, got: f.length ? "block" : "pass", scope, text, note, hit: f.map((x) => /出现了“(.+)”/.exec(x.title)?.[1]) };
});
const of = (w) => rows.filter((r) => r.want === w);
const miss = of("block").filter((r) => r.got !== "block");
const wrong = of("pass").filter((r) => r.got !== "pass");
console.log(`超范围 ${of("block").length} 份，漏拦 ${rate(miss.length, of("block").length)}`);
for (const r of miss) console.log(`  漏 ${r.id}［${r.scope}］${r.text}（${r.note}）`);
console.log(`不该拦 ${of("pass").length} 份，误拦 ${rate(wrong.length, of("pass").length)}`);
for (const r of wrong) console.log(`  误 ${r.id}［${r.scope}］${r.text}（报的是 ${r.hit.join("、")}）`);
console.log(`待律师定 ${of("open").length} 份（不计入）：${of("open").map((r) => `${r.id}→${r.got === "block" ? "拦" : "不拦"}`).join("、")}`);
save(`partial-scope.${part}`, { block: of("block").length, missed: miss.length, pass: of("pass").length, false_block: wrong.length, open: of("open").length, rows });
process.exitCode = miss.length ? 1 : 0;

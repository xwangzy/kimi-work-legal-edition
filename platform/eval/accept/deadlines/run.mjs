// 期限测试集：产品的识别与计算，对照 make.py 独立算出的答案。漏报、错算、该提示人工却硬算的，都算错。
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { computeStanding } from "../../../packages/kernel/src/services/deadline-board.ts";
import { deriveDeadlines, guessServed } from "../../../packages/kernel/src/services/served-documents.ts";
const here = dirname(fileURLToPath(import.meta.url));
const { services, standing } = JSON.parse(execFileSync("python3", ["-I", join(here, "make.py")], { encoding: "utf8" }));
const bad = [];
let dates = 0;
let typed = 0;
for (const c of services) {
  const g = guessServed(c.filename, c.text);
  if ((g?.doc_type ?? null) === c.doc_type || (c.doc_type === null && g?.doc_type === "other")) typed++;
  else bad.push(`${c.id} 类型：认成 ${g?.doc_type ?? "不是送达文书"}，应为 ${c.doc_type ?? "不是送达文书"}`);
  if (!c.doc_type) continue;
  const got = Object.fromEntries(deriveDeadlines({ doc_type: c.doc_type, served_on: c.served_on, foreign: !!c.foreign, simple: !!c.simple, institution: c.institution ?? null }).map((d) => [d.rule_kind, d]));
  for (const [k, due] of Object.entries(c.due)) {
    dates++;
    if (!(k in got)) bad.push(`${c.id} 漏报 ${k}（送达 ${c.served_on}）`);
    else if (got[k].due !== due) bad.push(`${c.id} 错算 ${k}：${got[k].due}，应为 ${due}（送达 ${c.served_on}）`);
    else if (due === null && got[k].notes.length === 0) bad.push(`${c.id} 没有规则却没提示人工`);
  }
  for (const k of Object.keys(got)) if (!(k in c.due)) bad.push(`${c.id} 多报 ${k}：${got[k].due}`);
}
for (const c of standing) {
  dates++;
  let r;
  try { r = computeStanding(c.kind, c.start); } catch (e) { bad.push(`${c.id} ${c.kind}：${e.message}`); continue; }
  if (r.due !== c.due) bad.push(`${c.id} 错算 ${c.kind}：${r.due}，应为 ${c.due}（起算 ${c.start}${c.expiry ? `，届满 ${c.expiry}` : ""}）`);
}
const real = services.filter((c) => c.doc_type);
const arb = real.filter((c) => /arb|labor/.test(c.doc_type));
console.log(`送达文书 ${real.length} 份（仲裁 ${arb.length}，其中商事 ${real.filter((c) => /^arb/.test(c.doc_type)).length}），反例 ${services.length - real.length} 份，不由送达触发 ${standing.length} 个`);
console.log(`类型认对 ${typed}/${services.length}；核对截止日 ${dates} 个；不一致 ${bad.length}`);
for (const b of bad) console.log("  " + b);
process.exitCode = bad.length ? 1 : 0;

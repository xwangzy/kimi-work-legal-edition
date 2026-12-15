// 程序性事项清单覆盖：真实内核里由助手工具 issues.submit 带出系统清单，对照写定的答案。
// 用法：node eval/accept/procedural/run.mjs [--round=first]
import { agentTools, startKernel } from "../kernel.mjs";
import { rate, save } from "../lib.mjs";
import { OPEN_NOTES, samples } from "./samples.mjs";
const K = await startKernel("accept-procedural");
const NAME = { 仲裁时效抗辩: /时效/, 诉讼时效抗辩: /时效/, 反请求: /反请求|反申请/ };
const has = (titles, want) => titles.some((t) => (NAME[want] ?? new RegExp(want)).test(t));
const rows = [];
for (const [id, doc, stance, facts, must, never] of samples) {
  const mid = await K.newMatter({ title: `程序清单 ${id}`, stance, client_name: "青禾设备有限公司", counterparty: "云岚贸易有限公司" });
  const call = await agentTools(K, mid, id);
  await call("issues.submit", { doc_kind: doc, opponent: [{ claim: "对方请求判令我方承担责任" }] });
  const list = (await K.k.inv("issues.list", { matter_id: mid })).items ?? (await K.k.inv("issues.list", { matter_id: mid })).issues;
  const titles = list.filter((i) => i.type === "procedural").map((i) => i.text);
  rows.push({ id, doc, stance, facts, titles, miss: must.filter((m) => !has(titles, m)), extra: never.filter((m) => titles.includes(m)), need: must.length });
}
await K.close();
const need = rows.reduce((n, r) => n + r.need, 0);
const miss = rows.reduce((n, r) => n + r.miss.length, 0);
const okCases = rows.filter((r) => r.miss.length === 0).length;
console.log(`案情 ${rows.length} 个（仲裁 ${rows.filter((r) => /^[AL]/.test(r.id)).length}，其中劳动仲裁 ${rows.filter((r) => /^L/.test(r.id)).length}）`);
console.log(`应列 ${need} 项，覆盖 ${rate(need - miss, need, "lower")}；清单齐全的案情 ${okCases}/${rows.length}；列了本程序没有的事项的案情 ${rows.filter((r) => r.extra.length).length} 个`);
for (const r of rows.filter((x) => x.miss.length || x.extra.length)) console.log(`  ${r.id} ${r.doc}：${r.miss.length ? `漏 ${r.miss.join("、")}` : ""}${r.extra.length ? `　多列 ${r.extra.join("、")}` : ""}`);
for (const o of OPEN_NOTES) console.log(`  待律师定：${o}`);
save("procedural", { cases: rows.length, need, miss, cases_complete: okCases, cases_extra: rows.filter((r) => r.extra.length).length, open: OPEN_NOTES, rows });
process.exitCode = miss || rows.some((r) => r.extra.length) ? 1 : 0;

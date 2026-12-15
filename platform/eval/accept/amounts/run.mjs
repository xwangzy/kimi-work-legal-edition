// 数额复算：产品三个计算工具（利息、债权台账、诉讼费）经真实工具通道调用，对照 make.py 独立算出的答案。
// 用法：node eval/accept/amounts/run.mjs [--round=first]
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentTools, startKernel } from "../kernel.mjs";
import { rate, save } from "../lib.mjs";
const here = dirname(fileURLToPath(import.meta.url));
const { cases, unsupported } = JSON.parse(execFileSync("python3", ["-I", join(here, "make.py")], { encoding: "utf8", maxBuffer: 1 << 26 }));
const K = await startKernel("accept-amounts");
const call = await agentTools(K, await K.newMatter(), "amounts");
const rows = [];
for (const c of cases) {
  const r = await call.raw(c.tool, c.args);
  const out = r.result?.structuredContent;
  const sc = c.tool === "calc.ledger" ? out?.scenarios?.[0] : null;
  const got = sc ? { ...sc.totals, interest_outstanding_yuan: sc.totals.interest_outstanding_yuan } : out;
  const diff = r.result?.isError !== false ? [`报错：${JSON.stringify(r.result?.content ?? r.error).slice(0, 200)}`] : Object.entries(c.want).filter(([k, v]) => Math.abs((got?.[k] ?? NaN) - v) >= 0.005 || got?.[k] === undefined).map(([k, v]) => `${k} 得 ${got?.[k]}，应为 ${v}`);
  rows.push({ id: c.id, cls: c.cls, basis: c.basis, want: c.want, got: got ? Object.fromEntries(Object.keys(c.want).map((k) => [k, got[k]])) : null, diff });
}
const un = [];
for (const u of unsupported) {
  const r = await call.raw(u.tool, u.args);
  const err = r.error || r.result?.isError !== false;
  const out = r.result?.structuredContent;
  const warns = JSON.stringify([out?.warnings ?? [], out?.scenarios?.[0]?.warnings ?? []]);
  const given = !err && (u.field ? out?.[u.field] !== null && out?.[u.field] !== undefined : true);
  const ok = u.expect === "warn" ? !err && /LPR/.test(warns) : !given;
  un.push({ id: u.id, why: u.why, ok, note: err ? `拒绝：${JSON.stringify(r.error ?? r.result.content).slice(0, 160)}` : `给了数：${JSON.stringify(out?.fee_yuan ?? out?.total_interest_yuan ?? out?.scenarios?.[0]?.totals?.total_outstanding_yuan)}；提醒：${warns.slice(0, 160)}` });
}
await K.close();
const bad = rows.filter((r) => r.diff.length);
console.log(`独立计算 ${rows.length} 例（${["利息", "台账", "诉讼费"].map((c) => `${c} ${rows.filter((r) => r.cls === c).length}`).join("、")}），一致 ${rate(rows.length - bad.length, rows.length, "lower")}`);
for (const r of bad) console.log(`  ${r.id} ${r.basis}：${r.diff.join("；")}`);
const ub = un.filter((u) => !u.ok);
console.log(`产品算不了的 ${un.length} 例，没有乱给数的 ${un.length - ub.length}`);
for (const u of un) console.log(`  ${u.ok ? "对" : "错"} ${u.id} ${u.why}｜${u.note}`);
save("amounts", { cases: rows.length, wrong: bad.length, unsupported: un.length, unsupported_wrong: ub.length, rows, un });
process.exitCode = bad.length || ub.length ? 1 : 0;

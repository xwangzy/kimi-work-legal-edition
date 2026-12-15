// 验收跑分共用：二项比例的精确置信界（Clopper-Pearson，按 Beta 分布分位数求），结果落盘。
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// 二项分布下尾 P(X<=k)，对数阶乘累加，n 到几千都稳
const LF = [0];
const lf = (n) => { while (LF.length <= n) LF.push(LF.at(-1) + Math.log(LF.length)); return LF[n]; };
const cdf = (k, n, p) => {
  if (p <= 0) return 1;
  if (p >= 1) return k >= n ? 1 : 0;
  let s = 0;
  for (let i = 0; i <= k; i++) s += Math.exp(lf(n) - lf(i) - lf(n - i) + i * Math.log(p) + (n - i) * Math.log1p(-p));
  return Math.min(1, s);
};
const solve = (f) => { let a = 0, b = 1; for (let i = 0; i < 80; i++) { const m = (a + b) / 2; if (f(m)) a = m; else b = m; } return (a + b) / 2; };
/** 单侧 95% 上限：观察到 k/n 时，真实比例有 95% 把握不高于它。k=0 时等于 1-0.05^(1/n)。 */
export const upper95 = (k, n) => (n === 0 ? null : k >= n ? 1 : solve((p) => cdf(k, n, p) > 0.05));
/** 单侧 95% 下限。k=n 时等于 0.05^(1/n)。 */
export const lower95 = (k, n) => (n === 0 ? null : k <= 0 ? 0 : 1 - upper95(n - k, n));
/** 双侧 95% 区间。 */
export const ci95 = (k, n) => (n === 0 ? null : [k === 0 ? 0 : solve((p) => 1 - cdf(k - 1, n, p) < 0.025), k === n ? 1 : solve((p) => cdf(k, n, p) > 0.025)]);
export const pct = (x) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`);
/** 一行话：k/n，点估计，单侧 95% 界。 */
export const rate = (k, n, side) => `${k}/${n}＝${pct(n ? k / n : null)}（95% ${side === "lower" ? "下" : "上"}限 ${pct(side === "lower" ? lower95(k, n) : upper95(k, n))}）`;
export const METHOD = "Clopper-Pearson 精确法，单侧 95%";
export const OUT = process.env.KWL_ACCEPT_OUT ?? join(homedir(), "kwl-v55-work", "accept");
/** 结果按名字存；首轮用 --round=first，修完用 --round=final，两份都留。 */
export function save(name, data) {
  const round = (process.argv.find((a) => a.startsWith("--round=")) ?? "").slice(8);
  if (!round) return null;
  mkdirSync(OUT, { recursive: true });
  const f = join(OUT, `${name}.${round}.json`);
  writeFileSync(f, JSON.stringify({ name, round, at: new Date().toISOString(), method: METHOD, ...data }, null, 1));
  return f;
}

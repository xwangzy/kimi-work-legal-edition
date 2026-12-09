/**
 * OCR 真实基准第 4 步：对参考文本（gt/<id>.json）给各配置打分。
 * 指标：字符错误率 CER（编辑距离 / 参考字数，规范化后）、字符袋 F1（不计顺序）、关键字段逐字命中率（按类型）。
 * 规范化：去空白与表格分隔符、全角 ASCII 转半角、中英文标点同形合并——只比字本身，不比排版。
 * 用法：node eval/ocr/score.mjs <基准目录> <配置>... [--by-cat] [--pages]
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const dir = args[0];
const cfgs = args.slice(1).filter((a) => !a.startsWith("--"));
const showPages = args.includes("--pages");
const PUNCT = { "，": ",", "。": ".", "：": ":", "；": ";", "（": "(", "）": ")", "！": "!", "？": "?", "“": '"', "”": '"', "‘": "'", "’": "'", "【": "[", "】": "]", "－": "-", "—": "-", "–": "-", "·": ".", "／": "/", "％": "%", "＋": "+", "×": "x", "〇": "○" };
export function norm(s) {
  let t = s.replace(/ \| /g, "").replace(/\s+/g, "");
  t = t.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  return [...t].map((c) => PUNCT[c] ?? c).join("");
}
function lev(a, b) {
  const A = [...a], B = [...b];
  let prev = Array.from({ length: B.length + 1 }, (_, j) => j);
  for (let i = 1; i <= A.length; i++) {
    const cur = [i];
    for (let j = 1; j <= B.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[B.length];
}
function bagF1(gt, hyp) {
  const g = new Map(); for (const c of gt) g.set(c, (g.get(c) ?? 0) + 1);
  let tp = 0; const h = new Map(); for (const c of hyp) h.set(c, (h.get(c) ?? 0) + 1);
  for (const [c, n] of h) tp += Math.min(n, g.get(c) ?? 0);
  const p = tp / Math.max(1, [...hyp].length), r = tp / Math.max(1, [...gt].length);
  return p + r ? (2 * p * r) / (p + r) : 0;
}
const manifest = new Map(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).map((m) => [m.id, m]));
const gts = readdirSync(join(dir, "gt")).filter((f) => /^p\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(dir, "gt", f), "utf8")));
const res = {};
for (const cfg of cfgs) {
  const agg = { ed: 0, len: 0, f1: [], fields: {}, cats: {}, ms: 0, pages: 0 };
  for (const gt of gts) {
    const p = join(dir, "out", cfg, `${gt.id}.json`);
    if (!existsSync(p)) continue;
    const o = JSON.parse(readFileSync(p, "utf8"));
    const G = norm(gt.text), H = norm(o.text);
    if (!G.length) continue;
    const ed = lev(G, H);
    agg.ed += ed; agg.len += [...G].length; agg.f1.push(bagF1(G, H)); agg.ms += o.ms ?? 0; agg.pages++;
    const cat = manifest.get(gt.id)?.cat ?? "?";
    agg.cats[cat] ??= { ed: 0, len: 0 }; agg.cats[cat].ed += ed; agg.cats[cat].len += [...G].length;
    const miss = [];
    for (const f of gt.fields ?? []) {
      if (f.type === "seal") continue;
      const v = norm(f.value); if (!v) continue;
      agg.fields[f.type] ??= { hit: 0, n: 0 };
      agg.fields[f.type].n++;
      if (H.includes(v)) agg.fields[f.type].hit++; else miss.push(`${f.type}:${f.value}`);
    }
    if (showPages) console.log(cfg, gt.id, cat, "CER", (ed / [...G].length).toFixed(3), "F1", bagF1(G, H).toFixed(3), "miss", miss.slice(0, 6).join(" ; "));
  }
  const fAll = Object.values(agg.fields).reduce((a, f) => ({ hit: a.hit + f.hit, n: a.n + f.n }), { hit: 0, n: 0 });
  res[cfg] = {
    pages: agg.pages,
    CER: +(agg.ed / agg.len).toFixed(4),
    charAcc: +(1 - agg.ed / agg.len).toFixed(4),
    bagF1: +(agg.f1.reduce((a, b) => a + b, 0) / agg.f1.length).toFixed(4),
    keyField: `${fAll.hit}/${fAll.n} = ${(fAll.hit / fAll.n).toFixed(3)}`,
    byType: Object.fromEntries(Object.entries(agg.fields).map(([k, f]) => [k, `${f.hit}/${f.n}`])),
    byCat: Object.fromEntries(Object.entries(agg.cats).map(([k, c]) => [k, +(c.ed / c.len).toFixed(3)])),
    msPerPage: Math.round(agg.ms / agg.pages),
  };
}
console.log(JSON.stringify(res, null, 1));

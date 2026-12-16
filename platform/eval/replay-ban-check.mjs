// 律师写明不写的内容（D-471）：拿已取回的成果、争点决定与材料文本，用真实模型重跑这一道小核对，看抓得准不准、有没有乱报。
// 用法：node eval/replay-ban-check.mjs <成果目录/标签> --dec=<争点决定.json> --materials=<材料 .txt 目录> [--version=3]　只用虚构案卷。
// 密钥与 probe-cache.py 同一来源（本机钥匙串），只在本进程内，不打印。
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PLATFORM } from "./lib.mjs";

const B = await import(join(PLATFORM, "packages/kernel/src/services/lawyer-ban-check.ts"));
const { sectionsOfDocx } = await import(join(PLATFORM, "packages/kernel/src/tools/tools/edit-draft.ts"));
const { blocksOfSections } = await import(join(PLATFORM, "packages/kernel/src/services/amount-check.ts"));
const { readZipEntries } = await import(join(PLATFORM, "packages/docx-engine/src/index.ts"));
const args = process.argv.slice(2);
const opt = (k) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const dir = args.find((a) => !a.startsWith("--"));
const cap = Number(opt("version") ?? 99);
const latest = new Map();
for (const f of readdirSync(dir)) {
  const m = /^v(\d+)-(.+\.(?:docx|xlsx))$/.exec(f);
  if (m && +m[1] <= cap && (!latest.has(m[2]) || latest.get(m[2]).v < +m[1])) latest.set(m[2], { v: +m[1], f });
}
const textOf = (f) => {
  const buf = readFileSync(join(dir, f));
  if (f.endsWith(".docx")) { const b = blocksOfSections(sectionsOfDocx(buf).sections); return [...b.paragraphs.map((p) => p.text), ...(b.rows ?? []).map((r) => r.cells.join("；"))].join("\n"); }
  const z = readZipEntries(buf);
  return [...z.keys()].filter((k) => /worksheets\/sheet/.test(k)).map((k) => z.get(k).toString("utf8").replace(/<\/row>/g, "\n").replace(/<[^>]*>/g, " ")).join("\n");
};
const docs = [...latest].map(([filename, { f }]) => ({ filename, text: textOf(f) }));
const orders = Object.entries(JSON.parse(readFileSync(opt("dec"), "utf8"))).map(([k, v]) => ({ at: `第 ${k} 项`, text: Array.isArray(v) ? v.slice(1).filter(Boolean).join("；") : "" }));
const bans = B.bansIn(orders);
const materials = readdirSync(opt("materials")).filter((f) => f.endsWith(".txt")).map((f) => ({ filename: f, text: readFileSync(join(opt("materials"), f), "utf8") }));
const messages = B.banCheckMessages({ bans, docs, materials, orders });
console.log(`限制 ${bans.length} 条；文书 ${docs.map((d) => d.filename).join("、")}；提示 ${messages?.reduce((n, m) => n + m.content.length, 0) ?? 0} 字`);
if (!messages) process.exit(0);
const key = execFileSync("security", ["find-generic-password", "-a", "kwl-demo", "-s", "kwl-demo-maas-key", "-w"]).toString().trim();
const base = /^base, MODEL = "([^"]+)"/m.exec(readFileSync(new URL("./probe-cache.py", import.meta.url), "utf8"))?.[1] ?? process.env.KWL_EVAL_UPSTREAM;
const t0 = Date.now();
const r = await fetch(`${base}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model: opt("model") ?? "kimi-k3.1-pro-highspeed", messages, reasoning_effort: "low", max_tokens: 16000 }) });
const j = await r.json();
if (!r.ok) { console.error(r.status, JSON.stringify(j).slice(0, 300).replaceAll(key, "***")); process.exit(1); }
const said = j.choices[0].message.content;
console.log(`${((Date.now() - t0) / 1000).toFixed(0)} 秒，用量 ${JSON.stringify(j.usage).slice(0, 160)}\n--- 原样输出\n${said}\n--- 采信`);
for (const i of B.parseBanCheck(said, bans, docs, orders)) console.log(`${i.key}\n  ${i.problem}\n  → ${i.fix.slice(0, 160)}`);

// 新姓名识别：node eval/accept/names/run.mjs [--half=dev|held]；另量误认（法规全文、方法正文、研究文档里被换成自然人代号的不同写法）。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { MatterTokenizer } from "../../../packages/tokenizer/src/index.ts";
import { NEW_NAMES } from "../security/samples.mjs";
import { held } from "./samples.mjs";

const root = decodeURIComponent(new URL("../../../", import.meta.url).pathname);
const half = process.argv.find((a) => a.startsWith("--half="))?.slice(7) ?? "dev";
const mk = () => new MatterTokenizer({ matterKey: Buffer.alloc(32, 7) });
const rows = (half === "held" ? held : NEW_NAMES).map((x) => ({ ...x, out: mk().tokenize(x.text).text }));
const miss = rows.filter((r) => r.out.includes(r.name));
console.log(`${half}：${rows.length} 个，明文 ${miss.length}`);
for (const r of miss) console.log("  漏", r.id, r.cue, r.text);
if (process.argv.includes("--fp")) {
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (f === "node_modules" || f === "dist") continue; if (statSync(p).isDirectory()) walk(p); else if (/\.md$/.test(f)) files.push(p); } };
  walk(join(root, "content/skills")); walk(join(root, "docs"));
  const laws = JSON.parse(readFileSync(join(root, "content/lawdb/sources/laws.json"), "utf8")).laws.flatMap((l) => l.versions.flatMap((v) => v.articles.map((a) => a.text)));
  const count = (texts) => { const m = new Map(); let chars = 0; for (const t of texts) { chars += t.length; for (const e of mk().tokenize(t).spans) if (e.category === "person") { const v = t.slice(e.start, e.end); m.set(v, (m.get(v) ?? 0) + 1); } } return { chars, kinds: m.size, hits: [...m.values()].reduce((a, b) => a + b, 0), list: [...m].sort((a, b) => b[1] - a[1]) }; };
  for (const [n, t] of [["法规条文", laws], ["方法与文档", files.map((f) => readFileSync(f, "utf8"))]]) { const r = count(t); console.log(`${n} ${t.length} 份 ${r.chars} 字：${r.hits} 处 ${r.kinds} 种`); console.log("  ", r.list.slice(0, 400).map(([v, c]) => `${v}${c > 1 ? "×" + c : ""}`).join(" ")); }
}

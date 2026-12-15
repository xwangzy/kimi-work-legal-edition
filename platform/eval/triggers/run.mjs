// 触发测试（V55 B5、03 §4.3）：律师一句话，会不会选中该用的方法。走产品的真实顺序：先用一次小调用从清单里挑，连不上才退回本机关键词。
// 用法：node eval/triggers/run.mjs [--model] [--show] [--half=dev|held]　　不带 --model 只测断网时的关键词一段。
// --model 直连中软 MaaS（密钥从钥匙串读进内存，不落盘、不进命令行），提示与清单用产品里的同一份。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exactCard, intentOptions } from "../../apps/desktop/src/lib/intent-options.ts";
import { SCENARIOS, suggestScenario } from "../../apps/desktop/src/lib/scenarios.ts";
import { intentMessages, pickedOption, sanitizeOptions } from "../../packages/kernel/src/services/intent.ts";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const useModel = args.includes("--model");
const half = args.find((a) => a.startsWith("--half="))?.slice(7);
const MODEL = process.env.KWL_TRIGGER_MODEL ?? "kimi-k3.1-pro-highspeed";

export function parseCases(text) {
  const out = [];
  let skill = "";
  let line = 0;
  for (const raw of text.split("\n")) {
    line++;
    const t = raw.trim();
    if (t.startsWith("## ")) skill = t.slice(3);
    else if (t.startsWith("+ ")) out.push({ line, skill, text: t.slice(2), want: [skill], kind: "yes" });
    else if (t.startsWith("- ")) {
      const [a, b] = t.slice(2).split(" => ");
      out.push({ line, skill, text: a, want: b.split("/"), kind: "no" });
    }
  }
  return out;
}
const LOCAL = { "s2.case_file": "casefile-organize", "s1b.draft_compare": "redraft-review", "s6.redaction": "redaction" };
export const methodOf = (c) => (c ? (c.skill ?? LOCAL[c.scenario] ?? c.scenario) : "none");

async function main() {
  const all = parseCases(readFileSync(join(here, "cases.txt"), "utf8"));
  const cases = half ? all.filter((c) => (c.line % 2 === 1) === (half === "dev")) : all;
  for (const c of cases) {
    c.got = methodOf(suggestScenario(c.text));
    c.by = c.got === "none" ? "unmatched" : "keyword";
  }
  if (useModel) {
    const key = execFileSync("security", ["find-generic-password", "-s", "kwl-demo-maas-key", "-a", "kwl-demo", "-w"], { encoding: "utf8" }).trim();
    const options = sanitizeOptions(intentOptions());
    const ask = async (c) => {
      for (let i = 0; i < 3; i++) {
        try {
          const t0 = Date.now();
          const r = await fetch(`${process.env.KWL_MAAS_BASE ?? "https://maas.jointpilot.com/v1"}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model: MODEL, reasoning_effort: "low", max_tokens: 2000, messages: intentMessages(c.text, options) }), signal: AbortSignal.timeout(60_000) });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const j = await r.json();
          const hit = pickedOption(j.choices[0].message.content ?? "", options);
          c.got = methodOf(hit ? SCENARIOS.find((s) => s.id === hit.id) : null);
          c.by = "model";
          c.ms = Date.now() - t0;
          return;
        } catch (e) {
          c.err = String(e.message ?? e);
        }
      }
      c.by = "failed";
    };
    const todo = cases.filter((c) => { const x = exactCard(c.text); if (x) Object.assign(c, { got: methodOf(x), by: "name" }); return !x; });
    await Promise.all(Array.from({ length: 4 }, async () => { for (let c = todo.shift(); c; c = todo.shift()) await ask(c); }));
  }
  const ok = (c) => c.want.includes(c.got);
  // 关键词一段没认出来的不算错：产品里还有下一段；认错的才算
  const rep = (list) => ({ n: list.length, right: list.filter(ok).length, wrong: list.filter((c) => !ok(c) && c.got !== "none").length, none: list.filter((c) => !ok(c) && c.got === "none").length });
  const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : "—");
  for (const [name, list] of [["应当选中", cases.filter((c) => c.kind === "yes")], ["不该选中", cases.filter((c) => c.kind === "no")], ["合计", cases]]) {
    const r = rep(list);
    console.log(`${name}：${r.n} 句，选对 ${r.right}（${pct(r.right, r.n)}），选错 ${r.wrong}，没选出 ${r.none}`);
  }
  const no = cases.filter((c) => c.kind === "no");
  console.log(`误选本方法：${no.filter((c) => c.got === c.skill && !c.want.includes(c.skill)).length}/${no.length}`);
  console.log(`来源：卡片名 ${cases.filter((c) => c.by === "name").length}、关键词 ${cases.filter((c) => c.by === "keyword").length}、小调用 ${cases.filter((c) => c.by === "model").length}、没认出 ${cases.filter((c) => c.by === "unmatched").length}、调用失败 ${cases.filter((c) => c.by === "failed").length}`);
  const low = [...new Set(cases.map((c) => c.skill))].map((s) => [s, rep(cases.filter((c) => c.skill === s && c.kind === "yes"))]).filter(([, r]) => r.right / r.n < 0.9);
  if (useModel && low.length) console.log(`应选中率低于九成的方法：${low.map(([s, r]) => `${s} ${r.right}/${r.n}`).join("、")}`);
  if (args.includes("--show")) for (const c of cases.filter((x) => !ok(x) && (useModel || x.got !== "none"))) console.log(`  ${c.line} [${c.by}] ${c.text} → ${c.got}（应为 ${c.want.join("/")}）`);
  const ms = cases.filter((c) => c.ms).map((c) => c.ms).sort((a, b) => a - b);
  if (ms.length) console.log(`小调用耗时：中位 ${ms[ms.length >> 1]} ms，P90 ${ms[Math.floor(ms.length * 0.9)]} ms`);
  const save = args.find((a) => a.startsWith("--save="))?.slice(7);
  if (save) writeFileSync(save, JSON.stringify(cases, null, 1));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();

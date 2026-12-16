// 律师写明不写的内容（D-471）：拿已取回的成果、争点决定与材料文本，用真实模型重跑这一道小核对，看抓得准不准、有没有乱报。
// 用法：node eval/replay-ban-check.mjs <成果目录/标签> --dec=<争点决定.json> --materials=<材料 .txt 目录> [--version=3]　只用虚构案卷。
// 加 --orders：改跑“律师要求写的话逐条对照”（D-472）；再加 --recheck=<版本>：拿第一次的清单对那一版再核。
// 密钥与 probe-cache.py 同一来源（本机钥匙串），只在本进程内，不打印。
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PLATFORM } from "./lib.mjs";

const O = await import(join(PLATFORM, "packages/kernel/src/services/lawyer-order-check.ts"));
const B = await import(join(PLATFORM, "packages/kernel/src/services/lawyer-ban-check.ts"));
const { sectionsOfDocx } = await import(join(PLATFORM, "packages/kernel/src/tools/tools/edit-draft.ts"));
const { blocksOfSections } = await import(join(PLATFORM, "packages/kernel/src/services/amount-check.ts"));
const { readZipEntries } = await import(join(PLATFORM, "packages/docx-engine/src/index.ts"));
const args = process.argv.slice(2);
const opt = (k) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const dir = args.find((a) => !a.startsWith("--"));
const pick = (cap) => {
  const latest = new Map();
  for (const f of readdirSync(dir)) {
    const m = /^v(\d+)-(.+\.(?:docx|xlsx))$/.exec(f);
    if (m && +m[1] <= cap && (!latest.has(m[2]) || latest.get(m[2]).v < +m[1])) latest.set(m[2], { v: +m[1], f });
  }
  return [...latest].map(([filename, { f }]) => ({ filename, text: textOf(f) }));
};
const textOf = (f) => {
  const buf = readFileSync(join(dir, f));
  if (f.endsWith(".docx")) { const b = blocksOfSections(sectionsOfDocx(buf).sections); return [...b.paragraphs.map((p) => p.text), ...(b.rows ?? []).map((r) => r.cells.join("；"))].join("\n"); }
  const z = readZipEntries(buf);
  const un = (t) => t.replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  const shared = [...(z.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => un(m[1]));
  if (shared.length > 0)
    return [...z.keys()].filter((k) => /worksheets\/sheet/.test(k)).flatMap((k) => [...z.get(k).toString("utf8").matchAll(/<row[\s\S]*?<\/row>/g)].map((r) => [...r[0].matchAll(/<c ([^>]*)>([\s\S]*?)<\/c>/g)].map((c) => (/t="s"/.test(c[1]) ? shared[+un(c[2])] : un(c[2]))).join("；"))).join("\n");
  return [...z.keys()].filter((k) => /worksheets\/sheet/.test(k)).map((k) => z.get(k).toString("utf8").replace(/<\/row>/g, "\n").replace(/<[^>]*>/g, " ")).join("\n");
};
const docs = pick(Number(opt("version") ?? 99));
const orders = Object.entries(JSON.parse(readFileSync(opt("dec"), "utf8"))).map(([k, v]) => ({ at: `第 ${k} 项`, text: Array.isArray(v) ? v.slice(1).filter(Boolean).join("；") : "" }));
const card = opt("card") ? JSON.parse(readFileSync(opt("card"), "utf8")) : [];
for (const text of card[0]?.instructions ?? []) orders.push({ at: null, text });
const bans = B.bansIn(orders);
const materials = readdirSync(opt("materials")).filter((f) => f.endsWith(".txt")).map((f) => ({ filename: f, text: readFileSync(join(opt("materials"), f), "utf8") }));
const key = execFileSync("security", ["find-generic-password", "-a", "kwl-demo", "-s", "kwl-demo-maas-key", "-w"]).toString().trim();
const base = /^base, MODEL = "([^"]+)"/m.exec(readFileSync(new URL("./probe-cache.py", import.meta.url), "utf8"))?.[1] ?? process.env.KWL_EVAL_UPSTREAM;
const ask = async (messages) => {
  console.log(`提示 ${messages.reduce((n, m) => n + m.content.length, 0)} 字`);
  const t0 = Date.now();
  const r = await fetch(`${base}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model: opt("model") ?? "kimi-k3.1-pro-highspeed", messages, reasoning_effort: opt("effort") ?? "low", max_tokens: 16000 }) });
  const j = await r.json();
  if (!r.ok) { console.error(r.status, JSON.stringify(j).slice(0, 300).replaceAll(key, "***")); process.exit(1); }
  const said = j.choices[0].message.content;
  console.log(`${((Date.now() - t0) / 1000).toFixed(0)} 秒，用量 ${JSON.stringify(j.usage).slice(0, 160)}`);
  if (!args.includes("--quiet")) console.log(`--- 原样输出\n${said}\n--- 采信`);
  return said;
};
const show = (list) => { for (const i of list) console.log(`${i.key}\n  ${i.problem}\n  → ${i.fix.slice(0, 260)}`); };
console.log(`限制 ${bans.length} 条、交代 ${orders.length} 项；文书 ${docs.map((d) => d.filename).join("、")}`);
if (args.includes("--orders")) {
  const m = O.orderCheckMessages({ orders, docs });
  if (!m) process.exit(0);
  const got = O.parseOrderCheck(await ask(m), orders, docs);
  console.log(`清单 ${got.items.length} 条，写到 ${got.items.filter((x) => x.met).length}`);
  show([...O.orderIssues(got.items, orders, docs), ...O.orderClashIssues(got.clashes)]);
  if (opt("recheck")) {
    const later = pick(Number(opt("recheck")));
    const again = O.parseOrderRecheck(await ask(O.orderRecheckMessages({ items: got.items, orders, docs: later })), got.items, later);
    console.log(`再核：写到 ${again.items.filter((x) => x.met).length}/${again.items.length}，没答 ${again.unanswered}`);
    show(O.orderIssues(again.items, orders, later));
  }
  process.exit(0);
}
// --added=<版本>：那一版（--version）比 <版本> 新写的句子；--lists：律师点名要写进清单的事（D-476）；--exhibits：证据目录逐项对材料（D-477）
if (opt("added")) {
  const A = await import(join(PLATFORM, "packages/kernel/src/services/added-check.ts"));
  const was = new Map(pick(Number(opt("added"))).map((d) => [d.filename, d.text.split("\n")]));
  const added = docs.filter((d) => B.MAIN_OUTBOUND(d.filename) && was.has(d.filename)).flatMap((d) => A.addedSentences(was.get(d.filename), d.text.split("\n")).map((text) => ({ filename: d.filename, text })));
  console.log(`新写 ${added.length} 句`);
  const m = A.addedCheckMessages({ added, docs, orders, stance: "用人单位" });
  if (m) show(A.parseAddedCheck(await ask(m), added, docs));
  process.exit(0);
}
if (args.includes("--lists")) {
  const asks = O.listOrders(orders);
  console.log(asks.map((a, i) => `${i + 1}. ${a.asked}`).join("\n"));
  const m = O.listCheckMessages({ asks, docs });
  if (m) show(O.parseListCheck(await ask(m), asks, docs));
  process.exit(0);
}
if (args.includes("--exhibits")) {
  const E = await import(join(PLATFORM, "packages/kernel/src/services/exhibit-check.ts"));
  const m = E.exhibitCheckMessages({ docs, materials });
  if (m) show(E.parseExhibitCheck(await ask(m), docs, materials));
  process.exit(0);
}
const messages = B.banCheckMessages({ bans, docs, materials, orders });
if (messages) show(B.parseBanCheck(await ask(messages), bans, docs));

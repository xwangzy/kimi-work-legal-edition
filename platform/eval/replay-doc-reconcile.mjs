// 离线回放跨交付件与同一文书口径核对（第 65 批 D-285 + 第 76 批 L-2 / L-6，cross-deliverable-check.ts）：
// 对已取回的成果（每个标签一个子目录，文件名 v<版本>-<文件名>）用产品当前的代码重跑核对，逐条列出报了什么，供人工判定真假阳性。
// 与产品取同一批文件：每个文件名的最高版本；修订稿、清洁稿、对外版、修改对照表不在内（产品只取 docx.render_report / docx.edit_draft 出的文书）。
// 也可以直接给 AmountDoc 数组的 JSON（由评分转储重建的成果，如 V39 m25-r3）：--json <文件>（可多个）。
// 用法：node eval/replay-doc-reconcile.mjs [<成果目录> ...] [--json <文件> ...] [--quiet]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { PLATFORM } from "./lib.mjs";

const cdc = await import(join(PLATFORM, "packages/kernel/src/services/cross-deliverable-check.ts"));
const { blocksOfSections, blocksOfSheets } = await import(join(PLATFORM, "packages/kernel/src/services/amount-check.ts"));
const { sectionsOfDocx } = await import(join(PLATFORM, "packages/kernel/src/tools/tools/edit-draft.ts"));
const { readCreatedXlsx } = await import(join(PLATFORM, "packages/docx-engine/src/index.ts"));

const args = process.argv.slice(2);
const jsons = args.flatMap((a, i) => (args[i - 1] === "--json" ? [a] : []));
const dirs = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--json");
const quiet = args.includes("--quiet");
if (dirs.length === 0 && jsons.length === 0) throw new Error("用法：node eval/replay-doc-reconcile.mjs [<成果目录> ...] [--json <文件> ...] [--quiet]");
// 改动前的代码没有 checkDocSelfConsistency：照样能回放跨交付件一项，作对照
const selfCheck = typeof cdc.checkDocSelfConsistency === "function" ? cdc.checkDocSelfConsistency : () => [];
const REVISION = /（(?:修订稿|清洁稿|修改对照表)|对外版）/;

function docOf(name, buf) {
  if (name.endsWith(".docx")) return { filename: name, kind: "docx", ...blocksOfSections(sectionsOfDocx(buf).sections) };
  const specs = readCreatedXlsx(buf);
  return specs ? { filename: name, kind: "xlsx", ...blocksOfSheets(specs) } : null;
}

const total = { tags: 0, files: 0, unread: 0, byKind: {}, must: 0, tagsHit: new Set() };
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
function report(label, docs) {
  total.tags++;
  total.files += docs.length;
  const issues = [...cdc.checkCrossDeliverables(docs), ...selfCheck(docs)];
  for (const i of issues) {
    const kind = i.key.split("|")[0];
    total.byKind[kind] = (total.byKind[kind] ?? 0) + 1;
    if (i.must) total.must++;
    total.tagsHit.add(label);
    if (!quiet) console.log(`${label}\t${kind}\t${i.must ? "必须改" : "须核"}\t《${i.filename}》${i.where}\n    ${clip(i.problem, 600)}`);
  }
}

for (const R of dirs) {
  for (const tag of readdirSync(R).sort()) {
    const d = join(R, tag);
    if (!statSync(d).isDirectory()) continue;
    const latest = new Map();
    for (const f of readdirSync(d)) {
      const m = /^v(\d+)-(.+\.(docx|xlsx))$/.exec(f);
      if (!m || REVISION.test(m[2])) continue;
      if (!latest.has(m[2]) || latest.get(m[2]).v < +m[1]) latest.set(m[2], { v: +m[1], f });
    }
    if (latest.size === 0) continue;
    const docs = [];
    for (const [name, { f }] of latest) {
      try {
        const doc = docOf(name, readFileSync(join(d, f)));
        if (doc) docs.push(doc);
        else total.unread++;
      } catch {
        total.unread++;
      }
    }
    report(`${basename(R)}/${tag}`, docs);
  }
}
for (const j of jsons) report(basename(j), JSON.parse(readFileSync(j, "utf8")));

console.log(`\n回放 ${total.tags} 组、${total.files} 份文件（读不出 ${total.unread} 份）；报出 ${Object.values(total.byKind).reduce((a, b) => a + b, 0)} 条（必须改 ${total.must}），涉及 ${total.tagsHit.size} 组`);
console.log(`按类：${Object.entries(total.byKind).map(([k, v]) => `${k} ${v}`).join("，") || "无"}`);

// 规则登记与误报复核：把“交给独立复核核对”的确定性检查，拿已取回的真实成果整批重跑一遍，数每条规则命中几份、几处，并列出命中原句供人判断对错。
// 用法：node eval/replay-cross-exam.mjs <成果目录> [<成果目录>…] [--list]　成果目录 = grab.mjs 的输出目录，每个标签一个子目录；只看每个文件名的最高版本。
// 不需要原始材料的规则才在这里跑；要对照材料的几条（本金、低于约定值、对方证据限定）由用例覆盖。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { PLATFORM } from "./lib.mjs";

const X = await import(join(PLATFORM, "packages/kernel/src/services/cross-exam-check.ts"));
const { checkReviewOpinion } = await import(join(PLATFORM, "packages/kernel/src/services/review-opinion-check.ts"));
const { blocksOfSections, blocksOfSheets } = await import(join(PLATFORM, "packages/kernel/src/services/amount-check.ts"));
const { sectionsOfDocx } = await import(join(PLATFORM, "packages/kernel/src/tools/tools/edit-draft.ts"));
const { readCreatedXlsx } = await import(join(PLATFORM, "packages/docx-engine/src/xlsx.ts"));

const args = process.argv.slice(2);
const list = args.includes("--list");
const dirs = args.filter((a) => !a.startsWith("--"));
if (!dirs.length) throw new Error("用法：node eval/replay-cross-exam.mjs <成果目录> [<成果目录>…] [--list]");
// 合同原文里写死起止日期的那一句（材料是虚构的，只为让“改了起算点、原条款没改”这条规则有东西可比）
const CONTRACTS = ["服务期自2027年1月1日起至2027年12月31日止。"];
const CLAIMS = ["设备投入使用后产能持续不足，存在质量问题，要求减价。"];
const rules = new Map();
let sets = 0, files = 0, pleadings = 0;
for (const R of dirs)
  for (const tag of readdirSync(R).sort()) {
    const d = join(R, tag);
    if (!statSync(d).isDirectory()) continue;
    const latest = new Map();
    for (const f of readdirSync(d)) {
      const m = /^v(\d+)-(.+\.(docx|xlsx))$/.exec(f);
      if (m && (!latest.has(m[2]) || latest.get(m[2]).v < +m[1])) latest.set(m[2], { v: +m[1], f });
    }
    const docs = [];
    for (const [filename, { f }] of latest) {
      const buf = readFileSync(join(d, f));
      try {
        if (filename.endsWith(".docx")) docs.push({ filename, kind: "docx", ...blocksOfSections(sectionsOfDocx(buf).sections) });
        else { const s = readCreatedXlsx(buf); if (s) docs.push({ filename, kind: "xlsx", ...blocksOfSheets(s) }); }
      } catch { /* 读不出的不算 */ }
    }
    if (!docs.length) continue;
    sets++; files += docs.length; pleadings += docs.filter((x) => x.kind === "docx" && /质证意见|答辩|代理|起诉|申请书/.test(x.filename)).length;
    const hits = [...X.checkCrossExam(docs), ...X.checkLateNotice(docs, /m13|m14|m07/.test(tag) ? CLAIMS : []), ...X.checkWhoseClaim(docs), ...X.checkClaimedEvidence(docs), ...X.checkMixedNames(docs), ...X.checkTwiceTold(docs), ...X.checkLaborAnswer(docs, []), ...checkReviewOpinion(docs, CONTRACTS)];
    for (const h of hits) {
      const id = h.key.split("|")[0];
      const r = rules.get(id) ?? { judge: !!h.judge, sets: new Set(), hits: [] };
      r.sets.add(`${basename(dirname(R))}/${tag}`);
      r.hits.push(`${basename(dirname(R))}/${tag}｜${h.filename}｜${h.where}｜${h.text.slice(0, 70)}｜${h.problem.slice(0, 70)}`);
      rules.set(id, r);
    }
  }
console.log(JSON.stringify({ sets, files, pleadings, rules: Object.fromEntries([...rules].sort((a, b) => b[1].hits.length - a[1].hits.length).map(([k, r]) => [k, { judge: r.judge, sets: r.sets.size, hits: r.hits.length }])) }, null, 1));
if (list) for (const [k, r] of rules) { console.log(`\n## ${k}`); for (const h of r.hits) console.log("- " + h); }

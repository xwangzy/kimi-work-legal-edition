// 规则登记与误报复核：把“交给独立复核核对”的确定性检查，拿已取回的真实成果整批重跑一遍，数每条规则命中几份、几处，并列出命中原句供人判断对错。
// 用法：node eval/replay-cross-exam.mjs <成果目录> [<成果目录>…] [--list]　成果目录 = grab.mjs 的输出目录，每个标签一个子目录；只看每个文件名的最高版本。
// 不需要原始材料的规则才在这里跑；要对照材料的几条（本金、低于约定值、对方证据限定）由用例覆盖。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { PLATFORM } from "./lib.mjs";

const X = await import(join(PLATFORM, "packages/kernel/src/services/cross-exam-check.ts"));
const { checkReviewOpinion } = await import(join(PLATFORM, "packages/kernel/src/services/review-opinion-check.ts"));
const { checkFilingForm } = await import(join(PLATFORM, "packages/kernel/src/services/filing-form-check.ts"));
const { checkAnswerGaps } = await import(join(PLATFORM, "packages/kernel/src/services/answer-gap-check.ts"));
const B = await import(join(PLATFORM, "packages/kernel/src/services/lawyer-ban-check.ts"));
const { checkUnseenClaims } = await import(join(PLATFORM, "packages/kernel/src/services/unseen-claim-check.ts"));
const { blocksOfSections, blocksOfSheets } = await import(join(PLATFORM, "packages/kernel/src/services/amount-check.ts"));
const { sectionsOfDocx } = await import(join(PLATFORM, "packages/kernel/src/tools/tools/edit-draft.ts"));
const { readCreatedXlsx } = await import(join(PLATFORM, "packages/docx-engine/src/xlsx.ts"));

const { readZipEntries } = await import(join(PLATFORM, "packages/docx-engine/src/index.ts"));
/**
 * 导出的表格首行带“AI 辅助”标识，readCreatedXlsx 按设计不认（产品里核对的是没有标识的原件）。
 * 这里按单元格把文字读出来、去掉那一行，否则表格类规则在回放里一条也测不到。
 */
function readExported(buf) {
  const z = readZipEntries(buf);
  const un = (t) => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  const names = [...z.get("xl/workbook.xml").toString("utf8").matchAll(/<sheet name="([^"]*)"/g)].map((m) => un(m[1]));
  return names.map((name, i) => {
    const xml = z.get(`xl/worksheets/sheet${i + 1}.xml`).toString("utf8");
    const rows = [...xml.matchAll(/<row r="\d+"[^>]*>([\s\S]*?)<\/row>/g)].map((r) => {
      const out = [];
      for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const col = [...c[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
        while (out.length < col) out.push(null);
        const t = [...(c[2] ?? "").matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((x) => un(x[1])).join("");
        const v = /<v>([^<]*)<\/v>/.exec(c[2] ?? "")?.[1];
        out.push(t || (v === undefined ? null : Number(v)));
      }
      return out;
    });
    if (/AI\s*辅助/.test(String(rows[0]?.[0] ?? ""))) rows.shift();
    return { name, rows };
  });
}

const args = process.argv.slice(2);
const list = args.includes("--list");
const dirs = args.filter((a) => !a.startsWith("--"));
// --dec=<争点决定.json>：律师在争点页写的范围（{"13": ["partial", "……"]}），供“律师写明不写的”几条对照；--materials=<材料文本目录>：每份材料一个 .txt
const opt = (k) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const BANS = opt("dec") ? B.bansIn(Object.entries(JSON.parse(readFileSync(opt("dec"), "utf8"))).map(([k, v]) => ({ at: `第 ${k} 项`, text: Array.isArray(v) ? v.slice(1).filter(Boolean).join("；") : "" }))) : [];
const MATERIALS = opt("materials") ? readdirSync(opt("materials")).filter((f) => f.endsWith(".txt")).map((f) => ({ filename: f, content: readFileSync(join(opt("materials"), f), "utf8") })) : [];
const THEIRS = MATERIALS.filter((m) => /申请书|起诉状/.test(m.filename)).map((m) => m.content).join("\n");
if (BANS.length) console.error(B.bansBlock(BANS));
if (!dirs.length) throw new Error("用法：node eval/replay-cross-exam.mjs <成果目录> [<成果目录>…] [--list]");
// 合同原文里写死起止日期的那一句（材料是虚构的，只为让“改了起算点、原条款没改”这条规则有东西可比）
const CONTRACTS = ["服务期自2027年1月1日起至2027年12月31日止。"];
const CLAIMS = ["设备投入使用后产能持续不足，存在质量问题，要求减价。"];
// 劳动仲裁一组的对方主张与解除通知（虚构材料里的原话），供“主语写反”“依据换了版本”几条对照
const LABOR_CLAIMS = ["申请人的年休假申请已由部门负责人在系统中点击同意。", "《员工手册（2023版）》未经民主程序制定，也未向申请人公示。", "公司解除前未通知工会。"];
const LABOR_OURS = ["认可部门负责人在系统里点了同意；不认可已完成制度要求的审批", "认可部门负责人安排过在家准备演示；不认可该安排包含或同意把代码传到个人网盘", "认可已删除网盘文件；不认可未造成损失，也不认可删除改变违约性质", "不就该版制定程序作认可；解除依据为2021版第5.3条与劳动合同第五条"];
const SALES_OURS = ["认可已收到905,000元；不认可系依约履行，验收款尚有310,000元未付", "认可原告单方委托检测；不认可检测过程与约定条件相符", "认可报告记载的数字；不认可以该数字证明设备不符合约定", "认可对方证据中有付款记录；不认可该支出由设备质量问题造成"];
const LABOR_NOTICE = ["你的行为违反《员工手册（2023版）》第5.3条第（6）项、第（11）项及《劳动合同》第五条，公司决定解除劳动合同。"];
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
        else { const s = readCreatedXlsx(buf) ?? readExported(buf); if (s) docs.push({ filename, kind: "xlsx", ...blocksOfSheets(s) }); }
      } catch (e) { console.error(`读不出：${f}（${e.message}）`); }
    }
    if (!docs.length) continue;
    sets++; files += docs.length; pleadings += docs.filter((x) => x.kind === "docx" && /质证意见|答辩|代理|起诉|申请书/.test(x.filename)).length;
    const hits = [...X.checkCrossExam(docs), ...X.checkLateNotice(docs, /m13|m14|m07/.test(tag) ? CLAIMS : []), ...X.checkWhoseClaim(docs), ...X.checkClaimedEvidence(docs), ...X.checkMixedNames(docs), ...X.checkTwiceTold(docs), ...X.checkLaborAnswer(docs, []), ...checkReviewOpinion(docs, CONTRACTS), ...checkFilingForm(docs), ...checkAnswerGaps(docs, /m25/.test(tag) ? LABOR_CLAIMS : [], /m25/.test(tag) ? LABOR_NOTICE : [], [], /m25/.test(tag) ? LABOR_OURS : /m07/.test(tag) ? SALES_OURS : []), ...checkUnseenClaims(docs, []), ...B.checkLawyerBans(docs, BANS, THEIRS), ...B.checkInternalExhibits(docs, MATERIALS)];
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

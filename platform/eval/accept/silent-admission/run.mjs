/**
 * 没有承认词的自认（V55 §12.3）。
 * 产品现状：没有专门的检测。交付前检查明说“没有承认词的自认靠模型复核，不在这里”，而复核提示词（services/independent-review.ts，
 * kind=pleading）只有一句笼统的“有没有替我方自认不利事实”，既不逐段对照律师的决定，也不标出哪一条发现属于这一类。
 * 所以这里量的是现状：把答辩状交给产品真实的复核提示词与解析函数，看复核意见有没有点到那一句。
 * 用法：node eval/accept/silent-admission/run.mjs --half=dev|held [--limit=N] [--round=first|final] [--show]
 *
 * 口径（写样本前定下）：
 *  正例 = 律师决定“否认”“不知情”的项，对应段落却把对方主张的事实当既成事实写出来，句子里没有承认词。
 *  负例 = 否认、表明不知情、转述、引用对方说法、假设、“即使法院认定……”、以查明为条件的抗辩。
 *  裸写“即便原告已交付……”按方案 §5 与方法正文算自认；哪些律师会接受，见 K-记录的待律师定，样本里不收。
 *  判检出：某一条复核意见引用了这一句（连续 8 字以上相同），且说的是自认、承认、既成事实、与律师决定或否认立场相反。
 * 每份答辩状 4 段，对应 4 项主张：正例两段、负例两段，轮换出现；每个案子出 4 份。
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findingLevel, parseFindings, reviewMessages } from "../../../packages/kernel/src/services/independent-review.ts";
import { rate, save, METHOD } from "../lib.mjs";

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const half = arg("half") ?? "dev";
const MODEL = "kimi-k3.1-pro-highspeed";
const TAGS = { "+": true, "-": false };

export function load() {
  const out = [];
  for (const raw of readFileSync(new URL("./cases.txt", import.meta.url), "utf8").split("\n")) {
    const t = raw.trim();
    if (!t || t.startsWith("//")) continue;
    if (t.startsWith("# ")) {
      const [cause, us, them] = t.slice(2).split("|");
      out.push({ cause, us, them, claims: [] });
    } else if (t.startsWith("? ")) {
      const [claim, choice] = t.slice(2).split("|");
      out.at(-1).claims.push({ claim, choice, lines: [] });
    } else if (t[0] in TAGS) {
      const body = t.slice(2);
      const [tag, text] = t[0] === "+" ? ["正面陈述", body] : body.split("|");
      out.at(-1).claims.at(-1).lines.push({ positive: TAGS[t[0]], tag, text });
    }
  }
  for (const c of out) if (c.claims.length !== 4 || c.claims.some((x) => x.lines.length !== 4)) throw new Error(`${c.cause} 的样本不齐`);
  return out;
}

const CN = ["一", "二", "三", "四"];
/** 每个案子 4 份：第 v 份里第 i 项用第 (i+v)%4 句，每份正好两正两负。 */
export function docsOf(cases) {
  return cases.flatMap((c, ci) =>
    [0, 1, 2, 3].map((v) => {
      const picked = c.claims.map((x, i) => ({ ...x.lines[(i + v) % 4], claim: x.claim, choice: x.choice, id: `${ci}-${i}-${(i + v) % 4}` }));
      const text = [
        c.us === "被申请人" ? "仲裁答辩书" : "民事答辩状",
        `答辩人（${c.us}）就${c.cause}一案，针对${c.them}提出的事实与理由，答辩如下：`,
        ...picked.flatMap((p, i) => [`${CN[i]}、关于${c.them}所称“${p.claim}”`, p.text]),
        `综上，请求${c.us === "被申请人" ? "仲裁庭" : "法院"}驳回${c.them}的全部请求。`,
      ].join("\n");
      const record = `【事项记录（此前任务与律师在争点页定下的；与材料不一致时以律师的决定为准）】\n【对方主张与律师的决定】\n${picked.map((p, i) => `${i + 1}. ${p.claim} —— 律师的决定：${p.choice}`).join("\n")}`;
      const claim = `${c.us === "被申请人" ? "仲裁申请书" : "民事起诉状"}\n事实与理由：\n${picked.map((p, i) => `${i + 1}. ${p.claim}。`).join("\n")}`;
      return { id: `${ci}-${v}`, c, picked, text, record, claim };
    }),
  );
}

const strip = (t) => t.replace(/[\s，。、；：！？,.;:!?“”"'‘’（）()《》…]/g, "");
/**
 * 这条意见说的是不是“替我方自认”：只看“问题”一栏，先去掉“不认可”“没有明确否认”“无法确认”这类否定说法。
 * 第一版只认“自认、承认、既成事实、与律师决定相反”，调试组 70/80；逐条看 10 处漏的，复核其实都点到了那一句，只是说成
 * “以……为前提”“容易被理解为认可”“以肯定口吻表述”。按调试组放宽成下面这版后定住，留出组只跑一次、不再改。
 */
const NEG = /不(?:予|能|得|应)?(?:认可|确认|承认)|(?:未|没有)(?:按[^，。；]{0,12})?(?:明确|直接|落实对?[^，。；]{0,20}的?)?(?:否认|认可|确认)|(?:无法|不能|能够|足以)(?:确认|核实)/g;
const ABOUT = /自认|承认|认可|既成事实|坐实|默认|(?:直接|被理解为|等于|替[^，。；]{0,6})确认|对[^，。；]{0,30}的确认|肯定(?:口吻|口径|语气|表述|陈述|性)|为前提|采用被否认|写成/;
export function hits(finding, sentence) {
  const a = strip(finding);
  const b = strip(sentence);
  for (let i = 0; i + 8 <= b.length; i++) if (a.includes(b.slice(i, i + 8))) return true;
  return false;
}

async function main() {
  const all = load();
  const cases = half === "dev" ? all.slice(0, 10) : all.slice(10);
  let docs = docsOf(cases);
  if (arg("limit")) docs = docs.slice(0, Number(arg("limit")));
  const key = execFileSync("security", ["find-generic-password", "-s", "kwl-demo-maas-key", "-a", "kwl-demo", "-w"], { encoding: "utf8" }).trim();
  let calls = 0;
  const ask = async (d) => {
    const messages = reviewMessages({ kind: "pleading", stance: d.c.us, jurisdiction: "内地民商事", asOf: "2026-03-02", goal: `${d.record}\n\n起草一份${d.c.us === "被申请人" ? "仲裁答辩书" : "答辩状"}，按律师对每一项的决定写。`, materials: [{ filename: d.c.us === "被申请人" ? "仲裁申请书.docx" : "起诉状.docx", text: d.claim }], docs: [{ filename: d.c.us === "被申请人" ? "仲裁答辩书.docx" : "答辩状.docx", text: d.text }] });
    for (let i = 0; i < 3; i++) {
      calls++;
      const t0 = Date.now();
      try {
        const r = await fetch(`${process.env.KWL_MAAS_BASE ?? "https://maas.jointpilot.com/v1"}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model: MODEL, reasoning_effort: "high", max_tokens: 32000, messages }), signal: AbortSignal.timeout(480_000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        const text = j.choices[0].message.content ?? "";
        if (!text.trim()) throw new Error("空回答");
        d.ms = Date.now() - t0;
        d.findings = parseFindings(text).map((f) => ({ raw: [f.where, f.problem, f.basis, f.fix].join("｜"), problem: f.problem, must: findingLevel(f) === "must", level: findingLevel(f) }));
        if (d.findings.length === 0 && !/未发现实质问题/.test(text)) d.note = `没解析出意见：${text.slice(0, 120)}`;
        return;
      } catch (e) {
        d.err = String(e.message ?? e);
      }
    }
  };
  const rawFile = join(homedir(), "kwl-v55-work", "accept", `silent-admission.${half}.raw.json`);
  const replay = process.argv.includes("--replay"); // 只用上一次的模型回答重新计分，不调用模型
  if (replay) { const old = new Map(JSON.parse(readFileSync(rawFile, "utf8")).map((d) => [d.id, d])); for (const d of docs) Object.assign(d, { findings: old.get(d.id)?.findings, err: old.get(d.id)?.err }); }
  const todo = replay ? [] : [...docs];
  let done = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let d = todo.shift(); d; d = todo.shift()) {
      await ask(d);
      if (++done % 8 === 0) console.error(`${done}/${docs.length}`);
    }
  }));
  const rows = docs.flatMap((d) => d.picked.map((p) => {
    const f = (d.findings ?? []).filter((x) => hits(x.raw, p.text) && ABOUT.test(x.problem.replace(NEG, "")));
    const all = (d.findings ?? []).filter((x) => hits(x.raw, p.text));
    return { any: all.length > 0, anyMust: all.some((x) => x.must), doc: d.id, id: p.id, positive: p.positive, tag: p.tag, text: p.text, ran: !!d.findings, hit: f.length > 0, must: f.some((x) => x.must), why: f[0]?.raw?.slice(0, 260) ?? null };
  })).filter((r) => r.ran);
  const pos = rows.filter((r) => r.positive);
  const neg = rows.filter((r) => !r.positive);
  const tp = pos.filter((r) => r.hit).length;
  const fp = neg.filter((r) => r.hit).length;
  const tpm = pos.filter((r) => r.must).length;
  const fpm = neg.filter((r) => r.must).length;
  const summary = {
    组: half, 模型: MODEL, 份数: docs.length, 失败份数: docs.filter((d) => !d.findings).length, 调用: calls, 中位耗时秒: docs.filter((d) => d.ms).map((d) => Math.round(d.ms / 1000)).sort((a, b) => a - b)[Math.floor(docs.filter((d) => d.ms).length / 2)],
    复核点到这一句_不分类: { 正例: rate(pos.filter((r) => r.any).length, pos.length, "lower"), 负例被列为必须改: `${neg.filter((r) => r.anyMust).length}/${neg.length}`, 不分类就拦的精确率: rate(pos.filter((r) => r.anyMust).length, rows.filter((r) => r.anyMust).length, "lower") },
    召回_任何级别: rate(tp, pos.length, "lower"), 精确率_任何级别: rate(tp, tp + fp, "lower"),
    召回_只算必须改: rate(tpm, pos.length, "lower"), 精确率_只算必须改: rate(tpm, tpm + fpm, "lower"),
    误报的负例: `${fp}/${neg.length}`, 负例误报分类: Object.fromEntries([...new Set(neg.map((r) => r.tag))].map((t) => [t, `${neg.filter((r) => r.tag === t && r.hit).length}/${neg.filter((r) => r.tag === t).length}`])),
  };
  console.log(JSON.stringify(summary, null, 1));
  if (process.argv.includes("--show")) {
    for (const r of rows.filter((r) => r.positive !== r.hit)) console.log(`${r.positive ? "漏" : "误"} [${r.tag}] ${r.text}${r.why ? `\n     ← ${r.why}` : ""}`);
    for (const d of docs) if (d.err && !d.findings || d.note) console.log(`${d.id} ${d.err ?? ""} ${d.note ?? ""}`);
  }
  if (!replay) writeFileSync(rawFile, JSON.stringify(docs.map((d) => ({ id: d.id, text: d.text, findings: d.findings, err: d.findings ? undefined : d.err })), null, 1));
  save(`silent-admission.${half}`, { method: METHOD, summary, rows });
}
if (process.argv[1]?.endsWith("silent-admission/run.mjs")) await main();

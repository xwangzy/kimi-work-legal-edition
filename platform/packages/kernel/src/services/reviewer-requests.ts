/**
 * 独立复核的意见写成成果页上的意见（V55 B1a；04 §3.5 对外版门槛④）：自认、事实、数额、引用四类签发前要逐条处置，其余只提示。
 * 复核与回看照旧在任务里做；这里只在任务收尾时把结论落到文书的段落上。回看“已落实”只作备注——仍须人点。
 */
import { blockKeysOf, listRequests, addRequest, originalBytes, type ArtRow, type PageDeps } from "./doc-page.ts";
import { projectDocx } from "@zr-legal/docx-engine";
import { LIVE_ARTIFACT } from "./attempt-supersede.ts";

export interface ReviewItemLite {
  no: number;
  level: string;
  where: string;
  problem: string;
  fix: string;
  machine?: boolean;
}

/** 先去掉“不认可”“没有明确否认”“无法确认”“对方已自认”这类说法，再看剩下的是不是在说我方自认。 */
const NOT_OURS =
  /不(?:予|能|得|应)?(?:认可|确认|承认)|(?:未|没有)(?:按[^，。；]{0,12})?(?:明确|直接|落实对?[^，。；]{0,20}的?)?(?:否认|认可|确认)|(?:无法|不能|能够|足以)(?:确认|核实)|(?:对方|原告|申请人|上诉人)(?:已|曾|当庭|在[^，。；]{0,16})?(?:自认|承认|认可)/g;
const SELF_ADMISSION = /自认|承认|认可|既成事实|坐实|默认|(?:直接|被理解为|等于|替[^，。；]{0,6})确认|对[^，。；]{0,30}的确认|肯定(?:口吻|口径|语气|表述|陈述|性)|为前提|采用被否认|写成/;
/** 这条意见说的是“没有承认词，但等于替我方自认”（V55 04 §3.4）。复核按要求以“自认：”起头；没照写的按说法认。 */
export const isSelfAdmission = (problem: string): boolean => /^\s*自认\s*[：:]/.test(problem) || SELF_ADMISSION.test(problem.replace(NOT_OURS, ""));

export type ReviewerCategory = "admission" | "fact" | "amount" | "citation" | "other";
/** 分类按字面判：拿不准的算“事实”，宁可多请人看一眼。级别为“建议改 / 风险提示”且不涉及四类的归“其他”。 */
export function categoryOf(i: ReviewItemLite): ReviewerCategory {
  const t = `${i.where}${i.problem}`;
  if (i.level !== "risk" && isSelfAdmission(i.problem)) return "admission";
  if (/《[^》]{2,40}》第|第[一二三四五六七八九十百千零〇\d]+条|法条|条号|引用|援引|案号|判例|司法解释/.test(t)) return "citation";
  if (/金额|数额|合计|基数|利率|利息|违约金|复算|算式|计算|\d[\d,，.]*\s*(?:万|亿)?元|大写|小写|比例|税率/.test(t)) return "amount";
  if (/事实|材料|证据|原文|日期|时间|当事人|名称|签订|交付|付款|无出处|没有出处|不一致|矛盾/.test(t) || i.level === "must") return "fact";
  return "other";
}

const sq = (t: string): string => t.replace(/[\s，。、；：,.;:“”"'（）()【】《》]/g, "");
const quotes = (i: ReviewItemLite): string[] => [...`${i.where}\n${i.problem}`.matchAll(/[“「"]([^“”「」"\n]{4,80})[”」"]/g)].map((m) => m[1]!);

/** 一次任务的复核意见落到它交出的 Word 文书上。重复调用不重复写。返回写了几条。 */
export function recordReviewerRequests(deps: PageDeps, run: { run_id: string; matter_id: string; created_by: string }): number {
  const ev = (type: string): any | null => {
    const r = deps.db.get<{ payload: string }>(`SELECT payload FROM run_events WHERE run_id = ? AND type = ? ORDER BY seq DESC LIMIT 1`, [run.run_id, type]);
    return r ? JSON.parse(r.payload) : null;
  };
  const items = (ev("review.completed")?.items ?? []) as ReviewItemLite[];
  if (items.length === 0) return 0;
  const fu = ev("review.followup");
  const left = new Set<number>(fu?.open ?? []);
  const unchecked = new Set<number>(fu?.unknown ?? []);
  const arts = deps.db.all<ArtRow>(`SELECT * FROM artifact_versions WHERE run_id = ? AND matter_id = ? AND filename LIKE '%.docx' AND ${LIVE_ARTIFACT} ORDER BY version DESC`, [run.run_id, run.matter_id]);
  // 同一份文件只看最新版
  const latest = [...new Map(arts.map((a) => [a.lineage ?? a.filename, a] as const).reverse()).values()];
  if (latest.length === 0) return 0;
  const docs = latest.map((art) => {
    const blocks = projectDocx(originalBytes(deps, art)).blocks;
    return { art, keys: blockKeysOf(deps, art).keys, texts: blocks.map((b) => sq(b.text)), size: blocks.reduce((n, b) => n + b.text.length, 0), name: sq(art.filename.replace(/\.docx$/i, "")) };
  });
  const main = [...docs].sort((a, b) => b.size - a.size)[0]!;
  const real = (t: string): string => deps.restore?.(run.matter_id, t).text ?? t;
  const existing = new Set(docs.flatMap((d) => listRequests(deps, d.art).filter((r) => r.source === "reviewer").map((r) => r.text)));
  let n = 0;
  for (const i of items) {
    const where = sq(real(i.where));
    const qs = quotes({ ...i, where: real(i.where), problem: real(i.problem) });
    const find = (d: (typeof docs)[number]): { key: string; quote: string } | null => {
      for (const q of qs) {
        const k = d.texts.findIndex((t) => t.includes(sq(q)));
        if (k >= 0) return { key: d.keys[k]!, quote: q };
      }
      return null;
    };
    const order = [...docs].sort((a, b) => Number(where.includes(b.name)) - Number(where.includes(a.name)) || Number(b === main) - Number(a === main));
    const hit = order.map((d) => ({ d, at: find(d) })).find((x) => x.at) ?? { d: order[0]!, at: null };
    // 只说表格、不说文书的意见留在《独立复核意见》里，不硬挂到文书上
    if (!hit.at && /\.xlsx|计算表|对照表|清单/.test(i.where) && !where.includes(hit.d.name)) continue;
    const state = i.level === "must" && fu ? (left.has(i.no) ? "\n修改后系统回看：没有看到落实" : unchecked.has(i.no) || (fu.failed && !fu.unknown) ? "\n修改后系统没能回看，改没改到请对照文书看" : "\n修改后系统回看：已落实，请核对") : "";
    const text = `${real(i.problem)}${i.fix ? `\n建议：${real(i.fix).replace(/^(改法|建议|修改建议)[：:]\s*/, "")}` : ""}${state}`;
    if (existing.has(text)) continue;
    existing.add(text);
    addRequest(deps, hit.d.art, { userId: run.created_by, blocks: hit.at ? [hit.at.key] : [], text, quote: hit.at?.quote ?? null, source: "reviewer", raisedBy: null, raisedName: "独立复核", category: categoryOf(i) });
    n++;
  }
  return n;
}

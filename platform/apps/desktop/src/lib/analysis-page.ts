/**
 * 分析台的纯函数（V55 06 §6，04 §3.4）：读到哪里了、事实的状态怎么说、按争点与按焦点分组、质证还差几项、要件状态的说明。
 * AI 列的只是起点：每一处都标出来，律师改过即去掉；没有任何“全部按 AI 的”的路径。
 */
import type { AnalysisView, CrossKey, DeskIssue, ElementRow, ElementState, EvidenceRow, FactAttr, FactStance, Party, RiskLevel } from "../api-analysis.ts";
import type { MatterTab } from "./matter-tab.ts";

export type DeskTab = "facts" | "issues" | "evidence" | "elements" | "risk";
export const DESK_TABS: readonly [DeskTab, string][] = [["facts", "事实"], ["issues", "争点"], ["evidence", "证据与质证"], ["elements", "要件与证明"], ["risk", "风险"]];
export const isDeskTab = (t: MatterTab): t is DeskTab => DESK_TABS.some(([k]) => k === t);

type Tone = "green" | "orange" | "red" | "gray";

// ── 读材料 ──
/** 读到哪里了。一共几份只数能读出文字的；没有文字的另说。 */
export function readLine(v: Pick<AnalysisView, "evidence" | "reading" | "no_text">): string {
  const no = new Set(v.no_text);
  const all = v.evidence.filter((e) => !no.has(e.document_version_id));
  const done = all.filter((e) => e.digest).length;
  if (v.evidence.length === 0) return "还没有材料";
  if (v.reading.length > 0) return `正在读 ${v.reading.length} 份，已读 ${done} / ${all.length}`;
  if (all.length === 0) return "材料里还没有可读的文字";
  if (done === 0) return `${all.length} 份材料，AI 还没开始读`;
  return done === all.length ? `${all.length} 份材料都读过了` : `${all.length} 份材料，读过 ${done} 份`;
}
/** 失败的那几份，材料已经移走的不列。 */
export const failedRows = (v: Pick<AnalysisView, "evidence" | "failed">): { id: string; filename: string; why: string }[] =>
  v.evidence.filter((e) => v.failed[e.document_version_id]).map((e) => ({ id: e.document_version_id, filename: e.filename, why: v.failed[e.document_version_id]! }));
export const READ_HINT = "每份材料让 AI 读一遍，摘出带原文的要点，有日期的放进事实；用的是本月额度，记在这个事项上。";
/** 为什么现在不能用 AI：后台给的原因换成律师能懂的话；能自己解决的（记录依据）另给入口。没认出来的照原文。 */
export function aiBlockText(reason: string): { text: string; basis: boolean } {
  if (/没有出处|补记|重新确认|次处理者/.test(reason) && reason.startsWith("四项依据")) return { text: "AI 使用依据要补记或重新确认，补好以后才能让 AI 读。", basis: true };
  if (reason.startsWith("四项依据")) return { text: "还没开始读。记录 AI 使用依据后开始。", basis: true };
  if (reason.includes("（L3a）")) return { text: "这是敏感事项，律所还没有允许它用 AI；要用，请律所管理员放开。下面的内容可以自己写。", basis: false };
  if (reason.includes("（L3b）") || reason.startsWith("当事人拒绝")) return { text: "当事人不同意用云端 AI，这个事项不发出任何材料。下面的内容可以自己写。", basis: false };
  return { text: `现在不能用 AI：${reason.replace(/[。.]$/, "")}。下面的内容可以自己写。`, basis: false };
}
export function readAheadHint(c: AnalysisView["case"]): string {
  if (c.sensitive) return c.read_ahead ? "这是敏感事项，你已为它单独打开：新加的材料会自动让 AI 读。" : "敏感事项不会自动读。要读，点“读”，或在这里为本事项单独打开。";
  if (c.read_ahead_by === "default") return c.firm_default ? "律所设为自动先读；在这里可以为本事项关掉。" : "新加的材料自动让 AI 先读一遍。缺省关着。";
  return c.read_ahead ? "新加的材料会自动让 AI 先读一遍；已有的不会补读。" : "本事项不自动读，要读时点“读”。";
}

// ── 事实 ──
export const STANCE_TONE: Readonly<Record<FactStance, Tone>> = { admitted: "green", denied: "orange", silent: "orange", theirs: "gray", pending: "gray", exempt: "gray" };
export const STANCE_HINT: Readonly<Record<FactStance, string>> = {
  admitted: "对方在书状、笔录里明确承认",
  denied: "对方明确否认，我方要举证",
  silent: "对方还没表态。经法庭说明并询问后仍不表态的，会被视为承认；开庭时请法庭问清楚",
  theirs: "这条是对方单方的说法",
  pending: "还看不出对方的态度",
  exempt: "不用举证证明，要写明为什么",
};
export const STANCES: readonly FactStance[] = ["admitted", "denied", "silent", "theirs", "exempt", "pending"];
export const EXEMPT_REASONS = ["对方自认（庭审中明示）", "对方书状中承认", "拟制自认（经询问仍不表态）", "生效裁判或裁决确认", "公证证明", "众所周知", "依法推定"] as const;
/** 合成的一个标签：对方说的，后面接我方认不认。待核不出标签（“未确认”已经说明）。 */
export function stanceLabel(a: Pick<FactAttr, "stance" | "ours"> | undefined, labels: Readonly<Record<string, string>>): { text: string; tone: Tone } | null {
  if (!a || a.stance === "pending") return null;
  const ours = a.stance === "theirs" && a.ours ? ` · 我方${a.ours === "accept" ? "认可" : "不认"}` : "";
  return { text: `${labels[a.stance] ?? a.stance}${ours}`, tone: a.stance === "theirs" && a.ours === "dispute" ? "orange" : STANCE_TONE[a.stance] };
}
interface FactLike {
  fact_id: string;
  status: string;
  document_version_id: string | null;
  anchor_status: string;
}
/** 给客户看的：律师标了可以给、自己确认过、并且有材料出处的才列；标了而缺一样的只报数。 */
export function clientFacts<T extends FactLike>(facts: readonly T[], attrs: Readonly<Record<string, FactAttr>>): { show: T[]; held: T[] } {
  const marked = facts.filter((f) => f.status !== "rejected" && attrs[f.fact_id]?.client);
  const ok = (f: T): boolean => f.status === "confirmed" && !!f.document_version_id && f.anchor_status !== "not_found";
  return { show: marked.filter(ok), held: marked.filter((f) => !ok(f)) };
}
/** 按争点：一条事实可以在几个争点下面；没对到的放最后。 */
export function factsByIssue<T extends FactLike>(facts: readonly T[], attrs: Readonly<Record<string, FactAttr>>, issues: readonly DeskIssue[]): { issue: DeskIssue | null; facts: T[] }[] {
  const live = new Set(issues.map((i) => i.issue_id));
  const of = (f: T): string[] => (attrs[f.fact_id]?.issues ?? []).filter((x) => live.has(x));
  const out: { issue: DeskIssue | null; facts: T[] }[] = sortIssues(issues).map((i) => ({ issue: i, facts: facts.filter((f) => of(f).includes(i.issue_id)) })).filter((g) => g.facts.length > 0);
  const rest = facts.filter((f) => of(f).length === 0);
  return rest.length > 0 ? [...out, { issue: null, facts: rest }] : out;
}

// ── 争点与焦点 ──
const RANK: Readonly<Record<string, number>> = { court: 0, opponent: 1, ours: 2, procedural: 3 };
export const sortIssues = <T extends Pick<DeskIssue, "type" | "order">>(xs: readonly T[]): T[] => [...xs].sort((a, b) => RANK[a.type]! - RANK[b.type]! || a.order - b.order);
export const issueTag = (i: Pick<DeskIssue, "type" | "order">): string => `${i.type === "ours" ? "我方" : i.type === "court" ? "焦点" : "对方"} ${i.order}`;
export interface FocusGroup<T> {
  focus: T | null;
  items: T[];
}
/** 按法庭归纳的焦点重排：同一项可以在几个焦点下；还没归的放最后。 */
export function byFocus<T extends Pick<DeskIssue, "issue_id" | "type" | "order">>(issues: readonly T[], focus: Readonly<Record<string, readonly string[]>>): FocusGroup<T>[] {
  const items = sortIssues(issues.filter((i) => i.type === "ours" || i.type === "opponent"));
  const out: FocusGroup<T>[] = sortIssues(issues.filter((i) => i.type === "court")).map((c) => ({ focus: c, items: items.filter((i) => focus[i.issue_id]?.includes(c.issue_id)) }));
  const rest = items.filter((i) => !(focus[i.issue_id]?.length));
  return rest.length > 0 ? [...out, { focus: null, items: rest }] : out;
}

// ── 证据 ──
export const PARTY_LABEL: Readonly<Record<Party, string>> = { ours: "我方", theirs: "对方", court: "法院、鉴定机构等", unset: "还没定" };
export const CROSS_LABEL: Readonly<Record<CrossKey, string>> = { authenticity: "真实性", legality: "合法性", relevance: "关联性", purpose: "证明目的" };
export const CROSS_KEYS: readonly CrossKey[] = ["authenticity", "legality", "relevance", "purpose"];
export const ATTR_LABEL = {
  original: { original: "原件", copy: "复制件", unknown: "原件还是复制件没写明" },
  nature: { first: "原始证据", derived: "传来证据", unknown: "原始还是传来没定" },
  link: { direct: "直接证据", indirect: "间接证据", unknown: "直接还是间接没定" },
} as const;
/** 证明目的前面已经有“证明：”，律师或 AI 又从“证明……”写起的，显示时不重复。 */
export const purposeText = (t: string): string => t.replace(/^(用来|用于|拟|以)?证明(?=.)[：:]?/, "");
export const needsCross = (e: Pick<EvidenceRow, "party" | "listed">): boolean => (e.party === "theirs" || e.party === "court") && e.listed;
export function crossLine(e: Pick<EvidenceRow, "party" | "listed" | "cross">): { text: string; open: boolean } | null {
  if (!needsCross(e)) return null;
  const miss = CROSS_KEYS.filter((k) => e.cross[k].choice === "unset").map((k) => CROSS_LABEL[k]);
  if (miss.length > 0) return { text: miss.length === 4 ? "质证意见还没写" : `质证还差：${miss.join("、")}`, open: true };
  const no = CROSS_KEYS.filter((k) => e.cross[k].choice === "dispute").map((k) => CROSS_LABEL[k]);
  return { text: no.length > 0 ? `质证已写全：不认可${no.join("、")}` : "质证已写全：四项都认可", open: false };
}
export type EvidenceFilter = "all" | "ours" | "theirs" | "unset";
export const inFilter = (e: Pick<EvidenceRow, "party">, f: EvidenceFilter): boolean => f === "all" || e.party === f || (f === "unset" && e.party === "court");

// ── 要件 ──
export const STATE_TONE: Readonly<Record<ElementState, Tone>> = { in_hand: "green", contested: "orange", weak: "orange", none: "red", exempt: "gray" };
/** 对方要证明的没有证据、偏弱，不是我方的缺口：不用警示色。 */
export const elementTone = (e: { burden: string; state: ElementState }): Tone => (e.burden === "them" ? "gray" : STATE_TONE[e.state]);
export const STATE_HINT: Readonly<Record<ElementState, string>> = {
  in_hand: "有证据，对方没有有效质疑。不等于已经证明",
  contested: "有证据，等质证或已经被对方质疑",
  weak: "有证据但还不够，写清缺什么",
  none: "还没有证据，会列进“下一步”",
  exempt: "不用举证，要写明为什么（对方自认、生效裁判确认等）",
};
export const BURDEN_LABEL: Readonly<Record<string, string>> = { us: "我方举证", them: "对方举证", unset: "谁举证没定" };
export function elementCount(xs: readonly Pick<ElementRow, "burden" | "state">[]): string {
  const mine = xs.filter((e) => e.burden !== "them");
  const gap = mine.filter((e) => e.state === "none" || e.state === "weak").length;
  return `${xs.length} 条要件，我方要证明的 ${mine.length} 条${mine.length > 0 ? (gap > 0 ? `，其中 ${gap} 条没有证据或偏弱` : "，都有证据或不用证明") : ""}`;
}
/** 清单由谁审定：没有人审定就照实说。 */
export const packNote = (c: Pick<AnalysisView["case"], "case_type_label" | "pack_reviewed_by">): string =>
  `${c.case_type_label ?? "这一类案件"}的要件清单只作起点：${c.pack_reviewed_by ? `内容由${c.pack_reviewed_by}审定` : "内容还没有律师审定"}，条文与举证责任请自己核对；有约定或特别规定的，照本案改。`;

// ── 风险 ──
export const RISK_TONE: Readonly<Record<RiskLevel, Tone>> = { favorable: "green", uncertain: "gray", unfavorable: "orange" };
export const RISK_LEVELS: readonly RiskLevel[] = ["favorable", "uncertain", "unfavorable"];

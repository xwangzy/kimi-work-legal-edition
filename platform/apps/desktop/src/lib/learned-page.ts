/** “方法”“写法与要点”“知识库”三页与开始面板共用的纯函数（V55 06 §4.3、§7）。 */
import type { ForRun, LearnedItem, LibraryEntry, LibraryVersion, LibraryView, MethodBody, MethodItem, PointItem, SharedMethod, StyleItem, UsedIn, UsedView } from "../api-learned.ts";
import { SCENARIOS, type ScenarioCard } from "./scenarios.ts";

export interface Scope {
  side?: string;
  case_type?: string;
  procedure?: string;
  stage?: string;
  region?: string;
  client?: string;
  doc_types?: string[];
}
/** 律师在开始前的取舍：skip 这次不带的；use 本来要先问、律师点了“用”的。 */
export interface LearnedChoice {
  use: string[];
  skip: string[];
}
export const NO_CHOICE: LearnedChoice = { use: [], skip: [] };

export const DOC_TYPES: Readonly<Record<string, string>> = { answer: "答辩状", complaint: "起诉状、申请书", statement: "代理词", cross_exam: "质证意见" };
export const BASIS_TEXT: Readonly<Record<string, string>> = { law: "有法律依据", court: "某地法院的做法", client: "客户的要求", judgment: "个人判断" };
export const METHOD_LIMITS = { title: 30, purpose: 200, steps: 12, step: 400, checks: 10 } as const;
export const DELETED_NOTE = "删掉以后不再用，也不会自动再学。";

/** 适用范围说成一句话；不限的返回空串。 */
export function scopeText(s: Scope): string {
  return [s.case_type, s.side ? `我方是${s.side}` : "", s.procedure, s.stage, s.region, s.client ? `客户 ${s.client}` : "", (s.doc_types ?? []).map((d) => DOC_TYPES[d] ?? "").filter(Boolean).join("、")].filter(Boolean).join(" · ");
}

// ── 我的写法 ──
export interface StyleGroups {
  asks: StyleItem[];
  format: StyleItem[];
  wording: StyleItem[];
}
export function styleGroups(items: readonly LearnedItem[]): StyleGroups {
  const s = items.filter((i): i is StyleItem => i.kind === "style");
  return { asks: s.filter((i) => i.status === "candidate"), format: s.filter((i) => i.tier === "format" && i.status !== "candidate"), wording: s.filter((i) => i.tier === "wording" && i.status !== "candidate") };
}
export const pointsOf = (items: readonly LearnedItem[]): PointItem[] => items.filter((i): i is PointItem => i.kind === "point");

/** “12 条生效 · 2 条已暂停” */
export function countText(items: readonly { status: string }[]): string {
  const on = items.filter((i) => i.status === "active").length;
  const off = items.filter((i) => i.status === "paused").length;
  return [on > 0 || off === 0 ? `${on} 条生效` : "", off > 0 ? `${off} 条已暂停` : ""].filter(Boolean).join(" · ");
}
/** 写法一行的小字：适用文书、用过几次、被我改回几次。 */
export function styleMeta(i: Pick<StyleItem, "scope" | "uses" | "reverts">): string {
  return [scopeText(i.scope) || "各类文书", i.uses > 0 ? `用过 ${i.uses} 次` : "还没用过", i.reverts > 0 ? `被我改回 ${i.reverts} 次` : ""].filter(Boolean).join(" · ");
}
/** 因为什么停着：被改回两次、换成了相反的写法、全部暂停，或律师自己停的。 */
export const pausedText = (reason: string | null): string => (reason === "被你改回了两次" ? "这条写法被你改回了两次，已自动暂停" : reason ? `已暂停：${reason}` : "已暂停");

/** 来源事项一句；不在来源事项里的只说看不到，不给名称。 */
export function sourceText(i: Pick<LearnedItem, "source_state" | "source_title">): string {
  if (i.source_state === "ok") return `来自〈${i.source_title!.title}〉`;
  return i.source_state === "gone" ? "来源事项已删除" : i.source_state === "left" ? "来源事项你已不在里面，看不到名称" : "自己写的，没有来源事项";
}
/** 跨事项使用前的核查：现在能不能用到别的案件、要不要先问。 */
export function crossCheck(i: Pick<LearnedItem, "source_state" | "source_names" | "source_matter_id">): { tone: "ok" | "warn" | "bad"; text: string } {
  if (i.source_names.length > 0) return { tone: "bad", text: `里面有来源案件的当事人（${i.source_names.slice(0, 3).join("、")}），改掉之前不会用到别的事项` };
  if (i.source_state === "gone" || i.source_state === "left") return { tone: "warn", text: `${i.source_state === "gone" ? "来源事项已删除" : "你已不在来源事项里"}，用到团队事项前每次都先问你` };
  return { tone: "ok", text: i.source_matter_id ? "没有发现来源案件的当事人；团队事项里有人不在来源案件时，会先问你" : "没有来源案件" };
}

/** 删掉以后告诉律师：哪些文书用过它。 */
export function affectedText(used: readonly UsedIn[]): string {
  const files = used.flatMap((u) => u.artifacts);
  return used.length === 0 ? "没有文书用过它。" : files.length === 0 ? `有 ${used.length} 个任务用过它，没有留下文书。` : `有 ${files.length} 份文书是带着它写的，需要的话逐份看一下。`;
}

// ── 开始前：这次会带上 ──
export interface CarryCount {
  styles: number;
  points: number;
  asks: number;
}
/** “（必须遵守）”是知识库里批准人定的，取消不了。 */
export const isMust = (p: { text: string; from_library?: string }): boolean => !!p.from_library && p.text.endsWith("（必须遵守）");
export function carryCount(r: ForRun, c: LearnedChoice): CarryCount {
  const on = r.use.filter((i) => isMust(i) || !c.skip.includes(i.item_id));
  const yes = r.ask.filter((a) => c.use.includes(a.item_id));
  const n = (k: string): number => on.filter((i) => i.kind === k).length + yes.filter((i) => i.kind === k).length;
  return { styles: n("style"), points: n("point"), asks: r.ask.filter((a) => !c.use.includes(a.item_id) && !c.skip.includes(a.item_id)).length };
}
const both = (styles: number, points: number): string => [styles > 0 ? `${styles} 条写法` : "", points > 0 ? `${points} 条办案要点` : ""].filter(Boolean).join("、");
export function carryLine(n: CarryCount, off: number): string {
  const t = both(n.styles, n.points);
  return `${t ? `这次带上 ${t}` : "这次不带写法和要点"}${off > 0 ? `，取消了 ${off} 条` : ""}${n.asks > 0 ? `；${n.asks} 条要先问你` : ""}`;
}
/** 取消 / 恢复一条。 */
export function toggleSkip(c: LearnedChoice, id: string, on: boolean): LearnedChoice {
  return { ...c, skip: on ? c.skip.filter((x) => x !== id) : [...new Set([...c.skip, id])] };
}
export function answerAsk(c: LearnedChoice, id: string, yes: boolean): LearnedChoice {
  return { use: yes ? [...new Set([...c.use, id])] : c.use.filter((x) => x !== id), skip: yes ? c.skip.filter((x) => x !== id) : [...new Set([...c.skip, id])] };
}
export function askText(a: ForRun["ask"][number]): string {
  const who = a.members.slice(0, 3).join("、") + (a.members.length > 3 ? `等 ${a.members.length} 人` : "");
  if (a.reason === "source_gone") return "它的来源事项已删除，或你已不在里面，没法核对谁能看。这次用吗？";
  return `它来自${a.source_title ? `〈${a.source_title}〉` : "另一个事项"}；本事项的成员${who}不在那个事项里。这次用吗？`;
}

// ── 这份用到了哪些 ──
export function usedLine(v: UsedView, what = "这一稿"): string | null {
  if (v.styles + v.points === 0) return null;
  if (v.mine) return `${what}用了 ${both(v.styles, v.points)}`;
  const who = v.by_name ? `${v.by_name}带上的` : "发起人带上的";
  return v.items.length > 0 ? `${what}用了${who} ${both(v.styles, v.points)}` : `${what}用了 ${v.styles + v.points} 条个人写法或要点`;
}

// ── 方法 ──
/** 以哪张内置卡为底；从头写的给一张只问“要做什么”的卡。步骤换成律师自己的。 */
export function methodCard(m: { item_id: string; body: MethodBody }): ScenarioCard {
  const base = m.body.base_skill ? SCENARIOS.find((c) => c.skill === m.body.base_skill && c.scenario === "a1.agent_task") : undefined;
  const steps = m.body.steps.map((s) => s.text);
  if (base) return { ...base, title: m.body.title, steps };
  return {
    id: `my-${m.item_id}`,
    line: "litigation",
    title: m.body.title,
    gives: "相关材料",
    gets: ["按这个方法写出的文书"],
    scenario: "a1.agent_task",
    verb: "开始",
    goal: "{task}",
    fields: [{ key: "task", label: "这次要做什么", kind: "long", required: true, placeholder: "例如：按这个方法为本案写一份代理意见" }],
    minMaterials: 0,
    steps,
    intents: [],
  } as ScenarioCard;
}
/** 开始面板要用的方法：自己的在用的，或知识库里批准过的；from 写明来源，不冒充内置。 */
export function methodFor(r: { mine: readonly MethodItem[]; shared: readonly SharedMethod[] }, id: string): { card: ScenarioCard; from: string } | null {
  const mine = r.mine.find((m) => m.item_id === id && m.status === "active");
  const m = mine ?? r.shared.find((x) => x.item_id === id);
  if (!m) return null;
  const who = "library" in m ? `来自${LIB_SCOPE[m.library.scope]}知识库〈${m.library.name}〉的方法` : "你自己的方法";
  return { card: methodCard(m), from: `${who}，${m.base_title ? `以内置方法〈${m.base_title}〉为底` : "没有用内置方法"}。` };
}
/** #/start/my-<编号> */
export const methodStart = (id: string): string => `/start/my-${id}`;
export const methodIdOf = (start: string | undefined): string | null => (start?.startsWith("my-") ? start.slice(3) : null);

export function methodProblem(m: Pick<MethodBody, "title" | "steps">): string | null {
  if (!m.title.trim()) return "先给方法起个名字";
  return m.steps.some((s) => s.text.trim()) ? null : "至少写一步";
}
export const moveStep = <T,>(list: readonly T[], i: number, d: -1 | 1): T[] => {
  const j = i + d;
  if (j < 0 || j >= list.length) return [...list];
  const out = [...list];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
};

// ── 知识库 ──
export const LIB_SCOPE: Readonly<Record<string, string>> = { team: "团队", firm: "本所" };
export const pendingOf = (e: LibraryEntry): LibraryVersion[] => e.versions.filter((v) => v.status === "pending");
/** 等我批准的：我能批准、不是我自己提交的。 */
export const waitingForMe = (l: LibraryView): { entry: LibraryEntry; version: LibraryVersion }[] => (l.can_approve ? l.entries.flatMap((entry) => pendingOf(entry).filter((v) => v.by !== l.me).map((version) => ({ entry, version }))) : []);
/** 我提交的里还没有结果的、被退回的、过期的（每条只看最近一次）。 */
export const mySubmissions = (l: LibraryView): { entry: LibraryEntry; version: LibraryVersion }[] =>
  l.entries.flatMap((entry) => {
    const version = entry.versions.filter((v) => v.by === l.me).at(-1);
    return version && version.status !== "approved" ? [{ entry, version }] : [];
  });
export const libTitle = (v: LibraryVersion): string => v.content.title ?? v.content.text ?? "";
export function versionState(e: LibraryEntry, v: LibraryVersion): { text: string; tone: "ok" | "gray" | "warn" | "bad" } {
  if (v.status === "pending") return { text: "等批准", tone: "warn" };
  if (v.status === "rejected") return { text: "已退回", tone: "bad" };
  if (v.status === "expired") return { text: "30 天没人处理，已失效", tone: "gray" };
  return e.current?.submission === v.submission ? { text: "正在用", tone: "ok" } : { text: "以前用过", tone: "gray" };
}
/** 谁能看见：成员名单说成一句。 */
export function whoSees(l: Pick<LibraryView, "members" | "me">): string {
  const n = l.members.map((m) => (m.user_id === l.me ? "你" : m.name));
  return n.length === 1 ? "现在只有你自己能看见" : `${n.slice(0, 6).join("、")}${n.length > 6 ? `等 ${n.length} 人` : ""}能看见`;
}
/** 这个库现在批得了吗：自己提交的要别人批，只有一个能批准的人时说清楚。 */
export function approverGap(l: Pick<LibraryView, "members" | "me" | "scope">): string | null {
  const others = l.members.filter((m) => m.can_approve && m.user_id !== l.me);
  if (others.length > 0) return null;
  return l.scope === "firm" ? "名单里除了你没有别的批准人：你自己提交的要由另一位处理。请把本所指定的另一位批准人加进来，并设为批准人。" : "除了你没有别人能批准：你自己提交的要由另一位批准人处理，先把同事加进来并设为批准人。";
}
/** 依据是个人判断、某地法院做法的：不能设为必须，也不能进本所。 */
export const canMust = (v: LibraryVersion, type: "point" | "method"): boolean => type === "method" || !["judgment", "court"].includes(String(v.content.basis_type));
export function firmBlocked(i: LearnedItem, scope: "team" | "firm"): string | null {
  return scope === "firm" && i.kind === "point" && ["judgment", "court"].includes(i.body.basis_type) ? `依据是“${BASIS_TEXT[i.body.basis_type]}”的要点不能进本所库，可以提交到团队` : null;
}
/** 两版之间改了什么：按步骤逐条比，给批准人看。 */
export function methodRows(a: LibraryVersion["content"] | null, b: LibraryVersion["content"]): { text: string; mark: "same" | "new" | "gone" }[] {
  const list = (c: LibraryVersion["content"] | null): string[] => (c ? (c.steps ? [...c.steps.map((s) => s.text), ...(c.checks ?? []).map((x) => `核对：${x}`)] : [c.text ?? "", c.basis ? `依据：${c.basis}` : ""].filter(Boolean)) : []);
  const x = list(a);
  const y = list(b);
  if (!a) return y.map((text) => ({ text, mark: "same" }));
  return [...y.map((text) => ({ text, mark: x.includes(text) ? ("same" as const) : ("new" as const) })), ...x.filter((t) => !y.includes(t)).map((text) => ({ text, mark: "gone" as const }))];
}
/** 提交前先选知识库：能提交的（不是只看的成员）。 */
export const canSubmitTo = (l: { my_role: string | null }): boolean => l.my_role !== null && l.my_role !== "viewer";

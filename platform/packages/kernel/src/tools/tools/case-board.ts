/**
 * 诉讼可视化（第 78 批 D-381）：viz.case_board——把多案件的程序节点与金额整理成一份可打印的单文件 HTML
 * （管理层要点、金额敞口图、诉讼时间线、逐案一览、大事记与来源），登记为本任务的草稿成果。
 *
 * 为什么由内核画、不让助手自己拼 HTML：第 78 批对抗评测（诉讼可视化任务）里本产品只能交 Word 汇报与 Excel 附表、没有任何图表；
 * 托管 Agent 能自由写 HTML，但图里的合计、方向与时间点全凭模型心算与手抄。这里助手只交结构化数据，内核做三件事：
 * 1. 核对：日期格式与不晚于截至日、金额为非负有限数、每个节点必须写来源文件且来源是本事项的材料（逐条报错，整份不生成）；
 * 2. 汇总：分收、付两个方向算诉请、裁判 / 和解、已付合计，材料未显示的金额单列“未显示”件数、不按 0 计；
 * 3. 绘制：纯 HTML + 内联 SVG，零脚本、零外部资源（预览隔离框架与打印都能直接显示），一种主色 + 灰阶，A4 打印友好。
 * 文字原样转义；事项代号（令牌）保留，预览在本机还原、导出时按事项令牌表还原。
 */
import { DomainError } from "@zr-legal/domain";
import type { InvokeCtx } from "../registry.ts";
import { registerToolArtifact } from "./review.ts";

export type CaseDirection = "receivable" | "payable";
export type CaseStage = "未起诉" | "一审" | "二审" | "再审" | "仲裁" | "执行" | "调解" | "已结";
export type EventKind = "filing" | "hearing" | "judgment" | "settlement" | "enforcement" | "payment" | "preservation" | "other";

export const CASE_STAGES: readonly CaseStage[] = ["未起诉", "一审", "二审", "再审", "仲裁", "执行", "调解", "已结"];
export const EVENT_KINDS: readonly EventKind[] = ["filing", "hearing", "judgment", "settlement", "enforcement", "payment", "preservation", "other"];

export interface CaseBoardEvent {
  date: string;
  event: string;
  kind?: EventKind;
  amount?: number | null;
  source: { document: string; page?: string | number; quote?: string };
}

export interface CaseBoardCase {
  name: string;
  case_no?: string;
  counterparty?: string;
  role: string;
  stage: CaseStage;
  status: string;
  direction: CaseDirection;
  amounts?: { claimed?: number | null; adjudicated?: number | null; settled?: number | null; paid?: number | null };
  risk?: "high" | "medium" | "low";
  next_step?: { date?: string; item: string };
  note?: string;
  events: CaseBoardEvent[];
}

export interface CaseBoardInput {
  title: string;
  as_of: string;
  subject?: string;
  audience?: "management" | "client" | "internal" | "court";
  summary?: string[];
  limits?: string[];
  cases: CaseBoardCase[];
}

export interface DirectionTotals {
  cases: number;
  claimed: number;
  claimed_unknown: number;
  outcome: number;
  outcome_unknown: number;
  paid: number;
  paid_unknown: number;
}

export interface CaseBoardStats {
  cases: number;
  events: number;
  documents: number;
  receivable: DirectionTotals;
  payable: DirectionTotals;
  /** 未结案件（阶段不是“已结”）分方向的合计：首屏卡片用它——已结、已败诉的历史诉请不进当前敞口（第 78 批盲评 T3）。 */
  receivable_open: DirectionTotals;
  payable_open: DirectionTotals;
  by_stage: Record<string, number>;
  high_risk: number;
}

const MAX_CASES = 40;
const MAX_EVENTS = 400;
const MAX_AMOUNT = 1e12;

const DATE_RE = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/;

/** “YYYY-MM-DD”或“YYYY-MM”→ 当日 UTC 毫秒（只有年月的放在当月 15 日）；不合法为 null。纯函数。 */
export function parseBoardDate(s: unknown): number | null {
  if (typeof s !== "string") return null;
  const m = DATE_RE.exec(s.trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = m[3] ? Number(m[3]) : 15;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return t;
}

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** 金额：元，千分位、两位小数（整数不带小数）。 */
export function fmtYuan(n: number): string {
  const fixed = Math.round(n * 100) / 100;
  const [i, f] = fixed.toFixed(2).split(".");
  const int = i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return f === "00" ? `${int} 元` : `${int}.${f} 元`;
}

/** 金额：万元（图上标注用），最多四位小数、去掉末尾 0。 */
export function fmtWan(n: number, digits = 4): string {
  const k = 10 ** digits;
  const s = (Math.round((n / 10000) * k) / k).toFixed(digits).replace(/\.?0+$/, "");
  return `${s} 万元`;
}

function isAmount(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v < MAX_AMOUNT;
}

/** 来源文件名比对用：去扩展名、去书名号与空白、统一全半角括号。 */
function normDoc(s: string): string {
  return s
    .replace(/\.(pdf|docx?|xlsx?|txt|md|jpe?g|png)$/i, "")
    .replace(/[《》\s]/g, "")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .toLowerCase();
}

/** 来源是否为本事项的材料：文件名（去扩展名后）相等，或一方包含另一方且不短于 4 个字。纯函数。 */
export function matchMaterial(doc: string, materials: readonly string[]): string | null {
  const d = normDoc(doc);
  if (!d) return null;
  for (const m of materials) if (normDoc(m) === d) return m;
  if (d.length < 4) return null;
  for (const m of materials) {
    const n = normDoc(m);
    if (n.length >= 4 && (n.includes(d) || d.includes(n))) return m;
  }
  return null;
}

/** 当前起作用的结果金额：有和解（调解、执行和解）金额的以和解为准，否则取裁判金额。 */
function outcomeOf(c: CaseBoardCase): number | null {
  const a = c.amounts ?? {};
  if (isAmount(a.settled)) return a.settled;
  if (isAmount(a.adjudicated)) return a.adjudicated;
  return null;
}

/** 核对入参：返回逐条问题（空即可以生成）。纯函数。 */
export function validateCaseBoard(p: CaseBoardInput, materials: readonly string[]): string[] {
  const problems: string[] = [];
  if (!p || typeof p !== "object") return ["参数须是对象"];
  if (!String(p.title ?? "").trim()) problems.push("title 不能为空");
  const asOf = parseBoardDate(p.as_of);
  if (asOf === null) problems.push(`as_of 须写成 YYYY-MM-DD（现为“${String(p.as_of ?? "")}”）`);
  const cases = Array.isArray(p.cases) ? p.cases : [];
  if (cases.length === 0) problems.push("cases 至少一件");
  if (cases.length > MAX_CASES) problems.push(`案件至多 ${MAX_CASES} 件（现有 ${cases.length} 件）：同一对方的多个案号可合并成一条，或按对方 / 项目分两张图`);
  let events = 0;
  cases.forEach((c, i) => {
    const at = `第 ${i + 1} 件（${String(c?.name ?? "").slice(0, 20) || "未命名"}）`;
    if (!String(c?.name ?? "").trim()) problems.push(`${at}：name 不能为空`);
    if (!CASE_STAGES.includes(c?.stage)) problems.push(`${at}：stage 须是 ${CASE_STAGES.join("、")} 之一`);
    if (c?.direction !== "receivable" && c?.direction !== "payable") problems.push(`${at}：direction 写 receivable（我方收款）或 payable（我方付款）；一案双向的拆成两条`);
    for (const [k, v] of Object.entries(c?.amounts ?? {})) {
      if (v !== null && v !== undefined && !isAmount(v)) problems.push(`${at}：amounts.${k} 须是不小于 0 的数字（元）；材料没显示的不写`);
    }
    if (c?.next_step?.date && parseBoardDate(c.next_step.date) === null) problems.push(`${at}：next_step.date 须写成 YYYY-MM-DD`);
    const evs = Array.isArray(c?.events) ? c.events : [];
    if (evs.length === 0) problems.push(`${at}：至少写一个有材料支撑的节点（events）`);
    evs.forEach((e, j) => {
      events++;
      const where = `${at}节点 ${j + 1}`;
      const t = parseBoardDate(e?.date);
      if (t === null) problems.push(`${where}：date 须写成 YYYY-MM-DD 或 YYYY-MM（现为“${String(e?.date ?? "")}”）`);
      else if (asOf !== null && t > asOf) problems.push(`${where}：${e.date} 晚于截至日 ${p.as_of}；截至日之后的安排写进 next_step`);
      if (!String(e?.event ?? "").trim()) problems.push(`${where}：event 不能为空`);
      if (e?.kind !== undefined && !EVENT_KINDS.includes(e.kind)) problems.push(`${where}：kind 须是 ${EVENT_KINDS.join("、")} 之一`);
      if (e?.amount !== undefined && e.amount !== null && !isAmount(e.amount)) problems.push(`${where}：amount 须是不小于 0 的数字（元）`);
      const doc = String(e?.source?.document ?? "").trim();
      if (!doc) problems.push(`${where}：source.document 必须写来源材料的文件名（没有材料支撑的节点不画）`);
      else if (!matchMaterial(doc, materials)) problems.push(`${where}：来源“${doc.slice(0, 40)}”不是本事项的材料，照材料清单里的文件名写`);
      if (typeof e?.source?.quote === "string" && e.source.quote.length > 120) problems.push(`${where}：source.quote 至多 120 字`);
    });
  });
  if (events > MAX_EVENTS) problems.push(`节点至多 ${MAX_EVENTS} 个（现有 ${events} 个）`);
  return problems;
}

function emptyTotals(): DirectionTotals {
  return { cases: 0, claimed: 0, claimed_unknown: 0, outcome: 0, outcome_unknown: 0, paid: 0, paid_unknown: 0 };
}

/** 汇总：分方向的诉请、结果、已付合计（未显示的单列件数）；按阶段计件；来源材料份数。纯函数。 */
export function caseBoardStats(p: CaseBoardInput, materials: readonly string[]): CaseBoardStats {
  const receivable = emptyTotals();
  const payable = emptyTotals();
  const receivableOpen = emptyTotals();
  const payableOpen = emptyTotals();
  const by_stage: Record<string, number> = {};
  const docs = new Set<string>();
  let events = 0;
  let high = 0;
  for (const c of p.cases) {
    const a = c.amounts ?? {};
    const o = outcomeOf(c);
    const targets = [c.direction === "payable" ? payable : receivable];
    if (c.stage !== "已结") targets.push(c.direction === "payable" ? payableOpen : receivableOpen);
    for (const t of targets) {
      t.cases++;
      if (isAmount(a.claimed)) t.claimed += a.claimed;
      else t.claimed_unknown++;
      if (o !== null) t.outcome += o;
      else t.outcome_unknown++;
      if (isAmount(a.paid)) t.paid += a.paid;
      else t.paid_unknown++;
    }
    by_stage[c.stage] = (by_stage[c.stage] ?? 0) + 1;
    if (c.risk === "high") high++;
    for (const e of c.events) {
      events++;
      const m = matchMaterial(e.source.document, materials);
      if (m) docs.add(m);
    }
  }
  const round = (t: DirectionTotals) => ({ ...t, claimed: Math.round(t.claimed * 100) / 100, outcome: Math.round(t.outcome * 100) / 100, paid: Math.round(t.paid * 100) / 100 });
  return { cases: p.cases.length, events, documents: docs.size, receivable: round(receivable), payable: round(payable), receivable_open: round(receivableOpen), payable_open: round(payableOpen), by_stage, high_risk: high };
}

const INK = "#1f3a5f";
const INK_LIGHT = "#c9d4e2";
const PAY = "#9a3412";
const PAY_LIGHT = "#f3d3c2";
const GRAY = "#6b7280";
const LINE = "#d6d9de";

const KIND_LABEL: Record<EventKind, string> = {
  filing: "起诉 / 申请",
  hearing: "开庭 / 审理",
  judgment: "判决 / 裁定 / 裁决",
  settlement: "调解 / 和解",
  enforcement: "执行",
  payment: "付款 / 收款",
  preservation: "保全",
  other: "其他",
};

/** 节点的图形：判决方块、和解菱形、付款实心圆、其余空心圆（打印成黑白也能分）。 */
function marker(kind: EventKind, x: number, y: number, color: string): string {
  const r = 5.5;
  switch (kind) {
    case "judgment":
      return `<rect x="${x - r}" y="${y - r}" width="${2 * r}" height="${2 * r}" fill="${color}"/>`;
    case "settlement":
      return `<polygon points="${x},${y - r - 1} ${x + r + 1},${y} ${x},${y + r + 1} ${x - r - 1},${y}" fill="${color}"/>`;
    case "payment":
      return `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`;
    case "enforcement":
      return `<polygon points="${x},${y - r - 1} ${x + r + 1},${y + r} ${x - r - 1},${y + r}" fill="${color}"/>`;
    default:
      return `<circle cx="${x}" cy="${y}" r="${r - 0.5}" fill="#ffffff" stroke="${color}" stroke-width="2"/>`;
  }
}

interface NumberedEvent {
  no: number;
  caseIndex: number;
  t: number;
  e: CaseBoardEvent;
}

function numberEvents(p: CaseBoardInput): NumberedEvent[] {
  const all: NumberedEvent[] = [];
  p.cases.forEach((c, ci) => c.events.forEach((e) => all.push({ no: 0, caseIndex: ci, t: parseBoardDate(e.date)!, e })));
  all.sort((a, b) => a.t - b.t || a.caseIndex - b.caseIndex);
  all.forEach((x, i) => (x.no = i + 1));
  return all;
}

function caseOrder(p: CaseBoardInput): number[] {
  const first = p.cases.map((c) => Math.min(...c.events.map((e) => parseBoardDate(e.date)!)));
  return p.cases.map((_, i) => i).sort((a, b) => first[a]! - first[b]! || a - b);
}

function caseLabel(c: CaseBoardCase): string {
  return c.name.length > 14 ? `${c.name.slice(0, 13)}…` : c.name;
}

/**
 * 没有结果金额时，按现状一句话给出结果（第 78 批第 6 轮 T3：驳回、调解了结的案件在金额图上标“结果未显示”，与逐案表“未获支持”矛盾）。
 * 只认明确的结果用语；“部分支持”“未判”等仍回落到“结果未显示”。纯函数。
 */
export function resultWordOf(c: Pick<CaseBoardCase, "status" | "stage">): string | null {
  const s = String(c.status ?? "");
  if (/部分支持|部分驳回/.test(s)) return null;
  if (/驳回|不予支持|未获支持/.test(s)) return "结果：驳回";
  if (/撤诉|撤回(起诉|申请|仲裁)/.test(s)) return "结果：撤诉";
  if (/调解(结案|了结|已结)|已调解|达成调解/.test(s)) return "调解了结·金额未显示";
  if (/和解(结案|了结)|已和解|达成和解/.test(s)) return "和解了结·金额未显示";
  return null;
}

/** 金额敞口图：每案一行，浅色为诉请、深色为裁判 / 和解，右侧标数；未显示的写“材料未显示”，不画成 0。 */
function exposureSvg(p: CaseBoardInput, dir: CaseDirection): string {
  const rows = p.cases.map((c, i) => ({ c, i })).filter((x) => x.c.direction === dir);
  if (rows.length === 0) return "";
  const color = dir === "receivable" ? INK : PAY;
  const light = dir === "receivable" ? INK_LIGHT : PAY_LIGHT;
  const max = Math.max(1, ...rows.flatMap(({ c }) => [c.amounts?.claimed, outcomeOf(c)].filter(isAmount) as number[]));
  const W = 920, left = 190, right = 250, rowH = 34, top = 8;
  const plot = W - left - right;
  const H = top + rows.length * rowH + 8;
  const parts: string[] = [];
  rows.forEach(({ c }, k) => {
    const y = top + k * rowH;
    const claimed = isAmount(c.amounts?.claimed) ? c.amounts!.claimed! : null;
    const out = outcomeOf(c);
    parts.push(`<text x="${left - 10}" y="${y + 19}" text-anchor="end" font-size="13" fill="#111827">${esc(caseLabel(c))}<title>${esc(c.name)}${c.case_no ? `　${esc(c.case_no)}` : ""}</title></text>`);
    parts.push(`<line x1="${left}" y1="${y + rowH - 2}" x2="${left + plot}" y2="${y + rowH - 2}" stroke="#eef0f2"/>`);
    if (claimed !== null) parts.push(`<rect x="${left}" y="${y + 6}" width="${Math.max(1.5, (claimed / max) * plot)}" height="20" fill="${light}"/>`);
    if (out !== null) parts.push(`<rect x="${left}" y="${y + 11}" width="${Math.max(1.5, (out / max) * plot)}" height="10" fill="${color}"/>`);
    const label = [claimed !== null ? `诉请 ${fmtWan(claimed, 2)}` : "诉请未显示", out !== null ? `${isAmount(c.amounts?.settled) ? "和解" : "裁判"} ${fmtWan(out, 2)}` : resultWordOf(c) ?? "结果未显示"].join(" ｜ ");
    parts.push(`<text x="${left + plot + 8}" y="${y + 19}" font-size="12" fill="${claimed === null && out === null ? GRAY : "#111827"}">${esc(label)}</text>`);
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="金额敞口（${dir === "receivable" ? "我方收款" : "我方付款"}）" xmlns="http://www.w3.org/2000/svg" font-family="inherit">${parts.join("")}</svg>`;
}

/** 编号标注的估计宽度（10 号字：数字与“–”约 6 像素，顿号约 10 像素）。 */
export function labelWidth(text: string): number {
  return [...text].reduce((w, ch) => w + (ch === "、" ? 10 : 6), 4);
}

/**
 * 同一泳道的编号标注（第 79 批 D-402）：相距不到 24 像素的节点并成一组，并后标注框仍会相互压住的再并；
 * 编号连续（三个以上）写“15–17”，否则用顿号；位置取组内平均。纯函数。
 */
export function clusterLabels(pts: readonly { x: number; no: number }[]): { x: number; text: string }[] {
  const sorted = [...pts].sort((a, b) => a.x - b.x);
  let groups: { x: number; no: number }[][] = [];
  for (const p of sorted) {
    const g = groups[groups.length - 1];
    if (g && p.x - g[g.length - 1]!.x < 24) g.push(p);
    else groups.push([p]);
  }
  const label = (g: { x: number; no: number }[]) => {
    const nos = [...new Set(g.map((p) => p.no))].sort((a, b) => a - b);
    const consecutive = nos.length > 2 && nos.every((v, i) => i === 0 || v === nos[i - 1]! + 1);
    return { x: g.reduce((sum, p) => sum + p.x, 0) / g.length, text: consecutive ? `${nos[0]}–${nos[nos.length - 1]}` : nos.join("、") };
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i + 1 < groups.length; i++) {
      const l = label(groups[i]!), r = label(groups[i + 1]!);
      if (l.x + labelWidth(l.text) / 2 + 3 > r.x - labelWidth(r.text) / 2) {
        groups = [...groups.slice(0, i), [...groups[i]!, ...groups[i + 1]!], ...groups.slice(i + 2)];
        changed = true;
        break;
      }
    }
  }
  return groups.map(label);
}

/** 诉讼时间线：每案一条泳道，节点按类型画不同形状并标大事记编号；红色虚线是截至日。 */
function timelineSvg(p: CaseBoardInput, numbered: NumberedEvent[]): string {
  const asOf = parseBoardDate(p.as_of)!;
  const order = caseOrder(p);
  const ts = numbered.map((n) => n.t);
  const minT = Math.min(...ts);
  const maxT = Math.max(asOf, ...ts);
  const y0 = new Date(minT).getUTCFullYear();
  const startM = new Date(minT).getUTCMonth();
  const start = Date.UTC(y0, startM, 1);
  const endD = new Date(maxT);
  const end = Date.UTC(endD.getUTCFullYear(), endD.getUTCMonth() + 1, 1);
  const W = 920, left = 190, right = 20, top = 34, laneH = 36;
  const plot = W - left - right;
  const x = (t: number) => left + ((t - start) / Math.max(1, end - start)) * plot;
  const H = top + order.length * laneH + 12;
  const parts: string[] = [];
  // 刻度：跨度大于 30 个月按年，否则按季度
  const months = (endD.getUTCFullYear() - y0) * 12 + endD.getUTCMonth() - startM + 1;
  for (let y = y0, m = startM; Date.UTC(y, m, 1) <= end; m++) {
    if (m > 11) {
      m = 0;
      y++;
    }
    const t = Date.UTC(y, m, 1);
    if (t > end) break;
    const yearTick = m === 0;
    const showTick = months > 30 ? yearTick : m % 3 === 0;
    if (!showTick && t !== start) continue;
    const xx = x(t);
    parts.push(`<line x1="${xx}" y1="${top - 6}" x2="${xx}" y2="${H - 8}" stroke="${yearTick ? "#cfd5dc" : "#eceef1"}"/>`);
    parts.push(`<text x="${xx + 3}" y="${top - 12}" font-size="11" fill="${GRAY}">${y}${months > 30 ? "" : `.${String(m + 1).padStart(2, "0")}`}</text>`);
  }
  order.forEach((ci, k) => {
    const c = p.cases[ci]!;
    const y = top + k * laneH + laneH / 2;
    const color = c.direction === "payable" ? PAY : INK;
    const evs = numbered.filter((n) => n.caseIndex === ci);
    const xs = evs.map((n) => x(n.t));
    parts.push(`<text x="${left - 10}" y="${y + 4}" text-anchor="end" font-size="13" fill="#111827">${esc(caseLabel(c))}<title>${esc(c.name)}${c.case_no ? `　${esc(c.case_no)}` : ""}</title></text>`);
    parts.push(`<line x1="${Math.min(...xs)}" y1="${y}" x2="${Math.max(...xs)}" y2="${y}" stroke="${color}" stroke-opacity="0.35" stroke-width="3"/>`);
    for (const n of evs) {
      const xx = x(n.t);
      parts.push(`<g>${marker(n.e.kind ?? "other", xx, y, color)}<title>${esc(`${n.no}. ${n.e.date} ${n.e.event}${isAmount(n.e.amount) ? `（${fmtYuan(n.e.amount)}）` : ""}`)}</title></g>`);
    }
    // 编号标注（第 79 批 D-402）：挨得近的节点并成一个标注、一律放在泳道上方，不再上下交替——放到下方的会压住下一条泳道的编号
    // （T3 r10 盲评：2022 年附近 15/17、34/35 重叠）；靠近右缘的往里收，不出图
    for (const cl of clusterLabels(evs.map((n) => ({ x: x(n.t), no: n.no })))) {
      const half = labelWidth(cl.text) / 2;
      const cx = Math.min(Math.max(cl.x, left + half), W - 2 - half);
      parts.push(`<text x="${cx}" y="${y - 9}" text-anchor="middle" font-size="10" fill="${GRAY}">${cl.text}</text>`);
    }
  });
  const xa = x(asOf);
  parts.push(`<line x1="${xa}" y1="${top - 6}" x2="${xa}" y2="${H - 8}" stroke="#b42318" stroke-dasharray="4 3" stroke-width="1.5"/>`);
  const nearRight = xa > W - 110;
  parts.push(`<text x="${nearRight ? xa - 4 : xa + 4}" y="${H - 1}" text-anchor="${nearRight ? "end" : "start"}" font-size="11" fill="#b42318">截至 ${esc(p.as_of)}</text>`);
  return `<svg viewBox="0 0 ${W} ${H + 6}" width="100%" role="img" aria-label="诉讼时间线" xmlns="http://www.w3.org/2000/svg" font-family="inherit">${parts.join("")}</svg>`;
}

function legendHtml(): string {
  const item = (k: EventKind) => `<span class="lg"><svg width="16" height="16" viewBox="0 0 16 16">${marker(k, 8, 8, INK)}</svg>${KIND_LABEL[k]}</span>`;
  return `<div class="legend">${(["filing", "judgment", "settlement", "enforcement", "payment", "other"] as EventKind[]).map(item).join("")}<span class="lg"><span class="sw" style="background:${INK}"></span>我方收款</span><span class="lg"><span class="sw" style="background:${PAY}"></span>我方付款</span><span class="lg"><span class="sw dash"></span>截至日</span></div>`;
}

/** 首屏卡片：未结案件一个方向的当前数（有裁判 / 和解的先看裁判 / 和解，都没有才看诉请）。 */
function openCard(t: DirectionTotals, dir: "收款" | "付款"): string {
  const box = (big: string, small: string) => `<div class="card"><b>${esc(big)}</b><span>${esc(small)}</span></div>`;
  if (t.cases === 0) return box("—", `未结案件里没有我方${dir}`);
  if (t.outcome_unknown < t.cases) return box(fmtWan(t.outcome, 2), `未结 ${t.cases} 件·我方${dir}·裁判 / 和解合计${t.outcome_unknown ? `（另 ${t.outcome_unknown} 件未裁判或未显示）` : ""}`);
  if (t.claimed_unknown < t.cases) return box(fmtWan(t.claimed, 2), `未结 ${t.cases} 件·我方${dir}·均未裁判，诉请合计${t.claimed_unknown ? `（另 ${t.claimed_unknown} 件未显示）` : ""}`);
  return box("未显示", `未结 ${t.cases} 件·我方${dir}·金额材料未显示`);
}

function totalsLine(t: DirectionTotals): string {
  // 一件也没显示的写“未显示”，不写“0 元”（0 元会被读成已查明没有）
  const part = (v: number, unknown: number, label: string) => (unknown >= t.cases ? `${label} 材料未显示（${unknown} 件）` : `${label} ${fmtYuan(v)}${unknown ? `（另 ${unknown} 件未显示）` : ""}`);
  return [part(t.claimed, t.claimed_unknown, "诉请"), part(t.outcome, t.outcome_unknown, "裁判 / 和解"), part(t.paid, t.paid_unknown, "已付")].join("；");
}

const STYLE = `
*{box-sizing:border-box}
body{margin:0;background:#ffffff;color:#111827;font-family:-apple-system,'PingFang SC','Microsoft YaHei','微软雅黑','Hiragino Sans GB','Noto Sans CJK SC',sans-serif;font-size:14px;line-height:1.65}
.page{max-width:980px;margin:0 auto;padding:32px 28px 40px}
.bar{height:6px;background:${INK};margin-bottom:18px}
.kicker{font-size:12px;color:${INK};font-weight:600;letter-spacing:.5px}
h1{font-size:24px;line-height:1.35;margin:6px 0 6px;color:${INK}}
.meta{font-size:12.5px;color:${GRAY};margin-bottom:16px}
h2{font-size:17px;color:${INK};margin:26px 0 10px;padding-bottom:6px;border-bottom:1.5px solid ${INK}}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:8px 0 6px}
.card{border:1px solid ${LINE};background:#f7f9fb;padding:10px 12px}
.card b{display:block;font-size:20px;color:${INK};line-height:1.3}
.card span{font-size:12px;color:${GRAY}}
.box{border-left:4px solid ${INK};background:#f3f6f9;padding:10px 14px;margin:10px 0;font-size:13.5px}
.box.warn{border-left-color:#b54708;background:#fdf6ec}
ul.pts{margin:6px 0;padding-left:20px}
ul.pts li{margin:3px 0}
table{width:100%;border-collapse:collapse;font-size:12.5px;margin:6px 0}
th{background:${INK};color:#ffffff;text-align:left;font-weight:600;padding:6px 8px;white-space:nowrap}
td{border-bottom:1px solid ${LINE};padding:6px 8px;vertical-align:top}
tr:nth-child(even) td{background:#fafbfc}
td.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
td.src{color:#374151}
.muted{color:${GRAY}}
.legend{display:flex;flex-wrap:wrap;gap:14px;font-size:12px;color:#374151;margin:4px 0 2px}
.lg{display:inline-flex;align-items:center;gap:4px}
.sw{display:inline-block;width:14px;height:8px}
.sw.dash{border-top:2px dashed #b42318;height:0;width:16px}
.risk-high{color:#b42318;font-weight:600}.risk-medium{color:#b54708}.risk-low{color:${GRAY}}
.foot{margin-top:24px;font-size:12px;color:${GRAY};border-top:1px solid ${LINE};padding-top:10px}
@media print{.page{padding:0;max-width:none}h2{break-after:avoid}tr,svg{break-inside:avoid}.cards{grid-template-columns:repeat(4,1fr)}@page{size:A4;margin:14mm}}
`;

const AUDIENCE: Record<string, string> = { management: "管理层内部决策材料", client: "委托人沟通材料", internal: "律师团队内部分析", court: "庭审辅助材料" };
const RISK_LABEL: Record<string, string> = { high: "高", medium: "中", low: "低" };

/** 生成整份 HTML（入参须先经 validateCaseBoard 无问题）。纯函数。 */
export function renderCaseBoard(p: CaseBoardInput, materials: readonly string[], generatedOn: string, totalMaterials?: number): { html: string; stats: CaseBoardStats } {
  const stats = caseBoardStats(p, materials);
  const numbered = numberEvents(p);
  const order = caseOrder(p);
  const rec = stats.receivable;
  const pay = stats.payable;
  const card = (big: string, small: string) => `<div class="card"><b>${esc(big)}</b><span>${esc(small)}</span></div>`;
  const stageText = CASE_STAGES.filter((s) => stats.by_stage[s]).map((s) => `${s} ${stats.by_stage[s]} 件`).join("、");
  const sections: string[] = [];
  sections.push(`<div class="cards">${card(`${stats.cases} 件`, stageText || "案件")}${openCard(stats.receivable_open, "收款")}${openCard(stats.payable_open, "付款")}${card(`${stats.high_risk} 件`, "标为高风险")}</div>`);
  sections.push(
    `<div class="box"><b>口径</b>：诉请、裁判 / 和解、已付分开列示、互不相加；材料未显示的金额单列件数，不按 0 计；收款与付款不相互抵销；上方卡片只计未结案件（阶段不是“已结”），已结案件只作历史对照。` +
      `<br>未结·我方收款：${esc(stats.receivable_open.cases ? totalsLine(stats.receivable_open) : "无")}。<br>未结·我方付款：${esc(stats.payable_open.cases ? totalsLine(stats.payable_open) : "无")}。` +
      `<br><span class="muted">全部案件（含已结）·我方收款：${esc(totalsLine(rec))}。<br>全部案件（含已结）·我方付款：${esc(totalsLine(pay))}。</span></div>`,
  );
  const summary = (p.summary ?? []).map((s) => String(s).trim()).filter(Boolean).slice(0, 10);
  if (summary.length) sections.push(`<h2>一、需要先看的</h2><ul class="pts">${summary.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`);
  const n = (k: number) => ["一", "二", "三", "四", "五", "六", "七"][k + (summary.length ? 1 : 0)];
  let k = 0;
  const expo = [exposureSvg(p, "receivable"), exposureSvg(p, "payable")];
  sections.push(
    `<h2>${n(k++)}、金额敞口</h2><div class="legend"><span class="lg"><span class="sw" style="background:${INK_LIGHT}"></span>诉请（收款）</span><span class="lg"><span class="sw" style="background:${INK}"></span>裁判 / 和解（收款）</span><span class="lg"><span class="sw" style="background:${PAY_LIGHT}"></span>诉请（付款）</span><span class="lg"><span class="sw" style="background:${PAY}"></span>裁判 / 和解（付款）</span></div>` +
      (expo[0] ? `<div class="muted" style="margin-top:6px">我方收款</div>${expo[0]}` : "") +
      (expo[1] ? `<div class="muted" style="margin-top:6px">我方付款</div>${expo[1]}` : ""),
  );
  sections.push(`<h2>${n(k++)}、诉讼时间线</h2>${legendHtml()}${timelineSvg(p, numbered)}<div class="muted">节点旁的数字对应下文“大事记”编号；悬停节点可看事件。</div>`);
  const caseRows = order
    .map((ci) => {
      const c = p.cases[ci]!;
      const a = c.amounts ?? {};
      const amt = (v: unknown) => (isAmount(v) ? fmtYuan(v) : `<span class="muted">未显示</span>`);
      const next = c.next_step ? `${c.next_step.date ? `${esc(c.next_step.date)} ` : ""}${esc(c.next_step.item)}` : "";
      return `<tr><td><b>${esc(c.name)}</b>${c.case_no ? `<br><span class="muted">${esc(c.case_no)}</span>` : ""}${c.counterparty ? `<br>对方：${esc(c.counterparty)}` : ""}</td><td>${esc(c.role)}<br>${c.direction === "payable" ? "我方付款" : "我方收款"}</td><td>${esc(c.stage)}<br><span class="muted">${esc(c.status)}</span></td><td class="num">${amt(a.claimed)}</td><td class="num">${amt(isAmount(a.settled) ? a.settled : a.adjudicated)}${isAmount(a.settled) ? `<br><span class="muted">和解</span>` : ""}</td><td class="num">${amt(a.paid)}</td><td>${c.risk ? `<span class="risk-${c.risk}">${RISK_LABEL[c.risk]}</span>` : ""}${next ? `<br>${next}` : ""}${c.note ? `<br><span class="muted">${esc(c.note)}</span>` : ""}</td></tr>`;
    })
    .join("");
  sections.push(`<h2>${n(k++)}、逐案一览</h2><table><thead><tr><th>案件</th><th>我方地位</th><th>阶段 / 现状</th><th>诉请</th><th>裁判 / 和解</th><th>已付</th><th>风险 / 下一步</th></tr></thead><tbody>${caseRows}</tbody></table>`);
  const evRows = numbered
    .map((x) => {
      const c = p.cases[x.caseIndex]!;
      const src = matchMaterial(x.e.source.document, materials) ?? x.e.source.document;
      // 助手常把页码写成“第1页”“第 3—4 页”：去掉自带的“第 / 页”再套（第 78 批盲评 T3：来源列出现“第 第1页 页”）
      const pg = String(x.e.source.page ?? "").trim().replace(/^第\s*/, "").replace(/\s*页$/, "").trim();
      const page = pg ? ` 第 ${esc(pg)} 页` : "";
      const quote = x.e.source.quote ? `<br><span class="muted">“${esc(x.e.source.quote)}”</span>` : "";
      return `<tr><td class="num">${x.no}</td><td style="white-space:nowrap">${esc(x.e.date)}</td><td>${esc(caseLabel(c))}</td><td>${esc(x.e.event)}</td><td class="num">${isAmount(x.e.amount) ? fmtYuan(x.e.amount) : ""}</td><td class="src">《${esc(src.replace(/\.[a-z0-9]+$/i, ""))}》${page}${quote}</td></tr>`;
    })
    .join("");
  sections.push(`<h2>${n(k++)}、大事记与来源</h2><table><thead><tr><th>#</th><th>日期</th><th>案件</th><th>事件</th><th>金额</th><th>来源材料</th></tr></thead><tbody>${evRows}</tbody></table>`);
  const limits = (p.limits ?? []).map((s) => String(s).trim()).filter(Boolean).slice(0, 10);
  if (limits.length) sections.push(`<div class="box warn"><b>材料限制</b><ul class="pts">${limits.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>`);
  const head = `<div class="bar"></div><div class="kicker">${esc(AUDIENCE[p.audience ?? "internal"] ?? AUDIENCE.internal)}</div><h1>${esc(p.title)}</h1><div class="meta">${p.subject ? `${esc(p.subject)}　｜　` : ""}截至 ${esc(p.as_of)}　｜　依据材料 ${stats.documents} 份${totalMaterials ? `（本事项共 ${totalMaterials} 份）` : ""}、大事记 ${stats.events} 条　｜　制作于 ${esc(generatedOn)}</div>`;
  const foot = `<div class="foot">图中每个节点都对应一份本事项材料，并已逐条核对出处；合计数按逐案金额计算。可视化用于辅助理解案情，事实与金额以卷宗材料为准，须经办律师审定后使用。</div>`;
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(p.title)}</title><style>${STYLE}</style></head><body><div class="page">${head}${sections.join("")}${foot}</div></body></html>`;
  return { html, stats };
}

/** 入口：核对 → 生成；有问题整份不生成并逐条说明。纯函数（材料清单与日期由调用方给）。 */
export function buildCaseBoard(p: CaseBoardInput, materials: readonly string[], generatedOn: string, totalMaterials?: number): { html: string; stats: CaseBoardStats } {
  const problems = validateCaseBoard(p, materials);
  if (problems.length) {
    throw new DomainError(
      "validation",
      `图表没有生成，请改正后重新提交：${problems.slice(0, 10).join("；")}${problems.length > 10 ? `；另有 ${problems.length - 10} 处` : ""}`,
      422,
      { problems },
    );
  }
  return renderCaseBoard(p, materials, generatedOn, totalMaterials);
}

/** 本机当天日期（YYYY-MM-DD）。 */
function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 工具入口：取本事项材料文件名（隔离的不算；事项有代号表时同时给代号形态，助手看到的就是代号形态）→ 核对、生成 → 存文件；
 * 任务内调用登记为草稿成果（“助手生成的文件”，HTML 在预览隔离框架里显示，导出时按事项令牌表还原代号）。
 */
export function vizCaseBoardTool(ctx: InvokeCtx, p: CaseBoardInput) {
  const mid = ctx.claims.mid;
  if (!mid) throw new DomainError("forbidden", "令牌未绑定事项", 403);
  const plain = ctx.db.all<{ filename: string }>(`SELECT DISTINCT filename FROM document_versions WHERE matter_id = ? AND quarantined_at IS NULL`, [mid]).map((r) => r.filename);
  const tok = ctx.tokens ? ctx.tokens.tokenizer(mid) : null;
  const materials = [...new Set([...plain, ...(tok ? plain.map((f) => tok.tokenize(f).text) : [])])];
  const { html, stats } = buildCaseBoard(p, materials, localDay(), plain.length);
  const r = ctx.blobs.put(Buffer.from(html, "utf8"), mid);
  const title = String(p.title ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim().slice(0, 60) || "诉讼可视化";
  const how_to_use =
    "图表已生成：金额敞口、时间线、逐案一览、大事记与来源。答复与文书里引用合计数时逐字照抄 stats（诉请、裁判 / 和解、已付分开写，未显示的件数照写），不要自己加减；" +
    "要改图就改数据、用同一个 title 重新调用（成为新版本）。";
  if (typeof ctx.claims.rid !== "string") return { ...r, stats, how_to_use };
  const reg = registerToolArtifact(ctx, { kind: "a1_workspace_file", filename: `${title}.html`, sha256: r.sha256, storage_uri: r.storage_uri, manifest: { tool: "viz.case_board", cases: stats.cases, events: stats.events, documents: stats.documents } });
  return { ...reg, stats, how_to_use };
}

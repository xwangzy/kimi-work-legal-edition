/** 首页“等我处理的”的文字与顺序（V55 06 §3）。纯函数。 */
import { docHref } from "./doc-page.ts";
import type { HomeInbox, InboxDate, InboxDecide, InboxDraft } from "../api-home.ts";

export interface InboxRow {
  key: string;
  matter: string;
  text: string;
  /** 灰字补充 */
  sub: string;
  to: string;
  due: string | null;
  overdue: boolean;
  /** 打开过但没处理完：字色变浅 */
  dim: boolean;
}
export interface InboxGroup {
  id: "drafts" | "decide" | "dates";
  title: string;
  rows: InboxRow[];
}

const stem = (f: string): string => f.replace(/\.(docx|xlsx|pdf|md|txt)$/i, "").replace(/（草稿）$/, "");
export function agoText(at: string | undefined, now = Date.now()): string {
  const m = Math.floor((now - Date.parse(at ?? "")) / 60_000);
  if (!Number.isFinite(m)) return "";
  return m < 1 ? "刚刚" : m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.floor(m / 60)} 小时前` : `${Math.floor(m / 1440)} 天前`;
}
export function leftText(due: string, today: string): string {
  const d = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  return d < 0 ? `已过 ${-d} 天` : d === 0 ? "今天到期" : `还有 ${d} 天`;
}

/** 一份稿子一行：新完成、AI 改了几处、同事改了几处、谁提了几条意见并在一起。 */
export function draftText(d: InboxDraft, now = Date.now()): string {
  // 什么时候的放最前：窗口窄时后面的会被截掉
  const parts: string[] = [];
  if (d.fresh) parts.push(d.saved_by_name ? `${d.saved_by_name}${agoText(d.created_at, now).replace(/^\d/, " $&")}保存了新版本` : `新完成 · ${agoText(d.created_at, now)}`);
  else parts.push(agoText(d.created_at, now));
  if (d.ai > 0) parts.push(`AI 改了 ${d.ai} 处待你看`);
  if (d.others > 0) parts.push(`${d.ai > 0 ? "另有" : "有"} ${d.others} 处修改待你看`);
  for (const r of d.requests) parts.push(`${r.by_name ?? "你"}提了 ${r.n} 条意见`);
  return parts.join(" · ");
}
function decideRow(x: InboxDecide, today: string, now: number): InboxRow {
  const base = { matter: x.matter_title, due: x.due, overdue: !!x.overdue, dim: false };
  if (x.kind === "sign") return { ...base, key: `s${x.artifact_version_id}`, text: `${stem(x.filename ?? "")}待签发`, sub: [x.from ? `${x.from}送来` : "", agoText(x.at, now)].filter(Boolean).join(" · "), to: `/signoff/${x.artifact_version_id}` };
  if (x.kind === "returned") return { ...base, key: `r${x.artifact_version_id}`, text: `${stem(x.filename ?? "")}被退回`, sub: `${x.from ? `${x.from}退回` : "退回"} · 去看意见`, to: docHref(x.artifact_version_id ?? "", x.filename) };
  if (x.kind === "library") return { ...base, key: `l${x.entry_id}`, text: `${x.from ?? "同事"}提交了一条${x.type === "method" ? "方法" : "要点"}，请你批准`, sub: [x.text ?? "", agoText(x.at, now)].filter(Boolean).join(" · "), to: `/library/${x.matter_id}` };
  if (x.kind === "isolation") return { ...base, key: `g${x.matter_id}`, text: `请把${x.text ?? "名单外的同事"}移出这个事项`, sub: `本所风控设了隔离 · ${agoText(x.at, now)}`, to: `/matter/${x.matter_id}/members` };
  if (x.kind === "issues") return { ...base, key: `i${x.matter_id}`, text: `${x.from ?? "同事"}请你定对方的主张怎么回应`, sub: [x.open ? `${x.open} 项没定` : "", x.text ?? ""].filter(Boolean).join(" · "), to: `/matter/${x.matter_id}/issues` };
  return x.need === "hearing_date"
    ? { ...base, key: `p${x.issue_id ?? `${x.matter_id}|${x.due}`}`, text: `${x.text}还没定，开庭日也没登记`, sub: "登记开庭日后会按它提醒", to: `/matter/${x.matter_id}/deadlines` }
    : { ...base, key: `p${x.issue_id ?? `${x.matter_id}|${x.due}`}`, text: `${x.text}提不提`, sub: x.due ? leftText(x.due, today) : "", to: `/matter/${x.matter_id}/issues${x.issue_id ? `/${x.issue_id}` : ""}` };
}
function dateRow(x: InboxDate, today: string): InboxRow {
  const base = { matter: x.matter_title, due: x.due, overdue: !!x.overdue, dim: x.kind === "deadline" && x.mine === false, to: `/matter/${x.matter_id}/deadlines` };
  if (x.kind === "check") return { ...base, key: `c${x.service_id}`, text: "请核对期限", sub: `${x.from ?? "同事"}请你做第二人核对`, to: `/matter/${x.matter_id}/deadlines/${x.service_id}` };
  if (x.kind === "mismatch") return { ...base, key: `m${x.service_id}`, text: `${x.text ?? "送达日"}两人填的不一致`, sub: x.diff ?? "", to: `/matter/${x.matter_id}/deadlines/${x.service_id}` };
  if (x.kind === "date") return { ...base, key: `h${x.key}`, text: `${x.text ?? "日期"}还没登记成期限`, sub: `任务里填的是 ${x.date ?? ""}，点开登记后会提醒` };
  if (x.kind === "todo") return { ...base, key: `t${x.todo_id}`, text: x.text ?? "", sub: x.due ? leftText(x.due, today) : "" };
  return { ...base, key: `d${x.deadline_id}`, text: `${x.text ?? ""}${/届满|到期|开庭|日$/.test(x.text ?? "") ? "" : "届满"}`, sub: [x.due ? leftText(x.due, today) : "日期还没定", x.confirm_state === "ok" ? "已由两人确认" : x.confirm_state === "pending" ? "等第二人核对" : x.confirm_state === "mismatch" ? "两人填的不一致" : ""].filter(Boolean).join(" · ") };
}

/** 同一事项、同一最后时点的几项程序性事项并成一行，不把“待我决定”占满。 */
function mergeProcedural(list: readonly InboxDecide[]): InboxDecide[] {
  const out: InboxDecide[] = [];
  const at = new Map<string, { i: number; names: string[] }>();
  for (const x of list) {
    const k = `${x.matter_id}|${x.need}|${x.due}`;
    const g = x.kind === "procedural" ? at.get(k) : undefined;
    if (g) {
      g.names.push(x.text ?? "");
      const { issue_id: _one, ...rest } = out[g.i]!;
      out[g.i] = { ...rest, text: g.names.length > 2 ? `${g.names.slice(0, 2).join("、")}等 ${g.names.length} 项` : g.names.join("、") };
      continue;
    }
    if (x.kind === "procedural") at.set(k, { i: out.length, names: [x.text ?? ""] });
    out.push(x);
  }
  return out;
}

export function inboxGroups(v: HomeInbox, o: { todayOnly?: boolean } = {}, now = Date.now()): InboxGroup[] {
  const keep = (due: string | null): boolean => !o.todayOnly || (due !== null && due <= v.today);
  return [
    { id: "drafts" as const, title: "待我看的稿子", rows: o.todayOnly ? [] : v.drafts.map((d) => ({ key: d.artifact_version_id, matter: d.matter_title, text: `${stem(d.filename)} 第 ${d.version} 版`, sub: draftText(d, now), to: `/doc/${d.artifact_version_id}`, due: null, overdue: false, dim: d.opened && !d.fresh })) },
    { id: "decide" as const, title: "待我决定", rows: mergeProcedural(v.decide.filter((x) => keep(x.due))).map((x) => decideRow(x, v.today, now)) },
    { id: "dates" as const, title: "期限与待办", rows: v.dates.filter((x) => keep(x.due)).map((x) => dateRow(x, v.today)) },
  ].filter((g) => g.rows.length > 0);
}
export const inboxCount = (v: HomeInbox): number => inboxGroups(v).reduce((n, g) => n + g.rows.length, 0);

/** “从这里开始”的四个方法：最近用过的在前，不够按业务线补。 */
export const STARTERS: Readonly<Record<"litigation" | "transactional" | "inhouse", readonly string[]>> = Object.freeze({
  litigation: ["defense", "casefile", "issues", "cross-exam"],
  transactional: ["contract-review", "contract-draft", "dd-list", "legal-opinion"],
  inhouse: ["contract-review-inhouse", "compliance-qa", "privacy", "case-report"],
});

export function starterCards<T extends { id: string; line: "litigation" | "transactional" | "inhouse"; skill?: string; scenario: string }>(recent: readonly { scenario: string; skill?: string | null }[], all: readonly T[], line: "litigation" | "transactional" | "inhouse" | null): T[] {
  const out: T[] = [];
  const add = (c: T | undefined): void => {
    if (c && out.length < 4 && !out.some((x) => x.id === c.id || (x.skill !== undefined && x.skill === c.skill))) out.push(c);
  };
  for (const r of recent) add(all.find((c) => (r.skill ? c.skill === r.skill && (!line || c.line === line) : c.scenario !== "a1.agent_task" && c.scenario === r.scenario)) ?? all.find((c) => !!r.skill && c.skill === r.skill));
  for (const id of STARTERS[line ?? "litigation"]) add(all.find((c) => c.id === id));
  return out;
}

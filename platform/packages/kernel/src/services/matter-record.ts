/**
 * 事项记录摘要（V55 §5.1、§4.2）：争点与决定、本案指示、采用的依据——由 work_records 折叠出当前值，
 * 给起草任务、修改任务、签发检查共用一份，不各自再拼一遍。
 */
import { bansBlock, readBans } from "./lawyer-ban-check.ts";
import type { KernelDb } from "../db.ts";
import type { FlowDeps } from "./review-flow.ts";
import { listRecords, latestBySubject, type IssueType } from "./work-records.ts";

export interface IssueView {
  issue_id: string;
  type: IssueType;
  /** 该类里的第几项（从 1 起，律师可以调顺序） */
  order: number;
  text: string;
  proc_key: string | null;
  quote: string | null;
  document_version_id: string | null;
  last_point: string | null;
  /** 列出它的理由（AI 给的一句话） */
  reason: string | null;
  /** AI 列的（律师还没改过）；AI 对“否认”“不知情”的建议，其余一律不给 */
  ai: boolean;
  advice: "deny" | "unknown" | null;
  evidence: { document_version_id: string | null; quote: string | null; note: string | null }[];
  /** 程序：litigation / arbitration */
  track: string | null;
  /** 线下带回来的决定：谁决定的 */
  told_by: string | null;
  author: string;
  at: string;
  choice: string;
  scope: string | null;
  decision_reason: string | null;
  decided_by: string | null;
  decided_at: string | null;
}

export function listIssues(deps: FlowDeps, matterId: string): IssueView[] {
  const recs = listRecords(deps, matterId, ["issue.set", "issue.decide", "issue.remove"]);
  const m = new Map<string, IssueView>();
  const first = new Map<string, string>();
  for (const r of recs) {
    const cur = m.get(r.subject_id);
    if (r.kind === "issue.set") {
      const b = r.body;
      if (!first.has(r.subject_id)) first.set(r.subject_id, r.at);
      m.set(r.subject_id, { issue_id: r.subject_id, type: b.type, order: b.order, text: b.text, proc_key: b.proc_key ?? null, quote: b.quote ?? null, document_version_id: b.document_version_id ?? null, last_point: b.last_point ?? null, reason: b.reason ?? null, ai: b.ai === true, advice: b.advice ?? null, evidence: (b.evidence ?? []).map((e: any) => ({ document_version_id: e.document_version_id ?? null, quote: e.quote ?? null, note: e.note ?? null })), track: b.track ?? null, told_by: cur?.told_by ?? null, author: cur?.author ?? r.author, at: cur?.at ?? r.at, choice: cur?.choice ?? "undecided", scope: cur?.scope ?? null, decision_reason: cur?.decision_reason ?? null, decided_by: cur?.decided_by ?? null, decided_at: cur?.decided_at ?? null });
    } else if (r.kind === "issue.remove") m.delete(r.subject_id);
    else if (cur) Object.assign(cur, { choice: r.body.choice, scope: r.body.scope ?? null, decision_reason: r.body.reason ?? null, told_by: r.body.told_by ?? null, decided_by: r.author, decided_at: r.at });
  }
  const at = (i: IssueView): string => `${first.get(i.issue_id)}|${i.issue_id}`;
  const out = [...m.values()].sort((a, b) => a.type.localeCompare(b.type) || a.order - b.order || (at(a) < at(b) ? -1 : 1));
  // 两台电脑没同步上时各加了一项，会撞号：先加的留着原号，后加的往后排——一个项号只能指一项，否则未定的会被另一项的决定盖过去
  for (const type of ["opponent", "ours", "court"] as const) {
    const of = out.filter((i) => i.type === type);
    const used = new Set<number>();
    let last = of.reduce((n, i) => Math.max(n, i.order), 0);
    for (const i of of) {
      if (used.has(i.order)) i.order = ++last;
      used.add(i.order);
    }
  }
  return out.sort((a, b) => a.type.localeCompare(b.type) || a.order - b.order);
}

export const CHOICE_LABEL: Readonly<Record<string, string>> = { lead: "主张", backup: "备位主张", drop: "不主张", admit: "承认", deny: "否认", partial: "部分承认", unknown: "不知道，待核实", raise: "提出", waive: "不提出", later: "稍后决定", undecided: "未定" };

export const activeInstructions = (deps: FlowDeps, matterId: string): { id: string; text: string; author: string; at: string }[] =>
  [...latestBySubject(listRecords(deps, matterId, ["instruction.set"])).values()].filter((r) => r.body.active).map((r) => ({ id: r.subject_id, text: r.body.text, author: r.author, at: r.at }));

export const activeAuthorities = (deps: FlowDeps, matterId: string): { id: string; name: string; quote: string | null; source: string | null; author: string; at: string }[] =>
  [...latestBySubject(listRecords(deps, matterId, ["authority.set"])).values()].filter((r) => r.body.active).map((r) => ({ id: r.subject_id, name: r.body.name, quote: r.body.quote ?? null, source: r.body.source ?? null, author: r.author, at: r.at }));

const row = (db: KernelDb, mid: string) =>
  db.get<{ client_name: string | null; counterparty: string | null; stance: string; jurisdiction: string; key_dates: string | null; stage: string | null; event_date: string | null; region: string | null }>(`SELECT client_name, counterparty, stance, jurisdiction, key_dates, stage, event_date, region FROM matters WHERE matter_id = ?`, [mid]);

/** 一项争点在给模型的文字里怎么写：没定的写“未定”，模型不得替律师决定。 */
export function issueLine(i: IssueView): string {
  const d = `${CHOICE_LABEL[i.choice] ?? i.choice}${i.scope ? `（范围：${i.scope}）` : ""}${i.decision_reason ? `，${i.type === "opponent" ? "律师写明" : "理由"}：${i.decision_reason}` : ""}`;
  return `${i.order}. ${i.text} —— 律师的决定：${d}`;
}

/** 法庭归纳的焦点，连同律师归到它下面的争点（06 §4.2b）：文书按焦点组织时照这个归。 */
function focusLines(deps: FlowDeps, matterId: string, issues: readonly IssueView[]): string[] {
  const at = issueFocus(deps, matterId);
  return issues
    .filter((i) => i.type === "court")
    .map((c) => {
      const under = (t: IssueType): number[] => issues.filter((i) => i.type === t && at.get(i.issue_id)?.includes(c.issue_id)).map((i) => i.order);
      const parts = [["我方主张", under("ours")], ["对方主张", under("opponent")]].filter(([, n]) => (n as number[]).length > 0).map(([l, n]) => `${l}第 ${(n as number[]).join("、")} 项`);
      return `${c.order}. ${c.text}${parts.length > 0 ? `（律师归到这个焦点的：${parts.join("；")}）` : ""}`;
    });
}

/** 给模型的事项背景（原文形态；出站前由调用方换代号）。没有任何内容的小节不写。 */
export function matterBrief(deps: FlowDeps, matterId: string): string {
  const m = row(deps.db, matterId);
  if (!m) return "";
  const issues = listIssues(deps, matterId);
  const of = (t: IssueType): string[] => issues.filter((i) => i.type === t).map(issueLine);
  const sec = (title: string, lines: readonly string[]): string[] => (lines.length > 0 ? [`${title}：`, ...lines] : []);
  return [
    ...(m.client_name ? [`我方当事人：${m.client_name}`] : []),
    ...(m.counterparty ? [`对方当事人：${m.counterparty}`] : []),
    ...((b) => (b ? [b] : []))(bansBlock(readBans(deps.db, matterId))),
    `我方立场：${m.stance}；法域：${m.jurisdiction}${m.stage ? `；程序阶段：${m.stage}` : ""}${m.region ? `；管辖地：${m.region}` : ""}`,
    ...sec("我方主张", of("ours")),
    ...sec("对方主张与回应方式", of("opponent")),
    ...sec("程序性事项", of("procedural")),
    ...sec("法庭归纳的争议焦点", focusLines(deps, matterId, issues)),
    ...sec("律师对本案的指示", activeInstructions(deps, matterId).map((x, i) => `${i + 1}. ${x.text}`)),
    ...sec("律师已采用的依据", activeAuthorities(deps, matterId).map((x, i) => `${i + 1}. ${x.name}${x.quote ? `：${x.quote.slice(0, 300)}` : ""}`)),
  ].join("\n");
}

/**
 * 任务首条消息里的事项记录摘要（V55 §4.2）：诉讼文书链路的方法才带。只有争点与依据——立场、地域在事项口径里，本案指示随学习快照给。
 * 没定的写“未定”：起草照旧按占位处理。没有内容时返回空串。
 */
export function recordBlock(deps: FlowDeps, matterId: string): string {
  const issues = listIssues(deps, matterId);
  const of = (t: IssueType): string[] => issues.filter((i) => i.type === t).map(issueLine);
  const sec = (title: string, lines: readonly string[]): string[] => (lines.length > 0 ? [`${title}：`, ...lines] : []);
  const proc = issues.filter((i) => i.type === "procedural" && i.choice !== "undecided").map(issueLine);
  const body = [
    ...sec("我方主张", of("ours")),
    ...sec("对方主张与回应方式", of("opponent")),
    ...sec("程序性事项（已定的）", proc),
    ...sec("法庭归纳的争议焦点", focusLines(deps, matterId, issues)),
    ...sec("此前已采用的依据（用之前仍要核验现行效力）", activeAuthorities(deps, matterId).slice(0, 40).map((x, i) => `${i + 1}. ${x.name}`)),
  ];
  const bans = bansBlock(readBans(deps.db, matterId));
  return body.length > 0 ? `${bans ? `${bans}\n` : ""}【事项记录（此前任务与律师在争点页定下的；与材料不一致时以律师的决定为准。“理由”是律师的说明，不是证据记载：写进文书时不括注证据编号或笔录，需要证据支持的到材料里另找）】\n${body.join("\n")}\n` : "";
}

/** 每一项我方、对方争点归到哪几个法庭焦点；焦点被删掉的不再算。 */
export function issueFocus(d: FlowDeps, matterId: string): Map<string, string[]> {
  const issues = listIssues(d, matterId);
  const court = new Set(issues.filter((i) => i.type === "court").map((i) => i.issue_id));
  const mine = new Set(issues.filter((i) => i.type === "ours" || i.type === "opponent").map((i) => i.issue_id));
  const out = new Map<string, string[]>();
  for (const [k, r] of latestBySubject(listRecords(d, matterId, ["issue.focus"]))) {
    const at = (r.body.focus as string[]).filter((x) => court.has(x));
    if (mine.has(k) && at.length > 0) out.set(k, at);
  }
  return out;
}

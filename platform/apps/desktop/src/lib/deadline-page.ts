/**
 * 期限与分工（V55 04 §3.6，06 §3）的纯函数：期限行的状态说法、第二人核对、跨事项总表与提醒合成一份日程。
 */
import type { BoardView, ConfirmState, DeadlineRow, InboxItem, ServedFacts, ServiceRow } from "../api-casework.ts";
import { daysUntil } from "./reminders.ts";

export interface DueWords {
  text: string;
  tone: "red" | "orange" | "plain" | "past";
}
export function dueWords(due: string | null, status: "open" | "done" = "open", now = Date.now()): DueWords {
  if (!due) return { text: "要人工确定", tone: "orange" };
  if (status === "done") return { text: "已办", tone: "plain" };
  const n = daysUntil(due, now);
  if (n < 0) return { text: `已过 ${-n} 天`, tone: "past" };
  if (n === 0) return { text: "今天", tone: "red" };
  return { text: `还有 ${n} 天`, tone: n <= 3 ? "red" : n <= 7 ? "orange" : "plain" };
}

const TYPE_WORD = { litigation: "诉讼", arbitration: "商事仲裁", labor: "劳动仲裁" } as const;
/** 期限页开头一句：哪些期限要第二人核对。 */
export function checkLead(b: Pick<BoardView, "second_person" | "relaxed">): string {
  if (!b.second_person) return "这个事项只有一位能改动的成员，没有第二人核对。";
  if (b.relaxed.length === 0) return "上诉期、答辩期这类期限要由第二人独立核对一次送达日和文书类型。";
  return `本所允许${b.relaxed.map((t) => TYPE_WORD[t]).join("、")}的普通期限由一个人确认；上诉期、不服劳动仲裁裁决的起诉期和申请撤销仲裁裁决的期限仍要第二人独立核对。`;
}
/** 第二人确认一栏。 */
export function confirmCell(d: Pick<DeadlineRow, "confirm_state" | "confirmed_by">, texts: Readonly<Record<ConfirmState, string>>, names: Readonly<Record<string, string>>, me: string): { text: string; tone: "ok" | "warn" | "bad" | "none" } {
  if (d.confirm_state === "n/a") return { text: "", tone: "none" };
  if (d.confirm_state === "ok") return { text: d.confirmed_by ? `${d.confirmed_by === me ? "你" : (names[d.confirmed_by] ?? "同事")}已核对` : texts.ok, tone: "ok" };
  return { text: texts[d.confirm_state], tone: d.confirm_state === "mismatch" ? "bad" : "warn" };
}

/** 登记送达时“请谁核对”的候选：本事项能写的成员，不含自己。 */
export const checkerOptions = (b: Pick<BoardView, "writers" | "names" | "me">): { value: string; label: string }[] => b.writers.filter((w) => w !== b.me).map((w) => ({ value: w, label: b.names[w] ?? "同事" }));

/** 填齐了才能算、才能存。 */
export function servedReady(f: Pick<ServedFacts, "doc_type" | "served_on">, today: string): string | null {
  if (!f.doc_type) return "请选文书类型";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.served_on)) return "请填送达日";
  if (f.served_on > today) return "送达日不能晚于今天";
  return null;
}
export const PUBLIC_NOTICE = "公告送达";
export const PUBLIC_NOTICE_TEXT = "公告送达的期限不在计算范围内：请按公告载明的日期登记为“文书载明的期限”。";

/** 送达登记一行：日期 · 给谁 · 方式。 */
export const serviceLine = (s: ServiceRow): string => [s.served_on, s.served_to && `送达${s.served_to}`, s.served_how, s.case_no].filter(Boolean).join(" · ");

/** 两人填的不一样时给登记人、核对人各一句。 */
export function mismatchText(s: ServiceRow, names: Readonly<Record<string, string>>, me: string): string {
  const diff = s.check.diff.join("、") || "内容";
  const other = names[s.author === me ? (s.check.by ?? "") : s.author] ?? "同事";
  return s.author === me ? `${other}独立核对的结果和你登记的不一样：${diff}。请对着送达凭证再看一遍，登记错了就更正；没错也请重新保存一次，再请他核对。` : `你核对的结果和${other}登记的不一样：${diff}。已经提醒他；他更正或重新保存后，会再请你核对。`;
}

// ── 跨事项：期限总表与提醒合成一份日程 ──
export interface AgendaDeadline {
  deadline_id: string;
  matter_id: string;
  matter_title: string;
  name: string;
  due: string;
  confirm_state: ConfirmState;
  mine: boolean;
}
/**
 * 同一项期限只列一行：登记的期限为主，它自动设的提醒并到这一行里；只有提醒、没有登记成期限的照旧单独一行。
 * 没有日期的期限（要人工确定的）单列，不混进按日期排的日程。
 */
export function mergeAgenda<E extends { key: string; due_date: string; reminder: { deadline_id?: string | null; due_date: string } | null }>(entries: readonly E[], inbox: readonly InboxItem[]): { rows: (E | (Omit<E, "reminder"> & { reminder: null; deadline?: AgendaDeadline }))[]; undated: InboxItem[] } {
  const ds = inbox.filter((i) => i.kind === "deadline" && i.deadline_id);
  const byId = new Map(ds.filter((i) => i.due).map((i) => [i.deadline_id!, i]));
  const used = new Set<string>();
  const toDeadline = (i: InboxItem): AgendaDeadline => ({ deadline_id: i.deadline_id!, matter_id: i.matter_id, matter_title: i.matter_title, name: i.text ?? "期限", due: i.due!, confirm_state: i.confirm_state ?? "n/a", mine: i.mine === true });
  const rows = entries.map((e) => {
    const hit = e.reminder?.deadline_id ? byId.get(e.reminder.deadline_id) : undefined;
    if (!hit) return e;
    used.add(hit.deadline_id!);
    return { ...e, due_date: hit.due!, deadline: toDeadline(hit) };
  });
  const extra = [...byId.values()].filter((i) => !used.has(i.deadline_id!)).map((i) => ({ key: `dl:${i.deadline_id}`, due_date: i.due!, reminder: null, received: null, fresh: [], deadline: toDeadline(i) }) as unknown as E);
  return { rows: [...rows, ...extra], undated: ds.filter((i) => !i.due) };
}

const dayText = (d: string): string => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日`;
/** 页首“要你处理的”：核对、两人不一致、程序性事项到点未定；待办另列。 */
export function attention(inbox: readonly InboxItem[]): InboxItem[] {
  const rank: Record<string, number> = { mismatch: 0, check: 1, procedural: 2, date: 3, issues: 4 };
  // 同一事项里到点未定的程序性事项并成一行：争点页上一次定完，不在总表里逐项重复
  const first = new Map<string, InboxItem>();
  const rows: InboxItem[] = [];
  for (const i of inbox) {
    if (!(i.kind in rank)) continue;
    const key = `${i.matter_id}|${i.need ?? ""}`;
    const at = i.kind === "procedural" ? first.get(key) : undefined;
    if (!at) {
      const row = { ...i };
      if (i.kind === "procedural") first.set(key, row);
      rows.push(row);
      continue;
    }
    at.open = (at.open ?? 1) + 1;
    if (at.open <= 3) at.text = `${at.text ?? ""}、${i.text ?? ""}`;
    if (i.due && (!at.due || i.due < at.due)) at.due = i.due;
    delete at.issue_id;
  }
  return rows.sort((a, b) => rank[a.kind]! - rank[b.kind]! || (a.due ?? "9999").localeCompare(b.due ?? "9999"));
}
export function attentionText(i: InboxItem): { text: string; go: string; path: string } {
  const m = `/matter/${encodeURIComponent(i.matter_id)}`;
  if (i.kind === "check") return { text: `${i.from ?? "同事"}请你独立核对一次送达`, go: "去核对", path: `${m}/deadlines/${encodeURIComponent(i.service_id ?? "")}` };
  if (i.kind === "mismatch") return { text: `送达登记两人填的不一样${i.diff?.length ? `：${i.diff.join("、")}` : ""}`, go: "去处理", path: `${m}/deadlines` };
  if (i.kind === "date") return { text: `任务里填过“${i.text ?? "日期"}”${i.date ? dayText(i.date) : ""}，还没登记成期限`, go: "去登记", path: `${m}/deadlines` };
  if (i.kind === "procedural") {
    const n = i.open ?? 1;
    const what = n > 1 ? `${i.text}${n > 3 ? "等" : ""} ${n} 项程序性事项` : (i.text ?? "程序性事项");
    return i.need === "hearing_date" ? { text: `${what}还待定，开庭日没有登记`, go: "登记开庭日", path: `${m}/deadlines` } : { text: `${what}还待定${i.due ? `，${n > 1 ? "最早 " : ""}${dayText(i.due)}截止` : ""}`, go: "去定", path: `${m}/issues${i.issue_id ? `/${encodeURIComponent(i.issue_id)}` : ""}` };
  }
  return { text: `${i.from ?? "同事"}请你定争点${i.open ? `，还有 ${i.open} 项没定` : ""}${i.text ? `：${i.text}` : ""}`, go: "去定", path: `${m}/issues` };
}

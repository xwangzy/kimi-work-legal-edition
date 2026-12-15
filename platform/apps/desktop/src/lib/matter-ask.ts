/** 事项里的输入框、抽屉、记录怎么写（V55 恢复第 3 项）。纯函数。 */
import type { AskContext, Thread, Turn, ViewingRef } from "../api-matter-ask.ts";

/** 当前页签与地址里的那一项 → 正在看什么。材料页看的是打开预览的那一份；成果、记录等没有单一对象，不带。 */
export function viewingFor(tab: string, sub: string | null | undefined, previewDoc: string | null): ViewingRef | null {
  if (previewDoc) return { kind: "document", id: previewDoc };
  if (tab === "issues") return sub ? { kind: "issue", id: sub } : { kind: "issues" };
  if (tab === "deadlines") return sub ? { kind: "service", id: sub } : { kind: "deadlines" };
  return null;
}
export const viewingKey = (v: ViewingRef | null): string => (v ? `${v.kind}:${v.id ?? ""}` : "");

export const LIVE = new Set(["queued", "running", "recovering", "waiting_input", "waiting_approval", "budget_paused"]);
export const needsYou = (status: string): boolean => status === "waiting_input" || status === "waiting_approval" || status === "budget_paused";

/** 输入框里的提示：说给谁听、接着哪件事。 */
export function askPlaceholder(c: AskContext | null, fresh: boolean): string {
  if (c?.follow && !fresh) return "接着说…";
  return "在这个事项里，想让 AI 做什么？";
}

/** 接着说的一行确认。 */
export const followLead = (title: string, docs: number): string => `接着〈${title}〉往下做，${docs > 0 ? `材料同上次的 ${docs} 份` : "材料用本事项全部"}。`;
export const plainLead = (docs: number): string => `照你写的做，${docs > 0 ? `材料用本事项的 ${docs} 份` : "这个事项还没有材料"}。`;

/** 记录里一轮的状态：做完了不写，只写要律师知道的。 */
export function turnState(t: Pick<Turn, "status">, labels: Readonly<Record<string, string>>): { text: string; tone: "you" | "live" | "bad" } | null {
  if (t.status === "succeeded" || t.status === "done") return null;
  if (needsYou(t.status)) return { text: labels[t.status] ?? "等你处理", tone: "you" };
  if (LIVE.has(t.status)) return { text: labels[t.status] ?? "进行中", tone: "live" };
  return { text: labels[t.status] ?? t.status, tone: "bad" };
}

/** 一轮点回哪里：任务进执行页；按意见修改进那份文书。 */
export const turnHref = (t: Pick<Turn, "kind" | "id" | "files" | "artifact_version_id">, matterId: string): string => (t.kind === "run" ? `/run/${t.id}/${matterId}` : `/doc/${t.files[0]?.artifact_version_id ?? t.artifact_version_id ?? ""}`);

/** 文书能在成果页打开的进成果页，其余在执行页看。 */
export const fileHref = (f: { artifact_version_id: string; filename: string }, t: Pick<Turn, "kind" | "id">, matterId: string): string => (/\.docx$/i.test(f.filename) ? `/doc/${f.artifact_version_id}` : `/run/${t.id}/${matterId}`);

/** 按天分组：今天、昨天、其余写月日。 */
export function dayLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  const start = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86_400_000);
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1} 月 ${d.getDate()} 日` : `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}
export function byDay(threads: readonly Thread[], now: Date): { day: string; threads: Thread[] }[] {
  const out: { day: string; threads: Thread[] }[] = [];
  for (const t of threads) {
    const day = dayLabel(t.last_at, now);
    const g = out[out.length - 1];
    if (g?.day === day) g.threads.push(t);
    else out.push({ day, threads: [t] });
  }
  return out;
}

import type { DraftPartsView } from "../api-casework.ts";

/** 还原代号要看的全部文字。 */
export const partsText = (d: readonly DraftPartsView[]): string[] => d.flatMap((x) => [x.title, ...x.sections.flatMap((s) => [s.heading, ...s.paragraphs, ...(s.table ? [...s.table.columns, ...s.table.rows.flat()] : [])])]);

/** 标题行：写着的时候说“可以先看”，停了说清只写到哪。 */
export function partsHead(d: DraftPartsView, live: boolean): string {
  const n = d.sections.length;
  return live ? `《${d.title}》已写好 ${n} 节，可以先看` : `《${d.title}》没写完，写好了 ${n} 节`;
}

/** 只在助手交过文书时才去取（每秒一次的轮询里不白跑）。 */
export const mayHaveParts = (events: readonly { type: string; payload: Record<string, unknown> }[]): boolean =>
  events.some((e) => e.type === "agent.tool_started" && /docx[._]render_report/.test(String(e.payload.tool ?? "")));

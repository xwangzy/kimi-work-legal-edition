/** 用时一栏的文字（V55 M）。 */
import type { TaskTime, TimeSummary } from "../api.ts";

export const OUTCOME_TEXT: Readonly<Record<TaskTime["outcome"], string>> = { external: "已导出对外版", signed: "已签发", abandoned: "7 天没有结果", open: "在做" };
export const fmtMinutes = (m: number): string => (m <= 0 ? "—" : m < 1 ? "不到 1 分钟" : m < 60 ? `${Math.round(m)} 分钟` : `${Math.floor(m / 60)} 小时${Math.round(m % 60) ? ` ${Math.round(m % 60)} 分` : ""}`);
/** 样本少于 3 份的中位数没有意义，不显示。 */
export const MIN_SAMPLE = 3;
export function summaryLines(s: TimeSummary): { label: string; value: string }[] {
  if (s.finished < MIN_SAMPLE) return [];
  const out: { label: string; value: string }[] = [{ label: "做完的诉讼文书", value: `${s.finished} 份` }];
  if (s.minutes_median !== null) out.push({ label: "每份用时（中位数）", value: fmtMinutes(s.minutes_median) });
  if (s.issues_median !== null) out.push({ label: "其中定争点", value: fmtMinutes(s.issues_median) });
  if (s.signoff_median !== null) out.push({ label: "其中签发核对", value: fmtMinutes(s.signoff_median) });
  return out;
}
/** 产品外时间的快捷值。 */
export const OUTSIDE_CHOICES = [0, 15, 30, 45, 60, 90] as const;

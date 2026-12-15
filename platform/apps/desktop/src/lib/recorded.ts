import type { RecordedView } from "../api-casework.ts";

/** “本次记下了这些”的一行：只写有的几样；都没有时不显示。 */
export function recordedHead(r: RecordedView): string {
  const parts = [
    r.instructions.length > 0 ? `你的要求 ${r.instructions.length} 条` : "",
    r.authorities.length > 0 ? `采用的依据 ${r.authorities.length} 条` : "",
    r.reasons.length > 0 ? `回应理由 ${r.reasons.length} 条` : "",
    r.facts > 0 ? `事实 ${r.facts} 条` : "",
  ].filter(Boolean);
  return parts.length > 0 ? `本次记下了：${parts.join("、")}` : "";
}

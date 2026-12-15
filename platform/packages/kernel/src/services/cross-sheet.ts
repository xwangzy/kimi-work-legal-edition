/**
 * 质证意见表（V55 04 §3.4“质证意见的交付前检查按证据逐份核对”、06 §4.2b）：把证据页上逐份写的真实性、合法性、关联性、证明目的四项意见排成一份 Word。
 * 内部稿：给律师核对、带去开庭；只排已有的内容，不经模型。没写的写“待定”，AI 填而律师没改过的证明目的注明。
 */
import type { DocBlock } from "@zr-legal/docx-engine";
import { CROSS_ITEMS, CROSS_LABEL, NEEDS_CROSS, type EvidenceRow } from "./analysis.ts";

const CHOICE = { accept: "认可", dispute: "不认可", unset: "【待定】" } as const;
export const crossRows = (rows: readonly EvidenceRow[]): EvidenceRow[] => rows.filter((e) => e.listed && NEEDS_CROSS.has(e.party));
const name = (f: string): string => f.replace(/\.[A-Za-z0-9]{1,5}$/, "");

export function crossSheet(matterTitle: string, rows: readonly EvidenceRow[]): DocBlock[] {
  const cell = (text: string, bold = false) => [{ text, ...(bold ? { bold: true } : {}) }];
  const gaps = rows.filter((e) => CROSS_ITEMS.some((k) => e.cross[k].choice === "unset"));
  const ai = rows.some((e) => e.ai && e.purpose);
  const opinion = (e: EvidenceRow, k: (typeof CROSS_ITEMS)[number]): string => `${CHOICE[e.cross[k].choice]}${e.cross[k].note ? `：${e.cross[k].note}` : ""}`;
  return [
    { kind: "title", text: "质证意见表" },
    { kind: "p", runs: [{ text: `事项：${matterTitle}。内部资料，不对外提供。共 ${rows.length} 份证据${gaps.length > 0 ? `，其中 ${gaps.length} 份还有没写的意见，表中标“【待定】”` : "，四项意见都已写全"}。` }] },
    ...(ai ? [{ kind: "p", runs: [{ text: "注“AI 列的”的证明目的是 AI 读材料时填的，律师还没有改过，请对照对方的证据目录核对。" }] } satisfies DocBlock] : []),
    {
      kind: "table",
      rows: [["序号", "证据", "对方要证明什么", ...CROSS_ITEMS.map((k) => CROSS_LABEL[k])].map((h) => cell(h, true)), ...rows.map((e, i) => [String(i + 1), name(e.filename), e.purpose ? `${e.purpose}${e.ai ? "（AI 列的）" : ""}` : "—", ...CROSS_ITEMS.map((k) => opinion(e, k))].map((t) => cell(t)))],
    },
  ];
}

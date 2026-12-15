/**
 * 事项页的页签（V55 06 §2）：材料、分析台、成果、期限与分工、记录；看板等收进“更多”。地址里可以带页签与其中一项：
 * #/matter/<事项>/issues/<那一项>、#/matter/<事项>/deadlines/<那一次送达>。
 * 分析台一个页签下有事实、争点、证据与质证、要件与证明、风险五页，各有自己的地址（facts、issues、evidence、elements、risk）。
 */
export type MatterTab = "materials" | "facts" | "issues" | "evidence" | "elements" | "risk" | "deliverables" | "deadlines" | "runs" | "board" | "batch" | "parties" | "egress" | "lifecycle" | "members";
const TABS: ReadonlySet<string> = new Set<MatterTab>(["materials", "facts", "issues", "evidence", "elements", "risk", "deliverables", "deadlines", "runs", "board", "batch", "parties", "egress", "lifecycle", "members"]);
export const matterTabOf = (t: string | null | undefined): MatterTab | null => (t && TABS.has(t) ? (t as MatterTab) : null);
export const matterTabPath = (matterId: string, tab: MatterTab, sub?: string | null): string => `/matter/${encodeURIComponent(matterId)}/${tab}${sub ? `/${encodeURIComponent(sub)}` : ""}`;

/**
 * 默认页签（复核 B13-U04；V55 看板移进“更多”）：每个事项首次打开停在“材料”，只定一次；律师点过标签、或已经定过，就不再自动切换。
 */
export function decideMatterTab(decidedFor: string | null, matterId: string | null, _docCount: number, touched: boolean): { tab: "materials" | null; decidedFor: string | null } {
  if (!matterId || decidedFor === matterId) return { tab: null, decidedFor };
  return { tab: touched ? null : "materials", decidedFor: matterId };
}

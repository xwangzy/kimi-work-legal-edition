/** 一句话入口的一行确认（V55 06 §4.1）：要写什么、先停在哪、预计多久、还差哪几项。纯函数。 */
import type { ScenarioCard, ScenarioField } from "./scenarios.ts";

/** 动笔前先请律师定的方法（方法前言 requires_outline）；诉讼文书不论快慢都要经过这一步。用例核对与方法目录一致。 */
export const CONFIRM_FIRST: Readonly<Record<string, string>> = Object.freeze({
  "defense-draft": "先列出对方的主张和可以打的点，请你定了再写",
  "labor-arbitration-draft": "先列出双方的争点，请你定了再写",
  "pleading-draft": "先列出论点和依据，请你定了再写",
  "agency-statement": "先按争议焦点列出论点，请你定了再写",
  "appeal-draft": "先列出上诉的理由，请你定了再写",
  "arbitration-application": "先列出仲裁请求和论点，请你定了再写",
  "enforcement-application": "先列出申请事项，请你定了再写",
  "preservation-application": "先列出保全的请求与范围，请你定了再写",
  "legal-research-memo": "先列出要查的问题，请你定了再写",
});

export interface Expect {
  low: number;
  high: number;
  from: "own" | "general";
  /** 这类任务一次约占本期额度（超过 2% 才有） */
  quota_pct?: number;
  quota_term?: "本月" | "本周";
}

export const expectText = (e: Expect | null): string => (!e ? "" : `预计 ${e.low}～${e.high} 分钟`);
/** 超过本期额度 2% 才说（06 §4.1） */
export const quotaText = (e: Expect | null): string => (e?.quota_pct ? `约占${e.quota_term ?? "本月"}额度 ${e.quota_pct}%` : "");
export const expectTip = (e: Expect | null): string => (!e ? "" : e.from === "own" ? "按你最近几次同类任务算的，不含等你回答的时间" : "这类任务一般要这么久，不含等你回答的时间");

/** 一行话的主句。 */
export function quickLead(card: Pick<ScenarioCard, "title" | "skill">): string {
  const first = card.skill ? CONFIRM_FIRST[card.skill] : undefined;
  return first ? `${first}。` : "";
}

/** 还需要知道的：没填的必填项；“我方是哪一方”和替他带出来的日期也列着给人改。超过 3 项就不在这一行里问，改进全部选项。 */
export function quickAsks(card: Pick<ScenarioCard, "fields">, missing: readonly ScenarioField[], filled: string | null = null): { ask: ScenarioField[]; tooMany: boolean } {
  const shown = card.fields.filter((f) => f.key === "side" || f.key === filled);
  const ask = [...shown, ...missing.filter((f) => !shown.includes(f))];
  return { ask: ask.slice(0, 3), tooMany: ask.length > 3 || ask.some((f) => f.kind === "list" || f.kind === "long") };
}

/** “收到日期 / 文书送达日期”从已登记的送达里读：按卡片对应的文书类型，取最近一次。 */
const SERVED_FOR: Readonly<Record<string, readonly string[]>> = {
  "defense-draft": ["complaint", "arb_notice"],
  "labor-dispute": ["labor_application"],
  "labor-arbitration-draft": ["labor_application"],
  "appeal-draft": ["judgment", "ruling_appealable"],
  "ruling-digest": ["judgment", "ruling_appealable"],
};
export function servedDefault(skill: string | undefined, fields: readonly { key: string; kind: string }[], services: readonly { doc_type: string; served_on: string }[]): { key: string; value: string } | null {
  const f = fields.find((x) => x.kind === "date" && (x.key === "received_on" || x.key === "served_on"));
  const want = skill ? SERVED_FOR[skill] : undefined;
  if (!f || !want) return null;
  const hit = services.filter((s) => want.includes(s.doc_type) && /^\d{4}-\d{2}-\d{2}$/.test(s.served_on)).sort((a, b) => b.served_on.localeCompare(a.served_on))[0];
  return hit ? { key: f.key, value: hit.served_on } : null;
}

/** 多方当事人或有反诉：“我方是哪一方”要律师自己点，不替他选。 */
export function sideMustPick(partyCount: number, stance: string | null | undefined): boolean {
  return partyCount > 2 || /反诉|第三人|共同被告|共同原告/.test(stance ?? "");
}

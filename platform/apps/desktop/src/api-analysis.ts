/**
 * 分析台的接口（V55 06 §6，04 §3.4）：案件类型与后台读材料、证据与质证、要件与证明、事实的状态、下一步、风险评估。
 * 只做参数与返回形状；规则都在后台，界面照返回的画。
 */
import type { AiBlock } from "./lib/ai-block.ts";
import { invoke } from "./api.ts";
import type { IssueType } from "./api-casework.ts";

export type CrossKey = "authenticity" | "legality" | "relevance" | "purpose";
export type CrossChoice = "accept" | "dispute" | "unset";
export type Cross = Record<CrossKey, { choice: CrossChoice; note: string | null }>;
export type Party = "ours" | "theirs" | "court" | "unset";
export interface EvidenceRow {
  document_version_id: string;
  filename: string;
  party: Party;
  listed: boolean;
  purpose: string | null;
  original: "original" | "copy" | "unknown";
  nature: "first" | "derived" | "unknown";
  link: "direct" | "indirect" | "unknown";
  form: string | null;
  cross: Cross;
  ai: boolean;
  digest: { doc_type: string; gist: string; points: { text: string; quote: string | null; located: boolean; on: string | null }[]; unclear: string[]; partial: boolean; at: string } | null;
}
export type ElementState = "in_hand" | "contested" | "weak" | "none" | "exempt";
export type Burden = "us" | "them" | "unset";
export interface ElementRow {
  element_id: string;
  issue_id: string;
  order: number;
  text: string;
  burden: Burden;
  burden_note: string | null;
  basis: string | null;
  usual: string | null;
  evidence: string[];
  state: ElementState;
  gap: string | null;
  ai: boolean;
  from_list: boolean;
}
export type FactStance = "admitted" | "denied" | "silent" | "theirs" | "pending" | "exempt";
export interface FactAttr {
  stance: FactStance;
  why: string | null;
  ours: "accept" | "dispute" | null;
  client: boolean;
  issues: string[];
  ai: boolean;
}
export interface NextStep {
  key: string;
  text: string;
  issue_id: string | null;
  element_id: string | null;
  how: string | null;
}
export type RiskLevel = "favorable" | "uncertain" | "unfavorable";
export interface RiskRow {
  issue_id: string;
  level: RiskLevel;
  why: string;
  factors: string[];
  confirmed: boolean;
  client_text: string | null;
  by: string;
  by_name: string | null;
  at: string;
  ai: boolean;
}
export interface DeskIssue {
  issue_id: string;
  type: IssueType;
  order: number;
  text: string;
  choice: string;
}
export interface AnalysisView {
  case: {
    case_type: string | null;
    case_type_label: string | null;
    guess: string | null;
    read_ahead: boolean;
    read_ahead_by: "matter" | "default";
    has_pack: boolean;
    pack_reviewed_by: string | null;
    sensitive: boolean;
    firm_default: boolean;
  };
  case_types: Record<string, string>;
  evidence: EvidenceRow[];
  unread: string[];
  no_text: string[];
  reading: string[];
  failed: Record<string, string>;
  arranging: boolean;
  issues: DeskIssue[];
  focus: Record<string, string[]>;
  focus_guess: Record<string, string>;
  elements: ElementRow[];
  element_labels: Record<ElementState, string>;
  facts: Record<string, FactAttr>;
  fact_labels: Record<FactStance, string>;
  steps: NextStep[];
  cross_gaps: { filename: string; missing: string[] }[];
  risks: RiskRow[];
  risk_labels: Record<RiskLevel, string>;
  ai_block: AiBlock | null;
}
type V = Promise<AnalysisView>;
const at = <T>(m: string) => (matterId: string, p: Record<string, unknown> = {}): Promise<T> => invoke<T>(m, { matter_id: matterId, ...p });

export const analysis = {
  view: at<AnalysisView>("analysis.view"),
  setCase: (id: string, p: { case_type?: string | null; read_ahead?: boolean }): V => at<AnalysisView>("analysis.case")(id, p),
  read: (id: string, docs?: readonly string[]): V => at<AnalysisView>("analysis.read")(id, docs ? { document_version_ids: docs } : {}),
  stop: at<AnalysisView>("analysis.stop"),
  evidence: (id: string, p: Partial<Pick<EvidenceRow, "party" | "listed" | "purpose" | "original" | "nature" | "link" | "form" | "cross">> & { document_version_id: string }): V => at<AnalysisView>("analysis.evidence")(id, p),
  element: (id: string, p: Partial<Omit<ElementRow, "ai" | "order">>): V => at<AnalysisView>("analysis.element")(id, p),
  removeElement: (id: string, elementId: string): V => at<AnalysisView>("analysis.element_remove")(id, { element_id: elementId }),
  seed: (id: string, employerIsUs?: boolean): Promise<AnalysisView & { seeded: { added: number; unmatched: string[] } }> => at<AnalysisView & { seeded: { added: number; unmatched: string[] } }>("analysis.seed")(id, employerIsUs === undefined ? {} : { employer_is_us: employerIsUs }),
  arrange: at<AnalysisView & { arranged: { elements: number; added: number; facts: number } }>("analysis.arrange"),
  fact: (id: string, p: Partial<Omit<FactAttr, "ai">> & { fact_id: string }): V => at<AnalysisView>("analysis.fact")(id, p),
  addFact: (id: string, p: { statement: string; occurred_on?: string; document_version_id?: string; quote?: string }) => at<AnalysisView & { added: { fact_id: string; duplicate: boolean; located: boolean | null } }>("analysis.fact_add")(id, p),
  focus: (id: string, issueId: string, focus: readonly string[]): V => at<AnalysisView>("analysis.focus")(id, { issue_id: issueId, focus }),
  crossSheet: at<{ artifact_version_id: string; filename: string }>("analysis.cross_sheet"),
  assess: at<AnalysisView & { assessed: { written: number; dropped: number } }>("analysis.assess"),
  risk: (id: string, p: { issue_id: string; level?: RiskLevel; why?: string; factors?: string[]; client_text?: string | null; confirmed?: boolean }): V => at<AnalysisView>("analysis.risk")(id, p),
};

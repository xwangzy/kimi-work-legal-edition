/** 批量同类文书的接口（V55 R-15；内核 services/batch-docs-api.ts）。 */
import { invoke } from "./api.ts";
import type { AiBlock } from "./lib/ai-block.ts";

export type FieldState = "ok" | "differ" | "doubt" | "missing" | "none" | "edited" | "kept" | "skipped" | "calc";
export type RowState = "reading" | "unread" | "failed" | "open" | "ready" | "checked" | "made" | "stale" | "gone";
export interface BatchField {
  key: string;
  label: string;
  kind: "text" | "long" | "date" | "money" | "caseno";
  state: FieldState;
  value: string | null;
  input: string;
  why: string | null;
  quote: string | null;
  page: number | null;
  suggest: string | null;
  read: string | null;
  by: string | null;
  can_skip: boolean;
  can_keep: boolean;
}
export interface BatchNote {
  key: string;
  text: string;
  state: "open" | "kept";
  by: string | null;
  add: { key: "fee" | "money" | "party"; value: string } | null;
}
export interface BatchRow {
  document_version_id: string;
  filename: string;
  state: RowState;
  why: string | null;
  partial: boolean;
  blank: boolean;
  /** AI 没读成过，全靠律师自己填 */
  hand: boolean;
  rev: string;
  checked: { by_name: string | null; at: string } | null;
  doc: { artifact_version_id: string; status: string; version: number; differs: string[]; edited: boolean } | null;
  fields: BatchField[];
  notes: BatchNote[];
  open: number;
  total_cents: number | null;
  rest_cents: number | null;
  apply_by: { date: string; basis: string; past: boolean; days: number } | null;
}
export interface BatchView {
  batch: { batch_id: string; title: string; by_name: string | null; at: string };
  rows: BatchRow[];
  ai_block: AiBlock | null;
  max: number;
}
export interface BatchSummary {
  batch_id: string;
  title: string;
  by_name: string | null;
  at: string;
  total: number;
  made: number;
  checked: number;
  reading: number;
  unread: number;
  failed: number;
  open: number;
}
export interface MakeResult {
  document_version_id: string;
  artifact_version_id: string | null;
  error: string | null;
  reason: string | null;
}
export type FieldAction = { action: "set" | "keep" | "skip" | "clear" | "drop" | "add"; key: string; value?: string; label?: string };

const at = <T>(m: string, matterId: string, p: Record<string, unknown> = {}): Promise<T> => invoke<T>(m, { matter_id: matterId, ...p });
export const batches = {
  list: (m: string) => at<{ batches: BatchSummary[]; ai_block: AiBlock | null; max: number }>("batches.list", m),
  view: (m: string, b: string) => at<BatchView>("batches.view", m, { batch_id: b }),
  create: (m: string, docs: readonly string[], read: boolean) => at<BatchView>("batches.create", m, { docs, read }),
  update: (m: string, b: string, p: { title?: string; docs?: readonly string[] }) => at<BatchView>("batches.update", m, { batch_id: b, ...p }),
  remove: (m: string, b: string) => at<{ removed: true }>("batches.update", m, { batch_id: b, active: false }),
  read: (m: string, b: string, docs?: readonly string[]) => at<BatchView>("batches.read", m, { batch_id: b, ...(docs ? { docs } : {}) }),
  stop: (m: string, b: string) => at<BatchView>("batches.stop", m, { batch_id: b }),
  field: (m: string, b: string, doc: string, a: FieldAction) => at<BatchView>("batches.field", m, { batch_id: b, document_version_id: doc, ...a }),
  fillEmpty: (m: string, b: string, key: string, value: string) => at<BatchView>("batches.field", m, { batch_id: b, key, value, action: "set", empty: true }),
  check: (m: string, b: string, doc: string, rev: string, on = true) => at<BatchView>("batches.check", m, { batch_id: b, document_version_id: doc, rev, on }),
  make: (m: string, b: string, docs?: readonly string[], over = false) => at<BatchView & { results: MakeResult[] }>("batches.make", m, { batch_id: b, over, ...(docs ? { docs } : {}) }),
};

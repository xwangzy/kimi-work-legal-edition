/** 事项里随时说一句话、记录（V55 恢复第 3 项）、目标篇幅（第 9 项）：matter.*。 */
import { invoke } from "./api.ts";
import type { AiBlock } from "./lib/ai-block.ts";

export interface ViewingRef {
  kind: "artifact" | "document" | "issue" | "issues" | "service" | "deadlines";
  id?: string | null;
}
export interface LengthTarget {
  max?: number;
  keep?: true;
}
export interface VersionLength {
  chars: number | null;
  delta: number | null;
  check: { target: LengthTarget; limit: number | null; chars: number; over: number } | null;
}
export interface TurnFile {
  artifact_version_id: string;
  title: string;
  filename: string;
  kind: string;
  version: number;
  latest: boolean;
}
export interface Turn {
  kind: "run" | "edit";
  id: string;
  at: string;
  ask: string;
  title: string | null;
  status: string;
  by: string | null;
  mine: boolean;
  foreign: boolean;
  scenario: string | null;
  reply: string | null;
  files: TurnFile[];
  artifact_version_id: string | null;
}
export interface Thread {
  id: string;
  title: string;
  last_at: string;
  turns: Turn[];
  follow: { run_id: string; document_version_ids: string[] } | null;
}
export interface AskContext {
  viewing: { kind: string; id: string | null; label: string } | null;
  follow: { run_id: string; document_version_ids: string[]; title: string } | null;
  live: { run_id: string; status: string } | null;
  ai_block: AiBlock | null;
}

export const matterAsk = {
  timeline: (matterId: string, limit: number) => invoke<{ threads: Thread[]; more: boolean }>("matter.timeline", { matter_id: matterId, limit }),
  thread: (matterId: string, runId: string) => invoke<{ thread: Thread | null }>("matter.thread", { matter_id: matterId, run_id: runId }),
  context: (matterId: string, viewing: ViewingRef | null) => invoke<AskContext>("matter.ask_context", { matter_id: matterId, ...(viewing ? { viewing } : {}) }),
};

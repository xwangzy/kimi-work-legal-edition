/** 首页与一句话入口的接口（V55 B2b、04 §3.2）。 */
import { invoke } from "./api.ts";
import type { Expect } from "./lib/quick-start.ts";

export interface InboxDraft {
  artifact_version_id: string;
  matter_id: string;
  matter_title: string;
  filename: string;
  kind: string;
  version: number;
  created_at: string;
  ai: number;
  others: number;
  requests: { by: string | null; name: string | null; by_name: string | null; n: number }[];
  fresh: boolean;
  opened: boolean;
  saved_by: string;
  /** 本人保存的为 null */
  saved_by_name: string | null;
}
export interface InboxDecide {
  kind: "sign" | "returned" | "issues" | "procedural" | "library" | "isolation";
  matter_id: string;
  matter_title: string;
  artifact_version_id?: string;
  filename?: string;
  issue_id?: string;
  at?: string;
  from?: string | null;
  text?: string | null;
  open?: number;
  /** 知识库里等我批准的是要点还是方法 */
  type?: "point" | "method";
  entry_id?: string;
  need?: "decide" | "hearing_date";
  due: string | null;
  overdue?: boolean;
}
export interface InboxDate {
  /** date：任务里填过、还没登记成期限的日期 */
  kind: "check" | "mismatch" | "deadline" | "todo" | "date";
  key?: string;
  date?: string;
  matter_id: string;
  matter_title: string;
  service_id?: string;
  deadline_id?: string;
  todo_id?: string;
  text?: string;
  diff?: string;
  from?: string;
  due: string | null;
  overdue?: boolean;
  confirm_state?: string;
  mine?: boolean;
}
export interface HomeInbox {
  today: string;
  drafts: InboxDraft[];
  decide: InboxDecide[];
  dates: InboxDate[];
}

export const homeInbox = (): Promise<HomeInbox> => invoke<HomeInbox>("home.inbox", {});
export const invokeExpect = (skill: string | null, fast: boolean): Promise<Expect> => invoke<Expect>("runs.expect", { ...(skill ? { skill } : {}), ...(fast ? { pace: "fast" } : {}) });
/** 关键词认不出时的一次小调用：只从给出的清单里挑；挑不出返回 null。 */
export const matchIntent = (matterId: string, text: string, options: { id: string; title: string; gets: string }[]): Promise<{ id: string | null; reason: "matched" | "none" | "offline" | "slow" | "failed" }> =>
  invoke("intent.match", { matter_id: matterId, text, options });

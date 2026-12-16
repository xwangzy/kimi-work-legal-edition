/** 成果页、Word 导回、两版合并的接口（V55 B1a、C2、C4）。返回形状以内核 doc-page-api.ts、word-import-api.ts 为准。 */
import type { LengthTarget, VersionLength } from "./api-matter-ask.ts";
import type { AiBlock } from "./lib/ai-block.ts";
import { fileToBase64, invoke, isPicked, KernelError, type MaterialFile } from "./api.ts";

export type Origin = "self" | "member" | "ai" | "external";
export type ChangeKind = "edit" | "insert_block" | "delete_block" | "insert_row" | "delete_row" | "split";

export interface DocChange {
  id: string;
  kind: ChangeKind;
  author: string;
  date: string | null;
  before: string;
  after: string;
  /** 改的理由（AI 写的批注、同事随修改写的批注） */
  comment?: string | null;
  origin: Origin;
  author_id: string | null;
}
export interface DocSpan {
  t: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  /** 属于哪一处修改 */
  c?: string;
  k?: "ins" | "del";
}
export interface DocBlock {
  index: number;
  kind: "title" | "h1" | "h2" | "h3" | "p" | "cell";
  text: string;
  base: string;
  label: string | null;
  align?: "center" | "right" | "justify";
  indent?: boolean;
  section: number;
  cell: { table: number; row: number; col: number } | null;
  spans: DocSpan[];
  key: string;
  no: number | null;
  changes: DocChange[];
  issues: string[];
  issue_source: string | null;
  /** 依据已变：这一段照旧写着，所依据的事实、法条或决定后来变了 */
  stale?: { reasons: string[]; state: string };
}
export type RequestStatus = "open" | "pending_adoption" | "done" | "declined";
export interface DocRequest {
  request_id: string;
  artifact_version_id: string;
  blocks: string[];
  text: string;
  quote: string | null;
  source: "member" | "reviewer" | "word_comment" | "external";
  category: string | null;
  raised_by: string | null;
  raised_name: string | null;
  entered_by: string;
  at: string;
  status: RequestStatus;
  status_by: string | null;
  status_at: string | null;
  note: string | null;
  held: boolean;
}
export interface DocSuggestion {
  suggestion_id: string;
  block: string;
  op: string;
  text: string | null;
  reason: string | null;
  at: string;
}
export interface DocRunning {
  task_id: string;
  started_at: string;
  request_id: string | null;
  blocks: string[];
  queue: string[];
  done: number;
  changed: number;
}
export interface DocVersion {
  artifact_version_id: string;
  version: number;
  by: string;
  at: string;
  baseline_id: string | null;
  status: string;
  unadopted: boolean;
  how: string | null;
  ai?: boolean;
  imported: string | null;
  /** 正文字数（不是 Word 数不出来时为 null）、比上一版的差、定过的篇幅核对 */
  chars: number | null;
  delta: number | null;
  length: VersionLength["check"];
}
export interface DocPage {
  artifact_version_id: string;
  rev: number;
  dirty: boolean;
  running: DocRunning | null;
  saved_at: string;
  version: number;
  length: VersionLength | null;
  latest_artifact_version_id: string;
  editable: boolean;
  concurrent: { artifact_version_id: string; version: number; by: string; at: string }[];
  blocks: DocBlock[];
  /** 页眉、页脚、脚注里的修改 */
  outside: { part: string; changes: DocChange[] }[];
  comments: { id: number; author: string; date: string | null; text: string; block: string | null; quote: string; resolved: boolean; origin: Origin }[];
  sections: { key: string; title: string; from: number; to: number; hash: string; seen: boolean }[];
  format_changes: number;
  requests: DocRequest[];
  suggestions: DocSuggestion[];
  held: boolean;
  editing: { user_id: string; at: string }[];
  previous_artifact_version_id: string | null;
  imported: { filename: string; by: string; external?: boolean } | null;
  filename: string;
  kind: string;
  status: string;
  matter_id: string;
  run_id: string | null;
  created_by: string;
  can_write: boolean;
  read_only: string | null;
  ai_block: AiBlock | null;
  matter_title: string;
  team: boolean;
  closed: boolean;
  versions: DocVersion[];
  signed: { name: string; at: string } | null;
  returned: { name: string; at: string; note: string | null } | null;
  me: string;
  names: Record<string, string>;
}
export interface DocStatus {
  rev: number;
  running: DocRunning | null;
  latest_artifact_version_id: string;
  records: number;
  editing: { user_id: string; at: string; name: string }[];
}
export type DocOp = { op: "replace"; block: string; text: string } | { op: "delete"; block: string } | { op: "insert_after"; block: string; lines: string[] };

export interface DiffRow {
  key: string;
  kind: "changed" | "added" | "removed";
  before: string;
  after: string;
  no: number | null;
}
export interface DiffView {
  by_name: string | null;
  at: string;
  from: { artifact_version_id: string; version: number | null } | null;
  version?: number | null;
  changes: DiffRow[];
}

export interface MergeConflict {
  id: string;
  block: number | null;
  base: string;
  theirs: string | null;
  mine: string | null;
  merged: string | null;
  author: string;
}
export type Take = { take: "mine" } | { take: "theirs" } | { take: "text"; text: string };
export interface MergeSide {
  artifact_version_id: string;
  by: string;
  by_name: string;
  changes: number;
  counts: { mine: number; theirs: number; both: number; same: number };
  conflicts: MergeConflict[];
  todo: number;
}

export type Who = { user_id: string } | { name: string };
export interface LookItem {
  id: string;
  kind: string;
  block: number | null;
  where: string;
  before: string;
  after: string;
  todo: boolean;
}
export interface ImportPlan {
  direct: boolean;
  look: LookItem[];
  conflicts: MergeConflict[];
  counts: { mine: number; theirs: number; both: number; same: number };
  authors: { name: string; changes: number; comments: number }[];
  comments: { id: string; author: string; text: string; quote: string; block: number | null; resolved: boolean }[];
  changes: number;
  format_changes: number;
}
export interface ImportView {
  import_id: string;
  filename: string;
  external: boolean;
  artifact_version_id: string;
  current_version: number;
  base_version_id: string | null;
  base_version: number | null;
  versions: { artifact_version_id: string; version: number; at: string; by: string }[];
  dirty: boolean;
  needs_base: boolean;
  plan: ImportPlan | null;
  unlike?: boolean;
  names: Record<string, string>;
}
export interface ImportOptions {
  who: Who;
  authors: Record<string, Who>;
}

const A = (id: string): { artifact_version_id: string } => ({ artifact_version_id: id });

/** 文件参数：桌面端给一次性句柄，网页开发形态直接传内容。 */
async function fileArgs(f: MaterialFile): Promise<Record<string, unknown>> {
  if (isPicked(f)) return { file_handle: f.handle, filename: f.name };
  if (window.zrKernel?.fileHandleFor) {
    const h = await window.zrKernel.fileHandleFor(f);
    if (!h) throw new KernelError("这个文件不能导入（网络位置上的文件请先复制到本机）", "validation");
    return { file_handle: h.handle, filename: f.name };
  }
  return { data_base64: await fileToBase64(f), filename: f.name };
}

export const docApi = {
  open: (id: string) => invoke<DocPage>("drafts.open", A(id)),
  status: (id: string) => invoke<DocStatus>("drafts.status", A(id)),
  diff: (id: string, from?: string) => invoke<DiffView>("versions.diff", { ...A(id), ...(from ? { from } : {}) }),
  edit: (id: string, rev: number, ops: DocOp[], reopen: boolean) => invoke<{ rev: number; noop: boolean; page: DocPage }>("drafts.edit", { ...A(id), rev, ops, ...(reopen ? { reopen: true } : {}) }),
  resolve: (id: string, rev: number, what: { decisions: { id: string; action: "accept" | "reject" }[] } | { scope: { action: "accept" | "reject"; author_id?: string; origin?: Origin; block?: string } }, reopen: boolean) =>
    invoke<{ rev: number; resolved: number; page: DocPage }>("drafts.resolve", { ...A(id), rev, ...what, ...(reopen ? { reopen: true } : {}) }),
  commit: (id: string) => invoke<{ artifact_version_id: string; saved: boolean; learned?: { learned: { text: string }[]; candidates: { item_id: string; text: string }[]; paused: { text: string }[] } }>("drafts.commit", A(id)),
  discard: (id: string) => invoke<{ discarded: boolean; page: DocPage }>("drafts.discard", A(id)),
  choose: (id: string, against?: string) => invoke<{ artifact_version_id: string }>("drafts.choose", { ...A(id), ...(against ? { against } : {}) }),
  viewed: (id: string, items: { key: string; hash: string; ms: number }[]) => invoke<{ ok: true }>("drafts.viewed", { ...A(id), items }),

  addRequest: (id: string, r: { blocks: string[]; text: string; quote?: string; raised_by?: string }) => invoke<{ request_id: string; requests: DocRequest[] }>("requests.add", { ...A(id), ...r }),
  setRequest: (id: string, request_id: string, status: "open" | "done" | "declined", note?: string) => invoke<{ requests: DocRequest[] }>("requests.set_status", { ...A(id), request_id, status, ...(note ? { note } : {}) }),
  adopt: (id: string, request_ids: string[], accept: boolean) => invoke<{ requests: DocRequest[] }>("requests.adopt", { ...A(id), request_ids, accept }),
  run: (id: string, request_ids: string[], length?: LengthTarget | null) => invoke<{ running: DocRunning }>("requests.run", { ...A(id), request_ids, ...(length ? { length_target: length } : {}) }),
  stop: (id: string) => invoke<{ stopped: boolean }>("requests.stop", A(id)),
  /** 撤下还没轮到的一条意见（正在改的只能停整个任务） */
  unqueue: (id: string, request_id: string) => invoke<{ removed: boolean }>("requests.unqueue", { ...A(id), request_id }),
  staleAck: (id: string, block: string, state: string) => invoke<{ page: DocPage }>("drafts.stale_ack", { ...A(id), block, state }),
  useSuggestion: (id: string, suggestion_id: string) => invoke<{ page: DocPage }>("suggestions.use", { ...A(id), suggestion_id }),
  declineSuggestion: (id: string, suggestion_id: string) => invoke<{ page: DocPage }>("suggestions.decline", { ...A(id), suggestion_id }),

  issues: (matterId: string) => invoke<{ issues: import("./lib/doc-page.ts").IssueLite[] }>("issues.list", { matter_id: matterId }),
  /** 已经定了、稿中还是占位的项，一次交给 AI 写出来 */
  writeDecided: (id: string) => invoke<{ running: DocRunning; count: number }>("drafts.write_decided", A(id)),

  mergePreview: (id: string) => invoke<{ others: MergeSide[]; more: number }>("versions.merge_preview", A(id)),
  merge: (id: string, conflicts: Record<string, Take>, otherId: string) => invoke<{ artifact_version_id: string; merged: number; todo: number }>("versions.merge", { ...A(id), conflicts, other_id: otherId }),
};

export const wordImport = {
  open: async (id: string, f: MaterialFile, o: { external?: boolean; base?: string } = {}) => invoke<ImportView>("imports.open", { ...A(id), ...(await fileArgs(f)), ...(o.external ? { external: true } : {}), ...(o.base ? { base_version_id: o.base } : {}) }),
  view: (import_id: string) => invoke<ImportView>("imports.view", { import_id }),
  set: (import_id: string, p: { base_version_id?: string; external?: boolean }) => invoke<ImportView>("imports.set", { import_id, ...p }),
  apply: (import_id: string, p: { options: ImportOptions; seen: string[]; conflicts: Record<string, Take>; comment_by?: Who }) => invoke<{ artifact_version_id: string; requests: number; todo: number; held: boolean }>("imports.apply", { import_id, ...p }),
  cancel: (import_id: string) => invoke<{ ok: true }>("imports.cancel", { import_id }),
  share: (id: string) => invoke<{ shared: number }>("imports.share", A(id)),
  match: async (matterId: string, f: MaterialFile) => invoke<{ match: { artifact_version_id: string; filename: string; sure: boolean } | null }>("imports.match", { matter_id: matterId, ...(await fileArgs(f)) }),
};

/**
 * 争点、对方文书对照、签发、对外版导出、送达与期限的接口（V55 06 §4.2、§5.6、§5.7，04 §3.4～§3.6）。
 * 只做参数与返回形状；规则都在后台，界面照返回的画。
 */
import { browserDownload, chooseSaveTarget, invoke } from "./api.ts";

export type Names = Record<string, string>;

// ── 争点 ──
export type IssueType = "ours" | "opponent" | "procedural" | "court";
export interface ProcDef {
  key: string;
  title: string;
  last: string;
  due: "calc" | "doc" | "hearing" | "none";
  consequence: string;
  must: boolean;
  later: boolean;
}
export interface IssueRow {
  issue_id: string;
  type: IssueType;
  order: number;
  text: string;
  proc_key: string | null;
  quote: string | null;
  document_version_id: string | null;
  last_point: string | null;
  reason: string | null;
  ai: boolean;
  advice: "deny" | "unknown" | null;
  evidence: { document_version_id: string | null; quote: string | null; note: string | null }[];
  track: string | null;
  told_by: string | null;
  author: string;
  at: string;
  choice: string;
  scope: string | null;
  decision_reason: string | null;
  decided_by: string | null;
  decided_at: string | null;
  choice_label: string | null;
  choices: string[];
  proc?: ProcDef | null;
  due?: { name: string; due: string | null } | null;
  /** 对方主张的这件事，我方自己的材料有同一天的记录 */
  own_record?: { document_version_id: string | null; filename: string; quote: string };
}
export interface IssuesView {
  issues: IssueRow[];
  asked: { to: string; by: string; at: string; note: string | null } | null;
  waive_reasons: string[];
  names: Names;
  me: string;
}
export interface MatterRecordView {
  instructions: { id: string; text: string; author: string; at: string; author_name: string | null }[];
  authorities: { id: string; name: string; quote: string | null; source: string | null; author: string; at: string; author_name: string | null }[];
}
export interface OppPara {
  i: number;
  hash: string;
  text: string;
  issues: string[];
  skip: boolean;
  open: boolean;
  by: string | null;
}
export interface OpponentView {
  document_version_id: string;
  paras: OppPara[];
  unmapped: number;
  started: boolean;
}

// ── 签发 ──
export type BlockerCode = "pending_changes" | "unsaved" | "placeholder" | "decided_not_written" | "procedural" | "check_open" | "reviewer_open" | "unmapped" | "confirm" | "returned" | "stale" | "concurrent";
export interface QuoteLine {
  block: string;
  no: number | null;
  section: string;
  text: string;
  marked: boolean;
  off_scope: boolean;
}
export interface CheckedRow {
  item: string;
  state: string;
  kind: "reviewer" | "admission" | "partial_number";
  title: string;
  quote: string | null;
  block: string | null;
  block_no: number | null;
  inferred: boolean;
  done: { by: string; at: string; action: string; note: string | null } | null;
  recheck: boolean;
  request_id: string | null;
  block_issue: string | null;
}
export interface ConfirmRow {
  item: string;
  state: string;
  kind: "procedural" | "admit" | "partial" | "unknown" | "release" | "compared";
  title: string;
  by: string | null;
  told_by: string | null;
  choice: string | null;
  reason: string | null;
  scope: string | null;
  quotes: QuoteLine[];
  issue_ids: string[];
  warning: { text: string; item: string } | null;
  confirmed: boolean;
  returned: string | null;
  /** 之前确认过，稿子或决定变了：那次确认已作废 */
  expired?: boolean;
}
export interface SignBlocker {
  code: BlockerCode;
  text: string;
  count: number;
  items: { title: string; block: string | null; block_no: number | null; issue_id: string | null }[];
}
export interface SignoffView {
  applies: boolean;
  doc_type: string;
  litigation: boolean;
  artifact_version_id: string;
  sha256: string;
  refs_known: boolean;
  checked: CheckedRow[];
  confirm: ConfirmRow[];
  blockers: SignBlocker[];
  unseen: { key: string; title: string; no: number }[];
  other_open_requests: number;
  /** 算出来、没有经过复算的数（只提示，不拦签发）；旧内核没有这一项 */
  unchecked_amounts?: { text: string; amount: number; block: string | null; block_no: number | null; where: string | null }[];
  compared: { artifact_version_id: string; version: number; changed: { key: string; no: number | null; text: string }[] } | null;
  can_sign: boolean;
  /** 能不能改动（只看的成员、已结案的事项为否） */
  can_write: boolean;
  status: string;
  filename: string;
  names: Names;
}
export interface CheckFinding {
  item: string;
  kind: "placeholder" | "admission" | "partial_number" | "no_response" | "cross_exam" | "procedural" | "decided_not_written";
  title: string;
  quote: string | null;
  block: string | null;
  block_no: number | null;
  issue_id: string | null;
  issue_no: number | null;
  inferred: boolean;
  release: "fix" | "mark" | "reason";
}

// ── 对外版 ──
export interface ExportCheck {
  key: "tokens" | "parties" | "placeholders";
  label: string;
  state: "ok" | "fail" | "na";
  detail: string | null;
}
export interface ExternalView {
  artifact_version_id: string;
  doc_type: string;
  litigation: boolean;
  version: number;
  filename: string;
  pending: { self: number; member: number; ai: number; external: number };
  unsaved: boolean;
  open_requests: number;
  undecided: number;
  open_suggestions: number;
  signed: { by: string; at: string } | null;
  blocked: string | null;
  checks: ExportCheck[];
  baselines: { artifact_version_id: string; version: number; at: string; exported: boolean }[];
  default_baseline: string | null;
  author: string | null;
  comments_removed: number;
  can_sign: boolean;
  status: string;
  names: Names;
  /** 能不能选择末页不带那一行看得见的标识（标识日志可用时才能） */
  label_optional?: boolean;
  exports?: { at: string; by: string; form: "clean" | "redline"; filename: string; version: number; parties_note?: string | null }[];
}
export type ExternalForm = "clean" | "redline";

// ── 期限 ──
export interface ServiceRow {
  service_id: string;
  doc_type: string;
  doc_label: string;
  served_on: string;
  foreign: boolean;
  simple: boolean;
  institution: string | null;
  served_to: string;
  served_how: string;
  document_version_id: string | null;
  case_no: string | null;
  checker: string | null;
  author: string;
  at: string;
  check: { state: "none" | "ok" | "mismatch"; by: string | null; at: string | null; diff: string[] };
  blind: boolean;
}
export type ConfirmState = "ok" | "mismatch" | "pending" | "alone" | "n/a";
export interface DeadlineRow {
  deadline_id: string;
  name: string;
  category: "service" | "stated" | "standing";
  due: string | null;
  start: string | null;
  start_basis: string | null;
  rule_kind: string | null;
  basis: string | null;
  note: string | null;
  owner: string | null;
  service_id: string | null;
  document_version_id: string | null;
  proc_key: string | null;
  author: string;
  at: string;
  status: "open" | "done" | "void";
  registered_due: string | null;
  confirm_state: ConfirmState;
  confirmed_by: string | null;
  blind: boolean;
}
export interface TodoRow {
  todo_id: string;
  text: string;
  due: string | null;
  owner: string | null;
  status: "open" | "done";
  author: string;
  at: string;
}
export interface BoardView {
  services: ServiceRow[];
  deadlines: DeadlineRow[];
  to_check: string[];
  second_person: boolean;
  /** 本所允许一个人确认普通关键期限的几类事项 */
  relaxed: ("litigation" | "arbitration" | "labor")[];
  todos: TodoRow[];
  today: string;
  me: string;
  writers: string[];
  names: Names;
  confirm_text: Record<ConfirmState, string>;
  not_covered: string;
  double_entry: string;
}
export interface DeadlineOptions {
  documents: { key: string; label: string }[];
  how: string[];
  institutions: { id: string; name: string; rules: string; effective: string; verified_on: string }[];
  standing: { key: string; label: string; start_means: string }[];
  not_covered: string;
}
export interface DerivedDeadline {
  rule_kind: string;
  name: string;
  due: string | null;
  basis: string;
  steps: string[];
  notes: string[];
  proc_key: string | null;
  confirm: "strict" | "default" | "none";
}
export interface ServiceSuggestion {
  document_version_id: string;
  filename: string;
  doc_type: string;
  case_no: string | null;
  stated: { name: string; date: string | null; text: string }[];
}
/** 送达的五样事实：登记与第二人核对填的是同一组。 */
export interface ServedFacts {
  doc_type: string;
  served_on: string;
  foreign: boolean;
  simple: boolean;
  institution: string | null;
}
export interface ServiceInput extends ServedFacts {
  service_id?: string;
  served_to: string;
  served_how: string;
  case_no: string | null;
  document_version_id: string | null;
  checker: string | null;
  remind: boolean;
}
export interface DeadlineInput {
  deadline_id?: string;
  category?: "stated" | "standing";
  name?: string;
  due?: string;
  owner?: string | null;
  note?: string | null;
  proc_key?: string | null;
  rule_kind?: string;
  start?: string;
  start_basis?: string;
  document_version_id?: string | null;
  remind?: boolean;
}
export interface DateHint {
  key: string;
  name: string;
  date: string;
  /** stated = 文书写明的日期；served = 送达日；standing = 起算日（届满日由程序算） */
  kind: "stated" | "served" | "standing";
  rule_kind?: string;
  run_title: string;
}
export interface StageHint {
  stage: string;
  filename: string;
  document_version_id: string;
  why: string;
}
export interface InboxItem {
  /** date：任务里填过、期限总表里还没有的日期 */
  kind: "check" | "mismatch" | "deadline" | "todo" | "issues" | "procedural" | "date";
  key?: string;
  date?: string;
  matter_id: string;
  matter_title: string;
  service_id?: string;
  deadline_id?: string;
  todo_id?: string;
  issue_id?: string;
  text?: string | null;
  from?: string;
  diff?: string[];
  due: string | null;
  overdue?: boolean;
  confirm_state?: ConfirmState;
  mine?: boolean;
  open?: number;
  need?: "decide" | "hearing_date";
}

const CAL = "text/calendar";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** 存到律师选的位置：桌面端由后台直接写；网页开发形态走浏览器下载。null = 取消。 */
async function saveVia<R extends { filename: string; saved?: boolean; data_base64?: string }>(method: string, params: Record<string, unknown>, suggested: string, type: string): Promise<R | null> {
  const target = await chooseSaveTarget(suggested);
  if (target === null) return null;
  const r = await invoke<R>(method, { ...params, ...(target ? { save_handle: target.handle } : {}) });
  if (!target && r.data_base64) browserDownload(r.data_base64, r.filename, type);
  return r;
}

/** 任务结束时写回的四样（停用了的不在内）。 */
export interface RecordedView {
  instructions: { id: string; text: string }[];
  authorities: { id: string; name: string; quote: string | null; source: string | null }[];
  reasons: { id: string; no: number; text: string; reason: string }[];
  facts: number;
}

/** 起草按节交付：已经写好、还没合成文书的几节。 */
export interface DraftPartsView {
  title: string;
  first_at: string;
  at: string;
  sections: { heading: string; level?: number; paragraphs: string[]; table?: { columns: string[]; rows: string[][] } }[];
}

export const casework = {
  draftParts: (matterId: string, runId: string) => invoke<{ drafts: DraftPartsView[] }>("drafts.parts", { matter_id: matterId, run_id: runId }).then((r) => r.drafts),
  saveDraftParts: (matterId: string, runId: string, title: string) => invoke<{ artifact_version_id: string; filename: string }>("drafts.parts_save", { matter_id: matterId, run_id: runId, title }),
  recorded: (matterId: string, runId: string) => invoke<{ recorded: RecordedView | null }>("matter.recorded", { matter_id: matterId, run_id: runId }),
  record: (matterId: string) => invoke<MatterRecordView>("matter.record", { matter_id: matterId }),
  setInstruction: (matterId: string, p: { id?: string; text?: string; active?: boolean }) => invoke<MatterRecordView>("matter.instruction", { matter_id: matterId, ...p }),
  setAuthority: (matterId: string, p: { id?: string; name?: string; quote?: string; source?: string; active?: boolean }) => invoke<MatterRecordView>("matter.authority", { matter_id: matterId, ...p }),

  issues: (matterId: string) => invoke<IssuesView>("issues.list", { matter_id: matterId }),
  seedIssues: (matterId: string, track: "litigation" | "arbitration" | "labor") => invoke<IssuesView>("issues.seed", { matter_id: matterId, track }),
  setIssue: (matterId: string, p: { issue_id?: string; type?: "ours" | "opponent" | "court"; text: string; choice?: string }) => invoke<IssuesView & { issue_id: string }>("issues.set", { matter_id: matterId, ...p }),
  removeIssue: (matterId: string, issueId: string) => invoke<IssuesView>("issues.remove", { matter_id: matterId, issue_id: issueId }),
  decide: (matterId: string, p: { issue_id?: string; issue_ids?: string[]; choice: string; scope?: string; reason?: string; told_by?: string }) => invoke<IssuesView>("issues.decide", { matter_id: matterId, ...p }),
  ask: (matterId: string, p: { to?: string; note?: string; status: "open" | "done" }) => invoke<IssuesView>("issues.ask", { matter_id: matterId, ...p }),
  issueSheet: (matterId: string) => invoke<{ artifact_version_id: string; filename: string }>("issues.sheet", { matter_id: matterId }),
  opponent: (matterId: string, documentVersionId: string, start = false) => invoke<OpponentView & IssuesView>("opponent.view", { matter_id: matterId, document_version_id: documentVersionId, ...(start ? { start: true } : {}) }),
  mapOpponent: (matterId: string, documentVersionId: string, changes: { i: number; hash: string; issues?: string[]; skip?: boolean }[]) => invoke<OpponentView>("opponent.set", { matter_id: matterId, document_version_id: documentVersionId, changes }),

  checks: (artifactVersionId: string) => invoke<{ doc_type: string; refs_known: boolean; findings: CheckFinding[] }>("checks.run", { artifact_version_id: artifactVersionId }),
  markCheck: (artifactVersionId: string, p: { item: string; action: "false_positive" | "explained" | "clear"; note?: string }) => invoke<SignoffView>("checks.mark", { artifact_version_id: artifactVersionId, ...p }),
  writeDecided: (artifactVersionId: string) => invoke<{ running: boolean | string; count: number }>("drafts.write_decided", { artifact_version_id: artifactVersionId }),
  signoff: (artifactVersionId: string) => invoke<SignoffView>("signoff.view", { artifact_version_id: artifactVersionId }),
  prepareSignoff: (artifactVersionId: string) => invoke<{ artifact_version_id: string; saved: boolean; signoff: SignoffView }>("signoff.prepare", { artifact_version_id: artifactVersionId }),
  confirm: (artifactVersionId: string, p: { item: string; state: string; action: "confirm" | "return" | "clear" | "recheck"; note?: string }) => invoke<SignoffView>("signoff.confirm", { artifact_version_id: artifactVersionId, ...p }),
  settleRequest: (artifactVersionId: string, p: { request_id: string; status: "done" | "declined"; note?: string }) => invoke<unknown>("requests.set_status", { artifact_version_id: artifactVersionId, ...p }),

  external: (artifactVersionId: string) => invoke<ExternalView>("external.view", { artifact_version_id: artifactVersionId }),
  previewExternal: (artifactVersionId: string, form: ExternalForm, baseline: string | null, visibleLabel = true, partiesNote: string | null = null) =>
    invoke<{ filename: string; unmarked: string[]; stats: Record<string, number> | null; data_base64: string; html?: string; properties?: { name: string; value: string }[] }>("external.preview", { artifact_version_id: artifactVersionId, form, visible_label: visibleLabel, ...(partiesNote ? { parties_note: partiesNote } : {}), ...(form === "redline" && baseline ? { baseline } : {}) }),
  exportExternal: (artifactVersionId: string, form: ExternalForm, baseline: string | null, filename: string, visibleLabel = true, partiesNote: string | null = null) =>
    saveVia<{ filename: string; sha256: string; unmarked: string[]; saved?: boolean; data_base64?: string }>("external.export", { artifact_version_id: artifactVersionId, form, visible_label: visibleLabel, ...(partiesNote ? { parties_note: partiesNote } : {}), ...(form === "redline" && baseline ? { baseline } : {}) }, filename, DOCX),

  board: (matterId: string) => invoke<BoardView>("deadlines.board", { matter_id: matterId }),
  deadlineOptions: () => invoke<DeadlineOptions>("deadlines.options", {}),
  /** 任务里填过、还没登记的日期；只提示，登记由律师做。 */
  unregisteredDates: (matterId: string) => invoke<{ items: DateHint[] }>("dates.unregistered", { matter_id: matterId }),
  /** 材料显示案子已经走得比登记的阶段靠后。 */
  stageHint: (matterId: string) => invoke<{ hint: StageHint | null }>("matters.stageHint", { matter_id: matterId }),
  suggestServices: (matterId: string) => invoke<{ items: ServiceSuggestion[] }>("services.suggest", { matter_id: matterId }),
  previewService: (matterId: string, f: ServedFacts) => invoke<{ deadlines: DerivedDeadline[] }>("services.preview", { matter_id: matterId, ...f }),
  saveService: (matterId: string, p: ServiceInput) => invoke<BoardView & { service_id: string }>("services.set", { matter_id: matterId, ...p }),
  removeService: (matterId: string, serviceId: string) => invoke<BoardView>("services.remove", { matter_id: matterId, service_id: serviceId }),
  blindService: (matterId: string, serviceId: string) => invoke<{ service_id: string; document_version_id: string | null; registered_by: string; registered_by_name: string }>("services.blind", { matter_id: matterId, service_id: serviceId }),
  checkService: (matterId: string, serviceId: string, f: ServedFacts) => invoke<{ match: boolean; diff: string[]; mine: DerivedDeadline[]; registered: DerivedDeadline[]; board: BoardView }>("services.check", { matter_id: matterId, service_id: serviceId, ...f }),
  serviceNotice: (matterId: string, serviceId: string) => invoke<{ artifact_version_id: string; filename: string }>("services.notice", { matter_id: matterId, service_id: serviceId }),
  standing: (ruleKind: string, start: string) => invoke<{ name: string; due: string | null; basis: string; notes: string[]; steps: string[] }>("deadlines.standing", { rule_kind: ruleKind, start }),
  saveDeadline: (matterId: string, p: DeadlineInput) => invoke<BoardView & { deadline_id: string }>("deadlines.save", { matter_id: matterId, ...p }),
  closeDeadline: (matterId: string, deadlineId: string, status: "done" | "void" | "open", note?: string) => invoke<BoardView>("deadlines.close", { matter_id: matterId, deadline_id: deadlineId, status, ...(note ? { note } : {}) }),
  setTodo: (matterId: string, p: { todo_id?: string; text?: string; due?: string | null; owner?: string | null; status?: "open" | "done" | "void" }) => invoke<BoardView & { todo_id: string }>("todos.set", { matter_id: matterId, ...p }),
  /** 不给事项 = 本人在办的全部事项。 */
  exportDeadlines: (format: "xlsx" | "ics", matterId?: string) => saveVia<{ filename: string; rows: number; saved?: boolean; data_base64?: string }>("deadlines.export", { format, ...(matterId ? { matter_id: matterId } : {}) }, `期限表.${format}`, format === "ics" ? CAL : XLSX),
  inbox: (days = 30) => invoke<{ today: string; items: InboxItem[] }>("work.inbox", { days }),
};

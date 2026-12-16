/**
 * 事项记录（V55 §5.1、§7.1；偏离登记 D-410）：意见与意见状态、段落与主张的对应、争点与决定、期限与第二人确认、待办指派、本案指示、
 * 采用的依据、修改处置、签发人逐条确认、对外版导出——都写成只追加、设备签名的记录，当前状态由记录折叠得出。
 *
 * 为什么共用一张表：这些对象要的是同一件事——谁、在哪台电脑、什么时候、说了什么，以后改主意就再写一条。现有同步对只追加表“有则忽略”，
 * 把状态做成列就传不到同事电脑（复核流程 review-flow.ts 已经这样做过一遍）。每类对象各写一套签名、核验、资格、同步规则，七套里总有一套会漏。
 *
 * - 编号即载荷摘要；载荷带作者写它时本机成员链的链头，资格按链上的因果过去判断（与复核事件同一套规则）。
 * - 同一对象（subject）的记录按（序号，时刻，编号）排先后；序号 = 本机见过的最大序号 + 1，比上一条有效记录大出 1000 以上的不计入。
 * - held：外部回稿里的批注在导入者确认前只留在本机，不随同步发出（06 §5.3）。
 */
import { createHash } from "node:crypto";
import { DomainError } from "@zr-legal/domain";
import { canonicalJson, verifyBytes } from "@zr-legal/keys";
import type { SyncRow } from "@zr-legal/sync";
import type { KernelDb } from "../db.ts";
import { chainView, hasChain } from "../member-log.ts";
import { authorized, certOk, fromFuture, headsNow, revokedBefore, REVIEW_SEQ_MAX, REVIEW_SEQ_STEP_MAX, SIGN_ROLES, WRITE_ROLES, type FlowDeps } from "./review-flow.ts";

export const WORK_RECORD_V = "kwl-work-record/1";
export const WORK_RECORD_TABLE = "work_records";
/** 一条记录的载荷上限：段落对应一次写整份稿子，按长文书留足；其余远到不了。 */
export const WORK_RECORD_MAX_BYTES = 512 * 1024;

type Check = (b: any) => string | null;
const str = (v: unknown, max: number, min = 1): boolean => typeof v === "string" && v.length >= min && v.length <= max;
const optStr = (v: unknown, max: number): boolean => v === undefined || v === null || str(v, max, 0);
const oneOf = (v: unknown, xs: readonly unknown[]): boolean => xs.includes(v);
const dateStr = (v: unknown): boolean => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v);
const strs = (v: unknown, n: number, max: number): boolean => Array.isArray(v) && v.length <= n && v.every((x) => str(x, max));

export const REQUEST_SOURCES = ["member", "reviewer", "word_comment", "external"] as const;
export type RequestSource = (typeof REQUEST_SOURCES)[number];
/** 外部批注的初始状态是“待采纳”（pending_adoption），律师点过才成为 open。 */
export const REQUEST_STATUSES = ["open", "pending_adoption", "done", "declined"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const ISSUE_TYPES = ["ours", "opponent", "procedural", "court"] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];
export const ISSUE_CHOICES: Readonly<Record<IssueType, readonly string[]>> = {
  ours: ["lead", "backup", "drop", "undecided"],
  opponent: ["admit", "deny", "partial", "unknown", "undecided"],
  procedural: ["raise", "waive", "later", "undecided"],
  court: ["undecided"],
};

/** 每类记录：谁能写、载荷长什么样。新增一类在这里登记，其余（签名、核验、同步、删除）不用再写。 */
const KINDS: Readonly<Record<string, { roles: ReadonlySet<string>; check: Check }>> = {
  // ── 意见（04 §5.1 revision_requests / revision_request_events）
  "request.add": {
    roles: WRITE_ROLES,
    check: (b) =>
      !str(b.artifact_version_id, 80) ? "artifact" : !str(b.text, 4000) ? "text" : !oneOf(b.source, REQUEST_SOURCES) ? "source" : !strs(b.blocks, 200, 80) ? "blocks" : !optStr(b.raised_by, 80) || !optStr(b.raised_name, 80) || !optStr(b.quote, 500) || !optStr(b.category, 40) || !optStr(b.comment_key, 64) ? "fields" : null,
  },
  "request.status": { roles: WRITE_ROLES, check: (b) => (!oneOf(b.status, REQUEST_STATUSES) ? "status" : !optStr(b.note, 500) || !optStr(b.artifact_version_id, 80) ? "fields" : null) },
  // 意见落在哪几段（会话里新加的段落合成版本后换键、导入后重新对应）
  "request.anchor": { roles: WRITE_ROLES, check: (b) => (!str(b.artifact_version_id, 80) ? "artifact" : strs(b.blocks, 200, 80) ? null : "blocks") },
  // ── 段落与主张的对应（block_issue_refs）；subject = 成果版本
  "block_refs.set": {
    roles: WRITE_ROLES,
    check: (b) =>
      !Number.isSafeInteger(b.rule) ? "rule" : !Array.isArray(b.refs) || b.refs.length > 5000 ? "refs" : b.refs.every((r: any) => str(r?.key, 80) && strs(r?.issues, 60, 80) && oneOf(r?.source, ["placeholder", "inherited", "lawyer", "model", "unmatched"])) ? null : "refs",
  },
  // ── 争点、对方主张、程序性事项、法庭归纳焦点
  "issue.set": {
    roles: WRITE_ROLES,
    check: (b) => (!oneOf(b.type, ISSUE_TYPES) ? "type" : !str(b.text, 2000) ? "text" : !Number.isSafeInteger(b.order) ? "order" : !optStr(b.proc_key, 60) || !optStr(b.quote, 1000) || !optStr(b.document_version_id, 80) || !optStr(b.last_point, 200) || !optStr(b.reason, 1000) || !optStr(b.track, 20) || !(b.advice === undefined || b.advice === null || oneOf(b.advice, ["deny", "unknown"])) || !(b.ai === undefined || typeof b.ai === "boolean") || !(b.evidence === undefined || (Array.isArray(b.evidence) && b.evidence.length <= 12 && b.evidence.every((e: any) => optStr(e?.document_version_id, 80) && optStr(e?.quote, 600) && optStr(e?.note, 600)))) ? "fields" : null),
  },
  "issue.decide": {
    roles: WRITE_ROLES,
    check: (b) => (!oneOf(b.choice, ["lead", "backup", "drop", "admit", "deny", "partial", "unknown", "raise", "waive", "later", "undecided"]) ? "choice" : !optStr(b.scope, 1000) || !optStr(b.reason, 1000) || !optStr(b.told_by, 80) ? "fields" : null),
  },
  // 请某位成员来定（06 §4.2）：subject = ask:<事项>
  "issue.ask": { roles: WRITE_ROLES, check: (b) => (!str(b.to, 80) ? "to" : !oneOf(b.status, ["open", "done"]) ? "status" : optStr(b.note, 500) ? null : "note") },
  "issue.remove": { roles: WRITE_ROLES, check: (b) => (optStr(b.reason, 500) ? null : "reason") },
  // 这一项争点归到哪几个法庭焦点（06 §4.2b）：subject = 我方或对方的那一项；空表 = 移出来
  "issue.focus": { roles: WRITE_ROLES, check: (b) => (strs(b.focus, 20, 80) ? null : "focus") },
  // 对方文书逐段对照：subject = 文书版本；rows 里每段对到哪几项主张，或标“无需回应”
  "opponent_map.set": {
    roles: WRITE_ROLES,
    check: (b) => (!Array.isArray(b.rows) || b.rows.length > 3000 ? "rows" : b.rows.every((r: any) => Number.isSafeInteger(r?.i) && str(r?.hash, 64) && strs(r?.issues, 60, 80) && typeof r?.skip === "boolean") ? null : "rows"),
  },
  // ── 期限（04 §3.6）。送达登记是一条，由它推出的期限各是一条；第二人独立填日期与文书类型，与登记比对
  "service.set": {
    roles: WRITE_ROLES,
    check: (b) =>
      !str(b.doc_type, 40) ? "doc_type" : !dateStr(b.served_on) ? "served_on" : typeof b.foreign !== "boolean" || typeof b.simple !== "boolean" || !optStr(b.institution, 40) || !str(b.served_to, 200) || !str(b.served_how, 40) || !optStr(b.document_version_id, 80) || !optStr(b.case_no, 100) || !optStr(b.checker, 80) || typeof b.active !== "boolean" ? "fields" : null,
  },
  "service.check": {
    roles: WRITE_ROLES,
    check: (b) => (!str(b.doc_type, 40) ? "doc_type" : !dateStr(b.served_on) ? "served_on" : typeof b.foreign !== "boolean" || typeof b.simple !== "boolean" || !optStr(b.institution, 40) ? "fields" : !str(b.checked_record, 80) ? "record" : typeof b.match !== "boolean" ? "match" : null),
  },
  "deadline.set": {
    roles: WRITE_ROLES,
    check: (b) =>
      !str(b.name, 200) ? "name" : !oneOf(b.category, ["service", "stated", "standing"]) ? "category" : b.due !== null && !dateStr(b.due) ? "due" : !(b.start === undefined || b.start === null || dateStr(b.start)) ? "start" : !optStr(b.rule_kind, 80) || !optStr(b.basis, 1000) || !optStr(b.owner, 80) || !optStr(b.service_id, 80) || !optStr(b.document_version_id, 80) || !optStr(b.proc_key, 60) || !optStr(b.start_basis, 500) || !optStr(b.note, 1000) || !oneOf(b.confirm, ["strict", "default", "none"]) ? "fields" : null,
  },
  "deadline.owner": { roles: WRITE_ROLES, check: (b) => (b.owner === null || str(b.owner, 80) ? null : "owner") },
  "deadline.close": { roles: WRITE_ROLES, check: (b) => (!oneOf(b.status, ["done", "void", "open"]) ? "status" : optStr(b.note, 500) ? null : "note") },
  // ── 待办指派（R-43）
  "todo.set": { roles: WRITE_ROLES, check: (b) => (!str(b.text, 500) ? "text" : b.due !== undefined && b.due !== null && !dateStr(b.due) ? "due" : !optStr(b.owner, 80) || !oneOf(b.status, ["open", "done", "void"]) ? "fields" : null) },
  // ── 正在改（C4）：开始改一条、保存一条；只是提醒，不加锁。subject = 文书的第一版编号
  "edit.presence": { roles: WRITE_ROLES, check: (b) => (!str(b.artifact_version_id, 80) ? "artifact" : typeof b.on === "boolean" ? null : "on") },
  // ── 本案指示、采用的依据
  "instruction.set": { roles: WRITE_ROLES, check: (b) => (!str(b.text, 1000) ? "text" : typeof b.active !== "boolean" ? "active" : !optStr(b.run_id, 80) || !(b.ai === undefined || typeof b.ai === "boolean") ? "fields" : null) },
  "authority.set": { roles: WRITE_ROLES, check: (b) => (!str(b.name, 300) ? "name" : !optStr(b.quote, 4000) || !optStr(b.source, 60) || typeof b.active !== "boolean" || !optStr(b.run_id, 80) || !(b.ai === undefined || typeof b.ai === "boolean") ? "fields" : null) },
  // 事实改过或驳回时，改之前那一条怎么写（06 §5.2“依据已变”要拿它对稿子）：subject = 事实编号
  "fact.changed": { roles: WRITE_ROLES, check: (b) => (str(b.was, 2000) && (b.now === null || str(b.now, 2000)) ? null : "fields") },
  // 任务结束时写回了什么（04 §4.2）：subject = 任务编号；四样皆空 = 写明了“本次没有”
  "run.recorded": { roles: WRITE_ROLES, check: (b) => (["instructions", "authorities", "reasons"].every((k) => strs(b[k], 60, 80)) && Number.isSafeInteger(b.facts) && b.facts >= 0 ? null : "fields") },
  // ── 修改处置：subject = 处置时的基准版本。接受之后文件里看不出这处曾是谁写的，另存一份（04 §3.5“修改的来源分四类并记录”）
  "change.disposed": {
    roles: WRITE_ROLES,
    check: (b) => (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 2000 ? "items" : b.items.every((x: any) => str(x?.block, 80) && oneOf(x?.action, ["accept", "reject"]) && oneOf(x?.origin, ["self", "member", "ai", "external"]) && str(x?.author, 200, 0) && str(x?.before, 4000, 0) && str(x?.after, 4000, 0)) ? null : "items"),
  },
  // 团队里“按人全部接受”等批量动作也逐条进 items；AI 建议的去留：
  "suggestion.add": { roles: WRITE_ROLES, check: (b) => (!optStr(b.request_id, 80) || !str(b.artifact_version_id, 80) || !str(b.block, 80) || !str(b.op, 20) || !optStr(b.text, 8000) || !optStr(b.reason, 1000) || !str(b.base_hash, 64) ? "fields" : null) },
  "suggestion.close": { roles: WRITE_ROLES, check: (b) => (oneOf(b.status, ["used", "declined", "expired"]) ? null : "status") },
  // ── 签发页（06 §5.7）：subject = 成果版本。只有能签发的人能逐条确认
  "signoff.confirm": { roles: SIGN_ROLES, check: (b) => (!str(b.item, 200) ? "item" : !str(b.state, 64) ? "state" : !oneOf(b.action, ["confirm", "return", "clear", "recheck"]) ? "action" : optStr(b.note, 500) ? null : "note") },
  // 核对性的事起草人可以先做：误拦、带理由放行的理由、独立复核意见的处置
  "check.mark": { roles: WRITE_ROLES, check: (b) => (!str(b.item, 200) ? "item" : !str(b.state, 64) ? "state" : !oneOf(b.action, ["false_positive", "explained", "fixed", "declined", "compared", "clear"]) ? "action" : optStr(b.note, 500) ? null : "note") },
  // ── 学到的东西在成果里的痕迹（06 §7.2）：subject = 任务编号。条目的来源事项与依据不写进来；shared 只有成员校验通过或本人确认过的
  "learned.used": { roles: WRITE_ROLES, check: (b) => (!Number.isSafeInteger(b.styles) || !Number.isSafeInteger(b.points) ? "counts" : !Array.isArray(b.shared) || b.shared.length > 60 || !b.shared.every((x: any) => str(x?.text, 600) && oneOf(x?.kind, ["style", "point"])) ? "shared" : null) },
  // ── 知识库（团队、本所的要点、方法、范本；03 §3、04 §6.2～6.3）：一个知识库是一个团队事项，成员、密钥、轮换、托管、同步都沿用事项那一套
  "library.meta": { roles: SIGN_ROLES, check: (b) => (!oneOf(b.scope, ["team", "firm"]) ? "scope" : !str(b.name, 60) ? "name" : null) },
  // 提交一版：subject = 条目编号；同一条目再次提交就是新版本
  "library.submit": {
    roles: WRITE_ROLES,
    check: (b) => (!oneOf(b.type, ["point", "method"]) ? "type" : typeof b.content !== "object" || b.content === null || JSON.stringify(b.content).length > 64_000 ? "content" : typeof b.scope !== "object" || b.scope === null ? "scope" : !optStr(b.note, 500) || !optStr(b.base_version, 80) || !optStr(b.source, 80) ? "fields" : null),
  },
  // 批准、退回、停用、设为必须：只有知识库负责人与批准人
  "library.decide": { roles: SIGN_ROLES, check: (b) => (!oneOf(b.action, ["approve", "reject", "retire"]) ? "action" : !str(b.submission, 80) ? "submission" : typeof b.must !== "boolean" ? "must" : optStr(b.note, 500) ? null : "note") },
  // ── 分析台（V55 恢复范围第 2 项）：案件类型与开关、材料要点、证据、要件、事实状态、风险评估
  "case.set": { roles: WRITE_ROLES, check: (b) => (!optStr(b.case_type, 20) ? "case_type" : b.read_ahead === null || typeof b.read_ahead === "boolean" ? null : "read_ahead") },
  "digest.set": {
    roles: WRITE_ROLES,
    check: (b) =>
      !str(b.doc_type, 40) || !str(b.gist, 2000, 0) ? "gist" : !Array.isArray(b.points) || b.points.length > 60 || !b.points.every((p: any) => str(p?.text, 2000) && optStr(p?.quote, 2000) && typeof p?.located === "boolean" && optStr(p?.on, 10)) ? "points" : !strs(b.unclear, 20, 2000) ? "unclear" : !optStr(b.purpose, 2000) || !optStr(b.form, 2000) || !oneOf(b.original, ["original", "copy", "unknown"]) || !oneOf(b.nature, ["first", "derived", "unknown"]) || !oneOf(b.link, ["direct", "indirect", "unknown"]) || !Number.isSafeInteger(b.read_chars) || !Number.isSafeInteger(b.total_chars) ? "fields" : null,
  },
  "evidence.set": {
    roles: WRITE_ROLES,
    check: (b) =>
      !oneOf(b.party, ["ours", "theirs", "court", "unset"]) || typeof b.listed !== "boolean" ? "party" : !optStr(b.purpose, 500) || !optStr(b.form, 300) || !oneOf(b.original, ["original", "copy", "unknown"]) || !oneOf(b.nature, ["first", "derived", "unknown"]) || !oneOf(b.link, ["direct", "indirect", "unknown"]) ? "fields" : ["authenticity", "legality", "relevance", "purpose"].every((k) => oneOf(b.cross?.[k]?.choice, ["accept", "dispute", "unset"]) && optStr(b.cross[k].note, 1000)) ? null : "cross",
  },
  "element.set": {
    roles: WRITE_ROLES,
    check: (b) =>
      !str(b.issue_id, 80) || !str(b.text, 500) || !Number.isSafeInteger(b.order) ? "text" : !oneOf(b.burden, ["us", "them", "unset"]) || !oneOf(b.state, ["in_hand", "contested", "weak", "none", "exempt"]) ? "state" : !strs(b.evidence, 40, 80) ? "evidence" : !optStr(b.burden_note, 300) || !optStr(b.basis, 300) || !optStr(b.usual, 300) || !optStr(b.gap, 500) || typeof b.ai !== "boolean" ? "fields" : b.state === "exempt" && !str(b.gap, 500) ? "gap" : null,
  },
  "element.remove": { roles: WRITE_ROLES, check: (b) => (optStr(b.reason, 500) ? null : "reason") },
  "fact.attr": { roles: WRITE_ROLES, check: (b) => (!oneOf(b.stance, ["admitted", "denied", "silent", "theirs", "pending", "exempt"]) ? "stance" : !optStr(b.why, 300) || !(b.ours === null || oneOf(b.ours, ["accept", "dispute"])) || typeof b.client !== "boolean" || !strs(b.issues, 20, 80) || typeof b.ai !== "boolean" ? "fields" : null) },
  "risk.set": { roles: WRITE_ROLES, check: (b) => (!oneOf(b.level, ["favorable", "uncertain", "unfavorable"]) ? "level" : !str(b.why, 1000) || !strs(b.factors, 3, 200) || typeof b.confirmed !== "boolean" || typeof b.ai !== "boolean" || !optStr(b.client_text, 1500) ? "fields" : b.confirmed && !b.client_text ? "client_text" : null) },
  // ── 批量同类文书（R-15）：subject = 批次编号；其余四类的 subject = 批次编号/材料编号，一份原件一行
  "batch.set": { roles: WRITE_ROLES, check: (b) => (!str(b.title, 120) ? "title" : b.kind !== "enforcement" ? "kind" : !strs(b.docs, 30, 80) || b.docs.length === 0 ? "docs" : typeof b.active === "boolean" ? null : "active") },
  "batch.read": {
    roles: WRITE_ROLES,
    check: (b) => (typeof b.ok !== "boolean" ? "ok" : !optStr(b.why, 300) || !(b.partial === undefined || typeof b.partial === "boolean") ? "fields" : Array.isArray(b.fields) && b.fields.length <= 160 && b.fields.every((f: any) => str(f?.key, 20) && str(f?.value, 8000) && optStr(f?.quote, 8000)) ? null : "fields"),
  },
  "batch.edit": { roles: WRITE_ROLES, check: (b) => (!str(b.key, 60) ? "key" : !oneOf(b.action, ["set", "keep", "skip", "drop", "clear"]) ? "action" : !optStr(b.value, 8000) || !optStr(b.was, 8000) || !optStr(b.whom, 2000) ? "fields" : b.action === "set" && !str(b.value, 8000) ? "value" : null) },
  // 这一份核对好了：state 是当时那一组值的摘要，之后值变了就不再算数
  "batch.check": { roles: WRITE_ROLES, check: (b) => (str(b.state, 64, 0) ? null : "state") },
  "batch.made": { roles: WRITE_ROLES, check: (b) => (!str(b.artifact_version_id, 80) ? "artifact" : str(b.state, 64) ? null : "state") },
  // ── 对外版导出：记下基准与两种形态，供“与上次导出的对外版比较”
  "export.external": { roles: WRITE_ROLES, check: (b) => (!str(b.sha256, 64) || !oneOf(b.form, ["clean", "redline"]) || !str(b.filename, 300) || !optStr(b.baseline, 80) || !optStr(b.parties_note, 300) ? "fields" : null) },
};

export const WORK_KINDS: readonly string[] = Object.keys(KINDS);

export interface WorkRecordPayload {
  v: typeof WORK_RECORD_V;
  tenant: string;
  matter_id: string;
  kind: string;
  subject_id: string;
  author: string;
  author_device: string;
  seq: number;
  at: string;
  heads: string[];
  body: Record<string, any>;
}

export interface WorkRecord<B = any> {
  record_id: string;
  kind: string;
  subject_id: string;
  author: string;
  author_device: string;
  seq: number;
  at: string;
  held: boolean;
  body: B;
}

const sha256Hex = (s: string): string => createHash("sha256").update(s).digest("hex");
const sigBytes = (id: string): Uint8Array => new TextEncoder().encode(`${WORK_RECORD_V}\n${id}`);

interface Row {
  record_id: string;
  matter_id: string;
  kind: string;
  subject_id: string;
  author_id: string;
  author_device: string;
  seq: number;
  at: string;
  payload: string;
  signature: string;
  author_cert: string;
  held: number;
}

/**
 * 一个事项里计入的记录，按先后排好。资格不通过的（写的人当时不是能写的成员、链事件还没到齐）不返回。
 * 入库时已核过签名，这里只看资格——成员变动之后同一条记录的结论可能变。
 */
export function listRecords<B = any>(deps: FlowDeps, matterId: string, kinds: readonly string[], subjectId?: string): WorkRecord<B>[] {
  const rows = deps.db.all<Row>(
    `SELECT * FROM work_records WHERE matter_id = ? AND kind IN (${kinds.map(() => "?").join(",")})${subjectId !== undefined ? " AND subject_id = ?" : ""} ORDER BY seq, at, record_id`,
    [matterId, ...kinds, ...(subjectId !== undefined ? [subjectId] : [])],
  );
  if (rows.length === 0) return [];
  const view = hasChain(deps.db, matterId) ? chainView(deps, matterId) : null;
  const verdicts = new Map<string, boolean>();
  const top = new Map<string, number>();
  const out: WorkRecord<B>[] = [];
  for (const r of rows) {
    const p = JSON.parse(r.payload) as WorkRecordPayload;
    const roles = KINDS[r.kind]?.roles;
    if (!roles) continue;
    const key = `${r.author_id}|${roles === SIGN_ROLES ? "s" : "w"}|${p.heads.join(",")}|${r.at}`;
    let ok = verdicts.get(key);
    if (ok === undefined) {
      ok = authorized(deps, matterId, view, r.author_id, view && p.heads.length > 0 ? p.heads : null, r.at, roles) === "ok";
      verdicts.set(key, ok);
    }
    if (!ok) continue;
    // 序号跳得过远的不计入：有人把序号顶到上限也冻结不了一个对象
    const sk = `${r.kind.split(".")[0]}|${r.subject_id}`;
    const last = top.get(sk) ?? 0;
    if (r.seq > last + REVIEW_SEQ_STEP_MAX) continue;
    top.set(sk, Math.max(last, r.seq));
    out.push({ record_id: r.record_id, kind: r.kind, subject_id: r.subject_id, author: r.author_id, author_device: r.author_device, seq: r.seq, at: r.at, held: r.held === 1, body: p.body as B });
  }
  return out;
}

/** 每个对象最后一条（同一 kind）。 */
export function latestBySubject<B = any>(records: readonly WorkRecord<B>[]): Map<string, WorkRecord<B>> {
  const m = new Map<string, WorkRecord<B>>();
  for (const r of records) m.set(r.subject_id, r);
  return m;
}

/** 同一类对象（request.* 共用序号）的下一条序号。 */
function nextSeq(deps: FlowDeps, matterId: string, kind: string, subjectId: string): number {
  const family = WORK_KINDS.filter((k) => k.split(".")[0] === kind.split(".")[0]);
  return listRecords(deps, matterId, family, subjectId).reduce((m, r) => Math.max(m, r.seq), 0) + 1;
}

export function checkBody(kind: string, body: unknown): string | null {
  const k = KINDS[kind];
  if (!k) return "kind";
  if (!body || typeof body !== "object" || Array.isArray(body)) return "body";
  return k.check(body);
}

let lastAt = 0;
/** 同一毫秒里写几条也有先后：各处按 at 排序，否则律师说的几句话、几项依据每次显示的次序会变。 */
const nextAt = (): string => new Date((lastAt = Math.max(Date.now(), lastAt + 1))).toISOString();

/** 写一条记录（本机设备签名）；调用方在事务里、已核过权限。 */
export function writeRecord(deps: FlowDeps, r: { matterId: string; kind: string; subjectId: string; author: string; body: Record<string, unknown>; held?: boolean }): WorkRecord {
  const bad = checkBody(r.kind, r.body);
  if (bad) throw new DomainError("validation", `这条记录不完整（${r.kind}：${bad}）`, 400);
  // 后台在跑的（读材料、分析）可能在事项删除之后才写：密钥已销毁，不能再留下新的内容
  if (deps.db.get(`SELECT 1 AS x FROM matters WHERE matter_id = ? AND lifecycle = 'purged'`, [r.matterId])) throw new DomainError("conflict", "这个事项已删除", 409, { reason: "matter_purged" });
  const p: WorkRecordPayload = {
    v: WORK_RECORD_V,
    tenant: deps.tenantId,
    matter_id: r.matterId,
    kind: r.kind,
    subject_id: r.subjectId,
    author: r.author,
    author_device: deps.keyctx.device.deviceId,
    seq: nextSeq(deps, r.matterId, r.kind, r.subjectId),
    at: nextAt(),
    heads: headsNow(deps, r.matterId),
    body: JSON.parse(JSON.stringify(r.body)) as Record<string, any>,
  };
  const payload = canonicalJson(p);
  if (Buffer.byteLength(payload) > WORK_RECORD_MAX_BYTES) throw new DomainError("validation", "这条记录太长了", 413);
  const id = sha256Hex(payload);
  deps.db.run(
    `INSERT INTO work_records (record_id, tenant_id, matter_id, kind, subject_id, author_id, author_device, seq, at, payload, signature, author_cert, held, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, p.tenant, p.matter_id, p.kind, p.subject_id, p.author, p.author_device, p.seq, p.at, payload, deps.keyctx.device.signer.signSync(sigBytes(id)), JSON.stringify(deps.keyctx.device.cert), r.held ? 1 : 0, p.at],
  );
  return { record_id: id, kind: p.kind, subject_id: p.subject_id, author: p.author, author_device: p.author_device, seq: p.seq, at: p.at, held: r.held === true, body: p.body };
}

/** 结构、编号、证书与签名（不看资格；资格依赖成员链，读的时候再判）。 */
export function verifyRecordRow(deps: FlowDeps, row: Record<string, unknown>): { ok: true; p: WorkRecordPayload } | { ok: false; why: string } {
  if (typeof row.payload !== "string" || Buffer.byteLength(row.payload) > WORK_RECORD_MAX_BYTES) return { ok: false, why: "payload" };
  let p: WorkRecordPayload;
  try {
    p = JSON.parse(row.payload) as WorkRecordPayload;
  } catch {
    return { ok: false, why: "payload" };
  }
  if (p?.v !== WORK_RECORD_V) return { ok: false, why: "payload" };
  if (p.tenant !== deps.tenantId) return { ok: false, why: "tenant" };
  if (canonicalJson(p) !== row.payload || sha256Hex(row.payload) !== row.record_id) return { ok: false, why: "record_id" };
  if (!Number.isSafeInteger(p.seq) || p.seq < 1 || p.seq > REVIEW_SEQ_MAX || !Array.isArray(p.heads) || p.heads.length > 64 || !Number.isFinite(Date.parse(p.at)) || !str(p.subject_id, 200)) return { ok: false, why: "shape" };
  const bad = checkBody(p.kind, p.body);
  if (bad) return { ok: false, why: `body:${bad}` };
  const cols: [string, unknown][] = [["tenant_id", p.tenant], ["matter_id", p.matter_id], ["kind", p.kind], ["subject_id", p.subject_id], ["author_id", p.author], ["author_device", p.author_device], ["seq", p.seq], ["at", p.at]];
  if (cols.some(([c, v]) => row[c] !== v)) return { ok: false, why: "columns" };
  const cert = certOk(deps, row.author_cert, p.author_device, p.author);
  if (!cert) return { ok: false, why: "cert" };
  if (typeof row.signature !== "string" || !verifyBytes(cert.signPublicKeyPem, sigBytes(String(row.record_id)), row.signature)) return { ok: false, why: "signature" };
  if (revokedBefore(deps.db, p.author_device, p.at)) return { ok: false, why: "revoked" };
  return { ok: true, p };
}

/** 导出：团队事项段附上这张表（held 的不发；held 不上线）。 */
export function collectWorkRecords(db: KernelDb, matterId: string, w: string, push: (t: string, pk: string, row: Record<string, unknown>) => void): void {
  for (const r of db.all<Record<string, unknown>>(`SELECT * FROM work_records WHERE matter_id = ? AND held = 0 AND created_at > ? ORDER BY created_at`, [matterId, w])) {
    const { held: _h, ...row } = r;
    push(WORK_RECORD_TABLE, String(r.record_id), row);
  }
}

/** 摄取：验不过的拒收并记警告；收下的进本机，当前状态读的时候再算。 */
export function applyWorkRecord(deps: FlowDeps, r: SyncRow, ctx: { matterId: string; warnings: string[] }): boolean {
  const row = r.row as Record<string, unknown>;
  const reject = (why: string): boolean => {
    ctx.warnings.push(`work_record_rejected:${String(r.pk).slice(0, 60)}（${why}）`);
    return false;
  };
  if (row.matter_id !== ctx.matterId) return reject("不属于本段事项");
  const v = verifyRecordRow(deps, row);
  if (!v.ok) return reject(v.why);
  if (fromFuture(v.p.at)) return reject("写入时刻晚于本机时钟 5 分钟以上");
  return (
    deps.db.run(
      `INSERT OR IGNORE INTO work_records (record_id, tenant_id, matter_id, kind, subject_id, author_id, author_device, seq, at, payload, signature, author_cert, held, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?)`,
      [row.record_id, v.p.tenant, v.p.matter_id, v.p.kind, v.p.subject_id, v.p.author, v.p.author_device, v.p.seq, v.p.at, row.payload, row.signature, row.author_cert, typeof row.created_at === "string" ? row.created_at : v.p.at],
    ).changes > 0
  );
}

/** 导入者确认外部批注：从此随同步发给同事（水位按 created_at，所以一并更新）。 */
export function releaseHeld(db: KernelDb, matterId: string, recordIds: readonly string[]): number {
  let n = 0;
  for (const id of recordIds) n += db.run(`UPDATE work_records SET held = 0, created_at = ? WHERE record_id = ? AND matter_id = ? AND held = 1`, [new Date().toISOString(), id, matterId]).changes;
  return n;
}

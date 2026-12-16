/**
 * 事项里随时说一句话（V55 恢复第 3 项后半）：律师在哪一页说的，就把那一页正在看的东西带给助手；说过的话和做过的任务按时间合在“记录”里。
 *
 * - 带上的内容由内核按编号取、核对是不是本事项的，再写成一段文字；界面只报“在看哪一项”，不传正文。
 * - 同一件事接着说沿用原来的会话：接哪一件由内核给（本人发起、在这台电脑上、已经做完、引擎会话还在）。
 * - 不另设助手：发起仍走 runs.start，按意见改文书仍走 requests.run。
 */
import { DomainError, validation } from "@zr-legal/domain";
import type { Identity } from "../identity.ts";
import type { BlobStore } from "../blobs.ts";
import type { FlowDeps } from "./review-flow.ts";
import type { AiBlock } from "./ai-block.ts";
import type { BoardRow } from "./deadline-board.ts";
import { issueLine, listIssues } from "./matter-record.ts";
import { localRunSql, runIsLocal } from "./run-ownership.ts";
import { withFileVersions } from "./artifact-lineage.ts";
import { LIVE_ARTIFACT } from "./attempt-supersede.ts";

type Handler = (p: any, id: Identity) => unknown;

export const VIEWING_KINDS = ["artifact", "document", "issue", "issues", "service", "deadlines"] as const;
export type ViewingKind = (typeof VIEWING_KINDS)[number];
export interface Viewing {
  kind: ViewingKind;
  id: string | null;
  /** 界面上的小标签：第 2 项争点、《答辩状》…… */
  label: string;
  /** 给助手的一段（原文形态，出站前照常换代号） */
  text: string;
}

export interface MatterAskDeps {
  flowOf: (id: Identity) => FlowDeps;
  blobs: BlobStore;
  deviceId: string;
  restore: ((matterId: string, text: string) => { text: string }) | null;
  requireMatterAccess: (matterId: string, id: Identity) => void;
  nameOf: (userId: string, tenantId: string) => string | null;
  aiBlock: (matterId: string) => AiBlock | null;
  /** 期限一览；还等本人独立填一遍的那些不带（看到了就不算独立核对） */
  deadlines: (matterId: string, id: Identity) => BoardRow[];
}

const ISSUE_HEAD: Readonly<Record<string, string>> = { ours: "我方主张", opponent: "对方主张", procedural: "程序性事项", court: "法庭归纳的焦点" };
const name = (f: string): string => f.replace(/\.[A-Za-z0-9]{1,8}$/, "");
const dueLine = (r: BoardRow): string => `${r.name}：${r.due ?? "日期未定"}${r.basis ? `（${r.basis}）` : ""}`;

/** 律师正在看的那一项。编号不是本事项的一律当没有，明确拒绝。 */
/** 小标签按类分开数：和页面顶上“对方主张 11 项”对得上。 */
const ISSUE_COUNT: readonly (readonly [string, string])[] = [["court", "项法庭焦点"], ["opponent", "项对方主张"], ["ours", "项我方论点"], ["procedural", "项程序性事项"]];
const askIssuesLabel = (all: readonly { type: string }[]): string => ISSUE_COUNT.flatMap(([t, w]) => ((n) => (n > 0 ? [`${n} ${w}`] : []))(all.filter((i) => i.type === t).length)).join("、");

export function viewingOf(d: MatterAskDeps, matterId: string, v: unknown, id: Identity): Viewing | null {
  if (v === undefined || v === null) return null;
  const { kind, id: raw } = v as { kind?: unknown; id?: unknown };
  if (typeof v !== "object" || !VIEWING_KINDS.includes(kind as ViewingKind)) throw validation("不认识当前页面的内容");
  const deps = d.flowOf(id);
  const key = typeof raw === "string" && raw ? raw : null;
  const gone = (): never => {
    throw new DomainError("not_found", "当前页面的内容已经不在这个事项里，请刷新后再试", 404);
  };
  const real = (t: string): string => (d.restore ? d.restore(matterId, t).text : t);
  if (kind === "artifact") {
    const a = deps.db.get<{ filename: string; run_id: string | null }>(`SELECT filename, run_id FROM artifact_versions WHERE artifact_version_id = ? AND matter_id = ? AND status NOT IN ('superseded','blocked')`, [key, matterId]) ?? gone();
    const f = real(a.filename);
    return { kind, id: key, label: `《${name(f)}》`, text: `律师正在看成果《${f}》（成果编号 ${key}）。律师说“这份”“这一稿”指的就是它。` };
  }
  if (kind === "document") {
    const x = deps.db.get<{ filename: string }>(`SELECT filename FROM document_versions WHERE document_version_id = ? AND matter_id = ?`, [key, matterId]) ?? gone();
    return { kind, id: key, label: `《${name(x.filename)}》`, text: `律师刚看过材料《${x.filename}》。律师说“这份材料”指的就是它。` };
  }
  if (kind === "issue" || kind === "issues") {
    const all = listIssues(deps, matterId);
    if (kind === "issue") {
      const i = all.find((x) => x.issue_id === key) ?? gone();
      return { kind, id: key, label: `${ISSUE_HEAD[i.type]}第 ${i.order} 项`, text: `律师正在看${ISSUE_HEAD[i.type]}：${issueLine(i)}${i.quote ? `\n出处原文：“${i.quote.slice(0, 300)}”` : ""}\n律师说“这一项”指的就是它。` };
    }
    if (all.length === 0) return null;
    const lines = Object.entries(ISSUE_HEAD).flatMap(([t, h]) => {
      const xs = all.filter((i) => i.type === t);
      return xs.length > 0 ? [`${h}：`, ...xs.slice(0, 30).map(issueLine)] : [];
    });
    return { kind, id: null, label: askIssuesLabel(all), text: `律师正在看本事项的争点：\n${lines.join("\n")}`.slice(0, 6000) };
  }
  // 还等本人独立填一遍的：日期不能从这里漏出去，否则那次核对就不独立了
  const rows = d.deadlines(matterId, id).filter((r) => !r.blind);
  if (kind === "service") {
    const mine = rows.filter((r) => r.service_id === key || r.deadline_id === key);
    // 这一次送达还等本人独立填：不带日期，也不说破
    if (mine.length === 0) return null;
    return { kind, id: key, label: mine.length === 1 ? mine[0]!.name : `${mine.length} 个期限`, text: `律师正在看这几个期限：\n${mine.map(dueLine).join("\n")}` };
  }
  const open = rows.filter((r) => r.status === "open");
  return open.length === 0 ? null : { kind: "deadlines", id: null, label: `${open.length} 个期限`, text: `律师正在看本事项的期限：\n${open.slice(0, 30).map(dueLine).join("\n")}` };
}

/** 发起任务时写进提示的一段。 */
export const viewingLine = (v: Viewing | null | undefined): string => (v?.text ? `【律师说这句话时正在看】${v.text}\n` : "");

// ─── 记录 ───

export interface TimelineFile {
  artifact_version_id: string;
  title: string;
  filename: string;
  kind: string;
  version: number;
  latest: boolean;
}
export interface TimelineTurn {
  kind: "run" | "edit";
  id: string;
  at: string;
  /** 律师说的话；从方法卡片发起的是方法名 */
  ask: string;
  title: string | null;
  status: string;
  by: string | null;
  mine: boolean;
  /** 在别的电脑上发起的（只读） */
  foreign: boolean;
  scenario: string | null;
  reply: string | null;
  files: TimelineFile[];
  artifact_version_id: string | null;
}
export interface TimelineThread {
  id: string;
  title: string;
  last_at: string;
  turns: TimelineTurn[];
  /** 可以接着说：接在哪一次后面、沿用哪些材料 */
  follow: { run_id: string; document_version_ids: string[] } | null;
}

interface RunLite {
  run_id: string;
  scenario: string;
  status: string;
  created_by: string;
  created_at: string;
  input_snapshot: string | null;
}

const json = (s: string | null): any => {
  try {
    return JSON.parse(s ?? "{}") ?? {};
  } catch {
    return {};
  }
};

/** 答复开头几句：去掉标记，给记录里的一行用。纯函数。 */
export function replyExcerpt(md: string, max = 160): string {
  const t = md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]{1,3}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

const RUNS_MAX = 300;
const replies = new Map<string, string | null>();

function reusedOf(db: FlowDeps["db"], matterId: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const r of db.all<{ run_id: string; artifact: string | null }>(`SELECT e.run_id, json_extract(CASE WHEN json_valid(e.payload) THEN e.payload ELSE '{}' END, '$.artifact_version_id') AS artifact FROM run_events e JOIN runs r ON r.run_id = e.run_id WHERE r.matter_id = ? AND e.type = 'artifact.reused'`, [matterId])) if (r.artifact) out.set(r.run_id, (out.get(r.run_id) ?? new Set()).add(r.artifact));
  return out;
}

export function timeline(d: MatterAskDeps, matterId: string, id: Identity, o: { limit?: number } = {}): { threads: TimelineThread[]; more: boolean } {
  const deps = d.flowOf(id);
  const { db } = deps;
  const real = (t: string): string => (d.restore ? d.restore(matterId, t).text : t);
  const runs = db.all<RunLite>(`SELECT run_id, scenario, status, created_by, created_at, input_snapshot FROM runs WHERE matter_id = ? ORDER BY created_at DESC LIMIT ?`, [matterId, RUNS_MAX + 1]);
  const cut = runs.length > RUNS_MAX;
  const rows = runs.slice(0, RUNS_MAX).reverse();
  const arts = withFileVersions(
    db,
    matterId,
    db.all<{ artifact_version_id: string; run_id: string | null; kind: string; audience: string; version: number; lineage: string | null; filename: string; storage_uri: string; created_at: string; saved_by: string | null; system: number | null }>(
      `SELECT artifact_version_id, run_id, kind, audience, version, lineage, filename, storage_uri, created_at, json_extract(CASE WHEN json_valid(manifest) THEN manifest ELSE '{}' END, '$.saved_by') AS saved_by, json_extract(CASE WHEN json_valid(manifest) THEN manifest ELSE '{}' END, '$.system_generated') AS system FROM artifact_versions WHERE matter_id = ? AND status NOT IN ('superseded') ORDER BY created_at`,
      [matterId],
    ),
  );
  // 产出与以前某次逐字相同的不另登记一版，只记“沿用”：这一轮同样算它交了
  const reused = reusedOf(db, matterId);
  const own = (a: { run_id: string | null; artifact_version_id: string }, runId: string): boolean => a.run_id === runId || (reused.get(runId)?.has(a.artifact_version_id) ?? false);
  const replyOf = (runId: string): string | null => {
    const mine = arts.filter((x) => own(x, runId) && x.kind.startsWith("a1_agent_draft"));
    const a = mine.filter((x) => x.run_id === runId).pop() ?? mine.pop();
    if (!a) return null;
    if (!replies.has(a.artifact_version_id)) {
      let t: string | null = null;
      try {
        t = replyExcerpt(d.blobs.read(a.storage_uri).toString("utf8"));
      } catch {
        return null;
      }
      if (replies.size > 2000) replies.clear();
      replies.set(a.artifact_version_id, t);
    }
    const t = replies.get(a.artifact_version_id);
    return t ? real(t) : null;
  };
  const filesOf = (runId: string): TimelineFile[] => {
    // 一次里同一份文件出过几稿的，只列最后一稿；律师之后改出来的另算在“修改”里
    const last = new Map<string, TimelineFile>();
    for (const a of arts)
      if (own(a, runId) && !a.saved_by && !a.kind.startsWith("a1_agent_draft") && !a.system) last.set(`${a.kind}|${a.filename}`, { artifact_version_id: a.artifact_version_id, title: name(real(a.filename)), filename: real(a.filename), kind: a.kind, version: a.version, latest: a.is_latest });
    return [...last.values()];
  };
  const who = (u: string): string | null => d.nameOf(u, id.tenantId);
  const root = new Map<string, string>();
  const threads = new Map<string, TimelineThread>();
  const snaps = new Map(rows.map((r) => [r.run_id, json(r.input_snapshot)]));
  for (const r of rows) {
    const s = snaps.get(r.run_id);
    const prev = typeof s.followup_of === "string" ? s.followup_of : null;
    const key = (prev && root.get(prev)) || r.run_id;
    root.set(r.run_id, key);
    const ask = String(s.goal ?? "").trim();
    const title = typeof s.title === "string" && s.title ? s.title : null;
    const turn: TimelineTurn = { kind: "run", id: r.run_id, at: r.created_at, ask: (title && !prev ? title : ask || title || "").slice(0, 400), title, status: r.status, by: r.created_by === id.userId ? null : who(r.created_by), mine: r.created_by === id.userId, foreign: !runIsLocal(db, r.run_id, d.deviceId), scenario: r.scenario, reply: replyOf(r.run_id), files: filesOf(r.run_id), artifact_version_id: null };
    const t: TimelineThread = threads.get(key) ?? { id: key, title: (title ?? ask.replace(/\s+/g, " ").slice(0, 40)) || "任务", last_at: r.created_at, turns: [], follow: null };
    t.turns.push(turn);
    t.last_at = r.created_at;
    threads.set(key, t);
  }
  for (const t of threads.values()) {
    const last = t.turns[t.turns.length - 1]!;
    if (last.scenario !== "a1.agent_task" || !last.mine || last.foreign || !["succeeded", "partial"].includes(last.status)) continue;
    const ev = db.get<{ payload: string }>(`SELECT payload FROM run_events WHERE run_id = ? AND type = 'agent.started' ORDER BY event_id DESC LIMIT 1`, [last.id]);
    if (typeof json(ev?.payload ?? null).session_id !== "string") continue;
    const docs = snaps.get(last.id)?.document_version_ids;
    t.follow = { run_id: last.id, document_version_ids: Array.isArray(docs) ? docs.map(String) : [] };
  }
  // 在文书上按意见改：一次修改是一轮，意见原话与结果取自意见的状态记录（这些任务只在发起的那台电脑上有）
  const edits = db.all<{ task_id: string; user_id: string; subject_id: string | null; status: string; created_at: string; finished_at: string | null }>(`SELECT task_id, user_id, subject_id, status, created_at, finished_at FROM short_tasks WHERE matter_id = ? AND kind = 'edit' ORDER BY created_at DESC LIMIT 200`, [matterId]);
  const recs = edits.length > 0 ? db.all<{ subject_id: string; author: string; at: string; payload: string; kind: string }>(`SELECT subject_id, author_id AS author, at, payload, kind FROM work_records WHERE matter_id = ? AND kind IN ('request.add','request.status')`, [matterId]) : [];
  const asked = new Map(recs.filter((r) => r.kind === "request.add").map((r) => [r.subject_id, json(r.payload).body as { text?: string }]));
  for (const e of edits) {
    const a = arts.find((x) => x.artifact_version_id === e.subject_id);
    if (!a) continue;
    const end = e.finished_at ?? "9999";
    const mine = recs.filter((r) => r.kind === "request.status" && r.author === e.user_id && r.at >= e.created_at && r.at <= end);
    const said = [...new Set(mine.map((r) => asked.get(r.subject_id)?.text?.trim()).filter((x): x is string => !!x))];
    const done = mine.filter((r) => json(r.payload).body?.status === "done").length;
    const file = real(a.filename);
    const after = arts.find((x) => x.saved_by && x.lineage === a.lineage && x.kind === a.kind && x.created_at >= e.created_at && x.created_at <= (e.finished_at ? new Date(Date.parse(e.finished_at) + 60_000).toISOString() : end));
    threads.set(e.task_id, {
      id: e.task_id,
      title: `修改《${name(file)}》`,
      last_at: e.created_at,
      follow: null,
      turns: [{ kind: "edit", id: e.task_id, at: e.created_at, ask: said.join("；").slice(0, 400) || "按意见修改", title: null, status: e.status === "done" ? "succeeded" : e.status === "stopped" ? "cancelled" : e.status, by: e.user_id === id.userId ? null : who(e.user_id), mine: e.user_id === id.userId, foreign: false, scenario: null, reply: mine.length > 0 ? `处理了 ${mine.length} 条意见，改了 ${done} 条` : null, files: after ? [{ artifact_version_id: after.artifact_version_id, title: name(real(after.filename)), filename: real(after.filename), kind: after.kind, version: after.version, latest: after.is_latest }] : [], artifact_version_id: a.artifact_version_id }],
    });
  }
  const all = [...threads.values()].sort((a, b) => (a.last_at < b.last_at ? 1 : -1));
  const limit = Math.min(Math.max(Number(o.limit) || 40, 1), RUNS_MAX);
  return { threads: all.slice(0, limit), more: all.length > limit || cut };
}

/** 一件事里每一轮的完整答复（抽屉里看）；过长的截断，全文在执行页。 */
export function threadOf(d: MatterAskDeps, matterId: string, runId: string, id: Identity): TimelineThread | null {
  const { db } = d.flowOf(id);
  const t = timeline(d, matterId, id, { limit: RUNS_MAX }).threads.find((x) => x.turns.some((y) => y.kind === "run" && y.id === runId));
  if (!t) return null;
  const reused = reusedOf(db, matterId);
  const turns = t.turns.map((x) => {
    const kinds = `matter_id = ? AND kind IN ('a1_agent_draft','a1_agent_draft_partial') AND ${LIVE_ARTIFACT} ORDER BY created_at DESC, version DESC LIMIT 1`;
    const again = [...(reused.get(x.id) ?? [])];
    const a =
      db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE run_id = ? AND ${kinds}`, [x.id, matterId]) ??
      (again.length > 0 ? db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE artifact_version_id IN (${again.map(() => "?").join(",")}) AND ${kinds}`, [...again, matterId]) : undefined);
    if (!a) return x;
    try {
      const full = d.blobs.read(a.storage_uri).toString("utf8");
      const md = d.restore ? d.restore(matterId, full).text : full;
      return { ...x, reply: md.length > 8000 ? `${md.slice(0, 8000)}…` : md };
    } catch {
      return x;
    }
  });
  return { ...t, turns };
}

export function createMatterAskApi(d: MatterAskDeps): Record<string, Handler> {
  const mat = (p: any, id: Identity): string => {
    const mid = String(p?.matter_id ?? "");
    d.requireMatterAccess(mid, id);
    return mid;
  };
  return {
    "matter.timeline": (p, id) => timeline(d, mat(p, id), id, { limit: p?.limit }),
    "matter.thread": (p, id) => ({ thread: threadOf(d, mat(p, id), String(p?.run_id ?? ""), id) }),
    /** 输入框要的：正在看的那一项、接着哪一件说、有没有在进行的任务、AI 能不能用。 */
    "matter.ask_context": (p, id) => {
      const mid = mat(p, id);
      const { db } = d.flowOf(id);
      let viewing: Viewing | null = null;
      try {
        viewing = viewingOf(d, mid, p?.viewing ?? null, id);
      } catch {
        // 页面上的那一项刚被删掉：不带就是了，不拦律师说话
      }
      const threads = timeline(d, mid, id, { limit: 60 }).threads;
      // 正在看某份成果时，接的是写出它的那一件；否则接最近的一件
      const from = viewing?.kind === "artifact" ? db.get<{ run_id: string | null }>(`SELECT run_id FROM artifact_versions WHERE artifact_version_id = ?`, [viewing.id])?.run_id : null;
      const pick = (from ? threads.find((t) => t.turns.some((x) => x.id === from)) : null) ?? threads.find((t) => t.turns[0]!.kind === "run" && t.turns.some((x) => x.mine && x.scenario === "a1.agent_task"));
      const live = db.get<{ run_id: string; status: string }>(`SELECT r.run_id, r.status FROM runs r WHERE r.matter_id = ? AND r.scenario = 'a1.agent_task' AND r.status IN ('queued','running','recovering','waiting_input','waiting_approval','budget_paused') AND ${localRunSql("r")} ORDER BY r.created_at DESC LIMIT 1`, [mid, d.deviceId]);
      return {
        viewing: viewing ? { kind: viewing.kind, id: viewing.id, label: viewing.label } : null,
        follow: pick?.follow ? { ...pick.follow, title: pick.title } : null,
        live: live ?? null,
        ai_block: d.aiBlock(mid),
      };
    },
  };
}

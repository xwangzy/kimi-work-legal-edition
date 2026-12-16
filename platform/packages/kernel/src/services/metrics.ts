/**
 * 度量（V55 §9.2 M、§12.3）：律师在产品里花在一份文书上的时间、系统拦过几处、这份文书最后怎样。
 * 只写本机账本，不同步、不上报。律师在“用量”页自己看、自己导出；导出的表只有数值、类别与周次，没有事项名称、编号、文件名和任何文字。
 *
 * 一份文书 = 第一次产出它的那个任务。之后在同一份文书上的重做、修改算轮次，不算新任务。
 * 时间归到哪一份：先看那个页面打开的是谁（任务、成果）；争点、事实页没有具体对象，归到他在这个事项里当时正在写的那份诉讼文书。
 */
import { createXlsx, type SheetSpec } from "@zr-legal/docx-engine";
import { DomainError } from "@zr-legal/domain";
import type { KernelDb } from "../db.ts";
import { nameTells } from "./doc-type.ts";
import { docTypeOf, LITIGATION_DOCS, type CheckFinding } from "./delivery-checks.ts";
import type { RunLedger } from "./run-ledger.ts";
import { localRunSql } from "./run-ownership.ts";

export const TIME_PAGES = ["run", "doc", "issues", "facts", "evidence", "elements", "risk", "signoff", "signoff_own", "export"] as const;
export type TimePage = (typeof TIME_PAGES)[number];
const SESSION_RE = /^wt_[A-Za-z0-9_-]{16,40}$/;
/** 没写出成品的任务按用的方法认是不是诉讼文书（否则没写成的那些不会算进放弃里）。 */
const LITIGATION_SKILLS: ReadonlySet<string> = new Set(["defense-draft", "pleading-draft", "agency-statement", "appeal-draft", "arbitration-application", "labor-arbitration-draft", "cross-exam-opinion"]);
/** 发起后多久没有签发也没有导出算放弃。 */
export const ABANDON_DAYS = 7;

export interface MetricsDeps {
  db: KernelDb;
  selfDevice: string;
  now?: () => number;
}
export interface TimeInput {
  session_id: unknown;
  page: unknown;
  seconds: unknown;
  matter_id?: unknown;
  run_id?: unknown;
  artifact_version_id?: unknown;
}

/** 一段操作时间（界面每半分钟报一次累计值，只增不减；事项由对象推出来，访问权由调用方核对）。 */
export function matterOfSubject(db: KernelDb, p: TimeInput): { matterId: string; subject: string | null } | null {
  if (typeof p.artifact_version_id === "string") {
    const r = db.get<{ matter_id: string }>(`SELECT matter_id FROM artifact_versions WHERE artifact_version_id = ?`, [p.artifact_version_id]);
    return r ? { matterId: r.matter_id, subject: p.artifact_version_id } : null;
  }
  if (typeof p.run_id === "string") {
    const r = db.get<{ matter_id: string }>(`SELECT matter_id FROM runs WHERE run_id = ?`, [p.run_id]);
    return r ? { matterId: r.matter_id, subject: p.run_id } : null;
  }
  return typeof p.matter_id === "string" && db.get(`SELECT 1 AS x FROM matters WHERE matter_id = ?`, [p.matter_id]) ? { matterId: p.matter_id, subject: null } : null;
}

export function addTime(d: MetricsDeps, who: { tenantId: string; userId: string }, p: TimeInput, at: { matterId: string; subject: string | null }): void {
  if (typeof p.session_id !== "string" || !SESSION_RE.test(p.session_id) || !(TIME_PAGES as readonly unknown[]).includes(p.page)) throw new DomainError("validation", "计时格式不对", 400);
  const s = Number(p.seconds);
  if (!Number.isSafeInteger(s) || s < 0) throw new DomainError("validation", "计时格式不对", 400);
  const now = d.now?.() ?? Date.now();
  const iso = new Date(now).toISOString();
  const old = d.db.get<{ user_id: string; started_at: string; seconds: number }>(`SELECT user_id, started_at, seconds FROM work_time WHERE session_id = ?`, [p.session_id]);
  if (old && old.user_id !== who.userId) throw new DomainError("validation", "计时格式不对", 400);
  // 累计值不可能超过从开始到现在的时间（界面出错或时钟被拨时不虚增）
  const started = old ? Date.parse(old.started_at) : now - Math.min(s, 120) * 1000;
  const capped = Math.min(s, 43_200, Math.max(0, Math.ceil((now - started) / 1000)) + 5);
  if (capped === 0 && !old) return;
  d.db.run(
    `INSERT INTO work_time (session_id, tenant_id, user_id, matter_id, page, subject_id, started_at, seconds, updated_at) VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(session_id) DO UPDATE SET seconds = MAX(work_time.seconds, excluded.seconds), updated_at = excluded.updated_at`,
    [p.session_id, who.tenantId, who.userId, at.matterId, p.page as string, at.subject, new Date(started).toISOString(), capped, iso],
  );
}

const lineageKey = (a: { lineage: string | null; artifact_version_id: string }): string => a.lineage ?? a.artifact_version_id;

/** 签发页算出来的拦截：同一份文书的同一处只记一次。 */
export function noteHits(db: KernelDb, art: { matter_id: string; lineage: string | null; artifact_version_id: string }, findings: readonly Pick<CheckFinding, "item" | "kind" | "inferred">[]): void {
  const at = new Date().toISOString();
  for (const f of findings) db.run(`INSERT OR IGNORE INTO check_hits (matter_id, lineage, item, kind, inferred, first_at) VALUES (?,?,?,?,?,?)`, [art.matter_id, lineageKey(art), f.item, f.kind, inferredKind(f), at]);
}

export function setOutside(d: MetricsDeps, userId: string, art: { matter_id: string; lineage: string | null; artifact_version_id: string }, minutes: unknown): void {
  const m = Number(minutes);
  if (!Number.isSafeInteger(m) || m < 0 || m > 6000) throw new DomainError("validation", "产品外的时间填分钟数，0 到 6000", 422);
  d.db.run(`INSERT INTO outside_minutes (matter_id, lineage, user_id, minutes, at) VALUES (?,?,?,?,?) ON CONFLICT(matter_id, lineage, user_id) DO UPDATE SET minutes = excluded.minutes, at = excluded.at`, [art.matter_id, lineageKey(art), userId, m, new Date(d.now?.() ?? Date.now()).toISOString()]);
}

export type Outcome = "external" | "signed" | "abandoned" | "open";
export const OUTCOME_LABEL: Readonly<Record<Outcome, string>> = { external: "导出了对外版", signed: "签发到内部版", abandoned: "发起后 7 天没有结果", open: "还在做" };
export const HIT_LABEL: Readonly<Record<string, string>> = { admission: "承认类用词", partial_number: "部分承认的数额", placeholder: "没定回应的项", decided_not_written: "定了没写进稿子", no_response: "定了但稿中找不到回应", procedural: "程序性事项没定", cross_exam: "质证意见缺项" };
/** 靠推断对上的拦截（没有记录、按相似度猜的）：拦错的多半在这里，单列。 */
const inferredKind = (f: Pick<CheckFinding, "kind" | "inferred">): number => (f.inferred || f.kind === "no_response" ? 1 : 0);

export interface TaskMetrics {
  /** 只在本机界面上用来点开，不进导出表。 */
  matter_id: string;
  run_id: string;
  title: string;
  started_at: string;
  litigation: boolean;
  outcome: Outcome;
  /** 到终点为止，有操作的分钟数 */
  minutes: number;
  by_page: Record<TimePage, number>;
  outside: number | null;
  rounds: number;
  word_rounds: number;
  /** 发起到第一份成品的经过时间 */
  first_draft_minutes: number | null;
  hits: number;
  false_hits: number;
  inferred_hits: number;
  hit_kinds: Record<string, number>;
}

interface ArtLite { artifact_version_id: string; run_id: string | null; lineage: string | null; filename: string; created_at: string; version: number; tool: string | null }

export function taskMetrics(d: MetricsDeps, who: { tenantId: string; userId: string }, o: { since?: string } = {}): TaskMetrics[] {
  const { db } = d;
  const now = d.now?.() ?? Date.now();
  const since = o.since ?? new Date(now - 180 * 86_400_000).toISOString();
  const runs = db.all<{ run_id: string; matter_id: string; created_at: string; status: string; skill: string | null; title: string }>(
    `SELECT r.run_id, r.matter_id, r.created_at, r.status, json_extract(r.input_snapshot, '$.skill') AS skill, m.title FROM runs r JOIN matters m ON m.matter_id = r.matter_id
      WHERE r.tenant_id = ? AND r.created_by = ? AND r.created_at >= ? AND ${localRunSql("r")} AND r.idempotency_key NOT LIKE 'sample-%'
        AND NOT EXISTS (SELECT 1 FROM sample_matters s WHERE s.matter_id = r.matter_id)
        AND EXISTS (SELECT 1 FROM open_matter_members mm WHERE mm.matter_id = r.matter_id AND mm.user_id = r.created_by) ORDER BY r.created_at`,
    [who.tenantId, who.userId, since, d.selfDevice],
  );
  const arts = new Map<string, ArtLite[]>();
  const artsOf = (m: string): ArtLite[] => {
    let v = arts.get(m);
    if (!v) arts.set(m, (v = db.all<ArtLite>(`SELECT artifact_version_id, run_id, lineage, filename, created_at, version, json_extract(manifest, '$.saved_by') AS tool FROM artifact_versions WHERE matter_id = ? AND audience = 'internal' AND LOWER(filename) LIKE '%.docx' ORDER BY created_at, version`, [m])));
    return v;
  };
  const tasks: { run: (typeof runs)[number]; arts: ArtLite[]; lineages: Set<string>; litigation: boolean }[] = [];
  for (const run of runs) {
    const all = artsOf(run.matter_id);
    const own = all.filter((a) => a.run_id === run.run_id);
    // 只出过别人（更早任务）那份文书的新版本：算那一份的一轮，不算新任务
    const fresh = own.filter((a) => all.find((x) => lineageKey(x) === lineageKey(a))!.run_id === run.run_id);
    if (own.length > 0 && fresh.length === 0) continue;
    const lineages = new Set(fresh.map(lineageKey));
    const main = fresh.find((a) => LITIGATION_DOCS.has(docTypeOf(a.filename))) ?? fresh[0];
    tasks.push({ run, arts: all.filter((a) => lineages.has(lineageKey(a))), lineages, litigation: main && nameTells(main.filename) ? LITIGATION_DOCS.has(docTypeOf(main.filename)) : LITIGATION_SKILLS.has(run.skill ?? "") });
  }
  const endOf = (t: (typeof tasks)[number]): { exported: string | null; signed: string | null } => {
    const ids = t.arts.map((a) => a.artifact_version_id);
    if (ids.length === 0) return { exported: null, signed: null };
    const q = ids.map(() => "?").join(",");
    return {
      exported: db.get<{ at: string | null }>(`SELECT MIN(at) AS at FROM work_records WHERE matter_id = ? AND kind = 'export.external' AND subject_id IN (${q})`, [t.run.matter_id, ...ids])?.at ?? null,
      signed: db.get<{ at: string | null }>(`SELECT MIN(created_at) AS at FROM approvals WHERE decision = 'approved' AND artifact_version_id IN (${q})`, ids)?.at ?? null,
    };
  };
  const ends = new Map(tasks.map((t) => [t, endOf(t)]));
  const endMs = (t: (typeof tasks)[number]): number => Date.parse(ends.get(t)!.exported ?? ends.get(t)!.signed ?? "") || Infinity;
  /** 争点、事实页没有具体对象：归到他当时正在写的那份诉讼文书；还没发起的（先定争点再开始写）归到接下来一天内发起的那一份。 */
  const ownerOf = (same: typeof tasks, at: number): (typeof tasks)[number] | undefined => {
    const lit = same.filter((x) => x.litigation);
    const begun = (x: (typeof tasks)[number]): number => Date.parse(x.run.created_at);
    return lit.filter((x) => begun(x) <= at && endMs(x) > at).at(-1) ?? lit.find((x) => begun(x) > at && begun(x) - at < 86_400_000) ?? same.filter((x) => begun(x) <= at).at(-1);
  };
  const bySubject = (t: (typeof tasks)[number], s: string): boolean => s === t.run.run_id || t.arts.some((a) => a.artifact_version_id === s);
  const time = new Map<string, { page: TimePage; subject_id: string | null; started_at: string; seconds: number }[]>();
  const out: TaskMetrics[] = [];
  for (const t of tasks) {
    const M = t.run.matter_id;
    if (!time.has(M)) time.set(M, db.all(`SELECT page, subject_id, started_at, seconds FROM work_time WHERE matter_id = ? AND user_id = ? ORDER BY started_at`, [M, who.userId]));
    const ids = t.arts.map((a) => a.artifact_version_id);
    const q = ids.map(() => "?").join(",");
    const { exported, signed } = ends.get(t)!;
    const end = exported ?? signed;
    const sameMatter = tasks.filter((x) => x.run.matter_id === M);
    const by = Object.fromEntries(TIME_PAGES.map((p) => [p, 0])) as Record<TimePage, number>;
    for (const s of time.get(M)!) {
      if (end && Date.parse(s.started_at) > Date.parse(end)) continue;
      const owner = s.subject_id ? sameMatter.find((x) => bySubject(x, s.subject_id!)) : ownerOf(sameMatter, Date.parse(s.started_at));
      if (owner === t) by[s.page] += s.seconds / 60;
    }
    const hits = t.lineages.size ? db.all<{ item: string; kind: string; inferred: number }>(`SELECT item, kind, inferred FROM check_hits WHERE matter_id = ? AND lineage IN (${[...t.lineages].map(() => "?").join(",")})`, [M, ...t.lineages]) : [];
    const falses = new Set(ids.length ? db.all<{ payload: string }>(`SELECT payload FROM work_records WHERE matter_id = ? AND kind = 'check.mark' AND subject_id IN (${q})`, [M, ...ids]).map((r) => JSON.parse(r.payload).body).filter((b) => b?.action === "false_positive").map((b) => String(b.item)) : []);
    const kinds: Record<string, number> = {};
    for (const h of hits) kinds[h.kind] = (kinds[h.kind] ?? 0) + 1;
    const outs = t.lineages.size ? db.get<{ n: number | null }>(`SELECT SUM(minutes) AS n FROM outside_minutes WHERE matter_id = ? AND user_id = ? AND lineage IN (${[...t.lineages].map(() => "?").join(",")})`, [M, who.userId, ...t.lineages])?.n ?? null : null;
    const wordRounds = t.arts.filter((a) => a.tool === "word.import").length;
    out.push({
      matter_id: M,
      run_id: t.run.run_id,
      title: t.run.title,
      started_at: t.run.created_at,
      litigation: t.litigation,
      outcome: exported ? "external" : signed ? "signed" : now - Date.parse(t.run.created_at) > ABANDON_DAYS * 86_400_000 ? "abandoned" : "open",
      minutes: round(TIME_PAGES.reduce((n, p) => n + by[p], 0)),
      by_page: Object.fromEntries(TIME_PAGES.map((p) => [p, round(by[p])])) as Record<TimePage, number>,
      outside: outs,
      rounds: Math.max(0, t.arts.length - t.lineages.size),
      word_rounds: wordRounds,
      first_draft_minutes: t.arts.length ? round((Date.parse(t.arts[0]!.created_at) - Date.parse(t.run.created_at)) / 60_000) : null,
      hits: hits.length,
      false_hits: hits.filter((h) => falses.has(h.item)).length,
      inferred_hits: hits.filter((h) => h.inferred === 1).length,
      hit_kinds: kinds,
    });
  }
  return out.reverse();
}

const round = (n: number): number => Math.round(n * 10) / 10;
export const median = (xs: readonly number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return round(s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2);
};

export interface MetricsSummary {
  tasks: number;
  litigation: number;
  finished: number;
  /** 诉讼文书里满 7 天没有结果的占比（分母 = 已满 7 天或已有结果的） */
  abandon_rate: number | null;
  minutes_median: number | null;
  issues_median: number | null;
  signoff_median: number | null;
  /** 每份文书里靠推断拦下的处数 */
  hits_median: number | null;
}
export function summarize(rows: readonly TaskMetrics[]): MetricsSummary {
  const lit = rows.filter((r) => r.litigation);
  const settled = lit.filter((r) => r.outcome !== "open");
  const done = lit.filter((r) => r.outcome === "external" || r.outcome === "signed");
  return {
    tasks: rows.length,
    litigation: lit.length,
    finished: done.length,
    abandon_rate: settled.length ? Math.round((settled.filter((r) => r.outcome === "abandoned").length / settled.length) * 1000) / 1000 : null,
    minutes_median: median(done.map((r) => r.minutes + (r.outside ?? 0))),
    issues_median: median(lit.filter((r) => r.by_page.issues > 0).map((r) => r.by_page.issues)),
    signoff_median: median(done.filter((r) => r.by_page.signoff > 0).map((r) => r.by_page.signoff)),
    hits_median: median(done.map((r) => r.inferred_hits)),
  };
}

/** 那一天所在那一周的周一（只到周，不到天）。 */
export const weekOf = (iso: string): string => {
  const t = new Date(Date.parse(iso) + 8 * 3600_000);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
};

/** 给复盘用的表：只有序号、周次、类别与数值。 */
export function metricsSheets(rows: readonly TaskMetrics[]): SheetSpec[] {
  const head = ["序号", "发起那一周（周一）", "类别", "结果", "产品内操作（分钟）", "其中任务页", "其中成果页", "其中争点页", "其中事实页", "其中签发页核对", "其中签发页取舍", "其中导出页", "产品外（分钟，本人填）", "修改轮数", "其中在 Word 里改的", "到第一稿（分钟）", "拦下几处", "其中靠推断的", "其中标为误拦"];
  const body = [...rows].reverse().map((r, i) => [i + 1, weekOf(r.started_at), r.litigation ? "诉讼文书" : "其他", OUTCOME_LABEL[r.outcome], r.minutes, r.by_page.run, r.by_page.doc, r.by_page.issues, r.by_page.facts, r.by_page.signoff, r.by_page.signoff_own, r.by_page.export, r.outside ?? "没填", r.rounds, r.word_rounds, r.first_draft_minutes ?? "没有成品", r.hits, r.inferred_hits, r.false_hits]);
  const months = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = r.started_at.slice(0, 7);
    const x = months.get(m) ?? new Map<string, number>();
    for (const [k, n] of Object.entries(r.hit_kinds)) x.set(k, (x.get(k) ?? 0) + n);
    months.set(m, x);
  }
  const kinds = [...new Set(rows.flatMap((r) => Object.keys(r.hit_kinds)))].sort();
  return [
    { name: "每份文书", rows: [head, ...body] },
    { name: "拦下的类别", rows: [["月份", ...kinds.map((k) => HIT_LABEL[k] ?? "其他")], ...[...months.entries()].sort().map(([m, x]) => [m, ...kinds.map((k) => x.get(k) ?? 0)])] },
    { name: "说明", rows: [["口径"], ["产品内操作：有输入、点击、滚动的累计时间，停手超过 2 分钟不计（成果页在滚动时放宽到 5 分钟）。从发起算到导出对外版；没有导出的，算到签发内部版。"], ["这张表只有数值，没有事项名称、文件名和任何文字。是否交给别人由你决定。"]] },
  ];
}
/** AI 处理量一页：每次任务一行，同样只有数值（序号与“每份文书”一页对应）。 */
export function ledgerSheet(rows: readonly TaskMetrics[], of: (runId: string) => RunLedger): SheetSpec {
  const body = [...rows].reverse().map((r, i) => {
    const l = of(r.run_id);
    return [i + 1, weekOf(r.started_at), l.calls, l.input, l.output, l.hit_rate ?? "只有一次调用", l.expired_rewrites, l.other_rewrites, l.output_share ?? 0, l.reread_tokens ?? "没有记录"];
  });
  return { name: "AI 处理量", rows: [["序号", "发起那一周（周一）", "调用次数", "读入（token）", "写出（token）", "首次之后重复利用的比例", "隔久了重读的次数", "其他原因重读的次数", "写出占比", "回头读原文（约，token）"], ...body], percents: body.flatMap((b, i) => [...(typeof b[5] === "number" ? [`F${i + 2}`] : []), `I${i + 2}`]) };
}
export const metricsXlsx = (rows: readonly TaskMetrics[], ledger?: (runId: string) => RunLedger): Buffer => {
  const [a, b, c] = metricsSheets(rows);
  return createXlsx([a!, b!, ...(ledger ? [ledgerSheet(rows, ledger)] : []), c!]);
};

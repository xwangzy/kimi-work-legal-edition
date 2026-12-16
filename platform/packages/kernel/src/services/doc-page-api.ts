/**
 * 成果页接口（V55 B1a/B1b）：drafts.*（打开、改字、取舍、保存、整版取舍、按节看过、AI 修改任务、建议）与 requests.*（意见）。
 * 权限：看要是事项成员，写要有写权限（与其余接口同一个判断）；审计只记摘要，不写文书文字。
 */
import { assertAi, type AiBlock } from "./ai-block.ts";
import { createHash } from "node:crypto";
import { DomainError, validation } from "@zr-legal/domain";
import { ackStale, staleBasis } from "./stale-basis.ts";
import type { Identity } from "../identity.ts";
import { addRequest, applyOps, artOf, blockKeysOf, chooseVersion, commitDraft, commitIdleDrafts, discardDraft, draftOf, editingNow, lineageVersions, listRequests, noteViewed, pageView, parseManifest, pendingChanges, load, resolve, setRequestStatus, versionDiff, type ArtRow, type BlockOp, type PageDeps } from "./doc-page.ts";
import { dequeueEdit, enqueueEdits, stopEditRun, useSuggestion, type EditRunDeps } from "./edit-run.ts";
import { releaseHeld, REQUEST_STATUSES, writeRecord, type RequestStatus } from "./work-records.ts";

type Handler = (p: any, id: Identity) => unknown;

export interface DocPageApiDeps {
  depsOf: (id: Identity) => EditRunDeps;
  requireArtifact: (id: string, who: Identity) => ArtRow;
  requireMatterWriter: (matterId: string, who: Identity) => void;
  nameOf: (userId: string, tenantId: string) => string | null;
  isMember: (matterId: string, userId: string) => boolean;
  /** 不能用模型的原因；没有返回 null */
  aiBlock: (matterId: string) => AiBlock | null;
  audit: (id: Identity, action: string, objectId: string, detail?: string) => void;
}

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const revOf = (v: unknown): number => {
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw validation("缺少页面修订号，请刷新后重试");
  return v as number;
};
const strList = (v: unknown, max: number): string[] => (Array.isArray(v) ? [...new Set(v.map(String))].slice(0, max) : []);

import { markSeen } from "./home-inbox.ts";
import { checkLength, countText, lengthTargetOf, versionLengths } from "./text-length.ts";

export function createDocPageApi(d: DocPageApiDeps): Record<string, Handler> {
  const art = (p: any, id: Identity): ArtRow => d.requireArtifact(String(p?.artifact_version_id ?? ""), id);
  const writable = (p: any, id: Identity): ArtRow => {
    const a = art(p, id);
    d.requireMatterWriter(a.matter_id, id);
    return a;
  };
  /** 不能改的原因（只看的成员、已结案、已移出）；能改返回 null。 */
  const readOnly = (a: ArtRow, id: Identity): string | null => {
    try {
      d.requireMatterWriter(a.matter_id, id);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  };
  /** 最近一次签发、退回：谁、什么时候、退回时写的话。 */
  const decided = (a: ArtRow, id: Identity, decision: "approved" | "rejected"): { name: string; at: string; note: string | null } | null => {
    const r = d.depsOf(id).db.get<{ approver_id: string; created_at: string; checklist: string | null }>(`SELECT approver_id, created_at, checklist FROM approvals WHERE artifact_version_id = ? AND decision = ? ORDER BY created_at DESC LIMIT 1`, [a.artifact_version_id, decision]);
    if (!r) {
      // 同事在他的电脑上签发、退回的：看按事件推算的复核进度
      const f = d.depsOf(id).db.get<{ by: string | null; at: string | null; note: string | null }>(decision === "approved" ? `SELECT approved_by AS by, approved_at AS at, NULL AS note FROM artifact_review_state WHERE artifact_version_id = ?` : `SELECT returned_by AS by, returned_at AS at, return_note AS note FROM artifact_review_state WHERE artifact_version_id = ?`, [a.artifact_version_id]);
      return f?.by && f.at ? { name: d.nameOf(f.by, id.tenantId) ?? "同事", at: f.at, note: f.note } : null;
    }
    let note: unknown = null;
    try {
      note = JSON.parse(r.checklist ?? "{}").return_note;
    } catch {
      // 早期记录没有这一项
    }
    return { name: d.nameOf(r.approver_id, id.tenantId) ?? "同事", at: r.created_at, note: typeof note === "string" && note ? note : null };
  };
  const page = (a: ArtRow, id: Identity): Record<string, unknown> => {
    const deps = d.depsOf(id);
    const v = pageView(deps, a, id.userId) as any;
    const stale = staleBasis(deps, a, v.blocks);
    if (stale.size > 0) v.blocks = v.blocks.map((b: any) => (stale.has(b.key) ? { ...b, stale: stale.get(b.key) } : b));
    const all = lineageVersions(deps, a);
    // 合并过的两版都进了新版本，只有整版取舍落选的才标“未采用”
    const over = new Set(all.flatMap((x) => ((man) => (man.saved_by === "draft.choose" ? (man.draft?.over ?? []) : []))(parseManifest({ manifest: x.manifest }))));
    // 篇幅（恢复第 9 项）：每一版比它改自的那一版多或少多少字；正在改的这一稿另算
    const lens = versionLengths(deps, all.flatMap((x) => { const full = artOf(deps, x.artifact_version_id); return full ? [full] : []; }));
    const here = all.findIndex((x) => x.artifact_version_id === a.artifact_version_id);
    const draft = v.dirty ? draftOf(deps, a.artifact_version_id, id.userId) : null;
    const baseChars = here >= 0 ? (lens[here]?.chars ?? null) : null;
    const nowChars = draft ? (v.blocks as { text: string }[]).reduce((n, b) => n + countText(b.text), 0) : baseChars;
    const draftTarget = draft?.length_target ? lengthTargetOf(JSON.parse(draft.length_target)) : null;
    const length = draft ? { chars: nowChars, delta: nowChars === null || baseChars === null ? null : nowChars - baseChars, check: checkLength(draftTarget, nowChars, baseChars) } : here >= 0 ? (lens[here] ?? null) : null;
    const m = deps.db.get<{ title: string; collab_scope: string; lifecycle: string | null }>(`SELECT title, collab_scope, lifecycle FROM matters WHERE matter_id = ?`, [a.matter_id]);
    const ro = readOnly(a, id);
    const people = new Set<string>([...all.map((x) => x.created_by), a.created_by, ...v.editing.map((e: any) => e.user_id), ...v.requests.flatMap((r: any) => [r.raised_by, r.entered_by, r.status_by]), ...v.concurrent.map((c: any) => c.by), ...v.blocks.flatMap((b: any) => b.changes.map((c: any) => c.author_id))].filter(Boolean));
    return { ...v, filename: deps.restore ? deps.restore(a.matter_id, a.filename).text : a.filename, status: a.status, kind: a.kind, matter_id: a.matter_id, run_id: a.run_id, created_by: a.created_by, can_write: ro === null,
      // 界面用：不能改的原因、AI 不能用的原因、版本清单（落选的标“未采用”）、签发与退回
      read_only: ro,
      ai_block: d.aiBlock(a.matter_id),
      matter_title: m?.title ?? "",
      team: m?.collab_scope === "team",
      closed: (m?.lifecycle ?? "active") !== "active",
      versions: all.map((x, i) => {
        const man = parseManifest({ manifest: x.manifest });
        return { artifact_version_id: x.artifact_version_id, version: i + 1, by: x.created_by, at: x.created_at, baseline_id: x.baseline_id, status: x.status, unadopted: over.has(x.artifact_version_id), how: typeof man.saved_by === "string" ? man.saved_by : null, /** 任务里由助手写出来的（不是谁在文书页改出来的） */ ai: typeof man.saved_by !== "string" && artOf(deps, x.artifact_version_id)?.run_id != null, imported: man.draft?.imported?.filename ?? null, chars: lens[i]?.chars ?? null, delta: lens[i]?.delta ?? null, length: lens[i]?.check ?? null };
      }),
      /** 这一稿的字数、比上一版的差、定过的篇幅 */
      length,
      signed: ["approved", "issued"].includes(a.status) ? decided(a, id, "approved") : null,
      returned: a.status === "draft" ? decided(a, id, "rejected") : null,
      me: id.userId, names: Object.fromEntries([...people].map((u) => [u, d.nameOf(u, id.tenantId) ?? "同事"])) };
  };
  /** 已签发版本要带 reopen（界面问过“继续修改”）。 */
  const opts = (p: any, id: Identity) => ({ artifactVersionId: String(p.artifact_version_id), userId: id.userId, rev: revOf(p?.rev), reopen: p?.reopen === true });

  return {
    "drafts.open": (p, id) => {
      const a = art(p, id);
      markSeen(d.depsOf(id).db, a, id.userId);
      return page(a, id);
    },
    /** 轮询用：只返回会变的几个数，界面见变了再整页取。 */
    "drafts.status": (p, id) => {
      const a = art(p, id);
      const deps = d.depsOf(id);
      const dr = draftOf(deps, a.artifact_version_id, id.userId);
      const vs = lineageVersions(deps, a);
      const n = deps.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM work_records WHERE matter_id = ?`, [a.matter_id])!.n;
      return { rev: dr?.rev ?? 0, running: dr?.running ? JSON.parse(dr.running) : null, latest_artifact_version_id: vs[vs.length - 1]?.artifact_version_id ?? a.artifact_version_id, records: n, editing: editingNow(deps, a, id.userId).map((e) => ({ ...e, name: d.nameOf(e.user_id, id.tenantId) ?? "同事" })) };
    },
    /** 看同事改了什么：只列有差别的段。缺省和上一版比。 */
    "versions.diff": (p, id) => {
      const a = art(p, id);
      const deps = d.depsOf(id);
      const from = p?.from ? d.requireArtifact(String(p.from), id) : a.baseline_id ? d.requireArtifact(a.baseline_id, id) : null;
      if (!from) return { by_name: d.nameOf(a.created_by, id.tenantId), at: a.created_at, from: null, changes: [] };
      if (from.matter_id !== a.matter_id || from.lineage !== a.lineage || from.kind !== a.kind) throw validation("只能比同一份文书的两版");
      const ord = new Map(lineageVersions(deps, a).map((v, i) => [v.artifact_version_id, i + 1]));
      return { by_name: d.nameOf(a.created_by, id.tenantId) ?? "同事", at: a.created_at, from: { artifact_version_id: from.artifact_version_id, version: ord.get(from.artifact_version_id) ?? null }, version: ord.get(a.artifact_version_id) ?? null, changes: versionDiff(deps, from, a) };
    },

    /** 本人改字：一次一组（通常一段）。 */
    "drafts.edit": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      const ops = (Array.isArray(p?.ops) ? p.ops : []).slice(0, 50).map((o: any): BlockOp => {
        const block = String(o?.block ?? "");
        if (o?.op === "replace" && typeof o.text === "string") return { op: "replace", block, text: o.text };
        if (o?.op === "delete") return { op: "delete", block };
        if (o?.op === "insert_after" && Array.isArray(o.lines)) return { op: "insert_after", block, lines: o.lines.map(String).slice(0, 50), ...(["heading1", "heading2", "heading3"].includes(o.style) ? { style: o.style } : {}) };
        throw validation("修改的内容不完整");
      });
      if (ops.length === 0) throw validation("没有要写入的修改");
      const r = deps.db.tx(() => applyOps(deps, { ...opts(p, id), by: "self", ops }));
      return { rev: r.draft.rev, noop: r.noop, page: page(a, id) };
    },

    /** 逐处接受、拒绝；scope 让界面一次点完一类：拒绝全部、接受某位同事的全部。 */
    "drafts.resolve": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      let decisions = (Array.isArray(p?.decisions) ? p.decisions : []).slice(0, 2000).map((x: any) => ({ id: String(x?.id ?? ""), action: x?.action === "accept" ? ("accept" as const) : ("reject" as const) }));
      const scope = p?.scope as { action?: string; author_id?: string; origin?: string; block?: string } | undefined;
      if (scope) {
        const pend = pendingChanges(load(deps, a, id.userId), id.userId);
        const hit = pend.filter((c) => (!scope.block || c.block === scope.block) && (!scope.author_id || c.author_id === scope.author_id) && (!scope.origin || c.origin === scope.origin));
        if (hit.length === 0) throw new DomainError("conflict", "没有要处理的修改了", 409);
        decisions = hit.map((c) => ({ id: c.change.id, action: scope.action === "accept" ? ("accept" as const) : ("reject" as const) }));
      }
      const r = deps.db.tx(() => resolve(deps, { ...opts(p, id), decisions }));
      return { rev: r.draft.rev, resolved: r.resolved, page: page(a, id) };
    },

    /** 编辑会话结束（离开、保存）：合成一个版本；没有改动就什么也不留。 */
    "drafts.commit": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      const r = deps.db.tx(() => commitDraft(deps, a.artifact_version_id, id.userId));
      if (r) d.audit(id, "draft.commit", r.art.artifact_version_id, r.art.sha256);
      return { artifact_version_id: r?.art.artifact_version_id ?? a.artifact_version_id, saved: r !== null, ...(r?.learned ? { learned: r.learned } : {}) };
    },
    "drafts.discard": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      if (draftOf(deps, a.artifact_version_id, id.userId)?.running) throw new DomainError("conflict", "AI 正在改这份文书，请先停止", 409);
      return { discarded: deps.db.tx(() => discardDraft(deps, a.artifact_version_id, id.userId)), page: page(a, id) };
    },
    /** 空闲 10 分钟的编辑会话合成版本（内核每分钟调用一次；只处理本人的）。 */
    "drafts.commit_idle": (_p, id) => {
      const made = commitIdleDrafts(d.depsOf(id), id.userId);
      for (const x of made) d.audit(id, "draft.commit", x, "idle");
      return { committed: made };
    },
    "drafts.choose": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      const made = deps.db.tx(() => {
        commitDraft(deps, a.artifact_version_id, id.userId);
        return chooseVersion(deps, a.artifact_version_id, id.userId, p?.against ? String(p.against) : null);
      });
      d.audit(id, "draft.choose", made.artifact_version_id, a.artifact_version_id);
      return { artifact_version_id: made.artifact_version_id };
    },
    "drafts.viewed": (p, id) => {
      const a = art(p, id);
      const deps = d.depsOf(id);
      const items = (Array.isArray(p?.items) ? p.items : []).map((x: any) => ({ key: String(x?.key ?? ""), hash: String(x?.hash ?? ""), ms: Number(x?.ms) }));
      deps.db.tx(() => noteViewed(deps, a.matter_id, id.userId, items));
      return { ok: true };
    },

    // ── 意见 ──
    "requests.list": (p, id) => {
      const a = art(p, id);
      return { requests: listRequests(d.depsOf(id), a) };
    },
    "requests.add": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      const raisedBy = p?.raised_by ? String(p.raised_by) : id.userId;
      // 代录：提出人须是这个事项的成员（合伙人在纸上或 Word 里批注，团队成员录入）
      if (raisedBy !== id.userId && !d.isMember(a.matter_id, raisedBy)) throw validation("提出人须是这个事项的成员");
      const blocks = strList(p?.blocks, 200);
      const known = new Set([...blockKeysOf(deps, a).keys, ...load(deps, a, id.userId).keys]);
      if (blocks.some((b) => !known.has(b))) throw new DomainError("stale_change", "选中的段落已经变了，请刷新后再提意见", 409);
      const r = deps.db.tx(() => addRequest(deps, a, { userId: id.userId, blocks, text: String(p?.text ?? ""), quote: typeof p?.quote === "string" ? p.quote : null, raisedBy, category: typeof p?.category === "string" ? p.category.slice(0, 40) : null }));
      d.audit(id, "request.add", a.artifact_version_id, sha(r.record_id));
      return { request_id: r.subject_id, requests: listRequests(deps, a) };
    },
    "requests.set_status": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      const status = String(p?.status ?? "") as RequestStatus;
      if (!REQUEST_STATUSES.includes(status) || status === "pending_adoption") throw validation("意见状态不对");
      const rid = String(p?.request_id ?? "");
      const q = listRequests(deps, a).find((x) => x.request_id === rid);
      if (!q) throw new DomainError("not_found", "找不到这条意见", 404);
      deps.db.tx(() => setRequestStatus(deps, a.matter_id, rid, id.userId, status, { note: typeof p?.note === "string" ? p.note : null, artifactVersionId: a.artifact_version_id }));
      return { requests: listRequests(deps, a) };
    },
    /** 外部批注：导入者逐条确认后才同步给同事、才能排队让 AI 改。 */
    "requests.adopt": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      const ids = strList(p?.request_ids, 500);
      deps.db.tx(() => {
        for (const rid of ids) {
          const q = listRequests(deps, a).find((x) => x.request_id === rid);
          if (!q || q.status !== "pending_adoption") continue;
          const recs = deps.db.all<{ record_id: string }>(`SELECT record_id FROM work_records WHERE matter_id = ? AND subject_id = ? AND held = 1`, [a.matter_id, rid]);
          releaseHeld(deps.db, a.matter_id, recs.map((x) => x.record_id));
          setRequestStatus(deps, a.matter_id, rid, id.userId, p?.accept === false ? "declined" : "open", { note: typeof p?.note === "string" ? p.note : null });
        }
      });
      return { requests: listRequests(deps, a) };
    },
    "requests.run": (p, id) => {
      const a = writable(p, id);
      assertAi(d.aiBlock(a.matter_id), "AI 现在不能改");
      const deps = d.depsOf(id);
      const state = enqueueEdits(deps, a, id.userId, strList(p?.request_ids, 50), { deep: p?.depth === "deep", length: lengthTargetOf(p?.length_target) });
      return { running: state };
    },
    "requests.stop": (p, id) => {
      const a = writable(p, id);
      return { stopped: stopEditRun(a.artifact_version_id, id.userId) };
    },

    "requests.unqueue": (p, id) => {
      const a = writable(p, id);
      return { removed: dequeueEdit(d.depsOf(id), a.artifact_version_id, id.userId, String(p?.request_id ?? "")) };
    },
    /** “依据已变”的一段，律师看过决定照现在的写法留着。 */
    "drafts.stale_ack": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      const key = String(p?.block ?? "");
      const x = (page(a, id) as { blocks: { key: string; stale?: { state: string } }[] }).blocks.find((b) => b.key === key)?.stale;
      if (!x || x.state !== p?.state) throw new DomainError("stale_change", "依据又变了一次，请看最新的说明", 409);
      deps.db.tx(() => ackStale(deps, a, id.userId, key, x.state));
      return { page: page(a, id) };
    },

    "suggestions.use": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      deps.db.tx(() => useSuggestion(deps, a, id.userId, String(p?.suggestion_id ?? "")));
      return { page: page(a, id) };
    },
    "suggestions.decline": (p, id) => {
      const a = writable(p, id);
      const deps = d.depsOf(id);
      deps.db.tx(() => writeRecord(deps, { matterId: a.matter_id, kind: "suggestion.close", subjectId: String(p?.suggestion_id ?? "").slice(0, 80), author: id.userId, body: { status: "declined" } }));
      return { page: page(a, id) };
    },
  };
}

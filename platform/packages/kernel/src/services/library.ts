/**
 * 团队与本所的知识库（V55 R-31、R-32；03 §3.1～3.3，04 §6.2～6.5）：共用的办案要点与方法。
 *
 * 一个知识库就是一个团队事项（带 library.meta 记录）：成员、密钥、移出后轮换、恢复托管、同步与中继核验全部沿用事项那一套，
 * 不另造一条同步流——偏离登记 D-411（方案 D1b 估 11 人周要新建团队密钥作用域；事项本来就是“按成员名单加密、移出即换密钥”的单位）。
 * - 个人的条目本人提交 → 批准人（知识库的负责人或批准人）批准后全体成员可用。批准人不能批准自己提交的。
 * - 每次提交是一个版本；批准较早的一版就是回滚；停用后不再用到新任务，用过它的文书查得到。
 * - “必须”的只有批准人能定；依据是“个人判断”“某地法院做法”的不能定为必须，也不能进本所库。
 * - 本所的：批准人是律所在管理端指定的执业律师（签名的治理文件里），不是谁建库谁批准；“必须”只有管理合伙人或其指定的合伙人能定。
 * - 30 天没人处理的提交自动失效。
 */
import { isolation } from "./isolation.ts";
import { DomainError, newId, validation } from "@zr-legal/domain";
import { knowledgeApproverAt } from "@zr-legal/firm-trust";
import { governanceBody } from "./firm-governance.ts";
import { assertGeneral, inScope, learnedOf, type LearnedDeps, type PickedItem, type RunContext, type Scope } from "./learned.ts";
import { SIGN_ROLES } from "./review-flow.ts";
import { listRecords, writeRecord, type WorkRecord } from "./work-records.ts";

export const SUBMIT_TTL_MS = 30 * 86_400_000;
export const IS_LIBRARY_SQL = `EXISTS (SELECT 1 FROM work_records wl WHERE wl.matter_id = m.matter_id AND wl.kind = 'library.meta')`;

export interface LibraryVersion {
  submission: string;
  /** 来源事项：设了隔离的，名单外的人不用、不看 */
  source: string | null;
  content: any;
  scope: Scope;
  note: string | null;
  by: string;
  at: string;
  status: "pending" | "approved" | "rejected" | "expired";
  decided_by: string | null;
  decided_at: string | null;
  decided_note: string | null;
}
export interface LibraryEntry {
  entry_id: string;
  type: "point" | "method";
  /** 现在用的是哪一版；没有批准过或已停用为 null */
  current: LibraryVersion | null;
  must: boolean;
  retired: boolean;
  versions: LibraryVersion[];
}
export interface LibraryView {
  matter_id: string;
  name: string;
  scope: "team" | "firm";
  my_role: string | null;
  can_approve: boolean;
  /** 能不能定为“必须” */
  can_must: boolean;
  entries: LibraryEntry[];
}

export function libraryMeta(d: LearnedDeps, matterId: string): { name: string; scope: "team" | "firm" } | null {
  const r = listRecords(d, matterId, ["library.meta"]).at(-1);
  return r ? { name: r.body.name, scope: r.body.scope } : null;
}
export const isLibrary = (d: Pick<LearnedDeps, "db">, matterId: string): boolean => !!d.db.get(`SELECT 1 AS x FROM work_records WHERE matter_id = ? AND kind = 'library.meta' LIMIT 1`, [matterId]);

export function myLibraries(d: LearnedDeps, userId: string): string[] {
  return d.db
    .all<{ m: string }>(`SELECT m.matter_id AS m FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL WHERE m.tenant_id = ? AND m.lifecycle = 'active' AND ${IS_LIBRARY_SQL} ORDER BY m.created_at`, [userId, d.tenantId])
    .map((r) => r.m);
}

/** viewer：给谁看、给谁用；null = 只为核对版本，不做隔离过滤。 */
export function entriesOf(d: LearnedDeps, matterId: string, viewer: string | null, now = Date.now()): LibraryEntry[] {
  const rs = listRecords(d, matterId, ["library.submit", "library.decide"]);
  const by = new Map<string, { type: "point" | "method"; subs: WorkRecord[]; decs: WorkRecord[] }>();
  for (const r of rs) {
    const e = by.get(r.subject_id) ?? { type: "point", subs: [], decs: [] };
    if (r.kind === "library.submit") {
      if (e.subs.length === 0) e.type = r.body.type;
      if (r.body.type === e.type) e.subs.push(r);
    } else e.decs.push(r);
    by.set(r.subject_id, e);
  }
  const out: LibraryEntry[] = [];
  // 本所的库只认律所指定的批准人在任时作的决定
  const gov = libraryMeta(d, matterId)?.scope === "firm" ? governanceBody(d.db, d.tenantId) : undefined;
  const asApprover = (r: WorkRecord): { must: boolean } | null => (gov === undefined ? { must: true } : knowledgeApproverAt(gov, r.author, Date.parse(r.at)));
  for (const [entry_id, e] of by) {
    e.decs = e.decs.filter((x) => asApprover(x) !== null);
    if (e.subs.length === 0) continue;
    const versions = e.subs.map((s): LibraryVersion => {
      // 自己批准自己提交的不算数：改过的客户端写出来的也不认
      const dec = e.decs.filter((x) => x.body.submission === s.record_id && x.author !== s.author && x.body.action !== "retire").at(-1);
      return {
        submission: s.record_id,
        content: s.body.content,
        scope: s.body.scope ?? {},
        note: s.body.note ?? null,
        source: s.body.source ?? null,
        by: s.author,
        at: s.at,
        status: dec ? (dec.body.action === "approve" ? "approved" : "rejected") : now - Date.parse(s.at) > SUBMIT_TTL_MS ? "expired" : "pending",
        decided_by: dec?.author ?? null,
        decided_at: dec?.at ?? null,
        decided_note: dec?.body.note ?? null,
      };
    });
    // 正在用的 = 最后一次停用之后、最近批准的一版；批准之后又被退回的那版不算（与上面每版的状态同一个口径）
    const valid = e.decs.filter((x) => x.body.action === "retire" || (x.body.action === "approve" && versions.some((v) => v.submission === x.body.submission && v.status === "approved" && v.decided_at === x.at)));
    const last = valid.at(-1);
    const hit = last && last.body.action === "approve" ? versions.find((v) => v.submission === last.body.submission)! : null;
    // 来源事项后来设了隔离：名单外的人不再用，也不再看到内容（04 §6.5 第 3 条）
    const wall = hit?.source ? isolation(d.db, hit.source) : null;
    const walled = !!wall && viewer !== null && !wall.allowed.includes(viewer);
    const current = walled ? null : hit;
    if (walled) for (const v of versions) v.content = { title: "", text: "来自设了隔离的事项，你不在名单里，看不到内容" };
    out.push({ entry_id, type: e.type, current, must: !!current && last!.body.must === true && asApprover(last!)?.must === true, retired: last?.body.action === "retire", versions });
  }
  return out;
}

export function libraryView(d: LearnedDeps, matterId: string, userId: string): LibraryView {
  const meta = libraryMeta(d, matterId);
  if (!meta) throw new DomainError("not_found", "找不到这个知识库", 404);
  const role = d.db.get<{ r: string }>(`SELECT matter_role AS r FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matterId, userId])?.r ?? null;
  // 两个条件都要：库里的角色是批准人（成员链按它核记录），本所的库还要在律所指定的名单里
  const a = role === null || !SIGN_ROLES.has(role) ? null : meta.scope === "firm" ? firmApprover(d, userId) : { must: true };
  return { matter_id: matterId, ...meta, my_role: role, can_approve: a !== null, can_must: a?.must === true, entries: entriesOf(d, matterId, userId) };
}

/** 等这个人批准的提交（首页“待我决定”）：自己交的不算，每条只看最近一次提交。 */
export function pendingFor(d: LearnedDeps, userId: string): { matter_id: string; name: string; entry_id: string; type: "point" | "method"; text: string; by: string; at: string }[] {
  return myLibraries(d, userId).flatMap((mid) => {
    const v = libraryView(d, mid, userId);
    if (!v.can_approve) return [];
    return v.entries.flatMap((e) => {
      const s = e.versions.at(-1);
      if (!s || s.status !== "pending" || s.by === userId) return [];
      const c = s.content as { title?: string; text?: string };
      return [{ matter_id: mid, name: v.name, entry_id: e.entry_id, type: e.type, text: [...(c.title ?? c.text ?? "")].slice(0, 40).join(""), by: s.by, at: s.at }];
    });
  });
}

/** 此刻能不能批准本所的：治理文件过期就不放行（停任可能还没收到）。 */
export function firmApprover(d: Pick<LearnedDeps, "db" | "tenantId">, userId: string): { must: boolean } | null {
  const g = governanceBody(d.db, d.tenantId);
  return g && Date.parse(g.expires_at) > Date.now() ? knowledgeApproverAt(g, userId) : null;
}
/** 建本所库的人须是批准人：否则建出来没有人能批准。 */
export function assertFirmLibrary(d: Pick<LearnedDeps, "db" | "tenantId">, userId: string): void {
  if (firmApprover(d, userId)) return;
  const any = (governanceBody(d.db, d.tenantId)?.knowledge_approvers ?? []).some((x) => x.ended_at === null);
  throw any
    ? new DomainError("forbidden", "本所的知识库由律所指定的批准人来建。你可以建团队的知识库", 403, { reason: "not_knowledge_approver" })
    : new DomainError("conflict", "本所还没有指定知识库的批准人。请管理员在管理端指定，须是执业律师", 409, { reason: "no_knowledge_approver" });
}

/** 不能进团队、本所的来源：高保密与当事人限制的事项。 */
const sourceBlocked = (d: LearnedDeps, matterId: string | null): string | null => {
  if (!matterId) return null;
  const m = d.db.get<{ confidentiality: string; consent_status: string; lifecycle: string }>(`SELECT confidentiality, consent_status, lifecycle FROM matters WHERE matter_id = ?`, [matterId]);
  if (!m || m.lifecycle === "purged") return "产生它的事项已经删除，没法核对里面有没有案情";
  if (isolation(d.db, matterId)) return "它来自设了隔离的事项";
  if (m.confidentiality !== "normal" || m.consent_status === "refused") return "它来自敏感事项";
  return null;
};

/** 把我的要点、方法提交到知识库。同一条再次提交就是新版本。 */
export function submitToLibrary(d: LearnedDeps, userId: string, matterId: string, itemId: string, note: string | null): { entry_id: string; submission: string } {
  const meta = libraryMeta(d, matterId);
  if (!meta) throw new DomainError("not_found", "找不到这个知识库", 404);
  const it = learnedOf(d, userId, itemId);
  if (it.kind === "style") throw validation("写法只给自己用，不能提交到团队");
  const why = sourceBlocked(d, it.source_matter_id);
  if (why) throw new DomainError("forbidden", `这一条不能提交：${why}。可以自己继续用`, 403, { reason: "source_blocked" });
  if (meta.scope === "firm" && it.kind === "point" && ["judgment", "court"].includes(it.body.basis_type)) throw validation("依据是“个人判断”或“某地法院的做法”的要点不能进本所库，可以提交到团队");
  const body = it.body as Record<string, unknown>;
  assertGeneral(d, userId, JSON.stringify(body), it.kind === "point" ? "要点" : "方法");
  if (it.source_matter_id) {
    const hit = d.namesIn(it.source_matter_id, JSON.stringify(body))[0];
    if (hit) throw validation(`文字里还有来源案件的当事人（${hit}），请改掉再提交`);
  }
  const { from_run_id: _r, ...content } = body;
  // 客户是谁不带进共用范围
  const { client: _c, ...shareable } = it.scope;
  const steps = Array.isArray(content.steps) ? { steps: (content.steps as any[]).map((s) => ({ text: s.text, from: "" })) } : {};
  const entry_id = it.library_matter_id === matterId && it.library_item_id ? it.library_item_id : newId("workItem");
  const prev = entriesOf(d, matterId, null).find((e) => e.entry_id === entry_id)?.current?.submission ?? null;
  const r = writeRecord(d, { matterId, kind: "library.submit", subjectId: entry_id, author: userId, body: { type: it.kind, content: { ...content, ...steps }, scope: shareable, note: note?.slice(0, 500) ?? null, base_version: prev, source: it.source_matter_id } });
  d.db.run(`UPDATE learned_items SET library_matter_id = ?, library_item_id = ? WHERE item_id = ?`, [matterId, entry_id, itemId]);
  return { entry_id, submission: r.record_id };
}

export function decideEntry(d: LearnedDeps, userId: string, matterId: string, p: { entry_id?: unknown; submission?: unknown; action?: unknown; must?: unknown; note?: unknown }): void {
  const v = libraryView(d, matterId, userId);
  if (!v.can_approve) throw new DomainError("forbidden", v.scope === "firm" ? "本所的知识库由律所指定的批准人处理" : "只有知识库的负责人或批准人能处理", 403);
  const e = v.entries.find((x) => x.entry_id === p.entry_id);
  if (!e) throw new DomainError("not_found", "找不到这一条", 404);
  const action = p.action === "approve" || p.action === "reject" || p.action === "retire" ? p.action : null;
  if (!action) throw validation("请选择批准、退回或停用");
  const ver = e.versions.find((x) => x.submission === p.submission) ?? (action === "retire" ? e.current : null);
  if (!ver) throw new DomainError("not_found", "找不到这一版", 404);
  if (action !== "retire" && ver.by === userId) throw new DomainError("forbidden", "自己提交的要由另一位批准人处理", 403, { reason: "self_approve" });
  if (action === "approve" && ver.status === "expired") throw new DomainError("conflict", "这次提交已超过 30 天，请提交人重新提交", 409);
  const must = action === "approve" && p.must === true;
  // 现在是“必须”的，换版与停用同样要有权定“必须”的人来办：不能借批准新版本把它降下来
  if (e.must && action !== "reject" && !v.can_must) throw new DomainError("forbidden", "这一条现在是“必须”，换新版本或停用要由管理合伙人或其指定的合伙人处理", 403, { reason: "not_must_approver" });
  if (must && !v.can_must) throw new DomainError("forbidden", "本所的“必须”要由管理合伙人或其指定的合伙人来定", 403, { reason: "not_must_approver" });
  if (must && e.type === "point" && ["judgment", "court"].includes(ver.content.basis_type)) throw validation("依据是“个人判断”或“某地法院的做法”的要点不能设为必须");
  const note = typeof p.note === "string" ? p.note.trim().slice(0, 500) : "";
  if (action === "reject" && !note) throw validation("退回请写一句原因");
  writeRecord(d, { matterId, kind: "library.decide", subjectId: e.entry_id, author: userId, body: { action, submission: ver.submission, must, note: note || null } });
}

/** 任务开始时用到的共用要点：本所的在前、团队的在后；“必须”的先放进来。 */
export function libraryPointsFor(d: LearnedDeps, userId: string, c: RunContext, skip: readonly string[] = []): PickedItem[] {
  const all: { it: PickedItem; must: boolean; firm: boolean }[] = [];
  for (const mid of myLibraries(d, userId)) {
    const meta = libraryMeta(d, mid);
    if (!meta) continue;
    for (const e of entriesOf(d, mid, userId)) {
      if (e.type !== "point" || !e.current || !inScope(e.current.scope, c)) continue;
      if (skip.includes(e.entry_id) && !e.must) continue;
      all.push({ must: e.must, firm: meta.scope === "firm", it: { item_id: e.entry_id, kind: "point", text: e.must ? `${e.current.content.text}（必须遵守）` : e.current.content.text, basis: e.current.content.basis ?? null, basis_type: e.current.content.basis_type, from_library: meta.scope === "firm" ? "本所规定" : meta.name } });
    }
  }
  return all.sort((a, b) => Number(b.must) - Number(a.must) || Number(b.firm) - Number(a.firm)).map((x) => x.it);
}

/** 我能用的方法：自己的，加上各知识库批准过的。 */
export function libraryMethods(d: LearnedDeps, userId: string): { item_id: string; body: any; scope: Scope; library: { matter_id: string; name: string; scope: string }; version: string; must: boolean; source: string | null }[] {
  return myLibraries(d, userId).flatMap((mid) => {
    const meta = libraryMeta(d, mid);
    if (!meta) return [];
    return entriesOf(d, mid, userId)
      .filter((e) => e.type === "method" && e.current)
      .map((e) => ({ item_id: e.entry_id, body: e.current!.content, scope: e.current!.scope, library: { matter_id: mid, ...meta }, version: e.current!.submission, must: e.must, source: e.current!.source }));
  });
}

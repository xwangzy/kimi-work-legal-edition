/**
 * Word 导回与两版合并（V55 C2、C4；04 §5.2，06 §5.3、§5.5）。
 *
 * - 先预览、后导入：预览只算，不动成果；律师看完没有修订标记的改动、指认完作者、选完两边都改过的段，才成为新版本。
 * - 一律三方比对：导出时的版本（文件里记着，读不到由律师选）、对方的文件、现在的版本。比对与叠加在 docx-engine 的 merge.ts。
 * - 文件里的字是别人写的：登记前先完整识别一遍姓名（含批注、作者名、页眉页脚），之后才可能出站。
 * - 来自外部的：新版本与批注先只留在本机（held_artifacts、work_records.held），导入者点“给同事看”才随事项同步。
 * - 导入的修改不进“我的写法”：修订作者是文件自称的，对方回稿可能混进来。
 * - 两人各改出一版时，用同一套比对把另一版的改动叠到选定的版本上，作为同事的待处理修改；改的不是同一段就不用逐段选。
 */
import { alignItems, applyImport, commentKey, docSimilarity, docxAllPartsText, planImport, projectDocx, readBaseline, restoreStyleIds, type ConflictChoice, type DocProjection, type ImportedComment, type LookItem, type MergeInput, type MergePlan } from "@zr-legal/docx-engine";
import { DomainError, newId } from "@zr-legal/domain";
import { addRequest, artOf, authorsOf, blockKeysOf, commitDraft, concurrentVersions, draftOf, isAiAuthor, learnHumanText, lineageVersions, listRequests, originalBytes, registerVersion, setRequestStatus, type ArtRow, type DraftInfo, type PageDeps } from "./doc-page.ts";
import { releaseHeld } from "./work-records.ts";

const TTL_MS = 24 * 3_600_000;

interface ImportRow {
  import_id: string;
  tenant_id: string;
  user_id: string;
  matter_id: string;
  artifact_version_id: string;
  base_version_id: string | null;
  filename: string;
  storage_uri: string;
  external: number;
  created_at: string;
}

/** 谁改的：本事项成员，或没有账号的人（写名字）。 */
export type Who = { user_id: string } | { name: string };

export interface ImportOptions {
  /** 没有单独指认的作者一律算谁 */
  who: Who;
  /** 文件里的作者名 → 谁 */
  authors?: Record<string, Who>;
}

export interface ImportDeps extends PageDeps {
  isMember: (matterId: string, userId: string) => boolean;
}

// ─── 只留在本机的版本 ───

export const isHeldArtifact = (deps: Pick<PageDeps, "db">, id: string): boolean => !!deps.db.get(`SELECT 1 AS x FROM held_artifacts WHERE artifact_version_id = ?`, [id]);

/** 导入者同意给同事看：这份文件留在本机的版本与批注一起放出。 */
export function shareHeld(deps: PageDeps, art: ArtRow): number {
  const ids = lineageVersions(deps, art).map((v) => v.artifact_version_id).filter((id) => isHeldArtifact(deps, id));
  if (ids.length === 0) return 0;
  const now = new Date().toISOString();
  for (const id of ids) {
    deps.db.run(`DELETE FROM held_artifacts WHERE artifact_version_id = ?`, [id]);
    // 同步按登记时间取增量：放出来的算刚登记
    deps.db.run(`UPDATE artifact_versions SET created_at = ? WHERE artifact_version_id = ?`, [now, id]);
    const recs = deps.db.all<{ record_id: string }>(
      `SELECT record_id FROM work_records WHERE matter_id = ? AND held = 1 AND (subject_id = ? OR json_extract(payload, '$.body.artifact_version_id') = ? OR subject_id IN (SELECT subject_id FROM work_records WHERE matter_id = ? AND json_extract(payload, '$.body.artifact_version_id') = ?))`,
      [art.matter_id, id, id, art.matter_id, id],
    );
    releaseHeld(deps.db, art.matter_id, recs.map((r) => r.record_id));
  }
  return ids.length;
}

// ─── 预览 ───

/** 清掉看过预览、过了一天还没导入的文件。 */
export function sweepImports(deps: PageDeps, now = Date.now()): number {
  const rows = deps.db.all<ImportRow>(`SELECT * FROM word_imports WHERE created_at < ?`, [new Date(now - TTL_MS).toISOString()]);
  for (const r of rows) drop(deps, r);
  return rows.length;
}

function drop(deps: PageDeps, r: Pick<ImportRow, "import_id" | "storage_uri">): void {
  deps.db.run(`DELETE FROM word_imports WHERE import_id = ?`, [r.import_id]);
  // 提交之后才删文件：导入失败回滚时，这次导入还要能接着用
  deps.db.afterCommit(() => {
    const used = deps.db.get(`SELECT 1 AS x FROM word_imports WHERE storage_uri = ? UNION ALL SELECT 1 FROM artifact_versions WHERE storage_uri = ? UNION ALL SELECT 1 FROM document_versions WHERE storage_uri = ? UNION ALL SELECT 1 FROM doc_drafts WHERE storage_uri = ?`, Array(4).fill(r.storage_uri));
    if (!used)
      try {
        deps.blobs.remove(r.storage_uri);
      } catch {
        // 留下的加密块随事项删除一并清除
      }
  });
}

export function stageImport(deps: PageDeps, art: ArtRow, userId: string, f: { filename: string; bytes: Buffer; external: boolean; baseId?: string | null }): ImportRow {
  if (!/\.docx$/i.test(f.filename)) throw new DomainError("unsupported_file", /\.docm?$|\.dot[xm]?$|\.wps$/i.test(f.filename) ? "只能导入 .docx 格式：请在 Word 或 WPS 里另存为 .docx 后再导入" : "这不是 Word 文档，不能作为修改稿导入", 422);
  try {
    projectDocx(f.bytes);
  } catch {
    throw new DomainError("unsupported_file", "这份 Word 文件读不开（可能加了密码，或文件不完整）", 422);
  }
  sweepImports(deps);
  const versions = lineageVersions(deps, art);
  const latest = versions[versions.length - 1]!;
  const named = f.baseId ?? readBaseline(f.bytes);
  const base = versions.some((v) => v.artifact_version_id === named) ? named : null;
  if (f.baseId && !base) throw new DomainError("validation", "选的不是这份文书的版本", 422);
  if (!base && named) {
    const other = artOf(deps, named);
    if (other && other.matter_id === art.matter_id) throw new DomainError("conflict", `这份文件是从〈${other.filename}〉导出的，不是这一份。请到那份成果的页面导入`, 409, { reason: "other_artifact", artifact_version_id: named });
  }
  const put = deps.blobs.put(f.bytes, art.matter_id);
  const row: ImportRow = { import_id: newId("workItem"), tenant_id: art.tenant_id, user_id: userId, matter_id: art.matter_id, artifact_version_id: latest.artifact_version_id, base_version_id: base, filename: f.filename.slice(0, 200), storage_uri: put.storage_uri, external: f.external ? 1 : 0, created_at: new Date().toISOString() };
  deps.db.run(`INSERT INTO word_imports (import_id, tenant_id, user_id, matter_id, artifact_version_id, base_version_id, filename, storage_uri, external, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`, [row.import_id, row.tenant_id, row.user_id, row.matter_id, row.artifact_version_id, row.base_version_id, row.filename, row.storage_uri, row.external, row.created_at]);
  return row;
}

export function importOf(deps: PageDeps, importId: string, userId: string): ImportRow {
  const r = deps.db.get<ImportRow>(`SELECT * FROM word_imports WHERE import_id = ? AND user_id = ?`, [importId, userId]);
  if (!r) throw new DomainError("not_found", "这次导入已经失效，请重新选文件", 404);
  return r;
}

export function setImport(deps: PageDeps, r: ImportRow, p: { base_version_id?: string | null; external?: boolean }): ImportRow {
  if (p.base_version_id) {
    const art = artOf(deps, r.artifact_version_id)!;
    if (!lineageVersions(deps, art).some((v) => v.artifact_version_id === p.base_version_id)) throw new DomainError("validation", "选的不是这份文书的版本", 422);
    deps.db.run(`UPDATE word_imports SET base_version_id = ? WHERE import_id = ?`, [p.base_version_id, r.import_id]);
  }
  if (p.external !== undefined) deps.db.run(`UPDATE word_imports SET external = ? WHERE import_id = ?`, [p.external ? 1 : 0, r.import_id]);
  return importOf(deps, r.import_id, r.user_id);
}

export const cancelImport = (deps: PageDeps, r: ImportRow): void => drop(deps, r);

/** 最新版；看预览期间又出了新版本（自己保存了、同事的到了）的，一律拿最新的重新比。 */
function latestOf(deps: PageDeps, r: ImportRow): ArtRow {
  const art = artOf(deps, r.artifact_version_id);
  if (!art) throw new DomainError("not_found", "找不到这份成果", 404);
  const vs = lineageVersions(deps, art);
  return artOf(deps, vs[vs.length - 1]?.artifact_version_id ?? art.artifact_version_id)!;
}

const texts = (p: DocProjection) => p.blocks.map((b) => ({ text: (b.changes.some((c) => c.kind === "insert_block" || c.kind === "insert_row") ? "⁠" : "") + (b.base || b.text), slot: b.cell ? `${b.cell.table}-${b.cell.row}-${b.cell.col}` : null }));

interface Names {
  main: string;
  map: Map<string, string>;
  /** 显示名 → 成员（外部的、没有账号的不在里面） */
  users: Record<string, string>;
}

/** 指认 → 文件里用的作者名。成员用他在这份文书里已有的名字；没有账号的加后缀，免得和成员重名。 */
function namesFor(deps: ImportDeps, r: ImportRow, cur: ArtRow, o: ImportOptions): Names {
  const known = authorsOf(cur, null);
  const users: Record<string, string> = {};
  const taken = new Set(Object.keys(known));
  const one = (w: Who): string => {
    if ("user_id" in w) {
      if (r.external) throw new DomainError("validation", "来自外部的回稿不能记成本所成员的修改", 422);
      if (!deps.isMember(r.matter_id, w.user_id)) throw new DomainError("validation", "改稿人须是这个事项的成员；不是成员的请写名字", 422);
      const have = Object.entries({ ...known, ...users }).find(([n, u]) => u === w.user_id && !isAiAuthor(n))?.[0];
      if (have) {
        users[have] = w.user_id;
        return have;
      }
      const name = (deps.memberName(w.user_id) ?? "本所律师").slice(0, 40);
      const n = taken.has(name) ? `${name}（本所）` : name;
      users[n] = w.user_id;
      taken.add(n);
      return n;
    }
    const name = String(w.name ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!name) throw new DomainError("validation", r.external ? "请写明是谁的回稿（例如“对方律师”）" : "请写明是谁改的", 422);
    return `${name}（${r.external ? "外部" : "Word 导入"}）`;
  };
  const main = one(o.who);
  return { main, map: new Map(Object.entries(o.authors ?? {}).map(([k, w]) => [k, one(w)])), users };
}

function inputOf(deps: ImportDeps, r: ImportRow, cur: ArtRow, n: { main: string; map: ReadonlyMap<string, string> }): MergeInput {
  const base = artOf(deps, r.base_version_id!)!;
  const same = base.artifact_version_id === cur.artifact_version_id;
  const bk = blockKeysOf(deps, base).keys;
  const at = new Map(bk.map((k, i) => [k, i]));
  return { base: originalBytes(deps, base), incoming: restoreStyleIds(deps.blobs.read(r.storage_uri), originalBytes(deps, base)), current: originalBytes(deps, cur), same, author: n.main, authors: n.map, ...(same ? {} : { currentToBase: blockKeysOf(deps, cur).keys.map((k) => at.get(k) ?? null) }) };
}

const ordinal = (deps: PageDeps, art: ArtRow, id: string): number => lineageVersions(deps, art).findIndex((v) => v.artifact_version_id === id) + 1;

/** 导入页要的全部内容。没有认出基准的只返回版本列表，让律师选。 */
export function importView(deps: ImportDeps, r: ImportRow, o: ImportOptions | null): Record<string, unknown> {
  const cur = latestOf(deps, r);
  const versions = lineageVersions(deps, cur);
  const head = {
    import_id: r.import_id,
    filename: r.filename,
    external: r.external === 1,
    artifact_version_id: cur.artifact_version_id,
    current_version: ordinal(deps, cur, cur.artifact_version_id),
    base_version_id: r.base_version_id,
    base_version: r.base_version_id ? ordinal(deps, cur, r.base_version_id) : null,
    versions: versions.map((v, i) => ({ artifact_version_id: v.artifact_version_id, version: i + 1, at: v.created_at, by: v.created_by })),
    dirty: !!draftOf(deps, cur.artifact_version_id, r.user_id),
  };
  if (!r.base_version_id) return { ...head, needs_base: true, plan: null };
  // 预览时还没指认：先用占位名算，认完再算一次
  const names = o ? namesFor(deps, r, cur, o) : { main: r.external ? "外部（待指认）" : "改稿人（待指认）", map: new Map<string, string>(), users: {} };
  const plan = planImport(inputOf(deps, r, cur, names));
  const base = projectDocx(originalBytes(deps, artOf(deps, r.base_version_id)!));
  return { ...head, needs_base: false, plan: { ...plan, comments: plan.comments.map((c, i) => ({ ...c, id: `m${i + 1}` })) }, unlike: plan.aligned < 0.5 && base.blocks.filter((b) => b.text.trim()).length >= 3 };
}

export interface ImportChoice {
  options: ImportOptions;
  /** 看过的“需要你看一眼的” */
  seen: string[];
  conflicts: Record<string, ConflictChoice>;
  /** 批注提出人（缺省同改稿人） */
  commentBy?: Who | undefined;
}

export interface ImportDone {
  art: ArtRow;
  plan: MergePlan;
  requests: number;
  todo: LookItem[];
}

/** 导入成新版本。调用方在事务里。 */
export function importWord(deps: ImportDeps, r: ImportRow, c: ImportChoice): ImportDone {
  let cur = latestOf(deps, r);
  if (draftOf(deps, cur.artifact_version_id, r.user_id)) {
    // 自己还没保存的改动先合成一版，再往上叠；预览时看到的“现在的版本”就变了，请律师再看一眼
    commitDraft(deps, cur.artifact_version_id, r.user_id);
    cur = latestOf(deps, r);
  }
  if (!r.base_version_id) throw new DomainError("validation", "请先选这份文件是从哪一版导出的", 422, { reason: "needs_base" });
  const names = namesFor(deps, r, cur, c.options);
  const input = inputOf(deps, r, cur, names);
  const plan = planImport(input);
  const unseen = plan.look.filter((l) => !c.seen.includes(l.id));
  if (unseen.length > 0) throw new DomainError("validation", `还有 ${unseen.length} 处需要你看一眼`, 422, { reason: "unseen", look: unseen.map((l) => l.id) });
  const choices = new Map<string, ConflictChoice>(Object.entries(c.conflicts ?? {}));
  const done = applyImport(input, choices);
  // 别人写的字：正文之外的部件、批注、作者名也一起识别
  deps.learn?.(r.matter_id, [docxAllPartsText(input.incoming), ...done.comments.map((x) => x.text), ...plan.authors.map((a) => a.name), ...[...names.map.values(), names.main]].filter((t) => t.trim()));
  const made = registerMerged(deps, { cur, bytes: done.docx, userId: r.user_id, authors: { ...authorsOf(cur, null), ...names.users }, extra: { imported: { filename: r.filename, by: r.user_id, external: r.external === 1 } }, tool: "word.import" });
  const held = r.external === 1 || isHeldArtifact(deps, cur.artifact_version_id);
  if (held) deps.db.run(`INSERT INTO held_artifacts (artifact_version_id, matter_id, held_by, at) VALUES (?,?,?,?)`, [made.art.artifact_version_id, r.matter_id, r.user_id, new Date().toISOString()]);

  const raiser = (w: Who | undefined): { raisedBy: string | null; raisedName?: string } => {
    if (w && "user_id" in w) {
      if (!deps.isMember(r.matter_id, w.user_id)) throw new DomainError("validation", "提出人须是这个事项的成员；不是成员的请写名字", 422);
      return { raisedBy: w.user_id };
    }
    return { raisedBy: null, raisedName: (w && "name" in w && w.name.trim() ? w.name.trim() : "对方").slice(0, 40) };
  };
  const by = raiser(c.commentBy ?? c.options.who);
  let n = 0;
  const keyAt = (block: number | null): string[] => {
    if (block === null) return [];
    // direct 时是新版本里的位置，否则是导入前那一版的位置（键沿用）
    const k = plan.direct ? made.keys[block] : blockKeysOf(deps, cur).keys[block];
    return k && made.keys.includes(k) ? [k] : [];
  };
  const add = (text: string, block: number | null, quote: string | null, extra: { key?: string; resolved?: boolean } = {}): void => {
    const rec = addRequest(deps, made.art, { userId: r.user_id, blocks: keyAt(block), text, quote, source: r.external ? "external" : "word_comment", ...by, held, ...(extra.key ? { commentKey: extra.key } : {}) });
    if (extra.resolved) setRequestStatus(deps, r.matter_id, rec.subject_id, r.user_id, "done", { note: "在 Word 里已标为解决", artifactVersionId: made.art.artifact_version_id, held });
    n++;
  };
  for (const m of done.comments as ImportedComment[]) if (m.text.trim()) add(m.text, m.block, m.quote || null, { key: commentKey(m), resolved: m.resolved });
  // 叠不上的：不静默丢，变成一条意见由律师手工处理
  for (const t of done.todo) add(`导入时没能写进新版本，请手工处理（${t.where}）：${t.before ? `“${t.before}”` : "（原来没有）"}改为${t.after ? `“${t.after}”` : "（删除）"}`, t.block, null);
  drop(deps, r);
  return { art: made.art, plan, requests: n, todo: done.todo };
}

/** 登记合并出来的版本：段落键按“拒绝全部修改之后等于现在的版本”对，比按文字猜准；对方新加的段标“需要重新对应”。 */
function registerMerged(deps: PageDeps, r: { cur: ArtRow; bytes: Buffer; userId: string; authors: Record<string, string>; extra: Partial<DraftInfo>; tool: string }): { art: ArtRow; keys: string[] } {
  const parent = blockKeysOf(deps, r.cur);
  const was = projectDocx(originalBytes(deps, r.cur));
  const now = projectDocx(r.bytes);
  const map = alignItems(texts(was), texts(now));
  const made = registerVersion(deps, { parent: r.cur, userId: r.userId, bytes: r.bytes, authors: r.authors, blockKeys: map.map((i, j) => (i === null ? `new-${j}` : parent.keys[i]!)), extra: r.extra, tool: r.tool, flagNew: true });
  learnHumanText(deps, r.cur.matter_id, now);
  return made;
}

// ─── 两人各改出一版 ───

function mergeInput(deps: PageDeps, keep: ArtRow, other: ArtRow): MergeInput & { users: Record<string, string> } {
  // 共同的祖先：沿 baseline 往上找
  const chain = new Set<string>();
  for (let a: ArtRow | null = keep; a && !chain.has(a.artifact_version_id); a = a.baseline_id ? artOf(deps, a.baseline_id) : null) chain.add(a.artifact_version_id);
  let base: ArtRow | null = other;
  while (base && !chain.has(base.artifact_version_id)) base = base.baseline_id ? artOf(deps, base.baseline_id) : null;
  if (!base) throw new DomainError("conflict", "这两版没有共同的来源，只能选一版", 409);
  const known = { ...authorsOf(other, null), ...authorsOf(keep, null) };
  const name = Object.entries(known).find(([n, u]) => u === other.created_by && !isAiAuthor(n))?.[0] ?? (deps.memberName(other.created_by) ?? "同事").slice(0, 40);
  const bk = blockKeysOf(deps, base).keys;
  const at = new Map(bk.map((k, i) => [k, i]));
  return {
    base: originalBytes(deps, base),
    incoming: originalBytes(deps, other),
    current: originalBytes(deps, keep),
    same: base.artifact_version_id === keep.artifact_version_id,
    currentToBase: blockKeysOf(deps, keep).keys.map((k) => at.get(k) ?? null),
    author: name,
    // 两版都是产品里登记的：作者名可信，原样保留（助手的还是助手的）
    keepAuthors: true,
    users: { ...known, [name]: Object.hasOwn(known, name) ? known[name]! : other.created_by },
  };
}

/**
 * 两版能不能合：改的不是同一段的 conflicts 为空。三个人各改了一版的，一次合一版：第二版要和合好的稿子比，
 * 先算出来的取舍对不上；合完一版，剩下的会接着提示。
 */
export function mergePreview(deps: PageDeps, keepId: string): { other: ArtRow; plan: MergePlan; more: number }[] {
  const keep = artOf(deps, keepId);
  if (!keep) throw new DomainError("not_found", "找不到这份成果", 404);
  const rivals = rivalsOf(deps, keep);
  return rivals.slice(0, 1).map((other) => ({ other, plan: planImport(mergeInput(deps, keep, other)), more: rivals.length - 1 }));
}

function rivalsOf(deps: PageDeps, keep: ArtRow): ArtRow[] {
  const versions = lineageVersions(deps, keep);
  const latest = versions[versions.length - 1];
  const group = latest ? [...concurrentVersions(versions), latest] : [];
  if (group.length < 2 || !group.some((v) => v.artifact_version_id === keep.artifact_version_id)) throw new DomainError("conflict", "现在没有需要取舍的版本", 409);
  return group.filter((v) => v.artifact_version_id !== keep.artifact_version_id).map((v) => artOf(deps, v.artifact_version_id)!);
}

/** 以 keep 为准，把另一版的改动叠上来，作为同事的待处理修改。调用方在事务里。 */
export function mergeVersions(deps: PageDeps, keepId: string, userId: string, choices: ReadonlyMap<string, ConflictChoice>, otherId: string | null = null): { art: ArtRow; todo: LookItem[]; merged: number } {
  commitDraft(deps, keepId, userId);
  let keep = artOf(deps, keepId)!;
  // 自己的工作副本刚合成版本的，以新版本为准
  const child = lineageVersions(deps, keep).findLast((v) => v.baseline_id === keepId && v.created_by === userId);
  if (child) keep = artOf(deps, child.artifact_version_id)!;
  const other = rivalsOf(deps, keep).find((v) => otherId === null || v.artifact_version_id === otherId);
  if (!other) throw new DomainError("conflict", "这一版刚刚有人处理过了，请刷新后再看", 409);
  const i = mergeInput(deps, keep, other);
  const r = applyImport(i, choices);
  const todo = r.todo;
  const made = registerMerged(deps, { cur: keep, bytes: r.docx, userId, authors: { ...authorsOf(keep, null), ...i.users }, extra: { over: [other.artifact_version_id] }, tool: "draft.merge" });
  for (const t of todo) addRequest(deps, made.art, { userId, blocks: [], text: `合并时没能写进来，请手工处理（${t.where}）：${t.before ? `“${t.before}”` : "（原来没有）"}改为${t.after ? `“${t.after}”` : "（删除）"}`, source: "member" });
  return { art: made.art, todo, merged: r.plan.changes };
}

// ─── 拖进材料区的文件 ───

/** 这份 Word 是不是本事项某份成果的修改稿：先看文件里记的基准版本，再看文字有多像。 */
export function looksLikeArtifact(deps: PageDeps, matterId: string, filename: string, bytes: Buffer): { artifact_version_id: string; filename: string; sure: boolean } | null {
  if (!/\.docx$/i.test(filename)) return null;
  const rows = deps.db.all<ArtRow>(`SELECT * FROM artifact_versions WHERE matter_id = ? AND filename LIKE '%.docx' AND status NOT IN ('blocked','withdrawn','superseded') ORDER BY created_at DESC LIMIT 60`, [matterId]);
  const latest = (a: ArtRow): ArtRow => artOf(deps, lineageVersions(deps, a).at(-1)?.artifact_version_id ?? a.artifact_version_id)!;
  let base: string | null = null;
  try {
    base = readBaseline(bytes);
  } catch {
    return null;
  }
  const hit = rows.find((a) => a.artifact_version_id === base);
  if (hit) return { artifact_version_id: latest(hit).artifact_version_id, filename: latest(hit).filename, sure: true };
  const seen = new Set<string>();
  let best: { a: ArtRow; s: number } | null = null;
  for (const r of rows) {
    const a = latest(r);
    if (seen.has(a.artifact_version_id)) continue;
    seen.add(a.artifact_version_id);
    if (seen.size > 12) break;
    try {
      const s = docSimilarity(originalBytes(deps, a), bytes);
      if (s >= 0.6 && (!best || s > best.s)) best = { a, s };
    } catch {
      // 读不开的成果跳过
    }
  }
  return best ? { artifact_version_id: best.a.artifact_version_id, filename: best.a.filename, sure: false } : null;
}

/** 导出内部版时，处理过的意见对应的 Word 批注标“已解决”。 */
export const resolvedCommentKeys = (deps: PageDeps, art: ArtRow): Set<string> => new Set(listRequests(deps, art).filter((q) => q.comment_key && (q.status === "done" || q.status === "declined")).map((q) => q.comment_key!));

/**
 * 成果页（V55 B1a/B1b；04 §3.5、§5.1，06 §5.1、§5.2）：段落投影、工作副本、直接改字、逐处取舍、意见、版本。
 *
 * - 版本文件（带原生修订与批注的 Word）是真相；这里只读它、在工作副本上改它，一次编辑会话合成一个版本。
 * - 工作副本是还原真名后的原文形态：律师看到的和改的是同一份文字，改动不用再在代号与真名之间来回换位置。
 *   合成版本时登记 manifest.draft.form = "original"；之后给模型看的部分照常在出站前换成代号。
 * - 修改来自谁：AI 的作者名是固定的；本所同事的作者名登记在 manifest.draft.authors（名字 → 成员），由产品写入；其余一律算外部。
 *   原件里碰巧有同名作者的，产品写入时给本人的名字加“（本所）”，不会把对方的修改认成自己人的。
 * - 取舍规则在这里执行，不靠界面：AI 与外部来源一次只能接受一处；成员的可以按人全部接受；全部拒绝都可以。
 */
import type { HarvestResult } from "./learned.ts";
import { createHash, randomUUID } from "node:crypto";
import { alignItemsOf, BLOCK_RULE_VERSION, childBlockKeys, deleteBlock, editBlockText, insertBlocksAfter, projectDocx, resolveChanges, rootBlockKeys, trackedOutsideBody, type AlignItem, type BlockChange, type BlockView, type DocProjection, type Resolution } from "@zr-legal/docx-engine";
import { DomainError, newId } from "@zr-legal/domain";
import type { BlobStore } from "../blobs.ts";
import { restoreArtifactBytes } from "./export-restore.ts";
import type { FlowDeps } from "./review-flow.ts";
import { LAWYER_APPROVED_AUTHOR } from "./review-cards.ts";
import { AI_REVISION_AUTHOR } from "./structured-patch.ts";
import { WORK_RECORD_MAX_BYTES, latestBySubject, listRecords, writeRecord, type RequestSource, type RequestStatus, type WorkRecord } from "./work-records.ts";

export interface PageDeps extends FlowDeps {
  blobs: BlobStore;
  /** 代号还原（没有启用令牌化时为 null） */
  restore: ((matterId: string, text: string) => { text: string; restored: number; unknown: string[] }) | null;
  memberName: (userId: string) => string | null;
  /**
   * 把不是助手写的文字完整识别一遍，新认出的姓名进事项代号表。成果里的文字之后按“只换已知名单”出站（助手读回、复核、修改任务），
   * 律师亲手写进去的、导入带回来的新名字没在名单里就会以明文出去——所以登记版本前先学一遍。没有启用令牌化时不传。
   */
  learn?: (matterId: string, texts: readonly string[]) => void;
  /** 本人的一次编辑会话合成版本后：他改过的段落改前、改后各是什么（“我的写法”从这里学） */
  onOwnEdits?: (artifactVersionId: string, userId: string, pairs: readonly EditPair[]) => HarvestResult;
}

export interface EditPair {
  before: string;
  after: string;
}

/** 律师、同事、对方写的段落（有非 AI 修改的段）：登记版本与发起修改任务前先完整识别。 */
export function learnHumanText(deps: PageDeps, matterId: string, p: DocProjection): void {
  if (!deps.learn) return;
  const texts = p.blocks.filter((b) => b.changes.some((c) => !isAiAuthor(c.author))).map((b) => b.text).filter((t) => t.trim());
  if (texts.length > 0) deps.learn(matterId, texts);
}

export interface ArtRow {
  artifact_version_id: string;
  tenant_id: string;
  matter_id: string;
  run_id: string | null;
  kind: string;
  version: number;
  baseline_id: string | null;
  audience: string;
  status: string;
  filename: string;
  sha256: string;
  storage_uri: string;
  open_items: string;
  manifest: string | null;
  created_by: string;
  created_at: string;
  lineage: string | null;
}

export type ChangeOrigin = "self" | "member" | "ai" | "external";

export interface DraftInfo {
  /** original：版本文件里是真名原文；缺省按种类（律师原件派生的是原文，助手写的是代号形态）。 */
  form?: "original";
  /** 产品写入的成员作者名 → 成员编号 */
  authors?: Record<string, string>;
  by?: string;
  /** Word 导回（C2）：文件名、导入者 */
  imported?: { filename: string; by: string; external?: boolean };
  /** 整版取舍：以本版的上一版为准，落选的是哪一版 */
  over?: string[];
  /** 登记时算好的段落键（同事电脑直接用，不受各自代号表差异影响） */
  keys?: { rule: number; keys: string[] };
  /** 这一稿定的目标篇幅（见 text-length.ts） */
  length_target?: unknown;
}

export interface DraftRow {
  base_version_id: string;
  user_id: string;
  matter_id: string;
  rev: number;
  storage_uri: string;
  sha256: string;
  touched: string;
  running: string | null;
  opened_at: string;
  updated_at: string;
  /** 这次修改定的目标篇幅（见 text-length.ts） */
  length_target?: string | null;
}

export interface DisposedItem {
  block: string;
  action: "accept" | "reject";
  origin: ChangeOrigin;
  author: string;
  before: string;
  after: string;
}

interface Touched {
  disposed: DisposedItem[];
  /** 本人直接改过的段（AI 修改任务期间据此把 AI 对这一段的结果降为建议） */
  self: Record<string, number>;
  /** 处理过的意见（合成版本时写状态事件指向新版本） */
  requests: string[];
  /** 本次会话里有没有 AI 修改 */
  ai: boolean;
  authors: Record<string, string>;
  /** 工作副本每一段的身份，逐次改动跟着走（整句改写后按文字比对认不出来）；段数对不上时退回比对 */
  keys?: string[];
}

const sha256Hex = (b: string | Buffer): string => createHash("sha256").update(b).digest("hex");
export const parseManifest = (art: Pick<ArtRow, "manifest">): Record<string, any> & { draft?: DraftInfo } => {
  try {
    const m = JSON.parse(art.manifest ?? "{}");
    return m && typeof m === "object" ? m : {};
  } catch {
    return {};
  }
};

export function artOf(deps: Pick<PageDeps, "db">, id: string): ArtRow | null {
  return deps.db.get<ArtRow>(`SELECT * FROM artifact_versions WHERE artifact_version_id = ?`, [id]) ?? null;
}

/** 版本文件的原文形态（真名）：成果页、签发页、导出都从这里读，不各自还原。 */
export function originalBytes(deps: PageDeps, art: ArtRow): Buffer {
  const buf = deps.blobs.read(art.storage_uri);
  if (sha256Hex(buf) !== art.sha256) throw new DomainError("hash_mismatch", "成果文件 hash 与登记不符（完整性校验失败）", 500);
  if (!deps.restore || parseManifest(art).draft?.form === "original") return buf;
  const r = restoreArtifactBytes(art.filename, buf, (t) => deps.restore!(art.matter_id, t));
  return r.changed ? r.bytes : buf;
}

// ─── 段落的稳定键 ───

/**
 * 一个版本的段落键：沿 baseline 链往上对齐，对得上的沿用父版本的键。键只由文件内容推出，各台电脑算出来一样；算过的缓存在 doc_block_keys。
 * 对齐用登记的字节（不还原）：各台电脑的代号表可能差几个名字，还原之后对齐会让键不一致。
 */
export function blockKeysOf(deps: PageDeps, art: ArtRow, depth = 0): { keys: string[]; items: AlignItem[] } {
  const buf = deps.blobs.read(art.storage_uri);
  const items = alignItemsOf(projectDocx(buf));
  // 随版本登记的键（成果页保存的版本都有）：同事电脑照用；规则变了或段数对不上的再重算
  const own = parseManifest(art).draft?.keys;
  if (own && own.rule === BLOCK_RULE_VERSION && Array.isArray(own.keys) && own.keys.length === items.length && own.keys.every((k) => /^b[0-9a-f]{14}$/.test(k))) return { keys: own.keys, items };
  const cached = deps.db.get<{ rule_version: number; keys: string }>(`SELECT rule_version, keys FROM doc_block_keys WHERE artifact_version_id = ?`, [art.artifact_version_id]);
  if (cached && cached.rule_version === BLOCK_RULE_VERSION) {
    const keys = JSON.parse(cached.keys) as string[];
    if (keys.length === items.length) return { keys, items };
  }
  const parent = art.baseline_id && depth < 200 ? artOf(deps, art.baseline_id) : null;
  let keys: string[];
  if (parent && parent.matter_id === art.matter_id && /\.docx$/i.test(parent.filename)) {
    const p = blockKeysOf(deps, parent, depth + 1);
    // 父版本是代号形态、本版是原文形态时，先把父版本还原再对齐，否则含名字的段落全被认成改过
    const sameForm = (parseManifest(parent).draft?.form ?? "") === (parseManifest(art).draft?.form ?? "");
    keys = childBlockKeys({ items: sameForm ? p.items : alignItemsOf(projectDocx(originalBytes(deps, parent))), keys: p.keys }, { items, fileSha: art.sha256 });
  } else keys = rootBlockKeys(art.sha256, items.length);
  deps.db.run(
    `INSERT INTO doc_block_keys (artifact_version_id, matter_id, rule_version, keys) VALUES (?,?,?,?) ON CONFLICT (artifact_version_id) DO UPDATE SET rule_version = excluded.rule_version, keys = excluded.keys`,
    [art.artifact_version_id, art.matter_id, BLOCK_RULE_VERSION, JSON.stringify(keys)],
  );
  return { keys, items };
}

// ─── 版本 ───

interface VersionLite {
  artifact_version_id: string;
  version: number;
  baseline_id: string | null;
  created_by: string;
  created_at: string;
  status: string;
  manifest: string | null;
  sha256: string;
}

export function lineageVersions(deps: Pick<PageDeps, "db">, art: ArtRow): VersionLite[] {
  return deps.db.all<VersionLite>(
    `SELECT artifact_version_id, version, baseline_id, created_by, created_at, status, manifest, sha256 FROM artifact_versions WHERE matter_id = ? AND kind = ? AND audience = ? AND lineage IS ? AND status <> 'superseded' ORDER BY version`,
    [art.matter_id, art.kind, art.audience, art.lineage],
  );
}

/**
 * 两人各改出一个版本（06 §5.5）：和最新版不在同一条链上（但有共同的来源）、自己也没有后续版本、且没有被“以某一版为准”处理过的版本。
 * 各自连存了几版的也算：只看最末那一版。
 */
export function concurrentVersions(versions: readonly VersionLite[]): VersionLite[] {
  const latest = versions[versions.length - 1];
  if (!latest) return [];
  const by = new Map(versions.map((v) => [v.artifact_version_id, v]));
  const chain = new Set<string>();
  for (let v: VersionLite | undefined = latest; v && !chain.has(v.artifact_version_id); v = v.baseline_id ? by.get(v.baseline_id) : undefined) chain.add(v.artifact_version_id);
  const parents = new Set(versions.map((v) => v.baseline_id).filter((x): x is string => !!x));
  const over = new Set(versions.flatMap((v) => parseManifest({ manifest: v.manifest }).draft?.over ?? []));
  const forked = (v: VersionLite): boolean => {
    const seen = new Set<string>();
    for (let x: VersionLite | undefined = v; x && !seen.has(x.artifact_version_id); x = by.get(x.baseline_id!)) {
      seen.add(x.artifact_version_id);
      if (!x.baseline_id) return false;
      if (chain.has(x.baseline_id)) return true;
    }
    return false;
  };
  return versions.filter((v) => !chain.has(v.artifact_version_id) && !parents.has(v.artifact_version_id) && !over.has(v.artifact_version_id) && forked(v));
}

/** 这一版还能不能接着改：最新版，或并行改出来、还没取舍的那一版。 */
const editable = (versions: readonly VersionLite[], id: string): boolean => versions[versions.length - 1]?.artifact_version_id === id || concurrentVersions(versions).some((v) => v.artifact_version_id === id);

// ─── 工作副本 ───

export const draftOf = (deps: Pick<PageDeps, "db">, baseId: string, userId: string): DraftRow | null =>
  deps.db.get<DraftRow>(`SELECT * FROM doc_drafts WHERE base_version_id = ? AND user_id = ?`, [baseId, userId]) ?? null;

const touchedOf = (d: DraftRow | null): Touched => ({ disposed: [], self: {}, requests: [], ai: false, authors: {}, ...(d ? (JSON.parse(d.touched) as Partial<Touched>) : {}) });

export function workingBytes(deps: PageDeps, art: ArtRow, userId: string): Buffer {
  const d = draftOf(deps, art.artifact_version_id, userId);
  return d ? deps.blobs.read(d.storage_uri) : originalBytes(deps, art);
}

/** 已经在文件里出现、不是产品写入的作者名（同名时本人改用“（本所）”后缀）。 */
function foreignAuthors(p: DocProjection, known: Record<string, string>): Set<string> {
  const s = new Set<string>();
  for (const b of p.blocks) for (const c of b.changes) if (!known[c.author] && !isAiAuthor(c.author)) s.add(c.author);
  for (const c of p.comments) if (!known[c.author] && !isAiAuthor(c.author)) s.add(c.author);
  return s;
}

/** 助手写的修改的作者名。不看“像不像”，只认产品自己用过的两个写法。 */
export const isAiAuthor = (a: string): boolean => a === AI_REVISION_AUTHOR || a === "Kimi Work 法律发行版（AI 建议）";

/**
 * 作者名 → 成员。审查工作台生成的修订稿：每一处都是律师逐张决定过的卡片（manifest 绑着逐卡决定），作者写“律师审定”，
 * 按生成它的律师算，不要求到成果页再逐处确认一遍（06 §5.8）。没有逐卡决定记录的同名作者不认。
 */
export const authorsOf = (art: ArtRow, d: DraftRow | null): Record<string, string> => {
  const m = parseManifest(art);
  return { ...(Array.isArray(m.lawyer_decisions) ? { [LAWYER_APPROVED_AUTHOR]: String(m.draft?.authors?.[LAWYER_APPROVED_AUTHOR] ?? art.created_by) } : {}), ...(m.draft?.authors ?? {}), ...touchedOf(d).authors };
};

export function originOfAuthor(author: string, authors: Record<string, string>, userId: string): ChangeOrigin {
  if (isAiAuthor(author)) return "ai";
  // hasOwn：作者名来自文件，可能是任何字
  if (Object.hasOwn(authors, author)) return authors[author] === userId ? "self" : "member";
  return "external";
}

function authorNameFor(deps: PageDeps, art: ArtRow, d: DraftRow | null, p: DocProjection, userId: string): string {
  const known = authorsOf(art, d);
  const mine = Object.entries(known).find(([, u]) => u === userId)?.[0];
  if (mine) return mine;
  const base = (deps.memberName(userId) ?? "本所律师").slice(0, 40);
  const taken = new Set([...foreignAuthors(p, known), ...Object.keys(known)]);
  for (const n of [base, `${base}（本所）`, ...Array.from({ length: 20 }, (_x, i) => `${base}（本所 ${i + 2}）`)]) if (!taken.has(n)) return n;
  return `${base}（${userId.slice(-6)}）`;
}

interface Loaded {
  art: ArtRow;
  draft: DraftRow | null;
  bytes: Buffer;
  projection: DocProjection;
  keys: string[];
}

/** 工作副本（没有就是版本本身）的投影与键。工作副本里新加的段落取临时键，合成版本后换成正式的。 */
export function load(deps: PageDeps, art: ArtRow, userId: string): Loaded {
  if (!/\.docx$/i.test(art.filename)) throw new DomainError("unsupported_file", "只有 Word 成果能在这里改；表格请下载后修改", 422);
  const draft = draftOf(deps, art.artifact_version_id, userId);
  const base = blockKeysOf(deps, art);
  const original = originalBytes(deps, art);
  const bytes = draft ? deps.blobs.read(draft.storage_uri) : original;
  const projection = projectDocx(bytes);
  if (!draft) return { art, draft, bytes, projection, keys: base.keys };
  const tracked = touchedOf(draft).keys;
  if (tracked?.length === projection.blocks.length) return { art, draft, bytes, projection, keys: tracked };
  const baseItems = alignItemsOf(projectDocx(original));
  return { art, draft, bytes, projection, keys: childBlockKeys({ items: baseItems, keys: base.keys }, { items: alignItemsOf(projection), fileSha: `draft:${art.artifact_version_id}:${userId}` }) };
}

function indexOfKey(l: Loaded, key: string): number {
  const i = l.keys.indexOf(key);
  if (i < 0) throw new DomainError("stale_change", "这一段已经不在这一版里了，请刷新后再改", 409);
  return i;
}

/** 写入工作副本。expectRev：界面拿着的修订号；对不上说明另一个窗口或 AI 任务已经写过，整体不写。 */
function saveDraft(deps: PageDeps, l: Loaded, userId: string, bytes: Buffer, t: Touched, keys: readonly string[] = l.keys): DraftRow {
  const { db, blobs } = deps;
  const projection = projectDocx(bytes);
  t.keys = keys.length === projection.blocks.length ? [...keys] : childBlockKeys({ items: alignItemsOf(l.projection), keys: l.keys }, { items: alignItemsOf(projection), fileSha: `draft:${l.art.artifact_version_id}:${randomUUID()}` });
  const put = blobs.put(bytes, l.art.matter_id);
  const now = new Date().toISOString();
  const prev = l.draft;
  db.run(
    `INSERT INTO doc_drafts (base_version_id, user_id, tenant_id, matter_id, rev, storage_uri, sha256, touched, running, opened_at, updated_at) VALUES (?,?,?,?,1,?,?,?,NULL,?,?)
     ON CONFLICT (base_version_id, user_id) DO UPDATE SET rev = rev + 1, storage_uri = excluded.storage_uri, sha256 = excluded.sha256, touched = excluded.touched, updated_at = excluded.updated_at`,
    [l.art.artifact_version_id, userId, l.art.tenant_id, l.art.matter_id, put.storage_uri, put.sha256, JSON.stringify(t), now, now],
  );
  dropBlob(deps, prev?.storage_uri ?? null, put.storage_uri);
  notePresence(deps, l.art, userId, true);
  return draftOf(deps, l.art.artifact_version_id, userId)!;
}

// ─── 同事正在改、同事改了什么（C4；06 §5.4） ───

/** 开始改、每隔这么久还在改的，告诉同事一次；超过两倍没有新消息就不再显示。 */
export const PRESENCE_EVERY_MS = 10 * 60_000;
const rootOf = (deps: Pick<PageDeps, "db">, art: ArtRow): string => lineageVersions(deps, art)[0]?.artifact_version_id ?? art.artifact_version_id;
const isTeam = (deps: Pick<PageDeps, "db">, matterId: string): boolean => deps.db.get<{ s: string }>(`SELECT collab_scope AS s FROM matters WHERE matter_id = ?`, [matterId])?.s === "team";

function notePresence(deps: PageDeps, art: ArtRow, userId: string, on: boolean): void {
  // 只留在本机的外部回稿：同事看不到这一版，也不说在改
  if (!isTeam(deps, art.matter_id) || isHeld(deps, art.artifact_version_id)) return;
  const root = rootOf(deps, art);
  const last = listRecords<{ on: boolean }>(deps, art.matter_id, ["edit.presence"], root).findLast((r) => r.author === userId);
  if (on ? last?.body.on && Date.now() - Date.parse(last.at) < PRESENCE_EVERY_MS : !last?.body.on) return;
  writeRecord(deps, { matterId: art.matter_id, kind: "edit.presence", subjectId: root, author: userId, body: { artifact_version_id: art.artifact_version_id, on } });
}

/** 正在改这份文书的同事（可能有几分钟延迟）。 */
export function editingNow(deps: PageDeps, art: ArtRow, userId: string, now = Date.now()): { user_id: string; at: string }[] {
  const last = new Map<string, { on: boolean; at: string }>();
  for (const r of listRecords<{ on: boolean }>(deps, art.matter_id, ["edit.presence"], rootOf(deps, art))) if (r.author !== userId) last.set(r.author, { on: r.body.on, at: r.at });
  return [...last].filter(([, v]) => v.on && now - Date.parse(v.at) < 2 * PRESENCE_EVERY_MS).map(([user_id, v]) => ({ user_id, at: v.at }));
}

export interface VersionDiff {
  key: string;
  kind: "changed" | "added" | "removed";
  before: string;
  after: string;
  no: number | null;
}

/** 两版之间哪几段不一样（按段落键对；看的是文字，不看是谁改的）。 */
export function versionDiff(deps: PageDeps, from: ArtRow, to: ArtRow): VersionDiff[] {
  const side = (a: ArtRow) => ({ keys: blockKeysOf(deps, a).keys, p: projectDocx(originalBytes(deps, a)) });
  const a = side(from);
  const b = side(to);
  const was = new Map(a.keys.map((k, i) => [k, a.p.blocks[i]!.text]));
  const out: VersionDiff[] = [];
  let no = 0;
  const seen = new Set<string>();
  b.keys.forEach((key, i) => {
    const after = b.p.blocks[i]!.text;
    if (after.trim()) no++;
    seen.add(key);
    const before = was.get(key);
    if (before === after || (before === undefined && !after.trim())) return;
    out.push({ key, kind: before === undefined ? "added" : after.trim() ? "changed" : "removed", before: before ?? "", after, no: after.trim() ? no : null });
  });
  a.keys.forEach((key) => !seen.has(key) && was.get(key)!.trim() && out.push({ key, kind: "removed", before: was.get(key)!, after: "", no: null }));
  return out;
}

/**
 * 工作副本换下来的旧块：没有别的版本、工作副本引用时删掉。
 * 事务提交之后才删：先删了、事务又回滚的话，工作副本指着一个没有的文件，律师改的字就找不回来了。
 */
function dropBlob(deps: PageDeps, uri: string | null, keep: string | null): void {
  if (uri && uri !== keep) deps.db.afterCommit(() => dropUnused(deps, uri));
}
function dropUnused(deps: PageDeps, uri: string): void {
  const used =
    deps.db.get(`SELECT 1 AS x FROM artifact_versions WHERE storage_uri = ?`, [uri]) ?? deps.db.get(`SELECT 1 AS x FROM doc_drafts WHERE storage_uri = ?`, [uri]) ?? deps.db.get(`SELECT 1 AS x FROM document_versions WHERE storage_uri = ?`, [uri]);
  if (!used) {
    try {
      deps.blobs.remove(uri);
    } catch {
      // 删不掉的残留块随事项删除一并清除
    }
  }
}

function assertEditable(deps: PageDeps, art: ArtRow, rev: number | null, draft: DraftRow | null, reopen: boolean): void {
  const versions = lineageVersions(deps, art);
  if (!editable(versions, art.artifact_version_id)) {
    const latest = versions[versions.length - 1];
    throw new DomainError("stale_baseline", "这份文书已经有更新的版本，请在最新版上改", 409, { latest_artifact_version_id: latest?.artifact_version_id ?? null });
  }
  if ((art.status === "approved" || art.status === "issued") && !reopen && !draft) throw new DomainError("conflict", "这一版已经签发。继续修改会产生新版本，需要重新签发", 409, { reason: "approved_version" });
  if (art.status === "blocked" || art.status === "withdrawn") throw new DomainError("conflict", "这份成果已停用，不能修改", 409);
  if (rev !== null && rev !== (draft?.rev ?? 0)) throw new DomainError("stale_change", "这一页的内容刚刚变过（另一个窗口或修改任务写入了改动），已刷新，请再改一次", 409, { reason: "rev" });
}

export interface WriteOpts {
  artifactVersionId: string;
  userId: string;
  /** 界面拿着的修订号；AI 任务传 null（它自己核对每一段） */
  rev: number | null;
  /** 已签发的版本：律师确认过“继续修改” */
  reopen?: boolean;
}

export type BlockOp = { op: "replace"; block: string; text: string; comment?: string } | { op: "insert_after"; block: string; lines: string[]; style?: "body" | "heading1" | "heading2" | "heading3"; comment?: string } | { op: "delete"; block: string; comment?: string };

/** 一组改动写进工作副本：本人改字（self）或 AI 任务（ai）。整组一起成功或一起不写。 */
export function applyOps(deps: PageDeps, o: WriteOpts & { by: "self" | "ai"; ops: readonly BlockOp[] }): { draft: DraftRow; noop: boolean } {
  const art = mustArt(deps, o.artifactVersionId);
  const l = load(deps, art, o.userId);
  assertEditable(deps, art, o.rev, l.draft, o.reopen === true);
  const t = touchedOf(l.draft);
  const self = authorNameFor(deps, art, l.draft, l.projection, o.userId);
  const author = o.by === "ai" ? AI_REVISION_AUTHOR : self;
  let bytes = l.bytes;
  // 从后往前写：前面段落的位置不受后面增删影响
  const placed = o.ops.map((op) => ({ op, i: indexOfKey(l, op.block) })).sort((a, b) => b.i - a.i);
  const keys = [...l.keys];
  for (const { op, i } of placed) {
    // AI 按新意见重改自己还没被处理的修改：先撤回上一轮的，再从原文改成新的——律师看到的是一处完整的修改，不是改上叠改
    if (o.by === "ai" && op.op !== "insert_after") {
      const own = l.projection.blocks[i]!.changes;
      if (own.length > 0 && own.every((c) => c.kind === "edit" && isAiAuthor(c.author))) bytes = resolveChanges(bytes, own.map((c) => ({ id: c.id, action: "reject" as const })));
    }
    const who = { author, ...(op.comment ? { comment: op.comment } : {}) };
    if (op.op === "replace") {
      if (op.text.length > 20_000) throw new DomainError("validation", "一段文字太长了（上限 2 万字）", 422);
      bytes = editBlockText(bytes, i, op.text, who);
    } else if (op.op === "delete") {
      // 撤掉自己刚加的整段：这一段就没有了；其余是标成删除，段还在
      if (l.projection.blocks[i]!.changes.some((c) => c.kind === "insert_block" && c.author === author)) keys.splice(i, 1);
      bytes = deleteBlock(bytes, i, who);
    } else {
      let at = i;
      while (at > 0 && !l.projection.blocks[at]?.text.trim()) at--;
      keys.splice(at + 1, 0, ...rootBlockKeys(`draft:${randomUUID()}`, op.lines.length));
      bytes = insertBlocksAfter(bytes, i, op.lines, { ...who, ...(op.style ? { style: op.style } : {}) });
    }
  }
  if (bytes.equals(l.bytes)) return { draft: l.draft ?? saveDraft(deps, l, o.userId, bytes, t), noop: true };
  if (o.by === "self") {
    deps.learn?.(art.matter_id, placed.flatMap(({ op }) => (op.op === "replace" ? [op.text] : op.op === "insert_after" ? op.lines : [])));
    t.authors[self] = o.userId;
    for (const { op } of placed) t.self[op.block] = Date.now();
  } else t.ai = true;
  return { draft: saveDraft(deps, l, o.userId, bytes, t, keys), noop: false };
}

function mustArt(deps: PageDeps, id: string): ArtRow {
  const a = artOf(deps, id);
  if (!a) throw new DomainError("not_found", "找不到这份成果", 404);
  return a;
}

const PART_LABEL: [RegExp, string][] = [[/header/, "页眉"], [/footer/, "页脚"], [/footnotes/, "脚注"], [/endnotes/, "尾注"]];
export const partLabel = (part: string): string => PART_LABEL.find(([re]) => re.test(part))?.[1] ?? "正文以外";

export interface PendingItem {
  change: BlockChange;
  origin: ChangeOrigin;
  author_id: string | null;
  block: string | null;
  part: string | null;
}

/** 全部未处理的修改（含页眉页脚、脚注里的）。 */
export function pendingChanges(l: Pick<Loaded, "art" | "draft" | "bytes" | "projection" | "keys">, userId: string): PendingItem[] {
  const authors = authorsOf(l.art, l.draft);
  const item = (c: BlockChange, block: string | null, part: string | null): PendingItem => ({ change: c, origin: originOfAuthor(c.author, authors, userId), author_id: Object.hasOwn(authors, c.author) ? authors[c.author]! : null, block, part });
  return [...l.projection.blocks.flatMap((b, i) => b.changes.map((c) => item(c, l.keys[i]!, null))), ...trackedOutsideBody(l.bytes).flatMap((p) => p.changes.map((c) => item(c, null, partLabel(p.part))))];
}

/**
 * 逐处取舍。规则在这里执行：AI 与外部来源一次至多接受一处（拒绝不限）；成员与本人的不限。
 */
export function resolve(deps: PageDeps, o: WriteOpts & { decisions: readonly Resolution[] }): { draft: DraftRow; resolved: number } {
  const art = mustArt(deps, o.artifactVersionId);
  const l = load(deps, art, o.userId);
  assertEditable(deps, art, o.rev, l.draft, o.reopen === true);
  if (o.decisions.length === 0) throw new DomainError("validation", "没有选中要处理的修改", 422);
  const pending = new Map(pendingChanges(l, o.userId).map((p) => [p.change.id, p]));
  const picked = o.decisions.map((d) => {
    const p = pending.get(d.id);
    if (!p) throw new DomainError("stale_change", "这处修改已经不在这一版里了，请刷新后再处理", 409, { id: d.id });
    return { d, p };
  });
  const oneByOne = picked.filter(({ d, p }) => d.action === "accept" && (p.origin === "ai" || p.origin === "external"));
  if (oneByOne.length > 1) throw new DomainError("validation", "AI 的修改和外部来源的修改要一处一处接受，不能一次全部接受", 422, { reason: "one_by_one" });
  const bytes = resolveChanges(l.bytes, o.decisions);
  const t = touchedOf(l.draft);
  const clip = (s: string): string => [...s].slice(0, 2000).join("");
  t.disposed.push(...picked.map(({ d, p }) => ({ block: p.block ?? `part:${p.part ?? ""}`, action: d.action, origin: p.origin, author: p.change.author.slice(0, 200), before: clip(p.change.before), after: clip(p.change.after) })));
  const gone = new Set(picked.filter(({ d, p }) => p.block && ((p.change.kind === "insert_block" && d.action === "reject") || (p.change.kind === "delete_block" && d.action === "accept"))).map(({ p }) => p.block!));
  return { draft: saveDraft(deps, l, o.userId, bytes, t, l.keys.filter((k) => !gone.has(k))), resolved: o.decisions.length };
}

/** 送签发、导出前：起草人自己的修改已经由他本人写下，不用再逐处确认，并入正文。返回并入了几处。 */
export function settleOwn(deps: PageDeps, artifactVersionId: string, userId: string): number {
  const art = mustArt(deps, artifactVersionId);
  const l = load(deps, art, userId);
  const own = pendingChanges(l, userId).filter((p) => p.origin === "self");
  if (own.length === 0) return 0;
  return resolve(deps, { artifactVersionId, userId, rev: null, reopen: true, decisions: own.map((p) => ({ id: p.change.id, action: "accept" as const })) }).resolved;
}

export function discardDraft(deps: PageDeps, artifactVersionId: string, userId: string): boolean {
  const d = draftOf(deps, artifactVersionId, userId);
  if (!d) return false;
  deps.db.run(`DELETE FROM doc_drafts WHERE base_version_id = ? AND user_id = ?`, [artifactVersionId, userId]);
  notePresence(deps, mustArt(deps, artifactVersionId), userId, false);
  dropBlob(deps, d.storage_uri, null);
  return true;
}

/** 段落与主张的对应（block_issue_refs）：本版登记的；没有登记的返回 null（导出、签发据此区分“确定”与“推断”）。 */
export function blockRefs(deps: PageDeps, matterId: string, artifactVersionId: string): Map<string, { issues: string[]; source: string }> | null {
  const last = latestBySubject(listRecords<{ rule: number; refs: { key: string; issues: string[]; source: string }[] }>(deps, matterId, ["block_refs.set"], artifactVersionId)).get(artifactVersionId);
  return last ? new Map(last.body.refs.map((r) => [r.key, { issues: r.issues, source: r.source }])) : null;
}

export interface RegisterInput {
  parent: ArtRow;
  userId: string;
  /** 工作副本逐段跟踪的身份：整句改写后按文字比对会认成新段落，有它就以它为准；父版本里没有的是会话里新加的段 */
  blockKeys?: readonly string[];
  bytes: Buffer;
  authors: Record<string, string>;
  extra?: Partial<DraftInfo>;
  tool?: string;
  /** 父版本没有的段标“需要重新对应”（导入、合并带进来的：不知道它回应哪一项） */
  flagNew?: boolean;
}

/** 登记一个新版本（父版本、同一份文件的下一版），并把段落与主张的对应继承过去。调用方在事务里。 */
export function registerVersion(deps: PageDeps, r: RegisterInput): { art: ArtRow; keys: string[] } {
  const { db, blobs } = deps;
  const { parent } = r;
  const put = blobs.put(r.bytes, parent.matter_id);
  const id = newId("artifactVersion");
  const manifest = parseManifest(parent);
  const v = db.get<{ next: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS next FROM artifact_versions WHERE matter_id = ? AND kind = ? AND audience = ?`, [parent.matter_id, parent.kind, parent.audience])!;
  const { over: _o, imported: _i, keys: _k, length_target: _l, ...prevDraft } = manifest.draft ?? {};
  const projection = projectDocx(r.bytes);
  learnHumanText(deps, parent.matter_id, projection);
  const items = alignItemsOf(projection);
  const base = blockKeysOf(deps, parent);
  const baseItems = prevDraft.form === "original" ? base.items : alignItemsOf(projectDocx(originalBytes(deps, parent)));
  const known = r.blockKeys?.length === items.length ? new Set(base.keys) : null;
  const fresh = known ? rootBlockKeys(put.sha256, items.length) : [];
  const keys = known ? r.blockKeys!.map((k, i) => (known.has(k) ? k : fresh[i]!)) : childBlockKeys({ items: baseItems, keys: base.keys }, { items, fileSha: put.sha256 });
  db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, baseline_id, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
     VALUES (?,?,?,?,?,?,?,?,'draft',?,?,?,?,?,?,?)`,
    [id, parent.tenant_id, parent.matter_id, parent.run_id, parent.kind, v.next, parent.artifact_version_id, parent.audience, parent.filename, put.sha256, put.storage_uri, parent.open_items ?? "[]", JSON.stringify({ ...manifest, saved_by: r.tool ?? "draft.save", draft: { ...prevDraft, form: "original", authors: r.authors, by: r.userId, ...(r.extra ?? {}), keys: { rule: BLOCK_RULE_VERSION, keys } } }), r.userId, parent.lineage],
  );
  const art = mustArt(deps, id);
  // 父版本还只在本机的（外部回稿没放出），接着改出来的也只在本机
  deps.db.run(`INSERT OR IGNORE INTO held_artifacts (artifact_version_id, matter_id, held_by, at) SELECT ?, matter_id, held_by, ? FROM held_artifacts WHERE artifact_version_id = ?`, [id, new Date().toISOString(), parent.artifact_version_id]);
  inheritRefs(deps, parent, art, keys, r.userId, r.flagNew ? projection.blocks.flatMap((b, i) => (b.text.trim() && !new Set(base.keys).has(keys[i]!) ? [keys[i]!] : [])) : []);
  return { art, keys };
}

/** 新版本的段落沿用父版本的对应；fresh：导入、合并带进来的新段落，标“需要重新对应”（unmatched 且没有主张）。 */
function inheritRefs(deps: PageDeps, parent: ArtRow, child: ArtRow, keys: readonly string[], userId: string, fresh: readonly string[]): void {
  const prev = blockRefs(deps, parent.matter_id, parent.artifact_version_id);
  if (!prev) return;
  const refs = keys.flatMap((k) => {
    const r = prev.get(k);
    return r ? [{ key: k, issues: r.issues, source: r.source === "unmatched" ? "unmatched" : r.source === "lawyer" ? "lawyer" : "inherited" }] : [];
  });
  refs.push(...fresh.map((key) => ({ key, issues: [], source: "unmatched" })));
  writeRecord(deps, { matterId: child.matter_id, kind: "block_refs.set", subjectId: child.artifact_version_id, author: userId, body: { rule: BLOCK_RULE_VERSION, refs } });
}

/**
 * 助手起草、逐处修改草稿时登记段落与主张的对应：from 是改自哪一版（对得上的段沿用），marked 是这次写的、带〖回应 N〗标记的段。
 * 两边都按登记的字节（代号形态）对，不还原。
 */
export function setDraftRefs(deps: PageDeps, to: ArtRow, userId: string, marked: readonly { text: string; issues: string[] }[], from: ArtRow | null = null): void {
  const sq = (t: string): string => t.replace(/\s+/g, "");
  const projection = projectDocx(deps.blobs.read(to.storage_uri));
  const { keys, items } = blockKeysOf(deps, to);
  const prev = from ? blockRefs(deps, to.matter_id, from.artifact_version_id) : null;
  const old = from && prev ? blockKeysOf(deps, from) : null;
  const carried = old ? childBlockKeys({ items: old.items, keys: old.keys }, { items, fileSha: to.sha256 }) : null;
  const want = new Map(marked.map((m) => [sq(m.text), m.issues]));
  const refs = keys.flatMap((key, i) => {
    const mine = want.get(sq(projection.blocks[i]!.text));
    if (mine) return [{ key, issues: mine, source: "placeholder" }];
    const r = carried ? prev!.get(carried[i]!) : undefined;
    return r ? [{ key, issues: r.issues, source: r.source }] : [];
  });
  if (marked.length === 0 && refs.length === 0) return;
  writeRecord(deps, { matterId: to.matter_id, kind: "block_refs.set", subjectId: to.artifact_version_id, author: userId, body: { rule: BLOCK_RULE_VERSION, refs } });
}

/**
 * 把工作副本合成一个版本。没有改动的直接丢掉工作副本，返回 null。
 * 调用方在事务里；AI 任务还在跑时不合成（由任务结束时合成）。
 */
export function commitDraft(deps: PageDeps, artifactVersionId: string, userId: string, o: { tool?: string } = {}): { art: ArtRow; learned?: HarvestResult } | null {
  const art = mustArt(deps, artifactVersionId);
  const l = load(deps, art, userId);
  const d = l.draft;
  if (!d) return null;
  if (d.running) throw new DomainError("conflict", "AI 正在改这份文书：等它改完，或先停止", 409, { reason: "running" });
  if (l.bytes.equals(originalBytes(deps, art))) {
    discardDraft(deps, artifactVersionId, userId);
    return null;
  }
  const t = touchedOf(d);
  const made = registerVersion(deps, { parent: art, userId, bytes: l.bytes, blockKeys: l.keys, authors: authorsOf(art, d), ...(o.tool ? { tool: o.tool } : {}), ...(d.length_target ? { extra: { length_target: JSON.parse(d.length_target) } } : {}) });
  for (const items of bySize(t.disposed)) writeRecord(deps, { matterId: art.matter_id, kind: "change.disposed", subjectId: made.art.artifact_version_id, author: userId, body: { items } });
  // 会话里对新加的段落提的意见用的是临时键：换成正式的
  const rekey = new Map(l.keys.map((k, i) => [k, made.keys[i]!]).filter(([a, b]) => a !== b) as [string, string][]);
  if (rekey.size > 0)
    for (const q of listRequests(deps, art))
      if (q.blocks.some((b) => rekey.has(b))) writeRecord(deps, { matterId: art.matter_id, kind: "request.anchor", subjectId: q.request_id, author: userId, body: { artifact_version_id: made.art.artifact_version_id, blocks: q.blocks.map((b) => rekey.get(b) ?? b) } });
  deps.db.run(`DELETE FROM doc_drafts WHERE base_version_id = ? AND user_id = ?`, [artifactVersionId, userId]);
  notePresence(deps, made.art, userId, false);
  dropBlob(deps, d.storage_uri, made.art.storage_uri);
  if (deps.onOwnEdits) {
    // 一段里同时有 AI 修改的，分不清哪个字是谁改的，不算
    const base = blockKeysOf(deps, art);
    const before = new Map(base.keys.map((k, i) => [k, base.items[i]!.text]));
    const pairs = l.projection.blocks.flatMap((b, i) => {
      const key = l.keys[i]!;
      if (!t.self[key] || b.changes.some((c) => isAiAuthor(c.author)) || t.disposed.some((x) => x.block === key && x.origin !== "self")) return [];
      const was = before.get(key);
      return was !== undefined && was !== b.text ? [{ before: was, after: b.text }] : [];
    });
    if (pairs.length > 0) return { art: made.art, learned: deps.onOwnEdits(art.artifact_version_id, userId, pairs) };
  }
  return { art: made.art };
}

/** 一条记录有长度上限：逐处处理过的修改多的分几条记，一条也不丢。 */
function bySize<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  let room = 0;
  for (const x of items) {
    const n = Buffer.byteLength(JSON.stringify(x));
    if (n > room || out.length === 0) {
      out.push([]);
      room = WORK_RECORD_MAX_BYTES / 2;
    }
    out.at(-1)!.push(x);
    room -= n;
  }
  return out;
}

/** 空闲 10 分钟的工作副本合成版本（06 §5.2“什么算一个版本”）。 */
export const DRAFT_IDLE_MS = 10 * 60_000;
export function commitIdleDrafts(deps: PageDeps, userId: string, now = Date.now()): string[] {
  const rows = deps.db.all<DraftRow>(`SELECT * FROM doc_drafts WHERE user_id = ? AND running IS NULL AND updated_at < ?`, [userId, new Date(now - DRAFT_IDLE_MS).toISOString()]);
  const out: string[] = [];
  for (const d of rows) {
    try {
      const r = deps.db.tx(() => commitDraft(deps, d.base_version_id, d.user_id));
      if (r) out.push(r.art.artifact_version_id);
    } catch {
      // 这一份存不了不耽误别的：工作副本原样留着，律师自己点保存时会看到原因
    }
  }
  return out;
}

/** 整版取舍（06 §5.5）：以 keep 为准出一个新版本，落选的版本保留、标“未采用”。against：只和这一版取舍，其余并行的版本还要另外处理。 */
export function chooseVersion(deps: PageDeps, keepId: string, userId: string, against: string | null = null): ArtRow {
  const keep = mustArt(deps, keepId);
  const versions = lineageVersions(deps, keep);
  const latest = versions[versions.length - 1]!;
  const others = concurrentVersions(versions);
  const rivals = [...others, latest].map((v) => v.artifact_version_id).filter((x) => x !== keepId && (against === null || x === against));
  if (others.length === 0 || rivals.length === 0 || ![...others, latest].some((v) => v.artifact_version_id === keepId)) throw new DomainError("conflict", "现在没有需要取舍的版本", 409);
  return registerVersion(deps, { parent: keep, userId, bytes: originalBytes(deps, keep), authors: authorsOf(keep, null), extra: { over: rivals }, tool: "draft.choose" }).art;
}

// ─── 意见 ───

export interface RequestView {
  request_id: string;
  artifact_version_id: string;
  blocks: string[];
  text: string;
  quote: string | null;
  source: RequestSource;
  category: string | null;
  /** 提出人；entered_by 与提出人不同时是代录 */
  raised_by: string | null;
  raised_name: string | null;
  entered_by: string;
  at: string;
  status: RequestStatus;
  status_by: string | null;
  status_at: string | null;
  note: string | null;
  /** 只在本机（外部批注确认前） */
  held: boolean;
  /** 来自 Word 批注的：批注的指纹（再导出时据此标“已解决”） */
  comment_key: string | null;
}

/** 一份文件（同一 lineage）各版上的全部意见，当前状态由事件折叠。 */
export function listRequests(deps: PageDeps, art: ArtRow): RequestView[] {
  const ids = new Set(lineageVersions(deps, art).map((v) => v.artifact_version_id).concat(art.artifact_version_id));
  const recs = listRecords(deps, art.matter_id, ["request.add", "request.status", "request.anchor"]);
  const out = new Map<string, RequestView>();
  for (const r of recs.filter((x) => x.kind === "request.add" && ids.has(x.body.artifact_version_id))) {
    if (out.has(r.subject_id)) continue;
    const b = r.body;
    out.set(r.subject_id, { request_id: r.subject_id, artifact_version_id: b.artifact_version_id, blocks: b.blocks, text: b.text, quote: b.quote ?? null, source: b.source, category: b.category ?? null, raised_by: b.raised_by ?? null, raised_name: b.raised_name ?? null, entered_by: r.author, at: r.at, status: b.source === "external" ? "pending_adoption" : "open", status_by: null, status_at: null, note: null, held: r.held, comment_key: b.comment_key ?? null });
  }
  for (const r of recs) {
    const q = out.get(r.subject_id);
    if (!q) continue;
    if (r.kind === "request.status") Object.assign(q, { status: r.body.status, status_by: r.author, status_at: r.at, note: r.body.note ?? null });
    else if (r.kind === "request.anchor") q.blocks = r.body.blocks;
  }
  return [...out.values()].sort((a, b) => a.at.localeCompare(b.at));
}

export function addRequest(deps: PageDeps, art: ArtRow, r: { userId: string; blocks: string[]; text: string; quote?: string | null; source?: RequestSource; raisedBy?: string | null; raisedName?: string | null; category?: string | null; held?: boolean; commentKey?: string }): WorkRecord {
  const text = r.text.trim();
  if (!text) throw new DomainError("validation", "意见不能是空的", 422);
  return writeRecord(deps, {
    matterId: art.matter_id,
    kind: "request.add",
    subjectId: newId("workItem"),
    author: r.userId,
    held: r.held === true || isHeld(deps, art.artifact_version_id),
    body: { artifact_version_id: art.artifact_version_id, blocks: r.blocks, text: [...text].slice(0, 4000).join(""), source: r.source ?? "member", raised_by: r.raisedBy === undefined ? r.userId : r.raisedBy, ...(r.raisedName ? { raised_name: r.raisedName } : {}), ...(r.quote ? { quote: [...r.quote].slice(0, 400).join("") } : {}), ...(r.category ? { category: r.category } : {}), ...(r.commentKey ? { comment_key: r.commentKey } : {}) },
  });
}

const isHeld = (deps: PageDeps, id: string): boolean => !!deps.db.get(`SELECT 1 AS x FROM held_artifacts WHERE artifact_version_id = ?`, [id]);

export function setRequestStatus(deps: PageDeps, matterId: string, requestId: string, userId: string, status: RequestStatus, o: { note?: string | null; artifactVersionId?: string | null; held?: boolean } = {}): WorkRecord {
  return writeRecord(deps, { matterId, kind: "request.status", subjectId: requestId, author: userId, held: o.held === true, body: { status, ...(o.note ? { note: [...o.note].slice(0, 500).join("") } : {}), ...(o.artifactVersionId ? { artifact_version_id: o.artifactVersionId } : {}) } });
}

// ─── 按节看过 ───

/** 累计停留满 5 秒算看过（06 §5.7；滚过去不算）。 */
export const SECTION_SEEN_MS = 5000;

export interface SectionView {
  key: string;
  title: string;
  from: number;
  to: number;
  hash: string;
  seen: boolean;
}

export function sectionsOf(deps: PageDeps, art: ArtRow, projection: DocProjection, keys: readonly string[], userId: string): SectionView[] {
  return projection.sections.map((s) => {
    const hash = sha256Hex(projection.blocks.slice(s.from, s.to + 1).map((b) => b.text).join("\n")).slice(0, 32);
    const key = keys[s.from] ?? `s${s.index}`;
    const ms = deps.db.get<{ ms: number }>(`SELECT ms FROM section_views WHERE user_id = ? AND matter_id = ? AND block_key = ? AND text_hash = ?`, [userId, art.matter_id, key, hash])?.ms ?? 0;
    return { key, title: s.title, from: s.from, to: s.to, hash, seen: ms >= SECTION_SEEN_MS };
  });
}

/** 记停留时长。一次上报至多 60 秒：界面每隔几秒报一次，不接受一次报很久。 */
export function noteViewed(deps: PageDeps, matterId: string, userId: string, items: readonly { key: string; hash: string; ms: number }[]): void {
  const now = new Date().toISOString();
  for (const i of items.slice(0, 200)) {
    if (!/^[A-Za-z0-9:_-]{1,80}$/.test(i.key) || !/^[0-9a-f]{32}$/.test(i.hash) || !Number.isFinite(i.ms) || i.ms <= 0) continue;
    deps.db.run(
      `INSERT INTO section_views (user_id, matter_id, block_key, text_hash, ms, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT (user_id, matter_id, block_key, text_hash) DO UPDATE SET ms = ms + excluded.ms, updated_at = excluded.updated_at`,
      [userId, matterId, i.key, i.hash, Math.min(60_000, Math.round(i.ms)), now],
    );
  }
}

// ─── 给界面的整页 ───

export interface PageBlock extends Omit<BlockView, "changes" | "comments"> {
  key: string;
  /** 第几段（空段不计数），界面写“第 N 段” */
  no: number | null;
  changes: (BlockChange & { origin: ChangeOrigin; author_id: string | null })[];
  issues: string[];
  issue_source: string | null;
}

export function pageView(deps: PageDeps, art: ArtRow, userId: string): Record<string, unknown> {
  const l = load(deps, art, userId);
  const authors = authorsOf(art, l.draft);
  const refs = blockRefs(deps, art.matter_id, art.artifact_version_id);
  const versions = lineageVersions(deps, art);
  let no = 0;
  const blocks: PageBlock[] = l.projection.blocks.map((b, i) => {
    const key = l.keys[i]!;
    const { comments: _c, ...rest } = b;
    const visible = (b.text || b.base).trim() !== "";
    return { ...rest, key, no: visible ? ++no : null, changes: b.changes.map((c) => ({ ...c, origin: originOfAuthor(c.author, authors, userId), author_id: Object.hasOwn(authors, c.author) ? authors[c.author]! : null })), issues: refs?.get(key)?.issues ?? [], issue_source: refs?.get(key)?.source ?? null };
  });
  const outside = trackedOutsideBody(l.bytes).map((p) => ({ part: partLabel(p.part), changes: p.changes.map((c) => ({ ...c, origin: originOfAuthor(c.author, authors, userId), author_id: Object.hasOwn(authors, c.author) ? authors[c.author]! : null })) }));
  const latest = versions[versions.length - 1];
  const ord = (id: string): number => versions.findIndex((v) => v.artifact_version_id === id) + 1;
  return {
    artifact_version_id: art.artifact_version_id,
    rev: l.draft?.rev ?? 0,
    dirty: l.draft !== null,
    running: l.draft?.running ? JSON.parse(l.draft.running) : null,
    saved_at: l.draft?.updated_at ?? art.created_at,
    version: ord(art.artifact_version_id) || versions.length,
    latest_artifact_version_id: latest?.artifact_version_id ?? art.artifact_version_id,
    editable: editable(versions, art.artifact_version_id) && !["blocked", "withdrawn", "superseded"].includes(art.status),
    concurrent: concurrentVersions(versions).length > 0 && latest ? [...concurrentVersions(versions), latest].map((v) => ({ artifact_version_id: v.artifact_version_id, version: ord(v.artifact_version_id), by: v.created_by, at: v.created_at })) : [],
    blocks,
    outside,
    // 批注：本产品写的理由已经跟着那处修改显示；其余（对方、同事在 Word 里写的）列出来
    comments: l.projection.comments.filter((c) => !isAiAuthor(c.author)).map((c) => ({ ...c, block: c.block === null ? null : (l.keys[c.block] ?? null), origin: originOfAuthor(c.author, authors, userId) })),
    sections: sectionsOf(deps, art, l.projection, l.keys, userId),
    format_changes: l.projection.format_changes,
    requests: listRequests(deps, art),
    suggestions: listSuggestions(deps, art, l),
    refs_known: refs !== null,
    /** 外部回稿：还只在这台电脑上，没有给同事看 */
    held: isHeld(deps, art.artifact_version_id),
    editing: editingNow(deps, art, userId),
    previous_artifact_version_id: art.baseline_id,
    imported: parseManifest(art).draft?.imported ?? null,
  };
}

// ─── AI 的建议（没有进正文） ───

export interface SuggestionView {
  suggestion_id: string;
  block: string;
  op: string;
  text: string | null;
  reason: string | null;
  at: string;
}

export const SUGGESTION_TTL_MS = 7 * 86_400_000;
export const blockHash = (text: string): string => sha256Hex(text).slice(0, 32);

/** 还有效的建议：没处理过、没过 7 天、那一段此后没再改过。 */
export function listSuggestions(deps: PageDeps, art: ArtRow, l: Pick<Loaded, "projection" | "keys">, now = Date.now()): SuggestionView[] {
  const ids = new Set(lineageVersions(deps, art).map((v) => v.artifact_version_id).concat(art.artifact_version_id));
  const recs = listRecords(deps, art.matter_id, ["suggestion.add", "suggestion.close"]);
  const closed = new Set(recs.filter((r) => r.kind === "suggestion.close").map((r) => r.subject_id));
  const textOf = new Map(l.keys.map((k, i) => [k, l.projection.blocks[i]!.text]));
  return recs
    .filter((r) => r.kind === "suggestion.add" && ids.has(r.body.artifact_version_id) && !closed.has(r.subject_id) && Date.parse(r.at) > now - SUGGESTION_TTL_MS && textOf.has(r.body.block) && blockHash(textOf.get(r.body.block)!) === r.body.base_hash)
    .map((r) => ({ suggestion_id: r.subject_id, block: r.body.block, op: r.body.op, text: r.body.text ?? null, reason: r.body.reason ?? null, at: r.at }));
}

export function markRequestsTouched(deps: PageDeps, artifactVersionId: string, userId: string, requestIds: readonly string[]): void {
  const d = draftOf(deps, artifactVersionId, userId);
  if (!d) return;
  const t = touchedOf(d);
  t.requests = [...new Set([...t.requests, ...requestIds])];
  deps.db.run(`UPDATE doc_drafts SET touched = ? WHERE base_version_id = ? AND user_id = ?`, [JSON.stringify(t), artifactVersionId, userId]);
}

export function setRunning(deps: PageDeps, artifactVersionId: string, userId: string, running: Record<string, unknown> | null): void {
  deps.db.run(`UPDATE doc_drafts SET running = ?, updated_at = ? WHERE base_version_id = ? AND user_id = ?`, [running ? JSON.stringify(running) : null, new Date().toISOString(), artifactVersionId, userId]);
}

/** 任务开始前确保有工作副本（内容先与版本相同）。 */
export function ensureDraft(deps: PageDeps, art: ArtRow, userId: string): DraftRow {
  const l = load(deps, art, userId);
  assertEditable(deps, art, null, l.draft, true);
  return l.draft ?? saveDraft(deps, l, userId, l.bytes, touchedOf(null));
}

export const selfTouchedSince = (d: DraftRow | null, key: string, since: number): boolean => (touchedOf(d).self[key] ?? 0) >= since;

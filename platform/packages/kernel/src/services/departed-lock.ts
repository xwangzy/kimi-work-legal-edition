/**
 * 第 74 批（V48，D-325）：成员离开团队后，这台电脑上该团队空间的资料“立即锁定、30 天后清除”。
 *
 * 锁定记录 `<工作区>/departed-lock.json`（明文：只有编号、原因与时刻，不含任何案件信息与秘密）：
 * - 主进程不持有内核的数据库主密钥也要读得到它（决定要不要为这个档案核对签名的离开信号、要不要清除），所以不封装；
 * - 写它的只有两处：这个档案自己的内核（会话答复“已被移出 / 已退出团队”、或签名设备目录列出本人），以及主进程按别的档案的
 *   工作空间列表记下的提示（source = hint：只用来安排一次签名核对，不作锁定以外的任何依据）；
 * - 记录本身不是删除依据：任何人改它、伪造它，最多让这台电脑多做一次签名核对。删除只依据**这一次**经设备签名取到、
 *   验过控制面签名的设备目录（D-313 departed_members）：列出本人、自目录所记的离开时刻起满 30 天、工作空间是团队（purgeVerdict）。
 * - 解锁：这个账号在这台电脑上重新登录成功（团队重新启用了他）时删掉记录（index.ts clearProblem）；
 *   签名目录不再列出本人时只清掉记录里的离开时刻（到期判定重新起算），锁定仍以“能不能登录”为准。
 * - 第 74 批 FX3（SR2-P2-4）：另存一份**封装副本** `<工作区>/keys/departed-lock.json`（kwl-sealed/1：与会话、设备私钥同一封装，
 *   数据库主密钥派生的钥匙加密并认证），本机内核与核对进程以它为准——删掉或改一个字段的明文记录解不了锁（内核启动时按封装副本补回明文，
 *   主进程据此照常安排核对；主进程看到封装副本在、明文不在，也会安排一次核对）；封装副本被改动（解封失败、账号对不上）按“已锁定”处理（失败即保守，
 *   本人重新登录成功即解除）。工作空间类型同样另存封装副本 `keys/workspace-kind.json`（只往“团队”走），锁定与清除不再只凭明文 account-meta.json；
 *   核对进程取到的签名目录列出本人“被移出 / 本人退出”本身也证明这是团队空间。
 *   残余（如实）：本机拥有者手里有钥匙串里的主密钥，同时删掉两份记录、或一直断网，仍可让这台电脑不锁不清——这只防误用与“改一个字段”，
 *   不是密码学边界；离开前已复制走的资料本来就收不回（管理员确认框据此写“联网核对时自动清除”）。
 *
 * 清除记录 `<数据根>/departed-purges.json`：每清除一个团队空间记一条（时刻、工作区目录名、团队名称、原因、离开时刻），
 * 不含事项、材料、成果、成员等任何案件信息；至多留最近 100 条。
 */
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activationFilePath, PENDING_WORKSPACE_SLUG, readActivationFile, WORKSPACE_NAME_PATTERN } from "../config.ts";
import { readSecretFile, writeStagedSecret } from "../devices.ts";
import { DEPARTED_REASONS, type DepartedReason } from "@zr-legal/firm-trust";

export const LOCK_FILE = "departed-lock.json";
export const PURGE_LOG_FILE = "departed-purges.json";
/** 锁定后到清除的期限：自签名目录所记的离开时刻起满 30 天。 */
export const PURGE_AFTER_MS = 30 * 86_400_000;
/** 签名目录须是这一次刚签发的（签发时刻不早于核对时刻前 1 小时）：不拿本机存着的旧目录作删除依据。 */
export const FRESH_ISSUE_MS = 3600_000;
/** 界面与内核拒绝时的同一句话（D-325 原文）：被团队移出、本人退出团队。 */
export const LOCK_TEXT = "团队空间的资料已锁定；30 天内团队重新启用你可恢复，到期后这台电脑联网时自动清除";
/**
 * 停用（签名离开名单 reason = disabled：平台停用这个人、或团队停用成员）只锁定、不清除——多为欠费、争议等可恢复情形，团队并未让他离开（D-325 拍板）。
 */
export const LOCK_TEXT_DISABLED = "团队空间的资料已锁定；恢复后可继续使用";
/** 只有这两种离开进入 30 天清除。 */
export const PURGE_REASONS: readonly DepartedReason[] = ["removed", "left"];
/** 锁定记录对应的说法（停用 → 不说“自动清除”）。纯函数。 */
export function lockTextOf(lock: Pick<DepartedLock, "reason"> | null): string {
  return lock?.reason === "disabled" ? LOCK_TEXT_DISABLED : LOCK_TEXT;
}

export type LockSource = "session" | "directory" | "hint";
export interface DepartedLock {
  v: 1;
  tid: string;
  member_slug: string;
  /** 离开的方式（签名目录或会话答复给出；还不知道为 null）。 */
  reason: DepartedReason | null;
  /** 第一次锁定的时刻（本机时钟）。 */
  locked_at: string;
  /** 签名设备目录所记的离开时刻；没拿到签名确认为 null（不作删除依据，只用来安排核对）。 */
  signed_at: string | null;
  /** 最近一次核对签名信号的时刻（本机时钟；没核对过为 null）。 */
  checked_at: string | null;
  source: LockSource;
}

const TID_RE = /^ten_[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const iso = (v: unknown): string | null => (typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v)) ? v : null);

/** 记录格式核对（主进程 departed-purge.cjs 用同一规则写提示）。不合规一律 null。纯函数。 */
export function validLock(raw: unknown): DepartedLock | null {
  const x = raw as Partial<DepartedLock> | null;
  if (!x || typeof x !== "object" || x.v !== 1 || typeof x.tid !== "string" || !TID_RE.test(x.tid) || typeof x.member_slug !== "string" || !SLUG_RE.test(x.member_slug)) return null;
  if (x.source !== "session" && x.source !== "directory" && x.source !== "hint") return null;
  const lockedAt = iso(x.locked_at);
  if (!lockedAt) return null;
  const reason = x.reason === null || x.reason === undefined ? null : (DEPARTED_REASONS as readonly unknown[]).includes(x.reason) ? (x.reason as DepartedReason) : undefined;
  if (reason === undefined) return null;
  if (x.signed_at !== null && x.signed_at !== undefined && !iso(x.signed_at)) return null;
  if (x.checked_at !== null && x.checked_at !== undefined && !iso(x.checked_at)) return null;
  return { v: 1, tid: x.tid, member_slug: x.member_slug, reason, locked_at: lockedAt, signed_at: iso(x.signed_at), checked_at: iso(x.checked_at), source: x.source };
}

/** 读一个工作区的锁定记录；没有或不合规为 null。owner 给出时还须是这个账号的（被拷到别的档案里的不认）。 */
export function readLock(workspaceDir: string, owner?: { tid: string; member_slug: string }): DepartedLock | null {
  try {
    const l = validLock(JSON.parse(readFileSync(join(workspaceDir, LOCK_FILE), "utf8")));
    if (!l) return null;
    return !owner || (l.tid === owner.tid && l.member_slug === owner.member_slug) ? l : null;
  } catch {
    return null;
  }
}

function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(3).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, path);
}

// ─── 第 74 批 FX3（SR2-P2-4）：封装副本（keys/ 下，kwl-sealed/1） ───

/** 锁定记录的封装副本（在 keys/ 下，与明文记录同名）。 */
export const SEALED_LOCK_FILE = "departed-lock.json";
/** 工作空间类型的封装副本（在 keys/ 下）。 */
export const SEALED_KIND_FILE = "workspace-kind.json";

type Sealed<T> = { state: "none" } | { state: "ok"; value: T } | { state: "tampered" };
/** 读封装副本：没有 / 解封成功 / 解封失败（被改动、密钥不符、没有密钥却是封装形态——一律按“被改动”）。 */
function readSealed<T>(path: string): Sealed<T> {
  if (!existsSync(path)) return { state: "none" };
  try {
    return { state: "ok", value: readSecretFile<T>(path) };
  } catch {
    return { state: "tampered" };
  }
}

/** 封装副本在不在（主进程按文件在不在安排核对：它没有数据库主密钥、读不了内容）。 */
export function hasSealedLock(keysDir: string): boolean {
  return existsSync(join(keysDir, SEALED_LOCK_FILE));
}

/**
 * 封装的工作空间类型：team / personal；没有封装副本为 null；封装副本被改动或不是这个账号的 → team（失败即保守：
 * 锁定与清除照旧要签名信号，个人工作室的签名目录不会列出本人“被移出 / 本人退出”）。
 */
export function sealedKindOf(keysDir: string, who: { tid: string; member_slug: string }): "team" | "personal" | null {
  const s = readSealed<{ v?: unknown; tid?: unknown; member_slug?: unknown; kind?: unknown }>(join(keysDir, SEALED_KIND_FILE));
  if (s.state === "none") return null;
  if (s.state === "tampered") return "team";
  const v = s.value;
  if (!v || typeof v !== "object" || v.v !== 1 || v.tid !== who.tid || v.member_slug !== who.member_slug || (v.kind !== "team" && v.kind !== "personal")) return "team";
  return v.kind;
}

/**
 * 记下工作空间类型的封装副本（取自云端应答；旧版本留下的明文只能补记 team——内核启动时）。只往“团队”走：
 * 记过 team 不再改回 personal（个人工作室就地升级为团队，团队不会变回个人）；personal 只在还没有封装副本时记。写不进去不抛。
 */
export function noteSealedKind(keysDir: string, who: { tid: string; member_slug: string }, kind: "team" | "personal" | null, now = Date.now()): void {
  if (kind !== "team" && kind !== "personal") return;
  const path = join(keysDir, SEALED_KIND_FILE);
  const s = readSealed<{ v?: unknown; tid?: unknown; member_slug?: unknown; kind?: unknown }>(path);
  if (kind === "personal" && s.state !== "none") return;
  if (kind === "team" && s.state === "ok" && s.value?.v === 1 && s.value.tid === who.tid && s.value.member_slug === who.member_slug && s.value.kind === "team") return;
  try {
    writeStagedSecret(path, { v: 1, tid: who.tid, member_slug: who.member_slug, kind, at: new Date(now).toISOString() });
  } catch {
    // 下次再记
  }
}

/**
 * 锁定与清除用的工作空间类型：封装副本优先；没有封装副本（旧版本的档案、或封装副本被删）用明文 account-meta 的——
 * 只用来放宽到“团队”（停用也锁）；“是个人工作室、不锁不清”只认封装副本（index.ts lockOwner、departed-check）。纯读。
 */
export function governedKindOf(keysDir: string, who: { tid: string; member_slug: string }, plain: "team" | "personal" | null): "team" | "personal" | null {
  return sealedKindOf(keysDir, who) ?? plain;
}

/**
 * 本机内核与核对进程认的锁定记录：封装副本优先；没有封装副本时用明文记录（主进程写的提示、旧版本写的）；
 * 封装副本被改动、或不是这个账号的 → 按已锁定（失败即保守；本人重新登录成功即解除）。
 */
export function readEffectiveLock(workspaceDir: string, keysDir: string, owner: { tid: string; member_slug: string }, now = Date.now()): DepartedLock | null {
  const s = readSealed<unknown>(join(keysDir, SEALED_LOCK_FILE));
  const plain = readLock(workspaceDir, owner);
  if (s.state === "none") return plain;
  if (s.state === "ok") {
    const l = validLock(s.value);
    if (l && l.tid === owner.tid && l.member_slug === owner.member_slug) return l;
  }
  return plain ?? { v: 1, tid: owner.tid, member_slug: owner.member_slug, reason: null, locked_at: new Date(now).toISOString(), signed_at: null, checked_at: null, source: "session" };
}

/**
 * 记下（或补充）锁定：已有记录时保留第一次锁定的时刻；signed 给出 = 这一次核对的签名结果（离开时刻、原因，或 null = 签名目录没列出本人）。
 * keysDir 给出（FX3）：先写封装副本、再写明文（主进程安排核对用）；已有记录按封装副本为准。返回写下的记录。写不进去抛出（调用方决定是否只在内存里锁定）。
 */
export function noteLock(
  workspaceDir: string,
  who: { tid: string; member_slug: string },
  o: { source: LockSource; reason?: DepartedReason | null; signed?: { at: string; reason: DepartedReason } | null; checked?: boolean; now?: number },
  keysDir?: string,
): DepartedLock {
  const now = new Date(o.now ?? Date.now()).toISOString();
  const prev = keysDir ? readEffectiveLock(workspaceDir, keysDir, who, o.now ?? Date.now()) : readLock(workspaceDir, who);
  const next: DepartedLock = {
    v: 1,
    tid: who.tid,
    member_slug: who.member_slug,
    reason: o.signed ? o.signed.reason : (o.reason ?? prev?.reason ?? null),
    locked_at: prev?.locked_at ?? now,
    signed_at: o.signed === undefined ? (prev?.signed_at ?? null) : o.signed ? o.signed.at : null,
    checked_at: o.checked ? now : (prev?.checked_at ?? null),
    // 来源只往“更确定”的方向改：提示 < 会话 < 签名目录
    source: rank(o.source) >= rank(prev?.source ?? "hint") ? o.source : prev!.source,
  };
  if (keysDir) writeStagedSecret(join(keysDir, SEALED_LOCK_FILE), next);
  writeJsonAtomic(join(workspaceDir, LOCK_FILE), next);
  return next;
}
const rank = (s: LockSource): number => (s === "directory" ? 2 : s === "session" ? 1 : 0);

/** 解除锁定：删掉明文记录与封装副本（keysDir 给出时）。 */
export function dropLock(workspaceDir: string, keysDir?: string): void {
  if (keysDir) rmSync(join(keysDir, SEALED_LOCK_FILE), { force: true });
  rmSync(join(workspaceDir, LOCK_FILE), { force: true });
}

/** 按记录里的签名离开时刻算出的最早清除时刻（没有签名时刻为 null）。纯函数。 */
export function purgeAfterOf(lock: Pick<DepartedLock, "signed_at" | "reason"> | null): string | null {
  // 停用只锁不清：没有清除时刻
  if (lock?.reason === "disabled") return null;
  const t = lock?.signed_at ? Date.parse(lock.signed_at) : NaN;
  return Number.isFinite(t) ? new Date(t + PURGE_AFTER_MS).toISOString() : null;
}

export type PurgeVerdict =
  | { verdict: "purge"; departed_at: string; reason: DepartedReason }
  | { verdict: "wait"; departed_at: string; reason: DepartedReason; purge_after: string }
  | { verdict: "not_listed" }
  | { verdict: "keep"; why: "not_team" | "not_fresh" | "stale_issue" | "unconfirmed" }
  | { verdict: "disabled"; departed_at: string; reason: DepartedReason };

/**
 * 清除判定（纯函数，D-325）：只认**这一次**取到并验过签的设备目录。
 * - 没取到 / 验签不过（fetched = null）→ 保留（失败即保守）；工作空间不是团队（个人工作室、类型不明）→ 保留；
 * - 目录已过期，或不是刚签发的（签发时刻早于 now − 1 小时）→ 保留；
 * - 目录没列出本人（团队重新启用了他）→ not_listed（不删；清掉记录里的离开时刻）；
 * - 列出本人但方式是停用（disabled：平台停用、团队停用成员）→ disabled：只锁不清（D-325 拍板）；
 * - 列出本人、被移出或本人退出：离开时刻起不满 30 天 → wait；满 30 天 → purge。
 */
export function purgeVerdict(i: {
  kind: "personal" | "team" | null;
  self: string;
  fetched: { issued_at: string; expires_at: string; departed: ReadonlyMap<string, { at: string; reason: DepartedReason }> } | null;
  now: number;
}): PurgeVerdict {
  if (!i.fetched) return { verdict: "keep", why: "unconfirmed" };
  if (i.kind !== "team") return { verdict: "keep", why: "not_team" };
  const iat = Date.parse(i.fetched.issued_at);
  const exp = Date.parse(i.fetched.expires_at);
  if (!Number.isFinite(exp) || exp <= i.now) return { verdict: "keep", why: "not_fresh" };
  if (!Number.isFinite(iat) || iat < i.now - FRESH_ISSUE_MS) return { verdict: "keep", why: "stale_issue" };
  const d = i.fetched.departed.get(i.self);
  if (!d) return { verdict: "not_listed" };
  const at = Date.parse(d.at);
  if (!Number.isFinite(at)) return { verdict: "keep", why: "unconfirmed" };
  if (!PURGE_REASONS.includes(d.reason)) return { verdict: "disabled", departed_at: d.at, reason: d.reason };
  if (i.now - at < PURGE_AFTER_MS) return { verdict: "wait", departed_at: d.at, reason: d.reason, purge_after: new Date(at + PURGE_AFTER_MS).toISOString() };
  return { verdict: "purge", departed_at: d.at, reason: d.reason };
}

export interface PurgeEntry {
  at: string;
  workspace: string;
  team: string | null;
  reason: DepartedReason;
  departed_at: string;
  /** 这个档案自己设的备份位置上它那一份：removed 已删 / unreachable 位置不可用（留着，没有本机密钥打不开） / none 没设。 */
  backup: "removed" | "unreachable" | "none";
}

export function readPurgeLog(dataRoot: string): PurgeEntry[] {
  try {
    const j = JSON.parse(readFileSync(join(dataRoot, PURGE_LOG_FILE), "utf8")) as { v?: unknown; entries?: unknown };
    return j.v === 1 && Array.isArray(j.entries) ? (j.entries as PurgeEntry[]).slice(-100) : [];
  } catch {
    return [];
  }
}

/** 清除留下的临时目录（改名后没删干净的）。 */
const TRASH_PREFIX = ".purged-";
export function cleanupPurgeTrash(dataRoot: string): void {
  let names: string[] = [];
  try {
    names = readdirSync(dataRoot).filter((n) => n.startsWith(TRASH_PREFIX));
  } catch {
    return;
  }
  for (const n of names) {
    try {
      rmSync(join(dataRoot, n), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // 下次再删
    }
  }
}

/**
 * 清除一个团队空间在这台电脑上的资料：整个工作区目录（账本、材料与成果块、密钥文件、缓存、同步队列、日志，都在里面）先改名挪开、再删除；
 * 激活记录指向它（这台电脑当前打开的就是它）时只在 allowCurrent 下才清，并一并删掉激活记录（下次启动回到登录页）。
 * 数据库主密钥的包裹文件在主进程那边（userData），由主进程按结果删除。调用方须已关闭这个工作区的账本与子进程。
 * 返回 false = 没有清（目录名不对、是当前档案而不许、改名失败——下次再试）。
 */
export function purgeWorkspace(o: { dataRoot: string; workspace: string; allowCurrent: boolean; entry: Omit<PurgeEntry, "at" | "workspace">; now?: number }): boolean {
  const { dataRoot, workspace } = o;
  if (!WORKSPACE_NAME_PATTERN.test(workspace) || workspace === PENDING_WORKSPACE_SLUG) return false;
  const dir = join(dataRoot, workspace);
  try {
    if (!lstatSync(dir).isDirectory()) return false;
  } catch {
    return false;
  }
  const act = readActivationFile(dataRoot);
  const isCurrent = !!act && (act.workspace ?? act.firm_slug) === workspace;
  if (isCurrent && !o.allowCurrent) return false;
  const trash = join(dataRoot, `${TRASH_PREFIX}${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`);
  try {
    renameSync(dir, trash);
  } catch {
    return false;
  }
  if (isCurrent) rmSync(activationFilePath(dataRoot), { force: true });
  try {
    rmSync(trash, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // 改名后的目录不再是任何档案（名字以点开头）：下次清理
  }
  const at = new Date(o.now ?? Date.now()).toISOString();
  const entries = [...readPurgeLog(dataRoot), { at, workspace, ...o.entry }].slice(-100);
  try {
    writeJsonAtomic(join(dataRoot, PURGE_LOG_FILE), { v: 1, entries });
  } catch {
    // 记录写不进去不回滚清除（资料已删）
  }
  return true;
}

/** 工作区目录是否还在（用例与主进程核对用）。 */
export function workspaceExists(dataRoot: string, workspace: string): boolean {
  return WORKSPACE_NAME_PATTERN.test(workspace) && existsSync(join(dataRoot, workspace));
}

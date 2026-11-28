"use strict";
/**
 * 第 74 批（V48，D-325）：成员离开团队后，这台电脑上该团队空间的资料“立即锁定、30 天后清除”——主进程这一侧。无 Electron 依赖，可单测。
 *
 * 分工：
 * - 锁定：团队档案自己的内核写 <工作区>/departed-lock.json 并拒绝打开事项（packages/kernel/src/index.ts）；
 *   当前打开的是别的档案时，它的工作空间列表里看到这台电脑上的团队档案已停用，经 kernel.departed_hint 告诉主进程，主进程在那个档案里记一条提示
 *   （noteHint；提示只用来安排签名核对，不是删除依据）；
 * - 清除：主进程只为有锁定记录、到了核对时间的档案拉起一次“核对进程”（同一个内核制品，kernel.init 带 departedCheck，只交那个档案自己的数据库主密钥），
 *   由它用这台电脑在那个团队里的设备签名取签名设备目录、判定、清除工作区（services/departed-check.ts）；结果为 purged 时主进程删掉这个档案的密钥包裹文件。
 * - 当前打开的档案：内核运行时不清（账本开着）；它在同步后发现已满 30 天会发 kernel.departed_due，主进程重启内核，拉起正常内核之前先为它核对（preStart）。
 *
 * 只读写明文的锁定记录与文件名，不碰任何密钥内容（解封仍在 secret-store.cjs）；不删个人工作室或别的档案（核对进程只清它被交给的那一个工作区，
 * 判定还要求工作空间是团队、签名目录列出本人满 30 天）。
 * 第 74 批 FX3（SR2-P2-4）：内核另存一份封装的锁定记录（<工作区>/keys/departed-lock.json，主进程读不了内容）——明文记录被删或改坏、
 * 封装副本还在时，照样安排一次核对（核对进程按封装副本补回明文），“删掉明文记录就不再核对、不再清除”不成立。
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { slotOfRecord, keyFileOf, PENDING_WORKSPACE } = require("./key-slots.cjs");

const LOCK_FILE = "departed-lock.json";
const PROFILE_FILE = "profile.json";
const PURGE_AFTER_MS = 30 * 86_400_000;
/** 已有签名离开时刻、到期后两次核对至少隔 6 小时；还没有签名时刻（只有会话答复或提示）的，每天核对一次以取得它。 */
const RECHECK_DUE_MS = 6 * 3600_000;
const RECHECK_UNSIGNED_MS = 24 * 3600_000;
const TID_RE = /^ten_[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const REASONS = ["removed", "left", "disabled"];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
const iso = (v) => (typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v)) ? v : null);

/** 与内核 departed-lock.ts validLock 同一规则（用例对照两边）。 */
function validLock(x) {
  if (!x || typeof x !== "object" || x.v !== 1 || typeof x.tid !== "string" || !TID_RE.test(x.tid) || typeof x.member_slug !== "string" || !SLUG_RE.test(x.member_slug)) return null;
  if (!["session", "directory", "hint"].includes(x.source) || !iso(x.locked_at)) return null;
  if (!(x.reason === null || x.reason === undefined || REASONS.includes(x.reason))) return null;
  if (x.signed_at != null && !iso(x.signed_at)) return null;
  if (x.checked_at != null && !iso(x.checked_at)) return null;
  return { v: 1, tid: x.tid, member_slug: x.member_slug, reason: x.reason ?? null, locked_at: x.locked_at, signed_at: iso(x.signed_at), checked_at: iso(x.checked_at), source: x.source };
}

/** 这台电脑上的账号档案：工作区目录名、密钥格、账号（律所编号 + 成员标识）。 */
function profiles(dataDir) {
  let names = [];
  try {
    names = fs.readdirSync(dataDir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== PENDING_WORKSPACE).map((e) => e.name);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const rec = readJson(path.join(dataDir, name, PROFILE_FILE));
    const s = slotOfRecord(rec);
    if (!s || s.workspace !== name || !TID_RE.test(rec.tid) || !SLUG_RE.test(rec.member_slug)) continue;
    out.push({ workspace: name, slot: s.slot, tid: rec.tid, member_slug: rec.member_slug });
  }
  return out;
}

/** 当前打开的档案的工作区目录名（没有激活记录为 null）。 */
function currentWorkspace(dataDir) {
  const s = slotOfRecord(readJson(path.join(dataDir, "activation.json")));
  return s ? s.workspace : null;
}

function readLock(dataDir, p) {
  const l = validLock(readJson(path.join(dataDir, p.workspace, LOCK_FILE)));
  return l && l.tid === p.tid && l.member_slug === p.member_slug ? l : null;
}

/** 封装的锁定记录在不在（FX3；只看文件在不在，内容主进程读不了）。 */
function sealedLockPresent(dataDir, p) {
  try {
    return fs.statSync(path.join(dataDir, p.workspace, "keys", LOCK_FILE)).isFile();
  } catch {
    return false;
  }
}

/** 该不该为这个锁定记录核对一次签名信号。纯函数。 */
function dueForCheck(lock, now) {
  if (!lock) return false;
  const checked = lock.checked_at ? Date.parse(lock.checked_at) : NaN;
  // 停用（平台停用、团队停用成员）只锁不清：不按 30 天核对，每天看一次方式有没有变成移出 / 退出
  if (lock.signed_at && lock.reason !== "disabled") {
    const at = Date.parse(lock.signed_at);
    if (!(now - at >= PURGE_AFTER_MS)) return false;
    return !Number.isFinite(checked) || now - checked >= RECHECK_DUE_MS;
  }
  return !Number.isFinite(checked) || now - checked >= RECHECK_UNSIGNED_MS;
}

/** 要核对的档案（current = 也看当前打开的那一个；只在内核没运行时为 true）。 */
function planChecks(dataDir, now, { current = false } = {}) {
  const cur = currentWorkspace(dataDir);
  return profiles(dataDir)
    .filter((p) => (p.workspace === cur ? current : !current))
    // 明文记录被删或改坏、封装副本还在（FX3）：当作还没有签名时刻的锁定，照常安排（核对进程补回明文，之后按明文的节奏）
    .filter((p) => {
      const l = readLock(dataDir, p);
      return l ? dueForCheck(l, now) : sealedLockPresent(dataDir, p);
    })
    .map((p) => ({ ...p, current: p.workspace === cur }));
}

/**
 * 当前档案的工作空间列表说这台电脑上另一个团队档案已停用：在那个档案里记一条提示（已有锁定记录不动）。不是当前档案、账号对得上才记。
 * 返回 "noted" / "ignored"。
 */
function noteHint(dataDir, hint, now = Date.now()) {
  if (!hint || typeof hint.tid !== "string" || !TID_RE.test(hint.tid) || typeof hint.member_slug !== "string" || !SLUG_RE.test(hint.member_slug)) return "ignored";
  const cur = currentWorkspace(dataDir);
  const p = profiles(dataDir).find((x) => x.tid === hint.tid && x.member_slug === hint.member_slug);
  if (!p || p.workspace === cur || readLock(dataDir, p)) return "ignored";
  const file = path.join(dataDir, p.workspace, LOCK_FILE);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, tid: p.tid, member_slug: p.member_slug, reason: null, locked_at: new Date(now).toISOString(), signed_at: null, checked_at: null, source: "hint" }), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return "noted";
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    return "ignored";
  }
}

/**
 * 清除之后删掉这个档案的数据库主密钥包裹（连同改名留档的 .stale-* / .prev-* 与未完成的 .next）。
 * 第一个档案沿用的 ledger-key（legacy 格）只在这台电脑上没有别的档案也用它时才删。返回删掉的文件数。
 */
function deleteKeyFor(userDataDir, dataDir, slot) {
  if (slot === "legacy" && profiles(dataDir).some((p) => p.slot === "legacy")) return 0;
  if (slot === "legacy" && slotOfRecord(readJson(path.join(dataDir, "activation.json")))?.slot === "legacy") return 0;
  let file;
  try {
    file = keyFileOf(userDataDir, slot);
  } catch {
    return 0;
  }
  const base = path.basename(file);
  let n = 0;
  let names = [];
  try {
    names = fs.readdirSync(path.dirname(file));
  } catch {
    return 0;
  }
  for (const name of names) {
    if (name !== base && !name.startsWith(`${base}.stale-`) && !name.startsWith(`${base}.prev-`) && name !== `${base}.next`) continue;
    try {
      fs.rmSync(path.join(path.dirname(file), name), { force: true });
      n += 1;
    } catch {}
  }
  return n;
}

/**
 * 核对的编排（依赖注入，主进程与用例共用）：
 * deps = { dataDir, userDataDir, now(), loadKey(slot) → Promise<string|null|undefined>（undefined = 开发形态无密钥）, spawnCheck({ workspace, dbKey, allowCurrent }) → Promise<result|null>, log(outcome, current) }
 * 一次只跑一个；结果 purged 时删除密钥文件。返回各档案的结果。
 */
function createDepartedSweeper(deps) {
  let running = null;
  const runOne = async (p) => {
    let key;
    try {
      // 密钥文件不在（已删、从没生成）：不核对——绝不为它新生成一把
      if (!fs.existsSync(keyFileOf(deps.userDataDir, p.slot)) && deps.requireKeyFile !== false) return { workspace: p.workspace, outcome: "kept", code: "no_key" };
      key = await deps.loadKey(p.slot);
    } catch {
      key = null;
    }
    if (key === null) return { workspace: p.workspace, outcome: "kept", code: "no_key" };
    let r = null;
    try {
      r = await deps.spawnCheck({ workspace: p.workspace, dbKey: key, allowCurrent: p.current });
    } catch {
      r = null;
    }
    const outcome = r && ["purged", "waiting", "not_listed", "kept"].includes(r.outcome) && r.workspace === p.workspace ? r.outcome : r ? "failed" : "timeout";
    deps.log?.(outcome, p.current);
    if (outcome === "purged" && !fs.existsSync(path.join(deps.dataDir, p.workspace))) deleteKeyFor(deps.userDataDir, deps.dataDir, p.slot);
    return { workspace: p.workspace, outcome, code: r && typeof r.code === "string" ? r.code : outcome };
  };
  const sweep = ({ current = false } = {}) => {
    if (running) return running;
    running = (async () => {
      const out = [];
      for (const p of planChecks(deps.dataDir, deps.now(), { current })) out.push(await runOne(p));
      return out;
    })().finally(() => {
      running = null;
    });
    return running;
  };
  return { sweep, busy: () => running };
}

module.exports = { LOCK_FILE, PURGE_AFTER_MS, validLock, profiles, currentWorkspace, dueForCheck, planChecks, noteHint, deleteKeyFor, createDepartedSweeper, sealedLockPresent };

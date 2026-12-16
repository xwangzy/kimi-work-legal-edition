/**
 * 升级前自动留一份账本（V55 四视角评审 G-1）：客户端迁移不可退，原来只靠律师自己先做备份。
 *
 * - 开库后发现有没跑过的迁移，先把账本原样复制一份再迁移（页级密文照抄，仍只能用本机主密钥打开）；
 * - 迁移失败：把这一份放回去再报错——旧版客户端照样能打开，律师的数据停在升级前，不会卡在“一半新、一半旧”；
 * - 迁移成功：这一份留 30 天，只留最新一份，供退回旧版时由支持人员放回；
 * - 删除事项、移除本机副本时一并删掉：这一份里还有该事项的密钥包裹，不删就谈不上删除（与备份旧代同一口径，R2A-10）；
 * - 不进备份位置，不出本机。磁盘放不下时不拦升级，只记一条日志。
 */
import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readdirSync, renameSync, rmSync, statfsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { KernelDb } from "../db.ts";

const KEEP_MS = 30 * 86_400_000;
/** ledger.db.before-0134-20261216093000：哪一号迁移之前、什么时候留的。 */
const COPY_RE = /^ledger\.db\.before-(\d{4})-(\d{14})$/;

export interface PreUpgradeCopy {
  file: string;
  /** 升级前已跑到的迁移号。 */
  before: string;
  at: string;
  bytes: number;
}

export function preUpgradeCopies(dbFile: string): PreUpgradeCopy[] {
  const dir = dirname(dbFile);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((f) => {
      const m = COPY_RE.exec(f);
      if (!m) return [];
      const t = m[2]!;
      return [{ file: join(dir, f), before: m[1]!, at: `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}Z`, bytes: statSync(join(dir, f)).size }];
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** 删掉全部（删除事项时）或过期、多余的（启动时）。返回删了几份。 */
export function dropPreUpgradeCopies(dbFile: string, o: { all?: boolean; now?: number } = {}): number {
  const now = o.now ?? Date.now();
  let n = 0;
  preUpgradeCopies(dbFile).forEach((c, i) => {
    if (o.all || i > 0 || now - Date.parse(c.at) > KEEP_MS) {
      rmSync(c.file, { force: true });
      n++;
    }
  });
  return n;
}

export type MigrateOutcome = { copied: PreUpgradeCopy | null; skipped: "none_pending" | "new_ledger" | "no_space" | null };

/** 带升级前副本的迁移。失败时把副本放回并抛出原错误；调用方不得再用这个 db。 */
export function migrateWithCopy(db: KernelDb, dbFile: string, o: { migrationsDir?: string; now?: Date; freeBytes?: number } = {}): MigrateOutcome {
  const { applied, pending } = db.pendingMigrations(o.migrationsDir);
  if (pending.length === 0 || applied.length === 0) {
    db.migrate(o.migrationsDir);
    return { copied: null, skipped: pending.length === 0 ? "none_pending" : "new_ledger" };
  }
  // 把日志并回主文件再复制：复制出来的单个文件就是完整的账本
  db.db.pragma("wal_checkpoint(TRUNCATE)");
  const size = statSync(dbFile).size;
  let free = o.freeBytes;
  if (free === undefined) {
    try {
      const s = statfsSync(dirname(dbFile));
      free = Number(s.bavail) * Number(s.bsize);
    } catch {
      free = Number.POSITIVE_INFINITY;
    }
  }
  // 迁移本身也要写盘：留出两倍再复制
  if (free < size * 2 + 50 * 1024 * 1024) {
    db.migrate(o.migrationsDir);
    return { copied: null, skipped: "no_space" };
  }
  const stamp = (o.now ?? new Date()).toISOString().replace(/\D/g, "").slice(0, 14);
  const target = join(dirname(dbFile), `${basename(dbFile)}.before-${applied[applied.length - 1]!.slice(0, 4)}-${stamp}`);
  const tmp = `${target}.part`;
  try {
    copyFileSync(dbFile, tmp);
    const fd = openSync(tmp, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, target);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  try {
    db.migrate(o.migrationsDir);
  } catch (e) {
    db.close();
    for (const s of ["-wal", "-shm"]) rmSync(`${dbFile}${s}`, { force: true });
    copyFileSync(target, dbFile);
    throw e;
  }
  dropPreUpgradeCopies(dbFile, { now: (o.now ?? new Date()).getTime() });
  return { copied: preUpgradeCopies(dbFile)[0] ?? null, skipped: null };
}

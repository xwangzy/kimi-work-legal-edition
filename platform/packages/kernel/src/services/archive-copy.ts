/**
 * 成果签发后另存到律所指定的文件夹（V55 恢复第 8 项）。
 *
 * - 只往这台电脑的律师自己选过的文件夹里写；文件夹不在就说不在，绝不代建（没接上的网络盘代建出来会落在本机硬盘上）；
 * - 绝不覆盖：先写同目录临时文件，再用“目标已存在就失败”的方式落位；重名且内容不同的加（2）（3）；内容一样的不再存一份；
 * - 写之前算一次摘要、落位之后读回来再算一次，不一致就删掉刚写的那份并报失败；
 * - 全部走异步文件操作并限时：网络盘断了会一直不回应，不能把整个后台服务卡住。
 */
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, link, lstat, mkdir, open, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, sep } from "node:path";
import { DomainError } from "@zr-legal/domain";
import { ARCHIVE_LAYOUTS, type ArchiveLayout } from "@zr-legal/firm-trust";
import type { KernelDb } from "../db.ts";
import type { Identity } from "../identity.ts";

export type ArchiveForm = "internal" | "external";
export const FORM_LABEL: Readonly<Record<ArchiveForm, string>> = { internal: "内部稿", external: "对外版" };
export { ARCHIVE_LAYOUTS, type ArchiveLayout };

export type ArchiveFault = "no_dir" | "dir_missing" | "no_permission" | "read_only" | "no_space" | "timeout" | "too_long" | "bad_path" | "changed" | "names_used" | "not_ready" | "io";
const FAULT_TEXT: Readonly<Record<ArchiveFault, string>> = {
  no_dir: "还没有选另存到哪个文件夹",
  dir_missing: "找不到那个文件夹。网络盘请先接上，移动硬盘请先插好，再点“重试”",
  no_permission: "没有权限写进那个文件夹。请让 IT 开通写入权限，或换一个文件夹",
  read_only: "那个位置是只读的，写不进去。请换一个文件夹",
  no_space: "那个位置的空间满了",
  timeout: "那个位置没有回应，多半是网络盘断开了。接上后点“重试”",
  too_long: "文件夹加文件名太长，系统存不下。请换一个层级浅一些的文件夹",
  bad_path: "那个位置不能用：它是快捷方式、别名，或在 Kimi Work 自己的数据目录里",
  changed: "存进去的文件和原件对不上，已删掉那一份。请点“重试”",
  names_used: "同名文件太多了，请先整理那个文件夹",
  not_ready: "",
  io: "没有存成，请点“重试”",
};
export class ArchiveError extends Error {
  code: ArchiveFault;
  constructor(code: ArchiveFault, message?: string) {
    super(message ?? FAULT_TEXT[code]);
    this.code = code;
  }
}

function faultOf(e: unknown): ArchiveError {
  if (e instanceof ArchiveError) return e;
  const c = String((e as NodeJS.ErrnoException)?.code ?? "");
  if (["ENOENT", "ENOTDIR", "ENXIO", "ENODEV"].includes(c)) return new ArchiveError("dir_missing");
  if (c === "EACCES" || c === "EPERM") return new ArchiveError("no_permission");
  if (c === "EROFS") return new ArchiveError("read_only");
  if (c === "ENOSPC" || c === "EDQUOT") return new ArchiveError("no_space");
  if (c === "ENAMETOOLONG") return new ArchiveError("too_long");
  if (["ETIMEDOUT", "EHOSTDOWN", "EHOSTUNREACH", "ENETDOWN", "ENETUNREACH", "ECONNRESET", "ESTALE", "EIO"].includes(c)) return new ArchiveError("timeout");
  return new ArchiveError("io");
}

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const within = (p: string, root: string): boolean => {
  const fold = (x: string): string => (process.platform === "win32" || process.platform === "darwin" ? x.toLowerCase() : x);
  const r = relative(fold(root), fold(p));
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/** 一层文件夹或文件名：去掉各系统不许用的字符、收尾的点和空格、Windows 保留名，限长。 */
export function safeSegment(name: string, max = 60): string {
  const s = name
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  const cut = [...s].slice(0, max).join("").replace(/^\.+/, "").replace(/[. ]+$/, "");
  if (!cut) return "未命名";
  return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i.test(cut) ? `_${cut}` : cut;
}
const fileName = (name: string): string => {
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? "";
  return `${safeSegment(name.slice(0, name.length - ext.length), 90)}${ext}`;
};

/** 存在哪一层：按选定的办法分，内部稿和对外版再各进一个文件夹，免得拿错。 */
export function folderSegments(layout: ArchiveLayout, matterTitle: string, date: string, form: ArchiveForm): string[] {
  const m = safeSegment(matterTitle);
  const [y, mo] = date.split("-");
  const head = layout === "flat" ? [] : layout === "matter_month" ? [m, `${y}-${mo}`] : layout === "year_matter" ? [y!, m] : [m];
  return [...head, FORM_LABEL[form]];
}

/** 限时：到点就当没回应；迟到的动作看 stop.on 自己收手，不再落位。 */
async function timed<T>(ms: number, run: (stop: { on: boolean }) => Promise<T>): Promise<T> {
  const stop = { on: false };
  let t: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_r, no) => {
    t = setTimeout(() => {
      stop.on = true;
      no(new ArchiveError("timeout"));
    }, ms);
  });
  try {
    return await Promise.race([run(stop), late]);
  } catch (e) {
    throw faultOf(e);
  } finally {
    clearTimeout(t);
  }
}

export interface ArchiveFs {
  /** 用例用：换掉落位的动作。 */
  link?: typeof link;
  readFile?: typeof readFile;
}

async function openRoot(dir: string, appData: string): Promise<string> {
  if (!isAbsolute(dir)) throw new ArchiveError("bad_path");
  const real = await realpath(dir);
  if (!(await stat(real)).isDirectory()) throw new ArchiveError("bad_path");
  const app = await realpath(appData).catch(() => appData);
  if (within(real, app) || within(dir, appData)) throw new ArchiveError("bad_path");
  return real;
}

/** 能不能往这里写：真的写一个空文件再删掉（权限位在网络盘上不可信）。 */
export async function checkFolder(dir: string, appData: string, ms = 10_000): Promise<string> {
  return timed(ms, async () => {
    const real = await openRoot(dir, appData);
    const probe = join(real, `.kwl-${randomBytes(6).toString("hex")}.part`);
    const f = await open(probe, "wx");
    await f.close();
    await rm(probe, { force: true });
    return real;
  });
}

/** 存一份。返回相对位置；same = 那里已经有一份内容完全一样的。 */
export async function putCopy(o: { dir: string; appData: string; segments: readonly string[]; filename: string; bytes: Uint8Array; ms?: number; fs?: ArchiveFs }): Promise<{ rel: string; sha256: string; same: boolean }> {
  const want = sha256(o.bytes);
  return timed(o.ms ?? 30_000, async (stop) => {
    const root = await openRoot(o.dir, o.appData);
    let dir = root;
    for (const s of o.segments) {
      dir = join(dir, s);
      await mkdir(dir).catch((e) => {
        if (e?.code !== "EEXIST") throw e;
      });
      // 中间有一层被换成快捷方式或链接的，不跟过去
      const st = await lstat(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) throw new ArchiveError("bad_path");
    }
    if (!within(await realpath(dir), root)) throw new ArchiveError("bad_path");
    // 上次断电留下的临时文件（超过 1 小时）顺手清掉
    for (const n of await readdir(dir).catch(() => [] as string[])) {
      if (!/^\.kwl-[0-9a-f]{12}\.part$/.test(n)) continue;
      const st = await lstat(join(dir, n)).catch(() => null);
      if (st?.isFile() && Date.now() - st.mtimeMs > 3600_000) await rm(join(dir, n), { force: true });
    }
    const tmp = join(dir, `.kwl-${randomBytes(6).toString("hex")}.part`);
    const read = o.fs?.readFile ?? readFile;
    try {
      const f = await open(tmp, "wx");
      try {
        await f.writeFile(o.bytes);
        // 有的网络盘不支持落盘确认：后面还要读回来核对，不因此失败
        await f.sync().catch(() => {});
      } finally {
        await f.close();
      }
      const name = fileName(o.filename);
      const ext = extname(name);
      for (let n = 1; n <= 50; n++) {
        const final = join(dir, n === 1 ? name : `${name.slice(0, name.length - ext.length)}（${n}）${ext}`);
        const st = await lstat(final).catch((e) => {
          if (e?.code === "ENOENT") return null;
          throw e;
        });
        if (st) {
          if (st.isFile() && st.size === o.bytes.byteLength && sha256(await read(final)) === want) return { rel: relative(root, final), sha256: want, same: true };
          continue;
        }
        if (stop.on) throw new ArchiveError("timeout");
        const taken = await (o.fs?.link ?? link)(tmp, final).then(
          () => false,
          async (e) => {
            if (e?.code === "EEXIST") return true;
            // 不支持硬链接的盘（多数网络盘、exFAT）：带“已存在就失败”的复制
            return copyFile(tmp, final, constants.COPYFILE_EXCL).then(
              () => false,
              (x) => {
                if (x?.code === "EEXIST") return true;
                throw x;
              },
            );
          },
        );
        if (taken) continue;
        // 读回来对一遍；对不上的是刚写坏的，删掉，不留一份错的在律所的文件夹里
        const back = await read(final).catch(() => null);
        if (!back || sha256(back) !== want) {
          await rm(final, { force: true }).catch(() => {});
          throw new ArchiveError("changed");
        }
        return { rel: relative(root, final), sha256: want, same: false };
      }
      throw new ArchiveError("names_used");
    } finally {
      await rm(tmp, { force: true }).catch(() => {});
    }
  });
}

// ─── 接口 ───

interface SettingsRow {
  dir: string;
  layout: ArchiveLayout | null;
  auto: number;
}
interface CopyRow {
  copy_id: string;
  artifact_version_id: string;
  form: ArchiveForm;
  root_hash: string;
  rel_path: string | null;
  sha256: string | null;
  status: "saved" | "failed";
  error_code: string | null;
  created_at: string;
}
export interface ArchiveResult {
  form: ArchiveForm;
  state: "saved" | "same" | "failed";
  /** 相对选定文件夹的位置 */
  where: string | null;
  code: ArchiveFault | null;
  message: string | null;
}

type Handler = (p: any, id: Identity) => any;
export interface ArchiveApiDeps {
  db: KernelDb;
  appData: string;
  newId: () => string;
  now: () => string;
  today: () => string;
  firmLayout: () => ArchiveLayout | null;
  requireArtifact: (aid: string, id: Identity) => any;
  requireMatterWriter: (mid: string, id: Identity) => void;
  /** 停用的电脑、撤回的法规库：不许再往外写明文 */
  assertAllowed: (art: any) => void;
  internal: (art: any, id: Identity) => { filename: string; bytes: Uint8Array };
  /** 对外版（干净稿，带看得见的标识）；不能出的抛 DomainError */
  external: (art: any, id: Identity) => { filename: string; bytes: Uint8Array };
  recordExternal: (art: any, id: Identity, f: { filename: string; sha256: string }) => void;
  audit: (id: Identity, action: string, kind: string, objectId: string, detail: string) => void;
  fs?: ArchiveFs;
  ms?: number;
}

export function createArchiveApi(d: ArchiveApiDeps): Record<string, Handler> {
  const { db } = d;
  const row = (id: Identity): SettingsRow | null => db.get<SettingsRow>(`SELECT dir, layout, auto FROM archive_settings WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId]) ?? null;
  const layoutOf = (s: SettingsRow | null): ArchiveLayout => s?.layout ?? d.firmLayout() ?? "matter";
  const rootHash = (dir: string): string => sha256(Buffer.from(dir));
  const view = (id: Identity) => {
    const s = row(id);
    return { dir: s?.dir ?? null, name: s ? basename(s.dir) || s.dir : null, layout: s?.layout ?? null, firm_layout: d.firmLayout(), effective: layoutOf(s), auto: s?.auto === 1, sample: folderSegments(layoutOf(s), "甲公司与乙公司买卖合同纠纷", d.today(), "external").join(` ${sep === "\\" ? "\\" : "/"} `) };
  };
  const copies = (id: Identity, aid: string): CopyRow[] => db.all<CopyRow>(`SELECT copy_id, artifact_version_id, form, root_hash, rel_path, sha256, status, error_code, created_at FROM archive_copies WHERE artifact_version_id = ? AND user_id = ? AND tenant_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50`, [aid, id.userId, id.tenantId]);
  /** 每种版本最近一次的结果。 */
  const latest = (id: Identity, aid: string): ArchiveResult[] => {
    const all = copies(id, aid);
    return (["internal", "external"] as const).flatMap((form) => {
      const c = all.find((x) => x.form === form);
      if (!c) return [];
      const code = c.error_code as ArchiveFault | null;
      return [{ form, state: c.status, where: c.rel_path, code, message: code ? FAULT_TEXT[code] || null : null, at: c.created_at }];
    });
  };
  const busy = new Set<string>();
  const save = (a: any, id: Identity, form: ArchiveForm, root: string, rel: string, sha: string): void =>
    void db.run(`INSERT INTO archive_copies (copy_id, tenant_id, matter_id, artifact_version_id, user_id, form, root_hash, rel_path, sha256, status, error_code, created_at) VALUES (?,?,?,?,?,?,?,?,?,'saved',NULL,?)`, [d.newId(), id.tenantId, a.matter_id, a.artifact_version_id, id.userId, form, root, rel, sha, d.now()]);

  return {
    "archive.settings": (_p, id) => view(id),
    /** 选文件夹（桌面客户端由主进程把句柄换成 dir）、换分法、要不要签发后自动存。只改传来的那几项。 */
    "archive.set": async (p, id) => {
      const old = row(id);
      let dir = old?.dir ?? null;
      if (p?.dir !== undefined) {
        try {
          dir = await checkFolder(String(p.dir), d.appData, d.ms);
        } catch (e) {
          const f = faultOf(e);
          throw new DomainError("validation", f.message, 422, { reason: f.code });
        }
      }
      if (!dir) throw new DomainError("validation", FAULT_TEXT.no_dir, 422, { reason: "no_dir" });
      const layout = p?.layout === undefined ? (old?.layout ?? null) : p.layout === null ? null : String(p.layout);
      if (layout !== null && !(ARCHIVE_LAYOUTS as readonly string[]).includes(layout)) throw new DomainError("validation", "没有这种分文件夹的办法", 422);
      const auto = p?.auto === undefined ? (old?.auto ?? 0) : p.auto === true ? 1 : 0;
      db.run(`INSERT INTO archive_settings (tenant_id, user_id, dir, layout, auto, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(tenant_id, user_id) DO UPDATE SET dir = excluded.dir, layout = excluded.layout, auto = excluded.auto, updated_at = excluded.updated_at`, [id.tenantId, id.userId, dir, layout, auto, d.now()]);
      // 审计只记路径的摘要：路径里常有当事人名称
      d.audit(id, "archive.set", "user", id.userId, JSON.stringify({ root: rootHash(dir), layout, auto }));
      return view(id);
    },
    "archive.clear": (_p, id) => {
      const s = row(id);
      if (s) {
        db.run(`DELETE FROM archive_settings WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId]);
        d.audit(id, "archive.clear", "user", id.userId, JSON.stringify({ root: rootHash(s.dir) }));
      }
      return view(id);
    },
    /** 那个文件夹现在能不能写。 */
    "archive.check": async (_p, id) => {
      const s = row(id);
      if (!s) return { ok: false, code: "no_dir", message: FAULT_TEXT.no_dir };
      try {
        await checkFolder(s.dir, d.appData, d.ms);
        return { ok: true, code: null, message: null };
      } catch (e) {
        const f = faultOf(e);
        return { ok: false, code: f.code, message: f.message };
      }
    },
    "archive.list": (p, id) => {
      const a = d.requireArtifact(String(p?.artifact_version_id ?? ""), id);
      return { settings: view(id), copies: latest(id, a.artifact_version_id), forms: formsOf(a) };
    },
    "archive.save": async (p, id) => {
      const a = d.requireArtifact(String(p?.artifact_version_id ?? ""), id);
      d.requireMatterWriter(a.matter_id, id);
      if (a.status !== "approved" && a.status !== "issued") throw new DomainError("conflict", "签发之后才能另存到律所的文件夹", 409, { reason: "not_signed" });
      const s = row(id);
      if (!s) throw new DomainError("conflict", FAULT_TEXT.no_dir, 409, { reason: "no_dir" });
      d.assertAllowed(a);
      const asked = Array.isArray(p?.forms) ? (p.forms as unknown[]).map(String) : null;
      const forms = formsOf(a).filter((f) => !asked || asked.includes(f));
      if (forms.length === 0) throw new DomainError("validation", "没有要存的版本", 422);
      const key = `${id.userId}:${a.artifact_version_id}`;
      if (busy.has(key)) throw new DomainError("conflict", "正在存，请稍等", 409, { reason: "busy" });
      busy.add(key);
      try {
        const title = db.get<{ title: string }>(`SELECT title FROM matters WHERE matter_id = ?`, [a.matter_id])?.title ?? "";
        const root = rootHash(s.dir);
        const results: ArchiveResult[] = [];
        for (const form of forms) {
          const prev = copies(id, a.artifact_version_id).find((c) => c.form === form && c.status === "saved" && c.root_hash === root && c.rel_path && c.sha256);
          let res: ArchiveResult;
          let sha: string | null = null;
          try {
            // 存过、文件还在、没被改过的，不再存第二份
            if (prev && (await stillThere(join(s.dir, prev.rel_path!), prev.sha256!, d.ms))) {
              res = { form, state: "same", where: prev.rel_path, code: null, message: null };
              // 上一次没存成、这次发现早就在：把“没存成”盖掉
              if (copies(id, a.artifact_version_id).find((c) => c.form === form)?.status === "failed") save(a, id, form, root, prev.rel_path!, prev.sha256!);
            } else {
              let f: { filename: string; bytes: Uint8Array };
              try {
                f = form === "internal" ? d.internal(a, id) : d.external(a, id);
              } catch (e) {
                if (e instanceof DomainError) throw new ArchiveError("not_ready", e.message);
                throw e;
              }
              const put = await putCopy({ dir: s.dir, appData: d.appData, segments: folderSegments(layoutOf(s), title, d.today(), form), filename: f.filename, bytes: f.bytes, ...(d.ms ? { ms: d.ms } : {}), ...(d.fs ? { fs: d.fs } : {}) });
              sha = put.sha256;
              res = { form, state: put.same ? "same" : "saved", where: put.rel, code: null, message: null };
              db.tx(() => {
                save(a, id, form, root, put.rel, put.sha256);
                if (form === "external") d.recordExternal(a, id, { filename: basename(put.rel), sha256: put.sha256 });
              });
              d.audit(id, `artifact.archived_${form}`, "artifact", a.artifact_version_id, JSON.stringify({ sha256: sha, root }));
            }
          } catch (e) {
            const f = faultOf(e);
            res = { form, state: "failed", where: null, code: f.code, message: f.message };
            db.run(`INSERT INTO archive_copies (copy_id, tenant_id, matter_id, artifact_version_id, user_id, form, root_hash, rel_path, sha256, status, error_code, created_at) VALUES (?,?,?,?,?,?,?,NULL,NULL,'failed',?,?)`, [d.newId(), id.tenantId, a.matter_id, a.artifact_version_id, id.userId, form, root, f.code, d.now()]);
            d.audit(id, "artifact.archive_failed", "artifact", a.artifact_version_id, JSON.stringify({ form, code: f.code, root }));
          }
          results.push(res);
        }
        return { results, settings: view(id) };
      } finally {
        busy.delete(key);
      }
    },
  };
}

/** Word 两种都存；别的格式没有对外版。 */
const formsOf = (a: { filename: string }): ArchiveForm[] => (/\.docx$/i.test(a.filename) ? ["internal", "external"] : ["internal"]);

async function stillThere(p: string, want: string, ms = 30_000): Promise<boolean> {
  return timed(ms, async () => {
    const st = await lstat(p).catch((e) => {
      if (e?.code === "ENOENT") return null;
      throw e;
    });
    if (!st?.isFile()) {
      // 文件不在：区分“被挪走了”（照常再存）和“整个文件夹不在”（报错）由后面的写入去说
      return false;
    }
    await access(p, constants.R_OK);
    return sha256(await readFile(p)) === want;
  });
}

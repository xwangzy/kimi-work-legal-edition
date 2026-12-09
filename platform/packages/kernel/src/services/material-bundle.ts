/**
 * 第 78 批：成批导入材料——一个文件夹（含子文件夹）或一个压缩包（.zip）一次展开，逐份按 materials.import 同一口径导入。
 *
 * 流程：bundle_open 只在本机展开出清单（文件夹按案卷文件夹同一套规则遍历：不跟随链接、层级与份数上限、隐藏与临时文件不看；
 * 压缩包在内存里解析，不写临时目录），律师端拿到清单后一份一份调 bundle_import（界面逐份显示进度与结果，单份失败不影响其他），
 * 做完调 bundle_close。界面只拿到相对位置与文件名，拿不到本机路径。
 *
 * 压缩包的防护：路径穿越（..、绝对路径、盘符）的条目跳过并说明；加密条目、不支持的压缩方式跳过；压缩包里的压缩包不展开（请先解压）；
 * 条目数、单份大小（与 materials.import 同为 100 MB）、总解压量、压缩比都设上限；解压时按声明大小封顶并核对 CRC，声明不实的条目跳过。
 * 文件名：带 UTF-8 标志或本身是合法 UTF-8 的按 UTF-8，否则按 GBK（Windows 中文系统“发送到压缩文件夹”打的包），有 Info-ZIP Unicode 路径扩展时以它为准。
 */
import { lstatSync, readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { DomainError } from "@zr-legal/domain";
import { legacyFormatNotice } from "./parser.ts";
import { FOLDER_MAX_FILES, MIME_BY_EXT, UNSUPPORTED_REASON, appDataRoot, ignoredFolderEntry, realOrSelf, walkFolder, within, type FolderSkip } from "./matter-folder.ts";

/** 单份上限（与 materials.import 一致）。 */
export const BUNDLE_MAX_FILE_BYTES = 100 * 1024 * 1024;
/** 压缩包本身的上限（整个读进内存解析）。 */
export const BUNDLE_MAX_ZIP_BYTES = 1024 * 1024 * 1024;
/** 压缩包解压后总量上限。 */
export const BUNDLE_MAX_TOTAL_UNCOMPRESSED = 4 * 1024 * 1024 * 1024;
/** 中央目录条目数上限（含文件夹条目与跳过的）。 */
export const BUNDLE_MAX_ZIP_ENTRIES = 20_000;
/** 单条压缩比上限（大于 1 MB 的条目才看）。 */
export const BUNDLE_MAX_RATIO = 200;
/** 清单在内存里保留多久（最后一次使用起算）。 */
const BUNDLE_TTL_MS = 30 * 60_000;
/** 同时打开的清单数（每人每台电脑）。 */
const BUNDLE_MAX_OPEN = 4;
const ARCHIVE_EXT = new Set(["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz"]);

export interface BundleSkip {
  rel_path: string;
  reason: string;
}

/** 压缩包中央目录里的一条（只记位置，用到时再解压）。 */
interface ZipItem {
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

interface BundleItem {
  index: number;
  rel_path: string;
  /** 存进事项时用的文件名（同一批里重名的补上所在文件夹）。 */
  filename: string;
  size: number;
  mime: string;
  abs?: string;
  zip?: ZipItem;
}

interface Bundle {
  id: string;
  tid: string;
  uid: string;
  matterId: string;
  kind: "folder" | "zip";
  name: string;
  items: BundleItem[];
  buf?: Buffer;
  usedAt: number;
}

export interface BundleView {
  bundle_id: string;
  kind: "folder" | "zip";
  name: string;
  entries: { index: number; rel_path: string; filename: string; size: number }[];
  skipped: BundleSkip[];
  skipped_total: number;
  capped: boolean;
  cap: number;
}

const extOf = (name: string): string => {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  return m ? m[1]!.toLowerCase() : "";
};

const utf8Fatal = new TextDecoder("utf-8", { fatal: true });
const gbk = (() => {
  try {
    return new TextDecoder("gbk");
  } catch {
    return null;
  }
})();

/** 压缩包里的文件名：UTF-8 标志 → UTF-8；否则合法 UTF-8 按 UTF-8，不合法按 GBK（没有 GBK 解码器时按 latin1 原样）。 */
export function decodeZipName(raw: Buffer, flags: number): string {
  if (flags & 0x0800) return raw.toString("utf8");
  if (raw.every((b) => b < 0x80)) return raw.toString("latin1");
  try {
    return utf8Fatal.decode(raw);
  } catch {
    return gbk ? gbk.decode(raw) : raw.toString("latin1");
  }
}

/** Info-ZIP Unicode 路径扩展（0x7075）：版本 1、CRC 与原文件名字节一致时用其中的 UTF-8 名。 */
function unicodePathExtra(extra: Buffer, rawName: Buffer): string | null {
  let o = 0;
  while (o + 4 <= extra.length) {
    const id = extra.readUInt16LE(o);
    const len = extra.readUInt16LE(o + 2);
    if (o + 4 + len > extra.length) return null;
    if (id === 0x7075 && len >= 5 && extra[o + 4] === 1 && extra.readUInt32LE(o + 5) === crc32(rawName)) {
      return extra.subarray(o + 9, o + 4 + len).toString("utf8");
    }
    o += 4 + len;
  }
  return null;
}

/** 条目路径归一：反斜杠当分隔符；..、绝对路径、盘符、空段返回 null（可疑，跳过）。 */
export function safeZipPath(name: string): string | null {
  const n = name.replace(/\\/g, "/");
  if (n.startsWith("/") || /^[A-Za-z]:/.test(n)) return null;
  const segs = n.split("/").filter((s, i, a) => !(s === "" && i === a.length - 1));
  if (segs.some((s) => s === ".." || s === "" || s === "." || /[\u0000-\u001f]/.test(s))) return null;
  return segs.join("/");
}

/** 同一批里重名：“附件1.pdf”出现两次 → “附件1（合同）.pdf”“附件1（证据）.pdf”（补上所在文件夹名；仍重名再补序号）。 */
export function bundleFilenames(rels: string[]): string[] {
  const base = rels.map((r) => r.split("/").pop()!);
  const count = new Map<string, number>();
  for (const b of base) count.set(b.toLowerCase(), (count.get(b.toLowerCase()) ?? 0) + 1);
  const used = new Set<string>();
  return rels.map((r, i) => {
    const b = base[i]!;
    let out = b;
    if ((count.get(b.toLowerCase()) ?? 0) > 1) {
      const segs = r.split("/");
      const dir = segs.length > 1 ? segs[segs.length - 2]! : "根目录";
      const ext = extname(b);
      out = `${b.slice(0, b.length - ext.length)}（${dir}）${ext}`;
    }
    let k = 2;
    const stem = out;
    while (used.has(out.toLowerCase())) {
      const ext = extname(stem);
      out = `${stem.slice(0, stem.length - ext.length)}（${k++}）${ext}`;
    }
    used.add(out.toLowerCase());
    return out;
  });
}

const zipBad = (msg: string) => new DomainError("unsupported_file", msg, 422);

/** 解析压缩包的中央目录：返回可导入的条目与跳过说明。不解压。 */
export function scanZip(buf: Buffer): { items: { rel: string; zip: ZipItem }[]; skipped: BundleSkip[]; capped: boolean } {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw zipBad("不是有效的 ZIP 压缩包（可能已损坏，或是 RAR/7z 格式）：请先解压，再用“导入文件夹”");
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw zipBad("这个压缩包是大容量格式（ZIP64），本机不直接展开：请先解压，再用“导入文件夹”");
  if (count > BUNDLE_MAX_ZIP_ENTRIES) throw zipBad(`压缩包里有 ${count} 个条目，超过 ${BUNDLE_MAX_ZIP_ENTRIES} 个：请先解压，挑出本事项的材料再导入`);
  const items: { rel: string; zip: ZipItem }[] = [];
  const skipped: BundleSkip[] = [];
  let capped = false;
  let total = 0;
  let o = cdOffset;
  for (let i = 0; i < count; i++) {
    if (o + 46 > buf.length || buf.readUInt32LE(o) !== 0x02014b50) throw zipBad("压缩包目录损坏，打不开：请重新下载或重新打包");
    const flags = buf.readUInt16LE(o + 8);
    const method = buf.readUInt16LE(o + 10);
    const crc = buf.readUInt32LE(o + 16);
    const compressedSize = buf.readUInt32LE(o + 20);
    const uncompressedSize = buf.readUInt32LE(o + 24);
    const nameLen = buf.readUInt16LE(o + 28);
    const extraLen = buf.readUInt16LE(o + 30);
    const commentLen = buf.readUInt16LE(o + 32);
    const localOffset = buf.readUInt32LE(o + 42);
    const rawName = buf.subarray(o + 46, o + 46 + nameLen);
    const extra = buf.subarray(o + 46 + nameLen, o + 46 + nameLen + extraLen);
    o += 46 + nameLen + extraLen + commentLen;
    const name = unicodePathExtra(extra, rawName) ?? decodeZipName(rawName, flags);
    if (/[\\/]$/.test(name)) continue; // 文件夹条目
    const rel = safeZipPath(name);
    if (!rel) {
      skipped.push({ rel_path: name.slice(0, 200), reason: "路径可疑（含“..”或从根目录写起），没有导入" });
      continue;
    }
    const segs = rel.split("/");
    if (segs[0] === "__MACOSX" || segs.some((s) => ignoredFolderEntry(s))) continue;
    const leaf = segs[segs.length - 1]!;
    const ext = extOf(leaf);
    if (ARCHIVE_EXT.has(ext)) {
      skipped.push({ rel_path: rel, reason: "压缩包里的压缩包没有展开：请先解压它，再导入里面的文件" });
      continue;
    }
    if (!MIME_BY_EXT[ext]) {
      skipped.push({ rel_path: rel, reason: legacyFormatNotice(leaf) ?? UNSUPPORTED_REASON });
      continue;
    }
    if (flags & 0x0001) {
      skipped.push({ rel_path: rel, reason: "这份文件在压缩包里设了密码，打不开：请解压后再导入" });
      continue;
    }
    if (method !== 0 && method !== 8) {
      skipped.push({ rel_path: rel, reason: "压缩方式本机不支持：请先解压，再用“导入文件夹”" });
      continue;
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      skipped.push({ rel_path: rel, reason: "这份文件太大（ZIP64），没有导入：请先解压" });
      continue;
    }
    if (uncompressedSize > BUNDLE_MAX_FILE_BYTES) {
      skipped.push({ rel_path: rel, reason: `超过单份 ${BUNDLE_MAX_FILE_BYTES / 1024 / 1024} MB 的上限，没有导入` });
      continue;
    }
    if (uncompressedSize > 1024 * 1024 && (compressedSize === 0 || uncompressedSize / compressedSize > BUNDLE_MAX_RATIO)) {
      skipped.push({ rel_path: rel, reason: "压缩比异常（疑似压缩炸弹），没有导入" });
      continue;
    }
    if (items.length >= FOLDER_MAX_FILES) {
      capped = true;
      continue;
    }
    total += uncompressedSize;
    if (total > BUNDLE_MAX_TOTAL_UNCOMPRESSED) {
      capped = true;
      continue;
    }
    items.push({ rel, zip: { method, flags, crc, compressedSize, uncompressedSize, localOffset } });
  }
  return { items, skipped, capped };
}

/** 解压一条：按声明大小封顶（多一个字节即报错），并核对长度与 CRC。 */
export function extractZipItem(buf: Buffer, z: ZipItem): Buffer {
  const lo = z.localOffset;
  if (lo + 30 > buf.length || buf.readUInt32LE(lo) !== 0x04034b50) throw zipBad("压缩包里这份文件的位置不对（压缩包可能已损坏）");
  const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28);
  const end = start + z.compressedSize;
  if (end > buf.length) throw zipBad("压缩包不完整（可能没下载完）");
  const data = buf.subarray(start, end);
  let out: Buffer;
  if (z.method === 0) out = Buffer.from(data);
  else {
    try {
      out = inflateRawSync(data, { maxOutputLength: Math.max(1, z.uncompressedSize) + 1 });
    } catch {
      throw zipBad("压缩包里这份文件解不开（数据损坏，或实际大小与声明不符）");
    }
  }
  if (out.length !== z.uncompressedSize || (crc32(out) >>> 0) !== (z.crc >>> 0)) throw zipBad("压缩包里这份文件校验不通过（数据损坏，或实际大小与声明不符）");
  return out;
}

/** 本机打开的清单（内存，30 分钟不用即清）。 */
export class BundleStore {
  private readonly bundles = new Map<string, Bundle>();
  private readonly now: () => number;
  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, b] of this.bundles) if (t - b.usedAt > BUNDLE_TTL_MS) this.bundles.delete(k);
  }

  /** 展开一个文件夹或压缩包。path 由主进程按律师在对话框里选的（或拖进来的）换来，页面拿不到。 */
  open(a: { path: string; tid: string; uid: string; matterId: string; workspaceDir: string }): BundleView {
    this.sweep();
    const mine = [...this.bundles.values()].filter((b) => b.uid === a.uid && b.tid === a.tid).sort((x, y) => x.usedAt - y.usedAt);
    while (mine.length >= BUNDLE_MAX_OPEN) this.bundles.delete(mine.shift()!.id);
    let st;
    try {
      st = lstatSync(a.path);
    } catch {
      throw new DomainError("validation", "读不了所选的文件夹或压缩包（没有权限或已不存在）", 422);
    }
    if (st.isSymbolicLink()) throw new DomainError("validation", "这是快捷方式（链接），不跟随：请选真实的文件夹或压缩包", 422);
    const name = basename(a.path);
    let bundle: Bundle;
    let skipped: BundleSkip[];
    let capped: boolean;
    if (st.isDirectory()) {
      if (within(realOrSelf(a.path), appDataRoot(a.workspaceDir))) throw new DomainError("validation", "不能从 Kimi Work 自己的数据目录导入", 422);
      const w = walkFolder(a.path, a.workspaceDir);
      const names = bundleFilenames(w.candidates.map((c) => c.rel));
      const items: BundleItem[] = [];
      w.candidates.forEach((c, i) => {
        let size = 0;
        try {
          size = statSync(c.abs).size;
        } catch {
          // 读不到大小照样列出，导入时再报原因
        }
        items.push({ index: i, rel_path: c.rel, filename: names[i]!, size, mime: MIME_BY_EXT[extOf(c.rel)]!, abs: c.abs });
      });
      skipped = w.skipped.map((s: FolderSkip) => ({ rel_path: s.rel_path, reason: s.reason }));
      capped = w.capped || !w.complete;
      bundle = { id: `bnd_${randomUUID().replace(/-/g, "")}`, tid: a.tid, uid: a.uid, matterId: a.matterId, kind: "folder", name, items, usedAt: this.now() };
    } else if (st.isFile() && extOf(name) === "zip") {
      if (st.size > BUNDLE_MAX_ZIP_BYTES) throw new DomainError("validation", `压缩包超过 ${BUNDLE_MAX_ZIP_BYTES / 1024 / 1024 / 1024} GB：请先解压，再用“导入文件夹”`, 422);
      const buf = readFileSync(a.path);
      const z = scanZip(buf);
      const names = bundleFilenames(z.items.map((x) => x.rel));
      const items = z.items.map((x, i) => ({ index: i, rel_path: x.rel, filename: names[i]!, size: x.zip.uncompressedSize, mime: MIME_BY_EXT[extOf(x.rel)]!, zip: x.zip }));
      skipped = z.skipped;
      capped = z.capped;
      bundle = { id: `bnd_${randomUUID().replace(/-/g, "")}`, tid: a.tid, uid: a.uid, matterId: a.matterId, kind: "zip", name, items, buf, usedAt: this.now() };
    } else {
      throw new DomainError("validation", "只能成批导入文件夹或 .zip 压缩包（RAR、7z 请先解压）", 422);
    }
    this.bundles.set(bundle.id, bundle);
    return {
      bundle_id: bundle.id,
      kind: bundle.kind,
      name,
      entries: bundle.items.map((x) => ({ index: x.index, rel_path: x.rel_path, filename: x.filename, size: x.size })),
      skipped: skipped.slice(0, 200),
      skipped_total: skipped.length,
      capped,
      cap: FOLDER_MAX_FILES,
    };
  }

  /** 取出一份的内容（只认本人打开的清单）。 */
  take(bundleId: string, index: number, tid: string, uid: string): { matterId: string; filename: string; mime: string; rel_path: string; path?: string; bytes?: Buffer } {
    this.sweep();
    const b = this.bundles.get(bundleId);
    if (!b || b.tid !== tid || b.uid !== uid) throw new DomainError("not_found", "这批文件已过期（30 分钟没有继续）：请重新选择文件夹或压缩包", 404);
    const it = b.items[index];
    if (!it) throw new DomainError("validation", "没有这一份", 422);
    b.usedAt = this.now();
    if (b.kind === "folder") {
      const ls = lstatSync(it.abs!);
      if (ls.isSymbolicLink() || !ls.isFile()) throw new DomainError("validation", "这份文件已被移动或换成了快捷方式，没有导入", 422);
      if (ls.size > BUNDLE_MAX_FILE_BYTES) throw new DomainError("validation", `超过单份 ${BUNDLE_MAX_FILE_BYTES / 1024 / 1024} MB 的上限，没有导入`, 422);
      return { matterId: b.matterId, filename: it.filename, mime: it.mime, rel_path: it.rel_path, path: it.abs! };
    }
    return { matterId: b.matterId, filename: it.filename, mime: it.mime, rel_path: it.rel_path, bytes: extractZipItem(b.buf!, it.zip!) };
  }

  close(bundleId: string, tid: string, uid: string): boolean {
    const b = this.bundles.get(bundleId);
    if (!b || b.tid !== tid || b.uid !== uid) return false;
    this.bundles.delete(bundleId);
    return true;
  }
  size(): number {
    return this.bundles.size;
  }
}

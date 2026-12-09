/**
 * 第 78 批：成批导入材料（文件夹 / .zip 压缩包）——展开清单、逐份导入、跳过与说明。
 * 压缩包用例手工拼字节（不依赖压缩工具），以覆盖 GBK 文件名、UTF-8 标志、路径穿越、压缩包套压缩包、加密条目、压缩炸弹、声明不实。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { BundleStore, bundleFilenames, decodeZipName, extractZipItem, safeZipPath, scanZip } from "../src/services/material-bundle.ts";

interface ZEntry {
  name: string | Buffer;
  data: Buffer;
  utf8Flag?: boolean;
  encrypted?: boolean;
  method?: number;
  /** 改写声明的解压大小（造声明不实）。 */
  declaredSize?: number;
}

/** 拼一个最小 ZIP（deflate 或 stored）。 */
function zip(entries: ZEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, "utf8");
    const method = e.method ?? 8;
    const comp = method === 8 ? deflateRawSync(e.data) : e.data;
    const flags = (e.utf8Flag ? 0x0800 : 0) | (e.encrypted ? 1 : 0);
    const size = e.declaredSize ?? e.data.length;
    const crc = crc32(e.data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(size, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(size, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
/** “证据/合同.txt”的 GBK 字节（Windows 中文系统打的包不带 UTF-8 标志）。 */
const GBK_NAME = Buffer.from([0xd6, 0xa4, 0xbe, 0xdd, 0x2f, 0xba, 0xcf, 0xcd, 0xac, 0x2e, 0x74, 0x78, 0x74]);

let tk: TestKernel;
const dirs: string[] = [];
const tmp = (label: string) => {
  const d = mkdtempSync(join(tmpdir(), `kwl-b78-bundle-${label}-`));
  dirs.push(d);
  return d;
};
const put = (root: string, rel: string, body: string | Buffer) => {
  const p = join(root, ...rel.split("/"));
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, body);
  return p;
};
before(async () => {
  tk = await makeKernel({}, "b78-bundle-firm");
});
after(async () => {
  await tk.kernel.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

test("压缩包文件名：UTF-8 标志、无标志的合法 UTF-8（macOS 打包）、GBK（Windows 中文系统打包）都能认出", () => {
  assert.equal(decodeZipName(GBK_NAME, 0), "证据/合同.txt");
  assert.equal(decodeZipName(Buffer.from("证据/合同.txt"), 0), "证据/合同.txt");
  assert.equal(decodeZipName(Buffer.from("证据/合同.txt"), 0x0800), "证据/合同.txt");
  assert.equal(decodeZipName(Buffer.from("a/b.txt"), 0), "a/b.txt");
});

test("路径归一：..、绝对路径、盘符、控制字符判为可疑；反斜杠当分隔符", () => {
  assert.equal(safeZipPath("证据\\合同.txt"), "证据/合同.txt");
  for (const bad of ["../x.txt", "a/../../x.txt", "/etc/passwd", "C:/x.txt", "a//b.txt", "a/./b.txt", "a\u0001.txt"]) assert.equal(safeZipPath(bad), null, bad);
});

test("同一批重名：补所在文件夹名，仍重名再补序号；不分大小写", () => {
  assert.deepEqual(bundleFilenames(["合同/附件1.pdf", "证据/附件1.pdf", "起诉状.docx"]), ["附件1（合同）.pdf", "附件1（证据）.pdf", "起诉状.docx"]);
  assert.deepEqual(bundleFilenames(["a/x/附件.pdf", "b/x/附件.pdf"]), ["附件（x）.pdf", "附件（x）（2）.pdf"]);
  assert.deepEqual(bundleFilenames(["A.txt", "sub/a.txt"]), ["A（根目录）.txt", "a（sub）.txt"]);
});

test("压缩包清单：可导入的列出、能解；可疑路径、套娃、加密、旧格式、不支持、压缩炸弹、苹果元数据分别跳过或不看", () => {
  const big = Buffer.alloc(3 * 1024 * 1024, 0x41); // 3 MB 同一字节：压缩比远超 200
  const buf = zip([
    { name: GBK_NAME, data: Buffer.from("买卖合同第七条") },
    { name: "起诉状.txt", data: Buffer.from("民事起诉状"), utf8Flag: true },
    { name: "证据/", data: Buffer.alloc(0), method: 0 },
    { name: "../逃逸.txt", data: Buffer.from("x") },
    { name: "附件/更多材料.zip", data: Buffer.from("PK") },
    { name: "密码/保密.txt", data: Buffer.from("x"), encrypted: true },
    { name: "旧格式/判决书.doc", data: Buffer.from("x") },
    { name: "其他/程序.exe", data: Buffer.from("x") },
    { name: "炸弹/大文件.txt", data: big },
    { name: "__MACOSX/证据/._合同.txt", data: Buffer.from("x") },
    { name: "证据/~$合同.docx", data: Buffer.from("x") },
  ]);
  const r = scanZip(buf);
  assert.deepEqual(r.items.map((x) => x.rel), ["证据/合同.txt", "起诉状.txt"]);
  assert.equal(extractZipItem(buf, r.items[0]!.zip).toString("utf8"), "买卖合同第七条");
  const why = Object.fromEntries(r.skipped.map((s) => [s.rel_path, s.reason]));
  assert.match(why["../逃逸.txt"]!, /路径可疑/);
  assert.match(why["附件/更多材料.zip"]!, /压缩包里的压缩包/);
  assert.match(why["密码/保密.txt"]!, /密码/);
  assert.match(why["旧格式/判决书.doc"]!, /docx|另存/);
  assert.match(why["其他/程序.exe"]!, /读不了/);
  assert.match(why["炸弹/大文件.txt"]!, /压缩炸弹/);
  assert.equal(r.skipped.length, 6, "苹果元数据与 Office 锁文件不报告");
  assert.equal(r.capped, false);
});

test("声明不实的条目（声明 10 字节、实际更大）解压时封顶并拒收；不是 ZIP 的说清楚", () => {
  const buf = zip([{ name: "a.txt", data: Buffer.from("这是一段比声明更长的文字内容"), declaredSize: 10 }]);
  const r = scanZip(buf);
  assert.throws(() => extractZipItem(buf, r.items[0]!.zip), /解不开|校验不通过/);
  assert.throws(() => scanZip(Buffer.from("Rar!\u001a\u0007\u0000 not a zip")), /不是有效的 ZIP/);
});

test("文件夹清单：递归子文件夹、链接不跟随、隐藏文件不看；清单过期与别人的清单拿不到", () => {
  const root = tmp("dir");
  put(root, "起诉状.txt", "民事起诉状");
  put(root, "证据/合同.txt", "买卖合同");
  put(root, "证据/补充/附件.txt", "附件一");
  put(root, "复印件/附件.txt", "附件二");
  put(root, ".DS_Store", "x");
  symlinkSync(join(root, "起诉状.txt"), join(root, "链接.txt"));
  let now = 1_000_000;
  const store = new BundleStore(() => now);
  const v = store.open({ path: root, tid: "t", uid: "u", matterId: "m", workspaceDir: join(tmp("ws"), "firm") });
  assert.equal(v.kind, "folder");
  assert.deepEqual(v.entries.map((e) => e.rel_path).sort(), ["复印件/附件.txt", "起诉状.txt", "证据/合同.txt", "证据/补充/附件.txt"].sort());
  assert.deepEqual(v.entries.map((e) => e.filename).sort(), ["合同.txt", "起诉状.txt", "附件（复印件）.txt", "附件（补充）.txt"].sort());
  assert.ok(v.skipped.some((s) => s.rel_path === "链接.txt"));
  const i = v.entries.find((e) => e.rel_path === "证据/合同.txt")!.index;
  assert.ok(store.take(v.bundle_id, i, "t", "u").path?.endsWith("合同.txt"));
  assert.throws(() => store.take(v.bundle_id, i, "t", "other"), /过期/);
  now += 31 * 60_000;
  assert.throws(() => store.take(v.bundle_id, i, "t", "u"), /过期/);
  assert.throws(() => store.open({ path: put(root, "x.txt", "x"), tid: "t", uid: "u", matterId: "m", workspaceDir: join(tmp("ws2"), "firm") }), /只能成批导入文件夹或 \.zip/);
});

test("内核接口：压缩包与文件夹逐份导入，进本事项；同内容不重复保存；GBK 名照常；回报相对位置", async () => {
  const { matter } = await tk.inv("matters.create", { title: "成批导入事项", stance: "原告", consent_status: "not_required" });
  const mid = matter.matter_id;
  const dir = tmp("zip");
  const zp = put(dir, "案卷.zip", zip([
    { name: GBK_NAME, data: Buffer.from("买卖合同\n第七条 违约金：按日万分之五。") },
    { name: "起诉状.txt", data: Buffer.from("民事起诉状\n诉讼请求：支付货款。"), utf8Flag: true },
    { name: "证据/合同副本.txt", data: Buffer.from("买卖合同\n第七条 违约金：按日万分之五。"), utf8Flag: true },
  ]));
  const v = await tk.inv("materials.bundle_open", { matter_id: mid, path: zp });
  assert.equal(v.kind, "zip");
  assert.equal(v.entries.length, 3);
  const results = [];
  for (const e of v.entries) results.push(await tk.inv("materials.bundle_import", { bundle_id: v.bundle_id, index: e.index }));
  assert.deepEqual(results.map((r: any) => r.rel_path), ["证据/合同.txt", "起诉状.txt", "证据/合同副本.txt"]);
  assert.equal(results[2].duplicate, true, "与合同.txt 同内容：不重复保存");
  assert.deepEqual((await tk.inv("materials.bundle_close", { bundle_id: v.bundle_id })).ok, true);
  await assert.rejects(tk.inv("materials.bundle_import", { bundle_id: v.bundle_id, index: 0 }), /过期/);

  const root = tmp("case");
  put(root, "答辩状.txt", "民事答辩状");
  put(root, "证据/付款记录.csv", "日期,金额\n2024-03-01,10000\n");
  const f = await tk.inv("materials.bundle_open", { matter_id: mid, path: root });
  for (const e of f.entries) await tk.inv("materials.bundle_import", { bundle_id: f.bundle_id, index: e.index });
  const docs = (await tk.inv("matters.get", { matter_id: mid })).documents as any[];
  assert.deepEqual(docs.map((d) => d.filename).sort(), ["付款记录.csv", "合同.txt", "答辩状.txt", "起诉状.txt"].sort());
  assert.ok(docs.every((d) => !d.rel_path), "成批导入不是案卷文件夹：不记文件夹位置、不参与同步");
});

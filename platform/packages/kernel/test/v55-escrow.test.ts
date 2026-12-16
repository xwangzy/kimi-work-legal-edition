/**
 * V55 G0⑤ 恢复份额：逐份写到各自的介质 → 读回任意 3 份核对 → 保管人签收 → 才删本机与备份里的，出四行回执；
 * 恢复开通电脑之后不再自动换一把新的托管钥；恢复时份额不落盘、每次使用留痕并通知；写坏、不足 3 份、中途取消都不丢东西。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-escrow-secret-0123456789abcdef";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKernel, type Kernel } from "../src/index.ts";
import { generateRecoveryEscrow, splitRecoveryPrivateKey } from "@zr-legal/keys";
import { writeRecoveryShares } from "../src/devices.ts";
import { EscrowService, parseShareText } from "../src/services/escrow.ts";
import { toolAddress } from "../src/services/escrow-tool-host.ts";
import { restoreFromBackup } from "../src/services/backup.ts";
import { TeamCloud, call } from "./team-cloud.ts";

const FIRM = "escrow-firm";
const HOLDERS = ["甲合伙人", "乙合伙人", "丙合伙人", "甲合伙人", "银行保管箱"];
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
});
const scan = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? scan(join(d, e.name)) : e.isFile() ? [join(d, e.name)] : [])) : []);
const media = () => Array.from({ length: 5 }, (_, i) => mkdtempSync(join(tmpdir(), `kwl-usb${i + 1}-`)));

async function boot(o: { dir?: string; dbKey?: string } = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "kwl-escrow-t-"));
  const dbKey = o.dbKey ?? randomBytes(32).toString("base64");
  const k = await createKernel({ dataDir: dir, dbKey, firmSlug: FIRM, userSlug: "lawyer", env: { ...process.env, ZR_MODEL_PROVIDER: "mock", ZR_KERNEL_TCP: "off", ZR_BACKUP_TIMER: "off", ZR_ESCROW_GATE: "on" } });
  open.push(k);
  const keys = join(dir, FIRM, "keys");
  return { k, dir, dbKey, keys, local: () => (existsSync(join(keys, "recovery-shares")) ? readdirSync(join(keys, "recovery-shares")).length : 0) };
}
const shut = async (k: Kernel) => (await k.close(), void open.splice(open.indexOf(k), 1));
const reason = (r: string) => (e: any) => (assert.equal(e.detail?.reason, r, `${e.code} ${e.message}`), true);
const shareFile = (d: string) => join(d, readdirSync(d).find((f) => f.startsWith("恢复份额-"))!);
async function exportAll(k: Kernel, usb: string[]) {
  await call(k, "escrow.begin", { holders: HOLDERS });
  for (let i = 0; i < 5; i++) await call(k, "escrow.export_share", { share_no: i + 1, holder: HOLDERS[i], dir: usb[i] });
}
async function verifyAck(k: Kernel, usb: string[]) {
  for (const i of [4, 1, 2]) await call(k, "escrow.verify_share", { path: usb[i] });
  for (let i = 0; i < 5; i++) await call(k, "escrow.acknowledge", { share_no: i + 1, holder: HOLDERS[i] });
}
async function settle(k: Kernel, usb: string[]) {
  await exportAll(k, usb);
  await verifyAck(k, usb);
  return call(k, "escrow.finish", { os_backup: "none" });
}
async function newMatter(k: Kernel, title: string) {
  const { matter } = await call(k, "matters.create", { title, stance: "原告", consent_status: "not_required" });
  return matter.matter_id as string;
}

test("分发的次序不能跳：没写齐、没读回核对、没签收，都不许删本机份额；删除后出四行回执，备份位置不可用写“待清”", { timeout: 120_000 }, async () => {
  const { k, dir, dbKey, keys, local } = await boot();
  const usb = media();
  const disk = mkdtempSync(join(tmpdir(), "kwl-escrow-disk-"));
  await call(k, "backup.configure", { dir: disk });
  for (let i = 0; i < 2; i++) await call(k, "backup.run");
  const devDir = () => join(disk, "KimiWorkLegal-backup", readdirSync(join(disk, "KimiWorkLegal-backup"))[0]!);
  const manifests = () => readdirSync(devDir()).filter((n) => n.startsWith("manifest-"));
  assert.equal(manifests().length, 2);
  // 份额还在本机的时候做的备份也不带份额（恢复出来看）
  const restoreOut = async () => {
    const root = mkdtempSync(join(tmpdir(), "kwl-escrow-rs-"));
    const did = k.db.get<{ device_id: string }>(`SELECT device_id FROM devices WHERE tenant_id = ?`, [k.identity.tenantId])!.device_id;
    await restoreFromBackup({ backupDir: disk, dbKey, tenantId: k.identity.tenantId, deviceId: did, dataRoot: root, firmSlug: FIRM, verifySig: () => true });
    const back = join(root, FIRM, "keys");
    return [existsSync(join(back, "firm-root.json")), existsSync(join(back, "recovery-shares"))];
  };
  assert.equal(local(), 5);
  assert.deepEqual(await restoreOut(), [true, false]);

  assert.equal((await call(k, "escrow.status")).needs, "distribute");
  await assert.rejects(call(k, "escrow.begin", { holders: HOLDERS.slice(0, 4) }), /5 份/);
  await assert.rejects(call(k, "escrow.begin", { holders: ["甲", "甲", "甲", "乙", "丙"] }), reason("holder_reaches_threshold"));
  await assert.rejects(call(k, "escrow.finish", { os_backup: "none" }), reason("not_started"));
  await call(k, "escrow.begin", { holders: HOLDERS });
  // 只能写到外接介质：本机数据目录、备份位置里都不行；一张介质只放一份
  await assert.rejects(call(k, "escrow.export_share", { share_no: 1, holder: HOLDERS[0], dir }), reason("medium_local"));
  await assert.rejects(call(k, "escrow.export_share", { share_no: 1, holder: HOLDERS[0], dir: disk }), reason("medium_local"));
  await assert.rejects(call(k, "escrow.export_share", { share_no: 1, holder: HOLDERS[0], dir: join(usb[0]!, "没有") }), reason("medium_missing"));
  await call(k, "escrow.export_share", { share_no: 1, holder: HOLDERS[0], dir: usb[0] });
  await assert.rejects(call(k, "escrow.export_share", { share_no: 2, holder: HOLDERS[1], dir: usb[0] }), reason("medium_has_share"));
  await assert.rejects(call(k, "escrow.finish", { os_backup: "none" }), reason("not_all_exported"));
  for (let i = 1; i < 5; i++) await call(k, "escrow.export_share", { share_no: i + 1, holder: HOLDERS[i], dir: usb[i] });
  assert.equal(readdirSync(usb[0]!).length, 1);
  await assert.rejects(call(k, "escrow.finish", { os_backup: "none" }), reason("not_verified"));
  await verifyAck(k, usb);
  await call(k, "escrow.export_share", { share_no: 3, holder: HOLDERS[2], dir: usb[2] }); // 换了一份：核对与签收都要重来
  await assert.rejects(call(k, "escrow.finish", { os_backup: "none" }), reason("not_verified"));
  for (const i of [0, 2, 3]) await call(k, "escrow.verify_share", { path: shareFile(usb[i]!) });
  await assert.rejects(call(k, "escrow.finish", { os_backup: "none" }), reason("not_acknowledged"));
  await assert.rejects(call(k, "escrow.acknowledge", { share_no: 3, holder: "别人" }), reason("holder_mismatch"));
  await call(k, "escrow.acknowledge", { share_no: 3, holder: HOLDERS[2] });
  await assert.rejects(call(k, "escrow.finish", {}), reason("os_backup_required"));
  assert.equal(local(), 5, "到这里本机份额一份没少");

  // 备份位置此刻用不了
  renameSync(disk, `${disk}-off`);
  const r = await call(k, "escrow.finish", { os_backup: "found", os_backup_where: "时间机器" });
  assert.equal(local(), 0);
  assert.deepEqual(r.receipt.lines.map((l: any) => [l.key, l.status]), [["local", "已删除"], ["backup", "待清"], ["old_packages", "未发现"], ["os_backup", "已发现"]]);
  assert.match(r.receipt.lines[3].note, /时间机器/);
  assert.equal(r.receipt.holders.length, 5);
  renameSync(`${disk}-off`, disk);
  await call(k, "backup.run");
  assert.equal(manifests().length, 1, "旧的几代清掉，只留没有份额的一代");
  assert.equal((await call(k, "escrow.status")).receipt.lines[1].status, "已删除");

  assert.deepEqual(await restoreOut(), [true, false]);
  assert.ok(existsSync(join(keys, "firm-root.json")));
  await shut(k);
});

test("写坏的份额、不足 3 份、中途取消：都不删本机份额，换介质重写后可以接着做", { timeout: 120_000 }, async () => {
  const { k, local } = await boot();
  const usb = media();
  await exportAll(k, usb);
  // 一个字符写坏：指出第几行
  const f = shareFile(usb[1]!);
  const good = readFileSync(f, "utf8");
  const rows = good.split("\r\n");
  const at = rows.indexOf("KWS1") + 2;
  rows[at] = (rows[at]![0] === "A" ? "B" : "A") + rows[at]!.slice(1);
  writeFileSync(f, rows.join("\r\n"));
  await assert.rejects(call(k, "escrow.verify_share", { path: usb[1] }), (e: any) => (assert.equal(e.detail.reason, "share_invalid"), assert.equal(e.detail.line, 2), true));
  // 拿错：介质上是另一家（另一次分发）的份额——单份看格式是对的，不能混着用
  const other = await boot();
  const usb2 = media();
  await exportAll(other.k, usb2);
  await call(k, "escrow.verify_share", { path: usb[0] });
  await assert.rejects(call(k, "escrow.verify_share", { path: usb2[1] }), reason("share_set_mismatch"));
  // 三份都是别家的：重组得出来，但不是本所的托管钥
  await call(k, "escrow.cancel");
  await call(k, "escrow.verify_share", { path: usb2[0] });
  await call(k, "escrow.verify_share", { path: usb2[1] });
  await assert.rejects(call(k, "escrow.verify_share", { path: usb2[2] }), reason("verify_failed"));
  await shut(other.k);
  // 只读回两份就停下：不算核对过
  await call(k, "escrow.verify_share", { path: usb[0] });
  assert.equal((await call(k, "escrow.verify_share", { path: usb[2] })).need, 1);
  assert.equal((await call(k, "escrow.verify_share", { path: usb[2] })).need, 1, "同一份读两次不算两份");
  const c = await call(k, "escrow.cancel");
  assert.equal(c.local_shares, 5);
  assert.match(c.text, /本机的份额还在/);
  assert.deepEqual((await call(k, "escrow.status")).held, []);
  await assert.rejects(call(k, "escrow.finish", { os_backup: "none" }), reason("not_verified"));
  assert.equal(local(), 5);
  // 换一张介质重写写坏的那份，接着做完
  const spare = mkdtempSync(join(tmpdir(), "kwl-usb-spare-"));
  await call(k, "escrow.export_share", { share_no: 2, holder: HOLDERS[1], dir: spare });
  await verifyAck(k, [usb[0]!, spare, ...usb.slice(2)]);
  await call(k, "escrow.finish", { os_backup: "none" });
  assert.equal(local(), 0);
  // 回执与状态里没有份额内容；写完的介质里才有
  const secret = readFileSync(shareFile(usb[0]!), "utf8").split("KWS1")[1]!.trim().split(/\r?\n/)[0]!;
  assert.ok(!JSON.stringify(await call(k, "escrow.status")).includes(secret.slice(0, 20)));
  await shut(k);
});

test("恢复一个事项：介质直读与逐行录入都不落盘；不足 3 份打不开；用一次记一次并进通知发件箱", { timeout: 120_000 }, async () => {
  const { k, dir, keys } = await boot();
  const usb = media();
  const mid = await newMatter(k, "恢复演练");
  const doc = await call(k, "materials.import", { matter_id: mid, filename: "甲.txt", data_base64: Buffer.from("恢复演练内容").toString("base64"), mime: "text/plain" });
  const uri = k.db.get<{ storage_uri: string }>(`SELECT storage_uri FROM document_versions WHERE document_version_id = ?`, [doc.document_version_id])!.storage_uri;
  const legacyPath = join(keys, "recovery-shares", "share-1.json");
  await assert.rejects(call(k, "recovery.restore_matter", { matter_id: mid, share_files: [legacyPath] }), reason("share_files_refused"));
  await settle(k, usb);
  // 本机的密钥包裹没了（换过电脑）
  k.db.run(`DELETE FROM matter_keys WHERE matter_id = ? AND wrapped_for <> 'recovery'`, [mid]);
  assert.throws(() => k.blobs.read(uri));

  await call(k, "escrow.collect", { path: usb[0] });
  await call(k, "escrow.collect", { path: usb[3] });
  await assert.rejects(call(k, "escrow.restore", { matter_id: mid }), reason("shares_insufficient"));
  assert.equal(k.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM escrow_uses`)!.n, 0);
  // 拷到本机数据目录里的不收；录入抄错的指出行
  const copied = join(dir, "恢复份额-5-20260101.txt");
  const text5 = readFileSync(shareFile(usb[4]!), "utf8");
  writeFileSync(copied, text5);
  await assert.rejects(call(k, "escrow.collect", { path: copied }), reason("medium_local"));
  rmSync(copied);
  const typed = text5.slice(text5.indexOf("KWS1")).trim().toLowerCase().split(/\r?\n/);
  await assert.rejects(call(k, "escrow.collect", { text: typed.slice(0, 3).join("\n") }), reason("share_invalid"));
  assert.deepEqual(await call(k, "escrow.collect", { text: typed.join("\n") }), { x: 5, have: [1, 4, 5], ready: true });
  const r = await call(k, "escrow.restore", { matter_id: mid, reason: "device_lost" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.holders, [HOLDERS[0], HOLDERS[3], HOLDERS[4]]);
  assert.equal(k.blobs.read(uri).toString("utf8"), "恢复演练内容");
  assert.ok(k.db.get(`SELECT 1 AS x FROM audit_events WHERE action = 'recovery.escrow_used' AND object_id = ?`, [mid]));
  const use = k.db.get<any>(`SELECT * FROM escrow_uses WHERE matter_id = ?`, [mid])!;
  assert.deepEqual(JSON.parse(use.holders_json).shares, [1, 4, 5]);
  assert.equal(use.reason, "device_lost");
  // 用完即清：再恢复一次得重新读份额
  await assert.rejects(call(k, "escrow.restore", { matter_id: mid }), reason("shares_insufficient"));
  await shut(k);
  // 整个数据目录里找不到任何一份份额的文本或原始字节
  const needles = usb.map((u) => parseShareText(readFileSync(shareFile(u), "utf8"))).flatMap((b) => [Buffer.from(b), Buffer.from(Buffer.from(b.subarray(7, 39)).toString("base64url"))]);
  const texts = usb.map((u) => readFileSync(shareFile(u), "utf8").split("KWS1\r\n")[1]!.slice(0, 24));
  for (const f of scan(dir)) {
    const b = readFileSync(f);
    for (const n of needles) assert.ok(!b.includes(n), `份额落在了 ${f}`);
    for (const t of texts) assert.ok(!b.includes(t), `份额文本落在了 ${f}`);
  }
});

test("恢复开通电脑（根在、账本里没有律所身份）：不再自动生成新的托管钥；3 份份额或核对过指纹的公钥接回，否则重新分发", { timeout: 120_000 }, async () => {
  const a = await boot();
  const usb = media();
  await settle(a.k, usb);
  const pem = (await call(a.k, "escrow.status")).public_key_pem as string;
  const print = (await call(a.k, "escrow.status")).fingerprint as string;
  await shut(a.k);
  const rebuild = async () => {
    const dir = mkdtempSync(join(tmpdir(), "kwl-escrow-re-"));
    mkdirSync(join(dir, FIRM, "keys"), { recursive: true });
    writeFileSync(join(dir, FIRM, "keys", "firm-root.json"), readFileSync(join(a.keys, "firm-root.json")));
    return boot({ dir, dbKey: a.dbKey });
  };
  const b = await rebuild();
  assert.equal(b.local(), 0, "没有自动写出新份额");
  const st = await call(b.k, "escrow.status");
  assert.equal(st.needs, "adopt");
  assert.equal(st.key_ready, false);
  await assert.rejects(newMatter(b.k, "接回之前"), (e: any) => e.code === "escrow_not_ready");
  assert.equal(b.k.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM matters`)!.n, 0, "建事项整笔回滚");
  // 重启一次也不生成
  await shut(b.k);
  const b2 = await boot({ dir: b.dir, dbKey: a.dbKey });
  assert.equal((await call(b2.k, "escrow.status")).needs, "adopt");
  await call(b2.k, "escrow.adopt", { path: usb[0] });
  await call(b2.k, "escrow.adopt", { path: usb[1] });
  const ad = await call(b2.k, "escrow.adopt", { path: usb[2] });
  assert.equal(ad.fingerprint, print);
  const mid = await newMatter(b2.k, "接回之后");
  // 接回之后建的事项，保管人手里原来的份额打得开
  for (const i of [2, 3, 4]) await call(b2.k, "escrow.collect", { path: usb[i] });
  assert.equal((await call(b2.k, "escrow.restore", { matter_id: mid })).ok, true);
  await shut(b2.k);

  const c = await rebuild();
  await assert.rejects(call(c.k, "escrow.adopt", { public_key_pem: pem, fingerprint: "0000 0000 0000 0000" }), reason("fingerprint_mismatch"));
  await assert.rejects(call(c.k, "escrow.adopt", { public_key_pem: "不是公钥", fingerprint: print }), reason("public_key_invalid"));
  await call(c.k, "escrow.adopt", { public_key_pem: pem, fingerprint: print.toLowerCase() });
  assert.equal((await call(c.k, "escrow.status")).needs, null);
  const m1 = await newMatter(c.k, "重新分发之前");
  // 原份额找不齐：须明确选重新分发；老事项改用新托管钥，旧份额不再打得开
  await assert.rejects(call(c.k, "escrow.begin", { holders: HOLDERS }), reason("no_local_shares"));
  const r = await call(c.k, "escrow.begin", { holders: HOLDERS, redistribute: true });
  assert.equal(r.rewrapped.done, 1);
  assert.equal(c.local(), 5);
  for (const i of [0, 1, 2]) await call(c.k, "escrow.collect", { path: usb[i] });
  await assert.rejects(call(c.k, "escrow.restore", { matter_id: m1 }));
  const usb2 = media();
  for (let i = 0; i < 5; i++) await call(c.k, "escrow.export_share", { share_no: i + 1, holder: HOLDERS[i], dir: usb2[i] });
  await verifyAck(c.k, usb2);
  await call(c.k, "escrow.finish", { os_backup: "none" });
  for (const i of [0, 1, 2]) await call(c.k, "escrow.collect", { path: usb2[i] });
  assert.equal((await call(c.k, "escrow.restore", { matter_id: m1 })).ok, true);
  await shut(c.k);
});

test("正式产品：与本机数据在同一个磁盘上的文件夹不收；制品构建写死为严格形态", async () => {
  const { k, keys } = await boot();
  const svc = new EscrowService({
    db: k.db, tenantId: k.identity.tenantId, keysDir: keys, firmName: "演示所", firm: { recoveryPublicKeyPem: (await call(k, "escrow.status")).public_key_pem },
    insideDataRoot: () => false, backup: { dir: () => null, pending: () => false, lastOkAt: () => null, markPrune: () => undefined, run: async () => undefined },
    packagesCreated: () => ["2026-11-20T00:00:00.000Z"], rewrap: () => ({ done: 0, skipped: 0 }), audit: () => undefined, notifyUse: () => undefined, requireHolder: () => undefined, externalOnly: true,
  });
  svc.begin({ holders: HOLDERS });
  assert.throws(() => svc.exportShare({ share_no: 1, holder: HOLDERS[0], dir: mkdtempSync(join(tmpdir(), "kwl-same-")) }), reason("medium_same_disk"));
  await shut(k);
  const build = readFileSync(fileURLToPath(new URL("../../../scripts/build-kernel.mjs", import.meta.url)), "utf8");
  assert.match(build, /define: \{ __KWL_BUNDLED__: "true" \}/);
});

test("团队：开通电脑上份额没分发完，不能建团队事项，个人事项不受影响；分发完就能建；同事的电脑看得到托管公钥、看不到份额在谁手里", { timeout: 240_000 }, async () => {
  process.env.ZR_ESCROW_GATE = "on";
  const t = await TeamCloud.start("esc");
  try {
    const a = t.admin.k;
    const team = () => call(a, "matters.create", { title: "团队事项", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: { basis: "engagement_team" } });
    await assert.rejects(team(), (e: any) => (assert.equal(e.code, "escrow_not_ready", e.message), assert.match(e.message, /还没有分发/), true));
    await newMatter(a, "个人事项");
    const b = await t.join("zhang", "张律师");
    const seen = await call(b.k, "escrow.status");
    assert.equal(seen.holds_root, false);
    assert.equal(seen.fingerprint, (await call(a, "escrow.status")).fingerprint);
    assert.equal(seen.distribution, undefined);
    await assert.rejects(call(b.k, "escrow.begin", { holders: HOLDERS }), reason("not_root_device"));
    const usb = media();
    await settle(a, usb);
    const { matter } = await team();
    // 用一次托管：进发往中软的通知发件箱（只有编号、时刻与份额序号）
    for (const i of [0, 1, 2]) await call(a, "escrow.collect", { path: usb[i] });
    const r = await call(a, "escrow.restore", { matter_id: matter.matter_id });
    const row = a.db.get<{ path: string; body_json: string }>(`SELECT path, body_json FROM cp_outbox WHERE kind = 'escrow_use' AND dedupe_key = ?`, [r.use_id])!;
    assert.equal(row.path, "/v1/escrow-uses");
    assert.deepEqual(Object.keys(JSON.parse(row.body_json)).sort(), ["at", "matter_id", "reason", "shares", "use_id"]);
    await call(a, "control_plane.sync");
    assert.ok(a.db.get(`SELECT 1 AS x FROM cp_outbox WHERE kind = 'escrow_use' AND dedupe_key = ? AND sent_at IS NOT NULL`, [r.use_id]), "送到了中软");
    assert.deepEqual(t.tenant.governance.escrow_uses.map((x: any) => [x.use_id, x.matter_id, x.shares]), [[r.use_id, matter.matter_id, ["1", "2", "3"]]]);
    assert.ok((await call(a, "governance.notices")).notices.some((x: any) => x.kind === "escrow_used" && x.level === "critical"), "还没有风控：通知到管理员与合伙人");
  } finally {
    delete process.env.ZR_ESCROW_GATE;
    await t.close();
  }
});

test("工具通道：一个连接码只给一个连接；错三次整个通道关掉；只开放恢复份额这几件事", async () => {
  const { k } = await boot();
  const dial = (code: string, ...msgs: object[]) =>
    new Promise<any[]>((ok) => {
      const s = connect(toolAddress(code).path);
      const got: any[] = [];
      let buf = "";
      s.on("error", () => ok(["refused"]));
      s.on("close", () => ok(got));
      s.on("data", (d) => {
        buf += d;
        for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) got.push(JSON.parse(buf.slice(0, i)));
        if (got.length === msgs.length) s.end();
      });
      s.write(msgs.map((m) => `${JSON.stringify(m)}\n`).join(""));
    });
  const opened = async () => (await call(k, "escrow.tool_open")).code.replace(/-/g, "") as string;
  let code = await opened();
  const held = connect(toolAddress(code).path);
  await new Promise<void>((r) => (held.once("data", () => r()), held.write(`${JSON.stringify({ id: 1, code })}\n`)));
  assert.match((await dial(code, { id: 1, code }))[0].error.message, /已经有一个工具连着/);
  held.destroy();
  code = await opened();
  const r = await dial(code, { id: 1, code }, { id: 2, method: "matters.list" }, { id: 3, method: "escrow.tool_open" }, { id: 4, method: "escrow.status" });
  assert.deepEqual([!!r[1].error, !!r[2].error, r[3].result.total], [true, true, 5]);
  code = await opened();
  for (let i = 0; i < 3; i++) assert.ok((await dial(code, { id: 1, code: "000000000000" }))[0].error);
  assert.deepEqual(await dial(code, { id: 1, code }), ["refused"]);
  await assert.rejects(new Promise((_, no) => connect(toolAddress(code).path).on("error", no)));
  await shut(k);
});

test("命令行工具走完整个分发：参数里不收任何东西；连接码错连不上；份额不出现在输出里；中途退出不丢本机份额", { timeout: 120_000 }, async () => {
  const tool = fileURLToPath(new URL("../../../scripts/escrow-tool.mjs", import.meta.url));
  const run = (args: string[], input: string[]) =>
    new Promise<{ code: number | null; out: string }>((ok) => {
      const p = spawn(process.execPath, [tool, ...args], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      p.stdout.on("data", (c) => (out += c));
      p.stderr.on("data", (c) => (out += c));
      p.on("close", (code) => ok({ code, out }));
      p.stdin.on("error", () => undefined);
      p.stdin.end(input.map((l) => `${l}\n`).join(""));
    });
  assert.equal((await run(["ABCDEFGHJKMN"], [])).code, 2);
  const { k, local } = await boot();
  const usb = media();
  // 中途退出：写了两份就停
  let c = await call(k, "escrow.tool_open");
  let r = await run([], ["ZZZZ-ZZZZ-ZZZZ", c.code, "1", ...HOLDERS, usb[0]!, usb[1]!, "退出", "0"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /连不上/);
  assert.match(r.out, /本机的份额还在/);
  assert.equal(local(), 5);
  // 连接码用过即废
  assert.match((await run([], [c.code, c.code, c.code])).out, /连不上/);
  // 接着做完
  c = await call(k, "escrow.tool_open");
  const receipt = join(mkdtempSync(join(tmpdir(), "kwl-receipt-")), "回执.txt");
  r = await run([], [c.code.toLowerCase(), "1", "是", HOLDERS[2]!, HOLDERS[3]!, HOLDERS[4]!, usb[2]!, usb[3]!, usb[4]!, usb[4]!, usb[0]!, usb[2]!, ...HOLDERS, "否", "是", receipt, "0"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(local(), 0, r.out);
  const text = readFileSync(receipt, "utf8");
  for (const w of ["本机目录", "备份位置", "整机恢复包", "操作系统级备份与同步盘", "只覆盖"]) assert.ok(text.includes(w), w);
  for (const u of usb) {
    const first = readFileSync(shareFile(u), "utf8").split("KWS1\r\n")[1]!.slice(0, 24);
    assert.ok(!r.out.includes(first) && !text.includes(first));
  }
  // 用工具恢复一个事项：一份直读、两份逐行录入
  const mid = await newMatter(k, "工具恢复");
  const rows = (i: number) => readFileSync(shareFile(usb[i]!), "utf8").split("KWS1\r\n")[1]!.trim().split("\r\n");
  c = await call(k, "escrow.tool_open");
  r = await run([], [c.code, "3", mid, usb[0]!, "录入", ...rows(1), "录入", ...rows(3), "是", "0"]);
  assert.match(r.out, /已恢复（使用编号 esu_/, r.out);
  for (const l of rows(1)) assert.ok(!r.out.includes(l), "录入不回显");
  await shut(k);
});

test("重新分发写完份额、换公钥之前断电：下次能接着重新分发，不会卡死；旧份额用了记旧的保管人", { timeout: 120_000 }, async () => {
  const { k, dir, dbKey, keys, local } = await boot();
  const usb = media();
  const mid = await newMatter(k, "换钥之前的事项");
  await settle(k, usb);
  assert.equal(local(), 0);
  // 中断点：盘上是一把没人用的新钥的份额，库里还是原来的公钥
  const pair = generateRecoveryEscrow();
  const half = splitRecoveryPrivateKey(pair.privateKeyPem, 5, 3);
  writeRecoveryShares(keys, half.shares, half.privateKeyHash);
  assert.equal((await call(k, "escrow.status")).needs, "redistribute", "不能还显示“去分发”");
  await assert.rejects(call(k, "escrow.begin", { holders: HOLDERS }));
  const NEW = ["戊合伙人", "己合伙人", "庚合伙人", "辛合伙人", "壬合伙人"];
  // 换钥时另一台电脑负责的事项没有重包：留一份旧包裹，模拟它
  const oldWrap = k.db.get<any>(`SELECT * FROM matter_keys WHERE matter_id = ? AND wrapped_for = 'recovery'`, [mid]);
  assert.equal((await call(k, "escrow.begin", { holders: NEW, redistribute: true })).ok, true);
  const usb2 = media();
  for (let i = 0; i < 5; i++) await call(k, "escrow.export_share", { share_no: i + 1, holder: NEW[i], dir: usb2[i] });
  for (const i of [0, 1, 2]) await call(k, "escrow.verify_share", { path: usb2[i] });
  for (let i = 0; i < 5; i++) await call(k, "escrow.acknowledge", { share_no: i + 1, holder: NEW[i] });
  await call(k, "escrow.finish", { os_backup: "none" });
  k.db.run(`UPDATE matter_keys SET wrapped_key = ? WHERE matter_id = ? AND wrapped_for = 'recovery'`, [oldWrap.wrapped_key, mid]);
  for (const i of [1, 2, 4]) await call(k, "escrow.collect", { path: usb[i] });
  const r = await call(k, "escrow.restore", { matter_id: mid, reason: "other" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.holders, [1, 2, 4].map((i) => `${HOLDERS[i]}（以前那次分发）`));
  // 份额写到一半断电（只有两份）：同样能重来
  await shut(k);
  const again = await boot({ dir, dbKey });
  const p2 = splitRecoveryPrivateKey(generateRecoveryEscrow().privateKeyPem, 5, 3);
  writeRecoveryShares(keys, p2.shares.slice(0, 2), p2.privateKeyHash);
  assert.equal((await call(again.k, "escrow.status")).needs, "redistribute");
  assert.equal((await call(again.k, "escrow.begin", { holders: NEW, redistribute: true })).ok, true);
  assert.equal(again.local(), 5);
  // 份额齐全、对得上的：不因为选了“重新分发”就换钥
  const fp = (await call(again.k, "escrow.status")).fingerprint;
  await call(again.k, "escrow.begin", { holders: NEW, redistribute: true });
  assert.equal((await call(again.k, "escrow.status")).fingerprint, fp);
});

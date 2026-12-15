/**
 * 第 74 批（V48，D-320，A7 K-3 / C-2）：负责人删除团队共享事项时删掉中软上的加密副本（真实控制面 + 真实中继，全程经内核方法）。
 *
 * - 负责人（中继上的控制成员）删除：先签删除声明（成员链 deleted 事件，D-330）、本机擦除（回执先签“正在删除”），再带声明调中继删除；回执补发一份“已删除”
 *   （supersedes 指向上一份，签名可验）；中继上墓碑另存（带声明）、7 天软删除——块与登记行到期才清除，清除后登记日志只剩占位；其他事项照常。
 * - 同事这一侧：收到 410（带声明）→ 核验通过 → 停止同步；事项成员页 sync = deleted、事项转只读（deleted_by_owner）；可删本机副本（复用 matters.remove_local_copy，回执写明中软上的已由负责人删除）。
 *   声明核验不过 / 没有的情形见 b74-sr-delete-statement。
 * - 本机以为自己是控制成员、其实不是：中继拒绝（not_controller），回执如实改为“同步由某某管理、由他删除”，中继上的副本不动。
 * - 同步暂停（本所规则过期）时删除：回执“待处理（会自动重试）”，排队；规则恢复后发件循环自动删除并补发回执。
 * - 对外说法已按新行为改（次处理者清单只改说明、不换版本号：这是收窄）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-relay-delete-secret-0123456789";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { grantConfirmation } from "./confirm-helper.ts";
import { TEAM_BASIS, exportRootBackup, importText, makeKernel, type TestKernel } from "./helpers.ts";
import type { Kernel } from "../src/index.ts";
import { relayCopyOf, RELAY_COPY_WHERE } from "../src/services/matter-lifecycle.ts";
import { AI_SUBPROCESSORS, LEGACY_TEAM_NOTICE_VERSION, SHARE_SYNC_SERVICE, dataFlowsFor } from "../src/services/ai-authorization.ts";

const FIRM = "b74d-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
let cloud: CloudCp;
let kA: TestKernel;
let kB: { kernel: Kernel; inv: TestKernel["inv"] };
const others: Kernel[] = [];
const JARGON = /中继|控制成员|纪元|包裹|证书/;

before(async () => {
  cloud = await startCloudCp({ tenant: TID });
  kA = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off" }, FIRM);
  assert.equal((await kA.inv("control_plane.sync")).report.ok, true);
  const ws = mkdtempSync(join(tmpdir(), "kwl-b74d-bob-"));
  mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
  copyFileSync(join(kA.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
  const { createKernel } = await import("../src/index.ts");
  const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: "bob", env: { ...process.env, ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" } });
  others.push(kernel);
  kB = { kernel, inv: (m: string, p?: any) => kernel.invoke(m, p) as Promise<any> };
  assert.equal((await kB.inv("control_plane.sync")).report.ok, true);
  assert.equal((await kA.inv("control_plane.sync")).report.ok, true);
  // 团队版门限 1：A 一人开通同事之间同步
  await exportRootBackup(kA);
  const en = await kA.inv("firm_policy.share_relay_enable");
  assert.equal(en.published, true, JSON.stringify(en));
  await cloud.feed.refresh();
  assert.equal((await kB.inv("control_plane.sync")).report.ok, true);
});
after(async () => {
  for (const k of others) await k.close().catch(() => {});
  await kA?.kernel.close().catch(() => {});
  await cloud?.close();
});

const journal = () => {
  const p = join(cloud.relay.dir, "t", TID, "journal.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};
const relayCopy = (receipt: any) => receipt.receipt.copies.find((c: any) => c.where === RELAY_COPY_WHERE);
/** 第 74 批（D-330）：中继的墓碑另存在 deleted.jsonl（1.8.0 不读）。 */
const tombs = (): any[] => {
  const p = join(cloud.relay.dir, "t", TID, "deleted.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const tombOf = (mid: string) => tombs().find((x) => x.k === "deleted" && x.mid === mid);

async function teamMatter(title: string, role: "editor" | "owner" = "editor"): Promise<string> {
  const made = await kA.inv("matters.create", { title, stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS, members: [{ user_id: usr("bob"), matter_role: "editor" }] });
  const mid = made.matter.matter_id as string;
  if (role === "owner") await kA.inv("matters.members.add", { matter_id: mid, user_id: usr("bob"), matter_role: "owner" });
  await importText(kA.inv, mid, "起诉状.txt", `${title} 的材料`);
  assert.deepEqual((await kA.inv("relay.sync")).push.errors, []);
  const b = await kB.inv("relay.sync");
  assert.ok(b.pull.applied >= 1, JSON.stringify(b.pull));
  assert.ok(journal().includes(mid));
  return mid;
}
const closeAndPurge = async (k: { kernel: Kernel; inv: TestKernel["inv"] }, mid: string, title: string) => {
  await k.inv("matters.close", { matter_id: mid });
  // V55 G0⑥：团队事项的删除要本所风控确认（规则与放行判断见 v55-second-person.test.ts）
  for (const x of [kA, kB]) grantConfirmation(x, mid, "delete", { by: k.kernel.identity.userId, cloud });
  return k.inv("matters.purge", { matter_id: mid, confirm_title: title, early: true, reason: "客户书面要求删除" });
};

test("纯函数：中软那一项的四种写法——已删除写明备份与访问日志的保留；由别人管理写姓名；没删成写会自动重试；律师层不讲中继、控制成员", () => {
  const del = relayCopyOf({ outcome: "deleted" });
  assert.equal(del.status, "deleted");
  assert.match(del.note, /删除后 7 天内彻底清除；登记记录只留一条删除记录（随机事项编号、时刻、删除人与你签名的删除声明）/);
  assert.match(del.note, /每日备份（保留最近 14 份）里的旧副本在彻底清除后随备份轮换 14 天内删除.*190 天/);
  assert.match(relayCopyOf({ outcome: "absent" }).note, /已留下删除记录（同事电脑上还没发出的改动不会再上传）/);
  assert.match(relayCopyOf({ outcome: "pending", error: "delete_cooldown" }).note, /接手满 7 天后中软上的加密副本才能删除，到时这台电脑会自动删除/);
  assert.deepEqual([relayCopyOf({ outcome: "absent" }).status, relayCopyOf({ outcome: "not_controller", name: "王律师" }).status, relayCopyOf({ outcome: "pending" }).status], ["deleted", "kept", "pending"]);
  assert.match(relayCopyOf({ outcome: "not_controller", name: "王律师" }).note, /^这个事项的同步由王律师管理：中软上的加密副本由他删除/);
  assert.match(relayCopyOf({ outcome: "pending", error: "not_allowed" }).note, /会自动重试（同事之间同步暂停期间删不了：本所规则续期或重新开通后自动删除）/);
  assert.equal(relayCopyOf({ outcome: "planned", plan: { by: "other", name: null } }).note.startsWith("这个事项的同步由另一位负责人管理"), true);
  for (const c of [del, relayCopyOf({ outcome: "not_controller", name: "王律师" }), relayCopyOf({ outcome: "pending" }), relayCopyOf({ outcome: "planned", plan: { by: "me" } })]) assert.doesNotMatch(c.note, JARGON, c.note);
  // 对外说法：第 74 批（D-323）团队共享事项的 AI 次处理者清单回到与只有我相同；“负责人删除事项时一并删除”写在同事之间同步的服务方那里
  // （旧团队清单 sp-2026-11-team 记录的授权视为已覆盖，不会让团队共享事项“授权须重新确认”——见 b74-share-basis）
  assert.equal(LEGACY_TEAM_NOTICE_VERSION, "sp-2026-11-team");
  assert.doesNotMatch(JSON.stringify(AI_SUBPROCESSORS), /加密副本/);
  assert.doesNotMatch(SHARE_SYNC_SERVICE.role, /本机删除事项不会删除中软上的加密副本/);
  assert.match(SHARE_SYNC_SERVICE.role, /负责人删除事项后 7 天内彻底清除/);
  assert.match(dataFlowsFor("team", 2).find((f) => f.key === "zr_relay")!.text, /负责人删除事项后 7 天内彻底清除/);
});

test("负责人（控制成员）删除：先本机擦除、再删中软上的副本；回执补发为“已删除”且可验签；中继只留墓碑一行；同事停止同步、事项转只读、可删本机副本", { timeout: 300_000 }, async () => {
  const title = "云帆物流运输合同纠纷";
  const mid = await teamMatter(title);
  const keep = await teamMatter("另一个照常的事项");
  const out = await closeAndPurge(kA, mid, title);
  assert.equal(out.lifecycle.lifecycle, "purged");
  const rc = relayCopy(out.receipt);
  assert.equal(rc.status, "deleted", JSON.stringify(rc));
  assert.ok(out.receipt.receipt.supersedes, "补发的一份指向首份（首份签的是“正在删除”）");
  assert.equal(out.receipt.signature_valid, true, "补发的回执同样可验签");
  const first = kA.kernel.db.get<{ receipt_json: string }>(`SELECT receipt_json FROM deletion_receipts WHERE receipt_id = ?`, [out.receipt.receipt.supersedes]);
  assert.equal(JSON.parse(first!.receipt_json).copies.find((c: any) => c.where === RELAY_COPY_WHERE).status, "pending", "首份签在本机擦除的事务里：那时还没删中软");
  assert.match(out.receipt.receipt.copies.find((c: any) => c.where === "其他成员设备").note, /显示“负责人已删除这个事项”/);
  // 第 74 批 FX9（设计评分 P14-1）：没开律所共享文件夹（只经中软同步）——共享文件夹一行“不涉及”、恢复托管只剩本机那份（已删）
  const byWhere = (w: string) => out.receipt.receipt.copies.find((c: any) => c.where === w);
  assert.deepEqual([byWhere("律所共享文件夹（同步段）").status, byWhere("律所恢复托管").status], ["none", "deleted"]);
  assert.match(byWhere("律所共享文件夹（同步段）").note, /没有开律所共享文件夹/);
  assert.equal((await kA.inv("matters.deletion_receipt", { matter_id: mid })).receipt.receipt_id, out.receipt.receipt.receipt_id, "读回执取最新一份");
  // 中继上（D-330）：墓碑另存，带负责人设备签名的删除声明（成员链 deleted 事件：只有编号、链头、时刻、证书与签名，不含标题）；
  // 7 天软删除——块与登记行还在，谁都取不到
  const tomb = tombOf(mid);
  assert.ok(tomb, "写了墓碑");
  const stmt = JSON.parse(tomb.statement);
  assert.deepEqual([stmt.p.kind, stmt.p.matter_id, stmt.p.tenant, stmt.cert.memberId, Object.keys(stmt.p.body).length], ["deleted", mid, TID, kA.kernel.identity.userId, 0]);
  assert.ok(stmt.p.prev.length >= 1, "引用了负责人删除时本机的链头");
  assert.ok(Buffer.byteLength(tomb.statement) <= 4096, `声明 ${Buffer.byteLength(tomb.statement)} 字节`);
  assert.ok(!JSON.stringify(tombs()).includes(title));
  assert.equal(existsSync(join(cloud.relay.dir, "t", TID, "m", mid)), true, "7 天内块还在（软删除）");
  assert.ok(journal().includes(keep));
  assert.equal(kA.kernel.db.get(`SELECT COUNT(*) AS n FROM relay_kv WHERE k LIKE 'rdel:%'`)!.n, 0, "删成了：不在排队里");
  assert.ok(kA.kernel.db.get(`SELECT 1 AS x FROM audit_events WHERE action = 'matter.relay_copy_delete' AND object_id = ?`, [mid]), "本机审计");

  // 同事 B：立即同步 → 中继 410（带声明）→ 核验通过 → 停止同步这个事项；另一个事项照常
  const sB = await kB.inv("relay.sync");
  assert.ok(!sB.pull.errors.includes("matter_deleted"), JSON.stringify(sB.pull));
  const lB = await kB.inv("matters.members.list", { matter_id: mid });
  assert.deepEqual([lB.sync, lB.deleted_by_owner, lB.can_manage], ["deleted", true, false], JSON.stringify(lB));
  assert.equal((await kB.inv("matters.members.list", { matter_id: keep })).sync, "ok");
  const gB = (await kB.inv("matters.get", { matter_id: mid })).matter;
  assert.deepEqual([gB.deleted_by_owner, gB.can_write], [true, false]);
  assert.equal((await kB.inv("matters.list")).matters.find((m: any) => m.matter_id === mid)?.deleted_by_owner, true);
  assert.ok((await kB.inv("matters.get", { matter_id: mid })).documents.length >= 1, "已有内容留在 B 的电脑上");
  await assert.rejects(importText(kB.inv, mid, "再写.txt", "x"), (e: any) => {
    assert.equal(e.detail?.reason, "deleted_by_owner");
    assert.match(e.message, /^负责人已删除这个事项：之后不会再和同事同步/);
    assert.doesNotMatch(e.message, JARGON);
    return true;
  });
  // B 之前写下、还没发出的改动：不再发（中继也不收）
  assert.equal((await kB.inv("relay.sync")).push.uploaded, 0);
  assert.equal((await kB.inv("relay.status")).deleted_by_owner, 1);
  // B 删本机副本：复用 remove_local_copy；回执写明中软上的已由负责人删除
  const del = await kB.inv("matters.remove_local_copy", { matter_id: mid, confirm_title: title });
  assert.equal(del.receipt.receipt.mode, "local_copy");
  assert.equal(del.receipt.receipt.reason, "负责人已删除这个事项：删除这台电脑上的副本");
  // 修复 FX5（A·P2-5）：负责人那份已删（不再写“负责人与其他同事的电脑 保留”）；其他同事电脑上留着的由他们自己删
  assert.deepEqual([relayCopy(del.receipt).status, del.receipt.receipt.copies.find((c: any) => /^其他同事的电脑/.test(c.where)).note], ["deleted", "负责人已删除这个事项；其他同事电脑上若还留着副本，由他们自己删除"]);
  assert.deepEqual(del.receipt.receipt.copies.filter((c: any) => /负责人/.test(c.where)).map((c: any) => [c.where, c.status]), [["负责人的电脑", "deleted"]]);
  assert.match(del.lawyer_note, /中软上的加密副本也已删除/);
  assert.equal(kB.kernel.db.get(`SELECT COUNT(*) AS n FROM matter_keys WHERE matter_id = ?`, [mid])!.n, 0);
  // 没被移出、负责人也没删的事项，照旧不能借此删除
  await assert.rejects(kB.inv("matters.remove_local_copy", { matter_id: keep, confirm_title: "另一个照常的事项" }), (e: any) => e.detail?.reason === "not_removed");
  // 7 天到期：中继清扫删块、登记日志里换成占位（不再有这个事项的编号与标题），另一个事项照常
  assert.ok(cloud.relay.server.purgeDeleted(Date.now() + 7 * 24 * 3600_000 + 60_000) >= 1);
  const j = journal();
  assert.equal(j.includes(mid), false, "清除后登记日志里没有这个事项的编号");
  assert.ok(!j.includes(title));
  assert.equal(existsSync(join(cloud.relay.dir, "t", TID, "m", mid)), false, "块已清除");
  assert.ok(j.includes(keep));
  assert.equal((await kA.inv("relay.sync")).push.errors.length, 0);
});

test("本机以为自己是控制成员、其实不是：中继拒绝，回执如实改为“同步由某某管理、由他删除”，中继上的副本不动", { timeout: 300_000 }, async () => {
  const title = "共同负责的并购案";
  const mid = await teamMatter(title, "owner");
  assert.equal((await kB.inv("relay.sync")).pull.errors.length, 0);
  assert.equal((await kB.inv("matters.members.list", { matter_id: mid })).is_owner, true);
  // B 本机记的控制成员被清掉（升级后、刚开始收发时就是这样）：内核按“可能是我”去删，由中继裁定
  kB.kernel.db.run(`UPDATE relay_matters SET controller = NULL WHERE matter_id = ?`, [mid]);
  const out = await closeAndPurge(kB, mid, title);
  const rc = relayCopy(out.receipt);
  assert.equal(rc.status, "kept", JSON.stringify(rc));
  assert.match(rc.note, /^这个事项的同步由.+管理：中软上的加密副本由他删除/);
  assert.ok(!tombOf(mid), "中继上的副本不动");
  assert.ok(existsSync(join(cloud.relay.dir, "t", TID, "m", mid)));
  // 负责人 A 那边照常
  assert.equal((await kA.inv("matters.get", { matter_id: mid })).matter.lifecycle, "active");
  assert.deepEqual((await kA.inv("relay.sync")).push.errors, []);
});

test("同步暂停（本所规则过期）时删除：回执“待处理（会自动重试）”并排队；规则恢复后发件循环自动删除并补发“已删除”", { timeout: 300_000 }, async () => {
  const title = "暂停期间删除的事项";
  const mid = await teamMatter(title);
  const setExpiry = (iso: string) => kA.kernel.db.run(`UPDATE firm_policies SET doc_json = json_set(doc_json, '$.expires_at', ?) WHERE version = (SELECT MAX(version) FROM firm_policies)`, [iso]);
  const real = JSON.parse(kA.kernel.db.get<{ doc_json: string }>(`SELECT doc_json FROM firm_policies ORDER BY version DESC LIMIT 1`)!.doc_json).expires_at as string;
  setExpiry(new Date(Date.now() - 60_000).toISOString());
  const out = await closeAndPurge(kA, mid, title);
  const rc = relayCopy(out.receipt);
  assert.equal(rc.status, "pending", JSON.stringify(rc));
  assert.match(rc.note, /会自动重试（同事之间同步暂停期间删不了/);
  assert.ok(kA.kernel.db.get(`SELECT 1 AS x FROM relay_kv WHERE k = ?`, [`rdel:${mid}`]), "排队");
  assert.equal((await kA.inv("relay.status")).remote_delete_pending, 1);
  assert.ok(!tombOf(mid) && existsSync(join(cloud.relay.dir, "t", TID, "m", mid)), "还没删");
  assert.match(JSON.parse(kA.kernel.db.get<{ v: string }>(`SELECT v FROM relay_kv WHERE k = ?`, [`rdel:${mid}`])!.v).statement, /"kind":"deleted"/, "删除声明随排队记录保存（事项已擦除，重试时签不出来）");
  // 规则恢复 → 立即同步（发件循环同一条路径）→ 删掉并补发回执
  setExpiry(real);
  await kA.inv("relay.sync");
  const after1 = await kA.inv("matters.deletion_receipt", { matter_id: mid });
  assert.equal(relayCopy(after1).status, "deleted", JSON.stringify(relayCopy(after1)));
  assert.equal(after1.signature_valid, true);
  assert.ok(tombOf(mid)?.statement, "重试带着排队时存下的声明");
  assert.equal((await kA.inv("relay.status")).remote_delete_pending, 0);
  // 再同步不再补发
  const n = kA.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM deletion_receipts WHERE matter_id = ?`, [mid])!.n;
  await kA.inv("relay.sync");
  assert.equal(kA.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM deletion_receipts WHERE matter_id = ?`, [mid])!.n, n);
});

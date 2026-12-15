/**
 * 第 76 批（遗留 U-8）：团队共享事项里移除一份材料后，同事电脑上已同步到的那份副本也一并移除。
 *
 * 两台律所根电脑 + 真实控制面与共享中继（HTTP 服务，仓库自带的云端替身），全程经内核方法：
 *   乙 负责人（建事项）、甲 一起办（导入材料）。
 *   一、甲导入材料 → 乙电脑同步到（登记、解析文字、副本块）→ 甲移除 → 一个同步周期后乙电脑上：登记标已移除（同一原因）、
 *       解析文字与副本块删除、预览按“已移除”拒绝。
 *   二、反方向：甲导入的另一份材料由乙（负责人，不是导入它的电脑）移除 → 甲电脑上同样移除。
 *   三、负向（模拟改过的客户端）：冒名（移除的人不是发出这一段的人）的不收、记同步告警，同事电脑上的副本原样保留；
 *       移除单向生效、不比先后：时钟快了一小时的律师的移除照收；个人事项的移除不写记录（零字节出本机）。
 *       第 76 批 R4-04 起正常客户端只发本人做的移除（库里写一条“乙移除”的行，甲电脑的导出不会发出），
 *       冒名的那条改用甲电脑的真实设备钥与事项密钥直接封段（与四同一做法）交乙电脑摄取——核对的是接收方的拒收，口径不变。
 *   四、旧版本客户端的兼容：段里有本机不认识的表（旧客户端眼里的 material_removals 即此）时整段照常应用、不报错、不延后——
 *       用甲电脑的真实设备钥与事项密钥封一段（不认识的表 + 一条材料用途），经共享文件夹交乙电脑摄取。
 *       旧客户端走的是同一条路径（syncImport 主循环交 applyRow，applyRow 对不认识的表落到末尾 return false），本批未改动。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b76-material-remove-secret-0123456789abcdef";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEAM_BASIS, importText, makeKernel, type TestKernel } from "./helpers.ts";
import { folderImport } from "./directory-helper.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel, getDeviceKeys, keysDirOf } from "../src/index.ts";
import { unwrapMatterKey } from "@zr-legal/keys";
import { sealSegment, writeSegment } from "@zr-legal/sync";
import { MATERIAL_REMOVAL_TABLE } from "../src/services/material-removal.ts";

const FIRM = "b76m-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
const YI = usr("test-lawyer");
type K = { kernel: Awaited<ReturnType<typeof createKernel>>; dir: string; inv: (m: string, p?: any) => Promise<any> };
let cloud: CloudCp;
let yi: TestKernel;
let jia: K;
const JIA = usr("jia");
let M = "";
const FULL = { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" };

before(async () => {
  cloud = await startCloudCp({ tenant: TID });
  const env = { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" };
  yi = await makeKernel(env, FIRM);
  await yi.inv("control_plane.sync");
  const ws = mkdtempSync(join(tmpdir(), "kwl-b76m-jia-"));
  mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
  copyFileSync(join(yi.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
  const { LAWDB_FIXTURE } = await import("./helpers.ts");
  const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: "jia", env: { ...process.env, ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ZR_INDEPENDENT_REVIEW: "off", ...env } });
  jia = { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
  for (const k of [jia, yi, jia]) await k.inv("control_plane.sync");
  const body = { max_mode: "default", auto_preauthorizations: [], fetch_allowlist_extra: [], l3a_standard_model: "deny", share_relay: "allow" };
  const { draft } = await yi.inv("firm_policy.create_draft", { kind: "policy", body });
  await yi.inv("firm_policy.sign", { draft_id: draft.draft_id, expected_digest: draft.digest });
  await yi.inv("firm_policy.publish", { draft_id: draft.draft_id });
  await cloud.feed.refresh();
  for (const k of [yi, jia]) await k.inv("control_plane.sync");
  M = (
    await yi.inv("matters.create", { title: "材料移除同步的买卖合同纠纷", stance: "原告", collab_scope: "team", share_basis: TEAM_BASIS, basis: FULL, basis_source: "engagement_terms", basis_ref: "委托代理合同 第 9 条" })
  ).matter.matter_id;
  await yi.inv("matters.members.add", { matter_id: M, user_id: JIA, matter_role: "editor" });
  await syncAll();
});
after(async () => {
  await jia?.kernel.close().catch(() => {});
  await yi?.kernel.close();
  await cloud?.close();
});

/** 两个周期；返回各次同步结果里的告警（originConflicts 等，按 JSON 拼起来查）。 */
async function syncAll(): Promise<string> {
  const out: unknown[] = [];
  for (let i = 0; i < 2; i++) for (const k of [yi, jia] as const) out.push(await k.inv("relay.sync"));
  return JSON.stringify(out);
}

/** 用甲电脑的真实设备钥、证书与此刻的事项密钥封一段（模拟改过的客户端），写进一个新的共享文件夹，返回该文件夹。 */
function sealAsJia(rows: { t: string; pk: string; row: Record<string, unknown> }[], tag: string): string {
  const devId = jia.kernel.db.get<{ device_id: string }>(`SELECT device_id FROM devices WHERE device_id LIKE ? AND status <> 'revoked'`, [`dev_${FIRM}_jia%`])!.device_id;
  const keys = getDeviceKeys(keysDirOf(join(jia.dir, FIRM)));
  const cert = jia.kernel.db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [devId])!.cert_json;
  const k = jia.kernel.db.get<{ epoch: number; wrapped_key: string }>(`SELECT epoch, wrapped_key FROM matter_keys WHERE matter_id = ? AND wrapped_for = ? ORDER BY epoch DESC LIMIT 1`, [M, devId])!;
  const matterKey = unwrapMatterKey(k.wrapped_key, keys.encPrivateKeyPem);
  const at = new Date().toISOString();
  const share = mkdtempSync(join(tmpdir(), "kwl-b76m-share-"));
  const sid = `seg_${devId}_${Date.now().toString(36)}_${tag}`;
  const sealed = sealSegment({
    header: { segment_id: sid, device_id: devId, matter_id: M, from_lamport: 1, to_lamport: 1, key_epoch: k.epoch, event_count: rows.length, created_at: at, device_cert_json: cert },
    keyRows: [],
    rows: rows.map((r) => ({ ...r, src_device: devId, src_lamport: 1 })),
    matterKey,
    signer: keys.signPrivateKeyPem,
  });
  writeSegment(share, TID, devId, sid, sealed);
  return share;
}

type Copy = { registered: boolean; quarantined_at: string | null; reason: string | null; parseTexts: number; textHasCanary: boolean; blob: boolean };
/** 这台电脑上这份材料的副本状况：登记行、解析文字（含不含原文暗记）、副本块在不在。 */
function copyOn(k: K | TestKernel, docId: string, canary: string): Copy {
  const dv = k.kernel.db.get<{ quarantined_at: string | null; quarantine_reason: string | null; storage_uri: string }>(
    `SELECT quarantined_at, quarantine_reason, storage_uri FROM document_versions WHERE document_version_id = ?`,
    [docId],
  );
  const texts = k.kernel.db.all<{ content: string }>(
    `SELECT pt.content FROM parse_texts pt JOIN parse_versions pv ON pv.parse_version_id = pt.parse_version_id WHERE pv.document_version_id = ?`,
    [docId],
  );
  let blob = false;
  if (dv?.storage_uri?.startsWith("blob://")) {
    const rel = dv.storage_uri.slice("blob://".length);
    blob = existsSync(join(k.kernel.blobs.dir, ...rel.split("/")));
  }
  return {
    registered: !!dv,
    quarantined_at: dv?.quarantined_at ?? null,
    reason: dv?.quarantine_reason ?? null,
    parseTexts: texts.length,
    textHasCanary: texts.some((t) => String(t.content).includes(canary)),
    blob,
  };
}

test("一、甲导入材料、乙电脑同步到 → 甲移除 → 乙电脑上的登记标已移除、解析文字与副本块删除、预览拒绝", { timeout: 300_000 }, async () => {
  const CANARY = "金丝雀KWL-B76-U8-ONE";
  const doc = (await importText(jia.inv, M, "错放的对账单.txt", `货款对账单\n双方确认欠款 12 万元。${CANARY}`)).document_version_id as string;
  await syncAll();
  const before = copyOn(yi, doc, CANARY);
  console.log(`[U-8 一] 乙电脑移除前：${JSON.stringify(before)}`);
  assert.equal(before.registered, true, "乙电脑同步到了登记");
  assert.equal(before.textHasCanary, true, "乙电脑同步到了解析文字");
  assert.equal(before.blob, true, "乙电脑同步到了副本块");
  assert.deepEqual((await yi.inv("materials.text", { document_version_id: doc })).paragraphs.join("\n").includes(CANARY), true, "乙电脑能预览原文");

  const r = await jia.inv("materials.remove", { document_version_id: doc });
  assert.equal(r.removed, true);
  const local = copyOn(jia, doc, CANARY);
  assert.ok(local.quarantined_at && !local.textHasCanary && !local.blob, `甲电脑本机已移除：${JSON.stringify(local)}`);

  await syncAll();
  const after = copyOn(yi, doc, CANARY);
  console.log(`[U-8 一] 乙电脑移除后：${JSON.stringify(after)}`);
  assert.equal(after.registered, true, "登记行留着（留审计，与本机移除一致）");
  assert.ok(after.quarantined_at, `乙电脑上的登记标已移除：${JSON.stringify(after)}`);
  assert.equal(after.reason, "removed_by_lawyer", "原因与本机移除相同");
  assert.equal(after.parseTexts, 0, `乙电脑上的解析文字已删除：${JSON.stringify(after)}`);
  assert.equal(after.textHasCanary, false);
  assert.equal(after.blob, false, `乙电脑上的副本块已删除：${JSON.stringify(after)}`);
  await assert.rejects(() => yi.inv("materials.text", { document_version_id: doc }), (e: any) => e.code === "conflict" && /已被移除/.test(e.message), "乙电脑预览按“已移除”拒绝");
  const got = await yi.inv("matters.get", { matter_id: M });
  assert.ok(got.documents.find((d: any) => d.document_version_id === doc).quarantined_at, "乙电脑材料列表里标已移除");
  const aud = yi.kernel.db.get<{ actor_id: string }>(`SELECT actor_id FROM audit_events WHERE action = 'materials.removed_by_colleague' AND object_id = ?`, [doc]);
  assert.equal(aud?.actor_id, JIA, "乙电脑签名审计记“同事移除”，移除的人是甲");
  assert.equal(yi.kernel.db.get<{ removed_by: string }>(`SELECT removed_by FROM ${MATERIAL_REMOVAL_TABLE} WHERE document_version_id = ?`, [doc])?.removed_by, JIA);
  // 再同步两个周期：不重复处理、不回传（乙电脑只有一条同事移除的审计）
  await syncAll();
  assert.equal(yi.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'materials.removed_by_colleague' AND object_id = ?`, [doc])!.n, 1);
  assert.equal(jia.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'materials.removed_by_colleague' AND object_id = ?`, [doc])!.n, 0, "甲电脑（移除方）不会再收到自己的移除");
});

test("二、反方向：甲导入的材料由乙（不是导入它的电脑）移除 → 甲电脑上同样移除", { timeout: 300_000 }, async () => {
  const CANARY = "金丝雀KWL-B76-U8-TWO";
  const doc = (await importText(jia.inv, M, "另一份错放的合同.txt", `买卖合同\n第一条 付款。${CANARY}`)).document_version_id as string;
  await syncAll();
  assert.equal(copyOn(yi, doc, CANARY).blob, true, "乙电脑同步到了副本块");
  const r = await yi.inv("materials.remove", { document_version_id: doc });
  assert.equal(r.removed, true);
  await syncAll();
  const after = copyOn(jia, doc, CANARY);
  console.log(`[U-8 二] 甲电脑（导入方）在乙移除后：${JSON.stringify(after)}`);
  assert.ok(after.quarantined_at, `甲电脑上的登记标已移除：${JSON.stringify(after)}`);
  assert.equal(after.reason, "removed_by_lawyer");
  assert.equal(after.textHasCanary, false, `甲电脑上的解析文字已删除：${JSON.stringify(after)}`);
  assert.equal(after.blob, false, `甲电脑上的副本块已删除：${JSON.stringify(after)}`);
});

test("三、负向：冒名的移除不收（记同步告警，同事电脑上的副本原样保留）；时钟快了的移除照收；个人事项的移除不写记录", { timeout: 300_000 }, async () => {
  const CANARY = "金丝雀KWL-B76-U8-NEG";
  const forged = (await importText(jia.inv, M, "冒名移除.txt", `说明\n第一条。${CANARY}-1`)).document_version_id as string;
  const future = (await importText(jia.inv, M, "将来时刻.txt", `说明\n第二条。${CANARY}-2`)).document_version_id as string;
  await syncAll();
  assert.equal(copyOn(yi, forged, CANARY).blob, true);
  assert.equal(copyOn(yi, future, CANARY).blob, true);
  // 甲电脑直接写：冒称乙移除；自称甲移除但时刻在一小时之后
  const ins = `INSERT INTO ${MATERIAL_REMOVAL_TABLE} (document_version_id, matter_id, removed_by, removed_at, reason) VALUES (?,?,?,?, 'removed_by_lawyer')`;
  jia.kernel.db.run(ins, [forged, M, YI, new Date().toISOString()]);
  jia.kernel.db.run(ins, [future, M, JIA, new Date(Date.now() + 3600_000).toISOString()]);
  await syncAll();
  // R4-04：正常客户端只发本人做的移除——冒称乙的那条甲电脑不发出；改过的客户端直接封段发出（同样以甲电脑的设备签发）
  assert.equal(yi.kernel.db.get(`SELECT 1 AS x FROM sync_conflicts WHERE matter_id = ? AND kind = 'material_removal_invalid' AND detail LIKE ?`, [M, `%${forged}%`]), undefined, "前提：冒称的那条没有经正常导出发出");
  const forgedShare = sealAsJia([{ t: MATERIAL_REMOVAL_TABLE, pk: forged, row: { document_version_id: forged, matter_id: M, removed_by: YI, removed_at: new Date().toISOString(), reason: "removed_by_lawyer" } }], "b76u8forge");
  assert.equal((await folderImport(yi, { share_dir: forgedShare })).segmentsApplied, 1);
  const invalid = yi.kernel.db
    .all<{ detail: string }>(`SELECT detail FROM sync_conflicts WHERE matter_id = ? AND kind = 'material_removal_invalid'`, [M])
    .map((r) => JSON.parse(r.detail) as { document_version_id: string; why: string; by: string });
  console.log(`[U-8 三] 乙电脑记下的同步告警：${JSON.stringify(invalid.map((x) => [x.document_version_id === forged ? "冒名" : "其它", x.why]))}`);
  assert.ok(invalid.some((x) => x.document_version_id === forged && x.by === YI && /只收本事项能写的成员从自己电脑发出的移除/.test(x.why)), JSON.stringify(invalid));
  assert.ok(!invalid.some((x) => x.document_version_id === future), "时钟快了的移除不记告警");
  const kept = copyOn(yi, forged, CANARY);
  assert.ok(!kept.quarantined_at && kept.textHasCanary && kept.blob, `冒名的移除不动乙电脑上的副本：${JSON.stringify(kept)}`);
  assert.equal(yi.kernel.db.get(`SELECT 1 AS x FROM ${MATERIAL_REMOVAL_TABLE} WHERE document_version_id = ?`, [forged]), undefined);
  const skew = copyOn(yi, future, CANARY);
  assert.ok(skew.quarantined_at && !skew.textHasCanary && !skew.blob, `时钟快了的律师的移除照收：${JSON.stringify(skew)}`);
  // 个人事项：本机移除照旧，不写同步记录
  const mine = (await yi.inv("matters.create", { title: "个人事项", stance: "原告", basis: FULL, basis_source: "engagement_terms", basis_ref: "委托代理合同 第 9 条" })).matter.matter_id as string;
  const pd = (await importText(yi.inv, mine, "个人材料.txt", "个人事项的材料")).document_version_id as string;
  assert.equal((await yi.inv("materials.remove", { document_version_id: pd })).removed, true);
  assert.equal(yi.kernel.db.get(`SELECT 1 AS x FROM ${MATERIAL_REMOVAL_TABLE} WHERE document_version_id = ?`, [pd]), undefined, "个人事项不写移除记录");
});

test("四、旧版本客户端的兼容：段里有不认识的表时整段照常应用（不报错、不延后），同段其它行照收", { timeout: 300_000 }, async () => {
  const doc = (await importText(jia.inv, M, "兼容.txt", "兼容性用的材料")).document_version_id as string;
  await syncAll();
  // 甲电脑的真实设备钥、证书与此刻的事项密钥
  const devId = jia.kernel.db.get<{ device_id: string }>(`SELECT device_id FROM devices WHERE device_id LIKE ? AND status <> 'revoked'`, [`dev_${FIRM}_jia%`])!.device_id;
  const keys = getDeviceKeys(keysDirOf(join(jia.dir, FIRM)));
  const cert = jia.kernel.db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [devId])!.cert_json;
  const k = jia.kernel.db.get<{ epoch: number; wrapped_key: string }>(`SELECT epoch, wrapped_key FROM matter_keys WHERE matter_id = ? AND wrapped_for = ? ORDER BY epoch DESC LIMIT 1`, [M, devId])!;
  const matterKey = unwrapMatterKey(k.wrapped_key, keys.encPrivateKeyPem);
  const at = new Date().toISOString();
  const rows = [
    { t: "material_removals_from_the_future", pk: doc, row: { document_version_id: doc, matter_id: M, removed_by: JIA, removed_at: at, reason: "removed_by_lawyer" } },
    { t: "document_roles", pk: doc, row: { document_version_id: doc, matter_id: M, role: "theirs", set_by: JIA, set_at: at } },
  ];
  const share = mkdtempSync(join(tmpdir(), "kwl-b76m-share-"));
  const sid = `seg_${devId}_${Date.now().toString(36)}_b76u8cmp`;
  const sealed = sealSegment({
    header: { segment_id: sid, device_id: devId, matter_id: M, from_lamport: 1, to_lamport: 1, key_epoch: k.epoch, event_count: rows.length, created_at: at, device_cert_json: cert },
    keyRows: [],
    rows: rows.map((r) => ({ ...r, src_device: devId, src_lamport: 1 })),
    matterKey,
    signer: keys.signPrivateKeyPem,
  });
  writeSegment(share, TID, devId, sid, sealed);
  const r = await folderImport(yi, { share_dir: share });
  console.log(`[U-8 四] 乙电脑摄取含不认识的表的段：segmentsApplied=${r.segmentsApplied} segmentsSkipped=${r.segmentsSkipped} rowsApplied=${r.rowsApplied}`);
  assert.equal(r.segmentsApplied, 1, JSON.stringify(r).slice(0, 600));
  assert.equal(r.segmentsSkipped, 0);
  assert.equal(yi.kernel.db.get<{ role: string }>(`SELECT role FROM document_roles WHERE document_version_id = ?`, [doc])?.role, "theirs", "同段的材料用途照收");
  assert.equal(copyOn(yi, doc, "兼容性用的材料").quarantined_at, null, "不认识的行不起作用");
});

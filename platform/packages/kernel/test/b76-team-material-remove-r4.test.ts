/**
 * 第 76 批 R4 独立审查：U-8（团队共享事项里移除材料随同步传播）的修复回归。审查 PoC（zz-r4-poc-removal-folder）的两个场景并入这里，另补：
 *   R4-04 移除记录被同事原样转发 → 移除方与同事都记“冒名移除”告警（导出只带本机成员做的移除；已应用的静默跳过）；
 *   R4-02 已移除 / 因国家秘密标志隔离的材料，被同事尚未收到移除时发出的旧段（解析文字、事实、副本块）写回；导出时也不发这些；
 *   R4-08（D-355 待拍板，保守默认）跨电脑的移除只认事项负责人或这份材料的导入者；一起办的同事移除别人导入的只在自己电脑上移除；
 *   R4-07 同事电脑收到移除时有进行中的任务在用它——收到之后才产出的成果也标“依据材料已被移除”；同事电脑产出、移除之后才到的成果同样标；
 *   R4-10 第三台电脑还没有这份材料的登记：只记下这一条移除、同段其它改动照常应用，登记到了再生效；
 *   R4-11 案卷文件夹再导入时，律师移除过的文件不再说成“国家秘密标志”；
 *   附：由成果转入的材料与成果共用一个副本块——移除材料不删成果的文件。
 *
 * 共享文件夹介质（会把收下的行原样再导出）；三台律所根电脑：甲（test-lawyer，负责人）、乙（bob，一起办）、丙（carol，一起办，R4-10 用）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b76-r4-removal-secret-0123456789abcdef";
process.env.ZR_MOCK_SCRIPT = "1";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO_CONTRACT, LAWDB_FIXTURE, importText, makeKernel, runScenario, type TestKernel } from "./helpers.ts";
import { createKernel, getDeviceKeys, keysDirOf } from "../src/index.ts";
import { unwrapMatterKey } from "@zr-legal/keys";
import { openSegmentBody, parseSegment, scanSegments, sealSegment, writeSegment } from "@zr-legal/sync";
import { __setMockScriptForTests } from "@zr-legal/model-broker";
import { MATERIAL_REMOVAL_TABLE, dropOrphanBlobs, importMaterialRemovals, quarantineRows } from "../src/services/material-removal.ts";

const FIRM = "b76r4-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
const JIA = usr("test-lawyer");
const YI = usr("bob");
const BING = usr("carol");
let A: TestKernel;
let B: TestKernel;
let C: TestKernel;
const kernels: TestKernel[] = [];

async function colleague(slug: string): Promise<TestKernel> {
  const ws = mkdtempSync(join(tmpdir(), `kwl-b76r4-${slug}-`));
  mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
  copyFileSync(join(A.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
  const kernel = await createKernel({
    dataDir: ws,
    firmSlug: FIRM,
    userSlug: slug,
    env: { ...process.env, ZR_MODEL_PROVIDER: "mock", ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ZR_INDEPENDENT_REVIEW: "off" },
  });
  const k: TestKernel = { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
  kernels.push(k);
  return k;
}

/** 甲电脑登记同事的设备（加成员时按设备包裹事项密钥）。 */
function knowDevice(on: TestKernel, of: TestKernel): void {
  const dev = of.kernel.db.get<any>(`SELECT * FROM devices WHERE member_id = ? AND status <> 'revoked'`, [of.kernel.identity.userId]);
  on.kernel.db.run(
    `INSERT OR IGNORE INTO devices (device_id, tenant_id, member_id, role, sign_pub_pem, enc_pub_pem, cert_json, status, key_epoch_at_issue) VALUES (?,?,?,?,?,?,?, 'active', 1)`,
    [dev.device_id, dev.tenant_id, dev.member_id, dev.role, dev.sign_pub_pem, dev.enc_pub_pem, dev.cert_json],
  );
}
const deviceOf = (k: TestKernel) => k.kernel.db.get<{ device_id: string }>(`SELECT device_id FROM devices WHERE member_id = ? AND status <> 'revoked'`, [k.kernel.identity.userId])!.device_id;

before(async () => {
  A = await makeKernel({}, FIRM);
  kernels.push(A);
  B = await colleague("bob");
  C = await colleague("carol");
  knowDevice(A, B);
  knowDevice(A, C);
});
after(async () => {
  __setMockScriptForTests(null);
  for (const k of kernels) await k.kernel.close().catch(() => {});
});

/** 一次“导出 → 摄取”。 */
async function pass(from: TestKernel, to: TestKernel, share: string): Promise<any> {
  await from.inv("sync.export", { share_dir: share });
  return to.inv("sync.import", { share_dir: share });
}

async function teamMatter(title: string, members: [string, string][]): Promise<string> {
  const { matter } = await A.inv("matters.create", { title, stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: { basis: "engagement_team", ref: `委托合同 ${title}` } });
  for (const [u, role] of members) await A.inv("matters.members.add", { matter_id: matter.matter_id, user_id: u, matter_role: role });
  return matter.matter_id as string;
}

type Copy = { registered: boolean; quarantined: boolean; reason: string | null; texts: number; canary: boolean; facts: number; blob: boolean };
function copyOn(k: TestKernel, doc: string, canary: string): Copy {
  const dv = k.kernel.db.get<{ quarantined_at: string | null; quarantine_reason: string | null; storage_uri: string }>(
    `SELECT quarantined_at, quarantine_reason, storage_uri FROM document_versions WHERE document_version_id = ?`,
    [doc],
  );
  const texts = k.kernel.db.all<{ content: string }>(`SELECT pt.content FROM parse_texts pt JOIN parse_versions pv ON pv.parse_version_id = pt.parse_version_id WHERE pv.document_version_id = ?`, [doc]);
  const facts = k.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM matter_facts WHERE document_version_id = ?`, [doc])!.n;
  const blob = dv?.storage_uri?.startsWith("blob://") ? existsSync(join(k.kernel.blobs.dir, ...dv.storage_uri.slice(7).split("/"))) : false;
  return { registered: !!dv, quarantined: !!dv?.quarantined_at, reason: dv?.quarantine_reason ?? null, texts: texts.length, canary: texts.some((t) => String(t.content).includes(canary)), facts, blob };
}
const removalConflicts = (k: TestKernel, mid: string) =>
  k.kernel.db.all<{ detail: string }>(`SELECT detail FROM sync_conflicts WHERE matter_id = ? AND kind = 'material_removal_invalid'`, [mid]).map((r) => JSON.parse(r.detail) as { document_version_id: string; why: string; by: string });

/** 在乙电脑上直接写一条据材料提取的事实（模拟乙电脑上的任务从这份材料里摘出的事实与引文）。 */
function factOnB(mid: string, doc: string, quote: string): string {
  const id = `fact_r4_${Math.random().toString(36).slice(2, 10)}`;
  B.kernel.db.run(
    `INSERT INTO matter_facts (fact_id, tenant_id, matter_id, run_id, seq, statement, kind, document_version_id, quote, anchor_status, status, created_at) VALUES (?,?,?,NULL,1,?,?,?,?,'located','proposed',?)`,
    [id, TID, mid, `材料载明：${quote}`, "claimed", doc, quote, new Date().toISOString()],
  );
  return id;
}

test("R4-04：共享文件夹上同事转发移除记录——移除方与同事都不记“冒名移除”告警", { timeout: 300_000 }, async () => {
  const share = mkdtempSync(join(tmpdir(), "kwl-b76r4-04-"));
  const mid = await teamMatter("R4-04 转发移除", [[YI, "editor"]]);
  const doc = (await importText(A.inv, mid, "错放.txt", "错放的材料 R4-04-CANARY")).document_version_id as string;
  await pass(A, B, share);
  await pass(B, A, share); // 乙电脑先出一段（建立乙的导出水位）
  assert.ok(B.kernel.db.get(`SELECT 1 AS x FROM document_versions WHERE document_version_id = ?`, [doc]), "乙电脑同步到了材料");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await A.inv("materials.remove", { document_version_id: doc })).removed, true);
  const imB = await pass(A, B, share);
  assert.ok(copyOn(B, doc, "R4-04-CANARY").quarantined, `乙电脑已按甲的移除处理：${JSON.stringify(imB).slice(0, 300)}`);
  // 乙电脑再出一段：甲的移除记录不由乙转发（乙收下的不是乙做的移除）
  const imA = await pass(B, A, share);
  const onA = removalConflicts(A, mid);
  console.log(`[R4-04] 甲摄取乙的段：originConflicts=${JSON.stringify(imA.originConflicts ?? []).slice(0, 300)}；甲电脑移除告警=${JSON.stringify(onA)}`);
  assert.equal(onA.length, 0, "移除方不应收到针对自己移除的“冒名”告警");
  assert.ok(!JSON.stringify(imA.originConflicts ?? []).includes("material_removal_rejected"), JSON.stringify(imA.originConflicts));
  // 再来回两轮：双方都没有移除告警，乙电脑只处理过一次
  await pass(A, B, share);
  await pass(B, A, share);
  assert.equal(removalConflicts(A, mid).length + removalConflicts(B, mid).length, 0);
  assert.equal(B.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'materials.removed_by_colleague' AND object_id = ?`, [doc])!.n, 1);
});

test("R4-02：律师移除后，同事尚未收到移除时发出的旧段（解析文字、事实、副本块）不再写回移除方电脑", { timeout: 300_000 }, async () => {
  const share = mkdtempSync(join(tmpdir(), "kwl-b76r4-02a-"));
  const mid = await teamMatter("R4-02 移除复活", [[YI, "editor"]]);
  await pass(A, B, share);
  await pass(B, A, share); // 乙的导出水位在甲导入材料之前
  await new Promise((r) => setTimeout(r, 20));
  const CANARY = "R4-RESURRECT-CANARY";
  const doc = (await importText(A.inv, mid, "错放的他案材料.txt", `他案材料 ${CANARY}`)).document_version_id as string;
  await pass(A, B, share); // 乙收到材料（登记、解析文字、副本块）
  factOnB(mid, doc, CANARY);
  const onB = copyOn(B, doc, CANARY);
  assert.ok(onB.canary && onB.blob && onB.facts === 1, `乙收到后：${JSON.stringify(onB)}`);
  assert.equal((await A.inv("materials.remove", { document_version_id: doc })).removed, true);
  const a1 = copyOn(A, doc, CANARY);
  assert.ok(a1.quarantined && a1.texts === 0 && !a1.blob, `甲移除后（本机）：${JSON.stringify(a1)}`);
  // 乙在收到移除之前照常出一段（共享文件夹介质导出不按来源过滤：甲的登记与解析文字随乙的段转发，另有乙电脑上的事实）
  const imA = await pass(B, A, share);
  const a2 = copyOn(A, doc, CANARY);
  console.log(`[R4-02] 甲摄取乙的旧段之后：${JSON.stringify(a2)}；originConflicts=${JSON.stringify(imA.originConflicts ?? []).slice(0, 300)}`);
  assert.equal(a2.texts, 0, "已移除材料的解析文字不应被同步写回移除方电脑");
  assert.equal(a2.canary, false);
  assert.equal(a2.facts, 0, "据已移除材料提取的事实不应被写回");
  assert.equal(a2.blob, false, "已移除材料的副本块不应被同步写回");
  assert.ok(a2.quarantined && a2.reason === "removed_by_lawyer", "登记仍标已移除");
  assert.ok(!JSON.stringify(imA.originConflicts ?? []).includes(`origin_conflict:document_versions/${doc}`), "转发回来的登记只差隔离标记：不记归属冲突");
  // 之后乙收到移除、再来回一轮：两边都干净
  await pass(A, B, share);
  await pass(B, A, share);
  for (const [who, k] of [["甲", A], ["乙", B]] as const) {
    const s = copyOn(k, doc, CANARY);
    assert.ok(s.quarantined && s.texts === 0 && s.facts === 0 && !s.blob, `${who}电脑：${JSON.stringify(s)}`);
  }
});

test("R4-02：因国家秘密标志隔离的材料同样不被同事的旧段写回；已隔离材料的解析文字与副本块不随导出发出", { timeout: 300_000 }, async () => {
  const share = mkdtempSync(join(tmpdir(), "kwl-b76r4-02b-"));
  const mid = await teamMatter("R4-02 国家秘密标志", [[YI, "editor"]]);
  await pass(A, B, share);
  await pass(B, A, share);
  await new Promise((r) => setTimeout(r, 20));
  const CANARY = "R4-SECRET-CANARY";
  const doc = (await importText(A.inv, mid, "带标志的文件.txt", `内部材料 ${CANARY}`)).document_version_id as string;
  await pass(A, B, share);
  assert.ok(copyOn(B, doc, CANARY).canary, "乙电脑同步到了解析文字");
  // 甲电脑按国家秘密标志隔离（与 materials.reparse 发现标志时同一处理）
  const row = A.kernel.db.get<{ document_version_id: string; matter_id: string; sha256: string }>(`SELECT document_version_id, matter_id, sha256 FROM document_versions WHERE document_version_id = ?`, [doc])!;
  const q = quarantineRows(A.kernel.db, row, "state_secret_marking");
  dropOrphanBlobs(A.kernel.db, A.kernel.blobs, q.storage);
  assert.ok(!copyOn(A, doc, CANARY).blob);
  await pass(B, A, share);
  const a2 = copyOn(A, doc, CANARY);
  console.log(`[R4-02 国家秘密标志] 甲摄取乙的旧段之后：${JSON.stringify(a2)}`);
  assert.ok(a2.quarantined && a2.reason === "state_secret_marking");
  assert.equal(a2.texts, 0, "隔离材料的解析文字不应被写回");
  assert.equal(a2.blob, false, "隔离材料的副本块不应被写回");

  // 导出一侧：乙电脑上这份材料已标隔离（例如跟随了来源电脑的隔离标记）而本机还留着解析文字与副本块——全量重发时不发出这些
  B.kernel.db.run(`UPDATE document_versions SET quarantined_at = ?, quarantine_reason = 'state_secret_marking' WHERE document_version_id = ?`, [new Date().toISOString(), doc]);
  assert.ok(copyOn(B, doc, CANARY).blob && copyOn(B, doc, CANARY).texts === 1, "前提：乙电脑上解析文字与副本块还在");
  B.kernel.db.run(`DELETE FROM sync_state WHERE matter_id = ?`, [mid]);
  const fresh = mkdtempSync(join(tmpdir(), "kwl-b76r4-02c-"));
  await B.inv("sync.export", { share_dir: fresh, matter_id: mid });
  const devB = deviceOf(B);
  const keys = getDeviceKeys(keysDirOf(join(B.dir, FIRM)));
  const rows: { t: string; row: any }[] = [];
  for (const c of scanSegments(fresh, TID).candidates) {
    const seg = parseSegment(c.content)!;
    if (seg.header.matter_id !== mid) continue;
    const k = B.kernel.db.get<{ wrapped_key: string }>(`SELECT wrapped_key FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`, [mid, seg.body.epoch, devB])!;
    rows.push(...openSegmentBody(seg, unwrapMatterKey(k.wrapped_key, keys.encPrivateKeyPem)));
  }
  assert.ok(rows.some((r) => r.t === "document_versions" && r.row.document_version_id === doc), "登记照常发出（带隔离标记）");
  const pvIds = B.kernel.db.all<{ parse_version_id: string }>(`SELECT parse_version_id FROM parse_versions WHERE document_version_id = ?`, [doc]).map((r) => r.parse_version_id);
  assert.equal(rows.filter((r) => (r.t === "parse_texts" || r.t === "parse_versions") && pvIds.includes(String(r.row.parse_version_id))).length, 0, "已隔离材料的解析版本与解析文字不发出");
  assert.ok(!rows.some((r) => r.t === "parse_texts" && String(r.row.content).includes(CANARY)));
  const sha = row.sha256;
  assert.equal(existsSync(join(fresh, TID, "blobs", mid, sha)), false, "已隔离材料的副本块不写进共享文件夹");
});

test("R4-08（D-355 待拍板的保守默认）：只有负责人或导入者的移除跨电脑生效；一起办的同事移除别人导入的只在自己电脑上移除；接收方同样核对", { timeout: 300_000 }, async () => {
  const share = mkdtempSync(join(tmpdir(), "kwl-b76r4-08-"));
  const mid = await teamMatter("R4-08 谁的移除能传播", [[YI, "editor"]]);
  const CANARY = "R4-08-CANARY";
  const docA = (await importText(A.inv, mid, "甲导入的合同.txt", `甲导入 ${CANARY}-A`)).document_version_id as string;
  const docA2 = (await importText(A.inv, mid, "甲导入的另一份.txt", `甲导入 ${CANARY}-A2`)).document_version_id as string;
  await pass(A, B, share);
  const docB = (await importText(B.inv, mid, "乙导入的对账单.txt", `乙导入 ${CANARY}-B`)).document_version_id as string;
  await pass(B, A, share);
  assert.ok(copyOn(A, docB, CANARY).blob && copyOn(B, docA, CANARY).blob, "两边都同步到了对方导入的材料");

  // 材料列表：能不能传播由内核给出（负责人对全部材料都能；一起办的同事只对自己导入的能）
  const listed = async (k: TestKernel) => new Map<string, any>((await k.inv("matters.get", { matter_id: mid })).documents.map((d: any) => [d.document_version_id, d]));

  // 乙移除甲导入的：只在乙电脑上移除，不写移除记录
  const r1 = await B.inv("materials.remove", { document_version_id: docA });
  assert.equal(r1.removed, true);
  const bLocal = copyOn(B, docA, CANARY);
  assert.ok(bLocal.quarantined && bLocal.texts === 0 && !bLocal.blob, `乙电脑本机已移除：${JSON.stringify(bLocal)}`);
  assert.equal(B.kernel.db.get(`SELECT 1 AS x FROM ${MATERIAL_REMOVAL_TABLE} WHERE document_version_id = ?`, [docA]), undefined, "不写移除记录（不传播）");
  await pass(B, A, share);
  await pass(A, B, share);
  const aKept = copyOn(A, docA, CANARY);
  assert.ok(!aKept.quarantined && aKept.canary && aKept.blob, `甲（导入者、负责人）电脑上的副本保留：${JSON.stringify(aKept)}`);
  const bStill = copyOn(B, docA, CANARY);
  assert.ok(bStill.quarantined && bStill.texts === 0 && !bStill.blob, `乙电脑上不因甲的段复活：${JSON.stringify(bStill)}`);
  assert.equal(r1.shared_with_team, false);
  assert.match(r1.note, /只从你这台电脑移除/);

  // 乙移除自己导入的：照常传播
  const r2 = await B.inv("materials.remove", { document_version_id: docB });
  assert.equal(r2.shared_with_team, true);
  assert.match(r2.note, /同事电脑上的副本会在他们下次同步时一并移除/);
  await pass(B, A, share);
  const aGone = copyOn(A, docB, CANARY);
  assert.ok(aGone.quarantined && aGone.texts === 0 && !aGone.blob, `乙移除自己导入的，甲电脑上同样移除：${JSON.stringify(aGone)}`);

  // 接收方核对：改过的乙客户端直接写一条“乙移除甲导入的”记录——甲电脑不收、记同步告警，副本保留
  B.kernel.db.run(`INSERT INTO ${MATERIAL_REMOVAL_TABLE} (document_version_id, matter_id, removed_by, removed_at, reason) VALUES (?,?,?,?, 'removed_by_lawyer')`, [docA2, mid, YI, new Date().toISOString()]);
  await pass(B, A, share);
  const forged = removalConflicts(A, mid);
  console.log(`[R4-08] 甲电脑的移除告警：${JSON.stringify(forged.map((x) => [x.document_version_id === docA2 ? "乙移除甲导入的" : x.document_version_id, x.why]))}`);
  assert.ok(forged.some((x) => x.document_version_id === docA2 && x.by === YI && /负责人或导入/.test(x.why)), JSON.stringify(forged));
  const a2Kept = copyOn(A, docA2, CANARY);
  assert.ok(!a2Kept.quarantined && a2Kept.canary && a2Kept.blob, `甲电脑上的副本保留：${JSON.stringify(a2Kept)}`);

  // 材料列表：能不能传播由内核给出，界面据此写确认文案（不靠界面猜）
  const onA = await listed(A);
  const onB = await listed(B);
  assert.equal(onA.get(docA2).uploaded_by, JIA);
  assert.equal(onB.get(docB).uploaded_by, YI);
  assert.deepEqual([onA.get(docA2).removal_reaches_team, onA.get(docB).removal_reaches_team], [true, true], "负责人移除哪份都传播");
  assert.deepEqual([onB.get(docA2).removal_reaches_team, onB.get(docB).removal_reaches_team], [false, true], "一起办的同事只有自己导入的能传播");
});

test("R4-08：材料的导入者不随同步改——转发者（改过的客户端）把别人导入的材料改成“自己导入的”再移除，不生效", { timeout: 300_000 }, async () => {
  const share = mkdtempSync(join(tmpdir(), "kwl-b76r4-08u-"));
  const mid = await teamMatter("R4-08 导入者不随同步改", [[YI, "editor"]]);
  const tpl = (await importText(A.inv, mid, "模板.txt", "模板")).document_version_id as string;
  await pass(A, B, share);
  // 乙电脑的真实设备钥与事项密钥：模拟改过的乙客户端直接封段
  const devB = deviceOf(B);
  const keys = getDeviceKeys(keysDirOf(join(B.dir, FIRM)));
  const cert = B.kernel.db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [devB])!.cert_json;
  const k = B.kernel.db.get<{ epoch: number; wrapped_key: string }>(`SELECT epoch, wrapped_key FROM matter_keys WHERE matter_id = ? AND wrapped_for = ? ORDER BY epoch DESC LIMIT 1`, [mid, devB])!;
  const matterKey = unwrapMatterKey(k.wrapped_key, keys.encPrivateKeyPem);
  const send = (tag: string, lamport: number, rows: { t: string; pk: string; row: Record<string, unknown> }[]) => {
    const at = new Date().toISOString();
    const sid = `seg_${devB}_${Date.now().toString(36)}_${tag}`;
    const sealed = sealSegment({
      header: { segment_id: sid, device_id: devB, matter_id: mid, from_lamport: lamport, to_lamport: lamport, key_epoch: k.epoch, event_count: rows.length, created_at: at, device_cert_json: cert },
      keyRows: [],
      rows: rows.map((r) => ({ ...r, src_device: devB, src_lamport: lamport })),
      matterKey,
      signer: keys.signPrivateKeyPem,
    });
    writeSegment(share, TID, devB, sid, sealed);
  };
  // 一份经乙转发到甲电脑的材料（登记写着甲导入；甲电脑上这一行的来源是乙）
  const base = A.kernel.db.get<Record<string, unknown>>(`SELECT * FROM document_versions WHERE document_version_id = ?`, [tpl])!;
  const docX = `docv_r4_fwd_${Math.random().toString(36).slice(2, 10)}`;
  const row = { ...base, document_version_id: docX, sha256: "a".repeat(64), storage_uri: `blob://${mid}/${"a".repeat(64)}`, uploaded_by: JIA, quarantined_at: null, quarantine_reason: null, rel_path: null, supersedes: null };
  send("fwd1", 50, [{ t: "document_versions", pk: docX, row }]);
  assert.equal((await A.inv("sync.import", { share_dir: share })).segmentsApplied, 1);
  assert.equal(A.kernel.db.get<{ uploaded_by: string }>(`SELECT uploaded_by FROM document_versions WHERE document_version_id = ?`, [docX])?.uploaded_by, JIA);
  // 改过的乙客户端：同一行改成“乙导入的”（较新的序号），同段带一条乙的移除
  send("fwd2", 60, [
    { t: "document_versions", pk: docX, row: { ...row, uploaded_by: YI } },
    { t: MATERIAL_REMOVAL_TABLE, pk: docX, row: { document_version_id: docX, matter_id: mid, removed_by: YI, removed_at: new Date().toISOString(), reason: "removed_by_lawyer" } },
  ]);
  await A.inv("sync.import", { share_dir: share });
  const after = A.kernel.db.get<{ uploaded_by: string; quarantined_at: string | null }>(`SELECT uploaded_by, quarantined_at FROM document_versions WHERE document_version_id = ?`, [docX])!;
  console.log(`[R4-08 导入者] 甲电脑上：${JSON.stringify(after)}`);
  assert.equal(after.uploaded_by, JIA, "导入者不随同步改");
  assert.equal(after.quarantined_at, null, "冒充导入者的移除不生效");
  assert.ok(removalConflicts(A, mid).some((x) => x.document_version_id === docX && /负责人或导入/.test(x.why)));
});

test("R4-07：同事电脑收到移除时正在用它的任务，之后产出的成果也标“依据材料已被移除”；同事电脑在移除之后才发来的成果同样标", { timeout: 300_000 }, async () => {
  const share = mkdtempSync(join(tmpdir(), "kwl-b76r4-07-"));
  const mid = await teamMatter("R4-07 进行中的任务", [[YI, "editor"]]);
  const mid7 = (await importText(A.inv, mid, "进行中用的合同.txt", DEMO_CONTRACT)).document_version_id as string;
  const late7 = (await importText(A.inv, mid, "移除后才到的成果所依据的合同.txt", `${DEMO_CONTRACT}\n（第二份）`)).document_version_id as string;
  await pass(A, B, share);
  assert.equal((await A.inv("materials.remove", { document_version_id: mid7 })).removed, true);
  assert.equal((await A.inv("materials.remove", { document_version_id: late7 })).removed, true);
  const removalRow = A.kernel.db.get<Record<string, unknown>>(`SELECT * FROM ${MATERIAL_REMOVAL_TABLE} WHERE document_version_id = ?`, [mid7])!;
  const devA = deviceOf(A);
  const marked = (k: TestKernel, runId: string) =>
    k.kernel.db
      .all<{ artifact_version_id: string; open_items: string }>(`SELECT artifact_version_id, open_items FROM artifact_versions WHERE run_id = ?`, [runId])
      .map((a) => ({ id: a.artifact_version_id, removed: (JSON.parse(a.open_items) as any[]).filter((x) => x.kind === "quarantined_source" && x.reason === "removed_by_lawyer").length }));

  // 一、乙电脑上的任务读完材料、正在等模型时收到甲的移除（与 sync-engine 摄取同一个处理函数）
  let fired = false;
  __setMockScriptForTests(() => {
    if (fired) return null;
    fired = true;
    const got = importMaterialRemovals({ db: B.kernel.db, keyctx: { signer: B.kernel.signer }, tenantId: TID }, mid, [{ t: MATERIAL_REMOVAL_TABLE, pk: mid7, src_device: devA, src_lamport: 1, row: removalRow }], {
      segMember: JIA,
      segDevice: devA,
      warnings: [],
    });
    dropOrphanBlobs(B.kernel.db, B.kernel.blobs, got.storage);
    return null;
  });
  let d1;
  try {
    d1 = await runScenario(B.inv, mid, "s1.contract_review", { document_version_ids: [mid7] }, 180_000);
  } finally {
    __setMockScriptForTests(null);
  }
  assert.ok(fired, "任务进行中收到了移除");
  assert.ok(copyOn(B, mid7, "示例").quarantined, "乙电脑上的材料已按移除处理");
  const m1 = marked(B, d1.run.run_id);
  console.log(`[R4-07 一] 乙电脑任务 ${d1.run.status}，成果标记：${JSON.stringify(m1)}`);
  assert.ok(m1.length > 0, `任务产出了成果：${JSON.stringify(d1.run).slice(0, 300)}`);
  assert.ok(m1.every((a) => a.removed === 1), "收到移除之后才产出的成果也标“依据材料已被移除”（只标一次）");

  // 二、乙电脑在收到移除之前用另一份已被甲移除的材料完成任务，成果随段到甲电脑：甲电脑上标“依据材料已被移除”
  const d2 = await runScenario(B.inv, mid, "s1.contract_review", { document_version_ids: [late7] }, 180_000);
  assert.ok(marked(B, d2.run.run_id).length > 0 && marked(B, d2.run.run_id).every((a) => a.removed === 0), "乙电脑上（还没收到移除）成果不标");
  await pass(B, A, share);
  const m2 = marked(A, d2.run.run_id);
  console.log(`[R4-07 二] 甲电脑收到乙的成果：${JSON.stringify(m2)}`);
  assert.ok(m2.length > 0 && m2.every((a) => a.removed === 1), `移除之后才到的同事成果在甲电脑上标出：${JSON.stringify(m2)}`);
  // 之后乙收到移除：乙电脑上那几份同样标出（只标一次）
  await pass(A, B, share);
  assert.ok(marked(B, d2.run.run_id).every((a) => a.removed === 1));
  assert.ok(marked(B, d1.run.run_id).every((a) => a.removed === 1), "已标过的不重复标");
});

test("R4-10：第三台电脑还没有这份材料的登记——同段其它改动照常应用，这一条移除记下，登记到了再生效", { timeout: 300_000 }, async () => {
  const init = mkdtempSync(join(tmpdir(), "kwl-b76r4-10i-"));
  const shareX = mkdtempSync(join(tmpdir(), "kwl-b76r4-10x-"));
  const shareY = mkdtempSync(join(tmpdir(), "kwl-b76r4-10y-"));
  const mid = await teamMatter("R4-10 登记后到", [
    [YI, "editor"],
    [BING, "editor"],
  ]);
  await A.inv("sync.export", { share_dir: init, matter_id: mid });
  await B.inv("sync.import", { share_dir: init });
  await C.inv("sync.import", { share_dir: init });
  assert.ok(C.kernel.db.get(`SELECT 1 AS x FROM matters WHERE matter_id = ?`, [mid]), "丙电脑有了这个事项");
  const CANARY = "R4-10-CANARY";
  const docR = (await importText(B.inv, mid, "乙导入后又移除的.txt", `乙导入 ${CANARY}`)).document_version_id as string;
  await B.inv("sync.export", { share_dir: shareX, matter_id: mid }); // 登记在这一段
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await B.inv("materials.remove", { document_version_id: docR })).removed, true);
  assert.ok(B.kernel.db.get(`SELECT 1 AS x FROM ${MATERIAL_REMOVAL_TABLE} WHERE document_version_id = ?`, [docR]), "乙是导入者：写了移除记录");
  const other = (await importText(B.inv, mid, "同段的另一份.txt", "同段里别的改动")).document_version_id as string;
  await B.inv("sync.export", { share_dir: shareY, matter_id: mid }); // 移除记录与另一份材料在这一段

  // 丙先拿到后一段（例如加入较晚、前一段还没到）
  const r1 = await C.inv("sync.import", { share_dir: shareY });
  console.log(`[R4-10] 丙先摄取后一段：applied=${r1.segmentsApplied} skipped=${r1.segmentsSkipped} originConflicts=${JSON.stringify(r1.originConflicts ?? []).slice(0, 300)}`);
  assert.equal(r1.segmentsApplied, 1, `整段不延后：${JSON.stringify(r1.dispositions)}`);
  assert.ok(C.kernel.db.get(`SELECT 1 AS x FROM document_versions WHERE document_version_id = ?`, [other]), "同段的其它改动照常应用");
  assert.equal(C.kernel.db.get(`SELECT 1 AS x FROM document_versions WHERE document_version_id = ?`, [docR]), undefined, "前提：丙电脑还没有那份材料的登记");
  assert.equal(C.kernel.db.get<{ removed_by: string }>(`SELECT removed_by FROM material_removals_pending WHERE document_version_id = ?`, [docR])?.removed_by, YI, "这一条移除记下等登记");
  // 登记后到：移除生效（解析文字、副本块不留）
  const r2 = await C.inv("sync.import", { share_dir: shareX });
  assert.equal(r2.segmentsApplied, 1, JSON.stringify(r2.dispositions));
  const c = copyOn(C, docR, CANARY);
  console.log(`[R4-10] 登记到了之后丙电脑：${JSON.stringify(c)}`);
  assert.ok(c.registered && c.quarantined && c.reason === "removed_by_lawyer", JSON.stringify(c));
  assert.equal(c.texts, 0);
  assert.equal(c.blob, false);
  assert.equal(C.kernel.db.get<{ removed_by: string }>(`SELECT removed_by FROM ${MATERIAL_REMOVAL_TABLE} WHERE document_version_id = ?`, [docR])?.removed_by, YI);
  assert.equal(C.kernel.db.get<{ actor_id: string }>(`SELECT actor_id FROM audit_events WHERE action = 'materials.removed_by_colleague' AND object_id = ?`, [docR])?.actor_id, YI);
  assert.equal(removalConflicts(C, mid).length, 0);
  assert.equal(C.kernel.db.get(`SELECT 1 AS x FROM material_removals_pending WHERE document_version_id = ?`, [docR]), undefined, "生效后等待行删掉");
});

test("R4-11：案卷文件夹再导入时，律师移除过的文件不说成“国家秘密标志”；国家秘密标志的照旧", { timeout: 120_000 }, async () => {
  const { matter } = await A.inv("matters.create", { title: "R4-11 文件夹再导入", stance: "原告", consent_status: "not_required" });
  const mid = matter.matter_id as string;
  const root = mkdtempSync(join(tmpdir(), "kwl-b76r4-11-"));
  writeFileSync(join(root, "错放的.txt"), "律师移除的那份");
  writeFileSync(join(root, "带标志的.txt"), "按国家秘密标志隔离的那份");
  await A.inv("materials.link_folder", { matter_id: mid, path: root });
  const docs = (await A.inv("matters.get", { matter_id: mid })).documents as any[];
  const removed = docs.find((d) => d.rel_path === "错放的.txt");
  const secret = A.kernel.db.get<{ document_version_id: string; matter_id: string; sha256: string }>(`SELECT document_version_id, matter_id, sha256 FROM document_versions WHERE matter_id = ? AND rel_path = ?`, [mid, "带标志的.txt"])!;
  await A.inv("materials.remove", { document_version_id: removed.document_version_id });
  quarantineRows(A.kernel.db, secret, "state_secret_marking");
  const s = await A.inv("materials.sync_folder", { matter_id: mid });
  const reason = (rel: string) => String(s.skipped.find((x: any) => x.rel_path === rel)?.reason ?? "");
  console.log(`[R4-11] 跳过原因：${JSON.stringify(s.skipped)}`);
  assert.equal(s.added + s.updated, 0);
  assert.match(reason("错放的.txt"), /此前已从本事项移除/);
  assert.doesNotMatch(reason("错放的.txt"), /国家秘密/);
  assert.match(reason("带标志的.txt"), /国家秘密标志/);
});

test("附：由成果转入的材料与成果共用一个副本块——移除这份材料不删成果的文件", { timeout: 120_000 }, async () => {
  const { matter } = await A.inv("matters.create", { title: "成果转入的材料", stance: "原告", consent_status: "not_required" });
  const mid = matter.matter_id as string;
  const doc = (await importText(A.inv, mid, "修改后.txt", "第一轮修改后的文本")).document_version_id as string;
  const dv = A.kernel.db.get<{ storage_uri: string; sha256: string }>(`SELECT storage_uri, sha256 FROM document_versions WHERE document_version_id = ?`, [doc])!;
  // 与 materials.from_artifact 相同：成果字节没变时材料与成果是同一个块（blobs.put 按内容命名）
  A.kernel.db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, created_by) VALUES (?,?,?,NULL,'r4_shared',1,'internal','draft','修改后.txt',?,?,?)`,
    [`art_r4_shared_${Date.now()}`, TID, mid, dv.sha256, dv.storage_uri, JIA],
  );
  await A.inv("materials.remove", { document_version_id: doc });
  assert.equal(existsSync(join(A.kernel.blobs.dir, ...dv.storage_uri.slice(7).split("/"))), true, "成果的文件还在");
});

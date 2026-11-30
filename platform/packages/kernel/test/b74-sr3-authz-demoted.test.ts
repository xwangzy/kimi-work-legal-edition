/**
 * 第 74 批（V48）安全审查第三轮 SR3-P2-1：曾能写、后被改为“只看”的成员，可把授权记录的时刻与链头倒填到降级之前，
 * 签出一条“已取得”的授权；事项还没有授权记录时它即成为当前授权，各台电脑的出站闸门放行（authorization-sync.ts writerAtRecording）。
 *
 * 修法：导入时除“记录时（作者自报的链头）能写”外，再要求“按本机当前成员链，作者此刻仍是能写的在册成员”，否则不收（记同步告警）；已收下的不回溯。
 *
 * 两台律所根电脑 + 真实控制面与共享中继：乙 负责人（建事项，不记授权）、甲 一起办。
 *   D1（SR 描述的倒填）：乙把甲改为只看；甲（改过的客户端、还没收到降级）按降级之前的链头、把记录时刻写在降级之前签一条“已取得”——乙不收、告警写明，闸门不放开。
 *      修前：决定甲现角色的降级事件写于记录时刻之后，按“过时的成员链”判断放过，乙电脑闸门放开。
 *   D2 对照：甲被改回一起办后，同样的链头、此刻签的记录收下，闸门放开。
 *   D3 不回溯：已收下的记录在甲再次被改为只看之后仍是当前授权（只管导入）；甲此后再签的不收。
 *   D4 经同步（中继）同样不收：甲电脑上记下的授权在乙电脑上按当前成员链判断。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-sr3-authz-secret-0123456789abcdef";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { canonicalJson, signSyncWith } from "@zr-legal/keys";
import { TEAM_BASIS, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel, kapMatterPolicy } from "../src/index.ts";
import { getDeviceKeys, keysDirOf, type KernelKeyContext } from "../src/devices.ts";
import { chainView } from "../src/member-log.ts";
import { AUTH_RECORD_V, applyCurrentAuthorization, importAuthorizationRows } from "../src/services/authorization-sync.ts";

const FIRM = "b74sr3z-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
const dev = (s: string) => `dev_${FIRM}_${s}`;
type K = { kernel: Awaited<ReturnType<typeof createKernel>>; dir: string; inv: (m: string, p?: any) => Promise<any> };
let cloud: CloudCp;
let yi: TestKernel;
let jia: K;
const JIA = usr("jia");
let M = "";
const FULL_JSON = JSON.stringify({ engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" });

before(async () => {
  cloud = await startCloudCp({ tenant: TID });
  const env = { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" };
  yi = await makeKernel(env, FIRM);
  await yi.inv("control_plane.sync");
  const ws = mkdtempSync(join(tmpdir(), "kwl-b74sr3z-jia-"));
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
  M = (await yi.inv("matters.create", { title: "降级成员倒填授权的买卖合同纠纷", stance: "原告", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id;
  await yi.inv("matters.members.add", { matter_id: M, user_id: JIA, matter_role: "editor" });
  await syncAll();
});
after(async () => {
  await jia?.kernel.close().catch(() => {});
  await yi?.kernel.close();
  await cloud?.close();
});

async function syncAll(): Promise<void> {
  for (let i = 0; i < 2; i++) for (const k of [yi, jia]) await k.inv("relay.sync");
}
const gateOpen = (k: K | TestKernel) => kapMatterPolicy(k.kernel.db, M).basisComplete;
const recordsOn = (k: K | TestKernel) => k.kernel.db.all<{ record_id: string; recorded_by: string }>(`SELECT record_id, recorded_by FROM matter_ai_authorizations WHERE matter_id = ? ORDER BY rowid`, [M]);

/** 测试用的密钥上下文（同 b74-authz-sync）。 */
function keyctxOf(k: K | TestKernel, slug: string): KernelKeyContext {
  const db = k.kernel.db;
  const firm = db.get<{ root_public_key_pem: string; recovery_public_key_pem: string }>(`SELECT root_public_key_pem, recovery_public_key_pem FROM firm_identity`)!;
  const d = db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [dev(slug)])!;
  const keysDir = keysDirOf(k.kernel.config.workspaceDir);
  const keys = getDeviceKeys(keysDir);
  const cert = JSON.parse(d.cert_json);
  return { signer: k.kernel.signer, firm: { rootPublicKeyPem: firm.root_public_key_pem, recoveryPublicKeyPem: firm.recovery_public_key_pem }, keysDir, device: { deviceId: dev(slug), memberId: cert.memberId, cert, keys, signer: keys.signPrivateKeyPem as never } } as unknown as KernelKeyContext;
}
/** 甲电脑（改过的客户端）按它本机此刻的链头、任意记录时刻签一条“已取得”的授权记录（载荷格式同 authorization-sync.ts）。 */
function craftOnJia(at: string, ref: string): Record<string, unknown> {
  const keys = getDeviceKeys(keysDirOf(jia.kernel.config.workspaceDir));
  const certJson = jia.kernel.db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [dev("jia")])!.cert_json;
  const heads = [...chainView({ db: jia.kernel.db, keyctx: keyctxOf(jia, "jia"), tenantId: TID }, M).heads].sort();
  const snap = { consent_status: "agreed", basis: FULL_JSON, basis_source: "engagement_terms", basis_ref: ref, basis_notice_version: "sp-2026-11" };
  const row = { record_id: `aua_${randomUUID()}`, matter_id: M, tenant_id: TID, ...snap, recorded_by: JIA, recorded_at: at, author_device: dev("jia"), author_cert: certJson, chain_heads: canonicalJson(heads) };
  const payload = canonicalJson({ v: AUTH_RECORD_V, tenant: TID, matter_id: M, record_id: row.record_id, ...snap, recorded_by: JIA, recorded_at: at, author_device: row.author_device, heads });
  return { ...row, author_sig: signSyncWith(keys.signPrivateKeyPem, new TextEncoder().encode(payload)) };
}
function importOnYi(rows: Record<string, unknown>[]): { applied: number; warnings: string[] } {
  const warnings: string[] = [];
  const r = yi.kernel.db.tx(() => importAuthorizationRows({ db: yi.kernel.db, keyctx: keyctxOf(yi, "test-lawyer"), tenantId: TID }, M, rows, { warnings }));
  return { applied: r.applied, warnings };
}

let backdated: Record<string, unknown> | null = null;

test("D1（SR3-P2-1 倒填）：被改为只看的成员把链头与时刻倒填到降级之前签“已取得”——不收、记告警、闸门不放开", { timeout: 300_000 }, async () => {
  assert.equal(recordsOn(yi).length, 0, "事项还没有任何授权记录（倒填的记录会直接成为当前授权）");
  assert.equal(gateOpen(yi), false);
  const before = new Date(Date.now() - 60_000).toISOString();
  // 乙把甲改为只看；甲还没收到（他的链头停在降级之前）
  await yi.inv("matters.members.add", { matter_id: M, user_id: JIA, matter_role: "viewer" });
  backdated = craftOnJia(before, "倒填的出处（降级之前）第 1 条");
  const r = importOnYi([backdated]);
  assert.equal(r.applied, 0, r.warnings.join("；"));
  assert.ok(r.warnings.some((w) => /^ai_authorization_rejected:.*现在已不是这个事项能写的成员/.test(w)), r.warnings.join("；"));
  assert.equal(gateOpen(yi), false, "闸门不放开");
  assert.equal(recordsOn(yi).length, 0);
});

test("D2 对照：改回一起办后，同一链头、此刻签的记录收下，闸门放开", { timeout: 300_000 }, async () => {
  await yi.inv("matters.members.add", { matter_id: M, user_id: JIA, matter_role: "editor" });
  const ok = importOnYi([craftOnJia(new Date().toISOString(), "委托代理合同（验收用虚构案例）第 9 条")]);
  assert.equal(ok.applied, 1, ok.warnings.join("；"));
  assert.equal(gateOpen(yi), true);
});

test("D3 不回溯：再次改为只看后，已收下的记录仍是当前授权；他此后再签的不收", { timeout: 300_000 }, async () => {
  await yi.inv("matters.members.add", { matter_id: M, user_id: JIA, matter_role: "viewer" });
  yi.kernel.db.tx(() => applyCurrentAuthorization(yi.kernel.db, M));
  assert.equal(recordsOn(yi).length, 1);
  assert.equal(gateOpen(yi), true, "已收下的不回溯");
  const late = importOnYi([craftOnJia(new Date().toISOString(), "降级之后又签的出处 第 2 条")]);
  assert.equal(late.applied, 0);
  assert.ok(late.warnings.some((w) => /现在已不是这个事项能写的成员/.test(w)));
});

test("D4 经同步（中继）同样不收：甲电脑上记下的授权，乙电脑按当前成员链判断（甲此刻只看）", { timeout: 300_000 }, async () => {
  // 乙撤回（四项改回待确认），之后甲电脑（还没收到降级）记一条“已取得”
  await yi.inv("matters.update", { matter_id: M, patch: { basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "pending" } } });
  assert.equal(gateOpen(yi), false);
  const jiaBefore = recordsOn(yi).filter((r) => r.recorded_by === JIA).length;
  // 甲本机：他的链上自己仍是一起办（降级还没同步过来），本机照常写出记录
  await jia.inv("matters.update", { matter_id: M, patch: { basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "separate_consent", basis_ref: "降级后在旧链上记的同意（邮件）" } });
  const mine = jia.kernel.db.all<{ basis_ref: string }>(`SELECT basis_ref FROM matter_ai_authorizations WHERE matter_id = ? AND recorded_by = ?`, [M, JIA]);
  assert.ok(mine.some((r) => r.basis_ref === "降级后在旧链上记的同意（邮件）"), "甲电脑写出了记录");
  for (const k of [jia, yi, jia, yi]) await k.inv("relay.sync");
  assert.equal(recordsOn(yi).filter((r) => r.recorded_by === JIA).length, jiaBefore, "乙没有收下甲降级之后的记录");
  assert.equal(gateOpen(yi), false, "乙电脑闸门不放开");
});

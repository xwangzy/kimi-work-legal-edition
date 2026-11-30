/**
 * 第 74 批（V48）修复 FX5：团队共享事项的客户授权随同步（真实端到端验收 A·P2-1，迁移 0089，services/authorization-sync.ts）。
 *
 * 三台律所根电脑 + 真实控制面与共享中继（HTTP 服务），全程经内核方法：
 *   乙 负责人（建事项，不记授权）、甲 一起办、丁 只看。
 *   修前（11-28 四台实测）：甲记录客户授权后，乙、丁仍是“尚未记录”；乙的事项行一到，甲自己也被改回待记录。
 *   修后：甲记录 → 乙、丁电脑 basis_state valid、记录人是甲、出站闸门（宿主事项策略同一函数）放开；乙改标题后甲不被改回；
 *   乙撤回（四项改回待确认）→ 甲、丁随之待确认（最新一条为准）。
 *   负向：只看成员签的记录、改过字段的记录、没有出处却称已记录的、没有四项的、将来时刻的、别的事项的，一律不收、闸门不放开；
 *   个人事项不写记录、不出段。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-authz-sync-secret-0123456789abcdef";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { canonicalJson, signSyncWith } from "@zr-legal/keys";
import { TEAM_BASIS, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel } from "../src/index.ts";
import { getDeviceKeys, keysDirOf, type KernelKeyContext } from "../src/devices.ts";
import { chainView } from "../src/member-log.ts";
import { kapMatterPolicy } from "../src/index.ts";
import { AUTH_RECORD_V, importAuthorizationRows, validateSnapshot } from "../src/services/authorization-sync.ts";
import { writeRosterCache } from "../src/services/team-roster.ts";

const FIRM = "b74z-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
const dev = (s: string) => `dev_${FIRM}_${s}`;
type K = { kernel: Awaited<ReturnType<typeof createKernel>>; dir: string; inv: (m: string, p?: any) => Promise<any> };
let cloud: CloudCp;
let yi: TestKernel;
let jia: K;
let ding: K;
const JIA = usr("jia");
const DING = usr("ding");
let M = "";
const FULL = { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" };
const FULL_JSON = JSON.stringify(FULL);
const REF = "委托代理合同（验收用虚构案例）第 9 条";

before(async () => {
  cloud = await startCloudCp({ tenant: TID });
  const env = { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" };
  yi = await makeKernel(env, FIRM);
  await yi.inv("control_plane.sync");
  const second = async (slug: string): Promise<K> => {
    const ws = mkdtempSync(join(tmpdir(), `kwl-b74z-${slug}-`));
    mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
    copyFileSync(join(yi.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
    const { LAWDB_FIXTURE } = await import("./helpers.ts");
    const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: slug, env: { ...process.env, ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ZR_INDEPENDENT_REVIEW: "off", ...env } });
    return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
  };
  jia = await second("jia");
  ding = await second("ding");
  for (const k of [jia, ding, yi, jia, ding]) await k.inv("control_plane.sync");
  const body = { max_mode: "default", auto_preauthorizations: [], fetch_allowlist_extra: [], l3a_standard_model: "deny", share_relay: "allow" };
  const { draft } = await yi.inv("firm_policy.create_draft", { kind: "policy", body });
  await yi.inv("firm_policy.sign", { draft_id: draft.draft_id, expected_digest: draft.digest });
  await yi.inv("firm_policy.publish", { draft_id: draft.draft_id });
  await cloud.feed.refresh();
  for (const k of [yi, jia, ding]) await k.inv("control_plane.sync");
  // 乙建团队共享事项（不记客户授权）；甲一起办、丁只看
  M = (await yi.inv("matters.create", { title: "授权同步的买卖合同纠纷", stance: "原告", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id;
  await yi.inv("matters.members.add", { matter_id: M, user_id: JIA, matter_role: "editor" });
  await yi.inv("matters.members.add", { matter_id: M, user_id: DING, matter_role: "viewer" });
  await syncAll();
  // 同事名单（记录人按名单显示姓名，D9 personNameOf）
  for (const k of [yi, jia, ding])
    writeRosterCache(join(k.dir, FIRM, "keys"), TID, [
      { user_id: usr("test-lawyer"), member_slug: "test-lawyer", name: "许清和", role: "admin", status: "active", seat: true },
      { user_id: JIA, member_slug: "jia", name: "陈予安", role: "lawyer", status: "active", seat: true },
      { user_id: DING, member_slug: "ding", name: "林知远", role: "lawyer", status: "active", seat: true },
    ]);
});
after(async () => {
  for (const k of [jia, ding]) await k?.kernel.close().catch(() => {});
  await yi?.kernel.close();
  await cloud?.close();
});

async function syncAll(): Promise<void> {
  for (let i = 0; i < 2; i++) for (const k of [yi, jia, ding]) await k.inv("relay.sync");
}
const stateOf = async (k: K | TestKernel) => (await k.inv("matters.get", { matter_id: M })).matter as { basis_state: string; basis_recorded_by: string | null; basis_source: string | null; basis_ref: string | null; authorization_history: { basis_ref: string; recorded_by: string | null }[] };
const gateOpen = (k: K | TestKernel) => kapMatterPolicy(k.kernel.db, M).basisComplete;
const records = (k: K | TestKernel) => k.kernel.db.all<{ record_id: string; recorded_by: string; basis_source: string | null }>(`SELECT record_id, recorded_by, basis_source FROM matter_ai_authorizations WHERE matter_id = ? ORDER BY rowid`, [M]);

test("一起办成员记录客户授权 → 负责人与只看成员电脑即为已记录（记录人是他）、闸门放开；负责人改事项不把它改回", { timeout: 300_000 }, async () => {
  assert.equal((await stateOf(yi)).basis_state, "pending");
  assert.equal(gateOpen(yi), false);
  await jia.inv("matters.update", { matter_id: M, patch: { basis: FULL, basis_source: "engagement_terms", basis_ref: REF } });
  assert.equal((await stateOf(jia)).basis_state, "valid");
  assert.equal(records(jia).length, 1, "甲电脑写了一条签名的授权记录");
  await syncAll();
  for (const k of [yi, ding]) {
    const m = await stateOf(k);
    assert.equal(m.basis_state, "valid", "同事记录的授权在负责人、只看成员电脑上同样有效");
    assert.equal(m.basis_source, "engagement_terms");
    assert.equal(m.basis_ref, REF);
    assert.equal(m.basis_recorded_by, "陈予安", "显示记录人");
    assert.equal(m.authorization_history[0]?.basis_ref, REF);
    assert.equal(m.authorization_history.filter((h) => h.basis_ref === REF).length, 1, "同一次记录在历史里只出现一次");
    assert.equal(gateOpen(k), true, "出站闸门（宿主事项策略同一函数）按核验过的记录放开");
  }
  assert.equal(records(yi)[0]?.recorded_by, JIA);
  // 列表里的“授权记录”总览同样是甲记录
  const listed = (await yi.inv("matters.list", {})).matters.find((m: any) => m.matter_id === M);
  assert.equal(listed.basis_state, "valid");
  assert.ok(listed.basis_recorded_at);
  assert.equal(listed.basis_recorded_by, "陈予安");
  // 乙改标题（事项行出段）：甲电脑上的授权不被乙的事项行改回
  await yi.inv("matters.update", { matter_id: M, patch: { title: "授权同步的买卖合同纠纷（改）" } });
  await syncAll();
  assert.equal((await jia.inv("matters.get", { matter_id: M })).matter.title, "授权同步的买卖合同纠纷（改）");
  assert.equal((await stateOf(jia)).basis_state, "valid", "负责人的事项行不再覆盖授权五列");
  assert.equal(gateOpen(jia), true);
});

test("负责人撤回（四项改回待确认）→ 同事电脑随之待确认：最新一条为准", { timeout: 300_000 }, async () => {
  await yi.inv("matters.update", { matter_id: M, patch: { basis: { ...FULL, subprocessor: "pending" } } });
  assert.equal((await stateOf(yi)).basis_state, "pending");
  await syncAll();
  for (const k of [jia, ding]) {
    assert.equal((await stateOf(k)).basis_state, "pending", "撤回同样随同步");
    assert.equal(gateOpen(k), false);
  }
  // 甲重新记录 → 三台再次有效
  await jia.inv("matters.update", { matter_id: M, patch: { basis: FULL, basis_source: "separate_consent", basis_ref: "2026-11-20 客户书面同意（邮件）" } });
  await syncAll();
  for (const k of [yi, jia, ding]) assert.equal((await stateOf(k)).basis_state, "valid");
  assert.equal(records(yi).length, records(jia).length, "两台电脑收下的授权记录一致");
});

/** 测试用的密钥上下文（导入函数与成员链只用到其中的律所根公钥、本机设备）。同 b74-sr-share-basis。 */
function keyctxOf(k: K | TestKernel, slug: string): KernelKeyContext {
  const db = k.kernel.db;
  const firm = db.get<{ root_public_key_pem: string; recovery_public_key_pem: string }>(`SELECT root_public_key_pem, recovery_public_key_pem FROM firm_identity`)!;
  const d = db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [dev(slug)])!;
  const keysDir = keysDirOf(k.kernel.config.workspaceDir);
  const keys = getDeviceKeys(keysDir);
  const cert = JSON.parse(d.cert_json);
  return { signer: k.kernel.signer, firm: { rootPublicKeyPem: firm.root_public_key_pem, recoveryPublicKeyPem: firm.recovery_public_key_pem }, keysDir, device: { deviceId: dev(slug), memberId: cert.memberId, cert, keys, signer: keys.signPrivateKeyPem as never } } as unknown as KernelKeyContext;
}
/** 在某台电脑上签一条授权记录（任意快照、记录人与时刻；载荷格式同 authorization-sync.ts）。 */
function craft(k: K, slug: string, o: { snap?: Record<string, unknown>; at?: string; mid?: string; by?: string }): Record<string, unknown> {
  const keys = getDeviceKeys(keysDirOf(k.kernel.config.workspaceDir));
  const certJson = k.kernel.db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [dev(slug)])!.cert_json;
  const heads = [...chainView({ db: k.kernel.db, keyctx: keyctxOf(k, slug), tenantId: TID }, o.mid ?? M).heads].sort();
  const snap = { consent_status: "agreed", basis: FULL_JSON, basis_source: "engagement_terms", basis_ref: "伪造的出处 第 1 条", basis_notice_version: "sp-2026-11", ...(o.snap ?? {}) };
  const row = { record_id: `aua_${randomUUID()}`, matter_id: o.mid ?? M, tenant_id: TID, ...snap, recorded_by: o.by ?? usr(slug), recorded_at: o.at ?? new Date().toISOString(), author_device: dev(slug), author_cert: certJson, chain_heads: canonicalJson(heads) };
  const payload = canonicalJson({ v: AUTH_RECORD_V, tenant: TID, matter_id: row.matter_id, record_id: row.record_id, ...snap, recorded_by: row.recorded_by, recorded_at: row.recorded_at, author_device: row.author_device, heads });
  return { ...row, author_sig: signSyncWith(keys.signPrivateKeyPem, new TextEncoder().encode(payload)) };
}
function importOnYi(rows: Record<string, unknown>[]): { applied: number; warnings: string[] } {
  const warnings: string[] = [];
  const r = yi.kernel.db.tx(() => importAuthorizationRows({ db: yi.kernel.db, keyctx: keyctxOf(yi, "test-lawyer"), tenantId: TID }, M, rows, { warnings }));
  return { applied: r.applied, warnings };
}

test("负向：只看成员签的、改过字段的、冒名的、没有出处的、没有四项的、将来时刻的、别的事项的记录都不收，闸门不放开", { timeout: 300_000 }, async () => {
  // 先让乙撤回，乙电脑待确认
  await yi.inv("matters.update", { matter_id: M, patch: { basis: { ...FULL, subprocessor: "pending" } } });
  assert.equal(gateOpen(yi), false);
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ["只看成员签的", craft(ding, "ding", {}), /能写的成员/],
    ["改过出处", { ...craft(jia, "jia", {}), basis_ref: "改过的出处" }, /签名核验不通过/],
    ["冒名（甲的电脑写乙记录）", craft(jia, "jia", { by: usr("test-lawyer") }), /证书核验不通过/],
    ["称已记录却没有出处", craft(jia, "jia", { snap: { basis_ref: null } }), /出处/],
    ["没有四项（最早期写法）", craft(jia, "jia", { snap: { basis: null } }), /四项/],
    ["同意状态与四项不一致", craft(jia, "jia", { snap: { basis: JSON.stringify({ ...FULL, personal_info: "pending" }) } }), /不一致/],
    ["当事人拒绝", craft(jia, "jia", { snap: { consent_status: "refused" } }), /不一致/],
    ["将来时刻", craft(jia, "jia", { at: new Date(Date.now() + 60 * 60_000).toISOString() }), /将来|晚于本机时间/],
    ["别的事项", craft(jia, "jia", { mid: "mat_other" }), /事项或租户不符/],
  ];
  for (const [name, row, why] of cases) {
    const r = importOnYi([row]);
    assert.equal(r.applied, 0, `${name}：不收`);
    assert.ok(r.warnings.some((w) => why.test(w)), `${name}：${r.warnings.join("；")}`);
    assert.equal(gateOpen(yi), false, `${name}：闸门不放开`);
  }
  assert.equal((await stateOf(yi)).basis_state, "pending");
  // 对照：甲签的合规记录收下、放开（同一函数）
  const ok = importOnYi([craft(jia, "jia", { snap: { basis_ref: REF } })]);
  assert.equal(ok.applied, 1, ok.warnings.join("；"));
  assert.equal(gateOpen(yi), true);
});

test("个人事项不写授权记录；快照合规的纯函数口径", { timeout: 120_000 }, async () => {
  const P = (await yi.inv("matters.create", { title: "个人事项", stance: "原告", basis: FULL, basis_source: "engagement_terms", basis_ref: REF })).matter.matter_id;
  assert.equal(yi.kernel.db.all(`SELECT 1 AS x FROM matter_ai_authorizations WHERE matter_id = ?`, [P]).length, 0);
  assert.equal(validateSnapshot({ consent_status: "agreed", basis: FULL_JSON, basis_source: "engagement_terms", basis_ref: REF, basis_notice_version: "sp-2026-11" }), null);
  assert.equal(validateSnapshot({ consent_status: "pending", basis: JSON.stringify({ ...FULL, subprocessor: "pending" }), basis_source: null, basis_ref: null, basis_notice_version: null }), null, "撤回（没有依据类型）合规");
  assert.match(String(validateSnapshot({ consent_status: "agreed", basis: FULL_JSON, basis_source: "engagement_terms", basis_ref: "  ", basis_notice_version: "sp-2026-11" })), /出处/);
  assert.match(String(validateSnapshot({ consent_status: "agreed", basis: JSON.stringify({ ...FULL, engagement: "not_applicable" }), basis_source: null, basis_ref: null, basis_notice_version: null })), /不适用/);
  assert.match(String(validateSnapshot({ consent_status: "pending", basis: JSON.stringify({ ...FULL, subprocessor: "pending" }), basis_source: null, basis_ref: REF, basis_notice_version: null })), /出处或清单版本/);
});

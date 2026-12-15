/**
 * 第 74 批（V48）安全审查第二轮（09b，SR2-P2-5）的回归：“已发出”只由负责人或可签发成员登记（D-327），同事电脑导入时核登记人当时的角色与成果受众（FX3）。
 *
 * 四台律所根电脑 + 真实控制面与共享中继，全程经内核方法：乙 负责人、甲 一起办、丙 一起办 · 可签发、丁 只看。
 * 正常路径：丙签发并登记已发出 → 全员“已发送（丙）”；登记载荷带链头。
 * 攻击路径：
 *  D1 丁（只看）、甲（一起办）用正常客户端登记已发出 → 403（只看：viewer_read_only；一起办：issuer_required），成果状态不变；
 *  D2 丁用改过的客户端（本机把自己改成可签发）登记已发出 → 同事电脑不推进（仍是已签发），记同步告警 actor_role_at_signing:viewer；
 *  D3 丙用改过的客户端给“内部稿”登记已发出（本机临时改了受众）→ 同事电脑按本机的成果行（内部稿）不计入，记同步告警 audience。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-sr2-delivery-secret-0123456789";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { TEAM_BASIS, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel } from "../src/index.ts";

const FIRM = "b74sd-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
type K = { kernel: Awaited<ReturnType<typeof createKernel>>; dir: string; inv: (m: string, p?: any) => Promise<any> };
let cloud: CloudCp;
let yi: TestKernel;
let jia: K;
let bing: K;
let ding: K;
const YI = usr("test-lawyer");
const JIA = usr("jia");
const BING = usr("bing");
const DING = usr("ding");
let M = "";

before(async () => {
  cloud = await startCloudCp({ tenant: TID, relayChain: false });
  const env = { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" };
  yi = await makeKernel(env, FIRM);
  await yi.inv("control_plane.sync");
  const second = async (slug: string): Promise<K> => {
    const ws = mkdtempSync(join(tmpdir(), `kwl-b74sd-${slug}-`));
    mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
    copyFileSync(join(yi.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
    const { LAWDB_FIXTURE } = await import("./helpers.ts");
    const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: slug, env: { ...process.env, ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ZR_INDEPENDENT_REVIEW: "off", ...env } });
    return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
  };
  jia = await second("jia");
  bing = await second("bing");
  ding = await second("ding");
  for (const k of [jia, bing, ding, yi, jia, bing, ding]) await k.inv("control_plane.sync");
  const body = { max_mode: "default", auto_preauthorizations: [], fetch_allowlist_extra: [], l3a_standard_model: "deny", share_relay: "allow" };
  const { draft } = await yi.inv("firm_policy.create_draft", { kind: "policy", body });
  await yi.inv("firm_policy.sign", { draft_id: draft.draft_id, expected_digest: draft.digest });
  await yi.inv("firm_policy.publish", { draft_id: draft.draft_id });
  await cloud.feed.refresh();
  for (const k of [yi, jia, bing, ding]) await k.inv("control_plane.sync");
  M = (await yi.inv("matters.create", { title: "已发出登记资格的买卖合同纠纷", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id;
  await yi.inv("matters.members.add", { matter_id: M, user_id: JIA, matter_role: "editor" });
  await yi.inv("matters.members.add", { matter_id: M, user_id: BING, matter_role: "issuer" });
  await yi.inv("matters.members.add", { matter_id: M, user_id: DING, matter_role: "viewer" });
  for (let i = 0; i < 2; i++) await cycle();
});
after(async () => {
  for (const k of [jia, bing, ding]) await k?.kernel.close().catch(() => {});
  await yi?.kernel.close();
  await cloud?.close();
});

const ALL = () => [yi, jia, bing, ding] as const;
async function cycle(order: readonly (K | TestKernel)[] = ALL()): Promise<void> {
  for (const k of order) await k.inv("relay.sync");
}
const statusOf = (k: K | TestKernel, aid: string) => k.kernel.db.get<{ status: string }>(`SELECT status FROM artifact_versions WHERE artifact_version_id = ?`, [aid])?.status ?? null;
const flowOf = async (k: K | TestKernel, aid: string) => (await k.inv("review.completeness", { artifact_version_id: aid })).review_flow;
const conflicts = (k: K | TestKernel) => k.kernel.db.all<{ detail: string }>(`SELECT detail FROM sync_conflicts WHERE matter_id = ? AND kind = 'review_invalid'`, [M]).map((r) => r.detail).join("\n");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** 甲出一份成果（客户版或内部稿），走同一条同步与签发路径。 */
function artifact(k: K, audience: "client" | "internal", kind = "client_letter"): { artifact_version_id: string; sha256: string } {
  const bytes = Buffer.from(`致客户函（${audience}·${randomUUID()}）\n\n经审查，合同第三条约定的交付期限已届满。\n`, "utf8");
  const put = k.kernel.blobs.put(bytes, M);
  const id = `av_${randomUUID()}`;
  const lineage = `doc:sr2-${randomUUID().slice(0, 8)}`;
  const version = k.kernel.db.get<{ v: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS v FROM artifact_versions WHERE matter_id = ? AND kind = ? AND audience = ?`, [M, kind, audience])!.v;
  k.kernel.db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
     VALUES (?,?,?,NULL,?,?,?,'draft',?,?,?,'[]','{}',?,?)`,
    [id, TID, M, kind, version, audience, `致客户函-${audience}-${version}.md`, put.sha256 ?? sha(bytes), put.storage_uri, JIA, lineage],
  );
  return { artifact_version_id: id, sha256: put.sha256 ?? sha(bytes) };
}
/** 甲交给丙、丙签发 → 全员已签发。 */
async function approved(audience: "client" | "internal", kind?: string) {
  const a = artifact(jia, audience, kind);
  await jia.inv("review.submit", { artifact_version_id: a.artifact_version_id, assignee: BING });
  await cycle([jia, bing]);
  await bing.inv("review.approve", { artifact_version_id: a.artifact_version_id, decision: "approved", expected_sha256: a.sha256, checklist: { reviewed_open_items: true } });
  await cycle([bing, jia, yi, ding]);
  for (const k of ALL()) assert.equal(statusOf(k, a.artifact_version_id), "approved", `全员已签发：${k.kernel.identity.userId}`);
  return a;
}

test("正常路径：可签发成员登记已发出 → 全员“已发送（丙）”；登记载荷带链头", { timeout: 300_000 }, async () => {
  const a = await approved("client");
  const sent = await bing.inv("deliveries.create", { artifact_version_id: a.artifact_version_id, action: "external_send" });
  assert.equal(sent.status, "issued");
  const row = bing.kernel.db.get<{ signed_payload: string }>(`SELECT signed_payload FROM deliveries WHERE delivery_id = ?`, [sent.delivery_id])!;
  assert.ok(Array.isArray(JSON.parse(row.signed_payload).chain_heads) && JSON.parse(row.signed_payload).chain_heads.length > 0, "登记载荷带链头");
  await cycle([bing, jia, yi, ding]);
  for (const k of ALL()) assert.equal(statusOf(k, a.artifact_version_id), "issued");
  assert.equal((await flowOf(yi, a.artifact_version_id)).sent_by.user_id, BING);
  // 负责人同样可以登记（另一份）
  const b = await approved("client");
  assert.equal((await yi.inv("deliveries.create", { artifact_version_id: b.artifact_version_id, action: "external_send" })).status, "issued");
});

test("D1：只看、一起办用正常客户端登记已发出 → 403，状态不变；下载照常", { timeout: 300_000 }, async () => {
  const a = await approved("client");
  await assert.rejects(ding.inv("deliveries.create", { artifact_version_id: a.artifact_version_id, action: "external_send" }), (e: any) => e.code === "forbidden" && e.detail?.reason === "viewer_read_only", "只看");
  await assert.rejects(jia.inv("deliveries.create", { artifact_version_id: a.artifact_version_id, action: "external_send" }), (e: any) => e.code === "forbidden" && e.detail?.reason === "issuer_required" && /负责人或可签发/.test(e.message), "一起办");
  for (const k of [ding, jia]) assert.equal(statusOf(k, a.artifact_version_id), "approved");
  assert.equal(ding.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM deliveries WHERE artifact_version_id = ?`, [a.artifact_version_id])!.n, 0, "没有登记");
  assert.ok((await ding.inv("deliveries.create", { artifact_version_id: a.artifact_version_id, action: "download" })).delivery_id, "只看照样可以下载（不同步、不改状态）");
});

test("D2：只看成员用改过的客户端登记已发出 → 同事电脑不推进（仍是已签发），记同步告警", { timeout: 300_000 }, async () => {
  const a = await approved("client");
  // 改过的客户端：丁把本机的事项角色改成可签发再登记（链上他是只看）
  ding.kernel.db.run(`UPDATE matter_members SET matter_role = 'issuer' WHERE matter_id = ? AND user_id = ?`, [M, DING]);
  const sent = await ding.inv("deliveries.create", { artifact_version_id: a.artifact_version_id, action: "external_send" });
  ding.kernel.db.run(`UPDATE matter_members SET matter_role = 'viewer' WHERE matter_id = ? AND user_id = ?`, [M, DING]);
  assert.ok(sent.delivery_id);
  assert.equal(statusOf(ding, a.artifact_version_id), "approved", "丁本机按链推算：他登记的不算");
  await cycle([ding, yi, jia, bing]);
  for (const k of [yi, jia, bing]) {
    assert.ok(k.kernel.db.get(`SELECT 1 AS x FROM deliveries WHERE delivery_id = ?`, [sent.delivery_id]), "登记到了同事电脑");
    assert.equal(statusOf(k, a.artifact_version_id), "approved", "只看登记的“已发出”不推进");
    const f = await flowOf(k, a.artifact_version_id);
    assert.equal(f.sent_by, null);
    assert.ok(conflicts(k).includes(`"kind":"delivery","ref":"${sent.delivery_id}","why":"actor_role_at_signing:viewer"`), `记同步告警：${conflicts(k)}`);
  }
});

test("D3：可签发成员用改过的客户端给内部稿登记已发出 → 同事电脑按本机的成果行（内部稿）不计入，记同步告警", { timeout: 300_000 }, async () => {
  const a = await approved("internal", "sr2_internal_memo");
  await assert.rejects(bing.inv("deliveries.create", { artifact_version_id: a.artifact_version_id, action: "external_send" }), (e: any) => e.code === "forbidden", "正常客户端：内部稿不得外发");
  // 改过的客户端：丙本机临时把受众改成客户版再登记
  bing.kernel.db.run(`UPDATE artifact_versions SET audience = 'client' WHERE artifact_version_id = ?`, [a.artifact_version_id]);
  const sent = await bing.inv("deliveries.create", { artifact_version_id: a.artifact_version_id, action: "external_send", audience: "client" });
  bing.kernel.db.run(`UPDATE artifact_versions SET audience = 'internal' WHERE artifact_version_id = ?`, [a.artifact_version_id]);
  await cycle([bing, yi, jia]);
  for (const k of [yi, jia]) {
    assert.ok(k.kernel.db.get(`SELECT 1 AS x FROM deliveries WHERE delivery_id = ?`, [sent.delivery_id]), "登记到了同事电脑");
    assert.equal(k.kernel.db.get<{ audience: string }>(`SELECT audience FROM artifact_versions WHERE artifact_version_id = ?`, [a.artifact_version_id])!.audience, "internal");
    assert.equal(statusOf(k, a.artifact_version_id), "approved", "内部稿的“已发出”不计入");
    assert.ok(conflicts(k).includes(`"kind":"delivery","ref":"${sent.delivery_id}","why":"audience"`), `记同步告警：${conflicts(k)}`);
  }
});

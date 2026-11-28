/**
 * 第 74 批（V48）安全审查第二轮（09b，SR2-P3-3 / SR2-P3-2）的回归（FX3）。
 *
 * 四台律所根电脑 + 真实控制面与共享中继，全程经内核方法：乙 负责人、甲 一起办、丙 一起办 · 可签发、丁 只看。
 * Q1（SR2-P3-3）甲用改过的客户端写一条序号 = 安全整数上限的复核事件：同事电脑导入即拒收；甲自己的下一条提交照常从 1 起、同事电脑照常“待复核”（原来被顶到上限、全组推不动）；
 *    再写一条序号跳出 1000 以上的提交（作者有资格、签名有效）：同事电脑不计入（seq_jump，记同步告警），丙照常签发、全员已签发。
 * Q2（SR2-P3-2）甲把材料用途的时刻写成明天（改本机时钟或改过的客户端）：同事电脑导入即拒收；负责人之后改的用途在同事电脑上照常生效（原来被“明天”一直压着）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-sr2-reviewseq-secret-0123456789";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { canonicalJson, SoftwareSigner } from "@zr-legal/keys";
import { TEAM_BASIS, importText, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel } from "../src/index.ts";
import { getDeviceKeys } from "../src/devices.ts";
import { REVIEW_EVENT_V, REVIEW_SEQ_STEP_MAX, headsNow, type FlowDeps } from "../src/services/review-flow.ts";

const FIRM = "b74sq-firm";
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
  cloud = await startCloudCp({ tenant: TID });
  const env = { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" };
  yi = await makeKernel(env, FIRM);
  await yi.inv("control_plane.sync");
  const second = async (slug: string): Promise<K> => {
    const ws = mkdtempSync(join(tmpdir(), `kwl-b74sq-${slug}-`));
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
  M = (await yi.inv("matters.create", { title: "复核序号与可改记录时刻的买卖合同纠纷", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id;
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


/** 甲的电脑（改过的客户端）：按任意序号直接签一条“提交给丙”的复核事件写进本机库（随下一段同步出去）。 */
function forgeSubmit(a: { artifact_version_id: string; sha256: string }, seq: number): string {
  const db = jia.kernel.db;
  const dev = db.get<{ device_id: string; cert_json: string }>(`SELECT device_id, cert_json FROM devices WHERE member_id = ? AND role <> 'node' AND status = 'active' ORDER BY rowid DESC LIMIT 1`, [JIA])!;
  const root = db.get<{ root_public_key_pem: string }>(`SELECT root_public_key_pem FROM firm_identity WHERE tenant_id = ?`, [TID])!;
  const signer = new SoftwareSigner(getDeviceKeys(join(jia.dir, FIRM, "keys")).signPrivateKeyPem);
  const deps = { db, tenantId: TID, keyctx: { device: { deviceId: dev.device_id, memberId: JIA, cert: JSON.parse(dev.cert_json), signer }, firm: { rootPublicKeyPem: root.root_public_key_pem } } } as unknown as FlowDeps;
  const at = new Date().toISOString();
  const p = { v: REVIEW_EVENT_V, tenant: TID, matter_id: M, artifact_version_id: a.artifact_version_id, artifact_sha256: a.sha256, kind: "submit", author: JIA, author_device: dev.device_id, assignee: BING, note: null, seq, at, heads: headsNow(deps, M) };
  const payload = canonicalJson(p);
  const id = sha(Buffer.from(payload, "utf8"));
  const signature = signer.signSync(new TextEncoder().encode(`${REVIEW_EVENT_V}\n${id}`));
  db.run(
    `INSERT INTO artifact_review_events (event_id, tenant_id, matter_id, artifact_version_id, artifact_sha256, kind, author_id, author_device, assignee_id, note, seq, at, payload, signature, author_cert, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, TID, M, a.artifact_version_id, a.sha256, "submit", JIA, dev.device_id, BING, null, seq, at, payload, signature, dev.cert_json, at],
  );
  return id;
}
const eventCount = (k: K | TestKernel, aid: string) => k.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM artifact_review_events WHERE artifact_version_id = ?`, [aid])!.n;

test("Q1（SR2-P3-3）：序号顶到安全整数上限的事件导入即拒收、不抬高下一条序号；跳出 1000 以上的不计入；流程照常推进到已签发", { timeout: 300_000 }, async () => {
  const a = artifact(jia, "client");
  await cycle([jia, yi, bing]);
  // 改过的客户端：先写一条序号 = 安全整数上限的提交
  forgeSubmit(a, Number.MAX_SAFE_INTEGER);
  await cycle([jia, yi, bing]);
  for (const k of [yi, bing]) assert.equal(eventCount(k, a.artifact_version_id), 0, "同事电脑导入即拒收");
  // 甲照常提交：序号从 1 起（原来是上限 + 1、不是安全整数，被所有同事拒收）
  await jia.inv("review.submit", { artifact_version_id: a.artifact_version_id, assignee: BING });
  const seqs = jia.kernel.db.all<{ seq: number }>(`SELECT seq FROM artifact_review_events WHERE artifact_version_id = ? ORDER BY seq`, [a.artifact_version_id]).map((r) => r.seq);
  assert.deepEqual(seqs, [1, Number.MAX_SAFE_INTEGER], "下一条序号不被顶上去");
  await cycle([jia, yi, bing]);
  for (const k of [yi, bing]) assert.equal(statusOf(k, a.artifact_version_id), "pending_review", "全组照常待复核");
  // 再写一条序号跳出 1000 以上的提交（作者有资格、签名有效）：同事电脑不计入，记同步告警
  const jump = forgeSubmit(a, 1 + REVIEW_SEQ_STEP_MAX + 500);
  await cycle([jia, yi, bing]);
  for (const k of [yi, bing]) {
    assert.equal(eventCount(k, a.artifact_version_id), 2, "跳号的事件落库（签名有效），推算时不计入");
    assert.ok(conflicts(k).includes(`"kind":"event","ref":"${jump}","why":"seq_jump"`), `记同步告警：${conflicts(k)}`);
  }
  // 丙照常签发：签发的复核序号接着有效记录（2），全员已签发
  await bing.inv("review.approve", { artifact_version_id: a.artifact_version_id, decision: "approved", expected_sha256: a.sha256, checklist: { reviewed_open_items: true } });
  const ap = bing.kernel.db.get<{ signed_payload: string }>(`SELECT signed_payload FROM approvals WHERE artifact_version_id = ?`, [a.artifact_version_id])!;
  assert.equal(JSON.parse(ap.signed_payload).review_seq, 2);
  await cycle([bing, jia, yi, ding]);
  for (const k of ALL()) assert.equal(statusOf(k, a.artifact_version_id), "approved", `全员已签发：${k.kernel.identity.userId}`);
});

test("Q2（SR2-P3-2）：材料用途的时刻写成明天——同事电脑导入即拒收；负责人之后改的用途照常生效", { timeout: 300_000 }, async () => {
  const doc = await importText(jia.inv, M, "证据目录.txt", "一、买卖合同；二、催告函。");
  await cycle([jia, yi, bing]);
  await jia.inv("materials.set_role", { document_version_id: doc.document_version_id, role: "ours" });
  // 改过的客户端（或本机时钟快了一天）：把时刻写成明天
  jia.kernel.db.run(`UPDATE document_roles SET set_at = ? WHERE document_version_id = ?`, [new Date(Date.now() + 86_400_000).toISOString(), doc.document_version_id]);
  await cycle([jia, bing]);
  const roleOn = (k: K | TestKernel) => k.kernel.db.get<{ role: string | null }>(`SELECT role FROM document_roles WHERE document_version_id = ?`, [doc.document_version_id])?.role ?? null;
  assert.equal(roleOn(bing), null, "时刻在本机时钟 5 分钟之后：拒收");
  // 负责人改用途 → 丙电脑照常生效（原来被“明天”的那条一直压着）
  await yi.inv("materials.set_role", { document_version_id: doc.document_version_id, role: "theirs" });
  await cycle([yi, jia, bing]);
  assert.equal(roleOn(bing), "theirs", "负责人后改的用途生效");
  // 正常的时钟偏差（快 1 分钟）照收
  const doc2 = await importText(jia.inv, M, "补充证据.txt", "三、送货单。");
  await cycle([jia, bing]);
  await jia.inv("materials.set_role", { document_version_id: doc2.document_version_id, role: "ours" });
  jia.kernel.db.run(`UPDATE document_roles SET set_at = ? WHERE document_version_id = ?`, [new Date(Date.now() + 60_000).toISOString(), doc2.document_version_id]);
  await cycle([jia, bing]);
  assert.equal(bing.kernel.db.get<{ role: string }>(`SELECT role FROM document_roles WHERE document_version_id = ?`, [doc2.document_version_id])?.role, "ours");
});

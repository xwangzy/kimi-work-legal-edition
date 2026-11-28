/**
 * 第 74 批（V48）安全修复 FX2：独立安全审查 09 号文件 SR-P3-4、SR-P3-5 转回归。
 *
 * 一、SR-P3-5：新的团队共享必须带共享依据——matters.create 带 collab_scope:"team"、matters.update 由只有我改为团队共享，缺依据 400 share_basis_required，
 *     什么都不建、不改；依据不合规照旧 422；存量团队事项（没有依据）照常改别的字段、照常补记，“谁能看到”没变时照旧“没有变化”。
 * 二、SR-P3-4（共享文件夹两台内核、直接喂导入函数）：
 *   ① 记录时刻晚于本机时间 5 分钟以上拒收；5 分钟以内的收下，但“当前依据”按 min(记录时刻, 本机收下时刻)——自报的将来时刻盖不过之后记下的依据；
 *   ② 记录的电脑在记录时刻之前已停用 → 拒收；
 *   ③ 记录人须在记录时刻是在册负责人（按链头的因果过去）：在职的共同负责人收；链头本机还没有的先不收（share_basis_pending）；
 *      被改为非负责人之后再签（带新链头）拒收；拿着过时的链头在被改之后签的拒收；没有链头的第一版按此刻角色（已不是负责人即拒收——修前“曾在册”也收）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-sr-share-basis-secret-0123456789abcdef";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, signSyncWith } from "@zr-legal/keys";
import { TEAM_BASIS, makeKernel, type TestKernel } from "./helpers.ts";
import type { Kernel } from "../src/index.ts";
import { getDeviceKeys, keysDirOf, type KernelKeyContext } from "../src/devices.ts";
import { chainView } from "../src/member-log.ts";
import { importShareBasisRows, SHARE_BASIS_FUTURE_SKEW_MS, SHARE_BASIS_V1, SHARE_BASIS_V2 } from "../src/services/share-basis.ts";

const kernels: Kernel[] = [];
after(async () => {
  for (const k of kernels) await k.close().catch(() => {});
});

const required = (e: any) => {
  assert.equal(e?.code, "share_basis_required", `${e?.code}：${e?.message}`);
  assert.equal(e?.httpStatus, 400);
  assert.equal(e?.detail?.reason, "share_basis_required");
  assert.match(e.message, /共享依据/);
  return true;
};

// ───────────────────────── 一、SR-P3-5 ─────────────────────────

test("SR-P3-5：新建团队共享 / 只有我改为团队共享缺依据 → 400 share_basis_required（什么都不建、不改）；存量团队事项不受影响", async () => {
  const tk = await makeKernel({}, "b74srsb-a");
  kernels.push(tk.kernel);
  const n = () => tk.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM matters`)!.n;
  const before = n();
  await assert.rejects(tk.inv("matters.create", { title: "缺依据的团队事项", stance: "原告", consent_status: "not_required", collab_scope: "team" }), required);
  await assert.rejects(tk.inv("matters.create", { title: "依据为空", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: null }), required);
  assert.equal(n(), before, "整件不建");
  // 依据不合规：照旧 422 validation（不是 share_basis_required）
  await assert.rejects(tk.inv("matters.create", { title: "其他没写说明", stance: "原告", collab_scope: "team", share_basis: { basis: "other" } }), (e: any) => e?.code === "validation" && /说明/.test(e.message));
  // 带依据：照常建
  const ok = (await tk.inv("matters.create", { title: "带依据的团队事项", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter;
  assert.equal(ok.collab_scope, "team");
  assert.equal((await tk.inv("matters.get", { matter_id: ok.matter_id })).matter.share_basis.basis, "engagement_team");
  // 只有我 → 团队共享：缺依据拒绝、事项仍是只有我；带依据照常转
  const solo = (await tk.inv("matters.create", { title: "只有我", stance: "原告", consent_status: "not_required" })).matter;
  await assert.rejects(tk.inv("matters.update", { matter_id: solo.matter_id, patch: { collab_scope: "team" } }), required);
  await assert.rejects(tk.inv("matters.update", { matter_id: solo.matter_id, patch: { collab_scope: "team", title: "顺带改名" } }), required);
  const still = (await tk.inv("matters.get", { matter_id: solo.matter_id })).matter;
  assert.deepEqual([still.collab_scope, still.title], ["personal", "只有我"], "一并不改");
  const up = await tk.inv("matters.update", { matter_id: solo.matter_id, patch: { collab_scope: "team", share_basis: { basis: "client_consent", ref: "2026-11-28 客户邮件" } } });
  assert.equal(up.matter.collab_scope, "team");
  assert.equal(up.share_basis.basis, "client_consent");
  // 存量团队事项（第 73 批建的，没有依据）：改别的字段、“谁能看到”没变、补记都照常
  const old = (await tk.inv("matters.create", { title: "第 73 批的团队事项", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter;
  tk.kernel.db.run(`DELETE FROM matter_share_basis WHERE matter_id = ?`, [old.matter_id]);
  assert.equal((await tk.inv("matters.get", { matter_id: old.matter_id })).matter.share_basis, null);
  assert.equal((await tk.inv("matters.update", { matter_id: old.matter_id, patch: { title: "第 73 批的团队事项（改名）" } })).matter.title, "第 73 批的团队事项（改名）");
  assert.match((await tk.inv("matters.update", { matter_id: old.matter_id, patch: { collab_scope: "team" } })).note, /没有变化/);
  assert.match((await tk.inv("matters.share_basis.set", { matter_id: old.matter_id, share_basis: { basis: "engagement_team" } })).lawyer_note, /已记下共享依据/);
});

// ───────────────────────── 二、SR-P3-4 ─────────────────────────

const FF = "b74srsb-f";
let fA: TestKernel;
let fB: TestKernel;
let share: string;
const usr = (s: string) => `usr_${FF}_${s}`;
const dev = (s: string) => `dev_${FF}_${s}`;

async function second(first: TestKernel, firm: string, slug: string): Promise<TestKernel> {
  const ws = mkdtempSync(join(tmpdir(), `kwl-b74srsb-${slug}-`));
  mkdirSync(join(ws, firm, "keys"), { recursive: true });
  copyFileSync(join(first.dir, firm, "keys", "firm-root.json"), join(ws, firm, "keys", "firm-root.json"));
  const { createKernel } = await import("../src/index.ts");
  const kernel = await createKernel({ dataDir: ws, firmSlug: firm, userSlug: slug, env: { ...process.env, ZR_MODEL_PROVIDER: "mock" } });
  kernels.push(kernel);
  return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
}
const xA = async () => {
  await fA.inv("sync.export", { share_dir: share });
  return fB.inv("sync.import", { share_dir: share });
};
const xB = async () => {
  await fB.inv("sync.export", { share_dir: share });
  return fA.inv("sync.import", { share_dir: share });
};
/** 测试用的密钥上下文（导入函数与成员链只用到其中的律所根公钥、本机设备与密钥目录）。 */
function keyctxOf(tk: TestKernel, slug: string): KernelKeyContext {
  const db = tk.kernel.db;
  const firm = db.get<{ root_public_key_pem: string; recovery_public_key_pem: string }>(`SELECT root_public_key_pem, recovery_public_key_pem FROM firm_identity`)!;
  const d = db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [dev(slug)])!;
  const keysDir = keysDirOf(tk.kernel.config.workspaceDir);
  const k = getDeviceKeys(keysDir);
  const cert = JSON.parse(d.cert_json);
  return { signer: tk.kernel.signer, firm: { rootPublicKeyPem: firm.root_public_key_pem, recoveryPublicKeyPem: firm.recovery_public_key_pem }, keysDir, device: { deviceId: dev(slug), memberId: cert.memberId, cert, keys: k, signer: k.signPrivateKeyPem as never } } as unknown as KernelKeyContext;
}
/** 乙电脑上签一条依据行（任意记录时刻与链头；heads = null 为第一版载荷）。载荷格式同 share-basis.ts。 */
function craft(o: { mid: string; at: string; heads: string[] | null; basis?: string; ref?: string | null }): Record<string, unknown> {
  const k = getDeviceKeys(keysDirOf(fB.kernel.config.workspaceDir));
  const certJson = fB.kernel.db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [dev("bob")])!.cert_json;
  const heads = o.heads === null ? null : [...o.heads].sort();
  const row = { record_id: `shb_${randomUUID()}`, matter_id: o.mid, tenant_id: fB.kernel.identity.tenantId, basis: o.basis ?? "client_consent", note: null, ref: o.ref ?? null, recorded_by: usr("bob"), recorded_at: o.at, author_device: dev("bob"), author_cert: certJson, chain_heads: heads === null ? null : canonicalJson(heads) };
  const payload = canonicalJson({ v: heads ? SHARE_BASIS_V2 : SHARE_BASIS_V1, tenant: row.tenant_id, matter_id: row.matter_id, record_id: row.record_id, basis: row.basis, note: null, ref: row.ref, recorded_by: row.recorded_by, recorded_at: row.recorded_at, author_device: row.author_device, ...(heads ? { heads } : {}) });
  return { ...row, author_sig: signSyncWith(k.signPrivateKeyPem, new TextEncoder().encode(payload)) };
}
/** 甲电脑上导入（与同步摄取同一个函数）：返回收下的条数与告警。 */
function importOnA(mid: string, rows: Record<string, unknown>[]): { applied: number; warnings: string[] } {
  const warnings: string[] = [];
  const applied = fA.kernel.db.tx(() => importShareBasisRows({ db: fA.kernel.db, keyctx: keyctxOf(fA, "test-lawyer"), tenantId: fA.kernel.identity.tenantId }, mid, rows, { warnings }));
  return { applied, warnings };
}
const headsOnB = (mid: string) => [...chainView({ db: fB.kernel.db, keyctx: keyctxOf(fB, "bob"), tenantId: fB.kernel.identity.tenantId }, mid).heads];
const has = (mid: string, id: unknown) => !!fA.kernel.db.get(`SELECT 1 AS x FROM matter_share_basis WHERE matter_id = ? AND record_id = ?`, [mid, id]);
const iso = (ms: number) => new Date(ms).toISOString();

test("SR-P3-4：将来时刻、停用电脑、非在册负责人（过时链头 / 第一版）的依据拒收；“当前依据”不按自报时刻排", { timeout: 300_000 }, async () => {
  share = mkdtempSync(join(tmpdir(), "kwl-b74srsb-share-"));
  fA = await makeKernel({}, FF);
  kernels.push(fA.kernel);
  fB = await second(fA, FF, "bob");
  const bobDev = fB.kernel.db.get<any>(`SELECT * FROM devices WHERE device_id = ?`, [dev("bob")]);
  fA.kernel.db.run(
    `INSERT OR IGNORE INTO devices (device_id, tenant_id, member_id, role, sign_pub_pem, enc_pub_pem, cert_json, status, key_epoch_at_issue) VALUES (?,?,?,?,?,?,?, 'active', 1)`,
    [bobDev.device_id, bobDev.tenant_id, bobDev.member_id, bobDev.role, bobDev.sign_pub_pem, bobDev.enc_pub_pem, bobDev.cert_json],
  );
  // 甲建团队事项（依据 r0），把乙设为共同负责人，两边同步
  const { matter } = await fA.inv("matters.create", { title: "海川船舶建造合同纠纷", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: { basis: "engagement_team", ref: "委托合同 HC-2026-031" } });
  const mid = matter.matter_id as string;
  await fA.inv("matters.members.add", { matter_id: mid, user_id: usr("bob"), matter_role: "owner" });
  await xA();
  await xB();
  assert.equal((await fB.inv("matters.get", { matter_id: mid })).matter.my_role, "owner");

  // 在职的共同负责人、链头本机有：收
  const honest = craft({ mid, at: iso(Date.now()), heads: headsOnB(mid), ref: "乙补记" });
  assert.deepEqual(importOnA(mid, [honest]).applied, 1);
  // ① 记录时刻晚于本机时间 5 分钟以上：拒收
  const far = craft({ mid, at: iso(Date.now() + 60 * 60_000), heads: headsOnB(mid), ref: "2099 式的将来时刻" });
  const r1 = importOnA(mid, [far]);
  assert.equal(r1.applied, 0);
  assert.ok(r1.warnings.some((w) => w.startsWith(`share_basis_rejected:${mid}/`) && w.includes("记录时刻晚于本机时间")), JSON.stringify(r1.warnings));
  assert.ok(!has(mid, far.record_id));
  // 记录时刻须是规整的 UTC 时刻
  const odd = craft({ mid, at: "2026-11-28T18:00:00+08:00", heads: headsOnB(mid) });
  assert.ok(importOnA(mid, [odd]).warnings.some((w) => w.includes("字段不合规")));
  // 5 分钟以内（时钟偏差）：收下，但“当前依据”按 min(记录时刻, 收下时刻)——之后甲补记的一条才是当前（修前按自报时刻，乙这条会一直是当前）
  const skew = craft({ mid, at: iso(Date.now() + SHARE_BASIS_FUTURE_SKEW_MS - 30_000), heads: headsOnB(mid), basis: "client_consent", ref: "快了 4 分半的电脑" });
  assert.equal(importOnA(mid, [skew]).applied, 1);
  assert.equal((await fA.inv("matters.get", { matter_id: mid })).matter.share_basis.ref, "快了 4 分半的电脑", "此刻它是最新收下的");
  await new Promise((r) => setTimeout(r, 5));
  await fA.inv("matters.share_basis.set", { matter_id: mid, share_basis: { basis: "engagement_team", ref: "甲之后补记" } });
  const gA = (await fA.inv("matters.get", { matter_id: mid })).matter;
  assert.equal(gA.share_basis.ref, "甲之后补记", "自报的将来时刻盖不过之后记下的依据");
  assert.deepEqual(gA.share_basis_history.slice(0, 2).map((h: any) => h.ref), ["甲之后补记", "快了 4 分半的电脑"]);
  // 同一结论到乙电脑上（乙那条在乙本机的收下时刻 = 乙写下它的时刻）
  await xA();
  // ③ 链头本机还没有：先不收（每段都附带，下一段再判）
  const unknownHead = craft({ mid, at: iso(Date.now()), heads: [...headsOnB(mid), "f".repeat(64)] });
  const r3 = importOnA(mid, [unknownHead]);
  assert.equal(r3.applied, 0);
  assert.ok(r3.warnings.some((w) => w.startsWith(`share_basis_pending:${mid}/`)), JSON.stringify(r3.warnings));
  // ② 记录的电脑在记录时刻之前已停用（甲电脑上的吊销记录）：拒收；停用之前签下的照收（残余，同 D-327）
  const revokedAt = Date.now() - 2_000;
  fA.kernel.db.run(`UPDATE devices SET status = 'revoked', revoked_at = ? WHERE device_id = ?`, [iso(revokedAt), dev("bob")]);
  const afterRevoke = craft({ mid, at: iso(Date.now()), heads: headsOnB(mid), ref: "停用之后" });
  const r2 = importOnA(mid, [afterRevoke]);
  assert.equal(r2.applied, 0);
  assert.ok(r2.warnings.some((w) => w.includes("记录的电脑当时已停用")), JSON.stringify(r2.warnings));
  const beforeRevoke = craft({ mid, at: iso(revokedAt - 60_000), heads: headsOnB(mid), ref: "停用之前" });
  assert.equal(importOnA(mid, [beforeRevoke]).applied, 1);
  fA.kernel.db.run(`UPDATE devices SET status = 'active', revoked_at = NULL WHERE device_id = ?`, [dev("bob")]);

  // ③ 记录人被改为非负责人：甲把乙改为“一起办”（链上事件），乙电脑还没收到
  const staleHeads = headsOnB(mid);
  await new Promise((r) => setTimeout(r, 5));
  await fA.inv("matters.members.add", { matter_id: mid, user_id: usr("bob"), matter_role: "editor" });
  const aHeads = [...chainView({ db: fA.kernel.db, keyctx: keyctxOf(fA, "test-lawyer"), tenantId: fA.kernel.identity.tenantId }, mid).heads];
  await new Promise((r) => setTimeout(r, 5));
  // 拿着过时的链头、在被改之后签的：拒收
  const stale = craft({ mid, at: iso(Date.now()), heads: staleHeads, ref: "过时链头" });
  const r4 = importOnA(mid, [stale]);
  assert.equal(r4.applied, 0);
  assert.ok(r4.warnings.some((w) => w.includes("过时的成员链")), JSON.stringify(r4.warnings));
  // 带上改过之后的链头签的：记录时已不是负责人，拒收
  const demoted = craft({ mid, at: iso(Date.now()), heads: aHeads, ref: "改后链头" });
  const r5 = importOnA(mid, [demoted]);
  assert.equal(r5.applied, 0);
  assert.ok(r5.warnings.some((w) => w.includes("记录时记录人不是这个事项的负责人")), JSON.stringify(r5.warnings));
  // 没有链头的第一版：按此刻角色——乙曾是负责人、此刻不是（修前“曾在册”也收）
  const v1 = craft({ mid, at: iso(Date.now()), heads: null, ref: "第一版" });
  const r6 = importOnA(mid, [v1]);
  assert.equal(r6.applied, 0);
  assert.ok(r6.warnings.some((w) => w.includes("不是这个事项的在册负责人")), JSON.stringify(r6.warnings));
  // 当前依据仍是甲补记的那条；拒收的都不在历史里
  const gEnd = (await fA.inv("matters.get", { matter_id: mid })).matter;
  assert.equal(gEnd.share_basis.ref, "甲之后补记");
  for (const r of [far, odd, unknownHead, afterRevoke, stale, demoted, v1]) assert.ok(!has(mid, r.record_id), String(r.ref));
  // 导出不带本机收下时刻
  const exported = fA.kernel.db.all<Record<string, unknown>>(`SELECT * FROM matter_share_basis WHERE matter_id = ?`, [mid]);
  assert.ok(exported.every((x) => typeof x.accepted_at === "string"), "本机记了收下时刻");
  const { shareBasisExportRows } = await import("../src/services/share-basis.ts");
  assert.ok(shareBasisExportRows(fA.kernel.db, mid).every((x) => !("accepted_at" in x) && "chain_heads" in x));
});

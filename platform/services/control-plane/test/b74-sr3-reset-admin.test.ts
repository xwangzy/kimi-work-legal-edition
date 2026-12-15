/**
 * 第 74 批（V48）安全审查第三轮 SR3-P1-2：客户运营一个人“停用唯一管理员 → 改为律师 → 重置开通”三步都 200，撤下一家正常律所的律所根
 * （PoC research/2026-11-28-V48-团队协作闭环与离所交接/evidence/security-poc/poc-reset.test.ts）。
 *
 * 修法（最小且可靠的一种）：
 *   - “最后一名管理员”保护对已停用的同样生效：律所 / 团队里最后一个管理员账号（不论启用、停用）不能降级（运营代办、团队侧同一函数），
 *     按邀请回到团队也不能把它改成别的角色——1.9.0 起管理员账号不会从有变成没有，“此刻没有任何管理员账号”即“从没有过”；
 *   - 重置开通的前提另把“曾为管理员的账号”算进去：创始 / 自助注册 / 离所工作室的账号建立时即管理员，1.9.0 之前即使已被降级也算。
 *   不新增状态字段（1.8.0 回滚不受影响），不读审计文件（审计里改角色只记新角色，分不出“从管理员降级”；按 30 天窗口还会过期）。
 *
 *   R1 PoC 攻击路径（须失败）：停用 200 → 降级 409 last_admin → 重置 409 has_admin，律所根仍在、没有“重置开通”流水。
 *   R2 1.9.0 之前已被降级的创始账号（直接改状态模拟）：重置仍 409 has_admin。
 *   R3 两名管理员：停用并降级其中一名可以（还有管理员账号）；剩下那一名停用后不能降级。
 *   正常的卡死恢复路径（律所根已登记、从没有任何账号）见 b74-seat-wait-founder.test.ts 的 QB-7 F3（照旧通过）。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateFirmRoot } from "@zr-legal/keys";
import { enrollProofBytes, firmBundleBytes } from "@zr-legal/firm-trust";
import { createAuditLog, createControlPlane, devControlPlaneKeys, UsageBook, type ControlPlane } from "../src/index.ts";
import { call, devStaffOf, staffEmail, staffToken } from "./staff-fixture.ts";

const keys = devControlPlaneKeys({ accountCa: true });
const PW = "Lawyer2026secure";
const auditLog = createAuditLog();
let cp: ControlPlane;
let base = "";
let tok = "";

before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, auditLog, serviceSecret: "b74-sr3-reset-service-secret-0123456789", usageBook: new UsageBook({ dir: join(mkdtempSync(join(tmpdir(), "b74-sr3-reset-")), "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" }, devStaff: devStaffOf({ op_9321: ["operator"] }), sms: { dryRunRevealAll: true } });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  tok = await staffToken(base, staffEmail("op_9321"), { reauth: true });
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});

const post = async (p: string, b: unknown, s?: string) => {
  const r = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json", ...(s ? { "x-kwl-session": s } : {}) }, body: JSON.stringify(b) });
  return { status: r.status, json: (await r.json()) as any };
};
const ops = (m: string, p: string, b?: unknown) => call(base, m, p, b, { authorization: `Bearer ${tok}` });

/** 自助注册 → 电脑上开通（律所根登记）→ 升级为团队：有管理员（创始人）、律所根已登记的正常律所。 */
async function liveFirm(email: string, name: string): Promise<{ tid: string; aid: string }> {
  const reg = await post("/v1/auth/register", { email, password: PW, name, org_name: `${name}工作室`, client: { version: "0.13.0", platform: "darwin" } });
  assert.equal(reg.status, 200, JSON.stringify(reg.json));
  const onb = reg.json.onboarding;
  const tid = onb.claim.tid as string;
  const root = generateFirmRoot();
  const rec = generateFirmRoot();
  const ts = Date.now();
  const en = await post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof: sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url"), activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle: { recovery_public_key_pem: rec.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, rec.publicKeyPem), root.privateKeyPem).toString("base64url") } });
  assert.equal(en.status, 200, JSON.stringify(en.json));
  assert.equal((await post("/v1/workspace/upgrade", { name: `${name}律师事务所` }, reg.json.session_token)).status, 200);
  return { tid, aid: reg.json.account.aid };
}

test("R1（PoC 回归，须失败）：运营停用唯一管理员之后不能把他降级，重置开通仍 409 has_admin，律所根仍在", async () => {
  const { tid, aid } = await liveFirm("sr3.boss@example.cn", "甲律师");
  const before0 = await ops("POST", `/v1/ops/tenants/${tid}/activation-reset`, { confirm: tid });
  assert.deepEqual([before0.status, before0.json.error.code], [409, "has_admin"]);
  assert.equal((await ops("POST", `/v1/ops/accounts/${aid}/disable`, { reason: "核查" })).status, 200, "平台停用（风控）照旧可以");
  const demote = await ops("POST", `/v1/ops/tenants/${tid}/members/${aid}/role`, { role: "lawyer" });
  assert.deepEqual([demote.status, demote.json.error.code], [409, "last_admin"], JSON.stringify(demote.json));
  assert.match(demote.json.error.message, /最后一个管理员账号（已停用的也算）/);
  assert.equal(cp.ops.account("sr3.boss@example.cn")!.role, "admin", "角色没变");
  const reset = await ops("POST", `/v1/ops/tenants/${tid}/activation-reset`, { confirm: tid });
  assert.deepEqual([reset.status, reset.json.error.code], [409, "has_admin"]);
  assert.ok(cp.ops.tenant(tid)!.root_public_key_pem, "律所根仍在");
  const actions = auditLog.list(tid, 0, 200).map((x: { action: string }) => x.action);
  assert.ok(!actions.includes("tenant.activation_reset"));
  assert.deepEqual((await ops("GET", `/v1/ops/tenants/${tid}`)).json.activation_reset, { allowed: false, reason: "has_admin" });
});

test("R2：1.9.0 之前已被降级的创始账号（曾为管理员）——重置开通仍 409 has_admin", async () => {
  const { tid, aid } = await liveFirm("sr3.prior@example.cn", "乙律师");
  assert.equal((await ops("POST", `/v1/ops/accounts/${aid}/disable`, { reason: "核查" })).status, 200);
  // 模拟 1.9.0 之前的“先停用、再降级”已经发生（当时没有拦）
  cp.ops.account("sr3.prior@example.cn")!.role = "lawyer";
  const reset = await ops("POST", `/v1/ops/tenants/${tid}/activation-reset`, { confirm: tid });
  assert.deepEqual([reset.status, reset.json.error.code], [409, "has_admin"]);
  assert.match(reset.json.error.message, /有过管理员账号/);
  assert.ok(cp.ops.tenant(tid)!.root_public_key_pem);
});

test("R3：两名管理员时停用并降级其中一名可以；剩下那一名停用后不能降级（运营代办）", async () => {
  const { tid, aid } = await liveFirm("sr3.pair@example.cn", "丙律师");
  const second = await ops("POST", "/v1/ops/accounts", { tid, email: "sr3.pair2@example.cn", name: "丁律师", role: "admin" });
  assert.equal(second.status, 200, second.text);
  const aid2 = second.json.account.aid as string;
  assert.equal((await ops("POST", `/v1/ops/accounts/${aid2}/disable`, { reason: "核查" })).status, 200);
  const d2 = await ops("POST", `/v1/ops/tenants/${tid}/members/${aid2}/role`, { role: "lawyer" });
  assert.equal(d2.status, 200, "还有另一个管理员账号：可以降级");
  assert.equal((await ops("POST", `/v1/ops/accounts/${aid}/disable`, { reason: "核查" })).status, 200);
  const d1 = await ops("POST", `/v1/ops/tenants/${tid}/members/${aid}/role`, { role: "partner" });
  assert.deepEqual([d1.status, d1.json.error.code], [409, "last_admin"]);
  // 提为管理员不受影响（不是降级）
  assert.equal((await ops("POST", `/v1/ops/tenants/${tid}/members/${aid2}/role`, { role: "admin" })).status, 200);
  assert.equal((await ops("POST", `/v1/ops/tenants/${tid}/activation-reset`, { confirm: tid })).json.error.code, "has_admin");
});

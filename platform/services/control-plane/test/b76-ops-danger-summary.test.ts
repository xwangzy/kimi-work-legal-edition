/**
 * 第 76 批（对抗式审查 R1-03 / R1-04 / R1-05）。
 * - D-352（R1-03）：事项匿名摘要——已停用 / 移出成员的电脑不能再改；版本一次至多前进 10,000（原来推一份 2^53−1 即把事项钉死，网关一直拒绝）。
 * - D-353（R1-04）：运营给律师发明文重置码列为危险操作（10 分钟内复核过才可发；能直接接管律师的云端身份与额度）。
 * - D-353（R1-05）：运营“用量补录”列为危险操作（补录行计入已用与账单，clear_legacy 反向清历史用量）。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceRole } from "../../../packages/keys/src/index.ts";
import { enrollProofBytes, firmBundleBytes, signDeviceRequest } from "../../../packages/firm-trust/src/index.ts";
import { accountDeviceId, createControlPlane, devControlPlaneKeys, type ControlPlane } from "../src/index.ts";
import { call, devStaffOf, staffEmail, staffToken } from "./staff-fixture.ts";

const PW = "Lawyer2026secure";
let cp: ControlPlane;
let base = "";
before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off",
    keys: devControlPlaneKeys({ accountCa: true }),
    serviceSecret: "b76-ops-danger-summary-secret-0001",
    stateStore: { load: () => null, save: () => {} },
    devStaff: devStaffOf({ op_7601: ["support"], op_7602: ["operator"] }),
  });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});

async function signup(email: string) {
  const reg = await call(base, "POST", "/v1/auth/register", { email, password: PW, name: "甲律师", org_name: "甲工作室", client: { version: "0.14.1", platform: "win32" } });
  assert.equal(reg.status, 200, reg.text);
  const onb = reg.json.onboarding;
  const tid = onb.claim.tid as string;
  const root = generateFirmRoot();
  const recovery = generateFirmRoot();
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  assert.equal((await call(base, "POST", "/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle })).status, 200);
  const k = generateDeviceKeys();
  const deviceId = accountDeviceId(tid.slice(4), onb.member.slug, 1);
  const cert = issueDeviceCertificate(root.privateKeyPem, { certId: `cert_${deviceId}`, memberId: `usr_${tid.slice(4)}_${onb.member.slug}`, deviceId, role: "admin" as DeviceRole, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() });
  const dev = async (method: string, path: string, body?: unknown, session?: string) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const h = signDeviceRequest({ method, path, body: raw, tid, deviceId, signPrivateKeyPem: k.signPrivateKeyPem });
    return call(base, method, path, body, { ...h, ...(session ? { "x-kwl-session": session } : {}) });
  };
  assert.equal((await dev("POST", "/v1/devices/register", { tid, cert }, reg.json.session_token)).status, 200);
  return { tid, aid: reg.json.account.aid as string, email, dev };
}

test("R1-03：摘要版本一次至多前进 10,000；最大版本推不进去，负责人之后的 +1 照常生效", async () => {
  const A = await signup("a-b76sum@example.cn");
  const anon = "anonB76sum0123456789abc";
  const at = new Date().toISOString();
  assert.equal((await A.dev("PUT", `/v1/anon-matters/${anon}`, { anon, level: "L2", endpoint: "standard", basis_complete: true, version: 3, updated_at: at })).status, 200);
  const jump = await A.dev("PUT", `/v1/anon-matters/${anon}`, { anon, level: "L4", endpoint: "private", basis_complete: false, version: Number.MAX_SAFE_INTEGER, updated_at: at });
  assert.equal(jump.status, 409, jump.text);
  assert.equal(jump.json.error.code, "summary_version_jump");
  assert.equal((await A.dev("PUT", `/v1/anon-matters/${anon}`, { anon, level: "L2", endpoint: "standard", basis_complete: true, version: 4, updated_at: at })).status, 200);
  assert.equal(cp.ops.tenant(A.tid)!.anon.get(anon)!.version, 4);
  // 首次推送也受同一上限（没有摘要时从 0 起算）
  const anon2 = "anonB76sum0123456789xyz";
  assert.equal((await A.dev("PUT", `/v1/anon-matters/${anon2}`, { anon: anon2, level: "L2", endpoint: "standard", basis_complete: true, version: 20_000, updated_at: at })).status, 409);
});

test("R1-03：成员身份已停用的电脑不能再改本所事项的摘要", async () => {
  const B = await signup("b-b76sum@example.cn");
  const anon = "anonB76sumDisabled0123";
  const at = new Date().toISOString();
  assert.equal((await B.dev("PUT", `/v1/anon-matters/${anon}`, { anon, level: "L2", endpoint: "standard", basis_complete: true, version: 1, updated_at: at })).status, 200);
  Object.assign(cp.ops.account(B.email)!, { status: "disabled", disabled_by: "platform", disabled_kind: null, disabled_reason: "test" });
  const r = await B.dev("PUT", `/v1/anon-matters/${anon}`, { anon, level: "L4", endpoint: "private", basis_complete: false, version: 2, updated_at: at });
  assert.equal(r.status, 403, r.text);
  assert.equal(r.json.error.code, "account_disabled");
  assert.equal(cp.ops.tenant(B.tid)!.anon.get(anon)!.endpoint, "standard");
});

test("R1-04 / R1-05：明文重置码与用量补录要复核——没复核 401 reauth_required，复核后照常", async () => {
  const C = await signup("c-b76sum@example.cn");
  const raw = await staffToken(base, staffEmail("op_7601"), { reauth: false });
  const r0 = await call(base, "POST", `/v1/ops/accounts/${C.aid}/reset-code`, {}, { authorization: `Bearer ${raw}` });
  assert.equal(r0.status, 401, r0.text);
  assert.equal(r0.json.error.code, "reauth_required");
  const ok = await staffToken(base, staffEmail("op_7601"));
  const r1 = await call(base, "POST", `/v1/ops/accounts/${C.aid}/reset-code`, {}, { authorization: `Bearer ${ok}` });
  assert.equal(r1.status, 200, r1.text);
  assert.match(String(r1.json.reset_code), /\S/);

  const op = await staffToken(base, staffEmail("op_7602"), { reauth: false });
  const b0 = await call(base, "POST", "/v1/ops/usage/backfill", { tid: C.tid, rows: [] }, { authorization: `Bearer ${op}` });
  assert.equal(b0.status, 401, b0.text);
  assert.equal(b0.json.error.code, "reauth_required");
  const op2 = await staffToken(base, staffEmail("op_7602"));
  const b1 = await call(base, "POST", "/v1/ops/usage/backfill", { tid: C.tid, rows: [] }, { authorization: `Bearer ${op2}` });
  assert.notEqual(b1.status, 401, b1.text);
});

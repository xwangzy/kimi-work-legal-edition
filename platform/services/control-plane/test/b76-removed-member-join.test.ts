/**
 * 第 76 批第二轮评分 7-5/9-3（追查中定为权限问题）：成员被移出 / 停用后，他“账号新电脑”的待批准申请原来照旧挂着——
 * 管理员电脑仍列出、仍可批准（批准即由律所根签出证书，云端也照收），他的新电脑一直显示“还在等批准”。
 * 现在：移出即作废这个账号的新电脑认领与待批准申请；批准时再核这个账号须仍是本所在用的成员（停用的同样不批）。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceCertificate, type DeviceRole } from "@zr-legal/keys";
import { deviceEnrollProofBytes, enrollProofBytes, firmBundleBytes, joinProofBytes, openEnvelope, publicKeyMap, signDeviceRequest } from "@zr-legal/firm-trust";
import { accountDeviceId, createAuditLog, createControlPlane, devControlPlaneKeys, UsageBook, type ControlPlane } from "../src/index.ts";

const keys = devControlPlaneKeys({ accountCa: true });
const SECRET = "b76-removed-join-secret-0123456789abcdef";
const PW = "Lawyer2026secure";
let cp: ControlPlane;
let base = "";
const dir = mkdtempSync(join(tmpdir(), "kwl-b76rmj-"))

before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, auditLog: createAuditLog(), serviceSecret: SECRET, usageBook: new UsageBook({ dir: join(dir, "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" } });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});

const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(`${base}${path}`, { method, headers: { ...(raw ? { "content-type": "application/json" } : {}), ...headers }, ...(raw ? { body: raw } : {}) });
  return { status: r.status, json: (await r.json()) as any };
};
const S = (session: string) => ({ "x-kwl-session": session });
const post = (path: string, body: unknown, session?: string) => req("POST", path, body, session ? S(session) : {});
const get = (path: string, session?: string) => req("GET", path, undefined, session ? S(session) : {});

function deviceOf(tid: string, cert: DeviceCertificate, k: ReturnType<typeof generateDeviceKeys>) {
  const callDev = async (method: string, path: string, body?: unknown, session?: string) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const h = signDeviceRequest({ method, path, body: raw, tid, deviceId: cert.deviceId, signPrivateKeyPem: k.signPrivateKeyPem });
    const r = await fetch(`${base}${path}`, { method, headers: { ...h, ...(raw ? { "content-type": "application/json" } : {}), ...(session ? S(session) : {}) }, ...(raw ? { body: raw } : {}) });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text) as any };
  };
  return { k, cert, tid, call: callDev, register: (c: DeviceCertificate = cert, session?: string) => callDev("POST", "/v1/devices/register", { tid, cert: c }, session) };
}
type Dev = ReturnType<typeof deviceOf>;

/** 自助注册个人工作室 → 创始开通 → 登记创始电脑（律所根签发）。 */
async function signup(email: string, name: string, org: string) {
  const reg = await post("/v1/auth/register", { email, password: PW, name, org_name: org, client: { version: "0.12.0", platform: "win32" } });
  assert.equal(reg.status, 200, JSON.stringify(reg.json));
  const onb = reg.json.onboarding;
  const tid = onb.claim.tid as string;
  const root = generateFirmRoot();
  const recovery = generateFirmRoot();
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  assert.equal((await post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle })).status, 200);
  const memberId = `usr_${tid.slice(4)}_${onb.member.slug}`;
  const k = generateDeviceKeys();
  const deviceId = accountDeviceId(tid.slice(4), onb.member.slug, 1);
  const cert = issueDeviceCertificate(root.privateKeyPem, { certId: `cert_${deviceId}`, memberId, deviceId, role: "admin" as DeviceRole, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() });
  const dev = deviceOf(tid, cert, k);
  assert.equal((await dev.register(cert, reg.json.session_token)).status, 200);
  return { tid, aid: reg.json.account.aid as string, email, memberId, dev, session: reg.json.session_token as string };
}

/** 以一份登录 / 切换应答（needs_device_auto）在新电脑上由账号签发钥直接登记（会话绑上）。 */
async function enrollFrom(r: any): Promise<Dev> {
  assert.equal(r.onboarding.state, "needs_device_auto", JSON.stringify(r.onboarding));
  const k = generateDeviceKeys();
  const deviceId = String(r.onboarding.device_id);
  const proof = sign(null, deviceEnrollProofBytes({ tid: r.onboarding.tid, aid: r.account.aid, sid: r.session.sid, deviceId, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem }), k.signPrivateKeyPem).toString("base64url");
  const e = await post("/v1/auth/devices/enroll", { device_id: deviceId, sign_pub: k.signPublicKeyPem, enc_pub: k.encPublicKeyPem, proof, client: { version: "0.12.0", platform: "darwin" } }, r.session_token);
  assert.equal(e.status, 200, JSON.stringify(e.json));
  const o = openEnvelope<any>(e.json, "kwl-device-enroll", publicKeyMap(cp.publicKeys.envelope));
  assert.ok(o.ok);
  const dev = deviceOf(r.onboarding.tid, (o.ok ? o.body : null).cert, k);
  assert.equal((await dev.register(dev.cert, r.session_token)).status, 200);
  return dev;
}

const W = { version: "0.15.0", platform: "darwin" };
type Admin = Awaited<ReturnType<typeof signup>>;

async function joinTeam(admin: Admin, email: string, name: string, role: string) {
  const inv = await post("/v1/team/invites", { name, role }, admin.session);
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  const me = await signup(email, name, `${name}工作室`);
  const j = await post("/v1/teams/join", { code: inv.json.code, client: W }, me.session);
  assert.equal(j.status, 200, JSON.stringify(j.json));
  return { aid: j.json.account.aid as string, email, name, session: j.json.session_token as string, dev: await enrollFrom(j.json) };
}
/** 新电脑（没有设备签名）登录拿到入组认领凭据，提交入组申请。 */
async function newComputerJoin(email: string) {
  const li = await post("/v1/auth/login", { email, password: PW, client: W });
  assert.equal(li.status, 200, JSON.stringify(li.json));
  const onb = li.json.onboarding;
  assert.equal(onb.state, "needs_device_join", JSON.stringify(onb));
  const k = generateDeviceKeys();
  const tid = onb.claim.tid as string;
  const proof = sign(null, joinProofBytes({ tid, activationId: onb.claim.activation_id, deviceId: onb.device_id, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem }), k.signPrivateKeyPem).toString("base64url");
  const jr = await post("/v1/join-requests", { tid, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, device_id: onb.device_id, sign_pub: k.signPublicKeyPem, enc_pub: k.encPublicKeyPem, proof });
  assert.equal(jr.status, 200, JSON.stringify(jr.json));
  return { id: jr.json.join_request_id as string, activation_id: onb.claim.activation_id as string, tid, claim_secret: onb.claim.claim_secret as string };
}
/** 那台新电脑按认领凭据取回申请结果（等批准页轮询的就是它）。 */
const fetchStatus = async (j: { id: string; tid: string; claim_secret: string }) => (await post(`/v1/join-requests/${j.id}/fetch`, { tid: j.tid, claim_secret: j.claim_secret })).json.status as string;

test("成员被移出：他新电脑的待批准申请随之作废（管理员列表里没有了、批准 404）；被停用：批准时拒绝（409 member_inactive）", async () => {
  const A = await signup("a-b76rmj@example.cn", "甲律师", "甲工作室");
  assert.equal((await post("/v1/workspace/upgrade", { name: "甲律师事务所" }, A.session)).status, 200);
  const M = await joinTeam(A, "m-b76rmj@example.cn", "丙律师", "lawyer");
  const N = await joinTeam(A, "n-b76rmj@example.cn", "丁律师", "lawyer");
  // 成员新电脑须管理员确认；两人都可同时登录 2 台
  const pol = await A.dev.call("PUT", "/v1/firm/policy/member-device", { policy: "approve" }, A.session);
  assert.equal(pol.status, 200, pol.text);
  for (const e of [M.email, N.email]) cp.ops.account(e)!.device_limit = 2;
  const t = cp.ops.tenant(A.tid)!;
  const pendingIds = async () => ((await A.dev.call("GET", "/v1/join-requests", undefined, A.session)).json.join_requests as any[]).map((x) => x.id);

  // 一、移出
  const jm = await newComputerJoin(M.email);
  assert.ok((await pendingIds()).includes(jm.id), "移出前管理员看得到");
  const rm = await A.dev.call("POST", `/v1/firm/members/${M.aid}/remove`, {}, A.session);
  assert.equal(rm.status, 200, rm.text);
  assert.equal(t.joinRequests.get(jm.id)!.status, "withdrawn", "移出即作废他新电脑的待批准申请");
  assert.equal(t.joinRequests.get(jm.id)!.decided_by, "member_removed");
  assert.equal(t.activations.get(jm.activation_id)!.status, "revoked", "认领凭据一并作废");
  assert.ok(!(await pendingIds()).includes(jm.id), "管理员列表里没有了");
  const am = await A.dev.call("POST", `/v1/join-requests/${jm.id}/approve`, { cert: {} }, A.session);
  assert.equal(am.status, 404, am.text);

  // 二、停用（可恢复，申请不作废）：批准时拒绝
  const jn = await newComputerJoin(N.email);
  const dis = await A.dev.call("POST", `/v1/firm/members/${N.aid}/disable`, {}, A.session);
  assert.equal(dis.status, 200, dis.text);
  const an = await A.dev.call("POST", `/v1/join-requests/${jn.id}/approve`, { cert: {} }, A.session);
  assert.equal(an.status, 409, an.text);
  assert.equal(an.json.error.code, "member_inactive");
  assert.equal(t.joinRequests.get(jn.id)!.status, "pending", "没批出去");
  // 拒绝照常可用
  const rj = await A.dev.call("POST", `/v1/join-requests/${jn.id}/reject`, {}, A.session);
  assert.equal(rj.status, 200, rj.text);
});

test("第三轮评分环境准备发现：申请提交后成员角色被改——团队改角色即作废他新电脑的待批准申请；升级前留下、没被作废的旧申请不再列出、批准 409 role_changed、那台电脑取回为“已拒绝”（被降级的成员不能借旧申请拿到原角色的律所根证书）", async () => {
  const A = await signup("a2-b76rmj@example.cn", "戊律师", "戊工作室");
  assert.equal((await post("/v1/workspace/upgrade", { name: "戊律师事务所" }, A.session)).status, 200);
  const P = await joinTeam(A, "p-b76rmj@example.cn", "己律师", "partner");
  const Q = await joinTeam(A, "q-b76rmj@example.cn", "庚律师", "partner");
  assert.equal((await A.dev.call("PUT", "/v1/firm/policy/member-device", { policy: "approve" }, A.session)).status, 200);
  for (const e of [P.email, Q.email]) cp.ops.account(e)!.device_limit = 2;
  const t = cp.ops.tenant(A.tid)!;
  const pending = async () => (await A.dev.call("GET", "/v1/join-requests", undefined, A.session)).json.join_requests as any[];

  // 一、经团队改角色（合伙人 → 助理）：待批准申请作废，认领凭据一并作废，那台电脑取回为“已拒绝”
  const jp = await newComputerJoin(P.email);
  assert.equal((await pending()).find((x) => x.id === jp.id)?.role, "partner", "申请里是提交时的角色");
  const ch = await A.dev.call("POST", `/v1/firm/members/${P.aid}/role`, { role: "assistant" }, A.session);
  assert.equal(ch.status, 200, ch.text);
  assert.deepEqual([t.joinRequests.get(jp.id)!.status, t.joinRequests.get(jp.id)!.decided_by], ["withdrawn", "role_changed"]);
  assert.equal(t.activations.get(jp.activation_id)!.status, "revoked");
  assert.ok(!(await pending()).some((x) => x.id === jp.id), "管理员列表里没有了");
  assert.equal(await fetchStatus(jp), "rejected", "那台电脑不再等");
  // 改成同一个角色不算改：不作废
  const jp2 = await newComputerJoin(P.email);
  assert.equal((await A.dev.call("POST", `/v1/firm/members/${P.aid}/role`, { role: "assistant" }, A.session)).status, 200);
  assert.equal(t.joinRequests.get(jp2.id)!.status, "pending", "角色没变，申请照旧");
  assert.equal((await pending()).find((x) => x.id === jp2.id)?.role, "assistant", "重新登录后按现在的角色申请");

  // 二、升级前留下的旧申请（角色在别处被改、申请没被作废）：不列出、批准 409、取回“已拒绝”
  // （本版改角色即作废；按旧版的样子把申请与认领凭据放回待批准——旧版改角色不动它们）
  const jq = await newComputerJoin(Q.email);
  const oldVersion = () => (Object.assign(t.joinRequests.get(jq.id)!, { status: "pending", decided_at: null, decided_by: null }), (t.activations.get(jq.activation_id)!.status = "claimed"));
  assert.equal((await A.dev.call("POST", `/v1/firm/members/${Q.aid}/role`, { role: "lawyer" }, A.session)).status, 200);
  oldVersion();
  assert.equal(t.joinRequests.get(jq.id)!.status, "pending");
  assert.ok(!(await pending()).some((x) => x.id === jq.id), "不再列出");
  const aq = await A.dev.call("POST", `/v1/join-requests/${jq.id}/approve`, { cert: {} }, A.session);
  assert.equal(aq.status, 409, aq.text);
  assert.equal(aq.json.error.code, "role_changed");
  assert.equal(t.joinRequests.get(jq.id)!.status, "pending", "没批出去");
  assert.equal(await fetchStatus(jq), "rejected");
  // 角色改回来（与申请一致）又能批（列表里重新出现）
  assert.equal((await A.dev.call("POST", `/v1/firm/members/${Q.aid}/role`, { role: "partner" }, A.session)).status, 200);
  oldVersion();
  assert.ok((await pending()).some((x) => x.id === jq.id));
  assert.equal(await fetchStatus(jq), "pending");
});

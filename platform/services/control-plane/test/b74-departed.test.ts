/**
 * 第 74 批（V48，v1.9.0，D-313）：签名设备目录与网关订阅里的“离开团队的成员”（departed_members）。
 *
 * D1 移出 / 本人退出 / 停用 → 目录列出（uid = 设备证书 memberId = usr_<租户去 ten_>_<member_slug>，与团队名单、中继凭据同一编号；reason；at）；
 *    每次变化目录版本 +1；启用即撤出、版本再 +1；原因变化只改原因不改时刻——例外（FX3，SR2-P2-3）：停用 → 移出 / 退出时时刻改为这次变更的时刻
 *    （30 天清除从移出起算，见 b74-sr2-departed）；平台直接改账号状态（不经接口）也在下一次签目录时核对进来。
 * D2 网关订阅：只给 tid + uid；订阅器 departedMember 按订阅新鲜度（过旧按“没离开”——放宽类判定）；跨租户不串；启用后撤出。
 * D3 不吊销设备：目录 devices 照旧列出他的电脑、revoked_devices 不含（D-313：停用可随时启用）。
 * D4 旧客户端兼容：0.12.0 内核的目录校验（结构只看 tid / version / devices / revoked_*，摘要只算 version / devices / revoked_*）不拒收新目录；
 *    同一版本重签时离开名单不进摘要（客户端升级后不会误报 version_conflict）；cp-signer 校验新字段格式、缺省照常签。
 * D5 持久化：重启后名单与时刻照旧、版本不再跳；状态里残留的（例如只回滚代码到 1.8.0 期间被启用）下一次核对即撤出。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceCertificate, type DeviceRole } from "@zr-legal/keys";
import { departedMembersOf, deviceEnrollProofBytes, enrollProofBytes, firmBundleBytes, openEnvelope, publicKeyMap, signDeviceRequest, type DirectoryBody, type GatewayFeedBody } from "@zr-legal/firm-trust";
import { checkEnvelopeBody } from "@zr-legal/cp-signer";
import { accountDeviceId, createAuditLog, createControlPlane, devControlPlaneKeys, GatewayFeedSubscriber, memoryStateStore, UsageBook, type ControlPlane } from "../src/index.ts";

const keys = devControlPlaneKeys({ accountCa: true });
const SECRET = "b74-departed-service-secret-0123456789abcd";
const PW = "Lawyer2026secure";
const store = memoryStateStore();
let cp: ControlPlane;
let base = "";
const dir = mkdtempSync(join(tmpdir(), "kwl-b74dep-"));
const cpOpts = () => ({ consoleMfa: "off" as const, upstreamReview: "off" as const, keys, auditLog: createAuditLog(), serviceSecret: SECRET, stateStore: store, usageBook: new UsageBook({ dir: join(dir, "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" } });

async function start(): Promise<void> {
  cp = createControlPlane(cpOpts());
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
}
async function stop(): Promise<void> {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
}
before(start);
after(stop);

const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(`${base}${path}`, { method, headers: { ...(raw ? { "content-type": "application/json" } : {}), ...headers }, ...(raw ? { body: raw } : {}) });
  return { status: r.status, json: (await r.json()) as any };
};
const S = (session: string) => ({ "x-kwl-session": session });
const post = (path: string, body: unknown, session?: string) => req("POST", path, body, session ? S(session) : {});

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

const W = { version: "0.12.0", platform: "darwin" };
type Admin = Awaited<ReturnType<typeof signup>>;
type Member = { aid: string; email: string; name: string; session: string; dev: Dev; slug: string };
let A: Admin;
let L: Member; // 乙：在用
let M: Member; // 丙：将被移出
let N: Member; // 丁：将被停用，之后启用
let Q: Member; // 戊：将本人退出团队
let P: Member; // 己：最后被平台停用这个人
let B: Admin; // 另一个团队

async function joinTeam(admin: Admin, email: string, name: string, role: string): Promise<Member> {
  const inv = await post("/v1/team/invites", { name, role }, admin.session);
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  const me = await signup(email, name, `${name}工作室`);
  const j = await post("/v1/teams/join", { code: inv.json.code, client: W }, me.session);
  assert.equal(j.status, 200, JSON.stringify(j.json));
  const dev = await enrollFrom(j.json);
  return { aid: j.json.account.aid, email, name, session: j.json.session_token, dev, slug: dev.cert.memberId.split("_").slice(2).join("_") };
}

const cpKeys = () => publicKeyMap(cp.publicKeys.envelope);
async function directory(d: Dev = A.dev): Promise<{ env: any; body: DirectoryBody }> {
  const r = await d.call("GET", "/v1/directory");
  assert.equal(r.status, 200, r.text);
  const o = openEnvelope<DirectoryBody>(r.json, "kwl-device-directory", cpKeys());
  assert.ok(o.ok, "目录信封验签通过");
  return { env: r.json, body: o.ok ? o.body : (null as never) };
}
async function feed(): Promise<GatewayFeedBody> {
  const r = await fetch(`${base}/v1/feed/gateway`, { headers: { authorization: `Bearer ${SECRET}` } });
  assert.equal(r.status, 200);
  const o = openEnvelope<GatewayFeedBody>(await r.json(), "kwl-gateway-feed", cpKeys());
  assert.ok(o.ok);
  return o.ok ? o.body : (null as never);
}
const departedOf = (b: DirectoryBody) => Object.fromEntries(departedMembersOf(b.departed_members).map((d) => [d.uid, d]));

/**
 * 0.12.0 内核（e885a24f，packages/kernel/src/control-plane/governance.ts applyDirectory）对目录信封的接受规则，逐条照抄：
 * 信封按控制面公钥验签（firm-trust openEnvelope，本批未改）；结构只核 tid、version、三个数组；摘要只算 version / devices / revoked_devices / revoked_seats。
 */
function acceptedBy0120(env: unknown, tid: string): { ok: boolean; digest: string } {
  const o = openEnvelope<DirectoryBody>(env, "kwl-device-directory", cpKeys());
  if (!o.ok) return { ok: false, digest: "" };
  const b = o.body;
  if (!b || b.tid !== tid || !Number.isSafeInteger(b.version) || !Array.isArray(b.devices) || !Array.isArray(b.revoked_devices) || !Array.isArray(b.revoked_seats)) return { ok: false, digest: "" };
  const iat = Date.parse(String(b.issued_at));
  const exp = Date.parse(String(b.expires_at));
  if (!Number.isFinite(iat) || !Number.isFinite(exp) || exp <= iat || exp - iat > 30 * 24 * 3600 * 1000) return { ok: false, digest: "" };
  return { ok: true, digest: createHash("sha256").update(canonicalJson({ version: b.version, devices: b.devices, revoked_devices: b.revoked_devices, revoked_seats: b.revoked_seats })).digest("base64") };
}

test("准备：甲开团队并邀请乙丙丁戊己；另有一个团队", async () => {
  A = await signup("a-b74@example.cn", "甲律师", "甲工作室");
  assert.equal((await post("/v1/workspace/upgrade", { name: "甲律师事务所" }, A.session)).status, 200);
  L = await joinTeam(A, "l-b74@example.cn", "乙律师", "lawyer");
  M = await joinTeam(A, "m-b74@example.cn", "丙律师", "lawyer");
  N = await joinTeam(A, "n-b74@example.cn", "丁律师", "lawyer");
  Q = await joinTeam(A, "q-b74@example.cn", "戊律师", "assistant");
  P = await joinTeam(A, "p-b74@example.cn", "己律师", "partner");
  B = await signup("b-b74@example.cn", "辛律师", "辛工作室");
  assert.equal((await post("/v1/workspace/upgrade", { name: "辛律师事务所" }, B.session)).status, 200);
  const meta = await req("GET", "/v1/meta");
  assert.ok(meta.json.features.includes("departed_members"), JSON.stringify(meta.json.features));
  const d0 = await directory();
  assert.deepEqual(d0.body.departed_members, [], "都在用：名单为空（字段照样带上）");
});

test("D1 + D3：移出 / 本人退出 / 停用 → 目录列出（编号与证书、名单同式；原因；时刻）；版本 +1；不吊销设备", async () => {
  const v0 = (await directory()).body.version;
  assert.equal((await post(`/v1/firm/members/${M.aid}/remove`, {}, A.session)).status, 200);
  const v1 = (await directory()).body.version;
  assert.ok(v1 > v0, `移出后目录版本升高（${v0} → ${v1}）`);
  assert.equal((await post(`/v1/firm/members/${N.aid}/disable`, {}, A.session)).status, 200);
  const lv = await post("/v1/teams/leave", { client: W }, Q.session);
  assert.equal(lv.status, 200, JSON.stringify(lv.json));
  const { body } = await directory();
  const dep = departedOf(body);
  assert.deepEqual(Object.keys(dep).sort(), [M.dev.cert.memberId, N.dev.cert.memberId, Q.dev.cert.memberId].sort());
  assert.deepEqual([dep[M.dev.cert.memberId]!.reason, dep[N.dev.cert.memberId]!.reason, dep[Q.dev.cert.memberId]!.reason], ["removed", "disabled", "left"]);
  // 成员编号 = usr_<租户去 ten_>_<member_slug>（与团队名单的 member_slug、中继凭据的 uid 同一编号）
  const roster = await L.dev.call("GET", "/v1/team/roster", undefined, L.session);
  assert.equal(roster.status, 200, roster.text);
  for (const m of roster.json.members as any[]) {
    const uid = `usr_${A.tid.slice(4)}_${m.member_slug}`;
    assert.equal(!!dep[uid], m.status !== "active", `${m.name}：名单状态 ${m.status} 与离开名单一致`);
    if (dep[uid]) assert.equal(dep[uid]!.reason, m.status);
  }
  for (const d of Object.values(dep)) assert.ok(Number.isFinite(Date.parse(d.at)) && Date.parse(d.at) <= Date.now());
  // D3：不吊销设备
  assert.ok(body.devices.some((c) => c.deviceId === M.dev.cert.deviceId), "移出的人的电脑仍在目录里");
  assert.ok(!body.revoked_devices.some((r) => r.device_id === M.dev.cert.deviceId), "没有吊销");
  // 别的团队的目录不带甲团队的人
  const bd = await directory(B.dev);
  assert.deepEqual(bd.body.departed_members, []);
});

test("D1：启用即撤出、版本 +1；平台直接改账号状态也在下一次签目录时核对进来；原因变化只改原因不改时刻（停用后又被移出除外：时刻改为移出时刻）；没变化版本不动", async () => {
  const before = await directory();
  const atM = departedOf(before.body)[M.dev.cert.memberId]!.at;
  assert.equal((await post(`/v1/firm/members/${N.aid}/enable`, {}, A.session)).status, 200);
  const d1 = await directory();
  assert.ok(d1.body.version > before.body.version);
  assert.equal(departedOf(d1.body)[N.dev.cert.memberId], undefined, "启用即撤出");
  // 平台停用己这个人（主账号；不经任何接口直接改状态）：下一次签目录时核对进来
  Object.assign(cp.ops.account(P.email)!, { status: "disabled", disabled_by: "platform" });
  const d2 = await directory();
  assert.ok(d2.body.version > d1.body.version, "直接改账号状态也在签目录时核对进来，版本升高");
  const dep2 = departedOf(d2.body);
  assert.equal(dep2[P.dev.cert.memberId]?.reason, "disabled");
  assert.equal(dep2[M.dev.cert.memberId]?.at, atM, "已在名单里的人时刻不变");
  // 原因变化：丁先被停用、又被移出 → 原因 disabled → removed；FX3（SR2-P2-3）起时刻改为移出的时刻（30 天清除从移出起算）
  assert.equal((await post(`/v1/firm/members/${N.aid}/disable`, {}, A.session)).status, 200);
  const d3 = await directory();
  const atN = departedOf(d3.body)[N.dev.cert.memberId]!.at;
  assert.equal(departedOf(d3.body)[N.dev.cert.memberId]?.reason, "disabled");
  await new Promise((r) => setTimeout(r, 5));
  const t0 = Date.now();
  assert.equal((await post(`/v1/firm/members/${N.aid}/remove`, {}, A.session)).status, 200);
  const d4 = await directory();
  const n4 = departedOf(d4.body)[N.dev.cert.memberId]!;
  assert.equal(n4.reason, "removed");
  assert.ok(Date.parse(n4.at) >= t0 && Date.parse(n4.at) > Date.parse(atN), `停用 → 移出：时刻改为移出时刻（${atN} → ${n4.at}）`);
  assert.ok(d4.body.version > d3.body.version);
  // 没有变化：版本不动（重复取同一份）
  const d5 = await directory();
  assert.equal(d5.body.version, d4.body.version);
  assert.deepEqual(d5.body.departed_members, d4.body.departed_members);
});

test("D2：网关订阅只给 tid + uid；订阅器 departedMember 按新鲜度（过旧按没离开）；跨租户不串；启用后撤出", async () => {
  const f = await feed();
  const mine = (f.departed_members ?? []).filter((d) => d.tid === A.tid);
  assert.ok(mine.some((d) => d.uid === M.dev.cert.memberId));
  for (const d of f.departed_members ?? []) assert.deepEqual(Object.keys(d).sort(), ["tid", "uid"], "订阅里不给原因与时刻");
  const sub = new GatewayFeedSubscriber({ url: `${base}/v1/feed/gateway`, serviceSecret: SECRET, keys: cpKeys(), minRefreshMs: 0, maxStaleMs: 300 });
  assert.equal(sub.fresh(), false, "还没取过：不新鲜");
  assert.equal(sub.departedMember(A.tid, M.dev.cert.memberId), false);
  await sub.refresh();
  assert.equal(sub.stats.rejected, 0);
  assert.equal(sub.fresh(), true);
  assert.equal(sub.departedMember(A.tid, M.dev.cert.memberId), true);
  assert.equal(sub.departedMember(A.tid, Q.dev.cert.memberId), true);
  assert.equal(sub.departedMember(A.tid, L.dev.cert.memberId), false, "在用的不算");
  assert.equal(sub.departedMember(B.tid, M.dev.cert.memberId), false, "按租户区分");
  // 过旧：一律按没离开（放宽类判定）
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(sub.fresh(), false);
  assert.equal(sub.departedMember(A.tid, M.dev.cert.memberId), false, "订阅过旧：不据此开放接手");
  // 启用 → 下一份订阅撤出
  assert.equal((await post(`/v1/firm/members/${M.aid}/enable`, {}, A.session)).status, 200);
  await sub.refresh();
  assert.equal(sub.departedMember(A.tid, M.dev.cert.memberId), false, "启用即撤出");
  assert.equal((await post(`/v1/firm/members/${M.aid}/remove`, {}, A.session)).status, 200);
  await sub.refresh();
  assert.equal(sub.departedMember(A.tid, M.dev.cert.memberId), true, "再移出又进名单");
});

test("D4：0.12.0 内核的目录校验不拒收新目录；离开名单不进摘要（同一版本重签摘要不变）；cp-signer 校验新字段格式", async () => {
  const { env, body } = await directory();
  assert.ok((body.departed_members ?? []).length > 0, "这份目录带离开名单");
  const old = acceptedBy0120(env, A.tid);
  assert.equal(old.ok, true, "0.12.0 的规则照常接受");
  // 同一版本、不带新字段的同一份目录：0.12.0 / 0.13.0 算出的摘要一致——客户端先用 0.12.0 接受过这一版、升级后再收到同一版也不会误报“同一版本内容不同”
  const { departed_members: _dm, ...withoutNew } = body;
  void _dm;
  const plain = cp.ops.seal("kwl-device-directory", withoutNew);
  assert.equal(acceptedBy0120(plain, A.tid).digest, old.digest);
  // cp-signer：带合格的离开名单照常签；缺省（1.8.0 控制面的目录）照常签；格式不对拒签
  const now = Date.parse(body.issued_at);
  assert.equal(checkEnvelopeBody("kwl-device-directory", body, now), null);
  assert.equal(checkEnvelopeBody("kwl-device-directory", withoutNew, now), null);
  assert.equal(checkEnvelopeBody("kwl-device-directory", { ...body, departed_members: [{ uid: 1 }] }, now), "directory_departed_invalid");
  assert.equal(checkEnvelopeBody("kwl-device-directory", { ...body, departed_members: "x" }, now), "directory_departed_invalid");
  const f = await feed();
  assert.equal(checkEnvelopeBody("kwl-gateway-feed", f, Date.parse(f.issued_at)), null);
  assert.equal(checkEnvelopeBody("kwl-gateway-feed", { ...f, departed_members: [{ tid: 1 }] }, Date.parse(f.issued_at)), "feed_malformed");
  // 名单的纯函数：不合格的丢掉、同一成员只取第一条
  assert.deepEqual(
    departedMembersOf([{ uid: "usr_x_a", at: "2026-11-28T00:00:00.000Z", reason: "removed" }, { uid: "usr_x_a", at: "2026-11-28T00:00:00.000Z", reason: "left" }, { uid: "bad id", at: "2026-11-28T00:00:00.000Z", reason: "removed" }, { uid: "usr_x_b", at: "x", reason: "left" }, { uid: "usr_x_c", at: "2026-11-28T00:00:00.000Z", reason: "gone" }]),
    [{ uid: "usr_x_a", at: "2026-11-28T00:00:00.000Z", reason: "removed" }],
  );
  assert.deepEqual(departedMembersOf(undefined), []);
});

test("D5：重启后名单与时刻照旧、版本不再跳；状态里残留的（只回滚代码到 1.8.0 期间被启用）下一次核对即撤出", async () => {
  const d0 = await directory();
  await stop();
  await start();
  const d1 = await directory();
  assert.equal(d1.body.version, d0.body.version, "重启后版本不跳");
  assert.deepEqual(d1.body.departed_members, d0.body.departed_members, "名单与时刻照旧");
  // 模拟“回滚到 1.8.0 期间丙被启用”：1.8.0 原样保留 departed、只改了账号状态（先停下，再改落盘的状态）
  await stop();
  const saved = JSON.parse(store.load()!);
  const acc = (saved.accounts as any[]).find((x) => x.aid === M.aid);
  Object.assign(acc, { status: "active", disabled_by: null, disabled_kind: null });
  const t = (saved.tenants as any[]).find((x) => x.tid === A.tid);
  assert.ok(t.departed?.[M.dev.cert.memberId], "落盘的租户记录里有离开名单（普通对象）");
  store.save(JSON.stringify(saved));
  await start();
  const d2 = await directory();
  assert.ok(d2.body.version > d1.body.version, "核对出变化：版本升高");
  assert.equal(departedOf(d2.body)[M.dev.cert.memberId], undefined, "已启用的撤出");
  assert.ok(departedOf(d2.body)[Q.dev.cert.memberId], "其余照旧");
});

/**
 * 第 76 批（第二轮评分环境准备时发现）：团队成员用账号在新电脑上登录——登录时按第 71 批（D-298）的口径放行（同时登录的电脑没满，
 * 回 needs_device_join 与认领凭据），走到入组申请（POST /v1/join-requests）却按“登记过、未移除的电脑数”比“同时登录上限”拒绝：
 * 早已不登录的残留电脑占着名额，提示让人“去别的设备上解绑”，界面也不列出是哪几台。
 * 现在入组申请与登录同一口径（deviceRoomOf）：只按同时登录数（另有登记数封顶）；真满了才拒，并附上电脑列表。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sign } from "node:crypto";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate } from "@zr-legal/keys";
import { enrollProofBytes, joinProofBytes, signDeviceRequest } from "@zr-legal/firm-trust";
import { accountDeviceId, createControlPlane, devControlPlaneKeys, UsageBook, type ControlPlane } from "../src/index.ts";

const PW = "Lawyer2026secure";
let cp: ControlPlane;
let base = "";
before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys: devControlPlaneKeys(), serviceSecret: "b76-join-room-secret-0123456789abcdef", usageBook: new UsageBook({ dir: join(mkdtempSync(join(tmpdir(), "kwl-b76jr-")), "usage") }) });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});
const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
};

/** 律所根签了证书的一台电脑（这个账号登记过的电脑）。 */
function device(tid: string, rootPriv: string, memberId: string, deviceId: string) {
  const k = generateDeviceKeys();
  const cert = issueDeviceCertificate(rootPriv, { certId: `cert_${deviceId}`, memberId, deviceId, role: "admin", signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 86400_000).toISOString() });
  const call = async (method: string, path: string, body?: unknown, session?: string) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const h = signDeviceRequest({ method, path, body: raw, tid, deviceId, signPrivateKeyPem: k.signPrivateKeyPem });
    const r = await fetch(`${base}${path}`, { method, headers: { ...h, ...(raw ? { "content-type": "application/json" } : {}), ...(session ? { "x-kwl-session": session } : {}) }, ...(raw ? { body: raw } : {}) });
    return { status: r.status, json: (await r.json()) as any };
  };
  return { id: deviceId, call, register: (session?: string) => call("POST", "/v1/devices/register", { tid, cert }, session) };
}

/** 自助注册的团队（律所根在“本机”生成）；第 1 台电脑已登记、登录中。 */
async function team(email: string) {
  const reg = await post("/v1/auth/register", { email, password: PW, name: "管理员", org_name: `入组口径 ${email}`, client: { version: "0.15.0", platform: "win32" } });
  assert.equal(reg.status, 200, JSON.stringify(reg.json));
  const onb = reg.json.onboarding;
  assert.equal(onb.state, "needs_founder_setup");
  const tid = onb.claim.tid as string;
  const root = generateFirmRoot();
  const ts = Date.now();
  const en = await post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof: sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url"), activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret });
  assert.equal(en.status, 200, JSON.stringify(en.json));
  const slug = onb.member.slug as string;
  const memberId = `usr_${tid.slice(4)}_${slug}`;
  const a = device(tid, root.privateKeyPem, memberId, accountDeviceId(tid.slice(4), slug, 1));
  assert.equal((await a.register(reg.json.session_token)).status, 200);
  cp.ops.account(email)!.device_limit = 2;
  return { tid, root, slug, memberId, a };
}
/** 没有设备签名的新电脑登录（拿到入组认领凭据），再按凭据提交入组申请。 */
async function newComputer(email: string, tid: string) {
  const li = await post("/v1/auth/login", { email, password: PW, client: { version: "0.15.0", platform: "darwin" } });
  assert.equal(li.status, 200, JSON.stringify(li.json));
  const onb = li.json.onboarding;
  return {
    onb,
    join: async () => {
      const k = generateDeviceKeys();
      const proof = sign(null, joinProofBytes({ tid, activationId: onb.claim.activation_id, deviceId: onb.device_id, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem }), k.signPrivateKeyPem).toString("base64url");
      return post("/v1/join-requests", { tid, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, device_id: onb.device_id, sign_pub: k.signPublicKeyPem, enc_pub: k.encPublicKeyPem, proof });
    },
  };
}

test("登记过 2 台、只有 1 台登录中（上限 2）：新电脑的入组申请照常受理（修复前在这里报“账号的设备数已满”）", async () => {
  const email = "b76jr-stale@example.cn";
  const f = await team(email);
  // 这个账号登记过的另一台电脑：早已不登录（没有会话）
  const stale = device(f.tid, f.root.privateKeyPem, f.memberId, accountDeviceId(f.tid.slice(4), f.slug, 2));
  assert.equal((await stale.register()).status, 200);
  const nc = await newComputer(email, f.tid);
  assert.equal(nc.onb.state, "needs_device_join", "登录按同时登录数放行");
  assert.equal(nc.onb.devices_registered, 2);
  assert.equal(nc.onb.devices_used, 1);
  const jr = await nc.join();
  assert.equal(jr.status, 200, `入组申请与登录同一口径：${JSON.stringify(jr.json)}`);
  assert.ok(jr.json.join_request_id);
});

test("登录之后另一台电脑也登录上了（同时登录已满）：入组申请拒绝，说明按同时登录数，并附上电脑列表", async () => {
  const email = "b76jr-full@example.cn";
  const f = await team(email);
  const b = device(f.tid, f.root.privateKeyPem, f.memberId, accountDeviceId(f.tid.slice(4), f.slug, 2));
  assert.equal((await b.register()).status, 200);
  const nc = await newComputer(email, f.tid);
  assert.equal(nc.onb.state, "needs_device_join");
  // 这时 B 登录上（已登记的电脑，带签名登录 → ready 并绑定），同时登录 2 台 = 上限
  const lb = await b.call("POST", "/v1/auth/login", { email, password: PW, client: { version: "0.15.0", platform: "darwin" }, account_switch: true });
  assert.equal(lb.status, 200, JSON.stringify(lb.json));
  assert.equal(lb.json.onboarding.state, "ready");
  const jr = await nc.join();
  assert.equal(jr.status, 409, JSON.stringify(jr.json));
  assert.equal(jr.json.error.code, "device_limit");
  assert.match(jr.json.error.message, /同时登录的电脑已达上限（2 台），请选一台退出登录/);
  assert.equal(jr.json.limit_kind, "signed_in");
  assert.deepEqual((jr.json.devices as any[]).map((d) => d.device_id).sort(), [f.a.id, b.id].sort(), "附上电脑列表");
});

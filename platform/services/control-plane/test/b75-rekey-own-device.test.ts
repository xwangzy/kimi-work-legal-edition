/**
 * 第 75 批（V49）安全审查 SR75-P2-1：D-335 换钥只能换“本人这台电脑”的。
 * 原来只核“会话成员 = 新证书上的成员”：持律所根的管理员用自己 10 分钟内的桌面会话，给同事的设备编号签一张写自己名字、带新钥的证书，
 * 登记即 200，同事那台电脑此后每个签名请求 401、被打进“需要重新验证”。现在还要求已登记的这个编号就是会话这名成员的、会话若绑了电脑也必须是这个编号。
 * 真实进程内控制面（127.0.0.1 真实监听），设备签名与律所根证书都是真的。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate } from "../../../packages/keys/src/index.ts";
import { enrollProofBytes, signDeviceRequest } from "../../../packages/firm-trust/src/index.ts";
import { accountDeviceId, createControlPlane, devControlPlaneKeys } from "../src/index.ts";
import { call, devStaffOf, staffClient } from "./staff-fixture.ts";

const PW = "Lawyer2026secure";
let cp: any;
let base = "";
const ops = staffClient(() => base);
before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys: devControlPlaneKeys(), serviceSecret: "b75-rekey-own-device-secret-000000000000", devStaff: devStaffOf({ op_sr1: ["operator"], op_sr2: ["issuer"] }), opsAccessLog: () => {} });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});

test("持律所根的管理员不能用自己的新会话给同事的设备编号换钥（409、目录不动、同事电脑照常）；本人编号无会话 / 用别人会话仍 409", async () => {
  const tid = "ten_srrekey";
  assert.equal((await ops("op_sr1", "POST", "/v1/ops/tenants", { tid, name: "SR rekey", edition: "firm", seats: 5 })).status, 200);
  const code = (await ops("op_sr2", "POST", `/v1/ops/tenants/${tid}/activation-codes`, { member_slug: "boss" })).json.code as string;
  const reg = await call(base, "POST", "/v1/auth/register", { email: "boss@srrekey.example", password: PW, name: "Boss", code });
  assert.equal(reg.status, 200, reg.text);
  const bossSession = reg.json.session_token as string;
  const fr = generateFirmRoot();
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, fr.publicKeyPem, ts), fr.privateKeyPem).toString("base64url");
  assert.equal((await call(base, "POST", "/v1/enroll", { tid, root_public_key_pem: fr.publicKeyPem, ts, proof, activation_id: reg.json.onboarding.claim.activation_id, claim_secret: reg.json.onboarding.claim.claim_secret })).status, 200);
  const mk = (deviceId: string, memberSlug: string, role: Parameters<typeof issueDeviceCertificate>[1]["role"] = "lawyer") => {
    const k = generateDeviceKeys();
    const cert = issueDeviceCertificate(fr.privateKeyPem, { certId: `c_${deviceId}_${memberSlug}_${Math.random().toString(36).slice(2, 8)}`, memberId: `usr_srrekey_${memberSlug}`, deviceId, role, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 86400_000 * 365).toISOString() });
    return { k, deviceId, cert };
  };
  const register = async (d: ReturnType<typeof mk>, extra: Record<string, unknown> = {}, session?: string) => {
    const raw = JSON.stringify({ tid, cert: d.cert, client: { version: "0.14.0" }, ...extra });
    const h = signDeviceRequest({ method: "POST", path: "/v1/devices/register", body: raw, tid, deviceId: d.deviceId, signPrivateKeyPem: d.k.signPrivateKeyPem });
    const r = await fetch(`${base}/v1/devices/register`, { method: "POST", headers: { ...h, "content-type": "application/json", ...(session ? { "x-kwl-session": session } : {}) }, body: raw });
    return { status: r.status, text: await r.text() };
  };
  const signedGet = async (d: ReturnType<typeof mk>, path: string) => {
    const h = signDeviceRequest({ method: "GET", path, body: "", tid, deviceId: d.deviceId, signPrivateKeyPem: d.k.signPrivateKeyPem });
    const r = await fetch(`${base}${path}`, { headers: h });
    return { status: r.status, text: await r.text() };
  };

  // 管理员自己的电脑（会话绑到它）
  const bossDev = mk(accountDeviceId("srrekey", "boss", 1), "boss", "admin");
  assert.equal((await register(bossDev, {}, bossSession)).status, 200);
  // 同事 eve 的电脑（律所根签发，与正常入组批准后一样）
  const eveId = accountDeviceId("srrekey", "eve", 1);
  const eve = mk(eveId, "eve");
  assert.equal((await register(eve)).status, 200);
  assert.equal((await signedGet(eve, "/v1/directory")).status, 200, "同事电脑可用");

  // 对照：同一成员换钥但没带会话 → 409
  const eve2 = mk(eveId, "eve");
  const c1 = await register(eve2, { reverify: true });
  assert.equal(c1.status, 409, c1.text);
  // 对照：eve 的证书 + 管理员的会话 → 409
  const c2 = await register(eve2, { reverify: true }, bossSession);
  assert.equal(c2.status, 409, c2.text);

  // 攻击：管理员（持律所根）给同事 eve 的编号签一张写自己名字的新证书，带自己 10 分钟内的会话登记
  const hijack = mk(eveId, "boss", "admin");
  const r = await register(hijack, { reverify: true }, bossSession);
  assert.equal(r.status, 409, r.text);
  assert.match(r.text, /device_key_conflict/);
  const rec = cp.ops.tenant(tid).devices.get(eveId);
  assert.equal(rec.cert.memberId, "usr_srrekey_eve", "目录里这个编号仍是同事的");
  assert.equal(rec.cert.signPublicKeyPem, eve.cert.signPublicKeyPem, "公钥没被换掉");
  const after1 = await signedGet(eve, "/v1/directory");
  assert.equal(after1.status, 200, "同事那台电脑照常");
  // 管理员自己的电脑换钥（同一编号、自己的会话）：会话绑的就是这台电脑，照常通过
  const boss2 = mk(bossDev.deviceId, "boss", "admin");
  const own = await register(boss2, { reverify: true }, bossSession);
  assert.equal(own.status, 200, own.text);
});

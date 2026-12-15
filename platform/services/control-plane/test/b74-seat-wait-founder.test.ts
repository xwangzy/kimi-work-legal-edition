/**
 * 第 74 批（V48）修复 FX7：真实端到端验收 B 的 QB-5、QB-7（10-真实端到端验收-B.md 缺陷表、B5、B8）。
 *
 * QB-5（P1）根因：/v1/seat-token 先按“每台电脑每整点小时 12 次”计数、再判有没有席位——等席位的电脑每次同步都来问、每次都被拒，
 *   这些拒绝也占了限额，很快被限流；席位分到后要等到下一个整点才拿得到（实测 37 分钟）。
 *   S1 没有席位的答复（no_seat）不消耗限额：同一台电脑连问 20 次都只答 no_seat，不会 429；分到席位后第一次就签出。
 *   S2 限额只按真正签发计：签满 12 张后第 13 张 429，附到下一个整点的秒数（retry_after_s）；支持 / 通知 / 中继凭据同一口径。
 *   S3 登记答复如实带“这名成员有没有席位”（客户端据此在没有席位时不去取席位令牌）。
 *
 * QB-7（P1）根因：/v1/activation/redeem 不看律所是否要求账号登录就认领，客户端随即登记律所根、消耗创始码——律所根登记在一台没有账号的电脑上，
 *   之后同码、新码都被“根已登记即拒创始码”挡住，律所卡死。
 *   F1 要求账号登录的律所：redeem 答 409 account_required（next = register），码不认领、不消耗；同一个码在注册页填写照常成为创始管理员。
 *   F2 不要求账号登录的旧律所：redeem 照旧。
 *   F3 卡死律所的恢复出路“重置开通”：只给客户运营（开通专员 403）、要复核（401 reauth_required）、要输入客户编号；
 *      前提是律所根已登记且没有任何管理员账号——重置前新创始码照旧被拒（不放宽“根已登记即拒创始码”）；
 *      重置后作废旧根签发的电脑、收回没有账号的名额（旧席位编号照旧按吊销下发）、作废还没用的码；开通专员重发创始码，负责人注册即开通，
 *      同一成员编号的新电脑分到新席位、签出席位令牌；已有管理员后不能再重置；律所流水记“重置开通”（只有件数）。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceRole } from "@zr-legal/keys";
import { enrollProofBytes, firmBundleBytes, openEnvelope, publicKeyMap, signDeviceRequest, type DirectoryBody, type GatewayFeedBody } from "@zr-legal/firm-trust";
import { createAuditLog, createControlPlane, devControlPlaneKeys, type ControlPlane } from "../src/index.ts";
import { call as rawCall, devStaffOf, staffEmail, staffToken } from "./staff-fixture.ts";

const SECRET = "b74-fx7-service-secret-0123456789abcdef";
const PW = "Lawyer2026secure";
// op_7701 客户运营（登录即复核）；op_7702 开通专员；op_7703 客户运营（登录后不复核）
const PEOPLE = { op_7701: ["operator"], op_7702: ["issuer"], op_7703: ["operator"] } as const;
const keys = devControlPlaneKeys();
const auditLog = createAuditLog();
let cp: ControlPlane;
let base = "";
const tokens = new Map<string, string>();

before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys, serviceSecret: SECRET, auditLog, devStaff: devStaffOf(Object.fromEntries(Object.entries(PEOPLE).map(([k, v]) => [k, [...v]]))) });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  for (const who of Object.keys(PEOPLE)) tokens.set(who, await staffToken(base, staffEmail(who), { reauth: who !== "op_7703" }));
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});

const ops = async (who: keyof typeof PEOPLE, method: string, path: string, body?: unknown) => {
  const r = await rawCall(base, method, path, body, { authorization: `Bearer ${tokens.get(who)}` });
  return { status: r.status, json: r.json };
};
const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
};

function device(tid: string, rootPriv: string, memberId: string, deviceId: string, role: DeviceRole = "admin") {
  const k = generateDeviceKeys();
  const cert = issueDeviceCertificate(rootPriv, { certId: `cert_${deviceId}_${Math.random().toString(36).slice(2, 8)}`, memberId, deviceId, role, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() });
  const call = async (method: string, path: string, body?: unknown, session?: string) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const h = signDeviceRequest({ method, path, body: raw, tid, deviceId, signPrivateKeyPem: k.signPrivateKeyPem });
    const r = await fetch(`${base}${path}`, { method, headers: { ...h, ...(raw ? { "content-type": "application/json" } : {}), ...(session ? { "x-kwl-session": session } : {}) }, ...(raw ? { body: raw } : {}) });
    return { status: r.status, json: (await r.json()) as any };
  };
  return { cert, call, register: (session?: string) => call("POST", "/v1/devices/register", { tid, cert, client: { version: "0.13.0" } }, session) };
}

async function enroll(tid: string, root: { publicKeyPem: string; privateKeyPem: string }, claim?: { activation_id: string; claim_secret: string }) {
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const recovery = generateFirmRoot();
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  return post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, firm_bundle, ...(claim ?? {}) });
}

test("QB-5 S1～S3：没有席位的答复不占签发限额；限额只按真正签发计，429 附到下一个整点的秒数；登记答复带有没有席位", async () => {
  const tid = "ten_fx7seat";
  cp.ops.createTenant({ activationRequired: false, tid, edition: "team", seats: 1 });
  const root = generateFirmRoot();
  assert.equal((await enroll(tid, root)).status, 200);
  const a = device(tid, root.privateKeyPem, "usr_fx7seat_a", "dev_fx7seat_a");
  const b = device(tid, root.privateKeyPem, "usr_fx7seat_b", "dev_fx7seat_b", "lawyer");
  assert.equal(typeof (await a.register()).json.seat, "string", "A 先登记：分到唯一的席位");
  assert.equal((await b.register()).json.seat, null, "S3：席位已满，B 的登记答复如实写没有席位");
  // S1：等席位的电脑反复来问（原来第 13 次起 429，直到下一个整点）
  for (let i = 0; i < 20; i++) {
    const r = await b.call("POST", "/v1/seat-token", {});
    assert.deepEqual([r.status, r.json.error?.code], [402, "no_seat"], `第 ${i + 1} 次`);
  }
  for (const kind of ["relay-token", "notify-token", "support-token"]) {
    for (let i = 0; i < 13; i++) assert.equal((await b.call("POST", `/v1/${kind}`, {})).json.error?.code, "no_seat", `${kind} 第 ${i + 1} 次`);
  }
  // 管理员把 A 的席位释放、B 登记即分到（与控制台“分配席位”同一效果）——第一次请求就签出
  cp.ops.revokeSeat(tid, "usr_fx7seat_a");
  assert.equal(typeof (await b.register()).json.seat, "string", "空出席位后 B 再登记即分到");
  assert.equal((await b.call("POST", "/v1/seat-token", {})).status, 200, "分到席位后立即签出（不再等到下一个整点）");
  assert.equal((await b.call("POST", "/v1/relay-token", {})).status, 200, "中继凭据同样不被之前的拒绝占用限额");
  // S2：限额照旧防签发滥用——一小时内签满 12 张后第 13 张 429，附到下一个整点的秒数
  let last = 0;
  for (let i = 0; i < 11; i++) last = (await b.call("POST", "/v1/seat-token", {})).status;
  assert.equal(last, 200, "第 12 张仍签出");
  const over = await b.call("POST", "/v1/seat-token", {});
  assert.deepEqual([over.status, over.json.error.code], [429, "rate_limited"]);
  const wait = over.json.error.retry_after_s;
  assert.ok(Number.isSafeInteger(wait) && wait >= 1 && wait <= 3600, String(wait));
  assert.ok(Math.abs(Date.now() + wait * 1000 - Math.ceil(Date.now() / 3600_000) * 3600_000) < 5_000, "等到下一个整点");
});

test("QB-7 F1～F2：要求账号登录的律所，“使用开通码”不认领不消耗、答 account_required；注册页填同一个码成为创始管理员；旧律所照旧", async () => {
  const created = await ops("op_7701", "POST", "/v1/ops/tenants", { tid: "ten_fx7firm", edition: "firm", seats: 4, name: "清越律师事务所（FX7）" });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  assert.equal(created.json.tenant.accounts_required, true, "运营开通的律所版缺省要求账号登录");
  const code = await ops("op_7702", "POST", "/v1/ops/tenants/ten_fx7firm/activation-codes", {});
  assert.equal(code.status, 200, JSON.stringify(code.json));
  const red = await post("/v1/activation/redeem", { code: code.json.code });
  assert.deepEqual([red.status, red.json.error.code, red.json.error.next], [409, "account_required", "register"]);
  assert.match(red.json.error.message, /注册/);
  const rec = cp.ops.tenant("ten_fx7firm")!.activations.get(code.json.activation_id)!;
  assert.deepEqual([rec.status, rec.claim_hash ?? null, rec.redeem_count ?? 0], ["open", null, 0], "码没有认领、没有消耗");
  assert.equal(cp.ops.tenant("ten_fx7firm")!.root_public_key_pem, null, "律所根没有登记");
  // 错码仍是同一句（不因这项改动多透露）
  assert.equal((await post("/v1/activation/redeem", { code: "0000-0000-0000-0000-0000" })).json.error.code, "code_invalid");
  // 注册页填同一个码：建账号与认领在同一个请求里 → 创始管理员
  const reg = await post("/v1/auth/register", { email: "xu.qingyue@fx7.example.cn", password: PW, name: "许清越", code: code.json.code, client: { version: "0.13.0", platform: "darwin" } });
  assert.equal(reg.status, 200, JSON.stringify(reg.json));
  assert.equal(reg.json.onboarding.state, "needs_founder_setup");
  assert.equal(reg.json.account.role, "admin");
  const claim = reg.json.onboarding.claim;
  const root = generateFirmRoot();
  assert.equal((await enroll("ten_fx7firm", root, { activation_id: claim.activation_id, claim_secret: claim.claim_secret })).status, 200);
  assert.equal(cp.ops.tenant("ten_fx7firm")!.activations.get(code.json.activation_id)!.status, "consumed");
  const dev = device("ten_fx7firm", root.privateKeyPem, `usr_fx7firm_${claim.member.slug}`, `dev_fx7firm_${claim.member.slug}`);
  const r1 = await dev.register(reg.json.session_token);
  assert.equal(r1.status, 200, JSON.stringify(r1.json));
  assert.equal((await dev.call("POST", "/v1/seat-token", {}, reg.json.session_token)).status, 200, "创始管理员的电脑签出席位令牌（AI 可用）");

  // F2：不要求账号登录的旧律所，“使用开通码”照旧
  const old = await ops("op_7701", "POST", "/v1/ops/tenants", { tid: "ten_fx7old", edition: "team", seats: 2, accounts_required: false });
  assert.equal(old.status, 200);
  const c2 = await ops("op_7702", "POST", "/v1/ops/tenants/ten_fx7old/activation-codes", {});
  const red2 = await post("/v1/activation/redeem", { code: c2.json.code });
  assert.equal(red2.status, 200, JSON.stringify(red2.json));
  assert.equal(red2.json.kind, "founder");
});

test("QB-7 F3：卡死律所（律所根已登记、没有任何管理员账号）经“重置开通”恢复：职责分离、复核、确认、审计；之后重发创始码注册即开通", async () => {
  const tid = "ten_fx7stuck";
  // 造出验收 B5-③ 的卡死状态：旧客户端在“使用开通码”里开通（这里先让律所不要求账号登录，兑换、登记根与电脑后再改回要求账号登录）
  assert.equal((await ops("op_7701", "POST", "/v1/ops/tenants", { tid, edition: "firm", seats: 4, name: "卡住律师事务所", accounts_required: false })).status, 200);
  const c1 = await ops("op_7702", "POST", `/v1/ops/tenants/${tid}/activation-codes`, {});
  const red = await post("/v1/activation/redeem", { code: c1.json.code });
  assert.equal(red.status, 200);
  const oldRoot = generateFirmRoot();
  assert.equal((await enroll(tid, oldRoot, { activation_id: red.json.activation_id, claim_secret: red.json.claim_secret })).status, 200);
  const slug = red.json.member.slug;
  const oldDev = device(tid, oldRoot.privateKeyPem, `usr_fx7stuck_${slug}`, `dev_fx7stuck_${slug}`);
  const oldReg = await oldDev.register();
  assert.equal(oldReg.status, 200);
  const oldSid = oldReg.json.seat as string;
  assert.match(oldSid, /^seat_/);
  assert.equal((await oldDev.call("POST", "/v1/seat-token", {})).status, 200, "（旧客户端时代）这台电脑签出过席位令牌");
  assert.equal((await ops("op_7701", "POST", `/v1/ops/tenants/${tid}/accounts-required`, { required: true })).status, 200);
  // 卡死：新创始码在注册页被拒（根已登记即拒创始码——这一条不放宽）
  const c2 = await ops("op_7702", "POST", `/v1/ops/tenants/${tid}/activation-codes`, {});
  const blocked = await post("/v1/auth/register", { email: "stuck.founder@fx7.example.cn", password: PW, name: "许清越", code: c2.json.code, client: { version: "0.13.0", platform: "darwin" } });
  assert.deepEqual([blocked.status, blocked.json.error.code], [400, "code_invalid"]);

  // 控制台看得到能重置
  const d0 = await ops("op_7701", "GET", `/v1/ops/tenants/${tid}`);
  assert.deepEqual(d0.json.activation_reset, { allowed: true, reason: null });
  assert.equal(d0.json.tenant.root_enrolled, true);
  // 职责分离：开通专员不能重置；客户运营要复核；要输入客户编号
  const byIssuer = await ops("op_7702", "POST", `/v1/ops/tenants/${tid}/activation-reset`, { confirm: tid });
  assert.deepEqual([byIssuer.status, byIssuer.json.error.code, byIssuer.json.error.need], [403, "perm_denied", "tenant.manage"]);
  const noReauth = await ops("op_7703", "POST", `/v1/ops/tenants/${tid}/activation-reset`, { confirm: tid });
  assert.deepEqual([noReauth.status, noReauth.json.error.code], [401, "reauth_required"], "危险操作：本会话 10 分钟内要复核过");
  const wrong = await ops("op_7701", "POST", `/v1/ops/tenants/${tid}/activation-reset`, { confirm: "ten_other" });
  assert.deepEqual([wrong.status, wrong.json.error.code], [400, "confirm_mismatch"]);
  assert.ok(cp.ops.tenant(tid)!.root_public_key_pem, "被拒的请求不改任何状态");

  const reset = await ops("op_7701", "POST", `/v1/ops/tenants/${tid}/activation-reset`, { confirm: tid });
  assert.equal(reset.status, 200, JSON.stringify(reset.json));
  assert.deepEqual([reset.json.devices, reset.json.seats, reset.json.codes, reset.json.join_requests], [1, 1, 1, 0], "1 台电脑、1 个名额、1 张没用的新码");
  assert.equal(reset.json.tenant.root_enrolled, false);
  assert.equal(reset.json.tenant.status, "pending");
  const t = cp.ops.tenant(tid)!;
  assert.equal(t.devices.size, 0);
  assert.equal(t.seatsByUser.size, 0);
  assert.deepEqual(t.retired_seats, [oldSid]);
  assert.equal(t.activations.get(c2.json.activation_id)!.status, "revoked", "重置前发的没用过的码一并作废（重新开通要开通专员再发）");
  // 旧席位编号照旧按吊销下发（网关拒收旧席位令牌）
  const feedRes = await fetch(`${base}/v1/feed/gateway`, { headers: { authorization: `Bearer ${SECRET}` } });
  const feed = openEnvelope<GatewayFeedBody>(await feedRes.json(), "kwl-gateway-feed", publicKeyMap(cp.publicKeys.envelope));
  assert.ok(feed.ok && feed.body.revoked_seats.includes(oldSid), "旧席位编号仍在网关订阅的吊销席位里");
  // 旧电脑：律所根已撤下，登记被拒；没有认领凭据也登记不回旧根（码已用、新码已作废）
  assert.equal((await oldDev.register()).json.error.code, "root_not_enrolled");
  assert.equal((await enroll(tid, oldRoot)).json.error.code, "claim_invalid");
  assert.equal((await enroll(tid, oldRoot, { activation_id: red.json.activation_id, claim_secret: red.json.claim_secret })).json.error.code, "claim_invalid", "旧的认领凭据（码已用掉）不能再登记旧根");
  // 律所流水：重置开通，执行者是客户运营，只有件数
  const recs = auditLog.list(tid, 0, 1000);
  const r = recs.find((x) => x.action === "tenant.activation_reset")!;
  assert.ok(r, recs.map((x) => x.action).join(","));
  assert.deepEqual([r.actor.kind, r.actor.id, r.result, r.detail], ["ops", cp.ops.staff(staffEmail("op_7701"))!.aid, "ok", { devices: 1, seats: 1, codes: 1, join_requests: 0 }]);

  // 恢复：开通专员重发创始码 → 负责人注册即开通 → 同一成员编号的新电脑（新律所根签发）登记、分到新席位、签出席位令牌
  const c3 = await ops("op_7702", "POST", `/v1/ops/tenants/${tid}/activation-codes`, {});
  assert.equal(c3.status, 200);
  const reg = await post("/v1/auth/register", { email: "stuck.founder@fx7.example.cn", password: PW, name: "许清越", code: c3.json.code, client: { version: "0.13.0", platform: "darwin" } });
  assert.equal(reg.status, 200, JSON.stringify(reg.json));
  assert.equal(reg.json.onboarding.state, "needs_founder_setup");
  const claim = reg.json.onboarding.claim;
  const newRoot = generateFirmRoot();
  assert.equal((await enroll(tid, newRoot, { activation_id: claim.activation_id, claim_secret: claim.claim_secret })).status, 200);
  const newDev = device(tid, newRoot.privateKeyPem, `usr_fx7stuck_${claim.member.slug}`, `dev_fx7stuck_${claim.member.slug}`);
  assert.equal(newDev.cert.deviceId, oldDev.cert.deviceId, "缺省成员标识相同：新电脑用的是同一个设备编号");
  const nr = await newDev.register(reg.json.session_token);
  assert.equal(nr.status, 200, JSON.stringify(nr.json));
  assert.ok(typeof nr.json.seat === "string" && nr.json.seat !== oldSid, "分到新席位（旧席位编号不复用）");
  const st = await newDev.call("POST", "/v1/seat-token", {}, reg.json.session_token);
  assert.equal(st.status, 200, JSON.stringify(st.json));
  // 新电脑取到的设备目录：只有新根签发的电脑，旧席位列为吊销
  const dir = openEnvelope<DirectoryBody>((await newDev.call("GET", "/v1/directory")).json, "kwl-device-directory", publicKeyMap(cp.publicKeys.envelope));
  assert.ok(dir.ok);
  if (dir.ok) {
    assert.deepEqual(dir.body.devices.map((x) => x.deviceId), [newDev.cert.deviceId]);
    assert.ok(dir.body.revoked_seats.includes(oldSid));
    assert.ok(!dir.body.revoked_seats.includes(nr.json.seat));
  }
  // 已有管理员账号：不能再重置
  const again = await ops("op_7701", "POST", `/v1/ops/tenants/${tid}/activation-reset`, { confirm: tid });
  assert.deepEqual([again.status, again.json.error.code], [409, "has_admin"]);
  assert.deepEqual((await ops("op_7701", "GET", `/v1/ops/tenants/${tid}`)).json.activation_reset, { allowed: false, reason: "has_admin" });
});

test("QB-7 F3 前提：还没开通的、不要求账号登录的律所不适用重置", async () => {
  assert.equal((await ops("op_7701", "POST", "/v1/ops/tenants", { tid: "ten_fx7fresh", edition: "firm", seats: 2 })).status, 200);
  const r = await ops("op_7701", "POST", "/v1/ops/tenants/ten_fx7fresh/activation-reset", { confirm: "ten_fx7fresh" });
  assert.deepEqual([r.status, r.json.error.code], [409, "not_enrolled"]);
  const tid = "ten_fx7legacy";
  cp.ops.createTenant({ activationRequired: false, tid, edition: "team", seats: 2 });
  assert.equal((await enroll(tid, generateFirmRoot())).status, 200);
  const r2 = await ops("op_7701", "POST", `/v1/ops/tenants/${tid}/activation-reset`, { confirm: tid });
  assert.deepEqual([r2.status, r2.json.error.code], [409, "reset_not_applicable"]);
  assert.ok(cp.ops.tenant(tid)!.root_public_key_pem, "旧租户的律所根不动");
});

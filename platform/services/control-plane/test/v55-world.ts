/**
 * V55 云端用例共用：真实控制面（缺省开两步验证与上游复核）、虚构的团队与成员（自助注册 → 升级团队 → 会话邀请 → 律所根签证书登记电脑）。
 * 时钟可拨：设备签名与动态码都按同一个时钟。
 */
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceCertificate } from "@zr-legal/keys";
import { enrollProofBytes, firmBundleBytes, openEnvelope, publicKeyMap, signDeviceRequest } from "@zr-legal/firm-trust";
import { accountDeviceId, createAuditLog, createControlPlane, devControlPlaneKeys, UsageBook, type ControlPlane, type ControlPlaneOptions } from "../src/index.ts";
import { totpAt } from "../src/totp.ts";
import { devStaffOf, staffEmail, STAFF_PW } from "./staff-fixture.ts";

export const SECRET = "v55-test-service-secret-0123456789abcdef";
export const PW = "Lawyer2026secure";
export interface R {
  status: number;
  json: any;
  text: string;
  headers: Headers;
}
export interface TestDevice {
  cert: DeviceCertificate;
  priv: string;
  call(method: string, path: string, body?: unknown, o?: { session?: string; tid?: string }): Promise<R>;
}
export interface Member {
  aid: string;
  uid: string;
  name: string;
  email: string;
  /** 桌面会话。 */
  session: string;
  dev: TestDevice;
}
export interface Team {
  tid: string;
  root: ReturnType<typeof generateFirmRoot>;
  admin: Member;
  m: Record<string, Member>;
}

export async function world(o: Partial<ControlPlaneOptions> = {}) {
  const keys = devControlPlaneKeys({ accountCa: true });
  const dir = mkdtempSync(join(tmpdir(), "kwl-v55-"));
  const usageBook = new UsageBook({ dir: join(dir, "usage") });
  const auditLog = createAuditLog();
  const w = { skew: 0 };
  const now = () => Date.now() + w.skew;
  const opts = (): ControlPlaneOptions => ({
    keys,
    auditLog,
    serviceSecret: SECRET,
    now,
    usageBook,
    recordsDir: join(dir, "records"),
    routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" },
    devStaff: devStaffOf({ op_9001: ["sysadmin"], op_9002: ["sysadmin"], op_9003: ["operator"] }),
    sms: { dryRunRevealAll: true },
    ...o,
  });
  let cp: ControlPlane = createControlPlane(opts());
  let base = "";
  const listen = async () => {
    await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  };
  await listen();
  const stop = async () => {
    cp.server.closeAllConnections();
    await new Promise<void>((r) => cp.server.close(() => r()));
  };
  const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<R> => {
    const raw = body === undefined ? undefined : JSON.stringify(body);
    const r = await fetch(`${base}${path}`, { method, headers: { ...(raw ? { "content-type": "application/json" } : {}), ...headers }, ...(raw ? { body: raw } : {}) });
    const text = await r.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: r.status, json, text, headers: r.headers };
  };
  /** 带会话调用（Bearer）。 */
  const as = (token: string, method: string, path: string, body?: unknown) => req(method, path, body, { authorization: `Bearer ${token}` });
  const service = (method: string, path: string, body?: unknown) => req(method, path, body, { authorization: `Bearer ${SECRET}` });
  const deviceOf = (tid: string, cert: DeviceCertificate, priv: string): TestDevice => ({
    cert,
    priv,
    call: (method, path, body, x = {}) => {
      const raw = body === undefined ? "" : JSON.stringify(body);
      const h = signDeviceRequest({ method, path, body: raw, tid: x.tid ?? tid, deviceId: cert.deviceId, signPrivateKeyPem: priv, now: now() });
      return req(method, path, body, { ...h, ...(x.session ? { "x-kwl-session": x.session } : {}) });
    },
  });
  /** 律所根签一张证书并登记。 */
  const enroll = async (t: { tid: string; root: Team["root"] }, who: { slug: string; role: string; session?: string }, n = 1): Promise<TestDevice> => {
    const k = generateDeviceKeys();
    const firm = t.tid.slice(4);
    const deviceId = accountDeviceId(firm, who.slug, n);
    const cert = issueDeviceCertificate(t.root.privateKeyPem, { certId: `cert_${deviceId}`, memberId: `usr_${firm}_${who.slug}`, deviceId, role: who.role as never, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(now()).toISOString(), expiresAt: new Date(now() + 365 * 86400_000).toISOString() });
    const d = deviceOf(t.tid, cert, k.signPrivateKeyPem);
    const r = await d.call("POST", "/v1/devices/register", { tid: t.tid, cert, client: { version: "0.19.0" } }, who.session ? { session: who.session } : {});
    assert.equal(r.status, 200, r.text);
    return d;
  };
  let seq = 0;
  const solo = async (name: string, org: string) => {
    const email = `p${++seq}-${Math.random().toString(36).slice(2, 8)}@v55.example`;
    const reg = await req("POST", "/v1/auth/register", { email, password: PW, name, org_name: org, client: { version: "0.19.0", platform: "win32" } });
    assert.equal(reg.status, 200, reg.text);
    const onb = reg.json.onboarding;
    const tid = onb.claim.tid as string;
    const root = generateFirmRoot();
    const recovery = generateFirmRoot();
    const ts = now();
    const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
    const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
    const e = await req("POST", "/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle });
    assert.equal(e.status, 200, e.text);
    const session = reg.json.session_token as string;
    const dev = await enroll({ tid, root }, { slug: onb.member.slug, role: "admin", session });
    const me: Member = { aid: reg.json.account.aid, uid: `usr_${tid.slice(4)}_${onb.member.slug}`, name, email, session, dev };
    return { tid, root, me };
  };
  /** 建一个团队：admin + 指定成员（各一台律所根签证书的电脑）。 */
  const team = async (org: string, people: [key: string, name: string, role: "partner" | "lawyer" | "assistant" | "admin"][]): Promise<Team> => {
    const s = await solo(`${org}管理员`, org);
    const up = await as(s.me.session, "POST", "/v1/workspace/upgrade", { name: org });
    assert.equal(up.status, 200, up.text);
    Object.assign(cp.ops.tenant(s.tid)!, { seats: 20 });
    const t: Team = { tid: s.tid, root: s.root, admin: s.me, m: {} };
    for (const [key, name, role] of people) {
      const inv = await as(s.me.session, "POST", "/v1/team/invites", { name, role: role === "admin" ? "partner" : role });
      assert.equal(inv.status, 200, inv.text);
      const email = `p${++seq}-${Math.random().toString(36).slice(2, 8)}@v55.example`;
      const r = await req("POST", "/v1/auth/register", { email, password: PW, name, team_invite_code: inv.json.code, client: { version: "0.19.0", platform: "win32" } });
      assert.equal(r.status, 200, r.text);
      const a = cp.ops.account(email)!;
      if (role === "admin") a.role = "admin";
      t.m[key] = { aid: a.aid, uid: `usr_${s.tid.slice(4)}_${a.member_slug}`, name, email, session: r.json.session_token, dev: null as never };
      t.m[key]!.dev = await enroll(t, { slug: a.member_slug, role: role === "admin" ? "admin" : "lawyer", session: r.json.session_token });
    }
    return t;
  };
  const secrets = new Map<string, string>();
  /** 当前动态码；每取一次时钟前拨 30 秒（同一个码只能用一次）。 */
  const code = (secret: string) => {
    w.skew += 30_000;
    return totpAt(secret, now());
  };
  /** 网页登录（走完两步验证，顺带算复核过）。 */
  const web = async (email: string, password = PW): Promise<string> => {
    const r = await req("POST", "/v1/auth/login", { email, password, client: { platform: "web" } });
    assert.equal(r.status, 200, r.text);
    const token = r.json.session_token as string;
    if (r.json.session.restricted === "mfa_enroll") {
      const s = await as(token, "POST", "/v1/auth/mfa/totp/setup", {});
      assert.equal(s.status, 200, s.text);
      secrets.set(email, s.json.secret);
      const e = await as(token, "POST", "/v1/auth/mfa/totp/enable", { code: code(s.json.secret) });
      assert.equal(e.status, 200, e.text);
    } else if (r.json.session.restricted === "mfa_verify") {
      const v = await as(token, "POST", "/v1/auth/mfa/verify", { code: code(secrets.get(email)!) });
      assert.equal(v.status, 200, v.text);
    } else {
      const v = await as(token, "POST", "/v1/auth/reauth", { password });
      assert.equal(v.status, 200, v.text);
    }
    return token;
  };
  const staff = (who: string) => web(staffEmail(who), STAFF_PW);
  const open = <T>(json: unknown, kind: string): T => {
    const x = openEnvelope<T>(json as never, kind as never, publicKeyMap(cp.publicKeys.envelope));
    assert.ok(x.ok, `${kind} 信封核验`);
    return (x as { body: T }).body;
  };
  /** 任命一位风控（管理员提名、合伙人确认；都走网页会话）。 */
  const appoint = async (adminToken: string, partnerToken: string, uid: string) => {
    const p = await as(adminToken, "POST", "/v1/firm/risk/proposals", { uid, action: "appoint" });
    assert.equal(p.status, 200, p.text);
    const c = await as(partnerToken, "POST", `/v1/firm/risk/proposals/${p.json.proposal.id}/confirm`, {});
    assert.equal(c.status, 200, c.text);
  };
  const notices = async (m: Member) => (await m.dev.call("GET", "/v1/notices")).json.notices as any[];
  return {
    w,
    now,
    dir,
    auditLog,
    usageBook,
    get cp() {
      return cp;
    },
    get base() {
      return base;
    },
    /** 换一个控制面实例（同一状态库由调用方在 o.stateStore 里给）。 */
    restart: async () => {
      await stop();
      cp = createControlPlane(opts());
      await listen();
    },
    stop,
    req,
    as,
    service,
    enroll,
    solo,
    team,
    secrets,
    code,
    web,
    staff,
    open,
    appoint,
    notices,
    audit: (tid: string) => auditLog.list(tid, 0, 500),
  };
}
export const err = (r: R): [number, string | undefined] => [r.status, r.json?.error?.code];

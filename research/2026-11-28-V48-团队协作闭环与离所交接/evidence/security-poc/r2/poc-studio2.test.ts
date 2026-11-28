// SR PoC：D-317 离开团队自动开的个人工作室能被循环刷出新试用（只要两部手机号）。只读审查用。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
const P = "/Users/wangzeyu/Documents/Coding/Kimi Work Legal/.claude/worktrees/kimi-legal-b72/platform";
const { generateFirmRoot } = await import(`${P}/packages/keys/src/index.ts`);
const { enrollProofBytes, firmBundleBytes } = await import(`${P}/packages/firm-trust/src/index.ts`);
const { createAuditLog, createControlPlane, devControlPlaneKeys, UsageBook } = await import(`${P}/services/control-plane/src/index.ts`);
const { devStaffOf, staffEmail, staffToken, call } = await import(`${P}/services/control-plane/test/staff-fixture.ts`);

const keys = devControlPlaneKeys({ accountCa: true });
const PW = "Lawyer2026secure";
let cp: any; let base = "";
const dir = mkdtempSync(join(tmpdir(), "sr-studio-"));
let skew = 0;
before(async () => {
  cp = createControlPlane({ keys, auditLog: createAuditLog(), serviceSecret: "sr-poc-service-secret-0123456789abcdef", now: () => Date.now() + skew, usageBook: new UsageBook({ dir: join(dir, "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" }, devStaff: devStaffOf({ op_9901: ["sysadmin"] }), sms: { dryRunRevealAll: true } });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => { cp.server.closeAllConnections(); await new Promise<void>((r) => cp.server.close(() => r())); });
const req = async (method: string, path: string, body?: unknown, session?: string) => {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(`${base}${path}`, { method, headers: { ...(raw ? { "content-type": "application/json" } : {}), ...(session ? { "x-kwl-session": session } : {}) }, ...(raw ? { body: raw } : {}) });
  return { status: r.status, json: (await r.json()) as any };
};
const post = (p: string, b: unknown, s?: string) => req("POST", p, b, s);
const W = { version: "0.13.0", platform: "darwin" };
let opsTok = "";
const ops = async (method: string, path: string, body?: unknown) => { opsTok ||= await staffToken(base, staffEmail("op_9901")); return call(base, method, path, body, { authorization: `Bearer ${opsTok}` }); };

/** 首次在电脑上登录工作室（创始开通：新律所根），让工作室从“待开通”变成可用（升级团队前置）。 */
async function founder(onb: any) {
  const root = generateFirmRoot(); const recovery = generateFirmRoot(); const ts = Date.now();
  const tid = onb.claim.tid;
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  return post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle });
}

test("SR-5：X 与同伙 Y 两个手机号，循环“升级为团队 → 邀请 Y 当管理员 → X 退出”，每轮 X 都拿到一个新的试用租户", async () => {
  assert.equal((await ops("PUT", "/v1/ops/registration/sms", { enabled: true, dry_run: true })).status, 200);
  // 平台注册只收邀请码（生产缺省）：X、Y 各凭一个平台邀请码注册一次——这是平台允许的全部试用
  assert.equal((await ops("PUT", "/v1/ops/registration/policy", { registration: "code", phone_required: true })).status, 200);
  const batch = await ops("POST", "/v1/ops/registration/invite-batches", { name: "sr", count: 2 });
  assert.equal(batch.status, 200, JSON.stringify(batch.json));
  const codes: string[] = (batch.json.codes ?? batch.json.batch?.codes ?? []).map((c: any) => (typeof c === "string" ? c : c.code));
  assert.equal(codes.length, 2, JSON.stringify(batch.json).slice(0, 400));
  const reg = async (email: string, name: string, phone: string, code: string) => {
    skew += 61_000;
    const sc = await post("/v1/auth/sms/send", { phone, purpose: "register" });
    assert.equal(sc.status, 200, JSON.stringify(sc.json));
    const r = await post("/v1/auth/register", { email, password: PW, name, phone, sms_code: sc.json.debug_code, code, client: W });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json;
  };
  const xr = await reg("x-sr@example.cn", "张律师", "13900099001", codes[0]!);
  const yr = await reg("y-sr@example.cn", "李律师", "13900099002", codes[1]!);
  assert.equal((await founder(xr.onboarding)).status, 200);
  let xs = xr.session_token as string; const ys = yr.session_token as string;
  let xtid = xr.account.tid as string;
  const trialTenants = new Set<string>([xtid]); const plans: string[] = [cp.ops.tenant(xtid)!.plan];
  for (let i = 0; i < 3; i++) {
    const up = await post("/v1/workspace/upgrade", { name: `张律师事务所${i}` }, xs);
    assert.equal(up.status, 200, `第 ${i} 轮升级：${JSON.stringify(up.json)}`);
    xs = up.json.session_token ?? xs;
    const inv = await post("/v1/team/invites", { name: "李律师", role: "admin" }, xs);
    assert.equal(inv.status, 200, JSON.stringify(inv.json));
    const j = await post("/v1/teams/join", { code: inv.json.code, client: W }, ys);
    assert.equal(j.status, 200, JSON.stringify(j.json));
    const lv = await post("/v1/teams/leave", { client: W }, xs);
    assert.equal(lv.status, 200, `第 ${i} 轮退出：${JSON.stringify(lv.json)}`);
    xs = lv.json.session_token; xtid = lv.json.account.tid;
    assert.ok(!trialTenants.has(xtid));
    trialTenants.add(xtid);
    const t = cp.ops.tenant(xtid)!;
    console.log(`第 ${i + 1} 轮：新工作室 ${xtid} 套餐=${t.plan} 席位=${t.seats} 到期=${t.subscription_until ?? t.license?.expires_at ?? "?"} created_via=${t.created_via}`);
    plans.push(t.plan);
    // 下一轮升级前须先在电脑上开通工作室（首次登录生成律所根）
    const li = await post("/v1/auth/login", { email: "x-sr@example.cn", password: PW, client: W });
    assert.equal(li.status, 200, JSON.stringify(li.json));
    xs = li.json.session_token;
    if (li.json.onboarding?.claim) assert.equal((await founder(li.json.onboarding)).status, 200);
  }
  console.log("R2-P0 套餐：", JSON.stringify(plans), "exit 审计 created_via:", JSON.stringify([...trialTenants].map((x) => cp.ops.tenant(x)!.created_via)));
  
});

test("R2-P0b：注册开放时，凭团队邀请注册的人第一次离开拿一次试用；再循环拿不到", async () => {
  assert.equal((await ops("PUT", "/v1/ops/registration/policy", { registration: "open", phone_required: true })).status, 200);
  const adm = await post("/v1/auth/login", { email: "y-sr@example.cn", password: PW, client: W });
  // Y 当前所在工作空间是 X 留下的团队（管理员）：用它发团队邀请
  const ys = adm.json.session_token;
  const plans: string[] = [];
  const inv = await post("/v1/team/invites", { name: "王律师", role: "admin" }, ys);
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  skew += 61_000;
  const sc = await post("/v1/auth/sms/send", { phone: "13900099003", purpose: "register" });
  const r = await post("/v1/auth/register", { email: "w-sr@example.cn", password: PW, name: "王律师", phone: "13900099003", sms_code: sc.json.debug_code, team_invite_code: inv.json.code, client: W });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  let ws = r.json.session_token;
  for (let i = 0; i < 2; i++) {
    const lv = await post("/v1/teams/leave", { client: W }, ws);
    assert.equal(lv.status, 200, JSON.stringify(lv.json));
    plans.push(cp.ops.tenant(lv.json.account.tid)!.plan);
    const li = await post("/v1/auth/login", { email: "w-sr@example.cn", password: PW, client: W });
    ws = li.json.session_token;
    if (li.json.onboarding?.claim) assert.equal((await founder(li.json.onboarding)).status, 200);
    const up = await post("/v1/workspace/upgrade", { name: `王律师所${i}` }, ws);
    assert.equal(up.status, 200, JSON.stringify(up.json));
    ws = up.json.session_token ?? ws;
    const iv = await post("/v1/team/invites", { name: "李律师", role: "admin" }, ws);
    assert.equal((await post("/v1/teams/join", { code: iv.json.code, client: W }, ys)).status, 200);
  }
  console.log("R2-P0b 套餐：", JSON.stringify(plans));
});

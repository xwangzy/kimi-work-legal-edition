/**
 * 第 74 批（V48）安全修复 FX2：SR-P0-1 → D-329 试用按人只给一次（独立安全审查 09 号文件 PoC `poc-studio.test.ts` 转回归）。
 *
 *  T1 PoC 循环失效：注册只收邀请码时 X、Y 各凭一个平台注册邀请码注册（平台批准的全部试用 = 2 份）；X 循环“工作室升级为团队 → 邀请 Y 当管理员 → X 退出”，
 *     每轮开出的离所工作室都是内置“无 AI 额度”套餐（created_via = team_exit、个人空间、额度 0）——X 一个手机号始终只有 1 份试用；
 *     运营客户列表把它们识别为“离所工作室”（单列计数，要处理的事只有“无 AI 额度”提示、不报“AI 已暂停 / 到期”）；工作室流水记 trial: 0。
 *  T2 注册只收邀请码时，团队邀请 + 移出拿不到试用：凭团队邀请注册的新手机号（从没领过试用）被移出 → 无 AI 额度的工作室；
 *     注册改为开放后，从没领过试用的人被移出 → 带试用（记下 trial_granted_at）；他再循环一轮（升级、邀请管理员、退出）→ 第二个工作室无 AI 额度。
 *  T3 律师端如实写去处：登录 / 工作空间列表应答的 person.exit_studio_trial 与实际开出来的一致。
 *  T4 内置套餐只读：不在套餐列表、不能编辑、不能设为试用套餐、不能做注册邀请批次的套餐；运营可把离所工作室改为付费套餐（额度随之恢复）。
 *  T5 存量回填：去掉 trial_granted_at 的状态（模拟 1.9.0 之前）读回——自助注册的人记为领过（时刻 = 注册时刻）、凭团队邀请注册的人为 null；
 *     状态里目录带着内置套餐（seat_quota 0）、工作室租户 created_via = team_exit 且 kind / personal 是显式字段（只回滚代码到 1.8.0 时旧代码按目录查得到它、不会退回缺省套餐）。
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
import { memoryStateStore } from "../src/state-store.ts";
import { NO_AI_PLAN_ID } from "../src/billing.ts";
import { devStaffOf, staffEmail, staffToken, call } from "./staff-fixture.ts";

const keys = devControlPlaneKeys({ accountCa: true });
const PW = "Lawyer2026secure";
const W = { version: "0.13.0", platform: "darwin" };
const dir = mkdtempSync(join(tmpdir(), "kwl-b74sr-trial-"));
const auditLog = createAuditLog();
const store = memoryStateStore();
let cp: ControlPlane;
let base = "";
/** 同一手机号两次发码要隔 60 秒：用例里把控制面时钟往前拨。 */
let skew = 0;
const opts = () => ({ consoleMfa: "off" as const, upstreamReview: "off" as const, keys, auditLog, stateStore: store, serviceSecret: "b74-sr-trial-service-secret-0123456789ab", now: () => Date.now() + skew, usageBook: new UsageBook({ dir: join(dir, "usage") }), routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" }, devStaff: devStaffOf({ op_7491: ["sysadmin"], op_7492: ["operator"] }), sms: { dryRunRevealAll: true } });
async function start(): Promise<void> {
  cp = createControlPlane(opts());
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  tok = "";
  tokOp = "";
}
async function stop(): Promise<void> {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
}
before(start);
after(stop);

const req = async (method: string, path: string, body?: unknown, session?: string) => {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(`${base}${path}`, { method, headers: { ...(raw ? { "content-type": "application/json" } : {}), ...(session ? { "x-kwl-session": session } : {}) }, ...(raw ? { body: raw } : {}) });
  return { status: r.status, json: (await r.json()) as any };
};
const post = (p: string, b: unknown, s?: string) => req("POST", p, b, s);
const get = (p: string, s?: string) => req("GET", p, undefined, s);
let tok = "";
let tokOp = "";
const ops = async (method: string, path: string, body?: unknown) => {
  tok ||= await staffToken(base, staffEmail("op_7491"));
  return call(base, method, path, body, { authorization: `Bearer ${tok}` });
};
/** 运营专员（改套餐要 tenant.manage）。 */
const opsOp = async (method: string, path: string, body?: unknown) => {
  tokOp ||= await staffToken(base, staffEmail("op_7492"));
  return call(base, method, path, body, { authorization: `Bearer ${tokOp}` });
};

/** 首次在电脑上登录工作室（创始开通：新律所根），让工作室从“待开通”变成可用（升级团队的前置）。 */
async function founder(onb: any) {
  const root = generateFirmRoot();
  const recovery = generateFirmRoot();
  const ts = Date.now();
  const tid = onb.claim.tid;
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  const r = await post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}
const sms = async (phone: string, purpose: string) => {
  skew += 61_000;
  const sc = await post("/v1/auth/sms/send", { phone, purpose });
  assert.equal(sc.status, 200, JSON.stringify(sc.json));
  return sc.json.debug_code as string;
};
/** 凭平台注册邀请码（或不填码，注册开放时）自助注册。 */
async function register(email: string, name: string, phone: string, code?: string) {
  const r = await post("/v1/auth/register", { email, password: PW, name, phone, sms_code: await sms(phone, "register"), ...(code ? { code } : {}), client: W });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}
/** 凭团队邀请码注册（主账号直接建在这个团队、没有别的工作空间）。 */
async function registerByTeamInvite(adminSession: string, email: string, name: string, phone: string) {
  const inv = await post("/v1/team/invites", { name, role: "lawyer" }, adminSession);
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  const r = await post("/v1/auth/register", { email, password: PW, name, phone, sms_code: await sms(phone, "register"), team_invite_code: inv.json.code, client: W });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}
const loginPw = async (email: string) => {
  const r = await post("/v1/auth/login", { email, password: PW, client: W });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};
/** 一轮“升级为团队 → 邀请同伙当管理员 → 本人退出”：返回退出后进入的工作室应答。 */
async function loop(session: string, partnerSession: string, teamName: string) {
  const up = await post("/v1/workspace/upgrade", { name: teamName }, session);
  assert.equal(up.status, 200, JSON.stringify(up.json));
  const s2 = up.json.session_token ?? session;
  const inv = await post("/v1/team/invites", { name: "同伙", role: "admin" }, s2);
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  const j = await post("/v1/teams/join", { code: inv.json.code, client: W }, partnerSession);
  assert.equal(j.status, 200, JSON.stringify(j.json));
  const lv = await post("/v1/teams/leave", { client: W }, s2);
  assert.equal(lv.status, 200, JSON.stringify(lv.json));
  return lv.json;
}
const tenantOf = (tid: string) => cp.ops.tenant(tid)!;
const primary = (email: string) => cp.ops.account(email)!;
const customers = async () => {
  const r = await ops("GET", "/v1/ops/customers");
  assert.equal(r.status, 200, r.text);
  return r.json;
};

let X: any; // 凭平台邀请码注册
let Y: any; // 同伙，凭平台邀请码注册
const studios: string[] = []; // X 每轮退出开出的离所工作室

test("T1：PoC 循环失效——X 每轮退出开出的离所工作室都没有 AI 额度；一个手机号始终只有 1 份试用；运营识别为离所工作室", async () => {
  assert.equal((await ops("PUT", "/v1/ops/registration/sms", { enabled: true, dry_run: true })).status, 200);
  assert.equal((await ops("PUT", "/v1/ops/registration/policy", { registration: "code", phone_required: true })).status, 200);
  const batch = await ops("POST", "/v1/ops/registration/invite-batches", { name: "sr", count: 2 });
  assert.equal(batch.status, 200, batch.text);
  const codes: string[] = (batch.json.codes ?? batch.json.batch?.codes ?? []).map((c: any) => (typeof c === "string" ? c : c.code));
  assert.equal(codes.length, 2);
  X = await register("x-b74sr@example.cn", "张律师", "13900074901", codes[0]!);
  Y = await register("y-b74sr@example.cn", "李律师", "13900074902", codes[1]!);
  // 自助注册（凭平台注册邀请码）即记下“领过试用”
  assert.equal(typeof primary("x-b74sr@example.cn").trial_granted_at, "string");
  assert.equal(tenantOf(X.account.tid).plan, "trial");
  assert.equal(X.person.exit_studio_trial, false, "领过试用：若离开团队，工作室不带试用");
  await founder(X.onboarding);
  let xs = X.session_token as string;
  const trialTenants = new Set<string>([X.account.tid]);
  for (let i = 0; i < 3; i++) {
    const lv = await loop(xs, Y.session_token, `张律师事务所${i}`);
    const tid = lv.account.tid as string;
    assert.ok(!studios.includes(tid) && tid !== X.account.tid);
    studios.push(tid);
    const t = tenantOf(tid);
    assert.deepEqual([t.plan, t.created_via, t.kind, t.personal, t.seats], [NO_AI_PLAN_ID, "team_exit", "personal", true, 1], `第 ${i + 1} 轮：无 AI 额度的离所工作室`);
    if (t.plan === "trial") trialTenants.add(tid);
    // 下一轮升级前须先在电脑上开通工作室（首次登录生成律所根）
    const li = await loginPw("x-b74sr@example.cn");
    xs = li.session_token;
    if (li.onboarding?.claim) await founder(li.onboarding);
  }
  assert.equal(trialTenants.size, 1, "X 一个手机号始终只有注册时那 1 份试用");
  // 运营：客户列表识别为离所工作室（单列计数）；额度 0；只有“无 AI 额度”提示，不报“AI 已暂停 / 到期”
  const c = await customers();
  const rows = (c.customers as any[]).filter((r) => studios.includes(r.tid));
  assert.equal(rows.length, 3);
  for (const r of rows) {
    assert.deepEqual([r.created_via, r.no_ai, r.plan.id, r.plan.label, r.total, r.paused], ["team_exit", true, NO_AI_PLAN_ID, "无 AI 额度", 0, "allowance"], JSON.stringify(r).slice(0, 300));
    assert.ok(r.needs.some((n: any) => n.code === "no_ai" && n.level === "info"), JSON.stringify(r.needs));
    assert.ok(!r.needs.some((n: any) => ["paused", "expiring", "expired"].includes(n.code)), JSON.stringify(r.needs));
  }
  assert.ok(c.summary.team_exit >= 3, JSON.stringify(c.summary));
  // 工作室自己的流水记一条，明细 trial: 0
  for (const tid of studios) assert.deepEqual(auditLog.list(tid, 0, 100).find((x) => x.action === "workspace.exit_studio")?.detail, { trial: 0 });
});

test("T2：注册只收邀请码时，团队邀请 + 移出拿不到试用；注册开放后没领过试用的人只领到一次", async () => {
  // X 当前在第 3 个工作室；升级为团队当管理员，邀请新手机号 Z（凭团队邀请注册，不要平台邀请码）再移出
  const li = await loginPw("x-b74sr@example.cn");
  const up = await post("/v1/workspace/upgrade", { name: "张律师团队" }, li.session_token);
  assert.equal(up.status, 200, JSON.stringify(up.json));
  const admin = (up.json.session_token ?? li.session_token) as string;
  const Z = await registerByTeamInvite(admin, "z-b74sr@example.cn", "王律师", "13900074903");
  assert.equal(primary("z-b74sr@example.cn").trial_granted_at, null, "凭团队邀请注册：没领过试用");
  assert.equal(Z.person.exit_studio_trial, false, "注册只收邀请码：离开团队也不带试用");
  const rm = await post(`/v1/firm/members/${Z.account.aid}/remove`, {}, admin);
  assert.equal(rm.status, 200, JSON.stringify(rm.json));
  const zl = await loginPw("z-b74sr@example.cn");
  const zt = tenantOf(zl.account.tid);
  assert.deepEqual([zl.workspace.kind, zt.plan, zt.created_via], ["personal", NO_AI_PLAN_ID, "team_exit"], "注册只收邀请码：团队邀请 + 移出拿不到试用");
  assert.equal(primary("z-b74sr@example.cn").trial_granted_at, null, "没给试用：仍记为没领过");

  // 注册改为开放：从没领过试用的 V 被移出 → 带试用（记下时刻）
  assert.equal((await ops("PUT", "/v1/ops/registration/policy", { registration: "open" })).status, 200);
  const V = await registerByTeamInvite(admin, "v-b74sr@example.cn", "赵律师", "13900074904");
  assert.equal(V.person.exit_studio_trial, true, "从没领过试用、注册开放：离开团队时带试用");
  assert.equal((await post(`/v1/firm/members/${V.account.aid}/remove`, {}, admin)).status, 200);
  const vl = await loginPw("v-b74sr@example.cn");
  const vt = tenantOf(vl.account.tid);
  assert.deepEqual([vt.plan, vt.created_via, vt.kind], ["trial", "team_exit", "personal"]);
  assert.equal(typeof primary("v-b74sr@example.cn").trial_granted_at, "string");
  assert.equal(vl.person.exit_studio_trial, false, "领过之后再离开就不带了");
  assert.deepEqual(auditLog.list(vl.account.tid, 0, 100).find((x) => x.action === "workspace.exit_studio")?.detail, { trial: 1 });
  // V 循环一轮：第二个工作室没有 AI 额度
  await founder(vl.onboarding);
  const v2 = await loop(vl.session_token, admin, "赵律师团队");
  assert.equal(tenantOf(v2.account.tid).plan, NO_AI_PLAN_ID, "同一个人刷不到第二份试用");
  // X（凭平台邀请码领过）在注册开放时退出同样不带
  const xr = await loginPw("x-b74sr@example.cn");
  assert.equal(xr.person.exit_studio_trial, false);
});

test("T3：工作空间列表应答带 person.exit_studio_trial（他自己的信息）；有别的工作空间时照常给", async () => {
  const xr = await loginPw("y-b74sr@example.cn");
  const ws = await get("/v1/auth/workspaces", xr.session_token);
  assert.equal(ws.status, 200);
  assert.equal(ws.json.person.exit_studio_trial, false, "Y 凭平台邀请码领过试用");
  assert.equal(typeof ws.json.person.aid, "string");
});

test("T4：内置“无 AI 额度”只读——不在套餐列表、不能编辑、不能设为试用套餐或注册邀请批次的套餐；运营把离所工作室改为付费套餐后额度恢复", async () => {
  const plans = await ops("GET", "/v1/ops/plans");
  assert.ok(!(plans.json.plans as any[]).some((p) => p.id === NO_AI_PLAN_ID), "套餐列表里不出现");
  const ed = await ops("PUT", `/v1/ops/plans/${NO_AI_PLAN_ID}`, { label: "改名", quota_unit: "tokens", seat_quota: 100 });
  assert.deepEqual([ed.status, ed.json.error.code], [409, "plan_builtin"]);
  const st = await ops("PUT", "/v1/ops/registration/policy", { trial_plan: NO_AI_PLAN_ID });
  assert.equal(st.status, 400, st.text);
  const bt = await ops("POST", "/v1/ops/registration/invite-batches", { name: "no-ai", count: 1, plan: NO_AI_PLAN_ID });
  assert.equal(bt.status, 400, bt.text);
  // 运营把 X 的第一个离所工作室（已升级为团队）改为标准套餐：额度按“席位 × 套餐”恢复（不留定制额度 0 的尾巴）
  const tid = studios[0]!;
  const ch = await opsOp("POST", `/v1/ops/tenants/${tid}/plan`, { plan: "standard" });
  assert.equal(ch.status, 200, ch.text);
  const row = ((await customers()).customers as any[]).find((r) => r.tid === tid);
  assert.deepEqual([row.plan.id, row.no_ai, row.created_via], ["standard", false, "team_exit"]);
  assert.ok(row.total > 0, JSON.stringify(row).slice(0, 200));
});

test("T5：存量回填（去掉 trial_granted_at 的状态读回）；状态里目录带内置套餐、工作室租户的类型是显式字段", async () => {
  await stop();
  const snap = JSON.parse(store.load()!) as { accounts: any[]; tenants: any[]; catalog: any };
  // 目录带着内置套餐（只回滚代码到 1.8.0 时旧代码按目录查得到它：额度 0，不退回缺省套餐）
  const builtin = snap.catalog.plans.find((p: any) => p.id === NO_AI_PLAN_ID);
  assert.deepEqual([builtin?.seat_quota, builtin?.label], [0, "无 AI 额度"]);
  const studios = snap.tenants.filter((t: any) => t.created_via === "team_exit");
  assert.ok(studios.length >= 5);
  // kind / personal 显式落盘（1.8.0 只在 personal 缺省时才看 created_via === "self"）；没升级的离所工作室是个人空间，升级过的是团队
  for (const t of studios) assert.ok((t.kind === "personal" || t.kind === "team") && t.personal === (t.kind === "personal"), JSON.stringify([t.kind, t.personal]));
  assert.ok(studios.some((t: any) => t.kind === "personal") && studios.some((t: any) => t.kind === "team"));
  // 模拟 1.9.0 之前的状态：主账号上都没有 trial_granted_at
  const before = new Map(snap.accounts.filter((a) => !a.person).map((a) => [a.email, a.trial_granted_at]));
  for (const a of snap.accounts) delete a.trial_granted_at;
  store.save(JSON.stringify(snap));
  await start();
  const xa = primary("x-b74sr@example.cn");
  assert.equal(xa.trial_granted_at, xa.created_at, "自助注册（凭平台邀请码）：回填为领过，时刻 = 注册时刻");
  assert.equal(primary("z-b74sr@example.cn").trial_granted_at, null, "凭团队邀请注册、工作室无 AI 额度：回填为没领过");
  assert.equal(typeof primary("v-b74sr@example.cn").trial_granted_at, "string", "凭团队邀请注册、离所工作室带过试用：回填为领过");
  for (const [email, v] of before) assert.equal(primary(email as string).trial_granted_at === null, v === null, `${email} 回填与原记录同一结论`);
  // 回填即写盘
  const again = JSON.parse(store.load()!) as { accounts: any[] };
  assert.ok(again.accounts.filter((a) => !a.person).every((a) => a.trial_granted_at !== undefined));
  // 回填之后同样不再给第二份试用
  const zl = await loginPw("y-b74sr@example.cn");
  assert.equal(zl.person.exit_studio_trial, false);
});

/**
 * 第 75 批（V49，A3《客户活跃与留存指标设计》§5.4、§5.5）：活跃与留存的接口用例（真实控制面进程内，真实时钟）。
 *
 * 账本行经 /v1/quota/settle（网关服务密钥）入账，时刻是构造的过去日子——这是“计算用例”，不是真实模型调用（真实调用另见真实栈证据）。
 * 人物（都在今天注册；北京时间今天 = T）：
 *  甲 个人版、习惯形成：T−27、T−20、T−13、T−6（任务）、T−1（两台电脑）；今天另有中断 / 估算 / 上游出错 / 客户端断开等无效行与一条重发
 *  乙 开团队（升级），新激活：T−3（任务）
 *  丙 加入乙的团队：团队里 T−2 任务、个人空间 T−2 问答 → 按人只算 1 天；电脑上报 4 条使用统计事件
 *  丁 加入乙的团队，从未使用（电脑登记过）→ 未激活 desktop_no_use
 *  戊 个人版、长期不活跃：T−45、T−40；电脑刷 600 条事件 → 超出 500 的丢弃、只告警一次；事件不让人变成“在用”
 *  己 个人版、下滑：前 4 周各 3 天、近 2 周只有 T−10
 *
 *  A1 首页使用与留存：WAU 3（上周 2）、MAU 4、今天 0（无效行不计）、从未使用 1；旧键 active_7d 改为有效使用口径并标 basis
 *  A2 账号列表：最近使用倒序（从未使用的排最后）、使用标签计数与筛选、非法筛选 / 排序 400；详情 12 周点阵、关联账号折叠、事件计数
 *  A3 客户列表：标签、续费风险（试用期内的沉睡与下滑）、“要处理的事”里使用类的条目与汇总
 *  A4 留存分组：与本用例独立按定义暴算的结果逐组一致；没有 usage.read 403
 *  A5 使用统计上报：接收、重发去重、40 天前丢弃、时钟偏差标 skew、白名单整批拒收（什么都不存）、超 200 条 400、每台每天 500 条、节点设备 403
 *  A6 客户详情成员使用：姓名要 account.read；团队管理员只看“近 30 日在用 / 最近使用日期”；律师看不到成员列表
 *  A7 内部客户标记：复核 + 审计、不进人数；没有 tenant.manage 403；请求体只收一个布尔键
 *  A8 重建索引（settings.manage）后数字不变；重启后从磁盘读回（索引、事件、内部标记、里程碑）
 *  A9 隐私：活跃目录、账本目录、状态文件里搜不到被拒请求里的事项标题、文件名、问题原文
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, type DeviceCertificate, type DeviceRole } from "@zr-legal/keys";
import { deviceEnrollProofBytes, enrollProofBytes, firmBundleBytes, openEnvelope, publicKeyMap, signDeviceRequest } from "@zr-legal/firm-trust";
import { accountDeviceId, ActivityBook, createAuditLog, createControlPlane, devControlPlaneKeys, fileStateStore, UsageBook, type ControlPlane } from "../src/index.ts";
import { devStaffOf, staffEmail, staffToken, call } from "./staff-fixture.ts";

const keys = devControlPlaneKeys({ accountCa: true });
const SECRET = "b75-activity-service-secret-0123456789abcdef";
const PW = "Lawyer2026secure";
const DAY = 86_400_000;
const dir = mkdtempSync(join(tmpdir(), "kwl-b75act-"));
const auditLog = createAuditLog();
const STAFF = { op_7501: ["sysadmin"], op_7502: ["finance"], op_7503: ["issuer"], op_7504: ["support"] } as const;
const mkCp = (now?: () => number) =>
  createControlPlane({ consoleMfa: "off", upstreamReview: "off",
    ...(now ? { now } : {}),
    keys,
    auditLog,
    serviceSecret: SECRET,
    stateStore: fileStateStore(join(dir, "state")),
    usageBook: new UsageBook({ dir: join(dir, "usage") }),
    activityBook: new ActivityBook({ dir: join(dir, "activity") }),
    routing: { bootstrap: { provider: { base_url: "https://maas.example.test/v1" } }, key_id: "0123456789abcdef" },
    devStaff: devStaffOf({ ...STAFF } as any),
    sms: { dryRunRevealAll: true },
  });
let cp: ControlPlane;
let base = "";
const listen = async (c: ControlPlane) => {
  await new Promise<void>((r) => c.server.listen(0, "127.0.0.1", () => r()));
  return `http://127.0.0.1:${(c.server.address() as AddressInfo).port}`;
};
before(async () => {
  cp = mkCp();
  base = await listen(cp);
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});

// ─── 日子（北京时间自然日；与被测代码独立地算） ───
const bjDay = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const numOf = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY);
const strOf = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const T = numOf(bjDay(Date.now()));
/** 北京时间那天 11:00 */
const atOf = (n: number, minute = 0) => `${strOf(n)}T03:${String(minute).padStart(2, "0")}:00.000Z`;
const mondayOf = (n: number) => n - ((new Date(n * DAY).getUTCDay() + 6) % 7);

const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, b0 = base) => {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(`${b0}${path}`, { method, headers: { ...(raw ? { "content-type": "application/json" } : {}), ...headers }, ...(raw ? { body: raw } : {}) });
  const text = await r.text();
  return { status: r.status, text, json: (text ? JSON.parse(text) : null) as any };
};
const S = (session: string) => ({ "x-kwl-session": session });
const post = (path: string, body: unknown, session?: string) => req("POST", path, body, session ? S(session) : {});
const get = (path: string, session?: string) => req("GET", path, undefined, session ? S(session) : {});
const service = (path: string, body: unknown) => req("POST", path, body, { authorization: `Bearer ${SECRET}` });
const tokens = new Map<string, string>();
const ops = async (who: keyof typeof STAFF, method: string, path: string, body?: unknown, b0 = base) => {
  const k = `${b0}|${who}`;
  if (!tokens.has(k)) tokens.set(k, await staffToken(b0, staffEmail(who)));
  return call(b0, method, path, body, { authorization: `Bearer ${tokens.get(k)}` });
};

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
type Who = { tid: string; aid: string; email: string; uid: string; dev: Dev; session: string; root: ReturnType<typeof generateFirmRoot> | null };

async function signup(email: string, name: string, org: string): Promise<Who> {
  const reg = await post("/v1/auth/register", { email, password: PW, name, org_name: org, client: { version: "0.14.0", platform: "win32" } });
  assert.equal(reg.status, 200, JSON.stringify(reg.json));
  const onb = reg.json.onboarding;
  const tid = onb.claim.tid as string;
  const root = generateFirmRoot();
  const recovery = generateFirmRoot();
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  const firm_bundle = { recovery_public_key_pem: recovery.publicKeyPem, sig: sign(null, firmBundleBytes(tid, root.publicKeyPem, recovery.publicKeyPem), root.privateKeyPem).toString("base64url") };
  const en = await post("/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: onb.claim.activation_id, claim_secret: onb.claim.claim_secret, firm_bundle });
  assert.equal(en.status, 200, JSON.stringify(en.json));
  const k = generateDeviceKeys();
  const deviceId = accountDeviceId(tid.slice(4), onb.member.slug, 1);
  const uid = `usr_${tid.slice(4)}_${onb.member.slug}`;
  const cert = issueDeviceCertificate(root.privateKeyPem, { certId: `cert_${deviceId}`, memberId: uid, deviceId, role: "admin" as DeviceRole, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * DAY).toISOString() });
  const dev = deviceOf(tid, cert, k);
  const r = await dev.register(cert, reg.json.session_token);
  assert.equal(r.status, 200, r.text);
  return { tid, aid: reg.json.account.aid, email, uid, dev, session: reg.json.session_token, root };
}
async function enrollFrom(r: any): Promise<Dev> {
  assert.equal(r.onboarding.state, "needs_device_auto", JSON.stringify(r.onboarding));
  const k = generateDeviceKeys();
  const deviceId = String(r.onboarding.device_id);
  const proof = sign(null, deviceEnrollProofBytes({ tid: r.onboarding.tid, aid: r.account.aid, sid: r.session.sid, deviceId, signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem }), k.signPrivateKeyPem).toString("base64url");
  const e = await post("/v1/auth/devices/enroll", { device_id: deviceId, sign_pub: k.signPublicKeyPem, enc_pub: k.encPublicKeyPem, proof, client: { version: "0.14.0", platform: "darwin" } }, r.session_token);
  assert.equal(e.status, 200, JSON.stringify(e.json));
  const o = openEnvelope<any>(e.json, "kwl-device-enroll", publicKeyMap(cp.publicKeys.envelope));
  assert.ok(o.ok);
  const dev = deviceOf(r.onboarding.tid, (o.ok ? o.body : null).cert, k);
  assert.equal((await dev.register(dev.cert, r.session_token)).status, 200);
  return dev;
}
/** 加入团队：返回团队里的成员身份（关联账号），personal = 他自己注册时的个人空间 */
async function joinTeam(admin: Who, email: string, name: string): Promise<Who & { personal: Who }> {
  const inv = await post("/v1/team/invites", { name, role: "lawyer" }, admin.session);
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  const me = await signup(email, name, `${name}工作室`);
  const j = await post("/v1/teams/join", { code: inv.json.code, client: { version: "0.14.0", platform: "darwin" } }, me.session);
  assert.equal(j.status, 200, JSON.stringify(j.json));
  const dev = await enrollFrom(j.json);
  return { tid: admin.tid, aid: j.json.account.aid, email, uid: dev.cert.memberId, dev, session: j.json.session_token, root: null, personal: me };
}

// ─── 账本行（网关回报口径） ───
let rq = 0;
const rec = (w: { uid: string; dev: Dev }, day: number, o: Record<string, unknown> = {}) => ({
  request_id: `kwlgw_b75_${++rq}`,
  at: atOf(day, rq % 50),
  uid: w.uid,
  dev: w.dev.cert.deviceId,
  alias: "legal/k3",
  provider: "maas",
  upstream_model: "kimi-k3.1-pro",
  stream: true,
  qa: true,
  status: 200,
  outcome: "ok",
  usage: { input: 1200, cached: 0, output: 300, reasoning: 0 },
  usage_source: "upstream",
  latency_ms: 900,
  attempts: [],
  ...o,
});
const settle = async (tid: string, records: Record<string, unknown>[]) => {
  const r = await service("/v1/quota/settle", { tid, holder: "gw-b75", records });
  assert.equal(r.status, 200, r.text);
  return r.json as { accepted: number; duplicates: number };
};

// ─── 使用统计事件 ───
const eid = () => randomBytes(16).toString("base64url");
const ev = {
  started: (at: string, matter_first = true) => ({ id: eid(), type: "task.started", at, matter_first }),
  finished: (at: string, result = "succeeded", deliverables = 2, attempt = 1) => ({ id: eid(), type: "task.finished", at, result, deliverables, attempt }),
  approved: (at: string) => ({ id: eid(), type: "deliverable.approved", at }),
  exported: (at: string, action = "download") => ({ id: eid(), type: "deliverable.exported", at, action }),
};
const report = (w: Who, events: unknown[], extra: Record<string, unknown> = {}) => w.dev.call("POST", "/v1/devices/activity", { tid: w.tid, events, ...extra });

const CANARY = ["B75金丝雀事项甲诉乙买卖合同纠纷", "B75金丝雀起诉状草稿.docx", "B75金丝雀问题：违约金过高如何调整"];

let A: Who; // 甲
let B: Who; // 乙（团队管理员）
let C: Who & { personal: Who }; // 丙
let Dm: Who & { personal: Who }; // 丁
let E: Who; // 戊
let F: Who; // 己

test("准备：六个人、团队与构造的账本行（乱序、重复、无效行、多设备、关联账号）", async () => {
  A = await signup("a-b75act@example.cn", "甲律师", "甲工作室");
  B = await signup("b-b75act@example.cn", "乙律师", "乙工作室");
  assert.equal((await post("/v1/workspace/upgrade", { name: "乙律师事务所" }, B.session)).status, 200);
  C = await joinTeam(B, "c-b75act@example.cn", "丙律师");
  Dm = await joinTeam(B, "d-b75act@example.cn", "丁律师");
  E = await signup("e-b75act@example.cn", "戊律师", "戊工作室");
  F = await signup("f-b75act@example.cn", "己律师", "己工作室");

  // 乱序：先报近的、再报远的（离线迟到的网关补报同一口径）
  const second = { uid: A.uid, dev: { ...A.dev, cert: { ...A.dev.cert, deviceId: `${A.dev.cert.deviceId}x2` } } as Dev };
  assert.equal((await settle(A.tid, [rec(A, T - 1), rec(second, T - 1), rec(A, T - 6, { qa: false })])).accepted, 3);
  const t13 = rec(A, T - 13);
  await settle(A.tid, [rec(A, T - 27), rec(A, T - 20), t13]);
  const dup = await settle(A.tid, [t13]);
  assert.deepEqual([dup.accepted, dup.duplicates], [0, 1], "同一请求编号重发不重复计");
  // 今天的无效行：客户端断开、估算、中途中断、上游出错、被拦——都不算有效使用
  const noise = await settle(A.tid, [
    rec(A, T, { outcome: "client_gone" }),
    rec(A, T, { usage_source: "estimated" }),
    rec(A, T, { outcome: "timeout", partial: true }),
    rec(A, T, { outcome: "upstream_error", usage: null, status: 502 }),
    rec(A, T, { outcome: "blocked", usage: null, status: 403 }),
  ]);
  assert.equal(noise.accepted, 5);

  await settle(B.tid, [rec(B, T - 3, { qa: false })]);
  await settle(B.tid, [rec(C, T - 2, { qa: false })]);
  await settle(C.personal.tid, [rec(C.personal, T - 2)]);
  await settle(E.tid, [rec(E, T - 40), rec(E, T - 45)]);
  await settle(F.tid, [rec(F, T - 10)]);
  await settle(F.tid, [T - 41, T - 39, T - 37, T - 34, T - 32, T - 30, T - 27, T - 25, T - 23, T - 20, T - 18, T - 16].map((d) => rec(F, d)));
});

/** 本用例独立的“人 → 有效使用日”（按定义手写，不经被测代码） */
const truth = () =>
  new Map<string, number[]>([
    ["甲", [T - 27, T - 20, T - 13, T - 6, T - 1]],
    ["乙", [T - 3]],
    ["丙", [T - 2]],
    ["丁", []],
    ["戊", [T - 45, T - 40]],
    ["己", [T - 41, T - 39, T - 37, T - 34, T - 32, T - 30, T - 27, T - 25, T - 23, T - 20, T - 18, T - 16, T - 10]],
  ]);
const activeIn = (from: number, to: number, skip: string[] = []) => [...truth()].filter(([k, ds]) => !skip.includes(k) && ds.some((d) => d >= from && d <= to)).length;

test("A1：首页使用与留存——WAU / MAU / 今日按人、只认有效计量行；旧键改口径并标 basis", async () => {
  const o = await ops("op_7501", "GET", "/v1/ops/overview");
  assert.equal(o.status, 200, o.text);
  const a = o.json.activity;
  assert.equal(a.today, strOf(T));
  assert.deepEqual([a.wau.value, a.wau.prev, a.mau, a.dau_today], [activeIn(T - 6, T), activeIn(T - 13, T - 7), activeIn(T - 29, T), 0]);
  assert.deepEqual([a.wau.value, a.wau.prev, a.mau], [3, 2, 4], "甲乙丙 / 甲己 / 甲乙丙己");
  assert.equal(a.wau.weekly.length, 12);
  // 账本最早一天是 T−45：结束日早于它的 7 日块（第 7 块及更早）是“无数据”null，不是 0
  assert.deepEqual(a.wau.weekly, Array.from({ length: 12 }, (_, j) => (T - 7 * (11 - j) >= T - 45 ? activeIn(T - 6 - 7 * (11 - j), T - 7 * (11 - j)) : null)));
  assert.deepEqual(a.wau.weekly.slice(0, 5), [null, null, null, null, null]);
  // DAU/MAU = 近 30 日日均有效人数 / MAU
  let sum = 0;
  for (let d = T - 29; d <= T; d++) sum += [...truth().values()].filter((ds) => ds.includes(d)).length;
  assert.equal(a.dau_mau, Math.round((sum / 30 / 4) * 10_000) / 10_000);
  assert.deepEqual(a.people, { total: 6, used_ever: 5, never_used: 1, not_activated: 1, internal_excluded: 0 });
  assert.equal(a.coverage.ledger_since, strOf(T - 45), "账本最早的一天");
  assert.equal(a.coverage.events_since, null, "还没有任何电脑上报过事件");
  // 旧键：accounts.active_7d 改为有效使用的人数（= WAU），devices.active_7d 仍是在线、另标口径
  assert.deepEqual([o.json.accounts.active_7d, o.json.accounts.active_7d_basis, o.json.accounts.never_used], [3, "effective_use", 1]);
  assert.ok(o.json.accounts.logged_in_7d >= 6, "登录另列");
  assert.equal(o.json.devices.active_7d_basis, "online");
  // 每日 active_people 与用量同一时间轴
  const day = (n: number) => o.json.daily.find((x: any) => x.day === strOf(n));
  assert.deepEqual([day(T - 1).active_people, day(T - 2).active_people, day(T).active_people, day(T - 27).active_people], [1, 1, 0, 2]);
  assert.ok(day(T).requests >= 5, "今天有请求（无效行）——请求数不等于活跃");
  const o90 = await ops("op_7501", "GET", "/v1/ops/overview?days=90");
  assert.equal(o90.json.daily.find((x: any) => x.day === strOf(T - 46)).active_people, null, "账本启用前一天：无数据（null），不是 0");
  assert.equal(o90.json.daily.find((x: any) => x.day === strOf(T - 45)).active_people, 1, "启用当天起有数");
});

test("A2：账号列表按最近使用排、标签计数与筛选；详情 12 周点阵、关联账号折叠为一人一天", async () => {
  const l = await ops("op_7501", "GET", "/v1/ops/people");
  assert.equal(l.status, 200, l.text);
  assert.equal(l.json.sort, "last_effective_at");
  const names = l.json.people.map((x: any) => x.name);
  assert.deepEqual(names, ["甲律师", "丙律师", "乙律师", "己律师", "戊律师", "丁律师"], "最近使用倒序，从未使用的排最后");
  const u = (n: string) => l.json.people.find((x: any) => x.name === n).usage;
  assert.deepEqual([u("甲律师").label, u("乙律师").label, u("丙律师").label, u("丁律师").label, u("戊律师").label, u("己律师").label], ["habit", "new", "new", "not_activated", "dormant", "declining"]);
  assert.deepEqual([u("甲律师").days_7, u("甲律师").days_30, u("甲律师").weeks4, u("甲律师").qa_only], [2, 5, [true, true, true, true], false], "T−6 有任务：不是只用问答");
  assert.deepEqual([u("戊律师").long_inactive, u("戊律师").tone, u("戊律师").days_idle], [true, "danger", 40]);
  assert.deepEqual([u("己律师").qa_only, u("己律师").tone], [true, "warn"], "近 30 日 7 天全是问答");
  assert.equal(u("丁律师").not_activated_kind, "desktop_no_use", "电脑登记过、没用过");
  assert.deepEqual([u("丁律师").last_effective_at, u("丁律师").days_idle], [null, null], "从未使用：null，不是 0");
  assert.equal(u("丙律师").days_30, 1, "团队与个人空间同一天：按人 1 天");
  assert.equal(u("丙律师").by_workspace.length, 2);
  assert.deepEqual(l.json.usage_counts, { all: 6, not_activated: 1, new: 2, habit: 1, occasional: 0, declining: 1, dormant: 1, qa_only: 1 });
  const f = await ops("op_7501", "GET", "/v1/ops/people?usage=dormant");
  assert.deepEqual(f.json.people.map((x: any) => x.name), ["戊律师"]);
  assert.equal((await ops("op_7501", "GET", "/v1/ops/people?usage=active")).json.error.code, "usage_filter_invalid");
  assert.equal((await ops("op_7501", "GET", "/v1/ops/people?sort=name")).json.error.code, "sort_invalid");
  const byReg = await ops("op_7501", "GET", "/v1/ops/people?sort=created_at");
  assert.equal(byReg.json.people[0].name, "己律师", "按注册新→旧");
  // 详情
  const d = await ops("op_7501", "GET", `/v1/ops/people/${A.aid}`);
  assert.equal(d.status, 200, d.text);
  const wk = (k: number) => truth().get("甲")!.filter((x) => x <= T - 7 * k && x >= T - 7 * k - 6).length;
  assert.deepEqual(d.json.usage.weekly_days, Array.from({ length: 12 }, (_, j) => (T - 7 * (11 - j) >= T - 45 ? wk(11 - j) : null)));
  assert.equal(d.json.usage.milestones.effective_first_at.slice(0, 10), strOf(T - 27));
  assert.equal(d.json.usage.counts_30d, null, "电脑没上报过事件：null（界面写“—”），不是 0");
  const dc = await ops("op_7501", "GET", `/v1/ops/people/${C.aid}`);
  assert.equal(dc.json.primary_aid, C.personal.aid, "关联账号的详情落到主账号");
  assert.deepEqual(dc.json.usage.by_workspace.map((x: any) => x.days_30).sort(), [1, 1]);
});

test("A3：客户列表——标签、续费风险、使用类“要处理的事”与汇总", async () => {
  const r = await ops("op_7501", "GET", "/v1/ops/customers");
  assert.equal(r.status, 200, r.text);
  const row = (tid: string) => r.json.customers.find((x: any) => x.tid === tid);
  assert.deepEqual([row(A.tid).usage.label, row(B.tid).usage.label, row(C.personal.tid).usage.label, row(Dm.personal.tid).usage.label, row(E.tid).usage.label, row(F.tid).usage.label], ["stable", "new", "new", "not_activated", "dormant", "declining"]);
  const team = row(B.tid).usage;
  assert.deepEqual([team.active_members_7d, team.active_members_30d, team.weekly_active[11]], [2, 2, 2], "乙、丙（丁没用过）");
  assert.equal(row(Dm.personal.tid).usage.tone, "neutral", "开通不满 3 天：未激活不进待办");
  assert.ok(!row(Dm.personal.tid).needs.some((n: any) => n.code === "not_activated"));
  // 续费风险：订阅在 30 天内到期（试用）且沉睡 / 下滑
  const soon = (tid: string) => Date.parse(row(tid).subscription_until) - Date.now() < 30 * DAY;
  for (const [w, risky] of [[A, false], [E, true], [F, true]] as const) assert.equal(row(w.tid).usage.renewal_risk, risky && soon(w.tid), w.email);
  const codes = (tid: string) => row(tid).needs.map((n: any) => n.code);
  assert.ok(codes(E.tid).includes("dormant"));
  assert.ok(codes(F.tid).includes("declining"));
  assert.ok(!codes(A.tid).some((c: string) => ["dormant", "declining", "renewal_risk", "not_activated", "seats_idle"].includes(c)));
  const s = r.json.summary.usage;
  assert.deepEqual(s.labels, { not_activated: 1, new: 2, dormant: 1, declining: 1, stable: 1, internal: 0 });
  assert.equal(r.json.summary.needs.dormant, 1);
  assert.equal(r.json.summary.needs.declining, 1);
  const ov = (await ops("op_7501", "GET", "/v1/ops/overview")).json.activity.needs;
  assert.deepEqual([ov.dormant, ov.declining, ov.not_activated, ov.seats_idle], [1, 1, 0, 0]);
  assert.equal(ov.renewal_risk, [E, F].filter((w) => soon(w.tid)).length);
});

test("A4：留存分组与本用例按定义暴算的结果逐组一致；没有 usage.read 403", async () => {
  const r = await ops("op_7502", "GET", "/v1/ops/activity/cohorts?by=activation&weeks=12");
  assert.equal(r.status, 200, r.text);
  const yday = T - 1;
  const cur = mondayOf(T);
  const people = [...truth().values()].filter((ds) => ds.length > 0);
  // 控制台评审 P1-1：整周早于账本启用日（T − 45）的组不出（没有数据，不是 0 人）
  const since = numOf(r.json.coverage.ledger_since);
  assert.equal(since, T - 45);
  const want = Array.from({ length: 12 }, (_, j) => cur - 7 * (11 - j))
    .filter((w) => w + 6 >= since)
    .map((w) => {
      const g = people.filter((ds) => Math.min(...ds) >= w && Math.min(...ds) <= w + 6);
      const hit = (lo: number, hi: number) => g.filter((ds) => ds.some((d) => d >= Math.min(...ds) + lo && d <= Math.min(...ds) + hi)).length;
      return { week: strOf(w), size: g.length, d1: w + 7 <= yday ? { num: hit(1, 1), den: g.length } : null, d7: w + 13 <= yday ? { num: hit(1, 7), den: g.length } : null, d30: w + 36 <= yday ? { num: hit(24, 30), den: g.length } : null };
    });
  assert.ok(want.length < 12, "12 周里有整周早于账本启用日的");
  assert.deepEqual(
    r.json.cohorts.map((c: any) => ({ week: c.week, size: c.size, d1: c.d1, d7: c.d7, d30: c.d30 })),
    want,
  );
  // 没有电脑上报过事件：窗口（激活周末日 + 13 天 + 3 天迟到）已定稿、组里有人的写 no_reports（不是“统计中”）；没定稿的 null；空组 0/0
  for (const c of r.json.cohorts) {
    const w = numOf(c.week);
    const want14 = w + 6 + 13 + 3 > yday ? null : c.size > 0 ? { num: 0, den: 0, no_reports: true } : { num: 0, den: 0 };
    assert.deepEqual(c.task_done_14d, want14, `首次任务完成率 ${c.week}`);
  }
  assert.ok(r.json.cohorts.some((c: any) => c.task_done_14d?.no_reports), "用例里有窗口已定稿、没人上报的组");
  const reg = await ops("op_7502", "GET", "/v1/ops/activity/cohorts?by=registration&weeks=4");
  assert.equal(reg.json.cohorts.at(-1).size, 6, "都在本周注册");
  assert.equal(reg.json.cohorts.at(-1).activation_7d, null, "本周注册的 7 日窗口没结束：统计中");
  assert.equal((await ops("op_7503", "GET", "/v1/ops/activity/cohorts")).status, 403, "开通专员没有 usage.read");
  assert.equal((await ops("op_7502", "GET", "/v1/ops/activity/cohorts?by=foo")).json.error.code, "by_invalid");
});

/** A5 那一批最早一条（发起，1 小时前）的北京日：北京时间 0～1 点跑用例时是前一天（第 76 批全量回归 00:2x 撞上）。 */
let firstEventDay = "";
test("A5：使用统计上报——接收、去重、过期、时钟偏差、白名单整批拒收、条数上限、每台每天 500 条、节点设备", async () => {
  const now = Date.now();
  firstEventDay = bjDay(now - 3600_000);
  const batch = [ev.started(new Date(now - 3600_000).toISOString()), ev.finished(new Date(now - 1800_000).toISOString()), ev.approved(new Date(now - 900_000).toISOString()), ev.exported(new Date(now - 600_000).toISOString())];
  const r1 = await report(C, batch);
  assert.equal(r1.status, 200, r1.text);
  assert.deepEqual([r1.json.accepted.length, r1.json.duplicate.length, r1.json.dropped.length], [4, 0, 0]);
  assert.ok(Math.abs(Date.parse(r1.json.server_time) - Date.now()) < 60_000);
  const r2 = await report(C, batch);
  assert.deepEqual([r2.json.accepted.length, r2.json.duplicate.length], [0, 4], "重发同一批：全是重复");
  // 40 天前的丢弃；时刻晚于签名时刻（本机时钟往回调过）按收到时刻记、标 skew
  const old = ev.approved(new Date(now - 41 * DAY).toISOString());
  const fut = ev.approved(new Date(now + 10 * 60_000).toISOString());
  const r3 = await report(A, [old, fut]);
  assert.deepEqual([r3.json.accepted, r3.json.dropped], [[fut.id], [{ id: old.id, reason: "too_old" }]]);
  const evFiles = () => readdirSync(join(dir, "activity")).filter((x) => x.startsWith("events-"));
  const lines = evFiles().flatMap((f) => readFileSync(join(dir, "activity", f), "utf8").split("\n").filter(Boolean).map((x) => JSON.parse(x)));
  const futRow = lines.find((x) => x.id === fut.id);
  assert.deepEqual(futRow.f, ["skew"]);
  assert.equal(futRow.day, bjDay(Date.parse(futRow.recv_at)), "按收到时刻落日");
  assert.equal(lines.filter((x) => x.id === batch[0]!.id).length, 1, "去重：磁盘上只一行");
  assert.deepEqual(Object.keys(lines.find((x) => x.id === batch[1]!.id)).sort(), ["a", "aid", "at_adj", "at_client", "day", "dev", "id", "recv_at", "tid", "type", "uid", "v"], "事件行只有这些键");
  // 白名单：多一个键（标题 / 事项编号 / 文件名 / 自由文本）、类型或枚举不对、超 200 条 → 整批 400，什么都不存
  const before0 = lines.length;
  for (const bad of [
    [{ ...ev.started(new Date(now).toISOString()), title: CANARY[0] }],
    [{ ...ev.exported(new Date(now).toISOString()), filename: CANARY[1] }],
    [ev.approved(new Date(now).toISOString()), { ...ev.finished(new Date(now).toISOString()), result: CANARY[2] }],
    [{ ...ev.finished(new Date(now).toISOString()), deliverables: 21 }],
    [{ ...ev.started(new Date(now).toISOString()), matter_first: "yes" }],
    [{ ...ev.approved(new Date(now).toISOString()), id: "short" }],
    [{ id: eid(), type: "question.asked", at: new Date(now).toISOString() }],
    Array.from({ length: 201 }, () => ev.approved(new Date(now).toISOString())),
  ]) {
    const r = await report(A, bad);
    assert.deepEqual([r.status, r.json.error.code], [400, "activity_invalid"], JSON.stringify(bad).slice(0, 120));
  }
  const r4 = await report(A, [ev.approved(new Date(now).toISOString())], { matter_id: "mat_x" });
  assert.deepEqual([r4.status, r4.json.error.code], [400, "activity_invalid"], "顶层多键");
  assert.equal((await A.dev.call("POST", "/v1/devices/activity", { tid: B.tid, events: [ev.approved(new Date(now).toISOString())] })).status === 200, false, "别家的 tid");
  const after0 = evFiles().flatMap((f) => readFileSync(join(dir, "activity", f), "utf8").split("\n").filter(Boolean)).length;
  assert.equal(after0, before0, "被拒的批次一条都没存");
  // 每台每天 500 条：600 条里 100 条丢弃、只告警一次；再来一批全丢弃、仍一条告警
  const flood = () => Array.from({ length: 200 }, () => ev.approved(new Date(Date.now() - 60_000).toISOString()));
  const got = [];
  for (let i = 0; i < 3; i++) got.push((await report(E, flood())).json);
  assert.deepEqual(got.map((x) => [x.accepted.length, x.dropped.length]), [[200, 0], [200, 0], [100, 100]]);
  assert.ok(got[2].dropped.every((x: any) => x.reason === "rate_limited"));
  const more = (await report(E, flood())).json;
  assert.deepEqual([more.accepted.length, more.dropped.length], [0, 200]);
  const al = await ops("op_7501", "GET", "/v1/ops/alerts");
  assert.equal(al.json.alerts.filter((x: any) => x.kind === "device_flag" && x.tid === E.tid).length, 1, "每台每天只告警一次");
  // 事件不让人变成“在用”：戊仍沉睡
  const pe = await ops("op_7501", "GET", `/v1/ops/people/${E.aid}`);
  assert.deepEqual([pe.json.usage.label, pe.json.usage.counts_30d.approved], ["dormant", 500]);
  // 节点设备 403；没签名 401
  const nk = generateDeviceKeys();
  const nodeCert = issueDeviceCertificate(A.root!.privateKeyPem, { certId: "cert_node_b75", memberId: `usr_${A.tid.slice(4)}_node`, deviceId: `${A.tid.slice(4)}-node-1`, role: "node" as DeviceRole, signPublicKeyPem: nk.signPublicKeyPem, encPublicKeyPem: nk.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 30 * DAY).toISOString() });
  const node = deviceOf(A.tid, nodeCert, nk);
  assert.equal((await node.register()).status, 200);
  const rn = await node.call("POST", "/v1/devices/activity", { tid: A.tid, events: [ev.approved(new Date(now).toISOString())] });
  assert.deepEqual([rn.status, rn.json.error.code], [403, "node_device"]);
  assert.equal((await post("/v1/devices/activity", { tid: A.tid, events: [ev.approved(new Date(now).toISOString())] })).status, 401);
});

test("A6：客户详情成员使用（姓名要 account.read）；团队管理员只看“近 30 日在用 / 最近使用日期”；律师看不到", async () => {
  const sys = await ops("op_7501", "GET", `/v1/ops/tenants/${B.tid}/activity`);
  assert.equal(sys.status, 200, sys.text);
  const m = (aid: string) => sys.json.members.find((x: any) => x.aid === aid);
  assert.deepEqual([m(C.aid).tasks_started_30d, m(C.aid).tasks_done_30d, m(C.aid).deliveries_30d], [1, 1, 2], "丙的电脑上报了 1 发起、1 完成、1 采纳、1 导出");
  assert.deepEqual([m(B.aid).tasks_started_30d, m(Dm.aid).tasks_done_30d, m(Dm.aid).events_since], [null, null, null], "没上报过：null（“—”）");
  assert.deepEqual([m(Dm.aid).label, m(Dm.aid).not_activated_kind], ["not_activated", "desktop_no_use"]);
  assert.deepEqual([sys.json.usage.tasks_done_30d, sys.json.usage.deliveries_30d], [1, 2]);
  assert.equal(sys.json.seat_use.active_30d, 2);
  assert.ok(sys.json.funnel && sys.json.funnel.effective_first_at, "开通 30 天内给上手漏斗");
  assert.equal(sys.json.coverage.events_since, firstEventDay, "最早一条事件的北京日（不是“今天”）");
  assert.equal(sys.json.funnel.task_known, true);
  // 丙的个人空间：有有效使用、但这家没有电脑上报过使用统计——“首次任务完成”不知道，不判卡在这一步
  const cpers = await ops("op_7501", "GET", `/v1/ops/tenants/${C.personal.tid}/activity`);
  assert.equal(cpers.status, 200, cpers.text);
  assert.equal(cpers.json.coverage.events_since, null);
  assert.deepEqual([!!cpers.json.funnel?.admin_desktop_first_at, !!cpers.json.funnel?.effective_first_at, cpers.json.funnel?.task_done_first_at], [true, true, null], JSON.stringify(cpers.json.funnel));
  assert.equal(cpers.json.funnel.task_known, false);
  assert.equal(cpers.json.funnel.stuck, null, "不知道不等于卡住");
  const fin = await ops("op_7502", "GET", `/v1/ops/tenants/${B.tid}/activity`);
  assert.equal(fin.status, 200);
  assert.ok(fin.json.members.every((x: any) => x.aid === null && x.name === null), "财务没有 account.read：不给姓名与账号");
  assert.deepEqual(fin.json.hidden, ["accounts"]);
  // 团队管理员
  const fm = await get("/v1/firm/members", B.session);
  assert.equal(fm.status, 200, fm.text);
  const row = (aid: string) => fm.json.members.find((x: any) => x.aid === aid);
  assert.deepEqual([row(C.aid).in_use_30d, row(C.aid).last_used_on], [true, strOf(T - 2)]);
  assert.deepEqual([row(Dm.aid).in_use_30d, row(Dm.aid).last_used_on], [false, null]);
  for (const k of ["days_30", "days_7", "label", "weeks4", "weekly_days", "tasks_done_30d", "counts_30d", "last_effective_at"]) assert.equal(k in row(C.aid), false, `管理员看不到 ${k}`);
  assert.deepEqual(Object.keys(row(C.aid).usage).sort(), ["requests", "used", "used_ratio_of_firm"], "usage 仍是第 44 批的额度用量，没有夹带使用统计");
  const fo = await get("/v1/firm/overview", B.session);
  assert.equal(fo.json.counts.in_use_30d, 2, "乙、丙");
  assert.notEqual((await get("/v1/firm/members", C.session)).status, 200, "律师看不到成员列表");
});

test("A7：内部客户标记——复核 + 审计、不进人数；没有 tenant.manage 403；只收一个布尔键", async () => {
  assert.equal((await ops("op_7502", "PUT", `/v1/ops/tenants/${A.tid}/internal`, { internal: true })).status, 403);
  assert.equal((await ops("op_7501", "PUT", `/v1/ops/tenants/${A.tid}/internal`, { internal: "yes" })).json.error.code, "internal_invalid");
  assert.equal((await ops("op_7501", "PUT", `/v1/ops/tenants/${A.tid}/internal`, { internal: true, note: "x" })).json.error.code, "internal_invalid");
  const r = await ops("op_7501", "PUT", `/v1/ops/tenants/${A.tid}/internal`, { internal: true });
  assert.deepEqual([r.status, r.json.internal], [200, true], r.text);
  const a = (await ops("op_7501", "GET", "/v1/ops/overview")).json.activity;
  assert.deepEqual([a.wau.value, a.wau.prev, a.mau, a.people.total, a.people.internal_excluded], [activeIn(T - 6, T, ["甲"]), activeIn(T - 13, T - 7, ["甲"]), activeIn(T - 29, T, ["甲"]), 5, 1]);
  const cu = (await ops("op_7501", "GET", "/v1/ops/customers")).json;
  assert.equal(cu.customers.find((x: any) => x.tid === A.tid).usage.label, "internal");
  assert.equal(cu.summary.usage.labels.internal, 1);
  const co = (await ops("op_7501", "GET", "/v1/ops/activity/cohorts?weeks=12")).json.cohorts;
  assert.equal(co.reduce((s0: number, c: any) => s0 + c.size, 0), 4, "分组不含内部客户的人");
  const au = (await ops("op_7501", "GET", `/v1/ops/tenants/${A.tid}/audit`)).json;
  const hit = (au.records as any[]).filter((x: any) => x.action === "tenant.internal_set");
  assert.equal(hit.length, 1, "进这家客户的审计链");
  assert.equal((await ops("op_7501", "PUT", `/v1/ops/tenants/${A.tid}/internal`, { internal: false })).json.internal, false);
  assert.equal((await ops("op_7501", "GET", "/v1/ops/overview")).json.activity.mau, 4, "取消标记后恢复");
});

test("A8：重建索引后数字不变（settings.manage）；重启后从磁盘读回索引、事件、内部标记与里程碑", async () => {
  const pick = (a: any) => [a.wau, a.mau, a.dau_today, a.people, a.retention];
  const before0 = pick((await ops("op_7501", "GET", "/v1/ops/overview")).json.activity);
  assert.equal((await ops("op_7504", "POST", "/v1/ops/activity/rebuild", {})).status, 403, "客服没有 settings.manage");
  const rb = await ops("op_7501", "POST", "/v1/ops/activity/rebuild", {});
  assert.equal(rb.status, 200, rb.text);
  assert.deepEqual(pick((await ops("op_7501", "GET", "/v1/ops/overview")).json.activity), before0);
  // 标戊为内部后重启
  assert.equal((await ops("op_7501", "PUT", `/v1/ops/tenants/${E.tid}/internal`, { internal: true })).status, 200);
  const live = pick((await ops("op_7501", "GET", "/v1/ops/overview")).json.activity);
  const det = (await ops("op_7501", "GET", `/v1/ops/people/${C.aid}`)).json.usage;
  const c2 = mkCp();
  try {
    const b2 = await listen(c2);
    assert.equal(c2.ops.tenant(E.tid)?.internal, true, "内部标记落盘");
    assert.deepEqual(pick((await ops("op_7501", "GET", "/v1/ops/overview", undefined, b2)).json.activity), live);
    const det2 = (await ops("op_7501", "GET", `/v1/ops/people/${C.aid}`, undefined, b2)).json.usage;
    assert.deepEqual(det2.counts_30d, det.counts_30d, "事件读回");
    assert.deepEqual(det2.milestones, det.milestones, "里程碑读回");
    assert.ok(det2.milestones.desktop_first_at, "首次在电脑上登录有值");
    assert.equal(det2.milestones.approx.includes("desktop_first_at"), false, "桌面会话绑到电脑时写了里程碑，不是“约”");
  } finally {
    c2.server.closeAllConnections();
    await new Promise<void>((r) => c2.server.close(() => r()));
  }
  assert.equal((await ops("op_7501", "PUT", `/v1/ops/tenants/${E.tid}/internal`, { internal: false })).status, 200);
});

test("A8b：上手漏斗与“需要关注 · 开通 3 天未用”同一阈值（控制台评审 P1-6）——开通不满 3 天不判卡住，满 3 天才判", async () => {
  // 今天：丁的个人空间今天开通、还没用过
  const f0 = (await ops("op_7501", "GET", `/v1/ops/tenants/${Dm.personal.tid}/activity`)).json.funnel;
  assert.ok(f0.admin_desktop_first_at, "注册时在电脑上登录过");
  assert.equal(f0.effective_first_at, null);
  assert.deepEqual([f0.stuck, f0.opened_days, f0.stuck_after_days], [null, 0, 3], JSON.stringify(f0));
  // 同一份磁盘状态、时钟拨到 3 天后：漏斗判“卡在首次有效使用”，客户列表同时出“开通 3 天未用”——两边同一天翻
  const c3 = mkCp(() => Date.now() + 3 * DAY);
  try {
    const b3 = await listen(c3);
    const f3 = (await ops("op_7501", "GET", `/v1/ops/tenants/${Dm.personal.tid}/activity`, undefined, b3)).json.funnel;
    assert.deepEqual([f3.stuck, f3.opened_days], ["effective", 3], JSON.stringify(f3));
    const rows = (await ops("op_7501", "GET", "/v1/ops/customers", undefined, b3)).json.customers;
    const row = rows.find((x: any) => x.tid === Dm.personal.tid);
    assert.ok(row.needs.some((n: any) => n.code === "not_activated"), JSON.stringify(row.needs));
    // 团队乙：首次有效使用在 T−3，第二周回访要到首次使用满 14 天才判——3 天后仍不判卡住
    const fb = (await ops("op_7501", "GET", `/v1/ops/tenants/${B.tid}/activity`, undefined, b3)).json.funnel;
    assert.notEqual(fb.stuck, "second_week");
  } finally {
    c3.server.closeAllConnections();
    await new Promise<void>((r) => c3.server.close(() => r()));
  }
});

test("A9：隐私——活跃目录、账本目录、状态文件里搜不到事项标题、文件名、问题原文", () => {
  const files: string[] = [];
  const walk = (p: string) => {
    for (const x of readdirSync(p)) {
      const q = join(p, x);
      if (statSync(q).isDirectory()) walk(q);
      else files.push(q);
    }
  };
  walk(dir);
  assert.ok(files.some((f) => f.includes(`${join(dir, "activity")}`)) && files.some((f) => f.includes(join(dir, "usage"))) && files.some((f) => f.includes(join(dir, "state"))));
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    for (const c of CANARY) assert.equal(s.includes(c), false, `${f} 含 ${c}`);
    assert.equal(/"(title|filename|matter_id|question|text|content)"/.test(s) && f.includes("activity"), false, `${f} 有内容类键`);
  }
});

test("安全审查 SR75-P3-2：成员身份被停用（电脑还没吊销）后不再收它的使用统计（403 account_disabled）", async () => {
  const G = await signup("g-b75act@example.cn", "庚律师", "庚工作室");
  const at = new Date(Date.now()).toISOString();
  const ok = await report(G, [ev.approved(at)]);
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const d = await ops("op_7501", "POST", `/v1/ops/accounts/${G.aid}/disable`, { reason: "测试" });
  assert.equal(d.status, 200, JSON.stringify(d.json));
  const r = await report(G, [ev.approved(at)]);
  assert.deepEqual([r.status, r.json.error?.code], [403, "account_disabled"]);
});

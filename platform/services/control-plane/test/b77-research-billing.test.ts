/**
 * 第 77 批（D-377）：专业数据库检索的开通与计费——缺省关闭（租约 403 research_disabled）；运营开通（危险操作、记审计、只记数字标志）；
 * 租约带回本所开通的数据源；结算一笔 kha-research：模型用量按 K3.1 Pro 计价，插件按次、沙箱按时长计成本，乘加价系数计售价与扣额度。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate } from "@zr-legal/keys";
import { enrollProofBytes, signDeviceRequest } from "@zr-legal/firm-trust";
import { feeCostMicro } from "@zr-legal/research-contract";
import { officeEstimate } from "@zr-legal/research-contract/office";
import { accountDeviceId, createControlPlane, devControlPlaneKeys, UsageBook, type StateStore } from "../src/index.ts";
import { call, devStaffOf, staffClient } from "./staff-fixture.ts";

const SECRET = "b77-research-service-secret-0123456789";
const PW = "Lawyer2026secure";

function memStore(): StateStore & { data: string | null } {
  return {
    data: null as string | null,
    load() {
      return this.data;
    },
    save(json: string) {
      this.data = json;
    },
  } as StateStore & { data: string | null };
}

/** 断言失败时也要关掉还开着的控制面（否则进程挂住）。 */
const open = new Set<() => Promise<void>>();
after(async () => {
  for (const c of [...open]) await c();
});

async function boot(o: { store: StateStore; usageDir: string; billing?: unknown }) {
  const cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off",
    keys: devControlPlaneKeys(),
    serviceSecret: SECRET,
    stateStore: o.store,
    usageBook: new UsageBook({ dir: o.usageDir }),
    devStaff: devStaffOf({ sys_1: ["sysadmin", "operator"], fin_1: ["finance"] }),
    routing: { bootstrap: { provider: { id: "csi-maas", base_url: "https://maas.jointpilot.com/v1" }, models: { "legal/k3": "kimi-k3.1-pro", "legal/k2.6": "kimi-k2.6" } }, key_id: "0123456789abcdef" },
    ...(o.billing !== undefined ? { billing: o.billing as never } : {}),
  });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  const ops = staffClient(() => base);
  const close = async () => {
    open.delete(close);
    cp.server.closeAllConnections();
    await new Promise<void>((r) => cp.server.close(() => r()));
  };
  open.add(close);
  return { cp, base, ops, close, service: (path: string, body: unknown) => call(base, "POST", path, body, { authorization: `Bearer ${SECRET}` }) };
}

/** 运营开通律所 → 负责人凭码注册 → 创始开通 → 登记设备（与 b44 用例同一流程）。 */
async function opsFirm(env: Awaited<ReturnType<typeof boot>>, tid: string, email: string, plan?: string) {
  const { cp, base, ops } = env;
  assert.equal((await ops("sys_1", "POST", "/v1/ops/tenants", { tid, name: `${tid} 律所`, edition: "team", seats: 3, ...(plan ? { plan } : {}) })).status, 200);
  const code = cp.ops.issueActivationCode(tid, { member: { slug: "boss" } });
  const reg = await call(base, "POST", "/v1/auth/register", { email, password: PW, name: "王主任", code: code.code });
  assert.equal(reg.status, 200, reg.text);
  const root = generateFirmRoot();
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, root.publicKeyPem, ts), root.privateKeyPem).toString("base64url");
  assert.equal((await call(base, "POST", "/v1/enroll", { tid, root_public_key_pem: root.publicKeyPem, ts, proof, activation_id: reg.json.onboarding.claim.activation_id, claim_secret: reg.json.onboarding.claim.claim_secret })).status, 200);
  const k = generateDeviceKeys();
  const memberId = `usr_${tid.slice(4)}_boss`;
  const deviceId = accountDeviceId(tid.slice(4), "boss", 1);
  const cert = issueDeviceCertificate(root.privateKeyPem, { certId: `c_${tid}`, memberId, deviceId, role: "admin", signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 86400_000 * 365).toISOString() });
  const raw = JSON.stringify({ tid, cert });
  const h = signDeviceRequest({ method: "POST", path: "/v1/devices/register", body: raw, tid, deviceId, signPrivateKeyPem: k.signPrivateKeyPem });
  assert.equal((await fetch(`${base}/v1/devices/register`, { method: "POST", headers: { ...h, "content-type": "application/json", "x-kwl-session": reg.json.session_token }, body: raw })).status, 200);
  const sid = cp.ops.tenant(tid)!.seatsByUser.get(memberId)!.sid;
  return { tid, memberId, deviceId, sid, aid: reg.json.account.aid as string };
}


test("缺省关闭：没开通的律所领检索租约 403；运营开通后租约带回数据源；结算按模型 + 插件 + 沙箱计费并扣额度", async () => {
  const env = await boot({ store: memStore(), usageDir: join(mkdtempSync(join(tmpdir(), "kwl-b77-")), "usage"), billing: {} });
  const f = await opsFirm(env, "ten_b77res", "boss@b77res.cn", "standard");
  const need = { kind: "research", input: 60_000, output: 8_000, fee_micro: 400_000 };
  const denied = await env.service("/v1/quota/lease", { tid: f.tid, sid: f.sid, holder: "rs-1", need_estimate: need });
  assert.deepEqual([denied.status, denied.json.error.code], [403, "research_disabled"], denied.text);
  assert.deepEqual((await env.ops("sys_1", "GET", `/v1/ops/tenants/${f.tid}`)).json.tenant.research, { enabled: false, sources: [], by_default: false, updated_at: null, prodb: ["pkulaw", "wkinfo"], office: { enabled: false, by_default: false, updated_at: null } });

  // 开通：只收 enabled / sources；official_web 与未知来源拒绝；开通时至少一个数据源
  assert.equal((await env.ops("sys_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { enabled: true, sources: ["official_web"] })).status, 400);
  assert.equal((await env.ops("sys_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { enabled: true, sources: [] })).status, 400);
  // 第 78 批：北大法宝、威科先行是律所自有订阅（律师电脑直连官方 MCP），不作平台数据源——用 prodb 设置允许连接
  const pk = await env.ops("sys_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { enabled: true, sources: ["tianyancha", "pkulaw"] });
  assert.equal(pk.status, 400);
  assert.equal(pk.json.error.code, "research_invalid");
  assert.equal((await env.ops("sys_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { enabled: true, extra: 1 })).status, 400);
  assert.equal((await env.ops("fin_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { enabled: true })).status, 403, "财务不能开通");
  const on = await env.ops("sys_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { enabled: true, sources: ["tianyancha", "yuandian_law"] });
  assert.equal(on.status, 200, on.text);
  assert.deepEqual([on.json.research.enabled, on.json.research.sources], [true, ["tianyancha", "yuandian_law"]]);
  const audit = (await env.ops("sys_1", "GET", `/v1/ops/tenants/${f.tid}/audit`, undefined)).json;
  const ev = (audit.records ?? []).find((e: any) => e.action === "tenant.research_set");
  assert.ok(ev, "开通记入审计");
  assert.ok(Object.values(ev.detail ?? {}).every((v) => typeof v === "number"), "审计只记数字标志");

  const lease = await env.service("/v1/quota/lease", { tid: f.tid, sid: f.sid, holder: "rs-1", need_estimate: need });
  assert.equal(lease.status, 200, lease.text);
  assert.equal(lease.json.unit, "cny");
  assert.deepEqual(lease.json.research, { sources: ["tianyancha", "yuandian_law"] });
  // 预占至少覆盖 K3.1 Pro 未命中价的估算 + 插件费
  assert.ok(lease.json.units >= 60_000 * 13 + 8_000 * 68 + 400_000, String(lease.json.units));

  const fees = { calls: { tianyancha: 12, yuandian_law: 4 }, sandbox_ms: 10 * 60_000 };
  const usage = { input: 120_000, cached: 80_000, output: 6_000, reasoning: 2_000 };
  const record = { request_id: "rj_" + "a".repeat(32), client_request_id: "lrj_x", upstream_request_id: "kha_sess_x", at: new Date().toISOString(), started_at: new Date().toISOString(), sid: f.sid, uid: f.memberId, dev: f.deviceId, alias: "kha-research", provider: "kha", upstream_model: "kimi-k3.1-pro", stream: false, status: 200, outcome: "ok", usage, usage_source: "upstream", latency_ms: 600_000, attempts: [], lease_id: lease.json.lease_id, fees, price_version: lease.json.price_version };
  const s = await env.service("/v1/quota/settle", { tid: f.tid, lease_id: lease.json.lease_id, holder: "rs-1", records: [record], final: true });
  assert.deepEqual([s.status, s.json.accepted], [200, 1], s.text);
  const row = env.cp.usageBook.query({ tid: f.tid, limit: 10 }).rows.find((r) => r.request_id === record.request_id)!;
  // 模型：(120000−80000)×13 + 80000×1.3 + 6000×68 = 520000 + 104000 + 408000 = 1,032,000 微元
  // 插件与沙箱：12×20000 + 4×80000 + ceil(600000/3600000×72000) = 240000 + 320000 + 12000 = 572,000 微元
  assert.equal(feeCostMicro(fees), 572_000);
  assert.deepEqual([row.fee_cost_micro, row.fee_value_micro], [572_000, 572_000]);
  assert.equal(row.charge, 1_032_000 + 572_000);
  assert.equal(row.value_micro, 1_032_000 + 572_000);
  assert.deepEqual(row.fees, fees);

  // 关闭后再领租约 403
  assert.equal((await env.ops("sys_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { enabled: false })).status, 200);
  assert.equal((await env.service("/v1/quota/lease", { tid: f.tid, sid: f.sid, holder: "rs-1", need_estimate: need })).status, 403);
  await env.close();
});


test("第 78 批：试用租户缺省开通平台库（运营明确设置后以设置为准）；prodb 允许名单下发到用量视图与运营视图", async () => {
  const env = await boot({ store: memStore(), usageDir: join(mkdtempSync(join(tmpdir(), "kwl-b78-")), "usage"), billing: {} });
  const f = await opsFirm(env, "ten_b78trial", "boss@b78trial.cn", "trial");
  const v0 = (await env.ops("sys_1", "GET", `/v1/ops/tenants/${f.tid}`)).json.tenant.research;
  assert.deepEqual([v0.enabled, v0.sources, v0.by_default, v0.prodb], [true, ["tianyancha", "yuandian_law"], true, ["pkulaw", "wkinfo"]]);
  const need = { kind: "research", input: 60_000, output: 8_000, fee_micro: 400_000 };
  const lease = await env.service("/v1/quota/lease", { tid: f.tid, sid: f.sid, holder: "rs-1", need_estimate: need });
  assert.equal(lease.status, 200, lease.text);
  assert.deepEqual(lease.json.research, { sources: ["tianyancha", "yuandian_law"] });
  // 运营关掉：以运营设置为准
  assert.equal((await env.ops("sys_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { enabled: false })).status, 200);
  const denied = await env.service("/v1/quota/lease", { tid: f.tid, sid: f.sid, holder: "rs-2", need_estimate: need });
  assert.deepEqual([denied.status, denied.json.error.code], [403, "research_disabled"]);
  // 只改自有订阅允许名单（不带 enabled）；越界值拒绝
  assert.equal((await env.ops("sys_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { prodb: ["lexis"] })).status, 400);
  assert.equal((await env.ops("sys_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { sources: ["tianyancha"] })).status, 400, "改数据源须同时给 enabled");
  const pr = await env.ops("sys_1", "PUT", `/v1/ops/tenants/${f.tid}/research`, { prodb: ["pkulaw"] });
  assert.equal(pr.status, 200, pr.text);
  assert.deepEqual([pr.json.research.enabled, pr.json.research.prodb], [false, ["pkulaw"]]);
});

test("第 78 批（D-379）：通用办公——试用团队一级缺省开通、标准套餐缺省关闭，人都要另开；关闭时办公租约 403 office_disabled；结算别名 kha-office 按模型 + 沙箱计费", async () => {
  const env = await boot({ store: memStore(), usageDir: join(mkdtempSync(join(tmpdir(), "kwl-b78o-")), "usage"), billing: {} });
  const trial = await opsFirm(env, "ten_b78otr", "boss@b78otr.cn", "trial");
  const std = await opsFirm(env, "ten_b78ost", "boss@b78ost.cn", "standard");
  const need = { kind: "office", input: 3_000_000, output: 60_000, fee_micro: 72_000 };
  const vt = (await env.ops("sys_1", "GET", `/v1/ops/tenants/${trial.tid}`)).json.tenant.research.office;
  assert.deepEqual([vt.enabled, vt.by_default], [true, true]);
  // V55 G0②：团队一级开通之后还要管理员按人开通——新团队从空名单开始，谁都领不到
  const closed = await env.service("/v1/quota/lease", { tid: trial.tid, sid: trial.sid, holder: "rs-t0", need_estimate: need });
  assert.deepEqual([closed.status, closed.json.error.code], [403, "office_not_allowed"], closed.text);
  for (const f of [trial, std]) Object.assign(env.cp.ops.tenant(f.tid)!.governance!, { office_members: [f.memberId] });
  // 12-08 实跑发现：PPT 估算全按未命中价约 43 元，超过试用 5 小时频率窗口（84 元的 50%），试用律所永远发不出 PPT。
  // 估算带 cached 后约 15.8 元：试用律所两单 PPT 同时进行也放得下
  for (const holder of ["rs-t1", "rs-t2"]) {
    const ppt = await env.service("/v1/quota/lease", { tid: trial.tid, sid: trial.sid, holder, need_estimate: { kind: "office", ...officeEstimate("ppt"), fee_micro: 72_000 } });
    assert.equal(ppt.status, 200, `${holder}: ${ppt.text}`);
  }
  // 第 78 批（D-387）起试用不带频率窗口：旧口径（不带 cached、按全未命中折算约 43 元）也只受总额度约束，第三单照样放行
  assert.equal((await env.service("/v1/quota/lease", { tid: trial.tid, sid: trial.sid, holder: "rs-t3", need_estimate: { kind: "office", input: 5_400_000, output: 60_000, fee_micro: 72_000 } })).status, 200, "试用无频率窗口：只看总额度");
  const vs = (await env.ops("sys_1", "GET", `/v1/ops/tenants/${std.tid}`)).json.tenant.research.office;
  assert.deepEqual([vs.enabled, vs.by_default], [false, false]);
  const denied = await env.service("/v1/quota/lease", { tid: std.tid, sid: std.sid, holder: "rs-1", need_estimate: need });
  assert.deepEqual([denied.status, denied.json.error.code], [403, "office_disabled"], denied.text);
  // 只开通用办公（不碰平台库）；值须为布尔
  assert.equal((await env.ops("sys_1", "PUT", `/v1/ops/tenants/${std.tid}/research`, { office: "yes" })).status, 400);
  const on = await env.ops("sys_1", "PUT", `/v1/ops/tenants/${std.tid}/research`, { office: true });
  assert.equal(on.status, 200, on.text);
  assert.deepEqual([on.json.research.office.enabled, on.json.research.enabled], [true, false], "开通用办公不等于开通平台库");
  const lease = await env.service("/v1/quota/lease", { tid: std.tid, sid: std.sid, holder: "rs-1", need_estimate: need });
  assert.equal(lease.status, 200, lease.text);
  // 平台库没开通：办公租约照样放行（不依赖平台数据源）
  const usage = { input: 1_000_000, cached: 900_000, output: 20_000, reasoning: 0 };
  const fees = { calls: {}, sandbox_ms: 20 * 60_000 };
  const record = { request_id: `oj_${"b".repeat(32)}.t1`, at: new Date().toISOString(), started_at: new Date().toISOString(), sid: std.sid, uid: std.memberId, dev: std.deviceId, alias: "kha-office", provider: "kha", upstream_model: "kimi-k3.1-pro", stream: false, status: 200, outcome: "ok", usage, usage_source: "upstream", latency_ms: 1_200_000, lease_id: lease.json.lease_id, fees, price_version: lease.json.price_version };
  const s = await env.service("/v1/quota/settle", { tid: std.tid, lease_id: lease.json.lease_id, holder: "rs-1", records: [record], final: true });
  assert.deepEqual([s.status, s.json.accepted], [200, 1], s.text);
  const row = env.cp.usageBook.query({ tid: std.tid, limit: 10 }).rows.find((r) => r.request_id === record.request_id)!;
  // 模型：(1000000−900000)×13 + 900000×1.3 + 20000×68 = 1300000 + 1170000 + 1360000 = 3,830,000 微元；沙箱 20 分钟 = 24,000 微元
  assert.equal(feeCostMicro(fees), 24_000);
  assert.equal(row.charge, 3_830_000 + 24_000);
  assert.equal(row.alias, "kha-office");
  // 用量里给用途名，不露计费别名
  const ov = await env.ops("sys_1", "GET", "/v1/ops/overview?days=7");
  assert.equal(ov.status, 200, ov.text);
  assert.equal(ov.json.by_model.find((x: any) => x.alias === "kha-office")?.label, "通用办公（PPT、文档等）");
  // 运营关掉后办公租约 403
  assert.equal((await env.ops("sys_1", "PUT", `/v1/ops/tenants/${std.tid}/research`, { office: false })).status, 200);
  assert.equal((await env.service("/v1/quota/lease", { tid: std.tid, sid: std.sid, holder: "rs-2", need_estimate: need })).status, 403);
  await env.close();
});

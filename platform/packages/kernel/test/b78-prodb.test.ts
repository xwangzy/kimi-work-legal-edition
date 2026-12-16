/**
 * 第 78 批（D-378）：律所自有订阅的专业数据库连接（内核侧）——真实回环回调 + 替身闸门：
 * 连接（发现、PKCE、state、换令牌、落库）、伪造回调不结束连接、到期刷新、刷新失效 → 须重新授权、401 刷新后重试一次、
 * 本所不允许的库不能连接与查询、断开先撤销再删本机令牌、提示词只在已连接时写一行。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KernelDb } from "../src/db.ts";
import { ProdbService, type ProdbDeps } from "../src/services/prodb.ts";
import { prodbLine } from "../src/executor/executor.ts";
import { externalNoticeCovered, noticeCovered } from "../src/services/ai-authorization.ts";
import type { GateProdbRequest, GateProdbResult } from "../src/egress/gate-host.ts";

const TASK = { tid: "t1", uid: "u1", mid: "m1", rid: "r1" };

function setup(o: { allowed?: ("pkulaw" | "wkinfo")[] | null; expiresIn?: number; now?: () => number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b78-prodb-"));
  const db = new KernelDb(join(dir, "l.db"));
  db.migrate();
  const gateCalls: GateProdbRequest[] = [];
  const queryCalls: { auth: string }[] = [];
  let refreshMode: "ok" | "invalid" = "ok";
  let queryMode: "ok" | "expired_once" | "quota" = "ok";
  let tokenMode: "ok" | "not_allowed" = "ok";
  let n = 0;
  const gate = async (req: GateProdbRequest): Promise<GateProdbResult> => {
    gateCalls.push(req);
    if (req.op === "discover")
      return {
        ok: true,
        discovery: { authorization_endpoint: "https://mcp.wkinfo.com.cn/connect/authorize", token_endpoint: "https://mcp.wkinfo.com.cn/oauth/token", revocation_endpoint: "https://mcp.wkinfo.com.cn/oauth/revoke", client_id: "client-1", scope: "case law verify", resource: "https://mcp.wkinfo.com.cn/mcp-servers/integrated", issuer: "https://mcp.wkinfo.com.cn" },
      };
    if (req.op === "token" && tokenMode === "not_allowed") return { ok: false, reason: "prodb_token_not_allowed", status: 400, detail: "Offline tokens not allowed for the user or client" };
    if (req.op === "token") return { ok: true, tokens: { access_token: "access-1", refresh_token: "refresh-1", expires_in: o.expiresIn ?? 3600, refresh_expires_in: null, scope: "case law verify" } };
    if (req.op === "refresh") return refreshMode === "ok" ? { ok: true, tokens: { access_token: `access-r${++n}`, refresh_token: null, expires_in: 3600, refresh_expires_in: null, scope: null } } : { ok: false, reason: "prodb_reauth_required", status: 400 };
    if (req.op === "revoke") return { ok: true, revoked: true };
    if (req.op === "ping") return { ok: true, server: "wk" };
    return { ok: false, reason: "prodb_op_invalid" };
  };
  const query: ProdbDeps["query"] = async (_task, body) => {
    queryCalls.push({ auth: body.auth });
    if (queryMode === "expired_once" && queryCalls.length === 1) return { status: 401, json: { error: { code: "prodb_auth_expired" } } };
    if (queryMode === "quota") return { status: 502, json: { error: { type: "kwl_prodb", code: "prodb_quota_exhausted", message: "WK MCP工具调用次数已用完，请补充额度后再试。" } } };
    return { status: 200, json: { result: { source: body.query.source, op: body.query.op, tool: "search_law", queried_at: "2026-12-08T11:00:00+08:00", text: "第五百八十五条……", truncated: false, is_error: false, injection_suspected: false, cite_as: "据威科先行" } } };
  };
  const changes: string[] = [];
  const svc = new ProdbService({ db, gate, query, allowedSources: () => (o.allowed === undefined ? null : o.allowed), onChange: (s) => changes.push(s), ...(o.now ? { now: o.now } : {}) });
  return { db, svc, gateCalls, queryCalls, changes, setRefresh: (m: "ok" | "invalid") => (refreshMode = m), setQuery: (m: "ok" | "expired_once" | "quota") => (queryMode = m), setToken: (m: "ok" | "not_allowed") => (tokenMode = m) };
}

async function connect(s: ReturnType<typeof setup>, source: "pkulaw" | "wkinfo" = "wkinfo") {
  const { authorize_url } = await s.svc.begin(source);
  const u = new URL(authorize_url);
  const redirect = u.searchParams.get("redirect_uri")!;
  const state = u.searchParams.get("state")!;
  return { u, redirect, state };
}

test("连接：PKCE S256 + state；回调只认 127.0.0.1 一次；伪造 state 不结束连接；换令牌后落本机", async () => {
  const s = setup();
  const { u, redirect, state } = await connect(s);
  assert.equal(u.origin + u.pathname, "https://mcp.wkinfo.com.cn/connect/authorize");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback\/wkinfo$/);
  assert.equal(s.svc.status().find((x) => x.source === "wkinfo")!.state, "connecting");
  // 伪造的回调（state 不符）：拒绝这一条，连接继续等
  const forged = await fetch(`${redirect}?code=evil&state=nope`);
  assert.equal(forged.status, 400);
  assert.equal(s.svc.status().find((x) => x.source === "wkinfo")!.state, "connecting");
  const ok = await fetch(`${redirect}?code=good-code&state=${encodeURIComponent(state)}`);
  assert.equal(ok.status, 200);
  assert.doesNotMatch(await ok.text(), /good-code|<script/);
  await s.svc.waitConnect("wkinfo");
  await new Promise((r) => setTimeout(r, 20));
  const tok = s.gateCalls.find((c) => c.op === "token")!;
  assert.equal(tok.code, "good-code");
  // 换令牌时交出的 verifier 与授权地址里的 challenge 对得上
  assert.equal(createHash("sha256").update(String(tok.code_verifier)).digest("base64url"), u.searchParams.get("code_challenge"));
  const st = s.svc.status().find((x) => x.source === "wkinfo")!;
  assert.equal(st.state, "connected");
  assert.equal(s.svc.connectedSources().join(), "wkinfo");
  // 状态里不出现令牌
  assert.doesNotMatch(JSON.stringify(s.svc.status()), /access-1|refresh-1/);
  // 回调监听已关闭
  await assert.rejects(fetch(`${redirect}?code=x&state=${encodeURIComponent(state)}`));
});

test("查询：带本机令牌经闸门；401 → 刷新后重试一次；调用次数与最后使用时间记本机", async () => {
  const s = setup();
  const { redirect, state } = await connect(s);
  await fetch(`${redirect}?code=c&state=${encodeURIComponent(state)}`);
  await s.svc.waitConnect("wkinfo");
  await new Promise((r) => setTimeout(r, 20));
  s.setQuery("expired_once");
  const r = await s.svc.query(TASK, { source: "wkinfo", op: "law_search", query: "违约金调整" });
  assert.equal(r.text, "第五百八十五条……");
  assert.deepEqual(s.queryCalls.map((c) => c.auth), ["access-1", "access-r1"]);
  assert.equal(s.svc.status().find((x) => x.source === "wkinfo")!.calls, 1);
});

test("到期前自动刷新；刷新令牌失效 → 标须重新授权，查询如实报错", async () => {
  let now = Date.parse("2026-12-08T00:00:00Z");
  const s = setup({ expiresIn: 60, now: () => now });
  const { redirect, state } = await connect(s);
  await fetch(`${redirect}?code=c&state=${encodeURIComponent(state)}`);
  await s.svc.waitConnect("wkinfo");
  await new Promise((r) => setTimeout(r, 20));
  await s.svc.query(TASK, { source: "wkinfo", op: "law_search", query: "违约金调整" });
  assert.equal(s.queryCalls.at(-1)!.auth, "access-r1", "60 秒内到期即先刷新");
  now += 2 * 3600_000;
  s.setRefresh("invalid");
  await assert.rejects(s.svc.query(TASK, { source: "wkinfo", op: "law_search", query: "违约金调整" }), (e: Error & { code?: string }) => e.code === "prodb_reauth_required");
  assert.equal(s.svc.status().find((x) => x.source === "wkinfo")!.state, "needs_reauth");
  await assert.rejects(s.svc.query(TASK, { source: "wkinfo", op: "law_search", query: "x" }), (e: Error & { code?: string }) => e.code === "prodb_reauth_required");
});

test("本所不允许的库：不能连接、已连接的也不能查询；控制面未下发 = 缺省允许", async () => {
  const s = setup({ allowed: ["pkulaw"] });
  await assert.rejects(s.svc.begin("wkinfo"), /本所没有允许/);
  assert.equal(s.svc.status().find((x) => x.source === "wkinfo")!.allowed, false);
  await assert.rejects(s.svc.query(TASK, { source: "wkinfo", op: "law_search", query: "x" }), /本所没有允许/);
  const d = setup({ allowed: null });
  assert.ok(d.svc.status().every((x) => x.allowed));
  d.svc.close();
});

test("断开：先在数据库一侧撤销，再删本机令牌；未连接时查询提示去设置里授权", async () => {
  const s = setup();
  const { redirect, state } = await connect(s);
  await fetch(`${redirect}?code=c&state=${encodeURIComponent(state)}`);
  await s.svc.waitConnect("wkinfo");
  await new Promise((r) => setTimeout(r, 20));
  const r = await s.svc.disconnect("wkinfo");
  assert.deepEqual(r, { revoked: true });
  const rv = s.gateCalls.find((c) => c.op === "revoke")!;
  assert.equal(rv.token, "refresh-1");
  assert.equal(s.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM prodb_connections`, [])!.n, 0);
  await assert.rejects(s.svc.query(TASK, { source: "wkinfo", op: "law_search", query: "x" }), /设置 → 专业数据库/);
});

test("取消连接：回调监听随即关闭", async () => {
  const s = setup();
  const { redirect } = await connect(s, "pkulaw");
  s.svc.cancel("pkulaw");
  await assert.rejects(fetch(`${redirect}?code=x&state=y`));
  assert.equal(s.svc.status().find((x) => x.source === "pkulaw")!.state, "not_connected");
});

test("提示词：没连接时明说不要调用（盲评 T2：不写时 Agent 照样调用、律师确认后才失败）；问答不写；已连接写明可用的库与计费提醒", () => {
  assert.match(prodbLine([]), /都没有连接：不要调用 prodb\.query/);
  assert.match(prodbLine([]), /（原文待核）/);
  assert.match(prodbLine([]), /不写“法规库”“工具”“连接”/);
  assert.equal(prodbLine(null), "");
  assert.match(prodbLine(["pkulaw", "wkinfo"]), /北大法宝（pkulaw）、威科先行（wkinfo）.*prodb\.query.*积分/);
});

test("次处理者清单 sp-2026-12：旧清单 sp-2026-11 仍覆盖模型推理（不强制重新确认），但不覆盖专业数据库与托管智能体", () => {
  assert.equal(noticeCovered("sp-2026-11"), true);
  assert.equal(noticeCovered("sp-2026-12"), true);
  assert.equal(externalNoticeCovered("sp-2026-11"), false);
  assert.equal(externalNoticeCovered("sp-2026-11-team"), false);
  assert.equal(externalNoticeCovered("sp-2026-12"), true, "只是把 MaaS 并在一项里，服务方一个不少");
  assert.equal(noticeCovered("sp-2026-12b") && externalNoticeCovered("sp-2026-12b"), true);
});

test("开始前确认的可选说明：依据齐、L2 及以上、清单旧、有可用数据库才给；L3b/L4、新清单、没有数据库都不给", async () => {
  const { externalNoticeHint } = await import("../src/services/ai-authorization.ts");
  const base = { basisComplete: true, level: "L2", noticeVersion: "sp-2026-11", databases: 1 };
  assert.equal(externalNoticeHint(base), true);
  assert.equal(externalNoticeHint({ ...base, level: "L3a" }), true);
  for (const o of [{ basisComplete: false }, { level: "L1" }, { level: "L3b" }, { level: "L4" }, { noticeVersion: "sp-2026-12" }, { databases: 0 }]) assert.equal(externalNoticeHint({ ...base, ...o }), false, JSON.stringify(o));
});

test("真实联调回归：授权请求带 openid 等本程序要的范围；换令牌被拒时回调页不说“已授权”，卡片写明原因与数据库的说明", async () => {
  const s = setup();
  s.setToken("not_allowed");
  const { u, redirect, state } = await connect(s, "pkulaw");
  assert.equal(u.searchParams.get("scope"), "openid wso2-role pkulaw-extensions");
  const r = await fetch(`${redirect}?code=c&state=${encodeURIComponent(state)}`);
  assert.equal(r.status, 400);
  assert.doesNotMatch(await r.text(), /已授权/);
  await s.svc.waitConnect("pkulaw");
  const st = s.svc.status().find((x) => x.source === "pkulaw")!;
  assert.equal(st.state, "not_connected");
  assert.match(st.last_error ?? "", /拒绝签发授权.*Offline tokens not allowed/);
  // 再点连接即清掉上一次的原因
  await s.svc.begin("pkulaw");
  assert.equal(s.svc.status().find((x) => x.source === "pkulaw")!.last_error, null);
  s.svc.cancel("pkulaw");
});

test("数据去向：本所订阅库与平台库的检索单列计数并写进一句话（真实联调发现原先计为 0）；拦下的计入没有发出", async () => {
  const { summarizeEgress } = await import("../src/services/egress-summary.ts");
  const s = setup();
  const ins = (id: string, host: string, purpose: string, outcome: string) =>
    s.db.run(
      `INSERT INTO egress_records (record_id, tenant_id, matter_id, run_id, attempt_id, destination_kind, destination_host, request_id, client_idempotency_id, chars, segments, pseudonym_findings, pseudonym_counts, doc_refs, note, outcome, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, "t1", "m1", "r1", null, purpose === "prodb" ? "law_source" : "search_service", host, id, `c-${id}`, 20, 1, 0, "{}", "[]", JSON.stringify({ purpose }), outcome, "2026-12-08T01:20:00Z"],
    );
  ins("e1", "apim-gateway.pkulaw.com", "prodb", "sent");
  ins("e2", "mcp.wkinfo.com.cn", "prodb", "sent");
  ins("e3", "mcp.wkinfo.com.cn", "prodb", "sent");
  ins("e4", "research.example", "research", "sent");
  ins("e5", "apim-gateway.pkulaw.com", "prodb", "blocked");
  const sum = summarizeEgress(s.db, "r1");
  assert.deepEqual(sum.databases, { sent: 4, blocked: 1, sources: ["北大法宝", "威科先行", "平台数据库（经中软检索服务）"] });
  assert.equal(sum.search.sent, 0);
  assert.match(sum.sentence, /向专业数据库发送 4 条检索（北大法宝、威科先行、平台数据库/);
});

test("订阅额度用完（12-08 实测威科先行）：如实报“额度已用完、没有查到任何内容”，不当“无结果”；记最后错误、不计调用次数", async () => {
  const s = setup();
  const { redirect, state } = await connect(s);
  await fetch(`${redirect}?code=c&state=${encodeURIComponent(state)}`);
  await s.svc.waitConnect("wkinfo");
  await new Promise((r) => setTimeout(r, 20));
  s.setQuery("quota");
  await assert.rejects(s.svc.query(TASK, { source: "wkinfo", op: "law_search", query: "违约金调整" }), (e: Error & { code?: string }) => {
    assert.equal(e.code, "prodb_quota_exhausted");
    assert.match(e.message, /本所威科先行订阅的查询额度已用完/);
    assert.match(e.message, /不能当作“没有相关规定或案例”/);
    return true;
  });
  const st = s.svc.status().find((x) => x.source === "wkinfo")!;
  assert.equal(st.calls, 0);
});

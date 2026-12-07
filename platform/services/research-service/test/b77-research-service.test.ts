/**
 * 第 77 批（D-374～D-377）：检索代理的协议、鉴权、开通、隔离与计量。
 * 托管 Agent 在用例里是**用例替身**（ScriptedKha，按 KHA 接口返回事先写好的会话、事件与交付件）——只用于单元用例，
 * 产品与真实联调都走 KhaClient（api.moonshot.cn）；真实联调记录见验收报告。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import { billableCalls, countPluginCalls, createResearchService, ResearchDenied, type KhaApi, type ResearchLedger } from "../src/index.ts";
import type { KhaArtifact, KhaEvent, KhaSession } from "../src/kha-client.ts";

const { privateKey, publicKey } = devSeatKeyPair();
const keys = new Map([["k1", publicKey]]);
const seat = (tid: string, uid: string) => issueSeatToken({ tid, uid, sid: `s-${uid}`, dev: `d-${uid}`, kid: "k1", aud: ["search"] } as never, privateKey);
const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const RAW = Buffer.from(JSON.stringify({ result: { name: "甲科技有限公司", regStatus: "存续" } }));

/** 用例替身：一次会话 = 创建 → 发消息 → 运行 → 空闲（end_turn）→ 交付 research.json 与原始文件。 */
class ScriptedKha implements KhaApi {
  sessions = new Map<string, { status: string; sent: string[]; deleted: boolean; archived: boolean }>();
  research: unknown = null;
  rawFiles: Record<string, Buffer> = { "tyc_profile.json": RAW };
  failCreate = false;
  async createSession(): Promise<KhaSession> {
    if (this.failCreate) throw Object.assign(new Error("x"), { status: 500 });
    const id = `sesn_${this.sessions.size + 1}`;
    this.sessions.set(id, { status: "idle", sent: [], deleted: false, archived: false });
    return { id, status: "idle", created_at: "2026-12-07T10:00:00Z", updated_at: "2026-12-07T10:00:00Z" } as KhaSession;
  }
  async sendMessage(id: string, text: string) {
    const s = this.sessions.get(id)!;
    s.sent.push(text);
    s.status = "running";
    return {};
  }
  async interrupt(id: string) {
    this.sessions.get(id)!.status = "idle";
    return {};
  }
  async getSession(id: string): Promise<KhaSession> {
    const s = this.sessions.get(id);
    if (!s || s.deleted) throw Object.assign(new Error("gone"), { status: 404 });
    return { id, status: s.status, created_at: "2026-12-07T10:00:00Z", updated_at: "2026-12-07T10:05:00Z", usage: { input_tokens: 600_000, cached_input_tokens: 400_000, output_tokens: 12_000, reasoning_output_tokens: 3_000 } } as KhaSession;
  }
  async listEvents(): Promise<KhaEvent[]> {
    return [
      { type: "agent.tool_use", processed_at: "2026-12-07T10:01:00Z", data: { name: "bash", input: { command: "python3 tianyancha_tool.py call basic --keyword 甲科技有限公司 > tyc_profile.json" } } },
      { type: "agent.tool_use", processed_at: "2026-12-07T10:02:00Z", data: { name: "bash", input: { command: "python3 tianyancha_tool.py describe" } } },
      { type: "agent.tool_use", processed_at: "2026-12-07T10:03:00Z", data: { name: "bash", input: { command: "python3 yuandian_law_tool.py call law_search --q x; python3 yuandian_law_tool.py call law_search --q y" } } },
      { type: "session.status", processed_at: "2026-12-07T10:05:00Z", data: { status: "idle", stop_reason: { type: "end_turn" } } },
    ] as unknown as KhaEvent[];
  }
  async listArtifacts(): Promise<KhaArtifact[]> {
    return [
      { id: "a_main", name: "research.json", size_bytes: 100 },
      ...Object.entries(this.rawFiles).map(([n, b]) => ({ id: `a_${n}`, name: n, size_bytes: b.byteLength })),
    ] as unknown as KhaArtifact[];
  }
  async artifactContent(id: string): Promise<Buffer> {
    if (id === "a_main") return Buffer.from(JSON.stringify(this.research));
    return this.rawFiles[id.slice(2)]!;
  }
  async archive(id: string) {
    this.sessions.get(id)!.archived = true;
    return {};
  }
  async deleteSession(id: string) {
    this.sessions.get(id)!.deleted = true;
    return {};
  }
}

class MemLedger implements ResearchLedger {
  leases: unknown[] = [];
  settled: Record<string, unknown>[] = [];
  enabled: Record<string, ("tianyancha" | "yuandian_law")[]> = {};
  async lease(i: { tid: string }) {
    this.leases.push(i);
    if (i.tid === "t-noquota") throw new ResearchDenied(402, "quota_exhausted", "本月额度已用完");
    return { lease_id: `l-${this.leases.length}`, sources: this.enabled[i.tid] ?? [], price_version: 3 };
  }
  async settle(i: { record: Record<string, unknown> }) {
    this.settled.push(i.record);
  }
}

async function boot(kha = new ScriptedKha(), ledger = new MemLedger()) {
  const dir = mkdtempSync(join(tmpdir(), "kwl-rs-"));
  dirs.push(dir);
  const svc = createResearchService({ keys, kha, agentId: "agent_x", environmentId: "env_x", dir, ledger, pollMs: 3_600_000 });
  await new Promise<void>((r) => svc.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(svc.server.address() as AddressInfo).port}/v1/research/jobs`;
  const call = (tok: string | null, method: string, path = "", body?: unknown) =>
    fetch(`${base}${path}`, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }));
  return { svc, kha, ledger, call, close: () => svc.server.close() };
}

const REQ = { v: 1, purpose: "due_diligence", subjects: [{ name: "甲科技有限公司" }], checks: ["profile"], law_queries: [], case_queries: [] };
const RESULT = (o: Record<string, unknown> = {}) => ({
  schema: "kwl.research.v1",
  records: [{ id: "R1", source: "tianyancha", api: "工商信息-企业基本信息", params: { keyword: "甲科技有限公司" }, retrieved_at: "2026-12-07T10:01:00+08:00", status: "ok", raw_file: "tyc_profile.json", kind: "company", items: [{ 名称: "甲科技有限公司" }], total: 1, url: null, ...o }],
  not_found: [],
  errors: [],
});

test("鉴权：没有席位令牌 401；请求不合格 400（自然人主体、不认识的字段）", async () => {
  const b = await boot();
  try {
    assert.equal((await b.call(null, "POST", "", { request: REQ })).status, 401);
    const tok = seat("t1", "u1");
    const person = await b.call(tok, "POST", "", { request: { ...REQ, subjects: [{ name: "张三" }] } });
    assert.deepEqual([person.status, person.json.error.code], [400, "research_subject_not_org"]);
    assert.equal((await b.call(tok, "POST", "", { request: { ...REQ, matter_id: "mat_x" } })).status, 400, "不接收事项编号");
    assert.equal(b.kha.sessions.size, 0, "不合格请求不建托管会话");
  } finally {
    b.close();
  }
});

test("开通（D-377）：律所没开通 403、额度用完 402——都不建托管会话", async () => {
  const b = await boot();
  try {
    const off = await b.call(seat("t-off", "u1"), "POST", "", { request: REQ });
    assert.deepEqual([off.status, off.json.error.code], [403, "research_disabled"]);
    const noq = await b.call(seat("t-noquota", "u1"), "POST", "", { request: REQ });
    assert.deepEqual([noq.status, noq.json.error.code], [402, "quota_exhausted"]);
    b.ledger.enabled["t-law"] = ["yuandian_law"];
    const src = await b.call(seat("t-law", "u1"), "POST", "", { request: REQ });
    assert.deepEqual([src.status, src.json.error.code], [403, "research_source_unavailable"], "只开了元典，企业核查不放行");
    assert.equal(b.kha.sessions.size, 0);
  } finally {
    b.close();
  }
});

test("完整一单：固定模板任务 → 结果校验（原始文件 SHA-256）→ 真实用量与插件次数入账 → 删除托管会话；只有发起人能取，取走即删", async () => {
  const b = await boot();
  b.ledger.enabled.t1 = ["tianyancha", "yuandian_law"];
  b.kha.research = RESULT();
  try {
    const tok = seat("t1", "u1");
    const r = await b.call(tok, "POST", "", { request: REQ });
    assert.equal(r.status, 202);
    const id = r.json.job_id as string;
    const sess = [...b.kha.sessions.values()][0]!;
    assert.match(sess.sent[0]!, /tianyancha_company_search 核准全称/);
    assert.doesNotMatch(sess.sent[0]!, /mat_|事项/, "任务文本不带事项");
    await b.svc.tick(); // 运行中
    sess.status = "idle";
    await b.svc.tick(); // 空闲 → 取结果
    const got = await b.call(tok, "GET", `/${id}`);
    assert.equal(got.json.status, "done");
    assert.equal(got.json.result.records[0].status, "ok");
    assert.equal(got.json.files.length, 1);
    assert.equal(Buffer.from(got.json.files[0].b64, "base64").toString(), RAW.toString());
    assert.deepEqual(got.json.fees.calls, { tianyancha: 1, yuandian_law: 2 }, "describe 不计费；一条命令里两次 call 各计一次");
    assert.ok(sess.deleted && sess.archived, "云端不留托管会话");
    const rec = b.ledger.settled[0]!;
    assert.equal(rec.alias, "kha-research");
    assert.equal(rec.request_id, id);
    assert.deepEqual(rec.usage, { input: 600_000, cached: 400_000, output: 12_000, reasoning: 3_000 });
    assert.equal(rec.outcome, "ok");
    // 同所另一成员、别的律所：一律 404（不暴露是否存在）
    assert.equal((await b.call(seat("t1", "u2"), "GET", `/${id}`)).status, 404);
    assert.equal((await b.call(seat("t2", "u1"), "GET", `/${id}`)).status, 404);
    assert.equal((await b.call(tok, "DELETE", `/${id}`)).status, 200);
    assert.ok(!b.svc.has(id), "取走即删");
  } finally {
    b.close();
  }
});

test("防凭空“查到”：声称的原始文件不在交付件里 → 该条降为调用失败；没有 research.json → 任务失败但照实入账", async () => {
  const b = await boot();
  b.ledger.enabled.t1 = ["tianyancha"];
  b.kha.research = RESULT({ raw_file: "missing.json" });
  try {
    const tok = seat("t1", "u1");
    const id = (await b.call(tok, "POST", "", { request: REQ })).json.job_id;
    await b.svc.tick(); // 先见到运行中（刚建好、消息未处理的空闲不算结束）
    [...b.kha.sessions.values()][0]!.status = "idle";
    await b.svc.tick();
    const got = await b.call(tok, "GET", `/${id}`);
    assert.equal(got.json.result.records[0].status, "error");
    assert.ok(got.json.problems.some((p: string) => p.includes("missing.json") || p.includes("原始")));
    b.kha.research = null;
    b.kha.rawFiles = {};
    const id2 = (await b.call(tok, "POST", "", { request: REQ })).json.job_id;
    await b.svc.tick();
    [...b.kha.sessions.values()][1]!.status = "idle";
    await b.svc.tick();
    const g2 = await b.call(tok, "GET", `/${id2}`);
    assert.equal(g2.json.status, "failed");
    assert.equal(b.ledger.settled.length, 2, "失败也照实入账（成本已发生）");
    assert.equal(b.ledger.settled[1]!.outcome, "upstream_error");
  } finally {
    b.close();
  }
});

test("托管服务起不来：502，不留任务；插件计数只认 call", async () => {
  const kha = new ScriptedKha();
  kha.failCreate = true;
  const b = await boot(kha);
  b.ledger.enabled.t1 = ["tianyancha"];
  try {
    const r = await b.call(seat("t1", "u1"), "POST", "", { request: REQ });
    assert.equal(r.status, 502);
    assert.equal(b.svc.metrics().stored, 0);
  } finally {
    b.close();
  }
  assert.deepEqual(countPluginCalls([{ type: "agent.tool_use", data: { input: { command: "python3 tianyancha_tool.py ensure-deps && python3 tianyancha_tool.py call x" } } } as never]), { tianyancha: 1 });
});

test("计费次数：命令里数到的与结果记录数取大（第 77 批法规研究实测：元典 3 条记录、命令里数到 0 次）；脚本里的子进程写法也认", () => {
  const ev = (command: string) => ({ type: "agent.tool_use", data: { tool_use: { name: "bash", input: { command } } } }) as never;
  assert.deepEqual(countPluginCalls([ev(`python3 run.py  # subprocess.run(["python3", "/mnt/agents/plugins/yuandian_law/scripts/yuandian_law_tool.py", "call", "--params-file", f])`)]), { yuandian_law: 1 });
  assert.deepEqual(countPluginCalls([ev("python3 /x/yuandian_law_tool.py describe")]), {}, "describe 不计费");
  const rec = (id: string, source: string, status = "ok") => ({ id, source, api: "法规检索", params: {}, retrieved_at: "2026-12-07T17:37:46Z", status, raw_file: `${id}.csv`, kind: "law", items: [], total: 0, url: null });
  const result = { schema: "kwl.research.v1", records: [rec("R1", "yuandian_law"), rec("R2", "yuandian_law"), rec("R3", "yuandian_law", "empty")], not_found: [], errors: [] } as never;
  assert.deepEqual(billableCalls({}, result), { calls: { yuandian_law: 3 }, floored: ["yuandian_law"] });
  // 命令数多于记录数（企业搜索、重试等不产生记录）：按命令数
  assert.deepEqual(billableCalls({ yuandian_law: 5 }, result), { calls: { yuandian_law: 5 }, floored: [] });
  // 没有结果（失败、取消）：只按命令数
  assert.deepEqual(billableCalls({ tianyancha: 2 }, null), { calls: { tianyancha: 2 }, floored: [] });
});

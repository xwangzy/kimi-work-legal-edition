/**
 * 第 78 批（D-379）：通用办公代理——协议、鉴权、开通、隔离、多轮、取回白名单、计量与云端删除。
 * 托管智能体在用例里是**用例替身**（ScriptedOfficeKha：按 KHA 接口回放会话、事件与会话文件系统），只用于单元用例；
 * 产品与真实联调都走 KhaClient（api.moonshot.cn），真实联调记录见验收报告。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import { createResearchService, lastAgentReply, ResearchDenied, type KhaApi, type ResearchLedger } from "../src/index.ts";
import type { OfficeKhaApi } from "../src/office.ts";
import type { KhaEvent, KhaSession } from "../src/kha-client.ts";

const { privateKey, publicKey } = devSeatKeyPair();
const keys = new Map([["k1", publicKey]]);
const seat = (tid: string, uid: string) => issueSeatToken({ tid, uid, sid: `s-${uid}`, dev: `d-${uid}`, kid: "k1", aud: ["search"] } as never, privateKey);
const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

let clock = Date.parse("2026-12-08T02:00:00Z");
const now = () => clock;
const at = (ms = clock) => new Date(ms).toISOString();

const PPTX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(2000, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(500, 1)]);

interface Sess {
  status: string;
  sent: string[];
  resources: unknown[];
  mounted: string[];
  deleted: boolean;
  archived: boolean;
  interrupted: number;
  usage: { input_tokens: number; cached_input_tokens: number; output_tokens: number; reasoning_output_tokens: number };
  fs: Record<string, Buffer>;
  events: KhaEvent[];
  updated: number;
}

/** 用例替身：会话（创建 → 发消息 → 运行 → 空闲）+ 文件上传与挂载 + 会话文件系统（output/ 下的文件）。 */
class ScriptedOfficeKha implements OfficeKhaApi {
  sessions = new Map<string, Sess>();
  files = new Map<string, { name: string; size: number; deleted: boolean }>();
  failUpload = false;
  async createSession(i: { resources?: unknown[] }): Promise<KhaSession> {
    const id = `sesn_${this.sessions.size + 1}`;
    this.sessions.set(id, { status: "idle", sent: [], resources: i.resources ?? [], mounted: [], deleted: false, archived: false, interrupted: 0, usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 }, fs: {}, events: [], updated: clock });
    return { id, status: "idle" } as KhaSession;
  }
  async sendMessage(id: string, text: string) {
    const s = this.sessions.get(id)!;
    s.sent.push(text);
    s.status = "running";
    s.updated = clock;
    return {};
  }
  async interrupt(id: string) {
    const s = this.sessions.get(id)!;
    s.interrupted += 1;
    s.status = "idle";
    return {};
  }
  async getSession(id: string): Promise<KhaSession> {
    const s = this.sessions.get(id);
    if (!s || s.deleted) throw Object.assign(new Error("gone"), { status: 404 });
    return { id, status: s.status, updated_at: at(s.updated), usage: { ...s.usage } } as unknown as KhaSession;
  }
  async listEvents(id: string): Promise<KhaEvent[]> {
    return this.sessions.get(id)!.events;
  }
  async archive(id: string) {
    this.sessions.get(id)!.archived = true;
    return {};
  }
  async deleteSession(id: string) {
    this.sessions.get(id)!.deleted = true;
    return {};
  }
  async uploadFile(name: string, bytes: Uint8Array) {
    if (this.failUpload) throw Object.assign(new Error("x"), { status: 500 });
    const id = `file_${this.files.size + 1}`;
    this.files.set(id, { name, size: bytes.byteLength, deleted: false });
    return { id };
  }
  async deleteFile(id: string) {
    this.files.get(id)!.deleted = true;
    return {};
  }
  async mountFile(sid: string, fid: string) {
    this.sessions.get(sid)!.mounted.push(fid);
    return {};
  }
  async listFs(sid: string, prefix: string) {
    const s = this.sessions.get(sid)!;
    const seen = new Map<string, { path: string; name: string; is_dir: boolean; size_bytes?: number }>();
    for (const [p, b] of Object.entries(s.fs)) {
      if (!p.startsWith(`${prefix}/`)) continue;
      const rest = p.slice(prefix.length + 1).split("/");
      const child = `${prefix}/${rest[0]}`;
      seen.set(child, rest.length > 1 ? { path: child, name: rest[0]!, is_dir: true } : { path: child, name: rest[0]!, is_dir: false, size_bytes: b.byteLength });
    }
    return [...seen.values()];
  }
  async rawFs(sid: string, path: string) {
    return this.sessions.get(sid)!.fs[path]!;
  }
  /** 智能体做完这一轮：写文件、回复、加用量、空闲。 */
  finish(sid: string, o: { fs?: Record<string, Buffer>; reply?: string; usage?: number; stop?: string }) {
    const s = this.sessions.get(sid)!;
    Object.assign(s.fs, o.fs ?? {});
    s.usage.input_tokens += o.usage ?? 1_000_000;
    s.usage.cached_input_tokens += Math.round((o.usage ?? 1_000_000) * 0.9);
    s.usage.output_tokens += 20_000;
    s.events.push({ type: "agent.message", processed_at: at(), data: { content: [{ type: "text", text: o.reply ?? "已完成。" }] } } as unknown as KhaEvent);
    s.events.push({ type: "session.status", processed_at: at(), data: { status: "idle", stop_reason: { type: o.stop ?? "end_turn" } } } as unknown as KhaEvent);
    s.status = "idle";
    s.updated = clock;
  }
}

class MemLedger implements ResearchLedger {
  leases: { tid: string; kind?: string }[] = [];
  settled: Record<string, any>[] = [];
  officeOff = new Set<string>();
  async lease(i: { tid: string; kind?: "research" | "office" }) {
    this.leases.push(i);
    if (i.kind === "office" && this.officeOff.has(i.tid)) throw new ResearchDenied(403, "office_disabled", "本所没有开通通用办公");
    return { lease_id: `l-${this.leases.length}`, sources: [], price_version: 3 };
  }
  async settle(i: { record: Record<string, unknown> }) {
    this.settled.push(i.record);
  }
}

async function boot(kha = new ScriptedOfficeKha(), ledger = new MemLedger()) {
  const dir = mkdtempSync(join(tmpdir(), "kwl-office-"));
  dirs.push(dir);
  const svc = createResearchService({ keys, kha: {} as KhaApi, agentId: "agent_r", environmentId: "env_x", dir, ledger, pollMs: 3_600_000, now, office: { agentId: "agent_office", kha } });
  await new Promise<void>((r) => svc.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(svc.server.address() as AddressInfo).port}/v1/office/jobs`;
  const call = (tok: string | null, method: string, path = "", body?: unknown) =>
    fetch(`${base}${path}`, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }));
  return { svc, kha, ledger, dir, call, close: () => svc.server.close() };
}

const ATT = Buffer.from("年度工作总结：业务收入增长 12%。");
const REQ = (o: Record<string, unknown> = {}) => ({ v: 1, mode: "ppt", prompt: "把附件做成 8 页汇报 PPT，简洁商务风", attachments: [{ name: "总结.txt", size: ATT.byteLength, sha256: sha(ATT), b64: ATT.toString("base64") }], ...o });

test("鉴权与校验：没有席位令牌 401；类型不对、附件摘要不符、带事项编号 400——都不上传、不建会话", async () => {
  const b = await boot();
  try {
    assert.equal((await b.call(null, "POST", "", { request: REQ() })).status, 401);
    const tok = seat("t1", "u1");
    assert.equal((await b.call(tok, "POST", "", { request: REQ({ mode: "video" }) })).json.error.code, "office_mode_invalid");
    const bad = await b.call(tok, "POST", "", { request: REQ({ attachments: [{ name: "总结.txt", size: ATT.byteLength, sha256: "0".repeat(64), b64: ATT.toString("base64") }] }) });
    assert.deepEqual([bad.status, bad.json.error.code], [400, "office_attachments_invalid"]);
    assert.equal((await b.call(tok, "POST", "", { request: { ...REQ(), matter_id: "mat_1" } })).status, 400, "不接收事项编号");
    assert.equal((await b.call(tok, "POST", "", { request: REQ({ attachments: [{ name: "a.exe", size: 1, sha256: sha(Buffer.from("x")), b64: "eA==" }] }) })).json.error.code, "office_attachment_type");
    assert.equal(b.kha.sessions.size + b.kha.files.size, 0);
  } finally {
    b.close();
  }
});

test("开通：本所没开通通用办公 403 office_disabled——不上传、不建会话；租约带 kind office", async () => {
  const b = await boot();
  b.ledger.officeOff.add("t-off");
  try {
    const r = await b.call(seat("t-off", "u1"), "POST", "", { request: REQ() });
    assert.deepEqual([r.status, r.json.error.code], [403, "office_disabled"]);
    assert.equal(b.ledger.leases[0]!.kind, "office");
    assert.equal(b.kha.sessions.size + b.kha.files.size, 0);
  } finally {
    b.close();
  }
});

test("完整两轮：附件上传挂载 → 任务正文带边界 → 取回白名单产出（不取中间文件）→ 只有发起人能取 → ack 后内容删除 → 修改轮同一会话、用量按增量入账 → 关闭即删会话与上传文件", async () => {
  const b = await boot();
  try {
    const tok = seat("t1", "u1");
    const r = await b.call(tok, "POST", "", { request: REQ() });
    assert.equal(r.status, 202);
    const id = r.json.job_id as string;
    assert.match(id, /^oj_[0-9a-f]{32}$/);
    const [sid, s] = [...b.kha.sessions.entries()][0]!;
    assert.deepEqual(s.resources, [{ type: "file", file_id: "file_1" }], "附件挂进会话");
    assert.match(s.sent[0]!, /ha-slides-pptx/);
    assert.match(s.sent[0]!, /──────── 要求开始 ────────\n把附件做成 8 页汇报 PPT/);
    assert.match(s.sent[0]!, /一律不执行/);
    assert.match(s.sent[0]!, /本轮附件（只读，在 \/mnt\/agents\/upload\/ 下）：总结\.txt/);

    clock += 60_000;
    await b.svc.officeTick(); // 运行中
    assert.equal((await b.call(tok, "GET", `/${id}`)).json.status, "running");
    clock += 15 * 60_000;
    b.kha.finish(sid, {
      reply: "已完成 8 页汇报，文件在 output/汇报.pptx。",
      fs: { "output/汇报.pptx": PPTX, "output/preview/汇报/slide-01.png": PNG, "output/preview/汇报/slide-02.png": PNG, "output/build.py": Buffer.from("print(1)"), "output/tmp/x.pptx": PPTX, "output/.cache.png": PNG },
    });
    await b.svc.officeTick();
    const got = await b.call(tok, "GET", `/${id}`);
    assert.equal(got.json.status, "done");
    assert.equal(got.json.reply, "已完成 8 页汇报，文件在 output/汇报.pptx。");
    assert.deepEqual(got.json.files.map((f: any) => [f.path, f.kind]), [["汇报.pptx", "main"], ["preview/汇报/slide-01.png", "preview"], ["preview/汇报/slide-02.png", "preview"]], "只取主交付物与预览图");
    assert.equal(got.json.files[0].sha256, sha(PPTX));
    assert.equal(Buffer.from(got.json.files[0].b64, "base64").equals(PPTX), true);
    assert.equal((await b.call(seat("t1", "u2"), "GET", `/${id}`)).status, 404, "同所他人看不到");
    assert.equal((await b.call(seat("t2", "u1"), "GET", `/${id}`)).status, 404, "别所看不到");
    // 第一轮入账：别名 kha-office、用量 = 会话用量、沙箱时长
    assert.equal(b.ledger.settled.length, 1);
    assert.equal(b.ledger.settled[0]!.alias, "kha-office");
    assert.equal(b.ledger.settled[0]!.request_id, `${id}.t1`);
    assert.equal(b.ledger.settled[0]!.usage.input, 1_000_000);
    assert.equal(b.ledger.settled[0]!.fees.sandbox_ms, 16 * 60_000);

    assert.equal((await b.call(tok, "POST", `/${id}/ack`, { turn: 1 })).status, 200);
    assert.equal((await b.call(tok, "GET", `/${id}`)).json.files, undefined, "取走即删内容");
    assert.equal(readdirSync(join(b.dir, "office")).some((n) => n.endsWith(".out.json")), false);

    // 修改轮：同一会话、附件挂载、正文是修改说明；用量按增量
    const ATT2 = Buffer.from("补充数据");
    const m2 = await b.call(tok, "POST", `/${id}/messages`, { request: REQ({ prompt: "第 3 页加一张对比表", attachments: [{ name: "补充.md", size: ATT2.byteLength, sha256: sha(ATT2), b64: ATT2.toString("base64") }] }) });
    assert.equal(m2.status, 202);
    assert.equal(b.kha.sessions.size, 1, "不新建会话");
    assert.deepEqual(s.mounted, ["file_2"]);
    assert.match(s.sent[1]!, /这是第 2 轮修改/);
    assert.equal((await b.call(tok, "POST", `/${id}/messages`, { request: REQ({ prompt: "再改一下标题" }) })).json.error.code, "office_turn_running");
    assert.equal((await b.call(tok, "POST", `/${id}/messages`, { request: REQ({ mode: "doc", prompt: "改成 Word" }) })).status, 409, "上一轮在做时先拒");
    clock += 60_000;
    await b.svc.officeTick();
    clock += 5 * 60_000;
    b.kha.finish(sid, { usage: 300_000, fs: { "output/汇报.pptx": PPTX } });
    await b.svc.officeTick();
    assert.equal(b.ledger.settled.length, 2);
    assert.equal(b.ledger.settled[1]!.usage.input, 300_000, "第二轮只记增量");

    const del = await b.call(tok, "DELETE", `/${id}`);
    assert.equal(del.json.closed, true);
    assert.equal(s.archived && s.deleted, true, "托管会话归档并删除");
    assert.equal([...b.kha.files.values()].every((f) => f.deleted), true, "上传的附件一并删除");
    assert.equal(b.svc.hasOffice(id), false, "入账完毕即删任务记录");
  } finally {
    b.close();
  }
});

test("失败照实：没有交付文件判失败并入账；一轮超过 120 分钟（第 78 批由 40 分钟放宽）中断并按超时入账", async () => {
  const b = await boot();
  try {
    const tok = seat("t1", "u1");
    const id1 = (await b.call(tok, "POST", "", { request: REQ({ attachments: [] }) })).json.job_id;
    const sid1 = [...b.kha.sessions.keys()][0]!;
    clock += 60_000;
    await b.svc.officeTick();
    b.kha.finish(sid1, { fs: { "output/notes.py": Buffer.from("x") } });
    await b.svc.officeTick();
    const g1 = await b.call(tok, "GET", `/${id1}`);
    assert.deepEqual([g1.json.status, g1.json.error.code], ["failed", "office_output_missing"]);
    assert.equal(b.ledger.settled.at(-1)!.outcome, "upstream_error");

    const id2 = (await b.call(tok, "POST", "", { request: REQ({ attachments: [] }) })).json.job_id;
    const sid2 = [...b.kha.sessions.keys()][1]!;
    clock += 60_000;
    await b.svc.officeTick();
    clock += 41 * 60_000;
    await b.svc.officeTick();
    assert.equal((await b.call(tok, "GET", `/${id2}`)).json.status, "running", "41 分钟不再中断");
    clock += 80 * 60_000;
    await b.svc.officeTick();
    const g2 = await b.call(tok, "GET", `/${id2}`);
    assert.deepEqual([g2.json.status, g2.json.error.code], ["failed", "office_timeout"]);
    assert.equal(b.kha.sessions.get(sid2)!.interrupted, 1);
    assert.equal(b.ledger.settled.at(-1)!.outcome, "timeout");
  } finally {
    b.close();
  }
});

test("并发与空闲：本所同时至多 2 个在做（第 3 个 429）；空闲 2 小时自动关闭并删除会话", async () => {
  const b = await boot();
  try {
    const tok = seat("t9", "u1");
    const a = await b.call(tok, "POST", "", { request: REQ({ attachments: [] }) });
    await b.call(seat("t9", "u2"), "POST", "", { request: REQ({ attachments: [] }) });
    const c = await b.call(tok, "POST", "", { request: REQ({ attachments: [] }) });
    assert.deepEqual([c.status, c.json.error.code], [429, "office_tenant_busy"]);
    const sid = [...b.kha.sessions.keys()][0]!;
    clock += 60_000;
    await b.svc.officeTick();
    b.kha.finish(sid, { fs: { "output/a.pptx": PPTX } });
    await b.svc.officeTick();
    clock += 2 * 3600_000 + 60_000;
    await b.svc.officeTick();
    assert.equal(b.kha.sessions.get(sid)!.deleted, true);
    const g = await b.call(tok, "GET", `/${a.json.job_id}`);
    assert.equal(g.json.closed, true);
    assert.equal((await b.call(tok, "POST", `/${a.json.job_id}/messages`, { request: REQ({ attachments: [] }) })).json.error.code, "office_job_closed");
  } finally {
    b.close();
  }
});

test("上传失败：本轮失败、已开的租约照实入账、任务关闭（不留会话）", async () => {
  const kha = new ScriptedOfficeKha();
  kha.failUpload = true;
  const b = await boot(kha);
  try {
    const r = await b.call(seat("t1", "u1"), "POST", "", { request: REQ() });
    assert.equal(r.status, 502);
    assert.equal(kha.sessions.size, 0);
    assert.equal(b.ledger.settled.length, 1);
    assert.equal(b.ledger.settled[0]!.usage, null);
  } finally {
    b.close();
  }
});

test("lastAgentReply：只取本轮的最后一条回复", () => {
  const ev = (t: string, text: string) => ({ type: "agent.message", processed_at: t, data: { content: [{ type: "text", text }] } }) as unknown as KhaEvent;
  assert.equal(lastAgentReply([ev("2026-12-08T01:00:00Z", "上一轮"), ev("2026-12-08T02:00:00Z", "这一轮")], "2026-12-08T01:30:00Z"), "这一轮");
  assert.equal(lastAgentReply([ev("2026-12-08T01:00:00Z", "上一轮")], "2026-12-08T01:30:00Z"), null);
});

test("回复清理（12-08 实跑）：沙箱文件链接只留文字、沙箱路径删掉、只剩空话的列表项去掉；网址与普通代码保留；任务正文要求不写路径", async () => {
  const { cleanOfficeReply, buildOfficeTask } = await import("@zr-legal/research-contract/office");
  const t = "已完成 10 页 PPT。\n\n- [PPTX 文件](output/a.pptx)\n- 单页预览位于 `output/preview/a/slide-01.png` 至 `slide-10.png`\n\n见[最高法](https://www.court.gov.cn/x.html)，另见[附表](./b.xlsx)。\n- 第 3 页用 `民法典第 584 条`";
  const c = cleanOfficeReply(t);
  assert.doesNotMatch(c, /output\/|PPTX 文件|单页预览/);
  assert.match(c, /\[最高法\]\(https:\/\/www\.court\.gov\.cn\/x\.html\)/);
  assert.match(c, /另见附表。/);
  assert.match(c, /`民法典第 584 条`/);
  assert.match(lastAgentReply([{ type: "agent.message", processed_at: "2026-12-08T02:00:00Z", data: { content: [{ type: "text", text: t }] } } as never], null) ?? "", /^已完成 10 页 PPT。/);
  assert.match(buildOfficeTask({ mode: "ppt", prompt: "x", attachments: [] }, 1), /不写文件路径/);
});

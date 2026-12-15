/**
 * V55 S1 与 G1a：用途标签与第二跳——真实控制面订阅（设备公钥从签名目录来）+ 真实网关 + 真实 HTTP 上游。
 * 正例：设备签的标签通过、用途记进计量；反例：清单外、不许走网关的用途、别人的签名、换了正文 / 事项 / 请求编号、过期、别家电脑、缺失（过渡收、要求时拒）。
 * 第二跳：上游只收到网关自己的密钥与请求编号，律师侧的任何请求头（席位令牌、匿名事项编号、用途标签）都不往外带。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { PURPOSE_TAG_HEADER, publicKeyMap, signPurposeTag, type EgressPurpose } from "@zr-legal/firm-trust";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import { GatewayFeedSubscriber } from "@zr-legal/control-plane";
import { createLegalGateway, DEFAULT_ROUTES, memoryMeter, OpenAICompatProvider, type MeterRecord } from "../src/index.ts";
import { SECRET, world, type Member, type Team } from "../../control-plane/test/v55-world.ts";

const UPKEY = "sk-v55-second-hop-NOLEAK";
const { privateKey, publicKey } = devSeatKeyPair();
let x: Awaited<ReturnType<typeof world>>;
let T: Team;
let O: Team;
let feed: GatewayFeedSubscriber;
let up: Server;
let upBase = "";
const seen: { headers: IncomingHttpHeaders; body: any; url: string }[] = [];
const servers: Server[] = [];
const gateways: Record<"transition" | "required", { base: string; gw: ReturnType<typeof createLegalGateway>; meter: ReturnType<typeof memoryMeter> }> = {} as never;

before(async () => {
  x = await world();
  T = await x.team("甲律师事务所", [["l", "陈律师", "lawyer"]]);
  O = await x.team("乙律师事务所", [["l", "别家律师", "lawyer"]]);
  up = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({ headers: req.headers, body: JSON.parse(raw), url: req.url! });
      res.writeHead(200, { "content-type": "application/json", "x-secret-upstream": "1" });
      res.end(JSON.stringify({ id: "c1", choices: [{ index: 0, message: { role: "assistant", content: "好" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  await new Promise<void>((r) => up.listen(0, "127.0.0.1", () => r()));
  upBase = `http://127.0.0.1:${(up.address() as AddressInfo).port}/v1`;
  feed = new GatewayFeedSubscriber({ url: `${x.base}/v1/feed/gateway`, serviceSecret: SECRET, keys: publicKeyMap(x.cp.publicKeys.envelope), minRefreshMs: 0 });
  await feed.refresh();
  for (const mode of ["transition", "required"] as const) {
    const meter = memoryMeter();
    const gw = createLegalGateway({ keys: new Map([["k1", publicKey]]), feed, purposeTag: mode, provider: new OpenAICompatProvider({ baseUrl: upBase, apiKey: UPKEY }), routes: DEFAULT_ROUTES, meter, budgets: new Map([[T.tid, 1_000_000], [O.tid, 1_000_000]]) });
    await new Promise<void>((r) => gw.listen(0, "127.0.0.1", () => r()));
    servers.push(gw);
    gateways[mode] = { base: `http://127.0.0.1:${(gw.address() as AddressInfo).port}`, gw, meter };
  }
});
after(async () => {
  for (const s of [...servers, up]) {
    s.closeAllConnections();
    s.close();
  }
  feed.stop();
  await x.stop();
});

const BODY = JSON.stringify({ model: "legal/k3", max_tokens: 64, messages: [{ role: "user", content: "核对第七条" }] });
type Over = { purpose?: EgressPurpose; tid?: string; deviceId?: string; requestId?: string; anonMatter?: string; body?: string; now?: number; priv?: string; raw?: string | null };
async function chat(o: Over = {}, mode: "transition" | "required" = "transition", who: { t: Team; m: Member } = { t: T, m: T.m.l! }, anon = "anon_v55_0001") {
  const rid = `rq_${randomBytes(8).toString("hex")}`;
  const d = who.m.dev;
  const tag = o.raw !== undefined ? o.raw : signPurposeTag({ purpose: o.purpose ?? "task", tid: o.tid ?? who.t.tid, deviceId: o.deviceId ?? d.cert.deviceId, requestId: o.requestId ?? rid, anonMatter: o.anonMatter ?? anon, dataLevel: "L1", body: o.body ?? BODY, now: o.now ?? Date.now() }, { signer: o.priv ?? d.priv });
  const token = issueSeatToken({ tid: who.t.tid, uid: who.m.uid, sid: `s-${who.m.uid}`, dev: d.cert.deviceId, kid: "k1" }, privateKey);
  const r = await fetch(`${gateways[mode].base}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-kwl-anon-matter": anon, "x-kwl-data-level": "L1", "x-kwl-request-id": rid, ...(tag === null ? {} : { [PURPOSE_TAG_HEADER]: tag }) }, body: BODY });
  return { status: r.status, json: (await r.json()) as any, headers: r.headers };
}
const code = async (p: ReturnType<typeof chat>) => {
  const r = await p;
  return [r.status, r.json.error?.code ?? null];
};
const lastRec = (mode: "transition" | "required") => (gateways[mode].meter as unknown as { records: MeterRecord[] }).records.filter((m) => m.kind === "settle").at(-1)!.record!;

test("合法标签：放行，用途进计量记录与计数", async () => {
  for (const p of ["task", "review", "edit"] as const) {
    assert.deepEqual(await code(chat({ purpose: p }, "required")), [200, null], p);
    assert.equal(lastRec("required").purpose, p);
  }
  assert.deepEqual(gateways.required.gw.metrics().purposes, { task: 1, review: 1, edit: 1 });
});

test("坏标签一律拒绝、不到上游：清单外、不许走网关、冒名签名、换正文 / 事项 / 请求编号、过期、别家电脑、乱写", async () => {
  const n = seen.length;
  assert.throws(() => signPurposeTag({ purpose: "gossip" as never, tid: T.tid, deviceId: "d", requestId: "r", body: BODY }, { signer: T.m.l!.dev.priv }), /没有这个用途/);
  for (const p of ["sync", "sms", "stats", "office"] as const) assert.deepEqual(await code(chat({ purpose: p })), [403, "purpose_not_allowed"], p);
  // 清单外的用途（绕过造标签的函数自己拼）
  const good = signPurposeTag({ purpose: "task", tid: T.tid, deviceId: T.m.l!.dev.cert.deviceId, requestId: "r", anonMatter: "anon_v55_0001", dataLevel: "L1", body: BODY }, { signer: T.m.l!.dev.priv }).split(".");
  const payload = { ...JSON.parse(Buffer.from(good[1]!, "base64url").toString()), p: "gossip" };
  assert.deepEqual(await code(chat({ raw: `v1.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${good[2]}` })), [403, "purpose_not_allowed"]);
  const cases: [string, Over][] = [
    ["别人的钥匙签的", { priv: T.admin.dev.priv }],
    ["别家电脑签、填本所编号", { priv: O.m.l!.dev.priv }],
    ["填别家租户", { tid: O.tid }],
    ["填同所另一台电脑", { deviceId: T.admin.dev.cert.deviceId }],
    ["换了正文", { body: BODY.replace("第七条", "第八条") }],
    ["换了事项", { anonMatter: "anon_v55_0002" }],
    ["旧请求的标签拿来重用", { requestId: "rq_old" }],
    ["过期", { now: Date.now() - 11 * 60_000 }],
    ["乱写", { raw: "v1.abc.def" }],
    ["空", { raw: "x" }],
  ];
  for (const [why, o] of cases) for (const mode of ["transition", "required"] as const) assert.deepEqual(await code(chat(o, mode)), [403, "purpose_tag_invalid"], `${why}（${mode}）`);
  assert.equal(seen.length, n, "没有一次到上游");
});

test("旧客户端没有标签：过渡期照收并计数；改为要求后拒绝", async () => {
  assert.deepEqual(await code(chat({ raw: null })), [200, null]);
  assert.equal(gateways.transition.gw.metrics().purposes.missing, 1);
  assert.equal(lastRec("transition").purpose, null);
  assert.deepEqual(await code(chat({ raw: null }, "required")), [403, "purpose_tag_missing"]);
});

test("不使用 AI 的事项：网关拒绝且不到上游；别家同一编号照常；取消后恢复", async () => {
  const anon = randomBytes(24).toString("base64url");
  const put = (b: boolean) => T.m.l!.dev.call("PUT", `/v1/anon-matters/${anon}/ai-block`, { blocked: b });
  assert.equal((await put(true)).status, 200);
  await feed.refresh();
  const n = seen.length;
  assert.deepEqual(await code(chat({}, "transition", { t: T, m: T.m.l! }, anon)), [403, "matter_ai_blocked"]);
  assert.equal(seen.length, n);
  assert.deepEqual(await code(chat({}, "transition", { t: O, m: O.m.l! }, anon)), [200, null]);
  await put(false);
  await feed.refresh();
  assert.deepEqual(await code(chat({}, "transition", { t: T, m: T.m.l! }, anon)), [200, null]);
});

test("第二跳：上游只看到网关的密钥与请求编号；律师侧的令牌、事项编号、用途标签、成员编号都不带出去；上游的响应头不原样回给客户端", async () => {
  const r = await chat({ purpose: "task" });
  assert.equal(r.status, 200);
  const s = seen.at(-1)!;
  assert.equal(s.url, "/v1/chat/completions");
  assert.equal(s.headers.authorization, `Bearer ${UPKEY}`);
  assert.deepEqual(Object.keys(s.headers).filter((k) => k.startsWith("x-")).sort(), ["x-request-id"]);
  const all = JSON.stringify({ h: s.headers, b: s.body });
  for (const v of ["anon_v55_0001", T.tid, T.m.l!.uid, T.m.l!.dev.cert.deviceId, "purpose", "zst1"]) assert.ok(!all.includes(v), v);
  assert.equal(s.body.model, "kimi-k3.1-pro");
  assert.equal(r.headers.get("x-secret-upstream"), null);
  assert.ok(!JSON.stringify(r.json).includes(UPKEY));
});

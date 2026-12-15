/**
 * V55 两端合测：真实控制面 + 真实订阅 + 真实中继（服务间接口走 HTTP）。
 * 走完：律师申请删除 → 风控确认 → 中继删除 → 执行报告回到治理文件 → 运营撤销删除与重置须律所确认 → 本所审计与通知。名称均为虚构。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publicKeyMap, type FirmGovernanceBody } from "@zr-legal/firm-trust";
import { devOpsRoster, fileOpsGuard } from "@zr-legal/ops-auth/testing";
import { GatewayFeedSubscriber } from "../../control-plane/src/index.ts";
import { SECRET, world, type Member, type Team } from "../../control-plane/test/v55-world.ts";
import { createRelayApi, relayControl } from "../src/index.ts";
import { firm, type Dev } from "./fixtures/chain-fixture.ts";

let x: Awaited<ReturnType<typeof world>>;
let T: Team;
let relay: ReturnType<typeof createRelayApi>;
let base = "";
let tA = "";
let tR = "";
let relayFeed: GatewayFeedSubscriber;
const OPS = devOpsRoster([{ id: "op_0001", perms: ["relay.reset", "tenant.purge"] }], { issuedAt: Date.now() });
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const until = async (f: () => Promise<boolean>) => {
  for (let i = 0; i < 60; i++) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail("等不到");
};

before(async () => {
  x = await world();
  T = await x.team("甲律师事务所", [["p", "周合伙", "partner"], ["r", "钱风控", "lawyer"], ["l", "陈律师", "lawyer"]]);
  tA = await x.web(T.admin.email);
  await x.appoint(tA, await x.web(T.m.p!.email), T.m.r!.uid);
  tR = await x.web(T.m.r!.email);
  const feed = new GatewayFeedSubscriber({ url: `${x.base}/v1/feed/gateway`, serviceSecret: SECRET, keys: publicKeyMap(x.cp.publicKeys.envelope), minRefreshMs: 0 });
  await feed.refresh();
  // 律所策略另有用例；这里只让它放行
  const open = (relayFeed = Object.create(feed, { shareRelayAllowed: { value: () => true } }) as GatewayFeedSubscriber);
  relay = createRelayApi({
    dir: mkdtempSync(join(tmpdir(), "kwl-v55ctl-")),
    keys: publicKeyMap(x.cp.publicKeys.seatFor("relay")),
    feed: open,
    control: relayControl({ baseUrl: x.base, serviceSecret: SECRET }),
    reportEveryMs: 50,
    now: x.now,
    accessLog: () => undefined,
    opsGuard: fileOpsGuard({ dir: mkdtempSync(join(tmpdir(), "kwl-v55ctl-ops-")), audience: "relay", roster: OPS.roster, rosterKeys: OPS.rosterKeys, now: x.now }),
  });
  await new Promise<void>((r) => relay.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
});
after(async () => {
  relay.closeAllConnections();
  await new Promise<void>((r) => relay.close(() => r()));
  await x.stop();
});

const tokens = new Map<string, { at: number; t: { status: number; json: any; text: string } }>();
const call = async (m: Member, method: string, path: string, body?: unknown) => {
  // 凭据每小时限量：取过的在用例里接着用（10 分钟内）
  const had = tokens.get(m.uid);
  const t = had && x.now() - had.at < 600_000 ? had.t : await m.dev.call("POST", "/v1/relay-token", {}, { session: m.session });
  assert.equal(t.status, 200, t.text);
  if (t !== had?.t) tokens.set(m.uid, { at: x.now(), t });
  const bin = Buffer.isBuffer(body);
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${t.json.token}`, ...(body !== undefined && !bin ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: bin ? new Uint8Array(body as Buffer) : JSON.stringify(body) } : {}) });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
};
const ops = async (path: string) => {
  const r = await fetch(`${base}${path}`, { method: "DELETE", headers: OPS.sign("op_0001", "relay", { method: "DELETE", path }, x.now()) });
  return { status: r.status, json: (await r.json()) as any };
};
const gov = async () => x.open<FirmGovernanceBody>((await T.m.l!.dev.call("GET", "/v1/firm-governance")).json, "kwl-firm-governance");
const approve = async (what: "reset" | "restore", matter_id: string) => {
  const r = await x.as(tA, "POST", "/v1/firm/relay-ops", { what, matter_id });
  assert.equal(r.status, 200, r.text);
  const c = await x.as(tR, "POST", `/v1/firm/relay-ops/${r.json.request.id}/confirm`, { checked: true });
  assert.equal(c.status, 200, c.text);
  return r.json.request.id as string;
};

test("两端合测：删除执行后治理文件带上 executed_at；运营撤销删除、重置都须律所先确认，动过之后本所审计与通知里都有", async () => {
  const lead: Dev = { id: T.m.l!.dev.cert.deviceId, uid: T.m.l!.uid, cert: T.m.l!.dev.cert, priv: T.m.l!.dev.priv };
  const mid = `mat_${randomUUID()}`;
  const ch = firm(T.tid).chain(mid);
  const g = ch.genesis(lead);
  const buf = randomBytes(64);
  assert.equal((await call(T.m.l!, "PUT", `/v1/relay/matters/${mid}/chunks/${sha(buf)}`, buf)).status, 200);
  const seg = { segment_id: `seg_${lead.id}_${x.now().toString(36)}_0000000a`, sha256: sha(buf), size: 64, chunks: [sha(buf)], blob_chunks: [], epoch: 1, readers: [lead.id] };
  assert.equal((await call(T.m.l!, "POST", `/v1/relay/matters/${mid}/segments`, seg)).status, 200);
  const est = await call(T.m.l!, "POST", `/v1/relay/matters/${mid}/chain`, { rows: ch.rows });
  assert.equal(est.json.established, true, JSON.stringify(est.json));
  const path = `/v1/relay/ops/tenants/${T.tid}/matters/${mid}`;
  // 运营想直接重置：不行
  assert.deepEqual([await ops(path)].map((r) => [r.status, r.json.error]), [[409, "relay_op_confirmation_required"]]);
  // 删除：申请 → 确认 → 中继删
  const a = await T.m.l!.dev.call("POST", "/v1/matter-confirmations", { action: "delete", matter_id: mid, owners: [lead.uid], reason: "early" });
  const id = a.json.confirmation.id as string;
  assert.equal((await T.m.r!.dev.call("POST", `/v1/matter-confirmations/${id}/confirm`, { checked: true })).status, 200);
  const del = await call(T.m.l!, "DELETE", `/v1/relay/matters/${mid}`, { statement: ch.statement(lead, [g], new Date(x.now()).toISOString()) });
  assert.equal(del.status, 200, JSON.stringify(del.json));
  await until(async () => !!(await gov()).confirmations.find((c) => c.id === id)?.executed_at);
  assert.ok(x.audit(T.tid).some((e) => e.action === "matter.delete_executed" && e.target === mid));
  // 撤销删除
  assert.equal((await ops(path)).json.error, "relay_op_confirmation_required");
  await approve("restore", mid);
  assert.equal((await ops(path)).json.restored, true);
  assert.ok(!(await gov()).confirmations.some((c) => c.matter_id === mid));
  assert.equal((await call(T.m.l!, "GET", `/v1/relay/matters/${mid}/segments/0`)).json.items.length, 1, "原样恢复");
  // 重置：要另一份确认，且只管一次
  assert.equal((await ops(path)).json.error, "relay_op_confirmation_required");
  const rid = await approve("reset", mid);
  assert.equal((await ops(path)).status, 200);
  assert.equal((await ops(path)).json.error, "relay_op_confirmation_required", "一份确认只重置一次");
  assert.equal((await ops(`${path}/chain`)).status, 200, "清链用同一份");
  const acts = x.audit(T.tid).filter((e) => e.actor.kind === "ops").map((e) => [e.actor.id, e.action, e.target]);
  assert.deepEqual(acts, [["op_0001", "relay.matter_restored", mid], ["op_0001", "relay.matter_reset", mid], ["op_0001", "relay.chain_cleared", mid]]);
  const n = (await x.notices(T.m.r!)).filter((k) => k.kind === "relay_op");
  assert.equal(n.length, 3);
  assert.ok(n.some((k) => k.text.includes(rid)));
  // 整体删除：没终止的不许
  assert.equal((await ops(`/v1/relay/ops/tenants/${T.tid}`)).json.error, "tenant_active");
});

test("两端合测：控制面还是旧版（没有这个接口）或凭据不对时，运营动作一律 503，不动数据", async () => {
  for (const c of [relayControl({ baseUrl: x.base, serviceSecret: "wrong-secret-0000000000000000000000" }), relayControl({ baseUrl: `${x.base}/nope`, serviceSecret: SECRET })]) {
    assert.deepEqual(await c.authorize({ op: "matter_reset", op_id: "0".repeat(64), tid: T.tid, matter_id: `mat_${randomUUID()}`, operator: "op_0001", not_by: [] }), { ok: false, status: 503, code: "control_plane_unavailable" });
    assert.equal(await c.report([{ kind: "matter_deleted", tid: T.tid, matter_id: `mat_${randomUUID()}`, at: new Date().toISOString(), by: T.m.l!.uid, confirmation_id: "mcf_0000000000000001" }]), false);
  }
});

test("两端合测（隔离）：名单外的成员拉段、取块、推段、交链都是 403 matter_isolated；订阅不新鲜也照拦；负责人提出、风控确认撤销后恢复；别的事项不受影响", async () => {
  const dev = (m: Member): Dev => ({ id: m.dev.cert.deviceId, uid: m.uid, cert: m.dev.cert, priv: m.dev.priv });
  const [l, p] = [T.m.l!, T.m.p!];
  const [lead, other] = [dev(l), dev(p)];
  const make = async () => {
    const mid = `mat_${randomUUID()}`;
    const ch = firm(T.tid).chain(mid);
    const g = ch.genesis(lead);
    ch.member(lead, other.uid, "editor", [g]);
    const buf = randomBytes(64);
    assert.equal((await call(l, "PUT", `/v1/relay/matters/${mid}/chunks/${sha(buf)}`, buf)).status, 200);
    const seg = { segment_id: `seg_${lead.id}_${x.now().toString(36)}_${randomBytes(4).toString("hex")}`, sha256: sha(buf), size: 64, chunks: [sha(buf)], blob_chunks: [], epoch: 1, readers: [lead.id, other.id] };
    const r = await call(l, "POST", `/v1/relay/matters/${mid}/segments`, seg);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const est = await call(l, "POST", `/v1/relay/matters/${mid}/chain`, { rows: ch.rows });
    assert.equal(est.json.established, true, JSON.stringify(est.json));
    return { mid, ch, buf };
  };
  const [a, b] = [await make(), await make()];
  const R = (mid: string) => `/v1/relay/matters/${mid}`;
  const state = async () => {
    const buf = randomBytes(64);
    const tries = [await call(p, "GET", `${R(a.mid)}/segments/0`), await call(p, "GET", `${R(a.mid)}/chunks/${sha(a.buf)}`), await call(p, "PUT", `${R(a.mid)}/chunks/${sha(buf)}`, buf), await call(p, "POST", `${R(a.mid)}/chain`, { rows: a.ch.rows })];
    return tries.map((r) => (r.status === 200 ? "200" : `${r.status} ${r.json?.error}`));
  };
  assert.deepEqual(await state(), ["200", "200", "200", "200"], "隔离之前都能用");
  tR = await x.web(T.m.r!.email);
  assert.equal((await x.as(tR, "PUT", "/v1/firm/isolations", { items: [{ matter_id: a.mid, allowed: [l.uid] }] })).status, 200);
  await relayFeed.refresh();
  const shut = Array(4).fill("403 matter_isolated");
  assert.deepEqual(await state(), shut);
  assert.equal((await call(l, "GET", `${R(a.mid)}/segments/0`)).status, 200, "名单里的照常");
  assert.equal((await call(p, "GET", `${R(b.mid)}/segments/0`)).status, 200, "别的事项照常");
  const ch = await call(p, "GET", "/v1/relay/changes/0");
  if (ch.status === 200) assert.ok(!JSON.stringify(ch.json).includes(a.mid) && JSON.stringify(ch.json).includes(b.mid), "取新段时也不给");
  // 订阅过期：其余放宽类一律失效，隔离照拦
  const real = relayFeed.refresh;
  Object.defineProperty(relayFeed, "fresh", { value: () => false, configurable: true });
  relayFeed.refresh = async () => undefined;
  assert.deepEqual((await state())[0], "403 matter_isolated");
  delete (relayFeed as any).fresh;
  relayFeed.refresh = real;
  // 撤销
  const ask = await l.dev.call("POST", "/v1/matter-confirmations", { action: "release_isolation", matter_id: a.mid, owners: [l.uid], reason: "other" });
  assert.equal(ask.status, 200, ask.text);
  await relayFeed.refresh();
  assert.deepEqual(await state(), shut, "只提出不算撤销");
  assert.equal((await T.m.r!.dev.call("POST", `/v1/matter-confirmations/${ask.json.confirmation.id}/confirm`, { checked: true })).status, 200);
  await relayFeed.refresh();
  assert.deepEqual(await state(), ["200", "200", "200", "200"]);
  // 重新设；由不是负责人的人提出的撤销：有成员链时不算数
  assert.equal((await x.as(await x.web(T.m.r!.email), "PUT", "/v1/firm/isolations", { items: [{ matter_id: a.mid, allowed: [l.uid] }] })).status, 200);
  const fake = await p.dev.call("POST", "/v1/matter-confirmations", { action: "release_isolation", matter_id: a.mid, owners: [p.uid], reason: "other" });
  assert.equal((await T.m.r!.dev.call("POST", `/v1/matter-confirmations/${fake.json.confirmation.id}/confirm`, { checked: true })).status, 200);
  await relayFeed.refresh();
  assert.deepEqual(await state(), shut, "自称负责人：云端按成员链核对");
});

/**
 * 第 74 批（V48）安全审查第二轮（09b，SR2-P2-1 / SR2-P2-2 / SR2-P3-1）的回归：中继删除收紧（FX3）。
 * PoC 原件在 research/2026-11-28-V48-团队协作闭环与离所交接/evidence/security-poc/r2/poc-relay2.test.ts（R2-3、R2-6）；这里每条攻击路径都须失败、正常路径都须成功。
 *
 * R2-6（SR2-P2-1）接手后“移交给同伙 → 移交回来 → 删除”、或同伙直接删：一律 409 delete_cooldown（按最近一次接手的时刻，移交不清）；重启读回照旧；
 *      运营按事项重置也不清；7 天后正常删除；没有经过接手的移交链照常立即可删。
 * R2-3（SR2-P2-2）本所任何一台设备给中软上没登记的事项立的墓碑（unreg）：7 天清扫后运营仍能撤销（原来 410、永久封死）；撤销后按“没有这个事项”可重新登记；
 *      重启读回照旧；撤销后 7 天内不能再删；登记过的事项清除后照旧不能撤销（不放宽）。
 * P3-1（SR2-P3-1）删除声明绑定删除者与时刻：别的设备签的、别的事项的、别的租户的、时刻在中继时钟 10 分钟之后的、早于最近一次撤销删除的声明，一律 400 statement_mismatch；
 *      时钟偏差 10 分钟以内照常。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import { devOpsRoster, fileOpsGuard } from "@zr-legal/ops-auth/testing";
import { createRelayApi, RELAY_DELETE_GRACE_MS, RELAY_DELETE_LOCK_MS, RELAY_STATEMENT_SKEW_MS, statementBound, type RelayAccessRecord } from "../src/index.ts";

const { privateKey, publicKey } = devSeatKeyPair();
const keys = new Map([["k1", publicKey]]);
const T0 = Date.parse("2026-11-28T02:00:00.000Z");
const DAY = 24 * 3600_000;
let clock = T0;
const revokedSeats = new Set<string>();
const departed = new Set<string>();
const feed = {
  revokedDevice: () => false,
  revokedSeat: (s: string) => revokedSeats.has(s),
  shareRelayAllowed: () => true,
  departedMember: (t: string, u: string) => departed.has(`${t}/${u}`),
  fresh: () => true,
  refresh: async () => {},
};
const OPS = devOpsRoster([{ id: "op_0001", perms: ["relay.reset", "tenant.purge"] }], { issuedAt: T0 });
const servers: ReturnType<typeof createRelayApi>[] = [];
after(async () => {
  for (const s of [...servers]) await stop(s);
});
function reset() {
  clock = T0;
  revokedSeats.clear();
  departed.clear();
}
async function start(dir = mkdtempSync(join(tmpdir(), "kwl-b74sr2-")), log?: RelayAccessRecord[]) {
  const s = createRelayApi({
    dir,
    keys,
    feed,
    now: () => clock,
    waitMs: 300,
    opsGuard: fileOpsGuard({ dir: `${dir}-ops`, audience: "relay", roster: OPS.roster, rosterKeys: OPS.rosterKeys, now: () => clock }),
    ...(log ? { accessLog: (r: RelayAccessRecord) => log.push(r) } : {}),
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return { s, dir, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
}
async function stop(s: ReturnType<typeof createRelayApi>) {
  s.closeAllConnections();
  await new Promise<void>((r) => s.close(() => r()));
  servers.splice(servers.indexOf(s), 1);
}
const cred = (dev: string, uid: string, tid = "t1") => issueSeatToken({ tid, uid, sid: `s-${dev}`, dev, kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, clock);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const newMid = () => `mat_${randomUUID()}`;
async function call(base: string, method: string, path: string, token: string, body?: unknown) {
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const t = await r.text();
  let j: any = null;
  try {
    j = JSON.parse(t);
  } catch {
    j = null;
  }
  return { status: r.status, json: j };
}
async function seg(base: string, mid: string, dev: string, uid: string, readers: string[]) {
  const b = randomBytes(900);
  const put = await fetch(`${base}/v1/relay/matters/${mid}/chunks/${sha(b)}`, { method: "PUT", headers: { authorization: `Bearer ${cred(dev, uid)}`, "content-type": "application/octet-stream" }, body: b });
  if (put.status !== 200) return put.status;
  return (await call(base, "POST", `/v1/relay/matters/${mid}/segments`, cred(dev, uid), { segment_id: `seg_${dev}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`, sha256: sha(b), size: b.length, chunks: [sha(b)], blob_chunks: [], epoch: 1, readers })).status;
}
/** 删除声明（形状同内核 deleteStatementOf；中继不验签）。 */
const stmt = (mid: string, dev: string, o: { tid?: string; at?: number; kind?: string } = {}) =>
  JSON.stringify({ p: { v: "kwl-member-event/1", tenant: o.tid ?? "t1", matter_id: mid, kind: o.kind ?? "deleted", prev: [], lamport: 1, author_device: dev, at: new Date(o.at ?? clock).toISOString(), body: {} }, sig: "签名", cert: {} });
const del = (base: string, mid: string, dev: string, uid: string, statement = stmt(mid, dev)) => call(base, "DELETE", `/v1/relay/matters/${mid}`, cred(dev, uid), { statement });
const claim = (base: string, mid: string, dev: string, uid: string) => call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, cred(dev, uid), {});
const handoff = (base: string, mid: string, dev: string, uid: string, to: string) => call(base, "POST", `/v1/relay/matters/${mid}/control`, cred(dev, uid), { to });
const ops = (base: string, mid: string) => {
  const path = `/v1/relay/ops/tenants/t1/matters/${mid}`;
  return fetch(`${base}${path}`, { method: "DELETE", headers: OPS.sign("op_0001", "relay", { method: "DELETE", path }, clock) }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }));
};
const R = ["devA", "devE", "devF"];

test("R2-6（SR2-P2-1）：接手后移交给同伙再移交回来、或同伙直接删——一律 409；重启读回、运营重置都不清；7 天后正常删；没经过接手的移交链照常可删", async () => {
  reset();
  const log: RelayAccessRecord[] = [];
  const { s, dir, base } = await start(undefined, log);
  const mid = newMid();
  assert.equal(await seg(base, mid, "devA", "u-owner", R), 200);
  assert.equal(await seg(base, mid, "devE", "u-editor", R), 200);
  assert.equal(await seg(base, mid, "devF", "u-friend", R), 200);
  departed.add("t1/u-owner");
  revokedSeats.add("s-devA");
  assert.equal((await claim(base, mid, "devE", "u-editor")).status, 200);
  const claimedAt = new Date(T0).toISOString();
  assert.equal(s.tenant("t1")!.claimedAt(mid), claimedAt);
  // 攻击：移交给同伙（F）——F 直接删 409；再移交回 E——E 删 409
  clock = T0 + 60_000;
  assert.equal((await handoff(base, mid, "devE", "u-editor", "u-friend")).status, 200);
  assert.deepEqual(s.tenant("t1")!.controlOf(mid)?.via, "handoff");
  const f = await del(base, mid, "devF", "u-friend");
  assert.deepEqual([f.status, f.json], [409, { error: "delete_cooldown", until: new Date(T0 + RELAY_DELETE_LOCK_MS).toISOString(), control: "handoff" }], "同伙直接删：按接手时刻冷却");
  assert.equal((await handoff(base, mid, "devF", "u-friend", "u-editor")).status, 200);
  const e = await del(base, mid, "devE", "u-editor");
  assert.deepEqual([e.status, e.json.error], [409, "delete_cooldown"], "移交回来再删：仍冷却");
  assert.equal(s.tenant("t1")!.claimedAt(mid), claimedAt, "移交不清接手时刻");
  assert.deepEqual(s.tenant("t1")!.deleted, []);
  assert.equal(log.filter((r) => r.action === "matter_delete").length, 0, "被拒的不记删除");
  // 重启读回（按登记日志推出接手时刻）照旧冷却
  await stop(s);
  let cur = await start(dir, log);
  assert.equal(cur.s.tenant("t1")!.claimedAt(mid), claimedAt);
  assert.equal((await del(cur.base, mid, "devE", "u-editor")).json.error, "delete_cooldown", "重启后照旧");
  // 7 天到：可以删（软删除）；审计记接手时刻
  clock = T0 + RELAY_DELETE_LOCK_MS;
  const ok = await del(cur.base, mid, "devE", "u-editor");
  assert.deepEqual([ok.status, ok.json.deleted, ok.json.registered], [200, true, true], JSON.stringify(ok.json));
  assert.deepEqual([log.at(-1)!.action, log.at(-1)!.control, log.at(-1)!.claimed_at], ["matter_delete", "handoff", claimedAt]);
  await stop(cur.s);

  // 运营按事项重置（故障恢复）也不清接手时刻：重置后重新登记的事项在接手 7 天内仍删不了
  reset();
  cur = await start();
  const m2 = newMid();
  assert.equal(await seg(cur.base, m2, "devA", "u-owner", R), 200);
  assert.equal(await seg(cur.base, m2, "devE", "u-editor", R), 200);
  departed.add("t1/u-owner");
  assert.equal((await claim(cur.base, m2, "devE", "u-editor")).status, 200);
  assert.equal((await ops(cur.base, m2)).status, 200);
  assert.equal(await seg(cur.base, m2, "devE", "u-editor", R), 200, "重置后全量重发");
  assert.equal(cur.s.tenant("t1")!.controlOf(m2)?.via, "first");
  assert.equal((await del(cur.base, m2, "devE", "u-editor")).json.error, "delete_cooldown", "重置不清接手冷却");
  assert.equal((await del(cur.base, newMid(), "devE", "u-editor")).status, 200, "别的（没登记的）事项不受影响");

  // 正常路径：没有经过接手的移交链（负责人在职、主动移交）——接手者立即可删
  const m3 = newMid();
  assert.equal(await seg(cur.base, m3, "devA", "u-owner", R), 200);
  assert.equal(await seg(cur.base, m3, "devF", "u-friend", R), 200);
  departed.clear();
  assert.equal((await handoff(cur.base, m3, "devA", "u-owner", "u-friend")).status, 200);
  assert.equal((await handoff(cur.base, m3, "devF", "u-friend", "u-owner")).status, 200);
  assert.equal((await handoff(cur.base, m3, "devA", "u-owner", "u-friend")).status, 200);
  const d3 = await del(cur.base, m3, "devF", "u-friend");
  assert.deepEqual([d3.status, d3.json.deleted], [200, true], "没经过接手：照常立即删除");
});

test("R2-3（SR2-P2-2）：给中软上没登记的事项立的墓碑——7 天清扫后运营仍能撤销、撤销后可重新登记；重启读回照旧；登记过的事项清除后照旧不能撤销", async () => {
  reset();
  const log: RelayAccessRecord[] = [];
  const { s, dir, base } = await start(undefined, log);
  const mid = newMid();
  // 一台不在事项里的本所设备给一个没登记的编号立墓碑
  const z = await del(base, mid, "devZ", "u-stranger");
  assert.deepEqual([z.status, z.json.registered], [200, false]);
  const tombLine = readFileSync(join(dir, "t", "t1", "deleted.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))[0];
  assert.deepEqual(Object.keys(tombLine).sort(), ["at", "by", "k", "mid", "statement", "unreg"]);
  assert.equal(tombLine.unreg, true, "墓碑记下“写时中软上没有登记”");
  assert.deepEqual(s.tenant("t1")!.unregistered, [mid]);
  assert.equal(await seg(base, mid, "devA", "u-owner", R), 410, "负责人第一次登记 410（墓碑生效）");
  // 8 天后清扫：记“已清除”，但仍可撤销
  clock = T0 + 8 * DAY;
  assert.equal(s.purgeDeleted(), 1);
  assert.deepEqual(s.tenant("t1")!.purged, [mid]);
  await stop(s);
  let cur = await start(dir, log);
  assert.deepEqual(cur.s.tenant("t1")!.unregistered, [mid], "重启读回：仍是未登记墓碑");
  assert.equal(await seg(cur.base, mid, "devA", "u-owner", R), 410);
  const r = await ops(cur.base, mid);
  assert.deepEqual([r.status, r.json], [200, { ok: true, restored: true, removed_bytes: 0, registered: false }], "运营在 7 天之后仍能撤销");
  assert.deepEqual([log.at(-1)!.action, log.at(-1)!.operator, log.at(-1)!.result], ["matter_restore", "op_0001", "ok_unregistered"]);
  assert.equal(await seg(cur.base, mid, "devA", "u-owner", R), 200, "撤销后按“没有这个事项”重新登记");
  assert.equal(cur.s.tenant("t1")!.controller(mid), "u-owner");
  // 撤销后 7 天内不能再删（未登记的同样核对）
  assert.equal((await del(cur.base, mid, "devA", "u-owner")).json.error, "delete_cooldown");
  await stop(cur.s);
  cur = await start(dir, log);
  assert.deepEqual(cur.s.tenant("t1")!.deleted, [], "重启读回：撤销照旧");
  assert.equal(await seg(cur.base, mid, "devE", "u-editor", R), 200);

  // 未到期也能撤销（与登记过的一样）
  const m2 = newMid();
  assert.equal((await del(cur.base, m2, "devZ", "u-stranger")).json.registered, false);
  assert.equal((await ops(cur.base, m2)).json.registered, false);

  // 不放宽：登记过的事项清除后，运营“重置”照旧 410
  const m3 = newMid();
  assert.equal(await seg(cur.base, m3, "devA", "u-owner", R), 200);
  assert.equal((await del(cur.base, m3, "devA", "u-owner")).json.registered, true);
  assert.equal(cur.s.purgeDeleted(clock + RELAY_DELETE_GRACE_MS), 1);
  assert.equal((await ops(cur.base, m3)).json.error, "matter_deleted", "登记过的事项清除后不能撤销");
  await stop(cur.s);
  cur = await start(dir);
  assert.equal((await ops(cur.base, m3)).json.error, "matter_deleted", "重启后照旧");
});

test("P3-1（SR2-P3-1）：删除声明绑定删除者与时刻——别的设备、别的事项、别的租户、不是删除事件、太晚、早于撤销的一律 400；偏差 10 分钟内照常", async () => {
  reset();
  const { base } = await start();
  const mid = newMid();
  assert.equal(await seg(base, mid, "devA", "u-owner", R), 200);
  const bad = async (statement: string, why: string) => {
    const r = await del(base, mid, "devA", "u-owner", statement);
    assert.deepEqual([r.status, r.json.error], [400, "statement_mismatch"], why);
  };
  await bad(stmt(mid, "devE"), "别的设备签的声明（例如从 410 拿到的负责人声明）不能拿来删");
  await bad(stmt(newMid(), "devA"), "别的事项的声明");
  await bad(stmt(mid, "devA", { tid: "t2" }), "别的租户的声明");
  await bad(stmt(mid, "devA", { kind: "member" }), "不是删除事件");
  await bad(stmt(mid, "devA", { at: clock + RELAY_STATEMENT_SKEW_MS + 1000 }), "时刻在中继时钟 10 分钟之后");
  await bad("不是 JSON", "坏格式");
  await bad(JSON.stringify({ p: [], sig: "x", cert: {} }), "载荷不是对象");
  // 时钟偏差以内照常；之后运营撤销，旧声明不能再用（冷却过后也不行），新声明可以
  const d = await del(base, mid, "devA", "u-owner", stmt(mid, "devA", { at: clock + RELAY_STATEMENT_SKEW_MS - 1000 }));
  assert.deepEqual([d.status, d.json.deleted], [200, true]);
  const old = stmt(mid, "devA", { at: clock - 1000 });
  clock += DAY;
  assert.equal((await ops(base, mid)).json.restored, true);
  clock += RELAY_DELETE_LOCK_MS;
  await bad(old, "早于最近一次撤销删除的声明");
  const again = await del(base, mid, "devA", "u-owner", stmt(mid, "devA"));
  assert.deepEqual([again.status, again.json.deleted], [200, true], "撤销之后新签的声明照常");
  // 纯函数
  const o = { tid: "t1", mid, dev: "devA", now: T0, notBefore: null };
  assert.equal(statementBound(stmt(mid, "devA", { at: T0 }), o), true);
  assert.equal(statementBound(stmt(mid, "devA", { at: T0 }), { ...o, notBefore: T0 + 1 }), false);
  assert.equal(statementBound("null", o), false);
  assert.equal(statementBound(JSON.stringify({ p: { kind: "deleted", tenant: "t1", matter_id: mid, author_device: "devA", at: "x" } }), o), false);
});

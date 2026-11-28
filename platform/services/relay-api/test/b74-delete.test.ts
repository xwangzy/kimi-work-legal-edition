/**
 * 第 74 批（V48，D-320，A7 C-2）：负责人删除事项时删掉中软上的副本——`DELETE /v1/relay/matters/<事项>`。
 * - 只有当前控制成员（第一个登记的成员）的设备能删；非控制成员 403 not_controller（回告控制成员）、非读者 403、没有的事项 404；律所策略不允许同样拒绝；
 * - 先写访问审计，后写墓碑：之后的写入（查缺、传块、登记）一律 410 matter_deleted，读取（历史、取块）同样 410；取新段里不再出现；运营“重置”也 410；
 * - 删块；登记日志里该事项的段登记换成不带元数据的空位，移交 / 重置记录删掉，只留墓碑一行（事项编号、时刻、删除者成员编号）；其他事项的游标与历史不受影响；
 * - 回复丢失：同一成员原样重试回成功（幂等），别人 410；重启读回：墓碑仍在、空位保住序号；写墓碑后、压缩前中断：读回时补做压缩并删掉残留块；
 * - 与运营“按事项重置”分开：重置保留元数据、允许重新登记（全量重发），删除不允许。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import { devOpsRoster, fileOpsGuard } from "@zr-legal/ops-auth/testing";
import { createRelayApi, RELAY_DEFAULT_TENANT_BYTES, type RelayAccessRecord } from "../src/index.ts";

const { privateKey, publicKey } = devSeatKeyPair();
const keys = new Map([["k1", publicKey]]);
const allowed = new Set<string>(["t1"]);
const feed = { revokedDevice: () => false, revokedSeat: () => false, shareRelayAllowed: (t: string) => allowed.has(t) };
const clock = Date.parse("2026-11-28T02:00:00.000Z");
const servers: ReturnType<typeof createRelayApi>[] = [];
const OPS = devOpsRoster([{ id: "op_0001", perms: ["relay.reset", "tenant.purge"] }], { issuedAt: clock });
const opsDel = (base: string, path: string) =>
  fetch(`${base}${path}`, { method: "DELETE", headers: OPS.sign("op_0001", "relay", { method: "DELETE", path }, clock) }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }));

async function start(dir: string, log?: RelayAccessRecord[], extra: { tenantMaxBytes?: number } = {}) {
  const s = createRelayApi({ dir, keys, feed, now: () => clock, waitMs: 500, opsGuard: fileOpsGuard({ dir: `${dir}-ops`, audience: "relay", roster: OPS.roster, rosterKeys: OPS.rosterKeys, now: () => clock }), ...(log ? { accessLog: (r) => log.push(r) } : {}), ...extra });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return { s, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
}
async function stop(s: ReturnType<typeof createRelayApi>) {
  s.closeAllConnections();
  await new Promise<void>((r) => s.close(() => r()));
  servers.splice(servers.indexOf(s), 1);
}
after(async () => {
  for (const s of [...servers]) await stop(s);
});

const cred = (dev: string, tid = "t1") => issueSeatToken({ tid, uid: `u-${dev}`, sid: `s-${dev}`, dev, kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, clock);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const sidOf = (dev: string) => `seg_${dev}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
const newMid = () => `mat_${randomUUID()}`;
async function call(base: string, method: string, path: string, token: string, body?: unknown) {
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: r.status, json };
}
async function putChunk(base: string, mid: string, token: string, buf: Buffer) {
  const r = await fetch(`${base}/v1/relay/matters/${mid}/chunks/${sha(buf)}`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" }, body: buf });
  return { status: r.status, json: (await r.json()) as any };
}
async function writeSeg(base: string, mid: string, dev: string, o: { readers?: string[]; blob?: Buffer } = {}) {
  const seg = randomBytes(3000);
  const body = { segment_id: sidOf(dev), sha256: sha(seg), size: seg.length, chunks: [sha(seg)], blob_chunks: o.blob ? [sha(o.blob)] : [], epoch: 1, readers: o.readers ?? ["devA", "devB"] };
  for (const p of [seg, ...(o.blob ? [o.blob] : [])]) {
    const put = await putChunk(base, mid, cred(dev), p);
    if (put.status !== 200) return { status: put.status, json: put.json, body, seg };
  }
  const r = await call(base, "POST", `/v1/relay/matters/${mid}/segments`, cred(dev), body);
  return { ...r, body, seg };
}
const journal = (dir: string) => readFileSync(join(dir, "t", "t1", "journal.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("C-2：只有当前控制成员能删；删前先写访问审计；墓碑之后读写一律 410，取新段不再出现；块删掉；登记日志只留墓碑一行，序号变空位，其他事项照旧", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74ra-"));
  const log: RelayAccessRecord[] = [];
  const { base } = await start(dir, log);
  const mid = newMid();
  const other = newMid();
  const blob = randomBytes(2000);
  // A 是控制成员（第一个登记）；B 是读者；另一个事项夹在中间，序号交错
  assert.equal((await writeSeg(base, mid, "devA", { blob })).status, 200);
  assert.equal((await writeSeg(base, other, "devB", { readers: ["devB", "devC"] })).status, 200);
  assert.equal((await writeSeg(base, mid, "devB")).status, 200);
  assert.equal((await writeSeg(base, other, "devC", { readers: ["devB", "devC"] })).status, 200);
  assert.equal((await writeSeg(base, mid, "devA")).status, 200);
  const ctl = await call(base, "POST", `/v1/relay/matters/${mid}/control`, cred("devA"), { to: "u-devB" });
  assert.equal(ctl.status, 200, JSON.stringify(ctl.json));
  // 控制权交给 B 之后：A 不能删（回告控制成员），C 不是读者
  const notCtl = await call(base, "DELETE", `/v1/relay/matters/${mid}`, cred("devA"));
  assert.deepEqual([notCtl.status, notCtl.json], [403, { error: "not_controller", controller: "u-devB" }]);
  assert.equal((await call(base, "DELETE", `/v1/relay/matters/${mid}`, cred("devC"))).json.error, "not_reader");
  assert.equal((await call(base, "DELETE", `/v1/relay/matters/${newMid()}`, cred("devA"))).json.error, "matter_unknown");
  assert.equal((await call(base, "DELETE", `/v1/relay/matters/mat_bad`, cred("devA"))).json.error, "matter_invalid");
  allowed.delete("t1");
  assert.equal((await call(base, "DELETE", `/v1/relay/matters/${mid}`, cred("devB"))).json.error, "relay_not_allowed", "律所策略不允许同样拒绝（不放宽）");
  allowed.add("t1");
  assert.equal(log.length, 0, "被拒的不记删除");
  const beforeBytes = readdirSync(join(dir, "t", "t1", "m", mid)).length;
  assert.equal(beforeBytes, 4, "三段 + 一份材料块");

  // B（当前控制成员）删除
  const del = await call(base, "DELETE", `/v1/relay/matters/${mid}`, cred("devB"));
  assert.equal(del.status, 200, JSON.stringify(del.json));
  assert.deepEqual([del.json.deleted, del.json.existed], [true, false]);
  assert.ok(del.json.removed_bytes > 0);
  assert.deepEqual(log.map((r) => [r.action, r.member, r.device, r.tid, r.mid, r.result]), [["matter_delete", "u-devB", "devB", "t1", mid, "ok"]], "访问审计：删除人与删除量");
  assert.equal(existsSync(join(dir, "t", "t1", "m", mid)), false, "块已删");

  // 登记日志：该事项只留墓碑一行；段登记变成不带元数据的空位；移交记录删掉；另一个事项原样
  const j = journal(dir);
  const raw = readFileSync(join(dir, "t", "t1", "journal.jsonl"), "utf8");
  assert.equal(raw.split(mid).length - 1, 1, "事项编号只出现在墓碑里");
  assert.deepEqual(j.filter((x) => x.mid === mid), [{ k: "deleted", mid, at: new Date(clock).toISOString(), by: "u-devB" }]);
  assert.deepEqual(j.filter((x) => x.k === "gap"), [{ k: "gap", from: 1, to: 1 }, { k: "gap", from: 3, to: 3 }, { k: "gap", from: 5, to: 5 }]);
  for (const g of j.filter((x) => x.k === "gap")) assert.deepEqual(Object.keys(g).sort(), ["from", "k", "to"], "空位不带设备、成员、大小、时刻");
  assert.deepEqual(j.filter((x) => x.mid === other).map((x) => x.seq), [2, 4], "另一个事项的登记原样");
  assert.equal(j.some((x) => x.k === "control"), false);

  // 之后：写入、读取一律 410；取新段里不再出现；另一个事项照常
  const seg = randomBytes(100);
  assert.deepEqual([(await putChunk(base, mid, cred("devA"), seg)).status, (await putChunk(base, mid, cred("devA"), seg)).json.error], [410, "matter_deleted"]);
  assert.equal((await call(base, "POST", `/v1/relay/matters/${mid}/have`, cred("devA"), { cids: [sha(seg)] })).json.error, "matter_deleted");
  assert.equal((await call(base, "POST", `/v1/relay/matters/${mid}/segments`, cred("devC"), { segment_id: sidOf("devC"), sha256: sha(seg), size: 100, chunks: [sha(seg)], blob_chunks: [], epoch: 1, readers: ["devC"] })).json.error, "matter_deleted", "旧客户端不能把事项重新建起来、也不能借此成为控制成员");
  assert.equal((await call(base, "GET", `/v1/relay/matters/${mid}/segments/0`, cred("devA"))).status, 410);
  assert.equal((await call(base, "GET", `/v1/relay/matters/${mid}/chunks/${sha(blob)}`, cred("devA"))).json.error, "matter_deleted");
  const feedB = await call(base, "GET", `/v1/relay/changes/0`, cred("devB"));
  assert.deepEqual(feedB.json.items.map((x: any) => x.matter_id), [other, other]);
  assert.equal(feedB.json.next, 5, "游标照旧走到序号 5（空位占着序号）");
  const feedA = await call(base, "GET", `/v1/relay/changes/0`, cred("devA"));
  assert.deepEqual([feedA.json.items.length, feedA.json.next], [0, 5]);
  assert.equal((await writeSeg(base, other, "devB", { readers: ["devB", "devC"] })).json.seq, 6, "新登记接着排序号");
  // 运营按事项重置：已删除的没有可重置的
  assert.equal((await opsDel(base, `/v1/relay/ops/tenants/t1/matters/${mid}`)).json.error, "matter_deleted");

  // 回复丢失：B 原样重试回成功（幂等，另记一条 already_deleted）；A 与别人 410
  const again = await call(base, "DELETE", `/v1/relay/matters/${mid}`, cred("devB"));
  assert.deepEqual([again.status, again.json.existed], [200, true]);
  assert.equal(log.at(-1)?.result, "already_deleted");
  assert.equal((await call(base, "DELETE", `/v1/relay/matters/${mid}`, cred("devA"))).status, 410);
});

test("重启读回：墓碑与空位保住；写墓碑后、压缩前中断——读回时补做压缩并删掉残留块；坏的墓碑行让该租户不可用", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74ra-"));
  let srv = await start(dir);
  const mid = newMid();
  const keep = newMid();
  assert.equal((await writeSeg(srv.base, mid, "devA")).status, 200);
  assert.equal((await writeSeg(srv.base, keep, "devA")).status, 200);
  assert.equal((await call(srv.base, "DELETE", `/v1/relay/matters/${mid}`, cred("devA"))).status, 200);
  await stop(srv.s);
  srv = await start(dir);
  assert.equal((await call(srv.base, "GET", `/v1/relay/matters/${mid}/segments/0`, cred("devA"))).json.error, "matter_deleted", "墓碑重启后仍在（永久）");
  const f = await call(srv.base, "GET", `/v1/relay/changes/0`, cred("devB"));
  assert.deepEqual([f.json.items.map((x: any) => x.matter_id), f.json.next], [[keep], 2]);
  assert.deepEqual(srv.s.tenant("t1")?.deleted, [mid]);
  await stop(srv.s);

  // 模拟写墓碑之后、删块与压缩之前断电：日志里墓碑前还留着该事项的段登记，块还在
  const mid2 = newMid();
  srv = await start(dir);
  assert.equal((await writeSeg(srv.base, mid2, "devA")).status, 200);
  await stop(srv.s);
  appendFileSync(join(dir, "t", "t1", "journal.jsonl"), `${JSON.stringify({ k: "deleted", mid: mid2, at: new Date(clock).toISOString(), by: "u-devA" })}\n`);
  assert.equal(existsSync(join(dir, "t", "t1", "m", mid2)), true);
  srv = await start(dir);
  assert.equal(existsSync(join(dir, "t", "t1", "m", mid2)), false, "读回时删掉残留块");
  const raw = readFileSync(join(dir, "t", "t1", "journal.jsonl"), "utf8");
  assert.equal(raw.split(mid2).length - 1, 1, "读回时补做压缩：只留墓碑");
  assert.equal((await call(srv.base, "POST", `/v1/relay/matters/${mid2}/have`, cred("devA"), { cids: ["a".repeat(64)] })).json.error, "matter_deleted");
  assert.equal((await call(srv.base, "GET", `/v1/relay/changes/0`, cred("devA"))).json.next, 3);
  await stop(srv.s);

  // 墓碑之后又出现该事项的段（不可能由服务产生）、或墓碑多了字段：该租户不可用
  appendFileSync(join(dir, "t", "t1", "journal.jsonl"), `${JSON.stringify({ k: "deleted", mid: newMid(), at: new Date(clock).toISOString(), by: "u-devA", title: "不该有" })}\n`);
  srv = await start(dir);
  assert.equal((await call(srv.base, "GET", `/v1/relay/changes/0`, cred("devA"))).json.error, "tenant_unavailable");
});

test("与运营“按事项重置”分开：重置后读者可以重新登记（全量重发）、元数据行仍在；删除后不能", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74ra-"));
  const { base } = await start(dir);
  const mid = newMid();
  assert.equal((await writeSeg(base, mid, "devA")).status, 200);
  assert.equal((await opsDel(base, `/v1/relay/ops/tenants/t1/matters/${mid}`)).status, 200);
  assert.ok(journal(dir).some((x) => x.mid === mid && x.k === undefined), "重置保留原段的元数据行");
  // 重置后读者重新登记（全量重发）：事项在中继上重新建起来
  assert.equal((await writeSeg(base, mid, "devA")).status, 200, "重置不是删除：可以重新登记");
  assert.equal((await call(base, "DELETE", `/v1/relay/matters/${mid}`, cred("devA"))).status, 200);
  const j = journal(dir);
  assert.deepEqual(j.filter((x) => x.mid === mid).map((x) => x.k), ["deleted"], "重置记录也压缩掉");
  assert.deepEqual(j.filter((x) => x.k === "gap"), [{ k: "gap", from: 1, to: 2 }], "相邻空位合并");
});

test("C-5：每租户上限可配（写满回 507，客户端按可恢复退避）；指标只有租户编号与字节数、不带事项编号；删除后字节数随之减少", async () => {
  assert.throws(() => createRelayApi({ dir: mkdtempSync(join(tmpdir(), "kwl-b74ra-")), keys, feed, tenantMaxBytes: 0 }), /tenantMaxBytes/);
  assert.throws(() => createRelayApi({ dir: mkdtempSync(join(tmpdir(), "kwl-b74ra-")), keys, feed, tenantMaxBytes: 1.5 }), /tenantMaxBytes/);
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74ra-"));
  const { s, base } = await start(dir, undefined, { tenantMaxBytes: 10_000 });
  assert.deepEqual(s.metrics(), { tenant_max_bytes: 10_000, tenants: [] });
  const mid = newMid();
  assert.equal((await writeSeg(base, mid, "devA")).status, 200);
  const m1 = s.metrics();
  assert.deepEqual(m1.tenants, [{ tid: "t1", bytes: 3000 }]);
  assert.doesNotMatch(JSON.stringify(m1), /mat_/, "不带事项编号");
  // 超过上限：507
  const big = await putChunk(base, newMid(), cred("devA"), randomBytes(8000));
  assert.deepEqual([big.status, big.json.error], [507, "tenant_storage_full"]);
  // 删除后字节数减少
  assert.equal((await call(base, "DELETE", `/v1/relay/matters/${mid}`, cred("devA"))).status, 200);
  assert.deepEqual(s.metrics().tenants, [{ tid: "t1", bytes: 0 }]);
  // 缺省仍是 50 GiB
  const d2 = await start(mkdtempSync(join(tmpdir(), "kwl-b74ra-")));
  assert.equal(d2.s.metrics().tenant_max_bytes, RELAY_DEFAULT_TENANT_BYTES);
  assert.equal(RELAY_DEFAULT_TENANT_BYTES, 50 * 1024 ** 3);
});

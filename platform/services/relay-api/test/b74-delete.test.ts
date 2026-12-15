/**
 * 第 74 批（V48，D-320，A7 C-2；D-330 收紧）：负责人删除事项时删掉中软上的副本——`DELETE /v1/relay/matters/<事项>`，请求体 `{statement}`（负责人设备签名的删除声明，中继不解析）。
 * - 只有当前控制成员（第一个登记的成员）的设备能删；非控制成员 403 not_controller（回告控制成员）、非读者 403；律所策略不允许同样拒绝；不带声明 400；
 * - 先写访问审计（含控制来源），后写墓碑（另存 deleted.jsonl）：之后的写入（查缺、传块、登记）一律 410 matter_deleted，读取（历史、取块）同样 410 并带上声明；取新段里不再出现；
 * - 7 天软删除：块与登记行保留，到期清扫才删块，并把登记日志里该事项的段登记换成不带元数据的占位登记（固定占位编号 + 一条占位重置记录），
 *   移交 / 重置记录删掉；其他事项的游标与历史不受影响；到期后运营“重置”410；
 * - 回复丢失：同一成员原样重试回成功（幂等），别人 410；重启读回：墓碑仍在、占位保住序号；清除时删块后、压缩前中断：读回补做；
 * - 与运营“按事项重置”分开：重置保留元数据、允许重新登记（全量重发）；删除不允许（7 天内运营的“重置”是撤销删除，见 b74-sr-hardening）。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
const tombs = (dir: string) => readFileSync(join(dir, "t", "t1", "deleted.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const tokDev = (tok: string) => JSON.parse(Buffer.from(tok.split(".")[1]!, "base64url").toString()).dev as string;
/** 删除声明（中继不验签；FX3 SR2-P3-1 起核对它是这台设备签的、这个事项的、时刻合理）。 */
const STMT = (mid: string, dev: string) => JSON.stringify({ p: { v: "kwl-member-event/1", tenant: "t1", matter_id: mid, kind: "deleted", prev: [], lamport: 1, author_device: dev, at: new Date(clock).toISOString(), body: {} }, sig: "签名", cert: {} });
const del = (base: string, mid: string, token: string, body?: unknown) => call(base, "DELETE", `/v1/relay/matters/${mid}`, token, body ?? { statement: STMT(mid, tokDev(token)) });
const DAY = 24 * 3600_000;
const GAP = "mat_00000000-0000-0000-0000-000000000000";

test("C-2：只有当前控制成员能删；删前先写访问审计；墓碑之后读写一律 410（带声明），取新段不再出现；7 天后清除：块删掉、登记日志里换成占位登记，其他事项照旧", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74ra-"));
  const log: RelayAccessRecord[] = [];
  const { s, base } = await start(dir, log);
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
  assert.deepEqual(s.tenant("t1")!.controlOf(mid), { via: "handoff", at: new Date(clock).toISOString() });
  // 控制权交给 B 之后：A 不能删（回告控制成员），C 不是读者；不带声明、声明过长、多带字段一律 400
  const notCtl = await del(base, mid, cred("devA"));
  assert.deepEqual([notCtl.status, notCtl.json], [403, { error: "not_controller", controller: "u-devB" }]);
  assert.equal((await del(base, mid, cred("devC"))).json.error, "not_reader");
  assert.equal((await call(base, "DELETE", `/v1/relay/matters/mat_bad`, cred("devA"), { statement: STMT(mid, "devA") })).json.error, "matter_invalid");
  assert.equal((await call(base, "DELETE", `/v1/relay/matters/${GAP}`, cred("devA"), { statement: STMT(GAP, "devA") })).json.error, "matter_invalid", "占位编号不是事项");
  for (const body of [{}, { statement: "" }, { statement: "x".repeat(4097) }, { statement: STMT(mid, "devB"), title: "不该有" }, { statement: 1 }]) assert.equal((await del(base, mid, cred("devB"), body)).json.error, "statement_invalid", JSON.stringify(body).slice(0, 40));
  assert.equal((await call(base, "DELETE", `/v1/relay/matters/${mid}`, cred("devB"))).json.error, "body_invalid", "没有请求体");
  allowed.delete("t1");
  assert.equal((await del(base, mid, cred("devB"))).json.error, "relay_not_allowed", "律所策略不允许同样拒绝（不放宽）");
  allowed.add("t1");
  assert.equal(log.length, 0, "被拒的不记删除");
  assert.equal(readdirSync(join(dir, "t", "t1", "m", mid)).length, 4, "三段 + 一份材料块");

  // B（当前控制成员）删除
  const d = await del(base, mid, cred("devB"));
  assert.equal(d.status, 200, JSON.stringify(d.json));
  assert.deepEqual([d.json.deleted, d.json.existed, d.json.registered, d.json.purge_after], [true, false, true, new Date(clock + 7 * DAY).toISOString()]);
  // FX10（M8 / P3-7）：软删除这一刻什么都没删——removed_bytes 为 0，事项字节记 pending_bytes（到期清除时 matter_purge 记实际删掉的）
  assert.deepEqual([d.json.removed_bytes, d.json.pending_bytes > 0], [0, true]);
  assert.deepEqual(log.map((r) => [r.action, r.member, r.device, r.control, r.tid, r.mid, r.result, r.removed_bytes, r.pending_bytes]), [["matter_delete", "u-devB", "devB", "handoff", "t1", mid, "ok", 0, d.json.pending_bytes]], "访问审计：删除人、待清除字节与控制来源");
  // 墓碑另存（1.8.0 不读）；7 天内块与登记行都还在
  assert.deepEqual(tombs(dir), [{ k: "deleted", mid, at: new Date(clock).toISOString(), by: "u-devB", statement: STMT(mid, "devB") }]);
  assert.equal(readdirSync(join(dir, "t", "t1", "m", mid)).length, 4, "软删除：块保留 7 天");
  assert.equal(journal(dir).filter((x) => x.mid === mid && x.k === undefined).length, 3, "软删除：登记行保留 7 天");

  // 之后：写入、读取一律 410（带声明）；取新段里不再出现；另一个事项照常
  const seg = randomBytes(100);
  const put = await putChunk(base, mid, cred("devA"), seg);
  assert.deepEqual([put.status, put.json], [410, { error: "matter_deleted", statement: STMT(mid, "devB") }]);
  assert.equal((await call(base, "POST", `/v1/relay/matters/${mid}/have`, cred("devA"), { cids: [sha(seg)] })).json.error, "matter_deleted");
  assert.equal((await call(base, "POST", `/v1/relay/matters/${mid}/segments`, cred("devC"), { segment_id: sidOf("devC"), sha256: sha(seg), size: 100, chunks: [sha(seg)], blob_chunks: [], epoch: 1, readers: ["devC"] })).json.error, "matter_deleted", "旧客户端不能把事项重新建起来、也不能借此成为控制成员");
  assert.deepEqual(await call(base, "GET", `/v1/relay/matters/${mid}/segments/0`, cred("devA")), { status: 410, json: { error: "matter_deleted", statement: STMT(mid, "devB") } });
  assert.equal((await call(base, "GET", `/v1/relay/matters/${mid}/chunks/${sha(blob)}`, cred("devA"))).json.error, "matter_deleted");
  assert.equal((await call(base, "POST", `/v1/relay/matters/${mid}/control`, cred("devB"), { to: "u-devA" })).json.error, "matter_deleted", "软删除期内不能移交");
  const feedB = await call(base, "GET", `/v1/relay/changes/0`, cred("devB"));
  assert.deepEqual(feedB.json.items.map((x: any) => x.matter_id), [other, other]);
  assert.equal(feedB.json.next, 5);
  const feedA = await call(base, "GET", `/v1/relay/changes/0`, cred("devA"));
  assert.deepEqual([feedA.json.items.length, feedA.json.next], [0, 5]);
  assert.equal((await writeSeg(base, other, "devB", { readers: ["devB", "devC"] })).json.seq, 6, "新登记接着排序号");

  // 回复丢失：B 原样重试回成功（幂等，另记一条 already_deleted）；A 与别人 410
  const again = await del(base, mid, cred("devB"));
  assert.deepEqual([again.status, again.json.existed], [200, true]);
  assert.equal(log.at(-1)?.result, "already_deleted");
  assert.deepEqual(await del(base, mid, cred("devA")), { status: 410, json: { error: "matter_deleted", statement: STMT(mid, "devB") } });

  // 还没到 7 天：清扫不动；到期：先记审计，删块，登记日志里该事项的段登记换成占位登记、移交记录删掉，末尾一条占位重置记录
  assert.equal(s.purgeDeleted(clock + 7 * DAY - 1), 0);
  assert.equal(s.purgeDeleted(clock + 7 * DAY), 1);
  assert.deepEqual(log.at(-1) && [log.at(-1)!.action, log.at(-1)!.mid, log.at(-1)!.result, log.at(-1)!.removed_bytes], ["matter_purge", mid, "ok", d.json.pending_bytes], "清除时记实际删掉的字节（= 删除时待清除的字节）");
  assert.equal(existsSync(join(dir, "t", "t1", "m", mid)), false, "块已删");
  const raw = readFileSync(join(dir, "t", "t1", "journal.jsonl"), "utf8");
  assert.equal(raw.includes(mid), false, "登记日志里不再有这个事项的编号");
  const j = journal(dir);
  assert.deepEqual(j.filter((x) => x.mid === GAP && x.k === undefined).map((x) => x.seq), [1, 3, 5], "占位登记保住序号");
  for (const g of j.filter((x) => x.mid === GAP && x.k === undefined)) assert.deepEqual([g.dev, g.uid, g.size, g.at], ["gap", "gap", 1, "1970-01-01T00:00:00.000Z"], "占位不带设备、成员、大小、时刻");
  assert.deepEqual(j.at(-1), { k: "reset", mid: GAP, at: "1970-01-01T00:00:00.000Z", operator: "gap" });
  assert.deepEqual(j.filter((x) => x.mid === other).map((x) => x.seq), [2, 4, 6], "另一个事项的登记原样");
  assert.equal(j.some((x) => x.k === "control"), false);
  assert.deepEqual(tombs(dir).map((x) => x.k), ["deleted", "purged"]);
  assert.deepEqual(s.tenant("t1")!.purged, [mid]);
  // 清除后：照旧 410；运营“重置”也 410（没有可恢复的）
  assert.equal((await call(base, "GET", `/v1/relay/matters/${mid}/segments/0`, cred("devA"))).json.error, "matter_deleted");
  assert.equal((await opsDel(base, `/v1/relay/ops/tenants/t1/matters/${mid}`)).json.error, "matter_deleted");
  assert.equal((await call(base, "GET", `/v1/relay/changes/0`, cred("devB"))).json.next, 6);
});

test("重启读回：墓碑与占位保住；清除时删块后、压缩前中断——读回补做；坏的墓碑行让该租户不可用", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74ra-"));
  let srv = await start(dir);
  const mid = newMid();
  const keep = newMid();
  assert.equal((await writeSeg(srv.base, mid, "devA")).status, 200);
  assert.equal((await writeSeg(srv.base, keep, "devA")).status, 200);
  assert.equal((await del(srv.base, mid, cred("devA"))).status, 200);
  await stop(srv.s);
  srv = await start(dir);
  assert.deepEqual(await call(srv.base, "GET", `/v1/relay/matters/${mid}/segments/0`, cred("devA")), { status: 410, json: { error: "matter_deleted", statement: STMT(mid, "devA") } }, "墓碑重启后仍在（带声明）");
  let f = await call(srv.base, "GET", `/v1/relay/changes/0`, cred("devB"));
  assert.deepEqual([f.json.items.map((x: any) => x.matter_id), f.json.next], [[keep], 2]);
  assert.deepEqual(srv.s.tenant("t1")?.deleted, [mid]);
  assert.equal(srv.s.purgeDeleted(clock + 7 * DAY), 1);
  await stop(srv.s);
  srv = await start(dir);
  f = await call(srv.base, "GET", `/v1/relay/changes/0`, cred("devB"));
  assert.deepEqual([f.json.items.map((x: any) => x.matter_id), f.json.next], [[keep], 2], "占位保住序号");
  assert.deepEqual(srv.s.tenant("t1")?.purged, [mid]);
  await stop(srv.s);

  // 模拟清除时删块之后、压缩登记日志与记“已清除”之前断电：墓碑在、块没了、登记行还在——读回不报“块缺失”，启动清扫补做
  const mid2 = newMid();
  srv = await start(dir);
  assert.equal((await writeSeg(srv.base, mid2, "devA")).status, 200);
  assert.equal((await del(srv.base, mid2, cred("devA"))).status, 200);
  await stop(srv.s);
  rmSync(join(dir, "t", "t1", "m", mid2), { recursive: true, force: true });
  const late = createRelayApi({ dir, keys, feed, now: () => clock + 8 * DAY, waitMs: 500 });
  servers.push(late);
  await new Promise<void>((r) => late.listen(0, "127.0.0.1", () => r()));
  assert.deepEqual(late.tenant("t1")?.purged.sort(), [mid, mid2].sort(), "启动清扫补做清除");
  assert.equal(readFileSync(join(dir, "t", "t1", "journal.jsonl"), "utf8").includes(mid2), false, "读回时补做压缩");
  await stop(late);

  // 墓碑文件里有不合格的行（不可能由服务产生）：该租户不可用
  appendFileSync(join(dir, "t", "t1", "deleted.jsonl"), `${JSON.stringify({ k: "deleted", mid: newMid(), at: new Date(clock).toISOString(), by: "u-devA", statement: "x", title: "不该有" })}\n`);
  srv = await start(dir);
  assert.equal((await call(srv.base, "GET", `/v1/relay/changes/0`, cred("devA"))).json.error, "tenant_unavailable");
});

test("与运营“按事项重置”分开：重置后读者可以重新登记（全量重发）、元数据行仍在；删除后不能；重置过的事项删除后清除时重置记录也压缩掉", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74ra-"));
  const { s, base } = await start(dir);
  const mid = newMid();
  assert.equal((await writeSeg(base, mid, "devA")).status, 200);
  assert.equal((await opsDel(base, `/v1/relay/ops/tenants/t1/matters/${mid}`)).status, 200);
  assert.ok(journal(dir).some((x) => x.mid === mid && x.k === undefined), "重置保留原段的元数据行");
  // 重置后读者重新登记（全量重发）：事项在中继上重新建起来
  assert.equal((await writeSeg(base, mid, "devA")).status, 200, "重置不是删除：可以重新登记");
  assert.equal((await del(base, mid, cred("devA"))).status, 200);
  assert.equal((await writeSeg(base, mid, "devA")).status, 410, "删除后不能重新登记");
  assert.equal(s.purgeDeleted(clock + 7 * DAY), 1);
  const j = journal(dir);
  assert.equal(j.some((x) => x.mid === mid), false, "重置记录也压缩掉");
  assert.deepEqual(j.map((x) => [x.k ?? "seg", x.mid === GAP ? "gap" : x.mid, x.seq ?? null]), [["seg", "gap", 1], ["seg", "gap", 2], ["reset", "gap", null]]);
});

test("C-5：每租户上限可配（写满回 507，客户端按可恢复退避）；指标只有租户编号与字节数、不带事项编号；删除后字节数随之减少", async () => {
  assert.throws(() => createRelayApi({ dir: mkdtempSync(join(tmpdir(), "kwl-b74ra-")), keys, feed, tenantMaxBytes: 0 }), /tenantMaxBytes/);
  assert.throws(() => createRelayApi({ dir: mkdtempSync(join(tmpdir(), "kwl-b74ra-")), keys, feed, tenantMaxBytes: 1.5 }), /tenantMaxBytes/);
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74ra-"));
  const { s, base } = await start(dir, undefined, { tenantMaxBytes: 10_000 });
  assert.deepEqual(s.metrics(), { tenant_max_bytes: 10_000, tenants: [], legacy_writes: 0, chain_denied: {}, chains: 0 });
  const mid = newMid();
  assert.equal((await writeSeg(base, mid, "devA")).status, 200);
  const m1 = s.metrics();
  assert.deepEqual(m1.tenants, [{ tid: "t1", bytes: 3000 }]);
  assert.doesNotMatch(JSON.stringify(m1), /mat_/, "不带事项编号");
  // 超过上限：507
  const big = await putChunk(base, newMid(), cred("devA"), randomBytes(8000));
  assert.deepEqual([big.status, big.json.error], [507, "tenant_storage_full"]);
  // 删除后 7 天内字节数不变（软删除，块还在）；清除后减少
  assert.equal((await del(base, mid, cred("devA"))).status, 200);
  assert.deepEqual(s.metrics().tenants, [{ tid: "t1", bytes: 3000 }]);
  assert.equal(s.purgeDeleted(clock + 7 * DAY), 1);
  assert.deepEqual(s.metrics().tenants, [{ tid: "t1", bytes: 0 }]);
  // 缺省仍是 50 GiB
  const d2 = await start(mkdtempSync(join(tmpdir(), "kwl-b74ra-")));
  assert.equal(d2.s.metrics().tenant_max_bytes, RELAY_DEFAULT_TENANT_BYTES);
  assert.equal(RELAY_DEFAULT_TENANT_BYTES, 50 * 1024 ** 3);
});

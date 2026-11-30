/**
 * 第 74 批 FX10（V48 产品评分 M8；验收 A7 / P3-7）：在真实中继服务进程上跑通“7 天软删除到期 → 删块 → 登记日志压缩为不带元数据的占位”。
 *
 * - 中继跑在独立子进程里（fixtures/relay-clock-proc.ts：与生产入口同一个 createRelayApi 构造、真实 HTTP、真实数据目录、缺省的 access.jsonl 访问审计、定时清扫），
 *   只多注入时钟（now）与清扫间隔（sweepIntervalMs，只给用例）；用例拨钟，**不直接调 purgeDeleted**——到期删除走服务自己的定时清扫与启动清扫两条原路径；
 * - 核对：软删除期内块与登记行都在、访问审计 matter_delete 的 removed_bytes = 0、pending_bytes = 事项字节（P3-7 理顺）；差 1 分钟不到期不动；
 *   到期后数据目录下**任何地方**都没有该事项的块文件（按块摘要逐个找）、登记日志里没有该事项的编号、段编号、摘要、设备与成员（只剩占位登记），
 *   matter_purge 的 removed_bytes = 实际删掉的字节 = 删除时的 pending_bytes，指标里租户字节同量减少；另一个事项的段与块原样可取；
 *   kill -9 后重启（时钟再往后）照旧；删除后进程停着跨过 7 天、再启动——启动清扫同样删块与压缩。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";

const PROC = fileURLToPath(new URL("./fixtures/relay-clock-proc.ts", import.meta.url));
const { privateKey, publicKey } = devSeatKeyPair();
const PUB = publicKey.export({ type: "spki", format: "pem" }).toString();
const BASE = Date.parse("2026-12-01T02:00:00.000Z");
const DAY = 24 * 3600_000;
const GAP = "mat_00000000-0000-0000-0000-000000000000";
const children = new Set<ChildProcess>();
after(() => {
  for (const c of children) c.kill("SIGKILL");
});

type Relay = { child: ChildProcess; base: string; offset: number };
/** 等子进程发来某种消息 */
const next = (c: ChildProcess, k: string, ms = 10_000) =>
  new Promise<any>((res, rej) => {
    const timer = setTimeout(() => (c.off("message", on), rej(new Error(`子进程 ${ms} ms 内没回 ${k}`))), ms);
    const on = (m: any) => {
      if (m?.k !== k) return;
      clearTimeout(timer);
      c.off("message", on);
      res(m);
    };
    c.on("message", on);
  });
async function spawnRelay(dir: string, offset: number, sweepMs: number): Promise<Relay> {
  const child = fork(PROC, [JSON.stringify({ dir, pub: PUB, base: BASE, offset, sweepMs, allowed: ["t1"] })], { execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"] });
  children.add(child);
  child.stderr?.on("data", () => {});
  child.stdout?.on("data", () => {});
  const ready = await next(child, "ready");
  return { child, base: `http://127.0.0.1:${ready.port}`, offset };
}
async function kill9(r: Relay) {
  const gone = new Promise((res) => r.child.once("exit", res));
  r.child.kill("SIGKILL");
  await gone;
  children.delete(r.child);
}
async function setClock(r: Relay, offset: number) {
  const p = next(r.child, "clock");
  r.child.send({ k: "clock", offset });
  await p;
  r.offset = offset;
}
async function metrics(r: Relay): Promise<{ tenant_max_bytes: number; tenants: { tid: string; bytes: number }[] }> {
  const p = next(r.child, "metrics");
  r.child.send({ k: "metrics" });
  return (await p).metrics;
}
const bytesOf = (m: Awaited<ReturnType<typeof metrics>>) => m.tenants.find((x) => x.tid === "t1")?.bytes ?? 0;

/** 凭据按中继此刻的时钟签发（拨钟 7 天后旧凭据早已过期） */
const cred = (r: Relay, dev: string) => issueSeatToken({ tid: "t1", uid: `u-${dev}`, sid: `s-${dev}`, dev, kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, BASE + r.offset);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const sidOf = (dev: string) => `seg_${dev}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
const newMid = () => `mat_${randomUUID()}`;
async function call(r: Relay, method: string, path: string, dev: string, body?: unknown) {
  const res = await fetch(`${r.base}${path}`, { method, headers: { authorization: `Bearer ${cred(r, dev)}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json };
}
async function putChunk(r: Relay, mid: string, dev: string, buf: Buffer) {
  const res = await fetch(`${r.base}/v1/relay/matters/${mid}/chunks/${sha(buf)}`, { method: "PUT", headers: { authorization: `Bearer ${cred(r, dev)}`, "content-type": "application/octet-stream" }, body: buf });
  return res.status;
}
/** 登记一段（一个段块 + 可选一份材料块），返回段编号与块摘要、字节 */
async function writeSeg(r: Relay, mid: string, dev: string, readers: string[], blob?: Buffer) {
  const seg = randomBytes(3000 + Math.floor(Math.random() * 500));
  const body = { segment_id: sidOf(dev), sha256: sha(seg), size: seg.length, chunks: [sha(seg)], blob_chunks: blob ? [sha(blob)] : [], epoch: 1, readers };
  for (const p of [seg, ...(blob ? [blob] : [])]) assert.equal(await putChunk(r, mid, dev, p), 200);
  const res = await call(r, "POST", `/v1/relay/matters/${mid}/segments`, dev, body);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return { sid: body.segment_id, cids: [sha(seg), ...(blob ? [sha(blob)] : [])], bytes: seg.length + (blob?.length ?? 0) };
}
/** 删除声明（中继不验签；核对是这台设备签的、这个事项的、时刻不晚于中继时钟 10 分钟） */
const STMT = (r: Relay, mid: string, dev: string) => JSON.stringify({ p: { v: "kwl-member-event/1", tenant: "t1", matter_id: mid, kind: "deleted", prev: [], lamport: 1, author_device: dev, at: new Date(BASE + r.offset).toISOString(), body: {} }, sig: "签名", cert: {} });
const lines = (p: string) => (existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const journalPath = (dir: string) => join(dir, "t", "t1", "journal.jsonl");
const tombs = (dir: string) => lines(join(dir, "t", "t1", "deleted.jsonl"));
const access = (dir: string) => lines(join(dir, "access.jsonl"));
/** 数据目录下的全部文件（相对路径） */
function walk(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const n of readdirSync(join(dir, rel))) {
    const p = join(rel, n);
    if (statSync(join(dir, p)).isDirectory()) out.push(p + "/", ...walk(dir, p));
    else out.push(p);
  }
  return out;
}
async function until(cond: () => boolean, what: string, ms = 8_000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`等不到：${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** 到期清除之后：数据目录里没有该事项的块、登记日志里没有它的任何元数据（只剩占位登记） */
function assertGone(dir: string, mid: string, m: { sids: string[]; cids: string[]; devs: string[]; segs: number }) {
  const files = walk(dir);
  assert.equal(existsSync(join(dir, "t", "t1", "m", mid)), false, "事项的块目录已删");
  for (const cid of m.cids) assert.equal(files.some((f) => f.includes(cid)), false, `数据目录里不再有块 ${cid.slice(0, 12)}…`);
  assert.equal(files.some((f) => f.includes(mid)), false, "没有以该事项编号命名的文件或目录");
  const raw = readFileSync(journalPath(dir), "utf8");
  for (const s of [mid, ...m.sids, ...m.cids, ...m.devs, ...m.devs.map((d) => `u-${d}`)]) assert.equal(raw.includes(s), false, `登记日志里不再有 ${s.slice(0, 24)}`);
  const gaps = lines(journalPath(dir)).filter((x) => x.mid === GAP && x.k === undefined);
  assert.ok(gaps.length >= m.segs, "该事项的每一段都换成了占位登记（保住序号）");
  for (const g of gaps) assert.deepEqual([g.dev, g.uid, g.size, g.at, g.readers, g.blobs], ["gap", "gap", 1, "1970-01-01T00:00:00.000Z", ["gap"], []], "占位不带设备、成员、大小、时刻、读者");
  assert.deepEqual(lines(journalPath(dir)).at(-1), { k: "reset", mid: GAP, at: "1970-01-01T00:00:00.000Z", operator: "gap" }, "末尾一条占位重置记录（1.8.0 读回不要求块）");
}

test("M8：真实中继进程，拨钟——软删除期内都在（removed_bytes 0 / pending_bytes）；差 1 分钟不动；到期定时清扫删块、压缩登记日志；kill -9 重启照旧", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74m8-"));
  let r = await spawnRelay(dir, 0, 50);
  const mid = newMid();
  const keep = newMid();
  // 被删事项：devA 先登记（控制成员）带一份材料块，devB 再登记一段；另一个事项只有 devC / devD（与被删事项不共用设备与成员）
  const a1 = await writeSeg(r, mid, "devA", ["devA", "devB"], randomBytes(5000));
  const k1 = await writeSeg(r, keep, "devC", ["devC", "devD"]);
  const b1 = await writeSeg(r, mid, "devB", ["devA", "devB"]);
  const k2 = await writeSeg(r, keep, "devD", ["devC", "devD"], randomBytes(1200));
  const gone = { sids: [a1.sid, b1.sid], cids: [...a1.cids, ...b1.cids], devs: ["devA", "devB"], segs: 2 };
  const want = a1.bytes + b1.bytes;
  const before = bytesOf(await metrics(r));
  assert.equal(before, want + k1.bytes + k2.bytes);

  // 负责人删除：软删除——什么都没删，removed_bytes 0；事项字节记 pending_bytes
  const d = await call(r, "DELETE", `/v1/relay/matters/${mid}`, "devA", { statement: STMT(r, mid, "devA") });
  assert.equal(d.status, 200, JSON.stringify(d.json));
  assert.deepEqual([d.json.removed_bytes, d.json.pending_bytes, d.json.purge_after], [0, want, new Date(BASE + 7 * DAY).toISOString()]);
  const del = access(dir).find((x) => x.action === "matter_delete");
  assert.deepEqual([del.removed_bytes, del.pending_bytes, del.mid, del.member], [0, want, mid, "u-devA"], "访问审计（生产同款 access.jsonl）：删除一行 removed_bytes 0、pending_bytes = 事项字节");
  assert.equal(readdirSync(join(dir, "t", "t1", "m", mid)).length, 3, "软删除期内块都在（两段 + 一份材料）");
  assert.equal(lines(journalPath(dir)).filter((x) => x.mid === mid).length, 2, "软删除期内登记行都在");
  assert.equal(bytesOf(await metrics(r)), before, "软删除期内字节不变（与 removed_bytes 0 一致）");
  assert.equal((await call(r, "GET", `/v1/relay/matters/${mid}/segments/0`, "devB")).status, 410, "墓碑立即生效");

  // 差 1 分钟到期：定时清扫照跑（每 50 ms），不动
  await setClock(r, 7 * DAY - 60_000);
  await new Promise((res) => setTimeout(res, 600));
  assert.equal(existsSync(join(dir, "t", "t1", "m", mid)), true, "未到期不删块");
  assert.deepEqual(tombs(dir).map((x) => x.k), ["deleted"]);
  assert.equal(access(dir).some((x) => x.action === "matter_purge"), false);

  // 到期：服务自己的定时清扫删块、压缩登记日志、记“已清除”
  await setClock(r, 7 * DAY + 60_000);
  await until(() => tombs(dir).some((x) => x.k === "purged"), "定时清扫记“已清除”");
  assertGone(dir, mid, gone);
  const purge = access(dir).find((x) => x.action === "matter_purge");
  assert.deepEqual([purge.mid, purge.removed_bytes, purge.result, purge.at], [mid, want, "ok", new Date(BASE + 7 * DAY + 60_000).toISOString()], "清除一行记实际删掉的字节（= 删除时的 pending_bytes），时刻按中继时钟");
  assert.equal(bytesOf(await metrics(r)), before - want, "租户字节同量减少");
  // 另一个事项原样：段与块都取得到、摘要对得上
  const h = await call(r, "GET", `/v1/relay/matters/${keep}/segments/0`, "devC");
  assert.deepEqual([h.status, h.json.items.map((x: any) => x.segment_id)], [200, [k1.sid, k2.sid]]);
  for (const cid of [...k1.cids, ...k2.cids]) {
    const res = await fetch(`${r.base}/v1/relay/matters/${keep}/chunks/${cid}`, { headers: { authorization: `Bearer ${cred(r, "devC")}` } });
    assert.equal(res.status, 200);
    assert.equal(sha(Buffer.from(await res.arrayBuffer())), cid);
  }
  const g = await call(r, "GET", `/v1/relay/matters/${mid}/segments/0`, "devB");
  assert.deepEqual([g.status, g.json.error, g.json.statement], [410, "matter_deleted", STMT({ ...r, offset: 0 }, mid, "devA")], "清除后照旧 410（带删除声明）");
  const journal1 = readFileSync(journalPath(dir), "utf8");

  // kill -9 再起（时钟再往后 1 天）：读回照旧，登记日志不再变，另一个事项照常
  await kill9(r);
  r = await spawnRelay(dir, 8 * DAY, 50);
  await new Promise((res) => setTimeout(res, 300));
  assert.equal(readFileSync(journalPath(dir), "utf8"), journal1, "重启后登记日志原样");
  assertGone(dir, mid, gone);
  assert.equal((await call(r, "GET", `/v1/relay/matters/${keep}/segments/0`, "devD")).json.items.length, 2);
  assert.equal((await call(r, "GET", `/v1/relay/matters/${mid}/segments/0`, "devA")).status, 410);
  assert.equal(access(dir).filter((x) => x.action === "matter_purge").length, 1, "不重复清除");
  await kill9(r);
});

test("M8：删除后中继停机跨过 7 天，再启动——启动清扫同样删块、压缩登记日志（清扫间隔 1 小时，到期只靠启动这一次）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74m8-"));
  let r = await spawnRelay(dir, 0, 3600_000);
  const mid = newMid();
  const keep = newMid();
  const a1 = await writeSeg(r, mid, "devA", ["devA"], randomBytes(4096));
  const k1 = await writeSeg(r, keep, "devC", ["devC"]);
  const d = await call(r, "DELETE", `/v1/relay/matters/${mid}`, "devA", { statement: STMT(r, mid, "devA") });
  assert.deepEqual([d.status, d.json.removed_bytes, d.json.pending_bytes], [200, 0, a1.bytes]);
  await kill9(r);
  assert.equal(existsSync(join(dir, "t", "t1", "m", mid)), true, "停机时块还在（软删除期内）");
  r = await spawnRelay(dir, 7 * DAY + 3600_000, 3600_000);
  // 启动即清除（不等定时清扫）
  assert.deepEqual(tombs(dir).map((x) => x.k), ["deleted", "purged"]);
  assertGone(dir, mid, { sids: [a1.sid], cids: a1.cids, devs: ["devA"], segs: 1 });
  assert.deepEqual(access(dir).filter((x) => x.mid === mid).map((x) => [x.action, x.removed_bytes, x.pending_bytes ?? null]), [["matter_delete", 0, a1.bytes], ["matter_purge", a1.bytes, null]]);
  assert.equal(bytesOf(await metrics(r)), k1.bytes);
  assert.deepEqual((await call(r, "GET", `/v1/relay/matters/${keep}/segments/0`, "devC")).json.items.map((x: any) => x.segment_id), [k1.sid]);
  await kill9(r);
});

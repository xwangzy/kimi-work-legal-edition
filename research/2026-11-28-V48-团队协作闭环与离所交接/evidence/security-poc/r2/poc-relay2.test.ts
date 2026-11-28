// SR 第二轮：把第一轮中继 PoC 指向集成分支（D-330 之后）。只读审查用。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
const P = "/Users/wangzeyu/Documents/Coding/Kimi Work Legal/.claude/worktrees/kimi-legal-b72/platform";
const { devSeatKeyPair, issueSeatToken } = await import(`${P}/packages/seat-token/src/index.ts`);
const { createRelayApi } = await import(`${P}/services/relay-api/src/index.ts`);
const Old = await import(new URL("./relay180/index.ts", import.meta.url).href);
const { privateKey, publicKey } = devSeatKeyPair();
const keys = new Map([["k1", publicKey]]);
const T0 = Date.parse("2026-11-28T02:00:00.000Z");
let clock = T0;
const DAY = 86400_000;
const revoked = new Set<string>(), revokedSeats = new Set<string>(), departed = new Set<string>();
const feed = { revokedDevice: (_t: string, d: string) => revoked.has(d), revokedSeat: (s: string) => revokedSeats.has(s), shareRelayAllowed: () => true, departedMember: (t: string, u: string) => departed.has(`${t}/${u}`), fresh: () => true, refresh: async () => {} };
const servers: any[] = [];
after(async () => { for (const s of servers) { s.closeAllConnections(); await new Promise<void>((r) => s.close(() => r())); } });
async function start(dir = mkdtempSync(join(tmpdir(), "sr2-")), mod: any = { createRelayApi }) {
  const s = mod.createRelayApi({ dir, keys, feed, now: () => clock, waitMs: 300 });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return { s, dir, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
}
const cred = (dev: string, uid: string, tid = "t1") => issueSeatToken({ tid, uid, sid: `s-${dev}`, dev, kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, Math.min(clock, T0 + 3600_000) && clock);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
async function call(base: string, method: string, path: string, token: string, body?: unknown) {
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, json: j };
}
async function seg(base: string, mid: string, dev: string, uid: string, readers: string[]) {
  const b = randomBytes(900);
  const put = await fetch(`${base}/v1/relay/matters/${mid}/chunks/${sha(b)}`, { method: "PUT", headers: { authorization: `Bearer ${cred(dev, uid)}`, "content-type": "application/octet-stream" }, body: b });
  if (put.status !== 200) return put.status;
  return (await call(base, "POST", `/v1/relay/matters/${mid}/segments`, cred(dev, uid), { segment_id: `seg_${dev}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`, sha256: sha(b), size: b.length, chunks: [sha(b)], blob_chunks: [], epoch: 1, readers })).status;
}
const ST = { statement: JSON.stringify({ p: { kind: "deleted" }, sig: "x", cert: {} }) }; // 中继不解析声明：随便一份
const del = (base: string, mid: string, tok: string) => call(base, "DELETE", `/v1/relay/matters/${mid}`, tok, ST);
const claim = (base: string, mid: string, tok: string) => call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, tok, {});
const handoff = (base: string, mid: string, tok: string, to: string) => call(base, "POST", `/v1/relay/matters/${mid}/control`, tok, { to });
const R = ["devA", "devE", "devF", "devA2"];
const out: Record<string, unknown> = {};

test("R2-1 第一轮 SR-1：离开后非负责人接手 → 7 天冷却；7 天后可删（D-330 残余）", async () => {
  clock = T0; const { base } = await start(); const mid = `mat_${randomUUID()}`;
  assert.equal(await seg(base, mid, "devA", "u-owner", R), 200); assert.equal(await seg(base, mid, "devE", "u-editor", R), 200);
  departed.add("t1/u-owner"); revokedSeats.add("s-devA");
  out.claim = (await claim(base, mid, cred("devE", "u-editor"))).status;
  out.delNow = (await del(base, mid, cred("devE", "u-editor"))).json;
  clock = T0 + 7 * DAY + 60_000;
  out.delAfter7d = (await del(base, mid, cred("devE", "u-editor"))).status;
  departed.clear(); revokedSeats.clear();
});
test("R2-2 第一轮 SR-2：在职负责人换电脑 → 同事接手应被拒", async () => {
  clock = T0; const { base } = await start(); const mid = `mat_${randomUUID()}`;
  await seg(base, mid, "devA", "u-owner", R); await seg(base, mid, "devE", "u-editor", R);
  revoked.add("devA");
  out.claimDeviceSwap = (await claim(base, mid, cred("devE", "u-editor"))).json;
  revoked.clear();
});
test("R2-3 第一轮 SR-3：中继上没有的事项删除留墓碑；新增：事项外的人（非读者）也能给任意未登记事项立墓碑", async () => {
  clock = T0; const { base, s } = await start(); const mid = `mat_${randomUUID()}`;
  out.strangerTomb = (await del(base, mid, cred("devZ", "u-stranger"))).json;
  out.ownerFirstSegAfter = await seg(base, mid, "devA", "u-owner", R);
  clock = T0 + 8 * DAY; out.purgedR23 = s.purgeDeleted(); out.restoreAfterPurgeNote = "ops 恢复见 relay 代码：tomb.purged 即 410";
  out.afterPurgeOwnerSeg = await seg(base, mid, "devA", "u-owner", R);
});
test("R2-6 新增：接手后移交给同伙 / 再移交回来，冷却被绕过", async () => {
  clock = T0; const { base } = await start(); const mid = `mat_${randomUUID()}`;
  await seg(base, mid, "devA", "u-owner", R); await seg(base, mid, "devE", "u-editor", R); await seg(base, mid, "devF", "u-friend", R);
  departed.add("t1/u-owner"); revokedSeats.add("s-devA");
  out.claim6 = (await claim(base, mid, cred("devE", "u-editor"))).status;
  out.handoffToFriend = (await handoff(base, mid, cred("devE", "u-editor"), "u-friend")).status;
  out.handBack = (await handoff(base, mid, cred("devF", "u-friend"), "u-editor")).status;
  out.delAfterBounce = (await del(base, mid, cred("devE", "u-editor"))).json;
  departed.clear(); revokedSeats.clear();
});
test("R2-RB 删除后只回滚到 1.8.0（软删期内、清除后）", async () => {
  clock = T0; const n = await start(); const m1 = `mat_${randomUUID()}`, m2 = `mat_${randomUUID()}`;
  await seg(n.base, m1, "devA", "u-owner", R); await seg(n.base, m2, "devA", "u-owner", R);
  out.rbDel = (await del(n.base, m1, cred("devA", "u-owner"))).status;
  n.s.closeAllConnections(); await new Promise<void>((r) => n.s.close(() => r())); servers.splice(servers.indexOf(n.s), 1);
  const o1 = await start(n.dir, Old);
  out.rbOldInGrace = { m2: await seg(o1.base, m2, "devA", "u-owner", R), m1Write: await seg(o1.base, m1, "devE", "u-editor", R) };
  o1.s.closeAllConnections(); await new Promise<void>((r) => o1.s.close(() => r())); servers.splice(servers.indexOf(o1.s), 1);
  const n2 = await start(n.dir); clock = T0 + 8 * DAY; out.purgedRB = n2.s.purgeDeleted(); out.m1ChunksAfterPurge = n2.s.tenant("t1").chunkFiles.filter((k: string) => k.startsWith(m1)).length;
  out.rbNewAfterOld = { m1Read: (await call(n2.base, "GET", `/v1/relay/matters/${m1}/segments/0`, cred("devE", "u-editor"))).status };
  n2.s.closeAllConnections(); await new Promise<void>((r) => n2.s.close(() => r())); servers.splice(servers.indexOf(n2.s), 1);
  const o2 = await start(n.dir, Old);
  out.rbOldAfterPurge = { m2: await seg(o2.base, m2, "devA", "u-owner", R), m1Read: (await call(o2.base, "GET", `/v1/relay/matters/${m1}/segments/0`, cred("devE", "u-editor"))).status, m1Recreate: await seg(o2.base, m1, "devE", "u-editor", R) };
  out.journal = readFileSync(join(n.dir, "t", "t1", "journal.jsonl"), "utf8").trim().split("\n").map((l) => { const j = JSON.parse(l); return j.k ?? `seg:${String(j.mid).slice(0, 12)}`; });
  out.hasDeletedJsonl = existsSync(join(n.dir, "t", "t1", "deleted.jsonl"));
  console.log("SR2", JSON.stringify(out));
});

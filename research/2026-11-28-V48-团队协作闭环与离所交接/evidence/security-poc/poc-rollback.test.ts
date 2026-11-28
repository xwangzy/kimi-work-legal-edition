// SR PoC：负责人删除过事项之后，只回滚中继代码到 1.8.0（e885a24f）——旧代码读回登记日志的行为。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
const P = "/Users/wangzeyu/Documents/Coding/Kimi Work Legal/.claude/worktrees/kimi-legal-b72/platform";
const { devSeatKeyPair, issueSeatToken } = await import(`${P}/packages/seat-token/src/index.ts`);
const New = await import(`${P}/services/relay-api/src/index.ts`);
const Old = await import(new URL("./relay180/index.ts", import.meta.url).href);
const { privateKey, publicKey } = devSeatKeyPair();
const keys = new Map([["k1", publicKey]]);
const clock = Date.parse("2026-11-28T02:00:00.000Z");
const feed = { revokedDevice: () => false, revokedSeat: () => false, shareRelayAllowed: () => true, departedMember: () => false, fresh: () => true, refresh: async () => {} };
const cred = (dev: string, uid: string) => issueSeatToken({ tid: "t1", uid, sid: `s-${dev}`, dev, kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, clock);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
async function up(s: any) { await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r())); return `http://127.0.0.1:${(s.address() as AddressInfo).port}`; }
async function down(s: any) { s.closeAllConnections(); await new Promise<void>((r) => s.close(() => r())); }
async function seg(base: string, mid: string, dev: string, uid: string) {
  const b = randomBytes(800);
  await fetch(`${base}/v1/relay/matters/${mid}/chunks/${sha(b)}`, { method: "PUT", headers: { authorization: `Bearer ${cred(dev, uid)}`, "content-type": "application/octet-stream" }, body: b });
  const r = await fetch(`${base}/v1/relay/matters/${mid}/segments`, { method: "POST", headers: { authorization: `Bearer ${cred(dev, uid)}`, "content-type": "application/json" }, body: JSON.stringify({ segment_id: `seg_${dev}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`, sha256: sha(b), size: b.length, chunks: [sha(b)], blob_chunks: [], epoch: 1, readers: ["devA", "devB"] }) });
  return r.status;
}
test("SR-RB：删过事项后只回滚中继代码到 1.8.0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sr-rb-"));
  const s = New.createRelayApi({ dir, keys, feed, now: () => clock });
  const base = await up(s);
  const m1 = `mat_${randomUUID()}`, m2 = `mat_${randomUUID()}`;
  assert.equal(await seg(base, m1, "devA", "u-a"), 200);
  assert.equal(await seg(base, m2, "devA", "u-a"), 200);
  assert.equal((await fetch(`${base}/v1/relay/matters/${m1}`, { method: "DELETE", headers: { authorization: `Bearer ${cred("devA", "u-a")}` } })).status, 200);
  await down(s);
  console.log("登记日志：", readFileSync(join(dir, "t", "t1", "journal.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).k ?? "seg").join(", "));
  let err: unknown = null;
  try {
    const o = Old.createRelayApi({ dir, keys, feed, now: () => clock });
    const ob = await up(o);
    console.log("1.8.0 启动成功；对已删事项再写：", await seg(ob, m1, "devB", "u-b"));
    await down(o);
  } catch (e) { err = e; }
  console.log("1.8.0 读回：", err ? String((err as Error).message) : "ok");
});

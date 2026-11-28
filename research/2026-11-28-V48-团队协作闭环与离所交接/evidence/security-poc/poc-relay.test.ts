// SR PoC（第 74 批独立安全审查）：中继接手控制 + 删除的越权组合。只读审查用，不进仓库。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
const P = "/Users/wangzeyu/Documents/Coding/Kimi Work Legal/.claude/worktrees/kimi-legal-b72/platform";
const { devSeatKeyPair, issueSeatToken } = await import(`${P}/packages/seat-token/src/index.ts`);
const { createRelayApi } = await import(`${P}/services/relay-api/src/index.ts`);

const { privateKey, publicKey } = devSeatKeyPair();
const keys = new Map([["k1", publicKey]]);
const clock = Date.parse("2026-11-28T02:00:00.000Z");
const revoked = new Set<string>();
const revokedSeats = new Set<string>();
const departed = new Set<string>();
const feed = {
  revokedDevice: (_t: string, d: string) => revoked.has(d),
  revokedSeat: (s: string) => revokedSeats.has(s),
  shareRelayAllowed: () => true,
  departedMember: (t: string, u: string) => departed.has(`${t}/${u}`),
  fresh: () => true,
  refresh: async () => {},
};
const servers: any[] = [];
after(async () => { for (const s of servers) { s.closeAllConnections(); await new Promise<void>((r) => s.close(() => r())); } });
async function start() {
  const dir = mkdtempSync(join(tmpdir(), "sr-poc-"));
  const s = createRelayApi({ dir, keys, feed, now: () => clock, waitMs: 300 });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return { s, dir, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
}
// 设备 dev 属于成员 uid
const cred = (dev: string, uid: string, sid = `s-${dev}`) => issueSeatToken({ tid: "t1", uid, sid, dev, kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, clock);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
async function call(base: string, method: string, path: string, token: string, body?: unknown) {
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const t = await r.text();
  let j: any = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, json: j };
}
async function writeSeg(base: string, mid: string, tok: string, readers: string[], epoch = 1, dev = JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString()).dev) {
  const seg = randomBytes(1500);
  const put = await fetch(`${base}/v1/relay/matters/${mid}/chunks/${sha(seg)}`, { method: "PUT", headers: { authorization: `Bearer ${tok}`, "content-type": "application/octet-stream" }, body: seg });
  if (put.status !== 200) return { status: put.status, json: await put.json() };
  return call(base, "POST", `/v1/relay/matters/${mid}/segments`, tok, { segment_id: `seg_${dev}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`, sha256: sha(seg), size: seg.length, chunks: [sha(seg)], blob_chunks: [], epoch, readers });
}

test("SR-1：控制成员离开后，任何登记过段的读者（中继不知道他是不是负责人）都能接手并永久删除事项", async () => {
  const { s, base } = await start();
  const mid = `mat_${randomUUID()}`;
  const A = cred("devA", "u-owner"), E = cred("devE", "u-editor"), V = cred("devV", "u-viewer");
  const readers = ["devA", "devE", "devV"];
  assert.equal((await writeSeg(base, mid, A, readers)).status, 200); // 负责人先登记 → 控制成员
  assert.equal((await writeSeg(base, mid, E, readers)).status, 200); // “一起办”同事也登记过段
  departed.add("t1/u-owner"); revokedSeats.add("s-devA");          // 负责人离所
  const c = await call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, E, {});
  assert.equal(c.status, 200, JSON.stringify(c.json));                // 非负责人接手成功
  const d = await call(base, "DELETE", `/v1/relay/matters/${mid}`, E);
  assert.equal(d.status, 200, JSON.stringify(d.json));                // 非负责人删除中软副本成功
  console.log("SR-1 claim:", c.json, "delete:", d.json);
  // 其他同事：此后永久 410（墓碑），事项的团队同步永久停止；运营重置也被 410 拦住
  const h = await call(base, "GET", `/v1/relay/matters/${mid}/segments/0`, V);
  assert.equal(h.status, 410);
  assert.equal((await writeSeg(base, mid, V, readers)).status, 410);
  assert.deepEqual(s.tenant("t1").deleted, [mid]);
  departed.clear(); revokedSeats.clear();
});

test("SR-2：控制成员仍在团队、只是换了电脑（旧电脑吊销、新电脑还没在该事项登记过段）——同事可抢走控制并删除", async () => {
  const { s, base } = await start();
  const mid = `mat_${randomUUID()}`;
  const A1 = cred("devA1", "u-owner"), A2 = cred("devA2", "u-owner"), E = cred("devE", "u-editor");
  const readers = ["devA1", "devA2", "devE"];
  assert.equal((await writeSeg(base, mid, A1, readers)).status, 200);
  assert.equal((await writeSeg(base, mid, E, readers)).status, 200);
  revoked.add("devA1"); // 负责人换电脑：旧电脑吊销；他不在离开名单里，新电脑 devA2 在用
  const c = await call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, E, {});
  console.log("SR-2 claim:", c.status, c.json);
  assert.equal(c.status, 200);
  assert.equal(s.tenant("t1").controller(mid), "u-editor");
  // 负责人的新电脑此后不能再移交 / 删除
  const back = await call(base, "DELETE", `/v1/relay/matters/${mid}`, A2);
  console.log("SR-2 owner new device delete:", back.status, back.json);
  assert.equal(back.status, 403);
  const d = await call(base, "DELETE", `/v1/relay/matters/${mid}`, E);
  assert.equal(d.status, 200);
  revoked.clear();
});

test("SR-3：中继上还没有登记（或刚被运营重置）的事项删除回 404，不留墓碑——之后同事的待发段把事项重新建起来", async () => {
  const { s, base } = await start();
  const mid = `mat_${randomUUID()}`;
  const A = cred("devA", "u-owner"), E = cred("devE", "u-editor");
  const d = await call(base, "DELETE", `/v1/relay/matters/${mid}`, A);
  assert.equal(d.status, 404); // 内核把它当“中软上本来没有”，回执写已删除，不再重试
  const w = await writeSeg(base, mid, E, ["devA", "devE"]);
  assert.equal(w.status, 200); // 同事的段照收，事项在中软上重新出现，同事成为控制成员
  assert.equal(s.tenant("t1").controller(mid), "u-editor");
  assert.deepEqual(s.tenant("t1").deleted, []);
});

test("SR-4（已核实无问题）：删除与接手的越权负例——别的租户、非读者、非控制成员、已吊销席位、重放、访问审计", async () => {
  const { s, base, dir } = await start();
  const mid = `mat_${randomUUID()}`;
  const A = cred("devA", "u-owner"), E = cred("devE", "u-editor");
  const X = issueSeatToken({ tid: "t2", uid: "u-owner", sid: "s-x", dev: "devA", kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, clock); // 别的租户、同名成员与设备
  const N = cred("devN", "u-nobody");
  assert.equal((await writeSeg(base, mid, A, ["devA", "devE"])).status, 200);
  assert.equal((await writeSeg(base, mid, E, ["devA", "devE"])).status, 200);
  const r = {
    crossTenantDelete: (await call(base, "DELETE", `/v1/relay/matters/${mid}`, X)).status,
    crossTenantClaim: (await call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, X, {})).status,
    nonReaderDelete: (await call(base, "DELETE", `/v1/relay/matters/${mid}`, N)).status,
    nonReaderClaim: (await call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, N, {})).status,
    nonControllerDelete: (await call(base, "DELETE", `/v1/relay/matters/${mid}`, E)).json,
    claimWhileActive: (await call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, E, {})).json,
  };
  revokedSeats.add("s-devA");
  r["revokedSeatControllerDelete"] = (await call(base, "DELETE", `/v1/relay/matters/${mid}`, A)).json;
  revokedSeats.clear();
  r["ownerDelete"] = (await call(base, "DELETE", `/v1/relay/matters/${mid}`, A)).status;
  r["replaySame"] = (await call(base, "DELETE", `/v1/relay/matters/${mid}`, A)).json;
  r["replayOther"] = (await call(base, "DELETE", `/v1/relay/matters/${mid}`, E)).status;
  r["claimAfterDelete"] = (await call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, E, {})).status;
  const acc = (await import("node:fs")).readFileSync(join(dir, "access.jsonl"), "utf8").trim().split("\n").map((l: string) => JSON.parse(l));
  r["access"] = acc.map((x: any) => [x.action, x.member, x.device, x.result, Object.keys(x).sort().join(",")]);
  console.log("SR-4", JSON.stringify(r));
  assert.equal(s.tenant("t2"), null, "别的租户没有建出状态");
  assert.deepEqual([r.crossTenantDelete, r.crossTenantClaim, r.nonReaderDelete, r.nonReaderClaim], [404, 404, 403, 403]);
});

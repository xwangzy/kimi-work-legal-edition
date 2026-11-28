/**
 * 第 74 批（V48，D-315）：中继“接手控制” POST /v1/relay/matters/<事项>/control/claim。
 *
 * C1 只在当前控制成员确已离开时开放：他在订阅的离开名单里（订阅新鲜）；仍在用 → 409 controller_active。
 *    D-330 第 1 条：他登记过段的电脑全部被吊销**不再**算离开（在职负责人换电脑时同事不能抢走控制）；
 * C2 订阅不新鲜（或没有新鲜度信息）→ 先刷新一次，仍不新鲜 → 503 feed_stale（失败关闭，不凭旧订阅放行）；
 * C3 调用者须登记过段、当前是读者（一台读者设备未被吊销）：非读者 403 not_reader，登记过段但已被换出读者 / 从未登记 → 409 claimer_not_reader；
 * C4 接手成功后：接手者是控制成员（能提升纪元、加读者），原控制成员不能再提升纪元；登记日志记接手者、原控制成员、接手设备、时刻与 via；
 *    回复丢失原样重试回成功；重启读回结果相同；
 * C5 只回滚代码：1.8.0 的读回规则（逐行照抄 e885a24f 的 validControl / applyControl）把接手记录当作“原控制成员移交给接手者”，结果相同；
 * C6 与重置代数、实例编号的核对与移交一致；事项不存在 404。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import { createRelayApi } from "../src/index.ts";

const { privateKey, publicKey } = devSeatKeyPair();
const keys = new Map([["k1", publicKey]]);
const clock = Date.parse("2026-11-28T02:00:00.000Z");
const revoked = new Set<string>();
const departed = new Set<string>();
let fresh = true;
let refreshes = 0;
/** 订阅视图（与 GatewayFeedSubscriber 同一语义：departedMember 在订阅不新鲜时为 false）。 */
const feed = {
  revokedDevice: (_t: string, d: string) => revoked.has(d),
  revokedSeat: () => false,
  shareRelayAllowed: () => true,
  departedMember: (t: string, u: string) => fresh && departed.has(`${t}/${u}`),
  fresh: () => fresh,
  refresh: async () => {
    refreshes += 1;
  },
};
const servers: ReturnType<typeof createRelayApi>[] = [];
async function start(dir: string, extra: Partial<Parameters<typeof createRelayApi>[0]> = {}) {
  const s = createRelayApi({ dir, keys, feed, now: () => clock, waitMs: 500, ...extra });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return { s, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
}
after(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});

/** 设备 devX 属于成员 u-devX。 */
const cred = (dev: string, tid = "t1") => issueSeatToken({ tid, uid: `u-${dev}`, sid: `s-${dev}`, dev, kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, clock);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const sidOf = (dev: string) => `seg_${dev}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
async function call(base: string, method: string, path: string, token: string | null, body?: unknown) {
  const r = await fetch(`${base}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: r.status, json };
}
async function writeSeg(base: string, mid: string, dev: string, o: { epoch?: number; readers?: string[] } = {}) {
  const seg = randomBytes(2000);
  for (const p of [seg]) {
    const put = await fetch(`${base}/v1/relay/matters/${mid}/chunks/${sha(p)}`, { method: "PUT", headers: { authorization: `Bearer ${cred(dev)}`, "content-type": "application/octet-stream" }, body: p });
    if (put.status !== 200) return { status: put.status, json: await put.json() };
  }
  return call(base, "POST", `/v1/relay/matters/${mid}/segments`, cred(dev), { segment_id: sidOf(dev), sha256: sha(seg), size: seg.length, chunks: [sha(seg)], blob_chunks: [], epoch: o.epoch ?? 1, readers: o.readers ?? ["devA", "devB", "devC"] });
}
const claim = (base: string, mid: string, dev: string, body: unknown = {}) => call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, cred(dev), body);
const newMid = () => `mat_${randomUUID()}`;
const journal = (dir: string, tid = "t1") => readFileSync(join(dir, "t", tid, "journal.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

/** 事项：A 先登记（控制成员），B、C 是读者；B 登记过段，C 没有。 */
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74claim-"));
  const { s, base } = await start(dir);
  const mid = newMid();
  assert.equal((await writeSeg(base, mid, "devA")).status, 200);
  assert.equal((await writeSeg(base, mid, "devB")).status, 200);
  return { dir, s, base, mid };
}

test("C1 + C4：控制成员在离开名单里 → 登记过段的读者接手；之后接手者能提升纪元，原控制成员不能；登记日志记接手者、原控制成员、设备、时刻与 via；重试回成功", async () => {
  const { dir, s, base, mid } = await setup();
  departed.clear();
  // 控制成员仍在用：不开放
  assert.deepEqual([(await claim(base, mid, "devB")).status, (await claim(base, mid, "devB")).json.error], [409, "controller_active"]);
  assert.equal(s.tenant("t1")!.controller(mid), "u-devA");
  // 别的租户里同一编号离开了：不串
  departed.add("t9/u-devA");
  assert.equal((await claim(base, mid, "devB")).json.error, "controller_active");
  departed.add("t1/u-devA");
  const ok = await claim(base, mid, "devB", { gen: 0, instance: s.instance });
  assert.deepEqual([ok.status, ok.json], [200, { ok: true, controller: "u-devB", previous: "u-devA" }]);
  assert.equal(s.tenant("t1")!.controller(mid), "u-devB");
  // 回复丢失原样重试：已是控制成员即回成功
  assert.deepEqual((await claim(base, mid, "devB")).json, { ok: true, controller: "u-devB" });
  // 别人再来接手：现在的控制成员（B）在用 → 不开放
  assert.equal((await claim(base, mid, "devC")).json.error, "claimer_not_reader", "C 没登记过段");
  // 接手者能提升纪元（换掉读者），原控制成员不能
  assert.equal((await writeSeg(base, mid, "devA", { epoch: 2, readers: ["devA", "devB"] })).json.error, "epoch_not_established");
  const up = await writeSeg(base, mid, "devB", { epoch: 2, readers: ["devB", "devC"] });
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.equal((await writeSeg(base, mid, "devA")).json.error, "not_reader", "原控制成员的电脑已被换出读者");
  const rec = journal(dir).filter((x) => x.k === "control");
  assert.equal(rec.length, 1, "接手只记一次（重试不重复记）");
  assert.deepEqual({ ...rec[0], at: typeof rec[0].at }, { k: "control", mid, to: "u-devB", by: "u-devA", at: "string", dev: "devB", via: "claim" });
  // 重启读回结果相同
  const again = await start(dir);
  assert.equal(again.s.tenant("t1")!.controller(mid), "u-devB");
  departed.clear();
});

test("C1（D-330 第 1 条）：控制成员登记过段的电脑全部被吊销、但他不在离开名单里（在职换电脑）→ 不开放接手；他进了离开名单才开放", async () => {
  const { base, s, mid } = await setup();
  departed.clear();
  revoked.add("devA");
  try {
    const r = await claim(base, mid, "devB");
    assert.deepEqual([r.status, r.json.error], [409, "controller_active"], JSON.stringify(r.json));
    assert.equal(s.tenant("t1")!.controller(mid), "u-devA");
    departed.add("t1/u-devA");
    const ok = await claim(base, mid, "devB");
    assert.deepEqual([ok.status, ok.json.controller], [200, "u-devB"], JSON.stringify(ok.json));
  } finally {
    revoked.delete("devA");
    departed.clear();
  }
});

test("C2：订阅不新鲜 → 先刷新一次，仍不新鲜 → 503 feed_stale（失败关闭）；没有新鲜度信息的订阅同样关闭", async () => {
  const { base, s, mid } = await setup();
  departed.add("t1/u-devA");
  fresh = false;
  const n0 = refreshes;
  const r = await claim(base, mid, "devB");
  assert.deepEqual([r.status, r.json.error], [503, "feed_stale"]);
  assert.equal(refreshes, n0 + 1, "刷新过一次");
  assert.equal(s.tenant("t1")!.controller(mid), "u-devA");
  fresh = true;
  // 没有 fresh() 的订阅视图（旧形态）：一律关闭
  const dir2 = mkdtempSync(join(tmpdir(), "kwl-b74claim-old-"));
  const old = await start(dir2, { feed: { revokedDevice: feed.revokedDevice, revokedSeat: feed.revokedSeat, shareRelayAllowed: feed.shareRelayAllowed } });
  const m2 = newMid();
  assert.equal((await writeSeg(old.base, m2, "devA")).status, 200);
  assert.equal((await writeSeg(old.base, m2, "devB")).status, 200);
  assert.equal((await claim(old.base, m2, "devB")).json.error, "feed_stale");
  departed.clear();
});

test("C3 + C6：非读者 403；从未登记、或登记用的那台电脑已吊销 → 409 claimer_not_reader；代数、实例编号不符与移交同样拒绝；事项不存在 404；请求体只收 gen / instance", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74claim-c3-"));
  const { s, base } = await start(dir);
  const mid = newMid();
  assert.equal((await writeSeg(base, mid, "devA", { readers: ["devA", "devB", "devB2", "devC"] })).status, 200);
  assert.equal((await writeSeg(base, mid, "devB", { readers: ["devA", "devB", "devB2", "devC"] })).status, 200);
  departed.add("t1/u-devA");
  assert.equal((await claim(base, mid, "devX")).status, 403, "不是读者");
  assert.equal((await claim(base, mid, "devC")).json.error, "claimer_not_reader", "是读者但没登记过段");
  // 乙的第二台电脑 devB2（同一成员 u-devB，是读者、没登记过段）；登记用的 devB 被吊销 → 不算“登记过段的读者”
  const b2 = issueSeatToken({ tid: "t1", uid: "u-devB", sid: "s-devB", dev: "devB2", kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, clock);
  revoked.add("devB");
  assert.equal((await call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, b2, {})).json.error, "claimer_not_reader");
  revoked.delete("devB");
  assert.equal((await call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, b2, { gen: 0 })).json.controller, "u-devB", "devB 未吊销：同一成员的另一台读者电脑可以接手");
  // 代数、实例编号、请求体
  const mid2 = newMid();
  assert.equal((await writeSeg(base, mid2, "devA")).status, 200);
  assert.equal((await writeSeg(base, mid2, "devC")).status, 200);
  assert.equal((await claim(base, mid2, "devC", { gen: 1 })).json.error, "matter_reset");
  assert.equal((await claim(base, mid2, "devC", { gen: 0, instance: "0".repeat(24) })).json.error, "relay_rebuilt");
  assert.equal((await claim(base, mid2, "devC", { to: "u-devC" })).json.error, "body_invalid");
  assert.equal((await claim(base, newMid(), "devC")).status, 404);
  const ok = await claim(base, mid2, "devC", { gen: 0, instance: s.instance });
  assert.equal(ok.json.controller, "u-devC");
  departed.clear();
});

test("C5：只回滚代码到 1.8.0——按 e885a24f 的 validControl / applyControl 读回接手记录，控制成员同样是接手者", async () => {
  const { dir, base, mid } = await setup();
  departed.add("t1/u-devA");
  assert.equal((await claim(base, mid, "devB")).status, 200);
  departed.clear();
  // e885a24f services/relay-api/src/index.ts（1.8.0）的读回规则，逐行照抄
  const MATTER_ID_RE = /^mat_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
  const MEMBER_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
  const isoOk = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
  const validControl18 = (r: any) => !!r && r.k === "control" && MATTER_ID_RE.test(String(r.mid)) && MEMBER_ID_RE.test(String(r.to)) && MEMBER_ID_RE.test(String(r.by)) && isoOk(r.at) && (r.dev === undefined || DEVICE_ID_RE.test(String(r.dev)));
  const matters = new Map<string, { controller: string }>();
  for (const e of journal(dir)) {
    if (e.k === "control") {
      assert.equal(validControl18(e), true, "1.8.0 认这条记录（不会让租户读回失败）");
      const m = matters.get(e.mid);
      if (m && m.controller === e.by) m.controller = e.to;
      continue;
    }
    if (!matters.has(e.mid)) matters.set(e.mid, { controller: e.uid });
  }
  assert.equal(matters.get(mid)?.controller, "u-devB");
});

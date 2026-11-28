/**
 * 第 74 批（V48）安全审查（09，SR-P1-1 / SR-P2-1 / SR-P2-3）的回归：中继的接手与删除收紧（D-330 第 1、3、4、6 条）。
 * PoC 原件在 research/2026-11-28-V48-团队协作闭环与离所交接/evidence/security-poc/（poc-relay.test.ts、poc-rollback.test.ts）；这里每条攻击路径都须失败、正常路径都须成功。
 *
 * SR-1 控制成员离开后同事接手：接手照旧可以（残余，D-330），但自接手起 7 天内删除回 409 delete_cooldown；7 天后的删除是 7 天软删除，期内运营“按事项重置”撤销、原样恢复；
 * SR-2 在职负责人换电脑（旧电脑吊销、新电脑还没在该事项登记过段、不在离开名单里）：同事接手回 409 controller_active，负责人新电脑照常删除；
 * SR-3 中继上没有该事项时删除也写墓碑（registered: false），之后同事的待发段 410，事项不会被重新建起来；
 * SR-4 越权负例照旧（别的租户 404、非读者 403、非控制成员 403、已吊销席位 401、重放幂等、别人 410），删除后接手 410；访问审计记控制来源（first / handoff / claim）；
 * SR-RB 只回滚中继代码到 1.8.0（e885a24f 原样代码）：软删除期内与清除后，该律所都照常可用（不整体 503）；清除后 1.8.0 把事项当作“没有”、可重新登记；再升级回来墓碑照旧生效。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import { devOpsRoster, fileOpsGuard } from "@zr-legal/ops-auth/testing";
import { createRelayApi, RELAY_DELETE_GRACE_MS, RELAY_DELETE_LOCK_MS, RELAY_GAP_MID, type RelayAccessRecord } from "../src/index.ts";

const { privateKey, publicKey } = devSeatKeyPair();
const keys = new Map([["k1", publicKey]]);
const T0 = Date.parse("2026-11-28T02:00:00.000Z");
let clock = T0;
const DAY = 24 * 3600_000;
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
const OPS = devOpsRoster([{ id: "op_0001", perms: ["relay.reset", "tenant.purge"] }], { issuedAt: T0 });
const servers: { close(cb: () => void): unknown; closeAllConnections(): void }[] = [];
after(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});
function reset() {
  clock = T0;
  revoked.clear();
  revokedSeats.clear();
  departed.clear();
}
async function start(dir = mkdtempSync(join(tmpdir(), "kwl-b74sr-")), log?: RelayAccessRecord[]) {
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
async function stop(s: { close(cb: () => void): unknown; closeAllConnections(): void }) {
  s.closeAllConnections();
  await new Promise<void>((r) => s.close(() => r()));
  servers.splice(servers.indexOf(s), 1);
}
/** 设备 dev 属于成员 uid（凭据按当前时钟签发）。 */
const cred = (dev: string, uid: string, tid = "t1") => issueSeatToken({ tid, uid, sid: `s-${dev}`, dev, kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, clock);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const newMid = () => `mat_${randomUUID()}`;
/** 删除声明（中继不验签；FX3 SR2-P3-1 起核对它是这台设备签的、这个事项的、时刻合理）。 */
const STMT = (mid: string, dev: string, tid = "t1") => JSON.stringify({ p: { v: "kwl-member-event/1", tenant: tid, matter_id: mid, kind: "deleted", prev: [], lamport: 1, author_device: dev, at: new Date(T0).toISOString(), body: {} }, sig: "…", cert: {} });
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
const devOf = (tok: string) => JSON.parse(Buffer.from(tok.split(".")[1]!, "base64url").toString()).dev as string;
async function writeSeg(base: string, mid: string, tok: string, readers: string[], epoch = 1) {
  const seg = randomBytes(1500);
  const put = await fetch(`${base}/v1/relay/matters/${mid}/chunks/${sha(seg)}`, { method: "PUT", headers: { authorization: `Bearer ${tok}`, "content-type": "application/octet-stream" }, body: seg });
  if (put.status !== 200) return { status: put.status, json: await put.json() };
  return call(base, "POST", `/v1/relay/matters/${mid}/segments`, tok, { segment_id: `seg_${devOf(tok)}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`, sha256: sha(seg), size: seg.length, chunks: [sha(seg)], blob_chunks: [], epoch, readers });
}
const claim = (base: string, mid: string, tok: string) => call(base, "POST", `/v1/relay/matters/${mid}/control/claim`, tok, {});
const tokTid = (tok: string) => JSON.parse(Buffer.from(tok.split(".")[1]!, "base64url").toString()).tid as string;
const del = (base: string, mid: string, tok: string) => call(base, "DELETE", `/v1/relay/matters/${mid}`, tok, { statement: STMT(mid, devOf(tok), tokTid(tok)) });
const opsReset = (base: string, mid: string) => {
  const path = `/v1/relay/ops/tenants/t1/matters/${mid}`;
  return fetch(`${base}${path}`, { method: "DELETE", headers: OPS.sign("op_0001", "relay", { method: "DELETE", path }, clock) }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }));
};

test("SR-1：控制成员离开后同事接手（残余）——7 天内删不了；7 天后删除是软删除，期内运营撤销即原样恢复，同事照常取历史；访问审计记控制来源", async () => {
  reset();
  const log: RelayAccessRecord[] = [];
  const { s, base } = await start(undefined, log);
  const mid = newMid();
  const readers = ["devA", "devE", "devV"];
  assert.equal((await writeSeg(base, mid, cred("devA", "u-owner"), readers)).status, 200);
  assert.equal((await writeSeg(base, mid, cred("devE", "u-editor"), readers)).status, 200);
  departed.add("t1/u-owner");
  revokedSeats.add("s-devA");
  const c = await claim(base, mid, cred("devE", "u-editor"));
  assert.deepEqual([c.status, c.json], [200, { ok: true, controller: "u-editor", previous: "u-owner" }]);
  assert.deepEqual(s.tenant("t1")!.controlOf(mid), { via: "claim", at: new Date(T0).toISOString() });
  assert.deepEqual(log.map((r) => [r.action, r.member, r.device, r.control, r.previous, r.mid]), [["control_claim", "u-editor", "devE", "claim", "u-owner", mid]], "接手记访问审计");
  // 攻击路径：接手后立即删除 → 409（7 天内不能删），中继上什么都没动
  const d1 = await del(base, mid, cred("devE", "u-editor"));
  assert.deepEqual([d1.status, d1.json], [409, { error: "delete_cooldown", until: new Date(T0 + RELAY_DELETE_LOCK_MS).toISOString(), control: "claim" }]);
  clock = T0 + RELAY_DELETE_LOCK_MS - 1;
  assert.equal((await del(base, mid, cred("devE", "u-editor"))).json.error, "delete_cooldown");
  assert.deepEqual(s.tenant("t1")!.deleted, []);
  assert.equal((await call(base, "GET", `/v1/relay/matters/${mid}/segments/0`, cred("devV", "u-viewer"))).status, 200, "同事照常取历史");
  // 7 天后可以删，但只是软删除：墓碑立即生效（读写 410、带声明），块与登记行还在
  clock = T0 + RELAY_DELETE_LOCK_MS;
  const d2 = await del(base, mid, cred("devE", "u-editor"));
  assert.deepEqual([d2.status, d2.json.deleted, d2.json.registered], [200, true, true], JSON.stringify(d2.json));
  assert.deepEqual([log.at(-1)!.action, log.at(-1)!.control, log.at(-1)!.control_at], ["matter_delete", "claim", new Date(T0).toISOString()], "删除的审计记控制来源与时刻");
  assert.deepEqual(await call(base, "GET", `/v1/relay/matters/${mid}/segments/0`, cred("devV", "u-viewer")), { status: 410, json: { error: "matter_deleted", statement: STMT(mid, "devE") } });
  assert.equal((await writeSeg(base, mid, cred("devV", "u-viewer"), readers)).status, 410);
  // 期内运营“按事项重置”= 撤销删除：原样恢复（段、控制成员都在），同事照常取历史；之后 7 天内不能再删
  clock += RELAY_DELETE_GRACE_MS - 60_000;
  const r = await opsReset(base, mid);
  assert.deepEqual([r.status, r.json], [200, { ok: true, restored: true, removed_bytes: 0 }]);
  assert.deepEqual(log.at(-1) && [log.at(-1)!.action, log.at(-1)!.operator, log.at(-1)!.mid], ["matter_restore", "op_0001", mid]);
  const h = await call(base, "GET", `/v1/relay/matters/${mid}/segments/0`, cred("devV", "u-viewer"));
  assert.deepEqual([h.status, h.json.items.length, h.json.controller], [200, 2, "u-editor"], "段原样恢复");
  assert.equal(s.purgeDeleted(clock + 30 * DAY), 0, "撤销之后不会再被清除");
  assert.equal((await del(base, mid, cred("devE", "u-editor"))).json.error, "delete_cooldown", "撤销后 7 天内不能再删");
  assert.equal((await writeSeg(base, mid, cred("devV", "u-viewer"), readers)).status, 200, "恢复后照常写");
});

test("SR-2：在职负责人换电脑（旧电脑吊销、新电脑没在该事项登记过段、不在离开名单里）——同事接手 409，负责人新电脑照常删除", async () => {
  reset();
  const { s, base } = await start();
  const mid = newMid();
  const readers = ["devA1", "devA2", "devE"];
  assert.equal((await writeSeg(base, mid, cred("devA1", "u-owner"), readers)).status, 200);
  assert.equal((await writeSeg(base, mid, cred("devE", "u-editor"), readers)).status, 200);
  revoked.add("devA1");
  const c = await claim(base, mid, cred("devE", "u-editor"));
  assert.deepEqual([c.status, c.json.error], [409, "controller_active"]);
  assert.equal(s.tenant("t1")!.controller(mid), "u-owner");
  assert.equal((await del(base, mid, cred("devE", "u-editor"))).json.error, "not_controller");
  const d = await del(base, mid, cred("devA2", "u-owner"));
  assert.deepEqual([d.status, d.json.deleted], [200, true], "负责人的新电脑照常删除");
});

test("SR-3：中继上没有该事项（从没登记过、或刚被运营重置）时删除也写墓碑，之后同事的待发段 410，事项不会被重新建起来", async () => {
  reset();
  const { s, base } = await start();
  const mid = newMid();
  const d = await del(base, mid, cred("devA", "u-owner"));
  assert.deepEqual([d.status, d.json.deleted, d.json.existed, d.json.registered], [200, true, false, false]);
  const w = await writeSeg(base, mid, cred("devE", "u-editor"), ["devA", "devE"]);
  assert.deepEqual([w.status, w.json], [410, { error: "matter_deleted", statement: STMT(mid, "devA") }]);
  assert.equal(s.tenant("t1")!.controller(mid), null);
  assert.deepEqual(s.tenant("t1")!.deleted, [mid]);
  // 重置后（中继上不在了）再删：同样写墓碑
  const m2 = newMid();
  assert.equal((await writeSeg(base, m2, cred("devA", "u-owner"), ["devA", "devE"])).status, 200);
  assert.equal((await opsReset(base, m2)).status, 200);
  assert.equal((await del(base, m2, cred("devA", "u-owner"))).json.registered, false);
  assert.equal((await writeSeg(base, m2, cred("devE", "u-editor"), ["devA", "devE"])).status, 410, "重置后全量重发也不能重新建起来");
  // 原样重试回成功；别人 410
  assert.equal((await del(base, mid, cred("devA", "u-owner"))).json.existed, true);
  assert.equal((await del(base, mid, cred("devE", "u-editor"))).status, 410);
});

test("SR-4：越权负例照旧——别的租户接手 404、删除只在它自己的租户里留墓碑（本所不受影响）、非读者 403、非控制成员 403、控制成员仍在用不能接手、已吊销席位 401、重放幂等、别人 410、删除后接手 410", async () => {
  reset();
  const { s, base } = await start();
  const mid = newMid();
  const A = () => cred("devA", "u-owner");
  const E = () => cred("devE", "u-editor");
  const X = issueSeatToken({ tid: "t2", uid: "u-owner", sid: "s-x", dev: "devA", kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, clock);
  const N = cred("devN", "u-nobody");
  assert.equal((await writeSeg(base, mid, A(), ["devA", "devE"])).status, 200);
  assert.equal((await writeSeg(base, mid, E(), ["devA", "devE"])).status, 200);
  assert.equal((await claim(base, mid, X)).status, 404);
  const xd = await del(base, mid, X);
  assert.deepEqual([xd.status, xd.json.registered], [200, false], "别的租户的凭据只在它自己的租户里写墓碑");
  assert.equal(s.tenant("t2")!.controller(mid), null);
  assert.deepEqual(s.tenant("t1")!.deleted, [], "本所的事项不受影响");
  assert.equal((await call(base, "GET", `/v1/relay/matters/${mid}/segments/0`, E())).status, 200);
  assert.equal((await del(base, mid, N)).status, 403);
  assert.equal((await claim(base, mid, N)).status, 403);
  assert.deepEqual((await del(base, mid, E())).json, { error: "not_controller", controller: "u-owner" });
  assert.equal((await claim(base, mid, E())).json.error, "controller_active");
  revokedSeats.add("s-devA");
  assert.equal((await del(base, mid, A())).json.error, "credential_revoked");
  revokedSeats.clear();
  assert.deepEqual(s.tenant("t1")!.controlOf(mid), { via: "first", at: new Date(T0).toISOString() });
  assert.equal((await del(base, mid, A())).status, 200);
  assert.equal((await del(base, mid, A())).json.existed, true);
  assert.equal((await del(base, mid, E())).status, 410);
  departed.add("t1/u-owner");
  assert.deepEqual(await claim(base, mid, E()), { status: 410, json: { error: "matter_deleted", statement: STMT(mid, "devA") } }, "删除后接手 410（原来是 404）");
});

/** 1.8.0（e885a24f）原样的中继代码：仓库里没有这一提交（浅克隆）时跳过。 */
function relay180(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  try {
    const src = execFileSync("git", ["show", "e885a24f:platform/services/relay-api/src/index.ts"], { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    // 放在包目录里（不在 src / test 下，类型检查与用例收集都不碰），裸包名照常从上层 node_modules 解析
    const dir = join(here, "..", `.relay180-${randomBytes(4).toString("hex")}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.ts"), src);
    return dir;
  } catch {
    return null;
  }
}

test("SR-RB（D-330 第 6 条）：只回滚中继代码到 1.8.0——软删除期内与清除后，该律所都照常可用；清除后 1.8.0 把事项当作没有、可重新登记；再升级回来墓碑照旧生效", async (t) => {
  reset();
  const oldDir = relay180();
  if (!oldDir) return t.skip("仓库里没有 e885a24f（浅克隆）：跳过真实 1.8.0 回滚实测");
  try {
    const Old = (await import(join(oldDir, "index.ts"))) as { createRelayApi: typeof createRelayApi };
    const dir = mkdtempSync(join(tmpdir(), "kwl-b74sr-rb-"));
    let cur = await start(dir);
    const m1 = newMid();
    const m2 = newMid();
    const readers = ["devA", "devB"];
    assert.equal((await writeSeg(cur.base, m1, cred("devA", "u-a"), readers)).status, 200);
    assert.equal((await writeSeg(cur.base, m2, cred("devA", "u-a"), readers)).status, 200);
    assert.equal((await writeSeg(cur.base, m1, cred("devB", "u-b"), readers)).status, 200);
    assert.equal((await del(cur.base, m1, cred("devA", "u-a"))).status, 200);
    await stop(cur.s);
    const startOld = async () => {
      const o = Old.createRelayApi({ dir, keys, feed, now: () => clock } as Parameters<typeof createRelayApi>[0]);
      servers.push(o);
      await new Promise<void>((r) => o.listen(0, "127.0.0.1", () => r()));
      return { o, base: `http://127.0.0.1:${(o.address() as AddressInfo).port}` };
    };
    // ① 软删除期内回滚：1.8.0 不读墓碑文件——律所照常可用（不 503），被删的事项在 7 天内按原样可见
    let old = await startOld();
    assert.equal((await writeSeg(old.base, m2, cred("devB", "u-b"), readers)).status, 200, "其他事项照常写");
    assert.equal((await call(old.base, "GET", `/v1/relay/matters/${m1}/segments/0`, cred("devB", "u-b"))).status, 200, "1.8.0 下软删除期内的事项按原样可见（写进回滚说明）");
    await stop(old.o);
    // 升级回来：墓碑照旧生效；到期清除
    cur = await start(dir);
    assert.equal((await call(cur.base, "GET", `/v1/relay/matters/${m1}/segments/0`, cred("devB", "u-b"))).status, 410);
    assert.equal(cur.s.purgeDeleted(clock + RELAY_DELETE_GRACE_MS), 1);
    await stop(cur.s);
    const journal = readFileSync(join(dir, "t", "t1", "journal.jsonl"), "utf8");
    assert.ok(journal.includes(RELAY_GAP_MID) && !journal.includes(m1), "清除后登记日志里只有占位");
    // ② 清除后回滚：1.8.0 读得回占位登记（律所照常可用）；被删的事项“没有”，可被重新登记
    old = await startOld();
    assert.equal((await writeSeg(old.base, m2, cred("devB", "u-b"), readers)).status, 200, "清除后回滚：律所照常可用（不整体 503）");
    assert.equal((await call(old.base, "GET", `/v1/relay/matters/${m1}/segments/0`, cred("devB", "u-b"))).json.error, "matter_unknown");
    assert.equal((await writeSeg(old.base, m1, cred("devB", "u-b"), readers)).status, 200, "1.8.0 下被删的事项可被重新登记（写进回滚说明）");
    await stop(old.o);
    // ③ 再升级回来：墓碑照旧生效（回滚期间重新登记的内容随之清掉），其他事项照常
    cur = await start(dir);
    assert.equal((await call(cur.base, "GET", `/v1/relay/matters/${m1}/segments/0`, cred("devB", "u-b"))).status, 410);
    assert.equal((await writeSeg(cur.base, m1, cred("devB", "u-b"), readers)).status, 410);
    const h2 = await call(cur.base, "GET", `/v1/relay/matters/${m2}/segments/0`, cred("devB", "u-b"));
    assert.deepEqual([h2.status, h2.json.items.length], [200, 3]);
    assert.equal(readFileSync(join(dir, "t", "t1", "journal.jsonl"), "utf8").includes(m1), false, "回滚期间重新登记的行也压缩成占位");
  } finally {
    rmSync(oldDir, { recursive: true, force: true });
  }
});

/**
 * V55 C4（根治 D-330）、G0⑨：中继按签名成员链核对写入者，团队事项的删除须有风控确认。全部经真实 HTTP、真实签名的成员事件与中继凭据。
 * 名称与编号均为虚构。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import { devOpsRoster, fileOpsGuard } from "@zr-legal/ops-auth/testing";
import type { ConfirmedMatterAction, FeedDevice, RelayDeletedEvent, RelayOpAsk } from "@zr-legal/firm-trust";
import { createRelayApi, type RelayAccessRecord, type RelayOpAnswer } from "../src/index.ts";
import { firm, type Dev } from "./fixtures/chain-fixture.ts";

const { privateKey, publicKey } = devSeatKeyPair();
const keys = new Map([["k1", publicKey]]);
const T0 = Date.parse("2026-12-15T02:00:00.000Z");
let clock = T0;
const OPS = devOpsRoster([{ id: "op_0001", perms: ["relay.reset", "tenant.purge"] }], { issuedAt: T0 });
const servers: ReturnType<typeof createRelayApi>[] = [];
after(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const cred = (d: Dev, tid: string) => issueSeatToken({ tid, uid: d.uid, sid: `s-${d.id}`, dev: d.id, kid: "k1", aud: ["relay"] }, privateKey, 6 * 3600, clock);

/** 一家团队（或个人工作室）+ 一个中继实例；订阅状态可改。 */
async function world(o: { team?: boolean; noControl?: boolean; dir?: string; log?: RelayAccessRecord[]; tid?: string } = {}) {
  const tid = o.tid ?? "ten_zhihe";
  const f = firm(tid);
  const st = { fresh: true, known: true, team: o.team ?? true, required: false, listed: new Map<string, FeedDevice>(), revoked: new Map<string, string>(), departed: new Set<string>(), confirm: new Map<string, ConfirmedMatterAction>(), asks: [] as RelayOpAsk[], reports: [] as RelayDeletedEvent[], up: true, onAsk: null as null | (() => Promise<void>), answer: (_q: RelayOpAsk): RelayOpAnswer => ({ ok: true, confirmation_id: "rop_0000000000000001" }), refreshes: 0, onRefresh: null as null | (() => void) };
  const feed = {
    revokedDevice: (t: string, d: string) => t === tid && st.revoked.has(d),
    revokedSeat: () => false,
    shareRelayAllowed: () => true,
    fresh: () => st.fresh,
    departedMember: (t: string, u: string) => st.fresh && t === tid && st.departed.has(u),
    governanceKnown: () => st.known,
    teamTenant: (t: string) => t === tid && st.team,
    firmRoot: (t: string) => (t === tid && st.team ? f.root.publicKeyPem : null),
    feedDevice: (t: string, d: string) => (t === tid && st.listed.has(d) ? { ...st.listed.get(d)!, revoked_at: st.revoked.get(d) ?? null } : null),
    deviceListed: (t: string, d: string, uid: string, pub: string) => t === tid && st.listed.get(d)?.uid === uid && st.listed.get(d)?.sign_pub === pub,
    keyRetiredAt: (t: string, d: string) => (t === tid ? ((st as { retired?: Map<string, string> }).retired?.get(d) ?? null) : null),
    deleteConfirmation: (t: string, mid: string, now: number) => {
      const c = st.fresh && t === tid ? st.confirm.get(mid) : undefined;
      return c && Date.parse(c.expires_at) > now ? c : null;
    },
    memberChainRequired: () => st.required,
    refresh: async () => {
      st.refreshes += 1;
      st.onRefresh?.();
    },
  };
  /** 控制面的两个服务间接口（规则本身在控制面用例里测；真实两端合测见 v55-relay-control.test.ts）。 */
  const control = {
    authorize: async (q: RelayOpAsk): Promise<RelayOpAnswer> => {
      if (!st.up) throw new Error("连不上");
      st.asks.push(q);
      await st.onAsk?.();
      return st.answer(q);
    },
    report: async (evs: RelayDeletedEvent[]) => {
      if (!st.up) throw new Error("连不上");
      st.reports.push(...evs);
      return true;
    },
  };
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "kwl-v55chain-"));
  const open = async () => {
    const s = createRelayApi({ dir, keys, feed, ...(o.noControl ? {} : { control }), reportEveryMs: 40, now: () => clock, waitMs: 300, accessLog: (r) => o.log?.push(r), opsGuard: fileOpsGuard({ dir: mkdtempSync(join(tmpdir(), "kwl-v55chain-ops-")), audience: "relay", roster: OPS.roster, rosterKeys: OPS.rosterKeys, now: () => clock }) });
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    return { s, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
  };
  let cur = await open();
  const join_ = (uid: string, id?: string): Dev => {
    const d = f.device(uid, id);
    st.listed.set(d.id, { tid, device_id: d.id, uid, sign_pub: d.cert.signPublicKeyPem, issuer: "firm_root" });
    return d;
  };
  const call = async (d: Dev, method: string, path: string, body?: unknown, asTid = tid) => {
    const bin = Buffer.isBuffer(body);
    const r = await fetch(`${cur.base}${path}`, { method, headers: { authorization: `Bearer ${cred(d, asTid)}`, ...(body !== undefined && !bin ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: bin ? new Uint8Array(body as Buffer) : JSON.stringify(body) } : {}) });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  /** 登记一段（查缺、传块、登记）：返回第一个不成功的回复或登记的回复。 */
  const seg = async (d: Dev, mid: string, readers: Dev[], x: { epoch?: number; heads?: string[] } = {}) => {
    const buf = randomBytes(64);
    const up = await call(d, "PUT", `/v1/relay/matters/${mid}/chunks/${sha(buf)}`, buf);
    if (up.status !== 200) return up;
    return call(d, "POST", `/v1/relay/matters/${mid}/segments`, { segment_id: `seg_${d.id}_${clock.toString(36)}_${randomBytes(4).toString("hex")}`, sha256: sha(buf), size: 64, chunks: [sha(buf)], blob_chunks: [], epoch: x.epoch ?? 1, readers: readers.map((r) => r.id), ...(x.heads ? { chain_heads: x.heads } : {}) });
  };
  const push = (d: Dev, mid: string, rows: unknown[]) => call(d, "POST", `/v1/relay/matters/${mid}/chain`, { rows });
  const confirm = (mid: string, by: string, at = clock) => st.confirm.set(mid, { id: "mcf_0000000000000001", action: "delete", matter_id: mid, requested_by: "usr_lead", owners: ["usr_lead"], confirmed_by: by, confirmed_at: new Date(at).toISOString(), expires_at: new Date(at + 14 * 86400_000).toISOString() });
  const reopen = async () => {
    cur.s.closeAllConnections();
    await new Promise<void>((r) => cur.s.close(() => r()));
    servers.splice(servers.indexOf(cur.s), 1);
    cur = await open();
  };
  const ops = async (path: string) => {
    const r = await fetch(`${cur.base}${path}`, { method: "DELETE", headers: OPS.sign("op_0001", "relay", { method: "DELETE", path }, clock) });
    return { status: r.status, json: (await r.json()) as any };
  };
  return { tid, f, st, dir, join: join_, call, seg, push, confirm, reopen, ops, get s() { return cur.s; } };
}
const newMid = () => `mat_${randomUUID()}`;
const codeOf = (r: { status: number; json: any }) => [r.status, r.json?.error];

/** 负责人 lead + 编辑 ed + 只读 view + 局外人 out，都已是读者；链已交。 */
async function teamMatter(o: Parameters<typeof world>[0] = {}) {
  const w = await world(o);
  const [lead, ed, view, out, risk] = [w.join("usr_lead"), w.join("usr_ed"), w.join("usr_view"), w.join("usr_out"), w.join("usr_risk")];
  const mid = newMid();
  const ch = w.f.chain(mid);
  const g = ch.genesis(lead);
  const a = ch.member(lead, "usr_ed", "editor", [g]);
  const b = ch.member(lead, "usr_view", "viewer", [a]);
  assert.equal((await w.seg(lead, mid, [lead, ed, view, out])).status, 200);
  return { w, mid, ch, lead, ed, view, out, risk, heads: [b], g };
}

test("C4：交链后只有在册且可写的成员写得进——局外人、只读者、被移出者一律拒；读取不受影响", async () => {
  const { w, mid, ch, lead, ed, view, out, heads } = await teamMatter();
  // 交链之前（旧客户端）：照旧规则收，并计数
  assert.equal((await w.seg(out, mid, [out])).status, 200);
  assert.equal(w.s.metrics().legacy_writes, 2);
  const p = await w.push(ed, mid, ch.rows); // 同事代交：起点是现任控制成员签的
  assert.deepEqual([p.status, p.json.established, p.json.stored, p.json.role, p.json.heads], [200, true, 3, "editor", heads]);
  assert.equal((await w.push(ed, mid, ch.rows)).json.duplicate, 3, "重复交幂等");
  assert.equal((await w.seg(ed, mid, [ed])).status, 200, "编辑照常写（旧客户端不带 chain_heads 也一样）");
  const no = await w.seg(out, mid, [out]);
  assert.deepEqual([...codeOf(no), no.json.heads], [403, "not_matter_member", heads]);
  assert.deepEqual(codeOf(await w.seg(view, mid, [view])), [403, "matter_role_readonly"]);
  // 登记接口本身也核（不只是传块）：拿已有的块直接登记
  const cid = w.s.tenant(w.tid)!.entries[0]!.chunks[0]!;
  const sneak = { segment_id: `seg_${out.id}_${clock.toString(36)}_0000000a`, sha256: cid, size: 64, chunks: [cid], blob_chunks: [], epoch: 1, readers: [out.id] };
  assert.deepEqual(codeOf(await w.call(out, "POST", `/v1/relay/matters/${mid}/segments`, sneak)), [403, "not_matter_member"]);
  assert.deepEqual(codeOf(await w.call(view, "POST", `/v1/relay/matters/${mid}/have`, { cids: [cid] })), [403, "matter_role_readonly"]);
  assert.equal((await w.call(view, "GET", `/v1/relay/matters/${mid}/segments/0`)).status, 200, "只读成员照常取");
  // 移出编辑：链一到就写不进
  const rm = ch.member(lead, "usr_ed", null, heads);
  assert.equal((await w.push(lead, mid, ch.rows)).json.stored, 1);
  assert.deepEqual(codeOf(await w.seg(ed, mid, [ed])), [403, "not_matter_member"]);
  // 被移出者自己签一条把自己加回来：不存、不生效
  ch.member(ed, "usr_ed", "owner", [rm]);
  const forged = await w.push(view, mid, ch.rows);
  assert.deepEqual([forged.status, forged.json.stored, forged.json.rejected[0].why], [200, 0, "author_not_owner"]);
  assert.deepEqual(codeOf(await w.seg(ed, mid, [ed])), [403, "not_matter_member"]);
  assert.ok(w.s.metrics().chain_denied.not_matter_member! >= 4);
});

test("C4：不能编一条链把别人关在外面——起点不是现任控制成员签的、由别的读者交来即拒；别家的根、没登记的设备、改过的签名都不算", async () => {
  const { w, mid, ch, lead, ed } = await teamMatter();
  const fake = w.f.chain(mid);
  fake.genesis(ed, ["usr_ed", "usr_lead"]); // 把控制成员写成共同负责人也不行
  assert.deepEqual(codeOf(await w.push(ed, mid, fake.rows)), [409, "chain_root_unproven"]);
  assert.equal((await w.call(ed, "GET", `/v1/relay/matters/${mid}/chain`)).json.established, false);
  // 别家律所的根签的证书
  const other = firm(w.tid);
  const oc = other.chain(mid);
  oc.genesis(other.device("usr_lead", lead.id));
  assert.deepEqual(codeOf(await w.push(lead, mid, oc.rows)), [409, "chain_root_unproven"]);
  // 持根私钥的人私下签一张冒充负责人的证书（没进设备目录）
  const ghost = w.f.device("usr_lead", "dev_ghost");
  const gc = w.f.chain(mid);
  gc.genesis(ghost);
  assert.deepEqual(codeOf(await w.push(lead, mid, gc.rows)), [409, "chain_root_unproven"]);
  // 真链里夹一条改过签名的：只丢那一条
  const rows = ch.rows.map((r, i) => (i === 2 ? { ...r, sig: ch.rows[1]!.sig } : r));
  const p = await w.push(lead, mid, rows);
  assert.deepEqual([p.status, p.json.stored, p.json.rejected], [200, 2, [{ event_id: ch.rows[2]!.event_id, why: "signature" }]]);
  // 起点不换
  assert.deepEqual(codeOf(await w.push(ed, mid, fake.rows)), [409, "chain_root_conflict"]);
  // 形状不对、太多
  assert.equal((await w.push(lead, mid, [])).status, 400);
  assert.equal((await w.push(lead, mid, Array.from({ length: 501 }, () => ch.rows[0]))).status, 400);
  assert.equal((await w.call(lead, "POST", `/v1/relay/matters/${mid}/chain`, { rows: ch.rows, tid: "ten_x" })).status, 400);
});

test("C4：作者的电脑刚登记、订阅还没到时先取一次新订阅再判；个人工作室不适用", async () => {
  const { w, mid, ch, lead, ed, heads } = await teamMatter();
  const row = w.st.listed.get(lead.id)!;
  w.st.listed.delete(lead.id);
  w.st.onRefresh = () => void w.st.listed.set(lead.id, row);
  assert.equal((await w.push(lead, mid, ch.rows)).json.heads[0], heads[0]);
  assert.equal(w.st.refreshes, 1);
  void ed;
  const solo = await world({ team: false });
  const me = solo.join("usr_solo");
  const m2 = newMid();
  const c2 = solo.f.chain(m2);
  c2.genesis(me);
  assert.equal((await solo.seg(me, m2, [me])).status, 200);
  assert.deepEqual(codeOf(await solo.push(me, m2, c2.rows)), [409, "chain_not_applicable"]);
  assert.equal((await solo.seg(me, m2, [me])).status, 200, "个人工作室照旧");
  assert.equal(solo.s.metrics().legacy_writes, 0, "个人工作室不计入旧规则写入");
});

test("C4：没有链的事项——缺省照旧规则；管理员要求必须有链后 409 member_chain_required，交链后恢复", async () => {
  const { w, mid, ch, lead, ed } = await teamMatter();
  w.st.required = true;
  assert.deepEqual(codeOf(await w.seg(ed, mid, [ed])), [409, "member_chain_required"]);
  assert.equal((await w.push(lead, mid, ch.rows)).status, 200);
  assert.equal((await w.seg(ed, mid, [ed])).status, 200);
  // 新事项：先交链（提交者是链上负责人）再登记；不是负责人的不能替没登记过的事项立链
  const m2 = newMid();
  const c2 = w.f.chain(m2);
  const g2 = c2.genesis(lead);
  c2.member(lead, "usr_ed", "editor", [g2]);
  assert.deepEqual(codeOf(await w.push(ed, m2, c2.rows)), [409, "chain_root_unproven"]);
  assert.equal((await w.push(lead, m2, c2.rows)).json.role, "owner");
  assert.equal((await w.seg(lead, m2, [lead, ed])).status, 200);
});

test("C4：客户端带上本机链头——中继没见过的先要他补交链；补交后同一段照收", async () => {
  const { w, mid, ch, lead, ed, heads } = await teamMatter();
  await w.push(lead, mid, ch.rows);
  const next = ch.member(lead, "usr_ed", "reviewer", heads);
  const r = await w.seg(ed, mid, [ed], { heads: [next] });
  assert.deepEqual([...codeOf(r), r.json.heads], [409, "member_chain_behind", heads]);
  await w.push(ed, mid, ch.rows);
  assert.equal((await w.seg(ed, mid, [ed], { heads: [next] })).status, 200);
  assert.equal((await w.call(ed, "POST", `/v1/relay/matters/${mid}/segments`, { chain_heads: ["x"] })).json.error, "chain_heads_invalid");
});

test("C4：提升纪元、移交、接手都须是链上负责人；控制成员在链上被降级后，别的负责人可以接手，且他的段不能再加读者", async () => {
  const { w, mid, ch, lead, ed, view, out, heads } = await teamMatter();
  const bob = w.join("usr_bob");
  const up = ch.member(lead, "usr_bob", "owner", heads);
  await w.push(lead, mid, ch.rows);
  assert.equal((await w.seg(lead, mid, [lead, ed, view, out, bob])).status, 200);
  assert.equal((await w.seg(bob, mid, [bob])).status, 200);
  assert.equal((await w.seg(ed, mid, [ed])).status, 200);
  // 移交给链上不是负责人的：拒
  assert.deepEqual(codeOf(await w.call(lead, "POST", `/v1/relay/matters/${mid}/control`, { to: "usr_ed" })), [409, "member_chain_behind"]);
  // 控制成员还在册时接手：照旧不行
  assert.deepEqual(codeOf(await w.call(bob, "POST", `/v1/relay/matters/${mid}/control/claim`, {})), [409, "controller_active"]);
  assert.deepEqual(codeOf(await w.call(ed, "POST", `/v1/relay/matters/${mid}/control/claim`, {})), [403, "matter_owner_required"]);
  // bob 在链上把 lead 降为编辑
  ch.member(bob, "usr_lead", "editor", [up]);
  await w.push(bob, mid, ch.rows);
  const bad = await w.seg(lead, mid, [lead, bob], { epoch: 2 });
  assert.deepEqual(codeOf(bad), [403, "matter_owner_required"], "不再是负责人：不能提升纪元");
  const late = w.join("usr_late");
  assert.equal((await w.seg(lead, mid, [lead, late])).status, 200, "还是编辑，写入照收");
  assert.deepEqual(codeOf(await w.call(late, "GET", `/v1/relay/matters/${mid}/segments/0`)), [403, "not_reader"], "但加不了读者");
  assert.deepEqual(codeOf(await w.call(lead, "POST", `/v1/relay/matters/${mid}/control`, { to: "usr_bob" })), [403, "matter_owner_required"]);
  const claim = await w.call(bob, "POST", `/v1/relay/matters/${mid}/control/claim`, {});
  assert.deepEqual([claim.status, claim.json.controller], [200, "usr_bob"]);
  assert.equal((await w.seg(bob, mid, [bob, ed], { epoch: 2 })).status, 200);
});

test("C4：离开团队的人不等链上移出，先按不在册；待轮换清单列出他，轮换后自动消失；订阅不新鲜 503", async () => {
  const { w, mid, ch, lead, ed, view, out } = await teamMatter();
  await w.push(lead, mid, ch.rows);
  w.st.departed.add("usr_ed");
  assert.deepEqual(codeOf(await w.seg(ed, mid, [ed])), [403, "not_matter_member"]);
  w.st.revoked.set(ed.id, new Date(clock).toISOString());
  const need = await w.call(lead, "GET", "/v1/relay/rekey-needed");
  assert.deepEqual(need.json.matters, [{ matter_id: mid, members: ["usr_ed", "usr_out"], devices: [ed.id, out.id].sort(), epoch: 1 }]);
  assert.equal((await w.seg(lead, mid, [lead, view], { epoch: 2 })).status, 200);
  assert.deepEqual((await w.call(lead, "GET", "/v1/relay/rekey-needed")).json.matters, []);
  assert.deepEqual((await w.call(out, "GET", "/v1/relay/rekey-needed")).json.matters, [], "不是读者的看不到");
  w.st.fresh = false;
  assert.deepEqual(codeOf(await w.call(lead, "GET", "/v1/relay/rekey-needed")), [503, "feed_stale"]);
});

test("C4：作者的电脑已吊销、还没人接续，会把现在的读者关在外面——先不建链（409 chain_unvouched）；负责人写出吊销标记后重交即成", async () => {
  const w = await world();
  const [lead, ed] = [w.join("usr_lead"), w.join("usr_ed")];
  const old = w.join("usr_lead", "dev_lead_old");
  const mid = newMid();
  const ch = w.f.chain(mid);
  const g = ch.genesis(lead);
  const a = ch.member(old, "usr_ed", "editor", [g]);
  assert.equal((await w.seg(lead, mid, [lead, ed, old])).status, 200);
  w.st.revoked.set(old.id, new Date(clock - 3600_000).toISOString());
  assert.deepEqual(codeOf(await w.push(lead, mid, ch.rows)), [409, "chain_unvouched"]);
  assert.equal((await w.seg(ed, mid, [ed])).status, 200, "没建链：照旧规则");
  ch.mark(lead, old.id, [a]);
  assert.equal((await w.push(lead, mid, ch.rows)).status, 200);
  assert.equal((await w.seg(ed, mid, [ed])).status, 200);
});

test("C4：重启读回链照旧生效；运营按事项重置不清链（局外人不能趁机重新登记）；链有问题时先重置再清链；文件被改过则这家律所不可用", async () => {
  const log: RelayAccessRecord[] = [];
  const { w, mid, ch, lead, ed, out } = await teamMatter({ log });
  await w.push(lead, mid, ch.rows);
  await w.reopen();
  assert.deepEqual(codeOf(await w.seg(out, mid, [out])), [403, "not_matter_member"]);
  assert.equal((await w.seg(ed, mid, [ed])).status, 200);
  assert.deepEqual(codeOf(await w.ops(`/v1/relay/ops/tenants/${w.tid}/matters/${mid}/chain`)), [409, "matter_registered"]);
  assert.equal((await w.ops(`/v1/relay/ops/tenants/${w.tid}/matters/${mid}`)).status, 200);
  assert.deepEqual(codeOf(await w.seg(out, mid, [out])), [403, "not_matter_member"]);
  assert.equal((await w.ops(`/v1/relay/ops/tenants/${w.tid}/matters/${mid}/chain`)).status, 200);
  assert.deepEqual(codeOf(await w.ops(`/v1/relay/ops/tenants/${w.tid}/matters/${mid}/chain`)), [404, "chain_unknown"]);
  assert.equal((await w.call(lead, "GET", `/v1/relay/matters/${mid}/chain`)).status, 403);
  assert.deepEqual(log.map((x) => x.action), ["chain_established", "matter_reset", "chain_cleared"]);
  assert.equal((await w.push(lead, mid, ch.rows)).status, 200);
  const file = join(w.dir, "t", w.tid, "c", `${mid}.jsonl`);
  const text = readFileSync(file, "utf8");
  assert.ok(!/事项|客户/.test(text), "存的只有编号与摘要");
  writeFileSync(file, text.replace("usr_ed", "usr_xx"));
  await w.reopen();
  assert.deepEqual(codeOf(await w.seg(lead, mid, [lead])), [503, "tenant_unavailable"]);
});

test("C4 跨租户：别家的凭据拿同一个事项编号，既看不到也碰不到这条链", async () => {
  const { w, mid, ch, lead } = await teamMatter();
  await w.push(lead, mid, ch.rows);
  const spy: Dev = { ...lead, id: "dev_spy", uid: "usr_spy" };
  assert.deepEqual(codeOf(await w.call(spy, "GET", `/v1/relay/matters/${mid}/chain`, undefined, "ten_other")), [403, "not_reader"]);
  assert.deepEqual(codeOf(await w.call(spy, "POST", `/v1/relay/matters/${mid}/chain`, { rows: ch.rows }, "ten_other")), [409, "chain_not_applicable"]);
  assert.deepEqual((await w.call(spy, "GET", "/v1/relay/rekey-needed", undefined, "ten_other")).json.matters, []);
});

test("G0⑨：团队事项的删除——没确认不删；确认人是删除者本人、是链上负责人都不算；风控确认后才删，审计记确认编号与确认人", async () => {
  const log: RelayAccessRecord[] = [];
  const { w, mid, ch, lead, ed, heads } = await teamMatter({ log });
  const del = (d: Dev, statement: string) => w.call(d, "DELETE", `/v1/relay/matters/${mid}`, { statement });
  const at = () => new Date(clock).toISOString();
  assert.deepEqual(codeOf(await del(lead, ch.statement(lead, heads, at()))), [409, "delete_confirmation_required"], "旧客户端：收到可重试的 409，不会删");
  w.confirm(mid, "usr_lead");
  assert.deepEqual(codeOf(await del(lead, ch.statement(lead, heads, at()))), [403, "delete_confirmer_is_author"]);
  w.confirm(mid, "usr_risk");
  assert.deepEqual(codeOf(await del(lead, ch.statement(lead, heads, at()))), [409, "member_chain_required"], "登记过、没有链：先交链");
  await w.push(lead, mid, ch.rows);
  // 确认人后来成了事项负责人（发起时报的名单里没有）：按链判
  const up = ch.member(lead, "usr_risk", "owner", heads);
  await w.push(lead, mid, ch.rows);
  assert.deepEqual(codeOf(await del(lead, ch.statement(lead, [up], at()))), [403, "delete_confirmer_is_owner"]);
  const down = ch.member(lead, "usr_risk", null, [up]);
  await w.push(lead, mid, ch.rows);
  // 声明不是在册负责人签的
  const bad = await del(lead, ch.statement(ed, [down], at()));
  assert.deepEqual([...codeOf(bad), bad.json.why], [403, "delete_author_not_owner", "author_not_owner"]);
  // 订阅不新鲜：不删
  w.st.fresh = false;
  assert.deepEqual(codeOf(await del(lead, ch.statement(lead, [down], at()))), [503, "feed_stale"]);
  w.st.fresh = true;
  // 旧控制面分不清是不是团队：不删
  w.st.known = false;
  assert.deepEqual(codeOf(await del(lead, ch.statement(lead, [down], at()))), [503, "feed_stale"]);
  w.st.known = true;
  // 确认过期
  w.confirm(mid, "usr_risk", clock - 15 * 86400_000);
  assert.deepEqual(codeOf(await del(lead, ch.statement(lead, [down], at()))), [409, "delete_confirmation_required"]);
  w.confirm(mid, "usr_risk");
  const ok = await del(lead, ch.statement(lead, [down], at()));
  assert.equal(ok.status, 200);
  const rec = log.find((x) => x.action === "matter_delete")!;
  assert.deepEqual([rec.member, rec.confirmation, rec.confirmed_by], ["usr_lead", "mcf_0000000000000001", "usr_risk"]);
  assert.equal((await del(lead, ch.statement(lead, [down], at()))).json.existed, true, "原样重试照旧成功");
  // 运营撤销删除后，撤销之前的那份确认不能再用
  clock += 1000;
  assert.equal((await w.ops(`/v1/relay/ops/tenants/${w.tid}/matters/${mid}`)).json.restored, true);
  clock += 8 * 86400_000;
  assert.deepEqual(codeOf(await del(lead, ch.statement(lead, [down], at()))), [409, "delete_confirmation_required"]);
  clock = T0;
});

test("G0⑨：个人工作室删除照旧，不要第二人；7 天到期清除时链文件一并删掉", async () => {
  const w = await world({ team: false });
  const me = w.join("usr_solo");
  const mid = newMid();
  const ch = w.f.chain(mid);
  const g = ch.genesis(me);
  await w.seg(me, mid, [me]);
  assert.equal((await w.call(me, "DELETE", `/v1/relay/matters/${mid}`, { statement: ch.statement(me, [g], new Date(clock).toISOString()) })).status, 200);
  const t = await teamMatter();
  await t.w.push(t.lead, t.mid, t.ch.rows);
  t.w.confirm(t.mid, "usr_risk");
  assert.equal((await t.w.call(t.lead, "DELETE", `/v1/relay/matters/${t.mid}`, { statement: t.ch.statement(t.lead, t.heads, new Date(clock).toISOString()) })).status, 200);
  assert.equal(t.w.s.purgeDeleted(clock + 8 * 86400_000), 1);
  assert.equal(t.w.s.metrics().chains, 0);
  assert.throws(() => readFileSync(join(t.w.dir, "t", t.w.tid, "c", `${t.mid}.jsonl`)));
});

test("C4：链上已移出的人，负责人还没轮换密钥也取不到——取新段、取历史、取块、看链头、待轮换清单都拒；链上从没有过的读者照旧能取", async () => {
  const { w, mid, ch, lead, ed, view, out, heads } = await teamMatter();
  await w.push(lead, mid, ch.rows);
  const cid = w.s.tenant(w.tid)!.entries[0]!.chunks[0]!;
  const reads = async (d: Dev) => [
    (await w.call(d, "GET", `/v1/relay/matters/${mid}/segments/0`)).status,
    (await fetchStatus(w, d, `/v1/relay/matters/${mid}/chunks/${cid}`)),
    (await w.call(d, "GET", `/v1/relay/matters/${mid}/chain`)).status,
    (await w.call(d, "GET", "/v1/relay/changes/0")).json.items.length,
  ];
  assert.deepEqual(await reads(ed), [200, 200, 200, 1]);
  ch.member(lead, "usr_ed", null, heads);
  await w.push(lead, mid, ch.rows);
  // 读者名单里还有他（没轮换），按链已拦；代码沿用 not_reader：旧客户端认得，按“被移出”停发、转只读
  assert.ok((await w.call(lead, "GET", "/v1/relay/rekey-needed")).json.matters[0].devices.includes(ed.id));
  assert.deepEqual(await reads(ed), [403, 403, 403, 0]);
  const h = await w.call(ed, "GET", `/v1/relay/matters/${mid}/segments/0`);
  assert.deepEqual([...codeOf(h), h.json.why], [403, "not_reader", "removed"]);
  assert.deepEqual((await w.call(ed, "GET", "/v1/relay/rekey-needed")).json.matters, []);
  assert.deepEqual(codeOf(await w.seg(ed, mid, [ed])), [403, "not_matter_member"], "写照旧回带链头的代码");
  assert.deepEqual(await reads(view), [200, 200, 200, 1], "只读成员不受影响");
  assert.equal((await reads(out))[0], 200, "链上从没有过的读者：链可能落后，不挡");
  // 重启后照旧
  await w.reopen();
  assert.deepEqual(await reads(ed), [403, 403, 403, 0]);
  // 又加回来：马上能取
  const rm = w.s && ch.rows.at(-1)!.event_id;
  ch.member(lead, "usr_ed", "editor", [rm]);
  await w.push(lead, mid, ch.rows);
  assert.deepEqual(await reads(ed), [200, 200, 200, 1]);
  // 离开团队的人：取不到，但用另一个代码（重新启用后能接着用）
  w.st.departed.add("usr_view");
  assert.deepEqual(codeOf(await w.call(view, "GET", `/v1/relay/matters/${mid}/segments/0`)), [403, "not_matter_member"]);
  w.st.departed.clear();
  assert.equal((await reads(view))[0], 200);
});
const fetchStatus = async (w: Awaited<ReturnType<typeof world>>, d: Dev, path: string) => (await w.call(d, "GET", path)).status;

/** 一条长链：创始人 boss 先加许多人，第 600 条之后才把 usr_lead 升为负责人；现任控制成员是 usr_lead。 */
async function longMatter(total: number, promote: number) {
  const w = await world();
  const [boss, lead, out, lead2] = [w.join("usr_boss"), w.join("usr_lead"), w.join("usr_out"), w.join("usr_lead", "dev_lead_2")];
  const mid = newMid();
  const ch = w.f.chain(mid);
  let p = ch.genesis(boss);
  for (let i = 1; i < total; i++) p = i === promote ? ch.member(boss, "usr_lead", "owner", [p]) : ch.member(boss, `usr_m${i % 30}`, i % 2 ? "editor" : "viewer", [p]);
  assert.equal((await w.seg(lead, mid, [lead, boss, out, lead2])).status, 200);
  return { w, mid, ch, lead, out, lead2 };
}

test("C4：一个事项 500 条以上成员事件、控制成员在第一批之后才成为负责人——分批首交，按整条链判定；没交完之前不生效", async () => {
  const { w, mid, ch, lead, out } = await longMatter(1101, 700);
  const part = (i: number) => ch.rows.slice(i * 500, (i + 1) * 500);
  const a = await w.push(lead, mid, part(0));
  assert.deepEqual([a.status, a.json.established, a.json.pending, a.json.stored], [200, false, 500, 0]);
  assert.equal(w.s.metrics().chains, 0);
  assert.equal((await w.seg(out, mid, [out])).status, 200, "没建立：照旧规则");
  assert.deepEqual(codeOf(await w.push(lead, mid, part(0).slice(0, 10))), [409, "chain_root_unproven"], "不满的一批就是最后一批：整条链看不出来即拒");
  assert.equal((await w.push(lead, mid, part(0))).json.pending, 500);
  assert.equal((await w.push(lead, mid, part(0))).json.pending, 500, "回复丢失后原样重发：不重复计");
  const b = await w.push(lead, mid, part(1));
  assert.deepEqual([b.status, b.json.established, b.json.stored], [200, true, 1000]);
  assert.deepEqual(codeOf(await w.seg(out, mid, [out])), [403, "not_matter_member"], "建立后按链");
  const c = await w.push(lead, mid, part(2));
  assert.deepEqual([c.json.established, c.json.stored, c.json.heads.length], [true, 101, 1]);
  await w.reopen();
  assert.equal((await w.call(lead, "GET", `/v1/relay/matters/${mid}/chain`)).json.count, 1101);
});

test("C4：分批首交的反例——别人自编的长链照拒；暂存只归交的那台电脑；中继重启、过时即作废，从头再交", async () => {
  const { w, mid, ch, lead, out, lead2 } = await longMatter(700, 600);
  // 局外人（也是读者）自编 700 条、自己当负责人：最后一批仍看不出现任控制成员，拒
  const fake = w.f.chain(mid);
  let p = fake.genesis(out);
  for (let i = 1; i < 700; i++) p = fake.member(out, `usr_m${i % 30}`, "editor", [p]);
  assert.equal((await w.push(out, mid, fake.rows.slice(0, 500))).json.established, false);
  assert.deepEqual(codeOf(await w.push(out, mid, fake.rows.slice(500))), [409, "chain_root_unproven"]);
  assert.equal(w.s.metrics().chains, 0);
  // 把“控制成员是负责人”也写进去：起点是他自己签、自己交的，仍不算
  const up = fake.member(out, "usr_lead", "owner", [p]);
  for (let i = 0, q = up; i < 5; i++) q = fake.member(out, `usr_m${i}`, "viewer", [q]);
  await w.push(out, mid, fake.rows.slice(0, 500));
  assert.deepEqual(codeOf(await w.push(out, mid, fake.rows.slice(500))), [409, "chain_root_unproven"]);
  // 交了一半换一台电脑接着交：前半不在它名下，拒
  await w.push(lead, mid, ch.rows.slice(0, 500));
  assert.deepEqual(codeOf(await w.push(lead2, mid, ch.rows.slice(500))), [409, "chain_root_unproven"]);
  const st = await w.push(lead, mid, ch.rows.slice(0, 500));
  assert.equal(st.json.pending, 500);
  // 中继重启：暂存没了
  await w.reopen();
  assert.deepEqual(codeOf(await w.push(lead, mid, ch.rows.slice(500))), [409, "chain_root_unproven"]);
  // 过时
  await w.push(lead, mid, ch.rows.slice(0, 500));
  clock += 11 * 60_000;
  assert.deepEqual(codeOf(await w.push(lead, mid, ch.rows.slice(500))), [409, "chain_root_unproven"]);
  clock = T0;
  await w.push(lead, mid, ch.rows.slice(0, 500));
  assert.equal((await w.push(lead, mid, ch.rows.slice(500))).json.established, true);
});

test("V55：删除执行后报给控制面——连不上先落盘，重启后补报；撤销了的删除不再报；个人工作室没有确认，不报", async () => {
  const { w, mid, ch, lead, heads } = await teamMatter();
  await w.push(lead, mid, ch.rows);
  w.confirm(mid, "usr_risk");
  w.st.up = false;
  const at = new Date(clock).toISOString();
  assert.equal((await w.call(lead, "DELETE", `/v1/relay/matters/${mid}`, { statement: ch.statement(lead, heads, at) })).status, 200, "控制面连不上不影响删除");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(w.st.reports.length, 0);
  await w.reopen();
  w.st.up = true;
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(w.st.reports, [{ kind: "matter_deleted", tid: w.tid, matter_id: mid, at, by: "usr_lead", confirmation_id: "mcf_0000000000000001" }], "补报一次，收下后不再报");
  // 另一个事项：没报上之前就被撤销
  const two = await teamMatter();
  await two.w.push(two.lead, two.mid, two.ch.rows);
  two.w.confirm(two.mid, "usr_risk");
  two.w.st.up = false;
  await two.w.call(two.lead, "DELETE", `/v1/relay/matters/${two.mid}`, { statement: two.ch.statement(two.lead, two.heads, at) });
  two.w.st.up = true;
  assert.equal((await two.w.ops(`/v1/relay/ops/tenants/${two.w.tid}/matters/${two.mid}`)).json.restored, true);
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(two.w.st.reports.length <= 1);
  const solo = await world({ team: false });
  const me = solo.join("usr_solo");
  const sm = newMid();
  const sc = solo.f.chain(sm);
  const g = sc.genesis(me);
  await solo.seg(me, sm, [me]);
  assert.equal((await solo.call(me, "DELETE", `/v1/relay/matters/${sm}`, { statement: sc.statement(me, [g], at) })).status, 200);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(solo.st.reports.length, 0);
});

test("V55：运营不能自己重置团队事项——先问控制面；被拒、问不到、没接控制面一律不动；状态变了不按旧回答做", async () => {
  const log: RelayAccessRecord[] = [];
  const { w, mid, ch, lead } = await teamMatter({ log });
  await w.push(lead, mid, ch.rows);
  const path = `/v1/relay/ops/tenants/${w.tid}/matters/${mid}`;
  w.st.answer = () => ({ ok: false, status: 409, code: "relay_op_confirmation_required", message: "先由律所确认" });
  assert.deepEqual(codeOf(await w.ops(path)), [409, "relay_op_confirmation_required"]);
  w.st.up = false;
  assert.deepEqual(codeOf(await w.ops(path)), [503, "control_plane_unavailable"]);
  w.st.up = true;
  assert.equal(w.s.tenant(w.tid)!.controller(mid), "usr_lead", "什么都没动");
  assert.equal(log.filter((x) => x.action === "matter_reset").length, 0);
  const asked = w.st.asks.at(-1)!;
  assert.deepEqual([asked.op, asked.matter_id, asked.operator, asked.not_by], ["matter_reset", mid, "op_0001", ["usr_lead"]], "把控制成员与链上负责人一并告诉控制面");
  // 回复丢失后重试：还是同一个 op_id；重置过之后是新的一次
  w.st.answer = () => ({ ok: true, confirmation_id: "rop_0000000000000001" });
  assert.equal((await w.ops(path)).status, 200);
  assert.equal(w.st.asks.at(-1)!.op_id, asked.op_id);
  assert.equal(log.find((x) => x.action === "matter_reset")!.confirmation, "rop_0000000000000001");
  await w.ops(path);
  assert.notEqual(w.st.asks.at(-1)!.op_id, asked.op_id);
  // 问的这会儿别人已经重置过：不再做第二次
  const n = log.filter((x) => x.action === "matter_reset").length;
  let second = null as { status: number; json: any } | null;
  w.st.onAsk = async () => {
    w.st.onAsk = null;
    second = await w.ops(path);
  };
  w.st.answer = () => ({ ok: true, confirmation_id: "rop_0000000000000001" });
  const first = await w.ops(path);
  assert.equal(second!.status, 200);
  assert.deepEqual(codeOf(first), [409, "matter_changed"]);
  assert.equal(log.filter((x) => x.action === "matter_reset").length, n + 1);
  // 整体删除同样先问
  w.st.answer = () => ({ ok: false, status: 409, code: "tenant_active" });
  assert.deepEqual(codeOf(await w.ops(`/v1/relay/ops/tenants/${w.tid}`)), [409, "tenant_active"]);
  assert.ok(w.s.tenant(w.tid));
  // 没接控制面：团队事项不动，个人工作室照旧
  const bare = await teamMatter({ noControl: true });
  assert.deepEqual(codeOf(await bare.w.ops(`/v1/relay/ops/tenants/${bare.w.tid}/matters/${bare.mid}`)), [409, "relay_op_confirmation_required"]);
  const solo = await world({ team: false, noControl: true });
  const me = solo.join("usr_solo");
  const sm = newMid();
  await solo.seg(me, sm, [me]);
  assert.equal((await solo.ops(`/v1/relay/ops/tenants/${solo.tid}/matters/${sm}`)).status, 200);
});

test("安全审查 P1-1：降级后的前负责人塞不满这条链——每人不生效的事件只收 50 条，现任负责人照旧加得了人、移得出人", async () => {
  const w = await world();
  const [boss, lead, out] = [w.join("usr_boss"), w.join("usr_lead"), w.join("usr_out")];
  const mid = newMid();
  const ch = w.f.chain(mid);
  const g = ch.genesis(boss);
  const a = ch.member(boss, "usr_lead", "owner", [g]);
  const b = ch.member(boss, "usr_out", "editor", [a]);
  assert.equal((await w.seg(boss, mid, [lead, boss, out])).status, 200);
  assert.equal((await w.push(boss, mid, ch.rows)).status, 200);
  const down = ch.member(lead, "usr_boss", "editor", [b]);
  assert.equal((await w.push(lead, mid, ch.rows)).status, 200);
  // 攻击：从降级之前的位置签出大量并发的成员事件
  const before = ch.rows.length;
  for (let i = 0; i < 300; i++) ch.member(boss, `usr_x${i}`, "editor", [b]);
  const flood = ch.rows.slice(before);
  const r = await w.push(boss, mid, flood);
  assert.equal(r.status, 200);
  assert.equal(r.json.stored, 50);
  assert.ok(r.json.rejected.some((x: any) => x.why === "author_quota"));
  assert.equal((await w.push(boss, mid, flood.slice(100))).json.stored, 0, "换一批再交也不多收");
  // 负责人照旧
  ch.rows.length = before;
  ch.member(lead, "usr_out", null, [down]);
  const ok = await w.push(lead, mid, ch.rows.slice(before));
  assert.deepEqual([ok.status, ok.json.stored], [200, 1]);
  assert.deepEqual(codeOf(await w.seg(out, mid, [out])), [403, "not_matter_member"]);
});

test("安全审查 P2-10：换过钥的电脑，旧钥签的新事件只在换钥后 30 天内收；建链时的历史不受限", async () => {
  const { w, mid, ch, lead, heads } = await teamMatter();
  const retired = new Map([[lead.id, new Date(clock - 40 * 86_400_000).toISOString()]]);
  (w.st as { retired?: Map<string, string> }).retired = retired;
  assert.equal((await w.push(lead, mid, ch.rows)).json.established, true, "首次建链：旧钥签的历史照收");
  const before = ch.rows.length;
  ch.member(lead, "usr_late", "editor", heads);
  const r = await w.push(lead, mid, ch.rows.slice(before));
  assert.deepEqual([r.json.stored, r.json.rejected[0].why], [0, "key_retired"]);
  retired.set(lead.id, new Date(clock - 5 * 86_400_000).toISOString());
  assert.equal((await w.push(lead, mid, ch.rows.slice(before))).json.stored, 1, "宽限期内照收");
});

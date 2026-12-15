/**
 * 第 76 批（控制台评分第一轮 P2-1 追查时发现）：成员的席位被收回后再分配，新记录覆盖旧记录，旧席位编号随之从
 * 网关订阅的吊销席位里掉出去——收回前签的旧席位令牌（最长 96 小时）在网关、检索又能用；再收回新席位时他仍能用 AI。
 * 现在：旧编号的令牌还可能有效时记入 retired_seats，照旧按吊销下发；早已过了令牌有效期的旧编号不再记（名单不无限长）。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { openEnvelope, publicKeyMap, type GatewayFeedBody } from "@zr-legal/firm-trust";
import { createControlPlane, devControlPlaneKeys, type ControlPlane } from "../src/index.ts";
import { devStaffOf, staffClient } from "./staff-fixture.ts";

const SECRET = "b76-seat-reassign-secret-0123456789";
let cp: ControlPlane;
let base = "";
const ops = staffClient(() => base);
before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys: devControlPlaneKeys(), serviceSecret: SECRET, devStaff: devStaffOf({ op_7651: ["sysadmin"] }) });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});
const ok = <T extends { status: number; text: string }>(r: T, what: string) => (assert.equal(r.status, 200, `${what}：${r.text}`), r);
async function revokedSeats(): Promise<string[]> {
  const r = await fetch(`${base}/v1/feed/gateway`, { headers: { authorization: `Bearer ${SECRET}` } });
  const feed = openEnvelope<GatewayFeedBody>(await r.json(), "kwl-gateway-feed", publicKeyMap(cp.publicKeys.envelope));
  assert.ok(feed.ok);
  return feed.body.revoked_seats;
}
async function member(tid: string, email: string) {
  ok(await ops("op_7651", "POST", "/v1/ops/tenants", { tid, name: `席位用例 ${tid}`, seats: 2, subscription_days: 365, edition: "team" }), "开通");
  return ok(await ops("op_7651", "POST", "/v1/ops/accounts", { tid, email, name: "席位律师", role: "admin" }), "建账号").json.account.aid as string;
}
const assign = async (tid: string, aid: string) => (ok(await ops("op_7651", "POST", `/v1/ops/tenants/${tid}/seats/${aid}/assign`), "分配席位").json.seat.sid as string);
const revoke = async (tid: string, sid: string) => ok(await ops("op_7651", "POST", `/v1/ops/tenants/${tid}/seats/${encodeURIComponent(sid)}/revoke`), "收回席位");

test("收回 → 再分配 → 再收回：两个旧席位编号都还在网关订阅的吊销席位里", async () => {
  const tid = "ten_b76seatre";
  const aid = await member(tid, "seat-re@b76.example");
  const s1 = await assign(tid, aid);
  await revoke(tid, s1);
  assert.ok((await revokedSeats()).includes(s1));
  const s2 = await assign(tid, aid);
  assert.notEqual(s2, s1, "每次分配换新编号");
  assert.ok((await revokedSeats()).includes(s1), "再分配后旧编号仍按吊销下发（修复前在这里掉出去）");
  await revoke(tid, s2);
  const rv = await revokedSeats();
  assert.ok(rv.includes(s1) && rv.includes(s2), JSON.stringify(rv));
  assert.deepEqual(cp.ops.tenant(tid)!.retired_seats, [s1]);
});

test("旧席位收回已超过席位令牌有效期（96 小时）再分配：旧编号不再记，名单不无限变长", async () => {
  const tid = "ten_b76seatold";
  const aid = await member(tid, "seat-old@b76.example");
  const s1 = await assign(tid, aid);
  await revoke(tid, s1);
  // 把收回时刻挪到 98 小时前（推进时钟会让人员会话过期）
  const rec = [...cp.ops.tenant(tid)!.seatsByUser.values()].find((x) => x.sid === s1)!;
  rec.revoked_at = new Date(Date.now() - 98 * 3600 * 1000).toISOString();
  await assign(tid, aid);
  assert.deepEqual(cp.ops.tenant(tid)!.retired_seats ?? [], [], "那时签的令牌都已过期，不必再下发");
});

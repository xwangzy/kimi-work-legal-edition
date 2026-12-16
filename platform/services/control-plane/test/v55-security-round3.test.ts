/**
 * V55 对抗式安全审查（12-16）的反向用例：恢复份额状态只认律所根签的、不收乱序的旧状态；自称桌面登录读不到本所管理信息；
 * 一台电脑刷不掉风控的严重通知；升级为团队后“新电脑先确认”不留着；往隔离里加人写明加了谁；别人先提的删除申请挡不住负责人。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { signBytes } from "@zr-legal/keys";
import { custodyBytes, type FirmGovernanceBody } from "@zr-legal/firm-trust";
import { err, world, PW, type Team } from "./v55-world.ts";

let x: Awaited<ReturnType<typeof world>>;
let T: Team;
let tA = "";
let tR = "";
const hex = (n = 32) => randomBytes(n / 2).toString("hex");
const mat = () => `mat_${hex(8)}-${hex(4)}-4${hex(4).slice(1)}-8${hex(4).slice(1)}-${hex(12)}`;
before(async () => {
  x = await world();
  T = await x.team("甲律师事务所", [["p", "周合伙", "partner"], ["r", "钱风控", "lawyer"], ["l", "陈律师", "lawyer"], ["l2", "方律师", "lawyer"]]);
  tA = await x.web(T.admin.email);
  await x.appoint(tA, await x.web(T.m.p!.email), T.m.r!.uid);
  tR = await x.web(T.m.r!.email);
});
after(() => x.stop());
const gov = async () => x.open<FirmGovernanceBody>((await T.m.l!.dev.call("GET", "/v1/firm-governance")).json, "kwl-firm-governance");

test("恢复份额状态：只认律所根签的；乱序到达的旧状态不收；别人改不了", async () => {
  const body = (state: "pending" | "settled", at: number, key = T.root.privateKeyPem) => ({ state, at: new Date(at).toISOString(), proof: signBytes(key, custodyBytes(state, new Date(at).toISOString())) });
  const send = (b: unknown, d = T.admin.dev) => d.call("POST", "/v1/escrow-custody", b);
  const t0 = x.now() - 60_000;
  assert.equal((await send(body("pending", t0))).status, 200);
  assert.equal((await gov()).escrow_custody, "pending");
  assert.equal((await send(body("settled", t0 + 2000))).status, 200);
  assert.equal((await gov()).escrow_custody, undefined);
  assert.equal((await send(body("pending", t0 + 1000))).json.stale, true, "退避重发的旧状态后到");
  assert.equal((await gov()).escrow_custody, undefined);
  const other = await x.solo("外人", "外人工作室");
  assert.deepEqual(err(await send(body("pending", t0 + 3000, other.root.privateKeyPem))), [403, "firm_root_required"]);
  assert.deepEqual(err(await send({ state: "pending", at: new Date(t0 + 3000).toISOString() })), [400, "record_invalid"]);
  assert.equal((await send(body("pending", t0 + 3000), T.m.l!.dev)).status, 403, "律师的电脑报不了");
  assert.equal((await send(body("pending", x.now() + 3600_000))).status, 400, "时刻在未来");
});

test("只有管理员密码、自称桌面登录并自动登记的电脑：本所管理信息一样读不到", async () => {
  x.cp.ops.account(T.admin.email)!.device_limit = 5;
  const r = await x.req("POST", "/v1/auth/login", { email: T.admin.email, password: PW, client: { platform: "darwin", version: "0.19.0" } });
  assert.equal(r.status, 200, r.text);
  const s = [...(x.cp.ops.tenant(T.tid)!.devices.values())].find((d) => d.cert.memberId === T.admin.uid)!;
  // 绑到账号签发的电脑：直接改成那样的证书形态来验门
  const cert = s.cert as { issuer?: string };
  const keep = cert.issuer;
  const session = T.admin.session;
  assert.equal((await x.as(session, "GET", "/v1/firm/members")).status, 200, "律所根签发的电脑照旧");
  cert.issuer = "account_ca";
  try {
    for (const p of ["/v1/firm/governance", "/v1/firm/members"]) assert.deepEqual(err(await x.as(session, "GET", p)), [403, "mfa_required"], p);
    assert.deepEqual(err(await x.as(r.json.session_token, "GET", "/v1/firm/members")), [403, "mfa_required"], "没绑电脑的桌面会话");
  } finally {
    if (keep === undefined) delete cert.issuer;
    else cert.issuer = keep;
  }
});

test("一台电脑刷批量移出：严重通知不被顶掉，通知有每日上限，事项数有上限", async () => {
  const d2 = await x.enroll(T, { slug: x.cp.ops.account(T.m.l2!.email)!.member_slug, role: "lawyer", session: T.m.l2!.session }, 2);
  assert.equal((await T.m.l2!.dev.call("POST", `/v1/devices/${d2.cert.deviceId}/receipt`, { answer: "not_mine" })).status, 200);
  const denied = async () => (await x.notices(T.m.r!)).filter((n) => n.kind === "device_denied").length;
  assert.equal(await denied(), 1);
  const batch = () => ({ events: Array.from({ length: 200 }, () => ({ event_id: hex(64), matter_id: mat(), removed: T.m.l2!.uid, at: new Date(x.now()).toISOString(), lamport: 3, remaining: 1 })) });
  let full = 0;
  for (let i = 0; i < 12; i++) {
    const r = await T.m.l!.dev.call("POST", "/v1/member-removals", batch());
    if (r.status === 429) full += 1;
    else assert.equal(r.status, 200, r.text);
  }
  assert.equal(full, 2, "一天 2,000 条");
  assert.equal(await denied(), 1, "“本人否认了这台电脑”还在");
  const mine = (await x.notices(T.m.r!)).filter((n) => n.kind === "members_removed");
  assert.equal(mine.length, 20);
  assert.match(mine[0]!.title, /太多/);
});

test("往隔离里加人：写明加了谁并标为严重；别人先提的删除申请挡不住负责人另提一份", async () => {
  const m = mat();
  const put = (allowed: string[]) => x.as(tR, "PUT", "/v1/firm/isolations", { items: [{ matter_id: m, allowed }] });
  let r = await put([T.m.p!.uid]);
  if (r.status === 401) r = (await x.as(tR, "POST", "/v1/auth/reauth", { password: PW }), await put([T.m.p!.uid]));
  assert.equal(r.status, 200, r.text);
  assert.equal((await put([T.m.p!.uid, T.m.l!.uid])).status, 200);
  const n = (await x.notices(T.m.p!)).filter((k) => k.kind === "firm_change" && k.refs.matter_id === m);
  assert.deepEqual([n[0]!.level, /新加了陈律师/.test(n[0]!.text), n[1]!.level], ["critical", true, "info"]);

  const d = mat();
  const ask = (who: Team["admin"], owners: string[]) => who.dev.call("POST", "/v1/matter-confirmations", { action: "delete", matter_id: d, owners, reason: "early" });
  const first = await ask(T.m.l2!, [T.m.l2!.uid]);
  const second = await ask(T.m.l!, [T.m.l!.uid]);
  assert.deepEqual([first.status, second.status, second.json.duplicate ?? false], [200, 200, false], second.text);
  assert.notEqual(first.json.confirmation.id, second.json.confirmation.id);
  assert.equal((await T.m.r!.dev.call("POST", `/v1/matter-confirmations/${second.json.confirmation.id}/confirm`, { checked: true })).status, 200);
  assert.equal((await ask(T.m.l!, [T.m.l!.uid])).json.confirmation.id, second.json.confirmation.id, "自己再提还是那一份");
});

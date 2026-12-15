/**
 * V55 第二轮（云端补五项）：恢复份额使用上报、已执行的删除确认继续列 180 天、团队通用办公缺省关、中软运营的中继动作须律所确认。
 * 全部走真实 HTTP、真实设备签名与服务凭据；名称均为虚构。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { confirmationFor, governanceProblem, isEscrowUse, isRelayDeletedEvent, isRelayOpAsk, type FirmGovernanceBody, type GatewayFeedBody } from "@zr-legal/firm-trust";
import { AUDIT_ACTION_TEXT } from "../src/audit-labels.ts";
import { err, world, type Member, type Team } from "./v55-world.ts";

let x: Awaited<ReturnType<typeof world>>;
let T: Team; // 有风控
let O: Team; // 另一家，没有风控
let tA = "";
let tP = "";
let tR = "";
const DAY = 86400_000;
const mat = () => `mat_${randomUUID()}`;
const hex = (n = 32) => randomBytes(n).toString("hex");
const gov = async (m: Member) => {
  const r = await m.dev.call("GET", "/v1/firm-governance");
  assert.equal(r.status, 200, r.text);
  return x.open<FirmGovernanceBody>(r.json, "kwl-firm-governance");
};
const feed = async () => x.open<GatewayFeedBody>((await x.service("GET", "/v1/feed/gateway")).json, "kwl-gateway-feed");
const sessions = async () => {
  tA = await x.web(T.admin.email);
  tP = await x.web(T.m.p!.email);
  tR = await x.web(T.m.r!.email);
};

before(async () => {
  let saved: string | null = null;
  const stateStore = { load: () => saved, save: (j: string) => void (saved = j) } as never;
  x = await world({ stateStore });
  T = await x.team("甲律师事务所", [["p", "周合伙", "partner"], ["r", "钱风控", "lawyer"], ["l", "陈律师", "lawyer"], ["l2", "方律师", "lawyer"]]);
  O = await x.team("乙律师事务所", [["p", "吴合伙", "partner"], ["l", "郑律师", "lawyer"]]);
  await sessions();
  await x.appoint(tA, tP, T.m.r!.uid);
});
after(() => x.stop());

// ─── 项 1：恢复份额使用 ───

test("恢复份额使用上报：通知风控与任命他的两位（critical）、进审计；重发幂等；没有风控时通知全体合伙人；别家看不到", async () => {
  const m = mat();
  const use = { use_id: `esu_${hex(16)}`, matter_id: m, at: new Date(x.now()).toISOString(), shares: ["1", "3", "5"], reason: "device_lost" };
  const r = await T.m.l!.dev.call("POST", "/v1/escrow-uses", use);
  assert.deepEqual([r.status, r.json], [200, { ok: true }], r.text);
  for (const who of [T.m.r!, T.admin, T.m.p!]) {
    const n = (await x.notices(who)).filter((k) => k.kind === "escrow_used");
    assert.deepEqual([n.length, n[0]?.level, n[0]?.refs.matter_id, n[0]?.refs.device_id], [1, "critical", m, T.m.l!.dev.cert.deviceId], who.name);
    assert.match(n[0]!.text, /陈律师.*第 1、3、5 份.*电脑丢失或损坏/);
  }
  assert.equal((await x.notices(T.m.l2!)).filter((k) => k.kind === "escrow_used").length, 0, "不相干的人不通知");
  assert.deepEqual((await T.m.l!.dev.call("POST", "/v1/escrow-uses", use)).json, { ok: true, duplicate: true });
  assert.equal((await x.notices(T.m.r!)).filter((k) => k.kind === "escrow_used").length, 1, "重发不再通知");
  const a = x.audit(T.tid).filter((e) => e.action === "matter.escrow_used");
  assert.deepEqual([a.length, a[0]!.target, a[0]!.actor.kind, a[0]!.detail], [1, m, "device", { shares: 3 }]);
  // 同一编号被别的电脑拿去报另一件事
  assert.deepEqual(err(await T.m.l2!.dev.call("POST", "/v1/escrow-uses", { ...use, matter_id: mat() })), [409, "escrow_use_conflict"]);
  // 乙所没有风控：通知合伙人；甲所的人看不到。两家编号互不相干
  assert.equal((await O.m.l!.dev.call("POST", "/v1/escrow-uses", { ...use, reason: "member_left" })).status, 200);
  assert.equal((await x.notices(O.m.p!)).filter((k) => k.kind === "escrow_used").length, 1);
  assert.equal((await x.notices(O.admin)).filter((k) => k.kind === "escrow_used").length, 0);
  assert.equal((await x.notices(T.m.r!)).filter((k) => k.kind === "escrow_used").length, 1);
});

test("恢复份额使用上报的反例：多一个字段、份额内容、编号不对、时刻在未来都不收；冒用别家租户、停用的成员、没有设备签名不收；一台电脑一天有上限", async () => {
  const ok = { use_id: `esu_${hex(16)}`, matter_id: mat(), at: new Date(x.now()).toISOString(), shares: ["2", "4"], reason: "other" };
  assert.ok(isEscrowUse(ok));
  for (const bad of [{ ...ok, share: "KWS1" }, { ...ok, shares: ["KWS1-内容"] }, { ...ok, shares: [] }, { ...ok, shares: ["1", "1"] }, { ...ok, use_id: "esu_1" }, { ...ok, matter_id: "某事项" }, { ...ok, reason: "其他原因" }, { ...ok, at: new Date(x.now() + 3600_000).toISOString() }])
    assert.deepEqual(err(await T.m.l!.dev.call("POST", "/v1/escrow-uses", bad)), [400, "record_invalid"], JSON.stringify(bad));
  assert.ok((await T.m.l!.dev.call("POST", "/v1/escrow-uses", ok, { tid: O.tid })).status >= 400, "冒用别家租户");
  assert.ok((await x.as(tA, "POST", "/v1/escrow-uses", ok)).status >= 400, "网页会话不能报");
  x.cp.ops.account(T.m.l2!.email)!.status = "disabled";
  assert.deepEqual(err(await T.m.l2!.dev.call("POST", "/v1/escrow-uses", ok)), [403, "account_disabled"]);
  x.cp.ops.account(T.m.l2!.email)!.status = "active";
  let last = await O.m.p!.dev.call("POST", "/v1/escrow-uses", ok);
  for (let i = 0; i < 50 && last.status === 200; i++) last = await O.m.p!.dev.call("POST", "/v1/escrow-uses", { ...ok, use_id: `esu_${hex(16)}` });
  assert.deepEqual(err(last), [429, "escrow_uses_full"]);
});

// ─── 项 1：已执行的删除确认 ───

/** 甲所申请删除一个事项、风控确认；返回事项与确认编号。 */
const confirmedDelete = async () => {
  const m = mat();
  const a = await T.m.l!.dev.call("POST", "/v1/matter-confirmations", { action: "delete", matter_id: m, owners: [T.m.l!.uid], reason: "early" });
  assert.equal(a.status, 200, a.text);
  const id = a.json.confirmation.id as string;
  assert.equal((await T.m.r!.dev.call("POST", `/v1/matter-confirmations/${id}/confirm`, { checked: true })).status, 200);
  return { m, id };
};
const report = (e: Record<string, unknown>) => x.service("POST", "/v1/feed/relay-events", { events: [{ kind: "matter_deleted", tid: T.tid, at: new Date(x.now()).toISOString(), by: T.m.l!.uid, ...e }] });

test("已执行的删除确认：中继报告后记 executed_at、进审计；过期后在治理文件里继续列，满 180 天撤下；过期的不放行、不再下发给中继；没执行的照旧 14 天撤下", async () => {
  const done = await confirmedDelete();
  const idle = await confirmedDelete();
  const v0 = (await gov(T.m.l!)).version;
  assert.equal((await feed()).matter_confirmations!.length, 2);
  const at = new Date(x.now()).toISOString();
  assert.deepEqual((await report({ matter_id: done.m, confirmation_id: done.id, at })).json, { ok: true, recorded: 1 });
  assert.deepEqual((await report({ matter_id: done.m, confirmation_id: done.id, at })).json, { ok: true, recorded: 0 }, "重发幂等");
  const g1 = await gov(T.m.l!);
  assert.ok(g1.version > v0, "内容变了版本必须加一：内核不收同版本不同内容");
  assert.equal(g1.confirmations.find((c) => c.id === done.id)!.executed_at, at);
  assert.ok(confirmationFor(g1, { matterId: done.m, action: "delete", now: x.now() }), "有效期内本机仍能据此擦除自己的副本");
  assert.deepEqual((await feed()).matter_confirmations!.map((c) => c.id), [idle.id], "用过的不再下发给中继");
  assert.equal(x.audit(T.tid).filter((e) => e.action === "matter.delete_executed" && e.target === done.m).length, 1);
  assert.deepEqual(err(await T.m.l!.dev.call("POST", `/v1/matter-confirmations/${done.id}/withdraw`, {})), [409, "confirmation_closed"], "执行过的不能再撤回");
  // 离线 20 天后才回来的同事
  x.w.skew += 20 * DAY;
  const g2 = await gov(T.m.l2!);
  assert.equal(governanceProblem(g2, T.tid), null);
  assert.deepEqual(g2.confirmations.map((c) => [c.id, !!c.executed_at]), [[done.id, true]]);
  assert.equal(confirmationFor(g2, { matterId: done.m, action: "delete", now: x.now() }), null, "只是凭证，不是放行依据");
  await x.restart();
  x.w.skew += 155 * DAY;
  await sessionsAgain();
  assert.equal((await gov(T.m.l2!)).confirmations.length, 1, "重启后还在；175 天");
  x.w.skew += 6 * DAY;
  assert.equal((await gov(T.m.l2!)).confirmations.length, 0, "满 180 天撤下");
});
/** 长时间跳钟之后会话已过期：重新登录。 */
const sessionsAgain = sessions;

test("执行报告的反例：没有服务凭据、编号与事项对不上、没确认过的、别家的确认、确认之前或过期之后的时刻，都不算；撤回抢在报告之前的能还原", async () => {
  const a = await confirmedDelete();
  const e = { events: [{ kind: "matter_deleted", tid: T.tid, matter_id: a.m, at: new Date(x.now()).toISOString(), by: T.m.l!.uid, confirmation_id: a.id }] };
  assert.deepEqual(err(await x.req("POST", "/v1/feed/relay-events", e)), [401, "service_auth_invalid"]);
  assert.deepEqual(err(await T.m.l!.dev.call("POST", "/v1/feed/relay-events", e)), [401, "service_auth_invalid"], "律所电脑不能自己报");
  assert.deepEqual(err(await x.service("POST", "/v1/feed/relay-events", { events: [{ ...e.events[0], note: "x" }] })), [400, "record_invalid"]);
  assert.equal((await report({ matter_id: mat(), confirmation_id: a.id })).json.recorded, 0);
  assert.equal((await report({ tid: O.tid, matter_id: a.m, confirmation_id: a.id })).json.recorded, 0);
  assert.equal((await report({ tid: "ten_gone", matter_id: a.m, confirmation_id: a.id })).json.recorded, 0);
  assert.equal((await report({ matter_id: a.m, confirmation_id: a.id, at: new Date(x.now() - DAY).toISOString() })).json.recorded, 0);
  assert.equal((await report({ matter_id: a.m, confirmation_id: a.id, at: new Date(x.now() + 15 * DAY).toISOString() })).json.recorded, 0);
  const b = await T.m.l!.dev.call("POST", "/v1/matter-confirmations", { action: "delete", matter_id: mat(), owners: [T.m.l!.uid], reason: "early" });
  assert.equal((await report({ matter_id: b.json.confirmation.matter_id, confirmation_id: b.json.confirmation.id })).json.recorded, 0, "还没人确认");
  // 中继已按确认删了，报告还在路上，发起人又点了撤回：以事实为准
  const at = new Date(x.now()).toISOString();
  assert.equal((await T.m.l!.dev.call("POST", `/v1/matter-confirmations/${a.id}/withdraw`, {})).json.confirmation.status, "withdrawn");
  assert.ok(!(await gov(T.m.l!)).confirmations.some((c) => c.id === a.id));
  assert.equal((await report({ matter_id: a.m, confirmation_id: a.id, at })).json.recorded, 1);
  const row = (await gov(T.m.l!)).confirmations.find((c) => c.id === a.id)!;
  assert.deepEqual([row.confirmed_by, row.executed_at], [T.m.r!.uid, at]);
  const pub = (await T.m.r!.dev.call("GET", "/v1/matter-confirmations")).json.confirmations;
  assert.ok(pub.every((c: object) => !("was" in c) && !("voided" in c)), "内部字段不外露");
  assert.ok(!isRelayDeletedEvent({ ...e.events[0], by: "某人" }));
});

// ─── 项 4：中软运营的中继动作 ───

const ask = (o: Record<string, unknown>) => x.service("POST", "/v1/relay-ops/authorize", { op: "matter_reset", op_id: hex(), tid: T.tid, matter_id: null, operator: "op_9001", not_by: [], ...o });

test("运营重置团队事项的副本：没有律所确认 409；管理员提出、风控确认后放行一次，记进本所审计并通知；回复丢失后重试同一次照样放行、不再通知", async () => {
  await sessions();
  const m = mat();
  assert.deepEqual(err(await ask({ matter_id: m })), [409, "relay_op_confirmation_required"]);
  // 提出：只有管理员
  const body = { what: "reset", matter_id: m };
  assert.deepEqual(err(await x.as(tP, "POST", "/v1/firm/relay-ops", body)), [403, "firm_role_required"]);
  assert.deepEqual(err(await x.as(tR, "POST", "/v1/firm/relay-ops", body)), [403, "firm_role_required"]);
  assert.deepEqual(err(await x.as(tA, "POST", "/v1/firm/relay-ops", { ...body, matter_id: "…1234abcd" })), [400, "relay_op_invalid"]);
  const r = await x.as(tA, "POST", "/v1/firm/relay-ops", body);
  assert.equal(r.status, 200, r.text);
  const id = r.json.request.id as string;
  assert.equal((await x.as(tA, "POST", "/v1/firm/relay-ops", body)).json.request.id, id, "重复提出是同一份");
  assert.deepEqual(err(await ask({ matter_id: m })), [409, "relay_op_confirmation_required"], "只提出、没确认不算");
  // 确认：不能是提出人、不能是合伙人（不是风控）、别家看不到
  const decide = (tok: string, w: string, b: unknown = { checked: true }) => x.as(tok, "POST", `/v1/firm/relay-ops/${id}/${w}`, b);
  assert.deepEqual(err(await decide(tA, "confirm")), [403, "confirm_self"]);
  assert.deepEqual(err(await decide(tP, "confirm")), [404, "confirmation_unknown"]);
  const oA = await x.web(O.admin.email);
  assert.deepEqual(err(await decide(oA, "confirm")), [404, "confirmation_unknown"], "跨租户");
  assert.deepEqual(err(await decide(tR, "confirm", {})), [400, "confirmation_unchecked"]);
  const c = await decide(tR, "confirm");
  assert.equal(c.json.request.status, "confirmed", c.text);
  // 给别的事项、别的动作、别家用都不行；确认人是这个事项的负责人也不行
  assert.deepEqual(err(await ask({ matter_id: mat() })), [409, "relay_op_confirmation_required"]);
  assert.deepEqual(err(await ask({ matter_id: m, op: "matter_restored" })), [409, "relay_op_confirmation_required"]);
  assert.deepEqual(err(await ask({ matter_id: m, tid: O.tid })), [409, "relay_op_confirmation_required"]);
  assert.deepEqual(err(await ask({ matter_id: m, not_by: [T.m.r!.uid] })), [409, "relay_op_confirmer_is_owner"]);
  const op_id = hex();
  const ok = await ask({ matter_id: m, op_id, not_by: [T.m.l!.uid] });
  assert.deepEqual([ok.status, ok.json], [200, { ok: true, confirmation_id: id }], ok.text);
  assert.deepEqual((await ask({ matter_id: m, op_id })).json, { ok: true, confirmation_id: id, duplicate: true });
  assert.deepEqual(err(await ask({ matter_id: m })), [409, "relay_op_confirmation_required"], "一份确认只能重置一次");
  assert.equal((await ask({ matter_id: m, op: "chain_cleared" })).status, 200, "重置之后清链用同一份");
  assert.deepEqual(err(await decide(tA, "withdraw", {})), [409, "confirmation_closed"]);
  for (const who of [T.m.r!, T.admin, T.m.p!]) {
    const n = (await x.notices(who)).filter((k) => k.kind === "relay_op" && k.refs.matter_id === m);
    assert.equal(n.length, 2, `${who.name}：重置、清链各一条`);
    assert.match(n[1]!.text, /操作人 op_9001.*管理员提出、钱风控确认/);
  }
  const acts = x.audit(T.tid).filter((e) => e.target === m).map((e) => `${e.actor.kind}:${e.action}`);
  assert.deepEqual(acts, ["account:firm.relay_op_request", "account:firm.relay_op_request", "account:firm.relay_op_approve", "ops:relay.matter_reset", "ops:relay.chain_cleared"]);
  // 控制台看得到；律所电脑的确认接口里没有它（旧内核不认识这个动作）
  const g = await x.as(tR, "GET", "/v1/firm/governance");
  assert.equal(g.json.relay_ops.find((y: any) => y.id === id).decided_by_name, "钱风控");
  assert.deepEqual((await x.as(tP, "GET", "/v1/firm/governance")).json.relay_ops, [], "合伙人不是风控：不列");
  assert.ok(!(await T.m.r!.dev.call("GET", "/v1/matter-confirmations")).json.confirmations.some((y: any) => y.id === id));
  assert.equal(governanceProblem(await gov(T.m.l!), T.tid), null);
});

test("运营动作的其余边界：没有风控提不出；确认 14 天过期、确认人不再是风控即失效；撤销删除后原来的删除确认作废；服务凭据、格式、整体删除只许已终止的律所；个人工作室照旧但通知本人", async () => {
  const oA = await x.web(O.admin.email);
  assert.deepEqual(err(await x.as(oA, "POST", "/v1/firm/relay-ops", { what: "reset", matter_id: mat() })), [409, "risk_role_missing"]);
  assert.deepEqual(err(await x.req("POST", "/v1/relay-ops/authorize", {})), [401, "service_auth_invalid"]);
  for (const bad of [{ matter_id: "x" }, { matter_id: mat(), op: "nuke" }, { matter_id: mat(), op_id: "1" }, { matter_id: mat(), extra: 1 }, { matter_id: mat(), op: "tenant_purge" }]) assert.deepEqual(err(await ask(bad)), [400, "relay_op_invalid"], JSON.stringify(bad));
  assert.ok(!isRelayOpAsk(null));
  const approve = async (what: string, m: string) => {
    const r = await x.as(tA, "POST", "/v1/firm/relay-ops", { what, matter_id: m });
    assert.equal(r.status, 200, r.text);
    assert.equal((await x.as(tR, "POST", `/v1/firm/relay-ops/${r.json.request.id}/confirm`, { checked: true })).status, 200);
  };
  await sessions();
  // 撤销删除
  const d = await confirmedDelete();
  const at = new Date(x.now()).toISOString();
  await report({ matter_id: d.m, confirmation_id: d.id, at });
  await approve("restore", d.m);
  assert.deepEqual(err(await ask({ matter_id: d.m })), [409, "relay_op_confirmation_required"], "撤销的确认不能拿来重置");
  assert.equal((await ask({ matter_id: d.m, op: "matter_restored" })).status, 200);
  assert.ok(!(await gov(T.m.l!)).confirmations.some((c) => c.matter_id === d.m), "不再作为“已执行”列出");
  assert.equal((await report({ matter_id: d.m, confirmation_id: d.id, at })).json.recorded, 0, "晚到的报告不再认");
  assert.ok(!(await feed()).matter_confirmations!.some((c) => c.matter_id === d.m), "原来那份也不能再用来删一次");
  // 过期
  const m1 = mat();
  await approve("reset", m1);
  x.w.skew += 15 * DAY;
  assert.deepEqual(err(await ask({ matter_id: m1 })), [409, "relay_op_confirmation_required"]);
  // 确认人后来不是风控了
  await sessions();
  const m2 = mat();
  await approve("reset", m2);
  const risk = x.cp.ops.tenant(T.tid)!.governance!.risk;
  x.cp.ops.tenant(T.tid)!.governance!.risk = [];
  assert.deepEqual(err(await ask({ matter_id: m2 })), [409, "relay_op_confirmation_required"]);
  x.cp.ops.tenant(T.tid)!.governance!.risk = risk;
  // 整体删除
  assert.deepEqual(err(await ask({ op: "tenant_purge" })), [409, "tenant_active"]);
  assert.equal((await ask({ op: "tenant_purge", tid: "ten_gone" })).status, 200, "控制面已没有的租户：只许清残留");
  assert.deepEqual(err(await ask({ matter_id: mat(), tid: "ten_gone" })), [404, "tenant_unknown"]);
  // 个人工作室
  const s = await x.solo("孙律师", "孙律师工作室");
  assert.equal((await ask({ tid: s.tid, matter_id: mat() })).status, 200);
  assert.deepEqual((await x.notices(s.me)).filter((k) => k.kind === "relay_op").length, 1);
  for (const a of new Set([...x.audit(T.tid), ...x.audit(s.tid)].map((e) => e.action))) if (/^(relay|firm\.relay_op|matter\.(escrow|delete))/.test(a)) assert.ok(AUDIT_ACTION_TEXT[a], a);
});

// ─── 项 2：通用办公 ───

test("G0②：新团队的通用办公没有人能用，管理员逐个开通；不许整体打开；后加入的成员不自动有；额度视图按本人给；开通人数进审计", async () => {
  await sessions();
  const office = async (m: Member) => x.open<{ research: { office: boolean } }>((await m.dev.call("GET", "/v1/quota")).json, "kwl-quota-view").research.office;
  const lease = (t: Team, m: Member) => {
    const s = [...x.cp.ops.tenant(t.tid)!.seatsByUser.values()].find((y) => y.uid === m.uid)!;
    return x.service("POST", "/v1/quota/lease", { tid: t.tid, sid: s.sid, holder: "rs-v55b", need_estimate: { kind: "office", input: 1000, output: 100, fee_micro: 0 } });
  };
  Object.assign(x.cp.ops.tenant(T.tid)!, { office: { enabled: true, updated_at: "", by: "" }, subscription_until: new Date(x.now() + 90 * DAY).toISOString() });
  x.cp.ops.renewLicense(T.tid, 90);
  assert.deepEqual((await gov(T.m.l!)).office, { enabled: true, members: [] });
  assert.equal(await office(T.m.l!), false);
  assert.deepEqual(err(await lease(T, T.m.l!)), [403, "office_not_allowed"]);
  const put = (members: unknown) => x.as(tA, "PUT", "/v1/firm/office-members", { members });
  assert.deepEqual(err(await put(null)), [400, "office_members_required"], "没有整体打开");
  assert.deepEqual(err(await put([O.m.l!.uid])), [400, "office_members_invalid"], "别家的人");
  assert.equal((await put([T.m.l!.uid])).status, 200);
  assert.deepEqual([await office(T.m.l!), await office(T.m.l2!)], [true, false]);
  assert.equal((await lease(T, T.m.l!)).status, 200);
  assert.deepEqual(x.audit(T.tid).filter((e) => e.action === "firm.office_members").at(-1)!.detail, { opened: 1, opened_before: 0, members: 5 });
  // 全选也是名单：之后加入的人不自动有
  const all = [T.admin, ...Object.values(T.m)].map((m) => m.uid);
  assert.deepEqual((await put(all)).json.members, all);
  assert.ok(Array.isArray((await gov(T.m.l!)).office.members));
  // 个人工作室照旧可用；升级成团队即从空名单开始
  const s = await x.solo("李律师", "李律师工作室");
  assert.equal(await office(s.me), true);
  assert.equal((await x.as(s.me.session, "POST", "/v1/workspace/upgrade", { name: "丙律师事务所" })).status, 200);
  assert.equal(await office(s.me), false);
});

test("G0②：升级前就有的团队保持原样（全员可用），控制台看得出来要改；改成名单后回不去", async () => {
  // 旧快照：治理状态里没有这一项
  const t = x.cp.ops.tenant(O.tid)!;
  delete (t.governance as unknown as Record<string, unknown>).office_members;
  Object.assign(t, { office: { enabled: true, updated_at: "", by: "" } });
  x.cp.ops.renewLicense(O.tid, 90);
  await x.restart();
  const oA = await x.web(O.admin.email);
  assert.equal((await gov(O.m.l!)).office.members, null);
  assert.equal((await x.as(oA, "GET", "/v1/firm/governance")).json.office.members, null);
  assert.equal((await x.as(oA, "PUT", "/v1/firm/office-members", { members: [] })).status, 200);
  assert.deepEqual((await gov(O.m.l!)).office.members, []);
  assert.deepEqual(err(await x.as(oA, "PUT", "/v1/firm/office-members", { members: null })), [400, "office_members_required"]);
  const a = x.audit(O.tid).filter((e) => e.action === "firm.office_members" && e.result === "ok").at(-1)!;
  assert.deepEqual(a.detail, { opened: 0, opened_before: 3, members: 3 });
});

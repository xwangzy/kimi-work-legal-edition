/**
 * V55 云端治理（G0④⑦⑧⑨、G1a、G1c、D3）：全部经真实控制面、真实设备签名与两步验证后的网页会话。每项带越权、冒名、自己确认自己、跨租户的反例。
 * 团队、成员、事项编号均为虚构。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyAuditHeads, verifyHeadsAgainstRecords, type AuditHeadsBody, type FirmGovernanceBody, type GatewayFeedBody } from "@zr-legal/firm-trust";
import { GatewayFeedSubscriber, memoryStateStore } from "../src/index.ts";
import { publicKeyMap } from "@zr-legal/firm-trust";
import { err, PW, SECRET, world, type Member, type Team } from "./v55-world.ts";

let x: Awaited<ReturnType<typeof world>>;
let T: Team;
let O: Team;
/** 网页会话：管理员、合伙人、另一位合伙人、别家管理员。 */
let tA = "";
let tP = "";
let tO = "";
before(async () => {
  x = await world({ stateStore: memoryStateStore() });
  T = await x.team("甲律师事务所", [["p", "林合伙", "partner"], ["p2", "许合伙", "partner"], ["r", "沈质控", "lawyer"], ["l", "陈律师", "lawyer"], ["l2", "方律师", "lawyer"]]);
  O = await x.team("乙律师事务所", [["p", "别家合伙", "partner"], ["l", "别家律师", "lawyer"]]);
  [tA, tP, tO] = [await x.web(T.admin.email), await x.web(T.m.p!.email), await x.web(O.admin.email)];
});
after(() => x.stop());
const hex = () => randomBytes(32).toString("hex");
const mid = () => `mat_${randomUUID()}`;
const gov = async (m: Member) => x.open<FirmGovernanceBody>((await m.dev.call("GET", "/v1/firm-governance")).json, "kwl-firm-governance");
/** 动过时钟或隔久了：重新登录一次（网页会话复核 10 分钟有效）。 */
const fresh = async () => {
  [tA, tP, tO] = [await x.web(T.admin.email), await x.web(T.m.p!.email), await x.web(O.admin.email)];
};

test("G0⑦ 风控两人任命：不能提自己、不能是管理员、提名人和本人不能确认、律师没有资格、别家的人不行；确认后治理文件带任命人与确认人", async () => {
  const propose = (tok: string, uid: string, action = "appoint") => x.as(tok, "POST", "/v1/firm/risk/proposals", { uid, action });
  assert.deepEqual(err(await propose(tP, T.m.p!.uid)), [403, "risk_self"]);
  assert.deepEqual(err(await propose(tP, T.admin.uid)), [409, "risk_is_admin"]);
  assert.deepEqual(err(await propose(tA, O.m.l!.uid)), [404, "account_unknown"]);
  const lawyer = await x.web(T.m.l!.email);
  assert.equal((await propose(lawyer, T.m.r!.uid)).status, 403);
  const p = await propose(tA, T.m.r!.uid);
  assert.equal(p.status, 200, p.text);
  const id = p.json.proposal.id;
  assert.deepEqual(err(await propose(tP, T.m.r!.uid)), [409, "proposal_pending"]);
  assert.deepEqual(err(await x.as(tA, "POST", `/v1/firm/risk/proposals/${id}/confirm`, {})), [403, "risk_confirm_self"]);
  assert.equal(err(await x.as(await x.web(T.m.r!.email), "POST", `/v1/firm/risk/proposals/${id}/confirm`, {}))[0], 403, "本人不能确认");
  assert.deepEqual(err(await x.as(tO, "POST", `/v1/firm/risk/proposals/${id}/confirm`, {})), [404, "proposal_unknown"], "跨租户");
  assert.deepEqual((await gov(T.m.l!)).risk, [], "没确认之前不生效");
  assert.ok((await x.notices(T.m.p!)).some((n) => n.kind === "risk_proposed"));
  const c = await x.as(tP, "POST", `/v1/firm/risk/proposals/${id}/confirm`, {});
  assert.equal(c.status, 200, c.text);
  const g = await gov(T.m.l!);
  assert.deepEqual(g.risk.map((r) => [r.uid, r.appointed_by, r.confirmed_by]), [[T.m.r!.uid, T.admin.uid, T.m.p!.uid]]);
  assert.deepEqual([...g.governance_recipients].sort(), [T.m.r!.uid, T.admin.uid, T.m.p!.uid].sort());
  assert.deepEqual(err(await x.as(tP, "POST", `/v1/firm/risk/proposals/${id}/confirm`, {})), [409, "proposal_closed"]);
  // 风控登录网页也要两步验证；能看治理页，不能改设置
  const li = await x.req("POST", "/v1/auth/login", { email: T.m.r!.email, password: PW, client: { platform: "web" } });
  assert.equal(li.json.session.restricted, "mfa_enroll");
  const tR = await x.web(T.m.r!.email);
  assert.equal((await x.as(tR, "GET", "/v1/firm/governance")).json.me.risk, true);
  assert.deepEqual(err(await x.as(tR, "PUT", "/v1/firm/usage-stats", { enabled: false })), [403, "firm_role_required"]);
  assert.ok(x.audit(T.tid).some((r) => r.action === "risk.confirm" && r.target === T.m.r!.uid));
  assert.deepEqual((await gov(O.m.l!)).risk, [], "别家看不到");
});

test("G0⑦ 提名须本次登录 10 分钟内重新确认过身份；72 小时没人确认即作废", async () => {
  x.w.skew += 11 * 60_000;
  assert.deepEqual(err(await x.as(tA, "POST", "/v1/firm/risk/proposals", { uid: T.m.l2!.uid, action: "appoint" })), [401, "reauth_required"]);
  await fresh();
  const p = await x.as(tA, "POST", "/v1/firm/risk/proposals", { uid: T.m.l2!.uid, action: "appoint" });
  x.w.skew += 73 * 3600_000;
  await fresh();
  assert.deepEqual(err(await x.as(tP, "POST", `/v1/firm/risk/proposals/${p.json.proposal.id}/confirm`, {})), [409, "proposal_closed"]);
});

test("G0⑨ 删除与解除保全的第二人确认：没有能确认的风控即做不了；发起人、负责人不能确认；确认后进治理文件与网关 / 中继订阅；跨租户不可见", async () => {
  const m = mid();
  const ask = (who: Member, body: unknown) => who.dev.call("POST", "/v1/matter-confirmations", body);
  // 别家没有风控：做不了，并提醒合伙人
  const none = await ask(O.m.l!, { action: "delete", matter_id: m, owners: [O.m.l!.uid], reason: "early" });
  assert.deepEqual(err(none), [409, "risk_role_missing"]);
  assert.ok((await x.notices(O.m.p!)).some((n) => n.kind === "risk_missing"));
  // 风控自己是负责人：同样没人能确认
  assert.deepEqual(err(await ask(T.m.l!, { action: "delete", matter_id: mid(), owners: [T.m.r!.uid], reason: "due" })), [409, "risk_role_missing"]);
  assert.deepEqual(err(await ask(T.m.l!, { action: "delete", matter_id: m, owners: [O.m.l!.uid], reason: "early" })), [400, "owner_unknown"]);
  assert.deepEqual(err(await ask(T.m.l!, { action: "wipe", matter_id: m, owners: [T.m.l!.uid], reason: "early" })), [400, "confirmation_invalid"]);
  const r = await ask(T.m.l!, { action: "delete", matter_id: m, owners: [T.m.l!.uid, T.m.l2!.uid], reason: "early" });
  assert.equal(r.status, 200, r.text);
  const id = r.json.confirmation.id;
  const again = await ask(T.m.l2!, { action: "delete", matter_id: m, owners: [T.m.l2!.uid, T.m.l!.uid], reason: "early" });
  assert.deepEqual([again.json.confirmation.id, again.json.duplicate, again.json.confirmation.owners.length], [id, true, 2], "同一事项、同一份负责人名单只有一份");
  const decide = (who: Member, what: string, body: unknown = { checked: true }) => who.dev.call("POST", `/v1/matter-confirmations/${id}/${what}`, body);
  assert.deepEqual(err(await decide(T.m.l!, "confirm")), [403, "confirm_self"]);
  assert.deepEqual(err(await decide(T.m.l2!, "confirm")), [403, "confirm_owner"]);
  assert.deepEqual(err(await decide(T.admin, "confirm")), [404, "confirmation_unknown"], "管理员不是风控：看不到也确认不了");
  assert.deepEqual(err(await decide(O.m.l!, "confirm")), [404, "confirmation_unknown"], "跨租户");
  assert.deepEqual(err(await decide(T.m.r!, "confirm", {})), [400, "confirmation_unchecked"]);
  assert.deepEqual((await gov(T.m.l!)).confirmations, []);
  const ok = await decide(T.m.r!, "confirm");
  assert.equal(ok.json.confirmation.status, "confirmed", ok.text);
  const row = (await gov(T.m.l!)).confirmations[0]!;
  assert.deepEqual([row.matter_id, row.confirmed_by, row.requested_by], [m, T.m.r!.uid, T.m.l!.uid]);
  // 中继与网关从签名订阅取到的就是这条；别家没有
  const feed = new GatewayFeedSubscriber({ url: `${x.base}/v1/feed/gateway`, serviceSecret: SECRET, keys: publicKeyMap(x.cp.publicKeys.envelope), minRefreshMs: 0 });
  await feed.refresh();
  assert.equal(feed.deleteConfirmation(T.tid, m, x.now())?.confirmed_by, T.m.r!.uid);
  assert.equal(feed.deleteConfirmation(O.tid, m, x.now()), null);
  assert.deepEqual([feed.teamTenant(T.tid), feed.firmRoot(T.tid), feed.deviceListed(T.tid, T.m.l!.dev.cert.deviceId, T.m.l!.uid, T.m.l!.dev.cert.signPublicKeyPem)], [true, T.root.publicKeyPem, true]);
  assert.equal(feed.deviceListed(T.tid, T.m.l!.dev.cert.deviceId, T.m.p!.uid, T.m.l!.dev.cert.signPublicKeyPem), false, "冒名");
  // 解除保全：同样走确认，但不进“删除确认”
  const h = await ask(T.m.l!, { action: "release_hold", matter_id: m, owners: [T.m.l!.uid], reason: "other" });
  const tR = await x.web(T.m.r!.email);
  assert.deepEqual(err(await x.as(tA, "POST", `/v1/firm/matter-confirmations/${h.json.confirmation.id}/confirm`, { checked: true }))[0] >= 403, true, "管理员在网页也不能代确认");
  assert.equal((await x.as(tR, "POST", `/v1/firm/matter-confirmations/${h.json.confirmation.id}/confirm`, { checked: true })).status, 200);
  assert.ok((await gov(T.m.l!)).confirmations.some((c) => c.action === "release_hold" && c.matter_id === m));
  // 撤回、拒绝即失效；14 天过期
  assert.equal((await decide(T.m.l!, "withdraw")).json.confirmation.status, "withdrawn");
  assert.ok(!(await gov(T.m.l!)).confirmations.some((c) => c.id === id));
  const d2 = await ask(T.m.l!, { action: "delete", matter_id: m, owners: [T.m.l!.uid], reason: "due" });
  await T.m.r!.dev.call("POST", `/v1/matter-confirmations/${d2.json.confirmation.id}/reject`, {});
  assert.ok(!(await gov(T.m.l!)).confirmations.some((c) => c.action === "delete"));
});

test("G0⑧ 新电脑登记：记审计、通知风控与任命他的人和本人；本人在原来的电脑上说“不是我的”即吊销，后来的电脑不能反过来否认先来的，别人与别家不能代答", async () => {
  const before_ = (await x.notices(T.m.r!)).filter((n) => n.kind === "device_added").length;
  const d2 = await x.enroll(T, { slug: T.m.l!.uid.split("_").at(-1)!, role: "lawyer", session: T.m.l!.session }, 2);
  for (const who of [T.m.r!, T.admin, T.m.p!, T.m.l!]) assert.ok((await x.notices(who)).some((n) => n.kind === "device_added" && n.refs.device_id === d2.cert.deviceId), who.name);
  assert.equal((await x.notices(T.m.r!)).filter((n) => n.kind === "device_added").length, before_ + 1);
  assert.ok(!(await x.notices(T.m.l2!)).some((n) => n.refs.device_id === d2.cert.deviceId), "不相干的人不通知");
  const path = `/v1/devices/${d2.cert.deviceId}/receipt`;
  assert.deepEqual(err(await T.m.l2!.dev.call("POST", path, { answer: "not_mine" })), [404, "device_unknown"], "不是他的");
  assert.deepEqual(err(await O.m.l!.dev.call("POST", path, { answer: "not_mine" })), [404, "device_unknown"], "跨租户");
  assert.deepEqual(err(await d2.call("POST", path, { answer: "not_mine" })), [409, "receipt_same_device"]);
  assert.deepEqual(err(await d2.call("POST", `/v1/devices/${T.m.l!.dev.cert.deviceId}/receipt`, { answer: "not_mine" })), [403, "receipt_older_device"]);
  assert.equal((await T.m.l!.dev.call("POST", path, { answer: "mine" })).json.revoked, false);
  const r = await T.m.l!.dev.call("POST", path, { answer: "not_mine" });
  assert.deepEqual([r.status, r.json.revoked], [200, true]);
  assert.equal((await d2.call("GET", "/v1/firm-governance")).status >= 401, true, "吊销后立即不能用");
  const n = (await x.notices(T.m.r!)).find((k) => k.kind === "device_denied")!;
  assert.deepEqual([n.title, n.level], ["本人否认了这台电脑", "critical"]);
  assert.deepEqual(err(await T.m.l!.dev.call("POST", path, { answer: "mine" })), [409, "receipt_final"]);
  assert.ok(x.audit(T.tid).some((a) => a.action === "device.receipt" && a.target === d2.cert.deviceId));
});

test("G0⑧ 核对码三次对不上：申请自动拒绝、通知风控与管理员、之后不能再批准；不是管理员的电脑不能报", async () => {
  const t = x.cp.ops.tenant(T.tid)!;
  const id = "jr_v55check0000001";
  t.joinRequests.set(id, { id, activation_id: "act_x", member_slug: "shen", role: "lawyer", device_id: "dev_x_shen_d2", sign_pub: "s", enc_pub: "e", created_at: new Date(x.now()).toISOString(), status: "pending", decided_at: null, decided_by: null, cert: null, firm_bundle: null });
  const check = (who: Member, match: unknown) => who.dev.call("POST", `/v1/join-requests/${id}/check`, { match });
  assert.deepEqual((await check(T.admin, false)).json, { ok: true, mismatches: 1, locked: false });
  assert.equal((await check(T.m.l!, false)).status, 403);
  assert.deepEqual(err(await check(O.admin, false)), [404, "join_unknown"], "跨租户");
  assert.deepEqual(err(await check(T.admin, "no")), [400, "check_invalid"]);
  await check(T.admin, true);
  await check(T.admin, false);
  assert.deepEqual((await check(T.admin, false)).json, { ok: true, mismatches: 3, locked: true });
  assert.deepEqual(err(await T.admin.dev.call("POST", `/v1/join-requests/${id}/approve`, { verified_how: "phone" })), [409, "check_code_locked"]);
  for (const who of [T.m.r!, T.admin]) assert.ok((await x.notices(who)).some((n) => n.kind === "check_code_locked"), who.name);
});

test("G0④ 使用统计：管理员关掉后云端一条不收、治理文件下发 off；别家不受影响；合伙人不能改；再开恢复", async () => {
  assert.deepEqual(err(await x.as(tP, "PUT", "/v1/firm/usage-stats", { enabled: false })), [403, "firm_role_required"]);
  await fresh();
  assert.equal((await x.as(tA, "PUT", "/v1/firm/usage-stats", { enabled: false })).json.enabled, false);
  assert.equal((await gov(T.m.l!)).usage_stats, "off");
  assert.equal((await gov(O.m.l!)).usage_stats, "on");
  const ev = { id: randomBytes(16).toString("base64url"), type: "deliverable.approved", at: new Date(x.now()).toISOString() };
  const r = await T.m.l!.dev.call("POST", "/v1/devices/activity", { tid: T.tid, events: [ev] });
  assert.equal(r.status, 200, "旧客户端照样 200，不会反复重发");
  assert.deepEqual([r.json.accepted, r.json.disabled, r.json.dropped.map((d: any) => d.reason)], [[], true, ["disabled"]]);
  assert.equal((await x.as(tA, "PUT", "/v1/firm/usage-stats", { enabled: true })).json.enabled, true);
  assert.equal((await gov(T.m.l!)).usage_stats, "on");
  assert.deepEqual(err(await x.as(tA, "PUT", "/v1/firm/usage-stats", { enabled: "no" })), [400, "usage_stats_invalid"]);
});

test("G1a 办公去向与标识日志：只收约定字段，幂等；导出含操作记录、去向、标识三段；别家导不出本所的；律师不能导", async () => {
  const at = new Date(x.now()).toISOString();
  const office = { id: `off_${randomBytes(16).toString("hex")}`, at, job: "job_v55", turn: 1, mode: "ppt", files: [{ name: "谈判提纲（草稿）.docx", sha256: hex(), size: 4096, dir: "out" }] };
  const label = { id: `lbl_${randomBytes(16).toString("hex")}`, at, sha256: hex(), size: 20480 };
  const send = (who: Member, kind: string, records: unknown) => who.dev.call("POST", `/v1/firm-records/${kind}`, { records });
  assert.deepEqual((await send(T.m.l!, "office", [office])).json.accepted, [office.id]);
  assert.deepEqual((await send(T.m.l!, "office", [office])).json, { ok: true, accepted: [], duplicate: [office.id] });
  assert.equal((await send(T.m.l!, "labels", [label])).status, 200);
  for (const [kind, rec] of [["office", { ...office, id: `off_${randomBytes(16).toString("hex")}`, prompt: "内容" }], ["labels", { ...label, name: "判决.docx" }], ["office", { ...office, files: [{ ...office.files[0], text: "正文" }] }], ["office", { ...office, mode: "other" }]] as const) assert.deepEqual(err(await send(T.m.l!, kind, [rec])), [400, "record_invalid"], JSON.stringify(Object.keys(rec)));
  const csv = await x.as(tA, "GET", "/v1/firm/audit/export?format=csv");
  assert.match(csv.headers.get("content-disposition")!, /attachment/);
  for (const s of ["通用办公去向", "谈判提纲（草稿）.docx", office.files[0]!.sha256, "对外版标识日志", label.sha256, "操作记录"]) assert.ok(csv.text.includes(s), s);
  assert.ok(!(await x.as(tO, "GET", "/v1/firm/audit/export?format=csv")).text.includes("谈判提纲"), "跨租户");
  assert.equal((await x.as(await x.web(T.m.l!.email), "GET", "/v1/firm/audit/export")).status, 403);
  assert.deepEqual(err(await x.as(tA, "GET", "/v1/firm/audit/export?from=2020-01-01&to=2026-12-31")), [400, "export_range_invalid"]);
  const xl = await fetch(`${x.base}/v1/firm/audit/export?format=xlsx`, { headers: { authorization: `Bearer ${tA}` } });
  assert.equal(Buffer.from(await xl.arrayBuffer()).subarray(0, 2).toString(), "PK");
  // 落盘文件不含内容以外的东西：只有约定字段 + 上报人与时刻
  const d = join(x.dir, "records", T.tid);
  const raw = readdirSync(d).map((f) => readFileSync(join(d, f), "utf8")).join("\n");
  assert.ok(raw.includes(T.m.l!.uid) && !raw.includes("prompt"));
});

test("G1a 审计每日链头：签名信封取回，可与导出的流水离线核对；改一条即核不过；已存过的某天不许变", async () => {
  const j = JSON.parse((await x.as(tA, "GET", "/v1/firm/audit/export?format=json")).text);
  const heads = x.open<AuditHeadsBody>((await T.m.l!.dev.call("GET", "/v1/audit/heads")).json, "kwl-audit-heads");
  assert.ok(heads.heads.length >= 1 && heads.tid === T.tid);
  const inFile = x.open<AuditHeadsBody>(j.heads, "kwl-audit-heads");
  assert.deepEqual(verifyHeadsAgainstRecords(inFile.heads, j.records, T.tid, j.start).ok, true);
  const bad = structuredClone(j.records);
  bad[1].target = "tampered";
  assert.equal(verifyHeadsAgainstRecords(inFile.heads, bad, T.tid, j.start).ok, false);
  assert.equal(verifyAuditHeads(heads.heads, inFile.heads).ok, true);
  const forged = heads.heads.map((h, i) => (i === 0 ? { ...h, hash: "0".repeat(64) } : h));
  assert.equal(verifyAuditHeads(forged, heads.heads).ok, false);
  const o = x.open<AuditHeadsBody>((await O.m.l!.dev.call("GET", "/v1/audit/heads")).json, "kwl-audit-heads");
  assert.equal(o.tid, O.tid);
});

test("G1a 按人开通通用办公、保留期缺省、成员链要求：只有管理员能改；名单里不能有别家的人；领办公租约时按人核", async () => {
  await fresh();
  const put = (tok: string, p: string, b: unknown) => x.as(tok, "PUT", `/v1/firm/${p}`, b);
  for (const [p, b] of [["office-members", { members: null }], ["retention", { days: 3650 }], ["member-chain", { mode: "required" }]] as const) assert.deepEqual(err(await put(tP, p, b)), [403, "firm_role_required"], p);
  assert.deepEqual(err(await put(tA, "office-members", { members: [O.m.l!.uid] })), [400, "office_members_invalid"]);
  assert.equal((await put(tA, "office-members", { members: [T.m.l!.uid] })).status, 200);
  assert.deepEqual((await gov(T.m.l!)).office.members, [T.m.l!.uid]);
  assert.deepEqual(err(await put(tA, "retention", { days: 30 })), [400, "retention_invalid"]);
  assert.equal((await put(tA, "retention", { days: 3650 })).status, 200);
  assert.equal((await gov(T.m.l!)).retention_default_days, 3650);
  assert.equal((await put(tA, "member-chain", { mode: "required" })).status, 200);
  assert.equal((await gov(T.m.l!)).member_chain, "required");
  const body = x.open<GatewayFeedBody>((await x.service("GET", "/v1/feed/gateway")).json, "kwl-gateway-feed");
  assert.deepEqual(body.member_chain_required, [T.tid]);
  // 租约：名单外的人领不到办公额度
  Object.assign(x.cp.ops.tenant(T.tid)!, { office: { enabled: true } });
  const seatOf = (m: Member) => [...x.cp.ops.tenant(T.tid)!.seatsByUser.values()].find((s) => s.uid === m.uid);
  const s2 = seatOf(T.m.l2!);
  assert.ok(s2, "方律师有席位");
  const lease = await x.service("POST", "/v1/quota/lease", { tid: T.tid, sid: s2!.sid, holder: "rs-v55", need_estimate: { kind: "office", input: 1000, output: 100, fee_micro: 0 } });
  assert.deepEqual(err(lease), [403, "office_not_allowed"]);
  assert.equal((await put(tA, "member-chain", { mode: "transition" })).status, 200);
});

test("G1a 不使用 AI 的事项：任何成员能标；取消只有当初标的人、管理员、合伙人、风控；进网关订阅；别家同一编号不受影响", async () => {
  const anon = randomBytes(24).toString("base64url");
  const put = (who: Member, blocked: boolean) => who.dev.call("PUT", `/v1/anon-matters/${anon}/ai-block`, { blocked });
  assert.equal((await put(T.m.l!, true)).json.blocked, true);
  const feed = new GatewayFeedSubscriber({ url: `${x.base}/v1/feed/gateway`, serviceSecret: SECRET, keys: publicKeyMap(x.cp.publicKeys.envelope), minRefreshMs: 0 });
  await feed.refresh();
  assert.deepEqual([feed.aiBlockedMatter(T.tid, anon), feed.aiBlockedMatter(O.tid, anon)], [true, false]);
  assert.deepEqual(err(await put(T.m.l2!, false)), [403, "ai_block_not_yours"]);
  await put(O.m.l!, false);
  await feed.refresh();
  assert.equal(feed.aiBlockedMatter(T.tid, anon), true, "别家取消不了");
  assert.equal((await put(T.m.r!, false)).status, 200, "风控可以");
});

test("G1c 批量移出：一天内移出两人、或只剩一个人即通知风控与任命人；按事件先后判，不按到达先后；重复上报不重复提醒；别家成员编号拒收", async () => {
  const m = mid();
  const t0 = x.now() - 3600_000;
  const ev = (removed: string, min: number, remaining: number, matter = m) => ({ event_id: hex(), matter_id: matter, removed, at: new Date(t0 + min * 60_000).toISOString(), lamport: min + 2, remaining });
  const rep = (who: Member, events: unknown[]) => who.dev.call("POST", "/v1/member-removals", { events });
  const alerts = async () => (await x.notices(T.m.r!)).filter((n) => n.kind === "members_removed");
  const a = ev(T.m.l!.uid, 0, 4);
  const b = ev(T.m.l2!.uid, 10, 3);
  assert.deepEqual((await rep(T.m.p!, [b])).json, { ok: true, accepted: 1, duplicate: 0 });
  assert.equal((await alerts()).length, 0, "一人不提醒");
  // 先发生的后到（离线几小时）：照样判出来。由被移出的人自己的电脑报
  await rep(T.m.l!, [a]);
  const one = await alerts();
  assert.equal(one.length, 1);
  assert.deepEqual([one[0].level, one[0].refs.matter_id], ["critical", m]);
  assert.equal((await rep(T.m.l2!, [a, b])).json.duplicate, 2);
  assert.equal((await alerts()).length, 1);
  const m2 = mid();
  await rep(T.m.p!, [ev(T.m.l!.uid, 0, 1, m2)]);
  assert.match((await alerts())[0].title, /只剩一个人/);
  assert.deepEqual(err(await rep(T.m.p!, [ev(O.m.l!.uid, 0, 3)])), [400, "member_unknown"]);
  assert.deepEqual(err(await rep(T.m.p!, [{ ...ev(T.m.l!.uid, 0, 3), title: "某某纠纷" }])), [400, "record_invalid"], "不收事项名称");
  assert.deepEqual(err(await rep(T.m.p!, [ev(T.m.l!.uid, 120, 3)])), [400, "record_invalid"], "时刻在将来");
});

test("D3 团队月度用量：按成员与匿名事项汇总（json / csv / xlsx）；律师与风控不能看；别家看不到", async () => {
  const day = new Date(x.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const row = (tid: string, uid: string, o: object) => ({ v: 1, request_id: randomUUID(), client_request_id: null, upstream_request_id: null, at: new Date(x.now()).toISOString(), started_at: null, day, tid, aid: null, uid, sid: null, dev: null, alias: "legal/k2.6", provider: "p", upstream_model: "m", stream: true, qa: false, status: 200, outcome: "ok", usage: { input: 100, output: 50, cached: 0 }, usage_source: "upstream", unit: "tokens", charge: 150, value_micro: null, cost_micro: null, price_version: null, latency_ms: 1, attempts: [], finish_reason: "stop", lease_id: null, ...o }) as never;
  x.usageBook.append([row(T.tid, T.m.l!.uid, { anon: "anonmatter_v55_a_0001" }), row(T.tid, T.m.l!.uid, { anon: "anonmatter_v55_a_0001" }), row(T.tid, T.m.l2!.uid, { qa: true }), row(O.tid, O.m.l!.uid, { anon: "anonmatter_other_0001" })]);
  const month = day.slice(0, 7);
  const j = await x.as(tA, "GET", `/v1/firm/usage/matters?month=${month}`);
  const top = j.json.rows[0];
  assert.deepEqual([top.name, top.kind, top.anon_matter, top.requests, top.tokens_in, top.tokens_out], ["陈律师", "matter", "anonmatter_v55_a_0001", 2, 200, 100]);
  assert.ok(!j.text.includes("anonmatter_other_0001"), "跨租户");
  const csv = await x.as(tP, "GET", `/v1/firm/usage/matters?month=${month}&format=csv`);
  assert.ok(csv.text.includes("陈律师") && csv.text.includes("事项任务") && csv.text.includes("问答"));
  const xl = Buffer.from(await (await fetch(`${x.base}/v1/firm/usage/matters?month=${month}&format=xlsx`, { headers: { authorization: `Bearer ${tA}` } })).arrayBuffer());
  assert.ok(xl.includes("xl/worksheets/sheet1.xml") && xl.includes("陈律师"));
  for (const who of [T.m.l!, T.m.r!]) assert.equal((await x.as(await x.web(who.email), "GET", `/v1/firm/usage/matters?month=${month}`)).status, 403, who.name);
  assert.deepEqual(err(await x.as(tA, "GET", "/v1/firm/usage/matters?month=2026-13")), [400, "usage_month_invalid"]);
});

test("G1a 离职一键停用：停账号、吊销全部电脑、退出会话、收回席位、撤掉风控、治理文件列入待轮换；不能对自己；别家的人 404；须复核", async () => {
  await fresh();
  const off = (tok: string, aid: string) => x.as(tok, "POST", `/v1/firm/members/${aid}/offboard`, {});
  assert.equal((await off(tA, T.admin.aid)).status >= 400, true);
  assert.equal((await off(tO, T.m.r!.aid)).status, 404);
  assert.equal((await off(tP, T.m.r!.aid)).status, 403);
  const r = await off(tA, T.m.r!.aid);
  assert.deepEqual([r.status, r.json.devices_revoked, r.json.uid], [200, 1, T.m.r!.uid]);
  assert.equal((await T.m.r!.dev.call("GET", "/v1/firm-governance")).status >= 401, true);
  assert.equal((await x.as(T.m.r!.session, "GET", "/v1/auth/me")).status, 401);
  const g = await gov(T.m.l!);
  assert.deepEqual([g.risk, g.offboarded.map((o) => o.uid)], [[], [T.m.r!.uid]]);
  const body = x.open<GatewayFeedBody>((await x.service("GET", "/v1/feed/gateway")).json, "kwl-gateway-feed");
  assert.ok(body.departed_members!.some((d) => d.tid === T.tid && d.uid === T.m.r!.uid), "中继据此列入待轮换");
  assert.ok((await x.notices(T.m.p!)).some((n) => n.kind === "member_offboarded"));
  x.w.skew += 11 * 60_000;
  assert.deepEqual(err(await off(tA, T.m.l2!.aid)), [401, "reauth_required"]);
});

test("重启后全部治理状态读回：开关、名单、确认、通知、两步验证绑定", async () => {
  const g0 = await gov(T.m.l!);
  await x.restart();
  const g1 = await gov(T.m.l!);
  assert.deepEqual({ ...g1, issued_at: "", expires_at: "" }, { ...g0, issued_at: "", expires_at: "" });
  assert.equal((await x.notices(T.m.p!)).length > 0, true);
  const li = await x.req("POST", "/v1/auth/login", { email: T.admin.email, password: PW, client: { platform: "web" } });
  assert.equal(li.json.session.restricted, "mfa_verify", "绑定还在，不会要求重新绑定");
});

test("个人工作室：治理接口按团队功能拒绝；治理文件照给（team = false），删除确认不适用", async () => {
  const s = await x.solo("个人律师", "个人工作室");
  const tok = await x.web(s.me.email);
  for (const [m, p, b] of [["POST", "/v1/firm/risk/proposals", { uid: s.me.uid, action: "appoint" }], ["PUT", "/v1/firm/usage-stats", { enabled: false }], ["POST", `/v1/firm/members/${s.me.aid}/offboard`, {}]] as const) assert.deepEqual(err(await x.as(tok, m, p, b)), [403, "team_only"], p);
  const g = await gov(s.me);
  assert.deepEqual([g.team, g.governance_recipients.length >= 0], [false, true]);
  assert.equal(err(await s.me.dev.call("POST", "/v1/matter-confirmations", { action: "delete", matter_id: mid(), owners: [s.me.uid], reason: "early" }))[1], "not_team");
});

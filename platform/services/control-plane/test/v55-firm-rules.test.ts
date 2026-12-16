/**
 * V55 第 8 项（律所开关、按事项关外部检索、个人事项计数、删除本机密钥包裹）、04 §6.2（知识库批准人）、§6.5（事项隔离）、
 * §13 第 11b 项（期限单人确认）：真实控制面、真实会话与设备签名。每一项都有越权、跨租户、自己确认自己、重放的反向用例。名称均为虚构。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { directoryDigest, eraseAllowed, firmSwitchOn, governanceProblem, isolationOf, keyWipeProblem, knowledgeApproverAt, searchBlocked, singleConfirmAllowed, type DirectoryBody, type FirmGovernanceBody, type GatewayFeedBody, type KeyWipeBody } from "@zr-legal/firm-trust";
import { checkEnvelopeBody } from "../../cp-signer/src/index.ts";
import { err, world, type Member, type R, type Team } from "./v55-world.ts";

let x: Awaited<ReturnType<typeof world>>;
let A: Team;
let B: Team;
/** 网页会话：admin、second（另一位管理员）、partner、risk（风控，普通律师）、lawyer；b = 乙所管理员。 */
const S: Record<string, string> = {};
const gov = async (m: Member = A.m.l!) => x.open<FirmGovernanceBody>((await m.dev.call("GET", "/v1/firm-governance")).json, "kwl-firm-governance");
const feed = async () => x.open<GatewayFeedBody>((await x.service("GET", "/v1/feed/gateway")).json, "kwl-gateway-feed");
const acts = (t: Team) => x.audit(t.tid).map((r) => `${r.action} ${r.target ?? ""}`);
const ok = (r: R): any => (assert.equal(r.status, 200, r.text), r.json);
const mid = () => `mat_${randomUUID()}`;
/** 复核只管 10 分钟；动态码每取一次拨 30 秒，用例长了要重新登录。 */
const login = async () => {
  S.admin = await x.web(A.admin.email);
  S.second = await x.web(A.m.s!.email);
  S.partner = await x.web(A.m.p!.email);
  S.risk = await x.web(A.m.r!.email);
  S.lawyer = await x.web(A.m.l!.email);
  S.b = await x.web(B.admin.email);
};

before(async () => {
  x = await world();
  A = await x.team("甲律师事务所", [["s", "吴主任", "admin"], ["p", "林合伙", "partner"], ["r", "沈质控", "lawyer"], ["l", "陈律师", "lawyer"], ["m", "王律师", "lawyer"], ["t", "周助理", "assistant"]]);
  B = await x.team("乙律师事务所", [["p", "郑合伙", "partner"], ["r", "冯质控", "lawyer"]]);
  await x.appoint(await x.web(A.admin.email), await x.web(A.m.p!.email), A.m.r!.uid);
  await x.appoint(await x.web(B.admin.email), await x.web(B.m.p!.email), B.m.r!.uid);
  await login();
});
after(async () => x.stop());

test("律所开关：打开即时下发；关掉须另一个人确认，提出人、普通律师、别家都确认不了；确认后才放宽；处理过的不能再用", async () => {
  assert.ok(!("firm_switches" in (await gov())), "没打开过就不带这一项：旧客户端看到的文件不变");
  assert.deepEqual(err(await x.as(S.partner!, "PUT", "/v1/firm/switches/team_matters_only", { on: true })), [403, "firm_role_required"]);
  assert.deepEqual(err(await x.as(S.admin!, "PUT", "/v1/firm/switches/nope", { on: true })), [400, "switch_invalid"]);
  const on = ok(await x.as(S.admin!, "PUT", "/v1/firm/switches/team_matters_only", { on: true }));
  assert.equal(on.applied, true);
  const g1 = await gov();
  assert.ok(firmSwitchOn(g1, "team_matters_only") && !firmSwitchOn(g1, "no_shared_folder_sync"));
  const off = ok(await x.as(S.admin!, "PUT", "/v1/firm/switches/team_matters_only", { on: false }));
  assert.equal(off.applied, false);
  const id = off.change.id;
  assert.ok(firmSwitchOn(await gov(), "team_matters_only"), "没确认之前照旧打开");
  const path = `/v1/firm/changes/${id}`;
  assert.deepEqual(err(await x.as(S.admin!, "POST", `${path}/confirm`, {})), [403, "confirm_self"]);
  assert.equal((await x.as(S.lawyer!, "POST", `${path}/confirm`, {})).status, 404, "普通律师看不到也确认不了");
  assert.equal((await x.as(S.b!, "POST", `${path}/confirm`, {})).status, 404, "别家的申请不存在");
  assert.deepEqual(err(await x.as(S.partner!, "POST", `${path}/withdraw`, {})), [403, "change_not_yours"]);
  ok(await x.as(S.partner!, "POST", `${path}/confirm`, {}));
  const g2 = await gov();
  assert.ok(!firmSwitchOn(g2, "team_matters_only"));
  assert.deepEqual([g2.firm_switches!.team_matters_only!.by, g2.firm_switches!.team_matters_only!.confirmed_by], [A.admin.uid, A.m.p!.uid]);
  assert.deepEqual(err(await x.as(S.second!, "POST", `${path}/confirm`, {})), [409, "change_closed"], "重放");
  // 控制面被改成“自己关的、自己确认的”：客户端按仍然打开处理，整份也不收
  const forged = { ...g2, firm_switches: { team_matters_only: { ...g2.firm_switches!.team_matters_only!, confirmed_by: A.admin.uid } } } as FirmGovernanceBody;
  assert.ok(firmSwitchOn(forged, "team_matters_only"));
  assert.equal(governanceProblem(forged, A.tid), "governance_switches_invalid");
});

test("放宽要复核：会话的复核过期后，提出与确认都被要求重新确认身份", async () => {
  ok(await x.as(S.admin!, "PUT", "/v1/firm/switches/no_shared_folder_sync", { on: true }));
  x.w.skew += 20 * 60_000;
  assert.deepEqual(err(await x.as(S.admin!, "PUT", "/v1/firm/switches/no_shared_folder_sync", { on: false })), [401, "reauth_required"]);
  await login();
  const c = ok(await x.as(S.admin!, "PUT", "/v1/firm/switches/no_shared_folder_sync", { on: false })).change;
  ok(await x.as(S.admin!, "PUT", "/v1/firm/switches/no_shared_folder_sync", { on: true }));
  assert.deepEqual(err(await x.as(S.partner!, "POST", `/v1/firm/changes/${c.id}/confirm`, {})), [409, "change_closed"], "重新打开 = 收回没确认的“关掉”");
});

test("按事项关外部检索：控制台按事项编号算出的匿名编号与律所电脑一致；即时进治理文件；恢复要另一个人确认；别家不受影响", async () => {
  const m = mid();
  const t = x.cp.ops.tenant(A.tid)!;
  const want = createHmac("sha256", Buffer.from(t.salt_b64, "base64")).update(`${A.tid}\0${m}`).digest("base64url").slice(0, 22);
  const r = ok(await x.as(S.admin!, "PUT", "/v1/firm/search-block", { matter_id: m, blocked: true }));
  assert.equal(r.anon, want);
  assert.ok(searchBlocked(await gov(), want) && !searchBlocked(await gov(B.m.r!), want));
  assert.ok(!JSON.stringify(await feed()).includes(want), "不进服务间订阅：检索请求不带事项编号，由律所电脑自己拦");
  assert.ok(!JSON.stringify(x.audit(A.tid)).includes(m), "审计与状态都不留事项编号原文");
  // 律所电脑上提出恢复 → 待确认；别的成员照样关得上
  const back = ok(await A.m.l!.dev.call("PUT", `/v1/anon-matters/${want}/search-block`, { blocked: false }));
  assert.equal(back.blocked, true);
  assert.deepEqual(err(await x.as(S.lawyer!, "POST", `/v1/firm/changes/${back.pending.id}/confirm`, {})), [403, "confirm_self"]);
  ok(await x.as(S.risk!, "POST", `/v1/firm/changes/${back.pending.id}/confirm`, {}));
  assert.ok(!searchBlocked(await gov(), want));
  assert.deepEqual(err(await x.as(S.lawyer!, "PUT", "/v1/firm/search-block", { matter_id: m, blocked: true })), [403, "firm_role_required"]);
});

test("知识库批准人：管理员提名、须勾选执业律师、助理不行、普通律师不能给“必须”；风控或另一位管理员确认；停任即时且留在数组里", async () => {
  const P = "/v1/firm/knowledge-approvers";
  const propose = (tok: string, b: Record<string, unknown>) => x.as(tok, "POST", P, b);
  const base = { uid: A.m.p!.uid, must: true, licensed: true };
  assert.deepEqual(err(await propose(S.partner!, base)), [403, "firm_role_required"]);
  assert.deepEqual(err(await propose(S.risk!, base)), [403, "firm_role_required"]);
  assert.deepEqual(err(await propose(S.admin!, { ...base, licensed: false })), [400, "kb_license_required"]);
  assert.deepEqual(err(await propose(S.admin!, { ...base, uid: A.m.t!.uid, must: false })), [409, "kb_role_invalid"]);
  assert.deepEqual(err(await propose(S.admin!, { ...base, uid: A.m.l!.uid })), [409, "kb_must_partner_only"]);
  assert.deepEqual(err(await propose(S.admin!, { ...base, uid: B.m.p!.uid })), [404, "account_unknown"], "别家的人");
  // 信息角色：账号体系里没有这个角色；就算哪天有了，也不在白名单里
  const acc = x.cp.ops.account(A.m.m!.email)!;
  const was = acc.role;
  acc.role = "it" as never;
  assert.deepEqual(err(await propose(S.admin!, { uid: A.m.m!.uid, must: false, licensed: true })), [409, "kb_role_invalid"]);
  acc.role = was;
  const c = ok(await propose(S.admin!, base)).change;
  assert.equal(ok(await propose(S.admin!, base)).change.id, c.id, "重复提名是同一份");
  assert.equal(knowledgeApproverAt(await gov(), A.m.p!.uid), null, "没确认不生效");
  for (const [tok, code] of [[S.admin, "confirm_self"], [S.partner, "confirm_target"]] as const) assert.deepEqual(err(await x.as(tok!, "POST", `/v1/firm/changes/${c.id}/confirm`, {})), [403, code]);
  assert.equal((await x.as(S.b!, "POST", `/v1/firm/changes/${c.id}/confirm`, {})).status, 404);
  ok(await x.as(S.risk!, "POST", `/v1/firm/changes/${c.id}/confirm`, {}));
  assert.deepEqual(err(await x.as(S.risk!, "POST", `/v1/firm/changes/${c.id}/confirm`, {})), [409, "change_closed"]);
  assert.deepEqual(knowledgeApproverAt(await gov(), A.m.p!.uid, x.now()), { must: true });
  // 合伙人不能确认批准人（只有风控与另一位管理员）
  const c2 = ok(await propose(S.admin!, { uid: A.m.l!.uid, must: false, licensed: true })).change;
  assert.deepEqual(err(await x.as(S.partner!, "POST", `/v1/firm/changes/${c2.id}/confirm`, {})), [403, "confirm_role_required"]);
  ok(await x.as(S.second!, "POST", `/v1/firm/changes/${c2.id}/confirm`, {}));
  // 收回“必须”：即时，另起一行；再给要确认
  ok(await x.as(S.admin!, "POST", `${P}/${A.m.p!.uid}/must`, { must: false }));
  assert.deepEqual(knowledgeApproverAt(await gov(), A.m.p!.uid, x.now()), { must: false });
  assert.equal(ok(await x.as(S.admin!, "POST", `${P}/${A.m.p!.uid}/must`, { must: true })).applied, false);
  // 停任：即时，旧行保留
  assert.deepEqual(err(await x.as(S.partner!, "POST", `${P}/${A.m.p!.uid}/end`, {})), [403, "firm_role_required"]);
  ok(await x.as(S.admin!, "POST", `${P}/${A.m.p!.uid}/end`, {}));
  const list = (await gov()).knowledge_approvers!.filter((k) => k.uid === A.m.p!.uid);
  assert.ok(list.length === 2 && list.every((k) => k.ended_at !== null));
  assert.deepEqual(Object.keys(list[0]!).sort(), ["at", "ended_at", "must", "uid"], "谁声明执业律师只在控制台看，不下发");
  const view = ok(await x.as(S.admin!, "GET", "/v1/firm/governance")).knowledge.approvers;
  assert.ok(view.every((k: any) => k.licensed_by_name && k.licensed_at && k.confirmed_by_name));
  assert.ok(x.audit(A.tid).some((r) => r.action === "knowledge.approver_propose" && r.detail?.licensed_declared === 1));
});

test("账号停用：批准人自动停任；他的电脑取得到删除密钥包裹的指令，回执一次生效；重新启用后指令撤回、批准人不自动恢复", async () => {
  assert.ok(knowledgeApproverAt(await gov(), A.m.l!.uid, x.now()));
  const none = x.open<KeyWipeBody>((await A.m.l!.dev.call("GET", "/v1/device/key-wipe")).json, "kwl-key-wipe");
  assert.equal(none.wipe, null);
  ok(await x.as(S.admin!, "POST", `/v1/firm/members/${A.m.l!.aid}/disable`, {}));
  const g = await gov(A.m.m!);
  assert.ok(g.knowledge_approvers!.find((k) => k.uid === A.m.l!.uid)!.ended_at, "自动写停任时刻");
  const cmd = x.open<KeyWipeBody>((await A.m.l!.dev.call("GET", "/v1/device/key-wipe")).json, "kwl-key-wipe");
  assert.equal(cmd.wipe!.scope, "team_matters");
  assert.equal(keyWipeProblem(cmd, { tid: A.tid, deviceId: A.m.l!.dev.cert.deviceId, now: x.now() }), null);
  assert.equal(keyWipeProblem(cmd, { tid: A.tid, deviceId: A.m.m!.dev.cert.deviceId, now: x.now() }), "key_wipe_malformed", "换一台电脑用不了");
  assert.equal(keyWipeProblem(cmd, { tid: A.tid, deviceId: A.m.l!.dev.cert.deviceId, now: x.now() + 6 * 60_000 }), "key_wipe_stale", "过期的不能重放");
  assert.deepEqual(err(await A.m.m!.dev.call("POST", "/v1/device/key-wipe/done", { id: cmd.wipe!.id, removed: 3 })), [409, "key_wipe_unknown"], "在用的人没有这条指令");
  const wipes = async () => ok(await x.as(S.admin!, "GET", "/v1/firm/governance")).key_wipes;
  assert.deepEqual((await wipes()).map((w: { device_id: string; at: string | null; removed: number | null }) => [w.device_id, w.at, w.removed]), [[A.m.l!.dev.cert.deviceId, null, null]], "还没回执的也列出来");
  ok(await A.m.l!.dev.call("POST", "/v1/device/key-wipe/done", { id: cmd.wipe!.id, removed: 3 }));
  assert.ok((await wipes())[0].at);
  assert.equal(ok(await A.m.l!.dev.call("POST", "/v1/device/key-wipe/done", { id: cmd.wipe!.id, removed: 3 })).duplicate, true);
  assert.equal(ok(await x.as(S.admin!, "GET", "/v1/firm/governance")).key_wipes[0].removed, 3);
  ok(await x.as(S.admin!, "POST", `/v1/firm/members/${A.m.l!.aid}/enable`, {}));
  assert.equal(x.open<KeyWipeBody>((await A.m.l!.dev.call("GET", "/v1/device/key-wipe")).json, "kwl-key-wipe").wipe, null);
  assert.deepEqual(await wipes(), [], "重新启用后不再列");
  assert.equal(knowledgeApproverAt(await gov(), A.m.l!.uid, x.now()), null);
  assert.equal(checkEnvelopeBody("kwl-key-wipe", { ...cmd, wipe: { ...cmd.wipe!, scope: "all" } }, Date.parse(cmd.issued_at)), "key_wipe_malformed", "签名服务不签别的范围");
  await login();
});

test("个人事项计数：同一人几台电脑不重复算；只给合计；多带字段不收；写进审计导出", async () => {
  const put = (m: Member, n: number) => m.dev.call("POST", "/v1/firm-records/device-counts", { personal_matters: n, shared_folder_sync: false, unlisted_devices: 0 });
  ok(await put(A.m.l!, 3));
  ok(await put(A.m.l!, 4));
  ok(await put(A.m.m!, 2));
  assert.equal((await A.m.m!.dev.call("POST", "/v1/firm-records/device-counts", { personal_matters: 1, shared_folder_sync: false, unlisted_devices: 0, names: ["x"] })).status, 400);
  const c = ok(await x.as(S.admin!, "GET", "/v1/firm/governance")).counts;
  assert.deepEqual([c.personal_matters, c.reported_members], [6, 2]);
  const day = new Date(x.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const csv = await x.as(S.admin!, "GET", `/v1/firm/audit/export?from=${day}&to=${day}&format=csv`);
  assert.match(csv.text, /个人事项数量[\s\S]*6 个/);
});

test("隔离：只有风控能设；整批校验并指明第几条；即时进治理文件与订阅；改名单 = 重设；审计写到事项与成员", async () => {
  const [m1, m2] = [mid(), mid()];
  const put = (tok: string, items: unknown) => x.as(tok, "PUT", "/v1/firm/isolations", { items });
  const a1 = [A.m.l!.uid, A.m.p!.uid];
  for (const t of [S.admin, S.partner, S.lawyer]) assert.equal((await put(t!, [{ matter_id: m1, allowed: a1 }])).status, 403);
  for (const [bad, n] of [
    [{ matter_id: "mat_1", allowed: a1 }, 2], [{ matter_id: m2, allowed: [] }, 2], [{ matter_id: m1, allowed: a1 }, 2], [{ matter_id: m2, allowed: [B.m.r!.uid] }, 2], [{ matter_id: m2, allowed: ["nobody@v55.example"] }, 2], [{ matter_id: m2, allowed: a1, x: 1 }, 2],
  ] as const) {
    const r = await put(S.risk!, [{ matter_id: m1, allowed: a1 }, bad]);
    assert.equal(r.status, 400, r.text);
    assert.match(r.json.error.message, new RegExp(`第 ${n} 条`));
  }
  assert.equal(isolationOf(await gov(), m1), null, "有一条不对，整批不收");
  assert.equal(ok(await put(S.risk!, [{ matter_id: m1, allowed: a1 }, { matter_id: m2, allowed: [A.m.l!.email] }])).changed, 2);
  const g = await gov();
  assert.deepEqual(isolationOf(g, m1)!.allowed, a1);
  assert.deepEqual(isolationOf(g, m2)!.allowed, [A.m.l!.uid], "登录邮箱换成成员编号");
  assert.equal(governanceProblem(g, A.tid), null);
  assert.ok(!("isolations" in (await gov(B.m.r!))), "别家的文件里没有");
  assert.ok((await x.notices(A.m.p!)).some((n) => n.kind === "firm_change" && /隔离/.test(n.title)));
  assert.ok(!(await x.notices(A.m.m!)).some((n) => /隔离/.test(n.title)), "只通知合伙人与风控");
  assert.equal(ok(await put(S.risk!, [{ matter_id: m1, allowed: a1 }])).changed, 0, "重放：没有变化");
  ok(await put(S.risk!, [{ matter_id: m1, allowed: [A.m.l!.uid, A.m.m!.uid] }]));
  const all = [A.admin.uid, ...Object.values(A.m).map((m: any) => m.uid)];
  assert.deepEqual(err(await put(S.risk!, [{ matter_id: m1, allowed: all }])), [409, "isolation_everyone"], "把全所加进去等于一个人撤销");
  assert.deepEqual(isolationOf(await gov(), m1)!.allowed, [A.m.l!.uid, A.m.m!.uid]);
  const log = acts(A);
  assert.ok(log.includes(`isolation.set ${m1}`) && log.includes(`isolation.change ${m1}`) && log.includes(`isolation.allow ${m1}:${A.m.m!.uid}`) && log.includes(`isolation.disallow ${m1}:${A.m.p!.uid}`));
  assert.ok((await feed()).isolated_matters!.some((i) => i.tid === A.tid && i.matter_id === m1 && i.allowed.length === 2 && i.released_by === null));
});

test("撤销隔离：负责人提出、风控确认；不是负责人、自己确认自己、别家、没隔离的都拒绝；确认后留行写 release；改名单清空 release", async () => {
  const m = mid();
  const l = A.m.l!;
  const ask = (who: Member, o: Record<string, unknown> = {}) => who.dev.call("POST", "/v1/matter-confirmations", { action: "release_isolation", matter_id: m, owners: [l.uid], reason: "other", ...o });
  assert.deepEqual(err(await ask(l)), [409, "not_isolated"]);
  ok(await x.as(S.risk!, "PUT", "/v1/firm/isolations", { items: [{ matter_id: m, allowed: [l.uid] }] }));
  assert.deepEqual(err(await ask(A.m.m!)), [403, "matter_owner_required"]);
  assert.deepEqual(err(await B.m.r!.dev.call("POST", "/v1/matter-confirmations", { action: "release_isolation", matter_id: m, owners: [B.m.r!.uid], reason: "other" })), [409, "not_isolated"], "别家看不出本所隔离了什么");
  const c = ok(await ask(l)).confirmation;
  assert.equal(ok(await ask(l)).duplicate, true);
  assert.ok(ok(await l.dev.call("GET", "/v1/matter-confirmations")).confirmations.some((y: any) => y.id === c.id && y.action === "release_isolation"));
  const path = `/v1/firm/matter-confirmations/${c.id}`;
  assert.deepEqual(err(await x.as(S.lawyer!, "POST", `${path}/confirm`, { checked: true })), [403, "confirm_self"]);
  assert.equal((await x.as(S.admin!, "POST", `${path}/confirm`, { checked: true })).status, 404, "管理员不是风控");
  assert.equal((await x.as(await x.web(B.m.r!.email), "POST", `${path}/confirm`, { checked: true })).status, 404, "别家的风控");
  assert.deepEqual(err(await x.as(S.risk!, "POST", `${path}/confirm`, {})), [400, "confirmation_unchecked"]);
  assert.ok(isolationOf(await gov(), m), "没确认照旧隔离");
  ok(await x.as(S.risk!, "POST", `${path}/confirm`, { checked: true }));
  assert.deepEqual(err(await x.as(S.risk!, "POST", `${path}/confirm`, { checked: true })), [409, "confirmation_closed"]);
  const g = await gov();
  const row = g.isolations!.find((i) => i.matter_id === m)!;
  assert.deepEqual([row.release!.requested_by, row.release!.confirmed_by], [l.uid, A.m.r!.uid], "不删行");
  assert.equal(isolationOf(g, m), null);
  assert.ok(isolationOf(g, m, (u) => u === A.m.p!.uid), "提出人不是负责人：本机照旧隔离");
  assert.equal(g.confirmations.filter((y) => y.matter_id === m).length, 0, "不混进放行确认");
  assert.deepEqual(err(await ask(l)), [409, "not_isolated"]);
  ok(await x.as(S.risk!, "PUT", "/v1/firm/isolations", { items: [{ matter_id: m, allowed: [l.uid] }] }));
  assert.equal((await gov()).isolations!.find((i) => i.matter_id === m)!.release, null, "重设清空撤销");
  const c2 = ok(await ask(l)).confirmation;
  ok(await x.as(S.risk!, "PUT", "/v1/firm/isolations", { items: [{ matter_id: m, allowed: [l.uid, A.m.p!.uid] }] }));
  assert.deepEqual(err(await x.as(S.risk!, "POST", `/v1/firm/matter-confirmations/${c2.id}/confirm`, { checked: true })), [409, "confirmation_closed"], "针对旧名单的申请作废");
  const c3 = ok(await ask(l)).confirmation;
  ok(await l.dev.call("POST", `/v1/matter-confirmations/${c3.id}/withdraw`, {}));
  const log = acts(A);
  for (const k of ["request", "approve", "withdraw"]) assert.ok(log.includes(`isolation.release_${k} ${m}`), k);
});

test("期限单人确认：只有风控能改；整组替换，没动的保留原来是谁放宽的；过期的治理文件不放宽；通知合伙人", async () => {
  const put = (tok: string, types: unknown) => x.as(tok, "PUT", "/v1/firm/single-confirm", { types });
  for (const t of [S.admin, S.partner, S.lawyer]) assert.equal((await put(t!, ["litigation"])).status, 403);
  for (const bad of [["appeal"], ["labor", "labor"], "labor", undefined]) assert.equal((await put(S.risk!, bad)).status, 400);
  ok(await put(S.risk!, ["litigation"]));
  const g1 = await gov();
  assert.ok(singleConfirmAllowed(g1, "litigation", x.now()) && !singleConfirmAllowed(g1, "labor", x.now()));
  assert.ok(!singleConfirmAllowed(g1, "litigation", Date.parse(g1.expires_at) + 1));
  x.w.skew += 60_000;
  ok(await put(S.risk!, ["litigation", "labor"]));
  const g2 = await gov();
  assert.equal(g2.single_confirm!.find((r) => r.type === "litigation")!.at, g1.single_confirm![0]!.at);
  ok(await put(S.risk!, []));
  assert.ok(!("single_confirm" in (await gov())));
  assert.ok((await x.notices(A.m.p!)).some((n) => /关键期限/.test(n.title)));
  const log = acts(A);
  assert.ok(log.includes("deadline.single_allow labor") && log.includes("deadline.single_revoke litigation"));
  assert.ok(!("single_confirm" in (await gov(B.m.r!))));
});

test("签名服务：隔离名单为空的订阅不签；治理文件里本人允许清除本人的不签", async () => {
  const f = await feed();
  const at = Date.parse(f.issued_at);
  assert.equal(checkEnvelopeBody("kwl-gateway-feed", f, at), null);
  assert.equal(checkEnvelopeBody("kwl-gateway-feed", { ...f, isolated_matters: [{ tid: A.tid, matter_id: mid(), allowed: [], released_by: null }] }, at), "feed_malformed");
  const g = await gov();
  const gt = Date.parse(g.issued_at);
  assert.equal(checkEnvelopeBody("kwl-firm-governance", g, gt), null);
  const row = { matter_id: mid(), uid: A.m.l!.uid, events: ["a".repeat(64)], by: A.m.r!.uid, at: g.issued_at };
  assert.equal(checkEnvelopeBody("kwl-firm-governance", { ...g, erase_removed: [row] }, gt), null);
  for (const bad of [{ ...row, by: row.uid }, { ...row, matter_id: "mat_1" }, { ...row, events: [] }, { ...row, events: ["x"] }, { matter_id: row.matter_id, uid: row.uid }]) assert.equal(checkEnvelopeBody("kwl-firm-governance", { ...g, erase_removed: [bad] }, gt), "governance_erase_removed_invalid");
});

test("移出只封存：没有上报过 409；只有风控能允许、本人不行、别家不行；重复点幂等；治理文件过期不算；再次移出要重新允许", async () => {
  const [l, r] = [A.m.l!, A.m.r!];
  const m = mid();
  const ids: Record<number, string> = {};
  const report = (removed: string, lamport: number, remaining = 2) => A.admin.dev.call("POST", "/v1/member-removals", { events: [{ event_id: ids[lamport] ??= randomBytes(32).toString("hex"), matter_id: m, removed, at: new Date(x.now()).toISOString(), lamport, remaining }] });
  const put = (tok: string, b: Record<string, unknown>) => x.as(tok, "PUT", "/v1/firm/erase-removed", b);
  await login();
  assert.ok(!("erase_removed" in (await gov())), "没允许过就不带：旧客户端看到的文件不变");
  assert.deepEqual(err(await put(S.risk!, { matter_id: m, uid: l.uid })), [409, "removal_not_reported"]);
  ok(await report(l.uid, 5));
  ok(await report(r.uid, 6, 1));
  const note = (await x.notices(A.m.p!)).find((n) => n.kind === "members_removed" && n.refs?.matter_id === m);
  assert.match(note.text, /封存着，风控允许后才清除/);
  assert.doesNotMatch(note.text, /会被清掉/);
  assert.equal(eraseAllowed(await gov(), m, l.uid, ids[5]!, x.now()), false, "上报了不等于允许");
  for (const t of [S.admin, S.partner, S.lawyer]) assert.equal((await put(t!, { matter_id: m, uid: l.uid })).status, 403);
  assert.deepEqual(err(await put(await x.web(B.m.r!.email), { matter_id: m, uid: l.uid })), [409, "removal_not_reported"], "别家的风控看不到这条");
  assert.deepEqual(err(await put(S.risk!, { matter_id: m, uid: r.uid })), [403, "confirm_self"]);
  assert.deepEqual(err(await put(S.risk!, { matter_id: m, uid: l.uid, note: "x" })), [400, "erase_invalid"]);
  ok(await put(S.risk!, { matter_id: m, uid: l.uid }));
  const again = ok(await put(S.risk!, { matter_id: m, uid: l.uid }));
  assert.equal(again.duplicate, true);
  const g = await gov();
  assert.deepEqual(g.erase_removed!.map((y) => Object.keys(y).sort()), [["at", "by", "events", "matter_id", "uid"]]);
  assert.equal(governanceProblem(g, A.tid), null);
  assert.ok(eraseAllowed(g, m, l.uid, ids[5]!, x.now()) && !eraseAllowed(g, m, r.uid, ids[6]!, x.now()) && !eraseAllowed(g, mid(), l.uid, ids[5]!, x.now()));
  assert.equal(eraseAllowed(g, m, l.uid, ids[5]!, Date.parse(g.expires_at) + 1), false, "过期不放宽");
  assert.equal(acts(A).filter((y) => y === `matter.erase_allow ${m}:${l.uid}`).length, 1);
  const rows = ok(await x.as(S.partner!, "GET", "/v1/firm/governance")).removals.filter((y: any) => y.matter_id === m);
  assert.deepEqual(rows.map((y: any) => [y.name, y.remaining, y.erase?.by_name ?? null]).sort(), [["沈质控", 1, null], ["陈律师", 2, "沈质控"]]);
  // 又报来一条不在允许范围里的：旧的允许保留、只管原来那次，控制台显示未允许；再点一次把两条都带上
  ok(await report(l.uid, 9));
  const g2 = await gov();
  assert.ok(eraseAllowed(g2, m, l.uid, ids[5]!, x.now()) && !eraseAllowed(g2, m, l.uid, ids[9]!, x.now()));
  const shown = async () => ok(await x.as(await x.web(A.m.p!.email), "GET", "/v1/firm/governance")).removals.find((y: any) => y.matter_id === m && y.uid === l.uid).erase;
  assert.equal(await shown(), null);
  ok(await put(S.risk!, { matter_id: m, uid: l.uid }));
  const row = (await gov()).erase_removed!.filter((y) => y.matter_id === m);
  assert.deepEqual([row.length, [...row[0]!.events].sort()], [1, [ids[5]!, ids[9]!].sort()]);
  assert.ok(await shown());
  ok(await report(l.uid, 12));
  // 30 天后上报记录清理时，每人最近一次仍在：仍可允许
  x.w.skew += 40 * 86_400_000;
  ok(await A.admin.dev.call("POST", "/v1/member-removals", { events: [{ event_id: randomBytes(32).toString("hex"), matter_id: mid(), removed: A.m.z?.uid ?? A.m.m!.uid, at: new Date(x.now()).toISOString(), lamport: 1, remaining: 3 }] }));
  ok(await put(await x.web(r.email), { matter_id: m, uid: l.uid }));
});

test("后登记的电脑写的成员改动生效：按事件编号去重；同一台一天一条通知、后来的并进去重新标未读；不同电脑各一条；进审计", async () => {
  const m1 = mid();
  const ev = (author: Member, o: Record<string, unknown> = {}) => ({ event_id: randomBytes(32).toString("hex"), matter_id: m1, kind: "member", author_device: author.dev.cert.deviceId, author: author.uid, received_at: new Date(x.now() - 60_000).toISOString(), effective_at: new Date(x.now()).toISOString(), ...o });
  const send = (w: Member, events: unknown) => w.dev.call("POST", "/v1/late-events", { events });
  const notes = async () => (await x.notices(A.m.r!)).filter((n) => n.kind === "late_events");
  const l = A.m.l!;
  const e1 = ev(l);
  assert.deepEqual(ok(await send(A.m.m!, [e1])), { ok: true, accepted: 1, duplicate: 0 });
  assert.deepEqual(ok(await send(A.m.p!, [e1])), { ok: true, accepted: 0, duplicate: 1 }, "别的电脑重复报");
  let n = await notes();
  assert.equal(n.length, 1);
  assert.equal(n[0].title, "一台后登记的电脑，之前写的成员改动现在生效了");
  assert.match(n[0].text, /陈律师名下的电脑（尾号 .{6}），影响 1 个事项、1 条成员改动/);
  assert.ok(!n[0].text.includes(m1));
  x.w.skew += 3600_000;
  assert.equal((await A.m.r!.dev.call("POST", `/v1/notices/${n[0].id}/read`, {})).status, 200);
  ok(await send(A.m.m!, [ev(l, { matter_id: mid(), kind: "control" }), ev(l)]));
  n = await notes();
  assert.deepEqual([n.length, n[0].read_at], [1, null], "并进同一条、重新标未读");
  assert.match(n[0].text, /影响 2 个事项、3 条成员改动/);
  ok(await send(l, [ev(A.m.m!)]));
  assert.equal((await notes()).length, 2);
  x.w.skew += 25 * 3600_000;
  ok(await send(A.m.m!, [ev(l)]));
  n = await notes();
  assert.equal(n.length, 3, "过了一天另起一条");
  assert.match(n[0].text, /1 个事项、1 条成员改动/);
  ok(await send(A.m.m!, [ev(l, { author_device: "dev-never-seen-000001" })]));
  assert.match((await notes())[0].text, /不在本所名单里的电脑/);
  for (const bad of [[], "x", [ev(l, { kind: "x" })], [ev(l, { event_id: "A".repeat(64) })], [ev(l, { title: "事项名" })], [ev(l, { effective_at: new Date(x.now() + 3600_000).toISOString() })], Array.from({ length: 201 }, () => ev(l))]) assert.deepEqual(err(await send(A.m.m!, bad)), [400, "record_invalid"]);
  assert.equal((await B.m.p!.dev.call("POST", "/v1/late-events", { events: [ev(l)] }, { tid: A.tid })).status >= 400, true, "别家的电脑报不进来");
  assert.equal((await x.req("POST", "/v1/late-events", { events: [ev(l)] })).status >= 400, true, "没有设备签名");
  assert.ok(acts(A).includes(`matter.late_events ${l.dev.cert.deviceId}`));
});

test("设备目录对不上：两边各报一次算一件；通知写明版本、两台电脑是谁的、与云端现在的目录比的结果；平台侧有告警与计数；进审计", async () => {
  const dir = x.open<DirectoryBody>((await A.m.l!.dev.call("GET", "/v1/directory")).json, "kwl-device-directory");
  const good = directoryDigest(dir);
  const [l, p] = [A.m.l!, A.m.p!];
  const c = (mine: string, theirs: string, peer: string, version = dir.version) => ({ version, mine, theirs, peer_device: peer, seen_at: new Date(x.now()).toISOString() });
  const send = (w: Member, conflicts: unknown) => w.dev.call("POST", "/v1/directory-conflicts", { conflicts });
  const notes = async () => (await x.notices(A.m.r!)).filter((n) => n.kind === "directory_conflict");
  const was = x.cp.metrics().directory_conflicts;
  const bad = "b".repeat(64);
  assert.deepEqual(ok(await send(l, [c(bad, good, p.dev.cert.deviceId)])), { ok: true, accepted: 1, duplicate: 0 });
  assert.equal(ok(await send(l, [c(bad, good, p.dev.cert.deviceId)])).duplicate, 1);
  assert.equal(ok(await send(p, [c(good, bad, l.dev.cert.deviceId)])).duplicate, 1, "对面也报：同一件事");
  let n = await notes();
  assert.deepEqual([n.length, n[0].level, n[0].title], [1, "critical", "两台电脑收到的本所设备目录不一样"]);
  assert.match(n[0].text, new RegExp(`第 ${dir.version} 版目录：陈律师名下的电脑（尾号 .{6}）与林合伙名下的电脑（尾号 .{6}）收到的内容不同。陈律师名下的电脑（尾号 .{6}）收到的与云端现在的目录不一样`));
  ok(await send(l, [c("c".repeat(64), "d".repeat(64), "dev-never-seen-000002"), c("e".repeat(64), good, p.dev.cert.deviceId, dir.version + 7)]));
  n = await notes();
  assert.equal(n.length, 3);
  assert.ok(n.some((y) => /不在本所名单里的电脑/.test(y.text) && /两台收到的都与云端现在的目录不一样/.test(y.text)) && n.some((y) => /没法再核对这一版/.test(y.text)));
  assert.equal(x.cp.metrics().directory_conflicts, was + 3);
  const ops = await x.staff("op_9001");
  assert.ok(JSON.stringify((await x.as(ops, "GET", "/v1/ops/alerts")).json).includes("设备目录对不上"));
  for (const b of [[], [c(good, good, p.dev.cert.deviceId)], [{ ...c(bad, good, p.dev.cert.deviceId), extra: 1 }], [c("x", good, p.dev.cert.deviceId)]]) assert.deepEqual(err(await send(l, b)), [400, "record_invalid"]);
  assert.equal((await B.m.p!.dev.call("POST", "/v1/directory-conflicts", { conflicts: [c("f".repeat(64), good, l.dev.cert.deviceId)] }, { tid: A.tid })).status >= 400, true);
  assert.equal((await x.notices(B.m.p!)).filter((y) => y.kind === "directory_conflict").length, 0);
  assert.ok(acts(A).includes(`device.directory_conflict ${p.dev.cert.deviceId}`));
});

test("没有风控的所：移出通知写明文件不封存；没有人能允许清除", async () => {
  const C = await x.team("丙律师事务所", [["p", "何合伙", "partner"], ["l", "许律师", "lawyer"]]);
  const m = mid();
  ok(await C.admin.dev.call("POST", "/v1/member-removals", { events: [{ event_id: randomBytes(32).toString("hex"), matter_id: m, removed: C.m.l!.uid, at: new Date(x.now()).toISOString(), lamport: 2, remaining: 1 }] }));
  const note = (await x.notices(C.m.p!)).find((n) => n.kind === "members_removed");
  assert.match(note.text, /还没有风控，AI 工作文件不封存/);
  assert.deepEqual(err(await x.as(await x.web(C.admin.email), "PUT", "/v1/firm/erase-removed", { matter_id: m, uid: C.m.l!.uid })), [403, "risk_role_required"]);
});

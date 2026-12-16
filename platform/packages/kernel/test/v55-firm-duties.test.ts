/**
 * V55 恢复范围第 5、8 项（内核侧，真实控制面 + 真实中继）：隔离名单随治理文件到每台电脑、撤销须负责人提出风控确认；
 * 新建一律为团队事项；每日计数；停用后下次联网删掉本机的团队事项密钥。控制台上的操作由控制面用例覆盖，这里直接改控制面状态。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-firm-duties-secret-0123456789";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { liveTaskIdentity, TEAM_BASIS, importText, type TestKernel } from "./helpers.ts";
import { mintTaskToken } from "../src/identity.ts";
import { agentFailureText, systemFailureOf } from "../src/executor/executor.ts";
import { queueRefund, refundOf } from "../src/services/firm-duties.ts";
import { TeamCloud, call, type Member } from "./team-cloud.ts";

let t: TeamCloud;
let owner: Member;
let mate: Member;
let risk: Member;
before(async () => {
  t = await TeamCloud.start("v55fd");
  owner = await t.join("yi", "合伙人乙", "partner");
  mate = await t.join("bing", "律师丙");
  risk = await t.join("ding", "律师丁");
  t.appointRisk(risk.uid, t.admin.uid, owner.uid);
  await t.syncAll(t.admin, owner, mate, risk);
});
after(async () => t?.close());

const reason = (r: string) => (e: any) => (assert.equal(e?.detail?.reason, r, `${e?.code} ${e?.message}`), true);
async function shared(title: string, mate_ = mate): Promise<string> {
  const mid = (await call(owner.k, "matters.create", { title, stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS, members: [{ user_id: mate_.uid, matter_role: "editor" }] })).matter.matter_id;
  await importText((m, p) => call(owner.k, m, p), mid, "材料.txt", `${title}的材料`);
  await call(owner.k, "relay.sync");
  await call(mate_.k, "relay.sync");
  return mid;
}
const sees = async (m: Member, mid: string) => (await call(m.k, "matters.list")).matters.some((x: any) => x.matter_id === mid);

test("隔离：名单随治理文件到各台电脑；中继不再给名单外的人；撤销由负责人提出、风控确认后恢复", { timeout: 600_000 }, async () => {
  const mid = await shared("隔离的事项（虚构）");
  assert.ok(await sees(mate, mid));
  t.tenant.governance.isolations.push({ matter_id: mid, allowed: [owner.uid], at: new Date().toISOString(), by: risk.uid, release: null });
  await t.cloud.feed.refresh();
  await t.syncAll(owner, mate, risk);
  assert.deepEqual([await sees(owner, mid), await sees(mate, mid)], [true, false]);
  await assert.rejects(call(owner.k, "matters.members.add", { matter_id: mid, user_id: t.admin.uid, matter_role: "viewer" }), reason("matter_isolated"));
  // 名单外的人：负责人之后写的内容，中继不再给他
  await importText((m, p) => call(owner.k, m, p), mid, "隔离之后.txt", "隔离之后加的材料");
  await call(owner.k, "relay.sync");
  await call(mate.k, "relay.sync").catch(() => undefined);
  assert.equal(mate.k.db.get(`SELECT 1 AS x FROM document_versions WHERE matter_id = ? AND filename = '隔离之后.txt'`, [mid]), undefined);

  const rq = await call(owner.k, "matters.confirmation_request", { matter_id: mid, action: "release_isolation" });
  const mine = (await call(risk.k, "matters.confirmations")).items.find((c: any) => c.id === rq.confirmation.id);
  assert.deepEqual([mine.can_decide, mine.action_text, mine.title], [true, "撤销隔离", null], JSON.stringify(mine));
  await call(risk.k, "matters.confirmation_decide", { confirmation_id: mine.id, decision: "confirm", checked: true });
  await t.cloud.feed.refresh();
  await t.syncAll(owner, mate);
  assert.equal((await call(owner.k, "matters.isolation", { matter_id: mid })).isolation, null);
  assert.equal(await sees(mate, mid), true, "撤销后照旧看得到");
  await call(mate.k, "relay.sync");
  assert.ok(mate.k.db.get(`SELECT 1 AS x FROM document_versions WHERE matter_id = ? AND filename = '隔离之后.txt'`, [mid]), "隔离期间的内容补上");
  await assert.rejects(call(owner.k, "matters.confirmation_request", { matter_id: mid, action: "release_isolation" }), reason("not_isolated"));
});

test("本所开关：新建一律为团队事项（客户要求不上云的例外）、不走共享文件夹；关掉之后照旧", { timeout: 600_000 }, async () => {
  const sw = t.tenant.governance.switches;
  const on = { on: true, at: new Date().toISOString(), by: t.admin.uid, confirmed_by: null };
  sw.team_matters_only = on;
  sw.no_shared_folder_sync = on;
  await t.syncAll(owner);
  const mk = (x: Record<string, unknown>) => call(owner.k, "matters.create", { title: "开关用例", stance: "原告", consent_status: "not_required", ...x });
  await assert.rejects(mk({}), reason("team_matters_only"));
  assert.ok((await mk({ collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id);
  assert.ok((await mk({ confidentiality: "strict" })).matter.matter_id);
  assert.equal((await call(owner.k, "governance.overview")).team_matters_only, true);
  await assert.rejects(call(owner.k, "sync.export", { share_dir: "/tmp/none" }), reason("folder_sync_disabled"));
  for (const k of ["team_matters_only", "no_shared_folder_sync"]) sw[k] = { ...on, on: false, confirmed_by: owner.uid };
  await t.syncAll(owner);
  assert.ok((await mk({})).matter.matter_id);
});

test("每日计数：一天一条，只有三个数；控制面收得到", { timeout: 300_000 }, async () => {
  await t.syncAll(owner);
  await t.syncAll(owner);
  const rows = owner.k.db.all<{ body_json: string; sent_at: string | null; last_error: string | null }>(`SELECT body_json, sent_at, last_error FROM cp_outbox WHERE kind = 'device_counts'`);
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(rows[0]!.body_json)).sort(), ["personal_matters", "shared_folder_sync", "unlisted_devices"]);
  assert.ok(rows[0]!.sent_at, rows[0]!.last_error ?? "");
  assert.ok(Object.values(t.tenant.governance.device_counts).some((c: any) => c.uid === owner.uid));
});

test("停用成员：他的电脑下次联网删掉本机的团队事项密钥、材料打不开，回执送到；他自己的个人事项不受影响", { timeout: 600_000 }, async () => {
  const mid = await shared("停用用例的事项（虚构）");
  const solo = (await call(mate.k, "matters.create", { title: "丙自己的事项（虚构）", stance: "原告", consent_status: "not_required" })).matter.matter_id;
  await importText((m, p) => call(mate.k, m, p), solo, "自己的.txt", "丙自己的材料");
  const dev = mate.k.db.get<{ d: string }>(`SELECT device_id AS d FROM devices WHERE member_id = ? AND role <> 'node' AND status = 'active' ORDER BY rowid DESC`, [mate.uid])!.d;
  const keys = (m: string) => mate.k.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM matter_keys WHERE matter_id = ? AND wrapped_for = ?`, [m, dev])!.n;
  assert.ok(keys(mid) > 0 && keys(solo) > 0);
  // 升级前自动留的那份账本里也有这些密钥。先放一个删不掉的（目录），再放能删的
  const ledger = (mate.k.db.db as unknown as { name: string }).name;
  const stuck = `${ledger}.before-0100-20261201000000`;
  mkdirSync(stuck);
  await call(t.admin.k, "team.members.remove", { aid: (await call(t.admin.k, "team.members.list")).members.find((m: any) => m.name === "律师丙").aid });
  await call(mate.k, "control_plane.sync").catch(() => undefined);
  assert.equal(keys(mid), 0, "团队事项的密钥删掉了");
  assert.equal(mate.k.db.get(`SELECT 1 AS x FROM cp_outbox WHERE kind = 'key_wipe'`), undefined, "升级前的副本没删掉：不回执");
  rmSync(stuck, { recursive: true });
  writeFileSync(stuck, "x");
  writeFileSync(`${stuck}.part`, "x");
  await call(mate.k, "control_plane.sync").catch(() => undefined);
  assert.equal(existsSync(stuck) || existsSync(`${stuck}.part`), false, "升级前的副本一并删掉，复制到一半的也删");
  assert.ok(keys(solo) > 0, "个人事项不动");
  const out = mate.k.db.get<{ body_json: string; sent_at: string | null; last_error: string | null }>(`SELECT body_json, sent_at, last_error FROM cp_outbox WHERE kind = 'key_wipe'`)!;
  assert.ok(out.sent_at, out.last_error ?? "没送出");
  assert.equal(typeof JSON.parse(out.body_json).removed, "number");
  assert.ok(Object.values(t.tenant.governance.key_wipes).length === 1);
  const dv = mate.k.db.get<{ d: string }>(`SELECT document_version_id AS d FROM document_versions WHERE matter_id = ?`, [mid])!.d;
  const text = await call(mate.k, "materials.text", { document_version_id: dv }).then((r) => JSON.stringify(r), (e) => `拒绝：${e.message}`);
  assert.doesNotMatch(text, /停用用例的事项（虚构）的材料/);
});

/** 以在途任务的身份，经本机真实闸门发请求。status：发完之后把任务放到哪个状态。 */
async function askGate(m: Member, matterId: string, route: "search" | "fetch" | "v1/chat/completions", bodies: unknown | unknown[], status = "cancelled"): Promise<{ status: number; text: string; run: string }> {
  const live = liveTaskIdentity({ kernel: m.k } as TestKernel, matterId, "sb");
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, scope: ["model:chat", "egress:search", "egress:fetch"] }, 300);
  const { socketPath } = await m.k.gate.ensure();
  try {
    let last = { status: 0, text: "" };
    for (const body of Array.isArray(bodies) ? bodies : [bodies])
      last = await new Promise((ok, bad) => {
        const rq = request({ socketPath, path: `/m/${matterId}/${route}`, method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } }, (res) => {
          let text = "";
          res.on("data", (c) => (text += c));
          res.on("end", () => ok({ status: res.statusCode!, text }));
        });
        rq.on("error", bad);
        rq.end(JSON.stringify(body));
      });
    return { ...last, run: live.rid };
  } finally {
    m.k.db.run(`UPDATE attempts SET status = ? WHERE attempt_id = ?`, [status, live.aid]);
    m.k.db.run(`UPDATE runs SET status = ? WHERE run_id = ?`, [status, live.rid]);
  }
}

test("按事项关闭外部检索：关了之后本机真实闸门拒发检索与网址，别的事项照常；恢复要另一个人同意", { timeout: 600_000 }, async () => {
  const auth = { basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同（虚构）第 12 条" };
  const mk = async (title: string) => (await call(owner.k, "matters.create", { title, stance: "原告", consent_status: "agreed", ...auth })).matter.matter_id;
  const [a, b] = [await mk("关检索的事项（虚构）"), await mk("照常的事项（虚构）")];
  assert.equal((await call(owner.k, "matters.get", { matter_id: a })).matter.search_blocked, false);
  assert.deepEqual(await call(owner.k, "matters.search_block", { matter_id: a, blocked: true }), { blocked: true, pending: false });
  assert.equal((await call(owner.k, "matters.get", { matter_id: a })).matter.search_blocked, true);
  for (const [route, body] of [["search", { query: "买卖合同 逾期交货 违约金 调减" }], ["fetch", { url: "https://www.court.gov.cn/" }]] as const) {
    const no = await askGate(owner, a, route, body);
    assert.equal(no.status, 403, no.text);
    assert.match(no.text, /这个事项关了外部检索/);
  }
  assert.doesNotMatch((await askGate(owner, b, "search", { query: "买卖合同 逾期交货 违约金 调减" })).text, /这个事项关了外部检索/);
  const r = await call(owner.k, "matters.search_block", { matter_id: a, blocked: false });
  assert.deepEqual(r, { blocked: true, pending: true }, "申请恢复：同意之前仍然关着");
  assert.equal((await askGate(owner, a, "search", { query: "违约金 调减" })).status, 403);
});

test("系统失败的用量返还：用过的请求按账本核实后返还；交出过文件的、律师自己停的、额度用完的都不报", { timeout: 600_000 }, async () => {
  assert.deepEqual(
    [
      systemFailureOf("failed", agentFailureText(null, "provider 502")),
      systemFailureOf("failed", agentFailureText(null, "429 rate limit")),
      systemFailureOf("timed_out", "x"),
      systemFailureOf("failed", agentFailureText(null, "[kwl:quota_exhausted] 本期 AI 额度已用完")),
      systemFailureOf("failed", agentFailureText(null, "[kwl:seat_session_inactive]")),
      systemFailureOf("cancelled", null),
      systemFailureOf("partial", "AI 服务暂时连不上，任务没有完成"),
    ],
    ["upstream_failed", "upstream_failed", "timed_out", null, null, null, null],
  );
  const mid = (await call(owner.k, "matters.create", { title: "返还用例（虚构）", stance: "原告", consent_status: "agreed", basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同（虚构）第 12 条" })).matter.matter_id;
  await call(owner.k, "control_plane.sync");
  const ask = (content: string) => ({ model: "legal/k3", messages: [{ role: "user", content }] });
  let n = 0;
  t.cloud.model.script = () => ((n += 1) > 1 ? { status: 503, content: "down" } : null);
  const r = await askGate(owner, mid, "v1/chat/completions", [ask("整理买卖合同里的付款条件。".repeat(40)), ask("继续")], "failed");
  t.cloud.model.script = null;
  assert.ok(r.status >= 500, r.text);
  await t.cloud.quota.flush();
  const tid = owner.k.identity.tenantId;
  assert.equal(queueRefund(owner.k.db, tid, r.run, 1, "upstream_failed"), true);
  assert.deepEqual(refundOf(owner.k.db, tid, r.run, 1), { state: "sending", share: null });
  await t.syncAll(owner);
  const done = refundOf(owner.k.db, tid, r.run, 1)!;
  assert.equal(done.state, "done", JSON.stringify(owner.k.db.get(`SELECT * FROM cp_outbox WHERE kind = 'refund'`)));
  assert.ok(done.share! > 0);
  assert.equal((await call(owner.k, "runs.get", { run_id: r.run })).run.refund.state, "done");
  const body = owner.k.db.get<{ b: string }>(`SELECT body_json AS b FROM cp_outbox WHERE kind = 'refund'`)!.b;
  assert.ok(!body.includes(mid) && !body.includes("返还用例"), "只有请求编号与原因代号");
  // 交出过文件的不报
  const kept = await askGate(owner, mid, "v1/chat/completions", ask("再来一次"), "failed");
  owner.k.db.run(`INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, created_by) VALUES ('artv_refund', ?, ?, ?, 'agent_report', 1, 'internal', 'draft', 'x.docx', 'x', 'x', ?)`, [tid, mid, kept.run, owner.uid]);
  assert.equal(queueRefund(owner.k.db, tid, kept.run, 1, "upstream_failed"), false);
});

test("期限单人确认：风控放宽后随治理文件到各台电脑，登记人自己确认即算；上诉期照样要第二人；改回即恢复", { timeout: 600_000 }, async () => {
  const mid = await shared("期限放宽的事项（虚构）", risk); // 丙在前面的用例里已停用
  const yesterday = new Date(Date.now() + 8 * 3600_000 - 86_400_000).toISOString().slice(0, 10);
  for (const doc_type of ["complaint", "judgment"]) await call(owner.k, "services.set", { matter_id: mid, doc_type, served_on: yesterday, served_to: "当事人本人", served_how: "邮寄送达" });
  const state = async (m: Member) => {
    const b = await call(m.k, "deadlines.board", { matter_id: mid });
    const of = (k: string) => b.deadlines.find((d: any) => d.rule_kind === k)?.confirm_state;
    return [b.relaxed, of("defense_first_instance"), of("appeal_judgment")];
  };
  assert.deepEqual(await state(owner), [[], "pending", "pending"]);
  const set = async (types: string[]) => {
    t.tenant.governance.single_confirm = types.map((type) => ({ type, at: new Date().toISOString(), by: risk.uid })) as any;
    await t.cloud.feed.refresh();
    await t.syncAll(owner, risk);
  };
  await set(["litigation"]);
  const [relaxed, defense, appeal] = await state(owner);
  assert.deepEqual(relaxed, ["litigation"]);
  assert.notEqual(defense, "pending");
  assert.equal(appeal, "pending", "上诉期是丧权期限，不能单人");
  await set([]);
  assert.deepEqual(await state(owner), [[], "pending", "pending"]);
});

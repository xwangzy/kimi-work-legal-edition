/**
 * 第 75 批（V49）客户活跃与留存指标 P1：律师端使用统计发件箱（services/activity-outbox.ts；设计 A3 §3.3、§3.8、§5.6 P1/P2/P6；
 * 契约 POST /v1/devices/activity）。
 *
 * 发件箱本身（裸账本）：
 *  A1 同一事务：业务事务回滚，事件也不在；提交才在。
 *  A2 幂等：同一业务事实无论记几次只有一行、同一编号；编号 22 位、由本机随机钥算出（换一把钥编号不同、看不出本机编号）；
 *     重新运行（runs.retry 审计）后的结束事件是新的一条（attempt 2）。
 *  A3 字段白名单：多余字段（编号、标题、文件名）丢掉；越界、错枚举不写；库里被改坏的行不发、标 invalid；成果份数封顶 20。
 *  A4 时刻截到分钟。
 *  A5 清理：已发 / 已丢弃满 7 天删；40 天没发出的标 too_old，再 7 天删。
 *  A6 上下文为空（所内节点、待激活）什么都不写；示例事项与 sample- 幂等键不写。
 *  A7 转交所内节点的任务由发起成员的电脑在入队时记 task.started。
 * 发送（控制面客户端 + 替身云端）：
 *  C1 断网攒着、恢复后补发；同步结果不受这一步影响。
 *  C2 404（含非 JSON 应答）与闸门不放行：北京时间当天不再试，次日 0 点起再试。
 *  C3 accepted 与 duplicate 标已发；dropped 记原因；答复里不是这一批的编号不理；答复里没提到的留着下次发。
 *  C4 整批 400 activity_invalid：被拒满 3 次丢弃（rejected）。
 *  C5 每批至多 200 条；请求体顶层只有 tid、events，每条按类型白名单；同步日志带 activity_sent / activity_pending。
 * 内核端到端（mock 模型）：
 *  K1 起任务 → 结束 → 再起（matter_first 只有第一个为真）→ 批准 → 下载；内部稿外发被拒不记；退回不记；隐私断言（事项标题、
 *     文件名、问题原文、各类编号、方法代码都不在发件箱任何一列）；activity_key 在 keys/ 下；诊断包只有条数。
 *  K2 取消（runs.cancel）记一条 cancelled；再取消被拒不重记。
 *  K3 失败（执行器终态）→ 重新运行 → 成功：同一任务两条结束事件（attempt 1 failed、attempt 2 succeeded），开始事件只有一条。
 *  K4 示例事项（自动整理案卷 sample- 键、律师在示例事项里起的任务、示例成果的下载）与普通事项里 sample- 键的任务都不记。
 *  K5 所内节点（证书角色 node）：不生成 activity_key、不写发件箱。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b75-activity-outbox-secret-0123456789";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDocx } from "@zr-legal/docx-engine";
import { SoftwareSigner } from "@zr-legal/keys";
import { slog } from "@zr-legal/safe-log";
import { KernelDb } from "../src/db.ts";
import { ControlPlaneClient } from "../src/control-plane/client.ts";
import {
  ACTIVITY_KEY_FILE,
  ActivityOutbox,
  activityCounts,
  activityEventId,
  loadOrCreateActivityKey,
  noteActivity,
  noteDeliverableApproved,
  noteDeliverableExported,
  noteNodeTaskStarted,
  noteTaskFinished,
  noteTaskStarted,
  pendingActivity,
  pruneActivity,
  type ActivityContext,
} from "../src/services/activity-outbox.ts";
import { decideAllCitations, importBytes, LAWDB_FIXTURE, makeKernel, runScenario, waitRun } from "./helpers.ts";

const KEY = Buffer.alloc(32, 7);
const T = "ten_b75";
const ME = "usr_b75_me";
const DAY = 86_400_000;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;

function bareDb(): KernelDb {
  const db = new KernelDb(join(mkdtempSync(join(tmpdir(), "kwl-b75-act-")), "l.db"));
  db.migrate();
  db.db.pragma("foreign_keys = OFF");
  return db;
}
const insertRun = (db: KernelDb, runId: string, matterId = "mat_b75", key = `k-${runId}`, status = "running") =>
  db.run(`INSERT INTO runs (run_id, tenant_id, matter_id, scenario, workflow_version, status, idempotency_key, created_by) VALUES (?,?,?,?,?,?,?,?)`, [runId, T, matterId, "s1.contract_review", "1", status, key, ME]);
let avSeq = 0;
const insertArtifact = (db: KernelDb, avId: string, runId: string | null, matterId = "mat_b75", status = "draft") =>
  db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [avId, T, matterId, runId, "s1_opinion", ++avSeq, "internal", status, `${avId}.docx`, "0".repeat(64), `blob:${avId}`, ME],
  );
const outbox = (db: KernelDb) => db.all<{ event_id: string; type: string; at: string; attrs: string; created_at: string; sent_at: string | null; attempts: number; dropped: string | null; dropped_at: string | null }>(`SELECT * FROM activity_outbox ORDER BY created_at, rowid`, []);
const count = (db: KernelDb) => db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM activity_outbox`, [])!.n;

// ─── 发件箱本身 ───

test("A1 同一事务：业务事务回滚则事件也不在；提交才在", () => {
  const db = bareDb();
  const ctx: ActivityContext = { key: KEY };
  assert.throws(
    () =>
      db.tx(() => {
        insertRun(db, "run_a1");
        assert.ok(noteTaskStarted(db, ctx, "run_a1"));
        assert.equal(count(db), 1, "事务里可见");
        throw new Error("业务写入失败");
      }),
    /业务写入失败/,
  );
  assert.equal(count(db), 0, "回滚后发件箱里没有这条");
  assert.equal(db.get(`SELECT 1 AS x FROM runs WHERE run_id = 'run_a1'`, []), undefined);
  db.tx(() => {
    insertRun(db, "run_a1");
    noteTaskStarted(db, ctx, "run_a1");
  });
  assert.equal(count(db), 1);
  // 嵌套事务（保存点）里写、外层回滚：同样不在
  assert.throws(() =>
    db.tx(() => {
      db.tx(() => {
        insertRun(db, "run_a1b");
        noteTaskStarted(db, ctx, "run_a1b");
      });
      throw new Error("外层失败");
    }),
  );
  assert.equal(count(db), 1);
});

test("A2 幂等：同一事实一行、同一编号；编号由本机随机钥算出；重新运行后的结束事件是新的一条", () => {
  const db = bareDb();
  const ctx: ActivityContext = { key: KEY };
  insertRun(db, "run_a2");
  const a = noteTaskStarted(db, ctx, "run_a2");
  const b = noteTaskStarted(db, ctx, "run_a2");
  assert.ok(a && ID_RE.test(a));
  assert.equal(a, b);
  assert.equal(a, activityEventId(KEY, "task.started", "run_a2"));
  assert.notEqual(a, activityEventId(randomBytes(32), "task.started", "run_a2"), "换一把钥编号不同（不同电脑、账号档案之间不可关联）");
  assert.notEqual(a, activityEventId(KEY, "task.finished", "run_a2", "1"), "标签区分类型");
  assert.ok(!a!.includes("run_a2"));
  // 结束事件：执行器崩溃恢复后再结算一次（同一 run、同一次运行）→ 仍是一行
  const f1 = noteTaskFinished(db, ctx, "run_a2", "failed");
  const f1b = noteTaskFinished(db, ctx, "run_a2", "failed");
  assert.equal(f1, f1b);
  assert.equal(count(db), 2);
  // 律师“重新运行”（审计 run.retry）→ 第 2 次运行的结束事件是新的一条
  db.run(`INSERT INTO audit_events (tenant_id, actor_id, action, object_kind, object_id) VALUES (?,?,?,?,?)`, [T, ME, "run.retry", "run", "run_a2"]);
  const f2 = noteTaskFinished(db, ctx, "run_a2", "succeeded");
  assert.notEqual(f2, f1);
  assert.equal(f2, activityEventId(KEY, "task.finished", "run_a2", "2"));
  const rows = outbox(db).filter((r) => r.type === "task.finished");
  assert.deepEqual(rows.map((r) => JSON.parse(r.attrs)), [
    { result: "failed", deliverables: 0, attempt: 1 },
    { result: "succeeded", deliverables: 0, attempt: 2 },
  ]);
  // 确认、导出：成果版本 / 交付编号各一行
  insertArtifact(db, "av_a2", "run_a2");
  assert.equal(noteDeliverableApproved(db, ctx, "av_a2"), noteDeliverableApproved(db, ctx, "av_a2"));
  const d1 = noteDeliverableExported(db, ctx, "dlv_1", "av_a2", "download");
  const d2 = noteDeliverableExported(db, ctx, "dlv_2", "av_a2", "download");
  assert.notEqual(d1, d2, "每次导出（每条交付记录）各算一次");
  assert.equal(count(db), 6);
});

test("A3 字段白名单：多余字段丢掉；越界与错枚举不写；被改坏的行不发、标 invalid；成果份数封顶 20", () => {
  const db = bareDb();
  const ctx: ActivityContext = { key: KEY };
  noteActivity(db, ctx, "task.started", "run_w1", { matter_first: true, matter_id: "mat_secret", title: "机密标题", filename: "机密.docx", scenario: "s1.contract_review" });
  assert.deepEqual(JSON.parse(outbox(db)[0]!.attrs), { matter_first: true });
  for (const [type, attrs] of [
    ["task.started", { matter_first: "yes" }],
    ["task.finished", { result: "running", deliverables: 0, attempt: 1 }],
    ["task.finished", { result: "succeeded", deliverables: 21, attempt: 1 }],
    ["task.finished", { result: "succeeded", deliverables: 1.5, attempt: 1 }],
    ["task.finished", { result: "succeeded", deliverables: 0, attempt: 0 }],
    ["task.finished", { result: "succeeded", deliverables: 0, attempt: 21 }],
    ["deliverable.exported", { action: "archive" }],
    ["deliverable.exported", {}],
  ] as const) {
    assert.equal(noteActivity(db, ctx, type, `x-${Math.random()}`, attrs as Record<string, unknown>), null, `${type} ${JSON.stringify(attrs)}`);
  }
  insertArtifact(db, "av_w", null);
  assert.equal(noteDeliverableExported(db, ctx, "dlv_arch", "av_w", "archive"), null, "归档不算导出");
  assert.equal(count(db), 1);
  // 成果份数：只数这次运行、没被取代的成果版本，封顶 20
  insertRun(db, "run_many");
  for (let i = 0; i < 25; i++) insertArtifact(db, `av_m${i}`, "run_many");
  insertArtifact(db, "av_old", "run_many", "mat_b75", "superseded");
  noteTaskFinished(db, ctx, "run_many", "partial");
  insertRun(db, "run_three");
  for (let i = 0; i < 3; i++) insertArtifact(db, `av_t${i}`, "run_three");
  insertArtifact(db, "av_t_old", "run_three", "mat_b75", "superseded");
  noteTaskFinished(db, ctx, "run_three", "succeeded");
  const fin = outbox(db).filter((r) => r.type === "task.finished").map((r) => JSON.parse(r.attrs));
  assert.deepEqual(fin, [
    { result: "partial", deliverables: 20, attempt: 1 },
    { result: "succeeded", deliverables: 3, attempt: 1 },
  ]);
  // 库里被改坏的行（多了键、时刻不在整分）：发送前复核不发，标 invalid
  const bad1 = activityEventId(KEY, "deliverable.approved", "av_bad1");
  const bad2 = activityEventId(KEY, "deliverable.approved", "av_bad2");
  db.run(`INSERT INTO activity_outbox (event_id, type, at, attrs, created_at) VALUES (?,?,?,?,?)`, [bad1, "deliverable.approved", "2026-12-03T01:02:00.000Z", JSON.stringify({ title: "机密" }), "2026-12-03T01:02:03.000Z"]);
  db.run(`INSERT INTO activity_outbox (event_id, type, at, attrs, created_at) VALUES (?,?,?,?,?)`, [bad2, "deliverable.approved", "2026-12-03T01:02:03.000Z", "{}", "2026-12-03T01:02:04.000Z"]);
  const wire = pendingActivity(db);
  assert.ok(!wire.some((w) => w.id === bad1 || w.id === bad2));
  assert.equal(wire.length, 3);
  const c = activityCounts(db);
  assert.equal(c.dropped.invalid, 2);
  assert.equal(c.pending, 3);
});

test("A4 时刻截到分钟（发出的 at 只到分钟；本机 created_at 只用于排序与清理，不发出）", () => {
  const db = bareDb();
  const t = Date.parse("2026-12-03T05:34:56.789Z");
  noteActivity(db, { key: KEY, now: () => t }, "deliverable.approved", "av_m", {});
  const r = outbox(db)[0]!;
  assert.equal(r.at, "2026-12-03T05:34:00.000Z");
  const w = pendingActivity(db)[0]!;
  assert.deepEqual(Object.keys(w).sort(), ["at", "id", "type"]);
  assert.equal(w.at, "2026-12-03T05:34:00.000Z");
});

test("A5 清理：已发 / 已丢弃满 7 天删；40 天没发出的标 too_old，再 7 天后删", () => {
  const db = bareDb();
  const now = Date.parse("2026-12-03T04:00:00.000Z");
  const iso = (ms: number) => new Date(ms).toISOString();
  const minute = (ms: number) => new Date(Math.floor(ms / 60_000) * 60_000).toISOString();
  const add = (id: string, atMs: number, o: { sent?: number; dropped?: [string, number] } = {}) =>
    db.run(`INSERT INTO activity_outbox (event_id, type, at, attrs, created_at, sent_at, dropped, dropped_at) VALUES (?,?,?,?,?,?,?,?)`, [
      activityEventId(KEY, "deliverable.approved", id),
      "deliverable.approved",
      minute(atMs),
      "{}",
      iso(atMs),
      o.sent !== undefined ? iso(o.sent) : null,
      o.dropped ? o.dropped[0] : null,
      o.dropped ? iso(o.dropped[1]) : null,
    ]);
  add("sent8", now - 9 * DAY, { sent: now - 8 * DAY });
  add("sent6", now - 6 * DAY, { sent: now - 6 * DAY });
  add("old41", now - 41 * DAY);
  add("old39", now - 39 * DAY);
  add("drop8", now - 9 * DAY, { dropped: ["rate_limited", now - 8 * DAY] });
  add("drop6", now - 6 * DAY, { dropped: ["rate_limited", now - 6 * DAY] });
  const r = pruneActivity(db, now);
  assert.deepEqual(r, { too_old: 1, deleted: 2 });
  const id = (k: string) => activityEventId(KEY, "deliverable.approved", k);
  const left = new Map(outbox(db).map((x) => [x.event_id, x]));
  assert.ok(!left.has(id("sent8")) && !left.has(id("drop8")));
  assert.ok(left.get(id("sent6"))?.sent_at);
  assert.equal(left.get(id("old41"))?.dropped, "too_old");
  assert.equal(left.get(id("old39"))?.dropped, null);
  assert.equal(left.get(id("drop6"))?.dropped, "rate_limited");
  assert.equal(pendingActivity(db, 200, now).length, 1, "too_old 的不再发");
  // 再过 8 天：too_old 那条（dropped_at = 当时）与其余已发 / 丢弃的都删；old39 这时也超过 40 天 → too_old
  const r2 = pruneActivity(db, now + 8 * DAY);
  assert.deepEqual(r2, { too_old: 1, deleted: 3 });
  assert.deepEqual(outbox(db).map((x) => [x.event_id, x.dropped]), [[id("old39"), "too_old"]]);
});

test("A6 上下文为空（所内节点、待激活）不写；示例事项与 sample- 幂等键不写", () => {
  const db = bareDb();
  insertRun(db, "run_n");
  insertArtifact(db, "av_n", "run_n");
  for (const ctx of [null, undefined]) {
    assert.equal(noteTaskStarted(db, ctx, "run_n"), null);
    assert.equal(noteTaskFinished(db, ctx, "run_n", "succeeded"), null);
    assert.equal(noteDeliverableApproved(db, ctx, "av_n"), null);
    assert.equal(noteDeliverableExported(db, ctx, "dlv_n", "av_n", "download"), null);
    assert.equal(noteActivity(db, ctx, "deliverable.approved", "av_n", {}), null);
  }
  const ctx: ActivityContext = { key: KEY };
  // 示例事项（含已移除的）
  db.run(`INSERT INTO sample_matters (matter_id, installed_at, removed_at) VALUES (?,?,?)`, ["mat_sample", "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"]);
  insertRun(db, "run_s", "mat_sample");
  insertArtifact(db, "av_s", "run_s", "mat_sample");
  // 普通事项里幂等键 sample- 开头的任务及其成果
  insertRun(db, "run_k", "mat_b75", "sample-casefile-mat_b75");
  insertArtifact(db, "av_k", "run_k");
  for (const [run, av] of [
    ["run_s", "av_s"],
    ["run_k", "av_k"],
  ] as const) {
    assert.equal(noteTaskStarted(db, ctx, run), null, run);
    assert.equal(noteTaskFinished(db, ctx, run, "succeeded"), null, run);
    assert.equal(noteDeliverableApproved(db, ctx, av), null, av);
    assert.equal(noteDeliverableExported(db, ctx, `dlv_${av}`, av, "download"), null, av);
  }
  assert.equal(count(db), 0);
});

test("A7 转交所内节点的任务：发起成员的电脑在入队时记 task.started（matter_first 同样按本机这个事项）；示例与 sample- 不记", () => {
  const db = bareDb();
  const ctx: ActivityContext = { key: KEY };
  const a = noteNodeTaskStarted(db, ctx, "ntk_1", "mat_empty", ME, "node-enq-1");
  assert.equal(a, activityEventId(KEY, "task.started", "ntk_1"));
  insertRun(db, "run_n7", "mat_busy");
  noteNodeTaskStarted(db, ctx, "ntk_2", "mat_busy", ME, "node-enq-2");
  assert.deepEqual(outbox(db).map((r) => JSON.parse(r.attrs)), [{ matter_first: true }, { matter_first: false }]);
  assert.equal(noteNodeTaskStarted(db, ctx, "ntk_3", "mat_empty2", ME, "sample-x"), null);
  db.run(`INSERT INTO sample_matters (matter_id, installed_at) VALUES (?,?)`, ["mat_sample7", "2026-12-01T00:00:00Z"]);
  assert.equal(noteNodeTaskStarted(db, ctx, "ntk_4", "mat_sample7", ME, "node-enq-4"), null);
  assert.equal(noteNodeTaskStarted(db, null, "ntk_5", "mat_empty3", ME, "node-enq-5"), null);
  assert.equal(count(db), 2);
});

// ─── 发送 ───

/** 只实现同步用到的那几项的治理替身（同 b74-seat-wait）。 */
function fakeGov() {
  let token: string | null = "tok_0";
  const ok = () => ({ accepted: true, changed: false });
  return {
    exitMode: () => null,
    seatInfo: () => ({ sid: "seat_1", expires_at: null, renew_due: false }),
    seatToken: () => token,
    applyLicense: ok,
    applySalt: ok,
    applyDirectory: ok,
    applyPolicy: ok,
    applyConnectors: ok,
    applySeatToken: (t: string) => {
      token = t;
      return { accepted: true, changed: true };
    },
    seatRevokedByControlPlane: () => {
      token = null;
    },
    pendingActions: () => [],
    pendingSeatReleases: () => [],
    markActionResult: () => undefined,
    markSeatRelease: () => undefined,
    pendingSummaries: () => [],
    markSummaryPushed: () => undefined,
    alert: () => undefined,
    applyRevocationNotice: ok,
  };
}

type Reply = { ok: true; status: number; body: string } | { ok: false; reason: string };
const json = (status: number, body: unknown): Reply => ({ ok: true, status, body: JSON.stringify(body) });

function sender(db: KernelDb, clock: { t: number }) {
  const st = { calls: [] as { events: any[]; body: string; tid: unknown }[], reply: (_ev: any[]): Reply => json(200, { accepted: _ev.map((e) => e.id), duplicate: [], dropped: [], server_time: new Date(clock.t).toISOString() }) };
  const relay = async (req: { method: string; path: string; body: string }) => {
    if (req.path === "/v1/devices/register") return json(200, { ok: true, directory_version: 1, seat: "seat_1" });
    if (req.path === "/v1/seat-token") return json(200, { token: "tok_1" });
    if (req.path === "/v1/devices/activity") {
      assert.equal(req.method, "POST");
      const b = JSON.parse(req.body);
      st.calls.push({ events: b.events, body: req.body, tid: b.tid });
      return st.reply(b.events);
    }
    return json(200, {});
  };
  const cp = new ControlPlaneClient({
    gov: fakeGov() as never,
    relay: relay as never,
    tenantId: T,
    device: { deviceId: "dev_b75_a", cert: {} as never, signer: new SoftwareSigner(generateKeyPairSync("ed25519").privateKey) as never },
    firstSyncRetryMs: [],
    now: () => clock.t,
    activity: new ActivityOutbox(db, () => clock.t),
  });
  return { cp, st };
}

function seed(db: KernelDb, n: number, t: number, prefix = "av"): string[] {
  const ctx: ActivityContext = { key: KEY, now: () => t };
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(noteActivity(db, ctx, "deliverable.approved", `${prefix}_${i}`, {})!);
  return ids;
}

test("C1 断网攒着、恢复后补发；这一步失败不影响同步结果", async () => {
  const db = bareDb();
  const clock = { t: Date.parse("2026-12-03T02:00:00.000Z") };
  const { cp, st } = sender(db, clock);
  const ids = seed(db, 3, clock.t);
  st.reply = () => ({ ok: false, reason: "gate_unreachable" });
  for (let i = 0; i < 3; i++) {
    const r = await cp.sync();
    assert.equal(r.steps.register, "ok");
    assert.equal(r.steps.activity, "gate_unreachable");
    assert.equal(r.ok, true, "使用统计这一步不影响同步是否成功");
    clock.t += 10 * 60_000;
  }
  assert.equal(st.calls.length, 3, "断网时每次同步都再试（不按 404 处理）");
  assert.deepEqual(outbox(db).map((r) => [r.sent_at, r.attempts, r.dropped]), ids.map(() => [null, 0, null]), "留在发件箱、没有记成被拒");
  // 又记了一条，网络恢复：一批补发
  ids.push(...seed(db, 1, clock.t, "later"));
  st.reply = (ev) => json(200, { accepted: ev.map((e) => e.id), duplicate: [], dropped: [], server_time: "x" });
  const r = await cp.sync();
  assert.equal(r.steps.activity, "sent:4");
  assert.deepEqual(st.calls.at(-1)!.events.map((e) => e.id), ids);
  assert.ok(outbox(db).every((x) => x.sent_at && x.attempts === 1));
  assert.equal((await cp.sync()).steps.activity, "sent:0", "没有待发的不请求");
  assert.equal(st.calls.length, 4);
});

test("C2 404（含非 JSON 应答）与闸门不放行：北京时间当天不再试，次日 0 点起再试", async () => {
  for (const reply of [json(404, { error: { code: "not_found" } }), { ok: true as const, status: 404, body: "Not Found" }, { ok: false as const, reason: "cp_path_not_allowed" }]) {
    const db = bareDb();
    // 北京时间 12-03 18:00（UTC 10:00）；下一个北京自然日 0 点 = UTC 12-03 16:00
    const clock = { t: Date.parse("2026-12-03T10:00:00.000Z") };
    const { cp, st } = sender(db, clock);
    seed(db, 2, clock.t);
    st.reply = () => reply;
    const r = await cp.sync();
    assert.equal(r.steps.activity, "unsupported", JSON.stringify(reply));
    assert.equal(r.ok, true);
    assert.equal(st.calls.length, 1);
    for (const at of ["2026-12-03T10:10:00.000Z", "2026-12-03T13:00:00.000Z", "2026-12-03T15:59:59.000Z"]) {
      clock.t = Date.parse(at);
      assert.equal((await cp.sync()).steps.activity, "unsupported");
    }
    assert.equal(st.calls.length, 1, "当天不再请求");
    assert.equal(activityCounts(db).pending, 2, "事件留在发件箱");
    assert.ok(outbox(db).every((x) => x.attempts === 0 || reply.ok), "闸门不放行不算云端答复");
    clock.t = Date.parse("2026-12-03T16:00:00.000Z");
    st.reply = (ev) => json(200, { accepted: ev.map((e) => e.id), duplicate: [], dropped: [] });
    assert.equal((await cp.sync()).steps.activity, "sent:2", "北京时间次日 0 点起再试");
    assert.equal(st.calls.length, 2);
  }
});

test("C3 accepted 与 duplicate 标已发；dropped 记原因；不是这一批的编号不理；没提到的下次再发", async () => {
  const db = bareDb();
  const clock = { t: Date.parse("2026-12-03T02:00:00.000Z") };
  const { cp, st } = sender(db, clock);
  const [e1, e2, e3, e4, e5, e6] = seed(db, 6, clock.t);
  const stranger = activityEventId(KEY, "deliverable.approved", "not-in-batch");
  st.reply = () =>
    json(200, {
      accepted: [e1, stranger],
      duplicate: [e2],
      dropped: [
        { id: e3, reason: "too_old" },
        { id: e4, reason: "rate_limited" },
        { id: e5, reason: "made_up_reason" },
        { id: stranger, reason: "too_old" },
      ],
      server_time: new Date(clock.t).toISOString(),
    });
  const r = await cp.sync();
  assert.equal(r.steps.activity, "sent:2");
  const by = new Map(outbox(db).map((x) => [x.event_id, x]));
  assert.ok(by.get(e1!)!.sent_at && by.get(e2!)!.sent_at, "accepted 与 duplicate 都算已发");
  assert.equal(by.get(e3!)!.dropped, "too_old");
  assert.equal(by.get(e4!)!.dropped, "rate_limited");
  assert.equal(by.get(e5!)!.dropped, "rejected", "不认识的原因记 rejected");
  assert.equal(by.get(e6!)!.sent_at, null);
  assert.equal(by.get(e6!)!.dropped, null);
  assert.equal(by.get(e6!)!.attempts, 1);
  assert.deepEqual(activityCounts(db), { pending: 1, sent: 2, dropped: { too_old: 1, rate_limited: 1, rejected: 1, invalid: 0 } });
  // 下次同步只发没提到的那条；丢弃的不再发
  st.reply = (ev) => json(200, { accepted: [], duplicate: ev.map((e) => e.id), dropped: [] });
  assert.equal((await cp.sync()).steps.activity, "sent:1");
  assert.deepEqual(st.calls.at(-1)!.events.map((e) => e.id), [e6]);
});

test("C4 整批 400 activity_invalid：被拒满 3 次丢弃（rejected）；其它错误照常下次再试", async () => {
  const db = bareDb();
  const clock = { t: Date.parse("2026-12-03T02:00:00.000Z") };
  const { cp, st } = sender(db, clock);
  seed(db, 2, clock.t);
  st.reply = () => json(400, { error: { code: "activity_invalid", message: "事件不合格" } });
  assert.equal((await cp.sync()).steps.activity, "rejected:0");
  assert.equal((await cp.sync()).steps.activity, "rejected:0");
  assert.deepEqual(outbox(db).map((x) => x.attempts), [2, 2]);
  assert.equal((await cp.sync()).steps.activity, "rejected:2");
  assert.equal(activityCounts(db).dropped.rejected, 2);
  assert.equal((await cp.sync()).steps.activity, "sent:0");
  assert.equal(st.calls.length, 3);
  // 403（例如设备已吊销）：记一次答复，事件留着
  seed(db, 1, clock.t, "more");
  st.reply = () => json(403, { error: { code: "device_revoked" } });
  assert.equal((await cp.sync()).steps.activity, "device_revoked");
  assert.equal(activityCounts(db).pending, 1);
});

test("C5 每批至多 200 条；请求体只有 tid、events，每条按类型白名单；同步日志带 activity_sent / activity_pending", async () => {
  const db = bareDb();
  const clock = { t: Date.parse("2026-12-03T02:00:00.000Z") };
  const { cp, st } = sender(db, clock);
  const ctx: ActivityContext = { key: KEY, now: () => clock.t };
  seed(db, 226, clock.t);
  noteActivity(db, ctx, "task.started", "run_c5", { matter_first: true });
  noteActivity(db, ctx, "task.finished", "run_c5", { result: "succeeded", deliverables: 2, attempt: 1 }, "1");
  noteActivity(db, ctx, "deliverable.exported", "dlv_c5", { action: "external_send" });
  noteActivity(db, ctx, "deliverable.exported", "dlv_c5b", { action: "download" });
  const r1 = await cp.sync();
  assert.equal(r1.steps.activity, "sent:200");
  const log1 = slog.recent.filter((x) => x.code === "KERNEL_CP_SYNC").at(-1)!;
  assert.equal(log1.f.activity_sent, 200);
  assert.equal(log1.f.activity_pending, 30);
  const r2 = await cp.sync();
  assert.equal(r2.steps.activity, "sent:30");
  assert.equal(slog.recent.filter((x) => x.code === "KERNEL_CP_SYNC").at(-1)!.f.activity_pending, 0);
  assert.deepEqual(st.calls.map((c) => c.events.length), [200, 30]);
  const keysOf: Record<string, string[]> = {
    "task.started": ["at", "id", "matter_first", "type"],
    "task.finished": ["at", "attempt", "deliverables", "id", "result", "type"],
    "deliverable.approved": ["at", "id", "type"],
    "deliverable.exported": ["action", "at", "id", "type"],
  };
  const seen = new Set<string>();
  for (const c of st.calls) {
    assert.deepEqual(Object.keys(JSON.parse(c.body)).sort(), ["events", "tid"]);
    assert.equal(c.tid, T);
    assert.ok(Buffer.byteLength(c.body) <= 64 * 1024, `请求体 ${Buffer.byteLength(c.body)} 字节`);
    for (const e of c.events) {
      assert.deepEqual(Object.keys(e).sort(), keysOf[e.type], JSON.stringify(e));
      assert.match(e.id, ID_RE);
      assert.match(e.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/);
      seen.add(e.type);
    }
  }
  assert.equal(seen.size, 4);
  assert.equal(activityCounts(db).sent, 230);
});

// ─── 内核端到端（mock 模型） ───

const CANARY_TITLE = "使用统计金丝雀事项QX7731";
const CANARY_FILE = "金丝雀协议FN5512.docx";
const CANARY_Q = "金丝雀问题QQ9043 保密义务";

test("K1～K3 内核端到端：起任务、结束、再起、批准、下载、取消、失败后重新运行；隐私断言；activity_key 与诊断包", { timeout: 420_000 }, async () => {
  const tk = await makeKernel({}, "b75-act-firm");
  const { inv, kernel } = tk;
  try {
    const keyFile = join(kernel.config.workspaceDir, "keys", ACTIVITY_KEY_FILE);
    assert.ok(existsSync(keyFile), "activity_key 在本档案工作区的 keys/ 下");
    const key = loadOrCreateActivityKey(join(kernel.config.workspaceDir, "keys")); // 已有即读出（不换新）
    assert.equal(key.length, 32);
    assert.equal(count(kernel.db), 0);

    // K1
    const { matter } = await inv("matters.create", { title: CANARY_TITLE, stance: "受让方", consent_status: "not_required", key_dates: { analysis_as_of: "2026-10-01" } });
    const buf = createDocx("协议", [{ heading: "第七条", paragraphs: ["7.1 乙方应当遵守《律师法》第三十八条规定的保密义务。"] }]);
    const doc = await importBytes(inv, matter.matter_id, CANARY_FILE, buf, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    const d1 = await runScenario(inv, matter.matter_id, "s1.contract_review", { document_version_ids: [doc.document_version_id], topic_hint: CANARY_Q }, 90_000);
    assert.equal(d1.run.status, "succeeded");
    const live1 = d1.artifacts.filter((a: any) => a.status !== "superseded").length;
    let rows = outbox(kernel.db);
    assert.deepEqual(rows.map((r) => [r.type, JSON.parse(r.attrs)]), [
      ["task.started", { matter_first: true }],
      ["task.finished", { result: "succeeded", deliverables: Math.min(20, live1), attempt: 1 }],
    ]);
    assert.ok(live1 >= 1);
    const d2 = await runScenario(inv, matter.matter_id, "s1.contract_review", { document_version_ids: [doc.document_version_id], topic_hint: CANARY_Q }, 90_000);
    assert.equal(d2.run.status, "succeeded");
    rows = outbox(kernel.db);
    assert.deepEqual(rows.slice(2).map((r) => [r.type, JSON.parse(r.attrs).matter_first ?? JSON.parse(r.attrs).result]), [
      ["task.started", false],
      ["task.finished", "succeeded"],
    ]);
    const v2 = d2.artifacts.find((a: any) => a.kind === "s1_opinion");
    await inv("review.submit", { artifact_version_id: v2.artifact_version_id });
    await decideAllCitations(inv, v2.artifact_version_id);
    await inv("review.approve", { artifact_version_id: v2.artifact_version_id, decision: "approved", expected_sha256: v2.sha256, checklist: { reviewed_open_items: true } });
    assert.equal(outbox(kernel.db).filter((r) => r.type === "deliverable.approved").length, 1);
    // 内部稿外发被拒：不记
    await assert.rejects(() => inv("deliveries.create", { artifact_version_id: v2.artifact_version_id, action: "external_send", audience: "client" }), (e: any) => e.code === "forbidden" || /内部稿/.test(e.message));
    const dl = await inv("deliveries.create", { artifact_version_id: v2.artifact_version_id, action: "download" });
    await inv("deliveries.create", { artifact_version_id: v2.artifact_version_id, action: "archive" });
    const exp = outbox(kernel.db).filter((r) => r.type === "deliverable.exported");
    assert.deepEqual(exp.map((r) => JSON.parse(r.attrs)), [{ action: "download" }], "归档不算导出；被拒的外发不记");
    assert.equal(exp[0]!.event_id, activityEventId(key, "deliverable.exported", dl.delivery_id), "编号按交付记录算");
    // 退回 v1（旧版本，提交复核后退回）：不记确认
    const v1 = d1.artifacts.find((a: any) => a.kind === "s1_opinion");
    await inv("review.submit", { artifact_version_id: v1.artifact_version_id }).catch(() => null);
    await inv("review.approve", { artifact_version_id: v1.artifact_version_id, decision: "rejected", expected_sha256: v1.sha256 }).catch(() => null);
    assert.equal(outbox(kernel.db).filter((r) => r.type === "deliverable.approved").length, 1, "退回不记");

    // K2 取消
    const cancelId = "run_b75_cancel";
    kernel.db.run(`INSERT INTO runs (run_id, tenant_id, matter_id, scenario, workflow_version, status, idempotency_key, created_by) VALUES (?,?,?,?,'v5.0.0-g0','queued',?,?)`, [
      cancelId,
      matter.tenant_id,
      matter.matter_id,
      "s1.contract_review",
      `b75-cancel-${Date.now()}`,
      matter.created_by,
    ]);
    await inv("runs.cancel", { run_id: cancelId, expected_version: 1, reason: "使用统计取消用例" });
    await assert.rejects(() => inv("runs.cancel", { run_id: cancelId, expected_version: 2, reason: "再取消" }));
    const cancelled = outbox(kernel.db).filter((r) => r.event_id === activityEventId(key, "task.finished", cancelId, "1"));
    assert.deepEqual(cancelled.map((r) => JSON.parse(r.attrs)), [{ result: "cancelled", deliverables: 0, attempt: 1 }]);

    // K3 失败（同意待取得 → 模型步骤被拦，执行器置 failed）→ 改为无需 → 重新运行 → 成功
    const { matter: m3 } = await inv("matters.create", { title: `${CANARY_TITLE}-重跑`, stance: "受让方", consent_status: "pending", model_endpoint: "standard", key_dates: { analysis_as_of: "2026-10-01" } });
    const doc3 = await importBytes(inv, m3.matter_id, CANARY_FILE, buf, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    const f = await runScenario(inv, m3.matter_id, "s1.contract_review", { document_version_ids: [doc3.document_version_id], topic_hint: CANARY_Q }, 90_000);
    assert.equal(f.run.status, "failed");
    await inv("matters.update", { matter_id: m3.matter_id, patch: { consent_status: "not_required" } });
    await inv("runs.retry", { run_id: f.run.run_id, expected_version: f.run.status_version });
    await new Promise((r) => setTimeout(r, 300));
    const ok = await waitRun(inv, f.run.run_id, 120_000);
    assert.equal(ok.run.status, "succeeded");
    const forRun = (type: "task.started" | "task.finished", variant?: string) => outbox(kernel.db).filter((r) => r.event_id === activityEventId(key, type, f.run.run_id, variant));
    assert.equal(forRun("task.started").length, 1, "重新运行不是新任务");
    assert.deepEqual(JSON.parse(forRun("task.started")[0]!.attrs), { matter_first: true });
    assert.deepEqual(JSON.parse(forRun("task.finished", "1")[0]!.attrs), { result: "failed", deliverables: 0, attempt: 1 });
    const fin2 = JSON.parse(forRun("task.finished", "2")[0]!.attrs);
    assert.equal(fin2.result, "succeeded");
    assert.equal(fin2.attempt, 2);
    assert.ok(fin2.deliverables >= 1);

    // 隐私断言：发件箱任何一列都没有事项标题、文件名、问题原文、各类编号与方法代码
    const all = kernel.db.all<Record<string, unknown>>(`SELECT * FROM activity_outbox`, []);
    assert.equal(all.length, 10, JSON.stringify(all.map((r) => r.type)));
    const blob = JSON.stringify(all);
    const forbidden = [
      CANARY_TITLE,
      "QX7731",
      CANARY_FILE,
      "FN5512",
      CANARY_Q,
      "QQ9043",
      "保密义务",
      "s1.contract_review",
      "contract_review",
      matter.matter_id,
      m3.matter_id,
      matter.tenant_id,
      matter.created_by,
      doc.document_version_id,
      doc3.document_version_id,
      d1.run.run_id,
      d2.run.run_id,
      f.run.run_id,
      cancelId,
      v1.artifact_version_id,
      v2.artifact_version_id,
      dl.delivery_id,
      kernel.config.firmSlug ?? "b75-act-firm",
    ];
    for (const s of forbidden) assert.ok(!blob.includes(String(s)), `发件箱里出现了 ${s}`);
    for (const r of all) {
      assert.match(String(r.at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/);
      assert.match(String(r.event_id), ID_RE);
    }

    // 诊断包：只有条数
    const diag = await inv("diagnostics.export", {});
    const text = Buffer.from(diag.data_base64, "base64").toString("utf8");
    const docJson = JSON.parse(text);
    assert.deepEqual(docJson.content.activity_outbox, { pending: 10, sent: 0, dropped: { too_old: 0, rate_limited: 0, rejected: 0, invalid: 0 } });
    for (const r of all) assert.ok(!text.includes(String(r.event_id)), "诊断包不含事件编号");
  } finally {
    await kernel.close();
  }
});

test("K4 示例事项（自动整理案卷、律师在示例事项里起的任务、示例成果的下载）与普通事项里 sample- 幂等键的任务都不记", { timeout: 300_000 }, async () => {
  const tk = await makeKernel({ ZR_DEMO_SAMPLES: "1" }, "b75-sample-firm");
  const { inv, kernel } = tk;
  try {
    const r = await inv("samples.install", {});
    assert.equal(r.installed, true);
    const litId = r.matter_ids[1];
    const lit = await inv("matters.get", { matter_id: litId });
    const auto = await waitRun(inv, lit.runs[0].run_id, 120_000);
    assert.equal(auto.run.status, "succeeded");
    assert.match(kernel.db.get<{ k: string }>(`SELECT idempotency_key AS k FROM runs WHERE run_id = ?`, [auto.run.run_id])!.k, /^sample-/);
    // 示例成果：批准不了也无妨，下载照常登记交付、但不记导出
    await inv("deliveries.create", { artifact_version_id: auto.artifacts[0].artifact_version_id, action: "download" });
    // 律师在示例事项（股权转让示例）里起的任务（普通幂等键）
    const eq = await inv("matters.get", { matter_id: r.matter_id });
    const d = await runScenario(inv, r.matter_id, "s1.contract_review", { document_version_ids: [eq.documents[0].document_version_id] }, 90_000);
    assert.ok(["succeeded", "partial", "failed"].includes(d.run.status), d.run.status);
    // 普通事项里幂等键 sample- 开头的任务
    const { matter } = await inv("matters.create", { title: "普通事项", stance: "受让方", consent_status: "not_required", key_dates: { analysis_as_of: "2026-10-01" } });
    const buf = createDocx("协议", [{ heading: "第一条", paragraphs: ["1.1 双方应当保密。"] }]);
    const doc = await importBytes(inv, matter.matter_id, "协议.docx", buf, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    const est = await inv("runs.estimate", { matter_id: matter.matter_id, scenario: "s1.contract_review", document_version_ids: [doc.document_version_id] });
    const run = await inv("runs.start", { matter_id: matter.matter_id, estimate_id: est.estimate_id, idempotency_key: `sample-b75-${Date.now()}` });
    const done = await waitRun(inv, run.run_id, 90_000);
    assert.equal(done.run.status, "succeeded");
    await inv("deliveries.create", { artifact_version_id: done.artifacts[0].artifact_version_id, action: "download" });
    assert.equal(count(kernel.db), 0, JSON.stringify(outbox(kernel.db)));
    // 对照：同一事项里普通幂等键的任务照常记
    await runScenario(inv, matter.matter_id, "s1.contract_review", { document_version_ids: [doc.document_version_id] }, 90_000);
    assert.deepEqual(outbox(kernel.db).map((x) => x.type), ["task.started", "task.finished"]);
    assert.deepEqual(JSON.parse(outbox(kernel.db)[0]!.attrs), { matter_first: true }, "sample- 键的任务不计入，也不算这个事项“之前的任务”");
  } finally {
    await kernel.close();
  }
});

test("K5 所内节点（证书角色 node）：不生成 activity_key、不写发件箱", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b75-node-"));
  const { createKernel } = await import("../src/index.ts");
  const kernel = await createKernel({
    dataDir: dir,
    firmSlug: "b75-node-firm",
    userSlug: "node",
    env: { ...process.env, ZR_MODEL_PROVIDER: "mock", ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ZR_INDEPENDENT_REVIEW: "off" },
  });
  try {
    assert.ok(kernel.db.get(`SELECT 1 AS x FROM devices WHERE role = 'node'`, []), "这台是证书角色 node 的节点设备");
    assert.ok(!existsSync(join(kernel.config.workspaceDir, "keys", ACTIVITY_KEY_FILE)), "节点不生成 activity_key");
    assert.equal(count(kernel.db), 0);
  } finally {
    await kernel.close();
  }
});

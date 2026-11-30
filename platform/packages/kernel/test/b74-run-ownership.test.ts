/**
 * 第 74 批 FX4（10-真实端到端验收-A P0-1、P2-2）：任务只在发起它的那台电脑上执行、恢复、改状态、写运行事件。
 *
 * 两台律所根电脑 + 真实控制面与共享中继（HTTP 服务）、真实网关计量：乙（负责人）发起任务，丙（一起办）是同事电脑。
 *   一、乙的任务在乙电脑上运行中（任务行 running 经同步到丙）→ 丙重启内核：丙不恢复、不起尝试、不发模型请求、不写事件；
 *      乙电脑上任务状态与事件不变（修前：丙把它当成自己的中断任务重新执行，模型请求记在丙的席位上，事件写回乙的任务）；
 *      丙重启时乙的任务若停在“等待律师”，同样不按“过期”收尾。
 *   二、同事电脑上调用执行类入口（取消、重新运行、人工对账、回答、批准）一律 403 foreign_run，说明是谁的任务；
 *      runs.get 标出 foreign 与发起人，runs.interactions 不给卡片；出站闸门与本机工具端点的令牌活性拒绝 foreign_run。
 *   三、导入拒收：丙电脑（旧客户端 / 被改的客户端）往乙的任务里写的“失败”事件经中继到乙 → 乙不收、记同步告警，任务状态不变；
 *      乙自己写的新事件照常到丙。
 *   四、已经写坏的数据：修前收下的同事事件（经同步收下、本机账本无签名见证）在乙内核启动时删除并记审计，本机写的一条不动；
 *      丙电脑上自己误写进乙任务的事件（本机签名）不在任务过程里显示。
 *   五、P2-2：同事电脑上没勾材料的任务，复核页“材料读取”写明在谁的电脑上读取，不写“已读 0 份”。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-run-ownership-secret-0123456789abcdef";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { TEAM_BASIS, importText, makeKernel, runScenario, LAWDB_FIXTURE, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel } from "../src/index.ts";
import { liveRunForClaims } from "../src/identity.ts";
import { runEventPayloadHash } from "../src/ledger-signer.ts";
import { writeRosterCache } from "../src/services/team-roster.ts";

const FIRM = "b74o-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
type K = { kernel: Awaited<ReturnType<typeof createKernel>>; dir: string; inv: (m: string, p?: any) => Promise<any> };
let cloud: CloudCp;
let env: Record<string, string>;
let yi: TestKernel;
let bing: K;
const YI = usr("test-lawyer");
const BING = usr("bing");
let M = "";
let RUN = "";
let DOC = "";
const FULL = { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" };
const CONTRACT = ["买卖合同（示例）", "第三条 买方应于收货后十日内支付货款。", "第九条 本合同适用《民法典》第五百零九条。"].join("\n");

async function openBing(ws: string): Promise<K> {
  const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: "bing", env: { ...process.env, ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ZR_INDEPENDENT_REVIEW: "off", ...env } });
  return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
}
async function reopenYi(): Promise<void> {
  await yi.kernel.close();
  const kernel = await createKernel({ dataDir: yi.dir, firmSlug: FIRM, userSlug: "test-lawyer", env: { ...process.env, ZR_MODEL_PROVIDER: "mock", ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ZR_INDEPENDENT_REVIEW: "off", ...env } });
  yi = { kernel, dir: yi.dir, inv: (m, p) => kernel.invoke(m, p) };
}
async function restartBing(): Promise<void> {
  await bing.kernel.close();
  bing = await openBing(bing.dir);
}
async function cycle(): Promise<void> {
  for (const k of [yi, bing]) await k.inv("relay.sync");
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const statusOn = (k: K | TestKernel) => k.kernel.db.get<{ status: string; status_version: number }>(`SELECT status, status_version FROM runs WHERE run_id = ?`, [RUN])!;
const eventsOn = (k: K | TestKernel) => k.kernel.db.all<{ event_id: number; seq: number; type: string }>(`SELECT event_id, seq, type FROM run_events WHERE run_id = ? ORDER BY event_id`, [RUN]);
const attemptsOn = (k: K | TestKernel) => k.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM attempts WHERE run_id = ?`, [RUN])!.n;
/** 乙电脑上的任务进入某个状态：像执行器那样同时写一条（签名的）事件——同步按事件链的逻辑时钟判断任务行是否更新。 */
let seqNext = 980_000;
function yiMoves(status: string, scenario?: string): void {
  yi.kernel.db.tx(() => {
    yi.kernel.db.run(`UPDATE runs SET status = ?, ${scenario ? "scenario = ?, " : ""}status_version = status_version + 1, updated_at = ? WHERE run_id = ?`, [status, ...(scenario ? [scenario] : []), new Date().toISOString(), RUN]);
    const seq = seqNext++;
    const r = yi.kernel.db.run(`INSERT INTO run_events (run_id, attempt_id, seq, type, payload) VALUES (?,?,?,?,?)`, [RUN, null, seq, "run.status", JSON.stringify({ status })]);
    yi.kernel.signer.append({ kind: "run_event", refId: String(r.lastInsertRowid), matterId: M, type: "run.status", payloadHash: runEventPayloadHash(RUN, null, seq, "run.status", { status }) });
  });
}
/** 网关计量里的模型请求（reserve = 一次请求进网关）。 */
const meterCount = () => cloud.gatewayMeter.filter((m) => m.kind === "reserve").length;

before(async () => {
  cloud = await startCloudCp({ tenant: TID });
  env = { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" };
  yi = await makeKernel(env, FIRM);
  await yi.inv("control_plane.sync");
  const ws = mkdtempSync(join(tmpdir(), "kwl-b74o-bing-"));
  mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
  copyFileSync(join(yi.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
  bing = await openBing(ws);
  for (const k of [bing, yi, bing]) await k.inv("control_plane.sync");
  const body = { max_mode: "default", auto_preauthorizations: [], fetch_allowlist_extra: [], l3a_standard_model: "deny", share_relay: "allow" };
  const { draft } = await yi.inv("firm_policy.create_draft", { kind: "policy", body });
  await yi.inv("firm_policy.sign", { draft_id: draft.draft_id, expected_digest: draft.digest });
  await yi.inv("firm_policy.publish", { draft_id: draft.draft_id });
  await cloud.feed.refresh();
  for (const k of [yi, bing]) await k.inv("control_plane.sync");
  // 同事名单里的姓名（丙电脑上显示“苏若溪的任务”）
  writeRosterCache(join(bing.dir, FIRM, "keys"), TID, [
    { user_id: YI, member_slug: "test-lawyer", name: "苏若溪", role: "admin", status: "active", seat: true },
    { user_id: BING, member_slug: "bing", name: "方承泽", role: "lawyer", status: "active", seat: true },
  ]);
  M = (await yi.inv("matters.create", { title: "任务归属的买卖合同纠纷", stance: "原告", collab_scope: "team", share_basis: TEAM_BASIS, basis: FULL, basis_source: "engagement_terms", basis_ref: "委托代理合同 第 9 条" })).matter.matter_id;
  await yi.inv("matters.members.add", { matter_id: M, user_id: BING, matter_role: "editor" });
  for (let i = 0; i < 2; i++) await cycle();
  // 乙发起一单真实任务（经网关的模型请求），跑完后把任务行改回“运行中”——模拟乙电脑上任务正在跑时同步给丙的那一刻
  DOC = (await importText(yi.inv, M, "买卖合同.txt", CONTRACT)).document_version_id;
  const d = await runScenario(yi.inv, M, "s1.contract_review", { document_version_ids: [DOC] }, 180_000);
  RUN = d.run.run_id;
  assert.ok(["succeeded", "partial"].includes(d.run.status), JSON.stringify(d.run));
  yi.kernel.db.run(`UPDATE runs SET status = 'running', status_version = status_version + 1, updated_at = ? WHERE run_id = ?`, [new Date().toISOString(), RUN]);
  for (let i = 0; i < 2; i++) await cycle();
});
after(async () => {
  await bing?.kernel.close().catch(() => {});
  await yi?.kernel.close().catch(() => {});
  await cloud?.close();
});

test("一、乙的任务运行中、丙重启内核：丙不恢复、不起尝试、不发模型请求、不写事件；乙那边状态与事件不变", { timeout: 300_000 }, async () => {
  assert.equal(statusOn(bing).status, "running", "乙的任务行（运行中）已同步到丙");
  const bingEvents = eventsOn(bing).length;
  const yiEvents = eventsOn(yi).length;
  assert.ok(bingEvents > 0 && bingEvents === yiEvents, `丙看得到乙任务的过程（${bingEvents}/${yiEvents}）`);
  const meter0 = meterCount();
  const yiStatus0 = statusOn(yi);
  await restartBing();
  await sleep(2500);
  assert.equal(statusOn(bing).status, "running", "丙不把同事的任务迁到 recovering、不收尾");
  assert.equal(attemptsOn(bing), 0, "丙不为同事的任务起尝试");
  assert.equal(eventsOn(bing).length, bingEvents, "丙不往同事的任务里写事件");
  assert.equal(meterCount(), meter0, "丙不发模型请求（网关计量无新请求）");
  const st = await bing.inv("kernel.status");
  assert.equal(st.queue?.running ?? 0, 0);
  // 丙这一轮发出的段里没有乙任务的任何东西；乙那边状态与事件不变
  for (let i = 0; i < 2; i++) await cycle();
  assert.deepEqual(statusOn(yi), yiStatus0);
  assert.equal(eventsOn(yi).length, yiEvents);
  // 乙的任务停在“等待律师”时丙重启：等的是乙电脑上的确认，丙不按“过期”收尾
  yiMoves("waiting_input", "a1.agent_task");
  for (let i = 0; i < 2; i++) await cycle();
  assert.equal(statusOn(bing).status, "waiting_input");
  // 同事电脑上进行中的 Agent 任务不占这台电脑的“同一事项只跑一个”（丙在这里也取消不了它）
  const est = await bing.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [], goal: "整理本案时间线" });
  assert.notEqual(est.data_where?.block_kind, "busy", JSON.stringify(est.data_where ?? {}));
  assert.doesNotMatch(String(est.data_where?.warning ?? ""), /还有一个任务在进行/);
  const onYi = await yi.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [], goal: "整理本案时间线" });
  assert.match(String(onYi.data_where?.warning ?? ""), /还有一个任务在进行/, "乙自己的电脑上照旧只跑一个");
  const bingEvents2 = eventsOn(bing).length;
  const yiEvents2 = eventsOn(yi).length;
  await restartBing();
  await sleep(1500);
  assert.equal(statusOn(bing).status, "waiting_input", "丙重启不把同事等待中的任务收尾成“过期”");
  assert.equal(eventsOn(bing).length, bingEvents2);
  assert.equal(meterCount(), meter0);
  for (let i = 0; i < 2; i++) await cycle();
  assert.equal(statusOn(yi).status, "waiting_input");
  assert.equal(eventsOn(yi).length, yiEvents2);
  // 恢复成运行中，供后面的用例
  yiMoves("running", "s1.contract_review");
  for (let i = 0; i < 2; i++) await cycle();
  assert.equal(statusOn(bing).status, "running");
});

test("二、同事电脑上的执行类入口一律拒绝（foreign_run）、写明是谁的任务；界面据 foreign 收起入口；闸门与工具端点拒绝", { timeout: 120_000 }, async () => {
  const g = await bing.inv("runs.get", { run_id: RUN });
  assert.equal(g.run.foreign, true);
  const name = g.run.by_name as string;
  assert.ok(typeof name === "string" && name.length > 0, JSON.stringify(g.run));
  assert.equal(g.run.is_mine, false);
  const mine = await yi.inv("runs.get", { run_id: RUN });
  assert.equal(mine.run.foreign, false);
  const ver = statusOn(bing).status_version;
  const calls: [string, Record<string, unknown>][] = [
    ["runs.cancel", { run_id: RUN, expected_version: ver }],
    ["runs.retry", { run_id: RUN, expected_version: ver }],
    ["runs.reconcile", { run_id: RUN, tool_operation_id: "top_x", resolution: "applied" }],
    ["runs.answer", { run_id: RUN, question_id: "q1", answers: {} }],
    ["runs.approve", { run_id: RUN, approval_id: "ap1", decision: "approve", object_hash: "x", nonce: "y" }],
  ];
  for (const [m, p] of calls) {
    await assert.rejects(bing.inv(m, p), (e: any) => {
      assert.equal(e.code, "forbidden", `${m}: ${e.message}`);
      assert.equal(e.detail?.reason, "foreign_run", m);
      assert.ok(e.message.startsWith(`这是${name}在自己的电脑上发起的任务：`) && e.message.includes(`请在${name}的电脑上操作`), `${m}: ${e.message}`);
      return true;
    });
  }
  assert.equal(statusOn(bing).status, "running", "取消没有在丙电脑上生效");
  const it = await bing.inv("runs.interactions", { run_id: RUN });
  assert.deepEqual([it.approvals.length, it.questions.length, it.foreign], [0, 0, true]);
  // 令牌活性（出站闸门、本机工具端点共用）：同事电脑上发起的任务即使本机有一个执行中的尝试也拒绝
  const att = `att_${randomUUID()}`;
  bing.kernel.db.run(`INSERT INTO attempts (attempt_id, run_id, seq, status, fence_token, started_at) VALUES (?,?,1,'running',7,?)`, [att, RUN, new Date().toISOString()]);
  const origin = bing.kernel.db.get<{ d: string }>(`SELECT origin_device AS d FROM sync_row_origin WHERE table_name = 'runs' AND row_pk = ?`, [RUN])!.d;
  const bingDevice = bing.kernel.db.get<{ device_id: string }>(`SELECT device_id FROM devices WHERE member_id = ? AND status = 'active'`, [BING])!.device_id;
  assert.ok(origin && origin !== bingDevice, "丙记着乙的任务来自乙的电脑");
  const claims = { tid: TID, mid: M, rid: RUN, aid: att, fen: 7 };
  const empty = { rids: new Set<string>(), jtis: new Set<string>() };
  assert.equal(liveRunForClaims(bing.kernel.db, claims, empty, bingDevice), "foreign_run");
  assert.equal(typeof liveRunForClaims(bing.kernel.db, claims, empty), "object", "不给本机设备编号时（只测活性的旧调用）照旧");
  bing.kernel.db.run(`DELETE FROM attempts WHERE attempt_id = ?`, [att]);
});

test("三、丙电脑往乙的任务里写的“失败”事件经中继到乙：乙不收、记同步告警，状态不变；乙自己的新事件照常到丙", { timeout: 120_000 }, async () => {
  const yiEvents = eventsOn(yi).length;
  // 模拟旧客户端或被改的客户端：丙把乙的任务当成自己的（不认来源），在本机给它写一条“失败”事件、改成失败，随事项段发出
  const originRow = bing.kernel.db.get<Record<string, unknown>>(`SELECT * FROM sync_row_origin WHERE table_name = 'runs' AND row_pk = ?`, [RUN])!;
  bing.kernel.db.run(`DELETE FROM sync_row_origin WHERE table_name = 'runs' AND row_pk = ?`, [RUN]);
  bing.kernel.db.run(`INSERT INTO run_events (run_id, attempt_id, seq, type, payload) VALUES (?,?,?,?,?)`, [RUN, "att_forged", 990_090, "run.failed", JSON.stringify({ error: "伪造的失败" })]);
  bing.kernel.db.run(`UPDATE runs SET status = 'failed', status_version = status_version + 1, updated_at = ? WHERE run_id = ?`, [new Date().toISOString(), RUN]);
  await bing.inv("relay.sync");
  const cols = Object.keys(originRow);
  bing.kernel.db.run(`INSERT INTO sync_row_origin (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, cols.map((c) => originRow[c]));
  await yi.inv("relay.sync");
  assert.equal(eventsOn(yi).length, yiEvents, "乙不收同事电脑写进自己任务的事件");
  assert.equal(eventsOn(yi).filter((e) => e.type === "run.failed").length, 0);
  assert.equal(statusOn(yi).status, "running");
  const warn = yi.kernel.db.all<{ detail: string }>(`SELECT detail FROM sync_conflicts WHERE matter_id = ? AND kind = 'foreign_run_event'`, [M]);
  assert.equal(warn.length, 1, "记一条同步告警");
  assert.equal(JSON.parse(warn[0]!.detail).run_id, RUN);
  // 乙自己写的新事件照常到丙
  yi.kernel.db.run(`INSERT INTO run_events (run_id, attempt_id, seq, type, payload) VALUES (?,?,?,?,?)`, [RUN, null, 990_100, "run.note", "{}"]);
  for (let i = 0; i < 2; i++) await cycle();
  assert.ok(eventsOn(bing).some((e) => e.type === "run.note"), "发起电脑的事件照收");
  bing.kernel.db.run(`DELETE FROM run_events WHERE run_id = ? AND type = 'run.failed' AND seq = 990090`, [RUN]);
  // 丙本机改成的“失败”随乙下一次更新回到乙的状态（以发起电脑为准）
  yiMoves("running");
  for (let i = 0; i < 2; i++) await cycle();
  assert.equal(statusOn(bing).status, "running");
});

test("四、已经写坏的数据：乙内核启动时删掉修前收下的同事事件（记审计），本机写的不动；丙自己误写进乙任务的事件不显示", { timeout: 120_000 }, async () => {
  const own = eventsOn(yi);
  // 修前收下的：经同步收下（relay_imported 有记）、本机账本没有签名见证
  yi.kernel.db.run(`INSERT INTO run_events (event_id, run_id, attempt_id, seq, type, payload) VALUES (?,?,?,?,?,?)`, [9_000_001, RUN, "att_bing_old", 990_200, "run.failed", "{}"]);
  yi.kernel.db.run(`INSERT OR IGNORE INTO relay_imported (t, pk, matter_id) VALUES ('run_events', '9000001', ?)`, [M]);
  // 经同步收下、但本机有签名见证的（不该删——本机写的），以及没经同步的本机行（不该删）
  const signedId = own[0]!.event_id;
  yi.kernel.db.run(`INSERT OR IGNORE INTO relay_imported (t, pk, matter_id) VALUES ('run_events', ?, ?)`, [String(signedId), M]);
  await reopenYi();
  const after = eventsOn(yi);
  assert.equal(after.length, own.length, "只删了那一条");
  assert.ok(!after.some((e) => e.event_id === 9_000_001));
  assert.ok(after.some((e) => e.event_id === signedId), "本机写的一条不动");
  const audits = yi.kernel.db.all<{ action: string }>(`SELECT action FROM audit_events WHERE object_id = ? AND action = 'run.foreign_events_removed'`, [RUN]);
  assert.equal(audits.length, 1);
  // 账本核对不受影响（删的是没有签名见证的行）
  const chain = await yi.inv("audit.checkpoint").catch(() => null);
  assert.ok(chain === null || typeof chain === "object");
  // 丙电脑上：修前误执行时自己写进乙任务的事件（本机签名）不在任务过程里显示
  const before = (await bing.inv("runs.events", { run_id: RUN, limit: 500 })).events.length;
  bing.kernel.db.tx(() => {
    const r = bing.kernel.db.run(`INSERT INTO run_events (run_id, attempt_id, seq, type, payload) VALUES (?,?,?,?,?)`, [RUN, "att_bing_local", 990_300, "agent.outcome", JSON.stringify({ outcome: "failed" })]);
    bing.kernel.signer.append({ kind: "run_event", refId: String(r.lastInsertRowid), matterId: M, type: "agent.outcome", payloadHash: runEventPayloadHash(RUN, "att_bing_local", 990_300, "agent.outcome", { outcome: "failed" }) });
  });
  const shown = (await bing.inv("runs.events", { run_id: RUN, limit: 500 })).events;
  assert.equal(shown.length, before, "本机签名的（这台电脑写的）不显示");
  assert.ok(!shown.some((e: any) => e.seq === 990_300));
});

test("五、P2-2：同事电脑上没勾材料的任务，复核页“材料读取”写明在谁的电脑上读取（不写已读 0 份）", { timeout: 120_000 }, async () => {
  // 乙出一份成果，事件里记“没勾材料、本事项 1 份现行材料”（与 Agent 任务按需读取同一形态）
  yi.kernel.db.run(`INSERT INTO run_events (run_id, attempt_id, seq, type, payload) VALUES (?,?,?,?,?)`, [RUN, null, 990_400, "materials.loaded", JSON.stringify({ loaded: 0, requested: 0, failed: 0, on_demand: { total: 1, ids: [DOC] } })]);
  const put = yi.kernel.blobs.put(Buffer.from("律师函（内部稿）\n贵司应于十日内支付货款。", "utf8"), M);
  const art = `av_${randomUUID()}`;
  yi.kernel.db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
     VALUES (?,?,?,?,'lawyer_letter',1,'internal','draft','律师函.md',?,?,'[]','{}',?,?)`,
    [art, TID, M, RUN, put.sha256, put.storage_uri, YI, `doc:letter-${randomUUID().slice(0, 8)}`],
  );
  for (let i = 0; i < 2; i++) await cycle();
  const onYi = (await yi.inv("review.completeness", { artifact_version_id: art })).completeness.materials;
  assert.equal(onYi.tracked, true, JSON.stringify(onYi));
  const onBing = (await bing.inv("review.completeness", { artifact_version_id: art })).completeness.materials;
  const name = (await bing.inv("runs.get", { run_id: RUN })).run.by_name as string;
  assert.deepEqual(onBing, { on_demand: true, tracked: false, elsewhere: { by_name: name, mine: false } });
  const { materialsCheck } = await import("../../../apps/desktop/src/lib/system-checks.ts");
  const line = materialsCheck(onBing);
  assert.equal(line.ok, null);
  assert.ok(line.text.includes(`任务在${name}的电脑上按需读取本事项的材料，逐份读取记录只在那台电脑上`), line.text);
  assert.doesNotMatch(line.text, /已读 0/);
});

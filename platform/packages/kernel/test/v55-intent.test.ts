/** V55 一句话入口：认方法的小调用与“快一点”都经真实出站闸门。 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-intent-secret-0123456789abcdef";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { newMatter } from "./v55-helpers.ts";
import { expectedMinutes, expectedQuotaPct, pickedOption, sanitizeOptions } from "../src/services/intent.ts";

const SLUG = "v55-intent";
const who = { tenant: `ten_${SLUG}`, user: `usr_${SLUG}_test-lawyer` };
let k: TestKernel;
let cloud: CloudV0;
let M = "";
before(async () => {
  cloud = await startCloudV0({ tenant: who.tenant });
  k = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off" }, SLUG);
  M = await newMatter(k, { client_name: "柏青禾", counterparty: "石桥重工有限公司" });
});
after(async () => {
  await k.kernel.close();
  await cloud.close();
});
const options = [
  { id: "defense", title: "起草答辩状", gets: "答辩状、对照表" },
  { id: "chronology", title: "整理大事记", gets: "时间线" },
];

test("认方法：发出去的是代号，只认清单里的序号，认不出、越界、多话都当没认出", { timeout: 60_000 }, async () => {
  const sent: any[] = [];
  let reply = "2";
  cloud.model.script = (body: any) => {
    if (!JSON.stringify(body).includes("从一份清单里挑出")) return null;
    sent.push(body);
    return { content: reply };
  };
  const ask = () => k.inv("intent.match", { matter_id: M, text: "把柏青禾和石桥重工有限公司之间的事按时间捋一遍", options });
  assert.deepEqual(await ask(), { id: "chronology", reason: "matched" });
  const all = JSON.stringify(sent[0].messages);
  assert.equal(all.includes("柏青禾"), false);
  assert.equal(sent[0].reasoning_effort, "low");
  for (const r of ["0", "7", "我觉得是 2，因为……", ""]) {
    reply = r;
    assert.deepEqual(await ask(), { id: null, reason: "none" }, r);
  }
  assert.equal(k.kernel.db.get<any>(`SELECT kind FROM short_tasks ORDER BY created_at DESC LIMIT 1`, [])!.kind, "intent");
  await assert.rejects(k.inv("intent.match", { matter_id: "mat_00000000000000000000000000", text: "写答辩状", options }));
  cloud.model.script = null as never;
});

test("快一点：助手的请求一律低强度，独立复核不降；写进任务的只有篇幅要求", { timeout: 90_000 }, async () => {
  const est = await k.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [], goal: "写一份说明" });
  await assert.rejects(k.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `bad-pace-${Date.now()}`, goal: "写一份说明", pace: "slow" }));
  const r = await k.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `fast-pace-${Date.now()}`, goal: "写一份说明", pace: "fast" });
  assert.equal(JSON.parse(k.kernel.db.get<any>(`SELECT input_snapshot AS s FROM runs WHERE run_id = ?`, [r.run_id])!.s).pace, "fast");
  await k.inv("runs.cancel", { run_id: r.run_id, expected_version: k.kernel.db.get<any>(`SELECT status_version AS v FROM runs WHERE run_id = ?`, [r.run_id])!.v }).catch(() => {});
});

test("预计时间：做过三次以上用自己的，扣掉等律师的时间；不足用通用范围", () => {
  const db = k.kernel.db;
  assert.equal(expectedMinutes(db, who.user, "defense-draft").from, "general");
  for (const [i, min] of [10, 20, 30, 40].entries()) {
    const rid = `run_exp${i}`;
    db.run(`INSERT INTO runs (run_id, tenant_id, matter_id, scenario, workflow_version, status, idempotency_key, input_snapshot, budget_points, points_reserved, estimate_id, created_by) VALUES (?,?,?,'a1.agent_task','v','succeeded',?,?,1,1,'e',?)`, [rid, who.tenant, M, `exp-${i}`, JSON.stringify({ skill: "defense-draft" }), who.user]);
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const ev = (type: string, m: number, seq: number) => db.run(`INSERT INTO run_events (run_id, attempt_id, seq, type, payload, created_at) VALUES (?,?,?,?,'{}',?)`, [rid, `att_${i}`, seq, type, new Date(t0 + m * 60_000).toISOString()]);
    ev("run.started", 0, 1);
    ev("agent.question_requested", min / 2, 2);
    ev("agent.step", min / 2 + 600, 3);
    ev("agent.outcome", min + 600, 4);
  }
  const e = expectedMinutes(db, who.user, "defense-draft");
  assert.deepEqual([e.from, e.low, e.high, e.times], ["own", 20, 40, 4]);
  assert.equal(expectedMinutes(db, who.user, "defense-draft", "fast").from, "general", "快一点另算");

  const own = { used_ratio: 0.1, tokens: 10_000_000 };
  assert.equal(expectedQuotaPct(db, who.user, "defense-draft", null, own), null, "没有用量记录不估");
  for (const [i, n] of [3_000_000, 4_000_000, 5_000_000, 6_000_000].entries())
    db.run(`INSERT INTO usage_records (usage_id, request_id, tenant_id, user_id, run_id, route, provider_model, tokens_cached_input, tokens_output) VALUES (?,?,?,?,?,'agent','m',?,?)`, [`use_${i}`, `req_${i}`, who.tenant, who.user, `run_exp${i}`, n - 1000, 1000]);
  assert.equal(expectedQuotaPct(db, who.user, "defense-draft", null, own), 5);
  assert.equal(expectedQuotaPct(db, who.user, "defense-draft", null, { used_ratio: 0.01, tokens: 10_000_000 }), null, "不到 2% 不说");
  assert.equal(expectedQuotaPct(db, who.user, "defense-draft", null, null), null, "云端没给本人用量不估");
});

test("清单只收干净的编号，答复只认一个序号", () => {
  assert.deepEqual(sanitizeOptions([{ id: "a b", title: "x" }, { id: "ok", title: " 起草 ", gets: 1 }, { id: "ok", title: "重复" }]), [{ id: "ok", title: "起草", gets: "" }]);
  const o = sanitizeOptions(options);
  assert.equal(pickedOption("第1项", o)?.id, "defense");
  assert.equal(pickedOption("1 2", o), null);
});

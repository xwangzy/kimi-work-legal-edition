/** V55：不能用 AI 的原因带稳定代码与下一步；各接口同一份；断网只提示不拒绝。 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { answerDocx, FULL_BASIS, newMatter, putArtifact } from "./v55-helpers.ts";
import { aiBlock, aiBlockOf, assertAi, matterBlock } from "../src/services/ai-block.ts";
import { SEAT_NONE_REASON, SEAT_PENDING_REASON, SEAT_REVOKED_REASON } from "../src/account-session.ts";

const SLUG = "v55-aiblock";
const who = { tenant: `ten_${SLUG}`, user: `usr_${SLUG}_test-lawyer` };
let k: TestKernel;
before(async () => {
  k = await makeKernel({ ZR_KERNEL_TCP: "off" }, SLUG);
});
after(() => k.kernel.close());
const blockOf = async (mid: string) => (await k.inv("matters.get", { matter_id: mid })).ai_block;

test("能用的没有原因；没记依据、律师选了不用、客户不同意、敏感各有代码与下一步", async () => {
  assert.equal(await blockOf(await newMatter(k)), null);
  const cases: [string, Record<string, unknown>, string | null][] = [
    ["basis_missing", { basis: { ...FULL_BASIS, engagement: "pending" } }, "basis"],
    ["chosen_off", { model_endpoint: "none" }, "matter"],
    ["client_refused", { consent_status: "refused" }, null],
    ["sensitive_not_allowed", { confidentiality: "high", basis: { ...FULL_BASIS, sensitive: "confirmed" } }, null],
  ];
  for (const [code, extra, to] of cases) {
    const b = await blockOf(await newMatter(k, extra));
    assert.equal(b?.code, code);
    assert.equal(b.next?.to ?? null, to, code);
    assert.equal(b.soft, false);
    // 律师看的话里不出现内部说法
    assert.ok(!/L3|端点|推理|模型|次处理者/.test(b.text), b.text);
  }
});

test("同一份原因：成果页、分析台、任务估价一致；动手被拒时错误里带它", async () => {
  const mid = await newMatter(k, { basis: { ...FULL_BASIS, personal_info: "pending" } });
  const a = putArtifact(k, mid, answerDocx(), who);
  const page = (await k.inv("drafts.open", { artifact_version_id: a })) as any;
  const desk = (await k.inv("analysis.view", { matter_id: mid })) as any;
  assert.deepEqual([page.ai_block.code, desk.ai_block.code], ["basis_missing", "basis_missing"]);
  const est = await k.inv("runs.estimate", { matter_id: mid, scenario: "a1.agent_task", document_version_ids: [], goal: "写一份说明" });
  assert.equal(est.data_where.block_kind, "consent");
  assert.equal(est.data_where.ai_block.code, "basis_missing");
  const key = page.blocks.find((b: any) => b.text.length > 10).key;
  const add = (await k.inv("requests.add", { artifact_version_id: a, blocks: [key], text: "写短一点" })) as any;
  const rid = add.request_id;
  await assert.rejects(k.inv("requests.run", { artifact_version_id: a, request_ids: [rid] }), (e: any) => e.detail.ai_block.code === "basis_missing" && e.detail.reason === "consent" && /还没有记录 AI 使用依据/.test(e.message));
  // 客户后来同意、依据补齐：立刻恢复
  await k.inv("matters.update", { matter_id: mid, patch: { basis: FULL_BASIS, basis_source: "engagement_terms", basis_ref: "委托代理合同 第 9 条" } });
  assert.equal(await blockOf(mid), null);
});

test("律师选了不用的事项改为使用 AI：先变成要记录依据，不会直接放行", async () => {
  const mid = await newMatter(k, { model_endpoint: "none", basis: { ...FULL_BASIS, engagement: "pending" } });
  await k.inv("matters.update", { matter_id: mid, patch: { model_endpoint: "standard" } });
  assert.equal((await blockOf(mid))?.code, "basis_missing");
});

test("席位、账号、额度、断网：一处换成代码；断网只提示，其余拒绝", () => {
  const m = { model_endpoint: "standard", confidentiality: "L2", consent_status: "agreed", basis: JSON.stringify(FULL_BASIS), basis_source: "engagement_terms", basis_ref: "合同第 9 条", basis_notice_version: "sp-2026-12", collab_scope: "personal" };
  const seat = (r: string) => matterBlock(m, null, { l3aAllowed: false, seat: () => r })?.code;
  assert.deepEqual([seat(SEAT_NONE_REASON), seat(SEAT_REVOKED_REASON), seat(SEAT_PENDING_REASON)], ["seat_none", "seat_revoked", "seat_waiting"]);
  assert.equal(matterBlock(m, null, { l3aAllowed: false, seat: null }), null);
  const none = { matter: null, exit: null, hint: null, offline: false };
  assert.equal(aiBlockOf(none), null);
  const hint = (kind: any, code: string) => aiBlockOf({ ...none, hint: { kind, code, message: "本所本月 AI 额度已用完：请联系律所管理员加量", action: null } });
  assert.deepEqual([hint("quota", "quota_exhausted")?.code, hint("quota", "quota_seat_limit")?.code, hint("login", "session_expired")?.code, hint("login", "account_disabled")?.code, hint("outdated", "client_outdated")?.code], ["quota_used_up", "quota_own", "login_needed", "account_disabled", "client_outdated"]);
  assert.equal(aiBlockOf({ ...none, exit: "device_revoked" })?.code, "device_stopped");
  const off = aiBlockOf({ ...none, offline: true })!;
  assert.deepEqual([off.code, off.soft], ["offline", true]);
  // 授权没取到又连不上：说断网，且真的用不了
  const both = aiBlockOf({ ...none, matter: { code: "seat_waiting", reason: "" }, offline: true })!;
  assert.deepEqual([both.code, both.soft], ["offline", false]);
  assertAi(null, "x");
  assertAi(off, "x");
  assert.throws(() => assertAi(aiBlock("quota_used_up"), "AI 现在不能改"), /AI 现在不能改：AI 额度已用完/);
});

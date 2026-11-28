/**
 * 第 74 批（V48）安全修复 FX2（D-329，SR-P0-1）内核：试用按人只给一次——内核侧只转述云端的结论，不自己判断。
 *  - 登录 / 工作空间列表应答的 person.exit_studio_trial 记进账号元数据（只是一个布尔），被移出后重新登录页据此说工作室带不带试用额度；
 *  - 用量视图 no_allowance（离所工作室的“无 AI 额度”套餐）：发起前检查说“没有 AI 额度：要用 AI 请购买套餐或联系中软”，不说“用完、下期重置”。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountMetaOf, personOf, readAccountMeta, writeAccountMeta } from "../src/services/workspaces.ts";
import { launchCheck } from "../src/services/launch-check.ts";

test("person.exit_studio_trial：只认布尔；记进账号元数据并在之后的应答里保留（没取到时为 null）", () => {
  assert.deepEqual(personOf({ aid: "acc_1", name: "王律师", phone_masked: "139****4903", exit_studio_trial: false }), { aid: "acc_1", name: "王律师", phone_masked: "139****4903", exit_studio_trial: false });
  assert.equal("exit_studio_trial" in personOf({ aid: "acc_1", name: "王", exit_studio_trial: "no" })!, false, "旧云端 / 不合格：不带");
  assert.deepEqual(accountMetaOf({ person: { exit_studio_trial: true } }), { exit_studio_trial: true });
  assert.equal(accountMetaOf({ person: { exit_studio_trial: 1 } }), null);
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74sr-meta-"));
  const m1 = writeAccountMeta(dir, null, accountMetaOf({ workspace: { kind: "team" }, workspaces: [{ current: true, status: "active" }], person: { exit_studio_trial: false } })!);
  assert.deepEqual([m1.workspace_kind, m1.other_workspaces, m1.exit_studio_trial], ["team", 0, false]);
  const m2 = writeAccountMeta(dir, readAccountMeta(dir), accountMetaOf({ workspace: { kind: "team" } })!);
  assert.equal(m2.exit_studio_trial, false, "后来的应答没带这一项时保留上次的");
  assert.equal(readAccountMeta(dir)!.exit_studio_trial, false);
  const fresh = mkdtempSync(join(tmpdir(), "kwl-b74sr-meta2-"));
  assert.equal(writeAccountMeta(fresh, null, accountMetaOf({ workspace: { kind: "personal" } })!).exit_studio_trial, null);
});

test("发起前检查：no_allowance → quota_none（没有 AI 额度，不说“用完、下期重置”）；有额度用完照旧 quota_exhausted", () => {
  const now = Date.parse("2026-11-28T10:00:00Z");
  const view = (firm: Record<string, unknown>) => ({ view: { period: { kind: "month" as const, resets_at: "2026-12-01T00:00:00+08:00" }, firm: { paused: "allowance" as const, cap_pct: null, ...firm }, burst: null, own: null }, at: now });
  const none = launchCheck({ viaGateway: true, accountProblem: null, clientOutdated: null, quota: view({ no_allowance: true }), now });
  assert.equal(none?.code, "quota_none");
  assert.match(none!.message, /^这个工作空间没有 AI 额度，AI 任务不能开始：要用 AI 请购买套餐或联系中软/);
  assert.doesNotMatch(none!.message, /用完|重置/);
  assert.equal(launchCheck({ viaGateway: true, accountProblem: null, clientOutdated: null, quota: view({}), now })?.code, "quota_exhausted");
  assert.equal(launchCheck({ viaGateway: false, accountProblem: null, clientOutdated: null, quota: view({ no_allowance: true }), now }), null, "本机流程不受影响");
});

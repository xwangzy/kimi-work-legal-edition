/** V55 恢复第 10 项：配置成 1 小时档时，只有正文任务的主对话带 1 小时；按意见修改的小任务不带；缺省谁都不带。 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-cache-ttl-secret-0123456789abc";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDocx } from "@zr-legal/docx-engine";
import { makeKernel, waitRun } from "./helpers.ts";
import { startCloudV0 } from "./cloud-v0.ts";
import { blockWith, newMatter, putArtifact, until } from "./v55-helpers.ts";
import { ledgerOfCalls } from "../src/services/run-ledger.ts";

for (const [slug, env, want] of [["v55-ttl-1h", "1h", "1h"], ["v55-ttl-off", "", undefined]] as const) {
  test(`缓存时长配置 ${env || "缺省"}`, { timeout: 180_000 }, async () => {
    const who = { tenant: `ten_${slug}`, user: `usr_${slug}_test-lawyer` };
    const cloud = await startCloudV0({ tenant: who.tenant });
    const k = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_MODEL_CACHE_TTL: env }, slug);
    try {
      const M = await newMatter(k, {});
      const task: any[] = [];
      const edit: any[] = [];
      cloud.model.script = (b: any) => {
        (JSON.stringify(b).includes("按意见改") ? edit : task).push(b.prompt_cache_options?.ttl);
        return { content: "已说明。" };
      };
      const est = await k.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [] });
      const r = await k.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: "ttl-0001", goal: "用一句话说明本事项争议" });
      await waitRun(k.inv, r.run_id, 90_000);
      const A = putArtifact(k, M, createDocx("答辩状", [{ heading: "一、关于付款", paragraphs: ["原告没有提交送货单。"] }]), who);
      const p = await k.inv("drafts.open", { artifact_version_id: A });
      const q = (await k.inv("requests.add", { artifact_version_id: A, blocks: [blockWith(p, "送货单").key], text: "写短一点" })).request_id;
      await k.inv("requests.run", { artifact_version_id: A, request_ids: [q] });
      await until(async () => (await k.inv("drafts.status", { artifact_version_id: A })).running === null, 30_000);
      assert.ok(task.length > 0 && edit.length > 0);
      assert.deepEqual([...new Set(task)], [want]);
      assert.deepEqual([...new Set(edit)], [undefined]);
    } finally {
      await k.kernel.close();
      await cloud.close();
    }
  });
}

test("账本：买了 1 小时档的，隔 20 分钟重写不算过期重写；复核仍按 5 分钟", () => {
  const at = (min: number, cached: number, use: string) => ({ uncached: 100_000 - cached, cached, output: 100, start: min * 60_000, end: min * 60_000 + 1000, use });
  const calls = [at(0, 0, "task"), at(20, 0, "task"), at(1, 0, "review"), at(21, 0, "review")];
  assert.equal(ledgerOfCalls(calls, 0).expired_rewrites, 2);
  const o = ledgerOfCalls(calls, 0, "1h");
  assert.deepEqual([o.expired_rewrites, o.other_rewrites], [1, 1]);
});

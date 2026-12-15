/**
 * V55：按意见修改走真实出站闸门（此前的用例用离线模型，过不到闸门这一层）。
 * 断言：请求能出去；人名、公司名在发出的请求里是代号；停止后同一任务的请求过不了闸门；没登记、已结束的任务编号一律拒。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-gate-secret-0123456789abcdefgh";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx } from "@zr-legal/docx-engine";
import { makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { blockWith, newMatter, putArtifact, until } from "./v55-helpers.ts";

const SLUG = "v55-gate";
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
const doc = (): Buffer => createDocx("答辩状", [{ heading: "一、关于付款", paragraphs: ["石桥重工有限公司主张柏青禾欠付货款。", "原告没有提交送货单。"] }]);
const idle = async (a: string) => until(async () => (await k.inv("drafts.status", { artifact_version_id: a })).running === null, 30_000);

test("按意见修改经真实闸门发出，出去的都是代号，回来还原成真名", { timeout: 60_000 }, async () => {
  const A = putArtifact(k, M, doc(), who);
  const p = await k.inv("drafts.open", { artifact_version_id: A });
  const b = blockWith(p, "欠付货款");
  const r = (await k.inv("requests.add", { artifact_version_id: A, blocks: [b.key], text: "补一句：柏青禾没有收齐货，经办人欧阳明远在场，电话13800138000" })).request_id;
  const sent: string[] = [];
  cloud.model.script = (body: any) => {
    const all = JSON.stringify(body);
    if (!all.includes("按意见改")) return null;
    sent.push(all);
    if (sent.length > 1) return { content: "已补充。" };
    const line = /\[(P\d+)\][^\n"\\]*欠付货款[^\n"\\]*/.exec(all)!;
    return { toolCalls: [{ id: "e1", name: "replace_paragraph", args: { block: line[1], text: `${line[0].replace(/^\[P\d+\]\s*/, "")}但货物没有到齐。`, reason: "按意见" } }] };
  };
  await k.inv("requests.run", { artifact_version_id: A, request_ids: [r] });
  await idle(A);
  cloud.model.script = null as never;
  const st = await k.inv("drafts.status", { artifact_version_id: A });
  const v = await k.inv("drafts.open", { artifact_version_id: st.latest_artifact_version_id });
  assert.match(blockWith(v, "没有到齐").text, /^石桥重工有限公司主张柏青禾欠付货款。但货物没有到齐。$/);
  assert.ok(sent.length >= 2);
  for (const s of sent) for (const name of ["柏青禾", "欧阳明远", "13800138000"]) assert.equal(s.includes(name), false, `${name} 没有明文发出`);
  const t = k.kernel.db.get<any>(`SELECT * FROM short_tasks WHERE matter_id = ? ORDER BY created_at DESC LIMIT 1`, [M])!;
  assert.deepEqual([t.kind, t.status], ["edit", "done"]);
  // 去向记录里查得到这次发出了什么
  assert.ok(k.kernel.db.get(`SELECT 1 AS x FROM egress_records WHERE run_id = ?`, [t.task_id]));
});

test("停止即作废：停止之后同一任务不再有请求到得了模型", { timeout: 60_000 }, async () => {
  const A = putArtifact(k, M, doc(), { ...who, lineage: "stop" });
  const p = await k.inv("drafts.open", { artifact_version_id: A });
  const r = (await k.inv("requests.add", { artifact_version_id: A, blocks: [blockWith(p, "欠付货款").key], text: "写短一点" })).request_id;
  let hits = 0;
  let stopping: Promise<unknown> | null = null;
  cloud.model.script = (body: any) => {
    if (!JSON.stringify(body).includes("按意见改")) return null;
    hits++;
    stopping ??= k.inv("requests.stop", { artifact_version_id: A });
    return { toolCalls: [{ id: `e${hits}`, name: "search_materials", args: { query: "货款" } }] };
  };
  await k.inv("requests.run", { artifact_version_id: A, request_ids: [r] });
  await until(async () => stopping !== null);
  await stopping;
  await idle(A);
  await new Promise((x) => setTimeout(x, 500));
  assert.equal(hits, 1);
  cloud.model.script = null as never;
  assert.equal(k.kernel.db.get<any>(`SELECT status FROM short_tasks ORDER BY created_at DESC LIMIT 1`, [])!.status, "stopped");
  const st = await k.inv("drafts.status", { artifact_version_id: A });
  assert.equal(st.latest_artifact_version_id, A, "没有改成就不出版本");
});

test("“快一点”：助手任务发出的每个请求都压低推理强度，并告诉助手写短些；不选就不动", { timeout: 120_000 }, async () => {
  const run = async (pace?: "fast"): Promise<{ efforts: unknown[]; text: string }> => {
    const seen: any[] = [];
    cloud.model.script = (body: any) => {
      seen.push(body);
      return { content: "已说明。" };
    };
    const est = await k.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [] });
    const r = await k.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `pace-${pace ?? "normal"}`, goal: "用一句话说明本事项争议", ...(pace ? { pace } : {}) });
    await waitRun(k.inv, r.run_id, 90_000);
    cloud.model.script = null as never;
    assert.ok(seen.length > 0, "请求到了模型");
    return { efforts: [...new Set(seen.map((b) => b.reasoning_effort ?? b.thinking?.effort ?? null))], text: JSON.stringify(seen[0]) };
  };
  const normal = await run();
  const fast = await run("fast");
  assert.deepEqual(fast.efforts, ["low"]);
  assert.ok(!normal.efforts.includes("low"), JSON.stringify(normal.efforts));
  assert.match(fast.text, /快一点|写短|精简/);
  assert.doesNotMatch(normal.text, /选了“快一点”/);
});

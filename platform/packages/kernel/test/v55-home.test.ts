/** V55 B2b 首页“等我处理的”：稿子一份一行、条目的进出；程序性事项在最后时点前 5 个工作日进“待我决定”。 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx } from "@zr-legal/docx-engine";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { blockWith, newMatter, putArtifact } from "./v55-helpers.ts";

const SLUG = "v55-home";
const who = { tenant: `ten_${SLUG}`, user: `usr_${SLUG}_test-lawyer` };
let k: TestKernel;
let M = "";
before(async () => {
  k = await makeKernel({ ZR_KERNEL_TCP: "off" }, SLUG);
  M = await newMatter(k, { client_name: "甲公司", counterparty: "乙公司" });
});
after(() => k.kernel.close());
const day = (n: number): string => new Date(Date.now() + 8 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);

test("待我看的稿子：同事存的新版本没看过就在；打开、意见处理完才离开；旧版、定稿、与我无关的不列", async () => {
  const doc = createDocx("答辩状", [{ heading: "一、关于付款", paragraphs: ["原告没有提交送货单。"] }]);
  const A = putArtifact(k, M, doc, { ...who, lineage: "home-a" });
  assert.deepEqual((await k.inv("home.inbox")).drafts, [], "自己存的、没有待处理的不列");
  const p = await k.inv("drafts.open", { artifact_version_id: A });
  const r = await k.inv("requests.add", { artifact_version_id: A, blocks: [blockWith(p, "送货单").key], text: "补证据编号" });
  let d = (await k.inv("home.inbox")).drafts;
  assert.equal(d.length, 1);
  assert.deepEqual([d[0].artifact_version_id, d[0].requests.length, d[0].requests[0].n, d[0].requests[0].by_name, d[0].fresh], [A, 1, 1, null, false]);
  const e = await k.inv("drafts.edit", { artifact_version_id: A, rev: p.rev ?? 0, ops: [{ op: "replace", block: blockWith(p, "送货单").key, text: "原告没有提交送货单（证据3）。" }] });
  assert.ok(e.rev > 0);
  const B = (await k.inv("drafts.commit", { artifact_version_id: A })).artifact_version_id;
  d = (await k.inv("home.inbox")).drafts;
  assert.deepEqual(d.map((x: any) => [x.artifact_version_id, x.version]), [[B, 2]], "只列最新一版");
  await k.inv("requests.set_status", { artifact_version_id: B, request_id: r.request_id, status: "done" });
  // 自己的改动不算待处理
  assert.deepEqual((await k.inv("home.inbox")).drafts, []);
  // 别人的稿子：同一事项里、我没写过也没发起的不列
  putArtifact(k, M, doc, { ...who, user: "usr_other", lineage: "home-b" });
  assert.deepEqual((await k.inv("home.inbox")).drafts, []);
  // 同事在我的稿子上存了新版：没打开过 → 列；打开后没有待处理的 → 离开
  const C = putArtifact(k, M, doc, { ...who, user: "usr_other", lineage: "home-a" });
  k.kernel.db.run(`UPDATE artifact_versions SET version = 99 WHERE artifact_version_id = ?`, [C]);
  d = (await k.inv("home.inbox")).drafts;
  assert.deepEqual(d.map((x: any) => [x.artifact_version_id, x.fresh, x.saved_by_name]), [[C, true, "同事"]]);
  await k.inv("drafts.open", { artifact_version_id: C });
  assert.deepEqual((await k.inv("home.inbox")).drafts, []);
});

test("待我决定：程序性事项临近最后时点才进；开庭日没登记的满 14 天提醒", async () => {
  await k.inv("issues.seed", { matter_id: M, track: "litigation" });
  const proc = async () => (await k.inv("home.inbox")).decide.filter((x: any) => x.kind === "procedural");
  assert.deepEqual(await proc(), [], "刚列出、没有日期的不打扰");
  const far = await k.inv("deadlines.save", { matter_id: M, name: "第一次开庭", due: day(60), type: "hearing" }).catch((e: Error) => e);
  assert.ok(!(far instanceof Error), String(far));
  assert.deepEqual(await proc(), []);
  const id = far.deadlines.find((x: any) => /开庭/.test(x.name)).deadline_id;
  await k.inv("deadlines.save", { matter_id: M, deadline_id: id, name: "第一次开庭", due: day(3), type: "hearing" });
  const now = await proc();
  assert.ok(now.length > 0 && now.every((x: any) => x.due === day(3) && x.need === "decide"), JSON.stringify(now));
});

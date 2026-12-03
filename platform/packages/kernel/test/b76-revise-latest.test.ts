/**
 * 第 76 批 L-1：修订稿只在最新一版上改、同一条款不重复出版本；出修订稿那一段剩最后几分钟（25 分钟时限的最后 5 分钟）收束。
 * 基线 QB-3（第 74 批真实端到端验收 B4）：审合同 + 修订稿一单 docx_revise 47 次，修订稿、清洁稿、对外版、修改对照表各重出到第 14 版，
 * 出修订稿那一段超过 25 分钟时限，任务以“部分完成”收尾。
 * - 修订稿不重复出版本：清单与最新一版写入的相同（amend: {}、原样重交）不重出；同一处修改在同一段里写入后只能再改写一次，
 *   再改的这一次不写入（修订稿保留最新一版写法，held 交助手写进答复）；换一段（独立复核后的修改轮）重新计数；
 *   写成之后重交完整清单却少了已写入的条目——不写（只在最新一版上改，撤掉要用 amend.remove 明说）。
 * - 剩 5 分钟收束：内核在出修订稿那一段进入最后几分钟时记 redline.wrap_up；之后 docx.revise 不再出新版本（status=wrap_up），
 *   没写入的条目交给助手列进最终答复，任务结束时“还差什么”也逐条列出（不依赖助手照办）。这一段还没写成过修订稿的照常写第一版。
 * 模型一律用脚本应答（不是真实模型验收）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b76-revise-latest-secret-0123456789ab";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx, readZipEntries, writeZip } from "@zr-legal/docx-engine";
import { importBytes, liveTaskIdentity, makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { mintTaskToken } from "../src/identity.ts";
import * as rv from "../src/tools/tools/revise.ts";
import * as ex from "../src/executor/executor.ts";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** 第 76 批新增的导出（改动前不存在：调用即失败，作反向验证）。 */
const need = <T>(mod: unknown, name: string): T => {
  const f = (mod as Record<string, unknown>)[name];
  if (f === undefined) throw new Error(`改动前的代码没有 ${name}`);
  return f as T;
};
type Patch = { anchor?: string; proposed_text?: string; comment?: string; paragraph_hint?: string };
type Plan = { patches: Patch[]; same: boolean; rewritten: string[]; held: { index: number }[]; dropped: { index: number }[]; pending: { index: number }[] };
const planAgainstLatest = (a: Patch[], n: Patch[], c: Record<string, number>): Plan => need<(a: Patch[], n: Patch[], c: Record<string, number>) => Plan>(rv, "planAgainstLatest")(a, n, c);
const patchKey = (x: Patch): string => need<(x: Patch) => string>(rv, "revisePatchKey")(x);

let tk: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_b76-revise-latest" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "off", ZR_REDLINE_LIMIT_MS: "60000" }, "b76-revise-latest");
});
after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

const wp = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
/** 设备采购合同：付款、交货、违约三条。extra 区分同一事项里的两份合同（同内容导入会去重）。 */
function contract(extra = ""): Buffer {
  const body = [
    wp("第三条 价款与支付"),
    wp("3.1 甲方应于本合同签订之日起5个工作日内向乙方支付定金人民币960,000元。"),
    wp("3.2 乙方收到每期款项之日起30日内开具发票。"),
    wp("第四条 交付"),
    wp("4.1 乙方应于收到发货款之日起60日内交货。"),
    wp("第五条 违约责任"),
    wp("5.1 乙方逾期交货的，每日按合同总价的万分之一支付违约金。"),
    ...(extra ? [wp(extra)] : []),
  ].join("");
  const files = readZipEntries(createDocx("设备采购合同", [{ heading: "占位", paragraphs: ["占位"] }]));
  files.set("word/document.xml", Buffer.from(files.get("word/document.xml")!.toString("utf8").replace(/<w:body>[\s\S]*?(<w:sectPr)/, `<w:body>${body}$1`)));
  return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
}

const P1: Patch = { anchor: "定金人民币960,000元", proposed_text: "定金人民币320,000元", comment: "意见1：定金降至10%" };
const P2: Patch = { anchor: "收到发货款之日起60日内", proposed_text: "2027年1月25日前", comment: "意见2：交货期写死日期" };
const P3: Patch = { anchor: "每日按合同总价的万分之一", proposed_text: "每日按合同总价的千分之一", comment: "意见3：违约金提高" };
const P4: Patch = { anchor: "收到每期款项之日起30日内开具发票", proposed_text: "在每期付款条件成就前开具合规发票", comment: "意见4：先票后款" };

async function reviseAgent(matterId: string, label: string) {
  const { Agent, fetch } = await import("undici");
  const live = liveTaskIdentity(tk, matterId, label);
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: tk.kernel.pipePath } });
  let seq = 0;
  const call = async (name: string, args: unknown) => {
    const r = (await fetch("http://tools.kwl/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name, arguments: args } }), dispatcher: agent }).then((x) => x.json())) as any;
    assert.equal(r.result?.isError, false, `${name}: ${JSON.stringify(r).slice(0, 800)}`);
    return r.result.structuredContent;
  };
  /** 不断言成功，原样返回 JSON-RPC 应答（看退回说明用） */
  const callRaw = async (name: string, args: unknown): Promise<any> =>
    (await fetch("http://tools.kwl/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name, arguments: args } }), dispatcher: agent })).json();
  /** 修订稿（内部版）写成了几版：同一个任务、同一份原件 */
  const versions = () => tk.kernel.db.all<{ version: number }>(`SELECT version FROM artifact_versions WHERE run_id = ? AND kind = 'revision_draft' AND filename LIKE '%（修订稿）.docx'`, [live.rid]).length;
  /** 内核在这个任务里记一条运行事件（模拟分段与收束；顺序号随意，不与别的冲突） */
  let evSeq = 70_000;
  const event = (type: string) => tk.kernel.db.run(`INSERT INTO run_events (run_id, attempt_id, seq, type, payload) VALUES (?,?,?,?,?)`, [live.rid, live.aid, ++evSeq, type, "{}"]);
  return { live, call, callRaw, versions, event, close: () => agent.close() };
}

async function newMatter(title: string, extra = "") {
  const { matter } = await tk.inv("matters.create", { title, stance: "买方", consent_status: "agreed", key_dates: { analysis_as_of: "2026-12-01" } });
  const doc = await importBytes(tk.inv, matter.matter_id, "设备采购合同（乙方稿）.docx", contract(extra), DOCX_MIME);
  return { matter, doc };
}

test("修订稿不重复出版本（纯函数）：与最新一版相同即不重出；同一处改写一次在上限之内、第二次换回最新一版写法；撤掉的、新加的分别列出", () => {
  const applied = [P1, P2];
  assert.equal(planAgainstLatest(applied, [P1, P2], {}).same, true, "原样重交");
  assert.equal(planAgainstLatest(applied, [{ ...P1 }, { ...P2 }], {}).same, true, "字段顺序、对象不同也算同一份");
  const reworded = { ...P1, proposed_text: "定金人民币300,000元" };
  const first = planAgainstLatest(applied, [reworded, P2], {});
  assert.equal(first.same, false);
  assert.deepEqual(first.rewritten, [patchKey(P1)], "改写了第 1 条");
  assert.deepEqual(first.patches, [reworded, P2]);
  // 这一段里第 1 条已经改写过一次：再改不写，换回最新一版的写法；只改了这一处的，等于没变
  const again = planAgainstLatest([reworded, P2], [{ ...P1, proposed_text: "定金人民币310,000元" }, P2], { [patchKey(P1)]: 1 });
  assert.deepEqual(again.held.map((h) => h.index), [1]);
  assert.deepEqual(again.patches, [reworded, P2]);
  assert.equal(again.same, true, "扣下之后与最新一版相同：不出新版本");
  assert.deepEqual(again.pending.map((p) => p.index), [1], "收束时它就是没写入的那一条");
  // 批注也算改写；锚点不同是另一处（新加），不算改写
  assert.deepEqual(planAgainstLatest(applied, [{ ...P1, comment: "换一句理由" }, P2], {}).rewritten.length, 1);
  const moved = planAgainstLatest(applied, [P2, P3], {});
  assert.deepEqual([moved.dropped.map((d) => d.index), moved.pending.map((p) => p.index), moved.rewritten], [[1], [2], []]);
});

test("修订稿不重复出版本：amend: {} 与原样重交不重出；同一处第二次改写不写入；写成后重交完整清单少了已写入的条目——不写", { timeout: 180_000 }, async () => {
  const { matter, doc } = await newMatter("L-1 不重复出版本");
  const a = await reviseAgent(matter.matter_id, "latest");
  try {
    const dv = doc.document_version_id;
    const v1 = await a.call("docx.revise", { document_version_id: dv, patches: [P1, P2, P3] });
    assert.equal(v1.status, "applied", JSON.stringify(v1).slice(0, 600));
    assert.equal(a.versions(), 1);
    // ① 与最新一版相同：不重出
    const same1 = await a.call("docx.revise", { document_version_id: dv, amend: {} });
    assert.equal(same1.status, "unchanged", JSON.stringify(same1).slice(0, 600));
    assert.equal(same1.latest_revision.artifact_version_id, v1.revision.artifact_version_id);
    // 原样重交（完全相同的参数由工具账本按幂等重放第一次的结果，不到这里；多写一个缺省的 occurrence: 0，内容相同、参数不同）
    const same2 = await a.call("docx.revise", { document_version_id: dv, patches: [{ ...P1, occurrence: 0 }, P2, P3] });
    assert.equal(same2.status, "unchanged", JSON.stringify(same2).slice(0, 600));
    assert.equal(a.versions(), 1, "两次都没有多出版本");
    // ② 第 1 条改写一次：在上限之内，出第 2 版
    const v2 = await a.call("docx.revise", { document_version_id: dv, amend: { replace: [{ index: 1, patch: { ...P1, proposed_text: "定金人民币300,000元" } }] } });
    assert.equal(v2.status, "applied", JSON.stringify(v2).slice(0, 600));
    assert.equal(a.versions(), 2);
    // ③ 同一段里第 1 条再改：不写入、不出版本，held 交助手写进答复
    const held = await a.call("docx.revise", { document_version_id: dv, amend: { replace: [{ index: 1, patch: { ...P1, proposed_text: "定金人民币310,000元" } }] } });
    assert.equal(held.status, "unchanged", JSON.stringify(held).slice(0, 800));
    assert.deepEqual(held.held.map((h: any) => h.index), [1]);
    assert.match(held.held_note, /已经改写过 1 次，同一处不再反复出版本/);
    assert.equal(a.versions(), 2);
    // 同一次里还加了一条新的：新的一条写入（第 3 版），第 1 条仍是第 2 版的写法
    const v3 = await a.call("docx.revise", { document_version_id: dv, amend: { replace: [{ index: 1, patch: { ...P1, proposed_text: "定金人民币310,000元" } }], add: [P4] } });
    assert.equal(v3.status, "applied", JSON.stringify(v3).slice(0, 800));
    assert.deepEqual(v3.held.map((h: any) => h.index), [1]);
    assert.deepEqual(v3.amend.text_changed, [], "被扣下的改写不算条文换了");
    const after3 = JSON.stringify(v3.changes);
    assert.match(after3, /定金人民币300,000元/);
    assert.doesNotMatch(after3, /310,000/);
    assert.equal(a.versions(), 3);
    // ④ 只在最新一版上改：重交完整清单少了已写入的第 2、3 条——整体不写，清单回到最新一版
    const drop = await a.call("docx.revise", { document_version_id: dv, patches: [P1, P4] });
    assert.equal(drop.status, "not_applied", JSON.stringify(drop).slice(0, 800));
    assert.equal(drop.reason, "drops_written");
    assert.deepEqual(drop.dropped.map((d: any) => d.index), [2, 3]);
    assert.match(drop.note, /用 amend 只写要换、要删、要加的几条/);
    // 第 76 批真实回归 L-cr4：退回时把还没写入的那一条拼成可照抄的 amend（定位同已写入的第 1 条 → 按序号替换）
    assert.deepEqual(drop.amend_example, { document_version_id: dv, amend: { replace: [{ index: 1, patch: P1 }] } });
    assert.match(drop.amend_example_note, /原样改交 amend_example/);
    assert.equal(a.versions(), 3);
    // 第 76 批真实回归 L-cr6：写成之后交空清单——退回说明给出补交的完整写法（第二轮起指向 docx.amend_revision）与上一次清单的条数
    const empty = await a.callRaw("docx.revise", { document_version_id: dv, patches: [] });
    assert.equal(empty.result?.isError, true, JSON.stringify(empty).slice(0, 600));
    const emptyText = JSON.stringify(empty.result);
    assert.match(emptyText, /上一次对这份文件提交了 4 条修改，已写成修订稿/);
    assert.match(emptyText, /改调用 docx\.amend_revision/);
    assert.match(emptyText, /\\"replace\\":\[\{\\"index\\":3/);
    assert.equal(a.versions(), 3);
    // 序号按最新一版的清单：明说撤掉第 3 条（不是第 1 条的改写，不受上限限制）
    const v4 = await a.call("docx.revise", { document_version_id: dv, amend: { remove: [3] } });
    assert.equal(v4.status, "applied", JSON.stringify(v4).slice(0, 800));
    assert.equal(v4.amend.base, 4);
    assert.match(JSON.stringify(v4.changes), /2027年1月25日前/, "第 2 条还在");
    assert.equal(a.versions(), 4);
    assert.match(v4.versions_note ?? "", /这一段已经写出 4 版修订稿/, "版数多了提醒攒齐一次补交");
    // 换一段（独立复核后的修改轮）：第 1 条可以再改一次
    a.event("review.fix_started");
    const v5 = await a.call("docx.revise", { document_version_id: dv, amend: { replace: [{ index: 1, patch: { ...P1, proposed_text: "定金人民币305,000元" } }] } });
    assert.equal(v5.status, "applied", JSON.stringify(v5).slice(0, 800));
    assert.equal(v5.held, undefined);
    assert.equal(a.versions(), 5);
  } finally {
    await a.close();
  }
});

test("剩5分钟收束：出修订稿那一段进入最后几分钟后，已写成过的不再出新版本，没写入的交给助手、也列进“还差什么”；没写成过的照常写第一版", { timeout: 180_000 }, async () => {
  const { matter, doc } = await newMatter("L-1 收束", "附：收束用例。");
  const a = await reviseAgent(matter.matter_id, "wrapup");
  const b = await reviseAgent(matter.matter_id, "wrapup-first");
  try {
    const dv = doc.document_version_id;
    a.event("redline.started");
    const v1 = await a.call("docx.revise", { document_version_id: dv, patches: [P1, P2] });
    assert.equal(v1.status, "applied");
    a.event("redline.wrap_up");
    const wrap = await a.call("docx.revise", { document_version_id: dv, amend: { replace: [{ index: 2, patch: { ...P2, proposed_text: "2027年1月20日前" } }], add: [P3] } });
    assert.equal(wrap.status, "wrap_up", JSON.stringify(wrap).slice(0, 800));
    assert.equal(wrap.written, false);
    assert.deepEqual(wrap.not_written.map((x: any) => x.index), [2, 3]);
    assert.match(wrap.not_written[1].proposed, /千分之一/);
    assert.match(wrap.note, /不要再调用 docx\.revise，把它们逐条写进最终答复/);
    assert.equal(a.versions(), 1, "没有多出版本");
    // 试写也不再做（收束时不再花时间在修订稿上）
    const dry = await a.call("docx.revise", { document_version_id: dv, dry_run: true, amend: {} });
    assert.equal(dry.status, "wrap_up");
    // 任务结束时“还差什么”逐条列出（不依赖助手照办）
    const lines = need<(db: unknown, runId: string) => string[]>(ex, "unwrittenRevisionLines")(tk.kernel.db, a.live.rid);
    assert.equal(lines.length, 1, JSON.stringify(lines));
    assert.match(lines[0]!, /《设备采购合同（乙方稿）（修订稿）\.docx》（第 \d+ 版）之后还有修改没有写进修订稿（出修订稿那一段最后几分钟不再出新版本）：第 2 条“收到发货款之日起60日内”→“2027年1月20日前”；第 3 条/);
    // 这一段结束、进入修改轮：修改轮照常写（收束只管出修订稿那一段），写完之后不再列
    a.event("redline.outcome");
    a.event("review.fix_started");
    const fix = await a.call("docx.revise", { document_version_id: dv, amend: {} });
    assert.equal(fix.status, "applied", JSON.stringify(fix).slice(0, 600));
    assert.equal(a.versions(), 2);
    assert.deepEqual(need<(db: unknown, runId: string) => string[]>(ex, "unwrittenRevisionLines")(tk.kernel.db, a.live.rid), []);
    // 另一个任务：收束时还没写成过修订稿——照常写第一版（一版也没有比多一版更糟）
    b.event("redline.started");
    b.event("redline.wrap_up");
    const first = await b.call("docx.revise", { document_version_id: dv, patches: [P1] });
    assert.equal(first.status, "applied", JSON.stringify(first).slice(0, 600));
  } finally {
    await a.close();
    await b.close();
  }
});

test("剩5分钟收束（出修订稿那一段整段跑）：时限 60 秒时最后 12 秒记 redline.wrap_up；之后补交不出新版本，任务照常完成、“还差什么”列出没写入的一条", { timeout: 180_000 }, async () => {
  const clock = (ex as unknown as { redlineClock?: { now: () => number } }).redlineClock;
  const realNow = clock?.now;
  const { matter } = await tk.inv("matters.create", { title: "L-1 收束整段", stance: "买方", basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同第 9 条", model_endpoint: "standard" });
  const docx = createDocx("设备买卖合同", [{ heading: "第二条 价款", paragraphs: ["2.1 价款为人民币120万元，合同签订后三日内一次付清。", "2.2 乙方应于合同签订后60日内交货。"] }], { mark: false });
  const doc = await importBytes(tk.inv, matter.matter_id, "设备买卖合同（对方稿）.docx", docx, DOCX_MIME);
  let runId = "";
  let waitUntil = 0;
  const seen: { rev2?: string } = {};
  const msgs = (body: Record<string, unknown>) => (Array.isArray(body.messages) ? (body.messages as { role?: string; tool_call_id?: string; content?: unknown }[]) : []);
  cloud.model.script = (body) => {
    const ms = msgs(body);
    const users = ms.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content ?? ""));
    if (!(users[0] ?? "").includes("B76WRAP")) return null;
    const done = (id: string) => ms.some((m) => m.role === "tool" && m.tool_call_id === id);
    if (!done("render_1")) return { toolCalls: [{ id: "render_1", name: "mcp__legal__docx_render_report", args: { title: "审查意见书（内部稿）", sections: [{ heading: "一、付款与交货", paragraphs: ["第 2.1 款一次付清对买方不利，必须修改为验收合格后付款。第 2.2 款交货期改为固定日期。"] }] } }] };
    if (!users.some((u) => u.includes("【出建议修订稿】"))) return { content: "审查意见书已出。建议修订稿随后生成。" };
    if (!done("rev_1")) {
      // 出修订稿那一段开始：把这一段的钟拨快 49 秒（时限 60 秒，最后 12 秒收束）
      if (clock && realNow) clock.now = () => realNow() + 49_000;
      return { toolCalls: [{ id: "rev_1", name: "mcp__legal__docx_revise", args: { document_version_id: doc.document_version_id, patches: [{ anchor: "合同签订后三日内一次付清", proposed_text: "验收合格后十日内一次付清", comment: "付款节点" }] } }] };
    }
    const wrapped = !!tk.kernel.db.get(`SELECT 1 AS x FROM run_events WHERE run_id = ? AND type = 'redline.wrap_up'`, [runId]);
    // 等内核下一次轮询（每 0.8 秒）记下收束：上游回 429，引擎按 0.5 秒起翻倍退避后重试（最多等 15 秒）
    waitUntil ||= Date.now() + 15_000;
    if (!done("rev_2") && !wrapped && Date.now() < waitUntil) return { status: 429, content: "rate limited" };
    if (!done("rev_2")) return { toolCalls: [{ id: "rev_2", name: "mcp__legal__docx_revise", args: { document_version_id: doc.document_version_id, amend: { add: [{ anchor: "合同签订后60日内交货", proposed_text: "2027年1月25日前交货", comment: "交货期" }] } } }] };
    seen.rev2 = JSON.stringify(ms.find((m) => m.role === "tool" && m.tool_call_id === "rev_2")?.content ?? "");
    return { content: "建议修订稿、清洁稿与修改对照表已生成。没有写入修订稿的修改：第 2.2 款交货期改为“2027年1月25日前交货”（时限内未写入，请律师在 Word 里修改）。" };
  };
  try {
    const est = await tk.inv("runs.estimate", { matter_id: matter.matter_id, scenario: "a1.agent_task", document_version_ids: [doc.document_version_id] });
    const run = await tk.inv("runs.start", { matter_id: matter.matter_id, estimate_id: est.estimate_id, idempotency_key: `b76wrap-${Date.now()}`, goal: "B76WRAP 审查这份设备买卖合同", skill: "contract-review", skill_args: { type: "买卖", redline: "要：按审查意见直接在原件上写修订" }, document_version_ids: [doc.document_version_id], mode: "default", plan_first: false });
    runId = run.run_id;
    const done = await waitRun(tk.inv, run.run_id, 150_000);
    const types = done.events.map((e: any) => e.type);
    const started = done.events.find((e: any) => e.type === "redline.started");
    assert.equal(started?.payload.wrap_up_ms, 12_000, "60 秒时限取五分之一");
    assert.ok(types.includes("redline.wrap_up"), JSON.stringify(types));
    assert.match(seen.rev2 ?? "", /wrap_up/, `收束之后的补交被拦下：${JSON.stringify(types)}`);
    const revisions = done.artifacts.filter((x: any) => x.kind === "revision_draft" && /（修订稿）\.docx$/.test(x.filename));
    assert.equal(revisions.length, 1, JSON.stringify(done.artifacts.map((x: any) => x.filename)));
    assert.equal(done.events.find((e: any) => e.type === "redline.outcome")?.payload.status, "succeeded");
    assert.equal(done.run.status, "succeeded", JSON.stringify(types));
    const remaining = JSON.stringify(done.events.find((e: any) => e.type === "run.succeeded")?.payload.remaining ?? []);
    assert.match(remaining, /之后还有修改没有写进修订稿（出修订稿那一段最后几分钟不再出新版本）：第 2 条“合同签订后60日内交货”→“2027年1月25日前交货”/);
  } finally {
    cloud.model.script = null;
    if (clock && realNow) clock.now = realNow;
  }
});

test("出修订稿那一段的话写明版本纪律与收束；收束时长 25 分钟取 5 分钟、时限很短取五分之一", () => {
  const wrapUpMs = need<(l: number) => number>(ex, "redlineWrapUpMs");
  assert.equal(wrapUpMs(ex.REDLINE_LIMIT_MS), 5 * 60_000);
  assert.equal(wrapUpMs(60_000), 12_000);
  const p = ex.redlineStagePrompt(ex.REDLINE_LIMIT_MS, wrapUpMs(ex.REDLINE_LIMIT_MS));
  assert.match(p, /这一段的工作时限约 25 分钟/);
  assert.match(p, /最后约 5 分钟修订稿不再出新版本（docx\.revise 返回 wrap_up）/);
  assert.match(p, /把要更正的攒齐了一次补交/);
  assert.match(p, /同一处修改写入后这一段里只能再改一次/);
});

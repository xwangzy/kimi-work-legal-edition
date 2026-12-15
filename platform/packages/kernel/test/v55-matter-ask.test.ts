/**
 * V55 恢复第 3、9 项：事项里随时说一句话（带上正在看的那一项、沿用原会话）、记录合并对话与任务、目标篇幅与每版字数差。
 * 任务真实跑完整条链（本机引擎 + 脚本化上游），断言发出去的提示里有没有、登记了什么。人名公司名全部虚构。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-matter-ask-secret-0123456789";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx } from "@zr-legal/docx-engine";
import { importBytes, makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { FULL_BASIS, putArtifact, until } from "./v55-helpers.ts";
import { checkLength, countText, docxLength, lengthLine, lengthTargetOf } from "../src/services/text-length.ts";
import { replyExcerpt, viewingOf } from "../src/services/matter-ask.ts";

let k: TestKernel;
let cloud: CloudV0;
let M = "";
let tenant = "";
let user = "";
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_v55-matter-ask" });
  k = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "off" }, "v55-matter-ask");
  const { matter } = await k.inv("matters.create", { title: "买卖合同纠纷（虚构）", stance: "被告", basis: FULL_BASIS, basis_source: "engagement_terms", basis_ref: "委托代理合同 第 9 条", model_endpoint: "standard" });
  M = matter.matter_id;
  const m = k.kernel.db.get<any>(`SELECT tenant_id, user_id FROM matters JOIN matter_members USING (matter_id) WHERE matter_id = ?`, [M]) ?? k.kernel.db.get<any>(`SELECT m.tenant_id, mm.user_id FROM matters m JOIN matter_members mm ON mm.matter_id = m.matter_id WHERE m.matter_id = ?`, [M]);
  tenant = m.tenant_id;
  user = m.user_id;
});
after(async () => {
  await k.kernel.close();
  await cloud.close();
});

const snapOf = (id: string): any => JSON.parse(k.kernel.db.get<{ input_snapshot: string }>(`SELECT input_snapshot FROM runs WHERE run_id = ?`, [id])!.input_snapshot);
const start = async (goal: string, extra: Record<string, unknown> = {}, docs: string[] = []): Promise<any> => {
  const est = await k.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: docs });
  return k.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `ask-${Date.now()}-${Math.random()}`, goal, document_version_ids: docs, mode: extra.followup_of ? undefined : "default", plan_first: false, ...extra });
};
const usersOf = (b: any): string => (b.messages ?? []).filter((m: any) => m.role === "user").map((m: any) => JSON.stringify(m.content ?? "")).join("\n");

test("字数同 Word 的数法；目标只认两种写法；核对按实际字数", () => {
  assert.equal(countText("原告主张，已交付 100 台设备。"), 13);
  assert.equal(countText("Purchase Agreement 第5条"), 5);
  assert.equal(countText(""), 0);
  const b = createDocx("说明", [{ heading: "一、事实", paragraphs: ["原告已付款。"] }]);
  assert.equal(docxLength(b), countText("说明") + countText("一、事实") + countText("原告已付款。"));
  assert.deepEqual(lengthTargetOf({ max: 3000 }), { max: 3000 });
  assert.deepEqual(lengthTargetOf({ keep: true }), { keep: true });
  assert.equal(lengthTargetOf(null), null);
  for (const bad of [{ max: 3 }, { max: 2.5 }, { max: 1e9 }, {}, { max: 3000, keep: true }, "3000", []]) assert.throws(() => lengthTargetOf(bad), /篇幅/);
  assert.deepEqual(checkLength({ max: 100 }, 130, null), { target: { max: 100 }, limit: 100, chars: 130, over: 30 });
  assert.deepEqual(checkLength({ keep: true }, 90, 100), { target: { keep: true }, limit: 100, chars: 90, over: 0 });
  assert.equal(checkLength({ keep: true }, 90, null)!.limit, null, "没有上一版可比，不编一个上限");
  assert.equal(checkLength({ max: 100 }, null, null), null);
  assert.match(lengthLine({ keep: true }, 812), /不超过 812 字/);
  assert.equal(replyExcerpt("## 结论\n\n- **可以**抗辩，见[第二条](x)\n\n| 表 | 头 |\n|---|---|\n"), "结论 可以抗辩，见第二条");
});

test("说话时正在看的那一项由内核取、写进提示；别的事项的编号被拒；目标篇幅写进提示、写完按实际字数核对", { timeout: 200_000 }, async () => {
  const doc = await importBytes(k.inv, M, "送货单.txt", Buffer.from("甲公司于 2026 年 3 月 2 日向乙公司交付压装设备一台，乙公司签收。", "utf8"), "text/plain");
  const issue = (await k.inv("issues.set", { matter_id: M, type: "ours", text: "设备未经验收，付款条件没有成就", choice: "lead" })).issue_id;
  const bodies: any[] = [];
  const long = "被告认为付款条件尚未成就。".repeat(20);
  cloud.model.script = (body: any) => {
    const u = usersOf(body);
    if (!u.includes("ASKONE")) return null;
    bodies.push(body);
    const ms = body.messages as any[];
    const done = (id: string) => ms.some((m) => m.role === "tool" && m.tool_call_id === id);
    if (u.includes("ASKTWO")) {
      if (done("two_1")) return { content: "已压缩。" };
      const id = /成果编号 (artv_[0-9a-f-]+)/.exec([...ms].reverse().find((m) => m.role === "user" && JSON.stringify(m.content).includes("ASKTWO")) ? u.slice(u.lastIndexOf("ASKTWO")) : "")?.[1];
      return { toolCalls: [{ id: "two_1", name: "mcp__legal__docx_edit_draft", args: { artifact_version_id: id, patches: [{ anchor: long, proposed_text: "被告认为付款条件尚未成就。" }] } }] };
    }
    if (!done("one_1")) return { toolCalls: [{ id: "one_1", name: "mcp__legal__docx_render_report", args: { title: "付款条件说明", sections: [{ heading: "一、付款条件", paragraphs: [long] }] } }] };
    return { content: "## 结论\n\n付款条件**没有成就**，依据见说明。" };
  };
  try {
    await assert.rejects(start("ASKONE", { viewing: { kind: "document", id: "doc_other" } }, [doc.document_version_id]), /不在这个事项里/);
    await assert.rejects(start("ASKONE", { viewing: { kind: "page", id: null } }, [doc.document_version_id]), /不认识/);
    const r1 = await start("ASKONE 把这一项写成一页说明", { viewing: { kind: "issue", id: issue }, length_target: { max: 120 } }, [doc.document_version_id]);
    const d1 = await waitRun(k.inv, r1.run_id, 120_000);
    assert.equal(d1.run.status, "succeeded", JSON.stringify(d1.events.map((e: any) => e.type)));
    const first = usersOf(bodies[0]);
    assert.match(first, /律师说这句话时正在看】律师正在看我方主张：1\. 设备未经验收/);
    assert.match(first, /每份文书正文不超过 120 字/);
    // 工具结果把内核数出来的字数告诉了助手
    const toolMsg = JSON.stringify(bodies.at(-1).messages.filter((m: any) => m.role === "tool"));
    assert.match(toolMsg, /正文实际 \d+ 字，比律师定的 120 字多 \d+ 字/);
    const g1 = await k.inv("runs.get", { run_id: r1.run_id });
    const f1 = g1.artifacts.find((a: any) => a.filename === "付款条件说明.docx");
    const real = countText("付款条件说明") + countText("一、付款条件") + countText(long);
    assert.equal(f1.length.chars, real);
    assert.equal(f1.length.delta, null);
    assert.equal(f1.length.check.over, real - 120, "超出如实给出");

    // 输入框：正在看这份成果 → 接写出它的那一件
    const ctx = await k.inv("matter.ask_context", { matter_id: M, viewing: { kind: "artifact", id: f1.artifact_version_id } });
    assert.equal(ctx.viewing.label, "《付款条件说明》");
    assert.equal(ctx.follow.run_id, r1.run_id);
    assert.deepEqual(ctx.follow.document_version_ids, [doc.document_version_id]);
    assert.equal(ctx.live, null);
    assert.equal(ctx.ai_block, null);

    // 追问沿用原会话：前一轮的消息原样在前（前缀缓存才命中），目标篇幅没另定就沿用
    const n = bodies.length;
    const r2 = await start("ASKTWO 压缩一下", { followup_of: r1.run_id, viewing: { kind: "artifact", id: f1.artifact_version_id } }, [doc.document_version_id]);
    const d2 = await waitRun(k.inv, r2.run_id, 120_000);
    assert.equal(d2.run.status, "succeeded", JSON.stringify(d2.events.map((e: any) => e.type)));
    assert.equal(snapOf(r2.run_id).continue_session_id.length > 0, true);
    assert.deepEqual(snapOf(r2.run_id).length_target, { max: 120 });
    const before1 = bodies[0].messages, after1 = bodies[n].messages;
    assert.deepEqual(after1.slice(0, 2), before1.slice(0, 2), "第二轮的开头与第一轮逐字相同");
    assert.match(usersOf(bodies[n]), /律师正在看成果《付款条件说明\.docx》/);
    const g2 = await k.inv("runs.get", { run_id: r2.run_id });
    const f2 = g2.artifacts.find((a: any) => a.filename === "付款条件说明.docx");
    assert.equal(f2.length.delta, f2.length.chars - real, "比上一版少多少");
    assert.ok(f2.length.delta < 0);
    assert.equal(f2.length.check.over, 0);

    // 记录：两轮合成一件，问与答都在，点得回去，可以接着说
    const t = await k.inv("matter.timeline", { matter_id: M });
    assert.equal(t.threads.length, 1);
    assert.deepEqual(t.threads[0].turns.map((x: any) => [x.id, x.kind, x.mine]), [[r1.run_id, "run", true], [r2.run_id, "run", true]]);
    assert.match(t.threads[0].turns[0].reply, /^结论 付款条件没有成就/);
    assert.deepEqual(t.threads[0].turns[0].files.map((f: any) => f.filename), ["付款条件说明.docx"]);
    assert.equal(t.threads[0].follow.run_id, r2.run_id);
    const th = (await k.inv("matter.thread", { matter_id: M, run_id: r2.run_id })).thread;
    assert.equal(th.turns[0].reply, "## 结论\n\n付款条件**没有成就**，依据见说明。", "抽屉里看的是完整答复");
    assert.equal((await k.inv("matter.thread", { matter_id: M, run_id: "run_none" })).thread, null);
    // 又做一遍、内容逐字相同：内核不另登记一版，但记录里这一轮照样有答复、有文件
    const r3 = await start("ASKONE 把这一项写成一页说明", {}, [doc.document_version_id]);
    assert.equal((await waitRun(k.inv, r3.run_id, 120_000)).run.status, "succeeded");
    const again = (await k.inv("matter.timeline", { matter_id: M })).threads.find((x: any) => x.turns.some((y: any) => y.id === r3.run_id)).turns.at(-1);
    assert.match(again.reply, /^结论 付款条件没有成就/);
    assert.deepEqual(again.files.map((f: any) => f.filename), ["付款条件说明.docx"]);
    assert.match((await k.inv("matter.thread", { matter_id: M, run_id: r3.run_id })).thread.turns.at(-1).reply, /^## 结论/);
  } finally {
    cloud.model.script = null;
  }
});

test("期限：等本人独立填一遍的不带日期；空事项没有争点就不带", async () => {
  const { matter } = await k.inv("matters.create", { title: "空事项（虚构）", stance: "原告" });
  for (const kind of ["issues", "deadlines"]) assert.equal((await k.inv("matter.ask_context", { matter_id: matter.matter_id, viewing: { kind } })).viewing, null);
  const c = await k.inv("matter.ask_context", { matter_id: matter.matter_id, viewing: { kind: "issue", id: "nope" } });
  assert.equal(c.viewing, null, "那一项没了不拦说话");
  assert.equal(c.follow, null);
  assert.equal(c.ai_block.code, "basis_missing");
  await k.inv("deadlines.save", { matter_id: matter.matter_id, name: "举证期限届满", due: "2027-01-20", remind: false });
  assert.equal((await k.inv("matter.ask_context", { matter_id: matter.matter_id, viewing: { kind: "deadlines" } })).viewing.label, "1 个期限");
  await assert.rejects(k.inv("matter.timeline", { matter_id: "mat_none" }), /无权查看/);
  // 还等本人独立填的那次送达：名称、日期都不出现
  const row = (o: object) => ({ deadline_id: "d1", service_id: "s1", name: "上诉期", due: "2027-02-01", basis: null, status: "open", blind: false, ...o });
  const stub = { flowOf: () => ({}), restore: null, deadlines: () => [row({ blind: true }), row({ deadline_id: "d2", service_id: "s2", name: "举证期限" })] } as any;
  const v = viewingOf(stub, "m", { kind: "deadlines" }, {} as any);
  assert.match(v!.text, /举证期限/);
  assert.doesNotMatch(v!.text, /上诉期/);
  assert.equal(viewingOf(stub, "m", { kind: "service", id: "s1" }, {} as any), null);
});

test("在文书上按意见改：目标篇幅跟着这一稿走，写进版本；记录里看得到说了什么", { timeout: 60_000 }, async () => {
  const A = putArtifact(k, M, createDocx("备忘", [{ heading: "一、背景", paragraphs: ["双方于三月签约。", "货物已经交付。"] }]), { tenant, user, filename: "备忘.docx", lineage: "len-edit" });
  const p0 = await k.inv("drafts.open", { artifact_version_id: A });
  assert.equal(p0.length.delta, null);
  const key = p0.blocks.find((b: any) => b.text.includes("三月签约")).key;
  let asked = "";
  let turn = 0;
  cloud.model.script = (body: any) => {
    asked = usersOf(body) || asked;
    if (turn++ === 0) return { toolCalls: [{ id: "e1", name: "replace_paragraph", args: { block: `P${p0.blocks.findIndex((b: any) => b.key === key) + 1}`, text: "双方于三月签订买卖合同，约定货到付款并另行验收。", reason: "补全" } }] };
    return { content: "已补全。" };
  };
  try {
    await assert.rejects(k.inv("requests.run", { artifact_version_id: A, request_ids: ["x"], length_target: { max: 1 } }), /篇幅/);
    const rid = (await k.inv("requests.add", { artifact_version_id: A, blocks: [key], text: "把签约写完整" })).request_id;
    await k.inv("requests.run", { artifact_version_id: A, request_ids: [rid], length_target: { keep: true } });
    await until(async () => (await k.inv("drafts.status", { artifact_version_id: A })).running === null, 30_000);
    const latest = (await k.inv("drafts.status", { artifact_version_id: A })).latest_artifact_version_id;
    assert.notEqual(latest, A);
    assert.match(asked, new RegExp(`不超过 ${p0.length.chars} 字`));
    const p = await k.inv("drafts.open", { artifact_version_id: latest });
    assert.ok(p.length.delta > 0);
    assert.deepEqual(p.length.check, { target: { keep: true }, limit: p0.length.chars, chars: p.length.chars, over: p.length.delta });
    assert.deepEqual(p.versions.map((v: any) => v.delta), [null, p.length.delta]);
    // 之后律师自己改的一稿不再背着这个目标
    const b = p.blocks.find((x: any) => x.text.includes("货物已经交付"));
    await k.inv("drafts.edit", { artifact_version_id: latest, rev: 0, ops: [{ op: "replace", block: b.key, text: "货物已交付。" }] });
    const c = await k.inv("drafts.commit", { artifact_version_id: latest });
    const p3 = await k.inv("drafts.open", { artifact_version_id: c.artifact_version_id });
    assert.equal(p3.length.check, null);
    assert.ok(p3.length.delta < 0);
    const t = (await k.inv("matter.timeline", { matter_id: M })).threads.find((x: any) => x.turns[0].kind === "edit");
    assert.equal(t.title, "修改《备忘》");
    assert.equal(t.turns[0].ask, "把签约写完整");
    assert.equal(t.turns[0].files[0].artifact_version_id, latest);
  } finally {
    cloud.model.script = null;
  }
});

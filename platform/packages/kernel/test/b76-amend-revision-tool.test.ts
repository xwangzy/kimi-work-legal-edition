/**
 * 第 76 批 L 第二轮真实回归：压缩上下文之后，主代理对 docx.revise 连发空 patches（L-cr6、L-cr3、L-cr1 三单共 41 次），
 * 思考里写着“改用 amend”，发出的仍是同一个 `{"document_version_id":…,"patches":[]}`；派出的子代理（新上下文）第一次就用 amend 写成。
 * 修法（结构上，不只改说明文字）：
 * - 补交单设一个工具 docx.amend_revision：参数平铺（document_version_id + replace / remove / add），没有 patches，
 *   合成与写入完全走 docx.revise 的 amend 路径（同一份上一次清单、最新一版纪律、held、wrap_up 与返回）；
 * - docx.revise 收到空 patches 时，退回说明指向 docx.amend_revision 并给可照抄的写法；同一任务、同一份原件连发时写明连发次数，
 *   并给出出路（V55 A3 起引擎里没有子代理：先把清单写成文字再填参数，写不成的交律师）；
 * - 写入后的说明、被退回的说明、出修订稿那一段与修改轮的提示、方法模板都写明用 docx.amend_revision 补交。
 * 模型一律用脚本应答（不是真实模型验收）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b76-amend-revision-secret-0123456789ab";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx, readZipEntries, writeZip } from "@zr-legal/docx-engine";
import { LEGAL_MCP_TOOLS } from "@zr-legal/domain";
import { readbackToolOf } from "@zr-legal/egress-gate";
import { importBytes, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { mintTaskToken } from "../src/identity.ts";
import { findTool, legalToolLockProblems } from "../src/tools/registry.ts";
import * as rv from "../src/tools/tools/revise.ts";
import { redlineStagePrompt } from "../src/executor/executor.ts";
import { fixPrompt } from "../src/services/independent-review.ts";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

let tk: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_b76-amend-revision" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "off", ZR_REDLINE_LIMIT_MS: "600000" }, "b76-amend-revision");
});
after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

const wp = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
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

type Patch = { anchor: string; proposed_text: string; comment?: string };
const P1: Patch = { anchor: "定金人民币960,000元", proposed_text: "定金人民币320,000元", comment: "意见1：定金降至10%" };
const P2: Patch = { anchor: "收到发货款之日起60日内", proposed_text: "2027年1月25日前", comment: "意见2：交货期写死日期" };
const P3: Patch = { anchor: "每日按合同总价的万分之一", proposed_text: "每日按合同总价的千分之一", comment: "意见3：违约金提高" };
const P4: Patch = { anchor: "收到每期款项之日起30日内开具发票", proposed_text: "在每期付款条件成就前开具合规发票", comment: "意见4：先票后款" };

async function toolAgent(matterId: string, label: string) {
  const { Agent, fetch } = await import("undici");
  const live = liveTaskIdentity(tk, matterId, label);
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: tk.kernel.pipePath } });
  let seq = 0;
  const rpc = async (method: string, params: unknown): Promise<any> =>
    (await fetch("http://tools.kwl/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }), dispatcher: agent })).json();
  const call = async (name: string, args: unknown) => {
    const r = await rpc("tools/call", { name, arguments: args });
    assert.equal(r.result?.isError, false, `${name}: ${JSON.stringify(r).slice(0, 800)}`);
    return r.result.structuredContent;
  };
  /** 退回的说明文字（JSON-RPC 结果整体转成文字，看说明用） */
  const fail = async (name: string, args: unknown): Promise<string> => {
    const r = await rpc("tools/call", { name, arguments: args });
    assert.ok(r.result?.isError === true || r.error, `${name} 应当被退回：${JSON.stringify(r).slice(0, 600)}`);
    return JSON.stringify(r.result ?? r.error);
  };
  const versions = () => tk.kernel.db.all<{ version: number }>(`SELECT version FROM artifact_versions WHERE run_id = ? AND kind = 'revision_draft' AND filename LIKE '%（修订稿）.docx'`, [live.rid]).length;
  return { live, rpc, call, fail, versions, close: () => agent.close() };
}

async function newMatter(title: string, extra = "") {
  const { matter } = await tk.inv("matters.create", { title, stance: "买方", consent_status: "agreed", key_dates: { analysis_as_of: "2026-12-01" } });
  const doc = await importBytes(tk.inv, matter.matter_id, "设备采购合同（乙方稿）.docx", contract(extra), DOCX_MIME);
  return { matter, doc };
}

test("空 patches 的退回说明（纯函数）：指向 docx.amend_revision、给可照抄的平铺写法；连发时写明次数并给出“先写成文字清单再填参数”的路", () => {
  const first = rv.emptyPatchesMessage("docv_x", { count: 69, written: true });
  assert.match(first, /上一次对这份文件提交了 69 条修改，已写成修订稿/);
  assert.match(first, /不要再调用 docx\.revise，改调用 docx\.amend_revision/);
  assert.match(first, /\{"document_version_id":"docv_x","replace":\[\{"index":3,"patch":\{"anchor":"原文里要改的那段文字","proposed_text":"改成的文字"\}\}\]\}/);
  assert.doesNotMatch(first, /连续第/, "第一次不写连发");
  const again = rv.emptyPatchesMessage("docv_x", { count: 69, written: true }, 3);
  assert.match(again, /这已是连续第 3 次发出同一个空调用/);
  assert.match(again, /先在回复里把要改的每一条写成“序号、原文、新文字”/);
  // 没有上一次清单：仍要求 patches 至少一条（首次提交照旧）
  assert.match(rv.emptyPatchesMessage("docv_x", null), /patches 至少一条/);
});

test("docx.amend_revision 登记：参数平铺（无 patches、无 amend），锁文件已登记、对助手开放，读回规则与 docx.revise 同一", () => {
  const t = findTool("docx.amend_revision");
  assert.ok(t, "注册表里有 docx.amend_revision");
  const schema = t!.inputSchema as any;
  assert.deepEqual(schema.required, ["document_version_id"]);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties).sort(), ["add", "document_version_id", "remove", "replace"]);
  assert.deepEqual(schema.properties.replace.items.required, ["index", "patch"]);
  assert.deepEqual(schema.properties.add.items, (findTool("docx.revise")!.inputSchema as any).properties.patches.items, "add 每条与 docx.revise 的 patches 同一写法");
  assert.equal(t!.sideEffect, "write_draft");
  assert.equal(t!.resource, "matter_documents");
  assert.ok((LEGAL_MCP_TOOLS as readonly string[]).includes("docx.amend_revision"));
  assert.equal(legalToolLockProblems().get("docx.amend_revision"), undefined, "锁文件登记且 schema 一致");
  assert.equal(readbackToolOf("mcp__legal__docx_amend_revision"), "docx.amend_revision");
  assert.match(t!.description, /三项至少写一项/);
  assert.match(findTool("docx.revise")!.description, /docx\.amend_revision/);
});

test("补交提示一处不漏：出修订稿那一段、修改轮（修订任务与审合同两段）、写入后的说明都写明 docx.amend_revision", () => {
  assert.match(redlineStagePrompt(25 * 60_000, 5 * 60_000), /调用 docx\.amend_revision（document_version_id 加 replace \/ remove \/ add/);
  const f = [{ no: 1, where: "第 3.1 条", problem: "定金比例过高", basis: "民法典第五百八十六条", fix: "降到 10%", must: true }];
  assert.match(fixPrompt("revise", f, ""), /在原件上用补交方式只交这次要更正的几条：调用 docx\.amend_revision/);
  assert.match(fixPrompt("review", f, "", undefined, [{ filename: "审查意见书（内部稿）.docx", artifact_version_id: "artv_1", kind: "docx" }], [], ["设备采购合同（乙方稿）（修订稿）.docx"]), /落在合同条文上的意见不用 docx\.edit_draft，在原件上用补交方式只交要更正的几条：调用 docx\.amend_revision/);
});

test("docx.amend_revision 真实调用：写成后连发空 patches→说明写明连发次数；改用平铺补交写入新版本，与 amend 同一合成；空补交、嵌套 amend、没提交过的原件都退回", { timeout: 180_000 }, async () => {
  const { matter, doc } = await newMatter("补交修订工具");
  const a = await toolAgent(matter.matter_id, "b76-amend-1");
  try {
    const dv = doc.document_version_id;
    // 没提交过清单就补交：照 amend 路径退回
    assert.match(await a.fail("docx.amend_revision", { document_version_id: dv, replace: [{ index: 1, patch: P1 }] }), /本任务还没有对这份文件提交过修改清单，请用 patches 提交完整清单/);
    const v1 = await a.call("docx.revise", { document_version_id: dv, patches: [P1, P2, P3, P4] });
    assert.equal(v1.status, "applied", JSON.stringify(v1).slice(0, 800));
    assert.match(v1.note, /调用 docx\.amend_revision（document_version_id 加 replace \/ remove \/ add/, "写入后的说明指向补交工具");
    assert.equal(a.versions(), 1);
    // 写成之后连发空 patches：第一次给写法，第二次起写明连发次数与出路
    const e1 = await a.fail("docx.revise", { document_version_id: dv, dry_run: false, patches: [] });
    assert.match(e1, /上一次对这份文件提交了 4 条修改，已写成修订稿/);
    assert.match(e1, /改调用 docx\.amend_revision/);
    assert.doesNotMatch(e1, /连续第/);
    const e2 = await a.fail("docx.revise", { document_version_id: dv, dry_run: false, patches: [] });
    assert.match(e2, /这已是连续第 2 次发出同一个空调用/);
    assert.match(e2, /先在回复里把要改的每一条写成“序号、原文、新文字”/);
    assert.equal(a.versions(), 1, "空调用不出版本");
    // 补交工具：空的退回并给写法
    assert.match(await a.fail("docx.amend_revision", { document_version_id: dv }), /replace、remove、add 都是空的[\s\S]*\\"replace\\":\[/);
    assert.match(await a.fail("docx.amend_revision", { document_version_id: dv, replace: [], remove: [], add: [] }), /都是空的/);
    // 照抄 docx.revise 的嵌套写法：参数校验退回（平铺工具没有 amend）
    assert.match(await a.fail("docx.amend_revision", { document_version_id: dv, amend: { remove: [1] } }), /params\.amend 不在 schema 允许范围/);
    // 平铺补交：换第 1 条、删第 4 条、加一条——与 docx.revise 的 amend 同一合成，出第 2 版
    const v2 = await a.call("docx.amend_revision", {
      document_version_id: dv,
      replace: [{ index: 1, patch: { ...P1, proposed_text: "定金人民币300,000元" } }],
      remove: [4],
      add: [{ anchor: "开具发票", proposed_text: "开具增值税专用发票", comment: "意见5：发票类型" }],
    });
    assert.equal(v2.status, "applied", JSON.stringify(v2).slice(0, 800));
    assert.equal(v2.amend.base, 4);
    assert.equal(v2.amend.replaced, 1);
    assert.equal(v2.amend.removed, 1);
    assert.equal(v2.amend.added, 1);
    assert.equal(v2.amend.total, 4);
    const after2 = JSON.stringify(v2.changes);
    assert.match(after2, /定金人民币300,000元/);
    assert.match(after2, /增值税专用发票/);
    assert.equal(a.versions(), 2);
    // 有一次非空调用后连发计数清零：再交空 patches 又从第一次算
    const e3 = await a.fail("docx.revise", { document_version_id: dv, patches: [] });
    assert.doesNotMatch(e3, /连续第/);
    assert.match(e3, /上一次对这份文件提交了 4 条修改/, "上一次清单已是补交后合成的 4 条");
    // 下一次补交的序号按合成后的新清单：第 4 条是刚加的那条
    const v3 = await a.call("docx.amend_revision", { document_version_id: dv, remove: [4] });
    assert.equal(v3.status, "applied", JSON.stringify(v3).slice(0, 800));
    assert.equal(v3.amend.base, 4);
    assert.equal(v3.amend.total, 3);
    assert.equal(a.versions(), 3);
  } finally {
    await a.close();
  }
});

test("docx.amend_revision 出现在 tools/list 里（助手看得到）", { timeout: 60_000 }, async () => {
  const { matter } = await newMatter("补交修订工具·清单", "6.1 本合同一式两份。");
  const a = await toolAgent(matter.matter_id, "b76-amend-2");
  try {
    const r = await a.rpc("tools/list", {});
    const t = (r.result?.tools ?? []).find((x: any) => x.name === "docx.amend_revision");
    assert.ok(t, JSON.stringify(r).slice(0, 400));
    assert.deepEqual(Object.keys(t.inputSchema.properties).sort(), ["add", "document_version_id", "remove", "replace"]);
  } finally {
    await a.close();
  }
});

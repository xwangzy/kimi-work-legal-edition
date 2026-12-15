/**
 * 第 76 批第四轮重跑 L-cr4：修改轮里主代理压缩上下文之后，连续 13 次修订调用都没写成——docx.amend_revision 只带 `"replace": []` 7 次
 * （每次退回都只说“三项至少写一项”），同一条 replace 5 次被判“与最新一版相同”（第 2 条已到改写上限、held），docx.revise 缺参数 1 次；
 * 思考里写着“This weird repetitive tool calls concerning perhaps context problem”，最后派子代理才补写成。
 * 修法：同一任务、同一份原件连续没有写入任何修改（空 patches、空补交、与最新一版相同）从第 2 次起，退回或返回的说明写明连续次数，
 * （参数一字不差的重复调用由幂等层回放上一次的结果、不进工具：那 7 次空补交是失败调用，每次都重新执行；5 次“相同”里参数不同的 2 次会计数）
 * 给出出路：要改的都已写入就停手写最终答复；确有没写入的先写成文字清单再补交（V55 A3 起没有子代理）；改不了的写进最终答复。写成一次即清零。
 * 模型一律用脚本应答（不是真实模型验收）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b76-noop-streak-secret-0123456789abcdef";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDocx, readZipEntries, writeZip } from "@zr-legal/docx-engine";
import { importBytes, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { mintTaskToken } from "../src/identity.ts";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

let tk: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_b76-noop-streak" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "off", ZR_REDLINE_LIMIT_MS: "600000" }, "b76-noop-streak");
});
after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

const wp = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
function contract(): Buffer {
  const body = [
    wp("第三条 价款与支付"),
    wp("3.1 甲方应于本合同签订之日起5个工作日内向乙方支付定金人民币960,000元。"),
    wp("3.2 乙方收到每期款项之日起30日内开具发票。"),
    wp("第四条 交付"),
    wp("4.1 乙方应于收到发货款之日起60日内交货。"),
    wp("第五条 违约责任"),
    wp("5.1 乙方逾期交货的，每日按合同总价的万分之一支付违约金。"),
  ].join("");
  const files = readZipEntries(createDocx("设备采购合同", [{ heading: "占位", paragraphs: ["占位"] }]));
  files.set("word/document.xml", Buffer.from(files.get("word/document.xml")!.toString("utf8").replace(/<w:body>[\s\S]*?(<w:sectPr)/, `<w:body>${body}$1`)));
  return writeZip([...files.entries()].map(([name, data]) => ({ name, data })));
}

const P1 = { anchor: "定金人民币960,000元", proposed_text: "定金人民币320,000元", comment: "意见1：定金降至10%" };
const P2 = { anchor: "收到发货款之日起60日内", proposed_text: "2027年1月25日前", comment: "意见2：交货期写死日期" };
const P3 = { anchor: "每日按合同总价的万分之一", proposed_text: "每日按合同总价的千分之一", comment: "意见3：违约金提高" };
const P3b = { anchor: "每日按合同总价的万分之一", proposed_text: "每日按合同总价的千分之五", comment: "意见3：违约金提高（复核后）" };

test("连续没有写入（空补交、与最新一版相同）从第 2 次起写明次数与出路；写成一次即清零", { timeout: 180_000 }, async () => {
  const { Agent, fetch } = await import("undici");
  const { matter } = await tk.inv("matters.create", { title: "连续未写入", stance: "买方", consent_status: "agreed", key_dates: { analysis_as_of: "2026-12-01" } });
  const doc = await importBytes(tk.inv, matter.matter_id, "设备采购合同（乙方稿）.docx", contract(), DOCX_MIME);
  const live = liveTaskIdentity(tk, matter.matter_id, "b76-noop");
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: tk.kernel.pipePath } });
  let seq = 0;
  const rpc = async (name: string, args: unknown): Promise<any> =>
    (await fetch("http://tools.kwl/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name, arguments: args } }), dispatcher: agent })).json();
  const ok = async (name: string, args: unknown) => {
    const r = await rpc(name, args);
    assert.equal(r.result?.isError, false, `${name}: ${JSON.stringify(r).slice(0, 800)}`);
    return r.result.structuredContent;
  };
  const fail = async (name: string, args: unknown) => {
    const r = await rpc(name, args);
    assert.ok(r.result?.isError === true || r.error, `${name} 应当被退回：${JSON.stringify(r).slice(0, 600)}`);
    return JSON.stringify(r.result ?? r.error);
  };
  try {
    const dv = doc.document_version_id;
    assert.equal((await ok("docx.revise", { document_version_id: dv, patches: [P1, P2, P3] })).status, "applied");
    // 空补交：第一次只给写法，第二次起写明连续次数与出路
    const e1 = await fail("docx.amend_revision", { document_version_id: dv, replace: [] });
    assert.match(e1, /replace、remove、add 都是空的/);
    assert.doesNotMatch(e1, /连续第/);
    const e2 = await fail("docx.amend_revision", { document_version_id: dv, replace: [] });
    assert.match(e2, /这已是连续第 2 次没有写入任何修改/);
    assert.match(e2, /不要再调用 docx\.revise 或 docx\.amend_revision，直接完成核对与最终答复/);
    assert.match(e2, /先在回复里把每一条写成“序号、原文、新文字”/);
    // 空 patches 与空补交合并计数
    assert.match(await fail("docx.revise", { document_version_id: dv, dry_run: false, patches: [] }), /这已是连续第 3 次没有写入任何修改/);
    // 写成一次即清零
    const v2 = await ok("docx.amend_revision", { document_version_id: dv, replace: [{ index: 3, patch: P3b }] });
    assert.equal(v2.status, "applied", JSON.stringify(v2).slice(0, 600));
    // 与最新一版相同：第一次照旧，第二次起写明次数与出路
    const u1 = await ok("docx.revise", { document_version_id: dv, patches: [P1, P2, P3b] });
    assert.equal(u1.status, "unchanged");
    assert.doesNotMatch(u1.note, /连续第/);
    // 参数一字不差的重复调用由幂等层直接回放上一次的结果（不进工具）；这里换一种写法交同样的内容：按序号把第 1 条换成它自己
    const u2 = await ok("docx.amend_revision", { document_version_id: dv, replace: [{ index: 1, patch: P1 }] });
    assert.equal(u2.status, "unchanged");
    assert.match(u2.note, /这已是连续第 2 次没有写入任何修改/);
    assert.match(u2.note, /不要再调用 docx\.revise 或 docx\.amend_revision/);
  } finally {
    await agent.close();
  }
});

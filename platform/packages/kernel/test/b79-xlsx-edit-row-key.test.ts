/**
 * 第 79 批（D-409）：xlsx.edit_cells 每格可带 row_key，行号与它对不上的这一格退回，并指出含它的是哪几行；改成的格子回显“第 N 行（第一列）·列名”。
 * T3 真实复测（0.18.2）：修改轮按复核“第 9、14 行”改两宗案件的状态，两段文字互相写进了对方的行（甲案本诉写成乙案维护的回款待核、
 * 乙案维护写成甲案的终审与保全），工具照写，复核回看才发现，任务记部分完成。
 * 经本机端点真实调用：row_key 对得上照写、对不上退回且不写入、其余照改；不带 row_key 仍照旧可用；锁文件一致；修改轮提示要求写 row_key。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readCreatedXlsx } from "@zr-legal/docx-engine";
import { liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { mintTaskToken } from "../src/identity.ts";
import { findTool, legalToolLockProblems } from "../src/tools/registry.ts";
import { readFileSync } from "node:fs";

let tk: TestKernel;
before(async () => {
  tk = await makeKernel({}, "xlsx-rowkey-firm");
});
after(async () => {
  await tk.kernel.close();
});

async function agentFor(matterId: string, label: string) {
  const { Agent, fetch } = await import("undici");
  const live = liveTaskIdentity(tk, matterId, label);
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: ["read", "write_draft"], scope: ["tool:legal"] }, 300);
  const agent = new Agent({ connect: { socketPath: tk.kernel.pipePath } });
  let seq = 0;
  const call = async (name: string, args: unknown) => {
    const r = (await fetch("http://tools.kwl/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name, arguments: args } }),
      dispatcher: agent,
    }).then((x) => x.json())) as any;
    assert.equal(r.result?.isError, false, `${name}: ${JSON.stringify(r).slice(0, 600)}`);
    return r.result.structuredContent;
  };
  return { call, close: () => agent.close() };
}

function sheetsOf(id: string) {
  const row = tk.kernel.db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE artifact_version_id = ?`, [id]);
  return readCreatedXlsx(tk.kernel.blobs.read(row!.storage_uri))!;
}

const TABLE = {
  title: "进展与风险附表",
  sheets: [
    {
      name: "逐案明细",
      columns: ["案件", "案号", "截至日结果或状态"],
      rows: [
        ["甲公司·实施（本诉）", "（2021）某01民初1号", "终审维持"],
        ["甲公司·实施（反诉）", "（2021）某01民初1号", "反诉驳回"],
        ["乙公司·开发", "（2018）某73民初2号", "一审判付"],
        ["乙公司·维护", "（2017）某0108民初3号", "一审已生效"],
      ],
    },
  ],
};

test("锁文件一致；schema 带 row_key；修改轮提示要求写 row_key", () => {
  assert.equal(legalToolLockProblems().has("xlsx.edit_cells"), false, String(legalToolLockProblems().get("xlsx.edit_cells")));
  const t = findTool("xlsx.edit_cells")!;
  assert.equal(t.version, "3");
  assert.ok((t.inputSchema as any).properties.edits.items.properties.row_key);
  assert.match(t.description, /row_key/);
  const src = readFileSync(new URL("../src/services/independent-review.ts", import.meta.url), "utf8");
  assert.match(src, /每格写 row_key/);
});

test("row_key 对不上的一格退回、不写入并指出正确行；对得上的照写并回显行名；不带 row_key 照旧", { timeout: 120_000 }, async () => {
  const { matter } = await tk.inv("matters.create", { title: "诉讼梳理（演示）", stance: "受让方", consent_status: "agreed" });
  const a = await agentFor(matter.matter_id, "rowkey");
  try {
    const t1 = await a.call("xlsx.render_table", TABLE);
    // 真实复测的情形：本想改“甲公司·实施（本诉）”（第 1 行）与“乙公司·维护”（第 4 行），行号写反了
    const r = await a.call("xlsx.edit_cells", {
      artifact_version_id: t1.artifact_version_id,
      edits: [
        { sheet: "逐案明细", row: 4, column: "截至日结果或状态", value: "程序已结；保全是否解除未显示", row_key: "甲公司·实施（本诉）" },
        { sheet: "逐案明细", row: 1, column: "截至日结果或状态", value: "已生效；回款待核", row_key: "乙公司·维护" },
        { sheet: "逐案明细", row: 3, column: "截至日结果或状态", value: "一审判付；是否上诉未显示", row_key: "乙公司·开发" },
        { sheet: "逐案明细", row: 2, column: "截至日结果或状态", value: "反诉驳回，终审维持" },
      ],
    });
    assert.equal(r.status, "partial");
    assert.equal(r.applied, 2);
    assert.equal(r.rejected.length, 2);
    assert.match(r.rejected[0].reason, /第 4 行是“乙公司·维护”.*没有 row_key“甲公司·实施（本诉）”.*含“甲公司·实施（本诉）”的是第 1 行/);
    assert.match(r.rejected[1].reason, /第 1 行是“甲公司·实施（本诉）”.*含“乙公司·维护”的是第 4 行/);
    assert.deepEqual(r.edited, ["“逐案明细”第 3 行（乙公司·开发）·截至日结果或状态", "“逐案明细”第 2 行（甲公司·实施（反诉））·截至日结果或状态"]);
    const s = sheetsOf(r.artifact_version_id)[0]!;
    assert.equal(s.rows[1]![2], "终审维持", "对不上的没写进去");
    assert.equal(s.rows[4]![2], "一审已生效", "对不上的没写进去");
    assert.equal(s.rows[3]![2], "一审判付；是否上诉未显示");
    assert.equal(s.rows[2]![2], "反诉驳回，终审维持");

    // 按退回的原因改正行号后重交：照写
    const r2 = await a.call("xlsx.edit_cells", {
      artifact_version_id: r.artifact_version_id,
      edits: [
        { sheet: "逐案明细", row: 1, column: "截至日结果或状态", value: "程序已结；保全是否解除未显示", row_key: "甲公司·实施（本诉）" },
        { sheet: "逐案明细", row: 4, column: "截至日结果或状态", value: "已生效；回款待核", row_key: "乙公司·维护" },
      ],
    });
    assert.equal(r2.status, "applied");
    const s2 = sheetsOf(r2.artifact_version_id)[0]!;
    assert.equal(s2.rows[1]![2], "程序已结；保全是否解除未显示");
    assert.equal(s2.rows[4]![2], "已生效；回款待核");

    // row_key 在整张表里都找不到
    const r3 = await a.call("xlsx.edit_cells", { artifact_version_id: r2.artifact_version_id, edits: [{ sheet: "逐案明细", row: 2, column: "案号", value: "x", row_key: "丙公司" }] });
    assert.equal(r3.status, "not_applied");
    assert.match(r3.rejected[0].reason, /没有含“丙公司”的行/);
  } finally {
    await a.close();
  }
});

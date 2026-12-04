/**
 * 第 76 批 L 回归（m25-L-2，评分人报“修改轮写错行后自称已改”）：机器核对（跨交付件、同一文书口径、金额、期限）给 Excel 报位置时
 * 用的是工作表行号（表头算第 1 行），而修改轮的提示、xlsx.edit_cells 的 row、交付前检查、复核时给模型看的表格都按数据行号（不含表头）。
 * 修改轮照“核对清单 第 11 行”“规章制度版本比对 第 4 行”交给 xlsx.edit_cells，写进了下一行（第 12 行与 2023 版那一行）。
 * 经本机端点真实调用：表格工具生成证据目录 → 内核同一文书口径核对报出重复编号的位置 → 照报出的行号用 xlsx.edit_cells 改 → 读回核对改的是报出的那一行。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readCreatedXlsx } from "@zr-legal/docx-engine";
import { liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { mintTaskToken } from "../src/identity.ts";
import { runSelfConsistencyIssues } from "../src/services/cross-deliverable-check.ts";
import { blocksOfSheets } from "../src/services/amount-check.ts";

let tk: TestKernel;
before(async () => {
  tk = await makeKernel({}, "row-numbers-firm");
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
  return { live, call, close: () => agent.close() };
}

function sheetsOf(artifactVersionId: string) {
  const row = tk.kernel.db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE artifact_version_id = ?`, [artifactVersionId]);
  assert.ok(row);
  const s = readCreatedXlsx(tk.kernel.blobs.read(row!.storage_uri));
  assert.ok(s);
  return s!;
}

test("Excel 行号：机器核对报的“第 N 行”就是 xlsx.edit_cells 的 row——照它改，改的是报出的那一行", { timeout: 120_000 }, async () => {
  const { matter } = await tk.inv("matters.create", { title: "劳动争议仲裁", stance: "被申请人", consent_status: "agreed" });
  const a = await agentFor(matter.matter_id, "rows");
  try {
    const t1 = await a.call("xlsx.render_table", {
      title: "证据目录-澜栖劳动争议",
      sheets: [
        {
          name: "证据目录",
          columns: ["证据编号", "证据名称", "证明目的"],
          rows: [
            ["证据1", "劳动合同（2024年续订）", "证明劳动关系、工资构成"],
            ["证据2", "《员工手册（2023版）》及2021版条款对比材料", "证明解除通知所引制度的文本"],
            ["证据3", "2024年9月至2026年9月考勤台账", "证明三日未到岗"],
            ["证据4", "《员工手册（2023版）》摘录及企业微信发布、已读记录", "证明2023版发布、告知情况"],
          ],
        },
      ],
    });
    const deps = { db: tk.kernel.db, blobs: tk.kernel.blobs };
    const dup = runSelfConsistencyIssues(deps, a.live.rid, matter.matter_id).find((i) => i.key.startsWith("evdup|"));
    assert.ok(dup, "证据2 与证据4 开头是同一份文件，报重复编号");
    const m = /^证据目录 第 (\d+) 行$/.exec(dup!.where);
    assert.ok(m, dup!.where);
    const row = Number(m![1]);
    assert.equal(row, 4, "证据4 是第 4 行数据（工作表第 5 行）");

    const r = await a.call("xlsx.edit_cells", { artifact_version_id: t1.artifact_version_id, edits: [{ sheet: "证据目录", row, column: "证据名称", value: "企业微信发布记录及已读记录（2023年5月25日）" }] });
    assert.equal(r.status, "applied", JSON.stringify(r));
    const rows = sheetsOf(r.artifact_version_id)[0]!.rows;
    assert.deepEqual(rows[4], ["证据4", "企业微信发布记录及已读记录（2023年5月25日）", "证明2023版发布、告知情况"], "改的是报出的证据4");
    assert.deepEqual(rows[3], ["证据3", "2024年9月至2026年9月考勤台账", "证明三日未到岗"], "上一行不动");
    assert.deepEqual(rows[2], ["证据2", "《员工手册（2023版）》及2021版条款对比材料", "证明解除通知所引制度的文本"]);
    assert.equal(runSelfConsistencyIssues(deps, a.live.rid, matter.matter_id).some((i) => i.key.startsWith("evdup|")), false, "改后同一 key 不再出现（回看据此判落实）");
  } finally {
    await a.close();
  }
});

test("blocksOfSheets：数据行号从 1 起、不含表头；日期格仍按工作表位置还原", () => {
  const rows = blocksOfSheets([{ name: "汇总", rows: [["项目", "日期"], ["本金", 46000], ["利息", 46010]], dates: ["B3"] }]).rows!;
  assert.deepEqual(rows.map((r) => r.where), ["汇总 第 1 行", "汇总 第 2 行"]);
  assert.equal(rows[0]!.cells[1], 46000, "B2 不是日期格");
  assert.equal(rows[1]!.cells[1], "2025-12-19", "B3 是日期格");
});

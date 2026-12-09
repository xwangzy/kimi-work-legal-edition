/**
 * 第 79 批 T1 真实运行：助手为出 Word / Excel 写的中间载荷（word_payload.json、excel_compact.json 等）登记成了工作区文件，
 * 任务页“本次交付的文件”里排了 4 个 .json。现在 .json 不登记为成果（时间线按格式跳过），律师可用的格式照常登记。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffWorkspace, snapshotWorkspace } from "../src/executor/workspace-artifacts.ts";

test("工作区里的 .json 中间文件不登记为成果；.md / .csv / .html 照常", () => {
  const root = mkdtempSync(join(tmpdir(), "b79-ws-"));
  const before = snapshotWorkspace(root);
  writeFileSync(join(root, "word_payload.json"), JSON.stringify({ blocks: [] }));
  writeFileSync(join(root, "excel_compact.json"), "{}");
  writeFileSync(join(root, "审查要点.md"), "# 要点");
  writeFileSync(join(root, "清单.csv"), "a,b\n1,2");
  writeFileSync(join(root, "诉讼全景.html"), "<h1>诉讼全景</h1>");
  const d = diffWorkspace(root, before);
  assert.deepEqual(d.artifacts.map((a) => a.path).sort(), ["审查要点.md", "清单.csv", "诉讼全景.html"].sort());
  assert.deepEqual(d.skipped.filter((s) => s.reason === "format").map((s) => s.path).sort(), ["excel_compact.json", "word_payload.json"]);
});

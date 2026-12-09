/**
 * 第 78 批（D-382）“接着做”的界面口径：续跑任务名用原任务名加“（接着做）”（原先是给 AI 的续跑指令“接着上一轮没做完的部分……”，
 * 界面评分 b78-07 被扣）；任务页的下一步推荐不再叫“接着做：”（与续跑按钮同名）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resumeTitle } from "../src/lib/labels.ts";

test("续跑任务名：原任务名加“（接着做）”；再接着做不叠加；空名退为“任务”；超长截断", () => {
  assert.equal(resumeTitle("起草起诉状"), "起草起诉状（接着做）");
  assert.equal(resumeTitle("起草起诉状（接着做）"), "起草起诉状（接着做）", "接着做的任务再接着做，名字不叠加");
  assert.equal(resumeTitle("  "), "任务（接着做）");
  assert.equal(resumeTitle("甲".repeat(60)), `${"甲".repeat(34)}（接着做）`);
});

test("任务页：续跑传任务名；下一步推荐叫“下一步可做：”", () => {
  const c = readFileSync(new URL("../src/pages/RunView.tsx", import.meta.url), "utf8");
  assert.match(c, /title: resumeTitle\(runTitle\(run\)\)/);
  assert.match(c, />下一步可做：</);
  assert.doesNotMatch(c, />接着做：</);
});

test("工具没做成的说明：被软件拦下的写明是拦下、原因看“数据去向”，不只写“没有打开”", () => {
  const c = readFileSync(new URL("../src/lib/timeline.ts", import.meta.url), "utf8");
  assert.match(c, /if \(s\.outcome === "blocked"\) return s\.kind === "search" \? "这次检索在发出前被软件拦下，原因见右侧“数据去向”" : "这个网址在打开前被软件拦下，原因见右侧“数据去向”";/);
});

/** V55 M：动手的时间怎么算、哪些页面计、界面上的说法。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { IDLE_MS, READ_IDLE_MS, timeTarget, WorkClock } from "../src/lib/work-timer.ts";
import { fmtMinutes, summaryLines } from "../src/lib/work-time-view.ts";
import { parseDocTarget } from "../src/lib/doc-page.ts";
import { pendingText } from "../src/lib/signoff-page.ts";

test("停手超过 2 分钟的那段不算；读稿时滚动放宽到 5 分钟；切走再回来重新起算", () => {
  const c = new WorkClock();
  c.touch(0);
  c.touch(60_000);
  c.touch(60_000 + IDLE_MS + 1);
  assert.equal(c.seconds, 60);
  c.touch(60_000 + IDLE_MS + 10_001);
  assert.equal(c.seconds, 70);
  c.leave();
  c.touch(60_000 + IDLE_MS + 40_000);
  assert.equal(c.seconds, 70);
  const r = new WorkClock(true);
  r.touch(0, "scroll");
  r.touch(READ_IDLE_MS, "input");
  r.touch(READ_IDLE_MS + IDLE_MS + 1, "input");
  assert.equal(r.seconds, READ_IDLE_MS / 1000, "读稿的宽限只给滚动");
  const b = new WorkClock();
  b.touch(100_000);
  b.touch(50_000);
  assert.equal(b.seconds, 0, "时钟往回拨不倒扣也不虚增");
});

test("只在写这份文书的页面计时；首页、设置不计", () => {
  assert.deepEqual(timeTarget({ page: "doc", target: parseDocTarget("av_1?block=b2") }), { page: "doc", artifact_version_id: "av_1" });
  assert.deepEqual(timeTarget({ page: "matter", matterId: "m1", tab: "issues", sub: "i1" }), { page: "issues", matter_id: "m1" });
  assert.equal(timeTarget({ page: "matter", matterId: "m1", tab: "materials" }), null);
  for (const p of ["home", "connections", "chat", "office"]) assert.equal(timeTarget({ page: p }), null);
});

test("做完不到 3 份不显示中位数；分钟数写成人话", () => {
  const s = { tasks: 5, litigation: 4, finished: 2, abandon_rate: 0, minutes_median: 30, issues_median: 8, signoff_median: 3, hits_median: 1 };
  assert.deepEqual(summaryLines(s), []);
  assert.deepEqual(summaryLines({ ...s, finished: 3 }).map((x) => x.value), ["3 份", "30 分钟", "8 分钟", "3 分钟"]);
  assert.deepEqual([0, 0.4, 59.6, 90, 120].map(fmtMinutes), ["—", "不到 1 分钟", "60 分钟", "1 小时 30 分", "2 小时"]);
});

test("导出页：只剩本人改的（含按审查卡片逐张决定过的）不再叫他逐处处理", () => {
  assert.equal(pendingText({ ai: 0, member: 0, external: 0, self: 4 }), "你自己改的 4 处还带着修订痕迹。送签发时会并入正文，不用逐处处理。");
  assert.match(pendingText({ ai: 2, member: 0, external: 1, self: 4 }), /其余 3 处先处理完/);
  assert.match(pendingText({ ai: 2, member: 0, external: 0, self: 0 }), /先处理完这 2 处/);
});

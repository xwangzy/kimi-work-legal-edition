/**
 * 第 79 批 D-402：诉讼时间线同一泳道挨得近的节点并成一个编号标注，标注框不再互相压住（T3 r10 盲评：15/17、34/35 重叠）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { clusterLabels, labelWidth } from "../src/tools/tools/case-board.ts";

test("相距不到 24 像素的节点并成一组；连续编号写区间、不连续用顿号；远的各自成组", () => {
  assert.deepEqual(clusterLabels([{ x: 100, no: 15 }, { x: 108, no: 16 }, { x: 115, no: 17 }, { x: 300, no: 20 }]), [
    { x: 323 / 3, text: "15–17" },
    { x: 300, text: "20" },
  ]);
  assert.deepEqual(clusterLabels([{ x: 50, no: 34 }, { x: 70, no: 35 }]).map((c) => c.text), ["34、35"]);
  assert.deepEqual(clusterLabels([{ x: 50, no: 31 }, { x: 52, no: 29 }]).map((c) => c.text), ["29、31"]);
  assert.deepEqual(clusterLabels([]), []);
});

test("并组后标注框仍相互压住的继续并；结果里相邻标注框不重叠", () => {
  const pts = [0, 20, 40, 60, 80, 100].map((x, i) => ({ x, no: i * 3 + 1 }));
  const cl = clusterLabels(pts);
  for (let i = 0; i + 1 < cl.length; i++) {
    assert.ok(cl[i]!.x + labelWidth(cl[i]!.text) / 2 + 3 <= cl[i + 1]!.x - labelWidth(cl[i + 1]!.text) / 2, JSON.stringify(cl));
  }
  assert.equal(cl.flatMap((c) => c.text.split("、")).length, 6);
});

/**
 * 第 74 批（V48，A6 U-4 / U-5 / U-6，D-316、D-317）客户端：离所交接清单如实、移出确认框的交接状态、离所者的去处。纯函数 + 关键接线。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { handedLine } from "../src/lib/offboarding.ts";
import { adminErrorText, handoverLines } from "../src/lib/team-admin.ts";
import { auditSentence } from "../src/lib/firm-usage.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("U-6：交接失败按真实原因说（不再一律“同步暂时有异常”）；交接完的事项留在清单下面写明交给了谁", () => {
  const ob = src("components/Offboarding.tsx");
  assert.match(ob, /setNotes\(\(n\) => \(\{ \.\.\.n, \[matterId\]: transferErrorText\(e\) \}\)\);/);
  assert.match(ob, /if \(r\.state === "done"\) setHanded/);
  assert.match(ob, /<li key=\{h\.matter_id\}>\{handedLine\(h\.title, h\.note\)\}<\/li>/);
  assert.equal(handedLine("某合同纠纷", "已把负责人交给乙律师：你现在是“一起办”。"), "✓「某合同纠纷」：已把负责人交给乙律师：你现在是“一起办”。");
  assert.equal(handedLine("某案", ""), "✓「某案」：已交给同事");
  assert.doesNotMatch(src("components/Offboarding.tsx"), /同步暂时有异常/);
});

test("D-316（U-4）：移出确认框写交接状态——旧云端不写；没上报过如实说不知道；计数 > 0 要勾选“放弃交接”；计数为 0 照常", () => {
  const now = Date.parse("2026-11-28T08:00:00Z");
  assert.deepEqual(handoverLines({ handover: null }, "乙律师", undefined, now), { lines: [], waive: false }, "旧云端（没有 handover_supported）与原来一样");
  assert.deepEqual(handoverLines({}, "乙律师", false, now), { lines: [], waive: false });
  const none = handoverLines({ handover: null }, "乙律师", true, now);
  assert.equal(none.waive, false);
  assert.equal(none.lines[0], "不知道乙律师还有没有没交接的事项（他的电脑没上报过）：移出前请先确认他已在自己电脑的“设置 → 团队 → 离所交接”里交接完。");
  const two = handoverLines({ handover: { sole_owner_matters: 2, controller_matters: 1, reported_at: "2026-11-28T02:30:00Z" } }, "乙律师", true, now);
  assert.equal(two.waive, true);
  assert.equal(two.lines[0], "乙律师还是 2 个还在办的团队共享事项的唯一负责人，还管着 1 个事项的同事之间同步（他的电脑 11 月 28 日 10:30 上报）。没交接就移出，这些事项以后加人、移人都会受影响：请先请他在自己电脑的“设置 → 团队 → 离所交接”里交给同事。");
  assert.equal(handoverLines({ handover: { sole_owner_matters: 0, controller_matters: 2, reported_at: "2026-11-28T02:30:00Z" } }, "乙律师", true, now).waive, true, "只管同步也要放弃交接");
  assert.deepEqual(handoverLines({ handover: { sole_owner_matters: 0, controller_matters: 0, reported_at: "2026-11-28T02:30:00Z" } }, "乙律师", true, now), { lines: ["乙律师的电脑上报：已没有要交接的团队共享事项（11 月 28 日 10:30）。"], waive: false });
  for (const l of two.lines.concat(none.lines)) assert.doesNotMatch(l, /中继|控制成员|纪元|标题|编号/);
  assert.match(adminErrorText({ code: "validation", detail: { reason: "handover_pending" }, message: "x" }), /勾选“放弃交接”再移出/);
  const ta = src("components/TeamAdmin.tsx");
  assert.match(ta, /const ho = handoverLines\(ask\.m, nameOf\(ask\.m\), data\?\.handover_supported\);/);
  assert.match(ta, /\{ho\.waive \? "放弃交接：不等他交接就移出（记入本所操作记录）" : `\$\{nameOf\(ask\.m\)\}已交接完，或团队决定不再等`\}/);
  assert.match(ta, /team\.remove\(ask\.m\.aid, ho\.waive\)/);
  assert.match(src("api.ts"), /remove: \(aid: string, waive = false\) => invoke<.*>\("team\.members\.remove", \{ aid, \.\.\.\(waive \? \{ waive_handover: true \} : \{\}\) \}\)/);
  // 操作记录：放弃交接一条只写计数
  const row = { at: "2026-11-28T02:30:00Z", action: "team.handover_waived", actor: { kind: "account", id: "acc_x" }, actor_name: "甲律师", target: "acc_y", target_name: "乙律师", detail: { sole_owner_matters: 2, controller_matters: 1 }, result: "ok" } as any;
  assert.match(auditSentence(row).what, /^移出.+时放弃了交接（他还是 2 个团队共享事项的唯一负责人、管着 1 个事项的同事之间同步）$/);
});

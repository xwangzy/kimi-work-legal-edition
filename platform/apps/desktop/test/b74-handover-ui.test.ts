/**
 * 第 74 批（V48，A6 U-4 / U-5 / U-6，D-316、D-317）客户端：离所交接清单如实、移出确认框的交接状态、离所者的去处。纯函数 + 关键接线。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { handedLine, leaveHow, offboardingSummary } from "../src/lib/offboarding.ts";
import { adminErrorText, handoverLines, removeDetails, removeLines } from "../src/lib/team-admin.ts";
import { leaveWhere, reloginView } from "../src/lib/account.ts";
import { leaveLines, teamErrorText } from "../src/lib/workspace.ts";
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
  assert.deepEqual(handoverLines({ handover: null }, "乙律师", undefined, now), { lines: [], waive: false, ack: "done" }, "旧云端（没有 handover_supported）与原来一样");
  assert.deepEqual(handoverLines({}, "乙律师", false, now), { lines: [], waive: false, ack: "done" });
  const none = handoverLines({ handover: null }, "乙律师", true, now);
  assert.equal(none.waive, false);
  assert.equal(none.lines[0], "不知道乙律师还有没有没交接的事项（他的电脑没上报过）：移出前请先确认他已在自己电脑的“设置 → 团队 → 离所交接”里交接完。");
  const two = handoverLines({ handover: { sole_owner_matters: 2, controller_matters: 1, reported_at: "2026-11-28T02:30:00Z" } }, "乙律师", true, now);
  assert.equal(two.waive, true);
  assert.equal(two.lines[0], "乙律师还是 2 个还在办的团队共享事项的唯一负责人，还管着 1 个事项的同事之间同步（他的电脑 11 月 28 日 10:30 上报）。没交接就移出，这些事项以后加人、移人都会受影响：请先请他在自己电脑的“设置 → 团队 → 离所交接”里交给同事。");
  assert.equal(handoverLines({ handover: { sole_owner_matters: 0, controller_matters: 2, reported_at: "2026-11-28T02:30:00Z" } }, "乙律师", true, now).waive, true, "只管同步也要放弃交接");
  // 第 74 批 FX9（M7）：计数为 0 且 24 小时内上报的不要求勾选（ack none）；超过一天的照旧勾“已交接完”
  assert.deepEqual(handoverLines({ handover: { sole_owner_matters: 0, controller_matters: 0, reported_at: "2026-11-28T02:30:00Z" } }, "乙律师", true, now), { lines: ["乙律师的电脑上报：已没有要交接的团队共享事项（11 月 28 日 10:30）。"], waive: false, ack: "none" });
  const stale = handoverLines({ handover: { sole_owner_matters: 0, controller_matters: 0, reported_at: "2026-11-26T02:30:00Z" } }, "乙律师", true, now);
  assert.deepEqual([stale.ack, stale.waive], ["done", false]);
  assert.match(stale.lines[0]!, /超过一天了，之后可能有变化/);
  assert.equal(two.ack, "waive");
  assert.equal(none.ack, "done", "没上报过：照旧勾选");
  for (const l of two.lines.concat(none.lines)) assert.doesNotMatch(l, /中继|控制成员|纪元|标题|编号/);
  assert.match(adminErrorText({ code: "validation", detail: { reason: "handover_pending" }, message: "x" }), /勾选“放弃交接”再移出/);
  const ta = src("components/TeamAdmin.tsx");
  assert.match(ta, /const ho = handoverLines\(ask\.m, nameOf\(ask\.m\), data\?\.handover_supported\);/);
  assert.match(ta, /const needAck = ho\.ack !== "none";/);
  assert.match(ta, /disabled=\{\(needAck && !ask\.ack\) \|\| busy !== null\}/);
  assert.match(ta, /\{ho\.waive \? "放弃交接：不等他交接就移出（记入本所操作记录）" : `\$\{nameOf\(ask\.m\)\}已交接完，或团队决定不再等`\}/);
  assert.match(ta, /team\.remove\(ask\.m\.aid, ho\.waive\)/);
  assert.match(src("api.ts"), /remove: \(aid: string, waive = false\) => invoke<.*>\("team\.members\.remove", \{ aid, \.\.\.\(waive \? \{ waive_handover: true \} : \{\}\) \}\)/);
  // 操作记录：放弃交接一条只写计数
  const row = { at: "2026-11-28T02:30:00Z", action: "team.handover_waived", actor: { kind: "account", id: "acc_x" }, actor_name: "甲律师", target: "acc_y", target_name: "乙律师", detail: { sole_owner_matters: 2, controller_matters: 1 }, result: "ok" } as any;
  assert.match(auditSentence(row).what, /^移出.+时放弃了交接（他还是 2 个团队共享事项的唯一负责人、管着 1 个事项的同事之间同步）$/);
});

test("D-317（U-5）：重新登录页按“有没有别的工作空间”如实写去处；团队空间的资料已锁定（第 74 批 D-325 改说法）", () => {
  const keep = "团队空间的资料已锁定；30 天内团队重新启用你可恢复，到期后这台电脑联网时自动清除";
  assert.equal(leaveWhere({ other: 1, studio: true }), `重新登录会进入你的其他工作空间；${keep}。`);
  assert.equal(leaveWhere({ other: 0, studio: true }), `已为你开好个人工作室，用原手机号登录即可；${keep}。`);
  assert.equal(leaveWhere({ other: 0, studio: false }), `这是你唯一的工作空间，重新登录也进不去：请联系团队管理员重新启用你；${keep}。`, "旧云端不开工作室：如实说进不去");
  assert.match(leaveWhere({ other: null, studio: true }), /原先只有这个团队的，已为你开好个人工作室/);
  assert.equal(leaveWhere({}), `重新登录会进入你还能用的工作空间；${keep}。`, "都不知道：不说“会进入你的其他工作空间”");
  const v = reloginView("session_team_removed", "陈氏律师事务所", { other: 0, studio: true });
  assert.deepEqual(v, {
    title: "你已不在「陈氏律师事务所」",
    lead: `团队管理员把你移出了这个团队。已为你开好个人工作室，用原手机号登录即可；${keep}。`,
    // 第 74 批 FX9（设计评分 P16）：页面上拆成两行（去处 / 团队资料），不带“这台电脑会为它重新登记”
    lines: ["你的去处：个人工作室，用原手机号登录", "团队资料：已锁定 · 30 天内团队重新启用可恢复 · 到期后这台电脑联网时清除"],
  });
  assert.match(reloginView("session_team_left", null, { other: 2 }).lead, /^你已退出这个团队。重新登录会进入你的其他工作空间/);
  const rl = src("pages/Relogin.tsx");
  assert.match(rl, /const v = reloginView\(p\.reason, teamGone \? p\.firm : null, leave\);/);
  // 第 74 批 FX2（D-329）另带工作室有没有试用额度（account.status.exit_studio_trial）；D-325 另带锁定（departed_lock）
  assert.match(rl, /setLeave\(\{ other: typeof x\.other_workspaces === "number" \? x\.other_workspaces : null, studio: typeof x\.exit_studio === "boolean" \? x\.exit_studio : null, trial: typeof x\.exit_studio_trial === "boolean" \? x\.exit_studio_trial : null, locked: !!x\.departed_lock \}\)/);
  assert.doesNotMatch(rl, /用验证码登录，进入你的其他工作空间/, "不再一律说“进入你的其他工作空间”");
});

test("D-317（U-4 / U-5）：移出确认框第 4 条、离所提示、退出团队的说明都按事实写", () => {
  // 第 74 批 FX9（P6）：第 3 条是去处；“个人空间与其他团队不受影响”收进折叠细节
  const three = (x?: boolean) => removeLines("乙律师", x)[2]!;
  assert.match(three(true), /^只在本团队的人，云端会为他开一个个人工作室（.+），他用原来的账号登录即可，与本团队完全隔离。$/);
  assert.match(three(false), /只在本团队的人移出后登录不了，要回来需重新启用/, "旧云端");
  assert.match(three(undefined), /只在本团队的人移出后登录不了/);
  assert.match(removeDetails()[1]!, /^他的个人空间和他加入的其他团队不受影响/);
  assert.match(src("components/TeamAdmin.tsx"), /removeLines\(nameOf\(ask\.m\), data\?\.exit_studio_supported, \{ trial: ask\.m\.exit_studio_trial \?\? null, handoverKnown: data\?\.handover_supported === true \}\)/);
  // 知道交接状态时不再写“移出前请先交接好”（与上面的状态卡重复或矛盾，P6-1）；不知道（旧云端）时照写
  assert.equal(removeLines("乙律师", true, { handoverKnown: true }).length, 3);
  assert.match(removeLines("乙律师", true).at(-1)!, /^移出前，请先请乙律师/);
  // 离所交接清单顶上的一句
  assert.equal(leaveHow({}), "可以直接退出团队，或请管理员在“设置 · 团队”里把你移出。", "不知道时照原来的说法");
  assert.match(leaveHow({ back: false, studio: true }), /^可以直接退出团队（退出后会为你开一个个人工作室，与团队完全隔离）/);
  assert.match(leaveHow({ back: false, studio: false }), /^这是你唯一的工作空间，不能自己退出：请管理员.*把你移出（移出后登录不了，要回来需管理员重新启用）/);
  assert.equal(offboardingSummary({ matters: [], pending: 0 }), "你没有负责的事项，不用交接。可以直接退出团队，或请管理员在“设置 · 团队”里把你移出。");
  // 第 74 批 FX9（设计评分 P21）：没导出过归档不提“归档”；导出过的交给“团队负责人”（不说“律所”）
  assert.equal(offboardingSummary({ matters: [{} as any], pending: 0 }), "都交接好了。可以退出团队，或请管理员在“设置 · 团队”里把你移出。");
  assert.equal(offboardingSummary({ matters: [{ archived_at: "2026-12-01T00:00:00Z" } as any], pending: 0 }), "都交接好了。请把导出的归档交给团队负责人，再退出团队，或请管理员在“设置 · 团队”里把你移出。");
  assert.match(offboardingSummary({ matters: [{} as any], pending: 0 }, { back: false, studio: true }), /^都交接好了。可以退出团队（退出后会为你开一个个人工作室/);
  assert.match(offboardingSummary({ matters: [{} as any], pending: 0 }, { back: false, studio: false }), /^都交接好了。请管理员.*把你移出（这是你唯一的工作空间，不能自己退出/);
  for (const m of [[{}], [{ archived_at: "x" }]] as any[]) assert.doesNotMatch(offboardingSummary({ matters: m, pending: 0 }), /律所/);
  assert.match(src("components/Offboarding.tsx"), /offboardingSummary\(data, how\)/);
  // 退出团队：没有别的工作空间、云端会开工作室的成员也能退出，第 3 条写去处
  // 第 74 批 FX2（D-329）：试用按人只给一次——不知道带不带试用时不再一律写“试用套餐”（带 / 不带的写法见 b74-sr-trial-copy）
  assert.match(leaveLines("某所", null, true, true)[2]!, /^退出后云端为你开一个个人工作室（与本团队完全隔离、看不到团队的任何事项），这台电脑切到那里并为它重新登记/);
  assert.equal(leaveLines("某所", "我的工作室", true, true)[2], "退出后这台电脑切到「我的工作室」，那里的事项不受影响。", "有别的工作空间时照旧");
  const ts = src("components/TeamSpace.tsx");
  assert.match(ts, /const studio = !back && ws\.list\.exit_studio === true && ws\.role !== "admin";/);
  assert.match(ts, /\{\(back \|\| studio\) && \(/);
  assert.match(teamErrorText({ detail: { reason: "no_other_workspace" } }), /唯一的工作空间/, "旧云端仍会回这个码：说法照旧");
});

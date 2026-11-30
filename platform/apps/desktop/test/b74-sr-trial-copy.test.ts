/**
 * 第 74 批（V48）安全修复 FX2（D-329，SR-P0-1）客户端：离开团队后的去处按“工作室有没有试用额度”如实写；没有 AI 额度时的用量提示。纯函数 + 关键接线。
 * 试用按人只给一次：这个人从没领过试用、且中软开放注册时，离所工作室带试用额度；否则没有 AI 额度（可登录、看本机内容，要用 AI 须购买套餐或联系中软）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { leaveHow, offboardingSummary } from "../src/lib/offboarding.ts";
import { removeLines } from "../src/lib/team-admin.ts";
import { leaveWhere, reloginView, STUDIO_NO_AI } from "../src/lib/account.ts";
import { leaveLines } from "../src/lib/workspace.ts";
import { quotaNotice } from "../src/lib/quota-notice.ts";
import { personalView, usageStatus } from "../src/lib/personal-usage.ts";
import { pausedText } from "../src/lib/firm-usage.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const keep = "团队空间的资料已锁定；30 天内团队重新启用你可恢复，到期后这台电脑联网时自动清除";

test("重新登录页：工作室带试用额度 / 没有 AI 额度 / 不知道（不提额度）", () => {
  assert.equal(STUDIO_NO_AI, "工作室没有 AI 额度：要用 AI 请购买套餐或联系中软");
  assert.equal(leaveWhere({ other: 0, studio: true, trial: true }), `已为你开好个人工作室（带试用额度），用原手机号登录即可（这台电脑会为它重新登记）；${keep}。`);
  assert.equal(leaveWhere({ other: 0, studio: true, trial: false }), `已为你开好个人工作室，用原手机号登录即可（这台电脑会为它重新登记）；工作室没有 AI 额度：要用 AI 请购买套餐或联系中软；${keep}。`);
  assert.equal(leaveWhere({ other: 0, studio: true, trial: null }), `已为你开好个人工作室，用原手机号登录即可（这台电脑会为它重新登记）；${keep}。`, "不知道时不提额度");
  assert.match(leaveWhere({ other: null, studio: true, trial: false }), /原先只有这个团队的，已为你开好个人工作室，用原手机号登录即可；工作室没有 AI 额度：要用 AI 请购买套餐或联系中软）/);
  assert.match(leaveWhere({ other: null, studio: true, trial: true }), /已为你开好个人工作室（带试用额度），用原手机号登录即可）/);
  assert.equal(leaveWhere({ other: 2, studio: true, trial: false }), `重新登录会进入你的其他工作空间；${keep}。`, "有别的工作空间：不讲工作室");
  assert.match(reloginView("session_team_left", "某所", { other: 0, studio: true, trial: false }).lead, /^你已退出这个团队。已为你开好个人工作室.*要用 AI 请购买套餐或联系中软/);
  // 接线：重新登录页取 account.status 的 exit_studio_trial
  assert.match(src("pages/Relogin.tsx"), /trial: typeof x\.exit_studio_trial === "boolean" \? x\.exit_studio_trial : null/);
});

test("退出团队与离所交接：按有没有试用额度写去处；管理员的移出确认框如实写规则（不知道这个人领没领过试用）", () => {
  assert.match(leaveLines("某所", null, true, true, true)[2]!, /^退出后云端为你开一个个人工作室（带试用额度，与本团队完全隔离、看不到团队的任何事项）/);
  assert.match(leaveLines("某所", null, true, true, false)[2]!, /^退出后云端为你开一个个人工作室（没有 AI 额度：要用 AI 请购买套餐或联系中软；与本团队完全隔离/);
  assert.doesNotMatch(leaveLines("某所", null, true, true, false).join(""), /试用/);
  assert.match(leaveHow({ back: false, studio: true, trial: true }), /^可以直接退出团队（退出后会为你开一个个人工作室，与团队完全隔离，带试用额度）/);
  assert.match(leaveHow({ back: false, studio: true, trial: false }), /与团队完全隔离；工作室没有 AI 额度，要用 AI 请购买套餐或联系中软）/);
  assert.match(offboardingSummary({ matters: [{} as any], pending: 0 }, { back: false, studio: true, trial: false }), /^都交接好了。.*没有 AI 额度，要用 AI 请购买套餐或联系中软/);
  // 第 74 批 FX9（验收 A·P3-4、设计评分 P6-2）：按这个人写——云端给了就写结论，没给如实说看他以前领没领过试用
  assert.match(removeLines("乙律师", true, { trial: true })[2]!, /个人工作室（带试用额度）/);
  assert.match(removeLines("乙律师", true, { trial: false })[2]!, /个人工作室（没有 AI 额度，要用 AI 须购买套餐或联系中软）/);
  assert.match(removeLines("乙律师", true)[2]!, /个人工作室（带不带试用额度看他以前领没领过试用）/);
  assert.doesNotMatch(removeLines("乙律师", true, { trial: true })[2]!, /否则/, "不再是给管理员读的条件句");
  // 接线：退出团队与离所交接取 workspaces.list 的 person.exit_studio_trial
  const ts = src("components/TeamSpace.tsx");
  assert.match(ts, /const trial = typeof ws\.list\.person\?\.exit_studio_trial === "boolean" \? ws\.list\.person\.exit_studio_trial : null;/);
  assert.match(ts, /leaveLines\(cur\.name, back\?\.name \?\? null, !summary\?\.none, studio, trial\)/);
  assert.match(src("components/Offboarding.tsx"), /trial: typeof ws\.list\?\.person\?\.exit_studio_trial === "boolean"/);
});

test("没有 AI 额度（no_allowance）：提示条、套餐与用量页、管理员横幅都写“没有 AI 额度”，不写“已用完 / 重置后恢复”", () => {
  const q: any = { mode: "control_plane", unit: "tokens", period: { kind: "month", key: "2026-11", start: "2026-11-01T00:00:00+08:00", resets_at: "2026-12-01T00:00:00+08:00" }, firm: { used_ratio: 0, remaining_ratio: 0, in_flight_ratio: 0, paused: "allowance", cap_pct: null, no_allowance: true, seats: 1, denominator: "plan_seat_quota", boost_pct: 0, legacy_used_ratio: null, used: null, total: null }, personal: { used_ratio: 0, remaining_ratio: 0, limited_by: "allowance", paused: "allowance" }, burst: null, own: null, history: [], models: [] };
  assert.deepEqual(quotaNotice(q), { tone: "stop", text: "这个工作空间没有 AI 额度：要用 AI 请购买套餐或联系中软", key: "2026-11:no-allowance" });
  const st = usageStatus(q, personalView(q), "12 月 1 日 00:00", "");
  assert.equal(st?.tone, "stop");
  assert.match(st!.text, /^这个工作空间没有 AI 额度，新任务暂不能发起：要用 AI 请购买套餐或联系中软/);
  assert.doesNotMatch(st!.text, /用完|重置后恢复/);
  assert.match(pausedText(q)!, /^这个工作空间没有 AI 额度：要用 AI 请购买套餐或联系中软/);
  // 有额度、用完了：照旧写“已用完”（不放宽、不改既有口径）
  const used = { ...q, firm: { ...q.firm, no_allowance: undefined, used_ratio: 1 } };
  assert.match(quotaNotice(used)!.text, /额度已用完/);
});

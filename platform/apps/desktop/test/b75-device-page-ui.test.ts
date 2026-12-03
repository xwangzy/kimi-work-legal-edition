/**
 * 第 75 批（V49）U-2：设备管理页（设置 → 账号 → 登录过的电脑）与团队策略卡——
 * 1. 小标签只两种：身份类（工作空间“个人 / 团队”、角色、这台电脑）同一个中性灰底描边，状态类“状态点 + 文字”；
 * 2. 下半部分：“仍有效的登录”不再把上面电脑列表里的电脑再列一遍（同一台电脑两个按钮做同一件事），只列网页等其余登录；旧云端照旧全列；
 *    账号卡不再重复工作空间名与角色（上面“工作空间”一节已写）；
 * 3. 团队页各卡标签列 / 取值列对齐（168px + --sp-5），取值首行与标签同一基线。
 * 真实界面的深浅色截图与逐行坐标见验收记录（~/kwl-b75-work/evidence/legacy/u2/）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { otherSessions, type AccountDevice, type AccountSession } from "../src/lib/account.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const dev = (o: Partial<AccountDevice>): AccountDevice => ({ device_id: "dev_a", registered_at: "2026-12-01T00:00:00Z", client_version: "0.13.1", last_seen_on: "2026-12-03", ...o }) as AccountDevice;
const ses = (o: Partial<AccountSession>): AccountSession => ({ sid: "ses_x", kind: "desktop", device_id: "dev_a", created_at: "2026-12-03T00:00:00Z", last_seen_at: null, idle_expires_at: "2027-01-02T00:00:00Z", ...o }) as AccountSession;

test("纯函数 otherSessions：新云端只留电脑列表里没有的登录（网页、没登记的电脑）；旧云端（电脑不带 state）照旧全列", () => {
  const devices = [dev({ device_id: "dev_a", current: true, state: "signed_in" }), dev({ device_id: "dev_a_D2", state: "signed_in" })];
  const sessions = [
    ses({ sid: "s1", device_id: "dev_a", current: true }),
    ses({ sid: "s2", device_id: "dev_a_D2" }),
    ses({ sid: "s3", kind: "web", device_id: null }),
    ses({ sid: "s4", device_id: "dev_other" }),
    ses({ sid: "s5", device_id: null }),
  ];
  assert.deepEqual(otherSessions(sessions, devices).map((s) => s.sid), ["s3", "s4", "s5"]);
  assert.deepEqual(otherSessions(sessions.slice(0, 2), devices), [], "只有电脑上的登录：这一节不出现");
  const legacy = devices.map(({ state: _s, ...d }) => d as AccountDevice);
  assert.deepEqual(otherSessions(sessions, legacy).map((s) => s.sid), ["s1", "s2", "s3", "s4", "s5"], "旧云端没有“让它退出登录”：照旧全列");
  // 网页登录即使带了设备编号也留着（网页不是电脑）
  assert.deepEqual(otherSessions([ses({ sid: "w", kind: "web", device_id: "dev_a" })], devices).map((s) => s.sid), ["w"]);
});

test("源码：“仍有效的登录”用 otherSessions、没有其余登录时整节不出现；说明随之改写；分区名不变", () => {
  const c = code("components/AccountPanel.tsx");
  assert.match(c, /const otherLogins = otherSessions\(sessions, devices\);/);
  assert.match(c, /\{me && otherLogins\.length > 0 && \(\s*<SettingRow label="仍有效的登录" hint=\{canSignout \? "网页等其他地方的登录（电脑的登录见上面“登录过的电脑”）。不认识的请马上下线，并修改密码。" :/);
  assert.match(c, /\{otherLogins\.map\(\(s\) => \{/);
  assert.doesNotMatch(c, /\{sessions\.map\(\(s\) => \{/, "不再整列 sessions");
});

test("源码：账号卡不重复工作空间名与角色（云端支持工作空间时上面一节已写）；旧云端照旧写", () => {
  const c = code("components/AccountPanel.tsx");
  assert.match(c, /const org = ws\.list\?\.supported \? null : \(a\?\.org\?\.name \?\? firm \?\? "本所"\);/);
  assert.match(c, /const line = \[org, login\]\.filter\(Boolean\)\.join\(" · "\);/);
  assert.match(c, /\{!ws\.list\?\.supported && \(ws\.kind === "team" \|\| \(ws\.kind === null && me\?\.personal === false\)\) && <span className="pill pill-gray">/);
  // 状态类仍是“状态点 + 文字”，身份类“这台电脑”仍是中性灰底
  assert.match(c, /\{d\.current && <span className="pill pill-gray">这台电脑<\/span>\}/);
  assert.match(c, /<span className="dev-state">\s*<span className=\{`sdot/);
});

test("样式：账号页身份类小标签与 .pill-gray 同一组令牌；不写死颜色；死掉的反白“这台电脑”规则已删", () => {
  const css = src("styles-settings.css");
  const rule = css.match(/\.ws-section \.ws-kind, \.ws-section \.ws-role \{[^}]*\}/)?.[0] ?? "";
  assert.ok(rule, "有统一规则");
  for (const t of ["--border-subtle", "--bg-surface", "--status-neutral-text", "--fs-xs", "--r-xs"]) assert.match(rule, new RegExp(`var\\(${t}\\)`));
  assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
  const pill = src("styles.css").match(/\.pill-gray \{[^}]*\}/)?.[0] ?? "";
  for (const t of ["--status-neutral-text", "--bg-surface", "--border-subtle"]) assert.match(pill, new RegExp(`var\\(${t}\\)`), `.pill-gray 也用 ${t}`);
  assert.doesNotMatch(css, /\.account-device-title \.tag-this/);
});

test("样式：团队页各卡同一套两列（168px + --sp-5）；取值首行补 5px 与标签同一基线（起草表单除外）", () => {
  const css = src("styles-team.css");
  assert.match(css, /\.set-page \.team-page \.device-row \{ grid-template-columns: 168px minmax\(0, 1fr\); gap: var\(--sp-5\); \}/);
  assert.match(css, /\.set-page \.team-page \.device-row:not\(\.setting-row\) > \.device-k \+ :not\(\.pd-form\) \{ padding-top: 5px; \}/);
  // 与设置页 SettingRow 的两列同一数值
  assert.match(src("styles-settings.css"), /\.set-page \.device-row\.setting-row \{ grid-template-columns: 168px minmax\(0, 1fr\); gap: var\(--sp-5\);/);
  // 团队页外层是 .device.team-page（规则命中的前提）
  assert.match(code("pages/Connections.tsx"), /<div className="device team-page">/);
});

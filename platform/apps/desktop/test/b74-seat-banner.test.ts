/**
 * 第 74 批客户端（V48，D-321，A7 U-5 方案 0）：团队成员表顶部“n 位成员没有名额，收不到团队共享事项、也用不了 AI [去分配]”。
 * 零新数据（成员表已带 seat，与行内“席位：无”同一判定）；不点名事项；只改顶部横幅区域（移出确认框另一位开发人在改）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { memberActions, noSeatBanner, type TeamMemberRow } from "../src/lib/team-admin.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const m = (aid: string, o: Partial<TeamMemberRow> = {}): TeamMemberRow => ({ aid, name: aid, role: "lawyer", status: "active", seat: null, ...o });
const seated = { sid: "s1", assigned_at: "2026-11-28T00:00:00Z" };

test("横幅：数没有名额的在用成员（与行内“席位：无”同一判定）；有空席位给“去分配”并指向第一位；席位已满写清怎么办；只读请管理员分配；都有名额不出现", () => {
  const list = [m("acc_a", { seat: seated }), m("acc_b"), m("acc_c", { seat_used: true }), m("acc_d")];
  for (const x of list) assert.equal(memberActions(x, null).seat === "assign", x.seat == null && x.seat_used !== true, "同一判定");
  assert.deepEqual(noSeatBanner(list, { total: 4, used: 2 }, true), { text: "2 位成员没有名额，收不到团队共享事项、也用不了 AI", assign: true, first: "acc_b" });
  assert.deepEqual(noSeatBanner(list, { total: 2, used: 2 }, true), { text: "2 位成员没有名额，收不到团队共享事项、也用不了 AI：席位已满，先释放不用的名额，或联系 Kimi Work 客服加席位", assign: false, first: null });
  assert.deepEqual(noSeatBanner(list, { total: 4, used: 2 }, false), { text: "2 位成员没有名额，收不到团队共享事项、也用不了 AI：请管理员分配", assign: false, first: null });
  assert.equal(noSeatBanner([m("acc_a", { seat: seated })], { total: 4, used: 1 }, true), null);
  assert.equal(noSeatBanner([], null, true), null);
  assert.equal(noSeatBanner([m("acc_x")], null, true)?.assign, true, "旧云端不给席位汇总：照常给“去分配”");
  // 不点名事项、不讲技术词
  for (const t of [noSeatBanner(list, { total: 4, used: 2 }, true)!.text, noSeatBanner(list, { total: 2, used: 2 }, true)!.text]) assert.doesNotMatch(t, /事项「|mat_|中继|凭据/);
});

test("接线：横幅在成员表上方（提示语之后、结果句之前）；只数在用成员；“去分配”定位到那一行（行带 data-aid），不直接分配", () => {
  const ta = code("components/TeamAdmin.tsx");
  assert.match(ta, /const noSeat = noSeatBanner\(active, data\?\.seats \?\? null, canEdit\);/);
  const i = ta.indexOf("{noSeat && (");
  assert.ok(i > ta.indexOf('className="team-privacy"') && i < ta.indexOf('className="tm-table-wrap"'), "在成员表上方");
  const banner = ta.slice(i, ta.indexOf("{msg && (", i));
  assert.match(banner, /<div className="banner banner-orange banner-inline tm-noseat" role="status">/);
  assert.match(banner, /tr\[data-aid="\$\{CSS\.escape\(noSeat\.first!\)\}"\]/);
  assert.doesNotMatch(banner, /team\.seat\(/, "点“去分配”只定位，不替管理员分配");
  assert.match(ta, /<tr key=\{m\.aid\} className=\{m\.status === "active" \? undefined : "is-off"\} data-aid=\{m\.aid\}>/);
  assert.match(src("styles-team.css"), /\.tm-table tr\.tm-flash > td \{/);
});

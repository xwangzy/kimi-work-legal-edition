/**
 * 第 76 批（V50 R3 §三 第 9 项 C-1；R48/12d §4、A9 L3）：控制台运营小修。
 * - 用户列表状态筛选 GET /v1/ops/people?state=active|locked|disabled|left：与列表“状态”列同一口径（看主账号），
 *   和搜索、“使用”筛选、分页组合；计数 state_counts 按搜索与使用筛选之后算；未知取值 400；人员行带 locked。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createControlPlane, devControlPlaneKeys, type ControlPlane } from "../src/index.ts";
import { devStaffOf, staffClient } from "./staff-fixture.ts";

let cp: ControlPlane;
let base = "";
const ops = staffClient(() => base);
before(async () => {
  cp = createControlPlane({ keys: devControlPlaneKeys(), serviceSecret: "b76-console-c1-secret-00000000000", devStaff: devStaffOf({ op_7601: ["operator"], op_7602: ["finance"], op_7603: ["support"], op_7604: ["viewer"], op_7605: ["sysadmin"] }), opsAccessLog: () => {} });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});
const ok = <T extends { status: number; text: string }>(r: T, what: string) => (assert.equal(r.status, 200, `${what}：${r.text}`), r);
const aids: Record<string, string> = {};
const emailOf = (k: string) => `${k}@b76c1.example`;

test("准备：六个人（各开一家团队、各是管理员）——正常两人、锁定一人、平台停用一人、本人退出一人、被移出一人", async () => {
  for (const [k, name] of [["a", "甲律师"], ["b", "乙律师"], ["c", "丙律师"], ["d", "丁律师"], ["e", "戊律师"], ["f", "己律师"]] as const) {
    ok(await ops("op_7601", "POST", "/v1/ops/tenants", { tid: `ten_b76c1${k}`, name: `七六${name}团队`, seats: 2, subscription_days: 365, edition: "team" }), `开通 ${name}团队`);
    aids[k] = ok(await ops("op_7601", "POST", "/v1/ops/accounts", { tid: `ten_b76c1${k}`, email: emailOf(k), name, role: "admin" }), `建 ${name}`).json.account.aid;
  }
  // 锁定：输错密码过多（直接写失败计数，免得依赖登录接口的节流）
  Object.assign(cp.ops.account(emailOf("c"))!.failed, { count: 10, locked_until: new Date(Date.now() + 15 * 60_000).toISOString() });
  ok(await ops("op_7601", "POST", `/v1/ops/accounts/${aids.d}/disable`, { reason: "用例：平台停用" }), "平台停用丁");
  Object.assign(cp.ops.account(emailOf("e"))!, { status: "disabled", disabled_by: "team", disabled_kind: "left" });
  Object.assign(cp.ops.account(emailOf("f"))!, { status: "disabled", disabled_by: "team", disabled_kind: "removed" });
});

test("?state= 四类互斥、合起来是全部；计数与筛出的行一致；人员行带 locked", async () => {
  const all = ok(await ops("op_7603", "GET", "/v1/ops/people?q=b76c1"), "客服看全部").json;
  assert.equal(all.total, 6);
  assert.deepEqual(all.state_counts, { all: 6, active: 2, locked: 1, disabled: 1, left: 2 });
  const row = (list: any, k: string) => list.people.find((p: { aid: string }) => p.aid === aids[k]);
  assert.equal(row(all, "c").locked, true, "丙被锁定");
  assert.equal(row(all, "a").locked, false);
  assert.equal(row(all, "d").locked, false, "停用的不另标锁定");
  const pick = async (s: string) => ok(await ops("op_7603", "GET", `/v1/ops/people?q=b76c1&state=${s}`), `state=${s}`).json;
  assert.deepEqual((await pick("active")).people.map((p: { aid: string }) => p.aid).sort(), [aids.a, aids.b].sort());
  assert.deepEqual((await pick("locked")).people.map((p: { aid: string }) => p.aid), [aids.c]);
  assert.deepEqual((await pick("disabled")).people.map((p: { aid: string }) => p.aid), [aids.d]);
  assert.deepEqual((await pick("left")).people.map((p: { aid: string }) => p.aid).sort(), [aids.e, aids.f].sort());
  const l = await pick("left");
  assert.equal(l.total, 2);
  assert.equal(l.state_counts.all, 6, "状态计数不受状态筛选本身影响");
  assert.equal(l.usage_counts.all, 2, "使用计数按状态筛选之后算");
  // 空串与 all 都是全部
  assert.equal((await pick("")).total, 6);
  assert.equal((await pick("all")).total, 6);
});

test("?state= 与搜索、“使用”筛选、分页组合", async () => {
  // 搜索后再筛：只搜到甲（正常）
  const a = ok(await ops("op_7603", "GET", `/v1/ops/people?q=${encodeURIComponent("甲律师")}&state=active`), "搜甲 + 正常").json;
  assert.deepEqual(a.people.map((p: { aid: string }) => p.aid), [aids.a]);
  assert.deepEqual(a.state_counts, { all: 1, active: 1, locked: 0, disabled: 0, left: 0 });
  assert.equal(ok(await ops("op_7603", "GET", `/v1/ops/people?q=${encodeURIComponent("甲律师")}&state=left`), "搜甲 + 已离开").json.total, 0);
  // 使用筛选：这几个人都没用过 AI → 未激活；与状态筛选取交集，状态计数按使用筛选之后算
  const na = ok(await ops("op_7603", "GET", "/v1/ops/people?q=b76c1&usage=not_activated&state=left"), "未激活 + 已离开").json;
  const naAll = ok(await ops("op_7603", "GET", "/v1/ops/people?q=b76c1&usage=not_activated"), "未激活").json;
  assert.equal(na.total, naAll.people.filter((p: { aid: string }) => p.aid === aids.e || p.aid === aids.f).length);
  assert.equal(na.state_counts.all, naAll.total);
  // 习惯形成：没有人 → 状态计数全 0
  const hb = ok(await ops("op_7603", "GET", "/v1/ops/people?q=b76c1&usage=habit&state=active"), "习惯形成 + 正常").json;
  assert.equal(hb.total, 0);
  assert.deepEqual(hb.state_counts, { all: 0, active: 0, locked: 0, disabled: 0, left: 0 });
  // 分页：page 越界照样回空页，total 与 pages 按筛选之后算
  const p2 = ok(await ops("op_7603", "GET", "/v1/ops/people?q=b76c1&state=active&page=2"), "第 2 页").json;
  assert.deepEqual([p2.people.length, p2.total, p2.pages, p2.page], [0, 2, 1, 2]);
});

test("未知取值回 400；权限口径不变（要 account.read）", async () => {
  for (const bad of ["locked2", "LOCKED", "正常", "unseated"]) {
    const r = await ops("op_7603", "GET", `/v1/ops/people?state=${encodeURIComponent(bad)}`);
    assert.equal(r.status, 400, bad);
    assert.equal(r.json.error.code, "state_filter_invalid");
  }
  assert.equal((await ops("op_7602", "GET", "/v1/ops/people?state=locked")).status, 403, "财务没有 account.read");
});

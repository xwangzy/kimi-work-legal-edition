/**
 * 第 75 批（V49，A3《客户活跃与留存指标设计》§5.5）：口径的纯函数与存储用例——夹具全部是构造的（固定“今天”），不当作真实数据。
 *
 *  C1 有效计量行真值表：ok + upstream 计；client_gone / blocked / timeout / upstream_error / estimated / drained / none / partial / 无成员 不计；
 *  C2 人 / 成员标签边界：新激活 13/14 天、沉睡 13/14 天、长期不活跃 29/30 天、下滑一半边界、习惯恰好 3 块、未激活注册 2/3 天的色调、只用问答；
 *  C3 客户标签：席位闲置 49%/50%、开通 29/30 天、团队下滑（前 28 天 2 人、近 14 天 0/1 人）、续费风险（到期窗口 + 已到期 15 天内）、内部；
 *  C4 留存分组：次日 / 7 日区间 / 30 日区间、未成熟为 null、注册早于账本启用日不进分组；激活率 7 日窗口与空号；首次任务完成率分母只含已上报的人；
 *  C5 请求体白名单：多一个键、自由文本、超范围、超 200 条、类型 / 枚举不对整批拒收；时钟校正（签名时刻偏差、未来时刻标 skew）；
 *  C6 存储：去重（同一请求编号 / 同一事件编号）、多设备同日只算 1 天、乱序与迟到按 day 落位、跨月、重启读回、索引丢失从账本重建、崩溃后补齐。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActivityBook, ActivityInvalid, activationCohorts, adjustAt, customerUsage, dauMau, dayNum, dayStr, effectiveRow, mergeDays, parseActivityBody, personUsage, registrationCohorts, weekStart, type ActivityEventRow, type CohortPerson, type DayMark } from "../src/activity.ts";
import { UsageBook, type UsageRow } from "../src/usage-ledger.ts";

const TODAY = "2026-12-03"; // 周四
const T = dayNum(TODAY);
const NOW = Date.parse("2026-12-03T04:00:00.000Z"); // 北京时间 12:00
const iso = (n: number, h = 2) => `${dayStr(n)}T${String(h).padStart(2, "0")}:00:00.000Z`;
const daysOf = (...ns: number[]): Map<number, DayMark> => new Map(ns.map((n) => [n, { qa: true, task: false, at: iso(n) }]));
const taskDays = (...ns: number[]): Map<number, DayMark> => new Map(ns.map((n) => [n, { qa: false, task: true, at: iso(n) }]));
const pu = (days: Map<number, DayMark>, o: { reg?: number; desktop?: boolean; since?: number | null } = {}) => personUsage({ days, lastAt: null, registeredAt: iso(o.reg ?? T - 100), desktopFirstAt: o.desktop === false ? null : iso(o.reg ?? T - 100), today: T, ledgerSince: o.since === undefined ? T - 400 : o.since, internal: false });

let seq = 0;
const row = (o: Partial<UsageRow> & { day: string }): UsageRow => ({
  v: 1,
  request_id: `r${++seq}`,
  client_request_id: null,
  upstream_request_id: null,
  at: `${o.day}T03:00:00.000Z`,
  started_at: null,
  tid: "ten_a",
  aid: "acc_a",
  uid: "usr_a_x",
  sid: null,
  dev: "D1",
  alias: "legal/k3",
  provider: "maas",
  upstream_model: "kimi-k3",
  stream: true,
  qa: true,
  status: 200,
  outcome: "ok",
  usage: { input: 10, cached: 0, output: 5, reasoning: 0 },
  usage_source: "upstream",
  unit: "cny",
  charge: 1,
  value_micro: 1,
  cost_micro: 1,
  price_version: 1,
  latency_ms: 1,
  attempts: [],
  finish_reason: "stop",
  lease_id: null,
  ...o,
});

test("C1 有效计量行真值表（A3 §2.3）", () => {
  const ok = row({ day: TODAY });
  assert.equal(effectiveRow(ok), true, "ok + upstream 真实用量 = 有效");
  assert.equal(effectiveRow({ ...ok, backfill: true } as UsageRow), true, "补录行是上游当时的真实值，计入");
  for (const outcome of ["client_gone", "blocked", "timeout", "upstream_error"] as const) assert.equal(effectiveRow({ ...ok, outcome }), false, outcome);
  for (const usage_source of ["estimated", "drained", "none"] as const) assert.equal(effectiveRow({ ...ok, usage_source }), false, usage_source);
  assert.equal(effectiveRow({ ...ok, usage: null }), false, "没有用量");
  assert.equal(effectiveRow({ ...ok, partial: true }), false, "中途中断");
  assert.equal(effectiveRow({ ...ok, aid: null, uid: null }), false, "归不到成员");
  assert.equal(effectiveRow({ ...ok, aid: null, uid: "usr_a_old" }), true, "没有账号的老成员按成员编号记（不进平台人数）");
});

test("C2 人 / 成员标签的边界（按优先级取第一个命中的）", () => {
  // 未激活：注册 2 天 neutral、3 天 warn；没在电脑上登录过 / 登录过没用
  assert.deepEqual([pu(new Map(), { reg: T - 2 }).label, pu(new Map(), { reg: T - 2 }).tone], ["not_activated", "neutral"]);
  assert.deepEqual([pu(new Map(), { reg: T - 3 }).tone, pu(new Map(), { reg: T - 3, desktop: false }).not_activated_kind, pu(new Map(), { reg: T - 3 }).not_activated_kind], ["warn", "no_desktop", "desktop_no_use"]);
  const never = pu(new Map());
  assert.deepEqual([never.days_idle, never.last_effective_at, never.first_effective_at], [null, null, null], "从未使用：null（界面写“从未使用”，不写 0）");
  // 新激活：首次 13 天前仍是新激活，14 天前不是
  assert.equal(pu(daysOf(T - 13)).label, "new");
  assert.equal(pu(daysOf(T - 14, T)).label, "occasional");
  // 沉睡：最近一次 13 天前不算，14 天前算；29 天 warn，30 天长期不活跃 danger
  assert.equal(pu(daysOf(T - 40, T - 13)).label, "occasional");
  const d14 = pu(daysOf(T - 40, T - 14));
  assert.deepEqual([d14.label, d14.tone, d14.long_inactive, d14.days_idle], ["dormant", "warn", false, 14]);
  assert.deepEqual([pu(daysOf(T - 40, T - 29)).long_inactive, pu(daysOf(T - 40, T - 30)).long_inactive, pu(daysOf(T - 40, T - 30)).tone], [false, true, "danger"]);
  // 下滑：前 4 周（W2～W5）周均 2 天，近 2 周（W0～W1）周均 < 1 → 下滑；= 1（恰好一半）不算
  const prior = [T - 35, T - 36, T - 28, T - 29, T - 21, T - 22, T - 14, T - 15]; // W5、W4、W3、W2 各 2 天
  const dec = pu(daysOf(...prior, T - 3));
  assert.deepEqual([dec.label, dec.tone], ["declining", "warn"], "近 2 周共 1 天（周均 0.5 < 1）");
  assert.equal(pu(daysOf(...prior, T - 3, T - 9)).label, "habit", "近 2 周周均恰好 1 = 前期一半：不算下滑（W0～W3 都有 → 习惯）");
  assert.equal(pu(daysOf(T - 35, T - 36, T - 28, T - 29, T - 3)).label, "occasional", "前 4 周共 4 天（周均 1 < 2）：不判下滑；W0～W3 只 W0 有 → 偶尔");
  // 习惯：W0～W3 恰好 3 块有使用
  assert.equal(pu(daysOf(T - 40, T, T - 7, T - 14)).label, "habit", "W0、W1、W2 有 → 3 块");
  assert.equal(pu(daysOf(T - 40, T, T - 7)).label, "occasional", "只有 2 块");
  // 近 30 日天数、近 7 日天数、4 周圆点（下标 0 = W3）
  const h = pu(daysOf(T - 40, T, T - 1, T - 7, T - 21));
  assert.deepEqual([h.days_7, h.days_30, h.weeks4], [2, 4, [true, false, true, true]]);
  // 只用问答：近 30 日 ≥ 3 天且没有任务的日子
  assert.equal(pu(daysOf(T - 40, T - 1, T - 2, T - 3)).qa_only, true);
  assert.equal(pu(mergeDays([daysOf(T - 40, T - 1, T - 2), taskDays(T - 3)])).qa_only, false);
  assert.equal(pu(daysOf(T - 40, T - 1, T - 2)).qa_only, false, "只 2 天不判");
  // 账本启用之前的 7 日块：weeks4 为 null（无数据），不是 false
  assert.deepEqual(pu(daysOf(T - 3), { reg: T - 30, since: T - 10 }).weeks4, [null, null, false, true], "W3（T−27～T−21）、W2（T−20～T−14）结束日早于 T−10");
  assert.deepEqual(pu(daysOf(T - 3), { reg: T - 30, since: T - 14 }).weeks4, [null, false, false, true], "W2 结束于 T−14 = 启用日：有数");
  // 注册早于账本启用日：首次有效使用为“约”
  assert.equal(pu(daysOf(T - 3), { reg: T - 10, since: T - 5 }).approx_first, true);
  assert.equal(pu(daysOf(T - 3), { reg: T - 10, since: T - 20 }).approx_first, false);
});

test("C2b DAU/MAU：近 30 日全部有数才出；不足 30 天（账本刚启用）为 null，不摊薄成假低值", () => {
  const ps = [daysOf(T, T - 1, T - 29), daysOf(T - 5), daysOf(T - 40)];
  // 30 日内：甲 3 天、乙 1 天、丙 0 → MAU 2；日均 4 / 30
  assert.equal(dauMau(ps, T, T - 29), Math.round((4 / 30 / 2) * 10_000) / 10_000, "启用日恰为 T−29：出数");
  assert.equal(dauMau(ps, T, T - 28), null, "启用日 T−28：近 30 日有 1 天无数据");
  assert.equal(dauMau(ps, T, null), null, "账本为空");
  assert.equal(dauMau([daysOf(T - 40)], T, T - 100), null, "MAU = 0");
});

test("C3 客户标签：席位闲置 49%/50%、开通 29/30 天、团队下滑、续费风险、内部", () => {
  const base = { kind: "team" as const, status: "active" as const, internal: false, personalLabel: null, openedAt: iso(T - 60), subscriptionUntil: new Date(NOW + 200 * 86_400_000).toISOString(), now: NOW, tasksDone30: null, deliveries30: null, eventsSince: null };
  const m = (days: Map<number, DayMark>, seated = true) => ({ days, seated, lastAt: null });
  const empty = () => m(new Map());
  // 100 席里 50 人在用 = 50%：不闲置；49 人 = 49%：闲置
  const fifty = Array.from({ length: 50 }, () => m(daysOf(T - 60, T - 1)));
  const u50 = customerUsage({ ...base, seats: 100, members: [...fifty, ...Array.from({ length: 50 }, empty)] });
  assert.deepEqual([u50.seat_use_ratio, u50.seats_idle], [0.5, false]);
  const u49 = customerUsage({ ...base, seats: 100, members: [...fifty.slice(1), ...Array.from({ length: 51 }, empty)] });
  assert.deepEqual([u49.seat_use_ratio, u49.seats_idle, u49.active_seated_30d], [0.49, true, 49]);
  // 不持席的在用成员不进席位使用率
  const unseated = customerUsage({ ...base, seats: 4, members: [m(daysOf(T - 60, T - 1), false), m(daysOf(T - 60, T - 1), false), m(daysOf(T - 60, T - 1))] });
  assert.deepEqual([unseated.active_members_30d, unseated.active_seated_30d, unseated.seat_use_ratio], [3, 1, 0.25]);
  // 开通 29 天不判席位闲置，30 天判
  assert.equal(customerUsage({ ...base, seats: 4, openedAt: iso(T - 29), members: [m(daysOf(T - 29, T - 1))] }).seats_idle, false);
  assert.equal(customerUsage({ ...base, seats: 4, openedAt: iso(T - 30), members: [m(daysOf(T - 29, T - 1))] }).seats_idle, true);
  // 团队下滑：前 28 天（T−41～T−14）2 人在用，近 14 天 0 人 → 沉睡（优先）；1 人（< 2 × 0.5 = 1？不：1 不小于 1）→ 稳定；4 人前期、1 人近期 → 下滑
  assert.equal(customerUsage({ ...base, seats: 4, members: [m(daysOf(T - 60, T - 20)), m(daysOf(T - 60, T - 30))] }).label, "dormant");
  assert.equal(customerUsage({ ...base, seats: 4, members: [m(daysOf(T - 60, T - 20, T - 1)), m(daysOf(T - 60, T - 30))] }).label, "stable", "1 人 = 前期一半：不算下滑");
  const dec = customerUsage({ ...base, seats: 4, members: [m(daysOf(T - 60, T - 20, T - 1)), m(daysOf(T - 60, T - 30)), m(daysOf(T - 60, T - 25)), m(daysOf(T - 60, T - 15))] });
  assert.equal(dec.label, "declining");
  // 新激活：首个有效使用 13 天前；未激活：从未用过（开通 3 天以上才进待办 → tone warn）
  assert.equal(customerUsage({ ...base, seats: 2, members: [m(daysOf(T - 13))] }).label, "new");
  const na = customerUsage({ ...base, seats: 2, openedAt: iso(T - 3), members: [empty()] });
  assert.deepEqual([na.label, na.tone, na.opened_days, na.days_idle, na.last_effective_at], ["not_activated", "warn", 3, null, null]);
  assert.equal(customerUsage({ ...base, seats: 2, openedAt: iso(T - 2), members: [empty()] }).tone, "neutral");
  // 续费风险：30 天内到期且沉睡；已到期 15 天内仍算、16 天不算；稳定使用不算
  const dormantM = [m(daysOf(T - 60, T - 20))];
  const until = (d: number) => new Date(NOW + d * 86_400_000).toISOString();
  assert.equal(customerUsage({ ...base, seats: 1, members: dormantM, subscriptionUntil: until(29) }).renewal_risk, true);
  assert.equal(customerUsage({ ...base, seats: 1, members: dormantM, subscriptionUntil: until(31) }).renewal_risk, false);
  assert.equal(customerUsage({ ...base, status: "expired", seats: 1, members: dormantM, subscriptionUntil: until(-14) }).renewal_risk, true);
  assert.equal(customerUsage({ ...base, status: "expired", seats: 1, members: dormantM, subscriptionUntil: until(-16) }).renewal_risk, false);
  assert.equal(customerUsage({ ...base, seats: 1, members: [m(daysOf(T - 60, T - 1))], subscriptionUntil: until(5) }).renewal_risk, false);
  // 个人版：下滑按本人；12 周趋势是每块的天数
  const p = customerUsage({ ...base, kind: "personal", seats: 1, personalLabel: "declining", members: [m(daysOf(T - 60, T - 1, T - 2))] });
  assert.deepEqual([p.label, p.seat_use_ratio, p.days_30, p.weekly_active[11]], ["declining", null, 2, 2]);
  // 内部：标签 internal，不判闲置与续费风险
  const inn = customerUsage({ ...base, internal: true, seats: 100, members: [empty()], subscriptionUntil: until(5) });
  assert.deepEqual([inn.label, inn.seats_idle, inn.renewal_risk, inn.internal], ["internal", false, false, true]);
});

test("C4 留存分组（区间口径、成熟才出数）与激活率", () => {
  const ws = weekStart(T);
  assert.equal(dayStr(ws), "2026-11-30", "2026-12-03 所在周的周一");
  const P = (first: number | null, days: number[], o: Partial<CohortPerson> = {}): CohortPerson => ({ first, reg: first ?? T - 50, approx: false, days: daysOf(...(first === null ? [] : [first]), ...days), taskDoneFirst: null, eventsSince: null, placeholder: false, ...o });
  // 2026-10-26（周一）那周激活的 4 人：甲 次日回访；乙 第 7 天回访；丙 第 24 天、第 30 天；丁 第 8 天、第 31 天（都不在窗口里）
  const w = dayNum("2026-10-26");
  const ps = [P(w, [w + 1]), P(w + 2, [w + 2 + 7]), P(w + 3, [w + 3 + 24]), P(w + 6, [w + 6 + 8, w + 6 + 31]), P(null, []), P(w + 1, [w + 2], { approx: true })];
  const g = activationCohorts(ps, T, 12).find((c) => c.week === "2026-10-26")!;
  assert.equal(g.size, 4, "从未用过的、注册早于账本启用日（约）的不进分组");
  assert.deepEqual(g.d1, { num: 1, den: 4 });
  assert.deepEqual(g.d7, { num: 2, den: 4 }, "7 日 = 第 1～7 天任一天：甲（第 1 天）、乙（第 7 天）；丁第 8 天不算");
  assert.deepEqual(g.d30, { num: 1, den: 4 }, "30 日 = 第 24～30 天任一天：丙；丁第 31 天不算");
  // 成熟：该周最后一天 + 30 ≤ 昨天才出 30 日；本周的组次日都未成熟
  const recent = activationCohorts([P(T - 2, [T - 1])], T, 12).find((c) => c.week === dayStr(ws))!;
  assert.deepEqual([recent.d1, recent.d7, recent.d30], [null, null, null], "未成熟 → null（统计中）");
  const w2 = dayNum("2026-11-02"); // 周日 11-08 + 30 = 12-08 > 昨天
  const g2 = activationCohorts([P(w2, [w2 + 1])], T, 12).find((c) => c.week === "2026-11-02")!;
  assert.deepEqual([g2.d1, g2.d7 !== null, g2.d30], [{ num: 1, den: 1 }, true, null]);
  // 首次有效任务完成率：分母只含激活后 14 日内电脑上报过事件的；迟到窗口 3 天
  const tw = dayNum("2026-10-19");
  const tps = [P(tw, [], { eventsSince: tw, taskDoneFirst: tw + 13 }), P(tw, [], { eventsSince: tw + 1, taskDoneFirst: tw + 14 }), P(tw, [], { eventsSince: null })];
  assert.deepEqual(activationCohorts(tps, T, 12).find((c) => c.week === "2026-10-19")!.task_done_14d, { num: 1, den: 2 }, "第 14 天（+14）不算；没上报的人不进分母");
  // 注册周激活率：第 0～6 天首次使用算；第 7 天不算；空号与约不进分母；未满 7 天的周不出
  const rw = dayNum("2026-11-09");
  const regPs = [P(rw + 6, [], { reg: rw }), P(rw + 7, [], { reg: rw }), P(null, [], { reg: rw + 1 }), P(null, [], { reg: rw + 2, placeholder: true }), P(rw + 1, [], { reg: rw + 1, approx: true })];
  const rc = registrationCohorts(regPs, T, 12);
  assert.deepEqual(rc.find((c) => c.week === "2026-11-09")!.activation_7d, { num: 1, den: 3 });
  assert.equal(rc.find((c) => c.week === "2026-11-30")!.activation_7d, null, "本周注册的还没满 7 天");
  // 控制台评审 P1-1：账本启用日（2026-12-03，周四）之前的整周不出（不是“0 人”）；跨启用日的那周（11-30 起）照出；还没有账本（null）一组都不出
  const since = dayNum("2026-12-03");
  assert.deepEqual(activationCohorts(ps, T, 12, since).map((c) => c.week), ["2026-11-30"]);
  assert.deepEqual(registrationCohorts(regPs, T, 12, since).map((c) => c.week), ["2026-11-30"]);
  assert.deepEqual(activationCohorts(ps, T, 12, null), []);
  assert.equal(activationCohorts(ps, T, 12, dayNum("2026-10-20")).length, 7, "10-19 那周跨启用日照出：10-19 … 11-30 共 7 周");
  // 14 日内完成任务：窗口已定稿、组里有人但没有一个人上报过 → { 0, 0, no_reports }；空组 → { 0, 0 }；没定稿 → null
  const nr = activationCohorts([P(tw, [], { eventsSince: null })], T, 12);
  assert.deepEqual(nr.find((c) => c.week === "2026-10-19")!.task_done_14d, { num: 0, den: 0, no_reports: true });
  assert.deepEqual(nr.find((c) => c.week === "2026-10-12")!.task_done_14d, { num: 0, den: 0 }, "空组：没有可算的人");
  assert.equal(nr.find((c) => c.week === "2026-11-23")!.task_done_14d, null, "窗口没定稿：统计中");
});

test("C5 请求体白名单（整批拒收）与时钟校正", () => {
  const ev = (o: Record<string, unknown> = {}) => ({ id: "AbCdEfGhIjKlMnOpQrStUv", type: "task.finished", at: "2026-12-03T02:11:00.000Z", result: "succeeded", deliverables: 2, attempt: 1, ...o });
  const ok = parseActivityBody({ tid: "ten_a", events: [ev(), { id: "AbCdEfGhIjKlMnOpQrStU2", type: "task.started", at: "2026-12-03T02:10:00Z", matter_first: true }, { id: "AbCdEfGhIjKlMnOpQrStU3", type: "deliverable.approved", at: "2026-12-03T02:30:00.000Z" }, { id: "AbCdEfGhIjKlMnOpQrStU4", type: "deliverable.exported", at: "2026-12-03T02:31:00.000Z", action: "download" }] }, "ten_a");
  assert.equal(ok.length, 4);
  assert.deepEqual(ok[0]!.a, { result: "succeeded", deliverables: 2, attempt: 1 });
  const bad: [string, unknown][] = [
    ["多一个键（标题）", { tid: "ten_a", events: [ev({ title: "某某公司股权转让纠纷" })] }],
    ["多一个键（事项编号）", { tid: "ten_a", events: [ev({ matter_id: "mat_x" })] }],
    ["顶层多键", { tid: "ten_a", events: [ev()], note: "x" }],
    ["少一个键", { tid: "ten_a", events: [{ id: "AbCdEfGhIjKlMnOpQrStUv", type: "task.finished", at: "2026-12-03T02:11:00Z", result: "succeeded", attempt: 1 }] }],
    ["超范围 deliverables 21", { tid: "ten_a", events: [ev({ deliverables: 21 })] }],
    ["超范围 attempt 0", { tid: "ten_a", events: [ev({ attempt: 0 })] }],
    ["小数", { tid: "ten_a", events: [ev({ deliverables: 1.5 })] }],
    ["枚举不对", { tid: "ten_a", events: [ev({ result: "done" })] }],
    ["自由文本放在枚举位", { tid: "ten_a", events: [ev({ result: "审完了张三的合同" })] }],
    ["类型不认识", { tid: "ten_a", events: [{ id: "AbCdEfGhIjKlMnOpQrStUv", type: "matter.opened", at: "2026-12-03T02:11:00Z" }] }],
    ["编号格式", { tid: "ten_a", events: [ev({ id: "short" })] }],
    ["时刻格式", { tid: "ten_a", events: [ev({ at: "昨天下午" })] }],
    ["别家租户", { tid: "ten_b", events: [ev()] }],
    ["超 200 条", { tid: "ten_a", events: Array.from({ length: 201 }, () => ev()) }],
    ["空批", { tid: "ten_a", events: [] }],
    ["matter_first 不是布尔", { tid: "ten_a", events: [{ id: "AbCdEfGhIjKlMnOpQrStUv", type: "task.started", at: "2026-12-03T02:11:00Z", matter_first: "是" }] }],
    ["导出动作 archive", { tid: "ten_a", events: [{ id: "AbCdEfGhIjKlMnOpQrStUv", type: "deliverable.exported", at: "2026-12-03T02:11:00Z", action: "archive" }] }],
  ];
  for (const [why, b] of bad) assert.throws(() => parseActivityBody(b, "ten_a"), ActivityInvalid, why);
  // 时钟：本机慢 3 分钟（签名时刻 = 云端 − 3 分钟）→ 事件时刻加 3 分钟；封顶到收到时刻；晚于签名时刻 → skew、按收到时刻
  const recv = Date.parse("2026-12-03T04:00:00Z");
  assert.deepEqual(adjustAt(Date.parse("2026-12-03T03:00:00Z"), recv - 180_000, recv), { at: Date.parse("2026-12-03T03:03:00Z"), skew: false });
  assert.deepEqual(adjustAt(recv - 60_000, recv - 30_000, recv), { at: recv - 30_000, skew: false });
  assert.deepEqual(adjustAt(recv + 3600_000, recv, recv), { at: recv, skew: true });
  assert.deepEqual(adjustAt(recv - 1000, Number.NaN, recv), { at: recv, skew: true });
});

test("C6 存储：去重、多设备、乱序迟到、跨月、重启读回、索引丢失重建、崩溃补齐", () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-b75calc-"));
  const ledger = new UsageBook({ dir: join(dir, "usage"), now: () => NOW });
  const book = new ActivityBook({ dir: join(dir, "activity"), now: () => NOW });
  book.ensureIndex(ledger);
  const feed = (rows: UsageRow[]) => book.noteLedger(ledger.append(rows));
  const r1 = row({ day: "2026-11-30", dev: "D1" });
  feed([r1, row({ day: "2026-11-30", dev: "D2", at: "2026-11-30T01:00:00.000Z" }), row({ day: "2026-11-30", qa: false, at: "2026-11-30T09:00:00.000Z" })]);
  feed([r1]); // 网关重发同一请求编号
  feed([row({ day: "2026-10-31" })]); // 迟到、跨月（10 月）
  feed([row({ day: "2026-12-01", outcome: "client_gone" }), row({ day: "2026-12-02", usage_source: "estimated", usage: null })]); // 无效
  const d = book.daysOf("ten_a", "acc_a")!;
  assert.deepEqual([...d.keys()].sort().map(dayStr), ["2026-10-31", "2026-11-30"], "两台电脑、问答 + 任务同一天只算 1 天；无效行不置位");
  assert.deepEqual(d.get(dayNum("2026-11-30")), { qa: true, task: true, at: "2026-11-30T01:00:00.000Z" }, "当天第一条（乱序到达也取最早）");
  assert.equal(book.lastOf("ten_a", "acc_a"), "2026-11-30T09:00:00.000Z");
  assert.equal(book.coverage().ledger_since, "2026-10-31", "账本最早一天（含无效行在内的最早日）");
  // 事件：同一编号去重
  const ev = (id: string, day: string, o: Partial<ActivityEventRow> = {}): ActivityEventRow => ({ v: 1, id, tid: "ten_a", dev: "D1", uid: "usr_a_x", aid: "acc_a", type: "task.finished", at_adj: `${day}T02:00:00.000Z`, at_client: `${day}T02:00:00.000Z`, recv_at: "2026-12-03T04:00:00.000Z", day, a: { result: "succeeded", deliverables: 1, attempt: 1 }, ...o });
  book.appendEvents([ev("e1aaaaaaaaaaaaaaaaaaaa", "2026-12-01"), ev("e2aaaaaaaaaaaaaaaaaaaa", "2026-11-20", { type: "deliverable.exported", a: { action: "download" } }), ev("e3aaaaaaaaaaaaaaaaaaaa", "2026-12-02", { a: { result: "succeeded", deliverables: 0, attempt: 1 } })]);
  assert.equal(book.has("ten_a", "D1", "e1aaaaaaaaaaaaaaaaaaaa"), true);
  assert.equal(book.has("ten_a", "D2", "e1aaaaaaaaaaaaaaaaaaaa"), false, "去重键含设备");
  const c = book.countsOf("ten_a", "acc_a", T - 29, T)!;
  assert.deepEqual([c.done_ok, c.done_other, c.exported], [1, 1, 1], "成功但 0 份成果不算有效任务完成");
  assert.equal(book.countsOf("ten_a", "acc_other", T - 29, T), null, "没上报过事件 → null，不是 0");
  assert.equal(book.firstTaskDoneOf("ten_a", "acc_a"), "2026-12-01T02:00:00.000Z");
  assert.equal(book.deviceDayCount("ten_a", "D1", "2026-12-03"), 3);
  // 重启读回
  const again = new ActivityBook({ dir: join(dir, "activity"), now: () => NOW });
  again.ensureIndex(new UsageBook({ dir: join(dir, "usage"), now: () => NOW }));
  assert.deepEqual([...again.daysOf("ten_a", "acc_a")!.keys()].sort(), [...d.keys()].sort());
  assert.deepEqual(again.countsOf("ten_a", "acc_a", T - 29, T), c);
  assert.equal(again.coverage().ledger_since, "2026-10-31");
  // 索引丢失（删掉 days 与 coverage）：从账本全量重建，数字不变；事件流水不受影响
  for (const f of readdirSync(join(dir, "activity"))) if (f.startsWith("days-") || f === "coverage.json") rmSync(join(dir, "activity", f));
  const rebuilt = new ActivityBook({ dir: join(dir, "activity"), now: () => NOW });
  rebuilt.ensureIndex(new UsageBook({ dir: join(dir, "usage"), now: () => NOW }));
  assert.deepEqual([...rebuilt.daysOf("ten_a", "acc_a")!.keys()].sort(), [...d.keys()].sort());
  assert.equal(rebuilt.countsOf("ten_a", "acc_a", T - 29, T)!.done_ok, 1);
  // 崩溃补齐：账本已 fsync、索引没写（直接往账本追加，不经钩子）→ 启动时用账本当月与上月的行补齐
  ledger.append([row({ day: "2026-12-02", aid: "acc_b", uid: "usr_a_y" })]);
  const after = new ActivityBook({ dir: join(dir, "activity"), now: () => NOW });
  assert.equal(after.daysOf("ten_a", "acc_b"), undefined);
  after.ensureIndex(new UsageBook({ dir: join(dir, "usage"), now: () => NOW }));
  assert.deepEqual([...after.daysOf("ten_a", "acc_b")!.keys()].map(dayStr), ["2026-12-02"]);
  rmSync(dir, { recursive: true, force: true });
});

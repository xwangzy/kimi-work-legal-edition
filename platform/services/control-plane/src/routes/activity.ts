/**
 * 客户活跃与留存的计算与视图：有效使用只认用量账本，价值交付只认律师端上报。
 */
import { ACTIVITY_DEFAULTS, type CohortPerson, type CustomerUsage, type DayMark, type PersonUsage, activationCohorts, blockDays, blockKnown, dauMau, dayNumOfIso, dayStr, daysIn, firstLast, mergeDays, personUsage, registrationCohorts, todayNum } from "../activity.ts";
import { type AccountRecord } from "../accounts.ts";
import { needsSummary, usageNeeds } from "../ops-customers.ts";
import { type TenantRecord } from "../model.ts";
import type { CpContext, CustomerAct, ActSnap } from "./context.ts";

export function createActivityViews(cp: CpContext) {
  const coverageOut = () => ({ ...cp.activity.coverage(), events_since: ((d) => (d === null ? null : dayStr(d)))(cp.activity.eventsSinceAll()) });
  /** 客户行的 usage（契约 §二：去掉内部用的 opened_days 与键） */
  const customerUsageOut = (c: CustomerAct): CustomerUsage => {
    const { keys: _k, no_account_keys: _n, opened_days: _o, ...u } = c;
    return u;
  };
  /** 分组用的人（不含内部租户的人）：激活日、注册日、事件覆盖 */
  const cohortPersons = (s: ActSnap): CohortPerson[] =>
    [...s.persons.values()]
      .filter((p) => !p.usage.internal)
      .map((p) => {
        const reg = dayNumOfIso(p.pr.created_at);
        const live = p.ws.filter((x) => !cp.isInternalTid(x.tid));
        const td = cp.minIso(live.map(cp.taskDoneFirstOfAccount));
        return { first: firstLast(p.days).first, reg, approx: s.ledgerSince !== null && reg < s.ledgerSince, days: p.days, taskDoneFirst: td ? dayNumOfIso(td) : null, eventsSince: cp.minNum(live.map(cp.eventsSinceOfAccount)), placeholder: p.pr.pw === null && !p.pr.last_login_at };
      });
  /** 运营首页“使用与留存”（A3 §4.2，契约 overview.activity） */
  const activityOverview = () => {
    const s = cp.actSnap();
    const T = s.today;
    const ps = [...s.persons.values()].filter((p) => !p.usage.internal);
    const act = (from: number, to: number) => ps.filter((p) => daysIn(p.days, from, to) > 0).length;
    // 账本启用之前的块是“无数据”（null），不是 0：上周没有账本时不出“较上周”（A3 §1.3，不显示假 0）
    const weekly = Array.from({ length: 12 }, (_, j) => (blockKnown(T, 11 - j, s.ledgerSince) ? act(T - 6 - 7 * (11 - j), T - 7 * (11 - j)) : null));
    const mau = act(T - 29, T);
    const cps = cohortPersons(s);
    const reg = registrationCohorts(cps, T, 12, s.ledgerSince).filter((c) => c.activation_7d && c.activation_7d.den > 0).slice(-4);
    const actC = activationCohorts(cps, T, 12, s.ledgerSince);
    const latest = (k: "d1" | "d7" | "d30") => ((c) => (c ? { week: c.week, num: c[k]!.num, den: c[k]!.den } : null))([...actC].reverse().find((c) => c[k] && c[k]!.den > 0));
    const cus = [...cp.tenants.values()].map((t) => ({ needs: usageNeeds({ usage: s.customers.get(t.tid)!, status: cp.tenantStatus(t), subscription_until: t.subscription_until }, s.t0) }));
    const n = needsSummary(cus);
    return {
      today: dayStr(T),
      as_of: cp.iso(s.t0),
      coverage: coverageOut(),
      wau: { value: act(T - 6, T), prev: weekly[10] ?? null, weekly },
      mau,
      dau_today: ps.filter((p) => p.days.has(T)).length,
      dau_mau: dauMau(ps.map((p) => p.days), T, s.ledgerSince),
      people: { total: ps.length, used_ever: ps.filter((p) => p.days.size > 0).length, never_used: ps.filter((p) => p.days.size === 0).length, not_activated: ps.filter((p) => p.usage.label === "not_activated").length, internal_excluded: s.persons.size - ps.length },
      activation_7d: reg.length ? { num: reg.reduce((x, c) => x + c.activation_7d!.num, 0), den: reg.reduce((x, c) => x + c.activation_7d!.den, 0), weeks: reg.length, from_week: reg[0]!.week } : null,
      retention: { d1: latest("d1"), d7: latest("d7"), d30: latest("d30") },
      needs: { not_activated: n.not_activated, dormant: n.dormant, declining: n.declining, seats_idle: n.seats_idle, renewal_risk: n.renewal_risk },
    };
  };
  /** 人的 usage（列表行）；多工作空间时附各工作空间近 30 日天数 */
  const personUsageRow = (s: ActSnap, pr: AccountRecord) => {
    const p = s.persons.get(cp.primaryOf(pr).aid);
    if (!p) return null;
    return { ...p.usage, by_workspace: p.ws.length > 1 ? p.ws.map((x) => ({ tid: x.tid, days_30: s.members.get(x.aid)?.usage.days_30 ?? 0, last_effective_at: s.members.get(x.aid)?.last ?? null })) : [] };
  };
  /** 人的 usage（详情）：12 周点阵、里程碑、近 30 日事件计数、各工作空间 */
  const personUsageDetail = (s: ActSnap, pr0: AccountRecord) => {
    const p = s.persons.get(cp.primaryOf(pr0).aid);
    if (!p) return null;
    const T = s.today;
    const live = p.ws.filter((x) => !cp.isInternalTid(x.tid) || p.usage.internal);
    const df = p.ws.map(cp.desktopFirstOf).filter((x) => x.at).sort((x, y) => x.at!.localeCompare(y.at!))[0] ?? { at: null, approx: false };
    const since = cp.minNum(live.map(cp.eventsSinceOfAccount));
    return {
      ...p.usage,
      weekly_days: Array.from({ length: 12 }, (_, j) => (blockKnown(T, 11 - j, s.ledgerSince) ? blockDays(p.days, T, 11 - j) : null)),
      milestones: { registered_at: p.pr.created_at, desktop_first_at: df.at, effective_first_at: p.usage.first_effective_at, task_done_first_at: cp.minIso(live.map(cp.taskDoneFirstOfAccount)), delivery_first_at: cp.minIso(live.map(cp.deliveryFirstOfAccount)), approx: [...(df.approx ? ["desktop_first_at"] : []), ...(p.usage.approx_first ? ["effective_first_at"] : [])] },
      counts_30d: cp.sumCounts(live.map((x) => cp.countsOfKeys(x.tid, cp.memberKeysOfAccount(x), T - 29, T))),
      events_since: since === null ? null : dayStr(since),
      by_workspace: p.ws.map((x) => ({ tid: x.tid, name: cp.tenants.get(x.tid)?.name ?? x.tid.replace(/^ten_/, ""), days_30: s.members.get(x.aid)?.usage.days_30 ?? 0, last_effective_at: s.members.get(x.aid)?.last ?? null, label: s.members.get(x.aid)?.usage.label ?? null, internal: cp.isInternalTid(x.tid) })),
    };
  };
  /** 客户详情“成员使用”与上手漏斗（契约 GET /v1/ops/tenants/:tid/activity） */
  const tenantActivity = (t: TenantRecord, canAcc: boolean) => {
    const s = cp.actSnap();
    const T = s.today;
    const c = s.customers.get(t.tid)!;
    const tAcc = [...cp.accounts.values()].filter((a) => a.tid === t.tid);
    const seatedUid = (uid: string) => ((s0) => !!s0 && !s0.revoked_at)(t.seatsByUser.get(uid));
    const memberOut = (o: { aid: string | null; name: string | null; role: string; status: string; seat: boolean; no_account: boolean; usage: PersonUsage; keys: string[] }) => {
      const c30 = cp.countsOfKeys(t.tid, o.keys, T - 29, T);
      const since = cp.minNum(o.keys.map((k) => cp.activity.eventsSinceOf(t.tid, k)));
      const u = o.usage;
      return { aid: canAcc ? o.aid : null, name: canAcc ? o.name : null, role: o.role, status: o.status, seat: o.seat, no_account: o.no_account, label: u.label, tone: u.tone, long_inactive: u.long_inactive, qa_only: u.qa_only, not_activated_kind: u.not_activated_kind, days_7: u.days_7, days_30: u.days_30, weeks4: u.weeks4, last_effective_at: u.last_effective_at, tasks_started_30d: c30 ? c30.started : null, tasks_done_30d: c30 ? c30.done_ok : null, deliveries_30d: c30 ? c30.approved + c30.exported : null, events_since: since === null ? null : dayStr(since) };
    };
    const members = [
      ...tAcc.map((a) => memberOut({ aid: a.aid, name: a.name, role: a.role, status: a.status, seat: seatedUid(cp.uidOfAccount(a)), no_account: false, usage: s.members.get(a.aid)!.usage, keys: cp.memberKeysOfAccount(a) })),
      ...c.no_account_keys.map((k) => {
        const days = cp.activity.daysOf(t.tid, k) ?? new Map<number, DayMark>();
        return memberOut({ aid: null, name: null, role: "lawyer", status: "active", seat: seatedUid(k.slice(2)), no_account: true, usage: personUsage({ days, lastAt: cp.activity.lastOf(t.tid, k), registeredAt: t.created_at, desktopFirstAt: null, today: T, ledgerSince: s.ledgerSince, internal: t.internal === true }), keys: [k] });
      }),
    ];
    const kind = cp.kindOf(t);
    const seatedActive = (from: number) => tAcc.filter((a) => seatedUid(cp.uidOfAccount(a)) && daysIn(s.members.get(a.aid)!.days, from, T) > 0).length + c.no_account_keys.filter((k) => seatedUid(k.slice(2)) && daysIn(cp.activity.daysOf(t.tid, k), from, T) > 0).length;
    const opened = c.opened_at;
    let funnel = null;
    if (opened && T - dayNumOfIso(opened) <= 30) {
      const admins = kind === "personal" ? tAcc : tAcc.filter((a) => a.role === "admin");
      const all = mergeDays(tAcc.map((a) => s.members.get(a.aid)!.days));
      const f0 = firstLast(all).first;
      const back = f0 === null ? null : [...all.keys()].filter((d) => d >= f0 + 7).sort((x, y) => x - y)[0];
      const step = { opened_at: opened, admin_desktop_first_at: cp.minIso(admins.map((a) => cp.desktopFirstOf(a).at)), effective_first_at: c.first_effective_at, task_done_first_at: cp.minIso(tAcc.map(cp.taskDoneFirstOfAccount)), second_week_return_at: back === undefined || back === null ? null : (all.get(back)?.at ?? null) };
      // “首次任务完成”只能靠客户端使用统计知道：本客户还没有电脑上报过（旧版客户端、上报被拦）就是“不知道”，不判“卡在这一步”（不出假信号）
      const taskKnown = c.events_since !== null;
      // 控制台评审 P1-6：前三步与“需要关注 · 开通 3 天未用”用同一个阈值（ACTIVITY_DEFAULTS.notActivatedWarnDays）——开通没满这几天不判卡住，
      // 免得开通当天就去催客户；第二周回访仍按“首次有效使用满 14 天还没回来”
      const openedDays = Math.max(0, T - dayNumOfIso(opened));
      const due = openedDays >= ACTIVITY_DEFAULTS.notActivatedWarnDays;
      const stuck = !step.admin_desktop_first_at ? (due ? "desktop" : null) : !step.effective_first_at ? (due ? "effective" : null) : !step.task_done_first_at && taskKnown ? (due ? "task" : null) : !step.second_week_return_at && f0 !== null && T - f0 >= 14 ? "second_week" : null;
      funnel = { ...step, task_known: taskKnown, stuck, opened_days: openedDays, stuck_after_days: ACTIVITY_DEFAULTS.notActivatedWarnDays };
    }
    return {
      today: dayStr(T),
      as_of: cp.iso(s.t0),
      coverage: { ledger_since: cp.activity.coverage().ledger_since, events_since: c.events_since },
      internal: t.internal === true,
      kind,
      usage: customerUsageOut(c),
      seat_use: kind === "team" ? { seats: t.seats, assigned: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length, active_7d: seatedActive(T - 6), active_30d: c.active_seated_30d, ratio: c.seat_use_ratio } : null,
      weekly_active: c.weekly_active,
      funnel,
      members,
      hidden: canAcc ? [] : ["accounts"],
    };
  };
  /** 团队管理员看到的成员使用（待拍板 3 的缺省：只看“近 30 日在用 / 最近使用日期（只到日）”，不看逐日与任务数） */
  const firmMemberUse = (x: AccountRecord) => {
    const days = cp.memberDaysOfAccount(x);
    const T = todayNum(cp.now());
    const last = firstLast(days).last;
    return { in_use_30d: daysIn(days, T - 29, T) > 0, last_used_on: last === null ? null : dayStr(last) };
  };
  return { coverageOut, customerUsageOut, cohortPersons, activityOverview, personUsageRow, personUsageDetail, tenantActivity, firmMemberUse };
}

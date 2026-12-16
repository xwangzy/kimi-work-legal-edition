/**
 * 运营接口 /v1/ops/*：客户、合同与结算、额度、路由、价目、人员、系统（谁能调、记什么审计在每一条里写明）。
 */
import { type AccountRecord, MAX_DEVICES_PER_ACCOUNT, formatOneTimeCode, locked, newId, normalizeEmail, sessionLive, sessionView, validName } from "../accounts.ts";
import { type Agg, type UsageRow, addAgg, dayOf, emptyAgg } from "../usage-ledger.ts";
import { type CpPermission } from "../rbac.ts";
import { EDITION_LABEL, editionOf as customerEdition, customerNeeds, unseatedOf as customerUnseated, needsSummary } from "../ops-customers.ts";
import { type PriceTable, RoutingError, type RoutingState, currentPrices, pricingView, requestProbe, routingView, setPrices, setPricing, unpricedAliasesIn, validatePrices } from "../routing.ts";
import { type ResearchSource } from "@zr-legal/research-contract";
import { SEMVER_RE, isStaffId } from "../staff.ts";
import { STATEMENT_STATUSES, payableOf, refundLeft } from "../contracts.ts";
import { activationCohorts, dayStr, registrationCohorts } from "../activity.ts";
import { isBuiltinPlan, periodBounds, validatePlan, validateSettings } from "../billing.ts";
import { normalizePhone } from "../sms.ts";
import { revokeLeases } from "../quota.ts";
import { CpError, type CpOpsAccessRecord, certFingerprint } from "../model.ts";
import type { CpContext, OpsSpec, StaffWho, CsvOut } from "./context.ts";

export function createOpsRoutes(cp: CpContext) {
  const opsSpecRest = (method: string, p: string, qs: URLSearchParams): OpsSpec | null => {
    const none = () => null;
    const read = (action: string, run: () => unknown, perm: CpPermission = "tenant.read"): OpsSpec => ({ perm, action, tid: none, target: none, run });
    if (p === "/v1/ops/registration" || p.startsWith("/v1/ops/registration/")) return cp.opsSpecRegistration(method, p, qs);
    // ─── 套餐与注册设置 ───
    // 第 74 批（D-329）：内置“无 AI 额度”套餐只读、不在套餐列表里（只用于离所工作室；客户行里照常显示套餐名）
    if (method === "GET" && p === "/v1/ops/plans") return read("plan.list", () => ({ plans: cp.catalog.plans.filter((x) => !isBuiltinPlan(x.id)).map(cp.planView), default_plan: cp.catalog.default_plan }));
    const pl = /^\/v1\/ops\/plans\/([a-z0-9][a-z0-9-]{0,23})$/.exec(p);
    if (method === "PUT" && pl)
      return {
        perm: "plan.manage",
        action: "plan.upsert",
        tid: none,
        target: () => pl[1]!,
        run: (b) => {
          if (isBuiltinPlan(pl[1])) throw new CpError(409, "plan_builtin", "“无 AI 额度”是内置套餐（离所工作室用），不能编辑");
          const prev = cp.catalog.plans.find((x) => x.id === pl[1]);
          const next = validatePlan(pl[1]!, b, "ops", prev);
          // 第 56 批（D-222）：按金额计费的套餐，可用模型必须先有售价——否则用这个套餐的律所每次调用都被网关以 price_unconfigured 拒绝
          if (next.quota_unit === "cny") {
            const miss = unpricedAliasesIn(cp.routing, currentPrices(cp.routing), next.models);
            if (miss.length) throw new CpError(409, "plan_models_unpriced", `按金额计费须先给这些模型定价（未缓存输入价与输出价）：${miss.join("、")}`, { aliases: miss });
          }
          if (prev) {
            // 改套餐规格前，先让用它的律所按旧规格跨期（历史行记的是旧规格）
            for (const t2 of cp.tenants.values()) if (t2.plan === prev.id) cp.qOf(t2);
            Object.assign(prev, next);
            for (const t2 of cp.tenants.values()) if (t2.plan === prev.id) revokeLeases(t2.quota, cp.now());
          } else {
            if (cp.catalog.plans.length >= 20) throw new CpError(409, "too_many_plans", "套餐过多（至多 20 个）");
            cp.catalog.plans.push(next);
          }
          if (b.make_default === true) cp.catalog.default_plan = next.id;
          return { ok: true, plan: cp.planView(next), default_plan: cp.catalog.default_plan };
        },
      };
    const settingsView = () => ({ ...cp.catalog.settings, mail: { configured: !!cp.o.mailer, from: cp.o.mailer?.from ?? null }, clients: { min_version: cp.clients.min_version } });
    if (method === "GET" && p === "/v1/ops/settings") return read("settings.read", settingsView);
    if (method === "PUT" && p === "/v1/ops/settings")
      return {
        perm: "settings.manage",
        action: "settings.update",
        tid: none,
        target: none,
        run: (b) => {
          // clients.min_version 可改（x.y.z 或 null）；第 53 批起没有两步验证策略，旧控制台带来的 staff_mfa 忽略
          let mv = cp.clients.min_version;
          if ("clients" in b) {
            const c = (b.clients && typeof b.clients === "object" ? b.clients : {}) as Record<string, unknown>;
            if ("min_version" in c) {
              if (c.min_version !== null && !(typeof c.min_version === "string" && SEMVER_RE.test(c.min_version))) throw new CpError(400, "min_version_invalid", "客户端最低版本须为 x.y.z（如 0.9.0），不设请留空");
              mv = c.min_version as string | null;
            }
          }
          const { staff_mfa: _m, clients: _c, mail: _ml, ...rest } = b;
          const nextSet = validateSettings(rest, cp.catalog.plans, cp.catalog.settings);
          cp.assertPhonePolicy(nextSet, cp.catalog.settings);
          cp.catalog.settings = nextSet;
          cp.clients = { min_version: mv };
          return { ok: true, ...settingsView() };
        },
      };
    // ─── 告警 ───
    if (method === "GET" && p === "/v1/ops/alerts") {
      const all = qs.get("status") === "all";
      const lim = Math.min(500, Math.max(1, Number(qs.get("limit") ?? "100") || 100));
      return read("alert.list", () => ({ alerts: cp.alerts.filter((x) => all || !x.acked_at).slice(0, lim).map(cp.alertView) }));
    }
    const ak = /^\/v1\/ops\/alerts\/(alr_[A-Za-z0-9_-]{16})\/ack$/.exec(p);
    if (method === "POST" && ak)
      return {
        perm: "tenant.read",
        action: "alert.ack",
        tid: none,
        target: () => ak[1]!,
        run: (_b, who) => {
          const x = cp.alerts.find((y) => y.id === ak[1]);
          if (!x) throw new CpError(404, "alert_unknown", "没有这条告警");
          if (!x.acked_at) Object.assign(x, { acked_at: cp.iso(), acked_by: who.operator });
          return { ok: true, alert: cp.alertView(x) };
        },
      };
    // ─── 第 72 批（契约 §8）：人员——一行 = 一个人（主账号），列出其各工作空间 ───
    if (method === "GET" && p === "/v1/ops/people")
      return read("people.list", () => {
        const q = (qs.get("q") ?? "").trim().toLowerCase();
        const page = Math.max(1, Math.floor(Number(qs.get("page") ?? "1")) || 1);
        const per = 50;
        const qPhone = normalizePhone(q);
        const qPhoneMac = qPhone ? cp.phoneMacOf(qPhone) : null;
        let list = [...cp.accounts.values()].filter((a) => !a.person).sort((x, y) => y.created_at.localeCompare(x.created_at) || x.aid.localeCompare(y.aid));
        if (q)
          list = list.filter((a) => a.name.toLowerCase().includes(q) || (a.email ?? "").includes(q) || (qPhoneMac !== null && a.phone?.mac === qPhoneMac) || (!!a.phone && a.phone.masked.startsWith(q)) || cp.workspacesOf(a).some((x) => (cp.tenants.get(x.tid)?.name ?? x.tid).toLowerCase().includes(q)));
        // 第 75 批（V49，A3 §4.4）：“最近使用”（有效使用）取代“最近登录”——缺省按最近使用倒序、从未使用的排最后（其间按注册新→旧）；
        // usage 筛选：未激活 / 新激活 / 习惯形成 / 偶尔使用 / 下滑 / 沉睡 / 只用问答；计数按搜索之后、使用筛选之前
        const snap = cp.actSnap();
        const pu = (a: AccountRecord) => snap.persons.get(a.aid)?.usage ?? null;
        const USAGE_FILTERS = ["not_activated", "new", "habit", "occasional", "declining", "dormant", "qa_only"] as const;
        const hit = (a: AccountRecord, k: string) => ((u) => !!u && (k === "qa_only" ? u.qa_only : u.label === k))(pu(a));
        // 第 76 批（C-1，A9 L3）：状态筛选 ?state=——与列表“状态”列同一口径，按人算（不只看主账号）。依次判：
        // 已停用 disabled（主账号被平台停用）→ 已锁定 locked（输错密码过多，暂时锁定）→ 已离开 left（任一团队身份是本人退出、被移出
        // 或团队停用；个人空间照常能用的也算，原来只看主账号，主账号在个人空间、被移出团队的人算成“正常”——控制台评分第一轮 P1-1）
        // → 正常 active（能登录、没被锁定、没离开过团队）→ 其余主账号停用的（如个人空间停用）算已停用。四类互斥、合起来是全部。
        // 两组筛选互为分面：使用计数按搜索与状态筛选之后算，状态计数按搜索与使用筛选之后算；未知取值回 400
        const STATE_FILTERS = ["active", "locked", "disabled", "left"] as const;
        const t0 = cp.now();
        // 与控制台 wsStatus 同一口径：停用原因是本人退出 / 被移出，或由团队停用（不含平台停用）
        const leftTeam = (x: AccountRecord) => x.status === "disabled" && (x.disabled_kind === "left" || x.disabled_kind === "removed" || x.disabled_by === "team");
        const leftPersons = new Set<string>();
        for (const x of cp.accounts.values()) if (leftTeam(x)) leftPersons.add(cp.primaryOf(x).aid);
        const stateOf = (a: AccountRecord): (typeof STATE_FILTERS)[number] =>
          a.status === "disabled" && !leftTeam(a) && a.disabled_by === "platform" ? "disabled" : a.status !== "disabled" && locked(a, t0) > 0 ? "locked" : leftPersons.has(a.aid) ? "left" : a.status !== "disabled" ? "active" : "disabled";
        const uf = qs.get("usage");
        const usageOn = uf !== null && uf !== "" && uf !== "all";
        if (usageOn && !(USAGE_FILTERS as readonly string[]).includes(uf)) throw new CpError(400, "usage_filter_invalid", "usage 须为 not_activated / new / habit / occasional / declining / dormant / qa_only");
        const sf = qs.get("state");
        const stateOn = sf !== null && sf !== "" && sf !== "all";
        if (stateOn && !(STATE_FILTERS as readonly string[]).includes(sf)) throw new CpError(400, "state_filter_invalid", "state 须为 active / locked / disabled / left");
        const byState = stateOn ? list.filter((a) => stateOf(a) === sf) : list;
        const byUsage = usageOn ? list.filter((a) => hit(a, uf)) : list;
        const usageCounts: Record<string, number> = { all: byState.length };
        for (const k of USAGE_FILTERS) usageCounts[k] = byState.filter((a) => hit(a, k)).length;
        const stateCounts: Record<string, number> = { all: byUsage.length };
        for (const k of STATE_FILTERS) stateCounts[k] = byUsage.filter((a) => stateOf(a) === k).length;
        if (stateOn) list = byState;
        if (usageOn) list = list.filter((a) => hit(a, uf));
        const sort = qs.get("sort") ?? "last_effective_at";
        if (sort !== "last_effective_at" && sort !== "created_at") throw new CpError(400, "sort_invalid", "sort 须为 last_effective_at 或 created_at");
        if (sort === "last_effective_at") list = [...list].sort((x, y) => ((lx, ly) => (lx && ly ? ly.localeCompare(lx) : lx ? -1 : ly ? 1 : 0))(pu(x)?.last_effective_at ?? null, pu(y)?.last_effective_at ?? null) || y.created_at.localeCompare(x.created_at) || x.aid.localeCompare(y.aid));
        const rows = list.slice((page - 1) * per, page * per).map((a) => ({ ...cp.personRow(a), usage: cp.personUsageRow(snap, a) }));
        return { people: rows, total: list.length, page, pages: Math.max(1, Math.ceil(list.length / per)), usage_counts: usageCounts, state_counts: stateCounts, coverage: cp.coverageOut(), sort };
      }, "account.read");
    const pm2 = /^\/v1\/ops\/people\/(acc_[A-Za-z0-9_-]{16})$/.exec(p);
    if (method === "GET" && pm2)
      return {
        perm: "account.read",
        action: "people.read",
        tid: () => cp.accounts.get(pm2[1]!)?.tid ?? null,
        target: () => pm2[1]!,
        run: () => {
          const pr = cp.primaryOf(cp.accountOf(pm2[1]!));
          return {
            primary_aid: pr.aid,
            person: cp.personRow(pr),
            // 第 75 批（V49，A3 §4.6）：使用——标签、12 周点阵、里程碑（“约”）、近 30 日任务发起 / 完成 / 交付、各工作空间
            usage: cp.personUsageDetail(cp.actSnap(), pr),
            coverage: cp.coverageOut(),
            // 主账号身份与登录诊断（与账号详情同一行口径）
            account: cp.accountRow(pr),
            recent_logins: (pr.logins ?? []).slice(0, 10),
            workspaces: cp.workspacesOf(pr).map((x) => {
              const t = cp.tenants.get(x.tid);
              const seat = t?.seatsByUser.get(cp.uidOfAccount(x));
              return { ...cp.workspaceItem(x, pr), current: undefined, seat: !!seat && !seat.revoked_at, account: cp.accountRow(x), devices: t ? cp.accountDevices(x).map((d) => cp.deviceRow(t, d)) : [], sessions: cp.liveSessionsOf(x.aid).map((y) => sessionView(y, null)) };
            }),
            alerts: cp.alerts.filter((x) => cp.workspacesOf(pr).some((y) => y.aid === x.aid)).slice(0, 50).map(cp.alertView),
          };
        },
      };
    // ─── 账号 ───
    if (method === "GET" && p === "/v1/ops/accounts")
      return read("account.list", () => {
        const q = (qs.get("q") ?? "").trim().toLowerCase();
        const tid = qs.get("tid");
        const status = qs.get("status");
        const lim = Math.min(200, Math.max(1, Number(qs.get("limit") ?? "50") || 50));
        const cursor = qs.get("cursor");
        let list = [...cp.accounts.values()].sort((x, y) => y.created_at.localeCompare(x.created_at) || x.aid.localeCompare(y.aid));
        // 第 62 批：q 是手机号时按手机号摘要精确查（账号里只有打码与摘要）
        const qPhone = normalizePhone(q);
        const qPhoneMac = qPhone ? cp.phoneMacOf(qPhone) : null;
        if (q) list = list.filter((a) => (cp.emailOf(a) ?? "").includes(q) || a.name.toLowerCase().includes(q) || (cp.tenants.get(a.tid)?.name ?? a.tid).toLowerCase().includes(q) || (qPhoneMac !== null && cp.phoneOfPerson(a)?.mac === qPhoneMac));
        if (tid) list = list.filter((a) => a.tid === tid);
        // 第 71 批（第二轮，05）：状态筛选补“已锁定”，并给各状态的计数（按搜索与客户筛选之后、状态筛选之前）
        const t0 = cp.now();
        // 第四轮（05）：“未占席”——律所客户里没占席位的账号（能登录，但用不了 AI）；个人客户不算
        const unseatedAcc = (a: AccountRecord): boolean => {
          const t = cp.tenants.get(a.tid);
          // 验收 Q-5：停用 / 已移出的成员不算“未占席”
          if (!t || cp.personalOf(t) || a.status !== "active") return false;
          const s = t.seatsByUser.get(cp.uidOfAccount(a));
          return !(s && !s.revoked_at);
        };
        const counts = { all: list.length, active: list.filter((a) => a.status === "active" && !(locked(a, t0) > 0)).length, locked: list.filter((a) => a.status !== "disabled" && locked(a, t0) > 0).length, disabled: list.filter((a) => a.status === "disabled").length, unseated: list.filter(unseatedAcc).length };
        if (status === "active" || status === "disabled") list = list.filter((a) => a.status === status);
        if (status === "locked") list = list.filter((a) => a.status !== "disabled" && locked(a, t0) > 0);
        if (status === "unseated") list = list.filter(unseatedAcc);
        const start = cursor ? Math.max(0, list.findIndex((a) => a.aid === cursor) + 1) : 0;
        const page = list.slice(start, start + lim);
        return { accounts: page.map(cp.accountRow), next: start + lim < list.length ? page[page.length - 1]!.aid : null, total: list.length, counts };
      }, "account.read");
    if (method === "POST" && p === "/v1/ops/accounts")
      return {
        perm: "account.manage",
        action: "account.create",
        tid: (b) => (typeof b.tid === "string" ? b.tid : null),
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(String(b.tid ?? ""));
          if (!cp.firmSlugOf(t.tid)) throw new CpError(400, "tid_not_activatable", "租户编号须为 ten_<律所标识>");
          // 第 72 批：个人工作室只有本人一名成员（不变式）；加人要先升级为团队
          if (cp.kindOf(t) === "personal") throw new CpError(409, "upgrade_required", "这是个人工作室：要先升级为团队才能加成员");
          const email = normalizeEmail(b.email);
          if (!email) throw new CpError(400, "email_invalid", "邮箱格式不对");
          if (cp.emailTaken(email)) throw new CpError(409, "email_taken", "这个邮箱已有账号");
          if (!validName(b.name)) throw new CpError(400, "name_invalid", "姓名须为 1–40 个字符");
          const role = b.role === undefined ? "lawyer" : b.role;
          if (role !== "admin" && role !== "partner" && role !== "lawyer" && role !== "assistant") throw new CpError(400, "role_invalid", "角色须为 admin / partner / lawyer / assistant");
          if (role !== "admin" && !t.root_public_key_pem) throw new CpError(409, "founder_first", "这家律所还没有完成开通：先为负责人建管理员账号");
          if (role === "admin" && !t.root_public_key_pem && [...cp.accounts.values()].some((a) => a.tid === t.tid && a.role === "admin")) throw new CpError(409, "founder_exists", "这家律所已有创始管理员账号");
          const a: AccountRecord = { aid: newId("acc"), email, name: String(b.name).trim(), status: "active", disabled_reason: null, tid: t.tid, member_slug: cp.newMemberSlug(t, email), role, pw: null, pw_changed_at: null, created_at: cp.iso(), created_via: "ops", last_login_at: null, failed: { count: 0, first_at: null, locked_until: null }, device_limit: null, quota_limit: null, trial_granted_at: null };
          cp.accounts.set(a.aid, a);
          cp.indexAccount(a);
          const c = cp.issueAccountCode(a, "setup", 24 * 3600_000, who.operator);
          cp.accountAudit(a, "account.create", who);
          return { ok: true, account: cp.accountRow(a), setup_code: formatOneTimeCode(c.code), expires_at: c.expires_at };
        },
      };
    // 第 71 批（V45，D-298）：客服替律师让一台电脑退出登录（可逆，资料留在那台电脑上；与“移除”分开，移除仍走设备吊销）
    const aso = /^\/v1\/ops\/accounts\/(acc_[A-Za-z0-9_-]{16})\/devices\/([A-Za-z0-9_-]{1,128})\/signout$/.exec(p);
    if (aso && method === "POST")
      return {
        perm: "account.support",
        action: "account.device_signout",
        tid: () => cp.accounts.get(aso[1]!)?.tid ?? null,
        target: () => aso[2]!,
        run: (_b, who) => {
          const a = cp.accountOf(aso[1]!);
          const d = cp.accountDevices(a).find((x) => x.cert.deviceId === aso[2]);
          if (!d) throw new CpError(404, "device_unknown", "这台电脑不属于这个账号");
          if (d.revoked_at) throw new CpError(409, "device_revoked", "这台电脑已经移除");
          const n = cp.signOutDevice(a, d.cert.deviceId, "signed_out_support");
          // 运营路由只记平台访问日志；进这家律所的审计链要显式记（控制台“操作记录”据此显示“让电脑退出登录”）
          cp.audit({ tid: a.tid, actor: { kind: "ops", id: who.operator }, action: "account.device_signout", target: d.cert.deviceId, result: "ok" });
          return { ok: true, device_id: d.cert.deviceId, signed_out: n };
        },
      };
    const acm = /^\/v1\/ops\/accounts\/(acc_[A-Za-z0-9_-]{16})(?:\/([a-z-]+(?:\/[a-z-]+)?))?$/.exec(p);
    if (acm) {
      const aid = acm[1]!;
      const sub = acm[2] ?? "";
      const tgt = () => aid;
      const tidOf = () => cp.accounts.get(aid)?.tid ?? null;
      if (method === "GET" && sub === "")
        return {
          perm: "account.read",
          action: "account.read",
          tid: tidOf,
          target: tgt,
          run: (_b, who) => {
            const a = cp.accountOf(aid);
            const t = cp.tenants.get(a.tid);
            // 第 71 批（V45，I-2/I-3）：席位（停用时一并收回要用）、所属客户摘要（只给有 tenant.read 的人员）、这名成员待批准的入组申请
            const seat = t?.seatsByUser.get(cp.uidOfAccount(a));
            const tr = t && who.perms.includes("tenant.read") ? cp.tenantRow(t) : null;
            return {
              account: cp.accountRow(a),
              uid: cp.uidOfAccount(a),
              seat: seat ? { sid: seat.sid, revoked_at: seat.revoked_at } : null,
              tenant: tr ? { tid: tr.tid, name: tr.name, status: tr.status, personal: tr.personal, edition: tr.edition, plan: tr.plan, paused: tr.paused, used_ratio: tr.used_ratio, cap_pct: tr.cap_pct, subscription_until: tr.subscription_until, accounts_required: tr.accounts_required, seats: tr.seats, seats_used: tr.seats_used } : null,
              join_requests_pending: t ? [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade" && j.member_slug === a.member_slug).map((j) => ({ id: j.id, created_at: j.created_at })) : [],
              // 第 71 批（第二轮，09）：律所管理员（有效的）——诊断里写出该找谁批准新电脑；手机号只给打码
              firm_admins: t && a.role !== "admin" ? [...cp.accounts.values()].filter((y) => y.tid === t.tid && y.role === "admin" && y.status === "active").map((y) => ({ aid: y.aid, name: y.name, email: cp.emailOf(y), phone: cp.phoneOfPerson(y)?.masked ?? null })) : [],
              devices: t ? cp.accountDevices(a).map((d) => cp.deviceRow(t, d)) : [],
              sessions: [...cp.sessions.values()].filter((x) => x.aid === aid && sessionLive(x, cp.now())).map((x) => cp.sessionViewOf(x, null)),
              usage: t ? cp.accountUsage(a) : null,
              alerts: cp.alerts.filter((x) => x.aid === aid).slice(0, 50).map(cp.alertView),
            };
          },
        };
      if (method !== "POST") return null;
      // 客服（account.support）能解锁启用、发重置码、强制下线；停用与个人上限要 account.manage
      const w = (action: string, run: (a: AccountRecord, b: Record<string, unknown>, who: StaffWho) => unknown, perm: CpPermission = "account.manage"): OpsSpec => ({ perm, action, tid: tidOf, target: tgt, run: (b, who) => run(cp.accountOf(aid), b, who) });
      if (sub === "disable")
        return w("account.disable", (a, b, who) => {
          if (b.reason !== undefined && (typeof b.reason !== "string" || b.reason.length > 100)) throw new CpError(400, "reason_invalid", "原因至多 100 个字符");
          // FX3：已被团队移出 / 本人退出的身份再被平台停用——保留“移出 / 退出”的记法（平台启用时据此回到原状，退出的不会因此变回在用）
          const teamKind = a.status === "disabled" && (a.disabled_kind === "left" || a.disabled_kind === "removed") ? a.disabled_kind : null;
          a.status = "disabled";
          // 第 72 批（A3 R2）：记下是平台停用的——团队管理员不能启用
          a.disabled_by = "platform";
          a.disabled_kind = teamKind ?? "disabled";
          a.disabled_reason = typeof b.reason === "string" ? b.reason : null;
          // 安全审查 P2-2：停用主账号 = 停用这个人——撤他全部工作空间的会话
          const ids = a.person ? new Set([a.aid]) : cp.personAids(a);
          const n = cp.revokeSessions((x) => ids.has(x.aid), "account_disabled");
          cp.feedVersion += 1;
          cp.accountAudit(a, "account.disable", who);
          return { ok: true, sessions_revoked: n, account: cp.accountRow(a) };
        });
      if (sub === "enable")
        return w("account.enable", (a, _b, who) => {
          // FX3（D-325 前提）：本人退出团队的身份不能被“启用”——回到团队只能重新邀请、由本人接受（409 left_requires_invite）；
          // 退出后又被平台停用的：启用只解除平台停用，回到“已退出”（不变回在用）。被移出的照旧可启用（记审计）
          const left = a.status === "disabled" && a.disabled_kind === "left";
          if (left && a.disabled_by !== "platform") throw new CpError(409, "left_requires_invite", "他是自己退出的：请重新邀请他加入");
          if (left) {
            a.disabled_by = "team";
            a.disabled_reason = null;
          } else {
            a.status = "active";
            a.disabled_by = null;
            a.disabled_kind = null;
            a.disabled_reason = null;
          }
          a.failed = { count: 0, first_at: null, locked_until: null };
          // 安全审查 P2-5：解锁作用于凭证所在的主账号（关联账号没有自己的失败计数），并在主账号所在租户记审计
          const pr = cp.primaryOf(a);
          if (pr !== a) {
            pr.failed = { count: 0, first_at: null, locked_until: null };
            cp.accountAudit(pr, "account.unlock", who);
          }
          cp.feedVersion += 1;
          cp.accountAudit(a, "account.enable", who);
          return { ok: true, account: cp.accountRow(a), ...(left ? { still_left: true } : {}) };
        }, "account.support");
      // 第 76 批（D-353，对抗式审查 R1-04）：明文重置码能直接接管律师的云端身份与额度——列为危险操作（10 分钟内复核过才可发）。
      // 本人丢了手机、收不到短信时仍要靠客服当面 / 电话核验后给码，所以不取消这条路，只加复核（团队侧已改为发到本人手机）
      if (sub === "reset-code")
        return { ...w("account.reset_code", (a0, _b, who) => {
          // 第 72 批：凭证在主账号上——关联账号的重置码发给这个人（主账号）
          const a = cp.primaryOf(a0);
          const c = cp.issueAccountCode(a, a.pw ? "reset" : "setup", (a.pw ? 30 * 60_000 : 24 * 3600_000), who.operator);
          // 安全审查 P2-5：凭证是这个人的——审计主条目记在主账号所在租户；关联账号所在团队另记一条
          cp.accountAudit(a, "account.reset_code", who);
          if (a !== a0) cp.accountAudit(a0, "account.reset_code", who);
          return { ok: true, reset_code: formatOneTimeCode(c.code), expires_at: c.expires_at, purpose: a.pw ? "reset" : "setup", ...(a !== a0 ? { person: a.aid } : {}) };
        }, "account.support"), danger: true };
      // V55 G0①：团队里没有另一位管理员可以重置时，由客服核验身份后重置（复核 + 审计 + 通知本所管理员）
      if (sub === "reset-mfa")
        return { ...w("account.mfa_reset", (a0, _b, who) => {
          const pr = cp.primaryOf(a0);
          if (!pr.second_factor && !pr.second_factor_pending) throw new CpError(409, "mfa_not_enrolled", "他还没有绑定两步验证");
          const others = cp.otherAdmins(a0);
          if (others.length) throw new CpError(409, "team_admin_available", `这个团队还有别的管理员（${others.map((y) => y.name).join("、")}）：请由他们在“成员”里重置`);
          cp.accountAudit(a0, "account.mfa_reset", who);
          return { ok: true, sessions_revoked: cp.resetMemberMfa(a0, "中软客服"), account: cp.accountRow(a0) };
        }, "account.support"), danger: true };
      // V55 恢复第 8 项：本人的电脑都丢了、坏了——客服核验身份后关掉“新电脑先确认”（复核 + 审计）
      if (sub === "reset-new-device-confirm")
        return { ...w("account.new_device_confirm_reset", (a, _b, who) => {
          if (!a.new_device_confirm) throw new CpError(409, "new_device_confirm_off", "他没有打开这一项");
          delete a.new_device_confirm;
          delete a.new_device_requests;
          cp.accountAudit(a, "account.new_device_confirm_reset", who);
          return { ok: true, account: cp.accountRow(a) };
        }, "account.support"), danger: true };
      if (sub === "sessions/revoke")
        return w("account.sessions_revoke", (a, _b, who) => {
          const n = cp.revokeSessions((x) => x.aid === a.aid, "ops_revoked");
          cp.accountAudit(a, "account.sessions_revoke", who);
          return { ok: true, revoked: n };
        }, "account.support");
      if (sub === "limits")
        return w("account.limits", (a, b, who) => {
          const t = cp.tenantOf(a.tid);
          const unit = cp.planFor(t).quota_unit;
          if ("quota_limit" in b) {
            const v = b.quota_limit;
            if (v !== null && !(typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 1e13 && (unit === "cny" || Number.isSafeInteger(v)))) throw new CpError(400, "quota_limit_invalid", unit === "tokens" ? "个人上限须为正整数 token，或不设（null）" : "个人上限须为正数（元），或不设（null）");
            // 新设或调低个人上限：收回这位成员的在途租约（云端审计 4-A）
            if (v !== null && (a.quota_limit === null || a.quota_limit === undefined || (v as number) < a.quota_limit)) revokeLeases(t.quota, cp.now(), cp.uidOfAccount(a));
            a.quota_limit = v as number | null;
          }
          if ("device_limit" in b) {
            const v = b.device_limit;
            if (v !== null && !(Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= MAX_DEVICES_PER_ACCOUNT)) throw new CpError(400, "device_limit_invalid", `设备数须为 1–${MAX_DEVICES_PER_ACCOUNT}，或按套餐（null）`);
            a.device_limit = v as number | null;
          }
          cp.accountAudit(a, "account.limits", who);
          return { ok: true, account: cp.accountRow(a), unit };
        });
      return null;
    }
    // ─── 设备 ───
    if (method === "GET" && p === "/v1/ops/devices")
      return read("device.list", () => {
        const tid = qs.get("tid");
        const status = qs.get("status");
        const flag = qs.get("flag");
        let list = [...cp.tenants.values()].filter((t) => !tid || t.tid === tid).flatMap((t) => [...t.devices.values()].map((d) => cp.deviceRow(t, d)));
        if (status === "active") list = list.filter((d) => !d.revoked_at);
        if (status === "revoked") list = list.filter((d) => d.revoked_at);
        if (flag) list = list.filter((d) => d.flags.includes(flag));
        // 第 71 批（第二轮，G2）：待律所管理员批准的新电脑（入组申请），单列给出；界面并进电脑表，状态“待批准”
        const pending = [...cp.tenants.values()].filter((t) => !tid || t.tid === tid).flatMap((t) => [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade").map((j) => {
          const acc = [...cp.accounts.values()].find((y) => y.tid === t.tid && y.member_slug === j.member_slug);
          return { tid: t.tid, tenant_name: t.name ?? t.tid.replace(/^ten_/, ""), join_id: j.id, aid: acc?.aid ?? null, email: acc ? cp.emailOf(acc) : null, member_name: acc?.name ?? null, created_at: j.created_at, state: "pending" };
        }));
        return { devices: list.sort((x, y) => (y.last_seen_on ?? "").localeCompare(x.last_seen_on ?? "")).slice(0, 2000), pending };
      }, "account.read");
    // ─── 模型与路由 ───
    if (method === "GET" && p === "/v1/ops/routing")
      return read(
        "routing.read",
        () => {
          // 更新人显示为人员姓名与邮箱（不只给人员编号）；第 44 批的运营编号与系统导入照原样
          const by = cp.routing.updated_by;
          const st = by ? cp.staff.get(by) : undefined;
          return { ...routingView(cp.routing, cp.routingKeyId), updated_by_label: st ? `${st.name}（${st.email}）` : by, routing_key: cp.routingKey };
        },
        "route.read",
      );
    // ─── V55 G1a：上游变更复核 ───
    if (method === "GET" && p === "/v1/ops/routing/changes") return read("routing.changes", () => ({ review: cp.upstreamReview, changes: cp.routeChanges.slice(0, 100).map(cp.routeChangeView) }), "route.read");
    const rcx = /^\/v1\/ops\/routing\/changes\/(rch_[A-Za-z0-9_-]{16})\/(approve|reject|withdraw)$/.exec(p);
    if (method === "POST" && rcx) return { perm: "route.manage", action: `routing.change_${rcx[2]}`, tid: none, target: () => rcx[1]!, run: (_b, who) => cp.decideRouteChange(rcx[1]!, rcx[2] as "approve" | "reject" | "withdraw", who) };
    const rp = /^\/v1\/ops\/routing\/providers\/([a-z][a-z0-9-]{1,31})(\/probe)?$/.exec(p);
    if (rp) {
      const id = rp[1]!;
      if (method === "PUT" && !rp[2]) return { perm: "route.manage", action: "routing.provider_upsert", tid: none, target: () => id, run: (b, who) => cp.submitRouteChange("provider", "upsert", id, b, who) };
      if (method === "DELETE" && !rp[2]) return { perm: "route.manage", action: "routing.provider_delete", tid: none, target: () => id, run: (_b, who) => cp.submitRouteChange("provider", "delete", id, {}, who) };
      if (method === "POST" && rp[2]) return { perm: "route.manage", danger: false, action: "routing.probe", tid: none, target: () => id, run: () => ({ ok: true, probe_requested_at: requestProbe(cp.routing, id, cp.now()) }) };
      return null;
    }
    const rm = /^\/v1\/ops\/routing\/models\/([^/]{1,160})$/.exec(p);
    if (rm) {
      let alias = "";
      try {
        alias = decodeURIComponent(rm[1]!);
      } catch {
        alias = "";
      }
      if (method === "PUT") return { perm: "route.manage", action: "routing.model_upsert", tid: none, target: () => alias, run: (b, who) => cp.submitRouteChange("model", "upsert", alias, b, who) };
      if (method === "DELETE") return { perm: "route.manage", action: "routing.model_delete", tid: none, target: () => alias, run: (_b, who) => cp.submitRouteChange("model", "delete", alias, {}, who) };
      return null;
    }
    /** 第 56 批（D-222）：新价目不能让在用的金额套餐失去售价（否则这些律所的调用全部被拒）；要撤价先把套餐改回 token 单位或限定可用模型。 */
    const requirePlanPrices = (table: PriceTable) => {
      for (const pl2 of cp.catalog.plans) {
        if (pl2.quota_unit !== "cny") continue;
        const miss = unpricedAliasesIn(cp.routing, table, pl2.models);
        if (miss.length) throw new CpError(409, "prices_required_by_plan", `套餐“${pl2.label}”按金额计费，这些模型不能没有售价：${miss.join("、")}`, { plan: pl2.id, aliases: miss });
      }
    };
    if (method === "PUT" && p === "/v1/ops/routing/prices")
      return {
        perm: "price.manage",
        action: "routing.prices",
        tid: none,
        target: none,
        run: (b, who) => {
          // 第 62 批：按别名的旧接口只在当前价目仍按别名时可用——已按上游型号管理时再用它会把计价悄悄改回按别名（别名切到 highspeed 价不跟着走）
          if (currentPrices(cp.routing).basis === "model") throw new CpError(409, "pricing_basis_model", "价目已按上游型号管理：请用新版价目接口 PUT /v1/ops/pricing（控制台“价目”页）");
          const items = validatePrices(b.items);
          requirePlanPrices({ version: 0, effective_at: cp.iso(), by: null, items, basis: "alias" });
          return { ok: true, version: setPrices(cp.routing, items, cp.now(), who.operator), routing: routingView(cp.routing, cp.routingKeyId) };
        },
      };
    // ─── 价目（第 62 批，契约 contract-b62-pricing.md §2）：按上游型号的成本价、加价倍率与售价；变更即新版本，下一请求起生效，历史行不改写 ───
    if (method === "GET" && p === "/v1/ops/pricing") return read("pricing.read", () => pricingView(cp.routing), "route.read");
    if (method === "PUT" && p === "/v1/ops/pricing")
      return {
        perm: "price.manage",
        action: "pricing.update",
        tid: none,
        target: none,
        run: (b, who) => {
          let probe: RoutingState;
          try {
            // 先在副本上建版本，过 D-222 检查再落到正式状态（被拒的改价不产生新版本）
            probe = structuredClone(cp.routing);
            setPricing(probe, b, cp.now(), who.operator);
          } catch (e) {
            if (e instanceof RoutingError) throw new CpError(e.status, e.code, e.message);
            throw e;
          }
          requirePlanPrices(currentPrices(probe));
          const version = setPricing(cp.routing, b, cp.now(), who.operator);
          return { ok: true, version, pricing: pricingView(cp.routing) };
        },
      };
    // ─── 第 62 批迁移（额度改按金额、价目改按上游型号）：查看与还原 ───
    if (method === "GET" && p === "/v1/ops/billing/migrations") return read("billing.migrations", () => ({ b62_billing: cp.catalog.migrations?.b62_billing ?? null, b74_plan_notes: cp.catalog.migrations?.b74_plan_notes ?? null, b78_trial_burst: cp.catalog.migrations?.b78_trial_burst ?? null }), "billing.read");
    if (method === "POST" && p === "/v1/ops/billing/migrations/b62/revert")
      return { perm: "plan.manage", danger: true, action: "billing.migration_revert", tid: none, target: () => "b62_billing", run: (_b, who) => ({ ok: true, ...cp.revertB62Migration(who.operator) }) };
    // ─── 用量 ───
    if (method === "GET" && p === "/v1/ops/usage/summary")
      return read("usage.summary", () => {
        const f = cp.usageQuery(qs, 200);
        const group = qs.get("group") ?? "day";
        if (!["day", "model", "upstream", "tenant", "account"].includes(group)) throw new CpError(400, "group_invalid", "group 须为 day / model / upstream / tenant / account");
        // 第 62 批：价目生效前（未定价）的行没有金额——不改写，另按现行价估算一列（只读，标明是估算）；键与分组同一口径
        const tidF = f.tid ?? null;
        const acc0 = f.aid ? cp.accountOf(f.aid) : null;
        const uid0 = acc0 ? cp.uidOfAccount(acc0) : null;
        const keyOfRow = (r: UsageRow): string => (acc0 && group !== "day" ? acc0.aid : group === "day" ? r.day : group === "model" ? (r.alias ?? "") : group === "upstream" ? (r.upstream_model ?? "") : group === "tenant" ? r.tid : (cp.accountOfMember(r.tid, r.uid ?? "")?.aid ?? `${r.tid}\u0000${r.uid ?? ""}`));
        const est = new Map<string, { rows: number; value: number; cost: number; still: number }>();
        for (const r of cp.book.scan(f.from, f.to, (x) => x.usage !== null && x.value_micro === null && (!tidF || x.tid === tidF) && (!acc0 || (x.tid === acc0.tid && x.uid === uid0)))) {
          const k = keyOfRow(r);
          const e = est.get(k) ?? { rows: 0, value: 0, cost: 0, still: 0 };
          const m = cp.repriceNow(r);
          e.rows += 1;
          if (m.value_micro === null) e.still += 1;
          else e.value += m.value_micro;
          e.cost += m.cost_micro ?? 0;
          est.set(k, e);
        }
        const out = (key: string, label: string, a: Agg) => {
          const e = est.get(key);
          return { key, label, requests: a.requests, tokens_in: a.tokens_in, tokens_cached: a.tokens_cached, tokens_cache_write: a.tokens_cache_write ?? 0, tokens_out: a.tokens_out, value_cny: cp.cny(a.value_micro), cost_cny: cp.cny(a.cost_micro), costed_value_cny: cp.cny(a.costed_value_micro ?? 0), uncosted: a.uncosted, errors: a.errors, estimated: a.estimated, unpriced: a.unpriced, pending_reconcile: a.pending ?? 0, est_value_cny: cp.cny(a.est_value_micro ?? 0), est_cost_cny: cp.cny(a.est_cost_micro ?? 0), unpriced_note: a.unpriced ? "价目生效前" : null, unpriced_est_value_cny: e ? cp.cny(e.value) : null, unpriced_est_cost_cny: e ? cp.cny(e.cost) : null, unpriced_still: e?.still ?? 0 };
        };
        let pairs: [string, string, Agg][] = [];
        if (acc0) {
          pairs = group === "day" ? cp.lastDaysBetween(f.from, f.to).map((day) => [day, day, cp.book.member(acc0.tid, uid0!, day, day)]) : [[acc0.aid, cp.emailOf(acc0) ?? acc0.name, cp.book.member(acc0.tid, uid0!, f.from, f.to)]];
        } else if (group === "day") {
          const d = cp.book.daily(tidF, f.from, f.to);
          pairs = cp.lastDaysBetween(f.from, f.to).map((day) => [day, day, d.get(day) ?? emptyAgg()]);
        } else if (group === "model" || group === "upstream") {
          const m = new Map<string, Agg>();
          for (const t of cp.tenants.values()) if (!tidF || t.tid === tidF) for (const [k, a] of cp.book.group(group, t.tid, f.from, f.to)) addAgg(m.get(k) ?? (m.set(k, emptyAgg()), m.get(k)!), a);
          pairs = [...m].map(([k, a]) => [k, group === "model" ? cp.modelLabel(k) : k || "（未到达上游）", a]);
        } else if (group === "tenant") {
          pairs = [...cp.book.group("tenant", tidF, f.from, f.to)].map(([tid, a]) => [tid, cp.tenants.get(tid)?.name ?? tid.replace(/^ten_/, ""), a]);
        } else {
          pairs = [...cp.book.group("member", tidF, f.from, f.to)].map(([k, a]) => {
            const [tid, uid] = k.split("\u0000") as [string, string];
            const acc = uid ? cp.accountOfMember(tid, uid) : undefined;
            return [acc?.aid ?? k, (acc ? cp.emailOf(acc) : null) ?? uid ?? "（无账号）", a];
          });
        }
        if (group !== "day") pairs.sort((x, y) => y[2].tokens_in + y[2].tokens_out - (x[2].tokens_in + x[2].tokens_out));
        const sum = emptyAgg();
        for (const [, , a] of pairs) addAgg(sum, a);
        const all = [...est.values()].reduce((x, e) => ({ rows: x.rows + e.rows, value: x.value + e.value, cost: x.cost + e.cost, still: x.still + e.still }), { rows: 0, value: 0, cost: 0, still: 0 });
        est.set("total", all);
        return { from: f.from, to: f.to, group, rows: pairs.map(([k, l, a]) => out(k, l, a)), totals: out("total", "合计", sum), price_version: currentPrices(cp.routing).version, notes: { unpriced: "价目生效前的行没有金额（未改写）；“按现行价估算”一列按当前价目重算，只读、仅供参考", pending_reconcile: "上游没给真实用量、按已转发内容估算的行：不计入额度与金额，估算另列，待与上游账单对账" } };
      }, "usage.read");
    // 历史用量补录（主文 §4.6）：升级前网关预写日志里的 settle 行（有上游给的真实 token 数）→ 账本行，按请求编号去重；
    // clear_legacy = 运营确认已交齐全部网关实例本期的日志，清掉该律所本期“旧口径冻结比例”，改按补录的真实用量算
    if (method === "POST" && p === "/v1/ops/usage/backfill")
      return {
        perm: "plan.manage",
        // 第 76 批（D-353，对抗式审查 R1-05）：补录的行与正常用量一样计入已用与账单，clear_legacy 反向清掉历史用量——危险操作（要复核）
        danger: true,
        action: "usage.backfill",
        tid: (b) => (typeof b.tid === "string" ? b.tid : null),
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(String(b.tid ?? ""));
          const { q, ctx } = cp.qOf(t);
          if (!Array.isArray(b.rows) || b.rows.length > 2000) throw new CpError(400, "rows_invalid", "每次至多 2000 行");
          const seatUid = new Map([...t.seatsByUser.values()].map((x) => [x.sid, x.uid]));
          const rows: UsageRow[] = [];
          let skipped = 0;
          for (const raw of b.rows as Record<string, any>[]) {
            // 旧格式（第 43 批及以前）：kind=settle、requestId、sid、model、status、inputTokens/outputTokens/cachedTokens、reason
            if (!raw || raw.kind !== "settle" || raw.tid !== t.tid || typeof raw.requestId !== "string" || raw.record) {
              skipped += 1;
              continue;
            }
            const has = Number.isSafeInteger(raw.inputTokens) && raw.inputTokens >= 0;
            const uid = typeof raw.sid === "string" ? (seatUid.get(raw.sid) ?? null) : null;
            const r = cp.rowOf(t, { request_id: raw.requestId, client_request_id: raw.clientRequestId ?? null, at: raw.at, sid: raw.sid, uid, alias: raw.model, upstream_model: raw.upstreamModel ?? null, status: raw.status, outcome: has ? "ok" : /timeout/.test(String(raw.reason ?? "")) ? "timeout" : "upstream_error", usage: has ? { input: raw.inputTokens, cached: raw.cachedTokens ?? 0, output: raw.outputTokens ?? 0, reasoning: 0 } : null, usage_source: has ? "upstream" : "none", latency_ms: raw.latencyMs ?? null, finish_reason: raw.finishReason ?? null }, ctx.plan);
            rows.push({ ...r, backfill: true });
          }
          const fresh = cp.book.append(rows.filter((r) => !cp.book.has(r.request_id)));
          cp.activity.noteLedger(fresh);
          let cleared = false;
          if (b.clear_legacy === true && q.legacy) {
            q.legacy = null;
            cleared = true;
          }
          // 控制台评分第二轮 P3-E：补录会改客户的已用与账单——客户操作记录记一条（补录行数、金额（微元）、是否清掉旧口径），访问记录只有“成功”不够
          if (fresh.length || cleared)
            cp.audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "usage.backfill", target: t.tid, result: "ok", detail: { rows: fresh.length, cost_micro: fresh.reduce((n, r) => n + (r.cost_micro ?? 0), 0), legacy_cleared: cleared ? 1 : 0 } });
          return { ok: true, accepted: fresh.length, duplicates: rows.length - fresh.length, skipped, legacy_cleared: cleared, tenant: cp.tenantRow(t) };
        },
      };
    if (method === "GET" && p === "/v1/ops/usage/records")
      return read("usage.records", () => {
        const r = cp.book.query(cp.usageQuery(qs, 200));
        return { records: r.rows.map(cp.usageRowView), next: r.next };
      }, "usage.read");
    if (method === "GET" && p === "/v1/ops/usage/records.csv")
      return read("usage.export", (): CsvOut => {
        const f = cp.usageQuery(qs, 200);
        const rows: UsageRow[] = [];
        let cursor: string | undefined;
        for (let i = 0; i < 500 && rows.length < 100_000; i++) {
          const r = cp.book.query({ ...f, limit: 200, ...(cursor ? { cursor } : {}) });
          rows.push(...r.rows);
          if (!r.next) break;
          cursor = r.next;
        }
        const head = ["时间", "请求编号", "客户端请求编号", "上游请求编号", "律所", "账号", "成员", "设备", "模型别名", "上游", "上游型号", "结果", "状态码", "输入token", "缓存token", "输出token", "用量来源", "售价金额(元)", "成本(元)", "价目版本", "耗时(毫秒)", "尝试次数", "计费说明", "估算token(不计费)", "重试自", "计价依据", "计价键", "加价倍率", "未命中输入token", "缓存写入token(5分钟)", "缓存写入token(1小时)", "推理token", "估算售价(元,待对账)", "估算成本(元,待对账)"];
        return { __csv: cp.csv(head, rows.map((r) => [r.at, r.request_id, r.client_request_id, r.upstream_request_id, cp.tenants.get(r.tid)?.name ?? r.tid, r.aid ? ((cp.accounts.get(r.aid) ? cp.emailOf(cp.accounts.get(r.aid)!) : null) ?? r.aid) : "", r.uid, r.dev, r.alias, r.provider, r.upstream_model, r.outcome, r.status, r.usage?.input ?? "", r.usage?.cached ?? "", r.usage?.output ?? "", r.usage_source, r.value_micro === null ? "" : cp.cny(r.value_micro), r.cost_micro === null ? "" : cp.cny(r.cost_micro), r.price_version, r.latency_ms, r.attempts.length, cp.billingNote(r), (r.partial_usage ?? r.est_usage) ? (r.partial_usage ?? r.est_usage)!.input + (r.partial_usage ?? r.est_usage)!.output : "", r.retry_of ?? "", r.price_basis ?? "", r.price_key ?? "", r.markup ?? "", r.billed?.uncached ?? "", r.billed?.cache_write_5m ?? "", r.billed?.cache_write_1h ?? "", r.billed?.reasoning ?? r.usage?.reasoning ?? "", typeof r.est_value_micro === "number" ? cp.cny(r.est_value_micro) : "", typeof r.est_cost_micro === "number" ? cp.cny(r.est_cost_micro) : ""])), filename: `usage-${f.from}-${f.to}.csv` };
      }, "usage.read");
    // ─── 计费 ───
    if (method === "GET" && (p === "/v1/ops/billing" || p === "/v1/ops/billing.csv")) {
      const month = qs.get("period") ?? periodBounds("month", cp.now()).key;
      if (!/^\d{4}-\d{2}$/.test(month)) throw new CpError(400, "period_invalid", "period 须为 YYYY-MM");
      return read(p.endsWith(".csv") ? "billing.export" : "billing.read", () => {
        const rows = [...cp.tenants.values()].map((t) => cp.billRow(t, month)).sort((x, y) => (y.revenue_cny ?? 0) - (x.revenue_cny ?? 0) || y.requests - x.requests);
        const add = (k: keyof (typeof rows)[number]) => rows.reduce<number | null>((s2, r) => (typeof r[k] === "number" ? (s2 ?? 0) + (r[k] as number) : s2), null);
        const totals = { seat_fee_cny: add("seat_fee_cny"), boost_fee_cny: add("boost_fee_cny"), revenue_cny: add("revenue_cny"), value_cny: add("value_cny"), cost_cny: add("cost_cny"), margin_cny: add("margin_cny"), requests: add("requests"), tokens: add("tokens") };
        if (p.endsWith(".csv")) return { __csv: cp.csv(["律所", "租户编号", "套餐", "席位", "席位单价(元)", "席位费(元)", "加量(%)", "加量费(元)", "应收(元)", "用量价值(元)", "成本(元)", "毛利(元)", "请求数", "token"], rows.map((r) => [r.name, r.tid, r.plan.label, r.seats, r.seat_price_cny, r.seat_fee_cny, r.boost_pct, r.boost_fee_cny, r.revenue_cny, r.value_cny, r.cost_cny, r.margin_cny, r.requests, r.tokens])), filename: `billing-${month}.csv` } satisfies CsvOut;
        return { period: month, priced: cp.catalog.plans.some((x) => x.seat_price_cny !== null), rows, totals };
      }, "billing.read");
    }
    // ─── V55 D5：合同与结算单（跨客户） ───
    if (method === "GET" && p === "/v1/ops/contracts")
      return read("billing.contracts", () => {
        const rows = [...cp.tenants.values()].filter((t) => t.billing && (t.billing.contracts.length || t.billing.refunds.length)).map((t) => {
          const v = cp.firmBilling.opsView(t);
          const open = v.statements.filter((x) => x.owed_cny > 0);
          const ended = v.contracts.filter((x) => x.ended && refundLeft(x.ended) > 0);
          return { tid: t.tid, name: t.name ?? t.tid.slice(4), contract: v.contract ? { no: v.contract.no, start: v.contract.start, end: v.contract.end, seats: v.contract.seats, settle: v.contract.settle, overage: v.contract.overage } : null, seats_opened: t.seats, due: v.due.map((x) => ({ ref: x.ref, kind: x.kind, title: x.title, amount_cny: x.amount_cny })), open: open.length, open_cny: Math.round(open.reduce((n, x) => n + x.owed_cny, 0) * 100) / 100, refund_left_cny: Math.round(ended.reduce((n, x) => n + refundLeft(x.ended!), 0) * 100) / 100, seats_after_contract: !v.contract && v.contracts.length > 0 && !v.contracts.some((x) => x.start > dayOf(cp.now())) && cp.tenantStatus(t) === "active" ? t.seats : null, upstream_pct: cp.firmBilling.upstreamPending(t), pending_refunds: cp.firmBilling.pendingRefunds(t), suggest_seats: v.suggest_seats?.seats ?? null };
        });
        return { rows, without_contract: [...cp.tenants.values()].filter((t) => cp.kindOf(t) === "team" && !cp.firmBilling.active(t)).length };
      }, "billing.read");
    if (method === "GET" && (p === "/v1/ops/statements" || p === "/v1/ops/statements.csv"))
      return read(p.endsWith(".csv") ? "billing.statements_export" : "billing.statements", () => {
        const status = qs.get("status");
        if (status && !(STATEMENT_STATUSES as readonly string[]).includes(status)) throw new CpError(400, "status_invalid", "没有这种状态");
        const rows = [...cp.tenants.values()].flatMap((t) => cp.firmBilling.state(t).statements.map((x) => cp.firmBilling.statementOut(t, x))).filter((x) => !status || x.status === status).sort((x, y) => (x.issued_at < y.issued_at ? 1 : -1));
        if (p.endsWith(".csv")) return { __csv: cp.csv(["结算单号", "客户", "租户编号", "合同编号", "项目", "期间起", "期间止", "金额(元)", "状态", "出单日", "发票号", "开票日", "收款日", "实收(元)", "应收(元)", "作废原因"], rows.map((x) => [x.no, x.tenant_name, x.tid, x.contract_no, x.title, x.from, x.to, x.amount_cny, { issued: "待开票", invoiced: "已开票", partial: "收了一部分", paid: "已收款", void: "已作废", none_due: "无需付款" }[x.status], dayOf(Date.parse(x.issued_at)), x.invoice?.no ?? "", x.invoice?.on ?? "", x.payment?.on ?? x.received?.at(-1)?.on ?? "", x.received_cny || "", x.payable_cny, x.void?.reason ?? ""])), filename: `statements-${dayOf(cp.now())}.csv` };
        return { rows: rows.slice(0, 1000), total: rows.length };
      }, "billing.read");
    // ─── 系统 ───
    // 平台访问记录：每个请求先记“已请求”再记结果，这里只列结果（成功 / 被拒），最近的在前；被拒的在鉴权前就记、没有“已请求”那一条。
    // 两份留存合并去重（同一条记录在两份里是同一个对象），按时间排、同一时刻保持写入顺序
    // 第 76 批（C-1）：“对象”“律所”两列写人名 / 客户名——按对象编号的类型只读反查现有状态，不改记录本身（文件与内存里仍只有编号）。
    // 名字按查看人的权限给（看访问记录本来就要 staff.manage）：人、席位、电脑、团队邀请、开通码要 account.read，客户名与套餐名要 tenant.read；
    // 查不到（已删）或没有权限就不给，界面照旧显示编号
    const accessNamer = (perms: readonly CpPermission[]) => {
      const canAcc = perms.includes("account.read");
      const canTen = perms.includes("tenant.read");
      const memo = new Map<string, string | null>();
      const holders = new Map<string, Map<string, string>>();
      const tenantName =(tid: string | null | undefined): string | null => (tid && canTen ? (cp.tenants.get(tid)?.name ?? null) : null);
      const resolve = (r: CpOpsAccessRecord): string | null => {
        const id = r.target;
        if (!id) return null;
        const sx = cp.staff.get(id);
        if (sx) return `平台人员 · ${sx.name}`;
        if (id.startsWith("ten_")) return tenantName(id);
        if (id.startsWith("acc_")) return canAcc ? (cp.accounts.get(id)?.name ?? null) : null;
        if (r.action.startsWith("plan.")) return canTen ? ((pl) => (pl ? `套餐 · ${pl.label}` : null))(cp.catalog.plans.find((x) => x.id === id)) : null;
        const t = r.tid ? cp.tenants.get(r.tid) : undefined;
        if (!t || !canAcc) return null;
        if (id.startsWith("seat_")) {
          if (!holders.has(t.tid)) holders.set(t.tid, cp.seatHoldersOf(t));
          return cp.seatLabel(t, id, true, () => holders.get(t.tid)!);
        }
        if (id.startsWith("tiv_")) return ((inv) => (inv ? `${inv.name}（团队邀请）` : null))(t.team_invites?.get(id));
        if (id.startsWith("act_")) return ((ac) => (ac?.member.name ? `${ac.member.name}（开通码）` : null))(t.activations.get(id));
        const d = id.startsWith("fp:") ? [...t.devices.values()].find((x) => certFingerprint(x.cert) === id.slice(3)) : t.devices.get(id);
        return d ? `${d.name ?? "电脑"} · ${cp.accountOfMember(t.tid, d.cert.memberId)?.name ?? "成员"}` : null;
      };
      const targetName = (r: CpOpsAccessRecord): string | null => {
        const key = `${r.action}|${r.tid ?? ""}|${r.target ?? ""}`;
        if (!memo.has(key)) memo.set(key, resolve(r));
        return memo.get(key)!;
      };
      return { targetName, tenantName };
    };
    const accessLogView = (perms: readonly CpPermission[]) => {
      const seen = new Set<CpOpsAccessRecord>();
      const rows: CpOpsAccessRecord[] = [];
      for (const r of [...cp.accessNotable, ...cp.accessRecent]) if (r.result !== "requested" && !seen.has(r)) (seen.add(r), rows.push(r));
      const nm = accessNamer(perms);
      return rows
        .map((r, i) => ({ r, i, t: Date.parse(r.at) || 0 }))
        .sort((a, b) => b.t - a.t || b.i - a.i)
        .map(({ r }) => ((tn, gn) => ({ at: r.at, action: r.action, operator: r.operator, email: r.email ?? null, tid: r.tid, ...(tn ? { tenant_name: tn } : {}), target: r.target, ...(gn ? { target_name: gn } : {}), result: r.result, ...(r.write ? { write: true } : {}), ...(r.sod ? { sod: r.sod } : {}) }))(nm.tenantName(r.tid), nm.targetName(r)));
    };
    // 控制台第三轮 P2-A：访问记录列出平台人员的邮箱与操作轨迹，属于“人员与权限”——只读员（system.read 但没有 staff.manage）看不到，接口回 null 并写明要哪项权限
    if (method === "GET" && p === "/v1/ops/system")
      return {
        perm: "system.read",
        action: "system.read",
        tid: none,
        target: none,
        run: (_b, who) => {
          const all = [...cp.staff.values()];
          const seeLog = who.perms.includes("staff.manage");
          // 第 46 批：控制面不再读运营名册（名册只给 support / relay / notify）；“系统”页显示人员概况
          return { deployment: cp.o.opsInfo?.deployment ?? null, server_version: cp.o.serverVersion ?? null, started_at: cp.startedAt, usage_book: { rows_loaded: cp.book.size, load_errors: cp.book.loadErrors }, roster: null, staff: { total: all.length, active: all.filter((x) => x.status === "active").length, sysadmins: all.filter((x) => x.status === "active" && x.roles.includes("sysadmin")).length }, clients: { min_version: cp.clients.min_version, team_min_version: cp.teamMinVersion }, client_versions: cp.cpMetrics().client_versions, quota_counters: { ...cp.quotaCounts }, access_log: seeLog ? accessLogView(who.perms) : null, ...(seeLog ? { access_log_keep: { routine: cp.ACCESS_RECENT, notable: cp.ACCESS_NOTABLE } } : { access_log_need: "staff.manage" }) };
        },
      };
    // ─── 客户（律所） ───
    if (method === "POST" && p === "/v1/ops/tenants")
      return {
        perm: "tenant.manage",
        action: "tenant.create",
        tid: (b) => (typeof b.tid === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(b.tid) ? b.tid : null),
        target: none,
        run: (b) => {
          const tid = typeof b.tid === "string" ? b.tid : "";
          // 经运营接口开通的租户一律要求开通码（不能再开“知道租户编号即可抢先登记律所根”的口子）
          if (!cp.firmSlugOf(tid)) throw new CpError(400, "tid_not_activatable", "租户编号须为 ten_<律所标识>");
          if (cp.tenants.has(tid)) throw new CpError(409, "tenant_exists", "租户已存在");
          if (b.edition !== "team" && b.edition !== "firm") throw new CpError(400, "edition_invalid", "版本须为 team 或 firm");
          const seats = cp.intIn(b.seats, 1, 10_000, "seats_invalid", "席位数");
          const subscriptionDays = b.subscription_days === undefined ? 365 : cp.intIn(b.subscription_days, 1, 3650, "days_invalid", "订阅天数");
          if (b.points !== undefined) throw new CpError(400, "points_removed", "已取消点数：额度按“席位 × 套餐”计，加量请用加量包（百分比）");
          if (b.plan !== undefined && (typeof b.plan !== "string" || !cp.catalog.plans.some((x) => x.id === b.plan))) throw new CpError(400, "plan_unknown", "套餐不在目录里");
          if (b.accounts_required !== undefined && typeof b.accounts_required !== "boolean") throw new CpError(400, "accounts_required_invalid", "accounts_required 须为 true 或 false");
          if (b.name !== undefined && typeof b.name !== "string") throw new CpError(400, "tenant_name_invalid", "律所名称须为 1–40 个字符");
          const t = cp.ops.createTenant({ tid, edition: b.edition, seats, subscriptionDays, ...(typeof b.plan === "string" ? { plan: b.plan } : {}), ...(typeof b.name === "string" ? { name: b.name } : {}), activationRequired: true, accountsRequired: b.accounts_required !== false });
          return { ok: true, tenant: cp.tenantRow(t) };
        },
      };
    if (method === "GET" && p === "/v1/ops/tenants")
      return { ...read("tenant.list", () => null), run: (_b, who) => ({ tenants: [...cp.tenants.values()].filter((t) => { const k = qs.get("kind"); return k !== "personal" && k !== "team" ? true : cp.kindOf(t) === k; }).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((t) => cp.trimTenantRow(cp.tenantRow(t), who.perms)), hidden: who.perms.includes("billing.read") ? [] : ["billing"] }) };
    // ─── 第 75 批（V49，A3 §5.4）：留存分组与活跃索引重建 ───
    if (method === "GET" && p === "/v1/ops/activity/cohorts")
      return read("activity.cohorts", () => {
        const by = qs.get("by") ?? "activation";
        if (by !== "activation" && by !== "registration") throw new CpError(400, "by_invalid", "by 须为 activation 或 registration");
        const weeks = Math.min(26, Math.max(1, Math.floor(Number(qs.get("weeks") ?? "12")) || 12));
        const s0 = cp.actSnap();
        const cps = cp.cohortPersons(s0);
        return { by, today: dayStr(s0.today), weeks, coverage: cp.coverageOut(), cohorts: by === "activation" ? activationCohorts(cps, s0.today, weeks, s0.ledgerSince) : registrationCohorts(cps, s0.today, weeks, s0.ledgerSince), notes: { d1: "激活日后第 1 天有有效使用", d7: "激活日后第 1～7 天内任一天", d30: "激活日后第 24～30 天内任一天", task_done_14d: "激活后 14 日内首次有效任务完成；分母只含电脑已上报使用统计的人（客户端需新版）；窗口已定稿但这组没人上报过为 { num: 0, den: 0, no_reports: true }", activation_7d: "注册后 7 日内（第 0～6 天）首次有效使用；注册早于账本启用日、运营代建未设密码的空号不进分母", mature: "只给窗口已全部结束的组；没结束为 null（统计中）", ledger: "整周早于账本启用日（coverage.ledger_since）的组不出：没有数据，不是 0 人" } };
      }, "usage.read");
    if (method === "POST" && p === "/v1/ops/activity/rebuild")
      return {
        perm: "settings.manage",
        action: "activity.rebuild",
        tid: none,
        target: none,
        run: () => {
          const r = cp.activity.rebuild(cp.book);
          cp.actMemo = null;
          return { ok: true, ...r };
        },
      };
    // 第 74 批（A9 §5）：客户页的只读聚合——客户行 + 版本 + 负责人 + 要处理的事（ops-customers.ts）；联系人按 account.read、金额按 billing.read 裁剪
    if (method === "GET" && p === "/v1/ops/customers")
      return {
        ...read("customer.list", () => null),
        run: (_b, who) => {
          const t0 = cp.now();
          const canAcc = who.perms.includes("account.read");
          // 第 75 批（V49）：每行带使用事实（activity.ts）与使用类的“要处理的事”
          const snap = cp.actSnap();
          const rows = [...cp.tenants.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((t) => {
            const row = cp.tenantRow(t);
            const mine = [...cp.accounts.values()].filter((a) => a.tid === t.tid);
            const live = mine.filter((a) => a.status === "active");
            const admins = live.filter((a) => a.role === "admin").sort((x, y) => x.created_at.localeCompare(y.created_at));
            const c = cp.kindOf(t) === "personal" ? (mine[0] ?? null) : (admins[0] ?? null);
            // 第 74 批 FX10（M9 / M2）：另给律所根是否登记、要求账号登录、启用的管理员账号数、律所根确认过的在用管理员电脑台数
            const cu = snap.customers.get(t.tid)!;
            const f = { kind: row.kind, status: row.status, created_via: row.created_via, paused: row.paused, alerts_open: row.alerts_open, subscription_until: row.subscription_until, seats: row.seats, seats_used: row.seats_used, member_count: row.member_count, pending_joins: [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade").length, locked_members: live.filter((a) => locked(cp.primaryOf(a), t0) > 0).length, founder_codes_open: [...t.activations.values()].filter((r) => r.kind === "founder" && !r.via_account && cp.redeemable(t, r)).length, no_ai: row.no_ai, accounts_required: row.accounts_required, root_enrolled: row.root_enrolled, admins_active: admins.length, admin_devices: row.admin_devices, root_holders: row.root_holders, root_packages: row.root_packages , usage: cu };
            const edition = customerEdition(row.kind, row.edition);
            return {
              ...cp.trimTenantRow(row, who.perms),
              edition_kind: edition,
              edition_label: EDITION_LABEL[edition],
              contact: c && canAcc ? { aid: c.aid, person: cp.primaryOf(c).aid, name: c.name, phone_masked: cp.phoneOfPerson(c)?.masked ?? null, status: c.status } : null,
              admins: admins.length,
              pending_joins: f.pending_joins,
              unseated: customerUnseated(f),
              locked_members: f.locked_members,
              founder_codes_open: f.founder_codes_open,
              usage: cp.customerUsageOut(cu),
              needs: customerNeeds(f, t0),
            };
          });
          const by = (k: string) => rows.filter((r) => r.edition_kind === k).length;
          // 第 74 批（D-329）：离开团队时云端开的个人工作室（created_via = team_exit）单列计数
          const lab = (k: string) => rows.filter((r) => r.usage.label === k).length;
          return { customers: rows, summary: { total: rows.length, by_edition: { personal: by("personal"), team: by("team"), firm: by("firm") }, team_exit: rows.filter((r) => r.created_via === "team_exit").length, needs: needsSummary(rows), usage: { coverage: cp.coverageOut(), labels: { not_activated: lab("not_activated"), new: lab("new"), dormant: lab("dormant"), declining: lab("declining"), stable: lab("stable"), internal: lab("internal") }, seats_idle: rows.filter((r) => r.usage.seats_idle).length, renewal_risk: rows.filter((r) => r.usage.renewal_risk).length } }, hidden: [...(who.perms.includes("billing.read") ? [] : ["billing"]), ...(canAcc ? [] : ["accounts"])] };
        },
      };
    const m = /^\/v1\/ops\/tenants\/([A-Za-z0-9_-]{1,64})(?:\/(.+))?$/.exec(p);
    if (!m) return null;
    const tid = m[1]!;
    const rest = m[2] ?? "";
    const at = () => tid;
    if (method === "GET" && rest === "")
      return {
        perm: "tenant.read",
        action: "tenant.read",
        tid: at,
        target: none,
        run: (_b, who) => {
          const t = cp.tenantOf(tid);
          const members = new Map<string, { uid: string; member_slug: string; role: string; aid: string | null; email: string | null; name: string | null; seat: { sid: string; revoked_at: string | null } | null; devices: number }>();
          const ensure = (uid: string, role: string) => {
            if (!members.has(uid)) {
              const a = cp.accountOfMember(t.tid, uid);
              const s2 = t.seatsByUser.get(uid);
              members.set(uid, { uid, member_slug: uid.replace(`usr_${t.tid.slice(4)}_`, ""), role, aid: a?.aid ?? null, email: a ? cp.emailOf(a) : null, name: a?.name ?? null, seat: s2 ? { sid: s2.sid, revoked_at: s2.revoked_at } : null, devices: 0, ...(a ? { device_limit: cp.deviceLimitOf(a) } : {}) });
            }
            return members.get(uid)!;
          };
          for (const d of t.devices.values()) if (!d.revoked_at) ensure(d.cert.memberId, d.cert.role).devices += 1;
          for (const a of cp.accounts.values()) if (a.tid === t.tid) ensure(cp.uidOfAccount(a), a.role);
          for (const s2 of t.seatsByUser.values()) ensure(s2.uid, "lawyer");
          // 没有账号的成员（第 44 批之前入组的）不外露成员标识（复核 RA10B-05：可能是姓名拼音），只给席位编号
          const memberList = [...members.values()].map((x) => (x.aid ? x : { ...x, uid: null, member_slug: null }));
          // 第 71 批（V45，B-8）：与总览同一裁剪规则——没有 billing.read 不给金额与账单；没有 account.read 不给成员姓名、邮箱与电脑清单（只给人数与席位）
          const canMoney = who.perms.includes("billing.read");
          const canAcc = who.perms.includes("account.read");
          const hidden = [...(canMoney ? [] : ["billing"]), ...(canAcc ? [] : ["accounts"]), ...(who.perms.includes("usage.read") ? [] : ["usage"])];
          const usage0 = cp.tenantUsage(t) as Record<string, unknown> & { by_account?: Record<string, unknown>[] };
          if (!canAcc && Array.isArray(usage0.by_account)) usage0.by_account = usage0.by_account.map((x) => ({ ...x, aid: null, uid: null, email: null, name: null }));
          // 第三轮（S-04）：usage 按 usage.read 给；没有 billing.read 且按金额计额度时删掉金额
          const usage = cp.trimTenantUsage(usage0, who.perms);
          return {
            hidden,
            tenant: { ...cp.trimTenantRow(cp.tenantRow(t), who.perms), activation_required: t.activation_required === true },
            members: canAcc ? memberList : memberList.map((x) => ({ ...x, aid: null, uid: null, member_slug: null, email: null, name: null })),
            devices: canAcc ? [...t.devices.values()].map((d) => cp.deviceRow(t, d)) : [],
            // 第 71 批（I-4）：待本所管理员批准的入组申请（只读；核对码只在管理员电脑上显示，这里不给）
            join_requests: canAcc
              ? [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade").map((j) => {
                  // 账号登录发起的入组没有成员邀请（activation 查不到）：姓名取账号上的，不露成员标识
                  const acc = [...cp.accounts.values()].find((y) => y.tid === t.tid && y.member_slug === j.member_slug);
                  return { id: j.id, member_name: acc?.name ?? t.activations.get(j.activation_id)?.member.name ?? null, aid: acc?.aid ?? null, created_at: j.created_at };
                })
              : [],
            // 只列创始开通码（运营的事）；律所管理员发的成员邀请码只给计数（复核 RA10B-06）
            activation_codes: [...t.activations.values()].filter((r) => r.kind === "founder" && !r.via_account).map((r) => ({ id: r.id, kind: r.kind, status: r.status, created_at: r.created_at, expires_at: r.expires_at, issued_by: cp.issuerKind(r.created_by) })),
            member_invitations: { total: [...t.activations.values()].filter((r) => r.kind === "member" && !r.via_account).length, open: [...t.activations.values()].filter((r) => r.kind === "member" && !r.via_account && r.status === "open").length },
            // 第 74 批（QB-7）：能否“重置开通”（律所根已登记、没有任何管理员账号）；不能时给原因代码
            activation_reset: ((x) => ({ allowed: x === null, reason: x?.code ?? null }))(cp.activationResetProblem(t)),
            usage,
            bill: canMoney ? cp.billRow(t, periodBounds("month", cp.now()).key) : null,
            license: { issued_at: t.license.issued_at, expires_at: t.license.expires_at },
          };
        },
      };
    // ─── V55 D5：一家客户的合同、结算单、返还。写操作都是危险操作（要复核），并记进客户自己的操作记录 ───
    if (method === "GET" && rest === "contract") return { perm: "billing.read", action: "tenant.contract", tid: at, target: none, run: () => ({ ok: true, ...cp.firmBilling.opsView(cp.tenantOf(tid)) }) };
    const firmAudit = (who: StaffWho, action: string, target: string | null, detail?: Record<string, number>) => cp.audit({ tid, actor: { kind: "ops", id: who.operator }, action, target, result: "ok", ...(detail ? { detail } : {}) });
    const fen = (cny: number): number => Math.round(cny * 100);
    /** 这个登记编号已经记过（网络重发）：只记一笔钱，操作记录也只写一条。 */
    const repeated = (t: ReturnType<typeof cp.tenantOf>, rid: unknown): boolean => typeof rid === "string" && ((t.billing?.statements ?? []).some((s) => s.received?.some((e) => e.id === rid)) || (t.billing?.contracts ?? []).some((c) => [...(c.ended?.refunds ?? []), ...(c.ended?.credit_notes ?? [])].some((e) => e.id === rid)));
    if (method === "PUT" && rest === "contract")
      return {
        perm: "billing.manage",
        action: "contract.put",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          if (cp.kindOf(t) !== "team") throw new CpError(409, "contract_team_only", "个人工作室不按合同结算：请先升级为团队");
          const x = cp.firmBilling.putContract(t, b, who.operator);
          firmAudit(who, "contract.put", x.contract.id, { seats: x.contract.seats, seats_added: x.seats_added });
          return { ok: true, ...cp.firmBilling.opsView(t) };
        },
      };
    if (method === "GET" && rest === "contract/end-preview") return { perm: "billing.read", action: "contract.end_preview", tid: at, target: none, run: () => ({ ok: true, ...cp.firmBilling.previewEnd(cp.tenantOf(tid), qs.get("id"), qs.get("on")), subscription_until: cp.tenantOf(tid).subscription_until }) };
    // 提前终止：合同止日改成终止日；缺省一并把服务截到那天（全部席位那天起不能用 AI），这一步另要“终止订阅”的权限
    if (method === "POST" && rest === "contract/end")
      return {
        perm: "billing.manage",
        action: "contract.end",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          const stop = b.stop_service !== false;
          if (stop && !who.perms.includes("tenant.terminate")) throw new CpError(403, "forbidden", "停止服务须有“终止订阅”的权限：可以先只登记合同终止，再请有权限的同事处理");
          const c = cp.firmBilling.endContract(t, b, who.operator);
          const until = `${c.ended!.on}T23:59:59+08:00`;
          if (stop && Date.parse(t.subscription_until) > Date.parse(until)) {
            c.ended!.service_until_was = t.subscription_until;
            t.subscription_until = cp.iso(Date.parse(until));
            cp.issueLicense(t);
          }
          firmAudit(who, "contract.end", c.id, { refund_fen: Math.round(c.ended!.refund_due_cny * 100), seats: c.seats });
          return { ok: true, ...cp.firmBilling.opsView(t) };
        },
      };
    if (method === "POST" && rest === "contract/end-undo")
      return {
        perm: "billing.manage",
        action: "contract.end_undo",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          const had = t.billing?.contracts.find((x) => x.id === b.id)?.ended?.service_until_was ?? null;
          if (had && !who.perms.includes("tenant.terminate")) throw new CpError(403, "forbidden", "恢复服务须有“终止订阅”的权限");
          const x = cp.firmBilling.undoEnd(t, b, who.operator);
          // 终止之后运营又续订或终止过的，以后来的为准，不覆盖
          if (had && t.subscription_until === cp.iso(Date.parse(`${x.was.on}T23:59:59+08:00`))) {
            t.subscription_until = had;
            cp.issueLicense(t);
          }
          firmAudit(who, "contract.end_undo", x.contract.id);
          return { ok: true, ...cp.firmBilling.opsView(t) };
        },
      };
    if (method === "POST" && rest === "contract/refund")
      return {
        perm: "billing.manage",
        action: "contract.refund",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          const again = repeated(t, b.request_id);
          const c = cp.firmBilling.addRefund(t, b, who.operator);
          if (!again) firmAudit(who, "contract.refund", c.id, { amount_fen: fen(c.ended!.refunds.find((x) => x.id === b.request_id)!.amount_cny) });
          return { ok: true, ...cp.firmBilling.opsView(t) };
        },
      };
    // 为退款开的红字发票；登记错的退款与红字发票可以撤掉（留底、写原因）
    if (method === "POST" && rest === "contract/credit-note")
      return {
        perm: "billing.manage",
        action: "contract.credit_note",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          const again = repeated(t, b.request_id);
          const c = cp.firmBilling.addCreditNote(t, b, who.operator);
          if (!again) firmAudit(who, "contract.credit_note", c.id, { amount_fen: fen(c.ended!.credit_notes!.find((x) => x.id === b.request_id)!.amount_cny) });
          return { ok: true, ...cp.firmBilling.opsView(t) };
        },
      };
    if (method === "POST" && rest === "contract/entry-undo")
      return {
        perm: "billing.manage",
        action: "contract.entry_undo",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          const x = cp.firmBilling.undoEndEntry(t, b, who.operator);
          firmAudit(who, "contract.entry_undo", x.contract.id, { amount_fen: fen(x.undone.entry.amount_cny as number) });
          return { ok: true, ...cp.firmBilling.opsView(t) };
        },
      };
    // 作废录错的、或不再续的合同：没出过单才行
    if (method === "POST" && rest === "contract/cancel")
      return {
        perm: "billing.manage",
        action: "contract.cancel",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          firmAudit(who, "contract.cancel", cp.firmBilling.cancelContract(t, b, who.operator).id);
          return { ok: true, ...cp.firmBilling.opsView(t) };
        },
      };
    if (method === "POST" && rest === "contract/upstream")
      return {
        perm: "billing.manage",
        action: "contract.upstream_adjust",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          firmAudit(who, "contract.upstream_adjust", cp.firmBilling.adjustUpstream(t, b, who.operator).id);
          return { ok: true, ...cp.firmBilling.opsView(t) };
        },
      };
    if (method === "POST" && rest === "statements")
      return {
        perm: "billing.manage",
        action: "statement.issue",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          const x = cp.firmBilling.issue(t, b.ref, who.operator);
          firmAudit(who, "statement.issue", x.id, { amount_fen: Math.round(x.amount_cny * 100) });
          return { ok: true, statement: cp.firmBilling.statementOut(t, x) };
        },
      };
    const stq = /^statements\/(stm_[A-Za-z0-9_-]{16})\/(invoice|payment|void|undo|export)$/.exec(rest);
    if (stq && method === "GET" && stq[2] === "export")
      return { perm: "billing.read", action: "statement.export", tid: at, target: () => stq[1]!, run: () => ({ __file: ((t) => cp.statementFile(t, cp.statementOf(t, stq[1]!, true), qs.get("format") ?? "xlsx"))(cp.tenantOf(tid)) }) };
    if (stq && method === "POST" && stq[2] !== "export")
      return {
        perm: "billing.manage",
        action: `statement.${stq[2]}`,
        tid: at,
        target: () => stq[1]!,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          if (stq[2] === "undo") {
            const { statement, undone } = cp.firmBilling.undoEntry(t, stq[1]!, b, who.operator);
            firmAudit(who, "statement.undo", statement.id, { amount_fen: fen(undone.entry.amount_cny as number) });
            return { ok: true, statement: cp.firmBilling.statementOut(t, statement) };
          }
          const again = stq[2] === "payment" && repeated(t, b.request_id);
          const x = cp.firmBilling.act(t, stq[1]!, stq[2] as "invoice" | "payment" | "void", b, who.operator);
          // 操作记录写这一次动的钱：分次收款写这一笔，开票与作废写现在的应收
          if (!again) firmAudit(who, `statement.${stq[2]}`, x.id, { amount_fen: fen(stq[2] === "payment" ? x.received!.find((e) => e.id === b.request_id)!.amount_cny : payableOf(x)) });
          return { ok: true, statement: cp.firmBilling.statementOut(t, x) };
        },
      };
    const rfq = /^refunds\/(rfd_[0-9a-f]{32})\/(approve|reject)$/.exec(rest);
    if (rfq && method === "POST")
      return {
        perm: "billing.manage",
        action: `refund.${rfq[2]}`,
        tid: at,
        target: () => rfq[1]!,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          const x = cp.firmBilling.decideRefund(t, rfq[1]!, rfq[2] as "approve" | "reject", b, who.operator);
          firmAudit(who, `refund.${rfq[2]}`, x.id, { requests: x.request_ids.length });
          return { ok: true, ...cp.firmBilling.opsView(t) };
        },
      };
    if (method === "GET" && rest === "usage") return { perm: "usage.read", action: "tenant.usage", tid: at, target: none, run: () => ({ tid, issued_at: cp.iso(), ...cp.tenantUsage(cp.tenantOf(tid)) }) };
    // 第 75 批（V49，A3 §4.5）：客户详情“成员使用”与上手漏斗；成员姓名要 account.read
    if (method === "GET" && rest === "activity") return { perm: "tenant.read", action: "tenant.activity", tid: at, target: none, run: (_b, who) => ({ tid, ...cp.tenantActivity(cp.tenantOf(tid), who.perms.includes("account.read")) }) };
    // 第 75 批（V49，A3 §3.6；待拍板 6 缺省）：标为内部 / 测试客户——不进活跃、激活、留存统计（计费照常）；复核 + 进这家客户的审计链
    if (method === "PUT" && rest === "internal")
      return {
        perm: "tenant.manage",
        danger: true,
        action: "tenant.internal_set",
        tid: at,
        target: at,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          if (Object.keys(b).join(",") !== "internal" || typeof b.internal !== "boolean") throw new CpError(400, "internal_invalid", "只收一个布尔键 internal");
          const before = t.internal === true;
          if (b.internal) t.internal = true;
          else delete t.internal;
          if (before !== b.internal) cp.audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "tenant.internal_set", target: t.tid, result: "ok", detail: { internal: b.internal ? 1 : 0 } });
          cp.actMemo = null;
          return { ok: true, tid: t.tid, internal: t.internal === true };
        },
      };
    // 第 77 批（D-377）：专业数据库检索的开通与数据源；第 78 批：试用租户缺省开通平台库、prodb 设置允许连接的自有订阅库（北大法宝、威科先行）
    if (method === "GET" && rest === "research") return { perm: "tenant.read", action: "tenant.research_read", tid: at, target: none, run: () => ({ tid, research: cp.researchView(cp.tenantOf(tid)) }) };
    if (method === "PUT" && rest === "research")
      return {
        perm: "tenant.manage",
        danger: true,
        action: "tenant.research_set",
        tid: at,
        target: at,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          const keys = Object.keys(b);
          if (keys.length === 0 || keys.some((k) => k !== "enabled" && k !== "sources" && k !== "prodb" && k !== "office")) throw new CpError(400, "research_invalid", "只收 enabled（布尔）、sources（平台数据源数组）、prodb（允许连接的自有订阅库数组）与 office（通用办公，布尔）");
          if (b.sources !== undefined && b.enabled === undefined) throw new CpError(400, "research_invalid", "改数据源时须同时给 enabled");
          if (b.enabled !== undefined) {
            if (typeof b.enabled !== "boolean") throw new CpError(400, "research_invalid", "enabled 须为布尔");
            const sources0 = b.sources === undefined ? (t.research?.sources ?? ["tianyancha", "yuandian_law"]) : b.sources;
            if (!Array.isArray(sources0) || sources0.length > 2 || sources0.some((x) => x !== "tianyancha" && x !== "yuandian_law"))
              throw new CpError(400, "research_invalid", "sources 只能是 tianyancha、yuandian_law（北大法宝、威科先行是律所自有订阅，用 prodb 设置允许连接）");
            const sources = [...new Set(sources0 as ResearchSource[])];
            if (b.enabled && sources.length === 0) throw new CpError(400, "research_invalid", "开通时至少选一个数据源");
            t.research = { enabled: b.enabled, sources, updated_at: cp.iso(), by: who.operator };
          }
          if (b.prodb !== undefined) {
            if (!Array.isArray(b.prodb) || b.prodb.length > 2 || b.prodb.some((x) => x !== "pkulaw" && x !== "wkinfo")) throw new CpError(400, "research_invalid", "prodb 只能是 pkulaw、wkinfo 的子集");
            t.prodb = { allowed: [...new Set(b.prodb as ("pkulaw" | "wkinfo")[])], updated_at: cp.iso(), by: who.operator };
          }
          if (b.office !== undefined) {
            if (typeof b.office !== "boolean") throw new CpError(400, "research_invalid", "office 须为布尔");
            t.office = { enabled: b.office, updated_at: cp.iso(), by: who.operator };
          }
          const r = cp.researchOf(t);
          const pa = cp.prodbAllowedOf(t);
          cp.audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "tenant.research_set", target: t.tid, result: "ok", detail: { enabled: r.enabled ? 1 : 0, tianyancha: r.sources.includes("tianyancha") ? 1 : 0, yuandian_law: r.sources.includes("yuandian_law") ? 1 : 0, pkulaw: pa.includes("pkulaw") ? 1 : 0, wkinfo: pa.includes("wkinfo") ? 1 : 0, office: cp.officeOf(t).enabled ? 1 : 0 } });
          return { ok: true, tid: t.tid, research: cp.researchView(t) };
        },
      };
    // 第 72 批（控制台 W-3）：运营看这家团队的团队邀请（不含码；码只在发出时给一次）
    if (method === "GET" && rest === "invites") return { perm: "account.read", action: "team.invite_list", tid: at, target: none, run: () => ({ invites: [...(cp.tenantOf(tid).team_invites?.values() ?? [])].sort((x, y) => y.created_at.localeCompare(x.created_at)).map(cp.teamInviteView) }) };
    // 第 71 批（V45，I-5 / B-1）：这家客户的审计记录（运营与律所的操作都在这条链上）；控制台“操作记录”页签用。after = 序号游标，缺省取最近 limit 条
    if (method === "GET" && rest === "audit")
      return {
        perm: "tenant.read",
        action: "tenant.audit",
        tid: at,
        target: none,
        run: (_b, who) => {
          const t = cp.tenantOf(tid);
          const canAcc = who.perms.includes("account.read");
          const head = cp.auditLog.head(tid);
          let limit = Math.min(500, Math.max(1, Number(qs.get("limit") ?? "100") || 100));
          const afterQ = qs.get("after");
          const beforeQ = qs.get("before");
          let from = Math.max(0, head.seq - limit);
          if (afterQ !== null && /^\d{1,9}$/.test(afterQ)) from = Number(afterQ);
          else if (beforeQ !== null && /^\d{1,9}$/.test(beforeQ)) {
            // 往前翻：序号小于 before 的最近 limit 条（控制台“加载更多”）
            const end = Math.max(0, Number(beforeQ) - 1);
            from = Math.max(0, end - limit);
            limit = end - from;
          }
          const raw = limit > 0 ? cp.auditLog.list(tid, from, limit) : [];
          // 第 71 批（第二轮 08 / 第三轮）：操作人与对象给可读名称与类别（kinds），入组申请写成“某某（申请人）”“某某的新电脑 · 入组申请”。
          // 第三轮 S-05：没有 account.read 的人员只拿到“成员”“电脑”这类泛称，设备编号换成 fp:<证书指纹>（与 deviceRow 同口径）
          const labels: Record<string, string> = {};
          const kinds: Record<string, string> = {};
          // 旧席位编号的占用人按整条操作记录认（第二轮 P3-I：原来只看本页，令牌记录不在本页就认不出）；用到再算
          let seatHolders: Map<string, string> | null = null;
          const joinOf = (id: string) => t.joinRequests.get(id) ?? [...t.joinRequests.values()].find((j) => j.activation_id === id || j.device_id === id);
          const nameOfJoin = (j: { member_slug: string; activation_id: string }) => [...cp.accounts.values()].find((y) => y.tid === t.tid && y.member_slug === j.member_slug)?.name ?? t.activations.get(j.activation_id)?.member.name ?? "成员";
          const shown = (id: string): string => {
            if (canAcc) return id;
            const dv = t.devices.get(id);
            if (dv) return `fp:${certFingerprint(dv.cert)}`;
            return joinOf(id)?.device_id === id ? "fp:pending" : id;
          };
          const labelOf = (id: string | null | undefined, asActor: boolean) => {
            if (!id) return;
            const key = shown(id);
            if (labels[key]) return;
            const st = cp.staff.get(id);
            const ac = cp.accounts.get(id);
            const dv = t.devices.get(id);
            const jr = !st && !ac && !dv ? joinOf(id) : undefined;
            if (st) ((labels[key] = `平台人员 · ${st.name}`), (kinds[key] = "staff"));
            else if (ac) ((labels[key] = canAcc ? `${ac.name}（${ac.email}）` : "成员"), (kinds[key] = "account"));
            else if (dv) ((labels[key] = canAcc ? `${dv.name ?? "电脑"} · ${cp.accountOfMember(t.tid, dv.cert.memberId)?.name ?? "成员"}` : "电脑"), (kinds[key] = "device"));
            else if (jr) {
              const nm = canAcc ? nameOfJoin(jr) : null;
              labels[key] = asActor ? (nm ? `${nm}（申请人）` : "申请人") : nm ? `${nm}的新电脑 · 入组申请` : "新电脑 · 入组申请";
              kinds[key] = "join";
            } else if (id.startsWith("seat_")) {
              // 第 76 批（C-1，R48/12d §4）：席位、团队邀请、开通码也给可读名（原先控制台只写“席位”或原样编号）；没有 account.read 只给泛称。
              // 控制台评分第一轮 P2-1：每次分配都换新编号，席位表只留每人当前那一个——旧编号按这条链上占用人自己的记录认（seatHolders），
              // 不在用的标“（已释放）”；编号从不复用，不会写成后来的人
              ((labels[key] = cp.seatLabel(t, id, canAcc, () => (seatHolders ??= cp.seatHoldersOf(t)))), (kinds[key] = "seat"));
            } else if (t.team_invites?.has(id)) {
              ((labels[key] = canAcc ? `${t.team_invites.get(id)!.name}（团队邀请）` : "团队邀请"), (kinds[key] = "invite"));
            } else if (t.activations.has(id)) {
              const nm = canAcc ? t.activations.get(id)!.member.name : null;
              ((labels[key] = nm ? `${nm}（开通码）` : "开通码"), (kinds[key] = "activation"));
            }
          };
          const records = raw.map((r) => {
            labelOf(r.actor?.id, true);
            labelOf(r.target, false);
            return canAcc ? r : { ...r, actor: r.actor ? { ...r.actor, id: shown(r.actor.id) } : r.actor, target: r.target ? shown(r.target) : r.target };
          });
          return { tid, head, records, labels, kinds, from };
        },
      };
    if (method !== "POST") return null;
    // ─── 第 72 批（契约 §8）：运营手动分配席位、代办升级团队、代发团队邀请 ───
    const sa = /^seats\/(acc_[A-Za-z0-9_-]{16})\/assign$/.exec(rest);
    if (sa)
      return {
        perm: "device.revoke",
        action: "seat.assign",
        tid: at,
        target: () => sa[1]!,
        run: (_b, who) => {
          const t = cp.tenantOf(tid);
          const x = cp.requireMemberOf(t, sa[1]!);
          const rec = cp.assignSeat(t, x);
          cp.audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "seat.assign", target: rec.sid, result: "ok" });
          return { ok: true, seat: { sid: rec.sid, assigned_at: rec.assigned_at }, account: cp.accountRow(x) };
        },
      };
    if (rest === "upgrade-team")
      return {
        perm: "tenant.manage",
        danger: true,
        action: "workspace.upgrade_team",
        tid: at,
        target: at,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          const detail = cp.upgradeTeam(t, b.name);
          cp.audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "workspace.upgrade_team", target: t.tid, result: "ok", detail });
          return { ok: true, tenant: cp.tenantRow(t) };
        },
      };
    // ─── 第 72 批（控制台 W-3，D-306 第 2 条）：运营代团队管理员改角色、移出成员、撤回团队邀请（与本所同一逻辑与约束；审计 actor=ops） ───
    const om = /^members\/(acc_[A-Za-z0-9_-]{16})\/(role|remove)$/.exec(rest);
    if (om)
      return {
        perm: "account.manage",
        // 产品评分：改角色（含提为管理员）同样是改客户团队结构的危险操作——须复核
        danger: true,
        action: om[2] === "remove" ? "team.member_remove" : "account.role",
        tid: at,
        target: () => om[1]!,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          if (cp.kindOf(t) !== "team") throw new CpError(409, "team_only", "个人工作室没有团队成员可管理");
          const x = cp.requireMemberOf(t, om[1]!);
          if (om[2] === "remove") {
            if (cp.lastAdmin(t, x)) throw new CpError(409, "last_admin", "这是本团队最后一名有效管理员，不能移出");
            // 第 74 批（D-316）：与本所管理员移出同一口径（运营代办同样要 waive_handover，审计 actor=ops）
            const ho = cp.handoverGate(x, b);
            const { studio, ...r } = cp.removeMember(t, x, "team_removed");
            if (studio) cp.audit({ ...cp.exitStudioEntry(studio), result: "ok" });
            cp.audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "team.member_remove", target: x.aid, result: "ok", detail: { seat_released: r.seat_released, invites_revoked: r.invites_revoked, ...cp.handoverAudit(ho) } });
            const waived = cp.handoverWaivedEntry(t, { kind: "ops", id: who.operator }, x, ho);
            if (waived) cp.audit({ ...waived, result: "ok" });
            return { ok: true, ...r, handover: ho.report, account: cp.accountRow(x) };
          }
          const role = b.role;
          if (role !== "admin" && role !== "partner" && role !== "lawyer" && role !== "assistant") throw new CpError(400, "role_invalid", "角色须为 admin / partner / lawyer / assistant");
          // 第 74 批（SR3-P1-2）：已停用的最后一个管理员账号同样不能降级
          const blocked = cp.demoteBlocked(t, x, role);
          if (blocked) throw blocked;
          const invRevoked = x.role === "admin" && role !== "admin" ? cp.revokeInvitesBy(t, x) : 0;
          // 第 76 批：角色真的变了 → 他“账号新电脑”的待批准申请作废（申请里是旧角色；本人再登录按新角色申请）
          const joinsVoided = x.role !== role ? cp.voidAccountJoins(t, x, "role_changed") : 0;
          cp.audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "account.role", target: x.aid, result: "ok", detail: { admin: role === "admin" ? 1 : 0, invites_revoked: invRevoked, joins_voided: joinsVoided } });
          x.role = role;
          cp.feedVersion += 1;
          return { ok: true, account: cp.accountRow(x) };
        },
      };
    const oir = /^invites\/(tiv_[A-Za-z0-9_-]{16})\/revoke$/.exec(rest);
    if (oir)
      return {
        perm: "account.manage",
        action: "team.invite_revoke",
        tid: at,
        target: () => oir[1]!,
        run: (_b, who) => {
          const t = cp.tenantOf(tid);
          const r = t.team_invites?.get(oir[1]!);
          if (!r) throw new CpError(404, "invite_unknown", "没有这份邀请");
          if (cp.inviteStatusOf(r) !== "open") throw new CpError(409, "invite_not_open", "这份邀请已被接受、撤销或已过期");
          r.status = "revoked";
          cp.audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "team.invite_revoke", target: r.id, result: "ok" });
          return { ok: true, invite: cp.teamInviteView(r) };
        },
      };
    if (rest === "invites")
      return {
        perm: "account.manage",
        action: "team.invite_create",
        tid: at,
        target: none,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          const r = cp.createTeamInvite(t, b, `staff:${who.operator}`);
          cp.audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "team.invite_create", target: r.invite.id, result: "ok" });
          return { ok: true, ...r };
        },
      };
    if (rest === "activation-codes")
      return {
        perm: "activation.issue",
        action: "activation.issue",
        tid: at,
        target: none,
        run: (b) => {
          const slug = b.slug ?? b.member_slug ?? "admin";
          if (typeof slug !== "string") throw new CpError(400, "member_slug_invalid", "成员标识只允许小写字母、数字、下划线与连字符");
          if (b.name !== undefined && typeof b.name !== "string") throw new CpError(400, "member_name_invalid", "成员姓名须为 1–40 个字符");
          const ttlHours = b.ttl_hours === undefined ? undefined : cp.intIn(b.ttl_hours, 1, 14 * 24, "ttl_invalid", "有效小时数");
          cp.tenantOf(tid);
          return { ok: true, ...cp.ops.issueActivationCode(tid, { member: { slug, ...(typeof b.name === "string" ? { name: b.name } : {}) }, ...(ttlHours !== undefined ? { ttlHours } : {}) }) };
        },
      };
    const ac = /^activation-codes\/(act_[A-Za-z0-9_-]{16})\/revoke$/.exec(rest);
    if (ac)
      return {
        perm: "activation.issue",
        action: "activation.revoke",
        tid: at,
        target: () => ac[1]!,
        run: () => {
          // 运营只作废创始开通码；律所管理员发的成员邀请码是律所自己的事（复核 RA10B-06）
          if (cp.tenantOf(tid).activations.get(ac[1]!)?.kind !== "founder") throw new CpError(404, "activation_unknown", "没有这个开通码");
          cp.ops.revokeActivationCode(tid, ac[1]!);
          return { ok: true };
        },
      };
    // 第 74 批（QB-7）：重置开通（卡死律所的恢复出路）——客户运营做（要复核），新的创始开通码仍由开通专员发：两人各做一半，职责分离不变
    if (rest === "activation-reset")
      return {
        perm: "tenant.manage",
        danger: true,
        action: "tenant.activation_reset",
        tid: at,
        target: at,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          if (b.confirm !== t.tid) throw new CpError(400, "confirm_mismatch", "请再输入一次这家客户的编号以确认");
          const why = cp.activationResetProblem(t);
          if (why) throw new CpError(409, why.code, why.message);
          const n = cp.resetActivation(t, who.operator);
          cp.audit({ tid: t.tid, actor: { kind: "ops", id: who.operator }, action: "tenant.activation_reset", target: t.tid, result: "ok", detail: n });
          return { ok: true, ...n, tenant: cp.tenantRow(t) };
        },
      };
    if (rest === "renew") return { perm: "tenant.manage", action: "license.renew", tid: at, target: none, run: (b) => ({ ok: true, license: cp.ops.renewLicense(tid, cp.intIn(b.days, 1, 3650, "days_invalid", "续订天数")) }) };
    if (rest === "terminate")
      return {
        perm: "tenant.terminate",
        action: "license.terminate",
        tid: at,
        target: none,
        run: () => {
          const license = cp.ops.terminateLicense(tid);
          // 第 74 批（控制台评审 R4）：终止订阅时一并作废还没用过的创始开通码（每张记一条“作废开通码”审计），免得终止后码仍“待使用”
          const open = [...cp.tenantOf(tid).activations.values()].filter((r) => r.kind === "founder" && !r.via_account && (r.status === "open" || r.status === "claimed"));
          for (const r of open) cp.ops.revokeActivationCode(tid, r.id);
          return { ok: true, license, activation_codes_revoked: open.length };
        },
      };
    if (rest === "points") return { perm: "quota.manage", action: "quota.grant", tid: at, target: none, run: () => { throw new CpError(410, "points_removed", "已取消点数：请用加量包（按套餐额度的百分比）"); } };
    if (rest === "boost") return { perm: "quota.manage", action: "quota.boost", tid: at, target: none, run: (b) => { cp.ops.boostQuota(tid, b.pct as number); return { ok: true, tenant: cp.tenantRow(cp.tenantOf(tid)) }; } };
    if (rest === "accounts-required")
      return {
        perm: "tenant.manage",
        action: "accounts.policy",
        tid: at,
        target: none,
        run: (b) => {
          if (typeof b.required !== "boolean") throw new CpError(400, "accounts_required_invalid", "required 须为 true 或 false");
          cp.ops.setAccountsRequired(tid, b.required);
          return { ok: true, tenant: cp.tenantRow(cp.tenantOf(tid)) };
        },
      };
    if (rest === "plan")
      return {
        perm: "tenant.manage",
        action: "plan.change",
        tid: at,
        target: none,
        run: (b) => {
          if (b.plan === undefined && b.seats === undefined) throw new CpError(400, "plan_invalid", "须给出套餐 plan 或席位数 seats");
          if (b.plan !== undefined && typeof b.plan !== "string") throw new CpError(400, "plan_unknown", "套餐不在目录里");
          const seats = b.seats === undefined ? undefined : cp.intIn(b.seats, 1, 10_000, "seats_invalid", "席位数");
          cp.ops.setPlan(tid, { ...(typeof b.plan === "string" ? { plan: b.plan } : {}), ...(seats !== undefined ? { seats } : {}) });
          // 第 56 批：套餐或席位变了，本期总额度随之变——在途租约按新约束重新领
          revokeLeases(cp.tenantOf(tid).quota, cp.now());
          return { ok: true, tenant: cp.tenantRow(cp.tenantOf(tid)) };
        },
      };
    // 第 74 批（验收 B QB-6）：运营取消自己代设的上限——上限是平台（运营 / 旧运营脚本）设的才可取消；律所自己设的仍须律所管理员放宽。危险操作（复核），审计记“设上限（不设上限）”
    if (rest === "cap/clear")
      return {
        perm: "quota.cap",
        danger: true,
        action: "quota.cap_set",
        tid: at,
        target: none,
        run: () => {
          const q = cp.tenantOf(tid).quota;
          if (q.cap_pct === null) return { ok: true, cap_pct: null, unchanged: true };
          const by = q.cap_set_by;
          if (!(by === null || by === "ops" || isStaffId(by) || /^op_[0-9]+$/.test(by))) throw new CpError(409, "cap_set_by_firm", "这条上限是律所自己设的：取消或调高须由律所管理员操作");
          cp.ops.setQuotaCap(tid, null);
          return { ok: true, cap_pct: null };
        },
      };
    if (rest === "cap")
      return {
        perm: "quota.cap",
        action: "quota.cap_set",
        tid: at,
        target: none,
        run: (b) => {
          if (!("cap_pct" in b)) throw new CpError(400, "cap_invalid", "须给出 cap_pct（1–100 的百分比，或 null 表示不设上限）");
          // 运营代设上限只能调低（复核 RA10A-17）：调高或取消律所已设的上限是放宽律所的管控，须律所管理员自己在客户端操作
          const cur = cp.tenantOf(tid).quota.cap_pct;
          if (cur !== null && (b.cap_pct === null || (typeof b.cap_pct === "number" && b.cap_pct > cur))) throw new CpError(409, "cap_raise_by_firm_only", "调高或取消上限须由律所管理员操作");
          cp.ops.setQuotaCap(tid, b.cap_pct as number | null);
          return { ok: true };
        },
      };
    const dv = /^devices\/([^/]{1,200})\/revoke$/.exec(rest);
    if (dv)
      return {
        perm: "device.revoke",
        action: "device.revoke",
        tid: at,
        target: () => dv[1]!,
        run: (b, who) => {
          const t = cp.tenantOf(tid);
          // 第 71 批（V45，B-5）：没有账号的成员，设备行只给证书指纹 fp:<指纹>（复核 RA10B-05）——按指纹找回真实编号再吊销（原先直接 400 编号不合法）
          let id = dv[1]!;
          try {
            id = decodeURIComponent(id);
          } catch {
            /* 原样 */
          }
          if (id.startsWith("fp:")) {
            const hit = [...t.devices.values()].find((d) => `fp:${certFingerprint(d.cert)}` === id);
            if (!hit) throw new CpError(404, "device_unknown", "没有这台电脑");
            id = hit.cert.deviceId;
          }
          cp.ops.revokeDevice(tid, id, { ...(b.cert !== undefined ? { cert: b.cert } : {}), by: who.operator });
          cp.revokeSessions((x) => x.device_id === id && cp.accounts.get(x.aid)?.tid === tid, "device_revoked");
          return { ok: true, directory_version: t.directoryVersion };
        },
      };
    const st = /^seats\/([^/]{1,200})\/revoke$/.exec(rest);
    if (st) {
      let uid = "";
      try {
        uid = decodeURIComponent(st[1]!);
      } catch {
        uid = "";
      }
      // 第 71 批（V45，I-6 / B-4）：也认席位编号——没有账号的成员不外露成员编号，控制台只拿得到席位编号
      if (uid && !cp.tenants.get(tid)?.seatsByUser.has(uid)) uid = [...(cp.tenants.get(tid)?.seatsByUser.values() ?? [])].find((x) => x.sid === uid)?.uid ?? uid;
      return {
        perm: "device.revoke",
        action: "seat.revoke",
        tid: at,
        // 内部访问审计记席位编号（复核 RA10B-18；成员编号不记）
        target: () => cp.tenants.get(tid)?.seatsByUser.get(uid)?.sid ?? null,
        run: () => {
          const t = cp.tenantOf(tid);
          if (!uid) throw new CpError(400, "seat_invalid", "成员编号不合法");
          if (!t.seatsByUser.has(uid)) throw new CpError(404, "seat_unknown", "成员没有席位");
          cp.ops.revokeSeat(tid, uid);
          return { ok: true, directory_version: t.directoryVersion };
        },
      };
    }
    return null;
  };
  return { opsSpecRest };
}

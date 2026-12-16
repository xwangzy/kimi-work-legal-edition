/**
 * 网页“我的”与“本所”接口 /v1/member/*、/v1/firm/*。
 */
import { type AccountRecord, GUIDE_STEP_KEYS, type GuideStepKey, MAX_DEVICES_PER_ACCOUNT, type SessionRecord, locked, newId, sessionLive } from "../accounts.ts";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { type UsageRow, dayOf, usedIn } from "../usage-ledger.ts";
import { certIssuerOf } from "@zr-legal/firm-trust";
import { compareVersion, isStaffId } from "../staff.ts";
import { contractOfMonth, refundedIn } from "../contracts.ts";
import { memberLimitOf, setCap as quotaSetCap, quotaView, ratio, revokeLeases, seatUnits, totalsOf } from "../quota.ts";
import { periodBounds, unitOut } from "../billing.ts";
import { CpError, DAY_MS, ROSTER_COLLATOR } from "../model.ts";
import type { CpContext } from "./context.ts";

export function createMemberRoutes(cp: CpContext) {
  const memberRoute = async (req: IncomingMessage, res: ServerResponse, method: string, _path: string, p: string, url: URL, raw: string): Promise<void> => {
    let me: { s: SessionRecord; a: AccountRecord };
    try {
      me = cp.sessionOf(req, true)!;
    } catch (e) {
      return cp.authErr(e);
    }
    const a = me.a;
    // V55 G0①：团队管理员的网页登录没过第二因素之前，什么都做不了；本所管理接口另核桌面会话绑没绑电脑
    if (p.startsWith("/v1/firm/") || p.startsWith("/v1/team/invites")) cp.gateFirmAdmin(me.s, a, method !== "GET");
    else cp.denyRestricted(cp.memberRestriction(me.s, a));
    const t = cp.tenantOf(a.tid);
    const { q, ctx } = cp.qOf(t);
    const unit = ctx.plan.quota_unit;
    // ─── 第 72 批（契约 §4）：账号级上手状态（挂在主账号上；只置不清） ───
    if (method === "POST" && p === "/v1/me/onboarding") {
      const b = cp.parseJson(raw);
      if ((b.completed !== undefined && b.completed !== true) || (b.dismissed !== undefined && b.dismissed !== true) || (b.tour_seen !== undefined && b.tour_seen !== true)) throw new CpError(400, "onboarding_invalid", "只能标记 completed / dismissed / tour_seen: true，或给 steps");
      // 第 75 批（复评 P1-4）：steps 只收五步的键（只置不清）；别的内容一概不收
      if (b.steps !== undefined && (!Array.isArray(b.steps) || b.steps.length > GUIDE_STEP_KEYS.length || !b.steps.every((k: unknown) => typeof k === "string" && (GUIDE_STEP_KEYS as readonly string[]).includes(k)))) throw new CpError(400, "onboarding_invalid", "steps 只能是 matter / material / method / task / deliver");
      const pr = cp.primaryOf(a);
      const g = { ...(pr.onboarding ?? {}), steps: { ...(pr.onboarding?.steps ?? {}) } };
      if (b.completed === true && !g.completed_at) g.completed_at = cp.iso();
      if (b.dismissed === true && !g.dismissed_at) g.dismissed_at = cp.iso();
      if (b.tour_seen === true && !g.tour_seen_at) g.tour_seen_at = cp.iso();
      for (const k of (b.steps ?? []) as GuideStepKey[]) if (!g.steps[k]) g.steps[k] = cp.iso();
      if (Object.keys(g.steps).length === 0) delete (g as { steps?: unknown }).steps;
      pr.onboarding = g;
      return cp.send(res, 200, { ok: true, onboarding: cp.guideOf(a) });
    }
    // ─── 第 72 批（契约 §3.1）：个人工作室就地升级为团队（会话；唯一成员；不可逆） ───
    if (method === "POST" && p === "/v1/workspace/upgrade") {
      const b = cp.parseJson(raw);
      const detail = cp.upgradeTeam(t, b.name);
      cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "workspace.upgrade_team", target: t.tid, detail }, written: false });
      return cp.send(res, 200, { ok: true, workspace: cp.workspaceOf(a) });
    }
    // ─── 第 72 批（契约 §3.2）：团队邀请（会话：当前工作空间是团队且本人是管理员；不再要求律所根电脑） ───
    if (p === "/v1/team/invites" || p.startsWith("/v1/team/invites/")) {
      if (cp.kindOf(t) !== "team") throw new CpError(409, "upgrade_required", "个人工作室要先升级为团队，才能邀请同事");
      if (a.role !== "admin") throw new CpError(403, "firm_role_required", "只有团队管理员可以管理邀请");
      if (method === "POST" && p === "/v1/team/invites") {
        const r = cp.createTeamInvite(t, cp.parseJson(raw), `account:${a.aid}`);
        cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "team.invite_create", target: r.invite.id }, written: false });
        return cp.send(res, 200, { ok: true, ...r });
      }
      if (method === "GET" && p === "/v1/team/invites") return cp.send(res, 200, { invites: [...(t.team_invites?.values() ?? [])].sort((x, y) => y.created_at.localeCompare(x.created_at)).map(cp.teamInviteView) });
      const ir = /^\/v1\/team\/invites\/(tiv_[A-Za-z0-9_-]{16})\/revoke$/.exec(p);
      if (method === "POST" && ir) {
        const r = t.team_invites?.get(ir[1]!);
        if (!r) throw new CpError(404, "invite_unknown", "没有这份邀请");
        if (cp.inviteStatusOf(r) !== "open") throw new CpError(409, "invite_not_open", "这份邀请已被接受、撤销或已过期");
        r.status = "revoked";
        cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "team.invite_revoke", target: r.id }, written: false });
        return cp.send(res, 200, { ok: true, invite: cp.teamInviteView(r) });
      }
      throw new CpError(404, "not_found", "没有这条路由");
    }
    // ─── 第 73 批（契约 1.1，D-308）：团队名单（团队里每位成员都可读）——本人会话 + 这台电脑的设备签名（与 /v1/quota 同一口径，由内核经出站闸门调用）。
    // 只给成员标识、姓名、角色与状态：不含邮箱、手机号、账号编号（aid）与设备；含已移出 / 已退出 / 已停用的人（status 标明），
    // 律师电脑据此把事项成员标“已离开团队”。被移出 / 停用的人会话已撤，上面 sessionOf 即 401（同现有口径）。
    // 第 73 批验收（P2）：每人另给 seat（此刻是否占有席位，只是是 / 否；不给席位编号与额度）——没有席位的成员领不到中继凭据、同步永远失败，
    // 负责人据此看出是谁、为什么（请管理员分配席位）
    if (method === "GET" && p === "/v1/team/roster") {
      if (cp.kindOf(t) !== "team") throw new CpError(403, "team_only", "个人工作空间没有团队名单");
      const { t: dt, dev } = await cp.authDevice(req, _path, raw);
      if (dt.tid !== t.tid || cp.uidOfAccount(a) !== dev.cert.memberId) throw new CpError(403, "session_member_mismatch", "登录的账号不是这台电脑上的成员：请用本机成员的账号重新登录");
      // 会话须是客户端会话，且已绑的是这台电脑（还没绑设备的客户端会话照样可读：只读、不在这里绑）
      if (me.s.kind !== "desktop" || (me.s.device_id !== null && me.s.device_id !== dev.cert.deviceId)) throw new CpError(401, "session_invalid", "登录已失效，请重新登录");
      const members = [...cp.accounts.values()]
        .filter((x) => x.tid === t.tid)
        .map((x) => ({ member_slug: x.member_slug, name: x.name, role: x.role, status: cp.rosterStatusOf(x), seat: ((s0) => !!s0 && !s0.revoked_at)(t.seatsByUser.get(cp.uidOfAccount(x))) }))
        .sort((x, y) => ROSTER_COLLATOR.compare(x.name, y.name) || (x.member_slug < y.member_slug ? -1 : x.member_slug > y.member_slug ? 1 : 0));
      return cp.send(res, 200, { ok: true, tid: t.tid, members });
    }
    // ─── 第 72 批（契约 §3.3）：已注册的人接受团队邀请——为同一个人建关联账号（团队成员身份），应答 = 切换应答 ───
    if (method === "POST" && p === "/v1/teams/join") {
      const b = cp.parseJson(raw);
      cp.minVersionGate(b.client);
      const person = cp.primaryOf(a);
      const { t: tt, r } = cp.findTeamInvite(cp.sourceOf(req), b.code, true, person.phone?.masked ?? null);
      const prior = cp.workspacesOf(person).find((x) => x.tid === tt.tid);
      // FX3：本人退出（或被团队移出）后重新受邀——由本人接受即恢复原来的成员身份（成员编号、电脑与资料接得上）；角色按这份邀请。
      // 平台停用的、团队停用的、在用的照旧 409 already_member（停用的由管理员启用）
      if (prior && prior.status === "disabled" && prior.disabled_by === "team" && (prior.disabled_kind === "left" || prior.disabled_kind === "removed")) {
        // 第 74 批（SR3-P1-2）：按邀请回到团队同样不能让最后一个管理员账号变成别的角色（纵深防御：正常情况下发不出这样的邀请）
        if (r.role !== "admin" && cp.lastAdminAccount(tt, prior)) throw new CpError(409, "last_admin", "你是这个团队最后一个管理员账号，不能按这份邀请改为其他角色：请联系中软客服");
        const at0 = cp.iso();
        const was = prior.disabled_kind;
        Object.assign(prior, { status: "active", disabled_by: null, disabled_kind: null, disabled_reason: null, role: r.role });
        Object.assign(r, { status: "accepted", accepted_by: prior.aid, accepted_at: at0 });
        cp.feedVersion += 1;
        const out0 = cp.enterWorkspace(req, prior, me.s.kind, null, b.client, me.s);
        cp.auditCtx.set(res, { entry: { tid: tt.tid, actor: { kind: "account", id: person.aid }, action: "team.invite_accept", target: r.id, detail: { rejoined: 1, was_left: was === "left" ? 1 : 0 } }, written: false });
        return cp.send(res, 200, out0);
      }
      if (prior) throw new CpError(409, "already_member", "你已经是这个团队的成员：在工作空间里切换过去即可");
      const at = cp.iso();
      const x: AccountRecord = { aid: newId("acc"), email: null, name: r.name, status: "active", disabled_reason: null, tid: tt.tid, member_slug: cp.newMemberSlug(tt, null), role: r.role, pw: null, pw_changed_at: null, created_at: at, created_via: "team_invite", last_login_at: null, failed: { count: 0, first_at: null, locked_until: null }, device_limit: null, quota_limit: null, person: person.aid };
      cp.accounts.set(x.aid, x);
      cp.indexAccount(x);
      Object.assign(r, { status: "accepted", accepted_by: x.aid, accepted_at: at });
      const out = cp.enterWorkspace(req, x, me.s.kind, null, b.client, me.s);
      cp.auditCtx.set(res, { entry: { tid: tt.tid, actor: { kind: "account", id: person.aid }, action: "team.invite_accept", target: r.id }, written: false });
      return cp.send(res, 200, out);
    }
    // ─── 第 72 批（契约 §3.4）：成员自己退出团队（非唯一管理员）→ 同“移出”；应答切回主账号或另一工作空间 ───
    if (method === "POST" && p === "/v1/teams/leave") {
      const b = cp.parseJson(raw);
      if (cp.kindOf(t) !== "team") throw new CpError(403, "team_only", "个人工作室不能退出");
      if (cp.lastAdmin(t, a)) throw new CpError(409, "last_admin", "你是这个团队最后一名管理员，不能退出：请先把管理员交给另一位成员");
      const person = cp.primaryOf(a);
      const next = cp.workspacesOf(person).find((x) => x.aid !== a.aid && x.status === "active" && cp.tenants.has(x.tid));
      // 第 74 批（D-317）：没有别的工作空间不再 409——退出时为他开个人工作室、切到那里（平台停用这个人时照旧不能）
      if (!next && cp.personBlocked(a)) throw new CpError(409, "no_other_workspace", "这是你唯一的工作空间，不能退出：请联系团队管理员");
      const kind = me.s.kind;
      const { studio, ...r } = cp.removeMember(t, a, "team_left");
      const to = next ?? studio;
      if (!to) throw new CpError(409, "no_other_workspace", "这是你唯一的工作空间，不能退出：请联系团队管理员");
      const out = cp.enterWorkspace(req, to, kind, null, b.client, me.s);
      cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "team.leave", target: a.aid, detail: { seat_released: r.seat_released, invites_revoked: r.invites_revoked } }, written: false, ...(studio ? { extra: [cp.exitStudioEntry(studio)] } : {}) });
      return cp.send(res, 200, out);
    }
    // ─── 第 74 批（D-316）：本人电脑上报交接计数——只有两个计数（唯一负责人的进行中团队共享事项数、管同步的事项数），不收标题、编号、成员；
    // 会话 + 这台电脑的设备签名（与 /v1/team/roster 同一口径，由内核经出站闸门调用）。只存每人最近一次的计数与时刻，不写审计（例行上报）
    if (method === "POST" && p === "/v1/me/offboarding") {
      if (cp.kindOf(t) !== "team") throw new CpError(403, "team_only", "个人工作空间没有团队共享事项");
      const { t: dt, dev } = await cp.authDevice(req, _path, raw);
      if (dt.tid !== t.tid || cp.uidOfAccount(a) !== dev.cert.memberId) throw new CpError(403, "session_member_mismatch", "登录的账号不是这台电脑上的成员：请用本机成员的账号重新登录");
      if (me.s.kind !== "desktop" || (me.s.device_id !== null && me.s.device_id !== dev.cert.deviceId)) throw new CpError(401, "session_invalid", "登录已失效，请重新登录");
      const b = cp.parseJson(raw);
      if (Object.keys(b).sort().join(",") !== "controller_matters,sole_owner_matters") throw new CpError(400, "handover_invalid", "只收两个计数：sole_owner_matters 与 controller_matters");
      const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 100_000;
      if (!count(b.sole_owner_matters) || !count(b.controller_matters)) throw new CpError(400, "handover_invalid", "计数须为 0～100000 的整数");
      a.handover = { sole_owner_matters: b.sole_owner_matters, controller_matters: b.controller_matters, reported_at: cp.iso() };
      return cp.send(res, 200, { ok: true, handover: cp.handoverOf(a) });
    }
    if (method === "GET" && p === "/v1/me/usage") {
      const uid = cp.uidOfAccount(a);
      const agg = cp.book.member(t.tid, uid, q.period_from, q.period_to);
      const ml = memberLimitOf(ctx, uid, q);
      const denom = ml.limit ?? seatUnits(ctx);
      const u = Math.max(0, usedIn(unit, agg) - refundedIn(t.billing, unit, q.period_key, uid));
      const view = quotaView(q, ctx, { detail: false, uid, sid: null, memberName: () => null });
      const pb = periodBounds(ctx.plan.period, cp.now());
      const models = [...cp.book.memberModels(t.tid, uid, q.period_from, q.period_to)];
      const allTok = models.reduce((n, [, x]) => n + x.tokens_in + x.tokens_out, 0);
      return cp.send(res, 200, {
        period: { key: q.period_key, start: pb.start, resets_at: pb.resets_at },
        unit,
        own: { used_ratio: ratio(u, denom), used: unitOut(unit, u), total: unitOut(unit, denom), denominator: ml.limit !== null ? ml.source : "seat_quota", enforced: ml.limit !== null, requests: agg.requests, value_cny: agg.requests && agg.unpriced && !agg.value_micro ? null : cp.cny(agg.value_micro), estimated_share: agg.requests ? Math.round((agg.estimated / agg.requests) * 1000) / 1000 : 0 },
        firm: { used_ratio: view.firm.used_ratio, remaining_ratio: view.firm.remaining_ratio, paused: view.firm.paused, cap_pct: view.firm.cap_pct },
        burst: view.burst ? { hours: view.burst.hours, used_ratio: view.burst.used_ratio, resets_at: view.burst.resets_at } : null,
        daily: cp.lastDays(cp.daysOf(url)).map((day) => ({ day, ...cp.aggOut(cp.book.member(t.tid, uid, day, day)) })),
        by_model: models.map(([alias, x]) => ({ alias, label: cp.modelLabel(alias), tokens: x.tokens_in + x.tokens_out, requests: x.requests, share: ratio(x.tokens_in + x.tokens_out, allTok) })).sort((x, y) => y.tokens - x.tokens),
      });
    }
    // ─── V55：通知与“这不是我的电脑”（网页；桌面走设备签名的同名接口） ───
    if (method === "GET" && p === "/v1/me/notices") {
      cp.gov.sweep(t);
      return cp.send(res, 200, { ok: true, ...cp.gov.noticesFor(t, cp.uidOfAccount(a)) });
    }
    const mn = /^\/v1\/me\/notices\/(ntc_[A-Za-z0-9_-]{16})\/read$/.exec(p);
    if (method === "POST" && mn) {
      cp.gov.readNotice(t, cp.uidOfAccount(a), mn[1]!);
      return cp.send(res, 200, { ok: true });
    }
    const mdr = /^\/v1\/me\/devices\/([A-Za-z0-9_-]{1,128})\/receipt$/.exec(p);
    if (method === "POST" && mdr) {
      const d = cp.requireDeviceOf(t, a, mdr[1]!);
      // 否认会移除这台电脑：打开了“新电脑先确认”的，与移除电脑同一条规矩，只能在已登录的电脑上做
      if (a.new_device_confirm && cp.parseJson(raw).answer === "not_mine" && !(me.s.kind === "desktop" && me.s.device_id !== null && (await cp.optionalDevice(req, _path, raw))?.cert.deviceId === me.s.device_id)) throw new CpError(403, "confirm_on_device_required", "这个账号打开了“新电脑先确认”：请在已登录的电脑上操作");
      if (me.s.device_id === d.cert.deviceId) throw new CpError(409, "receipt_same_device", "不能在这台电脑上否认它自己：请在你的另一台电脑或网页上操作");
      const r = cp.gov.receipt(t, cp.uidOfAccount(a), `account:${a.aid}`, d.cert.deviceId, cp.parseJson(raw).answer);
      if (r.first) cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "device.receipt", target: d.cert.deviceId, detail: { not_mine: r.answer === "not_mine" ? 1 : 0 } }, written: false });
      if (r.answer === "not_mine" && r.first && !d.revoked_at) cp.revokeDeviceFully(t, d.cert.deviceId, `account:${a.aid}`);
      return cp.send(res, 200, { ok: true, device_id: d.cert.deviceId, answer: r.answer, revoked: !!t.devices.get(d.cert.deviceId)?.revoked_at });
    }
    if (!p.startsWith("/v1/firm/")) throw new CpError(404, "not_found", "没有这条路由");
    const write = method !== "GET";
    if (await cp.governanceFirmRoute(req, res, method, p, url, raw, t, me.s, a)) return;
    if (!(a.role === "admin" || (a.role === "partner" && !write))) throw new CpError(403, "firm_role_required", write ? "只有本所管理员可以做这项操作" : "只有本所管理员和合伙人可以查看本所管理信息");
    // 第 72 批（契约 §3.4，A3 R1）：个人空间不开放团队写接口（包括给自己放宽电脑上限）
    if (write && cp.kindOf(t) === "personal") throw new CpError(403, "team_only", "个人工作室没有团队管理功能：升级为团队后可用");
    const tAcc = [...cp.accounts.values()].filter((x) => x.tid === t.tid).sort((x, y) => x.created_at.localeCompare(y.created_at));
    const tot = totalsOf(q, ctx);
    const mark = (action: string, target: string | null, detail?: Record<string, number>) => cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action, target, ...(detail ? { detail } : {}) }, written: false });
    const memberRow = (x: AccountRecord) => {
      const ag = cp.book.member(t.tid, cp.uidOfAccount(x), q.period_from, q.period_to);
      const u = usedIn(unit, ag);
      return {
        aid: x.aid,
        // 安全审查 P2-4：团队管理员 / 合伙人只看打码邮箱（这个人的主账号邮箱属于个人身份信息）
        email: cp.maskEmail(cp.emailOf(x)),
        name: x.name,
        role: x.role,
        status: x.status,
        disabled_reason: x.disabled_reason,
        // 第 72 批（契约 §3.4）：谁停用的、这个人的打码手机号、席位、同时登录（devices 已是逐台清单，摘要另起名 devices_summary，见契约变更记录）
        disabled_by: x.disabled_by ?? null,
        disabled_kind: x.disabled_kind ?? null,
        person_phone_masked: cp.phoneOfPerson(x)?.masked ?? null,
        seat: ((s0) => (s0 && !s0.revoked_at ? { sid: s0.sid, assigned_at: s0.assigned_at } : null))(t.seatsByUser.get(cp.uidOfAccount(x))),
        devices_summary: { signed_in: cp.signedInDevices(x).length, limit: cp.deviceLimitOf(x) },
        locked_s: locked(x, cp.now()),
        member_slug: x.member_slug,
        // 第 72 批（设计评分第三轮 C10）：这个人的主账号编号——加入 / 切换 / 退出团队的操作记录记在主账号上（安全审查 O-6 已知），
        // 管理员电脑据此把这几条记录也对上成员表里的名字（编号本就出现在本所操作记录里，不新增暴露）
        person_aid: cp.primaryOf(x).aid,
        last_login_at: x.last_login_at,
        created_via: x.created_via,
        has_password: x.pw !== null,
        // V55 G0①：有没有绑定两步验证（只给有无）
        mfa_enrolled: !!cp.primaryOf(x).second_factor,
        device_limit: cp.deviceLimitOf(x),
        device_limit_custom: x.device_limit,
        quota_limit: x.quota_limit,
        sessions_active: cp.liveSessionsOf(x.aid).length,
        // 第 71 批（V45，G2）：每台电脑带名称与状态（登录中 / 已退出登录 / 已移除），与平台侧、律师端同一口径
        devices: ((live) => cp.accountDevices(x).map((d) => ({ device_id: d.cert.deviceId, name: d.name ?? null, last_seen_at: d.client_seen_on ?? null, version: d.client_version ?? null, revoked: !!d.revoked_at, state: d.revoked_at ? "revoked" : live.has(d.cert.deviceId) ? "signed_in" : "signed_out" })))(new Set(cp.liveSessionsOf(x.aid).filter((s) => s.kind === "desktop" && s.device_id).map((s) => s.device_id))),
        // 第 71 批（G1）：席位 = 可同时使用 AI 的成员名额；占用与否
        seat_used: ((s) => !!s && !s.revoked_at)(t.seatsByUser.get(cp.uidOfAccount(x))),
        usage: { used: unitOut(unit, u), used_ratio_of_firm: ratio(u, tot.total), requests: ag.requests },
        // 第 74 批（D-316）：他的电脑最近一次上报的交接计数（没上报过为 null；只有计数与时刻）
        handover: cp.handoverOf(x),
        // 第 74 批（D-329，客户端设计评分 P6）：现在移出他、云端为他开的离所工作室带不带试用额度（只给一个布尔，不说他还有哪些工作空间；他另有可用工作空间、不会开工作室时为 null）
        exit_studio_trial: cp.hasOtherWorkspace(x) ? null : cp.exitStudioTrial(x),
        // 第 75 批（V49，待拍板 3 的缺省）：团队管理员只看“近 30 日在用 / 最近使用日期（只到日）”——有效使用口径，不给逐日与任务数
        ...cp.firmMemberUse(x),
      };
    };
    if (method === "GET" && p === "/v1/firm/overview") {
      const plan = ctx.plan;
      const view = quotaView(q, ctx, { detail: true, uid: null, sid: null, memberName: (uid) => cp.accountOfMember(t.tid, uid)?.name ?? null });
      const since7 = cp.iso(cp.now() - 7 * DAY_MS);
      return cp.send(res, 200, {
        firm: { tid: t.tid, slug: t.tid.slice(4), name: t.name ?? t.tid.slice(4), status: cp.tenantStatus(t), created_at: t.created_at, expires_at: t.subscription_until, accounts_required: t.accounts_required === true },
        plan: { id: plan.id, label: plan.label, unit: plan.quota_unit, seat_quota: plan.seat_quota, period: plan.period, device_limit: plan.device_limit },
        seats: { total: t.seats, used: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length },
        quota: { unit: view.unit, period: view.period, ...view.firm, burst: view.burst, history: view.history, boosts: view.boosts ?? [] },
        // 第 75 批（V49）：in_use_30d = 近 30 日有效使用过的在用成员数；active_7d 仍是旧口径（近 7 日登录），保留给旧客户端，控制台不再显示
        counts: { members: tAcc.filter((x) => x.status === "active").length, members_removed: tAcc.filter((x) => x.status === "disabled" && x.disabled_by === "team").length, active_7d: tAcc.filter((x) => x.last_login_at && x.last_login_at >= since7).length, in_use_30d: tAcc.filter((x) => x.status === "active" && cp.firmMemberUse(x).in_use_30d).length, devices: [...t.devices.values()].filter((d) => !d.revoked_at).length, pending_joins: [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade").length },
        alerts: cp.alerts.filter((x) => x.tid === t.tid && !x.acked_at).slice(0, 50).map((x) => ({ id: x.id, at: x.at, kind: x.kind, level: x.level, pct: x.pct, message: x.message })),
      });
    }
    if (method === "GET" && p === "/v1/firm/members") {
      // 核对码只在管理员电脑上显示（由两端本机秘密算出，云端不知道）：这里不给提示
      // 第 71 批（G2）：账号登录发起的入组没有成员邀请——姓名取账号上的，附 aid 便于界面把“待批准”挂到成员行
      const pending = [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade").map((j) => {
        const acc = tAcc.find((y) => y.member_slug === j.member_slug);
        return { id: j.id, member_name: acc?.name ?? t.activations.get(j.activation_id)?.member.name ?? j.member_slug, aid: acc?.aid ?? null, device_id: j.device_id, created_at: j.created_at, check_code_hint: null };
      });
      return cp.send(res, 200, { unit, members: tAcc.map(memberRow), pending_joins: pending, seats: { total: t.seats, used: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length } });
    }
    // 第 71 批（V45）：本所管理员在网页上让本所成员的一台电脑退出登录（可逆：资料留在那台电脑上，之后可再登录）。只此一条；移除仍在管理员电脑上完成
    const fso = /^\/v1\/firm\/members\/(acc_[A-Za-z0-9_-]{16})\/devices\/([A-Za-z0-9_-]{1,128})\/signout$/.exec(p);
    if (method === "POST" && fso) {
      if (a.role !== "admin") throw new CpError(403, "firm_role_required", "只有本所管理员可以做这项操作");
      const x = cp.requireMemberOf(t, fso[1]!);
      const d = cp.requireDeviceOf(t, x, fso[2]!);
      if (d.revoked_at) throw new CpError(409, "device_revoked", "这台电脑已经移除");
      mark("account.device_signout", d.cert.deviceId);
      const n = cp.signOutDevice(x, d.cert.deviceId, "signed_out_admin");
      cp.feedVersion += 1;
      return cp.send(res, 200, { ok: true, device_id: d.cert.deviceId, signed_out: n });
    }
    // ─── 第 72 批（契约 §3.4、D-304）：团队成员新电脑策略 ───
    if (method === "PUT" && p === "/v1/firm/policy/member-device") {
      const b = cp.parseJson(raw);
      if (b.policy !== "auto" && b.policy !== "approve") throw new CpError(400, "policy_invalid", "成员电脑策略须为 auto（直接登记）或 approve（管理员确认后才能登录）");
      mark("team.member_device_policy", t.tid, { approve: b.policy === "approve" ? 1 : 0 });
      t.member_device_policy = b.policy;
      cp.feedVersion += 1;
      return cp.send(res, 200, { ok: true, policy: t.member_device_policy });
    }
    // ─── 第 72 批（契约 §3.4）：手动分配 / 收回席位（不超过席位数） ───
    const fs2 = /^\/v1\/firm\/seats\/(acc_[A-Za-z0-9_-]{16})\/(assign|release)$/.exec(p);
    if (method === "POST" && fs2) {
      const x = cp.requireMemberOf(t, fs2[1]!);
      if (fs2[2] === "assign") {
        const rec = cp.assignSeat(t, x);
        mark("seat.assign", rec.sid);
        return cp.send(res, 200, { ok: true, seat: { sid: rec.sid, assigned_at: rec.assigned_at }, member: memberRow(x) });
      }
      const sid = t.seatsByUser.get(cp.uidOfAccount(x))?.sid ?? null;
      if (!cp.releaseSeat(t, cp.uidOfAccount(x))) throw new CpError(404, "seat_unknown", "这名成员没有在用的席位");
      mark("seat.revoke", sid);
      return cp.send(res, 200, { ok: true, member: memberRow(x) });
    }
    const fm = /^\/v1\/firm\/members\/(acc_[A-Za-z0-9_-]{16})\/(disable|enable|sessions\/revoke|reset-code|limits|remove|role|offboard|reset-mfa)$/.exec(p);
    if (method === "POST" && fm) {
      const x = cp.requireMemberOf(t, fm[1]!);
      const b = cp.parseJson(raw);
      const act = fm[2]!;
      if (act === "reset-mfa") {
        mark("account.mfa_reset", x.aid);
        cp.requireFreshReauth(me.s);
        const pr = cp.primaryOf(x);
        if (pr.aid === cp.primaryOf(a).aid) throw new CpError(409, "cannot_reset_self", "不能重置自己的两步验证：请另一位管理员操作（还有恢复码的，用恢复码登录后换手机）");
        if (!pr.second_factor && !pr.second_factor_pending) throw new CpError(409, "mfa_not_enrolled", "他还没有绑定两步验证");
        // 他在别的团队也是管理员：这里重置会连那边的保护一起撤掉，交客服核验身份
        if (cp.workspacesOf(pr).some((y) => y.tid !== t.tid && y.role === "admin" && cp.memberActive(y) && ((z) => !!z && cp.kindOf(z) === "team")(cp.tenants.get(y.tid)))) throw new CpError(409, "mfa_reset_by_support", "他同时是另一个团队的管理员：请联系中软客服核验身份后重置");
        const n = cp.resetMemberMfa(x, a.name);
        return cp.send(res, 200, { ok: true, sessions_revoked: n, member: memberRow(x) });
      }
      // V55 G1a：离职一键停用——移出团队、收回席位、退出全部登录、吊销名下全部电脑，并记进离职名单（负责人的电脑据此把他移出各事项并换密钥）
      if (act === "offboard") {
        mark("team.member_offboard", x.aid);
        cp.requireFreshReauth(me.s);
        if (x.aid === a.aid) throw new CpError(409, "cannot_remove_self", "不能对自己做离职停用：请另一位管理员操作");
        if (cp.lastAdmin(t, x)) throw new CpError(409, "last_admin", "这是本团队最后一名有效管理员，不能停用");
        const ho = cp.handoverGate(x, b);
        const { studio, ...r } = cp.removeMember(t, x, "team_removed");
        const devs = cp.accountDevices(x).filter((d) => !d.revoked_at);
        for (const d of devs) cp.revokeDeviceFully(t, d.cert.deviceId, `account:${a.aid}`);
        cp.gov.offboard(t, cp.uidOfAccount(x), a, devs.length);
        mark("team.member_offboard", x.aid, { devices_revoked: devs.length, seat_released: r.seat_released, ...cp.handoverAudit(ho) });
        const waived = cp.handoverWaivedEntry(t, { kind: "account", id: a.aid }, x, ho);
        cp.auditCtx.get(res)!.extra = [...devs.map((d) => ({ tid: t.tid, actor: { kind: "account" as const, id: a.aid }, action: "device.revoke", target: d.cert.deviceId })), ...(waived ? [waived] : []), ...(studio ? [cp.exitStudioEntry(studio)] : [])];
        return cp.send(res, 200, { ok: true, uid: cp.uidOfAccount(x), devices_revoked: devs.length, ...r, handover: ho.report, member: memberRow(x) });
      }
      if (act === "remove") {
        if (x.aid === a.aid) throw new CpError(409, "cannot_remove_self", "不能移出自己：请用“退出团队”");
        if (cp.lastAdmin(t, x)) throw new CpError(409, "last_admin", "这是本团队最后一名有效管理员，不能移出");
        // 第 74 批（D-316）：他的电脑上报过还有没交接的事项 → 要管理员勾选“放弃交接”（记审计）；没上报过不拦（应答 handover: null，界面如实说不知道）
        const ho = cp.handoverGate(x, b);
        const { studio, ...r } = cp.removeMember(t, x, "team_removed");
        mark("team.member_remove", x.aid, { seat_released: r.seat_released, invites_revoked: r.invites_revoked, ...cp.handoverAudit(ho) });
        const waived = cp.handoverWaivedEntry(t, { kind: "account", id: a.aid }, x, ho);
        cp.auditCtx.get(res)!.extra = [...(cp.auditCtx.get(res)!.extra ?? []), ...(waived ? [waived] : []), ...(studio ? [cp.exitStudioEntry(studio)] : [])];
        return cp.send(res, 200, { ok: true, ...r, handover: ho.report, member: memberRow(x) });
      }
      if (act === "role") {
        const role = b.role;
        if (role !== "admin" && role !== "partner" && role !== "lawyer" && role !== "assistant") throw new CpError(400, "role_invalid", "角色须为 admin / partner / lawyer / assistant");
        // 第 74 批（SR3-P1-2）：已停用的最后一个管理员账号同样不能降级
        const blocked = cp.demoteBlocked(t, x, role);
        if (blocked) throw blocked;
        // 安全审查 P2-3：从管理员降级时，撤回他发出、还没被接受的团队邀请
        const invRevoked = x.role === "admin" && role !== "admin" ? cp.revokeInvitesBy(t, x) : 0;
        // 第 76 批：角色真的变了 → 他“账号新电脑”的待批准申请作废（申请里是旧角色；本人再登录按新角色申请）
        const joinsVoided = x.role !== role ? cp.voidAccountJoins(t, x, "role_changed") : 0;
        mark("account.role", x.aid, { admin: role === "admin" ? 1 : 0, invites_revoked: invRevoked, joins_voided: joinsVoided });
        x.role = role;
        cp.feedVersion += 1;
        return cp.send(res, 200, { ok: true, member: memberRow(x) });
      }
      if (act === "disable") {
        if (x.aid === a.aid) throw new CpError(409, "cannot_disable_self", "不能停用自己的账号");
        if (b.reason !== undefined && (typeof b.reason !== "string" || b.reason.length > 100)) throw new CpError(400, "reason_invalid", "原因至多 100 个字符");
        if (x.role === "admin" && x.status === "active" && !tAcc.some((y) => y.aid !== x.aid && y.role === "admin" && y.status === "active")) throw new CpError(409, "last_admin", "这是本所最后一名有效管理员，不能停用");
        // 第 72 批（A3 R5）：停用 = 吊销会话 + 释放席位（设备保留便于恢复）；记下是团队停用的
        const seatReleased = x.status === "active" && cp.releaseSeat(t, cp.uidOfAccount(x)) ? 1 : 0;
        mark("account.disable", x.aid, { seat_released: seatReleased });
        // FX3：已被移出 / 本人退出的再“停用”不改记法（否则“退出 → 停用 → 启用”就绕过了“退出的只能重新邀请”）
        const keepKind = x.status === "disabled" && (x.disabled_kind === "left" || x.disabled_kind === "removed");
        x.status = "disabled";
        if (x.disabled_by !== "platform") x.disabled_by = "team";
        if (x.disabled_by !== "platform" && !keepKind) x.disabled_kind = "disabled";
        x.disabled_reason = typeof b.reason === "string" ? b.reason : null;
        const n = cp.revokeSessions((y) => y.aid === x.aid, "firm_admin_disabled");
        // 停用的成员：设备进暂停名单，网关下一次订阅（≤ 15 秒）即拒绝
        cp.feedVersion += 1;
        return cp.send(res, 200, { ok: true, sessions_revoked: n, seat_released: seatReleased, member: memberRow(x) });
      }
      if (act === "enable") {
        // 安全审查 P2-7：本就有效的成员——幂等空操作（不清零登录失败计数：它保护的是这个人的全部工作空间）
        if (x.status === "active") return cp.send(res, 200, { ok: true, unchanged: true, seat_reassigned: false, member: memberRow(x) });
        // 第 72 批（A3 R2）：平台停用的（风控、欠费），团队侧不能启用
        if (x.status === "disabled" && x.disabled_by === "platform") throw new CpError(403, "platform_disabled", "这个账号由平台停用，团队管理员不能启用：请联系中软客服");
        // FX3（D-325 前提）：本人退出团队的不能被“启用”（不经本人）——请重新邀请，由他本人接受；被移出的照旧可启用（30 天内重新启用可恢复）
        if (x.status === "disabled" && x.disabled_kind === "left") throw new CpError(409, "left_requires_invite", "他是自己退出的：请重新邀请他加入");
        // 停用时释放的席位：有空席就还给他（没有空席照样启用，AI 用不了，由管理员分配席位）
        const s0 = t.seatsByUser.get(cp.uidOfAccount(x));
        const reseat = x.status === "disabled" && !!s0 && !!s0.revoked_at && [...t.seatsByUser.values()].filter((y) => !y.revoked_at).length < t.seats;
        mark("account.enable", x.aid, { seat_reassigned: reseat ? 1 : 0 });
        x.status = "active";
        x.disabled_by = null;
        x.disabled_kind = null;
        x.disabled_reason = null;
        x.failed = { count: 0, first_at: null, locked_until: null };
        if (reseat) cp.assignSeat(t, x);
        cp.feedVersion += 1;
        return cp.send(res, 200, { ok: true, seat_reassigned: reseat, member: memberRow(x) });
      }
      if (act === "sessions/revoke") {
        mark("account.sessions_revoke", x.aid);
        const n = cp.revokeSessions((y) => y.aid === x.aid, "firm_admin_revoked");
        cp.feedVersion += 1;
        return cp.send(res, 200, { ok: true, revoked: n });
      }
      if (act === "reset-code") {
        // 第 46 批复核：管理员拿到另一位管理员的重置码就能接管对方账号（操作会记在对方名下）——管理员之间不互发，交中软客服按身份核验后发
        if (x.role === "admin" && x.aid !== a.aid) throw new CpError(403, "admin_reset_by_support", "管理员的重置码要由中软客服核验身份后发放：请让对方在登录页点“忘记密码”，或联系中软客服");
        // 第 72 批（A3 R3）：不再把重置码明文给管理员——给成员本人绑定的手机号发找回密码的短信验证码（本人在登录页“忘记密码”里填）
        const r = await cp.sendResetSmsTo(x);
        mark("account.reset_sms", x.aid);
        // 第 75 批（O-2）：短信平台超时时不说“已发送”（sent 不给），只给 delivery: "unconfirmed"
        return cp.send(res, 200, { ok: true, channel: "sms", ...(r.delivery === "unconfirmed" ? {} : { sent: true }), ...r });
      }
      // limits
      if ("quota_limit" in b) {
        const v = b.quota_limit;
        if (v !== null && !(typeof v === "number" && Number.isFinite(v) && v > 0 && (unit === "cny" || Number.isSafeInteger(v)))) throw new CpError(400, "quota_limit_invalid", unit === "tokens" ? "个人上限须为正整数 token，或不设（null）" : "个人上限须为正数（元），或不设（null）");
        if (v !== null && (unit === "cny" ? Math.round((v as number) * 1_000_000) : (v as number)) > tot.hard) throw new CpError(400, "quota_limit_too_large", `个人上限不能超过本所本期总额度（${unitOut(unit, tot.hard)}${unit === "tokens" ? " tokens" : " 元"}）`);
      }
      if ("device_limit" in b && b.device_limit !== null && !(Number.isSafeInteger(b.device_limit) && (b.device_limit as number) >= 1 && (b.device_limit as number) <= MAX_DEVICES_PER_ACCOUNT)) throw new CpError(400, "device_limit_invalid", `设备数须为 1–${MAX_DEVICES_PER_ACCOUNT}，或按套餐（null）`);
      // 第 72 批（A3 R1）：团队侧电脑上限不得超过套餐（更多台数由运营按合同调）
      if ("device_limit" in b && b.device_limit !== null && (b.device_limit as number) > ctx.plan.device_limit) throw new CpError(400, "device_limit_over_plan", `电脑上限不能超过套餐的 ${ctx.plan.device_limit} 台：需要更多请联系中软`);
      mark("account.limits", x.aid);
      // 第 56 批（云端审计 4-A）：新设或调低个人上限，收回这位成员的在途租约（与收紧律所上限同理）
      if ("quota_limit" in b && b.quota_limit !== null && (x.quota_limit === null || x.quota_limit === undefined || (b.quota_limit as number) < x.quota_limit)) revokeLeases(t.quota, cp.now(), cp.uidOfAccount(x));
      if ("quota_limit" in b) x.quota_limit = b.quota_limit as number | null;
      if ("device_limit" in b) x.device_limit = b.device_limit as number | null;
      return cp.send(res, 200, { ok: true, member: memberRow(x), unit });
    }
    if (method === "GET" && p === "/v1/firm/devices") {
      const since = dayOf(cp.now() - 30 * DAY_MS);
      const susp = new Set(cp.suspendedDevices().filter((d) => d.tid === t.tid).map((d) => d.device_id));
      const list = [...t.devices.values()].map((d) => {
        const acc = cp.accountOfMember(t.tid, d.cert.memberId);
        const flags: string[] = [];
        if (!d.revoked_at && (!d.client_seen_on || d.client_seen_on < since)) flags.push("stale_30d");
        if (!d.revoked_at && ((d.client_version && (d.client_version === "legacy" || (cp.clients.min_version && compareVersion(d.client_version, cp.clients.min_version) < 0))) || cp.teamClientBelow(t, d))) flags.push("old_client");
        if (!d.revoked_at && susp.has(d.cert.deviceId)) flags.push("rejected_after_logout");
        const last = [...cp.sessions.values()].filter((x) => x.device_id === d.cert.deviceId && !isStaffId(x.aid) && cp.accounts.get(x.aid)?.tid === t.tid).sort((x, y) => y.last_seen_at.localeCompare(x.last_seen_at))[0];
        // 第 71 批（G2）：状态三态——有有效桌面登录 = 登录中；没有 = 已退出登录；吊销 = 已移除
        const signedIn = !d.revoked_at && [...cp.sessions.values()].some((x) => x.device_id === d.cert.deviceId && x.kind === "desktop" && cp.accounts.get(x.aid)?.tid === t.tid && sessionLive(x, cp.now()));
        return { device_id: d.cert.deviceId, issuer: certIssuerOf(d.cert), share_pending: cp.sharePending(t, d.cert.deviceId), name: d.name ?? null, member: cp.memberLabel(t, d.cert.memberId), aid: acc?.aid ?? null, role: d.cert.role, platform: last?.client.platform ?? null, version: d.client_version ?? null, last_seen_at: d.client_seen_on ?? null, last_active_at: cp.deviceLastActive(t.tid, d.cert.deviceId, null), registered_at: d.registered_at, revoked: !!d.revoked_at, state: d.revoked_at ? "revoked" : signedIn ? "signed_in" : "signed_out", flags };
      });
      return cp.send(res, 200, { devices: list.sort((x, y) => (y.last_seen_at ?? "").localeCompare(x.last_seen_at ?? "")) });
    }
    if (method === "GET" && p === "/v1/firm/usage/summary") {
      const days = cp.daysOf(url);
      const from = dayOf(cp.now() - (days - 1) * DAY_MS);
      const to = dayOf(cp.now());
      const byModel = [...cp.book.group("model", t.tid, from, to)];
      const allTok = byModel.reduce((n, [, x]) => n + x.tokens_in + x.tokens_out, 0);
      const sum = cp.book.tenant(t.tid, from, to);
      return cp.send(res, 200, {
        from,
        to,
        days,
        unit,
        daily: cp.lastDays(days).map((day) => ({ day, ...cp.aggOut(cp.book.tenant(t.tid, day, day)) })),
        by_member: [...cp.book.group("member", t.tid, from, to)]
          .map(([k, x]) => {
            const uid = k.split("\u0000")[1] || null;
            const acc = uid ? cp.accountOfMember(t.tid, uid) : undefined;
            return { aid: acc?.aid ?? null, name: cp.memberLabel(t, uid), email: acc ? cp.maskEmail(cp.emailOf(acc)) : null, tokens: x.tokens_in + x.tokens_out, used_ratio_of_firm: ratio(usedIn(unit, x), tot.total), ...cp.aggOut(x) };
          })
          .sort((x, y) => y.tokens - x.tokens),
        by_model: byModel.map(([alias, x]) => ({ alias, label: cp.modelLabel(alias), tokens: x.tokens_in + x.tokens_out, requests: x.requests, share: ratio(x.tokens_in + x.tokens_out, allTok) })).sort((x, y) => y.tokens - x.tokens),
        totals: { tokens: sum.tokens_in + sum.tokens_out, ...cp.aggOut(sum) },
      });
    }
    if (method === "GET" && (p === "/v1/firm/usage/records" || p === "/v1/firm/usage/records.csv")) {
      const f = { ...cp.usageQuery(url.searchParams, 200), tid: t.tid };
      if (p.endsWith(".csv")) {
        const rows: UsageRow[] = [];
        let cursor: string | undefined;
        for (let i = 0; i < 500 && rows.length < 100_000; i++) {
          const r = cp.book.query({ ...f, limit: 200, ...(cursor ? { cursor } : {}) });
          rows.push(...r.rows);
          if (!r.next) break;
          cursor = r.next;
        }
        const head = ["时间", "请求编号", "成员", "模型", "输入token", "缓存token", "输出token", "金额(元)", "用量来源", "结果", "计费说明"];
        return cp.sendCsv(res, { __csv: cp.csv(head, rows.map((r) => { const v = cp.firmRecordView(t, r); return [v.at, v.request_id, v.member, v.label ?? "", v.tokens_in, v.tokens_cached, v.tokens_out, v.value_cny ?? "", v.usage_source, v.outcome, v.note]; })), filename: `firm-usage-${f.from}-${f.to}.csv` });
      }
      const r = cp.book.query(f);
      return cp.send(res, 200, { records: r.rows.map((x) => cp.firmRecordView(t, x)), next: r.next });
    }
    if (method === "PUT" && p === "/v1/firm/cap") {
      const b = cp.parseJson(raw);
      if (!("monthly_cap_pct" in b)) throw new CpError(400, "cap_invalid", "缺少月度上限（不设上限请传 null）");
      mark("quota.cap_set", null);
      // V55 D5：合同约定超出继续用的，放开“到 100% 就停”会产生费用：要复核
      if (ctx.contract?.overage === "settle" && q.cap_pct !== null && (b.monthly_cap_pct === null || Number(b.monthly_cap_pct) > q.cap_pct)) cp.requireFreshReauth(me.s);
      // 与设备签名的 PUT /v1/quota/cap 写同一字段
      quotaSetCap(q, ctx, b.monthly_cap_pct, `account:${a.aid}`);
      const c = cp.auditCtx.get(res);
      if (c) c.entry.detail = t.quota.cap_pct === null ? { uncapped: 1 } : { cap_pct: t.quota.cap_pct };
      return cp.send(res, 200, { ok: true, cap_pct: t.quota.cap_pct });
    }
    if (method === "GET" && p === "/v1/firm/billing") {
      const month = url.searchParams.get("period") ?? periodBounds("month", cp.now()).key;
      if (!/^\d{4}-\d{2}$/.test(month)) throw new CpError(400, "period_invalid", "period 须为 YYYY-MM");
      // 本所账单：席位费、加量费、应收、用量价值；不含成本与毛利
      const { cost_cny: _c, margin_cny: _m, ...bill } = cp.billRow(t, month);
      // V55 D5：按合同结算的团队不给内部金额口径（04 §11.4：只写百分比与合同约定的价格）
      if (contractOfMonth(t.billing, month)) return cp.send(res, 200, { period: month, ...bill, value_cny: null, est_value_cny: null, unpriced_est_value_cny: null, unpriced_est_cost_cny: undefined, est_cost_cny: undefined });
      return cp.send(res, 200, { period: month, ...bill });
    }
    throw new CpError(404, "not_found", "没有这条路由");
  };
  return { memberRoute };
}

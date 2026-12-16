/**
 * 运营接口 /v1/ops/registration/*：注册策略、短信通道、注册邀请码。
 */
import { type CpPermission } from "../rbac.ts";
import { INVITE_STATUSES, type InviteCode, type InviteStatus, batchView, createInviteBatch, inviteCodeText, inviteStatus, inviteView, normalizeInviteCode } from "../registration.ts";
import { SMS_FAIL, maskPhone, newSmsCode, normalizePhone, smsCreds, smsMissing, smsMode, smsProject, smsView, submailBalance, submailSendCode, validateSmsPatch } from "../sms.ts";
import { dayOf } from "../usage-ledger.ts";
import { isBuiltinPlan, validateSettings } from "../billing.ts";
import { newId } from "../accounts.ts";
import { CpError } from "../model.ts";
import type { CpContext, StaffWho, OpsSpec, CsvOut } from "./context.ts";

export function createOpsRegistrationRoutes(cp: CpContext) {
  // ─── 第 62 批：注册管理（注册策略、短信通道、注册邀请码；契约 docs/contract-b62-registration.md） ───
  /** 管理操作记一条注册管理记录（控制台“操作记录”看；内部访问审计照常另记一条）。 */
  const regNote = (who: StaffWho, action: string, target: string | null, detail: Record<string, string | number | boolean | null> | null = null) => cp.reg.note({ at: cp.iso(), actor: who.operator, action, target, detail });
  const policyView = () => {
    const set = cp.catalog.settings;
    return { registration: set.registration, phone_required: set.phone_required === true, trial_plan: set.trial_plan, trial_days: set.trial_days, trial_seats: set.trial_seats, default_device_limit: set.default_device_limit };
  };
  const inviteRow = (c: InviteCode, reveal: boolean) => inviteView(c, cp.reg.batches.get(c.batch_id), cp.now(), inviteCodeText(c, cp.sealKey), reveal);
  const inviteUses = (c: InviteCode) =>
    c.uses.map((u) => {
      const a = cp.accounts.get(u.aid);
      return { at: u.at, aid: u.aid, email: a ? cp.emailOf(a) : null, name: a?.name ?? null, phone: a?.phone?.masked ?? null, tid: u.tid, tenant_name: cp.tenants.get(u.tid)?.name ?? u.tid.replace(/^ten_/, "") };
    });
  /** 邀请码筛选：batch_id、status（available / exhausted / expired / disabled）、q（完整的码精确查；否则按批次名、码末 4 位、使用人邮箱或手机号）。 */
  const inviteQuery = (qs: URLSearchParams): InviteCode[] => {
    const t0 = cp.now();
    const bid = qs.get("batch_id");
    const status = qs.get("status");
    if (status && !(INVITE_STATUSES as readonly string[]).includes(status)) throw new CpError(400, "status_invalid", "status 须为 available、exhausted、expired 或 disabled");
    const q = (qs.get("q") ?? "").trim();
    let list = [...cp.reg.invites.values()].sort((x, y) => y.created_at.localeCompare(x.created_at) || x.id.localeCompare(y.id));
    if (bid) list = list.filter((c) => c.batch_id === bid);
    if (status) list = list.filter((c) => inviteStatus(c, t0) === (status as InviteStatus));
    if (q) {
      const exact = normalizeInviteCode(q);
      const hit = exact ? cp.reg.inviteByCode(cp.codePepper, exact) : undefined;
      if (hit) return list.filter((c) => c.id === hit.id);
      const ql = q.toLowerCase();
      const qPhone = normalizePhone(q);
      const qPhoneMac = qPhone ? cp.phoneMacOf(qPhone) : null;
      const tail = /^[0-9A-Za-z]{4}$/.test(q) ? q.toUpperCase().replace(/[IL]/g, "1").replace(/O/g, "0") : null;
      list = list.filter((c) => {
        if ((cp.reg.batches.get(c.batch_id)?.name ?? "").toLowerCase().includes(ql)) return true;
        if (tail && inviteCodeText(c, cp.sealKey)?.endsWith(tail)) return true;
        return c.uses.some((u) => {
          const a = cp.accounts.get(u.aid);
          return !!a && ((cp.emailOf(a) ?? "").includes(ql) || (qPhoneMac !== null && a.phone?.mac === qPhoneMac));
        });
      });
    }
    return list;
  };
  const opsSpecRegistration = (method: string, p: string, qs: URLSearchParams): OpsSpec | null => {
    const none = () => null;
    const read = (action: string, run: (who: StaffWho) => unknown, perm: CpPermission = "registration.read"): OpsSpec => ({ perm, action, tid: none, target: none, run: (_b, who) => run(who) });
    if (method === "GET" && p === "/v1/ops/registration")
      return read("registration.read", () => {
        const t0 = cp.now();
        const counts: Record<InviteStatus, number> = { available: 0, exhausted: 0, expired: 0, disabled: 0 };
        for (const c of cp.reg.invites.values()) counts[inviteStatus(c, t0)] += 1;
        const v = smsView(cp.sms, cp.smsAllowDryRun);
        return { policy: policyView(), meta: cp.registrationPolicy(), sms: { enabled: v.enabled, available: v.available, mode: v.mode, unavailable_reason: v.unavailable_reason, dry_run: v.dry_run, dry_run_blocked: v.dry_run_blocked, missing: v.missing, login_enabled: v.login_enabled, login_available: v.login_available }, invites: { total: cp.reg.invites.size, batches: cp.reg.batches.size, by_status: counts } };
      });
    // 注册策略：开放 / 仅凭码 / 关闭；是否必须验证手机号；试用规格（与 /v1/ops/settings 里的同一份设置）
    if (method === "PUT" && p === "/v1/ops/registration/policy")
      return {
        perm: "registration.manage",
        danger: true,
        action: "registration.policy_update",
        tid: none,
        target: (b) => `fields:${Object.keys(b).sort().join(",").slice(0, 200)}`,
        run: (b, who) => {
          const allowed = new Set(["registration", "phone_required", "trial_plan", "trial_days", "trial_seats", "default_device_limit"]);
          for (const k of Object.keys(b)) if (!allowed.has(k)) throw new CpError(400, "policy_invalid", `不认识的设置项：${k.slice(0, 40)}`);
          const prev = cp.catalog.settings;
          const next = validateSettings(b, cp.catalog.plans, prev);
          cp.assertPhonePolicy(next, prev);
          const pv = prev as unknown as Record<string, unknown>;
          const nv = next as unknown as Record<string, unknown>;
          const changed = [...allowed].filter((k) => (k === "phone_required" ? (prev.phone_required === true) !== (next.phone_required === true) : pv[k] !== nv[k]));
          cp.catalog.settings = next;
          if (changed.length) regNote(who, "registration.policy_update", null, { fields: changed.join(","), registration: next.registration, phone_required: next.phone_required === true });
          return { ok: true, policy: policyView(), meta: cp.registrationPolicy() };
        },
      };
    // ─── 短信通道（系统设置：settings.manage；写操作要求复核） ───
    if (method === "GET" && p === "/v1/ops/registration/sms") return read("sms.settings_read", () => ({ sms: smsView(cp.sms, cp.smsAllowDryRun) }), "settings.manage");
    if (method === "PUT" && p === "/v1/ops/registration/sms")
      return {
        perm: "settings.manage",
        action: "sms.settings_update",
        tid: none,
        // 只记改了哪些字段（不记值；AppKey 更不记）
        target: (b) => `fields:${Object.keys(b).sort().join(",").slice(0, 200)}`,
        run: (b, who) => {
          const { next, changed } = validateSmsPatch(b, cp.sms, { sealKey: cp.sealKey, allowDryRun: cp.smsAllowDryRun, by: who.operator, at: cp.iso() });
          if (cp.catalog.settings.phone_required === true && !smsMode(next, cp.smsAllowDryRun, "register").ok) throw new CpError(409, "sms_required_by_policy", "注册策略要求验证手机号，不能停用短信或清掉注册所需的配置：请先在注册策略里关闭“必须验证手机号”");
          cp.sms = next;
          if (changed.length) regNote(who, "sms.settings_update", null, { fields: changed.join(","), enabled: next.enabled, login_enabled: next.login_enabled, dry_run: next.dry_run, app_key_hint: changed.includes("app_key") ? next.app_key_hint : null });
          return { ok: true, changed, sms: smsView(cp.sms, cp.smsAllowDryRun) };
        },
      };
    // 测试连接：查余额（不发短信）。要 settings.manage，不要求复核（只读，不花钱）
    if (method === "POST" && p === "/v1/ops/registration/sms/test-connection")
      return {
        perm: "settings.manage",
        danger: false,
        action: "sms.test_connection",
        tid: none,
        target: none,
        run: async (_b, who) => {
          const creds = smsCreds(cp.sms, cp.sealKey);
          if (!creds) throw cp.smsFail("sms_not_configured");
          const r = await cp.outsideLock(submailBalance(creds, cp.smsOpts));
          regNote(who, "sms.test_connection", null, { result: r.ok ? "ok" : r.code, provider_code: r.ok ? null : r.provider_code });
          cp.persistNow();
          if (!r.ok) throw new CpError(SMS_FAIL[r.code].status === 400 ? 502 : SMS_FAIL[r.code].status, r.code, SMS_FAIL[r.code].message, { provider_code: r.provider_code });
          return { ok: true, provider: "submail", balance: r.balance, transactional_balance: r.transactional_balance, checked_at: cp.iso() };
        },
      };
    // 发送测试短信：按注册模板给指定手机号发一条（随机码，不能用来注册）；花钱，要求复核；同样受同号间隔与每日上限约束
    if (method === "POST" && p === "/v1/ops/registration/sms/test-send")
      return {
        perm: "settings.manage",
        danger: true,
        action: "sms.test_send",
        tid: none,
        target: (b) => {
          const ph = normalizePhone(b.phone);
          return ph ? maskPhone(ph) : null;
        },
        run: async (b, who) => {
          const phone = normalizePhone(b.phone);
          if (!phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
          // 不要求已启用（先配好、测通再启用）；要凭据、签名与注册模板齐全
          const miss = smsMissing(cp.sms, "test");
          if (miss.length) throw new CpError(503, "sms_not_configured", `短信服务未配置齐：缺 ${miss.join("、")}`, { missing: miss });
          const creds = smsCreds(cp.sms, cp.sealKey);
          if (!creds) throw cp.smsFail("sms_not_configured");
          const pm = cp.phoneMacOf(phone);
          cp.smsBudget(pm, null);
          const rec = cp.issueSmsCode("test", pm, null);
          cp.persistNow();
          const r = await cp.outsideLock(submailSendCode(creds, { to: phone, project: smsProject(cp.sms, "test")!, code: newSmsCode(cp.sms.code_length), signName: cp.sms.sign_name!, ttlMinutes: cp.sms.ttl_minutes }, cp.smsOpts));
          // 发送失败不占同号间隔与每日额度（改好配置可立刻再试），与律师端发码一致
          if (!r.ok) cp.reg.smsCodes.delete(rec.id);
          cp.logSms({ at: cp.iso(), purpose: "test", phone: maskPhone(phone), result: r.ok ? "sent" : "failed", code: r.ok ? null : r.code, provider_code: r.ok ? null : r.provider_code, by: who.operator });
          regNote(who, "sms.test_send", maskPhone(phone), { result: r.ok ? "sent" : r.code, provider_code: r.ok ? null : r.provider_code });
          cp.persistNow();
          if (!r.ok) throw new CpError(SMS_FAIL[r.code].status, r.code, SMS_FAIL[r.code].message, { provider_code: r.provider_code });
          return { ok: true, phone: maskPhone(phone), sent_at: cp.iso() };
        },
      };
    if (method === "GET" && p === "/v1/ops/registration/sms/logs") {
      const lim = Math.min(500, Math.max(1, Number(qs.get("limit") ?? "100") || 100));
      const purpose = qs.get("purpose");
      const result = qs.get("result");
      // 第 63 批：另给最近 7 天的计数（发送成败、失败原因、被频控拦下、核对成败；只有数字）
      return read("sms.logs", () => ({ logs: cp.reg.smsLog.filter((x) => (!purpose || x.purpose === purpose) && (!result || x.result === result)).slice(0, lim), stats: cp.smsStats.dump() }));
    }
    if (method === "GET" && p === "/v1/ops/registration/audit") {
      const lim = Math.min(1000, Math.max(1, Number(qs.get("limit") ?? "100") || 100));
      return read("registration.audit", () => ({ entries: cp.reg.audit.slice(0, lim) }));
    }
    // ─── 注册邀请码 ───
    if (method === "GET" && p === "/v1/ops/registration/invite-batches")
      return read("invite.batches", () => ({ batches: [...cp.reg.batches.values()].sort((x, y) => y.created_at.localeCompare(x.created_at)).map((x) => batchView(x, cp.reg, cp.now())) }));
    if (method === "POST" && p === "/v1/ops/registration/invite-batches")
      return {
        perm: "registration.manage",
        action: "invite.batch_create",
        tid: none,
        target: none,
        run: (b, who) => {
          const { batch, codes: made } = createInviteBatch(cp.reg, b, { pepper: cp.codePepper, sealKey: cp.sealKey, by: who.operator, t: cp.now(), planExists: (id) => !isBuiltinPlan(id) && cp.catalog.plans.some((x) => x.id === id), newId });
          regNote(who, "invite.batch_create", batch.id, { name: batch.name, count: batch.count, max_uses: batch.max_uses, expires_at: batch.expires_at, plan: batch.plan, trial_days: batch.trial_days, trial_seats: batch.trial_seats });
          return { ok: true, batch: batchView(batch, cp.reg, cp.now()), codes: made.map((x) => inviteRow(cp.reg.invites.get(x.id)!, true)) };
        },
      };
    /** 停用一批码（ids 或整个批次）：已停用、已用完的照样标停用（之后也不会再被用）。 */
    const disableMany = (list: InviteCode[], reason: unknown, who: StaffWho): number => {
      if (reason !== undefined && reason !== null && !(typeof reason === "string" && reason.length <= 100)) throw new CpError(400, "reason_invalid", "原因至多 100 个字符");
      let n = 0;
      for (const c of list)
        if (c.status !== "disabled") {
          Object.assign(c, { status: "disabled", disabled_at: cp.iso(), disabled_by: who.operator, disabled_reason: typeof reason === "string" && reason.trim() ? reason.trim() : null });
          n += 1;
        }
      return n;
    };
    const bd = /^\/v1\/ops\/registration\/invite-batches\/(ivb_[A-Za-z0-9_-]{16})\/disable$/.exec(p);
    if (method === "POST" && bd)
      return {
        perm: "registration.manage",
        action: "invite.batch_disable",
        tid: none,
        target: () => bd[1]!,
        run: (b, who) => {
          if (!cp.reg.batches.has(bd[1]!)) throw new CpError(404, "batch_unknown", "没有这个批次");
          const n = disableMany([...cp.reg.invites.values()].filter((c) => c.batch_id === bd[1]), b.reason, who);
          regNote(who, "invite.batch_disable", bd[1]!, { disabled: n });
          return { ok: true, disabled: n, batch: batchView(cp.reg.batches.get(bd[1]!)!, cp.reg, cp.now()) };
        },
      };
    if (method === "POST" && p === "/v1/ops/registration/invites/disable")
      return {
        perm: "registration.manage",
        action: "invite.disable_many",
        tid: none,
        target: none,
        run: (b, who) => {
          const ids = b.ids;
          if (!Array.isArray(ids) || ids.length < 1 || ids.length > 1000 || !ids.every((x) => typeof x === "string" && /^inv_[A-Za-z0-9_-]{16}$/.test(x))) throw new CpError(400, "ids_invalid", "ids 须为 1–1000 个邀请码编号（inv_…）");
          const list = ids.map((x) => cp.reg.invites.get(x as string)).filter((x): x is InviteCode => !!x);
          if (list.length !== new Set(ids).size) throw new CpError(404, "invite_unknown", "有邀请码编号不存在");
          const n = disableMany(list, b.reason, who);
          regNote(who, "invite.disable_many", null, { requested: list.length, disabled: n });
          return { ok: true, disabled: n };
        },
      };
    if (method === "GET" && (p === "/v1/ops/registration/invites" || p === "/v1/ops/registration/invites.csv")) {
      const csvOut = p.endsWith(".csv");
      // 导出含完整的码：要 registration.manage
      return {
        perm: csvOut ? "registration.manage" : "registration.read",
        action: csvOut ? "invite.export" : "invite.list",
        tid: none,
        target: none,
        run: (_b, who) => {
          const list = inviteQuery(qs);
          const reveal = who.perms.includes("registration.manage");
          if (csvOut) {
            const rows = list.map((c) => {
              const v = inviteRow(c, true);
              const users = inviteUses(c).map((u) => u.email ?? u.aid).join("; ");
              return [v.code, v.batch_name, { available: "可用", exhausted: "已用完", expired: "已过期", disabled: "已停用" }[v.status], v.max_uses, v.used, v.expires_at ?? "长期", v.plan ?? "", v.trial_days ?? "", v.trial_seats ?? "", v.created_at, v.last_used_at ?? "", users];
            });
            regNote(who, "invite.export", qs.get("batch_id"), { rows: rows.length });
            return { __csv: cp.csv(["邀请码", "批次", "状态", "可用次数", "已用次数", "有效期至", "套餐", "试用天数", "试用席位", "生成时间", "最近使用", "使用人"], rows), filename: `invites-${dayOf(cp.now())}.csv` } satisfies CsvOut;
          }
          const lim = Math.min(500, Math.max(1, Number(qs.get("limit") ?? "100") || 100));
          const cursor = qs.get("cursor");
          const start = cursor ? Math.max(0, list.findIndex((c) => c.id === cursor) + 1) : 0;
          const page = list.slice(start, start + lim);
          return { invites: page.map((c) => inviteRow(c, reveal)), next: start + lim < list.length ? page[page.length - 1]!.id : null, total: list.length, revealed: reveal };
        },
      };
    }
    const im = /^\/v1\/ops\/registration\/invites\/(inv_[A-Za-z0-9_-]{16})(?:\/(disable|enable))?$/.exec(p);
    if (im) {
      const id = im[1]!;
      const inviteOf = (): InviteCode => {
        const c = cp.reg.invites.get(id);
        if (!c) throw new CpError(404, "invite_unknown", "没有这个邀请码");
        return c;
      };
      if (method === "GET" && !im[2])
        return {
          perm: "registration.read",
          action: "invite.read",
          tid: none,
          target: () => id,
          run: (_b, who) => {
            const c = inviteOf();
            return { invite: inviteRow(c, who.perms.includes("registration.manage")), uses: inviteUses(c), batch: batchView(cp.reg.batches.get(c.batch_id)!, cp.reg, cp.now()) };
          },
        };
      if (method === "POST" && im[2] === "disable")
        return {
          perm: "registration.manage",
          action: "invite.disable",
          tid: none,
          target: () => id,
          run: (b, who) => {
            const n = disableMany([inviteOf()], b.reason, who);
            if (n) regNote(who, "invite.disable", id);
            return { ok: true, invite: inviteRow(inviteOf(), true) };
          },
        };
      if (method === "POST" && im[2] === "enable")
        return {
          perm: "registration.manage",
          action: "invite.enable",
          tid: none,
          target: () => id,
          run: (_b, who) => {
            const c = inviteOf();
            if (c.status === "disabled") {
              Object.assign(c, { status: "active", disabled_at: null, disabled_by: null, disabled_reason: null });
              regNote(who, "invite.enable", id);
            }
            return { ok: true, invite: inviteRow(c, true) };
          },
        };
    }
    return null;
  };
  return { regNote, policyView, inviteRow, inviteUses, inviteQuery, opsSpecRegistration };
}

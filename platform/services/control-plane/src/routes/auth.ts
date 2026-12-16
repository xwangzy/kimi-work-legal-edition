/**
 * 账号接口 /v1/auth/*：注册、登录、两步验证、会话、工作空间（不需要设备身份）。
 */
import { type AccountRecord, PERSONAL_DEVICE_NUMBER_MAX, type SessionRecord, clientInfo, coarseNet, codeMac, formatOneTimeCode, hashPassword, locked, newId, normalizeEmail, normalizeOneTimeCode, noteFailure, passwordProblems, sameHex as sameHexStr, sessionLive, sessionView, validName, verifyPassword } from "../accounts.ts";
import { DEVICE_ID_PATTERN, type DeviceCertificate, signAlgOfPublicKey, verifyBytes } from "@zr-legal/keys";
import { type FactorHolder, MFA_PENDING_MS, MFA_SESSION_TRIES, beginEnroll, checkSecondFactor, factorView, finishEnroll, otpauthUri, renewRecovery } from "../totp.ts";
import { INVITE_REJECT, type InviteCode, inviteStatus, normalizeInviteCode } from "../registration.ts";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { REAUTH_MS, type StaffRecord, isStaffId } from "../staff.ts";
import { SMS_PURPOSES, type SmsPurpose, maskPhone, newSmsCode, normalizePhone, sealText, smsCreds, smsDeliveryUnknown, smsLoginAvailable, smsMode, smsProject, submailSendCode } from "../sms.ts";
import { activationCodeMac, certIssuerOf, claimSecretHash, deviceEnrollProofBytes, deviceRecoveryProofBytes, expectedJoinDeviceId, newClaimSecret, normalizeActivationCode, validDisplayName } from "@zr-legal/firm-trust";
import { createPublicKey } from "node:crypto";
import { dayOf } from "../usage-ledger.ts";
import { type ActivationRecord, CLIENT_VERSION_RE, CpError, DAY_MS, DEVICE_NAME_MAX, type TeamInviteRecord, type TenantRecord, deviceNameOf } from "../model.ts";
import type { CpContext, Onboarding } from "./context.ts";

export function createAuthRoutes(cp: CpContext) {
  /**
   * V55 G0①：核对第二因素，不对就抛（先写盘：失败次数与作废的登录不能被出错回滚撤掉）。两层限制：这次登录错满 5 次作废、要重新输密码；
   * 这个人 15 分钟内累计错 10 次锁 15 分钟（与密码的失败计数分开——密码输对不清它）。
   */
  const secondFactorOrThrow = (h: FactorHolder, code: unknown, s: SessionRecord, onReject: (code: string) => void, totpOnly = false): "totp" | "recovery" => {
    const f = h.second_factor;
    if (!f) throw new CpError(409, "mfa_not_enrolled", "还没有绑定两步验证");
    const lk = locked(f, cp.now());
    if (lk) {
      onReject("mfa_locked");
      throw new CpError(423, "mfa_locked", `动态码错误次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试`, { retry_after_s: lk });
    }
    const how = checkSecondFactor(h, cp.mfaKeys, code, cp.now(), totpOnly);
    if (how) {
      s.mfa_tries = 0;
      return how;
    }
    s.mfa_tries = (s.mfa_tries ?? 0) + 1;
    const left = MFA_SESSION_TRIES - s.mfa_tries;
    if (left <= 0) cp.revokeSessions((x) => x.sid === s.sid, "mfa_failed");
    cp.persistNow();
    onReject("mfa_code_invalid");
    if (left <= 0) throw new CpError(401, "mfa_session_ended", "动态码连续输错 5 次，这次登录已作废：请重新输入密码登录");
    throw new CpError(401, "mfa_code_invalid", `动态码不正确：请输入手机上当前显示的 6 位数字（刚用过的要等下一个），还可以试 ${left} 次`, { attempts_left: left });
  };
  /** /v1/auth/mfa/*（网页会话；平台人员与团队管理员共用）：验证、绑定、换恢复码。 */
  const mfaRoute = (res: ServerResponse, method: string, p: string, raw: string, cur: { s: SessionRecord; a: AccountRecord | null; st: StaffRecord | null }): void => {
    const { s, st } = cur;
    const h: FactorHolder = st ?? cp.primaryOf(cur.a!);
    const needed = st ? cp.consoleMfa === "required" : cp.memberMfaNeeded(cur.a!);
    if (s.kind !== "web" || !needed) throw new CpError(403, "mfa_not_needed", "只有平台人员和团队管理员登录网页控制台需要两步验证");
    const note = (action: string, result: string): void => {
      if (st) cp.staffAccessQuiet(st, `staff.${action}`, result, s.sid);
      else if (result === "ok") cp.accountMark(res, cur.a!, `account.${action}`);
      else cp.appendRejected(cur.a!, `account.${action}`, result);
    };
    const b = method === "POST" ? cp.parseJson(raw) : {};
    const passed = (): void => {
      s.mfa_at = cp.iso();
      // 刚用密码（或短信码）加动态码证明过是本人：同时算复核过
      s.reauth_until = cp.iso(cp.now() + REAUTH_MS);
    };
    if (method === "POST" && p === "/v1/auth/mfa/verify") {
      const how = secondFactorOrThrow(h, b.code, s, (c) => note("mfa_verify", `rejected:${c}`));
      passed();
      note(how === "recovery" ? "mfa_recovery_used" : "mfa_verify", "ok");
      return cp.send(res, 200, { ok: true, method: how, mfa: factorView(h, true) });
    }
    // 已绑定的要先过验证并在 10 分钟内复核过，才能换手机或换恢复码
    if (h.second_factor) {
      cp.denyRestricted(cp.mfaRestriction(s, h, true));
      if (!(s.reauth_until && Date.parse(s.reauth_until) > cp.now())) throw new CpError(401, "reauth_required", "请先重新确认身份");
    }
    if (method === "POST" && p === "/v1/auth/mfa/totp/setup") {
      const secret = beginEnroll(h, cp.mfaKeys, cp.now());
      const who = st ? st.email : (cp.viewOf(cur.a!).email ?? cp.phoneOfPerson(cur.a!)?.masked ?? cur.a!.name);
      return cp.send(res, 200, { ok: true, secret, otpauth_uri: otpauthUri(secret, who), expires_at: cp.iso(cp.now() + MFA_PENDING_MS) });
    }
    if (method === "POST" && p === "/v1/auth/mfa/totp/enable") {
      const again = !!h.second_factor;
      const r = finishEnroll(h, cp.mfaKeys, b.code, cp.now());
      if (r === "setup_required") throw new CpError(409, "mfa_setup_required", "绑定二维码已过期（15 分钟内有效）：请重新生成");
      if (r === "invalid") throw new CpError(401, "mfa_code_invalid", "动态码不正确：请核对手机时间，输入当前显示的 6 位数字");
      passed();
      // 换了第二因素：这个人别处的网页登录一律作废
      const ids = st ? new Set([st.aid]) : cp.personAids(cur.a!);
      cp.revokeSessions((x) => ids.has(x.aid) && x.kind === "web" && x.sid !== s.sid, "mfa_changed");
      note(again ? "mfa_replace" : "mfa_enable", "ok");
      if (!st) cp.noteMfa(cur.a!, `${cur.a!.name}${again ? "更换了" : "绑定了"}两步验证`, `时间 ${new Date(cp.now() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ")}。不是他本人操作的，请立即停用他的账号。`);
      return cp.send(res, 200, { ok: true, recovery_codes: r.codes.map(formatOneTimeCode), mfa: factorView(h, true) });
    }
    if (method === "POST" && p === "/v1/auth/mfa/recovery") {
      if (!h.second_factor) throw new CpError(409, "mfa_not_enrolled", "还没有绑定两步验证");
      const codes = renewRecovery(h, cp.mfaKeys);
      note("mfa_recovery_renew", "ok");
      return cp.send(res, 200, { ok: true, recovery_codes: codes.map(formatOneTimeCode), mfa: factorView(h, true) });
    }
    throw new CpError(404, "not_found", "没有这条路由");
  };
  const authRoute = async (req: IncomingMessage, res: ServerResponse, method: string, path: string, p: string, raw: string): Promise<void> => {
    const src = cp.sourceOf(req);
    // ─── 第 62 批：短信验证码（register = 注册前验证手机号；reset = 用手机号找回密码）。不需要会话 ───
    // 第 63 批：login = 验证码登录（手机号须已绑定账号，否则不发）；bind = 登录后绑定 / 更换手机号（要成员账号会话）
    if (method === "POST" && p === "/v1/auth/sms/send") {
      if (!cp.authAllowed(src, "sms", 5)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = cp.parseJson(raw);
      cp.minVersionGate(b.client);
      const purpose = (b.purpose === undefined ? "register" : b.purpose) as SmsPurpose;
      if (!SMS_PURPOSES.includes(purpose)) throw new CpError(400, "sms_purpose_invalid", "验证码用途须为 register、reset、login 或 bind");
      // 绑定要先核会话（没登录的人不该据此知道手机号是否被占用）
      let binder: AccountRecord | null = null;
      if (purpose === "bind") {
        let cur: ReturnType<typeof cp.anySession>;
        try {
          cur = cp.anySession(req);
        } catch (e) {
          return cp.authErr(e);
        }
        if (cur.st || !cur.a) throw new CpError(403, "member_only", "平台人员账号没有手机号可绑定");
        // 第 72 批：手机号只在主账号（人）上
        binder = cp.primaryOf(cur.a);
      }
      // 第 71 批（V45）：这台已登记的电脑上重新登录——不让律师再输一遍手机号：凭本机设备签名，验证码发到这台电脑所属账号绑定的手机号（应答只给打码号）
      const reloginPhone = purpose === "login" && b.relogin === true ? await cp.reloginPhoneOf(req, path, raw) : null;
      const phone = reloginPhone ?? normalizePhone(b.phone);
      if (!phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
      if (purpose === "login" && cp.sms.enabled && !smsLoginAvailable(cp.sms, cp.smsAllowDryRun)) throw new CpError(503, "sms_login_disabled", "手机号验证码登录暂未开放，请用邮箱和密码登录");
      const mode = smsMode(cp.sms, cp.smsAllowDryRun, purpose);
      if (!mode.ok) throw cp.smsFail(mode.code);
      if (mode.mode === "dry_run" && !cp.dryRunReveals(purpose)) throw new CpError(503, "sms_dry_run_restricted", "测试模式只用于注册验证：登录、找回密码与绑定手机号要先配置真实短信通道");
      const pm = cp.phoneMacOf(phone);
      if (purpose === "register") {
        if (cp.catalog.settings.registration === "closed") throw new CpError(403, "registration_closed", "暂不开放注册，请联系中软开通");
        if (cp.accountByPhone.has(pm)) throw cp.smsProbeReject(src, new CpError(409, "phone_taken", "这个手机号已注册，请直接登录（忘记密码可用手机号找回）"));
      } else if (purpose === "login") {
        // 没注册的手机号不发登录码（不花短信费，律师立刻知道要先注册）；注册发码本来就会回 phone_taken，这里不额外泄露，另有来源每小时查询上限
        const holder = cp.accounts.get(cp.accountByPhone.get(pm) ?? "");
        if (!holder) throw cp.smsProbeReject(src, new CpError(404, "phone_not_registered", cp.PHONE_NOT_REGISTERED));
        // 第 72 批：按人判断——这个人还有可用的工作空间就发
        if (!cp.personActive(holder)) throw cp.smsProbeReject(src, new CpError(403, "account_disabled", "账号已停用，请联系管理员"));
      } else if (purpose === "bind") {
        if (binder!.phone?.mac === pm) throw new CpError(409, "phone_same", "这个手机号已经绑定在你的账号上");
        const other = cp.accountByPhone.get(pm);
        if (other && other !== binder!.aid) throw cp.smsProbeReject(src, new CpError(409, "phone_taken", "这个手机号已绑定在别的账号上：请换一个手机号"));
      }
      cp.smsBudget(pm, src);
      cp.smsIpNote(src);
      const reply = { ok: true, purpose, phone: maskPhone(phone), code_length: cp.sms.code_length, expires_in_s: cp.sms.ttl_minutes * 60, resend_after_s: cp.sms.resend_seconds };
      // 找回密码：手机号没有对应的有效账号时照样回“已发送”（不泄露手机号是否注册），不发短信、不记验证码
      const holder = purpose === "reset" ? cp.accounts.get(cp.accountByPhone.get(pm) ?? "") : undefined;
      if (purpose === "reset" && (!holder || !cp.personActive(holder))) return cp.sendRaw(res, 200, reply);
      const code = newSmsCode(cp.sms.code_length);
      const rec = cp.issueSmsCode(purpose, pm, code);
      const logBase = { at: cp.iso(), purpose, phone: maskPhone(phone), by: null };
      if (mode.mode === "dry_run") {
        // 只在允许 dry-run 的部署（非生产）：验证码随应答返回，不写日志、不发短信
        cp.logSms({ ...logBase, result: "dry_run", code: null, provider_code: null });
        return cp.send(res, 200, { ...reply, dry_run: true, debug_code: code });
      }
      const creds = smsCreds(cp.sms, cp.sealKey);
      if (!creds) {
        cp.reg.smsCodes.delete(rec.id);
        throw cp.smsFail("sms_not_configured");
      }
      // 先落盘再等短信平台（等待期间别的请求失败回滚，不会把这条验证码与额度占用撤掉）
      cp.persistNow();
      const r = await cp.outsideLock(submailSendCode(creds, { to: phone, project: smsProject(cp.sms, purpose)!, code, signName: cp.sms.sign_name!, ttlMinutes: cp.sms.ttl_minutes }, cp.smsOpts));
      // 第 75 批（V49，O-2）：超时 = 不知道发没发出（12-02 线上真实发生：律师收到了码，可码已被删、用不了）。验证码保留、
      // 同号间隔与每日次数照常占用（不放宽），答复如实带 delivery: "unconfirmed"，律师端写“可能已发出，收到即可用；没收到请稍后重试”。
      // 旧客户端不认这一项，按“已发送”显示倒计时与验证码框——收到的码同样能用。明确失败（赛邮云回了错误 / 连不上）才作废验证码
      if (!r.ok && smsDeliveryUnknown(r.code)) {
        cp.logSms({ ...logBase, result: "unconfirmed", code: r.code, provider_code: r.provider_code });
        cp.persistNow();
        return cp.send(res, 200, { ...reply, delivery: "unconfirmed" });
      }
      if (!r.ok) {
        cp.reg.smsCodes.delete(rec.id);
        cp.logSms({ ...logBase, result: "failed", code: r.code, provider_code: r.provider_code });
        cp.persistNow();
        throw cp.smsFail(r.code);
      }
      cp.logSms({ ...logBase, result: "sent", code: null, provider_code: null });
      return cp.send(res, 200, reply);
    }
    if (method === "POST" && p === "/v1/auth/register") {
      if (!cp.authAllowed(src, "register", 10)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = cp.parseJson(raw);
      cp.minVersionGate(b.client);
      const set = cp.catalog.settings;
      if (set.registration === "closed") throw new CpError(403, "registration_closed", "暂不开放注册，请联系中软开通");
      const email = normalizeEmail(b.email);
      if (!email) throw new CpError(400, "email_invalid", "邮箱格式不对");
      if (!validName(b.name)) throw new CpError(400, "name_invalid", "请填写姓名（1–40 个字符）");
      const probs = passwordProblems(b.password, email);
      if (probs.length) throw new CpError(400, "password_weak", `密码需要：${probs.join("、")}`, { rules: probs });
      if (cp.emailTaken(email)) throw new CpError(409, "email_taken", "这个邮箱已注册，请直接登录（忘记密码可找回）");
      // 第 62 批：手机号（策略要求时必填；不要求时也可以填，填了就要验证）
      const phoneIn = typeof b.phone === "string" && b.phone.trim() !== "" ? b.phone : null;
      if (set.phone_required === true && phoneIn === null) throw new CpError(400, "phone_required", "请填写手机号并获取短信验证码");
      const phone = phoneIn === null ? null : normalizePhone(phoneIn);
      if (phoneIn !== null && !phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
      const pm = phone ? cp.phoneMacOf(phone) : null;
      // 第 63 批安全审查：“手机号已注册”放到核对验证码之后——注册验证码只会发给没注册的号，拿不到码的人从这里探不出手机号是否注册
      if (phone && !(typeof b.sms_code === "string" && b.sms_code.trim() !== "")) throw new CpError(400, "sms_code_required", "请填写短信验证码");
      const name = String(b.name).trim();
      let t: TenantRecord;
      let role: AccountRecord["role"];
      let slug: string;
      let via: AccountRecord["created_via"];
      let claim: Record<string, unknown> | null = null;
      // 回给客户端的成员姓名（第 54 批真实联调）：凭成员邀请码注册时用管理员写在邀请上的姓名——新电脑把它算进入组申请的 HMAC，
      // 管理员电脑按本机邀请记录的姓名核对；回成律师注册时自己填的名字，两边一不同，正当申请就显示“在传送中被改动过，不要批准”。
      // 与“直接输入码”的兑换接口（/v1/activation/redeem 回 r.member.name）一致。
      // 第 56 批（真实流程验收）：凭成员邀请码注册的，账号显示名也用邀请上的姓名——原先账号留律师自己填的名字，
      // 同一个人在管理员的成员页叫“李律师”、在用量明细和他自己的界面叫另一个名字。一个成员在本所只有一个名字：管理员批准的那个。
      let memberName = name;
      const hasCode = typeof b.code === "string" && b.code.trim() !== "";
      // 第 72 批（契约 §3.3）：未注册的人凭团队邀请码注册——主账号直接建在该团队（不建个人空间）。码错、过期、已用统一 invite_invalid
      const teamCode = typeof b.team_invite_code === "string" && b.team_invite_code.trim() !== "" ? b.team_invite_code : null;
      if (teamCode && hasCode) throw new CpError(400, "code_conflict", "团队邀请码与开通码不能同时填写");
      let tinv: { t: TenantRecord; r: TeamInviteRecord } | null = teamCode ? cp.findTeamInvite(src, teamCode) : null;
      // 第 62 批：先只查码、不改状态（短信验证码一核对就作废，码不对不能白白耗掉验证码）；核对验证码之后才占用码
      let act: { ht: TenantRecord; r: ActivationRecord } | null = null;
      let inv: InviteCode | null = null;
      if (hasCode) {
        // 开通码（20 位）或邀请码的控制面段（邀请码的本机核对段留在客户端，用于入组申请的 HMAC）
        const code = normalizeActivationCode(b.code);
        if (code) {
          const mac = activationCodeMac(cp.codePepper, code);
          const ix = cp.codeIndex.get(mac);
          const ht = ix ? cp.tenants.get(ix.tid) : undefined;
          const r = ix && ht ? ht.activations.get(ix.id) : undefined;
          if (!ht || !r || r.via_account || !cp.sameHex(r.code_mac, mac) || !cp.redeemable(ht, r)) throw new CpError(400, "code_invalid", "开通码或邀请码不正确或已失效，请向发码人重新获取");
          if (!cp.licenseValid(ht)) throw new CpError(402, "license_expired", "律所订阅已到期，请联系中软开通");
          if (r.kind === "founder" && (ht.root_public_key_pem || [...cp.accounts.values()].some((x) => x.tid === ht.tid && x.role === "admin"))) throw new CpError(400, "code_invalid", "开通码或邀请码不正确或已失效，请向发码人重新获取");
          if (cp.accountOfMember(ht.tid, `usr_${ht.tid.slice(4)}_${r.member.slug}`)) throw new CpError(409, "member_taken", "这份邀请对应的成员已有账号：请用那个账号登录");
          act = { ht, r };
        } else {
          // 第 62 批：平台注册邀请码（12 位，运营按批次发；凭它开一家试用律所）
          const ic = normalizeInviteCode(b.code);
          const c = ic ? cp.reg.inviteByCode(cp.codePepper, ic) : undefined;
          if (!c) throw new CpError(400, "code_invalid", "邀请码或开通码不正确，请核对后重新输入");
          const st = inviteStatus(c, cp.now());
          if (st !== "available") throw new CpError(INVITE_REJECT[st].status, INVITE_REJECT[st].code, INVITE_REJECT[st].message);
          inv = c;
        }
      } else if (set.registration === "code" && !tinv) throw new CpError(403, "code_required", "请输入邀请码或律所发给你的开通码");
      // 短信验证码：通过即作废（一次性）；核对通过之后才说手机号是否已被占用（发码之后被别人抢先注册的少见情形）
      if (phone) cp.consumeSmsCode("register", phone, b.sms_code);
      if (pm && cp.accountByPhone.has(pm)) throw new CpError(409, "phone_taken", "这个手机号已注册，请直接登录（忘记密码可用手机号找回）");
      if (tinv) {
        // 核对验证码之后再看一次（期间被撤销或被别人用掉）
        tinv = cp.findTeamInvite(src, teamCode!, false, phone ? maskPhone(phone) : null);
        t = tinv.t;
        role = tinv.r.role;
        // 安全审查 P2-4：由团队邀请新建的成员身份，成员标识用随机串（不从邮箱派生：成员编号进证书与全所设备目录）
        slug = cp.newMemberSlug(t, null);
        via = "team_invite";
        memberName = tinv.r.name;
      } else if (act) {
        const { ht, r } = act;
        t = ht;
        slug = r.member.slug;
        role = r.kind === "founder" ? "admin" : r.member.role;
        via = r.kind === "founder" ? "founder_code" : "invite_code";
        const secret = newClaimSecret();
        r.status = "claimed";
        r.claim_hash = claimSecretHash(secret);
        r.claimed_at = cp.iso();
        r.first_claimed_at = r.first_claimed_at ?? r.claimed_at;
        r.redeem_count = (r.redeem_count ?? 0) + 1;
        if (r.kind === "member" && r.member.name) memberName = r.member.name;
        claim = { kind: r.kind, tid: t.tid, activation_id: r.id, claim_secret: secret, firm: cp.orgOf(t.tid), member: { slug, name: memberName, role } };
      } else {
        const orgName = typeof b.org_name === "string" && validDisplayName(b.org_name.trim()) ? b.org_name.trim() : `${name}的工作室`.slice(0, 40);
        // 注册邀请码原子占用：与建律所、建账号在同一段同步代码里（没有 await），并发注册时后到的看到“已用完”
        const batch = inv ? cp.reg.batches.get(inv.batch_id) : undefined;
        if (inv) {
          const st = inviteStatus(inv, cp.now());
          if (st !== "available") throw new CpError(INVITE_REJECT[st].status, INVITE_REJECT[st].code, INVITE_REJECT[st].message);
          inv.used += 1;
        }
        try {
          const plan = batch?.plan && cp.catalog.plans.some((x) => x.id === batch.plan) ? batch.plan : set.trial_plan;
          t = cp.viaRoute(() => cp.ops.createTenant({ tid: cp.newFirmTid(email), edition: "team", seats: batch?.trial_seats ?? set.trial_seats, subscriptionDays: batch?.trial_days ?? set.trial_days, plan, name: orgName, activationRequired: true, accountsRequired: true, createdVia: "self" }));
        } catch (e) {
          if (inv) inv.used -= 1;
          throw e;
        }
        role = "admin";
        slug = cp.newMemberSlug(t, email);
        via = "self";
      }
      const aid = newId("acc");
      const a: AccountRecord = {
        aid,
        email,
        name: via === "invite_code" || via === "team_invite" ? memberName : name,
        status: "active",
        disabled_reason: null,
        tid: t.tid,
        member_slug: slug,
        role,
        pw: hashPassword(String(b.password)),
        pw_changed_at: cp.iso(),
        created_at: cp.iso(),
        created_via: via,
        last_login_at: cp.iso(),
        failed: { count: 0, first_at: null, locked_until: null },
        device_limit: null,
        quota_limit: null,
        // 第 62 批：验证过的手机号（存储也打码：HMAC + 打码 + 密文）与注册邀请码
        ...(phone && pm ? { phone: { mac: pm, masked: maskPhone(phone), sealed: sealText(cp.sealKey, phone, `kwl-account-phone/1\n${aid}`), verified_at: cp.iso() } } : {}),
        ...(inv ? { invite_id: inv.id } : {}),
        // 第 74 批（D-329）：试用按人只给一次——自助注册与凭平台注册邀请码注册（都开试用律所）记下时刻；凭团队邀请、开通码、成员邀请码注册的记 null（没领过）
        trial_granted_at: via === "self" ? cp.iso() : null,
      };
      cp.accounts.set(a.aid, a);
      cp.indexAccount(a);
      if (inv) inv.uses.push({ at: cp.iso(), aid: a.aid, tid: t.tid });
      if (tinv) Object.assign(tinv.r, { status: "accepted", accepted_by: a.aid, accepted_at: cp.iso() });
      const kind = clientInfo(b.client).platform === "web" ? "web" : "desktop";
      const { token, rec } = cp.newSession(a, kind, null, b.client);
      const base = { tid: t.tid, firm: cp.orgOf(t.tid), member: { slug, name: memberName, role }, devices_used: 0, device_limit: cp.deviceLimitOf(a) };
      // 网页注册（kind = web）不生成认领凭据：律师之后在客户端登录时才生成（第 47 批，同登录）
      const onb: Onboarding = claim
        ? claim.kind === "founder"
          ? { state: "needs_founder_setup", ...base, claim }
          : { state: "needs_device_join", ...base, device_id: expectedJoinDeviceId(t.tid.slice(4), slug), claim, via: "invite_code" }
        : cp.onboardingOf(a, null, kind !== "web");
      cp.accountMark(res, a, "account.register");
      if (tinv) cp.auditCtx.get(res)!.extra = [{ tid: t.tid, actor: { kind: "account", id: a.aid }, action: "team.invite_accept", target: tinv.r.id }];
      return cp.send(res, 200, cp.authResult(a, token, rec, onb));
    }
    if (method === "POST" && p === "/v1/auth/login") {
      if (!cp.authAllowed(src, "login", 20)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = cp.parseJson(raw);
      cp.minVersionGate(b.client);
      // 第 68 批（V42）：设备签名先于核对验证码 / 密码——签名不成立（设备已移除、未登记、本机时钟偏差）时在这里就答复，
      // 不耗掉一次性的短信验证码、不计密码错误次数；客户端据此改为不带签名再登录一次（换账号时上一个账号的电脑可能已被移除）
      const dev = await cp.optionalDevice(req, path, raw);
      // 第 71 批（V45）：已登记的电脑重新登录用验证码——手机号由本机设备签名对应的账号得出（发码时同一口径），律师只填验证码
      if (b.relogin === true && b.email === undefined && b.phone === undefined) {
        const dt = dev ? cp.tenantOfDevice(dev) : null;
        if (!dev || !dt) throw new CpError(401, "device_auth_missing", "这台电脑还没有登记：请填写手机号获取验证码");
        b.phone = cp.phoneOfDevice(dt, dev);
      }
      // 第 63 批：验证码登录（给 phone + sms_code、不给 email）。核对身份之后与密码登录走同一段代码（设备签名、改绑、onboarding、会话）
      const byPhone = b.email === undefined && typeof b.phone === "string";
      let a: AccountRecord;
      if (byPhone) {
        if (!cp.loginUsable()) throw new CpError(503, "sms_login_disabled", "手机号验证码登录暂未开放，请用邮箱和密码登录");
        const phone = normalizePhone(b.phone);
        if (!phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
        if (!(typeof b.sms_code === "string" && b.sms_code.trim() !== "")) throw new CpError(400, "sms_code_required", "请填写短信验证码");
        // 安全审查：手机号没有账号时与“没有有效验证码”同样回答（是否注册只在发码时说，那里有查询上限）
        const pa = cp.accounts.get(cp.accountByPhone.get(cp.phoneMacOf(phone)) ?? "");
        if (!pa) throw new CpError(400, "sms_code_expired", "验证码已过期或已使用，请重新获取");
        // 一次性：通过即作废；输错计入本码次数（用完作废）。密码锁定不挡验证码登录（持有手机即本人，成功后清零失败计数）
        cp.consumeSmsCode("login", phone, b.sms_code);
        a = pa;
      } else {
        const email = normalizeEmail(b.email);
        const stf = email ? cp.staff.get(cp.staffByEmail.get(email) ?? "") : undefined;
        if (stf) return cp.staffLogin(res, stf, b, src);
        // 第 69 批（V43）：密码登录也认验证过的手机号（律师多数用手机号注册，记得的是手机号）——“邮箱”一栏填的是 11 位手机号时按手机号找账号；
        // 锁定、失败计数、来源限流与邮箱完全相同，找不到与密码错同样回答（不泄露手机号是否注册）。平台人员只认邮箱
        const phoneId = !email && typeof b.email === "string" && !b.email.includes("@") ? normalizePhone(b.email) : null;
        const ea = email ? cp.accounts.get(cp.accountByEmail.get(email) ?? "") : phoneId ? cp.accounts.get(cp.accountByPhone.get(cp.phoneMacOf(phoneId)) ?? "") : undefined;
        if (ea) {
          const lk = locked(ea, cp.now());
          if (lk) throw new CpError(423, "account_locked", `密码错误次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试，或找回密码`, { retry_after_s: lk });
        }
        const ok = verifyPassword(b.password, ea?.pw ?? null);
        if (!ea || !ok) {
          if (ea) {
            noteFailure(ea, cp.now());
            cp.persistNow();
          }
          throw new CpError(401, "auth_invalid", ea && !ea.pw ? "这个账号还没有设置密码：请用管理员给你的设置码设置密码" : phoneId ? "手机号或密码不正确" : "邮箱或密码不正确");
        }
        a = ea;
      }
      // 第 72 批（契约 §2.1）：上面认证的是人（主账号）；进入哪个工作空间按 pickWorkspace（只有一个工作空间时与原来完全相同）
      const person = a;
      a = cp.pickWorkspace(person, dev);
      // 恢复时设备可能验不过，以登录者本人有效的工作空间成员关系选择目标。
      if (!dev && b.recovery_workspace && typeof b.recovery_workspace === "object") {
        const { tid, member_slug } = b.recovery_workspace as Record<string, unknown>;
        const target = typeof tid === "string" && typeof member_slug === "string" ? cp.accountOfMember(tid, `usr_${tid.slice(4)}_${member_slug}`) : undefined;
        if (target && target.tid === tid && target.member_slug === member_slug && target.status === "active" && cp.samePerson(person, target) && cp.tenants.has(target.tid)) a = target;
      }
      // 第 56 批（真实流程验收查出的死路）：凭邀请码注册的账号绑在那份邀请的成员编号上；管理员拒绝了那次申请、重新发邀请后，
      // 新邀请是另一个成员编号——获批的电脑属于“新成员”，账号还绑着“从未入组的旧成员”，登录报“这台电脑已登记为本所另一位成员”，
      // 而同一个邮箱又不能再注册：这个人永远进不来。改绑条件（全部满足）：同一家律所；账号原来的成员从未入组（没有登记过任何设备、
      // 没有席位）；这台已登记的电脑的成员还没有账号；角色一致。信任根不变：电脑是管理员按核对码批准的，账号只是跟到获批的成员上。
      let rebound = false;
      // 第 68 批（安全复核 C-4）：能换账号的客户端（登录体带 account_switch）不再改绑——换人登录成了正常流程，改绑会让同所一位从未入组的同事
      // 在一位没有账号的成员的电脑上“变成”那位成员、打开那位成员的本机档案；这类客户端上本人照常可以按新电脑登记（团队成员经管理员批准），不再是死路
      if (dev && dev.cert.memberId !== cp.uidOfAccount(a) && b.account_switch !== true) {
        const t = cp.tenants.get(a.tid)!;
        const oldUid = cp.uidOfAccount(a);
        const prefix = `usr_${t.tid.slice(4)}_`;
        const neverJoined = ![...t.devices.values()].some((d) => d.cert.memberId === oldUid) && !t.seatsByUser.has(oldUid);
        if (t.devices.get(dev.cert.deviceId) === dev && dev.cert.memberId.startsWith(prefix) && neverJoined && !cp.accountOfMember(t.tid, dev.cert.memberId) && dev.cert.role === a.role) {
          const slug = dev.cert.memberId.slice(prefix.length);
          cp.accountByMember.delete(cp.memberKey(t.tid, oldUid));
          a.member_slug = slug;
          const invited = [...t.activations.values()].find((x) => x.kind === "member" && x.member.slug === slug)?.member.name;
          if (invited) a.name = invited;
          cp.indexAccount(a);
          rebound = true;
        }
      }
      // 第 68 批（V42，D-294）：取消“一台电脑只许一位成员”——签名的设备不是这个账号的（同一台电脑上另一个账号的档案在签名）时，
      // 不再拒绝登录（原 409 device_mismatch），当作没有设备：会话不绑它、onboarding 按这个账号自己的设备策略给出；
      // 这台电脑上若已有这个账号的档案，由客户端打开那个档案（会话在那个档案第一次同步时绑定它自己的设备）
      const own = dev && cp.tenants.get(a.tid)!.devices.get(dev.cert.deviceId) === dev && dev.cert.memberId === cp.uidOfAccount(a) ? dev : null;
      a.failed = { count: 0, first_at: null, locked_until: null };
      a.last_login_at = cp.iso();
      if (person !== a) {
        person.failed = { count: 0, first_at: null, locked_until: null };
        person.last_login_at = a.last_login_at;
      }
      if (person.last_workspace !== a.aid && (person !== a || person.last_workspace !== undefined)) person.last_workspace = a.aid;
      const kind = clientInfo(b.client).platform === "web" ? "web" : "desktop";
      // 第 68 批（安全复核 C-1）：签名的是这台电脑上别的账号的设备时，先不签发入组认领（签发会撤掉这个账号在别的新电脑上等批准的申请）——
      // 这台电脑上可能已有这个账号的档案（客户端直接切过去）；真要为它登记新设备时，客户端再用这次会话调 /v1/auth/onboarding 取认领
      const onb = cp.onboardingOf(a, own, kind !== "web" && !(dev && !own));
      // 第 71 批（D-298）：已登记的电脑只在有名额时（ready）才把会话绑上它；同时登录已满时会话先不绑，由本人选一台退出登录后经 /v1/auth/onboarding 再绑。
      // 判定与绑定在同一段同步代码里（控制面单进程），两台电脑同时登录不会都占上最后一个名额
      const { token, rec } = cp.newSession(a, kind, own && onb.state === "ready" ? own.cert.deviceId : null, b.client);
      if (kind === "desktop" && byPhone) rec.device_recovery = null;
      // 第 68 批（安全复核 C-2）：电脑数已满时给这次会话一张一次性票据（只这一种情况）：凭它免密让一台退出登录或移除一台。第 71 批：已登记的电脑重新登录满额时同样给
      if (onb.state === "device_limit" && kind === "desktop") rec.limit_unbind = 1;
      // 第 66 批（V40）：最近登录（“登录过的电脑”、短时多地判断）
      cp.noteLogin(a, req, "login", own ? own.cert.deviceId : null, b.client);
      cp.accountMark(res, a, byPhone ? "account.login_sms" : "account.login");
      // 改绑的审计随本次应答一起写（send 里“先审计、再落盘、再回复”）：不在最后一道检查之前先记“ok”（云端审计 2-B）
      if (rebound) cp.auditCtx.get(res)!.extra = [{ tid: a.tid, actor: { kind: "account", id: a.aid }, action: "account.rebind", target: a.aid }];
      return cp.send(res, 200, cp.authResult(a, token, rec, onb));
    }
    if (method === "POST" && p === "/v1/auth/password-reset/request") {
      if (!cp.authAllowed(src, "reset", 5)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = cp.parseJson(raw);
      const email = normalizeEmail(b.email);
      const a = email ? cp.accounts.get(cp.accountByEmail.get(email) ?? "") : undefined;
      if (a && cp.o.mailer && a.email && cp.personActive(a)) {
        const c = cp.issueAccountCode(a, "email_reset", 15 * 60_000, null);
        cp.persistNow();
        try {
          await cp.outsideLock(cp.o.mailer.send(a.email, "Kimi Work 法律版：找回密码验证码", `你的验证码是 ${c.code}，15 分钟内有效。如果不是你本人操作，请忽略这封邮件。`));
        } catch {
          // 发送失败不改变应答（不泄露账号是否存在）
        }
      }
      return cp.sendRaw(res, 202, { ok: true, channel: cp.o.mailer ? "email" : "admin", message: cp.o.mailer ? "如果这个邮箱已注册，验证码已发到邮箱（15 分钟内有效）" : "请联系律所管理员或中软客服获取重置码" });
    }
    if (method === "POST" && p === "/v1/auth/password-reset/confirm") {
      if (!cp.authAllowed(src, "reset-confirm", 10)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = cp.parseJson(raw);
      // 第 62 批：用手机号找回（先经 /v1/auth/sms/send purpose=reset 取验证码）。先查密码规则再核对验证码（密码不合格不耗掉验证码）
      if (b.phone !== undefined && b.email === undefined) {
        const phone = normalizePhone(b.phone);
        if (!phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
        const pa = cp.accounts.get(cp.accountByPhone.get(cp.phoneMacOf(phone)) ?? "");
        if (!pa || !cp.personActive(pa)) throw new CpError(400, "sms_code_invalid", "验证码不正确");
        const pp = passwordProblems(b.password, pa.email);
        if (pp.length) throw new CpError(400, "password_weak", `密码需要：${pp.join("、")}`, { rules: pp });
        cp.consumeSmsCode("reset", phone, b.code);
        pa.pw = hashPassword(String(b.password));
        pa.pw_changed_at = cp.iso();
        pa.failed = { count: 0, first_at: null, locked_until: null };
        // 第 72 批：密码是这个人的——撤这个人全部工作空间的会话
        const ids = cp.personAids(pa);
        cp.revokeSessions((x) => ids.has(x.aid), "password_reset");
        cp.accountMark(res, pa, "account.password_reset");
        return cp.send(res, 200, { ok: true });
      }
      const email = normalizeEmail(b.email);
      // 成员账号或平台人员（第 46 批：人员的设置码 / 重置码同一张码表）；停用的人员不能借此重新进来
      const stf = email ? cp.staff.get(cp.staffByEmail.get(email) ?? "") : undefined;
      const a: AccountRecord | StaffRecord | undefined = (email ? cp.accounts.get(cp.accountByEmail.get(email) ?? "") : undefined) ?? (stf && stf.status === "active" ? stf : undefined);
      const code = normalizeOneTimeCode(b.code);
      const fail = () => new CpError(400, "code_invalid", "验证码或重置码不正确或已过期");
      if (!a || !code) throw fail();
      const live = [...cp.codes.values()].filter((c) => c.aid === a.aid && !c.used_at && Date.parse(c.expires_at) > cp.now() && c.attempts < 5);
      const hit = live.find((c) => sameHexStr(c.mac, codeMac(cp.accountPepper, c.purpose, a.aid, code)));
      if (!hit) {
        for (const c of live) c.attempts += 1;
        cp.persistNow();
        throw fail();
      }
      const probs = passwordProblems(b.password, a.email);
      if (probs.length) throw new CpError(400, "password_weak", `密码需要：${probs.join("、")}`, { rules: probs });
      a.pw = hashPassword(String(b.password));
      a.pw_changed_at = cp.iso();
      a.failed = { count: 0, first_at: null, locked_until: null };
      hit.used_at = cp.iso();
      const rids = isStaffId(a.aid) ? new Set([a.aid]) : cp.personAids(a as AccountRecord);
      cp.revokeSessions((x) => rids.has(x.aid), "password_reset");
      if (isStaffId(a.aid)) {
        cp.staffAccessQuiet(a as StaffRecord, hit.purpose === "setup" ? "staff.password_setup" : "staff.password_reset", "ok");
        cp.consumeBootstrapFile((a as StaffRecord).email);
        return cp.send(res, 200, { ok: true, kind: "staff" });
      }
      cp.accountMark(res, a as AccountRecord, hit.purpose === "setup" ? "account.password_setup" : "account.password_reset");
      return cp.send(res, 200, { ok: true });
    }
    // 以下要求会话（成员账号或平台人员）
    let cur: ReturnType<typeof cp.anySession>;
    try {
      cur = cp.anySession(req);
    } catch (e) {
      return cp.authErr(e);
    }
    if (p.startsWith("/v1/auth/mfa/")) return mfaRoute(res, method, p, raw, cur);
    if (cur.st) return cp.staffAuthRoute(res, method, p, raw, cur.s, cur.st);
    const s = cur.s;
    const a = cur.a!;
    // 第 72 批：凭证（密码、手机号）在主账号（人）上；会话账号 a 是当前工作空间
    const pa = cp.primaryOf(a);
    // V55 G0①：没过第二因素的管理员网页登录，只能看本人（不含律所与电脑）、换工作空间、退出
    const restricted = cp.memberRestriction(s, a);
    if (restricted) {
      if (method === "GET" && p === "/v1/auth/me") return cp.send(res, 200, { ok: true, kind: "member", account: { aid: a.aid, name: a.name }, session: { ...sessionView(s, s.sid), restricted }, mfa: factorView(pa, true) });
      if (!(p === "/v1/auth/logout" || p === "/v1/auth/workspaces" || p === "/v1/auth/workspaces/switch")) cp.denyRestricted(restricted);
    }
    if (method === "POST" && p === "/v1/auth/reauth") {
      const b = cp.parseJson(raw);
      const factor = s.kind === "web" && cp.memberMfaNeeded(a) && !!pa.second_factor;
      const lk = locked(pa, cp.now());
      if (lk) throw new CpError(423, "account_locked", `密码错误次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试`, { retry_after_s: lk });
      if (!factor && !pa.pw) throw new CpError(409, "password_not_set", "你还没有设置登录密码：请先在登录页用“忘记密码”设置一个，再做这项操作");
      // 用手机号验证码登录、从没设过密码的管理员：只核动态码
      if (!(factor && !pa.pw) && !verifyPassword(b.password, pa.pw)) {
        noteFailure(pa, cp.now());
        cp.persistNow();
        throw new CpError(401, "reauth_invalid", "密码不正确");
      }
      if (factor) secondFactorOrThrow(pa, b.code, s, (c) => cp.appendRejected(a, "account.reauth", `rejected:${c}`));
      s.reauth_until = cp.iso(cp.now() + REAUTH_MS);
      return cp.send(res, 200, { ok: true, reauth_until: s.reauth_until });
    }
    if (method === "GET" && p === "/v1/auth/me") {
      const t = cp.tenantOf(a.tid);
      const devs = cp.accountDevices(a);
      const sumById = new Map(cp.deviceSummaries(a, devs).map((x) => [x.device_id, x]));
      const dev = s.device_id ? (t.devices.get(s.device_id) ?? null) : null;
      return cp.sendRaw(res, 200, {
        ok: true,
        kind: "member",
        firm: { tid: t.tid, slug: t.tid.slice(4), name: t.name ?? t.tid.slice(4), role: a.role },
        account: { ...cp.viewOf(a), device_limit: cp.deviceLimitOf(a) },
        session: { ...sessionView(s, s.sid), restricted: null, reauth_until: s.reauth_until ?? null },
        mfa: s.kind === "web" ? { ...factorView(pa, cp.memberMfaNeeded(a)), has_password: pa.pw !== null } : null,
        // V55 G0⑦：成员编号、是不是风控（控制台据此给“风控与审计”）与未读通知数
        member_uid: cp.uidOfAccount(a),
        risk: cp.gov.isRisk(t, cp.uidOfAccount(a)),
        notices_unread: cp.gov.noticesFor(t, cp.uidOfAccount(a)).unread,
        onboarding: dev && !dev.revoked_at ? { state: "ready", tid: t.tid, device_id: dev.cert.deviceId, ...cp.guideOf(a) } : null,
        // 第 72 批（契约 §2.1、§4、§7）：人、当前工作空间、全部工作空间；这台电脑证书的签发者（firm_root / account_ca）
        ...cp.workspaceFields(a),
        device_issuer: dev ? certIssuerOf(dev.cert) : null,
        // 第 69 批（D-297）：每台另给平台与最近使用时刻（deviceSummaries，与电脑数已满时的列表同一口径）
        // 第 71 批（D-298）：另给 state（登录中 / 已退出登录 / 已移除）与被让出的时刻；登录中的在前；顶层给登录中台数与上限
        devices: devs
          .map((d) => ({ device_id: d.cert.deviceId, name: d.name ?? null, registered_at: d.registered_at, revoked_at: d.revoked_at, client_version: d.client_version ?? null, last_seen_on: d.client_seen_on ?? null, platform: sumById.get(d.cert.deviceId)?.platform ?? null, last_seen_at: sumById.get(d.cert.deviceId)?.last_seen_at ?? null, current: d.cert.deviceId === s.device_id, issuer: certIssuerOf(d.cert), session: cp.liveSessionsOf(a.aid).some((x) => x.device_id === d.cert.deviceId) ? "active" : "none", state: sumById.get(d.cert.deviceId)?.state ?? (d.revoked_at ? "revoked" : "signed_out"), signed_out_at: sumById.get(d.cert.deviceId)?.signed_out_at ?? null }))
          .sort((x, y) => (x.state === "signed_in" ? 0 : x.state === "signed_out" ? 1 : 2) - (y.state === "signed_in" ? 0 : y.state === "signed_out" ? 1 : 2)),
        devices_signed_in: cp.signedInDevices(a).length,
        sessions: cp.liveSessionsOf(a.aid).map((x) => cp.sessionViewOf(x, s.sid)),
        // 第 66 批（V40）：个人账号（新电脑直接登录；第 68 批起台数按云端配置）与最近 5 次登录（时刻、类型、设备编号、平台、粗粒度网段）
        personal: cp.personalAuto(t),
        recent_logins: (a.logins ?? []).slice(0, 5),
      });
    }
    // ─── 第 72 批（契约 §2.2～§2.3）：一个人的工作空间列表与切换 ───
    if (method === "GET" && p === "/v1/auth/workspaces") {
      const f = cp.workspaceFields(a);
      return cp.sendRaw(res, 200, { ok: true, person: f.person, workspaces: f.workspaces });
    }
    if (method === "POST" && p === "/v1/auth/workspaces/switch") {
      // 限流与登录同桶
      if (!cp.authAllowed(cp.sourceOf(req), "login", 20)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = cp.parseJson(raw);
      cp.minVersionGate(b.client);
      const dev = await cp.optionalDevice(req, path, raw);
      const x = typeof b.aid === "string" ? cp.accounts.get(b.aid) : undefined;
      // 不区分“不存在”与“不是你的”
      if (!x || !cp.samePerson(x, a) || x.status !== "active" || !cp.tenants.has(x.tid)) throw new CpError(404, "workspace_not_found", "没有这个工作空间");
      const out = cp.enterWorkspace(req, x, s.kind, dev, b.client, s);
      cp.auditCtx.set(res, { entry: { tid: x.tid, actor: { kind: "account", id: pa.aid }, action: "account.workspace_switch", target: x.aid }, written: false });
      return cp.send(res, 200, out);
    }
    if (method === "POST" && p === "/v1/auth/logout") {
      cp.revokeSessions((x) => x.sid === s.sid, "logout");
      cp.accountMark(res, a, "account.logout");
      return cp.send(res, 200, { ok: true });
    }
    if (method === "POST" && p === "/v1/auth/password") {
      const b = cp.parseJson(raw);
      if (!verifyPassword(b.current, pa.pw)) {
        noteFailure(pa, cp.now());
        cp.persistNow();
        throw new CpError(401, "auth_invalid", "当前密码不正确");
      }
      const probs = passwordProblems(b.next, pa.email);
      if (probs.length) throw new CpError(400, "password_weak", `密码需要：${probs.join("、")}`, { rules: probs });
      pa.pw = hashPassword(String(b.next));
      pa.pw_changed_at = cp.iso();
      const ids = cp.personAids(a);
      const n = cp.revokeSessions((x) => ids.has(x.aid) && x.sid !== s.sid, "password_changed");
      cp.accountMark(res, a, "account.password_change");
      return cp.send(res, 200, { ok: true, other_sessions_revoked: n });
    }
    // 第 63 批：绑定 / 更换手机号（先经 /v1/auth/sms/send purpose=bind 取验证码）。
    // 安全审查：绑定与换绑都要当前密码（凭据变更一律要密码——否则偷到一次会话就能给账号加上一个可登录、可找回密码的手机号）；
    // 先核密码、再核验证码（密码错不耗验证码），最后才说手机号是否被占用（绑定码只发给没被占用的号，拿不到码的人从这里探不出来）
    if (method === "POST" && p === "/v1/auth/phone") {
      const b = cp.parseJson(raw);
      if (!cp.smsPurposeUsable("bind")) {
        const mode = smsMode(cp.sms, cp.smsAllowDryRun, "bind");
        throw mode.ok ? new CpError(503, "sms_dry_run_restricted", "测试模式只用于注册验证：绑定手机号要先配置真实短信通道") : cp.smsFail(mode.code);
      }
      const phone = normalizePhone(b.phone);
      if (!phone) throw new CpError(400, "phone_invalid", "手机号格式不对：请填写 11 位中国大陆手机号");
      const pm = cp.phoneMacOf(phone);
      if (pa.phone?.mac === pm) throw new CpError(409, "phone_same", "这个手机号已经绑定在你的账号上");
      if (!(typeof b.sms_code === "string" && b.sms_code.trim() !== "")) throw new CpError(400, "sms_code_required", "请填写短信验证码");
      const replacing = !!pa.phone;
      if (pa.pw) {
        const lk = locked(pa, cp.now());
        if (lk) throw new CpError(423, "account_locked", `密码错误次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试`, { retry_after_s: lk });
        if (!verifyPassword(b.password, pa.pw)) {
          noteFailure(pa, cp.now());
          cp.persistNow();
          throw new CpError(401, "auth_invalid", "当前密码不正确");
        }
      }
      cp.consumeSmsCode("bind", phone, b.sms_code);
      const other = cp.accountByPhone.get(pm);
      if (other && other !== pa.aid) throw new CpError(409, "phone_taken", "这个手机号已绑定在别的账号上：请换一个手机号");
      if (pa.phone) cp.accountByPhone.delete(pa.phone.mac);
      pa.phone = { mac: pm, masked: maskPhone(phone), sealed: sealText(cp.sealKey, phone, `kwl-account-phone/1\n${pa.aid}`), verified_at: cp.iso() };
      cp.accountByPhone.set(pm, pa.aid);
      if (pa.pw) pa.failed = { count: 0, first_at: null, locked_until: null };
      cp.accountMark(res, pa, replacing ? "account.phone_change" : "account.phone_bind");
      return cp.send(res, 200, { ok: true, account: cp.viewOf(a) });
    }
    const sr = /^\/v1\/auth\/sessions\/(ses_[A-Za-z0-9_-]{16})\/revoke$/.exec(p);
    if (method === "POST" && sr) {
      const x = cp.sessions.get(sr[1]!);
      if (!x || x.aid !== a.aid) throw new CpError(404, "session_unknown", "没有这个登录");
      cp.revokeSessions((y) => y.sid === x.sid, "user_revoked");
      cp.accountMark(res, a, "account.session_revoke");
      return cp.send(res, 200, { ok: true });
    }
    // ─── 第 66 批（V40，D-292）：个人账号新电脑自动登记——会话鉴权 + 新设备公钥 + 持有证明 → 控制面用账号设备签发钥签 365 天证书、直接登记 ───
    // 第 68 批（V42，D-295）：新电脑登录后按这次会话重新取一次“这台电脑该做什么”（电脑数已满、就地移除一台之后继续，不必再收一次验证码）。
    // 只给刚登录（10 分钟内）、还没绑任何电脑的客户端会话；结果与登录应答里的 onboarding 同一口径
    if (method === "POST" && p === "/v1/auth/onboarding") {
      if (!cp.authAllowed(cp.sourceOf(req), "onboarding", 20)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      if (s.kind !== "desktop" || s.device_id !== null) throw new CpError(409, "session_not_enrollable", "这次登录不能用来登记新电脑：请在新电脑上重新登录");
      if (cp.now() - Date.parse(s.created_at) > cp.AUTO_ENROLL_FRESH_MS) throw new CpError(401, "session_not_fresh", "登录已超过 10 分钟：请重新登录后再登记这台电脑");
      // 第 71 批（D-298）：已登记的电脑在“同时登录已满”时选一台退出登录后，带本机设备签名再取一次——有名额即 ready 并在这里把会话绑上它
      const dev = await cp.optionalDevice(req, path, raw);
      const own = dev && cp.tenantOf(a.tid).devices.get(dev.cert.deviceId) === dev && dev.cert.memberId === cp.uidOfAccount(a) ? dev : null;
      const onb = cp.onboardingOf(a, own, true);
      if (own && onb.state === "ready") cp.bindSession(s, own.cert.deviceId);
      // 仍满（让出 / 移除之后又被别的电脑占上）：再给一张一次性票据
      s.limit_unbind = onb.state === "device_limit" ? 1 : 0;
      return cp.send(res, 200, { ok: true, kind: "member", session: { sid: s.sid, kind: s.kind, idle_expires_at: s.idle_expires_at }, account: cp.viewOf(a), onboarding: { ...onb, ...cp.guideOf(a) }, ...cp.workspaceFields(a) });
    }
    if (method === "POST" && p === "/v1/auth/devices/recover") {
      if (!cp.authAllowed(cp.sourceOf(req), "device_recovery", 20)) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = cp.parseJson(raw);
      const deviceId = typeof b.device_id === "string" ? b.device_id : "";
      const signPub = typeof b.sign_pub === "string" ? b.sign_pub : "";
      const encPub = typeof b.enc_pub === "string" ? b.enc_pub : "";
      const proof = typeof b.proof === "string" ? b.proof : "";
      const t = cp.tenantOf(a.tid);
      const ca = cp.deviceRecoveryCa();
      const root = t.root_public_key_pem;
      const bundle = t.firm_bundle;
      if (!cp.personalOf(t) || !cp.personalShape(t) || !ca || !root || !bundle || (t.account_device_ca && t.account_device_ca.public_key_pem !== ca.public_key_pem)) {
        throw new CpError(409, "device_recovery_unavailable", "这个工作空间需要管理员协助恢复电脑授权");
      }
      const checkSession = () => {
        const current = cp.sessionOf(req, true)!;
        const age = cp.now() - Date.parse(s.created_at);
        if (current.s !== s || current.a !== a || s.kind !== "desktop" || s.device_recovery === undefined || !(age >= 0 && age <= cp.DEVICE_REVERIFY_WINDOW_MS)) {
          throw new CpError(403, "device_recovery_sms_required", "请用绑定手机号接收验证码后重新登录，再恢复这台电脑");
        }
        if (s.device_reverified || (s.device_id && s.device_id !== deviceId) || (s.device_recovery && s.device_recovery.device_id !== deviceId)) {
          throw new CpError(409, "session_not_enrollable", "本次登录已关联电脑或使用过换证授权，请重新登录");
        }
      };
      checkSession();
      const existing = DEVICE_ID_PATTERN.test(deviceId) ? t.devices.get(deviceId) : undefined;
      if (!existing || existing.cert.memberId !== cp.uidOfAccount(a)) throw new CpError(404, "device_unknown", "这个账号没有登记这台电脑");
      if (existing.revoked_at || t.preRevoked.has(deviceId)) throw new CpError(403, "device_revoked", "这台电脑已被移除，不能恢复原设备授权");
      const alg = signAlgOfPublicKey(signPub);
      let encOk = false;
      try { encOk = createPublicKey(encPub).asymmetricKeyType === "x25519"; } catch { /* 无法解析的公钥 */ }
      if (!alg || !encOk) throw new CpError(400, "device_keys_invalid", "设备公钥不合格");
      if (!verifyBytes(signPub, deviceRecoveryProofBytes({ tid: t.tid, aid: a.aid, sid: s.sid, deviceId, signPublicKeyPem: signPub, encPublicKeyPem: encPub }), proof)) {
        throw new CpError(400, "proof_invalid", "设备签名密钥的持有证明无效");
      }
      const response = (cert: DeviceCertificate) => cp.seal("kwl-device-enroll", { tid: t.tid, issued_at: cert.issuedAt, device_id: deviceId, cert, root_public_key_pem: root, firm_bundle: bundle, ca: { kid: ca.kid, public_key_pem: ca.public_key_pem }, rotated: [] });
      if (s.device_recovery) {
        if (existing.cert.certId !== s.device_recovery.cert_id || existing.cert.signPublicKeyPem !== signPub || existing.cert.encPublicKeyPem !== encPub) {
          throw new CpError(409, "session_not_enrollable", "这次登录的恢复授权已使用，请重新登录");
        }
        const envelope = await response(existing.cert);
        checkSession();
        if (t.devices.get(deviceId) !== existing || existing.revoked_at || t.preRevoked.has(deviceId)) throw new CpError(409, "device_recovery_changed", "电脑授权状态已变化，请重新登录");
        return cp.sendRaw(res, 200, envelope);
      }
      const checkRoom = () => {
        const deviceLimit = cp.onboardingOf(a, existing);
        if (deviceLimit.state !== "device_limit") return;
        s.limit_unbind = 1;
        cp.persistNow();
        throw new CpError(409, "device_limit", "这个账号同时登录的电脑已达上限，请选一台退出登录", deviceLimit);
      };
      checkRoom();
      // 换了签名密钥的恢复等同一台新电脑：打开了“新电脑先确认”的同样要点
      if (existing.cert.signPublicKeyPem !== signPub) cp.newDeviceGate(a, deviceId, signPub, clientInfo(b.client).platform, coarseNet(cp.sourceOf(req)));
      if (cp.enrollingAccounts.has(a.aid)) throw new CpError(409, "enroll_in_progress", "这个账号正在登记或恢复电脑，请稍后重试");
      const at = cp.now();
      const previousCert = existing.cert;
      cp.enrollingAccounts.add(a.aid);
      try {
        const cert = await cp.signerCall(() => cp.signer.issueAccountDeviceCert!({ certId: newId("cert"), memberId: cp.uidOfAccount(a), deviceId, role: a.role, signPublicKeyPem: signPub, encPublicKeyPem: encPub, issuedAt: cp.iso(at), expiresAt: cp.iso(at + cp.ACCOUNT_DEVICE_CERT_DAYS * DAY_MS), issuer: "account_ca", ...(alg !== "ed25519" ? { signAlg: alg } : {}) }, at));
        const envelope = await response(cert);
        // 等待签发期间可能移除设备、停用账号、切换团队模式或占走名额。重新校验和状态提交之间没有异步调用。
        checkSession();
        const currentCa = cp.deviceRecoveryCa();
        if (!cp.personalOf(t) || !cp.personalShape(t) || t.root_public_key_pem !== root || t.firm_bundle !== bundle || currentCa?.public_key_pem !== ca.public_key_pem || (t.account_device_ca && t.account_device_ca.public_key_pem !== ca.public_key_pem) || t.devices.get(deviceId) !== existing || existing.cert !== previousCert || existing.revoked_at || t.preRevoked.has(deviceId)) {
          throw new CpError(409, "device_recovery_changed", "电脑授权状态已变化，请重新登录");
        }
        checkRoom();
        if (!t.account_device_ca) t.account_device_ca = { ...ca, since: cp.iso(at) };
        if (previousCert.signPublicKeyPem !== signPub) cp.gov.noteOldKey(t, { device_id: deviceId, uid: previousCert.memberId, sign_pub: previousCert.signPublicKeyPem });
        t.devices.set(deviceId, { ...existing, cert, min_credential_iat: cp.credentialCutoff(existing) });
        t.directoryVersion += 1;
        cp.bindSession(s, deviceId);
        s.device_recovery = { device_id: deviceId, cert_id: cert.certId };
        s.limit_unbind = 0;
        cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "device.credential_recover", target: deviceId, detail: { sign_key_changed: previousCert.signPublicKeyPem === signPub ? 0 : 1, enc_key_changed: previousCert.encPublicKeyPem === encPub ? 0 : 1 } }, written: false });
        cp.addAlert({ kind: "device_flag", level: "warn", tid: t.tid, aid: a.aid, provider: null, pct: null, message: `电脑 ${deviceId} 的云端设备凭据已在短信重新验证后换发。若非本人操作，请移除该设备并联系支持。` });
        return cp.send(res, 200, envelope);
      } finally {
        cp.enrollingAccounts.delete(a.aid);
      }
    }
    if (method === "POST" && p === "/v1/auth/devices/enroll") {
      const b = cp.parseJson(raw);
      const t = cp.tenantOf(a.tid);
      if (!cp.autoEnrollReady(t)) throw new CpError(409, "device_auto_unavailable", "这个账号的新电脑需要律所管理员批准（多人律所，或云端还没开通自动登记）：请重新登录按提示申请");
      if (s.kind !== "desktop" || s.device_id !== null) throw new CpError(409, "session_not_enrollable", "这次登录不能用来登记新电脑：请在新电脑上重新登录");
      if (cp.now() - Date.parse(s.created_at) > cp.AUTO_ENROLL_FRESH_MS) throw new CpError(401, "session_not_fresh", "登录已超过 10 分钟：请重新登录后再登记这台电脑");
      const deviceId = String(b.device_id ?? "");
      const expected = cp.nextDeviceId(t, a, PERSONAL_DEVICE_NUMBER_MAX);
      if (!expected || deviceId !== expected) throw new CpError(409, "device_id_mismatch", "设备编号已变化：请重新登录后再试");
      const signPub = String(b.sign_pub ?? "");
      const encPub = String(b.enc_pub ?? "");
      const alg = signAlgOfPublicKey(signPub);
      let encOk = false;
      try {
        encOk = createPublicKey(encPub).asymmetricKeyType === "x25519";
      } catch {
        encOk = false;
      }
      if (!alg || !encOk) throw new CpError(400, "device_keys_invalid", "设备公钥不合格");
      if (!verifyBytes(signPub, deviceEnrollProofBytes({ tid: t.tid, aid: a.aid, sid: s.sid, deviceId, signPublicKeyPem: signPub, encPublicKeyPem: encPub }), String(b.proof ?? ""))) throw new CpError(400, "proof_invalid", "持有证明无效");
      const net = coarseNet(cp.sourceOf(req));
      // 风控：可疑（24 小时内已自动登记 3 台、或 1 小时内 3 个以上网段）即暂停，要账号绑定手机号的短信验证码（/v1/auth/sms/send purpose=login）确认是本人
      const risk = cp.enrollRisk(a, net);
      if (risk) {
        if (!(typeof b.sms_code === "string" && b.sms_code.trim() !== "")) {
          cp.addAlert({ kind: "device_flag", level: "warn", tid: t.tid, aid: a.aid, provider: null, pct: null, message: `${cp.emailOf(a) ?? a.name} 的新电脑自动登记已暂停（${risk === "burst" ? "24 小时内已自动登记 3 台" : "1 小时内从多个网段登录"}），等本人用短信验证码确认` });
          cp.persistNow();
          throw new CpError(403, "device_enroll_hold", risk === "burst" ? "24 小时内已有 3 台新电脑登录这个账号，为安全起见已暂停自动登记：请用账号绑定的手机号接收验证码确认是本人操作" : "短时间内从多个地方登录这个账号，为安全起见已暂停自动登记：请用账号绑定的手机号接收验证码确认是本人操作", { reason: risk, sms_available: cp.loginUsable() && !!pa.phone, phone_masked: pa.phone?.masked ?? null });
        }
        const phone = normalizePhone(b.phone);
        if (!phone || !pa.phone || cp.phoneMacOf(phone) !== pa.phone.mac) throw new CpError(400, "sms_phone_mismatch", "手机号与账号绑定的不一致");
        cp.consumeSmsCode("login", phone, b.sms_code);
      }
      // 第 68 批（V42，D-295）：电脑数上限由云端配置决定（账号 > 套餐 > 缺省），满了拒绝登记并给出已登记的电脑——不再自动挤掉最久未用的一台。
      // 第 71 批（D-298）：口径改为同时登录的电脑数（另有登记数封顶）；等签名服务期间按账号加锁，签名回来后再判定一次再写入
      const rotated: string[] = [];
      const full = () => {
        const room = cp.deviceRoomOf(a, null);
        if (room === "ok") return;
        throw new CpError(409, "device_limit", room === "registered" ? `这个账号登记过的电脑已达 ${cp.registeredCapOf(a)} 台：请先移除一台不再使用的电脑` : `这个账号同时登录的电脑已达上限（${cp.deviceLimitOf(a)} 台）：请选一台退出登录`, { device_limit: cp.deviceLimitOf(a), limit_kind: room, devices: cp.deviceSummaries(a, cp.accountDevices(a).filter((d) => !d.revoked_at)) });
      };
      full();
      cp.newDeviceGate(a, deviceId, signPub, clientInfo(b.client).platform, net);
      if (cp.enrollingAccounts.has(a.aid)) throw new CpError(409, "enroll_in_progress", "这个账号正在登记另一台电脑，请稍后重试");
      const ca = cp.accountCa()!;
      const at = cp.now();
      let cert: DeviceCertificate;
      cp.enrollingAccounts.add(a.aid);
      try {
        cert = await cp.signerCall(() => cp.signer.issueAccountDeviceCert!({ certId: `cert_${deviceId}_${at.toString(36)}`, memberId: cp.uidOfAccount(a), deviceId, role: a.role, signPublicKeyPem: signPub, encPublicKeyPem: encPub, issuedAt: cp.iso(at), expiresAt: cp.iso(at + cp.ACCOUNT_DEVICE_CERT_DAYS * DAY_MS), issuer: "account_ca", ...(alg !== "ed25519" ? { signAlg: alg } : {}) }, at));
      } catch {
        throw new CpError(503, "signer_unavailable", "云端签名服务暂时不可用，请稍后重试");
      } finally {
        cp.enrollingAccounts.delete(a.aid);
      }
      // 等签名期间名额或编号可能已被占（另一台电脑登录、同一编号）：再判定一次，判定与写入之间不再有等待
      // 第 76 批（独立复核 P2-5）：签名服务调用已移到锁外（R4-01），等待期间别的请求可能改了这家律所与这次登录——开头的前提全部再核一次：
      // 会话仍是这一次、账号未换未停、会话未绑别的电脑；律所仍允许新电脑自动登记；编号未被预先吊销、仍是这个账号的下一个编号
      const still = (() => {
        try {
          return cp.sessionOf(req, true);
        } catch {
          return null;
        }
      })();
      if (!still || still.s !== s || still.a !== a || s.device_id !== null || s.kind !== "desktop") throw new CpError(409, "session_not_enrollable", "这次登录不能用来登记新电脑：请在新电脑上重新登录");
      if (cp.tenantOf(a.tid) !== t || !cp.autoEnrollReady(t)) throw new CpError(409, "device_auto_unavailable", "这个账号的新电脑需要律所管理员批准（多人律所，或云端还没开通自动登记）：请重新登录按提示申请");
      full();
      if (t.devices.has(deviceId) || t.preRevoked.has(deviceId) || cp.nextDeviceId(t, a, PERSONAL_DEVICE_NUMBER_MAX) !== deviceId || !sessionLive(s, cp.now())) throw new CpError(409, "device_id_mismatch", "设备编号已变化：请重新登录后再试");
      cp.newDeviceGate(a, deviceId, signPub, clientInfo(b.client).platform, net); // 等签名期间可能刚点了“不是我”，或刚打开这个开关
      if (a.new_device_requests) a.new_device_requests = cp.liveNewDeviceRequests(a).filter((x) => x.device_id !== deviceId);
      // 这家律所认的账号设备签发钥（首次自动登记时记下；之后 /v1/devices/register 按它验 account_ca 证书）
      if (!t.account_device_ca) t.account_device_ca = { kid: ca.kid, public_key_pem: ca.public_key_pem, since: cp.iso(at) };
      const c = clientInfo(b.client);
      cp.gov.deviceAdded(t, { deviceId, uid: cert.memberId, issuer: "account_ca" });
      t.devices.set(deviceId, { cert, registered_at: cp.iso(at), revoked_at: null, client_version: c.version && CLIENT_VERSION_RE.test(c.version) ? c.version : "legacy", client_seen_on: dayOf(at) });
      t.directoryVersion += 1;
      cp.feedVersion += 1;
      cp.bindSession(s, deviceId);
      cp.noteLogin(a, req, "enroll", deviceId, b.client);
      cp.addAlert({ kind: "new_device", level: "info", tid: t.tid, aid: a.aid, provider: null, pct: null, message: `${cp.emailOf(a) ?? a.name} 在一台新电脑上登录（${c.platform === "win32" ? "Windows" : c.platform === "darwin" ? "macOS" : (c.platform ?? "未知平台")}，网段 ${net}）；不是本人操作请立即在“登录过的电脑”里移除它并修改密码` });
      cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action: "device.auto_enroll", target: deviceId }, written: false, extra: rotated.map((id) => ({ tid: t.tid, actor: { kind: "account" as const, id: a.aid }, action: "device.auto_revoke", target: id })) });
      return cp.send(res, 200, await cp.seal("kwl-device-enroll", { tid: t.tid, issued_at: cp.iso(at), device_id: deviceId, cert, root_public_key_pem: t.root_public_key_pem!, firm_bundle: t.firm_bundle!, ca: { kid: ca.kid, public_key_pem: ca.public_key_pem }, rotated }));
    }
    // ─── 第 70 批（V44）：给本人账号的一台电脑起名字（PUT，账号会话；name 为空串或 null = 去掉名字）。不改设备证书与目录，只改这条登记的显示名 ───
    const dn = /^\/v1\/auth\/devices\/([A-Za-z0-9_-]{1,128})\/name$/.exec(p);
    if (method === "PUT" && dn) {
      const b = cp.parseJson(raw);
      if (!("name" in b)) throw new CpError(400, "device_name_invalid", "缺少电脑名称（去掉名字请传空串）");
      const name = deviceNameOf(b.name);
      if (name === undefined) throw new CpError(400, "device_name_invalid", `电脑名称须为 1～${DEVICE_NAME_MAX} 个字，不含换行等控制字符`);
      const d = cp.accountDevices(a).find((x) => x.cert.deviceId === dn[1]);
      if (!d) throw new CpError(404, "device_unknown", "这台设备不属于你的账号");
      if (d.revoked_at) throw new CpError(409, "device_revoked", "这台电脑已经移除，不能再改名");
      if ((d.name ?? null) !== name) {
        if (name === null) delete d.name;
        else d.name = name;
        cp.persistNow();
      }
      // 审计只记哪台电脑改了名，不记名字本身
      cp.auditCtx.set(res, { entry: { tid: a.tid, actor: { kind: "account", id: a.aid }, action: "device.rename", target: d.cert.deviceId, ...(name === null ? { detail: { cleared: 1 } } : {}) }, written: false });
      return cp.send(res, 200, { ok: true, device_id: d.cert.deviceId, name });
    }
    // ─── 第 71 批（V45，D-298）：让本人账号的一台电脑退出登录（可逆：那台电脑上的资料保留，回来重新登录即可） ───
    // 谁能发起：①本人正在用的电脑（会话已绑在这个账号的一台电脑上）；②本人登录的网页控制台；③“同时登录已满”的那次新登录（10 分钟内、会话还没绑电脑），
    // 凭一次性票据——等同刚核对过身份（密码或短信验证码），不再要一次密码。不能让自己正在用的这台退出（那是“退出登录”）
    const so = /^\/v1\/auth\/devices\/([A-Za-z0-9_-]{1,128})\/signout$/.exec(p);
    if (method === "POST" && so) {
      const d = cp.accountDevices(a).find((x) => x.cert.deviceId === so[1]);
      if (!d) throw new CpError(404, "device_unknown", "这台电脑不属于你的账号");
      if (d.revoked_at) throw new CpError(409, "device_revoked", "这台电脑已经移除");
      if (s.device_id === d.cert.deviceId) throw new CpError(409, "signout_self", "这就是你正在用的电脑：请用“退出登录”");
      const bound = s.kind === "desktop" && s.device_id !== null;
      const fresh = s.kind === "desktop" && s.device_id === null && cp.now() - Date.parse(s.created_at) <= cp.AUTO_ENROLL_FRESH_MS && (s.limit_unbind ?? 0) > 0;
      if (!bound && !fresh && s.kind !== "web") throw new CpError(401, "signout_not_allowed", "这次登录不能让别的电脑退出：请重新登录后再试");
      if (fresh) s.limit_unbind = (s.limit_unbind ?? 1) - 1;
      const n = cp.signOutDevice(a, d.cert.deviceId);
      cp.auditCtx.set(res, { entry: { tid: a.tid, actor: { kind: "account", id: a.aid }, action: "device.signout", target: d.cert.deviceId }, written: false });
      return cp.send(res, 200, { ok: true, device_id: d.cert.deviceId, signed_out: n });
    }
    // ─── V55 恢复第 8 项：新电脑登录先在已登录的电脑上确认（个人工作室，缺省关）。看、改、点都要这台已登记电脑的设备签名 ───
    const nd = /^\/v1\/auth\/new-device-confirm(?:\/(ndr_[A-Za-z0-9_-]{1,64}))?$/.exec(p);
    if (nd) {
      const t = cp.tenantOf(a.tid);
      if (!cp.personalAuto(t)) throw new CpError(409, "personal_only", "只有个人工作室有这一项：团队的新电脑由管理员确认");
      const dev = s.kind === "desktop" && s.device_id !== null ? await cp.optionalDevice(req, path, raw) : null;
      if (!dev || dev.cert.deviceId !== s.device_id) throw new CpError(403, "confirm_on_device_required", "请在已登录的电脑上操作");
      if (method === "GET" && !nd[1]) return cp.sendRaw(res, 200, { ok: true, on: !!a.new_device_confirm, pending: cp.liveNewDeviceRequests(a).filter((x) => x.state === "pending").map((x) => ({ device_id: x.id, name: null, platform: x.platform, net: x.net, code: x.code, requested_at: x.at })) });
      const b = cp.parseJson(raw);
      const note = (action: string, target: string) => cp.auditCtx.set(res, { entry: { tid: a.tid, actor: { kind: "account", id: a.aid }, action, target }, written: false });
      if (method === "PUT" && !nd[1]) {
        if (typeof b.on !== "boolean") throw new CpError(400, "on_invalid", "要说明是打开还是关掉");
        if (b.on) a.new_device_confirm ??= { on_at: cp.iso() };
        else {
          delete a.new_device_confirm;
          delete a.new_device_requests;
        }
        cp.persistNow();
        note(b.on ? "account.new_device_confirm_on" : "account.new_device_confirm_off", a.aid);
        return cp.send(res, 200, { ok: true, on: b.on });
      }
      if (method === "POST" && nd[1]) {
        if (typeof b.allow !== "boolean") throw new CpError(400, "allow_invalid", "要说明是不是本人");
        const r = cp.liveNewDeviceRequests(a).find((x) => x.id === nd[1]);
        if (!r || r.state !== "pending") throw new CpError(404, "request_gone", "这次请求已经过期或处理过了");
        r.state = b.allow ? "allowed" : "denied";
        cp.persistNow();
        note(b.allow ? "account.new_device_allowed" : "account.new_device_denied", r.device_id);
        return cp.send(res, 200, { ok: true });
      }
      throw new CpError(404, "not_found", "没有这条路由");
    }
    const du = /^\/v1\/auth\/devices\/([A-Za-z0-9_-]{1,128})\/unbind$/.exec(p);
    if (method === "POST" && du) {
      const b = cp.parseJson(raw);
      // 打开了“新电脑先确认”的：只能在已登录的电脑上移除，否则拿到密码的人可以先把电脑都移掉
      if (a.new_device_confirm && !(s.kind === "desktop" && s.device_id !== null && (await cp.optionalDevice(req, path, raw))?.cert.deviceId === s.device_id)) throw new CpError(403, "confirm_on_device_required", "这个账号打开了“新电脑先确认”：请在已登录的电脑上移除，或联系客服核验身份");
      // 第 68 批（V42，D-295）：电脑数已满时在新电脑的登录页就地移除一台——这次登录刚完成（10 分钟内）、会话还没绑任何电脑（就是那台新电脑），
      // 等同于刚刚重新核对过身份（密码或短信验证码），不再要求再输一次密码（只用验证码登录的账号可能根本没有密码）；其余情况照旧要密码
      // 安全复核 C-2：只在“电脑数已满”的那次登录里、凭一次性票据、只移一台；不给密码又没有票据 → 要密码（不计密码错误次数）
      const freshNewDevice = s.kind === "desktop" && s.device_id === null && cp.now() - Date.parse(s.created_at) <= cp.AUTO_ENROLL_FRESH_MS && b.password === undefined && (s.limit_unbind ?? 0) > 0;
      if (!freshNewDevice && b.password === undefined) throw new CpError(401, "password_required", "请输入账号密码后再移除");
      if (freshNewDevice) s.limit_unbind = (s.limit_unbind ?? 1) - 1;
      if (!freshNewDevice && !verifyPassword(b.password, pa.pw)) {
        noteFailure(pa, cp.now());
        cp.persistNow();
        throw new CpError(401, "auth_invalid", "密码不正确");
      }
      const d = cp.accountDevices(a).find((x) => x.cert.deviceId === du[1]);
      if (!d) throw new CpError(404, "device_unknown", "这台设备不属于你的账号");
      cp.viaRoute(() => cp.ops.revokeDevice(a.tid, d.cert.deviceId, { by: `account:${a.aid}` }));
      cp.revokeSessions((x) => x.aid === a.aid && x.device_id === d.cert.deviceId, "device_unbound");
      cp.auditCtx.set(res, { entry: { tid: a.tid, actor: { kind: "account", id: a.aid }, action: "device.revoke", target: d.cert.deviceId }, written: false });
      return cp.send(res, 200, { ok: true });
    }
    throw new CpError(404, "not_found", "没有这条路由");
  };
  return { secondFactorOrThrow, mfaRoute, authRoute };
}

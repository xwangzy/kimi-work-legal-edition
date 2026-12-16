/**
 * 设备接口 /v1/*：开通、登记、席位令牌、策略与连接器、目录、审计、用量（设备签名鉴权）。
 */
import { type AccountRecord, type SessionRecord, accountDeviceIndex } from "../accounts.ts";
import { type ActivationRedeemResult, type CpAuditPage, type DeviceRevocationNotice, type FirmBundle, type FirmConnectorDoc, type FirmPolicyDoc, type TenantSaltBody, activationCodeMac, adminThresholdForEdition, certIssuerOf, claimSecretHash, enrollProofBytes, expectedJoinDeviceId, firmBundleBytes, firmRootHeldBytes, isRelayDeletedEvent, isRelayOpAsk, joinProofBytes, newClaimSecret, normalizeActivationCode, policyRelaxations, stricterSummary, validateConnectorDoc, validatePolicyBody, validateSummary, verifyDeviceCertificateAny, verifyDeviceRequest } from "@zr-legal/firm-trust";
import { type ActivityEventRow, ActivityInvalid, EVENT_LIMITS, adjustAt, parseActivityBody } from "../activity.ts";
import { DEVICE_ID_PATTERN, type DeviceCertificate, canonicalJson, verifyBytes, verifyDeviceCertificate } from "@zr-legal/keys";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { QuotaError, availability, chargeLease, closeLease, leaseQuota, noteLimitHit, outstanding, setCap as quotaSetCap, quotaView, ratio, seatUnits, sweepLeases, transferNet, usedOf } from "../quota.ts";
import { RoutingError, currentPrices, modelCatalogBody, recordHealth, routingFeedBody } from "../routing.ts";
import { addAgg, dayOf, emptyAgg, splitRatios, usedIn } from "../usage-ledger.ts";
import { compareVersion } from "../staff.ts";
import { verify as cryptoVerify, randomBytes } from "node:crypto";
import { refundedIn } from "../contracts.ts";
import { CLIENT_VERSION_RE, CpError, DAY_MS, type DraftRecord, HOW_TEXT, type JoinRequestRecord, NOTIFY_TOKEN_TTL_SECONDS, RELAY_TOKEN_TTL_SECONDS, SUMMARY_VERSION_STEP_MAX, SUPPORT_TOKEN_TTL_SECONDS, certFingerprint } from "../model.ts";
import type { CpContext } from "./context.ts";

export function createDeviceRoutes(cp: CpContext) {
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const path = req.url ?? "/";
    const url = new URL(path, "http://control-plane");
    const p = url.pathname;
    const raw = method === "GET" ? "" : await cp.readBody(req);
    // 第 76 批（D-350）：读完请求体再排队（慢客户端不占锁），此后到应答为止持锁
    // 第 76 批（R4-01）：GET /v1/meta 只读内存、不改状态、不签名——不排队（客户端启动与探活不被慢请求拖住）；
    // 排到时客户端已经断开的请求直接放弃（不再执行，积压不随断开的重试越积越多）
    const tx = cp.txStore.getStore();
    if (tx && !tx.release && !(method === "GET" && p === "/v1/meta")) {
      tx.release = await cp.txAcquire();
      // 注意：req.destroyed 在读完请求体后即为 true（不能用它判断断开）；看连接本身
      if (req.socket?.destroyed || res.destroyed) return;
    }

    if (p === "/v1/ops" || p.startsWith("/v1/ops/")) return cp.opsRoute(req, res, method, path, p, raw);
    if (p.startsWith("/v1/auth/")) return cp.authRoute(req, res, method, path, p, raw);
    // 第 46 批：版本与策略（无鉴权）；成员网页接口
    // 第 62 批：registration_policy / sms_available / features 是能力字段——客户端按它们做特性检测（旧云端没有，客户端照旧流程注册）
    // 第 73 批（v1.8.0）：features 追加 team_roster（GET /v1/team/roster：团队成员可读的同事名单）
    // 第 74 批（v1.9.0，D-316）：features 追加 member_handover（POST /v1/me/offboarding 上报交接计数；成员行带 handover；移出时计数 > 0 要 waive_handover）
    // 第 74 批（v1.9.0，D-317）：features 追加 team_exit_studio（离开团队时没有别的工作空间的人自动有个人工作室；/v1/teams/leave 不再回 no_other_workspace）
    // 第 74 批（v1.9.0，D-313）：features 追加 departed_members（签名设备目录与网关订阅带离开团队的成员）
    if (method === "GET" && p === "/v1/meta") {
      const pol = cp.registrationPolicy();
      return cp.sendRaw(res, 200, { api: "kwl-cp/2", min_client_version: cp.clients.min_version, registration: cp.catalog.settings.registration, registration_policy: pol, sms_available: pol.sms_available, features: ["member_chain", "purpose_tag", "console_mfa", "firm_governance", "risk_role", "matter_confirmations", "executed_confirmations", "escrow_uses", "device_receipts", "join_check", "usage_stats_switch", "firm_records", "device_counts", "firm_switches", "search_block", "knowledge_approvers", "key_wipe", "isolations", "single_confirm", "erase_removed", "late_events", "directory_conflicts", "usage_refunds", "support_packages", "audit_heads", "offboard", "office_members", "ai_block", "label_log", "removal_reports", "usage_matters", "sms_send", "phone_register", "phone_reset", "registration_invites", "phone_login", "phone_bind", "account_switch", "device_limit_unbind", "device_name", "usage_request_ids", "device_signout", ...(cp.accountCa() ? ["device_auto_enroll", "new_device_confirm"] : []), ...(cp.deviceRecoveryCa() ? ["device_credential_recovery"] : []), "workspaces", "team_invites", ...(cp.accountCa() ? ["team_member_auto_enroll", "device_share_confirm"] : []), "onboarding_state", "onboarding_steps", "catalog_epoch", "team_roster", "member_handover", "team_exit_studio", "departed_members"], account_switch: true, ...(cp.accountCa() ? { account_device_ca: { kid: cp.accountCa()!.kid } } : {}) });
    }
    if (p.startsWith("/v1/me/") || p.startsWith("/v1/firm/") || p === "/v1/workspace/upgrade" || p.startsWith("/v1/team/") || p.startsWith("/v1/teams/")) return cp.memberRoute(req, res, method, path, p, url, raw);

    // ─── 开通：律所根公钥入组（G0：创始设备持根私钥签名证明；生产为开通流程） ───
    if (method === "POST" && p === "/v1/enroll") {
      const b = cp.parseJson(raw);
      const t = cp.tenantOf(String(b.tid ?? ""));
      const pem = String(b.root_public_key_pem ?? "");
      const proof = String(b.proof ?? "");
      const ts = Number(b.ts);
      if (!Number.isFinite(ts) || Math.abs(cp.now() - ts) > 5 * 60_000) throw new CpError(400, "enroll_stale", "开通证明已过期");
      let good = false;
      try {
        good = cryptoVerify(null, enrollProofBytes(t.tid, pem, ts), pem, Buffer.from(proof, "base64url"));
      } catch {
        good = false;
      }
      if (!good) throw new CpError(400, "enroll_proof_invalid", "开通证明无效");
      if (t.root_public_key_pem && t.root_public_key_pem !== pem) throw new CpError(409, "root_already_enrolled", "该租户已登记另一把律所根公钥");
      // 要求开通码的租户（第 13 批）：首次登记根公钥须出示创始认领（开通码兑换所得），之后创始码即消费——知道租户编号不再能抢先登记
      if (t.activation_required && !t.root_public_key_pem) {
        const rec = cp.claimOf(t, b.activation_id, b.claim_secret, "founder");
        rec.status = "consumed";
        rec.consumed_at = cp.iso();
        rec.member.name = null;
      }
      t.root_public_key_pem = pem;
      // 第 66 批（V40，D-292）：创始设备同时上传律所公钥包（公开数据），控制面存一份给个人账号的新电脑；个人租户记下账号设备签发钥
      cp.storeFirmBundle(t, b.firm_bundle);
      const ca = cp.accountCa();
      if (ca && !t.account_device_ca && cp.autoPolicyOf(t)) t.account_device_ca = { kid: ca.kid, public_key_pem: ca.public_key_pem, since: cp.iso() };
      cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "root", id: t.tid }, action: "tenant.enroll_root", target: null }, written: false });
      return cp.send(res, 200, { ok: true, tid: t.tid });
    }

    // ─── 设备登记（证书须由已入组的律所根签发；持有证明 = 用证书公钥签本请求） ───
    if (method === "POST" && p === "/v1/devices/register") {
      const b = cp.parseJson(raw);
      const cert = b.cert as DeviceCertificate | undefined;
      const tid = String(b.tid ?? "");
      const t = cp.tenantOf(tid);
      if (!t.root_public_key_pem) throw new CpError(409, "root_not_enrolled", "租户尚未登记律所根公钥");
      if (!cert || typeof cert !== "object") throw new CpError(400, "cert_missing", "缺少设备证书");
      // 第 66 批（V40，D-292）：律所根签发，或（登记过账号设备签发钥的租户）控制面签的账号设备证书
      const cv = verifyDeviceCertificateAny(cert, cp.certAnchorsOf(t), new Date(cp.now()));
      if (!cv.ok) throw new CpError(400, "cert_invalid", "设备证书未通过云端验证", { certificate_reason: cv.code });
      const v = verifyDeviceRequest(req.headers, { method, path, body: raw }, { publicKeyFor: (rt, rd) => (rt === tid && rd === cert.deviceId ? cert.signPublicKeyPem : null), now: cp.now(), seenNonce: cp.seenNonce });
      // 时钟偏差同样附控制面当前时间（复核 S6-C02：每次同步第一步就是登记）
      if (!v.ok) throw new CpError(401, v.reason, "登记请求的设备签名无效", v.reason === "device_auth_stale" ? { server_time: cp.iso() } : undefined);
      cp.deviceSeen.set(`${tid}\u0000${cert.deviceId}`, cp.now());
      cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "device", id: cert.deviceId, fp: certFingerprint(cert) }, action: "device.register", target: cert.deviceId }, written: false });
      // 第 66 批：存量律所的律所公钥包由创始电脑登记时补传（须律所根签名；已有的不覆盖）
      cp.storeFirmBundle(t, b.firm_bundle);
      if (!t.account_device_ca && cp.accountCa() && cp.autoPolicyOf(t)) t.account_device_ca = { kid: cp.accountCa()!.kid, public_key_pem: cp.accountCa()!.public_key_pem, since: cp.iso() };
      const existing = t.devices.get(cert.deviceId);
      const revokedAt = existing?.revoked_at ?? t.preRevoked.get(cert.deviceId)?.revoked_at ?? null;
      if (revokedAt) {
        const body: DeviceRevocationNotice = { tid: t.tid, device_id: cert.deviceId, revoked_at: revokedAt };
        throw new CpError(403, "device_revoked", "设备已吊销", { notice: await cp.seal("kwl-device-revoked", body) });
      }
      if (existing && existing.cert.memberId !== cert.memberId) throw new CpError(409, "device_key_conflict", "本设备编号已属于另一位成员");
      // 第 72 批（U-2）：已确认可接收团队共享事项（设备记录是律所根签的证书）的电脑，不再接受它旧的账号签发钥证书——不降级、不覆盖
      if (existing && certIssuerOf(existing.cert) === "firm_root" && cv.issuer === "account_ca") throw new CpError(409, "device_cert_superseded", "这台电脑的证书已由律所根换发：请重新启动客户端取回新证书");
      // 第 75 批（V49，A1）：同一编号换钥须经本人重新验证。原来证书链得上锚、签名用证书自带公钥核过就覆盖目录——另一个持有律所根、
      // 按同一确定性编号起内核的实例（从备份恢复的临时密钥阶段、device.json 丢失后重开等）一登记，原电脑此后每个签名请求都是
      // device_auth_signature_invalid，且无从自救（Mac“选不了模型”）。现在：公钥与已登记的不同 → 必须带 reverify 与本账号 10 分钟内新建的
      // 桌面会话（就是证书上这名成员、同一租户），否则 409 device_key_conflict，目录不动；通过则换钥、记审计 device.rekey、出告警
      const keyChanged = !!existing && (existing.cert.signPublicKeyPem !== cert.signPublicKeyPem || existing.cert.encPublicKeyPem !== cert.encPublicKeyPem);
      if (keyChanged) {
        let me: { s: SessionRecord; a: AccountRecord } | null = null;
        if (b.reverify === true) {
          try {
            me = cp.sessionOf(req, false);
          } catch {
            me = null;
          }
        }
        // 安全审查 SR75-P2-1：只能换“本人这台电脑”的钥——已登记的这个编号必须就是会话这名成员的（持律所根的管理员不能给同事的编号签一张
        // 写自己名字的新证书把同事挤掉），会话若绑了电脑也必须就是这个编号
        const fresh =
          !!me &&
          me.a.tid === t.tid &&
          cp.uidOfAccount(me.a) === cert.memberId &&
          (!me.s.device_id || me.s.device_id === cert.deviceId) &&
          !me.s.device_recovery && !me.s.device_reverified &&
          me.s.kind === "desktop" &&
          cp.now() - Date.parse(me.s.created_at) >= 0 && cp.now() - Date.parse(me.s.created_at) <= cp.DEVICE_REVERIFY_WINDOW_MS;
        if (!fresh) throw new CpError(409, "device_key_conflict", "云端登记的这台电脑的密钥与本机不同：请在这台电脑上用手机验证码重新验证", { reverify_required: true });
        const room = cp.onboardingOf(me!.a, existing!);
        if (room.state === "device_limit") {
          me!.s.limit_unbind = 1;
          cp.persistNow();
          throw new CpError(409, "device_limit", "这个账号同时登录的电脑已达上限，请选一台退出登录", room);
        }
        me!.s.device_reverified = true;
        const ctx = cp.auditCtx.get(res);
        if (ctx) ctx.extra = [...(ctx.extra ?? []), { tid: t.tid, actor: { kind: "account" as const, id: me!.a.aid }, action: "device.rekey", target: cert.deviceId }];
        cp.addAlert({ kind: "device_flag", level: "warn", tid: t.tid, aid: me!.a.aid, provider: null, pct: null, message: `${cp.emailOf(me!.a) ?? me!.a.name} 在电脑 ${cert.deviceId} 上重新验证后，云端登记的这台电脑的密钥已换成这台电脑的；不是本人操作请立即修改密码并联系客服` });
      }
      const changed = !existing || existing.cert.signature !== cert.signature;
      // V55 G0⑧：新进目录的电脑、换成律所根签的证书——通知风控与任命他的人、设备归属的本人；换过的旧公钥留底（中继核它当时写的成员事件）
      if (keyChanged) cp.gov.noteOldKey(t, { device_id: cert.deviceId, uid: existing!.cert.memberId, sign_pub: existing!.cert.signPublicKeyPem });
      if (!existing || keyChanged || certIssuerOf(existing.cert) !== certIssuerOf(cert)) {
        const how = [...t.joinRequests.values()].find((j) => j.device_id === cert.deviceId && j.status === "approved" && j.cert?.signature === cert.signature)?.verified_how;
        cp.gov.deviceAdded(t, { deviceId: cert.deviceId, uid: cert.memberId, issuer: certIssuerOf(cert), how: how === undefined ? (existing ? null : "没有填写") : HOW_TEXT[how] });
      }
      if (changed) {
        t.devices.set(cert.deviceId, existing ? { ...existing, cert, ...(keyChanged ? { min_credential_iat: cp.credentialCutoff(existing) } : {}) } : { cert, registered_at: cp.iso(), revoked_at: null });
        t.directoryVersion += 1;
        if (keyChanged) cp.feedVersion += 1;
      }
      // 客户端版本（v9.3 P3）：只记版本号与日期；版本变了或换了一天才改写（每台设备每天至多一次写入）。
      // 没报版本（第 16 批之前的客户端）也记报到日期，版本记为 legacy——统计只数 30 天内报到的（复核 RB16B-22）
      const clientVer = typeof (b.client as { version?: unknown } | undefined)?.version === "string" ? String((b.client as { version: string }).version) : null;
      {
        const rec = t.devices.get(cert.deviceId)!;
        const v = clientVer && CLIENT_VERSION_RE.test(clientVer) ? clientVer : "legacy";
        // 第 56 批：按北京时间取日（原先按 UTC 取，北京时间 0～8 点报到会记成前一天）。全系统的“日”都是北京时间自然日（dayOf），时刻一律存 UTC ISO。
        const today = dayOf(cp.now());
        if (rec.client_version !== v || rec.client_seen_on !== today) Object.assign(rec, { client_version: v, client_seen_on: today });
        // 第 75 批（V49，S-4）：持根上报——律所根签名证明这台电脑握着律所根（绑定租户与设备编号），packaged = 导出过几份带律所根的恢复包。
        // 证明不对的当没报；没报的（不持有，或客户端较旧）清掉旧记录。与版本号一样：份数变了或换了一天才改写
        const fr = b.firm_root as { packaged?: unknown; sig?: unknown } | undefined;
        const packaged =
          fr && typeof fr === "object" && Number.isSafeInteger(fr.packaged) && (fr.packaged as number) >= 0 && (fr.packaged as number) <= 999 && typeof fr.sig === "string" && fr.sig.length <= 200 && verifyBytes(t.root_public_key_pem, firmRootHeldBytes(t.tid, cert.deviceId, fr.packaged as number), fr.sig)
            ? (fr.packaged as number)
            : null;
        if (packaged === null) delete rec.root_held;
        else if (rec.root_held?.packaged !== packaged || rec.root_held.seen_on !== today) rec.root_held = { packaged, seen_on: today };
      }
      // 席位：成员没有席位且许可内仍有余量时自动分配（G0；生产由管理员在控制台分配）
      // 第 76 批（D-354，对抗式审查 R1-02）：只给在用的成员——被移出 / 停用、从没分到席位的人，他那台没吊销的电脑原来每次同步都会把
      // 空出来的席位占走（同事随后 409 seats_full）；手动分配 assignSeat 早就拒绝停用成员，自动分配同一口径
      const seatHolder = cp.accountOfMember(t.tid, cert.memberId);
      if (!t.seatsByUser.has(cert.memberId) && cert.role !== "node" && (!seatHolder || cp.memberActive(seatHolder))) {
        const active = [...t.seatsByUser.values()].filter((s) => !s.revoked_at).length;
        if (active < t.seats) {
          t.seatCounter += 1;
          const sid = `seat_${t.tid}_${t.seatCounter}`;
          t.seatsByUser.set(cert.memberId, { sid, uid: cert.memberId, assigned_at: cp.iso(), revoked_at: null });
          // 席位分配单独记一条（复核 S9A-09），随本请求的主记录一并“先记、写盘失败补记已撤销”（复核 S9A-22）
          const seatEntry = { tid: t.tid, actor: { kind: "device" as const, id: cert.deviceId, fp: certFingerprint(cert) }, action: "seat.assign", target: sid };
          const ctx = cp.auditCtx.get(res);
          if (ctx) ctx.extra = [...(ctx.extra ?? []), seatEntry];
        }
      }
      // 第 44 批：带了账号会话的登记把会话绑到这台设备（会话还没绑设备、账号就是证书上的成员）
      if (req.headers["x-kwl-session"] !== undefined) {
        try {
          const me = cp.sessionOf(req, true)!;
          // 第 71 批（D-298）：同时登录已满时不绑（席位那一步由账号闸回 session_device_limit，客户端回登录页选一台退出）
          if (me.a.tid === t.tid && cp.uidOfAccount(me.a) === cert.memberId && me.s.device_id === null && me.s.kind === "desktop" && cp.deviceRoomOf(me.a, cert.deviceId) === "ok") {
            cp.bindSession(me.s, cert.deviceId);
          }
        } catch {
          // 会话无效不影响登记本身（席位令牌那一步再要求登录）
        }
      }
      // 已登记、证书未变：每次同步都会来一次，登记本身不记；顺带分配了席位则只记席位分配
      if (!changed) {
        const ctx = cp.auditCtx.get(res);
        const seatOnly = ctx?.extra?.[0];
        if (ctx && seatOnly) cp.auditCtx.set(res, { entry: seatOnly, written: false });
        else cp.auditCtx.delete(res);
      }
      return cp.send(res, 200, { ok: true, directory_version: t.directoryVersion, seat: t.seatsByUser.get(cert.memberId)?.sid ?? null });
    }

    // ─── 开通码 / 邀请码兑换（第 13 批；未登记设备，凭码本身）：成功即返回律所与成员信息和一次性认领凭据 ───
    if (method === "POST" && p === "/v1/activation/redeem") {
      if (!cp.redeemAllowed(String(req.socket.remoteAddress ?? "?"))) throw new CpError(429, "rate_limited", "尝试过于频繁，请稍后再试");
      const b = cp.parseJson(raw);
      const code = normalizeActivationCode(b.code);
      const mac = code ? activationCodeMac(cp.codePepper, code) : null;
      const ix = mac ? cp.codeIndex.get(mac) : undefined;
      const ht = ix ? cp.tenants.get(ix.tid) : undefined;
      const hr = ix && ht ? ht.activations.get(ix.id) : undefined;
      // 码不对、过期、作废、已用、超出再兑换窗口：同一句话（不区分，防枚举）
      if (!ht || !hr || !cp.sameHex(hr.code_mac, mac!) || !cp.redeemable(ht, hr)) throw new CpError(400, "code_invalid", "开通码不正确或已失效，请向发码人重新获取");
      const t = ht;
      const r = hr;
      if (!cp.licenseValid(t)) throw new CpError(402, "license_expired", "律所订阅已到期，请联系中软开通");
      // 第 74 批（QB-7）：要求账号登录的律所，码必须在注册（建账号）的同一步里用——原来这里不看账号就认领，创始码随后在登记律所根时用掉，
      // 律所根登记在一台没有账号的电脑上（落到“你已退出登录”、没有注册入口），之后同码、新码都被“根已登记即拒创始码”挡住，律所卡死。
      // 现在不改任何状态（码不认领、不消耗），告诉客户端改去注册页带上这个码（与注册页填码同一路径：建账号与认领在同一个请求里）
      if (t.accounts_required === true) throw new CpError(409, "account_required", "这个码要在注册账号时一起填写：请到注册页注册（码不会因此用掉）", { next: "register" });
      const secret = newClaimSecret();
      r.status = "claimed";
      r.claim_hash = claimSecretHash(secret);
      r.claimed_at = cp.iso();
      r.first_claimed_at = r.first_claimed_at ?? r.claimed_at;
      r.redeem_count = (r.redeem_count ?? 0) + 1;
      cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "claimant", id: r.id }, action: "activation.redeem", target: r.id }, written: false });
      const body: ActivationRedeemResult = {
        ok: true,
        tid: t.tid,
        activation_id: r.id,
        kind: r.kind,
        firm: { slug: cp.firmSlugOf(t.tid)!, name: t.name ?? t.tid },
        member: { slug: r.member.slug, name: r.member.name, role: r.member.role },
        claim_secret: secret,
        edition: t.edition,
      };
      return cp.send(res, 200, body);
    }
    // ─── 成员入组申请（凭认领凭据 + 设备签名私钥的持有证明；只含公钥） ───
    if (method === "POST" && p === "/v1/join-requests") {
      const b = cp.parseJson(raw);
      const t = cp.claimTenant(b.tid);
      const rec = cp.claimOf(t, b.activation_id, b.claim_secret, "member");
      const deviceId = String(b.device_id ?? "");
      const signPub = String(b.sign_pub ?? "");
      const encPub = String(b.enc_pub ?? "");
      if (!DEVICE_ID_PATTERN.test(deviceId)) throw new CpError(400, "device_id_invalid", "设备编号不合法");
      if (signPub.length > 4096 || encPub.length > 4096 || !cp.keysOk(signPub, encPub)) throw new CpError(400, "public_key_invalid", "公钥格式不对");
      // 设备编号只能是 dev_<律所>_<成员>（复核 A-02）；申请须带成员机用邀请码本机秘密段做的 HMAC（复核 A-01，管理员机核对）。
      // 第 44 批（D-186）：账号登录生成的新设备入组用预先分配的编号（第 2～9 台加 _D<n>），没有邀请码本机段 → 不带 HMAC，由批准方人工核对核对码
      if (deviceId !== (rec.via_account ? rec.device_id : expectedJoinDeviceId(cp.firmSlugOf(t.tid) ?? "", rec.member.slug))) throw new CpError(400, "device_id_invalid", "设备编号不合法");
      const jmac = String(b.mac ?? "");
      if (!rec.via_account && !/^[0-9a-f]{64}$/.test(jmac)) throw new CpError(400, "join_mac_missing", "邀请码不完整（缺少本机核对段），请向管理员核对邀请码");
      if (rec.via_account) {
        const acc = cp.accounts.get(rec.via_account);
        if (!acc || acc.status !== "active") throw new CpError(403, "claim_invalid", "开通凭据无效或已过期，请重新登录");
        // 第 76 批（第二轮评分环境准备时发现）：这里原来按“登记过、未移除的电脑数”比“同时登录上限”——第 71 批（D-298）之前的口径。
        // 登录时按 D-298 放行（同时登录的电脑没满），走到入组申请又按登记数拒绝；提示“去别的设备上解绑”，界面也不列出是哪几台（早已不登录的残留电脑占着名额）。
        // 改为与登录同一口径（deviceRoomOf），拒绝时附上电脑列表（与登记、恢复两处一致）
        const room = cp.deviceRoomOf(acc, null);
        if (room !== "ok") throw new CpError(409, "device_limit", room === "registered" ? `这个账号登记过的电脑已达 ${cp.registeredCapOf(acc)} 台：请先移除一台不再使用的电脑` : `这个账号同时登录的电脑已达上限（${cp.deviceLimitOf(acc)} 台），请选一台退出登录`, cp.onboardingOf(acc, null, false));
      }
      if (t.devices.has(deviceId) || t.preRevoked.has(deviceId)) throw new CpError(409, "device_exists", "该设备编号已登记或已吊销");
      const proofOk = verifyBytes(signPub, joinProofBytes({ tid: t.tid, activationId: rec.id, deviceId, signPublicKeyPem: signPub, encPublicKeyPem: encPub }), String(b.proof ?? ""));
      if (!proofOk) throw new CpError(400, "join_proof_invalid", "入组证明无效");
      const open = [...t.joinRequests.values()].find((x) => x.activation_id === rec.id && x.status === "pending");
      if (open) {
        // 同一台设备重发（网络中断后重试）：原样返回；换了设备或公钥：先等管理员处理前一个
        if (open.device_id === deviceId && open.sign_pub === signPub && open.enc_pub === encPub) return cp.send(res, 200, { ok: true, join_request_id: open.id, status: open.status });
        throw new CpError(409, "join_pending", "已有一个等待批准的申请");
      }
      if (rec.join_attempts >= 3) throw new CpError(409, "join_attempts_exceeded", "申请次数已用完，请向管理员重新获取邀请码");
      if ([...t.joinRequests.values()].filter((x) => x.status === "pending").length >= 100) throw new CpError(409, "too_many_pending", "等待批准的申请过多");
      rec.join_attempts += 1;
      const jr: JoinRequestRecord = {
        id: cp.newRecordId("jr"),
        activation_id: rec.id,
        member_slug: rec.member.slug,
        role: rec.member.role,
        device_id: deviceId,
        sign_pub: signPub,
        enc_pub: encPub,
        created_at: cp.iso(),
        status: "pending",
        decided_at: null,
        decided_by: null,
        cert: null,
        firm_bundle: null,
        ...(rec.via_account ? {} : { mac: jmac }),
        admin_mac: null,
      };
      t.joinRequests.set(jr.id, jr);
      // 提交申请后不能再兑换，显示名不再需要（复核 A-16：被拒绝、次数用完的邀请也不留姓名）
      rec.member.name = null;
      cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "claimant", id: rec.id }, action: "join.request", target: jr.id }, written: false });
      return cp.send(res, 200, { ok: true, join_request_id: jr.id, status: jr.status });
    }
    // 成员取回申请结果（凭认领凭据；批准后附证书与律所根公钥）
    const rjf = /^\/v1\/join-requests\/([A-Za-z0-9_-]{1,64})\/fetch$/.exec(p);
    // 第 72 批（U-2）：带设备签名的取回 / 撤回是“接收团队共享事项”申请（凭这台电脑的设备签名），在下面设备签名一节处理
    if (method === "POST" && rjf && req.headers["x-kwl-device"] === undefined) {
      const b = cp.parseJson(raw);
      const t = cp.claimTenant(b.tid);
      const jr = t.joinRequests.get(rjf[1]!);
      const rec = jr ? t.activations.get(jr.activation_id) : undefined;
      if (!jr || !rec || !rec.claim_hash || typeof b.claim_secret !== "string" || !cp.sameHex(rec.claim_hash, claimSecretHash(b.claim_secret))) throw new CpError(403, "claim_invalid", "开通凭据无效或已过期");
      // 批准 30 天后不再凭认领凭据取回（复核 A-11）
      if (jr.status === "approved" && Date.parse(jr.decided_at ?? "") + 30 * DAY_MS < cp.now()) throw new CpError(403, "claim_invalid", "开通凭据无效或已过期");
      const expired = jr.status === "pending" && Date.parse(jr.created_at) + 7 * DAY_MS < cp.now();
      // 第 76 批：账号申请里的成员已移出 / 停用或角色已改 → 不会再被批准，告诉那台电脑别再等
      const dead = jr.status === "pending" && (cp.accountJoinState(t, jr) ?? "ok") !== "ok";
      const status = expired || dead || jr.status === "withdrawn" ? "rejected" : jr.status;
      return cp.sendRaw(res, 200, { ok: true, status, ...(jr.decided_by === "check_code" ? { reason: "check_code_locked" } : {}), ...(status === "approved" ? { cert: jr.cert, root_public_key_pem: t.root_public_key_pem, firm_bundle: jr.firm_bundle, admin_mac: jr.admin_mac } : {}) });
    }
    // 成员撤回自己的待批准申请（复核 A-09：“重新输入”时让控制面也放下，不必等 7 天）
    const rjw = /^\/v1\/join-requests\/([A-Za-z0-9_-]{1,64})\/withdraw$/.exec(p);
    if (method === "POST" && rjw && req.headers["x-kwl-device"] === undefined) {
      const b = cp.parseJson(raw);
      const t = cp.claimTenant(b.tid);
      const jr = t.joinRequests.get(rjw[1]!);
      const rec = jr ? t.activations.get(jr.activation_id) : undefined;
      if (!jr || !rec || !rec.claim_hash || typeof b.claim_secret !== "string" || !cp.sameHex(rec.claim_hash, claimSecretHash(b.claim_secret))) throw new CpError(403, "claim_invalid", "开通凭据无效或已过期");
      if (jr.status === "pending") {
        Object.assign(jr, { status: "withdrawn", decided_at: cp.iso(), decided_by: "member" });
        cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "claimant", id: rec.id }, action: "join.withdraw", target: jr.id }, written: false });
      }
      return cp.send(res, 200, { ok: true, status: jr.status });
    }

    // ─── 网关与检索服务订阅（服务间凭据） ───
    if (method === "GET" && p === "/v1/feed/gateway") {
      cp.requireService(req);
      return cp.send(res, 200, await cp.seal("kwl-gateway-feed", cp.feedBody()));
    }
    // ─── V55：中继报告“按确认删除了”、运营在中继上动手前先来问（服务间凭据） ───
    if (method === "POST" && p === "/v1/feed/relay-events") {
      cp.requireService(req);
      const evs = cp.parseJson(raw).events;
      if (!Array.isArray(evs) || evs.length < 1 || evs.length > 100 || !evs.every(isRelayDeletedEvent)) throw new CpError(400, "record_invalid", "上报内容不合法");
      let recorded = 0;
      for (const e of evs) {
        // 已不在册的租户、对不上的确认编号：照样算收到（重发也不会有结果）
        const t = cp.tenants.get(e.tid);
        if (!t || !cp.gov.noteDeleted(t, e)) continue;
        recorded += 1;
        cp.audit({ tid: t.tid, actor: { kind: "service", id: "relay" }, action: "matter.delete_executed", target: e.matter_id, result: "ok" });
      }
      return cp.send(res, 200, { ok: true, recorded });
    }
    if (method === "POST" && p === "/v1/relay-ops/authorize") {
      cp.requireService(req);
      const q = cp.parseJson(raw);
      if (!isRelayOpAsk(q)) throw new CpError(400, "relay_op_invalid", "请求不合法");
      const t = cp.tenants.get(q.tid);
      if (!t) {
        // 控制面已没有这家：只许清掉它留在中继上的整份数据
        if (q.op === "tenant_purge") return cp.send(res, 200, { ok: true, confirmation_id: null });
        throw new CpError(404, "tenant_unknown", "控制面没有这家律所");
      }
      // 整体删除 = 退约后清数据：订阅没终止的不许（否则它就是绕过按事项确认的一条路）
      if (q.op === "tenant_purge" && cp.tenantStatus(t) !== "terminated") throw new CpError(409, "tenant_active", "这家律所的订阅还没有终止，不能整体删除它的加密副本");
      const x = cp.gov.authorizeRelayOp(t, q);
      if (!x.duplicate) cp.audit({ tid: t.tid, actor: { kind: "ops", id: q.operator }, action: `relay.${q.op}`, target: q.matter_id ?? t.tid, result: "ok" });
      return cp.send(res, 200, { ok: true, confirmation_id: x.request?.id ?? null, ...(x.duplicate ? { duplicate: true } : {}) });
    }
    // ─── API 路由订阅与健康上报（第 44 批；服务间凭据） ───
    if (method === "GET" && p === "/v1/feed/routing") {
      cp.requireService(req);
      return cp.sendRaw(res, 200, await cp.seal("kwl-routing-feed", routingFeedBody(cp.routing, cp.now())));
    }
    if (method === "POST" && p === "/v1/feed/routing-health") {
      cp.requireService(req);
      try {
        recordHealth(cp.routing, cp.parseJson(raw), cp.now());
      } catch (e) {
        if (e instanceof RoutingError) throw new CpError(e.status, e.code, e.message);
        throw e;
      }
      cp.checkRouteAlerts();
      return cp.send(res, 200, { ok: true, version: cp.routing.version });
    }
    // ─── 额度租约 v2（第 44 批）：网关按席位领一段额度、本地扣减；回报逐请求记录，控制面按请求编号去重入账（服务间凭据） ───
    if (method === "POST" && p === "/v1/quota/lease") {
      cp.requireService(req);
      const b = cp.parseJson(raw);
      const t = cp.tenantOf(String(b.tid ?? ""));
      if (!cp.licenseValid(t)) throw new CpError(402, "license_expired", "律所订阅已到期：不发放额度");
      const sid = String(b.sid ?? "");
      const seat = [...t.seatsByUser.values()].find((x) => x.sid === sid);
      if (!seat || seat.revoked_at) throw new CpError(403, "seat_revoked", "席位不存在或已收回");
      const acc = cp.accountOfMember(t.tid, seat.uid);
      if (acc && acc.status !== "active") throw new CpError(403, "account_disabled", "账号已停用");
      const { q, ctx } = cp.qOf(t);
      const est = (b.need_estimate && typeof b.need_estimate === "object" ? b.need_estimate : {}) as Record<string, unknown>;
      const allowed = ctx.plan.models;
      // 第 77 批（D-377）：专业数据库检索——只对开通了的律所放行；预占用 = K3.1 Pro 按估算 token + 插件与沙箱费的估算
      const research = est.kind === "research";
      // 第 78 批（D-379）：通用办公——只对开通了的律所放行；预占用与检索同一算法（K3.1 Pro 按估算 token + 沙箱费），计费别名 kha-office
      const office = est.kind === "office";
      if (research && !cp.researchOf(t).enabled) throw new CpError(403, "research_disabled", "本所还没有开通专业数据库检索（请联系管理员在云端控制台开通）");
      if (office && !cp.officeOf(t).enabled) throw new CpError(403, "office_disabled", "本所还没有开通通用办公（请联系管理员在云端控制台开通）");
      // V55 G1a：按人开通——管理员只开给了一部分成员
      if (office && !cp.gov.officeFor(t, seat.uid)) throw new CpError(403, "office_not_allowed", "管理员没有给你开通通用办公：请联系本所管理员");
      if (!research && !office && allowed && typeof est.alias === "string" && !allowed.includes(est.alias)) throw new CpError(403, "model_not_allowed", "本所套餐不含这个模型");
      let l: ReturnType<typeof leaseQuota>;
      try {
        l = leaseQuota(q, ctx, { sid, uid: seat.uid, holder: b.holder, need: research || office ? cp.researchNeed(ctx.plan, est, office ? "kha-office" : "kha-research") : cp.needUnits(ctx.plan, est), want: b.want, ttl_ms: b.ttl_ms });
      } catch (e) {
        cp.quotaCount(`lease_denied:${e instanceof QuotaError && /^[a-z_]{1,40}$/.test(e.code) ? e.code : "other"}`);
        // 第 56 批：因全所约束被拒时留下“最近被拒的那次请求”（quota.ts last_denied，视图据此如实显示暂停）。出错的请求会整体回滚内存状态，
        // 所以这里自己落盘并直接回 402（应答体与外层出错路径相同），不再往外抛。
        // V55 D5：撞到个人上限的日期留下来（每人每天一条），同样自己落盘直接回
        if (e instanceof QuotaError && e.code === "quota_seat_limit" && noteLimitHit(q, seat.uid, dayOf(cp.now()))) return cp.send(res, 402, { error: { code: e.code, message: e.message } });
        if (e instanceof QuotaError && e.status === 402 && q.last_denied && ["quota_cap_reached", "quota_exhausted", "quota_burst"].includes(e.code)) return cp.send(res, 402, { error: { code: e.code, message: e.message } });
        throw e;
      }
      cp.quotaCount(l.limited_by ? `lease_limited:${l.limited_by}` : "lease_ok");
      return cp.send(res, 200, { lease_id: l.lease_id, unit: l.unit, units: l.units, expires_at: l.expires_at, limited_by: l.limited_by, price_version: currentPrices(cp.routing).version, allowed_aliases: allowed, ...(research ? { research: { sources: cp.researchOf(t).sources } } : {}) });
    }
    if (method === "POST" && p === "/v1/quota/settle") {
      cp.requireService(req);
      const b = cp.parseJson(raw);
      const t = cp.tenantOf(String(b.tid ?? ""));
      const { q, ctx } = cp.qOf(t);
      const leaseId = typeof b.lease_id === "string" ? b.lease_id : "";
      const l = q.leases[leaseId];
      // 迟到的回报（租约已过保留期）仍入账（按请求编号去重），只是不再记到租约上
      if (l && b.holder !== l.holder) throw new CpError(403, "lease_holder_mismatch", "租约不属于该网关实例");
      if (!Array.isArray(b.records) || b.records.length > 2000) throw new CpError(400, "records_invalid", "用量记录不合法（每次至多 2000 条）");
      const rows = (b.records as Record<string, any>[]).map((r) => cp.rowOf(t, r, ctx.plan));
      const fresh = cp.book.append(rows.filter((r) => !cp.book.has(r.request_id)));
      // 第 75 批（V49）：只对去重后的新行置位有效使用（网关重发不会重复记）；写索引失败不影响入账
      cp.activity.noteLedger(fresh);
      for (const r of fresh) chargeLease(q, r.lease_id ?? (l ? leaseId : null), r.charge);
      let closed = false;
      if (b.final === true && l) closed = closeLease(q, leaseId, b.holder, cp.now());
      sweepLeases(q, cp.now());
      if (fresh.length) cp.checkAlerts(t, new Set(fresh.map((r) => r.uid).filter((x): x is string => !!x)));
      // 第 62 批：估算的行不扣额度——按上游每小时至多一条告警，让运营知道有用量没有采到（持续出现即用量采集坏了）
      for (const r of fresh) {
        if (r.reconcile !== "pending") continue;
        cp.quotaCount("usage_missing");
        const key = `usage_missing:${r.provider ?? ""}`;
        if (cp.now() - (cp.routeAlertSent.get(key) ?? 0) < 3600_000) continue;
        cp.routeAlertSent.set(key, cp.now());
        cp.addAlert({ kind: "usage_missing", level: "warn", tid: t.tid, aid: r.aid, provider: r.provider, pct: null, message: `上游${r.provider ? `“${cp.routing.providers.find((x) => x.id === r.provider)?.label ?? r.provider}”` : ""}有请求没给出用量，已按估算记为待对账（不计入额度）` });
      }
      cp.quotaCount("settle_ok");
      return cp.send(res, 200, { ok: true, accepted: fresh.length, duplicates: rows.length - fresh.length, closed, ...(l?.revoked ? { revoked: true } : {}) });
    }

    // 以下一律设备签名
    const { t, dev } = await cp.authDevice(req, path, raw);
    const mark = (action: string, target: string | null = null) =>
      cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "device", id: dev.cert.deviceId, fp: certFingerprint(dev.cert) }, action, target }, written: false });

    // ─── 第 75 批（V49，A3 §3.4）：律师端使用统计事件（4 种、只含枚举与小整数）——设备签名、不要求账号会话（退出登录后也能补报）。
    // 键名白名单整批校验；每批 ≤ 200、请求体 ≤ 64 KB；每台设备每个北京时间日 ≤ 500 条（超出丢弃 + 每天至多一条告警）；
    // 时钟按签名时刻校正、40 天前的丢弃；(租户, 设备, 事件编号) 去重。缺省开启（待拍板 2：律所管理员关闭开关本批不做）。不写审计（例行上报）
    if (method === "POST" && p === "/v1/devices/activity") {
      if (dev.cert.role === "node") throw new CpError(403, "node_device", "节点设备不上报使用统计");
      // 安全审查 SR75-P3-2：已停用 / 移出团队的成员的电脑（尚未吊销）不再上报
      cp.requireDeviceMemberActive(t, dev);
      if (Buffer.byteLength(raw, "utf8") > EVENT_LIMITS.bodyMaxBytes) throw new CpError(400, "activity_invalid", "请求体过大（至多 64 KB）");
      let evs;
      try {
        evs = parseActivityBody(cp.parseJson(raw), t.tid);
      } catch (e) {
        if (e instanceof ActivityInvalid) throw new CpError(400, "activity_invalid", e.message);
        throw e;
      }
      // V55 G0④：管理员关掉了使用统计——一条都不留。旧客户端把 dropped 当已处理，不会一直重发
      if (cp.gov.statsOff(t)) return cp.send(res, 200, { accepted: [], duplicate: [], dropped: evs.map((e) => ({ id: e.id, reason: "disabled" })), server_time: cp.iso(), disabled: true });
      const recv = cp.now();
      const signed = Number(req.headers["x-kwl-ts"]);
      const recvDay = dayOf(recv);
      const uid = dev.cert.memberId;
      const aid = cp.accountOfMember(t.tid, uid)?.aid ?? null;
      const accepted: string[] = [];
      const duplicate: string[] = [];
      const dropped: { id: string; reason: "too_old" | "rate_limited" }[] = [];
      const rows: ActivityEventRow[] = [];
      const batch = new Set<string>();
      let used = cp.activity.deviceDayCount(t.tid, dev.cert.deviceId, recvDay);
      let flood = false;
      for (const e of evs) {
        if (batch.has(e.id) || cp.activity.has(t.tid, dev.cert.deviceId, e.id)) {
          duplicate.push(e.id);
          continue;
        }
        batch.add(e.id);
        const adj = adjustAt(e.at, signed, recv);
        if (adj.at < recv - EVENT_LIMITS.maxAgeDays * DAY_MS) {
          dropped.push({ id: e.id, reason: "too_old" });
          continue;
        }
        if (used >= EVENT_LIMITS.perDeviceDay) {
          dropped.push({ id: e.id, reason: "rate_limited" });
          flood = true;
          continue;
        }
        used += 1;
        rows.push({ v: 1, id: e.id, tid: t.tid, dev: dev.cert.deviceId, uid, aid, type: e.type, at_adj: cp.iso(adj.at), at_client: cp.iso(e.at), recv_at: cp.iso(recv), day: dayOf(adj.at), a: e.a, ...(adj.skew ? { f: ["skew"] as ["skew"] } : {}) });
        accepted.push(e.id);
      }
      try {
        cp.activity.appendEvents(rows);
      } catch {
        throw new CpError(500, "activity_unavailable", "使用统计暂时写不进去：稍后会自动重发");
      }
      if (flood && cp.activity.noteFlood(t.tid, dev.cert.deviceId, recvDay)) cp.addAlert({ kind: "device_flag", level: "warn", tid: t.tid, aid, provider: null, pct: null, message: `一台电脑今天上报的使用统计超过 ${EVENT_LIMITS.perDeviceDay} 条，超出部分已丢弃（可能是自动化脚本或客户端缺陷）` });
      return cp.send(res, 200, { accepted, duplicate, dropped, server_time: cp.iso(recv) });
    }
    if (method === "GET" && p === "/v1/directory") return cp.send(res, 200, await cp.seal("kwl-device-directory", cp.directoryBody(t)));
    if (method === "GET" && p === "/v1/license") {
      cp.requireDeviceMemberActive(t, dev);
      return cp.send(res, 200, await cp.seal("kwl-license", cp.issueLicense(t)));
    }
    if (method === "GET" && p === "/v1/tenant-salt") {
      const body: TenantSaltBody = { tid: t.tid, purpose: "anon_matter", salt_b64: t.salt_b64, issued_at: t.created_at };
      return cp.send(res, 200, await cp.seal("kwl-tenant-salt", body));
    }
    if (method === "POST" && p === "/v1/seat-token") {
      mark("seat_token.issue", t.seatsByUser.get(dev.cert.memberId)?.sid ?? null);
      if (!cp.licenseValid(t)) throw new CpError(402, "license_expired", "许可已到期：不签发席位令牌");
      cp.requireDeviceMemberActive(t, dev);
      const seat = t.seatsByUser.get(dev.cert.memberId);
      if (!seat) throw new CpError(402, "no_seat", "该成员没有席位");
      if (seat.revoked_at) throw new CpError(403, "seat_revoked", "席位已吊销");
      cp.accountGate(req, t, dev);
      // 客户端最低版本（契约 §2.5）：已登录的旧客户端在续期席位令牌时拿到 426
      if (cp.clients.min_version && dev.client_version && dev.client_version !== "legacy" && compareVersion(dev.client_version, cp.clients.min_version) < 0) throw new CpError(426, "client_outdated", `客户端版本过旧，请升级到 ${cp.clients.min_version} 或以上`, { min_version: cp.clients.min_version });
      // 第 74 批（SR3-P1-1）：团队工作空间另按 clients.team_min_version（没报版本按低版本）
      cp.teamVersionGate(t, dev);
      cp.issueGate(t.tid, dev.cert.deviceId, "seat_token");
      return cp.send(res, 200, await cp.seatToken(t, dev, seat.sid, cp.seatTtl));
    }
    // 支持服务专用的短期凭据（第 9 批复核 S9B-03）：受众只有 "support"、15 分钟；网关、检索、分发拒收——诊断包上传不再把通用席位令牌交给支持域
    if (method === "POST" && p === "/v1/support-token") {
      mark("support_token.issue", t.seatsByUser.get(dev.cert.memberId)?.sid ?? null);
      if (!cp.licenseValid(t)) throw new CpError(402, "license_expired", "许可已到期：不签发");
      cp.requireDeviceMemberActive(t, dev);
      const seat = t.seatsByUser.get(dev.cert.memberId);
      if (!seat) throw new CpError(402, "no_seat", "该成员没有席位");
      if (seat.revoked_at) throw new CpError(403, "seat_revoked", "席位已吊销");
      cp.accountGate(req, t, dev);
      cp.issueGate(t.tid, dev.cert.deviceId, "support_token");
      return cp.send(res, 200, await cp.seatToken(t, dev, seat.sid, SUPPORT_TOKEN_TTL_SECONDS, "support"));
    }
    // 通知服务专用凭据（第 10 批 S9）：受众只有 "notify"；网关、检索、分发、支持服务都拒收——期限提醒的密文与投递不用通用席位令牌
    if (method === "POST" && p === "/v1/notify-token") {
      mark("notify_token.issue", t.seatsByUser.get(dev.cert.memberId)?.sid ?? null);
      if (!cp.licenseValid(t)) throw new CpError(402, "license_expired", "许可已到期：不签发");
      cp.requireDeviceMemberActive(t, dev);
      const seat = t.seatsByUser.get(dev.cert.memberId);
      if (!seat) throw new CpError(402, "no_seat", "该成员没有席位");
      if (seat.revoked_at) throw new CpError(403, "seat_revoked", "席位已吊销");
      cp.accountGate(req, t, dev);
      cp.issueGate(t.tid, dev.cert.deviceId, "notify_token");
      return cp.send(res, 200, await cp.seatToken(t, dev, seat.sid, NOTIFY_TOKEN_TTL_SECONDS, "notify"));
    }
    // 共享中继专用凭据（第 11 批 S11）：受众只有 "relay"；网关、检索、分发、支持、通知服务都拒收——团队事项的密文同步不用通用席位令牌。
    // 是否允许按律所策略由中继服务核对（订阅里的 share_relay）；这里只看席位与许可
    if (method === "POST" && p === "/v1/relay-token") {
      mark("relay_token.issue", t.seatsByUser.get(dev.cert.memberId)?.sid ?? null);
      if (!cp.licenseValid(t)) throw new CpError(402, "license_expired", "许可已到期：不签发");
      cp.requireDeviceMemberActive(t, dev);
      const seat = t.seatsByUser.get(dev.cert.memberId);
      if (!seat) throw new CpError(402, "no_seat", "该成员没有席位");
      if (seat.revoked_at) throw new CpError(403, "seat_revoked", "席位已吊销");
      cp.accountGate(req, t, dev);
      // 第 74 批（SR3-P1-1）：旧客户端收不到同事的任务行（中继凭据）；全局 clients.min_version 同样适用
      if (cp.clients.min_version && dev.client_version && dev.client_version !== "legacy" && compareVersion(dev.client_version, cp.clients.min_version) < 0) throw new CpError(426, "client_outdated", `客户端版本过旧，请升级到 ${cp.clients.min_version} 或以上`, { min_version: cp.clients.min_version });
      cp.teamVersionGate(t, dev);
      cp.issueGate(t.tid, dev.cert.deviceId, "relay_token");
      return cp.send(res, 200, await cp.seatToken(t, dev, seat.sid, RELAY_TOKEN_TTL_SECONDS, "relay"));
    }
    if (method === "GET" && p === "/v1/policy") return cp.send(res, 200, await cp.seal("kwl-firm-policy-current", t.policy));
    // ─── 本所用量与额度（第 44 批 v2）：成员看本所与自己的百分比、剩余、重置时间；管理员与合伙人另看用量数与按成员明细 ───
    if (method === "GET" && p === "/v1/quota") {
      // 第 72 批（安全审查 P0-2）：按有效角色（被降级 / 移出的管理员不再看按成员明细）
      const detail = ((r) => r === "admin" || r === "partner")((() => { try { return cp.effectiveRoleOf(t, dev); } catch { return "none"; } })());
      const { q, ctx } = cp.qOf(t);
      const plan = ctx.plan;
      const me = cp.accountOfMember(t.tid, dev.cert.memberId);
      const view = quotaView(q, ctx, { detail, uid: dev.cert.memberId, sid: t.seatsByUser.get(dev.cert.memberId)?.sid ?? null, memberName: (uid) => cp.accountOfMember(t.tid, uid)?.name ?? null });
      // 模型显示名取路由登记里的（运营改了路由，客户端跟着变）
      const models = view.models.map((m) => ({ ...m, label: cp.modelLabel(m.alias) }));
      // 本人的使用明细（第 47 批，对照 Kimi“我的额度”下的使用明细）：本期最近 20 条，只有本人的行；只给时间、问答或任务、模型、token、金额与结果，不含请求内容
      // 第 62 批：charge_ratio = 这一条占本人分母的比例（律师端只显示百分比，不在客户端用 charge 折算金额）；估算的行不计入（pending）
      // 第 68 批（V42）：明细与 personal 大数字用同一个分母（personalDenom；原来明细按“个人上限 ?? 每席位额度”，单席位加量后两者对不上），
      // 信封带 ratio_basis = "personal"，客户端据此不再折算
      const ownDenom = cp.personalDenom(q, ctx, dev.cert.memberId);
      // 第 70 批（V44）：每行另给客户端请求编号（出站闸门自己生成的 kwlg_…，云端账本本来就记着）与是否本机发出——
      // 律师端内核在本机按编号对回“哪件事项的哪个任务”（事项名只在本机显示，不上云）
      const ownRecent = cp.book.query({ tid: t.tid, uid: dev.cert.memberId, from: q.period_from, to: q.period_to, limit: 20 }).rows.map((r) => ({
        at: r.at,
        client_request_id: r.client_request_id ?? null,
        this_device: r.dev === dev.cert.deviceId,
        kind: r.qa ? ("qa" as const) : ("task" as const),
        alias: r.alias,
        label: r.alias ? cp.modelLabel(r.alias) : null,
        tokens_in: (r.usage ?? r.est_usage)?.input ?? 0,
        tokens_cached: (r.usage ?? r.est_usage)?.cached ?? 0,
        tokens_out: (r.usage ?? r.est_usage)?.output ?? 0,
        charge: r.charge,
        charge_ratio: ratio(r.charge, ownDenom),
        unit: r.unit,
        // 第 68 批：金额只给管理员与合伙人（律师端只显示百分比）
        value_cny: detail && r.value_micro !== null ? cp.cny(r.value_micro) : null,
        outcome: r.outcome,
        partial: r.partial === true,
        estimated: r.usage_source === "estimated",
        pending: r.reconcile === "pending",
      }));
      // 第 66 批（V40）：个人口径——真正卡住“我”的那一项（额度、律所上限、频率窗口、个人上限四者最小，availability 折算）；
      // 分母：个人上限（设了或套餐对个人生效）> 单席位律所的总额度 > 每席位额度。不改已有字段，只追加
      const pDenom = cp.personalDenom(q, ctx, dev.cert.memberId);
      const mySid = t.seatsByUser.get(dev.cert.memberId)?.sid ?? "";
      const av = availability(q, ctx, mySid, dev.cert.memberId);
      // 第 69 批（V43）：本期按天、按用途（任务 / 问答）——与 used_ratio 同一分母（pDenom）、同一计费口径（usedIn，账本同一批行）；
      // splitRatios 逐份累加后取差，各日之和、任务 + 问答都恰好等于 used_ratio（迁移前的已用 legacy 不分到天，作为起点偏移）。只含有调用的日子
      const qUnit = plan.quota_unit;
      const legacyMine = q.legacy && q.legacy.period_key === q.period_key ? (q.legacy.members?.[dev.cert.memberId] ?? 0) : 0;
      const myDays = cp.book.memberDaily(t.tid, dev.cert.memberId, q.period_from, q.period_to);
      const dayRatios = splitRatios(myDays.map((d) => usedIn(qUnit, d.task) + usedIn(qUnit, d.qa)), pDenom, legacyMine);
      const kindTot = myDays.reduce((s, d) => (addAgg(s.task, d.task), addAgg(s.qa, d.qa), s), { task: emptyAgg(), qa: emptyAgg() });
      const [taskRatio, qaRatio] = splitRatios([usedIn(qUnit, kindTot.task), usedIn(qUnit, kindTot.qa)], pDenom, legacyMine);
      const personal = {
        used_ratio: ratio(usedOf(q, ctx, dev.cert.memberId), pDenom),
        daily: myDays.map((d, i) => ({ day: d.day, ratio: dayRatios[i]!, requests: d.task.requests + d.qa.requests, qa_requests: d.qa.requests })),
        by_kind: { task: { ratio: taskRatio!, requests: kindTot.task.requests }, qa: { ratio: qaRatio!, requests: kindTot.qa.requests } },
        // 第 68 批（V42）：本人进行中的任务预留（只算本人席位的在途租约；原来客户端只能拿全所的 in_flight_ratio）
        in_flight_ratio: mySid ? ratio(outstanding(q, mySid), pDenom) : 0,
        // V55 D5：本期因系统失败返还的（used_ratio 已扣掉；各日之和 − refunded_ratio = used_ratio）
        ...(refundedIn(t.billing, qUnit, q.period_key, dev.cert.memberId) ? { refunded_ratio: ratio(refundedIn(t.billing, qUnit, q.period_key, dev.cert.memberId), pDenom) } : {}),
        // V55 第 8 项：本期别人调拨给我的净额（负数 = 调出去的）
        ...(transferNet(q, dev.cert.memberId) ? { transfer_ratio: Math.round((transferNet(q, dev.cert.memberId) / Math.max(1, seatUnits(ctx))) * 1000) / 1000 } : {}),
        remaining_ratio: Math.min(1, Math.max(0, ratio(av.avail, pDenom))),
        limited_by: av.avail >= pDenom ? null : av.by,
        // 暂停原因（null = 没暂停）：律所层面的暂停（本期用完、律所上限、频率窗口）优先，其次本人已无可用（个人上限等）
        paused: (view.firm.paused ?? (av.avail <= 0 ? av.by : null)) as "allowance" | "cap" | "burst" | "seat" | null,
      };
      // 本人按模型（份额按 token，不含金额；与 /v1/me/usage 的 by_model 同一口径）
      const mine = [...cp.book.memberModels(t.tid, dev.cert.memberId, q.period_from, q.period_to)];
      const mineTok = mine.reduce((n, [, x]) => n + x.tokens_in + x.tokens_out, 0);
      // 第 69 批（V43）：每个模型另带 used_ratio（计入本人额度的比例，与 personal.used_ratio 同一分母与口径，各模型之和 = used_ratio）
      const modelRatios = splitRatios(mine.map(([, x]) => usedIn(qUnit, x)), pDenom, legacyMine);
      const ownModels = mine.map(([alias, x], i) => ({ alias, label: cp.modelLabel(alias), share: ratio(x.tokens_in + x.tokens_out, mineTok), requests: x.requests, used_ratio: modelRatios[i]! })).sort((x, y) => y.share - x.share);
      // 套餐权益：说明、周期、频率窗口、可用模型（显示名，与模型目录同源；目录取不到用路由登记的显示名）——不下发金额与单价
      let planModels: string[];
      try {
        planModels = modelCatalogBody(cp.routing, plan, cp.now(), { tid: t.tid, uid: dev.cert.memberId }).models.filter((m) => (plan.models ? plan.models.includes(m.id) : m.available)).map((m) => m.label);
      } catch {
        planModels = (plan.models ?? cp.routing.models.filter((m) => m.enabled).map((m) => m.alias)).map((alias) => cp.modelLabel(alias));
      }
      return cp.send(res, 200, await cp.seal("kwl-quota-view", { tid: t.tid, issued_at: cp.iso(), plan: { id: plan.id, label: plan.label, note: plan.note, period: plan.period, burst: plan.burst, models: planModels, valid_until: t.subscription_until ?? null }, account: me ? { aid: me.aid, email: me.email, name: me.name } : null, accounts_required: t.accounts_required === true, ...view, models, own_recent: ownRecent, personal, own_models: ownModels, ratio_basis: "personal", research: { sources: cp.researchOf(t).enabled ? cp.researchOf(t).sources : [], prodb: cp.prodbAllowedOf(t), office: cp.gov.officeFor(t, dev.cert.memberId) } }));
    }
    // ─── 第 66 批（V40）：本人用量明细翻页（设备签名，同 /v1/quota；签名信封 kwl-usage-page）：before = 只要这一时刻之前的行，至多 100 条；
    // 只给本人的行（uid = 证书成员），字段同 own_recent（不含请求内容）；往前最多 180 天（账本保留期内）
    if (method === "GET" && p === "/v1/quota/usage") {
      const qs = new URL(path, "http://cp").searchParams;
      const beforeRaw = qs.get("before");
      const before = beforeRaw && Number.isFinite(Date.parse(beforeRaw)) ? new Date(Date.parse(beforeRaw)).toISOString() : null;
      if (beforeRaw && !before) throw new CpError(400, "before_invalid", "before 须为时刻（ISO）");
      const lim = Math.min(100, Math.max(1, Number.parseInt(qs.get("limit") ?? "50", 10) || 50));
      const { q, ctx } = cp.qOf(t);
      // 第 68 批（V42）：与 /v1/quota 的 personal 同一分母
      const ownDenom = cp.personalDenom(q, ctx, dev.cert.memberId);
      const r = cp.book.query({ tid: t.tid, uid: dev.cert.memberId, from: dayOf(cp.now() - 180 * DAY_MS), ...(before ? { before } : {}), limit: lim + 1 });
      const rows = r.rows.slice(0, lim).map((x) => ({
        at: x.at,
        // 第 70 批（V44）：同 /v1/quota 的 own_recent
        client_request_id: x.client_request_id ?? null,
        this_device: x.dev === dev.cert.deviceId,
        kind: x.qa ? ("qa" as const) : ("task" as const),
        alias: x.alias,
        label: x.alias ? cp.modelLabel(x.alias) : null,
        tokens_in: (x.usage ?? x.est_usage)?.input ?? 0,
        tokens_cached: (x.usage ?? x.est_usage)?.cached ?? 0,
        tokens_out: (x.usage ?? x.est_usage)?.output ?? 0,
        charge_ratio: ratio(x.charge, ownDenom),
        outcome: x.outcome,
        partial: x.partial === true,
        estimated: x.usage_source === "estimated",
        pending: x.reconcile === "pending",
        in_period: x.day >= q.period_from,
      }));
      const more = r.rows.length > lim;
      return cp.send(res, 200, await cp.seal("kwl-usage-page", { tid: t.tid, uid: dev.cert.memberId, issued_at: cp.iso(), rows, next_before: more && rows.length ? rows[rows.length - 1]!.at : null, ratio_basis: "personal" }));
    }
    // ─── 第 66 批（V40）：客户端模型目录——本所套餐下这台电脑的成员能选哪些模型（设备签名，同 /v1/quota；签名信封 kwl-model-catalog）。
    // 只给别名、显示名、说明、排序、思考方式、能力、入口与可用性；目标、上游、地址、密钥与上游型号一律不下发（modelCatalogBody 只组这些字段）
    if (method === "GET" && p === "/v1/models") {
      const { ctx } = cp.qOf(t);
      return cp.send(res, 200, await cp.seal("kwl-model-catalog", modelCatalogBody(cp.routing, ctx.plan, cp.now(), { tid: t.tid, uid: dev.cert.memberId })));
    }
    if (method === "PUT" && p === "/v1/quota/cap") {
      mark("quota.cap_set");
      cp.requireAdmin(t, dev);
      const b = cp.parseJson(raw);
      // 第 40 批：上限为本月总额度的百分比（monthly_cap_pct）；旧客户端的点数上限明确拒绝
      if ("monthly_cap" in b) throw new CpError(400, "cap_invalid", "已取消点数：月度上限请按百分比设置（monthly_cap_pct）");
      if (!("monthly_cap_pct" in b)) throw new CpError(400, "cap_invalid", "缺少月度上限（不设上限请传 null）");
      {
        const { q, ctx } = cp.qOf(t);
        quotaSetCap(q, ctx, b.monthly_cap_pct, dev.cert.deviceId);
      }
      const ctx = cp.auditCtx.get(res);
      if (ctx) ctx.entry.detail = t.quota.cap_pct === null ? { uncapped: 1 } : { cap_pct: t.quota.cap_pct };
      return cp.send(res, 200, { ok: true, cap_pct: t.quota.cap_pct });
    }
    // ─── 中软侧操作记录（S14 v0）：管理员与合伙人可取本所流水（控制面签名的分页；律所侧另行验链） ───
    if (method === "GET" && p === "/v1/audit") {
      if (!(cp.gov.isRisk(t, dev.cert.memberId) && certIssuerOf(dev.cert) === "firm_root")) cp.requireRevoker(t, dev);
      const after = Number(url.searchParams.get("after") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "500");
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new CpError(400, "audit_range_invalid", "分页参数不合法");
      const page: CpAuditPage = { tid: t.tid, records: cp.auditLog.list(t.tid, after, limit), head: cp.auditLog.head(t.tid), issued_at: cp.iso() };
      return cp.send(res, 200, await cp.seal("kwl-cp-audit-page", page));
    }
    if (method === "GET" && p === "/v1/connectors") {
      return cp.send(res, 200, await cp.seal("kwl-firm-connectors", { tid: t.tid, version: t.connectorsVersion, issued_at: cp.iso(), entries: [...t.connectors.values()] }));
    }
    const v55 = await cp.governanceDeviceRoute(req, res, method, p, url, raw, t, dev, mark);
    if (v55) return;
    if (method === "PUT" && p.startsWith("/v1/anon-matters/")) {
      const anon = decodeURIComponent(p.slice("/v1/anon-matters/".length));
      mark("anon_summary.update", /^[A-Za-z0-9_-]{1,64}$/.test(anon) ? anon : null);
      const s = validateSummary(cp.parseJson(raw));
      if (!s.ok) throw new CpError(400, s.reason, "事项匿名摘要不合法");
      if (s.value.anon !== anon) throw new CpError(400, "summary_anon_mismatch", "匿名编号与路径不符");
      // 第 76 批（D-352，对抗式审查 R1-03）：已停用 / 移出成员的电脑不能再改本所事项的摘要；版本一次至多前进 10,000——
      // 原来任一设备推一份版本 2^53−1 的摘要即可把事项钉死（负责人之后 +1 的更新一律被忽略，网关对该事项一直拒绝，只能改库恢复）
      cp.requireDeviceMemberActive(t, dev);
      const prev = t.anon.get(anon);
      if (s.value.version > (prev?.version ?? 0) + SUMMARY_VERSION_STEP_MAX) throw new CpError(409, "summary_version_jump", "事项摘要的版本跳得太多，没有采用");
      // 版本更高的才替换；同一版本按更严合并（信息落后的设备不能把摘要改回较宽——复核 S6-A07）
      // 第 76 批（R4-03）：版本更低的也按更严合并——收紧（升级别、依据不全、换私有端点）不论版本一律生效，放宽才要求版本更高。
      // 原来更低版本被静默丢弃仍回 200：某台设备把版本推高（每次 ≤ 10,000 仍可连推）后，负责人此后的收紧一律不生效且没有任何报错。
      // 应答带上云端现行版本与这次是否改变了摘要，客户端与运维可见。
      const merged = !prev || s.value.version > prev.version ? s.value : stricterSummary(prev, s.value);
      // 版本更低、合并后级别 / 端点 / 依据都没变：保持原样（不因 updated_at 前进而推进订阅版本）
      const next = prev && s.value.version < prev.version && merged.level === prev.level && merged.endpoint === prev.endpoint && merged.basis_complete === prev.basis_complete ? prev : merged;
      const changed = !prev || canonicalJson(prev) !== canonicalJson(next);
      if (changed) {
        t.anon.set(anon, next);
        cp.feedVersion += 1;
      } else cp.auditCtx.delete(res); // 摘要没有变化：不记
      return cp.send(res, 200, { ok: true, version: next.version, changed, ...(prev && s.value.version < prev.version ? { stale: true } : {}) });
    }

    // ─── 起草 → 管理员设备签名 → 发布（律所策略、连接器登记） ───
    if (method === "GET" && p === "/v1/drafts") {
      cp.requireAdmin(t, dev);
      return cp.send(res, 200, { drafts: [...t.drafts.values()].filter((d) => !d.published_at) });
    }
    if (method === "POST" && p === "/v1/drafts") {
      const draftId = `drf_${randomBytes(8).toString("hex")}`;
      mark("draft.create", draftId);
      cp.requireAdmin(t, dev);
      const b = cp.parseJson(raw);
      if (b.kind === "policy") {
        const body = validatePolicyBody(b.body);
        if (!body.ok) throw new CpError(400, body.reason, "策略内容不合法");
        const days = Math.min(30, Math.max(1, Math.floor(Number(b.ttl_days ?? 30)) || 30));
        const iat = cp.now();
        // 版本 = 当前已发布版本 + 1（草稿不占版本号：未发布的草稿再多，发布出去的版本也只比上一版大一——复核 S6-B29）
        const doc: FirmPolicyDoc = { kind: "kwl-firm-policy", v: 1, tid: t.tid, version: (t.policy?.doc.version ?? 0) + 1, issued_at: cp.iso(iat), expires_at: cp.iso(iat + days * DAY_MS), body: body.value };
        const d: DraftRecord = { draft_id: draftId, kind: "policy", doc, admin_signatures: [], created_by: dev.cert.deviceId, created_at: cp.iso(), published_at: null };
        t.drafts.set(draftId, d);
        return cp.send(res, 200, { draft: d, relaxations: policyRelaxations(doc.body) });
      }
      if (b.kind === "connector") {
        const c = (b.connector ?? {}) as Record<string, unknown>;
        const id = String(c.connector_id ?? "");
        // 版本 = 该连接器已发布过的最高版本 + 1（撤下后重新登记也不回退；草稿不占版本号——复核 S6-B29）
        const prior = Math.max(
          t.connectors.get(id)?.doc.version ?? 0,
          ...[...t.drafts.values()].filter((x) => x.kind === "connector" && x.published_at && (x.doc as FirmConnectorDoc).connector_id === id).map((x) => (x.doc as FirmConnectorDoc).version),
        );
        const doc = { kind: "kwl-firm-connector", v: 1, tid: t.tid, connector_id: id, version: prior + 1, name: c.name, server: c.server, url: c.url, max_data_level: c.max_data_level, tools: c.tools, registered_at: cp.iso() };
        const check = validateConnectorDoc(doc);
        if (!check.ok) throw new CpError(400, check.reason, "连接器登记不合法");
        const d: DraftRecord = { draft_id: draftId, kind: "connector", doc: check.value, admin_signatures: [], created_by: dev.cert.deviceId, created_at: cp.iso(), published_at: null };
        t.drafts.set(draftId, d);
        return cp.send(res, 200, { draft: d });
      }
      throw new CpError(400, "draft_kind_invalid", "只支持律所策略与连接器登记");
    }
    const m = /^\/v1\/drafts\/(drf_[0-9a-f]{16})(\/signatures|\/publish)?$/.exec(p);
    if (m) {
      if (method === "POST" && m[2]) mark(m[2] === "/signatures" ? "draft.sign" : "draft.publish", m[1]!);
      const d = t.drafts.get(m[1]!);
      if (!d) throw new CpError(404, "draft_unknown", "草稿不存在");
      cp.requireAdmin(t, dev);
      if (method === "GET" && !m[2]) return cp.send(res, 200, { draft: d });
      if (d.published_at) throw new CpError(409, "draft_published", "草稿已发布");
      const bytes = cp.signingBytesOf(d);
      if (method === "POST" && m[2] === "/signatures") {
        const b = cp.parseJson(raw);
        const sig = { cert: b.cert as DeviceCertificate, sig: String(b.sig ?? "") };
        const v = cp.adminCheck(t, bytes, [sig], new Date(cp.now()), true);
        if (v.devices.length !== 1) throw new CpError(400, "admin_signature_invalid", `管理员签名无效：${v.problems.join("、")}`);
        if (!d.admin_signatures.some((s) => s.cert.deviceId === sig.cert.deviceId)) d.admin_signatures.push(sig);
        return cp.send(res, 200, { draft: d });
      }
      if (method === "POST" && m[2] === "/publish") {
        if (d.kind === "policy") {
          const doc = d.doc as FirmPolicyDoc;
          if (policyRelaxations(doc.body).length > 0 && !cp.adminCheck(t, bytes, d.admin_signatures, new Date(cp.now()), true).ok) {
            throw new CpError(409, "admin_threshold_not_met", `放宽类策略需 ${adminThresholdForEdition(t.edition)} 名管理员设备签名`);
          }
          if (t.policy && t.policy.doc.version >= doc.version) throw new CpError(409, "draft_stale", "已有同版本或更高版本的策略发布：本草稿已过时，请重新起草");
          t.policy = { doc, admin_signatures: d.admin_signatures };
          // 同号及更早的未发布草稿作废（复核 S6-C11：否则已签名的过时草稿可被投给尚未接受同号版本的设备，造成同号异文）
          for (const [id, x] of t.drafts) if (id !== d.draft_id && !x.published_at && x.kind === "policy" && (x.doc as FirmPolicyDoc).version <= doc.version) t.drafts.delete(id);
        } else {
          const doc = d.doc as FirmConnectorDoc;
          if (!cp.adminCheck(t, bytes, d.admin_signatures, new Date(cp.now()), true).ok) throw new CpError(409, "admin_threshold_not_met", `连接器登记需 ${adminThresholdForEdition(t.edition)} 名管理员设备签名`);
          const cur = t.connectors.get(doc.connector_id);
          const published = Math.max(cur?.doc.version ?? 0, ...[...t.drafts.values()].filter((x) => x.kind === "connector" && x.published_at && (x.doc as FirmConnectorDoc).connector_id === doc.connector_id).map((x) => (x.doc as FirmConnectorDoc).version));
          if (published >= doc.version) throw new CpError(409, "draft_stale", "该连接器已有同版本或更高版本的登记发布：本草稿已过时，请重新起草");
          t.connectors.set(doc.connector_id, { doc, admin_signatures: d.admin_signatures });
          for (const [id, x] of t.drafts) {
            if (id !== d.draft_id && !x.published_at && x.kind === "connector" && (x.doc as FirmConnectorDoc).connector_id === doc.connector_id && (x.doc as FirmConnectorDoc).version <= doc.version) t.drafts.delete(id);
          }
          t.connectorsVersion += 1;
        }
        d.published_at = cp.iso();
        cp.feedVersion += 1;
        return cp.send(res, 200, { ok: true, draft: d });
      }
    }
    // 撤下连接器（收紧：管理员设备即可）
    const rc = /^\/v1\/connectors\/([a-z][a-z0-9_-]{1,40})$/.exec(p);
    if (method === "DELETE" && rc) {
      mark("connector.remove", rc[1]!);
      cp.requireAdmin(t, dev);
      if (t.connectors.delete(rc[1]!)) t.connectorsVersion += 1;
      return cp.send(res, 200, { ok: true, version: t.connectorsVersion });
    }
    // ─── 成员邀请与入组批准（第 13 批；管理员设备） ───
    if (method === "POST" && p === "/v1/invitations") {
      mark("invitation.create");
      cp.requireAdmin(t, dev);
      // 第 72 批（契约 §3.1）：取消“发第一张成员邀请就悄悄转团队”——个人工作室要先就地升级
      if (cp.kindOf(t) === "personal") throw new CpError(409, "upgrade_required", "个人工作室要先升级为团队，才能邀请同事");
      const b = cp.parseJson(raw);
      const role = String(b.role ?? "lawyer");
      if (role !== "lawyer" && role !== "partner" && role !== "assistant" && role !== "admin") throw new CpError(400, "role_invalid", "角色不合法");
      const ttl = Number(b.ttl_hours ?? 72);
      const r = cp.issueCode(t, { kind: "member", member: { slug: String(b.member_slug ?? ""), name: b.name == null ? null : String(b.name), role }, ttlHours: Number.isFinite(ttl) ? Math.min(ttl, 7 * 24) : 72, by: dev.cert.deviceId });
      cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "device", id: dev.cert.deviceId, fp: certFingerprint(dev.cert) }, action: "invitation.create", target: r.activation_id }, written: false });
      return cp.send(res, 200, { ok: true, ...r });
    }
    if (method === "GET" && p === "/v1/invitations") {
      cp.requireAdmin(t, dev);
      const list = [...t.activations.values()]
        .filter((r) => r.kind === "member")
        .map((r) => ({
          activation_id: r.id,
          member: r.member,
          status: r.status !== "consumed" && r.status !== "revoked" && Date.parse(r.expires_at) <= cp.now() && r.status === "open" ? "expired" : r.status,
          created_at: r.created_at,
          expires_at: r.expires_at,
          claimed_at: r.claimed_at,
          consumed_at: r.consumed_at,
        }));
      return cp.sendRaw(res, 200, { ok: true, invitations: list });
    }
    const rir = /^\/v1\/invitations\/([A-Za-z0-9_-]{1,64})\/revoke$/.exec(p);
    if (method === "POST" && rir) {
      mark("invitation.revoke", rir[1]!);
      cp.requireAdmin(t, dev);
      const r = t.activations.get(rir[1]!);
      if (!r || r.kind !== "member") throw new CpError(404, "activation_unknown", "没有这个邀请");
      cp.viaRoute(() => cp.ops.revokeActivationCode(t.tid, r.id, { by: dev.cert.deviceId }));
      return cp.send(res, 200, { ok: true });
    }
    // ─── 第 72 批（U-2，D-304）：账号签发钥登记的团队成员电脑申请“接收团队共享事项”（事后确认） ───
    // 发起：本人账号会话 + 这台 account_ca 电脑的设备签名；成员身份有效、团队空间；同一台同时只一个待处理申请（重发原样返回）。
    // 申请只引用这台电脑现有设备记录里的编号与两把公钥（请求体不带公钥——控制面与成员都改不了申请里的公钥）
    if (method === "POST" && p === "/v1/join-requests/upgrade") {
      const me = cp.sessionOf(req, true)!;
      if (me.a.tid !== t.tid || cp.uidOfAccount(me.a) !== dev.cert.memberId) throw new CpError(403, "session_member_mismatch", "登录的账号不是这台电脑上的成员：请用本机成员的账号重新登录");
      if (me.s.kind !== "desktop" || me.s.device_id !== dev.cert.deviceId) throw new CpError(401, "session_invalid", "登录已失效，请重新登录");
      cp.requireDeviceMemberActive(t, dev);
      if (cp.personalOf(t)) throw new CpError(409, "team_only", "个人工作空间没有团队共享事项");
      if (certIssuerOf(dev.cert) !== "account_ca") throw new CpError(409, "already_firm_root", "这台电脑已可接收团队共享事项");
      if (!t.root_public_key_pem) throw new CpError(409, "root_not_enrolled", "团队还没有完成开通");
      const open = [...t.joinRequests.values()].find((x) => x.kind === "upgrade" && x.device_id === dev.cert.deviceId && x.status === "pending" && Date.parse(x.created_at) + 7 * DAY_MS > cp.now());
      if (open) return cp.send(res, 200, { ok: true, join_request_id: open.id, status: open.status, created_at: open.created_at });
      if ([...t.joinRequests.values()].filter((x) => x.status === "pending").length >= 100) throw new CpError(409, "too_many_pending", "等待批准的申请过多");
      const jr: JoinRequestRecord = {
        id: cp.newRecordId("jr"),
        kind: "upgrade",
        aid: me.a.aid,
        activation_id: "",
        member_slug: me.a.member_slug,
        // 新证书的角色：证书角色与账号当前角色取低（P0-2 同一口径；被降级的成员不会借此拿回原角色）
        role: cp.effectiveRoleOf(t, dev) as JoinRequestRecord["role"],
        device_id: dev.cert.deviceId,
        sign_pub: dev.cert.signPublicKeyPem,
        enc_pub: dev.cert.encPublicKeyPem,
        created_at: cp.iso(),
        status: "pending",
        decided_at: null,
        decided_by: null,
        cert: null,
        firm_bundle: null,
        admin_mac: null,
      };
      t.joinRequests.set(jr.id, jr);
      mark("device.upgrade_request", dev.cert.deviceId);
      return cp.send(res, 200, { ok: true, join_request_id: jr.id, status: jr.status, created_at: jr.created_at });
    }
    // 取回 / 撤回：只认发起申请的这台电脑的设备签名（不要会话：批准时这台电脑可能已退出登录，取回证书不扩大任何权限）
    const ruf = /^\/v1\/join-requests\/([A-Za-z0-9_-]{1,64})\/(fetch|withdraw)$/.exec(p);
    if (method === "POST" && ruf) {
      const jr = t.joinRequests.get(ruf[1]!);
      if (!jr || jr.kind !== "upgrade" || jr.device_id !== dev.cert.deviceId) throw new CpError(404, "join_unknown", "没有这个申请");
      const expired = jr.status === "pending" && Date.parse(jr.created_at) + 7 * DAY_MS <= cp.now();
      if (ruf[2] === "withdraw") {
        if (jr.status === "pending" && !expired) {
          Object.assign(jr, { status: "withdrawn", decided_at: cp.iso(), decided_by: "member" });
          mark("device.upgrade_withdraw", dev.cert.deviceId);
        }
        return cp.send(res, 200, { ok: true, status: expired ? "expired" : jr.status });
      }
      const status = expired ? "expired" : jr.status;
      // 第 72 批（补测 D5）：带处理时刻（过期的按到期时刻），成员电脑据此一直显示“管理员没有确认这次申请（时刻）”
      const decidedAt = expired ? cp.iso(Date.parse(jr.created_at) + 7 * DAY_MS) : jr.decided_at;
      // 设计评分第三轮 C18：确认后成员电脑写一行正向状态“（11 月 27 日 15:31 由某某确认）”——确认人取批准那台电脑所属成员在本团队的名字（取不到不给）
      const approver = status === "approved" && jr.decided_by ? cp.accountOfMember(t.tid, t.devices.get(jr.decided_by)?.cert.memberId ?? "")?.name ?? null : null;
      return cp.sendRaw(res, 200, { ok: true, status, decided_at: decidedAt, ...(status === "approved" ? { cert: jr.cert, root_public_key_pem: t.root_public_key_pem, decided_by_name: approver } : {}) });
    }
    if (method === "GET" && p === "/v1/join-requests") {
      cp.requireAdmin(t, dev);
      const list = [...t.joinRequests.values()]
        .filter((x) => x.status === "pending" && Date.parse(x.created_at) + 7 * DAY_MS > cp.now())
        .filter((x) => x.kind !== "upgrade" || cp.upgradeLive(t, x))
        // 第 76 批：账号新电脑的申请，成员已移出 / 停用或角色已改的不再列（含升级前留下、没被作废的旧申请）
        .filter((x) => (cp.accountJoinState(t, x) ?? "ok") === "ok")
        .map((x) => {
          if (x.kind === "upgrade") {
            const acc = cp.accounts.get(x.aid ?? "");
            const d = t.devices.get(x.device_id);
            // 第 72 批（补测 D3）：律师没给这台电脑起名时，按最近一次桌面登录的平台派生“Mac 电脑 · 第 N 台”（与客户端电脑选择页同一口径；第 N 台取编号 _D<n>，没有为第 1 台）
            const plat = acc?.logins?.find((l) => l.device_id === x.device_id && l.platform)?.platform ?? [...cp.sessions.values()].filter((y) => y.device_id === x.device_id && y.kind === "desktop" && cp.accounts.get(y.aid)?.tid === t.tid).sort((y, z) => z.last_seen_at.localeCompare(y.last_seen_at))[0]?.client?.platform ?? null;
            const kindLabel = plat === "win32" ? "Windows 电脑" : plat === "darwin" ? "Mac 电脑" : plat === "linux" ? "Linux 电脑" : "电脑";
            const nth = accountDeviceIndex(cp.firmSlugOf(t.tid) ?? "", x.member_slug, x.device_id) || 1;
            return { id: x.id, kind: "upgrade", activation_id: null, member_slug: x.member_slug, role: x.role, device_id: x.device_id, sign_pub: x.sign_pub, enc_pub: x.enc_pub, created_at: x.created_at, mac: null, via: "upgrade", account: acc ? { email: null, name: acc.name } : null, device_name: d?.name ?? `${kindLabel} · 第 ${nth} 台` };
          }
          const r = t.activations.get(x.activation_id);
          const acc = r?.via_account ? cp.accounts.get(r.via_account) : undefined;
          // 第 76 批第三轮评分 N1-4：与成员表同一口径（安全审查 P2-4：团队管理员只看打码邮箱）；核对靠本人读出的 12 位核对码，不靠邮箱
          return { id: x.id, activation_id: x.activation_id, member_slug: x.member_slug, role: x.role, device_id: x.device_id, sign_pub: x.sign_pub, enc_pub: x.enc_pub, created_at: x.created_at, mac: x.mac ?? null, via: r?.via_account ? "account" : "invitation", account: acc ? { email: cp.maskEmail(cp.emailOf(acc)), name: acc.name } : null };
        });
      return cp.sendRaw(res, 200, { ok: true, join_requests: list });
    }
    const rja = /^\/v1\/join-requests\/([A-Za-z0-9_-]{1,64})\/(approve|reject)$/.exec(p);
    if (method === "POST" && rja) {
      const approve = rja[2] === "approve";
      mark(approve ? "join.approve" : "join.reject", rja[1]!);
      cp.requireAdmin(t, dev);
      const jr = t.joinRequests.get(rja[1]!);
      // V55 G0⑧：核对码三次不一致的申请已自动拒绝，不能再批
      if (jr?.decided_by === "check_code") throw new CpError(409, "check_code_locked", "核对码三次不一致，这份申请已自动拒绝：请当面或回拨他登记的电话核实后，让他重新申请");
      const vh = approve ? cp.parseJson(raw).verified_how : undefined;
      if (vh !== undefined && !Object.hasOwn(HOW_TEXT, String(vh))) throw new CpError(400, "verified_how_invalid", "核对方式须为 in_person / phone / video / other");
      if (jr && vh !== undefined) jr.verified_how = vh as keyof typeof HOW_TEXT;
      if (!jr || jr.status !== "pending" || Date.parse(jr.created_at) + 7 * DAY_MS <= cp.now()) throw new CpError(404, "join_unknown", "没有这个待批准的申请");
      // 第 72 批（U-2，D-304）：成员电脑“接收团队共享事项”——只认本所律所根签的新证书（控制面自己签不出来），同编号、同两把公钥、同成员与角色；
      // 批准即把设备记录的证书原位换成它（设备目录随之更新，管理员电脑同步后即可把团队共享事项的密钥包给这台电脑）
      if (jr.kind === "upgrade") {
        mark(approve ? "device.upgrade_approve" : "device.upgrade_reject", jr.device_id);
        if (!approve) {
          Object.assign(jr, { status: "rejected", decided_at: cp.iso(), decided_by: dev.cert.deviceId });
          return cp.send(res, 200, { ok: true, status: jr.status });
        }
        if (!cp.upgradeLive(t, jr)) throw new CpError(409, "upgrade_stale", "这台电脑或它所属的成员身份已变化（已移除、已停用、已移出团队、角色已调整或已确认过）：请刷新");
        const b = cp.parseJson(raw);
        const cert = b.cert as DeviceCertificate | undefined;
        if (!cert || typeof cert !== "object" || !t.root_public_key_pem) throw new CpError(400, "cert_missing", "缺少设备证书");
        const cv = verifyDeviceCertificate(cert, t.root_public_key_pem, new Date(cp.now()));
        const d = t.devices.get(jr.device_id)!;
        const same =
          certIssuerOf(cert) === "firm_root" &&
          cert.deviceId === jr.device_id &&
          cert.signPublicKeyPem === jr.sign_pub &&
          cert.encPublicKeyPem === jr.enc_pub &&
          cert.signPublicKeyPem === d.cert.signPublicKeyPem &&
          cert.encPublicKeyPem === d.cert.encPublicKeyPem &&
          cert.memberId === d.cert.memberId &&
          cert.role === jr.role;
        if (!cv.ok || !same) throw new CpError(400, "cert_mismatch", "设备证书与申请不一致或不是本所律所根签发");
        d.cert = cert;
        Object.assign(jr, { status: "approved", decided_at: cp.iso(), decided_by: dev.cert.deviceId, cert });
        cp.gov.deviceAdded(t, { deviceId: cert.deviceId, uid: cert.memberId, issuer: "firm_root", how: jr.verified_how ? HOW_TEXT[jr.verified_how] : "没有填写" });
        t.directoryVersion += 1;
        cp.feedVersion += 1;
        return cp.send(res, 200, { ok: true, status: jr.status, directory_version: t.directoryVersion });
      }
      const rec = t.activations.get(jr.activation_id);
      if (!rec || rec.status !== "claimed") throw new CpError(409, "activation_not_claimed", "该邀请已作废或已使用");
      // 第 76 批：账号新电脑的申请——这个账号须仍是本所在用的成员（已移出、已停用的不能再批出律所根签的证书）
      if (approve && rec.via_account) {
        const st = cp.accountJoinState(t, jr);
        if (st === "member_inactive") throw new CpError(409, "member_inactive", "这位成员已被移出或停用：这份申请已失效，不能再批准（刷新后不再显示）");
        // 申请提交后角色改过：按旧申请签出的证书会带旧角色（降级的成员会拿回原角色）——不批；本人重新登录即按现在的角色申请
        if (st === "role_changed") throw new CpError(409, "role_changed", "这位成员的角色在提交申请后改过：这份申请已失效，不能再批准（刷新后不再显示）；本人重新登录后会按现在的角色重新申请");
      }
      if (approve) {
        const b = cp.parseJson(raw);
        const cert = b.cert as DeviceCertificate | undefined;
        if (!cert || typeof cert !== "object" || !t.root_public_key_pem) throw new CpError(400, "cert_missing", "缺少设备证书");
        const cv = verifyDeviceCertificate(cert, t.root_public_key_pem, new Date(cp.now()));
        // 证书须由本所律所根签发，且与申请里的设备、两把公钥、邀请的成员与角色逐项一致（控制面不能替管理员改任何一项）
        const firmSlug = cp.firmSlugOf(t.tid);
        const same =
          cert.deviceId === jr.device_id &&
          cert.signPublicKeyPem === jr.sign_pub &&
          cert.encPublicKeyPem === jr.enc_pub &&
          cert.memberId === `usr_${firmSlug}_${jr.member_slug}` &&
          cert.role === jr.role;
        if (!cv.ok || !same) throw new CpError(400, "cert_mismatch", "设备证书与申请不一致或不是本所律所根签发");
        const fb = b.firm_bundle as FirmBundle | undefined;
        const fbOk =
          !!fb &&
          typeof fb.recovery_public_key_pem === "string" &&
          fb.recovery_public_key_pem.length <= 4096 &&
          typeof fb.sig === "string" &&
          verifyBytes(t.root_public_key_pem, firmBundleBytes(t.tid, t.root_public_key_pem, fb.recovery_public_key_pem), fb.sig);
        if (!fbOk) throw new CpError(400, "firm_bundle_invalid", "律所公钥包缺失或签名无效");
        const amac = String(b.admin_mac ?? "");
        // 账号新设备入组（D-186）没有邀请码本机段：批准方人工核对核对码，没有批准核对段
        if (!rec.via_account && !/^[0-9a-f]{64}$/.test(amac)) throw new CpError(400, "admin_mac_missing", "缺少批准核对段");
        Object.assign(jr, { status: "approved", decided_at: cp.iso(), decided_by: dev.cert.deviceId, cert, firm_bundle: { recovery_public_key_pem: fb!.recovery_public_key_pem, sig: fb!.sig }, admin_mac: rec.via_account ? null : amac });
        rec.status = "consumed";
        rec.consumed_at = cp.iso();
        rec.member.name = null;
      } else {
        Object.assign(jr, { status: "rejected", decided_at: cp.iso(), decided_by: dev.cert.deviceId });
      }
      return cp.send(res, 200, { ok: true, status: jr.status });
    }
    // 吊销（收紧：管理员或合伙人设备即可）；尚未登记的设备编号记预先吊销（复核 S6-B31）
    const rd = /^\/v1\/devices\/([^/]{1,200})\/revoke$/.exec(p);
    if (method === "POST" && rd) {
      mark("device.revoke", rd[1]!);
      cp.requireRevoker(t, dev);
      // 第 72 批（A3 R4）：合伙人只能吊销非管理员的电脑
      if (cp.effectiveRoleOf(t, dev) === "partner" && ((d0) => !!d0 && (cp.accountOfMember(t.tid, d0.cert.memberId)?.role ?? d0.cert.role) === "admin")(t.devices.get(rd[1]!))) throw new CpError(403, "partner_cannot_revoke_admin", "合伙人不能移除管理员的电脑");
      const b = cp.parseJson(raw);
      // 本请求的审计由路由记（运维包装不再记一条“运营吊销”）；仍经 ops 调用（演练可替换 ops 模拟被攻破的控制面）
      cp.viaRoute(() => cp.ops.revokeDevice(t.tid, rd[1]!, { cert: b.cert, by: dev.cert.deviceId }));
      return cp.send(res, 200, { ok: true, directory_version: t.directoryVersion });
    }
    const rs = /^\/v1\/seats\/([^/]{1,200})\/revoke$/.exec(p);
    if (method === "POST" && rs) {
      mark("seat.revoke", t.seatsByUser.get(decodeURIComponent(rs[1]!))?.sid ?? null);
      cp.requireRevoker(t, dev);
      if (cp.effectiveRoleOf(t, dev) === "partner" && cp.accountOfMember(t.tid, decodeURIComponent(rs[1]!))?.role === "admin") throw new CpError(403, "partner_cannot_revoke_admin", "合伙人不能收回管理员的席位");
      if (!t.seatsByUser.has(decodeURIComponent(rs[1]!))) throw new CpError(404, "seat_unknown", "成员没有席位");
      cp.viaRoute(() => cp.ops.revokeSeat(t.tid, decodeURIComponent(rs[1]!)));
      return cp.send(res, 200, { ok: true, directory_version: t.directoryVersion });
    }
    throw new CpError(404, "not_found", "没有这条路由");
  }
  return { route };
}

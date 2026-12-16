/**
 * 账号与这台电脑：登录、席位、设备、恢复、额度与引擎状态。
 */
import { type CpAuditRecord } from "@zr-legal/firm-trust";
import { type DeviceCertificate, b64urlDecode, canonicalJson, combineRecoveryPrivateKey, createBreakGlassRecord, generateMatterKey, hashBreakGlassRecord, unwrapMatterKey, unwrapPrivateKeyScrypt, verifyDeviceCertificate, wrapPrivateKeyScrypt } from "@zr-legal/keys";
import { DomainError, forbidden, notFound, sha256Hex, validation } from "@zr-legal/domain";
import { type UsageWhereRow, withUsageWhere } from "../../services/usage-where.ts";
import { accountErrorText, controlPlaneErrorText, maskedPhoneOrNull, onboardingStateText } from "../../account-session.ts";
import { basename, join } from "node:path";
import { chainView, hasChain, keyFingerprint, refreshChain, rotateChainKey } from "../../member-log.ts";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { currentTenantEpoch, getDeviceKeys, stageDeviceRecovery } from "../../devices.ts";
import { diagnoseView } from "../../services/cloud-connection.ts";
import { fetchRegistrationMeta, loginBody, smsPhoneInput, smsSendResult } from "../../services/onboarding.ts";
import { localEgressSql } from "../../services/egress-origin.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { nowIso } from "../../db.ts";
import { ocrReady } from "../../services/parse-pipeline.ts";
import { reviewNoticeEnabled, setReviewNoticeEnabled } from "../../services/review-notices.ts";
import { slog } from "@zr-legal/safe-log";
import { upstreamTransport } from "../../egress/kernel-gate.ts";
import { wrapForEscrow, wrapForMembers, wrapForSelf } from "../../key-wrap.ts";
import { writeExportFile } from "../../services/export-file.ts";
import { type Handler, audit, requireMatterAccess } from "../model.ts";
import type { ApiContext } from "./context.ts";

export const accountHandlers = (cx: ApiContext): Record<string, Handler> => ({
  // ─── 连接检测（第 52 批（IP 部署）；设置 → 备份与安全 → 检测连接）：给所内 IT 分清证书问题与断网 ───
  // 闸门按与真实流量相同的钉住集与演示 CA 对各中软上游 GET /healthz（不带凭据、不放宽任何证书校验）；只回分类、主机与端口、耗时、钉住短前缀
  "connection.diagnose": async (_p, _id) => {
    if (!cx.gate) return diagnoseView({ ok: false, reason: "gate_not_configured" });
    return diagnoseView(await cx.gate.probe());
  },
  "kernel.status": (_p, id) => {
    // 端点由出站闸门转发（v9 第 04 篇 §5.1）：标准 = 法律模型网关；自带密钥与私有端点直连；内核本身不持有上游地址与密钥
    const up = cx.gate?.upstreams;
    const endpoints = { standard: !!up?.model, byok: !!up?.byok, private: !!up?.private };
    return {
      version: "v5.0.0-g0",
      // 安装包版本（主进程经 ZR_APP_VERSION 给出；开发形态为 null）与开通时的律所名称：律师层显示用（Z3 #20、#30）
      app_version: cx.config.env.ZR_APP_VERSION ?? null,
      // 第 46 批：安装形态（trial = 试用版安装包；release = 正式安装包；dev = 开发形态）——界面据此不对试用客户写“开发形态”
      edition: cx.edition,
      firm_name: cx.config.activation?.firm_name ?? null,
      workspace_dir: cx.config.workspaceDir,
      firm: cx.config.firmSlug,
      user: cx.config.userSlug,
      tenant_id: id.tenantId,
      user_id: id.userId,
      // 本机成员角色（设置页据此显示“管理”；内核仍按角色逐个方法核验，界面显示与否不是授权依据）
      // 共享文件夹同步是否配置（“数据去向说明”如实列出团队共享；复核 S6A-02）
      sync_configured: !!cx.config.syncShareDir,
      member_role: cx.db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId])?.role ?? null,
      model_routes: cx.broker.routeAliases(),
      // 第 47 批：问答输入框的模型选择（K3 / K2.6；只列本机模型路由配置了的；default = 不选时用的）
      model_choices: cx.deps.qa?.modelChoices() ?? [],
      model_provider: cx.config.env.ZR_MODEL_PROVIDER ?? "mock",
      // 演示示例事项开关（首页据此决定是否放入示例；正式产品恒为 false）
      demo_samples: cx.config.demoSamples,
      endpoints_configured: endpoints,
      queue: cx.queue.stats(),
      log_level: slog.currentLevel(),
      local_server: {
        // 探针 2「遥测/更新/远程控制零外连」：落在端点白名单（/healthz、/v1/models、/mcp、/v1/chat/completions）之外的请求计数
        rejected_path_requests: cx.localStats.rejectedPathRequests,
        rejected_paths: cx.localStats.rejectedPaths,
        rejected_tool_calls: cx.localStats.rejectedToolCalls,
      },
      ocr: {
        available: ocrReady({ ocrModelPaths: cx.ocrModelPaths, mockOcr: cx.parseMock }),
        mock_engine: cx.parseMock,
        note: ocrReady({ ocrModelPaths: cx.ocrModelPaths, mockOcr: cx.parseMock }) ? "本机 OCR 就绪（PP-OCRv5 mobile，全程本机零外发）" : "本机 OCR 未就绪（模型缺失：npm run fetch:ocr-models）；扫描/图片页将按 unreadable 如实标记，不伪造文本",
      },
      lawdb_package: cx.lawdb.packageVersion,
      // V55 恢复第 9 项：能不能用系统听写——律所允许，或这是个人空间（由本人决定）；本人还要在这台电脑上打开
      dictation_allowed: (cx.deps.governance?.dictationAllowed() ?? false) || cx.deps.account?.meta?.()?.workspace_kind === "personal",
      // 控制面与律所治理（阶段 6）：模式、生效策略、许可与退出模式、告警（不含任何令牌）
      control_plane: { ...(cx.deps.governance?.status() ?? { mode: "local_dev" }), last_sync: cx.deps.controlPlane?.lastSync ?? null },
      // 第 44 批：账号登录状态（不含令牌）
      account: (() => {
        const s = cx.deps.account?.session() ?? null;
        const raw = cx.deps.account?.problem() ?? null;
        // 第 69 批（V43）：这台电脑在云端已被移除（本人在别的电脑上移除，或管理员移除）时，要重新登录的原因如实写 device_revoked——
        // 原来按会话失效报“登录已过期”，律师照常重登却被拒，看到的是“被律所停用”
        const problem = raw && cx.deps.governance?.exitMode()?.code === "device_revoked" ? "device_revoked" : raw;
        // 第 64 批：退出登录后会话已删，last_email 给重新登录页预填（不含令牌）
        return cx.deps.account ? { logged_in: !!s && !problem, email: s?.email ?? null, name: s?.name ?? null, login_required: !!problem, reason: problem, last_email: cx.deps.account.last?.()?.email ?? null, ...(!problem && s?.device_pending ? { device_authorization: { state: "pending", reason: s.device_pending } } : {}) } : null;
      })(),
      egress_gate: cx.gate
        ? {
            socket: cx.gate.socketPath,
            // 闸门按需拉起：没有出站任务时可以未运行
            running: cx.gate.running,
            routes: cx.gate.routes(),
            search_configured: !!up?.search,
            // 第 9 批 S13：支持服务（诊断包上传）是否配置、律所是否允许
            support_configured: !!up?.support,
            // 期限提醒（第 10 批 S9）：通知服务地址已配置且接入了控制面（凭据由控制面签发）
            notify_configured: !!up?.notify && !!cx.deps.controlPlane,
            support_upload_allowed: cx.deps.governance?.supportUploadAllowed() ?? false,
            // 共享中继（第 11 批 S11）：中继地址已配置且接入了控制面；律所策略是否允许另列
            relay_configured: !!up?.relay && !!cx.deps.controlPlane,
            share_relay_allowed: cx.deps.governance?.shareRelayAllowed() ?? false,
            fetch: up?.fetch ?? "disabled",
            fetch_allowlist_size: cx.gate.fetchAllowlist.length,
            stats: { ...cx.gate.stats },
            // 各上游连接是否加密与钉住（审计 S5）：pinned 已核对内置公钥 / tls 只做证书校验 / insecure_loopback 开发形态本机 / invalid 拒绝发出
            transport: Object.fromEntries(Object.entries(upstreamTransport(cx.gate.upstreams)).map(([k, v]) => [k, v.state === "invalid" ? `invalid:${v.reason}` : v.state])),
            // 第 04 篇 §5.1：唯一出口的强度如实分级——当前为应用层约束（OS 出站规则为律所 IT 可选加装）
            sole_exit: "应用层约束",
            // 结果不明的出站（复核 S4-21）：进入人工对账
            // 第 74 批：只数这台电脑写的（同事任务的记录经同步收到，不要求本机核对）
            unresolved:
              cx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM egress_records e WHERE e.tenant_id = ? AND e.outcome = 'unknown' AND json_extract(e.note, '$.reconcile') = 'pending' AND ${localEgressSql("e")}`, [
                id.tenantId,
                cx.keyctx.device.deviceId,
                cx.keyctx.device.deviceId,
              ])?.n ?? 0,
          }
        : null,
      // 第 73 批（D-309，契约 §2.6）：同事之间同步到期前 7 天提醒（侧栏与团队页）；没开通、开发形态或还早为 null。
      // 第 74 批（D-319）：已过期时仍给出（state: "expired"）——管理员侧栏不再在过期那一刻失去提醒；成员一侧同样据此提示“请提醒管理员续期”
      share_relay_expiring: cx.shareRelayReminderView(),
      // 第 74 批（D-319）：管理员电脑上“另一位管理员已发起开通 / 续期，等你确认”（律所版门限 2；按需取草稿、缓存、限频；不自动签）
      share_relay_pending_signature: cx.pendingSignatureView(id),
      note: cx.config.env.ZR_MODEL_PROVIDER === "mock" || !cx.config.env.ZR_MODEL_PROVIDER ? "当前为离线 mock 提供方：模型推理在本机模拟，无网络外发" : "真实模型链路：出站一律经出站闸门进程（唯一出口）",
    };
  },
  // 第 74 批 FX9（M6）：“同事交给你复核、退回你提交的成果时发系统通知”这一项（只在本机；缺省开）
  "notify_prefs.get": (_p, id) => ({ review: reviewNoticeEnabled(cx.db, id.tenantId, id.userId) }),
  "notify_prefs.set": (p, id) => {
    if (typeof p?.review !== "boolean") throw validation("review 须为 true 或 false");
    setReviewNoticeEnabled(cx.db, id.tenantId, id.userId, p.review);
    return { review: p.review };
  },
  // ─── 控制面与律所治理（v9 阶段 6：控制面最小集；T17 控制面被攻破演练） ───
  // 状态不含任何令牌；告警是控制面下发内容未通过本机核验的记录（“拒绝或告警”）
  "control_plane.status": () => ({
    ...(cx.deps.governance?.status() ?? { mode: "local_dev" }),
    last_sync: cx.deps.controlPlane?.lastSync ?? null,
    // 第 74 批（QB-5）：取席位令牌在等什么（还没有名额 / 被限流、下次再看的时刻）；不在等为 null
    seat_wait: cx.deps.controlPlane?.seatWaitState?.() ?? null,
  }),
  "control_plane.sync": async () => {
    if (!cx.deps.controlPlane || !cx.deps.governance) return { mode: "local_dev", edition: cx.edition, note: cx.edition === "trial" ? "试用版：不连接中软服务" : "开发形态：律所策略取本机配置项，不检查许可" };
    // 手动同步：连同控制面拒绝过的待同步吊销一起重发（自动同步不重发；复核 S6-A22）
    const report = await cx.deps.controlPlane.sync({ retryFailed: true });
    await cx.deps.firmGov?.syncAuditHeads().catch(() => undefined);
    return { report, status: cx.deps.governance.status() };
  },
  "control_plane.alerts.ack": (p, id) => {
    cx.requireFirmAdmin(id);
    if (!cx.deps.governance) throw notFound("告警");
    const ok = cx.deps.governance.ackAlert(Number(p?.alert_id), id.userId);
    if (!ok) throw notFound("告警");
    audit(cx.db, id, "control_plane.alert_ack", "control_plane", String(p?.alert_id), undefined, cx.keyctx);
    return { ok: true };
  },
  // ─── 用量与上限（第 9 批 S3）：本所本月用量、律所设的月度上限（硬停）；管理员与合伙人另看按成员明细 ───
  "quota.status": async (_p, id) => {
    if (!cx.deps.controlPlane) return { mode: "local_dev", edition: cx.edition, note: cx.edition === "trial" ? "试用版：不统计你的用量" : "开发形态：你的额度只在开发网关内存里，不显示用量" };
    const view = await cx.cpCall(() => cx.deps.controlPlane!.quota());
    // 成员编号换成本机成员名（控制面只知道有账号的成员的姓名）
    const names = new Map(cx.db.all<{ user_id: string; display_name: string }>(`SELECT user_id, display_name FROM users WHERE tenant_id = ?`, [id.tenantId]).map((r) => [r.user_id, r.display_name]));
    // 第 70 批（V44）：最近记录每行在本机对回“哪件事项的哪个任务”（按云端带回的请求编号；旧云端按 token 数与时刻），事项名只在本机
    const ownRecent = (view as { own_recent?: UsageWhereRow[] }).own_recent;
    return {
      mode: "control_plane",
      ...view,
      ...(view.by_member ? { by_member: view.by_member.map((m) => ({ ...m, name: m.name ?? (m.uid ? (names.get(m.uid) ?? null) : null) })) } : {}),
      ...(Array.isArray(ownRecent) ? { own_recent: withUsageWhere(cx.db, id, ownRecent) } : {}),
    };
  },
  // 第 66 批（V40）：本人用量明细翻页（控制面签名信封 kwl-usage-page，只含本人的行；before = 上一页最后一行的时刻）
  "quota.usage_page": async (p, id) => {
    if (!cx.deps.controlPlane) return { mode: "local_dev", rows: [], next_before: null };
    const before = p?.before == null || p.before === "" ? null : String(p.before);
    if (before !== null && !Number.isFinite(Date.parse(before))) throw validation("翻页位置不正确");
    const limit = p?.limit == null ? 50 : Number(p.limit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw validation("每页条数须为 1～100");
    const page = await cx.cpCall(() => cx.deps.controlPlane!.quotaUsagePage({ before, limit }));
    return { mode: "control_plane", ...page, rows: withUsageWhere(cx.db, id, page.rows) ?? [] };
  },
  "quota.set_cap": async (p, id) => {
    cx.requireAdminDevice(id);
    // 第 40 批：上限为本月总额度的百分比（1–100）；空串、布尔等不按数处理（复核 S9A-20）
    if (p && "monthly_cap" in p) throw validation("已取消点数：月度上限请按百分比设置");
    const raw = p?.monthly_cap_pct;
    const cap = raw === null ? null : typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw)) ? Number(raw) : NaN;
    if (cap !== null && !(Number.isSafeInteger(cap) && cap >= 1 && cap <= 100)) throw validation("月度上限须为 1–100 的整数百分比，或不设上限");
    const r = await cx.cpCall(() => cx.deps.controlPlane!.setQuotaCap(cap));
    audit(cx.db, id, "quota.cap_set", "tenant", id.tenantId, sha256Hex(JSON.stringify({ cap })), cx.keyctx);
    return r;
  },
  // ─── 账号（第 44 批，主文 §2）：我方自有账号；登录带设备签名，会话直接绑这台电脑；密码只经闸门的控制面通道发给中软，本机不保存 ───
  "account.status": async () => {
    const s = cx.deps.account?.session() ?? null;
    const rawProblem = cx.deps.account?.problem() ?? null;
    // 第 69 批：同上，这台电脑已被移除时原因写 device_revoked
    const problem = rawProblem && cx.deps.governance?.exitMode()?.code === "device_revoked" ? "device_revoked" : rawProblem;
    const last = cx.deps.account?.last?.() ?? null;
    // 第 71 批：带打码手机号；other_profiles = 这台电脑上别的账号的工作空间个数（不列姓名）
    const others = cx.deps.account?.otherProfiles?.() ?? 0;
    // 第 74 批（D-317，U-5）：被移出 / 退出团队时重新登录页如实说去处——这个人上次登录时还有几个别的工作空间（只是个数）、
    // 云端会不会为没有别的工作空间的人开个人工作室（/v1/meta.features team_exit_studio；取不到为 null）
    const left = problem === "session_team_removed" || problem === "session_team_left";
    const ow = cx.deps.account?.meta?.()?.other_workspaces;
    // 第 74 批 FX2（D-329）：上次应答里云端说的“若离开团队，工作室带不带试用”（没取到过为 null）
    const est = cx.deps.account?.meta?.()?.exit_studio_trial;
    const fs = left ? ((await cx.deps.account?.features?.().catch(() => null)) ?? null) : null;
    return {
      mode: cx.deps.controlPlane ? "control_plane" : "local_dev",
      edition: cx.edition,
      logged_in: !!s && !problem,
      account: s ? { email: s.email, name: s.name, role: s.role, ...(maskedPhoneOrNull(s.phone) ? { phone: s.phone } : {}) } : null,
      last_account: last,
      login_required: !!problem,
      reason: problem,
      message: problem ? accountErrorText(problem) : null,
      ...(!problem && s?.device_pending ? { device_authorization: { state: "pending", reason: s.device_pending } } : {}),
      ...(others > 0 ? { other_profiles: others } : {}),
      ...(left ? { other_workspaces: typeof ow === "number" ? ow : null, exit_studio: fs ? fs.includes("team_exit_studio") : null, exit_studio_trial: typeof est === "boolean" ? est : null } : {}),
      // 第 74 批（D-325）：团队空间已锁定（重新登录页据此写“已锁定、30 天后清除”）
      departed_lock: cx.deps.account?.departedLock?.() ?? null,
    };
  },
  "account.login": async (p, id) => {
    const cp = cx.requireCpAccount();
    // 第 63 批：也可用手机号 + 短信验证码（先 account.sms_send purpose=login）；之后与密码方式完全相同。
    // 第 68 批（D-294）：不再只许登这台电脑已登记成员的账号——登录的是别的账号就打开它在这台电脑上的档案（没有则按云端策略登记新设备）。
    // 新云端（/v1/meta account_switch）照旧带本机设备签名：同一账号当场认出这台电脑（ready、会话直接绑定），别的账号云端不再拒绝；
    // 旧云端见到别人的设备签名会整个拒绝登录，所以不签名登录，会话在本档案第一次同步时绑定。
    // account_switch：告诉云端这是能换账号的客户端（不再做第 56 批的“改绑”，见安全复核 C-4）
    // 第 71 批（V45）：relogin = 这台电脑所属账号用验证码重新登录（手机号由云端按本机设备签名得出，律师只填验证码）
    const relogin = p?.relogin === true;
    const body = relogin ? { relogin: true, sms_code: typeof p?.sms_code === "string" ? p.sms_code.replace(/\s+/g, "") : "", client: cx.clientInfo(), account_switch: true } : { ...loginBody((p ?? {}) as Record<string, unknown>), client: cx.clientInfo(), account_switch: true };
    const activeProfile = cx.deps.account?.current?.();
    const requiresRecovery = cx.deps.account?.problem() === "device_reverify_required" || !!cx.deps.account?.session()?.device_pending;
    const request = requiresRecovery && activeProfile ? { ...body, recovery_workspace: activeProfile } : body;
    let signed = cx.deps.account?.signedLogin ? await cx.deps.account.signedLogin() : true;
    let signFailure: string | null = null;
    // 本档案的设备签名不成立（这台电脑在云端已被移除、还没登记上、本机时钟偏差）不该挡住登录——尤其是换别的账号：
    // 云端在核对验证码 / 密码之前就答复这几种，改为不带签名再登录一次（验证码没有被用掉）
    const j = await cx.accountCp(async () => {
      if (!signed) return cp.accountUnsigned("POST", "/v1/auth/login", request);
      try {
        return await cp.account("POST", "/v1/auth/login", request);
      } catch (e) {
        const code = String((e as { code?: unknown })?.code ?? "");
        if (code !== "device_unknown_or_revoked" && code !== "device_revoked" && code !== "device_auth_stale" && code !== "device_auth_signature_invalid" && code !== "device_auth_missing") throw e;
        // 仅填验证码时，服务器依靠设备签名找手机号；没有设备签名无法重试这份请求。
        if (relogin) throw Object.assign(new Error("device_recovery_phone_required"), { code: "device_recovery_phone_required" });
        signed = false;
        signFailure = code;
        return cp.accountUnsigned("POST", "/v1/auth/login", request);
      }
    });
    const onb = (j.onboarding ?? {}) as Record<string, any>;
    const acc = (j.account ?? {}) as Record<string, any>;
    const cur = activeProfile ?? { tid: id.tenantId, member_slug: String(acc.member_slug ?? "") };
    const same = acc.tid === cur.tid && acc.member_slug === cur.member_slug;
    // 安全复核 U-1：不签名重试只为“换成别的账号”。同一账号而这台电脑在云端已被移除、或本机时钟偏差——不算登录成功：
    // 撤掉刚拿到的会话，如实说原因（移除的通知已在第一次请求时生效，内核进入停用状态）
    if (same && (signFailure === "device_revoked" || signFailure === "device_auth_stale")) {
      await cp.accountUnsigned("POST", "/v1/auth/logout", {}, String(j.session_token)).catch(() => undefined);
      throw new DomainError("conflict", controlPlaneErrorText(signFailure), 409, { reason: signFailure });
    }
    if (!same) {
      if (!cx.deps.account?.switchTo) throw new DomainError("conflict", accountErrorText("device_mismatch"), 409);
      const r = cx.deps.account.switchTo(j);
      audit(cx.db, id, "account.switch", "user", id.userId, undefined, cx.keyctx);
      return r;
    }
    const token = String(j.session_token ?? "");
    const phone = maskedPhoneOrNull(acc.phone);
    const session = { token, aid: String(acc.aid), email: String(acc.email), name: String(acc.name ?? ""), tid: id.tenantId, role: String(acc.role ?? ""), ...(phone ? { phone } : {}) };
    const account = { email: acc.email, name: acc.name, role: acc.role };
    if (typeof acc.aid !== "string" || !acc.aid || typeof acc.email !== "string") throw new DomainError("provider_unavailable", "中软服务的账号答复格式不对，请稍后重试", 502);
    const reverify = signFailure === "device_auth_signature_invalid" || signFailure === "device_key_conflict" || requiresRecovery;
    if (signed && onb.state === "device_limit") {
      // 第 76 批（独立复核 P2-3）：这台电脑本来就要重新验证 / 恢复凭据——先记成待授权的会话，律师选一台退出后（continueSameAccount）照样重新登记、必要时恢复；
      // 原来直接出电脑列表、会话没记成待授权，让出之后跳过了重新登记，下一次同步又是证书被拒
      if (reverify) {
        cx.deps.account!.save({ ...session, device_pending: "device_credential_pending" });
        cx.deps.account!.clearProblem(false);
      }
      throw cx.sameAccountLimit(token, onb, acc);
    }
    if (!reverify && signed && onb.state !== "ready") throw new DomainError("conflict", onboardingStateText(String(onb.state ?? ""), { admin: acc.role === "admin" }), 409, { reason: /^[a-z_]{1,40}$/.test(String(onb.state ?? "")) ? String(onb.state) : "unknown" });

    if (reverify || !signed) {
      // 先持久化已认证账号的受限会话，设备登记和可信会话绑定都完成后才打开工作区。
      cx.deps.account!.save({ ...session, device_pending: "device_credential_pending" });
      cx.deps.account!.clearProblem(false);
      let reason: string | null = null;
      try {
        const registered = await cx.reverifyOrRecover(cp, token, session.aid);
        if (!registered.ok) {
          if (registered.code === "device_limit" && registered.detail) throw cx.sameAccountLimit(token, registered.detail, acc);
          reason = registered.code;
        }
        if (!reason) {
          const verified = await cp.confirmSessionBinding(token);
          const next = (verified.onboarding ?? {}) as Record<string, unknown>;
          if (next.state === "device_limit") throw cx.sameAccountLimit(token, next, acc);
          if (next.state !== "ready") reason = "device_credential_pending";
        }
      } catch (e) {
        if (e instanceof DomainError) throw e;
        const detail = e as { code?: string; cpDetail?: Record<string, unknown> };
        if (detail.code === "device_limit" && detail.cpDetail) throw cx.sameAccountLimit(token, detail.cpDetail, acc);
        reason = detail.code ?? "device_credential_pending";
      }
      if (reason) {
        const safeReason = /^[a-z][a-z0-9_]{0,47}$/.test(reason) ? reason : "device_credential_pending";
        cx.deps.account!.save({ ...session, device_pending: safeReason });
        slog.event("KERNEL_DEVICE_REVERIFY", { action: "failed", reason: safeReason });
        audit(cx.db, id, "account.login", "user", id.userId, undefined, cx.keyctx);
        return { ok: true, account, device_authorization: { state: "pending", reason: safeReason } };
      }
      slog.event("KERNEL_DEVICE_REVERIFY", { action: "succeeded", reason: signFailure ?? "device_reverify_required" });
    }
    cx.deps.account!.save(session);
    cx.deps.account!.clearProblem();
    cx.deps.account!.noteMeta?.(j);
    audit(cx.db, id, "account.login", "user", id.userId, undefined, cx.keyctx);
    void cp.sync().catch(() => undefined);
    return { ok: true, account, ...(reverify ? { reverified: true } : {}) };
  },
  // 第 68 批（V42，D-295）：换账号时那个账号的电脑数已满——就地移除它的一台旧电脑（云端核对这次登录 10 分钟内、会话未绑电脑），再继续切换
  // 第 71 批（D-298）：同一账号在这台已登记的电脑上重新登录满额时，移除一台后在本档案里继续（不切换）
  "account.unbind_for_login": async (p, id) => {
    const cp = cx.requireCpAccount();
    const dev = String(p?.device_id ?? "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(dev)) throw validation("设备编号不合法");
    const ls = cx.deps.account?.limitSessionPeek?.() ?? null;
    if (ls?.same) {
      await cx.accountCp(() => cp.accountUnsigned("POST", `/v1/auth/devices/${dev}/unbind`, {}, ls.token));
      audit(cx.db, id, "account.device_unbind_for_login", "device", dev, undefined, cx.keyctx);
      return cx.continueSameAccount(cp, ls.token, id, "已移除那台电脑");
    }
    if (!cx.deps.account?.unbindForLogin) throw validation("这台电脑不支持在这里移除电脑");
    const r = await cx.accountCp(() => cx.deps.account!.unbindForLogin!(dev));
    audit(cx.db, id, "account.device_unbind_for_login", "device", dev, undefined, cx.keyctx);
    return r;
  },
  // 第 71 批（V45，D-298）：同时登录已满时，用刚完成的这次登录让这个账号的一台电脑退出登录（可逆：那台电脑上的资料保留、回去重新登录即可），再继续——
  // 同一账号（这台已登记的电脑）在本档案里继续登录；别的账号按换账号继续（打开或登记它的档案）
  "account.signout_for_login": async (p, id) => {
    const cp = cx.requireCpAccount();
    const dev = String(p?.device_id ?? "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(dev)) throw validation("设备编号不合法");
    const ls = cx.deps.account?.limitSessionPeek?.() ?? null;
    if (!ls) throw new DomainError("conflict", "这次登录已超过 10 分钟：请重新登录后再选", 409, { reason: "session_not_fresh" });
    await cx.accountCp(() => cp.accountUnsigned("POST", `/v1/auth/devices/${dev}/signout`, {}, ls.token));
    audit(cx.db, id, "account.device_signout_for_login", "device", dev, undefined, cx.keyctx);
    if (ls.same) return cx.continueSameAccount(cp, ls.token, id, "已让那台电脑退出登录");
    let o: Record<string, unknown>;
    try {
      o = await cp.accountUnsigned("POST", "/v1/auth/onboarding", {}, ls.token);
    } catch (e) {
      const code = String((e as { code?: unknown })?.code ?? "error");
      throw new DomainError("provider_unavailable", `已让那台电脑退出登录；${accountErrorText(code)}`, 502, { reason: code, signed_out: true });
    }
    cx.deps.account?.clearLimitSession?.();
    if (!cx.deps.account?.switchTo) throw new DomainError("conflict", accountErrorText("device_mismatch"), 409);
    return cx.deps.account.switchTo({ ...o, session_token: ls.token });
  },
  "account.logout": async (_p, id) => {
    const cp = cx.requireCpAccount();
    const s = cx.deps.account!.session();
    cx.deps.account!.setProblem("session_required");
    cx.deps.account!.drop();
    cx.deps.account!.clearLimitSession?.();
    cx.deps.governance?.seatDroppedForSession("logout");
    try {
      if (s?.device_pending) await cp.accountUnsigned("POST", "/v1/auth/logout", {}, s.token);
      else if (s) await cp.accountAs(s.token, "POST", "/v1/auth/logout", {});
    } catch {
      // 控制面不可达时，本机会话和工作区已经锁定。
    }
    audit(cx.db, id, "account.logout", "user", id.userId, undefined, cx.keyctx);
    return { ok: true };
  },
  "account.me": async () => {
    const cp = cx.requireCpAccount();
    const j = await cx.accountCp(() => cp.account("GET", "/v1/auth/me"));
    cx.deps.account?.noteMeta?.(j);
    return j;
  },
  "account.change_password": async (p, id) => {
    const cp = cx.requireCpAccount();
    const r = await cx.accountCp(() => cp.account("POST", "/v1/auth/password", { current: p?.current, next: p?.next }));
    audit(cx.db, id, "account.password_change", "user", id.userId, undefined, cx.keyctx);
    return { ok: true, other_sessions_revoked: r.other_sessions_revoked ?? 0 };
  },
  "account.revoke_session": async (p, id) => {
    const cp = cx.requireCpAccount();
    const sid = String(p?.sid ?? "");
    if (!/^ses_[A-Za-z0-9_-]{16}$/.test(sid)) throw validation("登录编号不合法");
    await cx.accountCp(() => cp.account("POST", `/v1/auth/sessions/${sid}/revoke`, {}));
    audit(cx.db, id, "account.session_revoke", "session", sid, undefined, cx.keyctx);
    return { ok: true };
  },
  "account.unbind_device": async (p, id) => {
    const cp = cx.requireCpAccount();
    const dev = String(p?.device_id ?? "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(dev)) throw validation("设备编号不合法");
    await cx.accountCp(() => cp.account("POST", `/v1/auth/devices/${dev}/unbind`, { password: p?.password }));
    audit(cx.db, id, "account.device_unbind", "device", dev, undefined, cx.keyctx);
    void cp.sync().catch(() => undefined);
    return { ok: true };
  },
  // 第 71 批（V45，D-298）：让本人账号的另一台电脑退出登录（可逆：那台电脑上的资料保留，回去重新登录即可；不是移除）
  "account.signout_device": async (p, id) => {
    const cp = cx.requireCpAccount();
    const dev = String(p?.device_id ?? "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(dev)) throw validation("设备编号不合法");
    const r = await cx.accountCp(() => cp.account("POST", `/v1/auth/devices/${dev}/signout`, {}));
    audit(cx.db, id, "account.device_signout", "device", dev, undefined, cx.keyctx);
    return { ok: true, signed_out: Number((r as { signed_out?: unknown })?.signed_out ?? 0) || 0 };
  },
  // 第 70 批（V44）：给本人账号的一台电脑起名字（只上传律师自填的名字；空串 = 去掉名字）。名字的规整与长度由云端定，本机先粗查
  "account.rename_device": async (p, id) => {
    const cp = cx.requireCpAccount();
    const dev = String(p?.device_id ?? "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(dev)) throw validation("设备编号不合法");
    const raw = p?.name === null || p?.name === undefined ? "" : p.name;
    if (typeof raw !== "string" || [...raw.trim()].length > 20) throw validation("电脑名称最多 20 个字");
    const r = await cx.accountCp(() => cp.account("PUT", `/v1/auth/devices/${dev}/name`, { name: raw.replace(/\s+/g, " ").trim() }));
    audit(cx.db, id, "account.device_rename", "device", dev, undefined, cx.keyctx);
    return { ok: true, name: (r as { name?: string | null })?.name ?? null };
  },
  "account.reset_request": async (p) => {
    const cp = cx.requireCpAccount();
    return cx.accountCp(() => cp.account("POST", "/v1/auth/password-reset/request", { email: p?.email }));
  },
  "account.reset_confirm": async (p) => {
    const cp = cx.requireCpAccount();
    // 第 63 批：已激活的电脑上也可用手机号找回（与待激活模式同一写法）
    const byPhone = typeof p?.phone === "string" && p.phone.trim() !== "" && (p?.email === undefined || p?.email === null || p?.email === "");
    await cx.accountCp(() => cp.account("POST", "/v1/auth/password-reset/confirm", byPhone ? { phone: String(p!.phone).trim(), code: p?.code, password: p?.password } : { email: p?.email, code: p?.code, password: p?.password }));
    return { ok: true };
  },
  // ─── 第 63 批：已激活的电脑上的注册 / 登录策略、短信验证码（登录、找回、绑定）与绑定手机号 ───
  "account.registration_meta": async () => {
    const cp = cx.requireCpAccount();
    // 第 64 批：取不到如实报错（界面显示“取不到登录方式 · 重试”），不再当成旧云端
    return fetchRegistrationMeta(() => cp.meta());
  },
  "account.sms_send": async (p) => {
    const cp = cx.requireCpAccount();
    const purpose = p?.purpose === "bind" || p?.purpose === "reset" ? p.purpose : "login";
    // 第 71 批（V45）：这台已登记的电脑上重新登录——不再输手机号：凭本机设备签名，验证码发到这个账号绑定的手机号（应答只有打码号）
    if (purpose === "login" && p?.relogin === true) return smsSendResult(await cx.accountCp(() => cp.account("POST", "/v1/auth/sms/send", { purpose: "login", relogin: true, client: cx.clientInfo() })));
    const phone = smsPhoneInput(p?.phone);
    // 绑定要会话（控制面通道带上本机的会话头）；登录、找回不看会话
    return smsSendResult(await cx.accountCp(() => cp.account("POST", "/v1/auth/sms/send", { phone, purpose, client: cx.clientInfo() })));
  },
  "account.bind_phone": async (p, id) => {
    const cp = cx.requireCpAccount();
    const phone = smsPhoneInput(p?.phone);
    const sms_code = typeof p?.sms_code === "string" ? p.sms_code.replace(/\s+/g, "") : "";
    const password = typeof p?.password === "string" && p.password !== "" ? p.password : undefined;
    const j = await cx.accountCp(() => cp.account("POST", "/v1/auth/phone", { phone, sms_code, ...(password !== undefined ? { password } : {}) }));
    const acc = (j.account ?? {}) as Record<string, unknown>;
    audit(cx.db, id, "account.phone_bind", "user", id.userId, undefined, cx.keyctx);
    return { ok: true, phone: typeof acc.phone === "string" && /^\d{3}\*{4}\d{4}$/.test(acc.phone) ? acc.phone : null };
  },
  // ─── 中软侧操作记录（第 9 批 S14）：取回、验控制面签名与哈希链、本机留存；律所管理员与合伙人可看、可导出 ───
  "control_plane.audit": async (p, id) => {
    cx.requireFirmAdmin(id);
    let fetched: { added: number; head: number; withheld: boolean } | null = null;
    let fetch_error: string | null = null;
    if (cx.deps.controlPlane) {
      try {
        fetched = await cx.deps.controlPlane.fetchAudit();
      } catch (e) {
        fetch_error = (e as Error)?.message ?? "fetch_failed";
        // 本机成员角色与设备证书角色不一致（控制面按证书判断）：写明原因（复核 S9A-18）
        if (fetch_error === "revoker_required") fetch_error = "device_role_required";
      }
    }
    const limit = Math.max(1, Math.min(500, Number(p?.limit ?? 200) || 200));
    const before = p?.before_seq === undefined ? undefined : Number(p.before_seq);
    const records = cx.deps.governance ? cx.deps.governance.auditRecords(limit, Number.isSafeInteger(before) ? before : undefined) : [];
    // 第 56 批：姓名与“管理 → 成员”（members.roster）同一个来源 displayNameOf（本人优先用开通时登记的姓名，其次本机成员记录），
    // 不再直接取 users.display_name（那里常是成员编号里的英文名，如 admin）；本人还可以用登录账号上的姓名兜底。
    // 解析不到的给 null，界面降级为“本所成员”“一个成员账号”等不带人名的说法；界面上一律不出现编号。
    const devRows = cx.db.all<{ device_id: string; member_id: string; created_at: string }>(`SELECT device_id, member_id, created_at FROM devices WHERE tenant_id = ? ORDER BY created_at`, [id.tenantId]);
    const devOf = new Map(devRows.map((d) => [d.device_id, d]));
    const session = cx.deps.account?.session() ?? null;
    // 第 72 批（设计评分第三轮 C10）：团队成员名单（见下）另按成员编号、电脑编号、席位编号、这个人的主账号编号对上姓名——
    // 由账号签发钥直接登记的成员电脑不在本机设备表里、凭团队邀请加入的成员本机没有姓名、加入 / 切换记在这个人的主账号上，原来都解析不出、只能写“成员（编号 xxxx）”
    const rosterMember = new Map<string, string>();
    const rosterDevice = new Map<string, { name: string; n: number; of: number }>();
    const rosterSeat = new Map<string, string>();
    const nameOfMember = (memberId: string): string | null => {
      const local = cx.displayNameOf(memberId, null);
      // “加进事项”时以成员编号作显示名的占位行不算姓名
      return (local && local !== memberId ? local : null) ?? rosterMember.get(memberId) ?? (memberId === id.userId && session?.name ? session.name : null);
    };
    const nameOfDevice = (deviceId: string): string | null => {
      const d = devOf.get(deviceId);
      return (d ? nameOfMember(d.member_id) : null) ?? rosterDevice.get(deviceId)?.name ?? null;
    };
    /** 这台电脑是本人登记的第几台（1 起；只有一台时界面不写“第几台”）。 */
    const ordinalOfDevice = (deviceId: string): { n: number; of: number } | null => {
      const d = devOf.get(deviceId);
      if (!d) {
        const r = rosterDevice.get(deviceId);
        return r ? { n: r.n, of: r.of } : null;
      }
      const mine = devRows.filter((x) => x.member_id === d.member_id);
      return { n: mine.findIndex((x) => x.device_id === deviceId) + 1, of: mine.length };
    };
    // 第 72 批（设计评分 C10）：团队管理员 / 合伙人看操作记录时，别人的账号编号经团队成员名单对上姓名（凭团队邀请加入的成员原来解析不出名字，
    // 只能写“成员（编号 xxxx）”）；取不到名单（旧云端、个人空间、离线）就只认本人，与原来相同。名单只在这次调用里用、不落盘
    const roster = new Map<string, string>();
    try {
      // 名单是账号会话接口：没有会话（从未登录的档案）不去取——取了只会被云端答“要登录”，并把这台电脑误判为“登录已失效”
      if (session && cx.deps.controlPlane && cx.deps.account && ((await cx.deps.account.features?.()) ?? []).includes("workspaces")) {
        const r = (await cx.deps.controlPlane.account("GET", "/v1/firm/members")) as { members?: { aid?: unknown; name?: unknown; person_aid?: unknown; member_slug?: unknown; seat?: { sid?: unknown } | null; devices?: { device_id?: unknown }[] }[] };
        for (const m of r?.members ?? []) {
          if (typeof m.aid !== "string" || typeof m.name !== "string" || !m.name.trim()) continue;
          const nm = m.name.trim().slice(0, 40);
          roster.set(m.aid, nm);
          if (typeof m.person_aid === "string" && !roster.has(m.person_aid)) roster.set(m.person_aid, nm);
          if (typeof m.member_slug === "string") rosterMember.set(`usr_${cx.config.firmSlug}_${m.member_slug}`, nm);
          if (typeof m.seat?.sid === "string") rosterSeat.set(m.seat.sid, nm);
          const devs = (Array.isArray(m.devices) ? m.devices : []).map((x) => x?.device_id).filter((x): x is string => typeof x === "string");
          devs.forEach((dv, i) => rosterDevice.set(dv, { name: nm, n: i + 1, of: devs.length }));
        }
      }
    } catch {
      // 名单取不到不影响操作记录本身
    }
    const nameOfAccount = (aid: string): string | null => (session && session.aid === aid && session.name ? session.name : roster.get(aid) ?? null);
    // 目标是设备编号或席位编号（复核 S9A-11 后成员相关的对象改记席位编号）：本机自己的席位是本人的；
    // 签发凭据与分配席位的席位属于执行者本人（复核 S9A-24）；收回别人的席位本机不知道是谁的，不写人名
    const mySid = cx.deps.governance?.seatInfo().sid ?? null;
    const myName = nameOfMember(id.userId);
    const SEAT_OF_ACTOR = new Set(["seat_token.issue", "support_token.issue", "notify_token.issue", "relay_token.issue", "seat.assign"]);
    const kindOfTarget = (action: string, target: string): string => {
      if (devOf.has(target) || /^dev_/.test(target) || action.startsWith("device.") || action === "account.device_unbind") return "device";
      if (/^seat_/.test(target) || action.startsWith("seat") || SEAT_OF_ACTOR.has(action)) return "seat";
      if (/^acc_/.test(target) || action.startsWith("account.")) return "account";
      if (action === "anon_summary.update") return "matter";
      if (action.startsWith("activation.")) return "activation";
      if (action.startsWith("invitation.")) return "invitation";
      if (action.startsWith("join.")) return "join_request";
      if (action.startsWith("draft.")) return "draft";
      if (action.startsWith("connector.")) return "connector";
      return "other";
    };
    return {
      mode: cx.deps.controlPlane ? "control_plane" : "local_dev",
      fetched,
      fetch_error,
      records: records.map((r) => {
        const kind = String(r.actor.kind);
        const actor_name = kind === "device" ? nameOfDevice(r.actor.id) : kind === "account" ? nameOfAccount(r.actor.id) : null;
        const actor_is_me = kind === "device" ? devOf.get(r.actor.id)?.member_id === id.userId : kind === "account" ? !!session && session.aid === r.actor.id : false;
        const target_kind = r.target ? kindOfTarget(r.action, r.target) : null;
        let target_name: string | null = null;
        let target_is_me = false;
        let target_ordinal: { n: number; of: number } | null = null;
        if (r.target && target_kind === "device") {
          target_name = nameOfDevice(r.target);
          target_is_me = devOf.get(r.target)?.member_id === id.userId;
          target_ordinal = ordinalOfDevice(r.target);
        } else if (r.target && target_kind === "seat") {
          if (r.target === mySid) {
            target_name = myName;
            target_is_me = true;
          } else if (SEAT_OF_ACTOR.has(r.action) && actor_name) {
            target_name = actor_name;
            target_is_me = actor_is_me;
          } else if (rosterSeat.has(r.target)) {
            target_name = rosterSeat.get(r.target)!;
          }
        } else if (r.target && target_kind === "account") {
          target_name = nameOfAccount(r.target);
          target_is_me = !!session && session.aid === r.target;
        }
        return { ...r, actor_name, actor_is_me, target_name, target_kind, target_is_me, target_ordinal };
      }),
    };
  },
  "control_plane.audit_export": async (p, id) => {
    cx.requireFirmAdmin(id);
    if (!cx.deps.governance) throw notFound("中软侧操作记录");
    // 导出前先取一次最新（复核 S9A-12）；取不到照常导出本机留存的，并写明截至哪一次取回
    let fetchNote: string | null = null;
    if (cx.deps.controlPlane) {
      try {
        const f = await cx.deps.controlPlane.fetchAudit();
        if (f.withheld) fetchNote = "cloud_withheld";
      } catch (e) {
        fetchNote = String((e as Error)?.message ?? "fetch_failed").slice(0, 60);
      }
    }
    const records: CpAuditRecord[] = [];
    for (let before: number | undefined; ; ) {
      const page = cx.deps.governance.auditRecords(1000, before);
      records.push(...page);
      if (page.length < 1000) break;
      before = page.at(-1)!.seq;
    }
    records.reverse();
    // 导出原记录（含 prev/hash，收件人可自行验链）；只有代码与编号
    const signed = cx.deps.governance.signedAuditPage();
    const text = `${JSON.stringify(
      {
        format: "kwl-cp-audit-export/1",
        tenant_id: id.tenantId,
        exported_at: new Date().toISOString(),
        fetch_note: fetchNote,
        // 最后一次取到最新时那一页的控制面签名信封：用控制面公钥核对，其 head 与 records 末条一致即“截至云端序号 N”
        signed_page: signed ? { fetched_at: signed.fetched_at, envelope: signed.envelope } : null,
        records,
      },
      null,
      2,
    )}\n`;
    audit(cx.db, id, "control_plane.audit_export", "tenant", id.tenantId, sha256Hex(text), cx.keyctx);
    const filename = `zr-cloud-operations-${new Date().toISOString().slice(0, 10)}.json`;
    if (!p?.save_path) return { filename, saved: false, count: records.length, data_base64: Buffer.from(text, "utf8").toString("base64") };
    const saved = writeExportFile(String(p.save_path), Buffer.from(text, "utf8"), cx.config.workspaceDir);
    return { filename: saved.name, saved: true, count: records.length };
  },
  // 公钥变更只影响本机今后向该设备包裹事项密钥：由本机当前成员核对（事项密钥由各成员设备各自包裹；复核 S6-A03）
  "devices.key_changes.confirm": (p, id) => {
    const member = cx.db.get(`SELECT 1 AS x FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId]);
    if (!member) throw forbidden("需要本所成员身份");
    if (!cx.deps.governance) throw notFound("公钥变更");
    const r = cx.deps.governance.confirmKeyChange(String(p?.device_id ?? ""), String(p?.safety_code ?? ""), id.userId);
    if (!r.ok) throw validation(r.reason);
    return { ok: true, note: "已核对本机识别码，换用对方电脑的新密钥：此后本机交给这台电脑的事项密钥用新密钥加密" };
  },
  // ─── 设备与密钥纪元（§5.3：吊销设备证书 → tenant 纪元递增；撤权校验不依赖时钟） ───
  "devices.list": (_p, id) => {
    const rows = cx.db.all(
      `SELECT device_id, member_id, role, status, revoked_at, revoked_epoch, key_epoch_at_issue, created_at
         FROM devices WHERE tenant_id = ? ORDER BY created_at`,
      [id.tenantId],
    );
    // 本机安全码（同事核对本机公钥变更时由本人读出；复核 S6-A03）
    return { devices: rows, tenant_epoch: currentTenantEpoch(cx.db, id.tenantId), my_device_id: cx.keyctx.device.deviceId, my_safety_code: cx.deps.governance?.mySafetyCode() ?? null };
  },
  "devices.revoke": async (p, id) => {
    const role = cx.db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId])?.role;
    if (role !== "firm_admin" && role !== "partner") throw forbidden("吊销设备需要管理员或合伙人角色");
    const deviceId = String(p?.device_id ?? "");
    const dev = cx.db.get<any>(`SELECT device_id, status FROM devices WHERE device_id = ? AND tenant_id = ?`, [deviceId, id.tenantId]);
    if (!dev) throw notFound("设备");
    // 停用这台电脑自己须明确说明（复核 R15A-03：界面不提供；只给运维与用例）
    if (deviceId === cx.keyctx.device.deviceId && dev.status !== "revoked" && p?.self !== true) throw validation("不能在这台电脑上停用它自己：请在另一台管理员或合伙人的电脑上操作");
    if (dev.status === "revoked") return { device_id: deviceId, status: "revoked", tenant_epoch: currentTenantEpoch(cx.db, id.tenantId), note: "设备此前已吊销" };
    const reason = String(p?.reason ?? "管理员吊销");
    cx.db.tx(() => {
      const next = currentTenantEpoch(cx.db, id.tenantId) + 1;
      cx.db.run(`UPDATE devices SET status = 'revoked', revoked_at = ?, revoked_epoch = ? WHERE device_id = ?`, [new Date().toISOString(), next, deviceId]);
      cx.db.run(`INSERT INTO key_epochs (scope, scope_id, epoch, reason) VALUES ('tenant', ?, ?, ?)`, [id.tenantId, next, `device.revoke ${deviceId}：${reason}`]);
      // 同步到控制面（复核 S6-A12、S6-B04）：墓碑与待同步队列和本机吊销在同一事务里（复核 S6-B36：不会留下“本机已吊销、却永远不同步”）
      cx.deps.governance?.recordLocalRevocation(deviceId);
    });
    audit(cx.db, id, "device.revoke", "device", deviceId, undefined, cx.keyctx);
    // 立即尝试一次；完成以控制面签名的设备目录把该设备列为吊销为准（复核 S6-B31），不成功留在队列里随每次同步重试
    const cp = cx.deps.controlPlane ? await cx.deps.controlPlane.syncRevocation(deviceId).catch(() => "pending" as const) : "not_configured";
    const cpNote: Record<string, string> = {
      synced: "。控制面已确认（设备目录已列为吊销）：网关与检索服务将拒绝该设备",
      submitted: "。控制面已接受，待控制面签名的设备目录确认（每次同步自动核对；在此之前网关可能仍接受该设备）",
      pending: "。控制面暂未确认：已排队，联网后自动重试（在此之前网关可能仍接受该设备）",
      failed: "。控制面拒绝了由本设备发起的吊销（见“律所策略”页的待同步项）：不会自动重试，需人工处理——请由管理员或合伙人设备再次吊销该设备；控制面目录列为吊销后此项自动消除",
      not_configured: "",
    };
    const lawyerNote: Record<string, string> = {
      synced: "已停用这台电脑：中软已确认，它不能再同步、用 AI、签发或导出。电脑上已有的内容无法远程删除，请按律所制度收回电脑。",
      submitted: "已停用这台电脑：中软已收到，正在生效（通常几分钟内）。电脑上已有的内容无法远程删除，请按律所制度收回电脑。",
      pending: "已在这台电脑上停用它；中软暂时连不上，联网后自动补发，在那之前它可能仍能用 AI。电脑上已有的内容无法远程删除。",
      failed: "已在这台电脑上停用它，但中软拒绝了这次停用（可能这台电脑没有停用别人的权限）：请在管理员或合伙人的电脑上再停用一次。",
      not_configured: "已在这台电脑上停用它。",
    };
    return {
      device_id: deviceId,
      status: "revoked",
      tenant_epoch: currentTenantEpoch(cx.db, id.tenantId),
      control_plane: cp,
      lawyer_note: lawyerNote[cp] ?? lawyerNote.not_configured,
      note: `已吊销并推进密钥纪元：该设备写入共享文件夹的段此后一律拒收（含吊销前尚未导入的部分）；其历史签名仍可验签（状态如实单列）；已解密、已导出的明文无法远程收回${cpNote[cp] ?? ""}`,
    };
  },
  // ─── 恢复演练（§16.3 探针 11：M-of-N 破窗与单机口令） ───
  "recovery.restore_matter": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    // V55 G0⑤：份额从外接介质直读或逐行录入（escrow.collect 逐份读入内存），不落盘；share_files 只给直接跑源码的旧用例用
    const escrow = cx.deps.escrow?.service() ?? null;
    const shareFiles: string[] = Array.isArray(p?.share_files) ? p.share_files.map(String) : [];
    let combined: { privateKeyPem: string };
    let shareNos: number[];
    let shareHash: string | undefined;
    if (p?.from_collected === true) {
      if (!escrow) throw new DomainError("provider_unavailable", "恢复份额现在用不了，请重启应用后再试", 503);
      const t = escrow.takePrivateKey();
      combined = t;
      shareNos = t.shares;
      shareHash = t.privateHash;
    } else {
      if (cx.deps.escrow?.gate) throw validation("恢复份额请从外接介质直接读入，或逐行录入：不要拷贝到这台电脑上", { reason: "share_files_refused" });
      if (shareFiles.length === 0) throw validation("需要 share_files（恢复份额文件路径列表，3-of-5 至少 3 份）");
      const shares: { x: number; y: Uint8Array }[] = [];
      let privateKeyHash = "";
      for (const f of shareFiles) {
        const s = JSON.parse(readFileSync(f, "utf8")) as { x: number; y: string; privateKeyHash: string };
        shares.push({ x: s.x, y: b64urlDecode(s.y) });
        privateKeyHash = s.privateKeyHash;
      }
      const c = combineRecoveryPrivateKey(shares, privateKeyHash);
      if (!c.ok) return { ok: false as const, reason: `份额重组托管私钥失败：${c.reason}` };
      combined = c;
      shareNos = shares.map((s) => s.x);
    }
    // 动用即留痕：托管私钥一重组出来就记，后面打没打开这个事项都算用过一次；同时通知风控与任命人（没有风控时全体合伙人）
    const use = escrow?.recordUse({ matterId: matter.matter_id, deviceId: cx.keyctx.device.deviceId, userId: id.userId, shares: shareNos, ...(shareHash === undefined ? {} : { privateHash: shareHash }), reason: ["device_lost", "member_left"].includes(p?.reason) ? p.reason : "other" }) ?? null;
    if (use) void cx.deps.firmGov?.flush("escrow_use").catch(() => undefined);
    // 恢复取托管包裹的最高纪元（第二轮复核 S11A-23：本机可能没有任何包裹，不能按“本机持有的最高纪元”起算）；
    // 有成员链的事项取链上已声明的最高纪元（第四轮复核 S12B-50：不取链上不成立的那一纪元）
    const epoch = hasChain(cx.db, matter.matter_id)
      ? chainView(cx.chainDeps(id), matter.matter_id).maxEpoch
      : (cx.db.get<{ e: number | null }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ? AND wrapped_for = 'recovery'`, [matter.matter_id])?.e ?? 0);
    const recWrap = cx.db.get<{ wrapped_key: string }>(`SELECT wrapped_key FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = 'recovery'`, [matter.matter_id, epoch]);
    if (!recWrap) throw notFound("该事项的恢复托管包裹行");
    const matterKey = unwrapMatterKey(recWrap.wrapped_key, combined.privateKeyPem);
    // 托管包裹须是该纪元胜者那把（第五轮复核 S12B-57：本机的托管行可能仍是落选那把，覆盖后本机落到落选的密钥）
    if (hasChain(cx.db, matter.matter_id)) {
      const fp = chainView(cx.chainDeps(id), matter.matter_id).epochs.get(epoch)?.decl.fp;
      if (fp && keyFingerprint(matterKey) !== fp) {
        return { ok: false as const, reason: `本机的恢复托管包裹不是成员链上纪元 ${epoch} 声明的那把（多为并发轮换落选、胜者的段还没到）：请先同步再恢复` };
      }
    }
    const rotate = p?.rotate === true;
    if (rotate) refreshChain(cx.chainDeps(id), matter.matter_id);
    // 团队事项的新纪元只认负责人签发的包裹（D-93）：非负责人轮换不会传播，还会与负责人下次轮换撞纪元号（第二轮复核 S11A-20）
    if (rotate) cx.requireMatterOwner(cx.db, matter.matter_id, id, "轮换事项密钥需要事项负责人角色（团队事项的新纪元只认负责人签发的包裹）");
    if (rotate) cx.requireRelayController(matter.matter_id, "重新加密这个事项");
    if (rotate) cx.requireNoSyncAlert(matter.matter_id, "重新加密这个事项");
    const revokeDeviceIds: string[] = Array.isArray(p?.revoke_device_ids) ? p.revoke_device_ids.map(String) : [];
    let rotatedEpoch = epoch;
    cx.db.tx(() => {
      // 本机原有的那一行先留进密钥历史（第五轮复核 S12B-57：覆盖后用它封过的材料块解不开）
      cx.db.run(
        `INSERT OR IGNORE INTO matter_key_history (matter_id, epoch, wrapped_for, wrapped_key, replaced_at)
         SELECT matter_id, epoch, wrapped_for, wrapped_key, ? FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`,
        [nowIso(), matter.matter_id, epoch, cx.keyctx.device.deviceId],
      );
      cx.db.run(`INSERT OR REPLACE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [
        matter.matter_id,
        epoch,
        cx.keyctx.device.deviceId,
        wrapForSelf(matterKey, cx.keyctx.device.keys.encPublicKeyPem),
      ]);
      if (rotate && hasChain(cx.db, matter.matter_id)) {
        // 成员链（第 12 批）：轮换是链上的 rekey 事件（新纪元只包给链上未移出成员的在用设备，减去 revoke_device_ids）
        rotatedEpoch = rotateChainKey(cx.chainDeps(id), matter.matter_id, {
          reason: `recovery.restore rotate${revokeDeviceIds.length > 0 ? ` exclude ${revokeDeviceIds.join("/")}` : ""}`.slice(0, 300),
          exclude: new Set(revokeDeviceIds),
        }).epoch;
      } else if (rotate) {
        // 设备丢失场景的推荐路径：先吊销旧设备并 rotate——新纪元密钥只包裹给
        // 「有效成员（墓碑过滤）减去 revoke_device_ids」的 active 设备 + recovery（旧设备解不开新内容）
        // 新纪元号取库里已有的最高纪元之后（不与任何已有纪元撞号）
        const newEpoch = (cx.db.get<{ e: number | null }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ?`, [matter.matter_id])?.e ?? epoch) + 1;
        rotatedEpoch = newEpoch;
        const newKey = generateMatterKey();
        for (const d of wrapForMembers(cx.db, id.tenantId, cx.currentMembersOf(matter.matter_id), newKey, { skip: (x) => revokeDeviceIds.includes(x) })) {
          cx.db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [matter.matter_id, newEpoch, d.device_id, d.wrapped_key]);
        }
        cx.db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,'recovery',?)`, [matter.matter_id, newEpoch, wrapForEscrow(newKey, cx.keyctx.firm)]);
        cx.db.run(`INSERT INTO key_epochs (scope, scope_id, epoch, reason) VALUES ('matter', ?, ?, ?)`, [matter.matter_id, newEpoch, `recovery.restore rotate${revokeDeviceIds.length > 0 ? `（吊销候选 ${revokeDeviceIds.join("/")}）` : ""}`]);
        cx.db.run(`DELETE FROM sync_alerts WHERE matter_id = ? AND kind = 'epoch_conflict'`, [matter.matter_id]);
      }
    });
    // 破窗事件（§5.3「动用即破窗」：须 M 名持有人签名、写审计链并通知成员——通知界面/IM 在 G1）
    const record = createBreakGlassRecord({
      matterId: matter.matter_id,
      keyEpoch: rotatedEpoch,
      shareHolderIds: use ? use.holders : shareFiles.map((f) => basename(f)),
      actorId: id.userId,
      at: nowIso(),
    });
    audit(cx.db, id, "recovery.break_glass", "matter", matter.matter_id, hashBreakGlassRecord(record), cx.keyctx);
    return {
      ok: true as const,
      matter_id: matter.matter_id,
      epoch: rotatedEpoch,
      rotated: rotate,
      break_glass: { record_id: record.record_id, hash: hashBreakGlassRecord(record) },
      ...(use ? { use_id: use.use_id, holders: use.holders, shares_note: "份额只在内存里用过，没有写到这台电脑上；请把 U 盘交还各位保管人。" } : {}),
      note: rotate
        ? "已恢复并轮换到新纪元：revoke_device_ids 中的设备与未列名的设备都解不开新内容（请随后 devices.revoke 吊销丢失设备）"
        : "已用 M-of-N 份额重组托管私钥并把事项密钥包裹给当前设备；注意：若系设备丢失场景，应先 devices.revoke 吊销旧设备并以 rotate=true 重新执行（否则旧设备仍可解历史与新内容）；破窗已写审计",
    };
  },
  "recovery.export_device": (p, id) => {
    const password = String(p?.password ?? "");
    const outPath = String(p?.path ?? join(cx.config.workspaceDir, "recovery", "device-export.json"));
    if ([...password].length < 10) throw validation("恢复口令至少 10 个字（这份备份离线保存，口令是唯一保护）");
    // 设备密钥文件是封装形态（审计 S1）：经解封读取，不直接读文件（隐私安全增量评审 F2：直接读会导出不含私钥的“备份”）
    const deviceKeys = getDeviceKeys(cx.keyctx.keysDir);
    if (!deviceKeys.signPrivateKeyPem?.includes("PRIVATE KEY") || !deviceKeys.encPrivateKeyPem?.includes("PRIVATE KEY")) throw new DomainError("internal", "读不到本机设备私钥，未导出", 500);
    // v2：设备编号与证书摘要放进口令包裹的明文里（复核 B4-A12：文件外层的明文字段可以随意改，不能当绑定）
    const blob = wrapPrivateKeyScrypt(
      JSON.stringify({
        v: 2,
        device_id: cx.keyctx.device.deviceId,
        cert_sha256: sha256Hex(Buffer.from(canonicalJson(cx.keyctx.device.cert), "utf8")),
        signPrivateKeyPem: deviceKeys.signPrivateKeyPem,
        encPrivateKeyPem: deviceKeys.encPrivateKeyPem,
      }),
      password,
    );
    mkdirSync(join(outPath, ".."), { recursive: true });
    writeFileSync(outPath, JSON.stringify({ v: 2, kind: "kwl-device-recovery", device_id: cx.keyctx.device.deviceId, cert: cx.keyctx.device.cert, wrapped: blob }, null, 2), { mode: 0o600 });
    audit(cx.db, id, "recovery.export_device", "device", cx.keyctx.device.deviceId, undefined, cx.keyctx);
    return {
      path: outPath,
      device_id: cx.keyctx.device.deviceId,
      note: "设备私钥已用恢复口令（scrypt 派生）包裹导出；口令遗失则该备份不可恢复（§5.3 单机与专业版形态；请离线妥善保管）",
    };
  },
  "recovery.import_device": (p, id) => {
    const file = String(p?.file ?? "");
    const password = String(p?.password ?? "");
    const deviceId = cx.keyctx.device.deviceId;
    let doc: { kind?: string; device_id?: string; cert?: DeviceCertificate; wrapped?: string };
    try {
      doc = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw validation("读不到恢复文件，或文件已损坏");
    }
    if (doc?.kind !== "kwl-device-recovery" || typeof doc.wrapped !== "string" || !doc.cert || typeof doc.cert !== "object") throw validation("不是有效的设备恢复文件");
    // 已吊销的设备不能靠恢复文件在本地复活（复核 B4-A12）：拒绝，且不改状态与吊销时间
    const devRow = cx.db.get<{ status: string }>(`SELECT status FROM devices WHERE device_id = ?`, [deviceId]);
    const tomb = cx.db.get<{ x: number }>(`SELECT 1 AS x FROM cp_revoked_devices WHERE device_id = ?`, [deviceId]);
    if (!devRow || devRow.status === "revoked" || tomb) {
      throw new DomainError("conflict", "这台设备已被律所吊销，不能用恢复文件恢复；请联系律所管理员重新签发设备", 409);
    }
    if (doc.device_id !== deviceId) throw validation("这份恢复文件属于另一台设备，不能导入到本机");
    // 口令错误时 unwrapPrivateKeyScrypt 抛 bad_password（接口约定，界面据此提示）
    const secrets = JSON.parse(unwrapPrivateKeyScrypt(doc.wrapped, password)) as { v?: number; device_id?: string; cert_sha256?: string; signPrivateKeyPem?: string; encPrivateKeyPem?: string };
    // v2 起编号与证书摘要在口令包裹里：外层明文被改即拒绝（v1 文件没有这层绑定，靠下面的证书与公钥核对）
    if (secrets.v === 2) {
      if (secrets.device_id !== deviceId) throw validation("这份恢复文件属于另一台设备，不能导入到本机");
      if (secrets.cert_sha256 !== sha256Hex(Buffer.from(canonicalJson(doc.cert), "utf8"))) throw validation("恢复文件被改动过，不能导入");
    }
    // 从备份私钥推导两把公钥（复核 B4-A11：不能沿用 device.json 里现有的公钥，那可能是丢失后新换的）
    let signPub: string;
    let encPub: string;
    try {
      const sk = createPrivateKey(String(secrets.signPrivateKeyPem ?? ""));
      const ek = createPrivateKey(String(secrets.encPrivateKeyPem ?? ""));
      if (sk.asymmetricKeyType !== "ed25519" || ek.asymmetricKeyType !== "x25519") throw new Error("type");
      // 由私钥 PEM 推导公钥（node:crypto 接受私钥输入）
      signPub = createPublicKey(String(secrets.signPrivateKeyPem)).export({ format: "pem", type: "spki" }).toString();
      encPub = createPublicKey(String(secrets.encPrivateKeyPem)).export({ format: "pem", type: "spki" }).toString();
    } catch {
      throw validation("恢复文件里的设备私钥不完整，不能导入");
    }
    // 证书：律所根签发、未过期、编号与成员是本机、其中的公钥与推导结果一致——否则不写入（复核 B4-A12）
    const cert = doc.cert;
    const vr = verifyDeviceCertificate(cert, cx.keyctx.firm.rootPublicKeyPem);
    if (!vr.ok) throw validation(`恢复文件里的设备证书无效（${vr.reason}）；请联系律所管理员重新签发设备`);
    if (cert.deviceId !== deviceId || cert.memberId !== cx.keyctx.device.memberId) throw validation("这份恢复文件属于另一台设备，不能导入到本机");
    if (cert.signPublicKeyPem.trim() !== signPub.trim() || cert.encPublicKeyPem.trim() !== encPub.trim()) throw validation("恢复文件里的私钥与证书不符，不能导入");

    // 与本机现有密钥相同（同机导出后立即导入）：无需任何改动
    const cur = getDeviceKeys(cx.keyctx.keysDir);
    const sameKeys = cur.signPublicKeyPem.trim() === signPub.trim() && cur.encPublicKeyPem.trim() === encPub.trim();
    if (!sameKeys) {
      // 暂存、重启生效（复核 B4-R09）：本进程里内核、队列与 Agent 宿主都还持有临时密钥，此刻改包裹会与在途任务竞争；
      // 下次启动时、任何组件装载密钥之前完成改包裹与换钥（devices.ts applyStagedRecovery，届时再复核一次）
      stageDeviceRecovery(cx.keyctx.keysDir, { device_id: deviceId, cert, signPrivateKeyPem: secrets.signPrivateKeyPem!, encPrivateKeyPem: secrets.encPrivateKeyPem!, staged_at: new Date().toISOString() });
    }
    audit(cx.db, id, "recovery.import_device", "device", deviceId, undefined, cx.keyctx);
    return {
      device_id: deviceId,
      restart_required: !sameKeys,
      staged: !sameKeys,
      note: sameKeys
        ? "恢复文件里的密钥与本机现有密钥相同，无需改动"
        : "恢复文件已核验，重启应用后生效：重启时会把本机在此期间新建的事项改由恢复的密钥保护。如设备实际丢失，请立即吊销旧设备证书",
    };
  },
  "recovery.status": (_p, id) => {
    const drills = cx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'recovery.break_glass' AND tenant_id = ?`, [id.tenantId])!.n;
    const exports_ = cx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'recovery.export_device' AND tenant_id = ?`, [id.tenantId])!.n;
    const imports_ = cx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'recovery.import_device' AND tenant_id = ?`, [id.tenantId])!.n;
    return {
      break_glass_drills: drills,
      device_exports: exports_,
      device_imports: imports_,
      drill_completed: drills > 0,
      note: "开通时要试一次能否用找回资料打开案卷；这里如实显示已备份和试过的次数",
    };
  },
});

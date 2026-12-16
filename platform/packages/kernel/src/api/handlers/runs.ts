/**
 * 任务：发起、状态、确认卡、提纲、意图与首页。
 */
import { BRIEF_EVENT, briefText } from "../../services/argument-brief.ts";
import { BUILTIN_MODEL_IDS, catalogProblemText, catalogReasonText } from "../../services/model-catalog.ts";
import { CollabScope, DomainError, RunStatus, TERMINAL_RUN_STATUSES, assertIdempotencyKey, forbidden, newId, notFound, sha256Hex, validation } from "@zr-legal/domain";
import { type DeviceCertificate, verifyBytes } from "@zr-legal/keys";
import { EXTERNAL_NOTICE_HINT, NEEDS_REF_REASON, NOTICE_RECONFIRM_REASON, externalNoticeHint, subprocessorsFor } from "../../services/ai-authorization.ts";
import { QUOTA_VIEW_MAX_AGE_MS } from "../../services/launch-check.ts";
import { RULES_SKILLS, type RulesSnapshot, activeRules, snapshotOf } from "../../services/review-rules.ts";
import { type SendSummary, summarizeSend } from "../../services/send-preview.ts";
import { artifactLength, lengthTargetOf } from "../../services/text-length.ts";
import { assertNotSample } from "../../services/sample-matter.ts";
import { basisCompleteOf, dataLevelOf } from "../../egress/gate-host.ts";
import { certInDirectory } from "../../device-directory.ts";
import { certVerifying, verifyCertSignature } from "../../ledger-signer.ts";
import { chargedDisplay, estimateDisplay } from "../../services/usage-display.ts";
import { decideFact } from "../../services/review-cards.ts";
import { decideOutline, listOutlines, outlineFactsToConfirm, refreshOutlineFacts } from "../../services/argument-outlines.ts";
import { errFields, slog } from "@zr-legal/safe-log";
import { estimatePoints, scenarioCap } from "../../services/estimate.ts";
import { expectedMinutes, expectedQuotaPct, intentMessages, pickedOption, sanitizeOptions } from "../../services/intent.ts";
import { getWritingPrefs, hasPrefs } from "../../services/writing-prefs.ts";
import { inboxDrafts } from "../../services/home-inbox.ts";
import { isLibrary, pendingFor } from "../../services/library.ts";
import { isToolOperationInFlight } from "../../local-server.ts";
import { isolationTodos } from "../../services/isolation.ts";
import { latestVersionOf, withFileVersions } from "../../services/artifact-lineage.ts";
import { localRunSql, runIsLocal } from "../../services/run-ownership.ts";
import { markFactWrite } from "../../services/fact-sync.ts";
import { markLocalWrite } from "../../services/review-flow.ts";
import { markRunSourcesQuarantined, quarantineText } from "../../services/material-removal.ts";
import { noteNodeTaskStarted, noteTaskFinished, noteTaskStarted, runAttemptNo } from "../../services/activity-outbox.ts";
import { refundOf } from "../../services/firm-duties.ts";
import { returnedToMe } from "../../services/matter-todos.ts";
import { runModeOf } from "../../identity.ts";
import { saveModelPref, selectedModelOf } from "../../services/model-prefs.ts";
import { skillSnapshot } from "../../skills-bundle.ts";
import { syncExport } from "../../sync-engine.ts";
import { viewingOf } from "../../services/matter-ask.ts";
import { type Handler, SCENARIOS, audit, docIdsOf, estimates, liveAgentRunOf, parseJson, requireMatterAccess, requireRunAccess, researchSourcesOf, runOut } from "../model.ts";
import type { ApiContext } from "./context.ts";

export const runsHandlers = (cx: ApiContext): Record<string, Handler> => ({
  // V55 §3.2 一句话入口：关键词认不出时的一次小调用；预计多久
  "intent.match": async (p, id) => {
    const mid = String(p?.matter_id ?? "");
    requireMatterAccess(cx.db, mid, id);
    cx.requireMatterWriter(cx.db, mid, id, { action: "add" });
    const text = typeof p?.text === "string" ? [...p.text.trim()].slice(0, 2000).join("") : "";
    const options = sanitizeOptions(p?.options);
    if ([...text].length < 4 || options.length === 0) return { id: null, reason: "none" };
    if (cx.modelBlockReason(cx.db.get(`SELECT * FROM matters WHERE matter_id = ?`, [mid]))) return { id: null, reason: "offline" };
    const names = [text, ...options.flatMap((o) => [o.title, o.gets])];
    const t = cx.tokens ? cx.tokens.tokenizeAll(mid, names).map((r) => r.text) : names;
    const shown = options.map((o, i) => ({ id: o.id, title: t[1 + i * 2]!, gets: t[2 + i * 2]! }));
    const ac = new AbortController();
    // 入口上的等待要短：到点就当没认出来，按描述交给助手
    const timer = setTimeout(() => ac.abort(), 20_000);
    try {
      const r = await cx.shortChat(id, mid, "intent", intentMessages(t[0]!, shown), "一句话认方法", ac.signal);
      const hit = pickedOption(r.content, options);
      return { id: hit?.id ?? null, reason: hit ? "matched" : "none" };
    } catch {
      return { id: null, reason: ac.signal.aborted ? "slow" : "failed" };
    } finally {
      clearTimeout(timer);
    }
  },
  /** 首页“等我处理的”（V55 06 §3）：待我看的稿子、待我决定、期限与待办。 */
  "home.inbox": async (_p, id) => {
    const pend = (await cx.api["pending.list"]!({}, id)) as { pending: any[]; returned: any[] };
    const work = cx.api["work.inbox"]!({ days: 30 }, id) as { today: string; items: any[] };
    const nm = (u: string | null): string | null => (!u || u === id.userId ? null : (cx.personNameOf(u, id.tenantId) ?? "同事"));
    const drafts = inboxDrafts(cx.pageDeps(id), id.tenantId, id.userId).map((d) => ({ ...d, saved_by_name: nm(d.saved_by), requests: d.requests.map((r) => ({ ...r, by_name: r.name ?? nm(r.by) })) }));
    return {
      today: work.today,
      drafts,
      decide: [
        ...pend.pending.map((x) => ({ kind: "sign", matter_id: x.matter_id, matter_title: x.matter_title, artifact_version_id: x.artifact_version_id, filename: x.filename, at: x.created_at, from: x.submitted_by_name, due: null })),
        ...pend.returned.map((x) => ({ kind: "returned", matter_id: x.matter_id, matter_title: x.matter_title ?? "", artifact_version_id: x.artifact_version_id, filename: x.filename, at: x.returned_at, from: x.returned_by_name, due: null })),
        ...work.items.filter((x) => x.kind === "issues" || x.kind === "procedural"),
        ...isolationTodos(cx.db, id.userId).map((x) => ({ kind: "isolation", matter_id: x.matter_id, matter_title: x.matter_title, text: x.members.map((u) => nm(u) ?? "你").join("、"), at: x.at, from: null, due: null })),
        ...pendingFor(cx.learnedDeps(id), id.userId).map((x) => ({ kind: "library", matter_id: x.matter_id, matter_title: `知识库〈${x.name}〉`, entry_id: x.entry_id, text: x.text, type: x.type, at: x.at, from: nm(x.by), due: null })),
      ].sort((a, b) => String(a.due ?? "9999").localeCompare(String(b.due ?? "9999")) || String(a.at ?? "").localeCompare(String(b.at ?? ""))),
      dates: work.items.filter((x) => x.kind !== "issues" && x.kind !== "procedural"),
    };
  },
  "runs.expect": (p, id) => {
    const skill = typeof p?.skill === "string" && p.skill ? p.skill : null;
    const pace = p?.pace === "fast" ? "fast" : null;
    const q = cx.deps.controlPlane?.cachedQuota() ?? null;
    const view = q && Date.now() - q.at <= QUOTA_VIEW_MAX_AGE_MS ? q.view : null;
    const pct = expectedQuotaPct(cx.db, id.userId, skill, pace, view?.own ?? null);
    return { ...expectedMinutes(cx.db, id.userId, skill, pace), ...(pct ? { quota_pct: pct, quota_term: view!.period.kind === "week" ? "本周" : "本月" } : {}) };
  },
  // ─── 任务（§15.2 runs.estimate/start/events/cancel：先预估、后确认；同键同内容返回原任务） ───
  // ─── 第 66 批（V40）：云端模型目录——首页（任务）与问答的模型选择器共用 ───
  // 返回该入口可选的模型（含不可用的，标原因与中文说明）、缺省、律师本人记住的选择（不可用时回落缺省并在 selected_unavailable 说明）。
  // refresh:true 先向云端取一次（至多 5 秒一次；取不到用上一版）。不含上游型号、地址与密钥（目录本身就没有）。
  "models.list": async (p, id) => {
    const scope = cx.scopeOf(p?.scope);
    if (p?.refresh === true) await cx.catalog.refresh("manual", { minIntervalMs: 5_000 });
    const st = cx.catalog.state();
    const def = scope === "qa" ? (cx.deps.qa?.modelChoices().find((c) => c.default)?.alias ?? cx.catalog.defaultFor("qa")) : cx.catalog.defaultFor("task");
    const models = cx.catalog.list(scope).map((m) => ({ id: m.id, label: m.label, description: m.description, sort: m.sort, thinking: m.thinking, efforts: m.efforts, capabilities: m.capabilities, scopes: m.scopes, max_context: m.max_context, default: m.id === def, available: m.available, reason: m.available ? null : (m.reason ?? (cx.catalog.check(m.id, scope) as { reason?: string }).reason ?? null), reason_text: m.reason_text }));
    const saved = selectedModelOf(cx.db, id.tenantId, id.userId, scope);
    const savedView = saved ? models.find((m) => m.id === saved) : undefined;
    // 第 75 批（复评 #17）：还没核对过目录时，律师记住的模型照样显示为选中（不说“已改用缺省”——这时哪个都还不能发送）
    const selected = savedView?.available || (st.unverified && savedView) ? saved! : def;
    // 第 75 批（V49，A1）：目录没有更新成功时如实给出原因与现在显示的是哪天的版本（界面写在选择器里并给“重试”）；
    // 这台电脑要重新验证时原因按账号状态写（重试没用）。不改变列表内容：不写死、不补任何模型
    // 这台电脑要重新验证时，即使这一刻没有再去取（5 秒节流内），目录也一定取不到——同样如实给出
    const reverify = cx.deps.controlPlane && cx.deps.account?.problem?.() === "device_reverify_required";
    // 第 75 批（复评 #17）：从没取到过本所的目录（还在取、或还没去取）时同样如实给出——列出的内置两项只是占位，取到之前不能发送
    const cpb = cx.catalog.problem() ?? (reverify ? { code: "device_reverify_required", at: new Date().toISOString(), cached_at: st.fetched_at } : st.unverified ? { code: "catalog_unverified", at: new Date().toISOString(), cached_at: null } : null);
    const problemCode = cpb ? (reverify ? "device_reverify_required" : cpb.code) : null;
    return {
      scope,
      version: st.version,
      source: st.source,
      fetched_at: st.fetched_at,
      unverified: st.unverified,
      ...(cpb && problemCode ? { problem: { code: problemCode, at: cpb.at, cached_at: cpb.cached_at, text: catalogProblemText(problemCode, cpb.cached_at, { unverified: st.unverified }) } } : {}),
      default: def,
      selected,
      ...(saved && !savedView?.available && !st.unverified ? { selected_unavailable: { id: saved, label: cx.modelLabel(saved), reason: savedView?.reason ?? "unknown", reason_text: savedView?.reason_text ?? catalogReasonText("unknown", scope) } } : {}),
      models,
    };
  },
  // 记住律师在某入口的选择（本机、按本人）；只收该入口当前可选的模型
  "models.select": (p, id) => {
    const scope = cx.scopeOf(p?.scope);
    const mid = typeof p?.id === "string" ? p.id : "";
    const c = cx.catalog.check(mid, scope);
    if (!c.ok) throw validation(`不能选这个模型：${c.message}`, { field: "id", reason: c.reason });
    saveModelPref(cx.db, id.tenantId, id.userId, scope, mid);
    return { ok: true, scope, selected: mid, label: c.model.label };
  },
  "runs.estimate": (p, id) => {
    const matterId = String(p?.matter_id ?? "");
    const matter = requireMatterAccess(cx.db, matterId, id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id, { action: "add" });
    if (!SCENARIOS.has(p?.scenario)) throw validation(`scenario 须为 ${[...SCENARIOS].join(" / ")}`);
    const docIds: string[] = p?.document_version_ids ?? [];
    let pages = 0;
    for (const docId of docIds) {
      const q = cx.db.get<{ quarantined_at: string | null; quarantine_reason: string | null }>(`SELECT quarantined_at, quarantine_reason FROM document_versions WHERE document_version_id = ?`, [docId]);
      if (q?.quarantined_at) throw new DomainError("conflict", quarantineText(q.quarantine_reason).estimate, 409, { document_version_id: docId, reason: q.quarantine_reason ?? "state_secret_marking" });
      const r = cx.db.get<{ page_count: number | null }>(
        `SELECT page_count FROM parse_versions WHERE document_version_id = ? ORDER BY created_at DESC LIMIT 1`,
        [docId],
      );
      pages += r?.page_count ?? 0;
    }
    const est = estimatePoints({ scenario: p.scenario, material_count: docIds.length, total_pages: pages });
    if (est.points === 0 && !est.local) throw validation(est.assumptions[0] ?? "不可估价");
    const estimateId = newId("estimate");
    estimates.set(estimateId, { estimate_id: estimateId, matter_id: matterId, scenario: p.scenario, points: est.points, expires: Date.now() + est.valid_seconds * 1000, input: p });
    // 数据去向预览（§15.2：先预估、后确认——预计点数与数据去向同时展示）。按强制点的实际结果生成（复核 S5-A08）：不会发送时写“不会发送：原因”
    const endpointLabels: Record<string, string> = {
      // 第 27 批（评审 U3-19）：与要点同一叫法“经中软转发”
      standard: "Kimi AI（经中软转发）",
      byok: "Kimi AI（律所自己的账号，直连月之暗面，不经中软）",
      private: "律所自己的 AI（不经中软）",
      none: "不用 AI（只用本机功能）",
    };
    const usesModel = p.scenario === "s1.contract_review" || p.scenario === "a1.agent_task";
    const level = dataLevelOf(matter.confidentiality, matter.consent_status);
    // 退出模式（许可到期或未取得、本设备被吊销；第 02 篇 §10）：新任务不可用
    const exitMode = cx.deps.governance?.exitMode() ?? null;
    const blockReason = cx.modelBlockReason(matter);
    const busy = p.scenario === "a1.agent_task" ? liveAgentRunOf(cx.db, matterId, cx.keyctx.device.deviceId) : null;
    // 第 46 批（主文 §5-1）：要重新登录、客户端过旧、额度暂停时不排队，直接说原因与办法（只看缓存的用量视图；过时则后台刷新、不拦）
    const viaGateway = usesModel && matter.model_endpoint === "standard";
    if (viaGateway) cx.deps.controlPlane?.refreshQuotaIfStale(QUOTA_VIEW_MAX_AGE_MS / 2);
    const launchHint = exitMode || blockReason ? null : cx.launchHintOf(viaGateway);
    const busyMessage = busy ? `这个事项里还有一个任务在进行${busy.goal ? `（“${busy.goal}”）` : ""}。请等它完成，或在它的执行页取消后再开始；也可以先在其他事项里开始任务` : null;
    // 如实写明按原文发送的类别与上游留存口径（隐私安全增量评审 §3 P0-3：预览不能只说“替换了什么”）
    const plainNote =
      level === "L3a" || matter.full_pseudonym === 1
        ? "以原文发送的有：案情事实、金额、日期与条款文字（未能识别的姓名也会以原文发送）"
        : "以原文发送的有：机构名称、案情事实、金额、日期、条款文字与案号（未能识别的姓名也会以原文发送）";
    const retentionNote =
      matter.model_endpoint === "private"
        ? "律所自己的 AI，是否保存由律所决定"
        : matter.model_endpoint === "byok"
          ? "AI 服务方是否保存，以律所与厂商的协议为准"
          : "AI 服务方是否保存，以其企业协议为准（协议状态见“设置 → 数据去向”）";
    const pseudonymScope =
      level === "L3a" || matter.full_pseudonym === 1
        ? "证件、账户、联系方式、自然人姓名与机构名称在发送前全部替换为代号（全部化名）"
        : "证件、账户、联系方式与自然人姓名在发送前替换为代号，机构名称保留";
    const searchNote =
      p.scenario !== "a1.agent_task"
        ? ""
        : level === "L3b"
          ? "；不联网检索（客户要求不上云）"
          : level === "L3a"
          ? "；联网检索只发改写后的一般性查询，每一条都先问你"
          : "；联网检索默认先把姓名证件换成代号、去掉已知当事人名称再发出；要带当事人名称查时须你逐条确认，确认后可按原文发出（保留机构当事人名称；已识别的自然人姓名与证件、账号不发出）";
    // “将发送什么”（v9.2 §3.3–3.4；P1-10、P1-11 ③）：同一套事项令牌化器离线预跑（不出站、不写回令牌表），给出替换计数与疑似未替换的姓名；
    // L3a 事项还有未核对的疑似姓名时不能发起（发起时内核再核一次）
    let sendSummary: SendSummary | null = null;
    if (usesModel && !exitMode && !blockReason && cx.tokens && level !== "L3b") {
      sendSummary = summarizeSend(cx.db, cx.tokens, matterId, docIds, String(p?.goal ?? ""), level === "L3a" || matter.full_pseudonym === 1, { fullScan: level === "L3a", extraTexts: [String(matter.stance ?? ""), String(matter.jurisdiction ?? "")] }).summary;
    }
    const suspectsBlock = level === "L3a" && (sendSummary?.suspects.unreviewed ?? 0) > 0;
    // 律师先看的几句短话（v9.4 认知减负：确认卡默认只显示要点，完整说明 preview 收进“完整说明”）。口径与 preview 一致，不另立规则；
    // 复核 Q1-11：要点不能只说“替换了什么”——按原文发送的类别、没认出的姓名按原文发、服务方是否保存，都要在要点里（隐私安全增量评审 P0-3）
    const route: Record<string, string> = { standard: "发给 Kimi AI（经中软转发）", byok: "发给律所自己的 Kimi 账号（不经中软）", private: "发给律所自己的 AI（不经中软）", none: "不使用 AI" };
    const fullPseudonym = level === "L3a" || matter.full_pseudonym === 1;
    const bullets: string[] = exitMode
      ? [`不会发送：${exitMode.message}`]
      : !usesModel
        ? ["全部在这台电脑上完成，不发送任何内容"]
        : blockReason
          ? [`不会发送：${blockReason}`]
          : [
              `${route[matter.model_endpoint] ?? "发给 AI"}：${docIds.length ? `${docIds.length} 份材料里用到的内容` : "任务说明和用到的材料"}`,
              fullPseudonym ? "姓名、公司名、证件号、账号先换成代号" : "姓名、证件号、账号、电话先换成代号",
              fullPseudonym ? "案情、金额、日期、条款按原文；没认出的姓名也按原文" : "公司名、案情、金额、日期、条款按原文；没认出的姓名也按原文",
              ...(p.scenario !== "a1.agent_task" ? [] : level === "L3b" ? ["不联网检索"] : level === "L3a" ? ["联网检索每一条都先问你"] : ["联网检索先去掉当事人名称；要带名称查时逐条问你"]),
              `${matter.model_endpoint === "private" ? "是否保存由律所决定" : "服务方是否保存，以其企业协议为准"}；每次发送都有记录`,
            ];
    // 每句要点的性质（第 26 批）：界面按它用不同记号——换成代号的打勾、按原文发送的用橙点、经谁转发用箭头；
    // 原来每句都是绿勾，“没认出的姓名也按原文”也打勾，读起来像“已保护”
    const bulletKinds: ("route" | "protect" | "plain" | "search" | "keep" | "local" | "blocked")[] = exitMode || (usesModel && blockReason)
      ? ["blocked"]
      : !usesModel
        ? ["local"]
        : ["route", "protect", "plain", ...(p.scenario !== "a1.agent_task" ? [] : (["search"] as const)), "keep"];
    // “完整说明”分行（第 27 批，评审 U2-25）：与下面 preview 同一组文字，只是一项一行，界面排成表；不会发送时不给，界面照旧显示 preview
    const previewRows: { label: string; text: string }[] =
      exitMode || !usesModel || blockReason
        ? []
        : [
            { label: "发送什么", text: docIds.length ? `${docIds.length} 份文档中任务涉及的内容` : "任务说明与按需读取的材料内容" },
            { label: "发给谁", text: endpointLabels[matter.model_endpoint] ?? matter.model_endpoint },
            { label: "换成代号", text: pseudonymScope },
            { label: "按原文发送", text: plainNote.replace(/^以原文发送的有：/, "") },
            ...(searchNote ? [{ label: "联网检索", text: searchNote.replace(/^；/, "") }] : []),
            { label: "是否保存", text: retentionNote },
            // 第 73 批（P2-3）：团队共享事项的去向如实写——同事电脑上也有、中软保存加密副本
            ...(matter.collab_scope === CollabScope.team ? cx.dataFlowsOf(matterId, matter.collab_scope).filter((f) => f.when === "on_team_share").map((f) => ({ label: f.label, text: f.text })) : []),
            { label: "记录", text: "每一次发送都记在本任务的“数据去向”里" },
          ];
    const dataWhere = {
      model_endpoint: matter.model_endpoint,
      consent_status: matter.consent_status,
      // 第 73 批（P2-3）：事项的数据去向（只有我：案卷只存这台电脑；团队共享：同事电脑、中软加密副本）——授权卡“系统另外做到 / 去向”按它写
      collab_scope: matter.collab_scope,
      data_flows: cx.dataFlowsOf(matterId, matter.collab_scope),
      subprocessors: subprocessorsFor(matter.collab_scope),
      bullets,
      bullet_kinds: bulletKinds,
      ...(previewRows.length ? { preview_rows: previewRows } : {}),
      ...(sendSummary ? { send_summary: sendSummary } : {}),
      preview: exitMode
        ? `不会发送：${exitMode.message}`
        : !usesModel
          ? "全部在这台电脑上完成：不用 AI，不发送任何内容"
          : blockReason
            ? `不会发送：${blockReason}`
            : `将发送：${docIds.length ? `${docIds.length} 份文档中任务涉及的内容` : "任务说明与按需读取的材料内容"}→ ${endpointLabels[matter.model_endpoint] ?? matter.model_endpoint}；${pseudonymScope}；${plainNote}${searchNote}；${retentionNote}；每一次发送都记在本任务的“数据去向”里`,
      warning: exitMode
        ? exitMode.message
        : launchHint
          ? launchHint.message
        : busyMessage
          ? busyMessage
        : suspectsBlock
          ? `这是敏感事项：发送前还有 ${sendSummary!.suspects.unreviewed} 处像姓名的文字没有换成代号，请先逐个核对（是姓名的加入当事人名单）再开始`
        : usesModel && blockReason
          ? p.scenario === "a1.agent_task"
            ? `${blockReason}。开放任务离不开模型：补齐后才能发起`
            : `${blockReason}；可在事项头补录依据，或一键生成告知函`
          : null,
      // 开放任务在模型被拦截时无法运行；退出模式下任何新任务都不能发起：界面据此禁用“确认发起”
      start_blocked: !!exitMode || !!launchHint || !!busy || suspectsBlock || (usesModel && !!blockReason && p.scenario === "a1.agent_task"),
      // 阻断原因的类别：界面据此给出对应的修复入口（只有 consent 才是“记录客户同意”；account / quota 给登录框或用量页入口）
      block_kind: exitMode ? "exit_mode" : launchHint ? (launchHint.kind === "quota" ? "quota" : "account") : busy ? "busy" : usesModel && !!blockReason && p.scenario === "a1.agent_task" ? cx.modelBlockKind(matter) : suspectsBlock ? "suspects" : null,
      // 第 51 批（D-216）：阻断是因为 AI 次处理者清单已更新（按旧清单记录的授权须重新确认）——界面据此提示“按新清单重新记录”
      ...(!exitMode && !busy && usesModel && p.scenario === "a1.agent_task" && (blockReason === NOTICE_RECONFIRM_REASON || blockReason === NEEDS_REF_REASON) ? { reconfirm: true, ...(blockReason === NEEDS_REF_REASON ? { needs_ref: true } : {}) } : {}),
      ...(launchHint ? { start_hint: launchHint } : {}),
      ...(viaGateway || usesModel ? { ai_block: cx.aiBlockFor(matterId) } : {}),
      ...(busy ? { busy_run_id: busy.run_id } : {}),
      // 第 78 批：清单旧、可用专业数据库时给一句可选的“按新清单重新记录”（不拦开始；闸门照旧拒绝外部检索）
      ...(!exitMode && !busy && usesModel && !blockReason && p.scenario === "a1.agent_task" && externalNoticeHint({ basisComplete: basisCompleteOf(matter), level, noticeVersion: matter.basis_notice_version, databases: (cx.deps.prodb?.()?.connectedSources().length ?? 0) + researchSourcesOf(cx.deps.controlPlane?.cachedQuota()?.view) }) ? { external_notice: EXTERNAL_NOTICE_HINT } : {}),
      caps: { per_request_chars: 200_000, per_task_chars: 1_000_000 },
    };
    // 第 46 批（主文 §5-4）：不再出由点数表折算的百分比；按实际用量计入本月额度，能读到（不过时的）用量视图时补“本月已用 x%”
    const qv = cx.deps.controlPlane?.cachedQuota() ?? null;
    const fresh = qv && Date.now() - qv.at <= QUOTA_VIEW_MAX_AGE_MS ? qv.view : null;
    return { estimate_id: estimateId, ...est, points_display: estimateDisplay(!!est.local || !usesModel, fresh && viaGateway ? fresh.firm.used_ratio : null, fresh?.period.kind === "week" ? "本周" : "本月"), data_where: dataWhere };
  },
  "runs.start": async (p, id) => {
    const matterId = String(p?.matter_id ?? "");
    const matter = requireMatterAccess(cx.db, matterId, id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id, { action: "add" });
    // 退出模式（第 02 篇 §10：许可到期或未取得、本设备被吊销）：阅读与导出照常，新任务不可用
    const exitMode = cx.deps.governance?.exitMode();
    if (exitMode) throw new DomainError("exit_mode", exitMode.message, 403);
    if (!p?.estimate_id) throw validation("需要 estimate_id");
    // 第 46 批（主文 §5-1）：要重新登录、客户端过旧、额度暂停 → 不排队，原因与办法放在 detail.start_hint（界面显示为可操作的提示）
    {
      const sc = estimates.get(String(p.estimate_id))?.scenario ?? "";
      const hint = cx.launchHintOf((sc === "s1.contract_review" || sc === "a1.agent_task") && matter.model_endpoint === "standard" && cx.modelBlockReason(matter) === null);
      if (hint) throw new DomainError("conflict", hint.message, 409, { reason: hint.code, start_hint: hint });
    }
    // 网关二次检查需要该事项的匿名摘要（阶段 6）：发起前尽量送达（短超时；失败不阻断——摘要尚未到达的事项网关按请求头检查，D-34）
    if (cx.deps.controlPlane) await cx.deps.controlPlane.ensureSummary(matterId).catch(() => false);
    assertIdempotencyKey(String(p?.idempotency_key ?? ""));
    // 决定分析方向的关键项缺失时先补齐，不自动猜测（§2.1）
    if (!matter.stance || matter.stance.startsWith("待定")) {
      throw validation("请先在事项中确认我方立场（决定分析方向的关键项，不自动猜测）", { field: "stance" });
    }
    if (!matter.jurisdiction) {
      throw validation("请先确认法域与地域（香港法和跨境案件不能默默套内地规则）", { field: "jurisdiction" });
    }
    const est = estimates.get(String(p.estimate_id));
    if (!est || est.matter_id !== matterId || est.expires < Date.now()) throw validation("估算单不存在或已过期，请重新估价");
    const cap = scenarioCap(est.scenario);
    // 本机流程不计点（10-23 拍板）：预留与实扣都是 0，忽略界面带来的 budget_points
    const budgetCap = cap === 0 ? 0 : Number(p?.budget_points ?? est.points);
    // 单任务预留只作安全阀，不对律师出数（第 46 批：原文“budget_points 超出单任务上限 N”）
    if (cap > 0 && (budgetCap <= 0 || budgetCap > cap)) throw validation("这次任务的用量设置不对：请关闭确认卡，重新发起", { field: "budget_points" });

    // 幂等：同键同内容返回原任务（§15.2）
    const existing = cx.db.get(`SELECT run_id, status, input_snapshot FROM runs WHERE tenant_id = ? AND idempotency_key = ?`, [id.tenantId, String(p.idempotency_key)]);
    if (existing) {
      const same = parseJson<any>((existing as any).input_snapshot, {})?.estimate_id === est.estimate_id;
      if (!same) throw new DomainError("conflict", "幂等键已用于其他任务内容", 409);
      return { run_id: (existing as any).run_id, status: (existing as any).status, idempotent_replay: true };
    }

    // 运行模式、先出计划与预授权（W1；第 02 篇 §9.3）：只接受事项策略允许的档位与预授权（界面只显示允许的档位）；宿主再按渠道上限钳制
    let runOptions: Record<string, unknown> | undefined;
    // null 与未给出同义（复核 C-B01：null 曾绕过“追问沿用上一轮档位”）
    if (p && p.mode === null) delete p.mode;
    if (p?.mode !== undefined || p?.plan_first !== undefined || p?.preauthorizations !== undefined) {
      const pol = cx.deps.matterPolicy?.(matterId);
      const mode = p?.mode ?? "default";
      if (!["chat", "manual", "default", "auto"].includes(mode)) throw validation("mode 须为 chat / manual / default / auto");
      if (pol && cx.MODE_RANK[mode]! > cx.MODE_RANK[pol.maxMode]!) throw validation(`该档位超出律所或事项策略的上限（最高：${pol.maxMode}）`);
      const pre = Array.isArray(p?.preauthorizations) ? p.preauthorizations.map(String) : [];
      if (pre.length > 0 && mode !== "auto") throw validation("只有“自动”档可以在开始时预授权");
      if (pol && pre.some((x: string) => !pol.allowedPreauthorizations.includes(x as never))) throw validation("预授权超出事项策略允许的范围");
      runOptions = { mode, plan_first: mode === "chat" ? false : p?.plan_first !== false, preauthorized: pre };
    }

    // V55 §4.1：唯一的档位是“快一点”（降推理强度、写短些）；不给就是缺省
    if (p?.pace !== undefined && p?.pace !== null && p.pace !== "fast") throw validation("pace 只能是 fast");
    const pace = p?.pace === "fast" && est.scenario === "a1.agent_task" ? "fast" : null;
    // V55 恢复第 3、9 项：律师说话时正在看的那一项；目标篇幅（追问没另定就沿用上一轮的）
    const viewing = est.scenario === "a1.agent_task" ? viewingOf(cx.askDeps(), matterId, p?.viewing, id) : null;
    let lengthTarget = est.scenario === "a1.agent_task" ? lengthTargetOf(p?.length_target) : null;
    // 任务名（第 26 批）：律师点的场景卡名，列表与执行页用它当标题，不再拿拼好的任务说明（“请审查这份买卖合同，我方立场以事项为准；”）当标题。
    // 只存本机快照、不进提示词；固定文字，不含案情
    const title = typeof p?.title === "string" ? p.title.replace(/\s+/g, " ").trim().slice(0, 40) : "";
    // 方法模板（首页业务场景卡；UIUX P0-2 / Demo 融合 §4）：只接受已验签安装的模板，Agent 按模板执行
    let skill: string | undefined;
    if (p && !p.skill && p.method_id) p.skill = cx.learned.hooks.baseOf(id, String(p.method_id)) ?? undefined;
    if (p?.skill !== undefined && p?.skill !== null && p?.skill !== "") {
      if (est.scenario !== "a1.agent_task") throw validation("方法模板只用于 Agent 任务");
      const installed = cx.deps.skills?.ok ? cx.deps.skills.skills.map((x) => x.id) : [];
      if (typeof p.skill !== "string" || !installed.includes(p.skill)) throw validation("方法模板不存在或未安装（请在“方法与模板”页查看可用模板）");
      skill = p.skill;
    }
    // 场景卡指定的主交付物（第 29 批）：同一方法的不同卡交付不同（尽调“清单”与“发现与报告”），须是方法前言 outputs 里的一项
    let primaryOutput: string | undefined;
    if (p?.primary_output !== undefined && p?.primary_output !== null && p?.primary_output !== "") {
      if (!skill) throw validation("主交付物只能和方法模板一起指定");
      const outs = cx.deps.skills?.ok ? (cx.deps.skills.skills.find((x) => x.id === skill)?.outputs ?? []) : [];
      if (typeof p.primary_output !== "string" || !outs.includes(p.primary_output)) throw validation("主交付物须是这个方法列出的交付物之一");
      primaryOutput = p.primary_output;
    }
    // 场景卡字段作为方法参数显式传给 Agent（v9.4 S1 §6.2 第 10 项：原来只拼进任务说明的文字里，真实模型可能读不到）。
    // 只收简单键值：≤ 8 项，键为小写字母与下划线，值为字符串（多选用“、”连接），每项 ≤ 300 字
    let skillArgs: Record<string, string> | undefined;
    if (p?.skill_args !== undefined && p?.skill_args !== null) {
      if (!skill) throw validation("方法参数只能和方法模板一起使用");
      if (typeof p.skill_args !== "object" || Array.isArray(p.skill_args)) throw validation("skill_args 须为对象");
      const entries = Object.entries(p.skill_args as Record<string, unknown>);
      if (entries.length > 8) throw validation("方法参数至多 8 项");
      skillArgs = {};
      for (const [k, v] of entries) {
        if (!/^[a-z][a-z_]{0,31}$/.test(k)) throw validation(`方法参数名不合法：${k}`);
        const val = Array.isArray(v) ? v.map(String).join("、") : typeof v === "string" ? v : null;
        if (val === null) throw validation(`方法参数 ${k} 须为文字`);
        if ([...val].length > 300) throw validation(`方法参数 ${k} 超过 300 字`);
        if (val.trim()) skillArgs[k] = val.trim();
      }
      if (Object.keys(skillArgs).length === 0) skillArgs = undefined;
    }

    // 示例事项不能存审查要点：从范本整理的任务在开始前就拒绝，免得跑完才在最后一步失败（复核 Q5-03）
    if (skill === "review-rules-draft") assertNotSample(cx.db, matter.matter_id, "从范本整理审查要点");
    // 本事项的审查要点（v9.4 第 22 批，C1 #21）：审合同、回稿重审、起草合同的任务缺省按在用的那一版（快照，之后改要点不影响本任务）；
    // review_rules:false 为本次不用。我的写作偏好（C1 #29）：Agent 任务都带上（快照）
    if (p?.review_rules !== undefined && p?.review_rules !== null && typeof p.review_rules !== "boolean") throw validation("review_rules 须为 true / false");
    // 追问在原会话上继续，模型已看过原任务的要点：一律沿用原任务的快照，不能另选（复核 Q4-08）
    if (typeof p?.followup_of === "string" && p.followup_of && p?.review_rules !== undefined && p?.review_rules !== null) throw validation("追问沿用原任务的审查要点，不能另选；要换要点请重新发起任务");
    // 按复核意见修改（偏离 D-223）：律师在任务页勾选复核意见后发起的追问，这一轮不再独立复核、不再自动修改；只能随追问使用
    if (p?.review_apply !== undefined && p?.review_apply !== null && typeof p.review_apply !== "boolean") throw validation("review_apply 须为 true / false");
    if (p?.review_apply === true && !(typeof p?.followup_of === "string" && p.followup_of)) throw validation("按复核意见修改只能在已完成的任务上以追问发起");
    const rulesActive = skill && RULES_SKILLS.includes(skill) && p?.review_rules !== false ? activeRules(cx.db, matter.matter_id) : null;
    if (p?.review_rules === true && !rulesActive) throw validation(skill && RULES_SKILLS.includes(skill) ? "这个事项还没有在用的审查要点" : "这个方法不按审查要点审");
    let rulesSnap: RulesSnapshot | null = rulesActive ? snapshotOf(rulesActive) : null;
    const prefsNow = est.scenario === "a1.agent_task" ? getWritingPrefs(cx.db, id.tenantId, id.userId) : null;
    const prefsSnap = prefsNow && hasPrefs(prefsNow) ? prefsNow : null;
    if (isLibrary({ db: cx.db }, matterId)) throw validation("这是知识库，不是案件：请回到具体事项里发起任务");

    // 追问（集成核查 P1-1）：在本事项、本人发起、已完成的上一次 Agent 运行的会话上继续
    let followup: { followup_of: string; continue_session_id: string; followup_added_document_version_ids?: string[]; resume?: true } | undefined;
    let followupModeRaised: string | null = null;
    if (typeof p?.followup_of === "string" && p.followup_of) {
      if (est.scenario !== "a1.agent_task") throw validation("只有 Agent 任务可以追问");
      const prev = cx.db.get<{ run_id: string; matter_id: string; scenario: string; status: string; created_by: string; input_snapshot: string | null }>(
        `SELECT run_id, matter_id, scenario, status, created_by, input_snapshot FROM runs WHERE run_id = ?`,
        [p.followup_of],
      );
      if (!prev || prev.matter_id !== matterId) throw notFound("上一次任务");
      // 第 78 批“接着做”（断点续跑）：卡住、超时、过期或中途失败的任务，可以在原会话上接着做（会话保留了已读的材料、已做的步骤与工作区里的半成品），
      // 不从头重跑；只有律师明确点了“接着做”（resume: true）才放行，普通追问仍只能接在已完成的任务后面。
      // V55 B2b：起草到一半停下改方向（已取消的）同样接着原会话，助手记得前面读过、写过什么
      const resumable = p?.resume === true && ["failed", "timed_out", "expired", "cancelled"].includes(prev.status);
      if (prev.scenario !== "a1.agent_task" || (p?.resume === true ? !resumable : !["succeeded", "partial"].includes(prev.status))) {
        throw validation(p?.resume === true ? "只有停下的、卡住、超时或中途失败的任务可以接着做" : "只能在已完成的 Agent 任务上追问");
      }
      if (prev.created_by !== id.userId) throw forbidden("只能追问自己发起的任务");
      // 追问在原会话上继续：会话在发起上一轮的那台电脑上（第 74 批 FX4：在另一台电脑上发起的不在这里接着问）
      cx.ownRun(prev, id);
      const started = cx.db.all<{ payload: string }>(`SELECT payload FROM run_events WHERE run_id = ? AND type = 'agent.started' ORDER BY event_id DESC LIMIT 1`, [prev.run_id])[0];
      const sid = started ? parseJson<any>(started.payload, {})?.session_id : null;
      if (typeof sid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(sid)) throw validation("上一次任务没有可继续的对话记录，请新建任务");
      // 追问可以补勾材料（V18 第 43 批续三）：勾选即边界（D-183）之后，漏勾一份不必整单重来。以上一轮的勾选为底，只能补、不能改成不限：
      // 上一轮勾了材料的，追问一份都不带等于把边界放开到本事项全部材料，拒绝；补了哪几份由内核比对得出（不信客户端），随提示词告诉模型
      const prevDocs = docIdsOf(parseJson<any>(prev.input_snapshot, {})?.document_version_ids);
      const nowDocs = docIdsOf(est.input.document_version_ids);
      if (prevDocs.length > 0 && nowDocs.length === 0) throw validation("上一轮勾选了材料，追问不能改成不限材料；要换材料范围请重新发起任务");
      const addedDocs = prevDocs.length > 0 ? nowDocs.filter((d) => !prevDocs.includes(d)) : [];
      followup = { followup_of: prev.run_id, continue_session_id: sid, ...(addedDocs.length > 0 ? { followup_added_document_version_ids: addedDocs } : {}), ...(resumable ? { resume: true as const } : {}) };
      // 接着做：沿用原任务的方法、主交付物与方法参数（律师没另选时）——续跑完照原任务核对有没有交出主交付物
      if (resumable && !skill) {
        const ps = parseJson<any>(prev.input_snapshot, {});
        if (typeof ps?.skill === "string" && cx.deps.skills?.ok && cx.deps.skills.skills.some((x) => x.id === ps.skill)) {
          skill = ps.skill;
          if (typeof ps?.skill_primary_output === "string") primaryOutput = ps.skill_primary_output;
          if (ps?.skill_args && typeof ps.skill_args === "object") skillArgs = ps.skill_args as Record<string, string>;
        }
      }
      if (!lengthTarget && p?.length_target !== null) {
        const prevLen = parseJson<any>(prev.input_snapshot, {})?.length_target;
        if (prevLen?.max) lengthTarget = prevLen;
      }
      // 追问在原会话上继续，模型看到的是原任务那一版要点：沿用原任务的快照（之后改过要点也不换），“要点 n”的核对才对得上
      const prevRules = parseJson<any>(prev.input_snapshot, {})?.review_rules;
      rulesSnap = !prevRules || typeof prevRules !== "object" ? null : (prevRules as RulesSnapshot);
      // 档位沿用上一轮（复核 B3-B09）：律师选过“问答（只读）”，追问不能静默变成可写；要提高档位须明确选择（mode_raise_confirmed）并留痕
      const prevMode = runModeOf(prev.input_snapshot);
      if (p?.mode === undefined) {
        // 沿用上一轮档位，但不高于事项策略当前的上限（复核 C-B02：策略在两轮之间收紧时取更严者）
        const pol = cx.deps.matterPolicy?.(matterId);
        const inherited = pol && cx.MODE_RANK[prevMode]! > cx.MODE_RANK[pol.maxMode]! ? pol.maxMode : prevMode;
        runOptions = { mode: inherited, plan_first: false, preauthorized: [] };
      } else if (cx.MODE_RANK[String(p.mode)]! > cx.MODE_RANK[prevMode]!) {
        if (p?.mode_raise_confirmed !== true) {
          throw validation(`追问默认沿用上一轮的档位（${prevMode}）；要提高到 ${p.mode} 请在追问框旁明确选择`, { previous_mode: prevMode, requested_mode: p.mode });
        }
        followupModeRaised = `${prevMode}->${p.mode}`;
      }
    }

    // 第 66 批（V40）：这次任务用哪个模型——界面带的 model（首页选择器）→ 律师在首页记住的 → 云端目录的任务缺省；
    // 追问 / 修改轮沿用上一轮任务记录里的模型（同一会话中途不换）。按云端目录核：在目录中、可用、入口含 task、能力含 tool_use；
    // 自带密钥 / 私有端点只认内置两项。不合格的明确拒绝（不静默改用别的模型）
    if (p?.model !== undefined && p?.model !== null && p?.model !== "" && typeof p.model !== "string") throw validation("model 须为模型编号（如 legal/k3）", { field: "model" });
    const askedModel = typeof p?.model === "string" && p.model ? p.model : null;
    const usesModel = est.scenario === "a1.agent_task" || est.scenario === "s1.contract_review" || askedModel !== null;
    let runModel: string | null = null;
    if (usesModel) {
      // 第 75 批（复评 #17）：从没取到过本所的模型目录时先取一次（与进行中的那次合并）；仍取不到，下面 check() 一律不通过（unverified），
      // 如实拒绝——不拿内置的 K3 顶上（“未经验证的默认模型回退”）
      if (cx.catalog.unverified()) await cx.catalog.ensureVerified("start_unverified");
      const taskDefault = cx.catalog.defaultFor("task");
      let chosen: string;
      if (followup) {
        const prevModel = cx.db.get<{ model: string | null }>(`SELECT model FROM runs WHERE run_id = ?`, [followup.followup_of])?.model || "legal/k3";
        if (askedModel && askedModel !== prevModel) throw validation(`追问在原对话上继续，沿用上一轮的模型（${cx.modelLabel(prevModel)}），不能中途换；要换模型请重新发起任务`, { field: "model", previous_model: prevModel });
        chosen = prevModel;
      } else {
        const saved = askedModel ? null : selectedModelOf(cx.db, id.tenantId, id.userId, "task");
        chosen = askedModel ?? (saved && cx.catalog.check(saved, "task").ok ? saved : taskDefault);
      }
      runModel = chosen;
      const c = cx.catalog.check(chosen, "task");
      if (!c.ok && c.reason === "unverified") {
        const pb = cx.catalog.problem();
        throw validation(catalogProblemText(pb?.code ?? "catalog_unverified", null, { unverified: true }), { field: "model", reason: "unverified", model: chosen, model_unavailable: true, catalog_unverified: true });
      }
      if (!c.ok) {
        void cx.catalog.refresh("start_rejected", { minIntervalMs: 30_000 });
        throw validation(
          followup
            ? `上一轮用的模型（${cx.modelLabel(chosen)}）现在不能用：${c.message}。追问须沿用同一模型：请重新发起任务并选别的模型`
            : `所选模型（${cx.modelLabel(chosen)}）不能用于这次任务：${c.message}。${chosen === taskDefault ? "请稍后再试或联系律所管理员" : `请换成${cx.modelLabel(taskDefault)}`}`,
          { field: "model", reason: c.reason, model: chosen, model_unavailable: true, default_model: taskDefault },
        );
      }
      if (matter.model_endpoint !== "standard" && !BUILTIN_MODEL_IDS.includes(chosen)) {
        throw validation(`${catalogReasonText("byok_builtin_only", "task")}：所选模型（${cx.modelLabel(chosen)}）只在中软标准端点可用，请换成 K3`, { field: "model", reason: "byok_builtin_only", model: chosen });
      }
    }

    // 开放任务离不开模型：发起时按当前事项状态再核一次（复核 C-B13：估价之后依据可能变了，界面的禁用也可能被绕过）。
    // 放在请求参数校验（档位、预授权、模板、追问）之后：参数错先报参数错
    if (est.scenario === "a1.agent_task") {
      const br = cx.modelBlockReason(matter);
      if (br) throw validation(`${br}。开放任务离不开模型：补齐后才能发起`, { start_blocked: true, block_kind: cx.modelBlockKind(matter), ...(br === NOTICE_RECONFIRM_REASON || br === NEEDS_REF_REASON ? { reconfirm: true, ...(br === NEEDS_REF_REASON ? { needs_ref: true } : {}) } : {}) });
    }
    // 同一事项同时只运行一个 Agent 任务（宿主按事项划定执行域取消与路由，审查 S3-16）：发起前如实拒绝，不受理后再失败。
    // 放在幂等重放与参数、追问条件校验之后：更具体的原因先报
    // L3a 事项：疑似未替换的姓名核对完才能发起（估价之后材料或名单可能变了，界面的禁用也可能被绕过）
    if ((est.scenario === "a1.agent_task" || est.scenario === "s1.contract_review") && cx.tokens && dataLevelOf(matter.confidentiality, matter.consent_status) === "L3a") {
      // 方法参数也会发给模型（v9.4 复核 Q1-08）：一并核对，不假设前端已把它们拼进任务说明
      const s = summarizeSend(cx.db, cx.tokens, matterId, (est.input.document_version_ids as string[] | undefined) ?? [], String(p?.goal ?? est.input.goal ?? ""), true, { fullScan: true, extraTexts: [String(matter.stance ?? ""), String(matter.jurisdiction ?? ""), ...Object.values(skillArgs ?? {})] }).summary;
      if (s.suspects.unreviewed > 0) throw validation(`这是敏感事项：还有 ${s.suspects.unreviewed} 处像姓名的文字没有核对，核对完才能开始`, { start_blocked: true, block_kind: "suspects" });
    }
    if (est.scenario === "a1.agent_task") {
      const busy = liveAgentRunOf(cx.db, matterId, cx.keyctx.device.deviceId);
      if (busy) throw new DomainError("conflict", `这个事项里还有一个任务在进行${busy.goal ? `（“${busy.goal}”）` : ""}。请等它完成，或在它的执行页取消后再开始`, 409, { run_id: busy.run_id });
    }

    // V55 B3/C3：这次用哪些写法、要点、本案指示与哪个自己的方法。追问沿用上一轮的（引擎已有上下文），只带上一轮之后新定的本案指示
    const learnedSnap = est.scenario !== "a1.agent_task" ? null : cx.learnedForRun(p, id, matter, skill ?? null, followup?.followup_of ?? null);

    const runId = newId("run");
    // 第 75 批（V49）：任务行与使用统计 task.started 同一事务（示例事项、幂等键 sample- 开头的不记；节点设备上下文为空不记）
    cx.db.tx(() => {
      cx.db.run(
        `INSERT INTO runs (run_id, tenant_id, matter_id, scenario, workflow_version, status, idempotency_key,
                           input_snapshot, budget_points, points_reserved, estimate_id, created_by, model)
         VALUES (?,?,?,?,'v5.0.0-g0','queued',?,?,?,?,?,?,?)`,
        [
          runId,
          id.tenantId,
          matterId,
          est.scenario,
          String(p.idempotency_key),
          JSON.stringify({ ...est.input, estimate_id: est.estimate_id, goal: p?.goal, ...(title ? { title } : {}), topic_hint: p?.topic_hint ?? est.input.topic_hint, ...(runOptions ? { run_options: runOptions } : {}), ...(pace ? { pace } : {}), ...(viewing ? { viewing } : {}), ...(lengthTarget ? { length_target: lengthTarget } : {}), ...(skill ? { skill, ...skillSnapshot(cx.deps.skills, skill, primaryOutput) } : {}), ...(skillArgs ? { skill_args: skillArgs } : {}), ...(rulesSnap ? { review_rules: rulesSnap } : {}), ...(prefsSnap ? { writing_prefs: prefsSnap } : {}), ...(learnedSnap ? { learned: learnedSnap } : {}), ...(followup ?? {}), ...(followup && p?.review_apply === true ? { review_apply: true } : {}) }),
          Math.min(est.points, budgetCap),
          Math.min(est.points, budgetCap),
          est.estimate_id,
          id.userId,
          runModel,
        ],
      );
      noteTaskStarted(cx.db, cx.deps.activity, runId);
      if (learnedSnap) cx.learned.hooks.onStarted(id, runId, matterId, learnedSnap);
    });
    cx.queue.enqueue(runId);
    if (followupModeRaised) audit(cx.db, id, "run.followup_mode_raised", "run", runId, sha256Hex(followupModeRaised), cx.keyctx);
    return { run_id: runId, status: "queued", points_reserved: Math.min(est.points, budgetCap), ...(runModel ? { model: runModel, model_label: cx.modelLabel(runModel) } : {}) };
  },
  "runs.get": (p, id) => {
    const run = requireRunAccess(cx.db, String(p?.run_id ?? ""), id);
    const artifacts = cx.db
      .all<Record<string, unknown>>(
        `SELECT artifact_version_id, kind, version, audience, status, filename, sha256, created_at, storage_uri, lineage
           FROM artifact_versions WHERE run_id = ? ORDER BY created_at`,
        [run.run_id],
      )
      .map(({ storage_uri, ...r }) => ({ ...r, title: cx.artifactTitle(String(r.artifact_version_id), String(r.filename), String(storage_uri)), ...artifactLength(cx.pageDeps(id), String(r.artifact_version_id)) }));
    const artifactsOut = withFileVersions(cx.db, run.matter_id, artifacts as any[]).map(({ lineage: _l, ...r }) => r);
    // 在途出站（闸门已预写、尚未补全的去向记录）：执行位置徽标据此显示“模型推理中/联网检索中”，不靠推断（复核 S5-A04）
    const open = cx.db.all<{ destination_kind: string; n: number }>(
      `SELECT destination_kind, COUNT(*) AS n FROM egress_records WHERE run_id = ? AND completed = 0 AND outcome = 'sent' GROUP BY destination_kind`,
      [run.run_id],
    );
    const inflight = { model: 0, search: 0, fetch: 0 };
    for (const o of open) {
      if (o.destination_kind === "search_service") inflight.search += o.n;
      else if (o.destination_kind === "public_web") inflight.fetch += o.n;
      else inflight.model += o.n;
    }
    // 结果不明的副作用调用（对账中/失败后）：界面逐项让律师确认“已完成 / 未完成”（runs.reconcile），再“重新运行”（runs.retry）
    const unresolved_operations =
      run.status === "reconciling" || run.status === "failed"
        ? cx.db.all(`SELECT tool_operation_id, tool, operation, status, created_at FROM tool_operations WHERE run_id = ? AND status IN ('pending','unknown') ORDER BY created_at`, [run.run_id])
        : [];
    // 排队原因（V18 第 43 批）：排队中的任务如果是被“等你确认或回答”的任务占住了名额，界面要明说，不能只写“排队中”
    // ——助手会话在等律师期间仍开着、占着内存名额，律师回应之前后面的 AI 任务开始不了。只给数量，不含其他任务的内容
    const waiting_ahead =
      run.status === "queued"
        ? (cx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE tenant_id = ? AND status IN ('waiting_approval','waiting_input') AND run_id <> ?`, [run.tenant_id, run.run_id])?.n ?? 0)
        : 0;
    // is_mine：追问只对发起人显示（复核 B3-B13；内核同样只接受发起人追问）
    // 第 66 批：这次任务用的模型（runs.model；旧任务为空）与显示名，执行页可显示“由 K3 完成”
    // 第 74 批 FX4：同事电脑上发起的任务（只读：界面收起取消、重新运行、回答、批准、对账、追问，写明在谁的电脑上）
    const foreign = !runIsLocal(cx.db, run.run_id, cx.keyctx.device.deviceId);
    const foreignOut = foreign ? { foreign: true, by_name: run.created_by === id.userId ? null : cx.personNameOf(run.created_by, id.tenantId), on_my_other_device: run.created_by === id.userId } : { foreign: false };
    const refund = refundOf(cx.db, id.tenantId, run.run_id, runAttemptNo(cx.db, run.run_id));
    return { run: { ...runOut(run), ...foreignOut, ...(refund ? { refund } : {}), is_mine: run.created_by === id.userId, usage_display: chargedDisplay(Number(run.points_charged) || 0, Number(run.budget_points) || 0), model: run.model ?? null, model_label: run.model ? cx.modelLabel(String(run.model)) : null }, artifacts: artifactsOut, inflight, unresolved_operations, waiting_ahead };
  },
  "runs.events": (p, id) => {
    const run = requireRunAccess(cx.db, String(p?.run_id ?? ""), id);
    const cursor = Number(p?.cursor ?? 0);
    const limit = Math.min(Number(p?.limit ?? 100), 500);
    // 第 74 批 FX4：同事电脑上发起的任务，过程以发起电脑写的事件为准——这台电脑自己写进去的（修前误执行留下的，本机账本有签名见证）不显示
    const foreign = !runIsLocal(cx.db, run.run_id, cx.keyctx.device.deviceId);
    const rows = cx.db.all(
      `SELECT event_id, seq, type, payload, created_at FROM run_events re
        WHERE run_id = ? AND event_id > ?${foreign ? ` AND NOT EXISTS (SELECT 1 FROM signed_events s WHERE s.kind = 'run_event' AND s.ref_id = CAST(re.event_id AS TEXT))` : ""} ORDER BY event_id LIMIT ?`,
      [run.run_id, Number.isFinite(cursor) ? cursor : 0, limit],
    );
    // 说理参考的正文只在本机的表里（材料移除后就没有了），读的时候带上
    const events = rows.map((e: any) => ({ ...e, payload: { ...parseJson(e.payload, {}), ...(e.type === BRIEF_EVENT ? { text: briefText(cx.db, run.run_id) } : {}) } }));
    const nextCursor = events.length > 0 ? (events.at(-1) as any).event_id : cursor;
    return { events, next_cursor: nextCursor, run_status: run.status };
  },
  /**
   * 转到所内节点执行（§5.1：律师电脑离线时由节点继续执行已转交的任务；仅限已授权事项）。
   * 入队即校验（硬门禁第一处）：node_allowed=1 且非 strict——未授权/strict/伦理墙事项零字节到节点。
   */
  "runs.node_enqueue": (p, id) => {
    cx.assertNotExitMode("转交节点");
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id, { action: "add" });
    const scenario = String(p?.scenario ?? "");
    if (!SCENARIOS.has(scenario)) throw validation(`scenario 须为 ${[...SCENARIOS].join(" / ")}`);
    if (dataLevelOf(matter.confidentiality, matter.consent_status) === "L3b") throw forbidden("当事人限制（L3b）的事项不得转交节点（只在成员电脑上运行）");
    if (matter.node_allowed !== 1) throw forbidden("该事项未授权节点执行：请先由事项负责人 matters.node_authorize");
    const idem = String(p?.idempotency_key ?? "");
    assertIdempotencyKey(idem);
    // 幂等：task_id 由 (tenant, idempotency_key) 确定性派生——同键同内容返回原任务
    const taskId = `nt_${sha256Hex(`${id.tenantId}|${idem}`).slice(0, 24)}`;
    const existing = cx.db.get<any>(`SELECT task_id, status FROM node_tasks WHERE task_id = ? AND tenant_id = ?`, [taskId, id.tenantId]);
    if (existing) return { task_id: existing.task_id, status: existing.status, idempotent_replay: true };
    const input = { scenario, ...(p?.input ?? {}) };
    // 第 75 批（V49）：节点上代跑的任务由发起成员的电脑在入队时记 task.started（节点设备自己不记），与登记同一事务
    cx.db.tx(() => {
      cx.db.run(`INSERT INTO node_tasks (task_id, tenant_id, matter_id, scenario, input_json, status, created_by) VALUES (?,?,?,?,?,'queued',?)`, [
        taskId,
        id.tenantId,
        matter.matter_id,
        scenario,
        JSON.stringify(input),
        id.userId,
      ]);
      noteNodeTaskStarted(cx.db, cx.deps.activity, taskId, matter.matter_id, id.userId, idem);
    });
    audit(cx.db, id, "run.node_enqueue", "matter", matter.matter_id, scenario, cx.keyctx);
    // 同步收敛窗口收窄：配置了共享目录时内联导出一次（幂等；失败不阻断转交）
    let inlineExported = false;
    if (cx.config.syncShareDir) {
      try {
        syncExport(cx.syncDepsOf(id), { shareDir: cx.config.syncShareDir, matterId: matter.matter_id });
        inlineExported = true;
      } catch (e) {
        slog.event("KERNEL_NODE_ENQUEUE_EXPORT_FAILED", errFields(e));
      }
    }
    return {
      task_id: taskId,
      status: "queued",
      inline_sync_exported: inlineExported,
      note: "已转交节点执行（节点服务环拾取后走同一内核链路，结果经同步回来）；执行前节点侧将再校验授权（授权撤销则拒跑）",
    };
  },
  "node_tasks.list": (p, id) => {
    const matterId = String(p?.matter_id ?? "");
    if (matterId) requireMatterAccess(cx.db, matterId, id);
    // 执行状态经 runs 行收敛：节点侧 start 的 idempotency_key 形如 node-task-<task_id>-att<N>
    // （node_tasks 登记行插入同步不回写 run_id——任务级状态双向收敛在 G1）
    const sql = `SELECT nt.task_id, nt.matter_id, nt.scenario, nt.status, nt.run_id, nt.error, nt.attempt_count, nt.created_at, nt.started_at, nt.ended_at,
                        r.run_id AS exec_run_id, r.status AS run_status
                   FROM node_tasks nt
                   LEFT JOIN runs r ON r.idempotency_key LIKE 'node-task-' || nt.task_id || '-att%'
                  ORDER BY nt.created_at DESC`;
    const rows = matterId
      ? cx.db.all(
          `SELECT nt.task_id, nt.matter_id, nt.scenario, nt.status, nt.run_id, nt.error, nt.attempt_count, nt.created_at, nt.started_at, nt.ended_at,
                  r.run_id AS exec_run_id, r.status AS run_status
             FROM node_tasks nt
             LEFT JOIN runs r ON r.idempotency_key LIKE 'node-task-' || nt.task_id || '-att%'
            WHERE nt.matter_id = ? ORDER BY nt.created_at DESC LIMIT 100`,
          [matterId],
        )
      : cx.db.all(
          `SELECT nt.task_id, nt.matter_id, nt.scenario, nt.status, nt.run_id, nt.error, nt.attempt_count, nt.created_at, nt.started_at, nt.ended_at,
                  r.run_id AS exec_run_id, r.status AS run_status
             FROM node_tasks nt
             LEFT JOIN runs r ON r.idempotency_key LIKE 'node-task-' || nt.task_id || '-att%'
            WHERE nt.tenant_id = ? ORDER BY nt.created_at DESC LIMIT 100`,
          [id.tenantId],
        );
    void sql;
    return { tasks: rows };
  },
  // ─── 定时与批量任务登记（§5.1：期限提醒/事项周报/法规观察；只限授权事项） ───
  "jobs.create": (p, id) => {
    const kind = String(p?.kind ?? "");
    if (!["deadline_reminder", "matter_weekly_report", "lawdb_watch"].includes(kind)) throw validation("kind 须为 deadline_reminder/matter_weekly_report/lawdb_watch");
    const matterId = p?.matter_id ? String(p.matter_id) : null;
    if (matterId) {
      const matter = requireMatterAccess(cx.db, matterId, id);
      cx.requireMatterWriter(cx.db, matter.matter_id, id);
      cx.requireMatterOwner(cx.db, matter.matter_id, id);
      if (dataLevelOf(matter.confidentiality, matter.consent_status) === "L3b") throw forbidden("当事人限制（L3b）的事项不得配置节点定时任务");
      if (matter.node_allowed !== 1) throw forbidden("该事项未授权节点执行：定时与批量只限授权事项（§5.1）");
    }
    const interval = Number(p?.interval_seconds ?? p?.cron_expr ?? 86_400);
    if (!Number.isInteger(interval) || interval < 60) throw validation("interval_seconds 须为 ≥60 的整数（v0 以间隔秒替代 cron 表达式，cron 解析 G1）");
    const jobId = `job_${newId("run").slice(4)}`;
    cx.db.run(`INSERT INTO scheduled_jobs (job_id, tenant_id, kind, matter_id, cron_expr, params_json, enabled, created_by) VALUES (?,?,?,?,?,?,1,?)`, [
      jobId,
      id.tenantId,
      kind,
      matterId,
      String(interval),
      JSON.stringify(p?.params ?? {}),
      id.userId,
    ]);
    audit(cx.db, id, "job.create", matterId ? "matter" : "tenant", matterId ?? id.tenantId, kind, cx.keyctx);
    return { job_id: jobId, kind, interval_seconds: interval, note: "已登记（由节点服务环按租约执行；产物为草稿事件/成果，IM 通知投递属阶段 6）" };
  },
  "jobs.list": (_p, id) => {
    const rows = cx.db.all(`SELECT job_id, kind, matter_id, cron_expr, enabled, last_run_at, last_result, created_at FROM scheduled_jobs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`, [id.tenantId]);
    return { jobs: rows };
  },
  /**
   * 人工对账（v9 第 04 篇 §8“副作用结果不明进入人工对账，不盲目重发”；阶段 1 审查 R-07）：
   * 律师逐项确认结果不明（pending/unknown）的副作用工具调用“已生效 / 未生效”。已生效 → 记为 succeeded（重放时不再执行）；
   * 未生效 → 记为 failed（重试时可再次执行）。全部对账完毕后，任务由 reconciling 经 CAS 迁到 failed（可经 runs.retry 重新排队），
   * 已生效的调用在重试中按幂等键直接返回——不重复产生副作用。
   */
  "runs.reconcile": (p, id) => {
    const runId = String(p?.run_id ?? "");
    cx.ownRun(requireRunAccess(cx.db, runId, id), id);
    cx.requireMatterWriter(cx.db, cx.db.get(`SELECT matter_id FROM runs WHERE run_id = ?`, [runId]).matter_id, id, { allowClosed: true });
    const opId = String(p?.tool_operation_id ?? "");
    const resolution = String(p?.resolution ?? "");
    if (resolution !== "applied" && resolution !== "not_applied") throw validation("resolution 须为 applied 或 not_applied");
    // 只在没有尝试执行时对账：执行中的 pending 可能是正在进行的合法调用，人工结论会与真实结果打架
    const before = (cx.db.get(`SELECT status FROM runs WHERE run_id = ?`, [runId]) as any).status as string;
    if (before !== "reconciling" && !TERMINAL_RUN_STATUSES.includes(before as RunStatus)) {
      throw new DomainError("conflict", `任务当前为 ${before}，执行中不能人工对账（待其进入 reconciling 或终态）`, 409);
    }
    // 调用结论与任务迁移同一事务（reconciling → failed 用 CAS）
    return cx.db.tx(() => {
      const op = cx.db.get<{ status: string; tool: string }>(`SELECT status, tool FROM tool_operations WHERE tool_operation_id = ? AND run_id = ?`, [opId, runId]);
      if (!op) throw new DomainError("not_found", "工具调用记录不存在", 404);
      // 复审 R-07：执行尚未返回的调用不能人工对账（人工结论会与真实结果打架）
      if (isToolOperationInFlight(opId)) throw new DomainError("conflict", "该调用仍在执行中，待其返回或被中止后再对账", 409);
      if (op.status !== "pending" && op.status !== "unknown") throw new DomainError("conflict", `该调用状态为 ${op.status}，无需对账`, 409);
      cx.db.run(`UPDATE tool_operations SET status = ?, completed_at = ? WHERE tool_operation_id = ? AND status IN ('pending','unknown')`, [
        resolution === "applied" ? "succeeded" : "failed",
        new Date().toISOString(),
        opId,
      ]);
      audit(cx.db, id, "tool_operation.reconciled", "run", runId, `${op.tool}:${resolution}`, cx.keyctx);
      const remaining = cx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM tool_operations WHERE run_id = ? AND status IN ('pending','unknown')`, [runId])!.n;
      let runStatus = (cx.db.get(`SELECT status FROM runs WHERE run_id = ?`, [runId]) as any).status as string;
      if (remaining === 0 && runStatus === "reconciling") {
        const r = cx.db.run(
          `UPDATE runs SET status = 'failed', status_version = status_version + 1, updated_at = ?, points_reserved = 0, terminal_reason = ? WHERE run_id = ? AND status = 'reconciling'`,
          [new Date().toISOString(), "人工对账完成：已生效的调用重试时按幂等键返回存档结果，不重复执行；可经 runs.retry 重新排队", runId],
        );
        if (r.changes > 0) {
          runStatus = "failed";
          // 第 75 批（V49）：对账迁出 reconciling 进入终态——使用统计 task.finished 与迁移同一事务
          noteTaskFinished(cx.db, cx.deps.activity, runId, "failed");
          markRunSourcesQuarantined(cx.db, runId);
        }
      }
      return { run_id: runId, tool_operation_id: opId, resolution, remaining_unresolved: remaining, run_status: runStatus };
    });
  },
  /**
   * 重试失败的任务（状态机 failed → queued；新尝试取得新纪元，旧尝试令牌随之失效）。
   * 只允许 failed（含人工对账完成后的 failed）；仍有结果不明的副作用调用时拒绝——先对账（runs.reconcile）。
   */
  "runs.retry": (p, id) => {
    cx.assertNotExitMode("重新发起任务");
    const runId = String(p?.run_id ?? "");
    cx.ownRun(requireRunAccess(cx.db, runId, id), id);
    cx.requireMatterWriter(cx.db, cx.db.get(`SELECT matter_id FROM runs WHERE run_id = ?`, [runId]).matter_id, id);
    const unresolved = cx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM tool_operations WHERE run_id = ? AND status IN ('pending','unknown')`, [runId])!.n;
    if (unresolved > 0) throw new DomainError("conflict", `仍有 ${unresolved} 个副作用调用结果不明，须先人工对账（runs.reconcile）`, 409);
    const expected = Number(p?.expected_version);
    if (!Number.isInteger(expected)) throw validation("需要 expected_version（乐观并发）");
    // 同一事项同时只运行一个 Agent 任务（复核 B4-B12）：重试与发起同一口径——事项里另有进行中的任务即如实拒绝并给出那个任务，
    // 不先改回排队、再在宿主失败
    const retried = cx.db.get<{ matter_id: string; scenario: string }>(`SELECT matter_id, scenario FROM runs WHERE run_id = ?`, [runId]);
    if (retried?.scenario === "a1.agent_task") {
      const busy = liveAgentRunOf(cx.db, retried.matter_id, cx.keyctx.device.deviceId);
      if (busy && busy.run_id !== runId) {
        throw new DomainError("conflict", `这个事项里还有一个任务在进行${busy.goal ? `（“${busy.goal}”）` : ""}。请等它完成，或在它的执行页取消后再重新运行`, 409, { run_id: busy.run_id });
      }
    }
    const r = cx.db.run(
      `UPDATE runs SET status = 'queued', status_version = status_version + 1, updated_at = ?, terminal_reason = NULL, points_reserved = budget_points WHERE run_id = ? AND status = 'failed' AND status_version = ?`,
      [new Date().toISOString(), runId, expected],
    );
    if (r.changes === 0) {
      const cur = cx.db.get(`SELECT status, status_version FROM runs WHERE run_id = ?`, [runId]) as any;
      throw new DomainError("conflict", `只有失败的任务可以重试（当前 ${cur?.status} v${cur?.status_version}）`, 409);
    }
    audit(cx.db, id, "run.retry", "run", runId, undefined, cx.keyctx);
    cx.queue.enqueue(runId);
    return { run_id: runId, status: "queued" };
  },
  "runs.cancel": (p, id) => {      const runId = String(p?.run_id ?? "");
    cx.ownRun(requireRunAccess(cx.db, runId, id), id);
    cx.requireMatterWriter(cx.db, cx.db.get(`SELECT matter_id FROM runs WHERE run_id = ?`, [runId]).matter_id, id, { allowClosed: true });
    const expected = Number(p?.expected_version);
    if (!Number.isInteger(expected)) throw validation("需要 expected_version（乐观并发）");
    // 乐观并发：版本不符即拒绝，不静默覆盖（§4.4）
    // 第 75 批（V49）：取消生效时使用统计 task.finished（cancelled）与迁移同一事务
    const r = cx.db.tx(() => {
      const u = cx.db.run(
        `UPDATE runs SET status = 'cancelled', cancel_reason = ?, status_version = status_version + 1, updated_at = ?
          WHERE run_id = ? AND status_version = ? AND status NOT IN ('succeeded','partial','failed','cancelled','expired','timed_out','reconciling')`,
        [String(p?.reason ?? "用户取消"), new Date().toISOString(), runId, expected],
      );
      if (u.changes > 0) {
        noteTaskFinished(cx.db, cx.deps.activity, runId, "cancelled");
        // 第 76 批 R4-07：取消前已登记的成果，所用材料已被移除或隔离的补标待处置
        markRunSourcesQuarantined(cx.db, runId);
      }
      return u;
    });
    if (r.changes === 0) {
      const cur = cx.db.get(`SELECT status, status_version FROM runs WHERE run_id = ?`, [runId]) as any;
      if (cur?.status === "reconciling") {
        throw new DomainError("conflict", "任务在人工对账中：须先对结果不明的调用逐项确认（runs.reconcile），不能直接取消", 409);
      }
      throw new DomainError("conflict", `版本或状态已变化（当前 ${cur?.status} v${cur?.status_version}），请刷新后重试`, 409);
    }
    // 急停：立即撤销任务令牌（工具端点与模型代理即刻拒绝），Agent 宿主由协作式取消传播杀进程
    cx.revokeRun?.(runId);
    return { run_id: runId, status: "cancelled", note: "已立即生效：任务令牌已撤销，工具端点与模型代理即刻拒绝；已发生的动作在事件中可见" };
  },
  "approvals.verify": (p, id) => {
    const ap = cx.db.get<any>(`SELECT * FROM approvals WHERE approval_id = ?`, [String(p?.approval_id ?? "")]);
    if (!ap) throw notFound("批准记录");
    const art = cx.db.get<any>(`SELECT * FROM artifact_versions WHERE artifact_version_id = ?`, [ap.artifact_version_id]);
    if (!art) throw notFound("成果");
    requireMatterAccess(cx.db, art.matter_id, id);
    if (ap.decision !== "approved" || typeof ap.signed_payload !== "string") {
      return { approval_id: ap.approval_id, overall: "invalid", reason: "非设备签名签发（批准记录形态，无签名可验）" };
    }
    // 重算成果字节 hash（内容被改即不符）
    let artifactHashMatch = false;
    try {
      artifactHashMatch = sha256Hex(cx.blobs.read(String(art.storage_uri))) === ap.artifact_sha256;
    } catch {
      artifactHashMatch = false;
    }
    const device = cx.db.get<any>(`SELECT cert_json, status, revoked_at FROM devices WHERE device_id = ?`, [ap.signer_device_id]);
    // 第 66 批（V40，D-292）：本机是个人账号自动登记的电脑时，本机审批的证书链按账号设备签发钥核（只对 issuer = account_ca 的证书）
    const firmRow = cx.db.get<{ root_public_key_pem: string; account_ca_public_key_pem: string | null }>(`SELECT root_public_key_pem, account_ca_public_key_pem FROM firm_identity WHERE tenant_id = ?`, [art.tenant_id]);
    let cert: DeviceCertificate | null = null;
    try {
      cert = device ? (JSON.parse(device.cert_json) as DeviceCertificate) : null;
    } catch {
      cert = null;
    }
    // 当前证书验不过时再试同一设备编号的留档证书（换新密钥到恢复之间签出的审批，复核 B4-A11）；证明包给出实际验签通过的那张
    const signerCert = cert && verifyBytes(cert.signPublicKeyPem, new TextEncoder().encode(ap.signed_payload), ap.signature)
      ? cert
      : (certVerifying(
          cx.db,
          ap.signer_device_id,
          null,
          firmRow?.root_public_key_pem ?? null,
          new TextEncoder().encode(ap.signed_payload),
          ap.signature,
          // 审批的见证行序号（复核 B4-R10：留档证书只对不晚于其上界的见证有效）
          cx.db.get<{ seq: number }>(`SELECT seq FROM signed_events WHERE kind = 'approval' AND ref_id = ?`, [ap.approval_id])?.seq ?? null,
          firmRow?.account_ca_public_key_pem ?? null,
        ) ?? cert);
    const signatureValid = signerCert ? verifyBytes(signerCert.signPublicKeyPem, new TextEncoder().encode(ap.signed_payload), ap.signature) : false;
    // V55 G0⑧：别的电脑签的审批，还须是进过设备目录的设备；本机自己签的照旧（账号签发钥登记的电脑不进目录的在用行）
    const signerListed = !!signerCert && (signerCert.deviceId === cx.keyctx.device.deviceId || certInDirectory(cx.db, art.tenant_id, signerCert));
    const certChainValid = signerCert && firmRow && signerListed ? verifyCertSignature(signerCert, firmRow.root_public_key_pem, firmRow.account_ca_public_key_pem ?? null) : false;
    const signedAt = parseJson<any>(ap.signed_payload, {})?.signed_at ?? ap.created_at;
    let signerStatus: string = "unknown";
    if (device) {
      if (device.status !== "revoked") signerStatus = "active";
      else signerStatus = Date.parse(device.revoked_at) <= Date.parse(signedAt) ? "revoked_before_signing" : "revoked_after_signing";
    }
    const latest = { v: latestVersionOf(cx.db, art) }; // 同一份文件的最新版（v9.4 第 25 批：原来按种类，别的任务的同类成果会把它算成旧版）
    const bindingStillCurrent = art.version === latest.v && art.sha256 === ap.artifact_sha256;
    // IM 确认（节点见证）附加校验：受众必须在 internal/client（法院版/对方版必须设备签名）
    const isImWitnessed = ap.assurance_level === "im_witnessed";
    const imAudienceOk = !isImWitnessed || ["internal", "client"].includes(String(ap.audience ?? ""));
    const overall = artifactHashMatch && signatureValid && certChainValid && signerStatus !== "revoked_before_signing" && bindingStillCurrent && imAudienceOk ? "valid" : "invalid";
    return {
      approval_id: ap.approval_id,
      overall,
      assurance_level: ap.assurance_level,
      artifact_hash_match: artifactHashMatch,
      signature_valid: signatureValid,
      cert_chain_valid: certChainValid,
      signer_status: signerStatus,
      binding_still_current: bindingStillCurrent,
      ...(isImWitnessed
        ? {
            assurance_note:
              "IM 确认（节点见证）：节点服务密钥签名记录「谁在何时确认了哪个文件 hash」，保证等级低于设备签名；仅适用于 internal/client 受众与已授权节点事项；法院版/对方版必须设备签名（§6.3）",
            im_audience_ok: imAudienceOk,
          }
        : {}),
      // 证明包：第三方可不依赖本数据库离线验签（signed_payload + signature + 设备证书 + 律所根公钥）
      proof: {
        signed_payload: ap.signed_payload,
        signature: ap.signature,
        cert_json: signerCert ? JSON.stringify(signerCert) : (device?.cert_json ?? null),
        root_public_key_pem: firmRow?.root_public_key_pem ?? null,
      },
    };
  },
  // 首页“等你处理 / 继续工作”（UIUX 增量评审 H-1）：本人能看到的事项里最近的任务（只给目标前 24 字与状态，不含正文）
  // ─── 上手清单（第 46 批，主文 §5-5）：按“自己建的事项 / 自己导入的材料 / 自己发起的任务 / 这些任务的成果”判断四步做没做；示例事项不算 ───
  "guide.progress": (_p, id) => {
    // 第 73 批：第 1 步“建事项”按“我在其中、未删除的事项”算（含同事把我加进的团队共享事项——他已有事项可办）；
    // created_matters = 其中我自己建的，shared_matters = 同事建、把我加进来的
    const own = cx.db.all<{ matter_id: string; created_by: string }>(
      `SELECT m.matter_id, m.created_by FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
        WHERE m.tenant_id = ? AND m.lifecycle <> 'purged'
          AND m.matter_id NOT IN (SELECT matter_id FROM sample_matters WHERE removed_at IS NULL)
        ORDER BY m.created_at DESC`,
      [id.userId, id.tenantId],
    );
    const createdByMe = own.filter((m) => m.created_by === id.userId).length;
    const notSample = `matter_id NOT IN (SELECT matter_id FROM sample_matters WHERE removed_at IS NULL)`;
    const docs = cx.db.get<{ n: number; matter_id: string | null }>(
      `SELECT COUNT(*) AS n, MAX(matter_id) AS matter_id FROM document_versions WHERE tenant_id = ? AND uploaded_by = ? AND ${notSample}`,
      [id.tenantId, id.userId],
    );
    const runs = cx.db.all<{ run_id: string; matter_id: string }>(
      `SELECT run_id, matter_id FROM runs WHERE tenant_id = ? AND created_by = ? AND ${notSample} ORDER BY created_at DESC LIMIT 1`,
      [id.tenantId, id.userId],
    );
    const runCount = cx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE tenant_id = ? AND created_by = ? AND ${notSample}`, [id.tenantId, id.userId])?.n ?? 0;
    const art = cx.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM artifact_versions a JOIN runs r ON r.run_id = a.run_id
        WHERE a.tenant_id = ? AND r.created_by = ? AND a.status NOT IN ('superseded','withdrawn') AND a.${notSample}`,
      [id.tenantId, id.userId],
    )?.n ?? 0;
    // 第 75 批（D-331）：上手五步里的“选法律方法”与“交付成果”。
    // 带方法的任务 = 业务场景卡（非自由描述的 a1）或输入里指定了方法（input_snapshot.skill）；
    // 交付 = 本人任务的成果被复核签发（approved / issued）或导出过：保存到本机（artifact.saved，桌面“下载 Word / Excel”）、
    // 导出 PDF（artifact.print_pdf）、还原真名的导出（artifact.exported）——集成走查补：原先只认最后一种，普通导出不算交付
    const methodRuns =
      cx.db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM runs WHERE tenant_id = ? AND created_by = ? AND ${notSample} AND (scenario <> 'a1.agent_task' OR input_snapshot LIKE '%"skill":"%')`,
        [id.tenantId, id.userId],
      )?.n ?? 0;
    const delivered =
      cx.db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM artifact_versions a JOIN runs r ON r.run_id = a.run_id
          WHERE a.tenant_id = ? AND r.created_by = ? AND a.${notSample}
            AND (a.status IN ('approved','issued')
                 OR EXISTS (SELECT 1 FROM audit_events e WHERE e.action IN ('artifact.exported','artifact.saved','artifact.print_pdf') AND e.object_id = a.artifact_version_id AND e.actor_id = ?))`,
        [id.tenantId, id.userId, id.userId],
      )?.n ?? 0;
    return {
      firm: cx.config.firmSlug,
      user: cx.config.userSlug,
      own_matters: own.length,
      created_matters: createdByMe,
      shared_matters: own.length - createdByMe,
      materials: docs?.n ?? 0,
      runs: runCount,
      deliverables: art,
      method_runs: methodRuns,
      delivered,
      // “去做”直达用：最近一个我在其中的事项（含同事加我的团队共享事项）、最近一次自己发起的任务
      latest_matter_id: own[0]?.matter_id ?? null,
      latest_run: runs[0] ? { run_id: runs[0].run_id, matter_id: runs[0].matter_id } : null,
    };
  },
  "runs.list_recent": (p, id) => {
    // 全局搜索（Z3 §8.2 #31）一次取至多 100 条
    const limit = Math.max(1, Math.min(100, Number(p?.limit ?? 5) || 5));
    const rows = cx.db.all<{ run_id: string; matter_id: string; matter_title: string; scenario: string; status: string; updated_at: string; input_snapshot: string | null; local: number }>(
      `SELECT r.run_id, r.matter_id, m.title AS matter_title, r.scenario, r.status, r.updated_at, r.input_snapshot, CASE WHEN ${localRunSql("r")} THEN 1 ELSE 0 END AS local
         FROM runs r JOIN matters m ON m.matter_id = r.matter_id
         JOIN open_matter_members mm ON mm.matter_id = r.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
        WHERE r.tenant_id = ? AND m.lifecycle <> 'purged'
        ORDER BY r.updated_at DESC LIMIT ?`,
      [cx.keyctx.device.deviceId, id.userId, id.tenantId, limit],
    );
    const waiting = cx.db.all<{ run_id: string; matter_id: string }>(
      `SELECT r.run_id, r.matter_id FROM runs r JOIN open_matter_members mm ON mm.matter_id = r.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
        WHERE r.tenant_id = ? AND r.status IN ('waiting_approval','waiting_input') AND ${localRunSql("r")} ORDER BY r.updated_at DESC LIMIT 50`,
      [id.userId, id.tenantId, cx.keyctx.device.deviceId],
    );
    return {
      runs: rows.map((r) => ({
        run_id: r.run_id,
        matter_id: r.matter_id,
        matter_title: r.matter_title,
        scenario: r.scenario,
        status: r.status,
        // 在这台电脑上跑的（同事电脑同步过来的为 false）
        local: r.local === 1,
        updated_at: r.updated_at,
        goal: String(parseJson<any>(r.input_snapshot, {})?.goal ?? "").replace(/\s+/g, " ").slice(0, 24),
        // 任务名（第 26 批）：场景卡名；自由描述的任务没有，界面用 goal
        title: typeof parseJson<any>(r.input_snapshot, {})?.title === "string" ? parseJson<any>(r.input_snapshot, {}).title : null,
        // 方法模板（界面按它找场景卡名称）
        skill: typeof parseJson<any>(r.input_snapshot, {})?.skill === "string" ? parseJson<any>(r.input_snapshot, {}).skill : null,
      })),
      waiting: waiting.map((w) => ({ run_id: w.run_id, matter_id: w.matter_id })),
    };
  },
  "pending.list": async (_p, id) => {
    if (cx.db.get(`SELECT 1 AS x FROM artifact_review_state LIMIT 1`)) await cx.warmRoster(id);
    const rows = cx.db.all(
      `SELECT av.artifact_version_id, av.kind, av.filename, av.version, av.status, av.created_at,
              m.matter_id, m.title AS matter_title, rs.submitted_by
         FROM artifact_versions av JOIN matters m ON m.matter_id = av.matter_id
         JOIN open_matter_members mm ON mm.matter_id = av.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
         LEFT JOIN artifact_review_state rs ON rs.artifact_version_id = av.artifact_version_id
        WHERE av.tenant_id = ? AND av.status = 'pending_review'
          -- 第 74 批（D-327）：团队共享事项只给被指派的那位（个人事项与没有复核记录的照旧）
          AND (rs.assignee_id IS NULL OR rs.assignee_id = ?)
        ORDER BY av.created_at ASC LIMIT 100`,
      [id.userId, id.tenantId, id.userId],
    ) as { submitted_by: string | null }[];
    const pending = rows.map(({ submitted_by, ...r }) => ({ ...r, submitted_by_name: submitted_by && submitted_by !== id.userId ? cx.realNameOf(submitted_by, id.tenantId) : null }));
    // 第 74 批 FX9（A·P3-2）：我提交、被同事退回的成果（首页“某某退回了 1 份”）；只列我仍在册的事项
    const mine = new Set(cx.db.all<{ matter_id: string }>(`SELECT matter_id FROM open_matter_members WHERE user_id = ? AND removed_at IS NULL`, [id.userId]).map((r) => r.matter_id));
    const returned = returnedToMe(cx.db, id.userId)
      .filter((r) => mine.has(r.matter_id))
      .map((r) => ({ artifact_version_id: r.artifact_version_id, matter_id: r.matter_id, filename: r.filename, kind: r.kind, returned_at: r.returned_at, returned_by_name: cx.realNameOf(r.returned_by, id.tenantId), note: r.return_note }));
    return { pending, count: pending.length, returned };
  },
  // 起草前的论点与依据（v9.4 第 19 批 C-04）：任务页逐条确认；文字为令牌形态，界面还原显示
  "outlines.list": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    return { outlines: listOutlines(cx.db, matter.matter_id, { run_id: p?.run_id }) };
  },
  "outlines.decide": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    // confirm_facts（第 28 批）：同一事务里先确认留下的论点引用的待确认事实，再确认提纲，提纲里的事实状态随之刷新
    const { outline, factIds } = cx.db.tx(() => {
      const ids = p?.confirm_facts === true ? outlineFactsToConfirm(cx.db, matter.matter_id, p?.outline_id, p?.decisions) : [];
      for (const fid of ids) decideFact(cx.db, matter.matter_id, id.userId, { fact_id: fid, decision: "confirm" });
      const o = decideOutline(cx.db, matter.matter_id, id.userId, { outline_id: p?.outline_id, decisions: p?.decisions, note: p?.note });
      if (ids.length > 0) refreshOutlineFacts(cx.db, o.outline_id);
      return { outline: ids.length > 0 ? (listOutlines(cx.db, matter.matter_id, { run_id: o.run_id ?? undefined }).find((x) => x.outline_id === o.outline_id) ?? o) : o, factIds: ids };
    });
    for (const fid of factIds) {
      markFactWrite(cx.db, matter.matter_id, fid);
      audit(cx.db, id, "fact.decided", "fact", fid, sha256Hex(JSON.stringify({ status: "confirmed", via: "outline" })), cx.keyctx);
    }
    // 第 74 批（D-327）：团队共享事项里论点的确认随同步发给同事
    if (matter.collab_scope === "team") markLocalWrite(cx.db, "argument_outlines", outline.outline_id);
    // 审计只记提纲号与留删计数（不记论点文字）
    const d = outline.decisions ?? [];
    audit(cx.db, id, "outline.confirmed", "argument_outline", outline.outline_id, sha256Hex(JSON.stringify({ kept: d.filter((x) => x.keep).length, dropped: d.filter((x) => !x.keep).length, edited: d.filter((x) => x.claim).length, facts_confirmed: factIds.length })), cx.keyctx);
    return { outline, facts_confirmed: factIds.length };
  },
  // ─── IM 确认请求（§6.3：签发人手机卡片确认 → 节点见证签名；低于设备签名） ───
  // v9 第 02 篇 R5、§9.6（IM 行“能确认：无”）、§13 第 6 条、第 06 篇 T18：IM 不能确认签发——签发是本人在已登记设备上完成的业务操作。
  // v5 的 IM 确认签发路径（节点见证 im_witnessed）在 v9 关闭，失败关闭（阶段 7 复核 S7-A08）
  "approvals.request_im": (_p, _id) => {
    throw new DomainError("im_signoff_disabled", "IM 不能确认签发（v9 第 02 篇 §9.6、§13 第 6 条）：请在电脑上由本人以设备签名签发", 403);
  },
});

/**
 * 内核 API（方案 v5.0 第 4 篇 §15.2：界面、加载项、节点共用的本机内核接口）。
 * 由 v4.0 BFF HTTP 路由平移为进程内方法；桌面（IPC）、Office 加载项（命名管道/本机端口）、
 * 所内节点都走这同一份方法表。签发已接入设备签名（§6.3）；审计事件入签名 hash 链（§6.4）；
 * 策略事件的签发人角色签名在同步阶段接入（当前经审计事件上链留痕）。
 */
import { AI_NOTICE_VERSION, AI_SUBPROCESSORS, AUTHORIZATION_AUDIT_ACTION, BASIS_SOURCES, type BasisSource, type DataFlowEntry, authorizationHistory, dataFlowsFor, normalizeRef, noticeCovered, noticeVersionFor, subprocessorsFor } from "../services/ai-authorization.ts";
import { type AiBlock, type AiBlockCode, aiBlockOf, isBasisBlock, matterBlock } from "../services/ai-block.ts";
import { type AnalysisDeps, caseInfo } from "../services/analysis.ts";
import { CP_RULE_REJECTIONS, accountErrorText, accountFailure, controlPlaneErrorText, isTransientCpCode, maskedPhoneOrNull, onboardingStateText, seatBlockReason } from "../account-session.ts";
import { type ClassifiedFinding, detectClassifiedMarking } from "../services/classified-marking.ts";
import { CollabScope, DomainError, type FaultCode, forbidden, newId, sha256Hex, validation } from "@zr-legal/domain";
import { type ConfirmedMatterAction, type FirmPolicyBody as FirmPolicyBodyT, singleConfirmAllowed } from "@zr-legal/firm-trust";
import { type DepartedInfo, departedMembers } from "../services/departed.ts";
import { type DeviceCertificate, canonicalJson, unwrapMatterKey, verifyBytes } from "@zr-legal/keys";
import { type DocPageApiDeps, createDocPageApi } from "../services/doc-page-api.ts";
import { type EditRunDeps, recoverEditRuns } from "../services/edit-run.ts";
import { type EnvProbeResult } from "../services/env-probe.ts";
import { type Identity } from "../identity.ts";
import { type KernelDb, nowIso } from "../db.ts";
import { type KernelKeyContext, getFirmRootPrivateKey } from "../devices.ts";
import { LIT_SAMPLE_ISSUES, LIT_SAMPLE_TITLE, assertNotSample, litigationSampleMaterials } from "../services/sample-matter.ts";
import { type LaunchHint, launchCheck } from "../services/launch-check.ts";
import { type Lawdb } from "@zr-legal/lawdb";
import { type LearnedDeps, learnedPromptBlock, selectFor } from "../services/learned.ts";
import { type LearnedSnapshot, createLearnedApi } from "../services/learned-api.ts";
import { type LifecycleDeps, deletionReceiptOf, purgeMatter, requireActiveMatter, verifyDeletionReceipt } from "../services/matter-lifecycle.ts";
import { type MatterAskDeps, createMatterAskApi } from "../services/matter-ask.ts";
import { type MatterPageDeps, createMatterPageApi } from "../services/matter-page-api.ts";
import { type MetricsDeps, noteHits } from "../services/metrics.ts";
import { ModelCatalogService, type ModelScope } from "../services/model-catalog.ts";
import { type ReminderService, parseReminderInput, remindAtOf } from "../services/reminders.ts";
import { type RichParseOutcome, isImage, isPdf, parseWithPipeline } from "../services/parse-pipeline.ts";
import { type RosterMember, readRosterCache, rosterFromReply, rosterOfflineCode, rosterUnsupportedCode, writeRosterCache } from "../services/team-roster.ts";
import { SHARE_BASIS_AUDIT_ACTION, type ShareBasisInput, type ShareBasisView, currentShareBasis, normalizeShareBasis, shareBasisAuditDetail, shareBasisHistory, shareBasisViewOf } from "../services/share-basis.ts";
import { SIGN_ROLES, deriveReviewFlow, isTeamMatter } from "../services/review-flow.ts";
import { type ShareRelayState, carriedRelaxations, daysLeftOf, enableBodyOf, expiringOf, normalizedBody, pendingSignatureOf, sameBody, seatProblemOf, shareRelayClosedOf, shareRelayManageReason, shareRelayReminderOf, shareRelayStateOf, signerCount } from "../services/share-relay-policy.ts";
import { type ShortTaskKind, beginShortTask, endShortTask } from "../services/short-tasks.ts";
import { type SyncDeps } from "../sync-engine.ts";
import { appDataRoot, createMatterFolderApi, materialSnippets, searchMaterials } from "../services/matter-folder.ts";
import { archivedCertsOf, verifyCertSignature } from "../ledger-signer.ts";
import { assertLocalRun } from "../services/run-ownership.ts";
import { buildDiagnostics } from "../services/diagnostics.ts";
import { buildExternal, recordExport } from "../services/external-export.ts";
import { confirmationError, createFirmGovernanceApi, gateOf, relayRemovalOf, removalEventsOf } from "../services/firm-governance-api.ts";
import { courtFilingStyle, createStyledDocx, isCourtFiling, isHouseStyled, isPartyDocument, markExternal, markInternal, markdownToBlocks, partyDocumentStyle, resolveComments, restyleDocx } from "@zr-legal/docx-engine";
import { createAnalysisApi, createReader } from "../services/analysis-api.ts";
import { createArchiveApi } from "../services/archive-copy.ts";
import { createBatchApi } from "../services/batch-docs-api.ts";
import { createBatchPool } from "../services/batch-docs.ts";
import { createBoardApi } from "../services/board-api.ts";
import { createNewDeviceConfirmApi } from "../services/new-device-confirm.ts";
import { createSupportPackagesApi } from "../services/support-packages.ts";
import { createW1Api } from "./w1.ts";
import { createWordImportApi } from "../services/word-import-api.ts";
import { dataLevelOf, parseBasis } from "../egress/gate-host.ts";
import { directoryGated, wrappableDevices } from "../device-directory.ts";
import { docTypeOf } from "../services/delivery-checks.ts";
import { docxHeaderFooterTexts, parseDocument } from "../services/parser.ts";
import { dropOrphanBlobs, quarantineRows } from "../services/material-removal.ts";
import { errFields, slog } from "@zr-legal/safe-log";
import { escrowNotSettled, escrowSettled } from "../services/escrow.ts";
import { existsSync } from "node:fs";
import { firmSwitch } from "../services/firm-duties.ts";
import { firstLineTitle, isTitledFilename } from "../services/artifact-title.ts";
import { governanceBody } from "../services/firm-governance.ts";
import { houseStyleFor, redlineAuthorOf } from "../services/doc-style.ts";
import { join } from "node:path";
import { lawRefsIn } from "../services/independent-review.ts";
import { ledgerAnswers, reviewLawLines } from "../executor/executor.ts";
import { localToday } from "../services/local-date.ts";
import { materialTextOf } from "../services/material-text.ts";
import { matterBrief } from "../services/matter-record.ts";
import { pendingBasisLabels } from "@zr-legal/egress";
import { randomUUID } from "node:crypto";
import { recordLabel } from "../services/firm-records.ts";
import { resolvedCommentKeys } from "../services/word-import.ts";
import { restoreArtifactBytes } from "../services/export-restore.ts";
import { runDocIssues } from "../executor/doc-reconcile.ts";
import { selectedModelOf } from "../services/model-prefs.ts";
import { skillQualityChecklist } from "../skills-bundle.ts";
import { wrapForMembers } from "../key-wrap.ts";
import { writeExportFile } from "../services/export-file.ts";
import { type ApiDeps, type ControlPlaneClient, HANDOVER_TRIGGERS, type Handler, type OffboardingMatterRow, REVERIFY_RETRY_MS, audit, parseJson, requireArtifact, requireMatterAccess, requireRunAccess } from "./model.ts";
import type { ApiContext, RestoreWindow, SearchWindow, RosterView, DraftView } from "./handlers/context.ts";
import { mattersHandlers } from "./handlers/matters.ts";
import { membersHandlers } from "./handlers/members.ts";
import { materialsHandlers } from "./handlers/materials.ts";
import { runsHandlers } from "./handlers/runs.ts";
import { reviewHandlers } from "./handlers/review.ts";
import { accountHandlers } from "./handlers/account.ts";
import { firmHandlers } from "./handlers/firm.ts";
import { diagnosticsHandlers } from "./handlers/diagnostics.ts";
import { createWorkspaceHandlers } from "./handlers/workspace.ts";


export { isResearchRecord } from "./model.ts";
export type { ApiDeps } from "./model.ts";


export function createApi(deps: ApiDeps): Record<string, Handler> {
  // 闭包里的状态与函数经这里给 handlers/ 下各模块用（惰性读取：声明顺序不影响）
  const cx: ApiContext = {
    get deps() { return deps; },
    get db() { return db; },
    get blobs() { return blobs; },
    get broker() { return broker; },
    get egress() { return egress; },
    get queue() { return queue; },
    get config() { return config; },
    get lawdb() { return lawdb; },
    get keyctx() { return keyctx; },
    get ocrModelPaths() { return ocrModelPaths; },
    get parseMock() { return parseMock; },
    get localStats() { return localStats; },
    get revokeRun() { return revokeRun; },
    get tokens() { return tokens; },
    get gate() { return gate; },
    get MODE_RANK() { return MODE_RANK; },
    get catalog() { return catalog; },
    get scopeOf() { return scopeOf; },
    get modelLabel() { return modelLabel; },
    get edition() { return edition; },
    get artifactTitle() { return artifactTitle; },
    get runPolicyView() { return runPolicyView; },
    get lifecycleDeps() { return lifecycleDeps; },
    get receiptView() { return receiptView; },
    get modelBlockReason() { return modelBlockReason; },
    get modelBlockKind() { return modelBlockKind; },
    get aiBlockFor() { return aiBlockFor; },
    get aiAuthorizationOf() { return aiAuthorizationOf; },
    get dataFlowsOf() { return dataFlowsOf; },
    get ownRun() { return ownRun; },
    get foreignByName() { return foreignByName; },
    get shareBasisOf() { return shareBasisOf; },
    get shareBasisParam() { return shareBasisParam; },
    get auditShareBasis() { return auditShareBasis; },
    get aiNoticeOf() { return aiNoticeOf; },
    get basisRecordFrom() { return basisRecordFrom; },
    get auditAuthorization() { return auditAuthorization; },
    get authorizationHistoryOf() { return authorizationHistoryOf; },
    get parseAny() { return parseAny; },
    get insertDocumentWithParse() { return insertDocumentWithParse; },
    get classifiedGate() { return classifiedGate; },
    get quarantineDocument() { return quarantineDocument; },
    get insertParsePages() { return insertParsePages; },
    get insertOcrUncertain() { return insertOcrUncertain; },
    get RESTORE_MAX_CALLS_PER_MIN() { return RESTORE_MAX_CALLS_PER_MIN; },
    get RESTORE_MAX_TOKENS_PER_MIN() { return RESTORE_MAX_TOKENS_PER_MIN; },
    get safeAudit() { return safeAudit; },
    get restoreWindow() { return restoreWindow; },
    get searchRestoreWindow() { return searchRestoreWindow; },
    get litigationSampleOffered() { return litigationSampleOffered; },
    get installLitigationSample() { return installLitigationSample; },
    get learned() { return learned; },
    get api() { return api; },
    get lawyerChecklistOf() { return lawyerChecklistOf; },
    get egressSummaryOf() { return egressSummaryOf; },
    get requireIssuerRole() { return requireIssuerRole; },
    get warmRoster() { return warmRoster; },
    get issuerNow() { return issuerNow; },
    get reviewFlowOut() { return reviewFlowOut; },
    get reviewAssignee() { return reviewAssignee; },
    get retentionDays() { return retentionDays; },
    get requireSecondPerson() { return requireSecondPerson; },
    get requireFirmAdmin() { return requireFirmAdmin; },
    get requireAdminDevice() { return requireAdminDevice; },
    get internalCopy() { return internalCopy; },
    get exportFileOf() { return exportFileOf; },
    get produceIdOf() { return produceIdOf; },
    get assertNotRevokedForExport() { return assertNotRevokedForExport; },
    get assertNotExitMode() { return assertNotExitMode; },
    get cpCall() { return cpCall; },
    get launchHintOf() { return launchHintOf; },
    get sameAccountLimit() { return sameAccountLimit; },
    get reverifyOrRecover() { return reverifyOrRecover; },
    get continueSameAccount() { return continueSameAccount; },
    get requireCpAccount() { return requireCpAccount; },
    get accountCp() { return accountCp; },
    get clientInfo() { return clientInfo; },
    get requireMatterOwner() { return requireMatterOwner; },
    get teamFault() { return teamFault; },
    get shareBasisRequired() { return shareBasisRequired; },
    get canReceiveOf() { return canReceiveOf; },
    get assertFolderSyncAllowed() { return assertFolderSyncAllowed; },
    get currentMembersOf() { return currentMembersOf; },
    get transferPendingOf() { return transferPendingOf; },
    get departedNow() { return departedNow; },
    get departedConfirmed() { return departedConfirmed; },
    get assertTeamScopeAllowed() { return assertTeamScopeAllowed; },
    get teamMembersParam() { return teamMembersParam; },
    get REMOTE_DELETE_WAIT_MS() { return REMOTE_DELETE_WAIT_MS; },
    get SHARE_REFRESH_MIN_MS() { return SHARE_REFRESH_MIN_MS; },
    get shareRefreshAt() { return shareRefreshAt; },
    set shareRefreshAt(v) { shareRefreshAt = v; },
    get rosterMem() { return rosterMem; },
    set rosterMem(v) { rosterMem = v; },
    get cachedRoster() { return cachedRoster; },
    get loadRoster() { return loadRoster; },
    get rosterForMutation() { return rosterForMutation; },
    get requireRosterActive() { return requireRosterActive; },
    get noteMemberUser() { return noteMemberUser; },
    get addMemberRows() { return addMemberRows; },
    get memberAddedText() { return memberAddedText; },
    get syncStateOf() { return syncStateOf; },
    get requireShareRelayManager() { return requireShareRelayManager; },
    get relayConfigured() { return relayConfigured; },
    get shareRelayBodies() { return shareRelayBodies; },
    get shareRelayReminderView() { return shareRelayReminderView; },
    get pendingSignatureView() { return pendingSignatureView; },
    get shareRelayStatusView() { return shareRelayStatusView; },
    get draftIdParam() { return draftIdParam; },
    get ttlDaysParam() { return ttlDaysParam; },
    get shareRelaySign() { return shareRelaySign; },
    get requireReminders() { return requireReminders; },
    get reminderMatterGate() { return reminderMatterGate; },
    get reminderOut() { return reminderOut; },
    get requireMatterWriter() { return requireMatterWriter; },
    get personNameOf() { return personNameOf; },
    get realNameOf() { return realNameOf; },
    get canWriteMatter() { return canWriteMatter; },
    get removedFromMatter() { return removedFromMatter; },
    get removalIds() { return removalIds; },
    get relayCopyMissing() { return relayCopyMissing; },
    get deletedByOwner() { return deletedByOwner; },
    get chainDeps() { return chainDeps; },
    get metricsDeps() { return metricsDeps; },
    get matterPageDeps() { return matterPageDeps; },
    get askDeps() { return askDeps; },
    get pageDeps() { return pageDeps; },
    get learnedForRun() { return learnedForRun; },
    get shortChat() { return shortChat; },
    get learnedDeps() { return learnedDeps; },
    get syncDepsOf() { return syncDepsOf; },
    get nextMemberLamport() { return nextMemberLamport; },
    get materialGapCount() { return materialGapCount; },
    get partialPages() { return partialPages; },
    get truncatedReads() { return truncatedReads; },
    get materialGaps() { return materialGaps; },
    get unverifiedOfflineCount() { return unverifiedOfflineCount; },
    get assertExportAllowed() { return assertExportAllowed; },
    get requireNoSyncAlert() { return requireNoSyncAlert; },
    get hasActiveDevice() { return hasActiveDevice; },
    get displayNameOf() { return displayNameOf; },
    get holdsFirmRoot() { return holdsFirmRoot; },
    get canRemoveMembers() { return canRemoveMembers; },
    get rosterForView() { return rosterForView; },
    get reportHandover() { return reportHandover; },
    get offboardingItem() { return offboardingItem; },
    get requireRelayController() { return requireRelayController; },
    get currentMatterEpoch() { return currentMatterEpoch; },
    get envProbeCache() { return envProbeCache; },
    set envProbeCache(v) { envProbeCache = v; },
    get buildDiag() { return buildDiag; },
    get pendingUploads() { return pendingUploads; },
    get UPLOAD_PREVIEW_TTL_MS() { return UPLOAD_PREVIEW_TTL_MS; },
    get safeJsonText() { return safeJsonText; },
  };
  const { workspaceHandlers } = createWorkspaceHandlers(cx);

  const { db, blobs, broker, egress, queue, config, lawdb, keyctx, ioMutex, ocrModelPaths, parseMock, parseWorker, localStats, revokeRun, tokens, gate } = deps;
  const MODE_RANK: Record<string, number> = { chat: 0, manual: 1, default: 2, auto: 3 };
  /** 第 66 批：云端模型目录（没给 = 只有内置两项，开发形态与只建方法表的用例）。 */
  const catalog = deps.modelCatalog ?? new ModelCatalogService({ pull: null, open: () => null, tenantId: "", cacheFile: null });
  const scopeOf = (v: unknown): ModelScope => {
    if (v === undefined || v === null || v === "" || v === "task") return "task";
    if (v === "qa") return "qa";
    throw validation("scope 须为 task（首页任务）或 qa（问答）");
  };
  /** 模型的显示名（目录里的；不认识的原样）。 */
  const modelLabel = (id: string): string => catalog.labelOf(id) ?? id;
  /** 安装形态（第 46 批）：试用版安装包由主进程给 ZR_TRIAL_BUILD=1；正式安装包要求控制面；其余是开发形态。 */
  const edition: "trial" | "release" | "dev" = config.env.ZR_TRIAL_BUILD === "1" ? "trial" : config.env.ZR_REQUIRE_CONTROL_PLANE === "1" ? "release" : "dev";
  const titleCache = new Map<string, string | null>();
  /** Markdown/文本成果的第一行标题（去掉 # 与强调符号，至多 40 字）；读不到或不是文本返回 null。 */
  const artifactTitle = (id: string, filename: string, uri: string): string | null => {
    if (titleCache.has(id)) return titleCache.get(id)!;
    let title: string | null = null;
    if (isTitledFilename(filename)) {
      try {
        title = firstLineTitle(blobs.read(uri));
      } catch {
        title = null;
      }
    }
    if (titleCache.size > 2000) titleCache.clear();
    titleCache.set(id, title);
    return title;
  };
  /** 界面用的运行策略视图（模式选择器只显示允许的档位；第 03 篇 §8.1）。 */
  const runPolicyView = (matterId: string) => {
    if (!deps.matterPolicy) return null;
    const pol = deps.matterPolicy(matterId);
    const allowed = (["chat", "manual", "default", "auto"] as const).filter((m) => MODE_RANK[m]! <= MODE_RANK[pol.maxMode]!);
    return {
      allowed_modes: allowed,
      default_mode: allowed.includes("default") ? "default" : allowed[allowed.length - 1],
      plan_first_default: true,
      preauthorizations: pol.allowedPreauthorizations,
      budget: { max_tool_calls: pol.budget.maxToolCalls, max_subagents: pol.budget.maxSubagents },
      data_level: pol.dataLevel,
      basis_complete: pol.basisComplete,
      execution_location: "本机",
    };
  };

  const lifecycleDeps = (): LifecycleDeps => ({
    db,
    purgeBlobs: (matterId) => {
      blobs.purgeMatter(matterId);
      // 本机中继收发件目录里该事项的段（第 11 批 S11）
      deps.shareRelay?.purgeMatter(matterId);
    },
    deviceId: keyctx.device.deviceId,
    signer: keyctx.device.signer,
    signPublicKeyPem: keyctx.device.cert.signPublicKeyPem,
    purgeAgentData: deps.purgeAgentData ?? (async () => {}),
    ...(deps.backupConfigured ? { backupConfigured: deps.backupConfigured } : {}),
    // 第 74 批 FX9（设计评分 P14-1）：没开律所共享文件夹时，回执不写“律所共享文件夹 待删除”
    shareFolderConfigured: () => !!config.syncShareDir,
  });
  /** 删除回执（含签名与签名设备证书，可离线验签：证书由律所根公钥签发）。 */
  const receiptView = (matterId: string) => {
    const r = deletionReceiptOf(db, matterId);
    if (!r) return null;
    const certJson = db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [r.receipt.device_id])?.cert_json;
    const current = certJson ? (JSON.parse(certJson) as DeviceCertificate) : r.receipt.device_id === keyctx.device.deviceId ? keyctx.device.cert : null;
    // 当前证书验不过时再试同一设备编号的留档证书（复核 B4-A11）
    // 留档证书只对见证序号不晚于其上界的回执有效（复核 B4-R10）：回执由签名的 matter.purged 审计事件见证
    const witness = db.get<{ seq: number }>(
      `SELECT se.seq FROM signed_events se JOIN audit_events ae ON se.kind = 'audit_event' AND se.ref_id = CAST(ae.audit_event_id AS TEXT)
        WHERE ae.action = 'matter.purged' AND ae.object_id = ? ORDER BY se.seq DESC LIMIT 1`,
      [matterId],
    )?.seq ?? null;
    let cert = current;
    if (!(current && verifyDeletionReceipt(r.receipt, r.signature, current.signPublicKeyPem)) && witness !== null) {
      const archived = archivedCertsOf(db, r.receipt.device_id).find(
        (a) => witness <= a.supersededSeq && a.cert.deviceId === r.receipt.device_id && verifyCertSignature(a.cert, keyctx.firm.rootPublicKeyPem, keyctx.firm.accountCaPublicKeyPem ?? null) && verifyDeletionReceipt(r.receipt, r.signature, a.cert.signPublicKeyPem),
      );
      if (archived) cert = archived.cert;
    }
    return { ...r, signer_cert: cert, signature_valid: cert ? verifyDeletionReceipt(r.receipt, r.signature, cert.signPublicKeyPem) : false };
  };

  /** 模型推理的阻断原因（与闸门、宿主、内核前置检查同一口径；规则在 services/ai-block.ts）；没有阻断返回 null。估价与发起共用（复核 C-B13）。 */
  function modelBlockOf(matter: any): { code: AiBlockCode; reason: string } | null {
    return matterBlock(matter, pendingBasisLabels(matter.basis), {
      // 律所策略（阶段 6：控制面下发、放宽须管理员设备签名；开发形态为本机配置项，D-17）
      l3aAllowed: deps.governance ? deps.governance.l3aStandardAllowed() : config.env.ZR_FIRM_L3A_STANDARD_MODEL === "allow",
      seat:
        deps.governance?.mode === "control_plane" && !deps.governance.seatToken()
          ? () => {
              // 第 74 批（QB-5）：顺带立即再取一次席位（不等；节流 10 秒）——管理员刚分配了名额，律师再点一次即可发起
              void deps.controlPlane?.seatHint?.().catch(() => false);
              // 第 55 批 K3：席位用完 / 被收回时说清找谁、做什么（原因码取最近一次同步“取席位令牌”那一步）
              return seatBlockReason(deps.controlPlane?.lastSync?.steps?.seat ?? null, deps.controlPlane?.clientOutdated() ?? null);
            }
          : null,
    });
  }
  const modelBlockReason = (matter: any): string | null => modelBlockOf(matter)?.reason ?? null;
  /** 阻断原因的类别（第 48 批）：只有依据没记齐能靠律师记录客户授权解决（consent）；其余是 policy。 */
  function modelBlockKind(matter: any): "consent" | "policy" | null {
    const b = modelBlockOf(matter);
    return b ? (isBasisBlock(b.code) ? "consent" : "policy") : null;
  }
  /** 给界面的“现在为什么不能用 AI”（V55 恢复第 6 项）：事项、这台电脑、账号与额度、断网，一处算出。 */
  function aiBlockFor(matterId: string): AiBlock | null {
    const m = db.get<any>(`SELECT * FROM matters WHERE matter_id = ?`, [matterId]);
    if (!m) return null;
    const viaGateway = m.model_endpoint === "standard";
    const last = deps.controlPlane?.lastSync ?? null;
    const step = (last?.steps.register ?? "").replace(/^error:/, "");
    // 最近一次同步连不上，且之后没有别的请求成功过
    const offline = viaGateway && !!last && isTransientCpCode(step) && !((deps.controlPlane?.cachedQuota()?.at ?? 0) > Date.parse(last.at));
    return aiBlockOf({ matter: modelBlockOf(m), exit: deps.governance?.exitMode()?.code ?? null, hint: launchHintOf(viaGateway), offline });
  }

  /**
   * 律师本人的 AI 辅助授权设置（迁移 0070、0072）：委托合同是否通常含使用 AI 辅助与次处理者的条款、常用条款出处。
   * 第 51 批（D-216）起只用于预填出处，不再替新事项自动记录；随附当前的 AI 次处理者清单（界面据此告知客户）。
   */
  function aiAuthorizationOf(
    tenantId: string,
    userId: string,
    matter: { matter_id: string; collab_scope: string } | null = null,
  ): { engagement_terms: boolean; default_ref: string | null; updated_at: string | null; subprocessors: { version: string; items: readonly { name: string; role: string }[] }; scope?: string; data_flows?: DataFlowEntry[]; share_basis?: ShareBasisView | null } {
    const r = db.get<{ engagement_terms: number; default_ref: string | null; updated_at: string }>(
      `SELECT engagement_terms, default_ref, updated_at FROM user_ai_authorization WHERE tenant_id = ? AND user_id = ?`,
      [tenantId, userId],
    );
    const base = { engagement_terms: r?.engagement_terms === 1, default_ref: r?.default_ref ?? null, updated_at: r?.updated_at ?? null };
    // 第 73 批（P2-3）：给了事项时按事项范围给次处理者清单与数据去向（团队共享事项：同事电脑上也有、中软保存加密副本）
    if (!matter) return { ...base, subprocessors: AI_SUBPROCESSORS };
    // 第 74 批（D-324）：团队共享事项另带共享依据（授权卡“选团队共享时已发生”一段的一行；不是 AI 授权的一部分）
    const sb = shareBasisOf(matter.matter_id, matter.collab_scope, { tenantId, userId });
    return { ...base, subprocessors: subprocessorsFor(matter.collab_scope), scope: matter.collab_scope, data_flows: dataFlowsOf(matter.matter_id, matter.collab_scope), ...(sb ? { share_basis: sb.current } : {}) };
  }

  /** 事项的数据去向（P2-3）：团队共享事项带“本所同事 n 人”（除本人外在册的事项成员，不含节点服务成员）。 */
  function dataFlowsOf(matterId: string, scope: string | null | undefined): DataFlowEntry[] {
    // 用 AI 时的去向按事项的模型端点与数据级别（on_ai_use）；同事电脑、中软加密副本是团队共享就已发生的（on_team_share）
    const m = db.get<{ model_endpoint: string; confidentiality: string; consent_status: string }>(`SELECT model_endpoint, confidentiality, consent_status FROM matters WHERE matter_id = ?`, [matterId]);
    const ai = m ? { endpoint: m.model_endpoint, level: dataLevelOf(m.confidentiality, m.consent_status) } : null;
    if (scope !== CollabScope.team) return dataFlowsFor(scope, null, ai);
    const n = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM matter_members WHERE matter_id = ? AND removed_at IS NULL AND user_id <> ? AND user_id <> 'node_service'`, [matterId, keyctx.device.cert.memberId])?.n ?? 0;
    return dataFlowsFor(scope, n, ai);
  }

  /**
   * 第 74 批 FX4（P0-1）：执行类入口（重新运行、继续 / 回答、批准、取消、人工对账、追问）只受理这台电脑发起的任务；
   * 同事电脑上发起的任务只读，回明确的拒绝（谁的任务、到哪台电脑上操作）。
   */
  function ownRun(run: { run_id: string; created_by: string }, id: Identity): void {
    assertLocalRun(db, run, keyctx.device.deviceId, id.userId, (u) => personNameOf(u, id.tenantId));
  }

  /** 第 74 批：同事电脑上写的去向记录——发起那个任务的同事（显示“某某的任务”）。 */
  function foreignByName(runId: string | null): string | null {
    if (!runId) return null;
    const by = db.get<{ created_by: string }>(`SELECT created_by FROM runs WHERE run_id = ?`, [runId])?.created_by;
    return by ? personNameOf(by) : null;
  }

  /**
   * 第 74 批（D-324）：团队共享事项的共享依据——当前一条（没有为 null）与历史（新的在前），记录人按成员姓名。
   * 只有团队共享事项有这一项（个人事项返回 undefined，界面不出现）。
   */
  function shareBasisOf(matterId: string, scope: string | null | undefined, id?: Identity): { current: ShareBasisView | null; history: ShareBasisView[] } | undefined {
    if (scope !== CollabScope.team) return undefined;
    // 记录人姓名：同事名单里的姓名优先（同事电脑上的用户行可能只有编号式的名字，11-28 实拍），只读本机缓存、不联网
    const history = shareBasisHistory(db, matterId).map((r) => shareBasisViewOf(r, (u) => personNameOf(u, id?.tenantId)));
    return { current: history[0] ?? null, history };
  }

  /** 共享依据入参（没有缺省：不给依据或依据不在三项之内即拒绝；“其他”须写说明）。 */
  function shareBasisParam(v: unknown): ShareBasisInput {
    const n = normalizeShareBasis(v);
    if (!n.ok) throw validation(n.message, { reason: "share_basis_invalid" });
    return n.value;
  }

  /** 记下共享依据的签名审计（事项操作记录：依据类型明文，说明与出处只记摘要）。在写入共享依据的事务之后调用。 */
  function auditShareBasis(id: Identity, matterId: string): void {
    const cur = currentShareBasis(db, matterId);
    if (cur) audit(db, id, SHARE_BASIS_AUDIT_ACTION, "matter", matterId, shareBasisAuditDetail(cur), keyctx);
  }

  /** 律师本人看过的“首次使用 AI 数据去向告知”版本（迁移 0072）。 */
  function aiNoticeOf(tenantId: string, userId: string): { version: string; acked_version: string | null; acked_at: string | null; needs_ack: boolean; subprocessors: typeof AI_SUBPROCESSORS } {
    const r = db.get<{ version: string; acked_at: string }>(`SELECT version, acked_at FROM user_ai_notice WHERE tenant_id = ? AND user_id = ?`, [tenantId, userId]);
    return { version: AI_NOTICE_VERSION, acked_version: r?.version ?? null, acked_at: r?.acked_at ?? null, needs_ack: r?.version !== AI_NOTICE_VERSION, subprocessors: AI_SUBPROCESSORS };
  }

  /**
   * 四项依据的记录（第 51 批，D-216；替换第 48 批的 basisSourceFrom）：来源类型 + 可核对的出处 + 记录时告知的次处理者清单版本。
   * 失败关闭：
   *  - 委托/保密授权还是“待确认”时不记来源，三列都记 NULL（“不适用”可以记：逐项记录里律师标了不适用，仍要写依据出处）；
   *  - D-225：三种来源一律须有本次给出的出处（逐项记录 confirmed 也要）；内核不再自动套用律师的常用出处——
   *    常用出处只在界面预填，每个事项仍由律师看到并点确认；
   *  - 出处至多 200 字；记来源时写当前的次处理者清单版本。
   * 返回 null 表示不记来源（调用方同时清空出处与版本）。
   */
  function basisRecordFrom(
    v: unknown,
    refRaw: unknown,
    basisJson: string | null,
    _id: { tenantId: string; userId: string },
    scope: string | null | undefined,
  ): { source: BasisSource; ref: string; notice: string } | null {
    if (v === undefined || v === null || v === "") return null;
    if (!(BASIS_SOURCES as readonly unknown[]).includes(v)) throw validation(`basis_source 须为 ${BASIS_SOURCES.join(" / ")}`);
    const r = normalizeRef(refRaw, "授权依据的出处");
    if (!r.ok) throw validation(r.message);
    const eng = basisJson ? parseBasis(basisJson)?.engagement : undefined;
    if (eng !== "confirmed" && eng !== "not_applicable") return null;
    const source = v as BasisSource;
    const ref = r.value;
    if (!ref) {
      if (source === "separate_consent") throw validation("请写明客户书面同意的出处，例如日期与方式");
      if (source === "engagement_terms") throw validation("请写明授权依据的出处：委托合同名称或编号、条款号");
      throw validation("逐项记录同样须写明授权依据的出处：委托合同条款或客户书面同意的日期与方式");
    }
    // 按事项范围记次处理者清单版本（第 74 批 D-323：团队共享与只有我已是同一份）
    return { source, ref, notice: noticeVersionFor(scope) };
  }

  /**
   * 授权记录留痕（D-225）：每次记录或重新确认客户授权，追加一条签名审计事件，detail 列存规整 JSON 明文——
   * 依据类型、出处原文（≤200 字）、次处理者清单版本、四项；记录人与时间即审计行的 actor_id 与 created_at。
   * 出处是“委托合同第 X 条”这类文字，不是案件内容，可以明文留存；审计表只增不改（随签名链、事项同步与归档 ledger 一起走）。
   */
  function auditAuthorization(id: Identity, matterId: string, rec: { source: BasisSource; ref: string; notice: string }, basisJson: string | null, scope: string | null | undefined, recordId: string | null = null): void {
    // 第 73 批（P2-3）：授权记录里落下记录时的事项范围与数据去向（团队共享事项：同事电脑、中软加密副本）
    // 第 74 批（FX5）：团队共享事项另带同时写下的签名授权记录编号（授权历史按它去重：同一次记录不在同事电脑上出现两次）
    const detail = canonicalJson({ v: 1, basis_source: rec.source, basis_ref: rec.ref, basis_notice_version: rec.notice, basis: parseBasis(basisJson), scope: scope === CollabScope.team ? "team" : "personal", data_flows: dataFlowsOf(matterId, scope), ...(recordId ? { record_id: recordId } : {}) });
    audit(db, id, AUTHORIZATION_AUDIT_ACTION, "matter", matterId, detail, keyctx);
  }

  /** 事项的授权记录历史（D-225；新的在前）：从审计事件读明文，记录人按成员姓名。 */
  function authorizationHistoryOf(matterId: string, scope: string | null | undefined): { basis_source: string; basis_ref: string; basis_notice_version: string; current_version: boolean; scope: string | null; data_flows: DataFlowEntry[] | null; recorded_by: string | null; recorded_at: string }[] {
    return authorizationHistory(db, matterId).map((r) => ({
      basis_source: r.basis_source,
      basis_ref: r.basis_ref,
      basis_notice_version: r.basis_notice_version,
      // 第 74 批（D-323）：当前清单覆盖得了的旧版本（旧团队清单）同样算当前
      current_version: noticeCovered(r.basis_notice_version),
      scope: r.scope,
      data_flows: r.data_flows,
      // 第 74 批（D9）：同事电脑上记录人按同事名单取姓名（D6 实拍“u00d9f7记录”）
      recorded_by: personNameOf(r.recorded_by_id),
      recorded_at: r.recorded_at,
    }));
  }

  /** 统一解析入口：PDF/JPG/PNG 走隔离进程管线（持互斥锁，§4.5）；DOCX/TXT 维持 v0 粗解析。 */
  async function parseAny(buf: Buffer, filename: string, mime: string): Promise<{ text: string; pageCount: number | null; qualityFlags: string[]; parser: string; parserVersion: string; pages?: { pageNo: number; kind: string; quality: string; note?: string | undefined; charCount: number; meanScore?: number | undefined }[]; uncertain?: RichParseOutcome["uncertain"] }> {
    if (isPdf(filename, mime) || isImage(filename, mime)) {
      const r = await ioMutex.runExclusive(() => parseWithPipeline(buf, filename, mime, { ocrModelPaths, mockOcr: parseMock, worker: parseWorker }));
      return r;
    }
    return parseDocument(filename, mime, buf);
  }

  async function insertDocumentWithParse(args: {
    matterId: string;
    tenantId: string;
    filename: string;
    bytes: Buffer;
    mime: string;
    storageMode: "mount" | "import";
    /** 导入副本的块存储在密级检测通过之后才写入（命中即不留任何副本；审计 S6）。 */
    storageUri: string | (() => string);
    sha256: string;
    uploadedBy: string;
    identity: Identity;
    /** 取代本事项的哪一份材料（D-224：当事人信息改了出新版本；调用方已校验）。 */
    supersedes?: string | null;
  }): Promise<{ document_version_id: string; parse_version_id: string; quality_flags: string[]; chars: number; marking_notice: string | null }> {
    const parsed = await parseAny(args.bytes, args.filename, args.mime);
    const notice = classifiedGate(args.matterId, args.filename, args.mime, args.bytes, parsed.text, args.sha256, args.identity);
    const storageUri = typeof args.storageUri === "function" ? args.storageUri() : args.storageUri;
    const docId = newId("documentVersion");
    const psvId = newId("parseVersion");
    db.tx(() => {
      db.run(
        `INSERT INTO document_versions (document_version_id, matter_id, tenant_id, filename, sha256, size_bytes, mime, storage_mode, storage_uri, uploaded_by, supersedes)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [docId, args.matterId, args.tenantId, args.filename, args.sha256, args.bytes.length, args.mime, args.storageMode, storageUri, args.uploadedBy, args.supersedes ?? null],
      );
      db.run(
        `INSERT INTO parse_versions (parse_version_id, document_version_id, parser, parser_version, page_count, quality_flags, text_uri)
         VALUES (?,?,?,?,?,?,?)`,
        [psvId, docId, parsed.parser, parsed.parserVersion, parsed.pageCount, JSON.stringify(parsed.qualityFlags), `db://parse_texts/${psvId}`],
      );
      db.run(`INSERT INTO parse_texts (parse_version_id, content) VALUES (?,?)`, [psvId, parsed.text]);
      insertParsePages(psvId, parsed.pages);
      insertOcrUncertain(psvId, parsed.uncertain);
    });
    if (parsed.text.length > 10) readAhead(args.identity, args.matterId, docId);
    return { document_version_id: docId, parse_version_id: psvId, quality_flags: parsed.qualityFlags, chars: parsed.text.length, marking_notice: notice };
  }
  const analysisDeps = (tenantId: string): AnalysisDeps => ({ db, keyctx, tenantId, blobs, ...(tokens ? { tokens } : {}) });
  const reader = createReader({
    depsOf: analysisDeps,
    chat: async (who, system, user, note, signal, subject) => (await shortChat({ tenantId: who.tenantId, userId: who.userId } as Identity, who.matterId, "analysis", [{ role: "system", content: system }, { role: "user", content: user }], note, signal, subject)).content,
    busy: () => !!db.get(`SELECT 1 AS x FROM runs WHERE status = 'running' LIMIT 1`),
    log: (outcome, f) => slog.event("KERNEL_MATERIAL_READ", { outcome, ms: f.ms, ...(f.reason ? { reason: f.reason } : {}) }),
  });
  if (deps.readerRef) deps.readerRef.current = reader;
  // V55 R-15：批量同类文书逐份读原件
  const batchPool = createBatchPool({
    depsOf: analysisDeps,
    chat: async (who, system, user, note, signal, subject) => {
      if (modelBlockReason(db.get(`SELECT * FROM matters WHERE matter_id = ?`, [who.matterId]))) throw new DomainError("validation", "这个事项现在不能用 AI，没有读。可以照着原件自己填", 403);
      return (await shortChat({ tenantId: who.tenantId, userId: who.userId } as Identity, who.matterId, "batch", [{ role: "system", content: system }, { role: "user", content: user }], note, signal, subject)).content;
    },
    log: (outcome, f) => slog.event("KERNEL_MATERIAL_READ", { outcome, ms: f.ms, ...(f.reason ? { reason: f.reason } : {}) }),
  });
  const sensitiveMatter = (mid: string): boolean => {
    const m = db.get<{ confidentiality: string; consent_status: string }>(`SELECT confidentiality, consent_status FROM matters WHERE matter_id = ?`, [mid]);
    return !m || dataLevelOf(m.confidentiality, m.consent_status) !== "L2";
  };
  /** 新导入的材料：这个事项开了“自动先读”、又能用 AI 的，排进后台。 */
  function readAhead(id: Identity, mid: string, docId: string): void {
    const info = caseInfo(analysisDeps(id.tenantId), mid, { sensitive: sensitiveMatter(mid), firmDefault: deps.governance?.materialReadAhead() ?? false });
    if (!info.read_ahead || modelBlockReason(db.get(`SELECT * FROM matters WHERE matter_id = ?`, [mid]))) return;
    void reader.start({ matterId: mid, userId: id.userId, tenantId: id.tenantId }, [docId], false);
  }

  /**
   * 密级标志检测（第 02 篇 §8.1 L4；审计 S6）：国家秘密标志即拒绝（不入库、不留副本，审计只记命中类别与文件 hash）；
   * “内部★”“工作秘密”照常导入并返回提示。扫描件在 OCR 未就绪时没有文字可查，导入结果另行说明。
   */
  function classifiedGate(matterId: string, filename: string, mime: string, bytes: Buffer, text: string, sha256: string, identity: Identity): string | null {
    const findings: ClassifiedFinding[] = detectClassifiedMarking({ filename, text, headerFooter: docxHeaderFooterTexts(filename, mime, bytes) });
    const secret = findings.find((f) => f.kind === "state_secret");
    if (secret) {
      audit(db, identity, "materials.classified_refused", "matter", matterId, sha256Hex(JSON.stringify({ level: secret.level, where: secret.where, file_sha256: sha256 })), keyctx);
      throw new DomainError(
        "classified_material",
        `该文件带有国家秘密标志（${secret.level}★），按规定不能导入本产品或交给 AI 处理，请按涉密载体管理规定线下处理。文件未保存任何副本。`,
        422,
        { level: secret.level, where: secret.where },
      );
    }
    const internal = findings.find((f) => f.kind === "internal");
    return internal ? `文件带有“${internal.level}”标志：请确认这份材料可以使用 AI 辅助处理（不属于国家秘密，已照常导入）` : null;
  }

  /**
   * 隔离一份材料（复核 B3-A05）：删除解析文本、页面与证据锚点、据此产生的风险卡与事实行；导入副本块在没有其他登记引用时删除；
   * 本事项的 Agent 会话与工作区一并清理（里面可能有该材料的摘录）；有进行中的任务时这一步跳过，隔离本身照常生效（材料已不能再被读取）。
   * 库内那一段与副本块的删除在 services/material-removal.ts（第 76 批 U-8：同事电脑收到团队共享事项里的移除时同一处理）。
   */
  async function quarantineDocument(
    doc: { document_version_id: string; matter_id: string; sha256: string; storage_mode: string; storage_uri: string },
    reason: string,
    identity: Identity,
    /**
     * 第 66 批 K3（律师移除误放材料，reason = removed_by_lawyer）：只移除这一条登记（不连带同内容的其他登记）、
     * 不清本事项的 Agent 会话（那会让此前任务都不能再追问）、不动据此起草的审查要点（律师审定过的）；审计记 materials.removed。
     * 国家秘密标志的隔离照旧：同内容一并隔离、清会话与审查要点。
     * 第 76 批 U-8：shareWithTeam——团队共享事项里律师移除，同一事务记一行移除记录，随同步让同事电脑上的副本一并移除。
     */
    opts?: { onlyThis?: boolean; keepAgentData?: boolean; keepRules?: boolean; auditAction?: string; shareWithTeam?: boolean },
  ): Promise<{ affected_runs: number; affected_artifacts: number }> {
    const q = quarantineRows(db, doc, reason, {
      ...(opts?.onlyThis ? { onlyThis: true } : {}),
      ...(opts?.keepRules ? { keepRules: true } : {}),
      ...(opts?.shareWithTeam ? { record: { removedBy: identity.userId, removedAt: nowIso() } } : {}),
    });
    dropOrphanBlobs(db, blobs, q.storage);
    if (!opts?.keepAgentData) {
      try {
        await deps.purgeAgentData?.(doc.matter_id);
      } catch {
        // 有进行中的任务：会话里的摘录留到任务结束后由律师处理（隔离本身已生效：材料不能再被读取）
      }
    }
    audit(db, identity, opts?.auditAction ?? "materials.quarantined", "document", doc.document_version_id, sha256Hex(reason), keyctx);
    return { affected_runs: q.affected_runs, affected_artifacts: q.affected_artifacts };
  }

  function insertParsePages(psvId: string, pages?: { pageNo: number; kind: string; quality: string; note?: string | undefined; charCount: number; meanScore?: number | undefined }[]): void {
    for (const pg of pages ?? []) {
      db.run(`INSERT INTO parse_pages (parse_version_id, page_no, kind, quality, note, char_count, mean_score) VALUES (?,?,?,?,?,?,?)`, [
        psvId,
        pg.pageNo,
        pg.kind,
        pg.quality,
        pg.note ?? null,
        pg.charCount,
        pg.meanScore ?? null,
      ]);
    }
  }

  function insertOcrUncertain(psvId: string, spans?: RichParseOutcome["uncertain"]): void {
    for (const u of spans ?? []) {
      db.run(`INSERT INTO parse_ocr_uncertain (parse_version_id, page_no, char_start, char_end, text, context, min_p, key_field, issue) VALUES (?,?,?,?,?,?,?,?,?)`, [
        psvId, u.pageNo, u.start, u.end, u.text.slice(0, 200), u.context.slice(0, 200), u.minP, u.key ? 1 : 0, u.issue ?? null,
      ]);
    }
  }

  /** 令牌还原计量（隐私安全审查 P1-5）：（成员, 事项）→ 本分钟的调用次数与还原条数。 */
  const RESTORE_MAX_CALLS_PER_MIN = 600;
  const RESTORE_MAX_TOKENS_PER_MIN = 50_000;
  const restoreMeter = new Map<string, RestoreWindow>();
  function safeAudit(identity: Identity, action: string, matterId: string, detail: Record<string, unknown>): void {
    try {
      audit(db, identity, action, "matter", matterId, sha256Hex(JSON.stringify(detail)), keyctx);
    } catch {
      // 审计写入失败不影响界面渲染（签名链另有告警）
    }
  }
  /** 窗口收尾：有还原就记一条带条数的审计（到期、内核关闭时各调用一次，只记一次）。 */
  function closeRestoreWindow(m: RestoreWindow): void {
    if (m.closed) return;
    m.closed = true;
    if (m.restored > 0 || m.throttled) safeAudit(m.identity, "matter.tokens_restored", m.matterId, { calls: m.calls, restored: m.restored, throttled: m.throttled, window_start: new Date(m.windowStart).toISOString() });
  }
  /**
   * 本分钟的计量窗口（复核 B3-A15）：窗口内第一次还原即预写一条“开始还原”审计（进程中途退出也留有记录）；
   * 到期（定时器，不阻止进程退出）或内核关闭时补记条数。
   */
  function restoreWindow(identity: Identity, matterId: string): RestoreWindow {
    const key = `${identity.userId}\u0000${matterId}`;
    const cur = restoreMeter.get(key);
    if (cur && Date.now() - cur.windowStart < 60_000) return cur;
    if (cur) closeRestoreWindow(cur);
    const m: RestoreWindow = { windowStart: Date.now(), calls: 0, restored: 0, started: false, throttled: false, closed: false, identity, matterId };
    restoreMeter.set(key, m);
    const t = setTimeout(() => {
      if (restoreMeter.get(key) === m) restoreMeter.delete(key);
      closeRestoreWindow(m);
    }, 60_000);
    t.unref?.();
    return m;
  }
  deps.onShutdown?.(() => {
    for (const m of restoreMeter.values()) closeRestoreWindow(m);
    restoreMeter.clear();
  });
  const searchMeter = new Map<string, SearchWindow>();
  const closeSearchWindow = (w: SearchWindow) => {
    if (w.closed) return;
    w.closed = true;
    if (w.restored > 0) {
      try {
        audit(db, w.identity, "search.titles_restored", "user", w.identity.userId, sha256Hex(JSON.stringify({ calls: w.calls, restored: w.restored, matters: w.matters.size, window_start: new Date(w.start).toISOString() })), keyctx);
      } catch {
        // 审计写入失败不影响搜索（签名链另有告警）
      }
    }
  };
  function searchRestoreWindow(identity: Identity): SearchWindow {
    const cur = searchMeter.get(identity.userId);
    if (cur && Date.now() - cur.start < 60_000) return cur;
    if (cur) closeSearchWindow(cur);
    const w: SearchWindow = { start: Date.now(), calls: 0, restored: 0, matters: new Set(), identity, closed: false };
    searchMeter.set(identity.userId, w);
    const t = setTimeout(() => {
      if (searchMeter.get(identity.userId) === w) searchMeter.delete(identity.userId);
      closeSearchWindow(w);
    }, 60_000);
    t.unref?.();
    return w;
  }
  deps.onShutdown?.(() => {
    for (const w of searchMeter.values()) closeSearchWindow(w);
    searchMeter.clear();
  });

  /**
   * 这台电脑（本律所）放过诉讼示例没有（含已移除的；放过就不再提示）。删除后事项名会被擦除，所以也按条数认：
   * 诉讼示例上线后两件示例一起放入，放过两件即放过诉讼示例。
   */
  const litigationSampleOffered = (id: Identity): boolean => {
    const r = db.get<{ n: number; lit: number }>(
      `SELECT COUNT(*) AS n, SUM(CASE WHEN m.title = ? THEN 1 ELSE 0 END) AS lit FROM sample_matters s JOIN matters m ON m.matter_id = s.matter_id WHERE m.tenant_id = ?`,
      [LIT_SAMPLE_TITLE, id.tenantId],
    );
    return !!r && (r.n >= 2 || (r.lit ?? 0) > 0);
  };
  /**
   * 诉讼线示例（Z3 #27）：四份合成材料，再在本机按规则跑一次“整理案卷”（确定性流程，不调用 AI、不联网）；
   * 整理失败不影响放入——材料还在，律师可以自己点“整理案卷”（示例说明按整理任务的状态写，余项续复核 RC-B-13）。
   */
  async function installLitigationSample(id: Identity): Promise<string> {
    const lit = (await api["matters.create"]!({ title: LIT_SAMPLE_TITLE, stance: "原告", client_name: "丁贸易有限公司（示例）", counterparty: "戊制造有限公司（示例）", consent_status: "not_required" }, id)) as { matter: { matter_id: string } };
    const litId = lit.matter.matter_id;
    db.run(`INSERT INTO sample_matters (matter_id) VALUES (?)`, [litId]);
    const litDocs: string[] = [];
    for (const f of litigationSampleMaterials()) {
      const d = (await api["materials.import"]!({ matter_id: litId, filename: f.filename, data_base64: f.data.toString("base64"), mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, id)) as { document_version_id: string };
      db.run(`INSERT INTO document_roles (document_version_id, matter_id, role, set_by) VALUES (?,?,?,?)`, [d.document_version_id, litId, "ours", id.userId]);
      litDocs.push(d.document_version_id);
    }
    try {
      const est = (await api["runs.estimate"]!({ matter_id: litId, scenario: "s2.case_file", document_version_ids: litDocs, issues: LIT_SAMPLE_ISSUES }, id)) as { estimate_id?: string };
      if (est.estimate_id) await api["runs.start"]!({ matter_id: litId, estimate_id: est.estimate_id, idempotency_key: `sample-casefile-${litId}` }, id);
    } catch {
      // 见上
    }
    audit(db, id, "sample.installed", "matter", litId, undefined, keyctx);
    return litId;
  }

  recoverEditRuns({ db });
  const docPageApiDeps: DocPageApiDeps = {
    depsOf: (id) => pageDeps(id),
    requireArtifact: (aid, id) => requireArtifact(db, aid, id),
    requireMatterWriter: (mid, id) => requireMatterWriter(db, mid, id),
    nameOf: (u, t) => personNameOf(u, t),
    isMember: (mid, u) => !!db.get(`SELECT 1 AS x FROM open_matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [mid, u]),
    aiBlock: aiBlockFor,
    audit: (id, action, objectId, detail) => audit(db, id, action, "artifact", objectId, detail === undefined ? undefined : sha256Hex(detail), keyctx),
  };
  const learned = createLearnedApi({
    depsOf: (id) => learnedDeps(id),
    pageDeps: (id) => pageDeps(id),
    requireMatterAccess: (mid, id) => requireMatterAccess(db, mid, id),
    requireMatterWriter: (mid, id) => requireMatterWriter(db, mid, id),
    requireRun: (rid, id) => requireRunAccess(db, rid, id),
    requireArtifact: (aid, id) => requireArtifact(db, aid, id),
    nameOf: (u, t) => personNameOf(u, t),
    skillVersion: (sid) => (deps.skills?.ok ? (deps.skills.skills.find((x) => x.id === sid)?.version ?? null) : null),
    skillTitle: (sid) => (deps.skills?.ok ? (deps.skills.skills.find((x) => x.id === sid)?.title ?? null) : null),
    createTeamMatter: async (title, id) => ((await api["matters.create"]!({ title, stance: "知识库", collab_scope: "team", share_basis: { basis: "other", note: "知识库：只放审过的通用要点与方法，不含案情" } }, id)) as { matter: { matter_id: string } }).matter.matter_id,
    answersOf: (rid) => ledgerAnswers(db, [rid]),
    tokenize: (mid, texts) => (tokens ? tokens.tokenizeAll(mid, [...texts]).map((r) => r.text) : [...texts]),
    chat: (id, mid, kind, messages, note, signal) => shortChat(id, mid, kind, messages, note, signal),
    aiBlock: aiBlockFor,
    audit: (id, action, objectId, detail) => audit(db, id, action, "learned", objectId, detail === undefined ? undefined : sha256Hex(detail), keyctx),
  });
  const api: Record<string, Handler> = {
    ...mattersHandlers(cx),
    ...firmHandlers(cx),
    ...materialsHandlers(cx),
    ...runsHandlers(cx),

    // 成果页（V55 B1a/B1b）：drafts.* / requests.* / suggestions.*
    ...createDocPageApi(docPageApiDeps),
    // V55 C2、C4：Word 导回、两版合并
    ...createWordImportApi({ ...docPageApiDeps, requireMatterAccess: (mid, id) => requireMatterAccess(db, mid, id) }),

    // V55 恢复第 3 项：事项里随时说一句话、记录里合并对话与任务
    ...createMatterAskApi(askDeps()),

    // V55 B2a/B2b/B1b 甲：争点、对方文书对照、签发两区、对外版导出
    ...createMatterPageApi({
      depsOf: (id) => matterPageDeps(id),
      requireArtifact: (aid, id) => requireArtifact(db, aid, id),
      requireMatterAccess: (mid, id) => requireMatterAccess(db, mid, id),
      requireMatterWriter: (mid, id) => requireMatterWriter(db, mid, id),
      requireIssuer: (mid, id) => requireIssuerRole(db, mid, id),
      canSign: (mid, id) => issuerNow(mid, id),
      nameOf: (u, t) => personNameOf(u, t),
      isMember: (mid, u) => !!db.get(`SELECT 1 AS x FROM open_matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [mid, u]),
      aiBlock: aiBlockFor,
      assertExportAllowed: (a) => {
        assertNotRevokedForExport("导出对外版");
        assertExportAllowed(lawdb, db, a.run_id);
      },
      saveTo: (path, bytes) => writeExportFile(path, bytes, config.workspaceDir),
      procDue: (mid, id) => ((api["deadlines.board"]!({ matter_id: mid }, id) as any).deadlines as any[]).filter((x) => !x.blind && x.status === "open"),
      audit: (id, action, objectId, detail) => audit(db, id, action, "artifact", objectId, detail === undefined ? undefined : sha256Hex(detail), keyctx),
    }),

    // V55 恢复第 8 项：签发后另存到律所指定的文件夹
    ...createArchiveApi({
      db,
      appData: appDataRoot(config.workspaceDir),
      newId: () => `arc_${randomUUID()}`,
      now: nowIso,
      today: () => localToday(),
      firmLayout: () => deps.governance?.archiveLayout() ?? null,
      requireArtifact: (aid, id) => requireArtifact(db, aid, id),
      requireMatterWriter: (mid, id) => requireMatterWriter(db, mid, id),
      assertAllowed: (a) => {
        assertNotRevokedForExport("另存成果");
        assertExportAllowed(lawdb, db, a.run_id);
      },
      internal: (a, id) => internalCopy(a, id, exportFileOf(a, id, { restore: true, asDocx: true })),
      external: (a, id) => buildExternal(matterPageDeps(id), a, id.userId, { form: "clean" }),
      recordExternal: (a, id, f) => recordExport(matterPageDeps(id), a, id.userId, { ...f, form: "clean", baseline: null, visibleLabel: true }),
      audit: (id, action, kind, objectId, detail) => audit(db, id, action, kind, objectId, sha256Hex(detail), keyctx),
    }),

    // V55 恢复第 8 项：客服那边还留着这台电脑传的哪些诊断包，自己可以删
    ...createSupportPackagesApi({
      support: () => (gate?.supportConfigured && deps.controlPlane ? { token: () => deps.controlPlane!.supportToken(), send: (r) => gate!.support(r) } : null),
      audit: (id, action, objectId) => audit(db, id, action, "support_upload", objectId, undefined, keyctx),
    }),

    // V55 A5/A5b：期限总表、送达登记、第二人确认、待办指派、首页要处理的
    ...createBoardApi({
      depsOf: (id) => matterPageDeps(id),
      requireMatterAccess: (mid, id) => requireMatterAccess(db, mid, id),
      requireMatterWriter: (mid, id) => requireMatterWriter(db, mid, id),
      nameOf: (u, t) => personNameOf(u, t),
      today: () => localToday(),
      relaxed: (id, type) => singleConfirmAllowed(governanceBody(db, id.tenantId), type),
      remind: (id, mid, d) => remindForDeadline(id, mid, d),
      saveTo: (path, bytes) => writeExportFile(path, bytes, config.workspaceDir),
      audit: (id, action, objectId, detail) => audit(db, id, action, "matter", objectId, detail === undefined ? undefined : sha256Hex(detail), keyctx),
    }),

    // V55 恢复范围第 2 项：分析台二期（后台读材料、证据、要件与证明、下一步、风险评估）
    ...createAnalysisApi({
      depsOf: analysisDeps,
      reader,
      requireMatterAccess: (mid, id) => requireMatterAccess(db, mid, id),
      requireMatterWriter: (mid, id) => requireMatterWriter(db, mid, id),
      aiBlock: aiBlockFor,
      sensitive: sensitiveMatter,
      readAheadDefault: () => deps.governance?.materialReadAhead() ?? false,
      chat: async (id, mid, system, user, note, signal, subject) => (await shortChat(id, mid, "analysis", [{ role: "system", content: system }, { role: "user", content: user }], note, signal, subject, subject ? "low" : null)).content,
      nameOf: (u, t) => personNameOf(u, t),
      audit: (id, action, objectId, detail) => audit(db, id, action, "matter", objectId, detail === undefined ? undefined : sha256Hex(detail), keyctx),
    }),

    ...createBatchApi({
      depsOf: analysisDeps,
      pool: batchPool,
      requireMatterAccess: (mid, id) => requireMatterAccess(db, mid, id),
      requireMatterWriter: (mid, id) => requireMatterWriter(db, mid, id),
      aiBlock: aiBlockFor,
      nameOf: (u, t) => personNameOf(u, t),
      audit: (id, action, objectId, detail) => audit(db, id, action, "matter", objectId, detail === undefined ? undefined : sha256Hex(detail), keyctx),
    }),

    // V55 B3/C3/R-29/R-31：学到的东西与知识库
    ...learned.api,

    // 案卷文件夹（第 48 批）：materials.link_folder / sync_folder / unlink_folder / search——每份文件照常走 materials.import
    ...createFirmGovernanceApi({
      db,
      service: deps.firmGov ?? null,
      call: deps.controlPlane ? (m, p, b) => deps.controlPlane!.request(m, p, b) : null,
      requireMatterAccess: (mid, who) => requireMatterAccess(db, mid, who),
      requireMatterOwner: (mid, who, why) => requireMatterOwner(db, mid, who, why),
      requireMatterWriter: (mid, who) => requireMatterWriter(db, mid, who),
      anonIdOf: (mid) => deps.governance?.anonIdOf(mid) ?? null,
      nameOf: (u, t) => personNameOf(u, t),
      chainDeps,
      audit: (who, action, kind, objectId, detail) => audit(db, who, action, kind, objectId, detail, keyctx),
      verifyLedger: async () => keyctx.signer.verifyChainAsync(),
      sign: (bytes) => keyctx.device.signer.signSync(bytes),
      deviceId: keyctx.device.deviceId,
      saveTo: (path, bytes) => writeExportFile(path, bytes, config.workspaceDir),
    }),
    ...createMatterFolderApi({
      db,
      workspaceDir: config.workspaceDir,
      ownDeviceId: keyctx.device.deviceId,
      requireMatterAccess: (mid, id) => requireMatterAccess(db, mid, id),
      requireMatterWriter: (mid, id, opts) => requireMatterWriter(db, mid, id, opts),
      importFile: async (a, id) => (await api["materials.import"]!({ matter_id: a.matterId, path: a.path, filename: a.filename, mime: a.mime, sha256: a.sha256, dedupe: false }, id)) as { document_version_id: string },
      audit: (id, action, kind, objectId, detailHash) => audit(db, id, action, kind, objectId, detailHash, keyctx),
    }),
    ...reviewHandlers(cx),
    ...accountHandlers(cx),
    ...workspaceHandlers(),
    // V55 恢复第 8 项：新电脑登录的二次确认（个人工作室；云端没有这项能力时回 supported: false）
    ...createNewDeviceConfirmApi({
      features: async () => (deps.controlPlane && deps.account ? ((await deps.account.features?.()) ?? null) : null),
      personal: () => deps.account?.meta?.()?.workspace_kind === "personal",
      account: async (m, path, body) => {
        const cp = requireCpAccount();
        return accountCp(() => cp.account(m, path, body));
      },
      audit: (id, action, objectId) => audit(db, id, action, "device", objectId, undefined, keyctx),
    }),
    ...membersHandlers(cx),
  };

  /** 成果所属任务的方法与“你来核对”清单（v9.2 §4.4；Y4 §5 D-3）：复核页显示与签发记录同一份。 */
  function lawyerChecklistOf(runId: string | null): { skillId: string | null; items: string[] } {
    let skillId: string | null = null;
    if (runId) {
      const r = db.get<{ scenario: string; input_snapshot: string | null }>(`SELECT scenario, input_snapshot FROM runs WHERE run_id = ?`, [runId]);
      const snap = parseJson<any>(r?.input_snapshot ?? "{}", {});
      skillId = typeof snap.skill === "string" ? snap.skill : r?.scenario === "s1.contract_review" ? "contract-review" : r?.scenario === "s1b.draft_compare" ? "redraft-review" : null;
    }
    const sk = deps.skills;
    return { skillId, items: skillId && sk?.ok ? skillQualityChecklist(sk.dir, skillId) : [] };
  }

  function egressSummaryOf(runId: string): Record<string, unknown> {
    const recs = egress.listRecords({ runId });
    const totalChars = recs.reduce((n, r) => n + r.chars, 0);
    const external = recs.filter((r) => r.destination_kind !== "mock_local");
    return {
      records: recs.length,
      external_sends: external.length,
      total_chars: totalChars,
      note: external.length === 0 ? "本任务未向律所侧之外发送任何内容" : `本任务外发 ${external.length} 次（详见数据去向卡）`,
    };
  }

  function requireIssuerRole(db2: KernelDb, matterId: string, id: Identity): string {
    // 第 74 批：已被移出的成员不能签发（原来没看 removed_at）
    const row = db2.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matterId, id.userId]);
    const role = row?.matter_role;
    if (!role) throw forbidden("你不是该事项成员");
    if (!["owner", "issuer"].includes(role)) throw forbidden("签发需要事项签发人/负责人角色（经办律师可申请签发）");
    return role;
  }

  /** 第 74 批（D-327）：复核进度里写同事姓名前把名单取一次（两分钟内取过的直接用；连不上用缓存；都没有也不挡）。 */
  async function warmRoster(id: Identity): Promise<void> {
    try {
      await loadRoster(id, 120_000);
    } catch {
      cachedRoster(id);
    }
  }

  /** 第 74 批（D-327）：本人此刻在这个事项里是不是负责人或可签发（不抛错）。 */
  function issuerNow(matterId: string, id: Identity): boolean {
    try {
      requireIssuerRole(db, matterId, id);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 第 74 批（D-327）：团队共享事项的复核人候选——本事项在册的负责人与可签发成员（已离开团队的不算），负责人在前。
   * 名字取同事名单（缓存），再取本机记的姓名；取不到为 null（界面写“本所同事”）。
   */
  function reviewCandidates(matterId: string, id: Identity): { user_id: string; name: string | null; role: string; is_me: boolean }[] {
    const roster = cachedRoster(id)?.members ?? [];
    const left = new Set(roster.filter((m) => m.status !== "active").map((m) => m.user_id));
    return db
      .all<{ user_id: string; matter_role: string }>(
        `SELECT user_id, matter_role FROM matter_members WHERE matter_id = ? AND removed_at IS NULL AND matter_role IN ('owner','issuer')
          ORDER BY CASE matter_role WHEN 'owner' THEN 0 ELSE 1 END, added_at, user_id`,
        [matterId],
      )
      .filter((r) => r.user_id !== "node_service" && !left.has(r.user_id))
      .map((r) => ({ user_id: r.user_id, name: realNameOf(r.user_id, id.tenantId), role: r.matter_role, is_me: r.user_id === id.userId }))
      // 缺省交给别人签：起草的人自己签，等于没有第二双眼睛
      .sort((a, b) => Number(a.is_me) - Number(b.is_me));
  }

  /** 第 74 批（D-327）：复核页的团队复核进度（个人事项 null）。 */
  function reviewFlowOut(art: { artifact_version_id: string; matter_id: string; sha256: string; status: string }, id: Identity): Record<string, unknown> | null {
    if (!isTeamMatter(db, art.matter_id)) return null;
    const f = deriveReviewFlow(chainDeps(id), art);
    const who = (u: string | null) => (u ? { user_id: u, name: realNameOf(u, id.tenantId), is_me: u === id.userId } : null);
    const myRole = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [art.matter_id, id.userId])?.matter_role ?? null;
    const cands = reviewCandidates(art.matter_id, id);
    const mine = f.submitted_by === id.userId || SIGN_ROLES.has(myRole ?? "");
    return {
      team: true,
      my_role: myRole,
      can_sign: SIGN_ROLES.has(myRole ?? ""),
      candidates: cands,
      default_assignee: cands[0]?.user_id ?? null,
      submitted_by: who(f.submitted_by),
      submitted_at: f.submitted_at,
      submit_note: f.submit_note,
      assignee: who(f.assignee_id),
      approved_by: who(f.approved_by),
      approved_at: f.approved_at,
      returned_by: who(f.returned_by),
      returned_at: f.returned_at,
      return_note: f.return_note,
      withdrawn_by: who(f.withdrawn_by),
      sent_by: who(f.sent_by),
      sent_at: f.sent_at,
      // 核对不通过、没计入的签发或复核记录条数（伪造、签的人当时不是负责人 / 可签发等），已记同步告警
      invalid: f.invalid.length,
      pending: f.pending,
      can_reassign: art.status === "pending_review" && mine && myRole !== "viewer",
      can_withdraw: art.status === "pending_review" && mine && myRole !== "viewer",
    };
  }

  /** 交给谁复核：须是候选之一；没给时取第一位负责人。 */
  function reviewAssignee(matterId: string, raw: unknown, id: Identity): string {
    const cands = reviewCandidates(matterId, id);
    if (cands.length === 0) throw new DomainError("conflict", "这个事项里没有能复核签发的同事（负责人或“一起办 · 可签发”）：请负责人在事项成员里设一位", 409, { reason: "no_reviewer" });
    if (raw === undefined || raw === null || raw === "") return cands[0]!.user_id;
    const hit = cands.find((c) => c.user_id === String(raw));
    if (!hit) throw validation("只能交给本事项的负责人或“一起办 · 可签发”的同事复核", { reason: "assignee_not_signer" });
    return hit.user_id;
  }

  /** 律所管理员（成员角色）：告警确认、公钥变更核对。 */
  /** V55 G1a：本所给团队事项定的保留期（天）；没定、个人事项为 null。 */
  function retentionDays(collabScope: string, tenantId: string): number | null {
    return collabScope === CollabScope.team ? (governanceBody(db, tenantId)?.retention_default_days ?? null) : null;
  }

  /** V55 G0⑥：团队事项的删除、解除保全，没有本所风控的有效确认记录就拒绝（判断在内核；界面的按钮状态只是提示）。 */
  function requireSecondPerson(matter: { matter_id: string; collab_scope: string }, action: "delete" | "release_hold", id: Identity): ConfirmedMatterAction | null {
    if (!deps.needsSecondPerson?.(matter.collab_scope)) return null;
    const g = gateOf(chainDeps(id), { tenantId: id.tenantId, matterId: matter.matter_id, action, actor: id.userId });
    if (!g.ok) throw confirmationError(action, g.reason);
    audit(db, id, `matter.${action}_confirmed_by`, "matter", matter.matter_id, sha256Hex(`${g.confirmation.id}:${g.confirmation.confirmed_by}`), keyctx);
    return g.confirmation;
  }

  function requireFirmAdmin(id: Identity): void {
    const role = db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId])?.role;
    if (role !== "firm_admin" && role !== "partner") throw forbidden("需要律所管理员或合伙人角色");
  }

  /**
   * 管理员设备（阶段 6；第 02 篇 §9.11：放宽类策略与连接器登记须管理员设备签名）：成员角色为律所管理员，且本机设备证书角色为 admin
   * （证书由律所根签发；控制面不能自造）。未配置控制面时这些操作不可用。
   */
  function requireAdminDevice(id: Identity): void {
    const role = db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId])?.role;
    if (role !== "firm_admin") throw forbidden("需要律所管理员角色");
    if (keyctx.device.cert.role !== "admin") throw forbidden("本设备不是管理员设备（设备证书角色须为 admin）");
    if (!deps.controlPlane) throw new DomainError("provider_unavailable", edition === "trial" ? "试用版不提供律所策略的起草与发布" : "这台电脑没有连接中软服务：律所策略的起草、签名与发布不可用", 503);
  }

  /** 退出模式（第 02 篇 §10、§9.13）下不可用的动作：模型、同步、新任务与签发（复核 S6-A04、S6-B10）。 */
  /** 被律所停用的电脑不再把事项导出成明文（复核 R15A-04：与备份、恢复包同一口径；许可到期等其他退出原因不拦导出）。 */
  /**
   * 成果的可外传形态（下载、导出 PDF、导出对外版共用）：核对登记 hash → 还原代号 → 套文书版式。不加内部稿标识（由调用方加）。
   * bytes 可给：对外版由修订比较另行生成的字节（仍是令牌形态），照同一规则还原与套版式。
   */
  /** 本产品生成的 Word 套本机文书版式：递交法院、仲裁机构的与当事人文书不套函头与律所模板（第 28 批、第 35 批 A-08）。 */
  function styledForExport(tenantId: string, filename: string, docx: Buffer): { bytes: Buffer; digest: string | null } {
    if (!/\.docx$/i.test(filename) || !isHouseStyled(docx)) return { bytes: docx, digest: null };
    const { style, template, digest } = houseStyleFor(db, tenantId, config.activation?.firm_name ?? null);
    return { bytes: isCourtFiling(filename) ? restyleDocx(docx, courtFilingStyle(style), null) : isPartyDocument(filename) ? restyleDocx(docx, partyDocumentStyle(style), null) : restyleDocx(docx, style, template), digest };
  }

  /** V55 G0③：下载与另存的一律是内部稿——看得见的一行标识加文件属性里的隐式记录；对外版只从签发后的导出流程出。 */
  function internalCopy(art: any, id: Identity, f: { filename: string; bytes: Buffer }): { filename: string; bytes: Buffer } {
    // 处理过的意见：Word 里对应的批注标“已解决”，不删除（06 §5.3）
    const src = /\.docx$/i.test(f.filename) ? resolveComments(f.bytes, resolvedCommentKeys(pageDeps(id), art)) : f.bytes;
    const m = markInternal(f.filename, src, { produceId: produceIdOf(art.artifact_version_id), baseline: art.artifact_version_id });
    // 加不了标识的格式（PDF、图片、CSV）写在文件名上
    return { bytes: m.bytes, filename: m.visible ? f.filename : f.filename.replace(/(\.[A-Za-z0-9]{1,8})?$/, (ext) => `（AI 辅助·内部稿）${ext}`) };
  }
  function exportFileOf(art: any, id: Identity, o: { restore: boolean; asDocx: boolean; bytes?: Buffer; filename?: string }): { filename: string; bytes: Buffer; stored: Buffer; restored: number; unresolved: number } {
    const stored = blobs.read(String(art.storage_uri));
    if (sha256Hex(stored) !== art.sha256) throw new DomainError("hash_mismatch", "成果文件 hash 与登记不符（完整性校验失败）", 500);
    const buf = o.bytes ?? stored;
    let filename = o.filename ?? String(art.filename);
    const r = tokens && o.restore ? restoreArtifactBytes(filename, buf, (t) => tokens.restore(art.matter_id, t)) : null;
    if (r?.changed || (r && r.unresolved.length > 0)) {
      audit(db, id, "artifact.exported", "artifact", art.artifact_version_id, sha256Hex(JSON.stringify({ restored: r.restored, unresolved: r.unresolved.length })), keyctx);
    }
    let out = r?.changed ? r.bytes : buf;
    // 文件名也是令牌形态（助手拟的标题带当事人名，第 35 批 R3：“关于〔自然人·…〕劳动合同解除……意见书.docx”）：导出时同样还原，去掉文件名不允许的字符
    if (tokens && o.restore && filename.includes("〔")) {
      const named = tokens.restore(art.matter_id, filename);
      if (named.restored > 0) filename = named.text.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim() || filename;
    }
    // 文书版式（B-4）：导出时套本机的函头、字体与律所模板——本产品生成的 Word 重新套版式；Markdown / 文本成果可“下载 Word”。预览不套
    if (o.restore) {
      const { style, template, digest } = houseStyleFor(db, id.tenantId, config.activation?.firm_name ?? null);
      let styled = false;
      const s = styledForExport(id.tenantId, filename, out);
      if (s.digest) {
        out = s.bytes;
        styled = true;
      } else if (o.asDocx && /\.(md|markdown|txt)$/i.test(filename)) {
        out = createStyledDocx(markdownToBlocks(out.toString("utf8")), style, template);
        filename = filename.replace(/\.(md|markdown|txt)$/i, ".docx");
        styled = true;
      }
      if (styled) audit(db, id, "artifact.styled", "artifact", art.artifact_version_id, digest, keyctx);
    }
    return { filename, bytes: out, stored, restored: r?.restored ?? 0, unresolved: r?.unresolved.length ?? 0 };
  }

  /** 文件属性里的产出编号：成果编号的摘要，不含事项信息。 */
  const produceIdOf = (artifactVersionId: string): string => sha256Hex(`kwl-produce|${artifactVersionId}`).slice(0, 32);

  function assertNotRevokedForExport(what: string): void {
    const exit = deps.governance?.exitMode();
    if (exit?.code === "device_revoked") throw new DomainError("exit_mode", `这台电脑已被律所停用：${what}不可用。电脑上已有的内容请按律所制度处理`, 403);
  }

  function assertNotExitMode(what: string): void {
    const exit = deps.governance?.exitMode();
    if (exit) throw new DomainError("exit_mode", `${exit.message}（${what}不可用）`, 403);
  }

  /**
   * 控制面调用的错误换成人话（第 46 批：原来不认识的代码写“控制面：<代码>”）。按代码映射（account-session.ts controlPlaneErrorText），
   * 不认识的一律“中软服务暂时不可用，请稍后重试”；原始代码只进日志与 detail.reason（诊断用）。要重新登录的另给原因码，界面据此出登录框。
   */
  async function cpCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof DomainError) throw e;
      const msg = String((e as Error)?.message ?? e);
      // 本机核验类拒绝（草稿摘要不符、已过时、签名人核验不过等）由客户端直接写成中文说明：原样给出
      if (!/^[a-z0-9_]{1,60}$/.test(msg) && /[\u4e00-\u9fff]/.test(msg) && !/[A-Za-z]{4,}/.test(msg)) throw new DomainError("provider_unavailable", msg.slice(0, 200), 502, { reason: "local_check" });
      const code = /^[a-z0-9_]{1,60}$/.test(msg) ? msg : "other";
      if (/^session_|^account_disabled$/.test(code)) throw new DomainError("validation", accountErrorText(code), 401, { reason: code });
      if (code === "no_seat" || code === "cap_invalid") throw new DomainError("validation", controlPlaneErrorText(code), 400, { reason: code });
      if (code === "rate_limited") throw new DomainError("rate_limited", controlPlaneErrorText(code), 429, { reason: code });
      if (CP_RULE_REJECTIONS.has(code)) throw new DomainError("conflict", controlPlaneErrorText(code), 409, { reason: code });
      slog.event("KERNEL_ACCOUNT_CALL_FAILED", { reason: code }); // 控制面调用失败与账号接口共用这条事件（只记代码）
      const text = code === "client_outdated" && deps.controlPlane?.clientOutdated()?.team ? controlPlaneErrorText("client_upgrade_required", { min_version: deps.controlPlane.clientOutdated()?.min_version ?? null }) : controlPlaneErrorText(code, { min_version: deps.controlPlane?.clientOutdated()?.min_version ?? null });
      const status = code === "client_outdated" || code === "client_upgrade_required" ? 426 : code === "admin_required" || code === "firm_role_required" || code === "firm_root_device_required" || code === "device_revoked" || code === "staff_client_forbidden" ? 403 : 502;
      throw new DomainError(status === 502 ? "provider_unavailable" : "validation", text, status, { reason: code });
    }
  }

  /** 发起任务前的检查（第 46 批）：登录、客户端版本、缓存的用量视图。viaGateway = 这个任务经中软转发调用 AI。 */
  function launchHintOf(viaGateway: boolean): LaunchHint | null {
    if (!viaGateway || !deps.controlPlane) return null;
    return launchCheck({ viaGateway, accountProblem: deps.account?.problem() ?? null, clientOutdated: deps.controlPlane.clientOutdated(), quota: deps.controlPlane.cachedQuota(), now: Date.now() });
  }

  /**
   * 第 71 批（V45，D-298）：本档案的账号在这台已登记的电脑上重新登录、而别的电脑同时登录已满——记下这次会话（内存、10 分钟），
   * 给界面一份可选的电脑列表（与换账号、新电脑同一形状：devices / device_limit / limit_kind / this_device / can_signout / can_unbind）。
   */
  function sameAccountLimit(token: string, onb: Record<string, any>, acc: Record<string, any> = {}): DomainError {
    deps.account?.holdLimitSession?.(token, true);
    const f = deps.account?.cloudDeviceFeatures?.() ?? { unbind: false, signout: false };
    const devices = Array.isArray(onb.devices) ? onb.devices.slice(0, 20) : [];
    const n = Number.isSafeInteger(onb.device_limit) && onb.device_limit > 0 && onb.device_limit <= 99 ? (onb.device_limit as number) : null;
    return new DomainError("conflict", onboardingStateText("device_limit"), 409, {
      reason: "device_limit",
      devices,
      ...(n ? { device_limit: n } : {}),
      ...(onb.limit_kind === "signed_in" || onb.limit_kind === "registered" ? { limit_kind: onb.limit_kind } : {}),
      ...(typeof onb.this_device === "string" ? { this_device: onb.this_device } : {}),
      // 本档案的电脑重新登录：云端新版本一定支持让出（这条路径只在新云端出现）；旧云端不会答 device_limit
      can_signout: true,
      ...(f.unbind ? { can_unbind: true } : {}),
      same_account: true,
      // 第 71 批：称呼本人用姓名与打码手机号（不用邮箱）
      account: { name: typeof acc.name === "string" ? acc.name.slice(0, 80) : null, phone: typeof acc.phone === "string" && /^[0-9*+ ]{7,20}$/.test(acc.phone) ? acc.phone : null },
    });
  }
  /**
   * 第 76 批（D-356 + 独立复核 P2-1/P2-2）：用刚登录的会话重新登记这台电脑；证书被云端拒（cert_invalid）时恢复同一台电脑的云端凭据。
   * 连不上、超时这类暂时性失败各再试一次（隔 1.5 秒）。云端功能清单取不到时照样试恢复（原来当成“不支持”，说成要联系管理员）；
   * 旧云端没有恢复接口（404）才说不支持。返回登记结果；device_limit 带电脑列表（detail / 抛出的 cpDetail）由调用方出选择。
   */
  async function reverifyOrRecover(cp: ControlPlaneClient, token: string, aid: string): Promise<{ ok: true } | { ok: false; code: string; detail?: Record<string, unknown> }> {
    const pause = () => new Promise<void>((r) => setTimeout(r, REVERIFY_RETRY_MS).unref?.());
    let registered = await cp.reverifyDevice(token);
    if (!registered.ok && isTransientCpCode(registered.code)) {
      await pause();
      registered = await cp.reverifyDevice(token);
    }
    if (registered.ok || registered.code !== "cert_invalid") return registered;
    const fs = (await deps.account?.features?.().catch(() => null)) ?? null;
    if (fs && !fs.includes("device_credential_recovery")) return { ok: false, code: "device_recovery_unavailable" };
    for (let attempt = 0; ; attempt++) {
      try {
        await cp.recoverDevice(token, aid);
        return { ok: true };
      } catch (e) {
        const code = String((e as { code?: unknown })?.code ?? "");
        if (code === "not_found" || code === "http_404") return { ok: false, code: "device_recovery_unavailable" };
        if (attempt === 0 && isTransientCpCode(code)) {
          await pause();
          continue;
        }
        throw e;
      }
    }
  }

  /** 第 71 批：让出 / 移除一台之后，用那次会话带本机签名取 onboarding——有名额即 ready（云端把会话绑到这台电脑），在本档案里完成登录。 */
  async function continueSameAccount(cp: ControlPlaneClient, token: string, id: Identity, done: string): Promise<Record<string, unknown>> {
    let o: Record<string, any>;
    const pending = deps.account?.session();
    try {
      if (pending?.token === token && pending.device_pending) {
        const registered = await reverifyOrRecover(cp, token, pending.aid);
        if (!registered.ok) {
          if (registered.code === "device_limit" && registered.detail) throw sameAccountLimit(token, registered.detail, pending);
          throw Object.assign(new Error(registered.code), { code: registered.code });
        }
      }
      o = await cp.confirmSessionBinding(token);
    } catch (e) {
      if (e instanceof DomainError) throw e;
      const detail = e as { code?: string; cpDetail?: Record<string, unknown> };
      if (detail.code === "device_limit" && detail.cpDetail) throw sameAccountLimit(token, detail.cpDetail, pending ?? {});
      const code = String(detail.code ?? "error");
      throw new DomainError("provider_unavailable", `${done}；${accountErrorText(code)}`, 502, { reason: code, freed: true });
    }
    const onb = (o.onboarding ?? {}) as Record<string, any>;
    const acc = (o.account ?? {}) as Record<string, any>;
    // 让出之后又被别的电脑占上：再选一次（云端已给新的一次性票据）
    if (onb.state === "device_limit") throw sameAccountLimit(token, onb, acc);
    if (onb.state !== "ready") throw new DomainError("conflict", onboardingStateText(String(onb.state ?? ""), { admin: acc.role === "admin" }), 409, { reason: /^[a-z_]{1,40}$/.test(String(onb.state ?? "")) ? String(onb.state) : "unknown" });
    deps.account?.clearLimitSession?.();
    deps.account!.save({ token, aid: String(acc.aid ?? ""), email: String(acc.email ?? ""), name: String(acc.name ?? ""), tid: id.tenantId, role: String(acc.role ?? ""), ...(maskedPhoneOrNull(acc.phone) ? { phone: String(acc.phone) } : {}) });
    deps.account!.clearProblem();
    audit(db, id, "account.login", "user", id.userId, undefined, keyctx);
    void cp.sync().catch(() => undefined);
    return { ok: true, account: { email: acc.email, name: acc.name, role: acc.role } };
  }

  function requireCpAccount(): ControlPlaneClient {
    if (!deps.controlPlane || !deps.account) throw validation(edition === "trial" ? "试用版不需要登录账号" : "这台电脑没有连接中软账号服务，不能登录：请联系律所 IT 或中软客服");
    return deps.controlPlane;
  }
  /** 账号接口的错误换成律师话（控制面的原话只在密码规则、锁定剩余时间这类场合采用）。 */
  async function accountCp<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      // 第 68 批：本机已经说清原因的（如换账号时电脑数已满）原样给界面，不再按云端代码重译
      if (e instanceof DomainError) throw e;
      // 第 46 批：与待激活模式（onboarding.accountCall）共用一处映射（account-session.ts accountFailure）
      const code = String((e as { code?: unknown })?.code ?? (e as Error)?.message ?? "error");
      const cpMessage = (e as { cpMessage?: unknown })?.cpMessage;
      const minVersion = (e as { minVersion?: unknown })?.minVersion;
      const ra = (e as { retryAfter?: unknown })?.retryAfter;
      const retry = Number.isSafeInteger(ra) && (ra as number) > 0 ? (ra as number) : null;
      const f = accountFailure(code, typeof cpMessage === "string" ? cpMessage : null, { min_version: typeof minVersion === "string" ? minVersion : null, retry_after_s: retry });
      throw new DomainError(f.fault, f.text, f.status, { reason: f.reason, ...(retry ? { retry_after_s: retry } : {}) });
    }
  }
  function clientInfo(): { version: string | null; platform: string } {
    return { version: config.env.ZR_APP_VERSION ?? null, platform: process.platform === "win32" || process.platform === "darwin" ? process.platform : "linux" };
  }

  function requireMatterOwner(db2: KernelDb, matterId: string, id: Identity, msg = "成员变更需要事项负责人角色"): void {
    const row = db2.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matterId, id.userId]);
    if (row?.matter_role !== "owner") throw forbidden(msg);
  }

  // ─── 第 73 批（V47，D-307～D-309，契约 02 §2）：团队共享事项的前置条件、同事名单与成员视图 ───

  /** 本批契约错误码（@zr-legal/domain FaultCode 第 73 批的五项；界面按 code 分辨，原因在 detail.reason）。 */
  function teamFault(code: Extract<FaultCode, "team_scope_unavailable" | "member_not_in_team" | "roster_unavailable" | "scope_irreversible" | "team_scope_conflict">, msg: string, status = 409, detail?: Record<string, unknown>): DomainError {
    return new DomainError(code, msg, status, detail);
  }
  /** 第 74 批安全修复 FX2（SR-P3-5）：新设为团队共享却没有给共享依据（400；detail.reason 同 code，便于界面与旧用法按 reason 判断）。 */
  function shareBasisRequired(): DomainError {
    return new DomainError("share_basis_required", "设为团队共享须同时记下共享依据：委托合同约定由本所律师团队承办、已另行告知客户并取得同意，或其他（写一句说明）", 400, { reason: "share_basis_required" });
  }

  /** 账号体系（第 44 批起）的工作空间：登录过（本机有会话）或记下过工作空间类型。旧律所体系（开通码 / 本机开发形态）不是。 */
  function accountMode(): boolean {
    return !!deps.controlPlane && !!deps.account && (!!deps.account.session() || !!deps.account.meta?.()?.workspace_kind);
  }

  /** 这台电脑的证书是谁签的（与 kernel.status.device_issuer 同一口径）。 */
  function myIssuer(): "firm_root" | "account_ca" {
    return deps.deviceShare?.issuer() ?? ((keyctx.device.cert as { issuer?: unknown }).issuer === "account_ca" ? "account_ca" : "firm_root");
  }

  /**
   * 这位成员的电脑能否接收团队共享事项：本机设备表里有至少一台在用、未墓碑的律所根签电脑（本机设备表只收律所根签的证书，
   * 账号签发钥直接登记的电脑不进表——governance.applyDirectory）；本人看这台电脑的证书。
   */
  function canReceiveOf(userId: string, id: Identity): boolean {
    if (userId === id.userId) return myIssuer() === "firm_root";
    // 第 74 批（D-313）：已离开团队的成员（签名的离开名单或同事名单）不算能接收——此后的新纪元不包给他
    if (departedNow(id).has(userId)) return false;
    // V55 G0⑧：与包密钥同一处判定——启用设备目录的租户，没进目录的电脑不算能接收
    return wrappableDevices(db, id.tenantId, [userId]).length > 0;
  }

  /**
   * 共享目录（律所自己的文件夹）同步：启用设备目录的律所不提供（V55 G0⑧ d）——目录里的段不经中继的设备核对，
   * 没有链的首同步段按成员行引导，持律所根的人离线签一台设备就能写进来。
   */
  function assertFolderSyncAllowed(id: Identity): void {
    if (firmSwitch(db, id.tenantId, "no_shared_folder_sync")) throw new DomainError("forbidden", "本所规定团队事项不走共享文件夹：请用联网同步", 403, { reason: "folder_sync_disabled" });
    if (directoryGated(db, id.tenantId)) throw new DomainError("forbidden", "本所按设备目录同步团队事项，不提供共享文件夹同步", 403, { reason: "folder_sync_disabled" });
  }

  /** 事项现有成员（按投影；没有成员链的旧路径用）。 */
  function currentMembersOf(matterId: string): string[] {
    return db.all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND removed_at IS NULL`, [matterId]).map((r) => r.user_id);
  }

  /** 第 74 批（D-313）：本机知道的离开团队的成员（签名的设备目录 + 同事名单缓存；本人除外；services/departed.ts）。 */
  /**
   * 第 74 批（修复 FX5，A·P2-4）：本机发起的负责人转让停在“等对方同步一次”、还没交完——最近一次 matter.owner_transfer_waiting（本人记的）之后
   * 没有本人的 matter.owner_transfer（交完）；本人此刻仍是负责人、同步的管理仍在本人；对方仍在事项里且是负责人。
   * peer_synced：这台电脑已收到过对方电脑在这个事项里发出的改动（只作提示——是否交得完以中软为准，点“继续交接”时再核）。
   */
  function transferPendingOf(matterId: string, id: Identity, roster: Map<string, RosterMember> | null): { to_user: string; name: string | null; my_role_after: "editor" | "viewer"; at: string; peer_synced: boolean; departed: boolean } | null {
    const w = db.get<{ audit_event_id: number; detail_hash: string | null; created_at: string }>(
      `SELECT audit_event_id, detail_hash, created_at FROM audit_events WHERE action = 'matter.owner_transfer_waiting' AND object_kind = 'matter' AND object_id = ? AND actor_id = ? ORDER BY audit_event_id DESC LIMIT 1`,
      [matterId, id.userId],
    );
    if (!w) return null;
    // 交完（matter.owner_transfer）或本人撤销了这次交接（第 74 批 FX9：matter.owner_transfer_cancelled）之后不再算待续
    if (db.get(`SELECT 1 AS x FROM audit_events WHERE action IN ('matter.owner_transfer', 'matter.owner_transfer_cancelled') AND object_kind = 'matter' AND object_id = ? AND actor_id = ? AND audit_event_id > ?`, [matterId, id.userId, w.audit_event_id])) return null;
    // detail：{to, after}（本批起）；更早只记了对方编号
    let to = String(w.detail_hash ?? "");
    let after: "editor" | "viewer" = "editor";
    try {
      const d = JSON.parse(to) as { to?: unknown; after?: unknown };
      if (d && typeof d === "object" && typeof d.to === "string") {
        to = d.to;
        if (d.after === "viewer") after = "viewer";
      }
    } catch {
      // 旧记录：detail 就是对方编号
    }
    if (!to || to === id.userId) return null;
    if (deps.shareRelay && deps.shareRelay.controllerOf(matterId) !== id.userId) return null;
    const role = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matterId, to])?.matter_role;
    if (role !== "owner") return null;
    const peerSynced = !!db.get(`SELECT 1 AS x FROM sync_segments_seen s JOIN devices d ON d.device_id = s.from_device WHERE s.matter_id = ? AND d.member_id = ? LIMIT 1`, [matterId, to]);
    // 第 74 批 FX9（设计评分 P3-1）：交接对象已离开团队（签名的离开名单，或团队名单里已不在用）——这次交接作废，界面给“撤销 / 改交给…”，不再给“继续交接”
    const rm = roster?.get(to) ?? null;
    const departed = departedNow(id).has(to) || (!!roster && (!rm || rm.status !== "active"));
    return { to_user: to, name: rm?.name ?? realNameOf(to, id.tenantId), my_role_after: after, at: w.created_at, peer_synced: peerSynced, departed };
  }

  function departedNow(id: Identity): Map<string, DepartedInfo> {
    return departedMembers(db, keyctx.keysDir, id.tenantId, { self: id.userId });
  }

  /**
   * 第 74 批（D-313/D-315）：这位成员确已离开（放宽类用：签名的离开名单且本机目录未过期，或他在本机设备表里的电脑全部停用）。
   * 只看同事名单（未签名）不算——名单只能收紧。
   */
  function departedConfirmed(id: Identity, userId: string): boolean {
    if (userId === id.userId) return false;
    if (departedNow(id).get(userId)?.confirmed) return true;
    const devs = db.all<{ status: string }>(`SELECT status FROM devices WHERE tenant_id = ? AND member_id = ? AND role <> 'node'`, [id.tenantId, userId]);
    return devs.length > 0 && devs.every((d) => d.status !== "active");
  }

  /**
   * 选“团队共享”的前置（D-307，契约 §2.2）：团队空间；这台电脑的证书由律所根签发；不是“客户要求不上云”（L3b）。
   * 任一不满足 → team_scope_unavailable（detail.reason：personal_workspace / workspace_unknown / device_not_confirmed / client_no_cloud）。
   * 旧律所体系（不是账号工作空间）没有个人空间之分，只核证书与 L3b。
   */
  async function assertTeamScopeAllowed(id: Identity, level: { confidentiality: string | null | undefined; consent_status: string | null | undefined }): Promise<void> {
    if (accountMode()) {
      let kind = deps.account?.meta?.()?.workspace_kind ?? null;
      if (!kind && deps.controlPlane) {
        // 还没记下工作空间类型（旧档案）：取一次本人资料补上；取不到按不知道处理
        try {
          deps.account?.noteMeta?.(await deps.controlPlane.account("GET", "/v1/auth/me"));
        } catch {
          // 见下
        }
        kind = deps.account?.meta?.()?.workspace_kind ?? null;
      }
      if (kind === "personal") throw teamFault("team_scope_unavailable", "个人空间里的事项只在你自己的电脑上：要用团队共享，请先切换到团队空间（或把个人工作室升级为团队）", 409, { reason: "personal_workspace" });
      if (kind !== "team") throw teamFault("team_scope_unavailable", "还没确认当前是团队空间：请联网后再试", 409, { reason: "workspace_unknown" });
    }
    if (myIssuer() !== "firm_root") {
      throw teamFault("team_scope_unavailable", "这台电脑还不能接收团队共享事项：请在 设置 → 团队 里申请，管理员确认后就能建团队共享事项", 409, { reason: "device_not_confirmed" });
    }
    // V55 G0⑤：持有律所根的这台电脑上，恢复份额没有分发完（或恢复过电脑、还没接回托管公钥）之前不建团队事项
    if (deps.escrow?.gate && deps.controlPlane && !escrowSettled(db, id.tenantId, keyctx.keysDir)) throw escrowNotSettled();
    // 同事的电脑：开通律所的那台报过“还没交给保管人”的，这里也不建
    if (deps.escrow?.gate && deps.firmGov && governanceBody(db, id.tenantId)?.escrow_custody === "pending" && !existsSync(join(keyctx.keysDir, "firm-root.json"))) throw escrowNotSettled(false);
    if (dataLevelOf(level.confidentiality ?? "normal", level.consent_status ?? null) === "L3b") {
      throw teamFault("team_scope_unavailable", "客户要求不上云的事项不能设为团队共享：同事之间同步要经中软转送加密内容，与客户的要求不符", 409, { reason: "client_no_cloud" });
    }
  }

  /** matters.create 的 members 参数（契约 §2.2）：[{ user_id, matter_role: editor | viewer }]；去重、去掉本人（本人是负责人）。 */
  function teamMembersParam(raw: unknown, id: Identity): { user_id: string; matter_role: "editor" | "viewer" }[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw validation("members 须为数组：[{ user_id, matter_role }]");
    if (raw.length > 100) throw validation("一次至多加 100 位同事");
    const out = new Map<string, "editor" | "viewer">();
    for (const x of raw) {
      const uid = (x as { user_id?: unknown })?.user_id;
      const role = (x as { matter_role?: unknown })?.matter_role ?? "editor";
      if (typeof uid !== "string" || !/^usr_[A-Za-z0-9_-]{1,120}$/.test(uid)) throw validation("members 里的 user_id 不合法");
      if (role !== "editor" && role !== "viewer") throw validation("members 里的 matter_role 须为 editor（一起办）或 viewer（只看）");
      if (uid === id.userId) continue;
      out.set(uid, role);
    }
    return [...out].map(([user_id, matter_role]) => ({ user_id, matter_role }));
  }

  /** 第 74 批（D-320）：删除事项后等中软删副本的最长时间（之后在后台继续、结果到了补发回执）；用例可调。 */
  const REMOTE_DELETE_WAIT_MS = Math.min(60_000, Math.max(0, Number(config.env.ZR_REMOTE_DELETE_WAIT_MS ?? 10_000) || 0));

  /** team.refresh_share_state 的节流：距上次由这里发起的同步不足此间隔不再同步（例行同步不计；缺省 60 秒；用例可调短，至少 1 秒）。 */
  const SHARE_REFRESH_MIN_MS = Math.min(600_000, Math.max(1_000, Number(config.env.ZR_SHARE_REFRESH_MS ?? 60_000) || 60_000));
  let shareRefreshAt = 0;

  /** 同事名单在内存里的一份（最近一次成功取到或读到的缓存）。 */
  let rosterMem: { tid: string; at: number; fetched_at: string; members: RosterMember[]; live: boolean } | null = null;

  /** 本机缓存的名单（内存优先，其次磁盘；没有 = null）。 */
  function cachedRoster(id: Identity): { fetched_at: string; members: RosterMember[] } | null {
    if (rosterMem && rosterMem.tid === id.tenantId) return { fetched_at: rosterMem.fetched_at, members: rosterMem.members };
    const c = readRosterCache(keyctx.keysDir, id.tenantId);
    if (!c) return null;
    rosterMem = { tid: id.tenantId, at: 0, fetched_at: c.fetched_at, members: c.members, live: false };
    return { fetched_at: c.fetched_at, members: c.members };
  }

  /**
   * 同事名单（契约 §2.1）：经出站闸门调 GET /v1/team/roster；maxAgeMs 内取过的直接用。连不上 → 本机缓存（available:false, reason:offline）；
   * 个人空间 → personal_workspace；旧律所体系、旧云端、闸门没放行这条路径 → not_supported。会话失效等其它失败照常抛出（账号层已提示重新登录）。
   */
  async function loadRoster(id: Identity, maxAgeMs: number): Promise<RosterView> {
    if (!accountMode() || !deps.controlPlane) return { available: false, reason: "not_supported", members: [], fetched_at: null };
    if (deps.account?.meta?.()?.workspace_kind === "personal") return { available: false, reason: "personal_workspace", members: [], fetched_at: null };
    if (rosterMem && rosterMem.tid === id.tenantId && rosterMem.live && Date.now() - rosterMem.at < maxAgeMs) return { available: true, members: rosterMem.members, fetched_at: rosterMem.fetched_at };
    const offline = (code: string): RosterView => {
      slog.event("KERNEL_TEAM_ROSTER", { outcome: "cache_used", reason: code });
      const c = cachedRoster(id);
      return { available: false, reason: "offline", members: c?.members ?? [], fetched_at: c?.fetched_at ?? null };
    };
    // 云端答了 /v1/meta 而没有这项能力：旧云端（取不到 /v1/meta 不算——照常去取，失败再按连不上）
    const fs = (await deps.account?.features?.().catch(() => null)) ?? null;
    if (fs && !fs.includes("team_roster")) return { available: false, reason: "not_supported", members: [], fetched_at: null };
    let raw: Record<string, unknown>;
    try {
      raw = await deps.controlPlane.account("GET", "/v1/team/roster");
    } catch (e) {
      const code = String((e as { code?: unknown })?.code ?? (e as Error)?.message ?? "error");
      if (code === "team_only") return { available: false, reason: "personal_workspace", members: [], fetched_at: null };
      if (rosterUnsupportedCode(code)) return { available: false, reason: "not_supported", members: [], fetched_at: null };
      if (rosterOfflineCode(code)) {
        slog.event("KERNEL_TEAM_ROSTER", { outcome: "fetch_failed", reason: /^[a-z0-9_]{1,60}$/.test(code) ? code : "other" });
        return offline(/^[a-z0-9_]{1,60}$/.test(code) ? code : "other");
      }
      return accountCp(() => Promise.reject(e));
    }
    const members = rosterFromReply(raw, id.tenantId);
    if (!members) {
      slog.event("KERNEL_TEAM_ROSTER", { outcome: "invalid" });
      return offline("invalid");
    }
    const at = new Date();
    rosterMem = { tid: id.tenantId, at: at.getTime(), fetched_at: at.toISOString(), members, live: true };
    // 第 74 批（QB-5）：名单显示本人“有名额”而本机还没有席位令牌（管理员刚分配）——立即再取一次席位，不等下一次同步
    if (members.find((m) => m.user_id === id.userId)?.seat === true && deps.governance?.mode === "control_plane" && !deps.governance.seatToken()) void deps.controlPlane?.seatHint?.().catch(() => false);
    try {
      writeRosterCache(keyctx.keysDir, id.tenantId, members, at);
    } catch (e) {
      slog.event("KERNEL_TEAM_ROSTER", { outcome: "cache_failed", ...errFields(e) });
    }
    return { available: true, members, fetched_at: rosterMem.fetched_at };
  }

  /**
   * 加人 / 建团队事项时核对名单用（契约 §2.2、§2.4）：账号工作空间里必须能拿到名单（现取，连不上用缓存）；缓存也没有 → roster_unavailable。
   * 旧律所体系返回 null（照旧不核对名单——旧体系没有云端名单）。
   */
  async function rosterForMutation(id: Identity): Promise<Map<string, RosterMember> | null> {
    if (!accountMode()) return null;
    const r = await loadRoster(id, 30_000);
    if (!r.available && r.reason === "personal_workspace") throw teamFault("team_scope_unavailable", "个人空间里没有同事可加：要用团队共享，请先切换到团队空间", 409, { reason: "personal_workspace" });
    if (!r.available && (r.reason === "not_supported" || r.members.length === 0)) {
      throw teamFault(
        "roster_unavailable",
        r.reason === "not_supported" ? "云端暂时取不到同事名单（服务还没升级）：请稍后再试，仍不行请联系中软客服" : "连不上云端，这台电脑上也还没有同事名单：联网后再加同事",
        r.reason === "not_supported" ? 409 : 503,
        { reason: r.reason },
      );
    }
    return new Map(r.members.map((m) => [m.user_id, m]));
  }

  /** 名单里在用的成员（不在名单或已停用 / 移出 / 离开 → member_not_in_team）。 */
  function requireRosterActive(roster: Map<string, RosterMember>, userId: string): RosterMember {
    const m = roster.get(userId);
    if (!m) throw teamFault("member_not_in_team", "这位不在团队同事名单里：只能加团队里的同事", 409, { user_id: userId, reason: "not_in_roster" });
    if (m.status !== "active") throw teamFault("member_not_in_team", `${m.name}已不在团队里（${m.status === "disabled" ? "已停用" : "已离开团队"}）：不能加进事项`, 409, { user_id: userId, reason: m.status });
    return m;
  }

  /** 本机记下这位成员（用户与律所成员行）；有名单里的真实姓名就写真实姓名（原先写成编号，界面显示的是编号）。 */
  function noteMemberUser(id: Identity, userId: string, name: string | null): void {
    if (name) db.run(`INSERT INTO users (user_id, tenant_id, display_name) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET display_name = excluded.display_name`, [userId, id.tenantId, name]);
    else db.run(`INSERT OR IGNORE INTO users (user_id, tenant_id, display_name) VALUES (?,?,?)`, [userId, id.tenantId, userId]);
    db.run(`INSERT OR IGNORE INTO memberships (membership_id, tenant_id, user_id, role) VALUES (?,?,?,'lawyer')`, [newId("membership"), id.tenantId, userId]);
  }

  /**
   * 不在成员链上的加人（第 12 批之前的口径：测试里的旧客户端、或私有事项）：写成员行（曾墓碑的复活须显式授权动作），
   * 用本机当前纪元的事项密钥给对方在用设备补包裹。在调用方的事务里执行；返回包了几台。
   */
  function addMemberRows(id: Identity, matterId: string, userId: string, matterRole: string): { epoch: number; wrapped: number } {
    const epoch = currentMatterEpoch(db, matterId);
    const devices = wrappableDevices(db, id.tenantId, [userId]);
    const rowLamport = nextMemberLamport(db, matterId);
    db.run(
      `INSERT INTO matter_members (matter_id, user_id, matter_role, added_by, removed_at, removed_lamport, author_device, row_lamport)
       VALUES (?,?,?,?,NULL,NULL,?,?)
       ON CONFLICT(matter_id, user_id) DO UPDATE SET matter_role = excluded.matter_role, removed_at = NULL, removed_lamport = NULL,
         -- 移出后加回：加入时刻刷新，导出按水位才会再带上这一行（第 11 批复核 S11B 既有缺陷：否则对端一直停在“已移出”）
         added_at = excluded.added_at,
         author_device = excluded.author_device, row_lamport = excluded.row_lamport`,
      [matterId, userId, matterRole, id.userId, keyctx.device.deviceId, rowLamport],
    );
    if (devices.length > 0) {
      // 解出当前纪元事项密钥（本机设备包裹行），为对方每台 active 设备补包裹
      const myWrapped = db.get<{ wrapped_key: string }>(`SELECT wrapped_key FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`, [matterId, epoch, keyctx.device.deviceId]);
      if (!myWrapped) throw new DomainError("internal", "这台电脑还没拿到这个事项的最新内容，暂时不能加人：同步一次后再试", 500, { reason: "own_wrap_missing" });
      const matterKey = unwrapMatterKey(myWrapped.wrapped_key, keyctx.device.keys.encPrivateKeyPem);
      for (const d of wrapForMembers(db, id.tenantId, [userId], matterKey)) {
        db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [matterId, epoch, d.device_id, d.wrapped_key]);
      }
    }
    return { epoch, wrapped: devices.length };
  }

  /** 加人结果的一句律师话（契约 §2.4、D-310 用语；律师层不讲中继、证书、密钥）。 */
  function memberAddedText(name: string, wrapped: number, canReceive: boolean, matterId: string): string {
    const team = db.get<{ collab_scope: string }>(`SELECT collab_scope FROM matters WHERE matter_id = ?`, [matterId])?.collab_scope === CollabScope.team;
    if (!team) return `已把${name}加进这个事项（这个事项只在你的电脑上：改为团队共享后他才会收到）`;
    if (!canReceive) return `已把${name}加进这个事项。他的电脑还不能接收：请他在 设置 → 团队 里申请，管理员确认后自动收到`;
    const s = syncStateOf(matterId, true);
    if ((s === "not_configured" || s === "not_allowed") && !config.syncShareDir) return `已把${name}加进这个事项。所内开通同事之间同步后，他才会收到`;
    return wrapped > 0 ? `已把${name}加进这个事项：同步后他的电脑就能打开` : `已把${name}加进这个事项：他的电脑下次同步时收到`;
  }

  /**
   * 同事之间同步的状态（契约 §2.3 sync）：not_configured（没配中继）/ not_allowed（所内还没开通，如实，不再折成“不知道”）/
   * unreachable（最近一次收发连不上）/ pending（这个事项有还没发出的内容）/ ok / unknown（退出模式等）。
   */
  function syncStateOf(matterId: string, team: boolean): "ok" | "not_configured" | "not_allowed" | "unreachable" | "pending" | "unknown" | "no_seat" | "removed" | "expired" | "deleted" | "copy_missing" {
    const sr = deps.shareRelay;
    if (!sr) return "not_configured";
    // 第 74 批（D-320）：负责人已删除这个团队共享事项（中软上的副本已删）
    if (team && matterId && sr.deletedByOwner(matterId)) return "deleted";
    // 第 73 批（P2-2）：负责人已把本机移出这个团队共享事项
    if (team && matterId && sr.removedFrom(matterId)) return "removed";
    // 第 74 批（D-330）：中软上的副本被异常删除（原因未确认）——照常可写，同步按退避重试
    if (team && matterId && sr.relayCopyMissing(matterId)) return "copy_missing";
    const st = sr.status() as { blocked: string | null; policy_fallback?: boolean; policy_fallback_reason?: string | null; push_last_ok_at?: string | null; push_last_error?: string | null; push_last_error_at?: string | null; pull_last_ok_at?: string | null; pull_last_error?: string | null; pull_last_error_at?: string | null };
    if (st.blocked === "not_configured") return "not_configured";
    // 第 73 批（W3 提请，03 第四行）：律所规则过期 / 没收到而回退（不是所内没开通）→ unknown；只有真正没开通才回 not_allowed
    // 第 74 批（D-319，A7 K-1）：本所规则过期（过期前最后一份允许同事之间同步）→ expired，界面如实写“请管理员续期”（原来是没有说明的 unknown）
    if (st.blocked === "not_allowed") {
      if (!st.policy_fallback) return "not_allowed";
      return st.policy_fallback_reason === "expired" && normalizedBody(deps.governance?.latestPolicyDoc()?.body ?? null)?.share_relay === "allow" ? "expired" : "unknown";
    }
    if (st.blocked) return "unknown";
    // 第 73 批（P2-1）：没有席位——申领同事之间同步的凭据被拒（credential_no_seat），或控制面同步时席位一步答 no_seat 而本机没有席位令牌
    // 管理员释放 / 收回了名额（seat_revoked）同样按没有席位说（11-27 实拍：原来只认 no_seat，显示“暂时连不上”）
    if (seatProblemOf(sr.credentialError(), deps.controlPlane?.lastSync?.steps.seat, !!deps.governance?.seatToken())) return "no_seat";
    const failedAfterOk = (err: string | null | undefined, errAt: string | null | undefined, okAt: string | null | undefined) => !!err && !!errAt && (!okAt || errAt > okAt) && /timeout|connect|unreachable|gate_|tls_|http_5\d\d|relay_error|credential_/.test(err);
    if (failedAfterOk(st.push_last_error, st.push_last_error_at, st.push_last_ok_at) || failedAfterOk(st.pull_last_error, st.pull_last_error_at, st.pull_last_ok_at)) return "unreachable";
    // 团队共享事项：有还没发出的段（退避 / 卡住），或这台电脑还没经中继收发过它（刚建、刚转成团队共享）
    if (team && (db.get(`SELECT 1 AS x FROM relay_outbox WHERE matter_id = ?`, [matterId]) || !db.get(`SELECT 1 AS x FROM relay_matters WHERE matter_id = ?`, [matterId]))) return "pending";
    return "ok";
  }

  /** 管理员设备（与 requireAdminDevice 同一口径，不抛错）。 */
  function isAdminDevice(id: Identity): boolean {
    try {
      requireAdminDevice(id);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 第 74 批（10a F-2）：能不能在这台电脑上开通 / 续期同事之间同步——管理员设备，且证书由律所根签发（账号直接登记、还没经团队确认的管理员电脑，
   * 控制面不给看、也不收它签的规则草稿：firm_root_device_required）。不能时给原因：not_admin / device_not_confirmed。
   */
  function shareRelayManageOf(id: Identity): { can: boolean; reason: "not_admin" | "device_not_confirmed" | null } {
    const reason = shareRelayManageReason(isAdminDevice(id), myIssuer());
    return { can: reason === null, reason };
  }
  /** 开通 / 续期的入口门禁（与 shareRelayManageOf 同一口径；律师层的话）。 */
  function requireShareRelayManager(id: Identity): void {
    requireAdminDevice(id);
    if (shareRelayManageOf(id).reason === "device_not_confirmed")
      throw new DomainError("forbidden", "这台电脑还没经团队确认，不能开通或续期同事之间同步：先在“协作与离开”里申请接收团队共享事项，由另一位管理员确认后再来；也可以在已确认的管理员电脑上操作", 403, { reason: "device_not_confirmed" });
  }

  /** 同事之间同步（共享中继）的地址配置了且接入了控制面。 */
  function relayConfigured(): boolean {
    return !!gate?.upstreams?.relay && !!deps.controlPlane;
  }
  /** 开通 / 续期的底稿（契约 §2.6）：enable = 当前生效规则 + share_relay；renew = 最后一份已接受策略原样（须已允许 share_relay）。 */
  function shareRelayBodies(): { enable: FirmPolicyBodyT | null; renew: FirmPolicyBodyT | null } {
    const gov = deps.governance;
    if (!gov) return { enable: null, renew: null };
    const eff = gov.effectivePolicy();
    const latest = normalizedBody(gov.latestPolicyDoc()?.body ?? null);
    let enable: FirmPolicyBodyT | null = null;
    try {
      enable = enableBodyOf(eff.body);
    } catch {
      enable = null;
    }
    return { enable, renew: latest && latest.share_relay === "allow" ? latest : null };
  }
  /** 等签名的开通 / 续期草稿：本机核验通过、内容与底稿一致、还没发布（不认内容不同的草稿——防止借“开通同步”签下别的改动）。 */
  function pendingShareRelayDraft(drafts: readonly DraftView[], bodies: ReturnType<typeof shareRelayBodies>): { draft: DraftView; kind: "enable" | "renew" } | null {
    const pick = (body: FirmPolicyBodyT | null, kind: "enable" | "renew") => {
      if (!body) return null;
      const d = [...drafts].filter((x) => x.kind === "policy" && x.valid && sameBody((x.doc as { body?: unknown }).body, body)).sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0];
      return d ? { draft: d, kind } : null;
    };
    return pick(bodies.renew, "renew") ?? pick(bodies.enable, "enable");
  }

  /** 第 74 批（D-319）：kernel.status.share_relay_expiring（生效中 7 天内 / 已过期；成员与管理员都给）。 */
  function shareRelayReminderView(): ReturnType<typeof shareRelayReminderOf> {
    const gov = deps.governance;
    const eff = gov?.effectivePolicy() ?? null;
    if (!eff) return null;
    const latest = gov?.latestPolicyDoc() ?? null;
    return shareRelayReminderOf(
      {
        source: eff.source,
        fallbackReason: eff.fallback_reason,
        effectiveAllows: eff.body.share_relay === "allow",
        effectiveExpiresAt: eff.expires_at,
        latestAllows: normalizedBody(latest?.body ?? null)?.share_relay === "allow",
        latestExpiresAt: latest?.expires_at ?? null,
      },
      Date.now(),
    );
  }

  /**
   * 第 74 批（D-319，A7 K-2）：管理员电脑上的“等你确认”——kernel.status 是同步方法、又被侧栏常规轮询：这里只读缓存；
   * 缓存过期（缺省 10 分钟，ZR_PENDING_SIG_MS 可调，至少 1 秒）时在后台取一次草稿，不阻塞、不并发。管理员打开团队页（firm_policy.share_relay_status）
   * 取到的草稿顺带刷新缓存；本机签名之后即清掉。只给管理员设备（与 requireAdminDevice 同一口径）。
   */
  const PENDING_SIG_TTL_MS = Math.min(3_600_000, Math.max(1_000, Number(config.env.ZR_PENDING_SIG_MS ?? 600_000) || 600_000));
  const pendingSig: { at: number; value: ReturnType<typeof pendingSignatureOf>; running: boolean } = { at: 0, value: null, running: false };
  function notePendingSignature(drafts: readonly DraftView[]): void {
    pendingSig.value = pendingSignatureOf(pendingShareRelayDraft(drafts, shareRelayBodies()), deps.governance?.adminThreshold() ?? 1);
    pendingSig.at = Date.now();
  }
  function pendingSignatureView(id: Identity): ReturnType<typeof pendingSignatureOf> {
    // 只有律所版（门限 ≥ 2）才可能“别人签了、等我确认”；团队版、没部署中继时不取草稿——kernel.status 不平白多出控制面请求
    if (!deps.controlPlane || (deps.governance?.adminThreshold() ?? 1) < 2 || !relayConfigured() || !shareRelayManageOf(id).can) return null;
    if (!pendingSig.running && Date.now() - pendingSig.at >= PENDING_SIG_TTL_MS) {
      pendingSig.running = true;
      const cp = deps.controlPlane;
      void cp
        .drafts()
        .then((list) => notePendingSignature(list))
        .catch(() => {
          // 连不上：沿用上一次的结果，下个周期再取
          pendingSig.at = Date.now();
        })
        .finally(() => {
          pendingSig.running = false;
        });
    }
    return pendingSig.value;
  }

  /** 同事之间同步的状态视图（契约 §2.6 firm_policy.share_relay_status）；drafts 给出时不再取一次。 */
  async function shareRelayStatusView(id: Identity, drafts?: readonly DraftView[]): Promise<Record<string, unknown>> {
    const gov = deps.governance;
    const now = Date.now();
    // 第 74 批（10a F-2）：没经团队确认的管理员电脑如实 can_manage = false（原来按管理员角色给 true，点下去被控制面拒）
    const manage = shareRelayManageOf(id);
    const canManage = manage.can;
    const threshold = gov?.adminThreshold() ?? 1;
    const eff = gov?.effectivePolicy() ?? null;
    const latest = gov?.latestPolicyDoc() ?? null;
    const bodies = shareRelayBodies();
    let list: readonly DraftView[] = drafts ?? [];
    let draftsError: string | null = null;
    if (!drafts && canManage) {
      try {
        list = await deps.controlPlane!.drafts();
        notePendingSignature(list);
      } catch (e) {
        draftsError = /^[a-z0-9_]{1,60}$/.test(String((e as Error)?.message)) ? String((e as Error).message) : "other";
      }
    }
    const pend = pendingShareRelayDraft(list, bodies);
    const effectiveAllows = eff?.body.share_relay === "allow";
    const pendingSigs = pend ? signerCount(pend.draft.signed_by) : 0;
    const state: ShareRelayState = shareRelayStateOf({ effectiveAllows, fallback: eff?.source === "strictest_fallback", latestAllows: normalizedBody(latest?.body ?? null)?.share_relay === "allow", pendingEnable: !!pend && pendingSigs < threshold });
    const expiresAt = state === "allowed" ? (eff?.expires_at ?? null) : state === "expired" ? (latest?.expires_at ?? null) : null;
    // 第 73 批：开通后又关闭过（现行规则明确不允许、更早某一版允许过）——只用于显示；再开通与首次开通同一流程（D-311）
    const closed = shareRelayClosedOf(eff?.source === "control_plane", effectiveAllows, gov?.shareRelayHistory() ?? []);
    // 第 74 批（10a F-4）：待签草稿自己的到期时刻（起草时定的有效期，不一定是 30 天）；确认它会把现行规则的到期日提前时如实给出原到期日
    const pendExpires = pend ? (typeof (pend.draft.doc as { expires_at?: unknown }).expires_at === "string" ? String((pend.draft.doc as { expires_at: string }).expires_at) : null) : null;
    const effExpires = effectiveAllows && eff?.source === "control_plane" ? eff.expires_at : null;
    const shortensFrom = pendExpires && effExpires && Date.parse(pendExpires) < Date.parse(effExpires) ? effExpires : null;
    return {
      relay_configured: relayConfigured(),
      state,
      closed: closed.closed,
      closed_at: closed.closed_at,
      expires_at: expiresAt,
      days_left: daysLeftOf(expiresAt, now),
      expiring: expiringOf(state, expiresAt, now),
      can_manage: canManage,
      // 第 74 批（10a F-2）：不能管理的原因（not_admin / device_not_confirmed；能管理为 null）
      manage_blocked: manage.reason,
      threshold,
      signatures: pendingSigs,
      // 等签名的开通 / 续期草稿（第二位管理员在自己电脑上点“开通”或“续期”即签这一份；也可 firm_policy.sign 带 digest）。
      // 第 74 批（10a F-3）：生效中发起的续期 state 仍是 allowed（同步照常），等签名靠这一项判断——界面不能只看 state
      pending: pend
        ? { draft_id: pend.draft.draft_id, kind: pend.kind, digest: pend.draft.digest, signatures: pendingSigs, signed_by_me: pend.draft.signed_by_me, expires_at: pendExpires, shortens_from: shortensFrom }
        : null,
      // 开通 / 续期时随这次签名一并带上的其它放宽项（不含同事之间同步本身）
      carry_relaxations: { enable: carriedRelaxations(bodies.enable), renew: bodies.renew ? carriedRelaxations(bodies.renew) : null },
      fallback_reason: eff?.fallback_reason ?? null,
      policy_version: eff?.version ?? null,
      ...(draftsError ? { drafts_error: draftsError } : {}),
    };
  }

  /** 第 74 批（10a F-4）：第二位管理员确认时带上界面所见那一份的编号（不给 = 旧界面，照旧按规则体找一致的草稿）。 */
  function draftIdParam(v: unknown): string | undefined {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string" || !/^drf_[0-9a-f]{16}$/.test(v)) throw validation("draft_id 不合法");
    return v;
  }

  /** 有效期（天）：不给按控制面缺省（30 天）；给了须为 1～30 的整数。 */
  function ttlDaysParam(v: unknown): number | undefined {
    if (v === undefined || v === null) return undefined;
    if (!Number.isSafeInteger(v) || (v as number) < 1 || (v as number) > 30) throw validation("ttl_days 须为 1～30 的整数");
    return v as number;
  }

  /** 开通 / 续期：找一致的待签草稿（没有就起草）→ 本机签名 → 达门限即发布并同步。 */
  async function shareRelaySign(id: Identity, kind: "enable" | "renew", body: FirmPolicyBodyT, ttlDays: number | undefined, expectDraftId?: string): Promise<Record<string, unknown>> {
    const cp = deps.controlPlane!;
    const threshold = deps.governance?.adminThreshold() ?? 1;
    const drafts = await cpCall(() => cp.drafts());
    let draft = drafts.filter((x) => x.kind === "policy" && x.valid && sameBody((x.doc as { body?: unknown }).body, body)).sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0] ?? null;
    // 第 74 批（10a F-4）：确认的是界面上看到的那一份（含它的有效期）——带了 draft_id 而现在找到的不是它（被撤回、换了一份、已发布），不签
    if (expectDraftId !== undefined && draft?.draft_id !== expectDraftId)
      throw new DomainError("conflict", "要确认的那一份已经变了（可能已被撤回、换成了新的一份或已生效）：请重新打开团队页核对后再确认", 409, { reason: "draft_changed" });
    if (!draft) {
      draft = await cpCall(() => cp.createDraft({ kind: "policy", body, ...(ttlDays !== undefined ? { ttl_days: ttlDays } : {}) }));
      audit(db, id, "firm_policy.draft", "policy", draft.draft_id, sha256Hex(JSON.stringify(draft.relaxations)), keyctx);
    }
    if (!draft.valid || !draft.digest) throw new DomainError("provider_unavailable", `草稿没有通过本机核验（${draft.problem ?? "unknown"}）：没有签名`, 502, { reason: "local_check" });
    if (!draft.signed_by_me) {
      const d0 = draft;
      draft = await cpCall(() => cp.signDraft(d0.draft_id, d0.digest!));
      audit(db, id, "firm_policy.sign", draft.kind, draft.draft_id, sha256Hex(JSON.stringify({ relaxations: draft.relaxations, version: (draft.doc as { version?: number }).version ?? null })), keyctx);
    }
    const sigs = signerCount(draft.signed_by);
    let published = false;
    if (sigs >= threshold) {
      const d1 = draft;
      await cpCall(() => cp.publishDraft(d1.draft_id));
      audit(db, id, "firm_policy.publish", "draft", draft.draft_id, undefined, keyctx);
      await cp.sync().catch(() => undefined);
      published = true;
    }
    slog.event("KERNEL_SHARE_RELAY_POLICY", { action: kind, outcome: published ? "published" : "pending_second_signature", signatures: sigs, threshold });
    // 第 74 批：本机已签——“等你确认”的缓存清掉（下一次 kernel.status 按需重取）
    pendingSig.value = null;
    pendingSig.at = 0;
    const view = await shareRelayStatusView(id, published ? [] : [draft]);
    return {
      ...view,
      published,
      draft_id: draft.draft_id,
      lawyer_note: published
        ? kind === "renew"
          ? `已续期：同事之间同步继续有效${view.expires_at ? `，到 ${String(view.expires_at).slice(0, 10)}` : ""}`
          : `已开通同事之间同步${view.expires_at ? `，有效到 ${String(view.expires_at).slice(0, 10)}` : ""}`
        : `已签名：还需另一位管理员在自己的电脑上确认（${sigs}/${threshold}）`,
    };
  }

  function requireReminders(): ReminderService {
    if (!deps.reminders) throw new DomainError("provider_unavailable", "提醒功能未启用", 503);
    return deps.reminders;
  }

  /**
   * 提醒的事项门禁：须是事项成员、事项进行中（结案与删除的不能设新提醒）；通知事项成员须有编辑权限（只读成员只能提醒自己）。
   */
  function reminderMatterGate(matterId: string, audience: "me" | "team", id: Identity, op: "create" | "update" = "create"): void {
    const m = requireMatterAccess(db, matterId, id);
    if ((m.lifecycle ?? "active") !== "active") throw validation(op === "update" ? "已结案的事项的提醒不能修改，可以撤销" : "已结案的事项不能设新提醒");
    assertNotSample(db, matterId, op === "update" ? "改提醒" : "设提醒");
    if (audience === "team") {
      // 律师语言的报错（复核 S10B-12）：只读成员只能提醒自己
      const role = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matterId, id.userId])?.matter_role;
      if (role === "viewer") throw forbidden("你在这个事项里是只读成员：只能设“只提醒我”");
      requireMatterWriter(db, matterId, id);
    }
  }

  /** 期限总表带出的提醒：提前三天（来不及的提前一天、当天），只提醒本人；期限改了改同一条，办完、作废、过期撤掉。 */
  function remindForDeadline(id: Identity, mid: string, d: { deadline_id: string; name: string; due: string | null; rule_kind: string | null }): void {
    const rs = deps.reminders;
    if (!rs) return;
    const cur = db.get<{ reminder_id: string; due_date: string }>(`SELECT reminder_id, due_date FROM reminders WHERE deadline_id = ? AND created_by = ? AND status = 'active'`, [d.deadline_id, id.userId]);
    if (d.due === null || d.due < localToday()) {
      if (cur) rs.cancel(cur.reminder_id);
      return;
    }
    if (cur?.due_date === d.due) return;
    const kind = /开庭/.test(d.name) ? "hearing" : /举证/.test(d.name) ? "evidence" : /^appeal|setaside|award_suit/.test(d.rule_kind ?? "") ? "appeal" : /limitation/.test(d.rule_kind ?? "") ? "limitation" : "filing";
    for (const days_before of [3, 1, 0]) {
      try {
        const input = parseReminderInput({ matter_id: mid, kind, due_date: d.due, days_before, remind_time: "09:00", note: d.name, audience: "me" }, Date.now());
        if (days_before > 0 && Date.parse(remindAtOf(input.due_date, days_before, input.remind_time)) <= Date.now()) continue;
        const r = cur ? rs.update(cur.reminder_id, input) : rs.create(input);
        db.run(`UPDATE reminders SET deadline_id = ? WHERE reminder_id = ?`, [d.deadline_id, r.reminder_id]);
        void rs.tick().catch(() => {});
        return;
      } catch (e) {
        // 超过三年的期限（诉讼时效）提醒设不上：期限表里照常在
        if (!(e instanceof DomainError)) throw e;
        return;
      }
    }
  }

  /** 提醒对外的字段（不含缓存的密文与指纹）。 */
  function reminderOut(r: object): Record<string, unknown> {
    const { cloud_body: _b, cloud_devices: _d, ...rest } = r as Record<string, unknown>;
    return rest;
  }

  /** 成员写操作门禁（viewer 最小权限）：有效成员（墓碑过滤）且非 viewer；节点身份例外见下。 */
  function requireMatterWriter(db2: KernelDb, matterId: string, id: Identity, opts?: { allowClosed?: boolean; action?: "add" }): void {
    // 数据生命周期（迁移 0021）：已结案事项只读（取消、对账等收尾操作除外）；已删除事项不可写
    const lc = db2.get<{ lifecycle: string }>(`SELECT lifecycle FROM matters WHERE matter_id = ?`, [matterId])?.lifecycle;
    if (lc === "purged" || (lc === "closed" && !opts?.allowClosed)) requireActiveMatter(db2, matterId);
    // 节点执行权限来自 node_allowed 授权而非成员角色（§5.3 服务成员：节点行是 viewer 但被授权执行）
    const dev = db2.get<{ role: string }>(`SELECT role FROM devices WHERE device_id = ?`, [keyctx.device.deviceId]);
    if (dev?.role === "node") {
      const m = db2.get<{ node_allowed: number; confidentiality: string; consent_status: string }>(`SELECT node_allowed, confidentiality, consent_status FROM matters WHERE matter_id = ?`, [matterId]);
      if (m?.node_allowed === 1 && dataLevelOf(m.confidentiality, m.consent_status) !== "L3b") return;
    }
    // open_matter_members：被隔离的人虽还在成员名单里，也不能写
    const row = db2.get<{ matter_role: string }>(`SELECT matter_role FROM open_matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matterId, id.userId]);
    if (!row) throw forbidden("你不是该事项成员（或已被移出）");
    // 第 73 批（P2-2）：负责人已把这台电脑的主人移出这个团队共享事项（本机还没收到移出、中继已不认它为读者）：转只读，已有内容保留
    if (removedFromMatter(matterId)) throw new DomainError("forbidden", "负责人已把你移出这个事项：之后的改动不会再同步给同事；已有内容留在你的电脑上，只能查看", 403, { reason: "removed_from_matter" });
    // 第 74 批（D-320）：负责人已删除这个事项——不再和同事同步，转只读（已有内容保留，可以从这台电脑上删除）
    if (deletedByOwner(matterId)) throw new DomainError("forbidden", "负责人已删除这个事项：之后不会再和同事同步；你电脑上已有的内容保留，只能查看，也可以从你的电脑上删除", 403, { reason: "deleted_by_owner" });
    // 第 73 批（P3-3）：律师层的话（D-310 角色只说“只看”），带负责人姓名
    if (row.matter_role === "viewer") {
      const owner = db2.get<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND matter_role = 'owner' AND removed_at IS NULL ORDER BY added_at LIMIT 1`, [matterId])?.user_id ?? null;
      // 复测 P3-D：只写真实姓名（名单 / 本机记的姓名；账号代号不算），取不到就只说“负责人”；加材料、发起任务与其它修改分开说
      const ownerName = owner ? realNameOf(owner, id.tenantId) : null;
      const what = opts?.action === "add" ? "不能加材料或发起任务" : "不能修改这个事项";
      throw new DomainError("forbidden", `你在这个事项里是“只看”：${what}，请找负责人${ownerName ?? ""}`, 403, { reason: "viewer_read_only", owner_name: ownerName });
    }
  }

  /**
   * 复测 P3-D：给律师看的真实姓名——先看同事名单（现取或缓存），再看本机记的姓名（本人用激活记录）；
   * 本机记的是成员编号或账号代号（成员标识，例如 qa14a）时不算，返回 null（调用方只写“负责人”）。
   */
  /**
   * 第 74 批（D9）：界面上显示一个人（客户授权的记录人、共享依据的记录人、签发人、同事任务的发起人、事实的确认人）——
   * 同事名单里的姓名优先（同事电脑上的用户行常只有编号式名字，D6 实拍复核页“u00d9f7记录”），其次本机已知的姓名，最后才是编号片段；
   * 都没有为 null。只读本机缓存的名单、不联网。
   */
  function personNameOf(userId: string | null | undefined, tenantId?: string): string | null {
    if (!userId) return null;
    const tid = tenantId ?? db.get<{ tenant_id: string }>(`SELECT tenant_id FROM users WHERE user_id = ?`, [userId])?.tenant_id ?? "";
    return realNameOf(userId, tid) ?? displayNameOf(userId, null);
  }

  function realNameOf(userId: string, tenantId: string): string | null {
    const roster = rosterMem && rosterMem.tid === tenantId ? rosterMem.members : (readRosterCache(keyctx.keysDir, tenantId)?.members ?? []);
    const fromRoster = roster.find((m) => m.user_id === userId)?.name;
    if (fromRoster) return fromRoster;
    const n = displayNameOf(userId, null);
    if (!n) return null;
    const slug = userId.split("_").slice(2).join("_");
    return n === slug || n === userId ? null : n;
  }

  /** 第 73 批（P3-3）：这台电脑能不能写这个事项（与 requireMatterWriter 同一口径，不抛错）——界面据此收起写入口。 */
  function canWriteMatter(matterId: string, id: Identity): boolean {
    try {
      requireMatterWriter(db, matterId, id);
      return true;
    } catch {
      return false;
    }
  }

  /** 第 73 批（P2-2）：这台电脑的主人已被负责人移出这个团队共享事项（据中继：不再是读者；见 ShareRelaySync.removedFrom）。 */
  function removedFromMatter(matterId: string): boolean {
    return !!deps.shareRelay?.removedFrom(matterId);
  }
  /** 这台电脑报过、或会报的移出编号（成员链上的；经中继得知的另算一个）。 */
  function removalIds(matterId: string, id: Identity): string[] {
    const r = relayRemovalOf(chainDeps(id), matterId, id.userId);
    return [...removalEventsOf(chainDeps(id), matterId, id.userId), ...(r ? [r] : [])].map((x) => x.event_id);
  }
  /** 第 74 批（D-330）：中软上的副本被异常删除（中继 410、删除声明核验不过或没有；见 ShareRelaySync.relayCopyMissing）。 */
  function relayCopyMissing(matterId: string): boolean {
    return !!deps.shareRelay?.relayCopyMissing(matterId);
  }
  /** 第 74 批（D-320）：负责人已删除这个团队共享事项、删掉了中软上的副本（据中继 410 且删除声明核验通过；见 ShareRelaySync.deletedByOwner）。 */
  function deletedByOwner(matterId: string): boolean {
    return !!deps.shareRelay?.deletedByOwner(matterId);
  }

  /** 成员链与同步引擎的依赖（第 12 批：带中继上的控制成员，锚定者与自动轮换据此判断）。 */
  function chainDeps(id: Identity): { db: KernelDb; keyctx: KernelKeyContext; tenantId: string } {
    return { db, keyctx, tenantId: id.tenantId };
  }
  /** 争点、签发、导出另要的几样：当事人与我方地位、材料文字、文书版式、标识。 */
  function metricsDeps(): MetricsDeps {
    return { db, selfDevice: keyctx.device.deviceId };
  }
  function matterPageDeps(id: Identity): MatterPageDeps {
    const firmName = config.activation?.firm_name ?? null;
    return {
      ...pageDeps(id),
      materialText: (mid, doc) => materialTextOf(db, mid, doc),
      matterFacts: (mid) => {
        const m = db.get<{ stance: string | null; client_name: string | null; counterparty: string | null }>(`SELECT stance, client_name, counterparty FROM matters WHERE matter_id = ?`, [mid]);
        return { stance: m?.stance ?? "", client: m?.client_name ?? null, counterparty: m?.counterparty ?? null };
      },
      style: (filename, docx) => styledForExport(id.tenantId, filename, docx).bytes,
      mark: (filename, docx, aid, visible) => markExternal(filename, docx, { produceId: produceIdOf(aid), visibleNote: visible }),
      // 标识日志（G1a）：云端有这项能力才许不带看得见的标识——没有日志可查的，一律带
      labelLog: deps.firmGov && deps.controlPlane && deps.firmGov.supported === true ? (f) => recordLabel(db, id.tenantId, f) : null,
      redlineAuthor: () => redlineAuthorOf(db, id.tenantId, "external", firmName),
      today: () => localToday(),
      onFindings: (art, findings) => noteHits(db, art, findings),
    };
  }
  /** 成果页与 AI 修改任务（V55 B1b）共用的依赖。 */
  function askDeps(): MatterAskDeps {
    return {
      flowOf: (id) => chainDeps(id),
      blobs,
      deviceId: keyctx.device.deviceId,
      restore: tokens ? (mid, text) => tokens!.restore(mid, text) : null,
      requireMatterAccess: (mid, id) => requireMatterAccess(db, mid, id),
      nameOf: (u, t) => personNameOf(u, t),
      aiBlock: aiBlockFor,
      deadlines: (mid, id) => ((api["deadlines.board"]!({ matter_id: mid }, id) as any).deadlines as any[]).filter((x) => !x.blind),
    };
  }
  function pageDeps(id: Identity): EditRunDeps {
    return {
      ...chainDeps(id),
      blobs,
      restore: tokens ? (mid, text) => tokens!.restore(mid, text) : null,
      memberName: (u) => realNameOf(u, id.tenantId) ?? displayNameOf(u, null),
      broker,
      ...(tokens ? { learn: (mid: string, texts: readonly string[]) => void tokens!.tokenizeAll(mid, [...texts]) } : {}),
      tokenize: (mid, texts, knownOnly) => (tokens ? tokens.tokenizeAll(mid, [...texts], { knownOnly: knownOnly === true }).map((r) => r.text) : [...texts]),
      brief: (mid) => `${matterBrief(chainDeps(id), mid)}${stylesBlock(id, mid)}`,
      onOwnEdits: (artId, _u, pairs) => learned.hooks.onOwnEdits(id, artId, pairs),
      searchMaterials: (art, q) => {
        const snap = parseJson<{ document_version_ids?: unknown }>(art.run_id ? (db.get<{ input_snapshot: string | null }>(`SELECT input_snapshot FROM runs WHERE run_id = ?`, [art.run_id])?.input_snapshot ?? null) : null, {});
        const only = Array.isArray(snap.document_version_ids) && snap.document_version_ids.length > 0 ? new Set(snap.document_version_ids.map(String)) : null;
        return searchMaterials(db, art.matter_id, q)
          .hits.filter((h) => !only || only.has(h.document_version_id))
          .slice(0, 8)
          .flatMap((h) => materialSnippets(db, h.document_version_id, q).map((snippet) => ({ filename: h.filename, snippet })))
          .slice(0, 12);
      },
      docIssues: (runId, mid) => runDocIssues({ db, blobs: deps.blobs, lawdb }, runId, mid),
      lawText: (texts, mid) => reviewLawLines(lawdb, lawRefsIn(texts), asOfOf(mid)),
      matterRow: (mid) => db.get(`SELECT * FROM matters WHERE matter_id = ?`, [mid]),
      route: (t, u) => {
        const saved = selectedModelOf(db, t, u, "task");
        return saved && catalog.check(saved, "task").ok ? saved : catalog.defaultFor("task");
      },
      audit: (_u, action, objectId, detail) => audit(db, id, action, "artifact", objectId, sha256Hex(detail), keyctx),
      onError: (e) => slog.event("KERNEL_EDIT_RUN_FAILED", errFields(e)),
    };
  }
  function learnedForRun(p: any, id: Identity, m: any, skill: string | null, followupOf: string | null): LearnedSnapshot | null {
    const title = skill && deps.skills?.ok ? (deps.skills.skills.find((x) => x.id === skill)?.title ?? "") : "";
    const s = learned.hooks.snapshot(p, id, {
      matter_id: m.matter_id,
      stance: m.stance ?? null,
      case_type: "",
      text: [m.title, m.template_id, m.stage, m.region, m.client_name, m.jurisdiction, title, String(p?.goal ?? "")].filter(Boolean).join(" "),
      doc_type: docTypeOf(`${title}.docx`),
    });
    if (followupOf) {
      const before = parseJson<{ learned?: LearnedSnapshot }>(db.get<{ s: string | null }>(`SELECT input_snapshot AS s FROM runs WHERE run_id = ?`, [followupOf])?.s ?? null, {}).learned?.instructions ?? [];
      const added = s.instructions.filter((x) => !before.includes(x));
      return added.length > 0 ? { items: [], instructions: added, method: null, method_id: null, confirmed: {} } : null;
    }
    return s.items.length + s.instructions.length > 0 || s.method ? s : null;
  }
  /** 一次有界的模型调用（整理方法、改写要点、认方法、分析台）：文字由调用方先换好代号；登记成短任务，闸门按登记核对。 */
  async function shortChat(id: Identity, mid: string, kind: ShortTaskKind, messages: { role: "system" | "user"; content: string }[], note: string, signal: AbortSignal, subject: string | null = null, effort: "low" | null = "low"): Promise<{ content: string; task_id: string }> {
    const pd = pageDeps(id);
    const task_id = `stk_${randomUUID().replace(/-/g, "")}`;
    const route = pd.route(id.tenantId, id.userId);
    beginShortTask(db, { task_id, tenant_id: id.tenantId, user_id: id.userId, matter_id: mid, kind, subject_id: subject });
    try {
      const r = await pd.broker.chat({ matter: pd.matterRow(mid), task: { tid: id.tenantId, uid: id.userId, mid, rid: task_id }, route, messages, ...(effort && pd.broker.resolveRoute(route).allowedEfforts.includes(effort) ? { effort: "low" as const } : {}), clientIdempotencyId: `${task_id}_1`, signal, note });
      endShortTask(db, task_id, "done");
      return { content: r.content ?? "", task_id };
    } catch (e) {
      endShortTask(db, task_id, signal.aborted ? "stopped" : "failed");
      throw e;
    }
  }
  function learnedDeps(id: Identity): LearnedDeps {
    return {
      ...chainDeps(id),
      namesIn: (mid, text) => {
        if (!tokens) return [];
        // 名单里的（含简称、别名写法）与材料里认出来过的人名、单位名都算
        const seen = tokens.table(mid).filter((e) => (e.category === "person" || e.category === "org") && [...e.value].length >= 2 && text.includes(e.value)).map((e) => e.value);
        return [...new Set([...tokens.partiesIn(mid, text), ...seen])];
      },
      sign: (digest) => keyctx.device.signer.signSync(Buffer.from(digest, "utf8")),
      verify: (digest, signature) => verifyBytes(keyctx.device.cert.signPublicKeyPem, Buffer.from(digest, "utf8"), signature),
    };
  }
  /** 按意见修改、解释一处时也用律师的写法与适用的要点（要逐次确认的不在这里用）。 */
  function stylesBlock(id: Identity, mid: string): string {
    const m = db.get<{ title: string; stance: string | null }>(`SELECT title, stance FROM matters WHERE matter_id = ?`, [mid]);
    if (!m) return "";
    const sel = selectFor(learnedDeps(id), id.userId, { matter_id: mid, stance: m.stance, case_type: "", text: m.title, doc_type: "other" });
    return sel.use.length > 0 ? `\n${learnedPromptBlock(sel.use, [], null)}` : "";
  }
  const asOfOf = (mid: string): string => {
    const k = parseJson<{ analysis_as_of?: unknown }>(db.get<{ key_dates: string | null }>(`SELECT key_dates FROM matters WHERE matter_id = ?`, [mid])?.key_dates ?? null, {});
    return typeof k.analysis_as_of === "string" && /^\d{4}-\d{2}-\d{2}$/.test(k.analysis_as_of) ? k.analysis_as_of : localToday();
  };
  function syncDepsOf(id: Identity): SyncDeps {
    const sr = deps.shareRelay;
    return { db, blobs, keyctx, tenantId: id.tenantId, legacyMemberRows: config.legacyMemberRows, ...(sr ? { relayControl: { foreign: (mid: string) => sr.foreignController(mid), controller: (mid: string) => sr.controllerOf(mid) } } : {}) };
  }

  /** 本机 lamport 递增（墓碑/成员行的行级时钟，与签名链同源）。 */
  /**
   * 成员行的行序号：按事项合并的逻辑时钟（第六轮复核 S11A-49/S11B-48）——该事项已见过（本机写的与收到的）的最大成员行序号加一。
   * 原先取本机事件计数，各设备互不可比：写得少的共同负责人做的移出，在其他设备上被当作“不比本机新”丢掉。
   */
  function nextMemberLamport(db2: KernelDb, matterId: string): number {
    const seen = db2.get<{ l: number | null }>(`SELECT MAX(row_lamport) AS l FROM matter_members WHERE matter_id = ?`, [matterId])?.l ?? 0;
    return seen + 1;
  }

  function nextLocalLamport(db2: KernelDb): number {
    const r = db2.get<{ l: number | null }>(`SELECT MAX(lamport) AS l FROM signed_events`, []);
    return (r?.l ?? 0) + 1;
  }

  /**
   * 本次任务的材料缺口（Astra M-2）：最后一次 materials.loaded 里没读到的份数（失败的 + 要求了没读到的）。
   * 有缺口时签发须勾选“缺口已告知客户”（checklist.gaps_disclosed），写进签发留痕。
   */
  function materialGapCount(db2: KernelDb, runId: string | null): number {
    return materialGaps(db2, runId).count;
  }
  /**
   * 本次任务读的材料里 quality ≠ ok 的页（最多列 20 份、每份 30 页；余项续复核 RC-B-04/05）：
   * - 按任务当时读的那一版解析结果（materials.loaded 记下的 parse_version_id；老任务没有记录时退回最新一版），已隔离的材料不列；
   * - 分两类：pages 为识别不清或读不出的页；blank 为几乎没有文字的页（文本层不足 20 字、OCR 空文本：多为空白页、印章页、签署页）。
   * 只统计任务开始时提供的材料（Agent 用工具另读的材料不在内）。
   */
  function partialPages(db2: KernelDb, runId: string | null): { filename: string; pages: number[]; total: number; blank: number }[] {
    if (!runId) return [];
    const r = db2.get<{ input_snapshot: string | null }>(`SELECT input_snapshot FROM runs WHERE run_id = ?`, [runId]);
    const ids: string[] = parseJson<any>(r?.input_snapshot ?? "{}", {})?.document_version_ids ?? [];
    const ev = db2.get<{ payload: string }>(`SELECT payload FROM run_events WHERE run_id = ? AND type = 'materials.loaded' ORDER BY seq DESC LIMIT 1`, [runId]);
    const readVersion = new Map<string, string>(
      (parseJson<any>(ev?.payload ?? "{}", {})?.parse_versions ?? []).filter((x: any) => typeof x?.document_version_id === "string" && typeof x?.parse_version_id === "string").map((x: any) => [x.document_version_id, x.parse_version_id]),
    );
    const out: { filename: string; pages: number[]; total: number; blank: number }[] = [];
    for (const id of ids.slice(0, 200)) {
      const dv = db2.get<{ filename: string; quarantined_at: string | null }>(`SELECT filename, quarantined_at FROM document_versions WHERE document_version_id = ?`, [id]);
      if (!dv || dv.quarantined_at) continue;
      const pvId =
        readVersion.get(id) ??
        db2.get<{ parse_version_id: string }>(`SELECT parse_version_id FROM parse_versions WHERE document_version_id = ? ORDER BY created_at DESC LIMIT 1`, [id])?.parse_version_id;
      if (!pvId) continue;
      const rows = db2.all<{ page_no: number; note: string | null }>(`SELECT page_no, note FROM parse_pages WHERE parse_version_id = ? AND quality <> 'ok' ORDER BY page_no`, [pvId]);
      const isBlank = (note: string | null) => /^文本层仅 \d+ 字符|^OCR 空文本/.test(note ?? "");
      const unclear = rows.filter((x) => !isBlank(x.note)).map((x) => x.page_no);
      const blank = rows.length - unclear.length;
      if (unclear.length || blank) out.push({ filename: dv.filename, pages: unclear.slice(0, 30), total: unclear.length, blank });
      if (out.length >= 20) break;
    }
    return out;
  }
  /** 本次任务只读了前 5 万字的材料（余项续复核 RC-B-05 顺带项）。 */
  function truncatedReads(db2: KernelDb, runId: string | null): string[] {
    if (!runId) return [];
    const ev = db2.get<{ payload: string }>(`SELECT payload FROM run_events WHERE run_id = ? AND type = 'materials.loaded' ORDER BY seq DESC LIMIT 1`, [runId]);
    const t = parseJson<any>(ev?.payload ?? "{}", {})?.truncated;
    return Array.isArray(t) ? t.filter((x: unknown): x is string => typeof x === "string").slice(0, 20) : [];
  }

  /** 材料缺口的份数与文件名（文件名只在新版本记录的事件里有；复核 RB16B-07）。 */
  function materialGaps(db2: KernelDb, runId: string | null): { count: number; files: string[] } {
    if (!runId) return { count: 0, files: [] };
    const e = db2.get<{ payload: string }>(`SELECT payload FROM run_events WHERE run_id = ? AND type = 'materials.loaded' ORDER BY seq DESC LIMIT 1`, [runId]);
    if (!e) return { count: 0, files: [] };
    const m = parseJson<any>(e.payload, {});
    const requested = Number(m.requested ?? 0) || 0;
    const loaded = Number(m.loaded ?? 0) || 0;
    const failed = Number(m.failed ?? 0) || 0;
    const files = Array.isArray(m.missing) ? m.missing.map((x: any) => (typeof x?.filename === "string" ? x.filename : null)).filter((x: string | null): x is string => !!x) : [];
    return { count: Math.max(failed, requested - loaded, 0), files };
  }

  /** 成果引用面板中「未核实（离线）」的引用数（citations.verified 事件 payload；案号离线未核 → 签发门禁）。 */
  function unverifiedOfflineCount(db2: KernelDb, runId: string | null): number {
    if (!runId) return 0;
    // 每次尝试各有一条（重新运行后序号分段，不再被当成重复丢掉）：只算最近一次，不把两次尝试的数加在一起
    const evs = db2.all(`SELECT payload FROM run_events WHERE run_id = ? AND type = 'citations.verified' ORDER BY event_id DESC LIMIT 1`, [runId]);
    let n = 0;
    for (const e of evs as any[]) {
      const payload = parseJson<any>(e.payload, {});
      n += Number(payload.unverified_offline ?? 0);
    }
    return n;
  }

  /** 导出前逐来源校验 export 动作（§2.2：权限不足时停止相应动作）。 */
  function assertExportAllowed(lawdb2: Lawdb, db2: KernelDb, runId: string | null): void {
    if (!runId) return;
    const evs = db2.all(`SELECT payload FROM run_events WHERE run_id = ? AND type = 'citations.verified'`, [runId]);
    const sources = new Set<string>();
    for (const e of evs as any[]) {
      for (const v of parseJson<any>(e.payload, {})?.verdicts ?? []) {
        if (v?.lsv_id) {
          const s = lawdb2.sourceOfVersion(String(v.lsv_id));
          if (s) sources.add(s);
        }
      }
    }
    for (const s of sources) lawdb2.assertAction(s, "export");
  }

  /**
   * 经中软共享中继同步的事项：成员调整与密钥轮换须由中继上的控制成员（最先经中继同步该事项的负责人）操作（第二轮复核 S11B-19）——
   * 其他负责人的电脑做了，新纪元在中继上登记不上，控制成员不知道这次移出，被移出者会继续收到新内容。
   */
  /**
   * 本机无法确认该事项的负责人时不在本机调整成员（第七轮复核 S11B-52：这期间的调整只在本机生效、发不出去，被移出者仍收到其他成员的新内容）。
   * 纪元冲突不拦：负责人在本机重新轮换正是解除冲突的出路（轮换后本机的冲突告警即清除；非负责人设备的冲突只由冲突另一方的新纪元解除）。
   */
  function requireNoSyncAlert(matterId: string, what: string): void {
    if (!db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind = 'owner_unverifiable'`, [matterId])) return;
    // 第 73 批（D-310）：律师层的话——说清现在不能做什么、等什么会好、实在不行找谁
    throw new DomainError("forbidden", `这台电脑暂时确认不了这个事项的负责人是谁，现在不能${what}：负责人的电脑同步一次后会自动恢复；负责人都已离所的，请联系中软客服`, 403, { reason: "owner_unverifiable" });
  }

  function hasActiveDevice(tenantId: string, userId: string): boolean {
    return !!db.get(`SELECT 1 AS x FROM devices WHERE tenant_id = ? AND member_id = ? AND status = 'active' AND role <> 'node'`, [tenantId, userId]);
  }

  /** 本机记下的姓名（本机发出的邀请、事项成员、本人激活记录）；不认识时退回成员编号（fallback 传 null 则返回 null）。 */
  function displayNameOf(userId: string, fallback: string | null = userId): string | null {
    if (userId === keyctx.device.cert.memberId && config.activation?.member_name) return config.activation.member_name;
    const n = db.get<{ display_name: string }>(`SELECT display_name FROM users WHERE user_id = ?`, [userId])?.display_name;
    return n && n !== userId ? n : fallback;
  }

  function holdsFirmRoot(): boolean {
    try {
      getFirmRootPrivateKey(keyctx.keysDir);
      return true;
    } catch {
      return false;
    }
  }

  function canRemoveMembers(id: Identity): boolean {
    const role = db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId])?.role;
    return role === "firm_admin" && keyctx.device.cert.role === "admin" && !!deps.controlPlane && holdsFirmRoot();
  }

  /**
   * 第 74 批（U-6）：看页面用的同事名单（成员编号 → 名单项）：账号工作空间里两分钟内取过的直接用，取不到用本机缓存；
   * 旧律所体系、个人空间、缓存也没有 → null（不按名单筛，照旧只看电脑）。只用来收紧（不列已离开的人），不放宽任何权限。
   */
  async function rosterForView(id: Identity): Promise<Map<string, RosterMember> | null> {
    if (!accountMode()) return null;
    let members: RosterMember[] = [];
    try {
      members = (await loadRoster(id, 120_000)).members;
    } catch {
      members = cachedRoster(id)?.members ?? [];
    }
    return members.length > 0 ? new Map(members.map((x) => [x.user_id, x])) : null;
  }

  /** 第 74 批（U-6）：按同事名单这位已不在团队里（被移出、本人退出、停用，或根本不在名单上）；没有名单时 false。 */
  function rosterDeparted(roster: Map<string, RosterMember> | null | undefined, userId: string): boolean {
    return !!roster && roster.get(userId)?.status !== "active";
  }

  // ─── 第 74 批（D-316，A6 K-8 / C-3）：交接状态上报——只报两个计数，不报标题、编号、成员 ───

  /**
   * 本人的交接计数：进行中的团队共享事项里，本人是负责人、且没有别的在用负责人（名单里在用、电脑能接收）的件数；
   * 本人是同步管理人（中继上的控制成员）的件数。示例事项、已删除、已结案的不算（结案的按导出归档交接，不在这里）。
   */
  async function handoverCounts(id: Identity): Promise<{ sole_owner_matters: number; controller_matters: number }> {
    const roster = await rosterForView(id);
    const rows = db.all<{ matter_id: string }>(
      `SELECT m.matter_id FROM matters m
         JOIN matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL AND mm.matter_role = 'owner'
        WHERE m.tenant_id = ? AND m.status = 'active' AND m.collab_scope = 'team' AND COALESCE(m.lifecycle, 'active') = 'active'
          AND m.matter_id NOT IN (SELECT matter_id FROM sample_matters WHERE removed_at IS NULL)`,
      [id.userId, id.tenantId],
    );
    let sole = 0;
    let controller = 0;
    for (const r of rows) {
      const others = db.all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND matter_role = 'owner' AND removed_at IS NULL AND user_id <> ?`, [r.matter_id, id.userId]);
      if (!others.some((o) => canReceiveOf(o.user_id, id) && !rosterDeparted(roster, o.user_id))) sole += 1;
      if (deps.shareRelay?.controllerOf(r.matter_id) === id.userId) controller += 1;
    }
    return { sole_owner_matters: sole, controller_matters: controller };
  }

  /** 例行上报的刷新间隔：计数没变也至少这么久发一次（缺省 6 小时；ZR_HANDOVER_REPORT_MS 可调，至少 1 分钟；off 关掉自动上报）。 */
  const HANDOVER_REFRESH_MS = config.env.ZR_HANDOVER_REPORT_MS === "off" ? 6 * 3600_000 : Math.max(60_000, Number(config.env.ZR_HANDOVER_REPORT_MS ?? 6 * 3600_000) || 6 * 3600_000);
  /** 两次实际发送之间至少隔这么久（限频；计数变了也等到这个间隔之后补发一次）。 */
  const HANDOVER_MIN_GAP_MS = 30_000;
  let handoverInflight: Promise<Record<string, unknown>> | null = null;
  let handoverLast: { at: number; key: string } | null = null;
  let handoverTriedAt = 0;
  let handoverTimer: NodeJS.Timeout | null = null;

  /**
   * 上报一次（单飞：正在报就等它）。不是账号团队空间、旧云端（/v1/meta 没有 member_handover）、没有会话、电脑已停用时不发；
   * 计数与上次发成的一样且不到刷新间隔不发；距上次尝试不足 30 秒不发（计数变了的，到点补发）。force（用例、界面“立即上报”）跳过后两条。失败不抛。
   */
  function reportHandover(id: Identity, reason: string, force = false): Promise<Record<string, unknown>> {
    if (handoverInflight) return handoverInflight;
    handoverInflight = (async (): Promise<Record<string, unknown>> => {
      const cp = deps.controlPlane;
      if (!cp || !accountMode()) return { sent: false, reason: "not_supported" };
      if (deps.governance?.exitMode()) return { sent: false, reason: "exit_mode" };
      if (deps.account?.meta?.()?.workspace_kind !== "team") return { sent: false, reason: "not_team" };
      if (!deps.account?.session()) return { sent: false, reason: "no_session" };
      const fs = (await deps.account?.features?.().catch(() => null)) ?? null;
      if (!fs) return { sent: false, reason: "offline" };
      if (!fs.includes("member_handover")) return { sent: false, reason: "not_supported" };
      const counts = await handoverCounts(id);
      const key = `${counts.sole_owner_matters}/${counts.controller_matters}`;
      const now = Date.now();
      if (!force && handoverLast && handoverLast.key === key && now - handoverLast.at < HANDOVER_REFRESH_MS) return { sent: false, reason: "unchanged", counts };
      if (!force && now - handoverTriedAt < HANDOVER_MIN_GAP_MS) {
        scheduleHandover(id, HANDOVER_MIN_GAP_MS - (now - handoverTriedAt) + 100);
        return { sent: false, reason: "rate_limited", counts };
      }
      handoverTriedAt = now;
      try {
        await cp.account("POST", "/v1/me/offboarding", counts);
        handoverLast = { at: now, key };
        slog.event("KERNEL_HANDOVER_REPORT", { outcome: "sent", reason: /^[a-z_]{1,20}$/.test(reason) ? reason : "other" });
        return { sent: true, reason, counts };
      } catch (e) {
        const code = String((e as { code?: unknown })?.code ?? (e as Error)?.message ?? "error");
        const c = /^[a-z0-9_]{1,60}$/.test(code) ? code : "other";
        slog.event("KERNEL_HANDOVER_REPORT", { outcome: "failed", reason: c });
        return { sent: false, reason: c, counts };
      }
    })().finally(() => {
      handoverInflight = null;
    });
    return handoverInflight;
  }

  /** 稍后再报一次（防抖：已排着的不再排）。ZR_HANDOVER_REPORT_MS=off（用例）时不自动排。 */
  function scheduleHandover(id: Identity, delayMs: number): void {
    if (config.env.ZR_HANDOVER_REPORT_MS === "off" || handoverTimer) return;
    handoverTimer = setTimeout(() => {
      handoverTimer = null;
      void reportHandover(id, "change").catch(() => undefined);
    }, Math.max(1_000, delayMs));
    handoverTimer.unref?.();
  }

  /** 负责人 / 同步管理关系可能变了（转让、加人、移出、移交、建 / 改 / 结案 / 删事项，收到同事的成员变更）：3 秒后按需上报。 */
  function noteHandoverChanged(id: Identity): void {
    scheduleHandover(id, 3_000);
  }

  /**
   * 离所交接的一件事项（B-10）：只在这台电脑上的事项（或团队里已没有在用同事的）看最近一次导出归档之后有没有新改动；
   * 团队事项看还有没有别的在用负责人、本人是不是中继上的控制成员。
   * 第 74 批（U-6）：可接手的同事与“另有负责人”都排除已离开团队的人（同事名单 status ≠ active）；电脑按 canReceiveOf（在用、未墓碑）。
   */
  function offboardingItem(m: OffboardingMatterRow, id: Identity, roster: Map<string, RosterMember> | null = null): Record<string, unknown> & { status: "ok" | "needs_archive" | "needs_owner" | "needs_handoff" } {
    // 已结案的事项不能再加负责人（复核 R15A-18）：按导出归档交接
    const colleagues =
      m.collab_scope === "team" && (m.lifecycle ?? "active") === "active"
        ? db
            .all<{ user_id: string; matter_role: string }>(`SELECT user_id, matter_role FROM matter_members WHERE matter_id = ? AND removed_at IS NULL AND user_id <> ? ORDER BY added_at`, [m.matter_id, id.userId])
            .filter((x) => canReceiveOf(x.user_id, id) && !rosterDeparted(roster, x.user_id))
            .map((x) => ({ user_id: x.user_id, name: roster?.get(x.user_id)?.name ?? displayNameOf(x.user_id, null), role: x.matter_role }))
        : [];
    const base = { matter_id: m.matter_id, title: m.title, scope: m.collab_scope === "team" ? "team" : "personal", closed: (m.lifecycle ?? "active") !== "active", colleagues };
    if (colleagues.length === 0) {
      const archivedAt = db.get<{ at: string | null }>(`SELECT MAX(created_at) AS at FROM audit_events WHERE action = 'matter.archive_exported' AND object_kind = 'matter' AND object_id = ?`, [m.matter_id])?.at ?? null;
      const changed = [
        m.created_at,
        db.get<{ at: string | null }>(`SELECT MAX(created_at) AS at FROM document_versions WHERE matter_id = ?`, [m.matter_id])?.at,
        db.get<{ at: string | null }>(`SELECT MAX(created_at) AS at FROM artifact_versions WHERE matter_id = ?`, [m.matter_id])?.at,
        db.get<{ at: string | null }>(`SELECT MAX(updated_at) AS at FROM runs WHERE matter_id = ?`, [m.matter_id])?.at,
        // 复核 R15A-06：风险卡决定、事实的提交与确认、签发记录也进归档——这些变了同样要重新导出
        db.get<{ at: string | null }>(`SELECT MAX(COALESCE(decided_at, created_at)) AS at FROM risk_cards WHERE matter_id = ?`, [m.matter_id])?.at,
        db.get<{ at: string | null }>(`SELECT MAX(COALESCE(decided_at, created_at)) AS at FROM matter_facts WHERE matter_id = ?`, [m.matter_id])?.at,
        db.get<{ at: string | null }>(`SELECT MAX(a.created_at) AS at FROM approvals a JOIN artifact_versions v ON v.artifact_version_id = a.artifact_version_id WHERE v.matter_id = ?`, [m.matter_id])?.at,
      ].reduce<string>((a, b) => (b && b > a ? b : a), "");
      // 严格早于导出才算导出过（同一毫秒里的改动按“导出后又有改动”处理——宁可多导一次，不漏）
      return { ...base, status: archivedAt && changed < archivedAt ? "ok" : "needs_archive", archived_at: archivedAt };
    }
    const relayController = deps.shareRelay?.controllerOf(m.matter_id) === id.userId;
    const otherOwner = colleagues.some((c) => c.role === "owner");
    return { ...base, status: !otherOwner ? "needs_owner" : relayController ? "needs_handoff" : "ok", relay_controller: relayController };
  }

  /**
   * 经中软同步的事项，成员调整与轮换只能由最先同步它的负责人（中继上的“控制成员”）在其电脑上做。
   * 第 73 批（D-310）：报错原句给律师看——只说“这个事项的同步由谁管理、请他来调整”，不讲中继、控制成员、策略、密钥；
   * 机器可判的原因在 detail.reason（relay_policy_stale / relay_controller_pending / relay_state_broken / relay_controller_not_owner /
   * relay_controller_departed / relay_controller_other），另带 manager_user_id 与 manager_name（知道是谁时）。
   */
  function requireRelayController(matterId: string, what: string): void {
    const ctl = deps.shareRelay?.foreignController(matterId);
    if (!ctl) return;
    const deny = (msg: string, reason: string, extra: Record<string, unknown> = {}) => new DomainError("forbidden", msg, 403, { reason, ...extra });
    if (ctl === "~") throw deny(`这个事项的同事之间同步暂停了（所内的规则需要更新）：请先联网同步一次再${what}；暂停期间在这里调整同事不会生效`, "relay_policy_stale");
    if (ctl === "?") throw deny(`正在确认这个事项的同事名单由谁管理：请稍后再${what}（可先点“立即同步”）`, "relay_controller_pending");
    const row = db.get<{ matter_role: string; removed_at: string | null }>(`SELECT matter_role, removed_at FROM matter_members WHERE matter_id = ? AND user_id = ?`, [matterId, ctl]);
    const name = displayNameOf(ctl) ?? ctl;
    const who = { controller_user_id: ctl, controller_name: name };
    // 第三轮复核 S11A-31：控制成员根本不是本事项成员（被抢先登记）时，如实说明须找中软客服
    if (!row) throw deny(`这个事项的同事名单状态异常，现在不能${what}：请联系中软客服处理这个事项`, "relay_state_broken");
    // 第 74 批（D-315）：他已离开团队（签名的离开名单或同事名单，或电脑都已停用）——由在册负责人接手同步管理（matters.relay_takeover），
    // 不再让律师去找已离开的人，也不再叫律师联系中软客服办理交接。takeover_confirmed：已有签名确认，可以直接接手；否则接手时先同步一次
    const tenantId = db.get<{ tenant_id: string }>(`SELECT tenant_id FROM devices WHERE device_id = ?`, [keyctx.device.deviceId])?.tenant_id ?? "";
    const ctlDevices = db.all<{ status: string }>(`SELECT status FROM devices WHERE tenant_id = ? AND member_id = ? AND role <> 'node'`, [tenantId, ctl]);
    const stopped = ctlDevices.length > 0 && ctlDevices.every((d) => d.status !== "active");
    const gone = departedMembers(db, keyctx.keysDir, tenantId, { self: keyctx.device.cert.memberId }).get(ctl) ?? null;
    if (gone) {
      throw deny(`这个事项的同事之间同步由${name}负责，他已离开团队：先改由你负责同步，再${what}`, "relay_controller_departed", { ...who, takeover: true, takeover_confirmed: !!gone.confirmed });
    }
    // 第 74 批（D-330 第 1 条）：只是电脑都已停用、不在离开名单里（可能正在换电脑，旧律所体系也没有离开名单）——不能接手（中软那边同样不认），
    // 请他在新电脑上同步一次后由他来做；他确已离所的，接手须中软按事项处理
    if (stopped) {
      throw deny(
        `这个事项的同事之间同步由${name}管理，他的电脑都已停用：他换了电脑的，请他在新电脑上同步一次后再${what}；他已离所的，请联系中软客服处理这个事项`,
        "relay_controller_devices_stopped",
        who,
      );
    }
    if (row.removed_at || row.matter_role !== "owner") throw deny(`这个事项的同事名单由${name}管理，而他已不是负责人，现在不能${what}：请联系中软客服办理交接`, "relay_controller_not_owner", who);
    throw deny(what === "加人" || what === "移出同事" ? `这个事项的同事名单由${name}管理：请他来加人或移出` : `这个事项的同事名单由${name}管理：请他在自己的电脑上${what}`, "relay_controller_other", who);
  }

  /**
   * 当前事项密钥纪元：本机持有面向自己包裹的最高纪元（无记录为 1）。不取全部包裹的最大值——同步送来的、没有本机包裹的纪元
   * 不改变本机用哪把密钥加密（第 11 批复核 S11A-02）。
   */
  function currentMatterEpoch(db2: KernelDb, matterId: string): number {
    const r = db2.get<{ e: number | null }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ? AND wrapped_for = ?`, [matterId, keyctx.device.deviceId]);
    return r?.e ?? 1;
  }

  const w1 = createW1Api({
      db,
      deviceId: keyctx.device.deviceId,
      tokens: tokens ?? null,
      approvals: deps.approvals ?? null,
      qa: deps.qa ?? null,
      kap: deps.kap ?? null,
      matterPolicy: (mid) => {
        if (!deps.matterPolicy) throw new DomainError("not_found", "当前引擎没有运行策略", 404);
        return deps.matterPolicy(mid);
      },
      requireRunAccess: (rid, id) => requireRunAccess(db, rid, id),
      assertLocalRun: (run, id) => ownRun(run, id),
      requireMatterWriter: (mid, id) => requireMatterWriter(db, mid, id),
      audit: (id, action, kind, objectId, detailHash) => audit(db, id, action, kind, objectId, detailHash, keyctx),
      deviceFacts: async () => {
        const ledger = (await deps.kap?.capabilities()) ?? null;
        return ledger ? { ledger } : null;
      },
      gateFacts: () => (gate ? { running: gate.running, routes: gate.routes(), search_configured: !!gate.upstreams.search, fetch: gate.upstreams.fetch ?? "disabled" } : null),
  });
  let envProbeCache: { at: number; result: EnvProbeResult } | null = null;
  /** 脱敏诊断包（导出与上传预览共用同一生成）。 */
  const buildDiag = (id: Identity) =>
    buildDiagnostics({
      db,
      tokens: tokens ?? null,
      tenantId: id.tenantId,
      deviceId: keyctx.device.deviceId,
      signer: keyctx.device.signer,
      status: async () => api["kernel.status"]!({}, id),
      capabilities: async () => w1["kernel.capabilities"]!({}, id),
      logsDir: join(config.workspaceDir, "logs"),
      envProbe: async () => all["device.env_probe"]!({}, id),
    });
  /** 待确认上传的诊断包（内容摘要 → 生成者与内容；只在内存，10 分钟；每人只留最近一份）。 */
  const pendingUploads = new Map<string, { at: number; userId: string; data_base64: string }>();
  const UPLOAD_PREVIEW_TTL_MS = 10 * 60_000;
  const safeJsonText = (t: string): Record<string, unknown> => {
    try {
      const v = JSON.parse(t) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  // 发送途中内核退出留下的“进行中”记录：结果不明（复核 S9B-02）
  db.run(`UPDATE support_uploads SET status = 'unknown', error_code = 'interrupted', updated_at = ? WHERE status = 'pending'`, [new Date().toISOString()]);
  const all: Record<string, Handler> = {
    ...api,
    ...w1,
    ...diagnosticsHandlers(cx),
  };
  // 第 74 批（D-316）：负责人 / 同步管理可能变了的方法成功之后，按需上报交接计数（防抖、单飞；计数没变不发）
  for (const m of HANDOVER_TRIGGERS) {
    const h = all[m];
    if (!h) continue;
    all[m] = async (p, id) => {
      const r = await h(p, id);
      noteHandoverChanged(id);
      return r;
    };
  }
  return all;
}

/**
 * 内核 API（方案 v5.0 第 4 篇 §15.2：界面、加载项、节点共用的本机内核接口）。
 * 由 v4.0 BFF HTTP 路由平移为进程内方法；桌面（IPC）、Office 加载项（命名管道/本机端口）、
 * 所内节点都走这同一份方法表。签发已接入设备签名（§6.3）；审计事件入签名 hash 链（§6.4）；
 * 策略事件的签发人角色签名在同步阶段接入（当前经审计事件上链留痕）。
 */
import { BRIEF_EVENT, briefText } from "../services/argument-brief.ts";
import { accountMetaOf, GUIDE_STEP_KEYS, inviteCodeOf, kindOf, personOf, teamNameOf, validAid, workspaceItems, WORKSPACE_ROLES, type AccountMeta } from "../services/workspaces.ts";
import { accountErrorText, accountFailure, controlPlaneErrorText, CP_RULE_REJECTIONS, isTransientCpCode, maskedPhoneOrNull, onboardingStateText, seatBlockReason } from "../account-session.ts";
import { fetchRegistrationMeta, loginBody, smsPhoneInput, smsSendResult } from "../services/onboarding.ts";
import { diagnoseView } from "../services/cloud-connection.ts";
import { materialIdsRead, materialsCheckOf } from "../services/material-reads.ts";
import { createMatterAskApi, viewingOf, type MatterAskDeps } from "../services/matter-ask.ts";
import { artifactLength, lengthTargetOf } from "../services/text-length.ts";
import { followUpChain, reviewLawLines } from "../executor/executor.ts";
import { runDocIssues } from "../executor/doc-reconcile.ts";
import { BUILTIN_MODEL_IDS, catalogProblemText, catalogReasonText, ModelCatalogService, type ModelScope } from "../services/model-catalog.ts";
import { saveModelPref, selectedModelOf } from "../services/model-prefs.ts";
import { launchCheck, QUOTA_VIEW_MAX_AGE_MS, type LaunchHint } from "../services/launch-check.ts";
import { withUsageWhere, type UsageWhereRow } from "../services/usage-where.ts";
import { calcDeadline } from "../tools/tools/deadline.ts";
import { localToday } from "../services/local-date.ts";
import { createPrivateKey, createPublicKey, randomBytes, randomUUID } from "node:crypto";
import { errFields, slog } from "@zr-legal/safe-log";
import { existsSync, readFileSync, lstatSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { writeExportFile } from "../services/export-file.ts";
import { createNewDeviceConfirmApi } from "../services/new-device-confirm.ts";
import { createSupportPackagesApi } from "../services/support-packages.ts";
import { createArchiveApi } from "../services/archive-copy.ts";
import { buildExternal, recordExport } from "../services/external-export.ts";
import type { CpAuditRecord, FirmPolicyBody as FirmPolicyBodyT } from "@zr-legal/firm-trust";
import { SUPPORT_MAX_UPLOAD_BYTES } from "@zr-legal/egress-gate";
import { supportErrorText } from "../services/support-errors.ts";
import { parseReminderInput, remindAtOf, type ReminderService } from "../services/reminders.ts";
import { syncAlertsView, type ShareRelaySync } from "../services/share-relay.ts";
import type { DeviceShareConfirm } from "../services/device-share.ts";
import { readRosterCache, rosterFromReply, rosterOfflineCode, rosterUnsupportedCode, writeRosterCache, type RosterMember } from "../services/team-roster.ts";
import { departedMembers, type DepartedInfo } from "../services/departed.ts";
import { carriedRelaxations, daysLeftOf, enableBodyOf, expiringOf, normalizedBody, pendingSignatureOf, sameBody, seatProblemOf, shareRelayClosedOf, shareRelayManageReason, shareRelayReminderOf, shareRelayStateOf, signerCount, type ShareRelayState } from "../services/share-relay-policy.ts";
import { recordSuspectReview, sendPreview, summarizeSend, type SendSummary, type SuspectView } from "../services/send-preview.ts";
import {
  ConsentStatus,
  CollabScope,
  DomainError,
  ModelEndpoint,
  RunStatus,
  TERMINAL_RUN_STATUSES,
  assertIdempotencyKey,
  forbidden,
  newId,
  notFound,
  sha256Hex,
  validation,
  type FaultCode,
} from "@zr-legal/domain";
import { aiBlockOf, assertAi, isBasisBlock, matterBlock, type AiBlock, type AiBlockCode } from "../services/ai-block.ts";
import { pendingBasisLabels, type EgressGate } from "@zr-legal/egress";
import { countTokens, MatterTokenizer } from "@zr-legal/tokenizer";
import { skillQualityChecklist, skillSnapshot, type SkillsBundleStatus } from "../skills-bundle.ts";
import type { ContentUpdater } from "../services/content-updates.ts";
import type { ModelBroker } from "@zr-legal/model-broker";
import type { Lawdb } from "@zr-legal/lawdb";
import { ocrModelsAvailable, type OcrModelPaths } from "@zr-legal/parse-ocr/client";
import {
  b64urlDecode,
  canonicalJson,
  combineRecoveryPrivateKey,
  createBreakGlassRecord,
  generateMatterKey,
  hashBreakGlassRecord,
  sha256B64,
  unwrapMatterKey,
  unwrapPrivateKeyScrypt,
  verifyBytes,
  verifyDeviceCertificate,
  wrapPrivateKeyScrypt,
  type DeviceCertificate,
} from "@zr-legal/keys";
import type { KernelDb } from "../db.ts";
import type { MatterTokenStore } from "../egress/matter-tokens.ts";
import { upstreamTransport, type KernelGate } from "../egress/kernel-gate.ts";
import { applyStructuredPatches } from "../services/structured-patch.ts";
import { authorizationStateOf, basisCompleteOf, dataLevelOf, parseBasis, BASIS_KEYS } from "../egress/gate-host.ts";
import { egressRecordForeign, localEgressSql } from "../services/egress-origin.ts";
import { recordAuthorization, sameAuth } from "../services/authorization-sync.ts";
import { assertLocalRun, localRunSql, runIsLocal } from "../services/run-ownership.ts";
import { currentShareBasis, insertShareBasis, normalizeShareBasis, SHARE_BASIS_AUDIT_ACTION, shareBasisAuditDetail, shareBasisHistory, shareBasisViewOf, type ShareBasisInput, type ShareBasisView } from "../services/share-basis.ts";
import { AI_NOTICE_VERSION, AI_SUBPROCESSORS, AUTHORIZATION_AUDIT_ACTION, BASIS_SOURCES, NEEDS_REF_REASON, authorizationHistory, dataFlowsFor, noticeCovered, noticeVersionFor, NOTICE_RECONFIRM_REASON, normalizeRef, subprocessorsFor, EXTERNAL_NOTICE_HINT, externalNoticeHint, type BasisSource, type DataFlowEntry } from "../services/ai-authorization.ts";
import type { EgressApprovalStore } from "../services/egress-approvals.ts";
import type { QaChatService } from "../services/qa-chat.ts";
import type { KapAgentClient, KapMatterPolicy } from "../executor/kap-agent-client.ts";
import { createW1Api } from "./w1.ts";
import { buildDiagnostics } from "../services/diagnostics.ts";
import { nowIso } from "../db.ts";
import type { BlobStore } from "../blobs.ts";
import type { TaskQueue } from "../queue.ts";
import type { KernelConfig } from "../config.ts";
import { runModeOf, type Identity } from "../identity.ts";
import type { AsyncMutex } from "../mutex.ts";
import { certInDirectory, directoryGated, wrappableDevices } from "../device-directory.ts";
import { wrapForEscrow, wrapForMembers, wrapForSelf } from "../key-wrap.ts";
import { currentTenantEpoch, ensureNodeDevice, getDeviceKeys, getFirmRootPrivateKey, stageDeviceRecovery, type KernelKeyContext } from "../devices.ts";
import { archivedCertsOf, certVerifying, deviceTombstoned, rowPayloadHash, verifyCertSignature } from "../ledger-signer.ts";
import { syncExport, syncImport, syncStatus, type SyncDeps } from "../sync-engine.ts";
import { addOrUpdateMember, chainSummary, chainView, deleteStatementOf, hasChain, keyFingerprint, rebootstrapMatter, refreshChain, rotateChainKey, writeAnchor, writeEvent, writeGenesis } from "../member-log.ts";
import { docxHeaderFooterTexts, parseDocument } from "../services/parser.ts";
import { detectClassifiedMarking, type ClassifiedFinding } from "../services/classified-marking.ts";
import { restoreArtifactBytes } from "../services/export-restore.ts";
import { decideOutline, hasOutlineUnconfirmed, listOutlines, outlineFactsToConfirm, outlineUnconfirmedReason, refreshOutlineFacts } from "../services/argument-outlines.ts";
import { addColumn, cellContext, createTable, decideCell, draftFromTable, exportTable, getTable, ledgerReminderCandidates, listTables, pushCellsToFacts, removeColumn, TABLE_TEMPLATES } from "../services/review-tables.ts";
import { createTodo, deleteTodo, derivedTodos, listTodos, returnedToMe, updateTodo } from "../services/matter-todos.ts";
import { reviewNoticeEnabled, setReviewNoticeEnabled } from "../services/review-notices.ts";
import { dropOrphanBlobs, markRunSourcesQuarantined, quarantineRows, quarantineText, removalReachesTeam } from "../services/material-removal.ts";
import { deriveReviewFlow, headsNow, isTeamMatter, markLocalWrite, nextReviewSeq, reconcileArtifactStatus, reviewNoteOf, signDelivery, SIGN_ROLES, writeReviewEvent } from "../services/review-flow.ts";
import { triageMatter } from "../services/material-triage.ts";
import { findHits, getTemplate, HIT_KIND_TEXT, listTemplates, matchClauses, prepareTemplate, removeTemplate, replaceHits, saveTemplate, TEMPLATE_CONTRACT_TYPES, TEMPLATE_PLACEHOLDER, textHits } from "../services/firm-templates.ts";
import { holidaySource } from "../tools/tools/cn-holidays.ts";
import { planTemplate, applyTemplateTodos, templatesView } from "../services/matter-templates.ts";
import { activeRules, discardDraft, listRuleSets, retireRules, RULES_SKILLS, saveRules, snapshotOf, type RulesSnapshot } from "../services/review-rules.ts";
import { clearWritingPrefs, getWritingPrefs, hasPrefs, setWritingPrefs } from "../services/writing-prefs.ts";
import { pendingChecks, unsignedLatestArtifacts } from "../services/pending-checks.ts";
import { buildMatterArchive } from "../services/matter-archive.ts";
import { closeMatter, deletionReceiptOf, lifecycleOf, purgeMatter, reissueReceiptRelayCopy, relayCopyOf, reopenMatter, requireActiveMatter, RETENTION_YEARS, setLegalHold, verifyDeletionReceipt, type LifecycleDeps, type RelayDeletePlan } from "../services/matter-lifecycle.ts";
import { buildRedlineFromCards, counterChanges, decideBatch, rejectMissingCard, cardCells, cardPages, quotePages, exportReviewTable, previewRedlineFromCards, decideFact, decideRiskCard, setRiskCardNature, listFacts, listRiskCards, riskCardProgress, submitRiskCards } from "../services/review-cards.ts";
import { factOcrFlags } from "../services/ocr-uncertain.ts";
import { LIT_SAMPLE_ISSUES, LIT_SAMPLE_TITLE, SAMPLE_CARDS, SAMPLE_FILENAME, SAMPLE_TITLE, assertNotSample, litigationSampleMaterials, sampleContract } from "../services/sample-matter.ts";
import { probeEnvironment, type EnvProbeResult } from "../services/env-probe.ts";
import { firstLineTitle, isTitledFilename } from "../services/artifact-title.ts";
import { adjudicate, compareAnnotations, normalizeDocs, openEvalBytes, openEvalFile, parseDecisions, reportFileText, runRecallEval, workFileText } from "../services/recall-eval.ts";
import { isImage, isPdf, ocrReady, parseWithPipeline, type RichParseOutcome } from "../services/parse-pipeline.ts";
import { estimatePoints, scenarioCap } from "../services/estimate.ts";
import { chargedDisplay, estimateDisplay } from "../services/usage-display.ts";
import { docxRenderReport } from "../tools/tools/docx.ts";
import { courtFilingStyle, createDocx, createStyledDocx, docxListLabels, extractParagraphs, isCourtFiling, isHouseStyled, isPartyDocument, markExternal, markInternal, markPrintHtml, markdownToBlocks, partyDocumentStyle, renderDocxHtml, renderDocxPrintHtml, renderXlsxHtml, resolveComments, restyleDocx, sanitizeDocx } from "@zr-legal/docx-engine";
import { redlineAuthorOf, docStyleView, houseStyleFor, setDocStyle, setDocTemplate } from "../services/doc-style.ts";
import { isToolOperationInFlight } from "../local-server.ts";
import { MATTER_STAGES } from "../services/matter-facts.ts";
import { artifactFactMarks, type FactMark } from "../services/artifact-facts.ts";
import { markFactWrite } from "../services/fact-sync.ts";
import { placeholdersOf } from "../services/placeholders.ts";
import { artifactCitationBlock, artifactText, checkArtifactCitations, CITATIONS_CASES_CHECK_KEY, uncheckedCitations, withDecisions, type ArtifactCitationCheck, type CitationDecision } from "../services/artifact-citations.ts";
import { rankTitles, type TitleCandidate } from "../services/title-search.ts";
import { latestVersionOf, withFileVersions } from "../services/artifact-lineage.ts";
import { appDataRoot, createMatterFolderApi, folderViewOf, materialSnippets, searchMaterials } from "../services/matter-folder.ts";
import { inboxDrafts, markSeen } from "../services/home-inbox.ts";
import { expectedMinutes, expectedQuotaPct, intentMessages, pickedOption, sanitizeOptions } from "../services/intent.ts";
import { noteFactChange } from "../services/stale-basis.ts";
import { createDocPageApi, type DocPageApiDeps } from "../services/doc-page-api.ts";
import { confirmationError, createFirmGovernanceApi, enqueueRemovals, gateOf, relayRemovalOf, removalEventsOf } from "../services/firm-governance-api.ts";
import { escrowNotSettled, escrowSettled, type EscrowService } from "../services/escrow.ts";
import { searchBlocked, singleConfirmAllowed, type ConfirmedMatterAction } from "@zr-legal/firm-trust";
import { governanceBody, noteConfirmationUsed, riskMembers, type FirmGovernanceService } from "../services/firm-governance.ts";
import { createWordImportApi } from "../services/word-import-api.ts";
import { isHeldArtifact, resolvedCommentKeys } from "../services/word-import.ts";
import { recoverEditRuns, type EditRunDeps } from "../services/edit-run.ts";
import { createMatterPageApi, type MatterPageDeps } from "../services/matter-page-api.ts";
import { assertSignable, returnNote } from "../services/signoff.ts";
import { hasExternalExport } from "../services/external-export.ts";
import { mainCacheTtlOf, runLedger } from "../services/run-ledger.ts";
import { addTime, matterOfSubject, metricsXlsx, noteHits, setOutside, summarize, taskMetrics, type MetricsDeps } from "../services/metrics.ts";
import { EGRESS_PURPOSES, type EgressPurpose } from "@zr-legal/firm-trust/purposes";
import { recordLabel } from "../services/firm-records.ts";
import { OFFICE_NOTICE_VERSION } from "../services/office-jobs.ts";
import { materialTextOf } from "../services/material-text.ts";
import { createBoardApi } from "../services/board-api.ts";
import { createAnalysisApi, createReader } from "../services/analysis-api.ts";
import { createBatchPool } from "../services/batch-docs.ts";
import { createBatchApi } from "../services/batch-docs-api.ts";
import { caseInfo, type AnalysisDeps, type Reader } from "../services/analysis.ts";
import { createLearnedApi, type LearnedSnapshot } from "../services/learned-api.ts";
import { clearLearned, learnedPromptBlock, selectFor, type LearnedDeps } from "../services/learned.ts";
import { ledgerAnswers } from "../executor/executor.ts";
import { assertPersonalMatterAllowed, firmSwitch, refundOf, removedCopySealed } from "../services/firm-duties.ts";
import { assertMayJoin, isolationTodos } from "../services/isolation.ts";
import { isLibrary, IS_LIBRARY_SQL, pendingFor } from "../services/library.ts";
import { docTypeOf } from "../services/delivery-checks.ts";
import { beginShortTask, endShortTask, type ShortTaskKind } from "../services/short-tasks.ts";
import { lawRefsIn } from "../services/independent-review.ts";
import { needsOf } from "../services/skill-needs.ts";
import { matterBrief } from "../services/matter-record.ts";
import { BundleStore } from "../services/material-bundle.ts";
import { PREFILL_MAX_DOCS, clipDocs, prefillMessages, prefillableFields, verifyPrefill } from "../services/card-prefill.ts";

/** 第 78 批：成批导入（文件夹 / 压缩包）展开后的清单（本机内存，按人隔离、30 分钟不用即清）。 */
const materialBundles = new BundleStore();
import { materialCaseIndex } from "../services/case-provenance.ts";
import { noteDeliverableApproved, noteDeliverableExported, noteNodeTaskStarted, noteTaskFinished, noteTaskStarted, runAttemptNo, type ActivityContext } from "../services/activity-outbox.ts";

/** 出站记录里的用途（给人看的名字）与发出内容的摘要值；旧记录没有。 */
function useOfRecord(note: string | null): { use: string | null; sent_sha256: string | null } {
  const n = parseJson<{ use?: unknown; sent_sha256?: unknown }>(note, {});
  return { use: typeof n.use === "string" && Object.hasOwn(EGRESS_PURPOSES, n.use) ? EGRESS_PURPOSES[n.use as EgressPurpose] : null, sent_sha256: typeof n.sent_sha256 === "string" ? n.sent_sha256 : null };
}

export interface ApiDeps {
  /** V55 分析台：读材料的排队由这里建，任务里的工具也用同一个（同一份材料不读两遍）。 */
  readerRef?: { current: Reader | null };
  /** 第 77 批：专业数据库检索任务（内核启动后才建好，按引用取）。 */
  research?: () => import("../services/research-jobs.ts").ResearchJobs | null;
  /** 第 78 批：律所自有订阅的专业数据库（北大法宝、威科先行）连接管理。 */
  prodb?: () => import("../services/prodb.ts").ProdbService | null;
  /** 第 78 批（D-379）：通用办公任务（不挂事项）。不给即“本机没有启用通用办公”。 */
  office?: () => import("../services/office-jobs.ts").OfficeJobs | null;
  db: KernelDb;
  blobs: BlobStore;
  broker: ModelBroker;
  egress: EgressGate;
  queue: TaskQueue;
  config: KernelConfig;
  /** 签名法规库包（§9：法条核验全部离线；Source Registry 运行时强制）。 */
  lawdb: Lawdb;
  /** Agent 与 OCR 互斥锁（§4.5：8GB 笔记本互斥排队，内核级）。 */
  ioMutex: AsyncMutex;
  /** OCR 模型路径（缺失时 OCR 路径如实报不可用，文本层照常）。 */
  ocrModelPaths: OcrModelPaths;
  /** 隔离解析进程的 Node 与入口（W6：安装包为随包运行时；缺省当前进程）。 */
  parseWorker?: { execPath?: string | undefined; entry?: string | undefined } | undefined;
  /** 开发/测试 mock OCR（ZR_PARSE_OCR_MOCK=1）。 */
  parseMock: boolean;
  /** 探针 2：本机端点非白名单路径请求计数（遥测/更新/远程控制零外连的行为证据）。 */
  localStats: { rejectedPathRequests: number; rejectedPaths: string[]; rejectedToolCalls: number };
  /** 密钥体系上下文（§5.3：签名事件链、本机设备证书、律所公钥）。 */
  keyctx: KernelKeyContext;
  /** W1：出站批准凭据、无事项问答、kap 引擎（确认卡与提问通道）与事项运行策略。 */
  approvals?: EgressApprovalStore | null;
  qa?: QaChatService | null;
  /** 第 66 批：云端模型目录（models.list / models.select、runs.start 的 model 校验）；不给时按内置两项。 */
  modelCatalog?: ModelCatalogService | null;
  kap?: KapAgentClient | null;
  matterPolicy?: (matterId: string) => KapMatterPolicy;
  /** 急停撤销任务令牌（§15.2 runs.cancel）。 */
  revokeRun?: (runId: string) => void;
  /** 事项令牌存储（令牌化工作区；还原只给可信界面）。 */
  tokens?: MatterTokenStore;
  /** 出站闸门（状态与上游配置，“连接”页与设备页）。 */
  gate?: KernelGate;
  /** 律所治理（阶段 6：生效的律所策略、许可与退出模式、告警、公钥变更核对、事项匿名摘要）。 */
  governance?: FirmGovernance;
  /** 控制面客户端（配置了控制面时；请求经闸门代发）。 */
  controlPlane?: ControlPlaneClient | null;
  /**
   * 第 75 批（V49）：使用统计（4 种事件，只有时刻、枚举与小整数；services/activity-outbox.ts）的写入上下文——本账号档案的 activity_key。
   * 为空 = 不写（所内节点、待激活形态、用例）。写入与业务状态变更同一事务。
   */
  activity?: ActivityContext | null;
  /** 第 44 批：本机的账号会话（令牌只在内核与闸门之间流转，不给渲染层）。 */
  account?: {
    session(): AccountSessionFile | null;
    /** 上次登录的账号（退出登录后仍记得，只有邮箱、姓名、角色）。 */
    last?(): { email: string; name: string; role: string; phone?: string } | null;
    save(s: Omit<AccountSessionFile, "v" | "saved_at">): void;
    drop(): void;
    /** 控制面最近一次答复“要重新登录”的原因（null = 没有）。 */
    problem(): string | null;
    clearProblem(unlock?: boolean): void;
    setProblem(code: string): void;
    /** 第 68 批（D-294）：当前打开的档案是哪个账号（律所编号 + 成员标识）。 */
    current?(): { tid: string; member_slug: string };
    /** 第 68 批：云端是否支持“带设备签名登录别的账号”（/v1/meta account_switch）；不支持则不签名登录。 */
    signedLogin?(): Promise<boolean>;
    /**
     * 第 68 批：登录的是另一个账号 → 打开这台电脑上它的档案（会话随交接带过去），或为它登记新设备（换到待激活）；
     * 不能在这台电脑上继续（设备数已满等）抛出带原因的错误。返回给界面的答复。
     */
    switchTo?(j: Record<string, unknown>): Record<string, unknown>;
    /** 第 68 批：换到的账号电脑数已满时，用那次登录的会话就地移除它的一台旧电脑，再继续切换。 */
    unbindForLogin?(deviceId: string): Promise<Record<string, unknown>>;
    /** 第 71 批（V45，D-298）：同时登录已满时那次登录的会话（只在内存、10 分钟内）；same = 登录的就是本档案的账号（这台已登记的电脑重新登录）。 */
    holdLimitSession?(token: string, same: boolean): void;
    limitSessionPeek?(): { token: string; at: number; same: boolean } | null;
    clearLimitSession?(): void;
    /** 第 71 批：云端是否支持就地移除（device_limit_unbind）与让别的电脑退出登录（device_signout）。最近一次 /v1/meta 的结果；没取过按都不支持。 */
    cloudDeviceFeatures?(): { unbind: boolean; signout: boolean };
    /** 第 71 批：这台电脑上别的账号的工作空间个数（不列姓名）。 */
    otherProfiles?(): number;
    /** 第 72 批：云端能力（/v1/meta.features）；取不到为 null。 */
    features?(): Promise<string[] | null>;
    /** 第 72 批：这台电脑上已有的账号档案（律所编号 + 成员标识）。 */
    localProfiles?(): { tid: string; member_slug: string }[];
    /** 第 72 批：当前工作空间类型与账号级上手状态（本机记录）。 */
    meta?(): AccountMeta | null;
    noteMeta?(j: unknown): void;
    /** 第 74 批（D-325）：这个团队空间已锁定（成员离开团队后）：原因与最早清除时刻（没有签名确认为 null）；没锁定为 null。 */
    departedLock?(): { reason: string | null; purge_after: string | null } | null;
  };
  /** 方法模板包（Kimi Code Skills）验签结果：方法库页展示可用的方法模板，校验失败如实显示原因。 */
  skills?: SkillsBundleStatus;
  /** 在线内容更新（第 8 批 S6/S7：法规库增量包与方法模板包）。 */
  content?: ContentUpdater;
  /** 清理一个事项的本机 Agent 数据与工作区密钥（结案、删除时调用；有进行中任务时抛错）。 */
  purgeAgentData?: (matterId: string) => Promise<void>;
  /** 是否设置了本应用的自动备份位置（删除回执用）。 */
  backupConfigured?: () => boolean;
  /** 登记内核关闭前要执行的冲刷（例如未到期的还原审计窗口）。 */
  onShutdown?: (fn: () => void) => void;
  /** 期限提醒（第 10 批 S9）。 */
  reminders?: ReminderService;
  /** 团队事项经中软共享中继同步（第 11 批 S11）。 */
  shareRelay?: ShareRelaySync;
  /** 第 72 批（U-2，D-304）：账号签发钥登记的团队成员电脑“事后确认”为可接收团队共享事项（成员电脑一侧）。 */
  deviceShare?: DeviceShareConfirm | null;
  /** V55：本所治理（治理文件、确认记录、上报发件箱、每日链头）。 */
  firmGov?: FirmGovernanceService;
  /** V55 G0⑥：这种协作范围的事项，删除与解除保全要不要风控确认。 */
  needsSecondPerson?: (collabScope: string) => boolean;
  /** V55 G0⑤：恢复份额（分发状态、恢复时读入份额、使用留痕）；gate = 分发没做完不许新建团队事项（随客户端分发的制品恒为 true）。 */
  escrow?: { service: () => EscrowService | null; gate: boolean };
}

type Handler = (params: any, id: Identity) => unknown | Promise<unknown>;
/** 离所交接清单的一件事项（members.offboarding）。 */
interface OffboardingMatterRow {
  matter_id: string;
  title: string;
  collab_scope: string;
  created_at: string;
  lifecycle?: string;
}
type FirmGovernance = import("../control-plane/governance.ts").FirmGovernance;
type ControlPlaneClient = import("../control-plane/client.ts").ControlPlaneClient;
type AccountSessionFile = import("../account-session.ts").AccountSessionFile;

/** 文书版式样张（虚构内容）。 */
const DOC_STYLE_SAMPLE = [
  "# 关于某某公司股权转让事项的法律意见书（样张）",
  "## 一、基本事实",
  "根据委托人提供的材料，甲公司持有乙公司 60% 的股权。以下内容为虚构，仅用于查看版式。",
  "## 二、法律分析",
  "### （一）转让限制",
  "依据《中华人民共和国公司法》的有关规定，股东向股东以外的人转让股权，应当书面通知其他股东。",
  "| 事项 | 结论 |",
  "|---|---|",
  "| 优先购买权 | 需取得其他股东书面放弃 |",
  "## 三、结论",
  "建议在签署前完成上述程序。",
  "",
  "某某律师事务所",
  "承办律师：某某",
  "2026年10月20日",
].join("\n");

const SCENARIOS = new Set(["s1.contract_review", "s1b.draft_compare", "s2.case_file", "s6.redaction", "a1.agent_task"]);
const MAX_BYTES = 100 * 1024 * 1024; // 与 IM 100MB 口径一致
/** 第 76 批（独立复核 P2-1）：重新验证 / 恢复遇到暂时性失败时，隔多久再试一次。 */
const REVERIFY_RETRY_MS = 1500;

interface EstimateRec {
  estimate_id: string;
  matter_id: string;
  scenario: string;
  points: number;
  expires: number;
  input: any;
}
const estimates = new Map<string, EstimateRec>();

/** 输入快照里的材料编号清单（只留字符串；不是数组按空）。 */
function docIdsOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
}

function parseJson<T>(v: unknown, fallback: T): T {
  if (typeof v !== "string") return (v as T) ?? fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

/** 阶段、事件时点（YYYY-MM-DD 或只到月 YYYY-MM）、地域的入参校验；undefined 表示没给，null 或空串表示清空。 */
function matterFactsFrom(body: any): { stage?: string | null; event_date?: string | null; region?: string | null } {
  const out: { stage?: string | null; event_date?: string | null; region?: string | null } = {};
  if (body?.stage !== undefined) {
    const v = body.stage === null || body.stage === "" ? null : body.stage;
    if (v !== null && !(MATTER_STAGES as readonly string[]).includes(v)) throw validation(`stage 须为 ${MATTER_STAGES.join("/")}`);
    out.stage = v;
  }
  if (body?.event_date !== undefined) {
    const v = body.event_date === null || body.event_date === "" ? null : String(body.event_date);
    if (v !== null) {
      const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(v);
      const month = m ? Number(m[2]) : 0;
      const day = m?.[3] ? Number(m[3]) : 1;
      if (!m || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(Number(m[1]), month, 0)).getUTCDate()) throw validation("event_date 须为 YYYY-MM-DD 或只到月 YYYY-MM");
    }
    out.event_date = v;
  }
  if (body?.region !== undefined) {
    const v = body.region === null ? null : String(body.region).trim();
    if (v !== null && v.length > 20) throw validation("region 至多 20 字");
    out.region = v || null;
  }
  return out;
}

function matterOut(m: any): any {
  // W1：事项头常显的数据级别、四项依据与全部化名（四项未记录的旧事项按 consent_status 推出）
  return m
    ? {
        ...m,
        key_dates: parseJson(m.key_dates, {}),
        data_level: dataLevelOf(m.confidentiality, m.consent_status),
        basis: parseBasis(m.basis) ?? legacyBasis(m.consent_status),
        basis_complete: basisCompleteOf(m),
        // D-225：授权状态（有效 / 待确认 / 待补记出处 / 次处理者清单已更新待重新确认），与四个强制点同一函数；
        // basis_reconfirm 沿用第 51 批字段名：待补记与待重新确认都走开始前确认里的重新确认卡
        basis_state: authorizationStateOf(m),
        basis_reconfirm: (() => {
          const s = authorizationStateOf(m);
          return s === "reconfirm" || s === "needs_ref";
        })(),
        full_pseudonym: m.full_pseudonym === 1 || dataLevelOf(m.confidentiality) === "L3a",
        // 数据生命周期（迁移 0021）：进行中 / 已结案（保留期）/ 已删除；法律保全
        lifecycle: m.lifecycle ?? "active",
        legal_hold: m.legal_hold === 1,
        purge_eligible: m.lifecycle === "closed" && m.legal_hold !== 1 && !!m.retention_until && m.retention_until <= new Date().toISOString(),
      }
    : m;
}

function legacyBasis(consent: string | null | undefined): Record<string, string> {
  const v = consent === "agreed" || consent === "not_required" ? "confirmed" : "pending";
  return { engagement: v, personal_info: v, sensitive: "not_applicable", subprocessor: v };
}

/** 四项依据的入参校验（第 02 篇 §8.1）：四项都须是 confirmed / pending / not_applicable。 */
/**
 * 四项依据（第 02 篇 §8.1）。“不适用”的约束（复核 S5-A09）：委托/保密授权在任何端点都适用（使用 AI 与第三方服务须经授权）；
 * 转委托与次处理者只在不经第三方处理时（律所私有模型或不使用模型）可为“不适用”。个人信息与敏感信息按材料实际情况可为“不适用”。
 */
function basisFrom(v: unknown, endpoint: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "object") throw new DomainError("validation", "basis 须为对象", 422);
  const o = v as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const k of BASIS_KEYS) {
    const x = o[k];
    if (x !== "confirmed" && x !== "pending" && x !== "not_applicable") throw new DomainError("validation", `basis.${k} 须为 confirmed / pending / not_applicable`, 422);
    out[k] = x;
  }
  if (out.engagement === "not_applicable") throw new DomainError("validation", "委托/保密授权不能为“不适用”：使用 AI 与第三方服务须经委托或保密授权", 422);
  if (out.subprocessor === "not_applicable" && endpoint !== "private" && endpoint !== "none") {
    throw new DomainError("validation", "转委托与次处理者只在使用律所私有模型或不使用模型时可为“不适用”（标准端点与自带密钥都有第三方处理者）", 422);
  }
  return JSON.stringify(out);
}

function runOut(r: any): any {
  return r ? { ...r, input_snapshot: parseJson(r.input_snapshot, {}) } : r;
}

function artifactOut(a: any): any {
  return a ? { ...a, open_items: parseJson(a.open_items, []), manifest: parseJson(a.manifest, {}) } : a;
}

function requireMatterAccess(db: KernelDb, matterId: string, id: Identity): any {
  // 成员校验（§15.2：不泄露无权事项是否存在——不存在与非成员统一 404；
  // 密钥级伦理墙已就位于密钥分发层：非成员设备拿不到事项密钥（matter_keys）；按密钥过滤检索在同步/索引阶段）
  const m = db.get(
    `SELECT m.* FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
      WHERE m.matter_id = ? AND m.tenant_id = ?`,
    [id.userId, matterId, id.tenantId],
  );
  if (!m) throw new DomainError("not_found", "事项不存在或无权查看", 404);
  return m;
}

function requireRunAccess(db: KernelDb, runId: string, id: Identity): any {
  const r = db.get(
    `SELECT r.* FROM runs r JOIN open_matter_members mm ON mm.matter_id = r.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
      WHERE r.run_id = ? AND r.tenant_id = ?`,
    [id.userId, runId, id.tenantId],
  );
  if (!r) throw new DomainError("not_found", "任务不存在或无权查看", 404);
  return r;
}

function requireArtifact(db: KernelDb, artifactVersionId: string, id: Identity): any {
  const a = db.get(
    `SELECT av.* FROM artifact_versions av JOIN open_matter_members mm ON mm.matter_id = av.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
      WHERE av.artifact_version_id = ? AND av.tenant_id = ?`,
    [id.userId, artifactVersionId, id.tenantId],
  );
  if (!a) throw notFound("成果");
  return a;
}

function audit(db: KernelDb, id: Identity, action: string, kind: string, objectId: string, detailHash: string | undefined, keyctx: KernelKeyContext): void {
  db.tx(() => {
    const r = db.run(`INSERT INTO audit_events (tenant_id, actor_id, action, object_kind, object_id, detail_hash) VALUES (?,?,?,?,?,?)`, [
      id.tenantId,
      id.userId,
      action,
      kind,
      objectId,
      detailHash ?? null,
    ]);
    // 同事务追加签名见证（§5.2/§6.4：审计事件入签名 hash 链；payload_hash 为整行 canonical 哈希）
    const row = db.get<Record<string, unknown>>(`SELECT * FROM audit_events WHERE audit_event_id = ?`, [Number(r.lastInsertRowid)]);
    keyctx.signer.append({ kind: "audit_event", refId: String(r.lastInsertRowid), matterId: auditMatterId(db, kind, objectId), type: action, payloadHash: rowPayloadHash(row ?? {}) });
  });
}

/** 审计事件关联事项（能解析则带上，便于按事项导出与校验；设备类事件无事项）。 */
function auditMatterId(db: KernelDb, kind: string, objectId: string): string | null {
  if (kind === "matter") return objectId;
  if (kind === "artifact") return db.get<{ matter_id: string }>(`SELECT matter_id FROM artifact_versions WHERE artifact_version_id = ?`, [objectId])?.matter_id ?? null;
  if (kind === "document") return db.get<{ matter_id: string }>(`SELECT matter_id FROM document_versions WHERE document_version_id = ?`, [objectId])?.matter_id ?? null;
  if (kind === "egress_record") return db.get<{ matter_id: string }>(`SELECT matter_id FROM egress_records WHERE record_id = ?`, [objectId])?.matter_id ?? null;
  return null;
}

function safeJson(s: string | null | undefined): Record<string, any> {
  try {
    const v = JSON.parse(s ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {};
  } catch {
    return {};
  }
}

function registerParsedDocumentRemoved(): void {
  // （已移除：解析登记在 insertDocumentWithParse 内完成）
}
void registerParsedDocumentRemoved;

/**
 * 本事项正在进行或排队中的 Agent 任务（Agent 宿主在同一事项同时只运行一个任务——执行域取消范围与路由 fencing 按事项，审查 S3-16）。
 * 发起前就如实告诉律师，而不是先受理、排队后再以“已有运行中的任务”失败（2026-10-14 联调发现）。对账中的任务宿主已不在运行，不计入。
 * 复核 B4-B11：崩溃恢复中的任务（recovering）会重新入队并再次拉起宿主，计入；waiting_device 目前没有任何代码路径会让开放任务进入，不列。
 */
/**
 * 这个事项里这台电脑上进行中的 Agent 任务（同一事项同一时间只跑一个：助手会话与工作区在本机，复核 B4-B12）。
 * 第 74 批 FX4：只看这台电脑发起的——同事在他电脑上跑的任务不占这台电脑的会话，这里也取消不了它（只读）；算进来会让同事
 * 一直在跑或他电脑离线时停在“进行中”的任务挡住本机开始任务。
 */
function liveAgentRunOf(db: KernelDb, matterId: string, selfDevice: string): { run_id: string; goal: string } | null {
  const rows = db.all<{ run_id: string; status: string; input_snapshot: string | null }>(
    `SELECT r.run_id, r.status, r.input_snapshot FROM runs r WHERE r.matter_id = ? AND r.scenario = 'a1.agent_task' AND r.status IN ('queued','running','recovering','waiting_input','waiting_approval','budget_paused') AND ${localRunSql("r")} ORDER BY r.created_at DESC LIMIT 1`,
    [matterId, selfDevice],
  );
  const r = rows[0];
  if (!r) return null;
  const snap = parseJson<any>(r.input_snapshot, {});
  // 提示里先用任务名（第 26 批），自由描述的任务用目标前 24 字
  const goal = String((typeof snap?.title === "string" && snap.title) || snap?.goal || "").replace(/\s+/g, " ").slice(0, 24);
  return { run_id: r.run_id, goal };
}

/** 这份成果是不是《外部数据库检索记录》：本身是检索任务生成的，或与之同一份文件（同事项、种类、受众、lineage）的其他版本。 */
export function isResearchRecord(db: KernelDb, artifactVersionId: string): boolean {
  return !!db.get(
    `SELECT 1 AS x FROM artifact_versions a
       JOIN artifact_versions r ON r.matter_id = a.matter_id AND r.kind = a.kind AND r.audience = a.audience
        AND (r.artifact_version_id = a.artifact_version_id OR (a.lineage IS NOT NULL AND r.lineage = a.lineage))
       JOIN research_jobs j ON j.artifact_id = r.artifact_version_id
      WHERE a.artifact_version_id = ? LIMIT 1`,
    [artifactVersionId],
  );
}

/** 成果里的事实角标（v9.4 第 21 批，C1 §4.3）：按日期对到事项的事实行；读不出文字的成果没有角标。 */
function artifactFactsFor(db: KernelDb, blobs: BlobStore, art: { matter_id: string; filename: string; storage_uri: string; artifact_version_id?: string }): FactMark[] {
  try {
    // 第 77 批真实走查：《外部检索记录》是外部数据库的原样记录（查询时间、登记日期），不是律师写的文书——不按日期对事项事实，
    // 否则系统时间戳会被标成“未确认”事实。助手后来改过的版本（同一份文件的第 2 版起）同样不标——第 77 批法规研究实测第 2 版漏了
    if (art.artifact_version_id && isResearchRecord(db, art.artifact_version_id)) return [];
    const text = artifactText(String(art.filename), blobs.read(String(art.storage_uri)));
    return text === "format" || text === "error" ? [] : artifactFactMarks(db, art.matter_id, text.slice(0, 2_000_000));
  } catch {
    return [];
  }
}

/** 成果文件的引用核验（第 13 批）：适用时点取事项的分析截止日，缺省今天。 */
function artifactCitationsFor(db: KernelDb, blobs: BlobStore, lawdb: Lawdb, art: { artifact_version_id: string; matter_id: string; filename: string; storage_uri: string }): ArtifactCitationCheck | null {
  try {
    const m = db.get<{ key_dates: string | null; event_date: string | null; region: string | null }>(`SELECT key_dates, event_date, region FROM matters WHERE matter_id = ?`, [art.matter_id]);
    const kd = parseJson<Record<string, unknown>>(m?.key_dates ?? "{}", {});
    const asOf = typeof kd.analysis_as_of === "string" && /^\d{4}-\d{2}-\d{2}$/.test(kd.analysis_as_of) ? kd.analysis_as_of : localToday();
    // 事件时点与地域（v9.4 S-08）：实体法按事件时点复核适用版本、地方性规定按地域复核
    const c = checkArtifactCitations(lawdb, String(art.filename), blobs.read(String(art.storage_uri)), asOf, { event_date: m?.event_date ?? null, region: m?.region ?? null }, materialCaseIndex(db, art.matter_id));
    // 律师对每处引用支持性的逐条决定（C-03）：只认本成果版本的
    const decisions = new Map(db.all<{ cite_key: string; decision: CitationDecision }>(`SELECT cite_key, decision FROM citation_decisions WHERE artifact_version_id = ?`, [art.artifact_version_id]).map((r) => [r.cite_key, r.decision] as const));
    return withDecisions(c, decisions);
  } catch {
    // 出错不放行（复核 B13-U02）：按“系统没有核对”处理，须人工核对勾选
    return uncheckedCitations("error", lawdb.packageVersion, localToday());
  }
}

/** 第 78 批：用量视图里本所开通的平台数据库数（旧云端没有这一段 = 0）。 */
function researchSourcesOf(view: unknown): number {
  const r = (view as { research?: { sources?: unknown } } | null | undefined)?.research;
  return Array.isArray(r?.sources) ? r.sources.length : 0;
}

export function createApi(deps: ApiDeps): Record<string, Handler> {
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
  type RestoreWindow = { windowStart: number; calls: number; restored: number; started: boolean; throttled: boolean; closed: boolean; identity: Identity; matterId: string };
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
  /** 全局搜索的还原计量（余项续复核 RC-A-05）：每人每分钟一条 search.titles_restored（次数、条数、涉及几个事项），不按事项记“取原文”。 */
  type SearchWindow = { start: number; calls: number; restored: number; matters: Set<string>; identity: Identity; closed: boolean };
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
    // ─── 事项（§15.2 matters.create/update） ───
    "matters.create": async (body, id) => {
      if (!body?.title || typeof body.title !== "string") throw validation("需要 title");
      if (!body?.stance || typeof body.stance !== "string") throw validation("需要 stance（我方立场）");
      const endpoint = body.model_endpoint ?? ModelEndpoint.standard;
      if (!Object.values(ModelEndpoint).includes(endpoint)) throw validation(`model_endpoint 须为 ${Object.values(ModelEndpoint).join("/")}`);
      const scope = body.collab_scope ?? CollabScope.personal;
      if (!Object.values(CollabScope).includes(scope)) throw validation(`collab_scope 须为 personal/team`);
      if (scope === CollabScope.personal) assertPersonalMatterAllowed(db, id.tenantId, body.confidentiality ?? "normal");
      // 第 73 批（D-307，契约 §2.2）：团队共享——前置（团队空间、律所根证书、非 L3b）与同时加的同事（只认名单里在用的成员）
      const wanted = teamMembersParam(body.members, id);
      if (wanted.length > 0 && scope !== CollabScope.team) throw validation("只有团队共享事项才能同时加同事");
      // 第 74 批（D-324）：设为团队共享时负责人记下的共享依据（界面没有缺省、必选；不是客户授权闸门，也不替代 AI 授权）
      const shareBasisIn = body.share_basis !== undefined && body.share_basis !== null ? shareBasisParam(body.share_basis) : null;
      if (shareBasisIn && scope !== CollabScope.team) throw validation("只有团队共享事项才记录共享依据", { reason: "share_basis_personal" });
      if (scope === CollabScope.team) await assertTeamScopeAllowed(id, { confidentiality: body.confidentiality ?? "normal", consent_status: body.consent_status ?? ConsentStatus.pending });
      // 第 74 批安全修复 FX2（SR-P3-5）：新的团队共享必须同时记下共享依据（D-324“无缺省”；界面三处本来就必选）。存量团队事项不受影响
      if (scope === CollabScope.team && !shareBasisIn) throw shareBasisRequired();
      const roster = wanted.length > 0 ? await rosterForMutation(id) : null;
      const adding = wanted.map((w) => ({ ...w, name: roster ? requireRosterActive(roster, w.user_id).name : displayNameOf(w.user_id, null) }));
      const added: { user_id: string; name: string; matter_role: string; devices_wrapped: number; can_receive: boolean }[] = [];
      const basisJson = basisFrom(body.basis, endpoint);
      // 四项依据给出时由四项派生 consent_status（“已拒绝”保留：当事人限制另由密级表达）
      let consent = body.consent_status ?? ConsentStatus.pending;
      if (basisJson && consent !== "refused") consent = basisCompleteOf({ basis: basisJson }) ? "agreed" : "pending";
      if (!Object.values(ConsentStatus).includes(consent)) throw validation(`consent_status 须为 ${Object.values(ConsentStatus).join("/")}`);
      if (body.confidentiality !== undefined && !["normal", "high", "strict"].includes(body.confidentiality)) throw validation("confidentiality 须为 normal / high / strict");
      const facts = matterFactsFrom(body);
      // 四项依据的记录（第 51 批，D-216）：来源类型 + 出处 + 次处理者清单版本，逐案记录；当事人拒绝时不记
      const basisRec = consent === "refused" ? null : basisRecordFrom(body.basis_source, body.basis_ref, basisJson, id, scope);
      const basisSource = basisRec?.source ?? null;
      // 事项模板（v9.4 第 22 批，C1 #20）：先校验并算好届满日，失败即不创建；阶段没给时用模板的
      const plan = planTemplate(body.template_id, body.template_start, body.stance);
      if (plan && facts.stage === undefined && plan.template.stage) facts.stage = plan.template.stage;
      const keyDates = { ...(plan?.key_dates ?? {}), ...(body.key_dates ?? {}) };
      const matterId = newId("matter");
      let todosAdded = 0;
      db.tx(() => {
        db.run(
          `INSERT INTO matters (matter_id, tenant_id, title, client_name, counterparty, stance, jurisdiction,
                                key_dates, confidentiality, model_endpoint, collab_scope, consent_status, created_by, basis, stage, event_date, region, template_id, basis_source,
                                basis_ref, basis_notice_version)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            matterId,
            id.tenantId,
            body.title,
            body.client_name ?? null,
            body.counterparty ?? null,
            body.stance,
            body.jurisdiction ?? "内地民商事",
            JSON.stringify(keyDates),
            body.confidentiality ?? "normal",
            endpoint,
            scope,
            consent,
            id.userId,
            basisJson,
            facts.stage ?? null,
            facts.event_date ?? null,
            facts.region ?? null,
            plan?.template.id ?? null,
            basisSource,
            basisRec?.ref ?? null,
            basisRec?.notice ?? null,
          ],
        );
        db.run(
          `INSERT INTO matter_members (matter_id, user_id, matter_role, added_by, removed_at, removed_lamport, author_device, row_lamport) VALUES (?,?,'owner',?,NULL,NULL,?,?)`,
          [matterId, id.userId, id.userId, keyctx.device.deviceId, nextMemberLamport(db, matterId)],
        );
        // 事项密钥（§5.3 伦理墙由密钥分发实现）：epoch=1，包裹给创建者当前设备 + 恢复托管公钥；
        // 律所根密钥不解事项密钥——恢复只走 recovery 包裹行（M-of-N 重组后解）
        const matterKey = generateMatterKey();
        db.run(`INSERT INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,1,?,?)`, [
          matterId,
          keyctx.device.deviceId,
          wrapForSelf(matterKey, keyctx.device.keys.encPublicKeyPem),
        ]);
        db.run(`INSERT INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,1,'recovery',?)`, [
          matterId,
          wrapForEscrow(matterKey, keyctx.firm),
        ]);
        // 团队事项的成员链起点（第 12 批；个人事项不同步、不写链）
        if (scope === "team" && !config.legacyMemberRows) writeGenesis({ db, keyctx, tenantId: id.tenantId }, matterId, id.userId, matterKey);
        // 第 73 批（契约 §2.2）：同时加的同事与建事项在同一个事务里（任一失败整体回滚，不留“建了一半”）；成员事件由本机负责人设备签名
        for (const w of adding) {
          noteMemberUser(id, w.user_id, w.name);
          const r = hasChain(db, matterId) ? addOrUpdateMember(chainDeps(id), matterId, w.user_id, w.matter_role) : addMemberRows(id, matterId, w.user_id, w.matter_role);
          added.push({ user_id: w.user_id, name: w.name ?? w.user_id, matter_role: w.matter_role, devices_wrapped: r.wrapped, can_receive: canReceiveOf(w.user_id, id) });
        }
        if (plan) todosAdded = applyTemplateTodos(db, plan, { tenant_id: id.tenantId, matter_id: matterId, created_by: id.userId });
        // 第 74 批（D-324）：共享依据与建事项在同一个事务里（负责人设备签名，随事项段同步给成员）
        if (shareBasisIn) insertShareBasis({ db, keyctx }, { tenantId: id.tenantId, matterId, userId: id.userId, input: shareBasisIn });
      });
      audit(db, id, "matter.create", "matter", matterId, plan || basisSource ? sha256Hex(JSON.stringify({ ...(plan ? { template: plan.template.id, todos: todosAdded, deadline: !!plan.deadline } : {}), ...(basisRec ? { basis_source: basisRec.source, basis_notice_version: basisRec.notice, has_ref: !!basisRec.ref } : {}) })) : undefined, keyctx);
      for (const a of added) audit(db, id, "matter.member_add", "matter", matterId, a.user_id, keyctx);
      // 第 74 批（FX5，A·P2-1）：团队共享事项的客户授权另记一条签名的授权记录（随同步，同事电脑按它显示与判定）
      const authRec = scope === CollabScope.team && basisJson ? recordAuthorization({ db, keyctx, tenantId: id.tenantId }, { matterId, userId: id.userId }) : null;
      // D-225：授权记录明文留痕（只增不改）
      if (basisRec) auditAuthorization(id, matterId, basisRec, basisJson, scope, authRec?.record_id ?? null);
      if (shareBasisIn) auditShareBasis(id, matterId);
      // 事项匿名摘要（阶段 6；经控制面下发网关做二次检查，收敛 D-20）：只有匿名编号与数据级别、端点、依据是否齐备
      deps.governance?.enqueueSummary(matterId);
      void deps.controlPlane?.pushSummaries().catch(() => {});
      return {
        matter: matterOut(db.get(`SELECT * FROM matters WHERE matter_id = ?`, [matterId])),
        ...(plan ? { template_applied: { template_id: plan.template.id, todos: todosAdded, deadline: plan.deadline, stance_mismatch: plan.stance_mismatch } } : {}),
        ...(scope === CollabScope.team ? { members_added: added.map((a) => ({ ...a, lawyer_note: memberAddedText(a.name, a.devices_wrapped, a.can_receive, matterId) })), share_basis: shareBasisOf(matterId, scope, id)?.current ?? null } : {}),
      };
    },
    // 事项模板清单（v9.4 第 22 批）：新建事项时选类型；概览里“推荐的方法”按模板的场景卡 id
    "matters.templates": () => ({ templates: templatesView() }),

    "matters.list": (_p, id) => {
      const rows = db.all(
        `SELECT m.matter_id, m.title, m.client_name, m.counterparty, m.stance, m.jurisdiction, m.confidentiality,
                m.model_endpoint, m.collab_scope, m.consent_status, m.basis, m.basis_source, m.basis_ref, m.basis_notice_version, m.full_pseudonym, m.key_dates, m.status, m.created_at, m.stage, m.event_date, m.region,
                m.lifecycle, m.closed_at, m.retention_until, m.legal_hold, m.legal_hold_reason, m.purged_at
           FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
          WHERE m.tenant_id = ? AND m.status = 'active' AND (m.lifecycle <> 'purged' OR ? = 1) AND NOT ${IS_LIBRARY_SQL} ORDER BY m.created_at DESC LIMIT 100`,
        [id.userId, id.tenantId, _p?.include_purged === true ? 1 : 0],
      );
      // 进行中与等你确认的任务（UIUX 增量评审 P0-F：侧栏状态点、窗口标题与系统通知，离开执行页也知道有任务在等你）
      const act = new Map<string, { waiting: number; running: number; waiting_run_id: string | null }>();
      // 第 74 批（FX4 后续，FX9 观察）：同事电脑上发起、正在等他确认的任务只算“进行中”，不算“等你确认”（不进侧栏橙点、窗口标题计数与系统通知）
      for (const r of db.all<{ matter_id: string; run_id: string; status: string; local: number }>(
        `SELECT matter_id, run_id, status, CASE WHEN ${localRunSql("runs")} THEN 1 ELSE 0 END AS local FROM runs WHERE tenant_id = ? AND status IN ('queued','running','waiting_approval','waiting_input') ORDER BY created_at DESC`,
        [keyctx.device.deviceId, id.tenantId],
      )) {
        const a = act.get(r.matter_id) ?? { waiting: 0, running: 0, waiting_run_id: null };
        if (r.local === 1 && (r.status === "waiting_approval" || r.status === "waiting_input")) {
          a.waiting += 1;
          a.waiting_run_id ??= r.run_id;
        } else a.running += 1;
        act.set(r.matter_id, a);
      }
      // 事项列表“进展”与“最近活动”（v9.2 §4.4；Y4 M-1）：待签发的成果数、最近一次任务/材料/成果的时间
      const pendingReview = new Map<string, number>();
      // 第 74 批（D-327）：团队共享事项里交给别人复核的不算“待你复核”
      for (const r of db.all<{ matter_id: string; n: number }>(
        `SELECT a.matter_id, COUNT(*) AS n FROM artifact_versions a LEFT JOIN artifact_review_state rs ON rs.artifact_version_id = a.artifact_version_id
          WHERE a.tenant_id = ? AND a.status = 'pending_review' AND (rs.assignee_id IS NULL OR rs.assignee_id = ?) GROUP BY a.matter_id`,
        [id.tenantId, id.userId],
      ))
        pendingReview.set(r.matter_id, r.n);
      const samples = new Set(db.all<{ matter_id: string }>(`SELECT matter_id FROM sample_matters WHERE removed_at IS NULL`, []).map((r) => r.matter_id));
      const lastAt = new Map<string, string>();
      const bump = (mid: string, at: string | null) => {
        if (at && (!lastAt.has(mid) || at > lastAt.get(mid)!)) lastAt.set(mid, at);
      };
      for (const r of db.all<{ matter_id: string; at: string | null }>(`SELECT matter_id, MAX(updated_at) AS at FROM runs WHERE tenant_id = ? GROUP BY matter_id`, [id.tenantId])) bump(r.matter_id, r.at);
      for (const r of db.all<{ matter_id: string; at: string | null }>(`SELECT matter_id, MAX(created_at) AS at FROM document_versions WHERE tenant_id = ? GROUP BY matter_id`, [id.tenantId])) bump(r.matter_id, r.at);
      for (const r of db.all<{ matter_id: string; at: string | null }>(`SELECT matter_id, MAX(created_at) AS at FROM artifact_versions WHERE tenant_id = ? GROUP BY matter_id`, [id.tenantId])) bump(r.matter_id, r.at);
      // D-225：最近一次授权记录的时间与记录人（设置 → 数据去向“各事项授权记录”总览用）
      const lastAuth = new Map<string, { at: string; by: string }>();
      for (const r of db.all<{ object_id: string; actor_id: string; created_at: string }>(
        `SELECT object_id, actor_id, created_at FROM audit_events WHERE tenant_id = ? AND action = ? AND object_kind = 'matter' ORDER BY audit_event_id`,
        [id.tenantId, AUTHORIZATION_AUDIT_ACTION],
      )) lastAuth.set(r.object_id, { at: r.created_at, by: r.actor_id });
      // 第 74 批（FX5，A·P2-1）：团队共享事项里同事记录、经核验收下的授权记录（审计事件可能没同步到）
      for (const r of db.all<{ matter_id: string; recorded_by: string; recorded_at: string }>(
        `SELECT a.matter_id, a.recorded_by, a.recorded_at FROM matter_ai_authorizations a JOIN matters m ON m.matter_id = a.matter_id WHERE m.tenant_id = ? AND a.basis_source IS NOT NULL ORDER BY a.recorded_at`,
        [id.tenantId],
      )) {
        const cur = lastAuth.get(r.matter_id);
        if (!cur || Date.parse(r.recorded_at) > Date.parse(cur.at)) lastAuth.set(r.matter_id, { at: r.recorded_at, by: r.recorded_by });
      }
      // 列表同样经 matterOut：数据级别（L2/L3a/L3b）、四项依据与全部化名常显（第 03 篇 §4.1；复核 S5-A05）
      return {
        matters: rows.map((m: any) => ({
          ...matterOut(m),
          basis_recorded_at: lastAuth.get(m.matter_id)?.at ?? null,
          basis_recorded_by: lastAuth.has(m.matter_id) ? personNameOf(lastAuth.get(m.matter_id)!.by, id.tenantId) : null,
          ...(samples.has(m.matter_id) ? { is_sample: true } : {}),
          // 第 73 批：已被负责人移出（与 matters.get 同一判定；侧栏、列表、搜索标“已移出”、不挂团队共享记号）
          removed_me: m.collab_scope === CollabScope.team && removedFromMatter(m.matter_id),
          // 第 74 批（D-320）：负责人已删除这个团队共享事项（删除声明核验通过；中软上的副本 7 天内彻底清除）
          deleted_by_owner: m.collab_scope === CollabScope.team && deletedByOwner(m.matter_id),
          // 第 74 批（D-330）：中软上的副本被异常删除（原因未确认：删除声明核验不过或没有）——不转只读
          relay_copy_missing: m.collab_scope === CollabScope.team && relayCopyMissing(m.matter_id),
          activity: { ...(act.get(m.matter_id) ?? { waiting: 0, running: 0, waiting_run_id: null }), pending_review: pendingReview.get(m.matter_id) ?? 0, last_at: lastAt.get(m.matter_id) ?? m.created_at },
        })),
      };
    },

    // ─── 示例事项（v9.2 §4.4；Y4 §5 D-6、#24）：虚构内容、本机生成、不联网；每台设备只自动放入一次，移除后不再放入 ───
    // 2026-11：正式产品不放演示数据——只有演示开关（ZR_DEMO_SAMPLES=1，安装包形态永远没有）打开时才放入；已放入的照常可看、可移除
    "samples.status": (_p, id) => {
      // 非诉、诉讼两件示例（Z3 #27）：matter_id 为第一件还在的（兼容旧调用方），matter_ids 为全部还在的
      const rows = db.all<{ matter_id: string; removed_at: string | null }>(
        `SELECT s.matter_id, s.removed_at FROM sample_matters s JOIN matters m ON m.matter_id = s.matter_id WHERE m.tenant_id = ? ORDER BY s.installed_at, s.rowid`,
        [id.tenantId],
      );
      const live = rows.filter((r) => !r.removed_at).map((r) => r.matter_id);
      return { installed: live.length > 0, removed: rows.some((r) => !!r.removed_at), matter_id: live[0] ?? null, matter_ids: live, litigation_offered: litigationSampleOffered(id), available: config.demoSamples };
    },
    "samples.install": async (p, id) => {
      if (!config.demoSamples) return { matter_id: null, matter_ids: [], installed: false, disabled: true };
      // 只放诉讼示例（余项续复核 RC-B-13）：诉讼示例上线前已经放过非诉示例的电脑，从设置里补放一次
      if (p?.kind === "litigation") {
        if (litigationSampleOffered(id)) return { matter_id: null, matter_ids: [], installed: false };
        const litId = await installLitigationSample(id);
        return { matter_id: litId, matter_ids: [litId], installed: true };
      }
      const prior = db.get<{ matter_id: string; removed_at: string | null }>(
        `SELECT s.matter_id, s.removed_at FROM sample_matters s JOIN matters m ON m.matter_id = s.matter_id WHERE m.tenant_id = ? LIMIT 1`,
        [id.tenantId],
      );
      // 只要放过任何一件示例（含已移除的）就不再放入（两件示例同时放入，见下）
      if (prior) return { matter_id: prior.removed_at ? null : prior.matter_id, installed: false };
      const created = (await api["matters.create"]!({ title: SAMPLE_TITLE, stance: "受让方", client_name: "乙投资有限公司（示例）", counterparty: "甲科技有限公司（示例）", consent_status: "not_required" }, id)) as { matter: { matter_id: string } };
      const mid = created.matter.matter_id;
      db.run(`INSERT INTO sample_matters (matter_id) VALUES (?)`, [mid]);
      const doc = (await api["materials.import"]!({ matter_id: mid, filename: SAMPLE_FILENAME, data_base64: sampleContract().toString("base64"), mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, id)) as { document_version_id: string };
      db.run(`INSERT INTO document_roles (document_version_id, matter_id, role, set_by) VALUES (?,?,?,?)`, [doc.document_version_id, mid, "theirs", id.userId]);
      submitRiskCards({ db, blobs, ...(tokens ? { tokens } : {}) }, { tenantId: id.tenantId, matterId: mid, runId: null }, { document_version_id: doc.document_version_id, cards: SAMPLE_CARDS.map((c) => ({ ...c })) });
      audit(db, id, "sample.installed", "matter", mid, undefined, keyctx);
      const litId = await installLitigationSample(id);
      return { matter_id: mid, matter_ids: [mid, litId], installed: true };
    },
    "samples.remove": async (p, id) => {
      const mid = String(p?.matter_id ?? "");
      const row = db.get<{ removed_at: string | null }>(`SELECT removed_at FROM sample_matters WHERE matter_id = ?`, [mid]);
      if (!row) throw validation("这不是示例事项");
      if (row.removed_at) return { removed: true };
      const m = requireMatterAccess(db, mid, id);
      // 走正常的结案与删除流程（密码学擦除 + 签名回执），只是不要求律师输入名称与原因
      if ((m.lifecycle ?? "active") === "active") await api["matters.close"]!({ matter_id: mid, retention_years: 1 }, id);
      await api["matters.purge"]!({ matter_id: mid, confirm_title: m.title, early: true, reason: "移除示例事项" }, id);
      db.run(`UPDATE sample_matters SET removed_at = CURRENT_TIMESTAMP WHERE matter_id = ?`, [mid]);
      return { removed: true };
    },

    "matters.get": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const docs = db.all(
        `SELECT dv.document_version_id, dv.filename, dv.sha256, dv.size_bytes, dv.mime, dv.storage_mode, dv.created_at, dv.quarantined_at, dv.quarantine_reason, dv.rel_path, dv.supersedes, dv.uploaded_by, dr.role,
                (SELECT pv.quality_flags FROM parse_versions pv WHERE pv.document_version_id = dv.document_version_id ORDER BY pv.created_at DESC, pv.rowid DESC LIMIT 1) AS quality_flags_json
           FROM document_versions dv LEFT JOIN document_roles dr ON dr.document_version_id = dv.document_version_id
          WHERE dv.matter_id = ? ORDER BY dv.created_at DESC`,
        [matter.matter_id],
      ).map(({ quality_flags_json, ...d }: any) => ({
        ...d,
        // 第 79 批 D-406：最新解析版本的解析标记（扫描页、识别不清页……）。材料表原先读 d.quality_flags 却从未返回，扫描件也只显示“已读取”
        quality_flags: parseJson<string[]>(quality_flags_json ?? null, []),
        // 第 76 批 R4-08（D-355 待拍板的保守默认）：本人此刻移除这份会不会随同步传到同事电脑（团队共享事项里负责人或导入者才会）——
        // 界面据此写移除确认文案，不靠界面猜
        removal_reaches_team: removalReachesTeam(db, matter.matter_id, id.userId, d.uploaded_by),
      }));
      const runs = db.all(
        `SELECT run_id, scenario, status, created_at, input_snapshot FROM runs WHERE matter_id = ? ORDER BY created_at DESC LIMIT 50`,
        [matter.matter_id],
      ).map((r: any) => {
        const snap = parseJson<any>(r.input_snapshot, {});
        return { run_id: r.run_id, scenario: r.scenario, status: r.status, created_at: r.created_at, mode: snap?.run_options?.mode ?? null, goal: typeof snap?.goal === "string" ? snap.goal.slice(0, 120) : null, title: typeof snap?.title === "string" ? snap.title : null };
      });
      const myRole = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matter.matter_id, id.userId])?.matter_role ?? null;
      const isSample = !!db.get(`SELECT 1 AS x FROM sample_matters WHERE matter_id = ? AND removed_at IS NULL`, [matter.matter_id]);
      // 案卷文件夹（第 48 批）：本机关联的文件夹（路径只在这台电脑）
      // D-225：授权记录历史（明文，新的在前）——事项页与签发页的“客户授权”一行据此显示
      const authHistory = authorizationHistoryOf(matter.matter_id, matter.collab_scope);
      const shareBasis = shareBasisOf(matter.matter_id, matter.collab_scope, id);
      return {
        // V55 恢复第 6 项：现在为什么不能用 AI（代码、说明、下一步）；null = 能用
        ai_block: aiBlockFor(matter.matter_id),
        matter: {
          ...matterOut(matter),
          my_role: myRole,
          ...(isSample ? { is_sample: true } : {}),
          folder: folderViewOf(matter),
          basis_recorded_at: authHistory[0]?.recorded_at ?? null,
          basis_recorded_by: authHistory[0]?.recorded_by ?? null,
          authorization_history: authHistory,
          // 第 73 批（P2-3）：按事项范围的次处理者清单与数据去向
          subprocessors: subprocessorsFor(matter.collab_scope),
          data_flows: dataFlowsOf(matter.matter_id, matter.collab_scope),
          // V55 恢复第 8 项：这个事项关了外部检索没有；null = 没连控制面的形态，没有这个开关
          search_blocked: deps.governance && deps.firmGov ? searchBlocked(governanceBody(db, id.tenantId), deps.governance.anonIdOf(matter.matter_id)) : null,
          // 第 73 批（P3-3、P2-2）：能不能在这台电脑上写（只看成员、已结案、已被负责人移出都不能）与“已被移出这个事项”
          can_write: canWriteMatter(matter.matter_id, id),
          removed_me: removedFromMatter(matter.matter_id),
          removed_sealed: removedFromMatter(matter.matter_id) && !!deps.controlPlane && deps.firmGov?.supported !== false && removedCopySealed(db, id.tenantId, matter.matter_id, id.userId, removalIds(matter.matter_id, id)),
          deleted_by_owner: matter.collab_scope === CollabScope.team && deletedByOwner(matter.matter_id),
          relay_copy_missing: matter.collab_scope === CollabScope.team && relayCopyMissing(matter.matter_id),
          // 第 74 批（D-324）：团队共享事项的共享依据（没有记录为 null：负责人看到“补记共享依据”，同事看到“负责人还没补记”）
          ...(matter.collab_scope === CollabScope.team ? { share_basis: shareBasis?.current ?? null, share_basis_history: shareBasis?.history ?? [] } : {}),
        },
        documents: docs,
        runs,
        run_policy: runPolicyView(matter.matter_id),
      };
    },

    "matters.update": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      // 第 73 批：要改的字段放在 patch 里（V46 10b 记的“改 collab_scope 返回无可更新字段”即调用方把字段放在了顶层）
      if (p?.patch === undefined && p && typeof p === "object" && Object.keys(p).some((k) => k !== "matter_id")) {
        throw validation("要改的字段请放在 patch 里：{ matter_id, patch: { … } }", { reason: "patch_missing" });
      }
      const body = { ...(p?.patch ?? {}) };
      // 第 74 批（D-324）：共享依据不是事项列——单独取出（转团队共享时随转换一起记；已是团队共享的补记或更正）
      const shareBasisRaw = body.share_basis;
      delete body.share_basis;
      // 第 73 批（D-307，契约 §2.5）：“谁能看到”只有负责人能改；个人 → 团队须满足团队事项的前置；团队 → 个人不允许（原实现是静默分叉）
      let toTeam = false;
      if (body.collab_scope !== undefined) {
        if (!(Object.values(CollabScope) as string[]).includes(body.collab_scope)) throw validation(`collab_scope 非法值 ${body.collab_scope}`);
        if (body.collab_scope === matter.collab_scope) delete body.collab_scope;
        else {
          requireMatterOwner(db, matter.matter_id, id, "只有事项负责人能改“谁能看到”");
          if (matter.collab_scope === CollabScope.team) throw teamFault("scope_irreversible", "团队共享事项不能改回只有我：要结束共享请移出同事或结案", 409, { reason: "team_to_personal" });
          requireActiveMatter(db, matter.matter_id);
          await assertTeamScopeAllowed(id, { confidentiality: body.confidentiality ?? matter.confidentiality, consent_status: body.consent_status ?? matter.consent_status });
          // 第 74 批安全修复 FX2（SR-P3-5）：只有我 → 团队共享须同时记下共享依据（同一事务里记）
          if (shareBasisRaw === undefined || shareBasisRaw === null) throw shareBasisRequired();
          toTeam = true;
        }
        if (Object.keys(body).length === 0 && (shareBasisRaw === undefined || shareBasisRaw === null)) return { matter: matterOut(matter), note: "“谁能看到”没有变化" };
      }
      // 第 74 批（D-324）：共享依据只有负责人能记、只记团队共享事项（含这次转换的）、事项进行中
      let shareBasisIn: ShareBasisInput | null = null;
      if (shareBasisRaw !== undefined && shareBasisRaw !== null) {
        shareBasisIn = shareBasisParam(shareBasisRaw);
        requireMatterOwner(db, matter.matter_id, id, "只有事项负责人能记录共享依据");
        if (!toTeam && matter.collab_scope !== CollabScope.team) throw validation("只有团队共享事项才记录共享依据", { reason: "share_basis_personal" });
        requireActiveMatter(db, matter.matter_id);
        // 只记共享依据（补记、更正）：不动事项行与策略版本（它不是授权，也不影响 AI 与同步）
        if (Object.keys(body).length === 0) {
          db.tx(() => insertShareBasis({ db, keyctx }, { tenantId: id.tenantId, matterId: matter.matter_id, userId: id.userId, input: shareBasisIn! }));
          auditShareBasis(id, matter.matter_id);
          return { matter: matterOut(matter), share_basis: shareBasisOf(matter.matter_id, matter.collab_scope, id)?.current ?? null, lawyer_note: "已记下共享依据：同事在数据去向里能看到" };
        }
      }
      // 第 73 批（D-307 补拦截）：已是团队共享的事项不能再设为“客户要求不上云”（strict 或记客户拒绝云端处理 → L3b）——
      // 同事之间同步要经中软转送加密内容，与客户的要求字面冲突；团队共享又不能改回只有我，所以只能另建一个只有我的事项
      if (matter.collab_scope === CollabScope.team && (body.confidentiality !== undefined || body.consent_status !== undefined)) {
        const before = dataLevelOf(matter.confidentiality, matter.consent_status);
        const next = dataLevelOf(body.confidentiality ?? matter.confidentiality, body.consent_status ?? matter.consent_status);
        if (next === "L3b" && before !== "L3b") {
          throw teamFault("team_scope_conflict", "这个事项已是团队共享，经中软转送加密内容；客户要求不上云时，请为这部分工作另建一个只有我的事项", 409, { reason: body.consent_status === "refused" ? "consent_refused" : "strict" });
        }
      }
      const fields: string[] = [];
      const values: unknown[] = [];
      // 第 73 批（P2-3）：这次更新之后的事项范围（授权记录按它记次处理者清单版本）
      const scopeAfter: string = toTeam ? CollabScope.team : matter.collab_scope;
      const simple = ["title", "client_name", "counterparty", "stance", "jurisdiction", "confidentiality"] as const;
      for (const f of simple) {
        if (body[f] !== undefined) {
          fields.push(`${f} = ?`);
          values.push(body[f]);
        }
      }
      if (body.key_dates !== undefined) {
        // 关键日期就是概览“期限”里显示的：示例事项同样不改（复核 Q5-09）
        assertNotSample(db, matter.matter_id, "改关键日期");
        fields.push(`key_dates = ?`);
        values.push(JSON.stringify(body.key_dates));
      }
      const factPatch = Object.entries(matterFactsFrom(body));
      // 阶段、事件时点、地域：示例事项不改（界面只读，内核同样拦；复核 Q4 建议 3）
      if (factPatch.length > 0) assertNotSample(db, matter.matter_id, "改阶段、事件时点或地域");
      for (const [k, v] of factPatch) {
        fields.push(`${k} = ?`);
        values.push(v);
      }
      // 四项依据（W1，收敛偏离 D-21；复核 S5-A09）：分项记录时 consent_status 只由四项派生（显式给出的同意状态不覆盖派生值）；
      // 当事人拒绝云端处理的记录保留——须律师核实后单独清除（consent_status: pending），不随补录四项而静默翻转
      const hasBasis = body.basis !== undefined ? body.basis !== null : !!parseBasis(matter.basis);
      // 四项依据的记录（第 48 批 D-202；第 51 批 D-216 加出处与次处理者清单版本）：本次更新结束时三列一起只写一次。规则：最终是“当事人拒绝”一律 NULL；
      // 随四项一起改写时没给 basis_source 即逐项编辑（NULL）；只改端点把某项改回待确认、清除拒绝记录时都清为 NULL（须重新记录）；
      // 来源清为 NULL 的一切路径同时清空出处与版本
      let basisSourceNext: { v: ReturnType<typeof basisRecordFrom> } | null = null;
      if (body.basis !== undefined) {
        const bj = basisFrom(body.basis, String(body.model_endpoint ?? matter.model_endpoint));
        fields.push(`basis = ?`);
        values.push(bj);
        basisSourceNext = { v: matter.consent_status === "refused" || body.consent_status === "refused" ? null : basisRecordFrom(body.basis_source, body.basis_ref, bj, id, scopeAfter) };
        if (matter.consent_status !== "refused") {
          fields.push(`consent_status = ?`);
          values.push(bj && basisCompleteOf({ basis: bj }) ? "agreed" : "pending");
        }
      }
      // 只改端点（不同时给四项）：按新端点复核“不适用”的约束——转委托与次处理者在标准端点或自带密钥下不能“不适用”，自动改为“待确认”（失败关闭，复核 S5-A16）
      let basisReopened = false;
      if (body.model_endpoint !== undefined && body.basis === undefined) {
        const cur = parseBasis(matter.basis);
        if (cur && cur.subprocessor === "not_applicable" && body.model_endpoint !== "private" && body.model_endpoint !== "none") {
          const bj = JSON.stringify({ ...cur, subprocessor: "pending" });
          fields.push(`basis = ?`);
          values.push(bj);
          if (matter.consent_status !== "refused") {
            fields.push(`consent_status = ?`);
            values.push("pending");
          }
          basisReopened = true;
          basisSourceNext = { v: null };
        }
      }
      if (body.consent_status !== undefined && hasBasis) {
        const clearRefusal = matter.consent_status === "refused" && body.consent_status === "pending";
        if (body.consent_status !== "refused" && !clearRefusal) {
          // 已分项记录四项依据：同意状态由四项派生，界面无需（也不能）直接改写
          delete body.consent_status;
        } else if (clearRefusal) {
          // 清除拒绝记录后按（本次给出的或现有的）四项重新派生
          const bj = body.basis !== undefined ? basisFrom(body.basis, String(body.model_endpoint ?? matter.model_endpoint)) : matter.basis;
          body.consent_status = bj && basisCompleteOf({ basis: bj }) ? "agreed" : "pending";
          // 记录方式按本次给出的重新核（律师的默认设置可能已经关了）；没给就清为 NULL
          basisSourceNext = { v: body.basis !== undefined ? basisRecordFrom(body.basis_source, body.basis_ref, bj, id, scopeAfter) : null };
        }
        if (body.consent_status === "refused") basisSourceNext = { v: null };
      }
      // 只记录（或重新记录）授权依据、不改四项（第 51 批：次处理者清单更新后按新清单重新记录、首次用 AI 时补记出处）：按现有四项核
      let basisRecordOnly = false;
      if (!basisSourceNext && body.basis === undefined) {
        if (body.basis_source !== undefined) {
          basisSourceNext = { v: matter.consent_status === "refused" ? null : basisRecordFrom(body.basis_source, body.basis_ref, matter.basis, id, scopeAfter) };
          basisRecordOnly = true;
        } else if (body.basis_ref !== undefined) {
          throw validation("记录授权依据的出处须同时给出依据类型（basis_source）");
        }
      }
      if (basisSourceNext) {
        fields.push(`basis_source = ?`, `basis_ref = ?`, `basis_notice_version = ?`);
        values.push(basisSourceNext.v?.source ?? null, basisSourceNext.v?.ref ?? null, basisSourceNext.v?.notice ?? null);
      }
      // 全部化名（第 02 篇 §8.3：L3a 强制；L2 可由事项负责人开启——机构名称也替换为代号）
      if (body.full_pseudonym !== undefined) {
        if (typeof body.full_pseudonym !== "boolean") throw validation("full_pseudonym 须为布尔值");
        fields.push(`full_pseudonym = ?`);
        values.push(body.full_pseudonym ? 1 : 0);
      }
      // 模型端点 / 协作范围 / 当事人同意：策略类变更（审计事件入签名链留痕；签发人角色签名在同步阶段接入）
      for (const [f, allowed] of [
        ["model_endpoint", Object.values(ModelEndpoint)],
        ["collab_scope", Object.values(CollabScope)],
        ["consent_status", Object.values(ConsentStatus)],
      ] as const) {
        if (body[f] !== undefined) {
          if (!(allowed as readonly string[]).includes(body[f])) throw validation(`${f} 非法值 ${body[f]}`);
          fields.push(`${f} = ?`);
          values.push(body[f]);
        }
      }
      if (fields.length === 0) throw validation("无可更新字段");
      // 策略类变更（密级、四项依据、同意状态、端点、协作范围、全部化名、当事人）递增策略版本，并作废该事项尚未作废的出站批准——
      // 进行中的运行须按新策略重新确认（复核 S5-B02；闸门另按凭据里的策略版本独立核对）
      const POLICY_FIELDS = ["confidentiality", "basis", "consent_status", "model_endpoint", "collab_scope", "full_pseudonym", "client_name", "counterparty"];
      // 只记录授权依据同样算策略变更（放开或拦下模型推理、匿名摘要随之变化）
      const policyChange = POLICY_FIELDS.some((f) => body[f] !== undefined) || basisReopened || basisRecordOnly;
      if (policyChange) fields.push(`policy_version = policy_version + 1`);
      db.tx(() => {
        db.run(`UPDATE matters SET ${fields.join(", ")} WHERE matter_id = ?`, [...values, matter.matter_id]);
        // 个人 → 团队：本机负责人立即锚定成员链（原先等首个同步周期，期间加人走不上链的旧路径）；不是锚定者（多位负责人时）留给同步时锚定
        if (toTeam && !config.legacyMemberRows && !hasChain(db, matter.matter_id)) {
          const owners = db.all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND matter_role = 'owner' AND removed_at IS NULL ORDER BY user_id`, [matter.matter_id]).map((r) => r.user_id);
          const anchorer = owners.includes(matter.created_by) ? matter.created_by : (owners[0] ?? null);
          if (anchorer === keyctx.device.cert.memberId) writeAnchor(chainDeps(id), matter.matter_id);
        }
        // 第 74 批（D-324）：共享依据与转团队共享在同一个事务里
        if (shareBasisIn) insertShareBasis({ db, keyctx }, { tenantId: id.tenantId, matterId: matter.matter_id, userId: id.userId, input: shareBasisIn });
      });
      // 审批相关字段（审批策略指纹的组成）变化才作废批准；当事人（词典）变化只影响令牌化，不作废（复核 S5-B18）
      const APPROVAL_FIELDS = ["confidentiality", "basis", "consent_status", "model_endpoint", "collab_scope", "full_pseudonym"];
      if (APPROVAL_FIELDS.some((f) => body[f] !== undefined) || basisReopened) deps.approvals?.revokeMatter(matter.matter_id);
      // 事项匿名摘要随策略变化重新上报（摘要不变不排队）
      if (policyChange) {
        deps.governance?.enqueueSummary(matter.matter_id);
        void deps.controlPlane?.pushSummaries().catch(() => {});
      }
      // 审计只记变更了哪些字段（当事人名称等低熵内容不进摘要；同阶段 4 审查 S4-14 口径）
      // 只改端点触发的四项依据自动改写同样记入审计（复核 A 第二次复核建议）
      audit(db, id, "matter.update", "matter", matter.matter_id, sha256Hex(JSON.stringify({ fields: Object.keys(body).sort(), ...(basisReopened ? { basis_reopened: "subprocessor" } : {}), ...(basisSourceNext ? { basis_source: basisSourceNext.v?.source ?? null, basis_notice_version: basisSourceNext.v?.notice ?? null } : {}) })), keyctx);
      let after = db.get<any>(`SELECT * FROM matters WHERE matter_id = ?`, [matter.matter_id]);
      // 第 74 批（FX5，A·P2-1）：团队共享事项的客户授权改动了（记录、重新确认、改四项、撤回）——记一条签名的授权记录，随同步给同事电脑
      const authRec = after?.collab_scope === CollabScope.team && !sameAuth(matter, after) ? recordAuthorization({ db, keyctx, tenantId: id.tenantId }, { matterId: matter.matter_id, userId: id.userId }) : null;
      if (authRec) after = db.get<any>(`SELECT * FROM matters WHERE matter_id = ?`, [matter.matter_id]);
      // D-225：每次记录或重新确认授权都追加一条明文记录（历史不覆盖）
      if (basisSourceNext?.v) auditAuthorization(id, matter.matter_id, basisSourceNext.v, after?.basis ?? null, after?.collab_scope ?? scopeAfter, authRec?.record_id ?? null);
      if (shareBasisIn) auditShareBasis(id, matter.matter_id);
      return {
        matter: matterOut(after),
        ...(shareBasisIn ? { share_basis: shareBasisOf(matter.matter_id, scopeAfter, id)?.current ?? null } : {}),
        note: `关键口径变更已记录（审计事件已入签名链）；策略事件的签发人角色签名在同步阶段接入${basisReopened ? "。改用有第三方处理者的端点后，“转委托与次处理者”已改为待确认，请核实后补录" : ""}`,
        ...(toTeam ? { lawyer_note: deps.governance?.shareRelayAllowed() ? "已改为团队共享：加进来的同事会收到这个事项（不能再改回只有我）" : "已改为团队共享（不能再改回只有我）。所内开通同事之间同步后，加进来的同事才会收到" } : {}),
      };
    },

    // ─── 材料（§15.2 materials.mount/import：原件不修改；变化即新版本） ───
    "materials.import": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id, { action: "add" });
      let bytes: Buffer;
      let filename: string;
      if (p?.path) {
        // Electron 桌面：按路径读取（不经过 IPC 传字节）；符号链接不跟随（探针 3：防快照外目标逃逸）
        const st = lstatSync(String(p.path));
        if (st.isSymbolicLink()) throw validation("符号链接不跟随：请导入真实文件本身（防越界引用）");
        bytes = readFileSync(String(p.path));
        filename = String(p.filename ?? basename(String(p.path)));
      } else if (p?.data_base64) {
        bytes = Buffer.from(String(p.data_base64), "base64");
        filename = String(p.filename ?? "未命名");
      } else {
        throw validation("需要 path 或 data_base64");
      }
      if (bytes.length === 0 || bytes.length > MAX_BYTES) throw validation(`文件大小非法（上限 ${MAX_BYTES}）`);
      const sha256 = sha256Hex(bytes);
      if (p?.sha256 && p.sha256 !== sha256) throw new DomainError("hash_mismatch", "内核复算 hash 与声明不符，已拒收", 422);
      // 同事项同内容不重复保存（第 66 批 K1）：本事项里已有一份内容相同、仍有效（未隔离/未移除、未被新版本取代）的导入副本，就返回那一份——
      // 不新建登记、不改名（文件名不同时界面提示“已在本事项（原名 X）”）。作为新版本保存（supersedes）时不查；挂载（mount）不走这里；
      // 跨事项不去重（块按事项密钥加密，伦理墙）。案卷文件夹同步自己按内容比对、要给新登记写位置，传 dedupe:false
      if (!(typeof p?.supersedes === "string" && p.supersedes) && p?.dedupe !== false) {
        const dup = db.get<{ document_version_id: string; filename: string }>(
          `SELECT dv.document_version_id, dv.filename FROM document_versions dv
            WHERE dv.matter_id = ? AND dv.sha256 = ? AND dv.storage_mode = 'import' AND dv.quarantined_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM document_versions n WHERE n.supersedes = dv.document_version_id)
            ORDER BY dv.created_at ASC, dv.rowid ASC LIMIT 1`,
          [matter.matter_id, sha256],
        );
        if (dup) {
          const pv = db.get<{ parse_version_id: string; quality_flags: string | null; chars: number | null }>(
            `SELECT pv.parse_version_id, pv.quality_flags, length(pt.content) AS chars FROM parse_versions pv LEFT JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id
              WHERE pv.document_version_id = ? ORDER BY pv.created_at DESC LIMIT 1`,
            [dup.document_version_id],
          );
          audit(db, id, "materials.import_duplicate", "document", dup.document_version_id, sha256, keyctx);
          return {
            document_version_id: dup.document_version_id,
            duplicate: true,
            filename: dup.filename,
            parse_version_id: pv?.parse_version_id ?? null,
            quality_flags: parseJson<string[]>(pv?.quality_flags ?? null, []),
            chars: pv?.chars ?? 0,
            marking_notice: null,
            sha256,
            note: `本事项已有内容相同的材料（原名《${dup.filename}》），未重复保存`,
          };
        }
      }
      // 作为某份材料的新版本（D-224：当事人信息改了出新版本，事项里只留一份当前有效）：只能取代本事项里、还没被取代的那一份
      let supersedes: string | null = null;
      if (typeof p?.supersedes === "string" && p.supersedes) {
        const prev = db.get<{ document_version_id: string }>(
          `SELECT document_version_id FROM document_versions dv WHERE dv.document_version_id = ? AND dv.matter_id = ?
              AND NOT EXISTS (SELECT 1 FROM document_versions n WHERE n.supersedes = dv.document_version_id)`,
          [p.supersedes, matter.matter_id],
        );
        if (!prev) throw new DomainError("conflict", "要替换的那一版材料不在本事项里，或已经有更新的版本：请刷新后再保存", 409);
        supersedes = prev.document_version_id;
      }
      const result = await insertDocumentWithParse({
        matterId: matter.matter_id,
        tenantId: id.tenantId,
        filename,
        bytes,
        mime: String(p?.mime ?? "application/octet-stream"),
        storageMode: "import",
        storageUri: () => blobs.put(bytes, matter.matter_id).storage_uri,
        sha256,
        uploadedBy: id.userId,
        identity: id,
        supersedes,
      });
      audit(db, id, "materials.import", "document", result.document_version_id, sha256, keyctx);
      return { ...result, sha256, note: "导入副本进入内容寻址块（不可变）；纠错请上传新版本" };
    },

    /**
     * 把本事项的 Word 成果作为新材料（V14 第 39 批：多轮修订）。V13 W7 真实走查：律师要在第一轮修订稿上接着改第二轮，
     * docx.revise 只认事项材料作原件，产品自己出的修订稿 / 清洁稿 / 起草稿只能下载后再上传——还原真名、版本来源都要律师自己处理。
     * 这里按下载同一规则还原真名（代号还原不了的不收，免得材料里留代号）、作为独立的新材料登记（原件与成果都不动），审计记来源成果。
     */
    "materials.from_artifact": async (p, id) => {
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      requireMatterWriter(db, art.matter_id, id, { action: "add" });
      if (!/\.docx$/i.test(String(art.filename))) throw validation("只有 Word 成果可以作为材料继续修改");
      const buf = blobs.read(String(art.storage_uri));
      if (sha256Hex(buf) !== art.sha256) throw new DomainError("hash_mismatch", "成果文件 hash 与登记不符（完整性校验失败）", 500);
      const r = tokens ? restoreArtifactBytes(String(art.filename), buf, (t) => tokens.restore(art.matter_id, t)) : null;
      if (r && r.unresolved.length > 0) throw validation(`这份成果里有 ${r.unresolved.length} 处代号还原不了，不能作为材料（会把代号带进原件）：请下载核对后再上传`);
      let bytes = r?.changed ? r.bytes : buf;
      // V55 G0③：任务不再出清洁稿。拿修订稿接着改下一轮时，材料里放接受全部修改后的文字——材料只留在本机，没有导出入口
      if (art.kind === "revision_draft") bytes = sanitizeDocx(bytes).docx;
      let filename = String(art.filename);
      if (tokens && filename.includes("〔")) {
        const named = tokens.restore(art.matter_id, filename);
        if (named.restored > 0) filename = named.text.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim() || filename;
      }
      // 第几轮的底稿写进文件名（V14 第 39 批真实界面 T2R2：第二轮成果叫“……（清洁稿）（修订稿）”“……（清洁稿）（清洁稿）”，律师分不清两轮）：
      // 去掉“（清洁稿）（修订稿）（修订稿·对外版）”，接“（第 N 轮修改后）”；再往下一轮时 N 加一。输出照常接“（修订稿）”等后缀
      {
        const stem = filename.replace(/\.docx$/i, "").replace(/（(?:清洁稿|修订稿(?:·对外版|·内部版)?)）$/, "");
        const prev = /（第(\d+)轮修改后）$/.exec(stem);
        filename = `${prev ? stem.slice(0, prev.index) : stem}（第${prev ? Number(prev[1]) + 1 : 1}轮修改后）.docx`;
      }
      const sha256 = sha256Hex(bytes);
      const result = await insertDocumentWithParse({
        matterId: art.matter_id,
        tenantId: id.tenantId,
        filename,
        bytes,
        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        storageMode: "import",
        storageUri: () => blobs.put(bytes, art.matter_id).storage_uri,
        sha256,
        uploadedBy: id.userId,
        identity: id,
      });
      audit(db, id, "materials.from_artifact", "document", result.document_version_id, sha256Hex(JSON.stringify({ from: art.artifact_version_id, sha256 })), keyctx);
      return { ...result, sha256, filename, source_artifact_version_id: art.artifact_version_id, note: "已作为新材料加入本事项（成果与原件都不变）；在“按你的意见修改文书”里选它即可在其上继续修订" };
    },

    /** 材料用途（v9.2 Y4 §5 D-4）：我方 / 对方 / 参考，或清除；写入 A1 材料快照清单。审计只记用途类别。 */
    "materials.set_role": (p, id) => {
      const docId = String(p?.document_version_id ?? "");
      const doc = db.get<{ matter_id: string }>(`SELECT matter_id FROM document_versions WHERE document_version_id = ?`, [docId]);
      if (!doc) throw notFound("材料");
      requireMatterAccess(db, doc.matter_id, id);
      requireMatterWriter(db, doc.matter_id, id);
      const role = p?.role ?? null;
      if (role !== null && role !== "ours" && role !== "theirs" && role !== "reference") throw validation("用途须为 ours / theirs / reference 或 null");
      // 第 74 批（F-5）：团队共享事项里改用途随同步给同事（较新者为准）；清除记为空用途的一行（同事那边也清掉）。个人事项照旧
      if (isTeamMatter(db, doc.matter_id)) {
        db.run(
          `INSERT INTO document_roles (document_version_id, matter_id, role, set_by, set_at) VALUES (?,?,?,?,?)
           ON CONFLICT (document_version_id) DO UPDATE SET role = excluded.role, set_by = excluded.set_by, set_at = excluded.set_at`,
          [docId, doc.matter_id, role, id.userId, new Date().toISOString()],
        );
        markLocalWrite(db, "document_roles", docId);
      } else if (role === null) db.run(`DELETE FROM document_roles WHERE document_version_id = ?`, [docId]);
      else
        db.run(
          `INSERT INTO document_roles (document_version_id, matter_id, role, set_by) VALUES (?,?,?,?)
           ON CONFLICT (document_version_id) DO UPDATE SET role = excluded.role, set_by = excluded.set_by, set_at = CURRENT_TIMESTAMP`,
          [docId, doc.matter_id, role, id.userId],
        );
      audit(db, id, "materials.set_role", "document", docId, sha256Hex(JSON.stringify({ role })), keyctx);
      return { document_version_id: docId, role };
    },

    /**
     * 材料和任务的对应（第 66 批 K2，只读）：每份材料被哪些任务勾选过（used_by），每个任务勾了哪些材料、出了几份成果。
     * 没勾材料的任务不设边界、可读本事项全部材料（D-183），不算进 used_by，单列：总数 unrestricted_runs，
     * 每份材料另给 readable_by_unrestricted（在它导入之后发起的、没勾材料的任务数）。任务名与任务说明是代号形态，界面还原。
     */
    "materials.usage": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const docs = db.all<{ document_version_id: string; created_at: string }>(`SELECT document_version_id, created_at FROM document_versions WHERE matter_id = ?`, [matter.matter_id]);
      const artifactCount = new Map(
        db
          .all<{ run_id: string; n: number }>(`SELECT run_id, COUNT(*) AS n FROM artifact_versions WHERE matter_id = ? AND run_id IS NOT NULL AND status <> 'superseded' GROUP BY run_id`, [matter.matter_id])
          .map((r) => [r.run_id, r.n]),
      );
      const runs = db
        .all<{ run_id: string; scenario: string; status: string; created_at: string; input_snapshot: string | null }>(
          `SELECT run_id, scenario, status, created_at, input_snapshot FROM runs WHERE matter_id = ? ORDER BY created_at DESC LIMIT 500`,
          [matter.matter_id],
        )
        .map((r) => {
          const snap = parseJson<any>(r.input_snapshot, {});
          const ids = docIdsOf(snap?.document_version_ids);
          return {
            run_id: r.run_id,
            scenario: r.scenario,
            status: r.status,
            created_at: r.created_at,
            title: typeof snap?.title === "string" ? snap.title : null,
            goal: typeof snap?.goal === "string" ? snap.goal.slice(0, 60) : null,
            followup_of: typeof snap?.followup_of === "string" ? snap.followup_of : null,
            scope: ids.length > 0 ? ("selected" as const) : ("all" as const),
            document_version_ids: ids,
            artifact_count: artifactCount.get(r.run_id) ?? 0,
          };
        });
      const unrestricted = runs.filter((r) => r.scope === "all");
      return {
        documents: docs.map((d) => ({
          document_version_id: d.document_version_id,
          used_by: runs
            .filter((r) => r.document_version_ids.includes(d.document_version_id))
            .map((r) => ({ run_id: r.run_id, title: r.title, goal: r.goal, scenario: r.scenario, status: r.status, created_at: r.created_at, artifact_count: r.artifact_count })),
          readable_by_unrestricted: unrestricted.filter((r) => r.created_at >= d.created_at).length,
        })),
        runs,
        unrestricted_runs: unrestricted.length,
      };
    },

    /**
     * 移除误放的材料（第 66 批 K3）：走隔离同一套（reason = removed_by_lawyer）——删本产品保存的导入副本、解析文字与据此产生的
     * 事实、审查意见、审阅表格子；登记行留着（标已移除，留审计）；挂载的只解除引用，原文件不动。用过它的任务的成果标“依据材料已被移除”
     * 待处置，已签发的不自动撤回。进行中的任务勾了它（或没勾材料、可能正在读）时拒绝；示例事项拒绝；需要编辑及以上角色。
     */
    "materials.remove": async (p, id) => {
      const docId = String(p?.document_version_id ?? "");
      const doc = db.get<{ document_version_id: string; matter_id: string; sha256: string; storage_mode: string; storage_uri: string; filename: string; created_at: string; quarantined_at: string | null; quarantine_reason: string | null; uploaded_by: string }>(
        `SELECT document_version_id, matter_id, sha256, storage_mode, storage_uri, filename, created_at, quarantined_at, quarantine_reason, uploaded_by FROM document_versions WHERE document_version_id = ? AND tenant_id = ?`,
        [docId, id.tenantId],
      );
      if (!doc) throw notFound("材料");
      requireMatterAccess(db, doc.matter_id, id);
      requireMatterWriter(db, doc.matter_id, id);
      assertNotSample(db, doc.matter_id, "移除材料");
      if (doc.quarantined_at) return { document_version_id: docId, removed: true, already: true, reason: doc.quarantine_reason ?? "state_secret_marking", affected_artifacts: 0 };
      const active = db.all<{ run_id: string; created_at: string; input_snapshot: string | null }>(
        `SELECT run_id, created_at, input_snapshot FROM runs WHERE matter_id = ? AND status NOT IN (${TERMINAL_RUN_STATUSES.map(() => "?").join(",")})`,
        [doc.matter_id, ...TERMINAL_RUN_STATUSES],
      );
      const busy = active.filter((r) => {
        const ids = docIdsOf(parseJson<any>(r.input_snapshot, {})?.document_version_ids);
        return ids.length > 0 ? ids.includes(docId) : r.created_at >= doc.created_at;
      });
      if (busy.length > 0) {
        const titles = busy.map((r) => parseJson<any>(r.input_snapshot, {})?.title).filter((t): t is string => typeof t === "string" && t.length > 0);
        throw new DomainError(
          "material_in_use",
          `有 ${busy.length} 个进行中的任务正在用这份材料${titles.length > 0 ? `（${titles.slice(0, 2).map((t) => `“${t}”`).join("、")}${titles.length > 2 ? " 等" : ""}）` : ""}：请等任务结束或先取消任务，再移除`,
          409,
          { run_ids: busy.map((r) => r.run_id) },
        );
      }
      // 第 76 批（U-8）：团队共享事项里移除随同步发给同事，同事电脑上已同步到的副本与解析文字一并移除（同一处理）。
      // R4-08（D-355 待拍板的保守默认）：只有事项负责人或这份材料的导入者的移除随同步传播；一起办的同事移除别人导入的，
      // 只从他自己这台电脑移除（本机隔离、删解析文字与副本），不写移除记录——导入它的同事和负责人电脑上保留（同事电脑上同样按这条核对）
      const team = isTeamMatter(db, doc.matter_id);
      const shared = team && removalReachesTeam(db, doc.matter_id, id.userId, doc.uploaded_by);
      const r = await quarantineDocument(doc, "removed_by_lawyer", id, { onlyThis: true, keepAgentData: true, keepRules: true, auditAction: "materials.removed", shareWithTeam: shared });
      return {
        document_version_id: docId,
        removed: true,
        reason: "removed_by_lawyer",
        storage_mode: doc.storage_mode,
        affected_artifacts: r.affected_artifacts,
        ...(team ? { shared_with_team: shared } : {}),
        note:
          (doc.storage_mode === "mount" ? "已解除引用，原文件仍在原位置" : "已删除本产品保存的副本与解析文字，原文件不受影响") +
          (r.affected_artifacts > 0 ? `；${r.affected_artifacts} 份用过它的成果已标“依据材料已被移除”，请核对` : "") +
          (team ? (shared ? "；同事电脑上的副本会在他们下次同步时一并移除（同事的 Kimi Work 须为 0.15 或更新版本）；已离开团队的同事电脑上已有的副本收不回" : "；只从你这台电脑移除，导入它的同事和负责人的电脑上仍保留") : ""),
      };
    },

    "materials.mount": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id, { action: "add" });
      const path = String(p?.path ?? "");
      if (!path) throw validation("需要 path（挂载本机或共享位置的文件）");
      const st = lstatSync(path); // 符号链接不跟随（探针 3）
      if (st.isSymbolicLink()) throw validation("符号链接不跟随：请挂载真实文件本身（防越界引用）");
      if (!st.isFile()) throw validation("path 不是文件（目录挂载在 W6 接入）");
      if (st.size > MAX_BYTES) throw validation(`文件大小超限（${MAX_BYTES}）`);
      const bytes = readFileSync(path); // 只读引用：不复制、不修改
      const sha256 = sha256Hex(bytes);
      const filename = String(p?.filename ?? basename(path));
      const result = await insertDocumentWithParse({
        matterId: matter.matter_id,
        tenantId: id.tenantId,
        filename,
        bytes,
        mime: String(p?.mime ?? "application/octet-stream"),
        storageMode: "mount",
        storageUri: `file://${path}`,
        sha256,
        uploadedBy: id.userId,
        identity: id,
      });
      audit(db, id, "materials.mount", "document", result.document_version_id, sha256, keyctx);
      return { ...result, sha256, note: "挂载为只读引用：原件不复制、不修改；读取时复算 hash，变化即生成新文档版本" };
    },

    /**
     * 第 78 批：成批导入——一个文件夹（含子文件夹）或一个 .zip 压缩包一次展开成清单（不关联、不同步，与“案卷文件夹”不同），
     * 律师端再一份一份调 bundle_import（逐份进度与结果；单份失败不影响其他）；每份照常走 materials.import（同内容不重复保存、密级标志拦截、解析与 OCR）。
     */
    "materials.bundle_open": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id, { action: "add" });
      const path = String(p?.path ?? "");
      if (!path) throw validation("需要选择一个文件夹或 .zip 压缩包");
      const view = materialBundles.open({ path, tid: id.tenantId, uid: id.userId, matterId: matter.matter_id, workspaceDir: config.workspaceDir });
      audit(db, id, "materials.bundle_open", "matter", matter.matter_id, sha256Hex(JSON.stringify({ kind: view.kind, entries: view.entries.length, skipped: view.skipped_total })), keyctx);
      return view;
    },
    "materials.bundle_import": async (p, id) => {
      const index = Number(p?.index);
      if (!Number.isInteger(index) || index < 0) throw validation("index 非法");
      const t = materialBundles.take(String(p?.bundle_id ?? ""), index, id.tenantId, id.userId);
      const r = (await api["materials.import"]!(
        t.path ? { matter_id: t.matterId, path: t.path, filename: t.filename, mime: t.mime } : { matter_id: t.matterId, data_base64: t.bytes!.toString("base64"), filename: t.filename, mime: t.mime },
        id,
      )) as Record<string, unknown>;
      return { ...r, rel_path: t.rel_path };
    },
    "materials.bundle_close": (p, id) => ({ ok: materialBundles.close(String(p?.bundle_id ?? ""), id.tenantId, id.userId) }),

    /**
     * 第 78 批：开始面板“AI 读材料预填”。律师勾好材料（不勾 = 本事项最近导入的至多 12 份），AI 摘出卡片各栏的值并给出处；本机逐字核对摘句、
     * 还原真名后回给界面（界面只填空栏、标“AI 预填”）。与任务同一套事项授权（四项依据、数据级别、模型端点、席位）、令牌化、出站闸门与用量记账；
     * 立场类的栏不预填。预填出的值不在本机留存（只回界面），审计只记摘要。
     */
    "cards.prefill": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const row = db.get<any>(`SELECT * FROM matters WHERE matter_id = ?`, [matter.matter_id]);
      assertAi(aiBlockFor(matter.matter_id), "没有预填");
      const card = String(p?.card_title ?? "").slice(0, 60) || "开始一项工作";
      const rawFields = Array.isArray(p?.fields) ? (p.fields as any[]).slice(0, 30) : [];
      const fields = prefillableFields(
        rawFields
          .filter((f) => f && typeof f.key === "string" && /^[A-Za-z0-9_\u4e00-\u9fff-]{1,40}$/.test(f.key) && typeof f.label === "string")
          .map((f) => ({
            key: f.key,
            label: String(f.label).slice(0, 40),
            kind: ["select", "text", "long", "date", "multi", "list"].includes(f.kind) ? f.kind : "text",
            ...(Array.isArray(f.options) ? { options: f.options.map((x: unknown) => String(x).slice(0, 60)).slice(0, 30) } : {}),
            ...(typeof f.help === "string" ? { help: f.help.slice(0, 120) } : {}),
          })),
      );
      if (fields.length === 0) throw validation("这张卡没有可以从材料里预填的栏");
      const wanted = Array.isArray(p?.document_version_ids) ? (p.document_version_ids as unknown[]).map(String).slice(0, 50) : [];
      const docRows = db.all<{ document_version_id: string; filename: string }>(
        `SELECT dv.document_version_id, dv.filename FROM document_versions dv
          WHERE dv.matter_id = ? AND dv.quarantined_at IS NULL AND NOT EXISTS (SELECT 1 FROM document_versions n WHERE n.supersedes = dv.document_version_id)
          ORDER BY dv.created_at DESC`,
        [matter.matter_id],
      );
      const chosen = (wanted.length > 0 ? docRows.filter((d) => wanted.includes(d.document_version_id)) : docRows).slice(0, PREFILL_MAX_DOCS);
      const docs = chosen
        .map((d) => ({
          filename: d.filename,
          text:
            db.get<{ content: string }>(
              `SELECT pt.content FROM parse_versions pv JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id WHERE pv.document_version_id = ? ORDER BY pv.created_at DESC LIMIT 1`,
              [d.document_version_id],
            )?.content ?? "",
        }))
        .filter((d) => d.text.trim().length > 0);
      if (docs.length === 0) throw validation("勾选的材料里没有读得出的文字（扫描件请等识别完成）：没有预填");
      const clip = clipDocs(docs);
      const prefillId = `pfl_${randomUUID().replace(/-/g, "")}`;
      const at = new Date().toISOString();
      db.run(`INSERT INTO card_prefills (prefill_id, tenant_id, user_id, matter_id, card, status, docs, created_at) VALUES (?, ?, ?, ?, ?, 'running', ?, ?)`, [prefillId, id.tenantId, id.userId, matter.matter_id, card, clip.docs.length, at]);
      const finish = (status: "done" | "failed", n: number, err: string | null) =>
        db.run(`UPDATE card_prefills SET status = ?, fields = ?, error = ?, finished_at = ? WHERE prefill_id = ?`, [status, n, err, new Date().toISOString(), prefillId]);
      try {
        const msg = prefillMessages(card, fields, clip.docs);
        tokens?.learnAliases(matter.matter_id, clip.docs.map((d) => d.text), id.userId);
        const sent = tokens ? tokens.tokenizeAll(matter.matter_id, [msg.user]) : [{ text: msg.user, replaced: 0, counts: {} }];
        const saved = selectedModelOf(db, id.tenantId, id.userId, "task");
        const route = saved && catalog.check(saved, "task").ok ? saved : catalog.defaultFor("task");
        const r = await broker.chat({
          matter: row,
          task: { tid: id.tenantId, uid: id.userId, mid: matter.matter_id, rid: prefillId },
          route,
          messages: [
            { role: "system", content: msg.system },
            { role: "user", content: sent[0]!.text },
          ],
          clientIdempotencyId: prefillId,
          // 摘字段不需要长推理：支持思考档位的路由用 low（真实 K3.1 Pro 实测：缺省档 11 份材料 125 秒、6,148 个输出 token）
          ...(broker.resolveRoute(route).allowedEfforts.includes("low") ? { effort: "low" as const } : {}),
          note: sent[0]!.replaced > 0 ? `开始面板预填：发送前已替换 ${sent[0]!.replaced} 处（当事人、证件、账户、联系方式），回来后在本机还原` : "开始面板预填",
        });
        const content = String((r as { content?: unknown }).content ?? "");
        const restored = tokens ? tokens.restore(matter.matter_id, content).text : content;
        const values = verifyPrefill(restored, fields, clip.docs);
        finish("done", values.length, null);
        audit(db, id, "cards.prefill", "matter", matter.matter_id, sha256Hex(JSON.stringify({ prefill_id: prefillId, card, docs: clip.docs.length, fields: values.length })), keyctx);
        return {
          prefill_id: prefillId,
          values,
          docs: clip.docs.map((d, i) => ({ index: i, filename: d.filename })),
          clipped: clip.clipped,
          tokenized: sent[0]!.replaced,
          skipped_fields: rawFields.length - fields.length,
        };
      } catch (e) {
        finish("failed", 0, String((e as Error)?.message ?? e).slice(0, 300));
        throw e;
      }
    },

    // V55 §3.2 一句话入口：关键词认不出时的一次小调用；预计多久
    "intent.match": async (p, id) => {
      const mid = String(p?.matter_id ?? "");
      requireMatterAccess(db, mid, id);
      requireMatterWriter(db, mid, id, { action: "add" });
      const text = typeof p?.text === "string" ? [...p.text.trim()].slice(0, 2000).join("") : "";
      const options = sanitizeOptions(p?.options);
      if ([...text].length < 4 || options.length === 0) return { id: null, reason: "none" };
      if (modelBlockReason(db.get(`SELECT * FROM matters WHERE matter_id = ?`, [mid]))) return { id: null, reason: "offline" };
      const names = [text, ...options.flatMap((o) => [o.title, o.gets])];
      const t = tokens ? tokens.tokenizeAll(mid, names).map((r) => r.text) : names;
      const shown = options.map((o, i) => ({ id: o.id, title: t[1 + i * 2]!, gets: t[2 + i * 2]! }));
      const ac = new AbortController();
      // 入口上的等待要短：到点就当没认出来，按描述交给助手
      const timer = setTimeout(() => ac.abort(), 20_000);
      try {
        const r = await shortChat(id, mid, "intent", intentMessages(t[0]!, shown), "一句话认方法", ac.signal);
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
      const pend = (await api["pending.list"]!({}, id)) as { pending: any[]; returned: any[] };
      const work = api["work.inbox"]!({ days: 30 }, id) as { today: string; items: any[] };
      const nm = (u: string | null): string | null => (!u || u === id.userId ? null : (personNameOf(u, id.tenantId) ?? "同事"));
      const drafts = inboxDrafts(pageDeps(id), id.tenantId, id.userId).map((d) => ({ ...d, saved_by_name: nm(d.saved_by), requests: d.requests.map((r) => ({ ...r, by_name: r.name ?? nm(r.by) })) }));
      return {
        today: work.today,
        drafts,
        decide: [
          ...pend.pending.map((x) => ({ kind: "sign", matter_id: x.matter_id, matter_title: x.matter_title, artifact_version_id: x.artifact_version_id, filename: x.filename, at: x.created_at, from: x.submitted_by_name, due: null })),
          ...pend.returned.map((x) => ({ kind: "returned", matter_id: x.matter_id, matter_title: x.matter_title ?? "", artifact_version_id: x.artifact_version_id, filename: x.filename, at: x.returned_at, from: x.returned_by_name, due: null })),
          ...work.items.filter((x) => x.kind === "issues" || x.kind === "procedural"),
          ...isolationTodos(db, id.userId).map((x) => ({ kind: "isolation", matter_id: x.matter_id, matter_title: x.matter_title, text: x.members.map((u) => nm(u) ?? "你").join("、"), at: x.at, from: null, due: null })),
          ...pendingFor(learnedDeps(id), id.userId).map((x) => ({ kind: "library", matter_id: x.matter_id, matter_title: `知识库〈${x.name}〉`, entry_id: x.entry_id, text: x.text, type: x.type, at: x.at, from: nm(x.by), due: null })),
        ].sort((a, b) => String(a.due ?? "9999").localeCompare(String(b.due ?? "9999")) || String(a.at ?? "").localeCompare(String(b.at ?? ""))),
        dates: work.items.filter((x) => x.kind !== "issues" && x.kind !== "procedural"),
      };
    },
    "runs.expect": (p, id) => {
      const skill = typeof p?.skill === "string" && p.skill ? p.skill : null;
      const pace = p?.pace === "fast" ? "fast" : null;
      const q = deps.controlPlane?.cachedQuota() ?? null;
      const view = q && Date.now() - q.at <= QUOTA_VIEW_MAX_AGE_MS ? q.view : null;
      const pct = expectedQuotaPct(db, id.userId, skill, pace, view?.own ?? null);
      return { ...expectedMinutes(db, id.userId, skill, pace), ...(pct ? { quota_pct: pct, quota_term: view!.period.kind === "week" ? "本周" : "本月" } : {}) };
    },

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

    // V55 M：度量只在本机。界面报累计秒数；律师自己看、自己导出，表里只有数值与类别
    "metrics.time": (p, id) => {
      const at = matterOfSubject(db, p ?? {});
      if (!at) return { ok: false };
      requireMatterAccess(db, at.matterId, id);
      addTime(metricsDeps(), id, p, at);
      return { ok: true };
    },
    "metrics.outside": (p, id) => {
      const a = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      requireMatterWriter(db, a.matter_id, id);
      setOutside(metricsDeps(), id.userId, a, p?.minutes);
      return { ok: true };
    },
    "metrics.view": (_p, id) => {
      const rows = taskMetrics(metricsDeps(), id);
      return { rows, summary: summarize(rows) };
    },
    "metrics.export": (p, id) => {
      const bytes = metricsXlsx(taskMetrics(metricsDeps(), id), (runId) => runLedger(db, runId, mainCacheTtlOf(config.env)));
      const saved = p?.save_path ? writeExportFile(String(p.save_path), bytes, config.workspaceDir) : null;
      audit(db, id, "metrics.export", "tenant", id.tenantId, sha256Hex(bytes), keyctx);
      return { filename: saved?.name ?? "用量与用时（只含数值）.xlsx", ...(saved ? { saved: true } : { data_base64: bytes.toString("base64") }) };
    },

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

    /**
     * 重新解析（§8.1：低质量页可重扫、可人工纠正）——对既有文档版本重跑解析管线，
     * 生成新 parse_version（原件永不修改；旧解析版本保留供溯源；后续任务取最新解析版本）。
     */
    "materials.reparse": async (p, id) => {
      const docId = String(p?.document_version_id ?? "");
      const doc = db.get<any>(
        `SELECT dv.* FROM document_versions dv JOIN open_matter_members mm ON mm.matter_id = dv.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
         WHERE dv.document_version_id = ? AND dv.tenant_id = ?`,
        [id.userId, docId, id.tenantId],
      );
      if (doc) requireMatterWriter(db, doc.matter_id, id);
      if (!doc) throw notFound("文档");
      let bytes: Buffer;
      try {
        bytes = doc.storage_mode === "import" ? blobs.read(String(doc.storage_uri)) : readFileSync(String(doc.storage_uri).replace(/^file:\/\//, ""));
      } catch (e) {
        throw new DomainError("not_found", `原件不可读（${(e as Error)?.message ?? e}），无法重解析`, 404);
      }
      if (sha256Hex(bytes) !== doc.sha256) {
        throw new DomainError("hash_mismatch", "原件 hash 与登记不符（文件已变化）：请按新文档版本导入，不覆盖重解析", 422);
      }
      if (doc.quarantined_at) throw new DomainError("conflict", "该材料已隔离（带国家秘密标志），不能重新解析", 409);
      const parsed = await parseAny(bytes, String(doc.filename), String(doc.mime));
      // 重新解析（例如 OCR 就绪后）才看到密级标志（复核 B3-A05）：不只拒绝新解析版本——隔离该材料：删除导入副本块、全部解析文本与派生内容，
      // 登记行标为已隔离（不能再被选入任务、交给工具或预览）；挂载原件在律师自己的文件夹里，由律师按涉密载体规定线下处理
      let reparseNotice: string | null;
      try {
        reparseNotice = classifiedGate(doc.matter_id, String(doc.filename), String(doc.mime), bytes, parsed.text, String(doc.sha256), id);
      } catch (e) {
        if ((e as DomainError)?.code !== "classified_material") throw e;
        await quarantineDocument(doc, "state_secret_marking", id);
        throw new DomainError(
          "classified_material",
          `重新解析发现该文件带有国家秘密标志（${(e as DomainError).detail?.level ?? ""}★）：已隔离——本产品保存的副本、解析文本与据此产生的风险卡和事实已删除，不能再用于任务。` +
            (doc.storage_mode === "mount" ? "挂载的原件仍在你的文件夹里，请按涉密载体管理规定线下处理。" : "请按涉密载体管理规定线下处理原件。"),
          422,
          { ...((e as DomainError).detail ?? {}), quarantined: true },
        );
      }
      const psvId = newId("parseVersion");
      db.tx(() => {
        db.run(
          `INSERT INTO parse_versions (parse_version_id, document_version_id, parser, parser_version, page_count, quality_flags, text_uri)
           VALUES (?,?,?,?,?,?,?)`,
          [psvId, docId, parsed.parser, parsed.parserVersion, parsed.pageCount, JSON.stringify(parsed.qualityFlags), `db://parse_texts/${psvId}`],
        );
        db.run(`INSERT INTO parse_texts (parse_version_id, content) VALUES (?,?)`, [psvId, parsed.text]);
        insertParsePages(psvId, parsed.pages);
        insertOcrUncertain(psvId, parsed.uncertain);
      });
      audit(db, id, "materials.reparse", "document", docId, sha256Hex(bytes), keyctx);
      const low = (parsed.pages ?? []).filter((x) => x.quality !== "ok");
      return {
        parse_version_id: psvId,
        quality_flags: parsed.qualityFlags,
        chars: parsed.text.length,
        page_count: parsed.pageCount,
        pages_with_issues: low.length,
        marking_notice: reparseNotice,
        note: `已生成新解析版本（原件未修改，hash 一致；旧解析版本保留）。${ocrReady({ ocrModelPaths, mockOcr: parseMock }) ? "" : "本机 OCR 未就绪：扫描/图片页按 unreadable 标记，未伪造文本。"}`,
      };
    },

    // ─── 当事人告知函（v9 第 05 篇“四项依据”：任一项待确认时可一键生成告知函；措辞按第 02 篇 §12 对外口径；回执由律师线下取得后在事项头更新四项依据） ───
    // —— 事项数据生命周期（用户 10-13 指令“数据生命周期管理”；迁移 0021）——
    // 结案 → 保留期（默认 10 年，可设 1–30 年）→ 删除（密码学擦除 + 签名回执）；法律保全期间不得删除。均须事项负责人。
    "matters.lifecycle": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const lc = lifecycleOf(db, matter.matter_id);
      const needed = !!deps.needsSecondPerson?.(matter.collab_scope) && lc.lifecycle !== "purged";
      const gate = (action: "delete" | "release_hold") => {
        const g = gateOf(chainDeps(id), { tenantId: id.tenantId, matterId: matter.matter_id, action, actor: id.userId });
        return g.ok ? { ok: true, confirmed_by_name: personNameOf(g.confirmation.confirmed_by, id.tenantId) ?? "风控", until: g.confirmation.expires_at } : { ok: false, reason: g.reason };
      };
      return {
        lifecycle: lc,
        retention_years: RETENTION_YEARS,
        // V55 G1a：本所定的保留期（天；负责人只能延长），没定为 null
        retention_default_days: retentionDays(matter.collab_scope, id.tenantId),
        // V55 G0⑥：删除与解除保全要不要风控确认、现在有没有
        second_person: needed ? { needed: true, risk_names: riskMembers(db, id.tenantId).map((r) => personNameOf(r.uid, id.tenantId) ?? "风控"), delete: gate("delete"), release_hold: gate("release_hold") } : { needed: false },
        receipt: lc.lifecycle === "purged" ? receiptView(matter.matter_id) : null,
      };
    },

    "matters.close": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterOwner(db, matter.matter_id, id, "结案需要事项负责人角色");
      const out = await closeMatter(lifecycleDeps(), matter.matter_id, p?.retention_years, retentionDays(matter.collab_scope, id.tenantId));
      audit(db, id, "matter.closed", "matter", matter.matter_id, sha256Hex(String(out.lifecycle.retention_until)), keyctx);
      return out;
    },

    "matters.reopen": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterOwner(db, matter.matter_id, id, "重新打开需要事项负责人角色");
      const lc = reopenMatter(lifecycleDeps(), matter.matter_id);
      audit(db, id, "matter.reopened", "matter", matter.matter_id, undefined, keyctx);
      return { lifecycle: lc };
    },

    "matters.hold": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterOwner(db, matter.matter_id, id, "设置或解除法律保全需要事项负责人角色");
      const on = p?.on === true;
      // V55 G0⑥：团队事项解除保全须风控确认（设置保全照旧）。解除只动本机，依据是治理文件里的确认记录
      // 一份确认只解除一次：以后再设保全，要重新申请
      const lc = db.tx(() => {
        const used = !on && lifecycleOf(db, matter.matter_id).legal_hold ? requireSecondPerson(matter, "release_hold", id) : null;
        const r = setLegalHold(lifecycleDeps(), matter.matter_id, on, p?.reason);
        if (used) noteConfirmationUsed(db, id.tenantId, used);
        return r;
      });
      audit(db, id, on ? "matter.legal_hold_set" : "matter.legal_hold_cleared", "matter", matter.matter_id, on ? sha256Hex(String(lc.legal_hold_reason)) : undefined, keyctx);
      return { lifecycle: lc };
    },

    "matters.purge": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterOwner(db, matter.matter_id, id, "删除事项数据需要事项负责人角色");
      // V55 G0⑥：团队事项的删除（提前与到期都算）须风控确认；没有确认记录就不做任何事
      requireSecondPerson(matter, "delete", id);
      // 第 74 批（D-320）：团队共享事项经中软同步过——本机是中继上的控制成员（或还不知道）就由这台电脑删掉中软上的副本；
      // 同步由另一位负责人管理时如实写“由他删除”（中继只认控制成员）
      const sr = deps.shareRelay;
      const onRelay = matter.collab_scope === CollabScope.team && !!sr && !!db.get(`SELECT 1 AS x FROM relay_matters WHERE matter_id = ?`, [matter.matter_id]);
      const ctl = onRelay ? sr!.controllerOf(matter.matter_id) : null;
      const relayPlan: RelayDeletePlan | undefined = onRelay ? (ctl && ctl !== id.userId ? { by: "other", name: realNameOf(ctl, id.tenantId) } : { by: "me" }) : undefined;
      // 第 74 批（D-330 第 2 条）：负责人设备签名的删除声明（成员链 deleted 事件，引用本机链头）——须在本机擦除之前签好（擦除会删掉成员链）；
      // 随删除请求交给中软，同事的电脑据此核验是不是在册负责人删的
      const statement = relayPlan?.by === "me" ? deleteStatementOf(chainDeps(id), matter.matter_id) : null;
      // V55：中继按成员链核对这份声明，链也先留一份（删除时交给中继；擦除会删掉成员链）
      if (statement) sr!.stashChain(matter.matter_id);
      await purgeMatter(lifecycleDeps(), matter.matter_id, {
        by: id.userId,
        confirm_title: p?.confirm_title,
        early: p?.early,
        reason: p?.reason,
        // 删除清单摘要进签名的删除审计事件（同一事务）：链复核据此区分“按清单清除”与篡改
        audit: (digest) => audit(db, id, "matter.purged", "matter", matter.matter_id, digest, keyctx),
        ...(relayPlan ? { relayPlan } : {}),
      });
      // 先本机擦除（上面已完成、回执已签），再删中软上的副本：最多等 10 秒；没回来就在后台继续，有了结果补发回执（ShareRelaySync.onRemoteDelete）；
      // 没删成排队自动重试
      if (relayPlan?.by === "me" && sr) {
        const remote = sr.deleteRemote(matter.matter_id, statement).catch(() => null);
        const res = await Promise.race([remote, new Promise<null>((r) => setTimeout(() => r(null), REMOTE_DELETE_WAIT_MS).unref())]);
        // 这一次就没删成（同步暂停、连不上）：回执里写明原因与“会自动重试”（以后的重试结果到了再补发）
        if (res?.outcome === "pending") reissueReceiptRelayCopy({ db, signer: keyctx.device.signer, deviceId: keyctx.device.deviceId }, matter.matter_id, relayCopyOf(res));
        audit(db, id, "matter.relay_copy_delete", "matter", matter.matter_id, undefined, keyctx);
      }
      return { lifecycle: lifecycleOf(db, matter.matter_id), receipt: receiptView(matter.matter_id) };
    },

    // 第 73 批：被负责人移出的成员删除这台电脑上的副本（只在本机记为“已被移出”时允许——中继答“不是读者”、本机不是负责人；
    // 不能借此绕过负责人删除团队事项）。密码学擦除与回执同 matters.purge（同一个 matter.purged 审计事件，链复核照常核对删除清单），
    // 另记 matter.local_copy_removed；不碰中继与同事。之后 matters.list 不再列出
    "matters.remove_local_copy": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      // 第 74 批（D-320）：负责人已删除这个事项（中软上的副本已删、本机据中继 410 得知）——同样可以删本机副本
      const ownerDeleted = matter.collab_scope === CollabScope.team && deletedByOwner(matter.matter_id);
      if (matter.collab_scope !== CollabScope.team || (!removedFromMatter(matter.matter_id) && !ownerDeleted)) {
        throw new DomainError("forbidden", "只有已被负责人移出、或负责人已删除的团队共享事项才能在这里删除本机副本；要删除事项，请找负责人（结案后删除）", 403, { reason: "not_removed" });
      }
      // V55 G1c：被移出的这一份，先把移出的计数报到中软再擦
      if (deps.firmGov && deps.controlPlane && deps.firmGov.supported !== false && !ownerDeleted) {
        const ev = removalEventsOf(chainDeps(id), matter.matter_id, id.userId);
        const viaRelay = ev.length === 0 ? relayRemovalOf(chainDeps(id), matter.matter_id, id.userId) : null;
        if (viaRelay) ev.push(viaRelay);
        if (ev.length > 0) {
          enqueueRemovals(db, id.tenantId, ev);
          await deps.firmGov.flush("member_removal").catch(() => undefined);
          if (!db.get(`SELECT 1 AS x FROM cp_outbox WHERE tenant_id = ? AND kind = 'member_removal' AND dedupe_key = ? AND sent_at IS NOT NULL`, [id.tenantId, ev[0]!.event_id])) throw new DomainError("provider_unavailable", "还没有删除：你被移出这件事要先报给中软留记录（不含任何内容），现在连不上。请联网后再试", 503, { reason: "removal_not_reported" });
          // 有风控负责人的所：移出只封存，风控允许之后才能清除
          if (removedCopySealed(db, id.tenantId, matter.matter_id, id.userId, ev.map((x) => x.event_id)))
            throw new DomainError("forbidden", "这台电脑上的副本已封存：你已看不到新内容，清除要先由本所风控负责人允许", 403, { reason: "removed_copy_sealed" });
        }
      }
      await purgeMatter(lifecycleDeps(), matter.matter_id, {
        by: id.userId,
        confirm_title: p?.confirm_title,
        mode: "local_copy",
        localCopyReason: ownerDeleted && !removedFromMatter(matter.matter_id) ? "owner_deleted" : "removed",
        audit: (digest) => audit(db, id, "matter.purged", "matter", matter.matter_id, digest, keyctx),
      });
      audit(db, id, "matter.local_copy_removed", "matter", matter.matter_id, undefined, keyctx);
      return {
        lifecycle: lifecycleOf(db, matter.matter_id),
        receipt: receiptView(matter.matter_id),
        lawyer_note: ownerDeleted ? "已删除这台电脑上的副本：负责人已删除这个事项，中软上的加密副本也已删除" : "已删除这台电脑上的副本：负责人与其他同事那边的事项不受影响",
      };
    },

    // 结案归档导出（第 02 篇 §9.13 开放格式；services/matter-archive.ts）：含案卷原文，只由事项负责人发起并记审计
    "matters.archive": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterOwner(db, matter.matter_id, id, "导出结案归档需要事项负责人角色");
      assertNotRevokedForExport("导出归档");
      const out = buildMatterArchive(
        {
          db,
          blobs,
          tokens: tokens ?? null,
          deviceId: keyctx.device.deviceId,
          signer: keyctx.device.signer,
          deviceCert: keyctx.device.cert,
          firmRootPublicKeyPem: keyctx.firm.rootPublicKeyPem,
          nameOf: (u) => personNameOf(u, id.tenantId),
        },
        matter.matter_id,
        { by: id.userId },
      );
      // 桌面客户端：内核直接写到律师在系统对话框里选定的位置（不经渲染进程与浏览器下载；Y5 P1-4）
      // 写成功之后才记“已导出归档”（复核 R15A-06：离所交接清单按这条审计判定，写失败不能显示成已导出）
      const saved = p?.save_path ? writeExportFile(String(p.save_path), out.zip, config.workspaceDir) : null;
      audit(db, id, "matter.archive_exported", "matter", matter.matter_id, sha256Hex(out.zip), keyctx);
      return {
        filename: saved?.name ?? out.filename,
        ...(saved ? { saved: true } : { data_base64: out.zip.toString("base64") }),
        bytes: out.zip.length,
        sha256: sha256Hex(out.zip),
        counts: out.manifest.counts,
        missing: out.manifest.missing,
      };
    },

    "matters.deletion_receipt": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const r = receiptView(matter.matter_id);
      if (!r) throw notFound("删除回执");
      return r;
    },

    "matters.consent_notice": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      // 写入告知函成果：须有写权限，结案事项只读（复核 C-B12）
      requireMatterWriter(db, matter.matter_id, id);
      const client = matter.client_name ?? "（当事人）";
      const report = docxRenderReport(blobs, {
        title: "关于使用人工智能辅助工具处理委托事项的告知函",
        sections: [
          {
            heading: "一、拟使用的工具与处理方式",
            paragraphs: [
              `尊敬的 ${client}：`,
              `就「${matter.title}」事项，本所拟使用 Kimi Work 法律行业发行版（人工智能辅助工具）协助处理相关材料。`,
              "案卷默认在本所律师的电脑上处理和保存。调用模型时，模型会收到任务涉及的文档内容，其中证件号、账号、手机号、住址和自然人姓名在发送前替换为代号，机构名称保留（可应您要求对本事项开启全部化名）；请求经中软国际法律模型网关转至 Kimi 大模型（月之暗面），网关不落盘，上游留存以企业协议为准。",
              "联网检索默认只发出令牌化并去除已知当事人名称的查询；含当事人名称的查询须经办律师逐条确认，确认后可按原文发出（保留机构当事人名称；已识别的自然人姓名与证件、账号不发出）。识别可能遗漏，每一次出站均有记录可查。",
            ],
          },
          {
            heading: "二、处理者、数据去向与您的选择",
            paragraphs: [
              "受托与转委托：中软国际作为受托方处理推理与检索的过境数据，Kimi 大模型由月之暗面提供（转委托）；次处理者清单可应您要求提供。",
              "每一次向外发送均有逐条记录（数据去向卡），本所可应您要求出示。",
              "如事项涉及敏感个人信息（如医疗健康、金融账户、行踪轨迹、未满十四周岁未成年人的信息），本所将在处理前另行取得您的单独同意，并对该事项启用全部化名与逐条确认的检索。",
              "您可以拒绝云端处理或拒绝使用人工智能：本所将仅使用本机能力（整理、比对、脱敏、法条核验、文书生成）或（如已部署）本所私有模型处理您的事项，可能带来质量与时效差异，本所将如实说明。",
            ],
          },
          {
            heading: "三、回执",
            paragraphs: [
              "请勾选并签署：□ 同意按上述方式处理；□ 同意，但要求全部化名（机构名称同样替换为代号）；□ 拒绝云端处理（仅本机能力或本所私有模型）；□ 不同意使用人工智能处理本事项。",
              "签署人：＿＿＿＿＿＿＿＿　日期：＿＿＿＿年＿＿月＿＿日",
              "（本函由系统按模板生成，发出前须经经办律师复核；模板版本 consent-notice-v9.2，批量告知与回执管理在 G1 管理控制台提供）",
            ],
          },
        ],
      }, matter.matter_id);
      const artifactId = newId("artifactVersion");
      const v = db.get<{ next: number }>(
        `SELECT COALESCE(MAX(version), 0) + 1 AS next FROM artifact_versions WHERE matter_id = ? AND kind = 'consent_notice' AND audience = 'internal'`,
        [matter.matter_id],
      )!;
      db.run(
        `INSERT INTO artifact_versions
          (artifact_version_id, tenant_id, matter_id, run_id, kind, version, baseline_id, audience, status,
           filename, sha256, storage_uri, open_items, manifest, created_by)
         VALUES (?,?,?,NULL,'consent_notice',?,NULL,'internal','draft',?,?,?,?,?,?)`,
        [
          artifactId,
          id.tenantId,
          matter.matter_id,
          v.next,
          `当事人告知函-${matter.title.slice(0, 20)}-v${v.next}.docx`,
          report.sha256,
          report.storage_uri,
          "[]",
          JSON.stringify({ template: "consent-notice-v9.2", note: "模板生成，发出前须律师复核；回执取得后请在事项头更新四项依据" }),
          id.userId,
        ],
      );
      audit(db, id, "matter.consent_notice", "matter", matter.matter_id, report.sha256, keyctx);
      return { artifact_version_id: artifactId, filename: `当事人告知函-${matter.title.slice(0, 20)}-v${v.next}.docx`, sha256: report.sha256, note: "告知函已生成（草稿）；回执取得后请在事项头的四项依据中更新（客户已同意的，将“委托/保密授权”与“转委托与次处理者”改为已确认）" };
    },

    // ─── 任务（§15.2 runs.estimate/start/events/cancel：先预估、后确认；同键同内容返回原任务） ───
    // ─── 第 66 批（V40）：云端模型目录——首页（任务）与问答的模型选择器共用 ───
    // 返回该入口可选的模型（含不可用的，标原因与中文说明）、缺省、律师本人记住的选择（不可用时回落缺省并在 selected_unavailable 说明）。
    // refresh:true 先向云端取一次（至多 5 秒一次；取不到用上一版）。不含上游型号、地址与密钥（目录本身就没有）。
    "models.list": async (p, id) => {
      const scope = scopeOf(p?.scope);
      if (p?.refresh === true) await catalog.refresh("manual", { minIntervalMs: 5_000 });
      const st = catalog.state();
      const def = scope === "qa" ? (deps.qa?.modelChoices().find((c) => c.default)?.alias ?? catalog.defaultFor("qa")) : catalog.defaultFor("task");
      const models = catalog.list(scope).map((m) => ({ id: m.id, label: m.label, description: m.description, sort: m.sort, thinking: m.thinking, efforts: m.efforts, capabilities: m.capabilities, scopes: m.scopes, max_context: m.max_context, default: m.id === def, available: m.available, reason: m.available ? null : (m.reason ?? (catalog.check(m.id, scope) as { reason?: string }).reason ?? null), reason_text: m.reason_text }));
      const saved = selectedModelOf(db, id.tenantId, id.userId, scope);
      const savedView = saved ? models.find((m) => m.id === saved) : undefined;
      // 第 75 批（复评 #17）：还没核对过目录时，律师记住的模型照样显示为选中（不说“已改用缺省”——这时哪个都还不能发送）
      const selected = savedView?.available || (st.unverified && savedView) ? saved! : def;
      // 第 75 批（V49，A1）：目录没有更新成功时如实给出原因与现在显示的是哪天的版本（界面写在选择器里并给“重试”）；
      // 这台电脑要重新验证时原因按账号状态写（重试没用）。不改变列表内容：不写死、不补任何模型
      // 这台电脑要重新验证时，即使这一刻没有再去取（5 秒节流内），目录也一定取不到——同样如实给出
      const reverify = deps.controlPlane && deps.account?.problem?.() === "device_reverify_required";
      // 第 75 批（复评 #17）：从没取到过本所的目录（还在取、或还没去取）时同样如实给出——列出的内置两项只是占位，取到之前不能发送
      const cpb = catalog.problem() ?? (reverify ? { code: "device_reverify_required", at: new Date().toISOString(), cached_at: st.fetched_at } : st.unverified ? { code: "catalog_unverified", at: new Date().toISOString(), cached_at: null } : null);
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
        ...(saved && !savedView?.available && !st.unverified ? { selected_unavailable: { id: saved, label: modelLabel(saved), reason: savedView?.reason ?? "unknown", reason_text: savedView?.reason_text ?? catalogReasonText("unknown", scope) } } : {}),
        models,
      };
    },
    // 记住律师在某入口的选择（本机、按本人）；只收该入口当前可选的模型
    "models.select": (p, id) => {
      const scope = scopeOf(p?.scope);
      const mid = typeof p?.id === "string" ? p.id : "";
      const c = catalog.check(mid, scope);
      if (!c.ok) throw validation(`不能选这个模型：${c.message}`, { field: "id", reason: c.reason });
      saveModelPref(db, id.tenantId, id.userId, scope, mid);
      return { ok: true, scope, selected: mid, label: c.model.label };
    },

    "runs.estimate": (p, id) => {
      const matterId = String(p?.matter_id ?? "");
      const matter = requireMatterAccess(db, matterId, id);
      requireMatterWriter(db, matter.matter_id, id, { action: "add" });
      if (!SCENARIOS.has(p?.scenario)) throw validation(`scenario 须为 ${[...SCENARIOS].join(" / ")}`);
      const docIds: string[] = p?.document_version_ids ?? [];
      let pages = 0;
      for (const docId of docIds) {
        const q = db.get<{ quarantined_at: string | null; quarantine_reason: string | null }>(`SELECT quarantined_at, quarantine_reason FROM document_versions WHERE document_version_id = ?`, [docId]);
        if (q?.quarantined_at) throw new DomainError("conflict", quarantineText(q.quarantine_reason).estimate, 409, { document_version_id: docId, reason: q.quarantine_reason ?? "state_secret_marking" });
        const r = db.get<{ page_count: number | null }>(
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
      const exitMode = deps.governance?.exitMode() ?? null;
      const blockReason = modelBlockReason(matter);
      const busy = p.scenario === "a1.agent_task" ? liveAgentRunOf(db, matterId, keyctx.device.deviceId) : null;
      // 第 46 批（主文 §5-1）：要重新登录、客户端过旧、额度暂停时不排队，直接说原因与办法（只看缓存的用量视图；过时则后台刷新、不拦）
      const viaGateway = usesModel && matter.model_endpoint === "standard";
      if (viaGateway) deps.controlPlane?.refreshQuotaIfStale(QUOTA_VIEW_MAX_AGE_MS / 2);
      const launchHint = exitMode || blockReason ? null : launchHintOf(viaGateway);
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
      if (usesModel && !exitMode && !blockReason && tokens && level !== "L3b") {
        sendSummary = summarizeSend(db, tokens, matterId, docIds, String(p?.goal ?? ""), level === "L3a" || matter.full_pseudonym === 1, { fullScan: level === "L3a", extraTexts: [String(matter.stance ?? ""), String(matter.jurisdiction ?? "")] }).summary;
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
              ...(matter.collab_scope === CollabScope.team ? dataFlowsOf(matterId, matter.collab_scope).filter((f) => f.when === "on_team_share").map((f) => ({ label: f.label, text: f.text })) : []),
              { label: "记录", text: "每一次发送都记在本任务的“数据去向”里" },
            ];
      const dataWhere = {
        model_endpoint: matter.model_endpoint,
        consent_status: matter.consent_status,
        // 第 73 批（P2-3）：事项的数据去向（只有我：案卷只存这台电脑；团队共享：同事电脑、中软加密副本）——授权卡“系统另外做到 / 去向”按它写
        collab_scope: matter.collab_scope,
        data_flows: dataFlowsOf(matterId, matter.collab_scope),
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
        block_kind: exitMode ? "exit_mode" : launchHint ? (launchHint.kind === "quota" ? "quota" : "account") : busy ? "busy" : usesModel && !!blockReason && p.scenario === "a1.agent_task" ? modelBlockKind(matter) : suspectsBlock ? "suspects" : null,
        // 第 51 批（D-216）：阻断是因为 AI 次处理者清单已更新（按旧清单记录的授权须重新确认）——界面据此提示“按新清单重新记录”
        ...(!exitMode && !busy && usesModel && p.scenario === "a1.agent_task" && (blockReason === NOTICE_RECONFIRM_REASON || blockReason === NEEDS_REF_REASON) ? { reconfirm: true, ...(blockReason === NEEDS_REF_REASON ? { needs_ref: true } : {}) } : {}),
        ...(launchHint ? { start_hint: launchHint } : {}),
        ...(viaGateway || usesModel ? { ai_block: aiBlockFor(matterId) } : {}),
        ...(busy ? { busy_run_id: busy.run_id } : {}),
        // 第 78 批：清单旧、可用专业数据库时给一句可选的“按新清单重新记录”（不拦开始；闸门照旧拒绝外部检索）
        ...(!exitMode && !busy && usesModel && !blockReason && p.scenario === "a1.agent_task" && externalNoticeHint({ basisComplete: basisCompleteOf(matter), level, noticeVersion: matter.basis_notice_version, databases: (deps.prodb?.()?.connectedSources().length ?? 0) + researchSourcesOf(deps.controlPlane?.cachedQuota()?.view) }) ? { external_notice: EXTERNAL_NOTICE_HINT } : {}),
        caps: { per_request_chars: 200_000, per_task_chars: 1_000_000 },
      };
      // 第 46 批（主文 §5-4）：不再出由点数表折算的百分比；按实际用量计入本月额度，能读到（不过时的）用量视图时补“本月已用 x%”
      const qv = deps.controlPlane?.cachedQuota() ?? null;
      const fresh = qv && Date.now() - qv.at <= QUOTA_VIEW_MAX_AGE_MS ? qv.view : null;
      return { estimate_id: estimateId, ...est, points_display: estimateDisplay(!!est.local || !usesModel, fresh && viaGateway ? fresh.firm.used_ratio : null, fresh?.period.kind === "week" ? "本周" : "本月"), data_where: dataWhere };
    },

    "runs.start": async (p, id) => {
      const matterId = String(p?.matter_id ?? "");
      const matter = requireMatterAccess(db, matterId, id);
      requireMatterWriter(db, matter.matter_id, id, { action: "add" });
      // 退出模式（第 02 篇 §10：许可到期或未取得、本设备被吊销）：阅读与导出照常，新任务不可用
      const exitMode = deps.governance?.exitMode();
      if (exitMode) throw new DomainError("exit_mode", exitMode.message, 403);
      if (!p?.estimate_id) throw validation("需要 estimate_id");
      // 第 46 批（主文 §5-1）：要重新登录、客户端过旧、额度暂停 → 不排队，原因与办法放在 detail.start_hint（界面显示为可操作的提示）
      {
        const sc = estimates.get(String(p.estimate_id))?.scenario ?? "";
        const hint = launchHintOf((sc === "s1.contract_review" || sc === "a1.agent_task") && matter.model_endpoint === "standard" && modelBlockReason(matter) === null);
        if (hint) throw new DomainError("conflict", hint.message, 409, { reason: hint.code, start_hint: hint });
      }
      // 网关二次检查需要该事项的匿名摘要（阶段 6）：发起前尽量送达（短超时；失败不阻断——摘要尚未到达的事项网关按请求头检查，D-34）
      if (deps.controlPlane) await deps.controlPlane.ensureSummary(matterId).catch(() => false);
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
      const existing = db.get(`SELECT run_id, status, input_snapshot FROM runs WHERE tenant_id = ? AND idempotency_key = ?`, [id.tenantId, String(p.idempotency_key)]);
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
        const pol = deps.matterPolicy?.(matterId);
        const mode = p?.mode ?? "default";
        if (!["chat", "manual", "default", "auto"].includes(mode)) throw validation("mode 须为 chat / manual / default / auto");
        if (pol && MODE_RANK[mode]! > MODE_RANK[pol.maxMode]!) throw validation(`该档位超出律所或事项策略的上限（最高：${pol.maxMode}）`);
        const pre = Array.isArray(p?.preauthorizations) ? p.preauthorizations.map(String) : [];
        if (pre.length > 0 && mode !== "auto") throw validation("只有“自动”档可以在开始时预授权");
        if (pol && pre.some((x: string) => !pol.allowedPreauthorizations.includes(x as never))) throw validation("预授权超出事项策略允许的范围");
        runOptions = { mode, plan_first: mode === "chat" ? false : p?.plan_first !== false, preauthorized: pre };
      }

      // V55 §4.1：唯一的档位是“快一点”（降推理强度、写短些）；不给就是缺省
      if (p?.pace !== undefined && p?.pace !== null && p.pace !== "fast") throw validation("pace 只能是 fast");
      const pace = p?.pace === "fast" && est.scenario === "a1.agent_task" ? "fast" : null;
      // V55 恢复第 3、9 项：律师说话时正在看的那一项；目标篇幅（追问没另定就沿用上一轮的）
      const viewing = est.scenario === "a1.agent_task" ? viewingOf(askDeps(), matterId, p?.viewing, id) : null;
      let lengthTarget = est.scenario === "a1.agent_task" ? lengthTargetOf(p?.length_target) : null;
      // 任务名（第 26 批）：律师点的场景卡名，列表与执行页用它当标题，不再拿拼好的任务说明（“请审查这份买卖合同，我方立场以事项为准；”）当标题。
      // 只存本机快照、不进提示词；固定文字，不含案情
      const title = typeof p?.title === "string" ? p.title.replace(/\s+/g, " ").trim().slice(0, 40) : "";
      // 方法模板（首页业务场景卡；UIUX P0-2 / Demo 融合 §4）：只接受已验签安装的模板，Agent 按模板执行
      let skill: string | undefined;
      if (p && !p.skill && p.method_id) p.skill = learned.hooks.baseOf(id, String(p.method_id)) ?? undefined;
      if (p?.skill !== undefined && p?.skill !== null && p?.skill !== "") {
        if (est.scenario !== "a1.agent_task") throw validation("方法模板只用于 Agent 任务");
        const installed = deps.skills?.ok ? deps.skills.skills.map((x) => x.id) : [];
        if (typeof p.skill !== "string" || !installed.includes(p.skill)) throw validation("方法模板不存在或未安装（请在“方法与模板”页查看可用模板）");
        skill = p.skill;
      }
      // 场景卡指定的主交付物（第 29 批）：同一方法的不同卡交付不同（尽调“清单”与“发现与报告”），须是方法前言 outputs 里的一项
      let primaryOutput: string | undefined;
      if (p?.primary_output !== undefined && p?.primary_output !== null && p?.primary_output !== "") {
        if (!skill) throw validation("主交付物只能和方法模板一起指定");
        const outs = deps.skills?.ok ? (deps.skills.skills.find((x) => x.id === skill)?.outputs ?? []) : [];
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
      if (skill === "review-rules-draft") assertNotSample(db, matter.matter_id, "从范本整理审查要点");
      // 本事项的审查要点（v9.4 第 22 批，C1 #21）：审合同、回稿重审、起草合同的任务缺省按在用的那一版（快照，之后改要点不影响本任务）；
      // review_rules:false 为本次不用。我的写作偏好（C1 #29）：Agent 任务都带上（快照）
      if (p?.review_rules !== undefined && p?.review_rules !== null && typeof p.review_rules !== "boolean") throw validation("review_rules 须为 true / false");
      // 追问在原会话上继续，模型已看过原任务的要点：一律沿用原任务的快照，不能另选（复核 Q4-08）
      if (typeof p?.followup_of === "string" && p.followup_of && p?.review_rules !== undefined && p?.review_rules !== null) throw validation("追问沿用原任务的审查要点，不能另选；要换要点请重新发起任务");
      // 按复核意见修改（偏离 D-223）：律师在任务页勾选复核意见后发起的追问，这一轮不再独立复核、不再自动修改；只能随追问使用
      if (p?.review_apply !== undefined && p?.review_apply !== null && typeof p.review_apply !== "boolean") throw validation("review_apply 须为 true / false");
      if (p?.review_apply === true && !(typeof p?.followup_of === "string" && p.followup_of)) throw validation("按复核意见修改只能在已完成的任务上以追问发起");
      const rulesActive = skill && RULES_SKILLS.includes(skill) && p?.review_rules !== false ? activeRules(db, matter.matter_id) : null;
      if (p?.review_rules === true && !rulesActive) throw validation(skill && RULES_SKILLS.includes(skill) ? "这个事项还没有在用的审查要点" : "这个方法不按审查要点审");
      let rulesSnap: RulesSnapshot | null = rulesActive ? snapshotOf(rulesActive) : null;
      const prefsNow = est.scenario === "a1.agent_task" ? getWritingPrefs(db, id.tenantId, id.userId) : null;
      const prefsSnap = prefsNow && hasPrefs(prefsNow) ? prefsNow : null;
      if (isLibrary({ db }, matterId)) throw validation("这是知识库，不是案件：请回到具体事项里发起任务");

      // 追问（集成核查 P1-1）：在本事项、本人发起、已完成的上一次 Agent 运行的会话上继续
      let followup: { followup_of: string; continue_session_id: string; followup_added_document_version_ids?: string[]; resume?: true } | undefined;
      let followupModeRaised: string | null = null;
      if (typeof p?.followup_of === "string" && p.followup_of) {
        if (est.scenario !== "a1.agent_task") throw validation("只有 Agent 任务可以追问");
        const prev = db.get<{ run_id: string; matter_id: string; scenario: string; status: string; created_by: string; input_snapshot: string | null }>(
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
        ownRun(prev, id);
        const started = db.all<{ payload: string }>(`SELECT payload FROM run_events WHERE run_id = ? AND type = 'agent.started' ORDER BY event_id DESC LIMIT 1`, [prev.run_id])[0];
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
          if (typeof ps?.skill === "string" && deps.skills?.ok && deps.skills.skills.some((x) => x.id === ps.skill)) {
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
          const pol = deps.matterPolicy?.(matterId);
          const inherited = pol && MODE_RANK[prevMode]! > MODE_RANK[pol.maxMode]! ? pol.maxMode : prevMode;
          runOptions = { mode: inherited, plan_first: false, preauthorized: [] };
        } else if (MODE_RANK[String(p.mode)]! > MODE_RANK[prevMode]!) {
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
        if (catalog.unverified()) await catalog.ensureVerified("start_unverified");
        const taskDefault = catalog.defaultFor("task");
        let chosen: string;
        if (followup) {
          const prevModel = db.get<{ model: string | null }>(`SELECT model FROM runs WHERE run_id = ?`, [followup.followup_of])?.model || "legal/k3";
          if (askedModel && askedModel !== prevModel) throw validation(`追问在原对话上继续，沿用上一轮的模型（${modelLabel(prevModel)}），不能中途换；要换模型请重新发起任务`, { field: "model", previous_model: prevModel });
          chosen = prevModel;
        } else {
          const saved = askedModel ? null : selectedModelOf(db, id.tenantId, id.userId, "task");
          chosen = askedModel ?? (saved && catalog.check(saved, "task").ok ? saved : taskDefault);
        }
        runModel = chosen;
        const c = catalog.check(chosen, "task");
        if (!c.ok && c.reason === "unverified") {
          const pb = catalog.problem();
          throw validation(catalogProblemText(pb?.code ?? "catalog_unverified", null, { unverified: true }), { field: "model", reason: "unverified", model: chosen, model_unavailable: true, catalog_unverified: true });
        }
        if (!c.ok) {
          void catalog.refresh("start_rejected", { minIntervalMs: 30_000 });
          throw validation(
            followup
              ? `上一轮用的模型（${modelLabel(chosen)}）现在不能用：${c.message}。追问须沿用同一模型：请重新发起任务并选别的模型`
              : `所选模型（${modelLabel(chosen)}）不能用于这次任务：${c.message}。${chosen === taskDefault ? "请稍后再试或联系律所管理员" : `请换成${modelLabel(taskDefault)}`}`,
            { field: "model", reason: c.reason, model: chosen, model_unavailable: true, default_model: taskDefault },
          );
        }
        if (matter.model_endpoint !== "standard" && !BUILTIN_MODEL_IDS.includes(chosen)) {
          throw validation(`${catalogReasonText("byok_builtin_only", "task")}：所选模型（${modelLabel(chosen)}）只在中软标准端点可用，请换成 K3`, { field: "model", reason: "byok_builtin_only", model: chosen });
        }
      }

      // 开放任务离不开模型：发起时按当前事项状态再核一次（复核 C-B13：估价之后依据可能变了，界面的禁用也可能被绕过）。
      // 放在请求参数校验（档位、预授权、模板、追问）之后：参数错先报参数错
      if (est.scenario === "a1.agent_task") {
        const br = modelBlockReason(matter);
        if (br) throw validation(`${br}。开放任务离不开模型：补齐后才能发起`, { start_blocked: true, block_kind: modelBlockKind(matter), ...(br === NOTICE_RECONFIRM_REASON || br === NEEDS_REF_REASON ? { reconfirm: true, ...(br === NEEDS_REF_REASON ? { needs_ref: true } : {}) } : {}) });
      }
      // 同一事项同时只运行一个 Agent 任务（宿主按事项划定执行域取消与路由，审查 S3-16）：发起前如实拒绝，不受理后再失败。
      // 放在幂等重放与参数、追问条件校验之后：更具体的原因先报
      // L3a 事项：疑似未替换的姓名核对完才能发起（估价之后材料或名单可能变了，界面的禁用也可能被绕过）
      if ((est.scenario === "a1.agent_task" || est.scenario === "s1.contract_review") && tokens && dataLevelOf(matter.confidentiality, matter.consent_status) === "L3a") {
        // 方法参数也会发给模型（v9.4 复核 Q1-08）：一并核对，不假设前端已把它们拼进任务说明
        const s = summarizeSend(db, tokens, matterId, (est.input.document_version_ids as string[] | undefined) ?? [], String(p?.goal ?? est.input.goal ?? ""), true, { fullScan: true, extraTexts: [String(matter.stance ?? ""), String(matter.jurisdiction ?? ""), ...Object.values(skillArgs ?? {})] }).summary;
        if (s.suspects.unreviewed > 0) throw validation(`这是敏感事项：还有 ${s.suspects.unreviewed} 处像姓名的文字没有核对，核对完才能开始`, { start_blocked: true, block_kind: "suspects" });
      }
      if (est.scenario === "a1.agent_task") {
        const busy = liveAgentRunOf(db, matterId, keyctx.device.deviceId);
        if (busy) throw new DomainError("conflict", `这个事项里还有一个任务在进行${busy.goal ? `（“${busy.goal}”）` : ""}。请等它完成，或在它的执行页取消后再开始`, 409, { run_id: busy.run_id });
      }

      // V55 B3/C3：这次用哪些写法、要点、本案指示与哪个自己的方法。追问沿用上一轮的（引擎已有上下文），只带上一轮之后新定的本案指示
      const learnedSnap = est.scenario !== "a1.agent_task" ? null : learnedForRun(p, id, matter, skill ?? null, followup?.followup_of ?? null);

      const runId = newId("run");
      // 第 75 批（V49）：任务行与使用统计 task.started 同一事务（示例事项、幂等键 sample- 开头的不记；节点设备上下文为空不记）
      db.tx(() => {
        db.run(
          `INSERT INTO runs (run_id, tenant_id, matter_id, scenario, workflow_version, status, idempotency_key,
                             input_snapshot, budget_points, points_reserved, estimate_id, created_by, model)
           VALUES (?,?,?,?,'v5.0.0-g0','queued',?,?,?,?,?,?,?)`,
          [
            runId,
            id.tenantId,
            matterId,
            est.scenario,
            String(p.idempotency_key),
            JSON.stringify({ ...est.input, estimate_id: est.estimate_id, goal: p?.goal, ...(title ? { title } : {}), topic_hint: p?.topic_hint ?? est.input.topic_hint, ...(runOptions ? { run_options: runOptions } : {}), ...(pace ? { pace } : {}), ...(viewing ? { viewing } : {}), ...(lengthTarget ? { length_target: lengthTarget } : {}), ...(skill ? { skill, ...skillSnapshot(deps.skills, skill, primaryOutput) } : {}), ...(skillArgs ? { skill_args: skillArgs } : {}), ...(rulesSnap ? { review_rules: rulesSnap } : {}), ...(prefsSnap ? { writing_prefs: prefsSnap } : {}), ...(learnedSnap ? { learned: learnedSnap } : {}), ...(followup ?? {}), ...(followup && p?.review_apply === true ? { review_apply: true } : {}) }),
            Math.min(est.points, budgetCap),
            Math.min(est.points, budgetCap),
            est.estimate_id,
            id.userId,
            runModel,
          ],
        );
        noteTaskStarted(db, deps.activity, runId);
        if (learnedSnap) learned.hooks.onStarted(id, runId, matterId, learnedSnap);
      });
      queue.enqueue(runId);
      if (followupModeRaised) audit(db, id, "run.followup_mode_raised", "run", runId, sha256Hex(followupModeRaised), keyctx);
      return { run_id: runId, status: "queued", points_reserved: Math.min(est.points, budgetCap), ...(runModel ? { model: runModel, model_label: modelLabel(runModel) } : {}) };
    },

    "runs.get": (p, id) => {
      const run = requireRunAccess(db, String(p?.run_id ?? ""), id);
      const artifacts = db
        .all<Record<string, unknown>>(
          `SELECT artifact_version_id, kind, version, audience, status, filename, sha256, created_at, storage_uri, lineage
             FROM artifact_versions WHERE run_id = ? ORDER BY created_at`,
          [run.run_id],
        )
        .map(({ storage_uri, ...r }) => ({ ...r, title: artifactTitle(String(r.artifact_version_id), String(r.filename), String(storage_uri)), ...artifactLength(pageDeps(id), String(r.artifact_version_id)) }));
      const artifactsOut = withFileVersions(db, run.matter_id, artifacts as any[]).map(({ lineage: _l, ...r }) => r);
      // 在途出站（闸门已预写、尚未补全的去向记录）：执行位置徽标据此显示“模型推理中/联网检索中”，不靠推断（复核 S5-A04）
      const open = db.all<{ destination_kind: string; n: number }>(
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
          ? db.all(`SELECT tool_operation_id, tool, operation, status, created_at FROM tool_operations WHERE run_id = ? AND status IN ('pending','unknown') ORDER BY created_at`, [run.run_id])
          : [];
      // 排队原因（V18 第 43 批）：排队中的任务如果是被“等你确认或回答”的任务占住了名额，界面要明说，不能只写“排队中”
      // ——助手会话在等律师期间仍开着、占着内存名额，律师回应之前后面的 AI 任务开始不了。只给数量，不含其他任务的内容
      const waiting_ahead =
        run.status === "queued"
          ? (db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE tenant_id = ? AND status IN ('waiting_approval','waiting_input') AND run_id <> ?`, [run.tenant_id, run.run_id])?.n ?? 0)
          : 0;
      // is_mine：追问只对发起人显示（复核 B3-B13；内核同样只接受发起人追问）
      // 第 66 批：这次任务用的模型（runs.model；旧任务为空）与显示名，执行页可显示“由 K3 完成”
      // 第 74 批 FX4：同事电脑上发起的任务（只读：界面收起取消、重新运行、回答、批准、对账、追问，写明在谁的电脑上）
      const foreign = !runIsLocal(db, run.run_id, keyctx.device.deviceId);
      const foreignOut = foreign ? { foreign: true, by_name: run.created_by === id.userId ? null : personNameOf(run.created_by, id.tenantId), on_my_other_device: run.created_by === id.userId } : { foreign: false };
      const refund = refundOf(db, id.tenantId, run.run_id, runAttemptNo(db, run.run_id));
      return { run: { ...runOut(run), ...foreignOut, ...(refund ? { refund } : {}), is_mine: run.created_by === id.userId, usage_display: chargedDisplay(Number(run.points_charged) || 0, Number(run.budget_points) || 0), model: run.model ?? null, model_label: run.model ? modelLabel(String(run.model)) : null }, artifacts: artifactsOut, inflight, unresolved_operations, waiting_ahead };
    },

    "runs.events": (p, id) => {
      const run = requireRunAccess(db, String(p?.run_id ?? ""), id);
      const cursor = Number(p?.cursor ?? 0);
      const limit = Math.min(Number(p?.limit ?? 100), 500);
      // 第 74 批 FX4：同事电脑上发起的任务，过程以发起电脑写的事件为准——这台电脑自己写进去的（修前误执行留下的，本机账本有签名见证）不显示
      const foreign = !runIsLocal(db, run.run_id, keyctx.device.deviceId);
      const rows = db.all(
        `SELECT event_id, seq, type, payload, created_at FROM run_events re
          WHERE run_id = ? AND event_id > ?${foreign ? ` AND NOT EXISTS (SELECT 1 FROM signed_events s WHERE s.kind = 'run_event' AND s.ref_id = CAST(re.event_id AS TEXT))` : ""} ORDER BY event_id LIMIT ?`,
        [run.run_id, Number.isFinite(cursor) ? cursor : 0, limit],
      );
      // 说理参考的正文只在本机的表里（材料移除后就没有了），读的时候带上
      const events = rows.map((e: any) => ({ ...e, payload: { ...parseJson(e.payload, {}), ...(e.type === BRIEF_EVENT ? { text: briefText(db, run.run_id) } : {}) } }));
      const nextCursor = events.length > 0 ? (events.at(-1) as any).event_id : cursor;
      return { events, next_cursor: nextCursor, run_status: run.status };
    },

    /**
     * 转到所内节点执行（§5.1：律师电脑离线时由节点继续执行已转交的任务；仅限已授权事项）。
     * 入队即校验（硬门禁第一处）：node_allowed=1 且非 strict——未授权/strict/伦理墙事项零字节到节点。
     */
    "runs.node_enqueue": (p, id) => {
      assertNotExitMode("转交节点");
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id, { action: "add" });
      const scenario = String(p?.scenario ?? "");
      if (!SCENARIOS.has(scenario)) throw validation(`scenario 须为 ${[...SCENARIOS].join(" / ")}`);
      if (dataLevelOf(matter.confidentiality, matter.consent_status) === "L3b") throw forbidden("当事人限制（L3b）的事项不得转交节点（只在成员电脑上运行）");
      if (matter.node_allowed !== 1) throw forbidden("该事项未授权节点执行：请先由事项负责人 matters.node_authorize");
      const idem = String(p?.idempotency_key ?? "");
      assertIdempotencyKey(idem);
      // 幂等：task_id 由 (tenant, idempotency_key) 确定性派生——同键同内容返回原任务
      const taskId = `nt_${sha256Hex(`${id.tenantId}|${idem}`).slice(0, 24)}`;
      const existing = db.get<any>(`SELECT task_id, status FROM node_tasks WHERE task_id = ? AND tenant_id = ?`, [taskId, id.tenantId]);
      if (existing) return { task_id: existing.task_id, status: existing.status, idempotent_replay: true };
      const input = { scenario, ...(p?.input ?? {}) };
      // 第 75 批（V49）：节点上代跑的任务由发起成员的电脑在入队时记 task.started（节点设备自己不记），与登记同一事务
      db.tx(() => {
        db.run(`INSERT INTO node_tasks (task_id, tenant_id, matter_id, scenario, input_json, status, created_by) VALUES (?,?,?,?,?,'queued',?)`, [
          taskId,
          id.tenantId,
          matter.matter_id,
          scenario,
          JSON.stringify(input),
          id.userId,
        ]);
        noteNodeTaskStarted(db, deps.activity, taskId, matter.matter_id, id.userId, idem);
      });
      audit(db, id, "run.node_enqueue", "matter", matter.matter_id, scenario, keyctx);
      // 同步收敛窗口收窄：配置了共享目录时内联导出一次（幂等；失败不阻断转交）
      let inlineExported = false;
      if (config.syncShareDir) {
        try {
          syncExport(syncDepsOf(id), { shareDir: config.syncShareDir, matterId: matter.matter_id });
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
      if (matterId) requireMatterAccess(db, matterId, id);
      // 执行状态经 runs 行收敛：节点侧 start 的 idempotency_key 形如 node-task-<task_id>-att<N>
      // （node_tasks 登记行插入同步不回写 run_id——任务级状态双向收敛在 G1）
      const sql = `SELECT nt.task_id, nt.matter_id, nt.scenario, nt.status, nt.run_id, nt.error, nt.attempt_count, nt.created_at, nt.started_at, nt.ended_at,
                          r.run_id AS exec_run_id, r.status AS run_status
                     FROM node_tasks nt
                     LEFT JOIN runs r ON r.idempotency_key LIKE 'node-task-' || nt.task_id || '-att%'
                    ORDER BY nt.created_at DESC`;
      const rows = matterId
        ? db.all(
            `SELECT nt.task_id, nt.matter_id, nt.scenario, nt.status, nt.run_id, nt.error, nt.attempt_count, nt.created_at, nt.started_at, nt.ended_at,
                    r.run_id AS exec_run_id, r.status AS run_status
               FROM node_tasks nt
               LEFT JOIN runs r ON r.idempotency_key LIKE 'node-task-' || nt.task_id || '-att%'
              WHERE nt.matter_id = ? ORDER BY nt.created_at DESC LIMIT 100`,
            [matterId],
          )
        : db.all(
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
        const matter = requireMatterAccess(db, matterId, id);
        requireMatterWriter(db, matter.matter_id, id);
        requireMatterOwner(db, matter.matter_id, id);
        if (dataLevelOf(matter.confidentiality, matter.consent_status) === "L3b") throw forbidden("当事人限制（L3b）的事项不得配置节点定时任务");
        if (matter.node_allowed !== 1) throw forbidden("该事项未授权节点执行：定时与批量只限授权事项（§5.1）");
      }
      const interval = Number(p?.interval_seconds ?? p?.cron_expr ?? 86_400);
      if (!Number.isInteger(interval) || interval < 60) throw validation("interval_seconds 须为 ≥60 的整数（v0 以间隔秒替代 cron 表达式，cron 解析 G1）");
      const jobId = `job_${newId("run").slice(4)}`;
      db.run(`INSERT INTO scheduled_jobs (job_id, tenant_id, kind, matter_id, cron_expr, params_json, enabled, created_by) VALUES (?,?,?,?,?,?,1,?)`, [
        jobId,
        id.tenantId,
        kind,
        matterId,
        String(interval),
        JSON.stringify(p?.params ?? {}),
        id.userId,
      ]);
      audit(db, id, "job.create", matterId ? "matter" : "tenant", matterId ?? id.tenantId, kind, keyctx);
      return { job_id: jobId, kind, interval_seconds: interval, note: "已登记（由节点服务环按租约执行；产物为草稿事件/成果，IM 通知投递属阶段 6）" };
    },

    "jobs.list": (_p, id) => {
      const rows = db.all(`SELECT job_id, kind, matter_id, cron_expr, enabled, last_run_at, last_result, created_at FROM scheduled_jobs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`, [id.tenantId]);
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
      ownRun(requireRunAccess(db, runId, id), id);
      requireMatterWriter(db, db.get(`SELECT matter_id FROM runs WHERE run_id = ?`, [runId]).matter_id, id, { allowClosed: true });
      const opId = String(p?.tool_operation_id ?? "");
      const resolution = String(p?.resolution ?? "");
      if (resolution !== "applied" && resolution !== "not_applied") throw validation("resolution 须为 applied 或 not_applied");
      // 只在没有尝试执行时对账：执行中的 pending 可能是正在进行的合法调用，人工结论会与真实结果打架
      const before = (db.get(`SELECT status FROM runs WHERE run_id = ?`, [runId]) as any).status as string;
      if (before !== "reconciling" && !TERMINAL_RUN_STATUSES.includes(before as RunStatus)) {
        throw new DomainError("conflict", `任务当前为 ${before}，执行中不能人工对账（待其进入 reconciling 或终态）`, 409);
      }
      // 调用结论与任务迁移同一事务（reconciling → failed 用 CAS）
      return db.tx(() => {
        const op = db.get<{ status: string; tool: string }>(`SELECT status, tool FROM tool_operations WHERE tool_operation_id = ? AND run_id = ?`, [opId, runId]);
        if (!op) throw new DomainError("not_found", "工具调用记录不存在", 404);
        // 复审 R-07：执行尚未返回的调用不能人工对账（人工结论会与真实结果打架）
        if (isToolOperationInFlight(opId)) throw new DomainError("conflict", "该调用仍在执行中，待其返回或被中止后再对账", 409);
        if (op.status !== "pending" && op.status !== "unknown") throw new DomainError("conflict", `该调用状态为 ${op.status}，无需对账`, 409);
        db.run(`UPDATE tool_operations SET status = ?, completed_at = ? WHERE tool_operation_id = ? AND status IN ('pending','unknown')`, [
          resolution === "applied" ? "succeeded" : "failed",
          new Date().toISOString(),
          opId,
        ]);
        audit(db, id, "tool_operation.reconciled", "run", runId, `${op.tool}:${resolution}`, keyctx);
        const remaining = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM tool_operations WHERE run_id = ? AND status IN ('pending','unknown')`, [runId])!.n;
        let runStatus = (db.get(`SELECT status FROM runs WHERE run_id = ?`, [runId]) as any).status as string;
        if (remaining === 0 && runStatus === "reconciling") {
          const r = db.run(
            `UPDATE runs SET status = 'failed', status_version = status_version + 1, updated_at = ?, points_reserved = 0, terminal_reason = ? WHERE run_id = ? AND status = 'reconciling'`,
            [new Date().toISOString(), "人工对账完成：已生效的调用重试时按幂等键返回存档结果，不重复执行；可经 runs.retry 重新排队", runId],
          );
          if (r.changes > 0) {
            runStatus = "failed";
            // 第 75 批（V49）：对账迁出 reconciling 进入终态——使用统计 task.finished 与迁移同一事务
            noteTaskFinished(db, deps.activity, runId, "failed");
            markRunSourcesQuarantined(db, runId);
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
      assertNotExitMode("重新发起任务");
      const runId = String(p?.run_id ?? "");
      ownRun(requireRunAccess(db, runId, id), id);
      requireMatterWriter(db, db.get(`SELECT matter_id FROM runs WHERE run_id = ?`, [runId]).matter_id, id);
      const unresolved = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM tool_operations WHERE run_id = ? AND status IN ('pending','unknown')`, [runId])!.n;
      if (unresolved > 0) throw new DomainError("conflict", `仍有 ${unresolved} 个副作用调用结果不明，须先人工对账（runs.reconcile）`, 409);
      const expected = Number(p?.expected_version);
      if (!Number.isInteger(expected)) throw validation("需要 expected_version（乐观并发）");
      // 同一事项同时只运行一个 Agent 任务（复核 B4-B12）：重试与发起同一口径——事项里另有进行中的任务即如实拒绝并给出那个任务，
      // 不先改回排队、再在宿主失败
      const retried = db.get<{ matter_id: string; scenario: string }>(`SELECT matter_id, scenario FROM runs WHERE run_id = ?`, [runId]);
      if (retried?.scenario === "a1.agent_task") {
        const busy = liveAgentRunOf(db, retried.matter_id, keyctx.device.deviceId);
        if (busy && busy.run_id !== runId) {
          throw new DomainError("conflict", `这个事项里还有一个任务在进行${busy.goal ? `（“${busy.goal}”）` : ""}。请等它完成，或在它的执行页取消后再重新运行`, 409, { run_id: busy.run_id });
        }
      }
      const r = db.run(
        `UPDATE runs SET status = 'queued', status_version = status_version + 1, updated_at = ?, terminal_reason = NULL, points_reserved = budget_points WHERE run_id = ? AND status = 'failed' AND status_version = ?`,
        [new Date().toISOString(), runId, expected],
      );
      if (r.changes === 0) {
        const cur = db.get(`SELECT status, status_version FROM runs WHERE run_id = ?`, [runId]) as any;
        throw new DomainError("conflict", `只有失败的任务可以重试（当前 ${cur?.status} v${cur?.status_version}）`, 409);
      }
      audit(db, id, "run.retry", "run", runId, undefined, keyctx);
      queue.enqueue(runId);
      return { run_id: runId, status: "queued" };
    },

    "runs.cancel": (p, id) => {      const runId = String(p?.run_id ?? "");
      ownRun(requireRunAccess(db, runId, id), id);
      requireMatterWriter(db, db.get(`SELECT matter_id FROM runs WHERE run_id = ?`, [runId]).matter_id, id, { allowClosed: true });
      const expected = Number(p?.expected_version);
      if (!Number.isInteger(expected)) throw validation("需要 expected_version（乐观并发）");
      // 乐观并发：版本不符即拒绝，不静默覆盖（§4.4）
      // 第 75 批（V49）：取消生效时使用统计 task.finished（cancelled）与迁移同一事务
      const r = db.tx(() => {
        const u = db.run(
          `UPDATE runs SET status = 'cancelled', cancel_reason = ?, status_version = status_version + 1, updated_at = ?
            WHERE run_id = ? AND status_version = ? AND status NOT IN ('succeeded','partial','failed','cancelled','expired','timed_out','reconciling')`,
          [String(p?.reason ?? "用户取消"), new Date().toISOString(), runId, expected],
        );
        if (u.changes > 0) {
          noteTaskFinished(db, deps.activity, runId, "cancelled");
          // 第 76 批 R4-07：取消前已登记的成果，所用材料已被移除或隔离的补标待处置
          markRunSourcesQuarantined(db, runId);
        }
        return u;
      });
      if (r.changes === 0) {
        const cur = db.get(`SELECT status, status_version FROM runs WHERE run_id = ?`, [runId]) as any;
        if (cur?.status === "reconciling") {
          throw new DomainError("conflict", "任务在人工对账中：须先对结果不明的调用逐项确认（runs.reconcile），不能直接取消", 409);
        }
        throw new DomainError("conflict", `版本或状态已变化（当前 ${cur?.status} v${cur?.status_version}），请刷新后重试`, 409);
      }
      // 急停：立即撤销任务令牌（工具端点与模型代理即刻拒绝），Agent 宿主由协作式取消传播杀进程
      revokeRun?.(runId);
      return { run_id: runId, status: "cancelled", note: "已立即生效：任务令牌已撤销，工具端点与模型代理即刻拒绝；已发生的动作在事件中可见" };
    },

    // ─── 成果（§15.2 artifacts.revisions：冲突返回冲突状态，不静默覆盖） ───
    "artifacts.list": async (p, id) => {
      const matterId = String(p?.matter_id ?? "");
      requireMatterAccess(db, matterId, id);
      // 第 74 批（D-327）：团队共享事项的复核进度要写同事的真实姓名——名单先取一次（两分钟内取过的直接用，取不到用缓存）
      if (isTeamMatter(db, matterId)) await warmRoster(id);
      // 带上所属任务的场景、方法模板与开始时刻（Astra M-3：交付件按“事项 → 一次任务”分组，律师关心的是这次要交出去的那几份）；
      // 任务名与任务说明前 60 字（第 27 批，评审 U3-09：没有内容标题的助手草稿用任务名命名，不再都叫“助手草稿”；只在本机显示）
      const rows = db.all<Record<string, unknown>>(
        `SELECT a.artifact_version_id, a.run_id, a.kind, a.version, a.audience, a.status, a.filename, a.sha256, a.created_at, a.storage_uri, a.lineage,
                r.scenario AS run_scenario, json_extract(CASE WHEN json_valid(r.input_snapshot) THEN r.input_snapshot ELSE '{}' END, '$.skill') AS run_skill, json_extract(CASE WHEN json_valid(r.input_snapshot) THEN r.input_snapshot ELSE '{}' END, '$.skill_primary_output') AS run_primary, r.created_at AS run_created_at,
                json_extract(CASE WHEN json_valid(r.input_snapshot) THEN r.input_snapshot ELSE '{}' END, '$.title') AS run_title,
                substr(json_extract(CASE WHEN json_valid(r.input_snapshot) THEN r.input_snapshot ELSE '{}' END, '$.goal'), 1, 60) AS run_goal
           FROM artifact_versions a LEFT JOIN runs r ON r.run_id = a.run_id
          WHERE a.matter_id = ? ORDER BY a.kind, a.version DESC`,
        [matterId],
      );
      // 第 74 批（D-327）：团队共享事项的复核进度（交给谁、谁提交、谁签发；本机按事件推算的缓存）
      const flows = isTeamMatter(db, matterId)
        ? new Map(db.all<{ artifact_version_id: string; assignee_id: string | null; submitted_by: string | null; approved_by: string | null; sent_by: string | null; sent_at: string | null }>(`SELECT artifact_version_id, assignee_id, submitted_by, approved_by, sent_by, sent_at FROM artifact_review_state WHERE matter_id = ?`, [matterId]).map((f) => [f.artifact_version_id, f]))
        : null;
      const nameOf = (u: string | null) => (u ? (u === id.userId ? "你" : (realNameOf(u, id.tenantId) ?? null)) : null);
      // 交付件按内容命名（UIUX 增量评审 D-2）：Markdown/文本成果取第一行标题（令牌形态，界面还原代号）；成果不可变，按版本缓存
      return {
        // version 为这份文件的第几版、is_latest 为是否最新（v9.4 第 25 批：按同一份文件，不按种类）
        artifacts: withFileVersions(db, matterId, rows as any[]).map(({ storage_uri, lineage: _l, ...r }) => {
          const f = flows?.get(String(r.artifact_version_id));
          return {
            ...r,
            title: artifactTitle(String(r.artifact_version_id), String(r.filename), String(storage_uri)),
            ...(f ? { review: { assignee_name: nameOf(f.assignee_id), assignee_is_me: f.assignee_id === id.userId, submitted_by_name: nameOf(f.submitted_by), approved_by_name: nameOf(f.approved_by), sent_by_name: nameOf(f.sent_by), sent_at: f.sent_at } } : {}),
          };
        }),
      };
    },

    /**
     * 下载（导出）成果：先核对登记的字节 hash（令牌形态），再按事项令牌表还原代号（第 02 篇 §8.4“导出时还原”；export-restore.ts）。
     * 返回的是还原后的文件；登记 hash 仍指令牌形态的字节，还原后的 hash 另行给出。导出记审计（只记次数与条数）。
     */
    "artifacts.download": (p, id) => {
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      markSeen(db, art as any, id.userId);
      const restore = p?.restore !== false;
      // 应用内预览（restore:false，只显示代号形态）照常；还原真名的导出在被停用的电脑上不再提供（复核 R15A-04）
      if (restore) assertNotRevokedForExport("下载成果");
      const f = exportFileOf(art, id, { restore, asDocx: p?.as === "docx" });
      const { bytes: out, filename } = restore ? internalCopy(art, id, f) : f;
      const changed = !out.equals(f.stored);
      // 桌面客户端：导出直写到律师选定的位置（还原真名的明文只落在那里；Y5 P1-4）；预览（restore:false）不接受保存位置
      const saved = p?.save_path && restore ? writeExportFile(String(p.save_path), out, config.workspaceDir) : null;
      if (saved) audit(db, id, "artifact.saved", "artifact", art.artifact_version_id, sha256Hex(out), keyctx);
      return {
        filename: saved?.name ?? filename,
        sha256: art.sha256,
        exported_sha256: changed ? sha256Hex(out) : art.sha256,
        tokens_restored: f.restored,
        unresolved_tokens: f.unresolved,
        size_bytes: out.length,
        ...(saved ? { saved: true } : { data_base64: out.toString("base64") }),
      };
    },

    // ─── 文书版式（v9.3 第 15 批 B-4）：本机导出 Word 时的函头、字体字号、页码与律所模板 ───
    "doc_style.get": (_p, id) => docStyleView(db, id.tenantId, config.activation?.firm_name ?? null),
    "doc_style.set": (p, id) => {
      setDocStyle(db, id.tenantId, p ?? {});
      audit(db, id, "doc_style.set", "tenant", id.tenantId, undefined, keyctx);
      return docStyleView(db, id.tenantId, config.activation?.firm_name ?? null);
    },
    // 上传律所模板：桌面客户端经系统对话框（主进程把句柄换成 file），开发形态传 data_base64
    "doc_style.set_template": (p, id) => {
      let bytes: Buffer;
      let name: string;
      if (p?.file) {
        const file = String(p.file);
        if (statSync(file).size > 5 * 1024 * 1024) throw new DomainError("validation", "模板文件过大（上限 5 MB）：请去掉模板里的大图片后再上传", 422);
        bytes = readFileSync(file);
        name = String(p?.filename ?? file.split(/[\\/]/).pop() ?? "律所模板");
      } else if (typeof p?.data_base64 === "string") {
        bytes = Buffer.from(p.data_base64, "base64");
        name = String(p?.filename ?? "律所模板");
      } else throw validation("请选择模板文件");
      if (!/\.(dotx|docx)$/i.test(name)) throw new DomainError("unsupported_file", "请上传 Word 模板（.dotx）或用作模板的 Word 文档（.docx）", 422);
      const r = setDocTemplate(db, id.tenantId, name, bytes);
      audit(db, id, "doc_style.template_set", "tenant", id.tenantId, r.sha256 ?? undefined, keyctx);
      return docStyleView(db, id.tenantId, config.activation?.firm_name ?? null);
    },
    "doc_style.clear_template": (_p, id) => {
      setDocTemplate(db, id.tenantId, null, null);
      audit(db, id, "doc_style.template_cleared", "tenant", id.tenantId, undefined, keyctx);
      return docStyleView(db, id.tenantId, config.activation?.firm_name ?? null);
    },
    // 样张：一页虚构内容按当前版式生成，律师打开看看函头、字体、页码对不对
    "doc_style.sample": (p, id) => {
      // 界面上还没保存的选项也能出样张（复核 R15B-22）
      const draft = p?.draft && typeof p.draft === "object" ? (p.draft as Record<string, unknown>) : undefined;
      const { style, template } = houseStyleFor(db, id.tenantId, config.activation?.firm_name ?? null, draft);
      const out = createStyledDocx(markdownToBlocks(DOC_STYLE_SAMPLE), style, template);
      const saved = p?.save_path ? writeExportFile(String(p.save_path), out, config.workspaceDir) : null;
      return { filename: saved?.name ?? "文书版式样张.docx", ...(saved ? { saved: true } : { data_base64: out.toString("base64") }) };
    },

    /**
     * 导出 PDF 用的打印页（第 29 批：律师指定要 PDF）。与“下载 Word”同一份文件——还原真名、套本机文书版式（递交法院的文书不套函头）——
     * 再按文书版式排成打印页；桌面端主进程交给 Chromium 打印成 PDF 并写到律师选定的位置。只收 Word 成果；每页带内部稿标识（V55 G0③）。
     * 只给可信界面（与下载同一口径）：被停用的电脑不提供；记审计。
     */
    "artifacts.print_html": (p, id) => {
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      if (!/\.docx$/i.test(String(art.filename))) throw new DomainError("unsupported_file", "只有 Word 成果可以导出 PDF；表格请下载 Excel", 422);
      if (art.kind === "revision_draft") throw new DomainError("unsupported_file", "修订稿带修订痕迹，不能直接导出 PDF：在成果页处理完修改并签发后，导出清洁稿的 PDF", 422);
      assertNotRevokedForExport("导出 PDF");
      const d = exportFileOf(art, id, { restore: true, asDocx: false });
      const name = d.filename.replace(/\.docx$/i, "");
      let html: string;
      try {
        html = markPrintHtml(renderDocxPrintHtml(d.bytes, name));
      } catch (e) {
        throw new DomainError("unsupported_file", `这份文件导出不了 PDF：${(e as Error).message.slice(0, 80)}`, 422);
      }
      audit(db, id, "artifact.print_pdf", "artifact", art.artifact_version_id, sha256Hex(html), keyctx);
      return { filename: `${name}.pdf`, html };
    },

    /** Office 成果的应用内预览（UIUX P0-3）：内核渲染为白名单 HTML（修订显示为插入/删除，批注列在文末）；代号由界面在隔离框架内还原。 */
    "artifacts.render_html": (p, id) => {
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      markSeen(db, art as any, id.userId);
      const buf = blobs.read(String(art.storage_uri));
      if (sha256Hex(buf) !== art.sha256) throw new DomainError("hash_mismatch", "成果文件 hash 与登记不符（完整性校验失败）", 500);
      const name = String(art.filename).toLowerCase();
      try {
        if (name.endsWith(".docx")) {
          const r = renderDocxHtml(buf);
          return { filename: art.filename, kind: "docx", html: r.html, summary: { paragraphs: r.paragraphs, revisions: r.revisions, comments: r.comments, truncated: r.truncated } };
        }
        if (name.endsWith(".xlsx")) {
          const r = renderXlsxHtml(buf);
          // V41 第 67 批：html 里每张表一个 section.kwl-sheet（界面据此做表签）；summary 加表名与隐藏表数（只加字段，旧界面照常）
          return { filename: art.filename, kind: "xlsx", html: r.html, summary: { sheets: r.sheets, truncated: r.truncated, sheet_names: r.sheetNames, hidden_sheets: r.hiddenSheets } };
        }
      } catch (e) {
        throw new DomainError("unsupported_file", `文件无法预览（${(e as Error).message.slice(0, 80)}），请下载后用 Word 或 Excel 打开`, 422);
      }
      throw new DomainError("unsupported_file", "该格式不支持应用内预览", 422);
    },

    /** 材料全文（审查工作台左栏，按段落；DOCX 取段落文本，其他取最新解析文本）。原文只给可信界面。 */
    "materials.text": (p, id) => {
      const docId = String(p?.document_version_id ?? "");
      const doc = db.get<any>(`SELECT * FROM document_versions WHERE document_version_id = ? AND tenant_id = ?`, [docId, id.tenantId]);
      if (!doc) throw notFound("文档");
      requireMatterAccess(db, doc.matter_id, id);
      if (doc.quarantined_at) throw new DomainError("conflict", quarantineText(doc.quarantine_reason).preview, 409, { reason: doc.quarantine_reason ?? "state_secret_marking" });
      let paragraphs: string[] | null = null;
      if (String(doc.filename).toLowerCase().endsWith(".docx") && doc.storage_mode === "import") {
        try {
          const buf = blobs.read(String(doc.storage_uri));
          // 自动编号照 Word 显示写在段首（第 29 批：工作台原文栏原先只有“验收”“知识产权”，没有“第四条”）；高亮按文字查找，不受前缀影响
          const labels = docxListLabels(buf);
          paragraphs = extractParagraphs(buf).map((x, i) => (labels[i] && x.text.trim() ? `${labels[i]} ${x.text}` : x.text));
        } catch {
          paragraphs = null;
        }
      }
      if (!paragraphs) {
        const t = db.get<{ content: string }>(
          `SELECT pt.content FROM parse_versions pv JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id WHERE pv.document_version_id = ? ORDER BY pv.created_at DESC LIMIT 1`,
          [docId],
        );
        paragraphs = (t?.content ?? "").split(/\n/);
      }
      return { filename: doc.filename, paragraphs: paragraphs.slice(0, 20_000) };
    },

    "artifacts.revisionOps": (p, id) => {
      const art = artifactOut(requireArtifact(db, String(p?.artifact_version_id ?? ""), id));
      const ops = art.manifest?.revision_ops;
      const baseline = art.manifest?.baseline;
      if (!ops || !baseline) throw new DomainError("not_found", "该成果不含修订指令（非修订稿）", 404);
      return {
        baselineHash: baseline,
        ops,
        writeback_contract: {
          on_anchor_mismatch: "停止并转人工，不覆盖原件",
          author_marking: "修订作者区分 AI 建议与律师批准（§2.3）",
        },
      };
    },

    // ─── 复核与签发（§2.4/§2.5：三态分明；签发绑定最终字节 hash） ───
    "review.submit": (p, id) => {
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      requireMatterWriter(db, art.matter_id, id);
      if (art.status !== "draft") throw new DomainError("conflict", `当前状态 ${art.status} 不能提交复核`, 409);
      if (isTeamMatter(db, art.matter_id) && isHeldArtifact({ db }, art.artifact_version_id)) throw new DomainError("conflict", "这一版来自外部回稿，还只在你的电脑上。先点“给同事看”，再交复核", 409, { reason: "held" });
      // 第 74 批（D-327）：团队共享事项“交给谁复核”——写一条设备签名的提交事件，随事项同步；对方电脑按事件推算出“等你复核”
      if (isTeamMatter(db, art.matter_id)) {
        const assignee = reviewAssignee(art.matter_id, p?.assignee, id);
        db.tx(() => {
          writeReviewEvent(chainDeps(id), { matterId: art.matter_id, artifactVersionId: art.artifact_version_id, sha256: art.sha256, kind: "submit", author: id.userId, assignee, note: typeof p?.note === "string" ? p.note : null });
          db.run(`UPDATE artifact_versions SET status = 'pending_review' WHERE artifact_version_id = ? AND status = 'draft'`, [art.artifact_version_id]);
          reconcileArtifactStatus(chainDeps(id), art.matter_id, art.artifact_version_id);
        });
        audit(db, id, "artifact.submit_review", "artifact", art.artifact_version_id, sha256Hex(JSON.stringify({ assignee })), keyctx);
        const who = assignee === id.userId ? "你自己" : (realNameOf(assignee, id.tenantId) ?? "同事");
        return { artifact_version_id: art.artifact_version_id, status: "pending_review", assignee, assignee_name: realNameOf(assignee, id.tenantId), lawyer_note: `已交给${who}复核：同步后会出现在${assignee === id.userId ? "你的" : "他的"}待办里` };
      }
      db.run(`UPDATE artifact_versions SET status = 'pending_review' WHERE artifact_version_id = ? AND status = 'draft'`, [art.artifact_version_id]);
      audit(db, id, "artifact.submit_review", "artifact", art.artifact_version_id, undefined, keyctx);
      return { artifact_version_id: art.artifact_version_id, status: "pending_review" };
    },
    /** 第 74 批（D-327）：团队共享事项里待复核的成果改交给另一位负责人或可签发成员（提交人、负责人或可签发成员）。 */
    "review.assign": (p, id) => {
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      requireMatterWriter(db, art.matter_id, id);
      if (!isTeamMatter(db, art.matter_id)) throw validation("只有团队共享事项能改交给同事复核", { reason: "not_team" });
      if (art.status !== "pending_review") throw new DomainError("conflict", "这份成果现在不在等签发：不能改交给别人", 409);
      const flow = deriveReviewFlow(chainDeps(id), art);
      if (flow.submitted_by !== id.userId && !issuerNow(art.matter_id, id)) throw forbidden("只有提交复核的人、负责人或可签发的同事能改交给别人");
      const assignee = reviewAssignee(art.matter_id, p?.assignee, id);
      db.tx(() => {
        writeReviewEvent(chainDeps(id), { matterId: art.matter_id, artifactVersionId: art.artifact_version_id, sha256: art.sha256, kind: "assign", author: id.userId, assignee });
        reconcileArtifactStatus(chainDeps(id), art.matter_id, art.artifact_version_id);
      });
      audit(db, id, "artifact.review_assign", "artifact", art.artifact_version_id, sha256Hex(JSON.stringify({ assignee })), keyctx);
      return { artifact_version_id: art.artifact_version_id, status: "pending_review", assignee, assignee_name: realNameOf(assignee, id.tenantId) };
    },
    /** 第 74 批（D-327）：团队共享事项里撤回复核（提交人、负责人或可签发成员）：回到草稿，同事电脑上的“等你复核”随之消失。 */
    "review.withdraw": (p, id) => {
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      requireMatterWriter(db, art.matter_id, id);
      if (!isTeamMatter(db, art.matter_id)) throw validation("只有团队共享事项能撤回复核", { reason: "not_team" });
      if (art.status !== "pending_review") throw new DomainError("conflict", "这份成果现在不在等签发：没有可撤回的提交", 409);
      const flow = deriveReviewFlow(chainDeps(id), art);
      if (flow.submitted_by !== id.userId && !issuerNow(art.matter_id, id)) throw forbidden("只有提交复核的人、负责人或可签发的同事能撤回");
      db.tx(() => {
        writeReviewEvent(chainDeps(id), { matterId: art.matter_id, artifactVersionId: art.artifact_version_id, sha256: art.sha256, kind: "withdraw", author: id.userId });
        db.run(`UPDATE artifact_versions SET status = 'draft' WHERE artifact_version_id = ? AND status = 'pending_review'`, [art.artifact_version_id]);
        reconcileArtifactStatus(chainDeps(id), art.matter_id, art.artifact_version_id);
      });
      audit(db, id, "artifact.review_withdraw", "artifact", art.artifact_version_id, undefined, keyctx);
      return { artifact_version_id: art.artifact_version_id, status: "draft" };
    },

    /**
     * 本次任务的材料有没有读全（Astra M-2）：任务登记的 materials.loaded 里有没读到的、或读到的少于要求的。
     * 有缺口时签发须勾选“缺口已告知客户”（checklist.gaps_disclosed），并写进签发留痕。
     */
    "review.completeness": async (p, id) => {
      const art = artifactOut(requireArtifact(db, String(p?.artifact_version_id ?? ""), id));
      if (isTeamMatter(db, art.matter_id)) await warmRoster(id);
      // 完整性单（§5.3）：材料覆盖 / 建议处理 / 引用核验 / 未决项 / 受众 / 确切文件 hash / 数据去向
      let materials: Record<string, unknown> = { note: "非任务产出" };
      let citations: Record<string, unknown> = { note: "无引用核验记录" };
      let unverifiedOffline = 0;
      if (art.run_id) {
        const evs = db.all(
          `SELECT type, payload FROM run_events WHERE run_id = ? AND type IN ('materials.loaded','citations.verified') ORDER BY seq`,
          [art.run_id],
        );
        let loadedPayload: Record<string, unknown> | null = null;
        for (const e of evs as any[]) {
          const payload = parseJson<any>(e.payload, {});
          if (e.type === "materials.loaded") loadedPayload = payload;
          if (e.type === "citations.verified") {
            citations = { total: payload.total, intercepted: payload.intercepted, unverified_offline: payload.unverified_offline ?? 0, as_of: payload.as_of };
            unverifiedOffline = Number(payload.unverified_offline ?? 0);
          }
        }
        // 第 71 批 D1：没勾材料（D-183）按实际读过的份数写，读取记录含追问链上此前各轮（同一会话里读过的不再读）
        // 第 74 批 FX4（P2-2）：任务在另一台电脑上执行——没勾材料时的逐份读取记录只在那台电脑上（工具账本不同步），不在这里按 0 份算
        const runBy = db.get<{ created_by: string }>(`SELECT created_by FROM runs WHERE run_id = ?`, [String(art.run_id)])?.created_by ?? null;
        const elsewhere = runBy !== null && !runIsLocal(db, String(art.run_id), keyctx.device.deviceId);
        if (loadedPayload && elsewhere && !(Number(loadedPayload.requested ?? 0) > 0)) {
          const mine = runBy === id.userId;
          materials = { on_demand: true, tracked: false, elsewhere: { by_name: mine ? null : personNameOf(runBy, id.tenantId), mine } };
        } else if (loadedPayload) {
          const readIds = Number(loadedPayload.requested ?? 0) > 0 ? new Set<string>() : materialIdsRead(db, followUpChain(db, String(art.run_id)));
          materials = materialsCheckOf(loadedPayload, readIds, (docId) => db.get<{ filename: string }>(`SELECT filename FROM document_versions WHERE document_version_id = ? AND matter_id = ?`, [docId, art.matter_id])?.filename ?? null);
        }
      }
      let fileOk = false;
      let placeholders: ReturnType<typeof placeholdersOf> = { total: 0, kinds: [] };
      try {
        const bytes = blobs.read(String(art.storage_uri));
        fileOk = sha256Hex(bytes) === art.sha256;
        const text = fileOk ? artifactText(String(art.filename), bytes) : "error";
        if (text !== "format" && text !== "error") placeholders = placeholdersOf(text);
      } catch {
        fileOk = false;
      }
      const openItems = Array.isArray(art.open_items) ? art.open_items : [];
      const latest = { v: latestVersionOf(db, art) }; // 同一份文件的最新版（v9.4 第 25 批：原来按种类，别的任务的同类成果会把它算成旧版）
      const egressSummary = art.run_id ? egressSummaryOf(art.run_id) : null;
      // “你来核对”（v9.2 §4.4；Y4 §5 D-3）：取本任务所用方法模板的质量自检清单；勾选只记录人工核对，不代表系统验证
      const { skillId, items: lawyerChecklist } = lawyerChecklistOf(art.run_id);
      const artCitations = artifactCitationsFor(db, blobs, lawdb, art as any);
      return {
        artifact_version_id: art.artifact_version_id,
        matter_id: art.matter_id,
        // 复核页“查看任务过程”入口（复核 B13-U10）
        run_id: art.run_id ?? null,
        filename: art.filename,
        sha256: art.sha256,
        status: art.status,
        audience: art.audience,
        kind: art.kind,
        // 界面显示这份文件的第几版（版本号按种类编号，跨文件连续）
        version: withFileVersions(db, art.matter_id, [art])[0]!.version,
        is_latest_version: art.version === latest.v,
        completeness: {
          materials,
          citations,
          open_items: openItems,
          file_integrity: fileOk ? "ok" : "FAILED",
          audience_check: art.audience === "internal" ? "内部稿（不得外发）" : "受众净化待确认",
          ai_marking: "显式（文档属性含 AI 辅助起草标识）",
          egress: egressSummary,
          // 成果文件自身的引用核验（第 13 批）：签发门禁同一判定
          artifact_citations: artCitations,
          // 本次运行在材料里核到的离线案号（第 14 批第二轮复核 R2B-27：与成果里的案号同一口径——逐个核对并勾选后可签发）
          run_case_offline: unverifiedOffline,
        },
        // sha256：签发时带回，清单在复核页打开后变了（方法包更新）就拒签（复核 Q3-06）
        lawyer_checklist: { skill: lawyerChecklist.length ? skillId : null, items: lawyerChecklist, sha256: sha256Hex(JSON.stringify(lawyerChecklist)) },
        // 材料缺口（Astra M-2）：有缺口时签发须勾选“缺口已告知客户”
        material_gaps: materialGapCount(db, art.run_id ?? null),
        material_gap_files: materialGaps(db, art.run_id ?? null).files,
        // 页级读不清（v9.3 主文 §9 第 9 项，按建议默认：只列出、不要求勾选）：本次任务用到的材料里识别不清或读不出的页
        partial_pages: partialPages(db, art.run_id ?? null),
        read_truncated: truncatedReads(db, art.run_id ?? null),
        // 复核人（Astra M-2）：签发区显示“复核人：{姓名}”——这台电脑的本人（本人没有签发权时不显示）；已签发、已退回的显示签发人、退回人。
        // 姓名不认识时为 null（界面写“本所其他成员”），不回落成成员编号（复核 RB16B-06/09）
        reviewer: (() => {
          try {
            requireIssuerRole(db, art.matter_id, id);
            return { name: displayNameOf(id.userId, null) };
          } catch {
            return null;
          }
        })(),
        // 第 74 批（D-327）：团队共享事项的复核进度（谁提交、交给谁、谁签发、谁发出；按事件推算）；个人事项为 null
        review_flow: reviewFlowOut(art, id),
        approved_by: (() => {
          const a = db.get<{ approver_id: string; created_at: string; checklist: string | null }>(`SELECT approver_id, created_at, checklist FROM approvals WHERE artifact_version_id = ? AND decision = 'approved' ORDER BY created_at DESC LIMIT 1`, [art.artifact_version_id]);
          // 不确认论点就签发的理由（10-23 拍板“理由进签发记录”；v9.4 第 25 批走查：记下了却没处显示）
          const reason = parseJson<Record<string, unknown>>(a?.checklist ?? null, {})?.outline_unconfirmed_reason;
          return a ? { name: personNameOf(a.approver_id, id.tenantId), at: a.created_at, outline_unconfirmed_reason: typeof reason === "string" && reason ? reason : null } : null;
        })(),
        rejected_by: (() => {
          if (art.status !== "rejected") return null;
          const a = db.get<{ approver_id: string; created_at: string }>(`SELECT approver_id, created_at FROM approvals WHERE artifact_version_id = ? AND decision = 'rejected' ORDER BY created_at DESC LIMIT 1`, [art.artifact_version_id]);
          return a ? { name: personNameOf(a.approver_id, id.tenantId), at: a.created_at } : null;
        })(),
        // “看最新版本”直达最新版的复核页（复核 RB16B-07）
        latest_artifact_version_id:
          art.version === latest.v
            ? art.artifact_version_id
            : (db.get<{ id: string }>(`SELECT artifact_version_id AS id FROM artifact_versions WHERE matter_id = ? AND kind = ? AND audience = ? AND lineage IS ? ORDER BY version DESC LIMIT 1`, [art.matter_id, art.kind, art.audience, art.lineage ?? null])?.id ?? null),
        // 论点未经确认（10-23 拍板）：签发必过项——写一句不确认就签发的理由（进签发记录），或回任务页确认论点后重新生成
        outline_unconfirmed: hasOutlineUnconfirmed(openItems),
        // 待补占位（第 28 批）：【待填】【待确认】等还在文件里——签发须勾选“已知悉，发出前补齐”
        placeholders,
        blockers: [
          ...(fileOk ? [] : ["文件完整性校验失败"]),
          ...(openItems.length > 0 ? ["存在未决项，签发人须逐项确认"] : []),
          ...(hasOutlineUnconfirmed(openItems) ? ["论点与依据没经你确认就产出了这份成果：须写一句不确认就签发的理由（会写进签发记录），或回任务页确认论点后重新生成"] : []),
          ...(placeholders.total > 0 ? [`文件里还有 ${placeholders.total} 处待补占位（${placeholders.kinds.slice(0, 3).map((k) => k.text).join("、")}等）：发出前须补齐，签发时勾选“已知悉”`] : []),
          ...(unverifiedOffline > 0 ? [`材料里有 ${unverifiedOffline} 个案号系统离线无法核实，须逐个在裁判文书网等官方来源核对并勾选后才能签发`] : []),
          ...(artCitations && artCitations.wrong > 0 ? [`成果里有 ${artCitations.wrong} 条引用核对不通过（条号不存在、已改号或当时没有有效版本），改正后再签发`] : []),
          ...(artCitations && artCitations.unverified_offline > 0 ? [`成果里有 ${artCitations.unverified_offline} 个案号系统离线无法核实，须逐个核对并勾选后才能签发`] : []),
          ...(artCitations && artCitations.outside_registry > 0 ? [`成果里有 ${artCitations.outside_registry} 条引用系统没法核对（不在本机法规库里，或款项、适用版本对不上），须逐条人工核对并勾选后才能签发`] : []),
          ...(artCitations && !artCitations.checked ? ["这份文件的引用系统没有核对（格式不认识或读取出错），须人工核对并勾选后才能签发"] : []),
          ...(artCitations && (artCitations.unsupported ?? 0) > 0 ? [`成果里有 ${artCitations.unsupported} 条引用你标为不支持，改正后再签发`] : []),
          ...(artCitations && (artCitations.support_pending ?? 0) > 0 ? [`成果里有 ${artCitations.support_pending} 条引用的支持性待你逐条确认（确认支持或我已知悉）`] : []),
          ...(artCitations && (artCitations.timing ?? 0) > 0 ? [`成果里有 ${artCitations.timing} 条引用要按事件时点或地域核对，须逐条核对并勾选后才能签发`] : []),
          ...(art.version === latest.v ? [] : ["已有更新版本，本版不得签发（批准不跨版本）"]),
        ],
      };
    },

    /**
     * 论断—依据对照（v9.4 第 20 批 C-03）：成果里每处引用的论断原句、条文原文、三层状态与律师的逐条决定。
     * 只读；执行页右栏“引用”与成果预览角标用。
     */
    "artifacts.citations": (p, id) => {
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      // 第 74 批（D9）：事实的确认人按姓名（团队事项里同事确认的，作者电脑上显示“某某确认”）
      const facts = artifactFactsFor(db, blobs, art as any).map((m) => ({ ...m, facts: m.facts.map((f) => ({ ...f, decided_by_name: f.decided_by ? personNameOf(f.decided_by, id.tenantId) : null, decided_by_me: f.decided_by === id.userId })) }));
      return { citations: artifactCitationsFor(db, blobs, lawdb, art as any), facts };
    },
    /** 律师逐条决定一处引用的支持性（确认支持 / 标为不支持 / 我已知悉；decision 为 null 即撤回）。只对未签发的版本；审计不记引用原文。 */
    "citations.decide": (p, id) => {
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      requireMatterWriter(db, art.matter_id, id);
      if (!["draft", "pending_review", "pending_verification"].includes(String(art.status))) throw new DomainError("conflict", "这份成果已签发或已退回，不能再改引用的决定", 409);
      const key = String(p?.cite_key ?? "");
      const decision = p?.decision ?? null;
      if (decision !== null && !["supported", "unsupported", "acknowledged"].includes(decision)) throw validation("decision 须为 supported / unsupported / acknowledged 或 null");
      const ac = artifactCitationsFor(db, blobs, lawdb, art as any);
      const item = ac?.items.find((i) => i.key === key);
      if (!item) throw new DomainError("not_found", "这份成果里没有这处引用（文件可能已更新）", 404);
      if (item.kind !== "ok") throw new DomainError("conflict", "这处引用系统没有核到来源与版本：先按上面的提示处理", 409);
      if (decision === null) db.run(`DELETE FROM citation_decisions WHERE artifact_version_id = ? AND cite_key = ?`, [art.artifact_version_id, key]);
      else
        db.run(
          `INSERT INTO citation_decisions (artifact_version_id, cite_key, decision, decided_by, decided_at) VALUES (?,?,?,?,?)
           ON CONFLICT (artifact_version_id, cite_key) DO UPDATE SET decision = excluded.decision, decided_by = excluded.decided_by, decided_at = excluded.decided_at`,
          [art.artifact_version_id, key, decision, id.userId, new Date().toISOString()],
        );
      // 第 74 批（D-327）：团队共享事项里改过的确认照常经同步发给同事（经同步收下的同一行原本不再发出）
      if (isTeamMatter(db, art.matter_id)) markLocalWrite(db, "citation_decisions", `${art.artifact_version_id}|${key}`);
      audit(db, id, "citation.decided", "artifact_version", art.artifact_version_id, sha256Hex(JSON.stringify({ decision })), keyctx);
      return { citations: artifactCitationsFor(db, blobs, lawdb, art as any) };
    },

    "review.approve": (p, id) => {
      // 签发与审批用设备签名：退出模式（含本设备被吊销）下不可用；验签（approvals.verify）照常
      assertNotExitMode("签发与审批");
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      const decision = p?.decision;
      if (decision !== "approved" && decision !== "rejected") throw validation("decision 须为 approved/rejected");
      // hash 绑定：批准必须指向确切版本
      if (p?.expected_sha256 !== art.sha256) {
        throw new DomainError("approval_invalidated", "批准未绑定当前文件 hash（内容已变化或版本不符）", 409);
      }
      if (art.status !== "pending_review") throw new DomainError("conflict", `当前状态 ${art.status} 不能批准（须先提交复核）`, 409);
      const latest = { v: latestVersionOf(db, art) }; // 同一份文件的最新版（v9.4 第 25 批：原来按种类，别的任务的同类成果会把它算成旧版）
      if (art.version !== latest.v) {
        throw new DomainError("approval_invalidated", "已有更新版本：批准 A 版不能用于 B 版（§4.4）", 409);
      }
      const role = requireIssuerRole(db, art.matter_id, id);
      const approvalId = newId("approval");
      const checklistObj = (p?.checklist ?? {}) as Record<string, unknown>;
      // “你来核对”的勾选写进签发记录时用条目原文（v9.4 第 21 批；评审 S1 §4“律师勾选项写入签发记录未核实”）：
      // 界面只交序号，内核按本任务方法的自检清单换成原文；序号越界或重复的拒绝——记录里写的是律师当时看到、勾上的那几句话
      const lc = lawyerChecklistOf(art.run_id);
      const rawTicks = Array.isArray(checklistObj.lawyer_checked) ? checklistObj.lawyer_checked : [];
      if (rawTicks.some((n) => !Number.isInteger(n) || (n as number) < 0 || (n as number) >= lc.items.length) || new Set(rawTicks).size !== rawTicks.length)
        throw validation("“你来核对”的勾选与本任务方法的自检清单对不上：请刷新复核页后重新勾选");
      // 勾了的，清单须是律师看到的那一份（复核 Q3-06：复核页打开后方法包更新、条目顺序变了，序号会对上另一句话）
      if (rawTicks.length > 0 && checklistObj.lawyer_checklist_sha256 !== sha256Hex(JSON.stringify(lc.items)))
        throw validation("“你来核对”的清单在你打开复核页后变了（方法模板已更新）：请刷新复核页后重新勾选");
      const lawyerTicked = (rawTicks as number[]).slice().sort((a, b) => a - b).map((n) => lc.items[n]!);
      checklistObj.lawyer_checked_items = lawyerTicked;
      checklistObj.lawyer_items = lc.items.length;
      checklistObj.skill = lc.items.length ? lc.skillId : null;
      // 论点未经确认（10-23 拍板）：不是硬阻断，签发须写理由；理由按内核清洗后的原文进签发记录，没有这一未决项的不记
      const outlineOpen = hasOutlineUnconfirmed(parseJson<unknown[]>(art.open_items, []));
      const outlineReason = outlineOpen ? outlineUnconfirmedReason(checklistObj.outline_unconfirmed_reason) : null;
      if (outlineReason) checklistObj.outline_unconfirmed_reason = outlineReason;
      else delete checklistObj.outline_unconfirmed_reason;
      if (decision === "approved") {
        // 未核实（离线）的引用不得进入签发版（§9/第 5 篇 §2.1：案号离线未核 → 阻断签发）
        // 运行里在材料中核到的离线案号（第 14 批第二轮复核 R2B-27）：与成果里的案号同一口径——律师逐个核对并勾选后可签发（D-98 扩展，待拍板）
        // 材料缺口（Astra M-2）：没读全的材料须律师确认“缺口已保留在报告中、已向客户说明”，写进签发留痕
        // V55 签发页：修改都处理完、拦下的都处置过、取舍都由签发人本人逐条确认（06 §5.7）；确认了什么、哪几节没打开过写进签发记录
        const so = assertSignable(matterPageDeps(id), art, id.userId);
        if (so) checklistObj.signoff = so;
        const gaps = materialGapCount(db, art.run_id);
        if (gaps > 0 && checklistObj.gaps_disclosed !== true) {
          throw new DomainError("material_gaps_undisclosed", `本次任务有 ${gaps} 份材料没有读到：请在复核页勾选“缺口已保留在报告中，已向客户说明”后再签发`, 409, { material_gaps: gaps });
        }
        // 待补占位（第 28 批）：须律师知悉；文件不可读时由下面的字节核对拦下
        const ph = (() => {
          try {
            const t = artifactText(String(art.filename), blobs.read(String(art.storage_uri)));
            return t === "format" || t === "error" ? 0 : placeholdersOf(t).total;
          } catch {
            return 0;
          }
        })();
        if (ph > 0 && checklistObj.placeholders_acknowledged !== true)
          throw new DomainError("placeholders_open", `文件里还有 ${ph} 处待补占位（【待填】【待确认】等）：请在复核页勾选“已知悉，发出前补齐”后再签发`, 409, { placeholders: ph });
        if (outlineOpen && !outlineReason) throw new DomainError("outline_unconfirmed", "这份成果产出时论点与依据没经你确认：请写一句不确认就签发的理由（至少 4 个字），或回任务页确认论点后重新生成", 409);
        const unverified = unverifiedOfflineCount(db, art.run_id);
        if (unverified > 0 && checklistObj[CITATIONS_CASES_CHECK_KEY] !== true) {
          throw new DomainError("unverified_citations", `材料里有 ${unverified} 个案号系统离线无法核实：请逐个在裁判文书网等官方来源核对，在复核页勾选“已逐个核对案号”后再签发`, 409, {
            unverified_offline: unverified,
          });
        }
        // 成果文件自身的引用核验（第 13 批）：定性错误与离线案号不得签发；法规库未收录的须律师勾选“已逐条人工核对”
        const ac = artifactCitationsFor(db, blobs, lawdb, art as any);
        const acBlock = ac ? artifactCitationBlock(ac, checklistObj) : null;
        if (acBlock) {
          throw new DomainError("unverified_citations", acBlock.message, 409, { artifact_citations: { code: acBlock.code, wrong: ac!.wrong, unverified_offline: ac!.unverified_offline, outside_registry: ac!.outside_registry, timing: ac!.timing ?? 0, support_pending: ac!.support_pending ?? 0, unsupported: ac!.unsupported ?? 0 } });
        }
        // 设备签名签发（§6.3）：绑定最终字节 hash——重算成果内容，与登记不符即拒签
        let actual: string;
        try {
          actual = sha256Hex(blobs.read(String(art.storage_uri)));
        } catch {
          throw new DomainError("artifact_changed", "成果内容不可读，无法签发（存储缺失）", 409);
        }
        if (actual !== art.sha256) {
          throw new DomainError("artifact_changed", "成果最终字节与登记 hash 不符（内容已变化），签发已阻止", 409);
        }
        // 保证等级（§6.3）：本机只产生 device_signature；im_witnessed 只由所内节点 IM 见证产生，本机不可自证
        const level = p?.assurance_level ?? "device_signature";
        if (level !== "device_signature") {
          throw validation("assurance_level 只接受 device_signature；im_witnessed 由所内节点 IM 见证产生，本机不可自证", { assurance_level: level });
        }
        const checklist = JSON.stringify(checklistObj);
        const completenessHash = sha256B64(canonicalJson(checklistObj));
        const keyEpoch = currentTenantEpoch(db, id.tenantId);
        // 第 74 批（D-327）：团队共享事项的签发另带本机成员链链头（同事电脑按它核“签的时候是不是负责人 / 可签发”）与复核序号
        const team = isTeamMatter(db, art.matter_id);
        const teamFields = team ? { chain_heads: headsNow(chainDeps(id), art.matter_id), review_seq: nextReviewSeq(chainDeps(id), art) } : {};
        const signedPayload = canonicalJson({
          ...teamFields,
          approval_id: approvalId,
          artifact_version_id: art.artifact_version_id,
          artifact_sha256: art.sha256,
          audience: art.audience,
          completeness_hash: completenessHash,
          signer: { member_id: id.userId, device_id: keyctx.device.deviceId, cert_id: keyctx.device.cert.certId },
          key_epoch: keyEpoch,
          assurance_level: "device_signature",
          // 系统核验结果摘要（复核 A-12）：签进签发记录的是内核自己算的计数，不是界面提交的核对单；律师勾选了哪些人工核对见 completeness_hash
          citation_check: ac
            ? { checked: ac.checked, total: ac.total, verified: ac.verified, wrong: ac.wrong, case_offline: ac.unverified_offline, outside_registry: ac.outside_registry, event_time: ac.timing ?? 0, event_date: ac.event_date ?? null, support_confirmed: ac.items.filter((i) => i.decision === "supported").length, support_acknowledged: ac.items.filter((i) => i.decision === "acknowledged").length, registry_coverage: ac.registry_coverage }
            : null,
          // 律师人工核对的“你来核对”（v9.4 第 21 批）：方法、清单条数与勾上的条目原文；不代表系统验证
          lawyer_checklist: { skill: lc.items.length ? lc.skillId : null, items: lc.items.length, checked: lawyerTicked },
          // 论点未经确认就签发的理由（10-23 拍板）；没有这一未决项为 null
          outline_unconfirmed_reason: outlineReason,
          signed_at: new Date().toISOString(),
        });
        // 签发审批：对外可验证（TPM 直签的落点，W8 改异步，偏离 D-71）
        const signature = keyctx.device.signer.signSync(new TextEncoder().encode(signedPayload));
        db.tx(() => {
          db.run(
            `INSERT INTO approvals (approval_id, artifact_version_id, artifact_sha256, approver_id, decision, audience, assurance_level, checklist,
                                   signer_device_id, signature, completeness_hash, key_epoch, signed_payload)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [approvalId, art.artifact_version_id, art.sha256, id.userId, decision, art.audience, "device_signature", checklist, keyctx.device.deviceId, signature, completenessHash, keyEpoch, signedPayload],
          );
          db.run(`UPDATE artifact_versions SET status = 'approved' WHERE artifact_version_id = ?`, [art.artifact_version_id]);
          keyctx.signer.append({ kind: "approval", refId: approvalId, matterId: art.matter_id, type: "approval.signed", payloadHash: sha256B64(signedPayload) });
          if (team) reconcileArtifactStatus(chainDeps(id), art.matter_id, art.artifact_version_id);
          // 第 75 批（V49）：使用统计 deliverable.approved（只在批准时；退回不记），与签发同一事务
          noteDeliverableApproved(db, deps.activity, art.artifact_version_id);
        });
        audit(db, id, `artifact.${decision}`, "artifact", art.artifact_version_id, art.sha256, keyctx);
        return {
          approval_id: approvalId,
          decision,
          status: "approved",
          approver_role: role,
          bound_sha256: art.sha256,
          assurance_level: "device_signature",
          signer_device_id: keyctx.device.deviceId,
          note: "设备签名签发：绑定最终字节 hash 与完整性单 hash；批准后任何实质编辑生成新版本（原签发不带到新版本）",
        };
      }

      // 退回：维持批准记录形态（不签名）
      // 第 74 批（D-327）：团队共享事项另写一条设备签名的“退回”事件（可带一句意见，≤200 字），随事项同步——提交人电脑上随之回到草稿
      const teamReturn = isTeamMatter(db, art.matter_id);
      // V55：签发人在第二区标记退回的几项连同他写的话一起回去（06 §5.7）
      const note = reviewNoteOf(returnNote(matterPageDeps(id), art, id.userId, typeof p?.note === "string" ? p.note : null));
      if (note) checklistObj.return_note = note;
      const checklist = JSON.stringify(checklistObj);
      db.tx(() => {
        db.run(
          `INSERT INTO approvals (approval_id, artifact_version_id, artifact_sha256, approver_id, decision, audience, assurance_level, checklist)
           VALUES (?,?,?,?,?,?,?,?)`,
          [approvalId, art.artifact_version_id, art.sha256, id.userId, decision, art.audience, "approval_record", checklist],
        );
        db.run(`UPDATE artifact_versions SET status = 'draft' WHERE artifact_version_id = ?`, [art.artifact_version_id]);
        if (teamReturn) {
          writeReviewEvent(chainDeps(id), { matterId: art.matter_id, artifactVersionId: art.artifact_version_id, sha256: art.sha256, kind: "return", author: id.userId, note });
          reconcileArtifactStatus(chainDeps(id), art.matter_id, art.artifact_version_id);
        }
      });
      audit(db, id, `artifact.${decision}`, "artifact", art.artifact_version_id, art.sha256, keyctx);
      return {
        approval_id: approvalId,
        decision,
        status: "draft",
        approver_role: role,
        bound_sha256: art.sha256,
        note: "已退回，修改后生成新版本重新提交",
      };
    },

    "approvals.verify": (p, id) => {
      const ap = db.get<any>(`SELECT * FROM approvals WHERE approval_id = ?`, [String(p?.approval_id ?? "")]);
      if (!ap) throw notFound("批准记录");
      const art = db.get<any>(`SELECT * FROM artifact_versions WHERE artifact_version_id = ?`, [ap.artifact_version_id]);
      if (!art) throw notFound("成果");
      requireMatterAccess(db, art.matter_id, id);
      if (ap.decision !== "approved" || typeof ap.signed_payload !== "string") {
        return { approval_id: ap.approval_id, overall: "invalid", reason: "非设备签名签发（批准记录形态，无签名可验）" };
      }
      // 重算成果字节 hash（内容被改即不符）
      let artifactHashMatch = false;
      try {
        artifactHashMatch = sha256Hex(blobs.read(String(art.storage_uri))) === ap.artifact_sha256;
      } catch {
        artifactHashMatch = false;
      }
      const device = db.get<any>(`SELECT cert_json, status, revoked_at FROM devices WHERE device_id = ?`, [ap.signer_device_id]);
      // 第 66 批（V40，D-292）：本机是个人账号自动登记的电脑时，本机审批的证书链按账号设备签发钥核（只对 issuer = account_ca 的证书）
      const firmRow = db.get<{ root_public_key_pem: string; account_ca_public_key_pem: string | null }>(`SELECT root_public_key_pem, account_ca_public_key_pem FROM firm_identity WHERE tenant_id = ?`, [art.tenant_id]);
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
            db,
            ap.signer_device_id,
            null,
            firmRow?.root_public_key_pem ?? null,
            new TextEncoder().encode(ap.signed_payload),
            ap.signature,
            // 审批的见证行序号（复核 B4-R10：留档证书只对不晚于其上界的见证有效）
            db.get<{ seq: number }>(`SELECT seq FROM signed_events WHERE kind = 'approval' AND ref_id = ?`, [ap.approval_id])?.seq ?? null,
            firmRow?.account_ca_public_key_pem ?? null,
          ) ?? cert);
      const signatureValid = signerCert ? verifyBytes(signerCert.signPublicKeyPem, new TextEncoder().encode(ap.signed_payload), ap.signature) : false;
      // V55 G0⑧：别的电脑签的审批，还须是进过设备目录的设备；本机自己签的照旧（账号签发钥登记的电脑不进目录的在用行）
      const signerListed = !!signerCert && (signerCert.deviceId === keyctx.device.deviceId || certInDirectory(db, art.tenant_id, signerCert));
      const certChainValid = signerCert && firmRow && signerListed ? verifyCertSignature(signerCert, firmRow.root_public_key_pem, firmRow.account_ca_public_key_pem ?? null) : false;
      const signedAt = parseJson<any>(ap.signed_payload, {})?.signed_at ?? ap.created_at;
      let signerStatus: string = "unknown";
      if (device) {
        if (device.status !== "revoked") signerStatus = "active";
        else signerStatus = Date.parse(device.revoked_at) <= Date.parse(signedAt) ? "revoked_before_signing" : "revoked_after_signing";
      }
      const latest = { v: latestVersionOf(db, art) }; // 同一份文件的最新版（v9.4 第 25 批：原来按种类，别的任务的同类成果会把它算成旧版）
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

    "deliveries.create": (p, id) => {
      const art = requireArtifact(db, String(p?.artifact_version_id ?? ""), id);
      // 已删除的事项不再登记交付（复核 C-A05）；结案事项可以下载、归档与外发已签发的成果（只读动作）
      if (db.get<{ lifecycle: string }>(`SELECT lifecycle FROM matters WHERE matter_id = ?`, [art.matter_id])?.lifecycle === "purged") {
        throw new DomainError("conflict", "事项数据已删除", 409);
      }
      const action = p?.action;
      if (!["download", "external_send", "archive"].includes(action)) throw validation("action 须为 download/external_send/archive");
      // 第 74 批 FX3（SR2-P2-5，D-327）：登记“已发出”要有写权限，且与签发同一资格——负责人或可签发成员（“只看”与一起办都不行）；
      // 结案事项照旧可以外发已签发的成果（只读动作）
      if (action === "external_send") {
        requireMatterWriter(db, art.matter_id, id, { allowClosed: true });
        const role = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [art.matter_id, id.userId])?.matter_role;
        if (!role || !["owner", "issuer"].includes(role)) throw new DomainError("forbidden", "登记“已发出”需要负责人或可签发成员：请找负责人或可签发的同事登记", 403, { reason: "issuer_required" });
      }
      const audience = p?.audience ?? art.audience;
      // 导出动作的来源许可校验（Source Registry §2.2 运行时强制：导出离开平台前逐来源核对）
      if (action === "download" || action === "external_send") assertExportAllowed(lawdb, db, art.run_id);
      // 外发须已批准；内部稿不得外发（§2.4 受众边界）；外发只认设备签名签发（§6.3）
      let linkedApprovalId: string | null = null;
      if (action === "external_send") {
        if (art.status !== "approved") throw new DomainError("conflict", "未经批准的成果不得外发", 409);
        // V55：成果本身仍是内部稿，发出去的是从导出页生成的对外版
        if (art.audience === "internal" && !hasExternalExport(matterPageDeps(id), art)) throw forbidden("内部稿不得外发：请先在成果页导出对外版");
        const ap = db.get(
          `SELECT approval_id FROM approvals WHERE artifact_version_id = ? AND decision = 'approved' AND artifact_sha256 = ? AND assurance_level = 'device_signature'
           ORDER BY created_at DESC LIMIT 1`,
          [art.artifact_version_id, art.sha256],
        );
        if (!ap) throw new DomainError("approval_invalidated", "外发须设备签名签发（assurance_level=device_signature）且批准与当前文件 hash 相符", 409);
        db.run(`UPDATE artifact_versions SET status = 'issued' WHERE artifact_version_id = ?`, [art.artifact_version_id]);
        linkedApprovalId = (ap as any).approval_id;
      }
      const deliveryId = newId("delivery");
      // 第 74 批（D-327）：团队共享事项的对外发出由登记人设备签名，元数据随事项同步（note 不同步）——同事电脑上显示“已发送（谁，何时）”
      if (action === "external_send" && isTeamMatter(db, art.matter_id)) {
        const at = new Date().toISOString();
        const sig = signDelivery(chainDeps(id), { delivery_id: deliveryId, matter_id: art.matter_id, artifact_version_id: art.artifact_version_id, package_sha256: art.sha256, audience, action, approval_id: linkedApprovalId, actor: id.userId, at });
        db.tx(() => {
          db.run(
            `INSERT INTO deliveries (delivery_id, artifact_version_id, tenant_id, matter_id, audience, package_sha256, action, approval_id, actor_id, note, created_at, signer_device_id, signature, signed_payload)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [deliveryId, art.artifact_version_id, id.tenantId, art.matter_id, audience, art.sha256, action, linkedApprovalId, id.userId, String(p?.note ?? ""), at, sig.signer_device_id, sig.signature, sig.signed_payload],
          );
          reconcileArtifactStatus(chainDeps(id), art.matter_id, art.artifact_version_id);
          // 第 75 批（V49）：使用统计 deliverable.exported（external_send），与交付记录同一事务
          noteDeliverableExported(db, deps.activity, deliveryId, art.artifact_version_id, action);
        });
        return { delivery_id: deliveryId, action, package_sha256: art.sha256, status: "issued" };
      }
      // 第 75 批（V49）：使用统计 deliverable.exported（download / external_send；archive 不记），与交付记录同一事务。
      // 界面上“下载 Word / 导出 PDF / 在 Word 中打开 / 下载这 n 份”都在保存成功后经这里登记 download（应用内预览 restore:false 不经这里）
      db.tx(() => {
        db.run(
          `INSERT INTO deliveries (delivery_id, artifact_version_id, tenant_id, matter_id, audience, package_sha256, action, approval_id, actor_id, note)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
          [deliveryId, art.artifact_version_id, id.tenantId, art.matter_id, audience, art.sha256, action, linkedApprovalId, id.userId, String(p?.note ?? "")],
        );
        noteDeliverableExported(db, deps.activity, deliveryId, art.artifact_version_id, action);
      });
      return { delivery_id: deliveryId, action, package_sha256: art.sha256, status: action === "external_send" ? "issued" : art.status };
    },

    /**
     * 全局搜索（Z3 §8.2 #31；余项续复核 RC-A-05、RC-B-06/07）：在本人能看到的全部事项、任务与交付件里按标题找，
     * 只返回命中的几条（每类至多 6 条）。代号只在内核里还原用于匹配，命中且返回的才带原文；还原按“每人每分钟一条”另记
     * search.titles_restored（不混进按事项计的“取原文”审计）。不联网。labels：界面的场景名与交付件名（按 skill: / scenario: / kind: 键）。
     */
    "search.titles": (p, id) => {
      const q = String(p?.q ?? "").slice(0, 100);
      const empty = { matters: [], runs: [], deliverables: [], materials: [], truncated: { runs: false, deliverables: false, materials: false } };
      if (!q.trim()) return empty;
      const labels: Record<string, string> = p?.labels && typeof p.labels === "object" && !Array.isArray(p.labels) ? Object.fromEntries(Object.entries(p.labels as Record<string, unknown>).filter(([, v]) => typeof v === "string").slice(0, 500).map(([k, v]) => [k, String(v).slice(0, 40)])) : {};
      const restoreFor = (matterId: string, text: string) => (tokens && text.includes("〔") ? tokens.restore(matterId, text) : { text, restored: 0 });
      const matters = db.all<{ matter_id: string; title: string; client_name: string | null; counterparty: string | null; created_at: string; last_at: string | null }>(
        `SELECT m.matter_id, m.title, m.client_name, m.counterparty, m.created_at,
                (SELECT MAX(r.updated_at) FROM runs r WHERE r.matter_id = m.matter_id) AS last_at
           FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
          WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged' AND NOT ${IS_LIBRARY_SQL}`,
        [id.userId, id.tenantId],
      );
      const titleOf = new Map(matters.map((m) => [m.matter_id, m.title]));
      const RUN_CAP = 3000;
      const runs = db.all<{ run_id: string; matter_id: string; scenario: string; updated_at: string; input_snapshot: string | null }>(
        `SELECT r.run_id, r.matter_id, r.scenario, r.updated_at, r.input_snapshot
           FROM runs r JOIN open_matter_members mm ON mm.matter_id = r.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
           JOIN matters m ON m.matter_id = r.matter_id
          WHERE r.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged' ORDER BY r.updated_at DESC LIMIT ?`,
        [id.userId, id.tenantId, RUN_CAP + 1],
      );
      const ART_CAP = 5000;
      const arts = db.all<{ artifact_version_id: string; matter_id: string; kind: string; version: number; audience: string; filename: string; storage_uri: string; created_at: string }>(
        `SELECT a.artifact_version_id, a.matter_id, a.kind, a.version, a.audience, a.filename, a.storage_uri, a.created_at
           FROM artifact_versions a JOIN open_matter_members mm ON mm.matter_id = a.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
           JOIN matters m ON m.matter_id = a.matter_id
          WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged' ORDER BY a.created_at DESC LIMIT ?`,
        [id.userId, id.tenantId, ART_CAP + 1],
      );
      // 材料（第 49 批）：只认每份材料的最新版本（没有被后来的版本取代），按文件名与案卷文件夹里的相对位置找；只在本机内存里匹配
      const MAT_CAP = 5000;
      const mats = db.all<{ document_version_id: string; matter_id: string; filename: string; rel_path: string | null; created_at: string }>(
        `SELECT d.document_version_id, d.matter_id, d.filename, d.rel_path, d.created_at
           FROM document_versions d JOIN open_matter_members mm ON mm.matter_id = d.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
           JOIN matters m ON m.matter_id = d.matter_id
          WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged'
            AND NOT EXISTS (SELECT 1 FROM document_versions n WHERE n.supersedes = d.document_version_id)
          ORDER BY d.created_at DESC LIMIT ?`,
        [id.userId, id.tenantId, MAT_CAP + 1],
      );
      // “第 n 版”按同一份文件（v9.4 第 25 批）：每个事项算一次
      const fileVer = new Map<string, number>();
      const byMatter = new Map<string, typeof arts>();
      for (const a of arts.slice(0, ART_CAP)) byMatter.set(a.matter_id, [...(byMatter.get(a.matter_id) ?? []), a]);
      for (const [mid, list] of byMatter) for (const r of withFileVersions(db, mid, list)) fileVer.set(r.artifact_version_id, r.version);
      const cands: TitleCandidate[] = [
        ...matters.map((m) => ({ kind: "matter" as const, title: m.title, sub: [m.client_name, m.counterparty].filter(Boolean).join(" / "), at: m.last_at ?? m.created_at, ref: { matter_id: m.matter_id } })),
        ...runs.slice(0, RUN_CAP).map((r) => {
          const snap = parseJson<any>(r.input_snapshot, {});
          const skill = typeof snap?.skill === "string" ? snap.skill : null;
          const label = (skill ? labels[`skill:${skill}`] : undefined) ?? labels[`scenario:${r.scenario}`] ?? "";
          const goal = String(snap?.goal ?? "").replace(/\s+/g, " ").trim();
          const named = typeof snap?.title === "string" ? snap.title : "";
          return { kind: "run" as const, title: named || goal || label || "任务", sub: titleOf.get(r.matter_id) ?? "", extra: named ? `${label} ${goal}` : label, at: r.updated_at, ref: { run_id: r.run_id, matter_id: r.matter_id, scenario: r.scenario, skill, goal, title: named || null } };
        }),
        ...arts.slice(0, ART_CAP).map((a0) => {
          const a = { ...a0, version: fileVer.get(a0.artifact_version_id) ?? a0.version };
          const title = artifactTitle(a.artifact_version_id, a.filename, a.storage_uri);
          const label = labels[`kind:${a.kind}`] ?? "";
          return { kind: "deliverable" as const, title: title ?? (label || a.filename), sub: titleOf.get(a.matter_id) ?? "", extra: `${label} ${a.filename}`, at: a.created_at, ref: { artifact_version_id: a.artifact_version_id, matter_id: a.matter_id, kind: a.kind, version: a.version, filename: a.filename, title } };
        }),
        ...mats.slice(0, MAT_CAP).map((d) => ({ kind: "material" as const, title: d.filename, sub: titleOf.get(d.matter_id) ?? "", extra: d.rel_path ?? "", at: d.created_at, ref: { document_version_id: d.document_version_id, matter_id: d.matter_id, filename: d.filename, rel_path: d.rel_path } })),
      ];
      // 代号形态的标题先在内核里还原再匹配（只在内存里；命中的才返回）
      for (const c of cands) {
        if (c.kind === "matter" || !c.title.includes("〔")) continue;
        c.title = restoreFor(String(c.ref.matter_id), c.title).text;
      }
      const hit = rankTitles(q, cands);
      let restored = 0;
      const touched = new Set<string>();
      const runsOut = hit.run.map((c) => {
        const g = restoreFor(String(c.ref.matter_id), String(c.ref.goal ?? ""));
        if (g.restored) (restored += g.restored), touched.add(String(c.ref.matter_id));
        return { run_id: c.ref.run_id, matter_id: c.ref.matter_id, matter_title: c.sub, scenario: c.ref.scenario, skill: c.ref.skill, goal: g.text.slice(0, 30), title: c.ref.title ?? null, updated_at: c.at };
      });
      const delivOut = hit.deliverable.map((c) => {
        const t = c.ref.title ? restoreFor(String(c.ref.matter_id), String(c.ref.title)) : null;
        if (t?.restored) (restored += t.restored), touched.add(String(c.ref.matter_id));
        return { artifact_version_id: c.ref.artifact_version_id, matter_id: c.ref.matter_id, matter_title: c.sub, kind: c.ref.kind, version: c.ref.version, filename: c.ref.filename, title: t?.text ?? null, created_at: c.at };
      });
      if (restored > 0) {
        const w = searchRestoreWindow(id);
        w.calls += 1;
        w.restored += restored;
        for (const m of touched) w.matters.add(m);
      }
      return {
        matters: hit.matter.map((c) => ({ matter_id: c.ref.matter_id, title: c.title, sub: c.sub, last_at: c.at })),
        runs: runsOut,
        deliverables: delivOut,
        materials: hit.material.map((c) => ({ document_version_id: c.ref.document_version_id, matter_id: c.ref.matter_id, matter_title: c.sub, filename: c.ref.filename, rel_path: c.ref.rel_path ?? null, created_at: c.at })),
        truncated: { runs: runs.length > RUN_CAP, deliverables: arts.length > ART_CAP, materials: mats.length > MAT_CAP },
      };
    },

    // 首页“等你处理 / 继续工作”（UIUX 增量评审 H-1）：本人能看到的事项里最近的任务（只给目标前 24 字与状态，不含正文）
    // ─── 上手清单（第 46 批，主文 §5-5）：按“自己建的事项 / 自己导入的材料 / 自己发起的任务 / 这些任务的成果”判断四步做没做；示例事项不算 ───
    "guide.progress": (_p, id) => {
      // 第 73 批：第 1 步“建事项”按“我在其中、未删除的事项”算（含同事把我加进的团队共享事项——他已有事项可办）；
      // created_matters = 其中我自己建的，shared_matters = 同事建、把我加进来的
      const own = db.all<{ matter_id: string; created_by: string }>(
        `SELECT m.matter_id, m.created_by FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
          WHERE m.tenant_id = ? AND m.lifecycle <> 'purged'
            AND m.matter_id NOT IN (SELECT matter_id FROM sample_matters WHERE removed_at IS NULL)
          ORDER BY m.created_at DESC`,
        [id.userId, id.tenantId],
      );
      const createdByMe = own.filter((m) => m.created_by === id.userId).length;
      const notSample = `matter_id NOT IN (SELECT matter_id FROM sample_matters WHERE removed_at IS NULL)`;
      const docs = db.get<{ n: number; matter_id: string | null }>(
        `SELECT COUNT(*) AS n, MAX(matter_id) AS matter_id FROM document_versions WHERE tenant_id = ? AND uploaded_by = ? AND ${notSample}`,
        [id.tenantId, id.userId],
      );
      const runs = db.all<{ run_id: string; matter_id: string }>(
        `SELECT run_id, matter_id FROM runs WHERE tenant_id = ? AND created_by = ? AND ${notSample} ORDER BY created_at DESC LIMIT 1`,
        [id.tenantId, id.userId],
      );
      const runCount = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE tenant_id = ? AND created_by = ? AND ${notSample}`, [id.tenantId, id.userId])?.n ?? 0;
      const art = db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM artifact_versions a JOIN runs r ON r.run_id = a.run_id
          WHERE a.tenant_id = ? AND r.created_by = ? AND a.status NOT IN ('superseded','withdrawn') AND a.${notSample}`,
        [id.tenantId, id.userId],
      )?.n ?? 0;
      // 第 75 批（D-331）：上手五步里的“选法律方法”与“交付成果”。
      // 带方法的任务 = 业务场景卡（非自由描述的 a1）或输入里指定了方法（input_snapshot.skill）；
      // 交付 = 本人任务的成果被复核签发（approved / issued）或导出过：保存到本机（artifact.saved，桌面“下载 Word / Excel”）、
      // 导出 PDF（artifact.print_pdf）、还原真名的导出（artifact.exported）——集成走查补：原先只认最后一种，普通导出不算交付
      const methodRuns =
        db.get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM runs WHERE tenant_id = ? AND created_by = ? AND ${notSample} AND (scenario <> 'a1.agent_task' OR input_snapshot LIKE '%"skill":"%')`,
          [id.tenantId, id.userId],
        )?.n ?? 0;
      const delivered =
        db.get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM artifact_versions a JOIN runs r ON r.run_id = a.run_id
            WHERE a.tenant_id = ? AND r.created_by = ? AND a.${notSample}
              AND (a.status IN ('approved','issued')
                   OR EXISTS (SELECT 1 FROM audit_events e WHERE e.action IN ('artifact.exported','artifact.saved','artifact.print_pdf') AND e.object_id = a.artifact_version_id AND e.actor_id = ?))`,
          [id.tenantId, id.userId, id.userId],
        )?.n ?? 0;
      return {
        firm: config.firmSlug,
        user: config.userSlug,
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
      const rows = db.all<{ run_id: string; matter_id: string; matter_title: string; scenario: string; status: string; updated_at: string; input_snapshot: string | null; local: number }>(
        `SELECT r.run_id, r.matter_id, m.title AS matter_title, r.scenario, r.status, r.updated_at, r.input_snapshot, CASE WHEN ${localRunSql("r")} THEN 1 ELSE 0 END AS local
           FROM runs r JOIN matters m ON m.matter_id = r.matter_id
           JOIN open_matter_members mm ON mm.matter_id = r.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
          WHERE r.tenant_id = ? AND m.lifecycle <> 'purged'
          ORDER BY r.updated_at DESC LIMIT ?`,
        [keyctx.device.deviceId, id.userId, id.tenantId, limit],
      );
      const waiting = db.all<{ run_id: string; matter_id: string }>(
        `SELECT r.run_id, r.matter_id FROM runs r JOIN open_matter_members mm ON mm.matter_id = r.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
          WHERE r.tenant_id = ? AND r.status IN ('waiting_approval','waiting_input') AND ${localRunSql("r")} ORDER BY r.updated_at DESC LIMIT 50`,
        [id.userId, id.tenantId, keyctx.device.deviceId],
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
      if (db.get(`SELECT 1 AS x FROM artifact_review_state LIMIT 1`)) await warmRoster(id);
      const rows = db.all(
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
      const pending = rows.map(({ submitted_by, ...r }) => ({ ...r, submitted_by_name: submitted_by && submitted_by !== id.userId ? realNameOf(submitted_by, id.tenantId) : null }));
      // 第 74 批 FX9（A·P3-2）：我提交、被同事退回的成果（首页“某某退回了 1 份”）；只列我仍在册的事项
      const mine = new Set(db.all<{ matter_id: string }>(`SELECT matter_id FROM open_matter_members WHERE user_id = ? AND removed_at IS NULL`, [id.userId]).map((r) => r.matter_id));
      const returned = returnedToMe(db, id.userId)
        .filter((r) => mine.has(r.matter_id))
        .map((r) => ({ artifact_version_id: r.artifact_version_id, matter_id: r.matter_id, filename: r.filename, kind: r.kind, returned_at: r.returned_at, returned_by_name: realNameOf(r.returned_by, id.tenantId), note: r.return_note }));
      return { pending, count: pending.length, returned };
    },

    // ─── 专业数据库检索（第 77 批 D-374：本事项的检索任务；结果只在本机） ───
    "research.jobs": (p, id) => {
      const mid = String(p?.matter_id ?? "");
      requireMatterAccess(db, mid, id);
      const rj = deps.research?.() ?? null;
      if (!rj) return { configured: false, jobs: [] };
      const jobs = rj.list(mid, 50).map((j) => ({
        job_id: j.job_id,
        status: j.status,
        summary: j.summary,
        sources: j.sources,
        created_at: j.created_at,
        finished_at: j.finished_at,
        error: j.error,
        artifact_id: j.artifact_id,
        run_id: j.run_id,
        counts: j.result
          ? {
              ok: j.result.records.filter((r) => r.status === "ok").length,
              empty: j.result.records.filter((r) => r.status === "empty").length,
              error: j.result.records.filter((r) => r.status === "error").length,
            }
          : null,
        fees: j.fees,
        usage: j.usage,
        problems: j.problems.length,
      }));
      return { configured: true, jobs };
    },
    "research.cancel": async (p, id) => {
      const mid = String(p?.matter_id ?? "");
      requireMatterWriter(db, mid, id);
      const rj = deps.research?.() ?? null;
      if (!rj) throw new DomainError("not_found", "本机没有配置专业数据库检索", 404);
      const v = await rj.cancel(mid, String(p?.job_id ?? ""), { tid: id.tenantId, uid: id.userId, mid });
      if (!v) throw new DomainError("not_found", "检索任务不存在", 404);
      audit(db, id, "research.cancelled", "research_job", v.job_id, sha256Hex(JSON.stringify({ job_id: v.job_id, status: v.status })), keyctx);
      return { status: v.status };
    },

    // ─── 律所自有订阅的专业数据库（第 78 批 D-378：本人用本所订阅账号授权；令牌只在本档案工作区） ───
    "prodb.status": () => {
      const svc = deps.prodb?.() ?? null;
      return { configured: !!svc, items: svc ? svc.status() : [] };
    },
    "prodb.connect": async (p, id) => {
      const svc = deps.prodb?.() ?? null;
      if (!svc) throw new DomainError("not_found", "本机没有启用专业数据库连接", 404);
      const source = String(p?.source ?? "");
      if (source !== "pkulaw" && source !== "wkinfo") throw new DomainError("validation", "不认识的数据库", 422);
      const r = await svc.begin(source);
      audit(db, id, "prodb.connect_started", "prodb_connection", source, sha256Hex(source), keyctx);
      return r;
    },
    "prodb.cancel": (p) => {
      const source = String(p?.source ?? "");
      if (source === "pkulaw" || source === "wkinfo") deps.prodb?.()?.cancel(source);
      return { ok: true };
    },
    "prodb.check": async (p) => {
      const svc = deps.prodb?.() ?? null;
      if (!svc) throw new DomainError("not_found", "本机没有启用专业数据库连接", 404);
      const source = String(p?.source ?? "");
      if (source !== "pkulaw" && source !== "wkinfo") throw new DomainError("validation", "不认识的数据库", 422);
      return svc.check(source);
    },
    "prodb.disconnect": async (p, id) => {
      const svc = deps.prodb?.() ?? null;
      if (!svc) throw new DomainError("not_found", "本机没有启用专业数据库连接", 404);
      const source = String(p?.source ?? "");
      if (source !== "pkulaw" && source !== "wkinfo") throw new DomainError("validation", "不认识的数据库", 422);
      const r = await svc.disconnect(source);
      audit(db, id, "prodb.disconnected", "prodb_connection", source, sha256Hex(JSON.stringify({ source, revoked: r.revoked })), keyctx);
      return r;
    },

    // ─── 通用办公（第 78 批 D-379：PPT、文档、表格、深度研究、设计；不挂事项，产出只在本机） ───
    "office.list": (_p, id) => {
      const svc = deps.office?.() ?? null;
      return { configured: !!svc, access: svc ? svc.access(id.tenantId, id.userId) : { state: "open" }, notice_version: OFFICE_NOTICE_VERSION, jobs: svc ? svc.list(id.tenantId, id.userId) : [] };
    },
    /** V55 G0②：个人第一次用通用办公，看过告知后确认一次。 */
    "office.ack_notice": (p, id) => {
      if (p?.version !== OFFICE_NOTICE_VERSION) throw validation("告知已更新，请看过新的再确认", { current_version: OFFICE_NOTICE_VERSION });
      const at = new Date().toISOString();
      db.run(`INSERT OR IGNORE INTO office_notice_acks (tenant_id, user_id, version, acked_at) VALUES (?,?,?,?)`, [id.tenantId, id.userId, OFFICE_NOTICE_VERSION, at]);
      audit(db, id, "office.notice_ack", "user", id.userId, sha256Hex(JSON.stringify({ version: OFFICE_NOTICE_VERSION })), keyctx);
      return { version: OFFICE_NOTICE_VERSION, acked_at: at };
    },
    "office.get": (p, id) => {
      const svc = deps.office?.() ?? null;
      const v = svc?.get(String(p?.job_id ?? ""), id.tenantId, id.userId) ?? null;
      if (!v) throw new DomainError("not_found", "没有这个办公任务", 404);
      return v;
    },
    // 附件暂存：主进程把律师选的文件句柄换成 path；本机抽文字核对当事人与个人标识，命中即不许附
    "office.stage": (p, id) => {
      const svc = deps.office?.() ?? null;
      if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
      if (typeof p?.path !== "string") throw new DomainError("validation", "请先选择文件", 400);
      return svc.stage({ path: p.path, ...(typeof p?.filename === "string" ? { filename: p.filename } : {}) }, id.tenantId, id.userId);
    },
    "office.start": async (p, id) => {
      assertNotRevokedForExport("通用办公");
      const svc = deps.office?.() ?? null;
      if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
      const v = await svc.start({ mode: p?.mode, prompt: p?.prompt, stage_ids: p?.stage_ids }, id.tenantId, id.userId);
      audit(db, id, "office.started", "office_job", v.job_id, sha256Hex(JSON.stringify({ job_id: v.job_id, mode: v.mode, turn: 1 })), keyctx);
      return v;
    },
    "office.message": async (p, id) => {
      assertNotRevokedForExport("通用办公");
      const svc = deps.office?.() ?? null;
      if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
      const v = await svc.message(String(p?.job_id ?? ""), { prompt: p?.prompt, stage_ids: p?.stage_ids }, id.tenantId, id.userId);
      audit(db, id, "office.revised", "office_job", v.job_id, sha256Hex(JSON.stringify({ job_id: v.job_id, turn: v.turn })), keyctx);
      return v;
    },
    "office.close": async (p, id) => {
      const svc = deps.office?.() ?? null;
      if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
      const v = await svc.close(String(p?.job_id ?? ""), id.tenantId, id.userId);
      audit(db, id, "office.closed", "office_job", v.job_id, sha256Hex(v.job_id), keyctx);
      return v;
    },
    "office.remove": async (p, id) => {
      const svc = deps.office?.() ?? null;
      if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
      const jobId = String(p?.job_id ?? "");
      const r = await svc.remove(jobId, id.tenantId, id.userId);
      audit(db, id, "office.removed", "office_job", jobId, sha256Hex(jobId), keyctx);
      return r;
    },
    // 一份产出：预览图与图片给 base64；Word / Excel 给白名单 HTML（与成果预览同一渲染）；带 save_path（主进程换来的保存位置）即写到那里
    "office.file": (p, id) => {
      const svc = deps.office?.() ?? null;
      if (!svc) throw new DomainError("not_found", "本机没有启用通用办公", 404);
      const jobId = String(p?.job_id ?? "");
      // 产出文件用 output 指定（不叫 path / file：主进程会剥掉渲染进程送来的 path / save_path，只认对话框换来的）
      const f = svc.file(jobId, Number(p?.turn), String(p?.output ?? ""), id.tenantId, id.userId);
      if (p?.save_path) {
        assertNotRevokedForExport("保存通用办公文件");
        // V55 G0③：通用办公产出的文件存到本机时同样是内部稿——能加的加一行看得见的标识；PDF、图片、CSV 加不了，写在建议的文件名上（桌面端）
        const m = markInternal(f.name, f.bytes, { produceId: produceIdOf(jobId), baseline: `${jobId}:${Number(p?.turn)}` });
        const saved = writeExportFile(String(p.save_path), m.bytes, config.workspaceDir);
        audit(db, id, "office.saved", "office_job", jobId, sha256Hex(m.bytes), keyctx);
        return { filename: saved?.name ?? f.name, saved: true, size_bytes: m.bytes.byteLength };
      }
      if (p?.as === "html") {
        const lower = f.name.toLowerCase();
        try {
          if (lower.endsWith(".docx")) return { filename: f.name, kind: "docx", html: renderDocxHtml(f.bytes).html };
          if (lower.endsWith(".xlsx")) {
            const r = renderXlsxHtml(f.bytes);
            return { filename: f.name, kind: "xlsx", html: r.html, summary: { sheets: r.sheets, sheet_names: r.sheetNames } };
          }
        } catch (e) {
          throw new DomainError("unsupported_file", `文件无法预览（${(e as Error).message.slice(0, 80)}），请保存后用 Word 或 Excel 打开`, 422);
        }
        throw new DomainError("unsupported_file", "该格式不支持应用内预览", 422);
      }
      if (f.bytes.byteLength > 25 * 1024 * 1024) throw new DomainError("validation", "文件过大：请保存到本机后打开", 413);
      return { filename: f.name, size_bytes: f.bytes.byteLength, data_base64: f.bytes.toString("base64") };
    },

    // ─── 数据去向（§15.2 egress.records：只读） ───
    "egress.records": (p, id) => {
      // 第 74 批：同事电脑上写的记录（团队共享事项经同步收到）带 foreign 与发起人姓名——只读显示，不要求本机核对
      const mark = (rs: ReturnType<typeof egress.listRecords>) => rs.map((r) => ({ ...r, ...useOfRecord(r.note), ...(egressRecordForeign(db, r, keyctx.device.deviceId) ? { foreign: true, by_name: foreignByName(r.run_id ?? null) } : {}) }));
      if (p?.run_id) {
        requireRunAccess(db, String(p.run_id), id);
        return { records: mark(egress.listRecords({ runId: String(p.run_id) })) };
      }
      if (p?.matter_id) {
        requireMatterAccess(db, String(p.matter_id), id);
        return { records: mark(egress.listRecords({ matterId: String(p.matter_id) })) };
      }
      throw validation("需要 run_id 或 matter_id");
    },
    /** V55 S1：不挂事项的出站（问答、通用办公）——按账号列，只有本人看得到，只列这台电脑发出的。 */
    "egress.personal": (_p, id) => {
      const rows = db.all<{ record_id: string; note: string | null; destination_kind: string; destination_host: string; request_id: string | null; chars: number; segments: number; outcome: string; completed: number; created_at: string }>(
        `SELECT e.record_id, e.destination_kind, e.destination_host, e.request_id, e.chars, e.segments, e.pseudonym_counts, e.note, e.outcome, e.completed, e.created_at FROM egress_records e
          WHERE e.tenant_id = ? AND json_valid(e.note) AND json_extract(e.note, '$.by') = ? AND ${localEgressSql("e")} ORDER BY e.created_at DESC LIMIT 200`,
        [id.tenantId, id.userId, keyctx.device.deviceId, keyctx.device.deviceId],
      );
      return { records: rows.map((r: any) => ({ ...r, pseudonym_counts: JSON.parse(r.pseudonym_counts ?? "{}"), ...useOfRecord(r.note) })) };
    },
    /** 结果不明的出站（复核 S4-21：预写后闸门或内核中断）：待人工对账的清单（本人可见的事项）。 */
    "egress.unresolved": (p, id) => {
      const rows = db.all<{ record_id: string; matter_id: string; run_id: string | null; destination_kind: string; destination_host: string; note: string | null; created_at: string }>(
        `SELECT e.record_id, e.matter_id, e.run_id, e.destination_kind, e.destination_host, e.note, e.created_at
           FROM egress_records e JOIN matters m ON m.matter_id = e.matter_id
          WHERE e.outcome = 'unknown' AND e.tenant_id = ? AND ${localEgressSql("e")} ${p?.matter_id ? "AND e.matter_id = ?" : ""}
          ORDER BY e.created_at DESC LIMIT 200`,
        // 第 74 批：只列这台电脑写的（同事电脑上的结果不明由他在自己电脑上核对）
        p?.matter_id ? [id.tenantId, keyctx.device.deviceId, keyctx.device.deviceId, String(p.matter_id)] : [id.tenantId, keyctx.device.deviceId, keyctx.device.deviceId],
      );
      const visible = rows.filter((r) => {
        try {
          requireMatterAccess(db, r.matter_id, id);
          return true;
        } catch {
          return false;
        }
      });
      return {
        records: visible.map((r) => {
          const note = safeJson(r.note);
          return { ...r, note: undefined, purpose: note.purpose ?? null, reconcile: note.reconcile ?? "pending", resolution: note.resolution ?? null };
        }),
      };
    },
    /** 人工对账（复核 S4-21）：律师或管理员核实后登记结论（只追加结论与签名审计事件，不改写信封内的事实）。 */
    "egress.reconcile": (p, id) => {
      const recordId = String(p?.record_id ?? "");
      const resolution = p?.resolution === "confirmed_sent" || p?.resolution === "not_sent" || p?.resolution === "unknown" ? p.resolution : null;
      if (!resolution) throw validation("resolution 须为 confirmed_sent、not_sent 或 unknown");
      const row = db.get<{ matter_id: string; run_id: string | null; note: string | null; outcome: string }>(`SELECT matter_id, run_id, note, outcome FROM egress_records WHERE record_id = ? AND tenant_id = ?`, [recordId, id.tenantId]);
      if (!row) throw notFound("去向记录不存在");
      requireMatterAccess(db, row.matter_id, id);
      requireMatterWriter(db, row.matter_id, id, { allowClosed: true });
      // 第 74 批：同事电脑上写的记录只读——是否发出只有他的电脑知道，不在这台电脑上登记结论
      if (egressRecordForeign(db, { record_id: recordId, run_id: row.run_id }, keyctx.device.deviceId)) {
        throw new DomainError("conflict", "这条记录是同事电脑上发起的任务留下的：是否已发出以他电脑上的记录为准，不用在这台电脑上核对", 409, { reason: "foreign_record" });
      }
      if (row.outcome !== "unknown") throw validation("只有结果不明的记录需要对账");
      const prev = safeJson(row.note);
      // 已有结论时须显式改判（override），历次结论保留在备注与签名审计链中
      if (prev.reconcile === "done" && p?.override !== true) throw validation("该记录已登记对账结论；如需改判请明确 override");
      const history = Array.isArray(prev.reconcile_history) ? prev.reconcile_history : [];
      if (prev.reconcile === "done") history.push({ resolution: prev.resolution, resolved_by: prev.resolved_by, resolved_at: prev.resolved_at });
      const note = { ...prev, reconcile: "done", resolution, resolved_by: id.userId, resolved_at: nowIso(), ...(history.length ? { reconcile_history: history } : {}) };
      db.run(`UPDATE egress_records SET note = ? WHERE record_id = ?`, [JSON.stringify(note), recordId]);
      audit(db, id, "egress.reconciled", "egress_record", recordId, sha256Hex(JSON.stringify({ record_id: recordId, resolution })), keyctx);
      return { ok: true };
    },

    // ─── 内核状态（「连接」页与底栏：模型通道、存储位置、队列） ───
    /** 方法模板（Kimi Code Skills）：已验签、会在开放任务中提供给 Agent 的方法模板清单。 */
    "skills.list": () => {
      const sk = deps.skills;
      if (!sk) return { ok: false, reason: "未配置方法模板包", skills: [] };
      if (!sk.ok) return { ok: false, reason: sk.reason, skills: [] };
      return {
        ok: true,
        content_sha256: sk.contentSha256,
        skills: sk.skills.map((x) => ({ id: x.id, title: x.title, description: x.description, version: x.version, tier: x.tier, lines: x.lines, not_for: x.not_for ?? [], origin: x.origin ?? null, license: x.license ?? null })),
      };
    },

    /** V55 §4.2：这个方法在这个事项上还缺什么（开始面板上的一句）。 */
    "skills.needs": (p, id) => {
      const mid = String(p?.matter_id ?? "");
      requireMatterAccess(db, mid, id);
      const x = deps.skills?.ok ? deps.skills.skills.find((s) => s.id === String(p?.skill ?? "")) : undefined;
      return { missing: needsOf(db, mid, x?.needs).filter((n) => !n.met).map((n) => ({ key: n.key, text: n.text })) };
    },

    // ─── 连接检测（第 52 批（IP 部署）；设置 → 备份与安全 → 检测连接）：给所内 IT 分清证书问题与断网 ───
    // 闸门按与真实流量相同的钉住集与演示 CA 对各中软上游 GET /healthz（不带凭据、不放宽任何证书校验）；只回分类、主机与端口、耗时、钉住短前缀
    "connection.diagnose": async (_p, _id) => {
      if (!gate) return diagnoseView({ ok: false, reason: "gate_not_configured" });
      return diagnoseView(await gate.probe());
    },

    "kernel.status": (_p, id) => {
      // 端点由出站闸门转发（v9 第 04 篇 §5.1）：标准 = 法律模型网关；自带密钥与私有端点直连；内核本身不持有上游地址与密钥
      const up = gate?.upstreams;
      const endpoints = { standard: !!up?.model, byok: !!up?.byok, private: !!up?.private };
      return {
        version: "v5.0.0-g0",
        // 安装包版本（主进程经 ZR_APP_VERSION 给出；开发形态为 null）与开通时的律所名称：律师层显示用（Z3 #20、#30）
        app_version: config.env.ZR_APP_VERSION ?? null,
        // 第 46 批：安装形态（trial = 试用版安装包；release = 正式安装包；dev = 开发形态）——界面据此不对试用客户写“开发形态”
        edition,
        firm_name: config.activation?.firm_name ?? null,
        workspace_dir: config.workspaceDir,
        firm: config.firmSlug,
        user: config.userSlug,
        tenant_id: id.tenantId,
        user_id: id.userId,
        // 本机成员角色（设置页据此显示“管理”；内核仍按角色逐个方法核验，界面显示与否不是授权依据）
        // 共享文件夹同步是否配置（“数据去向说明”如实列出团队共享；复核 S6A-02）
        sync_configured: !!config.syncShareDir,
        member_role: db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId])?.role ?? null,
        model_routes: broker.routeAliases(),
        // 第 47 批：问答输入框的模型选择（K3 / K2.6；只列本机模型路由配置了的；default = 不选时用的）
        model_choices: deps.qa?.modelChoices() ?? [],
        model_provider: config.env.ZR_MODEL_PROVIDER ?? "mock",
        // 演示示例事项开关（首页据此决定是否放入示例；正式产品恒为 false）
        demo_samples: config.demoSamples,
        endpoints_configured: endpoints,
        queue: queue.stats(),
        log_level: slog.currentLevel(),
        local_server: {
          // 探针 2「遥测/更新/远程控制零外连」：落在端点白名单（/healthz、/v1/models、/mcp、/v1/chat/completions）之外的请求计数
          rejected_path_requests: localStats.rejectedPathRequests,
          rejected_paths: localStats.rejectedPaths,
          rejected_tool_calls: localStats.rejectedToolCalls,
        },
        ocr: {
          available: ocrReady({ ocrModelPaths, mockOcr: parseMock }),
          mock_engine: parseMock,
          note: ocrReady({ ocrModelPaths, mockOcr: parseMock }) ? "本机 OCR 就绪（PP-OCRv5 mobile，全程本机零外发）" : "本机 OCR 未就绪（模型缺失：npm run fetch:ocr-models）；扫描/图片页将按 unreadable 如实标记，不伪造文本",
        },
        lawdb_package: lawdb.packageVersion,
        // V55 恢复第 9 项：能不能用系统听写——律所允许，或这是个人空间（由本人决定）；本人还要在这台电脑上打开
        dictation_allowed: (deps.governance?.dictationAllowed() ?? false) || deps.account?.meta?.()?.workspace_kind === "personal",
        // 控制面与律所治理（阶段 6）：模式、生效策略、许可与退出模式、告警（不含任何令牌）
        control_plane: { ...(deps.governance?.status() ?? { mode: "local_dev" }), last_sync: deps.controlPlane?.lastSync ?? null },
        // 第 44 批：账号登录状态（不含令牌）
        account: (() => {
          const s = deps.account?.session() ?? null;
          const raw = deps.account?.problem() ?? null;
          // 第 69 批（V43）：这台电脑在云端已被移除（本人在别的电脑上移除，或管理员移除）时，要重新登录的原因如实写 device_revoked——
          // 原来按会话失效报“登录已过期”，律师照常重登却被拒，看到的是“被律所停用”
          const problem = raw && deps.governance?.exitMode()?.code === "device_revoked" ? "device_revoked" : raw;
          // 第 64 批：退出登录后会话已删，last_email 给重新登录页预填（不含令牌）
          return deps.account ? { logged_in: !!s && !problem, email: s?.email ?? null, name: s?.name ?? null, login_required: !!problem, reason: problem, last_email: deps.account.last?.()?.email ?? null, ...(!problem && s?.device_pending ? { device_authorization: { state: "pending", reason: s.device_pending } } : {}) } : null;
        })(),
        egress_gate: gate
          ? {
              socket: gate.socketPath,
              // 闸门按需拉起：没有出站任务时可以未运行
              running: gate.running,
              routes: gate.routes(),
              search_configured: !!up?.search,
              // 第 9 批 S13：支持服务（诊断包上传）是否配置、律所是否允许
              support_configured: !!up?.support,
              // 期限提醒（第 10 批 S9）：通知服务地址已配置且接入了控制面（凭据由控制面签发）
              notify_configured: !!up?.notify && !!deps.controlPlane,
              support_upload_allowed: deps.governance?.supportUploadAllowed() ?? false,
              // 共享中继（第 11 批 S11）：中继地址已配置且接入了控制面；律所策略是否允许另列
              relay_configured: !!up?.relay && !!deps.controlPlane,
              share_relay_allowed: deps.governance?.shareRelayAllowed() ?? false,
              fetch: up?.fetch ?? "disabled",
              fetch_allowlist_size: gate.fetchAllowlist.length,
              stats: { ...gate.stats },
              // 各上游连接是否加密与钉住（审计 S5）：pinned 已核对内置公钥 / tls 只做证书校验 / insecure_loopback 开发形态本机 / invalid 拒绝发出
              transport: Object.fromEntries(Object.entries(upstreamTransport(gate.upstreams)).map(([k, v]) => [k, v.state === "invalid" ? `invalid:${v.reason}` : v.state])),
              // 第 04 篇 §5.1：唯一出口的强度如实分级——当前为应用层约束（OS 出站规则为律所 IT 可选加装）
              sole_exit: "应用层约束",
              // 结果不明的出站（复核 S4-21）：进入人工对账
              // 第 74 批：只数这台电脑写的（同事任务的记录经同步收到，不要求本机核对）
              unresolved:
                db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM egress_records e WHERE e.tenant_id = ? AND e.outcome = 'unknown' AND json_extract(e.note, '$.reconcile') = 'pending' AND ${localEgressSql("e")}`, [
                  id.tenantId,
                  keyctx.device.deviceId,
                  keyctx.device.deviceId,
                ])?.n ?? 0,
            }
          : null,
        // 第 73 批（D-309，契约 §2.6）：同事之间同步到期前 7 天提醒（侧栏与团队页）；没开通、开发形态或还早为 null。
        // 第 74 批（D-319）：已过期时仍给出（state: "expired"）——管理员侧栏不再在过期那一刻失去提醒；成员一侧同样据此提示“请提醒管理员续期”
        share_relay_expiring: shareRelayReminderView(),
        // 第 74 批（D-319）：管理员电脑上“另一位管理员已发起开通 / 续期，等你确认”（律所版门限 2；按需取草稿、缓存、限频；不自动签）
        share_relay_pending_signature: pendingSignatureView(id),
        note: config.env.ZR_MODEL_PROVIDER === "mock" || !config.env.ZR_MODEL_PROVIDER ? "当前为离线 mock 提供方：模型推理在本机模拟，无网络外发" : "真实模型链路：出站一律经出站闸门进程（唯一出口）",
      };
    },

    // ─── 令牌化工作区（v9 第 02 篇 §8.3–§8.4）：当事人词典与还原（还原只给可信界面渲染与文书导出） ───
    "matters.parties.list": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      return { parties: tokens.listParties(matter.matter_id), full_pseudonym: tokens.fullPseudonym(matter.matter_id) };
    },
    "matters.parties.upsert": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      try {
        tokens.upsertParty(matter.matter_id, { name: String(p?.name ?? ""), kind: p?.kind, aliases: Array.isArray(p?.aliases) ? p.aliases : [], role: p?.role ?? null }, id.userId);
      } catch (e) {
        throw validation((e as Error).message);
      }
      // 词典变更影响出站令牌化：策略版本递增（审计入签名链，只记摘要）
      db.run(`UPDATE matters SET policy_version = policy_version + 1 WHERE matter_id = ?`, [matter.matter_id]);
      // 审计只记动作与条目数（审查 S4-14：姓名熵低，未加盐的哈希可字典还原）
      audit(db, id, "matter.parties.upsert", "matter", matter.matter_id, sha256Hex(JSON.stringify({ op: "upsert", kind: p?.kind === "person" ? "person" : "org", entries: tokens.listParties(matter.matter_id).length })), keyctx);
      return { parties: tokens.listParties(matter.matter_id) };
    },
    /** 别名处置（复核 S4-20）：确认学得的别名、驳回学得的别名或停用自动派生的字号、撤销停用。 */
    "matters.parties.alias": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      const action = p?.action === "confirm" || p?.action === "reject" || p?.action === "restore" ? p.action : null;
      if (!action) throw validation("action 须为 confirm、reject 或 restore");
      let changed: boolean;
      try {
        changed = tokens.aliasAction(matter.matter_id, String(p?.name ?? ""), String(p?.alias ?? ""), action, id.userId);
      } catch (e) {
        throw validation((e as Error).message);
      }
      if (changed) {
        db.run(`UPDATE matters SET policy_version = policy_version + 1 WHERE matter_id = ?`, [matter.matter_id]);
        audit(db, id, `matter.parties.alias_${action}`, "matter", matter.matter_id, sha256Hex(JSON.stringify({ op: action, entries: tokens.listParties(matter.matter_id).length })), keyctx);
      }
      return { changed, parties: tokens.listParties(matter.matter_id) };
    },
    "matters.parties.remove": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      const removed = tokens.removeParty(matter.matter_id, String(p?.name ?? ""));
      if (removed) {
        db.run(`UPDATE matters SET policy_version = policy_version + 1 WHERE matter_id = ?`, [matter.matter_id]);
        audit(db, id, "matter.parties.remove", "matter", matter.matter_id, sha256Hex(JSON.stringify({ op: "remove", entries: tokens.listParties(matter.matter_id).length })), keyctx);
      }
      return { removed, parties: tokens.listParties(matter.matter_id) };
    },
    /**
     * 结构化补丁（第 02 篇 §8.4）：{document_version_id, patches: [{anchor, expected_text_hash, proposed_text, occurrence?, paragraph_hint?, comment?}]}，
     * 锚点与新文本为事项令牌形态（Agent 产出原样）；内核核对版本与锚点、还原代号后在原件副本上生成原生修订（草稿成果）；任一冲突整体返回预览。
     */
    // ─── 审查工作台（2026-10-13 审计 D2 / UIUX P0-3）：风险卡逐张决定 → 只把接受的卡写成原生修订；事实时间线由律师确认 ───
    // 文字为令牌形态，界面按 matters.tokens.restore 还原显示；律师改写的条款为原文
    "riskcards.list": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const cards = listRiskCards(db, matter.matter_id, { run_id: p?.run_id, document_version_id: p?.document_version_id, status: p?.status });
      // 按页解析的材料（PDF 等）给出页码，卡片显示“第 x 条 · 第 y 页”（余项续复核 RC-B-18）
      const pages = typeof p?.document_version_id === "string" && p.document_version_id ? cardPages({ db, blobs, ...(tokens ? { tokens } : {}) }, matter.matter_id, p.document_version_id, cards) : new Map<string, number>();
      // Word 表格里的条款（v9.4 第 21 批，C1 §2 第 8 项）：卡片显示“表 2 第 3 行第 2 列（单价）”
      const cells = typeof p?.document_version_id === "string" && p.document_version_id ? cardCells({ db, blobs, ...(tokens ? { tokens } : {}) }, matter.matter_id, p.document_version_id, cards) : new Map<string, string>();
      return {
        cards: pages.size || cells.size ? cards.map((c) => ({ ...c, ...(pages.has(c.card_id) ? { page: pages.get(c.card_id) } : {}), ...(cells.has(c.card_id) ? { cell: cells.get(c.card_id) } : {}) })) : cards,
        progress: riskCardProgress(cards),
      };
    },
    "riskcards.decide": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      // 照本所范本改时带进来的【当事人】等占位符：换成本合同的写法前不能保存（复核 Q6-12，原来只在界面挡）
      if (p?.decision === "modify" && typeof p?.final_text === "string" && TEMPLATE_PLACEHOLDER.test(p.final_text)) {
        throw validation(`修改后的文字里还有${TEMPLATE_PLACEHOLDER.exec(p.final_text)![0]}这类范本占位符：请换成本合同的写法后再保存`);
      }
      const card = decideRiskCard(db, matter.matter_id, id.userId, { card_id: p?.card_id, decision: p?.decision, final_text: p?.final_text, level: p?.level });
      // 审计只记卡号与决定（不记条款文字）
      audit(db, id, "riskcard.decided", "risk_card", card.card_id, sha256Hex(JSON.stringify({ decision: card.status, level: card.status === "accepted" ? card.chosen_level : null })), keyctx);
      return { card };
    },
    // 批量接受与撤回本批（v9.4 第 20 批，C1 §2.2 第 5 条）：边界由内核把关（只收提示级与前后不一致类）；审计只记卡数
    "riskcards.decide_batch": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      const r = decideBatch(db, matter.matter_id, id.userId, { card_ids: p?.card_ids, action: p?.action, batch: p?.batch });
      audit(db, id, "riskcard.batch_decided", "matter", matter.matter_id, sha256Hex(JSON.stringify({ action: p?.action, accepted: r.accepted.length, undone: r.undone.length, refused: r.refused.length })), keyctx);
      return r;
    },
    // 对方改动模式（v9.4 第 20 批，C1 §2.2 第 7 条）：只读；文字为令牌形态
    "riskcards.counter_changes": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      return counterChanges({ db, blobs, tokens, lawdb }, { matter_id: matter.matter_id, document_version_id: String(p?.document_version_id ?? ""), run_id: typeof p?.run_id === "string" ? p.run_id : null, baseline_document_version_id: typeof p?.baseline_document_version_id === "string" && p.baseline_document_version_id ? p.baseline_document_version_id : null });
    },
    // 缺失卡误报：驳回并记住材料里实际的说法（C1 §2.2 第 2 条）；审计不记说法文字
    "riskcards.reject_missing": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      const r = rejectMissingCard({ db, blobs, ...(tokens ? { tokens } : {}), lawdb }, { tenantId: matter.tenant_id, matterId: matter.matter_id, userId: id.userId }, { card_id: p?.card_id, term: p?.term });
      audit(db, id, "riskcard.decided", "risk_card", r.card.card_id, sha256Hex(JSON.stringify({ decision: "rejected", remembered: !!r.remembered })), keyctx);
      return r;
    },
    // 律师改风险卡的性质（复核 RB16B-03）：审计只记卡号与新性质
    "riskcards.set_nature": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      const card = setRiskCardNature(db, matter.matter_id, { card_id: p?.card_id, nature: p?.nature });
      audit(db, id, "riskcard.nature_set", "risk_card", card.card_id, sha256Hex(JSON.stringify({ nature: card.nature })), keyctx);
      return { card };
    },
    // 工作台“接受后”预览（余项续复核 RC-B-01）：与生成修订稿同一套定位与重叠检查，只读、不登记成果、不写审计（每次决定后都会刷新）
    "riskcards.preview_redline": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      return previewRedlineFromCards({ db, blobs, tokens, lawdb }, { matter_id: matter.matter_id, document_version_id: String(p?.document_version_id ?? ""), run_id: typeof p?.run_id === "string" ? p.run_id : null });
    },
    "riskcards.redline": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      // V55 G0③、06 §5.8：工作台出的一律是内部版；清洁稿与对外版走成果页同一个导出流程（卡片全部决定完、修改全部处理、签发之后）
      if (p?.audience === "external") throw new DomainError("validation", "对外版不在这里生成：先生成修订稿，再到成果页签发后导出对外版（可选清洁稿，或带修订痕迹的稿）", 422, { reason: "export_flow" });
      const r = buildRedlineFromCards(
        { db, blobs, tokens, lawdb },
        {
          matter_id: matter.matter_id,
          document_version_id: String(p?.document_version_id ?? ""),
          run_id: typeof p?.run_id === "string" ? p.run_id : null,
          skip_card_ids: Array.isArray(p?.skip_card_ids) ? p.skip_card_ids.map(String) : [],
          created_by: id.userId,
          author: redlineAuthorOf(db, id.tenantId, "internal", config.activation?.firm_name ?? null),
        },
      );
      const byIndex = new Map(r.cards.map((c) => [c.index, c.card_id]));
      const conflicts = r.result.status === "preview" ? r.result.conflicts.map((c) => ({ ...c, card_id: byIndex.get(c.index) ?? null })) : [];
      audit(db, id, r.result.status === "applied" ? "riskcards.redline_applied" : "riskcards.redline_preview", "document_version", String(p?.document_version_id ?? ""), sha256Hex(JSON.stringify({ cards: r.cards.length, skipped: r.skipped.length, status: r.result.status })), keyctx);
      return r.result.status === "applied"
        ? { status: "applied", artifact_version_id: r.result.artifact_version_id, filename: r.result.filename, applied: r.result.applied, skipped: r.skipped, no_insert_point: r.no_insert_point }
        : { status: "preview", reason: r.result.reason, conflicts, skipped: r.skipped, no_insert_point: r.no_insert_point };
    },
    // 导出审查意见表（C1 §2.2 第 8 条）：草稿成果，下载时还原代号；审计只记卡数
    "riskcards.export_table": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      const r = exportReviewTable(
        { db, blobs, tokens, lawdb },
        {
          matter_id: matter.matter_id,
          ...(typeof p?.document_version_id === "string" && p.document_version_id ? { document_version_id: p.document_version_id } : p?.document_version_id === null ? { document_version_id: null } : {}),
          run_id: typeof p?.run_id === "string" ? p.run_id : null,
          created_by: id.userId,
          format: p?.format === "docx" ? "docx" : "xlsx",
        },
      );
      audit(db, id, "riskcards.table_exported", "artifact_version", r.artifact_version_id, sha256Hex(JSON.stringify({ rows: r.rows })), keyctx);
      return r;
    },
    // 表格审阅（v9.4 第 19 批 C-01）：律师建表、逐格核；Agent 经 table.get / table.fill 填；文字为令牌形态，界面还原显示
    "tables.templates": () => ({ templates: TABLE_TEMPLATES }),
    "tables.list": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      return { tables: listTables(db, matter.matter_id) };
    },
    "tables.create": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      const table = createTable(db, { tenant_id: matter.tenant_id, matter_id: matter.matter_id, template: p?.template, columns: p?.columns, document_version_ids: p?.document_version_ids, title: p?.title, created_by: id.userId });
      audit(db, id, "review_table.created", "review_table", table.table_id, sha256Hex(JSON.stringify({ template: table.template, docs: table.document_version_ids.length, columns: table.columns.length })), keyctx);
      return { table };
    },
    "tables.get": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const t = getTable(db, matter.matter_id, String(p?.table_id ?? ""));
      // 格子引文的页码（v9.4 第 22 批）：PDF 等按页解析的材料
      const pages = quotePages({ db, blobs, ...(tokens ? { tokens } : {}) }, matter.matter_id, t.cells.filter((c) => c.quote).map((c) => ({ key: `${c.document_version_id}|${c.col_key}`, document_version_id: c.document_version_id, quote: c.quote })));
      return { ...t, cells: t.cells.map((c) => (pages.has(`${c.document_version_id}|${c.col_key}`) ? { ...c, page: pages.get(`${c.document_version_id}|${c.col_key}`) } : c)) };
    },
    "tables.decide_cell": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      const cell = decideCell(db, matter.matter_id, id.userId, { table_id: p?.table_id, cell_id: p?.cell_id, document_version_id: p?.document_version_id, column: p?.column, decision: p?.decision, value: p?.value, expected_updated_at: p?.expected_updated_at });
      // 审计只记格子号与决定（不记值）
      audit(db, id, "review_cell.decided", "review_cell", cell.cell_id, sha256Hex(JSON.stringify({ state: cell.state })), keyctx);
      return { cell };
    },
    "tables.export": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      const r = exportTable({ db, blobs, tokens }, matter.matter_id, String(p?.table_id ?? ""), id.userId);
      audit(db, id, "review_table.exported", "artifact_version", r.artifact_version_id, sha256Hex(JSON.stringify({ rows: r.rows })), keyctx);
      return r;
    },
    // 表格审阅残余（v9.4 第 20 批，C1 §3.3）：自建列、格子看原文、推为事实、据此起草、台账设提醒
    "tables.add_column": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      const table = addColumn(db, matter.matter_id, String(p?.table_id ?? ""), { label: p?.label, hint: p?.hint, format: p?.format, options: p?.options, when: p?.when });
      audit(db, id, "review_table.column_added", "review_table", table.table_id, sha256Hex(JSON.stringify({ columns: table.columns.length })), keyctx);
      return { table };
    },
    "tables.remove_column": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      const table = removeColumn(db, matter.matter_id, String(p?.table_id ?? ""), String(p?.column ?? ""), p?.confirm === true);
      audit(db, id, "review_table.column_removed", "review_table", table.table_id, sha256Hex(JSON.stringify({ columns: table.columns.length })), keyctx);
      return { table };
    },
    "tables.cell_context": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      return cellContext({ db, blobs, ...(tokens ? { tokens } : {}) }, matter.matter_id, String(p?.table_id ?? ""), String(p?.cell_id ?? ""));
    },
    "tables.push_facts": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      const r = pushCellsToFacts({ db, blobs, ...(tokens ? { tokens } : {}) }, { tenantId: matter.tenant_id, matterId: matter.matter_id, userId: id.userId }, String(p?.table_id ?? ""), p?.cell_ids);
      audit(db, id, "review_table.facts_pushed", "review_table", String(p?.table_id ?? ""), sha256Hex(JSON.stringify(r)), keyctx);
      return r;
    },
    "tables.draft": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      const r = draftFromTable({ db, blobs, tokens }, matter.matter_id, String(p?.table_id ?? ""), id.userId);
      audit(db, id, "review_table.drafted", "artifact_version", r.artifact_version_id, sha256Hex(JSON.stringify({ open: r.open })), keyctx);
      return r;
    },
    "tables.reminder_candidates": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      return { candidates: ledgerReminderCandidates(db, matter.matter_id, String(p?.table_id ?? ""), localToday()) };
    },
    // 起草前的论点与依据（v9.4 第 19 批 C-04）：任务页逐条确认；文字为令牌形态，界面还原显示
    "outlines.list": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      return { outlines: listOutlines(db, matter.matter_id, { run_id: p?.run_id }) };
    },
    "outlines.decide": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      // confirm_facts（第 28 批）：同一事务里先确认留下的论点引用的待确认事实，再确认提纲，提纲里的事实状态随之刷新
      const { outline, factIds } = db.tx(() => {
        const ids = p?.confirm_facts === true ? outlineFactsToConfirm(db, matter.matter_id, p?.outline_id, p?.decisions) : [];
        for (const fid of ids) decideFact(db, matter.matter_id, id.userId, { fact_id: fid, decision: "confirm" });
        const o = decideOutline(db, matter.matter_id, id.userId, { outline_id: p?.outline_id, decisions: p?.decisions, note: p?.note });
        if (ids.length > 0) refreshOutlineFacts(db, o.outline_id);
        return { outline: ids.length > 0 ? (listOutlines(db, matter.matter_id, { run_id: o.run_id ?? undefined }).find((x) => x.outline_id === o.outline_id) ?? o) : o, factIds: ids };
      });
      for (const fid of factIds) {
        markFactWrite(db, matter.matter_id, fid);
        audit(db, id, "fact.decided", "fact", fid, sha256Hex(JSON.stringify({ status: "confirmed", via: "outline" })), keyctx);
      }
      // 第 74 批（D-327）：团队共享事项里论点的确认随同步发给同事
      if (matter.collab_scope === "team") markLocalWrite(db, "argument_outlines", outline.outline_id);
      // 审计只记提纲号与留删计数（不记论点文字）
      const d = outline.decisions ?? [];
      audit(db, id, "outline.confirmed", "argument_outline", outline.outline_id, sha256Hex(JSON.stringify({ kept: d.filter((x) => x.keep).length, dropped: d.filter((x) => !x.keep).length, edited: d.filter((x) => x.claim).length, facts_confirmed: factIds.length })), keyctx);
      return { outline, facts_confirmed: factIds.length };
    },
    // 事项待办（v9.4 第 20 批，C1 §3.2）：手工待办 + 从任务与成果推出的待办；文字为律师原文，审计不记文字
    // 统一待核清单（v9.4 第 21 批，主文 §6.4）：事实、审阅表、审查意见、论点、成果未决项、引用逐条决定，一处列全
    "matters.pending_checks": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const checks = pendingChecks(db, matter.matter_id);
      for (const a of unsignedLatestArtifacts(db, matter.matter_id)) {
        if (!/\.(docx|md|txt|markdown)$/i.test(a.filename)) continue;
        const c = artifactCitationsFor(db, blobs, lawdb, a);
        const n = (c?.support_pending ?? 0) + (c?.unsupported ?? 0);
        if (c?.checked && n > 0)
          checks.push({ kind: "citations", count: n, text: `《${a.filename}》有 ${n} 处引用要逐条决定${c.unsupported ? `（${c.unsupported} 处标为不支持，须改正）` : ""}`, target: { artifact_version_id: a.artifact_version_id } });
      }
      return { checks, total: checks.reduce((k, x) => k + x.count, 0) };
    },
    "todos.list": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      if (matter.collab_scope === "team") await warmRoster(id);
      return { ...listTodos(db, matter.matter_id), derived: derivedTodos(db, matter.matter_id, { userId: id.userId, nameOf: (u) => realNameOf(u, id.tenantId) }) };
    },
    "todos.create": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      assertNotSample(db, matter.matter_id, "加待办");
      const todo = createTodo(db, { tenant_id: matter.tenant_id, matter_id: matter.matter_id, created_by: id.userId, title: p?.title, assignee_kind: p?.assignee_kind, assignee_name: p?.assignee_name, reviewer_name: p?.reviewer_name, due_date: p?.due_date });
      audit(db, id, "todo.created", "todo", todo.todo_id, undefined, keyctx);
      return { todo };
    },
    "todos.update": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      assertNotSample(db, matter.matter_id, "改待办");
      const patch = (p?.patch ?? {}) as Record<string, unknown>;
      const todo = updateTodo(db, matter.matter_id, id.userId, String(p?.todo_id ?? ""), patch);
      audit(db, id, "todo.updated", "todo", todo.todo_id, sha256Hex(JSON.stringify({ fields: Object.keys(patch).sort(), status: todo.status })), keyctx);
      return { todo };
    },
    "todos.delete": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      assertNotSample(db, matter.matter_id, "删待办");
      deleteTodo(db, matter.matter_id, String(p?.todo_id ?? ""));
      audit(db, id, "todo.deleted", "todo", String(p?.todo_id ?? ""), undefined, keyctx);
      return { ok: true };
    },
    // 材料初判（v9.4 第 22 批，C1 #28）：本机按规则认文书类型、合同类型与篇幅，只做建议，不调用 AI、不改原件
    "materials.triage": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      return { items: triageMatter(db, matter.matter_id) };
    },
    // 本事项的审查要点（v9.4 第 22 批，C1 #21、#22）：律师写或审定启用；审合同的任务发起时快照在用的一版。文字不进审计，审计记版本与摘要
    "review_rules.get": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      return listRuleSets(db, matter.matter_id);
    },
    "review_rules.save": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      assertNotSample(db, matter.matter_id, "设审查要点");
      const v = db.tx(() => saveRules(db, { tenantId: matter.tenant_id, matterId: matter.matter_id, userId: id.userId }, { title: p?.title, rules: p?.rules, from_draft: p?.from_draft, base_version: p?.base_version }));
      audit(db, id, "review_rules.saved", "matter", matter.matter_id, sha256Hex(JSON.stringify({ version: v.version, sha256: v.sha256, rules: v.rules.length, from_draft: !!p?.from_draft })), keyctx);
      return { ...listRuleSets(db, matter.matter_id), saved: v };
    },
    "review_rules.retire": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      assertNotSample(db, matter.matter_id, "停用审查要点");
      const r = retireRules(db, matter.matter_id, p?.base_version);
      if (r.retired) audit(db, id, "review_rules.retired", "matter", matter.matter_id, undefined, keyctx);
      return listRuleSets(db, matter.matter_id);
    },
    "review_rules.discard_draft": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      discardDraft(db, matter.matter_id, String(p?.rule_set_id ?? ""));
      audit(db, id, "review_rules.draft_discarded", "matter", matter.matter_id, undefined, keyctx);
      return listRuleSets(db, matter.matter_id);
    },
    // 我的写作偏好（v9.4 第 22 批，C1 #29）：只存格式与文风，按律师本人存在本机
    // AI 辅助授权的律师设置（第 48 批 D-202；第 51 批 D-216 起只用于预填常用条款出处，不再替新事项自动记录）
    // 第 73 批（P2-3）：给 matter_id 时按事项范围给次处理者清单与数据去向（授权卡、重新确认据此）
    "ai_authorization.get": (p, id) => {
      const mid = typeof p?.matter_id === "string" && p.matter_id ? p.matter_id : null;
      const m = mid ? (requireMatterAccess(db, mid, id) as { matter_id: string; collab_scope: string }) : null;
      return aiAuthorizationOf(id.tenantId, id.userId, m);
    },
    /**
     * 第 74 批（D-324）：补记或更正团队共享事项的共享依据（负责人；事项进行中）。依据没有缺省；“其他”须写说明；出处可空。
     * 只增不改（历史保留）；写签名审计；随事项段同步给成员（同事只读显示，记录人是这位负责人）。不改授权、不影响同步与 AI。
     */
    "matters.share_basis.set": async (p, id) => {
      const mid = String(p?.matter_id ?? "");
      requireMatterAccess(db, mid, id);
      // 先核依据（没给、不在三项之内、“其他”没写说明都在这里拒），再走 matters.update 的负责人、范围与进行中核验
      shareBasisParam(p?.share_basis);
      return api["matters.update"]!({ matter_id: mid, patch: { share_basis: p.share_basis } }, id);
    },
    "ai_authorization.set": (p, id) => {
      const hasTerms = p?.engagement_terms !== undefined;
      const hasRef = p?.default_ref !== undefined;
      if (!hasTerms && !hasRef) throw validation("需要 engagement_terms 或 default_ref");
      if (hasTerms && typeof p.engagement_terms !== "boolean") throw validation("engagement_terms 须为布尔值");
      const ref = normalizeRef(p?.default_ref, "常用条款出处");
      if (!ref.ok) throw validation(ref.message);
      const cur = aiAuthorizationOf(id.tenantId, id.userId);
      const terms = hasTerms ? p.engagement_terms === true : cur.engagement_terms;
      const defaultRef = hasRef ? ref.value : cur.default_ref;
      const at = new Date().toISOString();
      db.run(
        `INSERT INTO user_ai_authorization (tenant_id, user_id, engagement_terms, default_ref, updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(tenant_id, user_id) DO UPDATE SET engagement_terms = excluded.engagement_terms, default_ref = excluded.default_ref, updated_at = excluded.updated_at`,
        [id.tenantId, id.userId, terms ? 1 : 0, defaultRef, at],
      );
      // 签名审计链：谁、何时开关或改了常用出处（出处原文不进摘要；已建事项的记录不随之改写）
      audit(db, id, "ai_authorization.set", "user", id.userId, sha256Hex(JSON.stringify({ engagement_terms: terms, default_ref_changed: hasRef, has_default_ref: !!defaultRef })), keyctx);
      return aiAuthorizationOf(id.tenantId, id.userId);
    },
    // 首次使用 AI 的数据去向告知（第 51 批，D-216）：律师本人看过哪一版；告知版本更新后须重新确认
    "ai_notice.get": (_p, id) => aiNoticeOf(id.tenantId, id.userId),
    "ai_notice.ack": (p, id) => {
      if (p?.version !== AI_NOTICE_VERSION) throw validation(`告知已更新（当前版本 ${AI_NOTICE_VERSION}），请阅读新的告知后再确认`, { current_version: AI_NOTICE_VERSION });
      const at = new Date().toISOString();
      db.run(
        `INSERT INTO user_ai_notice (tenant_id, user_id, version, acked_at) VALUES (?,?,?,?)
         ON CONFLICT(tenant_id, user_id) DO UPDATE SET version = excluded.version, acked_at = excluded.acked_at`,
        [id.tenantId, id.userId, AI_NOTICE_VERSION, at],
      );
      audit(db, id, "ai_notice.ack", "user", id.userId, sha256Hex(JSON.stringify({ version: AI_NOTICE_VERSION, subprocessors: AI_SUBPROCESSORS.version })), keyctx);
      return aiNoticeOf(id.tenantId, id.userId);
    },
    // 第 74 批 FX9（M6）：“同事交给你复核、退回你提交的成果时发系统通知”这一项（只在本机；缺省开）
    "notify_prefs.get": (_p, id) => ({ review: reviewNoticeEnabled(db, id.tenantId, id.userId) }),
    "notify_prefs.set": (p, id) => {
      if (typeof p?.review !== "boolean") throw validation("review 须为 true 或 false");
      setReviewNoticeEnabled(db, id.tenantId, id.userId, p.review);
      return { review: p.review };
    },
    "writing_prefs.get": (_p, id) => getWritingPrefs(db, id.tenantId, id.userId),
    "writing_prefs.set": (p, id) => {
      const prefs = setWritingPrefs(db, id.tenantId, id.userId, (p ?? {}) as Record<string, unknown>, tokens ? (mid, text) => tokens.partiesIn(mid, text) : undefined);
      audit(db, id, "writing_prefs.set", "user", id.userId, sha256Hex(JSON.stringify({ signature: !!prefs.signature, citation: prefs.citation, notes: !!prefs.notes })), keyctx);
      return prefs;
    },
    // 本所范本库（v9.4 第 24 批，C1 #23；10-23 拍板）：律师主动放入、去掉客户信息的范本；按律所存在这台电脑；范本库本身不发给 AI（照着改并接受的文字、放进事项的范本随任务发出，复核 Q6-02）。文字不进审计
    "firm_templates.list": (_p, id) => ({ templates: listTemplates(db, id.tenantId), contract_types: TEMPLATE_CONTRACT_TYPES }),
    "firm_templates.get": (p, id) => getTemplate(db, id.tenantId, String(p?.template_id ?? "")),
    /**
     * 放入范本：文件（Word / 纯文本）或粘贴的文字。逐条查像客户信息的写法（本人全部事项的当事人含简称别名、案号、证件号、手机号、账号、邮箱）：
     * 查到且没要求替换的不保存，返回 needs_cleanup 与命中清单；replace_hits = true 时换成【】占位符后保存。
     */
    "firm_templates.add": (p, id) => {
      let text: string;
      let sourceName: string | null = null;
      if (p?.file || typeof p?.data_base64 === "string") {
        const name = String(p?.filename ?? (p?.file ? String(p.file).split(/[\\/]/).pop() : "") ?? "");
        if (!/\.(docx|txt)$/i.test(name)) throw new DomainError("unsupported_file", "请放入 Word 文档（.docx）或纯文本（.txt）；PDF 和扫描件请先转成 Word", 422);
        let bytes: Buffer;
        if (p?.file) {
          if (statSync(String(p.file)).size > 5 * 1024 * 1024) throw new DomainError("validation", "范本文件过大（上限 5 MB）", 422);
          bytes = readFileSync(String(p.file));
        } else {
          // 开发形态传字节：同样 5 MB 上限（复核 Q6-11）
          if (String(p.data_base64).length > Math.ceil((5 * 1024 * 1024 * 4) / 3) + 4) throw new DomainError("validation", "范本文件过大（上限 5 MB）", 422);
          bytes = Buffer.from(String(p.data_base64), "base64");
        }
        text = parseDocument(name, /\.txt$/i.test(name) ? "text/plain" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes).text;
        sourceName = name.slice(0, 120);
      } else if (typeof p?.text === "string") text = p.text;
      else throw validation("请选择范本文件或粘贴范本正文");
      const t = prepareTemplate({ title: p?.title, contract_type: p?.contract_type, stance: p?.stance, note: p?.note, text });
      const myMatters = tokens
        ? db.all<{ matter_id: string }>(`SELECT m.matter_id FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL WHERE m.tenant_id = ? AND m.lifecycle <> 'purged'`, [id.userId, id.tenantId])
        : [];
      // 每个事项的当事人查找器只建一次（复核 Q6-11）
      const finders = myMatters.map((m) => tokens!.partyFinder(m.matter_id));
      const spans = (txt: string) => finders.flatMap((f) => f(txt));
      // 名称、立场、说明里也不能有客户信息（列表里会显示）
      const meta = textHits([t.title, t.stance ?? "", t.note ?? ""].join("\n"), spans);
      if (meta.length > 0) throw validation(`范本名称、立场或说明里${HIT_KIND_TEXT[meta[0]!.kind]}（${meta[0]!.text}）：请改成不指向具体客户的写法`);
      // 原文件名常带客户名称（复核 Q6-05）：查到的不留文件名
      if (sourceName && textHits(sourceName, spans).length > 0) sourceName = null;
      const hits = findHits(t.clauses, spans);
      if (hits.length > 0 && p?.replace_hits !== true) {
        return { status: "needs_cleanup", hits: hits.slice(0, 200).map((h) => ({ ...h, heading: t.clauses.find((c) => c.seq === h.seq)?.heading ?? "", reason: HIT_KIND_TEXT[h.kind] })), clauses: t.clauses.length };
      }
      const clauses = hits.length > 0 ? replaceHits(t.clauses, hits) : t.clauses;
      // 换完再查一遍（复核 Q6-04）：还有的不保存
      const left = hits.length > 0 ? findHits(clauses, spans) : [];
      if (left.length > 0) throw validation(`换成占位符后仍有像客户信息的写法（${left[0]!.text}）：请改原文件后再放入`);
      const saved = saveTemplate(db, { tenantId: id.tenantId, userId: id.userId }, { ...t, clauses }, sourceName);
      audit(db, id, "firm_template.added", "firm_template", saved.template_id, saved.sha256, keyctx);
      return { status: "saved", template: saved, replaced: hits.length };
    },
    "firm_templates.remove": (p, id) => {
      const tid = String(p?.template_id ?? "");
      const { template } = getTemplate(db, id.tenantId, tid);
      // 只有放入的人、律所管理员或合伙人能删（复核 Q6-13：这台电脑上的成员共用范本库）
      if (template.created_by !== id.userId) {
        const role = db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId])?.role;
        if (role !== "firm_admin" && role !== "partner") throw forbidden("只有放入这份范本的人、律所管理员或合伙人能删除");
      }
      removeTemplate(db, id.tenantId, tid);
      audit(db, id, "firm_template.removed", "firm_template", tid, template.sha256, keyctx);
      return { templates: listTemplates(db, id.tenantId) };
    },
    // 把一份范本放进事项作为参考材料（律师自己选的事项）：之后起草合同、从范本整理审查要点等方法按事项材料使用——这时才随任务发给 AI
    "firm_templates.to_matter": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id, { action: "add" });
      const { template, clauses } = getTemplate(db, id.tenantId, String(p?.template_id ?? ""));
      const bytes = createDocx(template.title, clauses.map((c) => ({ heading: "", paragraphs: c.text.split("\n") })), { mark: false });
      const r = (await api["materials.import"]!({ matter_id: matter.matter_id, data_base64: bytes.toString("base64"), filename: `${template.title}（本所范本）.docx`, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, id)) as { document_version_id: string; filename?: string };
      await api["materials.set_role"]!({ document_version_id: r.document_version_id, role: "reference" }, id);
      audit(db, id, "firm_template.to_matter", "firm_template", template.template_id, r.document_version_id, keyctx);
      return { document_version_id: r.document_version_id, filename: r.filename ?? `${template.title}（本所范本）.docx` };
    },
    // 审查工作台卡片的“本所范本对此条的写法”：只在本机比对，不发给 AI；同类合同的范本优先，立场不同的标出来
    "firm_templates.for_card": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const card = db.get<{ document_version_id: string | null; kind: string | null; anchor_text: string; issue: string; suggestion: string | null; clause_ref: string | null }>(
        `SELECT document_version_id, kind, anchor_text, issue, suggestion, clause_ref FROM risk_cards WHERE card_id = ? AND matter_id = ?`,
        [String(p?.card_id ?? ""), matter.matter_id],
      );
      if (!card) throw notFound("卡片");
      const contractType = card.document_version_id ? (triageMatter(db, matter.matter_id).find((x) => x.document_version_id === card.document_version_id)?.contract_type ?? null) : null;
      const text = [card.clause_ref ?? "", card.issue, card.suggestion ?? "", card.kind === "missing" ? "" : card.anchor_text].join("\n");
      return { items: matchClauses(db, id.tenantId, { text, contract_type: contractType, stance: matter.stance ?? null }), library_size: listTemplates(db, id.tenantId).length };
    },
    "facts.list": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const facts = listFacts(db, matter.matter_id, { run_id: p?.run_id, status: p?.status });
      // 事实引文的页码（v9.4 第 22 批）：PDF 等按页解析的材料
      const pages = quotePages({ db, blobs, ...(tokens ? { tokens } : {}) }, matter.matter_id, facts.filter((f) => f.anchor_status === "located").map((f) => ({ key: f.fact_id, document_version_id: f.document_version_id ?? null, start: (f as { anchor_start?: number | null }).anchor_start ?? null, quote: f.quote ?? null })));
      // 第 79 批：引文压到扫描件认不准的字上，界面标“原件识别不清”
      const ocr = factOcrFlags(
        db,
        facts.map((f) => ({ fact_id: f.fact_id, document_version_id: f.document_version_id ?? null, quote: f.quote ?? null })),
        tokens ? (q) => tokens.restore(matter.matter_id, q).text : undefined,
      );
      return { facts: facts.map((f) => ({ ...f, ...(pages.has(f.fact_id) ? { page: pages.get(f.fact_id) } : {}), ...(ocr.has(f.fact_id) ? { ocr_unclear: ocr.get(f.fact_id) } : {}) })) };
    },
    "facts.decide": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      const was = db.get<{ statement: string; status: string }>(`SELECT statement, status FROM matter_facts WHERE fact_id = ? AND matter_id = ?`, [String(p?.fact_id ?? ""), matter.matter_id]);
      const fact = db.tx(() => {
        const f = decideFact(db, matter.matter_id, id.userId, { fact_id: p?.fact_id, decision: p?.decision, statement: p?.statement });
        // V55 06 §5.2：留下改之前的写法，稿子里还照旧写着的段落据此标“依据已变”
        if (was && (f.status === "rejected" ? was.status !== "rejected" : f.statement !== was.statement)) noteFactChange(pageDeps(id), { matterId: matter.matter_id, userId: id.userId, factId: f.fact_id, was: was.statement, now: f.status === "rejected" ? null : f.statement });
        return f;
      });
      // 第 74 批（D9）：团队共享事项里确认 / 驳回的事实照常经同步发给同事（经同步收下的同一行原本不再发出）
      markFactWrite(db, matter.matter_id, fact.fact_id);
      audit(db, id, "fact.decided", "fact", fact.fact_id, sha256Hex(JSON.stringify({ status: fact.status })), keyctx);
      return { fact };
    },

    "documents.patch": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      const r = applyStructuredPatches({ db, blobs, tokens }, {
        matter_id: matter.matter_id,
        document_version_id: String(p?.document_version_id ?? ""),
        patches: Array.isArray(p?.patches) ? p.patches : [],
        created_by: id.userId,
        run_id: typeof p?.run_id === "string" ? p.run_id : null,
      });
      // 审计只记摘要（补丁条数与结果），不记正文
      audit(db, id, r.status === "applied" ? "document.patch_applied" : "document.patch_preview", "document_version", String(p?.document_version_id ?? ""), sha256Hex(JSON.stringify({ n: Array.isArray(p?.patches) ? p.patches.length : 0, status: r.status })), keyctx);
      return r;
    },
    /**
     * 可信界面渲染用：代号 → 原文（本人对事项有访问权；内核 API 只对主进程与渲染层开放，Agent 与执行域无法调用）。
     * 隐私安全审查 P1-5：按（成员, 事项）计量——每分钟调用与还原条数有上限（界面渲染远低于此；超限说明有程序在批量取原文），
     * 还原记“事项内容审计”（只记条数，不记代号与原文），同一成员同一事项按分钟合并为一条。
     */
    /**
     * 发送视图（v9.2 §3.4；Y4 #15）：某份材料令牌化之后模型会看到的前若干字、代号位置与疑似未替换姓名的位置。
     * 与出站闸门同一套令牌化器预跑（不写回、不出站）；不返回代号真值——界面悬停时经受审计、限量的 matters.tokens.restore 逐个还原。
     */
    "materials.send_preview": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      const level = dataLevelOf(matter.confidentiality, matter.consent_status);
      const r = sendPreview(db, tokens, matter.matter_id, String(p?.document_version_id ?? ""), level === "L3a" || matter.full_pseudonym === 1);
      if (!r) throw notFound("材料");
      return r;
    },
    /** 发送前疑似未替换的姓名（Y5 §4.3 ②③）：对任务将用到的材料与任务说明预跑后二次检测，去掉律师已判“不是姓名”的。只在本机界面显示。 */
    "matters.suspects.list": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      const docIds = Array.isArray(p?.document_version_ids) ? (p.document_version_ids as unknown[]).map(String).slice(0, 50) : [];
      const level = dataLevelOf(matter.confidentiality, matter.consent_status);
      const r = summarizeSend(db, tokens, matter.matter_id, docIds, String(p?.goal ?? ""), level === "L3a" || matter.full_pseudonym === 1, { fullScan: level === "L3a", extraTexts: [String(matter.stance ?? ""), String(matter.jurisdiction ?? "")] });
      return { suspects: r.suspects.slice(0, 200) as SuspectView[], summary: r.summary };
    },
    /** 律师对疑似姓名的判定：是姓名 → 加入当事人名单（之后发送前替换）；不是 → 本事项不再提示。审计只记条数。 */
    "matters.suspects.review": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterWriter(db, matter.matter_id, id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      const items = Array.isArray(p?.items) ? (p.items as { value?: unknown; decision?: unknown }[]) : [];
      if (items.length === 0 || items.length > 200) throw validation("须有 1–200 条判定");
      const clean = items.map((x) => ({ value: String(x?.value ?? "").trim(), decision: x?.decision }));
      for (const x of clean) {
        if (x.value.length < 2 || x.value.length > 64) throw validation("每条文字须为 2–64 字");
        if (x.decision !== "name" && x.decision !== "not_name") throw validation("判定须为 name 或 not_name");
      }
      const names = clean.filter((x) => x.decision === "name");
      const rejected: string[] = [];
      db.tx(() => {
        for (const x of names) {
          try {
            tokens.upsertParty(matter.matter_id, { name: x.value, kind: "person" }, id.userId);
          } catch (e) {
            rejected.push(`${x.value}：${(e as Error).message}`);
            continue;
          }
          recordSuspectReview(db, matter.matter_id, x.value, "name", id.userId);
        }
        for (const x of clean.filter((y) => y.decision === "not_name")) recordSuspectReview(db, matter.matter_id, x.value, "not_name", id.userId);
        // 词典变了：出站令牌化随之改变（同 matters.parties.upsert）
        if (names.length > rejected.length) db.run(`UPDATE matters SET policy_version = policy_version + 1 WHERE matter_id = ?`, [matter.matter_id]);
      });
      audit(db, id, "matter.suspects_reviewed", "matter", matter.matter_id, sha256Hex(JSON.stringify({ name: names.length - rejected.length, not_name: clean.length - names.length, rejected: rejected.length })), keyctx);
      return { added_to_parties: names.length - rejected.length, dismissed: clean.length - names.length, rejected };
    },
    "matters.tokens.restore": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
      const text = String(p?.text ?? "");
      if (text.length > 2_000_000) throw validation("文本过长");
      const m = restoreWindow(id, matter.matter_id);
      // 单次调用同样受条数上限约束（复核 B3-A16）：先数文本里的代号，累计会超出即拒绝——不能一次取走整张令牌表
      const incoming = countTokens(text);
      if (m.calls >= RESTORE_MAX_CALLS_PER_MIN || m.restored + incoming > RESTORE_MAX_TOKENS_PER_MIN) {
        if (!m.throttled) {
          // 限流本身记审计（复核 B3-A15：最值得追查的正是这类批量取原文）
          m.throttled = true;
          safeAudit(id, "matter.tokens_restore_throttled", matter.matter_id, { calls: m.calls, restored: m.restored, incoming, window_start: new Date(m.windowStart).toISOString() });
        }
        throw new DomainError("rate_limited", "还原请求过于频繁，已暂停一分钟（界面正常浏览不会触发；如持续出现请联系所内 IT）", 429);
      }
      if (!m.started) {
        m.started = true;
        safeAudit(id, "matter.tokens_restore_started", matter.matter_id, { window_start: new Date(m.windowStart).toISOString() });
      }
      m.calls++;
      const r = tokens.restore(matter.matter_id, text);
      m.restored += r.restored;
      return r;
    },

    // ─── 控制面与律所治理（v9 阶段 6：控制面最小集；T17 控制面被攻破演练） ───
    // 状态不含任何令牌；告警是控制面下发内容未通过本机核验的记录（“拒绝或告警”）
    "control_plane.status": () => ({
      ...(deps.governance?.status() ?? { mode: "local_dev" }),
      last_sync: deps.controlPlane?.lastSync ?? null,
      // 第 74 批（QB-5）：取席位令牌在等什么（还没有名额 / 被限流、下次再看的时刻）；不在等为 null
      seat_wait: deps.controlPlane?.seatWaitState?.() ?? null,
    }),
    "control_plane.sync": async () => {
      if (!deps.controlPlane || !deps.governance) return { mode: "local_dev", edition, note: edition === "trial" ? "试用版：不连接中软服务" : "开发形态：律所策略取本机配置项，不检查许可" };
      // 手动同步：连同控制面拒绝过的待同步吊销一起重发（自动同步不重发；复核 S6-A22）
      const report = await deps.controlPlane.sync({ retryFailed: true });
      await deps.firmGov?.syncAuditHeads().catch(() => undefined);
      return { report, status: deps.governance.status() };
    },
    "control_plane.alerts.ack": (p, id) => {
      requireFirmAdmin(id);
      if (!deps.governance) throw notFound("告警");
      const ok = deps.governance.ackAlert(Number(p?.alert_id), id.userId);
      if (!ok) throw notFound("告警");
      audit(db, id, "control_plane.alert_ack", "control_plane", String(p?.alert_id), undefined, keyctx);
      return { ok: true };
    },
    // 管理员：律所策略与连接器登记的起草、签名（本机设备签名；签名前在本机重算放宽项）、发布
    "firm_policy.drafts": async (_p, id) => {
      requireAdminDevice(id);
      return { drafts: await cpCall(() => deps.controlPlane!.drafts()) };
    },
    "firm_policy.create_draft": async (p, id) => {
      requireAdminDevice(id);
      const kind = p?.kind === "connector" ? "connector" : "policy";
      const draft = await cpCall(() =>
        kind === "policy"
          ? deps.controlPlane!.createDraft({ kind: "policy", body: p?.body, ...(p?.ttl_days !== undefined ? { ttl_days: Number(p.ttl_days) } : {}) })
          : deps.controlPlane!.createDraft({ kind: "connector", connector: p?.connector }),
      );
      audit(db, id, "firm_policy.draft", kind, draft.draft_id, sha256Hex(JSON.stringify(draft.relaxations)), keyctx);
      return { draft };
    },
    "firm_policy.sign": async (p, id) => {
      requireAdminDevice(id);
      // 签名绑定界面所见的确切内容（复核 S6-B02）：界面交回它展示的草稿摘要，内核比对后才签
      const draft = await cpCall(() => deps.controlPlane!.signDraft(String(p?.draft_id ?? ""), String(p?.expected_digest ?? "")));
      audit(db, id, "firm_policy.sign", draft.kind, draft.draft_id, sha256Hex(JSON.stringify({ relaxations: draft.relaxations, version: (draft.doc as { version?: number }).version ?? null })), keyctx);
      return { draft };
    },
    "firm_policy.publish": async (p, id) => {
      requireAdminDevice(id);
      await cpCall(() => deps.controlPlane!.publishDraft(String(p?.draft_id ?? "")));
      audit(db, id, "firm_policy.publish", "draft", String(p?.draft_id ?? ""), undefined, keyctx);
      // 发布后立即同步：本机按同一规则独立核验后才生效
      const report = await deps.controlPlane!.sync();
      return { report, status: deps.governance!.status() };
    },
    // ─── 用量与上限（第 9 批 S3）：本所本月用量、律所设的月度上限（硬停）；管理员与合伙人另看按成员明细 ───
    "quota.status": async (_p, id) => {
      if (!deps.controlPlane) return { mode: "local_dev", edition, note: edition === "trial" ? "试用版：不统计你的用量" : "开发形态：你的额度只在开发网关内存里，不显示用量" };
      const view = await cpCall(() => deps.controlPlane!.quota());
      // 成员编号换成本机成员名（控制面只知道有账号的成员的姓名）
      const names = new Map(db.all<{ user_id: string; display_name: string }>(`SELECT user_id, display_name FROM users WHERE tenant_id = ?`, [id.tenantId]).map((r) => [r.user_id, r.display_name]));
      // 第 70 批（V44）：最近记录每行在本机对回“哪件事项的哪个任务”（按云端带回的请求编号；旧云端按 token 数与时刻），事项名只在本机
      const ownRecent = (view as { own_recent?: UsageWhereRow[] }).own_recent;
      return {
        mode: "control_plane",
        ...view,
        ...(view.by_member ? { by_member: view.by_member.map((m) => ({ ...m, name: m.name ?? (m.uid ? (names.get(m.uid) ?? null) : null) })) } : {}),
        ...(Array.isArray(ownRecent) ? { own_recent: withUsageWhere(db, id, ownRecent) } : {}),
      };
    },
    // 第 66 批（V40）：本人用量明细翻页（控制面签名信封 kwl-usage-page，只含本人的行；before = 上一页最后一行的时刻）
    "quota.usage_page": async (p, id) => {
      if (!deps.controlPlane) return { mode: "local_dev", rows: [], next_before: null };
      const before = p?.before == null || p.before === "" ? null : String(p.before);
      if (before !== null && !Number.isFinite(Date.parse(before))) throw validation("翻页位置不正确");
      const limit = p?.limit == null ? 50 : Number(p.limit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw validation("每页条数须为 1～100");
      const page = await cpCall(() => deps.controlPlane!.quotaUsagePage({ before, limit }));
      return { mode: "control_plane", ...page, rows: withUsageWhere(db, id, page.rows) ?? [] };
    },
    "quota.set_cap": async (p, id) => {
      requireAdminDevice(id);
      // 第 40 批：上限为本月总额度的百分比（1–100）；空串、布尔等不按数处理（复核 S9A-20）
      if (p && "monthly_cap" in p) throw validation("已取消点数：月度上限请按百分比设置");
      const raw = p?.monthly_cap_pct;
      const cap = raw === null ? null : typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw)) ? Number(raw) : NaN;
      if (cap !== null && !(Number.isSafeInteger(cap) && cap >= 1 && cap <= 100)) throw validation("月度上限须为 1–100 的整数百分比，或不设上限");
      const r = await cpCall(() => deps.controlPlane!.setQuotaCap(cap));
      audit(db, id, "quota.cap_set", "tenant", id.tenantId, sha256Hex(JSON.stringify({ cap })), keyctx);
      return r;
    },
    // ─── 账号（第 44 批，主文 §2）：我方自有账号；登录带设备签名，会话直接绑这台电脑；密码只经闸门的控制面通道发给中软，本机不保存 ───
    "account.status": async () => {
      const s = deps.account?.session() ?? null;
      const rawProblem = deps.account?.problem() ?? null;
      // 第 69 批：同上，这台电脑已被移除时原因写 device_revoked
      const problem = rawProblem && deps.governance?.exitMode()?.code === "device_revoked" ? "device_revoked" : rawProblem;
      const last = deps.account?.last?.() ?? null;
      // 第 71 批：带打码手机号；other_profiles = 这台电脑上别的账号的工作空间个数（不列姓名）
      const others = deps.account?.otherProfiles?.() ?? 0;
      // 第 74 批（D-317，U-5）：被移出 / 退出团队时重新登录页如实说去处——这个人上次登录时还有几个别的工作空间（只是个数）、
      // 云端会不会为没有别的工作空间的人开个人工作室（/v1/meta.features team_exit_studio；取不到为 null）
      const left = problem === "session_team_removed" || problem === "session_team_left";
      const ow = deps.account?.meta?.()?.other_workspaces;
      // 第 74 批 FX2（D-329）：上次应答里云端说的“若离开团队，工作室带不带试用”（没取到过为 null）
      const est = deps.account?.meta?.()?.exit_studio_trial;
      const fs = left ? ((await deps.account?.features?.().catch(() => null)) ?? null) : null;
      return {
        mode: deps.controlPlane ? "control_plane" : "local_dev",
        edition,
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
        departed_lock: deps.account?.departedLock?.() ?? null,
      };
    },
    "account.login": async (p, id) => {
      const cp = requireCpAccount();
      // 第 63 批：也可用手机号 + 短信验证码（先 account.sms_send purpose=login）；之后与密码方式完全相同。
      // 第 68 批（D-294）：不再只许登这台电脑已登记成员的账号——登录的是别的账号就打开它在这台电脑上的档案（没有则按云端策略登记新设备）。
      // 新云端（/v1/meta account_switch）照旧带本机设备签名：同一账号当场认出这台电脑（ready、会话直接绑定），别的账号云端不再拒绝；
      // 旧云端见到别人的设备签名会整个拒绝登录，所以不签名登录，会话在本档案第一次同步时绑定。
      // account_switch：告诉云端这是能换账号的客户端（不再做第 56 批的“改绑”，见安全复核 C-4）
      // 第 71 批（V45）：relogin = 这台电脑所属账号用验证码重新登录（手机号由云端按本机设备签名得出，律师只填验证码）
      const relogin = p?.relogin === true;
      const body = relogin ? { relogin: true, sms_code: typeof p?.sms_code === "string" ? p.sms_code.replace(/\s+/g, "") : "", client: clientInfo(), account_switch: true } : { ...loginBody((p ?? {}) as Record<string, unknown>), client: clientInfo(), account_switch: true };
      const activeProfile = deps.account?.current?.();
      const requiresRecovery = deps.account?.problem() === "device_reverify_required" || !!deps.account?.session()?.device_pending;
      const request = requiresRecovery && activeProfile ? { ...body, recovery_workspace: activeProfile } : body;
      let signed = deps.account?.signedLogin ? await deps.account.signedLogin() : true;
      let signFailure: string | null = null;
      // 本档案的设备签名不成立（这台电脑在云端已被移除、还没登记上、本机时钟偏差）不该挡住登录——尤其是换别的账号：
      // 云端在核对验证码 / 密码之前就答复这几种，改为不带签名再登录一次（验证码没有被用掉）
      const j = await accountCp(async () => {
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
        if (!deps.account?.switchTo) throw new DomainError("conflict", accountErrorText("device_mismatch"), 409);
        const r = deps.account.switchTo(j);
        audit(db, id, "account.switch", "user", id.userId, undefined, keyctx);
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
          deps.account!.save({ ...session, device_pending: "device_credential_pending" });
          deps.account!.clearProblem(false);
        }
        throw sameAccountLimit(token, onb, acc);
      }
      if (!reverify && signed && onb.state !== "ready") throw new DomainError("conflict", onboardingStateText(String(onb.state ?? ""), { admin: acc.role === "admin" }), 409, { reason: /^[a-z_]{1,40}$/.test(String(onb.state ?? "")) ? String(onb.state) : "unknown" });

      if (reverify || !signed) {
        // 先持久化已认证账号的受限会话，设备登记和可信会话绑定都完成后才打开工作区。
        deps.account!.save({ ...session, device_pending: "device_credential_pending" });
        deps.account!.clearProblem(false);
        let reason: string | null = null;
        try {
          const registered = await reverifyOrRecover(cp, token, session.aid);
          if (!registered.ok) {
            if (registered.code === "device_limit" && registered.detail) throw sameAccountLimit(token, registered.detail, acc);
            reason = registered.code;
          }
          if (!reason) {
            const verified = await cp.confirmSessionBinding(token);
            const next = (verified.onboarding ?? {}) as Record<string, unknown>;
            if (next.state === "device_limit") throw sameAccountLimit(token, next, acc);
            if (next.state !== "ready") reason = "device_credential_pending";
          }
        } catch (e) {
          if (e instanceof DomainError) throw e;
          const detail = e as { code?: string; cpDetail?: Record<string, unknown> };
          if (detail.code === "device_limit" && detail.cpDetail) throw sameAccountLimit(token, detail.cpDetail, acc);
          reason = detail.code ?? "device_credential_pending";
        }
        if (reason) {
          const safeReason = /^[a-z][a-z0-9_]{0,47}$/.test(reason) ? reason : "device_credential_pending";
          deps.account!.save({ ...session, device_pending: safeReason });
          slog.event("KERNEL_DEVICE_REVERIFY", { action: "failed", reason: safeReason });
          audit(db, id, "account.login", "user", id.userId, undefined, keyctx);
          return { ok: true, account, device_authorization: { state: "pending", reason: safeReason } };
        }
        slog.event("KERNEL_DEVICE_REVERIFY", { action: "succeeded", reason: signFailure ?? "device_reverify_required" });
      }
      deps.account!.save(session);
      deps.account!.clearProblem();
      deps.account!.noteMeta?.(j);
      audit(db, id, "account.login", "user", id.userId, undefined, keyctx);
      void cp.sync().catch(() => undefined);
      return { ok: true, account, ...(reverify ? { reverified: true } : {}) };
    },
    // 第 68 批（V42，D-295）：换账号时那个账号的电脑数已满——就地移除它的一台旧电脑（云端核对这次登录 10 分钟内、会话未绑电脑），再继续切换
    // 第 71 批（D-298）：同一账号在这台已登记的电脑上重新登录满额时，移除一台后在本档案里继续（不切换）
    "account.unbind_for_login": async (p, id) => {
      const cp = requireCpAccount();
      const dev = String(p?.device_id ?? "");
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(dev)) throw validation("设备编号不合法");
      const ls = deps.account?.limitSessionPeek?.() ?? null;
      if (ls?.same) {
        await accountCp(() => cp.accountUnsigned("POST", `/v1/auth/devices/${dev}/unbind`, {}, ls.token));
        audit(db, id, "account.device_unbind_for_login", "device", dev, undefined, keyctx);
        return continueSameAccount(cp, ls.token, id, "已移除那台电脑");
      }
      if (!deps.account?.unbindForLogin) throw validation("这台电脑不支持在这里移除电脑");
      const r = await accountCp(() => deps.account!.unbindForLogin!(dev));
      audit(db, id, "account.device_unbind_for_login", "device", dev, undefined, keyctx);
      return r;
    },
    // 第 71 批（V45，D-298）：同时登录已满时，用刚完成的这次登录让这个账号的一台电脑退出登录（可逆：那台电脑上的资料保留、回去重新登录即可），再继续——
    // 同一账号（这台已登记的电脑）在本档案里继续登录；别的账号按换账号继续（打开或登记它的档案）
    "account.signout_for_login": async (p, id) => {
      const cp = requireCpAccount();
      const dev = String(p?.device_id ?? "");
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(dev)) throw validation("设备编号不合法");
      const ls = deps.account?.limitSessionPeek?.() ?? null;
      if (!ls) throw new DomainError("conflict", "这次登录已超过 10 分钟：请重新登录后再选", 409, { reason: "session_not_fresh" });
      await accountCp(() => cp.accountUnsigned("POST", `/v1/auth/devices/${dev}/signout`, {}, ls.token));
      audit(db, id, "account.device_signout_for_login", "device", dev, undefined, keyctx);
      if (ls.same) return continueSameAccount(cp, ls.token, id, "已让那台电脑退出登录");
      let o: Record<string, unknown>;
      try {
        o = await cp.accountUnsigned("POST", "/v1/auth/onboarding", {}, ls.token);
      } catch (e) {
        const code = String((e as { code?: unknown })?.code ?? "error");
        throw new DomainError("provider_unavailable", `已让那台电脑退出登录；${accountErrorText(code)}`, 502, { reason: code, signed_out: true });
      }
      deps.account?.clearLimitSession?.();
      if (!deps.account?.switchTo) throw new DomainError("conflict", accountErrorText("device_mismatch"), 409);
      return deps.account.switchTo({ ...o, session_token: ls.token });
    },
    "account.logout": async (_p, id) => {
      const cp = requireCpAccount();
      const s = deps.account!.session();
      deps.account!.setProblem("session_required");
      deps.account!.drop();
      deps.account!.clearLimitSession?.();
      deps.governance?.seatDroppedForSession("logout");
      try {
        if (s?.device_pending) await cp.accountUnsigned("POST", "/v1/auth/logout", {}, s.token);
        else if (s) await cp.accountAs(s.token, "POST", "/v1/auth/logout", {});
      } catch {
        // 控制面不可达时，本机会话和工作区已经锁定。
      }
      audit(db, id, "account.logout", "user", id.userId, undefined, keyctx);
      return { ok: true };
    },
    "account.me": async () => {
      const cp = requireCpAccount();
      const j = await accountCp(() => cp.account("GET", "/v1/auth/me"));
      deps.account?.noteMeta?.(j);
      return j;
    },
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
    "account.change_password": async (p, id) => {
      const cp = requireCpAccount();
      const r = await accountCp(() => cp.account("POST", "/v1/auth/password", { current: p?.current, next: p?.next }));
      audit(db, id, "account.password_change", "user", id.userId, undefined, keyctx);
      return { ok: true, other_sessions_revoked: r.other_sessions_revoked ?? 0 };
    },
    "account.revoke_session": async (p, id) => {
      const cp = requireCpAccount();
      const sid = String(p?.sid ?? "");
      if (!/^ses_[A-Za-z0-9_-]{16}$/.test(sid)) throw validation("登录编号不合法");
      await accountCp(() => cp.account("POST", `/v1/auth/sessions/${sid}/revoke`, {}));
      audit(db, id, "account.session_revoke", "session", sid, undefined, keyctx);
      return { ok: true };
    },
    "account.unbind_device": async (p, id) => {
      const cp = requireCpAccount();
      const dev = String(p?.device_id ?? "");
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(dev)) throw validation("设备编号不合法");
      await accountCp(() => cp.account("POST", `/v1/auth/devices/${dev}/unbind`, { password: p?.password }));
      audit(db, id, "account.device_unbind", "device", dev, undefined, keyctx);
      void cp.sync().catch(() => undefined);
      return { ok: true };
    },
    // 第 71 批（V45，D-298）：让本人账号的另一台电脑退出登录（可逆：那台电脑上的资料保留，回去重新登录即可；不是移除）
    "account.signout_device": async (p, id) => {
      const cp = requireCpAccount();
      const dev = String(p?.device_id ?? "");
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(dev)) throw validation("设备编号不合法");
      const r = await accountCp(() => cp.account("POST", `/v1/auth/devices/${dev}/signout`, {}));
      audit(db, id, "account.device_signout", "device", dev, undefined, keyctx);
      return { ok: true, signed_out: Number((r as { signed_out?: unknown })?.signed_out ?? 0) || 0 };
    },
    // 第 70 批（V44）：给本人账号的一台电脑起名字（只上传律师自填的名字；空串 = 去掉名字）。名字的规整与长度由云端定，本机先粗查
    "account.rename_device": async (p, id) => {
      const cp = requireCpAccount();
      const dev = String(p?.device_id ?? "");
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(dev)) throw validation("设备编号不合法");
      const raw = p?.name === null || p?.name === undefined ? "" : p.name;
      if (typeof raw !== "string" || [...raw.trim()].length > 20) throw validation("电脑名称最多 20 个字");
      const r = await accountCp(() => cp.account("PUT", `/v1/auth/devices/${dev}/name`, { name: raw.replace(/\s+/g, " ").trim() }));
      audit(db, id, "account.device_rename", "device", dev, undefined, keyctx);
      return { ok: true, name: (r as { name?: string | null })?.name ?? null };
    },
    "account.reset_request": async (p) => {
      const cp = requireCpAccount();
      return accountCp(() => cp.account("POST", "/v1/auth/password-reset/request", { email: p?.email }));
    },
    "account.reset_confirm": async (p) => {
      const cp = requireCpAccount();
      // 第 63 批：已激活的电脑上也可用手机号找回（与待激活模式同一写法）
      const byPhone = typeof p?.phone === "string" && p.phone.trim() !== "" && (p?.email === undefined || p?.email === null || p?.email === "");
      await accountCp(() => cp.account("POST", "/v1/auth/password-reset/confirm", byPhone ? { phone: String(p!.phone).trim(), code: p?.code, password: p?.password } : { email: p?.email, code: p?.code, password: p?.password }));
      return { ok: true };
    },
    // ─── 第 63 批：已激活的电脑上的注册 / 登录策略、短信验证码（登录、找回、绑定）与绑定手机号 ───
    "account.registration_meta": async () => {
      const cp = requireCpAccount();
      // 第 64 批：取不到如实报错（界面显示“取不到登录方式 · 重试”），不再当成旧云端
      return fetchRegistrationMeta(() => cp.meta());
    },
    "account.sms_send": async (p) => {
      const cp = requireCpAccount();
      const purpose = p?.purpose === "bind" || p?.purpose === "reset" ? p.purpose : "login";
      // 第 71 批（V45）：这台已登记的电脑上重新登录——不再输手机号：凭本机设备签名，验证码发到这个账号绑定的手机号（应答只有打码号）
      if (purpose === "login" && p?.relogin === true) return smsSendResult(await accountCp(() => cp.account("POST", "/v1/auth/sms/send", { purpose: "login", relogin: true, client: clientInfo() })));
      const phone = smsPhoneInput(p?.phone);
      // 绑定要会话（控制面通道带上本机的会话头）；登录、找回不看会话
      return smsSendResult(await accountCp(() => cp.account("POST", "/v1/auth/sms/send", { phone, purpose, client: clientInfo() })));
    },
    "account.bind_phone": async (p, id) => {
      const cp = requireCpAccount();
      const phone = smsPhoneInput(p?.phone);
      const sms_code = typeof p?.sms_code === "string" ? p.sms_code.replace(/\s+/g, "") : "";
      const password = typeof p?.password === "string" && p.password !== "" ? p.password : undefined;
      const j = await accountCp(() => cp.account("POST", "/v1/auth/phone", { phone, sms_code, ...(password !== undefined ? { password } : {}) }));
      const acc = (j.account ?? {}) as Record<string, unknown>;
      audit(db, id, "account.phone_bind", "user", id.userId, undefined, keyctx);
      return { ok: true, phone: typeof acc.phone === "string" && /^\d{3}\*{4}\d{4}$/.test(acc.phone) ? acc.phone : null };
    },
    // ─── 中软侧操作记录（第 9 批 S14）：取回、验控制面签名与哈希链、本机留存；律所管理员与合伙人可看、可导出 ───
    "control_plane.audit": async (p, id) => {
      requireFirmAdmin(id);
      let fetched: { added: number; head: number; withheld: boolean } | null = null;
      let fetch_error: string | null = null;
      if (deps.controlPlane) {
        try {
          fetched = await deps.controlPlane.fetchAudit();
        } catch (e) {
          fetch_error = (e as Error)?.message ?? "fetch_failed";
          // 本机成员角色与设备证书角色不一致（控制面按证书判断）：写明原因（复核 S9A-18）
          if (fetch_error === "revoker_required") fetch_error = "device_role_required";
        }
      }
      const limit = Math.max(1, Math.min(500, Number(p?.limit ?? 200) || 200));
      const before = p?.before_seq === undefined ? undefined : Number(p.before_seq);
      const records = deps.governance ? deps.governance.auditRecords(limit, Number.isSafeInteger(before) ? before : undefined) : [];
      // 第 56 批：姓名与“管理 → 成员”（members.roster）同一个来源 displayNameOf（本人优先用开通时登记的姓名，其次本机成员记录），
      // 不再直接取 users.display_name（那里常是成员编号里的英文名，如 admin）；本人还可以用登录账号上的姓名兜底。
      // 解析不到的给 null，界面降级为“本所成员”“一个成员账号”等不带人名的说法；界面上一律不出现编号。
      const devRows = db.all<{ device_id: string; member_id: string; created_at: string }>(`SELECT device_id, member_id, created_at FROM devices WHERE tenant_id = ? ORDER BY created_at`, [id.tenantId]);
      const devOf = new Map(devRows.map((d) => [d.device_id, d]));
      const session = deps.account?.session() ?? null;
      // 第 72 批（设计评分第三轮 C10）：团队成员名单（见下）另按成员编号、电脑编号、席位编号、这个人的主账号编号对上姓名——
      // 由账号签发钥直接登记的成员电脑不在本机设备表里、凭团队邀请加入的成员本机没有姓名、加入 / 切换记在这个人的主账号上，原来都解析不出、只能写“成员（编号 xxxx）”
      const rosterMember = new Map<string, string>();
      const rosterDevice = new Map<string, { name: string; n: number; of: number }>();
      const rosterSeat = new Map<string, string>();
      const nameOfMember = (memberId: string): string | null => {
        const local = displayNameOf(memberId, null);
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
        if (session && deps.controlPlane && deps.account && ((await deps.account.features?.()) ?? []).includes("workspaces")) {
          const r = (await deps.controlPlane.account("GET", "/v1/firm/members")) as { members?: { aid?: unknown; name?: unknown; person_aid?: unknown; member_slug?: unknown; seat?: { sid?: unknown } | null; devices?: { device_id?: unknown }[] }[] };
          for (const m of r?.members ?? []) {
            if (typeof m.aid !== "string" || typeof m.name !== "string" || !m.name.trim()) continue;
            const nm = m.name.trim().slice(0, 40);
            roster.set(m.aid, nm);
            if (typeof m.person_aid === "string" && !roster.has(m.person_aid)) roster.set(m.person_aid, nm);
            if (typeof m.member_slug === "string") rosterMember.set(`usr_${config.firmSlug}_${m.member_slug}`, nm);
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
      const mySid = deps.governance?.seatInfo().sid ?? null;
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
        mode: deps.controlPlane ? "control_plane" : "local_dev",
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
      requireFirmAdmin(id);
      if (!deps.governance) throw notFound("中软侧操作记录");
      // 导出前先取一次最新（复核 S9A-12）；取不到照常导出本机留存的，并写明截至哪一次取回
      let fetchNote: string | null = null;
      if (deps.controlPlane) {
        try {
          const f = await deps.controlPlane.fetchAudit();
          if (f.withheld) fetchNote = "cloud_withheld";
        } catch (e) {
          fetchNote = String((e as Error)?.message ?? "fetch_failed").slice(0, 60);
        }
      }
      const records: CpAuditRecord[] = [];
      for (let before: number | undefined; ; ) {
        const page = deps.governance.auditRecords(1000, before);
        records.push(...page);
        if (page.length < 1000) break;
        before = page.at(-1)!.seq;
      }
      records.reverse();
      // 导出原记录（含 prev/hash，收件人可自行验链）；只有代码与编号
      const signed = deps.governance.signedAuditPage();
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
      audit(db, id, "control_plane.audit_export", "tenant", id.tenantId, sha256Hex(text), keyctx);
      const filename = `zr-cloud-operations-${new Date().toISOString().slice(0, 10)}.json`;
      if (!p?.save_path) return { filename, saved: false, count: records.length, data_base64: Buffer.from(text, "utf8").toString("base64") };
      const saved = writeExportFile(String(p.save_path), Buffer.from(text, "utf8"), config.workspaceDir);
      return { filename: saved.name, saved: true, count: records.length };
    },
    // 公钥变更只影响本机今后向该设备包裹事项密钥：由本机当前成员核对（事项密钥由各成员设备各自包裹；复核 S6-A03）
    "devices.key_changes.confirm": (p, id) => {
      const member = db.get(`SELECT 1 AS x FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId]);
      if (!member) throw forbidden("需要本所成员身份");
      if (!deps.governance) throw notFound("公钥变更");
      const r = deps.governance.confirmKeyChange(String(p?.device_id ?? ""), String(p?.safety_code ?? ""), id.userId);
      if (!r.ok) throw validation(r.reason);
      return { ok: true, note: "已核对本机识别码，换用对方电脑的新密钥：此后本机交给这台电脑的事项密钥用新密钥加密" };
    },

    // ─── 设备与密钥纪元（§5.3：吊销设备证书 → tenant 纪元递增；撤权校验不依赖时钟） ───
    "devices.list": (_p, id) => {
      const rows = db.all(
        `SELECT device_id, member_id, role, status, revoked_at, revoked_epoch, key_epoch_at_issue, created_at
           FROM devices WHERE tenant_id = ? ORDER BY created_at`,
        [id.tenantId],
      );
      // 本机安全码（同事核对本机公钥变更时由本人读出；复核 S6-A03）
      return { devices: rows, tenant_epoch: currentTenantEpoch(db, id.tenantId), my_device_id: keyctx.device.deviceId, my_safety_code: deps.governance?.mySafetyCode() ?? null };
    },

    "devices.revoke": async (p, id) => {
      const role = db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId])?.role;
      if (role !== "firm_admin" && role !== "partner") throw forbidden("吊销设备需要管理员或合伙人角色");
      const deviceId = String(p?.device_id ?? "");
      const dev = db.get<any>(`SELECT device_id, status FROM devices WHERE device_id = ? AND tenant_id = ?`, [deviceId, id.tenantId]);
      if (!dev) throw notFound("设备");
      // 停用这台电脑自己须明确说明（复核 R15A-03：界面不提供；只给运维与用例）
      if (deviceId === keyctx.device.deviceId && dev.status !== "revoked" && p?.self !== true) throw validation("不能在这台电脑上停用它自己：请在另一台管理员或合伙人的电脑上操作");
      if (dev.status === "revoked") return { device_id: deviceId, status: "revoked", tenant_epoch: currentTenantEpoch(db, id.tenantId), note: "设备此前已吊销" };
      const reason = String(p?.reason ?? "管理员吊销");
      db.tx(() => {
        const next = currentTenantEpoch(db, id.tenantId) + 1;
        db.run(`UPDATE devices SET status = 'revoked', revoked_at = ?, revoked_epoch = ? WHERE device_id = ?`, [new Date().toISOString(), next, deviceId]);
        db.run(`INSERT INTO key_epochs (scope, scope_id, epoch, reason) VALUES ('tenant', ?, ?, ?)`, [id.tenantId, next, `device.revoke ${deviceId}：${reason}`]);
        // 同步到控制面（复核 S6-A12、S6-B04）：墓碑与待同步队列和本机吊销在同一事务里（复核 S6-B36：不会留下“本机已吊销、却永远不同步”）
        deps.governance?.recordLocalRevocation(deviceId);
      });
      audit(db, id, "device.revoke", "device", deviceId, undefined, keyctx);
      // 立即尝试一次；完成以控制面签名的设备目录把该设备列为吊销为准（复核 S6-B31），不成功留在队列里随每次同步重试
      const cp = deps.controlPlane ? await deps.controlPlane.syncRevocation(deviceId).catch(() => "pending" as const) : "not_configured";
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
        tenant_epoch: currentTenantEpoch(db, id.tenantId),
        control_plane: cp,
        lawyer_note: lawyerNote[cp] ?? lawyerNote.not_configured,
        note: `已吊销并推进密钥纪元：该设备写入共享文件夹的段此后一律拒收（含吊销前尚未导入的部分）；其历史签名仍可验签（状态如实单列）；已解密、已导出的明文无法远程收回${cpNote[cp] ?? ""}`,
      };
    },

    // ─── 事项成员与密钥分发（§5.3：加入补包裹、移出轮换密钥） ───
    "matters.members.add": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      // 成员链（第 12 批）：先补写到期的吊销标记、刷新投影（下面的负责人检查读投影）
      refreshChain(chainDeps(id), matter.matter_id);
      requireMatterOwner(db, matter.matter_id, id, "只有事项负责人能加人或移出同事");
      requireRelayController(matter.matter_id, "加人");
      requireNoSyncAlert(matter.matter_id, "加人");
      // 结案或已删除的事项不再加入成员（复核 C-A05；须先重新打开）
      requireActiveMatter(db, matter.matter_id);
      const userId = String(p?.user_id ?? "");
      if (!userId) throw validation("需要 user_id");
      assertMayJoin(db, matter.matter_id, userId);
      const matterRole = String(p?.matter_role ?? "editor");
      if (!["owner", "editor", "reviewer", "issuer", "viewer"].includes(matterRole)) throw validation("matter_role 非法");
      // 中继控制成员降为非负责人之前须先移交（第 12 批：否则此后谁都不能在中继上调整成员、轮换密钥）
      if (matterRole !== "owner" && deps.shareRelay?.controllerOf(matter.matter_id) === userId) {
        const nm = displayNameOf(userId) ?? userId;
        const roleText = matterRole === "viewer" ? "只看" : matterRole === "editor" ? "一起办" : "非负责人";
        // 律师端没有移交入口（matters.relay_handoff 只在内核）：请管理员协助
        throw new DomainError("forbidden", `${nm}负责这个事项与同事之间的同步，不能改成${roleText}：请联系管理员`, 403, { reason: "relay_controller_role_change", controller_user_id: userId, controller_name: nm });
      }
      // 第 73 批（D-308，契约 §2.4）：账号工作空间里只认团队同事名单里在用的成员（连不上用缓存；缓存也没有 → roster_unavailable），存名单里的真实姓名
      const roster = await rosterForMutation(id);
      const name = roster ? requireRosterActive(roster, userId).name : displayNameOf(userId, null);
      // 成员链（第 12 批）：加人与改角色是成员事件，带对方在用设备在当前纪元的包裹摘要
      const chained = hasChain(db, matter.matter_id);
      const r = db.tx(() => {
        noteMemberUser(id, userId, name);
        return chained ? addOrUpdateMember(chainDeps(id), matter.matter_id, userId, matterRole) : addMemberRows(id, matter.matter_id, userId, matterRole);
      });
      audit(db, id, "matter.member_add", "matter", matter.matter_id, userId, keyctx);
      const canReceive = canReceiveOf(userId, id);
      return {
        matter_id: matter.matter_id,
        user_id: userId,
        name: name ?? userId,
        epoch: r.epoch,
        devices_wrapped: r.wrapped,
        can_receive: canReceive,
        lawyer_note: memberAddedText(name ?? userId, r.wrapped, canReceive, matter.matter_id),
        note: chained
          ? r.wrapped > 0
            ? "已按当前密钥纪元为对方 active 设备补包裹（对方设备方可解事项密钥）；变更已记入成员链"
            : "变更已记入成员链；对方的设备（含之后登记的）由负责人的电脑在同步时自动补发密钥"
          : r.wrapped > 0
            ? "已按当前密钥纪元为对方 active 设备补包裹（对方设备方可解事项密钥）"
            : "对方尚无登记设备：其设备登记后需重新执行补包裹",
      };
    },

    "matters.members.remove": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      // 第 74 批（K-3）：要移出的是负责人、同事名单说他已离开团队、本机却还没收到中软签名的确认：先同步一次控制面（取最新的签名目录）再判断
      {
        const uid0 = String(p?.user_id ?? "");
        const g0 = uid0 ? departedNow(id).get(uid0) : undefined;
        const isOwner0 = !!db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND matter_role = 'owner' AND removed_at IS NULL`, [matter.matter_id, uid0]);
        // 第 74 批（D-330 第 5 条）：签名的离开名单也要 10 分钟内签发（recent），不新鲜同样先同步一次
        if (isOwner0 && g0 && (!g0.confirmed || !g0.recent) && deps.controlPlane && !deps.governance?.exitMode()) {
          const inflight = deps.controlPlane.syncInFlight();
          await (inflight ?? deps.controlPlane.sync()).catch(() => null);
        }
      }
      // 成员链（第 12 批）：先补写到期的吊销标记、刷新投影（下面的负责人检查读投影）
      refreshChain(chainDeps(id), matter.matter_id);
      requireMatterOwner(db, matter.matter_id, id, "只有事项负责人能加人或移出同事");
      requireRelayController(matter.matter_id, "移出同事");
      requireNoSyncAlert(matter.matter_id, "移出同事");
      const userId = String(p?.user_id ?? "");
      const target = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matter.matter_id, userId]);
      if (!target) throw notFound("事项成员");
      // 已离所的负责人（他的电脑已全部停用，B-10）可以由其他负责人直接移出：他已不能再操作，留着只会让事项一直挂着一位找不到的负责人
      // 复核 R15A-01：只看“电脑都已停用”会把换电脑、丢电脑的人误判成离所——还须本机有移出记录，或调用方明确确认他已离所
      const targetDevices = db.all<{ status: string }>(`SELECT status FROM devices WHERE tenant_id = ? AND member_id = ? AND role <> 'node'`, [id.tenantId, userId]);
      const allStopped = targetDevices.length > 0 && targetDevices.every((d) => d.status !== "active");
      const removedRecord = !!db.get(`SELECT 1 AS x FROM member_removals WHERE tenant_id = ? AND member_id = ?`, [id.tenantId, userId]);
      let departed = allStopped && (removedRecord || p?.confirm_departed === true);
      // 第 74 批（K-3，D-313）：团队体系里已离开团队的负责人（被移出 / 本人退出 / 停用，电脑并没有停用）——在册负责人确认后可以把他移出（移出即换新密钥）。
      // 依据只认控制面签名的离开名单（本机目录未过期）：同事名单不是签名文件，只能收紧；还须本机另有在用的负责人（移出后事项不会没人管）。
      // 他若还负责这个事项的同事之间同步，上面的 requireRelayController 已先要求接手（D-315）
      if (target.matter_role === "owner" && !departed) {
        const gone = departedNow(id).get(userId) ?? null;
        if (gone) {
          if (!gone.confirmed) throw validation("名单显示他已离开团队，但这台电脑还没收到中软的确认：联网同步一次后再移出", { reason: "departed_unsigned" });
          // D-330 第 5 条（复核 SR-P2-2）：确认是 10 分钟前的、刚才同步也没取到新的——他可能已被重新启用，先不移出
          if (!gone.recent) throw validation("这台电脑上中软确认他已离开团队的记录超过 10 分钟没有更新（刚才同步也没取到最新的）：联网后再移出", { reason: "departed_stale" });
          if (p?.confirm_departed !== true) throw validation("他已离开团队：确认后才能把他从事项移出——移出后会换新密钥，他电脑上已有的副本收不回", { reason: "departed_unconfirmed" });
          const liveOwners = db
            .all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND matter_role = 'owner' AND removed_at IS NULL AND user_id <> ?`, [matter.matter_id, userId])
            .filter((o) => (o.user_id === id.userId ? !deviceTombstoned(db, keyctx.device.deviceId) : !departedNow(id).has(o.user_id) && hasActiveDevice(id.tenantId, o.user_id)));
          if (liveOwners.length === 0) throw validation("这个事项没有别的在用负责人：现在不能把他移出", { reason: "no_other_owner" });
          departed = true;
        }
      }
      if (target.matter_role === "owner" && !departed) {
        throw validation(allStopped ? "他的电脑都已停用，但这台电脑不知道他是否已离所（也可能正在换电脑）：确认他已离所后再移出" : "不能移出事项负责人（须先移交负责人）", allStopped ? { reason: "departed_unconfirmed" } : undefined);
      }
      const removeAction = target.matter_role === "owner" ? "matter.member_remove_departed" : "matter.member_remove";
      // 第 73 批（D-308，契约 §2.4）：移出的结果说明——他此后拿不到新内容；已同步到他电脑上的不会被收回
      const removedName = displayNameOf(userId) ?? userId;
      const removedText =
        target.matter_role === "owner"
          ? `已把${removedName}移出这个事项，并换了新密钥：他的电脑拿不到此后的新内容；他电脑上已有的副本收不回`
          : `已把${removedName}移出这个事项：他的电脑拿不到此后的新内容；已同步到他电脑上的不会被收回`;
      let newEpoch = 0;
      let wrapped = 0;
      // 成员链（第 12 批）：移出与轮换写在同一条成员事件里（新纪元只包给链上未移出成员的在用设备）
      if (hasChain(db, matter.matter_id)) {
        const r = db.tx(() => rotateChainKey(chainDeps(id), matter.matter_id, { reason: `member.remove ${userId}`, memberChange: { user: userId, role: null } }));
        audit(db, id, removeAction, "matter", matter.matter_id, userId, keyctx);
        // V55 G1c：移出这件事报给中软（编号、时刻、移出后人数；不含内容），同一事项一天移出多人时由云端通知风控
        if (deps.firmGov && deps.controlPlane && matter.collab_scope === CollabScope.team) {
          enqueueRemovals(db, id.tenantId, removalEventsOf(chainDeps(id), matter.matter_id, userId));
          void deps.firmGov.flush("member_removal").catch(() => undefined);
        }
        return {
          matter_id: matter.matter_id,
          removed: userId,
          name: removedName,
          new_epoch: r.epoch,
          devices_wrapped: r.wrapped,
          lawyer_note: removedText,
          note: "已轮换事项密钥（新纪元）：移出成员的设备拿不到新密钥；其历史签名与旧纪元包裹行保留；变更已记入成员链",
        };
      }
      const removeLamport = nextMemberLamport(db, matter.matter_id);
      db.tx(() => {
        // 墓碑（阻断项修复：行级 DELETE 会被同步回灌复活——removed_* + 作者权威 + 较新者胜）
        db.run(`UPDATE matter_members SET removed_at = ?, removed_lamport = ?, author_device = ?, row_lamport = ? WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [
          nowIso(),
          removeLamport,
          keyctx.device.deviceId,
          removeLamport,
          matter.matter_id,
          userId,
        ]);
        // 移出即轮换（§5.3）：新事项密钥只包裹给「有效成员（墓碑过滤）」的 active 设备 + 恢复托管；
        // 旧纪元行保留——旧内容对原持有者可读、新内容不可读
        newEpoch = currentMatterEpoch(db, matter.matter_id) + 1;
        const newKey = generateMatterKey();
        const remaining = wrapForMembers(db, id.tenantId, currentMembersOf(matter.matter_id), newKey);
        for (const d of remaining) {
          db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [matter.matter_id, newEpoch, d.device_id, d.wrapped_key]);
        }
        db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,'recovery',?)`, [matter.matter_id, newEpoch, wrapForEscrow(newKey, keyctx.firm)]);
        db.run(`INSERT INTO key_epochs (scope, scope_id, epoch, reason) VALUES ('matter', ?, ?, ?)`, [matter.matter_id, newEpoch, `member.remove ${userId}`]);
        // 负责人在本机轮换出新纪元（只包给本机认定的成员）：本机的纪元冲突随之解除（第七轮复核 S11B-55 并发轮换的出路）
        db.run(`DELETE FROM sync_alerts WHERE matter_id = ? AND kind = 'epoch_conflict'`, [matter.matter_id]);
        wrapped = remaining.length;
      });
      audit(db, id, removeAction, "matter", matter.matter_id, userId, keyctx);
      return {
        matter_id: matter.matter_id,
        removed: userId,
        name: removedName,
        new_epoch: newEpoch,
        devices_wrapped: wrapped,
        lawyer_note: removedText,
        note: "已轮换事项密钥（新纪元）：移出成员的设备拿不到新密钥；其历史签名与旧纪元包裹行保留",
      };
    },

    // ─── 第 73 批（V47，契约 02 §2.1、§2.3）：同事名单与事项成员视图（律师可调） ───
    "team.roster": async (_p, id) => {
      const r = await loadRoster(id, 60_000);
      return {
        available: r.available,
        ...(r.available ? {} : { reason: r.reason }),
        fetched_at: r.fetched_at,
        members: r.members.map((m) => ({ user_id: m.user_id, member_slug: m.member_slug, name: m.name, role: m.role, status: m.status, seat: m.seat, can_receive: m.status === "active" && canReceiveOf(m.user_id, id), is_me: m.user_id === id.userId })),
      };
    },
    // 第 73 批（实拍补）：管理员开通同事之间同步后，成员电脑原要等下一次控制面同步（缺省 10 分钟）才知道——界面打开团队页、事项成员页、
    // 侧栏团队共享提示可见时调这里：同步状态还是“没开通 / 不知道”且距上次控制面同步超过 60 秒才立即同步一次（已有同步在跑就等它）；
    // 已开通、没配中继的不同步；节流对没开通的律所同样有效（界面再频繁地调也至多每 60 秒一次）
    "team.refresh_share_state": async (p, id) => {
      const mid = typeof p?.matter_id === "string" && p.matter_id ? (requireMatterAccess(db, p.matter_id, id).matter_id as string) : null;
      // 第 74 批（10a F-6）：policy = true（打开团队页）——不论同步状态，按同一节流（单飞、至多每 60 秒一次）同步一次控制面：
      // 另一位管理员刚发布的续期 / 关闭 / 开通，发起人与其他电脑打开团队页即看到（原来已开通时不同步，要等下一次例行同步，最长约 10 分钟）
      const anyState = p?.policy === true;
      const team = mid ? db.get<{ collab_scope: string }>(`SELECT collab_scope FROM matters WHERE matter_id = ?`, [mid])?.collab_scope === CollabScope.team : false;
      const stateNow = () => syncStateOf(mid ?? "", team);
      const cp = deps.controlPlane;
      // 第 73 批（P2-2）：给了团队共享事项、本机不是负责人时顺带核对是否已被移出（每个事项至多每 60 秒一次）
      if (mid && team && deps.shareRelay) await deps.shareRelay.probeRemoved(mid).catch(() => false);
      const before = stateNow();
      // 第 73 批（P2-1）：没有席位也可能刚分配——同样按节流同步一次（取到席位令牌后放下中继凭据的退避）
      // 第 74 批（D-319）：规则已过期（expired）同样按节流同步一次——管理员刚续期，成员打开团队页即恢复
      if (!cp || deps.governance?.exitMode() || !(anyState || before === "not_allowed" || before === "unknown" || before === "no_seat" || before === "expired")) return { refreshed: false, sync: before };
      const inflight = cp.syncInFlight();
      if (inflight) {
        await inflight.catch(() => null);
      } else {
        // 复测 P3-C：只按“上次由这里发起的同步”节流（例行同步不计）——打开团队页即立即刷新，再频繁地打开也至多每 60 秒一次
        if (Date.now() - shareRefreshAt < SHARE_REFRESH_MIN_MS) return { refreshed: false, sync: before };
        shareRefreshAt = Date.now();
        await cp.sync().catch(() => null);
      }
      if (before === "no_seat" && deps.governance?.seatToken()) deps.shareRelay?.clearCredentialBackoff();
      const after = stateNow();
      // 规则刚放开：立刻收发一次（收件循环在不能收发时 30 秒才再看一次）
      if (after !== before && deps.shareRelay && !deps.shareRelay.blocked()) void deps.shareRelay.sync().catch(() => undefined);
      return { refreshed: true, sync: after };
    },
    "matters.members.list": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      // 名单只用来标姓名与“已离开团队”：两分钟内取过的直接用；取不到用缓存；会话失效等也不挡住看成员
      let roster: Map<string, RosterMember> | null = null;
      try {
        const r = await loadRoster(id, 120_000);
        roster = r.members.length > 0 ? new Map(r.members.map((m) => [m.user_id, m])) : null;
      } catch {
        const c = cachedRoster(id);
        roster = c ? new Map(c.members.map((m) => [m.user_id, m])) : null;
      }
      const nodeMembers = new Set(db.all<{ member_id: string }>(`SELECT DISTINCT member_id FROM devices WHERE tenant_id = ? AND role = 'node'`, [id.tenantId]).map((r) => r.member_id));
      const rows = db
        .all<{ user_id: string; matter_role: string; added_at: string }>(`SELECT user_id, matter_role, added_at FROM matter_members WHERE matter_id = ? AND removed_at IS NULL ORDER BY added_at, user_id`, [matter.matter_id])
        .filter((r) => r.user_id !== "node_service" && !nodeMembers.has(r.user_id));
      const myRole = rows.find((r) => r.user_id === id.userId)?.matter_role ?? null;
      const isOwner = myRole === "owner";
      const team = matter.collab_scope === CollabScope.team;
      // 第 73 批（P2-2）：本机不是负责人的团队共享事项：向中继核对本机还是不是读者（每个事项至多每 60 秒一次）
      const removedMe = team && !isOwner && deps.shareRelay ? await deps.shareRelay.probeRemoved(matter.matter_id).catch(() => removedFromMatter(matter.matter_id)) : false;
      // 能不能在这台电脑上改成员（负责人；经中继同步的须是控制成员；本机无法确认负责人时不能；结案的不加人）
      const foreign = deps.shareRelay?.foreignController(matter.matter_id) ?? null;
      const blocked = !!db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind = 'owner_unverifiable'`, [matter.matter_id]);
      // 第 74 批（D-313）：离开团队按签名的离开名单或同事名单（两者有其一即标“已离开团队”）；departed_confirmed = 签名且本机目录未过期（移出已离开的负责人只认这一项）
      const gone = departedNow(id);
      const members = rows
        .map((r) => {
          const m = roster?.get(r.user_id) ?? null;
          const g = r.user_id === id.userId ? null : (gone.get(r.user_id) ?? null);
          const rosterGone = !!m && m.status !== "active" && r.user_id !== id.userId;
          return {
            user_id: r.user_id,
            name: m?.name ?? displayNameOf(r.user_id) ?? r.user_id,
            matter_role: r.matter_role,
            can_receive: canReceiveOf(r.user_id, id),
            seat: m?.seat ?? null,
            departed: rosterGone || !!g,
            departed_reason: g?.reason ?? (rosterGone ? (m!.status as "removed" | "left" | "disabled") : null),
            departed_confirmed: r.user_id === id.userId ? false : departedConfirmed(id, r.user_id),
            is_me: r.user_id === id.userId,
            added_at: r.added_at,
          };
        })
        .sort((a, b) => (a.matter_role === "owner" ? 0 : 1) - (b.matter_role === "owner" ? 0 : 1) || a.added_at.localeCompare(b.added_at));
      // 第 74 批（D-315）：同步管理由一位已离开团队的同事负责时，在册负责人可以接手（confirmed = 签名的离开名单；只有名单说离开时先同步一次再接手）。
      // D-330 第 1 条：“他的电脑全部停用”不再算（中软那边同样不认：在职的人换电脑时同事不能抢走同步管理）
      const ctlGone = !!foreign && foreign !== "~" && foreign !== "?" && gone.has(foreign);
      // 第 74 批（修复 FX5，A·P2-4）：负责人转让停在“等对方同步一次”（本机发起、还没交完）：成员页持续显示状态行与“继续交接”
      const transferPending = team && isOwner && !removedMe ? transferPendingOf(matter.matter_id, id, roster) : null;
      const takeover =
        team && isOwner && ctlGone && !removedMe
          ? { available: true, controller_user_id: foreign!, controller_name: realNameOf(foreign!, id.tenantId), confirmed: !!gone.get(foreign!)?.confirmed }
          : null;
      return {
        matter_id: matter.matter_id,
        collab_scope: matter.collab_scope,
        my_role: myRole,
        is_owner: isOwner,
        can_manage: isOwner && !foreign && !blocked && !removedMe && !(team && deletedByOwner(matter.matter_id)) && (matter.lifecycle ?? "active") === "active",
        removed_me: removedMe,
        // 第 74 批（D-320）：负责人已删除这个事项（删除声明核验通过；sync 为 deleted）
        deleted_by_owner: team && deletedByOwner(matter.matter_id),
        // 第 74 批（D-330）：中软上的副本被异常删除（原因未确认；sync 为 copy_missing）
        relay_copy_missing: team && relayCopyMissing(matter.matter_id),
        relay_controller: deps.shareRelay?.controllerOf(matter.matter_id) ?? null,
        takeover,
        transfer_pending: transferPending,
        members,
        sync: syncStateOf(matter.matter_id, team),
      };
    },

    // ─── 第 73 批（D-309，契约 §2.6）：同事之间同步的开通与续期（管理员电脑；签名在本机管理员设备上做） ───
    "firm_policy.share_relay_status": async (_p, id) => shareRelayStatusView(id),
    "firm_policy.share_relay_enable": async (p, id) => {
      requireShareRelayManager(id);
      if (!relayConfigured()) throw validation("中软还没开通同事之间同步（共享通道还没部署）：开通后再来", { reason: "relay_not_configured" });
      const ttl = ttlDaysParam(p?.ttl_days);
      const st = await shareRelayStatusView(id);
      if (st.state === "allowed") return { ...st, published: false, lawyer_note: "同事之间同步已开通" };
      // D-311（取代 D-94 的“须中软重置”约定）：关闭后再开通与首次开通同一流程（管理员签名门限）；控制面与中继都只看现行规则，不需要也不拦
      const body = shareRelayBodies().enable;
      if (!body) throw new DomainError("provider_unavailable", "这台电脑上的律所策略认不出：请先同步一次再开通", 502, { reason: "policy_unrecognized" });
      return shareRelaySign(id, "enable", body, ttl, draftIdParam(p?.draft_id));
    },
    "firm_policy.share_relay_renew": async (p, id) => {
      requireShareRelayManager(id);
      if (!relayConfigured()) throw validation("中软还没开通同事之间同步（共享通道还没部署）", { reason: "relay_not_configured" });
      const body = shareRelayBodies().renew;
      if (!body) throw validation("同事之间同步还没开通：请先开通", { reason: "not_enabled" });
      return shareRelaySign(id, "renew", body, ttlDaysParam(p?.ttl_days), draftIdParam(p?.draft_id));
    },

    // ─── 开放导出（§7.3：事件 JSON Lines + 证书与签发证明，可离线验签，不靠数据锁定续费） ───
    "matters.exportLedger": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const events = db.all<any>(`SELECT * FROM signed_events WHERE matter_id = ? ORDER BY seq`, [matter.matter_id]);
      const deviceIds = [...new Set(events.map((e) => e.signer_device_id as string))];
      const deviceRows = deviceIds
        .map((d) => db.get(`SELECT device_id, member_id, role, status, cert_json FROM devices WHERE device_id = ?`, [d]))
        .filter(Boolean);
      const approvalProofs = db.all<any>(
        `SELECT a.approval_id, a.artifact_version_id, a.artifact_sha256, a.signed_payload, a.signature, a.signer_device_id, a.key_epoch
           FROM approvals a JOIN artifact_versions av ON av.artifact_version_id = a.artifact_version_id
          WHERE av.matter_id = ? AND a.signed_payload IS NOT NULL ORDER BY a.created_at`,
        [matter.matter_id],
      );
      const lines = [
        JSON.stringify({
          type: "header",
          firm_root_public_key: keyctx.firm.rootPublicKeyPem,
          tenant_id: id.tenantId,
          matter_id: matter.matter_id,
          exported_at: new Date().toISOString(),
          format: "kwl-ledger-export-v1",
          note: "开放导出（§7.3）：签名事件 JSON Lines + 设备证书 + 签发证明包；第三方可不依赖本数据库离线验签",
        }),
        // 见证行自带 type 列（事件类型）：改名 event_type，行类型标记放最后，不被覆盖（与结案归档同口径）
        ...events.map((e) => JSON.stringify({ ...e, event_type: e.type, type: "signed_event" })),
        ...deviceRows.map((d) => JSON.stringify({ type: "device_cert", ...d })),
        ...approvalProofs.map((a) => JSON.stringify({ type: "approval_proof", ...a })),
      ];
      audit(db, id, "matter.export_ledger", "matter", matter.matter_id, undefined, keyctx);
      return {
        filename: `ledger-${matter.matter_id}-${new Date().toISOString().slice(0, 10)}.jsonl`,
        content: lines.join("\n") + "\n",
        signed_events: events.length,
        approval_proofs: approvalProofs.length,
      };
    },

    // ─── 法规库状态（§9：界面显示「法规库最后更新日」；签名无效时内核已拒载，不会走到这里） ───
    "lawdb.status": (_p, _id) => {
      const st = lawdb.status();
      // 覆盖范围如实说（第 13 批，评审 Z1）：收录不足 50 部即“演示范围”——多数引用无法自动核对，复核页要求逐条人工核对
      const level = st.laws_count < 50 ? "sample" : st.laws_count < 300 ? "partial" : "standard";
      // V23（2026-11-20 核验）：来源按登记如实说——36 部已是官方发布文本，不再统称“演示范围”；全是演示数据时才这么写
      const official = st.source_breakdown.find((b) => b.reliability === "official_text_collected");
      const others = st.source_breakdown.filter((b) => b.reliability !== "official_text_collected");
      const short: Record<string, string> = { demo_seed: "为演示数据", inferred_from_amendment_decision: "依据修改决定推定" };
      const origin = official
        ? `（${official.laws} 部按官方发布文本采集${others.length > 0 ? `；另有 ${others.map((b) => (b.reliability === "official_metadata_only" ? `${b.laws} 部只登记了目录（条数与施行日，未收正文）` : `${b.articles} 条${short[b.reliability] ?? `来源类别为 ${b.reliability || "未登记"}`}`)).join("、")}` : ""}）`
        : "（演示范围）";
      // 第 78 批：收到 50 部后进“partial”档，库外引用照样核对不了——“只收录 / 库外无法自动核对”的说法到 standard 才去掉
      const scope = level !== "standard" ? `目前只收录 ${st.laws_count} 部法律法规、${st.articles_count} 条正文${origin}，库外的引用无法自动核对` : `收录 ${st.laws_count} 部 / ${st.versions_count} 个版本${official ? origin : ""}`;
      const collected = official?.collected_until ? ` · 条文采集截至 ${official.collected_until}` : "";
      // 期限计算用的节假日表：随法规库签名分发的，还是应用内置的（v9.4 第 22 批，偏离 D-128 回归计划）
      const hs = holidaySource();
      const hy = hs.years_covered;
      const holidays = { from: hs.from, years: hy, text: `节假日表 ${hy.length ? `${hy[0]}—${hy[hy.length - 1]} 年` : "未收录"}（${hs.from === "package" ? "随法规库更新" : "应用内置"}）` };
      return {
        ...st,
        coverage: { level, laws: st.laws_count, articles: st.articles_count },
        holidays,
        display: `${scope} · 法规库最后更新 ${st.built_at.slice(0, 10)}${collected} · 签名有效 · ${holidays.text}`,
      };
    },

    // ─── 在线内容更新（第 8 批；v9.2 §5.1 S6 法规增量包、S7 方法模板分发）：只取中软签名的公开内容，不带任何事项信息 ───
    "content.status": () => {
      if (!deps.content) return { configured: false };
      return deps.content.status();
    },
    "content.check": async (p) => {
      if (!deps.content) return { results: [] };
      const kinds = p?.kind === "lawdb" || p?.kind === "skills" ? [p.kind as "lawdb" | "skills"] : (["lawdb", "skills"] as const);
      const results = [];
      for (const k of kinds) results.push(await deps.content.check(k));
      return { results, status: deps.content.status() };
    },

    // ─── 共享文件夹同步（§7.1/§7.2：段式导出/摄取/状态；个人事项与无权限事项不出本机） ───
    "sync.export": (p, id) => {
      assertNotExitMode("同步");
      assertFolderSyncAllowed(id);
      const shareDir = String(p?.share_dir ?? "");
      if (!shareDir) throw validation("需要 share_dir（律所自有共享目录，§7.2）");
      const r = syncExport(syncDepsOf(id), { shareDir, ...(p?.matter_id ? { matterId: String(p.matter_id) } : {}) });
      audit(db, id, "sync.export", "tenant", id.tenantId, `${r.segments.length} 段 / ${r.rowsExported} 行`, keyctx);
      return {
        ...r,
        note: "已封口写段（临时名→原子改名）；只同步团队事项，个人事项已跳过；共享目录只是介质，本机 SQLite 即权威",
      };
    },

    "sync.import": (p, id) => {
      assertNotExitMode("同步");
      assertFolderSyncAllowed(id);
      const shareDir = String(p?.share_dir ?? "");
      if (!shareDir) throw validation("需要 share_dir");
      const r = syncImport(syncDepsOf(id), { shareDir });
      audit(db, id, "sync.import", "tenant", id.tenantId, `${r.segmentsApplied} 段应用 / ${r.rowsApplied} 行 / 冲突 ${r.conflicts.length}`, keyctx);
      return {
        ...r,
        note: "只认已封口段；忽略半成品与冲突副本命名（见 warnings）；无权限事项已跳过；被吊销设备写入的段一律拒收（含吊销前尚未导入的部分）",
      };
    },

    "sync.status": (p, id) => {
      const st = syncStatus({ db, blobs, keyctx, tenantId: id.tenantId }, { ...(p?.share_dir ? { shareDir: String(p.share_dir) } : {}) }) as { matters: { matter_id: string; collab_scope: string }[] };
      // 每个团队事项的成员链概况（复核 S12B-13：是否锚定、待定条数、链上纪元）
      for (const m of st.matters) if (m.collab_scope === "team") (m as Record<string, unknown>).member_log = chainSummary(chainDeps(id), m.matter_id);
      return { ...st, alerts: syncAlertsView(db, keyctx.device.deviceId) };
    },

    // ─── 成员链（第 12 批；member-log.ts） ───
    // 事项的成员链概况与事件列表（只有编号、种类、作者成员、逻辑时钟与状态；不含包裹）
    "matters.member_log": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const summary = chainSummary(chainDeps(id), matter.matter_id);
      if (!summary.anchored) return { matter_id: matter.matter_id, ...summary, events: [] };
      const v = chainView(chainDeps(id), matter.matter_id);
      const events = [...v.events.values()]
        .sort((a, b) => a.p.lamport - b.p.lamport || (a.id < b.id ? -1 : 1))
        .map((e) => {
          const st = v.status.get(e.id);
          const b = e.p.body as Record<string, unknown>;
          const key = b.key as { epoch?: number } | undefined;
          return {
            event_id: e.id,
            kind: e.p.kind,
            lamport: e.p.lamport,
            at: e.p.at,
            author_member: e.member,
            author_device: e.p.author_device,
            user: typeof b.user === "string" ? b.user : null,
            role: b.role === undefined ? undefined : b.role,
            epoch: key?.epoch ?? null,
            status: st?.s ?? "pending",
            reason: st && st.s !== "valid" ? st.why : null,
            root: v.root?.id === e.id,
          };
        });
      return { matter_id: matter.matter_id, ...summary, events };
    },
    // 中继控制成员移交（D-94 在链上表达）：本人须是中继上的控制成员，对方须是链上在册的负责人；先调中继（控制权以中继为准），成功后写 control 事件
    "matters.relay_handoff": async (p, id) => {
      assertNotExitMode("中继控制成员移交");
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      refreshChain(chainDeps(id), matter.matter_id);
      requireMatterOwner(db, matter.matter_id, id, "中继控制成员移交需要事项负责人角色");
      // 有同步告警时不移交（复核 S12A-13：待定事件可能正改变谁是负责人）
      // 第 74 批（D-314）：拒绝原因带 detail.reason，负责人转让据此换成律师层的话
      if (db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind <> 'revoked_change'`, [matter.matter_id])) throw new DomainError("forbidden", "这个事项有团队同步告警，处理之前不能移交中继控制成员", 403, { reason: "sync_alert" });
      if (!deps.shareRelay) throw new DomainError("provider_unavailable", "共享中继未启用", 503);
      if (!hasChain(db, matter.matter_id)) throw validation("该事项还没有成员链：本机同步一次（锚定）后再移交");
      const to = String(p?.to_user ?? "");
      if (deps.shareRelay.controllerOf(matter.matter_id) !== id.userId) throw new DomainError("forbidden", "只有中继上的控制成员（最先经中继同步该事项的负责人）可以移交", 403, { reason: "not_controller" });
      if (to === id.userId) throw validation("不能移交给自己");
      // 对方按成员链（不是投影）须是在册负责人（复核 S12A-13）
      if (chainView(chainDeps(id), matter.matter_id).members.get(to)?.role !== "owner") throw validation("只能移交给本事项在册的负责人（须先把对方设为负责人）");
      // 先按链核一次本人仍是负责人（复核 S12B-24：先改中继、后写链，写链失败时中继上其实已移交）
      if (chainView(chainDeps(id), matter.matter_id).members.get(id.userId)?.role !== "owner") throw forbidden("这台电脑按成员链已不是负责人，不能移交（请先同步）");
      let controller: string;
      try {
        controller = (await deps.shareRelay.handoffControl(matter.matter_id, to)).controller;
      } catch (e) {
        const code = (e as { code?: string })?.code ?? "relay_push_failed";
        if (code === "to_not_reader") throw validation("对方还没有经中继同步过这个事项，或他的电脑已不在这个事项的读者里（含已停用）：请对方先打开并同步一次，再移交", { reason: "to_not_reader" });
        if (code === "not_controller") throw new DomainError("forbidden", "中继上的控制成员已不是你（可能上一次移交已经生效）：这台电脑正在向中继重新确认，请稍后查看", 403, { reason: "not_controller" });
        throw new DomainError("provider_unavailable", `中继暂时不能办理移交（${code}），请稍后再试`, 503, { reason: "relay_unavailable" });
      }
      let chainNote = "移交已记入成员链";
      try {
        db.tx(() => writeEvent(chainDeps(id), matter.matter_id, "control", { to }));
      } catch {
        // 中继上已经移交（控制权以中继为准）；只是链上的记录没写成（等待中继答复期间本机被降级等）：如实说明，不报失败
        chainNote = "成员链上的移交记录没有写成（这台电脑在移交期间已不是负责人），其他成员的电脑会从中继得知新的控制成员";
      }
      audit(db, id, "matter.relay_handoff", "matter", matter.matter_id, to, keyctx);
      return { matter_id: matter.matter_id, controller, note: `已移交中继控制成员：此后这个事项的成员调整与密钥轮换须由对方操作；${chainNote}` };
    },
    // 第 74 批（D-314，A6 K-2）：把负责人交给同事。按序：① 对方须是同事名单里在用、能接收团队共享事项、本事项在册的成员；
    // ② 链上把对方设为负责人（他还不是时）；③ 本人是中继上的控制成员则移交控制（对方还没在这个事项里同步过自己的改动 → 停在这一步，
    // 如实返回 waiting_sync，本人仍是负责人；再调一次即从这里续做）；④ 前三步都成才把本人降为“一起办 / 只看”。
    // 每一步都是本人负责人设备签名的成员事件；不经管理员、律所根与恢复托管；控制权没交出之前一律不降级本人（同 members.add 的保护）。
    /**
     * 第 74 批 FX9（设计评分 P3-2）：撤销一次停在“等对方同步一次”的负责人转让（选错人、对方已离开团队）。只记一条本机审计、收起待续状态；
     * 不改同事名单——对方已被设为负责人的仍是负责人（界面如实说，要改回在他那一行改角色，已离开的走“从事项移出…”）。
     */
    "matters.owner_transfer_cancel": async (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const mid = matter.matter_id as string;
      requireMatterOwner(db, mid, id, "只有事项负责人能撤销交接");
      const roster = matter.collab_scope === CollabScope.team ? await rosterForMutation(id).catch(() => null) : null;
      const pend = transferPendingOf(mid, id, roster);
      if (!pend) throw new DomainError("conflict", "这个事项没有进行中的负责人交接（可能已经交完或已撤销）：请刷新后查看", 409, { reason: "no_pending_transfer" });
      audit(db, id, "matter.owner_transfer_cancelled", "matter", mid, canonicalJson({ to: pend.to_user }), keyctx);
      const stillOwner = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [mid, pend.to_user])?.matter_role === "owner";
      return { matter_id: mid, cancelled: true, to_user: pend.to_user, name: pend.name, departed: pend.departed, to_still_owner: stillOwner };
    },
    "matters.owner_transfer": async (p, id) => {
      assertNotExitMode("把负责人交给同事");
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      const mid = matter.matter_id as string;
      refreshChain(chainDeps(id), mid);
      requireMatterOwner(db, mid, id, "只有事项负责人能把负责人交给同事");
      if (matter.collab_scope !== CollabScope.team) throw validation("这个事项只在你的电脑上，没有同事可以接手：要交给同事，请先改为团队共享并加进他", { reason: "not_team" });
      requireActiveMatter(db, mid);
      if (!hasChain(db, mid)) throw validation("这台电脑还没确认这个事项的同事名单：先同步一次再交", { reason: "chain_missing" });
      const to = String(p?.to_user ?? "");
      if (!to || to === id.userId) throw validation("请选择接手的同事", { reason: "to_invalid" });
      const after = p?.my_role_after ?? "editor";
      if (after !== "editor" && after !== "viewer") throw validation("交出后你的角色须为 editor（一起办）或 viewer（只看）", { reason: "my_role_after_invalid" });
      // ① 对方：本事项在册成员、名单里在用、能接收
      const row = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [mid, to]);
      if (!row) throw validation("对方不是这个事项的成员：先把他加进事项，再把负责人交给他", { reason: "not_matter_member" });
      const roster = await rosterForMutation(id);
      const rm = roster?.get(to) ?? null;
      const who = rm?.name ?? displayNameOf(to, "这位同事")!;
      if (roster && (!rm || rm.status !== "active")) {
        throw teamFault("member_not_in_team", `${who}已不在团队里（${rm?.status === "disabled" ? "已停用" : "已离开团队"}）：不能把负责人交给他`, 409, { user_id: to, reason: rm ? rm.status : "not_in_roster" });
      }
      if (!canReceiveOf(to, id)) throw validation(`${who}的电脑现在不能接收团队共享事项（还没经团队确认，或电脑都已停用）：等他的电脑可以接收后再交给他`, { reason: "to_cannot_receive" });
      requireNoSyncAlert(mid, "把负责人交给同事");
      if (db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind <> 'revoked_change'`, [mid])) throw new DomainError("forbidden", "这个事项的同事之间同步有异常（见事项成员页的提示），处理好之前不能把负责人交出去", 403, { reason: "sync_alert" });
      const relay = deps.shareRelay ?? null;
      const fc = relay?.foreignController(mid) ?? null;
      // 不知道同步由谁管理（刚开始收发、所内规则要更新）：与加人、移出同一句（requireRelayController）
      if (fc === "?" || fc === "~") requireRelayController(mid, "把负责人交给同事");
      // ② 链上把对方设为负责人（同 members.add：名单、控制成员、告警、结案的门禁都在那里再核一次）
      let ownerSet = false;
      if (chainView(chainDeps(id), mid).members.get(to)?.role !== "owner") {
        try {
          await api["matters.members.add"]!({ matter_id: mid, user_id: to, matter_role: "owner" }, id);
        } catch (e) {
          if ((e as DomainError)?.code === "member_not_in_team") throw teamFault("member_not_in_team", `${who}已不在团队里：不能把负责人交给他`, 409, { user_id: to, reason: (e as DomainError).detail?.reason ?? "not_in_roster" });
          throw e;
        }
        ownerSet = true;
      }
      // ③ 本人是中继上的控制成员：移交（先改中继、后写链，同 matters.relay_handoff）
      let control: "done" | "not_needed" | "waiting_sync" = "not_needed";
      if (relay && relay.controllerOf(mid) === id.userId) {
        try {
          await api["matters.relay_handoff"]!({ matter_id: mid, to_user: to }, id);
          control = "done";
        } catch (e) {
          const why = (e as DomainError)?.detail?.reason;
          if (why === "to_not_reader") control = "waiting_sync";
          else if (why === "not_controller") throw new DomainError("forbidden", "这个事项的同事之间同步刚刚换了人管理（可能上一次已经交出）：这台电脑正在重新确认，请稍后再试", 403, { reason: "not_controller" });
          else if (why === "sync_alert") throw new DomainError("forbidden", "这个事项的同事之间同步有异常（见事项成员页的提示），处理好之前不能把负责人交出去", 403, { reason: "sync_alert" });
          else if ((e as DomainError)?.code === "provider_unavailable") throw new DomainError("provider_unavailable", `${ownerSet ? `已把${who}设为负责人，` : ""}但现在连不上，同事之间同步的管理还没交出去：你仍是负责人，请稍后再试一次`, 503, { reason: "relay_unavailable", owner_set: ownerSet });
          else throw e;
        }
      }
      if (control === "waiting_sync") {
        // 第 74 批（修复 FX5，A·P2-4）：记下交给谁、交出后自己是什么——事项成员页据此持续显示“还没交完”与“继续交接”（transferPendingOf）
        audit(db, id, "matter.owner_transfer_waiting", "matter", mid, canonicalJson({ to, after }), keyctx);
        return {
          matter_id: mid,
          to_user: to,
          name: who,
          state: "waiting_sync",
          owner_set: ownerSet,
          control,
          my_role: "owner",
          lawyer_note: `${ownerSet ? `已把${who}设为负责人；` : ""}还差一步：要等${who}的电脑在这个事项里同步过一次自己的改动（例如导入一份材料或改一处内容），才能把同事之间同步的管理交给他。他做完后回到这里再点一次“继续”；在那之前你仍是负责人。`,
        };
      }
      // ④ 前三步都成：本人降为一起办 / 只看。按链再核一次（等待中继答复期间可能变了）；控制权仍在本人时不降级（否则此后谁都不能调整这个事项的同事）
      refreshChain(chainDeps(id), mid);
      const v = chainView(chainDeps(id), mid);
      if (v.members.get(to)?.role !== "owner") throw new DomainError("conflict", `这台电脑上${who}还不是负责人（可能同事之间的改动还没同步到）：请稍后再试`, 409, { reason: "to_not_owner" });
      if (v.members.get(id.userId)?.role !== "owner") throw new DomainError("conflict", "这台电脑按同事名单已不是负责人（可能别的负责人刚改过）：请刷新后查看", 409, { reason: "not_owner" });
      if (relay && relay.controllerOf(mid) === id.userId) throw new DomainError("forbidden", "同事之间同步的管理还在你这里，不能先把自己改成一起办或只看：请稍后再试", 403, { reason: "relay_controller_role_change" });
      if (relay) {
        const fc2 = relay.foreignController(mid);
        if (fc2 === "?" || fc2 === "~") requireRelayController(mid, "把负责人交给同事");
      }
      db.tx(() => addOrUpdateMember(chainDeps(id), mid, id.userId, after));
      audit(db, id, "matter.owner_transfer", "matter", mid, to, keyctx);
      const roleText = after === "viewer" ? "只看" : "一起办";
      return {
        matter_id: mid,
        to_user: to,
        name: who,
        state: "done",
        owner_set: ownerSet,
        control,
        my_role: after,
        lawyer_note: `已把负责人交给${who}：你现在是“${roleText}”。以后加人、移出、改角色都由${who}来做${control === "done" ? "，同事之间同步的管理也已交给他" : ""}。`,
      };
    },
    // 第 74 批（D-315）：同步管理由一位已离开团队的同事负责时，在册负责人自助接手（中继按控制面签名的离开名单再核一次）。
    // 只给链上在册的负责人、事项没有同步告警、他确已离开（签名的离开名单，本机目录未过期且 10 分钟内签发——D-330；只有名单说离开或不新鲜时先同步一次控制面）。
    // 成功后在成员链上写 control {to: 我}（显示用，中继为准），本机成为处置者：补包裹与轮换在这次收发里恢复。
    "matters.relay_takeover": async (p, id) => {
      assertNotExitMode("改由你负责同步");
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      refreshChain(chainDeps(id), matter.matter_id);
      requireMatterOwner(db, matter.matter_id, id, "只有事项负责人能改由自己负责同步");
      if (matter.collab_scope !== CollabScope.team) throw validation("这个事项只在你的电脑上，没有同事之间同步：不用改由你负责", { reason: "not_team" });
      if (!deps.shareRelay) throw new DomainError("provider_unavailable", "这台电脑还没开通同事之间同步", 503, { reason: "relay_not_configured" });
      if (!hasChain(db, matter.matter_id)) throw validation("这个事项还没在同事之间同步过：先点“立即同步”，再接手", { reason: "no_chain" });
      if (chainView(chainDeps(id), matter.matter_id).members.get(id.userId)?.role !== "owner") throw forbidden("这台电脑按最新的成员记录已不是负责人，不能接手（请先同步）");
      // 无同步告警（待定的成员事件可能正改变谁是负责人；与移交同一口径）
      if (db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind <> 'revoked_change'`, [matter.matter_id])) {
        throw new DomainError("forbidden", "这个事项的同事之间同步有异常，处理之前不能改由你负责同步：负责人的电脑同步一次后会自动恢复", 403, { reason: "sync_alert" });
      }
      const writeControl = (): boolean => {
        if (chainView(chainDeps(id), matter.matter_id).controlTo === id.userId) return true;
        try {
          db.tx(() => writeEvent(chainDeps(id), matter.matter_id, "control", { to: id.userId }));
          return true;
        } catch {
          return false;
        }
      };
      const ctl = deps.shareRelay.controllerOf(matter.matter_id);
      if (!ctl) throw validation("这个事项还没有人管理同事之间同步：不用接手", { reason: "no_controller" });
      if (ctl === id.userId) {
        writeControl();
        return { matter_id: matter.matter_id, controller: id.userId, previous: null, already: true, lawyer_note: "这个事项的同事之间同步已由你管理" };
      }
      const prevName = realNameOf(ctl, id.tenantId);
      const who = prevName ?? "负责同步的同事";
      // 他确已离开：只认签名的离开名单（目录未过期且 10 分钟内签发——D-330 第 1、5 条；“电脑全部停用”不再算，中软那边同样不认）；
      // 只有同事名单说离开、或签名的确认不新鲜时，先同步一次控制面取最新的签名目录
      let gone = departedNow(id).get(ctl) ?? null;
      if (gone && (!gone.confirmed || !gone.recent) && deps.controlPlane && !deps.governance?.exitMode()) {
        const inflight = deps.controlPlane.syncInFlight();
        await (inflight ?? deps.controlPlane.sync()).catch(() => null);
        gone = departedNow(id).get(ctl) ?? null;
      }
      if (!gone) {
        // 只是电脑都已停用（可能正在换电脑；旧律所体系没有离开名单）：不能接手——中软那边同样不认（D-330 第 1 条）
        const devs = db.all<{ status: string }>(`SELECT status FROM devices WHERE tenant_id = ? AND member_id = ? AND role <> 'node'`, [id.tenantId, ctl]);
        if (devs.length > 0 && devs.every((d) => d.status !== "active")) {
          throw validation(`${who}的电脑都已停用：他换了电脑的，请他在新电脑上同步一次；他已离所的，请联系中软客服处理这个事项`, { reason: "relay_controller_devices_stopped", controller_user_id: ctl, controller_name: prevName });
        }
        throw validation(`${who}还在团队里：只能由他在自己的电脑上把同步交给你负责`, { reason: "controller_active", controller_user_id: ctl, controller_name: prevName });
      }
      if (!gone.confirmed) throw validation(`名单显示${who}已离开团队，但这台电脑还没收到中软的确认：联网同步一次后再接手`, { reason: "departed_unsigned" });
      if (!gone.recent) throw validation(`这台电脑上中软确认${who}已离开团队的记录超过 10 分钟没有更新（刚才同步也没取到最新的）：联网后再接手`, { reason: "departed_stale" });
      // V55 第 8 项：离开名单由中软签发，凭它放宽权限的事，都要在册负责人在这台电脑上亲自确认
      if (p?.confirm !== true) throw validation(`${who}已离开团队：确认后才能改由你负责同步`, { reason: "departed_unconfirmed" });
      let controller: string;
      try {
        controller = (await deps.shareRelay.claimControl(matter.matter_id)).controller;
      } catch (e) {
        const code = (e as { code?: string })?.code ?? "relay_claim_failed";
        if (code === "not_found" || code === "http_404") throw new DomainError("provider_unavailable", "中软的同步服务还没升级到能接手的版本：请稍后再试，仍不行请联系中软客服", 503, { reason: "relay_claim_unsupported" });
        if (code === "controller_active") throw validation(`中软那边还没确认${who}已离开团队：稍后再试`, { reason: "controller_active" });
        if (code === "claimer_not_reader") throw validation("你的电脑还没在这个事项里同步过自己的改动（或已不在接收名单里）：先点“立即同步”，再接手", { reason: "claimer_not_reader" });
        if (code === "not_reader") throw new DomainError("forbidden", "你的电脑已不在这个事项的接收名单里：不能接手", 403, { reason: "not_reader" });
        if (code === "feed_stale") throw new DomainError("provider_unavailable", "中软的同步服务暂时确认不了同事的状态：请稍后再试", 503, { reason: "feed_stale" });
        if (code === "matter_reset" || code === "relay_rebuilt" || code === "matter_unknown") {
          deps.shareRelay.refetchHistory(matter.matter_id);
          throw new DomainError("provider_unavailable", "这个事项的同步状态正在重新确认：先点“立即同步”，再接手", 503, { reason: code });
        }
        throw new DomainError("provider_unavailable", `暂时不能改由你负责同步（${code}）：请稍后再试`, 503, { reason: "relay_claim_failed", code });
      }
      const chained = writeControl();
      audit(db, id, "matter.relay_takeover", "matter", matter.matter_id, ctl, keyctx);
      // 本机成为处置者：立即收发一次（补包裹、轮换在导出前的链处置里做）
      void deps.shareRelay.sync().catch(() => undefined);
      return {
        matter_id: matter.matter_id,
        controller,
        previous: ctl,
        already: false,
        chain_recorded: chained,
        lawyer_note: `已改由你负责这个事项的同事之间同步：之后加人、移出、换新密钥都在你的电脑上做${prevName ? `；${prevName}已离开团队，可以把他从事项移出` : ""}`,
      };
    },
    // 本机重新引导该事项（起点冲突、成员事件长期待定时的人工出路）：清本机成员链与已摄取标记，下次收到时按首同步规则重新采用起点
    "matters.sync_rebootstrap": (p, id) => {
      const matterId = String(p?.matter_id ?? "");
      const m = db.get<{ collab_scope: string; lifecycle: string }>(`SELECT collab_scope, lifecycle FROM matters WHERE matter_id = ? AND tenant_id = ?`, [matterId, id.tenantId]);
      // 本机曾是该事项成员即可（被伪造的链移出的成员也要能重新引导）
      if (!m || !db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ?`, [matterId, id.userId])) throw new DomainError("not_found", "事项不存在或无权查看", 404);
      if (m.collab_scope !== "team" || m.lifecycle === "purged") throw validation("只有团队事项可以重新引导");
      rebootstrapMatter(db, matterId);
      deps.shareRelay?.refetchHistory(matterId);
      audit(db, id, "matter.sync_rebootstrap", "matter", matterId, undefined, keyctx);
      return { matter_id: matterId, note: "已清除本机的成员链：重新确认之前暂停发出该事项；之后只采用本机记录里在册负责人发来的起点（经中继的事项只认中继上的控制成员）" };
    },

    // ─── 成员离所（v9.3 第 14 批续 B-10；评审 Z4 §五第 5 项、P1-8；D-94）───
    // 离所的人在自己电脑上做“离所交接”：只在这台电脑上的事项导出归档交给律所；团队事项把负责人与中继控制交给同事。
    // 管理员在成员页“移出律所”：停用对方全部电脑、释放席位。每台电脑只知道自己参与的事项，所以交接只能由离所的人本人做。
    "members.offboarding": async (_p, id) => {
      // 第 74 批（U-6）：同事名单（两分钟内取过的直接用；取不到用缓存；旧律所体系没有名单）——已离开团队的同事不算可接手人、不算“另有负责人”
      const roster = await rosterForView(id);
      const rows = db.all<OffboardingMatterRow>(
        `SELECT m.matter_id, m.title, m.collab_scope, m.created_at, m.lifecycle FROM matters m
           JOIN matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL AND mm.matter_role = 'owner'
          WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged'
            AND m.matter_id NOT IN (SELECT matter_id FROM sample_matters WHERE removed_at IS NULL)
          ORDER BY m.created_at`,
        [id.userId, id.tenantId],
      );
      const matters = rows.map((m) => offboardingItem(m, id, roster));
      // 按人存在这台电脑上的个人设置（复核 Q4 建议 3）：交接清单最后一步，本人清除
      const personal = { writing_prefs: hasPrefs(getWritingPrefs(db, id.tenantId, id.userId)), qa_conversations: deps.qa?.count(id.tenantId, id.userId) ?? 0 };
      return { matters, pending: matters.filter((x) => x.status !== "ok").length, personal };
    },
    // 第 74 批（D-316）：上报本人的交接计数（内核启动后、每 6 小时、负责人 / 同步管理变化后自动调；force 跳过“没变 / 限频”）。
    // 应答只给是否发出、原因与这两个计数（与上报内容相同）
    "members.handover_report": async (p, id) => {
      const reason = typeof p?.reason === "string" && /^[a-z_]{1,20}$/.test(p.reason) ? p.reason : "manual";
      return reportHandover(id, reason, p?.force === true);
    },
    // 被停用的电脑启动时的提示（D-144，10-23 拍板：只提示、不自动清除）：这台电脑已被律所停用，且本人在这台电脑上还有写作偏好或问答记录
    "members.personal_status": (_p, id) => {
      const revoked = deps.governance?.exitMode()?.code === "device_revoked";
      const writingPrefs = hasPrefs(getWritingPrefs(db, id.tenantId, id.userId));
      const qaConversations = deps.qa?.count(id.tenantId, id.userId) ?? 0;
      return { device_revoked: revoked, writing_prefs: writingPrefs, qa_conversations: qaConversations, prompt_clear: revoked && (writingPrefs || qaConversations > 0) };
    },
    // 离所时清除本人在这台电脑上按人存的数据：写作偏好与问答记录（驻留面第 27 类“留存到律师删除”）。
    // 电脑已停用（退出模式）时也能清：这是删除个人数据，不是新的处理；事项里的材料、成果与已发起任务的输入快照按律所留存规则走，不在这里删
    "members.offboard_clear_personal": (_p, id) => {
      const writingPrefs = clearWritingPrefs(db, id.tenantId, id.userId);
      const learnedCount = clearLearned(db, id.tenantId, id.userId);
      const qaConversations = deps.qa?.clearAll(id.tenantId, id.userId) ?? 0;
      audit(db, id, "member.offboard_clear_personal", "user", id.userId, sha256Hex(JSON.stringify({ writing_prefs: writingPrefs, learned: learnedCount, qa_conversations: qaConversations })), keyctx);
      const done = [writingPrefs > 0 ? "写作偏好" : "", learnedCount > 0 ? "学到的写法、要点与方法" : "", qaConversations > 0 ? `${qaConversations} 个问答` : ""].filter(Boolean);
      return { cleared: { writing_prefs: writingPrefs, qa_conversations: qaConversations }, note: done.length > 0 ? `已清除你在这台电脑上的${done.join("和")}` : "这台电脑上没有你的写作偏好和问答记录" };
    },
    // 团队事项交给一位同事：对方还不是负责人就先设为负责人（成员事件），本人是中继上的控制成员就再移交控制（先设负责人、后移交，中继拒绝时如实返回）
    "members.offboard_handoff": async (p, id) => {
      assertNotExitMode("离所交接");
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      requireMatterOwner(db, matter.matter_id, id, "只有事项负责人能把事项交给同事");
      if (matter.collab_scope !== "team") throw validation("这个事项只在你的电脑上：请导出归档，交给律所或接手的同事");
      const to = String(p?.to_user ?? "");
      if (!to || to === id.userId) throw validation("请选择接手的同事");
      const row = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matter.matter_id, to]);
      if (!row) throw validation("对方不是这个事项的成员：只能交给事项里的同事");
      // 合并 D1a（D-313）后：已离开团队的同事 canReceiveOf 为假——先按真实原因说“他已不在团队里”（U-6），再判电脑能否接收
      const gone = departedNow(id).get(to);
      if (gone) throw new DomainError("member_not_in_team", `${displayNameOf(to, "这位同事")}已不在团队里：不能交给他，请选另一位同事`, 409, { user_id: to, reason: gone.reason });
      if (!canReceiveOf(to, id)) throw validation("对方的电脑都已停用（或还不能接收团队共享事项），不能接手", { reason: "to_cannot_receive" });
      if (matter.lifecycle !== "active") throw validation("这个事项已结案：请先在事项页“⋯”里重新打开再交给同事，或导出归档交给律所");
      // 第 74 批（D-314）：改为调用负责人转让——设对方为负责人 → 交出同步管理 → 本人降为一起办（离所交接可传 my_role_after: viewer）
      // U-6：失败按真实原因说（名单拒 → “他已不在团队里”；同步异常、连不上各说各的），不再一律包成“同步暂时有异常”
      let r: Record<string, any>;
      try {
        r = (await api["matters.owner_transfer"]!({ matter_id: matter.matter_id, to_user: to, my_role_after: p?.my_role_after === "viewer" ? "viewer" : "editor" }, id)) as Record<string, any>;
      } catch (e) {
        const de = e as DomainError;
        if (de?.code === "member_not_in_team") throw new DomainError("member_not_in_team", `${displayNameOf(to, "这位同事")}已不在团队里：不能交给他，请选另一位同事`, 409, { user_id: to, reason: de.detail?.reason ?? "not_in_roster" });
        throw e;
      }
      const relay: "done" | "not_needed" | "pending" = r.control === "done" ? "done" : r.control === "waiting_sync" ? "pending" : "not_needed";
      audit(db, id, "member.offboard_handoff", "matter", matter.matter_id, to, keyctx);
      return {
        matter_id: matter.matter_id,
        to_user: to,
        owner_set: r.owner_set === true,
        relay,
        state: r.state,
        my_role: r.my_role,
        item: offboardingItem(matter, id, await rosterForView(id)),
        note: String(r.lawyer_note ?? ""),
      };
    },
    // 成员列表（管理员与合伙人）：按控制面签名的设备目录（本机设备表）汇总，姓名取本机记录（本机发出的邀请、事项成员）；所内节点不列
    "members.roster": (_p, id) => {
      requireFirmAdmin(id);
      const devs = db.all<{ device_id: string; member_id: string; role: string; status: string; revoked_at: string | null; created_at: string }>(
        `SELECT device_id, member_id, role, status, revoked_at, created_at FROM devices WHERE tenant_id = ? AND role <> 'node' ORDER BY created_at`,
        [id.tenantId],
      );
      const removals = new Map(
        db.all<{ member_id: string; removed_at: string; seat_released_at: string | null; seat_error: string | null }>(
          `SELECT member_id, removed_at, seat_released_at, seat_error FROM member_removals WHERE tenant_id = ?`,
          [id.tenantId],
        ).map((r) => [r.member_id, r]),
      );
      const byMember = new Map<string, typeof devs>();
      for (const d of devs) byMember.set(d.member_id, [...(byMember.get(d.member_id) ?? []), d]);
      const members = [...byMember].map(([memberId, list]) => {
        const active = list.filter((d) => d.status === "active");
        const latest = (active.length > 0 ? active : list).at(-1)!;
        const rm = removals.get(memberId);
        return {
          member_id: memberId,
          name: displayNameOf(memberId, null),
          role: latest.role,
          is_me: memberId === id.userId,
          // 复核 R15A-02 / R15B-12：只有走过“移出律所”才算已移出；电脑都停用了但没移出的，席位还占着、仍可移出
          status: rm ? "removed" : active.length > 0 ? "active" : "devices_stopped",
          joined_at: list[0]!.created_at,
          devices: list.map((d) => ({ device_id: d.device_id, status: d.status, created_at: d.created_at, revoked_at: d.revoked_at, this_device: d.device_id === keyctx.device.deviceId })),
          removal: rm ? { removed_at: rm.removed_at, seat_released: !!rm.seat_released_at, seat_error: rm.seat_error } : null,
        };
      });
      return { members, can_remove: canRemoveMembers(id) };
    },
    // 移出前要提醒的事（本机知道的部分）：他还负责、且没有别的在用负责人或他是中继控制成员的团队事项；他还有几台在用电脑
    "members.removal_preview": (p, id) => {
      requireFirmAdmin(id);
      const uid = String(p?.member_id ?? "");
      const devices = db.all<{ device_id: string }>(`SELECT device_id FROM devices WHERE tenant_id = ? AND member_id = ? AND status = 'active' AND role <> 'node'`, [id.tenantId, uid]);
      const matters = db
        .all<{ matter_id: string; title: string }>(
          `SELECT m.matter_id, m.title FROM matters m JOIN matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL AND mm.matter_role = 'owner'
            WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged' AND m.collab_scope = 'team'`,
          [uid, id.tenantId],
        )
        .filter((m) => {
          const otherOwner = db
            .all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND matter_role = 'owner' AND removed_at IS NULL AND user_id <> ?`, [m.matter_id, uid])
            .some((o) => hasActiveDevice(id.tenantId, o.user_id));
          return !otherOwner || deps.shareRelay?.controllerOf(m.matter_id) === uid;
        })
        .map((m) => ({ matter_id: m.matter_id, title: m.title, relay_controller: deps.shareRelay?.controllerOf(m.matter_id) === uid }));
      return { member_id: uid, name: displayNameOf(uid, null), is_me: uid === id.userId, active_devices: devices.length, matters };
    },
    // 移出律所（管理员设备）：逐台停用（与“停用这台电脑”同一路径：本机吊销 + 控制面），再释放席位；席位当时释放不了就记下，可再点一次
    "members.remove": async (p, id) => {
      requireAdminDevice(id);
      assertNotExitMode("移出成员");
      // 复核 R15A-03：移出与批准新成员同在持有律所根的那台电脑（开通律所的电脑）上做——开通人自己不能被移出，律所不会失去批准新成员的能力
      if (!holdsFirmRoot()) throw forbidden("移出成员要在开通律所的那台电脑上操作（和批准新成员是同一台）");
      const uid = String(p?.member_id ?? "");
      if (!/^[A-Za-z0-9_-]{1,200}$/.test(uid)) throw validation("成员编号不合法");
      // 不能移出自己（律所至少有 1 位管理员也由此保证：操作者本人就是管理员）
      if (uid === id.userId) throw validation("不能移出自己");
      const devs = db.all<{ device_id: string }>(`SELECT device_id FROM devices WHERE tenant_id = ? AND member_id = ? AND role <> 'node'`, [id.tenantId, uid]);
      if (devs.length === 0) throw notFound("成员");
      const cp: string[] = [];
      for (const d of db.all<{ device_id: string }>(`SELECT device_id FROM devices WHERE tenant_id = ? AND member_id = ? AND status = 'active' AND role <> 'node'`, [id.tenantId, uid])) {
        const r = (await api["devices.revoke"]!({ device_id: d.device_id, reason: "成员离所" }, id)) as { control_plane?: string };
        cp.push(r.control_plane ?? "not_configured");
      }
      let seatError: string | null = null;
      if (deps.controlPlane) {
        const r = await deps.controlPlane.request("POST", `/v1/seats/${uid}/revoke`, {}).catch(() => ({ ok: false as const, error: "cp_unreachable" }));
        // 对方从没拿到过席位：没有要释放的
        if (!r.ok && r.error !== "seat_unknown") seatError = r.error;
      } else seatError = "not_configured";
      const now = new Date().toISOString();
      const prior = db.get<{ seat_released_at: string | null }>(`SELECT seat_released_at FROM member_removals WHERE tenant_id = ? AND member_id = ?`, [id.tenantId, uid]);
      // 这次停用了在用的电脑（例如离所后又回来、再次离所），按新的一次移出记；否则只是重试释放席位（复核 R15A-11）
      const fresh = !prior || cp.length > 0;
      const seatReleasedAt = seatError ? (fresh ? null : prior?.seat_released_at ?? null) : now;
      db.run(
        `INSERT INTO member_removals (tenant_id, member_id, removed_at, removed_by, devices_revoked, seat_released_at, seat_error) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(tenant_id, member_id) DO UPDATE SET removed_at = CASE WHEN ? THEN excluded.removed_at ELSE member_removals.removed_at END,
           removed_by = CASE WHEN ? THEN excluded.removed_by ELSE member_removals.removed_by END,
           devices_revoked = member_removals.devices_revoked + excluded.devices_revoked, seat_released_at = ?, seat_error = excluded.seat_error`,
        [id.tenantId, uid, now, id.userId, cp.length, seatReleasedAt, seatError, fresh ? 1 : 0, fresh ? 1 : 0, seatReleasedAt],
      );
      // 他在这台电脑上按人存的数据一并清除（复核 Q4 建议 3）：写作偏好与问答记录。只有共用电脑时才会有——
      // 他自己电脑上的要由他本人在离所交接的最后一步清除（复核 Q5-11）
      const prefsCleared = clearWritingPrefs(db, id.tenantId, uid) + clearLearned(db, id.tenantId, uid);
      const qaCleared = deps.qa?.clearAll(id.tenantId, uid) ?? 0;
      audit(db, id, "member.remove", "member", uid, sha256Hex(JSON.stringify({ devices: cp.length, control_plane: cp, seat_released: !seatError, retry: !fresh, writing_prefs_cleared: prefsCleared, qa_cleared: qaCleared })), keyctx);
      const failed = cp.filter((s) => s === "failed").length;
      const waiting = cp.filter((s) => s === "pending" || s === "submitted").length;
      return {
        member_id: uid,
        devices_revoked: cp.length,
        control_plane: cp,
        seat_released: !seatError,
        note: [
          cp.length > 0 ? `已停用 ${cp.length} 台电脑` : "他的电脑此前都已停用",
          waiting > 0 ? `其中 ${waiting} 台中软还没有确认，联网后自动生效` : "",
          failed > 0 ? `其中 ${failed} 台中软拒绝了停用，须在管理员电脑上再停用一次` : "",
          seatError ? "席位还没有释放（暂时连不上中软），之后每次同步会自动再试" : "已释放 1 个席位",
        ]
          .filter(Boolean)
          .join("；"),
      };
    },
    // 团队事项里电脑已全部停用、但还在事项里的成员（复核 R15A-05）：负责人电脑上提醒移出（移出会换新密钥，他拿不到此后的新内容）
    "members.departed_in_matters": async (_p, id) => {
      // 第 74 批（修复 FX5，真实端到端验收 A·P2-3）：与事项成员页（matters.members.list）同一来源——同事名单两分钟内取过的直接用、否则现取，
      // 取不到用缓存。原来只读磁盘上的名单缓存：没打开过团队页的负责人电脑上缓存是旧的，事项成员页已标“已离开团队”的负责人（11-28 丙的 M3 里的丁）不进提醒
      let roster: Map<string, RosterMember> | null = null;
      try {
        const r = await loadRoster(id, 120_000);
        roster = r.members.length > 0 ? new Map(r.members.map((m) => [m.user_id, m])) : null;
      } catch {
        const c = cachedRoster(id);
        roster = c ? new Map(c.members.map((m) => [m.user_id, m])) : null;
      }
      const rows = db.all<{ matter_id: string; title: string; user_id: string }>(
        `SELECT m.matter_id, m.title, mm2.user_id FROM matters m
           JOIN matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL AND mm.matter_role = 'owner'
           JOIN matter_members mm2 ON mm2.matter_id = m.matter_id AND mm2.removed_at IS NULL AND mm2.user_id <> ?
          WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle = 'active' AND m.collab_scope = 'team'`,
        [id.userId, id.userId, id.tenantId],
      );
      // 第 74 批（D-313）：团队体系里已离开团队的人（签名的离开名单或同事名单）同样列出，带原因（removed / left / disabled）；
      // 旧律所体系的“电脑都已停用”照旧（reason = devices_stopped）
      const gone = departedNow(id);
      const out = rows
        .map((r) => {
          const devs = db.all<{ status: string }>(`SELECT status FROM devices WHERE tenant_id = ? AND member_id = ? AND role <> 'node'`, [id.tenantId, r.user_id]);
          const stopped = devs.length > 0 && devs.every((d) => d.status !== "active");
          const rm = roster?.get(r.user_id) ?? null;
          // 名单（未签名）只用来提醒，不放宽任何事：离开原因按签名名单优先，其次名单上的状态
          const g = gone.get(r.user_id) ?? (rm && rm.status !== "active" ? { reason: (["removed", "left", "disabled"].includes(rm.status) ? rm.status : "disabled") as "removed" | "left" | "disabled" } : null);
          if (!g && !stopped) return null;
          const role = db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [r.matter_id, r.user_id])?.matter_role ?? null;
          return {
            ...r,
            name: (g ? (rm?.name ?? realNameOf(r.user_id, id.tenantId)) : null) ?? displayNameOf(r.user_id, null),
            removed_from_firm: !!db.get(`SELECT 1 AS x FROM member_removals WHERE tenant_id = ? AND member_id = ?`, [id.tenantId, r.user_id]),
            reason: g ? g.reason : ("devices_stopped" as const),
            confirmed: departedConfirmed(id, r.user_id),
            matter_role: role,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      return { items: out };
    },

    // ─── 团队事项经中软共享中继同步（第 11 批 S11；services/share-relay.ts） ───
    "relay.status": () => {
      if (!deps.shareRelay) return { blocked: "not_configured", configured: false, allowed: false, alerts: syncAlertsView(db, keyctx.device.deviceId) };
      // 第 74 批（D-319）：到期提醒随同步状态一并给出（团队页“协作与离开”那一行据此提示成员“请提醒管理员续期”，不另取一次内核状态）
      return { ...deps.shareRelay.status(), share_relay_expiring: shareRelayReminderView() };
    },
    // 立即收发一次（界面“立即同步”与测试）：不能收发时如实返回原因
    "relay.sync": async (_p, id) => {
      if (!deps.shareRelay) throw new DomainError("provider_unavailable", "共享中继未启用", 503);
      assertNotExitMode("同步");
      const r = await deps.shareRelay.sync();
      if (r.push.uploaded > 0 || r.pull.applied > 0) {
        audit(db, id, "relay.sync", "tenant", id.tenantId, sha256Hex(JSON.stringify({ uploaded: r.push.uploaded, applied: r.pull.applied })), keyctx);
      }
      return { ...r, status: deps.shareRelay.status() };
    },

    // ─── 节点逐事项授权（§5.3 服务成员；v0 同机节点设备，跨机器加入流程 G1） ───
    "matters.node_authorize": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      // 成员链（第 12 批）：先补写到期的吊销标记、刷新投影（下面的负责人检查读投影）
      refreshChain(chainDeps(id), matter.matter_id);
      requireMatterOwner(db, matter.matter_id, id);
      requireActiveMatter(db, matter.matter_id);
      // 当事人限制（L3b：strict 或当事人拒绝云端处理的记录）强制不授权节点（律所执行器不处理 L3b；复核 A 范围外观察）
      if (dataLevelOf(matter.confidentiality, matter.consent_status) === "L3b") {
        throw forbidden("当事人限制（L3b）的事项不允许授权节点（只在成员电脑上运行）");
      }
      // V55 G0⑧（d）：启用了设备目录的律所不开放节点授权——节点设备不进目录，按同一条规则拿不到事项密钥
      if (directoryGated(db, id.tenantId)) throw new DomainError("forbidden", "本所按设备目录发放事项内容，所内节点没有登记在目录里：这期间不能授权所内节点", 403, { reason: "node_not_listed" });
      // v0 同机形态默认 node_<firm>（5a）；跨工作区节点可显式指定已登记的节点设备（其证书须已在库）
      const nodeDeviceId = String(p?.node_device_id ?? "");
      let node: { deviceId: string; memberId?: string };
      if (nodeDeviceId) {
        const row = db.get<{ device_id: string; status: string; member_id: string }>(`SELECT device_id, status, member_id FROM devices WHERE device_id = ? AND tenant_id = ?`, [nodeDeviceId, id.tenantId]);
        if (!row || row.status !== "active") throw validation(`节点设备 ${nodeDeviceId} 未登记或已吊销（须先登记其证书）`);
        node = { deviceId: row.device_id, memberId: row.member_id };
      } else {
        const nd = ensureNodeDevice(db, keyctx.keysDir, id, { firmSlug: config.firmSlug });
        node = { deviceId: nd.deviceId, memberId: nd.memberId };
      }
      // 成员链（第 12 批）：节点是服务成员（viewer），授权是成员事件 + 节点设备在当前纪元的包裹摘要
      if (hasChain(db, matter.matter_id) && node.memberId) {
        const nodeMember = node.memberId;
        const r = db.tx(() => {
          db.run(`INSERT OR IGNORE INTO users (user_id, tenant_id, display_name) VALUES (?,?,?)`, [nodeMember, id.tenantId, nodeMember]);
          assertMayJoin(db, matter.matter_id, nodeMember);
          const out = addOrUpdateMember(chainDeps(id), matter.matter_id, nodeMember, "viewer");
          db.run(`UPDATE matters SET node_allowed = 1 WHERE matter_id = ?`, [matter.matter_id]);
          return out;
        });
        audit(db, id, "matter.node_authorize", "matter", matter.matter_id, node.deviceId, keyctx);
        return {
          matter_id: matter.matter_id,
          node_device_id: node.deviceId,
          epoch: r.epoch,
          note: "已把当前纪元事项密钥包裹给节点设备（节点由此可解本事项新内容；伦理墙事项与 strict 事项不可授权）；授权已记入成员链",
        };
      }
      const epoch = currentMatterEpoch(db, matter.matter_id);
      const myWrap = db.get<{ wrapped_key: string }>(`SELECT wrapped_key FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`, [
        matter.matter_id,
        epoch,
        keyctx.device.deviceId,
      ]);
      if (!myWrap) throw new DomainError("internal", "本机缺少当前纪元事项密钥，无法为节点授权", 500);
      const matterKey = unwrapMatterKey(myWrap.wrapped_key, keyctx.device.keys.encPrivateKeyPem);
      db.tx(() => {
        for (const w of wrapForMembers(db, id.tenantId, [node.memberId ?? ""], matterKey, { skip: (x) => x !== node.deviceId }))
          db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [matter.matter_id, epoch, w.device_id, w.wrapped_key]);
        // 节点是显式的「服务成员」（§5.3）：节点内核身份须为事项成员方可走同一访问校验链路
        if (node.memberId) {
          db.run(`INSERT OR IGNORE INTO users (user_id, tenant_id, display_name) VALUES (?,?,?)`, [node.memberId, id.tenantId, node.memberId]);
          db.run(
            `INSERT INTO matter_members (matter_id, user_id, matter_role, added_by, removed_at, removed_lamport, author_device, row_lamport) VALUES (?,?,'viewer',?,NULL,NULL,?,?)
             ON CONFLICT(matter_id, user_id) DO UPDATE SET removed_at = NULL, removed_lamport = NULL, author_device = excluded.author_device, row_lamport = excluded.row_lamport`,
            [matter.matter_id, node.memberId, id.userId, keyctx.device.deviceId, nextMemberLamport(db, matter.matter_id)],
          );
        }
        db.run(`UPDATE matters SET node_allowed = 1 WHERE matter_id = ?`, [matter.matter_id]);
      });
      audit(db, id, "matter.node_authorize", "matter", matter.matter_id, node.deviceId, keyctx);
      return {
        matter_id: matter.matter_id,
        node_device_id: node.deviceId,
        epoch,
        note: "已把当前纪元事项密钥包裹给节点设备（节点由此可解本事项新内容；伦理墙事项与 strict 事项不可授权）",
      };
    },

    "matters.node_revoke": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      // 成员链（第 12 批）：先补写到期的吊销标记、刷新投影（下面的负责人检查读投影）
      refreshChain(chainDeps(id), matter.matter_id);
      requireMatterOwner(db, matter.matter_id, id);
      const node = db.get<{ device_id: string; member_id: string }>(`SELECT device_id, member_id FROM devices WHERE device_id = ?`, [`node_${config.firmSlug}`]);
      // 成员链（第 12 批）：包裹摘要已在链上、成员设备会互相转发，只删本机那一行收不回——改为移出节点成员并轮换
      if (hasChain(db, matter.matter_id)) {
        const nodeMember = node?.member_id;
        const isMember = !!nodeMember && !!db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matter.matter_id, nodeMember]);
        if (isMember) {
          requireRelayController(matter.matter_id, "撤销节点授权");
          requireNoSyncAlert(matter.matter_id, "撤销节点授权");
        }
        const r = db.tx(() => {
          const out = isMember ? rotateChainKey(chainDeps(id), matter.matter_id, { reason: `node.revoke ${node!.device_id}`, memberChange: { user: nodeMember!, role: null } }) : null;
          db.run(`UPDATE matters SET node_allowed = 0 WHERE matter_id = ?`, [matter.matter_id]);
          return out;
        });
        audit(db, id, "matter.node_revoke", "matter", matter.matter_id, undefined, keyctx);
        return {
          matter_id: matter.matter_id,
          ...(r ? { new_epoch: r.epoch } : {}),
          note: r ? "已移出节点并轮换事项密钥（节点解不开新内容；其曾持有的旧纪元密钥无法远程收回，如实告知）；撤销已记入成员链" : "节点不是本事项成员，已关闭节点授权",
        };
      }
      db.tx(() => {
        if (node) {
          const epoch = currentMatterEpoch(db, matter.matter_id);
          db.run(`DELETE FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`, [matter.matter_id, epoch, node.device_id]);
        }
        db.run(`UPDATE matters SET node_allowed = 0 WHERE matter_id = ?`, [matter.matter_id]);
      });
      audit(db, id, "matter.node_revoke", "matter", matter.matter_id, undefined, keyctx);
      return {
        matter_id: matter.matter_id,
        note: "已删除节点当前纪元的密钥包裹（节点不再能解新内容；其曾持有的旧纪元密钥无法远程收回，如实告知）",
      };
    },

    // ─── 恢复演练（§16.3 探针 11：M-of-N 破窗与单机口令） ───
    "recovery.restore_matter": (p, id) => {
      const matter = requireMatterAccess(db, String(p?.matter_id ?? ""), id);
      // V55 G0⑤：份额从外接介质直读或逐行录入（escrow.collect 逐份读入内存），不落盘；share_files 只给直接跑源码的旧用例用
      const escrow = deps.escrow?.service() ?? null;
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
        if (deps.escrow?.gate) throw validation("恢复份额请从外接介质直接读入，或逐行录入：不要拷贝到这台电脑上", { reason: "share_files_refused" });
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
      const use = escrow?.recordUse({ matterId: matter.matter_id, deviceId: keyctx.device.deviceId, userId: id.userId, shares: shareNos, ...(shareHash === undefined ? {} : { privateHash: shareHash }), reason: ["device_lost", "member_left"].includes(p?.reason) ? p.reason : "other" }) ?? null;
      if (use) void deps.firmGov?.flush("escrow_use").catch(() => undefined);
      // 恢复取托管包裹的最高纪元（第二轮复核 S11A-23：本机可能没有任何包裹，不能按“本机持有的最高纪元”起算）；
      // 有成员链的事项取链上已声明的最高纪元（第四轮复核 S12B-50：不取链上不成立的那一纪元）
      const epoch = hasChain(db, matter.matter_id)
        ? chainView(chainDeps(id), matter.matter_id).maxEpoch
        : (db.get<{ e: number | null }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ? AND wrapped_for = 'recovery'`, [matter.matter_id])?.e ?? 0);
      const recWrap = db.get<{ wrapped_key: string }>(`SELECT wrapped_key FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = 'recovery'`, [matter.matter_id, epoch]);
      if (!recWrap) throw notFound("该事项的恢复托管包裹行");
      const matterKey = unwrapMatterKey(recWrap.wrapped_key, combined.privateKeyPem);
      // 托管包裹须是该纪元胜者那把（第五轮复核 S12B-57：本机的托管行可能仍是落选那把，覆盖后本机落到落选的密钥）
      if (hasChain(db, matter.matter_id)) {
        const fp = chainView(chainDeps(id), matter.matter_id).epochs.get(epoch)?.decl.fp;
        if (fp && keyFingerprint(matterKey) !== fp) {
          return { ok: false as const, reason: `本机的恢复托管包裹不是成员链上纪元 ${epoch} 声明的那把（多为并发轮换落选、胜者的段还没到）：请先同步再恢复` };
        }
      }
      const rotate = p?.rotate === true;
      if (rotate) refreshChain(chainDeps(id), matter.matter_id);
      // 团队事项的新纪元只认负责人签发的包裹（D-93）：非负责人轮换不会传播，还会与负责人下次轮换撞纪元号（第二轮复核 S11A-20）
      if (rotate) requireMatterOwner(db, matter.matter_id, id, "轮换事项密钥需要事项负责人角色（团队事项的新纪元只认负责人签发的包裹）");
      if (rotate) requireRelayController(matter.matter_id, "重新加密这个事项");
      if (rotate) requireNoSyncAlert(matter.matter_id, "重新加密这个事项");
      const revokeDeviceIds: string[] = Array.isArray(p?.revoke_device_ids) ? p.revoke_device_ids.map(String) : [];
      let rotatedEpoch = epoch;
      db.tx(() => {
        // 本机原有的那一行先留进密钥历史（第五轮复核 S12B-57：覆盖后用它封过的材料块解不开）
        db.run(
          `INSERT OR IGNORE INTO matter_key_history (matter_id, epoch, wrapped_for, wrapped_key, replaced_at)
           SELECT matter_id, epoch, wrapped_for, wrapped_key, ? FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`,
          [nowIso(), matter.matter_id, epoch, keyctx.device.deviceId],
        );
        db.run(`INSERT OR REPLACE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [
          matter.matter_id,
          epoch,
          keyctx.device.deviceId,
          wrapForSelf(matterKey, keyctx.device.keys.encPublicKeyPem),
        ]);
        if (rotate && hasChain(db, matter.matter_id)) {
          // 成员链（第 12 批）：轮换是链上的 rekey 事件（新纪元只包给链上未移出成员的在用设备，减去 revoke_device_ids）
          rotatedEpoch = rotateChainKey(chainDeps(id), matter.matter_id, {
            reason: `recovery.restore rotate${revokeDeviceIds.length > 0 ? ` exclude ${revokeDeviceIds.join("/")}` : ""}`.slice(0, 300),
            exclude: new Set(revokeDeviceIds),
          }).epoch;
        } else if (rotate) {
          // 设备丢失场景的推荐路径：先吊销旧设备并 rotate——新纪元密钥只包裹给
          // 「有效成员（墓碑过滤）减去 revoke_device_ids」的 active 设备 + recovery（旧设备解不开新内容）
          // 新纪元号取库里已有的最高纪元之后（不与任何已有纪元撞号）
          const newEpoch = (db.get<{ e: number | null }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ?`, [matter.matter_id])?.e ?? epoch) + 1;
          rotatedEpoch = newEpoch;
          const newKey = generateMatterKey();
          for (const d of wrapForMembers(db, id.tenantId, currentMembersOf(matter.matter_id), newKey, { skip: (x) => revokeDeviceIds.includes(x) })) {
            db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [matter.matter_id, newEpoch, d.device_id, d.wrapped_key]);
          }
          db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,'recovery',?)`, [matter.matter_id, newEpoch, wrapForEscrow(newKey, keyctx.firm)]);
          db.run(`INSERT INTO key_epochs (scope, scope_id, epoch, reason) VALUES ('matter', ?, ?, ?)`, [matter.matter_id, newEpoch, `recovery.restore rotate${revokeDeviceIds.length > 0 ? `（吊销候选 ${revokeDeviceIds.join("/")}）` : ""}`]);
          db.run(`DELETE FROM sync_alerts WHERE matter_id = ? AND kind = 'epoch_conflict'`, [matter.matter_id]);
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
      audit(db, id, "recovery.break_glass", "matter", matter.matter_id, hashBreakGlassRecord(record), keyctx);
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
      const outPath = String(p?.path ?? join(config.workspaceDir, "recovery", "device-export.json"));
      if ([...password].length < 10) throw validation("恢复口令至少 10 个字（这份备份离线保存，口令是唯一保护）");
      // 设备密钥文件是封装形态（审计 S1）：经解封读取，不直接读文件（隐私安全增量评审 F2：直接读会导出不含私钥的“备份”）
      const deviceKeys = getDeviceKeys(keyctx.keysDir);
      if (!deviceKeys.signPrivateKeyPem?.includes("PRIVATE KEY") || !deviceKeys.encPrivateKeyPem?.includes("PRIVATE KEY")) throw new DomainError("internal", "读不到本机设备私钥，未导出", 500);
      // v2：设备编号与证书摘要放进口令包裹的明文里（复核 B4-A12：文件外层的明文字段可以随意改，不能当绑定）
      const blob = wrapPrivateKeyScrypt(
        JSON.stringify({
          v: 2,
          device_id: keyctx.device.deviceId,
          cert_sha256: sha256Hex(Buffer.from(canonicalJson(keyctx.device.cert), "utf8")),
          signPrivateKeyPem: deviceKeys.signPrivateKeyPem,
          encPrivateKeyPem: deviceKeys.encPrivateKeyPem,
        }),
        password,
      );
      mkdirSync(join(outPath, ".."), { recursive: true });
      writeFileSync(outPath, JSON.stringify({ v: 2, kind: "kwl-device-recovery", device_id: keyctx.device.deviceId, cert: keyctx.device.cert, wrapped: blob }, null, 2), { mode: 0o600 });
      audit(db, id, "recovery.export_device", "device", keyctx.device.deviceId, undefined, keyctx);
      return {
        path: outPath,
        device_id: keyctx.device.deviceId,
        note: "设备私钥已用恢复口令（scrypt 派生）包裹导出；口令遗失则该备份不可恢复（§5.3 单机与专业版形态；请离线妥善保管）",
      };
    },

    "recovery.import_device": (p, id) => {
      const file = String(p?.file ?? "");
      const password = String(p?.password ?? "");
      const deviceId = keyctx.device.deviceId;
      let doc: { kind?: string; device_id?: string; cert?: DeviceCertificate; wrapped?: string };
      try {
        doc = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        throw validation("读不到恢复文件，或文件已损坏");
      }
      if (doc?.kind !== "kwl-device-recovery" || typeof doc.wrapped !== "string" || !doc.cert || typeof doc.cert !== "object") throw validation("不是有效的设备恢复文件");
      // 已吊销的设备不能靠恢复文件在本地复活（复核 B4-A12）：拒绝，且不改状态与吊销时间
      const devRow = db.get<{ status: string }>(`SELECT status FROM devices WHERE device_id = ?`, [deviceId]);
      const tomb = db.get<{ x: number }>(`SELECT 1 AS x FROM cp_revoked_devices WHERE device_id = ?`, [deviceId]);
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
      const vr = verifyDeviceCertificate(cert, keyctx.firm.rootPublicKeyPem);
      if (!vr.ok) throw validation(`恢复文件里的设备证书无效（${vr.reason}）；请联系律所管理员重新签发设备`);
      if (cert.deviceId !== deviceId || cert.memberId !== keyctx.device.memberId) throw validation("这份恢复文件属于另一台设备，不能导入到本机");
      if (cert.signPublicKeyPem.trim() !== signPub.trim() || cert.encPublicKeyPem.trim() !== encPub.trim()) throw validation("恢复文件里的私钥与证书不符，不能导入");

      // 与本机现有密钥相同（同机导出后立即导入）：无需任何改动
      const cur = getDeviceKeys(keyctx.keysDir);
      const sameKeys = cur.signPublicKeyPem.trim() === signPub.trim() && cur.encPublicKeyPem.trim() === encPub.trim();
      if (!sameKeys) {
        // 暂存、重启生效（复核 B4-R09）：本进程里内核、队列与 Agent 宿主都还持有临时密钥，此刻改包裹会与在途任务竞争；
        // 下次启动时、任何组件装载密钥之前完成改包裹与换钥（devices.ts applyStagedRecovery，届时再复核一次）
        stageDeviceRecovery(keyctx.keysDir, { device_id: deviceId, cert, signPrivateKeyPem: secrets.signPrivateKeyPem!, encPrivateKeyPem: secrets.encPrivateKeyPem!, staged_at: new Date().toISOString() });
      }
      audit(db, id, "recovery.import_device", "device", deviceId, undefined, keyctx);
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
      const drills = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'recovery.break_glass' AND tenant_id = ?`, [id.tenantId])!.n;
      const exports_ = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'recovery.export_device' AND tenant_id = ?`, [id.tenantId])!.n;
      const imports_ = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'recovery.import_device' AND tenant_id = ?`, [id.tenantId])!.n;
      return {
        break_glass_drills: drills,
        device_exports: exports_,
        device_imports: imports_,
        drill_completed: drills > 0,
        note: "开通时要试一次能否用找回资料打开案卷；这里如实显示已备份和试过的次数",
      };
    },

    // ─── IM 绑定（§11.2：发送人↔成员；绑定操作只在本机/控制台） ───
    "im.bind": (p, id) => {
      const platform = String(p?.platform ?? "");
      const imUserId = String(p?.im_user_id ?? "");
      const memberId = String(p?.member_id ?? "");
      if (!platform || !imUserId || !memberId) throw validation("需要 platform / im_user_id / member_id");
      if (!db.get(`SELECT 1 AS x FROM users WHERE user_id = ? AND tenant_id = ?`, [memberId, id.tenantId])) throw validation(`成员 ${memberId} 不存在`);
      db.run(
        `INSERT INTO im_bindings (tenant_id, platform, im_user_id, member_id, bound_by) VALUES (?,?,?,?,?)
         ON CONFLICT(tenant_id, platform, im_user_id) DO UPDATE SET member_id = excluded.member_id, bound_by = excluded.bound_by`,
        [id.tenantId, platform, imUserId, memberId, id.userId],
      );
      audit(db, id, "im.bind", "member", memberId, `${platform}:${imUserId}`, keyctx);
      return { platform, im_user_id: imUserId, member_id: memberId, note: "已绑定（机器人消息将按此归属成员；仅律所内部人员，群转发不扩权）" };
    },

    "im.list": (_p, id) => {
      const bindings = db.all(`SELECT platform, im_user_id, member_id, bound_by, created_at FROM im_bindings WHERE tenant_id = ? ORDER BY created_at DESC`, [id.tenantId]);
      return { bindings };
    },

    "im.unbind": (p, id) => {
      const platform = String(p?.platform ?? "");
      const imUserId = String(p?.im_user_id ?? "");
      db.run(`DELETE FROM im_bindings WHERE tenant_id = ? AND platform = ? AND im_user_id = ?`, [id.tenantId, platform, imUserId]);
      audit(db, id, "im.unbind", "member", String(p?.member_id ?? imUserId), platform, keyctx);
      return { ok: true };
    },

    // ─── IM 确认请求（§6.3：签发人手机卡片确认 → 节点见证签名；低于设备签名） ───
    // v9 第 02 篇 R5、§9.6（IM 行“能确认：无”）、§13 第 6 条、第 06 篇 T18：IM 不能确认签发——签发是本人在已登记设备上完成的业务操作。
    // v5 的 IM 确认签发路径（节点见证 im_witnessed）在 v9 关闭，失败关闭（阶段 7 复核 S7-A08）
    "approvals.request_im": (_p, _id) => {
      throw new DomainError("im_signoff_disabled", "IM 不能确认签发（v9 第 02 篇 §9.6、§13 第 6 条）：请在电脑上由本人以设备签名签发", 403);
    },

    // ─── 审计链（§6.4：全量重放校验；手动检查点。只记元数据与 hash，不存正文） ───
    // 分批让出事件循环（复核 B4-R12）：长链校验不挡住子进程心跳与界面请求
    "audit.verifyChain": (_p, _id) => keyctx.signer.verifyChainAsync(),

    "audit.checkpoint": (p, _id) => {
      const kind = p?.kind === "daily" ? ("daily" as const) : ("manual" as const);
      const cp = keyctx.signer.checkpoint(kind);
      return cp
        ? { checkpoint: cp, note: "已对当前链头签名写检查点（时间戳锚定在后续阶段；采用哈希校验技术，不宣称司法存证效力）" }
        : { checkpoint: null, note: "链为空或链头未变，未重复检查点" };
    },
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

  /** 第 44 批账号接口：需要控制面与本机会话存放处（开发形态没有）。 */
  /**
   * 第 72 批（V46，D-305，契约 02 §7）：工作空间与团队。内核只做代理（账号会话 + 设备签名，经闸门的控制面通道）；
   * 云端没有对应能力（/v1/meta.features）时返回 { supported: false }（界面据此隐藏入口），不抛错。
   * workspaces.switch / teams.join / teams.leave 的结果与第 68 批“换账号登录”同形（deps.account.switchTo：同档案直接进 / 新档案开通 / 满额抛带电脑列表的 409）。
   */
  function workspaceHandlers(): Record<string, Handler> {
    const has = async (f: string): Promise<boolean> => {
      if (!deps.controlPlane || !deps.account) return false;
      const fs = (await deps.account.features?.()) ?? null;
      return !!fs && fs.includes(f);
    };
    const unsupported = (extra: Record<string, unknown> = {}) => ({ supported: false, ...extra });
    const aidOf = (v: unknown): string => {
      if (!validAid(v)) throw validation("工作空间编号不合法");
      return v;
    };
    const memberAidOf = (v: unknown): string => {
      if (!validAid(v)) throw validation("成员编号不合法");
      return v;
    };
    /** 切换类应答（与登录同形）→ 与“换账号登录”同一条路。应答就是当前这个工作空间时不切换。 */
    const switchWith = (j: Record<string, unknown>, id: Identity, action: string): Record<string, unknown> => {
      const acc = (j.account ?? {}) as Record<string, unknown>;
      const cur = deps.account?.current?.() ?? { tid: id.tenantId, member_slug: "" };
      if (acc.tid === cur.tid && acc.member_slug === cur.member_slug) {
        deps.account?.noteMeta?.(j);
        return { ok: true, switched: false, same: true };
      }
      if (!deps.account?.switchTo) throw new DomainError("conflict", accountErrorText("device_mismatch"), 409);
      const r = deps.account.switchTo(j);
      audit(db, id, action, "user", id.userId, undefined, keyctx);
      return r;
    };
    const localOnlyCurrent = (): Record<string, unknown> | null => {
      const s = deps.account?.session() ?? null;
      const kind = deps.account?.meta?.()?.workspace_kind ?? null;
      return s && kind ? { aid: s.aid, tid: s.tid, kind, name: s.name, role: s.role, status: "active", current: true, local_profile: true } : null;
    };
    const handlers: Record<string, Handler> = {
      "workspaces.list": async (_p, id) => {
        const cp = requireCpAccount();
        const profiles = deps.account?.localProfiles?.() ?? [];
        const cur = deps.account?.current?.() ?? null;
        if (!(await has("workspaces"))) {
          // 旧云端：只给当前一项（/v1/auth/me 取得到就用它，取不到用本机会话）；没有切换入口
          let me: Record<string, unknown> | null = null;
          try {
            me = await cp.account("GET", "/v1/auth/me");
            deps.account?.noteMeta?.(me);
          } catch {
            me = null;
          }
          const acc = (me?.account ?? null) as Record<string, unknown> | null;
          const kind = deps.account?.meta?.()?.workspace_kind ?? (acc ? (acc.personal === true ? "personal" : acc.personal === false ? "team" : null) : null);
          const one = acc && kind ? workspaceItems([{ aid: acc.aid, tid: acc.tid, kind, name: (acc.org as { name?: unknown } | undefined)?.name ?? acc.name, role: acc.role, status: "active", current: true }], profiles, cur) : [];
          const current = one[0] ?? localOnlyCurrent();
          return unsupported({ ...(current ? { current } : {}), workspaces: current ? [current] : [] });
        }
        const j = await accountCp(() => cp.account("GET", "/v1/auth/workspaces"));
        const list = workspaceItems(j.workspaces, profiles, cur);
        const current = list.find((w) => w.current) ?? null;
        if (current) deps.account?.noteMeta?.({ workspace: { kind: current.kind } });
        const person = personOf(j.person);
        // 第 74 批（D-317）：云端会为离开团队时没有别的工作空间的人开个人工作室（退出团队的入口与说明据此）；同时记下别的工作空间个数（U-5）
        deps.account?.noteMeta?.({ workspaces: j.workspaces, ...(person && typeof person.exit_studio_trial === "boolean" ? { person: { exit_studio_trial: person.exit_studio_trial } } : {}) });
        return { supported: true, exit_studio: await has("team_exit_studio"), ...(person ? { person } : {}), ...(current ? { current } : {}), workspaces: list };
      },
      "workspaces.switch": async (p, id) => {
        const cp = requireCpAccount();
        const aid = aidOf(p?.aid);
        if (!(await has("workspaces"))) return unsupported();
        if (deps.account?.session()?.aid === aid) return { ok: true, switched: false, same: true };
        const j = await accountCp(() => cp.account("POST", "/v1/auth/workspaces/switch", { aid, client: clientInfo(), account_switch: true }));
        return switchWith(j, id, "account.workspace_switch");
      },
      "workspace.upgrade": async (p, id) => {
        const cp = requireCpAccount();
        const name = teamNameOf(p?.name);
        if (!name) throw validation("团队名称须为 2～40 个字");
        if (!(await has("workspaces"))) return unsupported();
        const j = await accountCp(() => cp.account("POST", "/v1/workspace/upgrade", { name }));
        // 本机状态随即改为团队（界面据 workspace_kind 显示团队功能）；许可与策略随下一次同步更新，这里立即同步一次
        // 第 72 批（复测 N8）：连同新名称一起记下（本机律所名称随之改为团队名，对外文书署名等读它）
        deps.account?.noteMeta?.({ workspace: { kind: kindOf((j.workspace as { kind?: unknown } | undefined)?.kind) ?? "team", tid: id.tenantId, name: typeof (j.workspace as { name?: unknown } | undefined)?.name === "string" ? (j.workspace as { name: string }).name : name } });
        audit(db, id, "workspace.upgrade_team", "tenant", id.tenantId, sha256Hex(name), keyctx);
        void cp.sync().catch(() => undefined);
        return { ok: true, ...(j.workspace && typeof j.workspace === "object" ? { workspace: j.workspace } : {}) };
      },
      "teams.join": async (p, id) => {
        const cp = requireCpAccount();
        const code = inviteCodeOf(p?.code);
        if (!code) throw validation("邀请码是 16 位字母与数字（形如 XXXX-XXXX-XXXX-XXXX）");
        if (!(await has("workspaces"))) return unsupported();
        const j = await accountCp(() => cp.account("POST", "/v1/teams/join", { code, client: clientInfo(), account_switch: true }));
        return switchWith(j, id, "team.join");
      },
      "teams.leave": async (_p, id) => {
        const cp = requireCpAccount();
        if (!(await has("workspaces"))) return unsupported();
        const j = await accountCp(() => cp.account("POST", "/v1/teams/leave", { client: clientInfo(), account_switch: true }));
        // 应答带切回的工作空间（主账号或另一工作空间的切换应答）：可能就是应答本身，也可能在 switch 字段里
        const sw = (j.switch && typeof j.switch === "object" ? j.switch : j) as Record<string, unknown>;
        audit(db, id, "team.leave", "tenant", id.tenantId, undefined, keyctx);
        if (typeof sw.session_token !== "string" || !sw.account) return { ok: true, switched: false, left: true };
        return { ...switchWith(sw, id, "account.workspace_switch"), left: true };
      },
      "team.invites.list": async () => {
        const cp = requireCpAccount();
        if (!(await has("team_invites"))) return unsupported({ invites: [] });
        return { supported: true, ...(await accountCp(() => cp.account("GET", "/v1/team/invites"))) };
      },
      "team.invites.create": async (p, id) => {
        const cp = requireCpAccount();
        const name = typeof p?.name === "string" ? p.name.replace(/\s+/g, " ").trim() : "";
        if ([...name].length < 1 || [...name].length > 40) throw validation("请填写被邀请人的姓名（至多 40 个字）");
        const role = p?.role ?? "lawyer";
        if (!WORKSPACE_ROLES.includes(role)) throw validation("角色须为管理员、合伙人、律师或助理");
        const hint = p?.phone_hint === undefined || p?.phone_hint === null || p?.phone_hint === "" ? null : String(p.phone_hint).replace(/\s+/g, "");
        if (hint !== null && !/^[0-9*]{4,11}$/.test(hint)) throw validation("手机号提示只填数字（可只填后四位）");
        if (!(await has("team_invites"))) return unsupported();
        const r = await accountCp(() => cp.account("POST", "/v1/team/invites", { name, role, ...(hint ? { phone_hint: hint } : {}) }));
        audit(db, id, "team.invite_create", "tenant", id.tenantId, undefined, keyctx);
        // 邀请码明文只此一次（云端只存 HMAC）：原样交界面显示，本机不留
        return { supported: true, ...r };
      },
      "team.invites.revoke": async (p, id) => {
        const cp = requireCpAccount();
        const iid = typeof p?.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(p.id) ? p.id : null;
        if (!iid) throw validation("邀请编号不合法");
        if (!(await has("team_invites"))) return unsupported();
        await accountCp(() => cp.account("POST", `/v1/team/invites/${iid}/revoke`, {}));
        audit(db, id, "team.invite_revoke", "invite", iid, undefined, keyctx);
        return { supported: true, ok: true };
      },
      "team.members.list": async () => {
        const cp = requireCpAccount();
        if (!(await has("workspaces"))) return unsupported({ members: [] });
        // 第 74 批（D-316）：云端有交接计数能力时，成员行的 handover（null = 他的电脑没上报过）才有意义；旧云端界面照旧
        return { supported: true, handover_supported: await has("member_handover"), exit_studio_supported: await has("team_exit_studio"), ...(await accountCp(() => cp.account("GET", "/v1/firm/members"))) };
      },
      // 第 74 批（D-316）：他的电脑上报过还有没交接的事项时，管理员勾选“放弃交接”才带 waive_handover（云端据此放行并记审计）
      "team.members.remove": async (p, id) => memberAction(p, id, "remove", p?.waive_handover === true ? { waive_handover: true } : {}),
      "team.members.disable": async (p, id) => memberAction(p, id, "disable", {}),
      "team.members.enable": async (p, id) => memberAction(p, id, "enable", {}),
      "team.members.role": async (p, id) => {
        if (!WORKSPACE_ROLES.includes(p?.role)) throw validation("角色须为管理员、合伙人、律师或助理");
        const r = await memberAction(p, id, "role", { role: p.role });
        // 第 76 批第二轮评分 N1：团队的角色只在云端改，本机成员表原来不跟——这位成员之后换电脑，确认时就成了“申请被改动过”。
        // 在本机改的角色（云端已接受）同步到本机已有的成员行；不新建成员行，也不动本机自己的那一行（它跟本机证书走）
        const slug = (r as any)?.member?.member_slug;
        if (r.ok && typeof slug === "string" && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(slug)) {
          const uid = `usr_${config.firmSlug}_${slug}`;
          const mapped = ({ admin: "firm_admin", partner: "partner", lawyer: "lawyer", assistant: "paralegal" } as Record<string, string>)[p.role];
          if (mapped && uid !== id.userId) db.run(`UPDATE memberships SET role = ? WHERE tenant_id = ? AND user_id = ?`, [mapped, id.tenantId, uid]);
        }
        return r;
      },
      "team.members.limits": async (p, id) => {
        const v = p?.device_limit;
        if (!(v === null || (Number.isSafeInteger(v) && v >= 1 && v <= 99))) throw validation("电脑上限须为 1～99 的整数，或不单独设置（跟随套餐）");
        return memberAction(p, id, "limits", { device_limit: v });
      },
      "team.members.seat": async (p, id) => {
        const cp = requireCpAccount();
        const aid = memberAidOf(p?.aid);
        if (typeof p?.assign !== "boolean") throw validation("assign 须为 true（分配席位）或 false（释放席位）");
        if (!(await has("workspaces"))) return unsupported();
        const r = await accountCp(() => cp.account("POST", `/v1/firm/seats/${aid}/${p.assign ? "assign" : "release"}`, {}));
        audit(db, id, p.assign ? "team.seat_assign" : "team.seat_release", "user", aid, undefined, keyctx);
        return { supported: true, ok: true, ...r };
      },
      "team.policy.memberDevice": async (p, id) => {
        const cp = requireCpAccount();
        const policy = p?.policy;
        if (policy !== "auto" && policy !== "approve") throw validation("policy 须为 auto（直接登记）或 approve（须管理员确认）");
        if (!(await has("workspaces"))) return unsupported();
        const r = await accountCp(() => cp.account("PUT", "/v1/firm/policy/member-device", { policy }));
        audit(db, id, "team.policy_member_device", "tenant", id.tenantId, sha256Hex(policy), keyctx);
        return { supported: true, ok: true, ...r };
      },
      // 第 72 批（U-2，D-304）：这台由账号签发钥登记的团队成员电脑申请接收团队共享事项（管理员在律所根电脑上核对 12 位核对码后确认）。
      // state：confirmed（已可接收）/ none / pending（带核对码）/ rejected / expired / withdrawn；云端没有这项能力时 { supported: false }
      "team.deviceShare.status": async () => {
        requireCpAccount();
        const ds = deps.deviceShare;
        if (!ds) return unsupported();
        if (ds.issuer() === "firm_root") return { supported: true, ...ds.confirmedView() };
        if (!(await has("device_share_confirm"))) return unsupported({ issuer: ds.issuer() });
        return { supported: true, ...(await ds.status()) };
      },
      "team.deviceShare.request": async () => {
        requireCpAccount();
        const ds = deps.deviceShare;
        if (!ds) return unsupported();
        if (ds.issuer() === "firm_root") return { supported: true, state: "confirmed", issuer: "firm_root" };
        if (!(await has("device_share_confirm"))) return unsupported({ issuer: ds.issuer() });
        return { supported: true, ...(await ds.request()) };
      },
      "team.deviceShare.withdraw": async () => {
        requireCpAccount();
        const ds = deps.deviceShare;
        if (!ds) return unsupported();
        return { supported: true, ...(await ds.withdraw()) };
      },
      // 第 72 批（补测 D5）：被拒 / 过期的结果一直保留到重新申请或这里“知道了”
      "team.deviceShare.dismiss": async () => {
        requireCpAccount();
        const ds = deps.deviceShare;
        if (!ds) return unsupported();
        return { supported: true, ...ds.dismiss() };
      },
      "account.onboarding": async (p) => {
        const cp = requireCpAccount();
        if (!(await has("onboarding_state"))) return unsupported({ completed_at: null, dismissed_at: null });
        const m = deps.account?.meta?.() ?? null;
        const fresh = m?.onboarding && Date.now() - Date.parse(m.fetched_at) < 5 * 60_000 && p?.refresh !== true;
        if (!fresh) {
          const j = await accountCp(() => cp.account("GET", "/v1/auth/me"));
          deps.account?.noteMeta?.(j);
        }
        const ob = deps.account?.meta?.()?.onboarding ?? null;
        // 第 75 批（复评 P1-4）：五步按账号记（steps）、看过导览按账号记（tour_seen_at）；旧云端不给这两项（steps_supported: false）
        return { supported: true, completed_at: ob?.completed_at ?? null, dismissed_at: ob?.dismissed_at ?? null, steps_supported: Array.isArray(ob?.steps), steps: ob?.steps ?? [], tour_seen_at: ob?.tour_seen_at ?? null };
      },
      "account.onboardingMark": async (p) => {
        const cp = requireCpAccount();
        // 第 75 批（复评 P1-4）：steps（五步中本机已完成的键）与 tour_seen（看过导览）——只有步骤名，没有事项、文件或内容
        const steps = Array.isArray(p?.steps) ? GUIDE_STEP_KEYS.filter((k) => (p.steps as unknown[]).includes(k)) : [];
        const body = {
          ...(p?.completed === true ? { completed: true } : {}),
          ...(p?.dismissed === true ? { dismissed: true } : {}),
          ...(p?.tour_seen === true ? { tour_seen: true } : {}),
          ...(steps.length > 0 ? { steps } : {}),
        };
        if (Object.keys(body).length === 0) throw validation("请给 completed / dismissed / tour_seen: true，或 steps");
        if (!(await has("onboarding_state"))) return unsupported({ ok: false });
        // 旧云端（没有 onboarding_steps）只认完成 / 关闭：另两项不发，免得被拒
        const extra = await has("onboarding_steps");
        const sent = extra ? body : { ...(body.completed ? { completed: true } : {}), ...(body.dismissed ? { dismissed: true } : {}) };
        if (Object.keys(sent).length === 0) return { ok: false, supported: false };
        const r = await accountCp(() => cp.account("POST", "/v1/me/onboarding", sent));
        // 应答带回时间戳时记下；不带时按本次动作在本机补记（只置不清）
        const prev = deps.account?.meta?.()?.onboarding ?? { completed_at: null, dismissed_at: null };
        const now = new Date().toISOString();
        deps.account?.noteMeta?.(accountMetaOf(r) ? r : { account_onboarding: { completed_at: prev.completed_at ?? (body.completed ? now : null), dismissed_at: prev.dismissed_at ?? (body.dismissed ? now : null) } });
        return { ok: true };
      },
    };
    // 云端已有这项能力、而本机出站闸门的控制面白名单还没放行这条路径（cp_path_not_allowed：闸门与内核不同步的安装包）——
    // 与旧云端同样降级为 { supported: false }，界面隐藏入口，不报“没有完成”
    for (const [name, h] of Object.entries(handlers)) {
      handlers[name] = async (p, id) => {
        try {
          return await h(p, id);
        } catch (e) {
          if ((e as { detail?: { reason?: unknown } })?.detail?.reason === "cp_path_not_allowed" || (e as { code?: unknown })?.code === "cp_path_not_allowed") return unsupported({ reason: "gate_path_not_allowed" });
          throw e;
        }
      };
    }
    return handlers;
    async function memberAction(p: any, id: Identity, action: "remove" | "disable" | "enable" | "role" | "limits", body: Record<string, unknown>): Promise<Record<string, unknown>> {
      const cp = requireCpAccount();
      const aid = memberAidOf(p?.aid);
      if (!(await has("workspaces"))) return unsupported();
      const r = await accountCp(() => cp.account("POST", `/v1/firm/members/${aid}/${action}`, body));
      // 第 73 批：同事名单随之变化（移出、停用、改角色）——下次用名单时现取
      rosterMem = null;
      audit(db, id, `team.member_${action}`, "user", aid, undefined, keyctx);
      return { supported: true, ok: true, ...r };
    }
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
  type RosterView =
    | { available: true; members: RosterMember[]; fetched_at: string }
    | { available: false; reason: "personal_workspace" | "offline" | "not_supported"; members: RosterMember[]; fetched_at: string | null };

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

  type DraftView = Awaited<ReturnType<ControlPlaneClient["drafts"]>>[number];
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
      docIssues: (runId, mid) => runDocIssues({ db, blobs: deps.blobs }, runId, mid),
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
    // 脱敏诊断包（v9.2 §3.6；Y5 P1-2）：只含白名单结构化事实，导出前对照本机全部当事人与令牌原文自证，设备签名；记审计
    "diagnostics.export": async (_p, id) => {
      const r = await buildDiag(id);
      audit(db, id, "diagnostics.export", "device", keyctx.device.deviceId, r.content_sha256, keyctx);
      if (_p?.save_path) {
        const saved = writeExportFile(String(_p.save_path), Buffer.from(r.data_base64, "base64"), config.workspaceDir);
        return { filename: saved.name, saved: true, content_sha256: r.content_sha256, summary: r.summary };
      }
      return r;
    },
    // 诊断包上传给中软支持（第 9 批 S13；Y2 §3.13“预览将上传的内容 → 确认后上传”）：
    // 预览由内核生成同一份脱敏诊断包、留在内存 10 分钟；律师确认时交回预览的摘要，内核上传的正是那一份（不重新生成）
    "diagnostics.upload_preview": async (_p, id) => {
      const r = await buildDiag(id);
      const t = Date.now();
      // 按文件字节的摘要登记（上传时闸门与支持服务都按这一摘要核对；content_sha256 是包内签名覆盖的内容摘要）
      const bytes = Buffer.from(r.data_base64, "base64");
      const fileSha = sha256Hex(bytes);
      for (const [k, v] of pendingUploads) if (t - v.at > UPLOAD_PREVIEW_TTL_MS || v.userId === id.userId) pendingUploads.delete(k);
      pendingUploads.set(fileSha, { at: t, userId: id.userId, data_base64: r.data_base64 });
      const text = bytes.toString("utf8");
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // 原样显示
      }
      return {
        allowed: deps.governance?.supportUploadAllowed() ?? false,
        configured: !!gate?.supportConfigured && !!deps.controlPlane,
        // 超过上限的包预览时即说明，不去申请工单（复核 S9B-11）
        too_large: bytes.byteLength > SUPPORT_MAX_UPLOAD_BYTES,
        file_sha256: fileSha,
        content_sha256: r.content_sha256,
        summary: r.summary,
        preview: pretty,
      };
    },
    "diagnostics.upload": async (p, id) => {
      const sha = String(p?.file_sha256 ?? "");
      const pending = pendingUploads.get(sha);
      if (!pending || pending.userId !== id.userId || Date.now() - pending.at > UPLOAD_PREVIEW_TTL_MS) throw validation("预览已过期，请重新点“上传给中软支持”生成一份");
      if (!(deps.governance?.supportUploadAllowed() ?? false)) throw forbidden("律所没有开启“上传诊断包给中软支持”：可导出文件后按所内要求发送");
      if (!gate?.supportConfigured || !deps.controlPlane) throw new DomainError("provider_unavailable", "这台电脑没有配置中软支持服务：可导出文件后按所内要求发送", 503);
      const body = Buffer.from(pending.data_base64, "base64");
      if (body.byteLength > SUPPORT_MAX_UPLOAD_BYTES) throw validation("诊断包超过 2 MB，无法上传：请导出文件后按所内要求发送");
      // 先从待上传表取出（复核 S9B-05：并发的第二次提交拿不到同一份预览；失败时放回，可重试）
      pendingUploads.delete(sha);
      // 发送前写本机上传记录（复核 S9B-02）：结果在完成后更新；发送途中内核退出的，下次启动记“结果不明”
      const uploadId = `sup_${randomBytes(8).toString("hex")}`;
      const at = nowIso();
      db.run(`INSERT INTO support_uploads (upload_id, tenant_id, user_id, file_sha256, bytes, status, created_at, updated_at) VALUES (?,?,?,?,?,'pending',?,?)`, [uploadId, id.tenantId, id.userId, sha, body.byteLength, at, at]);
      audit(db, id, "diagnostics.upload_attempt", "support_upload", uploadId, sha, keyctx);
      let ticket: string | null = null;
      const finish = (status: "sent" | "failed" | "unknown", code: string | null) => {
        db.run(`UPDATE support_uploads SET status = ?, error_code = ?, ticket = ?, updated_at = ? WHERE upload_id = ?`, [status, code, ticket, nowIso(), uploadId]);
        audit(db, id, `diagnostics.upload_${status}`, "support_upload", uploadId, sha256Hex(JSON.stringify({ sha, ticket, code })), keyctx);
      };
      const fail = (status: "failed" | "unknown", code: string): never => {
        finish(status, code);
        // 确定没有送达的，预览放回（可直接重试）；结果不明的不放回，免得重复上传
        if (status === "failed") pendingUploads.set(sha, pending);
        throw new DomainError(status === "unknown" ? "provider_unavailable" : "provider_unavailable", supportErrorText(code, status), 502);
      };
      // 结果不明：闸门或支持服务在送出之后才失败（超时、连接中断、闸门退出）
      const UNCERTAIN = new Set(["support_timeout", "gate_exited", "support_unreachable"]);
      let credential: string;
      try {
        credential = await deps.controlPlane.supportToken();
      } catch (e) {
        return fail("failed", `credential:${String((e as Error)?.message ?? "error").slice(0, 40)}`);
      }
      const tk = await gate.support({ step: "ticket", credential });
      if (!tk.ok) return fail("failed", tk.reason);
      const tj = safeJsonText(tk.body);
      if (tk.status !== 200 || typeof tj.ticket !== "string" || typeof tj.upload_token !== "string") return fail("failed", String(tj.error ?? `http_${tk.status}`).slice(0, 60));
      ticket = String(tj.ticket).slice(0, 20);
      const up = await gate.support({ step: "upload", credential, ticket, upload_token: String(tj.upload_token), content_sha256: sha, body_b64: pending.data_base64 });
      if (!up.ok) return fail(UNCERTAIN.has(up.reason) ? "unknown" : "failed", up.reason);
      const uj = safeJsonText(up.body);
      if (up.status !== 200 || uj.ok !== true) return fail(up.status >= 500 ? "unknown" : "failed", String(uj.error ?? `http_${up.status}`).slice(0, 60));
      finish("sent", null);
      return { ticket, expires_at: typeof uj.expires_at === "string" ? uj.expires_at : null, retention_days: 7 };
    },
    // ─── 期限提醒（第 10 批 S9；services/reminders.ts） ───
    "reminders.list": (p, id) => {
      const rs = requireReminders();
      const mine = db.all<Record<string, unknown>>(
        `SELECT r.reminder_id, r.matter_id, r.kind, r.due_date, r.remind_at, r.days_before, r.remind_time, r.note, r.audience, r.version, r.status,
                r.cloud_state, r.cloud_error, r.cloud_targets, r.deadline_id, r.created_at, r.updated_at, m.title AS matter_title, m.collab_scope, m.lifecycle AS matter_lifecycle,
                (SELECT mm.matter_role FROM matter_members mm WHERE mm.matter_id = r.matter_id AND mm.user_id = r.created_by AND mm.removed_at IS NULL) AS my_role,
                EXISTS (SELECT 1 FROM reminder_inbox i WHERE i.reminder_id = r.reminder_id AND i.version = r.version) AS fired
           FROM reminders r JOIN matters m ON m.matter_id = r.matter_id
          WHERE r.tenant_id = ? AND r.created_by = ? AND r.status = 'active' AND m.lifecycle <> 'purged'
            ${p?.matter_id ? "AND r.matter_id = ?" : ""}
          ORDER BY r.due_date, r.remind_at LIMIT 500`,
        p?.matter_id ? [id.tenantId, id.userId, String(p.matter_id)] : [id.tenantId, id.userId],
      );
      // 收到的提醒：本人仍是成员的事项显示事项名与备注；本机没有该事项时只显示期限类型、日期与发出人（D-85；复核 S10A-06）
      const inbox = db.all<Record<string, unknown>>(
        `SELECT i.reminder_id, i.version, i.matter_id, i.kind, i.due_date, i.remind_at, i.note, i.source, i.received_at, i.read_at, i.from_member,
                u.display_name AS from_name,
                (SELECT m.title FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
                  WHERE m.matter_id = i.matter_id AND m.lifecycle <> 'purged') AS matter_title
           FROM reminder_inbox i LEFT JOIN users u ON u.user_id = i.from_member
          WHERE i.tenant_id = ? ${p?.matter_id ? "AND i.matter_id = ?" : ""}
          ORDER BY i.received_at DESC LIMIT 100`,
        p?.matter_id ? [id.userId, id.tenantId, String(p.matter_id)] : [id.userId, id.tenantId],
      );
      const unread = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM reminder_inbox WHERE tenant_id = ? AND read_at IS NULL`, [id.tenantId])?.n ?? 0;
      return {
        cloud: { configured: rs.cloudConfigured, last: rs.lastCloud },
        reminders: mine.map((r) => ({ ...r, fired: r.fired === 1, mine: true })),
        inbox: inbox.map((r) => ({ ...r, note: r.matter_title === null ? "" : r.note, from_me: r.from_member === id.userId })),
        unread,
        // 云端送来、因核对不通过而没有显示的条数（复核 S10A-04：如实提示，不再只记在运行记录里）
        rejected: rs.rejectSummary(),
      };
    },
    /** 侧栏未读数（复核 S10B-16：不为一个数字拉整张列表）。 */
    "reminders.unread": (_p, id) => {
      requireReminders();
      return { unread: db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM reminder_inbox WHERE tenant_id = ? AND read_at IS NULL`, [id.tenantId])?.n ?? 0 };
    },
    // 期限推算（v9.4 第 20 批）：设提醒时按法定期间推算届满日，与 Agent 的 calc.deadline 同一计算（纯函数，不读写账本）
    "deadlines.compute": (p) => calcDeadline({ start: p?.start, period: p?.period, rule: p?.rule ?? "civil" } as any),
    "reminders.create": (p, id) => {
      const rs = requireReminders();
      const input = parseReminderInput(p, Date.now());
      reminderMatterGate(input.matter_id, input.audience, id);
      const r = rs.create(input);
      void rs.tick().catch(() => {});
      return reminderOut(r);
    },
    "reminders.update": (p, id) => {
      const rs = requireReminders();
      const rid = String(p?.reminder_id ?? "");
      const cur = rs.get(rid);
      if (!cur || cur.created_by !== id.userId) throw notFound("提醒");
      const input = parseReminderInput({ ...p, matter_id: cur.matter_id }, Date.now());
      reminderMatterGate(cur.matter_id, input.audience, id, "update");
      const r = rs.update(rid, input);
      void rs.tick().catch(() => {});
      return reminderOut(r);
    },
    "reminders.cancel": (p, id) => {
      const rs = requireReminders();
      const rid = String(p?.reminder_id ?? "");
      const cur = rs.get(rid);
      if (!cur || cur.created_by !== id.userId) throw notFound("提醒");
      const r = rs.cancel(rid);
      void rs.tick().catch(() => {});
      return reminderOut(r);
    },
    /** 云端判定请求不合格的提醒（不应出现）由律师点“重试”。 */
    "reminders.retry": (p, id) => {
      const rs = requireReminders();
      const rid = String(p?.reminder_id ?? "");
      const cur = rs.get(rid);
      if (!cur || cur.created_by !== id.userId) throw notFound("提醒");
      const r = rs.retry(rid);
      void rs.tick().catch(() => {});
      return reminderOut(r);
    },
    /** 标为已读：给 items（编号 + 版本）或 all:true。 */
    "reminders.mark_read": (p, id) => {
      requireReminders();
      const at = nowIso();
      if (p?.all === true) return { updated: db.run(`UPDATE reminder_inbox SET read_at = ? WHERE tenant_id = ? AND read_at IS NULL`, [at, id.tenantId]).changes };
      if (!Array.isArray(p?.items)) throw validation("items 须为数组");
      const items = (p.items as unknown[]).slice(0, 200);
      let n = 0;
      for (const it of items) {
        const x = it as { reminder_id?: unknown; version?: unknown };
        if (typeof x?.reminder_id !== "string" || typeof x.version !== "number") continue;
        n += db.run(`UPDATE reminder_inbox SET read_at = ? WHERE tenant_id = ? AND reminder_id = ? AND version = ? AND read_at IS NULL`, [at, id.tenantId, x.reminder_id, x.version]).changes;
      }
      return { updated: n };
    },
    /**
     * 立即巡检一次（界面“立即同步”与测试；平时每分钟自动）。至多等 wait_ms（缺省 10 秒）：网络不通时界面不长时间停住，
     * 巡检在后台继续（复核 S10B-09）。
     */
    "reminders.sync": async (p) => {
      const rs = requireReminders();
      const waitMs = Math.max(0, Math.min(Number(p?.wait_ms ?? 10_000) || 10_000, 60_000));
      let timer: NodeJS.Timeout | undefined;
      const r = await Promise.race([rs.tick(), new Promise<null>((res) => (timer = setTimeout(() => res(null), waitMs)))]);
      clearTimeout(timer);
      return r
        ? { local: r.local, cloud: r.cloud, finished: true, cloud_status: { configured: rs.cloudConfigured, last: rs.lastCloud } }
        : { local: 0, cloud: 0, finished: false, cloud_status: { configured: rs.cloudConfigured, last: rs.lastCloud } };
    },
    /** 本机的诊断包上传记录（最近 20 次；复核 S9B-02）。 */
    "diagnostics.uploads": (_p, id) => ({
      uploads: db.all(`SELECT upload_id, ticket, bytes, status, error_code, created_at, updated_at FROM support_uploads WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 20`, [id.tenantId, id.userId]),
    }),
    // “数据去向说明”页的示例请求（UIUX 增量评审 §3.5）：用随包令牌化器对一段虚构的示例句子现场替换（随机密钥、不写令牌表），
    // 让律师看到发给 AI 的内容真实长什么样；示例句子与人物均为虚构（证件号地区码 99 不存在、手机号为示例号段；复核 S6A-13）
    "privacy.example_request": () => {
      const key = randomBytes(32);
      const original = "承租方：周晓梅，身份证号 990105198806152349，手机 13800000000；出租方：北京某某置业有限公司。请指出租赁合同中违约责任条款的风险。";
      const tz = new MatterTokenizer({ matterKey: key, parties: [{ name: "周晓梅", kind: "person" }, { name: "北京某某置业有限公司", kind: "org" }] });
      const r = tz.tokenize(original);
      key.fill(0);
      return { original, sent: r.text, replaced: r.replaced, fictional: true };
    },
    // 进所评测（S8 来源 B；services/recall-eval.ts）：打开、一致性、裁决、评测、保存都在本机；导出报告由内核重新计算、只含计数
    "eval.open": async (p, id) => {
      requireFirmAdmin(id);
      const deps = { parse: (b: Buffer, f: string, m: string) => parseAny(b, f, m) };
      // 桌面客户端经主进程句柄给路径；web 开发形态由界面传字节
      const r = p?.path ? await openEvalFile(String(p.path), deps) : p?.data_base64 ? await openEvalBytes(Buffer.from(String(p.data_base64), "base64"), String(p?.filename ?? ""), deps) : await openEvalFile("", deps);
      audit(db, id, "eval.open", "device", keyctx.device.deviceId, undefined, keyctx);
      return r;
    },
    // 召回评测只对律所管理员与合伙人开放（复核 S6A-09：与设置页“管理”一致，授权以内核为准）
    "eval.agreement": (p, id) => {
      requireFirmAdmin(id);
      return compareAnnotations(normalizeDocs(p?.a, "甲的标注"), normalizeDocs(p?.b, "乙的标注"));
    },
    "eval.adjudicate": (p, id) => {
      requireFirmAdmin(id);
      const [a] = normalizeDocs([p?.a], "甲的标注");
      const [b] = normalizeDocs([p?.b], "乙的标注");
      return adjudicate(a!, b!, parseDecisions(p?.decisions));
    },
    "eval.recall": (p, id) => {
      requireFirmAdmin(id);
      const r = runRecallEval(normalizeDocs(p?.docs), { fullPseudonym: p?.full_pseudonym === true, caseNumbers: p?.case_numbers === true });
      audit(db, id, "eval.recall", "device", keyctx.device.deviceId, undefined, keyctx);
      return r;
    },
    "eval.save_work": (p, id) => {
      requireFirmAdmin(id);
      const text = workFileText(normalizeDocs(p?.docs, "标注"));
      audit(db, id, "eval.save_work", "device", keyctx.device.deviceId, undefined, keyctx);
      if (!p?.save_path) return { text };
      const saved = writeExportFile(String(p.save_path), Buffer.from(text, "utf8"), config.workspaceDir);
      return { saved: true, filename: saved.name };
    },
    "eval.save_report": (p, id) => {
      requireFirmAdmin(id);
      const text = reportFileText(runRecallEval(normalizeDocs(p?.docs), { fullPseudonym: p?.full_pseudonym === true, caseNumbers: p?.case_numbers === true }));
      audit(db, id, "eval.save_report", "device", keyctx.device.deviceId, undefined, keyctx);
      if (!p?.save_path) return { text };
      const saved = writeExportFile(String(p.save_path), Buffer.from(text, "utf8"), config.workspaceDir);
      return { saved: true, filename: saved.name };
    },
    // Windows 环境自检（v9.2 §3.7；Y5 P1-6）：只读、结果缓存 1 小时（刷新时重新检查）；只含枚举与杀软产品名
    "device.env_probe": async (p) => {
      if (!envProbeCache || p?.refresh === true || Date.now() - envProbeCache.at > 3600_000) envProbeCache = { at: Date.now(), result: await probeEnvironment() };
      return envProbeCache.result;
    },
    // 日志级别（Y5 §5.2）：设备页可临时开启 debug，24 小时后自动回到 info；字段规则不变（debug 也只记登记的事件）
    "diagnostics.set_log_level": (p) => {
      const level = (p as { level?: unknown } | undefined)?.level;
      if (level !== "debug" && level !== "info") throw new DomainError("validation", "日志级别只能是 debug 或 info", 422);
      slog.setLevel(level);
      return { level: slog.currentLevel() };
    },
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

/** 第 74 批（D-316）：成功后可能改变“唯一负责人 / 管同步”计数的方法。 */
const HANDOVER_TRIGGERS = [
  "matters.create",
  "matters.update",
  "matters.close",
  "matters.reopen",
  "matters.purge",
  "matters.remove_local_copy",
  "matters.members.add",
  "matters.members.remove",
  "matters.relay_handoff",
  "matters.owner_transfer",
  "matters.owner_transfer_cancel",
  "matters.sync_rebootstrap",
  "members.offboard_handoff",
] as const;

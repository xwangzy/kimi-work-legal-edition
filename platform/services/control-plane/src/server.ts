/**
 * 控制面最小集 v0（v9 第 02 篇 §5 ① 控制面、§7.1 #1–#5、§9.9、§10；第 04 篇 §5.2、§10；第 06 篇 §1 G0“控制面最小集”）。
 *
 * - 租户与许可（30 天，端侧离线验签）、席位（≥ 72 小时席位令牌，在线续期）；
 * - 设备与公钥目录（设备证书由律所根签发，控制面只转交）与吊销；网关与检索服务订阅吊销集；
 * - 律所策略与连接器登记：起草（版本 = 当前已发布版本 + 1，草稿不占版本号；复核 S6-B29）→ 管理员设备签名 → 发布（已过时的草稿拒绝发布）；
 *   新租户发布最严模板（只需控制面签名）；
 * - 吊销尚未登记的设备编号（例如证书已签发、从未联网的新电脑）记为预先吊销：列入目录与网关订阅，之后拒绝它登记（复核 S6-B31）；
 * - 租户盐下发设备；事项匿名摘要由设备上报、下发网关做二次检查（收敛偏离 D-20）；
 * - **不持久化客户内容**：只有账号、设备、席位、策略、匿名事项编号与属性（v0 为内存存储）。
 *
 * 控制面是“诚实时”的行为：发布放宽类策略与连接器时同样检查管理员签名门限。但律所侧**不依赖**控制面诚实——
 * 客户端按本机固定的律所根公钥与门限独立核验（packages/firm-trust；T17 演练）。
 * 设备请求一律设备签名（firm-trust/request-auth）；网关订阅用服务间凭据（G0：共享密钥；生产为 mTLS）。
 * 运营接口（v9.3 A-10，`/v1/ops/…`；第 46 批改为平台人员统一账号：Bearer 会话 → 角色 → 权限 → 危险操作复核，契约 §2、§3.4），
 * 只开最小集——开通租户（一律要求开通码）、发与作废开通码、续订、终止、加量、代设上限、吊销设备与席位、租户概要；
 * 写操作照常进律所可见的运营审计流水，执行者为**运营编号**（不再是笼统的 "ops"）；每个运营请求另记内部访问审计。
 */
import { AUDIT_HEADS_MAX, type AdminSignature, type AuditHeadsBody, type CpAuditActor, type CpAuditRecord, type CpEnvelope, type DepartedReason, type DeviceRevocationNotice, type DirectoryBody, type FeedDevice, type FirmBundle, type FirmConnectorDoc, type FirmPolicyDoc, type GatewayFeedBody, type IsolationRelease, type LicenseBody, MEMBER_SLUG_PATTERN, type MatterConfirmation, activationCodeMac, adminThresholdForEdition, certIssuerOf, claimSecretHash, connectorSigningBytes, directoryDigest, firmBundleBytes, isEgressPurpose, newActivationCode, newClaimSecret, policyRelaxations, policySigningBytes, strictestTemplate, validDisplayName, verifyAdminSignatures, verifyDeviceRequest } from "@zr-legal/firm-trust";
import { type AccountPhone, type AccountRecord, AuthError, GUIDE_STEP_KEYS, type HandoverReport, type LoginRecord, MAX_DEVICES_PER_ACCOUNT, type OneTimeCode, PERSONAL_DEVICE_HARD_CAP, PERSONAL_DEVICE_NUMBER_MAX, SESSION_ABS_MS, SESSION_IDLE_MS, type SessionRecord, accountDeviceId, accountDeviceIndex, accountView, clientInfo, coarseNet, codeMac, formatOneTimeCode, hashPassword, locked, newId, newOneTimeCode, newSessionToken, normalizeEmail, noteFailure, parseSessionToken, passwordProblems, sameHex as sameHexStr, sessionLive, sessionView, sha256Hex, slugBase, validName, verifyPassword } from "./accounts.ts";
import { ActivityBook, type DayMark, type EventCounts, customerUsage, dayKnown, dayNum, mergeDays, personUsage, todayNum } from "./activity.ts";
import { type Agg, UsageBook, type UsageRow, type UsageTokens, addAgg, dayOf, emptyAgg, rowAgg, usedIn } from "./usage-ledger.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { type AuditEntry, createAuditLog } from "./audit-log.ts";
import { type B62MigrationRecord, B62_CNY_PER_MTOK, type Catalog, NO_AI_PLAN_ID, PlanError, type PlanNotesMigrationRecord, type PlanSpec, type TrialBurstMigrationRecord, catalogFromConfig, isBuiltinPlan, microToCny, migrateCatalog, periodBill, periodBounds, planNoteUpdates, planOf, tokensToCny, tokensToMicro, trialBurstUpdates, unitOut, withBuiltinPlans } from "./billing.ts";
import { type ConsoleMfaPolicy, REAUTH_MS, SEMVER_RE, STAFF_SESSION_ABS_MS, STAFF_SESSION_IDLE_MS, type StaffRecord, compareVersion, isStaffId, staffView } from "./staff.ts";
import { type CpPermission, DANGER_PERMISSIONS, type PlatformRole, permsOf, rolesProblem, rolesView, sodOverride } from "./rbac.ts";
import { type CpSigner, type EnvelopeKind, type SeatAudience, SignerUnavailableError, localSigner } from "./signer.ts";
import { DEVICE_ID_PATTERN, type DeviceCertificate, verifyBytes, verifyDeviceCertificate } from "@zr-legal/keys";
import { type FactorHolder, type MfaKeys, factorView } from "./totp.ts";
import { type FirmChange, type RelayOpRequest, createGovernance, publicConfirmation } from "./governance.ts";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { KHA_PRICES, type ResearchFees, type ResearchSource, feeCostMicro } from "@zr-legal/research-contract";
import { MIN_SEAT_TTL_SECONDS } from "@zr-legal/seat-token";
import { type QuotaCtx, QuotaError, type QuotaState, type QuotaTransfer, emptyQuota, ensurePeriod, forecastExhaust, memberLimitOf, migrateQuota, outstanding, pausedOf, boostPct as quotaBoost, setCap as quotaSetCap, quotaView, ratio, revokeLeases, seatUnits, totalsOf, usedOf } from "./quota.ts";
import { RecordsBook } from "./records.ts";
import { RegError, SMS_FAIL, type SmsFailCode, type SmsPurpose, type SmsSettings, type SubmailOptions, maskPhone, migrateSms, newSmsCode, normalizePhone, openText, smsCreds, smsDeliveryUnknown, smsLoginAvailable, smsMode, smsProject, submailSendCode } from "./sms.ts";
import { RegistrationBook, type SmsCodeRecord, SmsStatsBook } from "./registration.ts";
import { RoutingError, type RoutingState, amountOf, billedOf, bootstrapRouting, currentPrices, deleteModel, deleteProvider, migratePricingToModels, migrateRouting, modelMetaOf, moneyOf, priceTableOf, reserveRates, resolvePrice, routingView, upsertModel, upsertProvider } from "./routing.ts";
import { type Statement, baseAt, contractOfMonth, contractAtClose, contractDaysIn, contractOn, contractYearOf, owedOf, priceIndex, receivedOf, refundedIn, seatPriceOfYear, upstreamFactor } from "./contracts.ts";
import { adminDeviceCount, rootHolding } from "./ops-customers.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createFirmBilling } from "./firm-billing.ts";
import { createHash, createHmac, createPublicKey, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { writeXlsx } from "./xlsx.ts";
import { type ActivationRecord, type AlertRecord, CHAIN_CLIENT_VERSION, CLIENT_VERSION_RE, type ControlPlane, type ControlPlaneOps, type ControlPlaneOptions, CpError, type CpOpsAccessRecord, DAY_MS, type DeviceRecord, type DraftRecord, type JoinRequestRecord, MAX_PRE_REVOKED, type RouteChange, SEAT_TTL_DEFAULT_SECONDS, type SeatRecord, TEAM_MIN_CLIENT_VERSION_DEFAULT, type TeamInviteRecord, type TenantRecord, XLSX_TYPE, certFingerprint } from "./model.ts";
import type { CpContext, OpsSpec, StaffWho, CsvOut, Onboarding, CustomerAct, ActSnap, Tx, MemberAct, PersonAct } from "./routes/context.ts";
import { createOpsRoutes } from "./routes/ops.ts";
import { createOpsRegistrationRoutes } from "./routes/ops-registration.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import { createDeviceRoutes } from "./routes/device.ts";
import { createGovernanceRoutes } from "./routes/governance.ts";
import { createMemberRoutes } from "./routes/member.ts";
import { createActivityViews } from "./routes/activity.ts";

export type { ControlPlaneKeys, CpKeyPair } from "./signer.ts";
export { devControlPlaneKeys, CHAIN_CLIENT_VERSION, DEVICE_NAME_MAX, deviceNameOf, SUPPORT_TOKEN_TTL_SECONDS, NOTIFY_TOKEN_TTL_SECONDS, RELAY_TOKEN_TTL_SECONDS, TEAM_MIN_CLIENT_VERSION_DEFAULT, SEAT_TTL_DEFAULT_SECONDS, certFingerprint } from "./model.ts";
export type { DeviceRecord, SeatRecord, DraftRecord, ActivationRecord, AlertRecord, JoinRequestRecord, RouteChange, TenantRecord, TeamInviteRecord, ControlPlaneOptions, CpOpsAccessRecord, ControlPlaneOps, ControlPlane } from "./model.ts";


export function createControlPlane(o: ControlPlaneOptions): ControlPlane {
  // 闭包里的状态与函数经这里给 routes/ 下各模块用（惰性读取：声明顺序不影响）
  const cp: CpContext = {
    get o() { return o; },
    get now() { return now; },
    get iso() { return iso; },
    get tenants() { return tenants; },
    get accounts() { return accounts; },
    get accountByEmail() { return accountByEmail; },
    get accountByMember() { return accountByMember; },
    get sessions() { return sessions; },
    get codes() { return codes; },
    get accountByPhone() { return accountByPhone; },
    get sms() { return sms; },
    set sms(v) { sms = v; },
    get reg() { return reg; },
    get smsStats() { return smsStats; },
    get staff() { return staff; },
    get staffByEmail() { return staffByEmail; },
    get clients() { return clients; },
    set clients(v) { clients = v; },
    get teamMinVersion() { return teamMinVersion; },
    get consoleMfa() { return consoleMfa; },
    get upstreamReview() { return upstreamReview; },
    get records() { return records; },
    get routeChanges() { return routeChanges; },
    set routeChanges(v) { routeChanges = v; },
    get emailTaken() { return emailTaken; },
    get catalog() { return catalog; },
    set catalog(v) { catalog = v; },
    get routing() { return routing; },
    set routing(v) { routing = v; },
    get alerts() { return alerts; },
    set alerts(v) { alerts = v; },
    get book() { return book; },
    get activity() { return activity; },
    get startedAt() { return startedAt; },
    get routingKeyId() { return routingKeyId; },
    get routingKey() { return routingKey; },
    get memberKey() { return memberKey; },
    get indexAccount() { return indexAccount; },
    get accountOfMember() { return accountOfMember; },
    get seatHoldersOf() { return seatHoldersOf; },
    get seatLabel() { return seatLabel; },
    get planFor() { return planFor; },
    get qOf() { return qOf; },
    get deviceSeen() { return deviceSeen; },
    get auditLog() { return auditLog; },
    get audit() { return audit; },
    get feedVersion() { return feedVersion; },
    set feedVersion(v) { feedVersion = v; },
    get kindOf() { return kindOf; },
    get personalShape() { return personalShape; },
    get revertB62Migration() { return revertB62Migration; },
    get persistNow() { return persistNow; },
    get txStore() { return txStore; },
    get txAcquire() { return txAcquire; },
    get outsideLock() { return outsideLock; },
    get seatTtl() { return seatTtl; },
    get quotaCounts() { return quotaCounts; },
    get quotaCount() { return quotaCount; },
    get signer() { return signer; },
    get signerCall() { return signerCall; },
    get seal() { return seal; },
    get seatToken() { return seatToken; },
    get seenNonce() { return seenNonce; },
    get tenantOf() { return tenantOf; },
    get licenseValid() { return licenseValid; },
    get codePepper() { return codePepper; },
    get accountPepper() { return accountPepper; },
    get sealKey() { return sealKey; },
    get mfaKeys() { return mfaKeys; },
    get phoneMacOf() { return phoneMacOf; },
    get smsAllowDryRun() { return smsAllowDryRun; },
    get smsOpts() { return smsOpts; },
    get firmSlugOf() { return firmSlugOf; },
    get newRecordId() { return newRecordId; },
    get sameHex() { return sameHex; },
    get codeIndex() { return codeIndex; },
    get redeemable() { return redeemable; },
    get claimOf() { return claimOf; },
    get issueCode() { return issueCode; },
    get redeemAllowed() { return redeemAllowed; },
    get claimTenant() { return claimTenant; },
    get keysOk() { return keysOk; },
    get issueLicense() { return issueLicense; },
    get viaRoute() { return viaRoute; },
    get ops() { return ops; },
    get DEVICE_REVERIFY_WINDOW_MS() { return DEVICE_REVERIFY_WINDOW_MS; },
    get credentialCutoff() { return credentialCutoff; },
    get readBody() { return readBody; },
    get parseJson() { return parseJson; },
    get sendRaw() { return sendRaw; },
    get issueGate() { return issueGate; },
    get auditCtx() { return auditCtx; },
    get send() { return send; },
    get authDevice() { return authDevice; },
    get accountGate() { return accountGate; },
    get teamClientBelow() { return teamClientBelow; },
    get teamVersionGate() { return teamVersionGate; },
    get requireService() { return requireService; },
    get personBlocked() { return personBlocked; },
    get memberActive() { return memberActive; },
    get rosterStatusOf() { return rosterStatusOf; },
    get effectiveRoleOf() { return effectiveRoleOf; },
    get requireDeviceMemberActive() { return requireDeviceMemberActive; },
    get requireRevoker() { return requireRevoker; },
    get requireAdmin() { return requireAdmin; },
    get sharePending() { return sharePending; },
    get accountJoinState() { return accountJoinState; },
    get voidAccountJoins() { return voidAccountJoins; },
    get upgradeLive() { return upgradeLive; },
    get adminCheck() { return adminCheck; },
    get signingBytesOf() { return signingBytesOf; },
    get directoryBody() { return directoryBody; },
    get gov() { return gov; },
    get firmBilling() { return firmBilling; },
    get revokeDeviceFully() { return revokeDeviceFully; },
    get auditHeadsBody() { return auditHeadsBody; },
    get nameOfUid() { return nameOfUid; },
    get confirmationView() { return confirmationView; },
    get governanceDeviceRoute() { return governanceDeviceRoute; },
    get feedBody() { return feedBody; },
    get sourceOf() { return sourceOf; },
    get authAllowed() { return authAllowed; },
    get smsIpNote() { return smsIpNote; },
    get smsFail() { return smsFail; },
    get smsBudget() { return smsBudget; },
    get smsProbeReject() { return smsProbeReject; },
    get dryRunReveals() { return dryRunReveals; },
    get smsPurposeUsable() { return smsPurposeUsable; },
    get loginUsable() { return loginUsable; },
    get PHONE_NOT_REGISTERED() { return PHONE_NOT_REGISTERED; },
    get logSms() { return logSms; },
    get issueSmsCode() { return issueSmsCode; },
    get consumeSmsCode() { return consumeSmsCode; },
    get registrationPolicy() { return registrationPolicy; },
    get assertPhonePolicy() { return assertPhonePolicy; },
    get uidOfAccount() { return uidOfAccount; },
    get primaryOf() { return primaryOf; },
    get workspacesOf() { return workspacesOf; },
    get samePerson() { return samePerson; },
    get emailOf() { return emailOf; },
    get phoneOfPerson() { return phoneOfPerson; },
    get viewOf() { return viewOf; },
    get personActive() { return personActive; },
    get personAids() { return personAids; },
    get workspaceOf() { return workspaceOf; },
    get workspaceItem() { return workspaceItem; },
    get guideOf() { return guideOf; },
    get workspaceFields() { return workspaceFields; },
    get personalDenom() { return personalDenom; },
    get orgOf() { return orgOf; },
    get deviceLimitOf() { return deviceLimitOf; },
    get AUTO_ENROLL_FRESH_MS() { return AUTO_ENROLL_FRESH_MS; },
    get ACCOUNT_DEVICE_CERT_DAYS() { return ACCOUNT_DEVICE_CERT_DAYS; },
    get accountCa() { return accountCa; },
    get deviceRecoveryCa() { return deviceRecoveryCa; },
    get personalOf() { return personalOf; },
    get autoPolicyOf() { return autoPolicyOf; },
    get autoEnrollReady() { return autoEnrollReady; },
    get personalAuto() { return personalAuto; },
    get certAnchorsOf() { return certAnchorsOf; },
    get nextDeviceId() { return nextDeviceId; },
    get storeFirmBundle() { return storeFirmBundle; },
    get noteLogin() { return noteLogin; },
    get enrollRisk() { return enrollRisk; },
    get liveNewDeviceRequests() { return liveNewDeviceRequests; },
    get newDeviceGate() { return newDeviceGate; },
    get accountDevices() { return accountDevices; },
    get liveSessionsOf() { return liveSessionsOf; },
    get sessionViewOf() { return sessionViewOf; },
    get deviceLastActive() { return deviceLastActive; },
    get bindSession() { return bindSession; },
    get signedInDevices() { return signedInDevices; },
    get registeredCapOf() { return registeredCapOf; },
    get deviceRoomOf() { return deviceRoomOf; },
    get enrollingAccounts() { return enrollingAccounts; },
    get signOutDevice() { return signOutDevice; },
    get deviceSummaries() { return deviceSummaries; },
    get suspendedDevices() { return suspendedDevices; },
    get addAlert() { return addAlert; },
    get newSession() { return newSession; },
    get sessionOf() { return sessionOf; },
    get revokeSessions() { return revokeSessions; },
    get onboardingOf() { return onboardingOf; },
    get memberMfaNeeded() { return memberMfaNeeded; },
    get mfaRestriction() { return mfaRestriction; },
    get memberRestriction() { return memberRestriction; },
    get denyRestricted() { return denyRestricted; },
    get gateFirmAdmin() { return gateFirmAdmin; },
    get authResult() { return authResult; },
    get enterWorkspace() { return enterWorkspace; },
    get pickWorkspace() { return pickWorkspace; },
    get reloginPhoneOf() { return reloginPhoneOf; },
    get tenantOfDevice() { return tenantOfDevice; },
    get phoneOfDevice() { return phoneOfDevice; },
    get optionalDevice() { return optionalDevice; },
    get newMemberSlug() { return newMemberSlug; },
    get newFirmTid() { return newFirmTid; },
    get issueAccountCode() { return issueAccountCode; },
    get rowOf() { return rowOf; },
    get checkAlerts() { return checkAlerts; },
    get routeAlertSent() { return routeAlertSent; },
    get checkRouteAlerts() { return checkRouteAlerts; },
    get researchNeed() { return researchNeed; },
    get needUnits() { return needUnits; },
    get ACCESS_RECENT() { return ACCESS_RECENT; },
    get ACCESS_NOTABLE() { return ACCESS_NOTABLE; },
    get accessRecent() { return accessRecent; },
    get accessNotable() { return accessNotable; },
    get intIn() { return intIn; },
    get issuerKind() { return issuerKind; },
    get cny() { return cny; },
    get tenantStatus() { return tenantStatus; },
    get researchOf() { return researchOf; },
    get prodbAllowedOf() { return prodbAllowedOf; },
    get officeOf() { return officeOf; },
    get researchView() { return researchView; },
    get tenantRow() { return tenantRow; },
    get trimTenantRow() { return trimTenantRow; },
    get trimTenantUsage() { return trimTenantUsage; },
    get isInternalTid() { return isInternalTid; },
    get minIso() { return minIso; },
    get minNum() { return minNum; },
    get memberKeysOfAccount() { return memberKeysOfAccount; },
    get memberDaysOfAccount() { return memberDaysOfAccount; },
    get sumCounts() { return sumCounts; },
    get countsOfKeys() { return countsOfKeys; },
    get eventsSinceOfAccount() { return eventsSinceOfAccount; },
    get taskDoneFirstOfAccount() { return taskDoneFirstOfAccount; },
    get deliveryFirstOfAccount() { return deliveryFirstOfAccount; },
    get desktopFirstOf() { return desktopFirstOf; },
    get actMemo() { return actMemo; },
    set actMemo(v) { actMemo = v; },
    get actSnap() { return actSnap; },
    get coverageOut() { return coverageOut; },
    get customerUsageOut() { return customerUsageOut; },
    get cohortPersons() { return cohortPersons; },
    get personUsageRow() { return personUsageRow; },
    get personUsageDetail() { return personUsageDetail; },
    get tenantActivity() { return tenantActivity; },
    get firmMemberUse() { return firmMemberUse; },
    get billRow() { return billRow; },
    get statementFile() { return statementFile; },
    get statementOf() { return statementOf; },
    get deviceRow() { return deviceRow; },
    get maskEmail() { return maskEmail; },
    get personRow() { return personRow; },
    get accountRow() { return accountRow; },
    get accountUsage() { return accountUsage; },
    get lastDays() { return lastDays; },
    get tenantUsage() { return tenantUsage; },
    get alertView() { return alertView; },
    get billingNote() { return billingNote; },
    get repriceNow() { return repriceNow; },
    get usageRowView() { return usageRowView; },
    get usageQuery() { return usageQuery; },
    get csv() { return csv; },
    get planView() { return planView; },
    get accountAudit() { return accountAudit; },
    get accountOf() { return accountOf; },
    get routeChangeView() { return routeChangeView; },
    get submitRouteChange() { return submitRouteChange; },
    get decideRouteChange() { return decideRouteChange; },
    get opsSpecRegistration() { return opsSpecRegistration; },
    get lastDaysBetween() { return lastDaysBetween; },
    get staffAccessQuiet() { return staffAccessQuiet; },
    get anySession() { return anySession; },
    get staffLogin() { return staffLogin; },
    get opsRoute() { return opsRoute; },
    get sendCsv() { return sendCsv; },
    get authErr() { return authErr; },
    get appendRejected() { return appendRejected; },
    get accountMark() { return accountMark; },
    get minVersionGate() { return minVersionGate; },
    get staffAuthRoute() { return staffAuthRoute; },
    get authRoute() { return authRoute; },
    get requireMemberOf() { return requireMemberOf; },
    get requireDeviceOf() { return requireDeviceOf; },
    get inviteStatusOf() { return inviteStatusOf; },
    get teamInviteView() { return teamInviteView; },
    get findTeamInvite() { return findTeamInvite; },
    get createTeamInvite() { return createTeamInvite; },
    get upgradeTeam() { return upgradeTeam; },
    get releaseSeat() { return releaseSeat; },
    get activationResetProblem() { return activationResetProblem; },
    get resetActivation() { return resetActivation; },
    get assignSeat() { return assignSeat; },
    get lastAdmin() { return lastAdmin; },
    get lastAdminAccount() { return lastAdminAccount; },
    get demoteBlocked() { return demoteBlocked; },
    get revokeInvitesBy() { return revokeInvitesBy; },
    get handoverOf() { return handoverOf; },
    get handoverGate() { return handoverGate; },
    get handoverAudit() { return handoverAudit; },
    get handoverWaivedEntry() { return handoverWaivedEntry; },
    get exitStudioTrial() { return exitStudioTrial; },
    get hasOtherWorkspace() { return hasOtherWorkspace; },
    get exitStudioEntry() { return exitStudioEntry; },
    get removeMember() { return removeMember; },
    get sendResetSmsTo() { return sendResetSmsTo; },
    get aggOut() { return aggOut; },
    get modelLabel() { return modelLabel; },
    get daysOf() { return daysOf; },
    get memberLabel() { return memberLabel; },
    get firmRecordView() { return firmRecordView; },
    get otherAdmins() { return otherAdmins; },
    get noteMfa() { return noteMfa; },
    get resetMemberMfa() { return resetMemberMfa; },
    get requireFreshReauth() { return requireFreshReauth; },
    get sendFile() { return sendFile; },
    get auditThenPersist() { return auditThenPersist; },
    get riskView() { return riskView; },
    get relayOpView() { return relayOpView; },
    get changeView() { return changeView; },
    get transferView() { return transferView; },
    get anonMatterOf() { return anonMatterOf; },
    get auditWho() { return auditWho; },
    get auditTarget() { return auditTarget; },
    get AUDIT_GROUPS() { return AUDIT_GROUPS; },
    get usageByMatter() { return usageByMatter; },
    get USAGE_KIND_TEXT() { return USAGE_KIND_TEXT; },
    get chainCapable() { return chainCapable; },
    get governanceFirmRoute() { return governanceFirmRoute; },
    get memberRoute() { return memberRoute; },
    get consumeBootstrapFile() { return consumeBootstrapFile; },
    get cpMetrics() { return cpMetrics; },
  };

  const now = o.now ?? Date.now;
  const maxPreRevoked = o.maxPreRevoked ?? MAX_PRE_REVOKED;
  const iso = (t = now()) => new Date(t).toISOString();
  const tenants = new Map<string, TenantRecord>();
  // ─── 第 44 批：账号、会话、一次性码、套餐目录、API 路由、告警（随状态快照落盘）；逐请求用量在独立的账本 ───
  const accounts = new Map<string, AccountRecord>();
  const accountByEmail = new Map<string, string>();
  /** 租户 + 成员编号 → 账号（账号与成员一一对应）。 */
  const accountByMember = new Map<string, string>();
  const sessions = new Map<string, SessionRecord>();
  const codes = new Map<string, OneTimeCode>();
  // 第 62 批：手机号（HMAC）→ 账号；短信通道设置；注册管理（验证码记录、发送记录、注册邀请码、操作记录）
  const accountByPhone = new Map<string, string>();
  let sms: SmsSettings = migrateSms(undefined);
  const reg = new RegistrationBook();
  /** 第 63 批：短信每日统计（与 nonce 同样不算进“状态有没有变”，随下一次写盘落盘；回滚不撤）。 */
  const smsStats = new SmsStatsBook();
  // 第 46 批：平台人员（与账号共用会话表、一次性码表；邮箱跨两表唯一）、客户端最低版本
  const staff = new Map<string, StaffRecord>();
  const staffByEmail = new Map<string, string>();
  const clientsDefault = { min_version: typeof o.clients?.min_version === "string" && SEMVER_RE.test(o.clients.min_version) ? o.clients.min_version : null };
  if (o.clients?.min_version != null && clientsDefault.min_version === null) throw new Error("clients.min_version 须为 x.y.z");
  let clients = { ...clientsDefault };
  // 第 74 批（SR3-P1-1）：团队工作空间的客户端最低版本（只读配置；不设 = 0.13.0，不能关掉——要放宽只能显式写更低的版本）
  if (o.clients?.team_min_version != null && !(typeof o.clients.team_min_version === "string" && SEMVER_RE.test(o.clients.team_min_version))) throw new Error("clients.team_min_version 须为 x.y.z");
  const teamMinVersion: string = typeof o.clients?.team_min_version === "string" ? o.clients.team_min_version : TEAM_MIN_CLIENT_VERSION_DEFAULT;
  const consoleMfa: ConsoleMfaPolicy = o.consoleMfa ?? "required";
  if (consoleMfa !== "required" && consoleMfa !== "off") throw new Error("consoleMfa 须为 required 或 off");
  const upstreamReview = o.upstreamReview ?? "required";
  if (upstreamReview !== "required" && upstreamReview !== "off") throw new Error("upstreamReview 须为 required 或 off");
  const records = new RecordsBook(o.recordsDir ?? null);
  /** V55 G1a：待复核与已了结的上游变更（最近 200 条）。 */
  let routeChanges: RouteChange[] = [];
  if (o.staffSourceAllowed !== undefined) console.warn("[control-plane] staffSourceAllowed 已废弃（第 53 批取消来源 IP 限制）：已忽略");
  if (o.opsGuard !== undefined) console.warn("[control-plane] opsGuard 已不用于控制面（第 46 批改为平台人员账号）：请改用 devStaff / bootstrapAdmin");
  const emailTaken = (e: string) => accountByEmail.has(e) || staffByEmail.has(e);
  const catalogDefault = catalogFromConfig(o.billing);
  let catalog: Catalog = withBuiltinPlans(structuredClone(catalogDefault));
  // 第 62 批：生产入口（给了 billing 段，与注册方式同一先例）新建的路由按上游型号、官方价起步——缺省目录是金额套餐，没有价目就全部 503
  const routingBootstrap = o.billing !== undefined && !o.routing?.bootstrap?.prices ? { ...(o.routing?.bootstrap ?? {}), pricing: "official" as const } : o.routing?.bootstrap;
  let routing: RoutingState = bootstrapRouting(now(), routingBootstrap);
  let alerts: AlertRecord[] = [];
  const book = o.usageBook ?? new UsageBook({ now });
  // 第 75 批（V49，A3 §3.2）：活跃索引——启动时按账本补齐（索引缺失或账本有更早的日子即全量重建）
  const activity = o.activityBook ?? new ActivityBook({ now });
  activity.ensureIndex(book);
  const startedAt = iso();
  const routingKeyId = o.routing?.key_id ?? null;
  /** 网关路由公钥（第 46 批：随 GET /v1/ops/routing 下发；指纹 = SPKI 的 SHA-256，4 位一组，供人工核对）。 */
  const routingKey = (() => {
    const spki = o.routing?.public_key_spki;
    if (!spki) return null;
    const hex = createHash("sha256").update(Buffer.from(spki, "base64")).digest("hex");
    return { kid: routingKeyId ?? hex.slice(0, 16), spki_b64: spki, fingerprint: hex.match(/.{4}/g)!.join(" ") };
  })();
  const memberKey = (tid: string, uid: string) => `${tid}\u0000${uid}`;
  const indexAccount = (a: AccountRecord) => {
    // 第 72 批（契约 §1）：邮箱、手机号的全局唯一索引只索引主账号（关联账号没有自己的邮箱与手机号）
    if (!a.person) {
      if (a.email) accountByEmail.set(a.email, a.aid);
      if (a.phone) accountByPhone.set(a.phone.mac, a.aid);
    }
    accountByMember.set(memberKey(a.tid, `usr_${a.tid.slice(4)}_${a.member_slug}`), a.aid);
  };
  const accountOfMember = (tid: string, uid: string): AccountRecord | undefined => {
    const aid = accountByMember.get(memberKey(tid, uid));
    return aid ? accounts.get(aid) : undefined;
  };
  /**
   * 旧席位编号的占用人（席位编号 → 成员）：电脑自己取席位令牌、中继凭据，或登记时自动分到席位（操作者就是占用人；运营 / 管理员代办的不算）。
   * 按这家客户的整条操作记录认（在内存里，按下标切）；编号从不复用，不会认成后来的人。
   */
  const seatHoldersOf = (t: TenantRecord): Map<string, string> => {
    const out = new Map<string, string>();
    for (const r of auditLog.list(t.tid, 0, auditLog.head(t.tid).seq)) {
      if (!r.target?.startsWith("seat_") || r.actor?.kind !== "device" || !(r.action === "seat_token.issue" || r.action === "relay_token.issue" || r.action === "seat.assign")) continue;
      const m = t.devices.get(r.actor.id)?.cert.memberId;
      if (m && !out.has(r.target)) out.set(r.target, m);
    }
    return out;
  };
  /**
   * 席位的可读名，客户操作记录与平台访问记录共用（控制台评分第二轮 P3-I：原来访问记录只查每人当前那条席位，再分配后旧编号退回原样）。
   * 在用写“某某的席位”；不在用标“（现已释放）”——是现在的状态，不是记录当时的（第二轮 P3-H）；认不出占用人或没有 account.read 只写泛称。
   */
  const seatLabel = (t: TenantRecord, sid: string, canAcc: boolean, holders: () => Map<string, string>): string => {
    const s0 = [...t.seatsByUser.values()].find((x) => x.sid === sid);
    const uid = s0?.uid ?? (canAcc ? holders().get(sid) : undefined);
    const nm = canAcc && uid ? accountOfMember(t.tid, uid)?.name : undefined;
    return `${nm ? `${nm}的席位` : "席位"}${!s0 || s0.revoked_at ? "（现已释放）" : ""}`;
  };
  const planFor = (t: TenantRecord): PlanSpec => planOf(catalog, t.plan);
  /** 额度上下文：当前套餐、席位、账号个人上限与用量账本（改套餐、改席位、改上限即对本期生效）。 */
  const ctxOf = (t: TenantRecord): QuotaCtx => {
    const plan = planFor(t);
    return {
      tid: t.tid,
      plan,
      seats: t.seats,
      allowance_override: typeof t.allowance_override === "number" ? t.allowance_override : null,
      book,
      t: now(),
      memberLimit: (uid) => {
        const a = accountOfMember(t.tid, uid);
        if (!a || a.quota_limit === null) return null;
        return plan.quota_unit === "cny" ? Math.round(a.quota_limit * 1_000_000) : Math.round(a.quota_limit);
      },
      ...(t.billing
        ? {
            contract: contractCtx(t, plan, now()) ?? null,
            contractAt: (at: number) => {
              const x = contractAtClose(t.billing, dayOf(at));
              return x ? contractCtx(t, plan, Math.min(at, Date.parse(`${x.day}T23:59:59+08:00`))) : null;
            },
            refunded: (period: string, uid?: string) => refundedIn(t.billing, plan.quota_unit, period, uid),
          }
        : {}),
    };
  };
  /** V55 D5：此刻的上游价格指数（按基准里记的型号查当前价目；那个型号已不在价目里 = null，不触发调整）。 */
  const priceIndexOf = (model: string | null): number | null => priceIndex(resolvePrice(currentPrices(routing), routing, defaultAlias(), model)?.rates.sale);
  const defaultAlias = (): string => (routing.models.find((m) => m.is_default) ?? routing.models.find((m) => m.alias === "legal/k3") ?? routing.models[0])?.alias ?? "legal/k3";
  const contractCtx = (t: TenantRecord, plan: PlanSpec, at: number): NonNullable<QuotaCtx["contract"]> | null => {
    const c = contractOn(t.billing, dayOf(at));
    return c ? { overage: c.overage, member_multiple: c.member_multiple, factor: upstreamFactor(c, plan.quota_unit, priceIndexOf(baseAt(c, at)?.model ?? null), at) } : null;
  };
  const qOf = (t: TenantRecord): { q: QuotaState; ctx: QuotaCtx } => {
    const ctx = ctxOf(t);
    ensurePeriod(t.quota, ctx);
    return { q: t.quota, ctx };
  };
  const nonces = new Map<string, number>();
  /**
   * 第 72 批（验收 Q-1）：真实活动（只在内存，不进状态比对——不为它整份写盘）：会话最近一次核对、设备最近一次签名请求。
   * 随下一次正常落盘（状态有变，或 30 秒的 nonce 周期写入）一并写出、启动时读回。电脑“最近使用”= 会话核对 / 设备签名请求 / 网关计量三者最近者。
   */
  const sessionSeen = new Map<string, number>();
  const deviceSeen = new Map<string, number>();
  const auditLog = o.auditLog ?? createAuditLog();
  /** 写一条审计；写不进去即整个操作失败（调用方回滚）。 */
  const audit = (e: AuditEntry): void => {
    try {
      auditLog.append(e, iso());
    } catch {
      throw new CpError(500, "audit_unavailable", "审计流水写入失败，本次操作未生效");
    }
  };
  let feedVersion = 1;
  // 持久化（试点形态）：启动时读回；每个响应发出之前、每个运维操作之后，状态有变化即写盘（state-store.ts）。
  // “没写成就等于没发生”（复核 B4-R01）：写盘失败或请求出错时，内存状态回到上次写成的样子；请求得到 500，进程不退出。
  // 防重放 nonce 单独处理（复核 B4-R14）：只有 nonce 变了不触发整份重写（否则每个只读请求都要重写并 fsync），
  // 随下一次状态写入或每 30 秒的定时写入一并落盘；崩溃后丢失的至多是最近一个周期的 nonce，且只能在请求时间窗内重放
  let lastSaved: string | null = null;
  /** 第 72 批：读回时就地定型（kind、路由纪元）改了状态——启动即写盘。 */
  let migratedOnLoad = false;
  let lastSavedState: string | null = null;
  let noncesDirty = false;
  const stateOnly = (): string =>
    JSON.stringify({
      v: 1,
      feedVersion,
      tenants: [...tenants.values()].map((t) => ({ ...t, devices: [...t.devices], preRevoked: [...t.preRevoked], seatsByUser: [...t.seatsByUser], connectors: [...t.connectors], drafts: [...t.drafts], anon: [...t.anon], activations: [...t.activations], joinRequests: [...t.joinRequests], team_invites: [...(t.team_invites ?? new Map())] })),
      accounts: [...accounts.values()],
      sessions: [...sessions.values()],
      codes: [...codes.values()],
      catalog,
      routing,
      route_changes: routeChanges,
      alerts,
      // 第 53 批（D-218）起人员没有两步验证；落盘仍带一个空的旧字段（不含任何密钥）：rollback.sh 只回滚代码到第 52 批及以前时，
      // 旧版读 st.mfa.totp 不会崩（旧版按它自己的 staff_mfa 策略处理）。读回时丢弃（applySnapshot）。V55 起的第二因素在 second_factor，不用这个旧字段。
      staff: [...staff.values()].map((x) => ({ ...x, mfa: { totp: null, pending: null, recovery: [] } })),
      clients,
      sms,
      registration: reg.dump(),
    });
  const snapshot = (state = stateOnly()): string => {
    // 会话已清掉的活动记录一并清掉
    for (const sid of sessionSeen.keys()) if (!sessions.has(sid)) sessionSeen.delete(sid);
    return JSON.stringify({ ...(JSON.parse(state) as object), nonces: [...nonces], sms_stats: smsStats.dump(), activity: { sessions: [...sessionSeen], devices: [...deviceSeen] } });
  };
  /** 由快照重建内存状态（启动读回与失败回滚共用）；null = 空状态。 */
  const applySnapshot = (raw: string | null, withNonces: boolean): void => {
    migratedOnLoad = false;
    tenants.clear();
    accounts.clear();
    accountByEmail.clear();
    accountByMember.clear();
    sessions.clear();
    codes.clear();
    staff.clear();
    staffByEmail.clear();
    accountByPhone.clear();
    sms = migrateSms(undefined);
    reg.clear();
    clients = { ...clientsDefault };
    // 第 74 批（D-329）：内置“无 AI 额度”套餐随目录保存（新建与读回都补上；读回的目录里已有则原样）
    catalog = withBuiltinPlans(structuredClone(catalogDefault));
    routing = bootstrapRouting(now(), routingBootstrap);
    alerts = [];
    routeChanges = [];
    feedVersion = 1;
    if (withNonces) nonces.clear();
    if (raw === null) return;
    const st = JSON.parse(raw) as { v: number; feedVersion: number; nonces?: [string, number][]; tenants: any[]; accounts?: AccountRecord[]; sessions?: SessionRecord[]; codes?: OneTimeCode[]; catalog?: Catalog; routing?: RoutingState; alerts?: AlertRecord[]; staff?: StaffRecord[]; clients?: { min_version: string | null }; sms?: unknown; registration?: unknown; sms_stats?: unknown };
    // 第 63 批：短信每日统计只在启动读回时载入（失败回滚不撤：与 nonce 同样处理）
    if (withNonces) smsStats.load(st.sms_stats);
    // 第 62 批之前的状态没有短信设置与注册管理：短信关闭、没有注册邀请码（注册设置里的 phone_required 读回为 false）
    sms = migrateSms(st.sms);
    reg.load(st.registration);
    // 第 44 批之前的状态没有这些：套餐从配置导入、路由按配置初始化、账号为空
    catalog = withBuiltinPlans(migrateCatalog(st.catalog, structuredClone(catalogDefault)));
    routing = migrateRouting(st.routing, now(), routingBootstrap);
    // 第 72 批（D-299 第 6 条）：之前的路由状态没有纪元——迁移时生成一次，启动即写盘（否则失败回滚会再生成一个不同的纪元）
    if ((st.routing as { epoch?: unknown } | undefined)?.epoch !== routing.epoch) migratedOnLoad = true;
    alerts = Array.isArray(st.alerts) ? st.alerts : [];
    const rc = (st as { route_changes?: unknown }).route_changes;
    routeChanges = Array.isArray(rc) ? (rc as RouteChange[]) : [];
    for (const a of st.accounts ?? []) {
      // 第 72 批（安全审查 P2-1）：1.7.0 之前停用的账号没有 disabled_by——一律按平台停用处理（宁严勿宽：团队侧不能启用），即时写盘
      if (a.status === "disabled" && a.disabled_by !== "platform" && a.disabled_by !== "team") {
        a.disabled_by = "platform";
        migratedOnLoad = true;
      }
      accounts.set(a.aid, a);
      indexAccount(a);
    }
    // 第 53 批（D-218）之前的会话可能带 restricted（“先绑定两步验证”的受限会话）：两步验证已取消，读回即去掉
    for (const x of st.sessions ?? []) {
      delete (x as { restricted?: unknown }).restricted;
      sessions.set(x.sid, x);
    }
    // 第 46 批之前的状态没有人员与客户端版本：人员为空（由引导建首个系统管理员）、最低版本取配置
    // 第 53 批之前的人员记录带 mfa（TOTP 密钥与恢复码摘要）：两步验证已取消，读回即丢弃，下次落盘不再保存
    for (const x of st.staff ?? []) {
      delete (x as { mfa?: unknown }).mfa;
      staff.set(x.aid, x);
      staffByEmail.set(x.email, x.aid);
    }
    if (st.clients && (st.clients.min_version === null || (typeof st.clients.min_version === "string" && SEMVER_RE.test(st.clients.min_version)))) clients = { min_version: st.clients.min_version };
    for (const c of st.codes ?? []) codes.set(c.id, c);
    if (st.v !== 1) throw new Error(`控制面状态版本不认识：${st.v}`);
    feedVersion = st.feedVersion;
    if (withNonces) for (const [k, exp] of st.nonces ?? []) nonces.set(k, exp);
    // 第 72 批（验收 Q-1）：真实活动只在启动读回时载入（失败回滚不撤：与 nonce 同样处理）
    if (withNonces) {
      sessionSeen.clear();
      deviceSeen.clear();
      const act = (st as { activity?: { sessions?: unknown; devices?: unknown } }).activity;
      for (const [k, v] of Array.isArray(act?.sessions) ? (act!.sessions as [string, number][]) : []) if (typeof k === "string" && typeof v === "number") sessionSeen.set(k, v);
      for (const [k, v] of Array.isArray(act?.devices) ? (act!.devices as [string, number][]) : []) if (typeof k === "string" && typeof v === "number") deviceSeen.set(k, v);
    }
    for (const t of st.tenants) {
      // 第 9 批之前保存的状态没有额度字段：按空池读回（运营须重新注入点数）
      // 第 13 批之前保存的状态没有开通码与入组申请：按空读回（这些租户不要求开通码，行为与之前相同）
      tenants.set(t.tid, {
        ...t,
        devices: new Map(t.devices),
        preRevoked: new Map(t.preRevoked),
        seatsByUser: new Map(t.seatsByUser),
        connectors: new Map(t.connectors),
        drafts: new Map(t.drafts),
        anon: new Map(t.anon),
        activations: new Map(t.activations ?? []),
        joinRequests: new Map(t.joinRequests ?? []),
        // 第 72 批：团队邀请（之前的状态没有）
        team_invites: new Map(t.team_invites ?? []),
        // 第 40 批的“内部单位”账本：本期已用冻结为比例，新账本从此计（quota.ts migrateQuota，主文 §4.6）
        quota: migrateQuota(t.quota, planOf(catalog, typeof t.plan === "string" ? t.plan : catalog.default_plan), now()),
        plan: typeof t.plan === "string" ? t.plan : catalog.default_plan,
        // 第 44 批之前开通的律所不要求账号登录（运营可在控制台打开）；Kimi 账号绑定（第 40 批）已撤下，读回时丢弃
        accounts_required: t.accounts_required === true,
        kimiAccounts: undefined,
        kimi_required: undefined,
      });
    }
    // 第 66 批（V40，D-292）存量迁移：之前的状态没有 personal——自助注册、只有 1 个账号且是管理员、没有别的成员设备、没有未撤的成员邀请
    // 判为个人租户，其余（运营开通、多人、发过邀请）一律 false。律所公钥包没有的，从已批准的入组申请回填（批准时留过一份）；
    // 仍没有的，等创始电脑下次登记（/v1/devices/register 带 firm_bundle）补上——补上之前个人账号新电脑照旧走批准
    for (const t of tenants.values()) {
      if (typeof t.personal !== "boolean") t.personal = t.created_via === "self" && personalShape(t);
      // 第 72 批（D-305）：kind 按现有 personal（personalOf 口径）定型一次，之后只由显式动作改变；personal 布尔随之成为只读兼容字段
      if (t.kind !== "personal" && t.kind !== "team") {
        t.kind = t.personal === true && personalShape(t) ? "personal" : "team";
        // 安全审查 P1-1：存量团队（第 72 批之前一律“新电脑要管理员批准”）显式保持 approve——由管理员自己改成 auto；1.7.0 起新开通 / 新升级的团队缺省 auto
        if (t.kind === "team" && t.member_device_policy !== "auto" && t.member_device_policy !== "approve") t.member_device_policy = "approve";
        migratedOnLoad = true;
      }
      t.personal = t.kind === "personal";
      if (!t.firm_bundle) t.firm_bundle = [...t.joinRequests.values()].find((x) => x.status === "approved" && x.firm_bundle)?.firm_bundle ?? null;
    }
    // 第 74 批（v1.9.0，D-329）存量回填：主账号（人）上没有 trial_granted_at 的（1.9.0 之前、或只回滚代码到 1.8.0 期间建的）按名下租户判断一次（口径见 trialEvidenceAt），
    // 即时写盘。之后只由自助注册、平台邀请码注册、离所工作室带试用三处写入
    const linked = new Map<string, AccountRecord[]>();
    for (const a of accounts.values()) if (a.person) linked.set(a.person, [...(linked.get(a.person) ?? []), a]);
    for (const a of accounts.values()) {
      if (a.person || a.trial_granted_at !== undefined) continue;
      a.trial_granted_at = trialEvidenceAt(a, linked.get(a.aid) ?? []);
      migratedOnLoad = true;
    }
  };
  /**
   * 第 74 批（D-329）：这个人领没领过试用的回填口径（只用于主账号上还没有 trial_granted_at 的存量）——
   * 他的成员身份（主账号 pr 与指向它的关联账号）里开出了自己那个租户的：账号 created_via = self（自助注册 / 凭平台注册邀请码注册：当时一律按试用口径开，
   * 之后转正、改套餐都不改变“领过”）；或 created_via = team_exit（离所工作室）且该租户的套餐不是内置“无 AI 额度”（1.9.0 修复之前开的离所工作室一律带试用）。
   * 凭团队邀请加入别人的团队（哪怕那个团队是试用套餐）、凭开通码 / 成员邀请码注册、运营代建，都不算他领过——与此后的规则一致（D-329 只在三处记）。
   * 返回最早的那个成员身份的建立时刻；都没有为 null（= 没领过）。
   */
  function trialEvidenceAt(pr: AccountRecord, links: readonly AccountRecord[]): string | null {
    return (
      [pr, ...links]
        .filter((x) => x.created_via === "self" || (x.created_via === "team_exit" && tenants.get(x.tid)?.plan !== NO_AI_PLAN_ID))
        .map((x) => x.created_at)
        .sort()[0] ?? null
    );
  }
  /** 第 72 批（D-305）：工作空间类型（显式字段；只有极少数进程内新建、还没定型的按 personal 布尔）。 */
  function kindOf(t: TenantRecord): "personal" | "team" {
    return t.kind ?? (t.personal === true ? "personal" : "team");
  }
  /** 第 72 批（D-304）：成员新电脑策略（个人空间恒为 auto；团队缺省 auto）。 */
  function policyOf(t: TenantRecord): "auto" | "approve" {
    return kindOf(t) === "personal" ? "auto" : (t.member_device_policy ?? "auto");
  }
  /** 第 66 批：租户眼下是不是“个人”的形状：只有 1 个账号且是管理员、没有别的成员的设备、没有未撤的成员邀请（账号自己的认领不算）。 */
  function personalShape(t: TenantRecord): boolean {
    const mine = [...accounts.values()].filter((a) => a.tid === t.tid);
    if (mine.length !== 1 || mine[0]!.role !== "admin") return false;
    const uid = `usr_${t.tid.slice(4)}_${mine[0]!.member_slug}`;
    if ([...t.devices.values()].some((d) => d.cert.role !== "node" && d.cert.memberId !== uid)) return false;
    return ![...t.activations.values()].some((r) => r.kind === "member" && !r.via_account && r.status !== "revoked");
  }
  /**
   * 第 62 批读回迁移（额度改按金额；价目改按上游型号）：只对第 62 批之前写下的状态做一次（catalog.migrations.b62_billing 缺省），幂等，原值留存可还原。
   * ① 价目：按别名的当前版本 → 按上游型号的新版本（官方价作成本缺省；原别名售价落到目标型号上，与 成本 × 1.0 一致的不另设覆盖）；
   * ② 套餐：tokens 额度 × 4.2 元/百万 token → 金额额度（B62_CNY_PER_MTOK）；律所的自定额度、账号的个人上限同一系数；
   * ③ 本期已用：账本里价目生效前（未定价）的行没有金额——按同一系数折成“迁移前已用”（legacy.used_units，按成员另记），不改写账本；
   *    已定价的行按它们的售价计入（照常）；在途租约（tokens 单位）一律收回，网关下次按金额重领。
   * 先让各律所按旧（tokens）套餐跨期，再换单位：历史期的比例按旧口径记下。
   */
  const runB62Migration = (): B62MigrationRecord | null => {
    if (catalog.migrations?.b62_billing) return null;
    const t = now();
    const k = B62_CNY_PER_MTOK;
    const rec: B62MigrationRecord = { status: "applied", at: iso(t), coefficient_cny_per_mtok: k, price_version_from: currentPrices(routing).version, price_version_to: null, plans: [], tenants: [], accounts: [] };
    const pm = migratePricingToModels(routing, t);
    rec.price_version_to = currentPrices(routing).version;
    const tokenPlans = new Set(catalog.plans.filter((p) => p.quota_unit === "tokens").map((p) => p.id));
    // 跨期按旧口径；记下旧口径下的迁移前已用（第 44 批冻结的比例）
    const before = new Map<string, { legacyTokens: number }>();
    for (const tr of tenants.values()) {
      if (!tokenPlans.has(planFor(tr).id)) continue;
      const { q, ctx } = qOf(tr);
      const tot = totalsOf(q, ctx).total;
      before.set(tr.tid, { legacyTokens: q.legacy && q.legacy.period_key === q.period_key ? (typeof q.legacy.used_units === "number" ? q.legacy.used_units : Math.round(q.legacy.used_ratio * tot)) : 0 });
    }
    for (const p of catalog.plans) {
      if (p.quota_unit !== "tokens") continue;
      // 第 74 批（D-329）：内置“无 AI 额度”只换单位、额度仍为 0（不按 0.01 元下限折算，不记入迁移原值）
      if (isBuiltinPlan(p.id)) {
        p.quota_unit = "cny";
        continue;
      }
      rec.plans!.push({ id: p.id, quota_unit: p.quota_unit, seat_quota: p.seat_quota, note: p.note });
      const wan = p.seat_quota >= 10_000 ? `${Math.round(p.seat_quota / 1_000) / 10} 万` : String(p.seat_quota);
      p.quota_unit = "cny";
      p.seat_quota = Math.max(0.01, tokensToCny(p.seat_quota, k));
      p.note = `原每席位 ${wan} token，按 ${k} 元/百万 token 折算`.slice(0, 60);
    }
    for (const tr of tenants.values()) {
      const b0 = before.get(tr.tid);
      if (!b0) continue;
      const q = tr.quota;
      const legacyBefore = q.legacy ? structuredClone(q.legacy) : null;
      // 价目生效前的行（有 usage、没有售价）：按系数折成金额，记作迁移前已用；第 44 批冻结的旧单位已用同样折算
      const rows = book.scan(q.period_from, q.period_to, (r) => r.tid === tr.tid && r.usage !== null && r.value_micro === null);
      const members: Record<string, number> = {};
      let tokens = b0.legacyTokens;
      for (const r of rows) {
        const n = r.usage!.input + r.usage!.output;
        tokens += n;
        if (r.uid) members[r.uid] = (members[r.uid] ?? 0) + n;
      }
      const override = typeof tr.allowance_override === "number" ? tr.allowance_override : null;
      if (override !== null) tr.allowance_override = tokensToMicro(override, k);
      const revoked = revokeLeases(q, t);
      q.last_denied = null;
      const usedUnits = tokensToMicro(tokens, k);
      if (usedUnits > 0) {
        const ctx = ctxOf(tr);
        const total = totalsOf(q, ctx).total;
        q.legacy = { period_key: q.period_key, used_ratio: total > 0 ? Math.min(1, Math.round((usedUnits / total) * 10_000) / 10_000) : 0, used_units: usedUnits, members: Object.fromEntries(Object.entries(members).map(([u, n]) => [u, tokensToMicro(n, k)])), source: "b62" };
      }
      rec.tenants!.push({ tid: tr.tid, plan: tr.plan, allowance_override: override, legacy_before: legacyBefore, revoked_leases: revoked, legacy_used_units: usedUnits });
    }
    for (const a of accounts.values()) {
      if (!before.has(a.tid) || typeof a.quota_limit !== "number") continue;
      rec.accounts!.push({ aid: a.aid, tid: a.tid, quota_limit: a.quota_limit });
      a.quota_limit = Math.max(0.01, tokensToCny(a.quota_limit, k));
    }
    catalog.migrations = { ...(catalog.migrations ?? {}), b62_billing: rec };
    console.warn(`[control-plane] 第 62 批迁移：价目 ${pm ? `第 ${pm.from} 版（按别名）→ 第 ${pm.to} 版（按上游型号）` : "已按上游型号"}；${rec.plans!.length} 个 tokens 套餐、${rec.tenants!.length} 家律所、${rec.accounts!.length} 个个人上限按 ${k} 元/百万 token 改为金额额度`);
    return rec;
  };
  /**
   * 还原第 62 批迁移（POST /v1/ops/billing/migrations/b62/revert）：套餐、律所自定额度、个人上限回到 tokens 原值，迁移前已用回到迁移前的样子，
   * 在途租约收回；**只还原仍是迁移值的项**（迁移后运营又改过的不动，列在 skipped）。价目不还原（按型号的版本对 tokens 套餐不影响额度；旧版代码读派生的按别名格式）。
   * 还原后标 reverted，读回不再自动迁移。
   */
  const revertB62Migration = (by: string | null) => {
    const rec = catalog.migrations?.b62_billing;
    if (!rec || rec.status !== "applied") throw new CpError(409, "migration_not_applied", "没有可还原的第 62 批迁移（未迁移、新建的状态或已还原）");
    const k = rec.coefficient_cny_per_mtok ?? B62_CNY_PER_MTOK;
    const skipped: string[] = [];
    const restoredPlans: string[] = [];
    // 先按现在的（金额）套餐跨期
    for (const x of rec.tenants ?? []) if (tenants.has(x.tid)) qOf(tenants.get(x.tid)!);
    for (const x of rec.plans ?? []) {
      const p = catalog.plans.find((y) => y.id === x.id);
      if (!p || p.quota_unit !== "cny" || p.seat_quota !== Math.max(0.01, tokensToCny(x.seat_quota, k))) {
        skipped.push(`plan:${x.id}`);
        continue;
      }
      p.quota_unit = x.quota_unit;
      p.seat_quota = x.seat_quota;
      p.note = x.note;
      restoredPlans.push(x.id);
    }
    for (const x of rec.tenants ?? []) {
      const tr = tenants.get(x.tid);
      if (!tr) continue;
      if (x.allowance_override !== null) {
        if (tr.allowance_override === tokensToMicro(x.allowance_override, k)) tr.allowance_override = x.allowance_override;
        else skipped.push(`tenant:${x.tid}:allowance`);
      }
      const q = tr.quota;
      if (q.legacy?.source === "b62" || (q.legacy === null && x.legacy_before === null)) q.legacy = (x.legacy_before as QuotaState["legacy"]) ?? null;
      revokeLeases(q, now());
      q.last_denied = null;
    }
    for (const x of rec.accounts ?? []) {
      const a = accounts.get(x.aid);
      if (!a || x.quota_limit === null) continue;
      if (a.quota_limit === Math.max(0.01, tokensToCny(x.quota_limit, k))) a.quota_limit = x.quota_limit;
      else skipped.push(`account:${x.aid}`);
    }
    rec.status = "reverted";
    rec.reverted_at = iso();
    rec.reverted_by = by;
    feedVersion += 1;
    return { restored_plans: restoredPlans, skipped, migration: rec };
  };
  /**
   * 第 74 批 FX10（M5）：1.9.0 启动迁移——套餐说明换新口径。线上已存的目录不随代码缺省变（migrateCatalog 原样采用），这里只把**仍逐字等于旧版代码缺省原文、
   * 且额度仍是缺省额度**的档换成现行缺省说明（判定见 billing.ts planNoteUpdates）；运营改过的不动。只做一次（catalog.migrations.b74_plan_notes 在即不做）。
   * 审计：每换一档先记平台访问审计“已请求”（action billing.plan_note_migrate、operator system、目标 = 套餐代码），记不进去这次不迁（下次启动再试）；
   * 写盘后补记 ok。原文留在迁移记录里（GET /v1/ops/billing/migrations），可照抄回控制台还原。
   * 只回滚代码到 1.8.0：1.8.0 的 migrateCatalog 原样采用目录，新说明只是 ≤ 60 字的字符串，迁移记录是 1.8.0 不读的键（它只看 b62_billing）——读回不报错，
   * 再升级回 1.9.0 时记录在、不重做。
   */
  const runB74PlanNotes = (): PlanNotesMigrationRecord | null => {
    if (catalog.migrations?.b74_plan_notes) return null;
    const ups = planNoteUpdates(catalog);
    const at = iso();
    try {
      for (const u of ups) o.opsAccessLog?.({ at, action: "billing.plan_note_migrate", operator: "system", op_key: "startup", roster_version: 0, tid: null, target: u.id, result: "requested" });
    } catch {
      console.warn("[control-plane] 第 74 批套餐说明迁移：平台访问审计写不进去，这次不迁（下次启动再试）");
      return null;
    }
    for (const u of ups) catalog.plans.find((x) => x.id === u.id)!.note = u.to;
    const rec: PlanNotesMigrationRecord = { status: "applied", at, plans: ups };
    catalog.migrations = { ...(catalog.migrations ?? {}), b74_plan_notes: rec };
    if (ups.length) console.warn(`[control-plane] 第 74 批套餐说明迁移：${ups.map((u) => u.id).join("、")} 的说明仍是旧版代码缺省原文，已换成新口径；其余档未动（运营改过的需手工核对）`);
    return rec;
  };
  /**
   * 第 78 批：试用套餐去掉代码缺省的 5 小时频率窗口（见 billing.ts LEGACY_TRIAL_BURST）。与第 74 批同一做法：只做一次、先记平台访问审计再改、
   * 原窗口留在迁移记录里（可照抄回控制台还原）；运营改过窗口的不动。只回滚代码时旧版照样读这份目录（burst 为 null 是旧版本来就认的值）。
   */
  const runB78TrialBurst = (): TrialBurstMigrationRecord | null => {
    if (catalog.migrations?.b78_trial_burst) return null;
    const ups = trialBurstUpdates(catalog);
    const at = iso();
    try {
      for (const u of ups) o.opsAccessLog?.({ at, action: "billing.trial_burst_migrate", operator: "system", op_key: "startup", roster_version: 0, tid: null, target: u.id, result: "requested" });
    } catch {
      console.warn("[control-plane] 第 78 批试用频率窗口迁移：平台访问审计写不进去，这次不迁（下次启动再试）");
      return null;
    }
    for (const u of ups) catalog.plans.find((x) => x.id === u.id)!.burst = null;
    const rec: TrialBurstMigrationRecord = { status: "applied", at, plans: ups };
    catalog.migrations = { ...(catalog.migrations ?? {}), b78_trial_burst: rec };
    if (ups.length) console.warn(`[control-plane] 第 78 批：试用套餐 ${ups.map((u) => u.id).join("、")} 去掉了 5 小时频率窗口（代码缺省值）；运营改过的未动`);
    return rec;
  };
  if (o.stateStore) {
    const raw = o.stateStore.load();
    if (raw !== null) {
      applySnapshot(raw, true);
      lastSaved = raw;
      lastSavedState = stateOnly();
      // 第 62 批读回迁移：迁完立即写盘（写不进去即启动失败——不能带着“内存已迁、盘上未迁”的状态运行：出错回滚会回到未迁的样子）
      if (runB62Migration()) {
        const json = snapshot();
        o.stateStore.save(json);
        lastSaved = json;
        lastSavedState = stateOnly();
      }
      // 第 74 批 FX10（M5）：套餐说明换新口径（在第 62 批迁移之后：第 62 批生成的说明同样认作代码缺省），迁完即写盘（写不进去即启动失败），写成后补记审计 ok
      const notes = runB74PlanNotes();
      if (notes) {
        const json = snapshot();
        o.stateStore.save(json);
        lastSaved = json;
        lastSavedState = stateOnly();
        for (const u of notes.plans) {
          try {
            o.opsAccessLog?.({ at: iso(), action: "billing.plan_note_migrate", operator: "system", op_key: "startup", roster_version: 0, tid: null, target: u.id, result: "ok" });
          } catch {
            // 结果补记不进去：“已请求”一条已在，迁移记录在状态里
          }
        }
      }
      // 第 78 批：试用套餐去掉缺省的 5 小时频率窗口，迁完即写盘，写成后补记审计 ok
      const burst = runB78TrialBurst();
      if (burst) {
        const json = snapshot();
        o.stateStore.save(json);
        lastSaved = json;
        lastSavedState = stateOnly();
        for (const u of burst.plans) {
          try {
            o.opsAccessLog?.({ at: iso(), action: "billing.trial_burst_migrate", operator: "system", op_key: "startup", roster_version: 0, tid: null, target: u.id, result: "ok" });
          } catch {
            // 结果补记不进去：“已请求”一条已在，迁移记录在状态里
          }
        }
      }
      // 第 72 批：kind 定型、路由纪元同样迁完即写盘（写不进去即启动失败）
      if (migratedOnLoad) {
        const json = snapshot();
        o.stateStore.save(json);
        lastSaved = json;
        lastSavedState = stateOnly();
        migratedOnLoad = false;
      }
    }
  }
  /** 第 74 批（D-313）：离开名单按账号现状核对（定义在下面 syncDepartedAll；构造完成前为 null）。 */
  let departedSync: (() => void) | null = null;
  /** 状态有变化（或 force 且 nonce 有变化）即写盘；失败则回滚到上次写成的状态并抛 500。 */
  const persistNow = (force = false): void => {
    // 第 74 批（D-313）：每次落盘前按账号现状核对离开名单（移出、退出、停用、启用，以及平台直接改账号状态），有变化即目录与订阅版本 +1，与这次的改动一起写盘
    departedSync?.();
    if (!o.stateStore) return;
    const state = stateOnly();
    if (state === lastSavedState && !(force && (noncesDirty || smsStats.dirty))) return;
    const json = snapshot(state);
    try {
      o.stateStore.save(json);
    } catch {
      rollback();
      throw new CpError(500, "state_persist_failed", "控制面状态写盘失败，本次操作未生效");
    }
    lastSaved = json;
    lastSavedState = state;
    noncesDirty = false;
    smsStats.dirty = false;
  };
  /** 回到上次写成的状态（nonce 保留：已见过的仍视为见过，回滚不能打开重放）。 */
  const rollback = (): void => {
    if (!o.stateStore) return;
    if (stateOnly() !== lastSavedState) applySnapshot(lastSaved, false);
  };
  const txStore = new AsyncLocalStorage<Tx>();
  let txTail: Promise<void> = Promise.resolve();
  const txAcquire = async (): Promise<() => void> => {
    let open!: () => void;
    const mine = new Promise<void>((r) => (open = r));
    const prev = txTail;
    txTail = mine;
    await prev;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      open();
    };
  };
  /**
   * 定时任务排进同一把锁（不打断正在等签名服务的请求）。
   * 第 76 批（R4-06）：任务改了状态就在放锁前写盘——否则之后任何一个出错请求的回滚（回到上次写成的状态）会把它撤掉
   * （启动时加的“缺账号设备签发钥”严重告警、会话到期推进的订阅版本都曾这样丢失）。写盘失败照常回滚，下个周期再来。
   */
  const whenIdle = (fn: () => void): void => {
    void txAcquire().then((rel) => {
      try {
        fn();
        persistNow();
      } catch {
        // 各定时任务自己处理失败（下个周期再试）；写盘失败 persistNow 已回滚
      } finally {
        rel();
      }
    });
  };
  /** 等外部服务（短信平台、邮件）：本请求的改动已写盘时让出锁，等完再排队取回；还有没写盘的改动就持锁等（宁可慢，不让别人的回滚撤掉它）。 */
  const outsideLock = async <T>(p: Promise<T>): Promise<T> => {
    const tx = txStore.getStore();
    if (!tx?.release || (o.stateStore && stateOnly() !== lastSavedState)) return p;
    tx.release();
    tx.release = null;
    try {
      return await p;
    } finally {
      tx.release = await txAcquire();
    }
  };
  const nonceFlush = o.stateStore
    ? setInterval(() => {
        whenIdle(() => {
          try {
            persistNow(true);
          } catch {
            // 下个周期再试
          }
        });
      }, 30_000)
    : null;
  nonceFlush?.unref();
  const onboardingSweep = setInterval(() => {
    whenIdle(() => {
      try {
        ops.sweepOnboarding();
      } catch {
        // 下个周期再试（写盘失败已回滚）
      }
    });
  }, 3600_000);
  onboardingSweep.unref();
  // 席位令牌签发 96 小时（复核 S6-A01）：客户端剩余不足 73 小时即续期，任何时刻控制面停机后都还有 ≥ 72 小时可用（第 02 篇 §10、§13 第 10 条）
  const seatTtl = Math.max(MIN_SEAT_TTL_SECONDS, o.seatTtlSeconds ?? SEAT_TTL_DEFAULT_SECONDS);
  /** 额度租约的服务内部指标（v9.3 A-9 余项）：发放、受限（月度上限 / 池余额）、拒发原因、回报次数。 */
  const quotaCounts: Record<string, number> = {};
  const quotaCount = (k: string) => (quotaCounts[k] = (quotaCounts[k] ?? 0) + 1);
  const signer: CpSigner = o.signer ?? (o.keys ? localSigner(o.keys) : (null as never));
  if (!signer) throw new Error("控制面须给出签名者（signer）或进程内密钥（keys）");
  /**
   * 第 76 批（R4-01）：签名服务调用。
   * ① 本请求没有没写盘的改动时在锁外等（outsideLock）——只读应答的封签（同步、订阅、策略文件）不再让全站排在一次远端往返后面；
   *    有没写盘的改动时照旧持锁等（D-350：不让别的请求的回滚撤掉它）。
   * ② 熔断：连续 3 次签名服务不可用（超时 / 连不上）后 15 秒内直接回 503 signer_unavailable，不再一个个等满超时、占着锁排队。
   */
  let signerFails = 0;
  let signerOpenUntil = 0;
  const signerCall = async <T>(f: () => Promise<T>): Promise<T> => {
    if (now() < signerOpenUntil) throw new SignerUnavailableError("circuit_open");
    try {
      const r = await outsideLock(f());
      signerFails = 0;
      return r;
    } catch (e) {
      if (e instanceof SignerUnavailableError && ++signerFails >= 3) {
        signerOpenUntil = now() + 15_000;
        signerFails = 0;
      }
      throw e;
    }
  };
  const seal = <T>(kind: EnvelopeKind, body: T): Promise<CpEnvelope<T>> => signerCall(() => signer.sealEnvelope(kind, body, now()));
  /** 席位令牌与各服务专用凭据：签发时刻与回复里的到期时刻由同一时刻推出（云端持久化与 KMS 设计 v1 F-3）。 */
  const seatToken = async (t: TenantRecord, dev: DeviceRecord, sid: string, ttlSeconds: number, aud?: SeatAudience) => {
    const at = Math.max(now(), (dev.min_credential_iat ?? 0) * 1000);
    const token = await signerCall(() => signer.issueSeatToken({ tid: t.tid, uid: dev.cert.memberId, sid, dev: dev.cert.deviceId, ...(aud ? { aud } : {}), ttlSeconds, at }));
    // 等签名期间可能已被吊销（复核 RB16A-05：签名是一次网络往返，原先同步段内的“先查后签”不再原子）：交付前按当前状态再核一次
    const cur = tenants.get(t.tid);
    const seatNow = cur?.seatsByUser.get(dev.cert.memberId);
    const devNow = cur?.devices.get(dev.cert.deviceId);
    if (!cur || !devNow || devNow.revoked_at) throw new CpError(403, "device_revoked", "设备已吊销");
    if (devNow.min_credential_iat !== dev.min_credential_iat || devNow.cert.signPublicKeyPem !== dev.cert.signPublicKeyPem || devNow.cert.encPublicKeyPem !== dev.cert.encPublicKeyPem) {
      throw new CpError(409, "device_recovery_changed", "设备凭据已更新，请重新验证");
    }
    if (!seatNow || seatNow.sid !== sid || seatNow.revoked_at) throw new CpError(403, "seat_revoked", "席位已吊销");
    if (!licenseValid(cur)) throw new CpError(402, "license_expired", "许可已到期：不签发");
    return { token, expires_at: iso(at + ttlSeconds * 1000) };
  };

  const seenNonce = (key: string): boolean => {
    const t = now();
    if (nonces.size > 20_000) for (const [k, exp] of nonces) if (exp < t) nonces.delete(k);
    // 换主实例时从 Redis 读回的随机数按 HMAC 比较（镜像里没有原文，复核 RB16A-08）
    if (nonces.has(key) || o.nonceMirror?.seen?.(key)) return true;
    nonces.set(key, t + 10 * 60_000);
    noncesDirty = true;
    o.nonceMirror?.record(key, t + 10 * 60_000);
    return false;
  };

  const tenantOf = (tid: string): TenantRecord => {
    const t = tenants.get(tid);
    if (!t) throw new CpError(404, "tenant_unknown", "租户未开通");
    return t;
  };

  const licenseValid = (t: TenantRecord): boolean => Date.parse(t.subscription_until) > now();

  // ─── 开通与入组（第 13 批） ───
  // 接独立签名服务时控制面没有信封私钥：胡椒必须另给（生产入口本来就必填，D-102）
  if (!o.codePepper && !signer.envelopePrivateKey) throw new Error("接独立签名服务时须给出开通码胡椒（codePepper）");
  const codePepper: Buffer = o.codePepper
    ? Buffer.from(o.codePepper)
    : Buffer.from(hkdfSync("sha256", signer.envelopePrivateKey!.export({ format: "der", type: "pkcs8" }), Buffer.alloc(0), "kwl-cp-code-pepper/1", 32));
  if (codePepper.byteLength !== 32) throw new Error("开通码胡椒须为 32 字节");
  // 账号一次性码（设置密码、重置、邮件验证码）的 HMAC 密钥：由胡椒派生（与开通码 HMAC 分开用途）
  const accountPepper = Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-account-code/1", 32));
  // 第 62 批：手机号 HMAC、短信验证码 HMAC、控制面自持密文（短信 AppKey、手机号、注册邀请码明文）的密钥，各自由胡椒派生、用途分开
  const phonePepper = Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-phone/1", 32));
  const smsPepper = Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-sms-code/1", 32));
  const sealKey = Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-cp-seal/1", 32));
  // V55 G0①：第二因素的密文钥与恢复码 HMAC 钥，同样由胡椒派生、用途分开（数据库与状态文件泄露拿不到）
  const mfaKeys: MfaKeys = {
    seal: Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-mfa-seal/1", 32)),
    pepper: Buffer.from(hkdfSync("sha256", codePepper, Buffer.alloc(0), "kwl-mfa-recovery/1", 32)),
  };
  const phoneMacOf = (phone: string): string => createHmac("sha256", phonePepper).update(`kwl-phone/1\n${phone}`).digest("hex");
  const smsCodeMac = (c: Pick<SmsCodeRecord, "purpose" | "phone_mac" | "id">, code: string): string => createHmac("sha256", smsPepper).update(`kwl-sms-code/1\n${c.purpose}\n${c.phone_mac}\n${c.id}\n${code}`).digest("hex");
  /** 部署是否允许短信 dry-run（生产入口只在配置显式允许且部署标识不是生产时允许）。 */
  const smsAllowDryRun = o.sms?.allowDryRun ?? true;
  const smsOpts: SubmailOptions = { now, ...(o.sms?.fetchImpl ? { fetchImpl: o.sms.fetchImpl } : {}), ...(o.sms?.base ? { base: o.sms.base } : {}), ...(o.sms?.timeoutMs ? { timeoutMs: o.sms.timeoutMs } : {}) };
  /** 律所标识 = 租户编号去掉 ten_ 前缀（与内核 identity.ts 的 ten_<律所标识> 对应）；不合规的租户不能发开通码。 */
  const firmSlugOf = (tid: string): string | null => (/^ten_[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(tid) ? tid.slice(4) : null);
  const newRecordId = (prefix: string) => `${prefix}_${randomBytes(12).toString("base64url")}`;
  const sameHex = (a: string, b: string): boolean => {
    const x = Buffer.from(a, "hex");
    const y = Buffer.from(b, "hex");
    return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
  };
  /** 码索引（复核 A-07）：MAC → 码记录；启动读回与发码时维护，兑换不再线性扫描全部记录。 */
  const codeIndex = new Map<string, { tid: string; id: string }>();
  const rebuildCodeIndex = () => {
    codeIndex.clear();
    for (const t of tenants.values()) for (const r of t.activations.values()) codeIndex.set(r.code_mac, { tid: t.tid, id: r.id });
  };
  rebuildCodeIndex();
  const REREDEEM_WINDOW_MS = 10 * 60_000;
  /** 可兑换：未作废、未消费、未过期；已兑换的只在首次兑换后 10 分钟内且尚未提交入组申请（成员）/尚未登记根（创始）时可再兑换（复核 A-04）。 */
  const redeemable = (t: TenantRecord, r: ActivationRecord): boolean => {
    if (Date.parse(r.expires_at) <= now()) return false;
    if (r.status === "open") return true;
    if (r.status !== "claimed") return false;
    const first = Date.parse(r.first_claimed_at ?? r.claimed_at ?? "");
    if (!Number.isFinite(first) || now() - first > REREDEEM_WINDOW_MS) return false;
    if (r.kind === "founder") return !t.root_public_key_pem;
    return ![...t.joinRequests.values()].some((x) => x.activation_id === r.id);
  };
  const activationLive = (r: ActivationRecord): boolean => (r.status === "open" || r.status === "claimed") && Date.parse(r.expires_at) > now();
  /** 认领凭据核对（成员入组、创始登记根公钥）：码已兑换、未消费、未作废；认领后 7 天内有效。 */
  const claimOf = (t: TenantRecord, activationId: unknown, secret: unknown, kind: ActivationRecord["kind"]): ActivationRecord => {
    const r = typeof activationId === "string" ? t.activations.get(activationId) : undefined;
    const ok =
      !!r &&
      r.kind === kind &&
      r.status === "claimed" &&
      typeof secret === "string" &&
      secret.length <= 128 &&
      !!r.claim_hash &&
      sameHex(r.claim_hash, claimSecretHash(secret)) &&
      Date.parse(r.claimed_at ?? "") + 7 * DAY_MS > now();
    if (!ok) throw new CpError(403, "claim_invalid", "开通凭据无效或已过期，请重新输入开通码或邀请码");
    return r!;
  };
  const issueCode = (t: TenantRecord, o2: { kind: ActivationRecord["kind"]; member: { slug: string; name?: string | null; role: ActivationRecord["member"]["role"] }; ttlHours: number; by: string }) => {
    if (!firmSlugOf(t.tid)) throw new CpError(400, "tid_not_activatable", "租户编号须为 ten_<律所标识> 才能发开通码");
    if (!MEMBER_SLUG_PATTERN.test(o2.member.slug)) throw new CpError(400, "member_slug_invalid", "成员标识只允许小写字母、数字、下划线与连字符");
    if (o2.member.name != null && !validDisplayName(o2.member.name)) throw new CpError(400, "member_name_invalid", "成员姓名须为 1–40 个字符");
    const live = [...t.activations.values()].filter(activationLive).length;
    if (live >= 200) throw new CpError(409, "too_many_open_codes", "未使用的开通码与邀请码过多，请先作废不用的");
    const code = newActivationCode();
    const at = now();
    const rec: ActivationRecord = {
      id: newRecordId("act"),
      code_mac: activationCodeMac(codePepper, code),
      kind: o2.kind,
      member: { slug: o2.member.slug, name: o2.member.name ?? null, role: o2.member.role },
      created_at: iso(at),
      expires_at: iso(at + Math.min(Math.max(1, o2.ttlHours), 14 * 24) * 3600_000),
      created_by: o2.by,
      status: "open",
      claim_hash: null,
      claimed_at: null,
      consumed_at: null,
      join_attempts: 0,
    };
    t.activations.set(rec.id, rec);
    codeIndex.set(rec.code_mac, { tid: t.tid, id: rec.id });
    return { code, activation_id: rec.id, expires_at: rec.expires_at };
  };
  /**
   * 兑换限速：同一来源每分钟 10 次（码有 100 bit，限速只为压低噪声与撑大流水）。不设全平台桶（复核 A-07：否则任何人都能让全平台的激活 429）；
   * 计数按分钟滚动淘汰（不整表清空）。部署须在本进程或四层终止 TLS——七层代理后来源全是代理地址，限速失效（docs/部署-云端生产入口.md）。
   */
  const redeemWindow = new Map<string, { minute: number; n: number }>();
  const redeemAllowed = (source: string): boolean => {
    const minute = Math.floor(now() / 60_000);
    if (redeemWindow.size > 50_000) for (const [k, w] of redeemWindow) if (w.minute !== minute) redeemWindow.delete(k);
    const w = redeemWindow.get(source);
    if (!w || w.minute !== minute) {
      redeemWindow.set(source, { minute, n: 1 });
      return true;
    }
    return ++w.n <= 10;
  };
  /** 未认证入口按租户编号查：未知租户与凭据不对回同一错误（复核 A-11：不可借此枚举租户）。 */
  const claimTenant = (tid: unknown): TenantRecord => {
    const t = tenants.get(String(tid ?? ""));
    if (!t) throw new CpError(403, "claim_invalid", "开通凭据无效或已过期，请重新输入开通码或邀请码");
    return t;
  };
  /** 两把公钥按算法解析（复核 A-11）：签名公钥 Ed25519 或 P-256，加密公钥 X25519。 */
  const keysOk = (signPub: string, encPub: string): boolean => {
    try {
      const sk = createPublicKey(signPub);
      const ek = createPublicKey(encPub);
      return (sk.asymmetricKeyType === "ed25519" || sk.asymmetricKeyType === "ec") && ek.asymmetricKeyType === "x25519";
    } catch {
      return false;
    }
  };

  /**
   * 签发许可（复核 S6-A06：按设备签到滚动）：签发时刻 = 现在，到期 = min(现在 + 30 天, 订阅截止)；
   * 订阅已终止 → 新签发一份立即到期的许可（客户端按签发时刻接受更新的一份，进入退出模式）。
   */
  const issueLicense = (t: TenantRecord): LicenseBody => {
    const iat = now();
    const until = Date.parse(t.subscription_until);
    // 订阅已终止：签发一份签发时刻比现在早 1 毫秒、到期即现在的许可——签发之后任何时刻都已过期（不依赖毫秒级时序）
    t.license =
      until > iat
        ? { tid: t.tid, edition: t.edition, seats: t.seats, issued_at: iso(iat), expires_at: iso(Math.min(iat + 30 * DAY_MS, until)) }
        : { tid: t.tid, edition: t.edition, seats: t.seats, issued_at: iso(iat - 1), expires_at: iso(iat) };
    return t.license;
  };

  const publishStrictest = (t: TenantRecord): void => {
    const iat = now();
    const doc: FirmPolicyDoc = { kind: "kwl-firm-policy", v: 1, tid: t.tid, version: (t.policy?.doc.version ?? 0) + 1, issued_at: iso(iat), expires_at: iso(iat + 30 * DAY_MS), body: strictestTemplate() };
    t.policy = { doc, admin_signatures: [] };
    feedVersion += 1;
  };

  /**
   * 当前运维操作的执行者：进程内调用（开发脚本与测试）为笼统的 "ops"；经运营接口调用时为核验过签名的运营编号
   * （运维操作都是同步的，`asOperator` 期间不会交错）。
   */
  let opsActor: CpAuditActor = { kind: "ops", id: "ops" };
  const rawOps: ControlPlaneOps = {
    createTenant({ tid, edition, seats, subscriptionDays = 365, plan, allowanceUnits, name, activationRequired = true, accountsRequired = false, createdVia = "ops" }) {
      // 租户编号字符集（复核 S9A-01：不合规的编号写进审计流水会让重启验链失败）
      if (typeof tid !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(tid)) throw new CpError(400, "tid_invalid", "租户编号只能用字母、数字、下划线与连字符");
      if (tenants.has(tid)) throw new Error(`租户已存在：${tid}`);
      if (name !== undefined && !validDisplayName(name)) throw new CpError(400, "tenant_name_invalid", "律所名称须为 1–40 个字符");
      if (plan !== undefined && !catalog.plans.some((x) => x.id === plan)) throw new CpError(400, "plan_unknown", "套餐不在目录里");
      if (allowanceUnits !== undefined && !(Number.isSafeInteger(allowanceUnits) && allowanceUnits >= 0)) throw new CpError(400, "allowance_invalid", "定制额度须为非负整数");
      const planId = plan ?? catalog.default_plan;
      const t: TenantRecord = {
        tid,
        ...(name !== undefined ? { name } : {}),
        activation_required: activationRequired,
        activations: new Map(),
        joinRequests: new Map(),
        edition,
        seats,
        root_public_key_pem: null,
        salt_b64: randomBytes(32).toString("base64"),
        created_at: iso(),
        license: { tid, edition, seats, issued_at: iso(), expires_at: iso() },
        subscription_until: iso(now() + subscriptionDays * DAY_MS),
        devices: new Map(),
        preRevoked: new Map(),
        seatsByUser: new Map(),
        seatCounter: 0,
        directoryVersion: 1,
        policy: null,
        connectors: new Map(),
        connectorsVersion: 1,
        drafts: new Map(),
        anon: new Map(),
        quota: emptyQuota(planOf(catalog, planId), now()),
        plan: planId,
        ...(allowanceUnits !== undefined ? { allowance_override: allowanceUnits } : {}),
        accounts_required: accountsRequired,
        created_via: createdVia,
        // 第 66 批（V40，D-292）：自助注册的个人工作室是个人租户（成员变多或发了成员邀请即自动转回 false，见 personalOf）
        // 第 74 批（D-329）：离所工作室（team_exit）同为个人空间
        personal: createdVia !== "ops",
        // 第 72 批（D-305）：显式类型——自助注册 = 个人空间，运营开通 = 团队
        kind: createdVia !== "ops" ? "personal" : "team",
        ...(createdVia !== "ops" ? {} : { member_device_policy: "auto" as const }),
      };
      issueLicense(t);
      publishStrictest(t);
      // V55 G0②：新团队的通用办公从空名单开始，由管理员按人开通（已有的团队保持原样，控制台提示改成名单）
      if (t.kind === "team") gov.edit(t).office_members = [];
      tenants.set(tid, t);
      return t;
    },
    renewLicense(tid, days) {
      const t = tenantOf(tid);
      t.subscription_until = iso(now() + Math.max(1, days) * DAY_MS);
      return issueLicense(t);
    },
    terminateLicense(tid) {
      const t = tenantOf(tid);
      t.subscription_until = iso(now());
      return issueLicense(t);
    },
    revokeDevice(tid, deviceId, o = {}) {
      const t = tenantOf(tid);
      if (!DEVICE_ID_PATTERN.test(deviceId)) throw new CpError(400, "device_id_invalid", "设备编号不合法");
      const d = t.devices.get(deviceId);
      if (d) {
        if (d.revoked_at) return;
        d.revoked_at = iso();
      } else {
        // 尚未登记：预先吊销（列入目录与网关订阅，之后拒绝其登记；复核 S6-B31）。只认本所律所根签发、编号相符的证书
        // （不能凭空封禁任意编号，例如尚未入职成员或所内节点；复核 S6-C05），每租户有数量上限（复核 S6-C09）
        if (t.preRevoked.has(deviceId)) return;
        const cert = o.cert as DeviceCertificate | undefined;
        if (!cert || typeof cert !== "object") throw new CpError(400, "cert_required", "吊销尚未登记的设备须附它的设备证书");
        // 只核对“由本所律所根签发、编号相符”，不看是否已过期（按签发时刻核验签名）
        const issued = Date.parse(String(cert.issuedAt));
        const cv = t.root_public_key_pem && Number.isFinite(issued) ? verifyDeviceCertificate(cert, t.root_public_key_pem, new Date(issued)) : { ok: false as const, reason: "root_not_enrolled" };
        if (!cv.ok || cert.deviceId !== deviceId) throw new CpError(400, "cert_invalid", "设备证书未由本所律所根签发或与设备编号不符");
        if (t.preRevoked.size >= maxPreRevoked) throw new CpError(409, "pre_revocation_limit", "预先吊销的设备数已达上限");
        t.preRevoked.set(deviceId, { revoked_at: iso(), by: o.by ?? null });
      }
      t.directoryVersion += 1;
      feedVersion += 1;
    },
    revokeSeat(tid, uid) {
      const t = tenantOf(tid);
      const s = t.seatsByUser.get(uid);
      if (!s) throw new Error(`成员没有席位：${uid}`);
      if (!s.revoked_at) {
        s.revoked_at = iso();
        t.directoryVersion += 1;
        feedVersion += 1;
      }
    },
    boostQuota(tid, pct) {
      const t0 = tenantOf(tid);
      const ctr = contractOn(t0.billing, dayOf(now()));
      if (ctr && ctr.overage_per_10pct_cny === null) throw new CpError(409, "contract_boost_price_missing", "这家律所的合同没有写加量单价：请先在合同里补上，再加量");
      const { q, ctx } = qOf(t0);
      return quotaBoost(q, ctx, pct, opsActor.id === "ops" ? null : opsActor.id);
    },
    setPlan(tid, { plan, seats }) {
      const t = tenantOf(tid);
      if (plan !== undefined && !catalog.plans.some((x) => x.id === plan)) throw new CpError(400, "plan_unknown", "套餐不在目录里");
      // 第 72 批（契约 §1）：套餐的适用对象（个人 / 团队）与工作空间类型须一致（缺省 any 不限）
      const aud = plan !== undefined ? (catalog.plans.find((x) => x.id === plan)!.audience ?? "any") : "any";
      if (aud !== "any" && aud !== kindOf(t)) throw new CpError(409, "plan_audience_mismatch", aud === "personal" ? "这是个人套餐，不能用于团队" : "这是团队套餐，不能用于个人工作室");
      if (seats !== undefined) {
        if (!Number.isSafeInteger(seats) || seats < 1 || seats > 10_000) throw new CpError(400, "seats_invalid", "席位数须为 1–10000 的整数");
        const used = [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length;
        if (seats < used) throw new CpError(409, "seats_in_use", `在用席位 ${used} 个，席位数不能少于它（先由律所收回席位）`);
      }
      // 先按旧套餐与席位把周期滚到当前（跨期是惰性的：不先滚，上一期的历史行会按新套餐、新席位记下——账单历史就错了）
      qOf(t);
      if (plan !== undefined) t.plan = plan;
      if (seats !== undefined && seats !== t.seats) {
        t.seats = seats;
        issueLicense(t);
      }
      qOf(t);
    },
    setAccountsRequired(tid, required) {
      tenantOf(tid).accounts_required = required === true;
      feedVersion += 1;
    },
    issueActivationCode(tid, { member, ttlHours = 14 * 24 }) {
      return issueCode(tenantOf(tid), { kind: "founder", member: { slug: member.slug, name: member.name ?? null, role: "admin" }, ttlHours, by: opsActor.id });
    },
    revokeActivationCode(tid, activationId, o2 = {}) {
      const t = tenantOf(tid);
      const r = t.activations.get(activationId);
      if (!r) throw new CpError(404, "activation_unknown", "没有这个开通码");
      if (r.status === "consumed") throw new CpError(409, "activation_consumed", "开通码已使用，不能作废（请改为吊销设备）");
      r.status = "revoked";
      r.member.name = null;
      for (const jr of t.joinRequests.values()) if (jr.activation_id === r.id && jr.status === "pending") Object.assign(jr, { status: "rejected", decided_at: iso(), decided_by: o2.by ?? opsActor.id });
    },
    setQuotaCap(tid, cap) {
      const { q, ctx } = qOf(tenantOf(tid));
      quotaSetCap(q, ctx, cap, opsActor.id === "ops" ? null : opsActor.id);
    },
    sweepOnboarding() {
      const t0 = now();
      let names = 0;
      let removed = 0;
      for (const t of tenants.values()) {
        const jrsOf = new Map<string, JoinRequestRecord[]>();
        for (const jr of t.joinRequests.values()) jrsOf.set(jr.activation_id, [...(jrsOf.get(jr.activation_id) ?? []), jr]);
        for (const r of [...t.activations.values()]) {
          const jrs = jrsOf.get(r.id) ?? [];
          const expired = Date.parse(r.expires_at) <= t0;
          if (r.member.name !== null && (expired || jrs.length > 0 || r.status === "consumed" || r.status === "revoked")) {
            r.member.name = null;
            names += 1;
          }
          const pendingLive = jrs.some((x) => x.status === "pending" && Date.parse(x.created_at) + 7 * DAY_MS > t0);
          const finished = r.status === "consumed" || r.status === "revoked" || expired;
          if (!finished || pendingLive) continue;
          const ends = [Date.parse(r.consumed_at ?? ""), Math.min(Date.parse(r.expires_at), t0), ...jrs.map((x) => Date.parse(x.decided_at ?? "") || Date.parse(x.created_at) + 7 * DAY_MS)].filter(Number.isFinite);
          if (Math.max(...ends) + 31 * DAY_MS > t0) continue;
          for (const jr of jrs) t.joinRequests.delete(jr.id);
          t.activations.delete(r.id);
          codeIndex.delete(r.code_mac);
          removed += 1;
        }
        // 第 72 批（U-2）：电脑“接收团队共享事项”申请没有邀请——处理完（或 7 天未处理过期）31 天后删掉
        for (const jr of [...t.joinRequests.values()]) {
          if (jr.kind !== "upgrade") continue;
          const end = jr.status === "pending" ? Date.parse(jr.created_at) + 7 * DAY_MS : Date.parse(jr.decided_at ?? "") || Date.parse(jr.created_at) + 7 * DAY_MS;
          if (end + 31 * DAY_MS > t0) continue;
          t.joinRequests.delete(jr.id);
          removed += 1;
        }
      }
      return { names_cleared: names, records_removed: removed };
    },
    tenant: (tid) => tenants.get(tid),
    account: (email) => {
      const aid = accountByEmail.get(String(email).toLowerCase());
      return aid ? accounts.get(aid) : undefined;
    },
    staff: (email) => {
      const aid = staffByEmail.get(String(email).toLowerCase());
      return aid ? staff.get(aid) : undefined;
    },
    seal(kind, body) {
      if (!signer.sealSync) throw new Error("接独立签名服务时不能在进程内签任意文档（A-8）");
      return signer.sealSync(kind, body);
    },
    touch() {
      feedVersion += 1;
    },
  };
  // 运维操作（开通、续订、吊销等）之后同样落盘，并记运营审计（S14）：先记“成功”再写盘，写盘失败补记“已撤销”
  // 数值明细（复核 S9A-09）只放整数；成员只记席位编号（复核 S9A-11：成员编号可能是姓名拼音，流水不可删）
  const seatOf = (tid: string, uid: unknown): string | null => tenants.get(tid)?.seatsByUser.get(String(uid))?.sid ?? null;
  const OPS_AUDIT: Readonly<Record<string, { action: string; target?: (args: unknown[]) => string | null; detail?: (args: unknown[]) => Record<string, number> | undefined }>> = {
    createTenant: {
      action: "tenant.create",
      detail: (a) => {
        const x = (a[0] ?? {}) as { seats?: unknown };
        return { seats: Number(x.seats) || 0 };
      },
    },
    renewLicense: { action: "license.renew", detail: (a) => ({ days: Math.floor(Number(a[1])) || 0 }) },
    terminateLicense: { action: "license.terminate" },
    revokeDevice: { action: "device.revoke", target: (a) => String(a[1]) },
    revokeSeat: { action: "seat.revoke", target: (a) => seatOf(String(a[0]), a[1]) },
    boostQuota: { action: "quota.boost", detail: (a) => ({ pct: Math.floor(Number(a[1])) || 0 }) },
    // 第 71 批：席位变化记下原值（审计 detail 只收数字；控制台“操作记录”据此写“席位 2 → 4”）
    setPlan: { action: "plan.change", detail: (a) => { const x = (a[1] ?? {}) as { seats?: unknown }; const from = tenants.get(String(a[0] ?? ""))?.seats; return x.seats === undefined ? { plan: 1 } : { seats: Number(x.seats) || 0, ...(typeof from === "number" ? { seats_from: from } : {}) }; } },
    setAccountsRequired: { action: "accounts.policy", detail: (a) => ({ required: a[1] === true ? 1 : 0 }) },
    issueActivationCode: { action: "activation.issue" },
    revokeActivationCode: { action: "activation.revoke", target: (a) => String(a[1]) },
    setQuotaCap: { action: "quota.cap_set", detail: (a) => (a[1] === null ? { uncapped: 1 } : { cap_pct: Math.floor(Number(a[1])) || 0 }) },
  };
  /** 路由代为调用运维操作时为真：审计由路由按设备执行者记，包装不再按“运营”记一条。 */
  let routeCall = false;
  const viaRoute = <T>(fn: () => T): T => {
    routeCall = true;
    try {
      return fn();
    } finally {
      routeCall = false;
    }
  };
  const ops: ControlPlaneOps = Object.fromEntries(
    Object.entries(rawOps).map(([k, fn]) => [
      k,
      (...args: unknown[]) => {
        const spec = routeCall ? undefined : OPS_AUDIT[k];
        const tid = k === "createTenant" ? String((args[0] as { tid?: unknown } | undefined)?.tid ?? "") : String(args[0] ?? "");
        const detail = spec?.detail?.(args);
        const entry = spec ? { tid, actor: opsActor, action: spec.action, target: spec.target ? spec.target(args) : null, ...(detail ? { detail } : {}) } : null;
        let r: unknown;
        try {
          r = (fn as (...a: unknown[]) => unknown)(...args);
          if (entry && tenants.has(tid)) audit({ ...entry, result: "ok" });
        } catch (e) {
          rollback();
          // 被拒记录同样按“租户 + 执行者 + 动作 + 分钟”限量（复核 RA10B-08：运营接口走网络后，被拒请求不能撑大律所的流水）
          if (entry && tenants.has(tid) && rejectedAllowed(entry)) {
            try {
              auditLog.append({ ...entry, result: `rejected:${e instanceof CpError || e instanceof QuotaError || e instanceof RoutingError || e instanceof PlanError || e instanceof RegError ? e.code : "error"}` }, iso());
            } catch {
              // 审计写不进去：操作本身已失败
            }
          }
          throw e;
        }
        // 路由代调时不在这里写盘（复核 S9A-03）：由路由的 send 统一按“审计 → 写盘 → 回复”执行，审计写不进去即整个操作回滚
        if (k !== "tenant" && k !== "seal" && k !== "account" && k !== "staff" && !routeCall) {
          try {
            persistNow();
          } catch (e) {
            if (entry) {
              try {
                auditLog.append({ ...entry, result: "rolled_back:state_persist_failed" }, iso());
              } catch {
                // 同上
              }
            }
            throw e;
          }
        }
        return r;
      },
    ]),
  ) as unknown as ControlPlaneOps;

  /** 第 75 批（V49，A1）：同一设备编号换钥时，本人重新验证（新建会话）的有效窗口。 */
  const DEVICE_REVERIFY_WINDOW_MS = 10 * 60_000;
  /** 持久化单调阈值，区分同一秒内的旧、新凭据。签名服务使用同一个下限作为签发时刻。 */
  const credentialCutoff = (d: DeviceRecord): number => Math.max(Math.floor(now() / 1000), d.min_credential_iat ?? 0) + 1;
  /** 已登记、未吊销的设备公钥（设备签名请求核验用）。 */
  const devicePub = (tid: string, deviceId: string): string | null => {
    const d = tenants.get(tid)?.devices.get(deviceId);
    return d && !d.revoked_at ? d.cert.signPublicKeyPem : null;
  };

  const readBody = async (req: IncomingMessage): Promise<string> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > (o.maxBodyBytes ?? 256 * 1024)) throw new CpError(413, "body_too_large", "请求体过大");
      chunks.push(c as Buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
  };

  const parseJson = (raw: string): Record<string, unknown> => {
    if (!raw) return {};
    try {
      const v = JSON.parse(raw) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not object");
      return v as Record<string, unknown>;
    } catch {
      throw new CpError(400, "body_not_json", "请求体不是 JSON 对象");
    }
  };

  /** 只发送、不持久化（错误应答用）。 */
  const sendRaw = (res: ServerResponse, status: number, body: unknown) => {
    const s = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(s), "cache-control": "no-store" });
    res.end(s);
  };
  /**
   * “被拒绝”记录限速（复核 S9A-10）：同一租户、同一执行者、同一动作每分钟至多 10 条，之后的同类拒绝不再进流水
   * （已认证设备反复发同一个被拒请求不能撑大流水、也不能每条都同步写盘拖慢全平台）。
   */
  /**
   * 凭据签发限速（复核 S9A-23）：同一设备每小时至多签 12 张席位令牌 / 支持凭据（正常续期每天一次、上传每次一张）——
   * 成功的签发都要记审计并同步写盘，不能让一台设备反复申请撑大流水。
   */
  const issueWindow = new Map<string, { hour: number; n: number }>();
  const issueAllowed = (tid: string, dev: string, action: string): boolean => {
    const hour = Math.floor(now() / 3600_000);
    const k = `${tid}\u0000${dev}\u0000${action}`;
    if (issueWindow.size > 50_000) issueWindow.clear();
    const w = issueWindow.get(k);
    if (!w || w.hour !== hour) {
      issueWindow.set(k, { hour, n: 1 });
      return true;
    }
    w.n += 1;
    return w.n <= 12;
  };
  /**
   * 第 74 批（QB-5）：限额只按真正签发计——原来先计数、再判“没有席位 / 许可到期 / 要登录 / 版本过旧”，等席位的电脑每次同步都来问一次，
   * 不签发的答复也占了限额，很快被限流；分到席位后要等到下一个整点小时才拿得到（实测 37 分钟）。现在各项核对都通过、马上要签发时才计数；
   * 超限答 429 并附到下一个整点的秒数（客户端据此退避，不再每次同步都来）。被拒的请求另有“被拒绝记录限速”（rejectedAllowed），不会撑大流水。
   */
  const issueGate = (tid: string, dev: string, action: string): void => {
    if (issueAllowed(tid, dev, action)) return;
    const wait = Math.max(1, Math.ceil((3600_000 - (now() % 3600_000)) / 1000));
    throw new CpError(429, "rate_limited", "签发过于频繁，请稍后再试", { retry_after_s: wait });
  };
  const rejectedWindow = new Map<string, { minute: number; n: number }>();
  const rejectedAllowed = (e: Omit<AuditEntry, "result">): boolean => {
    const minute = Math.floor(now() / 60_000);
    const k = `${e.tid}\u0000${e.actor.id}\u0000${e.action}`;
    const w = rejectedWindow.get(k);
    if (rejectedWindow.size > 50_000) rejectedWindow.clear();
    if (!w || w.minute !== minute) {
      rejectedWindow.set(k, { minute, n: 1 });
      return true;
    }
    w.n += 1;
    return w.n <= 10;
  };
  /** 本请求要记的运营审计（设备签名核验通过之后才记：未认证的请求只进访问日志，不能用来撑大律所的审计流水）。 */
  /** extra：同一请求顺带发生的写操作（如登记时自动分配席位；复核 S9A-22），与主记录同样“先记、写盘失败补记已撤销”。 */
  const auditCtx = new WeakMap<ServerResponse, { entry: Omit<AuditEntry, "result">; written: boolean; extra?: Omit<AuditEntry, "result">[] }>();
  const send = (res: ServerResponse, status: number, body: unknown) => {
    // 先记审计、再持久化、再回复：吊销、席位、发布一旦回复成功即已落盘且有审计（写盘失败 → 外层补记“已撤销”）
    const ctx = auditCtx.get(res);
    if (ctx && !ctx.written) {
      for (const x of ctx.extra ?? []) audit({ ...x, result: "ok" });
      audit({ ...ctx.entry, result: "ok" });
      ctx.written = true;
    }
    persistNow();
    const s = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(s), "cache-control": "no-store" });
    res.end(s);
  };

  /**
   * 已吊销设备的签名请求（签名仍用它登记时的公钥核验）→ 403 + 控制面签名的吊销通知（复核 S6-A02、S6-B01）：
   * 设备据此进入退出模式。只有签名有效的请求才拿得到通知（通知本身只是收紧信号）。
   */
  const revokedNotice = async (req: IncomingMessage, path: string, raw: string): Promise<void> => {
    const v = verifyDeviceRequest(req.headers, { method: req.method ?? "GET", path, body: raw }, {
      publicKeyFor: (tid, deviceId) => {
        const d = tenants.get(tid)?.devices.get(deviceId);
        return d && d.revoked_at ? d.cert.signPublicKeyPem : null;
      },
      now: now(),
      seenNonce,
    });
    if (!v.ok) return;
    const d = tenants.get(v.tid)!.devices.get(v.deviceId)!;
    const body: DeviceRevocationNotice = { tid: v.tid, device_id: v.deviceId, revoked_at: d.revoked_at! };
    throw new CpError(403, "device_revoked", "设备已吊销", { notice: await seal("kwl-device-revoked", body) });
  };

  /** 设备签名请求核验 → 设备记录（未吊销）；已吊销设备得到签名的吊销通知。 */
  const authDevice = async (req: IncomingMessage, path: string, raw: string): Promise<{ t: TenantRecord; dev: DeviceRecord }> => {
    const v = verifyDeviceRequest(req.headers, { method: req.method ?? "GET", path, body: raw }, { publicKeyFor: devicePub, now: now(), seenNonce });
    if (!v.ok) {
      if (v.reason === "device_unknown_or_revoked") await revokedNotice(req, path, raw);
      // 时钟偏差：附控制面当前时间，客户端据此告警“本机时钟快 / 慢约几分钟”（复核 S6-B37）
      throw new CpError(401, v.reason, "设备签名无效、设备未登记或已吊销", v.reason === "device_auth_stale" ? { server_time: iso() } : undefined);
    }
    const t = tenantOf(v.tid);
    // 第 72 批（验收 Q-1）：设备最近一次签名请求（只在内存）
    deviceSeen.set(`${v.tid}\u0000${v.deviceId}`, now());
    return { t, dev: t.devices.get(v.deviceId)! };
  };

  /**
   * 账号闸（第 44 批，主文 §2.5）：要求账号登录的律所，签发席位令牌与各服务专用凭据前须有本设备上的有效会话、账号有效、账号就是证书上的成员。
   * 会话还没绑设备（登录在激活之前）就在此绑定。
   */
  const accountGate = (req: IncomingMessage, t: TenantRecord, dev: DeviceRecord): void => {
    if (t.accounts_required !== true) return;
    let me: { s: SessionRecord; a: AccountRecord };
    try {
      me = sessionOf(req, true)!;
    } catch (e) {
      return authErr(e);
    }
    if (me.a.tid !== t.tid || uidOfAccount(me.a) !== dev.cert.memberId) throw new CpError(403, "session_member_mismatch", "登录的账号不是这台电脑上的成员：请用本机成员的账号重新登录");
    if (me.s.device_id !== null && me.s.device_id !== dev.cert.deviceId) throw new CpError(401, "session_invalid", "登录已失效，请重新登录");
    // 安全审查 S-02：会话种类由客户端自报——网页会话不能当作这台电脑的登录（否则不占名额、也撤不掉）
    if (me.s.kind !== "desktop") throw new CpError(401, "session_invalid", "这次登录不是在客户端上完成的：请在客户端重新登录");
    if (me.s.device_id === null) {
      // 第 71 批（D-298）：会话第一次绑到这台电脑（换账号打开已有档案时登录不带签名，在这里才绑）也要占名额——别的电脑同时登录已满时不绑，
      // 告诉客户端回登录页由本人选一台退出登录（code 归入要重新登录的一类）
      if (me.s.kind === "desktop" && deviceRoomOf(me.a, dev.cert.deviceId) !== "ok") throw new CpError(401, "session_device_limit", `这个账号同时登录的电脑已达上限（${deviceLimitOf(me.a)} 台）：请重新登录，并选一台电脑退出登录`);
      bindSession(me.s, dev.cert.deviceId);
    }
  };

  /**
   * 第 74 批（SR3-P1-1）：团队工作空间（kind = team，含律所版）里客户端版本低于 clients.team_min_version 的设备。
   * 版本取设备记录上的 client_version——每次同步第一步的 /v1/devices/register（设备签名覆盖请求体）带的 client.version，升级 / 降级后下一次登记即更新；
   * 没报版本（记为 legacy）、记录里没有、格式不对的一律按低版本处理。不用会话里的 client（登录时的版本，升级后不更新，会误拦）。
   * 个人工作室不受影响。
   */
  const teamClientBelow = (t: TenantRecord, d: DeviceRecord): boolean =>
    kindOf(t) === "team" && !(typeof d.client_version === "string" && CLIENT_VERSION_RE.test(d.client_version) && compareVersion(d.client_version, teamMinVersion) >= 0);
  /**
   * 不签发席位令牌与中继凭据：0.12.0 会在重启时接管并执行同步来的同事任务（费用记在它的席位上），FX4 只在 0.13.0 内核里生效。
   * 代码用旧客户端认识的 client_outdated（426 + min_version）：0.12.0 据此在发起任务、问答时提示“客户端版本过旧，请升级到 0.13.0 或以上”
   * （按 e885a24f 核对：只记在这个工作空间内核的内存里、只挡经中软的 AI 任务与说法，不吊销、不清数据、不进退出模式；个人工作室是另一个内核，不受影响）。
   * scope = "team" 让新客户端说“团队共享需要 x.y.z 或更新的客户端”。
   */
  const teamVersionGate = (t: TenantRecord, d: DeviceRecord): void => {
    if (teamClientBelow(t, d)) throw new CpError(426, "client_outdated", `团队共享需要 ${teamMinVersion} 或更新的客户端：请升级`, { min_version: teamMinVersion, scope: "team" });
  };

  /** 服务间凭据（网关、检索服务；G0 共享密钥，生产为 mTLS）。 */
  const requireService = (req: IncomingMessage): void => {
    const h = req.headers.authorization;
    const tok = typeof h === "string" ? /^Bearer\s+(.+)$/i.exec(h)?.[1] ?? "" : "";
    const a = Buffer.from(tok);
    const b = Buffer.from(o.serviceSecret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new CpError(401, "service_auth_invalid", "服务凭据无效");
  };

  const ROLE_RANK: Readonly<Record<string, number>> = { node: -1, assistant: 0, lawyer: 1, partner: 2, admin: 3 };
  /** 第 72 批（安全审查 P2-2）：平台停用了这个人的主账号 = 停用这个人（他的全部工作空间）。团队停用主账号的成员身份不算（disabled_by = team）。 */
  const personBlocked = (a: AccountRecord): boolean => {
    const p = primaryOf(a);
    return p.status === "disabled" && p.disabled_by === "platform";
  };
  /** 这个成员身份此刻可用：本身有效，且这个人没有被平台停用。 */
  const memberActive = (a: AccountRecord): boolean => a.status === "active" && !personBlocked(a);
  /**
   * 第 73 批（契约 1.1）：团队名单里的状态——active 在用；removed 被团队移出；left 本人退出团队；disabled 其余停用
   * （团队停用、平台停用这个身份或这个人）。平台停用优先于移出 / 退出的记法沿用 removeMember（disabled_by = platform 时不改 disabled_kind）。
   */
  const rosterStatusOf = (a: AccountRecord): "active" | "disabled" | "removed" | "left" => {
    if (memberActive(a)) return "active";
    if (a.status === "disabled" && a.disabled_by === "team" && a.disabled_kind === "removed") return "removed";
    if (a.status === "disabled" && a.disabled_by === "team" && a.disabled_kind === "left") return "left";
    return "disabled";
  };
  /**
   * 第 74 批（v1.9.0，D-313）：离开团队的成员按账号现状核对（与团队名单同一口径：rosterStatusOf 不是 active 的）。
   * - 新离开的记下第一次看到的时刻；原因变了（例如移出后又被平台停用）只改原因、不改时刻；重新启用的撤出；
   * - 例外（FX3，SR2-P2-3）：原因由 disabled（停用：只锁不清）变为 removed / left（进入 30 天清除）时，时刻改为这次变更的时刻——
   *   30 天清除从被移出 / 退出起算，不把停用期间算进去（先停用一个多月再移出，不会在移出后第一次核对就被清除）。
   *   只改时刻的取值、不加字段：1.8.0 原样读回写回；回滚期间发生的 disabled → removed 在升级回来后第一次核对时按“这次看到的时刻”记（偏晚、偏保守）；
   * - 有任何变化：该租户目录版本 +1、订阅版本 +1（客户端只认更高版本的目录——不会把旧名单当新的；回放的旧目录照旧被拒）。
   * 只依据账号状态，不吊销任何设备（D-313：停用可随时启用）。调用点：每次落盘前（persistNow）、签目录与订阅之前。
   */
  const syncDeparted = (t: TenantRecord, members: AccountRecord[]): boolean => {
    const cur = t.departed ?? {};
    const next: Record<string, { at: string; reason: DepartedReason }> = {};
    for (const a of members) {
      const st = rosterStatusOf(a);
      if (st === "active") continue;
      const uid = uidOfAccount(a);
      const was = cur[uid];
      const restart = was?.reason === "disabled" && (st === "removed" || st === "left");
      next[uid] = { at: was && !restart ? was.at : iso(), reason: st };
    }
    const keys = Object.keys(next).sort();
    const same = keys.length === Object.keys(cur).length && keys.every((k) => cur[k]?.at === next[k]!.at && cur[k]?.reason === next[k]!.reason);
    if (same) return false;
    t.departed = Object.fromEntries(keys.map((k) => [k, next[k]!]));
    t.directoryVersion += 1;
    feedVersion += 1;
    return true;
  };
  let approversSync: ((t: TenantRecord) => void) | null = null;
  const syncDepartedAll = (): void => {
    const byTid = new Map<string, AccountRecord[]>();
    for (const a of accounts.values()) {
      const l = byTid.get(a.tid);
      if (l) l.push(a);
      else byTid.set(a.tid, [a]);
    }
    for (const t of tenants.values()) if (t.departed || byTid.has(t.tid)) syncDeparted(t, byTid.get(t.tid) ?? []);
    // V55：停用、移出或改了角色的人同时从本所知识库的批准人里停任（写上时刻）
    for (const t of tenants.values()) if (t.governance?.knowledge_approvers?.length) approversSync?.(t);
  };
  /** 目录与订阅里的离开名单（按成员编号排序）。 */
  const departedList = (t: TenantRecord): { uid: string; at: string; reason: DepartedReason }[] =>
    Object.entries(t.departed ?? {})
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([uid, v]) => ({ uid, at: v.at, reason: v.reason }));
  /**
   * 第 72 批（安全审查 P0-2）：设备签名请求的有效角色——账号存在时取证书角色与账号当前角色中较低者（被降级的管理员，其电脑即刻失去管理权限）；
   * 账号已停用 / 已移出团队（或这个人被平台停用）一律 403；没有账号的历史成员照旧看证书。设备记录不吊销（契约原样），只是不再有管理权限。
   */
  const effectiveRoleOf = (t: TenantRecord, dev: DeviceRecord): string => {
    const a = accountOfMember(t.tid, dev.cert.memberId);
    if (!a) return dev.cert.role;
    if (!memberActive(a)) throw new CpError(403, "account_disabled", "这台电脑所属的成员身份已停用或已移出团队：不能再做这项操作");
    return (ROLE_RANK[a.role] ?? -1) < (ROLE_RANK[dev.cert.role] ?? -1) ? a.role : dev.cert.role;
  };
  /** 第 72 批（安全审查 P0-2）：这台电脑的成员身份已停用 / 移出时，不再签发席位令牌、各服务专用凭据与许可。 */
  const requireDeviceMemberActive = (t: TenantRecord, dev: DeviceRecord): void => {
    const a = accountOfMember(t.tid, dev.cert.memberId);
    if (a && !memberActive(a)) throw new CpError(403, "account_disabled", "这台电脑所属的成员身份已停用或已移出团队");
  };
  /**
   * 收紧类管理动作（吊销设备与席位、读本所操作记录）：管理员或合伙人设备（与本机吊销的角色口径一致；复核 S6-B04）。
   * 第 72 批：按有效角色判（P0-2）；账号签发钥签的电脑不行（P1-1：团队管理员 / 合伙人在网页 / 会话接口上做这些）。
   */
  const requireRevoker = (t: TenantRecord, dev: DeviceRecord): void => {
    const r = effectiveRoleOf(t, dev);
    if (r !== "admin" && r !== "partner") throw new CpError(403, "revoker_required", "需要管理员或合伙人设备");
    if (certIssuerOf(dev.cert) === "account_ca") throw new CpError(403, "firm_root_device_required", "这项操作只能在律所根签发的电脑上进行，或在网页控制台用管理员账号操作");
  };

  const requireAdmin = (t: TenantRecord, dev: DeviceRecord): void => {
    if (effectiveRoleOf(t, dev) !== "admin") throw new CpError(403, "admin_required", "需要管理员设备");
    // 第 66 批（V40，D-292）：控制面签的账号设备证书不能做团队管理动作（批准成员、发邀请、发布策略与连接器、设律所上限）——只认律所根签发的电脑
    if (certIssuerOf(dev.cert) === "account_ca") throw new CpError(403, "firm_root_device_required", "这项操作只能在律所开通时的那台电脑上进行");
  };

  /**
   * 第 72 批（U-2）：一份“接收团队共享事项”申请此刻还能不能批准——设备记录仍在、未吊销、仍是账号签发钥签的、两把公钥与申请一致；
   * 成员身份有效（未停用 / 未移出、这个人未被平台停用）、就是这台电脑证书上的成员；申请里的角色不高于账号当前角色。
   */
  /** 第 72 批（U-2）：这台电脑有没有一份仍有效、等管理员确认的“接收团队共享事项”申请（电脑行只读显示用）。 */
  const sharePending = (t: TenantRecord, deviceId: string): boolean =>
    [...t.joinRequests.values()].some((x) => x.kind === "upgrade" && x.device_id === deviceId && x.status === "pending" && Date.parse(x.created_at) + 7 * DAY_MS > now());
  /**
   * 第 76 批（第三轮评分环境准备发现）：账号新电脑的入组申请还能不能批。申请里的角色是登录那一刻账号的角色（开通记录 member.role），
   * 之后被移出 / 停用，或角色被改过，这份申请就不再代表他现在的身份：被降级的成员不能借旧申请拿到比现在高的角色的律所根证书。
   * 不是账号申请（邀请码申请）返回 null。
   */
  const accountJoinState = (t: TenantRecord, jr: JoinRequestRecord): "ok" | "member_inactive" | "role_changed" | null => {
    if (jr.kind === "upgrade") return null;
    const rec = t.activations.get(jr.activation_id);
    if (!rec?.via_account) return null;
    const acc = accounts.get(rec.via_account);
    if (!acc || acc.tid !== t.tid || !memberActive(acc)) return "member_inactive";
    return acc.role === jr.role ? "ok" : "role_changed";
  };
  /** 作废这个账号“账号新电脑”的开通记录与待批准申请（移出、停用、改角色时；他再登录会按现在的身份重新申请）。返回作废的申请数。 */
  const voidAccountJoins = (t: TenantRecord, x: AccountRecord, why: "member_removed" | "role_changed"): number => {
    let n = 0;
    for (const r of t.activations.values())
      if (r.via_account === x.aid && (r.status === "claimed" || r.status === "open")) {
        r.status = "revoked";
        for (const jr of t.joinRequests.values())
          if (jr.activation_id === r.id && jr.status === "pending") (Object.assign(jr, { status: "withdrawn", decided_at: iso(), decided_by: why }), (n += 1));
      }
    return n;
  };
  const upgradeLive = (t: TenantRecord, jr: JoinRequestRecord): boolean => {
    const d = t.devices.get(jr.device_id);
    if (!d || d.revoked_at || certIssuerOf(d.cert) !== "account_ca") return false;
    if (d.cert.signPublicKeyPem !== jr.sign_pub || d.cert.encPublicKeyPem !== jr.enc_pub) return false;
    const acc = accounts.get(jr.aid ?? "");
    if (!acc || acc.tid !== t.tid || uidOfAccount(acc) !== d.cert.memberId || !memberActive(acc)) return false;
    return (ROLE_RANK[jr.role] ?? 99) <= (ROLE_RANK[acc.role] ?? -1) && (ROLE_RANK[jr.role] ?? 99) <= (ROLE_RANK[d.cert.role] ?? -1);
  };

  /**
   * strict = true（新收的签名：草稿签名、发布；安全审查 P0-2）：成员身份已停用 / 移出、或账号已不是管理员的电脑，签名不再计数。
   * 已发布文档的历史签名照旧按“当时有效”核（不因之后的降级而让现行策略失效）。
   */
  const adminCheck = (t: TenantRecord, bytes: Buffer, sigs: AdminSignature[], at: Date = new Date(now()), strict = false) =>
    verifyAdminSignatures(bytes, sigs, {
      rootPublicKeyPem: t.root_public_key_pem ?? "",
      threshold: adminThresholdForEdition(t.edition),
      revokedDevices: new Set(
        [...t.devices.values()]
          .filter((d) => {
            if (d.revoked_at) return true;
            if (!strict) return false;
            const a = accountOfMember(t.tid, d.cert.memberId);
            return !!a && (!memberActive(a) || a.role !== "admin");
          })
          .map((d) => d.cert.deviceId),
      ),
      now: at,
    });

  const signingBytesOf = (d: DraftRecord): Buffer => (d.kind === "policy" ? policySigningBytes(d.doc as FirmPolicyDoc) : connectorSigningBytes(d.doc as FirmConnectorDoc));

  // 签发与到期取同一时刻（复核 S6-C01：两次取时钟跨过毫秒边界时有效期多 1 毫秒，客户端按“有效期超过 30 天”拒收）
  const directoryBody = (t: TenantRecord, iat = now()): DirectoryBody => {
    // 第 74 批（D-313）：先按账号现状核对离开名单（有变化即版本 +1，随这次回复写盘）
    syncDeparted(t, [...accounts.values()].filter((a) => a.tid === t.tid));
    return directoryBodyOf(t, iat);
  };
  const directoryBodyOf = (t: TenantRecord, iat: number): DirectoryBody => ({
    tid: t.tid,
    version: t.directoryVersion,
    issued_at: iso(iat),
    expires_at: iso(iat + 30 * DAY_MS),
    devices: [...t.devices.values()].map((d) => d.cert),
    revoked_devices: [
      ...[...t.devices.values()].filter((d) => d.revoked_at).map((d) => ({ device_id: d.cert.deviceId, revoked_at: d.revoked_at! })),
      ...[...t.preRevoked].map(([device_id, r]) => ({ device_id, revoked_at: r.revoked_at })),
    ],
    revoked_seats: [...[...t.seatsByUser.values()].filter((s) => s.revoked_at).map((s) => s.sid), ...(t.retired_seats ?? [])],
    departed_members: departedList(t),
  });

  // ─── V55：本所治理（规则与状态在 governance.ts；谁能调、记什么审计在各路由） ───
  const gov = createGovernance({
    now,
    newId,
    accountsOf: (t) => [...accounts.values()].filter((a) => a.tid === t.tid),
    accountOfMember: (tid, uid) => accountOfMember(tid, uid),
    uidOf: (a) => uidOfAccount(a),
    memberActive: (a) => memberActive(a),
    isTeam: (t) => kindOf(t) === "team",
    officeEnabled: (t) => officeOf(t).enabled,
    persist: () => persistNow(),
    bump: () => {
      feedVersion += 1;
    },
    deviceOwner: (t, id) => t.devices.get(id)?.cert.memberId ?? null,
    directoryStamp: (t) => ((b) => ({ version: b.version, digest: directoryDigest(b) }))(directoryBody(t)),
  });
  approversSync = (t) => gov.syncApprovers(t);
  // ─── V55 D5：合同、结算单与返还 ───
  const firmBilling = createFirmBilling({
    now,
    book,
    qOf: (t) => qOf(t),
    planFor: (t) => planFor(t),
    price: (model) => {
      const m = model === undefined || model === null ? (resolvePrice(currentPrices(routing), routing, defaultAlias(), null)?.key ?? null) : model;
      return { model: m, index: priceIndexOf(m), version: currentPrices(routing).version };
    },
    nameOf: (t, uid) => memberLabel(t, uid),
    notify: (t, to, n) => gov.notify(t, to === "admins" ? [...gov.withRole(t, "admin"), ...gov.withRole(t, "partner")] : to, n),
    bump: () => {
      feedVersion += 1;
    },
  });
  /** 吊销一台电脑并让它上面的登录一起失效（本人否认、离职停用共用；审计由调用方记）。 */
  const revokeDeviceFully = (t: TenantRecord, deviceId: string, by: string): void => {
    viaRoute(() => ops.revokeDevice(t.tid, deviceId, { by }));
    revokeSessions((x) => x.device_id === deviceId && accounts.get(x.aid)?.tid === t.tid, "device_revoked");
  };
  /** 操作记录的每日链头：当天（北京时间）第一次看到时记下此刻的链头。之后改写或删掉已有记录，就和律所手里的头对不上。 */
  const stampAuditHead = (t: TenantRecord): boolean => {
    const date = dayOf(now());
    const last = t.audit_heads?.at(-1);
    if (last && last.date >= date) return false;
    const h = auditLog.head(t.tid);
    t.audit_heads = [...(t.audit_heads ?? []), { date, seq: h.seq, hash: h.hash, signed_at: iso() }].slice(-AUDIT_HEADS_MAX);
    return true;
  };
  const auditHeadsBody = (t: TenantRecord): AuditHeadsBody => (stampAuditHead(t), { tid: t.tid, issued_at: iso(), heads: t.audit_heads ?? [] });
  const v55Daily = (): void => {
    for (const t of tenants.values()) {
      stampAuditHead(t);
      gov.sweep(t);
      // V55 D5：上游价格变动超过合同约定的比例，提醒运营登记（同一版价目只提醒一次）
      const up = firmBilling.upstreamPending(t);
      const key = `upstream:${currentPrices(routing).version}`;
      if (up !== null && !t.quota.alerts_sent.includes(key)) {
        t.quota.alerts_sent.push(key);
        addAlert({ kind: "upstream_price", level: "warn", tid: t.tid, aid: null, provider: null, pct: Math.round(up), message: `${t.name ?? t.tid}：上游价格较合同基准变动 ${up}%，超过约定比例，请在客户详情里登记每席额度调整` });
      }
    }
    for (const c of routeChanges) if (c.status === "pending" && Date.parse(c.expires_at) <= now()) Object.assign(c, { status: "expired", body: null });
    records.prune(now());
  };
  const v55Timer = setInterval(() => whenIdle(v55Daily), 600_000);
  v55Timer.unref();
  /** 通知与确认记录给界面看的样子：成员编号旁边带姓名（网页没有本机名单）。 */
  const nameOfUid = (t: TenantRecord, uid: string): string => accountOfMember(t.tid, uid)?.name ?? uid.replace(`usr_${t.tid.slice(4)}_`, "");
  const confirmationView = (t: TenantRecord, c: MatterConfirmation | IsolationRelease) => ({ ...(c.action === "release_isolation" ? c : publicConfirmation(c)), requested_by_name: nameOfUid(t, c.requested_by), owner_names: c.owners.map((u) => nameOfUid(t, u)), decided_by_name: c.decided_by ? nameOfUid(t, c.decided_by) : null });
  const { governanceDeviceRoute, governanceFirmRoute } = createGovernanceRoutes(cp);

  const feedBody = (): GatewayFeedBody => {
    // 第 74 批（D-313）：先按账号现状核对离开名单（有变化即订阅版本 +1）
    syncDepartedAll();
    const departedMembers: NonNullable<GatewayFeedBody["departed_members"]> = [];
    const revokedDevices: GatewayFeedBody["revoked_devices"] = [];
    const credentialCutoffs: NonNullable<GatewayFeedBody["device_credential_cutoffs"]> = [];
    const revokedSeats: string[] = [];
    const matters: GatewayFeedBody["matters"] = [];
    const policies: GatewayFeedBody["policies"] = [];
    // V55：中继核成员链、删除确认，网关核用途标签与“不使用 AI”要用的几项（旧服务忽略）
    const v55 = { team_tenants: [] as string[], firm_roots: [] as { tid: string; pem: string }[], devices: [] as FeedDevice[], matter_confirmations: [] as NonNullable<GatewayFeedBody["matter_confirmations"]>, ai_blocked_matters: [] as { tid: string; anon: string }[], member_chain_required: [] as string[], isolated_matters: [] as NonNullable<GatewayFeedBody["isolated_matters"]> };
    for (const t of tenants.values()) {
      const g = gov.state(t);
      if (kindOf(t) === "team") {
        v55.team_tenants.push(t.tid);
        for (const x of g.isolations) v55.isolated_matters.push({ tid: t.tid, matter_id: x.matter_id, allowed: x.allowed, released_by: x.release?.requested_by ?? null });
        if (g.member_chain === "required") v55.member_chain_required.push(t.tid);
        for (const c of gov.confirmed(t)) if (c.action === "delete") v55.matter_confirmations.push({ tid: t.tid, ...c });
      }
      if (t.root_public_key_pem) v55.firm_roots.push({ tid: t.tid, pem: t.root_public_key_pem });
      for (const d of t.devices.values()) v55.devices.push({ tid: t.tid, device_id: d.cert.deviceId, uid: d.cert.memberId, sign_pub: d.cert.signPublicKeyPem, issuer: certIssuerOf(d.cert), ...(d.revoked_at ? { revoked_at: d.revoked_at } : {}) });
      for (const k of g.old_keys) v55.devices.push({ tid: t.tid, device_id: k.device_id, uid: k.uid, sign_pub: k.sign_pub, issuer: "firm_root", old: true, old_at: k.at });
      for (const anon of Object.keys(g.ai_block)) v55.ai_blocked_matters.push({ tid: t.tid, anon });
      for (const d of t.devices.values()) {
        if (d.revoked_at) revokedDevices.push({ tid: t.tid, device_id: d.cert.deviceId });
        else if (d.min_credential_iat) credentialCutoffs.push({ tid: t.tid, device_id: d.cert.deviceId, min_iat: d.min_credential_iat });
      }
      for (const id of t.preRevoked.keys()) revokedDevices.push({ tid: t.tid, device_id: id });
      for (const s of t.seatsByUser.values()) if (s.revoked_at) revokedSeats.push(s.sid);
      for (const sid of t.retired_seats ?? []) revokedSeats.push(sid);
      for (const m of t.anon.values()) matters.push({ ...m, tid: t.tid });
      for (const x of departedList(t)) departedMembers.push({ tid: t.tid, uid: x.uid });
      // 放宽类策略按当前吊销集重算管理员签名是否仍够门限（复核 S9B-07：与客户端 signers_insufficient 回退同一口径）
      const live = t.policy && Date.parse(t.policy.doc.expires_at) > now() ? t.policy : null;
      // 与客户端同一口径（复核 S9B-18）：证书按策略签发时刻核验（之后到期不影响已签的策略），只按吊销集重算
      const pol =
        live && (policyRelaxations(live.doc.body).length === 0 || adminCheck(t, policySigningBytes(live.doc), live.admin_signatures, new Date(Date.parse(live.doc.issued_at))).ok) ? live.doc.body : strictestTemplate();
      policies.push({
        tid: t.tid,
        l3a_standard_model: pol.l3a_standard_model,
        support_upload: pol.support_upload === "allow" ? "allow" : "deny",
        share_relay: pol.share_relay === "allow" ? "allow" : "deny",
      });
    }
    return { version: feedVersion, issued_at: iso(), revoked_devices: revokedDevices, revoked_seats: revokedSeats, matters, policies, suspended_devices: suspendedDevices(), device_credential_cutoffs: credentialCutoffs, departed_members: departedMembers, ...v55 };
  };

  // ═══ 第 44 批：账号、会话、设备、路由、用量入账、告警 ═══
  const sourceOf = (req: IncomingMessage) => String(req.socket.remoteAddress ?? "?");
  /** 未认证账号入口的限速（按来源与种类，每分钟）。 */
  const authWindow = new Map<string, { minute: number; n: number }>();
  const authAllowed = (source: string, kind: string, max: number): boolean => {
    const minute = Math.floor(now() / 60_000);
    if (authWindow.size > 50_000) for (const [k, w] of authWindow) if (w.minute !== minute) authWindow.delete(k);
    const k = `${kind}\u0000${source}`;
    const w = authWindow.get(k);
    if (!w || w.minute !== minute) {
      authWindow.set(k, { minute, n: 1 });
      return true;
    }
    return ++w.n <= max;
  };
  // ─── 第 62 批：短信验证码（注册、找回密码）与注册策略 ───
  /** 每个来源地址每小时发了几条（只在内存：重启清零，按小时窗口；与 authAllowed 同样按 TCP 来源）。 */
  const smsIpWindow = new Map<string, { hour: number; n: number }>();
  /**
   * 第 63 批安全审查：短信相关的来源计数按 IPv6 /64 聚合（同一前缀下换地址取之不尽）；IPv4 与 IPv4 映射地址照原样。
   */
  const smsSrc = (src: string): string => {
    if (!src.includes(":") || /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(src)) return src;
    const [head, tail] = src.split("%")[0]!.split("::");
    const h = head ? head.split(":") : [];
    const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
    const full = tail !== undefined ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
    return `${full.slice(0, 4).map((x) => x.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
  };
  const smsIpCount = (src0: string): number => {
    const src = smsSrc(src0);
    const w = smsIpWindow.get(src);
    return w && w.hour === Math.floor(now() / 3600_000) ? w.n : 0;
  };
  const smsIpNote = (src0: string): void => {
    const src = smsSrc(src0);
    const hour = Math.floor(now() / 3600_000);
    if (smsIpWindow.size > 50_000) for (const [k, w] of smsIpWindow) if (w.hour !== hour) smsIpWindow.delete(k);
    const w = smsIpWindow.get(src);
    if (!w || w.hour !== hour) smsIpWindow.set(src, { hour, n: 1 });
    else w.n += 1;
  };
  const smsFail = (code: SmsFailCode): CpError => new CpError(SMS_FAIL[code].status, code, SMS_FAIL[code].message);
  /** 发送前的频控（同号重发间隔、同号每日上限、来源每小时上限、全平台每日上限）：不通过即抛 429（第 63 批：计入每日统计的“被拦下”），通过不改任何状态。 */
  const smsBudget = (phoneMac: string, src: string | null): void => {
    try {
      smsBudgetCheck(phoneMac, src);
    } catch (e) {
      if (e instanceof CpError) smsStats.blocked(now(), e.code);
      throw e;
    }
  };
  const smsBudgetCheck = (phoneMac: string, src: string | null): void => {
    const t0 = now();
    reg.sweepCodes(t0);
    const today = dayOf(t0);
    const all = [...reg.smsCodes.values()];
    const mine = all.filter((c) => c.phone_mac === phoneMac);
    const last = mine.reduce((m, c) => Math.max(m, Date.parse(c.created_at)), 0);
    const wait = last ? Math.ceil((last + sms.resend_seconds * 1000 - t0) / 1000) : 0;
    if (wait > 0) throw new CpError(429, "sms_too_frequent", `刚发过验证码，请 ${wait} 秒后再获取`, { retry_after_s: wait });
    if (mine.filter((c) => dayOf(Date.parse(c.created_at)) === today).length >= sms.daily_limit_per_phone) throw new CpError(429, "sms_daily_limit", "这个手机号今天获取验证码的次数已达上限，请明天再试");
    if (src !== null && smsIpCount(src) >= sms.ip_hourly_limit) throw new CpError(429, "sms_ip_limit", "获取验证码过于频繁，请一小时后再试");
    if (all.filter((c) => dayOf(Date.parse(c.created_at)) === today).length >= sms.daily_total_limit) throw new CpError(429, "sms_daily_total_limit", "今天的验证码发送量已达上限，请明天再试或联系中软客服");
  };
  /**
   * 第 63 批：“查询型”拒绝（登录发码时手机号没注册 / 账号停用，注册、绑定发码时手机号已被占用）按来源（IPv6 按 /64）每小时计数，
   * 超过 SMS_PROBE_LIMIT 后这类拒绝一律改回 429 sms_probe_limit——防批量探测手机号是否注册。只拦“会泄露是否注册”的应答，
   * 正常发码不受影响（安全审查：原先先查上限再查号，同一出口 IP 下有人刷满后，整栋楼的人一小时内都收不到验证码）。只在内存。
   */
  const SMS_PROBE_LIMIT = 30;
  const smsProbeWindow = new Map<string, { hour: number; n: number }>();
  /** 返回调用方要 throw 的错误：没超上限时记一次并原样返回，超了返回 429。 */
  const smsProbeReject = (src0: string, err: CpError): CpError => {
    const src = smsSrc(src0);
    const hour = Math.floor(now() / 3600_000);
    if (smsProbeWindow.size > 50_000) for (const [k, w] of smsProbeWindow) if (w.hour !== hour) smsProbeWindow.delete(k);
    const w = smsProbeWindow.get(src);
    if (w && w.hour === hour && w.n >= SMS_PROBE_LIMIT) {
      smsStats.blocked(now(), "sms_probe_limit");
      return new CpError(429, "sms_probe_limit", "获取验证码过于频繁，请一小时后再试");
    }
    if (!w || w.hour !== hour) smsProbeWindow.set(src, { hour, n: 1 });
    else w.n += 1;
    return err;
  };
  /** dry-run 时这个用途的验证码能不能随应答返回（只有注册；用例与本机联调栈可放开全部）。 */
  const dryRunReveals = (purpose: SmsPurpose): boolean => purpose === "register" || o.sms?.dryRunRevealAll === true;
  /** 某用途此刻能不能用：能发送，且（真实发送，或 dry-run 下这个用途允许回码）。 */
  const smsPurposeUsable = (purpose: SmsPurpose): boolean => {
    const m = smsMode(sms, smsAllowDryRun, purpose);
    return m.ok && (m.mode === "live" || dryRunReveals(purpose));
  };
  const loginUsable = (): boolean => smsLoginAvailable(sms, smsAllowDryRun) && smsPurposeUsable("login");
  const PHONE_NOT_REGISTERED = "这个手机号还没有注册账号。新用户请先注册；已用邮箱注册的，请用密码登录后在“设置 → 账号”绑定手机号";
  /** 发送记录 + 每日统计（第 63 批：统计另记，记录只留最近 500 条）。 */
  const logSms = (e: Parameters<RegistrationBook["logSend"]>[0]): void => {
    reg.logSend(e);
    smsStats.send(Date.parse(e.at), e.purpose, e.result, e.code);
  };
  /** 记一条验证码（同号同用途更早的码作废）；test 记录只占额度，HMAC 取随机值、核对不到。 */
  const issueSmsCode = (purpose: SmsCodeRecord["purpose"], phoneMac: string, code: string | null): SmsCodeRecord => {
    for (const c of reg.smsCodes.values()) if (c.phone_mac === phoneMac && c.purpose === purpose && !c.used_at) c.superseded = true;
    const at = now();
    const rec: SmsCodeRecord = { id: newId("smc"), purpose, phone_mac: phoneMac, mac: "", created_at: iso(at), expires_at: iso(at + sms.ttl_minutes * 60_000), attempts: 0, used_at: code === null ? iso(at) : null, superseded: false };
    rec.mac = code === null ? randomBytes(32).toString("hex") : smsCodeMac(rec, code);
    reg.smsCodes.set(rec.id, rec);
    return rec;
  };
  /**
   * 核对并作废短信验证码（一次性；HMAC 恒定时间比较）。不对：本码失败次数 + 1 并落盘（请求随后失败，回滚不撤这一笔）；
   * 次数用完、过期、已用过或被新码取代的都不再接受。
   */
  const consumeSmsCode = (purpose: SmsPurpose, phone: string, input: unknown): void => {
    const pm = phoneMacOf(phone);
    const t0 = now();
    const mine = [...reg.smsCodes.values()].filter((c) => c.purpose === purpose && c.phone_mac === pm && !c.used_at && !c.superseded);
    const live = mine.filter((c) => Date.parse(c.expires_at) > t0 && c.attempts < sms.max_attempts);
    if (!live.length) {
      smsStats.verify(t0, "failed");
      if (mine.some((c) => Date.parse(c.expires_at) > t0 && c.attempts >= sms.max_attempts)) throw new CpError(400, "sms_code_attempts", "验证码输错次数过多，请重新获取");
      throw new CpError(400, "sms_code_expired", "验证码已过期或已使用，请重新获取");
    }
    const code = typeof input === "string" ? input.replace(/\s+/g, "") : "";
    const hit = /^\d{4,8}$/.test(code) ? live.find((c) => sameHexStr(c.mac, smsCodeMac(c, code))) : undefined;
    if (!hit) {
      for (const c of live) c.attempts += 1;
      const left = Math.max(0, sms.max_attempts - Math.max(...live.map((c) => c.attempts)));
      smsStats.verify(t0, left === 0 ? "exhausted" : "failed");
      persistNow();
      if (left === 0) throw new CpError(400, "sms_code_attempts", "验证码输错次数过多，请重新获取");
      throw new CpError(400, "sms_code_invalid", `验证码不正确（还可再试 ${left} 次）`, { attempts_left: left });
    }
    hit.used_at = iso();
    smsStats.verify(t0, "ok");
  };
  /** 注册策略（/v1/meta 对外公布，客户端据此决定显示哪些字段；旧云端没有这一段，客户端按旧流程走）。 */
  const registrationPolicy = () => {
    const set = catalog.settings;
    const reg0 = smsMode(sms, smsAllowDryRun, "register");
    const reset0 = smsMode(sms, smsAllowDryRun, "reset");
    return {
      mode: set.registration,
      invite_required: set.registration === "code",
      require_phone: set.phone_required === true,
      sms_available: reg0.ok,
      phone_reset: reset0.ok && smsPurposeUsable("reset"),
      // 第 63 批：手机号验证码登录、登录后绑定手机号（dry-run 下不回码的用途视为不可用）
      phone_login: loginUsable(),
      phone_bind: smsPurposeUsable("bind"),
      // 第 69 批：密码登录可填手机号（客户端据此把“邮箱”一栏写成“手机号或邮箱”；旧云端没有这一项）
      password_by_phone: true,
      sms: { code_length: sms.code_length, resend_seconds: sms.resend_seconds, ttl_minutes: sms.ttl_minutes },
    };
  };
  /** 打开“注册必须验证手机号”时（由关到开），短信通道须可用（否则谁都注册不了）。 */
  const assertPhonePolicy = (next: { phone_required?: boolean }, prev: { phone_required?: boolean }): void => {
    if (next.phone_required === true && prev.phone_required !== true && !smsMode(sms, smsAllowDryRun, "register").ok)
      throw new CpError(409, "sms_required_for_policy", "“注册必须验证手机号”要求短信通道可用：请先在短信设置里启用并配好凭据、签名与注册模板；或先关闭这一项再停用短信");
  };
  const uidOfAccount = (a: AccountRecord) => `usr_${a.tid.slice(4)}_${a.member_slug}`;
  // 第 74 批：离开名单的核对用到 uidOfAccount——在它定义之后才接到 persistNow 上
  departedSync = syncDepartedAll;
  // ─── 第 72 批（D-305，契约 §1～§2）：一个人（主账号）、多个工作空间（主账号 + 关联账号）───
  /** 主账号（人）：关联账号指向的主账号；主账号自身即人。 */
  const primaryOf = (a: AccountRecord): AccountRecord => (a.person ? (accounts.get(a.person) ?? a) : a);
  /** 这个人的全部工作空间：主账号 + 关联账号，个人空间在前、再按名称。 */
  const workspacesOf = (a: AccountRecord): AccountRecord[] => {
    const p = primaryOf(a);
    const list = [p, ...[...accounts.values()].filter((x) => x.person === p.aid)];
    const kindRank = (x: AccountRecord) => (tenants.get(x.tid) && kindOf(tenants.get(x.tid)!) === "personal" ? 0 : 1);
    const nameOf = (x: AccountRecord) => tenants.get(x.tid)?.name ?? x.tid.slice(4);
    return list.sort((x, y) => kindRank(x) - kindRank(y) || nameOf(x).localeCompare(nameOf(y), "zh") || x.created_at.localeCompare(y.created_at));
  };
  /** 两个账号是不是同一个人。 */
  const samePerson = (x: AccountRecord, y: AccountRecord): boolean => primaryOf(x).aid === primaryOf(y).aid;
  /** 这个人的邮箱 / 手机号（只在主账号上）。 */
  const emailOf = (a: AccountRecord): string | null => primaryOf(a).email;
  const phoneOfPerson = (a: AccountRecord): AccountPhone | null => primaryOf(a).phone ?? null;
  /** 对外账号视图：关联账号显示主账号的邮箱与打码手机号。 */
  const viewOf = (a: AccountRecord) => accountView(a, { org: orgOf(a.tid), email: emailOf(a), phone: phoneOfPerson(a)?.masked ?? null });
  /** 这个人有没有可用的工作空间（找回密码、发登录码按人判断）。 */
  const personActive = (a: AccountRecord): boolean => !personBlocked(a) && workspacesOf(a).some((x) => x.status === "active" && tenants.has(x.tid));
  /** 这个人全部工作空间账号的 aid（改密码、找回密码撤会话按人）。 */
  const personAids = (a: AccountRecord): Set<string> => new Set(workspacesOf(a).map((x) => x.aid));
  const workspaceOf = (x: AccountRecord) => {
    const t = tenants.get(x.tid);
    // member_slug（不敏感，同证书 memberId 的后半）：内核据此精确判断这台电脑上有没有这个工作空间的档案（共用电脑上同团队另一位同事的档案不会被误认）
    return { aid: x.aid, tid: x.tid, member_slug: x.member_slug, kind: t ? kindOf(t) : ("team" as const), name: t?.name ?? x.tid.slice(4), role: x.role, ...(t && kindOf(t) === "team" ? { member_device_policy: policyOf(t) } : {}) };
  };
  const workspaceItem = (x: AccountRecord, cur: AccountRecord) => ({ ...workspaceOf(x), status: x.status, ...(x.disabled_by ? { disabled_by: x.disabled_by } : {}), ...(x.disabled_kind ? { disabled_kind: x.disabled_kind } : {}), current: x.aid === cur.aid });
  const guideOf = (a: AccountRecord) => {
    const p = primaryOf(a);
    // 第 75 批（复评 P1-4）：五步按账号记（steps：已完成的步骤键，按固定顺序）与看过导览的时刻；旧字段口径不变
    const steps = GUIDE_STEP_KEYS.filter((k) => !!p.onboarding?.steps?.[k]);
    return { completed_at: p.onboarding?.completed_at ?? null, dismissed_at: p.onboarding?.dismissed_at ?? null, steps, tour_seen_at: p.onboarding?.tour_seen_at ?? null };
  };
  /** 登录 / 注册 / me / 切换应答新增的三项（契约 §2.1）；上手状态的正式位置是 person.onboarding（与设备 onboarding 不撞名，见契约变更记录）。 */
  const workspaceFields = (a: AccountRecord) => {
    const p = primaryOf(a);
    // 第 74 批（D-329）：exit_studio_trial = 若现在离开团队、云端开的个人工作室带不带试用（他自己的信息；律师端据此如实写去处）
    return { person: { aid: p.aid, name: p.name, phone_masked: p.phone?.masked ?? null, onboarding: guideOf(a), exit_studio_trial: exitStudioTrial(p) }, workspace: workspaceOf(a), workspaces: workspacesOf(a).map((x) => workspaceItem(x, a)) };
  };
  /**
   * 第 68 批（V42）：本人用量的分母（“套餐与用量”大数字、明细每行、翻页共用一个）：个人上限（设了或套餐对个人生效）> 单席位律所的总额度（含加量）> 每席位额度。
   */
  const personalDenom = (q: QuotaState, ctx: QuotaCtx, uid: string): number => {
    const ml = memberLimitOf(ctx, uid, q);
    return Math.max(1, ml.limit ?? (ctx.seats <= 1 ? totalsOf(q, ctx).total : seatUnits(ctx)));
  };
  const orgOf = (tid: string) => ({ slug: tid.slice(4), name: tenants.get(tid)?.name ?? tid.slice(4) });
  // 第 68 批（V42，D-295）：每个账号的电脑数上限一律由云端配置决定（账号单独设的 > 套餐的 > 缺省），个人账号与多人律所同一口径；
  // 满了不自动挤掉旧电脑（第 66 批 D-293 的滚动吊销取消），由律师在客户端登录页或云端控制台移除一台。PERSONAL_DEVICE_HARD_CAP 只作防滥用的封顶
  const deviceLimitOf = (a: AccountRecord): number => {
    const t = tenants.get(a.tid);
    const configured = a.device_limit ?? (t ? planFor(t).device_limit : catalog.settings.default_device_limit);
    return Math.max(1, Math.min(t && personalAuto(t) ? PERSONAL_DEVICE_HARD_CAP : MAX_DEVICES_PER_ACCOUNT, configured));
  };
  // ─── 第 66 批（V40，D-292）：个人账号换电脑直接登录 ───
  const AUTO_ENROLL_FRESH_MS = 10 * 60_000;
  const AUTO_ENROLL_BURST = { windowMs: 24 * 3600_000, max: 3 };
  const ACCOUNT_DEVICE_CERT_DAYS = 365;
  /** 签名者有没有账号设备签发钥（没有 = 个人账号新电脑仍走批准）。 */
  const accountCa = () => (signer.issueAccountDeviceCert ? (signer.publicKeys().account_device_ca ?? null) : null);
  const deviceRecoveryCa = () => o.deviceCredentialRecovery === false ? null : accountCa();
  /** 个人租户：标记为 true 且眼下仍是个人形状；形状不再成立（多了成员、发了成员邀请）即永久转回 false（恢复批准流程）。 */
  // 第 72 批（D-305）：personalOf 不再按形状翻转——只读显式的 kind（personalShape 只在存量定型时用一次）
  const personalOf = (t: TenantRecord): boolean => kindOf(t) === "personal";
  /** 第 72 批（D-304）：这个工作空间的新电脑由账号签发钥直接登记（个人空间恒为 auto；团队缺省 auto，可改为 approve）。 */
  const autoPolicyOf = (t: TenantRecord): boolean => kindOf(t) === "personal" || policyOf(t) === "auto";
  /**
   * 这家律所的新电脑能不能由控制面直接签发：签名者有账号设备签发钥、律所根与律所公钥包都已登记，且是个人空间或成员电脑策略为 auto 的团队（第 72 批，D-304）。
   * 账号签发钥签的电脑照旧不能做律所根动作（requireAdmin），也不进团队共享（内核按律所根签发认）。
   */
  const autoEnrollReady = (t: TenantRecord): boolean => !!accountCa() && !!t.root_public_key_pem && !!t.firm_bundle && autoPolicyOf(t);
  /** 个人空间且新电脑直接登记（电脑数封顶 20、/v1/auth/me 的 personal 用这个口径，与第 66 批一致）。 */
  const personalAuto = (t: TenantRecord): boolean => autoEnrollReady(t) && personalOf(t);
  /** 设备证书的信任锚：律所根 +（登记过的）账号设备签发钥。团队功能另外只认律所根（requireAdmin、adminCheck、入组批准）。 */
  const certAnchorsOf = (t: TenantRecord) => ({ root: t.root_public_key_pem, accountCa: t.account_device_ca?.public_key_pem ?? null });
  /** 该账号下一台电脑的编号：1..max 里第一个从未用过的（吊销过的编号不再复用）。 */
  const nextDeviceId = (t: TenantRecord, a: AccountRecord, max: number): string | null => {
    const fs = t.tid.slice(4);
    const used = new Set([...accountDevices(a).map((d) => accountDeviceIndex(fs, a.member_slug, d.cert.deviceId)), ...[...t.preRevoked.keys()].map((id) => accountDeviceIndex(fs, a.member_slug, id))]);
    for (const jr of t.joinRequests.values()) if (jr.member_slug === a.member_slug && (jr.status === "pending" || jr.status === "approved")) used.add(accountDeviceIndex(fs, a.member_slug, jr.device_id));
    let n = 1;
    while (used.has(n) && n <= max) n += 1;
    return n > max ? null : accountDeviceId(fs, a.member_slug, n);
  };
  /** 律所公钥包：须由本所律所根签名（恢复托管公钥 + 根签名，公开数据）；已有的不覆盖。 */
  const storeFirmBundle = (t: TenantRecord, fb: unknown): boolean => {
    if (t.firm_bundle || !t.root_public_key_pem || !fb || typeof fb !== "object") return false;
    const x = fb as FirmBundle;
    let ok = false;
    try {
      ok = typeof x.recovery_public_key_pem === "string" && typeof x.sig === "string" && verifyBytes(t.root_public_key_pem, firmBundleBytes(t.tid, t.root_public_key_pem, x.recovery_public_key_pem), x.sig);
    } catch {
      ok = false;
    }
    if (ok) t.firm_bundle = { recovery_public_key_pem: x.recovery_public_key_pem, sig: x.sig };
    return ok;
  };
  /** 记一次登录或新电脑登记（至多 20 条）：只记平台、版本、设备编号与粗粒度网段。 */
  const noteLogin = (a: AccountRecord, req: IncomingMessage, kind: LoginRecord["kind"], deviceId: string | null, client: unknown): LoginRecord => {
    const c = clientInfo(client);
    const rec: LoginRecord = { at: iso(), kind, device_id: deviceId, platform: c.platform, version: c.version, net: coarseNet(sourceOf(req)) };
    a.logins = [rec, ...(a.logins ?? [])].slice(0, 20);
    // 第 75 批（V49，A3 §3.6）：第一次在电脑上登录 / 新电脑自动登记——只写一次（登录记录只留 20 条，上手漏斗要这一步）
    if (deviceId && !a.milestones?.desktop_first_at) a.milestones = { ...(a.milestones ?? {}), desktop_first_at: rec.at };
    return rec;
  };
  /** 新电脑自动登记的风控：24 小时内已自动登记 3 台（再来就是第 4 台）、或 1 小时内从 3 个以上网段登录——暂停，要短信验证码确认。 */
  const enrollRisk = (a: AccountRecord, net: string): "burst" | "multi_region" | null => {
    const t0 = now();
    const ls = a.logins ?? [];
    if (ls.filter((x) => x.kind === "enroll" && t0 - Date.parse(x.at) < AUTO_ENROLL_BURST.windowMs).length >= AUTO_ENROLL_BURST.max) return "burst";
    const nets = new Set(ls.filter((x) => t0 - Date.parse(x.at) < 3600_000).map((x) => x.net));
    nets.add(net);
    return nets.size >= 3 ? "multi_region" : null;
  };
  const liveNewDeviceRequests = (a: AccountRecord) => (a.new_device_requests ?? []).filter((x) => now() - Date.parse(x.at) < AUTO_ENROLL_FRESH_MS);
  /**
   * V55 恢复第 8 项：本人打开了“新电脑先在已登录的电脑上确认”——没确认过的设备密钥一律不签证书。按公钥摘要认，换一副密钥就是另一次请求；
   * 两边各显示同一个 6 位登录确认码，免得点错别人的请求。短信验证码不能绕过（要防的正是密码、号码落到别人手里）；
   * 电脑都不在了的，由客服核验身份后关掉这个开关。
   */
  const newDeviceGate = (a: AccountRecord, deviceId: string, signPub: string, platform: string | null, net: string): void => {
    if (!a.new_device_confirm) return;
    const key = createHash("sha256").update(signPub).digest("hex");
    const rows = liveNewDeviceRequests(a);
    let r = rows.find((x) => x.key_sha === key);
    if (r?.state === "allowed" && r.device_id === deviceId) return;
    if (!r || r.device_id !== deviceId) {
      if (rows.length >= 5) throw new CpError(429, "rate_limited", "等待确认的新电脑太多：请 10 分钟后再试");
      r = { id: newId("ndr"), key_sha: key, code: String(randomInt(1_000_000)).padStart(6, "0"), device_id: deviceId, platform, net, at: iso(), state: "pending" };
      a.new_device_requests = [r, ...rows.filter((x) => x.key_sha !== key)];
      addAlert({ kind: "device_flag", level: "warn", tid: a.tid, aid: a.aid, provider: null, pct: null, message: `${emailOf(a) ?? a.name} 的账号有一台新电脑想登录（网段 ${net}），等本人在已登录的电脑上确认` });
      persistNow();
    }
    if (r.state === "denied") throw new CpError(403, "device_enroll_hold", "这次登录在已登录的电脑上被点了“不是我”，没有放行。如果是点错了，请返回重新登录", { reason: "denied_on_device", sms_available: false, phone_masked: null });
    throw new CpError(403, "device_enroll_hold", "这个账号打开了“新电脑先确认”：请在已登录的那台电脑上打开“设置 → 账号”，核对下面的登录确认码后点“是我”，再回到这里继续", { reason: "confirm_on_device", sms_available: false, phone_masked: null, confirm_code: r.code });
  };
  const accountDevices = (a: AccountRecord): DeviceRecord[] => [...(tenants.get(a.tid)?.devices.values() ?? [])].filter((d) => d.cert.memberId === uidOfAccount(a));
  const liveSessionsOf = (aid: string) => [...sessions.values()].filter((x) => x.aid === aid && sessionLive(x, now()));
  /** 第 72 批（验收 Q-1）：会话最近活动 = 内存里的最近核对与持久的 last_seen_at 取最近者。 */
  const sessionSeenAt = (x: SessionRecord): number => Math.max(sessionSeen.get(x.sid) ?? 0, Date.parse(x.last_seen_at) || 0);
  const sessionViewOf = (x: SessionRecord, cur: string | null) => ({ ...sessionView(x, cur), last_seen_at: new Date(sessionSeenAt(x)).toISOString() });
  /**
   * 第 72 批（验收 Q-1）：电脑“最近使用” = 这台电脑最近一次真实活动——它上面的会话核对（aid 给了只看这个账号的）、设备签名请求、网关计量里这台的最近一条，取最近者。
   * 原来只取会话 last_seen_at（按小时才续写，网关调用也不更新），正在用的电脑会显示成很久没用、被“预选最久没用的”选中而打断任务。
   */
  // 第 72 批（F6 真实复测）：“最近使用”只算真实使用——这台电脑最近一次 AI 调用（网关计量）、在这台电脑上登录 / 会话建立的时刻；
  // **不算**客户端每 2 分钟一次的会话核对与设备签名的后台同步（原口径把它们算进来，闲置的电脑永远是“刚刚用过”，两台打平时
  // 按顺序预选了正在跑任务的那台——正是 Q-1 要避免的）。会话核对与设备签名仍记在内存里，只用于会话视图的“在线”判断。
  const deviceLastActive = (tid: string, deviceId: string, aid: string | null): string | null => {
    let best = 0;
    const u = book.deviceLastAt(tid, deviceId);
    if (u) best = Math.max(best, Date.parse(u) || 0);
    for (const x of sessions.values()) if (x.device_id === deviceId && (aid ? x.aid === aid : accounts.get(x.aid)?.tid === tid)) best = Math.max(best, Date.parse(x.created_at) || 0);
    const owners = aid ? [accounts.get(aid)] : [...accounts.values()].filter((y) => y.tid === tid);
    for (const a of owners) for (const l of a?.logins ?? []) if (l.device_id === deviceId) best = Math.max(best, Date.parse(l.at) || 0);
    return best > 0 ? new Date(best).toISOString() : null;
  };
  /**
   * 第 72 批（验收 Q-7）：把会话绑到一台电脑——同一账号在这台电脑上的其它桌面会话以 replaced 收回（一台电脑一个账号只留一个有效桌面会话；
   * 原来只在“登录时直接绑”收回，经 onboarding / 登记 / 席位令牌之后才绑的会话会在同一台电脑上越积越多）。
   */
  const bindSession = (x: SessionRecord, deviceId: string): void => {
    x.device_id = deviceId;
    // 第 75 批（V49，A3 §3.6）：桌面会话第一次绑到电脑 = 第一次在电脑上登录（创始电脑登记、登录后登记、新电脑自动登记都经这里）；只写一次
    if (x.kind === "desktop") {
      const a = accounts.get(x.aid);
      if (a && !a.milestones?.desktop_first_at) a.milestones = { ...(a.milestones ?? {}), desktop_first_at: iso() };
    }
    if (x.kind === "desktop") for (const y of sessions.values()) if (y !== x && y.aid === x.aid && y.device_id === deviceId && y.kind === "desktop" && !y.revoked_at) Object.assign(y, { revoked_at: iso(), revoked_reason: "replaced" });
    feedVersion += 1;
  };
  /**
   * 第 71 批（V45，D-298）：电脑数上限的口径是“同时登录的电脑”——未移除、且有有效桌面会话的电脑才占名额。
   * 已退出登录的电脑（会话被撤销或过期）不占名额，资料仍在那台电脑上，回来重新登录即可。except = 正在判定的这台不算。
   */
  const signedInDevices = (a: AccountRecord, except: string | null = null): DeviceRecord[] => {
    const t0 = now();
    const on = new Set<string>();
    for (const x of sessions.values()) if (x.aid === a.aid && x.kind === "desktop" && x.device_id && sessionLive(x, t0)) on.add(x.device_id);
    return accountDevices(a).filter((d) => !d.revoked_at && d.cert.deviceId !== except && on.has(d.cert.deviceId));
  };
  /** 第 71 批（D-298）：已登记（未移除）电脑的封顶——防止无限登记；到封顶时只能移除一台（个人账号 20、团队成员 9）。 */
  const registeredCapOf = (a: AccountRecord): number => {
    const t = tenants.get(a.tid);
    return t && personalAuto(t) ? PERSONAL_DEVICE_HARD_CAP : MAX_DEVICES_PER_ACCOUNT;
  };
  /** 第 71 批（D-298）：这台电脑（新电脑 except = null）此刻能不能再占一个名额；不能时给出原因（同时登录已满 / 登记数封顶）。 */
  const deviceRoomOf = (a: AccountRecord, except: string | null): "ok" | "signed_in" | "registered" => {
    const registered = accountDevices(a).filter((d) => !d.revoked_at && d.cert.deviceId !== except).length;
    if (except === null && registered >= registeredCapOf(a)) return "registered";
    return signedInDevices(a, except).length >= deviceLimitOf(a) ? "signed_in" : "ok";
  };
  /** 第 71 批（D-298）：自动登记等签名服务期间按账号加锁（原来先判定、再等签名、再写入——两台新电脑同时登记会超额且撞同一设备编号）。 */
  const enrollingAccounts = new Set<string>();
  /**
   * 第 71 批（D-298）：让这个账号的一台电脑退出登录——撤销它上面的桌面会话（原因 signed_out），订阅版本前进，网关随即暂停它的 AI 调用；
   * 不吊销设备证书、不动那台电脑上的资料：之后在那台电脑上重新登录即可（届时同时登录已满会再请本人选一台）。返回撤销的会话数。
   */
  const signOutDevice = (a: AccountRecord, deviceId: string, reason: "signed_out" | "signed_out_admin" | "signed_out_support" = "signed_out"): number => revokeSessions((x) => x.aid === a.aid && x.device_id === deviceId, reason);
  /**
   * 第 69 批（V43，D-297）：电脑数已满时给律师选“移除哪一台”的那份列表——只靠“第 n 台、某日登记”认不出是哪台电脑。
   * 每台补上：平台（取这个账号在那台电脑上最近一次会话报的 platform）、最近使用的时刻（会话 last_seen_at，比只到日的 client_seen_on 细）、
   * 是否正在登录（有有效会话：移除会让那台电脑立即退出）。按最近使用从新到旧排；不含 IP、网段等定位信息。
   */
  const deviceSummaries = (a: AccountRecord, devs: DeviceRecord[]) => {
    const t0 = now();
    const mine = [...sessions.values()].filter((x) => x.aid === a.aid && x.device_id);
    return devs
      .map((d) => {
        const ss = mine.filter((x) => x.device_id === d.cert.deviceId).sort((x, y) => y.last_seen_at.localeCompare(x.last_seen_at));
        const last = ss[0];
        return {
          device_id: d.cert.deviceId,
          // 第 70 批（V44）：律师起的名字（没起过为 null，客户端按电脑类型 + 第几台写）
          name: d.name ?? null,
          registered_at: d.registered_at,
          client_version: d.client_version ?? null,
          last_seen_on: d.client_seen_on ?? null,
          platform: last?.client.platform ?? null,
          last_seen_at: deviceLastActive(a.tid, d.cert.deviceId, a.aid),
          session: ss.some((x) => sessionLive(x, t0) && x.kind === "desktop") ? ("active" as const) : ("none" as const),
          // 第 71 批（V45，D-298）：登录中（占名额）/ 已退出登录（资料还在那台电脑上，可再登录）/ 已移除（不能再用这个账号）
          state: d.revoked_at ? ("revoked" as const) : ss.some((x) => sessionLive(x, t0) && x.kind === "desktop") ? ("signed_in" as const) : ("signed_out" as const),
          // 第 71 批：最近一次被让出登录的时刻与原因（signed_out = 本人在别的电脑上选了让它退出），律师端与控制台据此写清楚“为什么退出了”
          signed_out_at: last && last.revoked_reason === "signed_out" && !ss.some((x) => sessionLive(x, t0)) ? last.revoked_at : null,
        };
      })
      // 登录中的在前，再按最近使用从新到旧
      .sort((x, y) => (x.state === "signed_in" ? 0 : 1) - (y.state === "signed_in" ? 0 : 1) || (y.last_seen_at ?? y.last_seen_on ?? y.registered_at ?? "").localeCompare(x.last_seen_at ?? x.last_seen_on ?? x.registered_at ?? ""));
  };
  /** 暂停的设备：要求账号登录的律所里，设备所属成员没有账号、账号停用，或这台设备上没有有效的桌面会话。 */
  const suspendedDevices = (): { tid: string; device_id: string }[] => {
    const out: { tid: string; device_id: string }[] = [];
    const t0 = now();
    const liveDev = new Set<string>();
    // 第 71 批（安全审查 S-03）：被让出（signed_out*）而之后没有新会话的电脑——在不要求账号登录的律所里也暂停，否则让出停不掉它的 AI
    const signedOut = new Set<string>();
    for (const x of sessions.values()) {
      const acc = accounts.get(x.aid);
      if (!x.device_id || !acc) continue;
      const key = `${acc.tid}\u0000${x.device_id}`;
      // 安全审查 S-02：只有桌面会话算“这台电脑在登录”（网页会话的种类是客户端自报的，不能让它替电脑续命）
      if (x.kind === "desktop" && sessionLive(x, t0) && acc.status === "active") liveDev.add(key);
      else if (x.revoked_at && typeof x.revoked_reason === "string" && x.revoked_reason.startsWith("signed_out")) signedOut.add(key);
    }
    for (const t of tenants.values()) {
      for (const d of t.devices.values()) {
        if (d.revoked_at || d.cert.role === "node") continue;
        // 第 46 批：账号被停用的成员，设备在任何律所都暂停（不只要求账号登录的律所；网关 15 秒内随订阅生效）
        const acc = accountOfMember(t.tid, d.cert.memberId);
        const key = `${t.tid}\u0000${d.cert.deviceId}`;
        if (t.accounts_required === true ? !liveDev.has(key) : acc?.status === "disabled" || (!!acc && personBlocked(acc)) || (signedOut.has(key) && !liveDev.has(key))) out.push({ tid: t.tid, device_id: d.cert.deviceId });
      }
    }
    return out;
  };
  /** 会话到期是按时间发生的：每 10 分钟看一次有没有新到期的，有就让订阅版本前进（网关据此暂停对应设备）。 */
  let lastSuspendedSig = "";
  const suspendSweep = setInterval(() => {
    whenIdle(() => {
      const sig = suspendedDevices().map((d) => `${d.tid}/${d.device_id}`).sort().join(",");
      if (sig !== lastSuspendedSig) {
        lastSuspendedSig = sig;
        feedVersion += 1;
      }
    });
  }, 600_000);
  suspendSweep.unref();
  /**
   * 第 71 批（V45，根因 R3）：签名服务没有账号设备签发钥时，个人账号的新电脑无法直接登记（线上 1.5.0 就是这样，律师在“等批准”里走不出来）。
   * 启动时检查一次：缺钥就在“告警”里留一条严重告警（同一条没确认之前不重复加），运维登录控制台第一眼看得到。
   */
  setTimeout(() => whenIdle(() => {
    if (accountCa()) return;
    const msg = "签名服务没有账号设备签发钥：个人账号的新电脑无法直接登录（会退化成等另一台电脑批准）。请按运维手册“补账号设备签发钥”处理后重启 kwl@cp-signer 与 kwl@control-plane";
    // 安全审查 O-7：没确认的不重复加；确认过的 7 天内也不再加（每次重启都来一条会淹没别的告警）
    if (alerts.some((x) => x.kind === "anomaly" && x.message === msg && (!x.acked_at || now() - Date.parse(x.at) < 7 * DAY_MS))) return;
    addAlert({ kind: "anomaly", level: "critical", tid: null, aid: null, provider: null, pct: null, message: msg });
  }), 0).unref?.();
  const addAlert = (a: Omit<AlertRecord, "id" | "at" | "acked_at" | "acked_by">): void => {
    alerts.unshift({ id: newId("alr"), at: iso(), acked_at: null, acked_by: null, ...a });
    if (alerts.length > 500) alerts.length = 500;
  };
  const newSession = (a: { aid: string }, kind: SessionRecord["kind"], deviceId: string | null, client: unknown): { token: string; rec: SessionRecord } => {
    const { sid, secret, token } = newSessionToken();
    const t0 = now();
    // 同一账号的会话至多 20 个（最旧的先失效）
    const mine = [...sessions.values()].filter((x) => x.aid === a.aid && !x.revoked_at).sort((x, y) => x.created_at.localeCompare(y.created_at));
    for (const x of mine.slice(0, Math.max(0, mine.length - 19))) Object.assign(x, { revoked_at: iso(t0), revoked_reason: "too_many_sessions" });
    // 同一台设备只留一个有效桌面会话（重新登录即替换）
    if (deviceId) for (const x of mine) if (x.device_id === deviceId && x.kind === "desktop") Object.assign(x, { revoked_at: iso(t0), revoked_reason: "replaced" });
    const st = isStaffId(a.aid);
    const rec: SessionRecord = { sid, aid: a.aid, secret_hash: sha256Hex(secret), kind, device_id: deviceId, created_at: iso(t0), last_seen_at: iso(t0), idle_expires_at: iso(t0 + (st ? STAFF_SESSION_IDLE_MS : SESSION_IDLE_MS[kind])), abs_expires_at: iso(t0 + (st ? STAFF_SESSION_ABS_MS : SESSION_ABS_MS[kind])), revoked_at: null, revoked_reason: null, client: clientInfo(client), ...(st ? { reauth_until: null } : {}) };
    sessions.set(sid, rec);
    // 人员会话与设备无关：不让网关订阅版本前进
    if (!st) feedVersion += 1;
    return { token, rec };
  };
  /** 请求里的会话（桌面：x-kwl-session；网页：Authorization: Bearer）；required = 没有即 401。 */
  const sessionOf = (req: IncomingMessage, required: boolean): { s: SessionRecord; a: AccountRecord } | null => {
    const h = req.headers["x-kwl-session"] ?? (typeof req.headers.authorization === "string" ? /^Bearer\s+(kws1\..+)$/i.exec(req.headers.authorization)?.[1] : undefined);
    if (h === undefined) {
      if (required) throw new AuthError(401, "session_required", "请先登录");
      return null;
    }
    const pt = parseSessionToken(Array.isArray(h) ? h[0] : h);
    const x = pt ? sessions.get(pt.sid) : undefined;
    if (!pt || !x || !sameHexStr(x.secret_hash, sha256Hex(pt.secret))) throw new AuthError(401, "session_invalid", "登录已失效，请重新登录");
    // 第 71 批（D-298）：被本人在别的电脑上选了“退出登录”——如实说原因（不是过期、也不是故障），资料都还在这台电脑上
    if (x.revoked_at && x.revoked_reason === "signed_out") throw new AuthError(401, "session_signed_out", "这个账号在另一台电脑上登录，这台电脑已退出登录；资料都还在，重新登录即可继续");
    // 安全审查 S-06：律所管理员、客服替本人让出的，说清是谁（不说成“在另一台电脑上登录”）
    if (x.revoked_at && x.revoked_reason === "signed_out_admin") throw new AuthError(401, "session_signed_out_admin", "律所管理员让这台电脑退出了登录；资料都还在，重新登录即可继续");
    if (x.revoked_at && x.revoked_reason === "signed_out_support") throw new AuthError(401, "session_signed_out_support", "客服协助让这台电脑退出了登录；资料都还在，重新登录即可继续");
    // 第 72 批（U-1）：被团队管理员移出 / 本人退出团队——如实说原因，不说成“登录已过期”；本人的其他工作空间不受影响
    if (x.revoked_at && x.revoked_reason === "team_removed") throw new AuthError(401, "session_team_removed", "你已被移出这个团队：团队空间不能再用了，你的其他工作空间不受影响");
    if (x.revoked_at && x.revoked_reason === "team_left") throw new AuthError(401, "session_team_left", "你已退出这个团队：团队空间不能再用了，你的其他工作空间不受影响");
    if (!sessionLive(x, now())) throw new AuthError(401, "session_expired", "登录已过期，请重新登录");
    if (isStaffId(x.aid)) throw new AuthError(403, "member_only", "平台人员账号不能使用律师端功能");
    const a = accounts.get(x.aid);
    if (!a) throw new AuthError(401, "session_invalid", "登录已失效，请重新登录");
    if (a.status !== "active") throw new AuthError(403, "account_disabled", "账号已停用，请联系管理员");
    // 第 72 批（安全审查 P2-2）：平台停用了这个人的主账号 = 停用这个人——他在别的工作空间的会话同样不能用
    if (a.person && personBlocked(a)) throw new AuthError(403, "account_disabled", "账号已停用，请联系管理员");
    // 续期：空闲到期往后推；按小时落盘（不让每个请求都整份重写状态）
    const t0 = now();
    // 第 72 批（验收 Q-1）：会话最近一次核对按 2 分钟粒度记在内存（不进状态比对、随下一次正常落盘写出）；持久字段 last_seen_at 仍按小时续写（连带空闲期续期）
    if (t0 - (sessionSeen.get(x.sid) ?? 0) >= 120_000 || t0 - (sessionSeen.get(x.sid) ?? 0) < 0) sessionSeen.set(x.sid, t0);
    if (t0 - Date.parse(x.last_seen_at) > 3600_000) {
      x.last_seen_at = iso(t0);
      x.idle_expires_at = iso(Math.min(t0 + SESSION_IDLE_MS[x.kind], Date.parse(x.abs_expires_at)));
    }
    return { s: x, a };
  };
  const revokeSessions = (pred: (x: SessionRecord) => boolean, reason: string): number => {
    let n = 0;
    for (const x of sessions.values())
      if (!x.revoked_at && pred(x)) {
        Object.assign(x, { revoked_at: iso(), revoked_reason: reason });
        n += 1;
      }
    // 过期与吊销超过 30 天的会话清掉
    for (const [k, x] of sessions) if ((x.revoked_at && Date.parse(x.revoked_at) + 30 * DAY_MS < now()) || Date.parse(x.abs_expires_at) + 30 * DAY_MS < now()) sessions.delete(k);
    if (n) feedVersion += 1;
    return n;
  };
  /**
   * 账号生成的认领（主文 §2.2）：创始 = 登记律所根；成员 = 新设备入组（预先分配设备编号）。同一账号同一种类只留一份，重新登录即换新凭据。
   */
  const accountClaim = (t: TenantRecord, a: AccountRecord, kind: "founder" | "member", deviceId?: string): { activation_id: string; claim_secret: string } => {
    for (const r of t.activations.values())
      if (r.via_account === a.aid && r.kind === kind && (r.status === "claimed" || r.status === "open")) {
        r.status = "revoked";
        for (const jr of t.joinRequests.values()) if (jr.activation_id === r.id && jr.status === "pending") Object.assign(jr, { status: "withdrawn", decided_at: iso(), decided_by: "account_relogin" });
      }
    const secret = newClaimSecret();
    const at = now();
    const rec: ActivationRecord = {
      id: newRecordId("act"),
      // 没有可兑换的码：MAC 取一个随机值（码索引里查不到）
      code_mac: randomBytes(32).toString("hex"),
      kind,
      member: { slug: a.member_slug, name: a.name, role: a.role },
      created_at: iso(at),
      expires_at: iso(at + 7 * DAY_MS),
      created_by: `account:${a.aid}`,
      status: "claimed",
      claim_hash: claimSecretHash(secret),
      claimed_at: iso(at),
      consumed_at: null,
      join_attempts: 0,
      first_claimed_at: iso(at),
      redeem_count: 1,
      via_account: a.aid,
      ...(deviceId ? { device_id: deviceId } : {}),
    };
    t.activations.set(rec.id, rec);
    return { activation_id: rec.id, claim_secret: secret };
  };
  /**
   * 登录后这台电脑该做什么（主文 §2.2 Onboarding）。dev = 已激活且请求带了有效设备签名的本机设备。
   * issueClaim = false（第 47 批：网页控制台的登录）：只报状态、不生成认领凭据——网页登录不是一台要入组的电脑，
   * 生成新凭据会按“同一账号同一种类只留一份”把这个账号正在等批准的新电脑申请撤掉（真实走查：律师在网页控制台登录后，第二台电脑的申请从管理员那里消失）。
   */
  const onboardingOf = (a: AccountRecord, dev: DeviceRecord | null, issueClaim = true): Onboarding => {
    const t = tenantOf(a.tid);
    const firm = orgOf(t.tid);
    const member = { slug: a.member_slug, name: a.name, role: a.role };
    const devs = accountDevices(a);
    const live = devs.filter((d) => !d.revoked_at);
    const limit = deviceLimitOf(a);
    // 第 71 批（V45，D-298）：devices_used = 此刻登录中的电脑数（占名额的口径）；devices_registered = 登记过且未移除的电脑数
    const base = { tid: t.tid, firm, member, devices_used: signedInDevices(a).length, devices_registered: live.length, device_limit: limit };
    const liveList = () => deviceSummaries(a, live);
    // 第 68 批（V42，D-294）：签名的设备是这个账号的 → ready；是同一台电脑上别的账号的档案 → 不再回 device_mismatch，按这个账号自己的设备策略给出。
    // 第 71 批（D-298）：已登记的电脑重新登录也要占名额——别的电脑同时登录已满时不直接 ready，给出列表由本人选一台退出登录（limit_kind = signed_in）
    if (dev && dev.cert.memberId === uidOfAccount(a) && dev.cert.deviceId.length > 0) {
      if (issueClaim && deviceRoomOf(a, dev.cert.deviceId) !== "ok") return { state: "device_limit", ...base, limit_kind: "signed_in", this_device: dev.cert.deviceId, devices: liveList() };
      return { state: "ready", ...base, device_id: dev.cert.deviceId };
    }
    if (!t.root_public_key_pem) {
      if (a.role !== "admin") return { state: "waiting_founder", ...base };
      if (!issueClaim) return { state: "needs_founder_setup", ...base };
      return { state: "needs_founder_setup", ...base, claim: { kind: "founder", tid: t.tid, firm, member, ...accountClaim(t, a, "founder") } };
    }
    // 第 71 批（D-298）：新电脑——同时登录已满（选一台退出登录或移除）或登记数封顶（只能移除）时给出列表
    const room = deviceRoomOf(a, null);
    if (room !== "ok") return { state: "device_limit", ...base, limit_kind: room, devices: liveList() };
    // 第 66 批（V40，D-292）：个人账号——不等另一台电脑批准：由控制面用账号设备签发钥直接签（POST /v1/auth/devices/enroll）；台数按云端配置的上限（D-295）
    if (autoEnrollReady(t)) {
      const nextId = nextDeviceId(t, a, PERSONAL_DEVICE_NUMBER_MAX);
      if (!nextId) return { state: "device_limit", ...base, limit_kind: "registered", devices: liveList() };
      return { state: "needs_device_auto", ...base, personal: true, ...(issueClaim ? { device_id: nextId } : {}) };
    }
    // 第 71 批（根因 R3）：个人账号而云端没有账号设备签发钥（线上 1.5.0 的配置缺口）——原来退化成“等另一台电脑批准”；
    // 这个账号没有别的未移除电脑时无人可批（试用 1 台、移除唯一旧电脑之后的死路）。如实说明，不让律师空等（控制台另有告警）
    if (personalOf(t) && !accountCa() && live.length === 0) return { state: "device_enroll_unavailable", ...base };
    // 下一台的编号：第一个从未用过的（吊销过的编号不再复用）。第 69 批（V43，D-297）：团队成员的编号原来只在 1～9 里取——
    // 先后换过 9 台电脑（含已移除的）之后，即使在用的远不到上限也回“电脑数已满”且列表为空，律师无处可移除（与云端配置的上限无关的隐性上限）。
    // 改为与个人账号同一编号空间（_D999，内核 config.ts / onboarding.ts 的编号校验本就接受）；同时在用几台仍只由 deviceLimitOf 管
    const deviceId = nextDeviceId(t, a, PERSONAL_DEVICE_NUMBER_MAX);
    if (!deviceId) return { state: "device_limit", ...base, devices: liveList() };
    if (!issueClaim) return { state: "needs_device_join", ...base };
    return { state: "needs_device_join", ...base, device_id: deviceId, claim: { kind: "member", tid: t.tid, firm, member, ...accountClaim(t, a, "member", deviceId) } };
  };
  // ─── V55 G0①：网页控制台两步验证 ───
  /** 这个成员身份登录网页控制台要不要第二因素：团队的管理员与风控（能确认删除）。个人工作室、团队其他成员、桌面登录都不要。 */
  const memberMfaNeeded = (a: AccountRecord): boolean => {
    const t = tenants.get(a.tid);
    return consoleMfa === "required" && !!t && kindOf(t) === "team" && (a.role === "admin" || gov.isRisk(t, uidOfAccount(a)));
  };
  /**
   * 这次登录现在受不受限（每次请求现算，不存在会话上：中途被任命为管理员、策略打开、第二因素被重置，都立即生效）。
   * mfa_enroll = 还没绑定，先绑定；mfa_verify = 已绑定，这次登录还没验证。
   */
  const mfaRestriction = (s: SessionRecord, h: FactorHolder, needed: boolean): "mfa_enroll" | "mfa_verify" | null => (!needed || s.kind !== "web" || (s.mfa_at && h.second_factor) ? null : h.second_factor ? "mfa_verify" : "mfa_enroll");
  const memberRestriction = (s: SessionRecord, a: AccountRecord) => mfaRestriction(s, primaryOf(a), memberMfaNeeded(a));
  const staffRestriction = (s: SessionRecord, st: StaffRecord) => mfaRestriction(s, st, consoleMfa === "required");
  const denyRestricted = (r: "mfa_enroll" | "mfa_verify" | null): void => {
    if (r === "mfa_enroll") throw new CpError(403, "mfa_enroll_required", "请先绑定两步验证，再使用控制台");
    if (r === "mfa_verify") throw new CpError(403, "mfa_required", "请先输入手机上的动态码，完成登录");
  };
  /**
   * 团队管理员的本所管理接口：网页要过第二因素；桌面会话要绑在一台律所根签发的电脑上——
   * 客户端类型是请求方自己填的，而账号签发的电脑缺省自动登记：否则只有密码的人自称“桌面登录”就能读到成员、隔离名单与操作记录。
   */
  const gateFirmAdmin = (s: SessionRecord, a: AccountRecord, write: boolean): void => {
    denyRestricted(memberRestriction(s, a));
    if (s.kind === "web" || !memberMfaNeeded(a)) return;
    const d = s.device_id ? tenants.get(a.tid)?.devices.get(s.device_id) : undefined;
    if (!d || d.revoked_at || d.cert.memberId !== uidOfAccount(a) || certIssuerOf(d.cert) !== "firm_root") throw new CpError(403, "mfa_required", "请在网页控制台登录并完成两步验证后再操作");
  };
  const authResult = (a: AccountRecord, token: string, x: SessionRecord, onb: Onboarding) => {
    const restricted = memberRestriction(x, a);
    const session = { sid: x.sid, kind: x.kind, idle_expires_at: x.idle_expires_at, ...(restricted ? { restricted } : {}) };
    // 还没过第二因素：只说接下来要做什么，不给律所、电脑与其他工作空间的信息
    if (restricted) return { ok: true, kind: "member" as const, session_token: token, session, account: { aid: a.aid, name: a.name }, mfa: factorView(primaryOf(a), true) };
    return {
      ok: true,
      kind: "member" as const,
      session_token: token,
      session,
      account: viewOf(a),
      // 第 72 批（契约 §4）：上手状态两项也并进 onboarding（字面口径兼容）；正式位置是 person.onboarding
      onboarding: { ...onb, ...guideOf(a) },
      ...workspaceFields(a),
    };
  };
  /**
   * 第 72 批（契约 §2.2）：以某个工作空间账号进入——与登录同一段代码（设备签名是这个账号在这台电脑上的设备时视为已登记；
   * 新电脑按这个账号算 onboardingOf；满额给一次性票据）；主账号记下 last_workspace。返回登录应答。
   */
  const enterWorkspace = (req: IncomingMessage, x: AccountRecord, kind: SessionRecord["kind"], dev: DeviceRecord | null, client: unknown, from?: SessionRecord) => {
    const t = tenantOf(x.tid);
    const own = dev && t.devices.get(dev.cert.deviceId) === dev && dev.cert.memberId === uidOfAccount(x) ? dev : null;
    const onb = onboardingOf(x, own, kind !== "web" && !(dev && !own));
    const { token, rec } = newSession(x, kind, own && onb.state === "ready" ? own.cert.deviceId : null, client);
    if (onb.state === "device_limit" && kind === "desktop") rec.limit_unbind = 1;
    // 切换工作空间是同一个人的同一次登录：来时已过第二因素的不再要一次（from = 来时的会话，调用方已核过是同一个人）
    if (kind === "web" && from?.mfa_at) rec.mfa_at = from.mfa_at;
    x.last_login_at = iso();
    noteLogin(x, req, "login", own ? own.cert.deviceId : null, client);
    const p = primaryOf(x);
    if (p.last_workspace !== x.aid) p.last_workspace = x.aid;
    return authResult(x, token, rec, onb);
  };
  /**
   * 第 72 批（契约 §2.1）：登录凭证认证的是人（主账号）；进哪个工作空间：签名的电脑是这个人某个工作空间的已登记电脑 → 那个（这台电脑上的档案就是它）；
   * 否则 last_workspace（存在且可用）；否则主账号（可用时）；否则第一个可用的。都不可用时与原来同样回答。
   */
  const pickWorkspace = (person: AccountRecord, dev: DeviceRecord | null): AccountRecord => {
    // 安全审查 P2-2：平台停用主账号 = 停用这个人（任何凭证都进不来）
    if (personBlocked(person)) throw new CpError(403, "account_disabled", "账号已停用，请联系管理员");
    const ws = workspacesOf(person).filter((x) => x.status === "active" && tenants.has(x.tid));
    if (!ws.length) {
      if (person.status !== "active") throw new CpError(403, "account_disabled", "账号已停用，请联系管理员");
      throw new CpError(403, "account_disabled", "账号所属律所已不存在，请联系管理员");
    }
    if (dev) {
      const hit = ws.find((x) => tenants.get(x.tid)!.devices.get(dev.cert.deviceId) === dev && dev.cert.memberId === uidOfAccount(x));
      if (hit) return hit;
    }
    return ws.find((x) => x.aid === person.last_workspace) ?? ws.find((x) => x === person) ?? ws[0]!;
  };
  /** 已激活设备的登录：请求带了设备签名头就核验（核验失败即 401，不降级为“未激活”）。 */
  /**
   * 第 71 批（V45）：这台已登记的电脑所属账号绑定的手机号（重新登录发码与核码用）——要求有效的本机设备签名；没有绑定手机号、账号停用时如实说明。
   * 只在控制面内部用来发码与核码，不回给客户端（应答只给打码号）。
   */
  const reloginPhoneOf = async (req: IncomingMessage, path: string, raw: string): Promise<string> => {
    if (req.headers["x-kwl-device"] === undefined) throw new CpError(401, "device_auth_missing", "这台电脑还没有登记：请填写手机号获取验证码");
    const { t, dev } = await authDevice(req, path, raw);
    return phoneOfDevice(t, dev);
  };
  /** 安全审查 S-01：登录请求里设备签名已由 optionalDevice 核过（随机数已用掉），不能再核一次（会被判重放）——直接按核过的设备取手机号。 */
  const tenantOfDevice = (dev: DeviceRecord): TenantRecord | null => {
    for (const t of tenants.values()) if (t.devices.get(dev.cert.deviceId) === dev) return t;
    return null;
  };
  const phoneOfDevice = (t: TenantRecord, dev: DeviceRecord): string => {
    const acc = accountOfMember(t.tid, dev.cert.memberId);
    if (!acc) throw new CpError(403, "account_disabled", "账号已停用，请联系管理员");
    // 第 72 批（设计评分 C16 / 验收 Q-4）：被团队移出 / 本人退出 / 团队停用的成员身份，只要这个人还有别的可用工作空间，
    // 这台电脑照样能“只填验证码”重新登录（登录后按 C-3 落到他可用的那个空间）；平台停用（personBlocked）与没有别处可去的照旧拒绝
    if (!memberActive(acc)) {
      const pr = primaryOf(acc);
      const elsewhere = acc.disabled_by === "team" && !personBlocked(acc) && workspacesOf(pr).some((x) => x.aid !== acc.aid && memberActive(x) && tenants.has(x.tid));
      if (!elsewhere) throw new CpError(403, "account_disabled", "账号已停用，请联系管理员");
    }
    // 第 72 批：关联账号没有手机号——验证码发到这个人（主账号）绑定的手机号（密文的附加数据是主账号 aid）
    const a = primaryOf(acc);
    const ph = a.phone ? openText(sealKey, a.phone.sealed, `kwl-account-phone/1\n${a.aid}`) : null;
    if (!ph) throw new CpError(409, "phone_unbound", "这个账号还没有绑定手机号：请用密码登录");
    return ph;
  };
  const optionalDevice = async (req: IncomingMessage, path: string, raw: string): Promise<DeviceRecord | null> => {
    if (req.headers["x-kwl-device"] === undefined) return null;
    const { dev } = await authDevice(req, path, raw);
    return dev;
  };
  const newMemberSlug = (t: TenantRecord, email: string | null): string => {
    const base = slugBase(email);
    const taken = (slug: string) => [...accounts.values()].some((x) => x.tid === t.tid && x.member_slug === slug) || [...t.activations.values()].some((r) => r.member.slug === slug) || [...t.devices.values()].some((d) => d.cert.memberId === `usr_${t.tid.slice(4)}_${slug}`);
    if (!taken(base)) return base;
    for (let i = 2; i < 1000; i++) if (!taken(`${base}${i}`)) return `${base}${i}`;
    return `${base}${randomBytes(3).toString("hex")}`;
  };
  const newFirmTid = (email: string): string => {
    const base = slugBase(email);
    for (let i = 0; i < 50; i++) {
      const tid = `ten_${base}${i === 0 ? "" : `-${randomBytes(2).toString("hex")}`}`;
      if (!tenants.has(tid)) return tid;
    }
    return `ten_${base}-${randomBytes(4).toString("hex")}`;
  };
  const issueAccountCode = (a: { aid: string }, purpose: OneTimeCode["purpose"], ttlMs: number, by: string | null): { code: string; expires_at: string } => {
    for (const c of codes.values()) if (c.aid === a.aid && c.purpose === purpose && !c.used_at) c.used_at = iso();
    const code = purpose === "email_reset" ? String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, "0") : newOneTimeCode();
    const rec: OneTimeCode = { id: newId("otc"), aid: a.aid, purpose, mac: codeMac(accountPepper, purpose, a.aid, code), created_at: iso(), expires_at: iso(now() + ttlMs), attempts: 0, used_at: null, by };
    codes.set(rec.id, rec);
    for (const [k, c] of codes) if (Date.parse(c.expires_at) + 7 * DAY_MS < now()) codes.delete(k);
    return { code, expires_at: rec.expires_at };
  };

  // ─── 用量入账（网关回报的逐请求记录 → 账本行；按请求编号去重、按价目版本重算） ───
  const REQ_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
  const OUTCOMES = new Set(["ok", "client_gone", "upstream_error", "timeout", "blocked"]);
  const SOURCES = new Set(["upstream", "drained", "estimated", "none"]);
  const nnInt = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 1e10 ? v : 0);
  const strOr = (v: unknown, re: RegExp): string | null => (typeof v === "string" && re.test(v) ? v : null);
  const rowOf = (t: TenantRecord, r: Record<string, any>, plan: PlanSpec): UsageRow => {
    if (!r || typeof r !== "object" || typeof r.request_id !== "string" || !REQ_ID_RE.test(r.request_id)) throw new QuotaError(400, "records_invalid", "用量记录缺少请求编号");
    const usage0 = usageOf(r.usage);
    // 第 46 批（契约 §4）：流中途中断且已写出内容——不扣额度、不计售价，只记成本（对账）；只认超时 / 上游错误两种结果
    const partial = r.partial === true && usage0 !== null && (r.outcome === "timeout" || r.outcome === "upstream_error");
    if (r.partial !== undefined && typeof r.partial !== "boolean") throw new QuotaError(400, "records_invalid", "partial 须为 true 或 false");
    if (r.retry_of !== undefined && r.retry_of !== null && !(typeof r.retry_of === "string" && REQ_ID_RE.test(r.retry_of))) throw new QuotaError(400, "records_invalid", "retry_of 须为请求编号");
    // 第 62 批：上游没给真实 usage、网关按已转发内容估算的——估算不当作实测：不扣额度、不计售价与成本，另记估算与折算金额，待对账
    const estimated = usage0 !== null && r.usage_source === "estimated";
    const usage = partial || estimated ? null : usage0;
    const atMs = Number.isFinite(Date.parse(r.at)) ? Math.min(Date.parse(r.at), now() + 60_000) : now();
    const uid = strOr(r.uid, /^[A-Za-z0-9_-]{1,160}$/);
    const alias = strOr(r.alias, /^[a-z0-9][a-z0-9._/-]{1,47}$/);
    const upstreamModel = strOr(r.upstream_model, /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,95}$/);
    // 价目版本：网关发起这次请求时所持的版本（至多晚 15 秒）；计价键：按型号的版本取实际服务的上游型号，按别名的旧版本取别名
    const priceTable = priceTableOf(routing, r.price_version);
    const res = resolvePrice(priceTable, routing, alias, upstreamModel);
    const billed = usage0 ? billedOf(usage0) : null;
    const m = billed ? moneyOf(res?.rates, billed) : { value_micro: null, cost_micro: null };
    let value: number | null;
    let cost: number | null;
    if (usage) [value, cost] = [m.value_micro, m.cost_micro];
    else if (partial && !estimated) [value, cost] = [0, m.cost_micro]; // 中断但拿到了真实 usage：成本是真的
    else if (usage0) [value, cost] = [0, null]; // 估算：售价不计、成本待对账
    else [value, cost] = [null, null];
    // 第 77 批（D-377）：专业数据库检索行另计插件调用与沙箱费（按官方价目的成本，售价按同一型号的加价倍率）
    // 第 78 批：通用办公（kha-office）同样另计沙箱费（没有插件调用）
    const fees = alias === "kha-research" || alias === "kha-office" ? researchFeesOf(r.fees) : null;
    const feeCost = fees ? feeCostMicro(fees) : 0;
    const feeValue = fees ? Math.round(feeCost * (res?.rates.markup ?? 1)) : 0;
    if (fees && !estimated) {
      value = (value ?? 0) + feeValue;
      cost = (cost ?? 0) + feeCost;
    }
    const unit = plan.quota_unit;
    const charge = usage ? (unit === "tokens" ? usage.input + usage.output : (value ?? 0)) : fees && unit === "cny" && !estimated ? feeValue : 0;
    const acc = uid ? accountOfMember(t.tid, uid) : undefined;
    return {
      v: 1,
      request_id: r.request_id,
      client_request_id: strOr(r.client_request_id, /^[A-Za-z0-9_-]{1,96}$/),
      upstream_request_id: strOr(r.upstream_request_id, /^[A-Za-z0-9_.:-]{1,128}$/),
      at: iso(atMs),
      started_at: Number.isFinite(Date.parse(r.started_at)) ? iso(Date.parse(r.started_at)) : null,
      day: dayOf(atMs),
      tid: t.tid,
      aid: acc?.aid ?? null,
      uid,
      sid: strOr(r.sid, /^[A-Za-z0-9_-]{1,120}$/),
      dev: strOr(r.dev, /^[A-Za-z0-9_-]{1,128}$/),
      alias,
      provider: strOr(r.provider, /^[a-z][a-z0-9-]{1,31}$/),
      upstream_model: upstreamModel,
      stream: r.stream === true,
      qa: r.qa === true,
      ...(typeof r.anon_matter === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(r.anon_matter) ? { anon: r.anon_matter } : {}),
      ...(isEgressPurpose(r.purpose) ? { purpose: r.purpose } : {}),
      status: Number.isSafeInteger(r.status) ? r.status : null,
      outcome: OUTCOMES.has(r.outcome) ? r.outcome : usage ? "ok" : "upstream_error",
      usage,
      usage_source: SOURCES.has(r.usage_source) ? r.usage_source : usage ? "upstream" : "none",
      unit,
      charge,
      value_micro: value,
      cost_micro: cost,
      price_version: priceTable.version,
      latency_ms: Number.isSafeInteger(r.latency_ms) && r.latency_ms >= 0 ? r.latency_ms : null,
      attempts: Array.isArray(r.attempts) ? r.attempts.slice(0, 5).map((x: any) => ({ provider: strOr(x?.provider, /^[a-z][a-z0-9-]{1,31}$/), status: Number.isSafeInteger(x?.status) ? x.status : null, error: strOr(x?.error, /^[a-z0-9_:.-]{1,64}$/i), ms: Number.isSafeInteger(x?.ms) ? x.ms : null })) : [],
      finish_reason: strOr(r.finish_reason, /^[a-z_]{1,32}$/),
      lease_id: strOr(r.lease_id, /^ls_[0-9a-f]{24}$/),
      ...(partial ? { partial: true as const, partial_usage: usage0! } : {}),
      ...(typeof r.retry_of === "string" ? { retry_of: r.retry_of } : {}),
      ...(res ? { price_basis: res.basis, price_key: res.key, markup: res.rates.markup } : {}),
      ...(billed && !estimated ? { billed } : {}),
      ...(estimated ? { est_usage: usage0!, est_value_micro: m.value_micro, est_cost_micro: m.cost_micro, reconcile: "pending" as const } : {}),
      ...(fees ? { fees, fee_cost_micro: feeCost, fee_value_micro: feeValue } : {}),
    };
  };
  /** 第 77 批：检索代理回报的插件调用次数与沙箱时长（只认两种按次计费的插件；整数、有上限）。 */
  const researchFeesOf = (v: unknown): ResearchFees | null => {
    if (!v || typeof v !== "object") return null;
    const x = v as { calls?: Record<string, unknown>; sandbox_ms?: unknown };
    const calls: ResearchFees["calls"] = {};
    for (const k of ["tianyancha", "yuandian_law"] as const) {
      const n = x.calls?.[k];
      if (typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= 10_000) calls[k] = n;
    }
    const ms = typeof x.sandbox_ms === "number" && Number.isFinite(x.sandbox_ms) ? Math.min(Math.max(0, Math.floor(x.sandbox_ms)), 4 * 3600_000) : 0;
    return { calls, sandbox_ms: ms };
  };
  /** 网关回报的 usage → 账本口径（整数、夹到不超过输入；缓存写入为 0 时不写字段，与第 61 批之前的行同形）。 */
  const usageOf = (u: unknown): UsageTokens | null => {
    if (!u || typeof u !== "object") return null;
    const x = u as Record<string, unknown>;
    const input = nnInt(x.input);
    const cached = Math.min(nnInt(x.cached), input);
    const cw = Math.min(nnInt(x.cache_write), input - cached);
    const cw1 = Math.min(nnInt(x.cache_write_1h), cw);
    return { input, cached, output: nnInt(x.output), reasoning: nnInt(x.reasoning), ...(cw > 0 ? { cache_write: cw } : {}), ...(cw1 > 0 ? { cache_write_1h: cw1 } : {}) };
  };
  /** 入账后的提醒：租户与成员跨过阈值、到上限、用完；成员 1 小时消耗异常。 */
  const checkAlerts = (t: TenantRecord, uids: Set<string>): void => {
    const { q, ctx } = qOf(t);
    const plan = ctx.plan;
    const tot = totalsOf(q, ctx);
    const used = usedOf(q, ctx);
    const pct = tot.total > 0 ? (used / tot.total) * 100 : 0;
    const once = (key: string, f: () => void) => {
      if (q.alerts_sent.includes(key)) return;
      q.alerts_sent.push(key);
      f();
    };
    for (const th of plan.alert_thresholds) if (pct >= th) once(`${q.period_key}:t:${th}`, () => addAlert({ kind: th >= 100 ? "exhausted" : "threshold", level: th >= 100 ? "critical" : th >= 90 ? "warn" : "info", tid: t.tid, aid: null, provider: null, pct: th, message: th >= 100 ? `${t.name ?? t.tid} 本期额度已用完` : `${t.name ?? t.tid} 本期已用 ${th}%` }));
    // V55 D5：用到 80%、100% 各通知一次团队负责人；个人用到自己上限的 80%、100% 通知本人与负责人（只写百分比）
    if (kindOf(t) === "team") {
      const heads = [...gov.withRole(t, "admin"), ...gov.withRole(t, "partner")];
      const go = ctx.contract?.overage === "settle" && (tot.cap === null || tot.cap > tot.total);
      for (const th of [80, 100]) if (pct >= th) once(`${q.period_key}:nt:${th}`, () => gov.notify(t, heads, { kind: "quota", level: th >= 100 ? "warn" : "info", title: th >= 100 ? "团队本期额度已用到 100%" : "团队本期额度已用到 80%", text: th < 100 ? (go ? "用完以后照常用，超出部分按合同结算。想到 100% 就停，可在“用量”里设。" : "用完以后要等下一期，或请中软加量。") : go ? "大家照常用，超出部分按合同结算。" : "本期的 AI 任务先停下：可联系中软加量，或等下一期。" }));
      for (const uid of uids) {
        const ml = memberLimitOf(ctx, uid, q);
        if (ml.limit === null || ml.limit <= 0 || t.seats <= 1) continue;
        const mp = (usedOf(q, ctx, uid) / ml.limit) * 100;
        for (const th of [80, 100])
          if (mp >= th)
            once(`${q.period_key}:nm:${uid}:${th}`, () => {
              gov.notify(t, [uid], { kind: "quota", level: th >= 100 ? "warn" : "info", title: `你本期的个人上限已用到 ${th}%`, text: th >= 100 ? "要继续用，请团队负责人放开上限或从别人那里调拨。" : "快用完时可请团队负责人放开上限。" });
              gov.notify(t, heads.filter((u) => u !== uid), { kind: "quota", level: "info", title: `${nameOfUid(t, uid)}的个人上限已用到 ${th}%`, text: "可在“用量”的“额度分配”里放开上限，或从别人那里调拨，立刻生效。" });
            });
      }
    }
    if (tot.cap !== null && used >= tot.cap) once(`${q.period_key}:cap`, () => addAlert({ kind: "cap", level: "warn", tid: t.tid, aid: null, provider: null, pct: q.cap_pct, message: `${t.name ?? t.tid} 已到律所设定的上限（${q.cap_pct}%）` }));
    for (const uid of uids) {
      const a = accountOfMember(t.tid, uid);
      const ml = memberLimitOf(ctx, uid, q);
      if (ml.limit !== null) {
        const mp = (usedOf(q, ctx, uid) / ml.limit) * 100;
        for (const th of plan.alert_thresholds) if (mp >= th) once(`${q.period_key}:m:${uid}:${th}`, () => addAlert({ kind: th >= 100 ? "exhausted" : "threshold", level: th >= 100 ? "warn" : "info", tid: t.tid, aid: a?.aid ?? null, provider: null, pct: th, message: `${a?.email ?? uid} 个人额度已用 ${th}%` }));
      }
      // 异常：最近 1 小时 > 本期总额度 5%，且 > 近 7 日小时均值的 10 倍
      const hour = ctx.book.window(t.tid, uid, 1, ctx.t);
      const hourUsed = plan.quota_unit === "tokens" ? hour.tokens : hour.value;
      if (tot.total > 0 && hourUsed > tot.total * 0.05) {
        const week = usedIn(plan.quota_unit, ctx.book.member(t.tid, uid, dayOf(ctx.t - 7 * DAY_MS), dayOf(ctx.t)));
        if (hourUsed > (week / 168) * 10) once(`${q.period_key}:anomaly:${uid}:${Math.floor(ctx.t / 3600_000)}`, () => addAlert({ kind: "anomaly", level: "warn", tid: t.tid, aid: a?.aid ?? null, provider: null, pct: Math.round((hourUsed / tot.total) * 100), message: `${a?.email ?? uid} 最近 1 小时用量异常（占本期总额度 ${Math.round((hourUsed / tot.total) * 100)}%）` }));
      }
    }
  };
  /** 上游健康变差时记告警（每个上游每小时至多一条）。 */
  const routeAlertSent = new Map<string, number>();
  const checkRouteAlerts = (): void => {
    for (const p of routing.providers) {
      if (!p.enabled) continue;
      const states = Object.values(routing.health).map((h) => h.providers[p.id]?.state).filter(Boolean);
      if (!states.length || !states.every((x) => x === "down" || x === "key_unusable" || x === "blocked_by_allowlist")) continue;
      const last = routeAlertSent.get(p.id) ?? 0;
      if (now() - last < 3600_000) continue;
      routeAlertSent.set(p.id, now());
      addAlert({ kind: "route_down", level: "critical", tid: null, aid: null, provider: p.id, pct: null, message: `上游“${p.label}”不可用（${states[0]}）` });
    }
  };
  /** 一次请求预估所需（内部单位）：网关给出别名与估算 token，控制面按当前价目折算。 */
  /** 第 77 批：专业数据库检索的预占用（tokens 套餐按 token；金额套餐按 K3.1 Pro 未命中价 + 插件与沙箱费估算）。 */
  const researchNeed = (plan: PlanSpec, est: unknown, alias: "kha-research" | "kha-office" = "kha-research"): number => {
    const e = (est && typeof est === "object" ? est : {}) as Record<string, unknown>;
    const input = nnInt(e.input);
    const output = nnInt(e.output);
    if (plan.quota_unit === "tokens") return Math.max(1, input + output);
    const table = currentPrices(routing);
    const r = resolvePrice(table, routing, alias, KHA_PRICES.model);
    // 第 78 批：通用办公的估算带 cached（输入总量中按命中价计的部分，实测 96% 命中）；检索不带、按全未命中估。cached 不超过 input（billedOf 自会截）
    const v = r ? amountOf(r.rates.sale, billedOf({ input, cached: alias === "kha-office" ? nnInt(e.cached) : 0, output })) : null;
    if (v === null) throw new QuotaError(503, "price_unconfigured", `${alias === "kha-office" ? "通用办公" : "专业数据库检索"}使用的模型还没有定价：按金额计的套餐暂不可用，请联系管理员`);
    return Math.max(1, v + Math.round(Math.min(nnInt(e.fee_micro), 50_000_000) * (r!.rates.markup ?? 1)));
  };
  const needUnits = (plan: PlanSpec, est: unknown): number => {
    const e = (est && typeof est === "object" ? est : {}) as Record<string, unknown>;
    const input = nnInt(e.input);
    const output = nnInt(e.output);
    if (plan.quota_unit === "tokens") return Math.max(1, input + output);
    const alias = typeof e.alias === "string" ? e.alias : "";
    // 第 62 批：按上游型号计价时取别名各目标里最贵的一档（请求可能切到备用目标）；预估一律按未命中输入价（不假设命中缓存）
    const rates = reserveRates(currentPrices(routing), routing, alias);
    const v = rates ? amountOf(rates, billedOf({ input, cached: 0, output })) : null;
    if (v === null) throw new QuotaError(503, "price_unconfigured", "这个模型还没有定价：按金额计的套餐暂不可用，请联系管理员");
    return Math.max(1, v);
  };

  // ─── 运营接口（v9.3 A-10；第 46 批改为平台人员会话 + 角色权限）：写操作经运维包装（审计执行者 = 人员编号），另记内部访问审计 ───
  // 第 75 批（控制台第二轮 P1-A）：最近的访问审计留一份在内存，GET /v1/ops/system 回给系统页（此前控制台读 access_log、接口从没返回，面板恒空）。
  // 先写文件、写成功才进内存：文件仍是唯一的审计依据，内存只是它的尾巴。只含人员编号、邮箱、动作、律所编号、对象编号、结果——没有正文。
  // 第 75 批（控制台第三轮 P1-A′）：控制台每次刷新都是几条读取，只留最近 500 条时被拒与改动很快被挤掉、“只看被拒”成空——
  // 分两份留：常规（全部结果）最近 500 条；值得查的（被拒、写操作、人员登录与账号动作）最近 1,000 条；启动时从文件末尾 5,000 行补上。
  const ACCESS_RECENT = 500;
  const ACCESS_NOTABLE = 1000;
  const ACCESS_SEED = 5000;
  // 写操作含人员自己的账号动作（登录、退出、改密码、复核等，staffAccess 记的都是）；升级前写进文件的成功记录没有 write 标记，只在常规那份里
  const notableAccess = (r: CpOpsAccessRecord): boolean => r.result !== "requested" && (r.result !== "ok" || r.write === true);
  const [accessRecent, accessNotable] = ((): [CpOpsAccessRecord[], CpOpsAccessRecord[]] => {
    try {
      const tail = o.opsAccessTail?.(ACCESS_SEED) ?? [];
      return [tail.slice(-ACCESS_RECENT), tail.filter(notableAccess).slice(-ACCESS_NOTABLE)];
    } catch {
      return [[], []];
    }
  })();
  const keepTail = (ring: CpOpsAccessRecord[], r: CpOpsAccessRecord, max: number): void => {
    ring.push(r);
    if (ring.length > max) ring.splice(0, ring.length - max);
  };
  const opsAccess = (r: CpOpsAccessRecord): void => {
    o.opsAccessLog?.(r);
    keepTail(accessRecent, r, ACCESS_RECENT);
    if (notableAccess(r)) keepTail(accessNotable, r, ACCESS_NOTABLE);
  };
  const asOperator = <T>(id: string, fn: () => T): T => {
    opsActor = { kind: "ops", id };
    try {
      return fn();
    } finally {
      opsActor = { kind: "ops", id: "ops" };
    }
  };
  const intIn = (v: unknown, lo: number, hi: number, code: string, what: string): number => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo || v > hi) throw new CpError(400, code, `${what}须为 ${lo}–${hi} 的整数`);
    return v;
  };
  /** 发码者对外只给种类（复核 RA10B-05：管理员发的邀请码 created_by 是设备编号，其中有成员标识）。 */
  const issuerKind = (by: string) => (by === "ops" || /^op_[0-9]+$/.test(by) || isStaffId(by) ? by : by.startsWith("account:") ? "account" : "firm_admin");
  const cny = (micro: number) => Math.round(micro / 100) / 10_000;
  const tenantStatus = (t: TenantRecord): "active" | "pending" | "expired" | "terminated" => {
    if (Date.parse(t.subscription_until) <= now()) return Date.parse(t.license.expires_at) <= Date.parse(t.license.issued_at) + 1 ? "terminated" : "expired";
    return t.root_public_key_pem ? "active" : "pending";
  };
  /** 客户（律所）一行（运营接口契约 §2 TenantRow）。 */
  /** 第 77 批：专业数据库检索的开通情况（缺省未开通）。 */
  /**
   * 第 78 批：试用租户缺省开通平台已授权的数据库（天眼查、华宇元典；用户 12-08 指令）——只在运营没有明确设置过时生效（t.research 未写），
   * 运营一旦开或关即以运营设置为准。检索不单独计费，按真实用量计入本所总额度（与模型同一张额度）。
   */
  const researchOf = (t: TenantRecord): { enabled: boolean; sources: ResearchSource[]; by_default: boolean } =>
    t.research ? { enabled: t.research.enabled === true, sources: t.research.sources, by_default: false } : t.plan === catalog.settings.trial_plan ? { enabled: true, sources: ["tianyancha", "yuandian_law"], by_default: true } : { enabled: false, sources: [], by_default: false };
  const prodbAllowedOf = (t: TenantRecord): ("pkulaw" | "wkinfo")[] => t.prodb?.allowed ?? ["pkulaw", "wkinfo"];
  /** 第 78 批（D-379）：通用办公开通情况（未设置时试用套餐缺省开通）。 */
  // by_default：没有运营明确设置、按试用套餐缺省开通（与平台库 researchOf 同一含义）
  const officeOf = (t: TenantRecord): { enabled: boolean; by_default: boolean } => (t.office ? { enabled: t.office.enabled === true, by_default: false } : t.plan === catalog.settings.trial_plan ? { enabled: true, by_default: true } : { enabled: false, by_default: false });
  const researchView = (t: TenantRecord) => {
    const r = researchOf(t);
    const of = officeOf(t);
    return { enabled: r.enabled, sources: r.sources, by_default: r.by_default, updated_at: t.research?.updated_at ?? null, prodb: prodbAllowedOf(t), office: { enabled: of.enabled, by_default: of.by_default, updated_at: t.office?.updated_at ?? null } };
  };
  const tenantRow = (t: TenantRecord) => {
    const { q, ctx } = qOf(t);
    const plan = ctx.plan;
    const unit = plan.quota_unit;
    const tot = totalsOf(q, ctx);
    const used = usedOf(q, ctx);
    const b = periodBounds(plan.period, now());
    const agg = book.tenant(t.tid, q.period_from, q.period_to);
    const tAccounts = [...accounts.values()].filter((a) => a.tid === t.tid);
    return {
      tid: t.tid,
      name: t.name ?? t.tid.replace(/^ten_/, ""),
      edition: t.edition,
      plan: { id: plan.id, label: plan.label },
      seats: t.seats,
      seats_used: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length,
      status: tenantStatus(t),
      subscription_until: t.subscription_until,
      created_at: t.created_at,
      created_via: t.created_via ?? "ops",
      research: researchView(t),
      // 第 74 批（D-329）：内置“无 AI 额度”套餐（离所工作室没领到试用时）；运营客户列表据此不报“AI 已暂停 / 到期”
      no_ai: isBuiltinPlan(plan.id),
      // 第 75 批（V49）：内部 / 测试客户（不进活跃、激活、留存统计；计费照常）
      internal: t.internal === true,
      accounts_required: t.accounts_required === true,
      unit,
      period: { kind: plan.period, key: b.key, start: b.start, resets_at: b.resets_at },
      used: unitOut(unit, used),
      total: unitOut(unit, tot.total),
      used_ratio: ratio(used, tot.total),
      in_flight_ratio: ratio(outstanding(q), tot.total),
      cap_pct: q.cap_pct,
      boost_pct: tot.boost_pct,
      paused: pausedOf(q, ctx),
      forecast_exhaust_at: forecastExhaust(q, ctx),
      accounts: tAccounts.length,
      devices: [...t.devices.values()].filter((d) => !d.revoked_at).length,
      alerts_open: alerts.filter((x) => x.tid === t.tid && !x.acked_at).length,
      value_cny: agg.requests && agg.unpriced && !agg.value_micro ? null : cny(agg.value_micro),
      cost_cny: agg.requests && agg.uncosted && !agg.cost_micro ? null : cny(agg.cost_micro),
      requests: agg.requests,
      legacy_used_ratio: q.legacy && q.legacy.period_key === q.period_key ? q.legacy.used_ratio : null,
      root_enrolled: t.root_public_key_pem !== null,
      // 第 71 批（V45，I-1）：个人客户（一人一所）。只读判断，不调 personalOf（它会把 t.personal 写回 false 并推进订阅版本）
      personal: personalOf(t),
      // 第 72 批（契约 §8）：显式类型、成员数、在用席位
      kind: kindOf(t),
      member_device_policy: policyOf(t),
      // 验收 Q-5：成员数只算有效的成员身份（与客户端、本所成员页同口径）；被团队移出 / 退出团队的另计
      member_count: tAccounts.filter((x) => x.status === "active").length,
      members_removed: tAccounts.filter((x) => x.status === "disabled" && x.disabled_by === "team").length,
      seat_used: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length,
      // 第 74 批 FX10（M9 / M2，只读计数）：启用的管理员账号数；由律所根确认过的在用管理员电脑台数——ops-customers.ts 据此判“已开通但没有管理员账号”“只有一台管理员电脑”
      admins_active: tAccounts.filter((x) => x.role === "admin" && x.status === "active").length,
      admin_devices: adminDeviceCount(
        [...t.devices.values()].map((d) => {
          const a = accountOfMember(t.tid, d.cert.memberId);
          return { revoked: !!d.revoked_at, issuer: certIssuerOf(d.cert), account: a ? { role: a.role, status: a.status } : null, cert_role: d.cert.role };
        }),
      ),
      // 第 75 批（V49，S-4）：律所根在几台电脑上（没移除、上报了律所根签名证明的）与其中导出过的带律所根恢复包份数（最多的那台）；0 台 = 持根电脑还没上报（客户端较旧或没联网）
      ...rootHolding([...t.devices.values()]),
    };
  };
  /** 第 71 批（B-8）：客户行与客户详情按权限裁剪——金额只给 billing.read，成员与电脑清单只给 account.read（与总览 overviewFor 同一规则） */
  const MONEY_KEYS = ["value_cny", "cost_cny"] as const;
  const trimTenantRow = <T extends Record<string, unknown>>(row: T, perms: readonly string[]): T => {
    const out: Record<string, unknown> = { ...row };
    // 第三轮（S-04）：请求数与 token 只给 usage.read（与 overviewFor 同口径）
    if (!perms.includes("usage.read")) delete out.requests;
    if (perms.includes("billing.read")) return out as T;
    for (const k of MONEY_KEYS) delete out[k];
    // 第三轮（S-04）：按金额计额度（cny）的套餐，used / total 就是售价金额——没有 billing.read 只留比例
    if (out.unit === "cny") for (const k of ["used", "total"]) delete out[k];
    return out as T;
  };
  /** 第三轮（S-04）：客户详情的 usage——没有 usage.read 不给（标 hidden）；没有 billing.read 且按金额计额度时，删掉金额只留比例 */
  const trimTenantUsage = (u: Record<string, unknown>, perms: readonly string[]): Record<string, unknown> | null => {
    if (!perms.includes("usage.read")) return null;
    if (perms.includes("billing.read") || u.unit !== "cny") return u;
    const out: Record<string, unknown> = { ...u };
    delete out.used;
    delete out.total;
    const strip = (xs: unknown) => (Array.isArray(xs) ? xs.map((x) => (x && typeof x === "object" ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([k]) => !["used", "total", "value_cny", "cost_cny"].includes(k))) : x)) : xs);
    out.daily = strip(out.daily);
    out.by_account = strip(out.by_account);
    out.by_model = strip(out.by_model);
    out.history = strip(out.history);
    return out;
  };
  // ─── 第 75 批（V49，A3）：客户活跃与留存——有效使用只认用量账本、价值交付只认律师端事件；登录（L1）与在线（L2）不进活跃 ───
  const isInternalTid = (tid: string): boolean => tenants.get(tid)?.internal === true;
  const minIso = (xs: readonly (string | null | undefined)[]): string | null => xs.reduce<string | null>((m, x) => (x && (!m || x < m) ? x : m), null);
  const maxIso = (xs: readonly (string | null | undefined)[]): string | null => xs.reduce<string | null>((m, x) => (x && (!m || x > m) ? x : m), null);
  const minNum = (xs: readonly (number | null | undefined)[]): number | null => xs.reduce<number | null>((m, x) => (typeof x === "number" && (m === null || x < m) ? x : m), null);
  /** 一个成员身份在索引里的键：账号编号，加上成员编号键（账号建立之前、第 44 批之前入组的行按成员编号记） */
  const memberKeysOfAccount = (a: AccountRecord): string[] => [a.aid, `u:${uidOfAccount(a)}`];
  const memberDaysOfAccount = (a: AccountRecord): Map<number, DayMark> => mergeDays(memberKeysOfAccount(a).map((k) => activity.daysOf(a.tid, k)));
  const memberLastOfAccount = (a: AccountRecord): string | null => maxIso(memberKeysOfAccount(a).map((k) => activity.lastOf(a.tid, k)));
  const sumCounts = (cs: readonly (EventCounts | null)[]): EventCounts | null => {
    const got = cs.filter((c): c is EventCounts => c !== null);
    if (!got.length) return null;
    return got.reduce((s0, c) => ({ started: s0.started + c.started, done_ok: s0.done_ok + c.done_ok, done_other: s0.done_other + c.done_other, approved: s0.approved + c.approved, exported: s0.exported + c.exported, matters_first: s0.matters_first + c.matters_first }));
  };
  /** 事件计数（null = 这个成员身份的电脑从没上报过事件：客户端未升级，界面写“—”） */
  const countsOfKeys = (tid: string, keys: readonly string[], from: number, to: number): EventCounts | null => sumCounts(keys.map((k) => activity.countsOf(tid, k, from, to)));
  const eventsSinceOfAccount = (a: AccountRecord): number | null => minNum(memberKeysOfAccount(a).map((k) => activity.eventsSinceOf(a.tid, k)));
  const taskDoneFirstOfAccount = (a: AccountRecord): string | null => minIso(memberKeysOfAccount(a).map((k) => activity.firstTaskDoneOf(a.tid, k)));
  const deliveryFirstOfAccount = (a: AccountRecord): string | null => minIso(memberKeysOfAccount(a).map((k) => activity.firstDeliveryOf(a.tid, k)));
  /** 首次在电脑上登录：里程碑（第 75 批起写）→ 登录记录里最早一条带电脑的 → 这个账号最早一台电脑的登记时刻（后两者标“约”） */
  const desktopFirstOf = (a: AccountRecord): { at: string | null; approx: boolean } => {
    if (a.milestones?.desktop_first_at) return { at: a.milestones.desktop_first_at, approx: false };
    const at = minIso([...(a.logins ?? []).filter((x) => x.device_id).map((x) => x.at), ...accountDevices(a).map((d) => d.registered_at)]);
    return { at, approx: at !== null };
  };
  /** 开通时刻（状态里没有专门字段，A3 §1.1）：律所根已登记时取最早一台电脑的登记时刻（近似），没有电脑取建档时刻；未开通为 null */
  const openedAtOf = (t: TenantRecord): string | null => (t.root_public_key_pem ? (minIso([...t.devices.values()].filter((d) => d.cert.role !== "node").map((d) => d.registered_at)) ?? t.created_at) : null);
  let actMemo: { key: string; at: number; v: ActSnap } | null = null;
  /**
   * 读时计算 + 5 分钟缓存（A3 §3.6）：缓存键带索引版本、今天、订阅版本、账号与客户数、内部客户名单——新的有效行 / 新事件 / 标内部 / 换天即失效。
   * 人 = 主账号（关联账号折叠，A3 §2.1）：平台级按人去重，只并非内部租户的工作空间；成员身份 = 某工作空间里的账号。
   */
  const actSnap = (): ActSnap => {
    const t0 = now();
    const today = todayNum(t0);
    const key = `${activity.version}|${today}|${feedVersion}|${accounts.size}|${tenants.size}|${[...tenants.values()].filter((t) => t.internal === true).map((t) => t.tid).join(",")}`;
    if (actMemo && actMemo.key === key && t0 - actMemo.at < 300_000) return actMemo.v;
    const ledgerSince = activity.ledgerSince;
    const members = new Map<string, MemberAct>();
    for (const a of accounts.values()) {
      const days = memberDaysOfAccount(a);
      const last = memberLastOfAccount(a);
      members.set(a.aid, { a, days, last, usage: personUsage({ days, lastAt: last, registeredAt: a.created_at, desktopFirstAt: desktopFirstOf(a).at, today, ledgerSince, internal: isInternalTid(a.tid) }) });
    }
    const linked = new Map<string, AccountRecord[]>();
    for (const a of accounts.values()) if (a.person && accounts.has(a.person)) linked.set(a.person, [...(linked.get(a.person) ?? []), a]);
    const persons = new Map<string, PersonAct>();
    for (const pr of accounts.values()) {
      if (pr.person && accounts.has(pr.person)) continue;
      const ws = [pr, ...(linked.get(pr.aid) ?? [])];
      const live = ws.filter((x) => !isInternalTid(x.tid));
      const days = mergeDays(live.map((x) => members.get(x.aid)?.days));
      const last = maxIso(live.map((x) => members.get(x.aid)?.last));
      persons.set(pr.aid, { pr, ws, days, last, usage: personUsage({ days, lastAt: last, registeredAt: pr.created_at, desktopFirstAt: minIso(ws.map((x) => desktopFirstOf(x).at)), today, ledgerSince, internal: isInternalTid(pr.tid) }) });
    }
    const byTenant = new Map<string, AccountRecord[]>();
    for (const a of accounts.values()) byTenant.set(a.tid, [...(byTenant.get(a.tid) ?? []), a]);
    const customers = new Map<string, CustomerAct>();
    for (const t of tenants.values()) {
      const tAcc = byTenant.get(t.tid) ?? [];
      const accKeys = new Set(tAcc.flatMap(memberKeysOfAccount));
      const seated = (uid: string) => ((s0) => !!s0 && !s0.revoked_at)(t.seatsByUser.get(uid));
      const ms = tAcc.map((a) => ({ days: members.get(a.aid)!.days, seated: seated(uidOfAccount(a)), lastAt: members.get(a.aid)!.last }));
      // 没有账号的成员（第 44 批之前入组）：按成员编号记，进客户的在用成员数，不进平台人数（A3 §3.2 4）
      const noAcc = activity.memberKeysOf(t.tid).filter((k) => k.startsWith("u:") && !accKeys.has(k));
      for (const k of noAcc) ms.push({ days: (activity.daysOf(t.tid, k) as Map<number, DayMark> | undefined) ?? new Map(), seated: seated(k.slice(2)), lastAt: activity.lastOf(t.tid, k) });
      const keys = [...accKeys, ...noAcc];
      const since = activity.eventsSinceTenant(t.tid);
      const c30 = countsOfKeys(t.tid, keys, today - 29, today);
      const kind = kindOf(t);
      const own = kind === "personal" ? (tAcc.find((a) => a.status === "active") ?? tAcc[0]) : undefined;
      customers.set(t.tid, {
        ...customerUsage({ kind, status: tenantStatus(t), internal: t.internal === true, seats: t.seats, members: ms, personalLabel: own ? (members.get(own.aid)?.usage.label ?? null) : null, openedAt: openedAtOf(t), subscriptionUntil: t.subscription_until, now: t0, ledgerSince, tasksDone30: since === null ? null : (c30?.done_ok ?? 0), deliveries30: since === null ? null : (c30 ? c30.approved + c30.exported : 0), eventsSince: since }),
        keys,
        no_account_keys: noAcc,
      });
    }
    const v: ActSnap = { t0, today, ledgerSince, members, persons, customers };
    actMemo = { key, at: t0, v };
    return v;
  };
  const { coverageOut, customerUsageOut, cohortPersons, activityOverview, personUsageRow, personUsageDetail, tenantActivity, firmMemberUse } = createActivityViews(cp);
  const billRow = (t: TenantRecord, month: string) => {
    const plan = planFor(t);
    const { q } = qOf(t);
    const rows = book.monthRows(month).filter((r) => r.tid === t.tid);
    const agg = emptyAgg();
    // 第 62 批：价目生效前（未定价）的行另按现行价估算（只读，不计入用量价值与成本）；待对账的估算另列
    let unpricedValue = 0;
    let unpricedCost = 0;
    for (const r of rows) {
      addAgg(agg, rowAgg(r));
      if (r.usage && r.value_micro === null) {
        const m = repriceNow(r);
        unpricedValue += m.value_micro ?? 0;
        unpricedCost += m.cost_micro ?? 0;
      }
    }
    // 加量只有本期有记录（跨期清零）。历史月份按该期结束时记下的套餐、席位、单价与加量算（第 56 批，云端审计 1-A：原先一律按“现在”的
    // 套餐与席位、加量恒为 0）；没有记录的更早月份（或按周计期的套餐）仍按当前值，并标 basis = current_estimate，界面写明是估算
    const cur = periodBounds("month", now()).key === month;
    const h = cur ? undefined : q.history.find((x) => x.period === month && x.seats !== undefined);
    const boost = cur ? q.boosts.reduce((s2, x) => s2 + x.pct, 0) : (h?.boost_pct ?? 0);
    // 服务在这个月之前就到期（含合同提前终止）：不再有席位费，不计进应收合计
    const lapsed = cur && !!t.subscription_until && t.subscription_until.slice(0, 10) < `${month}-01`;
    const billPlan: PlanSpec = h ? { ...plan, id: h.plan_id ?? plan.id, label: h.plan_label ?? plan.label, seat_price_cny: h.seat_price_cny ?? null, boost_price_factor: h.boost_price_factor ?? plan.boost_price_factor } : plan;
    const billSeats = lapsed ? 0 : (h?.seats ?? t.seats);
    const basis = cur ? "current" : h ? "period_end" : "current_estimate";
    // V55 D5：有合同的月份按合同折算（年费 ÷ 12 × 席位 + 加购份数 × 单价）；超出部分按结算周期另出结算单，不摊到月
    const ctr = contractOfMonth(t.billing, month);
    // 月中起、到期或提前终止的月份按合同内的天数折算：终止后整月照收，会和“应退”对不上
    const span = ctr ? contractDaysIn(ctr, month) : null;
    const byContract = ctr
      ? ((seatFee: number, boostFee: number, cost: number | null) => ({ contract: ctr.no, contract_days: span!.days, month_days: span!.total, boost_pack_cny: ctr.overage_per_10pct_cny ?? null, seat_price_cny: Math.round((seatPriceOfYear(ctr, contractYearOf(ctr, month)) / 12) * 100) / 100, seat_fee_cny: seatFee, boost_fee_cny: boostFee, revenue_cny: Math.round((seatFee + boostFee) * 100) / 100, margin_cny: cost === null ? null : Math.round((seatFee + boostFee - cost) * 100) / 100 }))(
          Math.round((seatPriceOfYear(ctr, contractYearOf(ctr, month)) / 12) * billSeats * (span!.days / span!.total) * 100) / 100,
          Math.round((boost / 10) * billSeats * (ctr.overage_per_10pct_cny ?? 0) * 100) / 100,
          agg.requests > 0 && agg.uncosted > 0 && agg.cost_micro === 0 ? null : microToCny(agg.cost_micro),
        )
      : {};
    return { tid: t.tid, name: t.name ?? t.tid.replace(/^ten_/, ""), plan: { id: billPlan.id, label: billPlan.label }, seats: billSeats, basis, ...periodBill({ plan: billPlan, seats: billSeats, boost_pct: boost, value_micro: agg.value_micro, cost_micro: agg.cost_micro, unpriced: agg.unpriced, uncosted: agg.uncosted, requests: agg.requests }), ...byContract, requests: agg.requests, tokens: agg.tokens_in + agg.tokens_out, unpriced_rows: agg.unpriced, unpriced_note: agg.unpriced ? "价目生效前" : null, unpriced_est_value_cny: agg.unpriced ? cny(unpricedValue) : null, unpriced_est_cost_cny: agg.unpriced ? cny(unpricedCost) : null, pending_reconcile: agg.pending ?? 0, est_value_cny: cny(agg.est_value_micro ?? 0), est_cost_cny: cny(agg.est_cost_micro ?? 0) };
  };
  /** V55 D5：一份结算单的导出（xlsx 分表、csv 连排）：明细、各月用量、按成员、按匿名事项、返还。不含成本与内部金额口径。 */
  const statementFile = (t: TenantRecord, x: Statement, format: string): { type: string; filename: string; body: Buffer } => {
    const at = firmBilling.usageAttachment(t, x);
    const pct = (v: number | null): string => (v === null ? "" : v > 0 && v < 0.001 ? "<0.1%" : `${Math.round(v * 1000) / 10}%`);
    const parts: { name: string; header: string[]; rows: (string | number | null)[][]; widths: number[] }[] = [
      {
        name: "结算单",
        header: ["项目", "数量", "单位", "单价（元）", "金额（元）"],
        rows: [...x.lines.map((l) => [l.what, l.qty, l.unit, l.price_cny, l.amount_cny]), ["合计", null, null, null, x.amount_cny], ["结算单号", x.no, null, null, null], ["合同编号", x.contract_no, null, null, null], ["期间", `${x.from} 至 ${x.to}`, null, null, null], ["开票", x.invoice ? `${x.invoice.no}（${x.invoice.on}）` : "未开票", null, null, null], ...(x.adjusted ? [["合同提前终止后的应收", null, null, null, x.adjusted.amount_cny]] : []), ["收款", x.payment ? `${x.payment.on} 收 ${x.payment.amount_cny} 元` : receivedOf(x) > 0 ? `已收 ${receivedOf(x)} 元，还差 ${owedOf(x)} 元` : "未收款", null, null, null], ...(x.void ? [["状态", "已作废", null, null, null]] : [])],
        widths: [34, 18, 36, 14, 14],
      },
    ];
    if (x.kind === "overage") {
      parts.push({ name: "各月用量", header: ["月份", "已用占团队额度", "超出份数（负数为没用满）", "加购额度"], rows: x.months.map((m) => [m.month, pct(m.used_ratio), m.over_packs, m.boost_pct ? `${m.boost_pct}%` : ""]), widths: [12, 18, 26, 12] });
      parts.push({ name: "按成员", header: ["成员", "请求数", "占比"], rows: at.members.map((m) => [m.name, m.requests, pct(m.share)]), widths: [20, 12, 12] });
      parts.push({ name: "按事项（匿名编号）", header: ["匿名事项编号", "请求数", "占比"], rows: at.matters.map((m) => [m.anon, m.requests, pct(m.share)]), widths: [44, 12, 12] });
      parts.push({ name: "失败返还", header: ["成员", "日期", "返还（占每席额度）"], rows: at.refunds.map((f) => [f.name, dayOf(Date.parse(f.decided_at ?? f.received_at)), pct(f.share)]), widths: [20, 14, 20] });
    }
    if (format === "xlsx") return { type: XLSX_TYPE, filename: `statement-${x.no}.xlsx`, body: writeXlsx(parts) };
    return { type: "text/csv; charset=utf-8", filename: `statement-${x.no}.csv`, body: Buffer.from(csv(["分类", "1", "2", "3", "4", "5"], parts.flatMap((g) => [[g.name, ...g.header], ...g.rows.map((row) => [g.name, ...row])]))) };
  };
  const statementOf = (t: TenantRecord, id: string, withVoid: boolean): Statement => {
    const x = firmBilling.state(t).statements.find((y) => y.id === id && (withVoid || !y.void));
    if (!x) throw new CpError(404, "statement_unknown", "没有这份结算单");
    return x;
  };
  const deviceRow = (t: TenantRecord, d: DeviceRecord) => {
    const a = accountOfMember(t.tid, d.cert.memberId);
    const live = [...sessions.values()].some((x) => x.device_id === d.cert.deviceId && accounts.get(x.aid)?.tid === t.tid && sessionLive(x, now()));
    const flags: string[] = [];
    const since = dayOf(now() - 30 * DAY_MS);
    if (!d.revoked_at && (!d.client_seen_on || d.client_seen_on < since)) flags.push("stale");
    // 第 71 批（V45，B-6）：“版本过旧”与本所 · 电脑同一口径——低于云端设置的最低版本（原先比的是全平台见过的最新版本，且每台都全表扫一遍）
    if (!d.revoked_at && ((d.client_version && (d.client_version === "legacy" || (clients.min_version && cmpVer(d.client_version, clients.min_version) < 0))) || teamClientBelow(t, d))) flags.push("outdated");
    // suspended 的实际口径：账号闸开着且这台电脑没有有效登录（不看有没有请求）；控制台标“未登录（账号闸）”，中性色
    if (!d.revoked_at && t.accounts_required === true && !live) flags.push("suspended");
    // 没有账号的成员：设备编号与成员编号里含成员标识（可能是姓名拼音），只给证书指纹（复核 RA10B-05）
    // 第 71 批：state——signed_in 登录中 / signed_out 已退出登录（资料还在那台电脑上，可再登录）/ revoked 已移除
    const state = d.revoked_at ? "revoked" : live ? "signed_in" : "signed_out";
    // 第 71 批（第二轮，07）：成员姓名与系统（最近一次桌面登录上报的），界面用来显示“某某的 Mac”这类派生名
    const lastDesk = [...sessions.values()].filter((x) => x.device_id === d.cert.deviceId && x.kind === "desktop" && accounts.get(x.aid)?.tid === t.tid).sort((x, y) => y.last_seen_at.localeCompare(x.last_seen_at))[0];
    // 第 72 批（D-304）：issuer——firm_root（律所根签发，可接收团队共享事项）/ account_ca（账号签发钥直接登记，团队共享前待管理员确认）
    return { tid: t.tid, tenant_name: t.name ?? t.tid.replace(/^ten_/, ""), issuer: certIssuerOf(d.cert), share_pending: sharePending(t, d.cert.deviceId), device_id: a ? d.cert.deviceId : `fp:${certFingerprint(d.cert)}`, name: d.name ?? null, member_name: a?.name ?? null, platform: lastDesk?.client.platform ?? null, uid: a ? d.cert.memberId : null, aid: a?.aid ?? null, email: a?.email ?? null, role: d.cert.role, client_version: d.client_version ?? null, last_seen_on: d.client_seen_on ?? null, last_active_at: deviceLastActive(t.tid, d.cert.deviceId, null), registered_at: d.registered_at, revoked_at: d.revoked_at, session: live ? "active" : "none", state, flags };
  };
  const cmpVer = (x: string, y: string): number => {
    const px = x.split(/[.-]/).map((n) => Number(n) || 0);
    const py = y.split(/[.-]/).map((n) => Number(n) || 0);
    for (let i = 0; i < 3; i++) if ((px[i] ?? 0) !== (py[i] ?? 0)) return (px[i] ?? 0) - (py[i] ?? 0);
    return 0;
  };
  /** 第 72 批（契约 §8）：邮箱打码（首字符 + *** + 域名）。 */
  const maskEmail = (e: string | null): string | null => (e ? e.replace(/^(.)[^@]*(@.*)$/, "$1***$2") : null);
  /** 第 72 批（契约 §8）：人员行（一行 = 一个人：主账号 + 各工作空间）。 */
  const personRow = (pr: AccountRecord) => ({
    aid: pr.aid,
    name: pr.name,
    phone_masked: pr.phone?.masked ?? null,
    email_masked: maskEmail(pr.email),
    status: pr.status,
    // 第 76 批（C-1）：输错密码过多、暂时锁定（列表“状态”列与 ?state=locked 同一口径）
    locked: pr.status !== "disabled" && locked(pr, now()) > 0,
    created_at: pr.created_at,
    last_login_at: pr.last_login_at,
    workspaces: workspacesOf(pr).map((x) => {
      const t = tenants.get(x.tid);
      const s0 = t?.seatsByUser.get(uidOfAccount(x));
      // 第 72 批（控制台 W-5）：带停用来源，列表上分得清“已移出团队 / 团队停用”（team）与“平台停用”（platform）
      return { aid: x.aid, tid: x.tid, kind: t ? kindOf(t) : ("team" as const), name: t?.name ?? x.tid.slice(4), role: x.role, status: x.status, ...(x.disabled_by ? { disabled_by: x.disabled_by } : {}), ...(x.disabled_kind ? { disabled_kind: x.disabled_kind } : {}), seat: !!s0 && !s0.revoked_at };
    }),
  });
  const accountRow = (a: AccountRecord) => {
    const t = tenants.get(a.tid);
    let usedRatio: number | null = null;
    if (t) {
      const { q, ctx } = qOf(t);
      const ml = memberLimitOf(ctx, uidOfAccount(a), q);
      usedRatio = ratio(usedOf(q, ctx, uidOfAccount(a)), ml.limit ?? seatUnits(ctx));
    }
    return {
      aid: a.aid,
      // 第 72 批（契约 §8）：关联账号显示这个人（主账号）的邮箱与手机号；person = 主账号 aid（主账号自身为自己）
      email: emailOf(a),
      person: primaryOf(a).aid,
      kind: t ? kindOf(t) : null,
      disabled_by: a.disabled_by ?? null,
      disabled_kind: a.disabled_kind ?? null,
      name: a.name,
      status: a.status,
      disabled_reason: a.disabled_reason,
      tid: a.tid,
      tenant_name: t?.name ?? a.tid.replace(/^ten_/, ""),
      role: a.role,
      member_slug: a.member_slug,
      created_at: a.created_at,
      created_via: a.created_via,
      new_device_confirm: !!a.new_device_confirm,
      // 第 62 批：手机号只给打码；凭哪个注册邀请码注册
      phone: phoneOfPerson(a)?.masked ?? null,
      invite_id: a.invite_id ?? null,
      last_login_at: a.last_login_at,
      has_password: primaryOf(a).pw !== null,
      mfa_enrolled: !!primaryOf(a).second_factor,
      devices: accountDevices(a).filter((d) => !d.revoked_at).length,
      // 第 71 批（V45）：登录中的电脑（有有效会话、未移除）——电脑数上限按这个口径计
      devices_signed_in: ((live) => accountDevices(a).filter((d) => !d.revoked_at && live.has(d.cert.deviceId)).length)(new Set(liveSessionsOf(a.aid).map((x) => x.device_id).filter(Boolean))),
      device_limit: deviceLimitOf(a),
      // 第 71 批（B-2）：单设值与来源——控制台预填单设值，不再把生效值当单设值写回
      device_limit_custom: a.device_limit ?? null,
      device_limit_source: a.device_limit !== null && a.device_limit !== undefined ? "account" : t && planFor(t).device_limit ? "plan" : "default",
      sessions_active: liveSessionsOf(a.aid).length,
      quota_limit: a.quota_limit,
      used_ratio: usedRatio,
      locked: locked(a, now()) > 0,
      // 第 74 批（D-316 / D-313，控制台）：交接计数（只有两个数与上报时刻，不含事项信息）与离开团队的时刻（签名离开名单里记的）
      handover: a.handover && typeof a.handover.reported_at === "string" ? { sole_owner_matters: a.handover.sole_owner_matters, controller_matters: a.handover.controller_matters, reported_at: a.handover.reported_at } : null,
      departed_at: t?.departed?.[uidOfAccount(a)]?.at ?? null,
      locked_s: locked(a, now()),
      // 第四轮（05）：待律所管理员批准的新电脑台数；是否占席（个人客户不讲席位，给 null）
      devices_pending: t ? [...t.joinRequests.values()].filter((j) => j.status === "pending" && j.kind !== "upgrade" && j.member_slug === a.member_slug).length : 0,
      seat_used: t && !personalOf(t) ? ((s) => !!s && !s.revoked_at)(t.seatsByUser.get(uidOfAccount(a))) : null,
    };
  };
  const accountUsage = (a: AccountRecord) => {
    const t = tenantOf(a.tid);
    const { q, ctx } = qOf(t);
    const unit = ctx.plan.quota_unit;
    const uid = uidOfAccount(a);
    const agg = book.member(t.tid, uid, q.period_from, q.period_to);
    const ml = memberLimitOf(ctx, uid, q);
    const denom = ml.limit ?? seatUnits(ctx);
    const used = usedIn(unit, agg);
    const from = dayOf(now() - 29 * DAY_MS);
    const daily = [...book.daily(null, from, dayOf(now()))].length ? lastDays(30).map((day) => ({ day, used: unitOut(unit, usedIn(unit, book.member(t.tid, uid, day, day))), requests: book.member(t.tid, uid, day, day).requests })) : [];
    const models = [...book.group("member", t.tid, q.period_from, q.period_to)].length ? memberModels(t.tid, uid, q.period_from, q.period_to, unit) : [];
    const pb = periodBounds(ctx.plan.period, now());
    return { unit, period: { kind: ctx.plan.period, key: pb.key, start: pb.start, resets_at: pb.resets_at }, used: unitOut(unit, used), total: unitOut(unit, denom), used_ratio: ratio(used, denom), denominator: ml.limit !== null ? ml.source : "seat_quota", enforced: ml.limit !== null, requests: agg.requests, tokens: agg.tokens_in + agg.tokens_out, value_cny: agg.requests && agg.unpriced && !agg.value_micro ? null : cny(agg.value_micro), by_model: models, daily };
  };
  const lastDays = (n: number): string[] => Array.from({ length: n }, (_, i) => dayOf(now() - (n - 1 - i) * DAY_MS));
  /** 成员按模型（账本没有“成员 × 模型”的聚合：从已载入行现算）。 */
  const memberModels = (tid: string, uid: string, from: string, to: string, unit: "tokens" | "cny") => {
    const m = new Map<string, Agg>();
    for (const r of book.query({ tid, from, to, limit: 200 }).rows) {
      if (r.uid !== uid) continue;
      const k = r.alias ?? "";
      addAgg(m.get(k) ?? (m.set(k, emptyAgg()), m.get(k)!), { requests: 1, tokens_in: r.usage?.input ?? 0, tokens_cached: r.usage?.cached ?? 0, tokens_out: r.usage?.output ?? 0, value_micro: r.value_micro ?? 0, cost_micro: r.cost_micro ?? 0, errors: 0, estimated: 0, unpriced: 0, uncosted: 0 });
    }
    return [...m].map(([alias, a]) => ({ alias, used: unitOut(unit, usedIn(unit, a)), requests: a.requests }));
  };
  const tenantUsage = (t: TenantRecord) => {
    const { q, ctx } = qOf(t);
    const unit = ctx.plan.quota_unit;
    const tot = totalsOf(q, ctx);
    const used = usedOf(q, ctx);
    const view = quotaView(q, ctx, { detail: true, uid: null, sid: null, memberName: () => null });
    const byMember = [...book.group("member", t.tid, q.period_from, q.period_to)].map(([k, a]) => {
      const uid = k.split("\u0000")[1] || null;
      const acc = uid ? accountOfMember(t.tid, uid) : undefined;
      const u = usedIn(unit, a);
      const ml = uid ? memberLimitOf(ctx, uid, q) : { limit: null };
      return { aid: acc?.aid ?? null, uid, email: acc ? emailOf(acc) : null, name: acc?.name ?? null, used: unitOut(unit, u), used_ratio_of_firm: ratio(u, tot.total), own_ratio: ratio(u, ml.limit ?? seatUnits(ctx)), requests: a.requests };
    }).sort((x, y) => y.used_ratio_of_firm - x.used_ratio_of_firm);
    return {
      unit,
      period: view.period,
      used: unitOut(unit, used),
      total: unitOut(unit, tot.total),
      used_ratio: ratio(used, tot.total),
      burst: view.burst,
      history: view.history,
      daily: lastDays(30).map((day) => {
        const a = book.tenant(t.tid, day, day);
        return { day, used: unitOut(unit, usedIn(unit, a)), requests: a.requests };
      }),
      by_model: view.models,
      by_account: byMember,
      boosts: q.boosts,
      cap_set_at: q.cap_set_at,
      cap_set_by: q.cap_set_by === null ? null : issuerKind(q.cap_set_by),
      unreconciled_leases: Object.values(q.leases).filter((l) => l.unreconciled).length,
      open_leases: Object.values(q.leases).filter((l) => !l.closed_at).length,
    };
  };
  const alertView = (x: AlertRecord) => ({ ...x, tenant_name: x.tid ? (tenants.get(x.tid)?.name ?? x.tid.replace(/^ten_/, "")) : null, email: x.aid && accounts.get(x.aid) ? emailOf(accounts.get(x.aid)!) : null });
  /** 账本行的计费说明（用量明细与 CSV 显示）。 */
  const billingNote = (r: UsageRow): string =>
    r.reconcile === "pending" ? (r.partial ? "服务出错，用量按估算（不计费，成本待对账）" : "上游未给出用量，按估算（不计费，待对账）") : r.partial ? "服务出错（已产生成本，不计费）" : r.backfill ? "历史补录" : r.usage && r.value_micro === null ? "价目生效前（未定价）" : r.retry_of ? "重试" : "";
  /** 按现行价目重算一行（只给“价目生效前”的行做只读估算；不写回账本）。 */
  const repriceNow = (r: UsageRow): { value_micro: number | null; cost_micro: number | null } => {
    const u = r.usage ?? r.est_usage ?? r.partial_usage;
    if (!u) return { value_micro: null, cost_micro: null };
    return moneyOf(resolvePrice(currentPrices(routing), routing, r.alias, r.upstream_model)?.rates, billedOf(u));
  };
  const usageRowView = (r: UsageRow) => {
    const est = r.usage && r.value_micro === null ? repriceNow(r) : null;
    return {
      ...r,
      billing_note: billingNote(r),
      tenant_name: tenants.get(r.tid)?.name ?? r.tid.replace(/^ten_/, ""),
      email: r.aid ? (accounts.get(r.aid) ? emailOf(accounts.get(r.aid)!) : null) : null,
      value_cny: r.value_micro === null ? null : cny(r.value_micro),
      cost_cny: r.cost_micro === null ? null : cny(r.cost_micro),
      // 第 62 批：待对账行的估算金额；价目生效前的行按现行价的只读估算（都不计入合计）
      est_value_cny: typeof r.est_value_micro === "number" ? cny(r.est_value_micro) : null,
      est_cost_cny: typeof r.est_cost_micro === "number" ? cny(r.est_cost_micro) : null,
      unpriced_est_value_cny: est && est.value_micro !== null ? cny(est.value_micro) : null,
      unpriced_est_cost_cny: est && est.cost_micro !== null ? cny(est.cost_micro) : null,
    };
  };
  const dayParam = (qs: URLSearchParams, k: string, dflt: string): string => {
    const v = qs.get(k);
    if (v === null || v === "") return dflt;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new CpError(400, "date_invalid", `${k} 须为 YYYY-MM-DD`);
    return v;
  };
  const usageQuery = (qs: URLSearchParams, limitMax: number) => {
    const lim = Number(qs.get("limit") ?? "50");
    return {
      from: dayParam(qs, "from", dayOf(now() - 29 * DAY_MS)),
      to: dayParam(qs, "to", dayOf(now())),
      ...(qs.get("tid") ? { tid: qs.get("tid")! } : {}),
      ...(qs.get("aid") ? { aid: qs.get("aid")! } : {}),
      ...(qs.get("alias") ? { alias: qs.get("alias")! } : {}),
      ...(qs.get("outcome") ? { outcome: qs.get("outcome")! } : {}),
      ...(qs.get("request_id") ? { request_id: qs.get("request_id")! } : {}),
      ...(qs.get("cursor") ? { cursor: qs.get("cursor")! } : {}),
      limit: Number.isSafeInteger(lim) && lim >= 1 ? Math.min(lim, limitMax) : 50,
    };
  };
  const csvCell = (v: unknown) => {
    const t = v === null || v === undefined ? "" : String(v);
    // 防 CSV 公式注入：以 = + - @ 开头的加单引号
    const safe = /^[=+\-@]/.test(t) ? `'${t}` : t;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const csv = (header: string[], rows: unknown[][]) => `﻿${[header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
  const planView = (p: PlanSpec) => ({ ...p, seat_quota_display: p.quota_unit === "tokens" ? `${p.seat_quota} tokens` : `¥${p.seat_quota}` });
  /** 账号写操作的律所审计（律所可见流水：执行者 = 运营编号，目标 = 账号编号，不记邮箱）。 */
  const accountAudit = (a: AccountRecord, action: string, who: StaffWho) => audit({ tid: a.tid, actor: { kind: "ops", id: who.operator }, action, target: a.aid, result: "ok" });
  const accountOf = (aid: string): AccountRecord => {
    const a = accounts.get(aid);
    if (!a) throw new CpError(404, "account_unknown", "没有这个账号");
    return a;
  };
  // ─── V55 G1a：上游变更双人复核——改模型服务（地址、密钥、参数）与模型目录，另一位有路由权限的人批准才生效；生效即告示全部团队的管理员 ───
  const routeTarget = (r: RoutingState, kind: RouteChange["kind"], id: string): Record<string, unknown> | null => ((kind === "provider" ? r.providers.find((x) => x.id === id) : r.models.find((x) => x.alias === id)) as unknown as Record<string, unknown> | undefined) ?? null;
  const routeBase = (r: RoutingState, kind: RouteChange["kind"], id: string): string => {
    const x = routeTarget(r, kind, id);
    if (!x) return "none";
    // 探测时刻、更新人之类与配置无关的字段不算变化
    const { probe_requested_at: _p, updated_at: _u, updated_by: _b, created_at: _c, ...rest } = x;
    return sha256Hex(JSON.stringify(rest));
  };
  const applyRoute = (r: RoutingState, c: Pick<RouteChange, "kind" | "op" | "target">, b: Record<string, unknown>, by: string): boolean => {
    if (c.kind === "provider") return c.op === "upsert" ? upsertProvider(r, c.target, b, now(), by, routingKeyId) : (deleteProvider(r, c.target, now(), by), false);
    return c.op === "upsert" ? upsertModel(r, c.target, b, now(), by) : (deleteModel(r, c.target, now(), by), false);
  };
  /** 变了什么（给人看的类别；不含地址与密钥）。 */
  const routeWhat = (kind: RouteChange["kind"], op: RouteChange["op"], x: Record<string, unknown> | null, y: Record<string, unknown> | null): string[] => {
    if (op === "delete") return ["删除"];
    if (!x) return ["新增"];
    const ne = (k: string): boolean => JSON.stringify(x[k] ?? null) !== JSON.stringify(y?.[k] ?? null);
    const out: string[] = [];
    if (kind === "provider") {
      if (ne("base_url")) out.push("服务地址");
      if (ne("key_sealed") || ne("use_local_key")) out.push("密钥");
      if (ne("vendor")) out.push("厂商");
    } else {
      if (ne("targets")) out.push("使用的模型服务与型号");
      if (ne("allow_cross_vendor")) out.push("跨厂商切换");
      if (ne("is_default")) out.push("是否缺省");
    }
    if (ne("enabled")) out.push(y?.enabled ? "启用" : "停用");
    if (ne("label")) out.push("名称");
    return out.length ? out : ["其他参数"];
  };
  const announceUpstream = (kind: RouteChange["kind"], label: string, what: string[]): void => {
    for (const t of tenants.values()) {
      if (kindOf(t) !== "team") continue;
      gov.notify(t, gov.withRole(t, "admin"), { kind: "upstream_changed", level: "info", title: "模型服务有变更", text: `${kind === "provider" ? "模型服务商" : "模型"}“${label}”：${what.join("、")}。本所的数据仍只发往中软网关，再由网关发往已登记的模型服务。有疑问请联系中软客服。` });
    }
  };
  const staffLabel = (aid: string | null): string | null => (aid ? (staff.get(aid)?.name ?? aid) : null);
  const routeChangeView = (c: RouteChange) => {
    const { body, base: _base, ...rest } = c;
    // 给复核人看的具体内容：密钥只有尾号，密文不回
    const shown = body ? Object.fromEntries(Object.entries(body).map(([k, v]) => (k === "key_sealed" ? [k, v === null ? null : "（已加密）"] : [k, v]))) : null;
    const cur = c.status === "pending" ? routeTarget(routing, c.kind, c.target) : null;
    const before = cur ? Object.fromEntries(Object.keys(shown ?? {}).map((k) => [k, k === "key_sealed" ? (cur[k] ? `（已加密，尾号 ${String(cur.key_hint ?? "")}）` : null) : (cur[k] ?? null)])) : null;
    return { ...rest, proposed_by_name: staffLabel(c.proposed_by), decided_by_name: staffLabel(c.decided_by), before, after: shown };
  };
  const submitRouteChange = (kind: RouteChange["kind"], op: RouteChange["op"], target: string, b: Record<string, unknown>, who: StaffWho): unknown => {
    // 先在副本上做一遍：不合格的当场退回，不进待复核
    const probe = structuredClone(routing);
    const before = structuredClone(routeTarget(routing, kind, target));
    const created = applyRoute(probe, { kind, op, target }, b, who.operator);
    const after = routeTarget(probe, kind, target);
    const label = String((after ?? before)?.label ?? target);
    const what = routeWhat(kind, op, before, after);
    // 只停用（事故时要能马上停）：不等复核，照样告示
    const stopOnly = op === "upsert" && what.length === 1 && what[0] === "停用";
    if (upstreamReview === "off" || stopOnly) {
      applyRoute(routing, { kind, op, target }, b, who.operator);
      announceUpstream(kind, label, what);
      return { ok: true, created, routing: routingView(routing, routingKeyId) };
    }
    if (routeChanges.some((c) => c.status === "pending" && c.kind === kind && c.target === target)) throw new CpError(409, "change_pending", "这一项已有一份变更在等复核：请先处理或撤回");
    const c: RouteChange = { id: newId("rch"), kind, op, target, label, what, body: b, base: routeBase(routing, kind, target), proposed_by: who.operator, proposed_at: iso(), expires_at: iso(now() + 7 * DAY_MS), status: "pending", decided_by: null, decided_at: null };
    routeChanges.unshift(c);
    routeChanges.length = Math.min(routeChanges.length, 200);
    return { __status: 202, ok: true, pending: true, change: routeChangeView(c), routing: routingView(routing, routingKeyId) };
  };
  const decideRouteChange = (id: string, act: "approve" | "reject" | "withdraw", who: StaffWho): unknown => {
    const c = routeChanges.find((x) => x.id === id);
    if (!c) throw new CpError(404, "change_unknown", "没有这份变更");
    if (c.status !== "pending" || Date.parse(c.expires_at) <= now()) throw new CpError(409, "change_closed", "这份变更已经处理过或已过期");
    if (act === "withdraw" ? c.proposed_by !== who.operator : c.proposed_by === who.operator) throw new CpError(403, act === "withdraw" ? "change_not_yours" : "change_self_review", act === "withdraw" ? "只有提交人可以撤回" : "不能复核自己提交的变更：请另一位有路由权限的人处理");
    if (act === "approve") {
      if (routeBase(routing, c.kind, c.target) !== c.base) throw new CpError(409, "change_stale", "提交之后这一项又变过：请撤回后按现在的内容重新提交");
      applyRoute(routing, c, c.body ?? {}, c.proposed_by);
      announceUpstream(c.kind, c.label, c.what);
    }
    Object.assign(c, { status: act === "approve" ? "applied" : act === "reject" ? "rejected" : "withdrawn", decided_by: who.operator, decided_at: iso(), body: null });
    return { ok: true, change: routeChangeView(c), routing: routingView(routing, routingKeyId) };
  };

  /** 运营路由只按方法与路径确定（先鉴权、后解析请求体；复核 RA10B-21）；GET 可带查询串。 */
  const opsSpec = (method: string, p: string, qs: URLSearchParams): OpsSpec | null => {
    const none = () => null;
    const read = (action: string, run: () => unknown, perm: CpPermission = "tenant.read"): OpsSpec => ({ perm, action, tid: none, target: none, run });
    // ─── 平台人员与角色（第 46 批，契约 §3.4）：人员管理要 staff.manage，写操作要求复核 ───
    if (method === "GET" && p === "/v1/ops/roles") return { perm: null, action: "roles.read", tid: none, target: none, run: () => ({ roles: rolesView() }) };
    if (method === "GET" && p === "/v1/ops/staff") return read("staff.list", () => ({ staff: [...staff.values()].sort((x, y) => x.created_at.localeCompare(y.created_at)).map(staffRow) }), "staff.manage");
    if (method === "POST" && p === "/v1/ops/staff")
      return {
        perm: "staff.manage",
        action: "staff.create",
        tid: none,
        target: none,
        run: (b, who) => {
          const email = normalizeEmail(b.email);
          if (!email) throw new CpError(400, "email_invalid", "邮箱格式不对");
          if (emailTaken(email)) throw new CpError(409, "email_taken", "这个邮箱已有账号（律师账号或平台人员）");
          if (!validName(b.name)) throw new CpError(400, "name_invalid", "姓名须为 1–40 个字符");
          const prob = rolesProblem(b.roles);
          if (prob) throw new CpError(400, "roles_invalid", `角色${prob}`);
          const x = newStaffRecord({ email, name: String(b.name), roles: b.roles as PlatformRole[], by: who.operator });
          const c = issueAccountCode(x, "setup", 24 * 3600_000, who.operator);
          return { ok: true, staff: staffRow(x), setup_code: formatOneTimeCode(c.code), expires_at: c.expires_at };
        },
      };
    const sm = /^\/v1\/ops\/staff\/(stf_[A-Za-z0-9_-]{16})\/(roles|disable|enable|reset|reset-mfa)$/.exec(p);
    if (method === "POST" && sm) {
      const aid = sm[1]!;
      const act = sm[2]!;
      const ws = (run: (x: StaffRecord, b: Record<string, unknown>, who: StaffWho) => unknown): OpsSpec => ({ perm: "staff.manage", action: `staff.${act}`, tid: none, target: () => aid, run: (b, who) => run(staffOf(aid), b, who) });
      if (act === "roles")
        return ws((x, b, who) => {
          const prob = rolesProblem(b.roles);
          if (prob) throw new CpError(400, "roles_invalid", `角色${prob}`);
          const next = b.roles as PlatformRole[];
          if (x.aid === who.operator && !next.includes("sysadmin") && x.roles.includes("sysadmin")) throw new CpError(409, "cannot_demote_self", "不能去掉自己的系统管理员角色：请另一位系统管理员操作");
          if (x.status === "active" && x.roles.includes("sysadmin") && !next.includes("sysadmin") && activeSysadmins(x.aid).length === 0) throw new CpError(409, "last_sysadmin", "至少要保留一名有效的系统管理员");
          x.roles = [...next];
          return { ok: true, staff: staffRow(x) };
        });
      if (act === "disable")
        return ws((x, b, who) => {
          if (x.aid === who.operator) throw new CpError(409, "cannot_disable_self", "不能停用自己");
          if (b.reason !== undefined && (typeof b.reason !== "string" || b.reason.length > 100)) throw new CpError(400, "reason_invalid", "原因至多 100 个字符");
          if (x.status === "active" && x.roles.includes("sysadmin") && activeSysadmins(x.aid).length === 0) throw new CpError(409, "last_sysadmin", "至少要保留一名有效的系统管理员");
          x.status = "disabled";
          x.disabled_reason = typeof b.reason === "string" ? b.reason : null;
          const n = revokeSessions((y) => y.aid === x.aid, "staff_disabled");
          return { ok: true, sessions_revoked: n, staff: staffRow(x) };
        });
      if (act === "enable")
        return ws((x) => {
          x.status = "active";
          x.disabled_reason = null;
          x.failed = { count: 0, first_at: null, locked_until: null };
          return { ok: true, staff: staffRow(x) };
        });
      // V55 G0①：手机丢了、恢复码也没了——由另一位有人员管理权限的人重置；重置后他要重新输入密码并重新绑定
      if (act === "reset-mfa")
        return ws((x, _b, who) => {
          if (x.aid === who.operator) throw new CpError(409, "cannot_reset_self", "不能重置自己的两步验证：请另一位系统管理员操作（还有恢复码的，用恢复码登录后在“我的 → 安全”换手机）");
          if (!x.second_factor && !x.second_factor_pending) throw new CpError(409, "mfa_not_enrolled", "他还没有绑定两步验证");
          x.second_factor = null;
          x.second_factor_pending = null;
          const n = revokeSessions((y) => y.aid === x.aid, "mfa_reset");
          addAlert({ kind: "anomaly", level: "warn", tid: null, aid: null, provider: null, pct: null, message: `${x.name}（${x.email}）的两步验证已由${staff.get(who.operator)?.name ?? who.operator}重置，下次登录要重新绑定；不是本人要求的请立即停用这个账号` });
          return { ok: true, sessions_revoked: n, staff: staffRow(x) };
        });
      return ws((x, b, who) => {
        if (x.aid === who.operator) throw new CpError(409, "cannot_reset_self", "不能重置自己：请另一位系统管理员操作（自己改密码在“我的 → 安全”）");
        x.failed = { count: 0, first_at: null, locked_until: null };
        const n = revokeSessions((y) => y.aid === x.aid, "staff_reset");
        const c = issueAccountCode(x, x.pw ? "reset" : "setup", 24 * 3600_000, who.operator);
        return { ok: true, setup_code: formatOneTimeCode(c.code), expires_at: c.expires_at, sessions_revoked: n, staff: staffRow(x) };
      });
    }
    // ─── 总览 ───
    if (method === "GET" && p === "/v1/ops/overview")
      return { ...read("overview.read", () => null), run: (_b, who) => overviewFor(who, qs) };
    return opsSpecRest(method, p, qs);
  };
  /**
   * 总览按权限裁剪（第 46 批复核）：总览只要求 tenant.read，开通专员、客服也看得到——金额（用量价值、成本、应收、毛利）只给有 billing.read 的，
   * 请求与 token 只给有 usage.read 的；裁掉的字段整块不给（hidden 写明），控制台按 hidden 不画对应卡片，不显示成 0 或“未定价”。
   */
  const overviewFor = (who: StaffWho, qs: URLSearchParams) => {
    const o = overviewAll(qs) as Record<string, unknown> & { totals: Record<string, unknown>; daily: Record<string, unknown>[]; by_model: Record<string, unknown>[] };
    const hidden: string[] = [];
    if (!who.perms.includes("billing.read")) {
      hidden.push("billing");
      for (const k of ["value_cny", "cost_cny", "revenue_cny", "margin_cny", "unpriced_rows", "est_value_cny", "est_cost_cny"]) delete o.totals[k];
      for (const d of o.daily) for (const k of ["value_cny", "cost_cny"]) delete d[k];
      for (const m of o.by_model) delete m.value_cny;
    }
    if (!who.perms.includes("usage.read")) {
      hidden.push("usage");
      for (const k of ["requests", "tokens_in", "tokens_cached", "tokens_out", "errors", "estimated_rows", "tokens_cache_write", "pending_reconcile"]) delete o.totals[k];
      o.daily = [];
      o.by_model = [];
    }
    return { ...o, hidden };
  };
  const overviewAll = (qs: URLSearchParams) => {
    const days = Math.min(90, Math.max(7, Number(qs.get("days") ?? "30") || 30));
    const from = dayOf(now() - (days - 1) * DAY_MS);
    const to = dayOf(now());
    const b = periodBounds("month", now());
    const tot = book.daily(null, b.fromDay, b.toDay);
    const sum = emptyAgg();
    for (const a of tot.values()) addAgg(sum, a);
    const revenue = [...tenants.values()].map((t) => billRow(t, b.key).revenue_cny).reduce<number | null>((s2, v) => (v === null ? s2 : (s2 ?? 0) + v), null);
    const daily = book.daily(null, from, to);
    const allAcc = [...accounts.values()];
    const allDev = [...tenants.values()].flatMap((t) => [...t.devices.values()].filter((d) => !d.revoked_at).map((d) => deviceRow(t, d)));
    const since7 = iso(now() - 7 * DAY_MS);
    const byModel = new Map<string, Agg>();
    for (const t of tenants.values()) for (const [alias, a] of book.group("model", t.tid, b.fromDay, b.toDay)) addAgg(byModel.get(alias) ?? (byModel.set(alias, emptyAgg()), byModel.get(alias)!), a);
    const allTok = [...byModel.values()].reduce((s2, a) => s2 + a.tokens_in + a.tokens_out, 0);
    // 第 75 批（V49，A3 §1.2、§4.2）：“7 日活跃身份”原来是 7 天内登录过、“电脑 7 日活跃”是客户端进程在跑——都不是使用。
    // accounts.active_7d 改为近 7 日有效使用的人数（= WAU，按人；键名不变，见契约变更）；devices.active_7d 语义不变（在线），另标口径
    const activity0 = activityOverview();
    const snap0 = actSnap();
    const peopleLive = [...snap0.persons.values()].filter((p) => !p.usage.internal);
    return {
      generated_at: iso(),
      activity: activity0,
      period: { kind: "month", key: b.key, start: b.start, resets_at: b.resets_at },
      // 有用量却全部未定价：显示“未定价”（null），不显示 0
      totals: { requests: sum.requests, tokens_in: sum.tokens_in, tokens_cached: sum.tokens_cached, tokens_out: sum.tokens_out, value_cny: sum.unpriced && !sum.value_micro ? null : cny(sum.value_micro), cost_cny: sum.uncosted && !sum.cost_micro ? null : cny(sum.cost_micro), revenue_cny: revenue, margin_cny: revenue === null || (sum.uncosted && !sum.cost_micro) ? null : Math.round((revenue - cny(sum.cost_micro)) * 100) / 100, errors: sum.errors, estimated_rows: sum.estimated, unpriced_rows: sum.unpriced, tokens_cache_write: sum.tokens_cache_write ?? 0, pending_reconcile: sum.pending ?? 0, est_value_cny: cny(sum.est_value_micro ?? 0), est_cost_cny: cny(sum.est_cost_micro ?? 0) },
      accounts: { total: allAcc.length, active_7d: activity0.wau.value, active_7d_basis: "effective_use", never_used: activity0.people.never_used, logged_in_7d: allAcc.filter((a) => a.last_login_at && a.last_login_at >= since7).length, new_7d: allAcc.filter((a) => a.created_at >= since7).length, disabled: allAcc.filter((a) => a.status === "disabled").length },
      tenants: { total: tenants.size, active: [...tenants.values()].filter((t) => tenantStatus(t) === "active").length, pending: [...tenants.values()].filter((t) => tenantStatus(t) === "pending").length, expiring_30d: [...tenants.values()].filter((t) => Date.parse(t.subscription_until) > now() && Date.parse(t.subscription_until) < now() + 30 * DAY_MS).length },
      devices: { total: allDev.length, active_7d: allDev.filter((d) => d.last_seen_on && d.last_seen_on >= dayOf(now() - 7 * DAY_MS)).length, active_7d_basis: "online", flagged: allDev.filter((d) => d.flags.length > 0).length },
      daily: lastDays(days).map((day) => {
        const a = daily.get(day) ?? emptyAgg();
        // 第 75 批：active_people = 那天有效使用的人数（DAU，按人、不含内部客户），与用量同一时间轴
        return { day, requests: a.requests, tokens: a.tokens_in + a.tokens_out, value_cny: cny(a.value_micro), cost_cny: cny(a.cost_micro), errors: a.errors, active_people: dayKnown(dayNum(day), snap0.ledgerSince) ? peopleLive.filter((p) => p.days.has(dayNum(day))).length : null };
      }),
      by_model: [...byModel].map(([alias, a]) => ({ alias, label: modelLabel(alias), requests: a.requests, tokens: a.tokens_in + a.tokens_out, value_cny: cny(a.value_micro), share: ratio(a.tokens_in + a.tokens_out, allTok) })).sort((x, y) => y.tokens - x.tokens),
      attention: alerts.filter((x) => !x.acked_at).slice(0, 20).map(alertView),
      routing: { version: routing.version, providers: routing.providers.map((x) => { const h = routingView(routing, routingKeyId).providers.find((y) => y.id === x.id)?.health; return { id: x.id, label: x.label, enabled: x.enabled, state: x.enabled ? (h?.state ?? "unknown") : "disabled", latency_ms: h?.latency_ms ?? null, updated_at: h?.updated_at ?? null }; }) },
    };
  };
  const { regNote, policyView, inviteRow, inviteUses, inviteQuery, opsSpecRegistration } = createOpsRegistrationRoutes(cp);
  const { opsSpecRest } = createOpsRoutes(cp);
  const lastDaysBetween = (from: string, to: string): string[] => {
    const out: string[] = [];
    for (let t = Date.parse(`${from}T00:00:00+08:00`); out.length < 400; t += DAY_MS) {
      const d = dayOf(t);
      if (d > to) break;
      out.push(d);
    }
    return out;
  };
  // ─── 第 46 批：平台人员会话（契约 §2）；运营接口鉴权 = Bearer 会话 → 人员 → 角色权限 → 危险操作复核 → 先记访问审计再执行 ───
  /** 平台人员的内部访问审计（中软内部，不进律所流水）：不记密码、验证码与令牌。 */
  const staffAccess = (st: { aid: string; email: string } | null, action: string, result: string, sid?: string, target: string | null = null, source?: string) =>
    opsAccess({ at: iso(), action, operator: st?.aid ?? "-", ...(st ? { email: st.email } : {}), op_key: "session", roster_version: 0, tid: null, target, result, via: "session", ...(sid ? { session: sid.slice(0, 12) } : {}), ...(source ? { source } : {}), write: true });
  const staffAccessQuiet = (...a: Parameters<typeof staffAccess>) => {
    try {
      staffAccess(...a);
    } catch {
      // 失败的尝试本来就被拒了；成功的写不进去由调用方处理
    }
  };
  /** 请求里的会话（成员或人员）。人员会话闲置 30 分钟：每分钟往后推一次。 */
  const anySession = (req: IncomingMessage): { s: SessionRecord; a: AccountRecord | null; st: StaffRecord | null } => {
    const h = req.headers["x-kwl-session"] ?? (typeof req.headers.authorization === "string" ? /^Bearer\s+(kws1\..+)$/i.exec(req.headers.authorization)?.[1] : undefined);
    if (h === undefined) throw new AuthError(401, "session_required", "请先登录");
    const pt = parseSessionToken(Array.isArray(h) ? h[0] : h);
    const x = pt ? sessions.get(pt.sid) : undefined;
    if (!pt || !x || !sameHexStr(x.secret_hash, sha256Hex(pt.secret))) throw new AuthError(401, "session_invalid", "登录已失效，请重新登录");
    if (!isStaffId(x.aid)) {
      const r = sessionOf(req, true)!;
      return { s: r.s, a: r.a, st: null };
    }
    if (!sessionLive(x, now())) throw new AuthError(401, "session_expired", "登录已过期（闲置超过 30 分钟或已满 12 小时），请重新登录");
    const st = staff.get(x.aid);
    if (!st) throw new AuthError(401, "session_invalid", "登录已失效，请重新登录");
    if (st.status !== "active") throw new AuthError(403, "account_disabled", "账号已停用，请联系系统管理员");
    const t0 = now();
    if (t0 - Date.parse(x.last_seen_at) > 60_000) {
      x.last_seen_at = iso(t0);
      x.idle_expires_at = iso(Math.min(t0 + STAFF_SESSION_IDLE_MS, Date.parse(x.abs_expires_at)));
    }
    return { s: x, a: null, st };
  };
  const staffRow = (x: StaffRecord) => ({ ...staffView(x, consoleMfa), locked: locked(x, now()) > 0, sessions_active: liveSessionsOf(x.aid).length });
  const activeSysadmins = (exceptAid?: string) => [...staff.values()].filter((x) => x.status === "active" && x.roles.includes("sysadmin") && x.aid !== exceptAid);
  const newStaffRecord = (x: { email: string; name: string; roles: PlatformRole[]; by: string; pw?: ReturnType<typeof hashPassword> | null }): StaffRecord => {
    const rec: StaffRecord = { aid: newId("stf"), email: x.email, name: x.name.trim(), roles: [...x.roles], status: "active", disabled_reason: null, pw: x.pw ?? null, pw_changed_at: x.pw ? iso() : null, created_at: iso(), created_by: x.by, last_login_at: null, failed: { count: 0, first_at: null, locked_until: null } };
    staff.set(rec.aid, rec);
    staffByEmail.set(rec.email, rec.aid);
    return rec;
  };
  const staffOf = (aid: string): StaffRecord => {
    const x = staff.get(aid);
    if (!x) throw new CpError(404, "staff_unknown", "没有这位平台人员");
    return x;
  };
  const staffSessionView = (x: SessionRecord, cur: string | null) => ({ ...sessionView(x, cur), reauth_until: x.reauth_until ?? null, restricted: ((st) => (st ? staffRestriction(x, st) : null))(staff.get(x.aid)) });
  const staffAuthResult = (st: StaffRecord, token: string, x: SessionRecord) => ({
    ok: true,
    kind: "staff" as const,
    session_token: token,
    session: { sid: x.sid, kind: x.kind, idle_expires_at: x.idle_expires_at, restricted: staffRestriction(x, st) },
    account: staffView(st, consoleMfa),
  });
  /**
   * 平台人员登录：邮箱 + 密码正确即发会话，但没过第二因素的会话受限（V55 G0①：只能验证 / 绑定、看本人、退出）；不按来源 IP 限制（D-218）。
   * 另有：按来源每分钟限流（authRoute）、10 次错 / 15 分钟锁 15 分钟、停用即拒、只许网页、访问审计写不进去即不发会话。
   */
  const staffLogin = (res: ServerResponse, st: StaffRecord, b: Record<string, unknown>, src: string) => {
    const lk = locked(st, now());
    if (lk) {
      staffAccessQuiet(st, "staff.login", "rejected:account_locked", undefined, null, src);
      throw new CpError(423, "account_locked", `密码错误次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试`, { retry_after_s: lk });
    }
    if (!verifyPassword(b.password, st.pw)) {
      noteFailure(st, now());
      persistNow();
      staffAccessQuiet(st, "staff.login", "rejected:auth_invalid", undefined, null, src);
      throw new CpError(401, "auth_invalid", st.pw ? "邮箱或密码不正确" : "这个账号还没有设置密码：请用系统管理员给你的设置码设置密码");
    }
    // 人员专属的拒绝都在密码核对之后（不让人据此判断某个邮箱是不是平台人员）
    if (st.status !== "active") throw new CpError(403, "account_disabled", "账号已停用，请联系系统管理员");
    if (clientInfo(b.client).platform !== "web") throw new CpError(403, "staff_client_forbidden", "平台人员账号只能在网页控制台登录，不能登录桌面客户端");
    st.failed = { count: 0, first_at: null, locked_until: null };
    st.last_login_at = iso();
    const { token, rec } = newSession(st, "web", null, b.client);
    try {
      staffAccess(st, "staff.login", "ok", rec.sid, null, src);
    } catch {
      sessions.delete(rec.sid);
      throw new CpError(503, "ops_access_log_unavailable", "访问审计写不进去，暂时不能登录");
    }
    return send(res, 200, staffAuthResult(st, token, rec));
  };
  const OPS_LOGIN_GONE = new Set(["/v1/ops/login", "/v1/ops/logout", "/v1/ops/password"]);
  const opsRoute = async (req: IncomingMessage, res: ServerResponse, method: string, path: string, p: string, raw: string): Promise<void> => {
    // 运营路径按请求行原样匹配（不认点段与编码）：生产入口按原样路径判断来源网段，规范化后才落到运营路由的写法一律不认。GET 可带查询串
    const qi = path.indexOf("?");
    const pathOnly = qi < 0 ? path : path.slice(0, qi);
    if (pathOnly !== p || (qi >= 0 && method !== "GET")) throw new CpError(404, "not_found", "没有这条路由");
    if (OPS_LOGIN_GONE.has(p)) throw new CpError(410, "ops_login_removed", "运营登录已并入统一账号：请在控制台用邮箱和密码登录");
    // 第 53 批（D-218）：不按来源 IP 限制——鉴权只看平台人员会话与角色权限
    let cur: ReturnType<typeof anySession>;
    try {
      cur = anySession(req);
    } catch (e) {
      return authErr(e);
    }
    if (!cur.st) throw new CpError(403, "staff_required", "这是平台运营功能，律师账号不能使用");
    const { s, st } = cur;
    const perms = permsOf(st.roles);
    const who: StaffWho = { operator: st.aid, email: st.email, perms, sid: s.sid };
    denyRestricted(staffRestriction(s, st));
    if (method === "GET" && p === "/v1/ops/me") return send(res, 200, { ok: true, kind: "staff", account: staffView(st, consoleMfa), session: staffSessionView(s, s.sid) });
    const spec = opsSpec(method, p, new URLSearchParams(qi < 0 ? "" : path.slice(qi + 1)));
    if (!spec) throw new CpError(404, "not_found", "没有这条路由");
    // 第 75 批（A2）：系统管理员持有全部权限，“开通租户 ⟂ 发开通码”的职责分离对他不再由角色表保证——这两类写操作改为一律要复核，访问审计标 sod
    const sod = method !== "GET" && sodOverride(perms, spec.perm);
    const base = { action: spec.action, operator: st.aid, email: st.email, op_key: "session", roster_version: 0, via: "session" as const, session: s.sid.slice(0, 12), ...(sod ? { sod: "admin_override" as const } : {}), ...(method !== "GET" ? { write: true as const } : {}) };
    // 控制台评审 P2-10：被拒的记录也写租户——只取路径里能定的（spec.tid 传空请求体：路径参数照取，开通时写在请求体里的拿不到就是 null）；
    // 请求体此时不解析（先鉴权后解析，复核 RA10B-21）
    const tidFromPath = (): string | null => {
      try {
        return spec.tid({}) ?? null;
      } catch {
        return null;
      }
    };
    // 控制台评分第二轮 P3-D：被拒的记录同样写对象——只取路径里能定的（账号、席位等编号在路径里；写在请求体里的拿不到就是 null）
    const targetFromPath = (): string | null => {
      try {
        return spec.target({}) ?? null;
      } catch {
        return null;
      }
    };
    const reject = (code: string, err: CpError): never => {
      try {
        opsAccess({ at: iso(), ...base, tid: tidFromPath(), target: targetFromPath(), result: `rejected:${code}` });
      } catch {
        // 本来就拒绝
      }
      throw err;
    };
    // 先鉴权（权限、复核）后解析请求体（复核 RA10B-21）
    if (spec.perm !== null && !perms.includes(spec.perm)) reject("perm_denied", new CpError(403, "perm_denied", "没有这项权限：请联系系统管理员调整你的角色", { need: spec.perm }));
    const danger = sod || (spec.danger ?? (method !== "GET" && spec.perm !== null && DANGER_PERMISSIONS.has(spec.perm)));
    if (danger && !(s.reauth_until && Date.parse(s.reauth_until) > now())) reject("reauth_required", new CpError(401, "reauth_required", "这是敏感操作：请重新输入密码确认后再试"));
    const b = method === "GET" ? {} : parseJson(raw);
    const rec = { ...base, tid: spec.tid(b), target: spec.target(b) };
    // 先记“已请求”：记不进去即不执行（读操作只有这一处审计）
    try {
      opsAccess({ at: iso(), ...rec, result: "requested" });
    } catch {
      throw new CpError(503, "ops_access_log_unavailable", "运营访问审计写不进去");
    }
    let out: unknown;
    try {
      out = asOperator(st.aid, () => spec.run(b, who));
      // 第 62 批：短信“测试连接”“发送测试短信”要等短信平台（异步）；其余运营路由仍是同步的
      if (out instanceof Promise) out = await out;
    } catch (e) {
      try {
        opsAccess({ at: iso(), ...rec, result: `rejected:${e instanceof CpError || e instanceof QuotaError || e instanceof RoutingError || e instanceof PlanError || e instanceof RegError ? e.code : "error"}` });
      } catch {
        // 结果补记不进去：“已请求”一条已在
      }
      throw e;
    }
    try {
      opsAccess({ at: iso(), ...rec, result: "ok" });
    } catch {
      // 同上
    }
    if (out && typeof out === "object" && "__csv" in (out as object)) return sendCsv(res, out as CsvOut);
    if (out && typeof out === "object" && "__file" in (out as object)) {
      const f = (out as { __file: { type: string; filename: string; body: Buffer } }).__file;
      return sendFile(res, f.type, f.filename, f.body);
    }
    if (out && typeof out === "object" && "__status" in (out as object)) {
      const { __status, ...rest } = out as { __status: number };
      return send(res, __status, rest);
    }
    send(res, 200, out);
  };
  const sendCsv = (res: ServerResponse, c: CsvOut) => {
    persistNow();
    res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-length": Buffer.byteLength(c.__csv), "cache-control": "no-store", "content-disposition": `attachment; filename="${c.filename.replace(/[^A-Za-z0-9._-]/g, "_")}"` });
    res.end(c.__csv);
  };

  // ─── 第 44 批：账号接口（/v1/auth/*；不需要设备身份，已激活设备登录时可带设备签名把会话绑到本机） ───
  const authErr = (e: unknown): never => {
    if (e instanceof AuthError) throw new CpError(e.status, e.code, e.message, e.extra);
    throw e;
  };
  /** 被拒的尝试（动态码输错等）也进本所操作记录，与其他被拒记录同一限速（不让人撑大流水）。 */
  const appendRejected = (a: AccountRecord, action: string, result: string): void => {
    const e = { tid: a.tid, actor: { kind: "account" as const, id: a.aid }, action, target: a.aid };
    try {
      if (rejectedAllowed(e)) auditLog.append({ ...e, result }, iso());
    } catch {
      // 记不进去不改变“已拒绝”
    }
  };
  const accountMark = (res: ServerResponse, a: AccountRecord, action: string) => auditCtx.set(res, { entry: { tid: a.tid, actor: { kind: "account", id: a.aid }, action, target: a.aid }, written: false });
  /** 客户端最低版本（契约 §2.5）：桌面客户端带的版本低于它 → 426；网页与没报版本的不拦。 */
  const minVersionGate = (client: unknown): void => {
    const c = clientInfo(client);
    if (!clients.min_version || c.platform === "web" || !c.version) return;
    if (compareVersion(c.version, clients.min_version) < 0) throw new CpError(426, "client_outdated", `客户端版本过旧，请升级到 ${clients.min_version} 或以上`, { min_version: clients.min_version });
  };
  /** 平台人员的 /v1/auth/*（会话已核验）：本人、退出、改密码、吊销会话、复核（只要密码）。 */
  const staffAuthRoute = (res: ServerResponse, method: string, p: string, raw: string, s: SessionRecord, st: StaffRecord): void => {
    const pwOk = (v: unknown): boolean => {
      const lk = locked(st, now());
      if (lk) throw new CpError(423, "account_locked", `尝试次数过多，请 ${Math.ceil(lk / 60)} 分钟后再试`, { retry_after_s: lk });
      return verifyPassword(v, st.pw);
    };
    const failed = (code: string, message: string): never => {
      noteFailure(st, now());
      persistNow();
      staffAccessQuiet(st, `staff.${p.slice("/v1/auth/".length).replace(/\//g, "_")}`, `rejected:${code}`, s.sid);
      throw new CpError(401, code, message);
    };
    const restricted = staffRestriction(s, st);
    if (method === "GET" && p === "/v1/auth/me")
      return send(res, 200, { ok: true, kind: "staff", account: staffView(st, consoleMfa), session: staffSessionView(s, s.sid), sessions: restricted ? [] : liveSessionsOf(st.aid).map((x) => staffSessionView(x, s.sid)), mfa: factorView(st, consoleMfa === "required") });
    if (method === "POST" && p === "/v1/auth/logout") {
      revokeSessions((x) => x.sid === s.sid, "logout");
      staffAccessQuiet(st, "staff.logout", "ok", s.sid);
      return send(res, 200, { ok: true });
    }
    denyRestricted(restricted);
    if (method === "POST" && p === "/v1/auth/password") {
      const b = parseJson(raw);
      if (!pwOk(b.current)) failed("auth_invalid", "当前密码不正确");
      const probs = passwordProblems(b.next, st.email);
      if (probs.length) throw new CpError(400, "password_weak", `密码需要：${probs.join("、")}`, { rules: probs });
      st.pw = hashPassword(String(b.next));
      st.pw_changed_at = iso();
      const n = revokeSessions((x) => x.aid === st.aid && x.sid !== s.sid, "password_changed");
      staffAccessQuiet(st, "staff.password_change", "ok", s.sid);
      return send(res, 200, { ok: true, other_sessions_revoked: n });
    }
    const sr = /^\/v1\/auth\/sessions\/(ses_[A-Za-z0-9_-]{16})\/revoke$/.exec(p);
    if (method === "POST" && sr) {
      const x = sessions.get(sr[1]!);
      if (!x || x.aid !== st.aid) throw new CpError(404, "session_unknown", "没有这个登录");
      revokeSessions((y) => y.sid === x.sid, "user_revoked");
      return send(res, 200, { ok: true });
    }
    if (method === "POST" && p === "/v1/auth/reauth") {
      const b = parseJson(raw);
      if (!pwOk(b.password)) failed("reauth_invalid", "密码不正确");
      if (consoleMfa === "required" && st.second_factor) secondFactorOrThrow(st, b.code, s, (code) => staffAccessQuiet(st, "staff.reauth", `rejected:${code}`, s.sid));
      st.failed = { count: 0, first_at: null, locked_until: null };
      s.reauth_until = iso(now() + REAUTH_MS);
      staffAccessQuiet(st, "staff.reauth", "ok", s.sid);
      return send(res, 200, { ok: true, reauth_until: s.reauth_until });
    }
    if (/^\/v1\/auth\/devices\//.test(p)) throw new CpError(403, "member_only", "平台人员账号没有电脑可解绑");
    if (p === "/v1/auth/phone") throw new CpError(403, "member_only", "平台人员账号没有手机号可绑定");
    throw new CpError(404, "not_found", "没有这条路由");
  };
  const { secondFactorOrThrow, mfaRoute, authRoute } = createAuthRoutes(cp);
  const { route } = createDeviceRoutes(cp);

  // ═══ 第 72 批（D-305，契约 §3）：团队邀请、就地升级、移出 / 退出团队、席位分配；统一归属断言（A3 R6） ═══
  /** 归属断言：这个账号是这个租户的成员，否则 404（不区分“不存在”与“别家的”）。新接口与 /v1/firm/* 一律经它取成员。 */
  const requireMemberOf = (t: TenantRecord, aid: string): AccountRecord => {
    const x = accounts.get(aid);
    if (!x || x.tid !== t.tid) throw new CpError(404, "account_unknown", "本团队没有这个成员");
    return x;
  };
  /** 归属断言：这台电脑是这名成员的（同一租户），否则 404。 */
  const requireDeviceOf = (t: TenantRecord, x: AccountRecord, deviceId: string): DeviceRecord => {
    const d = x.tid === t.tid ? accountDevices(x).find((y) => y.cert.deviceId === deviceId) : undefined;
    if (!d) throw new CpError(404, "device_unknown", "这台电脑不属于这名成员");
    return d;
  };
  const TEAM_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  const TEAM_CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}$/;
  const TEAM_INVITE_TTL_MS = 7 * DAY_MS;
  const teamInviteMac = (code: string): string => createHmac("sha256", codePepper).update(`kwl-team-invite/1\n${code}`).digest("hex");
  const normalizeTeamCode = (v: unknown): string | null => {
    if (typeof v !== "string" || v.length > 40) return null;
    const x = v.toUpperCase().replace(/[\s-]/g, "");
    return TEAM_CODE_RE.test(x) ? x : null;
  };
  const newTeamCode = (): string => {
    let out = "";
    for (const x of randomBytes(16)) out += TEAM_CODE_ALPHABET[x % TEAM_CODE_ALPHABET.length];
    return out;
  };
  const inviteStatusOf = (r: TeamInviteRecord): TeamInviteRecord["status"] => (r.status === "open" && Date.parse(r.expires_at) <= now() ? "expired" : r.status);
  const teamInviteView = (r: TeamInviteRecord) => ({ id: r.id, name: r.name, role: r.role, phone_hint: r.phone_hint ?? null, created_by: r.created_by.startsWith("staff:") ? "platform" : "team", created_at: r.created_at, expires_at: r.expires_at, status: inviteStatusOf(r), accepted_by: r.accepted_by ?? null, accepted_at: r.accepted_at ?? null });
  /** 接受邀请的来源限流：同一来源 10 分钟内 10 次没核对上（码错、过期、已用）即暂停（防枚举；核对成功不计）。 */
  const inviteWindow = new Map<string, { win: number; n: number }>();
  /**
   * 按码找团队邀请：码错、过期、已用、已撤销、租户不是团队或订阅已到期，统一 400 invite_invalid（不区分，防枚举）。
   * count = false：同一请求里第二次核对（注册时核过验证码再看一次），不再计入限流。
   */
  const findTeamInvite = (src: string, raw: unknown, count = true, phoneMasked?: string | null): { t: TenantRecord; r: TeamInviteRecord } => {
    const win = Math.floor(now() / 600_000);
    if (count) {
      if (inviteWindow.size > 50_000) for (const [k, w] of inviteWindow) if (w.win !== win) inviteWindow.delete(k);
      const w = inviteWindow.get(src);
      if (w && w.win === win && w.n >= 10) throw new CpError(429, "rate_limited", "邀请码尝试过于频繁，请 10 分钟后再试");
    }
    const fail = () => {
      if (count) {
        const w = inviteWindow.get(src);
        if (!w || w.win !== win) inviteWindow.set(src, { win, n: 1 });
        else w.n += 1;
      }
      return new CpError(400, "invite_invalid", "邀请码不正确或已失效：请向团队管理员重新获取");
    };
    const code = normalizeTeamCode(raw);
    if (!code) throw fail();
    const mac = teamInviteMac(code);
    for (const t of tenants.values())
      for (const r of t.team_invites?.values() ?? [])
        if (sameHexStr(r.code_hash, mac)) {
          if (inviteStatusOf(r) !== "open" || kindOf(t) !== "team" || !licenseValid(t)) throw fail();
          if (phoneMasked !== undefined && !hintMatches(r, phoneMasked)) throw fail();
          return { t, r };
        }
    throw fail();
  };
  /** 发一张团队邀请（团队管理员会话或运营代发）：码只此一次明文。 */
  const createTeamInvite = (t: TenantRecord, b: Record<string, unknown>, by: string) => {
    if (kindOf(t) !== "team") throw new CpError(409, "upgrade_required", "个人工作室要先升级为团队，才能邀请同事");
    if (!validName(b.name)) throw new CpError(400, "name_invalid", "请填写被邀请人的姓名（1–40 个字符）");
    const role = b.role === undefined ? "lawyer" : b.role;
    if (role !== "lawyer" && role !== "partner" && role !== "assistant" && role !== "admin") throw new CpError(400, "role_invalid", "角色须为 lawyer / partner / assistant / admin");
    let hint: string | null = null;
    if (b.phone_hint !== undefined && b.phone_hint !== null && b.phone_hint !== "") {
      const ph = typeof b.phone_hint === "string" ? normalizePhone(b.phone_hint) : null;
      if (!ph && !(typeof b.phone_hint === "string" && /^[0-9*]{3,11}$/.test(b.phone_hint))) throw new CpError(400, "phone_hint_invalid", "手机号提示须为手机号或其打码（如 139****7201）");
      // 只存打码，不存完整手机号
      hint = ph ? maskPhone(ph) : String(b.phone_hint);
    }
    const inv = t.team_invites ?? (t.team_invites = new Map());
    for (const [k, r] of inv) if (inviteStatusOf(r) !== "open" && Date.parse(r.created_at) + 90 * DAY_MS < now()) inv.delete(k);
    if ([...inv.values()].filter((r) => inviteStatusOf(r) === "open").length >= 200) throw new CpError(409, "invites_too_many", "未接受的邀请太多：请先撤销不用的邀请");
    const code = newTeamCode();
    const at = now();
    const r: TeamInviteRecord = { id: newId("tiv"), code_hash: teamInviteMac(code), name: String(b.name).trim(), role, phone_hint: hint, created_by: by, created_at: iso(at), expires_at: iso(at + TEAM_INVITE_TTL_MS), status: "open" };
    inv.set(r.id, r);
    return { invite: teamInviteView(r), code: code.match(/.{4}/g)!.join("-") };
  };
  const teamTrialSeats = (): number => {
    const v = (catalog.settings as { team_trial_seats?: unknown }).team_trial_seats;
    return typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= 1000 ? v : 3;
  };
  /**
   * 个人工作室就地升级为团队（契约 §3.1；同一 tid，不可逆）：kind → team、成员电脑策略 auto、改名；试用期内席位 = max(现席位, team_trial_seats ?? 3)；套餐不变。
   * 事项、成果、电脑都不动。审计明细只记数字（审计流水的 detail 只收数字）：席位前后、是否改名。
   */
  const upgradeTeam = (t: TenantRecord, nameRaw: unknown): Record<string, number> => {
    if (kindOf(t) !== "personal") throw new CpError(409, "not_personal", "这个工作空间已经是团队");
    const mine = [...accounts.values()].filter((x) => x.tid === t.tid);
    if (mine.length !== 1) throw new CpError(409, "not_sole_member", "只有个人工作室的唯一成员可以把它升级为团队");
    const name = typeof nameRaw === "string" ? nameRaw.trim() : "";
    if (name.length < 2 || name.length > 40 || !validDisplayName(name)) throw new CpError(400, "team_name_invalid", "团队名称须为 2～40 个字");
    const seatsFrom = t.seats;
    const renamed = (t.name ?? "") !== name ? 1 : 0;
    const trial = t.plan === catalog.settings.trial_plan;
    const seatsTo = trial ? Math.max(t.seats, teamTrialSeats()) : t.seats;
    if (seatsTo !== t.seats) viaRoute(() => ops.setPlan(t.tid, { seats: seatsTo }));
    t.kind = "team";
    gov.edit(t).office_members = [];
    // 团队加电脑走团队自己的批准：个人的“新电脑先确认”不再适用，留着会关不掉
    for (const x of mine) delete x.new_device_confirm;
    t.personal = false;
    t.member_device_policy = "auto";
    t.name = name;
    t.directoryVersion += 1;
    feedVersion += 1;
    return { seats_from: seatsFrom, seats_to: t.seats, renamed, trial: trial ? 1 : 0 };
  };
  /** 收回席位（不吊销设备）；返回是否真的收回了一个。 */
  const releaseSeat = (t: TenantRecord, uid: string): boolean => {
    const s0 = t.seatsByUser.get(uid);
    if (!s0 || s0.revoked_at) return false;
    s0.revoked_at = iso();
    t.directoryVersion += 1;
    feedVersion += 1;
    return true;
  };
  /** 手动分配席位（团队管理员 / 运营）：不超过席位数。 */
  /**
   * 第 74 批（QB-7）：“重置开通”的前提——运营恢复“律所根已登记、却没有任何管理员账号”的律所（负责人在登录页“使用开通码”开通、电脑上没有账号，
   * 之后同码、新码都被“根已登记即拒创始码”挡住）。要求账号登录、要求开通码、律所根已登记、订阅没终止，且没有任何管理员账号（停用的也算），
   * 也没有曾为管理员的账号（第 74 批 SR3-P1-2：创始 / 自助注册的账号即使已被降级也算；最后一个管理员账号不能降级）。
   * 返回不满足的原因（null = 可以重置）。“根已登记即拒创始码”本身不放宽：重置之前那条照旧拒；重置要复核、记审计，重置后的新码另由开通专员发。
   */
  const activationResetProblem = (t: TenantRecord): { code: string; message: string } | null => {
    if (t.accounts_required !== true) return { code: "reset_not_applicable", message: "这家客户不要求账号登录：不适用重置开通" };
    if (t.activation_required !== true) return { code: "reset_not_applicable", message: "这家客户开通不要求开通码（旧租户）：不适用重置开通" };
    if (tenantStatus(t) === "terminated") return { code: "tenant_terminated", message: "订阅已终止：不能重置开通" };
    if (!t.root_public_key_pem) return { code: "not_enrolled", message: "这家律所还没有开通：由开通专员发创始开通码即可，不用重置" };
    if ([...accounts.values()].some((a) => a.tid === t.tid && a.role === "admin")) return { code: "has_admin", message: "这家律所已有管理员账号：不能重置开通" };
    // 第 74 批（SR3-P1-2）：曾为管理员的账号也算——创始 / 自助注册 / 离所工作室的账号建立时即管理员（1.9.0 之前可能已被先停用、再降级）。
    // 1.9.0 起最后一个管理员账号（含停用的）不能降级（demoteBlocked），管理员账号不会从有变成没有，所以“此刻没有”即“从没有过”
    if ([...accounts.values()].some((a) => a.tid === t.tid && (a.created_via === "founder_code" || a.created_via === "self" || a.created_via === "team_exit"))) return { code: "has_admin", message: "这家律所有过管理员账号（创始账号已停用或被降级也算）：不能重置开通" };
    return null;
  };
  /**
   * 重置开通：撤下已登记的律所根，连同它签发的电脑（账号签发钥登记的电脑不靠律所根，保留）、律所公钥包、管理员签过的策略与连接器；
   * 收回没有账号的成员的席位（席位编号记入 retired_seats，照旧按吊销下发）；作废还没用的开通码、成员邀请与待批准的入组申请。
   * 之后这家律所回到“待开通”，由开通专员重发创始开通码，负责人在注册页填码注册。返回各项件数（进审计 detail，只有数字）。
   */
  const resetActivation = (t: TenantRecord, by: string): { devices: number; seats: number; codes: number; join_requests: number } => {
    const withAccount = new Set([...accounts.values()].filter((a) => a.tid === t.tid).map((a) => uidOfAccount(a)));
    let devices = 0;
    for (const [id, d] of [...t.devices]) {
      if (certIssuerOf(d.cert) === "account_ca") continue;
      t.devices.delete(id);
      devices += 1;
    }
    t.preRevoked.clear();
    let seats = 0;
    for (const [uid, x] of [...t.seatsByUser]) {
      if (withAccount.has(uid)) continue;
      t.retired_seats = [...(t.retired_seats ?? []), x.sid];
      t.seatsByUser.delete(uid);
      seats += 1;
    }
    let codes = 0;
    for (const r of t.activations.values()) {
      if (r.via_account || (r.status !== "open" && r.status !== "claimed")) continue;
      r.status = "revoked";
      r.member.name = null;
      codes += 1;
    }
    let joinRequests = 0;
    for (const jr of t.joinRequests.values()) {
      if (jr.status !== "pending") continue;
      Object.assign(jr, { status: "rejected", decided_at: iso(), decided_by: by });
      joinRequests += 1;
    }
    t.root_public_key_pem = null;
    t.firm_bundle = null;
    t.connectors.clear();
    t.connectorsVersion += 1;
    t.drafts.clear();
    publishStrictest(t);
    t.directoryVersion += 1;
    feedVersion += 1;
    return { devices, seats, codes, join_requests: joinRequests };
  };
  const assignSeat = (t: TenantRecord, x: AccountRecord): SeatRecord => {
    const uid = uidOfAccount(x);
    const cur = t.seatsByUser.get(uid);
    if (cur && !cur.revoked_at) throw new CpError(409, "seat_assigned", "这名成员已经有席位");
    if (x.status !== "active") throw new CpError(409, "account_disabled", "停用的成员不能分配席位：请先启用");
    const used = [...t.seatsByUser.values()].filter((y) => !y.revoked_at).length;
    if (used >= t.seats) throw new CpError(409, "seats_full", `席位已用满（共 ${t.seats} 个）：请先收回一个席位，或联系中软增加席位`);
    t.seatCounter += 1;
    const rec: SeatRecord = { sid: `seat_${t.tid}_${t.seatCounter}`, uid, assigned_at: iso(), revoked_at: null };
    // 第 76 批（控制台评分第一轮 P2-1 追查时发现）：新分配会覆盖这名成员被收回的旧席位记录，旧编号随之从吊销席位里掉出去——
    // 收回前签的旧席位令牌（最长 seatTtl）在网关、检索又能用；再收回新席位时他仍能用 AI。旧编号的令牌还可能有效时记入 retired_seats，照旧按吊销下发
    if (cur?.revoked_at && now() - Date.parse(cur.revoked_at) < (seatTtl + 3600) * 1000 && !(t.retired_seats ?? []).includes(cur.sid)) t.retired_seats = [...(t.retired_seats ?? []), cur.sid];
    t.seatsByUser.set(uid, rec);
    t.directoryVersion += 1;
    feedVersion += 1;
    return rec;
  };
  const lastAdmin = (t: TenantRecord, x: AccountRecord): boolean => x.role === "admin" && x.status === "active" && ![...accounts.values()].some((y) => y.tid === t.tid && y.aid !== x.aid && y.role === "admin" && y.status === "active");
  /**
   * 第 74 批（SR3-P1-2）：这是本律所 / 团队里最后一个管理员**账号**（不论启用、停用、已移出）。降级（运营代办、团队侧）与按邀请回到团队改角色都不能让
   * 管理员账号从有变成没有——“重置开通”的前提“没有任何管理员账号”因此只对从没有过管理员的律所成立（原来先停用、再降级即可绕过）。
   */
  const lastAdminAccount = (t: TenantRecord, x: AccountRecord): boolean => x.role === "admin" && ![...accounts.values()].some((y) => y.tid === t.tid && y.aid !== x.aid && y.role === "admin");
  /** 降级前的管理员保护（有效管理员 + 管理员账号两道）；不拦返回 null。 */
  const demoteBlocked = (t: TenantRecord, x: AccountRecord, role: string): CpError | null => {
    if (role === "admin") return null;
    if (lastAdmin(t, x)) return new CpError(409, "last_admin", "这是本团队最后一名有效管理员，不能降级");
    if (lastAdminAccount(t, x)) return new CpError(409, "last_admin", "这是本团队最后一个管理员账号（已停用的也算），不能降级：请先把另一位成员设为管理员");
    return null;
  };
  /**
   * 移出团队（契约 §3.4；退出团队同一效果）：停用这个成员身份（disabled_by = team）+ 释放席位 + 吊销会话；设备记录保留（离所交接后再移除）。
   * 停用的成员设备随订阅进暂停名单（网关 ≤ 15 秒拒绝）；这个人的其他工作空间不受影响。
   */
  /** 安全审查 P2-3：撤回这名成员发出、还没被接受的团队邀请（移出、退出、从管理员降级时）；返回撤回张数。 */
  const revokeInvitesBy = (t: TenantRecord, x: AccountRecord): number => {
    let n = 0;
    for (const r of t.team_invites?.values() ?? [])
      if (r.created_by === `account:${x.aid}` && inviteStatusOf(r) === "open") {
        r.status = "revoked";
        n += 1;
      }
    return n;
  };
  /** 第 74 批（D-316）：成员行与移出应答里的交接计数（没上报过为 null）。 */
  const handoverOf = (x: AccountRecord): HandoverReport | null =>
    x.handover && typeof x.handover.reported_at === "string" ? { sole_owner_matters: x.handover.sole_owner_matters, controller_matters: x.handover.controller_matters, reported_at: x.handover.reported_at } : null;
  /**
   * 第 74 批（D-316）：移出前核对交接状态——上报过、计数 > 0 而请求没带 waive_handover: true → 409 handover_pending（带计数，不含任何事项信息）；
   * 没上报过（旧客户端、长期离线）不拦。计数只是提示，不构成权限。
   */
  const handoverGate = (x: AccountRecord, b: Record<string, unknown>): { report: HandoverReport | null; waived: boolean } => {
    const report = handoverOf(x);
    const pending = !!report && (report.sole_owner_matters > 0 || report.controller_matters > 0);
    if (pending && b.waive_handover !== true) {
      throw new CpError(409, "handover_pending", `${x.name}的电脑上报他还是 ${report!.sole_owner_matters} 个团队共享事项的唯一负责人${report!.controller_matters > 0 ? `、管着 ${report!.controller_matters} 个事项的同事之间同步` : ""}：请先请他交接，或勾选“放弃交接”后再移出`, { handover: report });
    }
    return { report, waived: pending };
  };
  /** 移出审计明细里的一项（审计明细至多 4 项）：放弃了交接记 handover_waived = 1；当时的两个计数另记一条 team.handover_waived。 */
  const handoverAudit = (ho: { report: HandoverReport | null; waived: boolean }): Record<string, number> => (ho.waived ? { handover_waived: 1 } : {});
  /** 放弃交接的那一条审计（只收数字：当时上报的两个计数）；没放弃为 null。 */
  const handoverWaivedEntry = (t: TenantRecord, actor: CpAuditActor, x: AccountRecord, ho: { report: HandoverReport | null; waived: boolean }): Omit<AuditEntry, "result"> | null =>
    ho.waived && ho.report ? { tid: t.tid, actor, action: "team.handover_waived", target: x.aid, detail: { sole_owner_matters: ho.report.sole_owner_matters, controller_matters: ho.report.controller_matters } } : null;
  /** 第 74 批（D-329）：这个人领到试用的时刻（null = 没领过）；主账号上还没有字段的（进程内新建、没经过读回）按回填口径现算。 */
  const trialAt = (pr: AccountRecord): string | null => (pr.trial_granted_at === undefined ? trialEvidenceAt(pr, [...accounts.values()].filter((y) => y.person === pr.aid)) : pr.trial_granted_at);
  /** 第 74 批（D-329）：现在离开团队、云端为他开的个人工作室带不带试用——从没领过试用、且平台注册策略为开放。 */
  const exitStudioTrial = (a: AccountRecord): boolean => catalog.settings.registration === "open" && trialAt(primaryOf(a)) === null;
  /** 这个人除了 x 还有没有可用的工作空间（成员身份有效、租户还在）。 */
  const hasOtherWorkspace = (x: AccountRecord): boolean => workspacesOf(primaryOf(x)).some((y) => y.aid !== x.aid && memberActive(y) && tenants.has(y.tid));
  /**
   * 第 74 批（D-317，A6 C-4）：离开团队（被移出 / 本人退出）时这个人没有别的可用工作空间（多为凭团队邀请注册的人）——为他开一个个人工作室：
   * 新租户（与自助注册同一套餐与试用口径：trial_plan / trial_seats / trial_days），新律所根由他的电脑首次登录时生成（onboarding needs_founder_setup）；
   * 账号是指向他主账号的关联账号（邮箱、手机号、密码仍在主账号上，原手机号照常登录），登录缺省进这里。
   * 与原团队完全隔离：不迁入任何团队事项、设备、席位与额度；不记原团队任何信息。平台停用这个人时不开。返回新账号（没开为 null）。
   */
  const openExitStudio = (x: AccountRecord): AccountRecord | null => {
    if (personBlocked(x) || hasOtherWorkspace(x)) return null;
    const pr = primaryOf(x);
    const set = catalog.settings;
    const email = emailOf(x);
    const name = `${pr.name}的工作室`.slice(0, 40);
    // 第 74 批（D-329，SR-P0-1）：试用按人只给一次——只有这个人从没领过试用、且平台注册策略为开放（不填码即可自助领试用）时带标准试用；
    // 否则建为内置“无 AI 额度”套餐的工作室（可登录、看本机内容；要用 AI 须购买）。开通方式记 team_exit（运营可单列）
    const trial = exitStudioTrial(pr);
    const nt = viaRoute(() =>
      ops.createTenant({ tid: newFirmTid(email ?? ""), edition: "team", seats: trial ? set.trial_seats : 1, subscriptionDays: set.trial_days, plan: trial ? set.trial_plan : NO_AI_PLAN_ID, ...(validDisplayName(name) ? { name } : {}), activationRequired: true, accountsRequired: true, createdVia: "team_exit" }),
    );
    if (trial) pr.trial_granted_at = iso();
    else if (pr.trial_granted_at === undefined) pr.trial_granted_at = trialAt(pr);
    const at = iso();
    const y: AccountRecord = { aid: newId("acc"), email: null, name: pr.name, status: "active", disabled_reason: null, tid: nt.tid, member_slug: newMemberSlug(nt, email), role: "admin", pw: null, pw_changed_at: null, created_at: at, created_via: "team_exit", last_login_at: null, failed: { count: 0, first_at: null, locked_until: null }, device_limit: null, quota_limit: null, person: pr.aid };
    accounts.set(y.aid, y);
    indexAccount(y);
    pr.last_workspace = y.aid;
    feedVersion += 1;
    return y;
  };
  /** 个人工作室开出来的那条审计（记在新工作室自己的流水里，执行者是这个人在工作室的账号；不记原团队任何信息）。 */
  const exitStudioEntry = (y: AccountRecord): Omit<AuditEntry, "result"> => ({ tid: y.tid, actor: { kind: "account", id: y.aid }, action: "workspace.exit_studio", target: y.aid, detail: { trial: tenants.get(y.tid)?.plan === NO_AI_PLAN_ID ? 0 : 1 } });
  const removeMember = (t: TenantRecord, x: AccountRecord, reason: string): { sessions_revoked: number; seat_released: number; invites_revoked: number; studio: AccountRecord | null } => {
    // FX3：已是本人退出的再被“移出”仍记退出（否则“移出 → 启用”就绕过了“退出的只能重新邀请”）
    const wasLeft = x.status === "disabled" && x.disabled_kind === "left";
    x.status = "disabled";
    // 安全审查 P0-1：已被平台停用的保持 platform（否则“移出 → 启用”就绕过了平台停用）
    if (x.disabled_by !== "platform") x.disabled_by = "team";
    // 设计评分 C12：记下是被移出还是本人退出（成员列表与“用户”页据此分开显示；启用时清掉）
    if (x.disabled_by !== "platform") x.disabled_kind = reason === "team_left" || wasLeft ? "left" : "removed";
    const seat = releaseSeat(t, uidOfAccount(x)) ? 1 : 0;
    const n = revokeSessions((y) => y.aid === x.aid, reason);
    const inv = revokeInvitesBy(t, x);
    // 第 76 批第二轮评分 7-5/9-3：他“账号新电脑”的认领与待批准申请一并作废（原来留着：管理员仍看得到、可批准，他的新电脑一直显示“还在等批准”）
    voidAccountJoins(t, x, "member_removed");
    const pr = primaryOf(x);
    if (pr.last_workspace === x.aid) delete pr.last_workspace;
    // 第 74 批（D-317）：没有别的可用工作空间 → 开个人工作室（调用方据 studio 记审计；不回给管理员——那是这个人在别处的信息）
    const studio = openExitStudio(x);
    feedVersion += 1;
    return { sessions_revoked: n, seat_released: seat, invites_revoked: inv, studio };
  };
  /**
   * 安全审查 P2-3：邀请带 phone_hint 时，接受人（这个人的主账号）验证过的手机号末 4 位须与之一致；没有手机号即不符。
   * 不符与码错同样回 invite_invalid（不区分，防枚举）。
   */
  const hintMatches = (r: TeamInviteRecord, masked: string | null): boolean => {
    if (!r.phone_hint) return true;
    const want = (/(\d+)$/.exec(r.phone_hint)?.[1] ?? "").slice(-4);
    if (!want) return true;
    return !!masked && masked.endsWith(want);
  };
  /** 发重置短信给成员本人绑定的手机号（A3 R3：管理员拿不到明文）。dry-run 部署只记录、不回码。 */
  const sendResetSmsTo = async (x: AccountRecord): Promise<{ phone_masked: string; expires_in_s: number; dry_run?: true; delivery?: "unconfirmed" }> => {
    const pr = primaryOf(x);
    const phone = pr.phone ? openText(sealKey, pr.phone.sealed, `kwl-account-phone/1\n${pr.aid}`) : null;
    if (!phone) throw new CpError(409, "phone_unbound", "这名成员还没有绑定手机号：请让本人在登录页用“忘记密码”找回，或联系中软客服");
    const mode = smsMode(sms, smsAllowDryRun, "reset");
    if (!mode.ok) throw smsFail(mode.code);
    const pm = phoneMacOf(phone);
    smsBudget(pm, "firm-admin");
    const code = newSmsCode(sms.code_length);
    const rec = issueSmsCode("reset", pm, code);
    const logBase = { at: iso(), purpose: "reset" as SmsPurpose, phone: maskPhone(phone), by: null };
    const reply = { phone_masked: maskPhone(phone), expires_in_s: sms.ttl_minutes * 60 };
    if (mode.mode === "dry_run") {
      logSms({ ...logBase, result: "dry_run", code: null, provider_code: null });
      return { ...reply, dry_run: true };
    }
    const creds = smsCreds(sms, sealKey);
    if (!creds) {
      reg.smsCodes.delete(rec.id);
      throw smsFail("sms_not_configured");
    }
    persistNow();
    const r = await outsideLock(submailSendCode(creds, { to: phone, project: smsProject(sms, "reset")!, code, signName: sms.sign_name!, ttlMinutes: sms.ttl_minutes }, smsOpts));
    // 第 75 批（O-2）：超时同律师端发码——保留验证码、如实说“可能已发出”
    if (!r.ok && smsDeliveryUnknown(r.code)) {
      logSms({ ...logBase, result: "unconfirmed", code: r.code, provider_code: r.provider_code });
      persistNow();
      return { ...reply, delivery: "unconfirmed" };
    }
    if (!r.ok) {
      reg.smsCodes.delete(rec.id);
      logSms({ ...logBase, result: "failed", code: r.code, provider_code: r.provider_code });
      persistNow();
      throw smsFail(r.code);
    }
    logSms({ ...logBase, result: "sent", code: null, provider_code: null });
    return reply;
  };

  // ═══ 第 46 批：成员网页接口（契约 §3.2、§3.3）：/v1/me/*（成员本人）、/v1/firm/*（admin 读写、partner 只读，其余 403） ═══
  const aggOut = (x: Agg) => ({ tokens_in: x.tokens_in, tokens_cached: x.tokens_cached, tokens_out: x.tokens_out, requests: x.requests, value_cny: x.requests && x.unpriced && !x.value_micro ? null : cny(x.value_micro), errors: x.errors });
  // 第 72 批（A1 M8）：用量“按模型”的显示名与客户端模型目录同一口径（modelMetaOf：占位名换成 K3 / K2.6）
  function modelLabel(alias: string): string {
    // 第 77、78 批：托管智能体的两个计费别名不在路由表里——给律师与运营看用途名，不露别名
    if (alias === "kha-research") return "专业数据库检索";
    if (alias === "kha-office") return "通用办公（PPT、文档等）";
    const m = routing.models.find((x) => x.alias === alias);
    return m ? modelMetaOf(m).label : alias;
  }
  const daysOf = (url: URL) => Math.min(90, Math.max(1, Number(url.searchParams.get("days") ?? "30") || 30));
  const memberLabel = (t: TenantRecord, uid: string | null) => {
    const acc = uid ? accountOfMember(t.tid, uid) : undefined;
    return acc ? acc.name : uid ? uid.replace(`usr_${t.tid.slice(4)}_`, "") : "（未关联成员）";
  };
  const firmRecordView = (t: TenantRecord, r: UsageRow) => ({ at: r.at, request_id: r.request_id, member: memberLabel(t, r.uid), aid: r.aid, alias: r.alias, label: r.alias ? modelLabel(r.alias) : null, tokens_in: r.usage?.input ?? 0, tokens_cached: r.usage?.cached ?? 0, tokens_out: r.usage?.output ?? 0, value_cny: r.value_micro === null ? null : cny(r.value_micro), usage_source: r.usage_source, outcome: r.outcome, partial: r.partial === true, note: billingNote(r) });
  // ─── V55 G0①：成员（人）的两步验证重置 ───
  /** 这个人在他是管理员的每个团队里，另外还有没有有效的管理员（全部团队都有才算有）。 */
  const otherAdmins = (a: AccountRecord): AccountRecord[] => {
    const teams = workspacesOf(primaryOf(a)).filter((x) => x.role === "admin" && memberActive(x) && ((t) => !!t && kindOf(t) === "team")(tenants.get(x.tid)));
    // 他在别处也是管理员的：那边的管理员不受这边约束，交客服核验身份
    if (teams.length !== 1 || teams[0]!.aid !== a.aid) return [];
    return [...accounts.values()].filter((y) => y.tid === a.tid && y.aid !== a.aid && y.role === "admin" && memberActive(y));
  };
  const noteMfa = (a: AccountRecord, title: string, text: string): void => {
    for (const x of workspacesOf(primaryOf(a))) {
      const t = tenants.get(x.tid);
      if (t && kindOf(t) === "team" && (x.role === "admin" || x.aid === a.aid)) gov.notify(t, [...gov.withRole(t, "admin"), uidOfAccount(x)], { kind: "mfa_changed", level: "warn", title, text, refs: { member: uidOfAccount(x) } });
    }
  };
  const resetMemberMfa = (a: AccountRecord, by: string): number => {
    const pr = primaryOf(a);
    pr.second_factor = null;
    pr.second_factor_pending = null;
    const ids = personAids(a);
    noteMfa(a, `${a.name}的两步验证已重置`, `由${by}重置。他下次登录网页控制台要重新绑定；不是他本人要求的，请立即停用他的账号。`);
    return revokeSessions((x) => ids.has(x.aid) && x.kind === "web", "mfa_reset");
  };

  /** V55：改人、确认风控与删除、离职停用——本次登录 10 分钟内重新确认过身份才行。 */
  const requireFreshReauth = (s: SessionRecord): void => {
    if (!(s.reauth_until && Date.parse(s.reauth_until) > now())) throw new CpError(401, "reauth_required", "这是重要操作：请先重新确认身份");
  };
  const sendFile = (res: ServerResponse, type: string, filename: string, body: Buffer): void => {
    res.writeHead(200, { "content-type": type, "content-length": body.length, "cache-control": "no-store", "content-disposition": `attachment; filename="${filename}"` });
    res.end(body);
  };
  /** 导出与读敏感记录也要留痕：先记审计并写盘，再发文件。 */
  const auditThenPersist = (res: ServerResponse): void => {
    const ctx = auditCtx.get(res);
    if (ctx && !ctx.written) {
      audit({ ...ctx.entry, result: "ok" });
      ctx.written = true;
    }
    persistNow();
  };
  const riskView = (t: TenantRecord) => ({
    risk: gov.risk(t).map((r) => ({ ...r, name: nameOfUid(t, r.uid), appointed_by_name: nameOfUid(t, r.appointed_by), confirmed_by_name: nameOfUid(t, r.confirmed_by) })),
    proposals: gov.state(t).proposals.slice(0, 20).map((x) => ({ ...x, name: nameOfUid(t, x.uid), proposed_by_name: nameOfUid(t, x.proposed_by), decided_by_name: x.decided_by ? nameOfUid(t, x.decided_by) : null })),
  });
  const relayOpView = (t: TenantRecord, x: RelayOpRequest) => ({ ...x, requested_by_name: nameOfUid(t, x.requested_by), decided_by_name: x.decided_by ? nameOfUid(t, x.decided_by) : null });
  /** V55 第 8 项：一份待确认的放宽；mine / can_decide 给界面决定显示哪几个按钮，真正的判断在 governance.ts。 */
  const changeView = (t: TenantRecord, x: FirmChange, me: string) => ({ ...x, text: gov.changeText(t, x), requested_by_name: nameOfUid(t, x.requested_by), decided_by_name: x.decided_by ? nameOfUid(t, x.decided_by) : null, mine: x.requested_by === me, can_decide: x.status === "pending" && gov.canDecide(t, me, x) });
  const transferView = (t: TenantRecord, x: QuotaTransfer) => ({ id: x.id, from_name: nameOfUid(t, x.from), to_name: nameOfUid(t, x.to), pct: x.pct, at: x.at, by_name: nameOfUid(t, x.by), revoked_at: x.revoked_at, revoked_by_name: x.revoked_by ? nameOfUid(t, x.revoked_by) : null });
  /** 匿名事项编号：与律所电脑同一口径（HMAC-SHA256(租户盐, 租户‖事项) 截 22 字符）。 */
  const anonMatterOf = (t: TenantRecord, matterId: string): string => createHmac("sha256", Buffer.from(t.salt_b64, "base64")).update(`${t.tid}\u0000${matterId}`).digest("base64url").slice(0, 22);
  /** 操作记录里“谁”：导出与页面同一写法。 */
  const auditWho = (t: TenantRecord, r: CpAuditRecord): string => {
    if (r.actor.kind === "account") return accounts.get(r.actor.id)?.tid === t.tid ? accounts.get(r.actor.id)!.name : r.actor.id;
    if (r.actor.kind === "device") return ((d) => (d ? `${memberLabel(t, d.cert.memberId)}的电脑` : r.actor.id))(t.devices.get(r.actor.id));
    return r.actor.kind === "ops" ? "中软平台人员" : r.actor.id;
  };
  /** 操作记录里的“对象”：成员、电脑写名字，事项写编号后几位，其余原样。 */
  const auditTarget = (t: TenantRecord, r: CpAuditRecord): string | null => {
    const x = r.target;
    if (!x || x === t.tid) return null;
    if (x.startsWith("acc_")) return accounts.get(x)?.tid === t.tid ? accounts.get(x)!.name : x;
    if (x.startsWith("usr_")) return nameOfUid(t, x);
    const dev = t.devices.get(x);
    if (dev) return `${memberLabel(t, dev.cert.memberId)}的电脑${dev.name ? `（${dev.name}）` : ""}`;
    const iso0 = /^(mat_[0-9a-f-]{36}):(usr_[A-Za-z0-9_-]+)$/.exec(x);
    if (iso0) return `事项 …${iso0[1]!.slice(-8)}，${nameOfUid(t, iso0[2]!)}`;
    if (x.startsWith("mat_")) return `事项 …${x.slice(-8)}`;
    if (r.action.startsWith("deadline.")) return ({ litigation: "诉讼", arbitration: "仲裁", labor: "劳动仲裁" } as Record<string, string>)[x] ?? null;
    if (x in FIRM_SWITCH_TEXT) return FIRM_SWITCH_TEXT[x as keyof typeof FIRM_SWITCH_TEXT];
    if (r.action.startsWith("matter.")) return `事项 …${x.slice(-6)}`;
    return null;
  };
  const FIRM_SWITCH_TEXT = { team_matters_only: "新建事项一律为团队事项", no_shared_folder_sync: "团队事项不用共享文件夹同步" } as const;
  /** 操作记录页的分类（按动作前缀）。 */
  const AUDIT_GROUPS: Record<string, string[]> = { all: [], member: ["account.", "team.", "invitation.", "seat."], device: ["device.", "join.", "seat_token", "relay_token"], matter: ["matter.", "relay.", "firm.relay_op"], policy: ["isolation.", "deadline.", "firm.", "risk.", "knowledge.", "policy.", "connector.", "draft."], billing: ["quota.", "contract.", "statement.", "refund.", "license.", "usage."] };
  /** 团队月度用量摘要：按成员与匿名事项编号。编号对应本所哪个事项，云端不知道，只能在律所电脑上换算。 */
  const usageByMatter = (t: TenantRecord, month: string) => {
    const rows = new Map<string, { uid: string | null; anon_matter: string | null; kind: "matter" | "qa" | "office" | "research" | "other"; requests: number; tokens_in: number; tokens_out: number }>();
    for (const r of book.scan(`${month}-01`, `${month}-31`, (x) => x.tid === t.tid && x.usage !== null)) {
      const kind = r.qa ? "qa" : r.alias === "kha-office" ? "office" : r.alias === "kha-research" ? "research" : r.anon ? "matter" : "other";
      const k = [r.uid ?? "", kind, r.anon ?? ""].join("\u0000");
      const x = rows.get(k) ?? { uid: r.uid, anon_matter: r.anon ?? null, kind, requests: 0, tokens_in: 0, tokens_out: 0 };
      x.requests += 1;
      x.tokens_in += r.usage!.input;
      x.tokens_out += r.usage!.output;
      rows.set(k, x);
    }
    const all = [...rows.values()].reduce((n, x) => n + x.tokens_in + x.tokens_out, 0);
    return [...rows.values()].map((x) => ({ ...x, name: memberLabel(t, x.uid), share: ratio(x.tokens_in + x.tokens_out, all) })).sort((x, y) => y.tokens_in + y.tokens_out - x.tokens_in - x.tokens_out);
  };
  const USAGE_KIND_TEXT = { matter: "事项任务", qa: "问答", office: "通用办公", research: "专业数据库", other: "没有事项编号的任务" } as const;
  /** 这台电脑的客户端认不认得成员链（没报版本的按不认得）。 */
  const chainCapable = (d: DeviceRecord): boolean => !!d.client_version && d.client_version !== "legacy" && compareVersion(d.client_version, CHAIN_CLIENT_VERSION) >= 0;
  const { memberRoute } = createMemberRoutes(cp);

  // ─── 第 46 批：首个系统管理员引导、找回请求、开发人员（契约 §2.4） ───
  const bootstrapFile = o.dataDir ? join(o.dataDir, "bootstrap-admin.txt") : null;
  const recoveryFile = o.dataDir ? join(o.dataDir, "admin-recovery.request") : null;
  if (o.bootstrapAdmin && !o.dataDir) throw new Error("bootstrapAdmin 需要 dataDir（设置码写到 <dataDir>/bootstrap-admin.txt）");
  /** 设置码写进 0600 文件（日志只写路径）：服务器 shell 即信任根。 */
  const writeBootstrapFile = (x: StaffRecord, code: string, expires: string, why: string) => {
    mkdirSync(o.dataDir!, { recursive: true, mode: 0o700 });
    const tmp = `${bootstrapFile}.tmp`;
    writeFileSync(tmp, `# Kimi Work 法律版控制台：${why}\n# 打开控制台 →“首次设置（用设置码设密码）”，填下面的邮箱与设置码；设好密码后本文件自动删除。\nemail: ${x.email}\nsetup_code: ${formatOneTimeCode(code)}\nexpires_at: ${expires}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, bootstrapFile!);
    console.log(`[control-plane] ${why}：设置码已写入 ${bootstrapFile}（24 小时内有效）`);
  };
  /** 设置码用过（本人设好密码）即删引导文件。 */
  const consumeBootstrapFile = (email: string) => {
    if (!bootstrapFile || !existsSync(bootstrapFile)) return;
    try {
      if (readFileSync(bootstrapFile, "utf8").split("\n").includes(`email: ${email}`)) rmSync(bootstrapFile, { force: true });
    } catch {
      // 删不掉：设置码已用过，留着也无效
    }
  };
  for (const d of o.devStaff ?? []) {
    const email = normalizeEmail(d.email);
    if (!email) throw new Error(`devStaff 邮箱不合法：${String(d.email).slice(0, 60)}`);
    const prob = rolesProblem(d.roles);
    if (prob) throw new Error(`devStaff ${email}：角色${prob}`);
    if (emailTaken(email)) continue;
    const probs = passwordProblems(d.password, email);
    if (probs.length) throw new Error(`devStaff ${email} 的密码不合格：${probs.join("、")}`);
    newStaffRecord({ email, name: d.name, roles: d.roles, by: "dev", pw: hashPassword(d.password) });
  }
  if (o.devStaff?.length) persistNow();
  if (o.bootstrapAdmin) {
    const email = normalizeEmail(o.bootstrapAdmin.email);
    if (!email) throw new Error("console.bootstrap_admin.email 不是合法邮箱");
    if (!validName(o.bootstrapAdmin.name)) throw new Error("console.bootstrap_admin.name 须为 1–40 个字符");
    // 没有“设好密码的有效系统管理员”才引导（每次启动都检查：设置码丢了可重启再发）
    if (!activeSysadmins().some((x) => x.pw !== null)) {
      if (accountByEmail.has(email)) throw new Error("console.bootstrap_admin.email 已被律师账号使用：请换一个邮箱");
      let x = staff.get(staffByEmail.get(email) ?? "");
      if (!x) x = newStaffRecord({ email, name: o.bootstrapAdmin.name, roles: ["sysadmin"], by: "bootstrap" });
      else Object.assign(x, { status: "active", disabled_reason: null, roles: x.roles.includes("sysadmin") ? x.roles : ["sysadmin"] });
      const c = issueAccountCode(x, "setup", 24 * 3600_000, "bootstrap");
      persistNow();
      writeBootstrapFile(x, c.code, c.expires_at, "首个系统管理员");
      staffAccessQuiet(x, "staff.bootstrap", "ok");
    }
  }
  /** 找回请求：<dataDir>/admin-recovery.request（内容：系统管理员邮箱）→ 吊销会话、作废密码、解除锁定、发新设置码。 */
  const adminTick = (): void => {
    if (!recoveryFile || !existsSync(recoveryFile)) return;
    let email: string | null = null;
    try {
      email = normalizeEmail(readFileSync(recoveryFile, "utf8").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "");
    } catch {
      email = null;
    }
    const x = email ? staff.get(staffByEmail.get(email) ?? "") : undefined;
    if (!x || !x.roles.includes("sysadmin")) {
      rmSync(recoveryFile, { force: true });
      console.error("[control-plane] 找回请求无效：文件里的邮箱不是系统管理员（请求文件已删除）");
      staffAccessQuiet(null, "staff.recovery", "rejected:not_sysadmin");
      return;
    }
    // V55 G0①：能写这台服务器数据目录的人才能走到这里（破例入口）；第二因素一并清掉，下次登录重新绑定
    Object.assign(x, { status: "active", disabled_reason: null, pw: null, pw_changed_at: iso(), failed: { count: 0, first_at: null, locked_until: null }, second_factor: null, second_factor_pending: null });
    revokeSessions((y) => y.aid === x.aid, "admin_recovery");
    const c = issueAccountCode(x, "setup", 24 * 3600_000, "recovery");
    persistNow();
    writeBootstrapFile(x, c.code, c.expires_at, "系统管理员找回");
    rmSync(recoveryFile, { force: true });
    staffAccessQuiet(x, "staff.recovery", "ok");
  };
  const recoveryTimer = recoveryFile
    ? setInterval(() => {
        whenIdle(() => {
          try {
            adminTick();
          } catch (e) {
            console.error(`[control-plane] 处理找回请求失败（${e instanceof CpError ? e.code : "error"}）：下个周期再试`);
          }
        });
      }, o.adminRecoveryIntervalMs ?? 10_000)
    : null;
  recoveryTimer?.unref();
  adminTick();

  const server = createServer((req, res) => {
    const tx: Tx = { release: null };
    const done = (): void => {
      tx.release?.();
      tx.release = null;
    };
    txStore.run(tx, () => route(req, res)).then(done, (e: unknown) => {
      // 出错的请求不留下任何状态改动（已改的内存回滚到上次写成的样子）；错误应答不再触发写盘。
      // 第 76 批（D-350）：回滚在本请求仍持锁时做——此刻没写盘的改动只可能是本请求的；读请求体就失败的还没碰状态，不回滚
      if (tx.release) {
        try {
          rollback();
        } catch {
          // 回滚失败不影响应答
        }
      }
      done();
      const ce =
        e instanceof CpError
          ? e
          : e instanceof QuotaError || e instanceof RoutingError || e instanceof PlanError || e instanceof AuthError || e instanceof RegError
            ? new CpError(e.status, e.code, e.message, e instanceof AuthError || e instanceof RegError ? e.extra : undefined)
            : e instanceof SignerUnavailableError
              ? new CpError(503, "signer_unavailable", "控制面签名服务暂不可用，请稍后重试")
              : new CpError(500, "control_plane_error", "控制面错误");
      const ctx = auditCtx.get(res);
      if (ctx && (ctx.written || rejectedAllowed(ctx.entry))) {
        try {
          if (ctx.written) for (const x of ctx.extra ?? []) auditLog.append({ ...x, result: `rolled_back:${ce.code}` }, iso());
          auditLog.append({ ...ctx.entry, result: `${ctx.written ? "rolled_back" : "rejected"}:${ce.code}` }, iso());
        } catch {
          // 审计写不进去：本请求本来就失败了
        }
      }
      if (res.headersSent) res.destroy();
      // 附加字段放进 error（契约 §3），也照旧放在顶层（已装客户端读顶层）
      else sendRaw(res, ce.status, { error: { code: ce.code, message: ce.message, ...(ce.extra ?? {}) }, ...(ce.extra ?? {}) });
    });
  });

  // 正常关闭：停定时写入，把未落盘的 nonce 一并写下
  server.on("close", () => {
    if (nonceFlush) clearInterval(nonceFlush);
    clearInterval(onboardingSweep);
    clearInterval(suspendSweep);
    clearInterval(v55Timer);
    if (recoveryTimer) clearInterval(recoveryTimer);
    if (!o.auditLog) auditLog.close();
    try {
      persistNow(true);
    } catch {
      // 关闭时写盘失败：下次启动读回上次写成的状态
    }
  });

  const pk = signer.publicKeys();
  return {
    server,
    ops,
    metrics: () => cpMetrics(),
    publicKeys: { envelope: pk.envelope, seat: pk.seat, seatFor: (aud?: SeatAudience) => ({ [aud ? (pk.seat_audiences[aud] ?? pk.seat_general) : pk.seat_general]: pk.seat[aud ? (pk.seat_audiences[aud] ?? pk.seat_general) : pk.seat_general]! }) },
    usageBook: book,
    activityBook: activity,
    adminTick,
  };
  function cpMetrics() {
    {
      // 客户端版本分布（v9.3 P3；设计 §4.7 轮换签名密钥前看“旧版本活跃设备 < 1%”）：只数未吊销、30 天内报到过的设备；至多 20 个版本，其余归 other
      const since = dayOf(now() - 30 * DAY_MS);
      const byVersion = new Map<string, number>();
      for (const t of tenants.values())
        for (const d of t.devices.values()) {
          if (d.revoked_at) continue;
          // 只数 30 天内报到过的；第 16 批之后从未报到的设备（关机多时、已不用）不计入（复核 RB16B-22）
          if (!d.client_version || !d.client_seen_on || d.client_seen_on < since) continue;
          byVersion.set(d.client_version, (byVersion.get(d.client_version) ?? 0) + 1);
        }
      const sorted = [...byVersion].sort((a, b) => b[1] - a[1]);
      const versions: Record<string, number> = Object.fromEntries(sorted.slice(0, 20));
      const rest = sorted.slice(20).reduce((n, [, c]) => n + c, 0);
      if (rest) versions.other = (versions.other ?? 0) + rest;
      return { quota: { ...quotaCounts }, client_versions: versions, directory_conflicts: [...tenants.values()].reduce((n, t) => n + (t.governance?.directory_conflicts?.length ?? 0), 0) };
    }
  }
}

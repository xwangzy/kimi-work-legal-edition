/**
 * 故障语义（方案 v4.0 第 4 篇 §4.4、第 3 篇 §2.6）。
 * 错误对外“说人话”，对内带机器可判的 code。
 */
export const FaultCode = {
  // 权限与策略
  forbidden: "forbidden",
  modeNotAllowed: "mode_not_allowed",
  revoked: "revoked",
  // 并发与版本
  staleBaseline: "stale_baseline",
  /** V55：要处理的那处修改已经不在这一版里（版本换了或已被处理） */
  staleChange: "stale_change",
  /** V55：要改的地方还有没处理的修改（AI、同事或外部的） */
  pendingChange: "pending_change",
  /** V55：段里有脚注、超链接、图片等，不能当纯文字改 */
  notPlainText: "not_plain_text",
  leaseConflict: "lease_conflict",
  approvalInvalidated: "approval_invalidated",
  // 材料与解析
  unsupportedFile: "unsupported_file",
  hashMismatch: "hash_mismatch",
  lowQualityScan: "low_quality_scan",
  anchorMismatch: "anchor_mismatch",
  // 执行
  budgetExhausted: "budget_exhausted",
  cancelled: "cancelled",
  upstreamUnknown: "upstream_unknown",
  providerUnavailable: "provider_unavailable",
  // 核验
  citationIntercepted: "citation_intercepted",
  pseudonymLeak: "pseudonym_leak",
  // 出站闸门（v5.0 §8.3）
  egressBlocked: "egress_blocked",
  // 密钥体系与签发（v5.0 §5.2/§5.3/§6.3）
  revokedDeviceEvent: "revoked_device_event",
  artifactChanged: "artifact_changed",
  // 解析与 OCR（v5.0 §8.1）
  parseUnsafe: "parse_unsafe",
  // Agent 宿主（v5.0 §4.3/探针 1：签名法律 Agent profile 失败关闭）
  agentProfileInvalid: "agent_profile_invalid",
  // 法规版本库与 Source Registry（v5.0 §9、第 5 篇 §2.2）
  lawdbInvalid: "lawdb_invalid",
  sourceActionDenied: "source_action_denied",
  unverifiedCitations: "unverified_citations",
  /** Astra M-2：任务有没读到的材料，签发须勾选“缺口已告知客户”。 */
  materialGapsUndisclosed: "material_gaps_undisclosed",
  // v9.4 第 24 批：论点未经确认就签发，须写理由（10-23 拍板）
  outlineUnconfirmed: "outline_unconfirmed",
  /** 第 28 批：签发版里还有【待填】【待确认】等占位，签发须勾选“已知悉，发出前补齐”。 */
  placeholdersOpen: "placeholders_open",
  /** V55 签发页：还有没处理、没确认的项（detail.blockers 逐类列出）。 */
  signoffIncomplete: "signoff_incomplete",
  // 控制面与许可（v9 阶段 6；第 02 篇 §10 退出模式）
  exitMode: "exit_mode",
  /** 第 13 批：本机尚未用开通码 / 邀请码激活（待激活模式只开放开通相关方法）。 */
  notActivated: "not_activated",
  /** v9 第 02 篇 §9.6、§13 第 6 条：IM 不能确认签发（阶段 7 复核 S7-A08）。 */
  imSignoffDisabled: "im_signoff_disabled",
  /** v9 第 02 篇 §8.1 L4：带国家秘密标志的材料拒绝导入（审计 S6）。 */
  classifiedMaterial: "classified_material",
  /** 令牌还原等敏感接口的速率上限（隐私安全审查 P1-5）。 */
  rateLimited: "rate_limited",
  /** 第 66 批 K3：进行中的任务正在用这份材料（勾了它，或没限定材料），不能移除（detail.run_ids）。 */
  materialInUse: "material_in_use",
  // 第 73 批（V47，D-307～D-308，契约 02 §2）：团队共享事项
  /** 选“团队共享”的前置不满足（个人空间、这台电脑还没确认、客户要求不上云；detail.reason）。 */
  teamScopeUnavailable: "team_scope_unavailable",
  /** 加进事项的人不在团队同事名单里，或已停用 / 移出 / 离开团队（detail.user_id、detail.reason）。 */
  memberNotInTeam: "member_not_in_team",
  /** 连不上云端且本机也没有同事名单，或云端还不支持名单（detail.reason：offline / not_supported）。 */
  rosterUnavailable: "roster_unavailable",
  /** 团队共享事项不能改回“只有我”。 */
  scopeIrreversible: "scope_irreversible",
  /** 已是团队共享的事项不能再设为“客户要求不上云”（L3b）。 */
  teamScopeConflict: "team_scope_conflict",
  /** 第 74 批安全修复 FX2（SR-P3-5，D-324“无缺省”）：新设为团队共享（新建或转换）时没有同时给共享依据。 */
  shareBasisRequired: "share_basis_required",
  /** 第 77 批：专业数据库检索没能发出或被拒（detail.code 为云端或闸门的原因代码）。 */
  researchUnavailable: "research_unavailable",
  /** 第 77 批：本事项在途的检索任务已到上限。 */
  researchBusy: "research_busy",
  /** 第 78 批：本所订阅的专业数据库（北大法宝、威科先行）查询或连接没能完成（detail.code 为闸门或数据库的原因代码）。 */
  prodbUnavailable: "prodb_unavailable",
  /** 第 78 批：还没有连接该数据库（律师须在设置里用本所订阅账号授权）。 */
  prodbNotConnected: "prodb_not_connected",
  /** 第 78 批：授权已失效（刷新令牌过期或被撤销），须重新授权。 */
  prodbReauthRequired: "prodb_reauth_required",
  /** 第 78 批：闸门拒绝了这次查询（数据级别、依据、检索词含实体等）。 */
  prodbDenied: "prodb_denied",
  /** 第 78 批：本所在数据库一侧的查询额度（积分或调用次数）已用完——没有查到任何内容，不是“无结果”。 */
  prodbQuotaExhausted: "prodb_quota_exhausted",
  /** 第 78 批（D-379）：通用办公没能发出、被拒或云端不支持（detail.code 为闸门或云端的原因代码）。 */
  officeUnavailable: "office_unavailable",
  /** 第 78 批：要求或附件涉及本人事项的当事人（detail.matters）或个人、案件标识（detail.kinds）——请在事项里处理。 */
  officeBlocked: "office_blocked",
  /** V55 G0②：通用办公没给这位开通；个人第一次用还没确认告知。 */
  officeClosed: "office_closed",
  officeNotice: "office_notice",
  /** 第 78 批：附件不合格（detail.reason：type / empty / too_large / unreadable / expired / too_many）。 */
  officeAttachment: "office_attachment",
  /** 第 78 批：本人在做的办公任务已到上限。 */
  officeBusy: "office_busy",
  /** 第 78 批：任务已关闭（云端会话已删除），不能再修改。 */
  officeJobClosed: "office_job_closed",
  /** 第 78 批：上一轮还在做。 */
  officeTurnRunning: "office_turn_running",
  // V55 G0：本机密钥与设备安全
  /** 恢复份额还没分发完、或没有可信的恢复托管公钥（detail.reason）：不能新建团队事项、不能包密钥。 */
  escrowNotReady: "escrow_not_ready",
  /** 团队事项的删除、解除保全须本所风控 / 质控角色确认（detail.reason）。 */
  riskConfirmRequired: "risk_confirm_required",
  /** 入组核对码连续三次不一致，申请已自动拒绝（detail.reason）。 */
  checkCodeLocked: "check_code_locked",
  // 通用
  validation: "validation",
  notFound: "not_found",
  conflict: "conflict",
  internal: "internal",
} as const;
export type FaultCode = (typeof FaultCode)[keyof typeof FaultCode];

export class DomainError extends Error {
  readonly code: FaultCode;
  readonly httpStatus: number;
  readonly detail: Record<string, unknown> | undefined;

  constructor(code: FaultCode, message: string, httpStatus = 400, detail?: Record<string, unknown>) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.detail = detail;
  }
}

export const notFound = (what: string) => new DomainError("not_found", `${what}不存在或无权查看`, 404);
export const conflict = (msg: string, detail?: Record<string, unknown>) => new DomainError("conflict", msg, 409, detail);
export const staleBaseline = (msg = "基线已变化，请刷新后重试") => new DomainError("stale_baseline", msg, 412);
export const validation = (msg: string, detail?: Record<string, unknown>) => new DomainError("validation", msg, 422, detail);
export const forbidden = (msg = "无权执行该操作") => new DomainError("forbidden", msg, 403);

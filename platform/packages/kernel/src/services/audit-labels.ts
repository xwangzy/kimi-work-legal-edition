/**
 * 审计动作的中文说明（导出表格用；V55 G1a）。原代号另成一列，机器核对仍用代号。
 * 源码里新写一个审计动作没在这里登记，用例 v55-audit-labels.test.ts 会红；拼出来的动作按 PREFIX 兜底。
 */
const L: Readonly<Record<string, string>> = {
  // 账号与电脑
  "account.device_rename": "改电脑名称", "account.device_signout": "让一台电脑退出登录", "account.device_signout_for_login": "登录名额已满，让一台电脑退出登录", "account.device_unbind": "解绑电脑", "account.device_unbind_for_login": "登录名额已满，解绑一台电脑",
  "account.login": "登录", "account.logout": "退出登录", "account.password_change": "修改密码", "account.phone_bind": "绑定手机号", "account.session_revoke": "让一处登录下线", "account.switch": "换账号",
  "device.directory_added": "收到新电脑的登记", "device.directory_added_revoked": "收到已停用电脑的登记", "device.key_change_confirmed": "确认一台电脑换了密钥", "device.own_confirmed": "确认新电脑是本人的", "device.own_denied": "声明新电脑不是本人的", "device.own_new_seen": "看到本人名下的新电脑",
  "device.revoke": "停用电脑", "matter.search_closed": "关闭本事项的外部检索", "matter.search_reopen_requested": "申请恢复本事项的外部检索", "matter.search_reopened": "恢复本事项的外部检索", "device.team_keys_wiped": "停用后删除本机的团队事项密钥", "device.revoke_confirmed": "停用电脑已生效", "device.self_revoked": "这台电脑已被停用", "device.share_confirm_request": "申请由同事确认这台电脑", "device.share_confirm_withdraw": "撤回电脑确认申请", "device.share_confirmed": "确认同事的电脑",
  "seat.dropped": "席位已释放", "seat.revoked": "席位已停用", "license.accepted": "收到订阅许可",
  // 当事人授权与数据去向
  "ai_authorization.set": "登记客户对使用 AI 的授权", "ai_notice.ack": "确认使用 AI 的告知", "matter.consent_notice": "生成给客户的告知", "egress.reconciled": "核对发出记录", "matter.suspects_reviewed": "核对疑似姓名",
  // 材料
  "materials.import": "导入材料", "materials.import_duplicate": "导入材料（已在事项里，没有重复保存）", "materials.from_artifact": "把成果转为材料", "materials.bundle_open": "打开压缩包或文件夹", "materials.classified_refused": "带密级标志的材料被拒收", "materials.link_folder": "关联案卷文件夹", "materials.unlink_folder": "取消关联案卷文件夹", "materials.sync_folder": "从案卷文件夹更新材料", "materials.mount": "把材料交给任务使用", "materials.quarantined": "隔离材料", "materials.reparse": "重新识别材料", "materials.set_role": "改材料的用途",
  "word.import": "导入 Word 改稿", "word.import.share": "分享 Word 改稿的导入记录",
  // 成果与修改
  "artifact.saved": "保存成果新版本", "artifact.exported": "导出成果", "artifact.archived_internal": "内部稿另存到律所文件夹", "artifact.archived_external": "对外版另存到律所文件夹", "artifact.archive_failed": "另存到律所文件夹没有成功", "archive.set": "设置签发后另存的文件夹", "archive.clear": "不再另存到律所文件夹", "artifact.exported_external": "导出对外版", "artifact.print_pdf": "导出 PDF", "artifact.styled": "套用文书格式", "artifact.review_assign": "指定审核人", "artifact.review_withdraw": "撤回送审", "artifact.submit_review": "送审", "artifact.approved": "签发通过", "artifact.rejected": "退回",
  "document.patch_applied": "按意见修改已写入", "document.patch_preview": "预览修改", "draft.choose": "在两版之间选定一版", "draft.commit": "保存修改", "draft.edit_run": "让 AI 按意见修改", "draft.merge": "合并两版修改", "draft.parts_saved": "保存写到一半的草稿", "request.add": "提修改意见", "check.mark": "处理交付前检查项", "citation.decided": "核对引用",
  "doc_style.set": "改文书格式", "doc_style.template_set": "设置文书模板", "doc_style.template_cleared": "清除文书模板", "writing_prefs.set": "改写作偏好",
  // 事项
  "matter.create": "新建事项", "matter.update": "改事项信息", "matter.closed": "结案", "matter.reopened": "重新打开事项", "matter.purged": "删除事项", "matter.legal_hold_set": "设置保全，不得删除", "matter.legal_hold_cleared": "解除保全", "matter.case_set": "填写案件信息", "matter.member_add": "加入事项成员", "matter.member_remove": "移出事项成员", "matter.owner_transfer": "转交负责人", "matter.owner_transfer_waiting": "转交负责人，等对方接收", "matter.owner_transfer_cancelled": "取消转交负责人",
  "matter.parties.upsert": "登记当事人", "matter.parties.remove": "删除当事人", "matter.archive_exported": "导出事项归档", "matter.export_ledger": "导出事项记录", "matter.local_copy_removed": "删除本机副本", "matter.materials_read": "后台读材料", "matter.node_authorize": "授权律所节点处理", "matter.node_revoke": "撤回律所节点授权", "matter.relay_copy_delete": "删除同步服务上的加密副本", "matter.relay_handoff": "交出同步权", "matter.relay_takeover": "接手同步权",
  "matter.risk_confirmed": "风控已确认", "matter.confirmation_seen": "收到风控的确认记录", "matter.sync_rebootstrap": "重新建立同步", "matter.tokens_restore_started": "开始恢复代号对照表", "matter.tokens_restore_throttled": "恢复代号对照表过于频繁，已限制", "matter.tokens_restored": "恢复代号对照表",
  // 期限、分析、待办
  "service.registered": "登记送达", "service.confirmed": "核对送达日一致", "service.mismatch": "两人填的送达日不一致", "service.removed": "删除送达登记", "deadlines.exported": "导出期限表", "reminder.create": "设置提醒", "reminder.update": "改提醒", "reminder.cancel": "取消提醒", "todo.created": "新建待办", "todo.updated": "改待办", "todo.deleted": "删除待办",
  "issue.decide": "决定争点怎么回应", "issues.sheet": "导出争点", "analysis.cross_sheet": "导出质证意见", "fact.added": "补记事实", "fact.decided": "核对事实", "outline.confirmed": "确认论点提纲", "cards.prefill": "预填开始面板",
  "riskcard.decided": "处理风险点", "riskcard.batch_decided": "批量处理风险点", "riskcard.nature_set": "改风险点性质", "riskcards.redline_preview": "预览修订稿", "riskcards.redline_applied": "生成修订稿", "riskcards.table_exported": "导出风险清单",
  "review_rules.saved": "保存审查要点", "review_rules.retired": "停用审查要点", "review_rules.draft_discarded": "放弃审查要点草稿", "review_table.created": "建审阅表", "review_table.drafted": "AI 填审阅表", "review_table.column_added": "审阅表加一列", "review_table.column_removed": "审阅表删一列", "review_table.exported": "导出审阅表", "review_table.facts_pushed": "审阅表写入事实", "review_cell.decided": "核对审阅表",
  "batches.create": "建一批文书", "batches.check": "核对批量文书的一行", "batches.uncheck": "取消核对批量文书的一行", "batches.make": "生成一批文书", "batches.remove": "删除一批文书",
  // 任务
  "run.approval_granted": "同意任务里的一步", "run.approval_rejected": "不同意任务里的一步", "run.question_answered": "回答任务的提问", "run.followup_mode_raised": "追问时调整处理方式", "run.node_enqueue": "任务交给律所节点", "run.retry": "重新运行任务", "job.create": "新建后台任务", "tool_operation.reconciled": "核对结果不明的操作", "qa.conversation_deleted": "删除对话", "research.cancelled": "停止检索", "search.titles_restored": "还原检索结果里的名称",
  "prodb.connect_started": "连接专业数据库", "prodb.disconnected": "断开专业数据库",
  "office.started": "开始制作 PPT、文档等", "office.revised": "修改 PPT、文档等", "office.saved": "保存 PPT、文档等", "office.closed": "关闭 PPT、文档等任务", "office.removed": "删除 PPT、文档等任务", "office.notice_ack": "确认 PPT、文档等的数据去向",
  // 写法、要点、方法、知识库
  "learned.method_saved": "保存我的方法", "learned.point_saved": "保存办案要点", "learned.viewed_by_signer": "签发人查看起草人用的要点", "learned.active": "启用一条写法、要点或方法", "learned.paused": "停用一条写法、要点或方法", "learned.retired": "删除一条写法、要点或方法",
  "library.created": "建知识库", "library.submitted": "提交到知识库", "library.approve": "批准知识库的一条", "library.reject": "退回知识库的一条", "library.retire": "停用知识库的一条",
  "firm_template.added": "加入本所范本", "firm_template.removed": "移除本所范本", "firm_template.to_matter": "把范本放进事项",
  // 团队与律所
  "member.invite": "邀请成员", "member.invite_revoke": "撤回邀请", "member.join_approve": "批准加入", "member.join_reject": "拒绝加入", "member.join_check_mismatch": "加入时核对码不符", "member.join_check_locked": "核对码多次不符，已锁定", "member.remove": "移除成员", "member.device_approve": "批准成员的新电脑", "member.device_approve_role_accepted": "批准电脑并接受角色变化", "member.device_share_approve": "批准电脑接收团队事项", "member.offboard_handoff": "离职交接", "member.offboard_clear_personal": "离职清除个人数据",
  "team.invite_create": "发出团队邀请", "team.invite_revoke": "撤回团队邀请", "team.leave": "退出团队", "team.policy_member_device": "改成员换电脑的规则", "team.seat_assign": "分配席位", "team.seat_release": "释放席位", "workspace.upgrade_team": "个人空间升级为团队",
  "firm_policy.draft": "起草律所策略", "firm_policy.sign": "签名律所策略", "firm_policy.publish": "发布律所策略", "firm_policy.accepted": "收到律所策略", "firm_connector.accepted": "收到律所系统接入", "firm_connector.removed": "律所系统接入已撤下",
  "governance.audit_exported": "导出审计记录", "governance.risk_appointed": "指定风控", "governance.risk_ended": "风控停任", "quota.cap_set": "设置额度上限", "control_plane.alert_ack": "确认云端提醒", "control_plane.audit_export": "导出云端操作记录", "control_plane.rejected": "云端没有接受一条上报",
  // 恢复与迁移
  "recovery.break_glass": "启用紧急恢复", "recovery.escrow_distribution_started": "开始分发恢复份额", "recovery.escrow_key_adopted": "启用新的恢复密钥", "recovery.escrow_local_deleted": "删除本机的恢复份额", "recovery.escrow_renewed": "重新分发恢复份额", "recovery.escrow_stale_local_discarded": "清掉没写完的恢复份额", "recovery.escrow_share_acknowledged": "持有人确认收到份额", "recovery.escrow_share_exported": "导出一份恢复份额", "recovery.escrow_used": "用恢复份额恢复", "recovery.escrow_verified": "核验恢复份额", "recovery.escrow_verify_failed": "恢复份额核验没通过", "recovery.export_device": "导出本机恢复文件", "recovery.import_device": "导入恢复文件",
  // 其他
  "content.installed": "更新内容包", "content.revoked": "内容包已撤回", "content.seq_conflict": "内容包序号冲突，没有安装", "lawdb.load": "载入法规库", "sample.installed": "载入示例事项", "diagnostics.export": "导出诊断包", "diagnostics.upload_attempt": "尝试上传诊断包", "diagnostics.package_deleted": "删除传给客服的诊断包", "account.new_device_confirm_on": "打开新电脑登录确认", "account.new_device_confirm_off": "关掉新电脑登录确认", "account.new_device_confirm_reset": "客服关掉新电脑登录确认", "account.new_device_allowed": "放行一台新电脑", "account.new_device_denied": "拒绝一台新电脑", "eval.open": "打开评测", "eval.recall": "评测抽查", "eval.save_report": "保存评测报告", "eval.save_work": "保存评测答卷", "metrics.export": "导出用时统计",
  "im.bind": "绑定即时通讯账号", "im.unbind": "解绑即时通讯账号", "relay.sync": "与同步服务同步", "sync.export": "导出同步段", "sync.import": "收到同步段", "sync.tick_error": "同步出错",
};
const PREFIX: readonly [string, string][] = [
  ["matter.confirm_requested_", "请风控确认"], ["matter.confirm_", "处理风控确认"], ["matter.parties.alias_", "改当事人的别名"], ["diagnostics.upload_", "诊断包上传状态变化"], ["signoff.", "签发流程"], ["team.member_", "改团队成员"], ["learned.", "改写法、要点或方法"], ["library.", "改知识库"], ["artifact.", "改成果状态"], ["matter.", "改事项"],
];
/** 中软服务端记的、与本所有关的动作。同名的以上表为准。 */
const CLOUD: Readonly<Record<string, string>> = {
  "tenant.create": "开通本所", "tenant.enroll_root": "登记律所根公钥", "tenant.read": "中软人员查看本所信息", "tenant.usage": "中软人员查看本所用量", "tenant.audit": "查看操作记录", "tenant.contract": "查看合同", "tenant.manage": "调整本所设置", "tenant.activation_reset": "重置开通", "tenant.research_set": "改专业检索开关", "contract.put": "登记合同",
  "account.create": "建立账号", "account.read": "中软人员查看账号", "account.manage": "调整账号", "account.role": "改账号角色", "account.rebind": "账号改绑", "account.workspace_switch": "切换工作空间", "accounts.policy": "改账号登录要求", "account.register": "注册账号", "account.disable": "停用账号", "account.enable": "启用账号", "account.limits": "调整个人上限或电脑数",
  "device.register": "登记电脑", "device.rename": "改电脑名称", "device.signout": "电脑退出登录", "device.rekey": "电脑换密钥", "device.auto_enroll": "新电脑自动登记", "device.auto_revoke": "电脑被自动停用", "device.credential_recover": "恢复电脑凭据", "device.receipt": "电脑回执",
  "invitation.create": "发出邀请", "invitation.revoke": "撤回邀请", "join.request": "申请加入", "join.withdraw": "撤回加入申请", "join.approve": "批准加入", "join.reject": "拒绝加入", "activation.issue": "发出开通码", "activation.redeem": "使用开通码", "activation.revoke": "作废开通码",
  "team.invite_accept": "接受团队邀请", "team.invite_list": "查看团队邀请", "team.member_remove": "移出团队成员", "team.handover_waived": "放弃等待离职交接",
  "seat.assign": "分配席位", "seat.revoke": "释放席位", "seat_token.issue": "签发席位凭据", "support_token.issue": "签发支持凭据", "relay_token.issue": "签发同步凭据", "notify_token.issue": "签发提醒凭据", "license.renew": "续订", "license.terminate": "终止订阅",
  "plan.change": "调整套餐或席位", "quota.grant": "加量", "quota.boost": "加量包", "quota.manage": "调整额度", "billing.read": "查看账单", "statement.issue": "出对账单", "statement.export": "导出对账单", "usage.read": "查看用量", "anon_summary.update": "更新事项匿名摘要", "matter.delete_executed": "事项删除已执行", "alert.ack": "确认提醒",
};
/** 认不出的照写代号。 */
export const auditLabel = (a: string): string => L[a] ?? CLOUD[a] ?? PREFIX.find(([p]) => a.startsWith(p))?.[1] ?? a;
export const hasAuditLabel = (a: string): boolean => a in L;

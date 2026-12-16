/**
 * 事件码登记表（调研 Y5 §5.2）：每个事件码声明级别与字段类型；`slog.event` 只接受这里登记的事件码与字段。
 * 变更须隐私负责人审阅（新增字段类型尤其要谨慎）。字段类型一律是封闭集合，不存在“任意字符串”：
 *
 * - `int` 有界整数；`ms` 非负时长（毫秒）；`bool`；`status` HTTP 状态码；
 * - `ver` 版本号（数字与点，可带短后缀）；
 * - `errname` 异常的构造器名（如 TypeError）；`errcode` Node 错误码（ENOENT、ERR_…）或本产品的 snake_case 错误码——异常的 message 一律不记；
 * - `signal` 进程信号名；
 * - `ident` 本产品代码里的机器标识（小写 ASCII，如工具名、步骤名）——不能承载中文、空格、路径分隔符；
 * - `id` 本机记录编号（事项、任务、尝试）：写盘前按本机随机盐 HMAC 取 12 位，日志与诊断包里不能与账本对应；
 * - 字符串数组 = 封闭枚举。
 */

export type FieldKind = "int" | "ms" | "bool" | "status" | "ver" | "errname" | "errcode" | "signal" | "ident" | "id" | readonly string[];
export type Level = "error" | "warn" | "info" | "debug";

export interface EventSpec {
  level: Level;
  /** 字段 → 类型；带 `?` 后缀的键可省略。 */
  fields: Readonly<Record<string, FieldKind>>;
}

/** 写日志的进程（由接收方标注，不信任子进程自报）。 */
export const PROCS = ["kernel", "main", "gate", "kap_host", "w", "parse"] as const;
export type Proc = (typeof PROCS)[number];

const ERR = { "err_name?": "errname", "err_code?": "errcode" } as const;

export const EVENTS = {
  // —— 日志器自身 ——
  SAFE_LOG_REJECTED: { level: "warn", fields: { cause: ["unknown_code", "bad_field", "missing_field", "bad_value", "malformed", "too_long"], "source?": PROCS } },
  SAFE_LOG_LEVEL_CHANGED: { level: "info", fields: { level: ["error", "warn", "info", "debug"], "expires_in_ms?": "ms" } },
  CHILD_EXIT: { level: "info", fields: { proc: PROCS, "code?": "int", "signal?": "signal" } },
  CHILD_STDERR_UNSTRUCTURED: { level: "debug", fields: { proc: PROCS, lines: "int" } },

  // —— 内核 ——
  /** V55 后台读材料：一份读完 / 没读成（只记用时与原因类别）。 */
  KERNEL_MATERIAL_READ: { level: "info", fields: { outcome: ["done", "failed"], ms: "ms", "reason?": "ident" } },
  KERNEL_INDEX_EXCLUDE: { level: "info", fields: { outcome: ["done", "failed", "not_applicable"] } },
  KERNEL_STARTED: { level: "info", fields: { engine: ["kap", "sdk"], at_rest: ["required", "on", "off"], control_plane: ["dev", "configured"] } },
  // 第 72 批（A1 S7）：ms = close() 用时（换账号、激活后重启都经过这里；原来偶发等满主进程 8 秒强杀）
  KERNEL_CLOSED: { level: "info", fields: { "ms?": "ms" } },
  // 第 72 批（A1 §2.4 T1）：内核启动各阶段耗时（init_wait = 进程启动到 createKernel，含装载与等 kernel.init；其余为上一阶段结束起算）
  KERNEL_BOOT_PHASE: { level: "info", fields: { phase: ["init_wait", "db_open_migrate", "lawdb", "skills", "identity_device", "endpoints", "ready"], ms: "ms", onboarding: "bool" } },
  /** 升级前自动留了一份账本（V55）；放不下时记 no_space，不拦升级。 */
  KERNEL_PRE_UPGRADE_COPY: { level: "info", fields: { result: ["kept", "no_space", "copy_failed"], bytes: "int" } },
  KERNEL_SKILLS_UNAVAILABLE: { level: "warn", fields: {} },
  KERNEL_RECOVERY_REJECTED: { level: "warn", fields: {} },
  /** 正式安装包里的开发内容签名公钥（复核 A-14 余项）：随包公钥是开发公钥即拒载；content_keys 里的开发公钥剔除并记把数。 */
  KERNEL_CONTENT_KEY_DEV_REFUSED: { level: "error", fields: {} },
  KERNEL_CONTENT_KEYS_DEV_DROPPED: { level: "warn", fields: { n: "int" } },
  /** 开通与成员入组（第 13 批）：只记发生了什么，不记码、律所或成员。 */
  KERNEL_ONBOARDING_REDEEM_FAILED: { level: "warn", fields: {} },
  // 第 74 批（QB-7）：律所要求账号登录，开通码转去注册页（码没有用掉）
  KERNEL_ONBOARDING_REDEEM_NEEDS_ACCOUNT: { level: "info", fields: {} },
  KERNEL_ONBOARDING_ACTIVATED: { level: "info", fields: {} },
  KERNEL_ONBOARDING_JOIN_REQUESTED: { level: "info", fields: {} },
  KERNEL_ONBOARDING_JOINED: { level: "info", fields: {} },
  KERNEL_ONBOARDING_CERT_REJECTED: { level: "warn", fields: {} },
  // 第 66 批（V40，D-292）：个人账号新电脑自动登记（成功 / 失败原因码）
  KERNEL_ONBOARDING_AUTO_ENROLLED: { level: "info", fields: {} },
  KERNEL_ONBOARDING_AUTO_ENROLL_FAILED: { level: "warn", fields: { reason: "ident" } },
  // 第 72 批（A1 §2.4 T1）：待激活内核里登录、补取认领、自动登记（含云端签名与 enroll_in_progress 重试）、写暂存各用了多久
  KERNEL_ONB_STEP: { level: "info", fields: { step: ["login", "withclaim", "enroll", "stage_write"], ms: "ms", "ok?": "bool" } },
  KERNEL_JOIN_STAGED_REJECTED: { level: "warn", fields: {} },
  // 第 72 批（U-2，D-304）：账号签发钥登记的团队成员电脑取回律所根签的新证书（换上 / 核对不通过的原因码 / 写入失败）
  KERNEL_SHARE_CONFIRMED: { level: "info", fields: {} },
  KERNEL_SHARE_CONFIRM_REJECTED: { level: "warn", fields: { reason: "ident" } },
  KERNEL_SHARE_CONFIRM_APPLY_FAILED: { level: "warn", fields: { reason: ["own_row_mismatch", "db"] } },
  // 管理员电脑确认之后（云端已批准）写本机成员记录失败：照常审计与同步，不把数据库错误给律师看
  KERNEL_SHARE_APPROVE_LOCAL_FAILED: { level: "warn", fields: {} },
  // 第 72 批（复测 N8）：本机律所 / 工作室名称随云端当前工作空间改名（写入成功 / 失败）
  KERNEL_FIRM_NAME_SYNCED: { level: "info", fields: {} },
  KERNEL_FIRM_NAME_SYNC_FAILED: { level: "warn", fields: {} },
  // 第 68 批（D-294）：同一台电脑上切换账号档案（只记去向种类与失败原因，不记账号与目录名）
  KERNEL_PROFILE_SWITCH: { level: "info", fields: { to: ["existing", "enroll"] } },
  // 第 76 批（D-351）：别的账号接手时，等批准的申请移进申请人自己的工作区；本人再登录时取回
  KERNEL_ONB_PARKED: { level: "info", fields: { why: ["switch_existing", "handoff_other", "stale_boot"] } },
  KERNEL_ONB_UNPARKED: { level: "info", fields: {} },
  KERNEL_PROFILE_WRITE_FAILED: { level: "warn", fields: ERR },
  KERNEL_PROFILE_SESSION_HANDOFF: { level: "info", fields: {} },
  KERNEL_PROFILE_SESSION_HANDOFF_FAILED: { level: "warn", fields: { "reason?": ["mismatch"], ...ERR } },
  KERNEL_RESEARCH_START_FAILED: { level: "warn", fields: { "reason?": ["mismatch"], ...ERR } },
  KERNEL_RESEARCH_POLL_FAILED: { level: "warn", fields: { "reason?": ["mismatch"], ...ERR } },
  // 第 78 批（D-379）：通用办公（只记错误；不记要求原文与文件名）
  KERNEL_OFFICE_SEND_FAILED: { level: "warn", fields: { "reason?": ["mismatch"], ...ERR } },
  KERNEL_OFFICE_POLL_FAILED: { level: "warn", fields: { "reason?": ["mismatch"], ...ERR } },
  // 发起被云端或闸门拒绝（没有发出）：本机不留任务，只记原因代码
  KERNEL_OFFICE_START_REFUSED: { level: "info", fields: { code: "errcode" } },
  // 第 78 批：本所订阅的专业数据库连接（只记动作、数据源与原因代码；不记令牌、账号、检索词）
  KERNEL_PRODB: { level: "info", fields: { action: ["connected", "connect_aborted", "token_failed", "disconnected", "query_failed"], source: ["pkulaw", "wkinfo"], "reason?": "ident", "revoked?": "bool", ...ERR } },
  // 第 54 批：激活后删不掉待激活占位工作区（Windows 上有文件仍被占用）——不再让内核启动失败，下次启动再删
  // 第 72 批（Windows 实机）：启动路径上只改名挪开（step rename），删除改在后台（step trash）；entry 记挡住删除的是哪类文件（不记路径）
  KERNEL_PENDING_WORKSPACE_LEFT: { level: "warn", fields: { reason: ["busy", "perm", "other"], "step?": ["rename", "trash"], "entry?": ["ledger", "logs", "keys", "root", "other"] } },
  /** 我方账号（第 44 批）：只记原因代码，不记邮箱、密码与令牌。 */
  KERNEL_ACCOUNT_CALL_FAILED: { level: "warn", fields: { reason: "ident" } },
  // 第 76 批：source（同步 / 模型调用发现的）原来没登记，每一条都被整条拒收（log-surface ④）
  KERNEL_ACCOUNT_LOGIN_REQUIRED: { level: "warn", fields: { reason: "ident", source: ["sync", "model"] } },
  // 第 64 批：“要重新登录”写进本机记录失败（只影响重启后的表现）
  KERNEL_ACCOUNT_MARK_FAILED: { level: "warn", fields: { ...ERR } },
  // 第 64 批：注册 / 登录策略取到了没有、用了多久（登录页首屏的证据；outcome：ok = 新云端策略，legacy = 旧云端，unavailable = 取不到）
  KERNEL_REGISTRATION_META: { level: "info", fields: { outcome: ["ok", "legacy", "unavailable"], ms: "ms", "reason?": "ident" } },
  /** 恢复与备份（第 14 批）：只记文件数，不记路径与内容。 */
  KERNEL_RESTORED_FROM_BACKUP: { level: "info", fields: { files: "int" } },
  KERNEL_BACKUP_DONE: { level: "info", fields: { files: "int", copied: "int" } },
  KERNEL_BACKUP_FAILED: { level: "warn", fields: { ...ERR } },
  KERNEL_EXIT_MODE_LIFTED: { level: "info", fields: { resumed: "int" } },
  // 第 66 批：云端模型目录没取成或没采用（取不到、验签或格式不过、比本机旧、缓存写不进）；trigger = 登录、定时、网关拒绝等触发原因
  KERNEL_MODEL_CATALOG: { level: "warn", fields: { outcome: ["fetch_failed", "invalid", "stale", "cache_failed"], trigger: "ident", "code?": "ident" } },
  // 第 73 批（V47，契约 02 §2.1）：同事名单没取成或没采用（fetch_failed = 连不上；cache_used = 改用本机缓存；invalid = 答复格式不对或不是本租户；
  // cache_failed = 本机缓存写不进）；reason 只记控制面通道的原因代码，不记姓名、成员标识与人数
  KERNEL_TEAM_ROSTER: { level: "warn", fields: { outcome: ["fetch_failed", "cache_used", "invalid", "cache_failed"], "reason?": "ident", ...ERR } },
  // 第 74 批（V48，D-316）：交接计数上报（sent / failed）；reason 为触发原因（startup / timer / change / sync / manual）或控制面通道的原因代码——不记计数、事项与成员
  KERNEL_HANDOVER_REPORT: { level: "info", fields: { outcome: ["sent", "failed"], reason: "ident" } },
  // 第 74 批（D-325）：离开团队的团队空间——锁定（来源）、解锁、签名核对的结果（只有枚举）
  KERNEL_DEPARTED_LOCK: { level: "info", fields: { action: ["locked", "unlocked", "due"], source: ["session", "directory", "hint", "login"] } },
  KERNEL_DEPARTED_CHECK: { level: "info", fields: { outcome: ["purged", "waiting", "not_listed", "kept"], code: "ident" } },
  KERNEL_DEPARTED_CHECK_FAILED: { level: "warn", fields: { reason: ["domain", "error"] } },
  // 第 73 批（D-309，契约 §2.6）：管理员开通 / 续期同事之间同步——发布了，还是等别的管理员签名；只记已签名人数与门限
  KERNEL_SHARE_RELAY_POLICY: { level: "info", fields: { action: ["enable", "renew"], outcome: ["published", "pending_second_signature"], signatures: "int", threshold: "int" } },
  // 第 72 批（A1 §2.4 T1）：一次控制面同步各段用时（register、五份文档、席位令牌）与结果；first = 启动后首轮（含退避重试）
  // 第 75 批（V49）：activity_sent = 这次同步标为已发送的使用统计条数，activity_pending = 发件箱里还没发出的条数（没有发件箱的形态不带）
  KERNEL_CP_SYNC: { level: "info", fields: { ms: "ms", register_ms: "ms", "docs_ms?": "ms", "seat_ms?": "ms", ok: "bool", register_ok: "bool", seat: ["accepted", "unchanged", "valid", "skipped", "rejected", "error", "none"], first: "bool", "register_code?": "ident", "activity_sent?": "int", "activity_pending?": "int" } },
  // 第 75 批（V49，A1）：这台电脑的设备签名在云端持续无效（目录里同一编号挂着别的公钥 / 证书链不上），转入“需要重新验证”；以及重新验证的结果
  KERNEL_DEVICE_REVERIFY: { level: "warn", fields: { action: ["required", "succeeded", "failed"], reason: "ident" } },
  // 第 76 批（D-362）：本机设备证书——持有律所根的电脑自己续发（renewed / renew_failed）；云端记录已是律所根证书、本机恢复证书作废删掉（recovery_dropped）；
  // 设备凭据在云端轮换后旧席位令牌被拒，丢掉重取（seat_refetch）
  KERNEL_DEVICE_CERT: { level: "info", fields: { action: ["renewed", "renew_failed", "recovery_dropped", "seat_refetch"] } },
  // 第 75 批（V49）：本档案的使用统计钥读不出也写不了（这次运行不记使用统计）
  KERNEL_ACTIVITY_UNAVAILABLE: { level: "warn", fields: { ...ERR } },
  // 第 72 批：这个内核进程第一次持有有效席位令牌（AI 从此可用）；since_boot_ms = 内核进程启动以来
  KERNEL_AI_READY: { level: "info", fields: { since_boot_ms: "ms" } },
  // 第 74 批（QB-5）：只取席位的重试（还没分到名额时按退避、名单显示有名额或问答时立即）
  KERNEL_CP_SEAT_RETRY: { level: "info", fields: { seat: ["accepted", "unchanged", "valid", "skipped", "rejected", "error", "none"], ok: "bool" } },
  // 第 74 批 FX4：foreign = 本机库里状态未结束、但是同事电脑上发起的任务条数（不恢复，只读）
  KERNEL_RUNS_RECOVERED: { level: "warn", fields: { count: "int", parked: "bool", "foreign?": "int" } },
  KERNEL_CHECKPOINT_FAILED: { level: "warn", fields: { ...ERR } },
  KERNEL_EDIT_RUN_FAILED: { level: "warn", fields: { ...ERR } },
  KERNEL_REVIEW_REQUESTS_FAILED: { level: "warn", fields: { ...ERR } },
  KERNEL_DRAFT_COMMIT_FAILED: { level: "warn", fields: { ...ERR } },
  KERNEL_SYNC_TIMER_FAILED: { level: "warn", fields: { ...ERR } },
  KERNEL_REMINDER_TICK_FAILED: { level: "warn", fields: { ...ERR } },
  // 第 74 批 FX9（M6）：同步后检查“等你复核 / 被退回”通知失败（只记错误码，不记成果与人名）
  KERNEL_REVIEW_NOTICE_FAILED: { level: "warn", fields: { ...ERR } },
  // V55：交成员链时中继逐行丢弃的条数（核不过的事件；只记条数，不记事项与成员）
  KERNEL_RELAY_CHAIN_REJECTED: { level: "warn", fields: { count: "int" } },
  KERNEL_RELAY_PUSH_FAILED: { level: "warn", fields: { ...ERR } },
  // 第 74 批（D-320）：负责人删除事项后，中软上的副本有了删除结果（只记结果种类，不记事项编号）；补发回执失败另记
  KERNEL_RELAY_REMOTE_DELETE: { level: "info", fields: { outcome: ["deleted", "absent", "not_controller", "pending"] } },
  KERNEL_RELAY_REMOTE_DELETE_RECEIPT_FAILED: { level: "warn", fields: { ...ERR } },
  /** 成员链自动处置（锚定、补轮换、补包裹、吊销标记）失败的事项数（第 12 批第三轮复核 S12B-40）。 */
  KERNEL_MEMBER_LOG_MAINTAIN_FAILED: { level: "warn", fields: { count: "int" } },
  /** 云端送来、核对不通过而丢弃的提醒条数（解不开、签名不符、发出设备已吊销等；第 10 批 S9）。 */
  REMINDER_REJECTED: { level: "warn", fields: { count: "int" } },
  KERNEL_NODE_ENQUEUE_EXPORT_FAILED: { level: "warn", fields: { ...ERR } },
  SERVICE_AUTH_DEV_SECRET: { level: "warn", fields: {} },
  EXECUTOR_PROVIDER_RETRY: { level: "warn", fields: { step: "ident", attempt: "int", delay_ms: "ms" } },
  // 第 72 批（D-299 第 4 条）：内核自发的模型调用发现所选模型已不可用（不再静默改用 K3），明确失败；step = 哪一步
  EXECUTOR_MODEL_UNAVAILABLE: { level: "warn", fields: { step: ["review_analysis", "independent_review", "review_followup"] } },
  EXECUTOR_MARK_TERMINAL_FAILED: { level: "error", fields: { run: "id", ...ERR } },
  EXECUTOR_MARK_RECONCILING_FAILED: { level: "error", fields: { run: "id", ...ERR } },
  EXECUTOR_LEASE_LOST: { level: "warn", fields: { attempt: "id", status: "ident", ...ERR } },
  QUEUE_WORKFLOW_ERROR: { level: "error", fields: { run: "id", ...ERR } },
  // 第 74 批 FX4（P0-1）：同事电脑上发起、经同步收到的任务不在这台电脑上执行或改写；at = 在哪一处被挡下
  // 第 74 批 FX4：启动时删除修前同事电脑写进本机任务的运行事件（count = 删了几条；失败只记异常名）
  KERNEL_FOREIGN_RUN_EVENTS_REMOVED: { level: "warn", fields: { count: "int" } },
  KERNEL_FOREIGN_RUN_EVENTS_PURGE_FAILED: { level: "warn", fields: { ...ERR } },
  QUEUE_FOREIGN_RUN_SKIPPED: { level: "warn", fields: { run: "id", at: ["enqueue", "drain", "executor", "event", "terminal"] } },
  TOOLS_LOCK_UNAVAILABLE: { level: "error", fields: { ...ERR } },
  TOOLS_TOOL_HIDDEN: { level: "error", fields: { tool: "ident" } },
  // 文书与表格修改工具的结果分布（V13 第 38 批；V16 第 41 批加表格逐格修改）：只记写入几处、各类定位失败几处，不记任何文字——用于查“改了很多次只写进几次”的原因
  TOOLS_DOCX_EDIT_OUTCOME: { level: "info", fields: { tool: ["docx_edit_draft", "docx_revise", "xlsx_edit_cells"], status: ["applied", "partial", "not_applied", "preview"], patches: "int", applied: "int", not_found: "int", ambiguous: "int", unknown_token: "int", other: "int" } },
  GATE_RECORD_WRITE_FAILED: { level: "error", fields: { ...ERR } },
  // 闸门拉不起来（第 50 批）：只记封闭枚举的原因码；调用方照旧报 gate_unavailable
  // 第 64 批：闸门拉起（ms = 本次启动耗时，含等待运行时核对与进程拉起；since_boot_ms = 内核进程启动以来）
  KERNEL_GATE_STARTED: { level: "info", fields: { ms: "ms", since_boot_ms: "ms" } },
  // 第 79 批 D-399：内核主线程晚到 5 秒以上（ms = 超出 1 秒节拍的毫秒数）；子进程心跳中断、闸门授权超时时据此定位
  KERNEL_LOOP_STALL: { level: "warn", fields: { ms: "ms" } },
  // 第 72 批（A1 S3、§2.4 T1；安全审查 09 P2-6）：拉起闸门前完整核验它的 Node 摘要用了多久（每次都核）；how = early（等内核启动时就在工作线程里开始算的那份）/
  // early_stale（那份算完太久，现算）/ hashed（现算）
  KERNEL_GATE_HASH: { level: "info", fields: { ms: "ms", how: ["early", "early_stale", "hashed"], ok: "bool" } },
  KERNEL_GATE_START_FAILED: { level: "error", fields: { reason: ["closed", "runtime_digest", "runtime_missing", "spawn_denied", "start_timeout", "exited_early", "listen_failed", "tls_relaxed", "other"], ...ERR } },
  // 第 52 批：随包子进程自检（安装冒烟逐个真拉起闸门、解析进程、Agent 宿主、W 执行域；值为 ok 或原因码）
  KERNEL_CHILD_SELFTEST: { level: "info", fields: { gate: "ident", parse: "ident", kap: "ident", w: "ident" } },
  GATE_TOKEN_WRITE_FAILED: { level: "error", fields: { ...ERR } },
  METER_INSERT_FAILED: { level: "error", fields: { ...ERR } },

  // —— Agent 宿主（子进程，经 stderr 交内核） ——
  KAP_SEALED_LOG_QUARANTINED: { level: "warn", fields: {} },
  KAP_TEST_CONTEXT_IGNORED: { level: "warn", fields: {} },

  // —— Electron 主进程（经内核消息交内核） ——
  MAIN_DBKEY_DEV_PLAINTEXT: { level: "warn", fields: {} },
  MAIN_RELEASE_CONFIG_PROBLEM: { level: "error", fields: { count: "int" } },
  // 签名的云端地址配置（偏离 D-213）：验不过即沿用随包地址；生效时只记序号
  MAIN_ENDPOINT_PROFILE_PROBLEM: { level: "error", fields: { count: "int" } },
  // 第 52 批（D-217 防回滚）：source = file（本次放进来的配置）/ applied（拒绝了更早或被改动的配置，继续用已生效的那份）
  MAIN_ENDPOINT_PROFILE_APPLIED: { level: "info", fields: { seq: "int", source: ["file", "applied"] } },
  // Windows 试用构建（a9165e4，偏离 D-160）：主进程用了这四个事件码却没登记，运行时被日志器拒收（V13 第 38 批补登记，失败原因收成封闭枚举）
  MAIN_TRIAL_CONFIG_PROBLEM: { level: "error", fields: { count: "int" } },
  MAIN_TRIAL_GATEWAY_READY: { level: "info", fields: {} },
  MAIN_TRIAL_GATEWAY_FAILED: { level: "error", fields: { code: ["unseal", "timeout", "port_in_use", "start_failed", "other"] } },
  MAIN_TRIAL_GATEWAY_EXIT: { level: "warn", fields: { recent: "int" } },
  // 第 72 批（A1 §2.4 T1）：ms = fork 到内核就绪；onboarding = 待激活内核
  MAIN_KERNEL_READY: { level: "info", fields: { "ms?": "ms", "onboarding?": "bool" } },
  // 第 72 批：取库密钥（含密钥格整理）、fork 各用了多久
  MAIN_KERNEL_SPAWNED: { level: "info", fields: { key_ms: "ms", fork_ms: "ms" } },
  // 第 72 批（A1 S7）：关内核用了多久；how = exit（自己退出）/ timeout（等满 8 秒被强杀）
  MAIN_KERNEL_STOPPED: { level: "info", fields: { ms: "ms", how: ["exit", "timeout"] } },
  // 第 72 批（A1 H4、H5）：一次按身份重启（含排队补跑）的结果与总耗时；trigger = identity（激活 / 入组）、profile（换账号档案）、manual（界面请求重拉）
  MAIN_KERNEL_RESTARTED: { level: "info", fields: { result: ["restarted", "skipped", "failed"], ms: "ms", trigger: ["identity", "profile", "manual", "departed"] } },
  MAIN_KERNEL_FATAL: { level: "error", fields: {} },
  MAIN_KERNEL_EXITED: { level: "warn", fields: { "code?": "int" } },
  /** 开通或入组完成：主进程按 activation.json 有序重启内核（第 13 批）。 */
  MAIN_KERNEL_IDENTITY_RESTART: { level: "info", fields: {} },
  // 第 68 批（D-294）：切换账号档案（换用那个档案的密钥后重启内核）；密钥格的归属变更与失败
  MAIN_PROFILE_SWITCH: { level: "info", fields: { kind: ["session", "auth"] } },
  // 第 74 批（D-325）：主进程为已锁定的团队档案拉起签名核对、按结果删除它的数据库主密钥包裹（只有枚举）
  MAIN_DEPARTED_CHECK: { level: "info", fields: { outcome: ["purged", "waiting", "not_listed", "kept", "failed", "timeout"], current: "bool" } },
  MAIN_DEPARTED_HINT: { level: "info", fields: { outcome: ["noted", "ignored"] } },
  MAIN_KEY_SLOT_ADOPTED: { level: "info", fields: {} },
  MAIN_KEY_SLOT_FAILED: { level: "warn", fields: { reason: ["read_failed", "rename_failed", "invalid"] } },
  MAIN_KERNEL_IDENTITY_RESTART_FAILED: { level: "error", fields: {} },
  /** 从备份恢复时采用旧电脑的数据库主密钥（第 14 批）：只记结果。 */
  MAIN_ADOPT_KEY_DONE: { level: "info", fields: {} },
  MAIN_ADOPT_KEY_REJECTED: { level: "warn", fields: { reason: ["not_onboarding", "key_invalid", "unavailable", "write_failed"] } },
  /** 主密钥解封失败后律师选了“用恢复包恢复”：打不开的数据改名到 .unreadable-<时刻>/（v9.3 主文 §9 第 7 项）；只记结果与移动项数。 */
  MAIN_DATA_SET_ASIDE: { level: "warn", fields: { code: ["ok"], moved: "int" } },
  MAIN_DATA_SET_ASIDE_FAILED: { level: "error", fields: { code: ["exists", "cross_device", "move_failed"], moved: "int" } },
  MAIN_NOTIFY_FAILED: { level: "warn", fields: { ...ERR } },
  MAIN_CRASH_DIR_FAILED: { level: "warn", fields: { ...ERR } },
  MAIN_RUNTIME_PROBLEM: { level: "error", fields: { count: "int", stage: ["startup", "background"] } },
  // 第 64 批：随包运行时摘要核对完成（scope：gate = 出站闸门闭包先核完即放行闸门；all = 全部文件）；ms 自主进程开始核对算起
  MAIN_RUNTIME_VERIFIED: { level: "info", fields: { scope: ["gate", "all"], files: "int", ms: "ms" } },
  /** 恢复份额工具（V55 G0⑤）：窗口没打开、哪一步没做成；不记原因文字。 */
  MAIN_ESCROW_WINDOW_FAILED: { level: "error", fields: ERR },
  MAIN_ESCROW_STEP_FAILED: { level: "warn", fields: { op: "ident" } },
  MAIN_SMOKE_FAILED: { level: "error", fields: { reason: "ident" } },
  MAIN_SAVE_FAILED: { level: "warn", fields: { ...ERR } },
  // v9.4 第 21 批：用系统默认程序打开刚保存的成果失败
  MAIN_OPEN_SAVED_FAILED: { level: "warn", fields: { ...ERR } },
  /** 导出 PDF 失败（第 29 批，主进程打印 Word 成果）：只记错误类别。 */
  MAIN_EXPORT_PDF_FAILED: { level: "warn", fields: { ...ERR } },
  MAIN_UPDATE_WARN: { level: "warn", fields: {} },
  MAIN_UPDATE_FAILED: { level: "error", fields: {} },
} as const satisfies Record<string, EventSpec>;

export type EventCode = keyof typeof EVENTS;

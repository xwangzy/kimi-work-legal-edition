/**
 * createApi 闭包里的状态与函数，给 handlers/ 下各组接口用。由 index.ts 建一份；可写的字段只有原来就会改的那几个。
 */
import type { AI_SUBPROCESSORS, BasisSource, DataFlowEntry } from "../../services/ai-authorization.ts";
import type { AiBlock } from "../../services/ai-block.ts";
import type { BlobStore } from "../../blobs.ts";
import type { ConfirmedMatterAction, FirmPolicyBody as FirmPolicyBodyT } from "@zr-legal/firm-trust";
import type { DepartedInfo } from "../../services/departed.ts";
import type { DeviceCertificate } from "@zr-legal/keys";
import type { DomainError, FaultCode } from "@zr-legal/domain";
import type { EditRunDeps } from "../../services/edit-run.ts";
import type { EgressGate } from "@zr-legal/egress";
import type { EnvProbeResult } from "../../services/env-probe.ts";
import type { Identity } from "../../identity.ts";
import type { KernelConfig } from "../../config.ts";
import type { KernelDb } from "../../db.ts";
import type { KernelGate } from "../../egress/kernel-gate.ts";
import type { KernelKeyContext } from "../../devices.ts";
import type { LaunchHint } from "../../services/launch-check.ts";
import type { Lawdb } from "@zr-legal/lawdb";
import type { LearnedDeps } from "../../services/learned.ts";
import type { LearnedSnapshot, createLearnedApi } from "../../services/learned-api.ts";
import type { LifecycleDeps } from "../../services/matter-lifecycle.ts";
import type { MatterAskDeps } from "../../services/matter-ask.ts";
import type { MatterPageDeps } from "../../services/matter-page-api.ts";
import type { MatterTokenStore } from "../../egress/matter-tokens.ts";
import type { MetricsDeps } from "../../services/metrics.ts";
import type { ModelBroker } from "@zr-legal/model-broker";
import type { ModelCatalogService, ModelScope } from "../../services/model-catalog.ts";
import type { OcrModelPaths } from "@zr-legal/parse-ocr/client";
import type { ReminderService } from "../../services/reminders.ts";
import type { RichParseOutcome } from "../../services/parse-pipeline.ts";
import type { RosterMember } from "../../services/team-roster.ts";
import type { ShareBasisInput, ShareBasisView } from "../../services/share-basis.ts";
import type { ShortTaskKind } from "../../services/short-tasks.ts";
import type { SyncDeps } from "../../sync-engine.ts";
import type { TaskQueue } from "../../queue.ts";
import type { pendingSignatureOf, shareRelayReminderOf } from "../../services/share-relay-policy.ts";
import type { ApiDeps, ControlPlaneClient, Handler, OffboardingMatterRow } from "../model.ts";
import type { DeletionReceipt } from "../../services/matter-lifecycle.ts";

export type RestoreWindow = { windowStart: number; calls: number; restored: number; started: boolean; throttled: boolean; closed: boolean; identity: Identity; matterId: string };
export type SearchWindow = { start: number; calls: number; restored: number; matters: Set<string>; identity: Identity; closed: boolean };
export type RosterView =
    | { available: true; members: RosterMember[]; fetched_at: string }
    | { available: false; reason: "personal_workspace" | "offline" | "not_supported"; members: RosterMember[]; fetched_at: string | null };
export type DraftView = Awaited<ReturnType<ControlPlaneClient["drafts"]>>[number];

export interface ApiContext {
  readonly deps: ApiDeps;
  readonly db: KernelDb;
  readonly blobs: BlobStore;
  readonly broker: ModelBroker;
  readonly egress: EgressGate;
  readonly queue: TaskQueue;
  readonly config: KernelConfig;
  readonly lawdb: Lawdb;
  readonly keyctx: KernelKeyContext;
  readonly ocrModelPaths: OcrModelPaths;
  readonly parseMock: boolean;
  readonly localStats: { rejectedPathRequests: number; rejectedPaths: string[]; rejectedToolCalls: number; };
  readonly revokeRun: ((runId: string) => void) | undefined;
  readonly tokens: MatterTokenStore | undefined;
  readonly gate: KernelGate | undefined;
  readonly MODE_RANK: Record<string, number>;
  /** 第 66 批：云端模型目录（没给 = 只有内置两项，开发形态与只建方法表的用例）。 */
  readonly catalog: ModelCatalogService;
  readonly scopeOf: (v: unknown) => ModelScope;
  /** 模型的显示名（目录里的；不认识的原样）。 */
  readonly modelLabel: (id: string) => string;
  /** 安装形态（第 46 批）：试用版安装包由主进程给 ZR_TRIAL_BUILD=1；正式安装包要求控制面；其余是开发形态。 */
  readonly edition: "trial" | "release" | "dev";
  /** Markdown/文本成果的第一行标题（去掉 # 与强调符号，至多 40 字）；读不到或不是文本返回 null。 */
  readonly artifactTitle: (id: string, filename: string, uri: string) => string | null;
  /** 界面用的运行策略视图（模式选择器只显示允许的档位；第 03 篇 §8.1）。 */
  readonly runPolicyView: (matterId: string) => {
    allowed_modes: ("chat" | "manual" | "default" | "auto")[];
    default_mode: "chat" | "manual" | "default" | "auto" | undefined;
    plan_first_default: boolean;
    preauthorizations: ("search_generalized" | "fetch_allowlisted" | "connector_readonly")[];
    budget: {
      max_tool_calls: number;
      max_subagents: number;
    };
    data_level: "L0" | "L1" | "L2" | "L3a" | "L3b";
    basis_complete: boolean;
    execution_location: string;
  } | null;
  readonly lifecycleDeps: () => LifecycleDeps;
  /** 删除回执（含签名与签名设备证书，可离线验签：证书由律所根公钥签发）。 */
  readonly receiptView: (matterId: string) => { signer_cert: DeviceCertificate | null; signature_valid: boolean; receipt: DeletionReceipt; signature: string; } | null;
  readonly modelBlockReason: (matter: any) => string | null;
  /** 阻断原因的类别（第 48 批）：只有依据没记齐能靠律师记录客户授权解决（consent）；其余是 policy。 */
  readonly modelBlockKind: (matter: any) => "consent" | "policy" | null;
  /** 给界面的“现在为什么不能用 AI”（V55 恢复第 6 项）：事项、这台电脑、账号与额度、断网，一处算出。 */
  readonly aiBlockFor: (matterId: string) => AiBlock | null;
  /** 律师本人的 AI 辅助授权设置（迁移 0070、0072）：委托合同是否通常含使用 AI 辅助与次处理者的条款、常用条款出处。 第 51 批（D-216）起只用于预填出处，不再替新事项自动记录；随附当前的 AI 次处理者清单（界面据此告知客户）。 */
  readonly aiAuthorizationOf: (tenantId: string, userId: string, matter?: {
    matter_id: string;
    collab_scope: string;
  } | null) => {
    engagement_terms: boolean;
    default_ref: string | null;
    updated_at: string | null;
    subprocessors: {
      version: string;
      items: readonly {
        name: string;
        role: string;
      }[];
    };
    scope?: string;
    data_flows?: DataFlowEntry[];
    share_basis?: ShareBasisView | null;
  };
  /** 事项的数据去向（P2-3）：团队共享事项带“本所同事 n 人”（除本人外在册的事项成员，不含节点服务成员）。 */
  readonly dataFlowsOf: (matterId: string, scope: string | null | undefined) => DataFlowEntry[];
  /** 第 74 批 FX4（P0-1）：执行类入口（重新运行、继续 / 回答、批准、取消、人工对账、追问）只受理这台电脑发起的任务； 同事电脑上发起的任务只读，回明确的拒绝（谁的任务、到哪台电脑上操作）。 */
  readonly ownRun: (run: { run_id: string; created_by: string; }, id: Identity) => void;
  /** 第 74 批：同事电脑上写的去向记录——发起那个任务的同事（显示“某某的任务”）。 */
  readonly foreignByName: (runId: string | null) => string | null;
  /** 第 74 批（D-324）：团队共享事项的共享依据——当前一条（没有为 null）与历史（新的在前），记录人按成员姓名。 只有团队共享事项有这一项（个人事项返回 undefined，界面不出现）。 */
  readonly shareBasisOf: (matterId: string, scope: string | null | undefined, id?: Identity) => { current: ShareBasisView | null; history: ShareBasisView[]; } | undefined;
  /** 共享依据入参（没有缺省：不给依据或依据不在三项之内即拒绝；“其他”须写说明）。 */
  readonly shareBasisParam: (v: unknown) => ShareBasisInput;
  /** 记下共享依据的签名审计（事项操作记录：依据类型明文，说明与出处只记摘要）。在写入共享依据的事务之后调用。 */
  readonly auditShareBasis: (id: Identity, matterId: string) => void;
  /** 律师本人看过的“首次使用 AI 数据去向告知”版本（迁移 0072）。 */
  readonly aiNoticeOf: (tenantId: string, userId: string) => { version: string; acked_version: string | null; acked_at: string | null; needs_ack: boolean; subprocessors: typeof AI_SUBPROCESSORS; };
  /** 四项依据的记录（第 51 批，D-216；替换第 48 批的 basisSourceFrom）：来源类型 + 可核对的出处 + 记录时告知的次处理者清单版本。 失败关闭： - 委托/保密授权还是“待确认”时不记来源，三列都记 NULL（“不适用”可以记：逐项记录里律师标了不适用，仍要写依据出处）； - D-225：三种来源一律须有本次给出的出处（逐项记录 confirmed 也要）；内核不再自动套用律师的常用出处—— 常用出处只在界面预填，每个事项仍由律师看到并点确认； - 出处至多 200 字；记来源时写当前的次处理者清单版本。 返回 null 表示不记来源（调用方同时清空出处与版本）。 */
  readonly basisRecordFrom: (v: unknown, refRaw: unknown, basisJson: string | null, _id: { tenantId: string; userId: string; }, scope: string | null | undefined) => { source: BasisSource; ref: string; notice: string; } | null;
  /** 授权记录留痕（D-225）：每次记录或重新确认客户授权，追加一条签名审计事件，detail 列存规整 JSON 明文—— 依据类型、出处原文（≤200 字）、次处理者清单版本、四项；记录人与时间即审计行的 actor_id 与 created_at。 出处是“委托合同第 X 条”这类文字，不是案件内容，可以明文留存；审计表只增不改（随签名链、事项同步与归档 ledger 一起走）。 */
  readonly auditAuthorization: (id: Identity, matterId: string, rec: { source: BasisSource; ref: string; notice: string; }, basisJson: string | null, scope: string | null | undefined, recordId?: string | null) => void;
  /** 事项的授权记录历史（D-225；新的在前）：从审计事件读明文，记录人按成员姓名。 */
  readonly authorizationHistoryOf: (matterId: string, scope: string | null | undefined) => { basis_source: string; basis_ref: string; basis_notice_version: string; current_version: boolean; scope: string | null; data_flows: DataFlowEntry[] | null; recorded_by: string | null; recorded_at: string; }[];
  /** 统一解析入口：PDF/JPG/PNG 走隔离进程管线（持互斥锁，§4.5）；DOCX/TXT 维持 v0 粗解析。 */
  readonly parseAny: (buf: Buffer, filename: string, mime: string) => Promise<{
    text: string;
    pageCount: number | null;
    qualityFlags: string[];
    parser: string;
    parserVersion: string;
    pages?: {
      pageNo: number;
      kind: string;
      quality: string;
      note?: string | undefined;
      charCount: number;
      meanScore?: number | undefined;
    }[];
    uncertain?: RichParseOutcome["uncertain"];
  }>;
  readonly insertDocumentWithParse: (args: {
    matterId: string;
    tenantId: string;
    filename: string;
    bytes: Buffer;
    mime: string;
    storageMode: "mount" | "import";
    storageUri: string | (() => string);
    sha256: string;
    uploadedBy: string;
    identity: Identity;
    supersedes?: string | null;
  }) => Promise<{
    document_version_id: string;
    parse_version_id: string;
    quality_flags: string[];
    chars: number;
    marking_notice: string | null;
  }>;
  /** 密级标志检测（第 02 篇 §8.1 L4；审计 S6）：国家秘密标志即拒绝（不入库、不留副本，审计只记命中类别与文件 hash）； “内部★”“工作秘密”照常导入并返回提示。扫描件在 OCR 未就绪时没有文字可查，导入结果另行说明。 */
  readonly classifiedGate: (matterId: string, filename: string, mime: string, bytes: Buffer, text: string, sha256: string, identity: Identity) => string | null;
  /** 隔离一份材料（复核 B3-A05）：删除解析文本、页面与证据锚点、据此产生的风险卡与事实行；导入副本块在没有其他登记引用时删除； 本事项的 Agent 会话与工作区一并清理（里面可能有该材料的摘录）；有进行中的任务时这一步跳过，隔离本身照常生效（材料已不能再被读取）。 库内那一段与副本块的删除在 services/material-removal.ts（第 76 批 U-8：同事电脑收到团队共享事项里的移除时同一处理）。 */
  readonly quarantineDocument: (doc: {
    document_version_id: string;
    matter_id: string;
    sha256: string;
    storage_mode: string;
    storage_uri: string;
  }, reason: string, identity: Identity, opts?: {
    onlyThis?: boolean;
    keepAgentData?: boolean;
    keepRules?: boolean;
    auditAction?: string;
    shareWithTeam?: boolean;
  }) => Promise<{
    affected_runs: number;
    affected_artifacts: number;
  }>;
  readonly insertParsePages: (psvId: string, pages?: { pageNo: number; kind: string; quality: string; note?: string | undefined; charCount: number; meanScore?: number | undefined; }[]) => void;
  readonly insertOcrUncertain: (psvId: string, spans?: RichParseOutcome["uncertain"]) => void;
  /** 令牌还原计量（隐私安全审查 P1-5）：（成员, 事项）→ 本分钟的调用次数与还原条数。 */
  readonly RESTORE_MAX_CALLS_PER_MIN: number;
  readonly RESTORE_MAX_TOKENS_PER_MIN: number;
  readonly safeAudit: (identity: Identity, action: string, matterId: string, detail: Record<string, unknown>) => void;
  /** 本分钟的计量窗口（复核 B3-A15）：窗口内第一次还原即预写一条“开始还原”审计（进程中途退出也留有记录）； 到期（定时器，不阻止进程退出）或内核关闭时补记条数。 */
  readonly restoreWindow: (identity: Identity, matterId: string) => RestoreWindow;
  readonly searchRestoreWindow: (identity: Identity) => SearchWindow;
  /** 这台电脑（本律所）放过诉讼示例没有（含已移除的；放过就不再提示）。删除后事项名会被擦除，所以也按条数认： 诉讼示例上线后两件示例一起放入，放过两件即放过诉讼示例。 */
  readonly litigationSampleOffered: (id: Identity) => boolean;
  /** 诉讼线示例（Z3 #27）：四份合成材料，再在本机按规则跑一次“整理案卷”（确定性流程，不调用 AI、不联网）； 整理失败不影响放入——材料还在，律师可以自己点“整理案卷”（示例说明按整理任务的状态写，余项续复核 RC-B-13）。 */
  readonly installLitigationSample: (id: Identity) => Promise<string>;
  readonly learned: ReturnType<typeof createLearnedApi>;
  readonly api: Record<string, Handler>;
  /** 成果所属任务的方法与“你来核对”清单（v9.2 §4.4；Y4 §5 D-3）：复核页显示与签发记录同一份。 */
  readonly lawyerChecklistOf: (runId: string | null) => { skillId: string | null; items: string[]; };
  readonly egressSummaryOf: (runId: string) => Record<string, unknown>;
  readonly requireIssuerRole: (db2: KernelDb, matterId: string, id: Identity) => string;
  /** 第 74 批（D-327）：复核进度里写同事姓名前把名单取一次（两分钟内取过的直接用；连不上用缓存；都没有也不挡）。 */
  readonly warmRoster: (id: Identity) => Promise<void>;
  /** 第 74 批（D-327）：本人此刻在这个事项里是不是负责人或可签发（不抛错）。 */
  readonly issuerNow: (matterId: string, id: Identity) => boolean;
  /** 第 74 批（D-327）：复核页的团队复核进度（个人事项 null）。 */
  readonly reviewFlowOut: (art: { artifact_version_id: string; matter_id: string; sha256: string; status: string; }, id: Identity) => Record<string, unknown> | null;
  /** 交给谁复核：须是候选之一；没给时取第一位负责人。 */
  readonly reviewAssignee: (matterId: string, raw: unknown, id: Identity) => string;
  /** V55 G1a：本所给团队事项定的保留期（天）；没定、个人事项为 null。 */
  readonly retentionDays: (collabScope: string, tenantId: string) => number | null;
  /** V55 G0⑥：团队事项的删除、解除保全，没有本所风控的有效确认记录就拒绝（判断在内核；界面的按钮状态只是提示）。 */
  readonly requireSecondPerson: (matter: { matter_id: string; collab_scope: string; }, action: "delete" | "release_hold", id: Identity) => ConfirmedMatterAction | null;
  readonly requireFirmAdmin: (id: Identity) => void;
  /** 管理员设备（阶段 6；第 02 篇 §9.11：放宽类策略与连接器登记须管理员设备签名）：成员角色为律所管理员，且本机设备证书角色为 admin （证书由律所根签发；控制面不能自造）。未配置控制面时这些操作不可用。 */
  readonly requireAdminDevice: (id: Identity) => void;
  /** V55 G0③：下载与另存的一律是内部稿——看得见的一行标识加文件属性里的隐式记录；对外版只从签发后的导出流程出。 */
  readonly internalCopy: (art: any, id: Identity, f: { filename: string; bytes: Buffer; }) => { filename: string; bytes: Buffer; };
  readonly exportFileOf: (art: any, id: Identity, o: { restore: boolean; asDocx: boolean; bytes?: Buffer; filename?: string; }) => { filename: string; bytes: Buffer; stored: Buffer; restored: number; unresolved: number; };
  /** 文件属性里的产出编号：成果编号的摘要，不含事项信息。 */
  readonly produceIdOf: (artifactVersionId: string) => string;
  readonly assertNotRevokedForExport: (what: string) => void;
  readonly assertNotExitMode: (what: string) => void;
  /** 控制面调用的错误换成人话（第 46 批：原来不认识的代码写“控制面：<代码>”）。按代码映射（account-session.ts controlPlaneErrorText）， 不认识的一律“中软服务暂时不可用，请稍后重试”；原始代码只进日志与 detail.reason（诊断用）。要重新登录的另给原因码，界面据此出登录框。 */
  readonly cpCall: <T>(fn: () => Promise<T>) => Promise<T>;
  /** 发起任务前的检查（第 46 批）：登录、客户端版本、缓存的用量视图。viaGateway = 这个任务经中软转发调用 AI。 */
  readonly launchHintOf: (viaGateway: boolean) => LaunchHint | null;
  /** 第 71 批（V45，D-298）：本档案的账号在这台已登记的电脑上重新登录、而别的电脑同时登录已满——记下这次会话（内存、10 分钟）， 给界面一份可选的电脑列表（与换账号、新电脑同一形状：devices / device_limit / limit_kind / this_device / can_signout / can_unbind）。 */
  readonly sameAccountLimit: (token: string, onb: Record<string, any>, acc?: Record<string, any>) => DomainError;
  /** 第 76 批（D-356 + 独立复核 P2-1/P2-2）：用刚登录的会话重新登记这台电脑；证书被云端拒（cert_invalid）时恢复同一台电脑的云端凭据。 连不上、超时这类暂时性失败各再试一次（隔 1.5 秒）。云端功能清单取不到时照样试恢复（原来当成“不支持”，说成要联系管理员）； 旧云端没有恢复接口（404）才说不支持。返回登记结果；device_limit 带电脑列表（detail / 抛出的 cpDetail）由调用方出选择。 */
  readonly reverifyOrRecover: (cp: ControlPlaneClient, token: string, aid: string) => Promise<{ ok: true; } | { ok: false; code: string; detail?: Record<string, unknown>; }>;
  /** 第 71 批：让出 / 移除一台之后，用那次会话带本机签名取 onboarding——有名额即 ready（云端把会话绑到这台电脑），在本档案里完成登录。 */
  readonly continueSameAccount: (cp: ControlPlaneClient, token: string, id: Identity, done: string) => Promise<Record<string, unknown>>;
  readonly requireCpAccount: () => ControlPlaneClient;
  /** 账号接口的错误换成律师话（控制面的原话只在密码规则、锁定剩余时间这类场合采用）。 */
  readonly accountCp: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly clientInfo: () => { version: string | null; platform: string; };
  readonly requireMatterOwner: (db2: KernelDb, matterId: string, id: Identity, msg?: string) => void;
  /** 本批契约错误码（@zr-legal/domain FaultCode 第 73 批的五项；界面按 code 分辨，原因在 detail.reason）。 */
  readonly teamFault: (code: Extract<FaultCode, "team_scope_unavailable" | "member_not_in_team" | "roster_unavailable" | "scope_irreversible" | "team_scope_conflict">, msg: string, status?: number, detail?: Record<string, unknown>) => DomainError;
  /** 第 74 批安全修复 FX2（SR-P3-5）：新设为团队共享却没有给共享依据（400；detail.reason 同 code，便于界面与旧用法按 reason 判断）。 */
  readonly shareBasisRequired: () => DomainError;
  /** 这位成员的电脑能否接收团队共享事项：本机设备表里有至少一台在用、未墓碑的律所根签电脑（本机设备表只收律所根签的证书， 账号签发钥直接登记的电脑不进表——governance.applyDirectory）；本人看这台电脑的证书。 */
  readonly canReceiveOf: (userId: string, id: Identity) => boolean;
  /** 共享目录（律所自己的文件夹）同步：启用设备目录的律所不提供（V55 G0⑧ d）——目录里的段不经中继的设备核对， 没有链的首同步段按成员行引导，持律所根的人离线签一台设备就能写进来。 */
  readonly assertFolderSyncAllowed: (id: Identity) => void;
  /** 事项现有成员（按投影；没有成员链的旧路径用）。 */
  readonly currentMembersOf: (matterId: string) => string[];
  /** 第 74 批（修复 FX5，A·P2-4）：本机发起的负责人转让停在“等对方同步一次”、还没交完——最近一次 matter.owner_transfer_waiting（本人记的）之后 没有本人的 matter.owner_transfer（交完）；本人此刻仍是负责人、同步的管理仍在本人；对方仍在事项里且是负责人。 peer_synced：这台电脑已收到过对方电脑在这个事项里发出的改动（只作提示——是否交得完以中软为准，点“继续交接”时再核）。 */
  readonly transferPendingOf: (matterId: string, id: Identity, roster: Map<string, RosterMember> | null) => { to_user: string; name: string | null; my_role_after: "editor" | "viewer"; at: string; peer_synced: boolean; departed: boolean; } | null;
  readonly departedNow: (id: Identity) => Map<string, DepartedInfo>;
  /** 第 74 批（D-313/D-315）：这位成员确已离开（放宽类用：签名的离开名单且本机目录未过期，或他在本机设备表里的电脑全部停用）。 只看同事名单（未签名）不算——名单只能收紧。 */
  readonly departedConfirmed: (id: Identity, userId: string) => boolean;
  /** 选“团队共享”的前置（D-307，契约 §2.2）：团队空间；这台电脑的证书由律所根签发；不是“客户要求不上云”（L3b）。 任一不满足 → team_scope_unavailable（detail.reason：personal_workspace / workspace_unknown / device_not_confirmed / client_no_cloud）。 旧律所体系（不是账号工作空间）没有个人空间之分，只核证书与 L3b。 */
  readonly assertTeamScopeAllowed: (id: Identity, level: { confidentiality: string | null | undefined; consent_status: string | null | undefined; }) => Promise<void>;
  /** matters.create 的 members 参数（契约 §2.2）：[{ user_id, matter_role: editor | viewer }]；去重、去掉本人（本人是负责人）。 */
  readonly teamMembersParam: (raw: unknown, id: Identity) => { user_id: string; matter_role: "editor" | "viewer"; }[];
  /** 第 74 批（D-320）：删除事项后等中软删副本的最长时间（之后在后台继续、结果到了补发回执）；用例可调。 */
  readonly REMOTE_DELETE_WAIT_MS: number;
  /** team.refresh_share_state 的节流：距上次由这里发起的同步不足此间隔不再同步（例行同步不计；缺省 60 秒；用例可调短，至少 1 秒）。 */
  readonly SHARE_REFRESH_MIN_MS: number;
  shareRefreshAt: number;
  /** 同事名单在内存里的一份（最近一次成功取到或读到的缓存）。 */
  rosterMem: { tid: string; at: number; fetched_at: string; members: RosterMember[]; live: boolean } | null;
  /** 本机缓存的名单（内存优先，其次磁盘；没有 = null）。 */
  readonly cachedRoster: (id: Identity) => { fetched_at: string; members: RosterMember[]; } | null;
  /** 同事名单（契约 §2.1）：经出站闸门调 GET /v1/team/roster；maxAgeMs 内取过的直接用。连不上 → 本机缓存（available:false, reason:offline）； 个人空间 → personal_workspace；旧律所体系、旧云端、闸门没放行这条路径 → not_supported。会话失效等其它失败照常抛出（账号层已提示重新登录）。 */
  readonly loadRoster: (id: Identity, maxAgeMs: number) => Promise<RosterView>;
  /** 加人 / 建团队事项时核对名单用（契约 §2.2、§2.4）：账号工作空间里必须能拿到名单（现取，连不上用缓存）；缓存也没有 → roster_unavailable。 旧律所体系返回 null（照旧不核对名单——旧体系没有云端名单）。 */
  readonly rosterForMutation: (id: Identity) => Promise<Map<string, RosterMember> | null>;
  /** 名单里在用的成员（不在名单或已停用 / 移出 / 离开 → member_not_in_team）。 */
  readonly requireRosterActive: (roster: Map<string, RosterMember>, userId: string) => RosterMember;
  /** 本机记下这位成员（用户与律所成员行）；有名单里的真实姓名就写真实姓名（原先写成编号，界面显示的是编号）。 */
  readonly noteMemberUser: (id: Identity, userId: string, name: string | null) => void;
  /** 不在成员链上的加人（第 12 批之前的口径：测试里的旧客户端、或私有事项）：写成员行（曾墓碑的复活须显式授权动作）， 用本机当前纪元的事项密钥给对方在用设备补包裹。在调用方的事务里执行；返回包了几台。 */
  readonly addMemberRows: (id: Identity, matterId: string, userId: string, matterRole: string) => { epoch: number; wrapped: number; };
  /** 加人结果的一句律师话（契约 §2.4、D-310 用语；律师层不讲中继、证书、密钥）。 */
  readonly memberAddedText: (name: string, wrapped: number, canReceive: boolean, matterId: string) => string;
  /** 同事之间同步的状态（契约 §2.3 sync）：not_configured（没配中继）/ not_allowed（所内还没开通，如实，不再折成“不知道”）/ unreachable（最近一次收发连不上）/ pending（这个事项有还没发出的内容）/ ok / unknown（退出模式等）。 */
  readonly syncStateOf: (matterId: string, team: boolean) => "ok" | "not_configured" | "not_allowed" | "unreachable" | "pending" | "unknown" | "no_seat" | "removed" | "expired" | "deleted" | "copy_missing";
  /** 开通 / 续期的入口门禁（与 shareRelayManageOf 同一口径；律师层的话）。 */
  readonly requireShareRelayManager: (id: Identity) => void;
  /** 同事之间同步（共享中继）的地址配置了且接入了控制面。 */
  readonly relayConfigured: () => boolean;
  /** 开通 / 续期的底稿（契约 §2.6）：enable = 当前生效规则 + share_relay；renew = 最后一份已接受策略原样（须已允许 share_relay）。 */
  readonly shareRelayBodies: () => { enable: FirmPolicyBodyT | null; renew: FirmPolicyBodyT | null; };
  /** 第 74 批（D-319）：kernel.status.share_relay_expiring（生效中 7 天内 / 已过期；成员与管理员都给）。 */
  readonly shareRelayReminderView: () => ReturnType<typeof shareRelayReminderOf>;
  readonly pendingSignatureView: (id: Identity) => ReturnType<typeof pendingSignatureOf>;
  /** 同事之间同步的状态视图（契约 §2.6 firm_policy.share_relay_status）；drafts 给出时不再取一次。 */
  readonly shareRelayStatusView: (id: Identity, drafts?: readonly DraftView[]) => Promise<Record<string, unknown>>;
  /** 第 74 批（10a F-4）：第二位管理员确认时带上界面所见那一份的编号（不给 = 旧界面，照旧按规则体找一致的草稿）。 */
  readonly draftIdParam: (v: unknown) => string | undefined;
  /** 有效期（天）：不给按控制面缺省（30 天）；给了须为 1～30 的整数。 */
  readonly ttlDaysParam: (v: unknown) => number | undefined;
  /** 开通 / 续期：找一致的待签草稿（没有就起草）→ 本机签名 → 达门限即发布并同步。 */
  readonly shareRelaySign: (id: Identity, kind: "enable" | "renew", body: FirmPolicyBodyT, ttlDays: number | undefined, expectDraftId?: string) => Promise<Record<string, unknown>>;
  readonly requireReminders: () => ReminderService;
  /** 提醒的事项门禁：须是事项成员、事项进行中（结案与删除的不能设新提醒）；通知事项成员须有编辑权限（只读成员只能提醒自己）。 */
  readonly reminderMatterGate: (matterId: string, audience: "me" | "team", id: Identity, op?: "create" | "update") => void;
  /** 提醒对外的字段（不含缓存的密文与指纹）。 */
  readonly reminderOut: (r: object) => Record<string, unknown>;
  /** 成员写操作门禁（viewer 最小权限）：有效成员（墓碑过滤）且非 viewer；节点身份例外见下。 */
  readonly requireMatterWriter: (db2: KernelDb, matterId: string, id: Identity, opts?: { allowClosed?: boolean; action?: "add"; }) => void;
  /** 第 74 批（D9）：界面上显示一个人（客户授权的记录人、共享依据的记录人、签发人、同事任务的发起人、事实的确认人）—— 同事名单里的姓名优先（同事电脑上的用户行常只有编号式名字，D6 实拍复核页“u00d9f7记录”），其次本机已知的姓名，最后才是编号片段； 都没有为 null。只读本机缓存的名单、不联网。 */
  readonly personNameOf: (userId: string | null | undefined, tenantId?: string) => string | null;
  readonly realNameOf: (userId: string, tenantId: string) => string | null;
  /** 第 73 批（P3-3）：这台电脑能不能写这个事项（与 requireMatterWriter 同一口径，不抛错）——界面据此收起写入口。 */
  readonly canWriteMatter: (matterId: string, id: Identity) => boolean;
  /** 第 73 批（P2-2）：这台电脑的主人已被负责人移出这个团队共享事项（据中继：不再是读者；见 ShareRelaySync.removedFrom）。 */
  readonly removedFromMatter: (matterId: string) => boolean;
  /** 这台电脑报过、或会报的移出编号（成员链上的；经中继得知的另算一个）。 */
  readonly removalIds: (matterId: string, id: Identity) => string[];
  /** 第 74 批（D-330）：中软上的副本被异常删除（中继 410、删除声明核验不过或没有；见 ShareRelaySync.relayCopyMissing）。 */
  readonly relayCopyMissing: (matterId: string) => boolean;
  /** 第 74 批（D-320）：负责人已删除这个团队共享事项、删掉了中软上的副本（据中继 410 且删除声明核验通过；见 ShareRelaySync.deletedByOwner）。 */
  readonly deletedByOwner: (matterId: string) => boolean;
  /** 成员链与同步引擎的依赖（第 12 批：带中继上的控制成员，锚定者与自动轮换据此判断）。 */
  readonly chainDeps: (id: Identity) => { db: KernelDb; keyctx: KernelKeyContext; tenantId: string; };
  /** 争点、签发、导出另要的几样：当事人与我方地位、材料文字、文书版式、标识。 */
  readonly metricsDeps: () => MetricsDeps;
  readonly matterPageDeps: (id: Identity) => MatterPageDeps;
  /** 成果页与 AI 修改任务（V55 B1b）共用的依赖。 */
  readonly askDeps: () => MatterAskDeps;
  readonly pageDeps: (id: Identity) => EditRunDeps;
  readonly learnedForRun: (p: any, id: Identity, m: any, skill: string | null, followupOf: string | null) => LearnedSnapshot | null;
  /** 一次有界的模型调用（整理方法、改写要点、认方法、分析台）：文字由调用方先换好代号；登记成短任务，闸门按登记核对。 */
  readonly shortChat: (id: Identity, mid: string, kind: ShortTaskKind, messages: { role: "system" | "user"; content: string; }[], note: string, signal: AbortSignal, subject?: string | null, effort?: "low" | null) => Promise<{ content: string; task_id: string; }>;
  readonly learnedDeps: (id: Identity) => LearnedDeps;
  readonly syncDepsOf: (id: Identity) => SyncDeps;
  /** 成员行的行序号：按事项合并的逻辑时钟（第六轮复核 S11A-49/S11B-48）——该事项已见过（本机写的与收到的）的最大成员行序号加一。 原先取本机事件计数，各设备互不可比：写得少的共同负责人做的移出，在其他设备上被当作“不比本机新”丢掉。 */
  readonly nextMemberLamport: (db2: KernelDb, matterId: string) => number;
  /** 本次任务的材料缺口（Astra M-2）：最后一次 materials.loaded 里没读到的份数（失败的 + 要求了没读到的）。 有缺口时签发须勾选“缺口已告知客户”（checklist.gaps_disclosed），写进签发留痕。 */
  readonly materialGapCount: (db2: KernelDb, runId: string | null) => number;
  /** 本次任务读的材料里 quality ≠ ok 的页（最多列 20 份、每份 30 页；余项续复核 RC-B-04/05）： - 按任务当时读的那一版解析结果（materials.loaded 记下的 parse_version_id；老任务没有记录时退回最新一版），已隔离的材料不列； - 分两类：pages 为识别不清或读不出的页；blank 为几乎没有文字的页（文本层不足 20 字、OCR 空文本：多为空白页、印章页、签署页）。 只统计任务开始时提供的材料（Agent 用工具另读的材料不在内）。 */
  readonly partialPages: (db2: KernelDb, runId: string | null) => { filename: string; pages: number[]; total: number; blank: number; }[];
  /** 本次任务只读了前 5 万字的材料（余项续复核 RC-B-05 顺带项）。 */
  readonly truncatedReads: (db2: KernelDb, runId: string | null) => string[];
  /** 材料缺口的份数与文件名（文件名只在新版本记录的事件里有；复核 RB16B-07）。 */
  readonly materialGaps: (db2: KernelDb, runId: string | null) => { count: number; files: string[]; };
  /** 成果引用面板中「未核实（离线）」的引用数（citations.verified 事件 payload；案号离线未核 → 签发门禁）。 */
  readonly unverifiedOfflineCount: (db2: KernelDb, runId: string | null) => number;
  /** 导出前逐来源校验 export 动作（§2.2：权限不足时停止相应动作）。 */
  readonly assertExportAllowed: (lawdb2: Lawdb, db2: KernelDb, runId: string | null) => void;
  /** 本机无法确认该事项的负责人时不在本机调整成员（第七轮复核 S11B-52：这期间的调整只在本机生效、发不出去，被移出者仍收到其他成员的新内容）。 纪元冲突不拦：负责人在本机重新轮换正是解除冲突的出路（轮换后本机的冲突告警即清除；非负责人设备的冲突只由冲突另一方的新纪元解除）。 */
  readonly requireNoSyncAlert: (matterId: string, what: string) => void;
  readonly hasActiveDevice: (tenantId: string, userId: string) => boolean;
  /** 本机记下的姓名（本机发出的邀请、事项成员、本人激活记录）；不认识时退回成员编号（fallback 传 null 则返回 null）。 */
  readonly displayNameOf: (userId: string, fallback?: string | null) => string | null;
  readonly holdsFirmRoot: () => boolean;
  readonly canRemoveMembers: (id: Identity) => boolean;
  /** 第 74 批（U-6）：看页面用的同事名单（成员编号 → 名单项）：账号工作空间里两分钟内取过的直接用，取不到用本机缓存； 旧律所体系、个人空间、缓存也没有 → null（不按名单筛，照旧只看电脑）。只用来收紧（不列已离开的人），不放宽任何权限。 */
  readonly rosterForView: (id: Identity) => Promise<Map<string, RosterMember> | null>;
  /** 上报一次（单飞：正在报就等它）。不是账号团队空间、旧云端（/v1/meta 没有 member_handover）、没有会话、电脑已停用时不发； 计数与上次发成的一样且不到刷新间隔不发；距上次尝试不足 30 秒不发（计数变了的，到点补发）。force（用例、界面“立即上报”）跳过后两条。失败不抛。 */
  readonly reportHandover: (id: Identity, reason: string, force?: boolean) => Promise<Record<string, unknown>>;
  /** 离所交接的一件事项（B-10）：只在这台电脑上的事项（或团队里已没有在用同事的）看最近一次导出归档之后有没有新改动； 团队事项看还有没有别的在用负责人、本人是不是中继上的控制成员。 第 74 批（U-6）：可接手的同事与“另有负责人”都排除已离开团队的人（同事名单 status ≠ active）；电脑按 canReceiveOf（在用、未墓碑）。 */
  readonly offboardingItem: (m: OffboardingMatterRow, id: Identity, roster?: Map<string, RosterMember> | null) => Record<string, unknown> & { status: "ok" | "needs_archive" | "needs_owner" | "needs_handoff"; };
  /** 经中软同步的事项，成员调整与轮换只能由最先同步它的负责人（中继上的“控制成员”）在其电脑上做。 第 73 批（D-310）：报错原句给律师看——只说“这个事项的同步由谁管理、请他来调整”，不讲中继、控制成员、策略、密钥； 机器可判的原因在 detail.reason（relay_policy_stale / relay_controller_pending / relay_state_broken / relay_controller_not_owner / relay_controller_departed / relay_controller_other），另带 manager_user_id 与 manager_name（知道是谁时）。 */
  readonly requireRelayController: (matterId: string, what: string) => void;
  /** 当前事项密钥纪元：本机持有面向自己包裹的最高纪元（无记录为 1）。不取全部包裹的最大值——同步送来的、没有本机包裹的纪元 不改变本机用哪把密钥加密（第 11 批复核 S11A-02）。 */
  readonly currentMatterEpoch: (db2: KernelDb, matterId: string) => number;
  envProbeCache: { at: number; result: EnvProbeResult } | null;
  /** 脱敏诊断包（导出与上传预览共用同一生成）。 */
  readonly buildDiag: (id: Identity) => Promise<{ filename: string; data_base64: string; content_sha256: string; summary: { sections: string[]; bytes: number; }; }>;
  /** 待确认上传的诊断包（内容摘要 → 生成者与内容；只在内存，10 分钟；每人只留最近一份）。 */
  readonly pendingUploads: Map<string, { at: number; userId: string; data_base64: string; }>;
  readonly UPLOAD_PREVIEW_TTL_MS: number;
  readonly safeJsonText: (t: string) => Record<string, unknown>;
}

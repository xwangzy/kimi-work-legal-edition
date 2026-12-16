/**
 * 本机接口共用的类型、常量与不依赖闭包的小函数。index.ts 与 handlers/ 共用。
 */
import { type AccountMeta } from "../services/workspaces.ts";
import { type ActivityContext } from "../services/activity-outbox.ts";
import { type ArtifactCitationCheck, type CitationDecision, artifactText, checkArtifactCitations, uncheckedCitations, withDecisions } from "../services/artifact-citations.ts";
import { type AsyncMutex } from "../mutex.ts";
import { BASIS_KEYS, authorizationStateOf, basisCompleteOf, dataLevelOf, parseBasis } from "../egress/gate-host.ts";
import { type BlobStore } from "../blobs.ts";
import { BundleStore } from "../services/material-bundle.ts";
import { type ContentUpdater } from "../services/content-updates.ts";
import { type DeviceShareConfirm } from "../services/device-share.ts";
import { DomainError, notFound, validation } from "@zr-legal/domain";
import { EGRESS_PURPOSES, type EgressPurpose } from "@zr-legal/firm-trust/purposes";
import { type EgressApprovalStore } from "../services/egress-approvals.ts";
import { type EgressGate } from "@zr-legal/egress";
import { type EscrowService } from "../services/escrow.ts";
import { type FactMark, artifactFactMarks } from "../services/artifact-facts.ts";
import { type FirmGovernanceService } from "../services/firm-governance.ts";
import { type Identity } from "../identity.ts";
import { type KapAgentClient, type KapMatterPolicy } from "../executor/kap-agent-client.ts";
import { type KernelConfig } from "../config.ts";
import { type KernelDb } from "../db.ts";
import { type KernelGate } from "../egress/kernel-gate.ts";
import { type KernelKeyContext } from "../devices.ts";
import { type Lawdb } from "@zr-legal/lawdb";
import { MATTER_STAGES } from "../services/matter-facts.ts";
import { type MatterTokenStore } from "../egress/matter-tokens.ts";
import { type ModelBroker } from "@zr-legal/model-broker";
import { ModelCatalogService } from "../services/model-catalog.ts";
import { type OcrModelPaths } from "@zr-legal/parse-ocr/client";
import { type QaChatService } from "../services/qa-chat.ts";
import { type Reader } from "../services/analysis.ts";
import { type ReminderService } from "../services/reminders.ts";
import { type ShareRelaySync } from "../services/share-relay.ts";
import { type SkillsBundleStatus } from "../skills-bundle.ts";
import { type TaskQueue } from "../queue.ts";
import { join } from "node:path";
import { localRunSql } from "../services/run-ownership.ts";
import { localToday } from "../services/local-date.ts";
import { materialCaseIndex } from "../services/case-provenance.ts";
import { rowPayloadHash } from "../ledger-signer.ts";

/** 第 78 批：成批导入（文件夹 / 压缩包）展开后的清单（本机内存，按人隔离、30 分钟不用即清）。 */
export const materialBundles = new BundleStore();
/** 出站记录里的用途（给人看的名字）与发出内容的摘要值；旧记录没有。 */
export function useOfRecord(note: string | null): { use: string | null; sent_sha256: string | null } {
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
export type Handler = (params: any, id: Identity) => unknown | Promise<unknown>;
/** 离所交接清单的一件事项（members.offboarding）。 */
export interface OffboardingMatterRow {
  matter_id: string;
  title: string;
  collab_scope: string;
  created_at: string;
  lifecycle?: string;
}
export type FirmGovernance = import("../control-plane/governance.ts").FirmGovernance;
export type ControlPlaneClient = import("../control-plane/client.ts").ControlPlaneClient;
export type AccountSessionFile = import("../account-session.ts").AccountSessionFile;
/** 文书版式样张（虚构内容）。 */
export const DOC_STYLE_SAMPLE = [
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
export const SCENARIOS = new Set(["s1.contract_review", "s1b.draft_compare", "s2.case_file", "s6.redaction", "a1.agent_task"]);
export const MAX_BYTES = 100 * 1024 * 1024;
 // 与 IM 100MB 口径一致
/** 第 76 批（独立复核 P2-1）：重新验证 / 恢复遇到暂时性失败时，隔多久再试一次。 */
export const REVERIFY_RETRY_MS = 1500;
export interface EstimateRec {
  estimate_id: string;
  matter_id: string;
  scenario: string;
  points: number;
  expires: number;
  input: any;
}
export const estimates = new Map<string, EstimateRec>();
/** 输入快照里的材料编号清单（只留字符串；不是数组按空）。 */
export function docIdsOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
}
export function parseJson<T>(v: unknown, fallback: T): T {
  if (typeof v !== "string") return (v as T) ?? fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}
/** 阶段、事件时点（YYYY-MM-DD 或只到月 YYYY-MM）、地域的入参校验；undefined 表示没给，null 或空串表示清空。 */
export function matterFactsFrom(body: any): { stage?: string | null; event_date?: string | null; region?: string | null } {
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
export function matterOut(m: any): any {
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
export function legacyBasis(consent: string | null | undefined): Record<string, string> {
  const v = consent === "agreed" || consent === "not_required" ? "confirmed" : "pending";
  return { engagement: v, personal_info: v, sensitive: "not_applicable", subprocessor: v };
}
/** 四项依据的入参校验（第 02 篇 §8.1）：四项都须是 confirmed / pending / not_applicable。 */
/**
 * 四项依据（第 02 篇 §8.1）。“不适用”的约束（复核 S5-A09）：委托/保密授权在任何端点都适用（使用 AI 与第三方服务须经授权）；
 * 转委托与次处理者只在不经第三方处理时（律所私有模型或不使用模型）可为“不适用”。个人信息与敏感信息按材料实际情况可为“不适用”。
 */
export function basisFrom(v: unknown, endpoint: string): string | null {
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
export function runOut(r: any): any {
  return r ? { ...r, input_snapshot: parseJson(r.input_snapshot, {}) } : r;
}
export function artifactOut(a: any): any {
  return a ? { ...a, open_items: parseJson(a.open_items, []), manifest: parseJson(a.manifest, {}) } : a;
}
export function requireMatterAccess(db: KernelDb, matterId: string, id: Identity): any {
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
export function requireRunAccess(db: KernelDb, runId: string, id: Identity): any {
  const r = db.get(
    `SELECT r.* FROM runs r JOIN open_matter_members mm ON mm.matter_id = r.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
      WHERE r.run_id = ? AND r.tenant_id = ?`,
    [id.userId, runId, id.tenantId],
  );
  if (!r) throw new DomainError("not_found", "任务不存在或无权查看", 404);
  return r;
}
export function requireArtifact(db: KernelDb, artifactVersionId: string, id: Identity): any {
  const a = db.get(
    `SELECT av.* FROM artifact_versions av JOIN open_matter_members mm ON mm.matter_id = av.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
      WHERE av.artifact_version_id = ? AND av.tenant_id = ?`,
    [id.userId, artifactVersionId, id.tenantId],
  );
  if (!a) throw notFound("成果");
  return a;
}
export function audit(db: KernelDb, id: Identity, action: string, kind: string, objectId: string, detailHash: string | undefined, keyctx: KernelKeyContext): void {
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
export function auditMatterId(db: KernelDb, kind: string, objectId: string): string | null {
  if (kind === "matter") return objectId;
  if (kind === "artifact") return db.get<{ matter_id: string }>(`SELECT matter_id FROM artifact_versions WHERE artifact_version_id = ?`, [objectId])?.matter_id ?? null;
  if (kind === "document") return db.get<{ matter_id: string }>(`SELECT matter_id FROM document_versions WHERE document_version_id = ?`, [objectId])?.matter_id ?? null;
  if (kind === "egress_record") return db.get<{ matter_id: string }>(`SELECT matter_id FROM egress_records WHERE record_id = ?`, [objectId])?.matter_id ?? null;
  return null;
}
export function safeJson(s: string | null | undefined): Record<string, any> {
  try {
    const v = JSON.parse(s ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {};
  } catch {
    return {};
  }
}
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
export function liveAgentRunOf(db: KernelDb, matterId: string, selfDevice: string): { run_id: string; goal: string } | null {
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
export function artifactFactsFor(db: KernelDb, blobs: BlobStore, art: { matter_id: string; filename: string; storage_uri: string; artifact_version_id?: string }): FactMark[] {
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
export function artifactCitationsFor(db: KernelDb, blobs: BlobStore, lawdb: Lawdb, art: { artifact_version_id: string; matter_id: string; filename: string; storage_uri: string }): ArtifactCitationCheck | null {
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
export function researchSourcesOf(view: unknown): number {
  const r = (view as { research?: { sources?: unknown } } | null | undefined)?.research;
  return Array.isArray(r?.sources) ? r.sources.length : 0;
}
/** 第 74 批（D-316）：成功后可能改变“唯一负责人 / 管同步”计数的方法。 */
export const HANDOVER_TRIGGERS = [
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

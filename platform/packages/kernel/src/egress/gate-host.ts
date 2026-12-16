/**
 * 出站闸门的内核侧（v9 第 04 篇 §1.1、§5.1）：内核拉起闸门进程（独立进程、唯一出口），并且是闸门的唯一授权来源——
 *
 * - authorize：任务令牌验签（内核进程内存密钥）→ 活性（尝试仍在执行、纪元一致、未撤销；复审 N-01/N-03）→ 用途须在令牌 scope 内 →
 *   由**任务记录与事项记录**派生出站上下文（数据级别、四项依据、模型端点、令牌化上下文），不采信令牌或请求方的自报；
 * - record：闸门的去向记录写入本机事项账本（egress_records；检索查询原文与发出的查询只在这里）；
 * - tokens：闸门新识别的令牌条目写入事项令牌表（界面与文书引擎还原需要）；
 * - revoke：撤销任务时通知闸门中止该任务的在途上游请求。
 */
import type { ChildProcess } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { verifyToken, type CapabilityClaims } from "@zr-legal/service-auth";
import { newId } from "@zr-legal/domain";
import { egressContentDigest } from "@zr-legal/egress";
import type { PartyEntry, TokenEntry } from "@zr-legal/tokenizer";
import type { AuthorizeResult, CpRelayRequest, CpRelayResult, DistRelayResult, SupportRelayRequest, SupportRelayResult, NotifyRelayRequest, NotifyRelayResult, ShareRelayRequest, ShareRelayResult, GateEgressRecord, GatePurpose, GateUpstreams, MatterEgressContext, ProbeItem, SignedApproval } from "@zr-legal/egress-gate";
import type { KernelDb } from "../db.ts";
import { liveRunForClaims } from "../identity.ts";
import { isEgressPurpose, signPurposeTag, type EgressPurpose } from "@zr-legal/firm-trust/purposes";
import type { SyncSignerLike } from "@zr-legal/keys";
import { isShortTaskId, shortTaskForClaims, SHORT_TASK_USE } from "../services/short-tasks.ts";
import { HIDE_WINDOW, parentHeartbeatEnv, runtimeReady, spawnNodeChild, startParentHeartbeat, windowsSystemEnv } from "../executor/child-env.ts";
import { errFields, relayChildStderr, slog } from "@zr-legal/safe-log";
import { externalNoticeCovered, noticeCovered } from "../services/ai-authorization.ts";

/**
 * 独立复核请求的令牌附加 scope（V16 第 41 批）：闸门见到它，整个模型请求只替换已知名单。只有内核给自己发起的复核请求签发
 * （index.ts gateTokenFor，按模型调用的 knownOnly 选项）；交给助手宿主的运行令牌 scope 是固定的（kap-agent-client），
 * 令牌以内核进程内存里的密钥签名，宿主与模型改不了、也签不出带这一项的令牌。
 */
export const GATE_KNOWN_ONLY_SCOPE = "model:known_only";

/** 用途 → 任务令牌须带的 scope。 */
export const GATE_SCOPES: Readonly<Record<GatePurpose, string>> = Object.freeze({ model: "model:chat", search: "egress:search", fetch: "egress:fetch", qa: "qa:chat", research: "egress:research", prodb: "egress:prodb", office: "egress:office" });

export type DataLevel = MatterEgressContext["dataLevel"];

/**
 * 保密级别 → 数据级别（与 kap-host 的事项运行策略同一口径：strict = 当事人限制 L3b；high = 敏感 L3a；其余 L2）。
 * 当事人拒绝云端处理的记录同样按当事人限制（L3b）处理（第 02 篇 §8.1 L3b“当事人书面要求不上云或不用 AI”、§8.2 L3b 行：
 * 联网检索与法源查询禁止，只有“当事人只拒绝云端时”可用律所私有端点推理——复核 S5-A15）。
 */
export function dataLevelOf(confidentiality: string | undefined | null, consentStatus?: string | null): DataLevel {
  if (consentStatus === "refused") return "L3b";
  return confidentiality === "strict" ? "L3b" : confidentiality === "high" ? "L3a" : confidentiality ? "L2" : "L3b";
}

const ORG_SUFFIX = /(有限责任公司|股份有限公司|有限公司|公司|集团|事务所|银行|支行|分行|医院|学校|大学|学院|研究院|委员会|政府|法院|中心|合作社|厂|店)$/;

/** 四项依据（第 02 篇 §8.1；W1 收敛偏离 D-21）。 */
export interface MatterBasis {
  engagement: "confirmed" | "pending" | "not_applicable";
  personal_info: "confirmed" | "pending" | "not_applicable";
  sensitive: "confirmed" | "pending" | "not_applicable";
  subprocessor: "confirmed" | "pending" | "not_applicable";
}
export const BASIS_KEYS = ["engagement", "personal_info", "sensitive", "subprocessor"] as const;

export function parseBasis(s: string | null | undefined): MatterBasis | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s) as Record<string, unknown>;
    const ok = (x: unknown) => x === "confirmed" || x === "pending" || x === "not_applicable";
    if (BASIS_KEYS.every((k) => ok(v[k]))) return v as unknown as MatterBasis;
  } catch {
    // 不规范：按未记录处理
  }
  return null;
}

/**
 * 依据是否齐备：记录了四项依据时按四项判定（任一“待确认”即不齐备）；旧事项未记录四项时按 consent_status（agreed / not_required 视为齐备）。
 */
export function basisCompleteOf(m: { basis?: string | null; consent_status?: string | null; model_endpoint?: string | null }): boolean {
  // 当事人拒绝云端处理的记录优先（复核 S5-A09：补录四项依据不得静默推翻拒绝记录；须由律师核实后清除）——
  // 只允许律所私有端点（第 02 篇 §8.2 L3b 行“推理（私有）✓ 当事人只拒绝云端时”）；私有端点下按四项判定，旧记录按拒绝云端处理
  if (m.consent_status === "refused") {
    if (m.model_endpoint !== "private") return false;
    const rb = parseBasis(m.basis);
    return rb ? BASIS_KEYS.every((k) => rb[k] !== "pending") : true;
  }
  const b = parseBasis(m.basis);
  if (b) return BASIS_KEYS.every((k) => b[k] !== "pending");
  return m.consent_status === "agreed" || m.consent_status === "not_required";
}

/**
 * 事项的客户授权状态（D-225；在 D-216 留痕之上收紧“有效”的口径）：
 *  - pending   四项依据有“待确认”（或当事人拒绝云端处理且未改用律所私有端点）；
 *  - needs_ref 四项已齐，但没有记下依据类型与出处——D-216 之前的记录、或“逐项记录”路径留下的：请律师补记一次；
 *  - reconfirm 有出处，但记录时告知客户的 AI 次处理者清单不是当前版本（含未记版本）：按新清单重新确认；
 *  - valid     四项齐备 + 依据类型 + 非空出处 + 次处理者清单版本为当前版本。
 * 两种例外沿用原口径：当事人拒绝云端处理、只用律所私有端点（不记来源，basisCompleteOf 已按私有端点判定）；
 * 没有四项 JSON 的最早期事项按 consent_status（界面建不出这种事项，只有接口与示例事项）。
 * 闸门（模型推理、联网检索、网页抓取）、kap-host 事项运行策略、网关二次检查摘要、内核 modelBlockReason 都只经 aiAuthorizedOf 判定。
 */
export type AuthorizationState = "valid" | "pending" | "needs_ref" | "reconfirm";
export function authorizationStateOf(m: {
  basis?: string | null;
  consent_status?: string | null;
  model_endpoint?: string | null;
  basis_source?: string | null;
  basis_ref?: string | null;
  basis_notice_version?: string | null;
  /**
   * 第 73 批（P2-3）：必填——原先团队共享事项按另一份清单版本核对（漏传会把团队事项按只有我核，故不设可选）。
   * 第 74 批（D-323）：两种范围已是同一份清单、旧团队清单视为已覆盖，这一项不再影响判定；保留必填，调用方的口径不变。
   */
  collab_scope: string | null | undefined;
}): AuthorizationState {
  if (!basisCompleteOf(m)) return "pending";
  if (m.consent_status === "refused") return "valid";
  if (!parseBasis(m.basis)) return "valid";
  if (!m.basis_source || !String(m.basis_ref ?? "").trim()) return "needs_ref";
  // 第 74 批（D-323）：当前清单覆盖得了的版本（当前版本、范围更宽的旧团队清单）不要求重新确认；为空或别的旧版本须重新确认
  if (!noticeCovered(m.basis_notice_version)) return "reconfirm";
  return "valid";
}

/** 出站授权的唯一判定（D-225）：授权有效且端点不是“不使用模型”。四个强制点共用。 */
export function aiAuthorizedOf(m: Parameters<typeof authorizationStateOf>[0]): boolean {
  return authorizationStateOf(m) === "valid" && m.model_endpoint !== "none";
}

/**
 * 审批策略指纹（复核 S5-B02/B18）：只由与批准有关的事项字段算出——密级、同意状态、四项依据、模型端点、全部化名、协作范围；
 * 批准凭据带签发时的指纹，闸门与当前指纹比对。当事人词典的增改不在其中（只影响令牌化，出站时按当前词典重筛）。
 */
export function approvalPolicyOf(m: { confidentiality?: string | null; consent_status?: string | null; basis?: string | null; model_endpoint?: string | null; full_pseudonym?: number | boolean | null; collab_scope?: string | null }): string {
  const basis = parseBasis(m.basis);
  const fields = [m.confidentiality ?? "", m.consent_status ?? "", basis ? BASIS_KEYS.map((k) => basis[k]).join(",") : "", m.model_endpoint ?? "", m.full_pseudonym ? 1 : 0, m.collab_scope ?? ""];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex").slice(0, 16);
}

/** 事项头的当事人与相对方 → 当事人词典（G0：按名称判定主体类型；G1 由事项当事人表显式维护）。 */
export function partiesFromMatter(m: { client_name?: string | null; counterparty?: string | null }, extra: readonly PartyEntry[] = []): PartyEntry[] {
  const out: PartyEntry[] = [...extra];
  for (const raw of [m.client_name, m.counterparty]) {
    for (const name of String(raw ?? "").split(/[、,，;；]/).map(cleanHeaderName).filter((s) => s.length >= 2 && !HEADER_NOT_A_NAME.test(s))) {
      // 词典中已有同名条目（律师维护的别名、停用的派生字号）时以词典为准（复核 S4-20）
      if (out.some((p) => p.name === name)) continue;
      out.push({ name, kind: headerPartyKind(name) });
    }
  }
  return out;
}

/**
 * 事项头里不是名称的写法（第 79 批 D-401）：律师在当事人栏写“（收购方，客户名称暂不披露）”，按逗号切开后“（收购方”被当成自然人姓名
 * 换成代号，成果里还原成“我方：（收购方（收购方；”。括号、引号先去掉；只剩诉讼或交易角色词、或是“暂不披露 / 待定 / 保密”一类占位的不登记。
 */
const HEADER_OPEN = "（(【[「『“‘《〔<＜";
const HEADER_CLOSE = "）)】]」』”’》〕>＞";
const HEADER_NOT_A_NAME =
  /暂不披露|不予披露|不披露|待定|未定|待确认|待补|保密|匿名|未知|不详|某某|(?:客户|当事人|公司|企业|对方)名称|^(?:无|略|另行|同上)$|^(?:我方|对方|本方|己方|收购方|受让方|出让方|转让方|投资方|融资方|委托人|委托方|客户|当事人|原告|被告|上诉人|被上诉人|申请人|被申请人|第三人|甲方|乙方|丙方|买方|卖方|出租人|承租人|目标公司|标的公司|发行人|债权人|债务人)$/;
/** 去掉两端不成对的括号与引号（“（收购方”→“收购方”）；名称里成对的括号（“某某科技（北京）有限公司”）原样保留，须与材料逐字一致。 */
function cleanHeaderName(raw: string): string {
  let s = raw.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
  const depth = (t: string) => [...t].reduce((d, ch) => d + (HEADER_OPEN.includes(ch) ? 1 : HEADER_CLOSE.includes(ch) ? -1 : 0), 0);
  while (s && HEADER_OPEN.includes(s[0]!) && depth(s) > 0) s = s.slice(1).trim();
  while (s && HEADER_CLOSE.includes(s[s.length - 1]!) && depth(s) < 0) s = s.slice(0, -1).trim();
  // 整段包在一对括号里（“（暂不披露）”）：去掉外层
  if (s.length >= 2 && HEADER_OPEN.includes(s[0]!) && HEADER_CLOSE.includes(s[s.length - 1]!) && depth(s.slice(1, -1)) === 0) s = s.slice(1, -1).trim();
  return s;
}

/** 事项头名称的主体类型（G0：按名称判定；G1 由事项当事人表显式维护）。 */
export function headerPartyKind(name: string): "person" | "org" {
  return ORG_SUFFIX.test(name) || name.length > 6 ? "org" : "person";
}

export interface GateAuthorizerDeps {
  db: KernelDb;
  /** 任务令牌验证密钥（内核进程内存，identity.ts taskTokenKey）。 */
  secret: string;
  revoked: { rids: ReadonlySet<string>; jtis: ReadonlySet<string> };
  /** 匿名事项编号的租户盐（网关二次检查用；不能还原事项）。 */
  anonSalt(tenantId: string): Buffer;
  /** 事项令牌上下文（密钥材料、当事人、令牌表与版本）；由内核事项账本提供。 */
  tokenizerContext(matterId: string, matter: { client_name?: string | null; counterparty?: string | null }): MatterEgressContext["tokenizer"];
  /** 本任务的预授权（G0：A1 不给预授权）。 */
  preauth?(runId: string): MatterEgressContext["preauth"];
  /** 抓取域名白名单（公开官方站点基线 + 律所策略）。 */
  fetchAllowlist(matterId: string): readonly string[];
  /** L3a 事项经标准端点推理是否已由律所管理员放开（律所策略：控制面下发且经管理员设备签名；开发形态为本机配置项）。 */
  l3aStandardAllowed(): boolean;
  /** 本所关了这个事项的外部检索（治理文件里的名单；收紧类，文件过期照样拦）。 */
  searchBlocked?(tenantId: string, anonMatterId: string): boolean;
  /** 退出模式（许可到期或未取得、本设备被吊销；阶段 6）：一切出站拒绝。 */
  exitMode?(): { code: string; message: string } | null;
  /** 内核为本任务担保过的文字（交回修改那一轮的提示，已只换已知名单；V16 第 41 批）：闸门对逐字出现的这一段只替换已知名单。 */
  knownOnlyTexts?(runId: string): readonly string[];
  /** 这个任务是不是按“快一点”做、所选模型又支持调强度（V55 §4.1）。 */
  fastPace?(runId: string): boolean;
  /** 正文任务的主对话用 1 小时的前缀缓存（缺省；ZR_MODEL_CACHE_TTL=5m 调回 5 分钟）。复核、按意见修改等小任务一律 5 分钟。 */
  mainCacheTtl?: "1h" | undefined;
  /** 第 74 批 FX4：本机设备编号——只放行这台电脑发起的任务的出站（同事电脑上发起的任务拒绝，foreign_run）。 */
  selfDevice?: string | undefined;
}

/** 会把检索词或网址发到外面的几条路由。 */
const EXTERNAL_LOOKUPS: ReadonlySet<string> = new Set(["search", "research", "prodb", "fetch"]);

/** 匿名事项编号：HMAC-SHA256(租户盐, 租户‖事项) 截 22 字符（闸门出站与事项匿名摘要上报同一口径；不能还原事项）。 */
export function anonMatterIdOf(salt: Buffer, tenantId: string, matterId: string): string {
  return createHmac("sha256", salt).update(`${tenantId}\u0000${matterId}`).digest("base64url").slice(0, 22);
}

/**
 * 这次出站是为了什么（V55 S1）：只按路由、内核签发的令牌与任务登记判定。短任务的用途在 SHORT_TASK_USE 里逐类写明，
 * 新增一类短任务而没写用途，编译就过不去；认不出的返回 null，闸门拒发。
 */
export function useOf(purpose: GatePurpose, claims: { rid?: string | undefined; scope: readonly string[] }, kindOf: (taskId: string) => string | null): EgressPurpose | null {
  if (purpose === "qa" || purpose === "office" || purpose === "search" || purpose === "fetch") return purpose;
  if (purpose === "research" || purpose === "prodb") return "prodb";
  if (claims.scope.includes(GATE_KNOWN_ONLY_SCOPE)) return "review";
  if (claims.rid?.startsWith("pfl_")) return "mapping";
  if (isShortTaskId(claims.rid)) {
    const kind = kindOf(claims.rid);
    return kind && Object.hasOwn(SHORT_TASK_USE, kind) ? SHORT_TASK_USE[kind as keyof typeof SHORT_TASK_USE] : null;
  }
  return "task";
}

/** 用途标签（V55 S1）：按同一张任务令牌重新判定一次用途再签，闸门说的用途对不上就不签（图片直送只能从“任务”改成“任务（非文本）”）。 */
export function purposeTagFor(
  o: { authorize: (req: { token: string; matterId: string; purpose: GatePurpose; light?: boolean }) => AuthorizeResult; seatToken: () => string | null; signer: SyncSignerLike },
  req: { token: string; matterId: string; requestId: string; use: string; sha256: string },
): string | null {
  if (!isEgressPurpose(req.use) || !/^[0-9a-f]{64}$/.test(req.sha256) || !/^kwlg_[0-9a-f-]{36}$/.test(req.requestId)) return null;
  const r = o.authorize({ token: req.token, matterId: req.matterId, purpose: req.use === "qa" ? "qa" : "model", light: true });
  if (!r.ok || (r.ctx.use !== req.use && !(r.ctx.use !== "qa" && req.use === "task_media"))) return null;
  let seat: { tid?: unknown; dev?: unknown };
  try {
    seat = JSON.parse(Buffer.from(String(o.seatToken() ?? "").split(".")[1] ?? "", "base64url").toString("utf8")) as typeof seat;
  } catch {
    return null;
  }
  if (typeof seat?.tid !== "string" || typeof seat.dev !== "string") return null;
  return signPurposeTag({ purpose: req.use, tid: seat.tid, deviceId: seat.dev, requestId: req.requestId, anonMatter: r.ctx.qa ? null : r.ctx.anonMatterId, dataLevel: r.ctx.dataLevel, body: { sha256: req.sha256 } }, { signer: o.signer });
}

export function createGateAuthorizer(d: GateAuthorizerDeps): (req: { token: string; matterId: string; purpose: GatePurpose; light?: boolean }) => AuthorizeResult {
  return (req) => {
    let claims: CapabilityClaims;
    try {
      claims = verifyToken(req.token, d.secret, GATE_SCOPES[req.purpose]);
    } catch {
      return { ok: false, status: 401, reason: "token_invalid_or_scope" };
    }
    // 退出模式（第 02 篇 §10）：模型、联网检索与抓取一律不出站（在途任务在下一次出站时停止）
    const exit = d.exitMode?.();
    if (exit) return { ok: false, status: 403, reason: exit.code };
    if (req.purpose === "qa") return authorizeQa(d, claims, req);
    if (req.purpose === "office") return authorizeOffice(d, claims, req);
    // 第 77 批：专业数据库检索的后台取结果（内核自己签的令牌，不带运行编号）：只核对事项与律所；闸门只放行 poll / ack（start 须有在途运行）
    if (req.purpose === "research" && !claims.rid) return authorizeResearchPoll(d, claims, req);
    // 第 78 批：开始面板“AI 读材料预填”（令牌 rid = pfl_…，不是运行）：只认模型推理；核对预填记录在做、本人本所本事项，之后与运行同一套事项授权与令牌化
    const live = req.purpose === "model" && typeof claims.rid === "string" && claims.rid.startsWith("pfl_") ? prefillForClaims(d.db, claims, d.revoked) : req.purpose === "model" && isShortTaskId(claims.rid) ? shortTaskForClaims(d.db, claims, d.revoked) : liveRunForClaims(d.db, claims, d.revoked, d.selfDevice);
    if (typeof live === "string") return { ok: false, status: 403, reason: live };
    if (live.matterId !== req.matterId) return { ok: false, status: 403, reason: "matter_mismatch" };
    const m = d.db.get<{ tenant_id: string; client_name: string | null; counterparty: string | null; confidentiality: string; consent_status: string; basis: string | null; basis_source: string | null; basis_ref: string | null; basis_notice_version: string | null; model_endpoint: string; policy_version: number; full_pseudonym: number; collab_scope: string }>(
      `SELECT tenant_id, client_name, counterparty, confidentiality, consent_status, basis, basis_source, basis_ref, basis_notice_version, model_endpoint, policy_version, full_pseudonym, collab_scope FROM matters WHERE matter_id = ?`,
      [live.matterId],
    );
    if (!m) return { ok: false, status: 403, reason: "matter_unknown" };
    const use = useOf(req.purpose, claims, (id) => d.db.get<{ kind: string }>(`SELECT kind FROM short_tasks WHERE task_id = ?`, [id])?.kind ?? null);
    if (!use) return { ok: false, status: 403, reason: "purpose_missing" };
    // D-225：授权有效 = 四项齐备 + 依据类型与出处 + 当前次处理者清单版本（与内核 modelBlockReason、宿主、网关摘要同一函数）
    const basisComplete = aiAuthorizedOf(m);
    // 第 78 批：专业数据库检索（托管智能体、天眼查、华宇元典、本所订阅库）须按告知了这些次处理者的清单记录授权——旧清单只覆盖模型推理
    const level = dataLevelOf(m.confidentiality, m.consent_status);
    const anonMatterId = anonMatterIdOf(d.anonSalt(live.tenantId), live.tenantId, live.matterId);
    // V55 恢复第 8 项：这个事项关了外部检索——检索、专业数据库、网页抓取都不发；模型推理不受影响
    if (EXTERNAL_LOOKUPS.has(req.purpose) && d.searchBlocked?.(live.tenantId, anonMatterId)) return { ok: false, status: 403, reason: "matter_search_blocked" };
    if ((req.purpose === "research" || req.purpose === "prodb") && basisComplete && level !== "L0" && level !== "L1" && !externalNoticeCovered(m.basis_notice_version)) {
      return { ok: false, status: 403, reason: "notice_update_required" };
    }
    return {
      ok: true,
      ctx: {
        tenantId: live.tenantId,
        matterId: live.matterId,
        runId: live.runId,
        userId: claims.uid,
        use: use!,
        anonMatterId,
        dataLevel: dataLevelOf(m.confidentiality, m.consent_status),
        basisComplete,
        modelEndpoint: m.model_endpoint as MatterEgressContext["modelEndpoint"],
        preauth: d.preauth?.(live.runId) ?? { searchGeneralized: false, images: false },
        l3aStandardAllowed: d.l3aStandardAllowed(),
        fetchAllowlist: d.fetchAllowlist(live.matterId),
        policyVersion: m.policy_version,
        approvalPolicy: approvalPolicyOf(m),
        // 只替换已知名单（V16 第 41 批）：开关只认内核签发的令牌里的 scope 与内核登记的担保文字，不看请求头或请求体
        ...(req.purpose === "model" && claims.scope.includes(GATE_KNOWN_ONLY_SCOPE) ? { knownOnly: true } : {}),
        // “快一点”只管助手自己的请求；内核发起的独立复核（known_only）强度不降
        ...(req.purpose === "model" && !req.light && !claims.scope.includes(GATE_KNOWN_ONLY_SCOPE) && d.fastPace?.(live.runId) ? { effort: "low" as const } : {}),
        ...(d.mainCacheTtl && req.purpose === "model" && use === "task" ? { cacheTtl: d.mainCacheTtl } : {}),
        ...(() => {
          const texts = req.purpose === "model" && !req.light ? (d.knownOnlyTexts?.(live.runId) ?? []) : [];
          return texts.length > 0 ? { knownOnlyTexts: texts } : {};
        })(),
        // 在途复核（light）只核对活性与归属：不下发密钥材料与令牌表
        tokenizer: req.light ? { keyB64: "", parties: [], table: [], fullPseudonym: true, tableVersion: -1 } : d.tokenizerContext(live.matterId, m),
      },
    };
  };
}

/** 第 78 批：预填令牌 → 预填记录（存在、在做、本人、本所、本事项；吊销的令牌不认）。 */
function prefillForClaims(db: KernelDb, claims: CapabilityClaims, revoked: { rids: ReadonlySet<string>; jtis: ReadonlySet<string> }): { runId: string; matterId: string; tenantId: string } | string {
  if (claims.jti && revoked.jtis.has(claims.jti)) return "token_revoked";
  if (revoked.rids.has(claims.rid!)) return "run_cancelled";
  const row = db.get<{ status: string; tenant_id: string; user_id: string; matter_id: string }>(`SELECT status, tenant_id, user_id, matter_id FROM card_prefills WHERE prefill_id = ?`, [claims.rid!]);
  if (!row) return "prefill_unknown";
  if (row.status !== "running") return "prefill_not_running";
  if (row.user_id !== claims.uid || row.tenant_id !== claims.tid || (claims.mid !== undefined && claims.mid !== row.matter_id)) return "claims_mismatch";
  return { runId: claims.rid!, matterId: row.matter_id, tenantId: row.tenant_id };
}

/** 第 77 批：后台取检索结果（不出站任何事项内容；闸门在 ctx.runId 为空时拒绝 op=start）。 */
function authorizeResearchPoll(d: GateAuthorizerDeps, claims: CapabilityClaims, req: { matterId: string }): AuthorizeResult {
  if (!claims.mid || claims.mid !== req.matterId) return { ok: false, status: 403, reason: "matter_mismatch" };
  if (claims.jti && d.revoked.jtis.has(claims.jti)) return { ok: false, status: 403, reason: "token_revoked" };
  const m = d.db.get<{ tenant_id: string; confidentiality: string; consent_status: string; policy_version: number }>(`SELECT tenant_id, confidentiality, consent_status, policy_version FROM matters WHERE matter_id = ?`, [req.matterId]);
  if (!m || m.tenant_id !== claims.tid) return { ok: false, status: 403, reason: "matter_unknown" };
  return {
    ok: true,
    ctx: {
      tenantId: m.tenant_id,
      matterId: req.matterId,
      runId: "",
      userId: claims.uid,
      use: "prodb",
      anonMatterId: "",
      dataLevel: dataLevelOf(m.confidentiality, m.consent_status),
      basisComplete: false,
      modelEndpoint: "none",
      preauth: { searchGeneralized: false, images: false },
      l3aStandardAllowed: false,
      fetchAllowlist: [],
      policyVersion: m.policy_version,
      tokenizer: { keyB64: "", parties: [], table: [], fullPseudonym: true, tableVersion: -1 },
    },
  };
}

/**
 * 通用办公的授权（第 78 批，D-379）：办公令牌（scope egress:office，mid = "office"，rid = 本机办公任务编号）+ 任务须属于令牌里的租户与用户。
 * 出站上下文固定为 L1、依据齐备、标准端点；不带令牌化上下文（办公不做令牌化：当事人与个人标识在内核发出前拦截，闸门再筛一遍标识）。
 */
function authorizeOffice(d: GateAuthorizerDeps, claims: CapabilityClaims, req: { matterId: string }): AuthorizeResult {
  if (claims.mid !== "office" || !claims.rid || claims.rid !== req.matterId) return { ok: false, status: 403, reason: "matter_mismatch" };
  if (claims.jti && d.revoked.jtis.has(claims.jti)) return { ok: false, status: 403, reason: "token_revoked" };
  const job = d.db.get<{ tenant_id: string; user_id: string }>(`SELECT tenant_id, user_id FROM office_jobs WHERE job_id = ?`, [claims.rid]);
  if (!job || job.tenant_id !== claims.tid || job.user_id !== claims.uid) return { ok: false, status: 403, reason: "office_job_unknown" };
  return {
    ok: true,
    ctx: {
      tenantId: claims.tid,
      matterId: claims.rid,
      runId: claims.rid,
      userId: claims.uid,
      use: "office",
      anonMatterId: "office",
      dataLevel: "L1",
      basisComplete: true,
      modelEndpoint: "standard",
      preauth: { searchGeneralized: false, images: false },
      l3aStandardAllowed: false,
      fetchAllowlist: [],
      policyVersion: 0,
      tokenizer: { keyB64: "", parties: [], table: [], fullPseudonym: true, tableVersion: -1 },
    },
  };
}

/**
 * 无事项问答的授权（第 04 篇 §5.3；W1）：问答令牌（scope qa:chat，rid = 会话编号）+ 会话须属于令牌里的租户与用户；
 * 出站上下文固定为 L1、依据齐备、标准端点（网关问答专门路由，不带事项编号）；令牌化器用会话自己的密钥与令牌表，不含任何事项的当事人词典
 * （当事人词典检查在内核发送前完成：命中即拦截，不会走到这里）。
 */
function authorizeQa(d: GateAuthorizerDeps, claims: CapabilityClaims, req: { matterId: string; light?: boolean }): AuthorizeResult {
  if (claims.mid !== "qa" || !claims.rid || claims.rid !== req.matterId) return { ok: false, status: 403, reason: "matter_mismatch" };
  if (claims.jti && d.revoked.jtis.has(claims.jti)) return { ok: false, status: 403, reason: "token_revoked" };
  const conv = d.db.get<{ tenant_id: string; user_id: string; token_key_b64: string }>(`SELECT tenant_id, user_id, token_key_b64 FROM qa_conversations WHERE conversation_id = ?`, [claims.rid]);
  if (!conv || conv.tenant_id !== claims.tid || conv.user_id !== claims.uid) return { ok: false, status: 403, reason: "qa_conversation_unknown" };
  const table = req.light
    ? []
    : d.db.all<TokenEntry>(`SELECT token, category, value, normalized, source FROM qa_tokens WHERE conversation_id = ? ORDER BY seq`, [claims.rid]);
  return {
    ok: true,
    ctx: {
      tenantId: claims.tid,
      matterId: claims.rid,
      runId: claims.rid,
      userId: claims.uid,
      qa: true,
      use: "qa",
      anonMatterId: "qa",
      dataLevel: "L1",
      basisComplete: true,
      modelEndpoint: "standard",
      preauth: { searchGeneralized: false, images: false },
      l3aStandardAllowed: false,
      fetchAllowlist: [],
      policyVersion: 0,
      tokenizer: req.light ? { keyB64: "", parties: [], table: [], fullPseudonym: true, tableVersion: -1 } : { keyB64: conv.token_key_b64, parties: [], table, fullPseudonym: false, tableVersion: table.length },
    },
  };
}

/** 闸门去向记录 → egress_records 行（检索查询与 URL 写在 note 的 JSON 里，只在本机事项账本）。 */
const DESTINATION_KIND: Readonly<Record<GateEgressRecord["destination"], string>> = Object.freeze({
  legal_gateway: "legal_gateway",
  byok_model: "byok_model",
  private_model: "private_model",
  search_service: "search_service",
  // 第 77 批：专业数据库检索与联网检索同一云端服务（同一主机、同一端口）；egress_records 的去向类别沿用 search_service，备注里 purpose = research 区分
  research_service: "search_service",
  // 第 78 批：律所自有订阅的北大法宝、威科先行（律师电脑直连官方 MCP）——专业法律数据源
  prodb_service: "law_source",
  // 第 78 批（D-379）：通用办公与检索代理同一云端服务（同一主机、同一端口）；备注里 purpose = office 区分
  office_service: "search_service",
  public_web: "public_web",
  none: "gate_blocked",
});

export function egressRowFromGate(rec: GateEgressRecord): Record<string, unknown> {
  const kind = DESTINATION_KIND[rec.destination] ?? "gate_blocked";
  const interruptedModel = rec.purpose === "model" && rec.phase === "end" && rec.outcome === "failed" && !rec.usage;
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
  const suspects = { high: count(rec.suspectedNames?.high), medium: count(rec.suspectedNames?.medium) };
  const note = {
    ...(rec.phase ? { phase: rec.phase } : {}),
    purpose: rec.purpose,
    // V55 S1：用途、发出内容（替换之后）的摘要值、不挂事项时的账号——都进内容摘要，随签名信封不可改
    use: rec.use,
    sent_sha256: rec.sentSha256 ?? null,
    ...(rec.userId ? { by: rec.userId } : {}),
    reason: rec.reason,
    ...(rec.query ? { query: rec.query } : {}),
    ...(rec.url ? { url: rec.url } : {}),
    ...(rec.media.length ? { media: rec.media } : {}),
    ...(rec.model ? { model: rec.model } : {}),
    ...(rec.hostDecision ? { host_decision: rec.hostDecision } : {}),
    ...(typeof rec.toolCallId === "string" && /^[A-Za-z0-9_:.-]{1,128}$/.test(rec.toolCallId) ? { tool_call_id: rec.toolCallId } : {}),
    ...(rec.replacedAtGate && Object.keys(rec.replacedAtGate).length ? { replaced_at_gate: rec.replacedAtGate } : {}),
    // 发送前二次检测（v9.2 R7）：只有计数（高、中两档的不同值个数，规整为非负整数），不含值
    ...(suspects.high + suspects.medium > 0 ? { suspected_names: suspects } : {}),
    ...(rec.usage ? { usage: rec.usage } : {}),
    // 中断的流式请求：本机没有尾部用量，计费以网关结算为准（复核 S4-21）
    ...(interruptedModel ? { usage_note: "中断的流式请求：本机未收到用量，计费以网关结算为准" } : {}),
    ...(rec.approvalId ? { approval_id: rec.approvalId } : {}),
    upstream_status: rec.upstreamStatus,
    duration_ms: rec.durationMs,
    policy_version: rec.policyVersion,
  };
  const replaced = Object.values(rec.tokenized).reduce((n, c) => n + (c ?? 0), 0);
  const row: Record<string, unknown> = {
    record_id: newId("egressRecord"),
    tenant_id: rec.tenantId,
    matter_id: rec.matterId,
    run_id: rec.runId,
    attempt_id: null,
    destination_kind: kind,
    destination_host: rec.destinationHost ?? "（未外发）",
    request_id: rec.requestId,
    client_idempotency_id: rec.requestId,
    chars: rec.chars,
    segments: rec.segments,
    pseudonym_findings: replaced,
    pseudonym_counts: JSON.stringify(rec.tokenized),
    doc_refs: "[]",
    note: JSON.stringify(note),
    outcome: rec.outcome,
    created_at: rec.at,
    completed: rec.phase === "start" ? 0 : 1,
  };
  row.content_digest = egressContentDigest({ destination_kind: kind, destination_host: String(row.destination_host), note: String(row.note) });
  return row;
}

export type GateProbeResult = { ok: true; items: ProbeItem[] } | { ok: false; reason: string };

/** 专业数据库授权通道（第 78 批）：请求与结果按闸门 prodb-relay.ts 的形状；结果只按结构接受。 */
export type GateProdbRequest = { op: string; source: string; [k: string]: unknown };
export type GateProdbResult = { ok: true; discovery?: Record<string, unknown>; tokens?: Record<string, unknown>; revoked?: boolean; server?: string } | { ok: false; reason: string; status?: number; detail?: string };

export interface GateHandle {
  readonly socketPath: string;
  /** 闸门进程仍在运行（退出后为 false：唯一出口不可用，模型与联网步骤排队；下次使用时由调用方重新拉起）。 */
  readonly alive: boolean;
  revoke(runId: string): void;
  /** 席位令牌续期下发（阶段 6）。 */
  updateSeat(token: string): void;
  /** 控制面请求经闸门代发（阶段 6；目的地为 init 下发的固定地址；闸门退出即失败）。 */
  cp(req: CpRelayRequest, timeoutMs?: number): Promise<CpRelayResult>;
  /** 内容分发请求经闸门代取（第 8 批；只许 GET 白名单路径，席位令牌由闸门附上；闸门退出即失败）。 */
  dist(path: string, timeoutMs?: number): Promise<DistRelayResult>;
  /** 支持通道（第 9 批；只有申请工单与上传诊断包两种固定请求；闸门退出即失败）。 */
  support(req: SupportRelayRequest, timeoutMs?: number): Promise<SupportRelayResult>;
  /** 通知通道（第 10 批；只有登记、撤销、取到时提醒、确认收到四种固定请求；闸门退出即失败）。 */
  notify(req: NotifyRelayRequest, timeoutMs?: number): Promise<NotifyRelayResult>;
  /** 共享中继通道（第 11 批；只有查缺、上传块、登记段、取新段、取事项历史、取块六种固定请求；闸门退出即失败）。 */
  relay(req: ShareRelayRequest, timeoutMs?: number): Promise<ShareRelayResult>;
  /** 连接检测（IP 部署第 50 批）：闸门对各中软上游 GET /healthz，同一钉住集与演示 CA，不带凭据；闸门退出即失败。 */
  probe(timeoutMs?: number): Promise<GateProbeResult>;
  /** 专业数据库授权通道（第 78 批；发现+注册、换令牌、刷新、撤销、握手检查；目的地只能是北大法宝、威科先行固定主机）。 */
  prodb(req: GateProdbRequest, timeoutMs?: number): Promise<GateProdbResult>;
  close(): Promise<void>;
  readonly process: ChildProcess;
}

export interface StartGateOptions {
  entryPath: string;
  socketPath: string;
  upstreams: GateUpstreams;
  authorize: (req: { token: string; matterId: string; purpose: GatePurpose; light?: boolean }) => AuthorizeResult;
  onRecord: (rec: GateEgressRecord) => void;
  /** 用途标签（V55 S1）。 */
  purposeTag?: (req: { token: string; matterId: string; requestId: string; use: string; sha256: string }) => string | null;
  onTokens: (matterId: string, entries: TokenEntry[]) => void;
  /** 闸门进程退出（含崩溃）。 */
  onExit?: (code: number | null) => void;
  runtime?: string;
  startTimeoutMs?: number;
  /** 闸门取律师的批准凭据（W1）：内核核验任务令牌后原子地取出；没有即 null。 */
  approval?: (req: { token: string; matterId: string; purpose: "search" | "fetch" | "media"; digest: string; dest: string }) => SignedApproval | null;
  /** 批准凭据验签公钥（设备 ID → PEM），随 init 下发闸门。 */
  approvalKeys?: Record<string, string>;
}

/** 拉起闸门进程（环境变量不继承内核；只经 IPC）。闸门退出时调用方应视为“唯一出口不可用”：模型与联网步骤排队。 */
export async function startEgressGate(o: StartGateOptions): Promise<GateHandle> {
  // 随包运行时摘要核验通过之前不拉起（复核 B4-R15）。第 64 批：闸门只等它自己的 Node 与入口核对通过（gate 范围），不等全量
  await runtimeReady("gate");
  return startEgressGateNow(o);
}

/**
 * 第 72 批（A1 S3，安全审查 09 P2-6）：调用方已经等过 runtimeReady("gate") 并刚核验完闸门 Node 的摘要——同步进到 spawn，
 * 核验与拉起之间不再插入任何异步步骤（startEgressGate 里那一次 await 即使已就绪也要让出一个微任务）。只给 KernelGate 用。
 */
export function startEgressGateReady(o: StartGateOptions): Promise<GateHandle> {
  return startEgressGateNow(o);
}

function startEgressGateNow(o: StartGateOptions): Promise<GateHandle> {
  const child = spawnNodeChild(o.entryPath, [], { execPath: o.runtime ?? process.execPath, execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"], env: { PATH: process.env.PATH ?? "", ...windowsSystemEnv(), ...parentHeartbeatEnv() }, ...HIDE_WINDOW });
  startParentHeartbeat(child);
  // stderr 只认日志器 JSON 行（按登记表重新核验后写入本机日志），其余行只计数（v9.2 §3.6）
  relayChildStderr(child.stderr, "gate");
  let alive = true;
  child.on("message", (m: any) => {
    if (m?.t === "call" && m.method === "authorize") {
      let result: AuthorizeResult;
      try {
        result = o.authorize(m.params);
      } catch {
        result = { ok: false, status: 503, reason: "kernel_authorize_error" };
      }
      if (child.connected) child.send({ t: "result", id: m.id, ok: true, result });
    } else if (m?.t === "call" && m.method === "approval") {
      let result: SignedApproval | null = null;
      try {
        const p = m.params ?? {};
        const purpose = p.purpose === "search" || p.purpose === "fetch" || p.purpose === "media" ? p.purpose : null;
        result = purpose && o.approval ? o.approval({ token: String(p.token ?? ""), matterId: String(p.matterId ?? ""), purpose, digest: String(p.digest ?? ""), dest: String(p.dest ?? "") }) : null;
      } catch {
        result = null;
      }
      if (child.connected) child.send({ t: "result", id: m.id, ok: true, result });
    } else if (m?.t === "call" && m.method === "purpose_tag") {
      let result: string | null = null;
      try {
        const p = m.params ?? {};
        result = o.purposeTag?.({ token: String(p.token ?? ""), matterId: String(p.matterId ?? ""), requestId: String(p.requestId ?? ""), use: String(p.use ?? ""), sha256: String(p.sha256 ?? "") }) ?? null;
      } catch {
        result = null;
      }
      if (child.connected) child.send({ t: "result", id: m.id, ok: true, result });
    } else if (m?.t === "record") {
      try {
        o.onRecord(m.rec as GateEgressRecord);
      } catch (e) {
        slog.event("GATE_RECORD_WRITE_FAILED", errFields(e));
      }
    } else if (m?.t === "tokens") {
      try {
        o.onTokens(String(m.matterId), m.entries as TokenEntry[]);
      } catch (e) {
        slog.event("GATE_TOKEN_WRITE_FAILED", errFields(e));
      }
    }
  });
  // 控制面请求（阶段 6）：IPC 往返；闸门退出时一律按不可达返回
  let cpSeq = 1;
  const cpPending = new Map<number, { resolve: (r: CpRelayResult) => void; timer: NodeJS.Timeout }>();
  child.on("message", (m: any) => {
    if (m?.t !== "cp_result") return;
    const p = cpPending.get(Number(m.id));
    if (!p) return;
    cpPending.delete(Number(m.id));
    clearTimeout(p.timer);
    const r = m.result as CpRelayResult | undefined;
    p.resolve(r && typeof r === "object" && (r.ok === true ? typeof r.status === "number" && typeof r.body === "string" : typeof r.reason === "string") ? r : { ok: false, reason: "cp_bad_reply" });
  });
  // 内容分发（第 8 批）：同上
  let distSeq = 1;
  const distPending = new Map<number, { resolve: (r: DistRelayResult) => void; timer: NodeJS.Timeout }>();
  child.on("message", (m: any) => {
    if (m?.t !== "dist_result") return;
    const p = distPending.get(Number(m.id));
    if (!p) return;
    distPending.delete(Number(m.id));
    clearTimeout(p.timer);
    const r = m.result as DistRelayResult | undefined;
    p.resolve(r && typeof r === "object" && (r.ok === true ? typeof r.status === "number" && typeof r.body_b64 === "string" : typeof r.reason === "string") ? r : { ok: false, reason: "dist_bad_reply" });
  });
  // 支持通道（第 9 批）：同上
  let supportSeq = 1;
  const supportPending = new Map<number, { resolve: (r: SupportRelayResult) => void; timer: NodeJS.Timeout }>();
  child.on("message", (m: any) => {
    if (m?.t !== "support_result") return;
    const p = supportPending.get(Number(m.id));
    if (!p) return;
    supportPending.delete(Number(m.id));
    clearTimeout(p.timer);
    const r = m.result as SupportRelayResult | undefined;
    p.resolve(r && typeof r === "object" && (r.ok === true ? typeof r.status === "number" && typeof r.body === "string" : typeof r.reason === "string") ? r : { ok: false, reason: "support_bad_reply" });
  });
  // 通知通道（第 10 批）：同上
  let notifySeq = 1;
  const notifyPending = new Map<number, { resolve: (r: NotifyRelayResult) => void; timer: NodeJS.Timeout }>();
  child.on("message", (m: any) => {
    if (m?.t !== "notify_result") return;
    const p = notifyPending.get(Number(m.id));
    if (!p) return;
    notifyPending.delete(Number(m.id));
    clearTimeout(p.timer);
    const r = m.result as NotifyRelayResult | undefined;
    p.resolve(r && typeof r === "object" && (r.ok === true ? typeof r.status === "number" && typeof r.body === "string" : typeof r.reason === "string") ? r : { ok: false, reason: "notify_bad_reply" });
  });
  // 共享中继通道（第 11 批）：同上；取块的结果另带块字节（base64）
  let relaySeq = 1;
  const relayPending = new Map<number, { resolve: (r: ShareRelayResult) => void; timer: NodeJS.Timeout }>();
  child.on("message", (m: any) => {
    if (m?.t !== "relay_result") return;
    const p = relayPending.get(Number(m.id));
    if (!p) return;
    relayPending.delete(Number(m.id));
    clearTimeout(p.timer);
    const r = m.result as ShareRelayResult | undefined;
    const shaped =
      r && typeof r === "object" && (r.ok === true ? typeof r.status === "number" && typeof r.body === "string" && (r.body_b64 === undefined || typeof r.body_b64 === "string") : typeof r.reason === "string");
    p.resolve(shaped ? r : { ok: false, reason: "relay_bad_reply" });
  });
  // 连接检测（IP 部署第 50 批）：结果按结构校验，形状不对按失败
  let probeSeq = 1;
  const probePending = new Map<number, { resolve: (r: GateProbeResult) => void; timer: NodeJS.Timeout }>();
  child.on("message", (m: any) => {
    if (m?.t !== "probe_result") return;
    const p = probePending.get(Number(m.id));
    if (!p) return;
    probePending.delete(Number(m.id));
    clearTimeout(p.timer);
    const r = m.result as GateProbeResult | undefined;
    const shaped = r && typeof r === "object" && (r.ok === true ? Array.isArray(r.items) && r.items.every((x) => x && typeof x.upstream === "string" && typeof x.class === "string") : typeof r.reason === "string");
    p.resolve(shaped ? r : { ok: false, reason: "probe_bad_reply" });
  });
  // 专业数据库授权通道（第 78 批）：同上
  let prodbSeq = 1;
  const prodbPending = new Map<number, { resolve: (r: GateProdbResult) => void; timer: NodeJS.Timeout }>();
  child.on("message", (m: any) => {
    if (m?.t !== "prodb_result") return;
    const p = prodbPending.get(Number(m.id));
    if (!p) return;
    prodbPending.delete(Number(m.id));
    clearTimeout(p.timer);
    const r = m.result as GateProdbResult | undefined;
    const shaped = r && typeof r === "object" && (r.ok === true || (r.ok === false && typeof r.reason === "string"));
    p.resolve(shaped ? r : { ok: false, reason: "prodb_bad_reply" });
  });
  child.on("exit", (code, signal) => {
    alive = false;
    for (const [, p] of prodbPending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, reason: "gate_exited" });
    }
    prodbPending.clear();
    for (const [, p] of probePending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, reason: "gate_exited" });
    }
    probePending.clear();
    slog.event("CHILD_EXIT", { proc: "gate", code: Number.isInteger(code) ? code! : undefined, signal: signal ?? undefined });
    for (const [, p] of cpPending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, reason: "gate_exited" });
    }
    cpPending.clear();
    for (const [, p] of distPending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, reason: "gate_exited" });
    }
    distPending.clear();
    for (const [, p] of supportPending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, reason: "gate_exited" });
    }
    supportPending.clear();
    for (const [, p] of notifyPending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, reason: "gate_exited" });
    }
    notifyPending.clear();
    for (const [, p] of relayPending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, reason: "gate_exited" });
    }
    relayPending.clear();
    o.onExit?.(code);
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("出站闸门启动超时"));
    }, o.startTimeoutMs ?? 20_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`出站闸门进程退出（${code}）`));
    });
    child.on("message", (m: any) => {
      if (m?.t === "fatal") {
        clearTimeout(timer);
        reject(new Error(String(m.message)));
      }
      if (m?.t !== "ready") return;
      clearTimeout(timer);
      resolve({
        socketPath: o.socketPath,
        process: child,
        get alive() {
          return alive && child.connected;
        },
        revoke: (runId: string) => {
          if (child.connected) child.send({ t: "revoke", runId });
        },
        updateSeat: (token: string) => {
          if (child.connected) child.send({ t: "seat", token });
        },
        cp: (req: CpRelayRequest, timeoutMs = 20_000) =>
          new Promise<CpRelayResult>((res) => {
            if (!child.connected) return res({ ok: false, reason: "gate_exited" });
            const id = cpSeq++;
            const timer = setTimeout(() => {
              cpPending.delete(id);
              res({ ok: false, reason: "cp_timeout" });
            }, timeoutMs);
            cpPending.set(id, { resolve: res, timer });
            child.send({ t: "cp", id, req });
          }),
        dist: (path: string, timeoutMs = 150_000) =>
          new Promise<DistRelayResult>((res) => {
            if (!child.connected) return res({ ok: false, reason: "gate_exited" });
            const id = distSeq++;
            const timer = setTimeout(() => {
              distPending.delete(id);
              res({ ok: false, reason: "dist_timeout" });
            }, timeoutMs);
            distPending.set(id, { resolve: res, timer });
            child.send({ t: "dist", id, path });
          }),
        support: (req: SupportRelayRequest, timeoutMs = 90_000) =>
          new Promise<SupportRelayResult>((res) => {
            if (!child.connected) return res({ ok: false, reason: "gate_exited" });
            const id = supportSeq++;
            const timer = setTimeout(() => {
              supportPending.delete(id);
              res({ ok: false, reason: "support_timeout" });
            }, timeoutMs);
            supportPending.set(id, { resolve: res, timer });
            child.send({ t: "support", id, req });
          }),
        notify: (req: NotifyRelayRequest, timeoutMs = 45_000) =>
          new Promise<NotifyRelayResult>((res) => {
            if (!child.connected) return res({ ok: false, reason: "gate_exited" });
            const id = notifySeq++;
            const timer = setTimeout(() => {
              notifyPending.delete(id);
              res({ ok: false, reason: "notify_timeout" });
            }, timeoutMs);
            notifyPending.set(id, { resolve: res, timer });
            child.send({ t: "notify", id, req });
          }),
        // 长轮询 25 秒、块上下行 4 MiB：比闸门自身的时限多留余量
        relay: (req: ShareRelayRequest, timeoutMs = 150_000) =>
          new Promise<ShareRelayResult>((res) => {
            if (!child.connected) return res({ ok: false, reason: "gate_exited" });
            const id = relaySeq++;
            const timer = setTimeout(() => {
              relayPending.delete(id);
              res({ ok: false, reason: "relay_timeout" });
            }, timeoutMs);
            relayPending.set(id, { resolve: res, timer });
            child.send({ t: "relay", id, req });
          }),
        // 各上游并发、单个 8 秒：留余量
        probe: (timeoutMs = 20_000) =>
          new Promise<GateProbeResult>((res) => {
            if (!child.connected) return res({ ok: false, reason: "gate_exited" });
            const id = probeSeq++;
            const timer = setTimeout(() => {
              probePending.delete(id);
              res({ ok: false, reason: "probe_timeout" });
            }, timeoutMs);
            probePending.set(id, { resolve: res, timer });
            child.send({ t: "probe", id });
          }),
        prodb: (req: GateProdbRequest, timeoutMs = 60_000) =>
          new Promise<GateProdbResult>((res) => {
            if (!child.connected) return res({ ok: false, reason: "gate_exited" });
            const id = prodbSeq++;
            const timer = setTimeout(() => {
              prodbPending.delete(id);
              res({ ok: false, reason: "prodb_timeout" });
            }, timeoutMs);
            prodbPending.set(id, { resolve: res, timer });
            child.send({ t: "prodb", id, req });
          }),
        close: () =>
          new Promise<void>((r) => {
            if (!child.connected) return r();
            child.once("exit", () => r());
            child.send({ t: "shutdown" });
            setTimeout(() => {
              child.kill("SIGKILL");
              r();
            }, 2_000).unref();
          }),
      });
    });
    child.send({ t: "init", config: { socketPath: o.socketPath, upstreams: o.upstreams, ...(o.approvalKeys ? { approvalKeys: o.approvalKeys } : {}) } });
  });
}

/** 事项令牌密钥（每事项 32 字节随机；内核数据库页级加密保存；G1 随端到端加密共享同步给成员设备）。 */
export function newMatterTokenKey(): Buffer {
  return randomBytes(32);
}

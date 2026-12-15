/**
 * 跨边界确认卡（v9 第 03 篇 §8.2；第 02 篇 §9.5）：卡片内容由内核按待决审批与事项记录重算——不采信 Agent 宿主或模型的说法。
 * 卡片写明要做什么、为什么、数据会去哪里、预计费用；检索卡给出“原文放行 / 改写后”各自将发出的查询（由与闸门同一份筛查代码算出）。
 * 同时给出批准时应签发的出站凭据规格（检索、新域名抓取、图像原样送模型）；其余卡片只是宿主层面的确认，不签发出站凭据。
 */
import { basename } from "node:path";
import { egressDigest, type ApprovalPurpose } from "@zr-legal/egress-gate";
import { describeProdbQuery, PKULAW_POINTS, PRODB_SOURCES, prodbTexts, validateProdbQuery } from "@zr-legal/research-contract/prodb";
import { describeRequest, KHA_PRICES, requestFromToolArgs, SOURCE_LABELS, sourcesOf, validateResearchRequest, type ResearchRequestV1 } from "@zr-legal/research-contract";

/** kap-host 的 run.approval_requested 载荷（内核侧保存的待决项）。 */
export interface PendingApproval {
  approval_id: string;
  tool: string;
  action?: string | null;
  display?: Record<string, unknown> | null;
  input?: { query?: string; url?: string; path?: string; command?: string; file_path?: string; research?: string; prodb?: string } | null;
  object_hash: string;
  nonce: string;
  expires_at: string;
  reason: string;
  cross_boundary: string | null;
  scope_options: ("once" | "task")[];
  agent_id?: string;
  /** Agent 在这一步的说明（模型自述，令牌形态）。 */
  agent_note?: string | null;
  /** 超预算询问（复核 B4-B06）：本次要派出的子任务数与询问时的余额（宿主策略记下）。 */
  budget?: { members?: unknown; tool_calls_left?: unknown; subagents_left?: unknown } | null;
}

export interface ApprovalCardView {
  approval_id: string;
  kind: "plan" | "search" | "fetch" | "image" | "budget" | "schedule" | "stop" | "manual" | "connector" | "other";
  tool: string;
  reason: string;
  title: string;
  why: string;
  /** 为什么要问我：机制说明（界面折叠显示；Z3 评审 3.3）。 */
  why_detail?: string;
  destination: string;
  cost: string | null;
  preview: { send_original?: string; send_generalized?: string; url?: string; host?: string; plan?: string; detail?: string };
  scope_options: ("once" | "task")[];
  variants?: ("original" | "generalized")[];
  /** “本任务内允许”放行的变体（检索只能是改写后——第 02 篇 §8.3）。 */
  task_variant?: "generalized";
  /** Agent 在这一步的说明（模型自述，仅供参考；第 03 篇 §8.2“为什么”）。 */
  agent_note?: string | null;
  /** 第 77 批：请求本身不合格、允许了也不会发出时只给“退回”（不显示“允许”）；退回时交给助手的改正说明。 */
  reject_only?: { label: string; feedback: string };
  object_hash: string;
  nonce: string;
  expires_at: string;
}

/** 批准时签发出站凭据的规格（闸门据此独立核验）。 */
export interface CredentialSpec {
  purpose: ApprovalPurpose;
  /** “本次”时的出站内容摘要（图像为 null，首次使用时绑定）。 */
  onceDigest: string | null;
  dest: string;
  variants: ("original" | "generalized")[];
  taskAllowed: boolean;
}

export interface CardContext {
  dataLevel: string;
  /** 事项的模型端点（确认卡写明数据实际去向——复核 S5-A06）。 */
  modelEndpoint?: string;
  /** 本任务预算（超预算卡写明上限）。 */
  budget?: { maxToolCalls: number; maxSubagents: number };
  /** 检索筛查（与闸门同一份代码）：给定变体时返回将实际发出的查询；不给变体时返回是否须确认。 */
  screenSearch(query: string, variant?: "original" | "generalized"): { decision: "pass" | "generalized" | "deny"; reason?: string; sent?: string };
  /** 令牌还原（只用于卡片显示：律师要看清查的是哪家企业）；不给时按令牌形态显示。 */
  restore?(text: string): string;
}

const TOOL_LABELS: Record<string, string> = {
  Read: "读取材料",
  Glob: "查找文件",
  Grep: "检索材料内容",
  Write: "写入工作区草稿",
  Edit: "修改工作区草稿",
  Bash: "在这台电脑上做计算（不能联网）",
  WebSearch: "联网检索",
  FetchURL: "抓取网页",
  Agent: "启动子任务",
  AgentSwarm: "启动子任务集群",
  ReadMediaFile: "读取图像",
  TaskStop: "停止后台任务",
};

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/** 确认卡说明里“为什么要发企业名称”：按用途说（起诉状核被告身份不是尽调）。 */
const SUBJECT_WHY: Record<string, string> = {
  due_diligence: "这正是尽调要查的对象",
  litigation: "用来核对对方企业的登记名称、信用代码、住所与登记状态",
  contract_review: "用来核查交易对手",
  legal_research: "这是这次要核对的对象",
};

/** 确认卡“发给谁、发什么”下面那一行：实际发出的文字。 */
function sentText(r: ResearchRequestV1): string {
  const parts: string[] = [];
  if (r.subjects.length) parts.push(`企业名称：${r.subjects.map((s) => s.name ?? s.credit_code).join("、")}；检查项 ${r.checks.length} 个`);
  if (r.law_queries.length) parts.push(`法规检索词：${r.law_queries.map((q) => `“${q}”`).join("、")}`);
  if (r.case_queries.length) parts.push(`类案检索词：${r.case_queries.map((q) => `“${q}”`).join("、")}`);
  return `发出的只有：${parts.join("；")}`;
}

export function buildApprovalCard(p: PendingApproval, ctx: CardContext): { card: ApprovalCardView; credential: CredentialSpec | null } {
  const base = {
    approval_id: p.approval_id,
    tool: p.tool,
    reason: p.reason,
    object_hash: p.object_hash,
    nonce: p.nonce,
    expires_at: p.expires_at,
    scope_options: p.scope_options,
    ...(p.agent_note ? { agent_note: p.agent_note } : {}),
  };
  const display = (p.display ?? {}) as Record<string, unknown>;
  const input = p.input ?? {};
  const reason = p.reason.replace(/^tool_confirmation:/, "");

  if (p.tool === "ExitPlanMode") {
    return {
      card: {
        ...base,
        kind: "plan",
        title: "确认执行计划",
        why: "已开启“先出计划”：计划经你确认后才执行。",
        destination: "—",
        cost: null,
        preview: { plan: str(display.plan) ?? "" },
        scope_options: ["once"],
      },
      credential: null,
    };
  }

  if (p.tool === "WebSearch") {
    const query = str(input.query) ?? str(display.query) ?? "";
    const screen = ctx.screenSearch(query);
    const l3a = ctx.dataLevel === "L3a";
    const needsCredential = screen.decision === "deny" && (screen.reason === "search_entity_requires_confirmation" || screen.reason === "search_l3a_each_query");
    const variants: ("original" | "generalized")[] = !needsCredential ? [] : l3a ? ["generalized"] : ["original", "generalized"];
    const sendOriginal = needsCredential && !l3a ? ctx.screenSearch(query, "original").sent : screen.sent;
    const sendGeneralized = needsCredential ? ctx.screenSearch(query, "generalized").sent : undefined;
    // 首屏只放一句话（Z3 评审 3.3、#5）；原来的机制说明原样放进 why_detail，界面收在“为什么要问我”折叠里
    const why = l3a
      ? "这是敏感事项：每一条检索都要你确认，而且只能换成一般说法再查。"
      : needsCredential
        ? "检索词里有当事人名称或代号，建议换成一般说法（如“某公司”）再查。"
        : reason === "manual_mode"
          ? "手动档：每一次联网检索都先问你。"
          : "这一次检索需要你确认。";
    const whyDetail = l3a
      ? "敏感事项（L3a）的每一条检索都须你确认；只能以改写后的一般性查询发出。"
      : needsCredential
        ? "检索式中含有当事人名称（或其简称、其他写法）、自然人姓名或事项代号：可逐条确认按原文发出（保留机构当事人名称；已识别的自然人姓名改为“某人”，证件号、账号等标识符去除——识别可能遗漏，请核对检索式），或改写为不含当事人的一般性查询。"
        : null;
    // “本任务内允许”只放行改写后的一般性查询（第 02 篇 §8.3；复核 S5-A02/B01）；原文放行只能逐条
    const taskAllowed = !l3a && p.scope_options.includes("task");
    return {
      card: {
        ...base,
        kind: "search",
        title: `联网检索：“${query}”`,
        why,
        ...(whyDetail ? { why_detail: whyDetail } : {}),
        // 去向如实写全（主审更正 I2 的简化稿）：查询经中软检索服务转给月之暗面检索；不带事项编号，中软不保存查询原文——但查询文字本身（含按原文放行时的机构当事人名称）会到达月之暗面
        destination: "中软检索服务 → 月之暗面检索（不带是哪个事项；中软不保存查询原文，查询文字会发给月之暗面）",
        cost: "1 次检索 · 计入本所用量",
        preview: { ...(sendOriginal !== undefined ? { send_original: sendOriginal } : {}), ...(sendGeneralized !== undefined ? { send_generalized: sendGeneralized } : {}) },
        scope_options: taskAllowed ? p.scope_options : ["once"],
        ...(variants.length ? { variants } : {}),
        ...(taskAllowed && needsCredential ? { task_variant: "generalized" as const } : {}),
      },
      credential: needsCredential
        ? { purpose: "search", onceDigest: egressDigest("WebSearch", query), dest: "search_service", variants, taskAllowed }
        : null,
    };
  }

  if (p.tool === "FetchURL") {
    const url = str(input.url) ?? str(display.url) ?? "";
    const host = hostOf(url) ?? "";
    const newDomain = reason === "fetch_new_domain";
    return {
      card: {
        ...base,
        kind: "fetch",
        title: `抓取网页：${url}`,
        why: newDomain ? `${host} 不在常用官方网站名单里：第一次打开要你确认。` : reason === "manual_mode" ? "手动档：每一次打开网页都先问你。" : "这一次打开网页需要你确认。",
        destination: `公开网站 ${host}（由这台电脑直接打开；网址里没有当事人和事项信息；跳到其他没确认过的网站会被拦下）`,
        cost: "不计入用量",
        preview: { url, host },
      },
      credential: newDomain && host ? { purpose: "fetch", onceDigest: egressDigest("FetchURL", url), dest: host, variants: [], taskAllowed: p.scope_options.includes("task") } : null,
    };
  }

  // 专业数据库检索（第 77 批 D-374/D-375）：卡片按请求重算查谁、查什么、发到哪里、怎么计费——不采信 Agent 的说明
  if (p.tool === "mcp__legal__research_start") {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(str(input.research) ?? "null");
    } catch {
      parsed = null;
    }
    // 工具参数没有版本号、缺省数组可省略（内核执行时同样经 requestFromToolArgs 补齐）——确认卡与执行同一口径；代号先还原再校验
    const v = validateResearchRequest(requestFromToolArgs(parsed, (n) => (ctx.restore && n.includes("〔") ? ctx.restore(n) : n)));
    const show = (t: string) => (ctx.restore && t.includes("〔") ? ctx.restore(t) : t);
    if (!v.ok) {
      return {
        card: {
          ...base,
          kind: "connector",
          title: "专业数据库检索（请求不完整）",
          why: `这次检索请求不合格（${v.message}），允许了也不会发出：请退回，让助手改正后再发起。`,
          reject_only: { label: "退回让助手改正", feedback: `检索请求不合格（${v.message}），没有发出：按工具说明改正后重新调用 research.start。` },
          destination: "不会发出（闸门会拒绝不合格的请求）",
          cost: null,
          preview: {},
          scope_options: ["once"],
        },
        credential: null,
      };
    }
    const r = v.request;
    const sources = sourcesOf(r);
    const tyc = r.subjects.length * (1 + r.checks.length);
    const law = (r.law_queries.length + r.case_queries.length) * 2;
    const calls = [tyc && sources.includes("tianyancha") ? `天眼查约 ${tyc} 次（每次 ¥${KHA_PRICES.tianyancha_call_micro / 1e6}）` : "", law && sources.includes("yuandian_law") ? `华宇元典约 ${law} 次（每次 ¥${KHA_PRICES.yuandian_law_call_micro / 1e6}）` : ""].filter(Boolean);
    return {
      card: {
        ...base,
        kind: "connector",
        title: `专业数据库检索：${show(describeRequest(r)).slice(0, 300)}`,
        why: r.subjects.length
          ? `要查的企业名称会发给专业数据库（${SUBJECT_WHY[r.purpose] ?? "这是这次要核对的对象"}）：每次发起都须你确认。自然人不会作为查询主体。`
          : "法规、案例检索词会发给专业数据库：每次发起都须你确认。",
        why_detail:
          "查询经中软检索服务转给月之暗面托管智能体，由它调用官方数据库插件（不带事项编号、不带案卷文件）。结果只存在这台电脑上的本事项里，作为“待核实的外部记录”，不会自动成为已确认事实；“未检出”只说明该库在该接口下没有记录，不等于没有风险。",
        destination: `中软检索服务 → 月之暗面托管智能体 → ${sources.map((s) => SOURCE_LABELS[s]).join("、") || "专业数据库"}（不带是哪个事项；查询文字会发给数据库）`,
        cost: `按实际用量计入本所用量：AI 用量 + 数据库按次计费${calls.length ? `（${calls.join("，")}）` : ""}`,
        // “发什么”只列实际发出的文字（企业名称、检索词原文）与检查项个数——检查项名称已在“会做什么”里，不再重复一遍
        preview: { detail: show(sentText(r)) },
        scope_options: ["once"],
      },
      credential: null,
    };
  }

  // 本所订阅的专业数据库查询（第 78 批 D-378）：卡片按参数重算查哪个库、发什么、约多少积分——不采信 Agent 的说明
  if (p.tool === "mcp__legal__prodb_query") {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(str(input.prodb) ?? "null");
    } catch {
      parsed = null;
    }
    const v = validateProdbQuery(parsed);
    if (!v.ok) {
      return {
        card: {
          ...base,
          kind: "connector",
          title: "专业数据库查询（请求不完整）",
          why: `这次查询请求不合格（${v.message}），允许了也不会发出：请退回，让助手改正后再发起。`,
          reject_only: { label: "退回让助手改正", feedback: `查询请求不合格（${v.message}），没有发出：按工具说明改正后重新调用 prodb.query。` },
          destination: "不会发出（闸门会拒绝不合格的请求）",
          cost: null,
          preview: {},
          scope_options: ["once"],
        },
        credential: null,
      };
    }
    const q = v.query;
    const def = PRODB_SOURCES[q.source];
    const host = new URL(def.mcpUrl).hostname;
    return {
      card: {
        ...base,
        kind: "connector",
        title: describeProdbQuery(q).slice(0, 300),
        why: `要用本所订阅的${def.label}账号查询：检索词、法规名${q.op === "citation_verify" ? "与拟引用的条文" : ""}会发给${def.label}。每次查询都须你确认。`,
        why_detail: `这台电脑直接连接${def.label}官方服务（${host}），用你在“设置 → 专业数据库”里授权的账号，不经中软云端、不经托管智能体，不带事项编号、不带案卷文件。含当事人名称、自然人姓名或代号的检索词会被闸门拦下。结果是“待核实的外部记录”，不会自动成为已确认事实。`,
        destination: `${def.label}官方服务 ${host}（本所自有订阅；不带是哪个事项）`,
        cost: q.source === "pkulaw" ? `按本所北大法宝积分计：约 ${PKULAW_POINTS[q.op]} 分（以北大法宝控制台为准），不计入本产品额度` : "按本所与威科先行的订阅协议，不计入本产品额度",
        preview: { detail: prodbTexts(q).join("\n").slice(0, 2000) },
        scope_options: ["once"],
      },
      credential: null,
    };
  }

  if (p.tool === "ReadMediaFile" && reason === "image_to_model") {
    const path = str(input.path) ?? str(input.file_path) ?? str(display.path) ?? "";
    return {
      card: {
        ...base,
        kind: "image",
        title: `把图片“${basename(path) || "（未知文件）"}”原样发给模型`,
        why: "默认改走本机 OCR（只发送识别出的文字，并经令牌化）。原样发送时，图片中的姓名、证件号等无法替换为代号。",
        destination: `${modelDestination(ctx.modelEndpoint)}；本运行内重发同一张图片无需再次确认`,
        cost: "按 AI 用量计入本所用量",
        preview: { detail: "批准只放行本任务接下来的一张新图片。" },
        scope_options: ["once"],
      },
      credential: { purpose: "media", onceDigest: null, dest: "model", variants: [], taskAllowed: false },
    };
  }

  const kind: ApprovalCardView["kind"] =
    reason === "over_budget" ? "budget" : reason === "schedule_requires_confirmation" ? "schedule" : reason === "stop_task_requires_confirmation" ? "stop" : reason === "manual_mode" ? "manual" : p.tool.startsWith("mcp__") ? "connector" : "other";
  const label = TOOL_LABELS[p.tool] ?? (p.tool.startsWith("mcp__") ? `调用连接器 ${p.tool.slice(5)}` : p.tool);
  const detail = str(input.command) ?? str(input.path) ?? str(input.file_path) ?? str(display.description) ?? undefined;
  // 超预算卡写明本次要派出的子任务数与余额（复核 B4-B06；Y3 §3.1“这一步要同时派出 {n} 个子任务”）
  const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 100_000) : null);
  const members = kind === "budget" ? count(p.budget?.members) : null;
  const subLeft = count(p.budget?.subagents_left);
  const why: Record<string, string> = {
    budget:
      members !== null && members > 0
        ? `本任务的子任务额度${subLeft !== null ? `还剩 ${subLeft} 个` : "已用完"}${ctx.budget ? `（上限 ${ctx.budget.maxSubagents} 个）` : ""}，这一步要派出 ${members} 个：继续执行须你确认。批准后按实际派出数计入额度，之后再超出仍会逐次问你。`
        : `本任务的工具调用已达预算上限${ctx.budget ? `（工具调用 ${ctx.budget.maxToolCalls} 次${ctx.budget.maxSubagents > 0 ? `、子任务 ${ctx.budget.maxSubagents} 个` : ""}）` : ""}：继续执行须你确认。`,
    schedule: "创建定时任务须你确认（定时任务按“定时”渠道权限运行，遇确认即暂停）。",
    stop: "停止后台任务须你确认。",
    manual: "手动档：每一步都先问你。",
    connector: "写入或按次计费的连接器调用须你确认。",
    other: "这一步需要你确认。",
  };
  return {
    card: {
      ...base,
      kind,
      title: members !== null && members > 0 ? `这一步要同时派出 ${members} 个子任务` : label,
      why: why[kind] ?? why.other!,
      destination: p.tool.startsWith("mcp__") ? "律所批准的连接器" : "这台电脑（不联网）",
      cost: kind === "budget" ? "继续做会按实际用量计入本所用量（AI 按用量、检索按次）" : null,
      preview: detail ? { detail } : {},
    },
    credential: null,
  };
}

/** 模型请求的实际去向（按事项端点）。 */
function modelDestination(endpoint: string | undefined): string {
  switch (endpoint) {
    case "byok":
      return "Kimi 模型（律所自带密钥，直连月之暗面，不经中软）";
    case "private":
      return "律所私有模型（不经中软）";
    case "none":
      return "（本事项设置为不使用模型）";
    default:
      return "Kimi 模型（经中软网关）";
  }
}

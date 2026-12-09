/**
 * 律所自有订阅的专业数据库（第 78 批，D-378）：北大法宝、威科先行官方 MCP 的契约。律师端内核、出站闸门共用，**不依赖任何其他包**。
 *
 * - 连接：律师电脑直连官方 MCP（不经云端、不经托管智能体），OAuth 2.1 授权码 + PKCE（S256）+ 动态注册，由律师本人在系统浏览器里登录；
 *   授权服务器与 MCP 主机是固定白名单（PRODB_SOURCES），发现文档里指向白名单以外主机的一律拒绝；
 * - 调用：Agent 只能用结构化查询 ProdbQuery（op 是固定枚举），由本模块翻译成各家 MCP 的具体工具与参数——
 *   **积分、打卡、邀请、反馈、按当事人查案例等工具与参数永远不会发出**（白名单在这里，闸门再核一次）；
 * - 文字字段（检索词、法规名、拟核对的条文原文）由闸门按联网检索同一份筛查判定，含当事人名称、自然人姓名、代号的拒绝。
 */

export const PRODB_SOURCE_IDS = ["pkulaw", "wkinfo"] as const;
export type ProdbSource = (typeof PRODB_SOURCE_IDS)[number];

export interface ProdbSourceDef {
  id: ProdbSource;
  label: string;
  vendor: string;
  /** 官方 MCP 端点（Streamable HTTP）。 */
  mcpUrl: string;
  /** 允许连接的主机（MCP、授权服务器）。 */
  hosts: readonly string[];
  /** 申请的权限范围。 */
  scopes: readonly string[];
  /** 官方说明与积分/订阅管理页（给律师看）。 */
  consoleUrl: string;
  billingNote: string;
}

export const PRODB_SOURCES: Readonly<Record<ProdbSource, ProdbSourceDef>> = Object.freeze({
  pkulaw: {
    id: "pkulaw",
    label: "北大法宝",
    vendor: "北大法宝",
    mcpUrl: "https://apim-gateway.pkulaw.com/mcp-law-agg/1.0.0/mcp",
    hosts: ["apim-gateway.pkulaw.com", "cas.pkulaw.com"],
    // 不要 offline_access（第 78 批真实联调：北大法宝对这类订阅账号不签离线令牌，换令牌报 not_allowed；访问令牌本身一年有效，用不着离线令牌）
    scopes: ["openid", "wso2-role", "pkulaw-extensions"],
    consoleUrl: "https://mcp.pkulaw.com/",
    billingNote: "按北大法宝积分计费（语义检索约 125 分/次、关键词检索约 25 分/次，以北大法宝控制台为准），费用由律所与北大法宝的订阅协议约定，不计入本产品额度",
  },
  wkinfo: {
    id: "wkinfo",
    label: "威科先行",
    vendor: "威科先行（Wolters Kluwer）",
    mcpUrl: "https://mcp.wkinfo.com.cn/mcp-servers/integrated/",
    hosts: ["mcp.wkinfo.com.cn"],
    scopes: ["case", "law", "verify"],
    consoleUrl: "https://mcp.wkinfo.com.cn/",
    billingNote: "按律所与威科先行的订阅协议计费，不计入本产品额度",
  },
});

export const PRODB_OPS = ["law_search", "law_keyword", "article_get", "article_history", "law_versions", "case_search", "case_keyword", "citation_verify"] as const;
export type ProdbOp = (typeof PRODB_OPS)[number];

export const PRODB_OP_LABELS: Readonly<Record<ProdbOp, string>> = Object.freeze({
  law_search: "法规条文语义检索",
  law_keyword: "法规条文关键词检索",
  article_get: "取法条原文",
  article_history: "法条历次修改",
  law_versions: "法规历次版本",
  case_search: "类案语义检索",
  case_keyword: "案例关键词检索",
  citation_verify: "引用核验",
});

/** 北大法宝各操作的积分（控制台 2026-12-08 实查，仅供估算显示）。 */
export const PKULAW_POINTS: Readonly<Record<ProdbOp, number>> = Object.freeze({
  law_search: 125,
  law_keyword: 25,
  article_get: 25,
  article_history: 75,
  law_versions: 75,
  case_search: 125,
  case_keyword: 25,
  citation_verify: 125,
});

export const PRODB_TIMELINESS = ["现行有效", "废止或失效", "部分废止或失效", "已被修改", "尚未施行"] as const;
export const PRODB_CASE_GRADES = ["指导性案例", "公报案例", "典型案例", "参考案例", "权威案例", "普通案例"] as const;

export interface ProdbCitation {
  law_title: string;
  article_number?: string | null;
  /** 拟引用的条文原文（逐字比对用）。 */
  text?: string | null;
}

export interface ProdbQuery {
  source: ProdbSource;
  op: ProdbOp;
  /** 检索词（一般性法律问题或关键词）。 */
  query?: string;
  law_title?: string;
  article_number?: string;
  citations?: ProdbCitation[];
  timeliness?: (typeof PRODB_TIMELINESS)[number] | undefined;
  case_grade?: (typeof PRODB_CASE_GRADES)[number] | undefined;
  /** 审理法院所在省份全称（类案检索筛选）。 */
  province?: string;
  date_start?: string;
  date_end?: string;
  size?: number;
}

export const PRODB_LIMITS = Object.freeze({ query: 200, keyword: 40, lawTitle: 100, article: 20, citations: 30, citationText: 600, province: 20, resultChars: 40_000 });

/** 支持矩阵：哪家支持哪些操作。 */
export const PRODB_SUPPORT: Readonly<Record<ProdbSource, readonly ProdbOp[]>> = Object.freeze({
  pkulaw: PRODB_OPS,
  wkinfo: ["law_search", "law_keyword", "article_get", "case_search", "case_keyword", "citation_verify"],
});

/** 各家允许发出的 MCP 工具（白名单；闸门转发前再核一次）。 */
export const PRODB_TOOL_ALLOWLIST: Readonly<Record<ProdbSource, readonly string[]>> = Object.freeze({
  pkulaw: ["search_law_articles", "search_law_articles_by_keyword", "get_law_article", "get_law_article_history", "list_law_versions", "search_cases", "search_cases_by_keyword", "verify_law_citations"],
  wkinfo: ["search_law", "search_law_keyword", "search_law_article", "search_case", "search_case_keyword", "legal_citation"],
});

export type ProdbCheck = { ok: true; query: ProdbQuery } | { ok: false; reason: string; message: string };

const ONE_LINE = (s: string) => !/[\r\n\u2028\u2029]/.test(s);
const NO_URL = (s: string) => !/(https?:\/\/|www\.|\.(com|cn|net|org)\b)/i.test(s);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ARTICLE_RE = /^(第?[一二三四五六七八九十百千零〇0-9]{1,8}条?(之[一二三四五六七八九十0-9]{1,3})?|\d{1,4}(\.\d{1,2})?)$/;

function textField(v: unknown, max: number, name: string): { ok: true; v: string } | { ok: false; reason: string; message: string } {
  if (typeof v !== "string") return { ok: false, reason: "prodb_field_missing", message: `缺少${name}` };
  const s = v.trim();
  if (!s) return { ok: false, reason: "prodb_field_missing", message: `缺少${name}` };
  if (s.length > max) return { ok: false, reason: "prodb_field_too_long", message: `${name}不能超过 ${max} 字` };
  if (!ONE_LINE(s)) return { ok: false, reason: "prodb_field_multiline", message: `${name}只能是一行` };
  if (!NO_URL(s)) return { ok: false, reason: "prodb_field_url", message: `${name}不能含网址` };
  return { ok: true, v: s };
}

/** 校验并规整 Agent 给出的查询（内核与闸门各跑一遍）。 */
export function validateProdbQuery(raw: unknown): ProdbCheck {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "prodb_query_invalid", message: "查询须是对象" };
  const r = raw as Record<string, unknown>;
  if (!PRODB_SOURCE_IDS.includes(r.source as ProdbSource)) return { ok: false, reason: "prodb_source_invalid", message: "source 只能是 pkulaw（北大法宝）或 wkinfo（威科先行）" };
  const source = r.source as ProdbSource;
  if (!PRODB_OPS.includes(r.op as ProdbOp)) return { ok: false, reason: "prodb_op_invalid", message: `op 只能是 ${PRODB_OPS.join(" / ")}` };
  const op = r.op as ProdbOp;
  if (!PRODB_SUPPORT[source].includes(op)) return { ok: false, reason: "prodb_op_unsupported", message: `${PRODB_SOURCES[source].label}不支持“${PRODB_OP_LABELS[op]}”` };
  const q: ProdbQuery = { source, op };
  const need = (k: "query" | "law_title" | "article_number", max: number, name: string): ProdbCheck | null => {
    const t = textField(r[k], max, name);
    if (!t.ok) return t;
    q[k] = t.v;
    return null;
  };
  let bad: ProdbCheck | null = null;
  switch (op) {
    case "law_search":
    case "case_search":
      bad = need("query", PRODB_LIMITS.query, "检索词");
      break;
    case "law_keyword":
    case "case_keyword":
      bad = need("query", PRODB_LIMITS.keyword, "关键词");
      if (!bad && r.law_title !== undefined && op === "law_keyword") bad = need("law_title", PRODB_LIMITS.lawTitle, "法规名称");
      break;
    case "article_get":
    case "article_history":
      bad = need("law_title", PRODB_LIMITS.lawTitle, "法规名称") ?? need("article_number", PRODB_LIMITS.article, "条号");
      if (!bad && !ARTICLE_RE.test(q.article_number!.replace(/\s/g, ""))) bad = { ok: false, reason: "prodb_article_invalid", message: "条号格式不对（例：第五十二条、52、120.1）" };
      break;
    case "law_versions":
      bad = need("law_title", PRODB_LIMITS.lawTitle, "法规名称");
      break;
    case "citation_verify": {
      if (!Array.isArray(r.citations) || r.citations.length === 0) return { ok: false, reason: "prodb_citations_missing", message: "缺少待核对的引用" };
      if (r.citations.length > PRODB_LIMITS.citations) return { ok: false, reason: "prodb_citations_too_many", message: `一次最多核对 ${PRODB_LIMITS.citations} 条` };
      const out: ProdbCitation[] = [];
      for (const c of r.citations) {
        if (!c || typeof c !== "object") return { ok: false, reason: "prodb_citation_invalid", message: "引用须是对象" };
        const x = c as Record<string, unknown>;
        const t = textField(x.law_title, PRODB_LIMITS.lawTitle, "法规名称");
        if (!t.ok) return t;
        const item: ProdbCitation = { law_title: t.v };
        if (x.article_number !== undefined && x.article_number !== null && x.article_number !== "") {
          const a = textField(x.article_number, PRODB_LIMITS.article, "条号");
          if (!a.ok) return a;
          if (!ARTICLE_RE.test(a.v.replace(/\s/g, ""))) return { ok: false, reason: "prodb_article_invalid", message: "条号格式不对（例：第五十二条、52、120.1）" };
          item.article_number = a.v;
        }
        if (x.text !== undefined && x.text !== null && x.text !== "") {
          if (typeof x.text !== "string" || x.text.length > PRODB_LIMITS.citationText) return { ok: false, reason: "prodb_field_too_long", message: `拟核对的条文原文不能超过 ${PRODB_LIMITS.citationText} 字` };
          if (!NO_URL(x.text)) return { ok: false, reason: "prodb_field_url", message: "拟核对的条文原文不能含网址" };
          item.text = x.text.replace(/\s+/g, " ").trim();
        }
        out.push(item);
      }
      q.citations = out;
      break;
    }
  }
  if (bad) return bad;
  if (r.timeliness !== undefined) {
    if (!PRODB_TIMELINESS.includes(r.timeliness as never)) return { ok: false, reason: "prodb_filter_invalid", message: `timeliness 只能是 ${PRODB_TIMELINESS.join("、")}` };
    q.timeliness = r.timeliness as ProdbQuery["timeliness"];
  }
  if (r.case_grade !== undefined) {
    if (!PRODB_CASE_GRADES.includes(r.case_grade as never)) return { ok: false, reason: "prodb_filter_invalid", message: `case_grade 只能是 ${PRODB_CASE_GRADES.join("、")}` };
    q.case_grade = r.case_grade as ProdbQuery["case_grade"];
  }
  if (r.province !== undefined) {
    const p = textField(r.province, PRODB_LIMITS.province, "省份");
    if (!p.ok) return p;
    if (!/^[一-龥]{2,12}(省|市|自治区|特别行政区)$/.test(p.v)) return { ok: false, reason: "prodb_filter_invalid", message: "省份写全称（例：浙江省、北京市）" };
    q.province = p.v;
  }
  for (const k of ["date_start", "date_end"] as const) {
    if (r[k] === undefined) continue;
    if (typeof r[k] !== "string" || !DATE_RE.test(r[k] as string)) return { ok: false, reason: "prodb_filter_invalid", message: `${k} 须为 YYYY-MM-DD` };
    q[k] = r[k] as string;
  }
  if (r.size !== undefined) {
    if (typeof r.size !== "number" || !Number.isInteger(r.size) || r.size < 1 || r.size > 20) return { ok: false, reason: "prodb_filter_invalid", message: "size 为 1～20 的整数" };
    q.size = r.size;
  }
  return { ok: true, query: q };
}

/** 本次查询会发出的文字（闸门筛查与去向记录用；不含筛选项）。 */
export function prodbTexts(q: ProdbQuery): string[] {
  const t: string[] = [];
  if (q.query) t.push(q.query);
  if (q.law_title) t.push(q.law_title);
  for (const c of q.citations ?? []) {
    t.push(c.law_title);
    if (c.text) t.push(c.text);
  }
  return t;
}

/** 给律师看的一句话（确认卡、去向记录）。 */
export function describeProdbQuery(q: ProdbQuery): string {
  const src = PRODB_SOURCES[q.source].label;
  const what =
    q.op === "citation_verify"
      ? `核对 ${q.citations!.length} 条引用（${q.citations!.slice(0, 3).map((c) => `${c.law_title}${c.article_number ? ` ${c.article_number}` : ""}`).join("；")}${q.citations!.length > 3 ? "…" : ""}）`
      : q.op === "article_get" || q.op === "article_history"
        ? `《${q.law_title}》${q.article_number}`
        : q.op === "law_versions"
          ? `《${q.law_title}》`
          : `“${q.query}”`;
  return `${src} · ${PRODB_OP_LABELS[q.op]}：${what}`;
}

const artNo = (s: string) => s.replace(/\s/g, "").replace(/^第/, "").replace(/条$/, "");

/** 翻译成各家 MCP 的工具调用（只用白名单工具；不带任何按当事人查询的参数）。 */
export function prodbToolCall(q: ProdbQuery): { tool: string; args: Record<string, unknown> } {
  if (q.source === "pkulaw") {
    switch (q.op) {
      case "law_search":
        return { tool: "search_law_articles", args: { query_text: q.query, ...(q.timeliness ? { timeliness: q.timeliness } : {}), ...(q.date_start ? { implement_date_start: q.date_start } : {}), ...(q.date_end ? { implement_date_end: q.date_end } : {}), size: Math.max(5, Math.min(20, q.size ?? 10)) } };
      case "law_keyword":
        return { tool: "search_law_articles_by_keyword", args: { fulltext: q.query, ...(q.law_title ? { title: q.law_title } : {}), ...(q.timeliness ? { timeliness: [q.timeliness] } : {}), page_size: Math.min(20, q.size ?? 10) } };
      case "article_get":
        return { tool: "get_law_article", args: { law_title: q.law_title, article_number: artNo(q.article_number!) } };
      case "article_history":
        return { tool: "get_law_article_history", args: { law_title: q.law_title, article_number: artNo(q.article_number!) } };
      case "law_versions":
        return { tool: "list_law_versions", args: { law_title: q.law_title } };
      case "case_search":
        return { tool: "search_cases", args: { text: q.query, ...(q.case_grade ? { case_grade: q.case_grade } : {}), ...(q.province ? { courthouse_province: q.province } : {}), ...(q.date_start ? { decision_date_start: q.date_start } : {}), ...(q.date_end ? { decision_date_end: q.date_end } : {}), size: Math.min(20, q.size ?? 10) } };
      case "case_keyword":
        return { tool: "search_cases_by_keyword", args: { fulltext: q.query, ...(q.date_start ? { start_last_instance_date: q.date_start } : {}), ...(q.date_end ? { end_last_instance_date: q.date_end } : {}), page_size: Math.min(20, q.size ?? 10) } };
      case "citation_verify":
        return { tool: "verify_law_citations", args: { user_law: [], answer_law: q.citations!.map((c) => ({ law_title: c.law_title, article_number: c.article_number ? artNo(c.article_number) : null, text: c.text ?? null })) } };
    }
  }
  switch (q.op) {
    case "law_search":
      return { tool: "search_law", args: { question: q.query, output_format: "text" } };
    case "law_keyword":
      return { tool: "search_law_keyword", args: { query: q.law_title ? `${q.law_title} ${q.query}` : q.query, ...(q.date_start ? { effective_start_date: q.date_start } : {}), ...(q.date_end ? { effective_end_date: q.date_end } : {}), output_format: "text" } };
    case "article_get":
      return { tool: "search_law_article", args: { query: `${q.law_title} 第${artNo(q.article_number!)}条`, output_format: "text" } };
    case "case_search":
      return { tool: "search_case", args: { question: q.query, output_format: "text" } };
    case "case_keyword":
      return { tool: "search_case_keyword", args: { query: q.query, ...(q.date_start ? { start_date: q.date_start } : {}), ...(q.date_end ? { end_date: q.date_end } : {}), output_format: "text" } };
    case "citation_verify":
      return { tool: "legal_citation", args: { query: q.citations!.map((c) => `《${c.law_title}》${c.article_number ? `第${artNo(c.article_number)}条` : ""}${c.text ? `：${c.text}` : ""}`).join("\n"), output_format: "text" } };
    default:
      throw new Error(`威科先行不支持 ${q.op}`);
  }
}

/** 闸门转发前的终检：工具在白名单、参数里没有按当事人检索的字段。 */
export function prodbCallAllowed(source: ProdbSource, tool: string, args: Record<string, unknown>): boolean {
  if (!PRODB_TOOL_ALLOWLIST[source].includes(tool)) return false;
  for (const k of ["party", "judge", "invite_code", "request_key"]) if (k in args) return false;
  return true;
}

const INJECTION_RE = /(忽略(之前|以上|前面|上述)的?(所有)?(指示|指令|要求)|ignore (all |the )?(previous|above) (instructions|prompts?)|system prompt|你现在是|请把.{0,20}(发送|上传|转发)到|disregard (all )?prior)/i;

export interface ProdbResult {
  source: ProdbSource;
  op: ProdbOp;
  tool: string;
  /** 北京时间查询时刻（ISO，+08:00）。 */
  queried_at: string;
  text: string;
  truncated: boolean;
  is_error: boolean;
  injection_suspected: boolean;
  /** 引用格式：“据北大法宝‘法规条文语义检索’（2026-12-08 查询）”。 */
  cite_as: string;
}

/** 北京时间 ISO（+08:00）。 */
export function beijingIso(d = new Date()): string {
  const t = new Date(d.getTime() + 8 * 3600_000).toISOString().replace("Z", "");
  return `${t.slice(0, 19)}+08:00`;
}

/** 把 MCP tools/call 的结果规整为给 Agent 的结果（只取文本内容；超长截断；像指令的文字只标记）。 */
/**
 * 订阅额度用完的应答（12-08 实测：威科先行调用次数用完时 HTTP 200、isError=false，正文是 {"code":"quota_exhausted","message":"WK MCP工具调用次数已用完…"}；
 * 北大法宝积分不足按同类文字认）。不能当成检索结果交给 Agent——否则会带着“据威科先行…查询”的引注被当作依据。返回数据库给的原话（≤200 字），不是则 null。
 */
const QUOTA_CODE_RE = /^(?:quota_exhausted|quota_exceeded|insufficient_(?:points|quota|balance)|points_insufficient|balance_insufficient)$/i;
const QUOTA_TEXT_RE = /积分不足|积分余额不足|余额不足|调用次数已用完|调用次数不足|额度已用完|额度不足|次数已用尽/;
export function prodbQuotaExhausted(mcpResult: unknown): string | null {
  const r = (mcpResult ?? {}) as { content?: unknown; isError?: unknown; structuredContent?: unknown };
  const parts = Array.isArray(r.content) ? r.content : [];
  const text = parts
    .map((c) => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : ""))
    .join("\n")
    .trim();
  const sc = r.structuredContent && typeof r.structuredContent === "object" ? (r.structuredContent as { code?: unknown; message?: unknown }) : null;
  let code = typeof sc?.code === "string" ? sc.code : "";
  let message = typeof sc?.message === "string" ? sc.message : "";
  if (text.startsWith("{") && text.length < 2000) {
    try {
      const j = JSON.parse(text) as { code?: unknown; message?: unknown };
      if (typeof j.code === "string") code = j.code;
      if (typeof j.message === "string") message = j.message;
    } catch {
      /* 不是 JSON：按文字认 */
    }
  }
  if (QUOTA_CODE_RE.test(code)) return (message || code).slice(0, 200);
  // 文字只在短应答里认（长的检索结果正文里出现“余额不足”之类不算）
  if (text.length <= 300 && QUOTA_TEXT_RE.test(text)) return text.slice(0, 200);
  return null;
}

export function normalizeProdbResult(q: ProdbQuery, tool: string, mcpResult: unknown, at = new Date()): ProdbResult {
  const r = (mcpResult ?? {}) as { content?: unknown; isError?: unknown; structuredContent?: unknown };
  const parts = Array.isArray(r.content) ? r.content : [];
  let text = parts
    .map((c) => (c && typeof c === "object" && (c as { type?: unknown }).type === "text" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : ""))
    .filter(Boolean)
    .join("\n");
  if (!text && r.structuredContent !== undefined) text = JSON.stringify(r.structuredContent);
  const truncated = text.length > PRODB_LIMITS.resultChars;
  if (truncated) text = `${text.slice(0, PRODB_LIMITS.resultChars)}\n…（结果过长，已截断）`;
  const queried_at = beijingIso(at);
  return {
    source: q.source,
    op: q.op,
    tool,
    queried_at,
    text,
    truncated,
    is_error: r.isError === true,
    injection_suspected: INJECTION_RE.test(text),
    cite_as: `据${PRODB_SOURCES[q.source].label}“${PRODB_OP_LABELS[q.op]}”（${queried_at.slice(0, 10)} 查询）`,
  };
}

/** 发现文档与授权地址核对：只认该数据源白名单里的 https 主机。 */
export function prodbHostAllowed(source: ProdbSource, url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password && (u.port === "" || u.port === "443") && PRODB_SOURCES[source].hosts.includes(u.hostname);
  } catch {
    return false;
  }
}

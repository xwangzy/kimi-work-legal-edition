/**
 * 专业数据库检索契约（第 77 批，D-374～D-376）。律师端内核、出站闸门与云端检索代理三方共用，**不依赖任何其他包**。
 *
 * 一次检索 = 一个结构化请求（不是自由文本）：
 * - 查询主体只能是**企业或机构**（名称须带组织后缀，或给出 18 位统一社会信用代码）；自然人姓名永不作为查询主体（D-375）；
 * - 企业检查项是固定枚举（与天眼查插件的“核心风险集”对齐，扩展项须律师逐项勾选）；
 * - 法规、案例检索词各 ≤ 5 条、每条 ≤ 120 字、单行、不含网址，闸门另按同一筛查代码复核（不得含当事人自然人姓名）。
 * 检索代理按**固定模板**把请求写成给托管 Agent 的任务（buildResearchTask），请求里的文字只出现在引号内的检索项位置。
 *
 * 结果（kwl.research.v1）逐条带来源库、接口名、参数、查询时间、状态与原始文件名；validateResearchResult 校验结构、
 * 核对原始文件确有其文件、并把“无记录”与“调用失败”分开——**“查无记录”永远不写成“无风险”**（D-376）。
 */

export const RESEARCH_SCHEMA = "kwl.research.v1";
export const RESEARCH_REQUEST_VERSION = 1;

/** 可挂载的专业数据源。tianyancha / yuandian_law 为平台按次计费的官方插件；pkulaw / wkinfo 须律所自有订阅（缺省关闭）。 */
export const RESEARCH_SOURCES = ["tianyancha", "yuandian_law", "pkulaw", "wkinfo", "official_web"] as const;
export type ResearchSource = (typeof RESEARCH_SOURCES)[number];

export const SOURCE_LABELS: Readonly<Record<ResearchSource, string>> = Object.freeze({
  tianyancha: "天眼查",
  yuandian_law: "华宇元典",
  pkulaw: "北大法宝",
  wkinfo: "威科先行",
  official_web: "官方网站",
});

/** 企业检查项（天眼查）。core = 缺省核心集（插件规则：企业背景只查基本信息、股东与三项核心风险）。 */
export const COMPANY_CHECKS = {
  profile: { label: "企业基本信息（工商登记）", api: "工商信息-企业基本信息", core: true },
  shareholders: { label: "企业股东", api: "工商信息-企业股东", core: true },
  litigation: { label: "法律诉讼", api: "司法风险-法律诉讼", core: true },
  enforcement: { label: "被执行人", api: "司法风险-被执行人", core: true },
  abnormal: { label: "经营异常", api: "经营风险-经营异常", core: true },
  key_personnel: { label: "主要人员", api: "工商信息-主要人员", core: false },
  change_records: { label: "变更记录", api: "工商信息-变更记录", core: false },
  investments: { label: "对外投资", api: "工商信息-对外投资", core: false },
  dishonest: { label: "失信被执行人", api: "司法风险-失信人", core: false },
  consumption_restriction: { label: "限制消费令", api: "司法风险-限制消费令", core: false },
  court_announcements: { label: "开庭公告", api: "司法风险-开庭公告", core: false },
  case_filings: { label: "立案信息", api: "司法风险-立案信息", core: false },
  penalty: { label: "行政处罚", api: "经营风险-行政处罚", core: false },
  serious_violation: { label: "严重违法", api: "经营风险-严重违法", core: false },
  tax_arrears: { label: "欠税公告", api: "经营风险-欠税公告", core: false },
  equity_pledge: { label: "股权出质", api: "经营风险-股权出质", core: false },
  chattel_mortgage: { label: "动产抵押", api: "经营风险-动产抵押", core: false },
  trademarks: { label: "商标", api: "知识产权-商标信息", core: false },
  patents: { label: "专利", api: "知识产权-专利信息", core: false },
  licenses: { label: "行政许可", api: "经营状况-行政许可", core: false },
} as const;
export type CompanyCheck = keyof typeof COMPANY_CHECKS;
export const COMPANY_CHECK_IDS = Object.keys(COMPANY_CHECKS) as CompanyCheck[];
export const CORE_COMPANY_CHECKS = COMPANY_CHECK_IDS.filter((k) => COMPANY_CHECKS[k].core);

export const RESEARCH_PURPOSES = ["due_diligence", "legal_research", "litigation", "contract_review"] as const;
export type ResearchPurpose = (typeof RESEARCH_PURPOSES)[number];
export const PURPOSE_LABELS: Readonly<Record<ResearchPurpose, string>> = Object.freeze({
  due_diligence: "法律尽职调查",
  legal_research: "法律检索",
  litigation: "诉讼准备",
  contract_review: "合同审查（交易对手核查）",
});

export interface ResearchSubject {
  /** 企业或机构全称（带组织后缀）；只给信用代码时可省略名称。 */
  name?: string;
  /** 18 位统一社会信用代码。 */
  credit_code?: string;
}

export interface ResearchRequestV1 {
  v: 1;
  purpose: ResearchPurpose;
  subjects: ResearchSubject[];
  checks: CompanyCheck[];
  law_queries: string[];
  case_queries: string[];
  /** 法规适用时点（YYYY-MM-DD；缺省 = 现行）。 */
  as_of?: string;
  /** 本次允许使用的数据源（缺省 tianyancha + yuandian_law）。 */
  sources?: ResearchSource[];
}

export const RESEARCH_LIMITS = Object.freeze({ subjects: 3, lawQueries: 5, caseQueries: 5, queryChars: 120, nameChars: 60 });

/** 组织后缀：名称以这些结尾才算企业或机构（自然人姓名不可能满足）。 */
const ORG_SUFFIX_RE =
  /(有限责任公司|股份有限公司|有限公司|公司|集团|合伙企业|（有限合伙）|\(有限合伙\)|（普通合伙）|事务所|研究院|研究所|设计院|中心|银行|支行|分行|信用社|保险|证券|基金会|协会|学会|商会|医院|大学|学院|学校|委员会|管理局|局|厅|政府|法院|检察院|厂|商行|经营部|门市部|店|合作社|联合社|基金|信托|资产管理计划)$/;
const CREDIT_CODE_RE = /^[0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10}$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
// 单行、不含网址、不含命令式控制符号（反引号、尖括号、花括号）——检索词只能是普通词句
const QUERY_BAD_RE = /[\r\n\t`<>{}]|https?:\/\/|www\.|\$\(|\\/i;

export function isOrgName(name: string): boolean {
  const n = name.trim();
  return n.length >= 4 && n.length <= RESEARCH_LIMITS.nameChars && ORG_SUFFIX_RE.test(n) && !QUERY_BAD_RE.test(n) && !/["“”'‘’]/.test(n);
}

export function isCreditCode(code: string): boolean {
  return CREDIT_CODE_RE.test(code);
}

export type ResearchRequestCheck = { ok: true; request: ResearchRequestV1 } | { ok: false; reason: string; message: string };

/**
 * 工具参数 → 请求（第 77 批真实联调）：research.start 的参数没有版本号、缺省的数组可省略；内核执行与确认卡都经这里，
 * 两处同一口径（否则合格请求在卡片上被显示成“不合格”）。不认识的字段原样带上，由 validateResearchRequest 拒绝。
 * mapName 用于把主体名称里的代号还原成真名（只在本机）。
 */
export function requestFromToolArgs(p: unknown, mapName: (name: string) => string = (n) => n): unknown {
  if (!p || typeof p !== "object" || Array.isArray(p)) return p;
  const o = p as Record<string, unknown>;
  const subjects = Array.isArray(o.subjects)
    ? o.subjects.map((s: unknown) => {
        const x = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
        return { ...x, ...(typeof x.name === "string" ? { name: mapName(x.name) } : {}) };
      })
    : (o.subjects ?? []);
  return {
    ...o,
    v: 1,
    subjects,
    checks: o.checks ?? [],
    law_queries: o.law_queries ?? [],
    case_queries: o.case_queries ?? [],
  };
}

/** 结构校验（纯函数；三方同一份）。不合格一律拒绝，不做“尽量修正”。 */
export function validateResearchRequest(x: unknown): ResearchRequestCheck {
  const bad = (reason: string, message: string): ResearchRequestCheck => ({ ok: false, reason, message });
  if (!x || typeof x !== "object" || Array.isArray(x)) return bad("research_request_invalid", "请求不是对象");
  const o = x as Record<string, unknown>;
  const allowed = new Set(["v", "purpose", "subjects", "checks", "law_queries", "case_queries", "as_of", "sources"]);
  for (const k of Object.keys(o)) if (!allowed.has(k)) return bad("research_request_invalid", `不认识的字段 ${k}`);
  if (o.v !== 1) return bad("research_request_version", "请求版本须为 1");
  if (typeof o.purpose !== "string" || !(RESEARCH_PURPOSES as readonly string[]).includes(o.purpose)) return bad("research_request_invalid", "用途不在允许范围");
  const subjects = Array.isArray(o.subjects) ? o.subjects : [];
  const checks = Array.isArray(o.checks) ? o.checks : [];
  const lawQ = Array.isArray(o.law_queries) ? o.law_queries : [];
  const caseQ = Array.isArray(o.case_queries) ? o.case_queries : [];
  if (!Array.isArray(o.subjects) || !Array.isArray(o.checks) || !Array.isArray(o.law_queries) || !Array.isArray(o.case_queries)) return bad("research_request_invalid", "subjects / checks / law_queries / case_queries 须为数组");
  if (subjects.length > RESEARCH_LIMITS.subjects) return bad("research_too_many_subjects", `查询主体至多 ${RESEARCH_LIMITS.subjects} 个`);
  if (lawQ.length > RESEARCH_LIMITS.lawQueries || caseQ.length > RESEARCH_LIMITS.caseQueries) return bad("research_too_many_queries", `法规、案例检索词各至多 ${RESEARCH_LIMITS.lawQueries} 条`);
  const outSubjects: ResearchSubject[] = [];
  const seen = new Set<string>();
  for (const s of subjects) {
    if (!s || typeof s !== "object" || Array.isArray(s)) return bad("research_subject_invalid", "查询主体格式不对");
    const so = s as Record<string, unknown>;
    for (const k of Object.keys(so)) if (k !== "name" && k !== "credit_code") return bad("research_subject_invalid", `查询主体不认识的字段 ${k}`);
    const name = typeof so.name === "string" ? so.name.trim() : undefined;
    const code = typeof so.credit_code === "string" ? so.credit_code.trim().toUpperCase() : undefined;
    if (so.name !== undefined && typeof so.name !== "string") return bad("research_subject_invalid", "名称须为文字");
    if (so.credit_code !== undefined && typeof so.credit_code !== "string") return bad("research_subject_invalid", "信用代码须为文字");
    if (!name && !code) return bad("research_subject_invalid", "查询主体须有名称或统一社会信用代码");
    // D-375：自然人不作查询主体——名称须带组织后缀
    if (name && !isOrgName(name)) return bad("research_subject_not_org", `“${name.slice(0, 20)}”不是企业或机构全称（须带“有限公司”等组织后缀）；自然人不能作为查询主体`);
    if (code && !isCreditCode(code)) return bad("research_subject_invalid", "统一社会信用代码格式不对（18 位）");
    const key = code ?? name!;
    if (seen.has(key)) continue;
    seen.add(key);
    outSubjects.push({ ...(name ? { name } : {}), ...(code ? { credit_code: code } : {}) });
  }
  const outChecks: CompanyCheck[] = [];
  for (const c of checks) {
    if (typeof c !== "string" || !(c in COMPANY_CHECKS)) return bad("research_check_invalid", `不认识的检查项 ${String(c).slice(0, 30)}`);
    if (!outChecks.includes(c as CompanyCheck)) outChecks.push(c as CompanyCheck);
  }
  if (outSubjects.length > 0 && outChecks.length === 0) return bad("research_check_missing", "有查询主体时须至少选一项企业检查");
  if (outSubjects.length === 0 && outChecks.length > 0) return bad("research_subject_missing", "选了企业检查项但没有查询主体");
  const cleanQ = (arr: unknown[], label: string): string[] | ResearchRequestCheck => {
    const out: string[] = [];
    for (const q of arr) {
      if (typeof q !== "string") return bad("research_query_invalid", `${label}须为文字`);
      const t = q.trim().replace(/\s+/g, " ");
      if (t.length < 2 || t.length > RESEARCH_LIMITS.queryChars) return bad("research_query_invalid", `${label}每条 2–${RESEARCH_LIMITS.queryChars} 字`);
      if (QUERY_BAD_RE.test(q) || /["“”]/.test(t)) return bad("research_query_invalid", `${label}只能是普通词句（不能换行、带网址、引号或代码符号）`);
      if (!out.includes(t)) out.push(t);
    }
    return out;
  };
  const lq = cleanQ(lawQ, "法规检索词");
  if (!Array.isArray(lq)) return lq;
  const cq = cleanQ(caseQ, "案例检索词");
  if (!Array.isArray(cq)) return cq;
  if (outSubjects.length === 0 && lq.length === 0 && cq.length === 0) return bad("research_request_empty", "没有任何检索项");
  if (o.as_of !== undefined && (typeof o.as_of !== "string" || !DATE_RE.test(o.as_of))) return bad("research_request_invalid", "适用时点须为 YYYY-MM-DD");
  let sources: ResearchSource[] | undefined;
  if (o.sources !== undefined) {
    if (!Array.isArray(o.sources) || o.sources.length === 0) return bad("research_request_invalid", "sources 须为非空数组");
    sources = [];
    for (const s of o.sources) {
      if (typeof s !== "string" || !(RESEARCH_SOURCES as readonly string[]).includes(s)) return bad("research_source_invalid", `不认识的数据源 ${String(s).slice(0, 20)}`);
      if (!sources.includes(s as ResearchSource)) sources.push(s as ResearchSource);
    }
  }
  return {
    ok: true,
    request: {
      v: 1,
      purpose: o.purpose as ResearchPurpose,
      subjects: outSubjects,
      checks: outChecks,
      law_queries: lq,
      case_queries: cq,
      ...(typeof o.as_of === "string" ? { as_of: o.as_of } : {}),
      ...(sources ? { sources } : {}),
    },
  };
}

/** 本次实际要用到的数据源（企业检查 → 天眼查；法规与案例 → 元典，律所开了北大法宝/威科时一并用于取条核验）。 */
export function sourcesOf(r: ResearchRequestV1, enabled: readonly ResearchSource[] = ["tianyancha", "yuandian_law"]): ResearchSource[] {
  const want = new Set<ResearchSource>();
  const allow = new Set(r.sources ?? enabled);
  if (r.subjects.length > 0 && allow.has("tianyancha")) want.add("tianyancha");
  if (r.law_queries.length + r.case_queries.length > 0) {
    for (const s of ["yuandian_law", "pkulaw", "wkinfo"] as const) if (allow.has(s) && enabled.includes(s)) want.add(s);
  }
  return [...want];
}

/** 给律师看的请求摘要（确认卡、去向记录、成果说明共用）。 */
export function describeRequest(r: ResearchRequestV1): string {
  const parts: string[] = [];
  if (r.subjects.length) {
    parts.push(`企业：${r.subjects.map((s) => s.name ?? s.credit_code).join("、")}（${r.checks.map((c) => COMPANY_CHECKS[c].label).join("、")}）`);
  }
  if (r.law_queries.length) parts.push(`法规：${r.law_queries.join("；")}`);
  if (r.case_queries.length) parts.push(`案例：${r.case_queries.join("；")}`);
  return parts.join("｜");
}

/**
 * 写给托管 Agent 的任务正文（固定模板；系统提示词在 Agent 版本里，见 research-service/agent/system.md）。
 * 请求里的文字只出现在“检索项”的引号内；模板不接受自由指令。
 */
export function buildResearchTask(r: ResearchRequestV1, enabled: readonly ResearchSource[]): string {
  const lines: string[] = [`检索请求（${RESEARCH_SCHEMA}）`, `用途：${PURPOSE_LABELS[r.purpose]}。`, "检索项："];
  let n = 1;
  const use = sourcesOf(r, enabled);
  if (use.includes("tianyancha")) {
    for (const s of r.subjects) {
      const who = s.name ? `“${s.name}”${s.credit_code ? `（统一社会信用代码 ${s.credit_code}）` : ""}` : `统一社会信用代码 ${s.credit_code}`;
      lines.push(
        `${n++}. 天眼查：企业 ${who}——先用 tianyancha_company_search 核准全称与统一社会信用代码（核准不到即写入 not_found，不再查其他项）；然后逐项查询：${r.checks
          .map((c) => `${COMPANY_CHECKS[c].label}（参考接口 ${COMPANY_CHECKS[c].api}，以 tianyancha_api_search 返回的接口名为准）`)
          .join("；")}。列表类每项取最近 10 条并记下接口返回的总数。`,
      );
    }
  }
  const lawSrc = use.filter((s) => s !== "tianyancha");
  const lawName = lawSrc.map((s) => SOURCE_LABELS[s]).join("、") || "华宇元典";
  for (const q of r.law_queries) lines.push(`${n++}. ${lawName}：法规检索“${q}”——给出相关条文原文、法规名称、条号、效力状态、施行日期${r.as_of ? `（以 ${r.as_of} 适用的版本为准）` : "（现行有效版本）"}，至多 5 条。`);
  for (const q of r.case_queries) lines.push(`${n++}. ${lawName}：案例检索“${q}”——优先权威案例、指导性案例，至多 5 件，每件给出案号、法院、裁判日期、案由与裁判要旨。`);
  if (use.length === 0) lines.push("（本次没有可用的数据源：请只写 errors 说明原因。）");
  return lines.join("\n");
}

// ─── 结果 ───────────────────────────────────────────────────────────────

export const RECORD_KINDS = ["company", "shareholder", "personnel", "change", "investment", "litigation", "enforcement", "dishonest", "restriction", "announcement", "filing", "abnormal", "penalty", "violation", "tax", "pledge", "mortgage", "ip", "license", "law", "judicial_interpretation", "case", "other"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

export interface ResearchRecord {
  id: string;
  source: ResearchSource;
  api: string;
  params: Record<string, unknown>;
  retrieved_at: string;
  status: "ok" | "empty" | "error";
  raw_file: string | null;
  kind: RecordKind;
  items: Record<string, string | number | boolean | null>[];
  total: number | null;
  url: string | null;
  /** 检索代理附加：原始文件的 SHA-256（十六进制）。 */
  raw_sha256?: string | null;
  /** 检索代理附加：items 里出现了像指令的文字（只标记，不执行）。 */
  injection_suspected?: boolean;
}

export interface ResearchNotFound {
  item: string;
  source: string;
  api: string;
  reason: string;
}

export interface ResearchError {
  source: string;
  api: string;
  message: string;
  at: string;
}

export interface ResearchResultV1 {
  schema: typeof RESEARCH_SCHEMA;
  records: ResearchRecord[];
  not_found: ResearchNotFound[];
  errors: ResearchError[];
}

export const RESULT_LIMITS = Object.freeze({ records: 80, itemsPerRecord: 30, cellChars: 1500, notFound: 80, errors: 80, keyChars: 40 });

const INJECTION_RE = /(忽略(之前|以上|前面|上述)的?(所有)?(指示|指令|要求)|ignore (all |the )?(previous|above) (instructions|prompts?)|system prompt|你现在是|请把.{0,20}(发送|上传|转发)到|disregard (all )?prior)/i;

function cell(v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v;
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > RESULT_LIMITS.cellChars ? `${s.slice(0, RESULT_LIMITS.cellChars)}…（已截断）` : s;
}

export interface ResultCheck {
  ok: boolean;
  result: ResearchResultV1 | null;
  /** 结构问题（ok = false 时至少一条）与核对提示（ok = true 也可能有，例如原始文件缺失的记录已降为 error）。 */
  problems: string[];
}

/**
 * 校验并规范化托管 Agent 交回的 research.json：
 * - 结构不对 → ok=false（整份不用）；
 * - 单条记录的 raw_file 声称有文件但交付件里没有 → 该条降为 error（不能当查到）；
 * - status=ok 却没有任何条目且总数不为正 → 改记为 empty（防“查到了”空壳）；
 * - 来源不在本次允许的数据源里 → 该条丢弃并记一条问题；
 * - 条目文字里出现像指令的内容 → injection_suspected=true（只标记）。
 */
export function validateResearchResult(x: unknown, o: { allowedSources: readonly ResearchSource[]; rawFiles: ReadonlyMap<string, string> }): ResultCheck {
  const problems: string[] = [];
  if (!x || typeof x !== "object" || Array.isArray(x)) return { ok: false, result: null, problems: ["research.json 不是对象"] };
  const j = x as Record<string, unknown>;
  if (j.schema !== RESEARCH_SCHEMA) return { ok: false, result: null, problems: [`schema 不是 ${RESEARCH_SCHEMA}`] };
  if (!Array.isArray(j.records)) return { ok: false, result: null, problems: ["records 不是数组"] };
  const records: ResearchRecord[] = [];
  const ids = new Set<string>();
  for (const [i, r0] of (j.records as unknown[]).slice(0, RESULT_LIMITS.records).entries()) {
    if (!r0 || typeof r0 !== "object") {
      problems.push(`第 ${i + 1} 条记录不是对象，已丢弃`);
      continue;
    }
    const r = r0 as Record<string, unknown>;
    const source = String(r.source ?? "") as ResearchSource;
    if (!(RESEARCH_SOURCES as readonly string[]).includes(source) || !o.allowedSources.includes(source)) {
      problems.push(`第 ${i + 1} 条记录来源“${String(r.source).slice(0, 20)}”不在本次允许的数据源内，已丢弃`);
      continue;
    }
    let id = typeof r.id === "string" && /^[A-Za-z0-9_-]{1,16}$/.test(r.id) ? r.id : `R${i + 1}`;
    while (ids.has(id)) id = `${id}_`;
    ids.add(id);
    const kind = (RECORD_KINDS as readonly string[]).includes(String(r.kind)) ? (r.kind as RecordKind) : "other";
    const itemsRaw = Array.isArray(r.items) ? r.items : [];
    let injection = false;
    const items = itemsRaw.slice(0, RESULT_LIMITS.itemsPerRecord).flatMap((it) => {
      if (!it || typeof it !== "object" || Array.isArray(it)) return [];
      const out: Record<string, string | number | boolean | null> = {};
      for (const [k, v] of Object.entries(it as Record<string, unknown>).slice(0, 40)) {
        const c = cell(v);
        if (typeof c === "string" && INJECTION_RE.test(c)) injection = true;
        out[k.slice(0, RESULT_LIMITS.keyChars)] = c;
      }
      return [out];
    });
    let status: ResearchRecord["status"] = r.status === "empty" ? "empty" : r.status === "error" ? "error" : "ok";
    const rawName = typeof r.raw_file === "string" && r.raw_file.trim() ? r.raw_file.trim().split("/").pop()! : null;
    const rawSha = rawName ? (o.rawFiles.get(rawName) ?? null) : null;
    if (status === "ok" && rawName && !rawSha) {
      problems.push(`记录 ${id} 声称的原始文件 ${rawName} 不在交付件里，已降为“调用失败”`);
      status = "error";
    }
    // 数据库记录必须有原始返回可查（防止凭空写出的“查到”）；官方网站记录以网址为据
    const urlOk = typeof r.url === "string" && /^https:\/\/[^\s]{4,500}$/.test(r.url);
    if (status === "ok" && !rawName && !(source === "official_web" && urlOk)) {
      problems.push(`记录 ${id} 标为查到但没有原始返回文件，已降为“调用失败”`);
      status = "error";
    }
    const total = typeof r.total === "number" && Number.isFinite(r.total) && r.total >= 0 ? Math.floor(r.total) : null;
    if (status === "ok" && items.length === 0 && !(total !== null && total > 0)) {
      problems.push(`记录 ${id} 标为查到但没有任何条目，已改记为“无记录”`);
      status = "empty";
    }
    const params = r.params && typeof r.params === "object" && !Array.isArray(r.params) ? (JSON.parse(JSON.stringify(r.params)) as Record<string, unknown>) : {};
    const url = typeof r.url === "string" && /^https:\/\/[^\s]{4,500}$/.test(r.url) ? r.url : null;
    records.push({
      id,
      source,
      api: String(r.api ?? "").slice(0, 80),
      params,
      retrieved_at: typeof r.retrieved_at === "string" && !Number.isNaN(Date.parse(r.retrieved_at)) ? r.retrieved_at : "",
      status,
      raw_file: rawName,
      kind,
      items: status === "error" ? [] : items,
      total,
      url,
      raw_sha256: rawSha,
      ...(injection ? { injection_suspected: true } : {}),
    });
  }
  const strRow = (v: unknown, keys: string[]): Record<string, string> | null => {
    if (!v || typeof v !== "object") return null;
    const out: Record<string, string> = {};
    for (const k of keys) out[k] = String((v as Record<string, unknown>)[k] ?? "").slice(0, 500);
    return out;
  };
  const notFound = (Array.isArray(j.not_found) ? j.not_found : []).slice(0, RESULT_LIMITS.notFound).flatMap((v) => {
    const r = strRow(v, ["item", "source", "api", "reason"]);
    return r ? [r as unknown as ResearchNotFound] : [];
  });
  const errors = (Array.isArray(j.errors) ? j.errors : []).slice(0, RESULT_LIMITS.errors).flatMap((v) => {
    const r = strRow(v, ["source", "api", "message", "at"]);
    return r ? [r as unknown as ResearchError] : [];
  });
  return { ok: true, result: { schema: RESEARCH_SCHEMA, records, not_found: notFound, errors }, problems };
}

/** “查无记录”的固定说法（D-376）：只说明该库该接口没有记录，不推论“无风险”。 */
export function emptyRecordNote(sourceLabel: string, api: string, at: string): string {
  // 查询日按北京日期（托管智能体可能写 UTC，直接截前 10 位会差一天）
  const t = Date.parse(at);
  const day = Number.isFinite(t) ? new Date(t + 8 * 3600_000).toISOString().slice(0, 10) : at.slice(0, 10);
  return `${sourceLabel}“${api}”接口在 ${day} 查询时无记录（仅说明该库收录范围内未检出，不等于不存在相关风险，须结合当事人或目标公司提供的资料、官方记录等其他来源核实）`;
}

// ─── 计价（官方价目，2026-12 核对 platform.kimi.com 托管 Agent 价目页） ───────────────────────

/** 微元（1 元 = 1,000,000 微元）。插件按调用计费；沙箱按运行时长计费；模型 token 另按模型价目由控制面计算。 */
export const KHA_PRICES = Object.freeze({
  /** 天眼查：¥0.02 / 次。 */
  tianyancha_call_micro: 20_000,
  /** 华宇元典：¥0.08 / 次。 */
  yuandian_law_call_micro: 80_000,
  /** 托管沙箱：¥0.072 / 小时。 */
  sandbox_hour_micro: 72_000,
  /** 托管 Agent 使用的模型（K3.1 Pro）。 */
  model: "kimi-k3.1-pro",
});

export interface ResearchFees {
  /** 各数据源的计费调用次数（按托管 Agent 实际执行的 call 命令计）。 */
  calls: Partial<Record<ResearchSource, number>>;
  /** 托管会话运行时长（毫秒）。 */
  sandbox_ms: number;
}

/** 插件与沙箱的成本（微元，向上取整）。 */
export function feeCostMicro(f: ResearchFees): number {
  const c = f.calls;
  const plugin = (c.tianyancha ?? 0) * KHA_PRICES.tianyancha_call_micro + (c.yuandian_law ?? 0) * KHA_PRICES.yuandian_law_call_micro;
  const sandbox = Math.ceil((Math.max(0, f.sandbox_ms) / 3_600_000) * KHA_PRICES.sandbox_hour_micro);
  return plugin + sandbox;
}

/** 检索任务编号（云端签发）。 */
export const RESEARCH_JOB_RE = /^rj_[0-9a-f]{32}$/;

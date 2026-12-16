/** 界面文案映射（只说事实；不用“绝对安全”“数据不出所”等禁用词——第 02 篇 §12）。 */
import type { BasisValue, RunMode } from "../api.ts";

// 律师语言（UIUX 增量评审 H-2；10-13 文案表）：档位语义不变，只改称呼
/** 代号类别（令牌化器的 TokenCategory）→ 律师称呼。 */
export const TOKEN_CATEGORY_LABELS: Record<string, string> = {
  person: "姓名",
  org: "公司名称",
  id_number: "证件号",
  phone: "电话",
  account: "账号",
  uscc: "信用代码",
  address: "地址",
  plate: "车牌",
  email: "邮箱",
  case_no: "案号",
  birth_date: "出生日期",
};

export const MODE_LABELS: Record<RunMode, string> = { chat: "只问答", manual: "每步问我", default: "标准（推荐）", auto: "放手做" };
export const MODE_HINTS: Record<RunMode, string> = {
  chat: "只读材料、不写不执行；检索按规则",
  manual: "每一步都先问你",
  default: "在这台电脑上读写本事项文件、做计算；要联网或用到当事人信息时先问你",
  auto: "在本次用量上限内自己做完；开始时你同意过的检索不再逐条问；结果仍是草稿",
};
export const PREAUTH_LABELS: Record<string, string> = {
  search_generalized: "去掉当事人名称后检索（改成“某公司 / 某人”再发出）",
  fetch_allowlisted: "打开官方网站（法院、政府等）",
  connector_readonly: "只读查看律所系统",
};

export const BASIS_FIELDS: { key: "engagement" | "personal_info" | "sensitive" | "subprocessor"; label: string; hint: string }[] = [
  { key: "engagement", label: "委托/保密授权", hint: "客户是否同意使用 AI 与第三方服务" },
  { key: "personal_info", label: "个人信息处理依据", hint: "含对方、证人、员工等非委托人主体" },
  { key: "sensitive", label: "敏感信息特别条件", hint: "涉及敏感个人信息时的单独同意或其他条件" },
  { key: "subprocessor", label: "转委托与次处理者", hint: "中软、月之暗面等次处理者范围已告知或约定" },
];
export const BASIS_VALUE_LABELS: Record<BasisValue, string> = { confirmed: "已确认", pending: "待确认", not_applicable: "不适用" };

export const ENDPOINT_LABELS: Record<string, string> = {
  standard: "Kimi AI（经中软转发，发送前姓名证件换成代号）",
  byok: "律所自有 Kimi 账号",
  private: "律所私有模型",
  none: "不使用模型",
};
export const LEVEL_LABELS: Record<string, string> = {
  L0: "公开资料",
  L1: "律所内部",
  L2: "一般",
  L3a: "敏感（公司名称也替换为代号）",
  L3b: "客户要求不上云",
};

/** 成果状态（交付件页、执行页版本记录同一份）。 */
export const ARTIFACT_STATUS_LABELS: Record<string, string> = { draft: "草稿", pending_review: "等签发", approved: "已签发", issued: "已发出", rejected: "已退回", superseded: "已被替代" };

export const RUN_STATUS_LABELS: Record<string, string> = {
  created: "已创建",
  validating: "校验中",
  queued: "排队中",
  running: "执行中",
  waiting_input: "等待你回答",
  waiting_approval: "等待你确认",
  waiting_device: "等待电脑上线",
  budget_paused: "用量到上限，已暂停",
  recovering: "恢复中",
  reconciling: "对账中",
  succeeded: "已完成",
  partial: "部分完成",
  failed: "失败",
  cancelled: "已取消",
  expired: "已过期",
  timed_out: "已超时",
};
/*
 * 任务状态集合（第 55 批 K4；审计 B 2.3）：渲染层不引用 @zr-legal/domain（只 import 自己的 lib），这里保留一份，
 * 由用例 apps/desktop/test/b55-run-states.test.ts 断言与 packages/domain/src/states.ts 的权威表逐项相等。
 * - RUN_TERMINAL_STATUSES：终态（与 domain TERMINAL_RUN_STATUSES 相同，不含 reconciling）；
 * - TERMINAL_STATUSES：不会再自动推进的状态（与 domain SETTLED_RUN_STATUSES 相同 = 终态 + reconciling）。
 *   reconciling 是“需要你处理、未结束”：任务页据此停止快速轮询并显示核实卡，侧栏徽标显示“待核实”。
 */
export const RUN_TERMINAL_STATUSES: readonly string[] = ["succeeded", "partial", "failed", "cancelled", "expired", "timed_out"];
export const RUN_NEEDS_LAWYER_STATUSES: readonly string[] = ["reconciling"];
export const TERMINAL_STATUSES: readonly string[] = [...RUN_TERMINAL_STATUSES, ...RUN_NEEDS_LAWYER_STATUSES];

export const SCENARIO_LABELS: Record<string, string> = {
  "s1.contract_review": "合同审查",
  "s1b.draft_compare": "回稿比对",
  "s2.case_file": "整理案卷",
  "s6.redaction": "对外脱敏",
  "a1.agent_task": "自由描述",
};

/** 成果在列表里的名称：Agent 产出的文件用文件名（同一任务可能有多份），其余用类别名。 */
/**
 * 交付件名称（UIUX 增量评审 D-2）：Agent 成果有内容标题（内核取第一行）时用标题，否则用文件名；工作流成果用固定名称。
 * 标题是令牌形态，传入 restore 才还原代号（下拉框里不能渲染胶囊）。
 */
export function artifactName(a: { kind: string; filename: string; title?: string | null; run_title?: string | null; run_goal?: string | null }, restore?: (t: string) => string): string {
  const agentKind = ["a1_workspace_file", "agent_table", "agent_report", "a1_agent_draft", "a1_agent_draft_partial", "a1_review_note"].includes(a.kind);
  // 审查意见表、审阅表按所审的合同或表命名（同一事项可有多份），用文件名去掉扩展名（v9.4 第 19 批）
  // v9.4 第 20 批：意见表 Word 版、据审阅表起草的证据目录与尽调发现同样按文件名
  // 文件名可能带代号（第 35 批 R3：助手拟的标题带当事人名）：与标题同样在界面还原
  const fname = restore ? restore(a.filename) : a.filename;
  if (["review_table", "review_grid", "review_table_docx", "evidence_index", "dd_findings"].includes(a.kind)) return fname.replace(/\.(xlsx|docx)$/i, "");
  // V18 A2：修订稿、清洁稿按文件名（去扩展名）显示——同一种类里有内部修订稿与“修订稿·对外版”，按种类名显示时两者同名、分不清哪份能发给对方
  if (NAME_BY_FILE_KINDS.has(a.kind) || (!agentKind && !ARTIFACT_LABELS[a.kind])) return fname.replace(FILE_EXT, "") || (ARTIFACT_LABELS[a.kind] ?? a.filename);
  if (!agentKind) return ARTIFACT_LABELS[a.kind]!;
  const t = a.title ? (restore ? restore(a.title) : a.title) : null;
  // 助手草稿有标题时写“标题（草稿）”，没有标题时沿用固定名称；标题自己已带“（草稿）”时不再重复（v9.4 走查：“研究备忘（草稿）（草稿）”）
  if (a.kind === "a1_agent_draft" || a.kind === "a1_agent_draft_partial") {
    // 第一行是一句话（以句号等结尾，如“时间线草稿已生成。”）不是标题：用固定名称（第 26 批走查）
    // 第 27 批（评审 U3-09）：这时用所属任务的名字（场景卡名或任务说明前 30 字），两次任务的草稿不再都叫“助手草稿”
    if (!t || /[。！？!?]\s*$/.test(t)) {
      const rn = a.run_title || (a.run_goal ?? "").trim() ? runName({ title: a.run_title ?? null, goal: a.run_goal ?? "" }) : null;
      return rn ? `${rn}（${a.kind === "a1_agent_draft" ? "草稿" : "部分完成"}）` : ARTIFACT_LABELS[a.kind]!;
    }
    const bare = stripMarkdownInline(t).replace(/[（(]\s*(草稿|初稿|内部稿)\s*[）)]\s*$/, "").trim();
    return `${bare}（${a.kind === "a1_agent_draft" ? "草稿" : "部分完成"}）`;
  }
  // 没有内容标题时用文件名，去掉扩展名（第 26 批走查：“案情时间线（草稿）.docx”；下载按钮已写明 Word / Excel）
  return t ?? fname.replace(FILE_EXT, "");
}

const FILE_EXT = /\.(docx|xlsx|md|txt|csv|pdf)$/i;
/** 按文件名显示的成果种类（V18 A2）：修订稿、清洁稿（docx.revise 与审查工作台都登记成这两种，对外版与内部稿同一种类）。 */
const NAME_BY_FILE_KINDS: ReadonlySet<string> = new Set(["revision_draft", "revision_clean"]);

/**
 * 过程文件在列表里的名称（V18 A2）：答复摘要不再用第一行整句话当标题（“已完成审查。收到合同材料 1 份……”），统一叫“答复摘要”；
 * 独立复核意见沿用“独立复核意见：所核的文书”。其余成果同 artifactName。
 */
export function fileListName(a: Parameters<typeof artifactName>[0], restore?: (t: string) => string): string {
  if (a.kind === "a1_agent_draft") return "答复摘要";
  if (a.kind === "a1_agent_draft_partial") return "答复摘要（部分完成）";
  return artifactName(a, restore);
}

/** 去掉行内 Markdown 记号（粗体、斜体、行内代码、链接），用于摘要与标题这类纯文字位置。 */
export function stripMarkdownInline(s: string): string {
  return s
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/(^|[^*])\*(?!\s)([^*]+?)\*(?!\*)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

export const ARTIFACT_LABELS: Record<string, string> = {
  s1_redline: "修订稿（Word 修订痕迹）",
  s1_clean: "清洁稿",
  s1_opinion: "审查意见书（内部稿）",
  s1_issue_table: "条款问题表",
  s1b_report: "回稿比对报告",
  s1b_diff_table: "回稿差异表",
  // 整理案卷的六份成果（v9.4：原来显示带任务编号尾巴的文件名）
  s2_catalog: "案卷总目录",
  s2_timeline: "事实时间轴",
  s2_evidence_catalog: "证据目录",
  s2_matrix: "争点证据矩阵（框架）",
  s2_supplement: "补证清单",
  s2_quality_report: "材料质量报告",
  s6_redacted: "脱敏件",
  s6_report: "脱敏报告",
  a1_agent_draft: "助手草稿",
  a1_workspace_file: "助手生成的文件（草稿）",
  revision_draft: "修订稿（Word 修订痕迹）",
  agent_table: "表格（草稿）",
  review_table: "审查意见表",
  review_grid: "审阅表（Excel）",
  review_table_docx: "审查意见表（Word）",
  evidence_index: "证据目录（据审阅表）",
  dd_findings: "尽调发现（据审阅表）",
  agent_report: "文书（草稿）",
  final_message: "助手回复",
  a1_agent_draft_partial: "助手草稿（部分完成）",
  // 独立复核意见（V13 第 38 批）：不带起草上下文的复核，交回助手逐条处理
  a1_review_note: "独立复核意见",
  consent_notice: "当事人告知函（草稿）",
};

/** 受众（第 03 篇 §12：审批对象绑定受众；按受众分版）。 */
export const AUDIENCE_LABELS: Record<string, string> = { internal: "内部", client: "客户", counterparty: "相对方", court: "法院" };

export const DEST_LABELS: Record<string, string> = {
  // 第 27 批（评审 U3-19）：同一服务一个叫法，与开始前确认一致
  legal_gateway: "Kimi AI（经中软转发）",
  maas_model: "Kimi AI（经中软转发）",
  byok_model: "Kimi AI（律所自己的账号，不经中软）",
  private_model: "律所私有模型",
  search_service: "中软检索服务",
  public_web: "公开网页（本机抓取）",
  gate_blocked: "已拦下（没有发出）",
  mock_local: "本机示例（未外发）",
  law_source: "法源服务",
};

/** 第 77 批：去向按记录说明细分——专业数据库检索与联网检索同走中软检索服务（destination_kind 同为 search_service），以 note.purpose 区分。纯函数。 */
export function destLabelOf(r: { destination_kind: string; destination_host?: string | null; note?: string | null }): string {
  // 第 78 批：本所订阅库（purpose prodb，记为 law_source）按主机写库名——原先一律叫“法源服务”
  if (r.destination_kind === "law_source" && r.note && r.note.includes('"prodb"')) {
    const lib = r.destination_host === "apim-gateway.pkulaw.com" ? "北大法宝" : r.destination_host === "mcp.wkinfo.com.cn" ? "威科先行" : null;
    if (lib) return `${lib}（本所订阅，本机直连）`;
  }
  if (r.destination_kind === "search_service" && r.note && r.note.includes('"research"')) {
    try {
      if ((JSON.parse(r.note) as { purpose?: string }).purpose === "research") return "专业数据库（经中软检索服务、月之暗面托管智能体）";
    } catch {
      /* 说明不是 JSON：按去向显示 */
    }
  }
  return DEST_LABELS[r.destination_kind] ?? r.destination_kind;
}

export const CITE_STATE_LABELS: Record<string, string> = {
  source_verified: "来源已核",
  version_verified: "版本已核",
  support_pending: "支持待判",
  lawyer_confirmed: "律师已确认",
  intercepted: "已拦截",
  unverified_offline: "未核实（离线）",
};

export const EFFECTIVENESS_LABELS: Record<string, string> = { valid: "现行有效", amended: "已修改", repealed: "已废止" };

const pad2 = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
const hm = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/** 完整时刻（有效期、签发时刻、悬停提示）：“2026年10月19日 14:40”，律师层不显示秒，不用斜杠（Z3 #14）。纯函数。 */
export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${ymd(d)} ${hm(d)}`;
}

/**
 * 第 72 批（设计评分第三轮跨页问题 1）：日期时刻的公共写法——“11 月 27 日 15:26”（北京时间），跨年才加年份。
 * 审计表、团队策略、电脑待确认等新组件一律用它，不自写格式。纯函数。
 */
export function dayTime(iso: string | null | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t + 8 * 3600_000);
  const y = d.getUTCFullYear() === new Date(now + 8 * 3600_000).getUTCFullYear() ? "" : `${d.getUTCFullYear()} 年 `;
  return `${y}${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日 ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** 只要日期：“2026年10月19日”。纯函数。 */
export function fmtDate(iso: string | number | Date | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : ymd(d);
}

/**
 * 列表里的时刻（Z3 #14）：今天写“刚刚 / n 分钟前 / 14:40”，今年写“10月19日 14:40”，往年写“2025年10月19日”；
 * 悬停用 fmtTime 给完整时刻。纯函数。
 */
export function fmtWhen(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t);
  const n = new Date(now);
  const min = Math.floor((now - t) / 60_000);
  if (min >= 0 && min < 1) return "刚刚";
  if (min >= 0 && min < 60) return `${min} 分钟前`;
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return hm(d);
  if (d.getFullYear() === n.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm(d)}`;
  return ymd(d);
}

/** 相对时间（事项列表“最近活动”）：刚刚 / N 分钟前 / N 小时前 / 昨天 / N 天前 / 日期。纯函数。 */
export function fmtRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const min = Math.floor((now - t) / 60_000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d === 1) return "昨天";
  if (d < 30) return `${d} 天前`;
  const dt = new Date(t);
  return dt.getFullYear() === new Date(now).getFullYear() ? `${dt.getMonth() + 1}月${dt.getDate()}日` : ymd(dt);
}

/** 事项进展（事项列表；Y4 M-1）：等你确认 / 进行中 / 待签发，没有则为空数组。纯函数。 */
export function matterProgress(a: { waiting: number; running: number; pending_review?: number } | undefined): { text: string; tone: "orange" | "blue" | "gray" }[] {
  if (!a) return [];
  const out: { text: string; tone: "orange" | "blue" | "gray" }[] = [];
  if (a.waiting > 0) out.push({ text: `${a.waiting} 项等你确认`, tone: "orange" });
  if (a.running > 0) out.push({ text: `${a.running} 个任务进行中`, tone: "blue" });
  if ((a.pending_review ?? 0) > 0) out.push({ text: `${a.pending_review} 份待签发`, tone: "gray" });
  return out;
}

/**
 * 执行页步骤时刻（Y4 R-12）：律师层显示相对时间（“刚刚”“2 分钟前”），处理细节显示时分秒；悬停都给完整时间。纯函数。
 */
export function stepTime(at: string | undefined, level: "lawyer" | "detail", now = Date.now()): { text: string; title: string } | null {
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  return { text: level === "lawyer" ? fmtRelative(at, now) : fmtShortTime(at), title: fmtTime(at) };
}

/** 时分秒：只用于“处理细节”层（执行页细节、诊断），律师层用 fmtWhen。 */
export function fmtShortTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${hm(d)}:${pad2(d.getSeconds())}`;
}

/** 立场与法域的显示（经接口或旧版本写入的英文代码也显示为中文；中文原样）。 */
const STANCE_CODES: Record<string, string> = { client_side: "委托人一方", plaintiff: "原告", defendant: "被告", buyer: "买方", seller: "卖方", lessee: "承租方", lessor: "出租方", neutral: "中立" };
const JURISDICTION_CODES: Record<string, string> = { CN: "中国内地", "CN-HK": "中国香港", HK: "中国香港", "CN-MO": "中国澳门", "CN-TW": "中国台湾" };
export function stanceLabel(v: string | null | undefined): string {
  return v ? (STANCE_CODES[v] ?? v) : "—";
}
export function jurisdictionLabel(v: string | null | undefined): string {
  return v ? (JURISDICTION_CODES[v] ?? v) : "—";
}

/** 核对码每 4 位一组显示（Z3 评审 7.0：与成员入组的核对码同一种读法）。 */
export function groupDigits(code: string): string {
  const d = code.replace(/\s+/g, "");
  return d.replace(/(.{4})(?=.)/g, "$1 ");
}


/**
 * 材料解析标记 → 律师话术（复核 B13-U07：材料表原先把 xlsx_values_only 这类标记原样显示）。
 * 键为标记本身或冒号前的前缀（scanned_pages:3）；encoding_* 单独处理；空串表示不必提示；未登记的标记显示“有提示”。
 * 门禁：apps/desktop/test/parse-flags.test.ts 扫描内核解析器里出现的全部标记，须都在这里有对应。
 */
export const PARSE_FLAG_TEXT: Record<string, string | ((n: string) => string)> = {
  plain_text: "",
  pdf_pipeline: "",
  image_ocr: "图片里的文字是识别出来的，请核对",
  v0_crude_docx_parser: "只读了文字",
  no_page_anchors: "没有页码",
  tables_flattened: "表格按文字读取",
  tables_as_rows: "表格按行读取（合并单元格可能错位）",
  list_numbers_rendered: "",
  comments_revisions_ignored: "文件里的批注与修订没有读取，请自行查看",
  comments_ignored: "文件里的批注没有读取，请自行查看",
  tracked_changes_listed: "修订痕迹已逐处列在正文之后",
  xlsx_values_only: "只读了表格里的值，公式没有计算",
  xlsx_truncated: "表格太大，只读了前一部分",
  xlsx_dates_raw: "部分日期显示为数字",
  scanned_pages: (n) => `${n} 页是扫描件（文字是识别出来的）`,
  ocr_low_quality_pages: (n) => `${n} 页识别不清，请核对原件`,
  unreadable_pages: (n) => `${n} 页没有读出文字`,
  ocr_mock_engine: "文字识别为演示引擎，结果不可信",
  ocr_unavailable: "本机文字识别不可用，扫描页没有读出文字",
};

/** 这份材料的文字有识别出来的部分（扫描页、图片、识别不清或没读出的页）：材料表上给“重新识别”（第 79 批 D-406）。 */
export function canReocr(flags: readonly string[]): boolean {
  return flags.some((f) => /^(?:image_ocr|scanned_pages|ocr_low_quality_pages|unreadable_pages|ocr_mock_engine|ocr_unavailable)(?::|$)/.test(f));
}

/** 材料表“读取”列里的短说明（第 79 批 D-406）：只写文字识别相关的几项，完整说明放悬停提示；没有识别相关的项时为空。 */
export function ocrShortNote(flags: readonly string[]): string {
  const out: string[] = [];
  for (const f of flags) {
    const [key, arg = ""] = f.split(":", 2) as [string, string?];
    if (key === "ocr_low_quality_pages") out.push(`${arg} 页识别不清`);
    else if (key === "unreadable_pages") out.push(`${arg} 页没读出文字`);
    else if (key === "scanned_pages") out.push(`扫描件 ${arg} 页`);
    else if (key === "ocr_unavailable") out.push("本机识别不可用");
    else if (key === "ocr_mock_engine") out.push("演示识别引擎");
  }
  if (out.length === 0 && flags.includes("image_ocr")) out.push("图片识别");
  return out.length > 0 ? `${out.join(" · ")}，请核对原件` : "";
}

/** 重新识别之后给律师的一句话。 */
export function reocrResultText(filename: string, r: { quality_flags: readonly string[]; pages_with_issues: number }): string {
  const flags = parseFlagsText(r.quality_flags);
  return `《${filename}》已重新识别${r.pages_with_issues > 0 ? `：${flags || `${r.pages_with_issues} 页需核对原件`}` : "，未见识别不清的页"}。之后发起的任务用新识别的文字；已完成的任务不受影响。`;
}

/** 使用统计报了什么：数据去向页与任务的数据去向共用这一段（事实见 kernel services/activity-outbox.ts、控制面 activity.ts）。 */
export const ACTIVITY_STATS_TEXT =
  "每次任务开始、结束和成果签发、导出的时刻（只到分钟）与次数，任务做成没有、交出几份成果，按成员和电脑记，发给中软的平台运营，用于服务跟进与产品改进，保存 13 个月；不含事项名称、文件和对话内容";

export function parseFlagsText(flags: readonly string[]): string {
  const notes: string[] = [];
  let unknown = false;
  for (const f of flags) {
    if (/^encoding_/.test(f)) {
      notes.push(`按 ${f.slice("encoding_".length).toUpperCase()} 编码读取`);
      continue;
    }
    const [key, arg = ""] = f.split(":", 2) as [string, string?];
    const t = PARSE_FLAG_TEXT[key];
    if (t === undefined) unknown = true;
    else {
      const s = typeof t === "function" ? t(arg) : t;
      if (s) notes.push(s);
    }
  }
  if (notes.length === 0) return unknown ? "已读取（有提示）" : "已读取";
  return `已读取：${notes.join("；")}${unknown ? "（另有提示）" : ""}`;
}

/** 输入框顶部事项名（Z3 #12、M-4）：超过 max 字截断加“…”，悬停看全称。纯函数。 */
export function clipTitle(title: string, max = 28): string {
  const chars = [...title];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : title;
}

/**
 * 任务名（第 26 批）：场景卡发起的任务用卡名（内核快照里的 title）；律师自己描述的任务用描述的前 max 字；都没有时用场景名。
 * 不拿拼好的任务说明当标题（走查：执行页、首页“继续工作”的标题是“请审查这份买卖合同，我方立场以事项为准；”）。
 */
export function runName(r: { title?: string | null; goal?: string | null; scenario?: string | null; input_snapshot?: unknown } | null | undefined, max = 30): string {
  const snap = r?.input_snapshot && typeof r.input_snapshot === "object" ? (r.input_snapshot as { title?: unknown; goal?: unknown }) : null;
  const title = String(r?.title ?? (typeof snap?.title === "string" ? snap.title : "")).trim();
  if (title) return title;
  const goal = String(r?.goal ?? (typeof snap?.goal === "string" ? snap.goal : ""))
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[；;，,、：:]+$/, "");
  if (goal) return clipTitle(goal, max);
  return SCENARIO_LABELS[String(r?.scenario ?? "")] ?? "任务";
}

/**
 * 方法名（第 26 批）：律师看到的方法名不带内部档位与机制词——“· 试用（通用辅助）”“（受限文书）”“（风险卡）”。
 * 试用档位在“方法与模板”页另用标签说明；时间线、方法行、工作台协议条都用这个名字。
 */
export function methodName(title: string): string {
  return title
    .replace(/\s*·\s*试用.*$/, "")
    .replace(/[（(](受限文书|风险卡)[）)]/g, "")
    .trim();
}

/**
 * 设置 · 通用的版本号（Z3 #30、V-i）：律师层显示安装包版本“5.0.0”，不显示内部构建标记（如“-g0”）；
 * 开发形态没有安装包版本时写“开发版”。原始标记只在“管理 → 技术支持 → 诊断”显示。纯函数。
 */
export function displayVersion(appVersion: string | null | undefined, kernelVersion: string | null | undefined): string {
  const pick = appVersion || kernelVersion;
  if (!pick) return "—";
  const m = /^v?(\d+\.\d+\.\d+)/.exec(pick);
  if (!m) return "—";
  return appVersion ? m[1]! : `${m[1]}（开发版）`;
}

/** 确认卡的材料一行：至多列 3 个文件名，多了写“等 n 份”；没有指定材料时说按需读取。 */
export function materialsLine(n: number, names?: string[]): string {
  // 第 71 批：与开始面板、任务页、复核页同一口径（D-183：一份不勾 = 本事项的材料都可读）
  if (n === 0) return "全部（没有勾选：本事项的材料都可读）";
  const list = (names ?? []).filter(Boolean);
  if (list.length === 0) return `${n} 份`;
  return `${list.slice(0, 3).join("、")}${n > 3 ? ` 等 ${n} 份` : ""}`;
}

/**
 * 材料为什么不能用了（第 66 批 D8）：律师移除的与带国家秘密标志被隔离的分开写（两者在内核走同一套隔离，quarantine_reason 区分）；
 * 还能用的返回 null。原因未知的按国家秘密标志口径（更严的一边）。
 */
export function materialStateLabel(d: { quarantined_at?: string | null; quarantine_reason?: string | null }): string | null {
  if (!d.quarantined_at) return null;
  return d.quarantine_reason === "removed_by_lawyer" ? "已移除（律师移除）" : "已隔离（国家秘密标志）";
}

/**
 * 团队共享事项里移除一份材料，确认框最后一句（第 76 批 R4-08/R4-12，D-355 待拍板的保守默认）：只有事项负责人或这份材料的导入者
 * 的移除随同步传到同事电脑——由内核按材料给出 removal_reaches_team（不在界面猜）。能传播的写明同事要用新版本（旧版本不认识移除记录）；
 * 不能的如实写只从本机移除。没有这个字段（旧内核）按不传播说，宁可少承诺。
 */
export function removalTeamNote(d: { removal_reaches_team?: boolean | null }): string {
  return d.removal_reaches_team === true ? "同事电脑上的副本会在他们下次同步时一并移除（同事的 Kimi Work 须为 0.15 或更新版本）；已离开团队的同事电脑上已有的副本收不回。" : "只从你这台电脑移除；导入它的同事和负责人的电脑上仍保留。";
}

/**
 * 新建事项“客户”一栏的占位说明（第 74 批 QB-4）：原先一律写“发给 AI 前会替换为代号”，但一般事项的公司名称按设计照常发送（第 02 篇 §8.3），
 * 客户是公司时这句话不实。按“怎么处理”（一般 / 敏感 / 客户要求不上云）分开写。
 */
export function clientHint(confidentiality: string): string {
  if (confidentiality === "strict") return "只在这台电脑上处理，不发给 AI";
  if (confidentiality === "high") return "自然人姓名和公司名称发给 AI 前都会换成代号";
  return "自然人姓名发给 AI 前会换成代号；公司名称照常发送";
}
/** 第 74 批 FX9（设计评分 P8-1）：占位只留“委托人”（半宽输入框里长占位在 1440 与 960 都被截断），处理方式写在栏下（clientHint）。 */
export function clientPlaceholder(_confidentiality?: string): string {
  return "委托人";
}

/** 第 77 批：专业数据库的显示名（与 @zr-legal/research-contract 的 SOURCE_LABELS 同一说法）。 */
export const RESEARCH_SOURCE_LABEL: Record<string, string> = { tianyancha: "天眼查", yuandian_law: "华宇元典", pkulaw: "北大法宝", wkinfo: "威科先行", official_web: "官方网站" };

/** 接着做这一轮的任务名：原任务名加“（接着做）”（12-09 走查：页头与侧栏原先是一句“接着上一轮没做完的部分……”，看不出是哪件事）；再接着做不叠加。 */
export function resumeTitle(name: string): string {
  const base = name.replace(/（接着做）$/, "").trim() || "任务";
  return `${base.slice(0, 34)}（接着做）`;
}

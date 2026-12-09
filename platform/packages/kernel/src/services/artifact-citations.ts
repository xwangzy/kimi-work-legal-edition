/**
 * 成果文件的引用核验（第 13 批；评审 Z1 P0-5）：Agent 任务（研究备忘录、起诉状、律师函、审查意见等）产出的成果，
 * 签发前按成果文件自身的文字做一次离线核验——此前只有 S1 默认路径在运行中核验材料，A1 成果里的引用不受签发门禁约束。
 *
 * 判定（与 citations.verify 四态一致，生成器无权标“律师已确认”）：
 * - 定性错误（条号超出范围、已改号、适用时点无有效版本）→ 不得签发，须先改引；
 * - 案号（离线一律未核实；第 13 批复核 B13-U01：上诉状、代理词、类案备忘录离不开案号，联网补核尚未上线）→
 *   律师逐条核对后勾选“已逐条核对案号”才可签发，核对方式留痕进签发记录（D-98 扩展）；
 * - 本机法规库未收录的法源（unknown_source）→ 系统核对不了：律师勾选“已逐条人工核对”后才可签发——
 *   如实承认法规库覆盖有限，不把“没查到”说成“没问题”，也不让演示法规库把所有成果卡死；
 * - 系统读不出文字的成果（格式不认识、解析出错；复核 B13-U02、A-12）→ 不再静默放行：须勾选“这份文件的引用已人工核对”。
 * DOCX 核验正文以外的脚注、尾注、页眉页脚与批注（复核 A-12）。
 * 只读：不改成果、不写事件；签发时由调用方把结果计数写进设备签名的签发记录（signed_payload.citation_check，复核 A-12）。
 */
import { CitationState } from "@zr-legal/domain";
import { extractParagraphs, mapParagraphs, readZipText, xlsxToText } from "@zr-legal/docx-engine";
import { versionAt, type Lawdb } from "@zr-legal/lawdb";
import { eventDateRange, isProceduralLaw } from "./matter-facts.ts";
import { lawNameCandidates } from "../tools/tools/law-names.ts";
import { caseSource, type CaseIndex } from "./case-provenance.ts";
import { caseNumberOffsets, citationsVerify, extractCitations, joinCitationCells, unrecognizedArticleRefs, type CitationVerdict } from "../tools/tools/citations.ts";

export interface ArtifactCitationCheck {
  /** 能取到文字的成果才核验（xlsx、图片等为 false）；false 时须人工核对（不放行）。 */
  checked: boolean;
  /** checked=false 的原因：format（格式不认识）/ error（读取或解析出错）。 */
  unchecked_reason?: "format" | "error";
  total: number;
  /** 定性错误：条号不存在、已改号、无适用版本。 */
  wrong: number;
  /** 案号：离线未核实。 */
  unverified_offline: number;
  /** 本机法规库未收录的法源（须人工核对）。 */
  outside_registry: number;
  /** 已核到来源或版本的条数。 */
  verified: number;
  items: {
    raw: string;
    state: CitationVerdict["state"];
    reason: string | null;
    kind: "wrong" | "case" | "outside" | "ok";
    partial?: boolean;
    timing?: string;
    /**
     * 论断—依据对照（v9.4 第 20 批 C-03；评审 C1 §4）：key 是这处引用在本成果里的稳定编号（原文 + 第几次出现）；
     * claim 是成果里含这处引用的那句话（令牌形态，界面还原）；law_name / effective 是核到的法规与版本施行日；
     * article_text 是法规库里的条文原文（公开法律文本，库里没有正文为 null）；decision 是律师的逐条决定。
     */
    key?: string;
    claim?: string;
    law_name?: string | null;
    effective?: string | null;
    article_text?: string | null;
    decision?: CitationDecision | null;
    /** 案号溯源（第 61 批，D-258）：在本事项哪份材料里找到；null = 材料里没有（只在传入材料索引时给出）。 */
    source?: string | null;
  }[];
  /** 本事项材料里找不到的案号个数（第 61 批，D-258；只在传入材料索引时给出）。 */
  cases_unsourced?: number;
  /** 支持性：系统核到来源与版本、还没有律师逐条决定的条数；律师标为不支持的条数（C-03 签发必过项）。 */
  support_pending?: number;
  unsupported?: number;
  /**
   * 按事件时点与地域须律师核对的条数（v9.4 S-08）：事件发生时这部法尚未施行、当时适用的是另一版本、地方性法规的地域与事项不符。
   * 每条在 items[].timing 写一句话；只在事项填了事件时点或地域时才核。
   */
  timing?: number;
  event_date?: string | null;
  /** 核到了、但只核到条号（款项或“之X”没核）的条数（复核 R15B-05）。 */
  partial?: number;
  /** 写了“第X条”却没认出是哪部法的处数（复核 R15B-02；只提示、不拦签发）。 */
  unrecognized?: number;
  registry_coverage: string;
  as_of: string;
}

/** 律师对一处引用支持性的决定：确认支持 / 标为不支持（须改正）/ 我已知悉（看过、由律师自己负责）。 */
export type CitationDecision = "supported" | "unsupported" | "acknowledged";

/** 含这处引用的那句话：往前到上一个句号、问号、叹号、分号或换行，往后到下一个；至多 160 字。 */
export function claimAround(text: string, offset: number, len: number): string {
  if (offset < 0) return "";
  const stops = /[。！？；\n!?;]/;
  let a = offset;
  while (a > 0 && !stops.test(text[a - 1]!) && offset - a < 120) a -= 1;
  let b = offset + len;
  while (b < text.length && !stops.test(text[b]!) && b - offset < 160) b += 1;
  if (b < text.length && stops.test(text[b]!) && text[b] !== "\n") b += 1;
  const s = text.slice(a, b).replace(/^[\s#>*\-|]+/, "").replace(/\s+/g, " ").trim();
  return s.length > 160 ? `${s.slice(0, 159)}…` : s;
}

/** DOCX 正文以外也会写引用的部件（复核 A-12）。 */
const DOCX_EXTRA_PARTS = ["word/footnotes.xml", "word/endnotes.xml", "word/comments.xml", ...[1, 2, 3, 4, 5, 6].flatMap((n) => [`word/header${n}.xml`, `word/footer${n}.xml`])];

/** 成果文件 → 可见文字（docx 取正文与脚注、尾注、批注、页眉页脚的可见文字；md/txt/csv 直接按 UTF-8）；格式不认识为 "format"，读不出为 "error"。 */
export function artifactText(filename: string, bytes: Buffer): string | "format" | "error" {
  const name = filename.toLowerCase();
  try {
    if (name.endsWith(".docx")) {
      const parts = [extractParagraphs(bytes).map((p) => p.text).join("\n")];
      for (const part of DOCX_EXTRA_PARTS) {
        const xml = readZipText(bytes, part);
        if (xml) parts.push(mapParagraphs(xml).map((p) => p.text).join("\n"));
      }
      return parts.join("\n");
    }
    if (name.endsWith(".xlsx")) return xlsxToText(bytes).text;
    if (/\.(md|txt|csv|markdown)$/.test(name)) return bytes.toString("utf8");
  } catch {
    return "error";
  }
  return "format";
}

/**
 * 须律师人工核对、勾选后可签发的理由（复核 R15B-03、R15B-14）：法规库没收、款项与本机正文对不上（可能是正文排版）、
 * 适用时点没有有效版本（已废止的旧法按时间效力规定仍可正当引用）。条号超出总条数、已改号仍是定性错误。
 */
const MANUAL_REASONS = ["unknown_source:", "paragraph_out_of_range:", "item_out_of_range:", "no_applicable_version:", "repealed:", "version_mismatch:", "version_not_collected:"];
/** “已废止”的提示句开头（交付前检查据此把它报回助手，见 deliverable-check.ts）。 */
export const REPEALED_REASON_PREFIX = "这部法规";
/** 法规库没收的规范（V32：交付前检查据此判“带了条号就必须改”，见 deliverable-check.ts）。 */
export const UNKNOWN_SOURCE_REASON = "本机法规库没有收录这部法规，系统没法核对";

function classify(v: CitationVerdict): ArtifactCitationCheck["items"][number]["kind"] {
  if (v.state === CitationState.unverifiedOffline) return "case";
  if (v.state !== CitationState.intercepted) return "ok";
  // 错误优先（复核 A-13）：同一引用既有须人工核对的理由又有定性错误理由时按错误处理；没有理由也按错误（失败关闭）
  return v.reasons.length > 0 && v.reasons.every((r) => MANUAL_REASONS.some((p) => r.startsWith(p))) ? "outside" : "wrong";
}

/** 每条核对结果给律师看的一句话（复核 R15B-15：不出现条文编号、注册库、版本编号这类说法）。 */
export function reasonText(v: Pick<CitationVerdict, "reasons" | "state" | "suggestion">): string | null {
  const codes = v.reasons.map((r) => r.split(":")[0]);
  if (v.state === CitationState.unverifiedOffline) return "案号系统离线没法核对：请到裁判文书网等官方来源逐个核对";
  if (codes.includes("article_out_of_range")) {
    // V32：写明共几条、没有哪一条（“《个人信息出境标准合同办法》共 13 条，没有第十五条”），律师与助手照着就能改
    const m = /（(《[^》]+》)[^（）]*共 (\d+) 条，没有(第[^（）]+条)）/.exec(v.reasons.find((r) => r.startsWith("article_out_of_range:")) ?? "");
    return m ? `条号超出这部法规的总条数：${m[1]}共 ${m[2]} 条，没有${m[3]}` : "条号超出这部法规的总条数";
  }
  // 第 78 批：转述的倍数、期限、比例与库内原文对不上
  const cm = v.reasons.find((r) => r.startsWith("content_mismatch:"));
  if (cm) return `${cm.slice("content_mismatch:".length)}：请按原文改正`;
  if (codes.includes("renumbered")) return v.suggestion ? `适用的版本里这一条已改号：${v.suggestion.replace(/（[^（）]*施行版本）/, "")}` : "适用的版本里这一条已改号";
  const repealed = v.reasons.find((r) => r.startsWith("repealed:"));
  if (repealed) return `${REPEALED_REASON_PREFIX}${repealed.slice("repealed:".length)}：只有行为发生在废止之前、按时间效力规定仍适用旧法时才能引用，请核对；不能适用的改引现行规定`;
  if (codes.includes("unknown_source")) return UNKNOWN_SOURCE_REASON;
  // 第 61 批（D-261）：引用写明了版本
  const vm = v.reasons.find((r) => r.startsWith("version_mismatch:") || r.startsWith("version_not_collected:"));
  if (vm) return `${vm.slice(vm.indexOf(":") + 1)}：作为行为时法引用的请核对适用旧法的依据与该版本原文，否则改引现行版本`;
  if (codes.includes("no_applicable_version")) return "适用时点没有有效版本（可能已废止或尚未施行），请人工核对适用依据";
  if (codes.includes("paragraph_out_of_range")) return "条号核到了，但本机法规库里这一条没有这么多款（也可能是正文排版），请人工核对";
  if (codes.includes("item_out_of_range")) return "条号核到了，但本机法规库里这一款没有这么多项（也可能是正文排版），请人工核对";
  if (codes.includes("subdivision_unchecked") || codes.includes("suffix_unchecked")) return "只核到条号，款项没有核对";
  return v.state === CitationState.intercepted ? "核对不通过" : null;
}

/**
 * 按事件时点与地域复核一条已核过的法条引用（v9.4 S-08）：返回须律师核对的一句话，没有问题返回 null。
 * - 程序法从新：民事诉讼法、仲裁法等不按事件时点核；
 * - 事件发生时还没施行（如 2019 年的合同纠纷引民法典）→ 须按时间效力规定核对能否适用；
 * - 事件时点适用的版本与现行版本不同 → 须核对引的是哪一版、条号与内容是否对得上；只到月且当月内版本有变化的如实说；
 * - 地方性法规的地域与事项地域不同 → 须核对是否适用。
 */
/** 适用于“民法典施行后的法律事实引起的民事案件”的解释（合同编通则解释第六十九条第二款、总则编解释第三十九条第二款，库内原文已核）。 */
const CIVIL_CODE_FACTS = /合同编通则若干问题的解释|总则编若干问题的解释/;
/** 专门处理新旧法衔接、按审理状态适用的规定（民法典时间效力规定第二十八条、公司法时间效力规定）：不按事件时点提示。 */
const PENDING_CASES = /时间效力的若干规定/;

export function timingNote(lawdb: Pick<Lawdb, "findLawVersions">, law: string, article: number, asOf: string, eventDate: string | null, region: string | null): string | null {
  let rows = lawdb.findLawVersions(law);
  for (const name of lawNameCandidates(law)) {
    if (rows.length > 0) break;
    rows = lawdb.findLawVersions(name);
  }
  if (rows.length === 0) return null;
  const name = rows[0]!.law_name;
  const lawRegion = rows[0]!.law_region ?? "";
  if (region && lawRegion && lawRegion !== "全国" && !region.includes(lawRegion) && !lawRegion.includes(region)) {
    return `这是${lawRegion}的地方性规定，本事项地域是${region}：请核对是否适用`;
  }
  const range = eventDateRange(eventDate);
  if (!range || isProceduralLaw(name)) return null;
  const now = versionAt(rows, asOf);
  const atFrom = versionAt(rows, range.from);
  const atTo = versionAt(rows, range.to);
  const when = eventDate!;
  // 第 65 批（V39，外部第二轮评估 R1）：司法解释多按案件审理状态适用（施行后尚未审结、尚未终审或新受理的案件，见各解释的时间效力条款），
  // 不按事件时点——原先事件早于解释施行日的一律提示“事件发生时没有有效版本”，方向反了（合同编通则解释第六十九条、民法典时间效力规定第二十八条）
  if (rows[0]!.law_level === "司法解释") {
    const first = rows[0]!.effective;
    if (CIVIL_CODE_FACTS.test(name)) return range.to < "2021-01-01" ? `本解释只适用于民法典施行后（2021-01-01 起）的法律事实引起的案件（见其最后一条），事件发生在 ${when}：请改按当时的法律与司法解释核对` : null;
    if (PENDING_CASES.test(name)) return null;
    if (!atFrom && !atTo && first > range.to) return `司法解释按案件审理状态适用（多数为施行后尚未审结或新受理的案件），不按事件时点：事件发生在 ${when}、本解释 ${first} 起施行，不当然排除适用，请按该解释的时间效力条款核对`;
  }
  if (!atFrom && !atTo) {
    // 法规库可能没收早期版本：不说“还没有施行”，只说库里没有当时有效的版本
    const first = rows[0]!.effective;
    return first > range.to
      ? `本机法规库里这部法规最早的版本 ${first} 起施行，事件发生时（${when}）没有有效版本：请按时间效力规定核对当时适用的法律或版本`
      : `事件发生时（${when}）这部法规没有有效版本（可能已废止）：请核对适用依据`;
  }
  if (range.monthOnly && atFrom?.lsv_id !== atTo?.lsv_id) return `事件时点只到月（${when}），当月内这部法规的版本有变化：请按具体日期核对适用哪一版`;
  const at = atTo ?? atFrom!;
  if (now && at.lsv_id !== now.lsv_id) {
    if (article > at.total_articles) return `事件发生时（${when}）适用的是 ${at.effective} 施行的版本，那一版没有第 ${article} 条：请核对是否引了现行版本的条号`;
    return `事件发生时（${when}）适用的是 ${at.effective} 施行的版本，不是现行版本：请核对条号与内容是否按当时的版本引用`;
  }
  return null;
}

export function checkArtifactCitations(lawdb: Lawdb, filename: string, bytes: Buffer, asOf: string, matter: { event_date?: string | null; region?: string | null } = {}, caseIndex?: CaseIndex): ArtifactCitationCheck {
  const text = artifactText(filename, bytes);
  const base: ArtifactCitationCheck = { checked: false, total: 0, wrong: 0, unverified_offline: 0, outside_registry: 0, verified: 0, items: [], registry_coverage: lawdb.packageVersion, as_of: asOf };
  if (text === "format" || text === "error") return { ...base, unchecked_reason: text };
  const body = joinCitationCells(text.slice(0, 2_000_000));
  const r = citationsVerify(lawdb, { text: body, as_of: asOf });
  const eventDate = matter.event_date ?? null;
  const region = matter.region ?? null;
  // 引用在成果文字里的位置（法条按提取顺序与核验结果一一对应，案号随后；C-03 取论断原句）
  const statuteRaws = extractCitations(body);
  const caseOffsets = caseNumberOffsets(body);
  const seen = new Map<string, number>();
  let caseIdx = 0;
  const items = r.verdicts.map((v, i): ArtifactCitationCheck["items"][number] => {
    const offset = v.kind === "case" ? (caseOffsets[caseIdx++] ?? -1) : (statuteRaws[i]?.offset ?? -1);
    const n = (seen.get(v.raw) ?? 0) + 1;
    seen.set(v.raw, n);
    const versionRow = v.lsv_id ? lawdb.findLawVersions(v.matched_law_name ?? v.law_input).find((x) => x.lsv_id === v.lsv_id) : undefined;
    const articleText = v.lsv_id && v.article !== null && v.kind === "statute" ? lawdb.getArticle(v.lsv_id, v.article) : null;
    const pair = { key: `${v.raw}#${n}`, claim: claimAround(body, offset, v.raw.length), law_name: v.matched_law_name, effective: versionRow?.effective ?? null, article_text: articleText ? articleText.slice(0, 400) : null };
    const kind = classify(v);
    const partial = kind === "ok" && v.reasons.some((x) => x.startsWith("subdivision_unchecked:") || x.startsWith("suffix_unchecked:"));
    // 只复核系统核到了的法条（核对不通过的先改；库外的本来就要人工核）
    const timing = kind === "ok" && v.kind === "statute" && v.article !== null && (eventDate || region) ? timingNote(lawdb, v.law_input, v.article, asOf, eventDate, region) : null;
    // 案号溯源（第 61 批）：签发门禁不变（仍须律师勾选“已逐个核对案号”），只告诉律师该对照哪份文书、哪些在材料里根本没有
    if (kind === "case" && caseIndex) {
      const source = caseSource(v.raw, caseIndex);
      const reason = source ? `案号见本事项材料《${source}》：请对照这份裁判文书核对案号与引述的内容` : "本事项材料里没有这个案号，系统无法核实它是否存在（可能来自记忆或编造）：请到裁判文书网等官方来源核对，查不到的删去";
      return { raw: v.raw, state: v.state, reason, kind, source, ...pair };
    }
    return { raw: v.raw, state: v.state, reason: reasonText(v), kind, ...(partial ? { partial: true } : {}), ...(timing ? { timing } : {}), ...pair };
  });
  return {
    ...base,
    checked: true,
    total: items.length,
    wrong: items.filter((i) => i.kind === "wrong").length,
    unverified_offline: items.filter((i) => i.kind === "case").length,
    ...(caseIndex ? { cases_unsourced: items.filter((i) => i.kind === "case" && !i.source).length } : {}),
    outside_registry: items.filter((i) => i.kind === "outside").length,
    verified: items.filter((i) => i.kind === "ok").length,
    partial: items.filter((i) => i.partial).length,
    timing: items.filter((i) => i.timing).length,
    support_pending: items.filter((i) => i.kind === "ok").length,
    unsupported: 0,
    event_date: eventDate,
    unrecognized: unrecognizedArticleRefs(body, extractCitations(body)),
    items: items.slice(0, 200),
    registry_coverage: r.registry_coverage,
  };
}

/** 复核清单里律师人工核对的勾选键（只认布尔 true；随签发记录的完整性单留痕）。 */
export const CITATIONS_MANUAL_CHECK_KEY = "citations_outside_registry_checked";
export const CITATIONS_CASES_CHECK_KEY = "citations_cases_checked";
export const CITATIONS_UNVERIFIABLE_CHECK_KEY = "citations_unverifiable_checked";
/** 按事件时点与地域须核对的引用（v9.4 S-08）。 */
export const CITATIONS_EVENT_TIME_CHECK_KEY = "citations_event_time_checked";

/** 系统读不出文字时的核验结果（复核 B13-U02：出错不放行）。 */
export function uncheckedCitations(reason: "format" | "error", registry: string, asOf: string): ArtifactCitationCheck {
  return { checked: false, unchecked_reason: reason, total: 0, wrong: 0, unverified_offline: 0, outside_registry: 0, verified: 0, items: [], registry_coverage: registry, as_of: asOf };
}

/**
 * 合进律师的逐条决定（C-03）：只认本成果版本、本条编号的决定；支持待判 = 系统核到了、律师还没决定的；标为不支持的单独计数。
 * 条目列表至多 200 条：超出的部分没法逐条决定，按支持待判计（签发前须在原文核对后分批处理——实际成果很少超过）。
 */
export function withDecisions(c: ArtifactCitationCheck, decisions: Map<string, CitationDecision>): ArtifactCitationCheck {
  if (!c.checked) return c;
  const items = c.items.map((i) => ({ ...i, decision: i.key ? (decisions.get(i.key) ?? null) : null }));
  const okTotal = c.verified;
  const decided = items.filter((i) => i.kind === "ok" && (i.decision === "supported" || i.decision === "acknowledged")).length;
  return { ...c, items, support_pending: Math.max(0, okTotal - decided - items.filter((i) => i.kind === "ok" && i.decision === "unsupported").length), unsupported: items.filter((i) => i.kind === "ok" && i.decision === "unsupported").length };
}

/** 签发门禁：返回阻止签发的理由（null = 可以签发）。 */
export function artifactCitationBlock(c: ArtifactCitationCheck, checklist: Record<string, unknown>): { code: "wrong" | "case" | "outside" | "unchecked" | "timing" | "unsupported" | "support"; message: string } | null {
  if (!c.checked) {
    return checklist[CITATIONS_UNVERIFIABLE_CHECK_KEY] === true
      ? null
      : { code: "unchecked", message: "这份文件的引用系统没有核对（格式不认识或读取出错）：请人工核对后，在复核页勾选“这份文件的引用已人工核对”再签发" };
  }
  if (c.wrong > 0) return { code: "wrong", message: `成果里有 ${c.wrong} 条引用核对不通过（条号不存在、已改号或当时没有有效版本）：请先改正引用再签发` };
  if (c.unverified_offline > 0 && checklist[CITATIONS_CASES_CHECK_KEY] !== true) {
    return { code: "case", message: `成果里有 ${c.unverified_offline} 个案号系统离线无法核实：请逐个在裁判文书网等官方来源核对，在复核页勾选“已逐个核对案号”后再签发` };
  }
  if (c.outside_registry > 0 && checklist[CITATIONS_MANUAL_CHECK_KEY] !== true) {
    return { code: "outside", message: `成果里有 ${c.outside_registry} 条引用系统没法核对（不在本机法规库里，或款项、适用版本对不上）：请逐条人工核对，在复核页勾选“已逐条人工核对”后再签发` };
  }
  if ((c.timing ?? 0) > 0 && checklist[CITATIONS_EVENT_TIME_CHECK_KEY] !== true) {
    return { code: "timing", message: `成果里有 ${c.timing} 条引用要按事件时点或地域核对（事件发生时尚未施行、当时适用另一版本，或地方性规定的地域不符）：请逐条核对，在复核页勾选“已按事件时点和地域核对”后再签发` };
  }
  // 支持性（C-03，评审 C1 §4.4）：标为不支持的须先改正；系统核到的每一条都要律师逐条点“确认支持”或“我已知悉”
  if ((c.unsupported ?? 0) > 0) return { code: "unsupported", message: `成果里有 ${c.unsupported} 条引用你标为不支持：请先改正（删除或替换）再签发` };
  if ((c.support_pending ?? 0) > 0) return { code: "support", message: `成果里有 ${c.support_pending} 条引用的支持性还没确认：请在复核页逐条点“确认支持”或“我已知悉”后再签发` };
  return null;
}

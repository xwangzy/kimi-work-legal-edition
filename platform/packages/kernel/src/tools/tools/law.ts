/**
 * law.get_version / law.search（确定性，方案 §9：法条核验全部离线完成——
 * 名称归一、条号存在性、按适用时点取版本、效力状态、条号迁移表）。
 * 数据源为签名法规库包（@zr-legal/lawdb）；注册库没有就明说，故障不伪造法源（§4.1 W3）。
 */
import { embeddedRefNote } from "../../services/topic-article.ts";
import { DomainError } from "@zr-legal/domain";
import { versionAt, type Lawdb, type LawVersionRow } from "@zr-legal/lawdb";
import { cnToInt } from "./cn-numerals.ts";
import { LAW_ALIASES, lawNameCandidates } from "./law-names.ts";

export interface LawGetVersionParams {
  law: string; // 法名或简称（名称归一：书名号/空白/全半角不敏感）
  as_of: string; // 适用时点 YYYY-MM-DD
  topic?: string; // 主题（用于条号映射核验，如“保密义务”）
}

export interface LawVersionResult {
  found: boolean;
  law_name?: string;
  version?: {
    lsv_id: string;
    promulgated: string;
    effective: string;
    superseded: string | null;
    effectiveness: string;
    total_articles: number;
  };
  topic_article?: number | null;
  all_versions?: { lsv_id: string; effective: string; superseded: string | null; effectiveness: string }[];
  license_note?: string;
  checked_at: string;
}

export function lawGetVersion(lawdb: Lawdb, params: LawGetVersionParams): LawVersionResult {
  if (!params.law || !/^\d{4}-\d{2}-\d{2}$/.test(params.as_of ?? "")) {
    throw new DomainError("validation", "law.get_version 需要 law 与 as_of(YYYY-MM-DD)", 422);
  }
  const rows = lawdb.findLawVersions(params.law);
  const checkedAt = new Date().toISOString();
  if (rows.length === 0) {
    // 不伪造：注册库没有就明说
    return { found: false, checked_at: checkedAt };
  }
  // 展示动作校验（Source Registry §2.2 运行时强制：all_versions 逐版本核对各自来源，不足即停）
  for (const r of rows) lawdb.assertAction(r.source_license_id, "display");
  const v = versionAt(rows, params.as_of);
  const result: LawVersionResult = {
    found: true,
    law_name: rows[0]!.law_name,
    all_versions: rows.map((r) => ({
      lsv_id: r.lsv_id,
      effective: r.effective,
      superseded: r.superseded,
      effectiveness: r.effectiveness,
    })),
    license_note: lawdb.licenseNoteOf(rows[0]!.source_license_id),
    checked_at: checkedAt,
  };
  if (v) {
    result.version = {
      lsv_id: v.lsv_id,
      promulgated: v.promulgated,
      effective: v.effective,
      superseded: v.superseded,
      effectiveness: v.effectiveness,
      total_articles: v.total_articles,
    };
    if (params.topic) result.topic_article = lawdb.topicArticle(v.lsv_id, params.topic);
  }
  return result;
}

/** 简称表的名字（长的在前）：检索前把律师常写、法规库别名里没有的简称（“民诉解释”“调解仲裁法”）换成全称。 */
const ALIAS_KEYS = Object.keys(LAW_ALIASES).sort((a, b) => b.length - a.length);

/**
 * 检索词里的简称换成全称（V32）：按空白与逗号切词，词以简称开头、后面为空或紧接“第”的才换（“公司法定代表人”不换）；
 * 换出来的全称由法规库按法名整体认、作过滤（见 Lawdb.searchArticles）。纯函数。
 */
export function expandLawAliases(q: string): string {
  return q
    .split(/([\s，,。；;:：]+)/)
    .map((tok) => {
      const t = tok.replace(/[《》〈〉]/g, "");
      const key = ALIAS_KEYS.find((k) => t.startsWith(k) && (t.length === k.length || t[k.length] === "第"));
      return key ? `${LAW_ALIASES[key]}${t.slice(key.length)}` : tok;
    })
    .join("");
}

export function lawSearch(lawdb: Lawdb, params: { query: string; as_of?: string }) {
  const q = (params.query ?? "").trim();
  if (!q) throw new DomainError("validation", "law.search 需要 query", 422);
  const hits = lawdb.searchLaws(q);
  // 条文检索（第 35 批）：按关键词在已收录的条文里找，法名之外也能按“竞业限制”“违法解除 赔偿金”定位到条；
  // V32：简称先换成全称（“民诉解释 举证责任”），法名后写了条号的那几条排在最前
  // as_of（第 78 批）：查某一时点施行的条文（含此后已废止、已修改的版本）；不给是现行版本
  const asOf = params.as_of && /^\d{4}-\d{2}-\d{2}$/.test(params.as_of) ? params.as_of : undefined;
  const articles = lawdb.searchArticles(expandLawAliases(q), 10, asOf);
  // 检索动作逐命中校验（§2.2「运行时每次检索……校验」；不足即停，不让模型补全未获授权内容）
  for (const lsv of new Set([...hits.map((h) => h.lsv_id), ...articles.map((a) => a.lsv_id)])) {
    const src = lawdb.sourceOfVersion(lsv);
    if (src) lawdb.assertAction(src, "search");
  }
  return {
    results: hits,
    articles: articles.map(({ score: _s, ...a }) => a),
    note:
      hits.length + articles.length === 0
        ? "法名与条文都没有命中：换更短的关键词（如“竞业限制”“经济补偿”）或直接写法名再查；仍查不到的写“法规库未收录”"
        : "results 是按法名命中的法规版本；articles 是条文里含查询关键词的条（只覆盖法规库收录的条文，片段不是全文）。要引用的条用 law.get_article 取原文逐款核对",
  };
}

// ─── law.get_article：取条文原文（v9.4 评审 S1 §6.2 第 4 项） ───

export interface LawGetArticleParams {
  law: string; // 法名或简称（与 law.get_version 同一归一；查不到再按简称表、加去“中华人民共和国”前缀查）
  article: number | string; // 585、"585"、"第585条"、"第五百八十五条"（带“第二款”等时按条返回全文）
  as_of?: string; // 适用时点 YYYY-MM-DD，缺省为今天
}

export interface LawArticleResult {
  found: boolean;
  /** found=false 时的原因：库外法源 / 该时点无适用版本 / 条号超出该版本条数 / 条号存在但正文未采集 / “之 N”条（按整数条号存储，取不到）。 */
  reason?: "law_not_in_lawdb" | "no_applicable_version" | "article_not_exist" | "text_not_collected" | "article_suffix_unsupported";
  law_name?: string;
  lsv_id?: string;
  effective?: string;
  superseded?: string | null;
  effectiveness?: string;
  article_no?: number;
  /** 条文原文（法规库采集文本，逐字；库内没有就不给，绝不补写）。 */
  text?: string;
  /** 来源可信度（Source Registry 原样返回；demo_seed 为演示数据，不得引用）。 */
  reliability?: string;
  source_license_id?: string;
  license_note?: string;
  /** 转介与例外用语（第 61 批）：有就给出，提示先查被转介或优先的规定、核对但书。 */
  referral?: string[];
  referral_note?: string;
  as_of: string;
  note: string;
  checked_at: string;
}

const CN_NUM = "0-9零〇一二两三四五六七八九十百千";
const ARTICLE_RE = new RegExp(`^第?([${CN_NUM}]+)条?((?:第[${CN_NUM}]+[款项目])*)$`);

/** 条号写法 → 整数（数字、阿拉伯数字串、“第五百八十五条”“第585条”；“第二款”等下级单位只认不取）。 */
export function parseArticleNo(article: unknown): number | null {
  if (typeof article === "number") return Number.isInteger(article) && article >= 1 ? article : null;
  if (typeof article !== "string") return null;
  const t = article.replace(/\s+/g, "").replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  const m = ARTICLE_RE.exec(t);
  if (!m) return null;
  const n = cnToInt(m[1]!.replace(/〇/g, "零").replace(/两/g, "二"));
  return n !== null && n >= 1 && n <= 9999 ? n : null;
}

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function findRows(lawdb: Lawdb, law: string): LawVersionRow[] {
  let rows = lawdb.findLawVersions(law);
  for (const name of lawNameCandidates(law)) {
    if (rows.length > 0) break;
    rows = lawdb.findLawVersions(name);
  }
  return rows;
}

/**
 * 转介与例外用语（第 61 批，D-259；外部评估 R3 体系解释一节）：条文里有“法律另有规定的除外 / 依照其规定 / 参照适用 / 适用……的规定 / 但是”
 * 这类用语时，单看这一条下不了结论——要么有特别规定优先，要么要按被转介的条文判断，要么有但书例外。在取条文的返回里点出来，
 * 让助手先查被转介或可能优先的规定、核对但书是否适用，再写论点（复核也按“条件遗漏”查）。纯函数。
 */
export const REFERRAL_NOTE = "这一条有转介或例外用语（见 referral）：先查被转介的规定或可能优先适用的特别规定、核对但书情形是否排除本案，再据以下结论；论点里写明查了什么、为什么仍适用这一条";
const REFERRAL_CUES: readonly { re: RegExp; label: string }[] = [
  { re: /(?:法律|行政法规|法律、行政法规)另有规定的?(?:，依照其规定|除外)?|另有规定的除外|另有约定的除外|另有约定的，按照其约定/, label: "另有规定或约定的除外（须查特别规定或合同约定）" },
  { re: /依照其规定|依照[^。；]{1,30}的规定(?:处理|执行|办理)?/, label: "依照其他规定（须取被转介的条文）" },
  { re: /参照适用|参照[^。；]{1,30}(?:的)?(?:有关)?规定/, label: "参照适用（须取被参照的规定并说明相似之处）" },
  { re: /适用本法[^。；]{0,10}(?:编|章|节)?(?:的)?(?:有关)?规定|适用[^。；]{1,20}(?:的)?(?:有关)?规定/, label: "适用其他规定（须取被指向的条文）" },
  { re: /但是[^。；]{2,}|但[^。；]{0,4}(?:除外|不在此限)/, label: "但书例外（须核对本案是否属于例外情形）" },
];
export function referralCues(text: string): string[] {
  return REFERRAL_CUES.filter((c) => c.re.test(text)).map((c) => c.label);
}

/**
 * 内置法规库查不到时往哪里去（第 78 批 A/B/C 对照：库外法律、旧版本、类案由本所订阅数据库补，内置库不删）。
 * 没连接数据库时 prodb.query 不在工具列表里，助手照后半句办。
 */
const PRODB_HINT = "本所已连接订阅数据库（北大法宝、威科先行）的，用 prodb.query 取官方原文（旧版在法规名称里写版本，如“公司法(2018修正)”）；没有连接的，须律师查官方文本核对";

export function lawGetArticle(lawdb: Lawdb, params: LawGetArticleParams): LawArticleResult {
  const law = typeof params?.law === "string" ? params.law.trim() : "";
  if (!law) throw new DomainError("validation", "law.get_article 需要 law（法名或简称）", 422);
  // “第一百二十条之一”这类条号（v9.4 复核 Q1-05）：法规库按整数条号存储，不能取；如实说明，不报“写法不对”——否则模型会改传 120、拿到别的条文
  if (typeof params.article === "string" && /之[一二三四五六七八九十]+\s*$/.test(params.article.replace(/[款项目]$/, "").trim())) {
    return { found: false, reason: "article_suffix_unsupported", as_of: params.as_of ?? localToday(), note: "该条为“之 N”条，法规库按整数条号存储，不提供文本：须律师查官方文本核对；不要改用主条号代替", checked_at: new Date().toISOString() };
  }
  const articleNo = parseArticleNo(params.article);
  if (articleNo === null) throw new DomainError("validation", "law.get_article 的 article 须为条号整数或“第五百八十五条”这类写法", 422);
  const asOf = params.as_of ?? localToday();
  // 真实日期才收（v9.4 复核 Q1-06：原来 2026-13-45 也能过，按字符串比较选版本）
  const asOfDate = new Date(`${asOf}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(asOfDate.getTime()) || asOfDate.toISOString().slice(0, 10) !== asOf) throw new DomainError("validation", "law.get_article 的 as_of 须为真实日期 YYYY-MM-DD", 422);
  const checkedAt = new Date().toISOString();
  const rows = findRows(lawdb, law);
  if (rows.length === 0) {
    return { found: false, reason: "law_not_in_lawdb", article_no: articleNo, as_of: asOf, note: `法规库未收录该法源：不提供条文文本。${PRODB_HINT}`, checked_at: checkedAt };
  }
  const v = versionAt(rows, asOf);
  if (!v) {
    return {
      found: false,
      reason: "no_applicable_version",
      law_name: rows[0]!.law_name,
      article_no: articleNo,
      as_of: asOf,
      note: `法规库内该法在 ${asOf} 没有适用版本（库内版本施行日：${rows.map((r) => r.effective).join("、")}）。要旧版原文的，${PRODB_HINT}`,
      checked_at: checkedAt,
    };
  }
  const base = {
    law_name: v.law_name,
    // 第 65 批（V39，外部第二轮评估 R1 conflict-resolution / legal-norm-validity-check）：位阶（法律 / 行政法规 / 司法解释 / 部门规章 / 司法指导性文件），
    // 法规库一直有这个字段却没交出去——“上位法优于下位法”“违反规章不当然导致合同无效”“会议纪要不作裁判依据”都要先知道位阶
    ...(v.law_level ? { level: v.law_level } : {}),
    lsv_id: v.lsv_id,
    effective: v.effective,
    superseded: v.superseded,
    effectiveness: v.effectiveness,
    article_no: articleNo,
    source_license_id: v.source_license_id,
    as_of: asOf,
    checked_at: checkedAt,
  };
  if (articleNo > v.total_articles) {
    return { found: false, reason: "article_not_exist", ...base, note: `该版本共 ${v.total_articles} 条，第 ${articleNo} 条不存在` };
  }
  const text = lawdb.getArticle(v.lsv_id, articleNo);
  if (text === null) {
    // V32 法规目录：只登记了名称、施行日与总条数的规范，如实说“这一条存在，但正文没收”
    const meta = lawdb.getSource(v.source_license_id)?.reliability === "official_metadata_only";
    return {
      found: false,
      reason: "text_not_collected",
      ...base,
      note: meta
        ? `这部规范在法规目录里只登记了名称、施行日与总条数（共 ${v.total_articles} 条，官方出处），没有收正文：第 ${articleNo} 条存在，内容须律师查官方文本核对，不要凭记忆写条文内容`
        : "条号存在，但法规库尚未采集该条正文：不提供文本，须律师查官方文本核对",
    };
  }
  // 引用原文与送入模型上下文两个动作都要来源授权（Source Registry §2.2；Lawdb.getArticle 注释：送模型前须 assertAction model）
  lawdb.assertAction(v.source_license_id, "quote");
  lawdb.assertAction(v.source_license_id, "model");
  const reliability = lawdb.getSource(v.source_license_id)?.reliability ?? "";
  // V16 第 41 批：合读提示（这一条被别的文件限定、须一并读）与不分条文件（批复等，本条即全文）
  const readWith = lawdb.articleNotes(v.lsv_id, articleNo);
  const whole = lawdb.isWholeText(v.lsv_id);
  return {
    found: true,
    ...base,
    text,
    reliability,
    license_note: lawdb.licenseNoteOf(v.source_license_id),
    ...(readWith.length > 0 ? { read_with: readWith, read_with_note: "这一条须与 read_with 列出的文件合读：先取那份文件核对，再下结论；交付件里引用这一条时一并写明" } : {}),
    ...(whole ? { whole_text: true } : {}),
    ...((): { referral?: string[]; referral_note?: string } => {
      const r = referralCues(text);
      return r.length > 0 ? { referral: r, referral_note: REFERRAL_NOTE } : {};
    })(),
    // 第 65 批（D-283）：司法解释正文里嵌着母法修正前的旧条号——照抄进文书前先换成现行条号
    ...((): { embedded_ref_note?: string } => {
      const n = embeddedRefNote(v.law_id, articleNo);
      return n ? { embedded_ref_note: `${n}：引用本条内容时，母法条号写现行条号，不照抄本条里的旧号` } : {};
    })(),
    note:
      reliability === "demo_seed"
        ? "演示数据（reliability=demo_seed），不得作为正式引用；正式引用以官方公报文本为准"
        : reliability === "inferred_from_amendment_decision"
          ? "依据修改决定推定的条文（修正本逐字全文待采集，见 license_note）：正式引用前须对照官方文本；是否支持结论由律师比对判断"
          : whole
          ? "该文件不分条，以上即全文（法规库采集原文）：引用时写文件名称与文号，不写条号；是否支持结论由律师比对判断"
          : "法规库采集原文；是否支持结论由律师比对判断（本工具不判支持）",
  };
}

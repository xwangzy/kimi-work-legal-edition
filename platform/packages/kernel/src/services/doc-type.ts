/**
 * 一份文书是什么类型（V55 可维护性复评 D-460）：确定性核对原先只按文件名认，律师或 AI 把“民事答辩状”存成“锐川案_终稿”，
 * 整组规则就不查了。现在三处来源依次取：文件名里写明的文书名 → 文书自己的标题 → 这次任务登记的主交付物（方法声明的那一份）。
 * “合同”“协议”“通知”这类泛词不算写明：案名里几乎都有（“锐川买卖合同纠纷案_终稿”），标题写着文书名的以标题为准。
 * 核对规则一律用 typedName(doc)，不直接看 filename；给律师看的、作标识用的仍是 filename。
 */
import type { KernelDb } from "../db.ts";
import { LIVE_ARTIFACT } from "./attempt-supersede.ts";

/** 能认出类型的文书名（对外文书、内部文书、附件）。 */
const DOC_WORD =
  /答辩(?:状|书|意见)|起诉状|反诉状|上诉状|申请书|异议书|代理(?:词|意见)|质证意见|律师函|催告函|告知函|意见书|审查意见|备忘录|证据(?:目录|清单)|核对清单|核对表|待办清单|明细|测算|对照表|台账|纪要|汇报|报告|提纲|说明|决议|通知|协议|合同|承诺书|复核意见|摘要|应对方案|风险评估|审阅表|清单/;

/** 写在文件名里就能定下类型的文书名；其余（合同、协议、通知、说明……）只是泛词。 */
const SURE =
  /答辩(?:状|书|意见)|起诉状|反诉状|上诉状|申请书|异议书|代理(?:词|意见)|质证意见|律师函|催告函|告知函|意见书|审查意见|备忘录|证据(?:目录|清单)|核对(?:清单|表)|待办清单|对照表|承诺书|复核意见|应对方案|风险评估/;
/** 去掉案名里的“买卖合同纠纷”“合作协议一案”。 */
const caseless = (f: string): string => f.replace(/(?:合同|协议)[^_\-\s，。]{0,6}?(?:纠纷|争议|之诉|一案)/g, "");
/** 文件名自己写明了是什么文书。 */
export const nameTells = (filename: string): boolean => SURE.test(caseless(filename));
const nameHints = (filename: string): boolean => DOC_WORD.test(caseless(filename));

export interface TypedDoc {
  filename: string;
  /** 文件名认不出类型时补上的类型名（来自标题或任务登记）。 */
  docType?: string;
  /** 标题写明的是另一种文书：只按标题认，不看文件名。 */
  byTitle?: boolean;
}

/** 给律师的核对清单：助手有时叫“复核与提交清单”“递交前待办清单”，一样要查。证据清单、问题清单不是。 */
export const CHECKLIST = /核对(?:清单|表)|(?:复核|核对|提交|递交|待办)[^。；《》]{0,8}清单/;

/** 去掉“（草稿）”“（附件）”与扩展名，只留文书名。 */
export const plainOutput = (o: string): string => o.replace(/（[^）]*）/g, "").replace(/\.[a-z0-9]+$/i, "").trim();

/** 标题行能不能当类型用：短、以文书名收尾（“关于……的质证意见”“民事答辩状”），正文里的一句话不算。 */
export function typeFromTitle(title: string | null | undefined): string | null {
  const t = (title ?? "").replace(/[\s　*#《》]/g, "").replace(/[（(][^）)]*[）)]$/, "");
  if (!t || t.length > 40 || /[。；，,;]/.test(t) || /^案由/.test(t)) return null;
  const m = new RegExp(`(?:${DOC_WORD.source})$`).exec(t);
  return m ? t : null;
}

/** 诉讼与仲裁文书的正文标题：同时出现案名（“甲与乙买卖合同”）、附件提示（“附证据目录”）时，以它为准。 */
const PLEADING = /(?:答辩(?:状|书|意见)|起诉状|反诉状|上诉状|申请书|异议书|代理(?:词|意见)|质证意见)$/;
/** 开头几行里哪一行是标题：与文件名写明的文书名一致的优先，其次诉讼文书，再其次写明的文书名。 */
export function titleOf(lines: readonly string[], filename = ""): string | null {
  const ts = lines.map(typeFromTitle).filter((t): t is string => t !== null);
  const own = caseless(filename).match(new RegExp(SURE.source, "g")) ?? [];
  return ts.find((t) => own.some((w) => t.endsWith(w))) ?? ts.find((t) => PLEADING.test(t)) ?? ts.find((t) => SURE.test(t)) ?? ts[0] ?? null;
}

/** 材料的类型名：文件名 + 开头几行里的标题（客户常把起诉状存成“扫描件1”）。 */
export function typedMaterial<T extends { filename: string; content: string }>(m: T): T & TypedDoc {
  if (nameTells(m.filename)) return m;
  const t = titleOf(m.content.slice(0, 400).split("\n").slice(0, 6));
  // 文件名有泛词的（“设备买卖合同”），只有标题写明是另一种文书才改认
  return t && (SURE.test(t) || !nameHints(m.filename)) ? { ...m, docType: t } : m;
}

/** 文件名写着一种文书、Word 自己的标题写着另一种（“对起诉状的回应_终稿”标题是“民事答辩状”）：以标题为准。返回标题。 */
export function titleOverrides(filename: string, title: string | null | undefined): string | null {
  const t = typeFromTitle(title);
  const tail = t && new RegExp(`(?:${SURE.source})$`).exec(t)?.[0];
  if (!t || !tail) return null;
  const inName = caseless(filename).replace(/\.[a-z0-9]+$/i, "").match(new RegExp(SURE.source, "g")) ?? [];
  return inName.length > 0 && inName.some((w) => !t.includes(w)) ? t : null;
}

/** 给本次任务的成果补上类型：标题认得出的用标题；只剩一份 Word 认不出、任务又登记了主交付物的，就是那一份。 */
export function assignDocTypes<T extends { filename: string; kind: "docx" | "xlsx"; title?: string }>(docs: readonly T[], primary: string | null): (T & TypedDoc)[] {
  const named = docs.map((d): T & TypedDoc => {
    const other = d.kind === "docx" ? titleOverrides(d.filename, d.title) : null;
    if (other) return { ...d, docType: other, byTitle: true };
    if (nameTells(d.filename)) return d;
    const t = typeFromTitle(d.title);
    return t && (SURE.test(t) || !nameHints(d.filename)) ? { ...d, docType: t } : d;
  });
  const kind = primary && /\.docx/i.test(primary) ? "docx" : primary && /\.xlsx/i.test(primary) ? "xlsx" : null;
  if (!primary || !kind) return named;
  const type = plainOutput(primary);
  const unknown = named.filter((d) => d.kind === kind && !d.docType && !nameHints(d.filename));
  const has = named.some((d) => d.kind === kind && typedName(d).includes(type));
  return unknown.length === 1 && !has ? named.map((d) => (d === unknown[0] ? { ...d, docType: type } : d)) : named;
}

/** 认类型用的名字：文件名后面接上补认的类型。 */
export const typedName = (d: TypedDoc): string => (d.docType ? (d.byTitle ? d.docType : `${d.filename} ${d.docType}`) : d.filename);

/** 任务登记的主交付物（方法声明的那一份）；读不出的返回 null。 */
export function primaryOfRun(db: KernelDb, runId: string | null): string | null {
  if (!runId) return null;
  try {
    const p = (JSON.parse(db.get<{ s: string | null }>(`SELECT input_snapshot AS s FROM runs WHERE run_id = ?`, [runId])?.s ?? "{}") as { skill_primary_output?: unknown }).skill_primary_output;
    return typeof p === "string" ? p : null;
  } catch {
    return null;
  }
}

/**
 * 一份 Word 成果按什么文书查（签发页、对外导出、学习的适用范围）：文件名写明的用文件名，否则看正文开头的标题，再看任务登记的主交付物。
 * 返回可以交给 docTypeOf 的名字。
 */
export function docNameOf(db: KernelDb, art: { filename: string; run_id: string | null; matter_id: string }, heads: readonly string[]): string {
  const title = titleOf(heads.filter((t) => t.trim()).slice(0, 3), art.filename) ?? "";
  // 文件名后面常带“_客户汇报版”“_按提纲修改”，里面也有文书名：标题写明了就只看标题
  if (nameTells(art.filename)) return SURE.test(title) ? `${title}.docx` : art.filename;
  const others = art.run_id
    ? db.all<{ f: string }>(`SELECT DISTINCT filename AS f FROM artifact_versions WHERE run_id = ? AND matter_id = ? AND filename <> ? AND LOWER(filename) LIKE '%.docx' AND ${LIVE_ARTIFACT}`, [art.run_id, art.matter_id, art.filename]).map((x) => ({ filename: x.f, kind: "docx" as const }))
    : [];
  const me = assignDocTypes([{ filename: art.filename, kind: "docx" as const, title }, ...others], primaryOfRun(db, art.run_id))[0]!;
  return me.docType ? `${me.docType}.docx` : art.filename;
}

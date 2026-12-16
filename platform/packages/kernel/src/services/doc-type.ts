/**
 * 一份文书是什么类型（V55 可维护性复评 D-460）：确定性核对原先只按文件名认，律师或 AI 把“民事答辩状”存成“锐川案_终稿”，
 * 整组规则就不查了。现在三处来源依次取：文件名里写明的 → 文书自己的标题 → 这次任务登记的主交付物（方法声明的那一份）。
 * 核对规则一律用 typedName(doc)，不直接看 filename；给律师看的、作标识用的仍是 filename。
 */

/** 能认出类型的文书名（对外文书、内部文书、附件）。 */
const DOC_WORD =
  /答辩(?:状|书|意见)|起诉状|反诉状|上诉状|申请书|异议书|代理词|质证意见|律师函|催告函|告知函|意见书|审查意见|备忘录|证据(?:目录|清单)|核对清单|核对表|待办清单|明细|测算|对照表|台账|纪要|汇报|报告|提纲|说明|决议|通知|协议|合同|承诺书|复核意见|摘要|应对方案|风险评估|审阅表|清单/;

export interface TypedDoc {
  filename: string;
  /** 文件名认不出类型时补上的类型名（来自标题或任务登记）。 */
  docType?: string;
}

/** 去掉“（草稿）”“（附件）”与扩展名，只留文书名。 */
export const plainOutput = (o: string): string => o.replace(/（[^）]*）/g, "").replace(/\.[a-z0-9]+$/i, "").trim();

/** 标题行能不能当类型用：短、以文书名收尾（“关于……的质证意见”“民事答辩状”），正文里的一句话不算。 */
export function typeFromTitle(title: string | null | undefined): string | null {
  const t = (title ?? "").replace(/[\s　*#《》]/g, "").replace(/[（(][^）)]*[）)]$/, "");
  if (!t || t.length > 40 || /[。；，,;]/.test(t)) return null;
  const m = new RegExp(`(?:${DOC_WORD.source})$`).exec(t);
  return m ? t : null;
}

/** 材料的类型名：文件名 + 开头几行里的标题（客户常把起诉状存成“扫描件1”）。 */
export function typedMaterial<T extends { filename: string; content: string }>(m: T): T & TypedDoc {
  if (DOC_WORD.test(m.filename)) return m;
  for (const line of m.content.slice(0, 400).split("\n").slice(0, 6)) {
    const t = typeFromTitle(line);
    if (t) return { ...m, docType: t };
  }
  return m;
}

/** 给本次任务的成果补上类型：标题认得出的用标题；只剩一份 Word 认不出、任务又登记了主交付物的，就是那一份。 */
export function assignDocTypes<T extends { filename: string; kind: "docx" | "xlsx"; title?: string }>(docs: readonly T[], primary: string | null): (T & TypedDoc)[] {
  const named = docs.map((d): T & TypedDoc => {
    if (DOC_WORD.test(d.filename)) return d;
    const t = typeFromTitle(d.title);
    return t ? { ...d, docType: t } : d;
  });
  const kind = primary && /\.docx/i.test(primary) ? "docx" : primary && /\.xlsx/i.test(primary) ? "xlsx" : null;
  if (!primary || !kind) return named;
  const type = plainOutput(primary);
  const unknown = named.filter((d) => d.kind === kind && !d.docType && !DOC_WORD.test(d.filename));
  const has = named.some((d) => d.kind === kind && typedName(d).includes(type));
  return unknown.length === 1 && !has ? named.map((d) => (d === unknown[0] ? { ...d, docType: type } : d)) : named;
}

/** 认类型用的名字：文件名后面接上补认的类型。 */
export const typedName = (d: TypedDoc): string => (d.docType ? `${d.filename} ${d.docType}` : d.filename);

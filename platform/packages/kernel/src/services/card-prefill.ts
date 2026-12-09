/**
 * 第 78 批：开始面板“AI 读材料预填”——律师勾好材料后，AI 从材料里摘出卡片各栏的值，每一栏带出处（哪份材料、原文摘句）；
 * 律师只需选立场、核对事实、改不对的再开始。
 *
 * 原则：
 * - 只填空栏、只建议：界面只填律师还没填的栏，填进去的都标“AI 预填 · 出自《X》”，律师改过即去掉标记；不替律师选立场（我方地位、委托方之类的栏不预填）。
 * - 每一栏都要能在原文里找到：模型给出的摘句在本机逐字核对（空白、全半角标点归一后），找不到的标“原文里没找到，请核对”并降为低把握；
 *   单选只收选项里有的；日期规范为 YYYY-MM-DD。
 * - 出站与任务同一条路：材料文字在本机按事项令牌化（当事人、证件、账户、联系方式换代号），经出站闸门（事项的四项依据、数据级别、模型端点同样核），
 *   回来的结果在本机还原真名。去向记录、用量照常记账（run_id 为预填编号 pfl_…）。
 */
export interface PrefillField {
  key: string;
  label: string;
  kind: "select" | "text" | "long" | "date" | "multi" | "list";
  options?: string[];
  placeholder?: string;
  help?: string;
}

export interface PrefillDoc {
  filename: string;
  text: string;
}

export interface PrefillValue {
  key: string;
  value: string | string[];
  /** 出处：材料序号（从 0 起）与文件名；没有出处为 null。 */
  source: { doc: number; filename: string; quote: string } | null;
  confidence: "high" | "medium" | "low";
  /** 摘句在原文里逐字找到了。 */
  verified: boolean;
  /** 给律师的一句提醒（没找到原文、只是推断等）。 */
  note: string | null;
}

/** 立场类的栏不预填（律师选）。 */
export const STANCE_KEYS = new Set(["side", "stance", "role", "client_side", "position", "我方地位"]);
export const PREFILL_DOC_CHARS = 15_000;
export const PREFILL_TOTAL_CHARS = 60_000;
export const PREFILL_MAX_DOCS = 12;

/**
 * 12-09 走查：去哪个法院起诉、按什么管辖也是律师拿主意——合同争议条款只是线索（是否专属管辖、约定是否有效要律师判断）。
 * 真实预填曾把“乙方住所地人民法院”“协议管辖”填进起诉状卡，而本案是建设工程、按不动产专属管辖。原审法院之类的事实栏不受影响。
 */
export const DECISION_LABEL_RE = /拟受理法院|受诉法院|管辖法院|管辖依据|拟申请的仲裁机构|向哪个法院/;

export function prefillableFields(fields: readonly PrefillField[]): PrefillField[] {
  return fields.filter((f) => !STANCE_KEYS.has(f.key) && !/我方地位|立场|代理哪一方|委托方是/.test(f.label) && !DECISION_LABEL_RE.test(f.label));
}

/** 材料截取：每份至多 15,000 字、合计至多 60,000 字（超出的写明截断，模型据此不臆测后文）。 */
export function clipDocs(docs: readonly PrefillDoc[]): { docs: PrefillDoc[]; clipped: boolean } {
  let left = PREFILL_TOTAL_CHARS;
  let clipped = false;
  const out: PrefillDoc[] = [];
  for (const d of docs.slice(0, PREFILL_MAX_DOCS)) {
    if (left <= 0) {
      clipped = true;
      break;
    }
    const n = Math.min(PREFILL_DOC_CHARS, left, d.text.length);
    if (n < d.text.length) clipped = true;
    out.push({ filename: d.filename, text: d.text.slice(0, n) });
    left -= n;
  }
  if (docs.length > PREFILL_MAX_DOCS) clipped = true;
  return { docs: out, clipped };
}

export function prefillMessages(cardTitle: string, fields: readonly PrefillField[], docs: readonly PrefillDoc[]): { system: string; user: string } {
  const spec = fields.map((f) => {
    const kind =
      f.kind === "select"
        ? `单选，只能从这些选项里选一个：${(f.options ?? []).join(" / ")}`
        : f.kind === "date"
          ? "日期，写成 YYYY-MM-DD"
          : f.kind === "list"
            ? "逐项（数组，每项一句）"
            : f.kind === "multi"
              ? `多选（数组）${f.options?.length ? `，只能从这些选项里选：${f.options.join(" / ")}` : ""}`
              : f.kind === "long"
                ? "一段文字（至多 400 字）"
                : "一句话（至多 80 字）";
    return `- ${f.key}｜${f.label}｜${kind}${f.help ? `｜说明：${f.help}` : ""}`;
  });
  const system = [
    "你是律师助理，只做一件事：从给定材料里摘出开始一项法律工作所需的事实，填进表格。",
    "规则：",
    "1) 只填材料里明确写着的内容；材料里没有的栏不要填，不推测、不补全、不写常识。",
    "2) 每一栏都要给出处：材料编号（从 0 开始）和能直接支持这个值的原文摘句（逐字照抄，20～80 字，不改写、不加省略号）。",
    "3) 单选、多选只能用给定选项的原文；日期写成 YYYY-MM-DD；金额照原文写明币种与单位。",
    "4) 不判断我方立场、不评价胜诉可能、不给法律意见。",
    "4a) 要律师拿主意的栏（这次要对方做什么、给多少天期限、去哪个法院、按什么管辖、我方目标、总体意见、策略取舍之类）不要拿旧文件里的说法来填——旧函件、旧意见里写过不等于这次也这么定；只有材料写明这一次就要这样（如客户指示、委托书）才填。",
    "5) 把握：原文直接写明为 high；需要把两处原文合起来才能得出为 medium；其余为 low。",
    "6) 只输出一个 JSON 对象，不要其他文字：{\"fields\":[{\"key\":\"…\",\"value\":\"…或[…]\",\"doc\":0,\"quote\":\"…\",\"confidence\":\"high|medium|low\"}]}",
  ].join("\n");
  const user = [
    `工作：${cardTitle}`,
    "要填的栏（key｜名称｜格式）：",
    ...spec,
    "",
    "材料：",
    ...docs.map((d, i) => `【材料 ${i}：${d.filename}】\n${d.text}`),
  ].join("\n");
  return { system, user };
}

/** 逐字核对用的归一：去空白、全角转半角、统一引号与破折号。 */
export function normForQuote(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[\s　]+/g, "")
    .replace(/[“”«»「」『』]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–－]/g, "-")
    .replace(/…+|\.{3,}/g, "");
}

function parseJsonLoose(raw: string): unknown {
  const t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(t.slice(a, b + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normDate(v: string): string | null {
  const m = /(\d{4})\s*[-年./]\s*(\d{1,2})\s*[-月./]\s*(\d{1,2})/.exec(v);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 解析模型回复并在本机核对：只留认得的栏、合规的值；摘句逐字找不到即标出。docs 为还原真名后的原文。 */
export function verifyPrefill(raw: string, fields: readonly PrefillField[], docs: readonly PrefillDoc[]): PrefillValue[] {
  const obj = parseJsonLoose(raw) as { fields?: unknown } | null;
  const list = Array.isArray(obj?.fields) ? (obj!.fields as Record<string, unknown>[]) : [];
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const normDocs = docs.map((d) => normForQuote(d.text));
  const out: PrefillValue[] = [];
  const seen = new Set<string>();
  for (const it of list) {
    const f = byKey.get(String(it?.key ?? ""));
    if (!f || seen.has(f.key)) continue;
    let value: string | string[] | null = null;
    const rv = it.value;
    if (f.kind === "list" || f.kind === "multi") {
      const arr = (Array.isArray(rv) ? rv : typeof rv === "string" ? rv.split(/\n+/) : []).map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, 20);
      const ok = f.kind === "multi" && f.options?.length ? arr.filter((x) => f.options!.includes(x)) : arr;
      value = ok.length > 0 ? ok.map((x) => x.slice(0, 400)) : null;
    } else {
      const s = String(Array.isArray(rv) ? rv.join("；") : (rv ?? "")).trim();
      if (!s) value = null;
      else if (f.kind === "select") value = f.options?.includes(s) ? s : null;
      else if (f.kind === "date") value = normDate(s);
      else value = s.slice(0, f.kind === "long" ? 1200 : 200);
    }
    if (value == null) continue;
    seen.add(f.key);
    const di = Number(it.doc);
    const quote = String(it.quote ?? "").trim().slice(0, 300);
    const docOk = Number.isInteger(di) && di >= 0 && di < docs.length;
    const nq = normForQuote(quote);
    // 摘句先在模型说的那份里找，找不到再在其他材料里找（模型常把序号写错）
    let found = -1;
    if (nq.length >= 4) {
      if (docOk && normDocs[di]!.includes(nq)) found = di;
      else found = normDocs.findIndex((t) => t.includes(nq));
    }
    const conf0 = it.confidence === "high" || it.confidence === "medium" ? (it.confidence as "high" | "medium") : "low";
    const verified = found >= 0;
    out.push({
      key: f.key,
      value,
      source: verified ? { doc: found, filename: docs[found]!.filename, quote } : docOk && quote ? { doc: di, filename: docs[di]!.filename, quote } : null,
      confidence: verified ? conf0 : "low",
      verified,
      note: verified ? (conf0 === "low" ? "AI 把握不大，请核对" : null) : "原文里没找到这句话，请核对后再用",
    });
  }
  return out;
}

/**
 * OCR 认不准的字与关键字段校验（第 79 批）。只在本机、不调模型，结果随页文本存下，供：
 * 材料片段读取时一并告诉助手、事实引文压到这些字时提醒律师对照原件、案卷“读取情况”列出。
 *
 * 门槛由两套真实尽调案例 47 页基准标定（逐字概率与人工参考文本对齐）：
 *   概率 < 0.5 的字错的占 55%～100%；0.6～0.8 约 25%；≥ 0.97 约 5%（多为表格阅读顺序造成的对齐噪声）。
 * 所以：关键字段里的字（数字、大写数字、与数字相邻的年月日元）< 0.8 记“认不准”；其他字 < 0.5 才记；标点、页码行不记。
 * 关键字段校验是确定性规则：身份证号与统一社会信用代码校验位、日期是否存在、大写金额里有没有非大写数字的字、
 * 大写金额与紧挨着的小写金额是否相等。校验不过不改原文（不替律师“纠正”），只标出来。
 */

export interface UncertainSpan {
  /** 在本页文本里的字符区间（左闭右开，按 JS 字符串下标）。 */
  start: number;
  end: number;
  /** 认不准的字（连续的合成一段）。 */
  text: string;
  /** 前后各几个字，便于律师在原件上找到。 */
  context: string;
  minP: number;
  /** 关键字段（金额、日期、编号）里的字。 */
  key: boolean;
  /** 关键字段校验不过的说明（来自 keyFieldIssues）；认不准的字没有这一项。 */
  issue?: string;
}

export interface CharProb {
  c: string;
  p: number;
}

export const UNCERTAIN_KEY_BELOW = 0.8;
export const UNCERTAIN_ANY_BELOW = 0.5;
const KEY_CHAR = /[0-9零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿圆角分整]/;
const KEY_NEAR = /[0-9零〇壹贰叁肆伍陆柒捌玖拾]/;
const WORD = /[\p{L}\p{N}]/u;

/**
 * 在一行里找认不准的字。chars 与 lineText 逐字对应（识别结果原样拼成的文字）；offset 是这一行在页文本里的起点。
 */
export function uncertainInLine(chars: CharProb[], lineText: string, offset: number): UncertainSpan[] {
  if (chars.map((c) => c.c).join("") !== lineText) return [];
  // 页码行、只有几个字的行不记
  if (lineText.replace(/[^\p{L}\p{N}]/gu, "").length <= 3) return [];
  const flags = chars.map((ch, i) => {
    if (!WORD.test(ch.c)) return null;
    const near = chars.slice(Math.max(0, i - 2), i + 3).map((x) => x.c).join("");
    const key = KEY_CHAR.test(ch.c) || (/[年月日元号]/.test(ch.c) && KEY_NEAR.test(near));
    if ((key && ch.p < UNCERTAIN_KEY_BELOW) || ch.p < UNCERTAIN_ANY_BELOW) return { key, p: ch.p };
    return null;
  });
  const pos: number[] = [];
  let acc = 0;
  for (const ch of chars) { pos.push(acc); acc += ch.c.length; }
  const out: UncertainSpan[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (!flags[i]) continue;
    let j = i;
    while (j + 1 < chars.length && flags[j + 1]) j++;
    const s = pos[i]!, e = pos[j]! + chars[j]!.c.length;
    const seg = flags.slice(i, j + 1) as { key: boolean; p: number }[];
    out.push({
      start: offset + s,
      end: offset + e,
      text: lineText.slice(s, e),
      context: lineText.slice(Math.max(0, s - 6), Math.min(lineText.length, e + 6)),
      minP: Math.min(...seg.map((x) => x.p)),
      key: seg.some((x) => x.key),
    });
    i = j;
  }
  return out;
}

// —— 关键字段校验 ——

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECK = "10X98765432";
/** 18 位公民身份号码校验位（GB 11643）。 */
export function idNumberValid(id: string): boolean {
  if (!/^\d{17}[\dXx]$/.test(id)) return false;
  const sum = ID_WEIGHTS.reduce((n, w, i) => n + w * Number(id[i]), 0);
  return ID_CHECK[sum % 11] === id[17]!.toUpperCase();
}

const USCC_CHARS = "0123456789ABCDEFGHJKLMNPQRTUWXY";
const USCC_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
/** 统一社会信用代码校验位（GB 32100）。 */
export function creditCodeValid(code: string): boolean {
  const c = code.toUpperCase();
  if (!/^[0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10}$/.test(c)) return false;
  const sum = USCC_WEIGHTS.reduce((n, w, i) => n + w * USCC_CHARS.indexOf(c[i]!), 0);
  const check = (31 - (sum % 31)) % 31;
  return USCC_CHARS[check] === c[17];
}

const CN_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 壹: 1, 贰: 2, 叁: 3, 肆: 4, 伍: 5, 陆: 6, 柒: 7, 捌: 8, 玖: 9 };
const CN_UNIT: Record<string, number> = { 拾: 10, 佰: 100, 仟: 1000 };
/** 大写金额转数值（元）；不是合法大写写法返回 null。 */
export function parseCnAmount(s: string): number | null {
  const t = s.replace(/[整正]$/, "").replace(/^人民币/, "");
  if (!t || /[^零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿元圆角分]/.test(t)) return null;
  let yuanPart = t, jiao = 0, fen = 0;
  const m = /^(.*?)[元圆](.*)$/.exec(t);
  if (m) {
    yuanPart = m[1]!;
    const rest = m[2]!;
    const j = /([零壹贰叁肆伍陆柒捌玖])角/.exec(rest);
    const f = /([零壹贰叁肆伍陆柒捌玖])分/.exec(rest);
    if (j) jiao = CN_DIGIT[j[1]!]!;
    if (f) fen = CN_DIGIT[f[1]!]!;
  } else if (/[角分]/.test(t)) {
    yuanPart = "";
    const j = /([壹贰叁肆伍陆柒捌玖])角/.exec(t);
    const f = /([壹贰叁肆伍陆柒捌玖])分/.exec(t);
    if (j) jiao = CN_DIGIT[j[1]!]!;
    if (f) fen = CN_DIGIT[f[1]!]!;
  }
  let total = 0, section = 0, num = 0;
  for (const ch of yuanPart) {
    if (ch in CN_DIGIT) num = CN_DIGIT[ch]!;
    else if (ch in CN_UNIT) { section += (num || 1) * CN_UNIT[ch]!; num = 0; }
    else if (ch === "万") { total += (section + num) * 10_000; section = 0; num = 0; }
    else if (ch === "亿") { total = (total + section + num) * 100_000_000; section = 0; num = 0; }
    else return null;
  }
  total += section + num;
  return Math.round((total + jiao / 10 + fen / 100) * 100) / 100;
}

/** 大写金额里常被认错的字（形近）：只用于说明，不改原文。 */
const CN_LOOKALIKE: Record<string, string> = { 任: "仟", 什: "仟", 千: "仟", 百: "佰", 十: "拾", 合: "拾", 园: "元", 参: "叁", 陸: "陆", 五: "伍", 六: "陆", 七: "柒", 八: "捌", 九: "玖", 两: "贰" };

/**
 * 读小写金额：千分位逗号（含全角）、小数点；“150.000.00”这类把千分位逗号认成点的，按逗号读并标出 dotThousands。
 * 以万为单位（wan）时小数位数不限。读不出的返回 null（不猜）。
 */
export function readLowerAmount(raw: string, wan = false): { value: number; dotThousands: boolean } | null {
  const t = raw.replace(/，/g, ",");
  // “12.345万元”：以万为单位时小数可以有三位以上
  if (wan && /^\d+(\.\d+)?$/.test(t)) return { value: Number(t), dotThousands: false };
  if (/^\d+(\.\d{1,2})?$/.test(t)) return { value: Number(t), dotThousands: false };
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(t)) return { value: Number(t.replace(/,/g, "")), dotThousands: false };
  const m = /^(\d{1,3}(?:[.,]\d{3})+)(?:\.(\d{1,2}))?$/.exec(t);
  if (m && m[1]!.includes(".")) return { value: Number(m[1]!.replace(/[.,]/g, "") + (m[2] ? `.${m[2]}` : "")), dotThousands: true };
  return null;
}

export interface KeyFieldIssue {
  start: number;
  end: number;
  text: string;
  issue: string;
}

/** 页文本里的关键字段校验。只报确定能判出来的问题。 */
export function keyFieldIssues(text: string): KeyFieldIssue[] {
  const out: KeyFieldIssue[] = [];
  // 1) 18 位身份证号
  for (const m of text.matchAll(/(?<![0-9A-Za-z])\d{17}[\dXx](?![0-9A-Za-z])/g)) {
    // 18 位全数字也可能是统一社会信用代码或银行账号：只在前面写着“身份证”“公民身份号码”“证件号”时判
    const before = text.slice(Math.max(0, m.index! - 12), m.index!);
    if (/身份证|身份号码|证件号/.test(before) && !idNumberValid(m[0])) out.push({ start: m.index!, end: m.index! + 18, text: m[0], issue: "身份证号校验位不符，可能有字认错" });
  }
  // 2) 统一社会信用代码
  for (const m of text.matchAll(/(?<![0-9A-Za-z])[0-9A-Z]{18}(?![0-9A-Za-z])/g)) {
    const before = text.slice(Math.max(0, m.index! - 14), m.index!);
    if (/信用代码|代码[:：]/.test(before) && !creditCodeValid(m[0])) out.push({ start: m.index!, end: m.index! + 18, text: m[0], issue: "统一社会信用代码校验位不符，可能有字认错" });
  }
  // 3) 日期是否存在
  for (const m of text.matchAll(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    if (y < 1949 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > dim) out.push({ start: m.index!, end: m.index! + m[0].length, text: m[0], issue: "日期不存在，可能有字认错" });
  }
  // 4) 大写金额：写着“大写”的那一段
  for (const m of text.matchAll(/大写[)）]?\s*(?:为|是)?\s*[:：]?\s*[_\s]*(人民币)?([^\s（()）;；，,。、\n|]{2,32})/g)) {
    const raw = m[2]!.replace(/_+$/, "");
    const start = m.index! + m[0].lastIndexOf(m[2]!);
    const bad = [...raw].filter((ch) => !/[零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿元圆角分整正]/.test(ch));
    if (bad.length > 0 && bad.length <= 2 && [...raw].length >= 4) {
      const hint = bad.map((b) => (CN_LOOKALIKE[b] ? `“${b}”疑为“${CN_LOOKALIKE[b]}”` : `“${b}”不是大写数字`)).join("、");
      out.push({ start, end: start + raw.length, text: raw, issue: `大写金额里${hint}` });
      continue;
    }
    const cn = parseCnAmount(raw);
    if (cn === null) continue;
    // 与之对应的小写金额（复核 #4：只认确实配对的那个，别拿前一句别的金额来比）：
    // ① 紧跟其后的括注“（小写：¥1,000.00）”；② 同一分句里前面最近的；③ 前一分句以金额收尾、本分句只有“大写”或“合计 / 即”
    // 数字连同分隔符整段取下，免得“150.000.00”被截成“00”
    const NUM = /[¥￥]?\s*(\d[\d.,，]*\d|\d)\s*(万)?元?/g;
    const after = text.slice(start + raw.length, start + raw.length + 30);
    const paren = /^\s*[（(]\s*(?:小写)?\s*[:：]?\s*(?:人民币)?\s*[¥￥]?\s*(\d[\d.,，]*\d|\d)\s*(万)?元?\s*[)）]/.exec(after);
    let last: RegExpMatchArray | null | undefined = paren;
    if (!last) {
      const before = text.slice(Math.max(0, m.index! - 40), m.index!);
      const segs = before.split(/[，；;。\n]|,(?!\d)/); // 千分位逗号不是分句
      const cur = segs[segs.length - 1]!.replace(/[（(]\s*$/, "");
      const prev = segs.length > 1 ? segs[segs.length - 2]! : "";
      const inCur = [...cur.matchAll(NUM)].filter((x) => /[¥￥元万]/.test(x[0]));
      if (inCur.length) last = inCur[inCur.length - 1];
      else if (/^\s*(?:即|计|合计|共计|总计|金额|人民币)?\s*$/.test(cur)) {
        const tail = [...prev.matchAll(NUM)].filter((x) => /[¥￥元万]/.test(x[0]) && prev.slice(x.index! + x[0].length).trim() === "");
        last = tail[tail.length - 1];
      }
    }
    if (!last) continue;
    const lower = readLowerAmount(last[1]!, !!last[2]);
    if (lower === null) continue;
    const v = lower.value * (last[2] ? 10_000 : 1);
    if (lower.dotThousands) {
      const differs = Math.abs(v - cn) > 0.005 ? `，且与大写金额（${cn.toLocaleString("en-US")} 元）不一致` : "，按逗号读与大写金额一致";
      out.push({ start, end: start + raw.length, text: raw, issue: `对应的小写金额“${last[1]}”分隔符不对（像是逗号认成了点）${differs}，可能是认错` });
    } else if (Math.abs(v - cn) > 0.005) {
      out.push({ start, end: start + raw.length, text: raw, issue: `大写金额（${cn.toLocaleString("en-US")} 元）与对应的小写金额（${v.toLocaleString("en-US")} 元）不一致，可能是认错或原件本身写错` });
    }
  }
  return out;
}

/** 页的说明：认不准的字与校验不过的字段（至多各列 5 处）。 */
export function uncertainNote(spans: UncertainSpan[]): string | undefined {
  const issues = spans.filter((s) => s.issue);
  const keys = spans.filter((s) => !s.issue && s.key);
  const others = spans.filter((s) => !s.issue && !s.key);
  const parts: string[] = [];
  if (issues.length) parts.push(`关键字段校验不过 ${issues.length} 处：${issues.slice(0, 5).map((s) => `“${s.text}”（${s.issue}）`).join("；")}`);
  if (keys.length) parts.push(`金额、日期、编号里认不准的字 ${keys.length} 处：${keys.slice(0, 5).map((s) => `“${s.context}”中的“${s.text}”`).join("；")}`);
  if (others.length) parts.push(`其他认不准的字 ${others.length} 处`);
  return parts.length ? `${parts.join("；")}——请对照原件核对` : undefined;
}

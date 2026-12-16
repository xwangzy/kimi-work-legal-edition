/**
 * 批量同类文书 · 字段表的确定性核对（V55 R-15，01 台账 R-15 验收标准）。全是纯函数，不调用模型：同一份原件、同一组值，结论永远一样。
 *
 * “一致”只有一个意思：这个值逐字（日期、金额按同一天、同一数额）在原件里找得到，而且出现在它该出现的地方。
 * 找不到、对不上、或有疑问的一律标出来，不替律师补。日期推算与金额合计由这里算，不经模型。
 */
import { idCardValid } from "@zr-legal/pseudonym";
import { calcDeadline } from "../tools/tools/deadline.ts";
import { cnToInt } from "../tools/tools/cn-numerals.ts";
import { quantitiesOf } from "./delivery-checks.ts";
import { cnAmountToNumber } from "./deliverable-check.ts";

export interface RawField {
  key: string;
  value: string;
  quote: string | null;
}
/** 律师做过的一次处理；同一字段以最后一次为准。 */
export interface FieldEdit {
  key: string;
  action: "set" | "keep" | "skip" | "drop" | "clear";
  value: string | null;
  /** keep：认可的是哪个值；之后原件重读、值变了，这次认可作废 */
  was: string | null;
  by: string;
  at: string;
  /** 这一处说的是哪一名当事人、哪一笔款（改的那一刻 AI 读到的名字 / 名目与数额；律师自己加的为空串）。重读之后次序变了，照它对到人，不照位置。 */
  whom?: string | null;
}

/**
 * ok 与原件一致；differ 原件里找不到或与原文不同；doubt 原件里有、但位置或身份有疑问；missing 该有而没有；
 * none 原件没写、也不必有；edited 律师填的；kept 有疑问、律师看过认可的；skipped 律师定了不写；calc 系统按原文算出来的。
 */
export type FieldState = "ok" | "differ" | "doubt" | "missing" | "none" | "edited" | "kept" | "skipped" | "calc";
export const OPEN_STATES: ReadonlySet<FieldState> = new Set(["differ", "doubt", "missing"]);

type Kind = "text" | "long" | "date" | "money" | "caseno";
interface Def {
  label: string;
  kind: Kind;
  /** must 一定要有；expect 通常有，没有要律师补或写明不写；free 没有就没有；own 原件里不会有，由律师填 */
  need: "must" | "expect" | "free" | "own";
}
const SCALARS: Readonly<Record<string, Def>> = {
  doc_name: { label: "文书名称", kind: "text", need: "must" },
  issuer: { label: "作出机构", kind: "text", need: "must" },
  case_no: { label: "案号", kind: "caseno", need: "must" },
  cause: { label: "案由", kind: "text", need: "free" },
  issued_on: { label: "文书日期", kind: "date", need: "expect" },
  effective_on: { label: "生效日期", kind: "date", need: "expect" },
  orders: { label: "给付主文", kind: "long", need: "must" },
  due: { label: "履行期限", kind: "text", need: "expect" },
  due_on: { label: "履行期最后一日", kind: "date", need: "free" },
  interest: { label: "利息约定", kind: "long", need: "free" },
  delay: { label: "迟延履行利息", kind: "long", need: "free" },
  paid: { label: "对方已履行", kind: "money", need: "own" },
  court: { label: "向哪个法院申请", kind: "text", need: "own" },
  clues: { label: "财产线索", kind: "long", need: "free" },
};
const PARTY: Readonly<Record<string, Def>> = {
  name: { label: "名称", kind: "text", need: "must" },
  id: { label: "证件号码", kind: "text", need: "expect" },
  address: { label: "住址", kind: "text", need: "expect" },
  rep: { label: "法定代表人", kind: "text", need: "expect" },
};
const MONEY: Readonly<Record<string, Def>> = { label: { label: "款项", kind: "text", need: "must" }, amount: { label: "金额", kind: "money", need: "must" } };
export const SCALAR_KEYS: readonly string[] = Object.keys(SCALARS);
/** 这几项律师填的是同一件事，可以一次填到还空着的各份 */
export const FILL_EMPTY_KEYS: ReadonlySet<string> = new Set(["court", "paid"]);

export interface KeyParts {
  side: "doc" | "a" | "r" | "m";
  no: number;
  sub: string;
}
export function partsOfKey(key: string): KeyParts | null {
  if (Object.hasOwn(SCALARS, key)) return { side: "doc", no: 0, sub: key };
  const m = /^([arm])([1-9]|1\d|20)\.([a-z]+)$/.exec(key);
  if (!m) return null;
  const side = m[1] as "a" | "r" | "m";
  return Object.hasOwn(side === "m" ? MONEY : PARTY, m[3]!) ? { side, no: Number(m[2]), sub: m[3]! } : null;
}
export const groupOfKey = (key: string): string | null => /^([arm](?:[1-9]|1\d|20))\b/.exec(key)?.[1] ?? null;
const defOf = (k: KeyParts): Def => (k.side === "doc" ? SCALARS[k.sub]! : k.side === "m" ? MONEY[k.sub]! : PARTY[k.sub]!);
const SIDE_LABEL = { a: "申请执行人", r: "被执行人" } as const;
export function labelOfKey(key: string): string {
  const k = partsOfKey(key);
  if (!k) return key;
  const d = defOf(k);
  return k.side === "doc" ? d.label : k.side === "m" ? (k.sub === "label" ? "款项名称" : "金额") : k.sub === "name" ? SIDE_LABEL[k.side] : `${SIDE_LABEL[k.side]}${d.label}`;
}
export const isOrg = (name: string): boolean => /(?:公司|厂|店|中心|合作社|事务所|医院|学校|银行|支行|分行|集团|协会|基金会|委员会|经营部|工作室|合伙企业|[（(][^）)]*合伙[）)]|院|局|馆|社|部|所)$/.test(name.trim());

// ─── 原件 ───

/** 逐字比对用的视图：去掉空白与表格分隔，全角字母数字与标点折成半角；每个字对应回原件里的位置。 */
export interface Source {
  raw: string;
  flat: string;
  map: number[];
}
const SKIP = /[\s|｜​﻿]/;
const fold = (c: string): string => {
  const n = c.charCodeAt(0);
  if (n >= 0xff01 && n <= 0xff5e) return String.fromCharCode(n - 0xfee0);
  return c === "“" || c === "”" ? '"' : c === "〇" || c === "○" || c === "◯" ? "〇" : c === "—" || c === "–" || c === "－" ? "-" : c;
};
export function sourceOf(raw: string): Source {
  let flat = "";
  const map: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (SKIP.test(raw[i]!)) continue;
    flat += fold(raw[i]!);
    map.push(i);
  }
  return { raw, flat, map };
}
export const flatten = (t: string): string => sourceOf(t).flat;
export interface Hit {
  start: number;
  end: number;
  /** 在比对视图里的位置 */
  at: number;
  len: number;
}
export function findIn(src: Source, needle: string, from = 0): Hit | null {
  const q = flatten(needle);
  if (!q) return null;
  const at = src.flat.indexOf(q, from);
  return at < 0 ? null : { start: src.map[at]!, end: src.map[at + q.length - 1]! + 1, at, len: q.length };
}
/** 原件没有分页时为 null。 */
export const pageAt = (raw: string, start: number): number | null => (raw.includes("\f") ? raw.slice(0, start).split("\f").length : null);

/** 原件里的这一段照原样取出来：折行接上，“一、二、”各成一行。 */
export function tidy(raw: string): string {
  return raw
    .replace(/[\f\r]/g, "\n")
    .split(/\n+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .reduce((t, line) => (t === "" ? line : /^(?:[一二三四五六七八九十]{1,3}、|[（(][一二三四五六七八九十\d]{1,3}[）)]|\d{1,2}[.、．])/.test(line) ? `${t}\n${line}` : /[A-Za-z0-9,.]$/.test(t) && /^[A-Za-z]/.test(line) ? `${t} ${line}` : t + line), "");
}
/** 一个位置所在的那一句，给律师看上下文。 */
export function sentenceAt(raw: string, start: number, end: number): string {
  const head = raw.slice(0, start).search(/[^。；;\n\f]*$/);
  const tail = /[。；;\n\f]/.exec(raw.slice(end));
  return tidy(raw.slice(Math.max(head, start - 120), tail ? Math.min(end + tail.index + 1, end + 120) : Math.min(raw.length, end + 120)));
}

// ─── 日期、金额、案号 ───

const CN_DIGITS: Readonly<Record<string, string>> = { 〇: "0", 零: "0", 一: "1", 二: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9" };
const iso = (y: number, m: number, d: number): string | null => {
  const t = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const x = new Date(`${t}T00:00:00Z`);
  return Number.isNaN(x.getTime()) || x.toISOString().slice(0, 10) !== t ? null : t;
};
export function datesIn(text: string): string[] {
  const t = flatten(text);
  const out: { at: number; v: string }[] = [];
  for (const m of t.matchAll(/(\d{4})(?:年|-|\/|\.)(\d{1,2})(?:月|-|\/|\.)(\d{1,2})(?:日|号)?/g)) {
    const v = iso(Number(m[1]), Number(m[2]), Number(m[3]));
    if (v) out.push({ at: m.index, v });
  }
  for (const m of t.matchAll(/([〇零一二三四五六七八九]{4})年([一二三四五六七八九十]{1,3})月([一二三四五六七八九十]{1,3})日/g)) {
    const y = [...m[1]!].map((c) => CN_DIGITS[c]).join("");
    const v = iso(Number(y), cnToInt(m[2]!) ?? 0, cnToInt(m[3]!) ?? 0);
    if (v) out.push({ at: m.index, v });
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.v);
}
export const dateText = (v: string): string => `${Number(v.slice(0, 4))}年${Number(v.slice(5, 7))}月${Number(v.slice(8, 10))}日`;

const CN_AMOUNT = /(?:人民币)?([零〇壹贰叁肆伍陆柒捌玖拾佰仟一二三四五六七八九十百千万亿]+[元圆](?:[零〇壹贰叁肆伍陆柒捌玖一二三四五六七八九]角)?(?:[零〇壹贰叁肆伍陆柒捌玖一二三四五六七八九]分)?)/g;
/** 文字里的金额（分）。 */
export function centsIn(text: string): number[] {
  const out: number[] = [];
  for (const q of quantitiesOf(flatten(text))) if (q.norm.endsWith("元")) out.push(Math.round(Number(q.norm.slice(0, -1)) * 100));
  for (const m of flatten(text).matchAll(CN_AMOUNT)) {
    const v = cnAmountToNumber(m[1]!);
    if (v !== null && v > 0) out.push(Math.round(v * 100));
  }
  return out;
}
/** 律师填的金额：120000、12万元、120,000.50 元都收。 */
export function parseMoney(v: string): number | null {
  const t = flatten(v).replace(/^(?:人民币|¥|￥|RMB)/i, "");
  const m = /^(\d[\d,]*(?:\.\d{1,2})?)(亿|万|千)?元?$/.exec(t);
  if (m) return Math.round(Number(m[1]!.replace(/,/g, "")) * ({ 亿: 1e8, 万: 1e4, 千: 1e3 }[m[2] ?? ""] ?? 1) * 100);
  const cn = centsIn(t);
  return cn.length === 1 ? cn[0]! : null;
}
export function moneyText(cents: number): string {
  const [i, f] = (Math.abs(cents) / 100).toFixed(2).split(".") as [string, string];
  return `${cents < 0 ? "-" : ""}${i.replace(/\B(?=(\d{3})+$)/g, ",")}${f === "00" ? "" : `.${f}`}元`;
}
const CASE_NO = /[(〔[]\d{4}[)〕\]][^\s，。；、,;:()]{2,40}?号(?:之[一二三四五六七八九十]+)?/g;
/** 文字里的案号（从年份的括号算起，比对用的写法）。 */
export const caseNosIn = (text: string): string[] => [...new Set([...flatten(text).matchAll(CASE_NO)].map((m) => m[0].replace(/[〔[]/, "(").replace(/[〕\]]/, ")")))];
const creditCode = (c: string): boolean => {
  const A = "0123456789ABCDEFGHJKLMNPQRTUWXY";
  const W = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
  const t = c.toUpperCase();
  return t.length === 18 && [...t].every((x) => A.includes(x)) && A[(31 - (W.reduce((n, w, i) => n + w * A.indexOf(t[i]!), 0) % 31)) % 31] === t[17];
};

/** 给界面与文书用的同一种写法：日期写年月日，金额带千分位，其余照原件。 */
export function shownOf(key: string, value: string): string {
  const k = partsOfKey(key);
  const kind = k ? defOf(k).kind : "text";
  if (kind === "date") return /^\d{4}-\d\d-\d\d$/.test(value) ? dateText(value) : value;
  if (kind === "money") {
    const c = parseMoney(value);
    return c === null ? value : key === "paid" && c === 0 ? "没有履行过" : moneyText(c);
  }
  return value;
}

/** 律师填的值收成存下来的写法；填得不对返回原因。 */
export function normalizeInput(key: string, value: string): { value: string } | { error: string } {
  const k = partsOfKey(key);
  if (!k) return { error: "没有这一项" };
  const d = defOf(k);
  const v = value.trim();
  if (!v) return { error: `${labelOfKey(key)}还没有填` };
  if (d.kind === "date") {
    const ds = datesIn(v);
    return ds.length === 1 ? { value: ds[0]! } : { error: "日期写成 2026年3月5日 或 2026-03-05" };
  }
  if (d.kind === "money") {
    const c = /^(?:没有|没有履行过|未履行|无|0)$/.test(v) ? 0 : parseMoney(v);
    return c === null ? { error: "金额写成数字，例如 120000 或 12万元" } : c > 1e15 ? { error: "金额太大了，请核对" } : c === 0 && key !== "paid" ? { error: "金额要大于 0" } : { value: (c / 100).toFixed(2) };
  }
  if (d.kind === "caseno" && !/\d{4}/.test(flatten(v))) return { error: "案号要写全，例如（2026）某0102民初31号" };
  const max = d.kind === "long" ? 8000 : 300;
  return [...v].length > max ? { error: `最多 ${max} 个字` } : { value: v };
}

// ─── 逐项核对 ───

export interface FieldView {
  key: string;
  label: string;
  kind: Kind;
  state: FieldState;
  /** 显示与写进文书的值 */
  value: string | null;
  /** 编辑时放进输入框的值 */
  input: string;
  /** 为什么标出来 */
  why: string | null;
  quote: string | null;
  page: number | null;
  /** 原件里这一处的写法，可以一键换成它 */
  suggest: string | null;
  /** AI 从原件里读到的值（律师改过之后仍能看到） */
  read: string | null;
  by: string | null;
  can_skip: boolean;
  can_keep: boolean;
}
export interface RowNote {
  key: string;
  text: string;
  state: "open" | "kept";
  by: string | null;
  /** 只因为日子往前走了才出现或消失的提醒：不影响“核对好了” */
  timed?: true;
  /** 一键处理：加一名被执行人 */
  add: { key: string; value: string } | null;
}
export interface RowCheck {
  fields: FieldView[];
  notes: RowNote[];
  open: number;
  /** 判断核对过的那一刻和现在是不是同一组内容 */
  facts: string;
  total_cents: number | null;
  rest_cents: number | null;
  apply_by: { date: string; basis: string; past: boolean; days: number } | null;
}

const ORDER_HEAD = /(?:判决|裁决|裁定|调解|协议)[^。；]{0,16}如下:/g;
/** 主文从哪里开始（最后一处“判决如下：”之后）；没有这种写法的文书返回 null，不做主文范围的核对。 */
export function operativeAt(src: Source): number | null {
  let at: number | null = null;
  for (const m of src.flat.matchAll(ORDER_HEAD)) at = m.index + m[0].length;
  return at;
}
const ROLE = /(反诉原告|反诉被告|原审原告|原审被告|被上诉人|上诉人|被申请人|申请人|原告|被告)[^:，。；]{0,24}:?$/;
/** 原件里这个名字前面写的是什么身份。 */
export function roleOf(src: Source, name: string): "creditor" | "debtor" | null {
  const q = flatten(name);
  if (!q) return null;
  for (let at = src.flat.indexOf(q); at >= 0; at = src.flat.indexOf(q, at + 1)) {
    const before = src.flat.slice(Math.max(0, at - 30), at);
    const m = ROLE.exec(before);
    if (!m) continue;
    if (/被告|被申请人/.test(m[0])) return "debtor";
    if (/原告|(?<!被)申请人/.test(m[0])) return "creditor";
  }
  return null;
}
const DEBTOR_LINE = /(?:被告|被申请人)(?:[（(][^）)]{0,20}[）)])?[一二三四五六七八九十\d]{0,2}\s*[：:]\s*([^，,。；;（(\n]{2,40})/g;
const PAY = /支付|给付|返还|偿还|赔偿|负担|交付|清偿|承担|退还/;

export interface RowInput {
  fields: readonly RawField[];
  edits: readonly FieldEdit[];
  /** 扫描件里认不准的字（在原件文字里的区间） */
  unsure?: readonly { start: number; end: number; text: string }[];
  today: string;
}

/** AI 读到的这一名当事人 / 这一笔款是谁；没读到（律师自己加的）= 空串。 */
export function whomOf(fields: readonly RawField[], g: string): string {
  const v = (k: string): string => flatten(fields.find((f) => f.key === k)?.value ?? "");
  return g[0] === "m" ? (v(`${g}.label`) || v(`${g}.amount`) ? `${v(`${g}.label`)}|${v(`${g}.amount`)}` : "") : v(`${g}.name`);
}
const sameWhom = (kind: string, a: string, b: string): boolean => {
  if (!a || !b) return false;
  if (a === b) return true;
  if (kind === "m") return a.split("|").some((x, i) => x !== "" && x === b.split("|")[i]);
  // 重读时改正了一个认错的字，还是同一个人
  return [...a].length === [...b].length && [...a].length >= 3 && [...a].filter((c, i) => c !== [...b][i]).length === 1;
};
/** 重读之后把律师改过的各处对回原来那一名当事人、那一笔款；对不上的单列出来，不照位置硬套到别人头上。 */
function rebind(fields: readonly RawField[], edits: readonly FieldEdit[]): { edits: FieldEdit[]; lost: FieldEdit[] } {
  const now = [...new Set(fields.flatMap((f) => groupOfKey(f.key) ?? []))].map((g) => ({ g, whom: whomOf(fields, g) }));
  const taken = new Set([...now.map((x) => x.g), ...edits.flatMap((e) => groupOfKey(e.key) ?? [])]);
  const moved = new Map<string, string | null>();
  const to = (g: string, whom: string): string | null => {
    const own = now.find((x) => x.g === g);
    if (whom === "") {
      // 律师自己加的：位置被重读出来的别人占了，往后挪；重读出来的正是他加的这一个，合在一起
      if (!own?.whom) return g;
      const said = edits.findLast((e) => e.whom === "" && e.key === `${g}.${g[0] === "m" ? "amount" : "name"}`)?.value ?? "";
      const hit = now.find((x) => x.g[0] === g[0] && sameWhom(g[0]!, x.whom, g[0] === "m" ? `|${flatten(said)}` : flatten(said)));
      if (hit) return hit.g;
      for (let n = 1; n <= 20; n++) if (!taken.has(`${g[0]}${n}`)) return taken.add(`${g[0]}${n}`), `${g[0]}${n}`;
      return null;
    }
    const names = [whom, ...(g[0] === "m" ? [] : edits.filter((e) => e.whom === whom && e.key === `${g}.name` && e.value).map((e) => flatten(e.value!)))];
    if (own && names.some((n) => sameWhom(g[0]!, n, own.whom))) return g;
    return now.find((x) => x.g[0] === g[0] && names.includes(x.whom))?.g ?? now.find((x) => x.g[0] === g[0] && names.some((n) => sameWhom(g[0]!, n, x.whom)))?.g ?? null;
  };
  const out: FieldEdit[] = [];
  const lost = new Map<string, FieldEdit>();
  for (const e of edits) {
    const g = groupOfKey(e.key);
    if (!g || e.whom === undefined || e.whom === null) {
      out.push(e);
      continue;
    }
    const k = `${g}|${e.whom}`;
    if (!moved.has(k)) moved.set(k, to(g, e.whom));
    const at = moved.get(k)!;
    if (at) out.push({ ...e, key: at + e.key.slice(g.length) });
    else if (e.action === "set") lost.set(`${k}|${e.key}`, e);
    else if (e.action === "clear") lost.delete(`${k}|${e.key}`);
    else if (e.action === "drop") for (const x of [...lost.keys()]) if (x.startsWith(`${k}|`)) lost.delete(x);
  }
  return { edits: out, lost: [...lost.values()] };
}

export function checkRow(src: Source, p: RowInput): RowCheck {
  const raw = new Map(p.fields.filter((f) => partsOfKey(f.key)).map((f) => [f.key, f]));
  const last = new Map<string, FieldEdit>();
  const bound = rebind(p.fields, p.edits);
  for (const e of bound.edits) last.set(e.key, e);
  const dropped = (g: string): boolean => last.get(g)?.action === "drop";
  // 有哪几名当事人、哪几笔款：读到的加律师加的，去掉律师删的
  const groups = new Set<string>(["a1", "r1"]);
  for (const k of [...raw.keys(), ...[...last].filter(([, e]) => e.action === "set").map(([k]) => k)]) {
    const g = groupOfKey(k);
    if (g) groups.add(g);
  }
  const live = [...groups].filter((g) => !dropped(g)).sort((x, y) => "arm".indexOf(x[0]!) - "arm".indexOf(y[0]!) || Number(x.slice(1)) - Number(y.slice(1)));
  const from = operativeAt(src);
  const header = caseNosIn(src.raw)[0] ?? null;

  const base = (key: string): FieldView => {
    const k = partsOfKey(key)!;
    const d = defOf(k);
    return { key, label: labelOfKey(key), kind: d.kind, state: "none", value: null, input: "", why: null, quote: null, page: null, suggest: null, read: null, by: null, can_skip: d.need === "expect" || key === "court", can_keep: false };
  };
  const evaluate = (key: string): FieldView => {
    const v = base(key);
    const k = partsOfKey(key)!;
    const d = defOf(k);
    const r = raw.get(key);
    const e = last.get(key);
    const at = (h: Hit): void => {
      v.quote = d.kind === "long" ? tidy(src.raw.slice(h.start, h.end)) : sentenceAt(src.raw, h.start, h.end);
      v.page = pageAt(src.raw, h.start);
    };
    if (r?.value) v.read = shownOf(key, r.value);
    if (e?.action === "skip") return { ...v, state: "skipped", by: e.by };
    if (e?.action === "set" && e.value) {
      const h = d.kind === "date" || d.kind === "money" ? findNumber(src, d.kind, e.value) : findIn(src, e.value);
      if (h) at(h);
      return { ...v, state: "edited", by: e.by, value: shownOf(key, e.value), input: d.kind === "money" ? e.value.replace(/\.00$/, "") : e.value, why: d.need === "own" || key === "clues" || key === "effective_on" ? null : h ? null : "原件里没有这几个字，以你填的为准" };
    }
    if (!r?.value) return d.need === "free" ? v : { ...v, state: "missing", why: d.need === "own" ? null : key === "effective_on" ? "文书上一般不写生效日期，照生效证明填" : "原件里没有读到" };
    // ── 和原件比
    const q = r.quote ? findIn(src, r.quote) : null;
    let hit: Hit | null = null;
    let bad: { state: "differ" | "doubt"; why: string } | null = null;
    v.value = v.read;
    v.input = d.kind === "money" ? r.value.replace(/\.00$/, "") : r.value;
    if (d.kind === "date" || d.kind === "money") {
      const inQuote = q ? numbersIn(d.kind, src.raw.slice(q.start, q.end)) : [];
      const want = d.kind === "date" ? r.value : String(parseMoney(r.value));
      if (q && inQuote.includes(want)) hit = q;
      else if (q) {
        at(q);
        const only = [...new Set(inQuote)];
        if (only.length === 1) v.suggest = d.kind === "date" ? only[0]! : (Number(only[0]) / 100).toFixed(2);
        bad = { state: "differ", why: only.length === 1 ? `原件写的是${d.kind === "date" ? dateText(only[0]!) : moneyText(Number(only[0]))}` : "原件这一句里没有这个数" };
      } else {
        const any = findNumber(src, d.kind, d.kind === "date" ? want : r.value);
        if (any) {
          at(any);
          bad = { state: "doubt", why: "这个数在原件里有，但没找到 AI 说的那一句，请看是不是这一处" };
        } else bad = { state: "differ", why: d.kind === "date" ? "原件里找不到这个日期" : "原件里找不到这个数额" };
      }
    } else {
      const inQ = q && flatten(src.raw.slice(q.start, q.end)).includes(flatten(r.value));
      hit = inQ ? findIn(src, r.value, q.at) : findIn(src, r.value);
      if (hit) {
        // 以原件的写法为准（全角半角、折行）
        v.value = d.kind === "long" ? tidy(src.raw.slice(hit.start, hit.end)) : tidy(src.raw.slice(hit.start, hit.end)).replace(/\n/g, "");
        v.input = v.value;
      } else {
        if (q) at(q);
        // 主文、利息这类长句：AI 说的那一句就在原件里，只是抄的时候漏了话（真实模型 10 份里出过 1 处），给原件那一句可以直接换上
        if (q && d.kind === "long") v.suggest = v.quote;
        const said = k.sub === "name" && q ? /[：:]\s*([^，,。；;（(]{2,40})/.exec(tidy(src.raw.slice(q.start, q.end))) : null;
        if (said) v.suggest = said[1]!;
        if (d.kind === "caseno" && header) v.suggest = header.replace("(", "（").replace(")", "）");
        bad = { state: "differ", why: d.kind === "long" ? "有几个字和原件不一样" : "原件里找不到这几个字，可能认错或写错了" };
      }
    }
    if (hit) at(hit);
    // ── 位置与身份
    if (hit && !bad) {
      const pos = hit.at;
      if (d.kind === "caseno" && header) {
        const mine = caseNosIn(v.value!)[0];
        if (mine && mine !== header) {
          bad = { state: "doubt", why: `原件抬头的案号是 ${header.replace("(", "（").replace(")", "）")}` };
          v.suggest = header.replace("(", "（").replace(")", "）");
        }
      }
      if (from !== null && pos < from && (k.side === "m" || key === "orders")) bad = { state: "doubt", why: "这一处不在主文里，可能是诉讼请求" };
      if (key === "effective_on" && !/生效|发生法律效力/.test(v.quote ?? "")) bad = { state: "doubt", why: "原件这一句没有说是生效日期" };
      if (k.sub === "name" && k.side !== "m") {
        const role = roleOf(src, v.value!);
        if (k.side === "a" && role === "debtor") bad = { state: "doubt", why: "原件里他是被告或被申请人，请确认他是权利人" };
        if (k.side === "r" && role === "creditor") bad = { state: "doubt", why: "原件里他是原告或申请人，请确认他是义务人" };
      }
      if (k.sub === "id" && !bad) {
        const t = flatten(v.value!);
        if (t.length === 18 && !idCardValid(t) && !creditCode(t)) bad = { state: "doubt", why: "号码的校验位不对，可能有一位认错了" };
      }
      const unsure = (p.unsure ?? []).find((u) => u.start < hit!.end && u.end > hit!.start && d.kind !== "long");
      if (unsure && !bad) bad = { state: "doubt", why: `扫描件这里有认不准的字（“${unsure.text}”），请对照原件` };
    }
    if (!bad) return { ...v, state: "ok" };
    if (bad.state === "doubt" && e?.action === "keep" && e.was === v.value) return { ...v, state: "kept", by: e.by };
    return { ...v, state: bad.state, why: bad.why, can_keep: bad.state === "doubt" };
  };

  const keys: string[] = ["doc_name", "issuer", "case_no", "cause", "issued_on", "effective_on"];
  for (const g of live.filter((x) => x[0] !== "m")) keys.push(...["name", "id", "rep", "address"].map((s) => `${g}.${s}`));
  keys.push("orders");
  for (const g of live.filter((x) => x[0] === "m")) keys.push(`${g}.label`, `${g}.amount`);
  keys.push("due", "due_on", "interest", "delay", "paid", "court", "clues");
  const fields = keys.map(evaluate);
  const by = new Map(fields.map((f) => [f.key, f]));
  const val = (key: string): string | null => {
    const f = by.get(key);
    return f && f.state !== "skipped" ? f.value : null;
  };
  // 自然人没有法定代表人
  for (const f of fields) if (f.key.endsWith(".rep") && f.state === "missing" && !isOrg(val(f.key.replace(".rep", ".name")) ?? "")) Object.assign(f, { state: "none", why: null });
  // 没有判金钱给付的不问“对方已履行多少”
  const monies = live.filter((g) => g[0] === "m");
  const moneyOrder = monies.length > 0;
  if (!moneyOrder && by.get("paid")!.state === "missing") by.get("paid")!.state = "none";

  // ── 推算：履行期最后一日、申请执行期间
  const dueF = by.get("due_on")!;
  const effective = isoOf(val("effective_on"));
  if (dueF.state === "none" || dueF.state === "ok") {
    const c = lastDay(val("due"), effective);
    if (c) Object.assign(dueF, { state: "calc", value: dateText(c.date), input: c.date, why: c.basis });
  }
  const start = isoOf(val("due_on")) ?? (by.get("due")!.state === "skipped" ? effective : null);
  let apply_by: RowCheck["apply_by"] = null;
  if (start) {
    try {
      const r = calcDeadline({ start, type: "enforcement_application" });
      if (r.deadline) apply_by = { date: r.deadline, basis: `从${dateText(start)}起算二年，民事诉讼法第二百五十条`, past: r.deadline < p.today, days: Math.round((Date.parse(r.deadline) - Date.parse(p.today)) / 86_400_000) };
    } catch {
      /* 算不出就不显示 */
    }
  }
  // ── 合计
  const cents = monies.map((g) => ({ g, c: moneyOf(by.get(`${g}.amount`)!) }));
  const total = moneyOrder && cents.every((x) => x.c !== null) ? cents.reduce((n, x) => n + x.c!, 0) : null;
  const paid = moneyOf(by.get("paid")!);

  // ── 整份核对：主文有没有漏摘、有没有没列的被执行人、有没有重复的款
  const notes: RowNote[] = [];
  const note = (key: string, text: string, add: RowNote["add"] = null): void => {
    const e = last.get(key);
    const kept = e?.action === "keep" && e.was === text;
    notes.push({ key, text, state: kept ? "kept" : "open", by: kept ? e.by : null, add });
  };
  for (const e of bound.lost) {
    const who = e.key[0] === "m" ? e.whom!.split("|")[0] : e.whom;
    note(`n:lost:${e.key}`, `你给“${who}”填过的${labelOfKey(e.key).replace(/^.*?的/, "")}“${cutText(shownOf(e.key, e.value!) ?? "", 60)}”没有用上：重新读之后原件里没有对到${e.key[0] === "m" ? "这一笔" : "这一名"}，请核对`);
  }
  const orders = flatten(val("orders") ?? "");
  // 抄错了的那一笔已经在金额上标了（并给出原件的数额），这里不再说一遍“没有列”
  const have = new Set([...cents.map((x) => x.c), ...monies.map((g) => parseMoney(by.get(`${g}.amount`)!.suggest ?? ""))].filter((c): c is number => c !== null));
  if (orders) {
    if (from !== null) {
      const op = src.raw.slice(src.map[from] ?? src.raw.length);
      const items = op.split(/(?=(?:^|\n|\f|。|；)\s*[一二三四五六七八九十]{1,3}、)/).map((x) => x.replace(/^[。；\s]+/, "")).filter((x) => /^[一二三四五六七八九十]{1,3}、/.test(x));
      for (const it of items) {
        const body = it.split(/\n\s*(?=如|案件|本案|审判|仲裁员|本判决为)/)[0]!;
        const head = flatten(body).slice(0, 24);
        if (PAY.test(body) && !/驳回/.test(body) && !orders.includes(head.replace(/。.*$/, ""))) note(`n:item:${head.slice(0, 12)}`, `主文里这一项没有摘进来：${cutText(tidy(body), 60)}`);
      }
      const fee = /(?:案件受理费|仲裁费|保全费|财产保全费)[^。]{0,60}?由[^。]{0,30}?(?:被告|被申请人)[^。]{0,40}?(?:负担|承担)/.exec(flatten(op))?.[0];
      if (fee) for (const c of new Set(centsIn(fee))) if (!have.has(c)) note(`n:fee:${c}`, `主文说${fee.slice(0, 2) === "仲裁" ? "仲裁费" : "诉讼费用"} ${moneyText(c)} 由对方负担，没有列进金额`, { key: "fee", value: String(c) });
    }
    for (const c of new Set(val("orders")!.split("\n").flatMap((line) => loose(centsIn(line), have)))) if (!notes.some((n) => n.key === `n:fee:${c}`)) note(`n:money:${c}`, `给付主文里有 ${moneyText(c)}，没有列进金额`, { key: "money", value: String(c) });
  }
  const named = live.filter((g) => g[0] === "r").map((g) => flatten(val(`${g}.name`) ?? ""));
  for (const m of src.raw.matchAll(DEBTOR_LINE)) {
    const n = tidy(m[1]!).replace(/\n/g, "");
    const f = flatten(n);
    // 认错了名字的那一名已经在字段上标了，不再说一遍“没有列”
    const wrong = live.some((g) => g[0] === "r" && flatten(by.get(`${g}.name`)!.suggest ?? "") === f);
    if (f && !wrong && orders.includes(f) && !named.includes(f) && !notes.some((x) => x.key === `n:resp:${f}`)) note(`n:resp:${f}`, `主文里还有${n}，没有列为被执行人`, { key: "party", value: n });
  }
  for (const [i, x] of cents.entries()) {
    const twin = cents.slice(0, i).find((y) => y.c === x.c && x.c !== null && by.get(`${y.g}.amount`)!.quote !== null && by.get(`${y.g}.amount`)!.quote === by.get(`${x.g}.amount`)!.quote && by.get(`${y.g}.label`)!.value === by.get(`${x.g}.label`)!.value);
    if (twin) note(`n:twin:${x.g}`, `“${val(`${x.g}.label`) ?? "这笔款"} ${moneyText(x.c!)}”列了两次`);
  }
  if (apply_by?.past) note("n:late", `按${dateText(start!)}起算，申请执行的二年已在${dateText(apply_by.date)}届满。法院仍会受理，对方可以提时效异议，请先核对有没有中断`);
  const court = val("court");
  const issuer = val("issuer") ?? "";
  if (court && /仲裁/.test(issuer) && !/劳动|人事/.test(issuer) && !/中级|知识产权|海事|金融/.test(court)) note("n:level", "仲裁裁决一般向被执行人住所地或财产所在地的中级人民法院申请，请核对填的法院");
  const dueOn = isoOf(val("due_on"));
  if (dueOn && dueOn >= p.today) note("n:early", `履行期到${dateText(dueOn)}才满，没到期之前申请，法院一般不受理`);
  const issued = isoOf(val("issued_on"));
  if (issued && effective && effective < issued) note("n:order", "生效日期早于文书日期，请核对");
  if (paid !== null && total !== null && paid > total) note("n:over", "对方已履行的数额比判决的合计还多，请核对");

  for (const n of notes) if (n.key === "n:late" || n.key === "n:early") n.timed = true;
  const open = fields.filter((f) => OPEN_STATES.has(f.state)).length + notes.filter((n) => n.state === "open").length;
  return {
    fields,
    notes,
    open,
    facts: JSON.stringify([fields.map((f) => [f.key, f.state === "skipped" ? null : f.value, OPEN_STATES.has(f.state)]), notes.filter((n) => !n.timed).map((n) => [n.key, n.state])]),
    total_cents: total,
    rest_cents: total === null ? null : total - (paid ?? 0),
    apply_by,
  };
}

/** 一项主文里没列进来的数额；分期各笔加起来就是已列的那一笔的，不算漏。 */
function loose(line: readonly number[], have: ReadonlySet<number>): number[] {
  const rest = line.filter((c) => !have.has(c));
  return rest.length > 1 && line.includes(rest.reduce((n, c) => n + c, 0)) ? [] : rest;
}
const cutText = (t: string, n: number): string => ([...t].length > n ? `${[...t].slice(0, n).join("")}…` : t);
const numbersIn = (kind: "date" | "money", text: string): string[] => (kind === "date" ? datesIn(text) : centsIn(text).map(String));
const isoOf = (shown: string | null): string | null => (shown ? (datesIn(shown)[0] ?? null) : null);
export const moneyOf = (f: FieldView): number | null => (f.value === null || f.state === "skipped" ? null : f.value === "没有履行过" ? 0 : parseMoney(f.value));
/** 日期或金额在原件里的第一处（写法不论：阿拉伯数字、汉字、万元）。 */
function findNumber(src: Source, kind: "date" | "money", value: string): Hit | null {
  const want = kind === "date" ? value : String(parseMoney(value));
  const re = kind === "date" ? /\d{4}[年\-/.]\d{1,2}[月\-/.]\d{1,2}日?|[〇零一二三四五六七八九]{4}年[一二三四五六七八九十]{1,3}月[一二三四五六七八九十]{1,3}日/g : /\d[\d,]*(?:\.\d+)?[亿万千]?元|[零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿]+[元圆][零〇壹贰叁肆伍陆柒捌玖角分]*/g;
  for (const m of src.flat.matchAll(re)) if (numbersIn(kind, m[0]).includes(want)) return { start: src.map[m.index]!, end: src.map[m.index + m[0].length - 1]! + 1, at: m.index, len: m[0].length };
  return null;
}

/** 履行期限的最后一日：写明日期的按写明的（分期的取最后一期）；“生效之日起 N 日内”按生效日期推算。 */
export function lastDay(due: string | null, effective: string | null): { date: string; basis: string } | null {
  if (!due) return null;
  const ds = datesIn(due);
  if (ds.length > 0) {
    const d = [...ds].sort().at(-1)!;
    return { date: d, basis: ds.length > 1 ? "分期履行，按最后一期" : "原件写明的日期" };
  }
  const m = /(生效|送达|签收|作出)(?:之日|后)?(?:之日)?起?(?:的)?第?([\d一二三四五六七八九十百]{1,4})(?:个)?(日|天|月)(?:之?内)?/.exec(flatten(due));
  if (!m || m[1] !== "生效" || !effective) return null;
  const n = cnToInt(m[2]!);
  if (!n) return null;
  const unit = m[3] === "月" ? "month" : "day";
  try {
    const r = calcDeadline({ start: effective, period: { unit, n }, rule: "civil" });
    return r.deadline ? { date: r.deadline, basis: `从生效日期${dateText(effective)}起算 ${n} ${unit === "month" ? "个月" : "日"}` } : null;
  } catch {
    return null;
  }
}

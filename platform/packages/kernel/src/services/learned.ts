/**
 * 学到的东西（V55 B3 我的写法、C3 办案要点、R-29 我的方法；04 §6，06 §7）。
 *
 * 只从本人在产品里的修改提炼：接受的 AI 修改、从 Word 导回的、粘贴进来的大段文字都不进来。分档只用这里的确定性规则，不问模型。
 * - 格式（规则清单 FORMAT_RULES 内）：同一种改法见过两次即生效。
 * - 措辞（短语替换、删掉某个词）：缺省只算本案指示的候选，律师点“以后都这样”才成为写法；被本人改回两次自动暂停。
 * - 实体判断：不自动生效，只能由律师写成办案要点。
 * 每条带来源事项。用到别的事项之前再拿来源事项的当事人名单扫一遍；目标是团队事项而成员不都在来源事项里的，逐次问本人。
 */
import { isolation } from "./isolation.ts";
import { createHash } from "node:crypto";
import { DomainError, newId, validation } from "@zr-legal/domain";
import { canonicalJson } from "@zr-legal/keys";
import type { KernelDb } from "../db.ts";
import { caseLikeProblem } from "./writing-prefs.ts";
import { docTypeOf } from "./delivery-checks.ts";
import type { FlowDeps } from "./review-flow.ts";

export type LearnedKind = "style" | "point" | "method";
export type LearnedStatus = "candidate" | "active" | "paused" | "retired";

export interface StyleBody {
  /** 给律师看、也给助手看的一句话 */
  text: string;
  from?: string;
  to?: string;
}
export const BASIS_TYPES = ["law", "court", "client", "judgment"] as const;
export interface PointBody {
  text: string;
  basis: string | null;
  basis_type: (typeof BASIS_TYPES)[number];
}
export interface MethodBody {
  title: string;
  purpose: string;
  /** 以哪个内置方法为底（方法编号）；null 为从头写的 */
  base_skill: string | null;
  /** 存下或上次改的时候，底版是哪一版；内置方法随安装包升级后据此提示核对。旧数据没有这一项 */
  base_version?: string | null;
  steps: { text: string; from: string }[];
  checks: string[];
  from_run_id: string | null;
  version: number;
}
/** 适用范围七个字段；空着就是不限。界面只露出 side 与 case_type。 */
export interface Scope {
  side?: string;
  case_type?: string;
  procedure?: string;
  stage?: string;
  region?: string;
  client?: string;
  doc_types?: string[];
}

export interface LearnedItem {
  item_id: string;
  kind: LearnedKind;
  status: LearnedStatus;
  tier: "format" | "wording" | null;
  rule_key: string | null;
  body: any;
  scope: Scope;
  source_matter_id: string | null;
  uses: number;
  reverts: number;
  pause_reason: string | null;
  library_matter_id: string | null;
  library_item_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface LearnedDeps extends FlowDeps {
  tenantId: string;
  /** 用某个事项的当事人名单与代号表扫一段文字，返回命中的名字（含简称、别名写法） */
  namesIn: (matterId: string, text: string) => string[];
  /** 本机设备签名，防止有人直接改库 */
  sign: (digest: string) => string;
  verify: (digest: string, signature: string) => boolean;
}

const now = (): string => new Date().toISOString();
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const digestOf = (r: { item_id: string; user_id: string; kind: string; body: string; scope: string; source_matter_id: string | null }): string => sha(canonicalJson([r.item_id, r.user_id, r.kind, r.body, r.scope, r.source_matter_id]));

function rowToItem(r: any): LearnedItem {
  return { item_id: r.item_id, kind: r.kind, status: r.status, tier: r.tier, rule_key: r.rule_key, body: JSON.parse(r.body), scope: JSON.parse(r.scope), source_matter_id: r.source_matter_id, uses: r.uses, reverts: r.reverts, pause_reason: r.pause_reason, library_matter_id: r.library_matter_id, library_item_id: r.library_item_id, created_at: r.created_at, updated_at: r.updated_at };
}

/** 本人的条目；签名对不上的（库被直接改过）不返回。 */
export function listLearned(d: LearnedDeps, userId: string, o: { kind?: LearnedKind; statuses?: readonly LearnedStatus[] } = {}): LearnedItem[] {
  const st = o.statuses ?? ["candidate", "active", "paused"];
  return d.db
    .all<any>(`SELECT * FROM learned_items WHERE tenant_id = ? AND user_id = ?${o.kind ? " AND kind = ?" : ""} AND status IN (${st.map(() => "?").join(",")}) ORDER BY kind, created_at`, [d.tenantId, userId, ...(o.kind ? [o.kind] : []), ...st])
    .filter((r) => d.verify(digestOf(r), r.signature))
    .map(rowToItem);
}

export function learnedOf(d: LearnedDeps, userId: string, itemId: string): LearnedItem {
  const it = listLearned(d, userId, { statuses: ["candidate", "active", "paused", "retired"] }).find((x) => x.item_id === itemId);
  if (!it) throw new DomainError("not_found", "找不到这一条", 404);
  return it;
}

function put(d: LearnedDeps, userId: string, it: { item_id?: string; kind: LearnedKind; status: LearnedStatus; tier?: "format" | "wording" | null; rule_key?: string | null; body: unknown; scope: Scope; source_matter_id: string | null }): string {
  const item_id = it.item_id ?? newId("workItem");
  const body = canonicalJson(it.body);
  const scope = canonicalJson(it.scope);
  const at = now();
  const signature = d.sign(digestOf({ item_id, user_id: userId, kind: it.kind, body, scope, source_matter_id: it.source_matter_id }));
  d.db.run(
    `INSERT INTO learned_items (item_id, tenant_id, user_id, kind, status, tier, rule_key, body, scope, source_matter_id, signature, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT (item_id) DO UPDATE SET status = excluded.status, body = excluded.body, scope = excluded.scope, signature = excluded.signature, pause_reason = NULL, updated_at = excluded.updated_at`,
    [item_id, d.tenantId, userId, it.kind, it.status, it.tier ?? null, it.rule_key ?? null, body, scope, it.source_matter_id, signature, at, at],
  );
  return item_id;
}

export function setStatus(d: LearnedDeps, userId: string, itemId: string, status: LearnedStatus, reason: string | null = null): void {
  learnedOf(d, userId, itemId);
  d.db.run(`UPDATE learned_items SET status = ?, pause_reason = ?, updated_at = ?${status === "active" ? ", reverts = 0" : ""} WHERE item_id = ?`, [status, reason, now(), itemId]);
}

// ── 我的写法：从本人的改动里提炼 ─────────────────────────────────

interface FormatRule {
  key: string;
  text: string;
  /** 改动方向成立：改前有这种写法、改后没有了，并换成了另一种 */
  hit: (before: string, after: string) => boolean;
}
const count = (s: string, re: RegExp): number => (s.match(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`)) ?? []).length;
/** 从 a 换成了 b：a 少了、b 多了 */
const swap = (a: RegExp, b: RegExp) => (x: string, y: string): boolean => count(x, a) > count(y, a) && count(y, b) > count(x, b);
const CN_ARTICLE = /第[一二三四五六七八九十百千]+条/;
const NUM_CLAUSE = /第\s?\d+(?:\.\d+)+\s?条|第\s?\d+\s?条/;
const FULL_LAW = /《中华人民共和国[^》]{2,30}》/;
const SHORT_LAW = /《(?!中华人民共和国)[^》]{1,30}(?:法|法典|条例)》/;
const THOUSANDS = /\d{1,3}(?:,\d{3})+(?:\.\d+)?/;
const PLAIN_NUM = /(?<![\d,.第])\d{5,}(?:\.\d+)?(?=\s?元)/;
const CN_DATE = /\d{4}年\d{1,2}月\d{1,2}日/;
const DASH_DATE = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/;
const CLOSER = /综上所述[，,]?|综上[，,]/;
export const FORMAT_RULES: readonly FormatRule[] = [
  { key: "no_closer", text: "结尾不写“综上所述”“综上”", hit: (b, a) => CLOSER.test(b) && !CLOSER.test(a) },
  { key: "clause_digits", text: "合同条款写作“第 5.2 条”这样的数字形式", hit: swap(CN_ARTICLE, NUM_CLAUSE) },
  { key: "clause_cn", text: "条款号用中文数字（第五条）", hit: swap(NUM_CLAUSE, CN_ARTICLE) },
  { key: "law_short", text: "法律名称用简称（《民法典》）", hit: swap(FULL_LAW, SHORT_LAW) },
  { key: "law_full", text: "法律名称写全称（《中华人民共和国民法典》）", hit: swap(SHORT_LAW, FULL_LAW) },
  { key: "amount_thousands", text: "金额用千分位（1,234,567 元）", hit: swap(PLAIN_NUM, THOUSANDS) },
  { key: "amount_plain", text: "金额不加千分位（1234567 元）", hit: swap(THOUSANDS, PLAIN_NUM) },
  { key: "date_cn", text: "日期写作“2026年3月1日”", hit: swap(DASH_DATE, CN_DATE) },
  { key: "punct_full", text: "中文句子用全角标点", hit: (b, a) => count(b, /[一-鿿][,;:?!](?=[一-鿿]|$)/) > count(a, /[一-鿿][,;:?!](?=[一-鿿]|$)/) && count(a, /[，；：？！]/) > count(b, /[，；：？！]/) },
  { key: "evidence_paren", text: "证据出处写在句末括号里（（证据 3））", hit: (b, a) => !/（(?:见)?证据\s?[\d一二三四五六七八九十]+[^）]{0,12}）/.test(b) && /（(?:见)?证据\s?[\d一二三四五六七八九十]+[^）]{0,12}）/.test(a) && b.replace(/[，。；]/g, "").length > 0 && a.replace(/（(?:见)?证据[^）]*）/g, "").replace(/\s/g, "") === b.replace(/\s/g, "") },
];
/** 方向相反的两条只留后学到的 */
const OPPOSITE: Readonly<Record<string, string>> = { clause_digits: "clause_cn", clause_cn: "clause_digits", law_short: "law_full", law_full: "law_short", amount_thousands: "amount_plain", amount_plain: "amount_thousands" };

/** 称谓、诉讼地位、承认与否、数额这些不是写法。 */
const NOT_STYLE = /已|未|没有|并非|不得|不能|不可|不应|不必|必须|应当|应该|需要|无需|无须|禁止|允许|原告|被告|申请人|被申请人|上诉人|第三人|答辩人|甲方|乙方|承认|认可|无异议|属实|否认|违约|解除|撤销|无效|有效|连带|保证|不予|应予|驳回|支持|同意|拒绝|责任|义务|权利|赔偿|利息|\d|[一二三四五六七八九十百千万亿]+[元日月年条款项]/;

const WORDS = new Intl.Segmenter("zh", { granularity: "word" });
const wordsOf = (s: string): string[] => [...WORDS.segment(s)].map((x) => x.segment);

/** 两段文字之间被换掉的短语（改前片段 → 改后片段），按词对齐：“足以”换成“可以”是一处，不会拆成半个词。 */
export function phraseSwaps(before: string, after: string): { from: string; to: string }[] {
  const x = wordsOf(before);
  const y = wordsOf(after);
  const n = x.length;
  const m = y.length;
  if (n === 0 || m === 0 || n * m > 1_000_000) return [];
  const w = m + 1;
  const L = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = x[i] === y[j] ? L[(i + 1) * w + j + 1]! + 1 : Math.max(L[(i + 1) * w + j]!, L[i * w + j + 1]!);
  const out: { from: string; to: string }[] = [];
  let i = 0;
  let j = 0;
  let f = "";
  let t = "";
  const flush = (): void => {
    if (f || t) out.push({ from: f, to: t });
    f = "";
    t = "";
  };
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      flush();
      i++;
      j++;
    } else if (j >= m || (i < n && L[(i + 1) * w + j]! >= L[i * w + j + 1]!)) f += x[i++];
    else t += y[j++];
  }
  flush();
  return out;
}

const trimPunct = (s: string): string => s.replace(/^[\s，。、；：]+|[\s，。、；：]+$/g, "");
/** 措辞候选：少数几处、成词的、不碰实体与数字的；格式规则已经管到的不重复学。 */
export function wordingOf(before: string, after: string): { from: string; to: string }[] {
  const s = phraseSwaps(before, after);
  if (s.length === 0 || s.length > 4) return [];
  return s.flatMap((c) => {
    const from = trimPunct(c.from);
    const to = trimPunct(c.to);
    // 单字的词（“之”“的”）离开上下文没有意义，不学
    if ([...from].length < 2 || [...from].length > 12 || [...to].length > 12 || from === to) return [];
    if (!/^[\u4e00-\u9fff，、]+$/.test(from) || (to !== "" && !/^[\u4e00-\u9fff，、]+$/.test(to))) return [];
    if (CLOSER.test(c.from) || NOT_STYLE.test(from) || NOT_STYLE.test(to)) return [];
    return [{ from, to }];
  });
}

/** 这一处改动是不是某条写法的来历：给“从哪次修改学来的”用，规则与学的时候同一套。 */
export function matchesRule(ruleKey: string, before: string, after: string): boolean {
  if (ruleKey.startsWith("f:")) return FORMAT_RULES.find((r) => `f:${r.key}` === ruleKey)?.hit(before, after) ?? false;
  return wordingOf(before, after).some((w) => wordingKey(w.from, w.to) === ruleKey);
}

export interface EditPair {
  before: string;
  after: string;
}
export interface HarvestResult {
  /** 刚生效的格式写法 */
  learned: { item_id: string; text: string }[];
  /** 新的措辞候选（缺省只用于本案） */
  candidates: { item_id: string; text: string }[];
  /** 被改回两次、刚自动暂停的 */
  paused: { item_id: string; text: string }[];
}

/** 成段贴进来的（改后比改前多出 200 字以上）不算本人的写法：可能是对方或客户的文字。 */
const looksPasted = (p: EditPair): boolean => p.after.length - p.before.length > 200 || p.before.trim().length === 0;

const wordingText = (from: string, to: string): string => (to ? `把“${from}”写成“${to}”` : `不用“${from}”`);
const wordingKey = (from: string, to: string): string => `w:${sha(`${from}\u0000${to}`).slice(0, 24)}`;

export function harvest(d: LearnedDeps, userId: string, src: { artifact_version_id: string; matter_id: string; filename: string; stance: string | null }, pairs: readonly EditPair[]): HarvestResult {
  const out: HarvestResult = { learned: [], candidates: [], paused: [] };
  const usable = pairs.filter((p) => p.before !== p.after && !looksPasted(p));
  if (usable.length === 0) return out;
  const mine = new Map(listLearned(d, userId, { kind: "style", statuses: ["candidate", "active", "paused", "retired"] }).map((x) => [x.rule_key, x]));
  const docType = docTypeOf(src.filename);
  const scope: Scope = { ...(src.stance ? { side: src.stance.slice(0, 40) } : {}), ...(docType !== "other" ? { doc_types: [docType] } : {}) };
  const signal = (key: string, n: number): number => {
    d.db.run(`INSERT INTO learned_signals (tenant_id, user_id, rule_key, artifact_version_id, matter_id, n, at) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET n = excluded.n, at = excluded.at`, [d.tenantId, userId, key, src.artifact_version_id, src.matter_id, n, now()]);
    return d.db.get<{ n: number }>(`SELECT COALESCE(SUM(n), 0) AS n FROM learned_signals WHERE tenant_id = ? AND user_id = ? AND rule_key = ?`, [d.tenantId, userId, key])!.n;
  };
  // 格式
  for (const r of FORMAT_RULES) {
    const hits = usable.filter((p) => r.hit(p.before, p.after)).length;
    if (hits === 0) continue;
    const key = `f:${r.key}`;
    const total = signal(key, hits);
    const have = mine.get(key);
    // 本人暂停或删过的不再自动打开
    if (have || total < 2) continue;
    const opp = OPPOSITE[r.key] ? mine.get(`f:${OPPOSITE[r.key]}`) : undefined;
    if (opp && opp.status === "active") setStatus(d, userId, opp.item_id, "paused", "换成了相反的写法");
    const id = put(d, userId, { kind: "style", status: "active", tier: "format", rule_key: key, body: { text: r.text } satisfies StyleBody, scope: {}, source_matter_id: src.matter_id });
    out.learned.push({ item_id: id, text: r.text });
  }
  // 措辞
  const tally = new Map<string, { from: string; to: string; n: number }>();
  for (const p of usable)
    for (const w of wordingOf(p.before, p.after)) {
      const k = wordingKey(w.from, w.to);
      const t = tally.get(k) ?? { ...w, n: 0 };
      t.n++;
      tally.set(k, t);
    }
  for (const [key, w] of tally) {
    const text = wordingText(w.from, w.to);
    // 改回了一条正在用的写法（把“应”改回“应当”，或把不用的词写了回去）
    const back = w.to ? mine.get(wordingKey(w.to, w.from)) : undefined;
    if (back && back.status === "active") {
      const n = back.reverts + 1;
      d.db.run(`UPDATE learned_items SET reverts = ?, updated_at = ? WHERE item_id = ?`, [n, now(), back.item_id]);
      if (n >= 2) {
        d.db.run(`UPDATE learned_items SET status = 'paused', pause_reason = ? WHERE item_id = ?`, ["被你改回了两次", back.item_id]);
        out.paused.push({ item_id: back.item_id, text: back.body.text });
      }
      continue;
    }
    if (mine.has(key)) continue;
    if (caseLikeProblem(`${w.from}${w.to}`, []) || d.namesIn(src.matter_id, w.from).length > 0 || (w.to && d.namesIn(src.matter_id, w.to).length > 0)) continue;
    if (signal(key, w.n) < 2) continue;
    const id = put(d, userId, { kind: "style", status: "candidate", tier: "wording", rule_key: key, body: { text, from: w.from, ...(w.to ? { to: w.to } : {}) } satisfies StyleBody, scope, source_matter_id: src.matter_id });
    out.candidates.push({ item_id: id, text });
  }
  return out;
}

// ── 办案要点 ───────────────────────────────────────────────

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, max) : "");
export function cleanScope(v: any): Scope {
  const s: Scope = {};
  for (const k of ["side", "case_type", "procedure", "stage", "region", "client"] as const) {
    const t = str(v?.[k], 60);
    if (t) s[k] = t;
  }
  const ds = Array.isArray(v?.doc_types) ? [...new Set(v.doc_types.map((x: unknown) => str(x, 40)).filter(Boolean))].slice(0, 12) : [];
  if (ds.length > 0) s.doc_types = ds as string[];
  return s;
}

/** 长期留下来、会用到别的事项的文字：不许带案号、金额、证件号、本人任何一个事项的当事人名字。 */
export function assertGeneral(d: LearnedDeps, userId: string, text: string, what: string): void {
  let p = caseLikeProblem(text, []);
  if (!p) {
    const mids = d.db.all<{ m: string }>(`SELECT mm.matter_id AS m FROM open_matter_members mm JOIN matters t ON t.matter_id = mm.matter_id WHERE mm.user_id = ? AND t.tenant_id = ? AND t.lifecycle <> 'purged'`, [userId, d.tenantId]);
    for (const { m } of mids) {
      const hit = d.namesIn(m, text)[0];
      if (hit) {
        p = `出现了你事项里的当事人（${hit}）`;
        break;
      }
    }
  }
  if (p) throw new DomainError("validation", `${what}会用在别的案件里，不能带案情：${p}。请改成一般的说法再保存`, 422, { reason: "case_like" });
}

export function savePoint(d: LearnedDeps, userId: string, p: any, sourceMatterId: string | null): string {
  const text = str(p?.text, 600);
  if (text.length < 4) throw validation("请写清这条要点：什么情况下、要怎么做");
  const basis = str(p?.basis, 600) || null;
  const basis_type = BASIS_TYPES.includes(p?.basis_type) ? p.basis_type : "judgment";
  const scope = cleanScope(p?.scope);
  assertGeneral(d, userId, [text, basis ?? "", ...Object.entries(scope).flatMap(([k, v]) => (k === "client" ? [] : Array.isArray(v) ? v : [String(v)]))].join("\n"), "办案要点");
  const old = p?.item_id ? learnedOf(d, userId, String(p.item_id)) : null;
  if (old && old.kind !== "point") throw validation("这一条不是办案要点");
  return put(d, userId, { ...(old ? { item_id: old.item_id } : {}), kind: "point", status: "active", body: { text, basis, basis_type } satisfies PointBody, scope, source_matter_id: old ? old.source_matter_id : sourceMatterId });
}

/** 写法：候选点“以后都这样”，或改适用的文书。 */
export function keepStyle(d: LearnedDeps, userId: string, itemId: string, scope?: unknown): void {
  const it = learnedOf(d, userId, itemId);
  if (it.kind !== "style") throw validation("这一条不是写法");
  put(d, userId, { item_id: it.item_id, kind: "style", status: "active", body: it.body, scope: scope === undefined ? it.scope : cleanScope(scope), source_matter_id: it.source_matter_id });
}

// ── 我的方法 ───────────────────────────────────────────────

export const METHOD_LIMITS = { title: 30, purpose: 200, steps: 12, step: 400, checks: 10 } as const;
/** 底版（内置方法）在存下之后升级过：从哪一版到哪一版（03 §4.3，由人决定要不要调整步骤）。任务一律用现在这一版底版。 */
export function baseMoved(b: Pick<MethodBody, "base_skill" | "base_version">, versionOf: (skill: string) => string | null): { from: string; to: string } | null {
  const now = b.base_skill && b.base_version ? versionOf(b.base_skill) : null;
  return now && now !== b.base_version ? { from: b.base_version!, to: now } : null;
}
export function saveMethod(d: LearnedDeps, userId: string, p: any, sourceMatterId: string | null, baseVersion: (skill: string) => string | null = () => null): string {
  const L = METHOD_LIMITS;
  const title = str(p?.title, L.title);
  if (!title) throw validation("请给方法起个名字");
  const steps = (Array.isArray(p?.steps) ? p.steps : [])
    .map((s: any) => ({ text: str(typeof s === "string" ? s : s?.text, L.step), from: str(s?.from, 60) }))
    .filter((s: any) => s.text)
    .slice(0, L.steps);
  if (steps.length === 0) throw validation("方法至少要有一步");
  const checks = (Array.isArray(p?.checks) ? p.checks : []).map((c: unknown) => str(c, 200)).filter(Boolean).slice(0, L.checks);
  const purpose = str(p?.purpose, L.purpose);
  const old = p?.item_id ? learnedOf(d, userId, String(p.item_id)) : null;
  if (old && old.kind !== "method") throw validation("这一条不是方法");
  const body: MethodBody = { title, purpose, base_skill: str(p?.base_skill, 48) || null, base_version: p?.base_skill ? baseVersion(str(p.base_skill, 48)) : null, steps, checks, from_run_id: old ? old.body.from_run_id : str(p?.from_run_id, 80) || null, version: old ? old.body.version + 1 : 1 };
  assertGeneral(d, userId, [title, purpose, ...steps.map((s: any) => s.text), ...checks].join("\n"), "方法");
  return put(d, userId, { ...(old ? { item_id: old.item_id } : {}), kind: "method", status: "active", body, scope: cleanScope(p?.scope), source_matter_id: old ? old.source_matter_id : sourceMatterId });
}

// ── 用到任务里 ─────────────────────────────────────────────

export interface RunContext {
  matter_id: string;
  stance: string | null;
  case_type: string;
  /** 事项标题、类型、任务名与说明拼在一起，用来判断案件类型对不对得上 */
  text: string;
  doc_type: string;
}
export interface PickedItem {
  item_id: string;
  kind: LearnedKind;
  text: string;
  basis?: string | null;
  basis_type?: string;
  /** 来自团队或本所知识库 */
  from_library?: string;
}
export interface Selection {
  use: PickedItem[];
  /** 目标是团队事项、成员不都在来源事项里：问本人 */
  ask: { item_id: string; kind: LearnedKind; text: string; source_title: string | null; members: string[]; reason: "members" | "source_gone" }[];
  /** 文字里认出了来源事项的当事人：不用，请本人改 */
  blocked: { item_id: string; text: string }[];
}

/** 诉讼地位按词比：“申请人”含在“被申请人”里、“上诉人”含在“被上诉人”里，却是对立的两方，用错边比不用更坏。 */
const sameSide = (a: string, b: string): boolean => {
  const of = (t: string): string[] => t.split(/[、,，/\s（）()]+/).filter((x) => [...x].length >= 2);
  const ys = of(b);
  return of(a).some((x) => ys.some((y) => y === x || (y.replaceAll(`被${x}`, "").includes(x)) || x.replaceAll(`被${y}`, "").includes(y)));
};
const overlaps = (a: string, b: string): boolean => {
  const xs = a.split(/[、,，/\s]+/).filter((x) => [...x].length >= 2);
  return xs.length === 0 || xs.some((x) => b.includes(x));
};
export function inScope(s: Scope, c: RunContext): boolean {
  if (s.side && c.stance && !sameSide(s.side, c.stance)) return false;
  if (s.doc_types && s.doc_types.length > 0 && c.doc_type !== "other" && !s.doc_types.includes(c.doc_type)) return false;
  for (const k of ["case_type", "procedure", "stage", "region", "client"] as const) if (s[k] && !overlaps(s[k]!, c.text)) return false;
  return true;
}

export const BUDGET = { style: 1500, point: 3000 } as const;

export function selectFor(d: LearnedDeps, userId: string, c: RunContext, confirmed: readonly string[] = [], skip: readonly string[] = []): Selection {
  const out: Selection = { use: [], ask: [], blocked: [] };
  const team = d.db.get<{ s: string }>(`SELECT collab_scope AS s FROM matters WHERE matter_id = ?`, [c.matter_id])?.s === "team";
  const membersOf = (mid: string): string[] => d.db.all<{ u: string }>(`SELECT user_id AS u FROM matter_members WHERE matter_id = ? AND removed_at IS NULL`, [mid]).map((r) => r.u);
  const target = team ? membersOf(c.matter_id) : [];
  const used = { style: 0, point: 0 };
  for (const it of [...listLearned(d, userId, { kind: "style", statuses: ["active"] }), ...listLearned(d, userId, { kind: "point", statuses: ["active"] })].sort((a, b) => b.uses - a.uses)) {
    if (skip.includes(it.item_id) || !inScope(it.scope, c)) continue;
    const text = String(it.body.text);
    const k = it.kind as "style" | "point";
    const src = it.source_matter_id;
    const other = src !== null && src !== c.matter_id;
    if (other && it.tier !== "format") {
      // 来源事项对本人隔离了：不用（04 §6.5 第 3 条）
      const wall = isolation(d.db, src);
      // 目标事项里有名单外的人：同样不用，不给“这次用吗”的选择——不带名字的案情也是隔离要挡的（isolation.ts 第 3 条）
      if (wall && [userId, ...target].some((u) => !wall.allowed.includes(u))) continue;
      const row = d.db.get<{ title: string; lifecycle: string }>(`SELECT title, lifecycle FROM matters WHERE matter_id = ?`, [src]);
      const gone = !row || row.lifecycle === "purged";
      if (!gone && d.namesIn(src, `${text}\n${it.body.basis ?? ""}`).length > 0) {
        out.blocked.push({ item_id: it.item_id, text });
        continue;
      }
      if (team && !confirmed.includes(it.item_id)) {
        const inSrc = gone ? [] : membersOf(src);
        const iLeft = !inSrc.includes(userId);
        const missing = target.filter((u) => u !== userId && !inSrc.includes(u));
        if (gone || iLeft || missing.length > 0) {
          out.ask.push({ item_id: it.item_id, kind: it.kind, text, source_title: gone || iLeft ? null : row!.title, members: gone || iLeft ? target.filter((u) => u !== userId) : missing, reason: gone || iLeft ? "source_gone" : "members" });
          continue;
        }
      }
    }
    if (used[k] + text.length > BUDGET[k]) continue;
    used[k] += text.length;
    out.use.push({ item_id: it.item_id, kind: it.kind, text, ...(it.kind === "point" ? { basis: it.body.basis, basis_type: it.body.basis_type } : {}) });
  }
  return out;
}

export const BASIS_TEXT: Readonly<Record<string, string>> = { law: "有法律依据", court: "某地法院的做法", client: "客户的要求", judgment: "个人判断" };

/** 写进任务说明的几段（随整段提示词换代号）。 */
export function learnedPromptBlock(items: readonly PickedItem[], instructions: readonly string[], method: MethodBody | null): string {
  const styles = items.filter((i) => i.kind === "style");
  const points = items.filter((i) => i.kind === "point");
  return [
    method ? `【律师自己的方法〈${method.title}〉】${method.purpose ? `${method.purpose}\n` : "\n"}按这些步骤做（与方法模板冲突时以这里为准；工作准则、核验与交付要求照旧）：\n${method.steps.map((s, i) => `${i + 1}. ${s.text}`).join("\n")}${method.checks.length > 0 ? `\n交付前核对：${method.checks.join("；")}` : ""}\n` : "",
    instructions.length > 0 ? `【本案指示（律师为这个事项定的，必须照做）】\n${instructions.map((t, i) => `${i + 1}. ${t}`).join("\n")}\n` : "",
    points.length > 0 ? `【办案要点（律师确认过的经验，适用时照做；不适用的在最终答复里说明为什么）】\n${points.map((p, i) => `${i + 1}. ${p.text}${p.basis ? `（依据：${p.basis}，${BASIS_TEXT[p.basis_type ?? "judgment"]}；写进文书前照准则核验）` : ""}${p.from_library ? `〔${p.from_library}〕` : ""}`).join("\n")}\n` : "",
    styles.length > 0 ? `【律师的写法（只管格式与措辞，引文、法条原文与合同原句照抄不改）】${styles.map((s) => s.text).join("；")}。\n` : "",
  ].join("");
}

export function noteUses(d: LearnedDeps, runId: string, matterId: string, items: readonly Pick<PickedItem, "item_id">[], confirmedMembers: ReadonlyMap<string, readonly string[]>): void {
  for (const it of items) {
    const r = d.db.run(`INSERT OR IGNORE INTO learned_uses (item_id, run_id, matter_id, confirmed_members, at) VALUES (?,?,?,?,?)`, [it.item_id, runId, matterId, confirmedMembers.has(it.item_id) ? JSON.stringify(confirmedMembers.get(it.item_id)) : null, now()]);
    if (Number((r as any)?.changes ?? 1) > 0) d.db.run(`UPDATE learned_items SET uses = uses + 1 WHERE item_id = ?`, [it.item_id]);
  }
}

/** 撤回一条要点、来源事项出了问题时：哪些文书用过它。只列本人现在还在的事项。 */
export function usedIn(d: LearnedDeps, userId: string, itemId: string): { matter_id: string; matter_title: string; run_id: string; at: string; artifacts: { artifact_version_id: string; filename: string; status: string }[] }[] {
  return d.db
    .all<{ run_id: string; matter_id: string; at: string; title: string }>(`SELECT u.run_id, u.matter_id, u.at, m.title FROM learned_uses u JOIN matters m ON m.matter_id = u.matter_id AND m.lifecycle <> 'purged' JOIN open_matter_members mm ON mm.matter_id = u.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL JOIN runs r ON r.run_id = u.run_id AND r.created_by = ? WHERE u.item_id = ? ORDER BY u.at DESC`, [userId, userId, itemId])
    .map((u) => ({ matter_id: u.matter_id, matter_title: u.title, run_id: u.run_id, at: u.at, artifacts: d.db.all(`SELECT artifact_version_id, filename, status FROM artifact_versions WHERE run_id = ? ORDER BY created_at`, [u.run_id]) }));
}

/** 某个事项产生的全部条目（事项要删除、发现利益冲突时列给本人决定）。 */
export const fromMatter = (d: LearnedDeps, userId: string, matterId: string): LearnedItem[] => listLearned(d, userId).filter((x) => x.source_matter_id === matterId);

/** 稿子里哪几段按某条措辞写法写出：含新写法、来源是助手写的。 */
export const blocksWith = (blocks: readonly { key: string; text: string }[], it: { kind: string; body?: any }): string[] => (it.kind === "style" && it.body?.to && [...String(it.body.to)].length >= 2 ? blocks.filter((b) => b.text.includes(it.body.to)).map((b) => b.key) : []);

export function clearLearned(db: KernelDb, tenantId: string, userId: string): number {
  const n = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM learned_items WHERE tenant_id = ? AND user_id = ?`, [tenantId, userId])?.n ?? 0;
  db.run(`DELETE FROM learned_uses WHERE item_id IN (SELECT item_id FROM learned_items WHERE tenant_id = ? AND user_id = ?)`, [tenantId, userId]);
  db.run(`DELETE FROM learned_items WHERE tenant_id = ? AND user_id = ?`, [tenantId, userId]);
  db.run(`DELETE FROM learned_signals WHERE tenant_id = ? AND user_id = ?`, [tenantId, userId]);
  return n;
}

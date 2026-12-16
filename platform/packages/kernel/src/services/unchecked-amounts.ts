/**
 * “未复算”（V55 04 §12.3）：稿中算出来的数（违约金、利息、诉讼费、加班费……），没有经过计算工具复算、稿中也没有写出能复算的算式、
 * 材料和争点里又找不到出处的，在签发页列出来，请人自己算一遍。只提示，不拦签发；纯确定性，不调模型。
 *
 * 口径：宁可多提示。四种情形算“有着落”——计算工具算出过同一个数；稿中写了成立的算式；材料、争点、委托里就有这个数（是转述，不是新算的）；
 * 同一段里几个数相加就是它。
 */
import { newId } from "@zr-legal/domain";
import type { KernelDb } from "../db.ts";
import { allNumbers, equationNumbers, textAmounts, type AmountRow, type Found } from "./amount-check.ts";
import { materialTextOf } from "./material-text.ts";
import type { IssueView } from "./matter-record.ts";

export interface UncheckedAmount {
  text: string;
  amount: number;
  block: string | null;
  block_no: number | null;
  where: string | null;
}

/** 名称就说明是算出来的数。 */
const COMPUTED = "违约金|利息|罚息|复利|滞纳金|占用费|占用损失|诉讼费|受理费|保全费|执行费|申请费|仲裁费|加班费|加班工资|经济补偿金?|赔偿金|双倍工资|二倍工资|工资差额|年休假工资|代通知金|暂计";
const COMPUTED_BEFORE = new RegExp(`(?:${COMPUTED})[^。；;\\n]{0,40}$`);
const COMPUTED_HEAD = new RegExp(COMPUTED);
const cents = (n: number): number => Math.round(n * 100);

export function uncheckedAmounts(p: { blocks: readonly { key: string; no: number | null; text: string }[]; rows?: readonly AmountRow[]; calc: ReadonlySet<number>; sources: ReadonlySet<number> }): UncheckedAmount[] {
  const own = equationNumbers({ paragraphs: p.blocks.map((b) => ({ where: b.key, text: b.text })), rows: [...(p.rows ?? [])] });
  const known = (n: number): boolean => [cents(n), cents(n) - 1, cents(n) + 1].some((c) => p.calc.has(c)) || p.sources.has(cents(n)) || own.has(cents(n));
  const summed = (f: Found): boolean => {
    const loc = f.local.filter((x) => cents(x) !== cents(f.amount) && x > 0);
    for (let i = 0; i < loc.length; i++) {
      let sum = loc[i]!;
      for (let j = i + 1; j < loc.length; j++) if (cents((sum += loc[j]!)) === cents(f.amount)) return true;
    }
    return false;
  };
  const out = new Map<number, UncheckedAmount>();
  for (const b of p.blocks) {
    const found: Found[] = [];
    textAmounts(b.key, b.text, found);
    for (const f of found) {
      // 同一句里紧挨在“违约金”“利息”之后的才算；“违约金按未付货款 80 万元计算”里的 80 万元是基数，材料里有就已经过滤掉了
      if (!COMPUTED_BEFORE.test(b.text.slice(0, f.at))) continue;
      if (known(f.amount) || summed(f) || out.has(cents(f.amount))) continue;
      out.set(cents(f.amount), { text: f.text, amount: f.amount, block: b.key, block_no: b.no, where: null });
    }
  }
  for (const r of p.rows ?? []) {
    if (!r.cells.some((c) => typeof c === "string" && COMPUTED_HEAD.test(c)) && !(r.columns ?? []).some((c) => typeof c === "string" && COMPUTED_HEAD.test(c))) continue;
    r.cells.forEach((c, j) => {
      const s = typeof c === "number" ? c.toFixed(2) : String(c ?? "");
      const m = /^\s*(?:人民币|¥|￥)?\s*(\d{1,3}(?:[,，]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(万元|元)?\s*$/.exec(s);
      const col = String(r.columns?.[j] ?? "");
      if (!m || (!m[2] && !(COMPUTED_HEAD.test(col) || /金额|元）|元\)/.test(col)))) return;
      const n = Number(m[1]!.replace(/[,，]/g, "")) * (m[2] === "万元" ? 10000 : 1);
      if (n < 1 || known(n) || out.has(cents(n))) return;
      out.set(cents(n), { text: `${String(r.cells[0] ?? "").slice(0, 30)}：${s.trim()}`, amount: n, block: null, block_no: null, where: r.where });
    });
  }
  return [...out.values()].slice(0, 30);
}

/** 计算工具的结果留底：只取数值。 */
export function saveCalcResult(db: KernelDb, at: { matterId: string; runId: string; tool: string }, out: unknown): void {
  const nums = new Set<number>();
  const walk = (v: unknown, depth: number): void => {
    if (nums.size >= 3000 || depth > 8) return;
    if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) >= 1) nums.add(cents(v));
    else if (typeof v === "string" && v.length < 4000) allNumbers(v, nums);
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(out, 0);
  if (nums.size > 0) db.run(`INSERT INTO calc_results (calc_id, matter_id, run_id, tool, cents, created_at) VALUES (?,?,?,?,?,?)`, [newId("workItem"), at.matterId, at.runId, at.tool, JSON.stringify([...nums]), new Date().toISOString()]);
}

export const calcCentsOf = (db: KernelDb, matterId: string): Set<number> => new Set(db.all<{ cents: string }>(`SELECT cents FROM calc_results WHERE matter_id = ?`, [matterId]).flatMap((r) => JSON.parse(r.cents) as number[]));

/** 材料里出现过的数：材料没有增减就用上一次算好的（签发页每次打开都要用）。 */
const cache = new Map<string, { key: string; nums: Set<number> }>();
export function sourceCents(db: KernelDb, matterId: string, issues: readonly IssueView[]): Set<number> {
  const docs = db.all<{ id: string }>(`SELECT document_version_id AS id FROM document_versions WHERE matter_id = ? ORDER BY document_version_id`, [matterId]).map((r) => r.id);
  const n = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM parse_versions pv JOIN document_versions dv ON dv.document_version_id = pv.document_version_id WHERE dv.matter_id = ?`, [matterId])?.n ?? 0;
  const key = `${docs.length}|${docs.at(-1) ?? ""}|${n}`;
  let hit = cache.get(matterId);
  if (!hit || hit.key !== key) {
    const nums = new Set<number>();
    for (const id of docs) allNumbers(materialTextOf(db, matterId, id) ?? "", nums);
    hit = { key, nums };
    if (cache.size > 20) cache.delete(cache.keys().next().value!);
    cache.set(matterId, hit);
  }
  const out = new Set(hit.nums);
  for (const i of issues) allNumbers([i.text, i.quote, i.scope, i.decision_reason].filter(Boolean).join("\n"), out);
  return out;
}

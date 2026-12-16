/**
 * 对方文书逐段对照（V55 B2b；04 §3.4，06 §4.3）：对方起诉状、答辩状的每一段，要么对到争点清单里的一项或几项，要么由律师标“无需回应”。
 * 先由助手（或确定性的文字相近）对一遍，律师逐段看；没有对到、也没有标“无需回应”的就是没对照。
 *
 * 段落按解析文字切分，用序号加摘要定位；材料重新解析后文字变了的段落回到“未对照”，不沿用旧结论。
 * 一条记录只写动过的段，读的时候逐段取最后一次：两个人各对各的段、互相还没同步到，合在一起谁的都不丢。
 * 已经移除、隔离的材料不再算：留着只会拦住签发，又没有地方可以处理。
 */
import { createHash } from "node:crypto";
import { DomainError } from "@zr-legal/domain";
import type { KernelDb } from "../db.ts";
import { materialTextOf } from "./material-text.ts";
import { listIssues } from "./matter-record.ts";
import type { FlowDeps } from "./review-flow.ts";
import { latestBySubject, listRecords, writeRecord } from "./work-records.ts";

export const paraHash = (t: string): string => createHash("sha256").update(t.replace(/\s+/g, "")).digest("hex").slice(0, 32);

export interface OppPara {
  i: number;
  hash: string;
  text: string;
  issues: string[];
  skip: boolean;
  /** 还没有人或助手对过，或文字变了 */
  open: boolean;
  /** 最后由谁定的；助手对的为 null */
  by: string | null;
}

/** 首部、落款、“此致”这类不需要回应的段落：只用来给初始建议，律师看得到、能改。 */
const FORMAL_RE = /^(?:(?:具状人|起诉人|上诉人|原告|被告|第三人|申请人|被申请人|答辩人|法定代表人|负责人|委托诉讼代理人|委托代理人|住所地?|住址|统一社会信用代码|身份证号码?|联系(?:电话|方式)|电话|附件?)\s*(?:[（(][^）)]{0,20}[）)])?\s*[：:].{0,60}|此致.{0,20}|(?:证据(?:目录|清单)|民事(?:起诉状|答辩状|上诉状)|(?:劳动)?仲裁申请书|诉讼请求|仲裁请求|事实[与和]理由)[：:]?|\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日|[^，。；]{2,20}(?:人民法院|仲裁委员会))$/;

export const paragraphsOf = (text: string): { i: number; hash: string; text: string }[] =>
  text
    .split(/\r?\n+/)
    .map((t) => t.trim())
    .filter((t) => /[\p{L}\p{N}]/u.test(t))
    .map((t, i) => ({ i, hash: paraHash(t), text: t }));

interface Row {
  i: number;
  hash: string;
  issues: string[];
  skip: boolean;
  /** 初始建议，不是人定的：人定过的那段，后来的初始建议不盖 */
  seed?: boolean;
}

/** 各次记录逐段折叠：人定的优先于初始建议，同类取后写的。 */
function folded(deps: FlowDeps, matterId: string, documentVersionId: string): { started: boolean; of: (i: number, hash: string) => { row: Row; by: string | null } | undefined } {
  const recs = listRecords<{ rows: Row[] }>(deps, matterId, ["opponent_map.set"], documentVersionId);
  const pos = new Map<string, { row: Row; by: string | null }>();
  const hash = new Map<string, { row: Row; by: string | null }>();
  for (const r of recs)
    for (const row of r.body.rows) {
      const v = { row, by: row.seed ? null : r.author };
      for (const [m, k] of [[pos, `${row.i}|${row.hash}`], [hash, row.hash]] as const) if (!row.seed || !m.get(k) || m.get(k)!.row.seed) m.set(k, v);
    }
  // 同样的文字可能出现两次：按序号优先，其次按摘要
  return { started: recs.length > 0, of: (i, h) => pos.get(`${i}|${h}`) ?? hash.get(h) };
}

/** 现在还能对照的文字；移除、隔离的返回 null。 */
const liveText = (db: KernelDb, matterId: string, documentVersionId: string): string | null =>
  db.get<{ x: number }>(`SELECT 1 AS x FROM document_versions WHERE document_version_id = ? AND matter_id = ? AND quarantined_at IS NULL`, [documentVersionId, matterId]) ? materialTextOf(db, matterId, documentVersionId) : null;

export interface OppDeps extends FlowDeps {
  /** 材料最新解析文字（真名） */
  materialText: (matterId: string, documentVersionId: string) => string | null;
}

export function opponentView(deps: OppDeps, matterId: string, documentVersionId: string): { document_version_id: string; paras: OppPara[]; unmapped: number; started: boolean } {
  const text = deps.materialText(matterId, documentVersionId);
  if (text === null) throw new DomainError("not_found", "找不到这份材料，或它还没有识别出文字", 404);
  const map = folded(deps, matterId, documentVersionId);
  const live = new Set(listIssues(deps, matterId).filter((i) => i.type === "opponent").map((i) => i.issue_id));
  const paras = paragraphsOf(text).map((p): OppPara => {
    const hit = map.of(p.i, p.hash);
    const r = hit?.row;
    const issues = (r?.issues ?? []).filter((x) => live.has(x));
    return { ...p, issues, skip: r?.skip === true, open: !r || (issues.length === 0 && !r.skip), by: hit?.by ?? null };
  });
  return { document_version_id: documentVersionId, paras, unmapped: paras.filter((p) => p.open).length, started: map.started };
}

/** 第一次打开：首部落款标“无需回应”，其余按争点引文与文字对；对不上的留着给律师。 */
export function seedOpponent(deps: OppDeps, matterId: string, documentVersionId: string, userId: string): void {
  const v = opponentView(deps, matterId, documentVersionId);
  if (v.started) return;
  const sq = (t: string): string => t.replace(/[\s，。、；：“”"（）()]/g, "");
  const opp = listIssues(deps, matterId).filter((i) => i.type === "opponent").map((i) => ({ id: i.issue_id, quote: i.quote ? sq(i.quote) : null }));
  const rows = v.paras.map((p): Row => {
    const t = sq(p.text);
    const hit = opp.filter((o) => o.quote && o.quote.length >= 6 && (t.includes(o.quote) || (t.length >= 8 && o.quote.includes(t)))).map((o) => o.id);
    return { i: p.i, hash: p.hash, issues: hit, skip: hit.length === 0 && FORMAL_RE.test(p.text), seed: true };
  });
  writeRecord(deps, { matterId, kind: "opponent_map.set", subjectId: documentVersionId, author: userId, body: { rows } });
}

export function setOpponent(deps: OppDeps, matterId: string, documentVersionId: string, userId: string, changes: readonly { i: number; hash: string; issues?: string[]; skip?: boolean }[]): void {
  const v = opponentView(deps, matterId, documentVersionId);
  const live = new Set(listIssues(deps, matterId).filter((i) => i.type === "opponent").map((i) => i.issue_id));
  const next = new Map(v.paras.map((p) => [p.i, { i: p.i, hash: p.hash, issues: p.issues, skip: p.skip }]));
  const touched = new Set<number>();
  for (const c of changes) {
    const cur = next.get(c.i);
    if (!cur || cur.hash !== c.hash) throw new DomainError("stale_change", "这一段的文字已经变了，请刷新后再对照", 409);
    const issues = [...new Set(c.issues ?? cur.issues)];
    if (issues.some((x) => !live.has(x))) throw new DomainError("validation", "选中的主张已经不在清单里了", 422);
    next.set(c.i, { ...cur, issues, skip: issues.length === 0 && c.skip === true });
    touched.add(c.i);
  }
  if (touched.size === 0) return;
  writeRecord(deps, { matterId, kind: "opponent_map.set", subjectId: documentVersionId, author: userId, body: { rows: [...touched].map((i) => next.get(i)!) } });
}

/** 签发页用：做过逐段对照、材料还在的文书里一共还剩几段没对（按材料现在的文字算）；一份都没做过返回 null。 */
export function opponentProgress(deps: FlowDeps, matterId: string): { documents: number; unmapped: number } | null {
  const ids = [...latestBySubject(listRecords(deps, matterId, ["opponent_map.set"])).keys()];
  const live = ids.filter((x) => liveText(deps.db, matterId, x) !== null);
  if (live.length === 0) return null;
  const at: OppDeps = { ...deps, materialText: (m, x) => liveText(deps.db, m, x) };
  return { documents: live.length, unmapped: live.reduce((n, x) => n + opponentView(at, matterId, x).unmapped, 0) };
}

/**
 * 整单期限复算与跨交付件核对（第 65 批，V39，D-285、D-287）：与整单金额勾稽（D-229）同一层——独立复核之前，内核对本任务最新版的
 * 文书与表格做确定性核对，查出的不一致作为“必须改”（或“须核”）并入复核意见交回修改；修改后由内核重跑同一项核对判断是否落实。
 *
 * - 期限复算（services/deadline-check.ts）：期限表的届满日要有依据，能复算的按期限工具重算——届满日抄错一天就是执业事故，复核模型看不出来；
 * - 跨交付件（services/cross-deliverable-check.ts）：同一编号指向不同证据（必须改）；同一份文件在一份成果里当依据、在另一份里写“不作为依据”（须核，交修改轮与律师判断）。
 *   第 61 批劳动仲裁答辩卡四次没通过，最后两次就是答辩书、证据目录、核对清单对《员工手册（2021版）》的口径相反。
 * - 同一文书内的口径（第 76 批 L-2 / L-6，同文件）：同一依据在同一份文书各处口径一致（一处当依据、另一处写“不作为依据”），
 *   证据目录里同一份文件编了两个号（须核）。跨交付件核对按设计跳过同一文件，V39 m25-r3、m25-r6 最后两轮的残留都在同一文件里。
 * - 质证意见（V55，services/cross-exam-check.ts）：对方异议提得晚没有点明、保留语逐组重复、把内部的材料缺口写给法庭（必须改）；答辩状、代理词同查异议提得晚；劳动仲裁答辩书查年假天数与旷工打架、自认制度瑕疵、工会一项没有规则回应。
 * - 夹杂的英文与改写后留下的重复句（V55，services/deliverable-check.ts leftoverWording）。
 * - 引号里的条文不是法规库里那一条的原文（V55，services/statute-quote-check.ts）：引用核验只核条号与效力。
 * - 律师确认过的法律依据在成稿里丢了（V55，services/outline-basis-check.ts）。
 */
import type { Lawdb } from "@zr-legal/lawdb";
import type { KernelDb } from "../db.ts";
import type { BlobStore } from "../blobs.ts";
import { LIVE_ARTIFACT } from "../services/attempt-supersede.ts";
import { runCrossExamIssues } from "../services/cross-exam-check.ts";
import { runCrossIssues, runSelfConsistencyIssues } from "../services/cross-deliverable-check.ts";
import { runDeadlineIssues } from "../services/deadline-check.ts";
import { materialCaseIndex } from "../services/case-provenance.ts";
import { claimsIssuesOfSections, leftoverWording, wagePeriodIssue } from "../services/deliverable-check.ts";
import type { ReviewFinding } from "../services/independent-review.ts";
import { runOutlineBasisIssues } from "../services/outline-basis-check.ts";
import { checkStatuteQuotes } from "../services/statute-quote-check.ts";
import { sectionsOfDocx } from "../tools/tools/edit-draft.ts";
import { type ChangedFigure, changedFigures, docxParagraphs, heldIn, lostSentences } from "../services/rewrite-check.ts";
import { type Added, addedSentences } from "../services/added-check.ts";
import { MAIN_OUTBOUND } from "../services/lawyer-ban-check.ts";
import { ADDED_BASIS, BAN_BASIS, EXHIBIT_BASIS, latestAmountDocs, MACHINE_BASIS, ORDER_BASIS } from "./amount-reconcile.ts";

export interface DocIssue {
  key: string;
  filename: string;
  where: string;
  text: string;
  problem: string;
  fix: string;
  must: boolean;
  /** 见 CrossIssue.judge */
  judge?: boolean;
  /** 见 CrossIssue.regress */
  regress?: boolean;
}

/** 查漏提示的依据栏：不是复算出来的错误，材料不支持时可以不改。 */
const HINT_BASIS = "系统查漏提示（成稿里没有找到；是否适用以材料为准，不适用的写明理由）";

/** 一次并入复核意见的期限与跨交付件核对条数上限（与金额勾稽的 8 条分开计；复核意见总数上限 15 条）。 */
export const DOC_FINDINGS_MAX = 8;

/** 对本任务最新版成果做期限复算、跨交付件与同一文书内的口径核对；任一项出错只丢那一项（不因核对本身的缺陷拦住交付）。 */
export function runDocIssues(deps: { db: KernelDb; blobs: BlobStore; lawdb?: Lawdb | undefined }, runId: string, matterId: string): DocIssue[] {
  const out: DocIssue[] = [];
  // 各项核对的 key 自带前缀（deadline|、deadline-basis|、role|、evid|、self|、evdup|……），与金额勾稽的 eq|、orphan| 不会撞
  for (const f of [runDeadlineIssues, runCrossExamIssues, runCrossIssues, runSelfConsistencyIssues, runWordingIssues, runOutlineBasisIssues, runStatuteQuoteIssues]) {
    try {
      for (const i of f(deps, runId, matterId) as DocIssue[]) out.push(i);
    } catch {
      // 单项核对出错不影响其他项
    }
  }
  return out;
}

/** 引号里的条文对法规库原文；没装法规库的不核。 */
function runStatuteQuoteIssues(deps: { db: KernelDb; blobs: BlobStore; lawdb?: Lawdb | undefined }, runId: string, matterId: string): DocIssue[] {
  return deps.lawdb ? checkStatuteQuotes(deps.lawdb, latestAmountDocs(deps, runId, matterId)) : [];
}

/** 各份 Word 文书最新版里夹杂的英文、改写后没删干净的重复（V55）：起草时的检查只是提醒，修改轮之后没有人再看。 */
function runWordingIssues(deps: { db: KernelDb; blobs: BlobStore }, runId: string, matterId: string): DocIssue[] {
  const rows = deps.db.all<{ filename: string; storage_uri: string; manifest: string | null }>(
    `SELECT filename, storage_uri, manifest FROM artifact_versions WHERE run_id = ? AND matter_id = ? AND kind = 'agent_report' AND lower(filename) LIKE '%.docx' AND ${LIVE_ARTIFACT} ORDER BY created_at, version`,
    [runId, matterId],
  );
  const latest = new Map(rows.filter((r) => /"tool"\s*:\s*"docx\.(?:render_report|edit_draft)"/.test(r.manifest ?? "")).map((r) => [r.filename, r] as const));
  let sources: string | null = null;
  const inSources = (w: string): boolean => {
    if (sources === null) {
      sources = materialCaseIndex(deps.db, matterId, runId).texts.map((t) => t.norm).join("\n").toLowerCase();
    }
    return sources.includes(w.toLowerCase());
  };
  const out: DocIssue[] = [];
  for (const r of latest.values()) {
    const d = sectionsOfDocx(deps.blobs.read(r.storage_uri));
    for (const i of leftoverWording(d.title || r.filename.replace(/\.docx$/i, ""), d.sections, inSources)) {
      out.push({ key: `wording|${r.filename}|${i.text.replace(/\s+/g, "").slice(0, 40)}`, filename: r.filename, ...i, must: true });
    }
    const texts = d.sections.flatMap((x) => {
      const where = `「${x.heading || "正文"}」`;
      return [...(x.paragraphs ?? []).map((t) => ({ where, text: String(t) })), ...(x.table ? [(x.table.columns ?? []).join("｜"), ...(x.table.rows ?? []).map((row) => row.join("｜"))].map((t) => ({ where, text: t })) : [])];
    });
    const wage = wagePeriodIssue(texts);
    if (wage) out.push({ key: `wage-period|${r.filename}`, filename: r.filename, ...wage, must: true, judge: true });
  }
  return out;
}

/** 写成复核意见（接在金额勾稽之后编号）：必须改的排前面。纯函数。 */
export function docFindings(issues: readonly DocIssue[], startNo: number): ReviewFinding[] {
  // 能判定对错的排在查漏提示之前：提示多的时候，前后矛盾这类确定错误不能被挤出去
  const rank = (i: DocIssue): number => (i.must ? (i.judge ? 1 : 0) : 2);
  const ordered = [...issues].sort((a, b) => rank(a) - rank(b));
  return ordered.slice(0, DOC_FINDINGS_MAX).map((i, k) => ({
    no: startNo + k,
    where: `《${i.filename || "交付件"}》${i.where}`,
    problem: i.problem,
    basis: i.judge ? HINT_BASIS : i.key.startsWith("exhibit-absent") ? EXHIBIT_BASIS : /^ban-(?:said|unchecked)/.test(i.key) ? BAN_BASIS : /^(?:order|list)-/.test(i.key) ? ORDER_BASIS : i.key.startsWith("added-") ? ADDED_BASIS : MACHINE_BASIS,
    fix: i.fix,
    must: i.must,
    level: i.must ? ("must" as const) : ("recheck" as const),
    // 查漏提示不带核对标识：回看由复核人对照文件与不改的理由判断（V55 m13：材料载明对方微信及时反映过，助手不照改是对的，却被判“未落实”）
    ...(i.judge ? { hint_key: i.key } : { machine_key: i.key }),
  }));
}

/** 一次交回修改的意见总数：多了修改轮顾不过来。 */
export const FINDINGS_MAX = 15;

/**
 * 复核人的意见与系统核对的合到一起（上限 FINDINGS_MAX）。名额先给复核人的“必须改”，再给系统判得出对错的，再给查漏提示，最后是复核人的建议——
 * 系统核对的条数多时，不能把复核人发现的必须改挤掉。放不下的记进 dropped，写进复核意见，不静默丢。
 */
export function mergeFindings(reviewer: readonly ReviewFinding[], amount: readonly ReviewFinding[], doc: readonly ReviewFinding[]): { findings: ReviewFinding[]; dropped: ReviewFinding[] } {
  const groups = [reviewer.filter((f) => f.must), [...amount.filter((f) => f.must), ...doc.filter((f) => f.must && f.machine_key)], doc.filter((f) => f.must && !f.machine_key), [...reviewer.filter((f) => !f.must), ...amount.filter((f) => !f.must), ...doc.filter((f) => !f.must)]];
  const taken = new Set<ReviewFinding>(groups.flat().slice(0, FINDINGS_MAX));
  const all = [...reviewer, ...amount, ...doc];
  return { findings: all.filter((f) => taken.has(f)), dropped: all.filter((f) => !taken.has(f)) };
}

// ───────────────────────── 第 76 批 L-3：修改引入的前提冲突 ─────────────────────────

/** 修改轮引入的请求冲突（并用 / 择一）：交律师判断，系统不改文字。 */
export interface IntroducedConflict {
  key: string;
  filename: string;
  /** 请求所在段（两项不在同一段时写两处）。 */
  where: string;
  /** 原文片段。 */
  text: string;
  /** 为什么不能并用、怎么改（带法条）。 */
  fix: string;
}

/**
 * 修改轮前后的两版逐句比（D-472）：修改前有、最新版找不到、复核意见又没有点名的句子。findingTexts 是各条意见的全文。
 * 出错返回空（不因核对本身的缺陷拦住交付）。
 */
/** 这一轮修改新写进对外正文的句子（与修改开始之前的最高版本比）。 */
export function addedInFix(deps: { db: KernelDb; blobs: BlobStore }, runId: string, matterId: string, since: string): Added[] {
  try {
    const rows = deps.db.all<{ filename: string; storage_uri: string; created_at: string }>(
      `SELECT filename, storage_uri, created_at FROM artifact_versions WHERE run_id = ? AND matter_id = ? AND kind = 'agent_report' AND lower(filename) LIKE '%.docx' AND ${LIVE_ARTIFACT} ORDER BY created_at, version`,
      [runId, matterId],
    );
    const was = new Map(rows.filter((r) => r.created_at < since).map((r) => [r.filename, r.storage_uri]));
    const now = new Map(rows.map((r) => [r.filename, r.storage_uri]));
    return [...was].filter(([f, uri]) => MAIN_OUTBOUND(f) && now.get(f) !== uri).flatMap(([filename, uri]) => addedSentences(docxParagraphs(deps.blobs.read(uri)), docxParagraphs(deps.blobs.read(now.get(filename)!))).map((text) => ({ filename, text })));
  } catch {
    return [];
  }
}

/** 这一轮修改把对外正文里的哪些日期、金额换成了别的（与修改开始之前的最高版本比）。 */
export function changedInFix(deps: { db: KernelDb; blobs: BlobStore }, runId: string, matterId: string, since: string): { filename: string; changed: ChangedFigure[] }[] {
  try {
    const rows = deps.db.all<{ filename: string; storage_uri: string; created_at: string }>(
      `SELECT filename, storage_uri, created_at FROM artifact_versions WHERE run_id = ? AND matter_id = ? AND kind = 'agent_report' AND lower(filename) LIKE '%.docx' AND ${LIVE_ARTIFACT} ORDER BY created_at, version`,
      [runId, matterId],
    );
    const was = new Map(rows.filter((r) => r.created_at < since).map((r) => [r.filename, r.storage_uri]));
    const now = new Map(rows.map((r) => [r.filename, r.storage_uri]));
    return [...was].filter(([f, uri]) => MAIN_OUTBOUND(f) && now.get(f) !== uri).map(([filename, uri]) => ({ filename, changed: changedFigures(docxParagraphs(deps.blobs.read(uri)), docxParagraphs(deps.blobs.read(now.get(filename)!))) })).filter((x) => x.changed.length > 0);
  } catch {
    return [];
  }
}

export function lostInFix(deps: { db: KernelDb; blobs: BlobStore }, runId: string, matterId: string, since: string, findingTexts: readonly string[]): { filename: string; lost: string[]; total: number }[] {
  try {
    const rows = deps.db.all<{ filename: string; storage_uri: string; created_at: string }>(
      `SELECT filename, storage_uri, created_at FROM artifact_versions WHERE run_id = ? AND matter_id = ? AND kind = 'agent_report' AND lower(filename) LIKE '%.docx' AND ${LIVE_ARTIFACT} ORDER BY created_at, version`,
      [runId, matterId],
    );
    const before = new Map<string, string>();
    const after = new Map<string, string>();
    for (const r of rows) {
      if (r.created_at < since) before.set(r.filename, r.storage_uri);
      after.set(r.filename, r.storage_uri);
    }
    return [...before].flatMap(([filename, uri]) => {
      const now = after.get(filename)!;
      if (now === uri) return [];
      const r = lostSentences(docxParagraphs(deps.blobs.read(uri)), docxParagraphs(deps.blobs.read(now)));
      const lost = r.lost.filter((s) => !findingTexts.some((t) => heldIn(s, t) >= 0.5));
      return lost.length > 0 ? [{ filename, lost, total: r.total }] : [];
    });
  } catch {
    return [];
  }
}

/**
 * 回看时核“修改有没有改出相反的前提”（第 76 批 L-3，V39 研究 R39/00:80）：回看原来只核必须改的意见“改没改”，
 * 修改轮为了落实一条意见改写请求项，顺手删掉了“如第1项不予支持，则……”这类择一、备位的写法，定金与违约金、解除与继续履行
 * 就成了并列请求——修改轮制造的新错误比不改更危险，回看却看不到。
 *
 * 做法：本任务修改轮（review.fix_started）之后有新版本的 Word 文书，取修改轮开始之前的最高版本与现在的最高版本，
 * 各跑一遍交付前检查里的诉讼请求并用 / 择一规则（D-286，services/claims-consistency.ts）；修改前没有、修改后出现的规则
 * 就是这一轮改动引入的。修改轮新出的文书（之前没有这个文件）整份算本轮改动。只看起诉状、仲裁申请书、上诉状、律师函这类请求文书
 * （规则本身按标题认文书种类）；合同修订稿不在其内（规则不适用于合同条款）。
 * 只列出、不改文字：哪一项该留、要不要写成先位备位，是律师拿主意的事。出错返回空（不因核对本身的缺陷拦住交付）。
 */
export function introducedConflicts(deps: { db: KernelDb; blobs: BlobStore }, runId: string, matterId: string, since: string): IntroducedConflict[] {
  try {
    const rows = deps.db.all<{ artifact_version_id: string; filename: string; storage_uri: string; manifest: string | null; created_at: string }>(
      `SELECT artifact_version_id, filename, storage_uri, manifest, created_at FROM artifact_versions WHERE run_id = ? AND matter_id = ? AND kind = 'agent_report' AND ${LIVE_ARTIFACT} ORDER BY created_at, version`,
      [runId, matterId],
    );
    const docx = rows.filter((r) => /\.docx$/i.test(r.filename) && /"tool"\s*:\s*"docx\.(?:render_report|edit_draft)"/.test(r.manifest ?? ""));
    const before = new Map<string, (typeof docx)[number]>();
    const after = new Map<string, (typeof docx)[number]>();
    for (const r of docx) {
      if (r.created_at < since) before.set(r.filename, r);
      after.set(r.filename, r);
    }
    const claimsOf = (r: (typeof docx)[number]) => {
      const d = sectionsOfDocx(deps.blobs.read(r.storage_uri));
      return claimsIssuesOfSections(d.title || r.filename.replace(/\.docx$/i, ""), d.sections);
    };
    const out: IntroducedConflict[] = [];
    for (const [filename, a] of after) {
      const b = before.get(filename);
      if (b && b.artifact_version_id === a.artifact_version_id) continue; // 修改轮没动这份
      // 每条规则一份文书只报一次，修复建议是规则自带的固定写法：以它区分是哪条规则
      const had = new Set((b ? claimsOf(b) : []).map((c) => c.fix));
      for (const c of claimsOf(a)) {
        if (had.has(c.fix)) continue;
        out.push({ key: `introduced|${filename}|${c.fix.slice(0, 40)}`, filename, where: c.where, text: c.text, fix: c.fix });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** 写进系统核对结论与“还差什么”的一句（不带编号）。 */
export function introducedConflictLine(c: IntroducedConflict): string {
  return `《${c.filename}》${c.where}“${c.text}”——${c.fix}`;
}

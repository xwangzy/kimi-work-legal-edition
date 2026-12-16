/**
 * 签发页（V55 06 §5.7，04 §3.5）：把签发前要看的东西分成两区。
 *
 * 一区是核对性的事：独立复核提出的自认、事实、数额、引用四类意见，以及系统按承认词与数额拦下的句子。起草人先处置、留名，签发人看清单，可以改回“我要重看”。
 * 二区是取舍：程序性事项提不提、承认哪几项、承认到哪里、答“不知情”的、带理由放行的、有没有与对方文书对照过。只有签发人本人逐条点过才算。
 *
 * 每一条都带 state（它当时是什么样的摘要）。决定、承认范围、稿中对应的句子任何一样变了，原来的确认自动失效，不需要谁记得去清。
 */
import { createHash } from "node:crypto";
import { DomainError } from "@zr-legal/domain";
import { projectDocx } from "@zr-legal/docx-engine";
import { blockKeysOf, blockRefs, concurrentVersions, lineageVersions, listRequests, originalBytes, originOfAuthor, authorsOf, parseManifest, pendingChanges, sectionsOf, artOf, draftOf, type ArtRow, type PageDeps, type RequestView } from "./doc-page.ts";
import { docNameOf } from "./doc-type.ts";
import { docTypeOf, inScope, limitationWarning, LITIGATION_DOCS, ourRolesOf, runDeliveryChecks, scopeQuantitiesOf, sentencesOf, type CheckBlock, type CheckFinding, type DocType } from "./delivery-checks.ts";
import { CHOICE_LABEL, listIssues, type IssueView } from "./matter-record.ts";
import { ownRecordsOfIssues, PLACEHOLDER_RE, procDef } from "./issues.ts";
import { opponentProgress } from "./opponent-map.ts";
import { blocksOfSections } from "./amount-check.ts";
import { calcCentsOf, sourceCents, uncheckedAmounts, type UncheckedAmount } from "./unchecked-amounts.ts";
import { sectionsOfDocx } from "../tools/tools/edit-draft.ts";
import { listRecords, writeRecord } from "./work-records.ts";

const sha = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);
export const REVIEWER_MUST: ReadonlySet<string> = new Set(["admission", "fact", "amount", "citation"]);
export const CATEGORY_LABEL: Readonly<Record<string, string>> = { admission: "替我方自认", fact: "事实", amount: "数额", citation: "引用", other: "其他" };

export interface QuoteLine {
  block: string;
  no: number | null;
  section: string;
  text: string;
  /** 起草人标成误拦的句子 */
  marked: boolean;
  /** 与承认范围的数额对不上 */
  off_scope: boolean;
}

/** 一区的一行。 */
export interface CheckedRow {
  item: string;
  state: string;
  kind: "reviewer" | "admission" | "partial_number";
  title: string;
  quote: string | null;
  block: string | null;
  block_no: number | null;
  inferred: boolean;
  /** 谁、什么时候、怎么处置的；null = 还没有人处置 */
  done: { by: string; at: string; action: string; note: string | null } | null;
  /** 签发人要重看：须他本人点过才算 */
  recheck: boolean;
  request_id: string | null;
  block_issue: string | null;
}

/** 二区的一行。 */
export interface ConfirmRow {
  item: string;
  state: string;
  kind: "procedural" | "admit" | "partial" | "unknown" | "release" | "compared";
  title: string;
  /** 起草人的建议与理由（谁定的） */
  by: string | null;
  told_by: string | null;
  choice: string | null;
  reason: string | null;
  scope: string | null;
  quotes: QuoteLine[];
  issue_ids: string[];
  warning: { text: string; item: string } | null;
  confirmed: boolean;
  returned: string | null;
  /** 他确认过，之后稿子或决定变了：那次确认作废，要重新点 */
  expired: boolean;
}

export interface Blocker {
  code: "pending_changes" | "unsaved" | "placeholder" | "decided_not_written" | "procedural" | "check_open" | "reviewer_open" | "unmapped" | "confirm" | "returned" | "stale" | "concurrent";
  text: string;
  count: number;
  items: { title: string; block: string | null; block_no: number | null; issue_id: string | null }[];
}

export interface SignoffView {
  applies: boolean;
  doc_type: DocType;
  litigation: boolean;
  artifact_version_id: string;
  sha256: string;
  refs_known: boolean;
  checked: CheckedRow[];
  confirm: ConfirmRow[];
  blockers: Blocker[];
  unseen: { key: string; title: string; no: number }[];
  other_open_requests: number;
  /** 算出来、却没有经过复算的数：提示人自己核，不拦签发 */
  unchecked_amounts: UncheckedAmount[];
  compared: { artifact_version_id: string; version: number; changed: { key: string; no: number | null; text: string }[] } | null;
}

export interface SignoffDeps extends PageDeps {
  /** 事项的当事人与我方地位（真名） */
  matterFacts: (matterId: string) => { stance: string; client: string | null; counterparty: string | null };
  /** 度量：签发页算出来的拦截记进本机账本 */
  onFindings?: (art: ArtRow, findings: readonly CheckFinding[]) => void;
}

interface Doc {
  blocks: CheckBlock[];
  keys: string[];
  projection: ReturnType<typeof projectDocx>;
  bytes: Buffer;
}

/** 按版本本身读（不含任何人没保存的工作副本）：签发签的就是这一版的字节。 */
export function docOf(deps: PageDeps, art: ArtRow): Doc {
  const bytes = originalBytes(deps, art);
  const projection = projectDocx(bytes);
  const { keys } = blockKeysOf(deps, art);
  const refs = blockRefs(deps, art.matter_id, art.artifact_version_id);
  let no = 0;
  const blocks = projection.blocks.map((b, i): CheckBlock => {
    const r = refs?.get(keys[i]!);
    return { key: keys[i]!, no: b.text.trim() ? ++no : null, kind: b.kind, text: b.text, section: projection.sections[b.section]?.title ?? "", issues: r && r.issues.length > 0 ? r.issues : null, inferred: r ? r.source === "model" || r.source === "unmatched" : true };
  });
  return { blocks, keys, projection, bytes };
}

/** 最近一次处置（同一份文件各版上的都算；内容没变编号与 state 就不变）。 */
function marksOf(deps: PageDeps, art: ArtRow, kind: "check.mark" | "signoff.confirm"): Map<string, { action: string; state: string; by: string; at: string; note: string | null }> {
  const ids = new Set(lineageVersions(deps, art).map((v) => v.artifact_version_id).concat(art.artifact_version_id));
  const out = new Map<string, { action: string; state: string; by: string; at: string; note: string | null }>();
  for (const r of listRecords(deps, art.matter_id, [kind])) if (ids.has(r.subject_id)) out.set(`${kind === "signoff.confirm" ? `${r.author}|` : ""}${r.body.item}`, { action: r.body.action, state: r.body.state, by: r.author, at: r.at, note: r.body.note ?? null });
  return out;
}

const typeOfDoc = (deps: SignoffDeps, art: ArtRow, doc: Doc): DocType => docTypeOf(docNameOf(deps.db, art, doc.blocks.map((b) => b.text)));

export function findingsOf(deps: SignoffDeps, art: ArtRow, doc: Doc = docOf(deps, art)): { findings: CheckFinding[]; issues: IssueView[]; docType: DocType; refsKnown: boolean } {
  const docType = typeOfDoc(deps, art, doc);
  const issues = listIssues(deps, art.matter_id);
  const refsKnown = blockRefs(deps, art.matter_id, art.artifact_version_id) !== null;
  return { findings: runDeliveryChecks({ docType, blocks: doc.blocks, issues, refsKnown, ourRoles: ourRolesOf(deps.matterFacts(art.matter_id).stance) }), issues, docType, refsKnown };
}

const isDocx = (art: ArtRow): boolean => /\.docx$/i.test(art.filename);
/** 一处修改说成一句：删了什么、加了什么，各取前 16 个字。签发页靠它分清同一段里的几处。 */
const brief = (t: string): string => ((x) => (x.length > 16 ? `${x.slice(0, 16).join("")}…` : x.join("")))([...t.replace(/\s+/g, " ").trim()]);
export const changeBrief = (c: { before: string; after: string }): string => (c.before && c.after ? `“${brief(c.before)}”改成“${brief(c.after)}”` : c.after ? `加上“${brief(c.after)}”` : c.before ? `删掉“${brief(c.before)}”` : "格式");
const plural = (b: Blocker["items"], n = 200): Blocker["items"] => b.slice(0, n);

export function signoffView(deps: SignoffDeps, art: ArtRow, userId: string): SignoffView {
  const doc = isDocx(art) ? docOf(deps, art) : null;
  const docType = doc ? typeOfDoc(deps, art, doc) : docTypeOf(art.filename);
  const base = { applies: isDocx(art), doc_type: docType, litigation: LITIGATION_DOCS.has(docType), artifact_version_id: art.artifact_version_id, sha256: art.sha256 };
  if (!doc) return { ...base, refs_known: false, checked: [], confirm: [], blockers: [], unseen: [], other_open_requests: 0, unchecked_amounts: [], compared: null };
  const { findings, issues, refsKnown } = findingsOf(deps, art, doc);
  deps.onFindings?.(art, findings);
  const marks = marksOf(deps, art, "check.mark");
  const mine = marksOf(deps, art, "signoff.confirm");
  const confirmOf = (item: string, state: string): { confirmed: boolean; returned: string | null; recheck: boolean; expired: boolean } => {
    const m = mine.get(`${userId}|${item}`);
    if (!m || m.state !== state) return { confirmed: false, returned: null, recheck: false, expired: m?.action === "confirm" };
    return { confirmed: m.action === "confirm", returned: m.action === "return" ? (m.note ?? "") : null, recheck: m.action === "recheck", expired: false };
  };
  const requests = listRequests(deps, art).filter((r) => !r.held);
  const keyNo = new Map(doc.blocks.map((b) => [b.key, b.no]));
  const blockOf = new Map(doc.blocks.map((b) => [b.key, b]));
  const blockers: Blocker[] = [];
  const add = (code: Blocker["code"], text: string, items: Blocker["items"]): void => void (items.length > 0 && blockers.push({ code, text, count: items.length, items: plural(items) }));

  // ── 未处理的修改（任何来源）
  const authors = authorsOf(art, null);
  const pend = pendingChanges({ art, draft: null, bytes: doc.bytes, projection: doc.projection, keys: doc.keys }, userId);
  // 本人改的（含按审查卡片逐张决定过的）不用再逐处点：保存成新的一版时并入正文
  const own = pend.filter((c) => originOfAuthor(c.change.author, authors, userId) === "self");
  const others = pend.filter((c) => !own.includes(c));
  add("pending_changes", `还有 ${others.length} 处修改没有处理`, others.map((c) => ({ title: `${{ ai: "AI 的", member: "同事的", self: "本人的", external: "外部的" }[originOfAuthor(c.change.author, authors, userId)]}修改：${changeBrief(c.change)}`, block: c.block, block_no: c.block ? (keyNo.get(c.block) ?? null) : null, issue_id: null })));
  const vs = lineageVersions(deps, art);
  const forks = concurrentVersions(vs);
  if (forks.length > 0 && (vs.at(-1)?.artifact_version_id === art.artifact_version_id || forks.some((v) => v.artifact_version_id === art.artifact_version_id)))
    add("concurrent", "还有一版没有合并：同一份文书有人各改出了一版", [...forks, vs.at(-1)!].filter((v) => v.artifact_version_id !== art.artifact_version_id).map((v) => ({ title: `第 ${vs.indexOf(v) + 1} 版：合进来，或写明以哪一版为准`, block: null, block_no: null, issue_id: null })));
  if (own.length > 0) add("unsaved", `你自己改的 ${own.length} 处还带着修订痕迹，保存成新的一版时并入正文`, [{ title: "你自己的修改，不用逐处处理", block: own[0]!.block, block_no: null, issue_id: null }]);
  else if (draftOf(deps, art.artifact_version_id, userId)) add("unsaved", "你在这一版上还有没保存成版本的改动", [{ title: "先保存或放弃改动", block: null, block_no: null, issue_id: null }]);

  // ── 一区
  const checked: CheckedRow[] = [];
  const row = (r: Omit<CheckedRow, "recheck">): void => {
    const c = confirmOf(r.item, r.state);
    checked.push({ ...r, recheck: c.recheck });
    // 重看之后签发人自己点过“确认”：视作本人处置
    if (c.confirmed && !r.done) checked[checked.length - 1]!.done = { by: userId, at: "", action: "confirm", note: null };
  };
  for (const q of requests.filter((r) => r.source === "reviewer" && REVIEWER_MUST.has(r.category ?? ""))) {
    const st = sha([q.request_id, q.status, q.status_at]);
    const closed = q.status === "done" || q.status === "declined";
    row({ item: `rq:${q.request_id}`, state: st, kind: "reviewer", title: `独立复核 · ${CATEGORY_LABEL[q.category ?? "other"]}：${q.text}`, quote: q.quote, block: q.blocks[0] ?? null, block_no: keyNo.get(q.blocks[0] ?? "") ?? null, inferred: false, done: closed ? { by: q.status_by ?? "", at: q.status_at ?? "", action: q.status, note: q.note } : null, request_id: q.request_id, block_issue: null });
  }
  for (const f of findings.filter((x) => x.kind === "admission" || x.kind === "partial_number")) {
    const m = marks.get(f.item);
    const ok = m?.action === "false_positive";
    row({ item: f.item, state: sha(f.item), kind: f.kind as "admission" | "partial_number", title: `系统拦下 · ${f.kind === "admission" ? "承认类用词" : "数额比对"}：${f.title}`, quote: f.quote, block: f.block, block_no: f.block_no, inferred: f.inferred, done: ok ? { by: m.by, at: m.at, action: "false_positive", note: m.note } : null, request_id: null, block_issue: f.issue_id });
  }
  const rowItems = (xs: CheckedRow[]): Blocker["items"] => xs.map((x) => ({ title: x.title, block: x.block, block_no: x.block_no, issue_id: x.block_issue }));
  add("reviewer_open", "独立复核提出的自认、事实、数额、引用类意见还没有逐条处置", rowItems(checked.filter((c) => c.kind === "reviewer" && !c.done)));
  add("check_open", "系统拦下的句子还没有处理：改稿，或标为误拦", rowItems(checked.filter((c) => c.kind !== "reviewer" && !c.done)));

  // ── 只能改稿或改决定的
  const fixItems = (k: CheckFinding["kind"]): Blocker["items"] => findings.filter((f) => f.kind === k).map((f) => ({ title: f.title, block: f.block, block_no: f.block_no, issue_id: f.issue_id }));
  add("placeholder", "还有没定回应方式的主张", fixItems("placeholder"));
  add("decided_not_written", "已经定了、还没写进稿子", fixItems("decided_not_written"));
  add("procedural", "程序性事项还没定提不提", fixItems("procedural"));

  // ── 二区
  const confirm: ConfirmRow[] = [];
  const push = (r: Omit<ConfirmRow, "confirmed" | "returned" | "expired" | "warning"> & { warning?: ConfirmRow["warning"] }): void => {
    const c = confirmOf(r.item, r.state);
    confirm.push({ warning: null, ...r, confirmed: c.confirmed, returned: c.returned, expired: c.expired });
  };
  const opp = issues.filter((i) => i.type === "opponent");
  if (docType === "answer" || docType === "statement" || docType === "cross_exam") {
    const warn = docType === "answer" ? limitationWarning(issues) : null;
    if (docType === "answer")
      for (const i of issues.filter((x) => x.type === "procedural" && x.choice !== "undecided")) {
        const d = procDef(i.track, i.proc_key);
        if (!d?.must) continue;
        const item = `proc:${i.issue_id}`;
        push({ item, state: sha([i.issue_id, i.choice, i.decision_reason]), kind: "procedural", title: `程序 · ${i.text}`, by: i.decided_by, told_by: i.told_by, choice: CHOICE_LABEL[i.choice] ?? i.choice, reason: [i.decision_reason, i.reason].filter(Boolean).join("；") || null, scope: null, quotes: [], issue_ids: [i.issue_id], ...(i.proc_key === "limitation" && warn ? { warning: { text: `稿中第 ${warn.order} 项承认了欠款：之后再提时效，可能被认为已同意履行`, item: `${warn.choice}:${warn.issue_id}` } } : {}) });
      }
    const quotesFor = (i: IssueView, all: boolean): QuoteLine[] => {
      const scope = new Set(scopeQuantitiesOf(i.scope ?? "").map((q) => q.norm));
      return doc.blocks
        .filter((b) => b.issues?.includes(i.issue_id))
        .flatMap((b) =>
          sentencesOf(b.text).flatMap((t) => {
            const qs = scopeQuantitiesOf(t);
            if (!all && qs.length === 0) return [];
            const off = i.choice === "partial" && qs.some((q) => !inScope(q.norm, scope));
            const fp = findings.some((f) => f.block === b.key && f.quote === t && marks.get(f.item)?.action === "false_positive");
            return [{ block: b.key, no: b.no, section: b.section, text: t, marked: fp, off_scope: off }];
          }),
        )
        .sort((a, b) => Number(b.off_scope) - Number(a.off_scope));
    };
    for (const i of opp.filter((x) => x.choice === "admit" || x.choice === "partial")) {
      const quotes = quotesFor(i, i.choice === "admit");
      push({
        item: `${i.choice}:${i.issue_id}`,
        state: sha([i.issue_id, i.choice, i.scope, i.text, quotes.map((q) => q.text)]),
        kind: i.choice === "admit" ? "admit" : "partial",
        title: `${i.choice === "admit" ? "承认" : "部分承认"} · 第 ${i.order} 项：${i.text}`,
        by: i.decided_by,
        told_by: i.told_by,
        choice: CHOICE_LABEL[i.choice] ?? null,
        reason: i.decision_reason,
        scope: i.scope,
        quotes,
        issue_ids: [i.issue_id],
        ...(warn?.issue_id === i.issue_id ? { warning: { text: "与时效抗辩有关", item: `proc:${issues.find((x) => x.proc_key === "limitation" && x.type === "procedural")?.issue_id ?? ""}` } } : {}),
      });
    }
    const unk = opp.filter((i) => i.choice === "unknown");
    // 我方自己的材料写着同一天的这件事：签发人要看得到，再决定认不认这个“不知情”
    const told = unk.length > 0 ? ownRecordsOfIssues(deps, art.matter_id, unk) : new Map<string, { filename: string; quote: string }>();
    const toldOf = (i: IssueView): string => (told.has(i.issue_id) ? `（我方《${told.get(i.issue_id)!.filename}》写着：“${told.get(i.issue_id)!.quote}”，答不知情可能站不住）` : "");
    if (unk.length > 0) push({ item: "unknown", state: sha(unk.map((i) => [i.issue_id, i.text, toldOf(i)])), kind: "unknown", title: `不知情（${unk.length} 项）：第 ${unk.map((i) => i.order).join("、")} 项${told.size > 0 ? `；其中 ${told.size} 项我方材料有记录` : ""}`, by: null, told_by: null, choice: "不知情，由对方举证", reason: null, scope: null, quotes: unk.map((i) => ({ block: "", no: null, section: `第 ${i.order} 项`, text: `${i.text}${toldOf(i)}`, marked: false, off_scope: false })), issue_ids: unk.map((i) => i.issue_id) });
  }
  // 带理由放行：没写理由的先拦着（起草人补），写了的由签发人确认
  const needReason = findings.filter((f) => f.release === "reason");
  add("check_open", "稿中缺少的回应要补写，或写一句理由请签发人确认", needReason.filter((f) => marks.get(f.item)?.action !== "explained").map((f) => ({ title: f.title, block: f.block, block_no: f.block_no, issue_id: f.issue_id })));
  for (const f of needReason) {
    const m = marks.get(f.item);
    if (m?.action === "explained") push({ item: `rel:${f.item}`, state: sha([f.item, m.note]), kind: "release", title: `带理由放行 · ${f.title}`, by: m.by, told_by: null, choice: null, reason: m.note, scope: null, quotes: f.quote ? [{ block: f.block ?? "", no: f.block_no, section: "", text: f.quote, marked: false, off_scope: false }] : [], issue_ids: f.issue_id ? [f.issue_id] : [] });
  }
  // 对方文书逐段对照：做过的按结果判；没做的由签发人自己勾
  if (docType === "answer" && opp.length > 0) {
    const pr = opponentProgress(deps, art.matter_id);
    if (pr && pr.unmapped > 0) add("unmapped", "对方文书还有段落没有对照", Array.from({ length: pr.unmapped }, () => ({ title: "对方文书里的一段", block: null, block_no: null, issue_id: null })));
    else if (!pr) push({ item: "compared", state: sha(["compared", art.sha256]), kind: "compared", title: "我已自行与对方文书逐段对照", by: null, told_by: null, choice: null, reason: null, scope: null, quotes: [], issue_ids: [] });
  }

  const returned = confirm.filter((c) => c.returned !== null);
  add("returned", "有标记退回的项：退回给起草人，或改为确认", returned.map((c) => ({ title: c.title, block: null, block_no: null, issue_id: c.issue_ids[0] ?? null })));
  add("confirm", "还有要你本人逐条确认的取舍", confirm.filter((c) => !c.confirmed && c.returned === null).map((c) => ({ title: c.title, block: null, block_no: null, issue_id: c.issue_ids[0] ?? null })));
  const recheck = checked.filter((c) => c.recheck);
  add("confirm", "标了“我要重看”的还没有确认", rowItems(recheck));

  // ── 按节看过（签发人本人）
  const unseen = sectionsOf(deps, art, doc.projection, doc.keys, userId).map((s, i) => ({ key: s.key, title: s.title || `第 ${i + 1} 节`, no: i + 1, seen: s.seen, from: s.from, to: s.to })).filter((s) => !s.seen && doc.projection.blocks.slice(s.from, s.to + 1).some((b) => b.text.trim())).map(({ key, title, no }) => ({ key, title, no }));
  // ── 未复算的数
  const rows = ((): ReturnType<typeof blocksOfSections>["rows"] => {
    try {
      return blocksOfSections(sectionsOfDocx(doc.bytes).sections).rows;
    } catch {
      return []; // 读不成表格结构的（外部文件的复杂表格）只看段落
    }
  })();
  const unchecked_amounts = uncheckedAmounts({ blocks: doc.blocks, rows: rows ?? [], calc: calcCentsOf(deps.db, art.matter_id), sources: sourceCents(deps.db, art.matter_id, issues) });
  // 没有对方主张要回应的稿子（上诉状、催告函……），不提“没有记下在回应哪一项”
  return { ...base, refs_known: refsKnown || !issues.some((i) => i.type === "opponent"), checked, confirm, blockers, unseen, unchecked_amounts, other_open_requests: requests.filter((r) => (r.status === "open" || r.status === "pending_adoption") && !(r.source === "reviewer" && REVIEWER_MUST.has(r.category ?? ""))).length, compared: comparedToLastSigned(deps, art, doc) };
}

/** 和上次签发的版本比：改了哪几段。 */
function comparedToLastSigned(deps: PageDeps, art: ArtRow, doc: Doc): SignoffView["compared"] {
  const versions = lineageVersions(deps, art);
  const at = versions.findIndex((v) => v.artifact_version_id === art.artifact_version_id);
  const prev = versions.slice(0, at < 0 ? versions.length : at).reverse().find((v) => v.status === "approved" || v.status === "issued" || deps.db.get(`SELECT 1 AS x FROM approvals WHERE artifact_version_id = ? AND decision = 'approved' AND assurance_level = 'device_signature'`, [v.artifact_version_id]));
  const pa = prev ? artOf(deps, prev.artifact_version_id) : null;
  if (!prev || !pa || !isDocx(pa)) return null;
  const old = docOf(deps, pa);
  const was = new Map(old.blocks.map((b) => [b.key, b.text]));
  const changed = doc.blocks.filter((b) => (b.text.trim() || was.get(b.key)?.trim()) && was.get(b.key) !== b.text).map((b) => ({ key: b.key, no: b.no, text: [...b.text].slice(0, 200).join("") }));
  return { artifact_version_id: prev.artifact_version_id, version: versions.indexOf(prev) + 1, changed };
}

/** 起草人做的处置：误拦、带理由放行。只认当前稿子里真有的那一条。 */
export function markCheck(deps: SignoffDeps, art: ArtRow, userId: string, p: { item: string; action: "false_positive" | "explained" | "clear"; note?: string | null }): void {
  const f = findingsOf(deps, art).findings.find((x) => x.item === p.item);
  if (!f) throw new DomainError("stale_change", "这一条已经变了，请刷新后再处理", 409);
  const note = typeof p.note === "string" ? p.note.trim().slice(0, 400) : "";
  if (p.action === "false_positive" && f.release !== "mark") throw new DomainError("validation", "这一条不能标误拦", 422);
  if (p.action === "explained") {
    if (f.release !== "reason") throw new DomainError("validation", "这一条要改稿或改决定，不能凭理由放行", 422);
    if ([...note].length < 4) throw new DomainError("validation", "请写一句理由（至少 4 个字），签发人会看到", 422);
  }
  writeRecord(deps, { matterId: art.matter_id, kind: "check.mark", subjectId: art.artifact_version_id, author: userId, body: { item: p.item, state: sha(p.item), action: p.action, ...(note ? { note } : {}) } });
}

/** 签发人逐条确认、退回、改回重看。state 由内核按当前内容算，界面带来的只用来核对没有看旧页面。 */
export function confirmItem(deps: SignoffDeps, art: ArtRow, userId: string, p: { item: string; state: string; action: "confirm" | "return" | "clear" | "recheck"; note?: string | null }): void {
  const v = signoffView(deps, art, userId);
  const c = v.confirm.find((x) => x.item === p.item);
  const k = v.checked.find((x) => x.item === p.item);
  const cur = c ?? k;
  if (!cur || cur.state !== p.state) throw new DomainError("stale_change", "这一条的内容刚刚变过，请看过新的再确认", 409);
  if (p.action === "recheck" && !k) throw new DomainError("validation", "只有已由他人核对的条目能改回重看", 422);
  writeRecord(deps, { matterId: art.matter_id, kind: "signoff.confirm", subjectId: art.artifact_version_id, author: userId, body: { item: p.item, state: cur.state, action: p.action, ...(p.note?.trim() ? { note: p.note.trim().slice(0, 400) } : {}) } });
}

/** 签发前的闸门。返回写进签发记录的摘要；不能签时抛错并给出差什么。 */
export function assertSignable(deps: SignoffDeps, art: ArtRow, userId: string): Record<string, unknown> | null {
  if (!isDocx(art)) return null;
  const v = signoffView(deps, art, userId);
  if (v.blockers.length > 0) throw new DomainError("signoff_incomplete", `还不能签发：${v.blockers.map((b) => b.text).join("；")}`, 409, { reason: "signoff", blockers: v.blockers.map((b) => ({ code: b.code, count: b.count, text: b.text })) });
  return {
    doc_type: v.doc_type,
    refs_known: v.refs_known,
    checked: v.checked.map((c) => ({ item: c.item, by: c.done?.by ?? null, action: c.done?.action ?? null })),
    confirmed: v.confirm.map((c) => ({ item: c.item, state: c.state })),
    // 没打开过的节可以签，但这一句进审计
    unseen_sections: v.unseen.map((s) => s.title.slice(0, 80)),
  };
}

/** 退回时给起草人的一段话：签发人写的加上标记退回的几项。 */
export function returnNote(deps: SignoffDeps, art: ArtRow, userId: string, note: string | null): string {
  const items = isDocx(art) ? signoffView(deps, art, userId).confirm.filter((c) => c.returned !== null) : [];
  return [note?.trim() || null, ...items.map((c) => `${c.title.slice(0, 60)}${c.returned ? `：${c.returned}` : ""}`)].filter(Boolean).join("；").slice(0, 200);
}

export const placeholderCount = (text: string): number => [...text.matchAll(PLACEHOLDER_RE)].length;
export type { RequestView };
export { parseManifest };

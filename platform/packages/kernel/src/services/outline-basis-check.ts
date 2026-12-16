/**
 * 律师确认过的法律依据，成稿里还在不在（V55 真实复验 m25：律师确认的提纲把劳动法第二十五条列为“上传代码”一项的依据，答辩书一字未提，也没告诉律师）。
 *
 * 取本任务已确认的最新一份论点提纲：保留的论点、保留的依据，逐条看正文有没有引到那部法的那一条；没有的合成一条查漏提示交回——
 * 补上，或者说明为什么不用。只看主文书（Word）的正文，不看表格：依据只写进核对清单不算用上。纯函数部分便于单测。
 */
import type { KernelDb } from "../db.ts";
import type { BlobStore } from "../blobs.ts";
import { latestAmountDocs } from "../executor/amount-reconcile.ts";
import { extractCitations } from "../tools/tools/citations.ts";
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";
import { CHECKLIST, typedName } from "./doc-type.ts";

export interface ConfirmedBasis {
  claim: string;
  law: string;
  article: number;
  /** 条文原文（提交提纲时带回的） */
  text?: string | undefined;
}

/** 只讲谁举证、怎么举证的条文：是用来自查的，写进文书多半替对方点明我方的负担（V55 m25：查漏提示逼着把解释（一）第四十二、四十四条硬塞进答辩书）。 */
const BURDEN = /举证(?:证明)?责任|承担举证|提供证据(?:证明)?|负担证明/;

const lawKey = (n: string): string => n.replace(/[《》〈〉\s]/g, "").replace(/中华人民共和国/g, "").replace(/[（(]\d{4}年?修[正订][）)]$/, "").replace(/[（(]/g, "(").replace(/[）)]/g, ")");
const CN = "零一二三四五六七八九十百千";
const isCnArticle = (n: number): string => {
  const d = (x: number): string => CN[x]!;
  if (n >= 1000) return `${d(Math.floor(n / 1000))}千${n % 1000 === 0 ? "" : (n % 1000 < 100 ? "零" : "") + isCnArticle(n % 1000)}`;
  if (n >= 100) return `${d(Math.floor(n / 100))}百${n % 100 === 0 ? "" : n % 100 < 10 ? `零${d(n % 100)}` : `${d(Math.floor((n % 100) / 10))}十${n % 10 === 0 ? "" : d(n % 10)}`}`;
  if (n >= 10) return `${n < 20 ? "" : d(Math.floor(n / 10))}十${n % 10 === 0 ? "" : d(n % 10)}`;
  return d(n);
};

/** 正文里引到的（法、条）；没有认出法名的条号也算引到，避免把写了简称的报成漏掉。 */
export function checkOutlineBasis(docs: readonly AmountDoc[], confirmed: readonly ConfirmedBasis[]): CrossIssue[] {
  const main = docs.filter((d) => d.kind === "docx" && !CHECKLIST.test(typedName(d)) && !/说明|复核意见|摘要/.test(typedName(d)));
  if (main.length === 0 || confirmed.length === 0) return [];
  const text = main.flatMap((d) => (d.paragraphs ?? []).map((p) => p.text)).join("\n");
  const cites = extractCitations(text).map((c) => ({ law: lawKey(c.law), article: c.article }));
  if (cites.length === 0) return []; // 整份没有引法条（如只列事实的文书）：不是“漏了某一条”
  const seen = new Set<string>();
  const missing = confirmed.filter((b) => {
    if (b.text && BURDEN.test(b.text)) return false;
    const k = `${lawKey(b.law)}#${b.article}`;
    if (seen.has(k)) return false;
    seen.add(k);
    const law = lawKey(b.law);
    if (cites.some((c) => c.article === b.article && (law.endsWith(c.law) || c.law.endsWith(law) || law.includes(c.law)))) return false;
    // 认不出法名的写法（自造的简称）：条号在正文里出现过、又没有归到别的法，按引到算
    return !(text.includes(`第${isCnArticle(b.article)}条`) && !cites.some((c) => c.article === b.article));
  });
  if (missing.length === 0) return [];
  const d = main[0]!;
  return [
    {
      key: `outline-basis|${d.filename}`,
      filename: d.filename,
      where: "全文",
      text: missing.map((m) => `${m.law}第${isCnArticle(m.article)}条`).join("；").slice(0, 120),
      problem: `律师确认论点时留下的这几条依据，正文没有引到（写法可以不同，不引也可能是对的）：${missing.slice(0, 6).map((m) => `《${m.law.replace(/^《|》$/g, "")}》第${isCnArticle(m.article)}条（用于“${m.claim.slice(0, 24)}…”）`).join("；")}${missing.length > 6 ? `；另有 ${missing.length - 6} 条` : ""}。`,
      fix: "逐条看：少了它论点就站不住的，补在那个论点的那一段（条文取原文核验过再写），并与前后文顺下来；只是用来自查、对我方不利、或正文已经用了更合适条文的，不补——不要为了“引到”另起一句。没用的在最终答复里一句话告诉律师。",
      must: false,
      judge: true,
    },
  ];
}

/** 确认过的论点所挂的约定事实，约定的后果（“视为严重违反……”）有没有写进正文（V55 真实任务 m25：合同写明“视为严重违反劳动纪律，公司可以解除”，答辩书只写“违反劳动合同第五条，解除具有依据”）。 */
export function checkAgreedEffect(docs: readonly AmountDoc[], facts: readonly { claim: string; statement: string }[]): CrossIssue[] {
  const main = docs.filter((d) => d.kind === "docx" && !CHECKLIST.test(typedName(d)) && !/说明|复核意见|摘要/.test(typedName(d)));
  if (main.length === 0) return [];
  const text = main.flatMap((d) => (d.paragraphs ?? []).map((p) => p.text)).join("").replace(/\s+/g, "");
  if (text.length < 400) return [];
  const missing = new Map<string, string>();
  for (const f of facts) {
    if (!/约定|载明|条款/.test(f.statement)) continue;
    for (const m of f.statement.matchAll(/(?<!不|不得)视为([^，。；、”"]{4,16})/g)) if (!text.includes(`视为${m[1]!.slice(0, 6)}`) && !text.includes(m[1]!)) missing.set(m[1]!, f.statement);
  }
  if (missing.size === 0) return [];
  const d = main[0]!;
  return [
    {
      key: `agreed-effect|${d.filename}`,
      filename: d.filename,
      where: "全文",
      text: [...missing.keys()].join("；").slice(0, 120),
      problem: `律师确认的论点用到了这几项约定，约定写明的后果正文没有写：${[...missing.values()].slice(0, 3).map((s) => `“${s.slice(0, 90)}”`).join("；")}。`,
      fix: "在用到这项约定的那一段，把约定的义务与后果按合同原文引出来（注明条号），再说事实符合哪一句；这项约定对我方不利、或者正文根本没用这项约定的，不补。",
      must: false,
      judge: true,
    },
  ];
}

export function runOutlineBasisIssues(deps: { db: KernelDb; blobs: BlobStore }, runId: string, matterId: string): CrossIssue[] {
  const row = deps.db.get<{ items: string; decisions: string | null }>(
    `SELECT items, decisions FROM argument_outlines WHERE run_id = ? AND matter_id = ? AND status = 'confirmed' ORDER BY seq DESC LIMIT 1`,
    [runId, matterId],
  );
  if (!row) return [];
  const items = JSON.parse(row.items) as { arg_id: string; claim: string; basis?: { law?: string; article?: number; article_text?: string | null; elements?: { facts?: { statement?: string }[] }[] }[]; facts?: { statement?: string }[] }[];
  const decisions = new Map((JSON.parse(row.decisions ?? "[]") as { arg_id: string; keep?: boolean; claim?: string | null; basis_keep?: number[] | null }[]).map((d) => [d.arg_id, d]));
  const confirmed = items.flatMap((x) => {
    const d = decisions.get(x.arg_id);
    if (d?.keep === false) return [];
    const keep = d?.basis_keep ? new Set(d.basis_keep) : null;
    return (x.basis ?? []).filter((b, i) => b.law && Number.isInteger(b.article) && (!keep || keep.has(i))).map((b) => ({ claim: d?.claim || x.claim, law: b.law!, article: b.article!, ...(b.article_text ? { text: b.article_text } : {}) }));
  });
  const agreed = items.flatMap((x) => {
    const d = decisions.get(x.arg_id);
    if (d?.keep === false) return [];
    return [...(x.facts ?? []), ...(x.basis ?? []).flatMap((b) => (b.elements ?? []).flatMap((e) => e.facts ?? []))].filter((f) => f.statement).map((f) => ({ claim: d?.claim || x.claim, statement: f.statement! }));
  });
  const docs = latestAmountDocs(deps, runId, matterId);
  return [...checkOutlineBasis(docs, confirmed), ...checkAgreedEffect(docs, agreed)];
}

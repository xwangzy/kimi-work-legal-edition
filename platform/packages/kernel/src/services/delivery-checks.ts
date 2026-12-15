/**
 * 交付前检查（V55 04 §3.4、§3.5）。这里全是确定性的：同一份稿子、同一组决定，结果永远一样。
 *
 * 承认类检查的前提是“这一段在回应哪一项主张”。对应关系确定的（起草时由占位与标记带出、随修改继承）按它判；
 * 没有对应记录、或对应是推断来的，照样拦，但标明“推断”。没有承认词的自认、回应是否到位靠模型复核，不在这里，界面上分开写。
 */
import { createHash } from "node:crypto";
import type { IssueView } from "./matter-record.ts";
import { PLACEHOLDER_RE, procDef } from "./issues.ts";

export interface CheckBlock {
  key: string;
  no: number | null;
  kind: string;
  text: string;
  section: string;
  /** 对应的主张；null = 本机没有这一段的对应记录 */
  issues: readonly string[] | null;
  /** 对应是推断的（继承不了、AI 新加的段） */
  inferred: boolean;
}

export type DocType = "answer" | "complaint" | "statement" | "cross_exam" | "other";
export function docTypeOf(filename: string): DocType {
  const t = filename.replace(/\.[a-z]+$/i, "");
  if (/管辖权?异议|反诉状|清单|对照表|提纲|备忘录|汇报|意见书|笔录|委托书|授权书/.test(t)) return "other";
  if (/答辩状|答辩书|答辩意见/.test(t)) return "answer";
  if (/起诉状|仲裁申请书|上诉状/.test(t)) return "complaint";
  if (/代理词|代理意见/.test(t)) return "statement";
  if (/质证意见/.test(t)) return "cross_exam";
  return "other";
}
export const LITIGATION_DOCS: ReadonlySet<DocType> = new Set(["answer", "complaint", "statement", "cross_exam"]);

const sha = (t: string): string => createHash("sha256").update(t).digest("hex").slice(0, 24);
export const sentencesOf = (t: string): string[] => t.split(/(?<=[。；！？!?;\n])/).map((x) => x.trim()).filter(Boolean);

/** 承认类用词。带否定的不算；写明是对方承认、认可的不算（那是对方的自认）。 */
const ADMIT_RE = /(?:没有|并无|无|不持)异议|无争议|属实|予以确认|确认(?:尚)?欠|认可|承认|自认/g;
const NEG_RE = /(?:不|未|没有|并未|并不|从未|拒绝|难以|无法|不能|不予|未予|非|并非|不应|不得)(?:能|予|予以|曾|作出?|以)?$/;
const THEIRS_RE = /(?:原告|申请人|被上诉人|上诉人|对方|其|第三人)(?:已|也|亦|曾|自己|在[^，。；]{0,20}中|当庭|明确|书面){0,3}$/;
export function admissionWords(sentence: string, ourRoles: readonly string[] = []): string[] {
  const out: string[] = [];
  for (const m of sentence.matchAll(ADMIT_RE)) {
    const before = sentence.slice(0, m.index);
    if (/^(?:认可|承认|属实|自认|予以确认)/.test(m[0]) && NEG_RE.test(before)) continue;
    const theirs = THEIRS_RE.exec(before);
    if (theirs && !ourRoles.some((r) => theirs[0].startsWith(r))) continue;
    out.push(m[0]);
  }
  return out;
}

/** 数额、日期、数量、比例，归一成可比的写法（386万元 = 3860000元；2024年3月12日 = 2024-03-12）。 */
export function quantitiesOf(text: string): { raw: string; norm: string }[] {
  const out: { raw: string; norm: string }[] = [];
  let t = text.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const take = (re: RegExp, f: (m: RegExpExecArray) => string): void => {
    t = t.replace(re, (...a) => {
      const m = a.slice(0, -2) as unknown as RegExpExecArray;
      out.push({ raw: m[0], norm: f(m) });
      return "　".repeat(m[0].length);
    });
  };
  const num = (x: string): number => Number(x.replace(/[,，\s]/g, ""));
  take(/(\d{4})\s*(?:年|-|\/|\.)\s*(\d{1,2})\s*(?:月|-|\/|\.)\s*(\d{1,2})\s*日?/g, (m) => `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`);
  take(/(\d{4})\s*年\s*(\d{1,2})\s*月/g, (m) => `${m[1]}-${m[2]!.padStart(2, "0")}`);
  take(/(\d[\d,，]*(?:\.\d+)?)\s*(亿|万|千)?\s*元/g, (m) => `${Math.round(num(m[1]!) * ({ 亿: 1e8, 万: 1e4, 千: 1e3 }[m[2] ?? ""] ?? 1) * 100) / 100}元`);
  take(/(\d[\d,，]*(?:\.\d+)?)\s*(%|％|‰)/g, (m) => `${num(m[1]!)}${m[2] === "‰" ? "‰" : "%"}`);
  take(/(\d[\d,，]*(?:\.\d+)?)\s*(台|吨|件|套|只|箱|公斤|千克|平方米|米|份|个月|天|日|次|批|辆|股)/g, (m) => `${num(m[1]!)}${m[2]}`);
  return out;
}

export interface CheckFinding {
  /** 稳定编号：内容变了编号就变，原来的标记自动失效 */
  item: string;
  kind: "placeholder" | "admission" | "partial_number" | "no_response" | "cross_exam" | "procedural" | "decided_not_written";
  title: string;
  quote: string | null;
  block: string | null;
  block_no: number | null;
  issue_id: string | null;
  issue_no: number | null;
  inferred: boolean;
  /** fix 只能改稿或改决定；mark 起草人可以标误拦；reason 签发人凭理由放行 */
  release: "fix" | "mark" | "reason";
}

const bigrams = (t: string): Set<string> => {
  const c = t.replace(/[^\p{L}\p{N}]/gu, "");
  return new Set(Array.from({ length: Math.max(0, c.length - 1) }, (_x, i) => c.slice(i, i + 2)));
};
const overlap = (a: string, b: string): number => {
  const A = bigrams(a);
  const B = bigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / Math.min(A.size, B.size);
};

/** 段落对应的主张；没有确定对应的按文字相近猜一个（只用来给律师指路，不用来放行）。 */
function issuesOfBlock(b: CheckBlock, opp: readonly IssueView[]): { list: IssueView[]; inferred: boolean } {
  if (b.issues && b.issues.length > 0) return { list: opp.filter((i) => b.issues!.includes(i.issue_id)), inferred: b.inferred };
  const best = opp.map((i) => [overlap(b.text, i.text), i] as const).sort((x, y) => y[0] - x[0])[0];
  return { list: best && best[0] >= 0.5 ? [best[1]] : [], inferred: true };
}

export interface CheckInput {
  docType: DocType;
  blocks: readonly CheckBlock[];
  issues: readonly IssueView[];
  /** 有没有段落对应记录（没有的整份按推断） */
  refsKnown: boolean;
  /** 我方在本案的诉讼地位（被告、答辩人…） */
  ourRoles?: readonly string[];
}

export function runDeliveryChecks(p: CheckInput): CheckFinding[] {
  const out: CheckFinding[] = [];
  const opp = p.issues.filter((i) => i.type === "opponent");
  const byNo = new Map(opp.map((i) => [i.order, i]));
  const at = (b: CheckBlock) => ({ block: b.key, block_no: b.no });

  // ① 还有占位：不能放行。已经定了只是没写出来的，单列一类，一次“按已定的写出来”解决
  for (const b of p.blocks)
    for (const m of b.text.matchAll(PLACEHOLDER_RE)) {
      const i = byNo.get(Number(m[1]));
      const decided = i !== undefined && i.choice !== "undecided";
      out.push({ item: `ph:${b.key}:${m[1]}`, kind: decided ? "decided_not_written" : "placeholder", title: decided ? `第 ${m[1]} 项已定，还没写进稿子` : `第 ${m[1]} 项还没定怎么回应`, quote: m[0], ...at(b), issue_id: i?.issue_id ?? null, issue_no: Number(m[1]), inferred: false, release: "fix" });
    }

  if ((p.docType === "answer" || p.docType === "statement" || p.docType === "cross_exam") && opp.length > 0) {
    for (const b of p.blocks) {
      if (b.kind === "heading" || b.kind === "title") continue;
      const { list, inferred } = issuesOfBlock(b, opp);
      for (const st of sentencesOf(b.text)) {
        const words = admissionWords(st, p.ourRoles);
        if (words.length === 0) continue;
        const admitted = list.filter((i) => i.choice === "admit");
        const partial = list.filter((i) => i.choice === "partial");
        // ② 承认类用词对不上律师选的“承认”“部分承认”。推断出来的对应不放行，只指路
        if ((admitted.length === 0 && partial.length === 0) || (inferred && b.issues === null && p.refsKnown)) {
          out.push({ item: `adm:${sha(st + "|" + list.map((i) => `${i.issue_id}=${i.choice}`).join())}`, kind: "admission", title: `写了“${[...new Set(words)].join("”“")}”，但律师没有选承认${list[0] ? `（对应第 ${list[0].order} 项，${inferred ? "推断" : "已记录"}）` : ""}`, quote: st, ...at(b), issue_id: list[0]?.issue_id ?? null, issue_no: list[0]?.order ?? null, inferred, release: "mark" });
          continue;
        }
        // ③ 部分承认：句中的数额、日期、数量要在“承认到哪里”之内
        if (admitted.length === 0 && partial.length > 0) {
          const scope = new Set(partial.flatMap((i) => quantitiesOf(i.scope ?? "").map((q) => q.norm)));
          for (const q of quantitiesOf(st)) {
            if (scope.has(q.norm)) continue;
            out.push({ item: `num:${sha(`${st}|${q.norm}|${partial.map((i) => i.scope).join()}`)}`, kind: "partial_number", title: `第 ${partial[0]!.order} 项只承认到“${partial[0]!.scope}”，这句出现了“${q.raw}”`, quote: st, ...at(b), issue_id: partial[0]!.issue_id, issue_no: partial[0]!.order, inferred, release: "mark" });
          }
        }
      }
    }
    // ④ 已定回应方式、稿中没有对应段落
    if (p.docType === "answer" && p.refsKnown) {
      const covered = new Set(p.blocks.flatMap((b) => b.issues ?? []));
      for (const i of opp) if (i.choice !== "undecided" && !covered.has(i.issue_id)) out.push({ item: `resp:${i.issue_id}:${i.choice}`, kind: "no_response", title: `第 ${i.order} 项已定，但稿中找不到单独的回应`, quote: i.text, block: null, block_no: null, issue_id: i.issue_id, issue_no: i.order, inferred: false, release: "reason" });
    }
  }

  // ⑤ 签发答辩状、仲裁答辩书时，五项程序性事项不能停在待定
  if (p.docType === "answer")
    for (const i of p.issues.filter((x) => x.type === "procedural")) {
      const d = procDef(i.track, i.proc_key);
      if (d?.must && i.choice === "undecided") out.push({ item: `proc:${i.issue_id}`, kind: "procedural", title: `${i.text}：还没定提不提（${d.last}提出）`, quote: null, block: null, block_no: null, issue_id: i.issue_id, issue_no: null, inferred: false, release: "fix" });
    }

  // ⑥ 质证意见：每份证据真实性、合法性、关联性、证明目的四项都要有意见
  if (p.docType === "cross_exam") out.push(...crossExamGaps(p.blocks));
  return out;
}

const FOUR = ["真实性", "合法性", "关联性", "证明目的"] as const;
/** 按表格行核对；同一行里某一栏空着、或整节没有提到某一项的列出来。 */
function crossExamGaps(blocks: readonly CheckBlock[]): CheckFinding[] {
  const out: CheckFinding[] = [];
  const groups = new Map<string, CheckBlock[]>();
  for (const b of blocks) groups.set(b.section, [...(groups.get(b.section) ?? []), b]);
  for (const [sec, bs] of groups) {
    if (!/证据\s*[一二三四五六七八九十\d]+|证据[（(]?[一二三四五六七八九十\d]+/.test(sec)) continue;
    const text = bs.map((b) => b.text).join("\n");
    const miss = FOUR.filter((f) => !text.includes(f) && !(f !== "证明目的" && /三性/.test(text)));
    if (miss.length > 0) out.push({ item: `xe:${sha(sec + miss.join())}`, kind: "cross_exam", title: `${sec}：没有${miss.join("、")}的意见`, quote: null, block: bs[0]!.key, block_no: bs[0]!.no, issue_id: null, issue_no: null, inferred: false, release: "reason" });
  }
  return out;
}

/** 时效抗辩没有选“提”，稿中又承认或部分承认了一项金钱债务：签发页在时效那一行提示。 */
export function limitationWarning(issues: readonly IssueView[]): IssueView | null {
  const lim = issues.find((i) => i.type === "procedural" && i.proc_key === "limitation");
  if (!lim || lim.choice === "raise") return null;
  return issues.find((i) => i.type === "opponent" && (i.choice === "admit" || i.choice === "partial") && /欠|货款|借款|本金|利息|租金|工程款|价款|款项|债务|元/.test(`${i.text}${i.scope ?? ""}`)) ?? null;
}

// ─── 导出对外版时的三项检查 ───

export type ExportCheck = { key: "tokens" | "parties" | "placeholders"; label: string; state: "ok" | "fail" | "na"; detail: string | null };

const TOKEN_RE = /〔[^〔〕]{1,12}·[0-9A-Z]{4,12}〕/g;
const OUR_ROLE: Readonly<Record<string, readonly string[]>> = {
  原告: ["原告", "起诉人", "上诉人", "申请人"],
  被告: ["被告", "答辩人", "被上诉人"],
  申请人: ["申请人", "申请执行人", "原告"],
  被申请人: ["被申请人", "答辩人", "被执行人", "被告"],
  上诉人: ["上诉人"],
  被上诉人: ["被上诉人", "答辩人"],
  第三人: ["第三人"],
};
const OPP_ROLE: Readonly<Record<string, readonly string[]>> = {
  原告: ["被告", "答辩人", "被上诉人"],
  被告: ["原告", "被答辩人", "上诉人"],
  申请人: ["被申请人", "答辩人", "被执行人"],
  被申请人: ["申请人", "被答辩人", "申请执行人"],
  上诉人: ["被上诉人"],
  被上诉人: ["上诉人", "被答辩人"],
  第三人: [],
};
export const ourRolesOf = (stance: string): readonly string[] => Object.entries(OUR_ROLE).sort((a, b) => b[0].length - a[0].length).find(([k]) => stance.includes(k))?.[1] ?? [];

/**
 * 当事人名称与诉讼地位交叉核对：我方的名字只出现在我方的位置上。只对诉讼文书做；
 * 事项里没填当事人或立场不是诉讼地位的，如实写“没法核对”，不打勾。
 */
export function exportChecks(p: { docType: DocType; text: string; filename: string; stance: string; client: string | null; counterparty: string | null }): ExportCheck[] {
  const tokens = [...new Set([...p.text.matchAll(TOKEN_RE), ...p.filename.matchAll(TOKEN_RE)].map((m) => m[0]))];
  const out: ExportCheck[] = [{ key: "tokens", label: "代号残留", state: tokens.length > 0 ? "fail" : "ok", detail: tokens.length > 0 ? `还有 ${tokens.length} 个代号没有换回真名：${tokens.slice(0, 3).join("、")}` : null }];
  if (!LITIGATION_DOCS.has(p.docType)) {
    out.push({ key: "parties", label: "当事人名称与地位", state: "na", detail: null }, { key: "placeholders", label: "回应方式占位", state: "na", detail: null });
    return out;
  }
  const key = Object.keys(OUR_ROLE).sort((a, b) => b.length - a.length).find((k) => p.stance.includes(k));
  const names = (v: string | null): string[] => (v ?? "").split(/[、,，;；\n]/).map((x) => x.trim()).filter((x) => x.length >= 2);
  const ours = names(p.client);
  const theirs = names(p.counterparty);
  if (!key || (ours.length === 0 && theirs.length === 0)) out.push({ key: "parties", label: "当事人名称与地位", state: "na", detail: "事项里没有填当事人或我方地位，没法核对，请自行核对首部" });
  else {
    const bad: string[] = [];
    const roleName = (role: string, name: string): boolean => new RegExp(`(?<!被|反诉|${role === "申请人" || role === "答辩人" || role === "上诉人" ? "被" : "本诉"})${role}(?:（[^）]{0,12}）)?\\s*[：:]?\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(p.text);
    const oursRoles = OUR_ROLE[key]!;
    const oppRoles = OPP_ROLE[key]!;
    for (const n of ours) for (const r of oppRoles) if (!oursRoles.includes(r) && roleName(r, n)) bad.push(`“${r}”后面写的是我方当事人“${n}”`);
    for (const n of theirs) for (const r of oursRoles) if (!oppRoles.includes(r) && roleName(r, n)) bad.push(`“${r}”后面写的是对方当事人“${n}”`);
    for (const n of ours) if (!p.text.includes(n)) bad.push(`稿中没有出现我方当事人“${n}”的全称`);
    out.push({ key: "parties", label: "当事人名称与地位", state: bad.length > 0 ? "fail" : "ok", detail: bad.length > 0 ? [...new Set(bad)].slice(0, 4).join("；") : null });
  }
  const ph = [...p.text.matchAll(PLACEHOLDER_RE)].length;
  out.push({ key: "placeholders", label: "回应方式占位", state: ph > 0 ? "fail" : "ok", detail: ph > 0 ? `还有 ${ph} 处` : null });
  return out;
}

/** 对外版的文件名：文书名-日期，不带内部文件名里的草稿、版本、内部版字样。 */
export function externalFilename(filename: string, date: string): string {
  const ext = /\.[a-z0-9]+$/i.exec(filename)?.[0] ?? ".docx";
  const name = filename
    .slice(0, filename.length - ext.length)
    .replace(TOKEN_RE, "")
    .replace(/[（(][^（）()]*(?:草稿|内部|修订|清洁|讨论|征求意见|对外|v\d+|第\s*\d+\s*版)[^（）()]*[）)]/gi, "")
    .replace(/[-_—\s]*(?:草稿|内部版|内部稿|修订稿|清洁稿|终稿|定稿|final|draft|v\d+)$/gi, "")
    .replace(/[-_—]\d{8}$/, "")
    .trim()
    .replace(/[-_—\s]+$/, "");
  return `${name || "文书"}-${date.replace(/-/g, "")}${ext}`;
}

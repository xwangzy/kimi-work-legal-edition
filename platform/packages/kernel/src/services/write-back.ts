/**
 * 任务结束时写回事项记录（V55 §4.2、02 报告 §4.2）：本案指示、采用的依据、取舍理由、新固定的事实。
 * 下一个任务只读得到事项记录，所以四样都要有交代——可以是“本次没有”，不能没说。
 *
 * 写进来的东西会在以后每个任务里照做，来源必须收紧：
 * - 指示与理由只收律师自己说过的原话（这次的委托、填写、追问、作答里逐字找得到）；材料里的话、助手的概括一律不收；
 * - 依据由内核在本机法规库里核过才收，条文原文也由内核取；类案须在本事项的外部检索结果里出现过；
 * - 理由只补给律师自己已经定了、还没写理由的争点，不改变决定。
 */
import { CitationState, DomainError, newId } from "@zr-legal/domain";
import type { Lawdb } from "@zr-legal/lawdb";
import { citationsVerify } from "../tools/tools/citations.ts";
import { lawGetArticle } from "../tools/tools/law.ts";
import { decideIssue } from "./issues.ts";
import { activeAuthorities, activeInstructions, listIssues } from "./matter-record.ts";
import type { FlowDeps } from "./review-flow.ts";
import { listRecords, writeRecord } from "./work-records.ts";

export const WRITE_BACK_TOOL = "record.write_back";

export interface WriteBackInput {
  instructions: { lawyer_words: string; about?: string }[];
  authorities: { law?: string; article?: number; case_no?: string }[];
  reasons: { no: number; lawyer_words: string }[];
  facts: string[];
}

export interface WriteBackAt {
  matterId: string;
  userId: string;
  runId: string;
  /** 分析截止日 */
  asOf: string;
  lawdb: Lawdb;
  /** 代号还原成真名 */
  restore: (t: string) => string;
  /** 律师在这次任务（含追问链）里说过的话，真名形态 */
  said: readonly string[];
}

export interface WrittenBack {
  instructions: string[];
  authorities: string[];
  reasons: string[];
  facts: number;
}

const norm = (t: string): string => t.replace(/[\s，。、；：！？,.;:!?“”"'‘’（）()【】\[\]]/g, "");
const END = /[，。；！？,;!?\n]/;
const NEGATES = /不|别|勿|未|没|莫|非|无须|无需|免|除非/;
const CONDITION = /^(?:如果|如|若|假如|假设|要是|除非|只有|万一)/;
/**
 * 这句话是不是律师完整说过的：须从分句开头抄到分句末尾。
 * “不要承认对方已经交货”抄成“承认对方已经交货”、“申请鉴定的事先不办”抄成“申请鉴定”，单看都是原话，意思却反了——本案指示以后每个任务都带上，不能错。
 */
export function saidWhole(said: string, words: string): "yes" | "cut" | "no" {
  const n = norm(words);
  const raw = [...said];
  // 归一化后的第 k 个字在原文的位置
  const at: number[] = [];
  raw.forEach((c, i) => norm(c) && at.push(i));
  const flat = [...norm(said)].join("");
  let found: "cut" | "no" = "no";
  for (let k = flat.indexOf(n); k >= 0; k = flat.indexOf(n, k + 1)) {
    const a = [...flat.slice(0, k)].length;
    const b = a + [...n].length - 1;
    let s = at[a]! - 1;
    while (s >= 0 && !END.test(raw[s]!)) s--;
    let e = at[b]! + 1;
    while (e < raw.length && !END.test(raw[e]!)) e++;
    const before = raw.slice(s + 1, at[a]!).join("");
    const after = raw.slice(at[b]! + 1, e).join("");
    // 同一句里的前一个分句是条件（“如果对方不同意，申请鉴定”）：只抄后半句，条件就丢了
    const sentence = raw.slice(0, Math.max(0, s + 1)).join("").split(/[。；！？;!?\n]/).at(-1) ?? "";
    const conditional = CONDITION.test(sentence.trim());
    if (!NEGATES.test(before) && !NEGATES.test(after) && !conditional) return "yes";
    found = "cut";
  }
  return found;
}
const cut = (v: unknown, n: number): string => [...String(v ?? "").replace(/\s+/g, " ").trim()].slice(0, n).join("");

export function writeBack(d: FlowDeps, at: WriteBackAt, input: WriteBackInput): { saved: WrittenBack; notes: string[]; known: { instructions: number; reasons: number } } {
  for (const k of ["instructions", "authorities", "reasons", "facts"] as const) if (!Array.isArray(input[k])) throw new DomainError("validation", `${k} 必填：这次没有就写空数组 []`, 422);
  const words = (v: unknown): string | null | "cut" => {
    const t = cut(at.restore(String(v ?? "")), 500);
    if ([...norm(t)].length < 4) return null;
    const r = at.said.map((x) => saidWhole(x, t));
    return r.includes("yes") ? t : r.includes("cut") ? "cut" : null;
  };
  const CUT = "只抄了半句，前后的“不”“如果”等没有抄进来，意思可能相反：请从这句话的开头抄到句末";
  const notes: string[] = [];
  const saved: WrittenBack = { instructions: [], authorities: [], reasons: [], facts: 0 };

  const have = new Map(activeInstructions(d, at.matterId).map((x) => [norm(x.text), x.id]));
  // 律师开工前写的指示、在争点页写的说明，早就在事项记录里：再交来不是“没保存”，不能让助手告诉律师还要补录
  const known = { instructions: 0, reasons: 0 };
  const holds = (recorded: string | null | undefined, v: unknown): boolean => {
    const t = cut(at.restore(String(v ?? "")), 500);
    return Boolean(recorded) && [...norm(t)].length >= 4 && saidWhole(recorded!, t) === "yes";
  };
  for (const [i, x] of input.instructions.slice(0, 20).entries()) {
    if (activeInstructions(d, at.matterId).some((y) => holds(y.text, x?.lawyer_words))) {
      known.instructions++;
      continue;
    }
    const t = words(x?.lawyer_words);
    if (t === "cut") {
      notes.push(`instructions 第 ${i + 1} 条没有保存：${CUT}`);
      continue;
    }
    if (!t) {
      notes.push(`instructions 第 ${i + 1} 条没有保存：lawyer_words 须逐字抄律师在这次任务里说过的话（委托说明、填写、追问或作答），不要概括，也不要抄材料`);
      continue;
    }
    const about = cut(at.restore(String(x?.about ?? "")), 40);
    const text = about ? `${about}：${t}` : t;
    if ([...have.keys()].some((k) => k === norm(text) || k === norm(t) || k.endsWith(norm(`：${t}`)) && !NEGATES.test(k.slice(0, -norm(t).length)))) continue; // 已经记过同一句
    // 互相包含又不相同的照存：律师改口（“这次不申请鉴定”→“申请鉴定”）不能当成重复丢掉
    const near = activeInstructions(d, at.matterId).find((x) => norm(x.text).includes(norm(t)) || norm(t).includes(norm(x.text)));
    if (near) notes.push(`instructions 第 ${i + 1} 条已保存，但与已有的本案指示“${near.text.slice(0, 60)}”可能相反或重复：在最终答复里提醒律师到“写法与要点”里留一条`);
    const id = newId("workItem");
    writeRecord(d, { matterId: at.matterId, kind: "instruction.set", subjectId: id, author: at.userId, body: { text, active: true, run_id: at.runId, ai: true } });
    have.set(norm(text), id);
    saved.instructions.push(id);
  }

  const names = new Set(activeAuthorities(d, at.matterId).map((x) => norm(x.name)));
  for (const [i, x] of input.authorities.slice(0, 40).entries()) {
    let name: string;
    let quote: string | null = null;
    let source: string;
    if (x?.case_no) {
      const no = cut(x.case_no, 80);
      const hit = [...norm(no)].length >= 6 && d.db.all<{ result: string | null }>(`SELECT result FROM research_jobs WHERE matter_id = ? AND status = 'done'`, [at.matterId]).some((r) => norm(r.result ?? "").includes(norm(no)));
      if (!hit) {
        notes.push(`authorities 第 ${i + 1} 项没有保存：本事项的外部检索结果里没有这个案号`);
        continue;
      }
      name = no;
      source = "外部检索";
    } else {
      const law = cut(x?.law, 120).replace(/^《|》$/g, "");
      const article = Number(x?.article);
      const v = law && Number.isInteger(article) ? citationsVerify(at.lawdb, { citations: [{ law, article }], as_of: at.asOf }).verdicts[0] : undefined;
      if (!v || (v.state !== CitationState.versionVerified && v.state !== CitationState.supportPending)) {
        notes.push(`authorities 第 ${i + 1} 项没有保存：法规库核不了或没有核过（${v?.reasons[0]?.replace(/^[a-z_]+:/, "").slice(0, 80) ?? "缺少法规名称或条号"}）；这条依据仍可写在最终答复里请律师核对`);
        continue;
      }
      const a = lawGetArticle(at.lawdb, { law, article, as_of: at.asOf });
      name = `《${v.matched_law_name ?? law}》第${article}条`;
      quote = a.found && a.text && a.reliability !== "demo_seed" ? [...a.text].slice(0, 4000).join("") : null;
      source = "本机法规库";
    }
    if (names.has(norm(name))) continue;
    names.add(norm(name));
    const id = newId("workItem");
    writeRecord(d, { matterId: at.matterId, kind: "authority.set", subjectId: id, author: at.userId, body: { name, quote, source, active: true, run_id: at.runId, ai: true } });
    saved.authorities.push(id);
  }

  const opp = listIssues(d, at.matterId).filter((i) => i.type === "opponent");
  for (const [i, x] of input.reasons.slice(0, 60).entries()) {
    const it = opp.find((o) => o.order === Number(x?.no));
    if (it && it.choice !== "undecided" && (holds(it.scope, x?.lawyer_words) || holds(it.decision_reason, x?.lawyer_words))) {
      known.reasons++;
      continue;
    }
    const t = words(x?.lawyer_words);
    if (!it || !t) {
      notes.push(`reasons 第 ${i + 1} 项没有保存：${!it ? "no 不是对方主张的序号" : "lawyer_words 须逐字抄律师说过的话"}`);
      continue;
    }
    if (it.choice === "undecided" || it.decided_by !== at.userId) {
      notes.push(`reasons 第 ${i + 1} 项没有保存：这一项${it.choice === "undecided" ? "律师还没定" : "是别的律师定的"}`);
      continue;
    }
    if (it.decision_reason) continue; // 律师自己写过理由的不动
    decideIssue(d, at.matterId, at.userId, { issue_id: it.issue_id, choice: it.choice, scope: it.scope, reason: t.slice(0, 1000), told_by: it.told_by });
    saved.reasons.push(it.issue_id);
  }

  const ids = [...new Set(input.facts.map(String))].slice(0, 500);
  saved.facts = ids.length > 0 ? (d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM matter_facts WHERE matter_id = ? AND status <> 'rejected' AND fact_id IN (${ids.map(() => "?").join(",")})`, [at.matterId, ...ids])?.n ?? 0) : 0;
  if (saved.facts < ids.length) notes.push(`facts 里有 ${ids.length - saved.facts} 个编号不是本事项的事实：新认定的事实先用 facts.submit 提交，再把编号写进来`);

  // 同一任务再次调用：并进已有的一份
  const prev = writtenBack(d, at.matterId, at.runId);
  const all: WrittenBack = {
    instructions: [...new Set([...(prev?.instructions ?? []), ...saved.instructions])],
    authorities: [...new Set([...(prev?.authorities ?? []), ...saved.authorities])],
    reasons: [...new Set([...(prev?.reasons ?? []), ...saved.reasons])],
    facts: Math.max(prev?.facts ?? 0, saved.facts),
  };
  writeRecord(d, { matterId: at.matterId, kind: "run.recorded", subjectId: at.runId, author: at.userId, body: { ...all } });
  return { saved, notes, known };
}

/** 这个任务写回过什么；没写回过是 null（写回了“本次没有”是四样皆空的一份）。 */
export function writtenBack(d: FlowDeps, matterId: string, runId: string): WrittenBack | null {
  const r = listRecords(d, matterId, ["run.recorded"], runId).at(-1);
  return r ? { instructions: r.body.instructions, authorities: r.body.authorities, reasons: r.body.reasons, facts: r.body.facts } : null;
}

/** 任务说明里的固定一句：哪些方法要写回由方法前言声明，内核照加。 */
export const WRITE_BACK_LINE =
  `【结束前记下本次】写最终答复之前，调用一次 ${WRITE_BACK_TOOL}，把四样写回事项记录，供以后的任务接着用：instructions——律师这次对本案的处理要求里以后也要照做的（逐字抄律师的原话，只管这一次的格式、篇幅要求不写）；` +
  "authorities——这次文书实际采用的法条与类案；reasons——律师对对方某项主张的回应说过理由的；facts——这次新提交的事实编号。某一样没有就写空数组，不要编。\n";

/** 没有写回时内核追问的固定一段。 */
export const WRITE_BACK_ASK =
  `【补记本次】任务已经交付，文书不要再改、不要再生成文件。还差一步：调用一次 ${WRITE_BACK_TOOL}，把这次任务里律师对本案的处理要求（逐字抄律师原话）、文书实际采用的法条与类案、律师说过的回应理由、新提交的事实编号写回事项记录；没有的写空数组。调用后只回复“已记下”三个字。`;

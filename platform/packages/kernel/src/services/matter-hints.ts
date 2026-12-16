/**
 * 事项里“系统已经看得到、律师还没登记”的两样东西（V55 四视角评审 L-6、D-2）：
 *
 * - 日期：律师在开始面板里填过举证期限、开庭日、收到起诉状的日期，只进了这次任务的提示词，期限总表却写“没有临近的期限”。
 *   这里把它们列出来，律师点一下带进登记表单；**不自动登记**——期限仍由人登记、由第二人核对（04 §3.6）；
 * - 阶段：新建时选了“立案前”，材料里已经有庭审笔录、判决书。按文书名与首部提示一句，改不改由律师点（阶段不由 AI 推断，这里也不用 AI）。
 *
 * 只读，不写任何东西；不出本机。
 */
import type { KernelDb } from "../db.ts";
import type { MatterStage } from "./matter-facts.ts";

type DateKind = "stated" | "served" | "standing";
/** 开始面板的字段 → 登记成什么。served = 送达日（推出答辩期等），stated = 文书写明的日期，standing = 起算日（届满日由期限工具算）。 */
export const DATE_ARGS: Readonly<Record<string, { name: string; kind: DateKind; rule_kind?: string }>> = {
  proof_deadline: { name: "举证期限", kind: "stated" },
  hearing_on: { name: "开庭", kind: "stated" },
  hearing: { name: "开庭", kind: "stated" },
  served_on: { name: "收到判决、裁定的日期", kind: "served" },
  received_on: { name: "收到诉状、申请书的日期", kind: "served" },
  deadline: { name: "提交期限", kind: "stated" },
  due_on: { name: "履行期最后一日（申请执行期间从这天起算）", kind: "standing", rule_kind: "enforcement_application" },
  left_on: { name: "离职日期（劳动仲裁一年时效从这天起算）", kind: "standing", rule_kind: "labor_arbitration_limitation" },
};
/** 开始面板里的日期，但不是期限、也不引出期限。新增日期字段时两边必须选一边（有用例比对）。 */
export const NOT_DEADLINE_ARGS: ReadonlySet<string> = new Set(["hired_on", "as_of", "effective_on", "meeting_on", "closing_date"]);

export interface DateHint {
  /** 稳定编号：同一事项同一名称同一天只有一条（律师点过“不用”的按它记）。 */
  key: string;
  matter_id: string;
  matter_title: string;
  name: string;
  date: string;
  kind: DateKind;
  /** standing：登记成哪一类常设期限 */
  rule_kind?: string;
  run_title: string;
}

export interface RegisteredDates {
  /** 已登记的期限（含办完的）：名称与日期。 */
  deadlines: readonly { name: string; due: string | null }[];
  /** 已登记的送达日。 */
  served: readonly string[];
  /** 已登记的常设期限：哪一类、从哪天起算。 */
  standing?: readonly { rule_kind: string | null; start: string | null }[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 任务里填过、还没登记的日期。已过去的开庭、举证期限不再提。纯函数。 */
export function unregisteredDates(
  runs: readonly { matter_id: string; matter_title: string; title: string; args: Record<string, unknown> }[],
  registered: (matterId: string) => RegisteredDates,
  today: string,
): DateHint[] {
  const out = new Map<string, DateHint>();
  for (const r of runs)
    for (const [arg, spec] of Object.entries(DATE_ARGS)) {
      const date = String(r.args[arg] ?? "").trim();
      if (!DATE.test(date)) continue;
      // 已经收到对方的仲裁申请书：时效已经因申请中断，不再提离职日
      if (arg === "left_on" && DATE.test(String(r.args.received_on ?? "").trim())) continue;
      if (spec.kind === "stated" && date < today) continue;
      const reg = registered(r.matter_id);
      // 同一天已有一项同类的算登记过；举证期限改过日子的照样提醒，律师自己看哪个对
      const has = spec.kind === "served" ? reg.served.includes(date) : spec.kind === "standing" ? (reg.standing ?? []).some((d) => d.rule_kind === spec.rule_kind && d.start === date) : reg.deadlines.some((d) => d.due === date && d.name.includes(spec.name.slice(0, 2)));
      const key = `${r.matter_id}|${spec.name}|${date}`;
      if (!has && !out.has(key)) out.set(key, { key, matter_id: r.matter_id, matter_title: r.matter_title, name: spec.name, date, kind: spec.kind, ...(spec.rule_kind ? { rule_kind: spec.rule_kind } : {}), run_title: r.title });
    }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** 一件事项（或全部进行中事项）里，任务填过的日期。每件只看最近 60 个任务。 */
export function runsWithDates(db: KernelDb, matterIds: readonly string[]): { matter_id: string; matter_title: string; title: string; args: Record<string, unknown> }[] {
  return matterIds.flatMap((mid) => {
    const title = db.get<{ title: string }>(`SELECT title FROM matters WHERE matter_id = ?`, [mid])?.title ?? "";
    return db
      .all<{ s: string | null }>(`SELECT input_snapshot AS s FROM runs WHERE matter_id = ? ORDER BY created_at DESC LIMIT 60`, [mid])
      .flatMap((r) => {
        try {
          const snap = JSON.parse(r.s ?? "{}") as { title?: unknown; skill_args?: unknown };
          const a = snap.skill_args;
          return a && typeof a === "object" && !Array.isArray(a) ? [{ matter_id: mid, matter_title: title, title: typeof snap.title === "string" && snap.title ? snap.title : "任务", args: a as Record<string, unknown> }] : [];
        } catch {
          return [];
        }
      });
  });
}

export interface StageHint {
  stage: MatterStage;
  filename: string;
  document_version_id: string;
  /** 给律师看的一句理由：“已经开过庭”。 */
  why: string;
}

const DISPUTE = new Set(["原告", "被告", "上诉人", "被上诉人", "第三人", "申请人", "被申请人", "用人单位", "劳动者"]);
const RANK: Partial<Record<MatterStage, number>> = { pre_filing: 0, arbitration: 1, first_instance: 2, second_instance: 3, retrial: 4, enforcement: 5 };

/** 一份材料说明案子走到了哪一步；看不出的返回 null。只认文书名与首部，不看正文里顺带提到的。 */
export function stageOfDocument(filename: string, text: string): { stage: MatterStage; why: string } | null {
  const name = filename.replace(/\.[a-z0-9]+$/i, "").replace(/\s+/g, "");
  // 类案、检索来的裁判文书、范本说的不是本案；自己还没交出去的稿子也说明不了案子走到哪一步
  if (/类案|案例|检索|参考|范本|模板|样本|草稿|初稿|讨论稿/.test(name)) return null;
  const head = text.slice(0, 260).replace(/[ \t　]+/g, "");
  const both = `${name}\n${head}`;
  const arb = /仲裁(?:委员会|庭|院|中心)|劳人仲|仲裁应诉|仲裁申请/.test(both);
  if (/^(?:[\d\-_.、]*)(?:.{0,10})(?:执行通知书|执行裁定书|终结本次执行|执行异议)/.test(name) || /\d{4}[）)][^\s，。]{0,8}执(?:恢|异|复|保)?\d*号/.test(head)) return { stage: "enforcement", why: "已经进入执行" };
  if (/再审(?:申请书|通知|裁定)|民申\d*号|民再\d*号/.test(both)) return { stage: "retrial", why: "已经进入再审" };
  if (/民终\s*\d*号|二审|上诉状/.test(both)) return { stage: "second_instance", why: "已经进入二审" };
  if (/庭审笔录|开庭笔录/.test(both)) return arb ? { stage: "arbitration", why: "仲裁已经开过庭" } : { stage: "first_instance", why: "已经开过庭" };
  if (/传票|应诉通知|举证通知|受理通知|民初\s*\d*号/.test(both) || /答辩状|答辩书|质证意见/.test(name)) return arb ? { stage: "arbitration", why: "仲裁已经受理" } : { stage: "first_instance", why: "法院已经受理" };
  return null;
}

/** 事项登记的阶段比材料显示的早时给一句提示；同样靠后的取走得最远的一份。纯函数。 */
export function stageHint(matter: { stance: string | null; stage: string | null }, docs: readonly { document_version_id: string; filename: string; text: string }[]): StageHint | null {
  if (!DISPUTE.has(matter.stance ?? "")) return null;
  const now = matter.stage ? (RANK[matter.stage as MatterStage] ?? 99) : -1;
  let best: StageHint | null = null;
  for (const d of docs) {
    const s = stageOfDocument(d.filename, d.text);
    if (s && (RANK[s.stage] ?? 0) > now && (!best || (RANK[s.stage] ?? 0) > (RANK[best.stage] ?? 0))) best = { ...s, filename: d.filename, document_version_id: d.document_version_id };
  }
  return best;
}

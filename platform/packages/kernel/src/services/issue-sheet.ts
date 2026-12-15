/**
 * “导出一页”（V55 06 §4.2）：争点清单排成一份 Word，给不用产品的合伙人看、批注、带回来。
 * 内部稿：下载时按内部稿带标识、留下载记录。只排已有的内容，不经模型。
 */
import type { DocBlock } from "@zr-legal/docx-engine";
import type { IssueView } from "./matter-record.ts";
import { procDef } from "./issues.ts";

const CHOICE: Readonly<Record<string, string>> = { lead: "主打", backup: "备用", drop: "不打", admit: "承认", deny: "否认", partial: "部分承认", unknown: "不知情", raise: "提", waive: "不提", later: "开庭前再定", undecided: "□ 待定" };

const said = (i: IssueView): string => {
  if (i.choice !== "undecided") return [CHOICE[i.choice] ?? i.choice, i.scope ? `承认到：${i.scope}` : "", i.decision_reason ?? ""].filter(Boolean).join("；");
  if (i.type === "opponent") return i.advice ? `□ 待定（AI 建议${i.advice === "deny" ? "否认" : "答“不知情”"}）` : "□ 待定";
  return CHOICE.undecided!;
};

export function issueSheet(matterTitle: string, issues: readonly IssueView[]): DocBlock[] {
  const of = (t: IssueView["type"]): IssueView[] => issues.filter((i) => i.type === t);
  const cell = (text: string, bold = false) => [{ text, ...(bold ? { bold: true } : {}) }];
  const table = (head: string[], rows: string[][]): DocBlock => ({ kind: "table", rows: [head.map((h) => cell(h, true)), ...rows.map((r) => r.map((c) => cell(c)))] });
  const out: DocBlock[] = [{ kind: "title", text: "争点与回应方式（请定）" }, { kind: "p", runs: [{ text: `事项：${matterTitle}。内部资料，不对外提供。请在“回应”一栏写明决定，交回后由经办人录入，并注明是谁决定的。` }] }];
  const court = of("court");
  if (court.length > 0) out.push({ kind: "h1", text: "法庭归纳的争议焦点" }, ...court.map((i): DocBlock => ({ kind: "li", marker: `${i.order}.`, runs: [{ text: i.text }] })));
  const proc = of("procedural");
  if (proc.length > 0) out.push({ kind: "h1", text: "程序性事项" }, table(["事项", "最后时点", "不提的后果", "提不提"], proc.map((i) => [`${i.text}${i.reason ? `（${i.reason}）` : ""}`, i.last_point ?? "", procDef(i.track, i.proc_key)?.consequence ?? "", said(i)])));
  const ours = of("ours");
  if (ours.length > 0) out.push({ kind: "h1", text: "我方可以打的点" }, table(["序号", "内容", "用不用"], ours.map((i) => [String(i.order), i.text, said(i)])));
  const opp = of("opponent");
  if (opp.length > 0)
    out.push(
      { kind: "h1", text: "对方的主张" },
      table(
        ["项", "对方的主张", "依据", "回应"],
        opp.map((i) => [String(i.order), i.text, [i.reason, ...i.evidence.map((e) => e.note ?? e.quote)].filter(Boolean).join("；") || "—", said(i)]),
      ),
    );
  return out;
}

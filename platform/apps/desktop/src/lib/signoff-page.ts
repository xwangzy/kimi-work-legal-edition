/**
 * 签发页与对外版导出页的纯函数（V55 06 §5.6、§5.7，04 §3.5）：每一条拦截跳到哪里、第二区每一行按钮怎么写、还能不能签、导出页差什么。
 */
import type { CheckedRow, ConfirmRow, ExternalView, QuoteLine, SignBlocker, SignoffView } from "../api-casework.ts";

export const docPath = (artifactId: string, block?: string | null): string => `/doc/${encodeURIComponent(artifactId)}${block ? `?block=${encodeURIComponent(block)}` : ""}`;
export const signoffPath = (artifactId: string): string => `/signoff/${encodeURIComponent(artifactId)}`;
export const exportPath = (artifactId: string): string => `/export/${encodeURIComponent(artifactId)}`;
export const issuesPath = (matterId: string, sub?: string | null): string => `/matter/${encodeURIComponent(matterId)}/issues${sub ? `/${encodeURIComponent(sub)}` : ""}`;

/** 一条拦截怎么处理：跳到成果页的段落、争点页的那一项，或本页的哪一区。 */
export type BlockerGo = { to: "nav"; path: string; label: string } | { to: "anchor"; id: string; label: string } | { to: "save"; label: string } | { to: "write"; label: string };
export function blockerGo(b: Pick<SignBlocker, "code" | "text">, item: { block: string | null; issue_id: string | null } | null, artifactId: string, matterId: string): BlockerGo {
  switch (b.code) {
    case "unsaved":
      return { to: "save", label: "保存成新的一版" };
    case "decided_not_written":
      return item?.block ? { to: "nav", path: docPath(artifactId, item.block), label: "看这一处" } : { to: "write", label: "按已定的写出来" };
    case "placeholder":
    case "procedural":
      return { to: "nav", path: issuesPath(matterId, item?.issue_id), label: "去定" };
    case "unmapped":
      return { to: "nav", path: issuesPath(matterId, "compare"), label: "去对照" };
    case "confirm":
    case "returned":
      return { to: "anchor", id: /重看/.test(b.text) ? "so-checked" : "so-confirm", label: "看下面" };
    case "reviewer_open":
    case "check_open":
      return /理由/.test(b.text) ? { to: "anchor", id: "so-reason", label: "去处理" } : { to: "anchor", id: "so-checked", label: "去处理" };
    case "concurrent":
      return { to: "nav", path: docPath(artifactId), label: "去合并" };
    default:
      return { to: "nav", path: docPath(artifactId, item?.block), label: "去处理" };
  }
}

/** 第一区每一行是怎么处置的。 */
export function doneText(r: Pick<CheckedRow, "done" | "kind">, names: Readonly<Record<string, string>>, when: (iso: string) => string): string {
  if (!r.done) return "";
  const who = names[r.done.by] ?? "同事";
  const act = r.done.action === "done" ? "已改稿" : r.done.action === "declined" ? "没有改" : r.done.action === "false_positive" ? "标为误拦" : "看过";
  return `${who}${r.done.at ? ` ${when(r.done.at)}` : ""} ${act}${r.done.note ? `：${r.done.note}` : ""}`;
}

/** 第二区每一行的确认按钮：写清确认的是什么。 */
export function confirmLabel(c: Pick<ConfirmRow, "kind" | "choice" | "quotes" | "issue_ids">): string {
  if (c.kind === "procedural") return c.choice?.startsWith("不") ? "确认不提" : c.choice === "提出" || c.choice === "提" ? "确认提" : "确认这样处理";
  if (c.kind === "admit") return "确认承认";
  if (c.kind === "partial") return "确认这个范围";
  if (c.kind === "unknown") return `确认这 ${c.issue_ids.length} 项`;
  if (c.kind === "release") return "确认放行";
  return "我已对照过";
}

/** 起草人的决定用争点页同一套短词。 */
const WORDS: Readonly<Record<string, string>> = { 提出: "提", 不提出: "不提", 稍后决定: "开庭前再定", 主张: "主打", 备位主张: "备用", 不主张: "不打" };
export const choiceWords = (c: string | null): string => (c ? (WORDS[c] ?? c) : "");

/** 部分承认展开的句子超过 3 句时：先给与承认范围对不上的，其余折叠。 */
export function splitQuotes(q: readonly QuoteLine[]): { shown: QuoteLine[]; rest: QuoteLine[] } {
  if (q.length <= 3) return { shown: [...q], rest: [] };
  const off = q.filter((x) => x.off_scope);
  const shown = off.length > 0 ? off : q.slice(0, 1);
  return { shown: [...shown], rest: q.filter((x) => !shown.includes(x)) };
}

/** 还没打开过的节：一句放在顶上，一句放在签发按钮旁。 */
export function unseenLine(u: SignoffView["unseen"]): string | null {
  if (u.length === 0) return null;
  const t = u.map((x) => x.title);
  return `你还没打开过的节（${t.length}）：${t.slice(0, 5).join(" · ")}${t.length > 5 ? " 等" : ""}`;
}
export const unseenShort = (u: SignoffView["unseen"]): string | null => (u.length === 0 ? null : u.length <= 3 ? `${u.map((x) => `“${x.title}”`).join("、")}你还没打开过` : `还有 ${u.length} 节你没打开过`);

export const countConfirm = (v: Pick<SignoffView, "confirm">): { total: number; confirmed: number; returned: number } => ({ total: v.confirm.length, confirmed: v.confirm.filter((c) => c.confirmed).length, returned: v.confirm.filter((c) => c.returned !== null).length });

// ── 导出页 ──
export const PENDING_LABEL = [
  ["ai", "AI"],
  ["member", "同事"],
  ["external", "外部"],
  ["self", "你自己"],
] as const;
export const pendingTotal = (p: ExternalView["pending"]): number => p.ai + p.member + p.external + p.self;
export const pendingLine = (p: ExternalView["pending"]): string => PENDING_LABEL.map(([k, l]) => `${l} ${p[k]} 处`).join(" · ");
/** 只剩本人改的（含按审查卡片逐张决定过的）：送签发时并入正文，不用再逐处点。 */
export function pendingText(p: ExternalView["pending"]): string {
  const total = pendingTotal(p);
  if (total === p.self) return `你自己改的 ${total} 处还带着修订痕迹。送签发时会并入正文，不用逐处处理。`;
  return `还没处理的修改：${pendingLine(p)}。${p.self > 0 ? `你自己的 ${p.self} 处送签发时会并入正文；其余 ${total - p.self} 处先处理完` : `先处理完这 ${total} 处`}，才能导出对外版。`;
}

/** 通过时把查的结果说成一句话（检查名本身像是在说有问题）。 */
const PASSED: Readonly<Record<string, string>> = { tokens: "没有残留的代号", parties: "当事人名称与诉讼地位对得上", placeholders: "没有待定的回应方式" };
/** 导出页每一项检查：没查过的写“不适用”，不打勾。 */
export function checkLine(c: ExternalView["checks"][number]): { mark: "✓" | "✕" | "–"; text: string; tone: "ok" | "bad" | "info" } {
  if (c.state === "na") return { mark: "–", text: `${c.label}：${c.detail ?? "不适用"}`, tone: "info" };
  return c.state === "ok" ? { mark: "✓", text: PASSED[c.key] ?? c.label, tone: "ok" } : { mark: "✕", text: `${c.label}${c.detail ? `：${c.detail}` : ""}`, tone: "bad" };
}

/** 带修订痕迹时：和内部版本比较，内部删掉的内容对方看得到。 */
export function baselineWarning(v: Pick<ExternalView, "baselines">, id: string | null): string | null {
  const b = v.baselines.find((x) => x.artifact_version_id === id);
  return b && !b.exported ? "这一版没有发出去过：内部删掉的内容会以删除线出现在对方看到的修订里。" : null;
}

/** 审合同工作台：对外版要卡片全部决定完。 */
export function cardsLeftText(open: number): string | null {
  return open > 0 ? `还有 ${open} 张卡片没决定；全部决定完才能出对外版。` : null;
}

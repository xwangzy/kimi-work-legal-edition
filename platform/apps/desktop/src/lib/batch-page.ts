/** 批量文书页的纯函数（V55 R-15）：进度一句话、每份的状态、每项怎么说、核对完接着看哪一份。 */
import type { BatchField, BatchRow, BatchSummary, BatchView, FieldState } from "../api-batch.ts";

type Tone = "green" | "orange" | "red" | "gray" | "blue";
/** 这张卡能批量做（lib/scenarios.ts）：开始面板里给一个入口。 */
export const BATCH_CARD = "enforcement";
export const BATCH_HINT = "每份判决、调解书或裁决书出一份强制执行申请书：AI 先从原件里抄出要写的内容，系统逐字和原件比对，你核对过的才写进文书。";
const OPEN: ReadonlySet<FieldState> = new Set(["differ", "doubt", "missing"]);
export const needsYou = (f: Pick<BatchField, "state">): boolean => OPEN.has(f.state);

export function rowStatus(r: BatchRow): { text: string; tone: Tone } {
  switch (r.state) {
    case "reading":
      return { text: "正在读", tone: "gray" };
    case "unread":
      return { text: "还没读", tone: "gray" };
    case "failed":
      return { text: "没读成", tone: "orange" };
    case "open":
      return { text: `${r.open} 处要你定`, tone: "orange" };
    case "ready":
      return { text: "等你核对", tone: "gray" };
    case "checked":
      return { text: "核对好了", tone: "green" };
    case "made":
      return { text: r.doc?.differs.length ? "文书改过" : "已生成", tone: r.doc?.differs.length ? "orange" : "green" };
    case "stale":
      return { text: r.open > 0 ? `${r.open} 处要你定` : r.checked ? "要重新生成" : "改过，要再核对", tone: "orange" };
    case "gone":
      return { text: "原件已移出", tone: "gray" };
  }
}
/** 可以生成：核对好了，还没有生成过或表里又改过。 */
export const canMake = (r: BatchRow): boolean => !!r.checked && r.state !== "made" && r.state !== "gone" && !r.doc?.edited;
export const toRead = (v: BatchView): BatchRow[] => v.rows.filter((r) => r.state === "unread" || r.state === "failed");

export function progressLine(v: BatchView): string {
  const n = (...s: BatchRow["state"][]): number => v.rows.filter((r) => s.includes(r.state)).length;
  const made = n("made");
  // 生成后改过表、又核对好了的：和核对好的一样，等着重新生成
  const redo = v.rows.filter((r) => r.state === "stale" && r.checked).length;
  const parts = [
    n("reading") > 0 && `正在读 ${n("reading")} 份`,
    n("failed") > 0 && `${n("failed")} 份没读成`,
    n("unread") > 0 && `${n("unread")} 份还没读`,
    n("open", "ready", "stale") > redo && `${n("open", "ready", "stale") - redo} 份待核对`,
    n("checked") + redo > 0 && `${n("checked") + redo} 份核对好了`,
    made > 0 && `${made} 份已生成`,
  ].filter(Boolean);
  return made === v.rows.length ? `${made} 份都已生成` : `共 ${v.rows.length} 份：${parts.join("，")}`;
}
export function summaryLine(b: BatchSummary): string {
  const parts = [b.reading > 0 && `正在读 ${b.reading}`, b.failed > 0 && `没读成 ${b.failed}`, b.unread > 0 && `还没读 ${b.unread}`, b.open > 0 && `待核对 ${b.open}`, b.checked > 0 && `核对好 ${b.checked}`, b.made > 0 && `已生成 ${b.made}`].filter(Boolean);
  return b.made === b.total ? `${b.total} 份都已生成` : `${b.total} 份：${parts.join("，")}`;
}

/** 一项的来历：律师一眼知道这个值是哪来的、信不信得过。 */
export function stateText(f: BatchField): string {
  switch (f.state) {
    case "ok":
      return "和原件一致";
    case "differ":
      return "和原件不同";
    case "doubt":
      return "要你看一眼";
    case "missing":
      return "还没有";
    case "none":
      return "原件没写";
    case "edited":
      return `${f.by ?? "同事"}填的`;
    case "kept":
      return `${f.by ?? "同事"}看过`;
    case "skipped":
      return `${f.by ?? "同事"}定了不写`;
    case "calc":
      return "系统算的";
  }
}

export interface FieldGroup {
  id: string;
  title: string;
  /** 可以去掉的一名当事人、一笔款 */
  drop: string | null;
  fields: BatchField[];
}
const no = (g: string): number => Number(g.slice(1));
/** 按文书、申请执行人、被执行人、给付内容、怎么申请分段；当事人与款项一名一段。 */
export function groupsOf(fields: readonly BatchField[]): FieldGroup[] {
  const pick = (keys: readonly string[]): BatchField[] => keys.map((k) => fields.find((f) => f.key === k)).filter((f): f is BatchField => !!f);
  const party = (side: "a" | "r", title: string): FieldGroup[] => {
    const ids = [...new Set(fields.filter((f) => new RegExp(`^${side}\\d+\\.`).test(f.key)).map((f) => f.key.split(".")[0]!))];
    return ids.map((id, i) => ({ id, title: ids.length > 1 ? `${title} ${i + 1}` : title, drop: ids.length > 1 ? id : null, fields: fields.filter((f) => f.key.startsWith(`${id}.`)) }));
  };
  const monies = [...new Set(fields.filter((f) => /^m\d+\./.test(f.key)).map((f) => f.key.split(".")[0]!))].sort((x, y) => no(x) - no(y));
  return [
    { id: "doc", title: "生效文书", drop: null, fields: pick(["doc_name", "issuer", "case_no", "cause", "issued_on", "effective_on"]) },
    ...party("a", "申请执行人"),
    ...party("r", "被执行人"),
    { id: "orders", title: "给付内容", drop: null, fields: pick(["orders", "due", "due_on", "interest", "delay"]) },
    ...monies.map((id) => ({ id, title: "款项", drop: id, fields: fields.filter((f) => f.key.startsWith(`${id}.`)) })),
    { id: "apply", title: "怎么申请", drop: null, fields: pick(["paid", "court", "clues"]) },
  ];
}
/** 表里的一格：几名当事人合起来写；有要处理的就标。 */
export function cell(r: BatchRow, col: "case_no" | "a" | "r" | "effective_on"): { text: string; key: string; flag: boolean } {
  const fs = col === "a" || col === "r" ? r.fields.filter((f) => new RegExp(`^${col}\\d+\\.name$`).test(f.key)) : r.fields.filter((f) => f.key === col);
  const bad = fs.find(needsYou);
  return { text: fs.map((f) => f.value ?? (f.state === "skipped" ? "不写" : "")).filter(Boolean).join("、"), key: (bad ?? fs[0])?.key ?? "", flag: !!bad };
}
export function moneyText(cents: number): string {
  const [i, f] = (cents / 100).toFixed(2).split(".") as [string, string];
  return `${i.replace(/\B(?=(\d{3})+$)/g, ",")}${f === "00" ? "" : `.${f}`}`;
}
/** 核对完这一份，接着看哪一份：往后找第一份还要看的，找不到从头找。 */
export function nextRow(rows: readonly BatchRow[], after: string): string | null {
  const i = rows.findIndex((r) => r.document_version_id === after);
  const want = (r: BatchRow): boolean => r.document_version_id !== after && (r.state === "open" || r.state === "ready" || (r.state === "stale" && !r.checked));
  return ([...rows.slice(i + 1), ...rows.slice(0, Math.max(i, 0))].find(want) ?? null)?.document_version_id ?? null;
}
/** 还空着同一项的有几份（向哪个法院、有没有履行过可以一次填）。 */
export const emptyCount = (v: BatchView, key: string): number => v.rows.filter((r) => r.state !== "reading" && r.fields.some((f) => f.key === key && f.state === "missing")).length;
/** 作出文书的法院，各份相同的给出来作建议。 */
export function courtGuess(v: BatchView): string | null {
  const c = new Set(v.rows.flatMap((r) => r.fields.filter((f) => f.key === "issuer" && f.state === "ok" && /法院$/.test(f.value ?? "")).map((f) => f.value!)));
  return c.size === 1 ? [...c][0]! : null;
}
/** 申请执行的二年：过了、快到了才说。 */
export function applyLine(r: BatchRow): { text: string; warn: boolean } | null {
  const a = r.apply_by;
  if (!a) return null;
  const d = `${Number(a.date.slice(0, 4))}年${Number(a.date.slice(5, 7))}月${Number(a.date.slice(8, 10))}日`;
  return a.past ? { text: `申请执行的期限已在${d}届满（${a.basis}）`, warn: true } : { text: `最晚${d}申请执行${a.days <= 90 ? `，还剩 ${a.days} 天` : ""}（${a.basis}）`, warn: a.days <= 90 };
}

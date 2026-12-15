/**
 * 第 74 批（V48，D-327）：团队共享事项里成果复核签发的界面纯函数——交给谁复核、流程条、流程条下的一句话、退回意见。
 *
 * 状态由内核按同事电脑同步过来的签名记录推算（review.completeness 的 review_flow）；这里只管怎么说。
 * 流程条：甲提交 → 等丙复核 → 丙签发 → 已发送（丙，时间）；本人写“你”。个人事项没有 review_flow，复核页照旧用 reviewSteps。
 * 律师层不讲签名、链头、序号、中继（用例 b74-review-ui 把这几个词作为文案门禁）。
 */
import { dayTime } from "./labels.ts";

export interface FlowPerson {
  user_id: string;
  name: string | null;
  is_me: boolean;
}
export interface ReviewCandidate extends FlowPerson {
  role: string;
}
/** 内核 review.completeness → review_flow（团队共享事项；个人事项为 null）。 */
export interface ReviewFlowView {
  team: true;
  my_role: string | null;
  can_sign: boolean;
  candidates: ReviewCandidate[];
  default_assignee: string | null;
  submitted_by: FlowPerson | null;
  submitted_at: string | null;
  assignee: FlowPerson | null;
  approved_by: FlowPerson | null;
  approved_at: string | null;
  returned_by: FlowPerson | null;
  returned_at: string | null;
  /** 送签发时写的一句话（旧内核没有） */
  submit_note?: string | null;
  return_note: string | null;
  withdrawn_by: FlowPerson | null;
  sent_by: FlowPerson | null;
  sent_at: string | null;
  invalid: number;
  pending: number;
  can_reassign: boolean;
  can_withdraw: boolean;
}

/** 退回意见至多 200 字（与内核同一上限）。 */
export const RETURN_NOTE_MAX = 200;

/** 人名：本人写“你”；名单里没有名字写“本所同事”。纯函数。 */
export function personName(p: Pick<FlowPerson, "name" | "is_me"> | null | undefined, fallback = "本所同事"): string {
  if (!p) return fallback;
  if (p.is_me) return "你";
  return p.name?.trim() || fallback;
}

/** 候选的角色叫法（与事项成员页同一套）。 */
const ROLE_HINT: Record<string, string> = { owner: "负责人", issuer: "一起办 · 可签发" };

/** “交给谁复核”的下拉选项：负责人在前，写明角色。纯函数。 */
export function reviewerOptions(cands: readonly ReviewCandidate[]): { value: string; label: string; hint: string }[] {
  return cands.map((c) => ({ value: c.user_id, label: personName(c), hint: ROLE_HINT[c.role] ?? "" }));
}

/** 缺省交给谁：内核给的缺省（第一位负责人），不在候选里时取第一位；没有候选为 null。纯函数。 */
export function defaultReviewer(flow: Pick<ReviewFlowView, "candidates" | "default_assignee"> | null | undefined): string | null {
  if (!flow || flow.candidates.length === 0) return null;
  return flow.candidates.some((c) => c.user_id === flow.default_assignee) ? flow.default_assignee : flow.candidates[0]!.user_id;
}

/** 主按钮的字：“交给乙复核” / “自己复核签发”（第 74 批 FX9，设计评分 P11-2：原“交给自己复核”）。纯函数。 */
export function submitLabel(flow: Pick<ReviewFlowView, "candidates"> | null | undefined, assignee: string | null): string {
  const c = flow?.candidates.find((x) => x.user_id === assignee);
  if (!c) return "提交复核";
  return c.is_me ? "自己复核签发" : `交给${personName(c)}复核`;
}

/**
 * 核对清单里的检查项去掉方法包内部的文件路径（第 74 批 FX9，设计评分 P11-3：“函件类型的必备要素（见 references/letter-types.md）齐全”）。
 * 只删括注里的路径与单独露出的 *.md 路径，检查项本身的字不改（签发记录按原清单摘要核对）。纯函数。
 */
export function checkItemText(t: string): string {
  return t
    .replace(/[（(]\s*(?:见|参见|详见)?\s*[\w./-]*\.md\s*[）)]/g, "")
    .replace(/(?:见|参见|详见)\s*[\w./-]+\.md/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** 已签发 / 已发出后，原“签发前须处理”的那几条改说成签发时已知悉（第 74 批 FX9，设计评分 P11-4）。纯函数。 */
export function signedBlockersText(blockers: readonly string[], signer: string | null): string | null {
  if (blockers.length === 0) return null;
  // 只留事实那半句（“文件里还有 10 处待补占位（【待填】等）”），去掉签发前的操作说明（“：发出前须补齐，签发时勾选……”）
  const facts = blockers.map((b) => b.split("：")[0]!.trim()).filter(Boolean);
  return `签发时已知悉：${facts.join("；")}${signer ? `（${signer}）` : ""}`;
}

export interface FlowStep {
  key: string;
  label: string;
  state: "done" | "now" | "todo";
}

/**
 * 流程条（团队共享事项）：甲提交 → 等丙复核 → 丙签发 → 已发送（丙，时间）。
 * - 草稿：草稿 → 复核 → 签发；被退回的草稿：甲提交 → 丙退回 → 签发；
 * - 待复核：甲提交 → 等丙复核 → 签发；
 * - 已签发：甲提交 → 丙复核 → 丙签发；已发送再加“已发送（丙，11 月 28 日 14:20）”；
 * - 被新版本取代等其它状态：照常三段、都不点亮。纯函数。
 */
export function teamReviewSteps(status: string, flow: ReviewFlowView, now = Date.now()): FlowStep[] {
  const sub = flow.submitted_by ? `${personName(flow.submitted_by)}提交` : "草稿";
  const signer = flow.approved_by ? personName(flow.approved_by) : null;
  if (status === "issued" || status === "approved") {
    const steps: FlowStep[] = [
      { key: "draft", label: sub, state: "done" },
      { key: "pending_review", label: `${signer ?? personName(flow.assignee)}复核`, state: "done" },
      { key: "approved", label: `${signer ?? ""}签发`, state: "done" },
    ];
    if (status === "issued" || flow.sent_at) steps.push({ key: "issued", label: `已发送（${personName(flow.sent_by)}，${dayTime(flow.sent_at, now)}）`, state: "done" });
    return steps;
  }
  if (status === "pending_review") {
    return [
      { key: "draft", label: sub, state: "done" },
      { key: "pending_review", label: `等${personName(flow.assignee)}复核`, state: "now" },
      { key: "approved", label: "签发", state: "todo" },
    ];
  }
  if (status === "draft" && flow.returned_by && flow.submitted_by) {
    return [
      { key: "draft", label: sub, state: "done" },
      { key: "rejected", label: `${personName(flow.returned_by)}退回`, state: "now" },
      { key: "approved", label: "签发", state: "todo" },
    ];
  }
  const live = status === "draft";
  return [
    { key: "draft", label: "草稿", state: live ? "now" : "todo" },
    { key: "pending_review", label: "复核", state: "todo" },
    { key: "approved", label: "签发", state: "todo" },
  ];
}

/** 流程条下的一句话（没有可说的为 null）。纯函数。 */
export function reviewFlowNote(status: string, flow: ReviewFlowView): string | null {
  if (status === "pending_review") {
    if (flow.assignee?.is_me) return flow.submitted_by && !flow.submitted_by.is_me ? `${personName(flow.submitted_by)}交给你复核：核对后签发，或写一句意见退回。` : "交给你自己复核了：核对后签发。";
    return `已交给${personName(flow.assignee)}复核；${flow.can_sign ? "你也能签发。" : "签发后你这里会同步显示。"}`;
  }
  if (status === "draft" && flow.returned_by && flow.submitted_by) {
    const when = flow.returned_at ? `（${dayTime(flow.returned_at)}）` : "";
    // 第 74 批 FX9（设计评分第二轮 P11-2）：复核人自己的页面——已退回给提交人，等他改完再交回
    if (returnedToOther(flow)) return `已退回给${personName(flow.submitted_by)}${when}${flow.return_note ? `：${flow.return_note.replace(/[。．.！!？?；;，,\s]+$/, "")}` : ""}。等他改完再交回。`;
    return flow.return_note ? `${personName(flow.returned_by)}退回${when}：${flow.return_note}` : `${personName(flow.returned_by)}退回了${when}：改好后重新提交。`;
  }
  if (status === "draft" && flow.withdrawn_by) return `${personName(flow.withdrawn_by)}撤回了复核：可以重新提交。`;
  return null;
}

/** 这台电脑上的本人退回了同事提交的稿子（稿子回到提交人手里；第 74 批 FX9，P11-2）。纯函数。 */
export function returnedToOther(flow: Pick<ReviewFlowView, "returned_by" | "submitted_by">): boolean {
  return !!flow.returned_by?.is_me && !!flow.submitted_by && !flow.submitted_by.is_me;
}

/** 有核对不通过、没计入的签发或复核记录时的一句（如实说没计入、为什么可能）。纯函数。 */
export function invalidRecordsText(n: number): string | null {
  if (!(n > 0)) return null;
  return `有 ${n} 条同事电脑上的签发或复核记录核对不通过，没有计入：签的人当时不是负责人或“一起办 · 可签发”，或者记录被改过。请找负责人核实。`;
}

/** 签发区说明：这台电脑上的本人不能签发时说一句（只看、一起办）。纯函数。 */
export function cannotSignText(flow: Pick<ReviewFlowView, "my_role" | "assignee">): string {
  if (flow.my_role === "viewer") return "你在这个事项里是“只看”：能看到复核进度，不能提交复核或签发。";
  return `签发要负责人或“一起办 · 可签发”的同事来做${flow.assignee && !flow.assignee.is_me ? `：现在等${personName(flow.assignee)}复核` : ""}。`;
}

/** 退回意见：压成一行、至多 200 字；空为 undefined（不传）。纯函数。 */
export function returnNoteOf(v: string): string | undefined {
  const s = v.replace(/\s+/g, " ").trim();
  return s ? [...s].slice(0, RETURN_NOTE_MAX).join("") : undefined;
}

/**
 * 首页提示条里“被退回”的一句（第 74 批 FX9，验收 A·P3-2）：一份写“方承泽退回了 1 份”，几份同一人写“方承泽退回了 3 份”，几位同事写“3 份被退回”。纯函数。
 */
export function returnedNoticeText(items: readonly { returned_by_name: string | null }[]): string | null {
  if (items.length === 0) return null;
  const names = new Set(items.map((x) => x.returned_by_name?.trim() || ""));
  const one = names.size === 1 ? [...names][0] : "";
  return one ? `${one}退回了 ${items.length} 份` : `${items.length} 份被退回`;
}

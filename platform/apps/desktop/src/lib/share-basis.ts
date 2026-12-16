/**
 * 第 74 批（V48，D-324）：团队共享的“共享依据”——界面一侧的纯函数（用例 b74-share-basis-ui；内核 services/share-basis.ts）。
 *
 * - 把事项设为团队共享（新建时选“团队共享”、或个人事项改为团队共享）时，负责人选一项依据：没有缺省；“其他”须写一句说明；出处可空。
 * - 选的时候把边界写清：同事能看全部材料与成果；中软只保存打不开的加密副本；移出同事会换新密钥、但已到他电脑上的收不回；
 *   客户要求只由你经办时选“只有我”。
 * - 它不是客户授权：是否同步由律所规则决定；AI 用前仍要客户授权依据（D-216）。授权卡与数据去向页里只占“选团队共享时已发生”一段的一行。
 * - 已有的团队共享事项（没有依据）照常同步：负责人打开事项时提示“补记共享依据”，同事看到“负责人还没补记共享依据”。
 * 律师层不讲中继、证书、密钥纪元（“换新密钥”是 D-308 起已有的说法）。
 */
import type { ShareBasisKind, ShareBasisView } from "../api.ts";

/** “11 月 28 日”（本地日期；读不出返回空串）。与 lib/authorization.ts monthDay 同一写法——这里不引它，免得 team-matters ↔ authorization 成环。 */
function monthDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

/** 三项依据（顺序即界面顺序；没有缺省）。 */
export const SHARE_BASIS_OPTIONS: readonly { v: ShareBasisKind; label: string; hint: string }[] = [
  { v: "engagement_team", label: "委托合同 / 授权委托书约定由本所律师团队承办", hint: "合同或授权委托书里写明由本所律师（团队）承办" },
  { v: "client_consent", label: "已另行告知客户并取得同意", hint: "邮件、确认函、补充协议等" },
  { v: "other", label: "其他", hint: "写一句说明" },
];
/** 出处（合同编号或文件名）至多 60 字；“其他”的说明至多 100 字（与内核同一上限）。 */
export const SHARE_BASIS_REF_MAX = 60;
export const SHARE_BASIS_NOTE_MAX = 100;
export const SHARE_BASIS_NOTE_PLACEHOLDER = "例如：法律援助指派，所内规定";
export const SHARE_BASIS_REF_PLACEHOLDER = "合同编号或文件名（可不填）";

/** 表单的状态。 */
export interface ShareBasisDraft {
  kind: ShareBasisKind | null;
  note: string;
  ref: string;
}
export const EMPTY_SHARE_BASIS: ShareBasisDraft = { kind: null, note: "", ref: "" };

const len = (s: string) => Array.from(s.trim()).length;

/** 还差什么（null = 齐了）：没选依据 / 选了“其他”没写说明 / 超长。纯函数。 */
export function shareBasisMissing(d: ShareBasisDraft): string | null {
  if (!d.kind) return "选一项共享依据后可继续";
  if (d.kind === "other" && len(d.note) === 0) return "选“其他”时写一句说明";
  if (d.kind === "other" && len(d.note) > SHARE_BASIS_NOTE_MAX) return `说明至多 ${SHARE_BASIS_NOTE_MAX} 字`;
  if (len(d.ref) > SHARE_BASIS_REF_MAX) return `出处至多 ${SHARE_BASIS_REF_MAX} 字`;
  return null;
}

export function shareBasisReady(d: ShareBasisDraft): boolean {
  return shareBasisMissing(d) === null;
}

/** 要提交给内核的一项（没齐返回 null）；“其他”以外不带说明，出处空着不带。纯函数。 */
export function shareBasisToSubmit(d: ShareBasisDraft): { basis: ShareBasisKind; note?: string; ref?: string } | null {
  if (!shareBasisReady(d) || !d.kind) return null;
  const note = d.note.trim();
  const ref = d.ref.trim();
  return { basis: d.kind, ...(d.kind === "other" && note ? { note } : {}), ...(ref ? { ref } : {}) };
}

/** 把事项设为团队共享之前要知道的四件事（确认框与新建表单同一套；D-324）。纯函数。 */
export function shareBoundaryLines(): string[] {
  return [
    "加进来的同事能看到这个事项的全部材料与成果。",
    "中软只保存打不开的加密副本，看不到内容。",
    "移出同事会换新密钥，他拿不到此后的新内容；已到他电脑上的收不回。",
    "客户要求只由你经办的，请选“只有我”。",
  ];
}

/** 撤回 AI 授权与停止同步的边界（授权卡、数据去向页同一句；D-323）。 */
export const SYNC_STOP_TEXT = "撤回 AI 授权只停用 AI；要停止同事之间同步，请移出同事（会换新密钥）或删除事项（同时删除中软上的加密副本）。";

/** 依据一句：三项的说法；“其他”带上说明。纯函数。 */
export function shareBasisText(v: Pick<ShareBasisView, "basis" | "label" | "note">): string {
  const label = SHARE_BASIS_OPTIONS.find((o) => o.v === v.basis)?.label ?? v.label;
  return v.basis === "other" && v.note ? `其他：${v.note}` : label;
}

/** “11 月 28 日 王律师记录”（记录人是设置它的负责人；没有姓名时只写日期）。纯函数。 */
export function shareBasisRecorded(v: Pick<ShareBasisView, "recorded_at" | "recorded_by_name">): string {
  const when = monthDay(v.recorded_at);
  return [when, v.recorded_by_name ? recordedBy(v.recorded_by_name) : when ? "记录" : ""].filter(Boolean).join(" ");
}

/**
 * 授权卡“选团队共享时已发生”与数据去向页里“共享依据”那一行。
 * 有依据：“委托合同 / 授权委托书约定由本所律师团队承办 · 出处 委托代理合同 2026-018 号 · 11 月 28 日 王律师记录”；
 * 没有依据：负责人看到“还没记录：请补记”，同事看到“负责人还没补记”，不知道角色时“还没记录（由负责人补记）”；旧内核（undefined）不出这一行（null）。纯函数。
 */
export function shareBasisLine(v: ShareBasisView | null | undefined, isOwner: boolean | null): string | null {
  if (v === undefined) return null;
  // 不知道本人是不是负责人（从事项列表发起、旧内核没给角色）：只说没记录、由谁补记
  if (v === null) return isOwner === true ? "还没记录：请在事项页补记共享依据" : isOwner === false ? "负责人还没补记共享依据" : "还没记录（由负责人补记）";
  return [shareBasisText(v), v.ref ? `出处 ${v.ref}` : "", shareBasisRecorded(v)].filter(Boolean).join(" · ");
}

/**
 * 事项页的提示（D-324：第 73 批建的团队共享事项没有依据——不拦同步）。
 * 负责人：一句说明 +“补记共享依据…”；同事：“负责人还没补记共享依据”（只读，不给按钮）。
 * 有依据、不是团队共享、旧内核没给这一项、已被移出或负责人已删除、已结案时不出现。纯函数。
 */
export function shareBasisPrompt(
  m: { collab_scope?: string | null; share_basis?: ShareBasisView | null; my_role?: string | null; lifecycle?: string | null },
  o: { removed?: boolean; deleted?: boolean } = {},
): { text: string; canRecord: boolean } | null {
  if (m.collab_scope !== "team" || m.share_basis !== null || o.removed || o.deleted || (m.lifecycle ?? "active") !== "active") return null;
  return m.my_role === "owner"
    ? { text: "这个团队共享事项还没记录共享依据（为什么可以让同事看到全部材料与成果）。同步照常进行；补记一次即可，同事会看到依据与记录人。", canRecord: true }
    : { text: "负责人还没补记共享依据。同步照常进行；补记后你会在“数据去向记录”里看到依据与记录人。", canRecord: false };
}

/** “王主任记录”“Amy 记录”：名字以拉丁字母或数字结尾时与“记录”之间空一格。 */
export function recordedBy(name: string): string {
  return `${name}${/[A-Za-z0-9]$/.test(name) ? " " : ""}记录`;
}

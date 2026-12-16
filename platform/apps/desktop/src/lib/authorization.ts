/**
 * 客户授权的纯函数（第 48 批，D-202；界面见 components/Consent.tsx）。可单测。
 */
import { recordedBy } from "./share-basis.ts";
import { reconfirmReason } from "./team-matters.ts";
import type { MatterBasis } from "../api.ts";

/** 新建事项时这一案的授权情况。 */
export type AuthChoice = "authorized" | "pending" | "local_only";
/** 四项依据怎么记下的（内核 basis_source）。 */
export type BasisSource = "engagement_terms" | "confirmed" | null;

/** 选“已取得”时记录的四项：委托/保密、个人信息、次处理者为已确认；敏感事项的特别条件仍待确认（须逐案确认）。 */
export function basisForChoice(choice: AuthChoice, sensitiveMatter: boolean): MatterBasis {
  if (choice === "authorized") return { engagement: "confirmed", personal_info: "confirmed", sensitive: sensitiveMatter ? "pending" : "not_applicable", subprocessor: "confirmed" };
  return { engagement: "pending", personal_info: "pending", sensitive: sensitiveMatter ? "pending" : "not_applicable", subprocessor: "pending" };
}

/** 开始任务时补记授权：只把待确认的项改为已确认；“不适用”保持；敏感项只在律师勾选了单独同意时确认。 */
export function basisAfterConfirm(cur: MatterBasis | undefined, opts: { general: boolean; sensitive: boolean }): MatterBasis {
  const b: MatterBasis = cur ?? { engagement: "pending", personal_info: "pending", sensitive: "not_applicable", subprocessor: "pending" };
  const up = (v: MatterBasis[keyof MatterBasis], on: boolean) => (on && v === "pending" ? "confirmed" : v);
  return { engagement: up(b.engagement, opts.general), personal_info: up(b.personal_info, opts.general), subprocessor: up(b.subprocessor, opts.general), sensitive: up(b.sensitive, opts.sensitive) };
}

/** 补记时要律师确认哪几项：一般授权（委托/个人信息/次处理者有待确认）与敏感个人信息的单独同意。 */
export function confirmNeeds(b: MatterBasis | undefined): { general: boolean; sensitive: boolean } {
  if (!b) return { general: true, sensitive: false };
  return { general: b.engagement === "pending" || b.personal_info === "pending" || b.subprocessor === "pending", sensitive: b.sensitive === "pending" };
}

/** 事项里“客户授权”一句话（事项头、事项列表共用）。第 51 批：带上依据出处（截短；完整出处在悬停与事项日志里）。 */
export function authorizationLine(m: { consent_status?: string; basis_complete?: boolean; basis_source?: string | null; basis_ref?: string | null; basis_reconfirm?: boolean; basis_state?: string; data_level?: string }): string {
  if (m.consent_status === "refused" || m.data_level === "L3b") return "客户要求不上云";
  if (!m.basis_complete) return "尚未记录客户授权";
  // D-225：四项已齐但没有出处的早期记录（或逐项记录留下的）——下次用 AI 时补记一次
  if (m.basis_state === "needs_ref") return "待补记 · 早期记录缺少出处";
  // 次处理者清单更新后，按旧清单记录的授权须重新确认（内核 basis_reconfirm；下次用 AI 时在开始前确认里处理）
  if (m.basis_reconfirm) return "须重新确认 · AI 次处理者有变化";
  const ref = m.basis_ref ? `（${shortRef(m.basis_ref)}）` : "";
  if (m.basis_source === "engagement_terms") return `已取得 · 按委托合同条款${ref}`;
  if (m.basis_source === "separate_consent") return `已取得 · 客户书面同意${ref}`;
  return m.basis_source === "confirmed" ? "已取得 · 律师确认" : "已取得";
}

/* ── 第 51 批（D-216）：每个事项第一次用 AI 时逐案记录授权依据 ──
   合规核验结论：律师点“确认”不等于客户授权；授权依据是每一份委托合同（或客户的书面同意），不是律师的一次声明。
   所以记录的是“依据类型 + 可核对的出处 + 当时告知的次处理者清单版本”，设置里的常用条款只用来预填。 */

/** 授权依据的类型（内核 basis_source）。 */
export type BasisKind = "engagement_terms" | "separate_consent";
export const BASIS_KIND_LABELS: Record<BasisKind, { label: string; hint: string; placeholder: string }> = {
  engagement_terms: { label: "委托合同中的 AI 条款", hint: "合同里写明使用 AI 辅助及次处理者", placeholder: "如：委托代理合同第 9 条" },
  separate_consent: { label: "客户单独书面同意", hint: "补充协议、确认函、邮件等", placeholder: "如：11 月 18 日客户邮件同意" },
};
/** 出处最长 200 字（与内核同一上限）。 */
export const BASIS_REF_MAX = 200;

/** 记录表单的状态。 */
export interface AuthRecord {
  kind: BasisKind | null;
  ref: string;
  /** 敏感个人信息已取得单独同意（只在敏感事项要求）。 */
  sensitive: boolean;
}

/**
 * 记录表单的初始值：重新确认（次处理者清单变了）时沿用本事项原来的依据；律师设了常用条款时预选“委托合同中的 AI 条款”并填好出处；
 * 否则不预选（不替律师选）。纯函数。
 */
export function initialRecord(defaults: { engagement_terms?: boolean; default_ref?: string | null } | null | undefined, matter: { basis_source?: string | null; basis_ref?: string | null }): AuthRecord {
  if ((matter.basis_source === "engagement_terms" || matter.basis_source === "separate_consent") && matter.basis_ref) return { kind: matter.basis_source, ref: matter.basis_ref, sensitive: false };
  if (defaults?.engagement_terms && defaults.default_ref) return { kind: "engagement_terms", ref: defaults.default_ref, sensitive: false };
  return { kind: null, ref: "", sensitive: false };
}

/** 能不能提交：选了依据类型、写了出处（不超长），敏感事项另勾了单独同意。纯函数。 */
export function recordReady(r: AuthRecord, needSensitive: boolean): boolean {
  const ref = r.ref.trim();
  return !!r.kind && ref.length > 0 && ref.length <= BASIS_REF_MAX && (!needSensitive || r.sensitive);
}

/**
 * 当前清单覆盖得了的旧版本（第 74 批 D-323）：团队共享事项曾另记一份 sp-2026-11-team（多写了同事之间同步的加密副本），
 * 范围比现在的 sp-2026-11 宽——按它记的授权视为已覆盖，不要求重新确认（与内核 noticeCovered 同一口径）。
 */
const NOTICE_COVERS: Readonly<Record<string, readonly string[]>> = { "sp-2026-11": ["sp-2026-11-team"], "sp-2026-12": ["sp-2026-11", "sp-2026-11-team"], "sp-2026-12b": ["sp-2026-12", "sp-2026-11", "sp-2026-11-team"] };

/**
 * 第 78 批：清单 sp-2026-12 新增托管智能体与专业数据库服务方。按旧清单记的授权照常覆盖模型推理（不提示重新确认），
 * 但 L2 以上事项发起专业数据库检索须按新清单重新记录一次——事项页据此给一行提示（与内核 externalNoticeCovered 同一口径）。纯函数。
 */
export function externalNoticeOutdated(m: { basis_notice_version?: string | null }, current: string | null | undefined): boolean {
  return !!m.basis_notice_version && !!current && m.basis_notice_version !== current;
}

/** 本事项的授权是否因次处理者清单更新而须重新确认（旧记录没有版本的不算；当前清单覆盖得了的旧版本不算）。纯函数。 */
export function needsReconfirm(m: { basis_notice_version?: string | null }, current: string | null | undefined): boolean {
  if (!m.basis_notice_version || !current || m.basis_notice_version === current) return false;
  return !(NOTICE_COVERS[current] ?? []).includes(m.basis_notice_version);
}

/* ── D-225：逐项记录同样要出处；授权记录可回溯（事项页、签发页一行只读 + 历史；设置里各事项总览） ── */

/** 记录方式的说法（历史与总览用）。 */
export const BASIS_SOURCE_LABELS: Record<string, string> = { engagement_terms: "委托合同中的 AI 条款", separate_consent: "客户单独书面同意", confirmed: "逐项记录" };

/** 逐项记录能不能提交：同样须写出处（不超长）。纯函数。 */
export function detailReady(ref: string): boolean {
  const t = ref.trim();
  return t.length > 0 && t.length <= BASIS_REF_MAX;
}

/** 逐项记录时记的依据类型：律师选过的类型优先，其次沿用本事项原来的类型，否则记为逐项记录。纯函数。 */
export function detailSource(r: AuthRecord, matter: { basis_source?: string | null }): "engagement_terms" | "separate_consent" | "confirmed" {
  if (r.kind) return r.kind;
  return matter.basis_source === "engagement_terms" || matter.basis_source === "separate_consent" ? matter.basis_source : "confirmed";
}

/** “11 月 22 日”（本地日期；读不出返回空串）。 */
export function monthDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

/** 事项页与签发页的一行只读：“客户授权：委托合同第 12 条 · 11 月 22 日 王主任记录”。没有记录时给状态说法。纯函数。 */
export function authorizationRecordLine(m: { consent_status?: string; basis_complete?: boolean; basis_state?: string; basis_ref?: string | null; basis_recorded_at?: string | null; basis_recorded_by?: string | null; data_level?: string; authorization_history?: readonly { basis_ref?: string | null; scope?: string }[] | null }): string {
  const st = authorizationStatus(m);
  if (st.key !== "valid") return `客户授权：${st.label}`;
  const when = monthDay(m.basis_recorded_at);
  const who = m.basis_recorded_by ? `${recordedBy(m.basis_recorded_by)}` : when ? "记录" : "";
  // 第 74 批（D9 走查）：日期与记录人取自最近一次授权记录，出处同样以它为准（同事记录的授权，事项行在别的电脑上可能还是负责人那一版，原来写成“客户授权： · 某某记录”）
  const ref = m.basis_ref || m.authorization_history?.[0]?.basis_ref || "";
  // 早期事项“不需要单独授权”、没有出处也没有记录时原来只剩“客户授权：”——写状态，不留空
  if (!ref && !when && !who) return `客户授权：${st.label}`;
  return `客户授权：${ref}${when || who ? ` · ${[when, who].filter(Boolean).join(" ")}` : ""}`;
}

/**
 * 第 74 批（修复 FX5，A·P2-1）：团队共享事项的事项头“客户授权”一行另写记录人——同事记录的授权在本机同样有效，看得出是谁记的。
 * 个人事项、未记录、待补记 / 待重新确认时与 authorizationLine 相同。纯函数。
 */
export function authorizationLineWithRecorder(m: Parameters<typeof authorizationLine>[0] & { collab_scope?: string; basis_recorded_by?: string | null }): string {
  const line = authorizationLine(m);
  return m.collab_scope === "team" && /^已取得/.test(line) && m.basis_recorded_by ? `${line} · ${recordedBy(m.basis_recorded_by)}` : line;
}

/**
 * 第 74 批（修复 FX5，A·P2-1）：还没有客户授权时事项头的说法。团队共享事项的客户授权按事项记录、随同步——
 * 事项里能写的成员（负责人、一起办、可签发）任一人记录，同事电脑即按它显示与判定；只看成员不能记。纯函数。
 */
export function authorizationPendingText(o: { viewer: boolean; team: boolean }): { pill: string; line: string } {
  if (o.viewer) return o.team ? { pill: "由负责人或同事记录客户授权", line: "尚未记录：由负责人或一起办的同事记录客户授权，记录后你这里同步显示" } : { pill: "由负责人记录客户授权", line: "尚未记录：由负责人记录客户授权" };
  return o.team
    ? { pill: "客户授权待记录 · 第一次用 AI 时记录", line: "尚未记录：第一次用 AI 时记录授权依据（事项成员记录一次即可，同事电脑同步生效）；在此之前只能用不联网的本机功能" }
    : { pill: "客户授权待记录 · 第一次用 AI 时记录", line: "尚未记录：第一次用 AI 时记录授权依据；在此之前只能用不联网的本机功能" };
}

/** 授权状态（总览表与一行只读共用）：有效 / 待补记 / 次处理者清单已更新待重新确认 / 尚未记录 / 客户要求不上云。纯函数。 */
export function authorizationStatus(m: {
  consent_status?: string;
  basis_complete?: boolean;
  basis_state?: string;
  data_level?: string;
  collab_scope?: string | null;
  basis_notice_version?: string | null;
  authorization_history?: readonly { scope?: string }[] | null;
  subprocessors?: { version?: string } | null;
}): { key: "valid" | "needs_ref" | "reconfirm" | "pending" | "local_only"; label: string } {
  if (m.consent_status === "refused" || m.data_level === "L3b") return { key: "local_only", label: "客户要求不上云" };
  if (m.basis_state === "needs_ref") return { key: "needs_ref", label: "待补记" };
  // 第 73 批（验收 P2-3）：只有我的事项改为和同事一起办后，原授权没覆盖同事之间同步——如实说原因，不说“清单已更新”
  if (m.basis_state === "reconfirm") return { key: "reconfirm", label: reconfirmReason(m, m.subprocessors?.version) === "scope" ? "改为团队共享，待重新确认" : "次处理者清单已更新，待重新确认" };
  if (m.basis_state === "valid" || (m.basis_state === undefined && m.basis_complete)) return { key: "valid", label: "有效" };
  return { key: "pending", label: "尚未记录" };
}

/** 各事项授权记录的一行（设置 → 数据去向）。 */
export interface AuthorizationRow {
  matter_id: string;
  title: string;
  basis: string;
  ref: string;
  recorded_at: string;
  recorded_by: string;
  status: string;
}

/** 由事项列表得到总览行（只用 matters.list 已返回的字段）。纯函数。 */
export function authorizationRows(list: readonly { matter_id: string; title: string; consent_status?: string; basis_complete?: boolean; basis_state?: string; basis_source?: string | null; basis_ref?: string | null; basis_recorded_at?: string | null; basis_recorded_by?: string | null; data_level?: string; is_sample?: boolean }[]): AuthorizationRow[] {
  return list
    .filter((m) => !m.is_sample)
    .map((m) => ({
      matter_id: m.matter_id,
      title: m.title,
      basis: m.basis_source ? (BASIS_SOURCE_LABELS[m.basis_source] ?? "") : "",
      ref: m.basis_ref ?? "",
      recorded_at: m.basis_recorded_at ?? "",
      recorded_by: m.basis_recorded_by ?? "",
      status: authorizationStatus(m).label,
    }));
}

/** 总览导出为 CSV（UTF-8 带 BOM，表格软件直接打开不乱码；字段按 RFC 4180 加引号）。纯函数。 */
export function authorizationCsv(rows: readonly AuthorizationRow[]): string {
  // 以 = + - @ 开头的单元格前加单引号，表格软件不当公式执行
  const q = (s: string) => `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  const head = ["事项", "依据", "出处", "记录时间", "记录人", "状态"];
  const lines = [head.map(q).join(","), ...rows.map((r) => [r.title, r.basis, r.ref, r.recorded_at, r.recorded_by, r.status].map(q).join(","))];
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** 出处截短到 24 字（列表与事项头用）。 */
export function shortRef(ref: string): string {
  const t = ref.replace(/\s+/g, " ").trim();
  return t.length > 24 ? `${t.slice(0, 23)}…` : t;
}


/** 授权记录按哪个范围记的（产品评分 G5-4，内核 authorization_history[].scope）：“ · 按“只有我”记录” / “ · 按“团队共享”记录”；旧记录没有范围时不写。纯函数。 */
export function authorizationScopeLabel(scope: string | null | undefined): string {
  return scope === "team" ? " · 按“团队共享”记录" : scope === "personal" ? " · 按“只有我”记录" : "";
}

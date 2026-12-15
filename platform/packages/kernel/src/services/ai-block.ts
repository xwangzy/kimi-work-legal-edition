/**
 * 事项现在为什么不能用 AI（V55 恢复第 6 项）：一处判断、一张说法表。各接口给界面的都是同一形状：稳定的代码、一句说明、下一步。
 *
 * - matterBlock：事项本身与席位的原因（写死的规则，闸门与宿主同一口径）。发起任务、改稿、读材料之前都按它拒绝。
 * - aiBlockOf：再加上这台电脑、账号、额度与断网。断网（soft）只提示不拒绝——网可能刚恢复，拒绝反而让律师白等一轮。
 */
import { DomainError, type FaultCode } from "@zr-legal/domain";
import { SEAT_NONE_REASON, SEAT_PENDING_REASON, SEAT_RATE_LIMITED_REASON, SEAT_REVOKED_REASON } from "../account-session.ts";
import { authorizationStateOf, basisCompleteOf, dataLevelOf } from "../egress/gate-host.ts";
import { NEEDS_REF_REASON, NOTICE_RECONFIRM_REASON } from "./ai-authorization.ts";
import type { LaunchHint } from "./launch-check.ts";

export type AiBlockCode =
  | "chosen_off"
  | "client_refused"
  | "client_local_only"
  | "basis_missing"
  | "basis_needs_ref"
  | "basis_reconfirm"
  | "sensitive_not_allowed"
  | "seat_none"
  | "seat_revoked"
  | "seat_waiting"
  | "client_outdated"
  | "device_stopped"
  | "account_disabled"
  | "login_needed"
  | "quota_none"
  | "quota_used_up"
  | "quota_cap"
  | "quota_slow"
  | "quota_own"
  | "offline";

/** 下一步去哪：basis 记录使用依据；matter 事项设置；login 重新登录；usage 套餐与用量；network 检测连接；null 没有律师自己能点的。 */
export type AiBlockNext = "basis" | "matter" | "login" | "usage" | "network";

export interface AiBlock {
  code: AiBlockCode;
  /** 给律师看的一句话（发生了什么、怎么办）。 */
  text: string;
  next: { to: AiBlockNext; label: string } | null;
  /** true = 只提示，不拒绝。 */
  soft: boolean;
}

const basis = (label: string) => ({ to: "basis" as const, label });
const usage = { to: "usage" as const, label: "查看用量" };
const TABLE: Record<AiBlockCode, { text: string; next: AiBlock["next"] }> = {
  chosen_off: { text: "本事项已标记为不使用 AI。", next: { to: "matter", label: "改为使用 AI" } },
  client_refused: { text: "客户不同意用云端 AI，这个事项不会发出任何材料。", next: null },
  client_local_only: { text: "客户要求材料不上云，这个事项不会发出任何材料。", next: null },
  basis_missing: { text: "还没有记录 AI 使用依据，记录后就能用。", next: basis("去记录") },
  basis_needs_ref: { text: "AI 使用依据缺少出处，补记一次就能用。", next: basis("去补记") },
  basis_reconfirm: { text: "AI 服务涉及的公司名单更新了，要按新名单重新记录一次使用依据。", next: basis("去重新记录") },
  sensitive_not_allowed: { text: "这是敏感事项，律所还没有允许它用 AI。要用，请律所管理员放开。", next: null },
  seat_none: { text: "你还没有分到名额，请团队管理员在“设置 → 团队”里分配；分到后自动恢复，不用重新登录。", next: null },
  seat_revoked: { text: "你的名额被收回了，请律所管理员重新分配。", next: null },
  seat_waiting: { text: "AI 使用授权还没取到，联网后会自动取，稍等再试。", next: { to: "network", label: "检测连接" } },
  client_outdated: { text: "软件版本太旧，AI 暂时不能用，请升级。", next: null },
  device_stopped: { text: "这台电脑现在不能开始新的 AI 工作。", next: null },
  account_disabled: { text: "账号已停用，请联系律所管理员。", next: null },
  login_needed: { text: "登录已失效，重新登录后就能用。", next: { to: "login", label: "去登录" } },
  quota_none: { text: "这个工作空间没有 AI 额度。", next: usage },
  quota_used_up: { text: "AI 额度已用完。", next: usage },
  quota_cap: { text: "已到律所设定的 AI 用量上限。", next: usage },
  quota_slow: { text: "最近用得太快，AI 暂时放缓。", next: usage },
  quota_own: { text: "你的个人 AI 额度已用完。", next: usage },
  offline: { text: "连不上云端，AI 暂时不可用；本机的事项和材料照常可看、可改。", next: { to: "network", label: "检测连接" } },
};
export const aiBlock = (code: AiBlockCode, text?: string): AiBlock => ({ code, text: text ?? TABLE[code].text, next: TABLE[code].next, soft: code === "offline" });

export interface MatterBlockCtx {
  /** 律所允许敏感事项用标准端点。 */
  l3aAllowed: boolean;
  /** 席位原因全文（account-session seatBlockReason）；null = 不需要或已有席位。 */
  seat: (() => string) | null;
}

/**
 * 事项本身的原因。reason 是写进审计、估价说明与旧接口的原文（闸门、宿主同一口径），code 给界面。
 * 顺序即优先级：律师选了不用 > 当事人 > 依据 > 敏感 > 席位。
 */
export function matterBlock(matter: any, pendingLabels: readonly string[] | null, c: MatterBlockCtx): { code: AiBlockCode; reason: string } | null {
  const level = dataLevelOf(matter.confidentiality, matter.consent_status);
  if (matter.model_endpoint === "none") return { code: "chosen_off", reason: "该事项设置为「不使用模型」" };
  if (matter.consent_status === "refused" && matter.model_endpoint !== "private") return { code: "client_refused", reason: "当事人拒绝云端处理（记录）：只能使用律所私有模型或不使用模型" };
  if (level === "L3b" && matter.model_endpoint !== "private") return { code: "client_local_only", reason: "当事人限制（L3b）：不使用云端模型与联网检索，只允许律所私有模型端点" };
  if (!basisCompleteOf(matter))
    return { code: "basis_missing", reason: `${pendingLabels?.length ? `四项依据有“待确认”（${pendingLabels.join("、")}）` : "四项依据待确认"}：模型推理与联网都不会发生，只运行本机能力` };
  // 四项已齐但没有出处须补记；记录时的次处理者清单不是当前版本须重新确认
  const st = authorizationStateOf(matter);
  if (st === "needs_ref") return { code: "basis_needs_ref", reason: NEEDS_REF_REASON };
  if (st === "reconfirm") return { code: "basis_reconfirm", reason: NOTICE_RECONFIRM_REASON };
  if (level === "L3a" && matter.model_endpoint === "standard" && !c.l3aAllowed) return { code: "sensitive_not_allowed", reason: "敏感事项（L3a）经标准端点推理须由律所管理员放开（或改用律所私有端点）" };
  if (matter.model_endpoint === "standard" && c.seat) {
    const reason = c.seat();
    return { code: SEAT_CODE[reason] ?? "client_outdated", reason };
  }
  return null;
}
const SEAT_CODE: Readonly<Record<string, AiBlockCode>> = { [SEAT_NONE_REASON]: "seat_none", [SEAT_REVOKED_REASON]: "seat_revoked", [SEAT_RATE_LIMITED_REASON]: "seat_waiting", [SEAT_PENDING_REASON]: "seat_waiting" };
/** 只有补记依据能让它恢复的那几种。 */
export const isBasisBlock = (code: AiBlockCode): boolean => code === "basis_missing" || code === "basis_needs_ref" || code === "basis_reconfirm";

/** 发起前检查的代码（services/launch-check.ts）→ 同一套代码；说明用那边按本期、恢复时刻写好的原话。 */
const HINT_CODE: Readonly<Record<string, AiBlockCode>> = { account_disabled: "account_disabled", client_upgrade_required: "client_outdated", client_outdated: "client_outdated", quota_none: "quota_none", quota_exhausted: "quota_used_up", quota_cap_reached: "quota_cap", quota_burst: "quota_slow", quota_seat_limit: "quota_own" };

/** 这台电脑停了的几种（control-plane/governance.ts ExitMode.code）。 */
const EXIT_TEXT: Readonly<Record<string, string>> = {
  control_plane_unconfigured: "这台电脑还没有接通云端，AI 不能用，请联系所内 IT；事项和材料照常可看、可导出。",
  device_revoked: "这台电脑已被停用，不能再用 AI，请联系律所管理员。",
  license_missing: "还没有取得使用许可，联网后会自动取得；现在只能查看和导出。",
  license_expired: "使用许可到期了，现在只能查看和导出，请联系律所管理员续期。",
};

export function aiBlockOf(i: { matter: { code: AiBlockCode; reason: string } | null; exit: string | null; hint: LaunchHint | null; offline: boolean }): AiBlock | null {
  if (i.matter) {
    const b = aiBlock(i.matter.code);
    // 席位一时取不到，多半就是断网
    return b.code === "seat_waiting" && i.offline ? { ...aiBlock("offline"), soft: false } : b;
  }
  if (i.exit) return aiBlock("device_stopped", EXIT_TEXT[i.exit]);
  if (i.hint) {
    const code = HINT_CODE[i.hint.code] ?? (i.hint.kind === "login" ? "login_needed" : i.hint.kind === "outdated" ? "client_outdated" : "quota_used_up");
    return aiBlock(code, `${i.hint.message.replace(/[。.]$/, "")}。`);
  }
  return i.offline ? aiBlock("offline") : null;
}

/** 动手之前的核对：真的拦住时抛错，错误里带同一份代码与下一步；只是断网的放行。 */
export function assertAi(block: AiBlock | null, lead: string, code: FaultCode = "conflict", status = 409): void {
  if (!block || block.soft) return;
  throw new DomainError(code, `${lead}：${block.text}`, status, { reason: isBasisBlock(block.code) ? "consent" : "policy", ai_block: block });
}

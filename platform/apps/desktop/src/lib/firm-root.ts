/**
 * 第 74 批 FX9（产品评分 M2，虚机验证 10a F-9）：律所根只在开通团队的那台电脑上——这台电脑丢了或坏了，整个团队再也不能续期本所规则、不能确认新电脑。
 * 开通成功后强提示备份（一张不可忽略、可“稍后”的卡），设置 → 团队持续显示“律所根未备份 / 已于 x 备份”，直到导出过整机恢复包（恢复包里带律所根）。
 * 备份时刻由内核记在本机（backup.status.firm_root.packaged_at；不上传）。不改密钥逻辑。纯函数。
 */
import { fmtTime } from "./labels.ts";

/** 恢复包生成、试过、备份之后（components/RecoveryBackup.tsx 发）：律所根那一行重读。 */
export const RECOVERY_CHANGED = "kwl:recovery-changed";
/** 让设置 → 备份与安全直接开始“生成恢复包”（弹出保存位置）。 */
export const RECOVERY_CREATE = "kwl:recovery-create";

export interface FirmRootStatus {
  held: boolean;
  packaged_at: string | null;
}

/** 内核 backup.status.firm_root（旧内核没有为 null）。 */
export function firmRootOf(st: unknown): FirmRootStatus | null {
  const f = (st as { firm_root?: unknown } | null | undefined)?.firm_root as { held?: unknown; packaged_at?: unknown } | null | undefined;
  if (!f || typeof f.held !== "boolean") return null;
  return { held: f.held, packaged_at: typeof f.packaged_at === "string" && f.packaged_at ? f.packaged_at : null };
}

/** 要不要显示（只在团队 / 律所工作空间、这台电脑持有律所根时；个人工作室也有自己的根，但只关系到自己，不提示）。 */
export function firmRootRelevant(kind: "personal" | "team" | null | undefined, f: FirmRootStatus | null): boolean {
  return kind !== "personal" && !!f?.held;
}

/** 开通后的强提示卡：持有律所根、还没导出过。 */
export function firmRootPromptDue(kind: "personal" | "team" | null | undefined, f: FirmRootStatus | null): boolean {
  return firmRootRelevant(kind, f) && !f!.packaged_at;
}

export const FIRM_ROOT_TITLE = "请备份律所根";
export const FIRM_ROOT_LEAD = "律所根只在这台电脑上；这台电脑丢失或损坏，全所将无法续期规则、无法确认新电脑。";
export const FIRM_ROOT_HOW = "导出一份整机恢复包（里面带着律所根），连同恢复码分开保管——例如恢复包放 U 盘、恢复码打印后锁进柜子。导出后这里会记下备份时间（只记在这台电脑上）。";
export const FIRM_ROOT_ACTION = "导出整机恢复包…";

/** 设置 → 团队那一行的状态。 */
export function firmRootStatusLine(f: FirmRootStatus): { text: string; tone: "warn" | "ok" } {
  return f.packaged_at ? { text: `律所根已于 ${fmtTime(f.packaged_at)} 备份`, tone: "ok" } : { text: "律所根未备份", tone: "warn" };
}

/** 团队还有别的管理员时的一句（只提示，不改密钥逻辑）。 */
export function secondAdminHint(otherAdmins: number): string | null {
  if (!(otherAdmins >= 1)) return null;
  return "请第二位管理员也在自己的电脑上完成确认（在“设置 → 团队”申请接收团队共享事项，由你在这台电脑上确认）：这台电脑出问题时，他的电脑还能续期本所规则。";
}

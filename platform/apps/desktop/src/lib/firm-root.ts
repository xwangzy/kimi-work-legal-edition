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

export const FIRM_ROOT_LEAD = "律所根只在这台电脑上；这台电脑丢失或损坏，全所将无法续期规则、无法确认新电脑。";
export const FIRM_ROOT_ACTION = "导出整机恢复包…";
/**
 * 第 75 批（V49，S-3 方案 A）：开通“同事之间同步”前，持有律所根、还没导出过整机恢复包的这台电脑必须先导出——
 * 同步开通后，续期要管理员确认、新电脑要律所根确认；律所根只在这台电脑上，丢了只能请中软重置开通。
 * 只看开通（含确认另一位管理员发起的开通）；续期、关闭不拦（拦续期会让同步暂停）。读不到（旧内核没有 firm_root）为 false（内核自己会拒，界面照原句说）。纯函数。
 */
export function enableNeedsRootBackup(f: FirmRootStatus | null | undefined): boolean {
  return !!f?.held && !f.packaged_at;
}
/** 开通确认框里的第一步（必做）：说清为什么、做什么、做完怎么办；按钮沿用“导出整机恢复包…”（FIRM_ROOT_ACTION）。 */
export const ROOT_BACKUP_FIRST_TITLE = "第一步：先导出整机恢复包";
export const ROOT_BACKUP_FIRST_TEXT = `${FIRM_ROOT_LEAD}请先导出整机恢复包（恢复码与恢复包分开保管），导出后回到这里再开通。`;

/**
 * 第 75 批（V49 评审 §4 第 18 条）：导出完要自己点回“设置 · 团队”才能继续开通。现在从开通确认框去导出时记一笔（只记在内存里，
 * 不落本机存储；重开应用即清）：导出成功、律师勾“我已抄下或打印好”收起恢复码之后，备份页给一条明显的“回去开通同事之间同步”；
 * 点了才回到设置 → 团队并重新打开开通确认框（这时第一步已解锁）。恢复码只显示一次——没收起之前不跳走、也不出这条入口。
 * exporting：从开通确认框去导出了；back：律师点了“回去开通”，等团队页那一行打开确认框。
 */
let relayResume: "none" | "exporting" | "back" = "none";
/** 开通确认框里点“导出整机恢复包…”时。 */
export function markRelayExport(): void {
  relayResume = "exporting";
}
/** 这次导出是不是从开通确认框来的（备份页据此在收起恢复码后给“回去开通”）。 */
export function relayExportPending(): boolean {
  return relayResume === "exporting";
}
/** 律师点了“回去开通同事之间同步”。 */
export function requestRelayBack(): void {
  relayResume = "back";
}
/** 团队页那一行：要不要重新打开开通确认框（取一次即清，不会反复弹）。 */
export function takeRelayBack(): boolean {
  if (relayResume !== "back") return false;
  relayResume = "none";
  return true;
}
/** 律师点了“以后再说”，或已经开通。 */
export function clearRelayResume(): void {
  relayResume = "none";
}
export const RELAY_RESUME_TEXT = "整机恢复包已导出，律所根已备份：可以回去开通同事之间同步了。";
export const RELAY_RESUME_ACTION = "回去开通同事之间同步 →";

/** 首页顶部提示胶囊的一句（第 74 批 FX9 第二轮：不再弹窗）。 */
export const FIRM_ROOT_NOTICE = "律所根只在这台电脑上，还没备份：这台电脑丢失或损坏，全所将无法续期规则、无法确认新电脑";

/**
 * 0.13.1（第 74 批产品评分第二轮 13b 问题 2）：这台电脑丢了以后还能不能续期，看“不靠这台电脑还凑得齐几位管理员的确认”。
 * 续期要 threshold 位不同的管理员各在自己经律所根确认过的电脑上签（同一人两台只算一位）；律所根只在这台电脑上，丢了以后谁也确认不了新电脑。
 * - others：除我以外、有在用的已确认管理员电脑的管理员人数（按人计）；
 * - mineElsewhere：我本人另有一台在用的已确认管理员电脑（这台丢了我还能在那台上签）；
 * - threshold：本所规则要几位管理员确认（读不到按 2，宁可往“续不了”说）。
 */
export interface FirmRootCover {
  others: number;
  mineElsewhere: boolean;
  threshold: number;
}

interface DeviceRow {
  device_id?: unknown;
  member_id?: unknown;
  role?: unknown;
  status?: unknown;
}

/** 由内核 devices.list（经律所根确认的电脑）与 share_relay_status.threshold 算出；读不到设备清单为 null。 */
export function firmRootCoverOf(devs: { devices?: unknown; my_device_id?: unknown } | null | undefined, threshold: unknown): FirmRootCover | null {
  const rows = Array.isArray(devs?.devices) ? (devs!.devices as DeviceRow[]) : null;
  if (!rows) return null;
  const myDevice = typeof devs?.my_device_id === "string" ? devs.my_device_id : null;
  const me = rows.find((d) => d.device_id === myDevice)?.member_id;
  const adminDevices = rows.filter((d) => d.role === "admin" && d.status === "active" && typeof d.member_id === "string" && d.member_id);
  const others = new Set(adminDevices.filter((d) => d.member_id !== me).map((d) => d.member_id as string)).size;
  const mineElsewhere = typeof me === "string" && adminDevices.some((d) => d.member_id === me && d.device_id !== myDevice);
  const t = typeof threshold === "number" && Number.isInteger(threshold) && threshold >= 1 ? threshold : 2;
  return { others, mineElsewhere, threshold: t };
}

/** 这台电脑丢了以后，其他已确认的电脑还凑得齐续期要的确认（读不到为 false）。 */
export function renewableWithoutThis(c: FirmRootCover | null | undefined): boolean {
  return !!c && c.others + (c.mineElsewhere ? 1 : 0) >= c.threshold;
}

/** 团队页“律所根”一行的说明、置顶条：续期凑得齐时不再说“无法续期规则”。 */
export function firmRootLead(c: FirmRootCover | null | undefined): string {
  return renewableWithoutThis(c) ? "律所根只在这台电脑上；这台电脑丢失或损坏，全所将无法确认新电脑（续期规则仍可由其他已确认的管理员完成）。" : FIRM_ROOT_LEAD;
}

/** 首页提示胶囊的一句。 */
export function firmRootNotice(c: FirmRootCover | null | undefined): string {
  return renewableWithoutThis(c) ? "律所根只在这台电脑上，还没备份：这台电脑丢失或损坏，全所将无法确认新电脑" : FIRM_ROOT_NOTICE;
}

/** 设置 → 团队那一行的状态。 */
export function firmRootStatusLine(f: FirmRootStatus): { text: string; tone: "warn" | "ok" } {
  return f.packaged_at ? { text: `恢复包已于 ${fmtTime(f.packaged_at)} 导出`, tone: "ok" } : { text: "恢复包还没导出", tone: "warn" };
}

/**
 * 团队还有别的管理员时的一句（只提示，不改密钥逻辑）。otherAdmins：名单上除我以外在用的管理员人数；cover 见 firmRootCoverOf。
 * 0.13.1 起按实际情况说：不再笼统说“他的电脑还能续期”（门限 2、只有两位管理员时，这台电脑丢了只剩 1 位，续不了）；对方已确认过就不再请他确认。
 */
export function secondAdminHint(otherAdmins: number, cover: FirmRootCover | null | undefined = null): string | null {
  const confirmed = cover?.others ?? 0;
  const t = cover?.threshold ?? 2;
  const listed = Number.isFinite(otherAdmins) && otherAdmins > 0 ? otherAdmins : 0;
  if (listed === 0 && confirmed === 0) return null;
  if (renewableWithoutThis(cover)) {
    const who = confirmed > 0 ? `已确认的其他管理员（${confirmed} 位）${cover!.mineElsewhere ? "和你的另一台电脑" : ""}` : "你的另一台已确认电脑";
    return `这台电脑出问题时，${who}仍能续期本所规则；但新电脑都要律所根确认，仍请保管好整机恢复包。`;
  }
  const lack = `本所规则要 ${t} 位管理员确认才能续期`;
  if (listed > confirmed) {
    const now = confirmed > 0 ? `现在已确认的其他管理员有 ${confirmed} 位` : "现在还没有其他管理员确认";
    return `请其他管理员也在自己的电脑上完成确认（在“设置 → 团队”申请接收团队共享事项，由你在这台电脑上确认）。${lack}；${now}，这台电脑丢失后续不了期，整机恢复包是唯一的恢复办法。`;
  }
  const who = confirmed === 1 ? "另一位管理员" : `其他 ${confirmed} 位管理员`;
  return `${who}已在自己的电脑上确认。${lack}：这台电脑丢失后只剩 ${confirmed} 位，续不了期，也确认不了新电脑——整机恢复包是唯一的恢复办法。`;
}

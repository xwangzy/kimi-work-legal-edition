/**
 * 事项数据生命周期（用户 10-13 指令第 1 条“数据生命周期管理”；隐私安全审查 P1-1；v9 第 02 篇 §9.13 撤权与删除；迁移 0021）。
 *
 *   active ──结案──▶ closed ──（保留期届满，或提前删除并写明原因）──▶ purged
 *                     ▲  │                         法律保全期间不得删除
 *                     └重新打开
 *
 * - 结案：不再发起任务与导入材料；清理本机 Agent 数据（会话、工作区、材料快照）与工作区密钥——交付件已作为成果登记，不受影响；
 * - 删除（密码学擦除）：先删除本机持有的该事项全部密钥包裹（各纪元、各设备、恢复托管），使任何残留块无法解密；再删除块文件与
 *   含内容的数据行（解析文本、令牌表、当事人词典、风险卡、事实行、成果正文、步骤检查点、检索原文、文件名、任务目标与律师填写的文字）；
 *   事项名称与当事人改为占位。全库逐表扫描的回归测试见 test/matter-lifecycle.test.ts；
 *   审计与签名事件链的元数据保留（可证明做过什么，不再含内容）；挂载原件属律师自己的文件夹，不删除；
 * - 删除回执：本机设备签名的 JSON，逐项写明各副本状态——本机已删除；其他成员设备与共享文件夹里的密文副本须经同步删除指令（G1），
 *   当前状态如实为“待处理”；已外发（模型、检索）的内容不可撤回。回执可离线验签。
 * - 第 74 批（D-320）：团队共享事项删除时，本机是中软共享中继上的控制成员即在本机擦除之后删掉中软上的副本（ShareRelaySync.deleteRemote）；
 *   回执先按“正在删除（会自动重试）”签出，有了结果再补发一份（supersedes 指向上一份）：已删除 / 待处理 / 同步管理在某某那里、由他删除。
 */
import { createHash, randomUUID } from "node:crypto";
import { DomainError, notFound } from "@zr-legal/domain";
import { canonicalJson, verifyBytes, type DeviceSyncSigner } from "@zr-legal/keys";
import type { KernelDb } from "../db.ts";
import { redactedRowHash, redactionListDigest } from "../ledger-signer.ts";
import { ReminderService } from "./reminders.ts";

export const RETENTION_YEARS = { min: 1, max: 30, default: 10 } as const;

export interface LifecycleDeps {
  db: KernelDb;
  /** 删除该事项的块目录并清除内存里的事项密钥（BlobStore.purgeMatter）。 */
  purgeBlobs: (matterId: string) => void;
  deviceId: string;
  /** 设备签名者（删除回执对外可验证：将来由 TPM 直签；回执在事务内签，今天同步，随 W8 改异步——偏离 D-71）。 */
  signer: DeviceSyncSigner;
  signPublicKeyPem: string;
  /** 清理本机 Agent 数据（关闭引擎、删除 kap/<事项>、删除工作区密钥）；有进行中任务时抛错。 */
  purgeAgentData: (matterId: string) => Promise<void>;
  /** 是否设置了本应用的自动备份位置（第 14 批：删除回执写明备份位置上的副本怎么处理）。 */
  backupConfigured?: () => boolean;
  /**
   * 第 74 批 FX9（设计评分 P14-1）：是否开了律所共享文件夹同步（ZR_SYNC_SHARE_DIR）。不给 = 按旧口径（团队事项一律写“待删除”）。
   * 没开时团队事项只经中软同步：共享文件夹一行写“不涉及”；恢复托管只剩本机那份（同事电脑上的随“其他成员设备”一行）。
   */
  shareFolderConfigured?: () => boolean;
}

interface MatterRow {
  matter_id: string;
  tenant_id: string;
  title: string;
  lifecycle: string;
  closed_at: string | null;
  retention_until: string | null;
  legal_hold: number;
  legal_hold_reason: string | null;
  purged_at: string | null;
}

const OPEN_RUN = `SELECT COUNT(*) AS n FROM runs WHERE matter_id = ? AND status NOT IN ('succeeded','partial','failed','cancelled','expired','timed_out')`;

function row(db: KernelDb, matterId: string): MatterRow {
  const r = db.get<MatterRow>(`SELECT matter_id, tenant_id, title, lifecycle, closed_at, retention_until, legal_hold, legal_hold_reason, purged_at FROM matters WHERE matter_id = ?`, [matterId]);
  if (!r) throw notFound("事项");
  return r;
}

function addYears(iso: string, years: number): string {
  const d = new Date(iso);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString();
}

export function lifecycleOf(db: KernelDb, matterId: string): { lifecycle: string; closed_at: string | null; retention_until: string | null; legal_hold: boolean; legal_hold_reason: string | null; purged_at: string | null; purge_eligible: boolean } {
  const r = row(db, matterId);
  return {
    lifecycle: r.lifecycle,
    closed_at: r.closed_at,
    retention_until: r.retention_until,
    legal_hold: r.legal_hold === 1,
    legal_hold_reason: r.legal_hold_reason,
    purged_at: r.purged_at,
    purge_eligible: r.lifecycle === "closed" && r.legal_hold === 0 && !!r.retention_until && r.retention_until <= new Date().toISOString(),
  };
}

/** 运行与导入前的门禁：只有进行中的事项可以发起任务、导入材料。 */
export function requireActiveMatter(db: KernelDb, matterId: string): void {
  const r = db.get<{ lifecycle: string }>(`SELECT lifecycle FROM matters WHERE matter_id = ?`, [matterId]);
  if (r && r.lifecycle !== "active") {
    throw new DomainError("conflict", r.lifecycle === "closed" ? "事项已结案（只读）：如需继续工作，请先在事项页“重新打开”" : "事项数据已删除", 409, { lifecycle: r.lifecycle });
  }
}

export async function closeMatter(d: LifecycleDeps, matterId: string, retentionYears?: unknown, firmDays: number | null = null): Promise<{ lifecycle: ReturnType<typeof lifecycleOf>; agent_data_purged: boolean }> {
  const r = row(d.db, matterId);
  if (r.lifecycle !== "active") throw new DomainError("conflict", "事项不在进行中，无法结案", 409);
  if (d.db.get<{ n: number }>(OPEN_RUN, [matterId])!.n > 0) throw new DomainError("conflict", "事项还有进行中的任务：请等它们结束或取消后再结案", 409);
  const years = retentionYears === undefined ? RETENTION_YEARS.default : Number(retentionYears);
  if (!Number.isInteger(years) || years < RETENTION_YEARS.min || years > RETENTION_YEARS.max) throw new DomainError("validation", `保留期须为 ${RETENTION_YEARS.min}–${RETENTION_YEARS.max} 年`, 422);
  const now = new Date().toISOString();
  // V55 G1a：本所定了保留期的团队事项，没选就按本所的；负责人只能选更长的。重新打开过再结案的，也不能比上一次定的更早到期
  const floor = d.db.get<{ u: string }>(`SELECT floor_until AS u FROM matter_retention_floor WHERE matter_id = ?`, [matterId])?.u ?? null;
  const firmUntil = firmDays === null ? null : new Date(Date.parse(now) + firmDays * 86_400_000).toISOString();
  let until = retentionYears === undefined && firmUntil ? firmUntil : addYears(now, years);
  if (firmUntil && until < firmUntil) throw new DomainError("validation", `本所规定团队事项结案后至少保留 ${firmDays} 天：只能选更长的`, 422, { reason: "retention_below_firm", firm_days: firmDays });
  if (firmUntil && floor && until < floor) until = floor;
  d.db.run(`UPDATE matters SET lifecycle = 'closed', closed_at = ?, retention_until = ? WHERE matter_id = ? AND lifecycle = 'active'`, [now, until, matterId]);
  if (firmUntil) d.db.run(`INSERT INTO matter_retention_floor (matter_id, floor_until) VALUES (?,?) ON CONFLICT(matter_id) DO UPDATE SET floor_until = MAX(floor_until, excluded.floor_until)`, [matterId, until]);
  // 结案后不再有 Agent 工作：本机的会话、工作区与材料快照一并清理（交付件已登记为成果，不受影响）；
  // 宿主忙（例如尚有收尾中的会话）时不阻断结案，由启动与同步后的清扫补做（kernel index purgeLocalAgentData）
  let purged = true;
  try {
    await d.purgeAgentData(matterId);
  } catch {
    purged = false;
  }
  return { lifecycle: lifecycleOf(d.db, matterId), agent_data_purged: purged };
}

export function reopenMatter(d: LifecycleDeps, matterId: string): ReturnType<typeof lifecycleOf> {
  const r = row(d.db, matterId);
  if (r.lifecycle !== "closed") throw new DomainError("conflict", r.lifecycle === "purged" ? "事项数据已删除，无法重新打开" : "事项未结案", 409);
  d.db.run(`UPDATE matters SET lifecycle = 'active', closed_at = NULL, retention_until = NULL WHERE matter_id = ? AND lifecycle = 'closed'`, [matterId]);
  return lifecycleOf(d.db, matterId);
}

export function setLegalHold(d: LifecycleDeps, matterId: string, on: boolean, reason: unknown): ReturnType<typeof lifecycleOf> {
  const r = row(d.db, matterId);
  if (r.lifecycle === "purged") throw new DomainError("conflict", "事项数据已删除", 409);
  const why = typeof reason === "string" ? reason.trim().slice(0, 300) : "";
  if (on && !why) throw new DomainError("validation", "设置法律保全须写明原因（例如诉讼保全、监管调查、客户要求）", 422);
  d.db.run(`UPDATE matters SET legal_hold = ?, legal_hold_reason = ? WHERE matter_id = ?`, [on ? 1 : 0, on ? why : null, matterId]);
  return lifecycleOf(d.db, matterId);
}

export interface DeletionReceipt {
  kind: "kwl-deletion-receipt/1";
  receipt_id: string;
  tenant_id: string;
  matter_id: string;
  closed_at: string | null;
  retention_until: string | null;
  purged_at: string;
  early: boolean;
  reason: string | null;
  by: string;
  device_id: string;
  inventory: Record<string, number>;
  /** deleted 已删除；pending 待处理；irrevocable 不可撤回；kept 保留（未删除）；none 不涉及（该处没有本事项内容）。 */
  copies: { where: string; status: "deleted" | "pending" | "irrevocable" | "kept" | "none"; note: string }[];
  /** 第 73 批：local_copy = 被负责人移出的成员删除本机副本（不碰中继与同事，事项在负责人与其他同事那边照旧）；没有该字段即事项删除。 */
  mode?: "local_copy";
  /** 第 74 批：这份回执取代的上一份（中软上的副本有了删除结果后补发；没有为首份）。 */
  supersedes?: string;
}

/** 第 74 批（D-320）：中软共享中继那一项在删除回执里的写法（where 原话不变，界面按它认）。 */
export const RELAY_COPY_WHERE = "中软共享中继（同步段与块的密文）";
/**
 * 中软“已删除”的时限与不包括的两处（如实写进回执；运维手册 5.4 同口径）。第 74 批（D-330 第 3 条）：中软按 7 天软删除——
 * 删除即停止同步、谁都取不到，同步段与材料块删除后 7 天内彻底清除（期间只有中软运营能按律所要求撤销）。
 */
export const RELAY_DELETE_WINDOW = "删除后 7 天内彻底清除";
const RELAY_DELETE_LIMITS = "中软的每日备份（保留最近 14 份）里的旧副本在彻底清除后随备份轮换 14 天内删除；中软访问日志里的随机事项编号保留 190 天";

/**
 * 删除团队共享事项时中软上的副本怎么处理（matters.purge 按本机所知的中继控制成员给出）：
 * me = 本机是控制成员（或还不知道）——本机擦除后由这台电脑删除；other = 同步由另一位负责人管理，由他删除。
 */
export type RelayDeletePlan = { by: "me" } | { by: "other"; name: string | null };

/** 删除结果 → 回执里中软那一项（纯函数）。 */
export function relayCopyOf(r: { outcome: "deleted"; already?: boolean } | { outcome: "absent" } | { outcome: "not_controller"; name: string | null } | { outcome: "pending"; error?: string | null } | { outcome: "planned"; plan: RelayDeletePlan }): DeletionReceipt["copies"][number] {
  const where = RELAY_COPY_WHERE;
  switch (r.outcome) {
    case "deleted":
      return {
        where,
        status: "deleted",
        note: `中软上本事项的同步段与材料块已删除，${RELAY_DELETE_WINDOW}；登记记录只留一条删除记录（随机事项编号、时刻、删除人与你签名的删除声明）；同事的电脑随之停止同步这个事项。${RELAY_DELETE_LIMITS}`,
      };
    case "absent":
      return { where, status: "deleted", note: "中软上没有登记过本事项的内容，已留下删除记录（同事电脑上还没发出的改动不会再上传）；上传到一半、没有登记的密文块 7 天内彻底清除" };
    case "not_controller":
      return {
        where,
        status: "kept",
        note: `这个事项的同步由${r.name ?? "另一位负责人"}管理：中软上的加密副本由${r.name ? "他" : "那位负责人"}删除（他删除这个事项时一并删除）；在此之前，持有事项密钥的同事电脑仍可取回`,
      };
    case "pending":
      return {
        where,
        status: "pending",
        note:
          r.error === "delete_cooldown"
            ? "本机的事项密钥与收发件目录已删除；这个事项的同步是你接手负责的，接手满 7 天后中软上的加密副本才能删除，到时这台电脑会自动删除"
            : r.error === "delete_confirmation_required"
              ? "本机的事项密钥与收发件目录已删除；中软上的加密副本还没删：中软那边还没有本所风控对这次删除的有效确认（确认后 14 天内有效，刚确认的要过几分钟），有了确认会自动删除"
              : `本机的事项密钥与收发件目录已删除；中软上的加密副本这次没删成，会自动重试${r.error && /not_allowed/.test(r.error) ? "（同事之间同步暂停期间删不了：本所规则续期或重新开通后自动删除）" : ""}`,
      };
    case "planned":
      return r.plan.by === "me"
        ? { where, status: "pending", note: "本机的事项密钥与收发件目录已删除；正在删除中软上的加密副本（同步段与材料块），删不成会自动重试" }
        : relayCopyOf({ outcome: "not_controller", name: r.plan.name });
  }
}

/**
 * 删除（密码学擦除 + 删除内容 + 签名回执）。调用方已核对事项负责人。
 * 先删本机密钥包裹（之后即使块文件删除中途失败，残留块也无法解密），再删块与内容行，最后写回执。
 */
export async function purgeMatter(
  d: LifecycleDeps,
  matterId: string,
  input: {
    by: string;
    confirm_title?: unknown;
    early?: unknown;
    reason?: unknown;
    /** 在删除事务内追加签名的 matter.purged 审计事件（detail_hash = 删除清单摘要）：清单与事件同生同灭，链复核据此核对。 */
    audit: (redactionDigest: string) => void;
    /**
     * 第 73 批：local_copy = 被负责人移出的成员删除本机副本（调用方已核对“已被移出”）。不要求结案与保留期（那是负责人对事项的处置），
     * 法律保全照样拦；回执写明只删了这台电脑上的副本、负责人与同事那边不受影响。
     */
    mode?: "local_copy";
    /** 第 74 批：local_copy 的缘由——removed 被负责人移出（缺省）/ owner_deleted 负责人已删除这个事项（中软上的副本已删）。 */
    localCopyReason?: "removed" | "owner_deleted";
    /** 第 74 批（D-320）：团队共享事项删除时中软上的副本怎么处理（不给 = 旧口径“待处理”）。 */
    relayPlan?: RelayDeletePlan;
  },
): Promise<{ receipt: DeletionReceipt; signature: string; public_key_pem: string; redaction_digest: string }> {
  const r = row(d.db, matterId);
  const localCopy = input.mode === "local_copy";
  if (localCopy ? r.lifecycle === "purged" : r.lifecycle !== "closed") throw new DomainError("conflict", r.lifecycle === "purged" ? "事项数据已删除" : "须先结案，进入保留期后才能删除", 409);
  if (r.legal_hold === 1) throw new DomainError("conflict", `事项处于法律保全（${r.legal_hold_reason ?? ""}）：解除保全前不得删除`, 409);
  if (String(input.confirm_title ?? "") !== r.title) throw new DomainError("validation", "请输入事项名称以确认删除（删除不可恢复）", 422);
  const now = new Date().toISOString();
  const early = !localCopy && !!r.retention_until && r.retention_until > now;
  const ownerDeleted = localCopy && input.localCopyReason === "owner_deleted";
  const reason = localCopy ? (ownerDeleted ? "负责人已删除这个事项：删除这台电脑上的副本" : "已被负责人移出：删除这台电脑上的副本") : typeof input.reason === "string" ? input.reason.trim().slice(0, 300) : "";
  if (early && (input.early !== true || !reason)) throw new DomainError("validation", `保留期至 ${r.retention_until?.slice(0, 10)}：提前删除须勾选“提前删除”并写明原因（例如客户书面要求）`, 422);
  if (d.db.get<{ n: number }>(OPEN_RUN, [matterId])!.n > 0) throw new DomainError("conflict", "事项还有进行中的任务", 409);

  const count = (sql: string) => d.db.get<{ n: number }>(sql, [matterId])?.n ?? 0;
  const inventory: Record<string, number> = {
    document_versions_imported: count(`SELECT COUNT(*) AS n FROM document_versions WHERE matter_id = ? AND storage_mode = 'import'`),
    document_versions_mounted: count(`SELECT COUNT(*) AS n FROM document_versions WHERE matter_id = ? AND storage_mode = 'mount'`),
    parse_texts: count(`SELECT COUNT(*) AS n FROM parse_texts WHERE parse_version_id IN (SELECT pv.parse_version_id FROM parse_versions pv JOIN document_versions dv ON dv.document_version_id = pv.document_version_id WHERE dv.matter_id = ?)`),
    artifacts: count(`SELECT COUNT(*) AS n FROM artifact_versions WHERE matter_id = ?`),
    tokens: count(`SELECT COUNT(*) AS n FROM matter_tokens WHERE matter_id = ?`) + count(`SELECT COUNT(*) AS n FROM matter_token_history WHERE matter_id = ?`),
    risk_cards: count(`SELECT COUNT(*) AS n FROM risk_cards WHERE matter_id = ?`),
    facts: count(`SELECT COUNT(*) AS n FROM matter_facts WHERE matter_id = ?`),
    // v9.4 第 19 批：论点提纲与审阅表（律师改写的论点、补充要求、格子值与表名为原文；复核 Q2-01）
    outlines: count(`SELECT COUNT(*) AS n FROM argument_outlines WHERE matter_id = ?`),
    review_tables: count(`SELECT COUNT(*) AS n FROM review_tables WHERE matter_id = ?`),
    review_cells: count(`SELECT COUNT(*) AS n FROM review_cells WHERE table_id IN (SELECT table_id FROM review_tables WHERE matter_id = ?)`),
    todos: count(`SELECT COUNT(*) AS n FROM matter_todos WHERE matter_id = ?`),
    // v9.4 第 22 批：本事项的审查要点（律师写的为原文、AI 草稿为令牌形态）
    review_rules: count(`SELECT COUNT(*) AS n FROM matter_review_rules WHERE matter_id = ?`),
    // V55：意见、争点、期限、签发确认等事项记录
    work_records: count(`SELECT COUNT(*) AS n FROM work_records WHERE matter_id = ?`),
    key_wrappings: count(`SELECT COUNT(*) AS n FROM matter_keys WHERE matter_id = ?`),
    egress_records: count(`SELECT COUNT(*) AS n FROM egress_records WHERE matter_id = ?`),
    egress_sent: count(`SELECT COUNT(*) AS n FROM egress_records WHERE matter_id = ? AND outcome = 'sent'`),
    // 第 10 批 S9：期限提醒（交过中软通知服务的另计——云端副本是密文，由下次巡检删除）
    reminders: count(`SELECT COUNT(*) AS n FROM reminders WHERE matter_id = ?`),
    // 只计“云端可能有副本”的（发出过登记、尚未确认删除；复核 S10B-05）
    reminders_cloud: count(`SELECT COUNT(*) AS n FROM reminders WHERE matter_id = ? AND cloud_may_have_copy = 1`),
    // 可能已送达其他设备的（本人其他设备或事项成员；那些设备上有解密后的提醒内容）
    // 已经送达过的也算（复核 S10B-20：撤销且云端删成的，那些设备上仍有解密后的内容）；cloud_targets 只在登记成功时写入
    reminders_elsewhere: count(`SELECT COUNT(*) AS n FROM reminders WHERE matter_id = ? AND (cloud_may_have_copy = 1 OR cloud_targets IS NOT NULL) AND (COALESCE(cloud_targets, 0) > 1 OR audience = 'team')`),
  };
  // 第 11 批 S11：经中软共享中继发出或取回过段的（中继上有该事项的密文段与块）
  inventory.relay = count(`SELECT COUNT(*) AS n FROM relay_matters WHERE matter_id = ?`);
  // 已导出或下载过的文件（成果下载、账本导出、结案归档）：在律师自己保存的位置，本产品无法删除（复核 C-A10；第 02 篇 §9.13“导出临时包”）
  inventory.exports = count(
    `SELECT COUNT(*) AS n FROM signed_events WHERE matter_id = ? AND kind = 'audit_event' AND type IN ('artifact.exported','matter.export_ledger','matter.archive_exported')`,
  );
  const otherDevices = d.db.all<{ device_id: string }>(
    `SELECT DISTINCT wrapped_for AS device_id FROM matter_keys WHERE matter_id = ? AND wrapped_for NOT IN (?, 'recovery')`,
    [matterId, d.deviceId],
  );
  const team = d.db.get<{ collab_scope: string }>(`SELECT collab_scope FROM matters WHERE matter_id = ?`, [matterId])?.collab_scope === "team";
  // 不知道（旧调用方没给）时按旧口径当作开了
  const folder = d.shareFolderConfigured ? d.shareFolderConfigured() : true;

  // 1. 本机 Agent 数据（会话、工作区、材料快照）与工作区密钥
  await d.purgeAgentData(matterId);
  // 2. 密码学擦除 + 内容删除 + 签名回执（同一事务）；块文件在事务之后删除（密钥已不在，残留块不可解）
  let receipt!: DeletionReceipt;
  let signature = "";
  d.db.tx(() => {
    d.db.run(`DELETE FROM matter_keys WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM parse_texts WHERE parse_version_id IN (SELECT pv.parse_version_id FROM parse_versions pv JOIN document_versions dv ON dv.document_version_id = pv.document_version_id WHERE dv.matter_id = ?)`, [matterId]);
    d.db.run(`DELETE FROM matter_tokens WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_token_keys WHERE matter_id = ?`, [matterId]);
    // 第 74 批（D-326）：本机历史钥匙与历史代号、拒收告警、代号行导出水位
    d.db.run(`DELETE FROM matter_token_history WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_token_history_keys WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_token_rejects WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_token_sync_state WHERE matter_id = ?`, [matterId]);
    // 第 74 批（D-324）：共享依据（说明与出处可能含当事人名称；签名审计里只有依据类型与摘要）
    d.db.run(`DELETE FROM matter_share_basis WHERE matter_id = ?`, [matterId]);
    // 第 74 批（FX5）：团队共享事项的客户授权记录（出处可能含当事人名称）
    d.db.run(`DELETE FROM matter_ai_authorizations WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_parties WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_suspect_reviews WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM document_roles WHERE matter_id = ?`, [matterId]);
    // 第 76 批（U-8）：律师移除材料的同步记录（只有编号与移除的人）
    d.db.run(`DELETE FROM material_removals WHERE matter_id = ?`, [matterId]);
    // 第 76 批 R4-10：等材料登记到了再生效的移除
    d.db.run(`DELETE FROM material_removals_pending WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM risk_cards WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_facts WHERE matter_id = ?`, [matterId]);
    // 第 74 批（D9）：事实行的补发记录（只在本机）
    d.db.run(`DELETE FROM fact_sync_state WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM review_cells WHERE table_id IN (SELECT table_id FROM review_tables WHERE matter_id = ?)`, [matterId]);
    d.db.run(`DELETE FROM review_tables WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM argument_outlines WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_todos WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_review_rules WHERE matter_id = ?`, [matterId]);
    // 在原件上修订时记下的修改清单（V16 第 41 批，补交用）
    d.db.run(`DELETE FROM revise_submissions WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM research_jobs WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM citation_decisions WHERE artifact_version_id IN (SELECT artifact_version_id FROM artifact_versions WHERE matter_id = ?)`, [matterId]);
    // 复核事件（含退回意见）与本机推算的复核进度（第 74 批 D-327）
    d.db.run(`DELETE FROM artifact_review_events WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM artifact_review_state WHERE matter_id = ?`, [matterId]);
    // V55：意见、争点、期限、签发确认等事项记录；本机的编辑工作副本、段落键缓存、按节停留时长
    for (const t of ["work_records", "doc_drafts", "doc_block_keys", "section_views", "short_tasks", "argument_briefs", "word_imports", "held_artifacts", "artifact_seen", "work_time", "check_hits", "outside_minutes", "archive_copies", "calc_results"]) d.db.run(`DELETE FROM ${t} WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM artifact_payloads WHERE artifact_version_id IN (SELECT artifact_version_id FROM artifact_versions WHERE matter_id = ?)`, [matterId]);
    // 签名业务行（运行事件、去向记录）里的内容：登记删除清单后清除（链复核按清单报告“已清除”，清单摘要进签名的删除审计事件）；
    // 去向记录保留目的地、时间、结果、字数与代号计数，去掉备注（检索原文、URL、裁决）与材料文件名
    d.db.run(`INSERT OR IGNORE INTO redacted_rows (kind, ref_id, matter_id) SELECT 'run_event', CAST(e.event_id AS TEXT), ? FROM run_events e JOIN runs r ON r.run_id = e.run_id WHERE r.matter_id = ?`, [matterId, matterId]);
    d.db.run(`UPDATE run_events SET payload = '{"redacted":true}' WHERE run_id IN (SELECT run_id FROM runs WHERE matter_id = ?)`, [matterId]);
    d.db.run(`INSERT OR IGNORE INTO redacted_rows (kind, ref_id, matter_id) SELECT 'egress_record', record_id, ? FROM egress_records WHERE matter_id = ?`, [matterId, matterId]);
    d.db.run(`UPDATE egress_records SET note = NULL, doc_refs = '[]' WHERE matter_id = ?`, [matterId]);
    // 清除后形态的行摘要（复核 C-A08）：保留的元数据同样进签名的清单摘要
    for (const rr of d.db.all<{ kind: string; ref_id: string }>(`SELECT kind, ref_id FROM redacted_rows WHERE matter_id = ?`, [matterId])) {
      d.db.run(`UPDATE redacted_rows SET row_hash = ? WHERE kind = ? AND ref_id = ?`, [redactedRowHash(d.db, rr.kind, rr.ref_id), rr.kind, rr.ref_id]);
    }
    // 任务的其余内容：步骤检查点（含步骤结果）、尝试错误、取消与终止原因、节点任务输入、定时任务参数
    const RUNS = `SELECT run_id FROM runs WHERE matter_id = ?`;
    d.db.run(`DELETE FROM step_checkpoints WHERE run_id IN (${RUNS})`, [matterId]);
    d.db.run(`UPDATE attempts SET error = NULL WHERE run_id IN (${RUNS})`, [matterId]);
    d.db.run(`UPDATE runs SET input_snapshot = '{"redacted":true}', cancel_reason = NULL, terminal_reason = NULL WHERE matter_id = ?`, [matterId]);
    d.db.run(`UPDATE node_tasks SET input_json = '{}', error = NULL WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM scheduled_jobs WHERE matter_id = ?`, [matterId]);
    // 解析侧：页面备注与证据锚点（锚点只存 hash 与区间，随解析文本一并删除）
    const PVS = `SELECT pv.parse_version_id FROM parse_versions pv JOIN document_versions dv ON dv.document_version_id = pv.document_version_id WHERE dv.matter_id = ?`;
    d.db.run(`DELETE FROM parse_pages WHERE parse_version_id IN (${PVS})`, [matterId]);
    d.db.run(`DELETE FROM parse_ocr_uncertain WHERE parse_version_id IN (${PVS})`, [matterId]);
    d.db.run(`DELETE FROM evidence_anchors WHERE parse_version_id IN (${PVS})`, [matterId]);
    // 交付与审批里律师填写的文字（审批签名载荷只含 hash，保留）；出站批准凭据；同步冲突详情；匿名摘要待推送行；代号冲突
    d.db.run(`UPDATE deliveries SET note = NULL WHERE matter_id = ?`, [matterId]);
    d.db.run(`UPDATE approvals SET checklist = '{}' WHERE artifact_version_id IN (SELECT artifact_version_id FROM artifact_versions WHERE matter_id = ?)`, [matterId]);
    d.db.run(`DELETE FROM egress_approvals WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM sync_conflicts WHERE matter_id = ?`, [matterId]);
    // 团队同步告警（第七轮复核 S11A-57②：事项删除时一并清掉）
    d.db.run(`DELETE FROM sync_alerts WHERE matter_id = ?`, [matterId]);
    // 成员链（第 12 批）：事件与起点随事项删除
    d.db.run(`DELETE FROM member_events WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM member_chain WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM chain_paused_export WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM member_rewinds WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM member_dismissed_roots WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_key_history WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM anon_matter_outbox WHERE matter_id = ?`, [matterId]);
    d.db.run(`DELETE FROM matter_token_conflicts WHERE matter_id = ?`, [matterId]);
    // 期限提醒：撤销并清空备注，交过云端的待云端删除；收到的提醒删除（第 10 批 S9）
    ReminderService.purgeMatter(d.db, matterId);
    // IM 意图（所内节点；载荷里写有事项编号的）
    d.db.run(`UPDATE im_intents SET payload = '{"redacted":true}', result = NULL WHERE instr(payload, ?) > 0 OR instr(COALESCE(result, ''), ?) > 0`, [matterId, matterId]);
    // 挂载材料登记的是律师电脑上的完整路径（常含当事人命名的目录与文件名；复核 C-A04）：一并清除
    // 案卷文件夹（第 48 批）：材料在文件夹里的位置、关联文件夹的完整路径同样常含当事人名称
    // 客户授权依据的出处（第 51 批，D-216）：委托合同编号、书面同意的日期与方式属于案件信息，随四项依据一并清除
    d.db.run(`UPDATE document_versions SET filename = '（已删除）', storage_uri = 'purged://' || document_version_id, rel_path = NULL WHERE matter_id = ?`, [matterId]);
    d.db.run(`UPDATE artifact_versions SET filename = '（已删除）', manifest = '{}', open_items = '[]' WHERE matter_id = ?`, [matterId]);
    d.db.run(
      `UPDATE matters SET lifecycle = 'purged', purged_at = ?, title = ?, client_name = NULL, counterparty = NULL, basis = NULL, basis_ref = NULL, key_dates = '{}', event_date = NULL, region = NULL, folder_root = NULL, folder_linked_at = NULL, folder_synced_at = NULL WHERE matter_id = ?`,
      [now, `已删除的事项 ${matterId.slice(-8)}`, matterId],
    );
    input.audit(redactionDigest(d.db, matterId));
    inventory.redacted_signed_rows = d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM redacted_rows WHERE matter_id = ?`, [matterId])!.n;
    // 回执与删除同一事务（复核 C-A09）：不会出现“已删除却没有回执”；块目录在事务之后删除，中途中断由启动清扫补做
    receipt = {
      kind: "kwl-deletion-receipt/1",
      receipt_id: `drc_${randomUUID()}`,
      tenant_id: r.tenant_id,
      matter_id: matterId,
      closed_at: r.closed_at,
      retention_until: r.retention_until,
      purged_at: now,
      early,
      reason: reason || null,
      by: input.by,
      device_id: d.deviceId,
      inventory,
      ...(localCopy ? { mode: "local_copy" as const } : {}),
      copies: localCopy ? localCopyCopies(inventory, d.backupConfigured?.() ?? false, ownerDeleted ? "owner_deleted" : "removed") : [
        { where: "本机（本设备）", status: "deleted", note: "密钥包裹已删除（密码学擦除）；导入副本块、解析文本、令牌表、当事人词典、风险卡、事实行、成果正文、挂载路径与 Agent 会话及工作区已删除；审计与签名事件链保留元数据" },
        {
          where: "其他成员设备",
          status: otherDevices.length > 0 ? "pending" : "none",
          note:
            otherDevices.length > 0
              ? `${otherDevices.length} 台成员设备持有本事项密钥：须经同步删除指令在其上线后执行（G1），在此之前那些设备上的副本仍可读${input.relayPlan?.by === "me" && inventory.relay! > 0 ? "；中软上的副本删除后，这些电脑停止同步这个事项、显示“负责人已删除这个事项”，可以自己从电脑上删除" : ""}`
              : "没有其他成员设备持有本事项密钥",
        },
        {
          where: "律所共享文件夹（同步段）",
          status: team && folder ? "pending" : "none",
          note: !team ? "个人事项不同步，共享文件夹中没有本事项内容" : folder ? "同步段为密文；本机密钥已删除，但持有密钥的成员设备仍可解密——待同步删除指令（G1）" : "没有开律所共享文件夹：本事项只经中软同步，共享文件夹中没有本事项内容",
        },
        inventory.relay! > 0
          ? input.relayPlan
            ? relayCopyOf({ outcome: "planned", plan: input.relayPlan })
            : {
                where: RELAY_COPY_WHERE,
                status: "pending",
                note: "本事项的同步段与材料块以密文保存在中软共享中继上（中软没有事项密钥）：本机密钥与本机收发件目录已删除，但持有密钥的成员设备仍可取回并解密；律所退约时由中软整体删除",
              }
          : { where: RELAY_COPY_WHERE, status: "none", note: "本事项没有经中软共享中继同步" },
        // 复核 C-A03：团队事项的恢复托管包裹已随同步段写入共享文件夹、也在其他成员设备上——只有本机那份已删
        team && folder
          ? { where: "律所恢复托管", status: "pending", note: "本机保存的恢复托管包裹行已删除；同步段与其他成员设备上的托管包裹待同步删除指令（G1）" }
          : team
            ? { where: "律所恢复托管", status: "deleted", note: "本机保存的恢复托管包裹行已删除；同事电脑上的那份随“其他成员设备”一行处理" }
            : { where: "律所恢复托管", status: "deleted", note: "本机保存的恢复托管包裹行已删除（个人事项不同步，没有其他副本）" },
        {
          where: "已外发的内容（模型推理、联网检索）",
          status: inventory.egress_sent! > 0 ? "irrevocable" : "none",
          note: `共有 ${inventory.egress_sent} 次已发出的请求（令牌化后的内容）：不可撤回；上游留存以模型服务企业协议为准`,
        },
        {
          where: "已导出或下载的文件（成果下载、账本导出、结案归档）",
          status: inventory.exports! > 0 ? "kept" : "none",
          note: inventory.exports! > 0 ? `${inventory.exports} 次导出或下载：文件在律师自己选择的位置，本产品无法删除，请按律所档案制度处理` : "没有导出或下载记录",
        },
        d.backupConfigured?.()
          ? {
              where: "本应用的自动备份（设置 · 恢复与备份里选的备份位置）",
              status: "pending",
              note: "删除后立即再备份一次，成功后备份位置上只留新的一代：之前几代账本快照（里面还有本事项的密钥包裹）与本事项的块随之删除；备份位置当时不可用的，下次备份成功时删除。备份位置自身若保留旧版本（网盘版本历史、NAS 快照），旧版本连同恢复包与恢复码仍可解开本事项——请按律所保留期清理；换过备份位置的，旧位置上的备份不会被清理",
            }
          : { where: "本应用的自动备份（设置 · 恢复与备份里选的备份位置）", status: "none", note: "没有设置备份位置" },
        {
          // 第 02 篇 §9.13“备份待到期”：系统备份在律所自有系统中，本产品不控制（D-52）
          where: "电脑与律所的系统备份（Windows 系统还原点与卷影副本、文件历史、NAS 快照、备份软件）",
          status: "pending",
          note: "不在本次删除范围：备份与快照里的块文件是密文，但旧的密钥包裹与解封所需材料可能一并留在快照中，同一 Windows 账户可以取回并解开（隐私安全增量评审 F9）——按律所备份保留期到期删除；恢复旧备份前须先核对本回执",
        },
        {
          where: "中软通知服务（期限提醒）",
          status: inventory.reminders_cloud! > 0 ? "pending" : "none",
          note:
            inventory.reminders_cloud! > 0
              ? `${inventory.reminders_cloud} 条提醒交过中软通知服务（触发时刻、接收设备编号与密文）：本机已撤销，云端副本在这台电脑联网且未处于退出模式时删除；未删成的由中软在触发后 7 天自动删除`
              : "没有交给中软通知服务的提醒",
        },
        {
          where: "已送达其他设备的期限提醒",
          status: inventory.reminders_elsewhere! > 0 ? "pending" : "none",
          note:
            inventory.reminders_elsewhere! > 0
              ? `${inventory.reminders_elsewhere} 条提醒可能已送达你的其他设备或事项成员的设备，那些设备上保存着提醒内容（期限类型、日期与备注）：须经同步删除指令在其上线后清除（G1），在此之前仍可见`
              : "没有送达其他设备的提醒",
        },
        { where: "挂载原件（律师文件夹中的原文件）", status: inventory.document_versions_mounted! > 0 ? "kept" : "none", note: `${inventory.document_versions_mounted} 份挂载原件属律师自己的文件夹，本产品未删除` },
      ],
    };
    signature = d.signer.signSync(new TextEncoder().encode(canonicalJson(receipt)));
    d.db.run(`INSERT INTO deletion_receipts (receipt_id, tenant_id, matter_id, created_by, signer_device_id, receipt_json, signature) VALUES (?,?,?,?,?,?,?)`, [
      receipt.receipt_id,
      r.tenant_id,
      matterId,
      input.by,
      d.deviceId,
      canonicalJson(receipt),
      signature,
    ]);
  });
  d.purgeBlobs(matterId);
  // 删除前的页面映像还在 WAL 里：写回并截断（主库空闲页由 secure_delete 清零）
  try {
    d.db.checkpointTruncate();
  } catch {
    // 有并发读者时 checkpoint 可能不完整：下次自动 checkpoint 时补上
  }
  return { receipt: receipt!, signature, public_key_pem: d.signPublicKeyPem, redaction_digest: redactionDigest(d.db, matterId) };
}

/**
 * 第 73 批：被移出的成员删除本机副本时回执的各处副本（只删这台电脑上的；负责人、同事与中软那边不受影响）。纯函数。
 * 第 74 批（D-320）：why = owner_deleted——负责人已删除这个事项、删掉了中软上的副本（本机据中继 410 与核验通过的删除声明得知，D-330），这次删的是这台电脑上留着的那份。
 */
function localCopyCopies(inventory: Record<string, number>, backupConfigured: boolean, why: "removed" | "owner_deleted" = "removed"): DeletionReceipt["copies"] {
  const owner = why === "owner_deleted";
  return [
    { where: "本机（本设备）", status: "deleted", note: "这台电脑上的本事项副本已删除：密钥包裹（密码学擦除）、材料块、解析文本、令牌表、成果正文与 Agent 会话及工作区；审计与签名事件链保留元数据" },
    // 第 74 批（修复 FX5，A·P2-5）：负责人已删除时如实写——负责人那份已删（原来写“负责人与其他同事的电脑 保留”），其他同事电脑上留着的由他们自己删
    ...(owner
      ? [
          { where: "负责人的电脑", status: "deleted" as const, note: "负责人已删除这个事项（这台电脑核验过负责人签名的删除声明）" },
          { where: "其他同事的电脑", status: "pending" as const, note: "负责人已删除这个事项；其他同事电脑上若还留着副本，由他们自己删除" },
        ]
      : [{ where: "负责人与其他同事的电脑", status: "kept" as const, note: "你已被负责人移出这个事项：事项在负责人与其他同事那边照旧，这次只删了你这台电脑上的副本" }]),
    owner
      ? { where: RELAY_COPY_WHERE, status: "deleted", note: `负责人删除这个事项时已删掉中软上的加密副本（这台电脑核验过负责人签名的删除声明），${RELAY_DELETE_WINDOW}。${RELAY_DELETE_LIMITS}` }
      : { where: RELAY_COPY_WHERE, status: "kept", note: "中继上的密文属于这个事项，由负责人那边管理；这台电脑已不是读者，拿不到此后的内容" },
    {
      where: "已外发的内容（模型推理、联网检索）",
      status: (inventory.egress_sent ?? 0) > 0 ? "irrevocable" : "none",
      note: `这台电脑共发出过 ${inventory.egress_sent ?? 0} 次请求（令牌化后的内容）：不可撤回；上游留存以模型服务企业协议为准`,
    },
    {
      where: "已导出或下载的文件（成果下载、账本导出、结案归档）",
      status: (inventory.exports ?? 0) > 0 ? "kept" : "none",
      note: (inventory.exports ?? 0) > 0 ? `${inventory.exports} 次导出或下载：文件在你自己选择的位置，本产品无法删除，请按律所档案制度处理` : "没有导出或下载记录",
    },
    backupConfigured
      ? { where: "本应用的自动备份（设置 · 恢复与备份里选的备份位置）", status: "pending", note: "删除后立即再备份一次，成功后备份位置上只留新的一代；备份位置自身若保留旧版本，请按律所保留期清理" }
      : { where: "本应用的自动备份（设置 · 恢复与备份里选的备份位置）", status: "none", note: "没有设置备份位置" },
    { where: "电脑与律所的系统备份（系统还原点、卷影副本、NAS 快照等）", status: "pending", note: "不在本次删除范围：按律所备份保留期到期删除" },
  ];
}

/** 删除清单摘要：该事项被清除内容的签名业务行（按种类与编号排序，含清除后行摘要）。写进签名的 matter.purged 审计事件，链复核时核对。 */
export function redactionDigest(db: KernelDb, matterId: string): string {
  return redactionListDigest(db.all<{ kind: string; ref_id: string; row_hash: string | null }>(`SELECT kind, ref_id, row_hash FROM redacted_rows WHERE matter_id = ? ORDER BY kind, ref_id`, [matterId]));
}

/** 回执离线验签（同一签名公钥）。 */
export function verifyDeletionReceipt(receipt: DeletionReceipt, signature: string, publicKeyPem: string): boolean {
  return verifyBytes(publicKeyPem, new TextEncoder().encode(canonicalJson(receipt)), signature);
}

/** 读取事项的删除回执（事项负责人与成员可读；内容不含名称与案卷内容）。第 74 批：补发过的取最新一份（同一毫秒按写入先后）。 */
export function deletionReceiptOf(db: KernelDb, matterId: string): { receipt: DeletionReceipt; signature: string } | null {
  const r = db.get<{ receipt_json: string; signature: string }>(`SELECT receipt_json, signature FROM deletion_receipts WHERE matter_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`, [matterId]);
  return r ? { receipt: JSON.parse(r.receipt_json) as DeletionReceipt, signature: r.signature } : null;
}

/**
 * 第 74 批（D-320）：中软上的副本有了删除结果——按最新一份回执补发一份（只改中软那一项；新编号，supersedes 指向上一份；本机设备签名）。
 * 那一项已经是同样的结果、或事项没有回执（不是事项删除）时不补发。返回新回执编号或 null。
 */
export function reissueReceiptRelayCopy(d: { db: KernelDb; signer: DeviceSyncSigner; deviceId: string }, matterId: string, copy: DeletionReceipt["copies"][number]): string | null {
  const last = deletionReceiptOf(d.db, matterId);
  if (!last || last.receipt.mode === "local_copy") return null;
  const i = last.receipt.copies.findIndex((c) => c.where === RELAY_COPY_WHERE);
  if (i < 0) return null;
  const cur = last.receipt.copies[i]!;
  if (cur.status === copy.status && cur.note === copy.note) return null;
  const receipt: DeletionReceipt = { ...last.receipt, receipt_id: `drc_${randomUUID()}`, device_id: d.deviceId, supersedes: last.receipt.receipt_id, copies: last.receipt.copies.map((c, j) => (j === i ? copy : c)) };
  const signature = d.signer.signSync(new TextEncoder().encode(canonicalJson(receipt)));
  d.db.run(`INSERT INTO deletion_receipts (receipt_id, tenant_id, matter_id, created_by, signer_device_id, receipt_json, signature) VALUES (?,?,?,?,?,?,?)`, [
    receipt.receipt_id,
    receipt.tenant_id,
    matterId,
    receipt.by,
    d.deviceId,
    canonicalJson(receipt),
    signature,
  ]);
  return receipt.receipt_id;
}


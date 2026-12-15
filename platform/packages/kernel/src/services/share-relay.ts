/**
 * 团队事项经中软共享中继同步（第 11 批；v9.2 §5.1 S11 ①；v9 第 04 篇“事项账本……介质改为中继对象存储”；含两路复核处置）。
 *
 * 中继只是另一种介质：同步段的格式、封口、签名（含密钥包裹摘要）、证书链与撤权核验、合并规则全部沿用 sync-engine。本服务只做搬运：
 * - 发件（push）：按中继介质导出（段写进本机发件目录 outbox，段体内附块清单），把段与它引用的密文块**切成 4 MiB 的块**上传
 *   （先查缺、只传缺的；块按密文摘要寻址），最后登记段——登记成功才删除发件。上传任何块之前就记下“中继上可能有本事项副本”。
 *   非负责人的设备等负责人先在中继上登记该事项（复核 S11A-04）。失败分三类（复核 S11B-01/09）：传输类停止本轮；
 *   可恢复的按段退避（1 分钟起翻倍、至多 1 小时）；不可恢复的标为“卡住”并如实显示原因（不再反复重试）。
 * - 收件（pull）：长轮询只作“有新段”的唤醒信号；收件处理串行执行。取新段 → 新见到的事项取全部历史（按事项隔离错误）→
 *   段下载后**先做与摄取相同的核验**（证书链、封口签名、撤权；复核 S11A-01），不合格的直接删除，合格的才进收件目录 inbox →
 *   用本机密钥解开段体读块清单 → 缺的密文块取到**暂存区**（ready/<租户>/blobs，不是本机块库），封装摘要、大小与块头事项编号核对 →
 *   块齐的段移到 ready 交 syncImport；syncImport 在核验通过的事务里按“解开后的明文摘要 = 块名”复制进本机块库。
 *   取不回的块按段退避（复核 S11B-06）；传输类失败停止本轮。暂时没有密钥的段留 30 天；本机加入之前纪元的段（永远解不开）即时丢弃。
 *   本机新得到面向自己的包裹时（例如被移出后又加回），该事项重取全部历史（复核 S11B-05）。
 *
 * 读者设备编号取自段里当前纪元的密钥包裹（不含恢复托管、不含本机已知被吊销的设备）——只用来收窄中继上谁能取到密文。
 * 律所策略不允许（share_relay）、未配置中继或未接入控制面、处于退出模式时不收发。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { slog } from "@zr-legal/safe-log";
import { parseSegment, scanSegments, writeSegment, type SegmentFile } from "@zr-legal/sync";
import type { ShareRelayRequest, ShareRelayResult } from "@zr-legal/egress-gate";
import { blobHeaderOf } from "../blobs.ts";
import { deviceTombstoned } from "../ledger-signer.ts";
import { directoryNewerThan } from "../device-directory.ts";
import { openSegmentRows, preverifySegment, RELAY_BLOB_TABLE, relayChunks, syncExport, syncImport, activeSyncAlerts, type RelayBlobRef, type SyncDeps } from "../sync-engine.ts";
import { DELETE_STATEMENT_MAX, exportEventRows, hasChain, verifyDeleteStatement, chainView } from "../member-log.ts";

export interface ShareRelayDeps extends SyncDeps {
  /** 本机中继目录（<数据根>/relay）：outbox 发件、inbox 已核验待钥待块、ready 待摄取（含暂存的密文块）。 */
  root: string;
  /** 中继地址已配置且接入了控制面。 */
  configured(): boolean;
  /** 律所策略允许经共享中继同步。 */
  allowed(): boolean;
  /** 律所策略明确不允许经共享中继同步（有效策略来自控制面或开发配置，不是回退到最严模板；第五轮复核 S11A-44）。 */
  relayExplicitlyOff?(): boolean;
  /** 第 74 批（D-319，A7 K-1）：律所策略回退的原因（effectivePolicy().fallback_reason：expired / none_received / signers_insufficient / unrecognized_newer；没回退为 null）。 */
  policyFallbackReason?(): string | null;
  /** 退出模式（许可到期、本设备被吊销）。 */
  exitMode(): boolean;
  /** 中继专用凭据（受众 relay）。 */
  credential(): Promise<{ token: string; expiresAt: number }>;
  relay(req: ShareRelayRequest): Promise<ShareRelayResult>;
  /** 摄取到新内容后（界面刷新）。 */
  onApplied?(segments: number): void;
  now?(): number;
  /** 第 73 批：“是否已被移出”向中继核对的每事项最短间隔（缺省 60 秒；用例可设 0）。 */
  probeMinMs?: number;
  /**
   * 第 74 批（D-320）：排队重试的“删除中软上的副本”有了结果（删掉了、中软上本来没有、同步管理在别人那里）——
   * 内核据此补发一份删除回执（回执里中软那一项从“待处理”改为实际结果）。
   */
  onRemoteDelete?(matterId: string, result: RemoteDeleteResult): void;
  /**
   * V55 G0⑥：同事的删除声明核验通过之后，还要有本所风控对这个事项“删除”的确认记录（声明那一刻有效）才执行。
   * 返回 false = 没有（当作“异常删除”：不转只读、不引导删副本、退避再查——治理文件可能还没到）。不给 = 不要求（个人工作室、开发形态）。
   */
  deleteConfirmed?(matterId: string, statement: { member: string; at: string }): boolean;
  /** V55 §8：中继按成员链核对写入（/v1/meta 的 member_chain）。不给或 false = 旧中继，不交链。 */
  chainSupported?(): Promise<boolean>;
  /** 单段段体目标上限（缺省 96 MiB；测试用小值验证拆段）。 */
  partBytes?: number;
  /** 单段引用的新材料字节上限（缺省 1 GiB；测试用小值）。 */
  partBlobBytes?: number;
}

/** 第 74 批（D-320；D-330）：删除中软上的副本的结果。 */
export type RemoteDeleteResult =
  /** 中继已删除（墓碑立即生效，块与登记 7 天内彻底清除）；或别人已经删过（410）。 */
  | { outcome: "deleted"; at: string; already: boolean }
  /** 中软上没有登记过这个事项：中继照样留下删除标记（同事的待发内容不会再上传）；只上传过、没登记的块 7 天内清除。 */
  | { outcome: "absent"; at: string }
  /** 同步管理（中继上的控制成员）不是本人：由他删除。 */
  | { outcome: "not_controller"; controller: string | null }
  /** 这次没删成（连不上、同步暂停等）：已排队，会自动重试。 */
  | { outcome: "pending"; error: string };

export interface RelayReport {
  ran: boolean;
  reason?: string;
  exported: number;
  uploaded: number;
  downloaded: number;
  applied: number;
  held: number;
  dropped: number;
  errors: string[];
}

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const MATTER_ID_RE = /^mat_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SEGMENT_ID_RE = /^seg_[A-Za-z0-9_-]{1,200}_[0-9a-z]{1,13}_[0-9a-f]{8}$/;
const SEGMENT_TAIL_RE = /^[0-9a-z]{1,13}_[0-9a-f]{8}$/;
const CID_RE = /^[0-9a-f]{64}$/;
const BLOB_REL_RE = /^([A-Za-z0-9_-]{1,100})\/([0-9a-f]{64})$/;
/** 没有密钥的收件、取不回块的收件、摄取延后的段：保留 30 天。 */
export const RELAY_HOLD_MS = 30 * 24 * 3600_000;
/** 单条取回失败的段：退避重试（1 分钟起、翻倍、至多 6 小时），7 天仍取不回即丢弃。 */
export const RELAY_RETRY_GIVE_UP_MS = 7 * 24 * 3600_000;
/** 一段至多 64 块（256 MiB）、引用的密文块至多 16384 块、读者至多 1000 台（与中继服务一致）。 */
const MAX_SEGMENT_CHUNKS = 64;
const MAX_BLOB_CHUNKS = 16384;
const MAX_READERS = 1000;
/** 一次收件最多翻几页（每页至多 200 段），其余下个周期再取。 */
const MAX_PAGES = 10;
/** 本机收件目录上限（复核 S11A-10）：段数与总字节；重试表行数。 */
export const RELAY_INBOX_MAX_FILES = 5000;
export const RELAY_INBOX_MAX_BYTES = 2 * 1024 ** 3;
export const RELAY_RETRY_MAX_ROWS = 5000;
/** 单份材料的上限：中继“每设备未登记字节”缺省 2 GiB 留出余量（第三轮复核 S11B-33a）。现行材料导入限 100 MB，走不到这里，只作防御；真要支持大材料须先改导出时整份读入（第四轮 S11B-40c）。 */
export const RELAY_SINGLE_BLOB_MAX = 1.75 * 1024 ** 3;
/** 暂存区（取回、待摄取的段与密文块）上限（第二轮复核 S11A-10）。 */
export const RELAY_STAGING_MAX_BYTES = 4 * 1024 ** 3;
/** 长轮询醒来但没有新段：至多每 60 秒做一次完整收件（重试、待块、摄取）；其余只推进游标（复核 S11B-11）。 */
const FULL_PULL_EVERY_MS = 60_000;

const sha256Hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const ownedBy = (sid: string, dev: string) => SEGMENT_ID_RE.test(sid) && sid.startsWith(`seg_${dev}_`) && SEGMENT_TAIL_RE.test(sid.slice(`seg_${dev}_`.length));

class RelayError extends Error {
  readonly code: string;
  /** 本机自己判出的错误（不是中继或闸门回的；第五轮复核 S12A-29：中继回的同名代码不触发本机的作废与重出）。 */
  local = false;
  /** “事项不存在”回复里带的重置代数（第四轮复核 S11B-36/37）。 */
  readonly gen: number | null;
  /** “中继已重建”回复里带的实例编号（第六轮复核 S11B-50）。 */
  readonly instance: string | null;
  /** 第 74 批（D-330）：410 matter_deleted 回复里带的负责人删除声明（中继原样转来；本机核验后才认“负责人已删除”）。 */
  statement: string | null = null;
  constructor(code: string, gen: number | null = null, instance: string | null = null) {
    super(code);
    this.code = code;
    this.gen = gen;
    this.instance = instance;
  }
}

/** 请求去掉凭据（逐个联合成员）：凭据由本服务附上。 */
type RelayCall = ShareRelayRequest extends infer T ? (T extends unknown ? Omit<T, "credential"> : never) : never;

/** 传输与授权类失败（中继或闸门整体不可用）：停止本轮。 */
function transportFailure(code: string): boolean {
  return /timeout|connect|unreachable|gate_|credential_|not_configured|relay_not_allowed|tls_|http_5\d\d|relay_error|relay_bad_reply|relay_bad_json|tenant_unavailable|tenant_purged|http_401/.test(code);
}
/** 发件的可恢复失败：按段退避（复核 S11B-09）。其余非传输类失败为不可恢复（卡住，如实显示）。 */
function recoverablePush(code: string): boolean {
  return /^(epoch_not_established|waiting_for_owner|chunk_missing|http_429|device_pending_full|tenant_storage_full|segment_digest_mismatch|chunk_digest_mismatch|relay_chunk_digest_mismatch|local_blob_changed|http_404|relay_push_failed|relay_copy_missing)$/.test(code);
}
/** 第 74 批（D-330）：中继说事项已删除，但删除声明核验不过或没有——“中软上的副本被异常删除（原因未确认）”，按可恢复处理（运营可在 7 天内恢复）。 */
export const RELAY_COPY_MISSING = "relay_copy_missing";

/** 交给中继的成员事件行（编号、角色、设备编号、公钥与签名；不含事项名与内容）。 */
interface ChainRow {
  event_id: string;
  payload: string;
  sig: string;
  author_cert: string;
}
/** V55 §8：中继按成员链核对的拒绝码。 */
const CHAIN_CODES = new Set(["not_matter_member", "matter_role_readonly", "matter_owner_required", "member_chain_behind", "member_chain_required"]);

export class ShareRelaySync {
  private readonly d: ShareRelayDeps;
  private cred: { token: string; expiresAt: number } | null = null;
  private credFailUntil = 0;
  /** 第 73 批（P2-1）：最近一次申领中继凭据失败的原因（如 credential_no_seat）；退避期间照样报 credential_backoff，状态里如实给出这一项。成功即清。 */
  private credFailCode: string | null = null;
  /** 第 73 批（P2-2）：按事项的“是否已被移出”核对节流（事项 → 上次核对时刻）。 */
  private readonly probedAt = new Map<string, number>();
  private pushing: Promise<RelayReport> | null = null;
  /** 本进程里按重置处理过的次数（手动同步据此决定是否再发一次）。 */
  private resetsSeen = 0;
  private waiting: Promise<RelayReport> | null = null;
  private pullChain: Promise<unknown> = Promise.resolve();
  private lastFullPull = 0;
  private closed = false;

  constructor(d: ShareRelayDeps) {
    // 成员链（第 12 批）的锚定者与自动轮换看中继上的控制成员
    this.d = d.relayControl ? d : { ...d, relayControl: { foreign: (mid) => this.foreignController(mid), controller: (mid) => this.controllerOf(mid) } };
    // 原子写与改名留下的临时文件（崩溃）：启动时清理（复核 S11B-14）
    for (const dir of [this.outbox, this.inbox, this.ready]) this.sweepTmp(dir);
  }

  private get outbox(): string {
    return join(this.d.root, "outbox");
  }
  private get inbox(): string {
    return join(this.d.root, "inbox");
  }
  private get ready(): string {
    return join(this.d.root, "ready");
  }
  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
  private iso(t = this.now()): string {
    return new Date(t).toISOString();
  }
  private kv(k: string): string | null {
    return this.d.db.get<{ v: string }>(`SELECT v FROM relay_kv WHERE k = ?`, [k])?.v ?? null;
  }
  private setKv(k: string, v: string): void {
    this.d.db.run(`INSERT INTO relay_kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, [k, v]);
  }
  private get own(): string {
    return this.d.keyctx.device.deviceId;
  }

  private sweepTmp(dir: string): void {
    const walk = (d: string) => {
      if (!existsSync(d)) return;
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (f.startsWith(".tmp-") || f.includes(".tmp-")) rmSync(p, { force: true, recursive: true });
        else if (statSync(p).isDirectory()) walk(p);
      }
    };
    try {
      walk(dir);
    } catch {
      // 下次启动再试
    }
  }

  /** 第 73 批（P2-1）：席位等变了（例如管理员刚分配了席位）——放下申领凭据的退避，下一次收发立即重新申领。 */
  clearCredentialBackoff(): void {
    this.credFailUntil = 0;
    this.cred = null;
  }

  /** 最近一次申领中继凭据失败的原因（没有为 null）。 */
  credentialError(): string | null {
    return this.credFailCode;
  }

  // ─── 第 73 批（P2-2）：被负责人移出团队共享事项的这一侧 ───
  // 负责人移出时轮换到新纪元、整体替换中继上的读者：被移出者拿不到新纪元的段，也就读不到那条移出事件（段体按新纪元加密），
  // 本机投影里自己仍在册。中继是读者名单的执行方：它对本机（非负责人）答“不是读者”，即负责人已把本机移出（中继答错只能让本机停发，不泄露内容）。
  // 记下后：本机该事项不再发出（已出的段丢弃）、事项转只读（已有内容保留）；之后又被加回（本机拿到更高纪元的包裹）即自动解除。

  private ownMaxEpoch(matterId: string): number {
    return this.d.db.get<{ e: number | null }>(`SELECT MAX(epoch) AS e FROM matter_keys WHERE matter_id = ? AND wrapped_for = ?`, [matterId, this.own])?.e ?? 0;
  }

  private markRemoved(matterId: string): void {
    this.setKv(`removed:${matterId}`, JSON.stringify({ at: this.iso(), epoch: this.ownMaxEpoch(matterId) }));
  }

  // ─── 第 74 批（D-320；D-330 第 2 条）：中继说这个团队共享事项已删除（410 matter_deleted） ───
  // 410 带回负责人设备签名的删除声明：本机核验（签名、证书链到律所根、作者在其因果过去是链上负责人、事项编号一致；verifyDeleteStatement）——
  // 有效才记“负责人已删除”（永久）：本机不再收发这个事项（已出的段丢弃），事项转只读；本机已有内容保留，律师可以自己删本机副本。
  // 核验不过或没有声明（中继出错、被攻破，或改过的客户端删的）：只记“中软上的副本被异常删除（原因未确认）”——不转只读、不引导删副本，
  // 发件与取历史按可恢复退避重试（运营在 7 天内恢复后自动接着同步）；之后哪次收发成功即清掉这条记录。

  /** 记下中继说的删除；返回是否确认是负责人删的。 */
  private markDeleted(matterId: string, statement: string | null = null): boolean {
    // 本机自己删掉的事项（负责人这台电脑）：只停掉取历史，不记“负责人已删除”（那是同事一侧的说法与计数）
    if (this.lifecycle(matterId) === "purged") {
      this.d.db.run(`UPDATE relay_matters SET history_state = 'done', history_next_at = NULL WHERE matter_id = ?`, [matterId]);
      return true;
    }
    if (this.deletedByOwner(matterId)) return true;
    const check = verifyDeleteStatement(this.d, matterId, statement);
    if (!check.ok) {
      const prev = this.copyMissingOf(matterId);
      this.setKv(`delwarn:${matterId}`, JSON.stringify({ first_at: prev?.first_at ?? this.iso(), at: this.iso(), why: check.why, hits: (prev?.hits ?? 0) + 1 }));
      return false;
    }
    // V55 G0⑥：一位负责人单独删不掉团队事项——没有风控的确认记录，同事的电脑不执行
    if (this.d.deleteConfirmed && !this.d.deleteConfirmed(matterId, { member: check.member, at: check.at })) {
      const prev = this.copyMissingOf(matterId);
      this.setKv(`delwarn:${matterId}`, JSON.stringify({ first_at: prev?.first_at ?? this.iso(), at: this.iso(), why: "unconfirmed", hits: (prev?.hits ?? 0) + 1 }));
      return false;
    }
    this.setKv(`deleted:${matterId}`, JSON.stringify({ at: this.iso(), by: check.member, device: check.device, stated_at: check.at }));
    this.d.db.run(`DELETE FROM relay_kv WHERE k = ?`, [`delwarn:${matterId}`]);
    for (const t of ["relay_outbox", "relay_retry", "relay_blob_wait"]) this.d.db.run(`DELETE FROM ${t} WHERE matter_id = ?`, [matterId]);
    this.d.db.run(`UPDATE relay_matters SET history_state = 'done', history_next_at = NULL WHERE matter_id = ?`, [matterId]);
    return true;
  }

  private copyMissingOf(matterId: string): { first_at?: string; at?: string; why?: string; hits?: number } | null {
    try {
      return JSON.parse(this.kv(`delwarn:${matterId}`) ?? "null") as { first_at?: string; hits?: number } | null;
    } catch {
      return null;
    }
  }

  /** 负责人已删除这个团队共享事项（中继 410，且删除声明核验通过）。 */
  deletedByOwner(matterId: string): boolean {
    return !!this.kv(`deleted:${matterId}`);
  }

  /**
   * 第 74 批（D-330）：中软上的副本被异常删除（中继 410，删除声明核验不过或没有；原因未确认）——事项照常可写、不转只读，同步按退避重试。
   * 返回首次发现的时刻与原因代码（界面只用来判断有没有）；没有为 null。
   */
  relayCopyMissing(matterId: string): { first_at: string; why: string } | null {
    if (this.deletedByOwner(matterId)) return null;
    const w = this.copyMissingOf(matterId);
    return w ? { first_at: String(w.first_at ?? ""), why: String(w.why ?? "") } : null;
  }

  /** 这个事项又收发成功了（例如运营撤销了删除）：清掉“异常删除”的记录。 */
  private clearCopyMissing(matterId: string): void {
    this.d.db.run(`DELETE FROM relay_kv WHERE k = ?`, [`delwarn:${matterId}`]);
  }

  /** 本机已被负责人移出这个事项（据中继）；之后拿到更高纪元的包裹（又被加回）即不算。 */
  removedFrom(matterId: string): boolean {
    const raw = this.kv(`removed:${matterId}`);
    if (!raw) return false;
    let epoch = 0;
    try {
      epoch = Number((JSON.parse(raw) as { epoch?: unknown }).epoch) || 0;
    } catch {
      epoch = 0;
    }
    if (this.ownMaxEpoch(matterId) > epoch || this.isOwner(matterId)) {
      this.d.db.run(`DELETE FROM relay_kv WHERE k = ?`, [`removed:${matterId}`]);
      return false;
    }
    return true;
  }

  /**
   * 向中继核对本机还是不是这个事项的读者（界面打开事项成员页、刷新同步状态时；没记为移出的每个事项至多每 60 秒联网一次）：
   * 只对本机不是负责人、中继上已有的事项核；中继答“不是读者”即记为已被移出；答得上来即解除。连不上、不能收发时不改。
   */
  async probeRemoved(matterId: string): Promise<boolean> {
    // 已记为移出的不再联网核（又被加回由本机拿到更高纪元的包裹自动解除）；负责人、不能收发时不核
    if (this.removedFrom(matterId)) return true;
    if (this.deletedByOwner(matterId) || this.blocked() || this.isOwner(matterId)) return false;
    const known = this.d.db.get<{ history_cursor: number }>(`SELECT history_cursor FROM relay_matters WHERE matter_id = ? AND known = 1`, [matterId]);
    if (!known) return this.removedFrom(matterId);
    const last = this.probedAt.get(matterId) ?? 0;
    if (this.now() - last < (this.d.probeMinMs ?? 60_000)) return false;
    this.probedAt.set(matterId, this.now());
    try {
      await this.call({ step: "history", matter_id: matterId, since: 0 });
      this.d.db.run(`DELETE FROM relay_kv WHERE k = ?`, [`removed:${matterId}`]);
      return false;
    } catch (e) {
      if (e instanceof RelayError && e.code === "not_reader" && !this.isOwner(matterId)) this.markRemoved(matterId);
      // 第 74 批（D-320）：中继说已删除——核验删除声明（D-330）
      if (e instanceof RelayError && e.code === "matter_deleted") this.markDeleted(matterId, e.statement);
      return this.removedFrom(matterId);
    }
  }

  /** 不能收发的原因（null = 可以）。 */
  blocked(): string | null {
    if (this.closed) return "closed";
    if (!this.d.configured()) return "not_configured";
    if (!this.d.allowed()) return "not_allowed";
    if (this.d.exitMode()) return "exit_mode";
    return null;
  }

  private empty(reason?: string): RelayReport {
    return { ran: !reason, ...(reason ? { reason } : {}), exported: 0, uploaded: 0, downloaded: 0, applied: 0, held: 0, dropped: 0, errors: [] };
  }

  private async token(): Promise<string> {
    if (this.cred && this.cred.expiresAt - this.now() > 10 * 60_000) return this.cred.token;
    // 申领失败后 5 分钟内不再申领（复核 S11B-17：持续失败时不撞控制面的签发频率上限）
    if (this.now() < this.credFailUntil) throw new RelayError("credential_backoff");
    try {
      this.cred = await this.d.credential();
    } catch (e) {
      this.credFailUntil = this.now() + 5 * 60_000;
      this.credFailCode = `credential_${e instanceof Error ? e.message.replace(/[^a-z0-9_]/gi, "_").slice(0, 40) : "failed"}`;
      throw new RelayError(this.credFailCode);
    }
    this.credFailCode = null;
    return this.cred.token;
  }

  /** 发一个请求；非 2xx 与传输失败一律抛出代码（中继服务的错误代码原样，或闸门的原因）。 */
  private async call(req: RelayCall): Promise<{ json: any; bytes?: Buffer }> {
    const credential = await this.token();
    const r = await this.d.relay({ ...req, credential } as ShareRelayRequest);
    if (!r.ok) throw new RelayError(r.reason);
    if (r.status === 401) this.cred = null;
    if (r.status < 200 || r.status >= 300) {
      let code = `http_${r.status}`;
      let gen: number | null = null;
      let instance: string | null = null;
      let statement: string | null = null;
      try {
        const j = JSON.parse(r.body);
        if (typeof j?.error === "string" && /^[a-z0-9_]{1,60}$/.test(j.error)) code = j.error;
        if (Number.isSafeInteger(j?.gen) && j.gen >= 0) gen = j.gen;
        if (typeof j?.instance === "string" && /^[0-9a-f]{24}$/.test(j.instance)) instance = j.instance;
        if (code === "matter_deleted" && typeof j?.statement === "string" && j.statement.length <= DELETE_STATEMENT_MAX) statement = j.statement;
      } catch {
        // 不是 JSON：按状态码
      }
      const err = new RelayError(code, gen, instance);
      err.statement = statement;
      throw err;
    }
    if (r.body_b64 !== undefined) return { json: null, bytes: Buffer.from(r.body_b64, "base64") };
    try {
      return { json: JSON.parse(r.body) };
    } catch {
      throw new RelayError("relay_bad_json");
    }
  }

  /** 发件与收件分别记结果（复核 S11B-04：一方空转成功不冲掉另一方的失败）。 */
  private noteResult(phase: "push" | "pull", report: RelayReport): void {
    const at = this.iso();
    if (report.errors.length === 0) {
      this.setKv(`${phase}_last_ok_at`, at);
      // 仍有段在退避或卡住：保留最近的原因，不被空转的成功清掉（第二轮复核 S11B-23①）
      const waiting = phase === "push" ? this.d.db.get<{ last_error: string }>(`SELECT last_error FROM relay_outbox ORDER BY updated_at DESC LIMIT 1`, [])?.last_error : undefined;
      this.setKv(`${phase}_last_error`, waiting ?? "");
    } else {
      this.setKv(`${phase}_last_error`, report.errors[0]!);
      this.setKv(`${phase}_last_error_at`, at);
    }
    if (report.dropped > 0) this.setKv("dropped_total", String((Number(this.kv("dropped_total")) || 0) + report.dropped));
  }

  private isOwner(matterId: string): boolean {
    return !!this.d.db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND matter_role = 'owner' AND removed_at IS NULL`, [
      matterId,
      this.d.keyctx.device.cert.memberId,
    ]);
  }
  private lifecycle(matterId: string): string | undefined {
    return this.d.db.get<{ lifecycle: string }>(`SELECT lifecycle FROM matters WHERE matter_id = ?`, [matterId])?.lifecycle;
  }
  private noteMatter(matterId: string, fields: { known?: boolean; uploaded?: boolean; controller?: unknown }): void {
    const at = this.iso();
    if (typeof fields.controller === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(fields.controller)) {
      this.d.db.run(`INSERT OR IGNORE INTO relay_matters (matter_id, first_seen_at) VALUES (?,?)`, [matterId, at]);
      this.d.db.run(`UPDATE relay_matters SET controller = ? WHERE matter_id = ?`, [fields.controller, matterId]);
    }
    this.d.db.run(`INSERT OR IGNORE INTO relay_matters (matter_id, first_seen_at) VALUES (?,?)`, [matterId, at]);
    if (fields.known) this.d.db.run(`UPDATE relay_matters SET known = 1, known_at = ? WHERE matter_id = ?`, [at, matterId]);
    if (fields.uploaded) this.d.db.run(`UPDATE relay_matters SET uploaded_at = ?, known = 1, known_at = ? WHERE matter_id = ?`, [at, at, matterId]);
  }

  /**
   * 中继告知的重置代数（第四轮复核 S11B-36/37：重置由中继确定地告知，不靠取历史时碰上“事项不存在”猜）。
   * 与本机记下的不同（变大：运营重置；变小：租户被整体删除后重新开通、中继从备份恢复——第五轮复核 S11A-45/S11B-43）：
   * 本机曾经收发过该事项（登记成功过、或已知中继上有它、或有导出水位）即按重置处理，返回 true；本机从没收发过只记下代数。
   */
  private noteGen(matterId: string, gen: unknown): boolean {
    if (!Number.isSafeInteger(gen) || (gen as number) < 0) return false;
    const row = this.d.db.get<{ gen: number; uploaded_at: string | null; known: number }>(`SELECT gen, uploaded_at, known FROM relay_matters WHERE matter_id = ?`, [matterId]);
    if (row ? gen === row.gen : gen === 0) return false;
    const had = !!row && (!!row.uploaded_at || row.known === 1 || !!this.d.db.get(`SELECT 1 AS x FROM relay_export_state WHERE matter_id = ?`, [matterId]));
    this.d.db.run(`INSERT OR IGNORE INTO relay_matters (matter_id, first_seen_at) VALUES (?,?)`, [matterId, this.iso()]);
    this.d.db.run(`UPDATE relay_matters SET gen = ? WHERE matter_id = ?`, [gen, matterId]);
    if (!had) return false;
    this.resetMatter(matterId);
    return true;
  }

  /**
   * 中继上的事项被重置（或中继重建）：清掉导出水位、标记本机写入的行全量重发（第四轮复核 S11A-36）、删掉发件目录里该事项尚未登记的段
   * （全量重发会包含它们，复核 S11A-37）、重取历史；取回中的旧段记录一并清掉（中继上已没有）。
   */
  private resetMatter(matterId: string, scanOutbox = true): void {
    this.resetsSeen += 1;
    this.d.db.run(`DELETE FROM relay_export_state WHERE matter_id = ?`, [matterId]);
    this.d.db.run(
      `UPDATE relay_matters SET resend_full = 1, known = 0, uploaded_at = NULL, controller = NULL, history_state = 'pending', history_cursor = 0, history_next_at = NULL, history_attempts = 0 WHERE matter_id = ?`,
      [matterId],
    );
    for (const t of ["relay_outbox", "relay_retry", "relay_blob_wait"]) this.d.db.run(`DELETE FROM ${t} WHERE matter_id = ?`, [matterId]);
    this.d.db.run(`DELETE FROM relay_kv WHERE k = ?`, [`chain:${matterId}`]);
    if (scanOutbox) for (const c of scanSegments(this.outbox, this.d.tenantId).candidates) if (parseSegment(c.content)?.header.matter_id === matterId) rmSync(c.path, { force: true });
  }

  // ─── 发件 ───

  /** 导出并上传（单飞）。 */
  push(force = false): Promise<RelayReport> {
    // 手动“立即同步”遇到后台发件正在进行：等它结束后再强制跑一次（第三轮复核 S11B-33b）
    if (this.pushing && force) return this.pushing.then(() => this.push(true));
    if (this.pushing) return this.pushing;
    this.pushing = this.doPush(force).finally(() => {
      this.pushing = null;
    });
    return this.pushing;
  }

  /** force = 手动“立即同步”：退避中与卡住的段也立即再试一次（第二轮复核 S11B-23②）。 */
  private async doPush(force = false): Promise<RelayReport> {
    const why = this.blocked();
    if (why) return this.empty(why);
    const report = this.empty();
    // 第 74 批（D-320）：排队中的“删除中软上的副本”先试
    try {
      await this.retryRemoteDeletes(force);
    } catch {
      // 下一轮再试
    }
    try {
      const ex = syncExport(this.d, {
        shareDir: this.outbox,
        medium: "relay",
        ...(this.d.partBytes ? { partBytes: this.d.partBytes } : {}),
        ...(this.d.partBlobBytes ? { partBlobBytes: this.d.partBlobBytes } : {}),
        // 非负责人第一次导出的起点：本机第一次收到该事项（经中继或共享文件夹，取较早者）——之后本机写入的照常发出
        // （第二轮复核 S11B-22：先经共享文件夹、后开中继的事项，开启前写入、尚未送到负责人的改动也发出；收到过的行按摘要不回传）
        relayJoinedAt: (mid) => {
          const seen = this.d.db.get<{ a: string | null }>(`SELECT MIN(applied_at) AS a FROM sync_segments_seen WHERE matter_id = ?`, [mid])?.a ?? null;
          const relay = this.d.db.get<{ first_seen_at: string }>(`SELECT first_seen_at FROM relay_matters WHERE matter_id = ? AND known = 1`, [mid])?.first_seen_at ?? null;
          return [seen, relay].filter((x): x is string => !!x).sort()[0] ?? null;
        },
        skipMatter: (mid) => this.readonlyHeld(mid),
        relayFullResend: (mid) => !!this.d.db.get(`SELECT 1 AS x FROM relay_matters WHERE matter_id = ? AND resend_full = 1`, [mid]),
      });
      report.exported = ex.segments.length;
      // 成员链自动处置失败如实记下（第三轮复核 S12B-40：原先只在返回值里，后台同步丢掉）
      this.setKv("chain_last_error", ex.chainErrors[0] ?? "");
    } catch {
      // 导出失败（磁盘满、读块失败等）也如实记下（复核 S11B-04②）
      report.errors.push("export_failed");
    }
    const { candidates } = scanSegments(this.outbox, this.d.tenantId);
    const segs = candidates
      .map((c) => ({ path: c.path, content: c.content, seg: parseSegment(c.content) }))
      .sort(
        (a, b) =>
          (a.seg?.header.from_lamport ?? 0) - (b.seg?.header.from_lamport ?? 0) || (a.seg?.header.segment_id ?? a.path).localeCompare(b.seg?.header.segment_id ?? b.path),
      );
    // 本轮发件中发现被重置的事项：剩下的段已随重置删除，下一轮全量重发
    const resetNow = new Set<string>();
    const chainRetried = new Set<string>();
    const chainAfter = new Set<string>();
    for (const c of segs) {
      const seg = c.seg;
      if (seg && resetNow.has(seg.header.matter_id)) continue;
      // 收件可能在这一轮发件之前或期间发现了重置并删掉了这一段（第五轮复核 S11B-42）
      if (!existsSync(c.path)) continue;
      let genAtStart = 0;
      let instanceAtStart = "";
      if (!seg || seg.header.device_id !== this.own || !ownedBy(seg.header.segment_id, this.own)) {
        rmSync(c.path, { force: true });
        continue;
      }
      const mid = seg.header.matter_id;
      const sid = seg.header.segment_id;
      // 第 73 批（P2-2）：已被负责人移出的事项不再发出（中继也不会收），段丢弃、不再无限重试；第 74 批：负责人已删除的同样
      if (this.removedFrom(mid) || this.deletedByOwner(mid)) {
        rmSync(c.path, { force: true });
        this.d.db.run(`DELETE FROM relay_outbox WHERE segment_id = ?`, [sid]);
        report.dropped += 1;
        continue;
      }
      const st = this.d.db.get<{ state: string; next_at: string | null; attempts: number }>(`SELECT state, next_at, attempts FROM relay_outbox WHERE segment_id = ?`, [sid]);
      // 卡住的每 6 小时再试一次（中继状态可能已由运营修复，复核 S11A-21）；可恢复的按退避时刻
      if (!force && st?.next_at && st.next_at > this.iso()) continue;
      // 已删除的事项、本机已不持钥的：不再发出（删除时也会清理发件目录）
      const lc = this.lifecycle(mid);
      const rows = lc && lc !== "purged" ? openSegmentRows(this.d, seg) : null;
      if (!rows) {
        rmSync(c.path, { force: true });
        this.d.db.run(`DELETE FROM relay_outbox WHERE segment_id = ?`, [sid]);
        continue;
      }
      try {
        // 非负责人的设备：等负责人先在中继上登记该事项（中继上第一个登记者成为控制成员）；确认超过 1 小时即重新确认
        // （运营按事项重置后不能让非负责人抢先登记，复核 S11A-21）
        if (!this.isOwner(mid) && !this.d.db.get(`SELECT 1 AS x FROM relay_matters WHERE matter_id = ? AND known = 1 AND known_at > ?`, [mid, this.iso(this.now() - 3600_000)])) {
          try {
            const h = await this.call({ step: "history", matter_id: mid, since: 0 });
            if (this.noteGen(mid, h.json?.gen)) {
              resetNow.add(mid);
              continue;
            }
            this.noteMatter(mid, { known: true, controller: h.json?.controller });
          } catch (e) {
            if (e instanceof RelayError && e.code === "matter_unknown") {
              if (this.noteGen(mid, e.gen)) {
                resetNow.add(mid);
                continue;
              }
              throw new RelayError("waiting_for_owner");
            }
            if (!(e instanceof RelayError && e.code === "not_reader")) throw e;
          }
        }
        // 登记带的重置代数取上传之前的值（非负责人的确认之后，第六轮复核 S11B-51a）：上传期间收件发现重置、改了本机代数，
        // 这一段仍按旧代数登记、被中继拒收（不借新代数抢先成为控制成员，第五轮复核 S11B-42）
        genAtStart = this.d.db.get<{ gen: number }>(`SELECT gen FROM relay_matters WHERE matter_id = ?`, [mid])?.gen ?? 0;
        // 实例编号同样在上传之前读（第七轮复核 S11B-53：上传期间收件发现中继重建、改了本机编号，这一段仍按旧编号登记、被拒收）
        instanceAtStart = this.kv("instance") ?? "";
        const readers = readersOf(seg, this.own, this.d.db);
        if (readers.length > MAX_READERS) throw new RelayError("too_many_readers");
        const blobs: { rel: string; parts: { cid: string; bytes: Buffer }[] }[] = [];
        let blobChunkCount = 0;
        for (const r of rows) {
          if (r.t !== RELAY_BLOB_TABLE) continue;
          const ref = r.row as unknown as RelayBlobRef;
          const env = readFileSync(join(this.d.blobs.dir, ...r.pk.split("/")));
          if (sha256Hex(env) !== ref.sha256) {
            const err = new RelayError("local_blob_changed");
            err.local = true;
            throw err;
          }
          // 单份材料超过中继“每设备未登记字节”上限（缺省 2 GiB）登记不上：直接标卡住并显示（第三轮复核 S11B-33a；分块续传在 G1）
          if (env.length > RELAY_SINGLE_BLOB_MAX) throw new RelayError("segment_too_large");
          const parts = relayChunks(env);
          blobChunkCount += parts.length;
          if (blobChunkCount > MAX_BLOB_CHUNKS) throw new RelayError("segment_too_large");
          blobs.push({ rel: r.pk, parts });
        }
        const bytes = Buffer.from(c.content, "utf8");
        const segParts = relayChunks(bytes);
        if (segParts.length > MAX_SEGMENT_CHUNKS) throw new RelayError("segment_too_large");
        // 上传任何块之前就记下“中继上可能有本事项副本”（复核 S11B-07：删除回执不漏报）
        this.noteMatter(mid, {});
        // V55 §8：先交链、再推段（链没变就不交；交不上不拦，见 pushChain）。
        // 例外：链上本人刚变成不能写（交出负责人后把自己降为只看）——中继一见到这条就不再收本机的段，而这条事件正在要发的段里：先发完段、再交链
        if (this.chainWritable(mid)) await this.pushChain(mid);
        else chainAfter.add(mid);
        for (const b of blobs) await this.upload(mid, b.parts);
        await this.upload(mid, segParts);
        // 登记前复查：事项在上传期间被删除即不登记
        if (this.lifecycle(mid) === "purged") throw new RelayError("matter_purged");
        const committed = await this.call({
          step: "commit",
          matter_id: mid,
          segment_id: sid,
          sha256: sha256Hex(bytes),
          size: bytes.length,
          chunks: segParts.map((p) => p.cid),
          blob_chunks: [...new Set(blobs.flatMap((b) => b.parts.map((p) => p.cid)))],
          epoch: seg.header.key_epoch,
          readers,
          gen: genAtStart,
          instance: instanceAtStart,
        });
        rmSync(c.path, { force: true });
        this.d.db.run(`DELETE FROM relay_outbox WHERE segment_id = ?`, [sid]);
        report.uploaded += 1;
        // 登记回复带的重置代数变大：本机上一次登记之后中继上的事项被重置过——这一段登记成了新事项的第一段，本机写入的全量重发
        this.noteMatter(mid, { uploaded: true, controller: committed.json?.controller });
        this.clearCopyMissing(mid);
      } catch (e) {
        const code = e instanceof RelayError ? e.code : "relay_push_failed";
        // 中继上的事项在本机上次收发之后被重置过：按重置处理（本机写入的全量重发、非负责人重新等负责人登记），不算错误
        if (code === "matter_reset" && e instanceof RelayError) {
          if (this.noteGen(mid, e.gen)) resetNow.add(mid);
          continue;
        }
        // 中继重建过（实例编号变了）：按重建处理——各事项本机写入的全量重发、非负责人重新等负责人登记（第六轮复核 S11B-50），本轮不再发
        if (code === "relay_rebuilt" && e instanceof RelayError) {
          this.checkInstance(e.instance);
          break;
        }
        // 第 74 批（D-320）：负责人已删除这个事项（删除声明核验通过）——记下、这一段丢弃、不再重试；
        // D-330：声明核验不过或没有——“异常删除”，这一段留着按可恢复退避（运营 7 天内恢复后接着发）
        let failure = code;
        // V55 §8：负责人把本人改成了只看，本机改之前写的、还没发出的内容中继不再收——不算错误：收回这一段、退回水位，改回能写之后照常发出
        if (code === "matter_role_readonly" && !this.chainWritable(mid)) {
          rmSync(c.path, { force: true });
          this.d.db.run(`DELETE FROM relay_outbox WHERE segment_id = ?`, [sid]);
          this.rewindExport(mid, rows);
          this.setKv(`readonly:${mid}`, this.chainDigest(this.chainRows(mid)));
          chainAfter.delete(mid);
          continue;
        }
        // V55 §8：中继按链核对说没有资格、或还没见到新的链头——补交一次链再试；交了仍不行就是本机确实没有资格（卡住并如实显示）
        if (CHAIN_CODES.has(code) && !chainRetried.has(mid)) {
          chainRetried.add(mid);
          if ((await this.pushChain(mid, true).catch(() => null)) === "sent" && st?.state !== "stuck") {
            this.d.db.run(
              `INSERT INTO relay_outbox (segment_id, matter_id, state, attempts, next_at, last_error, updated_at) VALUES (?,?,'retry',?,?,?,?)
               ON CONFLICT(segment_id) DO UPDATE SET state = 'stuck', attempts = excluded.attempts, next_at = excluded.next_at, last_error = excluded.last_error, updated_at = excluded.updated_at`,
              [sid, mid, (st?.attempts ?? 0) + 1, this.iso(), code, this.iso()],
            );
            report.errors.push(code);
            continue;
          }
        }
        if (code === "matter_deleted") {
          if (this.markDeleted(mid, e instanceof RelayError ? e.statement : null)) {
            rmSync(c.path, { force: true });
            this.d.db.run(`DELETE FROM relay_outbox WHERE segment_id = ?`, [sid]);
            report.errors.push("matter_deleted_by_owner");
            report.dropped += 1;
            continue;
          }
          failure = RELAY_COPY_MISSING;
        }
        report.errors.push(failure);
        if (transportFailure(code)) break;
        if (code === "matter_purged") {
          rmSync(c.path, { force: true });
          continue;
        }
        // 中继说本机不是读者，而本机仍是该事项的在册成员：中继上的事项状态异常（例如被抢先登记），留着、标为卡住待运营处理
        // （复核 S11A-21：不丢弃，处理后自动重发）；本机已被移出的才丢弃
        const stillMember = !!this.d.db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [mid, this.d.keyctx.device.cert.memberId]);
        // 第 73 批（P2-2）：本机不是负责人而中继说不是读者——负责人已把本机移出（移出事件本机读不到）：记下、这一段丢弃、不再重试
        if (code === "not_reader" && stillMember && !this.isOwner(mid)) {
          this.markRemoved(mid);
          rmSync(c.path, { force: true });
          this.d.db.run(`DELETE FROM relay_outbox WHERE segment_id = ?`, [sid]);
          report.errors.pop();
          report.errors.push("removed_from_matter");
          report.dropped += 1;
          continue;
        }
        if (code === "not_reader" && stillMember) {
          this.d.db.run(
            `INSERT INTO relay_outbox (segment_id, matter_id, state, attempts, next_at, last_error, updated_at) VALUES (?,?,'stuck',?,?,?,?)
             ON CONFLICT(segment_id) DO UPDATE SET state = 'stuck', attempts = excluded.attempts, next_at = excluded.next_at, last_error = excluded.last_error, updated_at = excluded.updated_at`,
            [sid, mid, (st?.attempts ?? 0) + 1, this.iso(this.now() + 6 * 3600_000), "relay_matter_conflict", this.iso()],
          );
          report.errors.pop();
          report.errors.push("relay_matter_conflict");
          continue;
        }
        // 段引用的材料块在本机已被重封（第四轮复核 S12B-51：成员链的纪元改变后导出前按段的纪元重封）：这一段作废，
        // 退回导出水位、下一次按新的块重新出段（否则每次上传都报 local_blob_changed、无限重试）
        if (code === "local_blob_changed" && e instanceof RelayError && e.local) {
          rmSync(c.path, { force: true });
          this.d.db.run(`DELETE FROM relay_outbox WHERE segment_id = ?`, [sid]);
          this.rewindExport(mid, rows);
          report.errors.pop();
          continue;
        }
        // 中继说本机控制成员过期（本机以为自己是控制成员，提升纪元却被拒）：清掉、重取历史得知新的控制成员（第四轮复核 S12A-12）
        // 至多每 10 分钟一次（第五轮复核 S12A-29：中继反复回这个代码不能让本机反复从头重取历史）
        const lastRefresh = Number(this.kv(`ctl_refresh_${mid}`)) || 0;
        if (code === "epoch_not_established" && this.controllerOf(mid) === this.d.keyctx.device.cert.memberId && this.now() - lastRefresh > 600_000) {
          this.setKv(`ctl_refresh_${mid}`, String(this.now()));
          this.d.db.run(`UPDATE relay_matters SET controller = NULL, known = 1 WHERE matter_id = ?`, [mid]);
          this.refetchHistory(mid);
        }
        // 本机已不是该事项的读者（被移出）：这一段发不出去，丢弃并计数
        if (code === "not_reader") {
          rmSync(c.path, { force: true });
          this.d.db.run(`DELETE FROM relay_outbox WHERE segment_id = ?`, [sid]);
          report.dropped += 1;
          continue;
        }
        const attempts = (st?.attempts ?? 0) + 1;
        // 等负责人的纪元先到：多次仍不到即标卡住并如实显示（第二轮复核 S11B-19：非控制成员的轮换永远等不到）
        const recoverable = recoverablePush(failure) && !(failure === "epoch_not_established" && attempts >= 8);
        const next = this.iso(this.now() + (recoverable ? Math.min(60_000 * 2 ** (attempts - 1), 3600_000) : 6 * 3600_000));
        this.d.db.run(
          `INSERT INTO relay_outbox (segment_id, matter_id, state, attempts, next_at, last_error, updated_at) VALUES (?,?,?,?,?,?,?)
           ON CONFLICT(segment_id) DO UPDATE SET state = excluded.state, attempts = excluded.attempts, next_at = excluded.next_at, last_error = excluded.last_error, updated_at = excluded.updated_at`,
          [sid, mid, recoverable ? "retry" : "stuck", attempts, next, failure, this.iso()],
        );
      }
    }
    for (const mid of chainAfter) await this.pushChain(mid).catch(() => undefined);
    this.noteResult("push", report);
    return report;
  }

  // ─── V55 §8：成员链上交（中继按链上的在册成员核对写入、提升纪元与删除） ───

  /**
   * 把本机的成员链交给中继（只交变化之后的；force = 不管变没变都交）。返回是否真的交了。
   * 旧中继不支持、链交不上（例如有待定的事件）都不拦发件——中继对没有链的事项照旧规则；连不上照常抛出。
   */
  async pushChain(mid: string, force = false): Promise<"sent" | "unchanged" | "unsupported" | { error: string }> {
    if (!hasChain(this.d.db, mid)) return "unsupported";
    return this.sendChain(mid, this.chainRows(mid), force);
  }
  /** 退回导出水位：这一段里的行下次重新出段。 */
  private rewindExport(mid: string, rows: { row: unknown }[] | null): void {
    // 退到这一段里最早一行的时刻（第五轮复核 S12B-55：原先退到段的生成时刻，段里的行永远不再发出）；读不出段体则全量
    const times = (rows ?? [])
      .map((r) => (r.row as { created_at?: unknown; updated_at?: unknown }).created_at ?? (r.row as { updated_at?: unknown }).updated_at)
      .filter((t): t is string => typeof t === "string" && Number.isFinite(Date.parse(t)))
      .map((t) => new Date(t).toISOString())
      .sort();
    const to = times[0] ? new Date(Date.parse(times[0]) - 1).toISOString() : "0000";
    this.d.db.run(`UPDATE relay_export_state SET last_export_at = ?, last_always_digest = NULL WHERE matter_id = ? AND last_export_at > ?`, [to, mid, to]);
  }
  /** 链上本人现在是只看、且中继已经按这条链拒收过：不再出段（改回能写之后，水位之后的内容照常发出）。 */
  private readonlyHeld(mid: string): boolean {
    const held = this.kv(`readonly:${mid}`);
    return !!held && held === this.chainDigest(this.chainRows(mid)) && !this.chainWritable(mid);
  }
  private chainDigest(rows: readonly ChainRow[]): string {
    return sha256Hex(Buffer.from([...rows.map((r) => r.event_id)].sort().join("\n"), "utf8"));
  }
  private chainWritable(mid: string): boolean {
    if (!hasChain(this.d.db, mid)) return true;
    const role = chainView(this.d, mid).members.get(this.d.keyctx.device.cert.memberId)?.role ?? null;
    return role !== null && role !== "viewer";
  }
  private chainRows(mid: string): ChainRow[] {
    return exportEventRows(this.d, mid)
      .filter((r) => (JSON.parse(r.payload) as { kind?: string }).kind !== "deleted")
      .map((r) => ({ event_id: r.event_id, payload: r.payload, sig: r.sig, author_cert: r.author_cert }));
  }
  /**
   * 删除事项前（本机擦除会删掉成员链）把要交的链先留下：中继按链核对删除声明，离线删除、之后再补发时也交得上。
   * 只有编号、角色、设备编号与公钥，不含事项名与内容；删成后清掉。
   */
  stashChain(mid: string): void {
    if (hasChain(this.d.db, mid)) this.setKv(`rdelchain:${mid}`, JSON.stringify(this.chainRows(mid)));
  }
  private async sendChain(mid: string, rows: ChainRow[], force: boolean): Promise<"sent" | "unchanged" | "unsupported" | { error: string }> {
    if (!(await (this.d.chainSupported?.() ?? Promise.resolve(false)).catch(() => false))) return "unsupported";
    if (rows.length === 0) return "unchanged";
    const digest = this.chainDigest(rows);
    if (!force && this.kv(`chain:${mid}`) === digest) return "unchanged";
    let rejected = 0;
    let established = true;
    try {
      // 每次至多 500 行、约 1.5 MiB；按逻辑时钟排好分批（exportEventRows 已按 lamport 排序）
      for (let i = 0; i < rows.length; ) {
        const batch: typeof rows = [];
        let n = 0;
        while (i < rows.length && batch.length < 500 && (batch.length === 0 || n + rows[i]!.payload.length + rows[i]!.author_cert.length < 1.5 * 1024 * 1024)) {
          n += rows[i]!.payload.length + rows[i]!.author_cert.length;
          batch.push(rows[i++]!);
        }
        const { json } = await this.call({ step: "chain", matter_id: mid, rows: batch });
        established = json?.established !== false;
        // 核不过的行中继逐行丢弃：记条数，不整批重试
        if (Array.isArray(json?.rejected) && json.rejected.length > 0) rejected += json.rejected.length;
      }
    } catch (e) {
      const code = e instanceof RelayError ? e.code : "relay_chain_failed";
      if (transportFailure(code)) throw e;
      this.setKv(`chainerr:${mid}`, JSON.stringify({ at: this.iso(), code }));
      return { error: code };
    }
    if (rejected > 0) slog.event("KERNEL_RELAY_CHAIN_REJECTED", { count: rejected });
    // 整条交完中继仍说没立起来：不当作交成，下次照旧重交
    if (!established) {
      this.setKv(`chainerr:${mid}`, JSON.stringify({ at: this.iso(), code: "chain_not_established" }));
      return { error: "chain_not_established" };
    }
    this.setKv(`chain:${mid}`, digest);
    this.d.db.run(`DELETE FROM relay_kv WHERE k = ?`, [`chainerr:${mid}`]);
    return "sent";
  }

  /** 查缺并上传缺的块。 */
  private async upload(mid: string, parts: { cid: string; bytes: Buffer }[]): Promise<void> {
    const uniq = new Map(parts.map((p) => [p.cid, p.bytes]));
    const cids = [...uniq.keys()];
    for (let i = 0; i < cids.length; i += 512) {
      const { json } = await this.call({ step: "have", matter_id: mid, cids: cids.slice(i, i + 512) });
      const missing = Array.isArray(json?.missing) ? (json.missing as unknown[]).filter((x): x is string => typeof x === "string" && uniq.has(x)) : [];
      for (const cid of missing) await this.call({ step: "put_chunk", matter_id: mid, cid, body_b64: uniq.get(cid)!.toString("base64") });
    }
  }

  // ─── 收件 ───

  /** 取回并摄取；wait = 先长轮询等“有新段”（不在锁里等，手动同步不必等它）。 */
  pull(wait = false): Promise<RelayReport> {
    if (!wait) return this.serial(() => this.doPull());
    if (this.waiting) return this.waiting;
    this.waiting = this.waitThenPull().finally(() => {
      this.waiting = null;
    });
    return this.waiting;
  }

  private async waitThenPull(): Promise<RelayReport> {
    const why = this.blocked();
    if (why) return this.empty(why);
    let woke = true;
    const t0 = Date.now();
    try {
      const { json } = await this.call({ step: "changes", since: Number(this.kv("feed_cursor") ?? "0") || 0, wait: true });
      woke = (Array.isArray(json?.items) && json.items.length > 0) || json?.more === true || (typeof json?.instance === "string" && json.instance !== this.kv("instance"));
    } catch (e) {
      const code = e instanceof RelayError ? e.code : "relay_pull_failed";
      if (code !== "cursor_invalid") {
        const r = this.empty();
        r.errors.push(code);
        this.noteResult("pull", r);
        return r;
      }
    }
    // 醒来没有新段：只在到了重试时刻时做完整收件（复核 S11B-11）；连得上就算一次成功的收取（不清除已记的失败原因）
    if (!woke && this.now() - this.lastFullPull < FULL_PULL_EVERY_MS) {
      this.setKv("pull_last_ok_at", this.iso());
      // 长轮询立即返回又没有新段（中继挂起数已满等）：告诉巡检多等一会儿，不空转（第二轮复核 S11B-27d）
      return { ...this.empty(), ...(Date.now() - t0 < 1_000 ? { reason: "idle_fast" } : {}) };
    }
    return this.serial(() => this.doPull());
  }

  /** 收件串行执行（后台巡检与手动同步不并发处理同一批收件）。 */
  private serial(fn: () => Promise<RelayReport>): Promise<RelayReport> {
    const run = this.pullChain.then(fn, fn);
    this.pullChain = run.catch(() => undefined);
    return run;
  }

  private async doPull(): Promise<RelayReport> {
    const why = this.blocked();
    if (why) return this.empty(why);
    this.lastFullPull = this.now();
    const report = this.empty();
    try {
      await this.retryDue(report);
      await this.pullFeed(report);
      await this.pullHistories(report);
    } catch (e) {
      report.errors.push(e instanceof RelayError ? e.code : "relay_pull_failed");
    }
    try {
      this.processInbox(report);
      await this.fetchBlobs(report);
    } catch (e) {
      report.errors.push(e instanceof RelayError ? e.code : "relay_blob_failed");
    }
    // 取块失败不妨碍已备齐的段摄取（第二轮复核 S11B-27b）
    try {
      this.importReady(report);
    } catch (e) {
      report.errors.push(e instanceof RelayError ? e.code : "relay_import_failed");
    }
    this.noteResult("pull", report);
    await this.noteRekeyNeeded().catch(() => undefined);
    if (report.applied > 0) this.d.onApplied?.(report.applied);
    return report;
  }

  /** V55 §7：每 6 小时问一次哪些事项该换新密钥，存本机给“本所”页显示；轮换仍由现有的自动处置做，这里只是让漏掉的看得见。 */
  private async noteRekeyNeeded(): Promise<void> {
    const prev = this.kv("rekey_needed");
    if (prev && this.now() - Date.parse((JSON.parse(prev) as { at: string }).at) < 6 * 3600_000) return;
    if (!(await (this.d.chainSupported?.() ?? Promise.resolve(false)).catch(() => false))) return;
    const { json } = await this.call({ step: "rekey_needed" });
    const ids = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string").slice(0, 500) : []);
    const matters = (Array.isArray(json?.matters) ? (json.matters as Record<string, unknown>[]) : [])
      .filter((m) => typeof m?.matter_id === "string" && MATTER_ID_RE.test(m.matter_id))
      .slice(0, 2000)
      .map((m) => ({ matter_id: m.matter_id as string, members: ids(m.members), devices: ids(m.devices) }));
    this.setKv("rekey_needed", JSON.stringify({ at: this.iso(), matters }));
  }

  /** 中继实例编号变化（重建、迁移）：从头再取，各事项重取历史（复核 S11B-13）。 */
  private checkInstance(inst: unknown): boolean {
    if (typeof inst !== "string" || !/^[0-9a-f]{24}$/.test(inst)) return false;
    const prev = this.kv("instance");
    if (prev === inst) return false;
    this.setKv("instance", inst);
    if (prev === null) return false;
    this.setKv("feed_cursor", "0");
    // 中继重建：各设备把本机写入的行全量重发（第二轮复核 S11B-27a、第四轮 S11A-36；收到过的行仍不回传）；重置代数从头算
    for (const m of this.d.db.all<{ matter_id: string }>(`SELECT matter_id FROM relay_matters`, [])) this.resetMatter(m.matter_id, false);
    // 发件目录整体清一次（第五轮复核 S11B-45a：不逐事项各扫一遍）
    for (const c of scanSegments(this.outbox, this.d.tenantId).candidates) rmSync(c.path, { force: true });
    this.d.db.run(`UPDATE relay_matters SET gen = 0`, []);
    this.d.db.run(`DELETE FROM relay_export_state`, []);
    return true;
  }

  private async pullFeed(report: RelayReport): Promise<void> {
    let cursor = Number(this.kv("feed_cursor") ?? "0") || 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      let res: { json: any };
      try {
        res = await this.call({ step: "changes", since: cursor, wait: false });
      } catch (e) {
        // 中继上的记录比本机游标少（中继重建或律所数据被整体删除）：从头再取（已摄取的段按编号跳过）
        if (e instanceof RelayError && e.code === "cursor_invalid" && cursor > 0) {
          cursor = 0;
          this.setKv("feed_cursor", "0");
          continue;
        }
        throw e;
      }
      if (this.checkInstance(res.json?.instance)) {
        cursor = 0;
        continue;
      }
      for (const it of Array.isArray(res.json?.items) ? (res.json.items as unknown[]) : []) {
        const mid = String((it as any)?.matter_id ?? "");
        // 中继给的事项编号先核对格式（复核 S11A-11）
        if (!MATTER_ID_RE.test(mid)) {
          report.dropped += 1;
          continue;
        }
        // 新登记的段属于重置后的事项：本机曾收发过的按重置处理（第四轮复核 S11B-36：非负责人不必等自己的定期核对）
        this.noteGen(mid, (it as any)?.gen);
        this.noteMatter(mid, { known: true });
        await this.fetchOrPark(it, report);
      }
      const next = Number(res.json?.next);
      if (Number.isSafeInteger(next) && next >= cursor) {
        cursor = next;
        this.setKv("feed_cursor", String(cursor));
      }
      if (res.json?.more !== true) break;
    }
  }

  /** 取历史：按事项隔离错误（复核 S11B-06③）；不是读者的记为暂缓、退避重试，不当作完成（复核 S11A-11）。 */
  private async pullHistories(report: RelayReport): Promise<void> {
    // 每 6 小时把各事项从本机游标起核对一次（只取游标之后的登记，代价与新段数成正比；第四轮复核 S11B-40a）：
    // 没有人再发件时也能从“事项不存在 + 重置代数”发现运营重置（第三轮复核 S11A-30）
    const last = Date.parse(this.kv("history_recheck_at") ?? "") || 0;
    if (this.now() - last > 6 * 3600_000) {
      this.d.db.run(`UPDATE relay_matters SET history_state = 'pending', history_next_at = NULL WHERE history_state = 'done'`, []);
      this.setKv("history_recheck_at", this.iso());
    }
    for (const m of this.d.db.all<{ matter_id: string; history_cursor: number; history_attempts: number }>(
      `SELECT matter_id, history_cursor, history_attempts FROM relay_matters WHERE history_state != 'done' AND (history_next_at IS NULL OR history_next_at <= ?)`,
      [this.iso()],
    )) {
      if (this.deletedByOwner(m.matter_id)) {
        this.d.db.run(`UPDATE relay_matters SET history_state = 'done' WHERE matter_id = ?`, [m.matter_id]);
        continue;
      }
      if (!MATTER_ID_RE.test(m.matter_id)) {
        this.d.db.run(`DELETE FROM relay_matters WHERE matter_id = ? AND uploaded_at IS NULL`, [m.matter_id]);
        continue;
      }
      try {
        await this.fetchHistory(m.matter_id, m.history_cursor, report);
      } catch (e) {
        const code = e instanceof RelayError ? e.code : "relay_history_failed";
        if (transportFailure(code)) throw e;
        // 第 74 批（D-320）：负责人已删除（删除声明核验通过）——不再取这个事项（不算错误）；D-330：核验不过按“异常删除”退避再查
        let failure = code;
        if (code === "matter_deleted") {
          if (this.markDeleted(m.matter_id, e instanceof RelayError ? e.statement : null)) continue;
          failure = RELAY_COPY_MISSING;
        }
        // 中继上没有该事项：重置代数变大才是运营重置（本机写入的全量重发）；否则是负责人还没登记（含本机首次登记之前），
        // 按退避再查，不清水位（第四轮复核 S11B-37/S11A-37）
        if (code === "matter_unknown" && e instanceof RelayError && this.noteGen(m.matter_id, e.gen)) continue;
        if (failure !== "matter_unknown") report.errors.push(failure);
        const attempts = m.history_attempts + 1;
        this.d.db.run(`UPDATE relay_matters SET history_state = 'denied', history_attempts = ?, history_next_at = ? WHERE matter_id = ?`, [
          attempts,
          this.iso(this.now() + Math.min(60_000 * 2 ** attempts, 24 * 3600_000)),
          m.matter_id,
        ]);
      }
    }
  }

  private async fetchHistory(mid: string, from: number, report: RelayReport): Promise<void> {
    let cursor = from;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await this.call({ step: "history", matter_id: mid, since: cursor });
      // 重置后的事项：重取历史从头开始（resetMatter 已把游标归零）
      if (this.noteGen(mid, res.json?.gen)) return;
      this.noteMatter(mid, { known: true, controller: res.json?.controller });
      for (const it of Array.isArray(res.json?.items) ? (res.json.items as unknown[]) : []) await this.fetchOrPark(it, report);
      const next = Number(res.json?.next);
      if (Number.isSafeInteger(next) && next >= cursor) cursor = next;
      this.d.db.run(`UPDATE relay_matters SET history_cursor = ? WHERE matter_id = ?`, [cursor, mid]);
      if (res.json?.more !== true) {
        this.d.db.run(`UPDATE relay_matters SET history_state = 'done', history_attempts = 0, history_next_at = NULL WHERE matter_id = ?`, [mid]);
        this.clearCopyMissing(mid);
        return;
      }
    }
  }

  /** 取回一段；单条失败（块被换、块缺失、不再是读者等）记入重试表、不堵住后面的段；传输类失败照常抛出。 */
  private async fetchOrPark(item: unknown, report: RelayReport): Promise<void> {
    try {
      if (await this.fetchSegment(item, report)) report.downloaded += 1;
    } catch (e) {
      if (!(e instanceof RelayError) || transportFailure(e.code)) throw e;
      const sid = String((item as { segment_id?: unknown })?.segment_id ?? "");
      const mid = String((item as { matter_id?: unknown })?.matter_id ?? "");
      // 第 74 批（D-320）：负责人已删除（删除声明核验通过）——不排队重试；D-330：核验不过按“异常删除”排队退避
      let failure = e.code;
      if (e.code === "matter_deleted" && MATTER_ID_RE.test(mid)) {
        if (this.markDeleted(mid, e.statement)) return;
        failure = RELAY_COPY_MISSING;
      }
      report.errors.push(failure);
      if (!SEGMENT_ID_RE.test(sid) || !MATTER_ID_RE.test(mid)) return;
      if ((this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM relay_retry`, [])?.n ?? 0) >= RELAY_RETRY_MAX_ROWS) {
        report.dropped += 1;
        return;
      }
      const at = this.now();
      this.d.db.run(
        `INSERT INTO relay_retry (segment_id, matter_id, item_json, attempts, first_at, next_at, last_error) VALUES (?,?,?,1,?,?,?)
         ON CONFLICT(segment_id) DO NOTHING`,
        [sid, mid, JSON.stringify(item), this.iso(at), this.iso(at + 60_000), failure],
      );
    }
  }

  /** 到期的重试：取回即删；仍失败则退避；7 天仍取不回丢弃并计数。 */
  private async retryDue(report: RelayReport): Promise<void> {
    const at = this.now();
    for (const r of this.d.db.all<{ segment_id: string; item_json: string; attempts: number; first_at: string }>(
      `SELECT segment_id, item_json, attempts, first_at FROM relay_retry WHERE next_at <= ? ORDER BY next_at LIMIT 50`,
      [this.iso(at)],
    )) {
      try {
        if (await this.fetchSegment(JSON.parse(r.item_json), report)) report.downloaded += 1;
        this.d.db.run(`DELETE FROM relay_retry WHERE segment_id = ?`, [r.segment_id]);
      } catch (e) {
        if (!(e instanceof RelayError) || transportFailure(e.code)) throw e;
        // 第 74 批（D-320）：负责人已删除（删除声明核验通过）——这一条不再重试；D-330：核验不过照常退避
        if (e.code === "matter_deleted") {
          const mid = String((JSON.parse(r.item_json) as { matter_id?: unknown })?.matter_id ?? "");
          if (MATTER_ID_RE.test(mid) && this.markDeleted(mid, e.statement)) {
            this.d.db.run(`DELETE FROM relay_retry WHERE segment_id = ?`, [r.segment_id]);
            continue;
          }
        }
        report.errors.push(e.code);
        if (at - Date.parse(r.first_at) > RELAY_RETRY_GIVE_UP_MS) {
          this.d.db.run(`DELETE FROM relay_retry WHERE segment_id = ?`, [r.segment_id]);
          report.dropped += 1;
          continue;
        }
        const delay = Math.min(60_000 * 2 ** r.attempts, 6 * 3600_000);
        this.d.db.run(`UPDATE relay_retry SET attempts = attempts + 1, next_at = ?, last_error = ? WHERE segment_id = ?`, [this.iso(at + delay), e.code, r.segment_id]);
      }
    }
  }

  /** 收件目录的段数与字节（复核 S11A-10）。 */
  private inboxUsage(): { files: number; bytes: number } {
    let files = 0;
    let bytes = 0;
    const segRoot = join(this.inbox, this.d.tenantId, "segments");
    if (!existsSync(segRoot)) return { files, bytes };
    for (const dev of readdirSync(segRoot)) {
      for (const f of readdirSync(join(segRoot, dev))) {
        if (!f.endsWith(".seg")) continue;
        files += 1;
        bytes += statSync(join(segRoot, dev, f)).size;
      }
    }
    return { files, bytes };
  }

  /**
   * 下载一段：整段摘要、段头编号、事项与写入设备核对；**先做与摄取相同的核验**（证书链、封口签名、撤权、本机已删除），
   * 不合格的不落盘（复核 S11A-01）。已摄取、本机自产（按写入设备精确比较，复核 S11B-02）、已在收件的跳过。返回是否新下载。
   */
  private async fetchSegment(item: unknown, report: RelayReport): Promise<boolean> {
    const it = item as { matter_id?: unknown; segment_id?: unknown; dev?: unknown; sha256?: unknown; chunks?: unknown };
    const sid = String(it?.segment_id ?? "");
    const mid = String(it?.matter_id ?? "");
    const dev = String(it?.dev ?? "");
    if (
      !SEGMENT_ID_RE.test(sid) ||
      !MATTER_ID_RE.test(mid) ||
      !DEVICE_ID_RE.test(dev) ||
      !ownedBy(sid, dev) ||
      typeof it.sha256 !== "string" ||
      !CID_RE.test(it.sha256) ||
      !Array.isArray(it.chunks) ||
      it.chunks.length > MAX_SEGMENT_CHUNKS ||
      it.chunks.some((c) => typeof c !== "string" || !CID_RE.test(c))
    ) {
      report.dropped += 1;
      return false;
    }
    if (dev === this.own) return false;
    if (this.d.db.get(`SELECT 1 AS x FROM sync_segments_seen WHERE segment_id = ?`, [sid])) return false;
    if (this.d.db.get(`SELECT 1 AS x FROM relay_unreadable WHERE segment_id = ?`, [sid])) return false;
    // 本机已删除的事项：不再取回（否则密钥包裹与内容回到本机）；第 74 批：负责人已删除的同样不取
    if (this.lifecycle(mid) === "purged" || this.deletedByOwner(mid)) return false;
    if (existsSync(join(this.inbox, this.d.tenantId, "segments", dev, `${sid}.seg`))) return false;
    if (existsSync(join(this.stageOf(sid), this.d.tenantId, "segments", dev, `${sid}.seg`))) return false;
    const usage = this.inboxUsage();
    if (usage.files >= RELAY_INBOX_MAX_FILES || usage.bytes >= RELAY_INBOX_MAX_BYTES) throw new RelayError("inbox_full");
    const parts: Buffer[] = [];
    for (const cid of it.chunks as string[]) parts.push((await this.call({ step: "get_chunk", matter_id: mid, cid })).bytes!);
    const buf = Buffer.concat(parts);
    const seg = sha256Hex(buf) === it.sha256 ? parseSegment(buf.toString("utf8")) : null;
    if (!seg || seg.header.segment_id !== sid || seg.header.matter_id !== mid || seg.header.device_id !== dev) {
      report.dropped += 1;
      return false;
    }
    const pre = preverifySegment(this.d, seg);
    // V55 G0⑧：签发设备还不在本机的设备目录里——留在收件目录等目录更新（目录先于第一段到达是常态，这里只是落后），不取它引用的块
    if (!pre.ok && pre.outcome !== "deferred") {
      if (pre.outcome !== "own" && pre.outcome !== "seen" && pre.outcome !== "purged") report.dropped += 1;
      return false;
    }
    writeSegment(this.inbox, this.d.tenantId, dev, sid, buf.toString("utf8"));
    return true;
  }

  /** 本机持有面向自己包裹的最低与最高纪元。 */
  private myEpochs(matterId: string): { min: number; max: number } | null {
    const r = this.d.db.get<{ lo: number | null; hi: number | null }>(`SELECT MIN(epoch) AS lo, MAX(epoch) AS hi FROM matter_keys WHERE matter_id = ? AND wrapped_for = ?`, [
      matterId,
      this.own,
    ]);
    return r?.hi ? { min: r.lo!, max: r.hi } : null;
  }

  /** 收件目录：重新核验（状态可能已变）；不合格、已摄取、本机已删除的删除；本机加入之前纪元的丢弃；解不开的留待钥（30 天）。 */
  private processInbox(report: RelayReport): void {
    for (const c of scanSegments(this.inbox, this.d.tenantId).candidates) {
      const seg = parseSegment(c.content);
      const pre = seg ? preverifySegment(this.d, seg) : null;
      if (seg && pre && !pre.ok && pre.outcome === "deferred") {
        // 收下之后已经有更新的目录来过、仍没有这台设备：它没有登记。丢弃并计数（不记“已收”，登记后取历史会再取到）；否则等
        const at = statSync(c.path).mtime.toISOString();
        if (directoryNewerThan(this.d.db, this.d.tenantId, at) || this.now() - Date.parse(at) > RELAY_HOLD_MS) {
          rmSync(c.path, { force: true });
          report.dropped += 1;
        } else report.held += 1;
        continue;
      }
      if (!seg || !pre || !pre.ok) {
        rmSync(c.path, { force: true });
        continue;
      }
      if (openSegmentRows(this.d, seg)) continue;
      const mine = this.myEpochs(seg.header.matter_id);
      // 负责人在本机加入之前轮换过的纪元：这台电脑永远解不开（复核 S11B-04④），即时丢弃并计数
      // 丢弃时记“本机不可读”，以后不再下载（第二轮复核 S11B-25）
      const unreadable = () =>
        this.d.db.run(`INSERT OR IGNORE INTO relay_unreadable (segment_id, matter_id, at) VALUES (?,?,?)`, [seg.header.segment_id, seg.header.matter_id, this.iso()]);
      if (mine && seg.header.key_epoch < mine.min) {
        rmSync(c.path, { force: true });
        unreadable();
        report.dropped += 1;
        continue;
      }
      if (this.now() - statSync(c.path).mtimeMs > RELAY_HOLD_MS) {
        rmSync(c.path, { force: true });
        unreadable();
        report.dropped += 1;
      } else report.held += 1;
    }
  }

  /** 暂存区占用（字节）。 */
  private readyBytes(): number {
    let n = 0;
    const walk = (d: string) => {
      if (!existsSync(d)) return;
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        const st = statSync(p);
        if (st.isDirectory()) walk(p);
        else n += st.size;
      }
    };
    walk(this.ready);
    return n;
  }

  /** 一段的暂存目录（每段一份：段文件与它引用的密文块放在一起，摄取时只看这一段的块——第二轮复核 S11A-22）。 */
  private stageOf(sid: string): string {
    return join(this.ready, sid);
  }

  /**
   * 解得开的收件：把缺的密文块取到这一段自己的暂存目录（核对后），块齐了把段移进去等待摄取；取不回的按段退避（复核 S11B-06①）；
   * 传输类失败停止本轮（②）；暂存区超过上限即暂停（复核 S11A-10）。
   */
  private async fetchBlobs(report: RelayReport): Promise<void> {
    // 暂存区占用只在开始时统计一次，之后按取回的字节累加（第三轮复核 S11A-34）
    let staged = this.readyBytes();
    for (const c of scanSegments(this.inbox, this.d.tenantId).candidates) {
      const seg = parseSegment(c.content);
      if (!seg) continue;
      if (!preverifySegment(this.d, seg).ok) continue;
      const rows = openSegmentRows(this.d, seg);
      if (!rows) continue;
      const sid = seg.header.segment_id;
      const wait = this.d.db.get<{ next_at: string; attempts: number; first_at: string }>(`SELECT next_at, attempts, first_at FROM relay_blob_wait WHERE segment_id = ?`, [sid]);
      if (wait && wait.next_at > this.iso()) continue;
      if (staged >= RELAY_STAGING_MAX_BYTES) {
        report.errors.push("staging_full");
        return;
      }
      const stage = this.stageOf(sid);
      let failure: string | null = null;
      let statement: string | null = null;
      for (const r of rows) {
        if (r.t !== RELAY_BLOB_TABLE) continue;
        try {
          staged += await this.fetchBlob(seg, r.pk, r.row as unknown as RelayBlobRef, stage);
        } catch (e) {
          const code = e instanceof RelayError ? e.code : "relay_blob_failed";
          if (transportFailure(code)) throw e;
          failure = code;
          statement = e instanceof RelayError ? e.statement : null;
          break;
        }
      }
      // 第 74 批（D-320）：负责人已删除（删除声明核验通过）——收件与暂存一并丢掉；D-330：核验不过按“异常删除”照常退避
      if (failure === "matter_deleted") {
        if (this.markDeleted(seg.header.matter_id, statement)) {
          rmSync(c.path, { force: true });
          rmSync(stage, { recursive: true, force: true });
          this.d.db.run(`DELETE FROM relay_blob_wait WHERE segment_id = ?`, [sid]);
          report.dropped += 1;
          continue;
        }
        failure = RELAY_COPY_MISSING;
      }
      if (failure) {
        report.errors.push(failure);
        const first = wait?.first_at ?? this.iso();
        if (this.now() - Date.parse(first) > RELAY_HOLD_MS) {
          rmSync(c.path, { force: true });
          rmSync(stage, { recursive: true, force: true });
          this.d.db.run(`DELETE FROM relay_blob_wait WHERE segment_id = ?`, [sid]);
          report.dropped += 1;
          continue;
        }
        const attempts = (wait?.attempts ?? 0) + 1;
        this.d.db.run(
          `INSERT INTO relay_blob_wait (segment_id, matter_id, attempts, first_at, next_at, last_error) VALUES (?,?,?,?,?,?)
           ON CONFLICT(segment_id) DO UPDATE SET attempts = excluded.attempts, next_at = excluded.next_at, last_error = excluded.last_error`,
          [sid, seg.header.matter_id, attempts, first, this.iso(this.now() + Math.min(60_000 * 2 ** (attempts - 1), 6 * 3600_000)), failure],
        );
        continue;
      }
      this.d.db.run(`DELETE FROM relay_blob_wait WHERE segment_id = ?`, [sid]);
      const dst = join(stage, this.d.tenantId, "segments", seg.header.device_id, `${sid}.seg`);
      mkdirSync(dirname(dst), { recursive: true });
      renameSync(c.path, dst);
    }
  }

  /**
   * 取回一个密文块到这一段的暂存目录（本机块库已有即跳过；暂存里已有的按这一段块清单里的封装摘要再核一次，不符即重取——
   * 第二轮复核 S11A-22）：封装摘要与大小、块头事项编号核对；明文摘要由摄取时用事项密钥核对。
   */
  private async fetchBlob(seg: SegmentFile, rel: string, ref: RelayBlobRef, stage: string): Promise<number> {
    const m = BLOB_REL_RE.exec(rel);
    // 块只能落在本段事项自己的块目录里
    if (!m || m[1] !== seg.header.matter_id) throw new RelayError("relay_blob_ref_invalid");
    if (!ref || typeof ref.sha256 !== "string" || !CID_RE.test(ref.sha256) || !Number.isSafeInteger(ref.size) || !Array.isArray(ref.chunks) || ref.chunks.some((c) => typeof c !== "string" || !CID_RE.test(c))) {
      throw new RelayError("relay_blob_ref_invalid");
    }
    if (existsSync(join(this.d.blobs.dir, m[1]!, m[2]!))) return 0;
    const dst = join(stage, this.d.tenantId, "blobs", m[1]!, m[2]!);
    if (existsSync(dst) && sha256Hex(readFileSync(dst)) === ref.sha256) return 0;
    const parts: Buffer[] = [];
    for (const cid of ref.chunks) parts.push((await this.call({ step: "get_chunk", matter_id: seg.header.matter_id, cid })).bytes!);
    const env = Buffer.concat(parts);
    if (env.length !== ref.size || sha256Hex(env) !== ref.sha256 || blobHeaderOf(env)?.matterId !== seg.header.matter_id) throw new RelayError("relay_blob_mismatch");
    // 事项在取块期间被删除：不写
    if (this.lifecycle(seg.header.matter_id) === "purged") return 0;
    mkdirSync(dirname(dst), { recursive: true });
    const tmp = `${dst}.tmp-${process.pid}-${Date.now().toString(36)}`;
    writeFileSync(tmp, env);
    renameSync(tmp, dst);
    return env.length;
  }

  /** 暂存区里各段（已带段文件的）：按摄取顺序（序号区间、写入设备、段编号）。没有段文件的是取块中途的暂存，过期即删。 */
  private readySegments(): { sid: string; dir: string; path: string; seg: SegmentFile }[] {
    if (!existsSync(this.ready)) return [];
    const out: { sid: string; dir: string; path: string; seg: SegmentFile }[] = [];
    const inboxNames = new Set(scanSegments(this.inbox, this.d.tenantId).candidates.map((x) => x.path.split(/[\\/]/).pop()!));
    for (const sid of readdirSync(this.ready)) {
      const dir = join(this.ready, sid);
      if (!SEGMENT_ID_RE.test(sid)) {
        // 旧版布局（ready/<租户>/segments/…）：段移回收件目录重新处理，不删除（第三轮复核 S11B-32③）；其余不认识的目录清掉
        for (const c of scanSegments(this.ready, sid === this.d.tenantId ? this.d.tenantId : "\u0000").candidates) {
          const seg = parseSegment(c.content);
          if (!seg) continue;
          const back = join(this.inbox, this.d.tenantId, "segments", seg.header.device_id, `${seg.header.segment_id}.seg`);
          mkdirSync(dirname(back), { recursive: true });
          if (!existsSync(back)) renameSync(c.path, back);
        }
        rmSync(dir, { recursive: true, force: true });
        continue;
      }
      const c = scanSegments(dir, this.d.tenantId).candidates.find((x) => parseSegment(x.content)?.header.segment_id === sid);
      const seg = c ? parseSegment(c.content) : null;
      if (!c || !seg) {
        const inInbox = inboxNames.has(`${sid}.seg`);
        if (!inInbox || this.now() - statSync(dir).mtimeMs > RELAY_HOLD_MS) rmSync(dir, { recursive: true, force: true });
        continue;
      }
      out.push({ sid, dir, path: c.path, seg });
    }
    return out.sort(
      (a, b) => a.seg.header.from_lamport - b.seg.header.from_lamport || a.seg.header.device_id.localeCompare(b.seg.header.device_id) || a.sid.localeCompare(b.sid),
    );
  }

  /** 逐段交 syncImport（核验与合并、只用这一段自己暂存的块，按明文摘要核对后复制）；按去向删除、退回或延后。 */
  private importReady(report: RelayReport): void {
    const ready = this.readySegments();
    const before = new Map<string, number>();
    for (const r of ready) if (!before.has(r.seg.header.matter_id)) before.set(r.seg.header.matter_id, this.myEpochs(r.seg.header.matter_id)?.max ?? 0);
    const hold = (r: (typeof ready)[number]) => {
      // 摄取中途出错（依赖的行还没到等）：留着下次再试，30 天后丢弃
      report.held += 1;
      if (this.now() - statSync(r.path).mtimeMs > RELAY_HOLD_MS) {
        rmSync(r.dir, { recursive: true, force: true });
        report.dropped += 1;
      }
    };
    // 第 74 批：本轮延后的段（依赖同一轮里排在后面的另一台电脑的段，例如同事的签发先于甲的成果到达）在本轮有段收下之后再试一次，
    // 不必等下一个同步周期
    let queue = ready;
    for (let pass = 0; pass < 2 && queue.length > 0; pass++) {
      const appliedBefore = report.applied;
      const again: typeof ready = [];
      for (const r of queue) {
        // 首次收到的事项只从中继上的控制成员签发的段引导（第三轮复核 S11A-29；控制成员由取历史得知，未知前先延后）
        const res = syncImport(this.d, {
          shareDir: r.dir,
          bootstrapController: (mid) => this.d.db.get<{ controller: string | null }>(`SELECT controller FROM relay_matters WHERE matter_id = ?`, [mid])?.controller ?? null,
        });
        report.applied += res.segmentsApplied;
        const x = res.dispositions.find((d) => d.segment_id === r.sid);
        if (x?.outcome === "no_key") {
          // 摄取时仍解不开（理论上不发生）：退回收件目录
          const back = join(this.inbox, this.d.tenantId, "segments", r.seg.header.device_id, `${r.sid}.seg`);
          mkdirSync(dirname(back), { recursive: true });
          renameSync(r.path, back);
          rmSync(r.dir, { recursive: true, force: true });
          continue;
        }
        if (x?.outcome === "deferred") {
          if (pass === 0) again.push(r);
          else hold(r);
          continue;
        }
        rmSync(r.dir, { recursive: true, force: true });
      }
      if (pass === 0 && report.applied === appliedBefore) {
        for (const r of again) hold(r);
        break;
      }
      queue = again;
    }
    // 本机新得到面向自己的包裹（新纪元，或被移出后又加回）：该事项重取全部历史（复核 S11B-05）
    for (const [mid, prevMax] of before) {
      const now = this.myEpochs(mid)?.max ?? 0;
      const row = this.d.db.get<{ my_epoch: number }>(`SELECT my_epoch FROM relay_matters WHERE matter_id = ?`, [mid]);
      if (now > Math.max(prevMax, row?.my_epoch ?? 0)) {
        this.d.db.run(`UPDATE relay_matters SET my_epoch = ?, history_state = 'pending', history_cursor = 0, history_next_at = NULL, history_attempts = 0 WHERE matter_id = ?`, [now, mid]);
      } else if (row && now > row.my_epoch) {
        this.d.db.run(`UPDATE relay_matters SET my_epoch = ? WHERE matter_id = ?`, [now, mid]);
      }
    }
  }

  /** 发件与收件各一次（API 与测试用）。 */
  async sync(): Promise<{ push: RelayReport; pull: RelayReport }> {
    const push = await this.push(true);
    // 手动“立即同步”同时把各事项向中继核对一次（第四轮：运营重置后没有新改动的负责人也能立即发现，不必等 6 小时的定期核对）
    this.d.db.run(`DELETE FROM relay_kv WHERE k = 'history_recheck_at'`, []);
    const resetsBefore = this.resetsSeen;
    const pull = await this.pull(false);
    // 核对发现了重置：本机写入的行随即全量重发
    if (this.resetsSeen !== resetsBefore) return { push: await this.push(true), pull };
    return { push, pull };
  }

  /** 事项删除后：清理本机中继目录里该事项的段与暂存块，删除导出水位与重试行（块已随块库删除）。 */
  purgeMatter(matterId: string): number {
    let n = 0;
    for (const dir of [this.outbox, this.inbox]) {
      for (const c of scanSegments(dir, this.d.tenantId).candidates) {
        if (parseSegment(c.content)?.header.matter_id === matterId) {
          rmSync(c.path, { force: true });
          n++;
        }
      }
    }
    if (existsSync(this.ready)) {
      for (const sid of readdirSync(this.ready)) {
        const dir = join(this.ready, sid);
        const segOf = scanSegments(dir, this.d.tenantId).candidates.some((c) => parseSegment(c.content)?.header.matter_id === matterId);
        if (segOf || existsSync(join(dir, this.d.tenantId, "blobs", matterId))) {
          rmSync(dir, { recursive: true, force: true });
          n++;
        }
      }
    }
    for (const t of ["relay_export_state", "relay_retry", "relay_outbox", "relay_blob_wait", "relay_imported", "relay_unreadable"]) this.d.db.run(`DELETE FROM ${t} WHERE matter_id = ?`, [matterId]);
    return n;
  }

  /**
   * 经中继同步的事项，中继上的控制成员若不是本人：返回控制成员编号（调整成员、轮换密钥须由他操作——第二轮复核 S11B-19：
   * 否则本机的新纪元永远登记不上，控制成员不知道这次移出，被移出者继续收到新内容）；可以操作返回 null。
   */
  foreignController(matterId: string): string | null {
    // 退出模式时也按已知的控制成员判断（第三轮复核 S11B-33e：恢复收发后中继仍只认控制成员）；
    // 律所策略**明确**不再允许中继时放行（第四轮复核 S11A-39：不再经中继同步的事项不能永远锁住伦理墙；重新开启与首次开通同一流程，见 D-311——取代 D-94 的“须中软重置”约定）；
    // 策略过期、认不出、没收到而回退到最严模板时不放行（第五轮复核 S11A-44：律所并没有关闭中继，放行会让移出在中继上不生效）
    if (!this.d.configured() || this.d.relayExplicitlyOff?.()) return null;
    const row = this.d.db.get<{ controller: string | null; known: number }>(`SELECT controller, known FROM relay_matters WHERE matter_id = ?`, [matterId]);
    if (!row) return null;
    // 本机经中继收发过该事项、但还不知道控制成员（升级后、刚开始收发）：先不放行，等取历史得知（第三轮复核 S11B-32④）
    if (!row.controller) return row.known ? "?" : null;
    if (row.controller === this.d.keyctx.device.cert.memberId) return null;
    // 策略回退（过期、认不出、没收到）：仍锁定，提示先联网更新策略
    return this.d.allowed() ? row.controller : "~";
  }

  /**
   * 控制成员移交（第 12 批，D-94 在链上表达）：经闸门调用中继的移交接口（只有当前控制成员可以；接收者须在中继上登记过该事项的段），
   * 成功后记下新的控制成员。失败抛出中继或闸门的原因代码。
   */
  async handoffControl(matterId: string, to: string): Promise<{ controller: string }> {
    const why = this.blocked();
    if (why) throw new RelayError(why);
    const gen = this.d.db.get<{ gen: number }>(`SELECT gen FROM relay_matters WHERE matter_id = ?`, [matterId])?.gen ?? 0;
    // V55 §8：接手的人要先在链上是负责人，中继才认——移交前先把“设为负责人”那条交上去
    await this.pushChain(matterId);
    try {
      const r = await this.call({ step: "control", matter_id: matterId, to, gen, instance: this.kv("instance") ?? "" });
      this.noteMatter(matterId, { known: true, controller: r.json?.controller });
      return { controller: String(r.json?.controller ?? "") };
    } catch (e) {
      // 中继说本机已不是控制成员：本机记的控制成员过期了（例如上一次移交的回复丢失）——清掉、重取历史得知新的控制成员（复核 S12A-12）
      if (e instanceof RelayError && e.code === "not_controller") {
        this.d.db.run(`UPDATE relay_matters SET controller = NULL, known = 1 WHERE matter_id = ?`, [matterId]);
        this.refetchHistory(matterId);
      }
      throw e;
    }
  }

  // ─── 第 74 批（D-320）：负责人删除团队共享事项后，删掉中软上的副本 ───
  // 只在本机已擦除（lifecycle = purged）之后调用（先本机擦除、后删中继）；只有中继上的控制成员能删（中继核对）。
  // 没删成（连不上、同步暂停、凭据等）记进 relay_kv `rdel:<事项>` 排队，发件循环里按退避重试（1 分钟起翻倍、至多 6 小时，不放弃）；
  // 有了结果（删掉了 / 中软上本来没有 / 同步管理在别人那里）回调 onRemoteDelete，内核据此补发删除回执。

  private queuedDelete(matterId: string): { first_at?: string; attempts?: number; statement?: string } | null {
    try {
      return JSON.parse(this.kv(`rdel:${matterId}`) ?? "null") as { first_at?: string; attempts?: number; statement?: string } | null;
    } catch {
      return null;
    }
  }

  private queueRemoteDelete(matterId: string, error: string, statement: string | null): void {
    const prev = this.queuedDelete(matterId);
    const attempts = (prev?.attempts ?? 0) + 1;
    // 删除声明随排队记录保存（事项已擦除、成员链已删，重试时重签不出来；声明只有编号、证书与签名，不含内容）
    const st = statement ?? prev?.statement ?? null;
    this.setKv(
      `rdel:${matterId}`,
      JSON.stringify({ first_at: prev?.first_at ?? this.iso(), attempts, next_at: this.iso(this.now() + Math.min(60_000 * 2 ** (attempts - 1), 6 * 3600_000)), last_error: error.slice(0, 60), ...(st ? { statement: st } : {}) }),
    );
  }

  /** 这个事项删除后，中软上的副本还在排队删除（没删成，会自动重试）。 */
  remoteDeletePending(matterId: string): boolean {
    return !!this.kv(`rdel:${matterId}`);
  }

  /**
   * 删掉中软上的副本（一次）；结果见 RemoteDeleteResult。没删成即排队。
   * statement：负责人设备签名的删除声明（member-log deleteStatementOf，须在本机擦除之前签好）；重试时取排队记录里存的那份。
   * 第 74 批（D-330）：中继按 7 天软删除；经“接手”得到控制的 7 天内删不了（delete_cooldown，排队到期后自动删）；
   * 中继答“没有这个事项”（新中继不会这样答，只有异常时）按没删成排队，不当作“中软上没有”（复核 SR-P2-1）。
   */
  async deleteRemote(matterId: string, statement: string | null = null): Promise<RemoteDeleteResult> {
    if (!MATTER_ID_RE.test(matterId)) throw new Error("matter_invalid");
    // 先本机擦除、后删中继：本机还没删除的事项不发
    if (this.lifecycle(matterId) !== "purged") throw new Error("matter_not_purged");
    const stmt = statement ?? this.queuedDelete(matterId)?.statement ?? null;
    const done = (r: RemoteDeleteResult): RemoteDeleteResult => {
      this.d.db.run(`DELETE FROM relay_kv WHERE k IN (?, ?)`, [`rdel:${matterId}`, `rdelchain:${matterId}`]);
      this.d.onRemoteDelete?.(matterId, r);
      return r;
    };
    const why = this.blocked();
    if (why) {
      this.queueRemoteDelete(matterId, why, stmt);
      return { outcome: "pending", error: why };
    }
    // 没有删除声明（不应出现：删除时签不出来）——不发，排队并如实显示
    if (!stmt) {
      this.queueRemoteDelete(matterId, "statement_missing", null);
      return { outcome: "pending", error: "statement_missing" };
    }
    let code = "relay_delete_failed";
    let controller: string | null = null;
    try {
      // V55：中继按成员链核对删除声明——先交本机擦除前留下的那份链
      const chain = this.kv(`rdelchain:${matterId}`);
      if (chain) await this.sendChain(matterId, JSON.parse(chain) as ChainRow[], false);
      const credential = await this.token();
      const r = await this.d.relay({ step: "delete", credential, matter_id: matterId, statement: stmt });
      if (!r.ok) code = r.reason;
      else {
        if (r.status === 401) this.cred = null;
        let j: any = null;
        try {
          j = JSON.parse(r.body);
        } catch {
          j = null;
        }
        if (r.status === 200 && j?.deleted === true) {
          const at = typeof j.at === "string" ? j.at : this.iso();
          // D-330 第 4 条：中软上没有登记过这个事项——中继照样留下了删除标记
          return done(j.registered === false ? { outcome: "absent", at } : { outcome: "deleted", at, already: j.existed === true });
        }
        code = typeof j?.error === "string" && /^[a-z0-9_]{1,60}$/.test(j.error) ? j.error : `http_${r.status}`;
        if (typeof j?.controller === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(j.controller)) controller = j.controller;
      }
    } catch (e) {
      code = e instanceof RelayError ? e.code : "relay_delete_failed";
    }
    // 别人（另一位负责人）已经删过：中继上就是删除状态
    if (code === "matter_deleted") return done({ outcome: "deleted", at: this.iso(), already: true });
    // 同步管理不在本人：记下中继告知的控制成员，由他删除
    if (code === "not_controller") {
      if (controller) this.d.db.run(`UPDATE relay_matters SET controller = ? WHERE matter_id = ?`, [controller, matterId]);
      return done({ outcome: "not_controller", controller: controller ?? this.controllerOf(matterId) });
    }
    this.queueRemoteDelete(matterId, code, stmt);
    return { outcome: "pending", error: code };
  }

  /** 到期的排队删除再试一次（发件循环里；手动“立即同步”不等退避）。 */
  private async retryRemoteDeletes(force: boolean): Promise<void> {
    for (const row of this.d.db.all<{ k: string; v: string }>(`SELECT k, v FROM relay_kv WHERE k LIKE 'rdel:%' ORDER BY k LIMIT 50`, [])) {
      const mid = row.k.slice("rdel:".length);
      let next = "";
      try {
        next = String((JSON.parse(row.v) as { next_at?: unknown }).next_at ?? "");
      } catch {
        next = "";
      }
      if (!force && next && next > this.iso()) continue;
      if (!MATTER_ID_RE.test(mid) || this.lifecycle(mid) !== "purged") {
        this.d.db.run(`DELETE FROM relay_kv WHERE k = ?`, [row.k]);
        continue;
      }
      const r = await this.deleteRemote(mid).catch(() => null);
      // 连不上就不再试别的（下一轮再说）
      if (r?.outcome === "pending" && transportFailure(r.error)) break;
    }
  }

  /**
   * 第 74 批（D-315）：接手控制——当前控制成员已离开团队（控制面签名订阅的离开名单）或他的电脑全部吊销时，经闸门调用中继的接手接口，
   * 成功后记下本人为控制成员（本机随之是这个事项的处置者：补包裹、轮换恢复）。回复丢失原样重试：中继对已是控制成员的调用者回成功。
   * 失败抛出中继或闸门的原因代码（旧中继没有这条接口：not_found）。
   */
  async claimControl(matterId: string): Promise<{ controller: string; previous: string | null }> {
    const why = this.blocked();
    if (why) throw new RelayError(why);
    const gen = this.d.db.get<{ gen: number }>(`SELECT gen FROM relay_matters WHERE matter_id = ?`, [matterId])?.gen ?? 0;
    await this.pushChain(matterId);
    const r = await this.call({ step: "control_claim", matter_id: matterId, gen, instance: this.kv("instance") ?? "" });
    const controller = String(r.json?.controller ?? "");
    this.noteMatter(matterId, { known: true, controller });
    return { controller, previous: typeof r.json?.previous === "string" ? r.json.previous : null };
  }

  /** 重新取该事项的历史（第 12 批“本机重新引导该事项”之后）。 */
  refetchHistory(matterId: string): void {
    this.d.db.run(`UPDATE relay_matters SET history_state = 'pending', history_cursor = 0, history_next_at = NULL, history_attempts = 0 WHERE matter_id = ?`, [matterId]);
  }

  /** 中继告知的该事项控制成员（不知道或不经中继为 null）。 */
  controllerOf(matterId: string): string | null {
    if (!this.d.configured()) return null;
    return this.d.db.get<{ controller: string | null }>(`SELECT controller FROM relay_matters WHERE matter_id = ?`, [matterId])?.controller ?? null;
  }

  /** 关闭：不再开始新的收发，等进行中的结束（至多 timeoutMs；复核 S11B-07）。 */
  async close(timeoutMs = 5_000): Promise<void> {
    this.closed = true;
    await Promise.race([Promise.allSettled([this.pushing, this.pullChain]), new Promise((r) => setTimeout(r, timeoutMs).unref())]);
  }

  /** 状态（只有计数、时刻与错误代码；计数按目录项，不读段内容——复核 S11B-14）。 */
  status(): Record<string, unknown> {
    const countSeg = (dir: string) => {
      const root = join(dir, this.d.tenantId, "segments");
      if (!existsSync(root)) return 0;
      let n = 0;
      for (const dev of readdirSync(root)) for (const f of readdirSync(join(root, dev))) if (f.endsWith(".seg")) n++;
      return n;
    };
    const stuck = this.d.db.all<{ matter_id: string; last_error: string }>(`SELECT matter_id, last_error FROM relay_outbox WHERE state = 'stuck'`, []);
    const waitingBlob = this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM relay_blob_wait`, [])?.n ?? 0;
    const inboxFiles = countSeg(this.inbox);
    const policyFallback = !this.d.allowed() && !this.d.relayExplicitlyOff?.();
    return {
      blocked: this.blocked(),
      configured: this.d.configured(),
      allowed: this.d.allowed(),
      // 第 73 批（P2-1）：申领中继凭据失败的原因如实给出（如 credential_no_seat：没有席位）；退避期间收发报的是 credential_backoff
      credential_error: this.credFailCode,
      // 第 73 批（P2-2）：本机已被负责人移出、停止发出的事项数
      removed_matters: this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM relay_kv WHERE k LIKE 'removed:%'`, [])?.n ?? 0,
      // 第 74 批（D-320）：负责人已删除、本机停止同步的事项数；这台电脑删除后中软上的副本还在排队删除的事项数
      deleted_by_owner: this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM relay_kv WHERE k LIKE 'deleted:%'`, [])?.n ?? 0,
      // 第 74 批（D-330）：中继说已删除、但删除声明核验不过或没有的事项数（“中软上的副本被异常删除（原因未确认）”）
      relay_copy_missing: this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM relay_kv WHERE k LIKE 'delwarn:%' AND substr(k, 9) NOT IN (SELECT substr(k, 9) FROM relay_kv WHERE k LIKE 'deleted:%')`, [])?.n ?? 0,
      remote_delete_pending: this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM relay_kv WHERE k LIKE 'rdel:%'`, [])?.n ?? 0,
      // 策略回退（过期、认不出、没收到）而不是律所关闭（第六轮复核 S11B-51c）
      policy_fallback: policyFallback,
      // 第 74 批（D-319，A7 K-1）：回退的原因——过期（expired，要管理员续期）与“没收到 / 签名人不足 / 软件太旧”分开说；没回退为 null
      policy_fallback_reason: policyFallback ? (this.d.policyFallbackReason?.() ?? null) : null,
      // 团队同步的持久告警（两种介质；第六轮复核 S11A-51/52）
      alerts: syncAlertsView(this.d.db, this.own),
      push_last_ok_at: this.kv("push_last_ok_at"),
      push_last_error: this.kv("push_last_error") || null,
      push_last_error_at: this.kv("push_last_error_at"),
      pull_last_ok_at: this.kv("pull_last_ok_at"),
      pull_last_error: this.kv("pull_last_error") || null,
      pull_last_error_at: this.kv("pull_last_error_at"),
      pending_upload: countSeg(this.outbox),
      stuck: stuck.length,
      stuck_matters: [...new Set(stuck.map((s) => s.matter_id))].length,
      stuck_errors: [...new Set(stuck.map((s) => s.last_error))],
      waiting_blob: waitingBlob,
      waiting_key: Math.max(0, inboxFiles - waitingBlob),
      deferred: existsSync(this.ready) ? readdirSync(this.ready).filter((d) => SEGMENT_ID_RE.test(d) && existsSync(join(this.ready, d, this.d.tenantId, "segments"))).length : 0,
      retrying: this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM relay_retry`, [])?.n ?? 0,
      dropped_total: Number(this.kv("dropped_total")) || 0,
      // 成员链自动处置最近一次失败的原因（没有为空）
      chain_last_error: this.kv("chain_last_error") || null,
      matters: this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM relay_matters`, [])?.n ?? 0,
    };
  }
}

/** 段的读者设备：当前纪元的密钥包裹面向的设备（不含恢复托管、不含本机已知被吊销的设备；复核 S11A-06）+ 写入设备自己。 */
export function readersOf(seg: SegmentFile, own: string, db?: SyncDeps["db"]): string[] {
  const set = new Set<string>([own]);
  for (const kr of seg.key_rows ?? []) {
    if (kr.epoch !== seg.header.key_epoch || kr.wrapped_for === "recovery" || !DEVICE_ID_RE.test(kr.wrapped_for)) continue;
    if (db && (db.get(`SELECT 1 AS x FROM devices WHERE device_id = ? AND status = 'revoked'`, [kr.wrapped_for]) || deviceTombstoned(db, kr.wrapped_for))) continue;
    set.add(kr.wrapped_for);
  }
  return [...set];
}

/** 界面用的告警列表：带事项标题（本机库里的），只有编号、种类、纪元与计数。 */
export function syncAlertsView(
  db: ShareRelayDeps["db"],
  _ownDeviceId?: string,
): { matter_id: string; title: string | null; kind: string; epoch: number; first_at: string; hits: number; peer_member: string | null; peer_name: string | null }[] {
  return activeSyncAlerts(db).map((a) => ({
    matter_id: a.matter_id,
    title: db.get<{ title: string }>(`SELECT title FROM matters WHERE matter_id = ?`, [a.matter_id])?.title ?? null,
    kind: a.kind,
    epoch: a.epoch,
    first_at: a.first_at,
    hits: a.hits,
    peer_member: a.peer_member,
    // 界面显示姓名（复核 S12B-27）；本机不认识时为空，界面退回显示编号
    peer_name: a.peer_member ? (db.get<{ display_name: string }>(`SELECT display_name FROM users WHERE user_id = ?`, [a.peer_member])?.display_name ?? null) : null,
  }));
}

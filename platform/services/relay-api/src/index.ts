/**
 * 共享中继服务 v0（第 11 批；v9.2 §5.1 S11 ①“事项共享密文中继”；v9 第 02 篇“团队协作：端到端加密事项共享（G1）”、
 * 第 04 篇“中继：只追加段 + 内容寻址块；设备签名写入；条件写；不保存成员名单以外的身份信息；不可解密”；调研 Y2 §3.11）。
 *
 * 中继只是律所共享文件夹之外的**另一种介质**：承载端侧 `packages/sync` 的不可变同步段与密文块。它保存的只有：
 * - 块（chunk）：每块 ≤ 4 MiB 的不透明字节，按**密文**的 SHA-256 寻址（明文内容的摘要不出律师电脑）；
 * - 段登记：随机事项编号、段编号、写入设备与写入成员（取自凭据）、段摘要与大小、组成段的块、该段引用的密文块、
 *   密钥纪元与读者设备编号——读者名单只用来**收窄**谁能取到密文（纵深防御）；能否解密、内容是否可信由端侧密钥体系与段签名保证。
 *
 * 接口（凭据只收控制面签发的**只限中继**的短期凭据，受众 relay；按请求行原样匹配，不认查询串与编码）：
 * - `POST /v1/relay/matters/<事项>/have`        {cids} → 还缺哪些块；
 * - `PUT  /v1/relay/matters/<事项>/chunks/<cid>` 原始字节，服务端按实际字节重算摘要；
 * - `POST /v1/relay/matters/<事项>/segments`     登记一段；
 * - `GET  /v1/relay/changes/<游标>[/wait]`       本设备是读者的事项的新段（`/wait` 无新段时至多等 25 秒）；
 * - `POST /v1/relay/matters/<事项>/control` 控制成员移交（第 12 批，D-94 在链上表达）：只有当前控制成员可调用，请求体 `{to}`；
 *   接收者须在该事项上登记过段、且有一台当前是读者、没有被吊销的设备；原样重试（回复丢失）回成功。登记日志记移交双方、发起设备与时刻。
 *   客户端另在成员链上写 control 事件，让成员设备知道。
 * - `POST /v1/relay/matters/<事项>/control/claim` 接手控制（第 74 批，D-315；D-330 收窄）：只在当前控制成员**在控制面签名订阅的离开名单里**时开放
 *   （订阅须新鲜，不新鲜即 503 feed_stale、失败关闭）；“他登记过段的电脑全部被吊销”不再算离开（D-330 第 1 条：在职负责人换电脑时同事不能抢走控制）。
 *   调用者须登记过段、当前是读者（有一台读者设备未被吊销），否则 409 claimer_not_reader；控制成员仍在用 409 controller_active。请求体 `{gen?, instance?}`；
 *   回复丢失原样重试：调用者已是控制成员即回成功。先记访问审计（action control_claim、接手者、原控制成员），再写登记日志：接手者（to）、原控制成员（by）、
 *   接手设备（dev）、时刻与 `via: "claim"`——与移交同一种记录，1.8.0 读回时按“原控制成员移交给接手者”应用，结果相同（只回滚代码照样能启动）。
 *   中继不验成员链：只有链上在册负责人才会调用由内核把关；非负责人（改过的客户端）抢先接手的后果见 D-330 残余——同步受阻、7 天内删不了（见删除）。
 * - `GET  /v1/relay/matters/<事项>/segments/<游标>` 某事项的全部段（新成员、加回的成员取历史；中继上没有该事项回 404 matter_unknown）；
 * - `GET  /v1/relay/matters/<事项>/chunks/<cid>` 取块（只给读者、只给已登记段引用的块）；
 * - `DELETE /v1/relay/matters/<事项>` 负责人删除事项时删掉中软上的副本（第 74 批，D-320；D-330 收紧）：请求体 `{statement}`——负责人设备签名的删除声明
 *   （成员链 deleted 事件，≤ 4 KiB；中继不验签、只随墓碑保存，之后对该事项的 410 回复原样带上，同事电脑据此核验是不是在册负责人删的）。
 *   FX3（SR2-P3-1）：中继核对声明绑定删除者与时刻——deleted 事件、租户与事项编号一致、作者设备 = 请求凭据的设备、时刻不晚于中继时钟 + 10 分钟、
 *   不早于该事项最近一次被运营撤销删除的时刻；不符 400 statement_mismatch（statementBound）。
 *   只有当前控制成员的设备可调用；事项的控制在过去 7 天内经过“接手”的（FX3 SR2-P2-1：之后无论移交几次，按 claimedAt），回 409 delete_cooldown
 *   （运营撤销删除后同样 7 天）。
 *   中继上没有该事项（从没登记过、或刚被运营重置）时同样写墓碑（`registered: false`），之后对它的写入一律 410——同事的待发段不能把事项重新建起来。
 *   FX3（SR2-P2-2）：这种墓碑在 `deleted.jsonl` 里带 `unreg: true`、不保存任何事项数据，运营任何时候都能撤销（7 天清扫只清残留块与重置前留下的登记行，
 *   不把它变成不可撤销）——本所任何一台设备都能给一个没登记的编号立墓碑，不能因此让这个编号永久不能同步。
 *   **7 天软删除**（D-330 第 3 条）：先记访问审计（含控制来源 first / handoff / claim 与时刻），再写墓碑——墓碑立即生效（读写一律 410 `matter_deleted`，
 *   取新段里不再出现），块与登记行保留 7 天：期内运营“按事项重置”（relay.reset）撤销墓碑、原样恢复；到期由清扫删块，并把登记日志里该事项的段登记换成
 *   不带任何元数据的占位登记（固定的占位事项编号 + 一条占位重置记录：1.8.0 也读得回，其他事项的游标不受影响）、移交 / 重置记录删掉。
 *   墓碑另存在 `deleted.jsonl`（1.8.0 不读：只回滚中继代码时该律所照常可用，被删的事项在 7 天内仍按原样可见、到期清除后按“没有这个事项”可被重新登记——
 *   见运维手册 5.4 回滚说明；重新升级后墓碑照旧生效）。回复丢失后同一成员原样重试回成功。与运营“按事项重置”（故障恢复、会触发全量重发）是两回事；
 * - 运营 `DELETE /v1/relay/ops/tenants/<租户>`（律所退约整体删除，权限 tenant.purge）与 `DELETE /v1/relay/ops/tenants/<租户>/matters/<事项>`
 *   （中继上的事项状态异常时按事项重置，例如被抢先登记；复核 S11A-04；权限 relay.reset。第 74 批：对 7 天内被删除的事项是“撤销删除”，原样恢复；
 *   FX3：对写墓碑时中软上没有登记的事项（unreg），任何时候都是“撤销删除”——回 `{restored: true, registered: false}`，之后按“没有这个事项”可重新登记）。都须按人运营签名（v9.3 A-10），
 *   先记访问审计（运营编号与密钥编号取自核验过的签名）。
 *
 * 写入规则（复核 S11A-03/04、S11B-01/02）：
 * - 段编号必须是 `seg_<写入设备>_<时间>_<8 位十六进制>` 的完整格式（只能以自己的设备写段，前缀相同的设备不会混淆）；
 * - 事项的**控制成员** = 第一个登记该事项的成员（取自凭据，不是自报）。只有控制成员能提升纪元（可一次升多级：负责人离线期间
 *   连续轮换也能恢复），提升即整体替换读者——成员移出须轮换密钥，被移出的设备从此取不到任何段与块；
 *   其他读者登记与当前纪元持平的段（读者取并集），声明更高纪元回 409 `epoch_not_established`（可恢复，等控制成员的段先到）；
 * - 事项已存在时写入设备必须是当前读者。
 * 律所策略（share_relay）不允许时一律拒绝（按订阅二次核对；订阅过旧按不允许）。
 *
 * V55（C4，根治 D-330；G0⑨）：团队事项另按**成员链**核对。
 * - `POST /v1/relay/matters/<事项>/chain` 交成员链（成员事件行：编号、角色、设备编号、公钥与摘要）；`GET` 同一路径看链头。证书须律所根签、设备须进过
 *   控制面的设备目录，资格、吊销、并发与内核同一套判定（firm-trust matter-chain.ts）。
 * - 首次交链定起点：事项已登记过的，起点须由现任控制成员签、或由他本人来交，且他在这条链上当过负责人（否则任何读者都能自己编一条链把别人关在外面）；
 *   没登记过的，提交者须是链上在册负责人。之后起点不换。
 * - 有链的事项：查缺、上传、登记、移交、接手、删除一律先核“调用者此刻在册、角色可写”；提升纪元、移交、接手、删除另须是负责人。**建立后不退回旧规则**，
 *   运营按事项重置也不清链（重置后仍只有链上成员能把事项重新登记起来）；链本身有问题时运营另行清除（`DELETE /v1/relay/ops/…/chain`，只许对没有登记的事项）。
 * - 没有链的事项：照旧规则放行并计数（旧客户端不会因为云端升级写不进）；律所管理员要求“必须有链”后一律 409 member_chain_required。
 * - 删除团队事项：须有本所风控的确认（控制面签名订阅给出），确认人不能是发起删除的人、声明作者或链上的在册负责人；声明须是在册负责人的设备签的。个人工作室照旧。
 *   执行后报给控制面（`r/<事项>.json` 落盘、收下才删），律所的治理文件据此把这份确认再列 180 天。
 * - 读取也按链：链上已移出的人，哪怕负责人的电脑还没轮换密钥，取新段、取历史、取块都拒。链上从没有过的读者照旧能取（链可能落后）。
 * - 中软运营的重置、撤销删除、清链：团队事项须律所管理员提出、风控确认（控制面核对、记进本所审计并通知）；整体删除只许已终止的律所。
 * - `GET /v1/relay/rekey-needed`：本设备是读者的事项里，读者仍含已吊销设备、已离开团队或已不在册的人的（须轮换密钥）。
 *
 * v0 偏离（如实，D-90/D-91）：存储为本地目录（块文件 + 每租户一份只追加的登记日志，fsync 后才回复；写入失败截回原长度；
 * 某个租户的日志损坏只让该租户不可用）；保留期不按律所策略自动删除；未登记的块 24 小时后按残留删除。
 */
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { KeyObject } from "node:crypto";
import { canonicalJson } from "@zr-legal/keys";
import { checkDeleteStatement, checkEventRow, everOwners, WRITER_ROLES, type ChainAnchors, type ChainDevices, type ChainEventRow, type ConfirmedMatterAction, type GatewayFeedView, type RelayDeletedEvent, type RelayOp, type RelayOpAsk } from "@zr-legal/firm-trust";
import { CHAIN_EVENTS_MAX, CHAIN_IDLE_PER_AUTHOR, CHAIN_OWNER_RESERVE, OLD_KEY_GRACE_MS, CHAIN_MAX_BYTES, CHAIN_ROWS_MAX, ChainStaging, chainPath, isPartialBatch, loadChains, put, rootCandidates, rootLine, rowLine, structurallySound, viewOf, type ChainState } from "./chain-store.ts";
import { verifySeatToken, SeatTokenError, type SeatClaims } from "@zr-legal/seat-token";
import { OpsAuthError, type OpsGuard, type OpsPermission } from "@zr-legal/ops-auth";

/** 事项编号：`mat_` + UUID（随机生成，不含事项名或时间）。 */
export const MATTER_ID_RE = /^mat_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
export const MEMBER_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
/** 段编号的完整格式：seg_<设备>_<时间（base36）>_<8 位十六进制>。 */
export const SEGMENT_ID_RE = /^seg_[A-Za-z0-9_-]{1,200}_[0-9a-z]{1,13}_[0-9a-f]{8}$/;
const SEGMENT_TAIL_RE = /^[0-9a-z]{1,13}_[0-9a-f]{8}$/;
export const CID_RE = /^[0-9a-f]{64}$/;
const TENANT_RE = /^[A-Za-z0-9_-]{1,80}$/;
/** 单块上限。 */
export const RELAY_CHUNK_MAX = 4 * 1024 * 1024;
/** 一段至多 64 块（256 MiB）。 */
export const RELAY_MAX_SEGMENT_CHUNKS = 64;
/** 一段引用的密文块至多 16384 个块（约 64 GiB 材料；大案首次同步也够用）。 */
export const RELAY_MAX_BLOB_CHUNKS = 16384;
export const RELAY_MAX_READERS = 1000;
export const RELAY_FEED_BATCH = 200;
export const RELAY_HAVE_MAX = 512;
export const RELAY_WAIT_MS = 25_000;
/** 每台设备同时挂起的长轮询、每个租户的总数。 */
export const RELAY_WAITERS_PER_DEVICE = 4;
export const RELAY_WAITERS_PER_TENANT = 2000;
/** 已上传、未被任何登记段引用的块：24 小时后按残留删除。 */
export const RELAY_UNCOMMITTED_TTL_MS = 24 * 3600_000;
/** 每租户存储上限（缺省 50 GiB；第 74 批起 relay.json 的 tenant_max_bytes 可改，见运维手册 5.4）。 */
export const RELAY_DEFAULT_TENANT_BYTES = 50 * 1024 ** 3;
/** 每台设备“已上传、尚未登记”的字节上限（复核 S11A-07：一台设备不能用未登记的块占满全所存储）。 */
export const RELAY_DEFAULT_DEVICE_PENDING_BYTES = 2 * 1024 ** 3;
/** 第 74 批（D-330 第 3 条）：负责人删除后保留 7 天（软删除）——墓碑立即生效，块与登记行到期才删；期内运营可撤销。 */
export const RELAY_DELETE_GRACE_MS = 7 * 24 * 3600_000;
/** 第 74 批（D-330 第 3 条）：经“接手”得到控制的成员，自接手起 7 天内不能删除；运营撤销删除后同样 7 天内不能再删。 */
export const RELAY_DELETE_LOCK_MS = 7 * 24 * 3600_000;
/** 第 74 批（D-330 第 2 条）：删除声明（负责人设备签名的成员链 deleted 事件；中继不验签）的上限。 */
export const RELAY_STATEMENT_MAX = 4096;
/** 第 74 批 FX3（SR2-P3-1）：删除声明的时刻至多比中继时钟快这么多（时钟偏差）；更晚的拒收（400 statement_mismatch，客户端排队重试即自愈）。 */
export const RELAY_STATEMENT_SKEW_MS = 10 * 60_000;
/**
 * 第 74 批（D-330 第 6 条）：到期清除后占序号的占位登记用的事项编号（固定、不是任何真实事项；各接口按“编号不合格”拒收）。
 * 占位登记是 1.8.0 也认的段登记形状，紧跟一条该编号的重置记录（1.8.0 读回时把它当作被重置过的事项，不要求块存在）。
 */
export const RELAY_GAP_MID = "mat_00000000-0000-0000-0000-000000000000";
const GAP_ZERO = "0".repeat(64);
const GAP_AT = "1970-01-01T00:00:00.000Z";
const placeholderLine = (seq: number) =>
  JSON.stringify({ seq, mid: RELAY_GAP_MID, sid: "seg_gap_0_00000000", dev: "gap", uid: "gap", sha: GAP_ZERO, size: 1, chunks: [GAP_ZERO], blobs: [], epoch: 1, readers: ["gap"], at: GAP_AT });
const GAP_RESET_LINE = JSON.stringify({ k: "reset", mid: RELAY_GAP_MID, at: GAP_AT, operator: "gap" });
/** 真实事项编号（不是占位编号）。 */
const matterIdOk = (mid: string) => MATTER_ID_RE.test(mid) && mid !== RELAY_GAP_MID;
const MAX_JSON = 2 * 1024 * 1024;

export interface SegEntry {
  seq: number;
  mid: string;
  sid: string;
  dev: string;
  /** 写入成员（取自凭据）。 */
  uid: string;
  sha: string;
  size: number;
  chunks: string[];
  blobs: string[];
  epoch: number;
  readers: string[];
  at: string;
}
/** 运营按事项重置的记录（登记日志里与段登记交替出现，不占序号）。 */
interface ResetRecord {
  k: "reset";
  mid: string;
  at: string;
  operator: string;
}
interface MatterState {
  /** 控制成员：第一个登记该事项的成员；只有它能提升纪元。 */
  controller: string;
  epoch: number;
  readers: Set<string>;
  segs: Map<string, SegEntry>;
  /** 已被登记段引用的块。 */
  committed: Set<string>;
  /** 最近一次控制成员移交（第 12 批第三轮复核 S12A-12：回复丢失后原样重试即成功）。 */
  lastControl?: { by: string; to: string };
  /** 第 74 批（D-330）：控制成员的来源与时刻（first = 最先登记、handoff = 移交、claim = 接手；按登记日志推出，访问审计记它，接手后 7 天内不能删除）。 */
  ctl: { via: "first" | "handoff" | "claim"; at: string };
}
/** 第 74 批（D-320 / D-330）：墓碑。purged = 7 天到期、块与登记行已清除（之后不能再撤销；unreg 的除外，FX3 SR2-P2-2）。 */
interface Tomb {
  at: string;
  by: string;
  /** 负责人设备签名的删除声明（中继不解析；410 时原样返回）；第 74 批早期开发版写在登记日志里的墓碑没有。 */
  statement: string | null;
  /** 已清除（块已删、内存里段已变空位）。 */
  purged: boolean;
  /** “已清除”已记进墓碑文件、登记日志已压缩（清除时压缩失败为 false，下次清扫补做）。 */
  logged: boolean;
  /**
   * 第 74 批 FX3（SR2-P2-2）：写墓碑时中软上没有登记这个事项（从没登记过、或刚被运营重置）——墓碑不保存任何事项数据，
   * 只拦之后的写入；运营任何时候都能撤销（不受 7 天限制），7 天清扫只清残留、不把它变成不可撤销。
   */
  unreg: boolean;
}
interface ChunkInfo {
  size: number;
  /** 上传时刻（毫秒；未登记的按它清残留）。 */
  at: number;
  /** 上传设备（只在本进程内记，用于未登记字节的按设备上限；重启后读回的块不计入任何设备）。 */
  dev: string | null;
}
interface TenantState {
  tid: string;
  dir: string;
  entries: SegEntry[];
  /** 已被运营重置的段（按序号）：不再出现在取新段与历史里。 */
  gone: Set<number>;
  matters: Map<string, MatterState>;
  /** 各事项被运营重置的次数（“重置代数”，第四轮复核 S11B-36/37）：登记、取历史、取新段与“事项不存在”的回复都带上，客户端据此确定地发现重置。 */
  resets: Map<string, number>;
  /** 被重置过的事项在重置时的读者（第五轮复核 S11A-46：“事项不存在”只对这些设备带重置代数，其他同所设备探测不到重置）。 */
  resetReaders: Map<string, Set<string>>;
  /** `${mid}/${cid}` → 大小、上传时刻与上传设备。 */
  chunks: Map<string, ChunkInfo>;
  bytes: number;
  /** 每台设备未登记的字节（含正在上传的预留）。 */
  pending: Map<string, number>;
  /** 正在整体删除：在途请求读完请求体后发现即放弃（复核 S11A-09）。 */
  purging: boolean;
  /** 第 74 批（D-320 / D-330）：负责人删除过的事项（墓碑；7 天内运营可撤销，到期清除后永久——未登记的 unreg 墓碑任何时候可撤销）：之后对它的读写一律 410 matter_deleted。 */
  deleted: Map<string, Tomb>;
  /** 第 74 批（D-330）：运营撤销删除的时刻（之后 7 天内不能再删）。 */
  restoredAt: Map<string, string>;
  /**
   * 第 74 批 FX3（SR2-P2-1）：最近一次经“接手”（claim）取得控制的时刻（按登记日志推出）。之后的移交不清它、运营按事项重置也不清它（只在到期清除时删）：
   * 只要事项的控制在过去 7 天内经过接手，无论之后移交几次，删除一律 409 delete_cooldown——“接手 → 移交给同伙 → 移交回来 → 删除”绕不过冷却。
   */
  claimedAt: Map<string, string>;
  /** V55 C4：各团队事项的成员链（没有 = 还没交过，照旧规则）。 */
  chains: Map<string, ChainState>;
}

export interface RelayAccessRecord {
  at: string;
  /**
   * matter_delete：负责人（当前控制成员）删除事项时删掉中软上的副本（第 74 批，D-320）；matter_purge：删除 7 天到期、块与登记行清除；
   * matter_restore：运营撤销 7 天内的删除；control_claim：控制成员已离开、由读者接手（D-315，D-330 起记审计）。
   */
  action: "tenant_purge" | "matter_reset" | "matter_delete" | "matter_purge" | "matter_restore" | "control_claim" | "chain_established" | "chain_cleared";
  /** V55 G0⑨：删除所依据的确认记录与确认人（团队事项）；运营动作记律所那份申请的编号。 */
  confirmation?: string;
  confirmed_by?: string;
  /** 运营编号（取自核验过的签名）；负责人删除时没有。 */
  operator?: string;
  /** 运营用的密钥编号；负责人删除时没有。 */
  op_key?: string;
  /** 授权所依据的运营名册版本；负责人删除时没有。 */
  roster_version?: number;
  /** 第 74 批：负责人删除时的成员编号与设备编号（取自凭据）。 */
  member?: string;
  device?: string;
  /** 第 74 批（D-330）：删除 / 接手时控制成员的来源（first 最先登记 / handoff 移交 / claim 接手；中继上没有该事项为 none）与时刻。 */
  control?: "first" | "handoff" | "claim" | "none";
  control_at?: string;
  /** 第 74 批 FX3（SR2-P2-1）：删除时这个事项最近一次经接手取得控制的时刻（没有接手过不带）。 */
  claimed_at?: string;
  /** 接手时的原控制成员。 */
  previous?: string;
  tid: string;
  mid?: string;
  /**
   * 这次**实际从磁盘删掉**的密文字节（第 74 批 FX10，M8 / 验收 P3-7 理顺）：matter_purge（7 天到期清除）、matter_reset、tenant_purge 为删掉的块字节；
   * matter_delete 是软删除，删除那一刻什么都没删——恒为 0（1.9.0 早期开发版这里记的是事项字节，与磁盘不符）；matter_restore、control_claim 为 0。
   */
  removed_bytes: number;
  /** 第 74 批 FX10（M8）：只在 matter_delete（result ok）上带——这个事项此刻在中继上的块字节，7 天软删除到期清除时才删（届时 matter_purge 的 removed_bytes 记实际删掉的）。 */
  pending_bytes?: number;
  result: string;
}

/** 控制面回答“运营此刻能不能动手”：不行时带状态码与代码，中继原样转给运营。 */
export type RelayOpAnswer = { ok: true; confirmation_id: string | null } | { ok: false; status: number; code: string; message?: string };
/** V55：中继调控制面的两个服务间接口（实现见 control-client.ts）。 */
export interface RelayControl {
  authorize(q: RelayOpAsk): Promise<RelayOpAnswer>;
  /** 返回是否收下（没收下的留着重发）。 */
  report(events: RelayDeletedEvent[]): Promise<boolean>;
}

export interface RelayApiOptions {
  dir: string;
  keys: ReadonlyMap<string, KeyObject>;
  /**
   * 吊销集与律所策略（share_relay）；生产形态必须提供。
   * 第 74 批（D-315）：另读离开团队的成员（departedMember，订阅不新鲜时为 false）与订阅新鲜度（fresh）——只用于开放“接手控制”；没有实现即不开放。
   */
  feed?: Pick<GatewayFeedView, "revokedDevice" | "revokedSeat" | "staleDeviceCredential" | "shareRelayAllowed" | "departedMember" | "fresh" | "governanceKnown" | "teamTenant" | "firmRoot" | "feedDevice" | "deviceListed" | "keyRetiredAt" | "deleteConfirmation" | "memberChainRequired" | "isolatedMatter"> & { refresh?: () => Promise<void> };
  /** 测试与开发形态：不经订阅、直接认定律所允许（生产禁用）。 */
  allowAllTenants?: boolean;
  tenantMaxBytes?: number;
  devicePendingBytes?: number;
  /** 运营按人鉴权（v9.3 A-10，`@zr-legal/ops-auth`）：没有 = 运营接口不开放（404）。共享运营口令已停用。 */
  opsGuard?: OpsGuard;
  accessLog?: (r: RelayAccessRecord) => void;
  /**
   * V55：运营动手（重置、撤销删除、清链、整体删除）前先问控制面，删除执行后报给控制面。生产形态没有它，运营接口一律 503 control_plane_required；
   * 开发形态没有它时，团队事项一律 409（不能绕过律所确认），个人工作室照旧。
   */
  control?: RelayControl;
  /** 执行报告重发的间隔（缺省 30 秒；用例可调）。 */
  reportEveryMs?: number;
  production?: boolean;
  now?: () => number;
  waitMs?: number;
  /**
   * 第 74 批 FX10（M8）：只给用例——定时清扫（未登记块 24 小时、删除满 7 天的清除）的间隔，缺省 1 小时。生产入口（cloud-serve.mjs）不传、relay.json 没有这一项；
   * 用例配合注入的 now 在真实服务进程里走“时钟到期 → 定时清扫删块 → 压缩登记日志”的原路径，不直接调 purgeDeleted。
   */
  sweepIntervalMs?: number;
  /** 测试用：登记日志写入时注入失败（复核 S11A-08）。 */
  journalWrite?: (fd: number, buf: Buffer) => void;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  /** 随错误一起回的字段（第 74 批：410 matter_deleted 带删除声明；409 delete_cooldown 带解禁时刻）。 */
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, extra: Record<string, unknown> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

const isoOk = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const uniq = (xs: string[]) => new Set(xs).size === xs.length;

/** 段编号属于这台设备：前缀精确、其后正好是“时间_8 位十六进制”（复核 S11A-14、S11B-02）。 */
export function segmentOwnedBy(sid: string, dev: string): boolean {
  const prefix = `seg_${dev}_`;
  return SEGMENT_ID_RE.test(sid) && sid.startsWith(prefix) && SEGMENT_TAIL_RE.test(sid.slice(prefix.length));
}

function fsyncPath(p: string): void {
  if (process.platform === "win32") return;
  try {
    const fd = openSync(p, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // 断电时可能丢失这次改名：生产形态由对象存储与数据库保证（D-90）
  }
}

/** 读回的登记逐条校验（坏记录让该租户不可用）。 */
function validEntry(x: unknown): x is SegEntry {
  const e = x as SegEntry;
  if (!e || typeof e !== "object" || !Number.isSafeInteger(e.seq) || e.seq < 1) return false;
  if (!MATTER_ID_RE.test(String(e.mid)) || !segmentOwnedBy(String(e.sid), String(e.dev)) || !DEVICE_ID_RE.test(String(e.dev)) || !MEMBER_ID_RE.test(String(e.uid))) return false;
  if (!CID_RE.test(String(e.sha)) || !Number.isSafeInteger(e.size) || e.size < 1 || !Number.isSafeInteger(e.epoch) || e.epoch < 1 || !isoOk(e.at)) return false;
  if (!Array.isArray(e.chunks) || e.chunks.length < 1 || e.chunks.some((c) => !CID_RE.test(String(c)))) return false;
  if (!Array.isArray(e.blobs) || e.blobs.some((c) => !CID_RE.test(String(c)))) return false;
  if (!Array.isArray(e.readers) || e.readers.length < 1 || e.readers.some((d) => !DEVICE_ID_RE.test(String(d)))) return false;
  return true;
}
/** 按事项重置：记下重置时的读者，删掉事项状态，重置代数加一。 */
function noteReset(t: TenantState, mid: string): void {
  const prev = t.resetReaders.get(mid) ?? new Set<string>();
  for (const d of t.matters.get(mid)?.readers ?? []) prev.add(d);
  t.resetReaders.set(mid, prev);
  t.matters.delete(mid);
  t.resets.set(mid, (t.resets.get(mid) ?? 0) + 1);
}

/** 控制成员移交的记录（第 12 批；登记日志里与段登记交替出现，不占序号）。 */
interface ControlRecord {
  k: "control";
  mid: string;
  to: string;
  by: string;
  at: string;
  /** 发起设备（第三轮复核 S12A-18；旧记录没有）。接手（via = claim）时是接手者的设备。 */
  dev?: string;
  /** 第 74 批（D-315）：claim = 控制成员已离开、由 to 接手（by 是原控制成员）；缺省 = 由 by 移交。 */
  via?: "claim";
}
function validControl(x: unknown): x is ControlRecord {
  const r = x as ControlRecord;
  return (
    !!r &&
    r.k === "control" &&
    MATTER_ID_RE.test(String(r.mid)) &&
    MEMBER_ID_RE.test(String(r.to)) &&
    MEMBER_ID_RE.test(String(r.by)) &&
    isoOk(r.at) &&
    (r.dev === undefined || DEVICE_ID_RE.test(String(r.dev))) &&
    (r.via === undefined || r.via === "claim")
  );
}
/** 按日志先后应用移交：只有当时的控制成员发起的才生效（事项被重置过则不在）。接手另记进 claimedAt（之后的移交不清，SR2-P2-1）。 */
function applyControl(t: TenantState, r: ControlRecord): void {
  const m = t.matters.get(r.mid);
  if (m && m.controller === r.by) {
    m.controller = r.to;
    m.lastControl = { by: r.by, to: r.to };
    m.ctl = { via: r.via === "claim" ? "claim" : "handoff", at: r.at };
    if (r.via === "claim") {
      const was = Date.parse(t.claimedAt.get(r.mid) ?? "");
      if (!(was >= Date.parse(r.at))) t.claimedAt.set(r.mid, r.at);
    }
  }
}

/**
 * 第 74 批（D-320 / D-330）：墓碑记录，存在每个租户的 `deleted.jsonl`（与登记日志分开：1.8.0 只读登记日志，只回滚代码时该律所照常可用）。
 * statement 是负责人设备签名的删除声明（中继不解析）。第 74 批早期开发版曾把墓碑写进登记日志（只有 at / by / k / mid）——读回时按“已清除”的墓碑迁到这里。
 */
interface DeleteRecord {
  k: "deleted";
  mid: string;
  at: string;
  by: string;
  statement?: string | null;
  /** 第 74 批 FX3（SR2-P2-2）：写墓碑时中软上没有登记这个事项（只有这时才带，值恒为 true；之前写的墓碑没有这一项 = 登记过）。 */
  unreg?: true;
}
function validDelete(x: unknown, legacy: boolean): x is DeleteRecord {
  const r = x as DeleteRecord;
  if (!r || r.k !== "deleted" || !matterIdOk(String(r.mid)) || !isoOk(r.at) || !MEMBER_ID_RE.test(String(r.by))) return false;
  if (legacy) return Object.keys(r).sort().join(",") === "at,by,k,mid";
  const keys = Object.keys(r).sort().join(",");
  if (keys !== "at,by,k,mid,statement" && !(keys === "at,by,k,mid,statement,unreg" && r.unreg === true)) return false;
  return r.statement === null || (typeof r.statement === "string" && r.statement.length > 0 && Buffer.byteLength(r.statement, "utf8") <= RELAY_STATEMENT_MAX);
}
/**
 * 第 74 批 FX3（SR2-P3-1）：删除声明须绑定删除者与时刻——中继不验签（签名、证书链与“是不是在册负责人”由同事电脑核验），只核：
 * 是一条 deleted 成员事件、租户与事项编号一致、作者设备 = 这次请求的凭据设备、时刻不晚于中继时钟 + 10 分钟、不早于该事项最近一次被运营撤销删除的时刻。
 * 这样一份旧的、真实的负责人声明（任何读者都能从 410 拿到）不能被另一台设备拿来删，也不能在运营撤销删除之后原样再用一次。纯函数。
 */
export function statementBound(statement: string, o: { tid: string; mid: string; dev: string; now: number; notBefore: number | null }): boolean {
  let x: unknown;
  try {
    x = JSON.parse(statement);
  } catch {
    return false;
  }
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const p = (x as { p?: unknown }).p as Record<string, unknown> | null | undefined;
  if (!p || typeof p !== "object" || Array.isArray(p)) return false;
  if (p.kind !== "deleted" || p.tenant !== o.tid || p.matter_id !== o.mid || p.author_device !== o.dev) return false;
  const at = typeof p.at === "string" ? Date.parse(p.at) : NaN;
  if (!Number.isFinite(at) || at > o.now + RELAY_STATEMENT_SKEW_MS) return false;
  return o.notBefore === null || at >= o.notBefore;
}
/** 运营撤销 7 天内的删除。 */
interface RestoreRecord {
  k: "restored";
  mid: string;
  at: string;
  operator: string;
}
/** 删除 7 天到期：块与登记行已清除（之后不能撤销）。 */
interface PurgedRecord {
  k: "purged";
  mid: string;
  at: string;
}
function validTombEvent(x: unknown): x is RestoreRecord | PurgedRecord {
  const r = x as RestoreRecord | PurgedRecord;
  if (!r || !matterIdOk(String(r.mid)) || !isoOk(r.at)) return false;
  if (r.k === "restored") return typeof (r as RestoreRecord).operator === "string" && Object.keys(r).sort().join(",") === "at,k,mid,operator";
  return r.k === "purged" && Object.keys(r).sort().join(",") === "at,k,mid";
}
/** 第 74 批早期开发版的空位记录（只读回，不再写；清除时换成占位登记）。 */
interface GapRecord {
  k: "gap";
  from: number;
  to: number;
}
function validGap(x: unknown): x is GapRecord {
  const r = x as GapRecord;
  return !!r && r.k === "gap" && Number.isSafeInteger(r.from) && Number.isSafeInteger(r.to) && r.from >= 1 && r.to >= r.from && Object.keys(r).sort().join(",") === "from,k,to";
}
/** 空位：只占序号（mid 为空串，永远在 gone 里，取新段与历史都跳过）。 */
const gapEntry = (seq: number): SegEntry => ({ seq, mid: "", sid: "", dev: "", uid: "", sha: "", size: 0, chunks: [], blobs: [], epoch: 0, readers: [], at: "" });
/** 清除事项的内存部分（7 天到期）：段变空位（去掉元数据）、事项状态与重置记录删掉。墓碑、块文件与登记日志由调用方处理。 */
function noteDelete(t: TenantState, mid: string): void {
  for (let i = 0; i < t.entries.length; i++) {
    const e = t.entries[i]!;
    if (e.mid !== mid) continue;
    t.entries[i] = gapEntry(e.seq);
    t.gone.add(e.seq);
  }
  t.matters.delete(mid);
  t.resets.delete(mid);
  t.resetReaders.delete(mid);
  t.restoredAt.delete(mid);
  t.claimedAt.delete(mid);
}

function validReset(x: unknown): x is ResetRecord {
  const r = x as ResetRecord;
  return !!r && r.k === "reset" && MATTER_ID_RE.test(String(r.mid)) && isoOk(r.at) && typeof r.operator === "string";
}

/**
 * 按纪元规则合入一段：新事项——写入成员成为控制成员；更高纪元（只有控制成员能登记）整体替换读者；
 * 持平纪元——只有控制成员的段能加读者（第二轮复核 S11A-25：其他读者不能把任意设备加进来，堵住借读者身份投递伪造事项的通道）；更旧不动。
 */
function applyEntry(t: TenantState, e: SegEntry): void {
  let m = t.matters.get(e.mid);
  if (!m) {
    m = { controller: e.uid, epoch: e.epoch, readers: new Set(e.readers), segs: new Map(), committed: new Set(), ctl: { via: "first", at: e.at } };
    t.matters.set(e.mid, m);
  } else if (e.epoch > m.epoch) {
    m.epoch = e.epoch;
    m.readers = new Set(e.readers);
  } else if (e.epoch === m.epoch && e.uid === m.controller) for (const d of e.readers) m.readers.add(d);
  m.segs.set(e.sid, e);
  for (const c of [...e.chunks, ...e.blobs]) m.committed.add(c);
}

export function createRelayApi(o: RelayApiOptions): Server & {
  sweep(): number;
  /** 第 74 批（D-330）：清除删除满 7 天的事项（删块、登记日志里换成占位登记）；返回清除的事项数。at 缺省为当前时刻（用例可传未来时刻）。 */
  purgeDeleted(at?: number): number;
  tenant(tid: string): {
    entries: SegEntry[];
    bytes: number;
    chunkFiles: string[];
    controller(mid: string): string | null;
    /** 第 74 批（D-330）：控制成员的来源与时刻。 */
    controlOf(mid: string): { via: string; at: string } | null;
    /** 有墓碑的事项（含已清除的）。 */
    deleted: string[];
    /** 已清除（7 天到期）的事项。 */
    purged: string[];
    /** 第 74 批 FX3（SR2-P2-2）：写墓碑时中软上没有登记的事项（运营任何时候都能撤销）。 */
    unregistered: string[];
    /** 第 74 批 FX3（SR2-P2-1）：最近一次经接手取得控制的时刻。 */
    claimedAt(mid: string): string | null;
  } | null;
  /** 第 74 批（C-5）：指标——每个租户存了多少字节（只有租户编号与字节数，不带事项编号）与每租户上限。 */
  metrics(): { tenant_max_bytes: number; tenants: { tid: string; bytes: number }[]; /** V55：没有成员链、按旧规则收下的登记数。 */ legacy_writes: number; /** 按链拒收的次数（按原因代码）。 */ chain_denied: Record<string, number>; /** 有链的事项数。 */ chains: number; };
  readonly instance: string;
} {
  const now = o.now ?? Date.now;
  const iso = (t = now()) => new Date(t).toISOString();
  const production = o.production ?? process.env.NODE_ENV === "production";
  if (production && !o.feed) throw new Error("生产形态必须接控制面订阅（吊销集与律所策略）");
  if (production && o.allowAllTenants) throw new Error("生产形态不得跳过律所策略核对");
  if ((o as { opsSecret?: unknown }).opsSecret !== undefined) throw new Error("共享运营口令已停用（v9.3 A-10）：改用 opsGuard（按人运营凭据）");
  if (o.opsGuard && o.opsGuard.audience !== "relay") throw new Error("运营守卫的受众须为 relay");
  const tenantMax = o.tenantMaxBytes ?? RELAY_DEFAULT_TENANT_BYTES;
  // 第 74 批（C-5）：每租户上限可配（relay.json 的 tenant_max_bytes）——须为正整数字节
  if (!Number.isSafeInteger(tenantMax) || tenantMax < 1) throw new Error("tenantMaxBytes 须为正整数（字节）");
  const devicePendingMax = o.devicePendingBytes ?? RELAY_DEFAULT_DEVICE_PENDING_BYTES;
  const waitMs = o.waitMs ?? RELAY_WAIT_MS;
  const sweepEvery = o.sweepIntervalMs ?? 3600_000;
  if (!Number.isSafeInteger(sweepEvery) || sweepEvery < 10) throw new Error("sweepIntervalMs 须为不小于 10 的整数（毫秒）");
  mkdirSync(join(o.dir, "t"), { recursive: true, mode: 0o700 });
  // 实例编号（复核 S11B-13）：中继重建或迁移后编号变化，客户端据此重置游标与历史
  const instPath = join(o.dir, "instance");
  if (!existsSync(instPath)) writeFileSync(instPath, randomBytes(12).toString("hex"), { mode: 0o600 });
  const instance = readFileSync(instPath, "utf8").trim();
  if (!/^[0-9a-f]{24}$/.test(instance)) throw new Error("中继实例编号文件格式不符");
  const access = o.accessLog ?? ((r: RelayAccessRecord) => appendFileSync(join(o.dir, "access.jsonl"), `${JSON.stringify(r)}\n`, { mode: 0o600 }));
  const tenants = new Map<string, TenantState>();
  /** 某租户的登记日志或目录读回失败：只让这个租户不可用（复核 S11A-08），其余律所照常。 */
  const badTenants = new Set<string>();
  const waiters = new Map<string, Set<{ dev: string; done: () => void }>>();

  const tenantDir = (tid: string) => join(o.dir, "t", tid);
  const journalOf = (t: TenantState) => join(t.dir, "journal.jsonl");
  const chunkPath = (t: TenantState, mid: string, cid: string) => join(t.dir, "m", mid, cid);
  const deletedOf = (t: TenantState) => join(t.dir, "deleted.jsonl");
  const fresh = (tid: string): TenantState => ({
    tid,
    dir: tenantDir(tid),
    entries: [],
    gone: new Set(),
    matters: new Map(),
    resets: new Map(),
    resetReaders: new Map(),
    chunks: new Map(),
    bytes: 0,
    pending: new Map(),
    purging: false,
    deleted: new Map(),
    restoredAt: new Map(),
    claimedAt: new Map(),
    chains: new Map(),
  });

  /** 追加一行并 fsync；写入失败把文件截回写入前的长度（复核 S11A-08：不留半行）；截不回去即该租户不可用。登记日志与墓碑文件共用。 */
  function appendLine(t: TenantState, path: string, line: Buffer, inject?: (fd: number, buf: Buffer) => void): void {
    mkdirSync(t.dir, { recursive: true, mode: 0o700 });
    const fd = openSync(path, "a", 0o600);
    let before = -1;
    try {
      before = fstatSync(fd).size;
      if (inject) inject(fd, line);
      else {
        let off = 0;
        while (off < line.length) off += writeSync(fd, line, off);
      }
      fsyncSync(fd);
    } catch (e) {
      try {
        if (before >= 0) ftruncateSync(fd, before);
        fsyncSync(fd);
      } catch {
        // 截不回去：该租户此后不可用（重启时按读回规则处理），避免后续记录接在坏行后面
        badTenants.add(t.tid);
      }
      throw e;
    } finally {
      closeSync(fd);
    }
  }
  const appendTomb = (t: TenantState, rec: DeleteRecord | RestoreRecord | PurgedRecord) => appendLine(t, deletedOf(t), Buffer.from(`${JSON.stringify(rec)}\n`, "utf8"));

  /**
   * 第 74 批（D-320 / D-330）：压缩登记日志——已清除（删除满 7 天）事项的段登记换成不带元数据的占位登记（每个序号一行，占位事项编号固定），
   * 它的移交、重置记录删掉；早期开发版的空位行同样换成占位登记、早期写进登记日志的墓碑删掉（已迁到 deleted.jsonl）。
   * 有占位登记时末尾补一条占位编号的重置记录：1.8.0 读回时把占位当作被重置过的事项（不要求块存在），只回滚代码不会让该律所不可用。
   * 写临时文件、fsync、改名（全程同步执行：与登记追加不会交错）；中途失败原文件不动，下次清扫或启动读回时补做。
   */
  function compactJournal(t: TenantState): void {
    const jp = journalOf(t);
    if (!existsSync(jp)) return;
    const cleared = (mid: unknown) => typeof mid === "string" && (mid === RELAY_GAP_MID || !!t.deleted.get(mid)?.purged);
    const out: string[] = [];
    let placeholders = false;
    for (const line of readFileSync(jp, "utf8").split("\n")) {
      if (!line) continue;
      const e = JSON.parse(line) as { k?: unknown; mid?: unknown; seq?: unknown; from?: unknown; to?: unknown };
      if (e.k === "gap") {
        for (let q = Number(e.from); q <= Number(e.to); q++) out.push(placeholderLine(q));
        placeholders = true;
        continue;
      }
      if (e.k === undefined && cleared(e.mid)) {
        out.push(placeholderLine(Number(e.seq)));
        placeholders = true;
        continue;
      }
      if (e.k === "deleted") continue;
      if ((e.k === "control" || e.k === "reset") && cleared(e.mid)) continue;
      out.push(line);
    }
    if (placeholders) out.push(GAP_RESET_LINE);
    const tmp = join(t.dir, `.journal-${randomBytes(6).toString("hex")}.tmp`);
    const fd = openSync(tmp, "w", 0o600);
    try {
      const buf = Buffer.from(out.length ? `${out.join("\n")}\n` : "", "utf8");
      let off = 0;
      while (off < buf.length) off += writeSync(fd, buf, off);
      fsyncSync(fd);
    } catch (e) {
      closeSync(fd);
      rmSync(tmp, { force: true });
      throw e;
    }
    closeSync(fd);
    renameSync(tmp, jp);
    fsyncPath(t.dir);
  }

  /** 读一份只追加的记录文件：最后一行没有换行（写入中断、没有回复过成功）截掉；返回逐行解析的记录（坏行抛错）。 */
  const readLines = (path: string, tid: string, what: string): unknown[] => {
    if (!existsSync(path)) return [];
    const raw = readFileSync(path, "utf8");
    const lines = raw.split("\n");
    const tail = lines.pop() ?? "";
    if (tail !== "") truncateSync(path, Buffer.byteLength(raw) - Buffer.byteLength(tail));
    return lines.map((line) => {
      try {
        return JSON.parse(line) as unknown;
      } catch {
        throw new Error(`中继${what}有坏行（租户 ${tid}）`);
      }
    });
  };

  // ─── 读回：登记日志逐行校验（最后一行写了一半的截掉）；墓碑文件；块文件与登记核对 ───
  const load = (tid: string): TenantState => {
    const t = fresh(tid);
    let needsCompact = false;
    /** 早期开发版写在登记日志里的墓碑（当作已清除），读完后迁到 deleted.jsonl。 */
    const legacyTombs: DeleteRecord[] = [];
    for (const e of readLines(journalOf(t), tid, "登记日志")) {
      const k = (e as { k?: unknown })?.k;
      const mid = (e as { mid?: unknown })?.mid;
      if (k === "deleted") {
        if (!validDelete(e, true) || legacyTombs.some((x) => x.mid === e.mid)) throw new Error(`中继登记日志有不合格的删除记录（租户 ${tid}）`);
        legacyTombs.push(e);
        needsCompact = true;
        continue;
      }
      if (k === "gap") {
        if (!validGap(e) || e.from !== t.entries.length + 1) throw new Error(`中继登记日志有不合格的空位记录（租户 ${tid}）`);
        for (let q = e.from; q <= e.to; q++) {
          t.entries.push(gapEntry(q));
          t.gone.add(q);
        }
        needsCompact = true;
        continue;
      }
      // 占位编号（清除后的占位登记与它的重置记录）：只占序号
      if (mid === RELAY_GAP_MID) {
        if (k === undefined) {
          if (!validEntry(e) || e.seq !== t.entries.length + 1) throw new Error(`中继登记日志有不合格的记录（租户 ${tid}）`);
          t.entries.push(gapEntry(e.seq));
          t.gone.add(e.seq);
        } else if (k !== "reset" && k !== "control") throw new Error(`中继登记日志有不合格的记录（租户 ${tid}）`);
        continue;
      }
      // 墓碑之后照样读回该事项的记录（墓碑另存；只回滚代码到 1.8.0 期间该事项可能又被登记）：一律按墓碑处理（读写 410、到期清除）
      if (k === "reset") {
        if (!validReset(e)) throw new Error(`中继登记日志有不合格的重置记录（租户 ${tid}）`);
        for (const x of t.entries) if (x.mid === e.mid) t.gone.add(x.seq);
        noteReset(t, e.mid);
        continue;
      }
      if (k === "control") {
        if (!validControl(e)) throw new Error(`中继登记日志有不合格的移交记录（租户 ${tid}）`);
        applyControl(t, e);
        continue;
      }
      if (!validEntry(e) || e.seq !== t.entries.length + 1) throw new Error(`中继登记日志有不合格的记录（租户 ${tid}）`);
      t.entries.push(e);
      applyEntry(t, e);
    }
    // 墓碑文件：删除、撤销（运营）、清除（7 天到期）按先后应用
    for (const e of readLines(deletedOf(t), tid, "墓碑文件")) {
      const k = (e as { k?: unknown })?.k;
      if (k === "deleted") {
        if (!validDelete(e, false) || t.deleted.has(e.mid)) throw new Error(`中继墓碑文件有不合格的删除记录（租户 ${tid}）`);
        t.deleted.set(e.mid, { at: e.at, by: e.by, statement: e.statement ?? null, purged: false, logged: false, unreg: e.unreg === true });
        continue;
      }
      if (!validTombEvent(e)) throw new Error(`中继墓碑文件有不合格的记录（租户 ${tid}）`);
      const tomb = t.deleted.get(e.mid);
      // 已清除的墓碑只有“写墓碑时中软上没有登记”的才能被撤销（SR2-P2-2）
      if (!tomb || (tomb.purged && !(e.k === "restored" && tomb.unreg))) throw new Error(`中继墓碑文件有不合格的${e.k === "restored" ? "撤销" : "清除"}记录（租户 ${tid}）`);
      if (e.k === "restored") {
        t.deleted.delete(e.mid);
        t.restoredAt.set(e.mid, e.at);
      } else {
        tomb.purged = true;
        tomb.logged = true;
      }
    }
    // 早期开发版写在登记日志里的墓碑：按已清除迁到墓碑文件（已迁过的不重复写）
    for (const r of legacyTombs) {
      if (t.deleted.has(r.mid)) continue;
      appendTomb(t, { k: "deleted", mid: r.mid, at: r.at, by: r.by, statement: null });
      appendTomb(t, { k: "purged", mid: r.mid, at: r.at });
      t.deleted.set(r.mid, { at: r.at, by: r.by, statement: null, purged: true, logged: true, unreg: false });
    }
    // 已清除的：内存里段变空位、事项状态删掉；登记日志里还留着它的行（清除后、压缩前中断，或回滚期间又被登记）即补做压缩
    for (const [mid, tomb] of t.deleted) {
      if (!tomb.purged) continue;
      if (t.entries.some((x) => x.mid === mid) || t.resets.has(mid) || t.resetReaders.has(mid)) needsCompact = true;
      noteDelete(t, mid);
    }
    const mdir = join(t.dir, "m");
    if (existsSync(mdir)) {
      for (const mid of readdirSync(mdir)) {
        if (!matterIdOk(mid)) throw new Error(`中继目录里有不认识的事项目录（租户 ${tid}）`);
        // 已清除的事项（清除时删块前中断）：块一并删掉
        if (t.deleted.get(mid)?.purged) {
          rmSync(join(mdir, mid), { recursive: true, force: true });
          continue;
        }
        for (const f of readdirSync(join(mdir, mid))) {
          const p = join(mdir, mid, f);
          // 崩溃留下的半成品：删除
          if (f.startsWith(".tmp-")) {
            rmSync(p, { force: true });
            continue;
          }
          if (!CID_RE.test(f)) throw new Error(`中继目录里有不认识的文件（租户 ${tid}）`);
          const st = statSync(p);
          t.chunks.set(`${mid}/${f}`, { size: st.size, at: st.mtimeMs, dev: null });
          t.bytes += st.size;
        }
      }
    }
    // 有墓碑、还没清除的事项不核对块（到期清除时删块中途断电，重启后由下面的清扫补做）
    for (const [mid, m] of t.matters) if (!t.deleted.has(mid)) for (const c of m.committed) if (!t.chunks.has(`${mid}/${c}`)) throw new Error(`中继登记引用的块缺失（租户 ${tid}）`);
    if (needsCompact) compactJournal(t);
    // V55：成员链（已清除的事项的链一并删掉）
    t.chains = loadChains(t.dir, (mid) => !matterIdOk(mid) || !!t.deleted.get(mid)?.purged);
    return t;
  };
  for (const tid of readdirSync(join(o.dir, "t"))) {
    if (!TENANT_RE.test(tid)) throw new Error("中继目录里有不认识的租户目录");
    try {
      tenants.set(tid, load(tid));
    } catch (e) {
      badTenants.add(tid);
      // 只记错误代码（A-9 日志门禁：异常消息里可能带内容）
      console.error(`[relay] 租户 ${tid} 读回失败，暂不可用（${typeof (e as { code?: unknown }).code === "string" ? (e as { code: string }).code : (e as Error).name}）`);
    }
  }
  const tenantOf = (tid: string): TenantState => {
    if (badTenants.has(tid)) throw new HttpError(503, "tenant_unavailable");
    let t = tenants.get(tid);
    if (!t) {
      t = fresh(tid);
      tenants.set(tid, t);
    }
    return t;
  };
  /** 在途请求读完请求体后复查：租户已被整体删除（或替换）即放弃。 */
  const stillLive = (t: TenantState) => {
    if (t.purging || tenants.get(t.tid) !== t) throw new HttpError(410, "tenant_purged");
  };
  const committedIn = (t: TenantState, mid: string, cid: string) => !!t.matters.get(mid)?.committed.has(cid);
  const releasePending = (t: TenantState, dev: string | null, n: number) => {
    if (!dev) return;
    const v = (t.pending.get(dev) ?? 0) - n;
    if (v > 0) t.pending.set(dev, v);
    else t.pending.delete(dev);
  };

  /** 删除超过 24 小时仍未被登记段引用的块（有墓碑的事项的块留到清除时一并删）；返回删除的块数。 */
  const sweep = (): number => {
    let n = 0;
    const t0 = now();
    for (const t of tenants.values()) {
      for (const [k, c] of t.chunks) {
        const [mid, cid] = k.split("/") as [string, string];
        if (committedIn(t, mid, cid)) continue;
        if (t0 - c.at < RELAY_UNCOMMITTED_TTL_MS) continue;
        rmSync(chunkPath(t, mid, cid), { force: true });
        t.chunks.delete(k);
        t.bytes -= c.size;
        releasePending(t, c.dev, c.size);
        n++;
      }
    }
    return n;
  };
  /** 该事项占的块字节。 */
  const matterBytes = (t: TenantState, mid: string) => {
    let bytes = 0;
    for (const [k, cinfo] of t.chunks) if (k.startsWith(`${mid}/`)) bytes += cinfo.size;
    return bytes;
  };
  /**
   * 第 74 批（D-330 第 3 条）：删除满 7 天的事项——先记访问审计，再删块、内存里段变空位、压缩登记日志（换成占位登记），最后在墓碑文件记“已清除”。
   * 压缩失败不记“已清除”（下次清扫或启动时再做）。返回清除的事项数。
   */
  const purgeDeleted = (at = now()): number => {
    let n = 0;
    for (const t of tenants.values()) {
      if (badTenants.has(t.tid) || t.purging) continue;
      let retry = false;
      for (const [mid, tomb] of t.deleted) {
        if (tomb.purged) {
          if (!tomb.logged) retry = true;
          continue;
        }
        if (Date.parse(tomb.at) + RELAY_DELETE_GRACE_MS > at) continue;
        const bytes = matterBytes(t, mid);
        access({ at: iso(at), action: "matter_purge", member: tomb.by, tid: t.tid, mid, removed_bytes: bytes, result: "ok" });
        for (const [k, cinfo] of [...t.chunks]) {
          if (!k.startsWith(`${mid}/`)) continue;
          t.chunks.delete(k);
          t.bytes -= cinfo.size;
          releasePending(t, cinfo.dev, cinfo.size);
        }
        rmSync(join(t.dir, "m", mid), { recursive: true, force: true });
        rmSync(chainPath(t.dir, mid), { force: true });
        t.chains.delete(mid);
        noteDelete(t, mid);
        tomb.purged = true;
        retry = true;
        n++;
      }
      if (!retry) continue;
      // 压缩登记日志、记“已清除”（失败：内存里已按清除处理，读写照旧 410；下次清扫或启动读回时补做）
      try {
        compactJournal(t);
        for (const [mid, tomb] of t.deleted) {
          if (!tomb.purged || tomb.logged) continue;
          appendTomb(t, { k: "purged", mid, at: iso(at) });
          tomb.logged = true;
        }
      } catch {
        console.error(`[relay] 租户 ${t.tid} 清除到期删除时登记日志压缩失败，下次清扫时补做`);
      }
    }
    return n;
  };
  // ─── V55：删除执行后报给控制面（律所治理文件据此把这份确认再列 180 天）。先落盘、按墓碑核对、收下才删 ───
  const reportDir = (t: TenantState) => join(t.dir, "r");
  const reportDue = new Set<string>();
  let reporting: Promise<void> | null = null;
  const saveReport = (t: TenantState, e: RelayDeletedEvent): void => {
    if (!o.control) return;
    mkdirSync(reportDir(t), { recursive: true, mode: 0o700 });
    const f = join(reportDir(t), `${e.matter_id}.json`);
    const tmp = `${f}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, JSON.stringify(e));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, f);
    fsyncPath(reportDir(t));
    reportDue.add(t.tid);
  };
  const flushReports = (): Promise<void> => {
    if (!o.control || reportDue.size === 0) return reporting ?? Promise.resolve();
    reporting ??= (async () => {
      for (const tid of [...reportDue]) {
        const t = tenants.get(tid);
        if (!t || t.purging || !existsSync(reportDir(t))) {
          reportDue.delete(tid);
          continue;
        }
        let left = 0;
        for (const f of readdirSync(reportDir(t))) {
          const path = join(reportDir(t), f);
          let e: RelayDeletedEvent | null = null;
          try {
            e = JSON.parse(readFileSync(path, "utf8")) as RelayDeletedEvent;
          } catch {
            e = null;
          }
          // 墓碑没写成、或删除已被撤销：这份报告作废
          if (!f.endsWith(".json") || !e || t.deleted.get(e.matter_id)?.at !== e.at) {
            rmSync(path, { force: true });
            continue;
          }
          if (await o.control!.report([e]).catch(() => false)) rmSync(path, { force: true });
          else left += 1;
        }
        if (left === 0) reportDue.delete(tid);
      }
    })().finally(() => {
      reporting = null;
    });
    return reporting;
  };
  for (const t of tenants.values()) if (o.control && existsSync(reportDir(t))) reportDue.add(t.tid);
  const reportTimer = setInterval(() => void flushReports().catch(() => undefined), o.reportEveryMs ?? 30_000);
  reportTimer.unref();
  void flushReports().catch(() => undefined);

  sweep();
  purgeDeleted();
  const timer = setInterval(() => {
    try {
      sweep();
      purgeDeleted();
    } catch {
      // 下个周期再试
    }
  }, sweepEvery);
  timer.unref();

  const revoked = (tid: string, dev: string) => !!o.feed?.revokedDevice(tid, dev);
  const credential = (req: IncomingMessage): SeatClaims => {
    const tok = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""))?.[1];
    if (!tok) throw new HttpError(401, "credential_required");
    let c: SeatClaims;
    try {
      // 只收“只限中继”的凭据（受众 relay）；通用席位令牌与其他服务的凭据一律拒收
      c = verifySeatToken(tok, o.keys, { now: now(), audience: "relay", requireAudience: true });
    } catch (e) {
      throw new HttpError(401, `credential_${e instanceof SeatTokenError ? e.reason : "invalid"}`);
    }
    // 声明逐项按类型核对（复核 S11A-17）
    const x = c as unknown as Record<string, unknown>;
    if (typeof x.tid !== "string" || typeof x.dev !== "string" || typeof x.uid !== "string" || typeof x.sid !== "string") throw new HttpError(401, "credential_invalid");
    if (!TENANT_RE.test(c.tid) || !DEVICE_ID_RE.test(c.dev) || !MEMBER_ID_RE.test(c.uid)) throw new HttpError(401, "credential_invalid");
    if (revoked(c.tid, c.dev) || o.feed?.revokedSeat(c.sid)) throw new HttpError(401, "credential_revoked");
    if (o.feed?.staleDeviceCredential?.(c.tid, c.dev, c.iat)) throw new HttpError(401, "credential_rotated");
    return c;
  };
  /** 律所策略二次核对（订阅里没有或过旧 → 刷新一次再判）。 */
  const policyOk = async (tid: string): Promise<boolean> => {
    if (o.allowAllTenants) return true;
    if (o.feed?.shareRelayAllowed?.(tid)) return true;
    if (!o.feed?.refresh) return false;
    await o.feed.refresh().catch(() => {});
    return !!o.feed.shareRelayAllowed?.(tid);
  };
  const device = async (req: IncomingMessage): Promise<SeatClaims> => {
    const c = credential(req);
    if (!(await policyOk(c.tid))) throw new HttpError(403, "relay_not_allowed");
    return c;
  };
  /** 运营请求按人核验（签名、名册、随机数、权限；v9.3 A-10）；没有配置运营守卫即按不存在处理。 */
  const opsAuth = (req: IncomingMessage, raw: string, perm: OpsPermission): { who: string; key: string; rv: number } => {
    if (!o.opsGuard) throw new HttpError(404, "not_found");
    try {
      const r = o.opsGuard.authorize(req.headers, { method: req.method ?? "GET", path: raw }, perm);
      return { who: r.operator, key: r.kid, rv: r.roster_version };
    } catch (e) {
      if (e instanceof OpsAuthError) throw new HttpError(e.status, e.code);
      throw e;
    }
  };

  const readJson = async (req: IncomingMessage, max = MAX_JSON): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > max) throw new HttpError(413, "body_too_large");
      chunks.push(c as Buffer);
    }
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
      return v as Record<string, unknown>;
    } catch {
      throw new HttpError(400, "body_invalid");
    }
  };

  /** 追加一行登记日志并 fsync（appendLine；用例可注入写入失败）。 */
  const appendJournal = (t: TenantState, line: Buffer): void => appendLine(t, journalOf(t), line, o.journalWrite);

  /**
   * V55 04 §6.5：这个事项设了隔离、他不在名单里。收紧类，订阅不新鲜照拦。
   * 已确认的撤销：有成员链时，提出人须当过这个事项的负责人才算数（控制面只能听申报）；没有链的按控制面说的算。
   */
  const shutOut = (t: TenantState, mid: string, uid: string): boolean => {
    const x = o.feed?.isolatedMatter?.(t.tid, mid);
    if (!x || x.allowed.has(uid)) return false;
    const ch = t.chains.get(mid);
    return !(x.released_by && (!ch || everOwners(chainView(t, ch)).has(x.released_by)));
  };
  const isReader = (t: TenantState, mid: string, dev: string) => !!t.matters.get(mid)?.readers.has(dev);
  /**
   * 能不能取：是读者，且没有离开团队、链上也没有被移出（V55：移出之后、负责人的电脑还没轮换密钥这一段，读者名单里还有他，按链先拦）。
   * 链上从没有过他的读者照旧能取——链可能落后，不因此把在册的人关在外面。
   */
  const readGate = (t: TenantState, mid: string, c: { dev: string; uid: string }): "ok" | "not_reader" | "removed" | "departed" | "isolated" => {
    if (!isReader(t, mid, c.dev)) return "not_reader";
    if (o.feed?.departedMember?.(t.tid, c.uid)) return "departed";
    if (shutOut(t, mid, c.uid)) return "isolated";
    const ch = t.chains.get(mid);
    const x = ch ? chainView(t, ch).members.get(c.uid) : undefined;
    return x && !x.role ? "removed" : "ok";
  };
  /** 移出的人回 not_reader（客户端已按“被移出”处理这个代码：停发、转只读）；离开团队的回 not_matter_member（重新启用后能接着用）。 */
  const requireRead = (t: TenantState, mid: string, c: { dev: string; uid: string }): void => {
    const g = readGate(t, mid, c);
    if (g === "removed") deny(403, "not_reader", { why: "removed" });
    if (g === "departed") deny(403, "not_matter_member", { why: "departed" });
    if (g === "isolated") deny(403, "matter_isolated");
    if (g !== "ok") throw new HttpError(403, "not_reader");
  };
  /** 第 74 批（D-320）：负责人已删除的事项——读写一律 410（墓碑永久：不许旧客户端借登记把事项重新建起来）。 */
  /** 410 matter_deleted 的回复（带负责人的删除声明：同事电脑据此核验是不是在册负责人删的；没有声明即“原因未确认”）。 */
  const deletedError = (tomb: Tomb) => new HttpError(410, "matter_deleted", tomb.statement ? { statement: tomb.statement } : {});
  const notDeleted = (t: TenantState, mid: string) => {
    const tomb = t.deleted.get(mid);
    if (tomb) throw deletedError(tomb);
  };
  const canWrite = (t: TenantState, mid: string, dev: string) => !t.matters.has(mid) || isReader(t, mid, dev);

  // ─── V55 C4：按成员链核对 ───
  let legacyWrites = 0;
  const chainDenied: Record<string, number> = {};
  const staging = new ChainStaging();
  const chainDevices = (tid: string): ChainDevices => ({ revoked: (d) => revoked(tid, d), revokedAt: (d) => o.feed?.feedDevice?.(tid, d)?.revoked_at ?? null });
  const chainView = (t: TenantState, ch: ChainState) => viewOf(ch, chainDevices(t.tid));
  /** 这家是团队、且拿得到律所根公钥：才谈得上成员链。 */
  const teamRoot = (tid: string): string | null => (o.feed?.teamTenant?.(tid) ? (o.feed.firmRoot?.(tid) ?? null) : null);
  const deny = (status: number, code: string, extra: Record<string, unknown> = {}): never => {
    chainDenied[code] = (chainDenied[code] ?? 0) + 1;
    throw new HttpError(status, code, extra);
  };
  /** 在册角色；离开团队的人一律按不在册（控制面的离开名单先于链上的移出）。 */
  const chainRole = (t: TenantState, ch: ChainState, uid: string): string | null => (o.feed?.departedMember?.(t.tid, uid) ? null : (chainView(t, ch).members.get(uid)?.role ?? null));
  /** 写入前的核对：没有链照旧规则（律所要求必须有链时拒收）；有链须在册且可写，owner = true 时须是负责人。返回是否按链核过。 */
  const memberGate = (t: TenantState, mid: string, uid: string, owner = false): boolean => {
    if (shutOut(t, mid, uid)) deny(403, "matter_isolated");
    const ch = t.chains.get(mid);
    if (!ch) {
      if (o.feed?.memberChainRequired?.(t.tid)) deny(409, "member_chain_required");
      return false;
    }
    const role = chainRole(t, ch, uid);
    const heads = { heads: chainView(t, ch).heads };
    if (!role) deny(403, "not_matter_member", heads);
    if (!WRITER_ROLES.has(role!)) deny(403, "matter_role_readonly", heads);
    if (owner && role !== "owner") deny(403, "matter_owner_required", heads);
    return true;
  };
  const anchorsOf = (tid: string, mid: string): ChainAnchors | null => {
    const rootPublicKeyPem = teamRoot(tid);
    return rootPublicKeyPem ? { tid, matterId: mid, rootPublicKeyPem, listed: (cert) => !!o.feed?.deviceListed?.(tid, cert.deviceId, cert.memberId, cert.signPublicKeyPem) } : null;
  };
  const appendChain = (t: TenantState, mid: string, text: string): void => {
    mkdirSync(join(t.dir, "c"), { recursive: true, mode: 0o700 });
    appendLine(t, chainPath(t.dir, mid), Buffer.from(text, "utf8"));
  };
  /**
   * 团队事项的删除确认：null = 不适用（个人工作室、没有接控制面治理信息的开发形态）。失败关闭：订阅不新鲜、旧控制面分不清是不是团队都不删。
   */
  const deletionConfirmed = async (tid: string, mid: string): Promise<{ team: boolean; confirm: ConfirmedMatterAction | null }> => {
    if (!o.feed?.teamTenant) {
      if (production) throw new HttpError(503, "feed_stale");
      return { team: false, confirm: null };
    }
    const get = () => o.feed?.deleteConfirmation?.(tid, mid, now()) ?? null;
    if ((!o.feed.fresh?.() || !o.feed.governanceKnown?.() || (o.feed.teamTenant(tid) && !get())) && o.feed.refresh) await o.feed.refresh().catch(() => {});
    if (!o.feed.fresh?.() || !o.feed.governanceKnown?.()) throw new HttpError(503, "feed_stale");
    return o.feed.teamTenant(tid) ? { team: true, confirm: get() } : { team: false, confirm: null };
  };

  /** 只唤醒该事项的读者（复核 S11B-11：不再按租户广播）。 */
  const wake = (tid: string, readers: Set<string> | null) => {
    const ws = waiters.get(tid);
    if (!ws) return;
    for (const w of [...ws]) if (!readers || readers.has(w.dev)) w.done();
  };

  // 取新段与历史里只出现未被重置的段，它们都属于该事项当前的重置代数
  const entryOut = (t: TenantState) => (e: SegEntry) => ({ seq: e.seq, matter_id: e.mid, segment_id: e.sid, dev: e.dev, sha256: e.sha, size: e.size, chunks: e.chunks, gen: t.resets.get(e.mid) ?? 0 });

  /** 从 since 之后扫描：只给本设备是读者的；返回可见条目与游标（扫描到哪里）。 */
  const scan = (t: TenantState, since: number, c: { dev: string; uid: string }, mid: string | null) => {
    // 一次扫描里每个事项只判一次
    const gate = new Map<string, boolean>();
    const readable = (m: string) => gate.get(m) ?? (gate.set(m, readGate(t, m, c) === "ok"), gate.get(m)!);
    const out: SegEntry[] = [];
    let next = since;
    for (let i = since; i < t.entries.length; i++) {
      const e = t.entries[i]!;
      next = e.seq;
      if (t.gone.has(e.seq)) continue;
      if (mid !== null && e.mid !== mid) continue;
      // 第 74 批（D-330）：7 天软删除期内块与登记行还在，取新段与历史里不再出现
      if (t.deleted.has(e.mid)) continue;
      if (!readable(e.mid)) continue;
      out.push(e);
      if (out.length >= RELAY_FEED_BATCH) break;
    }
    return { out, next, more: next < t.entries.length };
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const raw = String(req.url ?? "");
    // 按请求行原样匹配（不认查询串与编码；与分发、支持、通知服务同一做法）
    if (raw.includes("%") || raw.includes("?") || raw.includes("..")) return send(res, 404, { error: "not_found" });
    const method = req.method ?? "GET";

    const have = /^\/v1\/relay\/matters\/([^/]+)\/have$/.exec(raw);
    if (have && method === "POST") {
      const c = await device(req);
      const mid = have[1]!;
      if (!matterIdOk(mid)) throw new HttpError(400, "matter_invalid");
      const t = tenantOf(c.tid);
      notDeleted(t, mid);
      if (!canWrite(t, mid, c.dev)) throw new HttpError(403, "not_reader");
      memberGate(t, mid, c.uid);
      const b = await readJson(req);
      if (Object.keys(b).join(",") !== "cids" || !Array.isArray(b.cids) || b.cids.length < 1 || b.cids.length > RELAY_HAVE_MAX) throw new HttpError(400, "body_invalid");
      const cids = b.cids as unknown[];
      if (cids.some((x) => typeof x !== "string" || !CID_RE.test(x))) throw new HttpError(400, "cid_invalid");
      return send(res, 200, { missing: [...new Set(cids as string[])].filter((cid) => !t.chunks.has(`${mid}/${cid}`)) });
    }

    const chunk = /^\/v1\/relay\/matters\/([^/]+)\/chunks\/([^/]+)$/.exec(raw);
    if (chunk && method === "PUT") {
      const c = await device(req);
      const [mid, cid] = [chunk[1]!, chunk[2]!];
      if (!matterIdOk(mid) || !CID_RE.test(cid)) throw new HttpError(400, "chunk_invalid");
      const t = tenantOf(c.tid);
      notDeleted(t, mid);
      if (!canWrite(t, mid, c.dev)) throw new HttpError(403, "not_reader");
      memberGate(t, mid, c.uid);
      const declared = Number(req.headers["content-length"] ?? NaN);
      if (!Number.isSafeInteger(declared) || declared < 1 || declared > RELAY_CHUNK_MAX) throw new HttpError(413, "chunk_too_large");
      const k = `${mid}/${cid}`;
      if (t.chunks.has(k)) {
        // 同一块重传：幂等（读掉请求体，不再写盘）
        for await (const _ of req) void _;
        return send(res, 200, { ok: true, existed: true });
      }
      // 配额检查与预留在同一同步区段（复核 S11A-07：并发上传不会超额）；未登记字节按设备设上限
      if (t.bytes + declared > tenantMax) throw new HttpError(507, "tenant_storage_full");
      if ((t.pending.get(c.dev) ?? 0) + declared > devicePendingMax) throw new HttpError(429, "device_pending_full");
      t.bytes += declared;
      t.pending.set(c.dev, (t.pending.get(c.dev) ?? 0) + declared);
      let kept = false;
      try {
        const hash = createHash("sha256");
        const parts: Buffer[] = [];
        let size = 0;
        for await (const part of req) {
          size += (part as Buffer).length;
          if (size > declared) throw new HttpError(413, "chunk_too_large");
          hash.update(part as Buffer);
          parts.push(part as Buffer);
        }
        // 服务端按实际字节重算摘要：块名与内容不符即拒绝（内容寻址、不可变）
        if (size !== declared || hash.digest("hex") !== cid) throw new HttpError(400, "chunk_digest_mismatch");
        stillLive(t);
        // 读请求体期间事项被负责人删除：不写
        notDeleted(t, mid);
        // 读请求体期间同一块已由另一请求写好：按已有处理
        if (t.chunks.has(k)) return send(res, 200, { ok: true, existed: true });
        const dir = join(t.dir, "m", mid);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const tmp = join(dir, `.tmp-${randomBytes(6).toString("hex")}`);
        try {
          const fd = openSync(tmp, "w", 0o600);
          try {
            const body = Buffer.concat(parts);
            let off = 0;
            while (off < body.length) off += writeSync(fd, body, off);
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
          renameSync(tmp, join(dir, cid));
        } catch (e) {
          rmSync(tmp, { force: true });
          throw e;
        }
        fsyncPath(dir);
        t.chunks.set(k, { size, at: now(), dev: c.dev });
        kept = true;
        return send(res, 200, { ok: true, existed: false });
      } finally {
        if (!kept) {
          t.bytes -= declared;
          releasePending(t, c.dev, declared);
        }
      }
    }
    if (chunk && method === "GET") {
      const c = await device(req);
      const [mid, cid] = [chunk[1]!, chunk[2]!];
      if (!matterIdOk(mid) || !CID_RE.test(cid)) throw new HttpError(400, "chunk_invalid");
      const t = tenantOf(c.tid);
      notDeleted(t, mid);
      // 只给读者、只给已登记段引用的块（不能借中继互传未登记的内容）
      requireRead(t, mid, c);
      if (!committedIn(t, mid, cid)) throw new HttpError(404, "chunk_not_found");
      const body = readFileSync(chunkPath(t, mid, cid));
      res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store", "content-length": body.length });
      res.end(body);
      return;
    }

    // 控制成员移交（第 12 批）：只有当前控制成员可调用；接收者须在该事项上登记过段
    const ctl = /^\/v1\/relay\/matters\/([^/]+)\/control$/.exec(raw);
    if (ctl && method === "POST") {
      const c = await device(req);
      const mid = ctl[1]!;
      if (!matterIdOk(mid)) throw new HttpError(400, "matter_invalid");
      const t = tenantOf(c.tid);
      const b = await readJson(req);
      stillLive(t);
      // 第 74 批（D-330）：有墓碑的事项（7 天软删除期内事项状态还在）不能再移交
      notDeleted(t, mid);
      const keys = Object.keys(b).sort().join(",");
      if (keys !== "to" && keys !== "gen,to" && keys !== "gen,instance,to") throw new HttpError(400, "body_invalid");
      if (b.gen !== undefined && (typeof b.gen !== "number" || !Number.isSafeInteger(b.gen) || b.gen < 0)) throw new HttpError(400, "gen_invalid");
      if (b.instance !== undefined && (typeof b.instance !== "string" || !/^([0-9a-f]{24})?$/.test(b.instance))) throw new HttpError(400, "instance_invalid");
      if (b.instance && b.instance !== instance) return send(res, 409, { error: "relay_rebuilt", instance });
      if (typeof b.to !== "string" || !MEMBER_ID_RE.test(b.to)) throw new HttpError(400, "to_invalid");
      const m = t.matters.get(mid);
      if (!m) return send(res, 404, t.resetReaders.get(mid)?.has(c.dev) ? { error: "matter_unknown", gen: t.resets.get(mid) ?? 0 } : { error: "matter_unknown" });
      if (!m.readers.has(c.dev)) throw new HttpError(403, "not_reader");
      const gen = t.resets.get(mid) ?? 0;
      if (b.gen !== undefined && b.gen !== gen) return send(res, 409, { error: "matter_reset", gen });
      // 回复丢失后原样重试（复核 S12A-12）：最近一次移交正是这一次即回成功
      if (c.uid !== m.controller && m.lastControl?.by === c.uid && m.lastControl.to === b.to && m.controller === b.to) return send(res, 200, { ok: true, controller: m.controller });
      if (c.uid !== m.controller) throw new HttpError(403, "not_controller");
      // V55：有链的事项——移交人须是在册负责人，接收者在链上也须是在册负责人（否则他拿到控制后什么都做不了）
      if (memberGate(t, mid, c.uid, true) && chainRole(t, t.chains.get(mid)!, b.to) !== "owner") deny(409, "member_chain_behind", { heads: chainView(t, t.chains.get(mid)!).heads });
      if (b.to === m.controller) return send(res, 200, { ok: true, controller: m.controller });
      // 不把控制交给隔离名单外的人（他读写都会被拦，事项就锁死了）
      if (shutOut(t, mid, b.to)) deny(403, "matter_isolated");
      // 接收者须在该事项上登记过段、且他的某台设备当前仍是读者（第二轮复核：只看“登记过”会把控制权交给已被移出的成员，事项从此锁死）
      // 接收者须有一台当前是读者、且没有被吊销的设备（复核 S12A-11：只剩已吊销设备的负责人接手后，事项在中继上锁死）
      if (![...m.segs.values()].some((e) => e.uid === b.to && !t.gone.has(e.seq) && m.readers.has(e.dev) && !revoked(c.tid, e.dev))) throw new HttpError(409, "to_not_reader");
      const rec: ControlRecord = { k: "control", mid, to: b.to, by: c.uid, at: iso(), dev: c.dev };
      appendJournal(t, Buffer.from(`${JSON.stringify(rec)}\n`, "utf8"));
      applyControl(t, rec);
      return send(res, 200, { ok: true, controller: m.controller });
    }

    // 接手控制（第 74 批，D-315；D-330 收窄）：只在当前控制成员在签名订阅的离开名单里时开放（见头注释）
    const claim = /^\/v1\/relay\/matters\/([^/]+)\/control\/claim$/.exec(raw);
    if (claim && method === "POST") {
      const c = await device(req);
      const mid = claim[1]!;
      if (!matterIdOk(mid)) throw new HttpError(400, "matter_invalid");
      const t = tenantOf(c.tid);
      const b = await readJson(req);
      stillLive(t);
      notDeleted(t, mid);
      const keys = Object.keys(b).sort().join(",");
      if (keys !== "" && keys !== "gen" && keys !== "gen,instance") throw new HttpError(400, "body_invalid");
      if (b.gen !== undefined && (typeof b.gen !== "number" || !Number.isSafeInteger(b.gen) || b.gen < 0)) throw new HttpError(400, "gen_invalid");
      if (b.instance !== undefined && (typeof b.instance !== "string" || !/^([0-9a-f]{24})?$/.test(b.instance))) throw new HttpError(400, "instance_invalid");
      if (b.instance && b.instance !== instance) return send(res, 409, { error: "relay_rebuilt", instance });
      const look = () => {
        const m = t.matters.get(mid);
        if (!m) return { m: null, early: () => send(res, 404, t.resetReaders.get(mid)?.has(c.dev) ? { error: "matter_unknown", gen: t.resets.get(mid) ?? 0 } : { error: "matter_unknown" }) };
        return { m, early: null };
      };
      let { m, early } = look();
      if (!m) return early!();
      if (!m.readers.has(c.dev)) throw new HttpError(403, "not_reader");
      const gen = t.resets.get(mid) ?? 0;
      if (b.gen !== undefined && b.gen !== gen) return send(res, 409, { error: "matter_reset", gen });
      // 回复丢失后原样重试：调用者已是控制成员即回成功
      if (c.uid === m.controller) return send(res, 200, { ok: true, controller: m.controller });
      // 调用者须在该事项上登记过段、且有一台当前是读者、没有被吊销的设备（与移交给接收者的条件相同）
      const registered = (mm: MatterState) => [...mm.segs.values()].some((e) => e.uid === c.uid && !t.gone.has(e.seq) && mm.readers.has(e.dev) && !revoked(c.tid, e.dev));
      if (!registered(m)) throw new HttpError(409, "claimer_not_reader");
      // 控制成员确已离开：只认控制面签名订阅的离开名单（订阅须新鲜）。D-330 第 1 条：“他登记过段的电脑全部吊销”不再算——
      // 在职的人换电脑（旧电脑吊销、新电脑还没在这个事项登记过段）时，同事不能借此抢走控制
      // V55：有链的事项——接手人须是在册负责人；控制成员在链上已不是负责人（降级、移出）也算离开，否则再没有人能轮换密钥
      const byChain = memberGate(t, mid, c.uid, true);
      const ctlGone = (mm: MatterState) => !!o.feed?.departedMember?.(c.tid, mm.controller) || (byChain && !!t.chains.get(mid) && chainRole(t, t.chains.get(mid)!, mm.controller) !== "owner");
      if ((!o.feed?.fresh?.() || !ctlGone(m)) && o.feed?.refresh) {
        await o.feed.refresh().catch(() => {});
        stillLive(t);
        notDeleted(t, mid);
        ({ m, early } = look());
        if (!m) return early!();
        if (c.uid === m.controller) return send(res, 200, { ok: true, controller: m.controller });
        if (!m.readers.has(c.dev)) throw new HttpError(403, "not_reader");
        if ((t.resets.get(mid) ?? 0) !== gen) return send(res, 409, { error: "matter_reset", gen: t.resets.get(mid) ?? 0 });
        if (!registered(m)) throw new HttpError(409, "claimer_not_reader");
      }
      // 订阅不新鲜：失败关闭（不凭旧订阅放行）
      if (!o.feed?.fresh?.()) throw new HttpError(503, "feed_stale");
      if (!ctlGone(m)) throw new HttpError(409, "controller_active");
      const rec: ControlRecord = { k: "control", mid, to: c.uid, by: m.controller, at: iso(), dev: c.dev, via: "claim" };
      // 第 74 批（D-330）：先记访问审计（接手者、原控制成员、来源；记不进去即不接手），再写登记日志
      access({ at: rec.at, action: "control_claim", member: c.uid, device: c.dev, control: "claim", control_at: rec.at, previous: rec.by, tid: c.tid, mid, removed_bytes: 0, result: "ok" });
      appendJournal(t, Buffer.from(`${JSON.stringify(rec)}\n`, "utf8"));
      applyControl(t, rec);
      return send(res, 200, { ok: true, controller: m.controller, previous: rec.by });
    }

    const segs = /^\/v1\/relay\/matters\/([^/]+)\/segments$/.exec(raw);
    if (segs && method === "POST") {
      const c = await device(req);
      const mid = segs[1]!;
      if (!matterIdOk(mid)) throw new HttpError(400, "matter_invalid");
      const t = tenantOf(c.tid);
      const b = await readJson(req);
      stillLive(t);
      // 第 74 批（D-320）：已删除的事项不收登记（否则非负责人的待发段会把事项重新建起来、并借此成为控制成员）
      notDeleted(t, mid);
      // V55：chain_heads（可选）= 客户端本机的链头；中继没有其中某个即先要他补交链
      const { chain_heads: chainHeads } = b;
      delete b.chain_heads;
      if (chainHeads !== undefined && !(Array.isArray(chainHeads) && chainHeads.length <= 64 && chainHeads.every((x) => typeof x === "string" && CID_RE.test(x)))) throw new HttpError(400, "chain_heads_invalid");
      // gen：客户端知道的重置代数（第四轮复核）；instance：客户端知道的中继实例编号（第六轮复核 S11B-50）。旧客户端不带，不核对
      const keys = Object.keys(b).sort().join(",");
      const base = "blob_chunks,chunks,epoch,readers,segment_id,sha256,size";
      if (keys !== base && keys !== "blob_chunks,chunks,epoch,gen,readers,segment_id,sha256,size" && keys !== "blob_chunks,chunks,epoch,gen,instance,readers,segment_id,sha256,size") throw new HttpError(400, "body_invalid");
      if (b.gen !== undefined && (typeof b.gen !== "number" || !Number.isSafeInteger(b.gen) || b.gen < 0)) throw new HttpError(400, "gen_invalid");
      if (b.instance !== undefined && (typeof b.instance !== "string" || !/^([0-9a-f]{24})?$/.test(b.instance))) throw new HttpError(400, "instance_invalid");
      // 客户端知道的实例编号与本中继不同：中继重建过，客户端须先按重建处理（否则重建后代数从 0 算，非负责人的待发段会把事项重新建起来）
      if (b.instance && b.instance !== instance) return send(res, 409, { error: "relay_rebuilt", instance });
      const sid = b.segment_id;
      if (typeof sid !== "string" || !segmentOwnedBy(sid, c.dev)) throw new HttpError(400, "segment_id_invalid");
      if (typeof b.sha256 !== "string" || !CID_RE.test(b.sha256)) throw new HttpError(400, "sha256_invalid");
      if (typeof b.size !== "number" || !Number.isSafeInteger(b.size) || b.size < 1) throw new HttpError(400, "size_invalid");
      if (!Array.isArray(b.chunks) || b.chunks.length < 1 || b.chunks.length > RELAY_MAX_SEGMENT_CHUNKS || b.chunks.some((x) => typeof x !== "string" || !CID_RE.test(x))) throw new HttpError(400, "chunks_invalid");
      if (!Array.isArray(b.blob_chunks) || b.blob_chunks.length > RELAY_MAX_BLOB_CHUNKS || b.blob_chunks.some((x) => typeof x !== "string" || !CID_RE.test(x))) throw new HttpError(400, "blob_chunks_invalid");
      if (typeof b.epoch !== "number" || !Number.isSafeInteger(b.epoch) || b.epoch < 1) throw new HttpError(400, "epoch_invalid");
      if (!Array.isArray(b.readers) || b.readers.length < 1 || b.readers.length > RELAY_MAX_READERS || b.readers.some((x) => typeof x !== "string" || !DEVICE_ID_RE.test(x)) || !uniq(b.readers as string[])) {
        throw new HttpError(400, "readers_invalid");
      }
      let readers = b.readers as string[];
      if (!readers.includes(c.dev)) throw new HttpError(400, "writer_not_reader");
      const m = t.matters.get(mid);
      const prev = m?.segs.get(sid);
      if (prev) {
        // 同一段编号重发：内容相同即成功（结果不明后原样重发），不同即拒绝
        if (prev.sha === b.sha256 && prev.size === b.size && prev.dev === c.dev) return send(res, 200, { ok: true, seq: prev.seq, existed: true, controller: m!.controller });
        throw new HttpError(409, "segment_conflict");
      }
      if (m && !m.readers.has(c.dev)) throw new HttpError(403, "not_reader");
      // 客户端还不知道该事项被重置过：拒收并告知当前代数（重置前的登记不能把事项在中继上重新建起来，也不让非负责人借此成为控制成员）。
      // 先核对读者再核对代数（第六轮复核 S11A-50）：事项在中继上时只对读者核对；不在时只对重置前的读者核对，其他设备探测不到重置
      const gen = t.resets.get(mid) ?? 0;
      if (b.gen !== undefined && b.gen !== gen && (m || t.resetReaders.get(mid)?.has(c.dev))) return send(res, 409, { error: "matter_reset", gen });
      // V55 C4：有链的事项——在册且可写才收；提升纪元另须是负责人；控制成员已不是负责人时，他的段不能再加读者
      const ch = t.chains.get(mid) ?? null;
      const byChain = memberGate(t, mid, c.uid, !!m && b.epoch > m.epoch && c.uid === m.controller);
      if (ch && Array.isArray(chainHeads) && (chainHeads as string[]).some((h) => !ch.rows.has(h))) deny(409, "member_chain_behind", { heads: chainView(t, ch).heads });
      if (m && ch && b.epoch === m.epoch && c.uid === m.controller && chainRole(t, ch, c.uid) !== "owner") readers = readers.filter((d) => m.readers.has(d));
      // 只有控制成员能提升纪元（可一次升多级）；其他读者声明更高纪元：等控制成员的段先到（可恢复）
      if (m && b.epoch > m.epoch && c.uid !== m.controller) throw new HttpError(409, "epoch_not_established");
      for (const cid of [...(b.chunks as string[]), ...(b.blob_chunks as string[])]) if (!t.chunks.has(`${mid}/${cid}`)) throw new HttpError(409, "chunk_missing");
      // 整段摘要按块重算（不收与块对不上的登记）
      const h = createHash("sha256");
      let size = 0;
      for (const cid of b.chunks as string[]) {
        const buf = readFileSync(chunkPath(t, mid, cid));
        size += buf.length;
        h.update(buf);
      }
      if (size !== b.size || h.digest("hex") !== b.sha256) throw new HttpError(400, "segment_digest_mismatch");
      const e: SegEntry = {
        seq: t.entries.length + 1,
        mid,
        sid,
        dev: c.dev,
        uid: c.uid,
        sha: b.sha256,
        size,
        chunks: [...(b.chunks as string[])],
        blobs: [...new Set(b.blob_chunks as string[])],
        epoch: b.epoch,
        readers: [...readers],
        at: iso(),
      };
      // 先落盘（追加 + fsync），后改内存、后回复
      appendJournal(t, Buffer.from(`${JSON.stringify(e)}\n`, "utf8"));
      t.entries.push(e);
      applyEntry(t, e);
      if (!byChain && o.feed?.teamTenant?.(c.tid)) legacyWrites += 1;
      // 登记后这些块不再计入设备的未登记字节
      for (const cid of [...e.chunks, ...e.blobs]) {
        const info = t.chunks.get(`${mid}/${cid}`);
        if (info?.dev) {
          releasePending(t, info.dev, info.size);
          info.dev = null;
        }
      }
      // 唤醒该事项的其他读者（写入设备自己不用醒）
      wake(c.tid, new Set([...t.matters.get(mid)!.readers].filter((d) => d !== c.dev)));
      // 回告控制成员（复核 S11B-19：客户端据此判断本机能否调整成员、轮换密钥）
      // 登记成功的回复不带重置代数（第六轮复核 S11A-50：重置后抢先登记的非读者不借此得知重置次数；客户端从取历史与“代数不符”得知）
      return send(res, 200, { ok: true, seq: e.seq, existed: false, controller: t.matters.get(mid)!.controller });
    }

    const feed = /^\/v1\/relay\/changes\/(\d{1,15})(\/wait)?$/.exec(raw);
    if (feed && method === "GET") {
      const c = await device(req);
      const t = tenantOf(c.tid);
      const since = Number(feed[1]);
      if (!Number.isSafeInteger(since) || since > t.entries.length) throw new HttpError(400, "cursor_invalid");
      let r = scan(t, since, c, null);
      const ws = waiters.get(c.tid) ?? new Set();
      const mine = [...ws].filter((w) => w.dev === c.dev).length;
      // 长轮询：本设备暂时没有新段，等到该设备是读者的事项有新登记或 25 秒；挂起数有上限（复核 S11A-15），超出即立即返回
      if (r.out.length === 0 && !r.more && feed[2] && mine < RELAY_WAITERS_PER_DEVICE && ws.size < RELAY_WAITERS_PER_TENANT) {
        waiters.set(c.tid, ws);
        await new Promise<void>((resolve) => {
          // 客户端断开看响应的 close（请求的 close 在请求体读完时就会触发）
          const w = {
            dev: c.dev,
            done: () => {
              clearTimeout(timer);
              ws.delete(w);
              res.off("close", w.done);
              resolve();
            },
          };
          const timer = setTimeout(w.done, waitMs);
          ws.add(w);
          res.once("close", w.done);
        });
        if (res.destroyed) return;
        if (tenants.get(c.tid) !== t) throw new HttpError(410, "tenant_purged");
        r = scan(t, r.next, c, null);
      }
      // 不回全所登记总数（复核 S11A-12）
      return send(res, 200, { items: r.out.map(entryOut(t)), next: r.next, more: r.more, instance, server_time: iso() });
    }

    const hist = /^\/v1\/relay\/matters\/([^/]+)\/segments\/(\d{1,15})$/.exec(raw);
    if (hist && method === "GET") {
      const c = await device(req);
      const mid = hist[1]!;
      if (!matterIdOk(mid)) throw new HttpError(400, "matter_invalid");
      const t = tenantOf(c.tid);
      // 第 74 批（D-320）：负责人已删除——如实 410（同事的电脑据此停止同步、显示“负责人已删除这个事项”）
      notDeleted(t, mid);
      // 中继上还没有该事项：如实回 404（非负责人的设备据此等负责人先登记；复核 S11A-04）；重置前的读者另得到重置代数（被重置过的事项 ≥ 1）
      if (!t.matters.has(mid)) return send(res, 404, t.resetReaders.get(mid)?.has(c.dev) ? { error: "matter_unknown", gen: t.resets.get(mid) ?? 0 } : { error: "matter_unknown" });
      requireRead(t, mid, c);
      const since = Number(hist[2]);
      if (!Number.isSafeInteger(since) || since > t.entries.length) throw new HttpError(400, "cursor_invalid");
      const r = scan(t, since, c, mid);
      return send(res, 200, { items: r.out.map(entryOut(t)), next: r.next, more: r.more, instance, controller: t.matters.get(mid)!.controller, gen: t.resets.get(mid) ?? 0 });
    }

    // ─── V55 C4：交成员链、查链头、待轮换清单 ───
    const chainReq = /^\/v1\/relay\/matters\/([^/]+)\/chain$/.exec(raw);
    if (chainReq && (method === "POST" || method === "GET")) {
      const c = await device(req);
      const mid = chainReq[1]!;
      if (!matterIdOk(mid)) throw new HttpError(400, "matter_invalid");
      const t = tenantOf(c.tid);
      notDeleted(t, mid);
      // 名单外的人：是本事项读者或在册成员的才告诉他“隔离”，其他人照旧只得到 not_reader（不借此探测哪些事项隔离着）
      if (shutOut(t, mid, c.uid)) {
        if (isReader(t, mid, c.dev) || ((x) => !!x && !!chainRole(t, x, c.uid))(t.chains.get(mid))) deny(403, "matter_isolated");
        throw new HttpError(403, "not_reader");
      }
      if (method === "GET") {
        const ch = t.chains.get(mid);
        const v = ch ? chainView(t, ch) : null;
        if (!(ch && chainRole(t, ch, c.uid))) requireRead(t, mid, c);
        return send(res, 200, ch ? { established: true, root: ch.root, heads: v!.heads, count: ch.rows.size } : { established: false, root: null, heads: [], count: 0 });
      }
      const b = await readJson(req, 4 * 1024 * 1024);
      if (Object.keys(b).join(",") !== "rows" || !Array.isArray(b.rows) || b.rows.length < 1 || b.rows.length > CHAIN_ROWS_MAX) throw new HttpError(400, "chain_rows_invalid");
      // 目录可能刚更新（新电脑写的事件）：有没登记的作者设备时先取一次新的订阅
      let anchors = anchorsOf(c.tid, mid);
      const received = iso();
      const check = () => (b.rows as unknown[]).map((r) => checkEventRow(r, anchors!, received));
      let checked = anchors ? check() : [];
      if ((!anchors || checked.some((r) => !r.ok && r.why === "unlisted")) && o.feed?.refresh) {
        await o.feed.refresh().catch(() => {});
        anchors = anchorsOf(c.tid, mid);
        checked = anchors ? check() : [];
      }
      stillLive(t);
      notDeleted(t, mid);
      if (!anchors) throw new HttpError(409, "chain_not_applicable");
      const m = t.matters.get(mid) ?? null;
      let ch = t.chains.get(mid) ?? null;
      if (!m?.readers.has(c.dev) && !(ch ? chainRole(t, ch, c.uid) : !m)) throw new HttpError(403, "not_reader");
      const rejected: { event_id: string; why: string }[] = [];
      const fresh = new Map<string, ChainEventRow>();
      const events = new Map((ch?.events ?? []).map((e) => [e.id, e]));
      // 首次交链可以分批（一个事项 500 条以上成员事件）：先收着、不生效，等看得出起点成立再一次建起来
      const staged = ch ? null : staging.get(c.tid, mid, c.dev, now());
      for (const x of staged?.rows.values() ?? []) {
        events.set(x.event.id, x.event);
        fresh.set(x.event.id, x.row);
      }
      checked.forEach((r, i) => {
        const row = (b.rows as ChainEventRow[])[i];
        if (!r.ok) return void rejected.push({ event_id: CID_RE.test(String(row?.event_id)) ? row!.event_id : "", why: r.why });
        // 删除声明不进链（它随墓碑走）
        if (r.event.p.kind === "deleted") return void rejected.push({ event_id: r.event.id, why: "body" });
        if (events.has(r.event.id)) return;
        // 已经建好的链只在换钥后的宽限期内收旧钥签的新事件（换钥前写、没来得及交的）；过后旧钥流出去也写不进来。首次建链要收全部历史，不受此限
        if (ch) {
          const cert = JSON.parse(row!.author_cert) as { deviceId: string; memberId: string; signPublicKeyPem: string };
          const retired = o.feed?.keyRetiredAt?.(c.tid, cert.deviceId, cert.memberId, cert.signPublicKeyPem) ?? null;
          if (retired !== null && !(now() - Date.parse(retired) <= OLD_KEY_GRACE_MS)) return void rejected.push({ event_id: r.event.id, why: "key_retired" });
        }
        events.set(r.event.id, r.event);
        fresh.set(r.event.id, { event_id: r.event.id, payload: canonicalJson(r.event.p), sig: row!.sig, author_cert: row!.author_cert });
      });
      if (ch) {
        // 已经不是负责人的人（降级、移出）还能签出“与降级并发、不生效”的事件：照存是为了吊销翻案，但每人只收这么多，
        // 否则他一个人就能把这条链占满，之后负责人加不了人、也移不出人
        const v = chainView(t, ch);
        const idle = new Map<string, number>();
        for (const e of ch.events) if (v.status.get(e.id)?.s !== "valid") idle.set(e.member, (idle.get(e.member) ?? 0) + 1);
        for (const id of [...fresh.keys()]) {
          const e = events.get(id)!;
          if (chainRole(t, ch, e.member) === "owner") continue;
          const n = (idle.get(e.member) ?? 0) + 1;
          idle.set(e.member, n);
          if (n <= CHAIN_IDLE_PER_AUTHOR) continue;
          rejected.push({ event_id: id, why: "author_quota" });
          events.delete(id);
          fresh.delete(id);
        }
      }
      // 现任负责人另留余量：链再满也移得出人
      if (events.size > CHAIN_EVENTS_MAX + (ch && chainRole(t, ch, c.uid) === "owner" ? CHAIN_OWNER_RESERVE : 0)) throw new HttpError(413, "chain_too_large");
      const submittedRoots = rootCandidates(ch ? checked.flatMap((r) => (r.ok ? [r.event] : [])) : [...events.values()]);
      // 起点候选正常只有一两个：交一堆自编的起点来耗算力的不收
      if (submittedRoots.length > 16) deny(409, "chain_root_conflict");
      let root = ch?.root ?? null;
      if (ch) {
        // 起点不换：交来的是另一条链（有起点、但不是采用的那个）
        if (submittedRoots.length > 0 && !submittedRoots.some((e) => e.id === root)) deny(409, "chain_root_conflict", { root });
      } else {
        // 定起点：已登记的事项须由现任控制成员签出起点或亲自来交，且他在链上当过负责人；没登记过的须提交者是链上在册负责人。
        // 按“到目前为止交来的整条链”判，不只看第一批
        const all = [...events.values()];
        const good = submittedRoots.filter((e) => {
          const probe: ChainState = { root: e.id, rows: new Map(), events: all, bytes: 0, memo: null };
          const v = viewOf(probe, chainDevices(c.tid));
          return m ? (e.member === m.controller || c.uid === m.controller) && everOwners(v).has(m.controller) : v.members.get(c.uid)?.role === "owner";
        });
        if (good.length === 0) {
          // 这一批是满的（后面还有）、起点也在：先收着等下一批；否则整条链都看不出来，什么都不记，事项照旧规则
          if (submittedRoots.length > 0 && isPartialBatch(b.rows as unknown[])) {
            const full = staging.put(c.tid, mid, c.dev, [...events.values()].flatMap((e) => (fresh.has(e.id) ? [{ event: e, row: fresh.get(e.id)! }] : [])), now());
            if (full) throw new HttpError(429, "chain_staging_full");
            return send(res, 200, { ok: true, established: false, pending: fresh.size, stored: 0, duplicate: 0, root: null, heads: [], role: null, ...(rejected.length ? { rejected: rejected.slice(0, 200) } : {}) });
          }
          staging.drop(c.tid, mid, c.dev);
          throw new HttpError(409, "chain_root_unproven");
        }
        root = good.sort((x, y) => (x.id < y.id ? -1 : 1))[0]!.id;
      }
      const sound = structurallySound([...events.values()], root!);
      for (const id of fresh.keys()) {
        if (sound.keep.has(id)) continue;
        rejected.push({ event_id: id, why: sound.dropped.get(id) ?? "missing_parents" });
        fresh.delete(id);
      }
      const bytes = [...fresh.values()].reduce((n, r) => n + r.payload.length + r.author_cert.length + 300, 0);
      if ((ch?.bytes ?? 0) + bytes > CHAIN_MAX_BYTES) throw new HttpError(413, "chain_too_large");
      const add = [...fresh.values()].map((row) => ({ at: received, row }));
      if (!ch) {
        const next: ChainState = { root: root!, rows: new Map(), events: [], bytes: 0, memo: null };
        for (const x of add) put(next, x);
        // 有事件因作者电脑已吊销、还没人接续而待定，且因此会把现在的读者关在外面：先不建立（负责人的新客户端写出吊销标记后重交即可）
        const v = chainView(t, next);
        const waiting = new Set([...v.status].filter(([, st]) => st.s === "pending").flatMap(([id]) => {
          const e = v.events.get(id)!;
          return e.p.kind === "member" ? [String(e.p.body.user)] : [];
        }));
        const shut = [...(m?.readers ?? [])].some((d) => !revoked(c.tid, d) && ((u) => !!u && waiting.has(u) && !v.members.get(u)?.role)(o.feed?.feedDevice?.(c.tid, d)?.uid));
        if (shut) {
          staging.drop(c.tid, mid, c.dev);
          deny(409, "chain_unvouched");
        }
        access({ at: received, action: "chain_established", member: c.uid, device: c.dev, tid: c.tid, mid, removed_bytes: 0, result: "ok" });
        appendChain(t, mid, rootLine(root!, received) + add.map((x) => rowLine(x.at, x.row)).join(""));
        t.chains.set(mid, next);
        staging.drop(c.tid, mid, c.dev);
        ch = next;
      } else if (add.length > 0) {
        appendChain(t, mid, add.map((x) => rowLine(x.at, x.row)).join(""));
        for (const x of add) put(ch, x);
      }
      const v = chainView(t, ch);
      return send(res, 200, { ok: true, established: true, stored: add.length, duplicate: Math.max(0, b.rows.length + (staged?.rows.size ?? 0) - add.length - rejected.length), root: ch.root, heads: v.heads, role: chainRole(t, ch, c.uid), ...(rejected.length ? { rejected: rejected.slice(0, 50) } : {}) });
    }
    if (raw === "/v1/relay/rekey-needed" && method === "GET") {
      const c = await device(req);
      if (!o.feed?.fresh?.() && o.feed?.refresh) await o.feed.refresh().catch(() => {});
      if (!o.feed?.fresh?.()) throw new HttpError(503, "feed_stale");
      const t = tenantOf(c.tid);
      const matters = [...t.matters].flatMap(([mid, m]) => {
        if (t.deleted.has(mid) || readGate(t, mid, c) !== "ok") return [];
        const ch = t.chains.get(mid);
        const devices: string[] = [];
        const members = new Set<string>();
        for (const d of m.readers) {
          const uid = o.feed!.feedDevice?.(c.tid, d)?.uid ?? [...m.segs.values()].find((e) => e.dev === d)?.uid ?? null;
          const left = !!uid && (!!o.feed!.departedMember?.(c.tid, uid) || (!!ch && !chainRole(t, ch, uid)));
          if (!revoked(c.tid, d) && !left) continue;
          devices.push(d);
          if (left) members.add(uid!);
        }
        return devices.length ? [{ matter_id: mid, members: [...members].sort(), devices: devices.sort(), epoch: m.epoch }] : [];
      });
      return send(res, 200, { matters });
    }

    // ─── 第 74 批（D-320；D-330 收紧）：负责人删除事项时删掉中软上的副本（只限当前控制成员；带删除声明；7 天软删除；先记访问审计，记不进去即不删） ───
    const delMatter = /^\/v1\/relay\/matters\/([^/]+)$/.exec(raw);
    if (delMatter && method === "DELETE") {
      const c = await device(req);
      const mid = delMatter[1]!;
      if (!matterIdOk(mid)) throw new HttpError(400, "matter_invalid");
      const t = tenantOf(c.tid);
      const b = await readJson(req);
      stillLive(t);
      // 删除声明：负责人设备签名的成员链 deleted 事件（中继不解析，只随墓碑保存、410 时原样返回）；必须带
      if (Object.keys(b).join(",") !== "statement" || typeof b.statement !== "string" || b.statement.length === 0 || Buffer.byteLength(b.statement, "utf8") > RELAY_STATEMENT_MAX) {
        throw new HttpError(400, "statement_invalid");
      }
      const statement = b.statement;
      // V55 G0⑨：团队事项须有本所风控的确认；核对在同一同步区段里做完（下面不再 await）
      const { team, confirm } = t.deleted.has(mid) ? { team: false, confirm: null } : await deletionConfirmed(c.tid, mid);
      stillLive(t);
      const tomb = t.deleted.get(mid);
      if (tomb) {
        // 回复丢失后原样重试：删除者本人回成功（幂等）；别人一律 410（带声明）
        if (tomb.by !== c.uid) throw deletedError(tomb);
        access({ at: iso(), action: "matter_delete", member: c.uid, device: c.dev, tid: c.tid, mid, removed_bytes: 0, result: "already_deleted" });
        return send(res, 200, { ok: true, deleted: true, existed: true, at: tomb.at, purge_after: iso(Date.parse(tomb.at) + RELAY_DELETE_GRACE_MS) });
      }
      const m = t.matters.get(mid);
      if (m) {
        if (!m.readers.has(c.dev)) throw new HttpError(403, "not_reader");
        // 只有当前控制成员能删（与调整成员、移交同一门禁）；回告控制成员（读者本来就能从取历史得知）
        if (c.uid !== m.controller) return send(res, 403, { error: "not_controller", controller: m.controller });
      }
      // D-330 第 3 条：控制在过去 7 天内经过“接手”的（之后无论移交几次，FX3 SR2-P2-1），或运营撤销删除后 7 天内，不能删；
      // 中继上没有该事项时同样核对（撤销过的未登记墓碑、重置前接手过的）
      const claimed = t.claimedAt.get(mid) ?? null;
      const from = Math.max(Date.parse(claimed ?? "") || -Infinity, Date.parse(t.restoredAt.get(mid) ?? "") || -Infinity);
      if (Number.isFinite(from) && now() < from + RELAY_DELETE_LOCK_MS) throw new HttpError(409, "delete_cooldown", { until: iso(from + RELAY_DELETE_LOCK_MS), control: m ? m.ctl.via : "none" });
      // SR2-P3-1：声明须是这台设备签的、这个事项的、时刻合理（不晚于中继时钟 + 10 分钟、不早于最近一次撤销删除）
      if (team) {
        // 运营撤销过删除的：撤销之前的确认不能再用一次
        const restored = Date.parse(t.restoredAt.get(mid) ?? "") || -Infinity;
        if (!confirm || Date.parse(confirm.confirmed_at) <= restored) deny(409, "delete_confirmation_required");
        if (confirm!.confirmed_by === c.uid) deny(403, "delete_confirmer_is_author");
        const ch = t.chains.get(mid);
        if (!ch) deny(409, "member_chain_required");
        const v = chainView(t, ch!);
        // 确认人不能是链上的在册负责人（按链，不按发起时报上来的名单）
        if (v.members.get(confirm!.confirmed_by)?.role === "owner") deny(403, "delete_confirmer_is_owner");
        const s = checkDeleteStatement(statement, v, anchorsOf(t.tid, mid)!, chainDevices(t.tid));
        if (!s.ok) deny(403, "delete_author_not_owner", { why: s.why, heads: v.heads });
        else if (s.member === confirm!.confirmed_by) deny(403, "delete_confirmer_is_author");
        else if (s.member !== c.uid) deny(403, "delete_author_not_owner", { why: "not_requester", heads: v.heads });
      }
      if (!statementBound(statement, { tid: c.tid, mid, dev: c.dev, now: now(), notBefore: Date.parse(t.restoredAt.get(mid) ?? "") || null })) throw new HttpError(400, "statement_mismatch");
      // D-330 第 4 条：中继上没有该事项（从没登记过、或刚被运营重置）时同样写墓碑——之后同事的待发段不能把事项重新建起来；
      // FX3（SR2-P2-2）：这种墓碑记 unreg，运营任何时候都能撤销
      // 第 74 批 FX10（M8 / P3-7）：软删除这一刻什么都没删——removed_bytes 记 0，事项此刻的块字节记 pending_bytes（7 天到期清除时 matter_purge 记实际删掉的）
      const bytes = matterBytes(t, mid);
      const at = iso();
      access({ at, action: "matter_delete", member: c.uid, device: c.dev, control: m ? m.ctl.via : "none", ...(m ? { control_at: m.ctl.at } : {}), ...(claimed ? { claimed_at: claimed } : {}), ...(confirm ? { confirmation: confirm.id, confirmed_by: confirm.confirmed_by } : {}), tid: c.tid, mid, removed_bytes: 0, pending_bytes: bytes, result: "ok" });
      // 墓碑先落盘（之后的读写一律 410）；块与登记行留到 7 天后清除（期内运营可撤销）
      const rec: DeleteRecord = { k: "deleted", mid, at, by: c.uid, statement, ...(m ? {} : { unreg: true as const }) };
      // 执行报告先落盘（墓碑没写成的，发送前按墓碑核对时作废）
      if (confirm) saveReport(t, { kind: "matter_deleted", tid: c.tid, matter_id: mid, at, by: c.uid, confirmation_id: confirm.id });
      appendTomb(t, rec);
      t.deleted.set(mid, { at, by: c.uid, statement, purged: false, logged: false, unreg: !m });
      void flushReports().catch(() => undefined);
      // 在长轮询的读者照样醒一次（取新段里已不再出现这个事项）
      if (m) wake(c.tid, new Set([...m.readers].filter((d) => d !== c.dev)));
      return send(res, 200, { ok: true, deleted: true, existed: false, registered: !!m, removed_bytes: 0, pending_bytes: bytes, at, purge_after: iso(Date.parse(at) + RELAY_DELETE_GRACE_MS) });
    }

    /**
     * V55：运营动手前先问控制面。团队事项须有律所管理员提出、风控确认的申请；确认人不能是这个事项的控制成员或链上负责人；
     * 放行的同时控制面记进本所审计并通知本所——问不到就不做。返回律所那份申请的编号（个人工作室为 null）。
     */
    const askControl = async (op: RelayOp, t: TenantState | null, tid: string, mid: string | null, state: string, who: string): Promise<string | null> => {
      if (!o.control) {
        if (production) throw new HttpError(503, "control_plane_required");
        if (mid && o.feed?.teamTenant?.(tid)) throw new HttpError(409, "relay_op_confirmation_required");
        return null;
      }
      const ch = t && mid ? t.chains.get(mid) : undefined;
      const owners = ch ? [...chainView(t!, ch).members].filter(([, m]) => m.role === "owner").map(([u]) => u) : [];
      const controller = t && mid ? t.matters.get(mid)?.controller : undefined;
      const q: RelayOpAsk = { op, op_id: createHash("sha256").update([instance, tid, mid ?? "", op, state].join("\n")).digest("hex"), tid, matter_id: mid, operator: who, not_by: [...new Set([...owners, ...(controller ? [controller] : [])])].slice(0, 1000) };
      const a = await o.control.authorize(q).catch((): RelayOpAnswer => ({ ok: false, status: 503, code: "control_plane_unavailable" }));
      if (!a.ok) throw new HttpError(a.status, a.code, a.message ? { message: a.message } : {});
      return a.confirmation_id;
    };
    // ─── 运营：律所退约时按租户整体删除；中继上的事项状态异常时按事项重置（先记访问审计，记不进去即不删） ───
    const opsMatter = /^\/v1\/relay\/ops\/tenants\/([A-Za-z0-9_-]{1,80})\/matters\/([^/]+)$/.exec(raw);
    if (opsMatter && method === "DELETE") {
      const { who, key, rv } = opsAuth(req, raw, "relay.reset");
      const [tid, mid] = [opsMatter[1]!, opsMatter[2]!];
      if (!matterIdOk(mid)) throw new HttpError(400, "matter_invalid");
      const t = tenantOf(tid);
      // 第 74 批（D-330 第 3 条）：7 天软删除期内——撤销墓碑、原样恢复（块与登记行都还在；之后 7 天内不能再删）；已清除的没有可恢复的。
      // FX3（SR2-P2-2）：写墓碑时中软上没有登记的（unreg，不保存任何事项数据），任何时候都能撤销（7 天后也行）：撤销后按“没有这个事项”，可重新登记
      const tomb = t.deleted.get(mid);
      if (tomb?.purged && !tomb.unreg) throw deletedError(tomb);
      const gen = t.resets.get(mid) ?? 0;
      const asked = await askControl(tomb ? "matter_restored" : "matter_reset", t, tid, mid, tomb ? tomb.at : String(gen), who);
      stillLive(t);
      // 问的这会儿状态变了（有人删除、撤销或重置过）：不按旧的回答做
      if (t.deleted.get(mid)?.at !== tomb?.at || (t.resets.get(mid) ?? 0) !== gen) throw new HttpError(409, "matter_changed");
      const by = asked ? { confirmation: asked } : {};
      if (tomb) {
        const at = iso();
        access({ at, action: "matter_restore", operator: who, op_key: key, roster_version: rv, ...by, tid, mid, removed_bytes: 0, result: tomb.unreg ? "ok_unregistered" : "ok" });
        appendTomb(t, { k: "restored", mid, at, operator: who });
        t.deleted.delete(mid);
        t.restoredAt.set(mid, at);
        // 只唤醒该事项的读者（中继上没登记过的事项没有读者）
        wake(tid, t.matters.get(mid)?.readers ?? new Set());
        return send(res, 200, { ok: true, restored: true, removed_bytes: 0, ...(tomb.unreg ? { registered: false } : {}) });
      }
      const bytes = matterBytes(t, mid);
      access({ at: iso(), action: "matter_reset", operator: who, op_key: key, roster_version: rv, ...by, tid, mid, removed_bytes: bytes, result: "ok" });
      const rec: ResetRecord = { k: "reset", mid, at: iso(), operator: who };
      appendJournal(t, Buffer.from(`${JSON.stringify(rec)}\n`, "utf8"));
      for (const x of t.entries) if (x.mid === mid) t.gone.add(x.seq);
      noteReset(t, mid);
      for (const [k, cinfo] of [...t.chunks]) {
        if (!k.startsWith(`${mid}/`)) continue;
        t.chunks.delete(k);
        t.bytes -= cinfo.size;
        releasePending(t, cinfo.dev, cinfo.size);
      }
      rmSync(join(t.dir, "m", mid), { recursive: true, force: true });
      return send(res, 200, { ok: true, removed_bytes: bytes });
    }
    // V55：清掉一条有问题的成员链（先按事项重置、确认中继上已没有登记）；清后须由链上负责人重新交链
    const opsChain = /^\/v1\/relay\/ops\/tenants\/([A-Za-z0-9_-]{1,80})\/matters\/([^/]+)\/chain$/.exec(raw);
    if (opsChain && method === "DELETE") {
      const { who, key, rv } = opsAuth(req, raw, "relay.reset");
      const [tid, mid] = [opsChain[1]!, opsChain[2]!];
      if (!matterIdOk(mid)) throw new HttpError(400, "matter_invalid");
      const t = tenantOf(tid);
      if (t.matters.has(mid)) throw new HttpError(409, "matter_registered");
      const was = t.chains.get(mid);
      if (!was) throw new HttpError(404, "chain_unknown");
      const asked = await askControl("chain_cleared", t, tid, mid, `${was.root}:${t.resets.get(mid) ?? 0}`, who);
      stillLive(t);
      if (t.matters.has(mid) || t.chains.get(mid) !== was) throw new HttpError(409, "matter_changed");
      access({ at: iso(), action: "chain_cleared", operator: who, op_key: key, roster_version: rv, ...(asked ? { confirmation: asked } : {}), tid, mid, removed_bytes: 0, result: "ok" });
      rmSync(chainPath(t.dir, mid), { force: true });
      t.chains.delete(mid);
      return send(res, 200, { ok: true });
    }
    const opsTenant = /^\/v1\/relay\/ops\/tenants\/([A-Za-z0-9_-]{1,80})$/.exec(raw);
    if (opsTenant && method === "DELETE") {
      const { who, key, rv } = opsAuth(req, raw, "tenant.purge");
      const tid = opsTenant[1]!;
      await askControl("tenant_purge", null, tid, null, "", who);
      const t = tenants.get(tid);
      const bytes = t?.bytes ?? 0;
      access({ at: iso(), action: "tenant_purge", operator: who, op_key: key, roster_version: rv, tid, removed_bytes: bytes, result: "ok" });
      // 先标记“删除中”，在途请求读完请求体后放弃（复核 S11A-09）
      if (t) t.purging = true;
      tenants.delete(tid);
      badTenants.delete(tid);
      rmSync(tenantDir(tid), { recursive: true, force: true });
      wake(tid, null);
      return send(res, 200, { ok: true, removed_bytes: bytes });
    }

    send(res, 404, { error: "not_found" });
  }

  const server = createServer((req, res) => {
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.destroy();
      if (e instanceof HttpError) {
        // 拒绝时不读剩余请求体：直接回复并关闭连接（避免为一个被拒绝的大块继续收字节）
        res.setHeader("connection", "close");
        return send(res, e.status, { error: e.code, ...e.extra });
      }
      send(res, 500, { error: "relay_error" });
    });
  });
  server.on("close", () => {
    clearInterval(timer);
    clearInterval(reportTimer);
    for (const tid of [...waiters.keys()]) wake(tid, null);
  });
  return Object.assign(server, {
    sweep,
    purgeDeleted,
    flushReports,
    instance,
    metrics() {
      return { legacy_writes: legacyWrites, chain_denied: { ...chainDenied }, chains: [...tenants.values()].reduce((n, t) => n + t.chains.size, 0), tenant_max_bytes: tenantMax, tenants: [...tenants.values()].map((t) => ({ tid: t.tid, bytes: t.bytes })).sort((a, b) => a.tid.localeCompare(b.tid)) };
    },
    tenant(tid: string) {
      const t = tenants.get(tid);
      if (!t) return null;
      return {
        entries: t.entries.map((e) => structuredClone(e)),
        bytes: t.bytes,
        chunkFiles: [...t.chunks.keys()],
        controller: (mid: string) => t.matters.get(mid)?.controller ?? null,
        controlOf: (mid: string) => (t.matters.get(mid)?.ctl ? { ...t.matters.get(mid)!.ctl } : null),
        deleted: [...t.deleted.keys()],
        purged: [...t.deleted].filter(([, x]) => x.purged).map(([mid]) => mid),
        unregistered: [...t.deleted].filter(([, x]) => x.unreg).map(([mid]) => mid),
        claimedAt: (mid: string) => t.claimedAt.get(mid) ?? null,
      };
    },
  });
}

export { relayControl } from "./control-client.ts";

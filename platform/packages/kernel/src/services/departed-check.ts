/**
 * 第 74 批（V48，D-325）：已锁定的团队空间“满 30 天且签名确认才清除”的核对（这个档案自己的进程里执行）。
 *
 * 为什么单独一个进程：一个档案的数据只能由持有它自己数据库主密钥的进程打开（D-294）；被移出团队的人通常已经切到个人工作室，
 * 团队档案的内核不再运行。主进程（departed-purge.cjs）在需要时只为这一个档案拉起一次内核进程、只交它这一把密钥，
 * 进程只做这一件事：用这台电脑**在这个团队里的设备签名**取一次设备目录（与常规同步同一条控制面通道 GET /v1/directory，
 * 不出新的出站目的地），验控制面签名、版本只进不退（governance.applyDirectory），按 purgeVerdict 判定；判定清除时关掉账本与闸门后
 * 清除整个工作区（purgeWorkspace），把结果交给主进程删除这个档案的数据库主密钥包裹文件。
 *
 * 失败即保守：没有锁定记录、工作空间不是团队、目录取不到或验签不过、目录不是刚签发的、目录没列出本人、离开不满 30 天——都不删。
 * 第 74 批 FX3（SR2-P2-4）：锁定记录与工作空间类型以 keys/ 下的封装副本为准（明文被删、被改都不算“没锁定”“不是团队”）；
 * 这一次取到的签名目录列出本人“被移出 / 本人退出”本身也证明这是团队空间。明文锁定记录不在时按封装副本补回（主进程据它安排核对）。
 * now 只供用例模拟“满 30 天”（产品入口 electron-entry 不传）：签名请求、目录验签与判定用同一个时钟。
 */
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SoftwareSigner, type DeviceCertificate } from "@zr-legal/keys";
import { departedMembersOf, parsePublicKeyMap, type DepartedReason } from "@zr-legal/firm-trust";
import { slog } from "@zr-legal/safe-log";
import { defaultGatePath } from "../config.ts";
import { KernelDb } from "../db.ts";
import { configureSecretSealing, getDeviceKeys, keysDirOf } from "../devices.ts";
import { resolveIdentity } from "../identity.ts";
import { createLedgerSigner } from "../ledger-signer.ts";
import { readProfile } from "../profiles.ts";
import { FirmGovernance } from "../control-plane/governance.ts";
import { ControlPlaneClient } from "../control-plane/client.ts";
import { KernelGate } from "../egress/kernel-gate.ts";
import { MatterTokenStore } from "../egress/matter-tokens.ts";
import { backupTargetOf, readBackupState } from "./backup.ts";
import { readAccountMeta } from "./workspaces.ts";
import { governedKindOf, noteLock, PURGE_REASONS, purgeVerdict, purgeWorkspace, readEffectiveLock, readLock, sealedKindOf, cleanupPurgeTrash } from "./departed-lock.ts";

export type DepartedCheckOutcome = "purged" | "waiting" | "not_listed" | "kept";
export interface DepartedCheckResult {
  outcome: DepartedCheckOutcome;
  /** 原因代码（只有枚举，不含内容）。 */
  code: string;
  workspace: string;
  purge_after?: string;
}

export interface DepartedCheckOptions {
  dataRoot: string;
  workspace: string;
  dbKey?: string | undefined;
  env: NodeJS.ProcessEnv;
  /** 当前打开的档案也可以清（只在主进程拉起正常内核之前为当前档案核对时为 true）。 */
  allowCurrent?: boolean;
  /** 只供用例：模拟时钟（签名请求、目录验签与判定共用）。 */
  now?: () => number;
}

/** 原因代码只取小写枚举（进日志与主进程）。 */
const safeCode = (x: unknown): string => (typeof x === "string" && /^[a-z][a-z0-9_]{0,30}$/.test(x) ? x : "other");
const kept = (workspace: string, code: string): DepartedCheckResult => ({ outcome: "kept", code, workspace });

export async function runDepartedCheck(o: DepartedCheckOptions): Promise<DepartedCheckResult> {
  const now = o.now ?? Date.now;
  cleanupPurgeTrash(o.dataRoot);
  const prof = readProfile(o.dataRoot, o.workspace);
  if (!prof) return kept(o.workspace, "no_profile");
  const workspaceDir = join(o.dataRoot, o.workspace);
  const who = { tid: prof.tid, member_slug: prof.member_slug };
  // 封装副本（keys/ 下）要先登记这个档案的封装密钥才读得了（FX3）
  const keysDir = keysDirOf(workspaceDir);
  configureSecretSealing(keysDir, o.dbKey);
  // 锁定记录是前提：从没锁定过的档案不核对、不删（FX3：封装副本为准；明文不在即补回）
  const lock0 = readEffectiveLock(workspaceDir, keysDir, who, now());
  if (!lock0) return kept(o.workspace, "no_lock");
  if (!readLock(workspaceDir, who)) {
    try {
      noteLock(workspaceDir, who, { source: lock0.source, checked: true, now: now() }, keysDir);
    } catch {
      // 补不回：下次再补
    }
  }
  // 类型（FX3）：封装副本说是个人工作室（取自云端应答）→ 照旧不删；没有封装副本时明文只作参考——下面签名目录列出本人“被移出 / 退出”时按团队
  const sealedKind = sealedKindOf(keysDir, who);
  if (sealedKind === "personal") return kept(o.workspace, "not_team");
  const kind0 = governedKindOf(keysDir, who, readAccountMeta(workspaceDir)?.workspace_kind ?? null);
  if (!o.env.ZR_CONTROL_PLANE_BASE) return kept(o.workspace, "cp_not_configured");
  if (!existsSync(join(workspaceDir, "ledger.db"))) return kept(o.workspace, "no_ledger");

  const db = new KernelDb(join(workspaceDir, "ledger.db"), { key: o.dbKey });
  let gate: KernelGate | null = null;
  let verdict: ReturnType<typeof purgeVerdict>;
  let deviceId = "";
  try {
    db.migrate();
    const identity = resolveIdentity(db, prof.firm_slug, prof.member_slug);
    const root = db.get<{ root_public_key_pem: string }>(`SELECT root_public_key_pem FROM firm_identity WHERE tenant_id = ?`, [identity.tenantId]);
    deviceId = prof.device_id ?? `dev_${prof.firm_slug}_${prof.member_slug}`;
    const row = db.get<{ cert_json: string }>(`SELECT cert_json FROM devices WHERE device_id = ?`, [deviceId]);
    if (!root || !row) return kept(o.workspace, "no_device");
    let signer: SoftwareSigner;
    let cert: DeviceCertificate;
    try {
      signer = new SoftwareSigner(getDeviceKeys(keysDir).signPrivateKeyPem);
      cert = JSON.parse(row.cert_json) as DeviceCertificate;
    } catch {
      return kept(o.workspace, "no_device");
    }
    const ledger = createLedgerSigner({ db, deviceId, signer, tenantId: identity.tenantId });
    const env = { ...o.env };
    // 闸门套接字按这个工作区派生（与当前打开的档案的闸门互不冲突）；测试用的固定管道名不沿用
    delete env.ZR_GATE_PIPE;
    const governance = new FirmGovernance({
      db,
      tenantId: identity.tenantId,
      userId: identity.userId,
      deviceId,
      rootPublicKeyPem: root.root_public_key_pem,
      signer: ledger,
      env,
      controlPlaneBase: env.ZR_CONTROL_PLANE_BASE || null,
      cpKeys: parsePublicKeyMap(env.ZR_CONTROL_PLANE_KEYS),
      seatKeys: parsePublicKeyMap(env.ZR_SEAT_KEYS),
      now,
    });
    let gateEntry = "packages/egress-gate/src/main.ts";
    try {
      gateEntry = fileURLToPath(new URL("../../../egress-gate/src/main.ts", import.meta.url));
    } catch {
      // CJS 制品：由 ZR_EGRESS_GATE_ENTRY 指定
    }
    const runtime: string | undefined = env.KWL_GATE_NODE ? env.KWL_GATE_NODE : (process as { versions?: { electron?: string } }).versions?.electron ? "node" : undefined;
    gate = new KernelGate({
      db,
      env,
      socketPath: defaultGatePath({ workspaceDir, firmSlug: prof.firm_slug, env }),
      entryPath: env.ZR_EGRESS_GATE_ENTRY ?? gateEntry,
      ...(runtime ? { runtime } : {}),
      ...(env.KWL_GATE_NODE_SHA256 ? { runtimeSha256: env.KWL_GATE_NODE_SHA256 } : {}),
      secret: randomBytes(32).toString("hex"),
      revoked: { rids: new Set(), jtis: new Set() },
      tokens: new MatterTokenStore(db),
      signer: ledger,
      resolveRoute: () => null,
      governance,
    });
    const g = gate;
    const client = new ControlPlaneClient({ gov: governance, relay: (req) => g.cp(req), tenantId: identity.tenantId, device: { deviceId, cert, signer }, now });
    // 清除前取一次最新的签名信号（就是这一次）：取不到、验签不过都不删
    const r = await client.request("GET", "/v1/directory").catch(() => null);
    let fetched: Parameters<typeof purgeVerdict>[0]["fetched"] = null;
    let code = `fetch_failed.${r && !r.ok ? safeCode(r.error) : "other"}`;
    if (r?.ok) {
      const applied = governance.applyDirectory(r.json);
      const body = applied.accepted ? governance.openSigned<{ issued_at?: unknown; expires_at?: unknown; departed_members?: unknown }>(r.json, "kwl-device-directory") : null;
      if (body) {
        fetched = { issued_at: String(body.issued_at ?? ""), expires_at: String(body.expires_at ?? ""), departed: new Map(departedMembersOf(body.departed_members).map((d) => [d.uid, { at: d.at, reason: d.reason }] as const)) };
      } else code = `directory_rejected.${safeCode(applied.code)}`;
    }
    // 签名目录列出本人“被移出 / 本人退出”：这本身就是团队空间的签名证明（FX3，不看明文 account-meta）
    const mine = fetched?.departed.get(identity.userId);
    const kind = kind0 === "team" || (mine && PURGE_REASONS.includes(mine.reason)) ? "team" : kind0;
    verdict = purgeVerdict({ kind, self: identity.userId, fetched, now: now() });
    if (verdict.verdict === "keep") {
      if (fetched) noteLock(workspaceDir, who, { source: "hint", checked: true, now: now() }, keysDir);
      return kept(o.workspace, fetched ? verdict.why : code);
    }
    if (verdict.verdict === "not_listed") {
      // 团队重新启用了他：不删；清掉离开时刻（到期重新起算），锁定以能不能登录为准
      noteLock(workspaceDir, who, { source: "directory", signed: null, checked: true, now: now() }, keysDir);
      return { outcome: "not_listed", code: "not_listed", workspace: o.workspace };
    }
    const signed = { at: verdict.departed_at, reason: verdict.reason as DepartedReason };
    noteLock(workspaceDir, who, { source: "directory", signed, checked: true, now: now() }, keysDir);
    // 停用（平台停用、团队停用成员）：只锁定、不清除
    if (verdict.verdict === "disabled") return kept(o.workspace, "disabled");
    if (verdict.verdict === "wait") return { outcome: "waiting", code: "too_early", workspace: o.workspace, purge_after: verdict.purge_after };
  } catch (e) {
    slog.event("KERNEL_DEPARTED_CHECK_FAILED", { reason: (e as Error)?.name === "DomainError" ? "domain" : "error" });
    return kept(o.workspace, "error");
  } finally {
    await gate?.close().catch(() => {});
    try {
      db.close();
    } catch {
      // 已关闭
    }
  }
  // 满 30 天、签名确认：先删这个档案在它自己设的备份位置上的那一份（按本档案主密钥派生的不透明目录，别的档案的不会被算中），再清工作区
  let backup: "removed" | "unreachable" | "none" = "none";
  const bdir = readBackupState(join(workspaceDir, "backup.json")).dir;
  if (bdir && o.dbKey) {
    const target = backupTargetOf(bdir, o.dbKey, prof.tid, deviceId);
    try {
      if (lstatSync(target).isDirectory()) {
        rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        backup = "removed";
      } else backup = "unreachable";
    } catch {
      backup = existsSync(bdir) ? "removed" : "unreachable";
    }
  } else if (bdir) backup = "unreachable";
  const done = purgeWorkspace({ dataRoot: o.dataRoot, workspace: o.workspace, allowCurrent: o.allowCurrent === true, entry: { team: prof.firm_name || null, reason: verdict.reason, departed_at: verdict.departed_at, backup }, now: now() });
  return done ? { outcome: "purged", code: "purged", workspace: o.workspace } : kept(o.workspace, "purge_failed");
}

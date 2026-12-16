/**
 * 恢复托管份额的分发、删除与使用（V55 G0⑤）。界面是命令行工具（scripts/escrow-tool.mjs），判断都在这里。
 *
 * 分发是一次做完、不可逆的操作，次序写死：
 *   ① begin 写下每一份交给谁 → ② export_share 逐份写到各持有人自带的外接介质（每份单独文件；写完立即读回比对）→
 *   ③ verify_share 从写出的介质里读回任意 3 份，重组、核对私钥摘要与托管公钥 → ④ acknowledge 每位持有人签收自己那一份的编号 →
 *   ⑤ finish 删本机目录、清备份旧代，出四行回执。③④ 没做完，⑤ 一律拒绝；中途取消，本机份额原样还在，可以接着做或重来。
 *
 * - 份额只写到律所指定的外接介质，本机不留临时文件；读回与恢复使用同样直读介质或逐行手工录入，不落盘。
 * - 份额内容不进审计、日志、应答与数据库：只记编号、持有人、摘要与时刻。
 * - 备份不再带份额目录（services/backup.ts SKIP）；已有的旧代由 finish 立即再备份一次清掉，清不掉的写“待清”，不写“已删除”。
 * - 回执只覆盖本机与所列备份：操作系统级备份与同步盘查不全，由操作人自查后填写。
 * - 根私钥在、律所身份记录不在（恢复开通电脑、账本重建）时不再自动生成新的托管钥：用任意 3 份份额或同事电脑上的原托管公钥接回（adopt），或重新走一次分发。
 */
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createHash, createPublicKey, randomBytes } from "node:crypto";
import { basename, dirname, join, resolve, sep } from "node:path";
import { b64urlDecode, combineFirmShares, combineRecoveryPrivateKey, decodeFirmShare, encodeFirmShare, generateRecoveryEscrow, shareFromText, shareToText, recoveryPrivateHash, splitRecoveryPrivateKey } from "@zr-legal/keys";
import { DomainError, FaultCode, notFound, validation } from "@zr-legal/domain";
import type { KernelDb } from "../db.ts";
import { readSecretFile, writeRecoveryShares } from "../devices.ts";
import { writeExportFile } from "./export-file.ts";

export const SHARE_TOTAL = 5;
export const SHARE_THRESHOLD = 3;
const SHARE_FILE_RE = /^恢复份额-\d-\d{8}\.txt$/;

export interface EscrowDeps {
  db: KernelDb;
  tenantId: string;
  keysDir: string;
  firmName: string;
  /** 内存里正在用的律所身份：接回或换新托管公钥后，之后新建的事项立即用它。 */
  firm: { recoveryPublicKeyPem: string };
  insideDataRoot: (path: string) => boolean;
  /** 备份目录（没设为 null）、是否还有旧代没清、立即备份一次。 */
  backup: { dir: () => string | null; pending: () => boolean; lastOkAt: () => string | null; markPrune: () => void; run: () => Promise<void> };
  /** 本机生成过的整机恢复包的时刻。 */
  packagesCreated: () => string[];
  /** 把本机能打开的事项密钥改用新的托管公钥再包一份；返回改了几个事项、几个打不开。 */
  rewrap: (recoveryPublicKeyPem: string) => { done: number; skipped: number };
  audit: (action: string, objectId: string, detail?: unknown) => void;
  /** 使用托管：进发件箱通知风控与任命人（services/firm-governance.ts）。 */
  notifyUse: (useId: string, body: Record<string, unknown>) => void;
  /** 律所管理员、且这台电脑持有律所根。 */
  requireHolder: () => void;
  /** 正式产品：份额只许写到、读自与本机数据不在同一个磁盘卷上的位置。 */
  externalOnly: boolean;
  now?: () => number;
}

interface LocalShare {
  x: number;
  y: string;
  privateKeyHash: string;
}
interface DistRow {
  private_hash: string;
  recovery_pub_sha256: string;
  started_at: string;
  verified_at: string | null;
  deleted_at: string | null;
  receipt_json: string | null;
}
export interface ReceiptLine {
  key: "local" | "backup" | "old_packages" | "os_backup";
  where: string;
  status: "已删除" | "待清" | "未发现" | "已发现";
  note: string;
  at: string;
}

const sha = (s: string | Uint8Array): string => createHash("sha256").update(s).digest("hex");
const pubOf = (privateKeyPem: string): string => createPublicKey(privateKeyPem).export({ format: "pem", type: "spki" }).toString();
/** 公钥指纹：念着核对用（16 位，四位一组）。 */
export const escrowFingerprint = (pem: string): string => sha(pem.trim()).slice(0, 16).toUpperCase().match(/.{4}/g)!.join(" ");
export const sharesDirOf = (keysDir: string): string => join(keysDir, "recovery-shares");
export const localShareFiles = (keysDir: string): string[] => {
  try {
    return readdirSync(sharesDirOf(keysDir)).filter((f) => /^share-\d+\.json$/.test(f));
  } catch {
    return [];
  }
};

/**
 * 分发做完没有（团队事项的新建门禁，只看持有律所根的那台电脑）：有分发记录且本机份额已删，或用原托管公钥接回过。
 * 成员的电脑没有律所根，从来没有份额，不受影响。
 */
export function escrowSettled(db: KernelDb, tenantId: string, keysDir: string): boolean {
  if (!existsSync(join(keysDir, "firm-root.json"))) return true;
  return localShareFiles(keysDir).length === 0 && !!db.get(`SELECT 1 AS x FROM escrow_distribution WHERE tenant_id = ? AND deleted_at IS NOT NULL`, [tenantId]);
}

/** 从文本里取出份额段（说明文字之外，以 KWS1 起头的四行）并核对；错在哪一行就报哪一行。 */
export function parseShareText(text: string): Uint8Array {
  const rows = text.split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
  const i = rows.findIndex((r) => /^KWS[1IL]$/i.test(r));
  if (i < 0) throw validation("没有找到恢复份额：文件或录入的内容里应有单独一行“KWS1”", { reason: "share_not_found" });
  try {
    return shareFromText(rows.slice(i, i + 4).join("\n"));
  } catch (e) {
    const err = e as { message?: string; code?: string; line?: number };
    throw validation(`这份恢复份额读不出来：${err.message ?? "内容不完整"}`, { reason: "share_invalid", code: err.code ?? null, ...(err.line ? { line: err.line } : {}) });
  }
}

export class EscrowService {
  private readonly d: EscrowDeps;
  /** 读回核对、恢复使用时读入的份额：只在内存，用完或取消即清零。 */
  private held = new Map<number, Uint8Array>();
  constructor(d: EscrowDeps) {
    this.d = d;
  }
  private iso(): string {
    return new Date(this.d.now?.() ?? Date.now()).toISOString();
  }
  private row(): DistRow | null {
    return this.d.db.get<DistRow>(`SELECT private_hash, recovery_pub_sha256, started_at, verified_at, deleted_at, receipt_json FROM escrow_distribution WHERE tenant_id = ?`, [this.d.tenantId]) ?? null;
  }
  private custody() {
    return this.d.db.all<{ share_no: string; holder: string; medium: string; share_sha256: string; exported_at: string; verified_at: string | null; acknowledged_at: string | null }>(
      `SELECT share_no, holder, medium, share_sha256, exported_at, verified_at, acknowledged_at FROM escrow_share_custody WHERE tenant_id = ? ORDER BY share_no`,
      [this.d.tenantId],
    );
  }
  private local(): LocalShare[] {
    return localShareFiles(this.d.keysDir).map((f) => readSecretFile<LocalShare>(join(sharesDirOf(this.d.keysDir), f)));
  }
  /** 本机的 5 份齐全、又确实对应正在使用的托管公钥。写到一半断电、或写完没来得及换公钥的都不算：留着没有用处，只会挡住重新分发。 */
  private usable(): boolean {
    try {
      const l = this.local();
      if (l.length !== SHARE_TOTAL) return false;
      this.checkLocal(l);
      return true;
    } catch {
      return false;
    }
  }
  /** 以前那次分发的保管人名单留底：旧份额还能打开换钥之前的事项。 */
  private archiveCustody(): void {
    this.d.db.run(
      `INSERT OR IGNORE INTO escrow_share_custody_old (tenant_id, private_hash, share_no, holder, exported_at)
       SELECT c.tenant_id, r.private_hash, c.share_no, c.holder, c.exported_at FROM escrow_share_custody c JOIN escrow_distribution r ON r.tenant_id = c.tenant_id WHERE c.tenant_id = ? AND r.private_hash <> ''`,
      [this.d.tenantId],
    );
  }
  private encode(s: LocalShare): Uint8Array {
    const y = b64urlDecode(s.y);
    const setId = createHash("sha256").update(s.privateKeyHash).digest().subarray(0, 4);
    const out = encodeFirmShare({ setId: new Uint8Array(setId), threshold: SHARE_THRESHOLD, total: SHARE_TOTAL, x: s.x, y });
    y.fill(0);
    return out;
  }
  clear(): void {
    for (const b of this.held.values()) b.fill(0);
    this.held.clear();
  }

  status(): Record<string, unknown> {
    const { db, keysDir, firm } = this.d;
    const r = this.row();
    const local = localShareFiles(keysDir).length;
    const holder = existsSync(join(keysDir, "firm-root.json"));
    return {
      holds_root: holder,
      key_ready: !!firm.recoveryPublicKeyPem,
      public_key_pem: firm.recoveryPublicKeyPem || null,
      fingerprint: firm.recoveryPublicKeyPem ? escrowFingerprint(firm.recoveryPublicKeyPem) : null,
      local_shares: local,
      settled: escrowSettled(db, this.d.tenantId, keysDir),
      // distribute 份额还在本机，要分发 / adopt 没有托管公钥，先接回或重新分发 / redistribute 有公钥、没有份额也没有分发记录（恢复过电脑）：确认份额在谁手里
      needs: !holder ? null : local > 0 && this.usable() ? "distribute" : !firm.recoveryPublicKeyPem ? "adopt" : escrowSettled(db, this.d.tenantId, keysDir) ? null : "redistribute",
      total: SHARE_TOTAL,
      threshold: SHARE_THRESHOLD,
      distribution: r ? { started_at: r.started_at, verified_at: r.verified_at, deleted_at: r.deleted_at, shares: this.custody().map(({ share_sha256: _s, ...c }) => c) } : null,
      receipt: this.receipt(),
      uses: db.all(`SELECT use_id, matter_id, holders_json, reason, at FROM escrow_uses WHERE tenant_id = ? ORDER BY at DESC LIMIT 20`, [this.d.tenantId]),
      held: [...this.held.keys()].sort(),
    };
  }

  /** ① 写下每一份交给谁。redistribute = 换一把新的托管钥、重新切份（旧份额作废；同事的电脑仍用旧钥匙，见应答说明）。 */
  begin(p: { holders?: unknown; redistribute?: unknown }): Record<string, unknown> {
    this.d.requireHolder();
    const { db, tenantId, keysDir, firm } = this.d;
    const holders = (Array.isArray(p.holders) ? p.holders : []).map((h) => String(h ?? "").trim().slice(0, 40));
    if (holders.length !== SHARE_TOTAL || holders.some((h) => !h)) throw validation(`请写下 ${SHARE_TOTAL} 份恢复份额各由谁保管（合伙人不足 ${SHARE_TOTAL} 位的可以一人多份）`);
    // 任意 3 份就能打开全部团队事项：不能让一个人凑齐
    const most = Math.max(...holders.map((h) => holders.filter((x) => x === h).length));
    if (most >= SHARE_THRESHOLD) throw validation(`任意 ${SHARE_THRESHOLD} 份就能打开全部团队事项：同一个人不能保管 ${SHARE_THRESHOLD} 份或更多`, { reason: "holder_reaches_threshold" });
    let rewrapped: { done: number; skipped: number } | null = null;
    if (p.redistribute === true && localShareFiles(keysDir).length > 0 && !this.usable()) {
      rmSync(sharesDirOf(keysDir), { recursive: true, force: true });
      this.d.audit("recovery.escrow_stale_local_discarded", tenantId);
    }
    if (localShareFiles(keysDir).length === 0) {
      if (p.redistribute !== true)
        throw new DomainError("conflict", firm.recoveryPublicKeyPem ? "这台电脑上没有恢复份额：已经分发过，或这台电脑是恢复出来的。确认原来的份额找不齐了，再选“重新分发”" : "这台电脑还没有恢复托管公钥：请用原来的 3 份份额或同事电脑上的托管公钥接回，或选“重新分发”", 409, { reason: firm.recoveryPublicKeyPem ? "no_local_shares" : "escrow_key_missing" });
      const pair = generateRecoveryEscrow();
      const { shares, privateKeyHash } = splitRecoveryPrivateKey(pair.privateKeyPem, SHARE_TOTAL, SHARE_THRESHOLD);
      // 先落份额、再换公钥：中断在两步之间时，多出来的份额没有用处，不会出现“事项包给了没有份额的钥匙”
      writeRecoveryShares(keysDir, shares, privateKeyHash);
      rewrapped = db.tx(() => {
        db.run(`UPDATE firm_identity SET recovery_public_key_pem = ? WHERE tenant_id = ?`, [pair.publicKeyPem, tenantId]);
        return this.d.rewrap(pair.publicKeyPem);
      });
      firm.recoveryPublicKeyPem = pair.publicKeyPem;
      this.d.audit("recovery.escrow_renewed", tenantId, { fingerprint: escrowFingerprint(pair.publicKeyPem), ...rewrapped });
    }
    const local = this.local();
    if (local.length !== SHARE_TOTAL) throw new DomainError("conflict", `这台电脑上应有 ${SHARE_TOTAL} 份恢复份额，实际 ${local.length} 份：不要继续，请选“重新分发”或联系客服`, 409, { reason: "local_shares_incomplete" });
    this.checkLocal(local);
    db.tx(() => {
      this.archiveCustody();
      db.run(
        `INSERT INTO escrow_distribution (tenant_id, private_hash, recovery_pub_sha256, total, threshold, started_at) VALUES (?,?,?,?,?,?)
         ON CONFLICT(tenant_id) DO UPDATE SET private_hash = excluded.private_hash, recovery_pub_sha256 = excluded.recovery_pub_sha256, started_at = excluded.started_at, verified_at = NULL, deleted_at = NULL, receipt_json = NULL`,
        [tenantId, local[0]!.privateKeyHash, sha(firm.recoveryPublicKeyPem), SHARE_TOTAL, SHARE_THRESHOLD, this.iso()],
      );
      db.run(`DELETE FROM escrow_share_custody WHERE tenant_id = ?`, [tenantId]);
    });
    this.clear();
    this.d.audit("recovery.escrow_distribution_started", tenantId);
    return {
      ok: true,
      shares: holders.map((holder, i) => ({ share_no: i + 1, holder })),
      rewrapped,
      note: rewrapped ? `已换成新的托管钥匙，这台电脑能打开的 ${rewrapped.done} 个事项已改用它。同事的电脑还在用原来的托管公钥：他们负责的事项仍要靠原来的份额才能恢复，原来的份额找得到的请不要销毁。` : null,
    };
  }
  /** 本机这 5 份确实对应正在使用的托管公钥：不对应的分发出去也打不开任何事项。 */
  private checkLocal(local: LocalShare[]): void {
    const c = combineRecoveryPrivateKey(local.slice(0, SHARE_THRESHOLD).map((s) => ({ x: s.x, y: b64urlDecode(s.y) })), local[0]!.privateKeyHash);
    if (!c.ok || pubOf(c.privateKeyPem).trim() !== this.d.firm.recoveryPublicKeyPem.trim()) throw new DomainError("conflict", "这台电脑上的份额与正在使用的托管公钥对不上：不要分发，请选“重新分发”或联系客服", 409, { reason: "local_shares_mismatch" });
  }

  /** 介质位置：须是已有的目录、不在本机数据与备份里；正式产品还须与本机数据不在同一个磁盘卷。 */
  private medium(dir: string): string {
    if (!dir) throw validation("请选 U 盘上的文件夹");
    const abs = resolve(dir);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) throw validation("找不到这个文件夹：请确认 U 盘已插好，再写一次", { reason: "medium_missing" });
    const real = realpathSync(abs);
    const bk = this.d.backup.dir();
    const inBackup = !!bk && existsSync(bk) && `${real}${sep}`.startsWith(`${realpathSync(bk)}${sep}`);
    if (this.d.insideDataRoot(real) || this.d.insideDataRoot(abs) || inBackup) throw validation("份额不能写在这台电脑的数据目录或备份位置里：请用持有人自带的 U 盘", { reason: "medium_local" });
    if (this.d.externalOnly && statSync(real).dev === statSync(this.d.keysDir).dev) throw validation("这个文件夹就在这台电脑的磁盘上：份额只能写到持有人自带的 U 盘", { reason: "medium_same_disk" });
    return real;
  }

  /** ② 写出一份：每张介质只放一份；写完同步落盘、立即读回逐字节比对。已写过的可以重写（介质坏了换一张）。 */
  exportShare(p: { share_no?: unknown; holder?: unknown; dir?: unknown }): Record<string, unknown> {
    this.d.requireHolder();
    this.active();
    const n = Number(p.share_no);
    const holder = String(p.holder ?? "").trim().slice(0, 40);
    if (!holder) throw validation("请写明这一份交给谁");
    const s = this.local().find((x) => x.x === n);
    if (!s) throw notFound("这一份恢复份额");
    if (this.custody().filter((c) => c.holder === holder && Number(c.share_no) !== n).length >= SHARE_THRESHOLD - 1) throw validation(`同一个人不能保管 ${SHARE_THRESHOLD} 份或更多`, { reason: "holder_reaches_threshold" });
    const dir = this.medium(String(p.dir ?? ""));
    const day = new Date(Date.parse(this.iso()) + 8 * 3_600_000).toISOString().slice(0, 10); // 纸面日期按北京时间
    const name = `恢复份额-${n}-${day.replace(/-/g, "")}.txt`;
    const others = readdirSync(dir).filter((f) => SHARE_FILE_RE.test(f) && f !== name);
    if (others.some((f) => !f.startsWith(`恢复份额-${n}-`))) throw validation("这个 U 盘上已经有另一份恢复份额：每份要放在各自的 U 盘上，请换一个", { reason: "medium_has_share" });
    const enc = this.encode(s);
    const text = [
      `${this.d.firmName} · 恢复份额 第 ${n} 份（共 ${SHARE_TOTAL} 份，任意 ${SHARE_THRESHOLD} 份可以打开本所全部团队事项）`,
      `保管人：${holder}`,
      `写出日期：${day}`,
      `恢复份额识别码：${escrowFingerprint(this.d.firm.recoveryPublicKeyPem)}`,
      "请单独保管，不要拍照、不要发给任何人、不要放进电脑或网盘。中软不会向你索要它。",
      "",
      ...shareToText(enc).split("\n"),
      "",
    ].join("\r\n");
    const file = join(dir, name);
    try {
      writeExportFile(file, Buffer.from(text, "utf8"), this.d.keysDir);
      const back = parseShareText(readFileSync(file, "utf8"));
      const same = Buffer.from(back).equals(Buffer.from(enc));
      back.fill(0);
      if (!same) throw new Error("readback");
    } catch {
      rmSync(file, { force: true });
      throw new DomainError("conflict", "没有写成：这个 U 盘写不进去，或写完读回来不一样。请换一个 U 盘重写这一份；本机的份额还在", 409, { reason: "medium_write_failed" });
    } finally {
      enc.fill(0);
    }
    const digest = sha(text);
    this.d.db.tx(() => {
      this.d.db.run(
        `INSERT INTO escrow_share_custody (tenant_id, share_no, holder, medium, share_sha256, exported_at) VALUES (?,?,?,?,?,?)
         ON CONFLICT(tenant_id, share_no) DO UPDATE SET holder = excluded.holder, medium = excluded.medium, share_sha256 = excluded.share_sha256, exported_at = excluded.exported_at, verified_at = NULL, acknowledged_at = NULL`,
        [this.d.tenantId, String(n), holder, basename(dirname(file)) || "U 盘", digest, this.iso()],
      );
      // 有一份重写过：之前的读回核对不算数，要重新读回
      this.d.db.run(`UPDATE escrow_distribution SET verified_at = NULL WHERE tenant_id = ?`, [this.d.tenantId]);
      this.d.audit("recovery.escrow_share_exported", this.d.tenantId, { share_no: n, holder });
    });
    const left = SHARE_TOTAL - this.custody().length;
    return { ok: true, share_no: n, file: name, left, next: left > 0 ? `第 ${n} 份已写好。请取下这个 U 盘交给${holder}，再插下一个。` : `第 ${n} 份已写好，${SHARE_TOTAL} 份都写完了。下一步：从写好的 U 盘里读回任意 ${SHARE_THRESHOLD} 份做核对。` };
  }
  private active(): DistRow {
    const r = this.row();
    if (!r || r.deleted_at) throw new DomainError("conflict", "还没有开始分发：请先写下每一份交给谁", 409, { reason: "not_started" });
    return r;
  }

  /** 读一份进内存：path = 直接从介质读（不复制到本机）；text = 逐行手工录入。 */
  private read(p: { path?: unknown; text?: unknown }): Uint8Array {
    if (typeof p.text === "string" && p.text.trim()) return parseShareText(p.text);
    const path = String(p.path ?? "");
    if (!path) throw validation("请给出 U 盘上的份额文件，或逐行录入");
    let f = resolve(path);
    if (!existsSync(f)) throw validation("读不到这个文件：请确认 U 盘已插好", { reason: "medium_missing" });
    if (statSync(f).isDirectory()) {
      const names = readdirSync(f).filter((x) => SHARE_FILE_RE.test(x));
      if (names.length !== 1) throw validation(names.length === 0 ? "这个文件夹里没有恢复份额" : "这个文件夹里不止一份恢复份额：请指明是哪个文件", { reason: "share_not_found" });
      f = join(f, names[0]!);
    }
    f = realpathSync(f);
    if (this.d.insideDataRoot(f)) throw validation("这个文件在这台电脑的数据目录里：请从 U 盘读，或逐行录入", { reason: "medium_local" });
    if (this.d.externalOnly && statSync(f).dev === statSync(this.d.keysDir).dev) throw validation("这个文件在这台电脑的磁盘上：请直接从 U 盘读，或逐行录入；拷进来的那份请删掉", { reason: "medium_same_disk" });
    if (statSync(f).size > 16 * 1024) throw validation("这不是恢复份额文件", { reason: "share_not_found" });
    return parseShareText(readFileSync(f, "utf8"));
  }
  /** 读入一份；凑够 3 份即重组。返回托管私钥，或还差几份。 */
  private hold(b: Uint8Array): { x: number; privateKeyPem: string | null } {
    const s = decodeFirmShare(b);
    s.y.fill(0);
    for (const o of this.held.values()) {
      if (!Buffer.from(o.subarray(1, 6)).equals(Buffer.from(b.subarray(1, 6)))) {
        b.fill(0);
        throw validation("这一份与已读入的不是同一次分发的：重新分发过之后，新旧份额不能混用", { reason: "share_set_mismatch" });
      }
    }
    this.held.get(s.x)?.fill(0);
    this.held.set(s.x, b);
    return { x: s.x, privateKeyPem: this.held.size < SHARE_THRESHOLD ? null : this.reconstruct(s.x) };
  }
  /** 用刚读入的那一份加另外任意两份重组托管私钥；合不出来返回 null。 */
  private reconstruct(x: number): string | null {
    // 已读入的每一份都参与核对：第 3 份之后再读的，与前面任意两份重组
    const all = [...this.held.entries()];
    const three = [...all.filter(([k]) => k !== x).slice(0, SHARE_THRESHOLD - 1).map(([, v]) => v), this.held.get(x)!];
    const seed = combineFirmShares(three);
    const hash = createHash("sha256").update(seed).digest("base64url");
    const sh = three.map((v) => {
      const d = decodeFirmShare(v);
      return { x: d.x, y: d.y };
    });
    const c = combineRecoveryPrivateKey(sh, hash);
    seed.fill(0);
    for (const v of sh) v.y.fill(0);
    return c.ok ? c.privateKeyPem : null;
  }

  /** ③ 从写出的介质里读回任意 3 份，重组一次、核对私钥摘要与托管公钥。 */
  verifyShare(p: { path?: unknown; text?: unknown }): Record<string, unknown> {
    this.d.requireHolder();
    const r = this.active();
    const b = this.read(p);
    const { x, privateKeyPem } = this.hold(b);
    const c = this.custody().find((k) => Number(k.share_no) === x);
    if (!c) {
      this.held.get(x)?.fill(0);
      this.held.delete(x);
      throw validation(`第 ${x} 份还没有在这一轮写出过：请读刚写好的 U 盘`, { reason: "share_not_exported" });
    }
    if (this.held.size < SHARE_THRESHOLD) return { ok: true, verified: false, share_no: x, read: this.held.size, need: SHARE_THRESHOLD - this.held.size };
    const good = !!privateKeyPem && sha(pubOf(privateKeyPem)) === r.recovery_pub_sha256 && pubOf(privateKeyPem).trim() === this.d.firm.recoveryPublicKeyPem.trim();
    const nos = [...this.held.keys()].sort();
    this.clear();
    if (!good) {
      this.d.audit("recovery.escrow_verify_failed", this.d.tenantId, { shares: nos });
      throw new DomainError("conflict", `读回的第 ${nos.join("、")} 份重组出来不是本所的托管钥匙：至少有一份写坏或拿错了。本机的份额还在，请换 U 盘重写这几份，再读回一次`, 409, { reason: "verify_failed", shares: nos });
    }
    const at = this.iso();
    this.d.db.tx(() => {
      for (const n of nos) this.d.db.run(`UPDATE escrow_share_custody SET verified_at = ? WHERE tenant_id = ? AND share_no = ?`, [at, this.d.tenantId, String(n)]);
      this.d.db.run(`UPDATE escrow_distribution SET verified_at = ? WHERE tenant_id = ?`, [at, this.d.tenantId]);
      this.d.audit("recovery.escrow_verified", this.d.tenantId, { shares: nos });
    });
    return { ok: true, verified: true, share_no: x, shares: nos, text: `读回核对通过（第 ${nos.join("、")} 份）：U 盘里的份额能打开本所的团队事项。` };
  }

  /** ④ 持有人签收自己那一份的编号。 */
  acknowledge(p: { share_no?: unknown; holder?: unknown }): Record<string, unknown> {
    this.d.requireHolder();
    this.active();
    const n = String(Number(p.share_no));
    const c = this.custody().find((k) => k.share_no === n);
    if (!c) throw notFound("这一份的写出记录");
    if (c.holder !== String(p.holder ?? "").trim()) throw validation(`第 ${n} 份写的保管人是${c.holder}：请由他本人签收`, { reason: "holder_mismatch" });
    this.d.db.run(`UPDATE escrow_share_custody SET acknowledged_at = ? WHERE tenant_id = ? AND share_no = ?`, [this.iso(), this.d.tenantId, n]);
    this.d.audit("recovery.escrow_share_acknowledged", this.d.tenantId, { share_no: Number(n), holder: c.holder });
    return { ok: true, left: this.custody().filter((k) => !k.acknowledged_at).length };
  }

  /** ⑤ 删本机份额、清备份旧代，出四行回执。 */
  async finish(p: { os_backup?: unknown; os_backup_where?: unknown }): Promise<Record<string, unknown>> {
    this.d.requireHolder();
    const r = this.active();
    const cs = this.custody();
    if (cs.length < SHARE_TOTAL) throw new DomainError("conflict", `还有 ${SHARE_TOTAL - cs.length} 份没有写到 U 盘：不能删除本机的份额`, 409, { reason: "not_all_exported" });
    if (!r.verified_at) throw new DomainError("conflict", `还没有从 U 盘里读回 ${SHARE_THRESHOLD} 份做核对：不能删除本机的份额（U 盘写坏了就再也找不回来）`, 409, { reason: "not_verified" });
    const unsigned = cs.filter((c) => !c.acknowledged_at).map((c) => c.share_no);
    if (unsigned.length) throw new DomainError("conflict", `第 ${unsigned.join("、")} 份还没有由保管人签收：不能删除本机的份额`, 409, { reason: "not_acknowledged" });
    const where = String(p.os_backup_where ?? "").trim().slice(0, 200);
    if (p.os_backup !== "none" && p.os_backup !== "found") throw validation("请先自查操作系统的备份与同步盘（时间机器、文件历史、网盘同步目录）里有没有这台电脑的数据，再填“未发现”或“已发现”", { reason: "os_backup_required" });
    if (p.os_backup === "found" && !where) throw validation("请写明在哪里发现的", { reason: "os_backup_where_required" });

    const dir = sharesDirOf(this.d.keysDir);
    rmSync(dir, { recursive: true, force: true });
    if (existsSync(dir)) throw new DomainError("conflict", "本机的份额目录没有删掉：请关掉占用它的程序后再试一次", 409, { reason: "local_delete_failed" });
    const at = this.iso();
    const lines: ReceiptLine[] = [{ key: "local", where: "本机目录（keys/recovery-shares）", status: "已删除", note: `${SHARE_TOTAL} 份`, at }];
    this.d.db.tx(() => {
      this.d.db.run(`UPDATE escrow_distribution SET deleted_at = ? WHERE tenant_id = ?`, [at, this.d.tenantId]);
      this.d.audit("recovery.escrow_local_deleted", this.d.tenantId, { holders: cs.map((c) => ({ share_no: c.share_no, holder: c.holder })) });
    });
    const bk = this.d.backup.dir();
    if (!bk) lines.push({ key: "backup", where: "备份位置", status: "未发现", note: "这台电脑没有设置备份位置。以前设置过别的备份位置的，请自行检查并销毁", at });
    else {
      this.d.backup.markPrune();
      await this.d.backup.run().catch(() => undefined);
      const left = this.d.backup.pending();
      lines.push({ key: "backup", where: `备份位置（${bk}）`, status: left ? "待清" : "已删除", note: left ? "备份位置现在用不了：旧的备份里还有份额。下一次备份成功时自动清掉，到时回执会更新" : "只留这次新备份的一代，里面没有份额。网盘的版本历史、NAS 的快照里可能还有旧版本，由贵所决定销毁或另行保管", at });
    }
    const pk = this.d.packagesCreated();
    lines.push(
      pk.length
        ? { key: "old_packages", where: "旧版本（0.13 之前）生成的整机恢复包", status: "待清", note: `这台电脑生成过 ${pk.length} 次整机恢复包（最近 ${pk[0]!.slice(0, 10)}）。0.13 之前生成的里面带着份额：请重新生成一份，并销毁旧的`, at }
        : { key: "old_packages", where: "旧版本（0.13 之前）生成的整机恢复包", status: "未发现", note: "这台电脑没有生成过整机恢复包的记录", at },
    );
    lines.push({ key: "os_backup", where: "操作系统级备份与同步盘", status: p.os_backup === "found" ? "已发现" : "未发现", note: p.os_backup === "found" ? `${where}，由律所处置（操作人自查）` : "操作人自查", at });
    this.d.db.run(`UPDATE escrow_distribution SET receipt_json = ? WHERE tenant_id = ?`, [JSON.stringify(lines), this.d.tenantId]);
    return { ok: true, receipt: this.receipt() };
  }

  /** 回执：备份那一行的“待清”在之后的备份清掉旧代时自动变“已删除”。 */
  receipt(): Record<string, unknown> | null {
    const r = this.row();
    if (!r?.receipt_json) return null;
    const lines = JSON.parse(r.receipt_json) as ReceiptLine[];
    const b = lines.find((l) => l.key === "backup");
    if (b?.status === "待清" && !this.d.backup.pending() && this.d.backup.dir()) {
      Object.assign(b, { status: "已删除", note: "旧的备份已清掉，只留没有份额的一代。网盘的版本历史、NAS 的快照里可能还有旧版本，由贵所决定销毁或另行保管", at: this.d.backup.lastOkAt() ?? this.iso() });
      this.d.db.run(`UPDATE escrow_distribution SET receipt_json = ? WHERE tenant_id = ?`, [JSON.stringify(lines), this.d.tenantId]);
    }
    return {
      firm_name: this.d.firmName,
      at: r.deleted_at,
      lines,
      holders: this.custody().map((c) => ({ share_no: c.share_no, holder: c.holder, exported_at: c.exported_at, read_back: !!c.verified_at, acknowledged_at: c.acknowledged_at })),
      fingerprint: this.d.firm.recoveryPublicKeyPem ? escrowFingerprint(this.d.firm.recoveryPublicKeyPem) : null,
      scope: "本回执只覆盖这台电脑与所列备份位置。恢复开通电脑之后，请重新确认恢复份额的状态。",
    };
  }

  /** 中途取消：清掉内存里读入的份额。本机份额与已写出的介质都不动。 */
  cancel(): Record<string, unknown> {
    this.clear();
    const r = this.row();
    const cs = r && !r.deleted_at ? this.custody() : [];
    return { ok: true, local_shares: localShareFiles(this.d.keysDir).length, exported: cs.length, text: cs.length ? `已停下。本机的份额还在，可以接着做；已写出的 ${cs.length} 份 U 盘请收好——重新来过的话请销毁它们。` : "已停下，什么都没有改。" };
  }

  // ─── 接回原托管公钥（恢复开通电脑之后） ───

  /**
   * 两条路：读入任意 3 份份额重组出公钥（不需要别的核对）；或粘贴同事电脑上显示的托管公钥、并写明按指纹核对过。
   * 已有公钥时：3 份重组出来的就是它，也算一次“份额还在持有人手里”的确认。
   */
  adopt(p: { path?: unknown; text?: unknown; public_key_pem?: unknown; fingerprint?: unknown }): Record<string, unknown> {
    this.d.requireHolder();
    const { db, tenantId, firm, keysDir } = this.d;
    if (localShareFiles(keysDir).length > 0) {
      if (this.usable()) throw new DomainError("conflict", "这台电脑上还有没分发的份额：请先做分发", 409, { reason: "local_shares_present" });
      rmSync(sharesDirOf(keysDir), { recursive: true, force: true });
      this.d.audit("recovery.escrow_stale_local_discarded", tenantId);
    }
    let pem: string;
    let how: string;
    if (typeof p.public_key_pem === "string" && p.public_key_pem) {
      if (firm.recoveryPublicKeyPem) throw new DomainError("conflict", "这台电脑已经有托管公钥：只能用 3 份份额确认，或重新分发", 409, { reason: "key_present" });
      try {
        const k = createPublicKey(p.public_key_pem);
        if (k.asymmetricKeyType !== "x25519") throw new Error("type");
        pem = k.export({ format: "pem", type: "spki" }).toString();
      } catch {
        throw validation("粘贴的不是托管公钥：请在同事电脑的“恢复托管”里整段复制", { reason: "public_key_invalid" });
      }
      const typed = String(p.fingerprint ?? "").replace(/[\s-]/g, "").toUpperCase();
      if (typed !== escrowFingerprint(pem).replace(/ /g, "")) throw validation("指纹对不上：请让同事念出他电脑上显示的 16 位指纹，再输入一次（公钥可能被换过）", { reason: "fingerprint_mismatch" });
      how = "colleague";
    } else {
      const { x, privateKeyPem } = this.hold(this.read(p));
      if (this.held.size < SHARE_THRESHOLD) return { ok: true, done: false, share_no: x, read: this.held.size, need: SHARE_THRESHOLD - this.held.size };
      this.clear();
      if (!privateKeyPem) throw validation("这几份份额合不出托管钥匙", { reason: "combine_failed" });
      pem = pubOf(privateKeyPem);
      if (firm.recoveryPublicKeyPem && firm.recoveryPublicKeyPem.trim() !== pem.trim()) throw new DomainError("conflict", "这几份份额对应的不是现在使用的托管公钥（重新分发过，或拿的是旧份额）", 409, { reason: "other_key" });
      how = "shares";
    }
    const at = this.iso();
    const r = db.tx(() => {
      const fresh = !firm.recoveryPublicKeyPem;
      db.run(`UPDATE firm_identity SET recovery_public_key_pem = ? WHERE tenant_id = ?`, [pem, tenantId]);
      db.run(
        `INSERT INTO escrow_distribution (tenant_id, private_hash, recovery_pub_sha256, total, threshold, started_at, verified_at, deleted_at) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(tenant_id) DO UPDATE SET recovery_pub_sha256 = excluded.recovery_pub_sha256, verified_at = excluded.verified_at, deleted_at = excluded.deleted_at`,
        [tenantId, "", sha(pem), SHARE_TOTAL, SHARE_THRESHOLD, at, how === "shares" ? at : null, at],
      );
      const w = fresh ? this.d.rewrap(pem) : { done: 0, skipped: 0 };
      this.d.audit("recovery.escrow_key_adopted", tenantId, { how, fingerprint: escrowFingerprint(pem), ...w });
      return w;
    });
    firm.recoveryPublicKeyPem = pem;
    return { ok: true, done: true, fingerprint: escrowFingerprint(pem), rewrapped: r };
  }

  // ─── 使用托管（恢复事项密钥） ───

  /** 读入一份（恢复使用）：只在内存，凑够 3 份才返回托管私钥。 */
  collect(p: { path?: unknown; text?: unknown }): { x: number; have: number[]; ready: boolean } {
    const { x } = this.hold(this.read(p));
    return { x, have: [...this.held.keys()].sort(), ready: this.held.size >= SHARE_THRESHOLD };
  }
  /** 取出已读入份额重组的托管私钥并立即清零；份数不够或合不出来抛错。 */
  takePrivateKey(): { privateKeyPem: string; shares: number[]; privateHash: string } {
    const shares = [...this.held.keys()].sort();
    if (shares.length < SHARE_THRESHOLD) throw validation(`恢复要 ${SHARE_THRESHOLD} 份份额，现在只有 ${shares.length} 份`, { reason: "shares_insufficient", have: shares.length });
    const privateKeyPem = this.reconstruct(shares[shares.length - 1]!);
    this.clear();
    if (!privateKeyPem) throw validation("这几份份额合不出托管钥匙", { reason: "combine_failed" });
    return { privateKeyPem, shares, privateHash: recoveryPrivateHash(privateKeyPem) };
  }
  /** 每次使用都记：本机审计、使用记录，并通知风控与任命人（连不上先记下、联网补送）。 */
  recordUse(o: { matterId: string; deviceId: string; userId: string; shares: number[]; reason: string; privateHash?: string }): { use_id: string; holders: string[] } {
    const use_id = `esu_${randomBytes(16).toString("hex")}`;
    const at = this.iso();
    // 重新分发过之后，旧份额照样打得开换钥之前的事项：按读入的是哪一次分发的份额找保管人，不能写成现在这一批人
    const now = this.row()?.private_hash ?? "";
    const old = o.privateHash !== undefined && o.privateHash !== now && now !== "";
    const cs = this.custody();
    const olds = old ? this.d.db.all<{ share_no: string; holder: string }>(`SELECT share_no, holder FROM escrow_share_custody_old WHERE tenant_id = ? AND private_hash = ? ORDER BY exported_at`, [this.d.tenantId, o.privateHash!]) : [];
    const nameOf = (n: number): string => {
      if (!old) return cs.find((c) => Number(c.share_no) === n)?.holder ?? `第 ${n} 份的保管人`;
      const hs = [...new Set(olds.filter((c) => Number(c.share_no) === n).map((c) => c.holder))];
      return hs.length > 0 ? `${hs.join("或")}（以前那次分发）` : `以前那次分发的第 ${n} 份的保管人`;
    };
    const holders = o.shares.map(nameOf);
    this.d.db.run(`INSERT INTO escrow_uses (use_id, tenant_id, matter_id, device_id, used_by, holders_json, reason, at) VALUES (?,?,?,?,?,?,?,?)`, [use_id, this.d.tenantId, o.matterId, o.deviceId, o.userId, JSON.stringify({ shares: o.shares, holders }), o.reason, at]);
    this.d.audit("recovery.escrow_used", o.matterId, { use_id, shares: o.shares, holders });
    this.d.notifyUse(use_id, { use_id, matter_id: o.matterId, at, shares: o.shares.map(String), reason: o.reason });
    return { use_id, holders };
  }
}

/** 分发没做完时新建团队事项的拒绝。 */
export const escrowNotSettled = (here = true): DomainError =>
  new DomainError(FaultCode.escrowNotReady, `还不能建团队事项：本所的恢复份额还没有分发给保管人。${here ? "请先用“恢复份额工具”把 5 份分发出去（约 20 分钟，至少两人在场）" : "请找本所管理员，在开通律所的那台电脑上分发"}；个人事项不受影响`, 409, { reason: "escrow_not_distributed" });

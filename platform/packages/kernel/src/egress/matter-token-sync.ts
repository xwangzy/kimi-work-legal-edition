/**
 * 团队事项的令牌钥匙、令牌表与当事人词典随事项段同步（第 74 批，V48，D-326；A8 §1.8、§4“A”）。
 *
 * 修前（11-28 两机实测）：每台电脑对同一事项各生成一把令牌钥匙且不同步——同事电脑上甲的 AI 成果预览与下载都是〔…·XXXX〕代号，
 * 乙在同一事项发起的任务对同一个人用另一套代号；词典不同步，甲补录的证人别名在乙那一单里按原文发给了模型。
 *
 * 规则（全部在事项段里，按事项密钥加密——中继只见密文；个人事项不出段，零字节出本机）：
 * - 团队事项只认一把令牌钥匙：成员链起点作者那台电脑的钥匙。起点作者电脑对“租户 + 事项 + 钥匙指纹 + 来源电脑”做设备签名，
 *   钥匙行放在“总是附带的行”里（同事先拿到钥匙再拿成果），任何成员电脑原样转发；收到的电脑核验证书链与签名、且来源电脑 = 起点作者才采用。
 * - 本机此前自己生成的钥匙（拿到团队那一把之前）降为“本机历史钥匙”：它下面的代号行移进 matter_token_history，只用于核验与还原本机旧代号；不同步。
 * - 令牌行只增：导入时每条按团队钥匙重算 HMAC（tokenizer.verifies），对不上拒收并记告警（matter_token_rejects + 审计）；
 *   同一代号对应另一个原文时登记冲突代号（不还原，零错名不变）；同一原文的另一种合法代号形态（10 位冲突形态）进 matter_token_history 只供还原。
 * - 当事人词典别名取并集；“停用 / 排除的别名”只在本人电脑生效、不随同步（宁可多令牌化）；机构与自然人分歧按自然人（失败即收紧）。
 * - 移出成员不轮换令牌钥匙（代号要稳定）：被移出者手里的旧钥匙只能对他自己猜的原文算出代号，新内容（按新纪元加密的段）他解不开。
 * - 令牌钥匙不进云端：只在加密的事项段里、成员电脑之间流动。
 */
import { createHash } from "node:crypto";
import { canonicalJson, signSyncWith, verifyBytes, type DeviceCertificate } from "@zr-legal/keys";
import { isGenericAlias, MatterTokenizer, type TokenEntry } from "@zr-legal/tokenizer";
import type { KernelDb } from "../db.ts";
import type { KernelKeyContext } from "../devices.ts";
import { certInDirectory } from "../device-directory.ts";
import { deviceTombstoned, verifyCertSignature } from "../ledger-signer.ts";
import { newMatterTokenKey } from "./gate-host.ts";

export const TOKEN_KEY_TABLE = "matter_token_keys";
export const TOKEN_ROW_TABLE = "matter_tokens";
export const PARTY_TABLE = "matter_parties";
/** 随事项段同步的三张表（中继介质的“总是附带的行”含前后两张）。 */
export const TOKEN_ALWAYS_TABLES: ReadonlySet<string> = new Set([TOKEN_KEY_TABLE, PARTY_TABLE]);

export interface TokenSyncDeps {
  db: KernelDb;
  keyctx: KernelKeyContext;
  tenantId: string;
}

interface KeyRow {
  matter_id: string;
  tenant_id: string;
  key_b64: string;
  origin_device: string | null;
  origin_sig: string | null;
  origin_cert: string | null;
}

interface TokenRow {
  seq: number;
  token: string;
  category: string;
  value: string;
  normalized: string;
  source: string;
  created_at: string;
}

const MAX_PARTY_ALIASES = 50;

/** 令牌钥匙指纹（域分隔；只用来标明“这一行是哪把钥匙下的”，不能反推钥匙）。 */
export function tokenKeyFp(key: Uint8Array): string {
  return createHash("sha256").update("kwl-matter-token-key-fp/1").update(key).digest("hex").slice(0, 32);
}

function keyPayload(tenantId: string, matterId: string, fp: string, origin: string): Uint8Array {
  return new TextEncoder().encode(canonicalJson({ v: "kwl-matter-token-key/1", tenant: tenantId, matter_id: matterId, fp, origin_device: origin }));
}

/** 成员链起点作者电脑（团队那一把令牌钥匙的来源）。没有链（个人事项、尚未锚定）返回 null。 */
export function tokenKeyAuthor(db: KernelDb, matterId: string): string | null {
  const r = db.get<{ payload: string }>(
    `SELECT e.payload FROM member_chain c JOIN member_events e ON e.event_id = c.root_id WHERE c.matter_id = ? AND c.root_id IS NOT NULL`,
    [matterId],
  );
  if (!r) return null;
  try {
    const p = JSON.parse(r.payload) as { author_device?: unknown };
    return typeof p.author_device === "string" && p.author_device ? p.author_device : null;
  } catch {
    return null;
  }
}

function keyRow(db: KernelDb, matterId: string): KeyRow | undefined {
  return db.get<KeyRow>(`SELECT matter_id, tenant_id, key_b64, origin_device, origin_sig, origin_cert FROM matter_token_keys WHERE matter_id = ?`, [matterId]);
}

/** 钥匙行的来源签名核验：证书由律所根签发、设备编号对得上、签名覆盖“租户 + 事项 + 指纹 + 来源电脑”。返回证书或 null。 */
function verifyKeyOrigin(deps: TokenSyncDeps, row: Pick<KeyRow, "matter_id" | "key_b64" | "origin_device" | "origin_sig" | "origin_cert">): DeviceCertificate | null {
  if (!row.origin_device || typeof row.origin_sig !== "string" || typeof row.origin_cert !== "string") return null;
  let cert: DeviceCertificate | null = null;
  try {
    cert = JSON.parse(row.origin_cert) as DeviceCertificate;
  } catch {
    return null;
  }
  if (!cert || cert.deviceId !== row.origin_device || !verifyCertSignature(cert, deps.keyctx.firm.rootPublicKeyPem) || !certInDirectory(deps.db, deps.tenantId, cert)) return null;
  const key = Buffer.from(String(row.key_b64), "base64");
  if (key.length < 16) return null;
  return verifyBytes(cert.signPublicKeyPem, keyPayload(deps.tenantId, row.matter_id, tokenKeyFp(key), row.origin_device), row.origin_sig) ? cert : null;
}

/** 本机的令牌钥匙是不是这个团队事项的那一把（来源 = 起点作者、来源签名可验）。是则返回钥匙行。 */
export function canonicalTokenKey(deps: TokenSyncDeps, matterId: string): KeyRow | null {
  const author = tokenKeyAuthor(deps.db, matterId);
  if (!author) return null;
  const row = keyRow(deps.db, matterId);
  if (!row || row.origin_device !== author) return null;
  return verifyKeyOrigin(deps, row) ? row : null;
}

/** 签过的钥匙在本进程里核过的记号（导出每个周期都要判断一次，免得每次验签）。 */
const verifiedKeys = new WeakMap<KernelDb, Set<string>>();

/**
 * 导出前：本机是成员链起点作者时，确保本机有令牌钥匙（没有就生成——同事第一次收到事项时就带着钥匙，不会先各自生成一把）
 * 并以本机设备签名（已签且仍对得上的不重签：设备签名不一定是确定性的，重签会让“总是附带的行”每段都变）。
 * 返回本机钥匙是不是团队那一把。
 */
export function prepareTokenKey(deps: TokenSyncDeps, matterId: string): boolean {
  const { db, keyctx } = deps;
  const self = keyctx.device.deviceId;
  const author = tokenKeyAuthor(db, matterId);
  if (!author) return false;
  let row = keyRow(db, matterId);
  if (author !== self) {
    if (!row || row.origin_device !== author) return false;
    return memoVerified(deps, row);
  }
  if (!row) {
    const tenant = db.get<{ tenant_id: string }>(`SELECT tenant_id FROM matters WHERE matter_id = ?`, [matterId]);
    if (!tenant) return false;
    db.run(`INSERT OR IGNORE INTO matter_token_keys (matter_id, tenant_id, key_b64) VALUES (?,?,?)`, [matterId, tenant.tenant_id, newMatterTokenKey().toString("base64")]);
    row = keyRow(db, matterId)!;
  }
  if (row.origin_device === self && memoVerified(deps, row)) return true;
  // 本机是起点作者：本机这把（不论原先记的来源）即团队那一把，以本机签名
  const fp = tokenKeyFp(Buffer.from(row.key_b64, "base64"));
  const sig = signSyncWith(keyctx.device.signer, keyPayload(deps.tenantId, matterId, fp, self));
  db.run(`UPDATE matter_token_keys SET origin_device = ?, origin_sig = ?, origin_cert = ? WHERE matter_id = ?`, [self, sig, JSON.stringify(keyctx.device.cert), matterId]);
  return true;
}

function memoVerified(deps: TokenSyncDeps, row: KeyRow): boolean {
  let seen = verifiedKeys.get(deps.db);
  if (!seen) verifiedKeys.set(deps.db, (seen = new Set()));
  const memo = createHash("sha256").update(canonicalJson([row.matter_id, row.key_b64, row.origin_device, row.origin_sig, row.origin_cert])).digest("hex");
  if (seen.has(memo)) return true;
  if (!verifyKeyOrigin(deps, row)) return false;
  seen.add(memo);
  return true;
}

export interface TokenExportRows {
  /** 总是附带的行：令牌钥匙（只在是团队那一把时）与当事人词典（不含本人停用的写法）。 */
  always: { t: string; pk: string; row: Record<string, unknown> }[];
  /** 令牌行（团队钥匙下、本机行序号在水位之后、不是经同步收下的）。 */
  tokens: { t: string; pk: string; row: Record<string, unknown> }[];
  /** 本次带出的令牌行的最大行序号（写段成功后记为水位）。 */
  maxSeq: number;
}

/** 导出这个团队事项的令牌相关行（调用方保证是团队事项；个人事项不调用）。 */
export function tokenExportRows(deps: TokenSyncDeps, matterId: string, medium: "folder" | "relay"): TokenExportRows {
  const { db } = deps;
  const out: TokenExportRows = { always: [], tokens: [], maxSeq: 0 };
  const canonical = prepareTokenKey(deps, matterId);
  if (canonical) {
    const k = keyRow(db, matterId)!;
    out.always.push({ t: TOKEN_KEY_TABLE, pk: matterId, row: { matter_id: matterId, tenant_id: k.tenant_id, key_b64: k.key_b64, origin_device: k.origin_device, origin_sig: k.origin_sig, origin_cert: k.origin_cert } });
  }
  for (const p of db.all<{ name: string; kind: string; aliases: string; learned_aliases: string; role: string | null; added_by: string; created_at: string }>(
    `SELECT name, kind, aliases, learned_aliases, role, added_by, created_at FROM matter_parties WHERE matter_id = ? ORDER BY name`,
    [matterId],
  )) {
    // 停用 / 排除的写法只在本人电脑生效（不导出）；别名排序，摘要稳定
    out.always.push({
      t: PARTY_TABLE,
      pk: `${matterId}|${p.name}`,
      row: { matter_id: matterId, name: p.name, kind: p.kind, aliases: JSON.stringify(safeList(p.aliases).sort()), learned_aliases: JSON.stringify(safeList(p.learned_aliases).sort()), role: p.role, added_by: p.added_by, created_at: p.created_at },
    });
  }
  if (!canonical) return out;
  const since = db.get<{ last_seq: number }>(`SELECT last_seq FROM matter_token_sync_state WHERE matter_id = ? AND medium = ?`, [matterId, medium])?.last_seq ?? 0;
  for (const r of db.all<TokenRow>(`SELECT seq, token, category, value, normalized, source, created_at FROM matter_tokens WHERE matter_id = ? AND seq > ? ORDER BY seq`, [matterId, since])) {
    out.maxSeq = Math.max(out.maxSeq, r.seq);
    const pk = `${matterId}|${r.token}`;
    // 经同步收下的行不再发出（来源电脑已发给全体成员；中继介质另有同一规则）
    if (db.get(`SELECT 1 AS x FROM relay_imported WHERE t = ? AND pk = ?`, [TOKEN_ROW_TABLE, pk])) continue;
    out.tokens.push({ t: TOKEN_ROW_TABLE, pk, row: { matter_id: matterId, token: r.token, category: r.category, value: r.value, normalized: r.normalized, source: r.source, created_at: r.created_at } });
  }
  return out;
}

/** 写段成功后记令牌行导出水位。 */
export function markTokensExported(db: KernelDb, matterId: string, medium: "folder" | "relay", maxSeq: number): void {
  if (maxSeq <= 0) return;
  db.run(
    `INSERT INTO matter_token_sync_state (matter_id, medium, last_seq, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(matter_id, medium) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq), updated_at = excluded.updated_at`,
    [matterId, medium, maxSeq, new Date().toISOString()],
  );
}

/** 重发（本机用落选纪元发出过内容、中继被重置）：令牌行全部重发一次（合并幂等）。 */
export function resetTokenExport(db: KernelDb, matterId: string): void {
  db.run(`DELETE FROM matter_token_sync_state WHERE matter_id = ?`, [matterId]);
}

export interface TokenImportOutcome {
  /** 实际落库的行（调用方记 relay_imported）。 */
  applied: { t: string; pk: string }[];
  keyAdopted: boolean;
  /** 本机原来的钥匙降为历史钥匙。 */
  demoted: boolean;
  tokensAdded: number;
  rejected: number;
  conflicts: number;
  partiesChanged: number;
}

/**
 * 摄取一段里的令牌相关行（在 syncImport 的事务里、成员链处理之后调用：起点作者此时已确定）。
 * segDevice / segOwner：签发这一段的设备、其成员按本机投影是不是在册负责人（被吊销的来源电脑签的钥匙只在转发者是负责人时收）。
 */
export function importTokenRows(
  deps: TokenSyncDeps,
  matterId: string,
  rows: readonly { t: string; pk: string; row: Record<string, unknown> }[],
  ctx: { segDevice: string; segOwner: boolean; warnings: string[] },
): TokenImportOutcome {
  const { db } = deps;
  const res: TokenImportOutcome = { applied: [], keyAdopted: false, demoted: false, tokensAdded: 0, rejected: 0, conflicts: 0, partiesChanged: 0 };
  const keyRows = rows.filter((r) => r.t === TOKEN_KEY_TABLE);
  const tokenRows = rows.filter((r) => r.t === TOKEN_ROW_TABLE);
  const partyRows = rows.filter((r) => r.t === PARTY_TABLE);
  const author = tokenKeyAuthor(db, matterId);

  // ── 1. 钥匙 ──
  for (const r of keyRows) {
    const k = r.row as unknown as KeyRow;
    if (k.matter_id !== matterId || typeof k.key_b64 !== "string") continue;
    // 不是起点作者那一把：不采用（正常情况下也不会被导出）
    if (!author || k.origin_device !== author) continue;
    const incoming = Buffer.from(k.key_b64, "base64");
    if (incoming.length < 16 || !verifyKeyOrigin(deps, k)) {
      ctx.warnings.push(`token_key_rejected:${matterId}（来自设备 ${ctx.segDevice}：令牌钥匙的来源签名核验不通过，未采用）`);
      noteReject(db, matterId, "(key)", ctx.segDevice, "key_signature");
      res.rejected += 1;
      continue;
    }
    // 来源电脑已被吊销：只在转发者是本机认得的负责人时收（与成员行同一口径，第五轮复核 S11A-42）
    if ((deviceTombstoned(db, author) || db.get(`SELECT 1 AS x FROM devices WHERE device_id = ? AND status = 'revoked'`, [author])) && !ctx.segOwner && ctx.segDevice !== author) continue;
    const local = keyRow(db, matterId);
    if (!local) {
      db.run(`INSERT INTO matter_token_keys (matter_id, tenant_id, key_b64, origin_device, origin_sig, origin_cert) VALUES (?,?,?,?,?,?)`, [
        matterId,
        deps.tenantId,
        k.key_b64,
        k.origin_device,
        k.origin_sig,
        k.origin_cert,
      ]);
      res.keyAdopted = true;
      continue;
    }
    if (local.key_b64 === k.key_b64) {
      // 同一把钥匙：本机记的不是起点作者签的那一份（例如起点作者换了签名、或本机原先记作自己生成的）→ 换成收到的这一份
      if (!(local.origin_device === author && verifyKeyOrigin(deps, local))) {
        db.run(`UPDATE matter_token_keys SET origin_device = ?, origin_sig = ?, origin_cert = ? WHERE matter_id = ?`, [k.origin_device, k.origin_sig, k.origin_cert, matterId]);
        res.keyAdopted = true;
      }
      continue;
    }
    // 本机已有的是团队那一把、却收到起点作者签的另一把：异常（不换，记告警）
    if ((local.origin_device === author && verifyKeyOrigin(deps, local)) || author === deps.keyctx.device.deviceId) {
      ctx.warnings.push(`token_key_mismatch:${matterId}（来自设备 ${ctx.segDevice}：本机已有这个事项的团队令牌钥匙，收到另一把，未采用）`);
      noteReject(db, matterId, "(key)", ctx.segDevice, "key_mismatch");
      res.rejected += 1;
      continue;
    }
    // 本机原来的钥匙（团队化之前、或拿到团队那一把之前本机生成的）降为本机历史钥匙
    demoteLocalKey(db, matterId, local);
    db.run(`UPDATE matter_token_keys SET key_b64 = ?, origin_device = ?, origin_sig = ?, origin_cert = ? WHERE matter_id = ?`, [k.key_b64, k.origin_device, k.origin_sig, k.origin_cert, matterId]);
    res.keyAdopted = true;
    res.demoted = true;
  }

  // ── 2. 令牌行（只按团队钥匙核） ──
  if (tokenRows.length > 0) {
    const canonical = canonicalTokenKey(deps, matterId);
    if (!canonical) {
      // 没有团队钥匙可核：一律不收（不还原胜过还原错）
      ctx.warnings.push(`token_rows_unverifiable:${matterId}（来自设备 ${ctx.segDevice}：本机还没有这个事项的团队令牌钥匙，${tokenRows.length} 条代号行未收）`);
      res.rejected += tokenRows.length;
    } else {
      const key = Buffer.from(canonical.key_b64, "base64");
      const fp = tokenKeyFp(key);
      const tz = new MatterTokenizer({ matterKey: key });
      try {
        for (const r of tokenRows) {
          const e = r.row as unknown as TokenRow & { matter_id?: string };
          if (e.matter_id !== matterId || typeof e.token !== "string" || typeof e.value !== "string" || typeof e.category !== "string" || typeof e.normalized !== "string") {
            res.rejected += 1;
            continue;
          }
          if (!tz.verifies(e)) {
            res.rejected += 1;
            noteReject(db, matterId, e.token.slice(0, 40), ctx.segDevice, "hmac_mismatch");
            ctx.warnings.push(`token_row_rejected:${matterId}（来自设备 ${ctx.segDevice}：代号 ${e.token.slice(0, 40)} 按事项令牌钥匙重算对不上，拒收）`);
            continue;
          }
          const out = placeTokenRow(db, matterId, fp, e);
          if (out === "added") {
            res.tokensAdded += 1;
            res.applied.push({ t: TOKEN_ROW_TABLE, pk: `${matterId}|${e.token}` });
          } else if (out === "alt") {
            res.applied.push({ t: TOKEN_ROW_TABLE, pk: `${matterId}|${e.token}` });
          } else if (out === "conflict") {
            res.conflicts += 1;
            ctx.warnings.push(`token_conflict:${matterId}（代号 ${e.token.slice(0, 40)} 在本机另有所指：登记为冲突代号，不还原）`);
          }
        }
      } finally {
        tz.dispose();
      }
    }
  }

  // ── 3. 当事人词典（别名取并集；本人停用的写法不动） ──
  for (const r of partyRows) {
    if (mergeParty(db, matterId, r.row)) res.partiesChanged += 1;
  }
  return res;
}

/** 把本机现用钥匙降为历史钥匙：钥匙进历史表，它下面的代号行原样移进历史代号表（只供还原）。 */
function demoteLocalKey(db: KernelDb, matterId: string, local: KeyRow): void {
  const fp = tokenKeyFp(Buffer.from(local.key_b64, "base64"));
  db.run(`INSERT OR IGNORE INTO matter_token_history_keys (matter_id, key_fp, key_b64, origin_device) VALUES (?,?,?,?)`, [matterId, fp, local.key_b64, local.origin_device]);
  db.run(
    `INSERT OR IGNORE INTO matter_token_history (matter_id, key_fp, token, category, value, normalized, source, created_at)
     SELECT matter_id, ?, token, category, value, normalized, source, created_at FROM matter_tokens WHERE matter_id = ?`,
    [fp, matterId],
  );
  db.run(`DELETE FROM matter_tokens WHERE matter_id = ?`, [matterId]);
  // 本机写过的代号行要按新钥匙重发（旧水位作废）
  db.run(`DELETE FROM matter_token_sync_state WHERE matter_id = ?`, [matterId]);
}

/**
 * 一条核过的团队钥匙代号行落到哪里：
 * - 同一代号已在（任一表）且是同一原文 → same；指向另一个原文 → 登记冲突（不还原）；
 * - 同一原文在团队表里已有另一种代号（6 位 / 10 位两种形态）→ 进历史代号表（只供还原）；
 * - 否则进团队令牌表。
 */
function placeTokenRow(db: KernelDb, matterId: string, fp: string, e: TokenRow): "added" | "alt" | "same" | "conflict" {
  const same = (x: { category: string; normalized: string } | undefined) => !!x && x.category === e.category && x.normalized === e.normalized;
  const hit = db.get<{ category: string; normalized: string }>(`SELECT category, normalized FROM matter_tokens WHERE matter_id = ? AND token = ?`, [matterId, e.token]);
  const hist = db.all<{ category: string; normalized: string }>(`SELECT category, normalized FROM matter_token_history WHERE matter_id = ? AND token = ?`, [matterId, e.token]);
  if ((hit && !same(hit)) || hist.some((h) => !same(h))) {
    db.run(`INSERT OR IGNORE INTO matter_token_conflicts (matter_id, token) VALUES (?,?)`, [matterId, e.token]);
    return "conflict";
  }
  if (hit) return "same";
  const created = typeof e.created_at === "string" && /^\d{4}-\d{2}-\d{2}T/.test(e.created_at) ? e.created_at : new Date().toISOString();
  const byValue = db.get<{ token: string }>(`SELECT token FROM matter_tokens WHERE matter_id = ? AND category = ? AND normalized = ?`, [matterId, e.category, e.normalized]);
  if (byValue) {
    db.run(`INSERT OR IGNORE INTO matter_token_history (matter_id, key_fp, token, category, value, normalized, source, created_at) VALUES (?,?,?,?,?,?,?,?)`, [
      matterId,
      fp,
      e.token,
      e.category,
      e.value,
      e.normalized,
      String(e.source ?? "sync"),
      created,
    ]);
    return "alt";
  }
  db.run(`INSERT INTO matter_tokens (matter_id, token, category, value, normalized, source, created_at) VALUES (?,?,?,?,?,?,?)`, [
    matterId,
    e.token,
    e.category,
    e.value,
    e.normalized,
    String(e.source ?? "sync"),
    created,
  ]);
  return "added";
}

function validAlias(a: unknown): a is string {
  return typeof a === "string" && a.trim().length >= 2 && a.trim().length <= 64 && !isGenericAlias(a.trim());
}

/** 词典行合并：没有就新建（不带对方停用的写法）；有就别名取并集、类别分歧按自然人；本人停用的写法保留不动。返回是否有变化。 */
function mergeParty(db: KernelDb, matterId: string, raw: Record<string, unknown>): boolean {
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (raw.matter_id !== matterId || name.length < 2 || name.length > 64) return false;
  if (raw.kind !== "person" && raw.kind !== "org") return false;
  const inAliases = safeList(String(raw.aliases ?? "[]")).filter(validAlias).map((a) => a.trim());
  const inLearned = safeList(String(raw.learned_aliases ?? "[]")).filter(validAlias).map((a) => a.trim());
  const role = typeof raw.role === "string" ? raw.role.slice(0, 64) : null;
  const local = db.get<{ kind: string; aliases: string; learned_aliases: string; role: string | null }>(`SELECT kind, aliases, learned_aliases, role FROM matter_parties WHERE matter_id = ? AND name = ?`, [matterId, name]);
  if (!local) {
    const aliases = [...new Set(inAliases)].slice(0, MAX_PARTY_ALIASES);
    const learned = [...new Set(inLearned)].filter((a) => !aliases.includes(a)).slice(0, MAX_PARTY_ALIASES);
    const created = typeof raw.created_at === "string" && /^\d{4}-\d{2}-\d{2}T/.test(raw.created_at) ? raw.created_at : new Date().toISOString();
    db.run(`INSERT INTO matter_parties (matter_id, name, kind, aliases, learned_aliases, excluded_aliases, role, added_by, created_at) VALUES (?,?,?,?,?,'[]',?,?,?)`, [
      matterId,
      name,
      raw.kind,
      JSON.stringify(aliases),
      JSON.stringify(learned),
      role,
      typeof raw.added_by === "string" ? raw.added_by.slice(0, 120) : "sync",
      created,
    ]);
    return true;
  }
  const aliases = [...new Set([...safeList(local.aliases), ...inAliases])].slice(0, MAX_PARTY_ALIASES);
  const learned = [...new Set([...safeList(local.learned_aliases), ...inLearned])].filter((a) => !aliases.includes(a)).slice(0, MAX_PARTY_ALIASES);
  const kind = local.kind === "person" || raw.kind === "person" ? "person" : "org";
  const nextRole = local.role ?? role;
  const changed = kind !== local.kind || nextRole !== local.role || JSON.stringify(aliases) !== JSON.stringify(safeList(local.aliases)) || JSON.stringify(learned) !== JSON.stringify(safeList(local.learned_aliases));
  if (!changed) return false;
  db.run(`UPDATE matter_parties SET kind = ?, aliases = ?, learned_aliases = ?, role = ? WHERE matter_id = ? AND name = ?`, [kind, JSON.stringify(aliases), JSON.stringify(learned), nextRole, matterId, name]);
  return true;
}

function noteReject(db: KernelDb, matterId: string, token: string, fromDevice: string, reason: string): void {
  const at = new Date().toISOString();
  db.run(
    `INSERT INTO matter_token_rejects (matter_id, token, from_device, reason, first_at, last_at, hits) VALUES (?,?,?,?,?,?,1)
     ON CONFLICT(matter_id, token, from_device) DO UPDATE SET reason = excluded.reason, last_at = excluded.last_at, hits = hits + 1`,
    [matterId, token, fromDevice, reason, at, at],
  );
}

/**
 * 还原用的代号表：团队（现用）令牌表 + 历史代号表（本机历史钥匙下的旧代号、同一原文的另一种形态），去掉登记的冲突代号；
 * 同一代号在两处指向不同原文的也去掉（零错名：宁可不还原）。令牌化只用现用令牌表（MatterTokenStore.table）。
 */
export function restoreEntries(db: KernelDb, matterId: string, current: readonly TokenEntry[], blocked: ReadonlySet<string>): TokenEntry[] {
  const hist = db.all<TokenEntry>(`SELECT token, category, value, normalized, source FROM matter_token_history WHERE matter_id = ?`, [matterId]);
  if (hist.length === 0) return blocked.size === 0 ? [...current] : current.filter((e) => !blocked.has(e.token));
  const byToken = new Map<string, TokenEntry>();
  const bad = new Set(blocked);
  for (const e of [...current, ...hist]) {
    const had = byToken.get(e.token);
    if (had && (had.category !== e.category || had.normalized !== e.normalized)) bad.add(e.token);
    else if (!had) byToken.set(e.token, e);
  }
  return [...byToken.values()].filter((e) => !bad.has(e.token));
}

/** 本机历史钥匙（只用于核验本机旧代号）。 */
export function historyKeys(db: KernelDb, matterId: string): { fp: string; key: Buffer }[] {
  return db.all<{ key_fp: string; key_b64: string }>(`SELECT key_fp, key_b64 FROM matter_token_history_keys WHERE matter_id = ?`, [matterId]).map((r) => ({ fp: r.key_fp, key: Buffer.from(r.key_b64, "base64") }));
}

function safeList(s: string): string[] {
  try {
    const v = JSON.parse(s) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

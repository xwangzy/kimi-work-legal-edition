/**
 * 共享中继通道（第 11 批，v9.2 §5.1 S11 事项共享密文中继；与通知通道 notify-relay.ts 同一做法）。
 *
 * 内核不直接联网：团队事项的同步段与密文块由内核切成块后经 IPC 交给闸门，闸门发往**随客户端构建固定**的中继服务地址
 * （release.json 的 relay_base，钉住集同规则）。只有八种请求，请求都由闸门按固定形状重新拼出：
 *   ① 查缺 `POST /v1/relay/matters/<事项>/have`（只有块摘要）；
 *   ② 上传块 `PUT /v1/relay/matters/<事项>/chunks/<cid>`（≤ 4 MiB，**闸门按实际字节重算摘要**，与 cid 不符即不发）；
 *   ③ 登记段 `POST /v1/relay/matters/<事项>/segments`（段编号、段摘要与大小、块摘要、纪元、读者设备编号）；
 *   ④ 取新段 `GET /v1/relay/changes/<游标>[/wait]`；⑤ 取某事项历史 `GET /v1/relay/matters/<事项>/segments/<游标>`；
 *   ⑥ 取块 `GET /v1/relay/matters/<事项>/chunks/<cid>`（**闸门按收到的字节重算摘要**，与 cid 不符即判失败——云端不能换内容）；
 *   ⑦ 控制成员移交 `POST /v1/relay/matters/<事项>/control`（第 12 批；只有接收者的成员编号与重置代数、实例编号）；
 *   ⑧ 删除中软上的副本 `DELETE /v1/relay/matters/<事项>`（第 74 批，D-320；负责人删除事项、本机已擦除之后才发）。D-330 起请求体只有
 *     `{statement}`——负责人设备签名的删除声明（一条成员链 deleted 事件：租户、随机事项编号、链头摘要、逻辑时钟、作者设备、时刻、空的事件体，
 *     加作者设备证书与签名；≤ 4 KiB）。闸门逐字段核对形状（多一个字段、事件体不空、事项编号对不上一律不发），按固定字段**重新拼出**再发——不含标题与内容。
 *   ⑨ 接手控制 `POST /v1/relay/matters/<事项>/control/claim`（第 74 批 D-315：控制成员已离开团队时由在册负责人接手；只有重置代数与实例编号）。
 *   ⑩ 交成员链 `POST /v1/relay/matters/<事项>/chain`（V55；成员事件行：成员编号、角色、设备编号、公钥与摘要——逐行核形状，字符串只许编号一类的字符，
 *     不含事项名、姓名与内容）。
 * 凭据是控制面签发的**只限中继**的短期凭据（受众 relay），由内核随请求交来，闸门核对形态与载荷里的受众后附上；
 * 不跟随跳转；响应有上限；闸门不解析、不记录块内容。
 */
import { createHash } from "node:crypto";
import { canonicalJson } from "@zr-legal/keys";
import { transportFailureReason, type TransportCheck } from "./tls-policy.ts";

export type ShareRelayRequest =
  | { step: "have"; credential: string; matter_id: string; cids: string[] }
  | { step: "put_chunk"; credential: string; matter_id: string; cid: string; body_b64: string }
  | {
      step: "commit";
      /** 本机知道的该事项重置代数（第四轮复核：中继据此拒收重置前的登记，非负责人不会在重置后抢先成为控制成员）。 */
      gen: number;
      /** 本机知道的中继实例编号（24 位十六进制；还不知道时为空串；第六轮复核 S11B-50）。 */
      instance: string;
      credential: string;
      matter_id: string;
      segment_id: string;
      sha256: string;
      size: number;
      chunks: string[];
      blob_chunks: string[];
      epoch: number;
      readers: string[];
    }
  | { step: "changes"; credential: string; since: number; wait: boolean }
  | { step: "history"; credential: string; matter_id: string; since: number }
  | { step: "get_chunk"; credential: string; matter_id: string; cid: string }
  | { step: "control"; credential: string; matter_id: string; to: string; gen: number; instance: string }
  /** 第 74 批（D-320；D-330）：负责人删除事项时删掉中软上的副本（只有当前控制成员可以；中继写墓碑、7 天后删块、压缩登记）；带删除声明。 */
  | { step: "delete"; credential: string; matter_id: string; statement: string }
  /** 第 74 批（D-315）：接手控制（控制成员已离开团队时）。 */
  | { step: "control_claim"; credential: string; matter_id: string; gen: number; instance: string }
  /** V55：交成员链（团队事项写入、删除按链上的在册成员核对）。 */
  | { step: "chain"; credential: string; matter_id: string; rows: RelayChainRow[] }
  /** V55：我在读的事项里，哪些该换新密钥了（读者里有已停用的电脑、或写过内容的人已离开团队）。 */
  | { step: "rekey_needed"; credential: string };
export interface RelayChainRow {
  event_id: string;
  payload: string;
  sig: string;
  author_cert: string;
}
/** 取块时 body_b64 是块字节（已核对摘要）；其余请求 body 是响应 JSON 文本。 */
export type ShareRelayResult = { ok: true; status: number; body: string; body_b64?: string } | { ok: false; reason: string };

export const RELAY_CHUNK_MAX_BYTES = 4 * 1024 * 1024;
const RELAY_MAX_JSON_RESPONSE = 2 * 1024 * 1024;
const CREDENTIAL_RE = /^zst1\.[A-Za-z0-9_-]{20,2000}\.[A-Za-z0-9_-]{40,200}$/;
const MATTER_ID_RE = /^mat_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SEGMENT_ID_RE = /^seg_[A-Za-z0-9_-]{1,200}_[0-9a-z]{1,13}_[0-9a-f]{8}$/;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const CID_RE = /^[0-9a-f]{64}$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** 凭据载荷里须写明受众 relay（闸门不验签，只防内核误把通用席位令牌交来）。 */
function relayAudience(cred: string): boolean {
  try {
    const payload = JSON.parse(Buffer.from(cred.split(".")[1] ?? "", "base64url").toString("utf8")) as { aud?: unknown };
    return Array.isArray(payload.aud) && payload.aud.includes("relay");
  } catch {
    return false;
  }
}

const keysAre = (x: Record<string, unknown>, keys: string) => Object.keys(x).sort().join(",") === keys;

/** 删除声明的上限（与中继、内核一致）。 */
export const RELAY_STATEMENT_MAX = 4096;
const HEX64_RE = /^[0-9a-f]{64}$/;
const PEM_RE = /^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]{40,1000}-----END PUBLIC KEY-----\r?\n?$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const SIG_RE = /^[A-Za-z0-9+/_-]{16,400}={0,2}$/;
const CERT_REQUIRED = ["certId", "deviceId", "encPublicKeyPem", "expiresAt", "issuedAt", "memberId", "role", "signPublicKeyPem", "signature"];
const CERT_OPTIONAL = ["issuer", "signAlg"];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * 第 74 批（D-330）：删除声明的形状核对与重拼（纯函数）：一条成员链 deleted 事件 + 作者证书 + 签名，逐字段核对，按固定字段重新拼出；不合格为 null。
 * 闸门不验签（律所根公钥在内核里；同事电脑收到后再核验），只保证发出去的就是这几样、不夹带别的。
 */
export function deleteStatementShape(statement: unknown, matterId: string): string | null {
  if (typeof statement !== "string" || statement.length === 0 || Buffer.byteLength(statement, "utf8") > RELAY_STATEMENT_MAX) return null;
  let x: unknown;
  try {
    x = JSON.parse(statement);
  } catch {
    return null;
  }
  if (!isObj(x) || !keysAre(x, "cert,p,sig")) return null;
  const { p, cert, sig } = x;
  if (!isObj(p) || !keysAre(p, "at,author_device,body,kind,lamport,matter_id,prev,tenant,v")) return null;
  if (p.v !== "kwl-member-event/1" || p.kind !== "deleted" || p.matter_id !== matterId) return null;
  if (typeof p.tenant !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(p.tenant)) return null;
  if (!Array.isArray(p.prev) || p.prev.length > 64 || p.prev.some((h) => typeof h !== "string" || !HEX64_RE.test(h))) return null;
  if (typeof p.lamport !== "number" || !Number.isSafeInteger(p.lamport) || p.lamport < 1) return null;
  if (typeof p.author_device !== "string" || !DEVICE_ID_RE.test(p.author_device) || typeof p.at !== "string" || !ISO_RE.test(p.at)) return null;
  if (!isObj(p.body) || Object.keys(p.body).length !== 0) return null;
  if (typeof sig !== "string" || !SIG_RE.test(sig)) return null;
  const certOut = certShape(cert);
  if (!certOut || certOut.deviceId !== p.author_device) return null;
  return JSON.stringify({
    p: { v: p.v, tenant: p.tenant, matter_id: p.matter_id, kind: p.kind, prev: [...(p.prev as string[])], lamport: p.lamport, author_device: p.author_device, at: p.at, body: {} },
    sig,
    cert: certOut,
  });
}

/** 设备证书的形状核对与重拼（删除声明、成员事件共用）。 */
function certShape(cert: unknown): Record<string, string> | null {
  if (!isObj(cert)) return null;
  const ck = Object.keys(cert);
  if (!CERT_REQUIRED.every((k) => ck.includes(k)) || !ck.every((k) => CERT_REQUIRED.includes(k) || CERT_OPTIONAL.includes(k))) return null;
  for (const k of ck) if (typeof cert[k] !== "string") return null;
  const c = cert as Record<string, string>;
  if (!DEVICE_ID_RE.test(c.deviceId!) || !DEVICE_ID_RE.test(c.memberId!) || !/^[A-Za-z0-9_.:-]{1,200}$/.test(c.certId!) || !/^[a-z_]{1,40}$/.test(c.role!)) return null;
  if (!PEM_RE.test(c.signPublicKeyPem!) || !PEM_RE.test(c.encPublicKeyPem!) || !ISO_RE.test(c.issuedAt!) || !ISO_RE.test(c.expiresAt!) || !SIG_RE.test(c.signature!)) return null;
  if (c.signAlg !== undefined && !/^[a-z0-9-]{1,40}$/.test(c.signAlg)) return null;
  if (c.issuer !== undefined && c.issuer !== "account_ca") return null;
  const certOut: Record<string, string> = {};
  for (const k of [...CERT_REQUIRED, ...CERT_OPTIONAL]) if (c[k] !== undefined) certOut[k] = c[k]!;
  return certOut;
}

export const RELAY_CHAIN_ROWS_MAX = 500;
export const RELAY_CHAIN_BYTES_MAX = 2 * 1024 * 1024;
const CHAIN_KINDS = ["genesis", "anchor", "member", "rekey", "wrap", "mark", "control"];
const CHAIN_BODY_KEYS = new Set(["creator", "members", "user", "role", "removed", "key", "legacy", "epoch", "fp", "excluded", "wraps", "reason", "device", "to"]);
/** 事件体里只许出现约定的字段名、编号一类的字符串（原因是内核写的英文代码加编号）、数字与真假值；中文与其他文字一律不发。 */
function chainBodyOk(v: unknown, depth = 0): boolean {
  if (v === null || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isSafeInteger(v);
  if (typeof v === "string") return /^[\x20-\x7e（）吊销候选]{0,300}$/.test(v); // 旧版恢复轮换的原因里有“（吊销候选 …）”
  if (depth > 5 || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.length <= 4096 && v.every((x) => chainBodyOk(x, depth + 1));
  return Object.entries(v as Record<string, unknown>).every(([k, x]) => (CHAIN_BODY_KEYS.has(k) || (depth >= 1 && DEVICE_ID_RE.test(k) && typeof x === "string" && HEX64_RE.test(x))) && chainBodyOk(x, depth + 1));
}
/** 一行成员事件的形状核对（不验签：中继与同事电脑各自核验）；合格返回按固定字段重拼的一行。 */
export function chainRowShape(row: unknown, matterId: string): RelayChainRow | null {
  if (!isObj(row) || !keysAre(row, "author_cert,event_id,payload,sig")) return null;
  const { event_id, payload, sig, author_cert } = row;
  if (typeof event_id !== "string" || !HEX64_RE.test(event_id) || typeof sig !== "string" || !SIG_RE.test(sig)) return null;
  if (typeof payload !== "string" || payload.length > 256 * 1024 || typeof author_cert !== "string" || author_cert.length > 16 * 1024) return null;
  let p: unknown;
  let c: unknown;
  try {
    p = JSON.parse(payload);
    c = JSON.parse(author_cert);
  } catch {
    return null;
  }
  if (!isObj(p) || !keysAre(p, "at,author_device,body,kind,lamport,matter_id,prev,tenant,v") || p.v !== "kwl-member-event/1" || p.matter_id !== matterId || !CHAIN_KINDS.includes(String(p.kind))) return null;
  if (typeof p.tenant !== "string" || !DEVICE_ID_RE.test(p.tenant) || typeof p.author_device !== "string" || !DEVICE_ID_RE.test(p.author_device) || typeof p.at !== "string" || !ISO_RE.test(p.at)) return null;
  if (!Array.isArray(p.prev) || p.prev.length > 64 || p.prev.some((h) => typeof h !== "string" || !HEX64_RE.test(h)) || typeof p.lamport !== "number" || !Number.isSafeInteger(p.lamport)) return null;
  if (!isObj(p.body) || !chainBodyOk(p.body)) return null;
  const cert = certShape(c);
  if (!cert || cert.deviceId !== p.author_device) return null;
  // 载荷必须就是规范写法：发出去的与核过的是同一串字，夹带不了别的
  if (canonicalJson(p) !== payload) return null;
  return { event_id, payload, sig, author_cert: canonicalJson(cert) === author_cert ? author_cert : JSON.stringify(cert) };
}
const cidList = (v: unknown, min: number, max: number) => Array.isArray(v) && v.length >= min && v.length <= max && v.every((c) => typeof c === "string" && CID_RE.test(c));
const cursorOk = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** 请求形状检查（纯函数）：返回 null = 合格。 */
export function shareRelayAllowed(r: unknown): string | null {
  const x = r as Record<string, unknown> | null;
  if (!x || typeof x !== "object") return "relay_request_invalid";
  if (typeof x.credential !== "string" || !CREDENTIAL_RE.test(x.credential)) return "relay_credential_invalid";
  if (!relayAudience(x.credential)) return "relay_credential_audience";
  const midOk = typeof x.matter_id === "string" && MATTER_ID_RE.test(x.matter_id);
  switch (x.step) {
    case "have":
      if (!keysAre(x, "cids,credential,matter_id,step")) return "relay_request_invalid";
      if (!midOk) return "relay_matter_invalid";
      return cidList(x.cids, 1, 512) ? null : "relay_cid_invalid";
    case "put_chunk": {
      if (!keysAre(x, "body_b64,cid,credential,matter_id,step")) return "relay_request_invalid";
      if (!midOk) return "relay_matter_invalid";
      if (typeof x.cid !== "string" || !CID_RE.test(x.cid)) return "relay_cid_invalid";
      if (typeof x.body_b64 !== "string" || x.body_b64.length === 0 || x.body_b64.length > Math.ceil(RELAY_CHUNK_MAX_BYTES / 3) * 4 || !B64_RE.test(x.body_b64)) return "relay_chunk_invalid";
      return null;
    }
    case "commit": {
      if (!keysAre(x, "blob_chunks,chunks,credential,epoch,gen,instance,matter_id,readers,segment_id,sha256,size,step")) return "relay_request_invalid";
      if (typeof x.gen !== "number" || !Number.isSafeInteger(x.gen) || x.gen < 0) return "relay_request_invalid";
      if (typeof x.instance !== "string" || !/^([0-9a-f]{24})?$/.test(x.instance)) return "relay_request_invalid";
      if (!midOk) return "relay_matter_invalid";
      if (typeof x.segment_id !== "string" || !SEGMENT_ID_RE.test(x.segment_id)) return "relay_segment_invalid";
      if (typeof x.sha256 !== "string" || !CID_RE.test(x.sha256)) return "relay_segment_invalid";
      if (typeof x.size !== "number" || !Number.isSafeInteger(x.size) || x.size < 1) return "relay_segment_invalid";
      if (!cidList(x.chunks, 1, 64) || !cidList(x.blob_chunks, 0, 16384)) return "relay_cid_invalid";
      if (typeof x.epoch !== "number" || !Number.isSafeInteger(x.epoch) || x.epoch < 1) return "relay_epoch_invalid";
      const rd = x.readers;
      if (!Array.isArray(rd) || rd.length < 1 || rd.length > 1000 || rd.some((d) => typeof d !== "string" || !DEVICE_ID_RE.test(d)) || new Set(rd).size !== rd.length) return "relay_readers_invalid";
      return null;
    }
    case "control":
      if (!keysAre(x, "credential,gen,instance,matter_id,step,to")) return "relay_request_invalid";
      if (!midOk) return "relay_matter_invalid";
      if (typeof x.gen !== "number" || !Number.isSafeInteger(x.gen) || x.gen < 0) return "relay_request_invalid";
      if (typeof x.instance !== "string" || !/^([0-9a-f]{24})?$/.test(x.instance)) return "relay_request_invalid";
      return typeof x.to === "string" && DEVICE_ID_RE.test(x.to) ? null : "relay_member_invalid";
    case "delete":
      if (!keysAre(x, "credential,matter_id,statement,step")) return "relay_request_invalid";
      if (!midOk) return "relay_matter_invalid";
      return deleteStatementShape(x.statement, x.matter_id as string) ? null : "relay_statement_invalid";
    case "chain": {
      if (!keysAre(x, "credential,matter_id,rows,step")) return "relay_request_invalid";
      if (!midOk) return "relay_matter_invalid";
      if (!Array.isArray(x.rows) || x.rows.length < 1 || x.rows.length > RELAY_CHAIN_ROWS_MAX) return "relay_chain_invalid";
      let n = 0;
      for (const r of x.rows) {
        const c = chainRowShape(r, x.matter_id as string);
        if (!c) return "relay_chain_invalid";
        n += c.payload.length + c.author_cert.length + 300;
      }
      return n <= RELAY_CHAIN_BYTES_MAX ? null : "relay_chain_too_large";
    }
    case "control_claim":
      if (!keysAre(x, "credential,gen,instance,matter_id,step")) return "relay_request_invalid";
      if (!midOk) return "relay_matter_invalid";
      if (typeof x.gen !== "number" || !Number.isSafeInteger(x.gen) || x.gen < 0) return "relay_request_invalid";
      return typeof x.instance === "string" && /^([0-9a-f]{24})?$/.test(x.instance) ? null : "relay_request_invalid";
    case "rekey_needed":
      return keysAre(x, "credential,step") ? null : "relay_request_invalid";
    case "changes":
      if (!keysAre(x, "credential,since,step,wait")) return "relay_request_invalid";
      return cursorOk(x.since) && typeof x.wait === "boolean" ? null : "relay_cursor_invalid";
    case "history":
      if (!keysAre(x, "credential,matter_id,since,step")) return "relay_request_invalid";
      if (!midOk) return "relay_matter_invalid";
      return cursorOk(x.since) ? null : "relay_cursor_invalid";
    case "get_chunk":
      if (!keysAre(x, "cid,credential,matter_id,step")) return "relay_request_invalid";
      if (!midOk) return "relay_matter_invalid";
      return typeof x.cid === "string" && CID_RE.test(x.cid) ? null : "relay_cid_invalid";
    default:
      return "relay_request_invalid";
  }
}

function connectFailed(e: unknown): boolean {
  const seen = new Set<unknown>();
  for (let c: unknown = e; c && typeof c === "object" && !seen.has(c); c = (c as { cause?: unknown }).cause) {
    seen.add(c);
    const code = (c as { code?: unknown }).code;
    if (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EHOSTUNREACH" || code === "ENETUNREACH") return true;
  }
  return false;
}

const sha256Hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

export async function relayShare(
  req: ShareRelayRequest,
  o: { baseUrl: string | null; fetchImpl?: typeof fetch; timeoutMs?: number; transport?: TransportCheck },
): Promise<ShareRelayResult> {
  if (!o.baseUrl) return { ok: false, reason: "relay_not_configured" };
  if (o.transport?.state === "invalid") return { ok: false, reason: `relay_${o.transport.reason ?? "upstream_tls_required"}` };
  const bad = shareRelayAllowed(req);
  if (bad) return { ok: false, reason: bad };
  const base = o.baseUrl.replace(/\/+$/, "");
  const auth = { authorization: `Bearer ${req.credential}` };
  const json = { ...auth, "content-type": "application/json" };
  let path: string;
  let init: RequestInit;
  let limit = RELAY_MAX_JSON_RESPONSE;
  // 请求由闸门按固定字段重新拼出（内核交来的对象里任何其他内容都不会被发出）
  switch (req.step) {
    case "have":
      path = `/v1/relay/matters/${req.matter_id}/have`;
      init = { method: "POST", headers: json, body: JSON.stringify({ cids: [...req.cids] }) };
      break;
    case "put_chunk": {
      const bytes = Buffer.from(req.body_b64, "base64");
      if (bytes.length === 0 || bytes.length > RELAY_CHUNK_MAX_BYTES) return { ok: false, reason: "relay_chunk_invalid" };
      // 摘要由闸门按实际字节重算：与内核声明的块名不符即不发
      if (sha256Hex(bytes) !== req.cid) return { ok: false, reason: "relay_chunk_digest_mismatch" };
      path = `/v1/relay/matters/${req.matter_id}/chunks/${req.cid}`;
      init = { method: "PUT", headers: { ...auth, "content-type": "application/octet-stream" }, body: bytes };
      break;
    }
    case "commit":
      path = `/v1/relay/matters/${req.matter_id}/segments`;
      init = {
        method: "POST",
        headers: json,
        body: JSON.stringify({
          segment_id: req.segment_id,
          sha256: req.sha256,
          size: req.size,
          chunks: [...req.chunks],
          blob_chunks: [...req.blob_chunks],
          epoch: req.epoch,
          readers: [...req.readers],
          gen: req.gen,
          instance: req.instance,
        }),
      };
      break;
    case "control":
      path = `/v1/relay/matters/${req.matter_id}/control`;
      init = { method: "POST", headers: json, body: JSON.stringify({ to: req.to, gen: req.gen, instance: req.instance }) };
      break;
    case "delete":
      path = `/v1/relay/matters/${req.matter_id}`;
      // 删除声明按固定字段重新拼出（shareRelayAllowed 已核对过形状）
      init = { method: "DELETE", headers: json, body: JSON.stringify({ statement: deleteStatementShape(req.statement, req.matter_id)! }) };
      break;
    case "chain":
      path = `/v1/relay/matters/${req.matter_id}/chain`;
      init = { method: "POST", headers: json, body: JSON.stringify({ rows: req.rows.map((r) => chainRowShape(r, req.matter_id)!) }) };
      break;
    case "control_claim":
      path = `/v1/relay/matters/${req.matter_id}/control/claim`;
      init = { method: "POST", headers: json, body: JSON.stringify({ gen: req.gen, instance: req.instance }) };
      break;
    case "rekey_needed":
      path = "/v1/relay/rekey-needed";
      init = { method: "GET", headers: auth };
      break;
    case "changes":
      path = `/v1/relay/changes/${req.since}${req.wait ? "/wait" : ""}`;
      init = { method: "GET", headers: auth };
      break;
    case "history":
      path = `/v1/relay/matters/${req.matter_id}/segments/${req.since}`;
      init = { method: "GET", headers: auth };
      break;
    default:
      path = `/v1/relay/matters/${req.matter_id}/chunks/${req.cid}`;
      init = { method: "GET", headers: auth };
      limit = RELAY_CHUNK_MAX_BYTES;
  }
  try {
    if (new URL(`${base}${path}`).pathname !== `${new URL(base).pathname.replace(/\/+$/, "")}${path}`) return { ok: false, reason: "relay_path_not_allowed" };
  } catch {
    return { ok: false, reason: "relay_path_not_allowed" };
  }
  const ac = new AbortController();
  // 长轮询最多 25 秒；块上下行按 4 MiB 留足时间
  const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? (req.step === "changes" && req.wait ? 45_000 : 120_000));
  try {
    const r = await (o.fetchImpl ?? globalThis.fetch)(`${base}${path}`, { ...init, redirect: "error", signal: ac.signal });
    const reader = r.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: "relay_response_too_large" };
        }
        chunks.push(value);
      }
    }
    const body = Buffer.concat(chunks);
    if (req.step === "get_chunk" && r.status === 200) {
      // 闸门按收到的字节重算摘要：云端换了内容即判失败（内核另按段签名与密文认证再核一次）
      if (sha256Hex(body) !== req.cid) return { ok: false, reason: "relay_chunk_digest_mismatch" };
      return { ok: true, status: 200, body: "", body_b64: body.toString("base64") };
    }
    return { ok: true, status: r.status, body: body.toString("utf8") };
  } catch (e) {
    if (ac.signal.aborted) return { ok: false, reason: "relay_timeout" };
    const t = transportFailureReason(e, false);
    if (t.startsWith("tls_")) return { ok: false, reason: `relay_${t}` };
    return { ok: false, reason: connectFailed(e) ? "relay_connect_failed" : "relay_unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

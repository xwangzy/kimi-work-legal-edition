/**
 * 出站用途（V55 S1）：封闭清单、用途标签的签名与核验、第二跳主机表。清单只有这一处，闸门、网关、检索服务与用例都从这里取。
 *
 * - 用途标签随模型请求发给网关：本机设备签名钥签「用途 + 租户 + 设备 + 请求编号 + 匿名事项 + 数据级别 + 正文摘要 + 时刻」。
 *   换用途、换正文、换事项或拿别人的标签来用，网关都核得出来。它证明“这台电脑声明这次出站是为了什么”，不证明正文真是这个用途——
 *   后者由本机闸门在造标签时把关。
 * - 第二跳：云端服务再往外发的主机，逐个登记允许哪些用途；表外的主机拒绝启动。
 */
import { createHash } from "node:crypto";
import { canonicalJson, signSyncWith, verifyBytes, type SyncSignerLike } from "@zr-legal/keys";

export const EGRESS_PURPOSES = {
  task: "任务",
  review: "复核",
  mapping: "映射",
  edit: "修改",
  learn: "学习",
  method: "方法",
  regression: "回归",
  search: "检索",
  sync: "同步",
  remind: "提醒",
  calendar: "日历",
  sms: "短信",
  stats: "统计",
  label_log: "标识日志",
  batch: "批量",
  office: "办公",
  qa: "问答",
  fetch: "抓取",
  prodb: "专业数据库",
  task_media: "任务（非文本）",
  support: "支持",
  control: "控制面",
} as const;
export type EgressPurpose = keyof typeof EGRESS_PURPOSES;
export const isEgressPurpose = (x: unknown): x is EgressPurpose => typeof x === "string" && Object.hasOwn(EGRESS_PURPOSES, x);

/** 不挂事项的用途：去向记录按账号归属（qa、office 的归属对象是会话与办公任务；方法试跑、要点回归重跑用虚构样例）。 */
export const PERSONAL_PURPOSES: readonly EgressPurpose[] = ["qa", "office", "regression"];
/** 许走模型网关的用途。其余（同步、短信、统计……）出现在模型请求里就是错的。 */
export const GATEWAY_PURPOSES: readonly EgressPurpose[] = ["task", "review", "mapping", "edit", "learn", "method", "regression", "batch", "qa", "task_media"];

export const PURPOSE_TAG_HEADER = "x-kwl-purpose-tag";
export const PURPOSE_TAG_MAX_SKEW_MS = 10 * 60_000;
const DOMAIN = "kwl-purpose-v1\n";

export interface PurposeTagFields {
  purpose: EgressPurpose;
  tid: string;
  deviceId: string;
  requestId: string;
  anonMatter?: string | null;
  dataLevel?: string | null;
  /** 发出的请求体（原样字节），或它的 sha256（闸门算好交给内核签）。 */
  body: string | Uint8Array | { sha256: string };
  now?: number;
}
interface TagPayload {
  p: string;
  t: string;
  d: string;
  r: string;
  a: string;
  l: string;
  b: string;
  ts: number;
}
const bodyHash = (b: string | Uint8Array) => createHash("sha256").update(typeof b === "string" ? Buffer.from(b, "utf8") : b).digest("hex");
const tagBytes = (x: TagPayload) => Buffer.from(DOMAIN + canonicalJson(x), "utf8");

/** 造用途标签（x-kwl-purpose-tag 的值）。signer 为本机设备签名者或私钥 PEM（用例与工具）。 */
export function signPurposeTag(f: PurposeTagFields, key: { signer: SyncSignerLike }): string {
  if (!isEgressPurpose(f.purpose)) throw new Error(`没有这个用途：${String(f.purpose)}`);
  const x: TagPayload = { p: f.purpose, t: f.tid, d: f.deviceId, r: f.requestId, a: f.anonMatter ?? "", l: f.dataLevel ?? "", b: typeof f.body === "object" && "sha256" in f.body ? f.body.sha256 : bodyHash(f.body), ts: f.now ?? Date.now() };
  const sig = signSyncWith(key.signer, tagBytes(x));
  return `v1.${Buffer.from(JSON.stringify(x), "utf8").toString("base64url")}.${sig}`;
}

export type PurposeVerdict = { ok: true; purpose: EgressPurpose } | { ok: false; code: "purpose_tag_invalid" | "purpose_not_allowed"; why: string };

/** 网关核验用途标签：清单内、许走这条路、签名对、逐项与请求相符、时刻在 10 分钟内。publicKeyPem = 控制面目录里这台设备的签名公钥。 */
export function verifyPurposeTag(
  tag: string,
  o: { tid: string; deviceId: string; requestId: string; anonMatter: string | null; dataLevel: string | null; body: string | Uint8Array; publicKeyPem: string | null; now: number; allowed?: readonly EgressPurpose[] },
): PurposeVerdict {
  const bad = (why: string): PurposeVerdict => ({ ok: false, code: "purpose_tag_invalid", why });
  const m = /^v1\.([A-Za-z0-9_-]{1,2000})\.([A-Za-z0-9_-]{1,400})$/.exec(tag);
  if (!m) return bad("malformed");
  let x: TagPayload;
  try {
    x = JSON.parse(Buffer.from(m[1]!, "base64url").toString("utf8")) as TagPayload;
  } catch {
    return bad("malformed");
  }
  if (!x || typeof x !== "object" || Object.keys(x).sort().join(",") !== "a,b,d,l,p,r,t,ts") return bad("malformed");
  if (!isEgressPurpose(x.p) || !(o.allowed ?? GATEWAY_PURPOSES).includes(x.p)) return { ok: false, code: "purpose_not_allowed", why: "purpose" };
  if (x.t !== o.tid || x.d !== o.deviceId) return bad("identity");
  if (x.r !== o.requestId) return bad("request_id");
  if (x.a !== (o.anonMatter ?? "") || x.l !== (o.dataLevel ?? "")) return bad("context");
  if (!Number.isFinite(x.ts) || Math.abs(o.now - x.ts) > PURPOSE_TAG_MAX_SKEW_MS) return bad("stale");
  if (x.b !== bodyHash(o.body)) return bad("body");
  if (!o.publicKeyPem) return bad("device_unknown");
  if (!verifyBytes(o.publicKeyPem, tagBytes(x), m[2]!)) return bad("signature");
  return { ok: true, purpose: x.p };
}

export type SecondHopService = "gateway" | "search" | "research" | "control-plane";
/**
 * 第二跳主机表：云端服务往外发的每个主机，登记是哪个服务、为了哪些用途。前缀点 = 该域及其子域。
 * 新增上游必须先在这里加一行（并改出站面说明），否则网关、检索服务、专业数据库与办公代理拒绝启动（cloud-serve.mjs）。
 */
export const SECOND_HOP_HOSTS: readonly { host: string; service: SecondHopService; purposes: readonly EgressPurpose[]; what: string }[] = [
  { host: "maas.jointpilot.com", service: "gateway", purposes: GATEWAY_PURPOSES, what: "中软模型服务" },
  { host: "api.moonshot.cn", service: "gateway", purposes: GATEWAY_PURPOSES, what: "月之暗面模型服务" },
  { host: "api.moonshot.cn", service: "search", purposes: ["search"], what: "联网检索" },
  { host: "api.moonshot.cn", service: "research", purposes: ["prodb", "office"], what: "专业数据库检索与通用办公" },
  { host: "api-v4.mysubmail.com", service: "control-plane", purposes: ["sms"], what: "短信验证码" },
];
/** 这个服务能不能往这个主机发（null = 表里没有，不许发）。 */
export function secondHopRow(service: SecondHopService, host: string): (typeof SECOND_HOP_HOSTS)[number] | null {
  const h = host.toLowerCase();
  return SECOND_HOP_HOSTS.find((r) => r.service === service && (r.host.startsWith(".") ? h === r.host.slice(1) || h.endsWith(r.host) : h === r.host)) ?? null;
}

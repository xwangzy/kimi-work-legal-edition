/**
 * 控制面通道（v9 第 04 篇 §5.1 表“控制面、更新、中继｜主进程、同步客户端｜目的地固定；只出元数据或密文｜中软云”；
 * §1.2 第 3 条“出站闸门是唯一出口”）。
 *
 * 内核不直接联网：席位、许可、目录、策略、连接器目录、租户盐与事项匿名摘要的请求经 IPC 交给闸门，由闸门发往**本机配置固定的**
 * 控制面地址。只有内核持有 IPC 通道（Agent 宿主与执行域都到不了这里）；路径、方法与请求头按白名单，请求体与响应大小有上限。
 * 闸门不解析、不记录请求与响应内容（内容是元数据与签名文档，核验在内核）。
 */
import { transportFailureReason, type TransportCheck } from "./tls-policy.ts";

export interface CpRelayRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

export type CpRelayResult = { ok: true; status: number; body: string } | { ok: false; reason: string };

const PATHS: readonly RegExp[] = [
  /^\/v1\/enroll$/,
  /^\/v1\/devices\/register$/,
  /^\/v1\/directory$/,
  /^\/v1\/license$/,
  /^\/v1\/tenant-salt$/,
  /^\/v1\/seat-token$/,
  /^\/v1\/policy$/,
  /^\/v1\/connectors$/,
  /^\/v1\/connectors\/[a-z][a-z0-9_-]{1,40}$/,
  /^\/v1\/drafts$/,
  /^\/v1\/drafts\/drf_[0-9a-f]{16}(?:\/signatures|\/publish)?$/,
  /^\/v1\/anon-matters\/[A-Za-z0-9_-]{16,64}$/,
  /^\/v1\/devices\/[A-Za-z0-9_-]{1,200}\/revoke$/,
  /^\/v1\/seats\/[A-Za-z0-9_-]{1,200}\/revoke$/,
  // 第 9 批：用量与上限（S3）、中软侧操作记录（S14，只许这一种查询串）
  /^\/v1\/quota$/,
  /^\/v1\/support-token$/,
  // 第 10 批：通知服务专用凭据（S9 期限提醒）
  /^\/v1\/notify-token$/,
  // 第 11 批：共享中继专用凭据（S11 团队事项密文同步）
  /^\/v1\/relay-token$/,
  /^\/v1\/quota\/cap$/,
  // 第 44 批：我方账号（注册、登录、退出、本人资料、改密、找回密码、吊销本人的登录、解绑本人的设备）
  // 第 62 批：注册与找回密码的短信验证码（sms/send：手机号与用途）；第 63 批：验证码登录（同 login）、绑定 / 更换手机号（phone）
  /^\/v1\/auth\/(?:register|login|logout|me|password|password-reset\/request|password-reset\/confirm|sms\/send|phone)$/,
  /^\/v1\/auth\/sessions\/ses_[A-Za-z0-9_-]{16}\/revoke$/,
  /^\/v1\/auth\/devices\/[A-Za-z0-9_-]{1,128}\/unbind$/,
  // 第 70 批（V44）：给本人账号的电脑起名字（PUT，账号会话；请求体只有律师自填的名字）
  /^\/v1\/auth\/devices\/[A-Za-z0-9_-]{1,128}\/name$/,
  // 第 71 批（V45，D-298）：让本人账号的一台电脑退出登录（POST，空请求体；可逆，不吊销设备）
  /^\/v1\/auth\/devices\/[A-Za-z0-9_-]{1,128}\/signout$/,
  // V55 恢复第 8 项（云端待做）：个人工作室新电脑登录的二次确认（开关；放行或拒绝一台，请求体只有一个布尔值）
  /^\/v1\/auth\/new-device-confirm(?:\/[A-Za-z0-9_-]{1,128})?$/,
  /^\/v1\/audit\?after=\d{1,15}&limit=\d{1,3}$/,
  // 第 13 批：开通与成员入组（开通码兑换、入组申请与取回、管理员发邀请与批准；记录编号固定 16 位）
  /^\/v1\/activation\/redeem$/,
  /^\/v1\/join-requests$/,
  /^\/v1\/join-requests\/jr_[A-Za-z0-9_-]{16}\/(?:fetch|approve|reject|withdraw)$/,
  // 第 72 批（U-2，D-304）：账号签发钥登记的团队成员电脑申请“接收团队共享事项”（设备签名 + 账号会话；请求体为空，申请只引用本机现有的设备编号与公钥）
  /^\/v1\/join-requests\/upgrade$/,
  /^\/v1\/invitations$/,
  /^\/v1\/invitations\/act_[A-Za-z0-9_-]{16}\/revoke$/,
  // 第 62 批：版本与注册策略（无鉴权、无请求体；注册页按其中的能力字段决定显示手机号与邀请码）
  /^\/v1\/meta$/,
  // 第 66 批：可用模型目录（设备签名 + 账号会话，同 /v1/quota；控制面签名信封 kwl-model-catalog，只含展示字段，不含上游型号与密钥）
  /^\/v1\/models$/,
  // 第 66 批（V40，D-292）：个人账号新电脑自动登记（账号会话 + 新设备公钥与持有证明；应答是控制面签名信封 kwl-device-enroll）
  /^\/v1\/auth\/devices\/(?:enroll|recover)$/,
  // 第 68 批（V42，D-295）：新电脑登录后按这次会话重取 onboarding（电脑数已满、就地移除一台之后继续）
  /^\/v1\/auth\/onboarding$/,
  // 第 66 批（V40）：本人用量明细翻页（设备签名 + 账号会话，同 /v1/quota；只许这一种查询串：before 为 ISO 时刻、limit 1～3 位）
  /^\/v1\/quota\/usage\?(?:before=\d{4}-\d{2}-\d{2}T\d{2}(?:%3A|:)\d{2}(?:%3A|:)\d{2}(?:\.\d{1,3})?Z&)?limit=\d{1,3}$/,
  // 第 72 批（V46，D-305）：一个人多个工作空间（列表与切换：账号会话；请求体只有目标账号编号）、个人工作室就地升级为团队（团队名称）、
  // 凭团队邀请码加入 / 退出团队、团队邀请（被邀请人姓名与角色；码只在应答里一次）、团队成员管理（角色、席位、电脑上限、停用 / 启用 / 移出）、
  // 成员新电脑策略、账号级上手状态（只有两个时间戳）——都是账号与团队元数据，不含任何事项、材料与成果。编号格式与控制面同一口径（acc_ / tiv_ + 16 位）
  /^\/v1\/auth\/workspaces(?:\/switch)?$/,
  /^\/v1\/workspace\/upgrade$/,
  /^\/v1\/teams\/(?:join|leave)$/,
  /^\/v1\/team\/invites$/,
  /^\/v1\/team\/invites\/tiv_[A-Za-z0-9_-]{16}\/revoke$/,
  /^\/v1\/firm\/members$/,
  /^\/v1\/firm\/members\/acc_[A-Za-z0-9_-]{16}\/(?:remove|role|limits|disable|enable)$/,
  /^\/v1\/firm\/seats\/acc_[A-Za-z0-9_-]{16}\/(?:assign|release)$/,
  /^\/v1\/firm\/policy\/member-device$/,
  /^\/v1\/me\/onboarding$/,
  // 第 73 批（V47，D-308）：团队成员可读的同事名单（GET，账号会话 + 设备签名，无请求体；应答只有成员标识、姓名、角色与状态，不含邮箱、手机号、账号编号与设备）
  /^\/v1\/team\/roster$/,
  // 第 74 批（V48，D-316）：本人电脑上报交接计数（POST，账号会话 + 设备签名；请求体只有两个计数：唯一负责人的团队共享事项数、管同步的事项数——不含标题、编号与成员）
  /^\/v1\/me\/offboarding$/,
  // 第 75 批（V49，D-336 / D-341 用户 12-03 放行）：律师端使用统计（POST，设备签名，随控制面同步；请求体只有租户编号与至多 200 条事件——
  // 事件编号、类型、截到分钟的时刻与按类型白名单的枚举 / 小整数；不含事项、任务、成果编号与任何文字。口径见 residency.json 第 31 类）
  /^\/v1\/devices\/activity$/,
  // V55（G0④～⑧、G1a、G1c）：本所治理文件、通知、删除与解除保全的第二人确认、核对码比对结果、本人对新电脑的回答、成员移出的计数、
  // 操作记录每日链头、办公去向与标识日志、不使用 AI 的事项——只有编号、时刻、计数与枚举，不含事项名称、姓名与内容；路径与《V55 云端接口契约》一致
  /^\/v1\/firm-governance$/,
  /^\/v1\/notices$/,
  /^\/v1\/notices\/[A-Za-z0-9_-]{1,80}\/read$/,
  /^\/v1\/matter-confirmations$/,
  /^\/v1\/matter-confirmations\/mcf_[A-Za-z0-9_-]{8,40}\/(?:confirm|reject|withdraw)$/,
  /^\/v1\/join-requests\/jr_[A-Za-z0-9_-]{16}\/check$/,
  /^\/v1\/devices\/[A-Za-z0-9_-]{1,200}\/receipt$/,
  /^\/v1\/member-removals$/,
  // V55 恢复第 8 项：没进目录的电脑写的成员改动后来生效了；两台电脑收到的设备目录不一样（只有编号、时刻、版本与摘要）
  /^\/v1\/late-events$/,
  /^\/v1\/directory-conflicts$/,
  /^\/v1\/escrow-(?:uses|custody)$/,
  /^\/v1\/audit\/heads$/,
  /^\/v1\/firm-records\/(?:office|labels|device-counts)$/,
  // V55 恢复第 8 项：停用后删除本机团队事项密钥（取指令、回执）；系统失败的用量返还（只有请求编号与原因）；按事项关外部检索（匿名编号与一个开关）
  /^\/v1\/device\/key-wipe(?:\/done)?$/,
  /^\/v1\/usage\/refunds$/,
  /^\/v1\/anon-matters\/[A-Za-z0-9_-]{16,64}\/search-block$/,
  /^\/v1\/anon-matters\/[A-Za-z0-9_-]{16,64}\/ai-block$/,
];
const METHODS = new Set(["GET", "POST", "PUT", "DELETE"]);
// 第 44 批：x-kwl-session = 账号会话令牌（内核从封装文件读出、只附在控制面请求上）
const HEADERS = new Set(["x-kwl-tenant", "x-kwl-device", "x-kwl-ts", "x-kwl-nonce", "x-kwl-sig", "x-kwl-session"]);
export const CP_MAX_REQUEST_BYTES = 256 * 1024;
/** 响应上限（设备目录约 0.6 KB/台：8 MiB 约一万三千台；分页或增量下发在 G1——复核 S6-B23）。 */
export const CP_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** 请求是否在控制面通道的白名单内（纯函数，便于用例覆盖）。 */
export function cpRelayAllowed(req: CpRelayRequest): string | null {
  if (!METHODS.has(String(req.method).toUpperCase())) return "cp_method_not_allowed";
  if (typeof req.path !== "string" || req.path.length > 300 || req.path.includes("..") || !PATHS.some((re) => re.test(req.path))) return "cp_path_not_allowed";
  if (!req.headers || typeof req.headers !== "object") return "cp_headers_invalid";
  for (const [k, v] of Object.entries(req.headers)) {
    if (!HEADERS.has(k.toLowerCase()) || typeof v !== "string" || v.length > 512 || /[\r\n]/.test(v)) return "cp_header_not_allowed";
  }
  if (typeof req.body !== "string" || Buffer.byteLength(req.body) > CP_MAX_REQUEST_BYTES) return "cp_body_too_large";
  return null;
}

export async function relayControlPlane(
  req: CpRelayRequest,
  o: { baseUrl: string | null; fetchImpl?: typeof fetch; timeoutMs?: number; transport?: TransportCheck },
): Promise<CpRelayResult> {
  if (!o.baseUrl) return { ok: false, reason: "cp_not_configured" };
  // 传输（审计 S5）：控制面地址须 https（开发形态的回环除外），安装包形态须带内置钉住集
  if (o.transport?.state === "invalid") return { ok: false, reason: `cp_${o.transport.reason ?? "upstream_tls_required"}` };
  const bad = cpRelayAllowed(req);
  if (bad) return { ok: false, reason: bad };
  const base = o.baseUrl.replace(/\/+$/, "");
  // 以 URL 归一化之后的路径为准（复核 S6-B16：编码的点段会被解析成上一级目录）；查询串原样保留（白名单只许 /v1/audit 的一种）
  try {
    const u = new URL(`${base}${req.path}`);
    if (`${u.pathname}${u.search}` !== `${new URL(base).pathname.replace(/\/+$/, "")}${req.path}`) return { ok: false, reason: "cp_path_not_allowed" };
  } catch {
    return { ok: false, reason: "cp_path_not_allowed" };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? 15_000);
  try {
    const method = req.method.toUpperCase();
    const r = await (o.fetchImpl ?? globalThis.fetch)(`${base}${req.path}`, {
      method,
      headers: { ...req.headers, ...(method === "GET" ? {} : { "content-type": "application/json" }) },
      ...(method === "GET" ? {} : { body: req.body }),
      redirect: "error",
      signal: ac.signal,
    });
    const reader = r.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > CP_MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: "cp_response_too_large" };
        }
        chunks.push(value);
      }
    }
    return { ok: true, status: r.status, body: Buffer.concat(chunks).toString("utf8") };
  } catch (e) {
    if (ac.signal.aborted) return { ok: false, reason: "cp_timeout" };
    const r = transportFailureReason(e, false);
    return { ok: false, reason: r.startsWith("tls_") ? `cp_${r}` : "cp_unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

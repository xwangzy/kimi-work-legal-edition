/**
 * 统一云端控制台 · 业务词表与共用块（第 44 批起；第 46 批加统一账号、平台角色与权限、三分区路由）：
 * 状态与枚举的中文、告警列表、设备表与吊销、权限判断、路由跳转。
 * 字段名照《运营接口契约》（research/2026-11-14-V19…/03-运营接口契约.md）与第 46 批契约 §3（research/2026-11-19-V20…/00-架构决策与接口契约.md），不自创。
 */
import * as api from "./api.js";
import { badge, bjDay, btn, clear, confirmAction, dataTable, dayDiff, dot, fmt, glue, h, mono, rowMenu, segmented, sparkline, stateCell, toast, weekDots } from "./ui.js";

/** 全局上下文：app.js 登录后填入 */
export const ctx = {
  /** 当前平台人员的权限集合；null = 未知（控制面没给），交由控制面判定（403 显示无权限空状态） */
  perms: null,
  /** GET /v1/auth/me 的应答；kind = "member" | "staff" */
  me: null,
  kind: null,
  /** 本人标识（审计里标“我”）：人员 stf_… 或成员 acc_…，以及邮箱 */
  operatorId: "",
  operatorEmail: "",
  /** 律所列表缓存（下拉框用）：{tid, name}[] | null */
  tenants: null,
  openAccount: null,
  reload: () => {},
};
export const can = (perm) => !ctx.perms || ctx.perms.has(perm);
/** 任一权限即可（导航入口） */
export const canAny = (perms) => !perms?.length || perms.some(can);
export const PERM_LABEL = {
  "price.manage": "改价目",
  "tenant.read": "查看客户",
  "tenant.manage": "管理客户",
  "tenant.terminate": "终止客户",
  "tenant.purge": "清除客户数据",
  "quota.manage": "调整额度",
  "quota.cap": "设置客户上限",
  "plan.manage": "管理套餐",
  "account.read": "查看账号",
  "account.manage": "管理账号",
  "account.support": "账号客服",
  "device.revoke": "吊销设备",
  "activation.issue": "签发开通码",
  "usage.read": "查看用量",
  "billing.read": "查看账单",
  "route.read": "查看路由",
  "route.manage": "管理路由",
  "system.read": "查看系统",
  "staff.manage": "管理人员",
  "settings.manage": "管理设置",
  "registration.read": "查看注册管理",
  "registration.manage": "管理注册",
  "billing.manage": "管理合同与结算单",
  // 第 75 批：以下三项只在诊断包 / 中继服务的签名运营名册里用（控制台会话调不到），列出来是为了“系统管理员 = 全部权限”时有中文名
  "support.read": "看诊断包",
  "support.delete": "删诊断包",
  "relay.reset": "重置中继事项",
};
export const needs = (perm) => (can(perm) ? undefined : `你的角色没有“${PERM_LABEL[perm] ?? perm}”权限`);
/**
 * 平台角色（GET /v1/ops/roles 未就绪时的兜底，与控制面 rbac.ts 同表；第 62 批加注册管理两项、客户运营加改价目）。
 * 第 75 批（A2）：系统管理员 = 全部平台权限（all: true，取 PERM_LABEL 的全部键），不再手工列；页面显隐只按权限，不按角色名。
 */
const READS = ["tenant.read", "account.read", "usage.read", "billing.read", "route.read", "system.read", "registration.read"];
export const ALL_PERMS = Object.keys(PERM_LABEL).sort();
export const PLATFORM_ROLES = [
  { id: "sysadmin", label: "系统管理员", all: true, description: "平台运营管理的全部功能（含今后新增的管理功能）；敏感操作要复核并留审计；看不到律师的事项与文书", perms: ALL_PERMS },
  { id: "operator", label: "客户运营", description: "开通与管理客户、额度、套餐与价目、合同与结算单、注册邀请码、账号、电脑", perms: ["tenant.manage", "tenant.terminate", "quota.manage", "quota.cap", "plan.manage", "price.manage", "registration.manage", "account.manage", "account.support", "device.revoke", "tenant.read", "account.read", "usage.read", "billing.read", "route.read", "registration.read", "billing.manage"] },
  { id: "issuer", label: "开通专员", description: "签发开通码（与客户运营互斥）", perms: ["activation.issue", "tenant.read", "account.read"] },
  { id: "finance", label: "财务", description: "录合同、出结算单、登记开票与收款；看客户、用量与账单", perms: ["tenant.read", "usage.read", "billing.read", "billing.manage"] },
  { id: "support", label: "客服", description: "账号客服（解锁、重置码）、看注册记录与只读", perms: ["account.support", "tenant.read", "account.read", "usage.read", "registration.read"] },
  { id: "viewer", label: "只读", description: "看客户、用户、用量、计费、路由、系统与注册记录，不能改；不含人员与权限", perms: READS },
];
export const roleLabel = (id, roles = PLATFORM_ROLES) => roles.find((r) => r.id === id)?.label ?? id;
/** 三分区：#/me/…、#/firm/…、#/ops/…；旧页面里的 go("tenants/…") 等不带分区的路径一律归平台运营 */
export const SECTIONS = ["me", "firm", "ops"];
export const go = (path) => {
  const first = String(path).split(/[/?]/)[0];
  const next = `#/${SECTIONS.includes(first) ? path : `ops/${path}`}`;
  if (location.hash === next) ctx.reload();
  else location.hash = next;
};

export const ROLE = { admin: "管理员", partner: "合伙人", lawyer: "律师", assistant: "助理" };
export const isFirmManager = (role) => role === "admin" || role === "partner";
export const TENANT_STATUS = { active: ["正常", "ok"], pending: ["待开通", "info"], expired: ["已到期", "warn"], terminated: ["已终止", "neutral"] };
/** 第 71 批（V45，V-2）：危险色只给“正在影响使用”的情况；运营主动做的结果（已停用）用中性色 */
export const ACCOUNT_STATUS = { active: ["正常", "ok"], disabled: ["已停用", "neutral"], pending: ["待设置密码", "info"] };
export const CREATED_VIA = { self: "自助注册", founder_code: "开通码", invite_code: "邀请码", ops: "运营代建", team_invite: "团队邀请", team_exit: "离开团队后自动开的个人工作室" };
/**
 * 电脑的异常标记（第 71 批，B-6 / P-09）：运营侧与本所侧同一口径与说法——
 *   30 天未报到；低于最低版本（云端设置的 min_version）；未登录（账号闸开着且这台电脑没有有效登录：只是暂停，不是“仍有请求”，中性色）。
 */
/** 第 72 批评审（K5/K10/K13）：巡检标记改中性色——警示色只留给要人处理的行（待确认共享） */
export const FIRM_DEVICE_FLAG = { stale_30d: ["30 天没在线", "neutral"], old_client: ["低于最低版本", "neutral"], rejected_after_logout: ["未登录", "neutral"] };
export const DEVICE_FLAG = { stale: ["30 天没在线", "neutral"], outdated: ["低于最低版本", "neutral"], suspended: ["未登录", "neutral"] };
/** 没上报版本时不断言“低于最低版本”，写“版本未知”（客户端列已写“未上报版本”） */
export const flagBadge = (f, d) => ((f === "outdated" || f === "old_client") && (!(d?.client_version ?? d?.version) || (d?.client_version ?? d?.version) === "legacy") ? null : badge(...pick(f in FIRM_DEVICE_FLAG ? FIRM_DEVICE_FLAG : DEVICE_FLAG, f)));
/** 这台电脑有没有要显示的标记（没上报版本的“低于最低版本”不算，客户端列已写“未上报版本”） */
export const shownFlags = (d) => (d?.flags ?? []).filter((f) => f !== "suspended" && f !== "rejected_after_logout" && flagBadge(f, d) !== null);
/** 电脑状态（第 71 批）：登录中 / 已退出登录（资料还在那台电脑上，可再登录）/ 已移除（不能再用这个账号） */
export const DEVICE_STATE = { signed_in: ["登录中", "ok"], signed_out: ["已退出登录", "neutral"], pending: ["待批准登录", "warn"], revoked: ["已移除", "neutral"] };
/** 接口给了 state 用它；旧云端没有就按吊销时间与会话推断 */
export const deviceState = (d) => (d?.state && DEVICE_STATE[d.state] ? d.state : d?.pending ? "pending" : d?.revoked_at || d?.revoked ? "revoked" : d?.session === "active" || d?.session === true ? "signed_in" : "signed_out");
export const deviceStateCell = (d) => {
  const s = deviceState(d);
  const [t, tone] = DEVICE_STATE[s];
  return stateCell(s === "revoked" && d?.revoked_at ? `${t} ${fmt.date(d.revoked_at)}` : t, tone, s === "pending" ? "新电脑等团队管理员在其电脑上批准" : undefined);
};
/**
 * 待批准的新电脑（第 71 批第二轮，G2）：入组申请还没批，电脑表里补一行“新电脑 · 待批准 · 申请于…”。
 * j: {created_at, aid?, email?, member_name?, tid?, tenant_name?, join_id|id}
 */
export const pendingRow = (j, extra = {}) => ({ pending: true, state: "pending", device_id: null, name: null, join_id: j.join_id ?? j.id, created_at: j.created_at, aid: j.aid ?? null, email: j.email ?? null, member_name: j.member_name ?? null, tid: j.tid ?? null, tenant_name: j.tenant_name ?? null, ...extra });
/** 系统与版本的说法（第 71 批，评分区域 5）：不露 darwin / win32 / legacy 这类工程词；没上报版本的写“未上报版本” */
const PLATFORM = { win32: "Windows", windows: "Windows", darwin: "macOS", mac: "macOS", macos: "macOS", linux: "Linux" };
export const platformText = (p) => (p ? PLATFORM[String(p).toLowerCase()] ?? String(p) : "—");
export const versionText = (v) => (!v || v === "legacy" ? "未上报版本" : v);
/** 电脑的叫法：律师起的名字在前；没起名时派生“某某的 Mac / Windows 电脑”（第 71 批第二轮，07） */
export const derivedName = (d) => {
  if (d?.pending) return d?.member_name ? `${d.member_name}的新电脑` : "新电脑";
  const p = platformText(d?.platform ?? d?.client?.platform ?? null);
  const kind = p === "macOS" ? "Mac" : p === "Windows" ? "Windows 电脑" : "电脑";
  // 补测 D8：同一人多台电脑分得出——派生名补“第 N 台”（设备编号末尾 _D<n>，没有则第 1 台），与律师端选择页“Mac 电脑 · 第 N 台”同一口径
  const base = d?.member_name ? `${d.member_name}的${/^[A-Za-z]/.test(kind) ? ` ${kind}` : kind}` : p !== "—" ? kind : "未命名的电脑";
  return `${base} · 第 ${deviceOrdinal(d)} 台`;
};
/** 这个人的第几台电脑：设备编号末尾 _D<n>；没有（首台、旧编号、指纹编号）则第 1 台 */
export const deviceOrdinal = (d) => Number(/_D(\d+)$/.exec(String(d?.device_id ?? ""))?.[1] ?? 1) || 1;
export const deviceLabel = (d) => d?.name || derivedName(d);
/** 电脑单元格：名称（没起名时派生名，灰色）+ 第二行编号或申请时间 */
// 第 72 批评审（跨页 1）：内部设备编号不进主列，放悬停
export const deviceCell = (d) => h("div", { class: "cell-2" }, h("b", { class: d?.name ? "" : "derived", title: [d?.name ? null : d?.pending ? "入组申请还没批准" : "律师还没给这台电脑起名", d?.device_id ? `编号 ${d.device_id}` : null].filter(Boolean).join(" · ") || undefined }, deviceLabel(d)), d?.pending ? h("small", {}, `申请于 ${fmt.time(d.created_at)}`) : null);
/** 电脑数上限的来源（第 71 批，B-2） */
export const LIMIT_SOURCE = { account: "单独设置", plan: "按套餐", default: "按缺省" };
export const PROVIDER_STATE = {
  up: ["正常", "ok"],
  degraded: ["降级", "warn"],
  down: ["不可用", "danger"],
  blocked_by_allowlist: ["不在网关白名单", "danger"],
  key_unusable: ["密钥解不开", "danger"],
  disabled: ["已停用", "neutral"],
  unknown: ["未上报", "neutral"],
};
export const ALERT_KIND = { threshold: "跨过阈值", cap: "到上限", exhausted: "额度用完", anomaly: "用量异常", route_down: "上游不可用", device_flag: "设备异常", usage_missing: "上游未给用量", new_device: "新电脑登录", refund_pending: "返还待核对", upstream_price: "上游价格变动", directory_conflict: "设备目录对不上" };
export const ALERT_LEVEL = { info: ["提示", "info"], warn: ["注意", "warn"], critical: ["严重", "danger"] };
export const OUTCOME = { ok: ["成功", "ok"], client_gone: ["客户端断开", "warn"], upstream_error: ["上游出错", "danger"], timeout: ["超时", "danger"], blocked: ["已拦截", "neutral"] };
/** 用量来源。第 62 批起 estimated 行不计费、不扣额度，待与上游账单对账（契约 contract-b62-pricing §3、§6） */
export const USAGE_SOURCE = { upstream: ["上游回执", "ok"], drained: ["断开后读完", "info"], estimated: ["估算（待对账）", "warn"], none: ["无用量", "neutral"] };
export const PAUSED = { cap: "已到上限", allowance: "额度用完", burst: "任意 5 小时窗口已满", seat: "个人额度用完" };
/** 个人用量的分母：与客户端 firm-usage.ts 的 ownDenominatorText 同一说法 */
export const DENOMINATOR = { account_limit: "按个人上限（管理员设置）计算", seat_quota: "按每人额度（套餐约定，仅作参考、不限制）计算" };

const pick = (map, k, fallback) => map[k] ?? [k ? String(k) : fallback ?? "—", "neutral"];
export const tenantBadge = (s) => badge(...pick(TENANT_STATUS, s));
export const accountBadge = (a) => [badge(...pick(ACCOUNT_STATUS, a?.status), a?.disabled_reason ? `停用原因：${a.disabled_reason}` : undefined), a?.locked ? badge("已锁定", "warn", "登录失败次数过多，暂时锁定") : null];
export const providerBadge = (health, enabled) => {
  if (enabled === false) return badge("已停用", "neutral");
  if (!health || health.state === "unknown") return badge("未上报", "neutral", "网关还没有回报这个上游的健康（网关没连上控制面，或刚登记）");
  const [t, tone] = pick(PROVIDER_STATE, health.state);
  return h("span", { class: "state-cell" }, dot(tone), t);
};
export const outcomeBadge = (o) => badge(...pick(OUTCOME, o));
/**
 * 账本行的计费徽章（第 62 批口径）：待对账 = 上游没给真实用量、按估算记——不计费、不扣额度；
 * partial = 流式中途服务出错——不计费（拿到真实用量时成本照记）。原先写的“按已转发内容估算计费”与实际口径不符，已改。
 */
export const billingBadges = (r) => [
  r?.reconcile === "pending" ? badge("待对账（不计费）", "warn", r.billing_note || "上游没给真实用量，按估算记：不计入额度与金额，待与上游账单对账") : null,
  r?.partial && r?.reconcile !== "pending" ? badge("服务出错，不计费", "warn", r.billing_note || "流式中途服务出错：不扣额度、不计售价；拿到真实用量时成本照记") : null,
  r?.retry_of ? badge("重试", "info", `同一客户端请求的重试（首个请求 ${r.retry_of}）；每次都真实调用了上游，各自计费`) : null,
  r?.usage && r?.value_micro === null && r?.reconcile !== "pending" ? badge("价目生效前", "neutral", "这一行发生时价目里还没有它的价格：不改写，金额记“未定价”") : null,
];
export const firmFlagBadge = (f) => badge(...pick(FIRM_DEVICE_FLAG, f));
export const sourceBadge = (s) => (s === "upstream" ? null : badge(...pick(USAGE_SOURCE, s)));
export const roleText = (r) => ROLE[r] ?? r ?? "—";

/** 告警列表（总览“需要关注”、套餐与额度页、账号抽屉） */
export function alertList(alerts, { onAck, compact } = {}) {
  if (!alerts?.length) return h("div", { class: "state state-empty small" }, h("b", {}, "没有未确认的告警"));
  return h(
    "ul",
    { class: ["alerts", compact && "compact"] },
    alerts.map((a) => {
      const [lv, tone] = pick(ALERT_LEVEL, a.level);
      // 第 71 批（P-12）：告警里的客户与账号可点
      const link = (text, to) => h("button", { type: "button", class: "link", onclick: () => go(to) }, text);
      const whoParts = [a.tid ? link(a.tenant_name ?? a.tid, `ops/tenants/${encodeURIComponent(a.tid)}`) : null, a.aid ? link(a.email ?? a.aid, `ops/people/${encodeURIComponent(a.aid)}`) : a.email ?? null, a.provider ? `上游 ${a.provider}` : null].filter(Boolean);
      const who = whoParts.length ? whoParts.flatMap((x, i) => (i ? [" · ", x] : [x])) : null;
      const ack = onAck && !a.acked_at
        ? btn("确认", async (ev) => {
            const b = ev.currentTarget;
            b.disabled = true;
            try {
              await api.post(`/v1/ops/alerts/${api.seg(a.id)}/ack`);
              toast("已确认告警");
              onAck(a);
            } catch (e) {
              b.disabled = false;
              toast(e.message, "error");
            }
          }, { size: "sm" })
        : a.acked_at
          ? h("span", { class: "muted small" }, `${a.acked_by ?? ""} 已确认`)
          : null;
      // 第 72 批评审（跨页 7）：新电脑登录告警的正文是写给律师本人的，运营 / 管理员看到的改成第三人称与可做的事（原文放悬停）
      const ip = a.kind === "new_device" ? /（[^（）]*）/.exec(String(a.message ?? ""))?.[0] ?? "" : "";
      const person = a.member_name ?? a.email ?? null;
      // 评审第三轮：团队管理员（成员账号）在网页上不能移除电脑，指到管理员电脑；运营可在“电脑”里直接移除
      const fix = ctx.kind === "member" ? "请到管理员电脑上的 Kimi Work：设置 → 团队里移除这台电脑，并提醒本人改密码。" : "可在“电脑”里移除这台电脑，并提醒本人改密码。";
      const msg = a.kind === "new_device" ? `${person ? `${person}${/[A-Za-z0-9]$/.test(person) ? " " : ""}在` : "有成员在"}一台新电脑上登录${ip}。若本人否认，${fix}` : a.message ?? "";
      return h(
        "li",
        { class: `alert lv-${tone}` },
        h("span", { class: `alert-bar tone-${tone}`, "aria-hidden": "true" }),
        h(
          "div",
          { class: "alert-main" },
          h("div", { class: "alert-top" }, badge(lv, tone), h("b", {}, ALERT_KIND[a.kind] ?? a.kind), who ? h("span", { class: "alert-who" }, ...who) : null, h("time", { class: "alert-at", datetime: a.at }, fmt.time(a.at))),
          h("div", { class: "alert-msg", title: a.kind === "new_device" ? a.message : undefined }, msg),
        ),
        ack,
      );
    }),
  );
}

/**
 * 移除这台电脑（第 71 批，V45：原“吊销”，与律师端“移除这台电脑”同一说法；机制不变——设备进吊销集、网关拒绝，绑在上面的登录一并失效）。
 * 不可撤销，所以要确认；但不再要求输入整串编号，只输编号末段（V-15）。
 */
export async function revokeDevice(d, after) {
  const tail = String(d.device_id ?? "").split(/[_:]/).filter(Boolean).pop() ?? d.device_id;
  const r = await confirmAction({
    title: "移除这台电脑",
    danger: true,
    lead: h("p", {}, h("b", {}, deviceLabel(d)), d.name ? h("span", { class: "muted" }, " · ", mono(d.device_id)) : null, h("br"), h("span", { class: "muted small" }, [d.tenant_name ?? d.tid, d.email].filter(Boolean).join(" · "))),
    consequences: [
      "这台电脑立即不能再用这个账号调用 AI，上面的登录一并失效（约 15 秒内生效）；",
      "电脑上的本地事项与材料不会被删除；",
      "不可撤销：用于电脑丢失或不再使用。只想让它退出登录、以后还要用，请选“让它退出登录”。",
    ],
    typeToConfirm: tail,
    typeLabel: "输入编号末段以确认：",
    confirmLabel: "移除这台电脑",
    run: () => api.post(`${api.T(d.tid)}/devices/${api.seg(d.device_id)}/revoke`),
  });
  if (r) {
    toast(`已移除 ${deviceLabel(d)}`);
    after?.();
  }
}

/** 云端还没有这个接口（控制面版本早于第 71 批）时的说法 */
const tooOld = (e) => e?.code === "not_ready" || (e?.status === 404 && !e?.code);
/**
 * 让它退出登录（第 71 批，V45）：可逆——那台电脑上的资料保留，之后可以再登录；只是腾出“同时登录”的名额。
 * 接口 POST /v1/ops/accounts/{aid}/devices/{device_id}/signout（account.support），应答 { ok, signed_out: 会话数 }。
 */
export async function signoutDevice(d, after) {
  if (!d.aid) return toast("这台电脑没有关联账号，不能单独退出登录", "error");
  const r = await confirmAction({
    title: "让这台电脑退出登录",
    lead: h("p", {}, h("b", {}, deviceLabel(d)), d.email ? h("span", { class: "muted" }, ` · ${d.email}`) : null),
    consequences: ["这台电脑上的登录立即失效，腾出一个“同时登录”的名额；", "电脑上的资料保留，律师之后在这台电脑上重新登录即可继续用；", "不移除这台电脑。"],
    confirmLabel: "让它退出登录",
    run: async () => {
      try {
        return await api.post(`${api.A(d.aid)}/devices/${api.seg(d.device_id)}/signout`);
      } catch (e) {
        if (tooOld(e)) throw Object.assign(new Error("云端版本过旧：这台控制面还不支持“让它退出登录”，请先升级云端；也可以“移除这台电脑”"), { code: "cloud_outdated" });
        throw e;
      }
    },
  });
  if (r) {
    toast(r.signed_out ? `已退出 ${fmt.int(r.signed_out)} 个登录` : "已退出登录");
    after?.();
  }
}

/** 一台电脑能做的事（行尾菜单与账号详情共用） */
export function deviceActions(d, after) {
  const s = deviceState(d);
  if (s === "revoked") return [];
  if (s === "pending")
    return [
      d.admins_text ? { label: "复制管理员联系方式", onClick: () => navigator.clipboard?.writeText(d.admins_text).then(() => toast("已复制"), () => toast(d.admins_text, "info")) } : null,
      d.tid ? { label: "查看申请记录", onClick: () => go(`ops/tenants/${encodeURIComponent(d.tid)}?tab=log`) } : null,
      { label: "由团队管理员在其电脑上批准", disabled: true, title: "运营这里只能查看" },
    ];
  const fp = String(d.device_id ?? "").startsWith("fp:");
  return [
    s === "signed_in" ? { label: "让它退出登录…", onClick: () => signoutDevice(d, after), disabled: !canSupport() || !d.aid, title: !canSupport() ? needs("account.support") : !d.aid ? "没有关联账号" : undefined } : null,
    { label: "移除这台电脑…", danger: true, onClick: () => revokeDevice(d, after), disabled: !can("device.revoke"), title: needs("device.revoke") ?? (fp ? "没有账号的成员：按证书指纹移除" : undefined) },
  ];
}
/** 客服动作：账号管理或账号客服任一即可（契约 §2.2） */
export const canSupport = () => can("account.manage") || can("account.support");

/**
 * 电脑表（电脑页、客户详情、账号详情共用；第 71 批重做）：首列是律师起的名字，编号放第二行；状态用圆点；
 * 退出登录 / 移除收进行尾菜单。o.showTenant / o.showMember 控制“客户”“成员”两列；o.onRow 点行（缺省进账号详情）。
 */
/**
 * 团队里“待确认”的电脑（第 72 批，D-304、契约 §3.5）：账号签发钥登记（issuer = account_ca）的电脑能登录、用 AI、处理自己的事项，
 * 但还不能接收团队共享事项，须团队管理员在管理员电脑上确认。个人空间的电脑都是这样登记的，不算待确认——只在团队范围内标（o.team）。
 */
export const CONFIRM_TIP = "能登录、用 AI、处理自己的事项；要接收团队共享事项前，须团队管理员在管理员电脑的 Kimi Work“设置 → 团队 → 电脑待确认”里确认这台电脑";
export const unconfirmed = (d) => d?.issuer === "account_ca" && !d?.pending && deviceState(d) !== "revoked";
/** 工作空间的叫法：个人空间一律叫“个人空间”（不再写“某某的工作室”）；类型取 d.kind / 客户列表缓存的 kind，旧数据按名称近似 */
export const wsKindOfTid = (tid, name) => ctx.tenants?.find((t) => t.tid === tid)?.kind ?? (/的工作室$/.test(String(name ?? "")) ? "personal" : "team");
export const wsNameOf = (d) => ((d?.kind ?? wsKindOfTid(d?.tid, d?.tenant_name)) === "personal" ? "个人空间" : d?.tenant_name ?? d?.tid);
/** 待确认共享（D-304）：状态格两行——主状态 + 灰字说明与下一步 */
// 控制台第二轮 P2-2：说明可以折行（限宽），不再把状态格撑宽、把行尾“⋯”挤出 1280 宽的可视区；全文另在悬停
export const confirmCell = (d, hint) => h("span", { class: "cell-2" }, stateCell("待确认共享", "warn", CONFIRM_TIP), h("small", { class: "cell-hint", title: hint ?? "确认后才能接收团队共享事项" }, hint ?? "确认后才能接收团队共享事项"));
/**
 * 第 75 批（V49，A3 §4.7）：电脑的“最近在线”只取一种口径——客户端报到的日子（last_seen_on，只到日；客户端每 30 秒同步一次，
 * 关窗不退出也算，不表示在用）。原先这一列有 last_active_at（这台电脑最近一次调用 AI 或在上面登录）时取它、否则取报到日，
 * 同一列两种口径；现在报到日在主行，“调用或登录”另起一行写明。
 */
export const DEVICE_SEEN_TIP = "最近在线：客户端最近一次连上云端的日子（后台每 30 秒同步，只到日；挂着客户端也算，不表示在用）。第二行“调用或登录”：这台电脑最近一次调用 AI（含没成功的）或在上面登录的时刻";
export const deviceSeenCell = (seenOn, activeAt) =>
  h(
    "div",
    { class: "cell-2" },
    seenOn ? h("span", { title: `客户端报到：${seenOn}` }, fmt.ago(seenOn)) : h("span", { class: "muted" }, "从未在线"),
    activeAt ? h("small", { title: `这台电脑最近一次调用 AI 或在上面登录：${fmt.full(activeAt)}` }, `调用或登录 ${fmt.ago(activeAt)}`) : null,
  );
export function deviceTable(rows, { state, after, showTenant = true, showMember = true, empty, onRow, memberLabel = "成员", team = false, confirmHint } = {}) {
  const isTeam = typeof team === "function" ? team : () => !!team;
  // 第 72 批（D-306）：行与“成员”列进用户详情（一个人）；用户详情按工作空间分组列电脑
  const openRow = onRow === false ? undefined : onRow ?? ((d) => d.aid && go(`ops/people/${encodeURIComponent(d.aid)}?section=devices`));
  const anyFlag = rows.some((d) => shownFlags(d).length);
  const cols = [
    { key: "name", label: "电脑", value: (d) => deviceLabel(d), render: (d) => deviceCell(d) },
    showMember ? { key: "member", label: memberLabel, value: (d) => d.member_name ?? d.email ?? "", render: (d) => (d.aid ? h("button", { type: "button", class: "link plain", title: d.email ?? undefined, onclick: () => go(`ops/people/${encodeURIComponent(d.aid)}`) }, d.member_name ?? d.email ?? d.aid) : h("span", { class: "muted" }, "未建账号")) } : null,
    showTenant ? { key: "tenant_name", label: "工作空间", value: (d) => wsNameOf(d), render: (d) => h("button", { type: "button", class: "link plain", title: `打开${wsNameOf(d) === "个人空间" ? "个人空间" : "组织"}详情`, onclick: () => go(`ops/tenants/${encodeURIComponent(d.tid)}`) }, wsNameOf(d)) } : null,
    { key: "platform", label: "系统", value: (d) => platformText(d.platform) },
    { key: "client_version", label: "客户端", render: (d) => (d.pending ? h("span", { class: "muted" }, "—") : d.client_version && d.client_version !== "legacy" ? h("span", {}, d.client_version) : h("span", { class: "muted" }, versionText(d.client_version))) },
    { key: "last_seen_on", label: "最近在线", title: DEVICE_SEEN_TIP, value: (d) => d.last_seen_on ?? "", render: (d) => (d.pending ? h("span", { class: "muted" }, "—") : deviceSeenCell(d.last_seen_on, d.last_active_at)) },
    { key: "state", label: "状态", value: (d) => ({ pending: 0, signed_in: 1, signed_out: 2, revoked: 3 })[deviceState(d)], render: (d) => (isTeam(d) && unconfirmed(d) ? confirmCell(d, confirmHint) : deviceStateCell(d)) },
    anyFlag ? { key: "flags", label: "标记", value: (d) => (d.flags ?? []).length, render: (d) => (shownFlags(d).length ? h("span", { class: "badges" }, shownFlags(d).map((f) => flagBadge(f, d))) : "") } : null,
    { key: "_act", label: "", sortable: false, class: "act", render: (d) => rowMenu(deviceActions(d, after), { aria: `操作：${deviceLabel(d)}` }) },
  ].filter(Boolean);
  // 控制台评审 P1-4：≤ 1180 宽首列冻结、行尾“⋯”并进“电脑”格
  return dataTable({ columns: cols, rows, foldActions: true, state: state ?? { sort: "state", asc: true }, onRow: openRow, empty: empty ?? "没有电脑", rowClass: (d) => (deviceState(d) === "revoked" ? "dim" : d.pending ? "pending-row" : isTeam(d) && unconfirmed(d) ? "flagged" : "") });
}

/**
 * 席位提示（第六轮，按真实情况分三种）：有空席 → 第一次用 AI 时自动占用（不是问题）；席位已满且有人未占 → 这些人用不了 AI（是问题）；一致 → 不提示。
 */
export function seatNote(unseated, total, used) {
  const n = Number(unseated) || 0;
  if (!n) return null;
  const free = Math.max(0, (Number(total) || 0) - (Number(used) || 0));
  return free > 0
    ? { full: false, free, tone: "neutral", text: `另有 ${n} 位成员未占席：第一次用 AI 时自动占用（还有 ${free} 个空席）` }
    : { full: true, free: 0, tone: "warn", text: `席位已满：另有 ${n} 位成员用不了 AI，请加席位或释放不用的席位` };
}
export const UNSEATED_TIP = "还没占席：有空席时，第一次在电脑上用 AI 会自动占用（管理员也可以直接分配）；席位已满时用不了 AI";
/** 第 72 批（D-306 第 6 条，全站一个说法）：席位 = 能用 AI 的名额；个人空间不讲席位 */
export const SEAT_NOTE = "席位：能用 AI 的名额";

/**
 * 工作空间（第 72 批，D-305）：一个人 = 一个账号；工作空间 = 这个人在某个租户里的成员身份，类型是显式字段 kind（personal | team）。
 * 旧云端没给 kind 时按 personal 布尔近似（只读，不推断别的）。
 */
export const KIND_LABEL = { personal: "个人", team: "团队" };
export const kindOf = (x) => (x?.kind === "personal" || x?.kind === "team" ? x.kind : x?.personal === true ? "personal" : "team");
/** 当前登录的成员在哪种工作空间（/v1/auth/me 的 workspace.kind；旧云端看 personal） */
export const workspaceKind = () => ctx.me?.workspace?.kind ?? (ctx.me?.personal === true ? "personal" : ctx.me?.personal === false ? "team" : null);
export const isPersonalSpace = () => ctx.kind === "member" && workspaceKind() === "personal";
/** 工作空间状态：团队移出 / 平台停用（disabled_by，A3 R2）分开说 */
export const WS_STATUS = { active: ["正常", "ok"], team: ["已移出团队", "neutral"], left: ["已退出团队", "neutral"], platform: ["平台停用", "warn"], disabled: ["已停用", "neutral"] };
/** 云端给 disabled_kind（disabled / removed / left）时按它；旧云端按 disabled_by */
export const wsStatus = (w) => (w?.status !== "disabled" ? "active" : w.disabled_kind === "left" ? "left" : w.disabled_kind === "removed" ? "team" : w.disabled_by === "platform" ? "platform" : w.disabled_by === "team" ? "team" : "disabled");
export const wsStatusCell = (w) => ((k) => stateCell(WS_STATUS[k][0], WS_STATUS[k][1], k === "platform" ? "由中软平台停用：团队管理员不能启用" : k === "team" ? (w.disabled_kind === "removed" ? "团队管理员已把他移出：凭证保留，团队里的电脑记录保留" : "团队管理员停用了他（没有移出）：可由团队管理员启用；凭证与团队里的电脑记录保留") : undefined))(wsStatus(w));
/** 团队邀请（契约 §3.2；运营侧 GET /v1/ops/tenants/{tid}/invites 与本所 GET /v1/team/invites 同一形状，不含码） */
export const INVITE_STATUS = { open: ["待接受", "info"], accepted: ["已接受", "ok"], revoked: ["已撤销", "neutral"], expired: ["已过期", "neutral"] };
export function inviteTable(all, { state, onRevoke, revokeTitle, memberNames } = {}) {
  const box = h("div");
  let show = all.some((x) => x.status === "open") ? "open" : "all";
  const draw = () => clear(box, all.length ? h("div", { class: "toolbar inset" }, segmented([{ id: "open", label: "待接受", count: all.filter((x) => x.status === "open").length }, { id: "all", label: "全部", count: all.length }], show, (v) => ((show = v), draw()), "邀请状态")) : null, table(show === "open" ? all.filter((x) => x.status === "open") : all));
  const table = (rows) => dataTable({
    state: state ?? { sort: "created_at", asc: false },
    rows,
    empty: "还没有发过邀请",
    rowClass: (x) => (x.status === "open" ? "" : "dim"),
    caption: "团队邀请",
    columns: [
      // 第 74 批（A9 §3.1）：待接受的邀请上，同名的人已经在团队里了——多半是发重了，提示可以撤销
      { key: "name", label: "被邀请人", render: (x) => ((dup, joined) => h("div", { class: "cell-2" }, h("b", {}, x.name ?? "—", joined ? h("span", { class: "kind-tag neutral", title: "团队里已有同名的有效成员：多半是邀请发重了，这份用不上可以撤销" }, "同名成员已加入") : dup > 1 ? h("span", { class: "kind-tag neutral", title: "同一个名字有多份待接受的邀请：对方用任意一份都能加入，用不上的可以撤销" }, `同名 ${dup} 份`) : null), h("small", {}, x.phone_hint ?? "未填手机号")))(x.status === "open" ? all.filter((y) => y.status === "open" && y.name === x.name).length : 0, x.status === "open" && !!memberNames?.has(x.name)) },
      { key: "role", label: "角色", value: (x) => roleText(x.role) },
      { key: "status", label: "状态", value: (x) => x.status, render: (x) => stateCell(...(INVITE_STATUS[x.status] ?? [x.status, "neutral"])) },
      { key: "created_at", label: "发出", value: (x) => x.created_at ?? "", render: (x) => h("div", { class: "cell-2" }, fmt.time(x.created_at), h("small", {}, x.created_by === "platform" ? "平台代发" : "团队管理员")) },
      { key: "expires_at", label: "有效至 / 接受于", value: (x) => x.accepted_at ?? x.expires_at ?? "", render: (x) => (x.status === "accepted" ? h("span", { class: "muted" }, `${fmt.time(x.accepted_at)} 已接受`) : x.status === "open" ? fmt.time(x.expires_at) : h("span", { class: "muted" }, "—")) },
      // 评审 O6 / T2：同名成员已加入的待接受邀请多半是发重了，行内直接给“撤销”
      { key: "_act", label: "", sortable: false, class: "act", render: (x) => (x.status === "open" && onRevoke ? (memberNames?.has(x.name) && !revokeTitle ? btn("撤销…", () => onRevoke(x), { size: "sm", kind: "danger" }) : rowMenu([{ label: "撤销邀请…", danger: true, disabled: !!revokeTitle, title: revokeTitle, onClick: () => onRevoke(x) }], { aria: `操作：${x.name}` })) : null) },
    ],
  });
  draw();
  return box;
}
/** 一枚工作空间标签：“个人” 或 “团队名 · 角色” */
export const wsChip = (w, o = {}) =>
  h(
    "span",
    { class: ["ws-chip", w.status === "disabled" && "off", o.link && "clickable"], title: [KIND_LABEL[kindOf(w)], w.name, ROLE[w.role] ?? w.role, w.status === "disabled" ? WS_STATUS[wsStatus(w)][0] : null].filter(Boolean).join(" · ") },
    kindOf(w) === "personal" ? h("span", { class: "ws-kind" }, "个人") : [h("span", { class: "ws-kind team" }, "团队"), h("span", { class: "ws-name" }, w.name ?? w.tid)],
    kindOf(w) === "team" && w.role ? h("small", {}, ROLE[w.role] ?? w.role) : null,
    w.status === "disabled" ? h("small", {}, WS_STATUS[wsStatus(w)][0]) : null,
  );

/** 详情页的面包屑（第 71 批，V-11）：parts = [[文字, 路径?], …] */
export const setCrumbs = (parts) => ctx.setCrumbs?.(parts);

/** 页头：标题 + 说明（文字或元信息行 metaLine）+ 右侧操作 */
export function pageHead(title, sub, actions) {
  return h("header", { class: "page-head" }, h("div", { class: "page-titles" }, h("h1", {}, title), sub ? h(typeof sub === "string" ? "p" : "div", { class: "page-sub" }, sub) : null), actions ? h("div", { class: "page-actions" }, actions) : null);
}
/** 是不是本人（审计、人员表里标“我”） */
export const isMe = (who) => !!who && (who === ctx.operatorId || (ctx.operatorEmail && String(who).toLowerCase() === ctx.operatorEmail.toLowerCase()));

/** 律所下拉（账号、设备、用量页的筛选） */
export async function tenantOptions() {
  if (!ctx.tenants) {
    try {
      const r = await api.get("/v1/ops/tenants");
      ctx.tenants = (r.tenants ?? []).map((t) => ({ tid: t.tid, name: t.name ?? t.tid, kind: kindOf(t), edition: t.edition }));
    } catch {
      ctx.tenants = [];
    }
  }
  return [["", "全部客户"], ...ctx.tenants.map((t) => [t.tid, `${t.name}（${t.tid}）`])];
}

export const periodText = (p) => (p ? `${p.key ?? ""}${p.kind === "week" ? " 周" : ""} · ${fmt.resets(p.resets_at) ?? "—"} 重置` : "—");

// ─── 第 74 批（V48，A9）：客户 = 一份订阅（签约主体），三种版本；“要处理的事”一个口径 ─────────────
/** 客户版本：个人版（个人空间）/ 团队版 / 律所版（团队共享须两位管理员签，门限 2）。版本是客户的属性，不是两种对象 */
export const EDITION = {
  personal: { label: "个人版", tip: "一个人用：自助注册即开通，不讲席位" },
  team: { label: "团队版", tip: "一个团队：多名成员共用一份额度，按席位计费" },
  firm: { label: "律所版", tip: "同团队版；团队共享规则须两位管理员签（门限 2）" },
};
/** 云端 /v1/ops/customers 给 edition_kind；旧云端按 kind + edition 推（kind 是显式字段，不按形状猜） */
export const editionOf = (t) => (t?.edition_kind && EDITION[t.edition_kind] ? t.edition_kind : kindOf(t) === "personal" ? "personal" : t?.edition === "firm" ? "firm" : "team");
export const editionTag = (t) => ((e) => h("span", { class: ["ed-tag", `ed-${e}`], title: EDITION[e].tip }, EDITION[e].label))(editionOf(t));
/** 个人版的显示名：优先这个人的姓名（工作空间名“某某的工作室”只是自动起的） */
export const customerName = (t) => (editionOf(t) === "personal" ? t?.contact?.name ?? String(t?.name ?? t?.tid ?? "").replace(/的工作室$/, "") : t?.name ?? t?.tid);

/**
 * 律所根单点的后果与要客户做什么（只在客户详情“负责人”卡下写一次；“要处理的事”里只写短句，控制台评审 P2-2）。第 75 批（V49，S-4）起按“律所根持有台数”判（代码名 single_admin_device 沿用）：
 * 律所根只在一台电脑上——两位管理员各有一台电脑也一样。
 */
export const SINGLE_ADMIN_DEVICE_TIP = "律所根只在一台电脑上：那台电脑丢失或损坏，全所将无法确认新电脑、可能续不了期。请提醒客户在持有律所根的电脑上导出整机恢复包、离线另存一份";
/**
 * 第 75 批（S-4）：律所根单点风险——"none"（持根电脑已上报：只在 1 台上、没导出过恢复包）/ "unknown"（还没有持根电脑上报：客户端较旧或没联网，且有在用的管理员电脑）/ null（不提示）。
 * 与控制面 ops-customers.ts 同一口径；旧云端行没有 admin_devices 时不判。
 */
export const rootRiskOf = (f) => {
  if (typeof f?.admin_devices !== "number") return null;
  const holders = typeof f.root_holders === "number" ? f.root_holders : 0;
  if (holders === 0) return f.admin_devices >= 1 ? "unknown" : null;
  return holders === 1 && !(Number(f.root_packages) > 0) ? "none" : null;
};
/**
 * 要处理的事（与控制面 ops-customers.ts 的 needs 代码一一对应）：label = 信号与筛选名；text(n) = 一句话；hint = 下一步；tab = 在客户详情哪里处理。
 * group = 归到哪个信号（列表页的一排“要处理的事”）；quiet = 只作提示（不进“要处理”）。
 */
export const NEED = {
  activation_code_missing: { label: "待开通", text: () => "还没发创始开通码", hint: "由开通专员发码给负责人；负责人在客户端登录页“使用开通码”即完成开通", tab: "subscription", act: "去看开通", group: "activation", tone: "warn" },
  activation_pending: { label: "待开通", text: (n) => (n > 1 ? `开通码已发 ${n} 张，等负责人开通` : "开通码已发，等负责人开通"), hint: "负责人在客户端登录页“使用开通码”即完成开通；码丢了可作废重发", tab: "subscription", act: "查看开通码", group: "activation", tone: "info" },
  // 评审 R1（一套词）：团队 / 律所版没完成开通一律叫“待开通”——自助升级的团队是负责人还没在电脑上登录过，在这之前成员的电脑登录不了，算要处理；
  // 个人版没在电脑上登录过叫“待首次登录”（控制台评审第一轮 P0-1：原叫“未激活”，与使用标签撞名），只作提示
  first_login_pending: { label: "待开通", text: (_n, t) => (kindOf(t) === "team" ? "负责人还没在电脑上登录过" : "还没在电脑上登录过"), hint: (t) => (kindOf(t) === "team" ? "负责人在客户端用自己的账号登录一次即完成开通；在这之前成员的电脑登录不了，请提醒负责人" : "第一次在客户端登录即开通，不用开通码"), tab: null, group: "activation", tone: "neutral" },
  seats_short: { label: "席位不够", text: (n) => `${n} 位成员占不到席位，用不了 AI`, hint: "加席位（改套餐或席位），或把不用的席位释放出来", tab: "members", act: "去看成员与席位", group: "seats", tone: "warn" },
  devices_pending: { label: "电脑待批准", text: (n) => `${n} 台新电脑等团队管理员批准`, hint: "在团队管理员的电脑上批准；平台这里只能查看", tab: "devices", dstatus: "pending", act: "查看", group: "devices", tone: "warn" },
  alerts_open: { label: "告警未确认", text: (n) => `${n} 条告警未确认`, hint: "看过后点“确认”", tab: null, group: "alerts", tone: "warn" },
  paused: { label: "AI 已暂停", text: () => "本期额度用完或到上限，AI 已暂停", hint: "加量，或请团队管理员调高上限", tab: "subscription", act: "去加量", group: "paused", tone: "danger" },
  expiring: { label: "30 天内到期", text: (n) => `${n} 天后到期`, hint: "续订后照常使用；到期后不再签发用 AI 的凭证", tab: "subscription", act: "去续订", group: "expiring", tone: "info" },
  expired: { label: "已到期", text: () => "订阅已到期，AI 不可用", hint: "续订后恢复", tab: "subscription", act: "去续订", group: "expiring", tone: "warn" },
  // 第 74 批（D-329）：离所工作室没领到试用（领过试用、或平台注册不开放）——内置“无 AI 额度”套餐；只作提示，不计入待办
  no_ai: { label: "无 AI 额度", text: () => "没有 AI 额度（离开团队后开的个人工作室）", hint: "要用 AI：改为付费套餐并续订", tab: "subscription", act: "去改套餐", group: null, tone: "neutral" },
  members_locked: { label: "成员被锁定", text: (n, t) => (kindOf(t) === "personal" ? "登录被锁定" : `${n} 位成员登录被锁定`), hint: "输错密码次数过多，约 15 分钟后自动解除；急用可在用户详情里解锁", tab: "members", act: "去看成员", group: null, tone: "info" },
  // 第 74 批 FX10（产品评分 M9，QB-7）：律所根已登记、却没有任何启用的管理员账号——整所卡住；处理入口在“订阅与账单 → 开通”（FX7 的“重置开通”）
  no_admin: { label: "没有管理员", text: () => "已开通但没有管理员账号", hint: "律所根已登记，却没有任何启用的管理员账号：负责人登不进来管理，新电脑没人确认。在“订阅与账单 → 开通”处理（重置开通，或启用停用的管理员）", tab: "subscription", anchor: "activation", act: "去开通栏处理", group: "noadmin", tone: "danger" },
  // 律所根单点（第 74 批 FX10 起的代码名；第 75 批 S-4 改按律所根持有台数判）：count = 1 已上报未备份，null = 备份情况未知（只作提示）
  // 控制台评审 P2-2：“要处理的事”里只写短句加“去看电脑”，后果的长说明（SINGLE_ADMIN_DEVICE_TIP）只留在“负责人”卡下；
  // P2-11：归到“律所根未备份”信号（客户列表“需要关注”一项、?need=root 可筛），原先只在客户详情可见
  single_admin_device: { label: "律所根未备份", text: (n) => (n === 1 ? "律所根只在一台电脑上，未导出恢复包" : "律所根只在一台电脑上，备份情况未知"), hint: "提醒客户在持有律所根的电脑上导出整机恢复包、离线另存一份（后果见“负责人”卡）", tab: "devices", act: "去看电脑", group: "root", tone: "info" },
  // 第 75 批（V49，A3 §4.1）：使用类（控制面 /v1/ops/customers 的 needs 新代码；客户详情由 usage 在本页推，见 usageNeedsFrom）。
  // 阈值（未激活 3 天、沉睡 14 天、席位闲置与下滑 50%、续费风险 30 天）为本批缺省、待拍板，由控制面判定；这里只管说法与动作
  // 控制台评审第一轮 P0-1：信号名叫“开通 3 天未用”（“未激活”只留给使用标签：从没有效使用）
  not_activated: { label: "开通 3 天未用", usage: true, text: (n, t) => `${n > 0 ? `开通 ${n} 天，` : ""}${kindOf(t) === "personal" ? "还没用过 AI" : "还没有成员用过 AI"}`, hint: (t) => (kindOf(t) === "personal" ? "客服回访：帮他在电脑上登录，带做第一次问答或示例任务" : "客户成功带负责人做第一次问答或示例任务；“成员使用”里看谁还没在电脑上登录"), tab: null, group: "unused", tone: "warn" },
  dormant: { label: "沉睡", usage: true, text: (n, t) => (n > 0 ? `${n} 天${kindOf(t) === "personal" ? "没用 AI" : "没有成员用 AI"}` : "近 14 天没人用 AI"), hint: "唤醒回访：问卡点（额度、效果、换电脑）", tab: null, group: "dormant", tone: "warn" },
  declining: { label: "使用下滑", usage: true, text: (_n, t) => (kindOf(t) === "personal" ? "近 2 周用得不到之前的一半" : "近 2 周在用的成员不到之前的一半"), hint: "回访负责人：是否遇到问题，或换了别的工具", tab: null, group: null, tone: "info" },
  seats_idle: { label: "席位闲置", usage: true, text: (n, t) => `近 30 日只有 ${fmt.int(n)} 人在用（共 ${fmt.int(t?.seats)} 席）`, hint: "给没在用的成员做培训，或续订时调整席位数", tab: "members", act: "去看成员与席位", group: null, tone: "info" },
  renewal_risk: { label: "续费风险", usage: true, text: (n) => (n > 0 ? `${n} 天后到期，且没在用或用得少` : "已到期或今天到期，且没在用或用得少"), hint: "续费前优先跟进：先弄清没在用的原因（看“成员使用”）", tab: "subscription", act: "去看订阅", group: "renewal", tone: "danger" },
};
/** 列表页一排信号（顺序即重要程度）；第 5 项 true = 使用类（旧云端没有使用数据时不出，免得显示成假 0） */
export const NEED_GROUPS = [
  ["paused", "AI 已暂停", "danger", "额度用完或到上限"],
  // 第 74 批 FX10（M9）：卡死律所的恢复入口原先只在详情页，运营发现不了
  ["noadmin", "没有管理员", "danger", "已开通、无管理员账号"],
  // 第 75 批（A3 §4.3）：续费风险排在最前（续费前优先跟进）；开通 3 天未用、沉睡与首页同口径
  ["renewal", "续费风险", "danger", "快到期且没在用或用得少", true],
  ["activation", "待开通", "warn", "团队 / 律所版还没完成开通"],
  ["unused", "开通 3 天未用", "warn", "开通满 3 天没人用过 AI", true],
  ["dormant", "沉睡", "warn", "曾用过、近 14 天没人用", true],
  ["seats", "席位不够", "warn", "有成员用不了 AI"],
  ["devices", "电脑待批准", "warn", "等团队管理员批准"],
  ["alerts", "告警未确认", "warn", "看过后确认"],
  // 控制台评审 P2-11：团队 / 律所版的律所根只在一台电脑上、没离线备份（或备份情况未知）——提示级，可筛
  ["root", "律所根未备份", "info", "没离线备份或情况未知"],
  ["expiring", "到期", "info", "30 天内到期或已到期"],
];
/**
 * 评审 R1：“要处理”与“提示”一个判定，列表（状态筛选“要处理”、行橙条）与客户详情（“要处理的事”）都用它——
 * 要处理 = 级别为 warn / danger（运营要动手，或有人因此用不了）；info 级（开通码已发等负责人、个人版待首次登录、30 天内到期、锁定）只是提示。
 */
export const todoNeeds = (t) => (t?.needs ?? []).filter((n) => NEED[n.code] && n.level !== "info");
export const tipNeeds = (t) => (t?.needs ?? []).filter((n) => NEED[n.code] && n.level === "info");
/** 兼容名：同 todoNeeds */
export const actionableNeeds = todoNeeds;
/**
 * 评审 R2：“试用”与“未定价”分开说——试用 = 套餐是试用套餐（自助注册的 14 天试用）；未定价 = 套餐的席位单价还没设（按 0 计，不是试用期）。
 */
export const isTrialPlan = (p) => p?.id === "trial" || /试用/.test(String(p?.label ?? ""));
/** 第 74 批（D-329，评审 S1 / S2）：内置“无 AI 额度”套餐（离所工作室没领到试用时）——不收费、没有额度可加，不是“未定价”也不是“用完” */
export const isNoAiPlan = (p) => p?.id === "no-ai";
export const isNoAiTenant = (t) => t?.no_ai === true || isNoAiPlan(t?.plan);
export const unpricedText = (p) => `套餐“${p?.label ?? p?.id ?? "—"}”席位单价未设，本期按 0 计`;

/**
 * 第 74 批（D-313 / D-316 占位，由别的开发人在控制面实现）：成员行的“已离开团队”“交接状态”。字段还没定名——
 * 这里按几种可能的名字读，读不到就返回 null、不显示；拿到确切字段后只改这一处。
 */
export function handoverOf(m) {
  const x = m?.handover ?? m?.handover_status ?? m?.acc?.handover ?? null;
  if (!x || typeof x !== "object") return null;
  // 控制面字段（第 74 批 D-316）：sole_owner_matters / controller_matters / reported_at
  const lead = Number(x.sole_owner_matters ?? x.sole_lead_matters ?? x.lead_matters ?? x.owner_matters ?? 0) || 0;
  const ctrl = Number(x.control_matters ?? x.controller_matters ?? 0) || 0;
  return { pending: lead + ctrl, lead, ctrl, reported_at: x.reported_at ?? x.at ?? null, unknown: x.unknown === true || (x.reported_at === null && !lead && !ctrl) };
}
export const departedAt = (m) => m?.departed_at ?? m?.left_at ?? m?.acc?.departed_at ?? null;
/**
 * 离开团队的身份能不能“启用”（评审第三轮 U3，运营侧与团队侧同一说法）：
 *   本人退出 → 不能启用，要再加入请团队重新邀请；被移出 → 团队管理员可在 30 天内启用恢复（D-325），运营侧不代办。
 */
export const LEAVE_ENABLE_TIP = { left: "本人退出团队：要再加入请团队重新邀请", team: "被移出团队：由团队管理员在“团队 · 成员”里启用（30 天内可恢复）或重新邀请" };
/**
 * 由事实推“要处理的事”——与控制面 ops-customers.ts 的 customerNeeds 同一口径（用例 b74-console-customers 逐条对照）。
 * 用在两处：客户详情（详情接口已有开通码、待批准入组）与旧云端没有 /v1/ops/customers 时的列表降级。
 * f: {kind, status, created_via, paused, alerts_open, subscription_until, seats, seats_used, member_count, pending_joins, locked_members, founder_codes_open, no_ai,
 *     accounts_required, root_enrolled, admins_active, admin_devices, root_holders, root_packages}（第 74 批 FX10：旧云端没给 admins_active / admin_devices 时不判 no_admin / single_admin_device；
 *     第 75 批 S-4：律所根持有台数与恢复包份数，见 rootRiskOf）
 */
export function needsFrom(f, now = Date.now()) {
  const out = [];
  const push = (code, level, count = null) => out.push({ code, level, count });
  if (f.status === "terminated") return out;
  if (f.status === "pending") {
    if (f.created_via === "ops") f.founder_codes_open > 0 ? push("activation_pending", "info", f.founder_codes_open) : push("activation_code_missing", "warn");
    else push("first_login_pending", f.kind === "team" ? "warn" : "info");
  }
  // 第 74 批（D-329）：“无 AI 额度”不是“用完”，也还不是要续订的客户——只提示，不报暂停与到期（与 ops-customers.ts 同一口径）
  if (f.no_ai) push("no_ai", "info");
  else {
    if (f.paused) push("paused", "danger");
    if (f.status === "expired") push("expired", "warn");
    const left = Date.parse(f.subscription_until) - now;
    if (f.status !== "expired" && Number.isFinite(left) && left > 0 && left < 30 * 86_400_000) push("expiring", "info", Math.ceil(left / 86_400_000));
  }
  const unseated = f.kind === "personal" ? 0 : Math.max(0, (Number(f.member_count) || 0) - (Number(f.seats_used) || 0));
  if (unseated > 0 && (Number(f.seats) || 0) - (Number(f.seats_used) || 0) <= 0) push("seats_short", "warn", unseated);
  if (f.pending_joins > 0) push("devices_pending", "warn", f.pending_joins);
  if (f.alerts_open > 0) push("alerts_open", "warn", Number(f.alerts_open));
  if (f.locked_members > 0) push("members_locked", "info", f.locked_members);
  // 第 74 批 FX10（M9 / M2）：只看已开通（律所根已登记）的团队 / 律所版（与 ops-customers.ts 同一口径）
  if (f.kind === "team" && f.root_enrolled === true) {
    if (f.accounts_required === true && typeof f.admins_active === "number" && f.admins_active === 0) push("no_admin", "danger");
    // 第 75 批（S-4）：律所根口径
    const risk = rootRiskOf(f);
    if (risk) push("single_admin_device", "info", risk === "none" ? 1 : null);
  }
  // 第 75 批：事实里带了客户的使用摘要（新云端的客户行 usage，或客户详情另读的 /activity）才判使用类；旧云端没有就不判（不当成“没在用”）
  if (f.usage) out.push(...usageNeedsFrom(f, now));
  return out;
}
/** 客户行（/v1/ops/tenants 或 /v1/ops/customers）→ needsFrom 的事实；云端给了的数（待批准、锁定、开通码）照用 */
export const factsOf = (t, extra = {}) => ({ kind: kindOf(t), status: t.status, created_via: t.created_via ?? "ops", paused: t.paused ?? null, alerts_open: Number(t.alerts_open) || 0, subscription_until: t.subscription_until, seats: Number(t.seats) || 0, seats_used: Number(t.seats_used) || 0, member_count: Number(t.member_count ?? t.accounts) || 0, pending_joins: Number(t.pending_joins) || 0, locked_members: Number(t.locked_members) || 0, founder_codes_open: Number(t.founder_codes_open) || 0, no_ai: t.no_ai === true || t.plan?.id === "no-ai", accounts_required: t.accounts_required === true, root_enrolled: t.root_enrolled === true, ...(typeof t.admins_active === "number" ? { admins_active: t.admins_active } : {}), ...(typeof t.admin_devices === "number" ? { admin_devices: t.admin_devices } : {}), ...(typeof t.root_holders === "number" ? { root_holders: t.root_holders, root_packages: Number(t.root_packages) || 0 } : {}), ...(t.usage && typeof t.usage === "object" ? { usage: t.usage } : {}), ...extra });
/** 交接状态（D-316 占位）：已离开 / n 个事项未交接 / 已交接 / 不知道（没上报） */
export function handoverCell(m) {
  const left = departedAt(m);
  const x = handoverOf(m);
  if (left) return h("div", { class: "cell-2" }, stateCell("已离开团队", "neutral"), h("small", {}, fmt.date(left)));
  // 评审第三轮 U3：已离开（被移出 / 本人退出）的没上报计数时写“已离开团队”
  const gone = ((k) => k === "left" || k === "removed")(m?.disabled_kind ?? m?.acc?.disabled_kind);
  if (!x && gone) return h("span", { class: "cell-2" }, stateCell("已离开团队", "neutral"), h("small", {}, (m?.disabled_kind ?? m?.acc?.disabled_kind) === "left" ? "本人退出 · 交接计数未上报" : "被移出 · 交接计数未上报"));
  // 控制台评审 P2-8：在职成员没有交接这回事——没上报写“—”（原写“未上报”，读起来像缺了一项待办）；悬停仍说明计数来自成员电脑上报
  if (!x || x.unknown) return h("span", { class: "muted", title: "在职成员不用交接；交接计数由成员电脑上报（这位成员的电脑还没上报过，旧客户端或长期离线）" }, "—");
  return x.pending ? stateCell(`${x.pending} 个事项未交接`, "warn", `唯一负责人的团队共享事项 ${x.lead} 个，作为同步控制成员的 ${x.ctrl} 个`) : stateCell("没有未交接的事项", "ok");
}

// ─── 第 75 批（V49，A3）：客户活跃与留存——使用标签、一句话、“自某日起” ─────────────────
// 口径（本批缺省、待拍板，可改）：有效使用 = 网关用量账本里某人某北京时间日至少一行有效计量行（结果成功、上游真实用量、非中断、非内部租户）；
// 激活 = 注册后 7 日内首次有效使用；沉睡 14 天、长期不活跃 30 天、席位闲置与下滑按 50%。判定都在控制面，这里只管说法、色调与退化。
const isNum = (n) => n !== null && n !== undefined && n !== "" && Number.isFinite(Number(n));
/** 就近可见的口径说明（悬停 title 或小字） */
export const USE_DEF = "在用 = 当天至少一次由本人发起、真实模型成功作答的问答或任务；登录、挂着客户端不算";
export const ONLINE_DEF = "在线 = 客户端在跑、连得上云端（后台每 30 秒同步、每 2 分钟核对一次登录）；不表示在用";
/** 控制台评审 P1-3：四层口径写全（A3 §2.2）——登录、在线只用于客服与电脑巡检，不进活跃；在用是活跃；价值交付来自客户端上报 */
export const LOGIN_DEF = "登录 = 输入密码或验证码通过身份验证；只用于客服与安全核对，不进活跃";
export const VALUE_DEF = "价值交付 = 客户端上报的任务完成或成果交付（复核通过、导出）；只含次数，需新版客户端，旧版不上报";
export const LAYER_DEFS = [
  ["登录", LOGIN_DEF],
  ["在线", ONLINE_DEF],
  ["在用", USE_DEF],
  ["价值交付", VALUE_DEF],
];
/**
 * 可展开的“口径”说明（P1-3）：一段文字写全四层，总览“使用与留存”、规模区与留存表脚注共用（不各写各的）。
 * o.coverage：有就补一句“自某日起统计”；o.events = true 时补任务与交付数的起算说明。
 */
export function defsNote(o = {}) {
  const extra = [sinceLedger(o.coverage), o.events ? sinceEvents(o.coverage?.events_since ?? null) : null].filter(Boolean);
  return h(
    "details",
    { class: "defs" },
    h("summary", {}, "口径", h("small", {}, LAYER_DEFS.map(([k]) => k).join(" · "))),
    h("ul", { class: "defs-list" }, LAYER_DEFS.map(([k, v]) => h("li", {}, h("b", {}, k), h("span", {}, v.replace(/^[^=]*=\s*/, ""))))),
    extra.length ? h("p", { class: "defs-extra" }, extra.join("。")) : null,
  );
}
export const SESSION_SEEN_TIP = "客户端每 2 分钟核对一次，表示在线，不表示在用";
/** 人 / 成员的使用标签：[文字, 缺省色调]；控制面给了 tone 用它 */
export const PERSON_USE = { not_activated: ["未激活", "warn"], new: ["新激活", "accent"], dormant: ["沉睡", "warn"], declining: ["下滑", "warn"], habit: ["习惯形成", "ok"], occasional: ["偶尔使用", "neutral"] };
/** 每个标签对应的运营动作（A3 §4.1） */
export const PERSON_USE_ACT = {
  not_activated: "客服回访：还没在电脑上登录的，帮装客户端、登录；已登录的，带做第一次问答或示例任务",
  new: "关注第一个任务是否完成；第 2 周没回来就回访",
  dormant: "唤醒回访，问卡点（额度、效果、换电脑）",
  declining: "回访：是否遇到问题，或换了别的工具",
  habit: "无需动作；可作案例、邀请推荐",
  occasional: "低优先级，月度触达",
};
/** 客户（订阅）的使用标签 */
export const CUSTOMER_USE = { internal: ["内部", "neutral"], not_activated: ["未激活", "warn"], new: ["新激活", "accent"], dormant: ["沉睡", "warn"], declining: ["下滑", "warn"], stable: ["稳定使用", "ok"] };
const TONES = new Set(["ok", "warn", "danger", "info", "neutral", "accent"]);
const toneOf = (u, dflt) => (TONES.has(u?.tone) ? u.tone : dflt);
/** 人：标签文字与色调；沉睡满 30 天叫“长期不活跃”（danger） */
export function personUseLabel(u) {
  if (!u?.label) return null;
  const [text, tone] = PERSON_USE[u.label] ?? [String(u.label), "neutral"];
  return u.label === "dormant" && u.long_inactive ? ["长期不活跃", toneOf(u, "danger")] : [text, toneOf(u, tone)];
}
export const personUseBadge = (u) => ((l) => (l ? badge(l[0], l[1], PERSON_USE_ACT[u.label] ? `${PERSON_USE_ACT[u.label]}。${USE_DEF}` : USE_DEF) : null))(personUseLabel(u));
/** 附加小标“只用问答”：近 30 日有效使用 ≥ 3 天且全是问答 */
export const qaOnlyTag = (u) => (u?.qa_only ? h("span", { class: "kind-tag info", title: "近 30 日用过 3 天以上，全是问答、没用过任务：可引导试一个任务（任务才是价值主体）" }, "只用问答") : null);
/** 所在客户标了内部 / 测试：不进任何计数 */
export const internalTag = (u) => (u?.internal ? h("span", { class: "kind-tag neutral", title: "所在客户标了内部 / 测试：不计入活跃、激活、留存统计" }, "内部") : null);
const md = (iso) => (fmt.date(iso) === "—" ? "—" : fmt.date(iso).slice(5));
/** 几天前：有 days_idle 按北京时间日说（与标签同一口径）；没有就按时刻说 */
export const daysAgoText = (days, iso) => (isNum(days) ? (Number(days) <= 0 ? "今天" : Number(days) === 1 ? "昨天" : Number(days) < 45 ? `${Number(days)} 天前` : fmt.date(iso)) : iso ? fmt.ago(iso) : "—");
/**
 * 人 / 成员的一句话（列表副文，A3 §4.1）：“23 天没用（上次 11-10）”“已登录客户端，还没用过 AI”“近 4 周每周都在用，近 30 日 14 天”。
 * o.weekly = 近 12 周每周天数（用户详情才有），用来写“近 2 周每周 1 天，之前每周 4 天”；o.today = 接口给的北京时间今天。
 */
export function personUseLine(u, o = {}) {
  if (!u?.label) return null;
  const today = o.today ?? bjDay();
  const d30 = isNum(u.days_30) ? `近 30 日 ${Number(u.days_30)} 天` : null;
  switch (u.label) {
    case "not_activated": {
      const n = dayDiff(u.registered_at, today);
      const reg = n === null ? "" : n <= 0 ? "今天注册，" : `注册 ${n} 天，`;
      return u.not_activated_kind === "desktop_no_use" ? "已登录客户端，还没用过 AI" : u.not_activated_kind === "no_desktop" ? `${reg}还没在电脑上登录` : `${reg}还没用过 AI`;
    }
    case "new":
      return `${u.approx_first ? "约 " : ""}${md(u.first_effective_at)} 第一次使用${isNum(u.days_30) ? `，已用 ${Number(u.days_30)} 天` : ""}`;
    case "dormant":
      return isNum(u.days_idle) ? `${Number(u.days_idle)} 天没用（上次 ${md(u.last_effective_at)}）` : `很久没用（上次 ${md(u.last_effective_at)}）`;
    case "declining": {
      const w = Array.isArray(o.weekly) ? o.weekly.map((x) => Number(x) || 0) : null;
      if (w && w.length >= 6) {
        const k = w.length;
        const recent = (w[k - 1] + w[k - 2]) / 2;
        const before = (w[k - 3] + w[k - 4] + w[k - 5] + w[k - 6]) / 4;
        return `近 2 周每周 ${fmt.num(recent, 1)} 天，之前每周 ${fmt.num(before, 1)} 天`;
      }
      return [isNum(u.days_7) ? `近 7 日 ${Number(u.days_7)} 天` : null, d30, "比之前少"].filter(Boolean).join("，");
    }
    case "habit": {
      const wk = Array.isArray(u.weeks4) ? u.weeks4 : [];
      return [wk.length && wk.every(Boolean) ? "近 4 周每周都在用" : wk.length ? `近 4 周 ${wk.filter(Boolean).length} 周在用` : null, d30].filter(Boolean).join("，");
    }
    default:
      return d30 ?? "—";
  }
}
/** 客户：标签文字与色调 */
export const customerUseLabel = (u) => ((x) => (x ? [x[0], toneOf(u, x[1])] : null))(u?.label ? CUSTOMER_USE[u.label] ?? [String(u.label), "neutral"] : null);
/**
 * 客户的一句话（A3 §4.3）：团队“近 30 日 3/5 席在用”，个人版“近 30 日 12 天”；未激活“开通 5 天，还没有成员用过 AI”；沉睡“23 天没人用（上次 11-10）”。
 */
export function customerUseLine(u, t, o = {}) {
  if (!u?.label) return null;
  const today = o.today ?? bjDay();
  const personal = editionOf(t) === "personal";
  const seats = Number(t?.seats) || 0;
  const seatUse = !personal && isNum(u.active_seated_30d) && seats > 0 ? `近 30 日 ${Number(u.active_seated_30d)}/${seats} 席在用` : !personal && isNum(u.active_members_30d) ? `近 30 日 ${Number(u.active_members_30d)} 人在用` : null;
  const days = personal && isNum(u.days_30) ? `近 30 日 ${Number(u.days_30)} 天` : null;
  switch (u.label) {
    case "internal":
      return "内部 / 测试客户：不计入使用统计";
    case "not_activated": {
      const n = u.opened_at ? dayDiff(u.opened_at, today) : null;
      if (n === null) return personal ? "还没在电脑上登录，没用过 AI" : "还没在电脑上开通，没人用过 AI";
      return `${n <= 0 ? "今天开通" : `开通 ${n} 天`}，${personal ? "还没用过 AI" : "还没有成员用过 AI"}`;
    }
    case "dormant":
      return `${isNum(u.days_idle) ? `${Number(u.days_idle)} 天` : "很久"}${personal ? "没用" : "没人用"}（上次 ${md(u.last_effective_at)}）`;
    case "new":
      return [`${md(u.first_effective_at)} 第一次使用`, seatUse ?? (personal && isNum(u.days_30) ? `已用 ${Number(u.days_30)} 天` : null)].filter(Boolean).join("，");
    case "declining":
      return personal ? [days, "比之前少"].filter(Boolean).join("，") : `在用的人变少：近 7 日 ${fmt.int(u.active_members_7d)} 人 · 近 30 日 ${fmt.int(u.active_members_30d)} 人`;
    default:
      return seatUse ?? days ?? "—";
  }
}
/** “自某日起”：有效使用从用量账本启用之日起统计（更早的不可回填，不显示成 0） */
export const sinceLedger = (cov) => (cov?.ledger_since ? `有效使用自 ${cov.ledger_since} 起统计（用量账本启用之日）` : null);
/** 任务与交付数只来自新版客户端上报（历史不补报） */
export const sinceEvents = (since) => (since ? `任务与交付数自 ${since} 起（新版客户端上报）` : "任务与交付数来自客户端上报：还没收到过（旧版客户端不上报，或上报没送到云端）");
/** 客户的“使用”格：标签 + 续费风险 / 席位闲置小标 + 12 周小趋势；副文一句话；悬浮最近使用、首个有效使用日 */
export function customerUseCell(t, o = {}) {
  const u = t?.usage;
  if (!u?.label) return h("span", { class: "muted", title: "云端版本较旧：还没有使用统计" }, "—");
  const [text, tone] = customerUseLabel(u);
  const tip = [u.last_effective_at ? `最近使用 ${fmt.full(u.last_effective_at)}` : "还没有有效使用", u.first_effective_at ? `首个有效使用 ${fmt.date(u.first_effective_at)}` : null, sinceLedger(o.coverage), USE_DEF].filter(Boolean).join("；");
  const trend = u.label !== "internal" && u.label !== "not_activated" && Array.isArray(u.weekly_active) && u.weekly_active.length > 1 ? h("span", { class: "use-spark", title: `近 12 周${editionOf(t) === "personal" ? "每周使用天数" : "每周在用成员数"}：${u.weekly_active.map((x) => fmt.int(x)).join("、")}` }, sparkline(u.weekly_active, { width: 56, height: 16 })) : null;
  return h(
    "div",
    { class: "cell-2 use-cell", title: tip },
    h("span", { class: "use-line" }, badge(text, tone), u.renewal_risk ? h("span", { class: "kind-tag danger" }, "续费风险") : null, u.seats_idle ? h("span", { class: "kind-tag neutral" }, "席位闲置") : null, trend),
    h("small", {}, glue(customerUseLine(u, t, o))),
  );
}
/** 人 / 成员的“最近使用”格：从未使用写“从未使用”（不写 0 天）；悬浮里给最近登录 */
export function lastUseCell(u, o = {}) {
  const login = o.lastLogin === undefined ? null : `最近登录 ${o.lastLogin ? fmt.full(o.lastLogin) : "从未"}`;
  if (!u?.last_effective_at) return h("span", { class: "muted", title: [o.coverage?.ledger_since ? `自 ${o.coverage.ledger_since} 起没有有效使用` : "没有有效使用记录", login, USE_DEF].filter(Boolean).join("；") }, o.never ?? "从未使用");
  // 成员行（/activity 的 members）不带 days_idle：按北京时间日补算，与标签同一口径（不说“3 小时前”）
  const idle = isNum(u.days_idle) ? u.days_idle : dayDiff(u.last_effective_at, o.today ?? bjDay());
  return h("span", { title: [`最近使用 ${fmt.full(u.last_effective_at)}`, login, USE_DEF].filter(Boolean).join("；") }, daysAgoText(idle, u.last_effective_at));
}
/** 人 / 成员的“使用”格：标签 + 只用问答 + 4 个小圆点；副文一句话 */
export function personUseCell(u, o = {}) {
  if (!u?.label) return h("span", { class: "muted", title: "云端版本较旧：还没有使用统计" }, "—");
  return h(
    "div",
    { class: "cell-2 use-cell", title: o.title },
    h("span", { class: "use-line" }, personUseBadge(u), qaOnlyTag(u), internalTag(u), u.label === "not_activated" ? null : weekDots(u.weeks4)),
    h("small", {}, personUseLine(u, o)),
  );
}
/** 排序：要跟进的在前（长期不活跃、沉睡、未激活、下滑），习惯形成在后 */
export const personUseRank = (u) => (!u?.label ? 9 : u.label === "dormant" ? (u.long_inactive ? 0 : 1) : ({ not_activated: 2, declining: 3, new: 4, occasional: 5, habit: 6 })[u.label] ?? 7);
/**
 * 客户的使用类“要处理的事”（与控制面 /v1/ops/customers 的 needs 同一规则，契约二）：客户详情接口不带 needs，由 /activity 的 usage 在本页推。
 *   未激活（开通 ≥ 3 天、状态正常，count = 开通天数）、沉睡（count = 未活跃天数）、下滑（info）、席位闲置（info，count = 近 30 日在用持席人数）、
 *   续费风险（danger，count = 距到期天数，已到期为 0）；内部客户、已终止的不判。
 */
export function usageNeedsFrom(f, now = Date.now()) {
  const u = f?.usage;
  const out = [];
  if (!u?.label || u.internal || u.label === "internal" || f.status === "terminated") return out;
  const opened = u.opened_at ? dayDiff(u.opened_at, bjDay(now)) : null;
  if (u.label === "not_activated" && f.status === "active" && opened !== null && opened >= 3) out.push({ code: "not_activated", level: "warn", count: opened });
  if (u.label === "dormant") out.push({ code: "dormant", level: "warn", count: isNum(u.days_idle) ? Number(u.days_idle) : null });
  if (u.label === "declining") out.push({ code: "declining", level: "info", count: null });
  if (u.seats_idle) out.push({ code: "seats_idle", level: "info", count: isNum(u.active_seated_30d) ? Number(u.active_seated_30d) : null });
  if (u.renewal_risk) {
    const left = Date.parse(f.subscription_until) - now;
    out.push({ code: "renewal_risk", level: "danger", count: Number.isFinite(left) ? Math.max(0, Math.ceil(left / 86_400_000)) : null });
  }
  return out;
}

/**
 * 客户（第 74 批，V48 工作线戊，A9 §4.2～4.3）：客户 = 一份订阅（签约主体），三种版本——个人版 / 团队版 / 律所版。
 *   列表   一张表（不再分“团队客户 / 个人客户”两个页签）：版本筛选 + 状态筛选 + 搜索；表上方一排“要处理的事”
 *          （AI 已暂停、待开通、席位不够、电脑待批准、告警未确认、到期），点一下筛出对应客户。每一行都进客户详情（个人版也一样，
 *          客户详情里链接到这个人的用户详情；不再像第 72 批那样个人版行直接跳用户详情）。
 *          数据：GET /v1/ops/customers（第 74 批只读聚合：版本、负责人、要处理的事）；旧云端没有时退回 GET /v1/ops/tenants 并在本页推导。
 *          旧地址 ?kind=team|personal、?type=firm|personal|all、?filter=attention|pending|expiring|paused|closed 照认。
 *   开通   先选版本：个人版指到注册邀请码（自助注册即开通）；团队版 / 律所版填表开通（C-6：第 71 批删掉了 createTenant，这里补回）。
 *   详情   页头（名称 + 版本 + 状态；主按钮随状态）；页签：概览 / 成员与席位（团队、律所版）/ 电脑 / 用量 / 订阅与账单 / 操作记录。
 *          概览 = 要处理的事 + 四个关键数 + 摘要；“用量”只讲消耗，“订阅与账单”讲买了什么、付多少、怎么调（改套餐、续订、加量、上限、开通码、终止）。
 *          旧页签名 ?tab=people|plan|quota|bill|onboarding 照认（bill → 订阅与账单）。
 * 第 75 批（V49，A3 §4.3、§4.5）：客户活跃与留存——
 *   列表   新列“使用”（客户使用标签 + 一句话 + 12 周小趋势；悬浮最近使用、首个有效使用日）与“最近使用”（可排序，从未使用写“从未”）；
 *          “使用”筛选（全部 / 未激活 / 新激活 / 稳定使用 / 下滑 / 沉睡 / 席位闲置 / 续费风险，带计数，?use=）；信号排加续费风险 / 开通 3 天未用 / 沉睡
 *          （与首页同口径，?need=renewal|unused|dormant 直达；旧地址 ?filter=renewal_risk|inactive|dormant 照认）；内部 / 测试客户灰标“内部”。
 *          数据：客户行的 usage、internal（旧云端没有就不出这些，不显示成 0）。
 *   控制台评审第一轮 P0-1：“未激活”只有一个意思——从没有效使用（“使用”标签）。个人版还没在电脑上登录过（订阅状态 pending）改叫“待首次登录”；
 *          “需要关注”里开通满 3 天没人用过 AI 的一项叫“开通 3 天未用”。
 *   详情   概览“席位”格改“席位 · 在用”；新“成员使用”小表与上手漏斗（GET /v1/ops/tenants/{tid}/activity）；使用类“要处理的事”由 activity.usage 推（同控制面规则）；
 *          成员表“最近登录”改“最近使用”（悬浮最近登录）；订阅与账单的危险操作旁加“标为内部 / 测试客户”（PUT …/internal，复核 + 审计）。
 * 接口：GET /v1/ops/customers、GET /v1/ops/tenants、POST /v1/ops/tenants、GET /v1/ops/tenants/{tid}（hidden、join_requests、activation_codes）、
 *       GET …/{tid}/audit、…/invites、GET /v1/ops/accounts?tid、GET /v1/ops/people、GET /v1/ops/alerts，以及各写操作（权限与复核沿用控制面 RBAC）。
 */
import { contractPanel } from "./contracts.js";
import * as api from "../api.js";
import {
  accountBadge, alertList, can, canSupport, ctx, customerName, customerUseCell, daysAgoText, departedAt, deviceState, deviceTable, EDITION, editionOf, editionTag, factsOf, go, handoverCell, handoverOf, kindOf, lastUseCell, personUseBadge, personUseRank, qaOnlyTag, sinceEvents, sinceLedger, USE_DEF,
  LEAVE_ENABLE_TIP, LIMIT_SOURCE, NEED, NEED_GROUPS, needs, needsFrom, isNoAiPlan, isNoAiTenant, isTrialPlan, tipNeeds, todoNeeds, unpricedText, pageHead, PAUSED, pendingRow, periodText, ROLE, roleText, SEAT_NOTE, seatNote, inviteTable, setCrumbs, tenantBadge, unconfirmed,
  rootRiskOf, SINGLE_ADMIN_DEVICE_TIP, UNSEATED_TIP, wsStatus, wsStatusCell,
} from "../domain.js";
import {
  add, badge, btn, clear, confirmAction, copyBtn, dangerZone, dataTable, dot, emptyBlock, errorBlock, facts, fmt, glue, h, hbars, icon, lineSegs, load, loadingBlock, matches, metaLine, meter, mono, note, panel,
  periodBars, rowMenu, saveCsv, searchInput, segmented, settingRow, showSecret, signals, stateCell, tabBar, toast, trendChart, dayDiff, usedRatio, weekDots,
} from "../ui.js";

/** 电脑页签的状态筛选（第三轮 27：从提示进来只看待批准，待批准排最前） */
const DSTATUS = [
  ["", "全部", () => true],
  ["signed_in", "登录中", (d) => deviceState(d) === "signed_in"],
  ["signed_out", "已退出登录", (d) => deviceState(d) === "signed_out"],
  ["pending", "待批准登录", (d) => deviceState(d) === "pending"],
  // 第 72 批（D-304）：团队里还没经管理员确认、不能接收团队共享事项的电脑（电脑行 issuer = account_ca）
  ["confirm", "待确认共享", (d) => unconfirmed(d)],
  ["revoked", "已移除", (d) => deviceState(d) === "revoked"],
];
const st = { dstatus: "", edition: "", status: "", need: "", use: "", q: "", table: { sort: "_rank", asc: true }, tab: "overview", tabTid: null, pq: "", pstatus: "", memberTable: { sort: "name", asc: true }, devTable: { sort: "state", asc: true }, acctTable: {}, sel: new Set() };
const DAY = 86_400_000;

/** 一个人有效的团队身份（个人版行“另在 N 个团队”） */
export const activeTeamsOf = (p) => (p?.workspaces ?? []).filter((w) => kindOf(w) === "team" && w.status !== "disabled");
/** 个人版：第 72 批起取显式字段 kind；旧云端给 personal（第 71 批 I-1）；都没给时按“自助注册且只有 1 个账号”近似 */
export const isPersonal = (t) => (t?.kind === "personal" || t?.kind === "team" ? t.kind === "personal" : typeof t?.personal === "boolean" ? t.personal : t?.created_via === "self" && Number(t?.accounts) <= 1);
/**
 * 第 72 批（验收 Q-5）：成员数、未占席只算有效身份——被移出 / 停用的成员不算“成员”，也不算“未占席”。
 * member_count 由云端按有效身份给（旧云端没有时退回 accounts）。
 */
export const activeMembersOf = (t) => Number(t.member_count ?? t.accounts) || 0;
const removedOf = (t) => Number(t.members_removed) || 0;
export const unseatedOf = (t) => Math.max(0, activeMembersOf(t) - (Number(t.seats_used) || 0));
const daysLeft = (t) => (t.subscription_until ? Math.ceil((Date.parse(t.subscription_until) - Date.now()) / DAY) : null);
const VIA = { ops: "运营开通", self: "自助注册", founder_code: "开通码", team_exit: "离所工作室" };
/** 第 74 批（D-329）：离开团队时云端开的个人工作室（created_via = team_exit）；没领到试用的是内置“无 AI 额度”套餐 */
export const isExitStudio = (t) => t?.created_via === "team_exit";
export const isNoAi = (t) => isNoAiTenant(t);

/**
 * 客户状态（评审 R1：一套词）：主状态只讲订阅所处的阶段——正常 / 待开通（团队、律所版还没完成开通）/ 待首次登录（个人版还没在电脑上登录过；
 * 控制台评审第一轮 P0-1：原叫“未激活”，与“使用”标签的“未激活 = 从没有效使用”撞名，改名）/
 * AI 已暂停 / 已到期 / 已终止；“要处理”不是一种状态，而是“有 warn / danger 级的事”（todoNeeds，与客户详情同一判定），
 * 由次行原因（橙字）与行首橙条表达，状态筛选另给一项“要处理”。
 */
export function customerState(t) {
  const todo = todoNeeds(t);
  // 第 75 批：使用类的事（未激活、沉睡、续费风险……）照样算“要处理”（行橙条、状态筛选“要处理”），但原因写在“使用”列，不占状态列的次行
  const own = todo.filter((x) => !NEED[x.code]?.usage);
  // 第 74 批 FX10（M2）：“只有一台管理员电脑”只在客户详情标出，不占列表的次行
  // 控制台评审 P0-1：个人版“待首次登录”本身就说了还没在电脑上登录过，次行不再重复
  const tips = tipNeeds(t).filter((x) => x.code !== "expiring" && x.code !== "single_admin_device" && !NEED[x.code]?.usage && !(x.code === "first_login_pending" && kindOf(t) === "personal"));
  const why = (x) => (x ? NEED[x.code].text(x.count ?? 0, t) : null);
  const more = own.length > 1 ? ` 等 ${own.length} 项` : "";
  const warn = todo.length > 0;
  // 第 75 批（A3 §4.3）：危险级的事（续费风险、没有管理员）与暂停一起排最前
  const first = todo.some((x) => x.level === "danger") ? 0 : 1;
  // 第 74 批（D-329，评审 S1）：没有 AI 额度的（离所工作室没领到试用）优先于暂停 / 到期 / 待首次登录——统一中性的“无 AI 额度”（终止除外）；
  // 新开的离所工作室在本人首次在电脑上登录前是 pending，这正是默认状态。no_ai 是 info 级，不计入要处理
  if (isNoAi(t) && t.status !== "terminated") return { text: "无 AI 额度", tone: "neutral", sub: [isExitStudio(t) ? "离所工作室" : null, t.status === "pending" ? "还没在电脑上登录过" : null, "要用 AI 须改为付费套餐"].filter(Boolean).join(" · "), warn, rank: warn ? first : 7 };
  const life =
    t.status === "terminated" ? ["已终止", "neutral", 9]
    : t.status === "expired" ? ["已到期", "warn", 2]
    : t.paused ? ["AI 已暂停", "danger", 0]
    : t.status === "pending" ? (kindOf(t) === "personal" ? ["待首次登录", "neutral", 6] : ["待开通", "info", 3])
    : ["正常", "ok", 5];
  const sub = t.status === "terminated" ? null : t.paused && !own.some((x) => x.code !== "paused") ? PAUSED[t.paused] ?? "额度用完或到上限" : t.status === "expired" ? "AI 不可用，续订后恢复" : own.length ? why(own.find((x) => x.code !== "paused" && x.code !== "expired") ?? own[0]) + more : warn ? null : why(tips[0]);
  return { text: life[0], tone: life[1], sub, warn, rank: warn ? Math.min(life[2], first) : life[2] };
}
const stateOf = (t) => ((s) => h("div", { class: "cell-2" }, stateCell(s.text, s.tone), s.sub ? h("small", { class: s.warn ? "tone-text-warn" : "", title: s.sub }, s.sub) : null))(customerState(t));
/** 兼容旧调用（用户详情等）：只给主状态格 */
export const tenantState = (t) => ((s) => stateCell(s.text, s.tone))(customerState({ ...t, needs: t.needs ?? needsFrom(factsOf(t)) }));

/** 状态筛选：订阅阶段（与行状态同名同计数）+ 横切的“要处理” */
const STATUS = [
  ["", "全部", () => true],
  ["todo", "要处理", (t) => todoNeeds(t).length > 0],
  ["ok", "正常", (t) => customerState(t).text === "正常" && !todoNeeds(t).length],
  ["pending", "待开通", (t) => customerState(t).text === "待开通"],
  // 控制台评审第一轮 P0-1：原键 inactive（“未激活”）改为 first_login（“待首次登录”）；旧地址 ?status=inactive 由 STATUS_ALIAS 照认
  ["first_login", "待首次登录", (t) => customerState(t).text === "待首次登录"],
  // 评审 S1：无 AI 额度（离所工作室没领到试用）单独一片，与行状态同名同计数
  ["noai", "无 AI 额度", (t) => customerState(t).text === "无 AI 额度"],
  ["closed", "已到期 / 终止", (t) => t.status === "expired" || t.status === "terminated"],
];
/** 旧状态键（只为兼容旧地址） */
const STATUS_ALIAS = { inactive: "first_login" };
/** 旧地址 ?filter= → 新筛选；第 75 批加首页使用类待办的直达（与首页同口径：按“要处理的事”的类别筛）。inactive 只为兼容旧地址（首页已改用 ?need=unused） */
const FILTER_ALIAS = { attention: ["status", "todo"], pending: ["status", "pending"], expiring: ["need", "expiring"], paused: ["need", "paused"], closed: ["status", "closed"], all: ["status", ""], inactive: ["need", "unused"], not_activated: ["need", "unused"], dormant: ["need", "dormant"], renewal_risk: ["need", "renewal"], renewal: ["need", "renewal"] };
/**
 * 第 75 批（A3 §4.3）：“使用”筛选（按客户使用标签；席位闲置、续费风险是附加标记）。计数按当前版本。
 * 与上面一排信号的区别：信号是“要处理的事”（如“开通 3 天未用”只算开通满 3 天、状态正常的），这里是标签本身。
 */
const USE_FILTERS = [
  ["", "全部", () => true],
  ["not_activated", "未激活", (u) => u?.label === "not_activated"],
  ["new", "新激活", (u) => u?.label === "new"],
  ["stable", "稳定使用", (u) => u?.label === "stable"],
  ["declining", "下滑", (u) => u?.label === "declining"],
  ["dormant", "沉睡", (u) => u?.label === "dormant"],
  ["seats_idle", "席位闲置", (u) => u?.seats_idle === true],
  ["renewal_risk", "续费风险", (u) => u?.renewal_risk === true],
];
const USE_RANK = { not_activated: 2, dormant: 1, declining: 3, new: 5, stable: 6, internal: 9 };
const useRank = (u) => (!u?.label ? 10 : u.renewal_risk ? 0 : u.seats_idle && u.label === "stable" ? 4 : USE_RANK[u.label] ?? 8);
/** “最近使用”的排序值：有用过按时刻；从未使用按开通天数（开通越久越靠后）；没有使用数据（旧云端）为空 */
const lastUseValue = (t) => (!t.usage ? null : t.usage.last_effective_at ? Date.parse(t.usage.last_effective_at) || 0 : -1 - (dayDiff(t.usage.opened_at ?? t.created_at) ?? 0));
const isInternal = (t) => t?.internal === true || t?.usage?.internal === true || t?.usage?.label === "internal";
/** 信号计数：“待开通”与状态筛选“待开通”同一判定（团队 / 律所版还没完成开通）；其余按要处理的事的类别（到期含提示级的 30 天内到期） */
const hasNeed = (t, group) => (group === "activation" ? customerState(t).text === "待开通" : (t.needs ?? []).some((n) => NEED[n.code]?.group === group));
/** “团队版 + 律所版”（旧“团队客户”页签、?type=team 的含义）：不在版本分段里，作为一枚可清除的筛选小标 */
const editionMatch = (t) => (!st.edition ? true : st.edition === "org" ? editionOf(t) !== "personal" : editionOf(t) === st.edition);
/** 筛选写进地址（刷新、后退保留）；从侧栏进来（地址不带任何筛选）则回到全部 */
const syncUrl = () => {
  const q = new URLSearchParams();
  if (st.edition) q.set("edition", st.edition);
  if (st.status) q.set("status", st.status);
  if (st.need) q.set("need", st.need);
  if (st.use) q.set("use", st.use);
  if (st.q) q.set("q", st.q);
  history.replaceState(null, "", `#/ops/tenants${q.size ? `?${q}` : ""}`);
};

export function render(page, r) {
  if (r.arg) return renderDetail(page, r.arg, r.params);
  // 筛选只认地址：从侧栏进来（不带筛选）就是全部；总览、计费等处带着筛选进来就只按地址筛（评审 O3：筛选不再黏住）
  Object.assign(st, { edition: "", status: "", need: "", use: "", q: r.params.q ?? "" });
  // 旧地址：?kind=team|personal、?type=team|firm|personal|all → 团队客户页签 = 团队版 + 律所版（org）
  const k = r.params.edition ?? ({ personal: "personal", team: "org", firm: "org", all: "" })[r.params.kind ?? r.params.type];
  if (k !== undefined) st.edition = EDITION[k] || k === "org" ? k : "";
  if (r.params.status !== undefined) ((s) => (st.status = STATUS.some(([id]) => id === s) ? s : ""))(STATUS_ALIAS[r.params.status] ?? r.params.status);
  if (r.params.filter && FILTER_ALIAS[r.params.filter]) {
    const [key, v] = FILTER_ALIAS[r.params.filter];
    st.need = key === "need" ? v : "";
    st.status = key === "status" ? v : "";
  }
  if (r.params.need !== undefined) st.need = NEED_GROUPS.some(([g]) => g === r.params.need) ? r.params.need : "";
  if (r.params.use !== undefined) st.use = USE_FILTERS.some(([id]) => id === r.params.use) ? r.params.use : "";
  const box = h("div", { class: "stack" });
  page.append(
    pageHead("客户", "每家客户是一份订阅：个人版是一个人，团队版、律所版是一个组织", btn("开通客户", () => createCustomer(), { kind: "primary", icon: icon("plus"), disabled: !can("tenant.manage"), title: needs("tenant.manage") })),
    box,
  );
  load(box, () => loadCustomers(), (d) => drawList(box, d), "正在读取客户…");
}

/** 客户行：新云端 /v1/ops/customers；旧云端退回 /v1/ops/tenants（+ 用户列表补个人版的姓名），本页推“要处理的事” */
async function loadCustomers() {
  try {
    const d = await api.get("/v1/ops/customers");
    return { rows: d.customers ?? [], hidden: new Set(d.hidden ?? []), legacy: false, coverage: d.summary?.usage?.coverage ?? null };
  } catch (e) {
    if (e?.code !== "not_ready") throw e;
  }
  const [d, people] = await Promise.all([api.get("/v1/ops/tenants"), personsByTid()]);
  const rows = (d.tenants ?? []).map((t) => {
    const p = people.get(t.tid);
    return { ...t, edition_kind: editionOf(t), contact: p ? { aid: p.aid, person: p.aid, name: p.name, phone_masked: p.phone_masked ?? null } : null, needs: needsFrom(factsOf(t)) };
  });
  return { rows, hidden: new Set(d.hidden ?? []), legacy: true };
}
/**
 * 个人版的“这个人”（旧云端降级用）：GET /v1/ops/people（account.read）里各人的个人空间 → {tid: 人}。没有权限时为空。
 * 每页 50 人，先读第 1 页，再并行读其余页（至多 20 页）。
 */
async function loadPeople() {
  if (!can("account.read")) return [];
  const all = [];
  try {
    const first = await api.get("/v1/ops/people", { page: 1 });
    all.push(...(first.people ?? []));
    const pages = Math.min(20, Number(first.pages) || 1);
    for (const r of await Promise.all(Array.from({ length: pages - 1 }, (_, i) => api.get("/v1/ops/people", { page: i + 2 }).catch(() => null)))) all.push(...(r?.people ?? []));
  } catch {
    /* 没有 account.read 或旧云端 */
  }
  return all;
}
async function personsByTid() {
  const map = new Map();
  for (const p of await loadPeople()) for (const w of p.workspaces ?? []) if (kindOf(w) === "personal") map.set(w.tid, p);
  return map;
}

/** 成员 · 席位格（个人版不讲席位） */
function seatCell(t) {
  if (editionOf(t) === "personal") return h("span", { class: "muted", title: "个人版不讲席位" }, "—");
  const n = unseatedOf(t);
  const sn = seatNote(n, t.seats, t.seats_used);
  // 控制台评分第一轮 P3-8（第 76 批）：与额度条副行同一写法——“·”并进后一段，段间只留一个空格作折点，折行时行尾不再挂“·”
  const segs = [`已用 ${fmt.int(t.seats_used)} / 共 ${fmt.int(t.seats)} 席`, sn?.full ? `${n} 人用不了 AI` : null, removedOf(t) ? `另有 ${fmt.int(removedOf(t))} 人已离开` : null].filter(Boolean);
  return h(
    "div",
    { class: "cell-2", title: sn ? `${SEAT_NOTE}。${sn.text}` : SEAT_NOTE },
    h("b", {}, `${fmt.int(activeMembersOf(t))} 人`),
    h("small", { class: ["seat-line", sn?.full && "tone-text-warn"] }, lineSegs(segs)),
  );
}
/** 客户格：名称 + 版本；第二行个人版写脱敏手机号，团队 / 律所版写负责人 */
function customerCell(t) {
  const personal = editionOf(t) === "personal";
  const c = t.contact;
  const sub = personal ? c?.phone_masked ?? (c ? "未绑定手机号" : "个人空间") : c ? `负责人 ${c.name}` : t.status === "pending" && t.created_via === "ops" ? "负责人还没开通" : "还没有管理员";
  // 第 74 批（D-329）：离所工作室单独标出（离开团队时云端为他开的个人工作室；没领到试用的没有 AI 额度）
  const exit = isExitStudio(t) ? h("span", { class: ["ed-tag", "ed-exit"], title: isNoAi(t) ? "离开团队时云端为他开的个人工作室；他领过试用或注册不开放，没有 AI 额度" : "离开团队时云端为他开的个人工作室（带试用）" }, "离所工作室") : null;
  // 第 75 批：内部 / 测试客户灰标（使用不计入活跃、激活、留存统计，计费照常）
  const internal = isInternal(t) ? h("span", { class: "ed-tag ed-personal", title: "内部 / 测试客户：使用不计入活跃、激活、留存统计，计费照常" }, "内部") : null;
  return h("div", { class: "cell-2" }, h("b", { class: "name-line", title: [`客户编号 ${t.tid}`, t.plan ? `套餐 ${t.plan.label ?? t.plan.id}` : null].filter(Boolean).join(" · ") }, customerName(t), editionTag(t), exit, internal), h("small", {}, sub));
}

function drawList(box, d) {
  const rows = d.rows;
  ctx.tenants = rows.map((t) => ({ tid: t.tid, name: t.name ?? t.tid, kind: kindOf(t), edition: t.edition }));
  const sigBox = h("div");
  const tools = h("div", { class: "toolbar" });
  const tableBox = h("div");
  const count = h("span", { class: "toolbar-count" });
  const ofEdition = () => rows.filter(editionMatch);
  // 搜索框只建一次（重画工具条时不重建，输入不丢焦点）
  const search = searchInput({ placeholder: "名称、姓名或手机号后四位", value: st.q, onInput: (v) => ((st.q = v), syncUrl(), redraw()) });
  const segBox = h("span", { class: "toolbar-group" });
  // 第 75 批：客户行带 usage 才出使用类信号、“使用”筛选与两列（旧云端没有使用数据，不显示成 0）
  const usageAware = rows.some((t) => t.usage && typeof t.usage === "object");
  const groups = NEED_GROUPS.filter((g) => !g[4] || usageAware);
  const chipBox = h("span");
  tools.append(search, segBox, chipBox, h("span", { class: "spacer" }), count);
  const redraw = () => {
    const base = ofEdition();
    const sf = STATUS.find(([id]) => id === st.status)?.[2] ?? (() => true);
    const uf = USE_FILTERS.find(([id]) => id === st.use)?.[2] ?? (() => true);
    const list = base.filter((t) => sf(t) && (!st.need || hasNeed(t, st.need)) && (!st.use || !usageAware || uf(t.usage)) && matches(st.q, t.name, customerName(t), t.tid, t.plan?.label, t.contact?.name, t.contact?.phone_masked));
    // ① 需要关注：一排信号（按当前版本计数；0 退灰）；点一下筛出、再点取消。“待开通”与状态筛选“待开通”同一判定
    clear(
      sigBox,
      h(
        "div",
        { class: "need-strip" },
        h("div", { class: "need-strip-head" }, h("b", {}, "需要关注"), h("span", { class: "muted small" }, st.edition && EDITION[st.edition] ? `${EDITION[st.edition].label} · 点一项筛出对应客户` : "点一项筛出对应客户")),
        signals(groups.map(([g, label, tone, hint]) => ({ label, count: base.filter((t) => hasNeed(t, g)).length, tone, hint, zeroHint: "没有", title: st.need === g ? "再点一次取消筛选" : `只看“${label}”的客户`, onClick: () => ((st.need = st.need === g ? "" : g), syncUrl(), redraw()) }))),
      ),
    );
    sigBox.querySelectorAll(".signal").forEach((el, i) => el.classList.toggle("active", st.need === groups[i]?.[0]));
    // ② 工具条：版本、状态（计数与行状态同名同口径）；信号筛选与“团队版 + 律所版”写成可清除的小标
    clear(
      segBox,
      h("span", { class: "tool-field" }, h("span", { class: "seg-label" }, "版本"), segmented([{ id: "", label: "全部", count: rows.length }, ...Object.entries(EDITION).map(([id, e]) => ({ id, label: e.label, count: rows.filter((t) => editionOf(t) === id).length }))], st.edition, (v) => ((st.edition = v), syncUrl(), redraw()), "版本")),
      h("span", { class: "tool-field" }, h("span", { class: "seg-label" }, "状态"), segmented(STATUS.map(([id, label, fn]) => ({ id, label, count: base.filter(fn).length })), st.status, (v) => ((st.status = v), syncUrl(), redraw()), "状态")),
      usageAware ? h("span", { class: "tool-field", title: USE_DEF }, h("span", { class: "seg-label" }, "使用"), segmented(USE_FILTERS.map(([id, label, fn]) => ({ id, label, count: id ? base.filter((t) => fn(t.usage)).length : base.length })), st.use, (v) => ((st.use = v), syncUrl(), redraw()), "使用")) : null,
    );
    clear(
      chipBox,
      st.edition === "org" ? h("button", { type: "button", class: "filter-chip", title: "清除这个筛选", onclick: () => ((st.edition = ""), syncUrl(), redraw()) }, "只看：团队版和律所版", icon("close")) : null,
      st.need ? h("button", { type: "button", class: "filter-chip", title: "清除这个筛选", onclick: () => ((st.need = ""), syncUrl(), redraw()) }, `只看：${NEED_GROUPS.find(([g]) => g === st.need)?.[1] ?? st.need}`, icon("close")) : null,
    );
    clear(count, `${list.length === rows.length ? "共" : `${list.length} /`} ${rows.length} 家`);
    clear(
      tableBox,
      dataTable({
        state: st.table,
        rows: list,
        onRow: (t) => go(`tenants/${encodeURIComponent(t.tid)}`),
        empty: rows.length
          ? h("div", { class: "empty-cta" }, "没有符合条件的客户", btn("清除筛选", () => ((st.status = ""), (st.need = ""), (st.use = ""), (st.q = ""), (st.edition = ""), (search.value = ""), syncUrl(), redraw()), { size: "sm", kind: "ghost" }))
          : "还没有客户：团队版、律所版由运营开通；个人版在律师自助注册后自动出现。",
        rowClass: (t) => ((s) => (s.tone === "danger" ? "danger-row" : s.warn ? "flagged" : t.status === "terminated" ? "dim" : ""))(customerState(t)),
        caption: "客户",
        // 控制台评审第一轮 P0-2：1440 宽整表放得下（不横向滚动）；≤ 1180 宽允许容器内滚动，首列冻结、行尾“⋯”并进“客户”格
        foldActions: true,
        columns: [
          { key: "name", label: "客户", class: "col-customer", value: (t) => customerName(t), render: customerCell },
          { key: "_rank", label: "状态", class: "col-state col-state-list", value: (t) => customerState(t).rank * 1000 - (Number(t.used_ratio) || 0), render: stateOf },
          // P0-2：“使用”的一句话可折行（col-use），不把整表撑宽
          usageAware ? { key: "_use", label: "使用", class: "col-use", title: `${USE_DEF}；团队写近 30 日在用的持席成员 / 已购席位，个人版写近 30 日用了几天`, value: (t) => useRank(t.usage), render: (t) => customerUseCell(t, { coverage: d.coverage }) } : null,
          usageAware
            ? {
                key: "_last",
                label: "最近使用",
                class: "nowrap",
                title: "任一成员最近一次有效使用；从未使用的按开通天数排",
                value: lastUseValue,
                // P0-2：一行“昨天 / 3 天前”，日期放悬停；P2-12：从未使用写“从未使用”（与用户列表同一个说法）
                render: (t) => (!t.usage ? h("span", { class: "muted" }, "—") : t.usage.last_effective_at ? h("span", { title: `最近使用 ${fmt.full(t.usage.last_effective_at)}${t.usage.first_effective_at ? `；首个有效使用 ${fmt.date(t.usage.first_effective_at)}` : ""}` }, daysAgoText(t.usage.days_idle, t.usage.last_effective_at)) : h("span", { class: "muted", title: [d.coverage?.ledger_since ? `自 ${d.coverage.ledger_since} 起没有有效使用` : "还没有有效使用", t.usage.opened_at ? `开通于 ${fmt.date(t.usage.opened_at)}` : null].filter(Boolean).join("；") }, "从未使用")),
              }
            : null,
          // P0-2：套餐列 ≤ 1366 宽收起（opt-lg；客户格悬停写套餐），给“使用”“最近使用”让位
          { key: "plan", label: "套餐", class: "nowrap opt opt-lg", value: (t) => t.plan?.label ?? "", render: (t) => t.plan?.label ?? t.plan?.id ?? "—" },
          { key: "seats", label: "成员 · 席位", class: "col-seats", title: SEAT_NOTE, value: (t) => (editionOf(t) === "personal" ? -1 : activeMembersOf(t)), render: seatCell },
          { key: "used_ratio", label: "本期额度", value: (t) => Number(t.used_ratio) || 0, class: "col-meter col-quota", render: (t) => (isNoAi(t) ? h("span", { class: "muted", title: "内置“无 AI 额度”套餐：没有额度，不收费" }, "无额度") : meter({ ratio: t.used_ratio, used: t.used, total: t.total, unit: t.unit, resetsAt: t.period?.resets_at, inflight: t.in_flight_ratio, capPct: t.cap_pct, paused: t.paused, compact: true, noRemain: true })) },
          {
            key: "subscription_until",
            label: "到期",
            class: "nowrap",
            value: (t) => (t.subscription_until ? Date.parse(t.subscription_until) : null),
            // 评审（K1）：橙色只给 7 天内到期的；控制台评审 P0-2：列里只写日期，“14 天后”放悬停——只有 7 天内到期、已过期才另起一行（橙字）
            render: (t) =>
              ((left) => {
                const live = left !== null && t.status !== "terminated";
                const rel = !live ? null : left < 0 ? `已过期 ${-left} 天` : left === 0 ? "今天到期" : `${left} 天后到期`;
                return h("div", { class: "cell-2", title: rel ?? undefined }, fmt.date(t.subscription_until), live && left <= 7 ? h("small", { class: "tone-text-warn" }, left < 0 ? `已过期 ${-left} 天` : left === 0 ? "今天到期" : `${left} 天后`) : null);
              })(daysLeft(t)),
          },
          {
            key: "_act",
            label: "",
            sortable: false,
            class: "act",
            render: (t) =>
              rowMenu([
                { label: "打开客户详情", onClick: () => go(`tenants/${encodeURIComponent(t.tid)}`) },
                t.contact?.person && editionOf(t) === "personal" ? { label: "打开用户详情（这个人）", onClick: () => go(`people/${encodeURIComponent(t.contact.person)}`) } : null,
                editionOf(t) !== "personal" ? { label: "成员与席位", onClick: () => go(`tenants/${encodeURIComponent(t.tid)}?tab=members`) } : null,
                { label: "续订…", onClick: () => renew(t, () => ctx.reload()), disabled: !can("tenant.manage") || t.status === "terminated", title: needs("tenant.manage") },
                { label: "加量…", onClick: () => boost(t, () => ctx.reload()), disabled: !can("quota.manage") || t.status === "terminated", title: needs("quota.manage") },
                { label: "复制客户编号", onClick: () => navigator.clipboard?.writeText(t.tid).then(() => toast("已复制"), () => toast(t.tid, "info")) },
              ], { aria: `操作：${customerName(t)}` }),
          },
        ].filter(Boolean),
      }),
    );
  };
  clear(box, sigBox, tools, tableBox, d.legacy ? note("云端版本较旧：“要处理的事”按客户列表在本页推算，不含待批准电脑与锁定成员；也还没有使用统计。") : usageAware ? note([USE_DEF, sinceLedger(d.coverage)].filter(Boolean).join("。")) : null);
  redraw();
}

async function planOptions() {
  try {
    const r = await api.get("/v1/ops/plans");
    return { options: (r.plans ?? []).map((p) => [p.id, `${p.label ?? p.id}${p.seat_price_cny ? ` · ¥${p.seat_price_cny}/席` : ""}`]), def: r.default_plan ?? r.plans?.[0]?.id, plans: r.plans ?? [] };
  } catch {
    return { options: [], def: "", plans: [] };
  }
}
/** 套餐适用范围（契约 §1 PlanSpec.audience，缺省 any）：个人版只列个人 / 通用套餐，团队、律所版只列团队 / 通用套餐 */
const plansFor = (plans, personal) => plans.filter((p) => !p.audience || p.audience === "any" || p.audience === (personal ? "personal" : "team"));
// 评审 R2：没设席位单价的套餐写“席位单价未设”（不是试用期）；真正的试用套餐才写“试用期不计费”
const planNote = (p) => [p.seat_price_cny ? `¥${p.seat_price_cny} / 席 / 月` : isTrialPlan(p) ? "试用期不计费" : "席位单价未设", p.quota_unit === "cny" ? `每席 ${fmt.cny(p.seat_quota, 0)} 额度` : null].filter(Boolean).join(" · ");

/**
 * 开通客户（第 74 批修 C-6）：先选版本。个人版不用运营代开（律师自助注册即开通，要试用就发注册邀请码）；团队版、律所版填表开通，
 * 开通后要由开通专员发创始开通码（与客户运营职责分离），负责人在客户端“使用开通码”即完成开通。
 */
async function createCustomer() {
  const v = await confirmAction({
    title: "开通客户",
    wide: true,
    lead: h("p", { class: "muted" }, "先选版本。三种版本都在同一张客户表里管理。"),
    fields: [
      {
        name: "edition",
        label: "版本",
        type: "radio",
        class: "radio-cards",
        options: [
          ["team", "团队版", "多名成员共用一份额度，按席位计费；开通后发创始开通码给负责人"],
          ["firm", "律所版", "同团队版；团队共享规则须两位管理员签（门限 2），适合较大的律所"],
          ["personal", "个人版", "一个人用：律师自助注册即开通，不用运营代开"],
        ],
        value: "team",
      },
    ],
    confirmLabel: "下一步",
  });
  if (!v) return;
  if (v.edition === "personal") {
    const go2 = await confirmAction({
      title: "开通个人版",
      lead: h("div", { class: "stack-sm" }, h("p", {}, "个人版由律师在客户端或网页自助注册，注册即开通试用，不需要运营代开。"), h("p", { class: "muted" }, "注册策略为“仅凭码注册”时，给他发一张注册邀请码即可。")),
      confirmLabel: "去发注册邀请码",
    });
    if (go2) go("registration/invites");
    return;
  }
  return createTenant(v.edition);
}
/** 客户编号建议值：ten_ + 6 位小写字母数字（可改；开通后不可改，也是成员编号的一部分，不要写姓名拼音） */
const suggestTid = () => `ten_c${Date.now().toString(36).slice(-4)}${Math.floor(Math.random() * 36 * 36).toString(36).padStart(2, "0")}`;
export async function createTenant(edition) {
  const { plans, def } = await planOptions();
  const list = plansFor(plans, false).filter((p) => p.id !== "trial");
  const firm = edition === "firm";
  const r = await confirmAction({
    title: firm ? "开通律所版" : "开通团队版",
    wide: true,
    lead: h("p", { class: "muted" }, "开通后状态为“待开通”，订阅从今天起算；负责人用开通码在客户端登录页“使用开通码”即完成开通。"),
    fields: [
      { name: "name", label: firm ? "律所名称" : "团队名称", required: true, maxlength: 40, placeholder: firm ? "如 某某律师事务所" : "如 某某律师团队" },
      list.length
        ? { name: "plan", label: "套餐", type: "radio", class: "radio-cards", options: list.map((p) => [p.id, p.label ?? p.id, planNote(p)]), value: list.some((p) => p.id === def) ? def : list[0].id }
        : { name: "plan", label: "套餐编号", value: "standard", hint: "套餐目录读不到：手填套餐编号" },
      { name: "seats", label: "席位数", type: "number", min: 1, max: 10000, value: firm ? 10 : 5, required: true, hint: "席位 = 能用 AI 的名额；之后可以改" },
      { name: "subscription_days", label: "订阅天数", type: "number", min: 1, max: 3650, value: 365, required: true },
      { name: "tid", label: "客户编号", required: true, value: suggestTid(), hint: "ten_ 开头，小写字母、数字、下划线或连字符；开通后不可改，会出现在成员与电脑编号里，不要写姓名拼音" },
      { name: "accounts_required", label: "要求账号登录", type: "checkbox", value: true, hint: "开：电脑须有有效的账号登录才能用 AI（停用账号、退出登录约 15 秒内生效）" },
    ],
    // 评审 R8：逐字段校验（标红 + 聚焦第一个错的字段）
    validate: (x) =>
      [
        x.name !== "" && String(x.name ?? "").trim().length < 2 ? { field: "name", message: "名称至少 2 个字" } : null,
        x.seats !== null && !(Number.isInteger(x.seats) && x.seats >= 1 && x.seats <= 10000) ? { field: "seats", message: "席位数须为 1–10000 的整数" } : null,
        x.subscription_days !== null && !(Number.isInteger(x.subscription_days) && x.subscription_days >= 1 && x.subscription_days <= 3650) ? { field: "subscription_days", message: "订阅天数须为 1–3650 的整数" } : null,
        x.tid !== "" && !/^ten_[a-z0-9_-]{2,40}$/.test(x.tid) ? { field: "tid", message: "须为 ten_ 加 2–40 位小写字母、数字、下划线或连字符" } : null,
      ].filter(Boolean),
    note: "下一步：开通专员在这家客户的“订阅与账单 → 开通”里发创始开通码。",
    confirmLabel: firm ? "开通律所版" : "开通团队版",
    run: (x) => api.post("/v1/ops/tenants", { tid: x.tid, name: x.name.trim(), plan: x.plan || undefined, seats: x.seats, subscription_days: x.subscription_days, edition, accounts_required: x.accounts_required }),
  });
  if (r) {
    toast(`已开通：${r.tenant?.name ?? ""}`);
    ctx.tenants = null;
    go(`tenants/${encodeURIComponent(r.tenant?.tid ?? "")}?tab=subscription`);
  }
}

// ─── 详情 ──────────────────────────────────────────────────────────
const TABS = [
  ["overview", "概览"],
  ["members", "成员与席位"],
  ["devices", "电脑"],
  ["usage", "用量"],
  ["subscription", "订阅与账单"],
  ["log", "操作记录"],
];
/** 旧页签名（第 71 批的 people / plan，更早的 quota / bill / onboarding；计费页与旧书签带的 ?tab=）照认；第 74 批账单并入“订阅与账单” */
const TAB_ALIAS = { people: "members", quota: "subscription", plan: "subscription", bill: "subscription", onboarding: "subscription" };
/** 个人版没有成员与席位（一个人） */
const TEAM_ONLY_TABS = new Set(["members"]);

/** 开通码状态 → [中文, 色调] */
const actExpired = (a) => Number.isFinite(Date.parse(a.expires_at ?? "")) && Date.parse(a.expires_at) <= Date.now();
const actOpen = (a) => ["open", "pending", "claimed"].includes(a.status) && !actExpired(a);
function actStatus(a, t) {
  // 订阅已终止 / 已到期：没用过的码也开不了通（第 74 批评审 R4 之前终止的客户，码没被作废，照实写“已失效”）
  if (t && (t.status === "terminated" || t.status === "expired") && ["open", "pending", "claimed"].includes(a.status) && !actExpired(a)) return ["已失效（订阅已终止）", "neutral"];
  if (a.status === "consumed" || a.status === "used") return ["已使用", "ok"];
  if (a.status === "revoked") return ["已作废", "neutral"];
  if (a.status === "expired" || actExpired(a)) return ["已过期", "neutral"];
  if (a.status === "claimed") return ["已领取，待完成开通", "info"];
  if (a.status === "open" || a.status === "pending") return ["待使用", "info"];
  return ["状态未知", "neutral"];
}

function renderDetail(page, tid, params) {
  const want = params.tab === "people" && params.view === "devices" ? "devices" : TAB_ALIAS[params.tab] ?? params.tab;
  if (st.tabTid !== tid) ((st.tab = "overview"), (st.tabTid = tid), st.sel.clear(), (st.pq = ""), (st.pstatus = ""), (st.dstatus = ""));
  if (want && TABS.some((t) => t[0] === want)) st.tab = want;
  if (params.dstatus !== undefined) st.dstatus = DSTATUS.some(([id]) => id === params.dstatus) ? params.dstatus : "";
  const head = h("div");
  const body = h("div", { class: "stack" });
  page.append(head, body);
  // 第 75 批（A3 §4.5）：同时读使用情况（/activity）；旧云端没有这个接口、或读不到时照旧（不出使用类的事、成员使用表与漏斗）
  const reload = () =>
    load(body, () => Promise.all([api.get(api.T(tid)), api.get(`${api.T(tid)}/activity`).catch(() => null)]), ([d, act]) => drawDetail(head, body, act && typeof act === "object" && act.usage ? { ...d, activity: act } : d, reload), "正在读取客户详情…");
  reload();
}

/** 详情接口 → 这家客户的“要处理的事”（与列表同一口径；详情接口有开通码与待批准入组，没有锁定数） */
const detailNeeds = (d) => needsFrom(factsOf(d.tenant ?? {}, { pending_joins: (d.join_requests ?? []).length, founder_codes_open: (d.activation_codes ?? []).filter(actOpen).length, ...(d.activity?.usage ? { usage: { ...d.activity.usage, internal: d.activity.internal === true || d.activity.usage.internal === true } } : {}) }));

function drawDetail(head, body, d, reload) {
  const t = { ...(d.tenant ?? {}) };
  // 第 75 批：使用摘要与内部标记取 /activity（详情接口的 tenant 不带 usage）
  if (d.activity?.usage) t.usage = d.activity.usage;
  if (typeof d.activity?.internal === "boolean" && typeof t.internal !== "boolean") t.internal = d.activity.internal;
  t.needs = detailNeeds(d);
  const hidden = new Set(d.hidden ?? []);
  const personal = editionOf(t) === "personal";
  const person = (d.members ?? []).find((m) => m.aid) ?? null;
  const s = customerState(t);
  const pendingOps = t.status === "pending" && t.created_via === "ops";
  const openCodes = (d.activation_codes ?? []).filter(actOpen).length;
  setCrumbs([["客户", "ops/tenants"], [personal ? customerName({ ...t, contact: person }) : t.name ?? t.tid]]);
  const tabs = TABS.filter(([id]) => !(personal && TEAM_ONLY_TABS.has(id)));
  if (!tabs.some(([id]) => id === st.tab)) st.tab = "overview";
  const setTab = (id, dstatus, anchor) => {
    st.tab = id;
    if (dstatus !== undefined) st.dstatus = dstatus;
    history.replaceState(null, "", `#/ops/tenants/${encodeURIComponent(t.tid)}?tab=${id}`);
    drawActions();
    drawTabs();
    drawPane();
    // 第 74 批 FX10（M9）：“要处理的事”直达页签里的某一栏（如“开通”）——滚到那一栏
    if (anchor) requestAnimationFrame(() => pane.querySelector(`[data-anchor="${anchor}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
  };
  /**
   * 页头写操作（评审 R3 + O5 / O11 建议）：
   *   - 主按钮随状态：运营开通的待开通客户 → 发开通码（开通专员）/ 查看开通进度；其余 → 续订；个人版最常做的是加量，主按钮是加量；
   *   - 在“订阅与账单”页签，改套餐、续订、加量都在订阅卡里——页头只留“更多”，不再同屏两套入口（待开通的“查看开通进度”是自链接，也不出）；
   *   - 没有权限的写操作不出（不再一排置灰按钮）；一个写权限都没有时页头标“只读”。
   */
  const canWrite = ["tenant.manage", "quota.manage", "activation.issue", "tenant.terminate"].some(can);
  const live = t.status !== "terminated";
  const actionsBox = h("div", { class: "btn-row" });
  const drawActions = () => {
    const onSub = st.tab === "subscription";
    const renewBtn = (kind) => (can("tenant.manage") && live ? btn("续订…", () => renew(t, reload), { kind }) : null);
    const planBtn = can("tenant.manage") && live ? btn(personal ? "改套餐…" : "改套餐或席位…", () => changePlan(t, reload, d)) : null;
    const boostBtn = (kind) => (can("quota.manage") && live ? btn("加量…", () => boost(t, reload), { kind }) : null);
    // 评审 S2：无 AI 额度的客户没有额度可加——主按钮是“改套餐…”，不出“加量…”
    const noAi = isNoAi(t);
    const primary = pendingOps
      ? can("activation.issue") ? btn(openCodes ? "重发开通码…" : "发开通码…", () => issueFounder(t, reload), { kind: "primary" }) : onSub ? null : btn("查看开通进度", () => setTab("subscription"), { kind: "primary", title: openCodes ? "开通码已发，等负责人开通" : "开通码由开通专员发（与客户运营职责分离）" })
      : onSub ? null : noAi ? (can("tenant.manage") && live ? btn(personal ? "改套餐…" : "改套餐或席位…", () => changePlan(t, reload, d), { kind: "primary" }) : null) : personal ? boostBtn("primary") : renewBtn("primary");
    const extra = onSub || noAi ? [] : personal ? [] : [planBtn, boostBtn()];
    clear(
      actionsBox,
      canWrite ? null : badge("只读", "neutral", "你的角色只能查看这家客户；改动请找客户运营"),
      primary,
      extra,
      rowMenu([
        pendingOps && !onSub && can("tenant.manage") && live ? { label: "续订…", onClick: () => renew(t, reload) } : null,
        personal && !onSub && can("tenant.manage") && live ? { label: "续订…", onClick: () => renew(t, reload) } : null,
        personal && !onSub && !noAi && can("tenant.manage") && live ? { label: "改套餐…", onClick: () => changePlan(t, reload, d) } : null,
        !pendingOps && !t.root_enrolled && t.created_via === "ops" && live && can("activation.issue") ? { label: "发创始开通码…", onClick: () => issueFounder(t, reload) } : null,
        personal && person?.aid ? { label: "打开用户详情（这个人）", onClick: () => go(`people/${encodeURIComponent(person.aid)}`) } : null,
        { label: "复制客户编号", onClick: () => navigator.clipboard?.writeText(t.tid).then(() => toast("已复制"), () => toast(t.tid, "info")) },
        can("tenant.terminate") && live ? { label: "终止订阅…", danger: true, onClick: () => setTab("subscription") } : null,
      ], { label: "更多", aria: "更多操作" }),
    );
  };
  drawActions();
  const seatsText = personal ? "个人版" : `${fmt.int(t.seats)} 席`;
  clear(
    head,
    h(
      "div",
      { class: "stack" },
      pageHead(
        // 评审 O5：页头标签只表订阅阶段（正常 / 待开通 / 待首次登录 / AI 已暂停 / 已到期 / 已终止）；待办在“要处理的事”里
        h("span", { class: "title-row" }, personal ? customerName({ ...t, contact: person }) : t.name ?? t.tid, editionTag(t), badge(s.text, { ok: "ok", warn: "warn", danger: "danger", info: "info", neutral: "neutral" }[s.tone]), isInternal(t) ? h("span", { class: "ed-tag ed-personal", title: "内部 / 测试客户：使用不计入活跃、激活、留存统计，计费照常（在“订阅与账单 → 危险操作”里改）" }, "内部") : null),
        metaLine(`${t.plan?.label ?? "—"}套餐 · ${seatsText}`, `${VIA[t.created_via] ?? "开通"}于 ${fmt.date(t.created_at)}`, h("span", { class: "tid", title: "客户编号（点复制）" }, mono(t.tid), h("button", { type: "button", class: "icon-btn xs", "aria-label": "复制客户编号", onclick: () => navigator.clipboard?.writeText(t.tid).then(() => toast("已复制"), () => toast(t.tid, "info")) }, icon("copy")))),
        actionsBox,
      ),
    ),
  );
  const tabBox = h("div");
  const liveDevs = (d.devices ?? []).filter((x) => deviceState(x) !== "revoked");
  const drawTabs = () => clear(tabBox, tabBar(tabs.map(([id, label]) => ({ id, label, count: id === "members" ? t.member_count ?? (d.members ?? []).filter((m) => m.aid).length : id === "devices" ? liveDevs.length + (d.join_requests ?? []).length : undefined })), st.tab, (id) => setTab(id)));
  const pane = h("div", { class: "stack" });
  const drawPane = () => {
    clear(pane);
    const fn = { overview: paneOverview, members: paneMembers, devices: paneDevices, usage: paneUsage, subscription: paneSubscription, log: paneLog }[st.tab];
    fn(pane, { ...d, tenant: t }, reload, { setTab, personal, person, hidden });
  };
  clear(body, tabBox, pane);
  drawTabs();
  drawPane();
}

// ─── 写操作（页头与页签共用） ───────────────────────────────────────
async function changePlan(t, reload, d) {
  // 第 72 批（契约 §1 PlanSpec.audience）：只列适用于这类客户的套餐（缺省 any）
  const plans = plansFor((await planOptions()).plans, editionOf(t) === "personal");
  const unseated = unseatedOf(t);
  const cur = plans.find((p) => p.id === t.plan?.id);
  const fee = (p, seats) => (p?.seat_price_cny ? fmt.cny(Number(p.seat_price_cny) * seats) : null);
  const need = Number(t.seats_used || 0) + unseated;
  const r = await confirmAction({
    title: "改套餐或席位",
    lead: h(
      "div",
      { class: "stack-sm" },
      h("p", {}, `${t.name ?? t.tid} · 当前 ${t.plan?.label ?? "—"}，${fmt.int(t.seats)} 席（在用 ${fmt.int(t.seats_used)}）${fee(cur, t.seats) ? `，月费 ${fee(cur, t.seats)}` : ""}`),
      plans.length && plans.every((p) => !p.seat_price_cny) ? h("p", { class: "muted small" }, "这些套餐还没有设席位单价：席位费按 0 计（在“套餐”里设单价）。") : null,
      unseated && !isPersonal(t) ? ((sn) => (sn.full ? h("p", { class: "tone-text-warn" }, `${sn.text}：改为 ${need} 席可让所有成员使用 AI${fee(cur, need) ? `（按当前套餐月费 ${fee(cur, need)}）` : ""}。`) : h("p", { class: "muted" }, `${sn.text}。`)))(seatNote(unseated, t.seats, t.seats_used)) : null,
    ),
    fields: [
      plans.length
        ? { name: "plan", label: "套餐", type: "radio", options: plans.map((p) => [p.id, p.label ?? p.id, p.seat_price_cny ? `¥${p.seat_price_cny} / 席 / 月${fee(p, t.seats) ? ` · ${fmt.int(t.seats)} 席月费 ${fee(p, t.seats)}` : ""}` : undefined]), value: t.plan?.id }
        : { name: "plan", label: "套餐编号", value: t.plan?.id ?? "" },
      isPersonal(t) ? null : { name: "seats", label: "席位数", type: "number", min: 1, value: t.seats, hint: `不得少于在用席位（${fmt.int(t.seats_used)}）${unseated ? `；改为 ${need} 席可让所有成员使用 AI` : ""}` },
    ].filter(Boolean),
    consequences: ["本期额度即刻按新套餐 × 席位重算（已用量不变，百分比随之变化）；", "席位费从本期起按新价计入账单。"],
    confirmLabel: "保存",
    run: (v) => api.post(`${api.T(t.tid)}/plan`, { ...(v.plan && v.plan !== t.plan?.id ? { plan: v.plan } : {}), ...(v.seats !== null && v.seats !== undefined && v.seats !== t.seats ? { seats: v.seats } : {}) }),
  });
  if (r) (toast("已更新套餐与席位"), reload());
}
/** 有合同的客户：加量按合同单价计，一份 = 一个席位一个月额度的 10%；没有合同回 null */
const contractBoostFee = (t, bill, pct) => (bill?.contract ? (pct / 10) * (Number(t.seats) || 1) * Number(bill.boost_pack_cny ?? 0) : null);
async function boost(t, reload, pct, bill = null) {
  // 从列表进来时手里没有账单：先问一下有没有合同，加量费才不会写错
  if (!bill && editionOf(t) !== "personal" && can("billing.read")) {
    const c = (await api.get(`${api.T(t.tid)}/contract`).catch(() => null))?.contract;
    if (c) bill = { contract: c.no, boost_pack_cny: c.overage_per_10pct_cny };
  }
  if (bill?.contract && (bill.boost_pack_cny === null || bill.boost_pack_cny === undefined)) return void toast("合同没有写加量单价：请先在合同里补上，再加量", "error");
  const { plans } = await planOptions();
  const p = plans.find((x) => x.id === t.plan?.id);
  // 加量费 = 席位费 × 加量% × 套餐系数；本期可用额度 + 总额度 × 加量%（按金额计额度且有权限看金额时写出）
  const seatFee = p?.seat_price_cny ? Number(p.seat_price_cny) * (Number(t.seats) || 1) : null;
  const factor = Number(p?.boost_price_factor ?? 1) || 1;
  const priceOf = (x) => [contractBoostFee(t, bill, x) !== null ? `加量费 ${fmt.cny(contractBoostFee(t, bill, x))}` : seatFee !== null ? `加量费 ${fmt.cny((seatFee * x * factor) / 100)}` : null, t.unit === "cny" && Number.isFinite(Number(t.total)) ? `本期额度 +${fmt.cny((Number(t.total) * x) / 100)}` : null].filter(Boolean).join(" · ") || undefined;
  const r = await confirmAction({
    title: pct ? `加量 ${pct}%` : "加量",
    lead: h("p", {}, `${t.name ?? t.tid} 本期已加量 ${t.boost_pct ? `+${t.boost_pct}%` : "0"}。加量按本期总额度的百分比计，${bill?.contract ? "费用按合同单价计入结算单。" : seatFee !== null ? "费用计入本期账单。" : isTrialPlan(t.plan) ? "试用期不计费。" : "套餐席位单价未设，加量费按 0 计。"}`),
    fields: pct ? [] : [{ name: "pct", label: "加量", type: "radio", options: [25, 50, 100].map((x) => [String(x), `+${x}%`, priceOf(x)]), value: "25" }],
    consequences: [pct && priceOf(pct) ? `${priceOf(pct)}；` : "本期可用额度随之增加；", bill?.contract ? "加量费列进本结算期的结算单；加出来的额度下期自动失效。" : "加量费计入本期账单，下期自动失效。"],
    confirmLabel: "加量",
    run: (v) => api.post(`${api.T(t.tid)}/boost`, { pct: pct ?? Number(v.pct) }),
  });
  if (r) (toast("已加量"), reload());
}
async function renew(t, reload) {
  const r = await confirmAction({
    title: "续订",
    lead: h("p", {}, `${t.name ?? t.tid} · 当前到期 ${fmt.date(t.subscription_until)}`),
    fields: [{ name: "days", label: "续订天数", type: "number", min: 1, max: 3660, value: 365, required: true }],
    consequences: ["从当前到期日（已到期则从今天）往后顺延；许可重签。"],
    confirmLabel: "续订",
    run: (v) => api.post(`${api.T(t.tid)}/renew`, { days: v.days }),
  });
  if (r) (toast("已续订"), reload());
}
async function issueFounder(t, reload) {
  const r = await confirmAction({
    title: "发创始开通码",
    lead: h("p", {}, "给律所负责人：凭码注册即为律所创始管理员。码只显示一次。"),
    // 第 76 批：提示原写“小写字母、数字、点”，控制面只认小写字母、数字、下划线、连字符（填 zhang.wei 会被拒）——提示、示例与前端校验按控制面同一口径
    fields: [{ name: "member_slug", label: "成员标识（可空）", placeholder: "如 zhangwei", hint: "小写字母或数字开头，可含小写字母、数字、下划线、连字符，最长 48 位；空 = 负责人注册时自填" }],
    validate: (v) => (v.member_slug && !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(v.member_slug) ? { field: "member_slug", message: "成员标识只能用小写字母、数字、下划线、连字符，且以字母或数字开头（最长 48 位）" } : null),
    confirmLabel: "发码",
    run: (v) => api.post(`${api.T(t.tid)}/activation-codes`, v.member_slug ? { member_slug: v.member_slug } : {}),
  });
  if (r?.code) {
    await showSecret({ title: "创始开通码", secret: r.code, expiresAt: r.expires_at, note: `开通编号 ${r.activation_id ?? ""}` });
    reload();
  }
}

// ─── 概览（A9 §4.3：要处理的事 + 四个关键数 + 摘要） ────────────────
/**
 * 要处理的事：逐条一句话 + 下一步 + 直达动作；告警就地列出、可确认。按轻重排（暂停 > 要处理 > 提示）。
 * 只有提示（还没在电脑上登录过、30 天内到期、待结算）时收成一行安静的提示条，不占首屏重心；什么都没有就一行“没有要处理的事”。
 */
const LEVEL_RANK = { danger: 0, warn: 1, info: 2 };
function needsPanel(t, d, reload, o) {
  const u = d.usage ?? {};
  const list = (t.needs ?? []).filter((n) => NEED[n.code]).sort((a, b) => (LEVEL_RANK[a.level] ?? 3) - (LEVEL_RANK[b.level] ?? 3));
  const tabOf = (n) => ((m) => (m.tab && m.act && !(o.personal && TEAM_ONLY_TABS.has(m.tab)) ? m.tab : null))(NEED[n.code]);
  // 评审 O5：没有续订 / 加量权限的人，“去续订 / 去加量”改成“查看订阅”（点进去不再是一排置灰按钮）
  const actLabel = (n) => ((a) => ((a === "去续订" && !can("tenant.manage")) || (a === "去加量" && !can("quota.manage")) ? "查看订阅" : a))(NEED[n.code].act);
  const actOf = (n) => (tabOf(n) ? btn(actLabel(n), () => o.setTab(tabOf(n), NEED[n.code].dstatus, NEED[n.code].anchor), { size: "sm", ...(n.level === "danger" ? { kind: "primary" } : {}) }) : null);
  const textOf = (n) => NEED[n.code].text(n.count ?? 0, t);
  const hintOf = (n) => (typeof NEED[n.code].hint === "function" ? NEED[n.code].hint(t) : NEED[n.code].hint);
  const heavy = list.filter((n) => n.level !== "info");
  const light = list.filter((n) => n.level === "info");
  const lease = Number(u.unreconciled_leases) > 0 ? `${fmt.int(u.unreconciled_leases)} 份预留额度待结算（稍后自动结算）` : null;
  if (!heavy.length) {
    if (!light.length && !lease) return h("p", { class: "no-todo" }, stateCell("没有要处理的事", "ok"), h("span", { class: "muted small" }, o.personal ? "订阅正常，没有未确认的告警" : "订阅正常；席位、电脑、告警都没有待办"));
    return h(
      "div",
      { class: "tip-strip", role: "status" },
      stateCell("没有要处理的事", "ok"),
      // 控制台评审 P2-2：一项一句短话加直达动作；律所根单点的后果长说明只在“负责人”卡下写一次（原先这里再写一遍，1280 / 1024 宽下被截断）
      light.map((n) => h("span", { class: "tip-item", title: hintOf(n) }, dot("neutral"), textOf(n), tabOf(n) ? h("button", { type: "button", class: "link small", onclick: () => o.setTab(tabOf(n), NEED[n.code].dstatus, NEED[n.code].anchor) }, actLabel(n)) : null)),
      lease ? h("span", { class: "tip-item" }, dot("neutral"), lease) : null,
    );
  }
  const item = (n) => {
    const tone = n.level === "danger" ? "danger" : n.level === "warn" ? "warn" : "neutral";
    const extra = n.code === "alerts_open" ? h("div", { class: "need-alerts" }) : null;
    if (extra) load(extra, () => api.get("/v1/ops/alerts", { status: "open", limit: 500 }), (r) => extra.append(alertList((r.alerts ?? []).filter((a) => a.tid === t.tid), { onAck: reload, compact: true })), "正在读取告警…");
    return h("li", { class: ["todo-item", n.level === "info" && "quiet"] }, h("span", { class: `dot tone-${tone}`, "aria-hidden": "true" }), h("div", { class: "todo-text" }, h("b", {}, textOf(n)), h("small", { title: hintOf(n) }, hintOf(n)), extra), actOf(n) ? h("div", { class: "todo-act" }, actOf(n)) : null);
  };
  const items = list.map(item);
  if (lease) items.push(h("li", { class: "todo-item quiet" }, h("span", { class: "dot tone-neutral", "aria-hidden": "true" }), h("div", { class: "todo-text" }, h("b", {}, lease), h("small", {}, "有用量还没回报；不用处理"))));
  return panel("要处理的事", h("ul", { class: "todo" }, items), { class: "need-panel", tone: heavy.some((n) => n.level === "danger") ? "danger" : "warn", sub: `${heavy.length} 项要处理${light.length ? ` · ${light.length} 条提示` : ""}` });
}
/** 四个关键数：订阅、本期额度、席位（个人版为使用人）、电脑 */
function keyStats(t, d, o) {
  const left = daysLeft(t);
  const liveDevs = (d.devices ?? []).filter((x) => deviceState(x) !== "revoked");
  const on = liveDevs.filter((x) => deviceState(x) === "signed_in").length;
  const joins = (d.join_requests ?? []).length;
  const usedTone = t.paused || Number(t.used_ratio) >= 1 ? "danger" : Number(t.used_ratio) >= 0.8 ? "warn" : undefined;
  const unseated = unseatedOf(t);
  const sn = o.personal ? null : seatNote(unseated, t.seats, t.seats_used);
  const cell = (label, value, sub, tone, title) => h("div", { class: ["head-stat", "stat", tone && `tone-${tone}`], title }, h("span", { class: "stat-label" }, label), h("span", { class: "stat-value num" }, value), sub ? h("span", { class: "stat-sub" }, sub) : null);
  // 第 75 批（A3 §4.5）：“席位”格改“席位 · 在用”（5 席 · 近 30 日 3 人在用）；个人版“使用人”副文写“近 30 日 12 天”。没有 /activity（旧云端）照旧
  const act = d.activity ?? null;
  const su = act?.seat_use && typeof act.seat_use === "object" ? act.seat_use : null;
  const uu = act?.usage ?? null;
  const inUse30 = su && Number.isFinite(Number(su.active_30d)) ? Number(su.active_30d) : null;
  const personUse = !uu || isInternal(t) ? null : uu.label === "not_activated" ? "还没用过 AI" : Number.isFinite(Number(uu.days_30)) ? `近 30 日 ${fmt.int(uu.days_30)} 天` : null;
  return h(
    "div",
    { class: "head-stats" },
    // 评审 R9：值永远是日期；订阅阶段（待开通 / 待首次登录 / 已终止）写在副文
    cell("订阅到期", fmt.date(t.subscription_until), [t.status === "terminated" ? "已终止" : t.status === "pending" && !isNoAi(t) ? customerState(t).text : null, t.status === "terminated" || left === null ? null : left < 0 ? `已过期 ${-left} 天` : `还有 ${left} 天`, t.status === "terminated" ? null : `${t.plan?.label ?? "—"}套餐`].filter(Boolean).join(" · "), left !== null && left <= 7 && t.status !== "terminated" && !isNoAi(t) ? "warn" : undefined),
    isNoAi(t) ? cell("本期额度", "无额度", "不收费；要用 AI 须改为付费套餐") : cell("本期额度", fmt.pct(usedRatio({ ratio: t.used_ratio, used: t.used, total: t.total })), [t.used !== undefined && t.total !== undefined ? `${fmt.amount(t.used, t.unit)} / ${fmt.amount(t.total, t.unit)}` : null, t.forecast_exhaust_at ? `预计 ${fmt.date(t.forecast_exhaust_at).slice(5)} 用完` : fmt.resetLine(t.period?.resets_at)].filter(Boolean).join(" · "), usedTone),
    o.personal
      ? o.person?.aid && !o.hidden.has("accounts")
        ? h("button", { type: "button", class: "head-stat stat clickable", title: `打开这个人的用户详情：登录、电脑上限、他加入的团队${personUse ? `。${USE_DEF}` : ""}`, onclick: () => go(`people/${encodeURIComponent(o.person.aid)}`) }, h("span", { class: "stat-label" }, "使用人"), h("span", { class: "stat-value num" }, o.person.name ?? "—", icon("chevron")), h("span", { class: "stat-sub" }, personUse ?? o.person.email ?? "用户详情"))
        : cell("使用人", o.person?.name ?? "—", [o.hidden.has("accounts") ? "需要“查看账号”权限" : o.person ? null : "还没有账号", personUse].filter(Boolean).join(" · ") || null, undefined, personUse ? USE_DEF : undefined)
      : inUse30 !== null
        ? cell("席位 · 在用", `${fmt.int(su.seats ?? t.seats)} 席`, [`近 30 日 ${fmt.int(inUse30)} 人在用`, sn ? (sn.full ? `${unseated} 人占不到席位` : `${unseated} 人未占席`) : Number.isFinite(Number(su.assigned)) ? `已分配 ${fmt.int(su.assigned)}` : null].filter(Boolean).join(" · "), sn?.full ? "warn" : undefined, `${SEAT_NOTE}。“在用”只数占着席位的成员：${USE_DEF}`)
        : cell("席位", `${fmt.int(t.seats_used)} / ${fmt.int(t.seats)}`, sn ? (sn.full ? `${unseated} 人占不到席位，用不了 AI` : `${unseated} 人未占席 · 还有 ${sn.free} 个空席`) : `${fmt.int(activeMembersOf(t))} 人 · ${Math.max(0, Number(t.seats) - Number(t.seats_used))} 个空席`, sn?.full ? "warn" : undefined, SEAT_NOTE),
    cell("电脑", `${on} 台在线`, [`共登记 ${liveDevs.length} 台`, joins ? `${joins} 台待批准` : null].filter(Boolean).join(" · "), joins ? "warn" : undefined),
  );
}
/** 订阅摘要（右栏；改动都在“订阅与账单”） */
function subscriptionCard(t, o) {
  const e = editionOf(t);
  return panel(
    "订阅",
    facts([
      ["版本", h("span", { title: EDITION[e].tip }, EDITION[e].label)],
      ["套餐", `${t.plan?.label ?? "—"}${o.personal ? "" : ` · ${fmt.int(t.seats)} 席`}`],
      ["周期", periodText(t.period)],
      ["到期", fmt.date(t.subscription_until)],
      ["开通", `${VIA[t.created_via] ?? "开通"} · ${fmt.date(t.created_at)}`],
      o.personal ? null : ["新电脑", t.member_device_policy === "approve" ? "须团队管理员确认后才能登录" : "成员自己登录即可"],
      ["账号登录", t.accounts_required ? "须登录账号才能用 AI" : "不要求（旧方式）"],
      ["月度上限", t.cap_pct ? `${t.cap_pct}%（用到即暂停）` : "未设"],
      ["加量", t.boost_pct ? `本期 +${t.boost_pct}%` : "无"],
      Number(t.legacy_used_ratio) > 0 ? ["迁移前已用", `${fmt.pct(t.legacy_used_ratio)}（计费方式调整前本期已用，已计入）`] : null,
    ]),
    { actions: h("button", { type: "button", class: "link small", onclick: () => o.setTab("subscription") }, "订阅与账单", icon("chevron")) },
  );
}
/**
 * 第 74 批 FX10（M2）：管理员电脑（只读状态，只用控制面的电脑登记）——由律所根确认过的在用管理员电脑台数。
 * 第 75 批（V49，S-4）：另写律所根在几台电脑上、导出过几份恢复包（持根电脑上报的计数）；律所根单点时写明后果与该提醒客户做什么（rootRiskOf）。
 * 旧云端没给 admin_devices、或还没开通（律所根未登记）时不显示。
 */
const rootLine = (t) =>
  Number(t.root_holders) > 0 ? `在 ${fmt.int(t.root_holders)} 台电脑上 · ${Number(t.root_packages) > 0 ? `已导出 ${fmt.int(t.root_packages)} 份整机恢复包` : "未导出过整机恢复包"}` : "持有律所根的电脑还没上报（客户端较旧或没联网），备份情况未知";
const adminDevicesLine = (t) =>
  typeof t.admin_devices === "number" && t.root_enrolled
    ? h(
        "div",
        { class: "stack-sm", "data-anchor": "admin-devices" },
        facts([
          ["管理员电脑", h("span", { title: "由律所根确认过、没移除的管理员电脑（账号签发直接登记、还没被确认的不算）" }, `${fmt.int(t.admin_devices)} 台（律所根确认过）`)],
          ["律所根", h("span", { title: "持有律所根的电脑随同步上报（律所根签名证明）：在几台电脑上、导出过几份带律所根的整机恢复包；只有计数" }, rootLine(t))],
        ]),
        rootRiskOf(t) ? h("div", { class: ["banner", "info"], role: "note" }, icon("info"), h("span", { class: "spacer" }, SINGLE_ADMIN_DEVICE_TIP)) : null,
      )
    : null;
/** 团队、律所版：负责人（有效管理员，点进用户详情）。个人版的“使用人”在关键数里，点进用户详情 */
function peopleCard(d, o) {
  const t = d.tenant ?? {};
  if (o.hidden.has("accounts")) return panel("负责人", h("div", { class: "stack-sm" }, note("你的角色没有“查看账号”权限：这里不显示姓名与联系方式。"), adminDevicesLine(t)));
  const admins = (d.members ?? []).filter((m) => m.aid && m.role === "admin");
  return panel(
    "负责人",
    h(
      "div",
      { class: "stack-sm" },
      admins.length
        ? h("ul", { class: "mini-list" }, admins.map((m) => h("li", {}, h("span", { class: "avatar", "aria-hidden": "true" }, String(m.name || "?").slice(0, 1)), h("div", { class: "cell-2" }, h("b", {}, m.name ?? "—"), h("small", {}, m.email ?? "")), h("button", { type: "button", class: "link small", onclick: () => go(`people/${encodeURIComponent(m.aid)}`) }, "用户详情"))))
        : note(t.root_enrolled ? "已开通，但没有管理员账号：见“要处理的事”" : "还没有管理员：运营开通的客户在负责人用开通码开通后出现"),
      adminDevicesLine(t),
    ),
    { sub: `${admins.length} 位管理员` },
  );
}
function paneOverview(pane, d, reload, o) {
  const t = d.tenant ?? {};
  const u = d.usage ?? {};
  const daily = u.daily?.length && u.daily.some((x) => Number(x.used) > 0)
    ? trendChart({ labels: u.daily.map((x) => x.day), series: [{ name: `用量（${fmt.unit(u.unit)}）`, values: u.daily.map((x) => Number(x.used) || 0), kind: "bar" }], format: (v) => (u.unit === "cny" ? fmt.cny(v, 0) : fmt.tokens(v)), tick: (l) => l.slice(5), height: 168 })
    : emptyBlock(o.hidden.has("usage") ? "需要“查看用量”权限" : "近 30 天还没有用量", o.hidden.has("usage") ? null : t.status === "pending" ? "开通后第一次用 AI 起开始记" : null);
  const top = (u.by_account ?? []).filter((x) => Number(x.used) > 0).slice(0, 5);
  add(
    pane,
    needsPanel(t, d, reload, o),
    keyStats(t, d, o),
    h(
      "div",
      { class: "grid-2-1" },
      h(
        "div",
        { class: "stack" },
        panel("近 30 天用量", h("div", { class: "stack-sm" }, u.burst ? h("div", { class: "burst-line", title: `近 ${u.burst.hours} 小时内至多用本期总额度的一定比例，随时间逐步恢复` }, meter({ label: `近 ${u.burst.hours} 小时用量`, ratio: u.burst.used_ratio, resetText: "随时间逐步恢复" })) : null, daily), { sub: t.forecast_exhaust_at ? `按现在的速度，预计 ${fmt.date(t.forecast_exhaust_at)} 用完` : Number(t.used) > 0 || Number(t.used_ratio) > 0 ? "按现在的速度，本期内不会用完" : undefined, actions: h("button", { type: "button", class: "link small", onclick: () => o.setTab("usage") }, "全部用量", icon("chevron")) }),
        // 第 75 批（A3 §4.5）：有 /activity 时“成员使用”小表替代“用量最多的成员”（谁在用、谁没在用，比谁用得多更要紧）
        o.personal ? null : d.activity ? memberUsePanel(d, o) : panel("用量最多的成员", top.length ? hbars(top.map((x) => ({ label: x.name ?? (x.uid ? "未关联账号" : "—"), value: Number(x.used_ratio_of_firm) || 0, note: `${fmt.int(x.requests)} 次` })), { format: (v) => fmt.pct(v), max: 1 }) : emptyBlock("本期还没有成员用量"), { sub: "占本期额度" }),
      ),
      h("div", { class: "stack" }, funnelPanel(d, o), subscriptionCard(t, o), o.personal ? null : peopleCard(d, o)),
    ),
  );
}

/**
 * 第 75 批（A3 §4.5）：成员使用小表（GET /v1/ops/tenants/{tid}/activity 的 members）——成员、使用标签、近 30 日天数 + 4 周圆点、最近使用、
 * 近 30 日任务完成 / 成果交付（客户端没上报的写“—”并悬浮说明）。排序：长期不活跃、沉睡、未激活、下滑在前。行点开用户详情。
 * 底部一行：席位使用率（近 30 日在用持席成员 ÷ 已购席位）、已分配。没有“查看账号”权限时控制面不给姓名（hidden 含 accounts）。
 */
function memberUsePanel(d, o) {
  const a = d.activity ?? {};
  const noNames = new Set(a.hidden ?? []).has("accounts") || o.hidden.has("accounts");
  const rows = (a.members ?? []).slice().sort((x, y) => personUseRank(x) - personUseRank(y) || (Date.parse(y.last_effective_at ?? "") || 0) - (Date.parse(x.last_effective_at ?? "") || 0));
  const su = a.seat_use;
  const foot = su && Number(su.seats) > 0 ? `席位使用率 ${Number.isFinite(Number(su.ratio)) ? fmt.pct(su.ratio) : "—"}（近 30 日 ${fmt.int(su.active_30d)}/${fmt.int(su.seats)} 席在用），已分配 ${fmt.int(su.assigned)}/${fmt.int(su.seats)}` : null;
  const evTip = (m) => sinceEvents(m.events_since ?? a.coverage?.events_since ?? null);
  const evCell = (m, k) => (Number.isFinite(Number(m[k])) && m[k] !== null ? h("span", { class: "num", title: evTip(m) }, fmt.int(m[k])) : h("span", { class: "muted", title: `${evTip(m)}；这位成员的电脑还没上报，不是 0` }, "—"));
  return panel(
    "成员使用",
    rows.length
      ? h(
          "div",
          { class: "stack-sm" },
          dataTable({
            rows,
            onRow: (m) => (m.aid && !noNames ? go(`people/${encodeURIComponent(m.aid)}`) : null),
            columns: [
              { key: "name", label: "成员", value: (m) => m.name ?? "", render: (m) => h("div", { class: "cell-2" }, h("b", {}, noNames ? h("span", { class: "muted", title: "需要“查看账号”权限才显示姓名" }, "成员") : m.name ?? (m.no_account ? "未建账号" : "—")), h("small", {}, [m.role === "admin" ? "管理员" : "成员", m.seat ? null : "未占席", m.no_account ? "未建账号" : null].filter(Boolean).join(" · "))) },
              { key: "_use", label: "使用", title: USE_DEF, value: (m) => personUseRank(m), render: (m) => h("div", { class: "cell-2 use-cell" }, h("span", { class: "use-line" }, personUseBadge(m), qaOnlyTag(m), m.label === "not_activated" ? null : weekDots(m.weeks4)), h("small", {}, Number.isFinite(Number(m.days_30)) && m.days_30 !== null ? `近 30 日 ${fmt.int(m.days_30)} 天` : "—")) },
              { key: "last_effective_at", label: "最近使用", class: "nowrap", value: (m) => m.last_effective_at ?? "", render: (m) => lastUseCell(m, { coverage: a.coverage, today: a.today }) },
              { key: "tasks_done_30d", label: "任务完成", num: true, title: "近 30 日任务完成数（新版客户端上报）", value: (m) => m.tasks_done_30d ?? "", render: (m) => evCell(m, "tasks_done_30d") },
              { key: "deliveries_30d", label: "成果交付", num: true, title: "近 30 日成果交付（复核通过或导出）数（新版客户端上报）", value: (m) => m.deliveries_30d ?? "", render: (m) => evCell(m, "deliveries_30d") },
            ],
          }),
          h("p", { class: "muted small" }, [foot, sinceLedger(a.coverage)].filter(Boolean).join("。")),
        )
      : emptyBlock("还没有成员", "成员加入团队后出现"),
    { sub: noNames ? "需要“查看账号”权限才显示姓名" : "要跟进的在前", actions: h("button", { type: "button", class: "link small", onclick: () => o.setTab("members") }, "全部成员", icon("chevron")) },
  );
}
/** 上手漏斗：开通 → 负责人首次在电脑上登录 → 首次有效使用 → 首次任务完成 → 第二周再次使用（只在开通 30 天内，控制面不给就不出） */
const FUNNEL = [
  ["opened_at", "开通", null, null],
  ["admin_desktop_first_at", "负责人首次在电脑上登录", "desktop", "帮负责人装客户端、在电脑上登录"],
  ["effective_first_at", "首次有效使用", "effective", "带做第一次问答或示例任务"],
  ["task_done_first_at", "首次任务完成", "task", "引导试一个任务（审合同、起草文书），任务才是价值主体"],
  ["second_week_return_at", "第二周再次使用", "second_week", "第 2 周回访：问卡点（额度、效果、换电脑）"],
];
function funnelPanel(d, o) {
  const f = d.activity?.funnel;
  if (!f || typeof f !== "object") return null;
  const stuckAt = FUNNEL.findIndex((x) => x[2] && x[2] === f.stuck);
  const evNote = !d.activity?.coverage?.events_since ? "首次任务完成来自客户端上报：这家客户还没收到过（旧版客户端不上报，或上报没送到云端）" : null;
  // 控制面说“不知道”（task_known = false：本客户还没有电脑上报过使用统计）：这一步写“无数据”，不算卡住
  const taskUnknown = f.task_known === false;
  const allDone = FUNNEL.every(([k]) => !!f[k]);
  // 控制台评审 P1-6：第一个还没走到的步写“进行中”，后面的写“还没到”；前三步开通满 N 天（与“需要关注 · 开通 3 天未用”同一阈值，控制面给）
  // 还没走到才由控制面判“卡在这一步”，第二周回访按首次有效使用满 14 天
  const openAt = FUNNEL.findIndex(([k]) => !f[k]);
  const warnDays = Number.isFinite(f.stuck_after_days) ? f.stuck_after_days : 3;
  const going = (k) => (k === "second_week_return_at" ? "进行中 · 首次有效使用满 14 天还没回来才算卡住" : Number.isFinite(f.opened_days) ? `进行中 · ${f.opened_days === 0 ? "今天开通" : `开通 ${f.opened_days} 天`}，满 ${warnDays} 天还没走到才算卡住` : `进行中 · 开通满 ${warnDays} 天还没走到才算卡住`);
  return panel(
    "上手进度",
    h(
      "div",
      { class: "stack-sm" },
      h(
        "ol",
        { class: "funnel" },
        FUNNEL.map(([k, label, code, act], i) => {
          const at = f[k];
          const stuck = i === stuckAt;
          const label2 = o.personal && k === "admin_desktop_first_at" ? "首次在电脑上登录" : label;
          const unknown = k === "task_done_first_at" && !at && taskUnknown;
          const cur = !at && !stuck && !unknown && i === openAt;
          return h(
            "li",
            { class: ["funnel-step", at ? "done" : stuck ? "stuck" : cur ? "current" : "later"], title: k === "task_done_first_at" && !at && evNote ? evNote : undefined },
            h("span", { class: `dot tone-${at ? "ok" : stuck ? "warn" : cur ? "info" : "neutral"}`, "aria-hidden": "true" }),
            h("div", { class: "cell-2" }, h("b", {}, label2), h("small", {}, at ? fmt.date(at) : stuck ? `卡在这一步 · ${act}` : unknown ? "无数据 · 这家客户的电脑还没上报过使用统计" : cur ? going(k) : "还没到")),
          );
        }),
      ),
      allDone ? h("p", { class: "muted small" }, "上手顺利：五步都走完了") : null,
    ),
    { sub: "开通 30 天内显示", tone: f.stuck ? "warn" : undefined },
  );
}

function noAccounts(pane, d) {
  const t = d.tenant ?? {};
  pane.append(panel("成员与电脑", h("div", { class: "stack-sm" }, note("你的角色没有“查看账号”权限：只显示人数与席位，不显示姓名、手机号与电脑清单。"), facts([["成员", `${fmt.int(t.member_count ?? (d.members ?? []).length)} 人`], ["席位", `${fmt.int(t.seats_used)} 在用 / ${fmt.int(t.seats)}`], ["电脑", `${fmt.int(t.devices)} 台（未移除）`]]))));
}
// ─── 成员与席位（团队，D-306 第 2 条） ──────────────────────────────
function paneMembers(pane, d, reload) {
  if (new Set(d.hidden ?? []).has("accounts")) return noAccounts(pane, d);
  const box = h("div", { class: "stack-sm" });
  pane.append(box);
  // 评审（跨页 9）：团队身份的姓名取邀请上写的名字（契约设计）；运营视图在旁边写“本人：某某”，与用户列表对得上
  load(box, () => Promise.all([api.get("/v1/ops/accounts", { tid: d.tenant?.tid, limit: 200 }).catch(() => ({ accounts: [] })), loadPeople()]), ([r, people]) => drawMembers(box, d, r.accounts ?? [], reload, new Map(people.map((p) => [p.aid, p]))), "正在读取成员…");
}
function drawMembers(box, d, accs, reload, people = new Map()) {
  const t = d.tenant ?? {};
  const byAid = new Map(accs.map((a) => [a.aid, a]));
  const usage = new Map((d.usage?.by_account ?? []).filter((x) => x.aid).map((x) => [x.aid, x]));
  const joins = d.join_requests ?? [];
  const pendingOf = (aid) => joins.filter((j) => j.aid && j.aid === aid).length;
  const actBy = new Map((d.activity?.members ?? []).filter((x) => x.aid).map((x) => [x.aid, x]));
  const rows = (d.members ?? []).map((m) => ({ ...m, acc: m.aid ? byAid.get(m.aid) ?? null : null, use: m.aid ? usage.get(m.aid) ?? null : null, au: m.aid ? actBy.get(m.aid) ?? null : null, pend: m.aid ? pendingOf(m.aid) : 0, seated: !!(m.seat && !m.seat.revoked_at) }));
  const unseated = rows.filter((m) => m.aid && !m.seated && m.acc?.status !== "disabled").length;
  const free = Math.max(0, (Number(t.seats) || 0) - (Number(t.seats_used) || 0));
  const tools = h("div", { class: "toolbar" });
  const batch = h("div");
  const tableBox = h("div");
  const STATUS = [
    ["", "全部（含已移出）", () => true],
    ["active", "正常", (m) => m.acc?.status === "active" && !m.acc?.locked],
    ["locked", "已锁定", (m) => !!m.acc?.locked],
    ["disabled", "已停用 / 移出", (m) => m.acc?.status === "disabled"],
    ["unseated", "未占席", (m) => !!m.aid && !m.seated && m.acc?.status !== "disabled"],
  ];
  const drawBatch = () => {
    const ids = [...st.sel].filter((aid) => byAid.has(aid));
    clear(batch, ids.length ? h("div", { class: "batch-bar" }, h("b", {}, `已选 ${ids.length} 人`), btn("设电脑数上限…", () => batchLimit(ids, accs, reload), { size: "sm", disabled: !can("account.manage"), title: needs("account.manage") }), btn("全部退出登录…", () => batchSignout(ids, reload), { size: "sm", disabled: !canSupport(), title: canSupport() ? undefined : needs("account.support") }), btn("取消选择", () => (st.sel.clear(), draw()), { size: "sm", kind: "ghost" })) : null);
  };
  const statusOf = (m) => (!m.acc ? h("span", { class: "muted" }, "—") : m.acc.status === "disabled" ? wsStatusCell(m.acc) : m.acc.locked ? stateCell("已锁定", "warn", "登录失败次数过多，暂时锁定") : stateCell("正常", "ok"));
  const draw = () => {
    const f = STATUS.find((x) => x[0] === st.pstatus)?.[2] ?? (() => true);
    clear(
      tools,
      searchInput({ placeholder: "姓名、手机号、邮箱", value: st.pq, onInput: (v) => ((st.pq = v), drawTable()) }),
      h("span", { class: "tool-field" }, h("span", { class: "seg-label" }, "状态"), segmented(STATUS.map(([id, label, fn]) => ({ id, label, count: rows.filter(fn).length })), st.pstatus, (v) => ((st.pstatus = v), draw()), "状态")),
      h("span", { class: "spacer" }),
      // 评审 O6：本页签就看得到席位总数
      h("span", { class: ["seat-chip", free <= 0 && unseated ? "warn" : null], title: SEAT_NOTE }, `席位 ${fmt.int(t.seats_used)} / ${fmt.int(t.seats)}${free > 0 ? ` · ${free} 个空席` : " · 已满"}`),
      // 第 72 批（D-306 第 3 条）：代建成员只留这一个入口——运营代发团队邀请（POST /v1/ops/tenants/{tid}/invites，account.manage，C-9）
      btn("邀请成员…", () => inviteMember(t, reload), { kind: "primary", icon: icon("plus"), size: "sm", disabled: !can("account.manage") || isPersonal(t), title: isPersonal(t) ? "个人空间要先升级为团队" : needs("account.manage") }),
    );
    const drawTable = () => {
      drawBatch();
      const list = rows.filter((m) => f(m) && matches(st.pq, m.name, m.email, m.acc?.phone, m.member_slug));
      const selectable = list.filter((m) => m.aid);
      const allOn = selectable.length > 0 && selectable.every((m) => st.sel.has(m.aid));
      const headBox = h("input", { type: "checkbox", "aria-label": "全选", checked: allOn, disabled: !selectable.length, onchange: (ev) => { for (const m of selectable) ev.currentTarget.checked ? st.sel.add(m.aid) : st.sel.delete(m.aid); drawTable(); } });
      clear(
        tableBox,
        dataTable({
          state: st.memberTable,
          rows: list,
          onRow: (m) => m.aid && go(`people/${encodeURIComponent(m.aid)}`),
          empty: rows.length ? "没有符合条件的成员" : "还没有成员。点右上角“邀请成员”发团队邀请码，对方用自己的手机号登录后输入即可加入。",
          rowClass: (m) => (m.acc?.status === "disabled" ? "dim" : m.acc?.locked || m.pend ? "flagged" : ""),
          caption: "成员",
          // 控制台评审 P1-4：≤ 1180 宽首列冻结，选择框与行尾“⋯”并进“成员”格
          foldActions: true,
          columns: [
            { key: "_sel", label: headBox, sortable: false, class: "sel", render: (m) => (m.aid ? h("input", { type: "checkbox", "aria-label": `选择 ${m.name ?? m.email}`, checked: st.sel.has(m.aid), onchange: (ev) => (ev.currentTarget.checked ? st.sel.add(m.aid) : st.sel.delete(m.aid), drawTable()) }) : null) },
            { key: "name", label: "成员", value: (m) => m.name ?? "", render: (m) => (m.aid ? ((pr) => h("div", { class: "cell-2" }, h("b", {}, m.name ?? "—"), h("small", {}, [pr && pr.name && pr.name !== m.name ? `本人：${pr.name}` : null, m.acc?.phone, m.email].filter(Boolean).join(" · "))))(m.acc?.person ? people.get(m.acc.person) : null) : h("div", { class: "cell-2" }, h("b", { class: "muted" }, "未建账号的成员"), h("small", {}, m.seat ? `席位 ${m.seat.sid}` : "旧租户入组"))) },
            { key: "role", label: "角色", value: (m) => roleText(m.role) },
            { key: "status", label: "状态", value: (m) => (m.acc ? (m.acc.status === "disabled" ? 2 : m.acc.locked ? 1 : 0) : 3), render: statusOf },
            // 第 75 批（A3 §4.7）：“最近登录”改“最近使用”（有效使用，悬浮最近登录）；旧云端没有 /activity 时照旧写最近登录
            d.activity
              ? { key: "_last_use", label: "最近使用", title: USE_DEF, value: (m) => m.au?.last_effective_at ?? "", render: (m) => (m.aid ? lastUseCell(m.au, { lastLogin: m.acc ? m.acc.last_login_at ?? null : undefined, coverage: d.activity.coverage, today: d.activity.today }) : "—") }
              : { key: "last_login_at", label: "最近登录", value: (m) => m.acc?.last_login_at ?? "", render: (m) => (m.acc ? h("span", { title: fmt.full(m.acc.last_login_at) }, m.acc.last_login_at ? fmt.ago(m.acc.last_login_at) : "从未登录") : "—") },
            {
              key: "devices",
              label: "电脑",
              value: (m) => Number(m.acc?.devices_signed_in ?? m.devices) || 0,
              render: (m) => {
                if (!m.acc) return `${fmt.int(m.devices)} 台`;
                const on = m.acc.devices_signed_in ?? m.acc.devices;
                const full = Number(on) >= Number(m.acc.device_limit);
                return h("div", { class: "cell-2", title: `同时登录上限 ${fmt.int(m.acc.device_limit)} 台（${LIMIT_SOURCE[m.acc.device_limit_source] ?? "上限"}）；已登记 ${fmt.int(m.acc.devices)} 台` }, h("span", { class: full ? "tone-text-warn" : "" }, `${fmt.int(on)} 台在线 · 上限 ${fmt.int(m.acc.device_limit)}${full ? "（已满）" : ""}`), m.pend ? h("small", { class: "tone-text-warn" }, `${m.pend} 台待批准`) : null);
              },
            },
            { key: "seat", label: "席位", title: `${SEAT_NOTE}；${UNSEATED_TIP}`, value: (m) => (m.seated ? 1 : 0), render: (m) => (m.acc?.status === "disabled" && !m.seated ? h("span", { class: "muted" }, "—") : m.seated ? stateCell("已占席", "ok") : m.seat?.revoked_at ? stateCell(`已释放 ${fmt.date(m.seat.revoked_at)}`, "neutral", UNSEATED_TIP) : stateCell("未占席", "neutral", UNSEATED_TIP)) },
            { key: "use", label: "占本期额度", num: true, title: "本期用量 ÷ 本期总额度", value: (m) => Number(m.use?.used_ratio_of_firm) || 0, render: (m) => (m.use ? fmt.share(m.use.used_ratio_of_firm, m.use.used) : "0%") },
            // 第 74 批（D-313 / D-316 占位）：云端给了交接状态或“已离开”才出这一列；读不到不显示
            rows.some((m) => handoverOf(m) || departedAt(m)) ? { key: "handover", label: "交接", sortable: false, render: handoverCell } : null,
            { key: "_act", label: "", sortable: false, class: "act", render: (m) => rowMenu(memberOpsActions(t, m, reload), { aria: `操作：${m.name ?? m.email ?? "成员"}` }) },
          ].filter(Boolean),
        }),
      );
    };
    drawTable();
  };
  // 第 72 批（W-3）：团队邀请列表（GET /v1/ops/tenants/{tid}/invites，account.read，不含码）与撤回（account.manage）
  const invBox = h("div");
  // 第 74 批（A9 §3.1 ops-06）：席位紧张时在页内写清后果与去处（D-321 同一说法：没有席位 = 用不了 AI）
  const seatBanner = !unseated
    ? null
    : free > 0
      ? note(`${unseated} 位成员还没占席：第一次在电脑上用 AI 时自动占用（还有 ${free} 个空席）；也可以在行菜单里直接分配。`)
      : h("div", { class: "banner warn" }, icon("alert"), h("span", { class: "spacer" }, h("b", {}, `席位不够：${unseated} 位成员占不到席位，用不了 AI。`), "加席位，或把不用的席位释放出来。"), btn("改套餐或席位…", () => changePlan(t, reload, d), { size: "sm", disabled: !can("tenant.manage"), title: needs("tenant.manage") }));
  const activeNames = new Set(rows.filter((m) => m.aid && m.acc?.status !== "disabled").map((m) => m.name).filter(Boolean));
  clear(box, seatBanner, note("运营可代发邀请、改角色、移出成员，与团队管理员在“团队 · 成员”里做的是同一件事，都记审计。"), tools, batch, tableBox, panel("团队邀请", invBox, { flush: true, sub: "邀请码只在生成时显示一次；未接受的可以撤销" }));
  draw();
  load(invBox, () => api.get(`${api.T(t.tid)}/invites`), (r) => clear(invBox, inviteTable(r.invites ?? [], { onRevoke: (x) => revokeInviteOps(t, x, reload), revokeTitle: needs("account.manage"), memberNames: activeNames })), "正在读取邀请…");
}
async function revokeInviteOps(t, x, reload) {
  const ok = await confirmAction({ title: `撤销给${x.name}的邀请`, danger: true, lead: h("p", {}, `${t.name ?? t.tid} · ${roleText(x.role)}`), consequences: ["这个邀请码立即不能再用；", "已经加入的成员不受影响；记入这家客户的操作记录。"], confirmLabel: "撤销", run: () => api.post(`${api.T(t.tid)}/invites/${api.seg(x.id)}/revoke`) });
  if (ok) (toast("已撤销邀请"), reload());
}
/**
 * 成员行能做的事（运营；D-306 第 2 条）：打开用户详情、改角色、分配 / 释放席位、平台停用 / 启用、移出团队。
 * 改角色与移出走 POST /v1/ops/tenants/{tid}/members/{aid}/role|remove（account.manage；移出是危险操作要复核），约束同本所：最后一名管理员不能降级或移出。
 */
export function memberOpsActions(t, m, reload) {
  const acc = m.acc;
  const off = acc?.status === "disabled";
  return [
    m.aid ? { label: "打开用户详情", onClick: () => go(`people/${encodeURIComponent(m.aid)}`) } : null,
    m.pend ? { label: "查看待批准的电脑", onClick: () => go(`tenants/${encodeURIComponent(t.tid)}?tab=devices&dstatus=pending`) } : null,
    m.aid && !m.seated && !off ? { label: "分配席位…", onClick: () => assignSeatOps(t, m, reload), disabled: !can("device.revoke"), title: needs("device.revoke") } : null,
    m.seated ? { label: "释放席位…", danger: true, onClick: () => revokeSeat(t, m, reload), disabled: !can("device.revoke"), title: needs("device.revoke") } : null,
    acc && off ? { label: "启用…", onClick: () => enableMember(acc, reload), disabled: !canSupport() || wsStatus(acc) === "team" || wsStatus(acc) === "left", title: LEAVE_ENABLE_TIP[wsStatus(acc)] ?? (canSupport() ? undefined : needs("account.support")) } : null,
    acc && !off ? { label: "改角色…", onClick: () => changeRoleOps(t, m, reload), disabled: !can("account.manage"), title: needs("account.manage") } : null,
    acc && !off ? { label: "停用（平台停用）…", danger: true, onClick: () => disableMember(t, m, reload), disabled: !can("account.manage"), title: needs("account.manage") } : null,
    acc && !off ? { label: "移出团队…", danger: true, onClick: () => removeMemberOps(t, m, reload), disabled: !can("account.manage"), title: needs("account.manage") } : null,
  ];
}
async function changeRoleOps(t, m, reload) {
  const r = await confirmAction({
    title: `改${m.name ?? "成员"}的角色`,
    lead: h("p", { class: "muted" }, `${t.name ?? t.tid}：代团队管理员操作，记入这家客户的操作记录`),
    fields: [{ name: "role", label: "角色", type: "radio", options: [["lawyer", ROLE.lawyer, "处理自己的事项"], ["assistant", ROLE.assistant, "协助律师"], ["partner", ROLE.partner, "另可只读查看“本所”"], ["admin", ROLE.admin, "管理成员、席位、电脑与团队设置"]], value: m.role }],
    consequences: ["立即生效；他下次刷新或重新登录时看到新权限；", "最后一名管理员不能降级；管理员降级时，他发出的未接受邀请一并撤销。"],
    confirmLabel: "保存",
    run: (v) => (v.role === m.role ? { ok: true, unchanged: true } : api.post(`${api.T(t.tid)}/members/${api.seg(m.aid)}/role`, { role: v.role })),
  });
  if (r) (toast(r.unchanged ? "没有改动" : "已改角色"), reload());
}
async function removeMemberOps(t, m, reload) {
  const r = await confirmAction({
    title: `把${m.name ?? "成员"}移出${t.name ?? t.tid}`,
    danger: true,
    consequences: [
      "他在本团队的登录立即失效，名下电脑不能再用本团队的 AI；",
      "席位释放；电脑记录保留，事项与材料在他自己的电脑上；",
      "账号不删除：个人空间与别的团队照常可用；要再加入须重新邀请。",
    ],
    typeToConfirm: m.name ?? m.aid,
    typeLabel: "再输入一次成员姓名以确认：",
    confirmLabel: "移出团队",
    run: () => api.post(`${api.T(t.tid)}/members/${api.seg(m.aid)}/remove`),
  });
  if (r) (toast(r.seat_released ? "已移出团队，席位已释放" : "已移出团队"), reload());
}
/** 平台停用这名成员在本团队的身份（其他工作空间不受影响）；可一并收回席位 */
async function disableMember(t, m, reload) {
  const seatLive = m.seated && can("device.revoke");
  const r = await confirmAction({
    title: `停用 ${m.name ?? ""} · ${t.name ?? t.tid}`,
    danger: true,
    consequences: ["这名成员在本团队的全部登录立即失效：名下电脑约 15 秒内暂停 AI（本机功能照常）；", "记为“平台停用”：团队管理员不能自行启用；", "这个人的个人空间与别的团队不受影响；用量与审计记录保留。"],
    fields: [{ name: "reason", label: "停用原因（记入审计，本人可见）", type: "textarea", required: true, maxlength: 100 }, seatLive ? { name: "seat", label: "同时释放席位", type: "checkbox", value: true, hint: "席位空出可分给别人" } : null].filter(Boolean),
    confirmLabel: "停用",
    run: async (v) => {
      await api.post(`${api.A(m.aid)}/disable`, { reason: v.reason });
      if (v.seat) await api.post(`${api.T(t.tid)}/seats/${api.seg(m.uid ?? m.seat?.sid)}/revoke`).catch(() => null);
      return true;
    },
  });
  if (r) (toast("已停用"), reload());
}
async function enableMember(acc, reload) {
  const ok = await confirmAction({ title: `启用 ${acc.name ?? ""}`, consequences: ["本人可再次登录这个团队；之前失效的登录不恢复，须重新登录；", "同时解除登录失败锁定。"], confirmLabel: "启用", run: () => api.post(`${api.A(acc.aid)}/enable`) });
  if (ok) (toast("已启用"), reload());
}
/** 运营分配席位（契约 §8；权限与收回席位同为 device.revoke，C-9） */
async function assignSeatOps(t, m, reload) {
  const ok = await confirmAction({
    title: "分配席位",
    lead: h("p", {}, `${t.name ?? t.tid} · ${m.name ?? m.email ?? ""}（已用 ${fmt.int(t.seats_used)} / 共 ${fmt.int(t.seats)} 席）`),
    consequences: ["这名成员立即可以用 AI（席位 = 能用 AI 的名额）；", "不超过席位数：已满时会被拒绝，请先改套餐或席位。"],
    confirmLabel: "分配",
    run: () => api.post(`${api.T(t.tid)}/seats/${api.seg(m.aid)}/assign`),
  });
  if (ok) (toast("已分配席位"), reload());
}
/** 运营代发团队邀请：返回一次性码（只显示这一次），对方凭码加入 */
export async function inviteMember(t, reload) {
  const r = await confirmAction({
    title: `邀请成员加入 ${t.name ?? t.tid}`,
    lead: h("p", { class: "muted" }, "生成一次性团队邀请码（7 天有效）。对方用自己的手机号登录客户端或控制台后输入；没注册的人注册时填这个码，直接进团队。"),
    fields: [
      { name: "name", label: "姓名", required: true, maxlength: 40, hint: "成员在团队里显示的名字" },
      { name: "role", label: "角色", type: "select", options: [["lawyer", ROLE.lawyer], ["assistant", ROLE.assistant], ["partner", ROLE.partner], ["admin", ROLE.admin]], value: "lawyer" },
      { name: "phone_hint", label: "手机号（选填）", type: "tel", placeholder: "如 13900001234", hint: "只保存脱敏后的号码（如 139****1234），用来核对是谁；不会发短信" },
    ],
    consequences: ["席位不在发邀请时占用：接受后有空席即可用 AI，席位已满时能加入但用不了 AI；", "邀请码只显示这一次，请当面或经安全渠道交给本人。"],
    confirmLabel: "生成邀请码",
    run: (v) => api.post(`${api.T(t.tid)}/invites`, { name: v.name.trim(), role: v.role, ...(v.phone_hint ? { phone_hint: v.phone_hint.trim() } : {}) }),
  });
  if (r?.code) {
    await showSecret({ title: `团队邀请码 · ${r.invite?.name ?? ""}`, secret: r.code, expiresAt: r.invite?.expires_at, note: `${t.name ?? t.tid} · ${roleText(r.invite?.role)}。对方在客户端“加入团队”或注册页填这个码。` });
    reload?.();
  }
}

// ─── 电脑（团队；D-306 第 2 条：同时登录、待批准） ───────────────────
function paneDevices(pane, d, reload) {
  const t = d.tenant ?? {};
  if (new Set(d.hidden ?? []).has("accounts")) return noAccounts(pane, d);
  const joins = d.join_requests ?? [];
  const devRows = [...(d.devices ?? []), ...joins.map((j) => pendingRow(j, { tid: t.tid, tenant_name: t.name }))];
  const tools = h("div", { class: "toolbar" });
  const tableBox = h("div");
  const draw = () => {
    const df = DSTATUS.find(([id]) => id === st.dstatus)?.[2] ?? (() => true);
    clear(tools, searchInput({ placeholder: "电脑名称、成员、版本", value: st.pq, onInput: (v) => ((st.pq = v), draw()) }), h("span", { class: "tool-field" }, h("span", { class: "seg-label" }, "状态"), segmented(DSTATUS.map(([id, label, fn]) => ({ id, label, count: devRows.filter(fn).length })), st.dstatus, (v) => ((st.dstatus = v), draw()), "电脑状态")));
    // 评审 R7：有电脑、只是筛不出来时说“没有符合筛选的电脑”并给清除
    const filtered = !!st.dstatus || !!String(st.pq ?? "").trim();
    const empty = devRows.length && filtered ? h("div", { class: "empty-cta" }, `没有符合筛选的电脑（共 ${devRows.length} 台）`, btn("清除筛选", () => ((st.dstatus = ""), (st.pq = ""), draw()), { size: "sm", kind: "ghost" })) : "还没有登记电脑：成员在客户端登录后出现在这里";
    clear(tableBox, deviceTable(devRows.filter((x) => df(x) && matches(st.pq, x.name, x.device_id, x.member_name, x.email, x.client_version)), { state: st.devTable, after: reload, showTenant: false, team: !editionOf(t) || editionOf(t) !== "personal", confirmHint: "由团队管理员在管理员电脑上确认", empty }));
  };
  add(
    pane,
    note(t.member_device_policy === "approve" ? "新电脑须团队管理员确认后才能登录。" : "新电脑：成员自己登录即可；要接收团队共享事项的电脑须团队管理员确认。"),
    tools,
    tableBox,
  );
  draw();
}
/** 收回席位：有成员编号按成员编号，没有账号的成员按席位编号（第 71 批 I-6，B-4：原先拼出 seats/null/revoke 必然 404） */
export async function revokeSeat(t, m, reload) {
  const key = m.uid ?? m.seat?.sid;
  const ok = await confirmAction({
    title: "释放席位",
    danger: true,
    lead: h("p", {}, `${t.name ?? t.tid} · ${m.name ?? m.email ?? `席位 ${m.seat?.sid ?? ""}`}`),
    consequences: ["这名成员的席位令牌不再续签，到期后不能用 AI；本机功能照常；", "席位空出可分给别人；用量记录保留。"],
    confirmLabel: "释放",
    run: () => api.post(`${api.T(t.tid)}/seats/${api.seg(key)}/revoke`),
  });
  if (ok) (toast("已释放席位"), reload?.());
  return ok;
}
async function batchLimit(ids, accs, reload) {
  const sample = accs.find((a) => ids.includes(a.aid));
  const r = await confirmAction({
    title: `设电脑数上限（${ids.length} 人）`,
    lead: h("p", {}, "按“同时登录的电脑数”计：登录中、未移除的电脑才占名额。"),
    fields: [{ name: "device_limit", label: "同时登录的电脑数上限", type: "number", min: 1, max: 9, value: "", hint: `1–9；留空 = 恢复按套餐（目前套餐给 ${sample?.device_limit_source === "plan" && sample?.device_limit_custom === null ? `${sample.device_limit} 台` : "见套餐页"}）` }],
    validate: (v) => (v.device_limit !== null && !(Number.isInteger(v.device_limit) && v.device_limit >= 1 && v.device_limit <= 9) ? "填 1–9 的整数，或留空" : null),
    consequences: ["立即生效：已登录的电脑不会被踢下线，但超过新数量后不能再登录新电脑；", "逐人保存，失败的会单独列出。"],
    confirmLabel: "保存",
    run: async (v) => {
      const bad = [];
      for (const aid of ids) await api.post(`${api.A(aid)}/limits`, { device_limit: v.device_limit }).catch((e) => bad.push(`${byName(accs, aid)}：${e.message}`));
      if (bad.length === ids.length) throw new Error(bad.join("；"));
      return { bad };
    },
  });
  if (r) (toast(r.bad.length ? `已保存 ${ids.length - r.bad.length} 人，${r.bad.length} 人失败：${r.bad.join("；")}` : `已为 ${ids.length} 人设置`, r.bad.length ? "error" : "ok"), st.sel.clear(), reload());
}
async function batchSignout(ids, reload) {
  const r = await confirmAction({
    title: `全部退出登录（${ids.length} 人）`,
    consequences: ["这些账号在网页与客户端的登录全部失效；", "本人重新登录即可继续用；电脑上的资料保留。"],
    confirmLabel: "全部退出登录",
    run: async () => {
      let n = 0;
      for (const aid of ids) n += Number((await api.post(`${api.A(aid)}/sessions/revoke`)).revoked) || 0;
      return { n };
    },
  });
  if (r) (toast(`已退出 ${fmt.int(r.n)} 个登录`), st.sel.clear(), reload());
}
const byName = (accs, aid) => accs.find((a) => a.aid === aid)?.name ?? aid;

// ─── 用量（只讲消耗；账单在“订阅与账单”） ────────────────────────
/**
 * 控制台评审 P2-4（A3 §4.5 用量页签）：近 12 周每周在用——团队按在用成员数，个人按在用天数；7 天一段、截至今天（与客户列表的 12 周小趋势同一组数）。
 * 账本启用之前的段控制面给 null：不画柱、悬停写“无数据”（不当成 0）。
 */
const dayPlus = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function weeklyUsePanel(a, personal) {
  const w = Array.isArray(a?.weekly_active) ? a.weekly_active : null;
  if (!w?.length || !a.today) return null;
  const labels = w.map((_, j) => ((k) => `${dayPlus(a.today, -7 * k - 6).slice(5)}～${dayPlus(a.today, -7 * k).slice(5)}`)(w.length - 1 - j));
  const name = personal ? "在用天数" : "在用成员数";
  return panel(
    `每周${name}`,
    h(
      "div",
      { class: "stack-sm" },
      // 一根柱都没有时自己写空状态：trendChart 的空状态会说“全为 0”，而账本启用之前的段是无数据、不是 0
      w.some((x) => Number(x) > 0)
        ? trendChart({ labels, series: [{ name, values: w.map((x) => (x === null || x === undefined ? null : Number(x) || 0)), kind: "bar" }], format: (v) => fmt.int(v), tick: (l) => l.slice(0, 5), height: 150 })
        : emptyBlock(`近 12 周没有${personal ? "用过 AI" : "成员用过 AI"}`, w.some((x) => x === null || x === undefined) ? "账本启用之后的段都是 0；之前的段无数据" : null),
      h("p", { class: "muted small" }, [`7 天一段，截至 ${a.today}`, w.some((x) => x === null) ? "账本启用之前的段不画（无数据，不是 0）" : null, sinceLedger(a.coverage)].filter(Boolean).join("；")),
    ),
    { sub: "近 12 周" },
  );
}
function paneUsage(pane, d) {
  const t = d.tenant ?? {};
  const u = d.usage;
  if (!u) return pane.append(new Set(d.hidden ?? []).has("usage") ? note("用量只对有“查看用量”权限的人员显示。") : emptyBlock("暂时没有这家客户的用量明细", "控制面没有返回用量数据；稍后点右上角刷新再看"));
  const personal = editionOf(t) === "personal";
  // 控制台评审 P2-4：按成员表加“近 30 日天数”（/activity 的成员使用，按账号对上；没有 /activity 的旧云端不出这一列）
  const actBy = d.activity ? new Map((d.activity.members ?? []).filter((x) => x.aid).map((x) => [x.aid, x])) : null;
  const days30 = (x) => (x.aid && actBy?.has(x.aid) && Number.isFinite(actBy.get(x.aid).days_30) ? actBy.get(x.aid).days_30 : null);
  add(
    pane,
    Number(u.unreconciled_leases) > 0 ? note(`有 ${u.unreconciled_leases} 份预留额度待结算：这部分用量还没回报，稍后会自动结算。`) : null,
    h(
      "div",
      { class: "grid-2" },
      panel("本期额度", h("div", { class: "stack-sm" }, meter({ label: "已用", ratio: u.used_ratio, used: u.used, total: u.total, unit: u.unit, resetsAt: u.period?.resets_at ?? t.period?.resets_at, capPct: t.cap_pct, inflight: t.in_flight_ratio }), u.burst ? meter({ label: `近 ${u.burst.hours} 小时用量`, ratio: u.burst.used_ratio, resetText: "随时间逐步恢复" }) : null)),
      panel("历史周期", periodBars(u.history ?? []), { sub: "每期已用比例" }),
    ),
    panel(
      "近 30 天每日",
      u.daily?.length && u.daily.some((x) => Number(x.used) > 0 || Number(x.requests) > 0)
        ? trendChart({ labels: u.daily.map((x) => x.day), series: [{ name: `用量（${fmt.unit(u.unit)}）`, values: u.daily.map((x) => Number(x.used) || 0), kind: "bar" }, { name: "请求", values: u.daily.map((x) => Number(x.requests) || 0), kind: "line", cls: "s-warn" }], format: (v) => (u.unit === "cny" ? fmt.num(v, 0) : fmt.tokens(v)), tick: (l) => l.slice(5), height: 170 })
        : emptyBlock("近 30 天还没有用量"),
    ),
    weeklyUsePanel(d.activity, personal),
    h(
      "div",
      { class: personal ? "grid-2" : "grid-1-2" },
      panel("按模型", hbars((u.by_model ?? []).map((m) => ({ label: m.alias, value: Number(m.used) || 0, note: `${fmt.int(m.requests)} 次` })), { format: (v) => fmt.amount(v, u.unit), empty: "本期还没有模型用量" })),
      personal ? selfUsePanel(u, days30) : panel(
        "按成员",
        dataTable({
          state: st.acctTable,
          stickyFirst: true,
          rows: u.by_account ?? [],
          onRow: (x) => x.aid && go(`people/${encodeURIComponent(x.aid)}`),
          empty: "本期还没有成员用量",
          columns: [
            { key: "name", label: "成员", value: (x) => x.name ?? x.email ?? "", render: (x) => (x.aid ? h("div", { class: "cell-2" }, h("b", {}, x.name ?? "—"), h("small", {}, x.email ?? "")) : h("span", { class: "muted" }, x.uid ? "未关联账号" : "—")) },
            { key: "used", label: "用量", num: true, value: (x) => Number(x.used) || 0, render: (x) => fmt.amount(x.used, u.unit) },
            { key: "used_ratio_of_firm", label: "占本期额度", title: "本期用量 ÷ 本期总额度", num: true, value: (x) => Number(x.used_ratio_of_firm) || 0, render: (x) => fmt.share(x.used_ratio_of_firm, x.used) },
            personal ? null : { key: "own_ratio", label: "占个人上限", title: "管理员给这名成员单设的本期上限；没单设的不算", num: true, value: (x) => x.own_ratio ?? null, render: (x) => (x.own_ratio === null || x.own_ratio === undefined ? h("span", { class: "muted" }, "不单设") : fmt.pct(x.own_ratio)) },
            { key: "requests", label: "请求", num: true, value: (x) => Number(x.requests) || 0, render: (x) => fmt.int(x.requests) },
            actBy ? { key: "_days30", label: "近 30 日天数", title: `近 30 日有效使用的天数（北京时间自然日）；${USE_DEF}`, num: true, value: (x) => days30(x) ?? -1, render: (x) => (days30(x) === null ? h("span", { class: "muted", title: x.aid ? "这位成员没有使用统计" : "没关联账号：对不上成员使用" }, "—") : `${fmt.int(days30(x))} 天`) } : null,
          ].filter(Boolean),
        }),
        { flush: true },
      ),
    ),
  );
}

/**
 * 个人版“本人”（控制台第二轮 P2-1）：只有一行，用表格在半宽卡片里放不下五列（加了“近 30 日天数”后 1280 宽横滚）——改成键值列表，窄屏也不横滚。
 * 数据与团队版“按成员”表同一来源（u.by_account），口径不变。
 */
function selfUsePanel(u, days30) {
  const rows = u.by_account ?? [];
  if (!rows.length) return panel("本人", emptyBlock("本期还没有用量"));
  const x = rows[0];
  const d30 = days30(x);
  return panel(
    "本人",
    facts([
      ["成员", x.aid ? h("span", { class: "cell-2" }, h("b", {}, x.name ?? "—"), h("small", {}, x.email ?? "")) : h("span", { class: "muted" }, x.uid ? "未关联账号" : "—")],
      ["用量", fmt.amount(x.used, u.unit)],
      ["占本期额度", h("span", { title: "本期用量 ÷ 本期总额度" }, fmt.share(x.used_ratio_of_firm, x.used))],
      ["请求", fmt.int(x.requests)],
      d30 === null ? null : ["近 30 日天数", h("span", { title: `近 30 日有效使用的天数（北京时间自然日）；${USE_DEF}` }, `${fmt.int(d30)} 天`)],
    ]),
    x.aid ? { actions: btn("看这个人", () => go(`people/${encodeURIComponent(x.aid)}`), { size: "sm" }) } : {},
  );
}

// ─── 订阅与账单（A9 §4.3：买了什么、付多少、怎么调；原“订阅与开通”六张等权卡片 + 账单合成主次分明的五段） ───
/** ① 订阅：一张卡讲清现状，三个常用改动放卡头 */
function subscriptionPanel(t, d, reload) {
  const e = editionOf(t);
  const personal = e === "personal";
  const left = daysLeft(t);
  return panel(
    "订阅",
    h(
      "div",
      { class: "sub-grid" },
      facts([
        ["版本", h("span", { title: EDITION[e].tip }, EDITION[e].label, h("small", { class: "muted" }, `　${EDITION[e].tip}`))],
        ["套餐", t.plan?.label ?? "—"],
        personal ? null : ["席位", `${fmt.int(t.seats)} 席（在用 ${fmt.int(t.seats_used)}）`],
        ["状态", ((s) => stateCell(s.text, s.tone))(customerState(t))],
      ]),
      facts([
        ["到期", h("span", {}, fmt.date(t.subscription_until), left !== null && t.status !== "terminated" ? h("small", { class: left <= 7 ? "tone-text-warn" : "muted" }, left < 0 ? `　已过期 ${-left} 天` : `　还有 ${left} 天`) : null)],
        ["授权有效至", h("span", {}, fmt.date(d.license?.expires_at), h("small", { class: "muted" }, "　客户端的授权按月续签，到订阅到期日为止"))],
        ["开通", `${VIA[t.created_via] ?? "开通"} · ${fmt.date(t.created_at)}`],
        personal ? null : ["新电脑", t.member_device_policy === "approve" ? "须团队管理员确认后才能登录" : "成员自己登录即可；接收团队共享事项前须管理员确认"],
      ]),
    ),
    {
      // 评审 R3：本页签的改套餐、续订只在这里（页头在本页签不再出这几个按钮）；没有权限的不出
      actions: can("tenant.manage") && t.status !== "terminated" ? [btn(personal ? "改套餐…" : "改套餐或席位…", () => changePlan(t, reload, d), { size: "sm" }), btn("续订…", () => renew(t, reload), { size: "sm", kind: "primary" })] : null,
    },
  );
}
/** ② 本期账单 */
function billPanel(d) {
  const t = d.tenant ?? {};
  const b = d.bill;
  if (!b) return new Set(d.hidden ?? []).has("billing") ? panel("本期账单", note("本期账单只对有“查看账单”权限的人员显示。")) : null;
  // 评审 R2：试用（套餐是试用套餐）与未定价（套餐席位单价未设）分开说
  const unpriced = b.seat_price_cny === null || b.seat_price_cny === undefined;
  const trial = unpriced && isTrialPlan(b.plan ?? t.plan);
  // 评审 S2：内置“无 AI 额度”套餐不收费、没有额度——不说“未定价”，也不引导去给内置套餐定价
  const noAi = isNoAiPlan(b.plan ?? t.plan) || isNoAi(t);
  const personal = editionOf(t) === "personal";
  return panel(
    "本期账单",
    h(
      "div",
      { class: "stack-sm" },
      h(
        "div",
        { class: "kpis four" },
        noAi
          ? stat("本期应收", "不收费", "无 AI 额度套餐：没有额度，也不收席位费")
          : trial
          ? stat("本期应收", "试用免费", "试用套餐不收费")
          : unpriced
            ? stat("本期应收", "未定价", h("span", {}, unpricedText(b.plan ?? t.plan), " · ", h("button", { type: "button", class: "link small", onclick: () => go("plans") }, "去套餐设置")))
            : stat("本期应收", fmt.cny(b.revenue_cny), `席位费 ${fmt.cny(b.seat_fee_cny)}${b.contract_days < b.month_days ? `（合同内 ${b.contract_days} / ${b.month_days} 天）` : ""} + 加量费 ${fmt.cny(b.boost_fee_cny)}`),
        stat("用量价值", fmt.cny(b.value_cny), "售价 × 实测用量"),
        stat("模型成本", fmt.cny(b.cost_cny), "成本价 × 实测用量"),
        stat("毛利", fmt.cny(b.margin_cny), "应收 − 模型成本", { tone: Number(b.margin_cny) < 0 ? "danger" : undefined }),
      ),
      facts([
        // 个人版不讲席位（评审 O11）
        personal ? null : noAi ? ["席位费", "无 AI 额度套餐，不收费"] : trial ? ["席位费", "试用期不计费"] : unpriced ? ["席位费", "席位单价未设，按 0 计"] : ["席位 × 单价", `${fmt.int(b.seats)} × ${fmt.cny(b.seat_price_cny)}`],
        ["加量", b.boost_pct ? `+${b.boost_pct}%（${fmt.cny(b.boost_fee_cny)}）` : "无"],
        ["请求 / token", `${fmt.int(b.requests)} 次 / ${fmt.tokens(b.tokens)}`],
      ]),
    ),
    { actions: h("button", { type: "button", class: "link small", onclick: () => go(`billing?q=${encodeURIComponent(t.tid)}`) }, "去计费页", icon("chevron")) },
  );
}
const stat = (label, value, sub, o = {}) => h("div", { class: ["stat", o.tone && `tone-${o.tone}`] }, h("div", { class: "stat-label" }, label), h("div", { class: "stat-value num" }, value), sub ? h("div", { class: "stat-sub" }, sub) : null);
/** ③ 额度与登录控制：加量、月度上限、要求账号登录（设置行：左说明、右控件） */
function controlsPanel(t, reload, d = {}) {
  const T = api.T(t.tid);
  const boostRow = h("div", { class: "btn-row" }, [25, 50, 100].map((p) => btn(`+${p}%`, () => boost(t, reload, p, d.bill), { size: "sm", disabled: !can("quota.manage") || t.status === "terminated", title: needs("quota.manage") })));
  // 带上价格：席位费 × 加量% × 套餐系数；本期额度 + 总额度 × 加量%
  planOptions().then(({ plans }) => {
    const pl = plans.find((x) => x.id === t.plan?.id);
    const seatFee = pl?.seat_price_cny ? Number(pl.seat_price_cny) * (Number(t.seats) || 1) : null;
    const factor = Number(pl?.boost_price_factor ?? 1) || 1;
    const extra = (p) => [t.unit === "cny" && Number.isFinite(Number(t.total)) ? `额度 +${fmt.cny((Number(t.total) * p) / 100, 0)}` : null, contractBoostFee(t, d.bill, p) !== null ? `费用 ${fmt.cny(contractBoostFee(t, d.bill, p))}` : seatFee !== null ? `费用 ${fmt.cny((seatFee * p * factor) / 100)}` : null].filter(Boolean).join(" · ");
    clear(boostRow, [25, 50, 100].map((p) => btn(`+${p}%${extra(p) ? `（${extra(p)}）` : ""}`, () => boost(t, reload, p, d.bill), { size: "sm", disabled: !can("quota.manage") || t.status === "terminated", title: needs("quota.manage") })), d.bill?.contract ? h("span", { class: "muted small" }, "按合同单价，计入结算单") : seatFee === null ? h("span", { class: "muted small" }, isTrialPlan(t.plan) ? "试用期加量不收费" : "席位单价未设，加量费按 0 计") : null);
  });
  const setCap = async () => {
    const r = await confirmAction({
      title: "代设月度上限",
      fields: [{ name: "cap_pct", label: "上限（%）", type: "number", min: 1, max: t.cap_pct || 99, value: t.cap_pct || 90, required: true }],
      consequences: ["用到这个比例即暂停 AI（本机功能照常）；", "团队管理员能在客户端看到是运营设的，可自行调整。"],
      validate: (v) => (!(v.cap_pct >= 1 && v.cap_pct <= (t.cap_pct || 99)) ? `须在 1–${t.cap_pct || 99} 之间` : null),
      confirmLabel: "设上限",
      run: (v) => api.post(`${T}/cap`, { cap_pct: v.cap_pct }),
    });
    if (r) (toast("已设上限"), reload());
  };
  const toggleLogin = async () => {
    const next = !t.accounts_required;
    const r = await confirmAction({
      title: next ? "要求账号登录" : "不再要求账号登录",
      danger: !next,
      consequences: next
        ? ["还没用账号登录的电脑，下次续签时被拒（AI 暂停，本机功能照常），律师在客户端登录后恢复；", "先确认成员都已建好账号。"]
        : ["电脑不再需要登录即可用 AI；", "停用账号、退出登录将不再能停掉这家客户的 AI 调用。"],
      typeToConfirm: next ? undefined : t.tid,
      typeLabel: "再输入一次客户编号以确认：",
      confirmLabel: next ? "打开" : "关闭",
      run: () => api.post(`${T}/accounts-required`, { required: next }),
    });
    if (r) (toast(next ? "已要求账号登录" : "已不再要求账号登录"), reload());
  };
  return panel(
    "额度与登录控制",
    h(
      "div",
      { class: "settings wide-desc" },
      isNoAi(t)
        ? settingRow("加量", "无 AI 额度套餐没有额度可加：要用 AI，先在订阅卡里改为付费套餐。", h("span", { class: "muted small" }, "不适用"))
        : settingRow("加量", `本期已加量 ${t.boost_pct ? `+${t.boost_pct}%` : "0"}。按本期总额度的百分比加，费用计入本期账单，下期自动失效。`, boostRow),
      // 验收 B QB-6：运营代设的上限，运营可以取消（危险操作，要复核）；律所自己设的仍只能由律所管理员放宽
      ((by) => {
        const platformSet = !!t.cap_pct && (by === undefined || by === null || by === "ops" || /^stf_|^op_\d+$/.test(String(by)));
        const clearCap = async () => {
          const r = await confirmAction({
            title: "取消月度上限",
            danger: true,
            lead: h("p", {}, `${customerName(t)} 现在的上限是 ${t.cap_pct}%，是中软运营代设的。`),
            consequences: ["取消后用满本期额度为止才暂停（不再按上限提前暂停）；", "立即生效，记入这家客户的操作记录；这是危险操作，要复核密码。"],
            confirmLabel: "取消上限",
            run: () => api.post(`${T}/cap/clear`),
          });
          if (r) (toast("已取消上限"), reload());
        };
        return settingRow(
          "月度上限",
          !t.cap_pct ? "未设：用满本期额度为止。运营可代设（低于 100%）。" : platformSet ? `当前 ${t.cap_pct}%（中软运营代设）：用到本期额度的 ${t.cap_pct}% 即暂停。运营可以调低或取消。` : `当前 ${t.cap_pct}%（团队管理员设的）：用到本期额度的 ${t.cap_pct}% 即暂停。运营只能调低；调高或取消由团队管理员在客户端操作。`,
          h("div", { class: "btn-row" }, can("quota.cap") && t.status !== "terminated" ? btn(t.cap_pct ? "调低上限…" : "代设上限…", setCap, { size: "sm" }) : null, platformSet && can("quota.cap") && t.status !== "terminated" ? btn("取消上限…", clearCap, { size: "sm", kind: "danger" }) : null, can("quota.cap") ? null : h("span", { class: "muted small" }, needs("quota.cap"))),
        );
      })(d.usage?.cap_set_by),
      researchRow(t, reload),
      settingRow("要求账号登录", t.accounts_required ? "已开：电脑须有有效登录才能用 AI；退出登录、停用账号、移除电脑约 15 秒内生效。" : "未开（旧租户）：电脑凭证书即可用 AI，不看登录。", h("div", { class: "btn-row" }, btn(t.accounts_required ? "不再要求…" : "要求账号登录…", toggleLogin, { size: "sm", kind: t.accounts_required ? "danger" : undefined, disabled: !can("tenant.manage"), title: needs("tenant.manage") }))),
    ),
  );
}
/**
 * 第 77 批（D-377）：专业数据库检索（月之暗面托管智能体 + 天眼查、华宇元典官方插件）按客户开通。
 * 第 78 批：试用客户在运营没设置过时缺省开通平台库与通用办公（by_default）；prodb 设本所允许成员连接的自有订阅库（北大法宝、威科先行：
 * 成员用本所订阅账号在自己电脑上授权，令牌不经云端，插件可用 ≠ 已订阅）；office 开关通用办公（PPT、文档、表格、深度研究、设计）。
 * PUT /v1/ops/tenants/{tid}/research（tenant.manage，危险操作要复核，记入操作记录）；旧云端没有 research 字段时不出这一行。
 */
const RESEARCH_SOURCE_LABEL = { tianyancha: "天眼查（企业工商、司法风险）", yuandian_law: "华宇元典（法规、案例）" };
const PRODB_LABEL = { pkulaw: "北大法宝（本所自有订阅）", wkinfo: "威科先行（本所自有订阅）" };
function researchRow(t, reload) {
  const rs = t.research;
  if (!rs || typeof rs.enabled !== "boolean") return null;
  const on = rs.enabled;
  const prodb = Array.isArray(rs.prodb) ? rs.prodb : null;
  const office = rs.office && typeof rs.office.enabled === "boolean" ? rs.office : null;
  const names = (rs.sources ?? []).map((x) => RESEARCH_SOURCE_LABEL[x]?.replace(/（.*$/, "") ?? x).join("、");
  const edit = async () => {
    const r = await confirmAction({
      title: `调整 ${customerName(t)} 的专业数据库与通用办公`,
      danger: true,
      lead: h("p", {}, "平台库：律师在客户端逐次确认后，由月之暗面托管智能体调用官方数据库插件查询（企业名称与一般性法律检索词会发给数据库）。自有订阅库：成员用本所账号在自己电脑上授权、直连数据库，这里只决定允不允许连。通用办公：律师写的要求与所附文件交托管智能体做 PPT、文档、表格等。"),
      fields: [
        { name: "enabled", type: "checkbox", label: "开通平台数据库", value: on },
        ...Object.entries(RESEARCH_SOURCE_LABEL).map(([k, label]) => ({ name: `src_${k}`, type: "checkbox", label: `　${label}`, value: on ? (rs.sources ?? []).includes(k) : true })),
        ...(prodb ? Object.entries(PRODB_LABEL).map(([k, label]) => ({ name: `pdb_${k}`, type: "checkbox", label: `允许连接 ${label}`, value: prodb.includes(k) })) : []),
        ...(office ? [{ name: "office", type: "checkbox", label: "开通通用办公", value: office.enabled, hint: "团队开通后，还要由团队管理员逐个给成员开" }] : []),
      ],
      consequences: [
        "约 15 秒内生效：律师下一次发起时按新设置放行或拒绝；",
        "不单独计费：AI 用量 + 数据库调用（天眼查每次 ¥0.02、华宇元典每次 ¥0.08）+ 托管沙箱时长，乘本客户的加价系数计入本所总额度；自有订阅库的积分由数据库按本所订阅扣；",
        "需要复核身份，并记入操作记录。",
      ],
      validate: (v) => (v.enabled && !Object.keys(RESEARCH_SOURCE_LABEL).some((k) => v[`src_${k}`]) ? "开通平台数据库时至少选一个数据源" : null),
      confirmLabel: "保存",
      run: (v) =>
        api.put(`${api.T(t.tid)}/research`, {
          enabled: !!v.enabled,
          sources: v.enabled ? Object.keys(RESEARCH_SOURCE_LABEL).filter((k) => v[`src_${k}`]) : (rs.sources ?? []),
          ...(prodb ? { prodb: Object.keys(PRODB_LABEL).filter((k) => v[`pdb_${k}`]) } : {}),
          ...(office ? { office: !!v.office } : {}),
        }),
    });
    if (r) (toast("已保存"), reload());
  };
  const dflt = (x) => (x ? "（试用缺省）" : "");
  const parts = [
    on ? `平台库已开通${dflt(rs.by_default)}：${names || "（未选数据源）"}` : "平台库未开通",
    prodb ? (prodb.length ? `允许连接自有订阅：${prodb.map((k) => PRODB_LABEL[k].replace(/（.*$/, "")).join("、")}` : "不允许连接自有订阅库") : null,
    office ? (office.enabled ? `通用办公已开通${dflt(office.by_default)}` : "通用办公未开通") : null,
  ].filter(Boolean);
  return settingRow(
    "专业数据库与通用办公",
    `${parts.join("；")}。律师逐次确认后才发出，结果只存在律师电脑上；“未检出”不等于没有风险。`,
    h("div", { class: "btn-row" }, btn("调整…", edit, { size: "sm", disabled: !can("tenant.manage") || t.status === "terminated", title: needs("tenant.manage") })),
  );
}
/**
 * 第 74 批 FX10（M9）：已开通但没有管理员账号、却不能“重置开通”时，按服务端给的原因说下一步（重置开通只用于从没有管理员账号的律所）。
 */
const NO_ADMIN_REASON = {
  has_admin: "这家律所有管理员账号，但都已停用：重置开通只用于从没有管理员账号的律所。请到“成员与席位”找到停用的管理员——平台停用的可在用户详情里启用；本人退出或被移出团队的不能由运营启用。",
  reset_not_applicable: "这家客户不是凭开通码开通的（或不要求账号登录），不适用重置开通：请到“成员与席位”启用停用的管理员，或联系研发评估。",
};
/** ④ 开通（运营开通的团队 / 律所版）：创始开通码；多张待使用时提示作废旧码。第 74 批 FX10（M9）：“已开通但没有管理员账号”直达这一栏（data-anchor = activation） */
function activationPanel(t, d, reload) {
  const T = api.T(t.tid);
  const codes = d.activation_codes ?? [];
  const noAdmin = (t.needs ?? []).some((n) => n.code === "no_admin");
  if (t.created_via !== "ops" && !codes.length && !noAdmin) return null;
  const open = codes.filter(actOpen);
  const el = panel(
    "开通",
    h(
      "div",
      { class: "stack-sm" },
      t.root_enrolled
        ? d.activation_reset?.allowed
          ? h(
              "div",
              { class: ["banner", "warn"] },
              icon("alert"),
              // 第 74 批（QB-7）：律所根已登记、却没有任何管理员账号——负责人多半是在登录页“使用开通码”开通的（那台电脑上没有账号），律所卡在这一步
              h("span", { class: "spacer" }, "律所根已登记，但这家律所还没有任何管理员账号：负责人多半在登录页“使用开通码”开通、没有注册账号，同码、新码都用不了。由客户运营“重置开通”后，开通专员重发创始开通码，负责人在注册页填码注册即可。"),
              btn("重置开通…", () => resetActivation(t, reload), { size: "sm", kind: "danger", disabled: !can("tenant.manage"), title: needs("tenant.manage") }),
            )
          : noAdmin
            ? h("div", { class: ["banner", "danger"] }, icon("alert"), h("span", { class: "spacer" }, `律所根已登记，但没有任何启用的管理员账号。${NO_ADMIN_REASON[d.activation_reset?.reason] ?? `暂时不能重置开通（${d.activation_reset?.reason ?? "原因未知"}）：请联系研发。`}`), btn("去看成员与席位", () => go(`tenants/${encodeURIComponent(t.tid)}?tab=members`), { size: "sm" }))
            : note("已完成开通：负责人已在电脑上用开通码开通（律所根已登记）。")
        : t.status === "terminated"
          ? note("订阅已终止：开通码都不能再用来开通（终止时没用过的码会一并作废）。")
          : h(
              "div",
              { class: ["banner", open.length ? "info" : "warn"] },
              icon("info"),
              h("span", { class: "spacer" }, open.length ? `开通码已发，等负责人在客户端登录页“使用开通码”完成开通。${open.length > 1 ? `现有 ${open.length} 张待使用，任一张都能开通；不用的请作废。` : ""}` : "还没发开通码：由开通专员发给负责人（与客户运营职责分离）。"),
              // 评审 O9：多张待使用时一键只保留最新一张
              open.length > 1 && can("activation.issue") ? btn("只保留最新一张…", () => keepNewest(t, open, reload), { size: "sm" }) : null,
            ),
      codes.length
        ? dataTable({
            state: {},
            rows: codes,
            rowClass: (a) => (actOpen(a) ? "" : "dim"),
            columns: [
              { key: "id", label: "编号", render: (a) => mono(a.id) },
              { key: "status", label: "状态", class: "nowrap", value: (a) => actStatus(a, t)[0], render: (a) => stateCell(...actStatus(a, t)) },
              { key: "created_at", label: "发出", value: (a) => a.created_at ?? "", render: (a) => fmt.time(a.created_at) },
              { key: "expires_at", label: "有效至", value: (a) => a.expires_at ?? "", render: (a) => fmt.time(a.expires_at) },
              {
                key: "_act",
                label: "",
                sortable: false,
                class: "act",
                render: (a) =>
                  rowMenu([
                    actOpen(a)
                      ? {
                          label: "作废…",
                          danger: true,
                          disabled: !can("activation.issue"),
                          title: needs("activation.issue"),
                          onClick: async () => {
                            const ok = await confirmAction({ title: "作废开通码", danger: true, consequences: ["这个码立即不能再用；已完成的开通不受影响。"], confirmLabel: "作废", run: () => api.post(`${T}/activation-codes/${api.seg(a.id)}/revoke`) });
                            if (ok) (toast("已作废"), reload());
                          },
                        }
                      : null,
                  ]),
              },
            ],
          })
        : null,
    ),
    { flush: false, tone: noAdmin ? "danger" : undefined, actions: t.status === "terminated" || t.root_enrolled ? null : [can("activation.issue") ? null : h("span", { class: "muted small" }, "由开通专员发"), btn(open.length ? "重发开通码…" : "发创始开通码…", () => issueFounder(t, reload), { size: "sm", kind: !open.length && can("activation.issue") ? "primary" : undefined, disabled: !can("activation.issue"), title: can("activation.issue") ? undefined : "由开通专员发：与客户运营职责分离" })] },
  );
  el.dataset.anchor = "activation";
  return el;
}
/**
 * 第 74 批（QB-7）：重置开通——只对“律所根已登记、没有任何管理员账号”的律所（服务端同样核对）；危险操作：输入客户编号确认，并要复核身份（api.js 遇 reauth_required 弹复核框）。
 * 新的创始开通码仍由开通专员发（职责分离不变）。
 */
async function resetActivation(t, reload) {
  const ok = await confirmAction({
    title: "重置开通",
    danger: true,
    lead: h("p", {}, `${t.name ?? t.tid}：律所根已登记，但没有任何管理员账号。`),
    consequences: [
      `撤下已登记的律所根，以及它签发的 ${t.devices ?? 0} 台电脑的登记（那些电脑上没有账号，本来就用不了 AI）；`,
      "收回没有账号的成员占着的名额，作废还没用的开通码与待批准的入组申请；",
      "律所回到“待开通”：由开通专员重发创始开通码，负责人在客户端注册页填码注册；记入这家客户的操作记录。",
    ],
    typeToConfirm: t.tid,
    typeLabel: "再输入一次客户编号以确认：",
    confirmLabel: "重置开通",
    run: () => api.post(`${api.T(t.tid)}/activation-reset`, { confirm: t.tid }),
  });
  if (ok) (toast("已重置开通：请开通专员重发创始开通码"), reload());
}
/** 多张待使用的开通码只保留最新一张（逐张作废，失败的列出） */
async function keepNewest(t, open, reload) {
  const sorted = [...open].sort((x, y) => String(y.created_at ?? "").localeCompare(String(x.created_at ?? "")));
  const old = sorted.slice(1);
  const r = await confirmAction({
    title: "只保留最新一张开通码",
    danger: true,
    lead: h("p", {}, `保留 ${fmt.time(sorted[0].created_at)} 发出的那张；作废其余 ${old.length} 张。`),
    consequences: ["被作废的码立即不能再用；", "如果负责人手里拿的是旧码，请把最新那张给他（码只在发出时显示过一次，丢了就重发）。"],
    confirmLabel: `作废 ${old.length} 张`,
    run: async () => {
      for (const a of old) await api.post(`${api.T(t.tid)}/activation-codes/${api.seg(a.id)}/revoke`);
      return true;
    },
  });
  if (r) (toast(`已作废 ${old.length} 张开通码`), reload());
}
function paneSubscription(pane, d, reload) {
  const t = d.tenant ?? {};
  add(
    pane,
    subscriptionPanel(t, d, reload),
    activationPanel(t, d, reload),
    // V55 D5：合同、结算单、失败返还（个人版不按合同结算）
    editionOf(t) !== "personal" && can("billing.read") ? contractPanel(t.tid, reload) : null,
    billPanel(d),
    // 已终止的客户不再发放额度：不出额度控制与终止按钮，只写一句怎么恢复
    t.status === "terminated" ? note("订阅已终止：不再发放额度，全部电脑不能再用 AI；要恢复须重新开通。") : controlsPanel(t, reload, d),
    dangerZone("危险操作", [
      internalRow(t, reload),
      t.status === "terminated" ? null :
      {
        title: "终止订阅",
        desc: "终止后立即失效：全部电脑不能再用 AI，额度不再发放。客户本机数据不受影响；不可撤销。",
        action: btn("终止订阅…", async () => {
          const r = await confirmAction({
            title: `终止 ${customerName(t)} 的订阅`,
            danger: true,
            consequences: ["立即失效：全部电脑不能再用 AI（约 15 秒内生效）；", "本期账单照常出；用量记录保留；", "不可撤销：恢复须重新开通。"],
            typeToConfirm: t.tid,
            typeLabel: "再输入一次客户编号以确认：",
            confirmLabel: "终止订阅",
            run: () => api.post(`${api.T(t.tid)}/terminate`),
          });
          if (r) (toast("已终止"), reload());
        }, { kind: "danger", disabled: !can("tenant.terminate") || t.status === "terminated", title: needs("tenant.terminate") }),
      },
    ]),
  );
}
/**
 * 第 75 批（A3 §2.1，契约二）：标为内部 / 测试客户（PUT /v1/ops/tenants/{tid}/internal，tenant.manage，复核 + 审计）。
 * 只在云端给了 internal（客户详情 tenant 或 /activity）时出——旧云端没有这个接口。复核由 api.js 遇 reauth_required 自动弹出。
 */
function internalRow(t, reload) {
  if (typeof t.internal !== "boolean") return null;
  const on = t.internal;
  return {
    title: on ? "内部 / 测试客户（已标记）" : "标为内部 / 测试客户",
    desc: on ? "这家客户的使用不计入活跃、激活、留存统计；计费照常。取消后从今天起重新计入。" : "本公司自己、演示、测试用的客户：标记后使用不计入活跃、激活、留存统计，计费照常。",
    action: btn(on ? "取消内部标记…" : "标为内部客户…", async () => {
      const r = await confirmAction({
        title: on ? `取消 ${customerName(t)} 的内部标记` : `把 ${customerName(t)} 标为内部 / 测试客户`,
        lead: h("p", {}, on ? "取消后，这家客户的使用重新计入活跃、激活、留存统计。" : "内部客户的使用不计入活跃、激活、留存统计，计费照常。"),
        consequences: [on ? "这家客户的成员重新计入首页“在用”、留存表与客户列表的使用标签；" : "内部客户的使用不计入活跃、激活、留存统计，计费照常；", "客户本身、额度与账单都不受影响；", "需要复核身份，并记入操作记录。"],
        confirmLabel: on ? "取消内部标记" : "标为内部客户",
        run: () => api.put(`${api.T(t.tid)}/internal`, { internal: !on }),
      });
      if (r) (toast(on ? "已取消内部标记" : "已标为内部客户"), reload());
    }, { disabled: !can("tenant.manage"), title: needs("tenant.manage") }),
  };
}

// ─── 操作记录（第三轮 08：全部事件中文、映射不到写原始事件码；申请人与入组申请可读可点；按动作、操作人、时间、结果筛选；加载更多；导出 CSV） ───
export const ACTION_LABEL = {
  "account.create": "代建账号",
  "account.register": "注册账号",
  "account.phone_bind": "绑定手机号",
  "account.disable": "停用账号",
  "account.enable": "启用 / 解锁账号",
  "account.reset_code": "生成重置码",
  "account.sessions_revoke": "全部退出登录",
  "account.session_revoke": "退出一处登录",
  "account.limits": "改个人上限",
  "account.password_setup": "设置密码",
  "account.password_reset": "重置密码",
  "account.password_change": "修改密码",
  "account.device_signout": "让电脑退出登录",
  "account.rebind": "电脑换绑账号",
  "account.login": "登录",
  "account.logout": "退出登录",
  "account.refresh": "刷新登录",
  "device.signout": "电脑退出登录",
  "device.revoke": "移除电脑",
  "device.auto_revoke": "自动移除电脑",
  "device.register": "登记电脑",
  "device.auto_enroll": "新电脑直接登记",
  "device.rename": "给电脑改名",
  "seat.assign": "占用 / 分配席位",
  "workspace.upgrade_team": "升级为团队",
  "team.invite_create": "发团队邀请",
  "team.invite_revoke": "撤销团队邀请",
  "team.invite_accept": "接受团队邀请",
  "team.member_remove": "移出团队",
  "team.leave": "退出团队",
  "team.member_device_policy": "改成员新电脑策略",
  "account.role": "改角色",
  "account.reset_sms": "给本人发重置短信",
  "account.workspace_switch": "切换工作空间",
  "seat.revoke": "释放席位",
  "seat_token.issue": "领取用 AI 的凭证",
  // 控制台评分第二轮 P3-5：原来这几类写英文编号
  "relay_token.issue": "领取同事同步的凭证",
  "notify_token.issue": "领取消息提醒的凭证",
  "support_token.issue": "领取诊断包上传凭证",
  "team.handover_waived": "放弃交接（移出时）",
  "device.upgrade_request": "申请接收团队共享事项",
  "device.upgrade_withdraw": "撤回接收团队共享事项的申请",
  "device.upgrade_approve": "批准接收团队共享事项",
  "device.upgrade_reject": "拒绝接收团队共享事项",
  "device.credential_recover": "恢复电脑凭据",
  "device.rekey": "电脑换钥",
  "workspace.exit_studio": "离开团队后开个人工作室",
  "usage.backfill": "历史用量补录（平台）",
  "plan.change": "改套餐或席位",
  "quota.boost": "加量",
  "quota.cap_set": "设上限",
  "quota.grant": "加量（旧）",
  "license.renew": "续订",
  "license.terminate": "终止订阅",
  "accounts.policy": "要求账号登录（开 / 关）",
  "activation.issue": "发创始开通码",
  "activation.revoke": "作废开通码",
  "activation.redeem": "使用开通码",
  "tenant.activation_reset": "重置开通",
  "invitation.create": "发成员邀请",
  "invitation.revoke": "作废成员邀请",
  "join.request": "新电脑申请（待批准）",
  "join.withdraw": "撤回入组申请",
  "join.approve": "批准新电脑",
  "join.reject": "拒绝新电脑",
  "tenant.create": "开通客户",
  "tenant.enroll_root": "完成律所开通",
  "tenant.internal": "标为 / 取消内部客户",
  "tenant.internal_set": "标为 / 取消内部客户",
  "tenant.research_set": "设置专业数据库与通用办公",
  "tenant.research_read": "查看专业数据库与通用办公设置",
  "connector.remove": "移除连接器",
  "draft.create": "新建草稿",
  "anon_summary.update": "更新匿名统计",
  // V55：两步验证、风控与确认、全团队设置、导出、离职停用
  "account.mfa_enable": "绑定两步验证",
  "account.mfa_replace": "更换两步验证手机",
  "account.mfa_verify": "两步验证",
  "account.mfa_recovery_used": "用恢复码登录",
  "account.mfa_recovery_renew": "更换恢复码",
  "account.new_device_confirm_on": "打开新电脑先确认",
  "account.new_device_confirm_off": "关掉新电脑先确认",
  "account.new_device_confirm_reset": "客服关掉新电脑先确认",
  "account.new_device_allowed": "放行一台新电脑",
  "account.new_device_denied": "拒绝一台新电脑",
  "account.mfa_reset": "重置两步验证",
  "account.reauth": "复核身份",
  "account.login_sms": "用短信验证码登录",
  "account.unlock": "解锁账号",
  "account.phone_change": "更换手机号",
  "device.receipt": "本人确认或否认电脑",
  "join.check": "核对新电脑校验码",
  "risk.propose": "提名风控（任命 / 解除）",
  "risk.confirm": "确认风控任命 / 解除",
  "risk.reject": "不同意风控提名",
  "risk.withdraw": "撤回风控提名",
  "matter.confirm_request": "申请删除事项 / 解除保全",
  "matter.confirm_approve": "确认删除事项 / 解除保全",
  "matter.confirm_reject": "不同意删除事项 / 解除保全",
  "matter.confirm_withdraw": "撤回删除事项 / 解除保全的申请",
  "matter.escrow_used": "用恢复份额打开了事项",
  "matter.late_events": "后登记的电脑之前写的成员改动生效",
  "device.directory_conflict": "报告设备目录对不上",
  "matter.erase_allow": "允许清除被移出成员电脑上的 AI 工作文件",
  "matter.delete_executed": "事项已按确认删除",
  "firm.relay_op_request": "申请中软重置副本 / 撤销删除",
  "firm.relay_op_approve": "确认中软重置副本 / 撤销删除",
  "firm.relay_op_reject": "不同意中软重置副本 / 撤销删除",
  "firm.relay_op_withdraw": "撤回中软重置副本 / 撤销删除的申请",
  "relay.matter_reset": "重置了一个事项的加密副本",
  "relay.matter_restored": "撤销了一个事项的删除",
  "relay.chain_cleared": "清掉了一个事项的成员记录",
  "relay.tenant_purge": "删除了本所全部加密副本",
  "matter.ai_block": "标记 / 取消“不使用 AI”",
  "firm.usage_stats": "使用统计（开 / 关）",
  "firm.retention": "改保留期缺省值",
  "firm.member_chain": "改事项成员核验",
  "firm.escrow_pending": "恢复份额还没有交给保管人",
  "firm.escrow_settled": "恢复份额已交给保管人",
  "firm.office_members": "改通用办公名单",
  "firm.audit_export": "导出审计记录",
  "firm.usage_export": "导出月度用量",
  "team.member_offboard": "离职停用",
  "firm.switch": "改律所开关",
  "isolation.set": "给事项设隔离",
  "isolation.change": "改隔离名单",
  "isolation.allow": "加进隔离名单",
  "isolation.disallow": "移出隔离名单",
  "isolation.release_request": "申请撤销隔离",
  "isolation.release_approve": "确认撤销隔离",
  "isolation.release_reject": "不同意撤销隔离",
  "isolation.release_withdraw": "撤回撤销隔离的申请",
  "deadline.single_confirm": "改关键期限的确认人数",
  "deadline.single_allow": "关键期限改为一人确认",
  "deadline.single_revoke": "关键期限恢复两人确认",
  "matter.search_block": "关闭 / 恢复事项的外部检索",
  "knowledge.approver_propose": "提名知识库批准人",
  "knowledge.approver_must": "改批准人的“必须”权限",
  "knowledge.approver_end": "停任知识库批准人",
  "firm.change_approve": "确认放宽或提名",
  "firm.change_reject": "不同意放宽或提名",
  "firm.change_withdraw": "撤回放宽或提名",
  "device.key_wipe_done": "已删除本机的团队事项密钥",
  "quota.transfer": "调拨成员额度",
  "quota.transfer_revoke": "撤销额度调拨",
  "quota.refund_request": "申请返还失败任务的用量",
  "refund.approve": "返还失败任务的用量",
  "refund.reject": "不返还失败任务的用量",
  "contract.put": "录入或修改合同",
  "contract.upstream_adjust": "登记每席额度调整",
  "contract.end": "登记合同提前终止",
  "contract.end_undo": "撤回合同提前终止",
  "contract.refund": "登记退款",
  "contract.credit_note": "登记红字发票",
  "contract.entry_undo": "撤掉登记错的退款或红字发票",
  "contract.cancel": "作废合同",
  "statement.issue": "出结算单",
  "statement.invoice": "登记开票",
  "statement.payment": "登记收款",
  "statement.void": "作废结算单",
  "statement.undo": "撤掉登记错的收款或开票",
  "statement.export": "导出结算单",
};
const LOG_KINDS = [
  ["", "全部", () => true],
  ["account", "账号与成员", (a) => /^(account|team|workspace)\./.test(a)],
  ["device", "电脑与席位", (a) => /^(device|join|seat|seat_token|relay_token|notify_token|support_token)\./.test(a)],
  ["quota", "套餐与额度", (a) => /^(quota|plan|usage)\./.test(a)],
  ["subscription", "订阅与开通", (a) => /^(license|activation|invitation|tenant)\./.test(a) || a === "accounts.policy"],
];
const RANGES = [
  ["", "全部时间", 0],
  ["1", "今天", 1],
  ["7", "近 7 天", 7],
  ["30", "近 30 天", 30],
];
const DETAIL_LABEL = { seats: "席位", seats_from: "原席位", seats_to: "新席位", pct: "加量 %", cap_pct: "上限 %", days: "续订天数", seat_released: "释放席位", seat_reassigned: "还回席位", renamed: "改名", trial: "试用期", approve: "须确认", admin: "管理员", invites_revoked: "撤销邀请", rows: "补录行数", legacy_cleared: "清掉旧口径", joins_voided: "作废新电脑申请" };
/** 明细里按金额写的项（微元 → 元）；其余照原数写 */
const DETAIL_MONEY = { cost_micro: "金额" };
const detailText = ([k, v]) => (DETAIL_MONEY[k] ? `${DETAIL_MONEY[k]} ${fmt.cny(v / 1e6, v > 0 && v < 1e4 ? 4 : 2)}` : `${DETAIL_LABEL[k] ?? k} ${v}`);
const ACTOR = { ops: "平台人员", device: "律所电脑", account: "成员", claimant: "申请人", firm_admin: "律所管理员", system: "系统" };
function paneLog(pane, d, _reload, o) {
  const t = d.tenant ?? {};
  const box = h("div");
  const toolBox = h("div", { class: "toolbar" });
  const toolBox2 = h("div", { class: "toolbar" });
  const more = h("div");
  pane.append(toolBox, toolBox2, panel("操作记录", h("div", {}, box, more), { class: "log-panel", flush: true, sub: "这家客户的审计链：平台人员与律所的操作", actions: btn("导出 CSV", () => exportCsv(), { size: "sm", icon: icon("download"), title: "只导出当前筛选出来的记录，在浏览器本地生成" }) }));
  const rows = [];
  const labels = {};
  const kinds = {};
  const f = { kind: "", actor: "", range: "", failed: false, noLogin: true };
  let oldest = null;
  const actionText = (a) => ACTION_LABEL[a] ?? a ?? "—";
  const failed = (x) => x.result !== "ok";
  const who = (x) => labels[x.actor?.id] ?? `${ACTOR[x.actor?.kind] ?? "系统"}`;
  const targetText = (x) => (x.target ? labels[x.target] ?? (String(x.target).startsWith("fp:") ? "电脑" : String(x.target).startsWith("seat_") ? "席位" : String(x.target).startsWith("dev_") ? "电脑" : String(x.target).startsWith("acc_") ? "账号" : String(x.target).startsWith("act_") ? "开通码" : x.target) : "—");
  const link = (id) => {
    const k = kinds[id];
    if (k === "account" && String(id).startsWith("acc_")) return () => go(`people/${encodeURIComponent(id)}`);
    if (k === "join") return () => o.setTab(o.personal ? "overview" : "devices", "pending");
    return null;
  };
  // 第五轮：只显示姓名，邮箱放悬停；链接平时用正文色（.log-panel .link）
  const nameOnly = (text) => {
    const m = /^(.*)（([^（）]*@[^（）]*)）$/.exec(String(text));
    return m ? { text: m[1], title: m[2] } : { text, title: null };
  };
  const cell = (id, text) => {
    const to = id ? link(id) : null;
    const n = nameOnly(text);
    const title = [n.title, id].filter(Boolean).join(" · ") || undefined;
    return to ? h("button", { type: "button", class: "link", title, onclick: to }, n.text) : h("span", { title }, n.text);
  };
  const LOGIN_ACTS = new Set(["account.login", "account.logout", "account.refresh", "account.session_revoke"]);
  const filtered = () => {
    const kf = LOG_KINDS.find(([id]) => id === f.kind)?.[2] ?? (() => true);
    const days = RANGES.find(([id]) => id === f.range)?.[2] ?? 0;
    const since = days ? Date.now() - days * 86_400_000 : 0;
    return rows.filter((x) => kf(String(x.action ?? "")) && (!f.noLogin || !LOGIN_ACTS.has(x.action)) && (!f.actor || who(x) === f.actor) && (!since || Date.parse(x.at ?? "") >= since) && (!f.failed || failed(x)));
  };
  const actorDl = h("datalist", { id: "log-actor-opts" });
  const actorIn = h("input", { type: "search", class: "search", list: "log-actor-opts", placeholder: "操作人：输入姓名", "aria-label": "按操作人筛选", autocomplete: "off" });
  actorIn.addEventListener("change", () => ((f.actor = actorIn.value.trim()), drawTools(), drawRows()));
  actorIn.addEventListener("search", () => ((f.actor = actorIn.value.trim()), drawTools(), drawRows()));
  const drawTools = () => {
    clear(toolBox, h("span", { class: "seg-label" }, "动作"), segmented(LOG_KINDS.map(([id, label, kf]) => ({ id, label, count: rows.filter((x) => kf(String(x.action ?? ""))).length })), f.kind, (v) => ((f.kind = v), drawTools(), drawRows()), "动作类型"));
    clear(actorDl, [...new Set(rows.map(who))].map((v) => h("option", { value: v })));
    clear(
      toolBox2,
      h("span", { class: "seg-label" }, "登录"),
      segmented([{ id: "hide", label: "不含登录", count: rows.filter((x) => !LOGIN_ACTS.has(x.action)).length }, { id: "show", label: "含登录", count: rows.length }], f.noLogin ? "hide" : "show", (v) => ((f.noLogin = v === "hide"), drawTools(), drawRows()), "登录事件"),
      actorIn,
      actorDl,
      h("span", { class: "seg-label" }, "时间"),
      segmented(RANGES.map(([id, label]) => ({ id, label })), f.range, (v) => ((f.range = v), drawTools(), drawRows()), "时间范围"),
      h("span", { class: "seg-label" }, "结果"),
      segmented([{ id: "", label: "全部" }, { id: "failed", label: "只看失败", count: rows.filter(failed).length }], f.failed ? "failed" : "", (v) => ((f.failed = v === "failed"), drawTools(), drawRows()), "结果"),
    );
  };
  const drawRows = () => (setTimeout(() => drawMore?.(), 0),
    clear(
      box,
      dataTable({
        state: { sort: "seq", asc: false },
        rows: filtered(),
        empty: rows.length ? "没有符合条件的记录" : "还没有操作记录",
        rowClass: (x) => (failed(x) ? "danger-row" : ""),
        // 控制台评审 P1-4：1024 宽容器内滚动时“时间”列冻结；动作的明细可折行；序号 ≤ 1180 收起
        stickyFirst: true,
        columns: [
          { key: "at", label: "时间", value: (x) => x.at ?? "", render: (x) => h("span", { class: "nowrap" }, fmt.full(x.at)) },
          { key: "action", label: "动作", class: "col-action", value: (x) => actionText(x.action), render: (x) => h("div", { class: "cell-2" }, ACTION_LABEL[x.action] ? h("span", { title: x.action }, ACTION_LABEL[x.action]) : mono(x.action ?? "—"), x.detail && Object.keys(x.detail).length ? h("small", {}, Object.entries(x.detail).map(detailText).join(" · ")) : null) },
          { key: "actor", label: "操作人", value: (x) => who(x), render: (x) => cell(x.actor?.id, who(x)) },
          { key: "target", label: "对象", value: (x) => targetText(x), render: (x) => (!x.target ? h("span", { class: "muted" }, "—") : x.target === x.actor?.id ? h("span", { class: "muted", title: nameOnly(targetText(x)).title ?? undefined }, "本人") : cell(x.target, targetText(x))) },
          { key: "result", label: "结果", value: (x) => (failed(x) ? 0 : 1), render: (x) => (failed(x) ? badge(/^rejected/.test(String(x.result)) ? "被拒绝" : "未完成", "danger", String(x.result ?? "")) : h("span", { class: "muted" }, "成功")) },
          { key: "seq", label: "序号", num: true, class: "muted-col opt", value: (x) => Number(x.seq) || 0 },
        ],
      }),
    ));
  const exportCsv = () => {
    const list = filtered().sort((a, b) => (Number(b.seq) || 0) - (Number(a.seq) || 0));
    saveCsv([["时间", "动作", "事件码", "操作人", "对象", "结果", "序号"], ...list.map((x) => [fmt.full(x.at), actionText(x.action), x.action ?? "", who(x), targetText(x), failed(x) ? String(x.result ?? "") : "成功", x.seq])], `操作记录-${t.tid}-${new Date().toISOString().slice(0, 10)}.csv`);
  };
  // 表尾计数跟筛选走：筛选一变就重画
  const drawMore = () => clear(more, oldest && oldest > 1 ? h("div", { class: "more" }, h("span", { class: "muted small" }, `显示 ${fmt.int(filtered().length)} 条${f.noLogin ? "（不含登录）" : ""} / 已载入 ${fmt.int(rows.length)} 条　`), btn("加载更多", () => fetchMore(), { size: "sm" })) : rows.length ? h("p", { class: "muted small center" }, `共 ${fmt.int(filtered().length)} 条${f.noLogin ? "（不含登录）" : ""} / 全部 ${fmt.int(rows.length)} 条`) : null);
  const fetchMore = () => {
    clear(more, loadingBlock("正在读取操作记录…"));
    api.get(`${api.T(t.tid)}/audit`, { limit: 100, before: oldest ?? undefined }).then(
      (r) => {
        Object.assign(labels, r.labels ?? {});
        Object.assign(kinds, r.kinds ?? {});
        rows.push(...(r.records ?? []));
        oldest = rows.length ? Math.min(...rows.map((x) => Number(x.seq) || 0)) : null;
        drawTools();
        drawRows();
        drawMore();
      },
      (e) => clear(more, e?.code === "not_ready" ? h("div", { class: "state state-notready" }, h("b", {}, "云端版本过旧"), h("p", {}, "这台控制面还不提供客户的操作记录；升级后这里会显示。")) : errorBlock(e, fetchMore)),
    );
  };
  fetchMore();
}

// 供账号详情复用
export { accountBadge };

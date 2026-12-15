/**
 * 风控确认、恢复份额、本所治理、本人名下电脑的显示规则（V55 G0⑤～⑧、G1a）。纯函数；判断在内核，这里只管怎么说。
 */
import type { Confirmation, ConfirmAction, EscrowStatus, Gate, GovernanceNotice, GovernanceOverview, OwnDevice, SecondPerson, GateAction, IsolationView } from "../api-trust.ts";
import { dayTime } from "./labels.ts";

// ─── 恢复份额 ───

/** 建团队事项、批准成员被拒，是不是因为恢复份额还没处理好。 */
export const isEscrowNotReady = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === "escrow_not_ready";

export interface EscrowView {
  tone: "ok" | "warn";
  state: string;
  /** 为什么要做（需要处理时才有） */
  why: string | null;
  /** 怎么做、要带什么 */
  how: string | null;
}
const BEFORE = "约 20 分钟，至少两人在场。";
/** 开通电脑上、管理员看到的现状。 */
export function escrowView(s: Pick<EscrowStatus, "needs" | "total" | "threshold">): EscrowView {
  const n = s.total ?? 5;
  const k = s.threshold ?? 3;
  if (s.needs === "distribute")
    return {
      tone: "warn",
      state: "还没有交给保管人",
      why: `${n} 份恢复份额都还在这台电脑上。任意 ${k} 份就能打开本所全部团队事项，放在一起等于没有分开保管，所以交给保管人之前不能建团队事项。个人事项不受影响。`,
      how: `${BEFORE}先想好 ${n} 份各由谁保管（一个人最多 ${k - 1} 份），由他们各自带 U 盘来，一个 U 盘只放一份。`,
    };
  if (s.needs === "adopt")
    return {
      tone: "warn",
      state: "还没有接回",
      why: "这台电脑是从备份恢复的，还没有接回本所原来的恢复设置。接回之前不能建团队事项，也不能批准新成员。",
      how: `${BEFORE}请任意 ${k} 位保管人带着各自的份额到场；找不齐时可以重新分发，原来的份额作废。`,
    };
  if (s.needs === "redistribute")
    return {
      tone: "warn",
      state: "没有分发记录",
      why: "这台电脑上没有份额，也没有交给谁的记录，不能确定保管人手里的还能不能用。确认之前不能建团队事项。",
      how: `${BEFORE}请任意 ${k} 位保管人带着各自的份额到场核对一次；找不齐时重新分发。`,
    };
  return { tone: "ok", state: "已交给保管人", why: null, how: null };
}
/** 首页那一行。 */
export function escrowHomeLine(s: Partial<EscrowStatus> | null): string | null {
  if (!s?.needs) return null;
  return s.needs === "distribute" ? "恢复份额还没有交给保管人，现在不能建团队事项" : s.needs === "adopt" ? "本所的恢复设置还没有接回，现在不能建团队事项" : "恢复份额没有分发记录，现在不能建团队事项";
}
/** 连接码还剩多久；到时返回 null。 */
export function codeLeft(expiresAt: string, now: number): string | null {
  const s = Math.floor((Date.parse(expiresAt) - now) / 1000);
  if (!(s > 0)) return null;
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${String(s % 60).padStart(2, "0")} 秒` : `${s} 秒`;
}

// ─── 保留期 ───

/** 天数 → “10 年”“400 天”。 */
export const daysText = (d: number): string => (d % 365 === 0 ? `${d / 365} 年` : `${d} 天`);
/** 保留期的选项：本所定了的排第一（值为空 = 按本所的），其余只给不短于它的年数。 */
export function retentionOptions(firmDays: number | null | undefined, years: readonly number[]): { value: string; label: string }[] {
  const all = years.filter((y) => !firmDays || y * 365 > firmDays).map((y) => ({ value: String(y), label: `${y} 年` }));
  return firmDays ? [{ value: "", label: `按本所规定（${daysText(firmDays)}）` }, ...all] : all;
}

// ─── 风控确认 ───

export const ACTION_WORD: Readonly<Record<ConfirmAction, string>> = { delete: "删除", release_hold: "解除保全", release_isolation: "撤销隔离" };
export const REASON_WORD: Readonly<Record<Confirmation["reason"], string>> = { early: "保留期没到，要提前删除", due: "保留期已满", other: "发起人没有写明，请向他核实" };

export interface GateView {
  kind: "free" | "ok" | "none" | "pending" | "rejected" | "expired" | "no_risk" | "stale";
  text: string;
  /** 能不能动手（删除 / 解除保全按钮） */
  go: boolean;
  /** 能不能（再）请风控确认 */
  ask: boolean;
}
/** 事项页里“风控确认”这一段说什么。latest = 这个事项这个动作最近的一份申请。 */
export function gateView(sp: SecondPerson | undefined, action: GateAction, latest: Confirmation | null, now = Date.now()): GateView {
  const w = ACTION_WORD[action];
  const what = action === "delete" ? "删除团队事项" : "解除团队事项的保全";
  if (!sp || !sp.needed) return { kind: "free", text: "", go: true, ask: false };
  const g: Gate = sp[action];
  if (g.ok) return { kind: "ok", text: `${g.confirmed_by_name ?? "风控"}已确认，${dayTime(g.until)} 前可以${w}。`, go: true, ask: false };
  if (g.reason === "governance_missing") return { kind: "stale", text: `${what}要本所风控确认。这台电脑还没有取到本所的设置，请联网等一两分钟再看。`, go: false, ask: false };
  if (g.reason === "governance_stale") return { kind: "stale", text: `本所的设置超过 7 天没有更新，现在不能${w}。请联网等一两分钟再看。`, go: false, ask: false };
  if (latest?.status === "pending") return { kind: "pending", text: `已请风控确认，等${sp.risk_names.join("、") || "风控"}处理（${latest.requested_by_name} ${dayTime(latest.requested_at)} 发起）。`, go: false, ask: false };
  if (sp.risk_names.length === 0) return { kind: "no_risk", text: `${what}要本所风控确认，本所还没有任命风控。请在网页控制台里由一位管理员或合伙人提名、另一位确认。`, go: false, ask: true };
  if (latest?.status === "confirmed") {
    const who = latest.decided_by_name ?? "风控";
    // 刚确认的等它同步过来；过了一阵还不能动手，多半是那份已经用过（解除保全每份只用一次）或确认人已不是风控——要能重新请
    if (now - Date.parse(latest.decided_at ?? "") < 5 * 60_000) return { kind: "stale", text: `${who}已确认，这台电脑还没有取到，请稍等一两分钟。`, go: false, ask: false };
    return { kind: "none", text: `${who} ${dayTime(latest.decided_at)}的确认现在不能用（已经用过，或风控换了人），要重新请风控确认。`, go: false, ask: true };
  }
  if (latest?.status === "rejected") return { kind: "rejected", text: `${latest.decided_by_name ?? "风控"}没有同意（${dayTime(latest.decided_at)}）。请先和他说清楚原因，再重新申请。`, go: false, ask: true };
  if (latest?.status === "expired") return { kind: "expired", text: "上一次申请已过期，要重新请风控确认。", go: false, ask: true };
  return { kind: "none", text: `${what}要本所风控（${sp.risk_names.join("、")}）确认；确认后 14 天内可以${w}。`, go: false, ask: true };
}
/** 事项成员页的隔离说明。 */
export function isolationLines(v: IsolationView, latest: Confirmation | null): { main: string; outside: string; release: string; ask: boolean } {
  const names = (xs: readonly { name: string | null }[]) => xs.map((x) => x.name ?? "名单里的一位同事").join("、");
  const pending = latest?.status === "pending";
  return {
    main: `这个事项设了隔离（${v.set_by ?? "本所风控"} ${dayTime(v.at)}）：只有${names(v.allowed)}可以接触。由它整理的要点和方法只能自己用，不能提交到团队或本所。`,
    outside: v.outside.length > 0 ? `${names(v.outside)}还在事项里但不在名单上，${v.is_owner ? "请移出" : "要由负责人移出"}。` : "",
    release: pending ? `${latest.requested_by_name}已申请撤销，等风控确认。` : v.bad_release ? `${v.bad_release}申请的撤销不算数：要由负责人申请。` : "",
    ask: v.is_owner && !pending,
  };
}
/** 某事项某动作最近的一份申请（撤回的不算）。 */
export function latestOf(items: readonly Confirmation[], matterId: string, action: ConfirmAction): Confirmation | null {
  return items.filter((c) => c.matter_id === matterId && c.action === action && c.status !== "withdrawn").sort((a, b) => (a.requested_at < b.requested_at ? 1 : -1))[0] ?? null;
}
/** 风控看到的事项叫法：本机看得到就写名称，看不到只写编号。 */
export const matterCall = (c: Pick<Confirmation, "title" | "matter_id">): string => c.title ?? `编号 ${shortMatter(c.matter_id)}`;
export const shortMatter = (id: string): string => id.replace(/^mat_/, "").slice(0, 8);

// ─── 首页 ───

export interface TrustHome {
  devices: OwnDevice[];
  decide: Confirmation[];
  escrow: string | null;
  notices: GovernanceNotice[];
}
export const EMPTY_TRUST: TrustHome = { devices: [], decide: [], escrow: null, notices: [] };
export const unreadOf = (n: GovernanceNotice): boolean => !(n.read_at ?? n.read);
/** 要本人点一下的（占首页“待我决定”的位置）：自己名下的新电脑、等风控本人确认的。 */
export const trustMust = (t: TrustHome): number => t.devices.length + t.decide.length;
/** 只提一句的：恢复份额、没看过的要紧通知（由我确认的、我名下新电脑的那两类另有专门的行，不重复说）。 */
export function trustQuiet(t: TrustHome): { key: string; text: string; go: "escrow" | "gov"; urgent: boolean }[] {
  const own = new Set(["confirm_requested", "device_added"]);
  const ns = t.notices.filter((n) => unreadOf(n) && n.level !== "info" && !own.has(n.kind));
  return [
    ...(t.escrow ? [{ key: "escrow", text: t.escrow, go: "escrow" as const, urgent: false }] : []),
    ...ns.slice(0, 1).map((n) => ({ key: n.id, text: ns.length > 1 ? `${n.title}，另有 ${ns.length - 1} 条本所通知没看` : n.title, go: "gov" as const, urgent: n.level === "critical" })),
  ];
}

// ─── 本所治理 ───

/** “本所设置”这一行的新旧。 */
export function governanceFresh(g: GovernanceOverview): { tone: "ok" | "warn"; text: string } {
  if (!g.available) return { tone: "warn", text: g.supported === false ? "中软服务还没有升级到能下发本所设置的版本，升级后这里会自动显示。" : "还没有取到本所的设置，请连上网络后再看。" };
  if (g.stale) return { tone: "warn", text: "本所的设置超过 7 天没有更新：删除团队事项、解除保全暂时做不了。请连上网络。" };
  return { tone: "ok", text: "" };
}
/** 待换密钥一行：影响到谁。 */
export function rekeyText(x: { people: string[]; devices: number }): string {
  const who = [x.people.length ? `${x.people.join("、")}已离开` : "", x.devices ? `${x.devices} 台已停用的电脑` : ""].filter(Boolean).join("，");
  return `${who}，这个事项还没有换用新的密钥。同步时会自动更换；一直列在这里的，请打开这个事项看一眼。`;
}
/** 审计导出的日期：缺省最近 90 天（北京时间）。 */
export function auditRange(now: number, days = 90): { from: string; to: string } {
  const d = (t: number) => new Date(t + 8 * 3_600_000).toISOString().slice(0, 10);
  return { from: d(now - (days - 1) * 86_400_000), to: d(now) };
}

// ─── 按事项关闭外部检索（恢复第 8 项） ───
/** 事项头“联网检索”一行的说明。客户要求不上云、敏感的规则在前：它们本来就更严。 */
export function searchLine(o: { level: string; refused: boolean; blocked: boolean | null | undefined }): string {
  if (o.level === "L3b" || o.refused) return "不可用";
  if (o.blocked) return "已关闭：联网检索、专业数据库和打开网页都不用，只查本机法规库";
  return o.level === "L3a" ? "只发改写后的一般性查询，每一条都要你确认" : "自动去掉当事人名称后发出；含当事人名称的要你确认";
}
/** 点了之后说的话。 */
export const searchBlockDone = (want: boolean, r: { blocked: boolean; pending: boolean }): string =>
  want ? "已关闭本事项的外部检索，同事的电脑同步后也不再检索" : r.pending ? "已申请恢复。要本所另一位管理员、合伙人或风控在控制台同意，同意之前仍然关着" : "已恢复本事项的外部检索";

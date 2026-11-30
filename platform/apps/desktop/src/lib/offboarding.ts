/**
 * 成员离所（v9.3 第 14 批续 B-10；评审 Z4 §五第 5 项、P1-8）的文字：离所的人自己的交接清单、管理员“移出律所”前的提醒、成员表的状态。
 * 律师层不讲“控制成员、中继、密钥、吊销”：说“同事之间同步的管理权”“停用电脑”。纯函数。
 */
import type { OffboardingItem, RosterMember } from "../api.ts";

/** 交接清单的一行：现在的状态与要做的事。 */
export function offboardingRow(it: OffboardingItem): { state: string; action: "archive" | "handoff" | "none"; candidates: OffboardingItem["colleagues"] } {
  if (it.colleagues.length === 0) {
    const where = it.closed ? "已结案" : it.scope === "team" ? "事项里已没有在用的同事" : "只在这台电脑上";
    if (it.status === "ok") return { state: `${where} · 已导出归档`, action: "none", candidates: [] };
    return { state: `${where} · ${it.archived_at ? "导出后又有改动，要重新导出" : "还没有导出归档"}`, action: "archive", candidates: [] };
  }
  if (it.status === "needs_owner") return { state: "除你之外没有别的负责人：交给一位同事", action: "handoff", candidates: it.colleagues };
  if (it.status === "needs_handoff") return { state: "同事之间同步的管理权在你这里：交给一位负责人", action: "handoff", candidates: it.colleagues.filter((c) => c.role === "owner") };
  return { state: "已有别的负责人，不用再做什么", action: "none", candidates: [] };
}

/** 第 74 批（D-314）：本次交接完的一件（本人已不是负责人，不在清单里了）：“✓「标题」：内核的结果原句”。纯函数。 */
export function handedLine(title: string, note: string): string {
  return `✓「${title}」：${note || "已交给同事"}`;
}

/**
 * 第 74 批（D-317，U-5）：交接完以后怎么离开——back = 还有别的可用工作空间；studio = 云端会为没有别的工作空间的人开个人工作室；
 * 不知道（旧内核、取不到）时照原来的说法。第 74 批 FX2（D-329）：trial = 工作室带不带试用额度（云端 person.exit_studio_trial；不知道为 null，不提额度）。纯函数。
 */
export interface LeaveHow {
  back?: boolean | null;
  studio?: boolean | null;
  trial?: boolean | null;
}
export function leaveHow(o: LeaveHow = {}): string {
  if (o.back === false && o.studio === true) {
    const q = o.trial === true ? "，带试用额度" : o.trial === false ? "；工作室没有 AI 额度，要用 AI 请购买套餐或联系中软" : "";
    return `可以直接退出团队（退出后会为你开一个个人工作室，与团队完全隔离${q}），或请管理员在“设置 · 团队”里把你移出。`;
  }
  if (o.back === false && o.studio === false) return "这是你唯一的工作空间，不能自己退出：请管理员在“设置 · 团队”里把你移出（移出后登录不了，要回来需管理员重新启用）。";
  return "可以直接退出团队，或请管理员在“设置 · 团队”里把你移出。";
}

/** 清单顶上的一句话。how = 交接完以后怎么离开（leaveHow 的上下文；缺省按原来的说法）。 */
export function offboardingSummary(r: { matters: OffboardingItem[]; pending: number } | null, how: LeaveHow = {}): string {
  if (!r) return "";
  if (r.matters.length === 0) return `你没有负责的事项，不用交接。${leaveHow(how)}`;
  if (r.pending === 0) {
    // 第 74 批 FX9（设计评分 P21）：导出过归档才提“归档”；交给“团队负责人”（团队空间不说“律所”）
    const archived = r.matters.some((m) => !!m.archived_at);
    const hand = archived ? "请把导出的归档交给团队负责人，再" : "";
    if (how.back === false && how.studio === false) return `都交接好了。${hand}请管理员在“设置 · 团队”里把你移出（这是你唯一的工作空间，不能自己退出；移出后登录不了，要回来需管理员重新启用）。`;
    const next = leaveHow(how).replace(/^可以直接/, "");
    return archived ? `都交接好了。${hand}${next}` : `都交接好了。可以${next}`;
  }
  return `你负责的 ${r.matters.length} 个事项里，还有 ${r.pending} 个没有交接好。`;
}

/** 管理员“移出律所”前的提醒：后果、本机知道的还没交接的事项、本机看不到的部分。 */
export function removalLines(p: { name: string | null; active_devices: number; matters: { title: string; relay_controller: boolean }[] }): string[] {
  const who = p.name ?? "这位同事";
  const lines = [
    `移出后，${who} 的${p.active_devices > 1 ? ` ${p.active_devices} 台` : ""}电脑不能再同步、不能用 AI、不能导出，并空出 1 个账号名额。他电脑上已有的事项仍在那台电脑上，无法远程删除——请按律所制度收回电脑；已经复制或导出的文件也收不回来。`,
    `请先确认 ${who} 已在自己电脑的“设置 · 团队 · 离所交接”里交接完：只在他电脑上的事项要导出归档交给律所；这台电脑看不到他自己的事项。`,
  ];
  if (p.matters.length > 0) {
    lines.push(
      `这台电脑知道 ${who} 还负责下面 ${p.matters.length} 个团队共享事项、还没交给别人：${p.matters.map((m) => `「${m.title}」`).join("、")}。没交接就移出，这些事项以后加人、移人要联系 Kimi Work 客服。`,
    );
  }
  return lines;
}

/** 成员表的状态一栏。 */
export function memberStatusText(m: Pick<RosterMember, "status" | "is_me" | "removal">): string {
  if (m.status === "removed") return m.removal && !m.removal.seat_released ? "已移出 · 名额还没有空出（会自动再试）" : "已移出";
  if (m.status === "devices_stopped") return "电脑都已停用（还在律所，名额未空出）";
  return m.is_me ? "正常（你）" : "正常";
}

/** 成员显示名：本机不认识的成员（不是在这台电脑上邀请的）给一个看得出是谁的占位。 */
export function memberLabel(m: Pick<RosterMember, "name" | "member_id" | "is_me">): string {
  if (m.name) return m.name;
  if (m.is_me) return "你";
  return `成员 ${m.member_id.slice(-6)}`;
}

/** 离所归档的建议文件名（复核 R15A-15）：不带事项标题（常含当事人名称），用事项编号后六位与日期。 */
export function offboardArchiveName(matterId: string, today = new Date()): string {
  return `离所归档-${matterId.replace(/[^A-Za-z0-9]/g, "").slice(-6)}-${today.toISOString().slice(0, 10)}.zip`;
}

import { relayExpiringText } from "./team-matters.ts";
/**
 * 侧栏底部用户卡的文字（v9.3 第 15 批；复核 R15B-23）。纯函数。
 * 还没取到内核状态（启动中、内核重启的那几秒）时说“正在连接…”，不说“本机 / 开发形态”——那几个字只属于确实没有激活记录的开发形态。
 */
export interface UserCardMe {
  name: string | null;
  firm: string | null;
  /** 安装形态（第 46 批）：试用版没有律所名时写“试用版”，不写“开发形态”。 */
  edition?: "trial" | "release" | "dev" | null;
}

export function userCardText(me: UserCardMe | null, foot: { title: string; note: string }): { name: string; firm: string | null; avatar: string; tooltip: string } {
  const status = foot.note ? `${foot.title}：${foot.note}` : foot.title;
  if (!me) return { name: "正在连接…", firm: null, avatar: "我", tooltip: `设置 · ${status}` };
  return { name: me.name ?? "本机", firm: me.firm ?? (me.edition === "trial" ? "试用版" : me.edition === "release" ? null : "开发形态"), avatar: (me.name ?? me.firm ?? "我").slice(0, 1), tooltip: `设置 · ${status}` };
}

/**
 * 用户卡底部那一行（状态点、一句话、点开去哪）。正常时“本机运行 · 防护正常”；出问题时变色并说明。
 * 有入组申请等这台电脑批准（v9.3 B-3 余项）：亮橙点、说“有 N 个入组申请等你批准”（第 47 批：申请也可能是自己账号的新电脑，不再说“同事”），点开直接到“管理 · 成员”；
 * 联网记录需要核对比它更要紧，排在前面。
 */
export function sidebarFoot(s: {
  gate: boolean | null;
  unresolved: number;
  execOk: boolean | null;
  pendingJoins: number;
  /** 管理员电脑：同事之间同步还有几天到期（7 天内）。 */
  relayExpiring?: number | null;
  /** 第 74 批（D-319）：已过期（管理员：去续期；成员：请提醒管理员）。 */
  relayExpired?: boolean;
  /** 第 74 批（D-319）：这台电脑不是管理员——只提示“请提醒管理员续期”。 */
  relayMember?: boolean;
  /** 第 74 批（D-319）：律所版另一位管理员已发起开通 / 续期、等你确认（只管理员电脑）。 */
  relayPending?: "enable" | "renew" | null;
  /** 第 74 批 FX9（M2）：这台电脑持有律所根、还没导出过整机恢复包（团队 / 律所空间）。 */
  firmRootUnbacked?: boolean;
}): {
  title: string;
  note: string;
  tone: "dot-off" | "dot-warn" | "dot-ok";
  href: string;
} {
  if (s.gate === null) return { title: "正在启动…", note: "", tone: "dot-off", href: "/connections/backup" };
  if (s.unresolved > 0) return { title: "有联网记录需要核对", note: `${s.unresolved} 条因中断无法确认是否发出`, tone: "dot-warn", href: "/connections/backup" };
  // 第 72 批（D-304）：入组申请 = 团队里待确认的电脑，在“设置 · 团队 · 电脑待确认”处理
  if (s.pendingJoins > 0) return { title: `有 ${s.pendingJoins} 台电脑等你确认`, note: "", tone: "dot-warn", href: "/connections/team" };
  // 第 74 批（D-319）：律所版另一位管理员已发起、等你确认（比“几天后到期”更要紧：不确认就不生效）
  if (s.relayPending && !s.relayMember) return { title: `另一位管理员已发起${s.relayPending === "renew" ? "续期" : "开通"}，等你确认`, note: "到“设置 → 团队”确认", tone: "dot-warn", href: "/connections/team" };
  // 第 74 批（D-319）：已过期提醒不消失；成员一侧只提示、不给续期入口（点开是团队页，续期要管理员在自己的电脑上确认）
  if (s.relayExpired)
    return s.relayMember
      ? { title: "同事之间同步已暂停", note: "本所规则已过期，请提醒管理员续期", tone: "dot-warn", href: "/connections/team" }
      : { title: "同事之间同步已过期，已暂停", note: "到“设置 → 团队”续期", tone: "dot-warn", href: "/connections/team" };
  // 第 73 批（D-309）：同事之间同步到期前 7 天提醒管理员续期；第 74 批：成员同样提示（请提醒管理员续期）
  const exp = relayExpiringText(s.relayExpiring);
  // 第 74 批 FX9（设计评分 P7-3）：侧栏只放一行短标题（原成员侧“本所同事之间同步 1 天后到期”在 1440 折两行、960 折三行），细节在团队页
  if (exp) return s.relayMember ? { title: exp, note: "请提醒管理员续期", tone: "dot-warn", href: "/connections/team" } : { title: exp, note: "到“设置 → 团队”续期", tone: "dot-warn", href: "/connections/team" };
  // 第 74 批 FX9（M2，设计评分第二轮）：律所根未备份——侧栏常显一行，直到导出（原为弹窗）
  if (s.firmRootUnbacked) return { title: "恢复包还没导出", note: "到“设置 → 团队”导出恢复包", tone: "dot-warn", href: "/connections/team" };
  if (s.execOk === false) return { title: "本机运行 · 代码分析暂不可用", note: "其余功能正常", tone: "dot-warn", href: "/connections/backup" };
  return { title: "本机运行 · 防护正常", note: "", tone: "dot-ok", href: "/connections" };
}

/**
 * 删除回执的律师语言（第 73 批，11c T13）：回执是律师留作合规证明的东西——正文只写这台电脑删了什么、哪些副本还在谁那里、能不能恢复；
 * 内核签名回执里的原话（密钥包裹、令牌表、Agent 会话、签名事件链、同步段、不是读者等实现词）收进“删除清单”展开项，原样保留可核对。纯函数。
 */
export interface ReceiptCopy {
  where: string;
  status: string;
  note: string;
}

/** 副本所在 → 律师看得懂的叫法（内核 copies[].where 原话；没认出的去掉括注）。 */
const WHERE_TEXT: readonly [RegExp, string][] = [
  [/^本机/, "这台电脑"],
  [/^负责人与其他同事的电脑/, "负责人与其他同事的电脑"],
  // 第 74 批（修复 FX5，A·P2-5）：负责人已删除后，同事删本机副本的回执分开写负责人与其他同事
  [/^负责人的电脑/, "负责人的电脑"],
  [/^其他同事的电脑/, "其他同事的电脑"],
  [/^其他成员设备/, "同事的电脑"],
  // 第 74 批 FX9（设计评分 P14）：律所版与团队版同一说法“本所”（产品里“本所规则”“本所同事之间同步”同口径）
  [/^律所共享文件夹/, "本所共享文件夹"],
  [/^中软共享中继/, "中软上的加密副本"],
  [/^律所恢复托管/, "本所的恢复托管"],
  [/^已外发的内容/, "已发给 AI 和联网检索的内容（已换成代号）"],
  [/^已导出或下载的文件/, "导出或下载过的文件"],
  [/^本应用的自动备份/, "本应用的自动备份"],
  [/^电脑与律所的系统备份/, "电脑与本所的系统备份"],
  [/^中软通知服务/, "期限提醒（中软通知服务）"],
  [/^已送达其他设备的期限提醒/, "已送到其他设备的期限提醒"],
  [/^挂载原件/, "你文件夹里的原文件"],
];

export function receiptWhere(where: string): string {
  for (const [re, text] of WHERE_TEXT) if (re.test(where)) return text;
  return where.replace(/（[^）]*）/g, "").trim() || where;
}

/** 状态 → 一个短词（“状态”列不折行）。 */
const STATUS_TEXT: Readonly<Record<string, string>> = { deleted: "已删除", kept: "保留", pending: "待删除", irrevocable: "无法撤回" };
export function receiptStatus(status: string): string {
  return STATUS_TEXT[status] ?? status;
}

/** “待删除”按副本说清什么时候删（实拍：系统备份写“待删除”像是本产品会去删）。 */
const PENDING_TEXT: readonly [RegExp, string][] = [
  [/^电脑与律所的系统备份/, "按备份保留期删除"],
  [/^本应用的自动备份/, "下次备份后删除"],
  [/^其他成员设备|^已送达其他设备/, "对方上线后删除"],
  [/^中软通知服务/, "联网后删除"],
  // 第 74 批（D-320）：负责人删除团队共享事项后，中软上的副本这次没删成——这台电脑联网、同步恢复后自动删除
  [/^中软共享中继/, "联网后自动删除"],
  [/^其他同事的电脑/, "由他们各自删除"],
];

/** 负责人已删除这个事项（同事删本机副本的回执；新回执单列“负责人的电脑 已删除”，此前的回执只在说明里写“负责人已删除这个事项”）。纯函数。 */
export function receiptOwnerDeleted(copies: readonly ReceiptCopy[]): boolean {
  return copies.some((c) => (/^负责人的电脑/.test(c.where) && c.status === "deleted") || (/^负责人与其他同事的电脑/.test(c.where) && /^负责人已删除这个事项/.test(c.note)));
}

/** 正文那张表：不涉及的不列；这台电脑排第一。 */
export function receiptRows(copies: readonly ReceiptCopy[]): { where: string; status: string; tone: "deleted" | "kept" | "other" }[] {
  return copies
    .filter((c) => c.status !== "none")
    .map((c) =>
      // 此前的回执（负责人已删除时仍写“负责人与其他同事的电脑 保留”）：正文改按说明如实写，删除清单里原话不动
      /^负责人与其他同事的电脑/.test(c.where) && c.status === "kept" && /^负责人已删除这个事项/.test(c.note) ? { ...c, where: "其他同事的电脑", status: "pending" } : c,
    )
    .map((c) => ({
      where: receiptWhere(c.where),
      status: c.status === "pending" ? (PENDING_TEXT.find(([re]) => re.test(c.where))?.[1] ?? receiptStatus(c.status)) : receiptStatus(c.status),
      tone: c.status === "deleted" ? ("deleted" as const) : c.status === "kept" ? ("kept" as const) : ("other" as const),
    }));
}

/** 标题：用事项名称（内核删除时把名称换成了占位，名称只在删除当时的页面上还知道；不知道时写“已删除的事项”）。 */
export function receiptTitle(localCopy: boolean, title: string | null | undefined): string {
  const head = localCopy ? "已从这台电脑删除" : "已删除这个事项的数据";
  return title ? `${head}：${title}` : localCopy ? "已从这台电脑删除这个事项" : "已删除的事项";
}

/**
 * 能不能恢复（一句）。ownerDeleted（同事删本机副本、负责人已删除这个事项）时不再说“负责人那边的事项照旧”（第 74 批修复 FX5，A·P2-5）。
 */
export function receiptRestoreText(localCopy: boolean, ownerDeleted = false): string {
  if (localCopy && ownerDeleted) return "这台电脑上删除的内容无法恢复；负责人已删除这个事项，中软上的加密副本也已删除（7 天内清除，备份里的旧副本再过 14 天内清除）。";
  return localCopy
    ? "这台电脑上删除的内容无法恢复；负责人那边的事项照旧，需要时请负责人重新把你加进来。"
    : "这台电脑上删除的内容无法恢复；其余副本按上表各自的时间删除。";
}

/**
 * 第 74 批 FX9（设计评分 P14-3）：“删除清单”里内核回执的原话换成白话——律师要能把这份证明交给客户。
 * 只改显示；保存的删除证明（签名回执 JSON）保留原话，供核对签名。纯函数。
 */
const PLAIN: readonly [RegExp, string][] = [
  [/[（(]\s*G1\s*[）)]/g, ""],
  [/[（(]\s*隐私安全增量评审\s*F\d+\s*[）)]/g, ""],
  [/隐私安全增量评审\s*F\d+/g, ""],
  [/[（(]\s*密码学擦除\s*[）)]/g, "（钥匙已销毁，内容再也解不开）"],
  [/密码学擦除/g, "销毁钥匙"],
  [/密钥包裹行|密钥包裹|托管包裹行|托管包裹/g, "解密用的钥匙"],
  [/令牌化后的内容/g, "已换成代号的内容"],
  [/令牌表/g, "代号对照表"],
  [/当事人词典/g, "当事人名单"],
  [/Agent\s*会话及工作区|Agent\s*会话/g, "AI 助手的工作记录"],
  [/审计与签名事件链保留元数据/g, "操作记录只留时间与动作（防篡改）"],
  [/签名事件链/g, "防篡改记录"],
  [/同步删除指令/g, "删除通知"],
  [/同步段/g, "同步内容"],
  [/导入副本块/g, "导入的材料副本"],
  [/本事项密钥/g, "本事项的钥匙"],
  [/账本快照/g, "数据快照"],
  [/块的密文/g, "加密文件"],
  [/本机（本设备）/g, "这台电脑"],
  [/^其他成员设备$/g, "同事的电脑"],
  [/块文件/g, "加密文件"],
  [/材料块/g, "材料的加密文件"],
  [/的块(?=[随与，；。、）)]|$)/g, "的加密文件"],
  [/中软共享中继/g, "中软"],
  [/律所/g, "本所"],
];
export function receiptPlain(text: string): string {
  let t = text;
  for (const [re, to] of PLAIN) t = t.replace(re, to);
  return t.replace(/——\s*$/, "").replace(/\s{2,}/g, " ").trim();
}

/**
 * 第 74 批修复 FX5（真实端到端验收 A·P3-6）：中软上的加密副本已删除时，正文表下补一句“7 天内清除”（原来只在展开的删除清单里）。
 * 没有这一项或没删成时为空串。纯函数。
 */
export function receiptRelayNote(copies: readonly ReceiptCopy[]): string {
  return copies.some((c) => /^中软共享中继/.test(c.where) && c.status === "deleted") ? "中软上的加密副本已删除，7 天内清除，备份里的旧副本再过 14 天内清除。" : "";
}

/** 正文里的回执编号只写前 8 位（去掉 drc_ 前缀）；完整编号在“删除清单”与保存的删除证明里（11d）。纯函数。 */
export function shortReceiptId(id: string): string {
  return id.replace(/^drc_/, "").slice(0, 8);
}

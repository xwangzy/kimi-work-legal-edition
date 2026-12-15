/**
 * 现在为什么不能用 AI（V55 恢复第 6 项）：内核给代码、一句话与下一步（packages/kernel/src/services/ai-block.ts 一处写好），
 * 界面只管显示与跳转，不再按中文去猜。
 */
export interface AiBlock {
  code: string;
  text: string;
  next: { to: "basis" | "matter" | "login" | "usage" | "network"; label: string } | null;
  /** 只提示、不拦（断网：可能马上就好）。 */
  soft: boolean;
}
/** 真的拦住了（断网只提示）。 */
export const aiStopped = (b: AiBlock | null | undefined): b is AiBlock => !!b && !b.soft;

/** 接口拒绝时错误里带的那一份（detail.ai_block）。 */
export function aiBlockOfError(e: unknown): AiBlock | null {
  const b = (e as { detail?: { ai_block?: unknown } | null } | null)?.detail?.ai_block as Partial<AiBlock> | undefined;
  return b && typeof b.code === "string" && typeof b.text === "string" ? { code: b.code, text: b.text, next: b.next ?? null, soft: b.soft === true } : null;
}

/** 去哪：依据在这个事项的页上记；登录由外壳接管（先让它重新取一次登录状态）；“改为使用 AI”就地确认，不跳页。 */
export function aiBlockTarget(b: AiBlock, matterId: string): { path: string | null; anchor: string | null; refreshAccount?: boolean } | null {
  const mid = encodeURIComponent(matterId);
  switch (b.next?.to) {
    case "basis":
      return { path: `/matter/${mid}/basis`, anchor: null };
    case "login":
      return { path: null, anchor: '[data-auth-page="relogin"] input', refreshAccount: true };
    case "usage":
      return { path: "/connections/usage", anchor: "#sec-usage" };
    case "network":
      return { path: "/connections/backup", anchor: "#sec-conn" };
    default:
      return null;
  }
}

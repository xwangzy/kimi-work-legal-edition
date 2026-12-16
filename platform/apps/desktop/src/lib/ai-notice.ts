/**
 * 首次使用 AI 的数据去向告知（第 51 批，D-216）。告知对象是律师本人：数据去哪、谁处理、AI 结果都是草稿须你核对。
 * 它不是客户授权（客户授权按事项另记，见 lib/authorization.ts），也不是闸门：看过一次（按告知版本）就不再出现；
 * 内核没有这个接口（旧版本）或读取失败时不拦，照常继续。界面由 components/AiNotice.tsx 的宿主渲染（挂在 AskHost 里）。
 */
export interface AiNoticeState {
  version: string;
  needs_ack: boolean;
}

/** 第 79 批：从哪里发起（office = 通用办公：不挂事项、不换代号，告知第二条要如实写）。 */
export type AiNoticeContext = "default" | "office";
type Host = (version: string, ctx: AiNoticeContext) => Promise<boolean>;
let host: Host | null = null;

export function setAiNoticeHost(h: Host | null): void {
  host = h;
}

/**
 * 发起 AI 之前调用：需要告知时弹出说明，律师点“我知道了，继续”后记下版本并返回 true；点“先不用”返回 false（调用方不发起）。
 * get / ack 由调用方传入（便于单测）。
 */
export async function ensureAiNotice(get: () => Promise<AiNoticeState>, ack: (version: string) => Promise<unknown>, ctx: AiNoticeContext = "default"): Promise<boolean> {
  let st: AiNoticeState;
  try {
    st = await get();
  } catch {
    return true;
  }
  if (!st.needs_ack || !host) return true;
  const ok = await host(st.version, ctx);
  if (!ok) return false;
  // 记录失败不拦（下次再说明一次）
  await ack(st.version).catch(() => undefined);
  return true;
}

/** 律师点了“先不用”时给调用方的说明。 */
export const AI_NOTICE_DECLINED = "没有开始：你选择了先不用 AI。需要时再点开始即可。";

/**
 * 第 74 批（修复 FX5，真实端到端验收 A·P1-2）：“开始用 AI 之前”告知与“设置 · 数据去向”页首的总述按工作空间如实写。
 * 个人空间维持原话（案卷只在这台电脑、不上传到任何地方）；团队空间（含律所版）里团队共享事项的材料与成果会经中软加密同步到
 * 事项成员的电脑、中软保存打不开的加密副本——与 D-312 / D-323 授权卡“选团队共享时已发生”同一口径，不再写“不上传到任何地方”。
 */
export type ResidencySpace = "personal" | "team";

/** 工作空间 → 说法：团队空间、律所版（律所根签发、未标空间）、或本所开过团队共享（同事之间同步 / 共享文件夹）的都按团队写。纯函数。 */
export function residencySpaceOf(kind: "personal" | "team" | null | undefined, issuer: "firm_root" | "account_ca" | null | undefined, teamSharing = false): ResidencySpace {
  if (kind === "team" || teamSharing) return "team";
  if (kind === "personal") return "personal";
  return issuer === "firm_root" ? "team" : "personal";
}

/**
 * 第一条要点“案卷存在哪”。where = notice（首次用 AI 的告知）/ page（数据去向页首，可打印给客户）；
 * via = 团队共享走哪条路：relay 经中软同事之间同步（缺省），folder 只开了律所指定的共享文件夹（旧开发形态，不经中软）。纯函数。
 */
export function residencyPoint(space: ResidencySpace, where: "notice" | "page", via: "relay" | "folder" = "relay"): { title: string; body: string } {
  if (space === "personal") {
    return { title: "案卷只在这台电脑", body: where === "page" ? "原件、成果和代号对照表加密保存在本机，不上传到任何地方。" : "原件、成果和代号对照表加密保存在本机。" };
  }
  const local = where === "page" ? "原件、成果和代号对照表加密保存在本机，不上传。" : "原件、成果和代号对照表加密保存在本机。";
  const team =
    via === "folder"
      ? "团队共享事项经律所指定的共享文件夹加密同步给事项成员。"
      : where === "page"
        ? "团队共享事项经中软加密同步到事项成员的电脑，中软只保存打不开的加密副本。"
        : "团队共享事项经中软加密同步给事项成员，中软打不开内容。";
  return { title: "只有我的事项只在这台电脑", body: `${local}${team}` };
}

/** 数据去向页首第三条“中软留下什么”：团队空间里中软还保存团队共享事项的加密副本，“不保存内容”只说 AI 请求。纯函数。 */
export function relayPoint(space: ResidencySpace): { title: string; body: string } {
  return space === "personal"
    ? { title: "中转不留正文", body: "中软的转发服务只转发，不保存正文，只记录账号与用量。后面的模型平台是否留存、在哪里处理，还在取得书面确认。" }
    : { title: "AI 请求：中转不留正文", body: "中软的转发服务转发 AI 请求时不保存正文，只记录账号与用量。后面的模型平台是否留存、在哪里处理，还在取得书面确认。" };
}

/**
 * 上手引导（第 75 批，D-331）：悬浮式、分步、锚到真实位置——替代首页嵌入式“上手清单”。纯数据与纯函数，可单测。
 *
 * 两层：
 *  1. 界面导览（components/GuideTour.tsx，第一版聚光讲解的交互）：新账号第一次进首页自动打开一次；按角色给步骤（guideTourSteps）。
 *  2. 上手进度浮标（components/GuideCoach.tsx）：主区右下角一枚小浮标“上手 2/5”，点开是悬浮面板，五步按真实数据打勾，
 *     “去做”跳到对应位置并在目标旁弹一枚情境提示。不占首页版面。
 *
 * 五步只看真实数据（内核 guide.progress）：建事项 → 加材料 → 选法律方法 → 发起任务 → 复核并交付成果。
 * 账号级状态（云端 onboarding.completed_at / dismissed_at）跨电脑、跨重装；第 75 批复评 P1-4 起五步的完成情况（steps）与
 * “看过导览”（tour_seen_at）也按账号记在云端：这台电脑做完的步骤上报一次（只有步骤名），别的电脑上做过的算数、不再重弹导览。
 * 本机只记“浮标收成圆点”“主动重新打开过”“这台电脑的提示点过知道了”（以及旧云端时的“导览看过”）。
 * 设备级的备份、恢复包、律所根备份不进这五步（由首页恢复包提示、律所根提示与“备份与安全”承担）。
 */
import { accountDigest, type GuideStep, type GuideStore } from "./guide-steps.ts";

export interface OnboardProgress {
  own_matters: number;
  created_matters?: number;
  shared_matters?: number;
  materials: number;
  runs: number;
  deliverables: number;
  /** 第 75 批：带法律方法的任务数（旧内核没有：按“发起过任务”近似）。 */
  method_runs?: number;
  /** 第 75 批：被复核签发或导出过的成果数（旧内核没有：按“有成果”近似）。 */
  delivered?: number;
  latest_matter_id: string | null;
  latest_run: { run_id: string; matter_id: string } | null;
}

export type OnboardStepKey = "matter" | "material" | "method" | "task" | "deliver";
export type OnboardRole = "personal" | "team_admin" | "team_member";

export interface OnboardStep {
  key: OnboardStepKey;
  title: string;
  body: string;
  cta: string;
  done: boolean;
}

const STEPS: readonly { key: OnboardStepKey; title: string; body: string; cta: string }[] = [
  { key: "matter", title: "建一个事项", body: "一个案件或项目一个事项，写明我方立场；写好任务按发送时也能就地建", cta: "去建" },
  { key: "material", title: "加材料", body: "点输入框左下“+”导入合同、起诉状、证据等", cta: "去导入" },
  { key: "method", title: "选法律方法", body: "审合同、整理案卷、起草文书……每种方法写明会得到什么", cta: "去选" },
  { key: "task", title: "发起任务", body: "写清要做的事，先看计划再开始", cta: "去发起" },
  { key: "deliver", title: "复核并交付成果", body: "AI 写的是草稿：复核后签发，或下载 Word、导出 PDF 交出去，都算完成这一步", cta: "去复核" },
];

/** 第 2 步的说法按空间：个人空间只存本机；团队空间里团队共享事项的材料会同步给同事（第 73 批 D-310）。 */
function materialBody(role: OnboardRole): string {
  return role === "personal" ? "点输入框左下“+”导入合同、起诉状、证据等（只存在本机）" : "点输入框左下“+”导入材料；团队共享事项的材料会同步给同事，只有我的事项只在本机";
}

/** 这台电脑上的真实数据完成了哪几步（不含别的电脑上做过的）。纯函数。 */
export function localStepKeys(p: OnboardProgress): OnboardStepKey[] {
  const method = typeof p.method_runs === "number" ? p.method_runs > 0 : p.runs > 0;
  const delivered = typeof p.delivered === "number" ? p.delivered > 0 : p.deliverables > 0;
  const done: Record<OnboardStepKey, boolean> = { matter: p.own_matters > 0, material: p.materials > 0, method, task: p.runs > 0, deliver: delivered };
  return STEPS.map((s) => s.key).filter((k) => done[k]);
}

/** 这台电脑上什么都还没有（没有事项、材料、任务）。纯函数。 */
export function deviceEmpty(p: OnboardProgress): boolean {
  return p.own_matters === 0 && p.materials === 0 && p.runs === 0;
}

/** 五步（第 75 批复评 P1-4：账号级——这台电脑做完的，或云端记着在别的电脑上做完的，都算完成）。 */
export function onboardSteps(p: OnboardProgress, role: OnboardRole = "personal", accountSteps: readonly string[] = []): OnboardStep[] {
  const local = new Set<string>(localStepKeys(p));
  const done = (k: OnboardStepKey) => local.has(k) || accountSteps.includes(k);
  return STEPS.map((s) => ({
    ...s,
    ...(s.key === "matter" && p.own_matters > 0 && p.created_matters === 0 && (p.shared_matters ?? 0) > 0 ? { title: "已有事项", body: `同事把你加进了 ${p.shared_matters} 个事项；自己的事项也可以随时新建` } : {}),
    ...(s.key === "material" ? { body: materialBody(role) } : {}),
    done: done(s.key),
  }));
}

export function doneCount(steps: readonly OnboardStep[]): number {
  return steps.filter((s) => s.done).length;
}

/** 下一步：第一项没做完的（都做完为 null）。 */
export function nextStep(steps: readonly OnboardStep[]): OnboardStep | null {
  return steps.find((s) => !s.done) ?? null;
}

/** “去做”去哪、提示指向哪（data-tour 锚点）。 */
export type OnboardAction = { kind: "new_matter" } | { kind: "home"; hint: string } | { kind: "nav"; path: string; hint?: string };

export function onboardAction(key: OnboardStepKey, p: OnboardProgress, doneElsewhere: readonly string[] = []): OnboardAction {
  switch (key) {
    case "matter":
      return { kind: "home", hint: "composer" };
    case "material":
      return p.own_matters > 0 ? { kind: "home", hint: "composer-add" } : { kind: "new_matter" };
    case "method":
      return { kind: "home", hint: "scenarios" };
    case "task":
      return { kind: "home", hint: "composer" };
    case "deliver":
      if (p.latest_run) return { kind: "nav", path: `/run/${p.latest_run.run_id}/${p.latest_run.matter_id}` };
      // 第 75 批第二轮评审 N8：这台电脑上还没有任务（换了电脑，前几步在别的电脑上做的）——不跳到空的成果页，就地说明
      // 第三轮复核 R7：只有账号在别的电脑上发起过任务时才说“到做过任务的电脑上交付”；从没发起过的，先发起一件
      if (p.runs > 0) return { kind: "nav", path: "/deliverables", hint: "nav-deliverables" };
      return doneElsewhere.includes("task") ? { kind: "home", hint: "composer#deliver-elsewhere" } : { kind: "home", hint: "composer#deliver-first" };
  }
}

/** 情境提示的说法（锚点 → 一句话）。 */
export const HINT_TEXT: Readonly<Record<string, string>> = {
  composer: "在这里写要做的事，按发送；还没选事项时会请你就地建一个",
  "composer-add": "点“+”导入材料，导入后在这个事项里都能用",
  scenarios: "按业务线挑一个方法，点开会先说明会得到什么",
  "nav-deliverables": "成果都在这里：打开一份复核后签发，或下载 Word、导出 PDF",
  // 锚点同“composer”，说法另写（“锚点#说法”）
  "composer#deliver-elsewhere": "这台电脑还没有成果：到做过任务的电脑上交付，或在这里发起一件",
  "composer#deliver-first": "还没有成果：先在这里发起一件任务，出了成果再复核交付",
};

// ─── 显示规则 ───

export interface AccountOnboarding {
  supported: boolean;
  completed_at?: string | null;
  dismissed_at?: string | null;
  /** 第 75 批复评 P1-4：云端支持按账号记五步与导览（旧云端为 false / 缺省）。 */
  steps_supported?: boolean;
  /** 账号在任一电脑上做完的步骤。 */
  steps?: string[];
  /** 账号在任一电脑上看过（或跳过）界面导览的时刻。 */
  tour_seen_at?: string | null;
}

/** 这台电脑做完、云端还没记的步骤（要上报的；只有步骤名）。旧云端不报。纯函数。 */
export function stepsToReport(p: OnboardProgress | null, a: AccountOnboarding | null): OnboardStepKey[] {
  if (!p || !a?.supported || !a.steps_supported) return [];
  const have = new Set(a.steps ?? []);
  return localStepKeys(p).filter((k) => !have.has(k));
}

export interface LocalOnboarding {
  /** 这台电脑上看过（或跳过）导览。 */
  tourSeen: boolean;
  /** 浮标收成了圆点。 */
  minimized: boolean;
  /** 头像菜单“上手指南”主动重新打开过（压过账号级的完成 / 关闭，直到再次关闭）。 */
  reopened: boolean;
  /** 设备级：这台电脑上点过“知道了”（这台电脑独立保存）。 */
  deviceAck?: boolean;
  /** 团队管理员：面板里“邀请同事”一行点过跳过或去邀请（第 75 批复评 P2-14）。 */
  inviteSkipped?: boolean;
}

export type OnboardVerdict = {
  /** 自动打开界面导览（一次）。 */
  autoTour: boolean;
  /** 显示上手浮标。 */
  coach: boolean;
  /** 悄悄记账号级完成（老用户第一次见到时已经在用，或五步全部完成）。 */
  retire: boolean;
};

/**
 * 判定（纯函数）：
 *  - 取不到进度、需要登录 → 都不显示；
 *  - 主动重新打开过 → 显示浮标（不自动弹导览，导览已由“上手指南”直接打开）；
 *  - 账号已完成或关闭过 → 不显示；
 *  - 第一次见到时前四步已做了三步以上（已经在用的老用户）或五步全部完成 → 不显示并记完成；
 *  - 这台电脑上什么都没有、而账号已经上手 → 由上一条（completed）挡住，不再叫老律师“建第一个事项”；
 *  - 其余：浮标显示；导览没看过且在首页 → 自动打开导览（打开期间浮标让位）。
 */
export function onboardVerdict(o: { progress: OnboardProgress | null; account: AccountOnboarding | null; local: LocalOnboarding; onHome: boolean; loginRequired: boolean; role?: OnboardRole }): OnboardVerdict {
  const none = { autoTour: false, coach: false, retire: false };
  if (!o.progress || o.loginRequired) return none;
  const accountSteps = o.account?.steps ?? [];
  const steps = onboardSteps(o.progress, o.role, accountSteps);
  if (o.local.reopened) return { autoTour: false, coach: true, retire: false };
  if (o.account?.completed_at || o.account?.dismissed_at) return none;
  // 看过导览按账号算（第 75 批复评 P1-4：换电脑不再重弹）；旧云端只有本机记录
  const tourSeen = o.local.tourSeen || !!o.account?.tour_seen_at;
  // 五步做完：走过上手（看过或跳过导览）的，浮标留着显示一次“上手完成”，律师点“好的”才记账号级完成；
  // 没走过上手的（老用户）悄悄记完成（集成走查 12-03：原先一到 5/5 浮标立刻消失，“上手完成”从未出现）
  if (doneCount(steps) === steps.length) return tourSeen ? { autoTour: false, coach: true, retire: false } : { ...none, retire: true };
  // 已经在用的老用户（第一次见到时前四步已做了三步以上、账号上没有上手记录）：不打扰，记完成
  if (!tourSeen && accountSteps.length === 0 && steps.slice(0, 4).filter((s) => s.done).length >= 3) return { ...none, retire: true };
  return { autoTour: !tourSeen && o.onHome, coach: true, retire: false };
}

/** 角色（由内核状态的工作空间与成员角色定；旧内核没有工作空间时按账号是否个人版）。 */
export function onboardRole(s: { workspace_kind?: string | null; member_role?: string | null } | null, personal?: boolean | null): OnboardRole {
  const admin = s?.member_role === "firm_admin";
  if (s?.workspace_kind === "personal") return "personal";
  if (s?.workspace_kind === "team") return admin ? "team_admin" : "team_member";
  if (personal) return "personal";
  return admin ? "team_admin" : "team_member";
}

// ─── 设备级提示（与账号级上手分开） ───

/**
 * 这个账号在别的电脑上用过：云端记着上手完成、关闭过上手，或做过五步中的任一步。纯函数。
 * （第 75 批复评 P1-4：原先只认“完成”，关闭过上手的、还没做完的老律师换新电脑，最需要“这台电脑要从备份恢复”的提示却被排除在外。）
 */
export function accountUsedElsewhere(a: AccountOnboarding | null): boolean {
  return !!(a?.completed_at || a?.dismissed_at || (a?.steps?.length ?? 0) > 0);
}

/**
 * 新电脑提示：账号在别处用过（accountUsedElsewhere），而这台电脑上什么都没有（没有事项、材料、任务），且这台电脑上没点过“知道了”。
 * 只说“这台电脑独立保存、可从备份恢复”，不叫老律师“建第一个事项”。上手浮标在显示时，这句并进浮标面板（deviceLineVisible），不另起一张卡。
 */
export function deviceNoticeVisible(o: { progress: OnboardProgress | null; account: AccountOnboarding | null; local: LocalOnboarding }): boolean {
  const p = o.progress;
  if (!p || !accountUsedElsewhere(o.account) || o.local.deviceAck || o.local.reopened) return false;
  return deviceEmpty(p);
}

/** 上手浮标面板里的“这台电脑是新的”一行：账号在别处做过步骤、这台电脑还是空的。纯函数。 */
export function deviceLineVisible(o: { progress: OnboardProgress | null; account: AccountOnboarding | null }): boolean {
  return !!o.progress && (o.account?.steps?.length ?? 0) > 0 && deviceEmpty(o.progress);
}

export function deviceNoticeText(role: OnboardRole): { title: string; body: string } {
  return role === "personal"
    ? { title: "这台电脑独立保存", body: "事项与材料只存在各自的电脑上，不会自动同步过来。有旧电脑的恢复包时，可在“备份与安全”里恢复。" }
    : { title: "这台电脑独立保存", body: "“只有我”的事项与材料只存在各自的电脑上；团队共享事项会同步过来。有旧电脑的恢复包时，可在“备份与安全”里恢复。" };
}

/** 本机键（按律所与成员分开，键里只有 8 位摘要，与“看过指南”同一做法）。 */
export function onboardKey(firm: string | null | undefined, user: string | null | undefined): string {
  return `kwl.onboard.v1.${accountDigest(firm, user)}`;
}

export function readLocal(store: GuideStore | null | undefined, key: string): LocalOnboarding {
  const get = (k: string) => {
    try {
      return store?.getItem(`${key}.${k}`) ?? null;
    } catch {
      return null;
    }
  };
  return { tourSeen: get("tour") === "1", minimized: get("min") === "1", reopened: get("reopened") === "1", deviceAck: get("device") === "1", inviteSkipped: get("invite") === "1" };
}

export function writeLocal(store: GuideStore | null | undefined, key: string, k: "tour" | "min" | "reopened" | "device" | "invite", v: boolean): void {
  try {
    if (v) store?.setItem(`${key}.${k}`, "1");
    else store?.setItem(`${key}.${k}`, "0");
  } catch {
    // 记不住：最多多显示一次
  }
}

// ─── 界面导览的步骤（按角色） ───

const CN_NUM = ["零", "一", "两", "三", "四", "五", "六", "七", "八", "九", "十"];

/**
 * 界面导览：与上手五步同一顺序（第 75 批复评 P2-13）——事项 → 材料 → 法律方法 → 任务 → 复核交付；团队管理员多一步“团队”。
 * 欢迎卡里的“认识几个位置”按实际步数写。
 */
export function guideTourSteps(role: OnboardRole): GuideStep[] {
  const steps: GuideStep[] = [
    {
      key: "matter",
      title: "事项：一个案件一个事项",
      body:
        role === "team_member"
          ? "材料与成果都归在事项里。团队共享的事项会同步给一起办的同事；“只有我”的事项只在这台电脑。"
          : "材料与成果都归在事项里，写明我方立场。写好任务按发送时，也能就地建事项。",
      anchors: ["nav-matters"],
    },
    { key: "material", title: "加材料", body: `${materialBody(role)}。`, anchors: ["composer-add"] },
    { key: "method", title: "选法律方法", body: "诉讼仲裁、非诉、企业法务……每种方法写明会得到什么，点开即可开始。", anchors: ["scenarios"] },
    { key: "task", title: "发起任务", body: "在输入框写要做的事，按发送。开始前会先给你看计划，确认后再开始。", anchors: ["composer"] },
    { key: "review", title: "复核成果，再交付", body: "AI 写的都是草稿：在“成果”里复核后签发，或下载 Word、导出 PDF 交出去。“期限提醒”盯答辩期、上诉期。", anchors: ["nav-deliverables", "nav-reminders"] },
  ];
  if (role === "team_admin")
    steps.push({ key: "keep", title: "团队：邀请同事、分配名额", body: "左下头像 → 设置 · 团队：邀请同事、分配 AI 使用名额、设本所范本。也可以先自己用起来。", anchors: ["settings"] });
  const n = CN_NUM[steps.length] ?? String(steps.length);
  return [{ key: "welcome", title: "欢迎使用 Kimi Work 法律版", body: `用 AI 帮你整理案卷、审合同、起草文书。花一分钟认识${n}个位置，随时可以跳过。`, anchors: [] }, ...steps];
}

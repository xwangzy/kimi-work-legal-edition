/**
 * 第 75 批（V49，D-331）：上手引导改为悬浮式、分步、锚到真实位置——界面导览（聚光）+ 上手进度浮标 + 情境提示；
 * 首页嵌入式上手清单删除；设备级的备份 / 恢复提示与账号级的产品上手分开。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  accountUsedElsewhere,
  deviceLineVisible,
  deviceNoticeText,
  deviceNoticeVisible,
  stepsToReport,
  doneCount,
  guideTourSteps,
  HINT_TEXT,
  nextStep,
  onboardAction,
  onboardKey,
  onboardSteps,
  onboardVerdict,
  readLocal,
  writeLocal,
  type LocalOnboarding,
  type OnboardProgress,
} from "../src/lib/onboarding.ts";
import { guideSeenKey } from "../src/lib/guide-steps.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const kernel = () => readFileSync(fileURLToPath(new URL("../../../packages/kernel/src/api/index.ts", import.meta.url)), "utf8");

const P = (o: Partial<OnboardProgress> = {}): OnboardProgress => ({ own_matters: 0, materials: 0, runs: 0, deliverables: 0, method_runs: 0, delivered: 0, latest_matter_id: null, latest_run: null, ...o });
const L = (o: Partial<LocalOnboarding> = {}): LocalOnboarding => ({ tourSeen: false, minimized: false, reopened: false, ...o });
const V = (o: { progress?: OnboardProgress | null; account?: { supported: boolean; completed_at?: string | null; dismissed_at?: string | null; steps_supported?: boolean; steps?: string[]; tour_seen_at?: string | null } | null; local?: LocalOnboarding; onHome?: boolean }) =>
  onboardVerdict({ progress: o.progress === undefined ? P() : o.progress, account: o.account ?? { supported: true }, local: o.local ?? L(), onHome: o.onHome ?? true, loginRequired: false });

test("五步：建事项 → 加材料 → 选法律方法 → 发起任务 → 复核并交付成果；只看真实数据", () => {
  const steps = onboardSteps(P());
  assert.deepEqual(steps.map((s) => s.key), ["matter", "material", "method", "task", "deliver"]);
  assert.deepEqual(steps.map((s) => s.title), ["建一个事项", "加材料", "选法律方法", "发起任务", "复核并交付成果"]);
  assert.equal(doneCount(steps), 0);
  assert.equal(nextStep(steps)!.key, "matter");
  // 发起过任务但没用法律方法：第 4 步打勾、第 3 步没有；有成果但没签发 / 导出：第 5 步不打勾
  const s2 = onboardSteps(P({ own_matters: 1, materials: 2, runs: 1, method_runs: 0, deliverables: 3, delivered: 0 }));
  assert.deepEqual(s2.map((s) => s.done), [true, true, false, true, false]);
  assert.equal(nextStep(s2)!.key, "method");
  assert.deepEqual(onboardSteps(P({ own_matters: 1, materials: 1, runs: 2, method_runs: 1, deliverables: 1, delivered: 1 })).map((s) => s.done), [true, true, true, true, true]);
  // 旧内核没有 method_runs / delivered：按“发起过任务 / 有成果”近似，不报错
  const old = { own_matters: 1, materials: 1, runs: 1, deliverables: 1, latest_matter_id: null, latest_run: null };
  assert.deepEqual(onboardSteps(old).map((s) => s.done), [true, true, true, true, true]);
  // 文案不出现研发用语；五步里没有设备级的备份
  for (const s of onboardSteps(P(), "team_member")) {
    assert.doesNotMatch(`${s.title}${s.body}`, /执行域|出站闸门|令牌|Agent|计点|点数|Skill|技能/);
    assert.doesNotMatch(`${s.title}${s.body}`, /备份|恢复包/);
  }
});

test("“去做”去到真实位置，并在目标旁弹情境提示；提示指向的锚点都在界面里", () => {
  assert.deepEqual(onboardAction("matter", P()), { kind: "home", hint: "composer" });
  assert.deepEqual(onboardAction("material", P()), { kind: "new_matter" }, "还没有事项：先建事项");
  assert.deepEqual(onboardAction("material", P({ own_matters: 1 })), { kind: "home", hint: "composer-add" });
  assert.deepEqual(onboardAction("method", P()), { kind: "home", hint: "scenarios" });
  assert.deepEqual(onboardAction("task", P()), { kind: "home", hint: "composer" });
  assert.deepEqual(onboardAction("deliver", P({ latest_run: { run_id: "run_1", matter_id: "mat_1" } })), { kind: "nav", path: "/run/run_1/mat_1" });
  assert.deepEqual(onboardAction("deliver", P({ runs: 2 })), { kind: "nav", path: "/deliverables", hint: "nav-deliverables" });
  // 第 75 批第二轮评审 N8：这台电脑上还没有任务（换了电脑）——不跳到空的成果页，在输入框旁就地说明
  // 第三轮复核 R7：账号在别的电脑上发起过任务才说“到做过任务的电脑上交付”；从没发起过的先发起一件
  assert.deepEqual(onboardAction("deliver", P(), ["matter", "material", "method", "task"]), { kind: "home", hint: "composer#deliver-elsewhere" });
  assert.deepEqual(onboardAction("deliver", P()), { kind: "home", hint: "composer#deliver-first" });
  assert.match(src("components/GuideCoach.tsx"), /data-tour="\$\{anchor\.split\("#"\)\[0\]\}"/, "“锚点#说法”按锚点找目标");
  assert.match(src("components/Composer.tsx"), /data-tour="composer"/);
  assert.match(src("components/Composer.tsx"), /data-tour="composer-add"\s+className=\{`tool tool-plus/);
  assert.match(src("pages/Home.tsx"), /data-tour="scenarios"/);
  assert.match(src("components/Sidebar.tsx"), /data-tour=\{`nav-\$\{it\.key\}`\}/);
  for (const k of Object.keys(HINT_TEXT)) assert.ok(HINT_TEXT[k]!.length > 0 && HINT_TEXT[k]!.length <= 40, k);
});

test("显示规则：首次登录自动导览一次；未完成只显示浮标；完成 / 关闭不打扰；老用户悄悄记完成；主动重新打开压过完成", () => {
  // 首次登录、这台电脑没有数据、在首页 → 自动打开导览 + 浮标
  assert.deepEqual(V({}), { autoTour: true, coach: true, retire: false });
  assert.deepEqual(V({ onHome: false }), { autoTour: false, coach: true, retire: false }, "不在首页不自动弹导览");
  // 看过导览、步骤没做完 → 只显示浮标
  assert.deepEqual(V({ local: L({ tourSeen: true }), progress: P({ own_matters: 1 }) }), { autoTour: false, coach: true, retire: false });
  // 账号级完成 / 关闭（换电脑、重装后仍在）→ 不显示
  assert.deepEqual(V({ account: { supported: true, completed_at: "2026-12-01T00:00:00Z" } }), { autoTour: false, coach: false, retire: false });
  assert.deepEqual(V({ account: { supported: true, dismissed_at: "2026-12-01T00:00:00Z" } }), { autoTour: false, coach: false, retire: false });
  // 主动重新打开（头像菜单“上手指南”）→ 显示浮标，导览由“上手指南”直接打开，不靠自动
  assert.deepEqual(V({ account: { supported: true, completed_at: "x" }, local: L({ reopened: true, tourSeen: true }) }), { autoTour: false, coach: true, retire: false });
  // 已经在用的老用户（第一次见到时前四步做了三步以上）→ 不打扰、记完成
  assert.deepEqual(V({ progress: P({ own_matters: 4, materials: 9, runs: 3, method_runs: 0 }) }), { autoTour: false, coach: false, retire: true });
  // 五步全部完成 → 记完成
  // 五步做完（集成走查补）：走过上手的留着浮标说一次“上手完成”（律师点“好的”才记完成）；没走过上手的悄悄记完成
  assert.deepEqual(V({ local: L({ tourSeen: true }), progress: P({ own_matters: 1, materials: 1, runs: 1, method_runs: 1, delivered: 1 }) }), { autoTour: false, coach: true, retire: false });
  assert.equal(V({ progress: P({ own_matters: 1, materials: 1, runs: 1, method_runs: 1, delivered: 1 }) }).retire, true);
  // 取不到进度 / 需要登录 → 都不显示
  assert.deepEqual(V({ progress: null }), { autoTour: false, coach: false, retire: false });
  assert.deepEqual(onboardVerdict({ progress: P(), account: null, local: L(), onHome: true, loginRequired: true }), { autoTour: false, coach: false, retire: false });
});

test("设备级提示与账号级上手分开：新电脑只说“这台电脑独立保存，可从备份恢复”，不叫老律师建第一个事项", () => {
  const done = { supported: true, completed_at: "2026-11-01T00:00:00Z" };
  assert.equal(deviceNoticeVisible({ progress: P(), account: done, local: L() }), true);
  assert.equal(deviceNoticeVisible({ progress: P(), account: done, local: L({ deviceAck: true }) }), false, "这台电脑点过“知道了”");
  assert.equal(deviceNoticeVisible({ progress: P({ own_matters: 1 }), account: done, local: L() }), false, "这台电脑已经有事项");
  assert.equal(deviceNoticeVisible({ progress: P(), account: { supported: true }, local: L() }), false, "账号还没上手：走上手浮标");
  assert.equal(V({ account: done }).coach, false, "同一情形上手浮标不出现");
  assert.match(deviceNoticeText("personal").body, /不会自动同步过来/);
  assert.match(deviceNoticeText("team_member").body, /团队共享事项会同步过来/);
  assert.match(src("components/GuideCoach.tsx"), /nav\("\/connections\/backup"\)/);
});

test("本机状态按律所与成员分键（键里只有摘要），换账号各看各的；存储坏了不抛错", () => {
  const a = onboardKey("firm-a", "lawyer-1");
  assert.match(a, /^kwl\.onboard\.v1\.[0-9a-f]{8}$/);
  assert.doesNotMatch(a, /firm-a|lawyer-1/);
  assert.equal(a.slice(-8), guideSeenKey("firm-a", "lawyer-1").slice(-8), "与“看过指南”同一摘要");
  assert.notEqual(a, onboardKey("firm-a", "lawyer-2"));
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  writeLocal(store, a, "tour", true);
  writeLocal(store, a, "min", true);
  assert.deepEqual(readLocal(store, a), { tourSeen: true, minimized: true, reopened: false, deviceAck: false, inviteSkipped: false });
  assert.deepEqual(readLocal(store, onboardKey("firm-a", "lawyer-2")), { tourSeen: false, minimized: false, reopened: false, deviceAck: false, inviteSkipped: false });
  writeLocal(store, a, "min", false);
  assert.equal(readLocal(store, a).minimized, false);
  const broken = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); } };
  assert.deepEqual(readLocal(broken, a), { tourSeen: false, minimized: false, reopened: false, deviceAck: false, inviteSkipped: false });
  assert.doesNotThrow(() => writeLocal(broken, a, "tour", true));
});

test("导览按角色：与上手五步同一顺序（复评 P2-13）；团队管理员多一步“团队”；团队成员第二步说团队共享事项会同步给同事；欢迎卡按实际步数说“认识几个位置”", () => {
  const personal = guideTourSteps("personal");
  assert.deepEqual(personal.map((s) => s.key), ["welcome", "matter", "material", "method", "task", "review"]);
  assert.deepEqual(personal.map((s) => s.anchors), [[], ["nav-matters"], ["composer-add"], ["scenarios"], ["composer"], ["nav-deliverables", "nav-reminders"]]);
  assert.match(personal[0]!.body, /认识五个位置/);
  const admin = guideTourSteps("team_admin");
  assert.equal(admin.at(-1)!.key, "keep");
  assert.match(admin.at(-1)!.body, /邀请同事/);
  assert.match(admin[0]!.body, /认识六个位置/);
  const member = guideTourSteps("team_member");
  assert.equal(member.length, 6);
  assert.match(member[1]!.body, /团队共享的事项会同步给一起办的同事/);
  assert.ok(!member.some((s) => /名额|邀请/.test(s.body)), "团队成员不出现邀请与名额");
  for (const s of [...admin, ...member]) assert.doesNotMatch(`${s.title}${s.body}`, /执行域|出站闸门|令牌|Agent|点数/);
});

test("界面：首页不再嵌上手清单；App 挂上手宿主（OPEN_GUIDE 由它接），导览打开时续期卡让位；导览最后一步“开始第一件工作”", () => {
  assert.ok(!existsSync(fileURLToPath(new URL("../src/components/GuideChecklist.tsx", import.meta.url))), "嵌入式清单组件已删");
  assert.ok(!existsSync(fileURLToPath(new URL("../src/lib/guide-checklist.ts", import.meta.url))));
  assert.doesNotMatch(src("pages/Home.tsx"), /GuideChecklist|guideExpanded/);
  const app = src("App.tsx");
  assert.match(app, /<OnboardingHost route=\{route\} onTourChange=\{setTourOpen\} \/>/);
  assert.match(app, /\{!tourOpen && <ShareRelayRenewPrompt \/>\}/);
  assert.doesNotMatch(app, /<GuideTour /, "导览只由上手宿主挂");
  const host = src("components/GuideCoach.tsx");
  assert.match(host, /window\.addEventListener\(OPEN_GUIDE, open\)/);
  assert.match(host, /writeLocal\(safeStorage\(\), key, "reopened", true\)/);
  assert.match(host, /account\.onboardingMark\(\{ dismissed: true \}\)/);
  assert.match(host, /account\.onboardingMark\(\{ completed: true \}\)/);
  // 自动导览只在取到账号级状态之后判定一次（免得老律师新电脑先弹一下）
  assert.match(host, /if \(autoTried\.current \|\| !verdict\.autoTour \|\| acct === null\) return;/);
  // 只在 Work 的首页、事项、成果、方法库、期限页显示；执行、复核、问答、设置页让位
  assert.match(host, /const COACH_PAGES: ReadonlySet<Route\["page"\]> = new Set\(\["home", "matters", "matter", "deliverables", "methods", "reminders", "run", "review"\]\);/);
  // 复评 P2-11：任务执行与复核页只显示收起的圆点；复评 P1-10：收成圆点用向下箭头（× 只留给“不再显示”）
  // 第二轮评审 N10：成果页也只留圆点（展开的浮标盖住预览右下角）
  assert.match(host, /const COMPACT_PAGES: ReadonlySet<Route\["page"\]> = new Set\(\["run", "review", "deliverables", "matter"\]\);/);
  // 第三轮复核 R5 / R8：“开始第一件工作”等导览卸载后再聚焦输入框；上面开着弹窗时 Esc 不连带收起上手面板
  assert.match(host, /if \(then === "compose"\) setTimeout\(focusComposer, 80\)/);
  assert.match(host, /if \(panelClosesOnEscape\(e, !!document\.querySelector\("\.modal-mask"\)\)\) setOpen\(false\);/);
  assert.match(host, /title="收成圆点（上手指南不会关闭）" aria-label="收成圆点" onClick=\{\(\) => onMinimize\(true\)\}>\s*<Icon\.down \/>/);
  const tour = src("components/GuideTour.tsx");
  assert.match(tour, /开始第一件工作/);
  assert.match(tour, /if \(hasMatters\) onFinish\("done", "compose"\);/);
  assert.match(tour, /steps = GUIDE_STEPS/);
  // 第三轮复核 R6：打开导览时焦点在 body（头像菜单关了焦点没处去）——关导览不“还给 body”，走浮标兜底
  assert.match(tour, /if \(back && back !== document\.body && back\.isConnected\) back\.focus\(\);\s*else \{/);
});

test("视觉：浮标固定在主区右下角、不进版面流；层级低于模态框与导览；两套主题只用令牌；减少动效与打印时不出现", () => {
  const css = src("styles.css");
  assert.doesNotMatch(css, /\.guide-checklist/, "嵌入式清单的样式已删");
  const coach = /\.coach \{([^}]*)\}/.exec(css)![1]!;
  assert.match(coach, /position: fixed;/);
  assert.match(coach, /z-index: 40;/);
  assert.match(css, /\.modal-mask \{[^}]*z-index: 50;/);
  assert.match(css, /\.guide-layer \{[^}]*z-index: 90;/);
  const block = css.slice(css.indexOf("/* 上手进度浮标与情境提示"), css.indexOf("@media print { .coach"));
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, "颜色只用令牌");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.coach-pill, \.coach-pill-min, \.coach-panel, \.hint-card, \.hint-ring \{ animation: none; \}/);
  assert.match(css, /@media print \{ \.coach, \.hint-ring, \.hint-card \{ display: none !important; \} \}/);
  // 两端同一组件、同一尺寸：样式里没有按平台分支
  assert.doesNotMatch(block, /data-platform|\.is-win|\.is-mac/);
});

test("内核 guide.progress：补“带法律方法的任务数”与“签发或导出过的成果数”，只数本人的", () => {
  const k = kernel();
  const at = k.indexOf('"guide.progress": (_p, id) => {');
  const body = k.slice(at, at + 4000);
  assert.match(body, /method_runs: methodRuns/);
  assert.match(body, /delivered,/);
  assert.match(body, /input_snapshot LIKE '%"skill":"%'/);
  assert.match(body, /status IN \('approved','issued'\)/);
  assert.match(body, /artifact\.exported/);
});

test("真实走查补（12-03）：导入材料后即时广播数据变更（上手进度不等定时刷新）；导览说明卡随窗口尺寸重排", () => {
  const mp = src("components/MaterialPicker.tsx");
  assert.match(mp, /p\.onImported\?\.\(out\);\s*\/\/[^\n]*\n\s*if \(out\.some\(\(o\) => o\.ok !== false\)\) notifyDataChanged\(\);/);
  // 数据变更即刷新进度；第二轮评审 N7 起角色（升级成团队后出“邀请同事”）也随之重读
  assert.match(src("components/GuideCoach.tsx"), /const off = onDataChanged\(\(\) => \{\s*load\(\);\s*loadRole\(\);\s*\}\);/);
  const tour = src("components/GuideTour.tsx");
  assert.match(tour, /const on = \(\) => \{\s*measure\(\);\s*setViewTick\(\(t\) => t \+ 1\);\s*\};\s*window\.addEventListener\("resize", on\);/);
});

test("第 75 批复评 P1-4：上手按账号算——别的电脑上做过的步骤算数、看过导览不再重弹；这台电脑做完的步骤上报（只有步骤名）", () => {
  const acct = { supported: true, steps_supported: true, steps: ["matter", "material"], tour_seen_at: "2026-12-03T06:00:00Z" };
  // 第二台电脑：本机空，账号做过前两步 → 2/5，不自动弹导览，浮标照常
  const steps = onboardSteps(P(), "personal", acct.steps);
  assert.deepEqual(steps.map((s) => s.done), [true, true, false, false, false]);
  assert.deepEqual(V({ account: acct }), { autoTour: false, coach: true, retire: false });
  // 账号做过步骤 → 不按“老用户”悄悄记完成（老用户规则只在账号没有上手记录时用）
  assert.equal(V({ account: { ...acct, tour_seen_at: null }, progress: P({ own_matters: 2, materials: 3, runs: 1 }) }).retire, false);
  // 上报：本机做完、云端没记的；旧云端（不支持 steps）不报
  assert.deepEqual(stepsToReport(P({ own_matters: 1, materials: 1, runs: 1, method_runs: 1 }), acct), ["method", "task"]);
  assert.deepEqual(stepsToReport(P({ own_matters: 1 }), acct), []);
  assert.deepEqual(stepsToReport(P({ own_matters: 1 }), { supported: true }), [], "旧云端");
  assert.deepEqual(stepsToReport(P({ own_matters: 1 }), { supported: true, steps_supported: true, steps: [] }), ["matter"]);
});

test("第 75 批复评 P1-4：设备级提示不再漏掉“关闭过上手”与“还没做完”的账号；浮标在时并进浮标面板一行", () => {
  const dismissed = { supported: true, dismissed_at: "2026-12-01T00:00:00Z" };
  const midway = { supported: true, steps_supported: true, steps: ["matter"] };
  assert.equal(accountUsedElsewhere(dismissed), true);
  assert.equal(accountUsedElsewhere(midway), true);
  assert.equal(accountUsedElsewhere({ supported: true, steps_supported: true, steps: [] }), false, "全新账号：走上手浮标");
  assert.equal(deviceNoticeVisible({ progress: P(), account: dismissed, local: L() }), true, "关闭过上手的老律师换空电脑：出设备提示");
  assert.equal(V({ account: dismissed }).coach, false, "同时不出上手浮标");
  // 还没做完的：浮标照常（账号级），面板里另起一行“这台电脑是新的”
  assert.equal(V({ account: midway }).coach, true);
  assert.equal(deviceLineVisible({ progress: P(), account: midway }), true);
  assert.equal(deviceLineVisible({ progress: P({ own_matters: 1 }), account: midway }), false, "这台电脑已有事项");
  assert.equal(deviceLineVisible({ progress: P(), account: { supported: true, steps_supported: true, steps: [] } }), false);
  const host = src("components/GuideCoach.tsx");
  assert.match(host, /account\.onboardingMark\(\{ steps: todo \}\)/);
  assert.match(host, /account\.onboardingMark\(\{ tour_seen: true \}\)/);
  assert.match(host, /这台电脑是新的：下面打勾的是你在别的电脑上做过的/);
  // 团队管理员：面板顶部“邀请同事”一行（可跳过，不计入五步；D-331 §6）
  assert.match(host, /invite=\{role === "team_admin" && !local\.inviteSkipped\}/);
  assert.match(host, /邀请同事（可选）/);
});

test("第 75 批复评 P1-9：导览焦点锁在说明卡里，关闭后焦点还回原处", () => {
  const t = src("components/GuideTour.tsx");
  assert.match(t, /e\.key === "Tab"[\s\S]*?querySelectorAll<HTMLElement>\("button:not\(\[disabled\]\)"\)[\s\S]*?e\.preventDefault\(\)/);
  assert.match(t, /document\.addEventListener\("focusin", keep\)/);
  assert.match(t, /const back = before\.current;[\s\S]*?back\.focus\(\)/);
});

test("第四轮复核 P2-1（R8）：弹窗与上手面板都在 window 上听 Esc——不论谁先注册，按一次 Esc 只关弹窗、面板不收（真实事件派发）", async () => {
  const { modalEscape, panelClosesOnEscape } = await import("../src/lib/escape-keys.ts");
  for (const order of ["modal-first", "panel-first"] as const) {
    const win = new EventTarget();
    let modalMounted = true;
    let panelOpen = true;
    // 弹窗关闭时同步卸载（React 在两次监听之间提交）：之后再查“上面有没有弹窗”就查不到了
    const modal = (e: Event) => modalEscape(e as Event & { key: string }, modalMounted, () => (modalMounted = false));
    const panel = (e: Event) => {
      if (panelClosesOnEscape(e as Event & { key: string }, modalMounted)) panelOpen = false;
    };
    if (order === "modal-first") (win.addEventListener("keydown", modal), win.addEventListener("keydown", panel));
    else (win.addEventListener("keydown", panel), win.addEventListener("keydown", modal));
    const esc = () => Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
    win.dispatchEvent(esc());
    assert.equal(modalMounted, false, `${order}：弹窗关了`);
    assert.equal(panelOpen, true, `${order}：面板还开着`);
    // 再按一次：上面没有弹窗了，面板才收起
    win.dispatchEvent(esc());
    assert.equal(panelOpen, false, `${order}：第二次 Esc 收起面板`);
  }
});

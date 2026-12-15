/**
 * 上手引导宿主（第 75 批，D-331）：界面导览（悬浮聚光，第一版 GuideTour 的交互）+ 上手进度浮标（主区右下角，悬浮面板）+ 情境提示。
 * 替代首页嵌入式“上手清单”：不进首页版面流，不压输入框；五步按真实数据打勾（lib/onboarding.ts）。
 *
 * - 新账号第一次进首页：自动打开导览一次；导览结束（或跳过）后浮标出现，直到五步做完或律师关闭；
 * - 浮标可收成圆点、可关闭（记账号级 dismissed，换电脑也不再出现）；头像菜单“上手指南”重新打开导览与浮标；
 * - 五步做完：面板说一次“上手完成”，律师点“好的”后记账号级 completed；
 * - 在 Work 的首页、事项、成果、方法库、期限提醒页显示；任务执行与复核页（第 4、5 步要去的地方）只显示收起的圆点，点开即是面板
 *   （第 75 批复评 P2-11）；问答、设置页让位，不挡工作区。
 * - 第 75 批复评 P1-4：五步与“看过导览”按账号算（云端 steps / tour_seen_at）：这台电脑做完的步骤上报一次（只有步骤名）；
 *   账号在别处做过、这台电脑还是空的，面板里另起一行“这台电脑是新的”；关闭过 / 完成过上手的账号换到空电脑，出设备级提示。
 * - 团队管理员：面板顶部一行“邀请同事”（可跳过，不计入五步；D-331 §6）。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { account, api } from "../api.ts";
import { nav, OPEN_GUIDE, requestNewMatter, safeStorage, type Route } from "../App.tsx";
import { panelClosesOnEscape } from "../lib/escape-keys.ts";
import { onDataChanged } from "../lib/events.ts";
import { placeCard } from "../lib/guide-steps.ts";
import { guideScopeNote } from "../lib/team-matters.ts";
import {
  deviceNoticeText,
  deviceNoticeVisible,
  doneCount,
  guideTourSteps,
  HINT_TEXT,
  nextStep,
  onboardAction,
  onboardKey,
  onboardRole,
  onboardSteps,
  onboardVerdict,
  readLocal,
  stepsToReport,
  deviceLineVisible,
  writeLocal,
  type AccountOnboarding,
  type LocalOnboarding,
  type OnboardProgress,
  type OnboardRole,
  type OnboardStepKey,
} from "../lib/onboarding.ts";
import { GuideTour } from "./GuideTour.tsx";
import { Icon } from "./Icons.tsx";

type Progress = OnboardProgress & { firm: string | null; user: string | null };

const COACH_PAGES: ReadonlySet<Route["page"]> = new Set(["home", "matters", "matter", "deliverables", "methods", "reminders", "run", "review"]);
/** 工作区页面：浮标只显示收起的圆点（不挡任务过程与复核），点开才是面板。 */
// 第二轮评审 N10：成果页右侧是预览，展开的浮标会盖住预览右下角（可能盖到段角标）——与任务页、复核页一样只留圆点
// V55：事项页底部常驻输入框，展开的浮标会盖住发送按钮——只留圆点，停在输入框上方、正文右边的空白里（styles-ask.css）
const COMPACT_PAGES: ReadonlySet<Route["page"]> = new Set(["run", "review", "deliverables", "matter"]);
/** 视口矮（Windows 150% 等）：五步做完时不自动展开“上手完成”面板（免得盖住首页方法列表），浮标写“上手完成”，点开再看。 */
const roomy = () => typeof window === "undefined" || window.innerHeight >= 740;

/** 只挂在已登录的主界面里（启动、开通、登录页不挂），所以不再判断“需要登录”。 */
export function OnboardingHost({ route, onTourChange }: { route: Route; onTourChange?: (open: boolean) => void }) {
  const [p, setP] = useState<Progress | null>(null);
  const [acct, setAcct] = useState<AccountOnboarding | null>(null);
  const [role, setRole] = useState<OnboardRole>("personal");
  const [tour, setTour] = useState(false);
  const [local, setLocal] = useState<LocalOnboarding>({ tourSeen: true, minimized: false, reopened: false, deviceAck: true });
  const [hint, setHint] = useState<string | null>(null);
  const autoTried = useRef(false);
  const reported = useRef<string>("");
  const key = p ? onboardKey(p.firm, p.user) : null;

  const load = useCallback(() => {
    void api
      .guideProgress()
      .then((r) => {
        setP(r);
        setLocal(readLocal(safeStorage(), onboardKey(r.firm, r.user)));
      })
      .catch(() => {});
  }, []);
  // 角色（个人 / 团队管理员 / 团队成员）：第 75 批第二轮评审 N7——升级成团队后“邀请同事（可选）”要刷新才出现，
  // 原来只在挂载时读一次；现在数据变更与换页时也重读
  const loadRole = useCallback(() => {
    void Promise.all([api.kernelStatus().catch(() => null), account.me().catch(() => null)]).then(([s, me]) =>
      setRole(onboardRole(s as { workspace_kind?: string; member_role?: string } | null, me?.personal ?? null)),
    );
  }, []);
  useEffect(() => {
    load();
    void account.onboarding().then(setAcct);
    loadRole();
    const off = onDataChanged(() => {
      load();
      loadRole();
    });
    const t = setInterval(load, 20_000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [load, loadRole]);
  // 换页即刷新一次进度（导入、发起、签发后回到首页时打勾）
  useEffect(() => {
    load();
    loadRole();
  }, [route.page, load, loadRole]);

  // 头像菜单 / 设置 · 通用“上手指南”：重新打开导览与浮标（压过账号级完成 / 关闭，直到再次关闭）
  useEffect(() => {
    const open = () => {
      if (key) writeLocal(safeStorage(), key, "reopened", true);
      setLocal((l) => ({ ...l, reopened: true, minimized: false }));
      nav("/");
      setTour(true);
    };
    window.addEventListener(OPEN_GUIDE, open);
    return () => window.removeEventListener(OPEN_GUIDE, open);
  }, [key]);

  const verdict = onboardVerdict({ progress: p, account: acct, local, onHome: route.page === "home", loginRequired: false, role });
  // 第 75 批复评 P1-4：这台电脑做完、云端还没记的步骤上报一次（只有步骤名；同一组只报一次）
  useEffect(() => {
    const todo = stepsToReport(p, acct);
    const sig = todo.join(",");
    if (todo.length === 0 || reported.current === sig) return;
    reported.current = sig;
    void account.onboardingMark({ steps: todo }).then((r) => r.ok && setAcct((a) => (a ? { ...a, steps: [...new Set([...(a.steps ?? []), ...todo])] } : a)));
  }, [p, acct]);
  // 老用户 / 五步全部完成：悄悄记账号级完成（取到云端状态后才记）
  useEffect(() => {
    if (verdict.retire && acct?.supported && !acct.completed_at) void account.onboardingMark({ completed: true }).then((r) => r.ok && setAcct((a) => (a ? { ...a, completed_at: new Date().toISOString() } : a)));
  }, [verdict.retire, acct]);
  // 第一次进首页：自动打开导览一次（取到账号状态后再判定，免得老律师新电脑先弹一下）
  useEffect(() => {
    if (autoTried.current || !verdict.autoTour || acct === null) return;
    autoTried.current = true;
    setTour(true);
  }, [verdict.autoTour, acct]);
  useEffect(() => onTourChange?.(tour), [tour, onTourChange]);

  const finishTour = (how: "done" | "skipped", then?: "compose") => {
    if (key) writeLocal(safeStorage(), key, "tour", true);
    setLocal((l) => ({ ...l, tourSeen: true }));
    // 看过导览按账号记（换电脑不再重弹）；旧云端只记本机
    if (acct?.steps_supported && !acct.tour_seen_at) void account.onboardingMark({ tour_seen: true }).then((r) => r.ok && setAcct((a) => (a ? { ...a, tour_seen_at: new Date().toISOString() } : a)));
    setTour(false);
    // 第三轮复核 R5：导览还挂着时它的焦点陷阱会把焦点拉回去——等导览卸载（并把焦点还给浮标）之后再聚焦输入框
    if (then === "compose") setTimeout(focusComposer, 80);
    void how;
  };
  const steps = p ? onboardSteps(p, role, acct?.steps ?? []) : [];
  const act = (k: OnboardStepKey) => {
    if (!p) return;
    const a = onboardAction(k, p, acct?.steps ?? []);
    if (a.kind === "new_matter") {
      requestNewMatter();
      return;
    }
    if (a.kind === "home") {
      if (route.page !== "home") nav("/");
      setHint(a.hint);
      if (a.hint.split("#")[0] === "composer") setTimeout(focusComposer, 80);
      return;
    }
    nav(a.path);
    setHint(a.hint ?? null);
  };
  const close = () => {
    if (key) writeLocal(safeStorage(), key, "reopened", false);
    setLocal((l) => ({ ...l, reopened: false }));
    setHint(null);
    void account.onboardingMark({ dismissed: true }).then(() => setAcct((a) => (a ? { ...a, dismissed_at: new Date().toISOString() } : { supported: false, dismissed_at: new Date().toISOString() })));
  };
  const complete = () => {
    if (key) writeLocal(safeStorage(), key, "reopened", false);
    setLocal((l) => ({ ...l, reopened: false }));
    void account.onboardingMark({ completed: true }).then(() => setAcct((a) => (a ? { ...a, completed_at: new Date().toISOString() } : { supported: false, completed_at: new Date().toISOString() })));
  };
  const setMin = (v: boolean) => {
    if (key) writeLocal(safeStorage(), key, "min", v);
    setLocal((l) => ({ ...l, minimized: v }));
  };

  return (
    <>
      {tour && route.page === "home" && (
        <GuideTour steps={guideTourSteps(role)} hasMatters={(p?.own_matters ?? 0) > 0} onFinish={finishTour} onNewMatter={requestNewMatter} />
      )}
      {!tour && (verdict.coach || (local.reopened && p)) && COACH_PAGES.has(route.page) && steps.length > 0 && (
        <GuideCoach
          steps={steps}
          note={role === "personal" ? null : guideScopeNote()}
          minimized={local.minimized}
          compact={COMPACT_PAGES.has(route.page)}
          deviceLine={deviceLineVisible({ progress: p, account: acct })}
          invite={role === "team_admin" && !local.inviteSkipped}
          onInvite={(go) => {
            if (key) writeLocal(safeStorage(), key, "invite", true);
            setLocal((l) => ({ ...l, inviteSkipped: true }));
            if (go) nav("/connections/team");
          }}
          onMinimize={setMin}
          onAction={act}
          onClose={close}
          onComplete={complete}
          onTour={() => (route.page === "home" ? setTour(true) : (nav("/"), setTour(true)))}
        />
      )}
      {!tour && !verdict.coach && deviceNoticeVisible({ progress: p, account: acct, local }) && COACH_PAGES.has(route.page) && !COMPACT_PAGES.has(route.page) && (
        <DeviceNotice
          role={role}
          onAck={() => {
            if (key) writeLocal(safeStorage(), key, "device", true);
            setLocal((l) => ({ ...l, deviceAck: true }));
          }}
        />
      )}
      {!tour && hint && <GuideHint anchor={hint} onClose={() => setHint(null)} />}
    </>
  );
}

function focusComposer() {
  document.querySelector<HTMLTextAreaElement>('[data-tour="composer"] textarea')?.focus();
}

/**
 * 设备级提示（新电脑）：与上手浮标同一位置，一张小卡，点“知道了”后这台电脑不再显示。
 * 视口矮（< 740，Windows 150% 等）先收成一枚小浮标，点开才是卡片（第 75 批复评 P2-15：卡片盖住首页方法列表）。
 */
function DeviceNotice({ role, onAck }: { role: OnboardRole; onAck: () => void }) {
  const t = deviceNoticeText(role);
  const [open, setOpen] = useState(roomy);
  if (!open)
    return (
      <div className="coach">
        <button className="coach-pill coach-pill-main" onClick={() => setOpen(true)} aria-label={`${t.title}：点开查看说明`}>
          <span className="coach-pill-label">{t.title}</span>
        </button>
      </div>
    );
  return (
    <div className="coach">
      <div className="coach-panel coach-device" role="status">
        <div className="coach-title">{t.title}</div>
        <p className="coach-device-body">{t.body}</p>
        <div className="coach-foot">
          <button className="btn-link coach-foot-link" onClick={() => (onAck(), nav("/connections/backup"))}>
            去备份与安全
          </button>
          <span className="spacer" />
          <button className="btn-primary btn-sm" onClick={onAck}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}

/** 进度细环（SVG，品牌色描边）。 */
function Ring({ done, total, size = 18 }: { done: number; total: number; size?: number }) {
  const r = (size - 3) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg className="coach-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} className="coach-ring-track" />
      <circle cx={size / 2} cy={size / 2} r={r} className="coach-ring-fill" strokeDasharray={`${(c * done) / total} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  );
}

export function GuideCoach({
  steps,
  note,
  minimized,
  compact = false,
  deviceLine = false,
  invite = false,
  onInvite,
  onMinimize,
  onAction,
  onClose,
  onComplete,
  onTour,
}: {
  steps: ReturnType<typeof onboardSteps>;
  /** 团队空间：一句事项范围说明（第 73 批 A5 §6.3 同一说法）。 */
  note?: string | null;
  minimized: boolean;
  /** 任务执行与复核页：只显示收起的圆点（不改本机“收成圆点”的记录）。 */
  compact?: boolean;
  /** 账号在别处做过步骤、这台电脑还是空的：面板里一行“这台电脑是新的”。 */
  deviceLine?: boolean;
  /** 团队管理员：面板顶部一行“邀请同事”（可跳过）。 */
  invite?: boolean;
  onInvite?: (go: boolean) => void;
  onMinimize: (v: boolean) => void;
  onAction: (k: OnboardStepKey) => void;
  onClose: () => void;
  onComplete: () => void;
  onTour: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const n = doneCount(steps);
  const total = steps.length;
  const next = nextStep(steps);
  const allDone = n === total;
  // 五步刚做完（或挂上时就已做完、律师还没点“好的”，例如在复核页导出后回到首页）：自动展开面板说“上手完成”
  const wasDone = useRef(false);
  useEffect(() => {
    if (allDone && !wasDone.current && !compact && roomy()) setOpen(true);
    wasDone.current = allDone;
  }, [allDone, compact]);
  useEffect(() => {
    if (!open) return;
    // 第三轮复核 R8：上面开着弹窗（如导览打开的“新建事项”）时，Esc 只关那个弹窗，不连带收起上手面板
    const key = (e: KeyboardEvent) => {
      // 第四轮复核 P2-1：弹窗处理 Esc 时会标记已用掉（它先执行就已卸载、查不到 .modal-mask），见 lib/escape-keys.ts
      if (panelClosesOnEscape(e, !!document.querySelector(".modal-mask"))) setOpen(false);
    };
    const click = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current && !panelRef.current.contains(t) && !(t as HTMLElement).closest?.(".coach-pill")) setOpen(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("mousedown", click);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("mousedown", click);
    };
  }, [open]);

  return (
    <div className="coach" aria-live="polite">
      {open && (
        <div ref={panelRef} className="coach-panel" role="dialog" aria-label="上手指南">
          <div className="coach-head">
            <div className="coach-head-text">
              <div className="coach-title">{allDone ? "上手完成" : "上手指南"}</div>
              <div className="coach-sub">{allDone ? "你已经完成了第一次真实的法律工作交付" : `用一件真实的工作走一遍 · 已完成 ${n}/${total}`}</div>
            </div>
            <button className="icon-btn coach-icon" title="收起" aria-label="收起" onClick={() => setOpen(false)}>
              <Icon.down />
            </button>
          </div>
          {!allDone && invite && (
            <div className="coach-invite">
              <div className="coach-step-text">
                <div className="coach-step-title">邀请同事（可选）</div>
                <div className="coach-step-body">设置 · 团队里发邀请、分配 AI 使用名额；不计入上手五步</div>
              </div>
              <button className="btn-link coach-go-link" onClick={() => onInvite?.(false)}>
                跳过
              </button>
              <button className="btn-ghost btn-sm coach-go" onClick={() => (setOpen(false), onInvite?.(true))}>
                去邀请
              </button>
            </div>
          )}
          {!allDone && deviceLine && (
            <p className="coach-device-line">
              这台电脑是新的：下面打勾的是你在别的电脑上做过的；那台电脑上的事项与材料不会自动同步过来，有恢复包时可在
              <button className="btn-link coach-inline-link" onClick={() => (setOpen(false), nav("/connections/backup"))}>
                备份与安全
              </button>
              里恢复。
            </p>
          )}
          {!allDone && (
            <ol className="coach-steps">
              {steps.map((s, i) => {
                const isNext = next?.key === s.key;
                return (
                  <li key={s.key} className={`coach-step${s.done ? " is-done" : ""}${isNext ? " is-next" : ""}`}>
                    <span className="coach-mark" aria-hidden="true">
                      {s.done ? <Icon.check /> : i + 1}
                    </span>
                    <div className="coach-step-text">
                      <div className="coach-step-title">
                        {s.title}
                        {s.done && <span className="sr-only">（已完成）</span>}
                      </div>
                      {isNext && <div className="coach-step-body">{s.body}</div>}
                    </div>
                    {!s.done && (
                      <button className={isNext ? "btn-primary btn-sm coach-go" : "btn-link coach-go-link"} onClick={() => (setOpen(false), onAction(s.key))}>
                        {s.cta}
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          {!allDone && note && <p className="coach-note">{note}</p>}
          {allDone ? (
            <div className="coach-foot">
              <span className="spacer" />
              <button className="btn-primary btn-sm" onClick={onComplete}>
                好的
              </button>
            </div>
          ) : confirmClose ? (
            <div className="coach-foot coach-confirm">
              <span className="coach-confirm-text">关闭后可在头像菜单 → 上手指南 重新打开</span>
              <button className="btn-ghost btn-sm" onClick={() => setConfirmClose(false)}>
                取消
              </button>
              <button className="btn-primary btn-sm" onClick={onClose}>
                关闭
              </button>
            </div>
          ) : (
            <div className="coach-foot">
              <button className="btn-link coach-foot-link" onClick={() => (setOpen(false), onTour())}>
                看一遍界面导览
              </button>
              <span className="spacer" />
              <button className="btn-link coach-foot-link" onClick={() => setConfirmClose(true)}>
                不再显示
              </button>
            </div>
          )}
        </div>
      )}
      {(minimized || compact) && !open ? (
        <button className="coach-pill coach-pill-min" onClick={() => (onMinimize(false), setOpen(true))} title={`上手指南 · 已完成 ${n}/${total}`} aria-label={`上手指南，已完成 ${n}/${total}`}>
          <Ring done={n} total={total} size={20} />
        </button>
      ) : (
        <div className={`coach-pill${open ? " is-open" : ""}`}>
          <button className="coach-pill-main" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={`上手指南，已完成 ${n}/${total}${next ? `，下一步：${next.title}` : ""}`}>
            <Ring done={n} total={total} />
            <span className="coach-pill-label">{allDone ? "上手完成" : "上手"}</span>
            <span className="coach-pill-count">
              {n}/{total}
            </span>
            {next && !open && <span className="coach-pill-next">{next.title}</span>}
          </button>
          {!open && (
            <button className="coach-pill-min-btn" title="收成圆点（上手指南不会关闭）" aria-label="收成圆点" onClick={() => onMinimize(true)}>
              <Icon.down />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type Rect = { left: number; top: number; width: number; height: number };

/** 情境提示：指向一个 data-tour 锚点的小气泡；点一下任意处、按 Esc 或点到目标即消失；找不到目标不显示。 */
export function GuideHint({ anchor, onClose }: { anchor: string; onClose: () => void }) {
  const [rect, setRect] = useState<Rect | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(64);
  const measure = useCallback(() => {
    // “锚点#说法”：同一个锚点可配不同说法（HINT_TEXT 按整个键取）
    const el = document.querySelector<HTMLElement>(`[data-tour="${anchor.split("#")[0]}"]`);
    if (!el) return setRect(null);
    el.scrollIntoView({ block: "nearest" });
    const r = el.getBoundingClientRect();
    setRect(r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null);
  }, [anchor]);
  useLayoutEffect(() => {
    measure();
    if (cardRef.current) setH(cardRef.current.offsetHeight);
  }, [measure]);
  useEffect(() => {
    // 换页后目标异步挂上：短时间内多量几次
    const ts = [120, 400, 900].map((ms) => setTimeout(measure, ms));
    const on = () => measure();
    window.addEventListener("resize", on);
    const dismiss = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      onClose();
    };
    const t0 = setTimeout(() => {
      window.addEventListener("mousedown", dismiss, true);
      window.addEventListener("keydown", dismiss);
    }, 200);
    return () => {
      ts.forEach(clearTimeout);
      clearTimeout(t0);
      window.removeEventListener("resize", on);
      window.removeEventListener("mousedown", dismiss, true);
      window.removeEventListener("keydown", dismiss);
    };
  }, [measure, onClose]);
  if (!rect) return null;
  const W = 260;
  const pos = placeCard(rect, { width: window.innerWidth, height: window.innerHeight }, { width: W, height: h }, 10);
  return (
    <>
      <div className="hint-ring" style={{ left: rect.left - 4, top: rect.top - 4, width: rect.width + 8, height: rect.height + 8 }} aria-hidden="true" />
      <div ref={cardRef} className={`hint-card hint-${pos.side}`} role="status" style={{ left: pos.left, top: pos.top, width: W }}>
        {HINT_TEXT[anchor] ?? ""}
      </div>
    </>
  );
}

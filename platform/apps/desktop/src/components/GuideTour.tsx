/**
 * 首次上手指南（2026-11）：五步聚光引导，逐步框出侧栏、输入框与场景区等真实位置，说明卡放在旁边。
 * 步骤内容在 lib/guide-steps.ts；键盘：Esc 跳过、← → 上一步 / 下一步、Enter 下一步。
 * 指南期间整页加一层半透明遮罩（只框出当前位置），不能误点到下面的界面；结束时由调用方记“看过了”。
 * 第 75 批复评 P1-9：焦点锁在说明卡里（Tab / Shift+Tab 只在卡上的按钮之间循环，焦点跑到卡外立即拉回），关闭后焦点还回原处。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { GUIDE_STEPS, placeCard, stepCounter, unionRect, type GuideStep } from "../lib/guide-steps.ts";

type Rect = { left: number; top: number; width: number; height: number };

const PAD = 6;
const CARD_W = 340;

function anchorRect(anchors: string[]): Rect | null {
  const rects: Rect[] = [];
  for (const a of anchors) {
    const el = document.querySelector<HTMLElement>(`[data-tour="${a}"]`);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    rects.push({ left: r.left, top: r.top, width: r.width, height: r.height });
  }
  const u = unionRect(rects);
  return u ? { left: u.left - PAD, top: u.top - PAD, width: u.width + PAD * 2, height: u.height + PAD * 2 } : null;
}

/**
 * 第 75 批（D-331）：步骤可由调用方按角色给（lib/onboarding.ts guideTourSteps）；最后一步主按钮“开始第一件工作”——
 * 还没有事项时打开新建事项，有事项时聚焦输入框（onFinish 的第二个参数 "compose"）。
 */
export function GuideTour({
  onFinish,
  hasMatters,
  onNewMatter,
  steps = GUIDE_STEPS,
}: {
  onFinish: (how: "done" | "skipped", then?: "compose") => void;
  hasMatters: boolean;
  onNewMatter: () => void;
  steps?: readonly GuideStep[];
}) {
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [cardH, setCardH] = useState(190);
  const cardRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  // 打开前的焦点：关闭后还回去（调用方已把焦点移到别处——例如“开始第一件工作”聚焦输入框——时不抢）
  const before = useRef<HTMLElement | null>(typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null);
  useEffect(() => {
    const keep = (e: FocusEvent) => {
      const t = e.target as Node | null;
      if (t && layerRef.current && !layerRef.current.contains(t)) primaryRef.current?.focus();
    };
    document.addEventListener("focusin", keep);
    return () => {
      document.removeEventListener("focusin", keep);
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected) return;
      // 打开导览的按钮还在就还给它；第 75 批第二轮评审 N6：从上手面板里点“看一遍界面导览”时，那个按钮随面板关闭已卸载——
      // 焦点会落到 body，改还给上手浮标（还没挂上时等一帧）
      // 第三轮复核 R6：打开时焦点本来就在 body（菜单关闭后焦点没处去）——body 始终“连着”，还给它等于没还，也走浮标兜底
      const back = before.current;
      if (back && back !== document.body && back.isConnected) back.focus();
      else {
        const pill = () => document.querySelector<HTMLElement>("button.coach-pill-main, button.coach-pill-min, .coach-pill button");
        const el = pill();
        if (el) el.focus();
        else requestAnimationFrame(() => pill()?.focus());
      }
    };
  }, []);
  const step = steps[i]!;
  const last = i === steps.length - 1;

  const measure = useCallback(() => setRect(step.anchors.length ? anchorRect(step.anchors) : null), [step]);
  useLayoutEffect(() => {
    measure();
    if (cardRef.current) setCardH(cardRef.current.offsetHeight);
  }, [measure, i]);
  // 第 75 批：窗口尺寸变了，说明卡的位置按新视口重算（居中的第一步没有锚点，rect 不变也要重排）
  const [, setViewTick] = useState(0);
  useEffect(() => {
    const on = () => {
      measure();
      setViewTick((t) => t + 1);
    };
    window.addEventListener("resize", on);
    // 首页内容（事项、期限）异步载入会让输入框位置变动：短时间内再量一次
    const t = setTimeout(on, 250);
    return () => {
      window.removeEventListener("resize", on);
      clearTimeout(t);
    };
  }, [measure]);
  useEffect(() => {
    primaryRef.current?.focus();
  }, [i]);

  const next = () => (last ? onFinish("done") : setI((x) => x + 1));
  const prev = () => setI((x) => Math.max(0, x - 1));
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onFinish("skipped");
      } else if (e.key === "Tab") {
        // 焦点陷阱：只在说明卡的按钮之间循环
        const els = [...(cardRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
        if (els.length === 0) return;
        e.preventDefault();
        const at = els.indexOf(document.activeElement as HTMLElement);
        const to = e.shiftKey ? (at <= 0 ? els.length - 1 : at - 1) : at < 0 || at === els.length - 1 ? 0 : at + 1;
        els[to]!.focus();
      } else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const view = { width: window.innerWidth, height: window.innerHeight };
  const pos = placeCard(rect, view, { width: CARD_W, height: cardH });
  return (
    <div ref={layerRef} className="guide-layer" role="dialog" aria-modal="true" aria-labelledby="guide-title" aria-describedby="guide-body">
      {rect ? (
        <div className="guide-spot" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }} aria-hidden="true" />
      ) : (
        <div className="guide-dim" aria-hidden="true" />
      )}
      <div ref={cardRef} className={`guide-card guide-${pos.side}`} style={{ left: pos.left, top: pos.top, width: CARD_W }}>
        <div className="guide-meta">
          <span className="guide-count">{stepCounter(i, steps.length)}</span>
          <span className="guide-dots" aria-hidden="true">
            {steps.map((s, k) => (
              <span key={s.key} className={`guide-dot${k === i ? " on" : ""}`} />
            ))}
          </span>
        </div>
        <h2 id="guide-title" className="guide-title">
          {step.title}
        </h2>
        <p id="guide-body" className="guide-body">
          {step.body}
        </p>
        <div className="guide-actions">
          {!last && (
            <button className="btn-link guide-skip" onClick={() => onFinish("skipped")}>
              跳过
            </button>
          )}
          <span className="spacer" />
          {i > 0 && (
            <button className="btn-ghost btn-sm" onClick={prev}>
              上一步
            </button>
          )}
          {last ? (
            <button
              ref={primaryRef}
              className="btn-primary btn-sm"
              onClick={() => {
                if (hasMatters) onFinish("done", "compose");
                else {
                  onFinish("done");
                  onNewMatter();
                }
              }}
            >
              开始第一件工作
            </button>
          ) : (
            <button ref={primaryRef} className="btn-primary btn-sm" onClick={next}>
              {i === 0 ? "开始" : "下一步"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

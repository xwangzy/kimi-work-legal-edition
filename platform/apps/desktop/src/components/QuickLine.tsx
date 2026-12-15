/** 一句话入口的一行确认（V55 06 §4.1）：要写什么、预计多久、还差什么；回车开始。 */
import { useEffect, useRef, type ReactNode } from "react";
import { BusyLabel } from "./Loading.tsx";
import { Icon } from "./Icons.tsx";
import { expectText, expectTip, quotaText, type Expect } from "../lib/quick-start.ts";

export function QuickLine(p: {
  title: string;
  gets: string;
  lead: string;
  expect: Expect | null;
  asks: ReactNode[];
  pickSide: boolean;
  why: string;
  canStart: boolean;
  /** 一行里问不完（缺材料、要填的多于三项）：转到全部选项。 */
  full: boolean;
  busy: boolean;
  fast?: boolean;
  onFast?: (v: boolean) => void;
  onStart: () => void;
  onFull: () => void;
  onSwitch: () => void;
  onPlain: () => void;
  onClose: () => void;
  note: string;
  /** V55 §7：这次会带上的写法与要点 */
  carry?: ReactNode;
}) {
  const startRef = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  const box = useRef<HTMLElement>(null);
  // 新版 Chromium 的 scrollIntoView 返回 Promise，不能当作清理函数返回
  useEffect(() => {
    void box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  // 能开始时焦点落在“开始”，回车即发起；正在填的时候不抢焦点
  useEffect(() => {
    if (p.canStart && !was.current) {
      const a = document.activeElement;
      if (!a || a === document.body || a.closest(".composer")) startRef.current?.focus();
    }
    was.current = p.canStart;
  }, [p.canStart]);
  return (
    <section
      ref={box}
      className="quick"
      aria-label={`准备${p.title}`}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) p.onClose();
      }}
    >
      <p className="quick-main">
        准备<b>〈{p.title}〉</b>
        {p.lead ? `：${p.lead}` : p.gets ? `：会得到${p.gets}。` : "。"}
        {p.expect && (
          <span className="quick-time" title={expectTip(p.expect)}>
            {expectText(p.expect)}
            {p.fast ? "，写得更短" : ""}
            {quotaText(p.expect) ? `，${quotaText(p.expect)}` : ""}
          </span>
        )}
      </p>
      {p.asks.length > 0 && (
        <div className="quick-asks">
          <span className="quick-asks-h">{p.pickSide ? "这个事项有多方当事人，请你点一下我方是哪一方" : "还需要知道"}</span>
          {p.asks}
        </div>
      )}
      {p.carry}
      <div className="quick-foot">
        {!p.full ? (
          <button ref={startRef} type="button" className="btn btn-primary btn-sm" disabled={p.busy || !p.canStart} aria-busy={p.busy} onClick={p.onStart}>
            <BusyLabel busy={p.busy} busyText="正在开始…">
              开始 <span aria-hidden="true">⏎</span>
            </BusyLabel>
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-sm" onClick={p.onFull}>
            去补齐
          </button>
        )}
        {p.onFast && (
          <label className="quick-fast" title="推理更快、写得更短；核对原文、核验引用和交付前检查不省">
            <input type="checkbox" checked={!!p.fast} onChange={(e) => p.onFast!(e.target.checked)} /> 快一点
          </label>
        )}
        <button type="button" className="btn-link" onClick={p.onSwitch}>
          换个方法
        </button>
        <button type="button" className="btn-link" onClick={p.onFull}>
          全部选项
        </button>
        <button type="button" className="btn-link" onClick={p.onPlain}>
          不用方法，按我写的做
        </button>
        <span className="spacer" />
        <button type="button" className="icon-btn" aria-label="收起" title="收起（Esc）" onClick={p.onClose}>
          <Icon.x />
        </button>
      </div>
      {p.why && <p className="quick-why" role="status">{p.why}</p>}
      {p.note && <p className="quick-err" role="alert">{p.note}</p>}
    </section>
  );
}

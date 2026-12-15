/**
 * 两边都动过的段，逐段取舍（合并两版、Word 导回共用）：三栏并排，1 用左边的、2 用我的、3 我来写，上下键换段。
 * 没有“全部用某一边”：每一段都要看过再选。
 */
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import type { MergeConflict, Take } from "../api-doc.ts";
import { Inline } from "./DocCompare.tsx";

export interface ConflictLabels {
  base: string;
  theirs: string;
  mine: string;
  /** 按钮上怎么称呼对方，例如“王律师的” */
  useTheirs: string;
}

export function Conflicts({ items, where, picked, onPick, labels, tone }: { items: readonly MergeConflict[]; where: (c: MergeConflict) => string; picked: Readonly<Record<string, Take>>; onPick: (id: string, t: Take) => void; labels: ConflictLabels; tone: "member" | "external" }): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const cards = (): HTMLElement[] => [...(box.current?.querySelectorAll<HTMLElement>(".doc-cf") ?? [])];
  const onKey = (e: KeyboardEvent): void => {
    if ((e.target as HTMLElement).closest("textarea, input") || e.metaKey || e.ctrlKey || e.altKey) return;
    const list = cards();
    const i = list.findIndex((x) => x.contains(e.target as Node));
    const step = e.key === "ArrowDown" || e.key.toLowerCase() === "j" ? 1 : e.key === "ArrowUp" || e.key.toLowerCase() === "k" ? -1 : 0;
    if (step) {
      e.preventDefault();
      return list[Math.max(0, Math.min(list.length - 1, i + step))]?.focus();
    }
    const c = items[i];
    if (!c) return;
    if (e.key === "1") onPick(c.id, { take: "theirs" });
    else if (e.key === "2") onPick(c.id, { take: "mine" });
    else if (e.key === "3") {
      write(c);
      setTimeout(() => list[i]?.querySelector("textarea")?.focus(), 0);
    } else return;
    e.preventDefault();
  };
  const write = (c: MergeConflict): void => onPick(c.id, { take: "text", text: c.merged ?? c.mine ?? c.theirs ?? c.base });
  return (
    <div ref={box} className="doc-cfs" onKeyDown={onKey}>
      <p className="doc-keys">↑ ↓ 换段 · 1 {labels.useTheirs} · 2 用我的 · 3 我来写</p>
      {items.map((c) => {
        const t = picked[c.id];
        return (
          <section key={c.id} className={`doc-cf${t ? " done" : ""}`} tabIndex={0} aria-label={`${where(c)}，${t ? "已选" : "还没选"}`}>
            <div className="doc-cf-head">
              <b>{where(c)}</b>
              {!t && <span className="pill pill-orange">还没选</span>}
            </div>
            <div className="doc-cf-cols">
              <div>
                <h3>{labels.base}</h3>
                <p>{c.base || <i>（原来没有这一段）</i>}</p>
              </div>
              <div className={t?.take === "theirs" ? "on" : ""}>
                <h3>{labels.theirs}</h3>
                <p>{c.theirs === null ? <i>把这一段删掉了</i> : <Inline before={c.base} after={c.theirs} tone={tone} />}</p>
                <button type="button" className="btn-ghost btn-sm" aria-pressed={t?.take === "theirs"} onClick={() => onPick(c.id, { take: "theirs" })}>
                  {labels.useTheirs} <kbd>1</kbd>
                </button>
              </div>
              <div className={t?.take === "mine" ? "on" : ""}>
                <h3>{labels.mine}</h3>
                <p>{c.mine === null ? <i>我把这一段删掉了</i> : <Inline before={c.base} after={c.mine} tone="self" />}</p>
                <button type="button" className="btn-ghost btn-sm" aria-pressed={t?.take === "mine"} onClick={() => onPick(c.id, { take: "mine" })}>
                  用我的 <kbd>2</kbd>
                </button>
              </div>
            </div>
            <div className="doc-cf-own">
              {t?.take === "text" ? (
                <textarea value={t.text} rows={Math.min(10, Math.max(2, Math.ceil(t.text.length / 50)))} aria-label={`${where(c)}改成这样`} onChange={(e) => onPick(c.id, { take: "text", text: e.target.value })} />
              ) : (
                <button type="button" className="btn-link" onClick={() => write(c)}>
                  {c.merged ? "我来写（先把两边的改动合在一起）" : "我来写"} <kbd>3</kbd>
                </button>
              )}
              {t?.take === "text" && !t.text.trim() && <p className="doc-warn">写上这一段的文字，或选其中一边。</p>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

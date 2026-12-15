/**
 * 成果页正文（V55 06 §5.1、§5.2）：按段显示 Word 的文字与修改。
 * 单击放光标，直接打字就是改字；同一时刻只有当前段可编辑，所以几百段的文书打字、滚动都不受影响，跨段拖选也照常。
 * 段落里的字由 DOM 自己管（打字时不重画），停顿后才存；别人还没处理的修改不能直接改，要先接受或拒绝。
 */
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import type { DocBlock, DocChange } from "../api-doc.ts";
import { atEdge, caretOffset, hitsLocked, paint, setCaret, textOf } from "../lib/doc-dom.ts";
import { authorLabel, changeText, editBlock, isRemoved, isVisible, othersIn, piecesOf, secondsText } from "../lib/doc-page.ts";

export interface BodyApi {
  /** 能不能打字；不能时由页面说明原因（例如已签发要先确认） */
  mayType: () => boolean;
  typed: (key: string, text: string) => void;
  /** 离开这一段：马上存 */
  left: (key: string) => void;
  hasPending: (key: string) => boolean;
  /** 打了还没存的字；没有返回 null */
  pendingText: (key: string) => string | null;
  enter: (key: string, text: string, at: number) => void;
  joinUp: (key: string, text: string) => void;
  paste: (key: string, text: string, from: number, to: number, pasted: string) => void;
  hint: (key: string, text: string) => void;
  current: (key: string) => void;
  shift: (key: string) => void;
  toList: () => void;
  move: (key: string, dir: -1 | 1, x: number | null) => void;
  pickChange: (id: string) => void;
  hole: () => void;
  resolve: (ids: string[], action: "accept" | "reject") => void;
  editAccept: (changeId: string) => void;
  stop: () => void;
  retry: (key: string) => void;
  dropText: (key: string) => void;
  showSuggestion: (key: string) => void;
  showStale: (key: string) => void;
}
export interface Mode {
  canEdit: boolean;
  marks: boolean;
  mine: boolean;
  /** 光标放下时落在哪 */
  caret: MutableRefObject<{ key: string; at: number | "end" | { x: number; y: number } } | null>;
}

interface ParaProps {
  b: DocBlock;
  active: boolean;
  inTarget: boolean;
  selected: string | null;
  busy: string | null;
  failure: string | null;
  hint: string | null;
  basis: boolean;
  asked: number;
  advice: boolean;
  first: boolean;
  names: Record<string, string>;
  canEdit: boolean;
  canWrite: boolean;
  marks: boolean;
  mine: boolean;
  caret: Mode["caret"];
  api: MutableRefObject<BodyApi>;
}

function Busy({ since, onStop }: { since: string; onStop: () => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="doc-busy-line" role="status">
      正在按意见修改… 已 {secondsText(since)}
      <button type="button" className="btn-link" onClick={onStop}>
        停
      </button>
    </div>
  );
}

const Para = memo(function Para(p: ParaProps) {
  const { b, api } = p;
  const el = useRef<HTMLDivElement>(null);
  const mouse = useRef(false);
  const composing = useRef(false);
  const why = editBlock(b);
  const removed = isRemoved(b);
  const edit = p.active && p.canEdit && !why;
  const draw = (): void => {
    if (!el.current) return;
    paint(el.current, piecesOf(b, { marks: p.marks || removed, mine: p.mine || removed }), p.selected);
    const typed = api.current.pendingText(b.key);
    if (typed !== null && typed !== textOf(el.current)) el.current.textContent = typed;
  };
  // 正在打字的段落不重画：存完回来的内容和眼前的一样，重画会丢光标
  useLayoutEffect(() => {
    const d = el.current;
    if (!d) return;
    if (document.activeElement === d && (textOf(d) === b.text || api.current.hasPending(b.key) || composing.current)) return;
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b, p.marks, p.mine, p.selected]);

  useLayoutEffect(() => {
    const d = el.current;
    if (!d) return;
    if (!edit) {
      if (d.contentEditable !== "false") {
        d.contentEditable = "false";
        if (!api.current.hasPending(b.key)) draw();
      }
    } else if (d.contentEditable !== "plaintext-only") d.contentEditable = "plaintext-only";
    const c = p.caret.current;
    if (p.active && c?.key === b.key) {
      p.caret.current = null;
      d.focus({ preventScroll: typeof c.at === "object" });
      if (!edit) return;
      if (typeof c.at === "object") {
        const r = document.caretRangeFromPoint?.(c.at.x, c.at.y);
        if (r && d.contains(r.startContainer)) {
          const s = window.getSelection();
          s?.removeAllRanges();
          s?.addRange(r);
        } else setCaret(d, "end");
      } else setCaret(d, c.at);
    }
  });

  useEffect(() => {
    const d = el.current;
    if (!d || !edit) return;
    const before = (ev: Event): void => {
      const e = ev as InputEvent;
      if (!api.current.mayType()) return e.preventDefault();
      const t = e.inputType;
      if (t === "insertFromDrop" || t.startsWith("format")) return e.preventDefault();
      if (t === "insertParagraph" || t === "insertLineBreak") {
        e.preventDefault();
        if (e.isComposing) return;
        const at = caretOffset(d);
        if (at) api.current.enter(b.key, textOf(d), at.from);
        return;
      }
      if (hitsLocked(d, e.getTargetRanges())) {
        e.preventDefault();
        api.current.hint(b.key, "要改的字在还没处理的修改里：先接受或拒绝那一处，再改。");
      }
    };
    d.addEventListener("beforeinput", before);
    return () => d.removeEventListener("beforeinput", before);
  }, [edit, b.key, api]);

  const others = othersIn(b);
  const own = b.changes.filter((c) => c.origin === "self");
  const showRows = p.canWrite && (p.active || (p.selected !== null && others.some((c) => c.id === p.selected))) && (others.length > 0 || own.length > 0);
  const cls = ["doc-b", `k-${b.kind}`, b.align ? `al-${b.align}` : "", b.indent ? "ind" : "", p.active ? "cur" : "", p.inTarget ? "tgt" : "", others.length > 0 ? `has o-${others[0]!.origin}` : own.length > 0 ? "has o-self" : "", p.busy ? "busy" : "", p.basis ? "basis" : "", b.stale ? "stale" : ""].filter(Boolean).join(" ");
  const label = b.no !== null ? `第 ${b.no} 段` : "这一段";
  return (
    <div className={cls} data-key={b.key} data-sec={b.section}>
      <button
        type="button"
        className="doc-no"
        tabIndex={-1}
        aria-label={`选中${label}；按住 Shift 再点另一段可以连选`}
        title={`${label}（按住 Shift 点另一段可以连选）`}
        onClick={(e) => (e.shiftKey ? api.current.shift(b.key) : api.current.current(b.key))}
      >
        {b.no ?? ""}
      </button>
      <div className="doc-line">
        {b.label && <span className="doc-label">{b.label}</span>}
        <div
          ref={el}
          className="doc-t"
          role="textbox"
          aria-multiline="true"
          aria-readonly={!edit}
          aria-label={`${label}${others.length > 0 ? `，有 ${others.length} 处修改还没处理` : ""}`}
          tabIndex={p.active || p.first ? 0 : -1}
          spellCheck={false}
          onClick={(e) => {
            const s = window.getSelection();
            const t = e.target as HTMLElement;
            if (t.closest("[data-hole]") && !p.active) return api.current.hole();
            const c = t.closest<HTMLElement>("[data-c]")?.dataset.c;
            if (s && !s.isCollapsed) return;
            if (c) api.current.pickChange(c);
            if (!p.active) {
              p.caret.current = { key: b.key, at: { x: e.clientX, y: e.clientY } };
              api.current.current(b.key);
            }
          }}
          onMouseDown={() => {
            // 鼠标按下先不放光标：可能是在选一句话。松开后没选中文字，才算点进这一段
            mouse.current = true;
            window.addEventListener("mouseup", () => setTimeout(() => (mouse.current = false)), { once: true });
          }}
          onFocus={() => {
            if (!p.active && !mouse.current) {
              p.caret.current ??= { key: b.key, at: 0 };
              api.current.current(b.key);
            }
          }}
          onInput={() => {
            if (!composing.current && el.current) api.current.typed(b.key, textOf(el.current));
          }}
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={() => {
            composing.current = false;
            if (el.current) api.current.typed(b.key, textOf(el.current));
          }}
          onBlur={() => {
            composing.current = false;
            if (api.current.hasPending(b.key)) api.current.left(b.key);
            else draw();
          }}
          onPaste={(e) => {
            e.preventDefault();
            if (!edit || !api.current.mayType()) return;
            const d = el.current!;
            const s = window.getSelection();
            const at = caretOffset(d);
            const text = e.clipboardData.getData("text/plain");
            if (!at || !s || !text) return;
            if (hitsLocked(d, [s.getRangeAt(0) as unknown as StaticRange])) return api.current.hint(b.key, "选中的字里有还没处理的修改：先接受或拒绝那一处，再粘贴。");
            if (text.split(/\r\n|\r|\n/).filter((l) => l.trim()).length <= 1) document.execCommand("insertText", false, text.replace(/[\r\n]+/g, ""));
            else api.current.paste(b.key, textOf(d), at.from, at.to, text);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            const d = el.current!;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              return api.current.toList();
            }
            if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
            const at = edit ? caretOffset(d) : null;
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              const dir = e.key === "ArrowUp" ? -1 : 1;
              if (!edit || atEdge(d, dir)) {
                const r = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0).getClientRects()[0] : undefined;
                e.preventDefault();
                api.current.move(b.key, dir, r?.left ?? null);
              }
            } else if (at && at.from === at.to && e.key === "ArrowLeft" && at.from === 0) {
              e.preventDefault();
              api.current.move(b.key, -1, null);
            } else if (at && at.from === at.to && e.key === "ArrowRight" && at.to === textOf(d).length) {
              e.preventDefault();
              api.current.move(b.key, 1, 0);
            } else if (at && at.from === 0 && at.to === 0 && e.key === "Backspace" && b.kind !== "cell") {
              e.preventDefault();
              if (api.current.mayType()) api.current.joinUp(b.key, textOf(d));
            }
          }}
        />
        {(p.asked > 0 || p.advice || b.stale) && (
          <span className="doc-flags">
            {b.stale && (
              <button type="button" className="doc-flag doc-flag-btn" title={b.stale.reasons.join("\n")} onClick={() => api.current.showStale(b.key)}>
                依据已变
              </button>
            )}
            {p.asked > 0 && <span className="doc-flag">{p.asked} 条意见</span>}
            {p.advice && (
              <button type="button" className="doc-flag doc-flag-btn" onClick={() => api.current.showSuggestion(b.key)}>
                AI 有建议
              </button>
            )}
          </span>
        )}
      </div>
      {p.busy && <Busy since={p.busy} onStop={() => api.current.stop()} />}
      {p.failure && (
        <div className="doc-note doc-note-bad" role="alert">
          <span>{p.failure}</span>
          <span className="doc-note-acts">
            <button type="button" className="btn-link" onClick={() => void navigator.clipboard.writeText(el.current ? textOf(el.current) : "")}>
              复制我写的
            </button>
            <button type="button" className="btn-link" onClick={() => api.current.retry(b.key)}>
              再存一次
            </button>
            <button
              type="button"
              className="btn-link"
              onClick={() => {
                api.current.dropText(b.key);
                draw();
              }}
            >
              不要这次改的
            </button>
          </span>
        </div>
      )}
      {p.hint && !p.failure && (
        <div className="doc-note" role="status">
          {p.hint}
        </div>
      )}
      {p.active && p.canEdit && why && !showRows && <div className="doc-note">{why}。</div>}
      {showRows && (
        <div className="doc-rows">
          {others.map((c) => (
            <ChangeRow key={c.id} c={c} on={c.id === p.selected} names={p.names} api={api} />
          ))}
          {others.length > 1 && (
            <div className="doc-row doc-row-all">
              {others.every((c) => c.origin === "member") && (
                <button type="button" className="btn-ghost btn-sm" onClick={() => api.current.resolve(others.map((c) => c.id), "accept")}>
                  本段全部接受
                </button>
              )}
              <button type="button" className="btn-ghost btn-sm" onClick={() => api.current.resolve(others.map((c) => c.id), "reject")}>
                本段全部拒绝
              </button>
            </div>
          )}
          {own.length > 0 && (
            <div className="doc-row">
              <span className="doc-row-text">{removed ? "你删掉了这一段。" : own.some((c) => c.kind === "insert_block") ? "这一段是你加的。" : `你在这一段改了 ${own.length} 处。`}</span>
              <button type="button" className="btn-link" onClick={() => api.current.resolve(own.map((c) => c.id), "reject")}>
                撤销
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

function ChangeRow({ c, on, names, api }: { c: DocChange; on: boolean; names: Record<string, string>; api: MutableRefObject<BodyApi> }) {
  return (
    <div className={`doc-row${on ? " on" : ""}`}>
      <span className={`doc-dot o-${c.origin}`} aria-hidden="true" />
      <span className="doc-row-text">
        <b>{c.origin === "ai" ? "AI 改" : `${authorLabel(c, names)}改`}</b> {changeText(c)}
        {c.comment ? <small>{c.comment}</small> : null}
      </span>
      <span className="doc-row-acts">
        <button type="button" className="btn-ghost btn-sm" onClick={() => api.current.resolve([c.id], "accept")}>
          接受
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={() => api.current.resolve([c.id], "reject")}>
          拒绝
        </button>
        {(c.kind === "edit" || c.kind === "insert_block") && (
          <button type="button" className="btn-link" onClick={() => api.current.editAccept(c.id)}>
            改后接受
          </button>
        )}
      </span>
    </div>
  );
}

/** 在段尾按了回车：先在原地给一个空段，写了字才真的加进稿子。 */
export function FreshPara({ onSave, onDrop }: { onSave: (text: string, caret: number | "end", focus: boolean) => void; onDrop: (focus: boolean) => void }): ReactNode {
  const el = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const done = useRef(false);
  const composing = useRef(false);
  useEffect(() => el.current?.focus(), []);
  const save = (focus: boolean): void => {
    if (timer.current) clearTimeout(timer.current);
    const d = el.current;
    if (!d || done.current) return;
    const t = textOf(d);
    if (!t.trim()) {
      if (!focus) onDrop(false);
      return;
    }
    done.current = true;
    onSave(t, caretOffset(d)?.to ?? "end", focus);
  };
  return (
    <div className="doc-b k-p cur fresh">
      <span className="doc-no" aria-hidden="true" />
      <div className="doc-line">
        <div
          ref={el}
          className="doc-t"
          role="textbox"
          aria-label="新加的一段"
          contentEditable="plaintext-only"
          suppressContentEditableWarning
          data-hint="写新的一段"
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={() => (composing.current = false)}
          onInput={() => {
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => !composing.current && save(true), 1000);
          }}
          onBlur={() => save(false)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const empty = !textOf(el.current!).trim();
            if (e.key === "Escape" || (empty && e.key === "Backspace")) {
              e.preventDefault();
              e.stopPropagation();
              if (empty) {
                done.current = true;
                onDrop(true);
              } else save(true);
            } else if (e.key === "Enter") {
              e.preventDefault();
              save(true);
            }
          }}
        />
      </div>
    </div>
  );
}

type Unit = { t: "p"; b: DocBlock } | { t: "table"; id: string; rows: DocBlock[][][] };
/** 相邻的单元格拼成表；表格结构不能在这里改，格里的字可以。 */
export function unitsOf(blocks: readonly DocBlock[]): Unit[] {
  const out: Unit[] = [];
  for (const b of blocks) {
    if (!b.cell) {
      if (isVisible(b)) out.push({ t: "p", b });
      continue;
    }
    let last = out[out.length - 1];
    if (last?.t !== "table" || last.id !== `t${b.cell.table}`) out.push((last = { t: "table", id: `t${b.cell.table}`, rows: [] }));
    const row = (last.rows[b.cell.row] ??= []);
    (row[b.cell.col] ??= []).push(b);
  }
  return out;
}

export interface BodyProps {
  blocks: DocBlock[];
  names: Record<string, string>;
  current: string | null;
  target: readonly string[];
  selected: string | null;
  busy: { blocks: readonly string[]; since: string } | null;
  failures: Readonly<Record<string, string>>;
  hint: { key: string; text: string } | null;
  basis: ReadonlySet<string>;
  asked: ReadonlyMap<string, number>;
  advice: ReadonlySet<string>;
  canWrite: boolean;
  mode: Mode;
  api: MutableRefObject<BodyApi>;
  /** 在哪一段后面正加新的一段 */
  fresh: string | null;
  onFresh: (after: string, text: string, caret: number | "end", focus: boolean) => void;
  onFreshDrop: (after: string, focus: boolean) => void;
}

export function DocBody(p: BodyProps): ReactNode {
  const units = useMemo(() => unitsOf(p.blocks), [p.blocks]);
  const firstKey = p.blocks.find((b) => b.no !== null)?.key;
  const para = (b: DocBlock): ReactNode => (
    <Para
      key={b.key}
      b={b}
      active={p.current === b.key}
      inTarget={p.target.includes(b.key)}
      selected={p.selected && b.changes.some((c) => c.id === p.selected) ? p.selected : null}
      busy={p.busy?.blocks.includes(b.key) ? p.busy.since : null}
      failure={p.failures[b.key] ?? null}
      hint={p.hint?.key === b.key ? p.hint.text : null}
      basis={p.basis.has(b.key)}
      asked={p.asked.get(b.key) ?? 0}
      advice={p.advice.has(b.key)}
      first={p.current === null && b.key === firstKey}
      names={p.names}
      canEdit={p.mode.canEdit}
      canWrite={p.canWrite}
      marks={p.mode.marks}
      mine={p.mode.mine}
      caret={p.mode.caret}
      api={p.api}
    />
  );
  return (
    <>
      {units.map((u, i) =>
        u.t === "p" ? (
          <Fragment key={u.b.key}>
            {para(u.b)}
            {p.fresh === u.b.key && <FreshPara onSave={(t, c, f) => p.onFresh(u.b.key, t, c, f)} onDrop={(f) => p.onFreshDrop(u.b.key, f)} />}
          </Fragment>
        ) : (
          <table key={`${u.id}-${i}`} className="doc-table">
            <tbody>
              {u.rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, ci) => (
                    <td key={ci}>{c.map(para)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ),
      )}
    </>
  );
}

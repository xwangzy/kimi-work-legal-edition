/**
 * 事项页“期限与分工”（V55 04 §3.6）：送达登记推出的、文书载明的、不由送达触发的期限放在一张表里；送达要第二人独立核对；
 * 分工是能指派给同事的待办。没有第二人确认的一直写着“请同时在本所期限登记中登记”。
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { casework, type BoardView, type DateHint, type DeadlineOptions, type DeadlineRow, type ServiceRow, type ServiceSuggestion } from "../api-casework.ts";
import { nav } from "../App.tsx";
import { checkLead, confirmCell, dueWords, mismatchText, serviceLine } from "../lib/deadline-page.ts";
import { notifyDataChanged, onDataChanged } from "../lib/events.ts";
import { dismiss, dismissed } from "../lib/hint-dismiss.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { BlindCheck, ServiceForm, StandingForm, StatedForm } from "./DeadlineForms.tsx";
import type { CaseDoc } from "./IssuesPanel.tsx";
import { ListSkeleton, LoadError } from "./Loading.tsx";
import { Select } from "./Select.tsx";

type Open = { kind: "service"; edit?: ServiceRow; from?: ServiceSuggestion; servedOn?: string } | { kind: "stated"; edit?: DeadlineRow; name?: string; due?: string } | { kind: "standing"; edit?: DeadlineRow; ruleKind?: string; start?: string } | { kind: "check"; id: string } | null;

export function DeadlinesPanel(p: { matterId: string; docs: readonly CaseDoc[]; locked: boolean; sub: string | null; onSub: (s: string | null) => void; onOpenDoc: (d: { document_version_id: string; filename: string }) => void }) {
  const { matterId, locked } = p;
  const [board, setBoard] = useState<BoardView | null>(null);
  const [opts, setOpts] = useState<DeadlineOptions | null>(null);
  const [sugg, setSugg] = useState<ServiceSuggestion[]>([]);
  const [hints, setHints] = useState<DateHint[]>([]);
  const [legacy, setLegacy] = useState<{ todo_id: string; title: string; due_date?: string | null }[]>([]);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const [more, setMore] = useState<ReadonlySet<string>>(new Set());
  const [todo, setTodo] = useState<{ text: string; owner: string; due: string } | null>(null);
  const [showDone, setShowDone] = useState(false);

  const loadHints = useCallback(() => {
    casework
      .unregisteredDates(matterId)
      .then((r) => setHints(r.items.filter((h) => !dismissed(h.key))))
      .catch(() => setHints([]));
  }, [matterId]);
  const load = useCallback(() => {
    loadHints();
    Promise.all([casework.board(matterId), casework.deadlineOptions()])
      .then(([b, o]) => {
        setBoard(b);
        setOpts(o);
        setLoadErr(null);
      })
      .catch((e) => setLoadErr((e as Error).message));
    casework
      .suggestServices(matterId)
      .then((r) => setSugg(r.items))
      .catch(() => setSugg([]));
    api
      .todos(matterId)
      .then((r) => setLegacy(r.open))
      .catch(() => setLegacy([]));
  }, [matterId, loadHints]);
  useEffect(load, [load]);
  useEffect(() => onDataChanged(load), [load]);
  useEffect(() => {
    if (p.sub && board?.to_check.includes(p.sub)) setOpen({ kind: "check", id: p.sub });
  }, [p.sub, board === null]);

  if (loadErr && !board) return <LoadError what="期限" message={loadErr} onRetry={load} />;
  if (!board || !opts) return <ListSkeleton rows={5} />;

  const act = async (f: () => Promise<BoardView | unknown>, done?: string): Promise<boolean> => {
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      const b = (await f()) as BoardView | null;
      if (b && Array.isArray((b as BoardView).deadlines)) setBoard(b);
      if (done) setNote(done);
      notifyDataChanged();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const close = (): void => {
    setOpen(null);
    if (p.sub) p.onSub(null);
  };
  const saved = (b: BoardView, msg: string): void => {
    setBoard(b);
    setNote(msg);
    close();
    notifyDataChanged();
    loadHints();
    casework
      .suggestServices(matterId)
      .then((r) => setSugg(r.items))
      .catch(() => {});
  };
  const name = (u: string | null): string => (u ? (u === board.me ? "我" : (board.names[u] ?? "同事")) : "—");
  const people = board.writers.map((w) => ({ value: w, label: w === board.me ? "我" : (board.names[w] ?? "同事") }));
  const live = board.deadlines.filter((d) => d.status === "open");
  const done = board.deadlines.filter((d) => d.status === "done");
  const mism = board.services.filter((s) => s.check.state === "mismatch");
  const checks = board.services.filter((s) => board.to_check.includes(s.service_id));
  const openTodos = board.todos.filter((t) => t.status === "open");
  const doneTodos = board.todos.filter((t) => t.status === "done");
  const toExport = (format: "xlsx" | "ics"): void => {
    setErr(null);
    setNote(null);
    casework
      .exportDeadlines(format, matterId)
      .then((r) => r && setNote(`已导出 ${r.rows} 项期限：${r.filename}`))
      .catch((e) => setErr(`没有导出：${(e as Error).message}`));
  };
  const docName = (id: string | null): CaseDoc | undefined => (id ? p.docs.find((d) => d.document_version_id === id) : undefined);

  const deadlineRow = (d: DeadlineRow): ReactNode => {
    const w = dueWords(d.due, d.status === "done" ? "done" : "open");
    const c = confirmCell(d, board.confirm_text, board.names, board.me);
    const hasMore = !d.blind && !!(d.basis || d.note || d.start_basis);
    const isOpen = more.has(d.deadline_id);
    return (
      <li key={d.deadline_id} className={`cw-item dl-item${d.status === "done" ? " done" : ""}`}>
        <div className="dl-line">
          <div className="dl-when">
            <span className="dl-date">{d.blind ? "—" : (d.due ?? "未定")}</span>
            {!d.blind && <span className={`dl-left cw-due-${w.tone}`}>{w.text}</span>}
          </div>
          <div className="cw-body">
            <p className="cw-text">{d.name}</p>
            <p className="cw-sub">
              {c.text && <span className={c.tone === "bad" ? "cw-due-red" : c.tone === "warn" ? "cw-need" : ""}>{c.text}</span>}
              {d.registered_due && <span className="cw-need">登记时算的是 {d.registered_due}，按现在的送达登记和放假安排改成了上面的日期，请核对</span>}
              {hasMore && (
                <button type="button" className="btn-link" aria-expanded={isOpen} onClick={() => setMore((s) => { const n = new Set(s); if (isOpen) n.delete(d.deadline_id); else n.add(d.deadline_id); return n; })}>
                  怎么算的 {isOpen ? "▴" : "▾"}
                </button>
              )}
            </p>
            {isOpen && (
              <div className="cw-evidence">
                {d.start && <p><span className="cw-ev-label">起算</span>{d.start}{d.start_basis ? `：${d.start_basis}` : ""}</p>}
                {d.basis && <p><span className="cw-ev-label">依据</span>{d.basis}</p>}
                {d.note && <p><span className="cw-ev-label">注意</span>{d.note}</p>}
              </div>
            )}
          </div>
          <div className="dl-who">
            {locked || d.blind || d.status === "done" ? (
              <span className="muted">{name(d.owner)}</span>
            ) : (
              <Select className="select-sm" aria-label={`${d.name}：谁负责`} value={d.owner ?? ""} options={[{ value: "", label: "没有指派" }, ...people]} onChange={(v) => void act(() => casework.saveDeadline(matterId, { deadline_id: d.deadline_id, owner: v || null }))} />
            )}
          </div>
          <div className="cw-act">
            {!locked && !d.blind && d.status === "open" && (
              <>
                <button type="button" className="btn-link" disabled={busy} onClick={() => void act(() => casework.closeDeadline(matterId, d.deadline_id, "done"), `“${d.name}”已标为办完，提醒一并撤掉。`)}>
                  办完了
                </button>
                {d.category !== "service" && (
                  <button type="button" className="btn-link" onClick={() => setOpen(d.category === "standing" ? { kind: "standing", edit: d } : { kind: "stated", edit: d })}>
                    改
                  </button>
                )}
                {d.category !== "service" && <ConfirmButton label="删掉" className="btn-link" confirmLabel="删掉" question="删掉这项期限？" onConfirm={() => act(() => casework.closeDeadline(matterId, d.deadline_id, "void")).then(() => undefined)} />}
              </>
            )}
            {!locked && d.status === "done" && (
              <button type="button" className="btn-link" disabled={busy} onClick={() => void act(() => casework.closeDeadline(matterId, d.deadline_id, "open"))}>
                还没办完
              </button>
            )}
          </div>
        </div>
      </li>
    );
  };

  return (
    <section className="cw" aria-label="期限与分工">
      {err && (
        <div className="banner banner-red" role="alert">
          {err}
        </div>
      )}
      {note && (
        <p className="muted" role="status">
          {note}
        </p>
      )}
      {!locked && checks.map((s) => (
        <div key={s.service_id} className="banner banner-orange banner-inline">
          <span>{board.names[s.author] ?? "同事"}登记了一次送达，请你独立核对。核对之前这里不显示他填的内容。</span>
          <button type="button" className="btn-link" onClick={() => setOpen({ kind: "check", id: s.service_id })}>
            去核对
          </button>
        </div>
      ))}
      {mism.map((s) => (
        <div key={s.service_id} className="banner banner-red banner-inline" role="alert">
          <span>
            {s.doc_label}：{mismatchText(s, board.names, board.me)}
          </span>
          {!locked && s.author === board.me && (
            <button type="button" className="btn-link" onClick={() => setOpen({ kind: "service", edit: s })}>
              看登记并更正
            </button>
          )}
        </div>
      ))}

      <div className="cw-head">
        <h2 className="section-title h-sub">期限</h2>
        <div className="cw-head-actions">
          {live.length + done.length > 0 && (
            <>
              <button type="button" className="btn-ghost btn-sm" onClick={() => toExport("xlsx")}>
                导出表格
              </button>
              <button type="button" className="btn-ghost btn-sm" onClick={() => toExport("ics")}>
                导出日历
              </button>
            </>
          )}
          {!locked && (
            <>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen({ kind: "stated" })}>
                加文书载明的期限
              </button>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen({ kind: "standing" })}>
                算时效、保全、执行期限
              </button>
              <button type="button" className="btn-primary btn-sm" onClick={() => setOpen({ kind: "service" })}>
                登记送达
              </button>
            </>
          )}
        </div>
      </div>
      <p className="cw-lead">
        {checkLead(board)}
        {board.double_entry}。
      </p>
      {hints.length > 0 && !locked && (
        <div className="cw-sugg">
          {hints.slice(0, 5).map((h) => (
            <p key={h.key}>
              任务“{h.run_title}”里填了{h.name}：<b>{h.date}</b>，这里还没有登记。
              <button type="button" className="btn-link" onClick={() => setOpen(h.kind === "served" ? { kind: "service", servedOn: h.date } : h.kind === "standing" ? { kind: "standing", ruleKind: h.rule_kind, start: h.date } : { kind: "stated", name: h.name, due: h.date })}>
                登记
              </button>
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  dismiss(h.key);
                  setHints((x) => x.filter((y) => y.key !== h.key));
                }}
              >
                不用
              </button>
            </p>
          ))}
        </div>
      )}
      {sugg.length > 0 && !locked && (
        <div className="cw-sugg">
          {sugg.slice(0, 4).map((s) => (
            <p key={s.document_version_id}>
              《{s.filename}》像是送达的文书，还没登记送达日。
              <button type="button" className="btn-link" onClick={() => setOpen({ kind: "service", from: s })}>
                登记送达
              </button>
            </p>
          ))}
          {sugg.length > 4 && <p className="muted">还有 {sugg.length - 4} 份。</p>}
        </div>
      )}
      {live.length === 0 && done.length === 0 ? (
        <div className="cw-empty">
          <p>收到起诉状、判决书、仲裁通知时登记送达日，按文书类型算出答辩期、上诉期等期限并提醒。举证期限、开庭时间照文书写的登记。</p>
          <p className="muted">{board.not_covered}</p>
        </div>
      ) : (
        <>
          <ul className="cw-list dl-list">{live.map(deadlineRow)}</ul>
          {live.length === 0 && <p className="muted">没有还没办完的期限。</p>}
          {done.length > 0 && (
            <details className="cw-fold">
              <summary>办完的（{done.length}）</summary>
              <ul className="cw-list dl-list">{done.map(deadlineRow)}</ul>
            </details>
          )}
          <p className="muted cw-small">{board.not_covered}</p>
        </>
      )}

      {board.services.filter((s) => !s.blind).length > 0 && (
        <div className="cw-sec">
          <h2 className="section-title h-sub">送达登记</h2>
          <ul className="cw-list">
            {board.services
              .filter((s) => !s.blind)
              .map((s) => (
                <li key={s.service_id} className="cw-item">
                  <div className="cw-line">
                    <div className="cw-body">
                      <p className="cw-text">{s.doc_label}</p>
                      <p className="cw-sub">
                        <span>{serviceLine(s)}</span>
                        <span>{name(s.author)}登记</span>
                        {s.check.state === "ok" && <span>{name(s.check.by)}已核对，一致</span>}
                        {s.check.state === "none" && s.checker && <span className="cw-need">等{name(s.checker)}核对</span>}
                        {s.check.state === "none" && !s.checker && board.second_person && <span className="cw-need">还没请人核对</span>}
                        {docName(s.document_version_id) && (
                          <button type="button" className="btn-link" onClick={() => p.onOpenDoc(docName(s.document_version_id)!)}>
                            看文书
                          </button>
                        )}
                      </p>
                    </div>
                    {!locked && (
                      <div className="cw-act">
                        <button
                          type="button"
                          className="btn-link"
                          disabled={busy}
                          onClick={() =>
                            void act(async () => {
                              const r = await casework.serviceNotice(matterId, s.service_id);
                              setTimeout(() => setNote(`已生成《${r.filename}》，在“成果”里改好、签发后导出对外版再发给客户。`), 0);
                            })
                          }
                        >
                          给客户的告知函
                        </button>
                        <button type="button" className="btn-link" onClick={() => setOpen({ kind: "service", edit: s })}>
                          更正
                        </button>
                        <ConfirmButton label="撤销" className="btn-link" confirmLabel="撤销登记" question="撤销这次送达登记？由它算出的期限和提醒会一并撤掉。" onConfirm={() => act(() => casework.removeService(matterId, s.service_id)).then(() => undefined)} />
                      </div>
                    )}
                  </div>
                </li>
              ))}
          </ul>
        </div>
      )}

      <div className="cw-sec">
        <h2 className="section-title h-sub">分工</h2>
        {openTodos.length + legacy.length === 0 && !todo && <p className="muted">还没有待办。{locked ? "" : board.writers.length > 1 ? "写下要办什么，可以指派给同事，到期前在他的首页提醒。" : "写下要办什么，到期前在首页提醒你。"}</p>}
        <ul className="cw-list dl-list">
          {openTodos.map((t) => {
            const w = t.due ? dueWords(t.due) : null;
            return (
              <li key={t.todo_id} className="cw-item dl-item">
                <div className="dl-line">
                  <div className="dl-when">
                    <span className="dl-date">{t.due ?? "没有日期"}</span>
                    {w && <span className={`dl-left cw-due-${w.tone}`}>{w.text}</span>}
                  </div>
                  <div className="cw-body">
                    <p className="cw-text">{t.text}</p>
                  </div>
                  <div className="dl-who">
                    {locked ? <span className="muted">{name(t.owner)}</span> : <Select className="select-sm" aria-label={`${t.text}：谁来办`} value={t.owner ?? ""} options={[{ value: "", label: "没有指派" }, ...people]} onChange={(v) => void act(() => casework.setTodo(matterId, { todo_id: t.todo_id, owner: v || null }))} />}
                  </div>
                  <div className="cw-act">
                    {!locked && (
                      <>
                        <button type="button" className="btn-link" disabled={busy} onClick={() => void act(() => casework.setTodo(matterId, { todo_id: t.todo_id, status: "done" }))}>
                          办完了
                        </button>
                        <ConfirmButton label="删掉" className="btn-link" confirmLabel="删掉" question="删掉这条待办？" onConfirm={() => act(() => casework.setTodo(matterId, { todo_id: t.todo_id, status: "void" })).then(() => undefined)} />
                      </>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
          {legacy.map((t) => {
            const w = t.due_date ? dueWords(t.due_date) : null;
            return (
              <li key={t.todo_id} className="cw-item dl-item">
                <div className="dl-line">
                  <div className="dl-when">
                    <span className="dl-date">{t.due_date ?? "没有日期"}</span>
                    {w && <span className={`dl-left cw-due-${w.tone}`}>{w.text}</span>}
                  </div>
                  <div className="cw-body">
                    <p className="cw-text">{t.title}</p>
                  </div>
                  <div className="dl-who">
                    <span className="muted">只在这台电脑</span>
                  </div>
                  <div className="cw-act">
                    {!locked && (
                      <button type="button" className="btn-link" disabled={busy} onClick={() => void act(() => api.updateTodo(matterId, t.todo_id, { done: true }).then(() => null)).then(load)}>
                        办完了
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        {!locked &&
          (todo ? (
            <div className="cw-form dl-todo-form">
              <label className="field field-wide">
                <span>要办什么</span>
                <input type="text" autoFocus value={todo.text} maxLength={300} placeholder="例如：向客户要 2025 年 3 月的送货单原件" onChange={(e) => setTodo({ ...todo, text: e.target.value })} />
              </label>
              <div className="field">
                <span>谁来办</span>
                <Select aria-label="谁来办" value={todo.owner} options={[{ value: "", label: "没有指派" }, ...people]} onChange={(v) => setTodo({ ...todo, owner: v })} />
              </div>
              <label className="field">
                <span>什么时候之前（可不写）</span>
                <input type="date" value={todo.due} min={board.today} onChange={(e) => setTodo({ ...todo, due: e.target.value })} />
              </label>
              <div className="cw-form-actions">
                <button type="button" className="btn-ghost btn-sm" onClick={() => setTodo(null)}>
                  取消
                </button>
                <button type="button" className="btn-primary btn-sm" disabled={busy || !todo.text.trim()} onClick={() => void act(() => casework.setTodo(matterId, { text: todo.text.trim(), owner: todo.owner || null, due: todo.due || null })).then((ok) => ok && setTodo(null))}>
                  加进去
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn-link" onClick={() => setTodo({ text: "", owner: board.me, due: "" })}>
              加一条待办
            </button>
          ))}
        {doneTodos.length > 0 && (
          <p>
            <button type="button" className="btn-link" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
              办完的 {doneTodos.length} 条 {showDone ? "▴" : "▾"}
            </button>
          </p>
        )}
        {showDone && (
          <ul className="cw-list">
            {doneTodos.map((t) => (
              <li key={t.todo_id} className="cw-item done">
                <div className="cw-line">
                  <div className="cw-body">
                    <p className="cw-text">{t.text}</p>
                  </div>
                  {!locked && (
                    <div className="cw-act">
                      <button type="button" className="btn-link" disabled={busy} onClick={() => void act(() => casework.setTodo(matterId, { todo_id: t.todo_id, status: "open" }))}>
                        还没办完
                      </button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {!locked && (
        <p className="muted cw-small">
          只想到时候响一下、不算案件期限的，
          <button type="button" className="btn-link" onClick={() => nav(`/reminders/new/${encodeURIComponent(matterId)}`)}>
            单独设一条提醒
          </button>
          。
        </p>
      )}

      {open?.kind === "service" && <ServiceForm matterId={matterId} board={board} opts={opts} docs={p.docs} edit={open.edit} from={open.from} servedOn={open.servedOn} onClose={close} onSaved={saved} onStated={(n) => setOpen({ kind: "stated", name: n })} />}
      {open?.kind === "stated" && <StatedForm matterId={matterId} board={board} docs={p.docs} edit={open.edit} name={open.name} due={open.due} onClose={close} onSaved={saved} />}
      {open?.kind === "standing" && <StandingForm matterId={matterId} board={board} opts={opts} edit={open.edit} ruleKind={open.ruleKind} start={open.start} onClose={close} onSaved={saved} />}
      {open?.kind === "check" && <BlindCheck matterId={matterId} serviceId={open.id} opts={opts} today={board.today} docs={p.docs} onClose={close} onDone={(b) => { setBoard(b); notifyDataChanged(); }} />}
    </section>
  );
}

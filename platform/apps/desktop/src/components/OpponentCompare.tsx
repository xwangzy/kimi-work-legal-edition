/**
 * 对方文书逐段对照（V55 06 §4.2，04 §3.4“清单完整性”）：左边是对方文书的每一段，右边是它对应的主张。
 * AI 先对，已经对上的不用逐段点；没对上的由律师对到某一项、新建一项，或标“无需回应”。不妨碍先写，签发和导出对外版前要处理完。
 */
import { useCallback, useEffect, useState } from "react";
import { casework, type IssueRow, type OppPara, type OpponentView } from "../api-casework.ts";
import { compareLine, CHOICE_TEXT, decided, stepId } from "../lib/issues-page.ts";
import type { CaseDoc } from "./IssuesPanel.tsx";
import { ListSkeleton, LoadError } from "./Loading.tsx";
import { Select } from "./Select.tsx";

export function OpponentCompare(p: { matterId: string; docs: readonly CaseDoc[]; suggested: readonly CaseDoc[]; locked: boolean; onBack: () => void; onOpenDoc: (d: { document_version_id: string; filename: string }) => void }) {
  const usable = p.docs.filter((d) => !d.quarantined_at);
  const [doc, setDoc] = useState<string>(p.suggested[0]?.document_version_id ?? "");
  const [view, setView] = useState<OpponentView | null>(null);
  const [issues, setIssues] = useState<IssueRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openOnly, setOpenOnly] = useState(true);
  const [editing, setEditing] = useState<number | null>(null);
  const [creating, setCreating] = useState<{ i: number; text: string } | null>(null);

  const load = useCallback(() => {
    if (!doc) return;
    setLoadErr(null);
    casework
      .opponent(p.matterId, doc)
      .then((v) => {
        setView(v);
        setIssues(v.issues);
      })
      .catch((e) => {
        setView(null);
        setLoadErr((e as Error).message);
      });
  }, [p.matterId, doc]);
  useEffect(() => {
    setView(null);
    setEditing(null);
    setCreating(null);
    load();
  }, [load]);

  const opp = issues.filter((i) => i.type === "opponent");
  const set = async (para: OppPara, c: { issues?: string[]; skip?: boolean }) => {
    setBusy(true);
    setErr(null);
    try {
      const v = await casework.mapOpponent(p.matterId, doc, [{ i: para.i, hash: para.hash, ...c }]);
      setView(v);
      setEditing(null);
      setCreating(null);
    } catch (e) {
      setErr((e as Error).message);
      load();
    } finally {
      setBusy(false);
    }
  };
  const create = async (para: OppPara, text: string) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await casework.setIssue(p.matterId, { type: "opponent", text });
      setIssues(r.issues);
      const v = await casework.mapOpponent(p.matterId, doc, [{ i: para.i, hash: para.hash, issues: [...para.issues, r.issue_id] }]);
      setView(v);
      setCreating(null);
      setEditing(null);
    } catch (e) {
      setErr((e as Error).message);
      load();
    } finally {
      setBusy(false);
    }
  };

  const paras = view?.paras ?? [];
  const openIds = paras.filter((x) => x.open).map((x) => String(x.i));
  const jump = (): void => {
    const cur = document.activeElement?.closest("[data-para]")?.getAttribute("data-para") ?? null;
    const n = stepId(openIds, cur && openIds.includes(cur) ? cur : null, 1);
    const el = n ? document.querySelector<HTMLElement>(`[data-para="${n}"]`) : null;
    el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  };
  const labelOf = (id: string): string => {
    const i = opp.find((x) => x.issue_id === id);
    return i ? `${i.order}. ${i.text}` : "已删掉的一项";
  };
  const filename = usable.find((d) => d.document_version_id === doc)?.filename;

  return (
    <section className="cw cw-compare" aria-label="对照对方文书">
      <div className="cw-head">
        <button type="button" className="btn-link" onClick={p.onBack}>
          返回争点
        </button>
        <div className="cw-doc-pick">
          <Select className="select-sm" aria-label="对方文书" placeholder="选对方的文书" value={doc} options={(p.suggested.length > 0 ? [...p.suggested, ...usable.filter((d) => !p.suggested.includes(d))] : usable).map((d) => ({ value: d.document_version_id, label: d.filename }))} onChange={setDoc} />
        </div>
        {filename && (
          <button type="button" className="btn-link" onClick={() => p.onOpenDoc({ document_version_id: doc, filename })}>
            看全文
          </button>
        )}
      </div>
      {!doc && <p className="muted">{usable.length === 0 ? "这个事项还没有材料。先在“材料”里加上对方的起诉状或答辩状。" : "选一份对方的起诉状、上诉状或答辩状。"}</p>}
      {loadErr && <LoadError what="对照" message={loadErr} onRetry={load} />}
      {doc && !view && !loadErr && <ListSkeleton rows={6} />}
      {err && (
        <div className="banner banner-red" role="alert">
          {err}
        </div>
      )}
      {view && !view.started && (
        <div className="cw-empty">
          <p>把这份文书的每一段和“对方的主张”对起来，看有没有漏回应的。AI 列主张时引到原句的会自动对上，抬头、落款自动标为无需回应，剩下的由你定。</p>
          <p className="muted">开始之后，这份文书还有没对上的段落时，签发和导出对外版会被拦下；不妨碍先写。</p>
          {!p.locked && (
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setErr(null);
                casework
                  .opponent(p.matterId, doc, true)
                  .then((v) => {
                    setView(v);
                    setIssues(v.issues);
                  })
                  .catch((e) => setErr((e as Error).message))
                  .finally(() => setBusy(false));
              }}
            >
              开始逐段对照
            </button>
          )}
        </div>
      )}
      {view?.started && (
        <>
          <div className="cw-cmp-bar">
            <p className={openIds.length > 0 ? "cw-need" : "muted"} role="status">
              {compareLine(paras)}
            </p>
            <span className="spacer" />
            {openIds.length > 0 && (
              <button type="button" className="btn-ghost btn-sm" onClick={jump}>
                下一段没对上的
              </button>
            )}
            <label className="cw-filter">
              <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />
              淡化已对上的
            </label>
          </div>
          <div className="cw-cmp" role="table" aria-label="逐段对照">
            <div className="cw-cmp-row cw-cmp-h" role="row">
              <span role="columnheader">对方文书</span>
              <span role="columnheader">对应的主张</span>
            </div>
            {paras.map((x) => {
              const edit = !p.locked && (x.open || editing === x.i);
              return (
                <div key={x.i} role="row" data-para={x.i} tabIndex={x.open ? 0 : -1} className={`cw-cmp-row${x.open ? " open" : openOnly ? " quiet" : ""}`}>
                  <p role="cell">{x.text}</p>
                  <div role="cell" className="cw-cmp-to">
                    {!x.open && x.skip && x.issues.length === 0 && <span className="muted">无需回应</span>}
                    {x.issues.map((id) => {
                      const i = opp.find((o) => o.issue_id === id);
                      return (
                        <p key={id} className="cw-cmp-issue">
                          {labelOf(id)} {i && <span className={`pill ${decided(i) ? "pill-gray" : "pill-orange"}`}>{CHOICE_TEXT[i.choice]}</span>}
                          {edit && !x.open && (
                            <button type="button" className="btn-link" disabled={busy} onClick={() => void set(x, { issues: x.issues.filter((y) => y !== id) })}>
                              去掉
                            </button>
                          )}
                        </p>
                      );
                    })}
                    {edit && creating?.i !== x.i && (
                      <div className="cw-cmp-acts">
                        {x.open && <span className="cw-need">没有对上</span>}
                        <Select className="select-sm" aria-label="对到哪一项" placeholder="对到某一项" value="" disabled={busy || opp.length === 0} options={opp.filter((o) => !x.issues.includes(o.issue_id)).map((o) => ({ value: o.issue_id, label: `${o.order}. ${o.text.slice(0, 40)}` }))} onChange={(v) => void set(x, { issues: [...x.issues, v] })} />
                        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => setCreating({ i: x.i, text: x.text.slice(0, 300) })}>
                          新建一项
                        </button>
                        {!x.skip && x.issues.length === 0 && (
                          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void set(x, { skip: true })}>
                            无需回应
                          </button>
                        )}
                        {!x.open && (
                          <button type="button" className="btn-link" onClick={() => setEditing(null)}>
                            好了
                          </button>
                        )}
                      </div>
                    )}
                    {edit && creating?.i === x.i && (
                      <div className="cw-form">
                        <label className="field field-wide">
                          <span>对方在这一段主张什么</span>
                          <textarea rows={3} autoFocus value={creating.text} maxLength={1000} onChange={(e) => setCreating({ i: x.i, text: e.target.value })} />
                        </label>
                        <div className="cw-form-actions">
                          <button type="button" className="btn-ghost btn-sm" onClick={() => setCreating(null)}>
                            取消
                          </button>
                          <button type="button" className="btn-primary btn-sm" disabled={busy || !creating.text.trim()} onClick={() => void create(x, creating.text.trim())}>
                            建一项并对上
                          </button>
                        </div>
                      </div>
                    )}
                    {!edit && !p.locked && (
                      <button type="button" className="btn-link cw-cmp-edit" onClick={() => setEditing(x.i)}>
                        改
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

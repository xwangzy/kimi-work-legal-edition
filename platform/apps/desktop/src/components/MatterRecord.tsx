/**
 * 本案指示与采用的依据（V55 04 §3.1）：律师对这件案子交代过的话、决定采用的依据。之后在这个事项里发起的任务都会带上；停用后不再带。
 */
import { useEffect, useState } from "react";
import { casework, type MatterRecordView } from "../api-casework.ts";
import { fmtWhen } from "../lib/labels.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";

/** 法条原文常有几百字：先露两行，点开看全。 */
function Quote({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 90;
  return (
    <>
      <q className={`cw-quote${long && !open ? " clamp-2" : ""}`}>{text}</q>
      {long && (
        <button type="button" className="btn-link btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "收起" : "看全文"}
        </button>
      )}
    </>
  );
}

export function MatterRecord({ matterId, locked }: { matterId: string; locked: boolean }) {
  const [view, setView] = useState<MatterRecordView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [say, setSay] = useState<{ id?: string; text: string } | null>(null);
  const [auth, setAuth] = useState<{ id?: string; name: string; quote: string; source: string } | null>(null);
  useEffect(() => {
    casework
      .record(matterId)
      .then(setView)
      .catch((e) => setErr((e as Error).message));
  }, [matterId]);
  const run = async (f: () => Promise<MatterRecordView>): Promise<boolean> => {
    setBusy(true);
    setErr(null);
    try {
      setView(await f());
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (!view) return err ? <p className="muted">本案指示没有取到：{err}</p> : null;
  if (locked && view.instructions.length + view.authorities.length === 0) return null;
  return (
    <div className="cw-sec cw-record">
      <h2 className="section-title h-sub">本案指示与采用的依据</h2>
      <p className="cw-lead">之后在这个事项里开始的任务都会带上；停用后不再带，已写好的稿子不变。</p>
      {err && (
        <div className="banner banner-red" role="alert">
          {err}
        </div>
      )}
      <ul className="cw-list">
        {view.instructions.map((r) => (
          <li key={r.id} className="cw-item">
            <div className="cw-line">
              <div className="cw-body">
                <p className="cw-text">{r.text}</p>
                <p className="cw-sub">
                  指示 · {r.author_name ?? "同事"} {fmtWhen(r.at)}
                  {!locked && (
                    <span className="cw-quiet">
                      <button type="button" className="btn-link" onClick={() => setSay({ id: r.id, text: r.text })}>
                        改
                      </button>
                      <ConfirmButton label="停用" className="btn-link" confirmLabel="停用" question="停用这条指示？" onConfirm={() => run(() => casework.setInstruction(matterId, { id: r.id, active: false })).then(() => undefined)} />
                    </span>
                  )}
                </p>
              </div>
            </div>
          </li>
        ))}
        {view.authorities.map((r) => (
          <li key={r.id} className="cw-item">
            <div className="cw-line">
              <div className="cw-body">
                <p className="cw-text">{r.name}</p>
                {r.quote && <Quote text={r.quote} />}
                <p className="cw-sub">
                  依据{r.source ? ` · ${r.source}` : ""} · {r.author_name ?? "同事"} {fmtWhen(r.at)}
                  {!locked && (
                    <span className="cw-quiet">
                      <button type="button" className="btn-link" onClick={() => setAuth({ id: r.id, name: r.name, quote: r.quote ?? "", source: r.source ?? "" })}>
                        改
                      </button>
                      <ConfirmButton label="停用" className="btn-link" confirmLabel="停用" question="停用这条依据？" onConfirm={() => run(() => casework.setAuthority(matterId, { id: r.id, active: false })).then(() => undefined)} />
                    </span>
                  )}
                </p>
              </div>
            </div>
          </li>
        ))}
      </ul>
      {say && (
        <div className="cw-form">
          <label className="field field-wide">
            <span>指示（一条说一件事）</span>
            <textarea rows={2} autoFocus value={say.text} maxLength={1000} placeholder="例如：不主动提及双方 2025 年的和解谈判" onChange={(e) => setSay({ ...say, text: e.target.value })} />
          </label>
          <div className="cw-form-actions">
            <button type="button" className="btn-ghost btn-sm" onClick={() => setSay(null)}>
              取消
            </button>
            <button type="button" className="btn-primary btn-sm" disabled={busy || !say.text.trim()} onClick={() => void run(() => casework.setInstruction(matterId, { ...(say.id ? { id: say.id } : {}), text: say.text.trim() })).then((ok) => ok && setSay(null))}>
              保存
            </button>
          </div>
        </div>
      )}
      {auth && (
        <div className="cw-form">
          <label className="field field-wide">
            <span>依据（法规名称与条号、案例或合同条款）</span>
            <input type="text" autoFocus value={auth.name} maxLength={200} onChange={(e) => setAuth({ ...auth, name: e.target.value })} />
          </label>
          <label className="field field-wide">
            <span>原文（可不写）</span>
            <textarea rows={2} value={auth.quote} maxLength={1000} onChange={(e) => setAuth({ ...auth, quote: e.target.value })} />
          </label>
          <label className="field field-wide">
            <span>从哪里来（可不写）</span>
            <input type="text" value={auth.source} maxLength={60} onChange={(e) => setAuth({ ...auth, source: e.target.value })} />
          </label>
          <div className="cw-form-actions">
            <button type="button" className="btn-ghost btn-sm" onClick={() => setAuth(null)}>
              取消
            </button>
            <button type="button" className="btn-primary btn-sm" disabled={busy || !auth.name.trim()} onClick={() => void run(() => casework.setAuthority(matterId, { ...(auth.id ? { id: auth.id } : {}), name: auth.name.trim(), quote: auth.quote.trim(), source: auth.source.trim() })).then((ok) => ok && setAuth(null))}>
              保存
            </button>
          </div>
        </div>
      )}
      {!locked && !say && !auth && (
        <p className="cw-form-actions cw-start">
          <button type="button" className="btn-link" onClick={() => setSay({ text: "" })}>
            加一条指示
          </button>
          <button type="button" className="btn-link" onClick={() => setAuth({ name: "", quote: "", source: "" })}>
            加一条依据
          </button>
        </p>
      )}
    </div>
  );
}

/**
 * 本次记下了这些（V55 04 §4.2）：任务结束时写回事项记录的本案指示、依据、回应理由与新事实，列给律师看，可以改、可以不要。
 * 没写回过的任务（快速问答、非诉讼文书）不显示。
 */
import { useEffect, useState } from "react";
import { nav } from "../App.tsx";
import { casework, type RecordedView } from "../api-casework.ts";
import { recordedHead } from "../lib/recorded.ts";

export function RunRecorded({ matterId, runId, canWrite }: { matterId: string; runId: string; canWrite: boolean }) {
  const [r, setR] = useState<RecordedView | null>(null);
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    let on = true;
    casework.recorded(matterId, runId).then((x) => on && setR(x.recorded), () => undefined);
    return () => {
      on = false;
    };
  }, [matterId, runId]);
  const head = r ? recordedHead(r) : "";
  if (!r || !head) return null;
  const act = async (f: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await f();
      setR((await casework.recorded(matterId, runId)).recorded);
      setEdit(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="run-recorded">
      <summary>{head}</summary>
      <p className="muted">以后在这个事项里起草、修改都会照着做。不对的改掉，不要的去掉。</p>
      <ul>
        {r.instructions.map((x) => (
          <li key={x.id}>
            {edit?.id === x.id ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(() => casework.setInstruction(matterId, { id: x.id, text: edit.text }));
                }}
              >
                <input aria-label="本案指示" autoFocus maxLength={1000} value={edit.text} onChange={(e) => setEdit({ id: x.id, text: e.target.value })} />
                <button type="submit" className="btn-primary btn-sm" disabled={busy || !edit.text.trim()}>保存</button>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setEdit(null)}>取消</button>
              </form>
            ) : (
              <>
                <span className="run-recorded-kind">你的要求</span>
                <span>{x.text}</span>
                {canWrite && <button type="button" className="btn-link" onClick={() => setEdit({ id: x.id, text: x.text })}>改</button>}
                {canWrite && <button type="button" className="btn-link" disabled={busy} onClick={() => void act(() => casework.setInstruction(matterId, { id: x.id, active: false }))}>不记这条</button>}
              </>
            )}
          </li>
        ))}
        {r.authorities.map((x) => (
          <li key={x.id}>
            <span className="run-recorded-kind">采用的依据</span>
            <span title={x.quote ?? undefined}>{x.name}</span>
            {canWrite && <button type="button" className="btn-link" disabled={busy} onClick={() => void act(() => casework.setAuthority(matterId, { id: x.id, active: false }))}>不记这条</button>}
          </li>
        ))}
        {r.reasons.map((x) => (
          <li key={x.id}>
            <span className="run-recorded-kind">回应理由</span>
            <span>第 {x.no} 项“{x.text}”：{x.reason}</span>
            <button type="button" className="btn-link" onClick={() => nav(`/matter/${matterId}/issues/${x.id}`)}>去争点页</button>
          </li>
        ))}
        {r.facts > 0 && (
          <li>
            <span className="run-recorded-kind">事实</span>
            <span>{r.facts} 条进了事实时间线</span>
          </li>
        )}
      </ul>
      {err && <p role="alert" className="activate-error">{err}</p>}
    </details>
  );
}

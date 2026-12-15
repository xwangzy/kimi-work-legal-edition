/** 事项成员页里的隔离说明（V55 04 §6.5）：谁在名单里、谁还没移出；撤销由负责人提出、风控确认。没有隔离时什么也不显示。 */
import { useEffect, useState } from "react";
import { confirmations, matterIsolation, type Confirmation, type IsolationView } from "../api-trust.ts";
import { notifyDataChanged } from "../lib/events.ts";
import { isolationLines, latestOf } from "../lib/trust.ts";

export function MatterIsolation({ matterId }: { matterId: string }) {
  const [v, setV] = useState<IsolationView | null>(null);
  const [latest, setLatest] = useState<Confirmation | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const load = async () => {
    const r = await matterIsolation(matterId);
    setV(r.isolation);
    if (r.isolation) setLatest(latestOf((await confirmations.list().catch(() => ({ items: [] }))).items, matterId, "release_isolation"));
  };
  useEffect(() => {
    void load().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matterId]);
  if (!v) return null;
  const t = isolationLines(v, latest);
  const ask = async () => {
    setBusy(true);
    setErr("");
    try {
      await confirmations.request(matterId, "release_isolation", "other");
      setAsking(false);
      await load();
      notifyDataChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="mm-notice" role="note">
        <span>
          {t.main}
          {t.outside && <strong> {t.outside}</strong>}
          {t.release && <> {t.release}</>}
        </span>
        {t.ask && !asking && (
          <button type="button" className="btn-link" onClick={() => setAsking(true)}>
            申请撤销隔离
          </button>
        )}
      </div>
      {asking && (
        <div className="mm-confirm" role="alertdialog" aria-label="申请撤销隔离">
          <p>撤销要本所风控确认。确认后，名单外的同事可以再被加进来，由这个事项整理的要点和方法也可以提交到团队或本所。</p>
          <span className="mm-confirm-acts">
            <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void ask()}>
              {busy ? "正在提交…" : "请风控确认"}
            </button>
            <button type="button" className="btn-ghost btn-sm" autoFocus onClick={() => setAsking(false)}>
              取消
            </button>
          </span>
        </div>
      )}
      {err && (
        <p className="activate-error" role="alert">
          {err}
        </p>
      )}
    </>
  );
}

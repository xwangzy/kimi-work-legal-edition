/**
 * 首页里要本人点一下的安全事项（V55 G0⑤⑥⑧）：名下新登记的电脑（不点不消失）、等风控本人确认的；
 * 恢复份额没处理、本所有要紧通知没看，各只占安静的一行。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { confirmations, escrow, governance, trustDevices, type Confirmation, type OwnDevice } from "../api-trust.ts";
import { onDataChanged } from "../lib/events.ts";
import { dayTime } from "../lib/labels.ts";
import { ACTION_WORD, EMPTY_TRUST, escrowHomeLine, matterCall, trustMust, trustQuiet, type TrustHome } from "../lib/trust.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { goEscrow, goGovernance } from "./EscrowPanel.tsx";
import { ConfirmationDialog } from "./SecondPerson.tsx";

/** 各项各自读、各自失败：一项读不到不影响别的，也不在首页报错。个人空间里这些接口回空。 */
export function useTrustHome(): { t: TrustHome; must: number; reload: () => void } {
  const [t, setT] = useState<TrustHome>(EMPTY_TRUST);
  const reload = useCallback(() => {
    const put = (p: Partial<TrustHome>) => setT((x) => ({ ...x, ...p }));
    void trustDevices.ownPending().then((r) => put({ devices: r.items })).catch(() => undefined);
    void escrow.status().then((s) => put({ escrow: escrowHomeLine(s) })).catch(() => undefined);
    void governance
      .overview()
      .then((g) => {
        if (!g.available || !g.team) return put({ decide: [], notices: [] });
        void governance.notices().then((n) => put({ notices: n.notices })).catch(() => undefined);
        if (!g.me_risk) return put({ decide: [] });
        void confirmations.list().then((c) => put({ decide: c.items.filter((x) => x.can_decide) })).catch(() => undefined);
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    reload();
    const off = onDataChanged(reload);
    const t = setInterval(() => document.visibilityState === "visible" && reload(), 60_000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [reload]);
  return { t, must: trustMust(t), reload };
}

export function TrustInbox({ t, reload }: { t: TrustHome; reload: () => void }) {
  const [asking, setAsking] = useState<Confirmation | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // 行消失后焦点落到结果句上，读屏与键盘不丢位置
  const doneRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);
  if (trustMust(t) === 0 && !done) return null;
  return (
    <section className="hi trust-inbox" aria-label="要你确认的">
      <div className="hi-head">
        <h2 className="hi-h">{trustMust(t) > 0 ? `要你确认的（${trustMust(t)}）` : "已处理"}</h2>
      </div>
      {t.devices.map((d) => (
        <OwnDeviceRow key={d.device_id} d={d} onDone={(text) => (setDone(text), reload())} />
      ))}
      {t.decide.map((c) => (
        <div key={c.id} className="trust-row">
          <div className="trust-row-t">
            {c.requested_by_name}请你确认{ACTION_WORD[c.action]}团队事项〈{matterCall(c)}〉
            <span className="muted trust-small"> {dayTime(c.requested_at)}</span>
          </div>
          <button type="button" className="btn-ghost btn-sm" onClick={() => setAsking(c)}>
            去核对
          </button>
        </div>
      ))}
      {done && (
        <p className="trust-done" role="status" tabIndex={-1} ref={doneRef}>
          {done}
          <button type="button" className="btn-link" onClick={() => setDone(null)}>
            知道了
          </button>
        </p>
      )}
      {asking && (
        <ConfirmationDialog
          c={asking}
          onClose={() => setAsking(null)}
          onDone={(text) => {
            setAsking(null);
            setDone(text);
            reload();
          }}
        />
      )}
    </section>
  );
}

/** 名下新登记的电脑：两个按钮，点了才消失；没送到中软就如实写。 */
function OwnDeviceRow({ d, onDone }: { d: OwnDevice; onDone: (text: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const answer = async (a: "mine" | "not_mine") => {
    setBusy(true);
    setErr("");
    try {
      onDone((await trustDevices.ownAnswer(d.device_id, a)).text);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="trust-row">
      <div className="trust-row-t">
        {d.text}
        <span className="muted trust-small">
          {" "}
          {dayTime(d.seen_at)}
          {d.receives_team_matters ? "，能收到团队事项" : ""}
        </span>
        {err && (
          <div className="activate-error" role="alert">
            {err}
          </div>
        )}
      </div>
      <span className="trust-row-a">
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void answer("mine")}>
          是我的
        </button>
        <ConfirmButton label="这不是我的电脑" className="btn-ghost btn-sm btn-danger" disabled={busy} question="那台电脑会立即被移除、收不到新内容，并通知本所合伙人。移除后不能撤回，真是你的电脑要重新登录申请。" confirmLabel="不是我的，移除它" onConfirm={() => answer("not_mine")} />
      </span>
    </div>
  );
}

/** 安静的提示行：放在输入框上方，不占标题。 */
export function TrustQuiet({ t }: { t: TrustHome }) {
  const rows = trustQuiet(t);
  if (rows.length === 0) return null;
  return (
    <div className="trust-quiet">
      {rows.map((r) => (
        <p key={r.key} className={r.urgent ? "is-urgent" : undefined}>
          {r.text}
          <button type="button" className="btn-link" onClick={r.go === "escrow" ? goEscrow : goGovernance}>
            {r.go === "escrow" ? "去处理" : "去看"}
          </button>
        </p>
      ))}
    </div>
  );
}

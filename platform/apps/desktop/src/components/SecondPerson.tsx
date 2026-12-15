/** 团队事项删除、解除保全的风控确认（V55 G0⑥）：事项页里请求与查看进度；风控本人核对后确认。规则与放行都在内核。 */
import { useEffect, useState } from "react";
import { confirmations, type Confirmation, type GateAction, type SecondPerson } from "../api-trust.ts";
import { notifyDataChanged } from "../lib/events.ts";
import { dayTime } from "../lib/labels.ts";
import { ACTION_WORD, gateView, latestOf, matterCall, REASON_WORD } from "../lib/trust.ts";
import { Modal } from "./Modal.tsx";

/** 能不能动手由父组件用 gateView(sp, action, null).go 判断；这里只管说明、请求与撤回。 */
export function SecondPersonGate({ matterId, action, sp, owner, reason, ready = true, onChanged }: { matterId: string; action: GateAction; sp: SecondPerson | undefined; owner: boolean; reason: "early" | "due" | "other"; /** 能不能现在就请（提前删除要先写明） */ ready?: boolean; onChanged: () => void | Promise<void> }) {
  const [latest, setLatest] = useState<Confirmation | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [reminded, setReminded] = useState(false);
  const needed = !!sp?.needed;
  const ok = !!sp?.needed && sp[action].ok;
  const load = () =>
    confirmations
      .list()
      .then((r) => {
        const c = latestOf(r.items, matterId, action);
        setLatest(c);
        setErr(r.supported ? "" : "中软服务还不支持风控确认，请等升级后再试。");
        return c;
      })
      .catch(() => {
        setErr("现在连不上中软服务，看不到申请到哪一步了。");
        return null;
      });
  // 等确认时每 20 秒看一次；有了结果就让上面重读
  useEffect(() => {
    if (!needed || ok) return;
    let was: string | null = null;
    const tick = async () => {
      const c = await load();
      const st = c?.status ?? null;
      if (was !== null && was !== st) void onChanged();
      else if (st === "confirmed") void onChanged();
      was = st;
    };
    void tick();
    const t = setInterval(() => void tick(), 20_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matterId, action, needed, ok]);
  if (!needed) return null;
  const v = gateView(sp, action, latest);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr("");
    try {
      await fn();
      await load();
      notifyDataChanged();
      await onChanged();
    } catch (e) {
      // 还没有风控时点的是“提醒”：云端已通知合伙人与管理员，这不是出错
      if (v.kind === "no_risk" && (e as { detail?: { reason?: unknown } })?.detail?.reason === "risk_role_missing") setReminded(true);
      else setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`sp sp-${v.kind}`} role="group" aria-label="风控确认">
      <div className="sp-k">风控确认</div>
      <div className="sp-v">
        <p className="sp-text" role="status">
          {v.kind === "ok" && <span className="pill pill-green">已确认</span>}
          {v.kind === "pending" && <span className="pill">等待中</span>}
          {v.kind === "rejected" && <span className="pill pill-orange">没有同意</span>}
          {v.text}
        </p>
        {v.kind === "no_risk" && reminded && <p className="sp-text" role="status">已提醒合伙人与管理员（同一事项一天提醒一次）。</p>}
        {owner && v.ask && !(v.kind === "no_risk" && reminded) && (
          <button type="button" className="btn-ghost btn-sm" disabled={busy || (!ready && v.kind !== "no_risk")} title={ready || v.kind === "no_risk" ? undefined : "请先勾选“仍要提前删除”并写明原因"} onClick={() => void act(() => confirmations.request(matterId, action, reason))}>
            {v.kind === "no_risk" ? "提醒合伙人任命" : v.kind === "rejected" || v.kind === "expired" ? "重新请风控确认" : "请风控确认"}
          </button>
        )}
        {v.kind === "pending" && latest?.can_withdraw && (
          <button type="button" className="btn-link" disabled={busy} onClick={() => void act(() => confirmations.decide(latest.id, "withdraw"))}>
            撤回申请
          </button>
        )}
        {err && (
          <p className="activate-error" role="alert">
            {err}
          </p>
        )}
      </div>
    </div>
  );
}

/** 风控本人：核对一份申请。 */
export function ConfirmationDialog({ c, onClose, onDone }: { c: Confirmation; onClose: () => void; onDone: (text: string) => void }) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const w = ACTION_WORD[c.action];
  const decide = async (d: "confirm" | "reject") => {
    setBusy(true);
    setErr("");
    try {
      const r = await confirmations.decide(c.id, d, checked);
      onDone(d === "confirm" ? `已确认${w}〈${matterCall(c)}〉，${dayTime(r.confirmation.expires_at)} 前有效` : `没有同意${w}〈${matterCall(c)}〉，已告诉${c.requested_by_name}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal title={`确认${w}团队事项`} onClose={onClose}>
      <dl className="trust-dl">
        <dt>事项</dt>
        <dd>
          {c.title ?? "你不在这个事项里，看不到名称"}
          <div className="muted trust-small">
            编号 <span className="mono">{c.matter_id}</span>
          </div>
        </dd>
        <dt>发起人</dt>
        <dd>
          {c.requested_by_name}，{dayTime(c.requested_at)}
        </dd>
        <dt>负责人</dt>
        <dd>{c.owners.map((o) => o.name).join("、") || "—"}</dd>
        <dt>为什么</dt>
        <dd>{c.action === "delete" ? REASON_WORD[c.reason] : "发起人没有写明，请向他核实"}</dd>
      </dl>
      <p className="trust-line">{c.action === "release_isolation" ? "确认后立即撤销：名单外的同事可以再被加进这个事项，由它整理的要点和方法也可以提交到团队或本所。" : c.action === "delete" ? "确认后 14 天内，负责人可以删除这个事项的全部数据。删除后不能恢复。" : "确认后 14 天内，负责人可以解除保全。解除后这个事项的数据可以被删除。"}</p>
      {!c.title && <p className="trust-line">请打电话向{c.requested_by_name}问清是哪个事项，并请他念出编号核对（他在事项页“更多”里能复制）。</p>}
      <label className="cw-check trust-check">
        <input type="checkbox" checked={checked} disabled={busy} onChange={(e) => setChecked(e.target.checked)} />
        我已核对是哪个事项、为什么这样做
      </label>
      {err && (
        <p className="activate-error" role="alert">
          {err}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => void decide("reject")}>
          不同意
        </button>
        <button type="button" className={c.action === "delete" ? "btn-danger-solid" : "btn-primary"} disabled={busy || !checked} onClick={() => void decide("confirm")}>
          确认{w}
        </button>
      </div>
    </Modal>
  );
}

/** 事项页“更多 → 复制事项编号”：风控与恢复份额工具都只认编号。 */
export function CopyMatterId({ id }: { id: string }) {
  const [label, setLabel] = useState("复制事项编号");
  return (
    <button type="button" role="menuitem" className="menu-item" onClick={() => void navigator.clipboard?.writeText(id).then(() => setLabel("已复制"), () => setLabel("没有复制成"))}>
      <span className="menu-label" aria-live="polite">
        {label}
      </span>
    </button>
  );
}

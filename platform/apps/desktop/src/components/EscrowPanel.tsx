/**
 * 设置 → 团队 → 恢复份额（V55 G0⑤）。开通电脑上的管理员：现状、为什么、怎么做、打开工具；其他人只看到在哪台电脑上做的与识别码（托管公钥的指纹）。
 * 份额内容不经过主界面：这里只拿一次性连接码，真正的分发在独立的工具窗口里（electron/escrow-window.cjs）。
 */
import { useEffect, useState } from "react";
import { nav } from "../App.tsx";
import { escrow, type EscrowCode, type EscrowStatus } from "../api-trust.ts";
import { notifyDataChanged } from "../lib/events.ts";
import { dayTime } from "../lib/labels.ts";
import { codeLeft, escrowView } from "../lib/trust.ts";

/** 去“设置 → 团队 → 恢复份额”，并滚到位。 */
export function goEscrow(): void {
  goSection("sec-escrow");
}
export function goGovernance(): void {
  goSection("sec-gov");
}
function goSection(id: string): void {
  nav("/connections/team");
  // 团队页各块陆续取数，高度会变：等它出现再滚，最多等 3 秒
  let n = 0;
  const t = window.setInterval(() => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ block: "start" });
      el.focus({ preventScroll: true });
    }
    if (++n >= 12) window.clearInterval(t);
  }, 250);
  const stop = () => window.clearInterval(t);
  for (const e of ["wheel", "keydown", "pointerdown"]) window.addEventListener(e, stop, { once: true });
}

/** 建团队事项、批准成员因恢复份额被拒时，接在原因后面的入口。 */
export function EscrowGo({ onGo }: { onGo?: () => void }) {
  return (
    <button
      type="button"
      className="btn-link trust-go"
      onClick={() => {
        onGo?.();
        goEscrow();
      }}
    >
      去处理恢复份额
    </button>
  );
}

export function EscrowPanel({ admin }: { admin: boolean }) {
  const [s, setS] = useState<EscrowStatus | null>(null);
  const [err, setErr] = useState("");
  const [code, setCode] = useState<(EscrowCode & { window: boolean; connected: boolean }) | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState("");
  const load = () =>
    escrow
      .status()
      .then((r) => {
        setErr("");
        setS((old) => {
          if (old && old.needs !== r.needs) notifyDataChanged();
          return r;
        });
        // 工具做完、被关掉或到时：连接码跟着作废
        if (r.tool_open === false) setCode(null);
      })
      .catch((e) => setErr((e as Error).message));
  useEffect(() => {
    void load();
  }, []);
  // 工具开着时跟着刷新（做完一步，这里的状态就变）；连接码每秒走表
  const open = !!code || !!s?.tool_open;
  useEffect(() => {
    if (!open) return;
    const a = setInterval(() => setNow(Date.now()), 1000);
    const b = setInterval(() => void load(), 4000);
    return () => {
      clearInterval(a);
      clearInterval(b);
    };
  }, [open]);

  const start = async () => {
    setBusy(true);
    setErr("");
    try {
      const r = await escrow.open();
      setNow(Date.now());
      setCode(r);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    await escrow.close().catch(() => undefined);
    setCode(null);
    await load();
  };
  const copy = (text: string, what: string) => void navigator.clipboard?.writeText(text).then(() => setCopied(`已复制${what}`), () => setCopied("没有复制成，请手动选中"));

  const manage = !!s && s.holds_root && s.needs !== undefined && admin;
  const v = manage ? escrowView(s) : null;
  const left = code ? codeLeft(code.expires_at, now) : null;
  return (
    <section className="panel device-section trust-sec" aria-labelledby="sec-escrow">
      <h2 className="section-h h-section" id="sec-escrow" tabIndex={-1}>
        恢复份额{v && <span className={`pill ${v.tone === "ok" ? "pill-green" : "pill-orange"}`}>{v.state}</span>}
      </h2>
      <p className="trust-lead">负责人都打不开某个团队事项时，凑齐 {s?.threshold ?? 3} 位保管人的份额可以把它恢复。份额由本所自己保管，中软没有。</p>
      <p className="trust-line">选保管人之前请留意：{s?.threshold ?? 3} 份合起来也能打开设了隔离的事项，和某个案件有利益冲突、被隔离的人不要凑进同一组保管；保管人离开本所后，他手里的那份仍然有效，要回到这里重新分发。</p>
      {!s ? (
        <p className="muted">{err || "正在读取…"}</p>
      ) : !manage ? (
        <p className="trust-line">
          {s.holds_root ? "分发由本所管理员在这台电脑上做。" : "分发只能在开通本所时用的那台电脑上做，交给了谁也只记在那台电脑上；要确认，请问本所管理员。"}
        </p>
      ) : (
        <>
          {v!.why && <p className="trust-line">{v!.why}</p>}
          {v!.how && <p className="trust-line">{v!.how}</p>}
          {s.distribution && !s.distribution.deleted_at && <p className="trust-line">上次做到一半：已写出 {s.distribution.shares.length} 份{s.distribution.verified_at ? "、核对过" : ""}。打开工具可以接着做。</p>}
          {s.needs === null && <Holders s={s} />}
          {code && left ? (
            <div className="trust-code" role="group" aria-label="恢复份额工具">
              {code.connected ? (
                <p className="trust-line">工具窗口已打开并连上，请在那个窗口里接着做。</p>
              ) : (
                <>
                  <p className="trust-line">{code.window ? "工具窗口已打开。窗口里要连接码时，输入：" : "在这台电脑上打开恢复份额工具，输入这个连接码："}</p>
                  <div className="trust-code-v mono">{code.code}</div>
                </>
              )}
              <p className="muted trust-small">还剩 {left}，到时自动关闭。{code.connected ? "" : "连接码只能用一次。"}</p>
              <button type="button" className="btn-ghost btn-sm" onClick={() => void stop()}>
                关闭工具
              </button>
            </div>
          ) : (
            <div className="trust-acts">
              <button type="button" className={s.needs ? "btn-primary" : "btn-ghost"} disabled={busy} onClick={() => void start()}>
                {busy ? "正在打开…" : s.tool_open ? "重新打开恢复份额工具" : "打开恢复份额工具"}
              </button>
              {s.needs === null && <span className="muted trust-small">保管人换了、要用份额恢复一个事项时再打开。</span>}
              {s.tool_open && (
                <button type="button" className="btn-link" onClick={() => void stop()}>
                  关闭正开着的工具
                </button>
              )}
            </div>
          )}
          {err && (
            <p className="activate-error" role="alert">
              {err}
            </p>
          )}
          {(s.uses?.length ?? 0) > 0 && <p className="trust-line">用恢复份额打开过 {s.uses!.length} 次事项，最近一次 {dayTime(s.uses!.map((u) => u.at).sort().at(-1))}。每一次都有记录，并通知本所风控与合伙人。</p>}
        </>
      )}
      {s?.fingerprint && (
        <details className="quiet-details">
          <summary>恢复份额识别码（核对或接回时用）</summary>
          <div className="mono trust-fp">{s.fingerprint}</div>
          {s.public_key_pem && (
            <button type="button" className="btn-link" onClick={() => copy(s.public_key_pem!, "")}>
              复制接回用的公开码
            </button>
          )}
          {copied && <span className="muted" role="status"> {copied}</span>}
        </details>
      )}
    </section>
  );
}

function Holders({ s }: { s: EscrowStatus }) {
  const rows = s.receipt?.holders ?? [];
  if (rows.length === 0) return null;
  return (
    <>
      <table className="members-table trust-table">
        <thead>
          <tr>
            <th>第几份</th>
            <th>保管人</th>
            <th>签收</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.share_no}>
              <td className="members-nowrap">第 {h.share_no} 份</td>
              <td>{h.holder}</td>
              <td className="members-nowrap">{h.acknowledged_at ? dayTime(h.acknowledged_at) : "没有签收"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details className="quiet-details">
        <summary>这台电脑上的份额删了没有</summary>
        <ul className="trust-receipt">
          {s.receipt!.lines.map((l) => (
            <li key={l.key}>
              <b>{l.status}</b>　{l.where}
              <div className="muted">{l.note}</div>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

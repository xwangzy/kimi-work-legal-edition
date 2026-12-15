/** 设置 → 团队 → 本所治理（V55 G0⑦、G1a、G1c）：风控是谁、待处理的离职与换密钥、本所通知、审计导出。任命与开关在网页控制台。 */
import { useEffect, useState } from "react";
import { confirmations, governance, trustDevices, type Confirmation, type GovernanceNotice, type GovernanceOverview, type UnlistedDevice } from "../api-trust.ts";
import { notifyDataChanged, onDataChanged } from "../lib/events.ts";
import { dayTime } from "../lib/labels.ts";
import { ACTION_WORD, auditRange, daysText, governanceFresh, matterCall, rekeyText, shortMatter, unreadOf } from "../lib/trust.ts";
import { ConfirmationDialog } from "./SecondPerson.tsx";
import { Select } from "./Select.tsx";
import { SettingRow } from "./SettingRow.tsx";

const SHOWN = 5;

/** canExport：管理员、合伙人（风控由 overview.me_risk 认）。 */
export function GovernancePanel({ canExport }: { canExport: boolean }) {
  const [g, setG] = useState<GovernanceOverview | null>(null);
  const [err, setErr] = useState("");
  const [unlisted, setUnlisted] = useState<{ key: string; text: string }[]>([]);
  const [decide, setDecide] = useState<Confirmation[]>([]);
  const [asking, setAsking] = useState<Confirmation | null>(null);
  const [done, setDone] = useState("");
  const load = () => {
    void governance
      .overview()
      .then((r) => {
        setG(r);
        setErr("");
        if (r.me_risk) void confirmations.list().then((c) => setDecide(c.items.filter((x) => x.can_decide))).catch(() => undefined);
        else setDecide([]);
      })
      .catch((e) => setErr((e as Error).message));
    void trustDevices.unlisted().then((r) => setUnlisted([...r.conflicts, ...r.items.map((x) => ({ key: x.device_id, text: x.text }))])).catch(() => undefined);
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    const off = onDataChanged(load);
    return () => {
      clearInterval(t);
      off();
    };
  }, []);
  const fresh = g ? governanceFresh(g) : null;
  const todo = (g?.offboard_pending?.length ?? 0) + (g?.rekey_pending?.length ?? 0) + unlisted.length;
  return (
    <section className="panel device-section trust-sec" aria-labelledby="sec-gov">
      <h2 className="section-h h-section" id="sec-gov" tabIndex={-1}>
        本所治理
      </h2>
      {!g ? (
        <p className="muted">{err || "正在读取…"}</p>
      ) : (
        <>
          {fresh!.text && <p className="trust-line trust-warn">{fresh!.text}</p>}
          {g.available && (
            <>
              {decide.length > 0 && (
                <SettingRow label="待我确认的">
                  {decide.map((c) => (
                    <div key={c.id} className="trust-row">
                      <div className="trust-row-t">
                        {c.requested_by_name}请你确认{ACTION_WORD[c.action]}〈{matterCall(c)}〉<span className="muted trust-small"> {dayTime(c.requested_at)}</span>
                      </div>
                      <button type="button" className="btn-ghost btn-sm" onClick={() => setAsking(c)}>
                        去核对
                      </button>
                    </div>
                  ))}
                </SettingRow>
              )}
              {done && (
                <p className="trust-done" role="status">
                  {done}
                </p>
              )}
              <SettingRow label="风控" hint="删除团队事项、解除保全都要风控确认。任命在网页控制台里做：一位提名，另一位确认。">
                {g.risk!.length === 0 ? (
                  <p className="trust-line trust-warn">还没有任命。任命之前，团队事项删不了，保全也解除不了。</p>
                ) : (
                  <ul className="trust-list">
                    {g.risk!.map((r) => (
                      <li key={r.user_id}>
                        {r.name}
                        {r.me ? "（你）" : ""}
                        <span className="muted trust-small">
                          {" "}
                          {r.appointed_by_name}提名、{r.confirmed_by_name}确认，{dayTime(r.at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </SettingRow>
              <SettingRow label="保留期" hint="团队事项结案后至少保留这么久；负责人只能选更长的。">
                {g.retention_default_days ? daysText(g.retention_default_days) : "本所没有规定，结案时由负责人选（缺省 10 年）。"}
              </SettingRow>
              <SettingRow label="待处理">
                {todo === 0 ? (
                  <p className="trust-line muted">没有。离开的同事都已移出，该换的密钥都已更换。</p>
                ) : (
                  <ul className="trust-list">
                    {unlisted.map((u) => (
                      <li key={u.key} className="trust-warn">
                        {u.text}
                      </li>
                    ))}
                    {g.offboard_pending!.map((x) => (
                      <li key={`${x.matter_id}:${x.user_id}`}>
                        <b>〈{x.title ?? `编号 ${shortMatter(x.matter_id)}`}〉</b>
                        {x.name}已离开，还没有移出：{x.text}
                      </li>
                    ))}
                    {g.rekey_pending!.map((x) => (
                      <li key={x.matter_id}>
                        <b>〈{x.title ?? `编号 ${shortMatter(x.matter_id)}`}〉</b>
                        {rekeyText(x)}
                      </li>
                    ))}
                  </ul>
                )}
                {g.pending_reports > 0 && <p className="trust-line muted">有 {g.pending_reports} 条记录还没有送到中软，联网后自动补送。</p>}
              </SettingRow>
              <Notices />
              {(canExport || g.me_risk) && <AuditExport />}
            </>
          )}
        </>
      )}
      {asking && (
        <ConfirmationDialog
          c={asking}
          onClose={() => setAsking(null)}
          onDone={(text) => {
            setAsking(null);
            setDone(text);
            notifyDataChanged();
            load();
          }}
        />
      )}
    </section>
  );
}

function Notices() {
  const [list, setList] = useState<GovernanceNotice[] | null>(null);
  const [all, setAll] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () =>
    void governance
      .notices()
      .then((r) => {
        setList(r.supported ? r.notices : []);
        setNote(r.supported ? "" : "中软服务还不支持本所通知，升级后会显示在这里。");
      })
      .catch(() => setNote("现在连不上中软服务，通知暂时读不出来。"));
  useEffect(load, []);
  const read = (n: GovernanceNotice) =>
    governance.read(n.id).then(
      () => {
        setList((l) => l?.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)) ?? null);
        notifyDataChanged();
      },
      (e) => setNote((e as Error).message),
    );
  // 全部列出来之后才给“都看过了”：没露面的不替人标
  const readAll = async () => {
    setBusy(true);
    for (const n of (list ?? []).filter(unreadOf)) await read(n);
    setBusy(false);
  };
  const rows = list ?? [];
  const unread = rows.filter(unreadOf).length;
  return (
    <SettingRow label="通知" hint="换电脑、成员变动、风控任命、动用恢复份额，都会发给你该知道的那部分。" badge={unread > 0 ? <span className="pill pill-orange">{unread} 条没看</span> : undefined}>
      {note ? <p className="trust-line muted">{note}</p> : !list ? <p className="muted">正在读取…</p> : rows.length === 0 ? <p className="trust-line muted">没有通知。</p> : null}
      <ul className="trust-notices">
        {(all ? rows : rows.slice(0, SHOWN)).map((n) => (
          <li key={n.id} className={`is-${n.level}${unreadOf(n) ? " unread" : ""}`}>
            <div className="trust-n-h">
              <span className="trust-n-t">{n.title}</span>
              <span className="muted trust-small">{dayTime(n.at)}</span>
              {unreadOf(n) && (
                <button type="button" className="btn-link" onClick={() => void read(n)}>
                  看过了
                </button>
              )}
            </div>
            <p>
              {n.matter_title ? `〈${n.matter_title}〉` : ""}
              {n.text}
            </p>
          </li>
        ))}
      </ul>
      {rows.length > SHOWN && (
        <button type="button" className="btn-link" aria-expanded={all} onClick={() => setAll((x) => !x)}>
          {all ? "收起" : `还有 ${rows.length - SHOWN} 条`}
        </button>
      )}
      {unread > 1 && (all || rows.length <= SHOWN) && (
        <button type="button" className="btn-link trust-all" disabled={busy} onClick={() => void readAll()}>
          都看过了
        </button>
      )}
    </SettingRow>
  );
}

function AuditExport() {
  const [r, setR] = useState(() => auditRange(Date.now()));
  const [format, setFormat] = useState<"csv" | "json">("csv");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const bad = !!r.from && !!r.to && r.from > r.to;
  const go = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const x = await governance.exportAudit({ ...(r.from ? { from: r.from } : {}), ...(r.to ? { to: r.to } : {}), format });
      if (x) setMsg({ ok: true, text: `已导出《${x.filename}》：这台电脑上的 ${x.counts.local} 条、中软服务的 ${x.counts.cloud} 条。` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingRow label="审计记录" hint="谁在什么时候做了什么，不含事项名称与内容。只含这台电脑上的和中软服务的；同事电脑上的要在他们那里各自导出。">
      <div className="trust-export">
        <label>
          从 <input type="date" aria-label="起始日期" value={r.from} max={r.to || undefined} onChange={(e) => setR({ ...r, from: e.target.value })} />
        </label>
        <label>
          到 <input type="date" aria-label="结束日期" value={r.to} min={r.from || undefined} onChange={(e) => setR({ ...r, to: e.target.value })} />
        </label>
        <Select
          aria-label="文件格式"
          value={format}
          onChange={(v) => setFormat(v as "csv" | "json")}
          options={[
            { value: "csv", label: "表格（CSV）" },
            { value: "json", label: "原始记录（可核对有没有被改过）" },
          ]}
        />
        <button type="button" className="btn-ghost" disabled={busy || bad} onClick={() => void go()}>
          {busy ? "正在导出…" : "导出…"}
        </button>
      </div>
      {bad && <p className="activate-error">起始日期不能晚于结束日期</p>}
      {msg && (
        <p className={msg.ok ? "trust-line" : "activate-error"} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      )}
    </SettingRow>
  );
}

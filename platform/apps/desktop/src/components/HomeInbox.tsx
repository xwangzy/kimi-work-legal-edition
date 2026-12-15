/** 首页“等我处理的”与“正在跑”（V55 06 §3）。 */
import { useState } from "react";
import { nav } from "../App.tsx";
import type { HomeInbox as Inbox } from "../api-home.ts";
import { inboxCount, inboxGroups, type InboxGroup } from "../lib/home-inbox.ts";

const SHOWN = 3;

export function HomeInboxPanel({ inbox }: { inbox: Inbox }) {
  const [todayOnly, setTodayOnly] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const groups = inboxGroups(inbox, { todayOnly });
  return (
    <section className="hi" aria-label="等我处理的">
      <div className="hi-head">
        <h2 className="hi-h">等我处理的（{inboxCount(inbox)}）</h2>
        <span className="hi-filter" role="group" aria-label="筛选">
          <button type="button" className={`chip${todayOnly ? "" : " active"}`} aria-pressed={!todayOnly} onClick={() => setTodayOnly(false)}>
            全部
          </button>
          <button type="button" className={`chip${todayOnly ? " active" : ""}`} aria-pressed={todayOnly} onClick={() => setTodayOnly(true)}>
            只看今天到期
          </button>
        </span>
      </div>
      {groups.length === 0 && <p className="hi-empty">今天没有到期的事。</p>}
      {groups.map((g) => (
        <Group key={g.id} g={g} open={!!open[g.id]} onToggle={() => setOpen((o) => ({ ...o, [g.id]: !o[g.id] }))} />
      ))}
    </section>
  );
}

function Group({ g, open, onToggle }: { g: InboxGroup; open: boolean; onToggle: () => void }) {
  const rows = open ? g.rows : g.rows.slice(0, SHOWN);
  return (
    <div className="hi-group">
      <div className="hi-gh">
        {g.title}（{g.rows.length}）
      </div>
      {rows.map((r) => (
        <button key={r.key} type="button" className={`hi-row${r.dim ? " dim" : ""}${r.overdue ? " over" : ""}`} onClick={() => nav(r.to)}>
          {r.due && <span className="hi-due">{r.due.slice(5)}</span>}
          <span className="hi-matter" title={r.matter}>
            〈{r.matter}〉
          </span>
          <span className="hi-text">{r.text}</span>
          {r.sub && <span className="hi-sub">{r.sub}</span>}
        </button>
      ))}
      {g.rows.length > SHOWN && (
        <button type="button" className="btn-link hi-more" aria-expanded={open} onClick={onToggle}>
          {open ? "收起" : `还有 ${g.rows.length - SHOWN} 条`}
        </button>
      )}
    </div>
  );
}

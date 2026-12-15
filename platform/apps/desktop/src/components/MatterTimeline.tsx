/** 事项的“记录”（V55 恢复第 3 项）：说过的话、做过的任务、按意见改的文书，按时间合在一起；点得回去，能接着说。 */
import { useCallback, useEffect, useState } from "react";
import { onKernelEvent } from "../api.ts";
import { matterAsk, type Thread, type Turn } from "../api-matter-ask.ts";
import { byDay, fileHref, LIVE, turnHref, turnState } from "../lib/matter-ask.ts";
import { onDataChanged } from "../lib/events.ts";
import { fmtTime, RUN_STATUS_LABELS } from "../lib/labels.ts";
import { ListSkeleton, LoadError } from "./Loading.tsx";

const clock = (iso: string): string => fmtTime(iso).split(" ").at(-1)!;

export function MatterTimeline({ matterId, canAsk, onFollow }: { matterId: string; canAsk: boolean; onFollow: (t: Thread) => void }) {
  const [data, setData] = useState<{ threads: Thread[]; more: boolean } | null>(null);
  const [err, setErr] = useState("");
  const [limit, setLimit] = useState(40);
  const load = useCallback(() => {
    matterAsk
      .timeline(matterId, limit)
      .then((r) => {
        setData(r);
        setErr("");
      })
      .catch((e) => setErr((e as Error).message));
  }, [matterId, limit]);
  useEffect(() => {
    load();
    const a = onDataChanged(load);
    const b = onKernelEvent((m) => {
      if (m?.type === "run.settled") load();
    });
    return () => {
      a();
      b();
    };
  }, [load]);
  // 有在进行的：隔几秒再看一眼，状态不停在“执行中”
  const live = !!data?.threads.some((t) => t.turns.some((x) => LIVE.has(x.status)));
  useEffect(() => {
    if (!live) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [live, load]);
  if (err && !data) return <LoadError what="记录" message={err} onRetry={load} />;
  if (!data) return <ListSkeleton rows={4} label="正在载入记录" />;
  if (data.threads.length === 0) return <p className="muted tl-empty">还没有记录。在下面说一句话，问过的、做过的都会列在这里。</p>;
  return (
    <div className="tl">
      {byDay(data.threads, new Date()).map((g) => (
        <section key={g.day}>
          <h3 className="tl-day">{g.day}</h3>
          {g.threads.map((t) => (
            <ThreadRow key={t.id} t={t} matterId={matterId} onFollow={canAsk && t.follow ? () => onFollow(t) : null} />
          ))}
        </section>
      ))}
      {data.more && limit < 300 && (
        <button type="button" className="btn-link tl-more" onClick={() => setLimit((v) => v + 60)}>
          更早的记录
        </button>
      )}
      {data.more && limit >= 300 && <p className="muted tl-empty">更早的没有列出。</p>}
    </div>
  );
}

/** 同一件事说了几轮的，先看最近三轮，其余展开。 */
function ThreadRow({ t, matterId, onFollow }: { t: Thread; matterId: string; onFollow: (() => void) | null }) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, t.turns.length - 3);
  return (
    <article className="tl-item">
      {hidden > 0 && (
        <button type="button" className="btn-link tl-fold" onClick={() => setAll(true)}>
          〈{t.title}〉前面还有 {hidden} 轮
        </button>
      )}
      {t.turns.slice(hidden).map((x) => (
        <TurnRow key={x.id} t={x} matterId={matterId} />
      ))}
      {onFollow && (
        <button type="button" className="btn-link tl-follow" onClick={onFollow}>
          接着说
        </button>
      )}
    </article>
  );
}

function TurnRow({ t, matterId }: { t: Turn; matterId: string }) {
  const st = turnState(t, RUN_STATUS_LABELS);
  return (
    <div className="tl-turn">
      <time className="tl-time" dateTime={t.at} title={fmtTime(t.at)}>
        {clock(t.at)}
      </time>
      <div className="tl-body">
        <a className="tl-ask" href={`#${turnHref(t, matterId)}`}>
          {t.ask || "（没有写说明）"}
        </a>
        {(t.by || t.foreign || st) && (
          <span className="tl-meta">
            {st && <span className={`tl-st tl-${st.tone}`}>{st.text}</span>}
            {(t.by || t.foreign) && <span>{t.by ? `${t.by}发起` : "在另一台电脑上发起"}</span>}
          </span>
        )}
        {t.reply && <p className="tl-reply">{t.reply}</p>}
        {t.files.length > 0 && (
          <ul className="tl-files">
            {t.files.map((f) => (
              <li key={f.artifact_version_id}>
                <a href={`#${fileHref(f, t, matterId)}`}>{f.filename}</a>
                {f.version > 1 && <span className="muted"> 第 {f.version} 版</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

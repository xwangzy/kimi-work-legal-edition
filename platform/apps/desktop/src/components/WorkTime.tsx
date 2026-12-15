/**
 * 用时（V55 §12.3）：每份文书在产品里动手花了多久、改了几轮、签发前拦过几处。数字只在这台电脑上；要给别人看，由律师自己导出。
 */
import { useEffect, useState } from "react";
import { api, type TaskTime, type TimeSummary } from "../api.ts";
import { nav } from "../App.tsx";
import { fmtWhen } from "../lib/labels.ts";
import { fmtMinutes, OUTCOME_TEXT, summaryLines } from "../lib/work-time-view.ts";

const FIRST = 8;

export function WorkTime() {
  const [d, setD] = useState<{ rows: TaskTime[]; summary: TimeSummary } | null>(null);
  const [err, setErr] = useState("");
  const [all, setAll] = useState(false);
  const [note, setNote] = useState("");
  const load = (): void => {
    setErr("");
    api.metricsView().then(setD).catch((e) => setErr((e as Error).message));
  };
  useEffect(load, []);
  if (err)
    return (
      <section className="pu-card wt" aria-labelledby="wt-h">
        <h2 className="pu-h" id="wt-h">用时</h2>
        <p className="pu-quiet">
          没有载入：{err}
          <button type="button" className="btn-link" onClick={load}>重试</button>
        </p>
      </section>
    );
  if (!d) return null;
  const rows = all ? d.rows : d.rows.slice(0, FIRST);
  const exportIt = (): void => {
    setNote("");
    api.metricsExport().then((r) => r && setNote(`已导出《${r.filename}》。`)).catch((e) => setNote(`没有导出：${(e as Error).message}`));
  };
  return (
    <section className="pu-card wt" aria-labelledby="wt-h">
      <header className="pu-sec-head">
        <h2 className="pu-h" id="wt-h">用时</h2>
        <span className="pu-sec-sub">近 180 天，只在这台电脑上</span>
        <span className="spacer" />
        {d.rows.length > 0 && (
          <button type="button" className="btn-ghost btn-sm" onClick={exportIt}>导出数值表</button>
        )}
      </header>
      {note && <p className="pu-quiet" role="status">{note}</p>}
      {d.rows.length === 0 ? (
        <p className="pu-quiet">还没有任务。发起任务之后，这里记下每份文书你动手花了多久。</p>
      ) : (
        <>
          {summaryLines(d.summary).length > 0 && (
            <dl className="wt-sum">
              {summaryLines(d.summary).map((x) => (
                <div key={x.label}>
                  <dt>{x.label}</dt>
                  <dd>{x.value}</dd>
                </div>
              ))}
            </dl>
          )}
          <div className="wt-scroll">
            <table className="wt-table">
              <thead>
                <tr>
                  <th scope="col">事项</th>
                  <th scope="col">发起</th>
                  <th scope="col">结果</th>
                  <th scope="col" className="num">产品内</th>
                  <th scope="col" className="num">产品外</th>
                  <th scope="col" className="num">修改</th>
                  <th scope="col" className="num">拦下</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.run_id}>
                    <td>
                      <button type="button" className="btn-link wt-title" onClick={() => nav(`/run/${encodeURIComponent(r.run_id)}/${encodeURIComponent(r.matter_id)}`)}>{r.title}</button>
                    </td>
                    <td>{fmtWhen(r.started_at)}</td>
                    <td>{OUTCOME_TEXT[r.outcome]}</td>
                    <td className="num">{fmtMinutes(r.minutes)}</td>
                    <td className="num">{r.outside === null ? "—" : fmtMinutes(r.outside)}</td>
                    <td className="num">{r.rounds > 0 ? `${r.rounds} 轮` : "—"}</td>
                    <td className="num">{r.hits > 0 ? `${r.hits} 处` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {d.rows.length > FIRST && !all && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => setAll(true)}>显示全部 {d.rows.length} 份</button>
          )}
        </>
      )}
      <p className="pu-fine">有输入、点击、滚动才算；停手超过 2 分钟的不算，读稿时滚动放宽到 5 分钟。从发起算到导出对外版，没有导出的算到签发。导出的表只有数值和类别，没有事项名称、文件名和文字。</p>
    </section>
  );
}

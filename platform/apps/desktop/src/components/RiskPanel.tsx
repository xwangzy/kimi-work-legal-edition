/**
 * 分析台 · 风险（V55 04 §3.4“风险评估”最小版）：按争点写有利、不确定、不利，和决定结果的两三个变量。
 * 不写胜诉率、百分比。只有团队看得到，不进入任何对外的文书；要给客户，须由律师改成自己的话并确认。
 */
import { aiStopped } from "../lib/ai-block.ts";
import { useState } from "react";
import { analysis, type DeskIssue, type RiskLevel, type RiskRow } from "../api-analysis.ts";
import { issueTag, RISK_LEVELS, RISK_TONE, sortIssues } from "../lib/analysis-page.ts";
import { fmtWhen } from "../lib/labels.ts";
import type { Desk } from "./AnalysisDesk.tsx";

export function RiskPanel({ desk }: { desk: Desk }) {
  const { view, locked, busy } = desk;
  const [edit, setEdit] = useState<string | null>(null);
  const issues = sortIssues(view.issues);
  if (issues.length === 0)
    return (
      <div className="cw-empty an-empty">
        <p>{locked ? "还没有争点。" : "还没有争点。先在“争点”里列出双方的主张，再逐项写判断。"}</p>
        {!locked && (
          <button type="button" className="btn-primary" onClick={() => desk.go("issues")}>
            去列争点
          </button>
        )}
      </div>
    );
  const lack = aiStopped(view.ai_block) ? "现在不能用 AI" : view.elements.length === 0 ? "先在“要件与证明”里列出要件" : null;
  const of = (i: DeskIssue): RiskRow | undefined => view.risks.find((r) => r.issue_id === i.issue_id);
  const ok = view.risks.filter((r) => r.confirmed).length;
  return (
    <section className="cw" aria-label="风险">
      <div className="facts-head">
        <p className="cw-count">
          {issues.length} 个争点，写了 {view.risks.length} 个{view.risks.length > 0 ? `，你们确认可以给客户的 ${ok} 个` : ""}
        </p>
        {!locked && (
          <button type="button" className="btn-ghost btn-sm" disabled={busy || view.arranging || !!lack} title={lack ?? "按要件与证据写初步判断；你写过的不动"} onClick={desk.assess}>
            让 AI 先写一遍
          </button>
        )}
      </div>
      <p className="facts-note muted">
        只有团队看得到，不会写进对外的文书。这里不写胜诉率或胜诉的百分比，只写有利、不确定、不利和决定结果的几个变量。
        {lack && !locked && !aiStopped(view.ai_block) && ` ${lack}，AI 才能写。`}
      </p>
      <ul className="cw-list">
        {issues.map((i) => {
          const r = of(i);
          return (
            <li key={i.issue_id} className="cw-item">
              <div className="cw-line">
                <div className="cw-body">
                  <p className="cw-text">
                    <span className="an-tag">{issueTag(i)}</span>
                    {i.text}
                    {r && <span className={`pill pill-${RISK_TONE[r.level]}`}>{view.risk_labels[r.level]}</span>}
                    {r?.ai && <span className="an-ai">AI 列的</span>}
                    {r && !r.confirmed && <span className="an-ai">未确认</span>}
                  </p>
                  {r && edit !== i.issue_id && (
                    <>
                      <p className="an-why">{r.why}</p>
                      {r.factors.length > 0 && (
                        <p className="cw-sub">
                          <span>取决于：{r.factors.join("；")}</span>
                        </p>
                      )}
                      {r.client_text && (
                        <p className="an-client">
                          <span className="cw-ev-label">{r.confirmed ? "给客户看的话" : "给客户看的话（还没确认，不能用）"}</span>
                          {r.client_text}
                        </p>
                      )}
                      {r.confirmed && (
                        <p className="cw-sub">
                          {r.by_name ?? "同事"}确认，{fmtWhen(r.at)}
                        </p>
                      )}
                    </>
                  )}
                  {!r && edit !== i.issue_id && <p className="cw-sub">还没写</p>}
                </div>
                {!locked && edit !== i.issue_id && (
                  <div className="cw-act">
                    <button type="button" className="btn-link" aria-label={`${r ? "改" : "写"}${issueTag(i)}的判断`} onClick={() => setEdit(i.issue_id)}>
                      {r ? "改" : "我来写"}
                    </button>
                  </div>
                )}
              </div>
              {edit === i.issue_id && <Editor desk={desk} issue={i} cur={r} onDone={() => setEdit(null)} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Editor({ desk, issue, cur, onDone }: { desk: Desk; issue: DeskIssue; cur: RiskRow | undefined; onDone: () => void }) {
  const { view, busy, matterId } = desk;
  const [d, setD] = useState({ level: cur?.level ?? ("uncertain" as RiskLevel), why: cur?.why ?? "", factors: [0, 1, 2].map((n) => cur?.factors[n] ?? ""), client: cur?.client_text ?? "" });
  const save = async (confirmed: boolean): Promise<void> => {
    const r = await desk.run(
      () => analysis.risk(matterId, { issue_id: issue.issue_id, level: d.level, why: d.why.trim(), factors: d.factors.map((x) => x.trim()).filter(Boolean), client_text: d.client.trim() || null, confirmed }),
      () => (confirmed ? "已确认。给客户的话写在这里，用的时候自己复制，不会自动发出。" : null),
    );
    if (r) onDone();
  };
  return (
    <div className="cw-form an-form" role="group" aria-label={`${issueTag(issue)}的判断`}>
      <div className="an-states" role="radiogroup" aria-label="对我方">
        <span className="an-k">对我方</span>
        {RISK_LEVELS.map((l) => (
          <button key={l} type="button" role="radio" aria-checked={d.level === l} className={`btn-ghost btn-sm${d.level === l ? " on" : ""}`} onClick={() => setD({ ...d, level: l })}>
            {view.risk_labels[l]}
          </button>
        ))}
      </div>
      <label className="field field-wide">
        <span>为什么（团队内部）</span>
        <textarea rows={3} autoFocus value={d.why} maxLength={1000} onChange={(e) => setD({ ...d, why: e.target.value })} />
      </label>
      <div className="field field-wide">
        <span>结果取决于什么（最多三条，可不写）</span>
        {d.factors.map((f, n) => (
          <input key={n} type="text" aria-label={`第 ${n + 1} 条`} value={f} maxLength={200} placeholder={n === 0 ? "例如：签收人有没有代理权" : ""} onChange={(e) => setD({ ...d, factors: d.factors.map((x, m) => (m === n ? e.target.value : x)) })} />
        ))}
      </div>
      <label className="field field-wide">
        <span>给客户看的话（用你自己的话写；确认之前不能给客户）</span>
        <textarea rows={2} value={d.client} maxLength={1500} onChange={(e) => setD({ ...d, client: e.target.value })} />
      </label>
      <div className="cw-form-actions">
        {cur?.confirmed && <span className="muted an-left">改了以后要重新确认。</span>}
        <button type="button" className="btn-ghost btn-sm" onClick={onDone}>
          取消
        </button>
        <button type="button" className="btn-ghost btn-sm" disabled={busy || !d.why.trim()} onClick={() => void save(false)}>
          保存，先不给客户
        </button>
        <button type="button" className="btn-primary btn-sm" disabled={busy || !d.why.trim() || !d.client.trim()} title={d.client.trim() ? undefined : "先写给客户看的话"} onClick={() => void save(true)}>
          我确认，可以给客户
        </button>
      </div>
    </div>
  );
}

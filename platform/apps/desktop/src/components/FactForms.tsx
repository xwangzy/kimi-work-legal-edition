/** 分析台 · 事实的两张小表（V55 06 §6.1）：一条事实的详情（对方的态度、相关争点、能不能给客户看、改说法），和律师自己加一条。 */
import { useState } from "react";
import { analysis, type FactAttr, type FactStance } from "../api-analysis.ts";
import { api, type FactRow } from "../api.ts";
import { EXEMPT_REASONS, issueTag, sortIssues, STANCE_HINT, STANCES } from "../lib/analysis-page.ts";
import { notifyDataChanged } from "../lib/events.ts";
import type { Desk } from "./AnalysisDesk.tsx";
import { Select } from "./Select.tsx";

const EMPTY: FactAttr = { stance: "pending", why: null, ours: null, client: false, issues: [], ai: false };

export function FactDetail(p: { f: FactRow; text: string; quote: string | null; desk: Desk; readOnly: boolean; onClose: () => void; onSaved: () => void }) {
  const { f, desk } = p;
  const { view, matterId, busy } = desk;
  const cur = view.facts[f.fact_id] ?? EMPTY;
  const locked = desk.locked || p.readOnly;
  const [d, setD] = useState({ ...cur, why: cur.why ?? "" });
  const [text, setText] = useState(p.text);
  const [err, setErr] = useState<string | null>(null);
  const issues = sortIssues(view.issues);
  const doc = desk.docs.find((x) => x.document_version_id === f.document_version_id);
  const reword = text.trim() !== p.text.trim();
  const lack = !text.trim() ? "事实不能是空的" : d.stance === "exempt" && !d.why.trim() ? "写一句为什么不用证明" : null;
  const save = async (): Promise<void> => {
    setErr(null);
    const r = await desk.run(() => analysis.fact(matterId, { fact_id: f.fact_id, stance: d.stance, why: d.why.trim() || null, ours: d.stance === "theirs" ? d.ours : null, client: d.client, issues: d.issues }));
    if (!r) return;
    if (reword) {
      try {
        await api.decideFact(matterId, f.fact_id, "confirm", text.trim());
        notifyDataChanged();
      } catch (e) {
        setErr(`说法没有改成：${(e as Error).message}`);
        return;
      }
    }
    p.onSaved();
    p.onClose();
  };
  return (
    <div className="cw an-detail">
      {(p.quote || doc) && (
        <div className="cw-evidence">
          <p>
            <span className="cw-ev-label">原句</span>
            {p.quote ? <q>{p.quote}</q> : <span className="muted">没有摘原句</span>}
            {doc && (
              <button type="button" className="btn-link" onClick={() => desk.onOpenDoc(doc)}>
                {doc.filename}
              </button>
            )}
          </p>
        </div>
      )}
      <div className="cw-form an-form" role="group" aria-label="这条事实的详情">
        <div className="field field-wide">
          <span>对方的态度{cur.ai && cur.stance !== "pending" ? "（现在是 AI 列的，保存后就是你的）" : ""}</span>
          <div className="an-states" role="radiogroup" aria-label="对方的态度">
            {STANCES.map((s: FactStance) => (
              <button key={s} type="button" role="radio" aria-checked={d.stance === s} disabled={locked} className={`btn-ghost btn-sm${d.stance === s ? " on" : ""}`} onClick={() => setD({ ...d, stance: s })}>
                {s === "pending" ? "还看不出" : view.fact_labels[s]}
              </button>
            ))}
          </div>
          <span className="an-hint">{STANCE_HINT[d.stance]}</span>
        </div>
        {d.stance === "theirs" && (
          <div className="field field-wide">
            <span>我方认不认</span>
            <div className="an-states" role="radiogroup" aria-label="我方认不认">
              {([["accept", "认可"], ["dispute", "不认"], [null, "还没定"]] as const).map(([v, l]) => (
                <button key={l} type="button" role="radio" aria-checked={d.ours === v} disabled={locked} className={`btn-ghost btn-sm${d.ours === v ? " on" : ""}`} onClick={() => setD({ ...d, ours: v })}>
                  {l}
                </button>
              ))}
            </div>
            <span className="an-hint">这里只是内部标注，不会写进文书；承认不承认在“争点”里定。</span>
          </div>
        )}
        {d.stance === "exempt" && (
          <>
            <div className="cw-presets">
              {EXEMPT_REASONS.map((r) => (
                <button key={r} type="button" disabled={locked} className={`btn-ghost btn-sm${d.why === r ? " on" : ""}`} aria-pressed={d.why === r} onClick={() => setD({ ...d, why: r })}>
                  {r}
                </button>
              ))}
            </div>
            <label className="field field-wide">
              <span>为什么不用证明（写清出处）</span>
              <input type="text" disabled={locked} value={d.why} maxLength={300} onChange={(e) => setD({ ...d, why: e.target.value })} />
            </label>
          </>
        )}
        {issues.length > 0 && (
          <fieldset className="an-picks">
            <legend>和哪些争点有关</legend>
            <div className="an-picks-list">
              {issues.map((i) => (
                <label key={i.issue_id} className="cw-check">
                  <input type="checkbox" disabled={locked} checked={d.issues.includes(i.issue_id)} onChange={(e) => setD({ ...d, issues: e.target.checked ? [...d.issues, i.issue_id] : d.issues.filter((x) => x !== i.issue_id) })} />
                  <span>
                    <span className="an-tag">{issueTag(i)}</span>
                    {i.text}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {f.status !== "rejected" && (
          <label className="field field-wide">
            <span>改说法（可不改；改了就算你确认过）</span>
            <textarea rows={2} disabled={locked} value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} />
          </label>
        )}
        <label className="cw-check">
          <input type="checkbox" disabled={locked} checked={d.client} onChange={(e) => setD({ ...d, client: e.target.checked })} />
          可以给客户看（缺省只有团队看得到）
        </label>
        {err && (
          <p className="cw-need" role="alert">
            {err}
          </p>
        )}
        {!locked && (
          <div className="cw-form-actions">
            {lack && <span className="muted an-left">{lack}</span>}
            <button type="button" className="btn-ghost btn-sm" onClick={p.onClose}>
              取消
            </button>
            <button type="button" className="btn-primary btn-sm" disabled={busy || !!lack} onClick={() => void save()}>
              {reword ? "保存并确认" : "保存"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function AddFact(p: { desk: Desk; docs: readonly { document_version_id: string; filename: string; quarantined_at?: string | null }[]; onClose: () => void; onSaved: () => void }) {
  const { desk } = p;
  const [d, setD] = useState({ statement: "", on: "", doc: "", quote: "" });
  const bad = d.on.trim() && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(d.on.trim());
  const save = async (): Promise<void> => {
    const r = await desk.run(
      () => analysis.addFact(desk.matterId, { statement: d.statement.trim(), ...(d.on.trim() ? { occurred_on: d.on.trim() } : {}), ...(d.doc ? { document_version_id: d.doc } : {}), ...(d.doc && d.quote.trim() ? { quote: d.quote.trim() } : {}) }),
      (x) => (x.added.duplicate ? "已经有一样的事实，没有重复加。" : x.added.located === false ? "已加上。原句在那份材料里没找到，请核对。" : "已加上，算你确认过的。"),
    );
    if (!r) return;
    notifyDataChanged();
    p.onSaved();
    p.onClose();
  };
  return (
    <div className="cw">
      <div className="cw-form an-form" role="group" aria-label="加一条事实">
        <label className="field field-wide">
          <span>事实（一句话，只写一件事）</span>
          <textarea rows={2} autoFocus value={d.statement} maxLength={1000} placeholder="例如：甲公司当庭交出第二批货的签收单" onChange={(e) => setD({ ...d, statement: e.target.value })} />
        </label>
        <label className="field">
          <span>日期（可只写年月，不知道就空着）</span>
          <input type="text" inputMode="numeric" value={d.on} maxLength={10} placeholder="2024-03-12" aria-invalid={!!bad} onChange={(e) => setD({ ...d, on: e.target.value })} />
        </label>
        <div className="field">
          <span>出自哪份材料（可不选）</span>
          <Select aria-label="出自哪份材料" value={d.doc} options={[{ value: "", label: "没有对应的材料" }, ...p.docs.filter((x) => !x.quarantined_at).map((x) => ({ value: x.document_version_id, label: x.filename }))]} onChange={(v) => setD({ ...d, doc: v })} />
        </div>
        {d.doc && (
          <label className="field field-wide">
            <span>原句（可不填；填了会在这份材料里核对）</span>
            <input type="text" value={d.quote} maxLength={500} onChange={(e) => setD({ ...d, quote: e.target.value })} />
          </label>
        )}
        <div className="cw-form-actions">
          {bad && <span className="muted an-left">日期写成 2024-03-12、2024-03 或 2024</span>}
          <button type="button" className="btn-ghost btn-sm" onClick={p.onClose}>
            取消
          </button>
          <button type="button" className="btn-primary btn-sm" disabled={desk.busy || !d.statement.trim() || !!bad} onClick={() => void save()}>
            加进去
          </button>
        </div>
      </div>
    </div>
  );
}

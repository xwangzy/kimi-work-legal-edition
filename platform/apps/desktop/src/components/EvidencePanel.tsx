/**
 * 分析台 · 证据与质证（V55 04 §3.4“证据”）：每份材料一行——谁提交的、要证明什么、证据属性；对方提交的逐份写真实性、合法性、关联性、证明目的四项意见。
 * AI 读材料时填的标“AI 列的”，保存过就是律师自己的。没有“四项都认可”这样的一次全选。
 */
import { aiStopped } from "../lib/ai-block.ts";
import { useEffect, useRef, useState } from "react";
import { analysis, type Cross, type CrossChoice, type EvidenceRow, type Party } from "../api-analysis.ts";
import { ATTR_LABEL, CROSS_KEYS, CROSS_LABEL, crossLine, inFilter, needsCross, PARTY_LABEL, purposeText, type EvidenceFilter } from "../lib/analysis-page.ts";
import { notifyDataChanged } from "../lib/events.ts";
import type { Desk } from "./AnalysisDesk.tsx";
import { Select } from "./Select.tsx";

const FILTERS: readonly [EvidenceFilter, string][] = [["all", "全部"], ["theirs", "对方的"], ["ours", "我方的"], ["unset", "没定或其他"]];

export function EvidencePanel({ desk, sub }: { desk: Desk; sub: string | null }) {
  const { view, locked, matterId, busy } = desk;
  const [filter, setFilter] = useState<EvidenceFilter>("all");
  const [open, setOpen] = useState<string | null>(sub);
  const [making, setMaking] = useState(false);
  useEffect(() => {
    if (!sub) return;
    setOpen(sub);
    requestAnimationFrame(() => document.getElementById(`ev-${sub}`)?.scrollIntoView({ block: "center" }));
  }, [sub]);
  const rows = view.evidence.filter((e) => inFilter(e, filter));
  const cross = view.evidence.filter(needsCross);
  const sheet = (): void => {
    setMaking(true);
    analysis
      .crossSheet(matterId)
      .then((r) => {
        desk.setNote(`已生成《${r.filename}》，在“成果”里下载。这是内部资料${view.cross_gaps.length > 0 ? `，还有 ${view.cross_gaps.length} 份没写全，表里标着“待定”` : ""}。`);
        notifyDataChanged();
      })
      .catch((e) => desk.setNote(`没有生成：${(e as Error).message}`))
      .finally(() => setMaking(false));
  };
  if (view.evidence.length === 0) return <div className="cw-empty an-empty">{locked ? "还没有材料。" : "还没有材料。先到“材料”里添加，再回来写证明目的和质证意见。"}</div>;
  return (
    <section className="cw" aria-label="证据与质证">
      <div className="facts-head">
        <div className="facts-tabs" role="radiogroup" aria-label="谁提交的">
          {FILTERS.map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={filter === k} className={`facts-tab${filter === k ? " on" : ""}`} onClick={() => setFilter(k)}>
              {l}
              <span className="facts-tab-n">{view.evidence.filter((e) => inFilter(e, k)).length}</span>
            </button>
          ))}
        </div>
        {!locked && (
          <button type="button" className="btn-ghost btn-sm" disabled={cross.length === 0 || busy || making} title={cross.length === 0 ? "先把对方提交的证据勾上“要质证”" : undefined} onClick={sheet}>
            导出质证意见表
          </button>
        )}
      </div>
      <p className="facts-note muted">
        {cross.length > 0 ? `要质证的 ${cross.length} 份${view.cross_gaps.length > 0 ? `，还有 ${view.cross_gaps.length} 份没写全四项意见` : "，四项意见都写全了"}。` : locked ? "还没有标成要质证的证据。" : view.evidence.every((e) => e.party === "unset") ? "先标每份是谁提交的：在这里逐份展开选，或在“材料”里标我方、对方，会带过来。" : "对方提交的证据，展开后勾上“要质证”，逐份写四项意见。"}认可真实性不等于认可它要证明的事。
      </p>
      {rows.length === 0 && <p className="facts-empty muted">这里没有材料。</p>}
      <ul className="cw-list">
        {rows.map((e) => (
          <Row key={e.document_version_id} e={e} desk={desk} open={open === e.document_version_id} onToggle={() => setOpen((x) => (x === e.document_version_id ? null : e.document_version_id))} />
        ))}
      </ul>
    </section>
  );
}

function Row({ e, desk, open, onToggle }: { e: EvidenceRow; desk: Desk; open: boolean; onToggle: () => void }) {
  const { view, locked, busy } = desk;
  const id = e.document_version_id;
  const cl = crossLine(e);
  const reading = view.reading.includes(id);
  const noText = view.no_text.includes(id);
  const failed = view.failed[id];
  const attrs = [e.original !== "unknown" && ATTR_LABEL.original[e.original], e.nature !== "unknown" && ATTR_LABEL.nature[e.nature], e.link !== "unknown" && ATTR_LABEL.link[e.link]].filter(Boolean);
  return (
    <li id={`ev-${id}`} className="cw-item">
      <div className="cw-line">
        <div className="cw-body">
          <p className="cw-text">
            <button type="button" className="an-name" onClick={() => desk.onOpenDoc(e)} title="看原文">
              {e.filename}
            </button>
            {e.party !== "unset" && <span className="pill pill-gray">{PARTY_LABEL[e.party]}</span>}
            {e.ai && <span className="an-ai">AI 列的</span>}
          </p>
          {e.purpose && <p className="an-purpose">证明：{purposeText(e.purpose)}</p>}
          <p className="cw-sub">
            {cl && <span className={cl.open ? "cw-need" : ""}>{cl.text}</span>}
            {e.listed && e.party === "ours" && <span>列入我方证据目录</span>}
            {attrs.length > 0 && <span>{attrs.join(" · ")}</span>}
            {e.form && <span className="cw-need">{e.form}</span>}
            {reading ? <span>AI 正在读…</span> : failed ? <span className="cw-need">没读成：{failed}</span> : noText ? <span>没有可读的文字，AI 读不了</span> : !e.digest && <span>AI 还没读</span>}
            {e.digest?.partial && <span className="cw-need">材料太长，AI 只读了前面一部分</span>}
          </p>
        </div>
        <div className="cw-act">
          {!locked && !reading && !noText && !e.digest && !aiStopped(view.ai_block) && (
            <button type="button" className="btn-link" disabled={busy} onClick={() => void desk.run(() => analysis.read(desk.matterId, [id]))}>
              {failed ? "再读一次" : "让 AI 读"}
            </button>
          )}
          <button type="button" className="btn-link" aria-expanded={open} aria-label={`${locked ? "看" : "填"}《${e.filename}》的证据属性与质证意见`} onClick={onToggle}>
            {open ? "收起" : !locked && cl?.open ? "写意见" : "展开"}
          </button>
        </div>
      </div>
      {open && <Detail key={id} e={e} desk={desk} onDone={onToggle} />}
    </li>
  );
}

const opts = (m: Record<string, string>): { value: string; label: string }[] => Object.entries(m).map(([value, label]) => ({ value, label: value === "unknown" ? "没定" : label }));

const draftOf = (e: EvidenceRow) => ({ party: e.party, listed: e.listed, purpose: e.purpose ?? "", original: e.original, nature: e.nature, link: e.link, form: e.form ?? "", cross: e.cross });
type Draft = ReturnType<typeof draftOf>;

function Detail({ e, desk, onDone }: { e: EvidenceRow; desk: Desk; onDone: () => void }) {
  const { locked, busy, matterId } = desk;
  const [d, setD] = useState<Draft>(() => draftOf(e));
  // 填到一半 AI 读完了、同事改了别的：我动过的留着，没动过的跟着换
  const was = useRef(JSON.stringify(draftOf(e)));
  const latest = JSON.stringify(draftOf(e));
  useEffect(() => {
    if (was.current === latest) return;
    const [old, next] = [JSON.parse(was.current), JSON.parse(latest)] as [Draft, Draft];
    was.current = latest;
    setD((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, JSON.stringify(v) === JSON.stringify(old[k as keyof Draft]) ? next[k as keyof Draft] : v])) as unknown as Draft);
  }, [latest]);
  const [allPts, setAllPts] = useState(false);
  const setCross = (k: keyof Cross, v: Partial<Cross[keyof Cross]>): void => setD((x) => ({ ...x, listed: true, cross: { ...x.cross, [k]: { ...x.cross[k], ...v } } }));
  const g = e.digest;
  const pts = g ? (allPts ? g.points : g.points.slice(0, 5)) : [];
  const save = async (): Promise<void> => {
    const r = await desk.run(() => analysis.evidence(matterId, { document_version_id: e.document_version_id, ...d, purpose: d.purpose.trim() || null, form: d.form.trim() || null }), () => `《${e.filename}》已保存。`);
    if (r) onDone();
  };
  const choice = (k: keyof Cross, c: CrossChoice, label: string) => (
    <button key={c} type="button" className={`btn-ghost btn-sm${d.cross[k].choice === c ? " on" : ""}`} aria-pressed={d.cross[k].choice === c} disabled={locked} onClick={() => setCross(k, { choice: d.cross[k].choice === c ? "unset" : c })}>
      {label}
    </button>
  );
  return (
    <div className="an-detail">
      {g && (
        <div className="cw-evidence">
          <p>
            <span className="cw-ev-label">AI 读到的</span>
            {g.gist}
          </p>
          {pts.map((x, i) => (
            <p key={i}>
              {x.on && <span className="cw-ev-label">{x.on}</span>}
              {x.text}
              {x.quote && (x.located ? <q className="an-q">{x.quote}</q> : <span className="cw-need"> 原文里没找到这句，用之前请核对</span>)}
            </p>
          ))}
          {g.points.length > 5 && (
            <button type="button" className="btn-link" onClick={() => setAllPts((v) => !v)}>
              {allPts ? "收起 ▴" : `还有 ${g.points.length - 5} 条 ▾`}
            </button>
          )}
          {g.unclear.length > 0 && <p className="cw-need">看不清或前后不一致：{g.unclear.join("；")}</p>}
        </div>
      )}
      <div className="cw-form an-form" role="group" aria-label={`《${e.filename}》的证据属性与质证意见`}>
        <div className="field">
          <span>谁提交的</span>
          <Select aria-label="谁提交的" disabled={locked} value={d.party} options={(["theirs", "ours", "court", "unset"] as Party[]).map((x) => ({ value: x, label: PARTY_LABEL[x] }))} onChange={(v) => setD({ ...d, party: v as Party })} />
        </div>
        <div className="field an-check-cell">
          {(d.party === "ours" || d.party === "theirs") && (
            <label className="cw-check">
              <input type="checkbox" disabled={locked} checked={d.listed} onChange={(x) => setD({ ...d, listed: x.target.checked })} />
              {d.party === "theirs" ? "对方作为证据提交，要质证" : "列入我方证据目录"}
            </label>
          )}
        </div>
        <label className="field field-wide">
          <span>{d.party === "theirs" ? "对方用它证明什么" : "证明什么"}</span>
          <input type="text" disabled={locked} value={d.purpose} maxLength={500} placeholder="例如：证明第一批货物已经签收" onChange={(x) => setD({ ...d, purpose: x.target.value })} />
        </label>
        <div className="an-three">
          {(["original", "nature", "link"] as const).map((k) => (
            <div key={k} className="field">
              <span>{{ original: "原件或复制件", nature: "原始或传来", link: "直接或间接" }[k]}</span>
              <Select aria-label={{ original: "原件或复制件", nature: "原始或传来", link: "直接或间接" }[k]} disabled={locked} value={d[k]} options={opts(ATTR_LABEL[k])} onChange={(v) => setD({ ...d, [k]: v })} />
            </div>
          ))}
        </div>
        <label className="field field-wide">
          <span>形式上缺什么（可不写）</span>
          <input type="text" disabled={locked} value={d.form} maxLength={300} placeholder="例如：没有盖章、没有日期" onChange={(x) => setD({ ...d, form: x.target.value })} />
        </label>
        {d.party === "theirs" && (
          <div className="an-cross" role="group" aria-label="质证意见">
            <p className="an-cross-h">质证意见，四项逐项写</p>
            {CROSS_KEYS.map((k) => (
              <div key={k} className="an-cross-row">
                <span className="an-cross-k">{CROSS_LABEL[k]}</span>
                <span className="cw-choices" role="group" aria-label={CROSS_LABEL[k]}>
                  {choice(k, "accept", "认可")}
                  {choice(k, "dispute", "不认可")}
                </span>
                <input type="text" aria-label={`${CROSS_LABEL[k]}的理由`} disabled={locked} value={d.cross[k].note ?? ""} maxLength={1000} placeholder={d.cross[k].choice === "dispute" ? "写明理由" : "理由（可不写）"} onChange={(x) => setCross(k, { note: x.target.value || null })} />
              </div>
            ))}
          </div>
        )}
        {!locked && (
          <div className="cw-form-actions">
            {e.ai && <span className="muted an-left">保存后就是你的意见，不再标“AI 列的”。</span>}
            <button type="button" className="btn-ghost btn-sm" onClick={onDone}>
              取消
            </button>
            <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void save()}>
              保存
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

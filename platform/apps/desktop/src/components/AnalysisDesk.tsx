/**
 * 事项页“分析台”（V55 06 §6，04 §3.4）：事实、争点、证据与质证、要件与证明、风险五页，共用一份数据。
 * 页首一条：案件类型、AI 读材料读到哪里、新材料要不要自动先读。AI 列的都标“AI 列的”，律师改过即去掉。
 */
import { aiStopped } from "../lib/ai-block.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { analysis, type AnalysisView } from "../api-analysis.ts";
import { nav } from "../App.tsx";
import { AiBlockLine } from "./AiBlockLine.tsx";
import { deskTabs, failedRows, readAheadHint, readLine, READ_HINT, type DeskTab } from "../lib/analysis-page.ts";
import { notifyDataChanged, onDataChanged } from "../lib/events.ts";
import { matterTabPath } from "../lib/matter-tab.ts";
import { ElementsPanel } from "./ElementsPanel.tsx";
import { EvidencePanel } from "./EvidencePanel.tsx";
import { FactsPanel } from "./FactsPanel.tsx";
import { IssuesPanel, type CaseDoc, type CaseMember } from "./IssuesPanel.tsx";
import { ListSkeleton, LoadError, WaitBlock } from "./Loading.tsx";
import { RiskPanel } from "./RiskPanel.tsx";
import { Select } from "./Select.tsx";

type Doc = { document_version_id: string; filename: string };
/** 各页共用：数据、正在做的事、出错与结果一句话。 */
export interface Desk {
  matterId: string;
  view: AnalysisView;
  locked: boolean;
  docs: readonly CaseDoc[];
  members: readonly CaseMember[] | null;
  /** 诉讼、仲裁事项；审合同、尽调这类事项没有争点时不催着列对方主张 */
  dispute: boolean;
  busy: boolean;
  /** 做一件事并换上返回的数据；成功返回结果，失败显示原因并返回 null */
  run: <T extends AnalysisView>(f: () => Promise<T>, done?: (r: T) => string | null) => Promise<T | null>;
  arrange: () => void;
  assess: () => void;
  onOpenDoc: (d: Doc) => void;
  go: (t: DeskTab, sub?: string) => void;
  setNote: (t: string | null) => void;
}
type Job = { kind: "arrange" | "assess"; since: number };

export function AnalysisDesk(p: {
  matterId: string;
  tab: DeskTab;
  docs: readonly CaseDoc[];
  members: readonly CaseMember[] | null;
  dispute: boolean;
  /** 结案、只看、已移出：只能看 */
  locked: boolean;
  /** 示例事项：事实照常可确认，其余只看 */
  sample: boolean;
  sub: string | null;
  onTab: (t: DeskTab) => void;
  onSub: (sub: string | null) => void;
  onOpenDoc: (d: Doc) => void;
  /** 记录 AI 使用依据 */
  onBasis: (() => void) | null;
}) {
  const { matterId, tab } = p;
  const locked = p.locked || p.sample;
  const [view, setView] = useState<AnalysisView | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [readSince, setReadSince] = useState<number | null>(null);
  const stopped = useRef(false);

  const load = useCallback(
    () =>
      analysis
        .view(matterId)
        .then((v) => {
          setView(v);
          setLoadErr(null);
        })
        .catch((e) => setLoadErr((e as Error).message)),
    [matterId],
  );
  useEffect(() => {
    void load();
    const on = (): void => void load();
    window.addEventListener("focus", on);
    const off = onDataChanged(on);
    return () => {
      window.removeEventListener("focus", on);
      off();
    };
  }, [load]);

  // 在读、在整理时每隔一会儿看一次进度；读完通知事实页重取（有日期的要点进了时间线）
  const reading = (view?.reading.length ?? 0) > 0;
  const remote = !job && !!view?.arranging;
  useEffect(() => {
    if (!reading && !remote) return;
    const t = setInterval(() => void load(), 1500);
    return () => clearInterval(t);
  }, [reading, remote, load]);
  const wasReading = useRef(false);
  useEffect(() => {
    if (reading && !wasReading.current) setReadSince(Date.now());
    if (!reading && wasReading.current) {
      setReadSince(null);
      notifyDataChanged();
    }
    wasReading.current = reading;
  }, [reading]);

  if (!view) return <>{navRow(p.dispute, 0, tab, p.onTab)}{loadErr ? <LoadError what="分析台" message={loadErr} onRetry={() => void load()} /> : <ListSkeleton rows={5} label="正在读取分析台" />}</>;

  const run: Desk["run"] = async (f, done) => {
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      const r = await f();
      setView(r);
      if (done) setNote(done(r));
      return r;
    } catch (e) {
      setErr(`没有做成：${(e as Error).message}`);
      void load();
      return null;
    } finally {
      setBusy(false);
    }
  };
  /** 整理、评估要等几十秒：写明在做什么、能停；停下的不算失败。 */
  const long = (kind: Job["kind"], f: () => Promise<AnalysisView>, done: (v: any) => string): void => {
    stopped.current = false;
    setJob({ kind, since: Date.now() });
    setErr(null);
    setNote(null);
    f()
      .then((r) => {
        setView(r);
        setNote(done(r));
        notifyDataChanged();
      })
      .catch((e) => {
        if (stopped.current) setNote("已停下，没有改动。");
        else setErr(`没有${kind === "arrange" ? "整理成" : "评成"}：${(e as Error).message}`);
        void load();
      })
      .finally(() => setJob(null));
  };
  const stop = (): void => {
    stopped.current = true;
    analysis.stop(matterId).then(setView).catch((e) => setErr((e as Error).message));
  };
  const desk: Desk = {
    matterId,
    view,
    locked,
    docs: p.docs,
    members: p.members,
    dispute: p.dispute,
    busy: busy || job !== null,
    run,
    arrange: () => long("arrange", () => analysis.arrange(matterId), (r) => `AI 整理完了：${r.arranged.elements + r.arranged.added} 条要件、${r.arranged.facts} 条事实的对方态度。都标着“AI 列的”，你定过的没有动。`),
    assess: () => long("assess", () => analysis.assess(matterId), (r) => `AI 写了 ${r.assessed.written} 个争点的初步判断，都标“未确认”。${r.assessed.dropped > 0 ? `另有 ${r.assessed.dropped} 个因为写了胜诉率或胜诉的百分比没有收。` : ""}`),
    onOpenDoc: p.onOpenDoc,
    go: (t, sub) => nav(matterTabPath(matterId, t, sub ?? null)),
    setNote,
  };
  const working = job ?? (remote ? { kind: "arrange" as const, since: null } : null);

  return (
    <div className="an">
      {navRow(p.dispute, view.issues.length, tab, p.onTab)}
      {tab !== "issues" && <DeskBar desk={desk} reading={reading} since={readSince} onStop={stop} onBasis={p.onBasis} />}
      {working && (
        <WaitBlock title={working.kind === "assess" ? "AI 正在按争点写初步判断…" : "AI 正在整理要件、证据与事实…"} hint="可以先去看别的页，写好会留在这里。" since={working.since}>
          <button type="button" className="btn-link" onClick={stop}>
            停
          </button>
        </WaitBlock>
      )}
      {err && (
        <div className="banner banner-red an-err" role="alert">
          {err}
        </div>
      )}
      {note && (
        <p className="muted an-note" role="status">
          {note}
        </p>
      )}
      {tab === "facts" && <FactsPanel matterId={matterId} docs={p.docs} readOnly={p.locked} desk={desk} />}
      {tab === "issues" && <IssuesPanel matterId={matterId} docs={p.docs} members={p.members} locked={locked} sub={p.sub} onSub={p.onSub} onOpenDoc={p.onOpenDoc} desk={desk} />}
      {tab === "evidence" && <EvidencePanel desk={desk} sub={p.sub} />}
      {tab === "elements" && <ElementsPanel desk={desk} sub={p.sub} />}
      {tab === "risk" && <RiskPanel desk={desk} />}
    </div>
  );
}

const navRow = (dispute: boolean, issues: number, tab: DeskTab, onTab: (t: DeskTab) => void) => (
  <div className="facts-tabs an-nav" role="tablist" aria-label="分析台">
    {deskTabs(dispute, issues, tab).map(([k, l]) => (
      <button key={k} type="button" role="tab" aria-selected={tab === k} className={`facts-tab${tab === k ? " on" : ""}`} onClick={() => onTab(k)}>
        {l}
      </button>
    ))}
    {deskTabs(dispute, issues, tab).length === 1 && (
      <button type="button" className="btn-link" onClick={() => onTab("issues")}>
        有争议要处理，去列争点
      </button>
    )}
  </div>
);

function DeskBar(p: { desk: Desk; reading: boolean; since: number | null; onStop: () => void; onBasis: (() => void) | null }) {
  const { desk } = p;
  const { view, locked, matterId, busy, run } = desk;
  const c = view.case;
  const failed = failedRows(view);
  const unread = view.unread.filter((x) => !view.reading.includes(x));
  const fresh = unread.length > 0 && unread.length === view.evidence.length - view.no_text.length;
  const block = view.ai_block;
  const read = (docs?: string[]): void => void run(() => analysis.read(matterId, docs));
  return (
    <div className="an-bar">
      <div className="an-bar-row">
        <div className="an-case">
          <span className="an-k">案件类型</span>
          {locked ? (
            <span>{c.case_type_label ?? "还没定"}</span>
          ) : (
            <Select aria-label="案件类型" className="an-sel" disabled={busy} value={c.case_type ?? ""} placeholder="还没定" options={Object.entries(view.case_types).map(([value, label]) => ({ value, label }))} onChange={(v) => void run(() => analysis.setCase(matterId, { case_type: v }))} />
          )}
          {!locked && desk.dispute && !c.case_type && c.guess && (
            <button type="button" className="btn-link" disabled={busy} onClick={() => void run(() => analysis.setCase(matterId, { case_type: c.guess }))}>
              看名称像{view.case_types[c.guess]}，就定它
            </button>
          )}
        </div>
        <div className="an-read" role="status">
          <span title={READ_HINT}>{readLine(view)}</span>
          {p.reading && !locked && (
            <button type="button" className="btn-link" onClick={p.onStop}>
              停
            </button>
          )}
          {!p.reading && !locked && !block && unread.some((x) => !view.failed[x]) && (
            <button type="button" className="btn-ghost btn-sm" disabled={busy} title={READ_HINT} onClick={() => read()}>
              {fresh ? "让 AI 读" : `读其余 ${unread.length} 份`}
            </button>
          )}
        </div>
        {!locked && (
          <span className="switch-row an-auto" title={readAheadHint(c)}>
            <button type="button" role="switch" className="switch" aria-checked={c.read_ahead} aria-label="新材料自动先读" aria-describedby="an-auto-hint" disabled={busy || (aiStopped(view.ai_block) && !c.read_ahead)} onClick={() => void run(() => analysis.setCase(matterId, { read_ahead: !c.read_ahead }))} />
            新材料自动先读
          </span>
        )}
      </div>
      <div className="an-hint" id="an-auto-hint">
        {block ? (
          <AiBlockLine block={block} matterId={matterId} readOnly={locked} onBasis={p.onBasis} after="下面的内容可以自己写。" />
        ) : p.reading ? (
          <ReadWait since={p.since} />
        ) : (
          !locked && (
            <>
              {fresh && READ_HINT}
              {readAheadHint(c)}
            </>
          )
        )}
        {view.no_text.length > 0 && <> {view.no_text.length} 份没有可读的文字（还在识别，或是没有文字的图片），不会发给 AI。</>}
      </div>
      {failed.length > 0 && (
        <div className="an-failed" role="alert">
          <p>{failed.length} 份没读成，其余照常可用：</p>
          <ul>
            {failed.slice(0, 5).map((f) => (
              <li key={f.id}>
                {f.filename}：{f.why}
                {!locked && !view.reading.includes(f.id) && (
                  <button type="button" className="btn-link" disabled={busy || aiStopped(view.ai_block)} onClick={() => read([f.id])}>
                    再读一次
                  </button>
                )}
              </li>
            ))}
          </ul>
          {failed.length > 5 && <p>还有 {failed.length - 5} 份，在“证据与质证”里看。</p>}
          {!locked && failed.length > 1 && (
            <button type="button" className="btn-link" disabled={busy || aiStopped(view.ai_block)} onClick={() => read(failed.map((f) => f.id))}>
              这 {failed.length} 份都再读一次
            </button>
          )}
        </div>
      )}
    </div>
  );
}
const ReadWait = ({ since }: { since: number | null }) => <WaitBlock variant="inline" title="AI 在后台读，可以先做别的；读完的先出来。" since={since} />;

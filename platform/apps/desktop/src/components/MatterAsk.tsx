/**
 * 事项里随时说一句话（V55 恢复第 3 项）：每个页签底下都有的输入框，和说完之后看进展的抽屉。
 *
 * - 认方法、带哪些材料、大概多久，沿用首页那一套（pickMethod + 开始面板的一行确认），律师按“开始”才发起；
 * - 缺省带上正在看的那一项（可以去掉），缺省接着最近那件事说（沿用原会话），也可以另开一件；
 * - 发起后留在这一页，抽屉里看进展、回答在哪里、交了什么；完整过程仍在执行页。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, onKernelEvent, type Matter, type MaterialFile, type RunPolicyView, type RunProgress } from "../api.ts";
import { nav } from "../App.tsx";
import { matterAsk, type AskContext, type LengthTarget, type Thread, type ViewingRef } from "../api-matter-ask.ts";
import { invokeExpect } from "../api-home.ts";
import { aiStopped } from "../lib/ai-block.ts";
import { askPlaceholder, fileHref, followLead, needsYou, plainLead, viewingKey } from "../lib/matter-ask.ts";
import { pickMethod, type Picked } from "../lib/pick-card.ts";
import { expectText, expectTip, type Expect } from "../lib/quick-start.ts";
import { matterLine } from "../lib/scenarios.ts";
import { notifyDataChanged, onDataChanged } from "../lib/events.ts";
import { isSendEnter } from "../lib/send-key.ts";
import { RUN_STATUS_LABELS, TERMINAL_STATUSES } from "../lib/labels.ts";
import { restoredPlain, restoreTokens } from "../lib/tokens.ts";
import { phaseLine, progressView } from "../lib/progress.ts";
import { toolLabel } from "../lib/timeline.ts";
import { lengthText, overText } from "../lib/length-target.ts";
import { AiBlockLine } from "./AiBlockLine.tsx";
import { BusyLabel, KimiPulse } from "./Loading.tsx";
import { Icon } from "./Icons.tsx";
import { LengthPick } from "./LengthPick.tsx";
import { Markdown } from "./Markdown.tsx";
import { defaultChoice } from "./ModeSelector.tsx";
import { launchRun, prepareStart, RunSheet, type PendingStart } from "./RunSheet.tsx";
import { ScenarioStart } from "./ScenarioStart.tsx";
import { DictateButton } from "./Dictate.tsx";

type Docs = { document_version_id: string; filename: string; supersedes?: string | null; quarantined_at?: string | null; created_at?: string }[];

export function MatterAsk(p: {
  matter: Matter;
  docs: Docs;
  policy: RunPolicyView | null;
  viewing: ViewingRef | null;
  /** 记录里点了“接着说” */
  follow: Thread | null;
  onFollowUsed: () => void;
  onBasis: () => void;
  onImport: (f: FileList | MaterialFile[]) => Promise<void> | void;
  onChanged: () => void;
}) {
  const mid = p.matter.matter_id;
  const [text, setText] = useState("");
  const [ctx, setCtx] = useState<AskContext | null>(null);
  const [fresh, setFresh] = useState(false);
  const [chosen, setChosen] = useState<Thread | null>(null);
  const [dropped, setDropped] = useState("");
  const [length, setLength] = useState<LengthTarget | null>(null);
  const [matching, setMatching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [card, setCard] = useState<(Picked & { text: string }) | null>(null);
  const [plain, setPlain] = useState<{ pending: PendingStart; lead: string; expect: Expect | null } | null>(null);
  const [sheet, setSheet] = useState<PendingStart | null>(null);
  const [drawer, setDrawer] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const go = useRef<HTMLButtonElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const key = viewingKey(p.viewing);
  const asked = useRef(0);

  const loadCtx = useCallback(() => {
    const n = ++asked.current;
    matterAsk
      .context(mid, p.viewing)
      .then((c) => n === asked.current && setCtx(c))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mid, key]);
  useEffect(() => {
    loadCtx();
    const a = onDataChanged(loadCtx);
    const b = onKernelEvent((m) => {
      if (m?.type === "run.settled" || m?.type === "cloud.synced") loadCtx();
    });
    return () => {
      a();
      b();
    };
  }, [loadCtx]);
  useEffect(() => {
    if (!ctx?.live && !ctx?.ai_block?.soft) return;
    const t = setInterval(loadCtx, 4000);
    return () => clearInterval(t);
  }, [ctx?.live?.run_id, ctx?.ai_block?.soft, loadCtx]);
  // 断网、额度、登录状态会自己变：停在这一页时也隔一会儿看一次，回到窗口时马上看
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && loadCtx(), 20_000);
    window.addEventListener("focus", loadCtx);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", loadCtx);
    };
  }, [loadCtx]);
  // 输入框现在多高：上手浮标据此停在它上方（styles-ask.css）
  useEffect(() => {
    const el = dock.current;
    if (!el) return;
    const root = document.documentElement;
    const ro = new ResizeObserver(() => root.style.setProperty("--ask-dock-h", `${el.offsetHeight}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--ask-dock-h");
    };
  }, []);
  useEffect(() => {
    if (!p.follow) return;
    setChosen(p.follow);
    setFresh(false);
    p.onFollowUsed();
    box.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.follow]);
  useEffect(() => {
    if (plain) go.current?.focus();
  }, [plain]);

  const follow = chosen?.follow ? { ...chosen.follow, title: chosen.title } : (ctx?.follow ?? null);
  const viewing = ctx?.viewing && dropped !== key ? ctx.viewing : null;
  const viewingRef: ViewingRef | null = viewing ? p.viewing : null;
  const stopped = aiStopped(ctx?.ai_block ?? null);
  const live = ctx?.live ?? null;
  const open = card !== null || plain !== null;

  const started = useCallback(
    (runId: string) => {
      setText("");
      setCard(null);
      setPlain(null);
      setSheet(null);
      setLength(null);
      setFresh(false);
      setChosen(null);
      setDrawer(runId);
      notifyDataChanged();
    },
    [],
  );

  /** 没有合适的方法，或律师选了不用方法：接着那件事说，或照描述另做一件。 */
  const direct = async (words: string): Promise<void> => {
    const f = fresh ? null : follow;
    const have = new Set(p.docs.map((d) => d.document_version_id));
    const ids = f ? f.document_version_ids.filter((x) => have.has(x)) : [];
    setBusy(true);
    setErr("");
    try {
      const pending = await prepareStart(p.matter, { goal: words, scenario: "a1.agent_task", documentIds: ids, choice: defaultChoice(p.policy) }, { viewing: viewingRef, length, stay: started, docNames: p.docs.filter((d) => ids.includes(d.document_version_id)).map((d) => d.filename), ...(f ? { followOf: f.run_id } : {}) });
      setCard(null);
      const dw = pending.estimate.data_where;
      if (dw?.start_blocked || dw?.warning) return setSheet(pending);
      // 没套方法的，问一句和写一份差很多：有本人的记录才说多久，不拿通用范围充数
      const expect = f ? null : await invokeExpect(null, false).then((e) => (e.from === "own" ? e : null), () => null);
      setPlain({ pending, lead: f ? followLead(f.title, ids.length) : plainLead(p.docs.length), expect });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const send = async (): Promise<void> => {
    const words = text.trim();
    if (!words || busy || matching || stopped || live) return;
    setErr("");
    setPlain(null);
    const hit = await pickMethod(mid, words, matterLine(p.matter), setMatching);
    if (hit) setCard({ ...hit, text: words });
    else await direct(words);
  };
  const begin = async (): Promise<void> => {
    if (!plain || busy) return;
    setBusy(true);
    setErr("");
    try {
      await launchRun({ ...plain.pending, length });
    } catch (e) {
      setErr((e as Error).message);
      loadCtx();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* 抽屉开着时输入框挪到抽屉底下：看着进展接着说，不被抽屉盖住 */}
      <div ref={dock} className={`ask-dock${drawer ? " in-drawer" : ""}`} data-open={open || undefined}>
        {card && (
          <div className="ask-pop">
            <ScenarioStart
              key={`${card.method?.id ?? ""}${card.card.id}`}
              {...(card.method ? { method: card.method } : {})}
              card={card.card}
              matter={p.matter}
              matters={[p.matter]}
              onMatterChange={() => {}}
              onNewMatter={() => nav(`/start/${card.card.id}`)}
              documentsFor={mid}
              documents={p.docs}
              policy={p.policy}
              initialExtra={card.text}
              onImport={p.onImport}
              onDocsChanged={p.onChanged}
              onMatterUpdated={p.onChanged}
              onClose={() => setCard(null)}
              viewing={viewingRef}
              onStarted={started}
              quick={{ onSwitch: () => nav("/methods"), onPlain: () => void direct(card.text) }}
            />
          </div>
        )}
        {plain && (
          <section className="quick ask-pop" aria-label="开始前看一眼" onKeyDown={(e) => e.key === "Escape" && setPlain(null)}>
            <p className="quick-main">
              {plain.lead}
              {viewing && `会带上你${viewing.kind === "document" ? "刚看的" : "正在看的"}${/^\d/.test(viewing.label) ? " " : ""}${viewing.label}。`}
              {plain.expect && <span className="quick-time" title={expectTip(plain.expect)}>{expectText(plain.expect)}</span>}
            </p>
            <div className="quick-foot">
              <button ref={go} type="button" className="btn btn-primary btn-sm" disabled={busy} aria-busy={busy} onClick={() => void begin()}>
                <BusyLabel busy={busy} busyText="正在开始…">
                  开始 <span aria-hidden="true">⏎</span>
                </BusyLabel>
              </button>
              <button type="button" className="btn-link" onClick={() => setSheet(plain.pending)}>
                发什么、怎么做
              </button>
              <span className="spacer" />
              <button type="button" className="icon-btn" aria-label="收起" title="收起（Esc）" onClick={() => setPlain(null)}>
                <Icon.x />
              </button>
            </div>
          </section>
        )}
        {err && <div className="banner banner-red ask-err" role="alert">{err}</div>}
        {live && drawer !== live.run_id && (
          <div className="ask-live" role="status">
            {!needsYou(live.status) && <KimiPulse />}
            <span>{needsYou(live.status) ? (RUN_STATUS_LABELS[live.status] ?? "等你处理") : "AI 正在做上一件事"}</span>
            <button type="button" className="btn-link" onClick={() => setDrawer(live.run_id)}>
              看进展
            </button>
          </div>
        )}
        <div className="ask-box">
          {(viewing || follow) && (
            <div className="ask-chips">
              {viewing && (
                <span className="doc-chip ask-chip" title="说的话会带上它">
                  <span className="ask-chip-t">{viewing.kind === "document" ? "刚看的" : "正在看"} {viewing.label}</span>
                  <button type="button" aria-label={`不带上${viewing.label}`} onClick={() => setDropped(key)}>
                    ×
                  </button>
                </span>
              )}
              {follow && (
                <span className="ask-thread">
                  {fresh ? "另开一件" : <span className="ask-chip-t" title={follow.title}>接着〈{follow.title}〉</span>}
                  <button type="button" className="btn-link" onClick={() => { setFresh((v) => !v); setPlain(null); }}>
                    {fresh ? "接着上一件" : "另开一件"}
                  </button>
                </span>
              )}
            </div>
          )}
          {ctx?.ai_block && (
            <span className="ask-why">
              <AiBlockLine block={ctx.ai_block} matterId={mid} readOnly={p.matter.my_role !== undefined && p.matter.my_role !== "owner"} onBasis={p.onBasis} onChanged={() => { p.onChanged(); loadCtx(); }} />
            </span>
          )}
          {matching && <span className="ask-why muted" role="status">正在看用哪个方法…</span>}
          <div className="ask-line">
            <textarea
              ref={box}
              value={text}
              rows={Math.min(6, Math.max(1, text.split("\n").length))}
              aria-label="在这个事项里说一句话"
              placeholder={askPlaceholder(follow ? { ...(ctx as AskContext), follow } : ctx, fresh)}
              disabled={stopped}
              // 正在准备的是发出的那句话：这时改字不会算进去，先锁住
              readOnly={busy || matching}
              onChange={(e) => {
                setText(e.target.value);
                setPlain(null);
              }}
              onKeyDown={(e) => {
                if (!isSendEnter(e)) return;
                e.preventDefault();
                void send();
              }}
            />
            <div className="ask-acts">
              <DictateButton target={box} disabled={stopped || busy || matching} />
              {!stopped && <LengthPick compact keep={!fresh && !!follow} value={length} onChange={setLength} />}
              <button type="button" className="btn-primary btn-sm" disabled={!text.trim() || busy || matching || stopped || !!live} title={live ? "上一件事做完再说下一件" : undefined} onClick={() => void send()}>
                <BusyLabel busy={busy || matching} busyText="稍等…">
                  发送
                </BusyLabel>
              </button>
            </div>
          </div>
        </div>
      </div>
      {sheet && <RunSheet pending={sheet} onClose={() => setSheet(null)} />}
      {drawer && <AskDrawer matterId={mid} runId={drawer} onClose={() => { setDrawer(null); box.current?.focus(); }} onSettled={() => { loadCtx(); notifyDataChanged(); }} />}
    </>
  );
}

/** 抽屉：这件事说到哪、做到哪、交了什么。不挡住左边，关掉不影响任务。 */
function AskDrawer({ matterId, runId, onClose, onSettled }: { matterId: string; runId: string; onClose: () => void; onSettled: () => void }) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [status, setStatus] = useState("");
  const [names, setNames] = useState<Map<string, string | null>>(new Map());
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [liveText, setLiveText] = useState("");
  const [version, setVersion] = useState(0);
  const [lens, setLens] = useState<Map<string, any>>(new Map());
  const [err, setErr] = useState("");
  const [now, setNow] = useState(Date.now());
  const body = useRef<HTMLDivElement>(null);
  /** 停在最底下时跟着最新内容走；律师往上翻看时不拽回来 */
  const stick = useRef(true);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const done = TERMINAL_STATUSES.includes(status);
  const loadThread = useCallback(() => {
    matterAsk
      .thread(matterId, runId)
      .then((r) => setThread(r.thread))
      .catch((e) => setErr((e as Error).message));
  }, [matterId, runId]);
  useEffect(() => {
    setThread(null);
    setStatus("");
    setErr("");
    setLiveText("");
    setProgress(null);
    loadThread();
    stick.current = true;
    closeBtn.current?.focus();
  }, [loadThread]);
  const settled = useRef(false);
  useEffect(() => {
    settled.current = false;
    let on = true;
    const tick = async (): Promise<void> => {
      try {
        const g = await api.getRun(runId);
        if (!on) return;
        setNow(Date.now());
        setStatus(String(g.run.status));
        setVersion(Number(g.run.status_version));
        setLens(new Map(g.artifacts.map((a: any) => [a.artifact_version_id, a.length])));
        if (TERMINAL_STATUSES.includes(g.run.status)) {
          if (!settled.current) {
            settled.current = true;
            loadThread();
            onSettled();
          }
          return;
        }
        const i = await api.interactions(runId).catch(() => null);
        if (!on || !i) return;
        setProgress(i.progress ?? null);
        setLiveText(i.live_text ?? "");
      } catch (e) {
        if (on) setErr((e as Error).message);
      }
    };
    void tick();
    const t = setInterval(() => !settled.current && void tick(), 1200);
    return () => {
      on = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);
  const toEnd = useCallback(() => {
    if (stick.current) body.current?.scrollTo({ top: body.current.scrollHeight });
  }, []);
  useEffect(toEnd, [toEnd, thread, done, status, liveText, progress]);
  // 窗口变了、输入框变高时也不让最新一轮被挡住
  useEffect(() => {
    if (!body.current) return;
    const ro = new ResizeObserver(toEnd);
    ro.observe(body.current);
    return () => ro.disconnect();
  }, [toEnd]);
  // 进展与正在写的文字是代号形态：在本机还原成原文再显示
  useEffect(() => {
    const raw = `${liveText}\n${JSON.stringify(progress ?? "")}`;
    if (raw.includes("〔")) restoreTokens(matterId, raw).then(setNames).catch(() => {});
  }, [matterId, liveText, progress]);
  const plain = (s: string): string => restoredPlain(s, names);
  const pv = useMemo(() => progressView(progress), [progress]);
  const last = thread?.turns[thread.turns.length - 1]?.id;
  return (
    <aside className="ask-drawer" aria-label={thread ? `〈${thread.title}〉` : "进展"} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <header className="ask-drawer-h">
        <b title={thread?.title}>{thread ? `〈${thread.title}〉` : "进展"}</b>
        <a className="btn-link" href={`#/run/${runId}/${matterId}`}>
          完整过程
        </a>
        <button ref={closeBtn} type="button" className="icon-btn" aria-label="收起" title="收起（Esc）" onClick={onClose}>
          <Icon.x />
        </button>
      </header>
      <div ref={body} className="ask-drawer-b" onScroll={(e) => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 40; }}>
        {err && <div className="banner banner-red" role="alert">{err}</div>}
        {thread?.turns.map((t) => (
          <section key={t.id} className="ask-turn">
            <p className="ask-said">{t.ask}</p>
            {t.id === runId && !done && (
              <div className="ask-now" role="status">
                {needsYou(status) ? (
                  <p className="ask-you">
                    {RUN_STATUS_LABELS[status]}：<a href={`#/run/${runId}/${matterId}`}>去处理</a>
                  </p>
                ) : (
                  <p className="ask-phase">
                    <KimiPulse />
                    {plain(pv.retry ?? (status === "queued" ? "排队中，马上开始…" : (phaseLine(progress, now, toolLabel) ?? "正在处理…")))}
                  </p>
                )}
                {pv.todo && (
                  <ul className="ask-todo">
                    {pv.todo.items.map((x) => (
                      <li key={x.text} data-state={x.state}>
                        <span aria-hidden="true">{x.mark}</span> {plain(x.text)}
                      </li>
                    ))}
                  </ul>
                )}
                {liveText && <Markdown text={liveText} tokenMap={names} />}
                <StopRun runId={runId} version={version} onErr={setErr} />
              </div>
            )}
            {t.reply && <Markdown text={t.reply} />}
            {t.id === last && t.id === runId && done && !["succeeded", "partial"].includes(status) && (
              <p className="ask-bad" role="alert">
                {RUN_STATUS_LABELS[status] ?? "没有做完"}。<a href={`#/run/${runId}/${matterId}`}>看原因、接着做</a>
              </p>
            )}
            {t.files.length > 0 && (
              <ul className="tl-files">
                {t.files.map((f) => (
                  <li key={f.artifact_version_id}>
                    <a href={`#${fileHref(f, t, matterId)}`}>{f.filename}</a>
                    {lengthText(lens.get(f.artifact_version_id), { short: true }) && <span className="muted"> {lengthText(lens.get(f.artifact_version_id), { short: true })}</span>}
                    {overText(lens.get(f.artifact_version_id)) && <span className="length-over"> {overText(lens.get(f.artifact_version_id))}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
        {!thread && !err && <p className="ask-phase"><KimiPulse />正在载入…</p>}
      </div>
    </aside>
  );
}

function StopRun({ runId, version, onErr }: { runId: string; version: number; onErr: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn-ghost btn-sm"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        api
          .cancelRun(runId, version)
          .catch((e) => onErr((e as Error).message))
          .finally(() => setBusy(false));
      }}
    >
      停
    </button>
  );
}

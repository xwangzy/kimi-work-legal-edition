/**
 * 事项页“争点”（V55 06 §4.2、§4.2b，04 §3.4）：程序性事项、我方可以打的点、对方的主张，逐项由律师定。
 * AI 只摆依据、对“否认”“不知情”给建议；没有“全部按建议确认”，回车在这一页什么都不接受。没定的项在稿里是占位，不写实质内容。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { casework, type IssueRow, type IssueType, type IssuesView } from "../api-casework.ts";
import { analysis } from "../api-analysis.ts";
import { nav } from "../App.tsx";
import { byFocus, issueTag } from "../lib/analysis-page.ts";
import { notifyDataChanged, onDataChanged } from "../lib/events.ts";
import { ADMIT_HINT, adviceReady, canExplain, CHOICE_TEXT, choiceButton, countLine, countOpponent, decided, decidedLine, GROUP_MAX, groupable, issueKey, NEEDS_TEXT, opponentDocs, OPPONENT_KEYS, orderProcedural, proceduralDue, proceduralFront, stepId, undecidedLine, UNKNOWN_HINT } from "../lib/issues-page.ts";
import { fmtWhen } from "../lib/labels.ts";
import type { Desk } from "./AnalysisDesk.tsx";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { BusyLabel, ListSkeleton, LoadError } from "./Loading.tsx";
import { MatterRecord } from "./MatterRecord.tsx";
import { Modal } from "./Modal.tsx";
import { OpponentCompare } from "./OpponentCompare.tsx";
import { Select } from "./Select.tsx";

export interface CaseDoc {
  document_version_id: string;
  filename: string;
  role?: string | null;
  quarantined_at?: string | null;
}
export interface CaseMember {
  user_id: string;
  name: string | null;
  matter_role: string;
  is_me: boolean;
}

interface DraftState {
  artifact_version_id: string;
  filename: string;
  open: number;
  ready: number;
}

/** 正在补一句话的那一项（部分承认、不打、不提）。 */
function ReasonForm(p: { issue: IssueRow; choice: string; presets: readonly string[]; busy: boolean; onSave: (v: { scope?: string; reason?: string }) => void; onCancel: () => void }) {
  const [scope, setScope] = useState(p.issue.choice === "partial" ? (p.issue.scope ?? "") : "");
  const [reason, setReason] = useState(p.issue.decision_reason ?? "");
  const partial = p.choice === "partial";
  // 表单展开在行内：滚到中间，别让底部操作条盖住输入框
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "center" });
  }, []);
  // 已经定了承认、否认、不知情，回头写一句：可以留空
  const extra = !partial && canExplain({ ...p.issue, choice: p.choice });
  const ok = extra || (partial ? scope : reason).trim().length > 0;
  return (
    <div ref={box} className="cw-form" role="group" aria-label={`${CHOICE_TEXT[p.choice]}：补一句`}>
      {p.choice === "waive" && p.issue.proc?.consequence && <p className="cw-consequence">不提的后果：{p.issue.proc.consequence}</p>}
      {partial && (
        <label className="field field-wide">
          <span>承认到哪里（金额、日期、数量写清楚；稿里超出这个范围会被拦下）</span>
          <textarea rows={2} autoFocus value={scope} maxLength={1000} placeholder="例如：只承认尚欠货款 200 万元" onChange={(e) => setScope(e.target.value)} />
        </label>
      )}
      {p.choice === "waive" && (
        <div className="cw-presets">
          {p.presets.map((r) => (
            <button key={r} type="button" className={`btn-ghost btn-sm${reason === r ? " on" : ""}`} aria-pressed={reason === r} onClick={() => setReason(r)}>
              {r}
            </button>
          ))}
        </div>
      )}
      <label className="field field-wide">
        <span>{extra ? "要讲清什么、哪些话不写进文书（可不写）" : partial ? "理由（可不写）" : p.choice === "waive" ? "理由（选一条，或自己写）" : "为什么不打（写一句）"}</span>
        {extra || partial ? (
          <textarea rows={extra ? 3 : 2} autoFocus={extra} value={reason} maxLength={1000} placeholder={extra ? "例如：只说没有证据，不评价对方的动机；金额怎么算不写进答辩书" : undefined} onChange={(e) => setReason(e.target.value)} />
        ) : (
          <input type="text" autoFocus={p.choice !== "waive"} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
        )}
      </label>
      <div className="cw-form-actions">
        <button type="button" className="btn-ghost btn-sm" onClick={p.onCancel}>
          取消
        </button>
        <button type="button" className="btn-primary btn-sm" disabled={!ok || p.busy} onClick={() => p.onSave({ ...(partial ? { scope: scope.trim() } : {}), reason: reason.trim() })}>
          {extra ? "保存" : `定为${CHOICE_TEXT[p.choice]}`}
        </button>
      </div>
    </div>
  );
}

/** 依据：我方材料里的原句与说明；点文件名看原文。 */
export function Evidence(p: { issue: IssueRow; docs: readonly CaseDoc[]; onOpenDoc: (d: { document_version_id: string; filename: string }) => void }) {
  const nameOf = (id: string | null): CaseDoc | undefined => (id ? p.docs.find((d) => d.document_version_id === id) : undefined);
  const src = nameOf(p.issue.document_version_id);
  return (
    <div className="cw-evidence">
      {p.issue.quote && (
        <p>
          <span className="cw-ev-label">对方原话</span>
          <q>{p.issue.quote}</q>
          {src && (
            <button type="button" className="btn-link" onClick={() => p.onOpenDoc(src)}>
              {src.filename}
            </button>
          )}
        </p>
      )}
      {p.issue.reason && p.issue.type !== "procedural" && (
        <p>
          <span className="cw-ev-label">AI 的理由</span>
          {p.issue.reason}
        </p>
      )}
      {p.issue.evidence.map((e, i) => {
        const d = nameOf(e.document_version_id);
        return (
          <p key={i}>
            <span className="cw-ev-label">依据 {i + 1}</span>
            {e.note && <span>{e.note}</span>}
            {e.quote && <q>{e.quote}</q>}
            {d ? (
              <button type="button" className="btn-link" onClick={() => p.onOpenDoc(d)}>
                {d.filename}
              </button>
            ) : (
              e.document_version_id && <span className="muted">材料已移除</span>
            )}
          </p>
        );
      })}
      {p.issue.evidence.length === 0 && !p.issue.quote && !p.issue.reason && <p className="muted">没有列出依据。</p>}
    </div>
  );
}

const COURT_HINT = "法庭归纳的争议焦点（一条一条录入，之后的代理词按它组织）";

export function IssuesPanel(p: {
  matterId: string;
  docs: readonly CaseDoc[];
  members: readonly CaseMember[] | null;
  /** 结案、只看、已移出：只能看 */
  locked: boolean;
  sub: string | null;
  onSub: (sub: string | null) => void;
  onOpenDoc: (d: { document_version_id: string; filename: string }) => void;
  desk: Desk;
}) {
  const { matterId, locked, desk } = p;
  const [view, setView] = useState<IssuesView | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [openEv, setOpenEv] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<{ id: string; choice: string } | null>(null);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [wantFocus, setWantFocus] = useState(false);
  const [allOurs, setAllOurs] = useState(false);
  const [allProc, setAllProc] = useState(false);
  const [adding, setAdding] = useState<IssueType | null>(null);
  const [addText, setAddText] = useState("");
  const [rewording, setRewording] = useState<{ id: string; text: string } | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [grouping, setGrouping] = useState<"deny" | "unknown" | null>(null);
  const [teller, setTeller] = useState<string | null>(null);
  const [tellerDraft, setTellerDraft] = useState("");
  const [telling, setTelling] = useState(false);
  const [asking, setAsking] = useState(false);
  const [askTo, setAskTo] = useState("");
  const [askNote, setAskNote] = useState("");
  const [drafts, setDrafts] = useState<DraftState[]>([]);
  const lastAdvice = useRef(0);
  const root = useRef<HTMLElement>(null);

  const load = useCallback(() => {
    casework
      .issues(matterId)
      .then((v) => {
        setView(v);
        setLoadErr(null);
      })
      .catch((e) => setLoadErr((e as Error).message));
  }, [matterId]);
  /** 稿子里还有几处占位、几处已定没写出：取最近的几份诉讼文书草稿。 */
  const loadDrafts = useCallback(() => {
    void (async () => {
      try {
        const { artifacts } = await api.listArtifacts(matterId);
        const rows = (artifacts as any[]).filter((a) => a.audience === "internal" && ["draft", "returned", "pending_verification", "pending_review"].includes(a.status) && /\.docx$/i.test(a.filename) && !/^(issue|cross)-sheet:/.test(String(a.lineage ?? "")));
        const seen = new Set<string>();
        const latest = rows
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
          .filter((a) => {
            const k = `${a.kind}|${a.lineage ?? a.filename}`;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          })
          .slice(0, 4);
        const out: DraftState[] = [];
        for (const a of latest) {
          const c = await casework.checks(a.artifact_version_id).catch(() => null);
          if (!c) continue;
          const open = c.findings.filter((f) => f.kind === "placeholder").length;
          const ready = c.findings.filter((f) => f.kind === "decided_not_written").length;
          if (open + ready > 0) out.push({ artifact_version_id: a.artifact_version_id, filename: a.filename, open, ready });
        }
        setDrafts(out);
      } catch {
        setDrafts([]);
      }
    })();
  }, [matterId]);
  useEffect(load, [load]);
  useEffect(loadDrafts, [loadDrafts]);
  useEffect(
    () =>
      onDataChanged(() => {
        load();
        loadDrafts();
      }),
    [load, loadDrafts],
  );
  // 同事可能同时在定：回到窗口时重取
  useEffect(() => {
    const on = (): void => load();
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, [load]);

  const issues = view?.issues ?? [];
  const procedural = useMemo(() => orderProcedural(issues), [issues]);
  const ours = useMemo(() => issues.filter((i) => i.type === "ours"), [issues]);
  const opponent = useMemo(() => issues.filter((i) => i.type === "opponent"), [issues]);
  const court = useMemo(() => issues.filter((i) => i.type === "court"), [issues]);
  // 按法庭归纳的焦点重排（06 §4.2b）：只换排法，序号与决定都不变；归到几个焦点的，在第一个下面定，其余只列一行
  const focusView = wantFocus && court.length > 0;
  const groups = useMemo(() => byFocus(issues, desk.view.focus), [issues, desk.view.focus]);
  const shownOpp = focusView ? [...new Set(groups.flatMap((g) => g.items))].filter((i) => i.type === "opponent") : onlyOpen ? opponent.filter((i) => !decided(i) || i.issue_id === active) : opponent;
  const frontProc = allProc ? procedural : procedural.filter(proceduralFront);
  const shownOurs = allOurs ? ours : ours.slice(0, 8);
  const counts = countOpponent(issues);
  const others = (p.members ?? []).filter((m) => !m.is_me && ["owner", "editor", "issuer"].includes(m.matter_role));
  const name = (u: string | null): string => (u ? (u === view?.me ? "你" : (view?.names[u] ?? "同事")) : "同事");
  const compare = p.sub === "compare";

  // 从期限、签发页跳过来：定位到那一项
  useEffect(() => {
    if (!view || !p.sub || p.sub === "compare") return;
    const hit = view.issues.find((i) => i.issue_id === p.sub);
    if (!hit) return;
    setActive(hit.issue_id);
    if (hit.type === "procedural") setAllProc(true);
    if (hit.type === "ours") setAllOurs(true);
    requestAnimationFrame(() => document.getElementById(`cw-${hit.issue_id}`)?.scrollIntoView({ block: "center" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.sub, view === null]);

  const run = async (f: () => Promise<IssuesView>, done?: string): Promise<boolean> => {
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      setView(await f());
      if (done) setNote(done);
      return true;
    } catch (e) {
      setErr((e as Error).message);
      load();
      return false;
    } finally {
      setBusy(false);
    }
  };
  const told = teller ? { told_by: teller } : {};
  const decide = async (i: IssueRow, choice: string, extra: { scope?: string; reason?: string } = {}) => {
    const ok = await run(() => casework.decide(matterId, { issue_id: i.issue_id, choice, ...extra, ...told }));
    if (ok) {
      setForm(null);
      setEditing(null);
      loadDrafts();
    }
  };
  const choose = (i: IssueRow, choice: string) => {
    if (locked || busy) return;
    setActive(i.issue_id);
    if (NEEDS_TEXT.has(choice)) setForm({ id: i.issue_id, choice });
    else void decide(i, choice);
  };
  /** 按建议定一项：先把依据展开给律师看，300 毫秒内再按不算。 */
  const takeAdvice = (i: IssueRow) => {
    if (locked || busy || decided(i) || !i.advice || !adviceReady(lastAdvice.current, Date.now())) return;
    lastAdvice.current = Date.now();
    setOpenEv((s) => new Set(s).add(i.issue_id));
    void decide(i, i.advice);
  };

  useEffect(() => {
    if (compare) return;
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector(".modal-mask")) return;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable || t.closest?.('[role="listbox"]'))) return;
      const k = issueKey(e.key);
      if (!k) return;
      const ids = shownOpp.map((i) => i.issue_id);
      if (k.kind === "move") {
        e.preventDefault();
        const next = stepId(ids, active, k.step);
        setActive(next);
        if (next) document.getElementById(`cw-${next}`)?.focus({ preventScroll: false });
        return;
      }
      const cur = opponent.find((i) => i.issue_id === active);
      if (!cur || locked || e.repeat) return;
      // 已经定过的，按数字键不改：要改先点“改”
      if (decided(cur) && editing !== cur.issue_id) return;
      e.preventDefault();
      if (k.kind === "advice") takeAdvice(cur);
      else choose(cur, k.choice);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (loadErr && !view) return <LoadError what="争点" message={loadErr} onRetry={load} />;
  if (!view) return <ListSkeleton rows={5} />;

  const oppDocs = opponentDocs(p.docs);
  if (compare)
    return (
      <OpponentCompare
        matterId={matterId}
        docs={p.docs}
        suggested={oppDocs}
        locked={locked}
        onBack={() => {
          p.onSub(null);
          load();
        }}
        onOpenDoc={p.onOpenDoc}
      />
    );

  const add = async (type: "ours" | "opponent" | "court") => {
    const text = addText.trim();
    if (!text) return;
    if (await run(() => casework.setIssue(matterId, { type, text }))) {
      setAdding(null);
      setAddText("");
    }
  };
  const addRow = (type: "ours" | "opponent" | "court", label: string, hint: string): ReactNode =>
    adding === type ? (
      <div className="cw-form">
        <label className="field field-wide">
          <span>{hint}</span>
          <textarea rows={2} autoFocus value={addText} maxLength={1000} onChange={(e) => setAddText(e.target.value)} />
        </label>
        <div className="cw-form-actions">
          <button type="button" className="btn-ghost btn-sm" onClick={() => setAdding(null)}>
            取消
          </button>
          <button type="button" className="btn-primary btn-sm" disabled={!addText.trim() || busy} onClick={() => void add(type)}>
            加进去
          </button>
        </div>
      </div>
    ) : (
      !locked && (
        <button
          type="button"
          className="btn-link"
          onClick={() => {
            setAdding(type);
            setAddText("");
          }}
        >
          {label}
        </button>
      )
    );

  const actions = (i: IssueRow): ReactNode => {
    if (locked) return decided(i) ? null : <span className="muted">还没定</span>;
    const closed = decided(i) && editing !== i.issue_id;
    if (closed)
      return (
        <button type="button" className="btn-link" onClick={() => setEditing(i.issue_id)} aria-label={`改第 ${i.order} 项的决定`}>
          改
        </button>
      );
    const list = i.choices.filter((c) => c !== "undecided" || decided(i));
    return (
      <span className="cw-choices" role="group" aria-label="怎么定">
        {i.type === "opponent" && !decided(i) && i.advice && (
          <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => takeAdvice(i)}>
            按建议{CHOICE_TEXT[i.advice]} <kbd>A</kbd>
          </button>
        )}
        {list
          .filter((c) => !(i.type === "opponent" && !decided(i) && i.advice === c))
          .map((c) => (
            <button key={c} type="button" className={`btn-ghost btn-sm${i.choice === c ? " on" : ""}`} disabled={busy} aria-pressed={i.choice === c} title={c === "unknown" ? UNKNOWN_HINT : c === "admit" ? ADMIT_HINT : undefined} onClick={() => choose(i, c)}>
              {choiceButton(c)}
              {i.type === "opponent" && OPPONENT_KEYS.includes(c as never) && i.issue_id === active && <kbd>{OPPONENT_KEYS.indexOf(c as never) + 1}</kbd>}
            </button>
          ))}
        {decided(i) && (
          <button type="button" className="btn-link" onClick={() => setEditing(null)}>
            不改了
          </button>
        )}
      </span>
    );
  };

  const setFocus = (i: IssueRow, next: readonly string[]): void => void desk.run(() => analysis.focus(matterId, i.issue_id, next));
  const focusPick = (i: IssueRow): ReactNode => {
    const at = desk.view.focus[i.issue_id] ?? [];
    const guess = court.find((c) => c.issue_id === desk.view.focus_guess[i.issue_id]);
    if (locked) return null;
    return (
      <div className="an-focus-pick" role="group" aria-label={`${issueTag(i)}属于哪个焦点`}>
        <span className="an-k">属于焦点</span>
        {court.map((c) => {
          const on = at.includes(c.issue_id);
          return (
            <button key={c.issue_id} type="button" className={`an-chip${on ? " on" : ""}`} aria-pressed={on} title={c.text} disabled={desk.busy} onClick={() => setFocus(i, on ? at.filter((x) => x !== c.issue_id) : [...at, c.issue_id])}>
              {c.order}
            </button>
          );
        })}
        {at.length === 0 && guess && <span className="muted">按文字看，可能是焦点 {guess.order}</span>}
      </div>
    );
  };

  const rowOf = (i: IssueRow): ReactNode => {
    const due = i.type === "procedural" ? proceduralDue(i) : null;
    const ev = i.evidence.length;
    const hasEv = ev > 0 || !!i.quote || (!!i.reason && i.type !== "procedural");
    const evOpen = openEv.has(i.issue_id);
    const editText = rewording?.id === i.issue_id;
    return (
      <li key={i.issue_id} id={`cw-${i.issue_id}`} tabIndex={i.type === "opponent" ? 0 : -1} className={`cw-item cw-${i.type}${i.issue_id === active ? " active" : ""}${decided(i) ? " done" : ""}`} onFocus={() => i.type === "opponent" && setActive(i.issue_id)} onClick={() => i.type === "opponent" && setActive(i.issue_id)}>
        <div className="cw-line">
          {i.type === "opponent" && !locked && (
            <input
              type="checkbox"
              aria-label={`勾选第 ${i.order} 项，和其他项一起定`}
              disabled={!groupable(i) || (!picked.has(i.issue_id) && picked.size >= GROUP_MAX)}
              checked={picked.has(i.issue_id)}
              onChange={(e) =>
                setPicked((s) => {
                  const n = new Set(s);
                  if (e.target.checked) n.add(i.issue_id);
                  else n.delete(i.issue_id);
                  return n;
                })
              }
            />
          )}
          <span className="cw-no">{i.type === "procedural" ? "" : focusView && i.type !== "court" ? issueTag(i) : `${i.order}.`}</span>
          <div className="cw-body">
            {editText ? (
              <div className="cw-form">
                <label className="field field-wide">
                  <span>改说法</span>
                  <textarea rows={2} autoFocus value={rewording.text} maxLength={1000} onChange={(e) => setRewording({ id: i.issue_id, text: e.target.value })} />
                </label>
                <div className="cw-form-actions">
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setRewording(null)}>
                    取消
                  </button>
                  <button type="button" className="btn-primary btn-sm" disabled={!rewording.text.trim() || busy} onClick={() => void run(() => casework.setIssue(matterId, { issue_id: i.issue_id, text: rewording.text.trim() })).then((ok) => ok && setRewording(null))}>
                    保存
                  </button>
                </div>
              </div>
            ) : (
              <p className="cw-text">
                {i.text}
                {decided(i) && <span className={`pill ${i.choice === "admit" || i.choice === "partial" ? "pill-orange" : "pill-gray"}`}>{CHOICE_TEXT[i.choice]}</span>}
              </p>
            )}
            {i.own_record && (i.choice === "unknown" || !decided(i)) && (
              <p className={i.choice === "unknown" ? "cw-need" : "cw-hint"}>
                我方《{i.own_record.filename}》写着这件事：“{i.own_record.quote}”{i.choice === "unknown" ? "。答“不知情”可能站不住，请再看一眼。" : "。不宜答“不知情”。"}
              </p>
            )}
            <p className="cw-sub">
              {i.type === "opponent" && !decided(i) && <span className={i.advice ? "" : "cw-need"}>{i.advice ? `AI 建议：${CHOICE_TEXT[i.advice]}` : "需要你定"}</span>}
              {due && <span className={due.tone === "plain" ? "" : `cw-due-${due.tone}`}>{due.text}</span>}
              {i.type === "procedural" && i.reason && <span className="cw-hint">{i.reason}</span>}
              {decided(i) && <span>{decidedLine(i, view.names, view.me)}</span>}
              {canExplain(i) && !locked && form?.id !== i.issue_id && (
                <button type="button" className="btn-link" onClick={() => setForm({ id: i.issue_id, choice: i.choice })}>
                  {i.decision_reason ? "改写明的话" : "写明怎么答"}
                </button>
              )}
              {hasEv && (
                <button
                  type="button"
                  className="btn-link"
                  aria-expanded={evOpen}
                  onClick={() =>
                    setOpenEv((s) => {
                      const n = new Set(s);
                      if (evOpen) n.delete(i.issue_id);
                      else n.add(i.issue_id);
                      return n;
                    })
                  }
                >
                  {ev > 0 ? `依据 ${ev} 处` : "看原话"} {evOpen ? "▴" : "▾"}
                </button>
              )}
              {i.type === "procedural" && !i.due?.due && i.proc && i.proc.due !== "none" && !locked && (
                <button type="button" className="btn-link" onClick={() => nav(`/matter/${encodeURIComponent(matterId)}/deadlines`)}>
                  去登记
                </button>
              )}
              {i.type !== "procedural" && !locked && !editText && (
                <span className="cw-quiet">
                  <button type="button" className="btn-link" onClick={() => setRewording({ id: i.issue_id, text: i.text })}>
                    改说法
                  </button>
                  <ConfirmButton label="删掉" className="btn-link" confirmLabel="删掉" question={`删掉“${i.text.slice(0, 40)}${i.text.length > 40 ? "…" : ""}”？它的决定一并去掉；稿子里已经写出的文字不变。`} onConfirm={() => run(() => casework.removeIssue(matterId, i.issue_id)).then(() => undefined)} />
                </span>
              )}
            </p>
            {focusView && i.type !== "court" && i.type !== "procedural" && focusPick(i)}
            {evOpen && <Evidence issue={i} docs={p.docs} onOpenDoc={p.onOpenDoc} />}
            {form?.id === i.issue_id && <ReasonForm key={form.choice} issue={i} choice={form.choice} presets={view.waive_reasons} busy={busy} onCancel={() => setForm(null)} onSave={(v) => void decide(i, form.choice, v)} />}
          </div>
          {i.type !== "court" && <div className="cw-act">{actions(i)}</div>}
        </div>
      </li>
    );
  };

  const empty = issues.length === 0;
  const start = (): void => nav(`/start/defense/${matterId}`);
  const pickedRows = opponent.filter((i) => picked.has(i.issue_id) && groupable(i));

  const oursSec = (
    <div className="cw-sec">
      <div className="section-title-row">
        <h2 className="section-title h-sub">我方可以打的点</h2>
        {ours.length === 0 && <span className="muted">还没有列出</span>}
      </div>
      {ours.length > 0 && <ul className="cw-list">{shownOurs.map(rowOf)}</ul>}
      {ours.length > shownOurs.length && (
        <button type="button" className="btn-link" onClick={() => setAllOurs(true)}>
          还有 {ours.length - shownOurs.length} 条 ▾
        </button>
      )}
      {addRow("ours", "我来加一条", "我方可以打的点")}
    </div>
  );
  return (
    <section className="cw" ref={root} aria-label="争点">
      <div className="cw-head">
        <p className="cw-count" role="status">
          {empty ? "争点清单还是空的" : countLine(counts)}
          {!locked && opponent.length > 0 && <span className="cw-keys">J、K 上下移动，1～4 选回应，A 接受建议</span>}
        </p>
        <div className="cw-head-actions">
          <button type="button" className="btn-ghost btn-sm" onClick={() => p.onSub("compare")}>
            对照对方文书
          </button>
          {!empty && (
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={busy || locked}
              onClick={() => {
                setBusy(true);
                setErr(null);
                casework
                  .issueSheet(matterId)
                  .then((r) => {
                    setNote(`已生成《${r.filename}》，在“成果”里可以下载 Word 或导出 PDF。这是内部资料，带回来的决定由你录入，并注明是谁决定的。`);
                    notifyDataChanged();
                  })
                  .catch((e) => setErr(`没有生成：${(e as Error).message}`))
                  .finally(() => setBusy(false));
              }}
            >
              导出一页
            </button>
          )}
        </div>
      </div>

      {err && (
        <div className="banner banner-red" role="alert">
          {err}
        </div>
      )}
      {note && (
        <p className="muted" role="status">
          {note}
        </p>
      )}
      {view.asked && (
        <div className="banner banner-neutral banner-inline">
          <span>
            {view.asked.to === view.me ? `${name(view.asked.by)}请你来定` : `${view.asked.by === view.me ? "你" : name(view.asked.by)}已请${name(view.asked.to)}来定`}（{fmtWhen(view.asked.at)}）{view.asked.note ? `：${view.asked.note}` : ""}
          </span>
          {!locked && (
            <button type="button" className="btn-link" disabled={busy} onClick={() => void run(() => casework.ask(matterId, { status: "done" }))}>
              {view.asked.to === view.me ? "我定完了" : "不用请了"}
            </button>
          )}
        </div>
      )}
      {drafts.map((d) => (
        <div key={d.artifact_version_id} className="banner banner-neutral banner-inline">
          <span>
            《{d.filename}》{d.open > 0 ? `还有 ${d.open} 处待定` : ""}
            {d.open > 0 && d.ready > 0 ? " · " : ""}
            {d.ready > 0 ? `已定 ${d.ready} 处待写出` : ""}
          </span>
          <button type="button" className="btn-link" onClick={() => nav(`/doc/${encodeURIComponent(d.artifact_version_id)}`)}>
            打开稿子
          </button>
          {d.ready > 0 && !locked && (
            <button
              type="button"
              className="btn-link"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setErr(null);
                casework
                  .writeDecided(d.artifact_version_id)
                  .then((r) => {
                    setNote(`AI 正在把已定的 ${r.count} 处写成正文，写好后在稿子里逐处看过才算数。`);
                    nav(`/doc/${encodeURIComponent(d.artifact_version_id)}`);
                  })
                  .catch((e) => setErr(`没有开始写：${(e as Error).message}`))
                  .finally(() => setBusy(false));
              }}
            >
              按已定的写出来
            </button>
          )}
        </div>
      ))}

      {empty && (
        <div className="cw-empty">
          <p>AI 写答辩状之前会先把对方的主张逐条列在这里，由你定怎么回应；没定的，稿里只留空，不替你写。</p>
          {!locked && (
            <div className="cw-form-actions cw-start">
              <button type="button" className="btn-primary" onClick={start}>
                开始写答辩状
              </button>
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => void run(() => casework.seedIssues(matterId, "litigation"))}>
                先列诉讼的程序性事项
              </button>
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => void run(() => casework.seedIssues(matterId, "arbitration"))}>
                先列商事仲裁的程序性事项
              </button>
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => void run(() => casework.seedIssues(matterId, "labor"))}>
                先列劳动仲裁的程序性事项
              </button>
            </div>
          )}
          {!locked && <div className="cw-add-empty">{addRow("ours", "我来加一条我方的点", "我方可以打的点")}{addRow("opponent", "我来加一条对方的主张", "对方的主张（照对方文书的说法写）")}</div>}
        </div>
      )}

      {court.length > 0 && (
        <div className="cw-sec">
          <div className="cw-sec-head">
            <h2 className="section-title h-sub">法庭归纳的争议焦点</h2>
            {ours.length + opponent.length > 0 && (
              <label className="cw-filter">
                <input type="checkbox" checked={wantFocus} onChange={(e) => setWantFocus(e.target.checked)} />
                下面按焦点重排
              </label>
            )}
          </div>
          <ul className="cw-list">{court.map(rowOf)}</ul>
          {addRow("court", "再加一条", COURT_HINT)}
        </div>
      )}

      {procedural.length > 0 && (
        <div className="cw-sec">
          <div className="cw-sec-head">
            <h2 className="section-title h-sub">程序性事项</h2>
            {frontProc.length === 0 && (
              <button type="button" className="btn-link" onClick={() => setAllProc(true)}>
                {procedural.length} 项，都没有到期日 ▾
              </button>
            )}
          </div>
          {frontProc.length > 0 && <p className="cw-lead">有期限，过期不能再提。待定不妨碍先写；快到最后时点还没定的，首页每天提醒。</p>}
          {frontProc.length > 0 && <ul className="cw-list">{frontProc.map(rowOf)}</ul>}
          {frontProc.length > 0 && procedural.length > frontProc.length && (
            <button type="button" className="btn-link" onClick={() => setAllProc(true)}>
              还有 {procedural.length - frontProc.length} 项 ▾
            </button>
          )}
        </div>
      )}

      {focusView &&
        groups.map((g, n) => {
          const first = (i: IssueRow): boolean => groups.findIndex((x) => x.items.includes(i)) === n;
          return (
            <div key={g.focus?.issue_id ?? "rest"} className="cw-sec an-focus">
              <h2 className="section-title h-sub">{g.focus ? `焦点 ${g.focus.order}：${g.focus.text}` : "还没归到焦点的"}</h2>
              {g.items.length === 0 && <p className="muted">还没有归到这里的。在下面各项里点焦点的序号。</p>}
              <ul className="cw-list">
                {g.items.map((i) =>
                  first(i) ? (
                    rowOf(i)
                  ) : (
                    <li key={i.issue_id} className="cw-item an-again">
                      {issueTag(i)} {i.text}
                      <span className="muted">（也在前面的焦点下，在那里定）</span>
                    </li>
                  ),
                )}
              </ul>
            </div>
          );
        })}

      {!empty && !focusView && ours.length > 0 && oursSec}
      {!empty && !focusView && (
        <div className="cw-sec">
          <div className="cw-sec-head">
            <h2 className="section-title h-sub">对方的主张，逐项要你定怎么回应</h2>
            {opponent.length > 0 && (
              <label className="cw-filter">
                <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} />
                只看没定的
              </label>
            )}
          </div>
          {opponent.length > 0 && !locked && (
            <p className="cw-lead">
              {teller ? (
                <>
                  正在录入 {teller} 带回来的决定，每一项都会记上是谁决定的。
                  <button type="button" className="btn-link" onClick={() => setTeller(null)}>
                    录完了
                  </button>
                </>
              ) : (
                <>
                  你点的就是你的决定。
                  {!telling ? (
                    <button type="button" className="btn-link" onClick={() => setTelling(true)}>
                      替别人录入…
                    </button>
                  ) : (
                    <>
                  先写明是谁决定的：
                  <input type="text" className="cw-teller" autoFocus aria-label="谁决定的" value={tellerDraft} maxLength={40} placeholder="例如：李律师" onChange={(e) => setTellerDraft(e.target.value)} />
                  <button type="button" className="btn-link" disabled={!tellerDraft.trim()} onClick={() => setTeller(tellerDraft.trim())}>
                    开始录入
                  </button>
                    </>
                  )}
                </>
              )}
            </p>
          )}
          {opponent.length === 0 && <p className="muted">还没有列出对方的主张。开始写答辩状时 AI 会逐条列出来，也可以自己加。</p>}
          {onlyOpen && shownOpp.length === 0 && opponent.length > 0 && <p className="muted">都定了。</p>}
          {pickedRows.length > 0 && (
            <div className="cw-group" role="toolbar" aria-label="一起定">
              <span>
                已勾 {pickedRows.length} 项（一次最多 {GROUP_MAX} 项）
              </span>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setGrouping("deny")}>
                一起定为否认…
              </button>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setGrouping("unknown")}>
                一起定为不知情…
              </button>
              <button type="button" className="btn-link" onClick={() => setPicked(new Set())}>
                取消勾选
              </button>
            </div>
          )}
          <ul className="cw-list">{shownOpp.map(rowOf)}</ul>
          <div className="cw-add-empty">
            {addRow("opponent", "补一条漏掉的主张", "对方的主张（照对方文书的说法写）")}
            {court.length === 0 && addRow("court", "录入法庭归纳的争议焦点", COURT_HINT)}
          </div>
        </div>
      )}

      {/* 我方还没有列出时放在对方主张后面：首屏先看到要回应的 */}
      {!empty && !focusView && ours.length === 0 && oursSec}

      {!empty && !locked && (
        <div className="cw-foot">
          {undecidedLine(counts) && <span className="muted">{undecidedLine(counts)}</span>}
          <span className="spacer" />
          {others.length > 0 && !view.asked && (
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setAskTo(others[0]!.user_id);
                setAskNote("");
                setAsking(true);
              }}
            >
              请同事来定…
            </button>
          )}
          <button type="button" className="btn-primary" onClick={start}>
            {undecidedLine(counts) ? "先开始写，没定的留空" : "确认并开始写"}
          </button>
        </div>
      )}

      <MatterRecord matterId={matterId} locked={locked} />

      {grouping && (
        <Modal title={`一起定为${CHOICE_TEXT[grouping]}（${pickedRows.length} 项）`} wide onClose={() => setGrouping(null)}>
          <p className="cw-lead">逐项看过依据再定。{grouping === "unknown" ? `${UNKNOWN_HINT}是我方自己的行为或亲历的事，不要答“不知情”。` : "我方材料里有书证能证实的，不要否认。"}</p>
          <ul className="cw-list">
            {pickedRows.map((i) => (
              <li key={i.issue_id} className="cw-item">
                <p className="cw-text">
                  {i.order}. {i.text} {i.advice !== grouping && <span className="pill pill-orange">{i.advice ? `AI 建议${CHOICE_TEXT[i.advice]}` : "AI 没给建议"}</span>}
                </p>
                <Evidence issue={i} docs={p.docs} onOpenDoc={p.onOpenDoc} />
              </li>
            ))}
          </ul>
          <div className="modal-actions">
            <button type="button" className="btn-ghost" onClick={() => setGrouping(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={busy || pickedRows.length === 0}
              onClick={() =>
                void run(() => casework.decide(matterId, { issue_ids: pickedRows.map((i) => i.issue_id), choice: grouping, ...told })).then((ok) => {
                  if (!ok) return;
                  setGrouping(null);
                  setPicked(new Set());
                  loadDrafts();
                })
              }
            >
              这 {pickedRows.length} 项都定为{CHOICE_TEXT[grouping]}
            </button>
          </div>
        </Modal>
      )}
      {asking && (
        <Modal title="请同事来定" onClose={() => setAsking(false)}>
          <p className="cw-lead">他的首页“等我处理的”里会出现这一项，在他自己的电脑上逐项定，记的是他本人。</p>
          <div className="field">
            <span>请谁</span>
            <Select aria-label="请谁来定" value={askTo} options={others.map((m) => ({ value: m.user_id, label: m.name ?? "同事" }))} onChange={setAskTo} />
          </div>
          <label className="field">
            <span>说一句（可不写）</span>
            <textarea rows={2} value={askNote} maxLength={200} placeholder="例如：第 3、7 项涉及是否承认欠款，请你定" onChange={(e) => setAskNote(e.target.value)} />
          </label>
          <div className="modal-actions">
            <button type="button" className="btn-ghost" onClick={() => setAsking(false)}>
              取消
            </button>
            <button type="button" className="btn-primary" disabled={busy || !askTo} onClick={() => void run(() => casework.ask(matterId, { to: askTo, status: "open", ...(askNote.trim() ? { note: askNote.trim() } : {}) })).then((ok) => ok && setAsking(false))}>
              <BusyLabel busy={busy} busyText="正在发送…">
                请他来定
              </BusyLabel>
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

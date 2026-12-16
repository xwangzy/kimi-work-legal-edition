/** 写办案要点、看改方法、改适用范围、提交到知识库的四个对话框（V55 06 §7、04 §6.1～6.3）。保存都由律师点；带案情的内核会拦，原话显示在这里。 */
import { useEffect, useId, useState } from "react";
import { learnedApi, libraryApi, type BasisType, type LearnedItem, type LibraryView, type MethodBody, type MethodDraft, type MethodItem, type PointItem, type StyleItem } from "../api-learned.ts";
import { BASIS_TEXT, canSubmitTo, DOC_TYPES, firmBlocked, LIB_SCOPE, METHOD_LIMITS, methodProblem, moveStep, whoSees, type Scope } from "../lib/learned-page.ts";
import { STANCE_OPTIONS } from "./NewMatter.tsx";
import { Icon } from "./Icons.tsx";
import { BusyLabel, ListSkeleton, LoadError } from "./Loading.tsx";
import { Modal } from "./Modal.tsx";
import { Select } from "./Select.tsx";

const msgOf = (e: unknown): string => (e as Error).message;

/** 只露出“我方是哪一方”“哪类案件”，其余折叠。 */
export function ScopeFields({ value, onChange }: { value: Scope; onChange: (s: Scope) => void }) {
  const set = (k: keyof Scope, v: string): void => {
    const { [k]: _old, ...rest } = value;
    onChange(v ? { ...rest, [k]: v } : rest);
  };
  const docs = value.doc_types ?? [];
  const more = [value.procedure, value.stage, value.region, value.client].some(Boolean) || docs.length > 0;
  const sides = value.side && !STANCE_OPTIONS.some((o) => o.value === value.side) ? [{ value: value.side, label: value.side }] : [];
  return (
    <fieldset className="lk-scope">
      <legend>什么时候用</legend>
      <div className="lk-two">
        <label className="field">
          <span>我方是哪一方</span>
          <Select aria-label="我方是哪一方" value={value.side ?? ""} options={[{ value: "", label: "不限" }, ...sides, ...STANCE_OPTIONS]} onChange={(v) => set("side", v)} />
        </label>
        <label className="field">
          <span>哪类案件</span>
          <input type="text" maxLength={60} placeholder="不限；例如 建设工程、施工" value={value.case_type ?? ""} onChange={(e) => set("case_type", e.target.value)} />
        </label>
      </div>
      <p className="lk-hint">事项名称、类型或任务说明里出现这几个字时才带上；多个词用顿号隔开，对上一个即可。</p>
      <details className="lk-more" open={more || undefined}>
        <summary>还要限定文书、程序、地域</summary>
        <div className="lk-chips" role="group" aria-label="哪些文书">
          {Object.entries(DOC_TYPES).map(([k, label]) => {
            const on = docs.includes(k);
            return (
              <button key={k} type="button" className={`chip${on ? " active" : ""}`} aria-pressed={on} onClick={() => {
                const next = on ? docs.filter((x) => x !== k) : [...docs, k];
                const { doc_types: _d, ...rest } = value;
                onChange(next.length > 0 ? { ...rest, doc_types: next } : rest);
              }}>
                {label}
              </button>
            );
          })}
        </div>
        <div className="lk-two">
          {([["procedure", "程序", "例如 二审"], ["stage", "阶段", "例如 举证"], ["region", "地域", "例如 上海"], ["client", "客户", "只给这个客户用"]] as const).map(([k, label, ph]) => (
            <label key={k} className="field">
              <span>{label}</span>
              <input type="text" maxLength={60} placeholder={ph} value={value[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
            </label>
          ))}
        </div>
      </details>
    </fieldset>
  );
}

export interface SourceMatter {
  matter_id: string;
  title: string;
}

/** 来源事项那一栏的“不来自任何在办案件”。 */
const NO_SOURCE = "none";

export function PointEditor({ item, source, sources, onClose, onSaved }: { item?: PointItem; /** 从任务页、争点记下来的：来源事项已定 */ source?: SourceMatter; /** 在列表里新建时可选来源事项 */ sources?: SourceMatter[]; onClose: () => void; onSaved: (i: PointItem) => void }) {
  const [text, setText] = useState(item?.body.text ?? "");
  const [mine, setMine] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; warn: boolean } | null>(null);
  const [type, setType] = useState<BasisType>(item?.body.basis_type ?? "judgment");
  const [basis, setBasis] = useState(item?.body.basis ?? "");
  const [scope, setScope] = useState<Scope>(item?.scope ?? {});
  const [from, setFrom] = useState(source?.matter_id ?? (sources && sources.length > 0 ? "" : NO_SOURCE));
  const [busy, setBusy] = useState<"draft" | "save" | null>(null);
  const [err, setErr] = useState("");
  const id = useId();
  const draft = async (): Promise<void> => {
    setBusy("draft");
    setErr("");
    setNote(null);
    try {
      const r = await learnedApi.draftPoint(from, text);
      if (r.rewritten) {
        setMine(text);
        setText(r.text);
      }
      if (!scope.side && r.scope.side) setScope({ ...scope, side: r.scope.side });
      setNote(r.problem ? { text: r.problem, warn: true } : { text: r.rewritten ? "已改写成一般说法，请看一遍再保存。" : "这次没有改写成（没连上 AI，或这个事项不用 AI），请自己改。", warn: !r.rewritten });
    } catch (e) {
      setErr(msgOf(e));
    } finally {
      setBusy(null);
    }
  };
  const save = async (): Promise<void> => {
    setBusy("save");
    setErr("");
    try {
      const r = await learnedApi.savePoint({ ...(item ? { item_id: item.item_id } : {}), text, basis, basis_type: type, scope, ...(item ? {} : from === NO_SOURCE ? { no_source: true } : { source_matter_id: from }) });
      onSaved(r.item);
    } catch (e) {
      setErr(msgOf(e));
      setBusy(null);
    }
  };
  return (
    <Modal title={item ? "改办案要点" : "记一条办案要点"} onClose={() => !busy && onClose()} wide>
      <div className="lk-form">
        <label className="field">
          <span>什么情况下，要怎么做</span>
          <textarea id={id} rows={4} maxLength={600} autoFocus placeholder="例如：工程款案件里，对方主张按固定价结算时，先核对变更签证有没有双方盖章" value={text} onChange={(e) => { setText(e.target.value); setNote(null); }} />
        </label>
        <p className="lk-hint">会用在别的案件里：不写当事人、金额、日期和案号。</p>
        {!item && !source && sources && sources.length > 0 && (
          <label className="field">
            <span>从哪个事项来的</span>
            <Select aria-label="来源事项" value={from} placeholder="选一个" options={[...sources.map((m) => ({ value: m.matter_id, label: m.title })), { value: NO_SOURCE, label: "不来自任何在办案件" }]} onChange={setFrom} />
            {from === NO_SOURCE && <small className="lk-hint">选了这一项，以后就不再核对谁能看、里面有没有当事人。来自某个案件的请选那个案件。</small>}
          </label>
        )}
        {!item && source && <p className="lk-hint">来自〈{source.title}〉。用到有其他人的事项前，会先核对谁不在这个事项里。</p>}
        {from && from !== NO_SOURCE && !item && (
          <div className="lk-row-actions">
            <button type="button" className="btn-ghost btn-sm" disabled={!!busy || text.trim().length < 4} aria-busy={busy === "draft"} onClick={() => void draft()}>
              <BusyLabel busy={busy === "draft"} busyText="正在改写…">让 AI 改成一般说法</BusyLabel>
            </button>
            {mine !== null && (
              <button type="button" className="btn-link" onClick={() => { setText(mine); setMine(null); setNote(null); }}>
                改回我写的
              </button>
            )}
          </div>
        )}
        {note && <p className={note.warn ? "lk-warn" : "lk-hint"} role="status">{note.text}</p>}
        <div className="lk-two lk-basis">
          <label className="field">
            <span>依据是什么</span>
            <Select aria-label="依据是什么" value={type} options={Object.entries(BASIS_TEXT).map(([value, label]) => ({ value, label }))} onChange={(v) => setType(v as BasisType)} />
          </label>
          <label className="field">
            <span>依据写在这里（可以不写）</span>
            <input type="text" maxLength={600} placeholder={type === "client" ? "客户在哪里提的" : type === "law" ? "哪部法律第几条；写进文书前照样核验" : ""} value={basis} onChange={(e) => setBasis(e.target.value)} />
          </label>
        </div>
        <ScopeFields value={scope} onChange={setScope} />
        {err && <p className="lk-err" role="alert">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-ghost" disabled={!!busy} onClick={onClose}>取消</button>
          <button type="button" className="btn-primary" disabled={!!busy || text.trim().length < 4 || (!item && !from)} aria-busy={busy === "save"} onClick={() => void save()}>
            <BusyLabel busy={busy === "save"} busyText="正在保存…">确认保存</BusyLabel>
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** 看改方法：从任务整理出来的草稿、已有方法改版都用它。 */
export function MethodEditor({ draft, item, lead, baseTitle, onClose, onSaved }: { draft: MethodDraft | (MethodBody & { scope: Scope }); item?: MethodItem; lead?: string; baseTitle?: string | null; onClose: () => void; onSaved: (i: MethodItem) => void }) {
  const [m, setM] = useState<MethodBody & { steps: MethodDraft["steps"] }>({ title: draft.title, purpose: draft.purpose, base_skill: draft.base_skill, steps: draft.steps.length > 0 ? draft.steps : [{ text: "", from: "" }], checks: draft.checks });
  const [scope, setScope] = useState<Scope>(draft.scope);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const L = METHOD_LIMITS;
  const step = (i: number, text: string): void => setM({ ...m, steps: m.steps.map((s, j) => (j === i ? { text, from: s.from && s.text !== text && !s.from.includes("你改过") ? `${s.from}，你改过` : s.from } : s)) });
  const check = (i: number, text: string): void => setM({ ...m, checks: m.checks.map((s, j) => (j === i ? text : s)) });
  const why = methodProblem(m);
  const headProblem = "problem" in draft ? draft.problem : null;
  const save = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      const body = { title: m.title, purpose: m.purpose, base_skill: m.base_skill, steps: m.steps.filter((s) => s.text.trim()).map((s) => ({ text: s.text, from: s.from })), checks: m.checks.filter((c) => c.trim()), scope };
      const src = "from_run_id" in draft ? { from_run_id: draft.from_run_id, source_matter_id: draft.source_matter_id } : {};
      onSaved((await learnedApi.saveMethod({ ...body, ...(item ? { item_id: item.item_id } : src) })).item);
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={item ? `改方法〈${item.body.title}〉` : "存成我的方法"} onClose={() => !busy && onClose()} wide>
      <div className="lk-form">
        {lead && <p className="lk-hint">{lead}</p>}
        <div className="lk-two">
          <label className="field">
            <span>名称</span>
            <input type="text" autoFocus maxLength={L.title} value={m.title} onChange={(e) => setM({ ...m, title: e.target.value })} />
          </label>
          <label className="field">
            <span>什么时候用</span>
            <input type="text" maxLength={L.purpose} value={m.purpose} onChange={(e) => setM({ ...m, purpose: e.target.value })} />
          </label>
        </div>
        <p className="lk-hint">{baseTitle ? `以内置方法〈${baseTitle}〉为底：你写的步骤优先，核验引用、交付前检查这些照旧。` : "没有用内置方法：只按你写的步骤做，核验引用、交付前检查这些照旧。"}</p>
        {headProblem && <p className="lk-warn" role="status">名称、用途或核对事项里有案情：{headProblem}</p>}
        <fieldset className="lk-steps">
          <legend>步骤</legend>
          <ol>
            {m.steps.map((s, i) => (
              <li key={i}>
                <div className="lk-step">
                  <textarea rows={2} maxLength={L.step} aria-label={`第 ${i + 1} 步`} value={s.text} onChange={(e) => step(i, e.target.value)} />
                  <span className="lk-step-tools">
                    <button type="button" className="icon-btn" aria-label={`第 ${i + 1} 步上移`} title="上移" disabled={i === 0} onClick={() => setM({ ...m, steps: moveStep(m.steps, i, -1) })}><span className="lk-up"><Icon.down /></span></button>
                    <button type="button" className="icon-btn" aria-label={`第 ${i + 1} 步下移`} title="下移" disabled={i === m.steps.length - 1} onClick={() => setM({ ...m, steps: moveStep(m.steps, i, 1) })}><Icon.down /></button>
                    <button type="button" className="icon-btn" aria-label={`删掉第 ${i + 1} 步`} title="删掉" disabled={m.steps.length === 1} onClick={() => setM({ ...m, steps: m.steps.filter((_, j) => j !== i) })}><Icon.x /></button>
                  </span>
                </div>
                {(s.from || s.problem) && (
                  <p className="lk-hint">
                    {s.from && `来自：${s.from}`}
                    {s.problem && <span className="lk-warn"> {s.problem}</span>}
                  </p>
                )}
              </li>
            ))}
          </ol>
          {m.steps.length < L.steps && <button type="button" className="btn-link" onClick={() => setM({ ...m, steps: [...m.steps, { text: "", from: "" }] })}>＋ 加一步</button>}
        </fieldset>
        <fieldset className="lk-steps">
          <legend>交付前核对</legend>
          {m.checks.map((c, i) => (
            <div key={i} className="lk-step">
              <input type="text" maxLength={200} aria-label={`核对事项 ${i + 1}`} value={c} onChange={(e) => check(i, e.target.value)} />
              <button type="button" className="icon-btn" aria-label={`删掉核对事项 ${i + 1}`} title="删掉" onClick={() => setM({ ...m, checks: m.checks.filter((_, j) => j !== i) })}><Icon.x /></button>
            </div>
          ))}
          {m.checks.length < L.checks && <button type="button" className="btn-link" onClick={() => setM({ ...m, checks: [...m.checks, ""] })}>＋ 加一项核对</button>}
        </fieldset>
        {item && <p className="lk-hint">保存后以后按新的做；已经做完的任务不变。{item.library_matter_id ? "交给知识库的那一份也不变，要更新请再提交一次。" : ""}</p>}
        {err && <p className="lk-err" role="alert">{err}</p>}
        <div className="modal-actions">
          {why && <span className="lk-hint">{why}</span>}
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" className="btn-primary" disabled={busy || !!why} aria-busy={busy} onClick={() => void save()}>
            <BusyLabel busy={busy} busyText="正在保存…">确认保存</BusyLabel>
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** 改一条写法适用在哪。 */
export function StyleScopeEditor({ item, onClose, onSaved }: { item: StyleItem; onClose: () => void; onSaved: () => void }) {
  const [scope, setScope] = useState<Scope>(item.scope);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = (): void => {
    setBusy(true);
    learnedApi
      .setStyleScope(item.item_id, scope)
      .then(onSaved)
      .catch((e) => {
        setErr(msgOf(e));
        setBusy(false);
      });
  };
  return (
    <Modal title="这条写法什么时候用" onClose={() => !busy && onClose()} wide>
      <div className="lk-form">
        <p className="lk-quote">{item.body.text}</p>
        <ScopeFields value={scope} onChange={setScope} />
        {err && <p className="lk-err" role="alert">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={save}>保存</button>
        </div>
      </div>
    </Modal>
  );
}

/** 提交到团队或本所的知识库：先说清谁会看见、谁来批准。 */
export function SubmitDialog({ item, items, libraryId, onClose, onDone }: { item?: LearnedItem; /** 在知识库里“提交一条”时从我的里挑 */ items?: LearnedItem[]; libraryId?: string; onClose: () => void; onDone: (l: LibraryView) => void }) {
  const [libs, setLibs] = useState<LibraryView[] | null>(null);
  const [lib, setLib] = useState(libraryId ?? "");
  const [pick, setPick] = useState(item?.item_id ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const load = (): void => {
    setLoadErr("");
    libraryApi
      .list()
      .then((r) => {
        const ok = r.libraries.filter(canSubmitTo);
        setLibs(ok);
        setLib((cur) => (cur && ok.some((l) => l.matter_id === cur) ? cur : (ok[0]?.matter_id ?? "")));
      })
      .catch((e) => setLoadErr(msgOf(e)));
  };
  useEffect(load, []);
  const cur = libs?.find((l) => l.matter_id === lib);
  const it = item ?? items?.find((x) => x.item_id === pick);
  const why = it && cur ? (firmBlocked(it, cur.scope) ?? (it.source_names.length > 0 ? `文字里还有来源案件的当事人（${it.source_names[0]}），先改掉` : null)) : null;
  const again = it && cur && it.library_matter_id === cur.matter_id ? "这一条以前交过，这次作为新的一版。已经有批准过的版本时，批准之前大家仍用那一版。" : "";
  const submit = async (): Promise<void> => {
    if (!cur || !it) return;
    setBusy(true);
    setErr("");
    try {
      await libraryApi.submit(cur.matter_id, it.item_id, note.trim());
      onDone(cur);
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="提交到知识库" onClose={() => !busy && onClose()} wide>
      <div className="lk-form">
        {loadErr ? (
          <LoadError what="知识库" message={loadErr} onRetry={load} />
        ) : !libs ? (
          <ListSkeleton rows={2} label="正在读取知识库" />
        ) : libs.length === 0 ? (
          <p>你还没有能提交的知识库。先在“知识库”里新建一个，或请同事把你加进去。</p>
        ) : (
          <>
            {item ? (
              <p className="lk-quote">{item.kind === "method" ? `方法〈${item.body.title}〉` : item.body.text}</p>
            ) : (
              <label className="field">
                <span>交哪一条</span>
                <Select aria-label="交哪一条" value={pick} placeholder="从你的要点和方法里选" options={(items ?? []).map((x) => ({ value: x.item_id, label: x.kind === "method" ? `方法〈${x.body.title}〉` : x.body.text, hint: x.kind === "method" ? "方法" : "办案要点" }))} onChange={setPick} />
              </label>
            )}
            <label className="field">
              <span>交到哪里</span>
              <Select aria-label="交到哪里" value={lib} options={libs.map((l) => ({ value: l.matter_id, label: `${l.name}（${LIB_SCOPE[l.scope]}）` }))} onChange={setLib} />
            </label>
            {cur && (
              <p className="lk-hint">
                {whoSees(cur)}。别人批准后才会用到大家的任务里。来源事项的名称、你和谁办的案子不会带过去。{again}
              </p>
            )}
            <label className="field">
              <span>给批准人的话（可以不写）</span>
              <input type="text" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            {why && <p className="lk-warn" role="status">{why}</p>}
          </>
        )}
        {err && <p className="lk-err" role="alert">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>取消</button>
          {libs && libs.length > 0 && (
            <button type="button" className="btn-primary" disabled={busy || !cur || !it || !!why} aria-busy={busy} onClick={() => void submit()}>
              <BusyLabel busy={busy} busyText="正在提交…">提交</BusyLabel>
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

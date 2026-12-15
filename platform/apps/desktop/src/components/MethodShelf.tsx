/** 方法页的“我的 / 团队 / 本所”（V55 R-29、R-31）：每条写明是谁的、以哪个内置方法为底；共用的在这里不能改，只能复制成自己的再改。 */
import { useCallback, useEffect, useState } from "react";
import { nav } from "../App.tsx";
import { learnedApi, libraryApi, type MethodBody, type MethodItem, type SharedMethod, type UsedIn } from "../api-learned.ts";
import { affectedText, crossCheck, DELETED_NOTE, methodStart, sourceText } from "../lib/learned-page.ts";
import { ago } from "../lib/doc-page.ts";
import { ListSkeleton, LoadError } from "./Loading.tsx";
import { MethodEditor, SubmitDialog } from "./LearnedEditors.tsx";
import { UsedList } from "../pages/Learned.tsx";

export type MethodSource = "mine" | "team" | "firm";

/** 底版升级了：任务用的就是新底版，步骤合不合适由人看。 */
const movedText = (t: string | null | undefined, v: { from: string; to: string }): string => `底版〈${t ?? "内置方法"}〉已从 ${v.from} 版更新到 ${v.to} 版，新任务按新的做。看一遍步骤还合不合适，`;

function Steps({ m, baseTitle, from }: { m: MethodBody; baseTitle?: string | null; from?: string }) {
  return (
    <div className="lk-detail">
      <ol className="lk-ol">{m.steps.map((s, i) => <li key={i}>{s.text}</li>)}</ol>
      {m.checks.length > 0 && <p className="lk-hint">交付前核对：{m.checks.join("；")}</p>}
      <p className="lk-hint">{baseTitle ? `没写到的照内置方法〈${baseTitle}〉做。` : "没有用内置方法，只按这些步骤做。"}</p>
      {from && <p className="lk-hint">{from}</p>}
    </div>
  );
}

export function MethodShelf({ source }: { source: MethodSource }) {
  const [data, setData] = useState<{ mine: MethodItem[]; shared: SharedMethod[] } | null>(null);
  const [canSubmit, setCanSubmit] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<MethodItem | null>(null);
  const [submit, setSubmit] = useState<MethodItem | null>(null);
  const [undo, setUndo] = useState<{ item: MethodItem; used: UsedIn[] } | null>(null);
  const load = useCallback(() => {
    Promise.all([learnedApi.methods(), learnedApi.list()])
      .then(([m, l]) => {
        setData(m);
        setCanSubmit(l.libraries.some((x) => x.my_role !== "viewer"));
        setErr("");
      })
      .catch((e) => setErr((e as Error).message));
  }, []);
  useEffect(load, [load]);
  const act = async (fn: () => Promise<string | void>): Promise<void> => {
    setBusy(true);
    setMsg("");
    try {
      const t = await fn();
      if (t) setMsg(t);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (err) return <LoadError what="方法" message={err} onRetry={load} />;
  if (!data) return <ListSkeleton rows={3} label="正在读取方法" />;
  const shared = data.shared.filter((m) => m.library.scope === source);
  return (
    <section className="lk-sec" aria-label={source === "mine" ? "我的方法" : source === "team" ? "团队的方法" : "本所的方法"}>
      <p className="lk-hint">
        {source === "mine" ? "你从做完的任务里存下来的，只有你自己看得到、用得上。" : `${source === "team" ? "团队" : "本所"}知识库里批准过的方法，只有库里的成员看得到。要按自己的习惯改，先复制成自己的。`}
      </p>
      {undo && (
        <div className="banner banner-gray lk-undo" role="status">
          <div>
            <p>已删掉方法〈{undo.item.body.title}〉。{DELETED_NOTE}{affectedText(undo.used)}</p>
            {undo.used.length > 0 && <UsedList used={undo.used} />}
          </div>
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void act(async () => { await learnedApi.setStatus(undo.item.item_id, undo.item.status === "paused" ? "paused" : "active"); setUndo(null); })}>撤销</button>
        </div>
      )}
      {msg && <p className="lk-msg" role="status">{msg}</p>}
      {source === "mine" ? (
        data.mine.length === 0 ? (
          <p className="lk-empty">还没有自己的方法。做完一个满意的任务，在任务页点“存成我的方法”，看过改过再保存。</p>
        ) : (
          <ul className="lk-list">
            {data.mine.map((m) => {
              const c = crossCheck(m);
              return (
                <li key={m.item_id} className={`lk-item${m.status === "paused" ? " is-off" : ""}`}>
                  <div className="lk-line">
                    <div className="lk-body">
                      <p className="lk-text">
                        {m.body.title} <span className="pill pill-gray">我的</span>
                        {m.library_matter_id && " "}
                        {m.library_matter_id && <span className="pill pill-gray">已交知识库</span>}
                      </p>
                      {m.body.purpose && <p>{m.body.purpose}</p>}
                      <p className="lk-meta">{[`${m.body.steps.length} 步`, m.base_title ? `以〈${m.base_title}〉为底` : "没有用内置方法", m.body.version > 1 ? `改过 ${m.body.version - 1} 次` : "", m.uses > 0 ? `用过 ${m.uses} 次` : "", m.status === "paused" ? "已停用" : "", `${ago(m.updated_at)}保存`].filter(Boolean).join(" · ")}</p>
                      {c.tone === "bad" && <p className="lk-warn">{c.text}</p>}
                      {m.base_moved && <p className="lk-hint">{movedText(m.base_title, m.base_moved)}在“改”里保存一次就不再提示。</p>}
                    </div>
                    <div className="lk-act">
                      {m.status === "active" && <button type="button" className="btn-ghost btn-sm" onClick={() => nav(methodStart(m.item_id))}>开始</button>}
                      <button type="button" className="btn-link" onClick={() => setEdit(m)}>改</button>
                      <button type="button" className="btn-link" disabled={busy} onClick={() => void act(async () => void (await learnedApi.setStatus(m.item_id, m.status === "active" ? "paused" : "active")))}>{m.status === "active" ? "停用" : "恢复"}</button>
                      {canSubmit && m.status === "active" && <button type="button" className="btn-link" onClick={() => setSubmit(m)}>交给知识库</button>}
                      <button type="button" className="btn-link" disabled={busy} onClick={() => void act(async () => { const r = await learnedApi.setStatus(m.item_id, "retired"); setUndo({ item: m, used: r.used_in }); })}>删</button>
                      <button type="button" className="btn-link" aria-expanded={open === m.item_id} onClick={() => setOpen(open === m.item_id ? null : m.item_id)}>{open === m.item_id ? "收起" : "看步骤"}</button>
                    </div>
                  </div>
                  {open === m.item_id && <Steps m={m.body} from={`${sourceText(m)}。${c.text}。`} {...(m.base_title ? { baseTitle: m.base_title } : {})} />}
                </li>
              );
            })}
          </ul>
        )
      ) : shared.length === 0 ? (
        <p className="lk-empty">
          这里还没有共用的方法。<button type="button" className="btn-link" onClick={() => nav("/library")}>去知识库看看</button>
        </p>
      ) : (
        <ul className="lk-list">
          {shared.map((m) => (
            <li key={m.item_id} className="lk-item">
              <div className="lk-line">
                <div className="lk-body">
                  <p className="lk-text">{m.body.title} <span className="pill pill-blue">{m.library.scope === "firm" ? "本所" : "团队"}</span></p>
                  {m.body.purpose && <p>{m.body.purpose}</p>}
                  <p className="lk-meta">{[`来自知识库〈${m.library.name}〉`, `${m.body.steps.length} 步`, m.base_title ? `以〈${m.base_title}〉为底` : "没有用内置方法"].join(" · ")}</p>
                  {m.base_moved && <p className="lk-hint">{movedText(m.base_title, m.base_moved)}需要调整的由提交人改好再交一版。</p>}
                </div>
                <div className="lk-act">
                  <button type="button" className="btn-ghost btn-sm" onClick={() => nav(methodStart(m.item_id))}>开始</button>
                  <button type="button" className="btn-link" disabled={busy} onClick={() => void act(async () => `已复制成你的方法〈${(await libraryApi.copy(m.item_id)).item.body.title}〉，在“我的”里改。`)}>复制成我的</button>
                  <button type="button" className="btn-link" aria-expanded={open === m.item_id} onClick={() => setOpen(open === m.item_id ? null : m.item_id)}>{open === m.item_id ? "收起" : "看步骤"}</button>
                </div>
              </div>
              {open === m.item_id && <Steps m={m.body} baseTitle={m.base_title} />}
            </li>
          ))}
        </ul>
      )}
      {edit && <MethodEditor item={edit} draft={{ ...edit.body, scope: edit.scope }} {...(edit.base_title ? { baseTitle: edit.base_title } : {})} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setMsg("改好了，以后按新的做。"); load(); }} />}
      {submit && <SubmitDialog item={submit} onClose={() => setSubmit(null)} onDone={(l) => { setSubmit(null); window.dispatchEvent(new Event("kwl:library")); setMsg(`已交到〈${l.name}〉，等别人批准。在“知识库”里看结果。`); load(); }} />}
    </section>
  );
}

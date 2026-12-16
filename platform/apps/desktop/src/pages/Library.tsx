/**
 * 知识库（V55 R-31、R-32；04 §6.2～6.5）：团队和本所共用的办案要点与方法。成员交上来，别人批准后才用到大家的任务里。
 * 谁能看见、谁能批准写在页头；自己交的自己批不了；停用后新任务不再用，用过它的文书列给本人看。
 */
import { useCallback, useEffect, useState } from "react";
import { nav } from "../App.tsx";
import { matterMembers, onKernelEvent, type MatterMembersView } from "../api.ts";
import { learnedApi, libraryApi, type LearnedItem, type LibraryEntry, type LibraryVersion, type LibraryView, type UsedIn } from "../api-learned.ts";
import { approverGap, BASIS_TEXT, canMust, canSubmitTo, LIB_SCOPE, libTitle, methodRows, methodStart, mySubmissions, scopeText, versionState, waitingForMe, whoSees } from "../lib/learned-page.ts";
import { ago } from "../lib/doc-page.ts";
import { memberErrorText, syncNotice, teamFaultText } from "../lib/team-matters.ts";
import { ConfirmButton } from "../components/ConfirmButton.tsx";
import { KnowledgeTabs } from "../components/KnowledgeTabs.tsx";
import { SubmitDialog } from "../components/LearnedEditors.tsx";
import { BusyLabel, ListSkeleton, LoadError } from "../components/Loading.tsx";
import { Modal } from "../components/Modal.tsx";
import { Select } from "../components/Select.tsx";
import { ColleaguePicker, useRoster } from "../components/TeamMatter.tsx";
import { useWorkspace } from "../components/WorkspaceSwitch.tsx";
import { UsedList } from "./Learned.tsx";

const ROLE: Readonly<Record<string, string>> = { owner: "负责人，可批准", issuer: "可提交、可批准", reviewer: "可提交、可批准", editor: "可提交", viewer: "只看" };

/** 一版的内容；给了上一版时标出新写的和去掉的。 */
function Content({ v, was }: { v: LibraryVersion; was?: LibraryVersion | null }) {
  let n = 0;
  // 方法的步骤编上号；去掉的、核对事项不编
  const rows = methodRows(was?.content ?? null, v.content).map((r) => ({ ...r, no: v.content.steps && r.mark !== "gone" && !r.text.startsWith("核对：") ? ++n : 0 }));
  return (
    <>
      <ul className="lk-rows">
        {rows.map((r, i) => (
          <li key={i} className={`is-${r.mark}`}>
            {r.mark !== "same" && <span className="lk-k">{r.mark === "new" ? "新写的" : "去掉的"}</span>}
            {r.no > 0 && `${r.no}. `}
            {r.mark === "gone" ? <del>{r.text}</del> : r.mark === "new" ? <ins>{r.text}</ins> : r.text}
          </li>
        ))}
      </ul>
      <p className="lk-meta">{[`什么时候用：${scopeText(v.scope) || "都带上"}`, v.content.basis_type ? BASIS_TEXT[v.content.basis_type] : ""].filter(Boolean).join(" · ")}</p>
    </>
  );
}

function CreateDialog({ onClose, onDone }: { onClose: () => void; onDone: (l: LibraryView) => void }) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"team" | "firm">("team");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = (): void => {
    setBusy(true);
    setErr("");
    libraryApi
      .create(name.trim(), scope)
      .then(onDone)
      .catch((e) => {
        setErr(teamFaultText(e));
        setBusy(false);
      });
  };
  return (
    <Modal title="新建知识库" onClose={() => !busy && onClose()}>
      <div className="lk-form">
        <label className="field">
          <span>名称</span>
          <input type="text" autoFocus maxLength={60} placeholder="例如：商事诉讼组" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div role="radiogroup" aria-label="给谁用" className="lk-radio">
          {([["team", "团队", "一个小组自己用。依据是个人判断、某地法院做法的要点也可以放。"], ["firm", "本所", "全所的规定，由本所指定的批准人来建和批准。只收有法律依据或客户要求的要点，带进任务时排在前面。"]] as const).map(([k, label, hint]) => (
            <label key={k}>
              <input type="radio" name="lk-scope" checked={scope === k} onChange={() => setScope(k)} />
              <span><b>{label}</b><small>{hint}</small></span>
            </label>
          ))}
        </div>
        <p className="lk-hint">建好后只有你自己能看见，再把同事加进来。{scope === "firm" ? "选“本所”也不会自动给全所看，同样按名单。" : ""}</p>
        {err && <p className="lk-err" role="alert">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" className="btn-primary" disabled={busy || !name.trim()} aria-busy={busy} onClick={save}><BusyLabel busy={busy} busyText="正在新建…">新建</BusyLabel></button>
        </div>
      </div>
    </Modal>
  );
}

/** 成员：谁能看、谁能交、谁能批。移出即看不到之后的内容。 */
function MembersDialog({ lib, onClose, onChanged }: { lib: LibraryView; onClose: () => void; onChanged: () => void }) {
  const roster = useRoster(true);
  const [view, setView] = useState<MatterMembersView | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const load = useCallback(() => void matterMembers.list(lib.matter_id).then(setView).catch((e) => setErr((e as Error).message)), [lib.matter_id]);
  useEffect(() => load(), [load]);
  const act = async (k: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(k);
    setErr("");
    try {
      await fn();
      setPicked([]);
      onChanged();
    } catch (e) {
      setErr(memberErrorText(e));
    } finally {
      setBusy("");
      load();
    }
  };
  const manage = !!view && view.is_owner && view.can_manage !== false;
  const sync = view ? syncNotice(view.sync) : null;
  return (
    <Modal title={`〈${lib.name}〉的成员`} onClose={onClose} wide>
      <div className="lk-form">
        {!view ? (
          err ? <LoadError what="成员" message={err} onRetry={load} /> : <ListSkeleton rows={3} label="正在读取成员" />
        ) : (
          <>
            {sync && <p className="lk-warn">{sync.text.replace("这个事项", "这个知识库")}</p>}
            <ul className="lk-list">
              {view.members.map((m) => (
                <li key={m.user_id} className="lk-item lk-member">
                  <span>{m.name ?? "同事"}{m.is_me && <span className="tag tag-gray">我</span>}{m.departed && <span className="lk-hint"> 已离开团队</span>}</span>
                  {manage && m.matter_role !== "owner" && !m.departed ? (
                    <Select aria-label={`${m.name ?? "同事"}能做什么`} value={m.matter_role} disabled={!!busy} options={["viewer", "editor", "issuer"].map((r) => ({ value: r, label: ROLE[r]! }))} onChange={(r) => void act(m.user_id, () => matterMembers.setRole(lib.matter_id, m.user_id, r as "viewer"))} />
                  ) : (
                    <span className="lk-hint">{ROLE[m.matter_role]}</span>
                  )}
                  {manage && m.matter_role !== "owner" ? <ConfirmButton label="移出" className="btn-link" question="移出后看不到之后的内容" onConfirm={() => act(m.user_id, () => matterMembers.remove(lib.matter_id, m.user_id))} disabled={!!busy} /> : <span />}
                </li>
              ))}
            </ul>
            {manage ? (
              <>
                <ColleaguePicker roster={roster} picked={picked} onPicked={setPicked} variant="dialog" exclude={view.members.map((m) => m.user_id)} foot="加进来的人先是“可提交”；要请他批准，把他改成“可提交、可批准”。" />
                {picked.length > 0 && (
                  <button type="button" className="btn-primary btn-sm" disabled={!!busy} aria-busy={busy === "add"} onClick={() => void act("add", async () => { for (const u of picked) await matterMembers.add(lib.matter_id, u, "editor"); })}>
                    <BusyLabel busy={busy === "add"} busyText="正在加…">加进来（{picked.length} 人）</BusyLabel>
                  </button>
                )}
              </>
            ) : (
              <p className="lk-hint">要加人或改权限，请找负责人。</p>
            )}
            {err && <p className="lk-err" role="alert">{err}</p>}
          </>
        )}
      </div>
    </Modal>
  );
}

/** 等我批准的一条。 */
function Pending({ lib, entry, v, busy, onDecide }: { lib: LibraryView; entry: LibraryEntry; v: LibraryVersion; busy: boolean; onDecide: (p: { action: "approve" | "reject"; must?: boolean; note?: string }) => void }) {
  const [must, setMust] = useState(entry.must);
  const [back, setBack] = useState(false);
  const [note, setNote] = useState("");
  return (
    <li className="lk-item">
      <p className="lk-text">
        {entry.type === "method" ? `方法〈${libTitle(v)}〉` : "办案要点"} <span className="pill pill-orange">{entry.current ? "改了一版" : "新提交"}</span>
      </p>
      {entry.type === "method" && v.content.purpose && <p>{v.content.purpose}</p>}
      <Content v={v} was={entry.current} />
      <p className="lk-meta">{lib.names[v.by] ?? "同事"} · {ago(v.at)}提交{v.note ? ` · 附言：${v.note}` : ""}</p>
      {v.source === null && <p className="lk-warn">提交人没有写来源案件：产品没有核对过里面有没有当事人，请看仔细。</p>}
      {back ? (
        <div className="lk-back">
          <label className="field">
            <span>退回的原因，提交人会看到</span>
            <textarea rows={2} autoFocus maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="lk-row-actions">
            <button type="button" className="btn-ghost btn-sm" disabled={busy || !note.trim()} onClick={() => onDecide({ action: "reject", note: note.trim() })}>退回</button>
            <button type="button" className="btn-link" onClick={() => setBack(false)}>不退了</button>
          </div>
        </div>
      ) : (
        <div className="lk-row-actions">
          <button type="button" className="btn-primary btn-sm" disabled={busy || (entry.must && !lib.can_must)} onClick={() => onDecide({ action: "approve", must })}>批准</button>
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => setBack(true)}>退回…</button>
          {entry.type === "point" &&
            (!lib.can_must ? (
              entry.must ? <span className="lk-hint">这一条是“必须”，新版本要由管理合伙人或其指定的合伙人批准</span> : null
            ) : canMust(v, entry.type) ? (
              <label className="lk-check"><input type="checkbox" checked={must} onChange={(e) => setMust(e.target.checked)} /> 设为必须：符合条件的任务都带上，取消不了</label>
            ) : (
              <span className="lk-hint">依据是“{BASIS_TEXT[v.content.basis_type!]}”，不能设为必须</span>
            ))}
        </div>
      )}
    </li>
  );
}

function Entry({ lib, e, busy, onDecide, onMsg }: { lib: LibraryView; e: LibraryEntry; busy: boolean; onDecide: (p: { submission?: string; action: "approve" | "retire"; must?: boolean }) => void; onMsg: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const [used, setUsed] = useState<UsedIn[] | null>(null);
  const v = e.current ?? [...e.versions].filter((x) => x.status === "approved").sort((a, b) => String(a.decided_at).localeCompare(String(b.decided_at))).at(-1) ?? e.versions.at(-1)!;
  useEffect(() => {
    if (open && !used) learnedApi.usedIn(e.entry_id).then((r) => setUsed(r.used_in)).catch(() => setUsed([]));
  }, [open, used, e.entry_id]);
  const copy = (): void => void libraryApi.copy(e.entry_id).then((r) => onMsg(`已复制成你的方法〈${r.item.body.title}〉，在“方法 · 我的”里改。`)).catch((x) => onMsg((x as Error).message));
  return (
    <li className={`lk-item${e.current ? "" : " is-off"}`}>
      <div className="lk-line">
        <div className="lk-body">
          <p className="lk-text">
            {e.type === "method" ? `方法〈${libTitle(v)}〉` : libTitle(v)} {e.must && <span className="pill pill-blue">必须</span>}
          </p>
          <p className="lk-meta">{[`什么时候用：${scopeText(v.scope) || "都带上"}`, v.content.basis_type ? BASIS_TEXT[v.content.basis_type] : "", `${lib.names[v.by] ?? "同事"}写`, v.decided_by ? `${lib.names[v.decided_by] ?? "同事"}批准` : "", e.versions.filter((x) => x.status === "approved").length > 1 ? `共 ${e.versions.filter((x) => x.status === "approved").length} 版` : ""].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="lk-act">
          {e.type === "method" && e.current && <button type="button" className="btn-ghost btn-sm" onClick={() => nav(methodStart(e.entry_id))}>开始</button>}
          {e.type === "method" && e.current && <button type="button" className="btn-link" onClick={copy}>复制成我的</button>}
          {lib.can_approve && e.current && (!e.must || lib.can_must) && <ConfirmButton label="停用" className="btn-link" danger={false} disabled={busy} question="停用后，成员的新任务不再带上它；已经写好的文书不变。以后可以改回来。" onConfirm={() => onDecide({ action: "retire", submission: e.current!.submission })} />}
          <button type="button" className="btn-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起" : "各版和用过的任务"}</button>
        </div>
      </div>
      {open && (
        <div className="lk-detail">
          <h4>各版</h4>
          <ol className="lk-versions">
            {[...e.versions].reverse().map((x, i, all) => {
              const st = versionState(e, x);
              return (
                <li key={x.submission}>
                  <p>
                    第 {e.versions.length - i} 版 <span className={`pill pill-${st.tone === "ok" ? "green" : st.tone === "bad" ? "red" : st.tone === "warn" ? "orange" : "gray"}`}>{e.retired && st.tone === "ok" ? "已停用" : st.text}</span>
                    <span className="lk-hint">{lib.names[x.by] ?? "同事"} · {ago(x.at)}{x.decided_by ? ` · ${lib.names[x.decided_by] ?? "同事"}${x.status === "approved" ? "批准" : "退回"}` : ""}{x.decided_note ? `：${x.decided_note}` : ""}</span>
                    {lib.can_approve && (!e.must || lib.can_must) && x.status === "approved" && e.current?.submission !== x.submission && (x.by === lib.me ? <span className="lk-hint">你自己写的，要由另一位批准人改回来</span> : <button type="button" className="btn-link" disabled={busy} onClick={() => onDecide({ submission: x.submission, action: "approve", must: e.must })}>改回用这一版</button>)}
                  </p>
                  <Content v={x} was={all[i + 1] ?? null} />
                </li>
              );
            })}
          </ol>
          <h4>你用过它的任务</h4>
          {used ? <UsedList used={used} /> : <ListSkeleton rows={1} label="正在读取" />}
          <p className="lk-hint">同事用在哪些文书里，他们在自己的电脑上看。</p>
        </div>
      )}
    </li>
  );
}

export function LibraryPage({ matterId }: { matterId?: string }) {
  const ws = useWorkspace();
  const [libs, setLibs] = useState<LibraryView[] | null>(null);
  const [mine, setMine] = useState<LearnedItem[]>([]);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"new" | "members" | "submit" | { again: LearnedItem } | null>(null);
  const load = useCallback(() => {
    Promise.all([libraryApi.list(), learnedApi.list()])
      .then(([l, i]) => {
        setLibs(l.libraries);
        setMine(i.items.filter((x) => x.kind !== "style" && x.status === "active"));
        setErr("");
      })
      .catch((e) => setErr((e as Error).message));
    window.dispatchEvent(new Event("kwl:library"));
  }, []);
  useEffect(() => {
    load();
    return onKernelEvent((m) => m?.type === "sync.applied" && load());
  }, [load]);
  const lib = libs?.find((l) => l.matter_id === matterId) ?? (matterId ? undefined : libs?.[0]);
  const decide = async (entry_id: string, p: { submission?: string; action: "approve" | "reject" | "retire"; must?: boolean; note?: string }, text: string): Promise<void> => {
    if (!lib) return;
    setBusy(true);
    setMsg("");
    try {
      await libraryApi.decide(lib.matter_id, { entry_id, ...p });
      setMsg(text);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
      load();
    }
  };
  const wait = lib ? waitingForMe(lib) : [];
  const sent = lib ? mySubmissions(lib) : [];
  const on = lib?.entries.filter((e) => e.current) ?? [];
  const off = lib?.entries.filter((e) => e.retired) ?? [];
  const gap = lib && lib.can_approve ? approverGap(lib) : null;
  const personal = ws.kind === "personal";
  return (
    <main className="main">
      <div className="main-wide lk-page">
        <h1 className="page-title">方法</h1>
        <KnowledgeTabs at="library" />
        <p className="lk-lead">团队和本所共用的办案要点与方法。成员交上来，另一位批准后才用到大家的任务里。只有名单里的人看得到。</p>
        {msg && <p className="lk-msg" role="status">{msg}</p>}
        {err ? (
          <LoadError what="知识库" message={err} onRetry={load} />
        ) : !libs ? (
          <ListSkeleton rows={5} label="正在读取知识库" />
        ) : libs.length === 0 ? (
          <div className="lk-empty">
            {personal ? (
              <>
                <p>个人空间只有你自己：写法、要点和方法都已经在“写法与要点”和“方法 · 我的”里。要和同事共用，请切换到团队空间。</p>
                <button type="button" className="btn-ghost btn-sm" onClick={() => nav("/connections/team")}>看团队</button>
              </>
            ) : (
              <>
                <p>还没有你能看见的知识库。建一个，把同事加进来，再把用得顺手的要点和方法交上去。</p>
                <button type="button" className="btn-primary btn-sm" onClick={() => setDialog("new")}>新建知识库</button>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="lk-bar">
              <div className="lk-chips" role="group" aria-label="选知识库">
                {libs.map((l) => (
                  <button key={l.matter_id} type="button" aria-pressed={lib === l} className={`scene-chip${lib === l ? " active" : ""}`} onClick={() => { setMsg(""); nav(`/library/${l.matter_id}`); }}>
                    {l.name}
                    <span className="mc-chip-n">{LIB_SCOPE[l.scope]}{waitingForMe(l).length > 0 ? ` · ${waitingForMe(l).length} 条等你批准` : ""}</span>
                  </button>
                ))}
              </div>
              {!personal && <button type="button" className="btn-link" onClick={() => setDialog("new")}>新建知识库</button>}
            </div>
            {!lib ? (
              <p className="lk-empty">找不到这个知识库：可能已停用，或你不在名单里。</p>
            ) : (
              <>
                <div className="lk-who">
                  <p>{whoSees(lib)}。{lib.can_approve ? "你能批准别人交的。" : lib.my_role === "viewer" ? "你只能看和用，不能提交。" : "你能提交，批准由别人来做。"}</p>
                  <span className="lk-row-actions">
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setDialog("members")}>成员</button>
                    {canSubmitTo(lib) && <button type="button" className="btn-ghost btn-sm" onClick={() => setDialog("submit")}>提交一条</button>}
                  </span>
                </div>
                {gap && <div className="banner banner-gray" role="note">{gap}</div>}
                {wait.length > 0 && (
                  <section className="lk-sec" aria-label="等你批准">
                    <h2 className="section-title">等你批准<span className="lk-count">{wait.length} 条</span></h2>
                    <ul className="lk-list">{wait.map(({ entry, version }) => <Pending key={version.submission} lib={lib} entry={entry} v={version} busy={busy} onDecide={(p) => void decide(entry.entry_id, { submission: version.submission, ...p }, p.action === "approve" ? entry.type === "method" ? "已批准，成员可以用这个方法开始任务。" : "已批准，成员的新任务会带上它。" : "已退回，提交人会看到原因。")} />)}</ul>
                  </section>
                )}
                {sent.length > 0 && (
                  <section className="lk-sec" aria-label="我交的">
                    <h2 className="section-title">我交的</h2>
                    <ul className="lk-list">
                      {sent.map(({ entry, version }) => {
                        const st = versionState(entry, version);
                        const item = mine.find((x) => x.library_item_id === entry.entry_id);
                        return (
                          <li key={version.submission} className="lk-item lk-line">
                            <div className="lk-body">
                              <p className="lk-text">{entry.type === "method" ? `方法〈${libTitle(version)}〉` : libTitle(version)} <span className={`pill pill-${st.tone === "bad" ? "red" : st.tone === "warn" ? "orange" : "gray"}`}>{st.text}</span></p>
                              <p className="lk-meta">{ago(version.at)}提交{version.decided_note ? ` · ${lib.names[version.decided_by!] ?? "同事"}退回：${version.decided_note}` : ""}</p>
                            </div>
                            <div className="lk-act">
                              {version.status !== "pending" && item && <button type="button" className="btn-link" onClick={() => nav(item.kind === "method" ? "/methods/mine" : `/learned/${item.item_id}`)}>去改</button>}
                              {version.status !== "pending" && item && <button type="button" className="btn-ghost btn-sm" onClick={() => setDialog({ again: item })}>再交一次</button>}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
                <section className="lk-sec" aria-label="大家在用的">
                  <h2 className="section-title">大家在用的{on.length > 0 && <span className="lk-count">{on.length} 条</span>}</h2>
                  {on.length === 0 ? <p className="lk-empty">还没有批准过的要点或方法。</p> : <ul className="lk-list">{on.map((e) => <Entry key={e.entry_id} lib={lib} e={e} busy={busy} onMsg={setMsg} onDecide={(p) => void decide(e.entry_id, p, p.action === "retire" ? "已停用，新任务不再带上它。点开它看看你用在了哪些文书里。" : "已改回那一版。")} />)}</ul>}
                </section>
                {off.length > 0 && (
                  <details className="lk-sec lk-more">
                    <summary>停用的 {off.length} 条</summary>
                    <ul className="lk-list">{off.map((e) => <Entry key={e.entry_id} lib={lib} e={e} busy={busy} onMsg={setMsg} onDecide={(p) => void decide(e.entry_id, p, "已重新用起来。")} />)}</ul>
                  </details>
                )}
              </>
            )}
          </>
        )}
        {dialog === "new" && <CreateDialog onClose={() => setDialog(null)} onDone={(l) => { setDialog(null); load(); nav(`/library/${l.matter_id}`); setMsg(`建好了〈${l.name}〉。接下来点“成员”把同事加进来。`); }} />}
        {dialog === "members" && lib && <MembersDialog lib={lib} onClose={() => setDialog(null)} onChanged={load} />}
        {lib && (dialog === "submit" || (dialog && typeof dialog === "object")) && <SubmitDialog {...(typeof dialog === "object" && dialog ? { item: dialog.again } : { items: mine })} libraryId={lib.matter_id} onClose={() => setDialog(null)} onDone={(l) => { setDialog(null); setMsg(`已交到〈${l.name}〉，等别人批准。`); load(); if (l.matter_id !== lib.matter_id) nav(`/library/${l.matter_id}`); }} />}
      </div>
    </main>
  );
}

/**
 * 分析台 · 要件与证明（V55 06 §6.2，04 §3.4）：每个争点要证明哪几件事、谁举证、现在有什么证据、缺什么；缺口变成“下一步”。
 * 清单来自案件类型，内容有没有律师审定照实写。状态只有五种短词，不写“已证明”，不写胜负。
 */
import { aiStopped } from "../lib/ai-block.ts";
import { useEffect, useState } from "react";
import { analysis, type Burden, type DeskIssue, type ElementRow, type ElementState, type NextStep } from "../api-analysis.ts";
import { casework } from "../api-casework.ts";
import { BURDEN_LABEL, byFocus, elementCount, elementTone, issueTag, packNote, sortIssues, STATE_HINT } from "../lib/analysis-page.ts";
import { CHOICE_TEXT } from "../lib/issues-page.ts";
import type { Desk } from "./AnalysisDesk.tsx";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { Modal } from "./Modal.tsx";
import { Select } from "./Select.tsx";

export function ElementsPanel({ desk, sub }: { desk: Desk; sub: string | null }) {
  const { view, locked, busy, matterId, run } = desk;
  const [focusView, setFocusView] = useState(false);
  const [onlyMine, setOnlyMine] = useState(false);
  const [edit, setEdit] = useState<string | null>(null);
  const [askSide, setAskSide] = useState(false);
  useEffect(() => {
    if (sub) requestAnimationFrame(() => document.getElementById(`el-${sub}`)?.scrollIntoView({ block: "center" }));
  }, [sub]);
  const issues = sortIssues(view.issues.filter((i) => i.type !== "court"));
  const court = view.issues.some((i) => i.type === "court");
  const bare = issues.filter((i) => !view.elements.some((e) => e.issue_id === i.issue_id));
  const c = view.case;
  const read = view.evidence.some((e) => e.digest);

  if (issues.length === 0)
    return (
      <div className="cw-empty an-empty">
        <p>{locked ? "还没有争点。" : "还没有争点。先在“争点”里列出双方的主张，再回来看每一项要证明什么。"}</p>
        {!locked && (
          <button type="button" className="btn-primary" onClick={() => desk.go("issues")}>
            去列争点
          </button>
        )}
      </div>
    );

  const seed = (employerIsUs?: boolean): void => {
    setAskSide(false);
    void run(
      () => analysis.seed(matterId, employerIsUs),
      (r) => `按清单列了 ${r.seeded.added} 条${r.seeded.unmatched.length > 0 ? `；${r.seeded.unmatched.length} 个争点在清单里对不上，可以自己加，或让 AI 整理` : ""}。`,
    );
  };
  const groups = focusView && court ? byFocus(view.issues, view.focus) : [{ focus: null, items: issues }];
  const block = (i: DeskIssue, key: string) => {
    const all = view.elements.filter((e) => e.issue_id === i.issue_id);
    const xs = onlyMine ? all.filter((e) => e.burden !== "them") : all;
    if (onlyMine && xs.length === 0) return null;
    return (
      <div key={key} className="an-issue">
        <h3 className="an-issue-h">
          <span className="an-tag">{issueTag(i)}</span>
          <span>{i.text}</span>
          {i.choice !== "undecided" && <span className="pill pill-gray">{CHOICE_TEXT[i.choice]}</span>}
        </h3>
        {xs.length > 0 && (
          <ul className="cw-list">
            {xs.map((e) =>
              edit === e.element_id ? (
                <li key={e.element_id} className="cw-item">
                  <Editor desk={desk} issueId={i.issue_id} cur={e} onDone={() => setEdit(null)} />
                </li>
              ) : (
                <Row key={e.element_id} e={e} desk={desk} active={sub === e.element_id} onEdit={() => setEdit(e.element_id)} />
              ),
            )}
          </ul>
        )}
        {all.length === 0 && <p className="muted an-none">还没列要件。</p>}
        {!locked &&
          (edit === `new:${key}` ? (
            <Editor desk={desk} issueId={i.issue_id} onDone={() => setEdit(null)} />
          ) : (
            <button type="button" className="btn-link" onClick={() => setEdit(`new:${key}`)}>
              我来加一条
            </button>
          ))}
      </div>
    );
  };

  return (
    <section className="cw" aria-label="要件与证明">
      <div className="facts-head">
        <div className="an-head-left">
          {court && (
            <div className="facts-tabs" role="radiogroup" aria-label="怎么排">
              {([[false, "按争点"], [true, "按法庭焦点"]] as const).map(([k, l]) => (
                <button key={l} type="button" role="radio" aria-checked={focusView === k} className={`facts-tab${focusView === k ? " on" : ""}`} onClick={() => setFocusView(k)}>
                  {l}
                </button>
              ))}
            </div>
          )}
          {view.elements.length > 0 && (
            <label className="cw-filter">
              <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
              只看我方要证明的
            </label>
          )}
        </div>
        {!locked && (
          <div className="cw-head-actions">
            {c.has_pack && bare.length > 0 && (
              <button type="button" className={view.elements.length === 0 ? "btn-primary btn-sm" : "btn-ghost btn-sm"} disabled={busy} onClick={() => (c.case_type === "labor" ? setAskSide(true) : seed())}>
                按{c.case_type_label}的清单列
              </button>
            )}
            <button type="button" className="btn-ghost btn-sm" disabled={busy || view.arranging || aiStopped(view.ai_block) || !read} title={aiStopped(view.ai_block) ? "现在不能用 AI" : read ? "对着读过的材料，把证据放到要件下，标出缺什么；你定过的不动" : "先让 AI 把材料读一遍"} onClick={desk.arrange}>
              让 AI 整理
            </button>
          </div>
        )}
      </div>
      <p className="facts-note muted">
        {view.elements.length > 0 && <>{elementCount(view.elements)}。</>}
        {c.has_pack ? packNote(c) : c.case_type ? `${c.case_type_label}还没有要件清单：可以自己加，或让 AI 按读过的材料整理。` : "先在上面选案件类型，有清单的类型可以一下列出来。"}
        {!read && !aiStopped(view.ai_block) && !locked && " 让 AI 整理之前，先让它把材料读一遍。"}
      </p>
      {groups.map((g) =>
        focusView && court ? (
          <div key={g.focus?.issue_id ?? "rest"} className="cw-sec an-focus">
            <h2 className="section-title h-sub">{g.focus ? `焦点 ${g.focus.order}：${g.focus.text}` : "还没归到焦点的"}</h2>
            {g.items.length === 0 && <p className="muted">还没有争点归到这里。到“争点”里按焦点排，逐项归。</p>}
            {g.items.map((i) => block(i, `${g.focus?.issue_id ?? "rest"}:${i.issue_id}`))}
          </div>
        ) : (
          g.items.map((i) => block(i, i.issue_id))
        ),
      )}
      <Steps desk={desk} />
      {askSide && (
        <Modal title="我方是哪一边" onClose={() => setAskSide(false)}>
          <p className="cw-lead">劳动争议里有几条依规定由用人单位举证，先定我方是哪一边，清单才知道写谁举证。</p>
          <div className="modal-actions">
            <button type="button" className="btn-link" onClick={() => seed()}>
              先不定
            </button>
            <button type="button" className="btn-ghost" onClick={() => seed(false)}>
              劳动者
            </button>
            <button type="button" className="btn-ghost" onClick={() => seed(true)}>
              用人单位
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function Row({ e, desk, active, onEdit }: { e: ElementRow; desk: Desk; active: boolean; onEdit: () => void }) {
  const { view, locked, busy, matterId } = desk;
  const docs = e.evidence.flatMap((x) => view.evidence.find((d) => d.document_version_id === x) ?? []);
  return (
    <li id={`el-${e.element_id}`} className={`cw-item${active ? " active" : ""}`}>
      <div className="cw-line">
        <div className="cw-body">
          <p className="cw-text">
            {e.text}
            <span className={`pill pill-${elementTone(e)}`} title={STATE_HINT[e.state]}>
              {view.element_labels[e.state]}
            </span>
            {e.ai && <span className="an-ai">{e.from_list ? "按清单列的" : "AI 列的"}</span>}
          </p>
          {docs.length > 0 && (
            <p className="an-docs">
              {docs.map((d) => (
                <button key={d.document_version_id} type="button" className="btn-link" onClick={() => desk.onOpenDoc(d)}>
                  {d.filename}
                </button>
              ))}
            </p>
          )}
          {e.gap && <p className="cw-quote">{e.state === "exempt" ? `不用证明：${e.gap}` : `还缺：${e.gap}`}</p>}
          <p className="cw-sub">
            <span>
              {BURDEN_LABEL[e.burden]}
              {e.burden_note ? `（${e.burden_note}）` : ""}
            </span>
            {e.basis && <span>依据：{e.basis}</span>}
            {e.usual && <span>常用证据：{e.usual}</span>}
          </p>
        </div>
        {!locked && (
          <div className="cw-act">
            <button type="button" className="btn-link" aria-label={`改“${e.text.slice(0, 20)}”`} onClick={onEdit}>
              改
            </button>
            <ConfirmButton label="删掉" className="btn-link" confirmLabel="删掉" disabled={busy} question={`删掉“${e.text.slice(0, 40)}${e.text.length > 40 ? "…" : ""}”？材料和争点不受影响。`} onConfirm={() => void desk.run(() => analysis.removeElement(matterId, e.element_id))} />
          </div>
        )}
      </div>
    </li>
  );
}

const STATES: readonly ElementState[] = ["in_hand", "contested", "weak", "none", "exempt"];

function Editor({ desk, issueId, cur, onDone }: { desk: Desk; issueId: string; cur?: ElementRow; onDone: () => void }) {
  const { view, busy, matterId } = desk;
  const [d, setD] = useState({ text: cur?.text ?? "", burden: cur?.burden ?? ("unset" as Burden), basis: cur?.basis ?? "", gap: cur?.gap ?? "", state: cur?.state ?? ("none" as ElementState), evidence: cur?.evidence ?? ([] as string[]) });
  // 勾没勾证据决定能选哪些状态：一份都没勾的只能是没有证据或不用证明
  const has = d.evidence.length > 0;
  const toggle = (id: string, on: boolean): void => {
    const evidence = on ? [...d.evidence, id] : d.evidence.filter((x) => x !== id);
    setD({ ...d, evidence, state: evidence.length === 0 && d.state !== "exempt" ? "none" : evidence.length > 0 && d.state === "none" ? "contested" : d.state });
  };
  const [order] = useState(() => [...view.evidence].sort((a, b) => Number(d.evidence.includes(b.document_version_id)) - Number(d.evidence.includes(a.document_version_id))));
  const lack = !d.text.trim() ? "请写下要证明什么" : d.state === "exempt" && !d.gap.trim() ? "写一句为什么不用证明" : null;
  const save = async (): Promise<void> => {
    const r = await desk.run(() => analysis.element(matterId, { ...(cur ? { element_id: cur.element_id } : { issue_id: issueId }), text: d.text.trim(), burden: d.burden, basis: d.basis.trim() || null, gap: d.gap.trim() || null, state: d.state, evidence: d.evidence }));
    if (r) onDone();
  };
  return (
    <div className="cw-form an-form" role="group" aria-label={cur ? "改这一条要件" : "加一条要件"}>
      <label className="field field-wide">
        <span>要证明什么</span>
        <textarea rows={2} autoFocus value={d.text} maxLength={500} onChange={(e) => setD({ ...d, text: e.target.value })} />
      </label>
      <div className="field">
        <span>谁举证</span>
        <Select aria-label="谁举证" value={d.burden} options={(["us", "them", "unset"] as const).map((b) => ({ value: b, label: BURDEN_LABEL[b]! }))} onChange={(v) => setD({ ...d, burden: v as Burden })} />
      </div>
      <label className="field">
        <span>依据（可不写）</span>
        <input type="text" value={d.basis} maxLength={300} onChange={(e) => setD({ ...d, basis: e.target.value })} />
      </label>
      <fieldset className="an-picks">
        <legend>用哪些材料证明（已勾 {d.evidence.length} 份）</legend>
        <div className="an-picks-list">
          {order.map((x) => (
            <label key={x.document_version_id} className="cw-check">
              <input type="checkbox" checked={d.evidence.includes(x.document_version_id)} onChange={(ev) => toggle(x.document_version_id, ev.target.checked)} />
              <span>
                {x.filename}
                {x.purpose && <span className="muted"> · {x.purpose}</span>}
              </span>
            </label>
          ))}
          {order.length === 0 && <p className="muted">这个事项还没有材料。</p>}
        </div>
      </fieldset>
      <div className="an-states" role="radiogroup" aria-label="现在的状态">
        {STATES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={d.state === s} className={`btn-ghost btn-sm${d.state === s ? " on" : ""}`} disabled={s !== "exempt" && (s === "none") === has} onClick={() => setD({ ...d, state: s })}>
            {view.element_labels[s]}
          </button>
        ))}
        <span className="an-hint">{STATE_HINT[d.state]}</span>
      </div>
      <label className="field field-wide">
        <span>{d.state === "exempt" ? "为什么不用证明" : "还缺什么（可不写）"}</span>
        <input type="text" value={d.gap} maxLength={500} placeholder={d.state === "exempt" ? "例如：对方在答辩状中已承认" : "例如：回单附言没写合同号，要找对账单"} onChange={(e) => setD({ ...d, gap: e.target.value })} />
      </label>
      <div className="cw-form-actions">
        {lack && <span className="muted an-left">{lack}</span>}
        <button type="button" className="btn-ghost btn-sm" onClick={onDone}>
          取消
        </button>
        <button type="button" className="btn-primary btn-sm" disabled={busy || !!lack} onClick={() => void save()}>
          保存
        </button>
      </div>
    </div>
  );
}

/** 下一步：由缺口列出来；可以记成待办，交给谁、什么时候前（写进“期限与分工”）。 */
function Steps({ desk }: { desk: Desk }) {
  const { view, locked, matterId } = desk;
  const [todos, setTodos] = useState<ReadonlySet<string>>(new Set());
  const [form, setForm] = useState<{ key: string; owner: string; due: string } | null>(null);
  const [me, setMe] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const n = view.steps.length;
  useEffect(() => {
    if (n === 0) return;
    let live = true;
    casework
      .board(matterId)
      .then((b) => {
        if (!live) return;
        setTodos(new Set(b.todos.filter((t) => t.status === "open").map((t) => t.text)));
        setMe(b.me);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [matterId, n]);
  if (n === 0) return null;
  const people = (desk.members ?? []).filter((m) => ["owner", "editor", "issuer"].includes(m.matter_role));
  const save = async (s: NextStep): Promise<void> => {
    if (!form) return;
    setBusy(true);
    setErr(null);
    try {
      const b = await casework.setTodo(matterId, { text: s.text.slice(0, 500), owner: form.owner || me || null, due: form.due || null, status: "open" });
      setTodos(new Set(b.todos.filter((t) => t.status === "open").map((t) => t.text)));
      setForm(null);
    } catch (e) {
      setErr(`没有记成：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="cw-sec">
      <h2 className="section-title h-sub">下一步（{n}）</h2>
      <p className="cw-lead">我方要证明、但没有证据或偏弱的，和没写全质证意见的。补上以后这里自动去掉。</p>
      <ul className="cw-list">
        {view.steps.map((s) => {
          const noted = todos.has(s.text.slice(0, 500));
          return (
            <li key={s.key} className="cw-item">
              <div className="cw-line">
                <div className="cw-body">
                  <p className="cw-text">{s.text}</p>
                  {s.how && <p className="cw-sub">{s.how}</p>}
                </div>
                <div className="cw-act">
                  {!locked && s.key.startsWith("cx:") && (
                    <button type="button" className="btn-link" onClick={() => desk.go("evidence", view.evidence.find((e) => `cx:${e.filename}` === s.key)?.document_version_id)}>
                      去写
                    </button>
                  )}
                  {noted ? (
                    <span className="muted">已记成待办</span>
                  ) : (
                    !locked &&
                    form?.key !== s.key && (
                      <button type="button" className="btn-link" onClick={() => setForm({ key: s.key, owner: me, due: "" })}>
                        记成待办…
                      </button>
                    )
                  )}
                </div>
              </div>
              {form?.key === s.key && (
                <div className="cw-form an-form" role="group" aria-label="记成待办">
                  {people.length > 1 && (
                    <div className="field">
                      <span>谁来做</span>
                      <Select aria-label="谁来做" value={form.owner} options={people.map((m) => ({ value: m.user_id, label: m.is_me ? "我" : (m.name ?? "同事") }))} onChange={(v) => setForm({ ...form, owner: v })} />
                    </div>
                  )}
                  <label className="field">
                    <span>什么时候前（可不填）</span>
                    <input type="date" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} />
                  </label>
                  {err && <p className="cw-need">{err}</p>}
                  <div className="cw-form-actions">
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setForm(null)}>
                      取消
                    </button>
                    <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void save(s)}>
                      记进“期限与分工”
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

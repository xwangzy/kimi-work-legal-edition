/**
 * Word 导回（V55 06 §5.3）：认出谁改了什么；说不清来由的差别逐条看过；导出之后两边都动过的段逐段选；都做完才能导入。
 */
import { useEffect, useState, type ReactNode } from "react";
import { matterMembers } from "../api.ts";
import { wordImport, type DocPage, type ImportView, type Take, type Who } from "../api-doc.ts";
import { ago, changeText, importMissing, LOOK_TEXT } from "../lib/doc-page.ts";
import { Inline } from "./DocCompare.tsx";
import { Conflicts } from "./DocConflicts.tsx";
import { Select } from "./Select.tsx";

const OTHER = "#other";
const same = (a: Who | null, b: Who | null): boolean => JSON.stringify(a) === JSON.stringify(b);

/** 成员里选一个，或写名字（不是成员的人）。 */
function WhoPick({ value, onChange, people, label, external }: { value: Who | null; onChange: (w: Who | null) => void; people: { value: string; label: string }[]; label: string; external: boolean }): ReactNode {
  const typed = external || (value !== null && "name" in value);
  return (
    <span className="doc-who">
      {!external && <Select value={value === null ? "" : "user_id" in value ? value.user_id : OTHER} placeholder="选是谁" aria-label={label} options={[...people, { value: OTHER, label: "不是本事项成员…" }]} onChange={(v) => onChange(v === OTHER ? { name: "" } : { user_id: v })} />}
      {typed && <input className="doc-who-name" value={value && "name" in value ? value.name : ""} maxLength={40} placeholder={external ? "例如：对方律师" : "写名字"} aria-label={`${label}（名字）`} onChange={(e) => onChange({ name: e.target.value })} />}
    </span>
  );
}
const filled = (w: Who | null): Who | null => (w && ("user_id" in w ? w.user_id : w.name.trim()) ? w : null);

export function DocImport({ view, page, onView, onClose, onDone }: { view: ImportView; page: DocPage; onView: (v: ImportView) => void; onClose: () => void; onDone: (id: string, note: string) => void }): ReactNode {
  const [people, setPeople] = useState<{ value: string; label: string }[]>([{ value: page.me, label: "我" }]);
  const [who, setWho] = useState<Who | null>(null);
  const [authors, setAuthors] = useState<Record<string, Who>>({});
  const [commentBy, setCommentBy] = useState<Who | null>(null);
  const [seen, setSeen] = useState<string[]>([]);
  const [picked, setPicked] = useState<Record<string, Take>>({});
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const plan = view.plan;
  useEffect(() => {
    if (!page.team) return;
    let live = true;
    matterMembers
      .list(page.matter_id)
      .then((r) => live && setPeople([{ value: page.me, label: "我" }, ...r.members.filter((m) => m.user_id !== page.me && m.name).map((m) => ({ value: m.user_id, label: m.name! }))]))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [page.matter_id, page.team, page.me]);
  // 文件里记的作者名正好是某位成员：先替律师选上，仍可改
  useEffect(() => {
    if (!plan || view.external) return;
    const at = (name: string): Who | null => {
      const m = people.find((p) => p.value !== page.me && p.label === name) ?? (page.names[page.me] === name ? people[0] : undefined);
      return m ? { user_id: m.value } : null;
    };
    const known = plan.authors.map((a) => [a, at(a.name)] as const).filter((x): x is readonly [(typeof plan.authors)[number], Who] => x[1] !== null);
    if (known.length === 0) return;
    setWho((w) => w ?? [...known].sort((x, y) => y[0].changes - x[0].changes)[0]![1]);
    setAuthors((m) => ({ ...Object.fromEntries(known.map(([a, w]) => [a.name, w])), ...m }));
  }, [plan, people, view.external, page.me, page.names]);

  const set = async (p: { base_version_id?: string; external?: boolean }): Promise<void> => {
    setBusy("set");
    setErr("");
    // 勾选先显示出来，重新比对要一两秒
    if (p.external !== undefined) onView({ ...view, external: p.external });
    try {
      onView(await wordImport.set(view.import_id, p));
      if (p.external !== undefined) {
        setWho(null);
        setAuthors({});
        setCommentBy(null);
      }
      setPicked({});
      setSeen([]);
    } catch (e) {
      onView(view);
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const missing = importMissing(view, { who: filled(who), authors, commentBy, seen, conflicts: picked });
  const apply = async (): Promise<void> => {
    const main = filled(who);
    if (!main || !plan) return;
    setBusy("apply");
    setErr("");
    try {
      const by = filled(commentBy);
      const r = await wordImport.apply(view.import_id, { options: { who: main, authors: Object.fromEntries(Object.entries(authors).filter(([, w]) => filled(w))) }, seen, conflicts: picked, ...(by ? { comment_by: by } : {}) });
      onDone(r.artifact_version_id, `已导入为新版本${plan.changes > 0 ? `：他改的 ${plan.changes} 处已标出来，逐处接受或拒绝` : ""}${r.requests > 0 ? `；${r.requests} 条意见在右侧` : ""}${r.todo > 0 ? `。有 ${r.todo} 处没能写进来，已转成意见` : ""}`);
    } catch (e) {
      setErr((e as Error).message);
      // 现在的版本刚刚变过：重新取一遍比对
      wordImport.view(view.import_id).then(onView).catch(() => {});
    } finally {
      setBusy("");
    }
  };
  const cancel = (): void => {
    void wordImport.cancel(view.import_id).catch(() => {});
    onClose();
  };
  const he = !who ? "他" : "user_id" in who ? (who.user_id === page.me ? "我（Word 里）" : (people.find((p) => p.value === who.user_id)?.label ?? "他")) : who.name.trim() || "他";
  const behind = view.base_version !== null && view.base_version < view.current_version;
  const no = (i: number | null): string => ((n) => (n ? `第 ${n} 段` : "原来的一段"))(i === null ? null : page.blocks[i]?.no);
  const marked = plan ? plan.authors.filter((a) => a.changes > 0) : [];
  const anyone = plan ? plan.changes > 0 || plan.look.length > 0 || plan.conflicts.length > 0 || plan.comments.length > 0 : false;
  return (
    <div className="doc-sub-page">
      <div className="doc-sub-head">
        <h2 className="section-title">导入修改稿</h2>
        <span className="doc-file" title={view.filename}>
          《{view.filename}》
        </span>
        {view.base_version !== null && <span className="muted">从第 {view.base_version} 版导出</span>}
      </div>
      <div className="doc-sub-body">
        {view.unlike && (
          <div className="banner banner-orange" role="alert">
            这份文件和第 {view.base_version} 版对不上多少段，可能不是这份稿子的修改稿。核对一下：选错了就取消，或换一个导出时的版本；是新材料的，取消后到事项的材料页导入。
          </div>
        )}
        {(view.needs_base || view.unlike) && (
          <section>
            {view.needs_base && <p>认不出这份文件是从哪一版导出的（可能另存过，或用别的软件转过）。选一下，才能分清哪些是他改的、哪些是你后来改的。</p>}
            <Select value={view.base_version_id ?? ""} placeholder="选导出时的版本" aria-label="导出时的版本" disabled={busy !== ""} options={view.versions.map((v) => ({ value: v.artifact_version_id, label: `第 ${v.version} 版 · ${v.by === page.me ? "我" : (view.names[v.by] ?? "同事")} · ${ago(v.at)}` }))} onChange={(v) => void set({ base_version_id: v })} />
          </section>
        )}
        {plan && (
          <>
            <section>
              <h2 className="doc-h">谁改的</h2>
              <p>
                认出修改 {plan.changes} 处、批注 {plan.comments.length} 条{plan.format_changes > 0 ? `；另有格式调整 ${plan.format_changes} 处，${plan.direct ? "已随文件保留" : "不会带进新版本"}` : ""}。
              </p>
              {!anyone && <p className="doc-warn">这份文件和导出时一样，没有改动。</p>}
              <label className="doc-check">
                <input type="checkbox" checked={view.external} disabled={busy !== ""} onChange={(e) => void set({ external: e.target.checked })} /> 来自外部（客户、对方）的回稿
                {view.external && page.team && <span className="doc-sub">先只在你这台电脑上，你看过再给同事看。</span>}
              </label>
              <div className="doc-assign">
                <span>{view.external ? "谁的回稿" : "改稿人"}</span>
                <WhoPick value={who} onChange={setWho} people={people} label={view.external ? "谁的回稿" : "改稿人"} external={view.external} />
              </div>
              {filled(who) !== null &&
                marked.length > 1 &&
                marked.map((a) => (
                  <div key={a.name} className="doc-assign">
                    <span>
                      文件里记的“{a.name}”，{a.changes} 处
                    </span>
                    <WhoPick value={authors[a.name] ?? who} onChange={(w) => setAuthors((m) => (w && !same(w, who) ? { ...m, [a.name]: w } : Object.fromEntries(Object.entries(m).filter(([k]) => k !== a.name))))} people={people} label={`“${a.name}”是谁`} external={view.external} />
                  </div>
                ))}
              {marked.length === 1 && (
                <p className="doc-sub">
                  文件里记的作者是“{marked[0]!.name}”，{marked[0]!.changes} 处。
                </p>
              )}
              {plan.comments.length > 0 && (
                <>
                  <div className="doc-assign" hidden={filled(who) === null}>
                    <span>批注 {plan.comments.length} 条，作为意见导入，提出人</span>
                    <WhoPick value={commentBy ?? who} onChange={setCommentBy} people={people} label="批注的提出人" external={view.external} />
                  </div>
                  <details className="doc-more">
                    <summary>看这 {plan.comments.length} 条批注</summary>
                    {plan.comments.map((c) => (
                      <div key={c.id} className="doc-card">
                        {c.quote && <p className="doc-card-quote">“{c.quote}”</p>}
                        <p className="doc-card-text">{c.text}</p>
                        {c.resolved && <p className="doc-card-sub">在 Word 里已标为解决，导入后记为已处理</p>}
                      </div>
                    ))}
                  </details>
                </>
              )}
            </section>
            {behind && !plan.direct && (
              <section>
                <h2 className="doc-h">导出之后，稿子在这里又改过（现在是第 {view.current_version} 版）</h2>
                <table className="doc-counts">
                  <tbody>
                    <tr>
                      <td>{he}没动过、你后来改的：保留你的</td>
                      <td>{plan.counts.mine} 段</td>
                    </tr>
                    <tr>
                      <td>只有{he}动过的：他的修改放上来，逐处接受或拒绝</td>
                      <td>{plan.counts.theirs} 段</td>
                    </tr>
                    <tr>
                      <td>两边都动过的：{plan.conflicts.length > 0 ? "下面逐段选" : "没有"}</td>
                      <td>{plan.counts.both} 段</td>
                    </tr>
                  </tbody>
                </table>
              </section>
            )}
            {plan.look.length > 0 && (
              <section>
                <h2 className="doc-h">
                  需要你看一眼的 <span>{plan.look.length - seen.length > 0 ? `还有 ${plan.look.length - seen.length} 处` : "都看过了"}</span>
                </h2>
                {plan.look.map((l) => {
                  const ok = seen.includes(l.id);
                  return (
                    <div key={l.id} className={`doc-look${ok ? " done" : ""}`}>
                      <div>
                        <b>{l.where}</b>。{LOOK_TEXT[l.kind] ?? LOOK_TEXT.unexplained}。
                        {l.before && l.after && l.kind !== "moved" ? (
                          <p className="doc-diff-text">
                            <Inline before={l.before} after={l.after} tone={view.external ? "external" : "member"} />
                          </p>
                        ) : l.before || l.after ? (
                          <p className="doc-diff-text">{l.kind === "moved" ? l.after : changeText({ kind: "edit", before: l.before, after: l.after })}</p>
                        ) : null}
                      </div>
                      <button type="button" className="btn-ghost btn-sm" aria-pressed={ok} onClick={() => setSeen((s) => (ok ? s.filter((x) => x !== l.id) : [...s, l.id]))}>
                        {ok ? "看过了 ✓" : l.kind === "untracked" ? `看过了，算作${he}的修改` : "看过了"}
                      </button>
                    </div>
                  );
                })}
              </section>
            )}
            {plan.conflicts.length > 0 && (
              <section>
                <h2 className="doc-h">
                  两边都动过的 <span>{plan.conflicts.length} 段</span>
                </h2>
                <Conflicts items={plan.conflicts} tone={view.external ? "external" : "member"} where={(c) => no(c.block)} picked={picked} onPick={(id, t) => setPicked((p) => ({ ...p, [id]: t }))} labels={{ base: "导出时的原文", theirs: `${he}改的`, mine: "我现在的", useTheirs: `用${he}的` }} />
              </section>
            )}
          </>
        )}
      </div>
      <div className="doc-foot">
        {err && (
          <p className="doc-foot-err" role="alert">
            {err}
          </p>
        )}
        <span className="doc-foot-note">{missing.length > 0 ? `还差：${missing.join("；")}` : `导入后是第 ${view.current_version + 1} 版，原来的版本都留着`}</span>
        <button type="button" className="btn-ghost" disabled={busy !== ""} onClick={cancel}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy !== "" || missing.length > 0 || !anyone} onClick={() => void apply()}>
          {busy === "apply" ? "正在导入…" : `导入为第 ${view.current_version + 1} 版`}
        </button>
      </div>
    </div>
  );
}

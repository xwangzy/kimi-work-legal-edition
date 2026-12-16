/**
 * 两人各改出了一版（V55 06 §5.5）：改的不是同一段的自动合上，同一段都改过的逐段选，叠不上的转成意见。
 * 也可以只以其中一版为准；那样会丢掉什么，先说清楚再问一次。
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { docApi, type DiffView, type DocPage, type MergeSide, type Take } from "../api-doc.ts";
import { ago, lossText, openConflicts } from "../lib/doc-page.ts";
import { Conflicts } from "./DocConflicts.tsx";
import { DiffRows } from "./DocCompare.tsx";
import { LoadError, WaitBlock } from "./Loading.tsx";
import { Modal } from "./Modal.tsx";

export function DocMerge({ page, onClose, onDone }: { page: DocPage; onClose: () => void; onDone: (id: string, note: string) => void }): ReactNode {
  const [others, setOthers] = useState<MergeSide[] | null>(null);
  const [diffs, setDiffs] = useState<Record<string, DiffView>>({});
  const [err, setErr] = useState("");
  const [n, setN] = useState(0);
  const [picked, setPicked] = useState<Record<string, Take>>({});
  const [busy, setBusy] = useState("");
  /** 除了这一版，还有几版没合 */
  const [more, setMore] = useState(0);
  const [fail, setFail] = useState("");
  /** 正在问“以哪一版为准” */
  const [choose, setChoose] = useState<string | null>(null);
  const me = page.versions.find((v) => v.artifact_version_id === page.artifact_version_id);
  useEffect(() => {
    let live = true;
    setErr("");
    setOthers(null);
    docApi
      .mergePreview(page.artifact_version_id)
      .then(async (r) => {
        if (!live) return;
        setOthers(r.others);
        setMore(r.more);
        // 双方各自改了哪些段：取舍前要说清会丢掉什么
        const ids = [page.artifact_version_id, ...r.others.map((o) => o.artifact_version_id)];
        const got = await Promise.all(ids.map((id) => docApi.diff(id).then((d) => [id, d] as const)));
        if (live) setDiffs(Object.fromEntries(got));
      })
      .catch((e) => live && setErr((e as Error).message));
    return () => {
      live = false;
    };
  }, [page.artifact_version_id, n]);

  const conflicts = useMemo(() => (others ?? []).flatMap((o) => o.conflicts.map((c) => ({ c, o }))), [others]);
  const left = openConflicts(conflicts.map((x) => x.c), picked).length;
  const auto = (others ?? []).reduce((s, o) => s + o.counts.theirs, 0);
  const todo = (others ?? []).reduce((s, o) => s + o.todo, 0);
  const next = page.versions.length + 1;
  const whoOf = (id: string): string => (id === page.artifact_version_id ? "我" : (others?.find((o) => o.artifact_version_id === id)?.by_name ?? "同事"));
  const go = async (what: string, job: () => Promise<{ artifact_version_id: string }>, note: (r: any) => string): Promise<void> => {
    setBusy(what);
    setFail("");
    try {
      const r = await job();
      onDone(r.artifact_version_id, note(r));
    } catch (e) {
      setFail((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const names = [...new Set((others ?? []).map((o) => o.by_name))].join("、");
  const base = page.versions.find((v) => v.artifact_version_id === me?.baseline_id);
  const loser = choose ? [page.artifact_version_id, ...(others ?? []).map((o) => o.artifact_version_id)].filter((x) => x !== choose) : [];
  return (
    <div className="doc-sub-page">
      <div className="doc-sub-head">
        <h2 className="section-title">合并两人的修改</h2>
        {base && <span className="muted">共同的上一版：第 {base.version} 版</span>}
        <span className="doc-sub-acts">
          <button type="button" className="btn-ghost" disabled={!!busy} onClick={onClose}>
            回到稿子
          </button>
        </span>
      </div>
      <div className="doc-sub-body">
        {err && <LoadError what="两人的修改" message={err} onRetry={() => setN((x) => x + 1)} />}
        {!others && !err && <WaitBlock title="正在比对两人的修改…" variant="inline" />}
        {others && others.length === 0 && <p className="doc-empty">现在没有要合并的版本，可能已经有人合并过了。</p>}
        {others && others.length > 0 && (
          <>
            <ul className="doc-facts">
              {auto > 0 && (
                <li>
                  只有{names}改过的 {auto} 段：会放进来，改动标成{names}的，回到稿子里逐处接受或拒绝。
                </li>
              )}
              <li>只有我改过的段：保留我的。</li>
              {conflicts.length > 0 ? <li>同一段都改过的 {conflicts.length} 段：下面逐段选。</li> : <li>没有同一段都改过的，可以直接合并。</li>}
              {more > 0 && <li>另外还有 {more} 版没合：一次合一版，这一版合完会接着提示。</li>}
              {todo > 0 && <li className="doc-warn">有 {todo} 处没法自动放进来，合并后会变成 {todo} 条意见，请手工改。</li>}
            </ul>
            {others.map((o) => {
              const d = diffs[o.artifact_version_id];
              if (!d || o.counts.theirs === 0) return null;
              const rows = d.changes.filter((r) => !o.conflicts.some((c) => (r.before && r.before === c.base) || (r.after && r.after === c.theirs)));
              if (rows.length === 0) return null;
              return (
                <details key={o.artifact_version_id} className="doc-more">
                  <summary>
                    看{o.by_name}单独改的 {rows.length} 段
                  </summary>
                  <DiffRows rows={rows} tone="member" />
                </details>
              );
            })}
            {others.map((o) =>
              o.conflicts.length === 0 ? null : (
                <section key={o.artifact_version_id}>
                  <h2 className="doc-h">
                    和{o.by_name}都改过的 <span>{o.conflicts.length} 段</span>
                  </h2>
                  <Conflicts
                    items={o.conflicts}
                    tone="member"
                    where={(c) => ((no) => (no ? `第 ${no} 段` : "原来的一段"))(c.block === null ? null : page.blocks[c.block]?.no)}
                    picked={picked}
                    onPick={(id, t) => setPicked((p) => ({ ...p, [id]: t }))}
                    labels={{ base: "共同的上一版", theirs: o.by_name, mine: "我", useTheirs: `用${o.by_name}的` }}
                  />
                </section>
              ),
            )}
          </>
        )}
      </div>
      {others && others.length > 0 && (
        <div className="doc-foot">
          {fail && (
            <p className="doc-foot-err" role="alert">
              没有合并成功：{fail} 两个版本都没有变。
            </p>
          )}
          <span className="doc-foot-note">{left > 0 ? `还有 ${left} 段没选` : `合并后是第 ${next} 版，两个旧版本都留着`}</span>
          <button type="button" className="btn-ghost" disabled={!!busy || Object.keys(diffs).length === 0} onClick={() => setChoose(page.artifact_version_id)}>
            只用其中一版…
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!!busy || left > 0}
            onClick={() => void go("merge", () => docApi.merge(page.artifact_version_id, picked, others[0]!.artifact_version_id), (r) => `已合并为第 ${next} 版${r.todo > 0 ? `。有 ${r.todo} 处没法放进来，已转成意见` : ""}`)}
          >
            {busy === "merge" ? "正在合并…" : `保存为第 ${next} 版`}
          </button>
        </div>
      )}
      {choose && others && (
        <Modal title="只用其中一版" onClose={() => setChoose(null)}>
          <div className="doc-choose" role="radiogroup" aria-label="以哪一版为准">
            {[page.artifact_version_id, ...others.map((o) => o.artifact_version_id)].map((id) => {
              const v = page.versions.find((x) => x.artifact_version_id === id);
              return (
                <label key={id}>
                  <input type="radio" name="doc-choose" checked={choose === id} onChange={() => setChoose(id)} /> 以{whoOf(id)}的版本为准（第 {v?.version} 版 · {ago(v?.at)}）
                </label>
              );
            })}
          </div>
          {loser.map((id) => (
            <p key={id} className="doc-warn">
              {lossText(whoOf(id), diffs[id]?.changes ?? [], next)}
            </p>
          ))}
          <p className="doc-sub">没选的那一版留在“版本”里，标“未采用”，随时可以打开、复制。</p>
          <div className="modal-actions">
            <button type="button" className="btn-ghost" onClick={() => setChoose(null)}>
              逐段看
            </button>
            <button type="button" className="btn-primary" disabled={!!busy} onClick={() => void go("choose", () => docApi.choose(choose, loser[0]), () => `已以${whoOf(choose)}的版本为准，现在是第 ${next} 版`)}>
              {busy === "choose" ? "正在保存…" : `仍然以${whoOf(choose)}的为准`}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

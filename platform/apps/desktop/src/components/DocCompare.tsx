/** 两版之间改了什么（V55 06 §5.4）：只列有差别的段，增删标在字上。 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { docApi, type DiffRow, type DiffView, type DocPage } from "../api-doc.ts";
import { ago, diffSummary } from "../lib/doc-page.ts";
import { charDiff } from "../lib/query-diff.ts";
import { LoadError, WaitBlock } from "./Loading.tsx";
import { Select } from "./Select.tsx";

/** 前后两段文字的增删。tone 决定颜色：谁改的就用谁的颜色。 */
export function Inline({ before, after, tone = "member" }: { before: string; after: string; tone?: "member" | "self" | "external" | "ai" }): ReactNode {
  const parts = useMemo(() => charDiff(before, after), [before, after]);
  return (
    <>
      {parts.map((x, i) => (x.kind === "same" ? <span key={i}>{x.text}</span> : <span key={i} className={`dm dm-${x.kind === "added" ? "ins" : "del"} o-${tone}`}>{x.text}</span>))}
    </>
  );
}

export function DiffRows({ rows, onGo, tone }: { rows: readonly DiffRow[]; onGo?: (key: string) => void; tone?: "member" | "self" }): ReactNode {
  return (
    <div className="doc-diff">
      {rows.map((r) => (
        <div key={`${r.key}-${r.kind}`} className="doc-diff-row">
          <div className="doc-diff-head">
            <span>{r.no !== null ? `第 ${r.no} 段` : "原来的一段"}</span>
            <span>{r.kind === "added" ? "新加的" : r.kind === "removed" ? "删掉了" : "改过"}</span>
            {onGo && r.kind !== "removed" && (
              <button type="button" className="btn-link" onClick={() => onGo(r.key)}>
                去这一段
              </button>
            )}
          </div>
          <p className="doc-diff-text">
            <Inline before={r.before} after={r.after} {...(tone ? { tone } : {})} />
          </p>
        </div>
      ))}
    </div>
  );
}

export function DocCompare({ page, from, to, onClose, onOpen, onGo }: { page: DocPage; from: string; to: string; onClose: () => void; onOpen: (id: string) => void; onGo: (id: string, key: string) => void }): ReactNode {
  const [a, setA] = useState(from);
  const [b, setB] = useState(to);
  const [v, setV] = useState<DiffView | null>(null);
  const [err, setErr] = useState("");
  const [n, setN] = useState(0);
  useEffect(() => {
    setA(from);
    setB(to);
  }, [from, to]);
  useEffect(() => {
    let live = true;
    setV(null);
    setErr("");
    docApi
      .diff(b, a)
      .then((x) => live && setV(x))
      .catch((e) => live && setErr((e as Error).message));
    return () => {
      live = false;
    };
  }, [a, b, n]);
  const opts = page.versions.map((x) => ({ value: x.artifact_version_id, label: `第 ${x.version} 版 · ${x.by === page.me ? "我" : (page.names[x.by] ?? "同事")} · ${ago(x.at)}` }));
  const target = page.versions.find((x) => x.artifact_version_id === b);
  return (
    <div className="doc-sub-page">
      <div className="doc-sub-head">
        <h2 className="section-title">比较两版</h2>
        <Select value={a} options={opts} aria-label="原来的版本" onChange={setA} />
        <span className="muted">到</span>
        <Select value={b} options={opts} aria-label="改后的版本" onChange={setB} />
        <span className="doc-sub-acts">
          {b !== page.artifact_version_id && (
            <button type="button" className="btn-ghost" onClick={() => onOpen(b)}>
              打开第 {target?.version} 版
            </button>
          )}
          <button type="button" className="btn-ghost" onClick={onClose}>
            回到稿子
          </button>
        </span>
      </div>
      <div className="doc-sub-body">
        {err && <LoadError what="两版的差别" message={err} onRetry={() => setN((x) => x + 1)} />}
        {!v && !err && <WaitBlock title="正在比较两版…" variant="inline" />}
        {v && a === b && <p className="doc-empty">选的是同一版。</p>}
        {v && a !== b && (
          <>
            <p className="doc-diff-sum">
              {diffSummary(v.changes)}。{v.changes.length === 0 ? "可能只处理了修订或改了格式。" : ""}
            </p>
            <DiffRows rows={v.changes} tone={target?.by === page.me ? "self" : "member"} onGo={(key) => onGo(b, key)} />
          </>
        )}
      </div>
    </div>
  );
}

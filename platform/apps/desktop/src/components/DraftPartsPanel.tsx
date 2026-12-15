/**
 * 起草按节交付（V55 04 §3.2、06 §3）：写好一节就能看；思路不对，停下来说怎么改，接着原来的对话重写，不从头读材料。
 * 停了没写完的，可以先存成一份草稿。
 */
import { useState } from "react";
import { casework, type DraftPartsView } from "../api-casework.ts";
import { partsHead } from "../lib/draft-parts.ts";
import { restoredPlain } from "../lib/tokens.ts";

export function DraftPartsPanel(p: {
  draft: DraftPartsView;
  matterId: string;
  runId: string;
  live: boolean;
  mine: boolean;
  /** 部分完成的用下面的“追问”接着写，这里不再给一个入口 */
  canRedirect: boolean;
  tokenMap: Map<string, string | null>;
  onRedirect: (words: string) => Promise<void>;
  onSaved: (artifactVersionId: string) => void;
}) {
  const { draft: d, live } = p;
  const [words, setWords] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const t = (s: string): string => restoredPlain(s, p.tokenMap);
  const go = async (f: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await f();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="draft-parts run-panel" aria-label="已写好的几节">
      <div className="draft-parts-head">
        <span className="draft-parts-title" role="status">{t(partsHead(d, live))}</span>
        {p.mine && p.canRedirect && words === null && <button type="button" className="btn-ghost btn-sm" onClick={() => setWords("")}>{live ? "停下，换个写法" : "换个写法接着写"}</button>}
        {p.mine && !live && <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void go(async () => p.onSaved((await casework.saveDraftParts(p.matterId, p.runId, d.title)).artifact_version_id))}>存成草稿</button>}
      </div>
      {words !== null && (
        <form
          className="draft-parts-redirect"
          onSubmit={(e) => {
            e.preventDefault();
            if (words.trim()) void go(() => p.onRedirect(words));
          }}
        >
          <textarea autoFocus aria-label="想怎么改" rows={2} maxLength={2000} placeholder="例如：先讲程序问题，再讲实体；不要承认迟延" value={words} onChange={(e) => setWords(e.target.value)} />
          <div className="draft-parts-actions">
            <span className="muted">{live ? "会停下现在这次，" : ""}接着原来的对话重写，材料不用重读。</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setWords(null)}>{live ? "继续让它写" : "取消"}</button>
            <button type="submit" className="btn-primary btn-sm" disabled={busy || !words.trim()}>{busy ? "正在处理…" : live ? "停下并重写" : "重写"}</button>
          </div>
        </form>
      )}
      {err && <p role="alert" className="activate-error">{err}</p>}
      <div className="draft-parts-body" tabIndex={0} aria-label="已写好的正文">
        {d.sections.map((s, i) => (
          <div key={i}>
            {s.heading && <h4>{t(s.heading)}</h4>}
            {s.paragraphs.map((x, j) => <p key={j}>{t(x)}</p>)}
            {s.table && (
              <table>
                <thead><tr>{s.table.columns.map((c, k) => <th key={k} scope="col">{t(c)}</th>)}</tr></thead>
                <tbody>{s.table.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{t(c)}</td>)}</tr>)}</tbody>
              </table>
            )}
          </div>
        ))}
      </div>
      {live && <p className="muted draft-parts-note">写完后合成一份 Word，到时再改、再签发。</p>}
    </section>
  );
}

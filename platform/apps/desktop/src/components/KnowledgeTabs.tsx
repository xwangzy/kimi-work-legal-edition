/** “方法”“写法与要点”“知识库”是侧栏同一个入口下的三页（V55 06 §2）。知识库上的数字是等我批准的条数。 */
import { useEffect, useState } from "react";
import { nav } from "../App.tsx";
import { libraryApi } from "../api-learned.ts";
import { onKernelEvent } from "../api.ts";
import { waitingForMe } from "../lib/learned-page.ts";

export type KnowledgeTab = "methods" | "learned" | "library";
const TABS: readonly [KnowledgeTab, string][] = [["methods", "方法"], ["learned", "写法与要点"], ["library", "知识库"]];

export function KnowledgeTabs({ at }: { at: KnowledgeTab }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const load = (): void => void libraryApi.list().then((r) => setN(r.libraries.reduce((s, l) => s + waitingForMe(l).length, 0))).catch(() => {});
    load();
    const off = onKernelEvent((m) => m?.type === "sync.applied" && load());
    window.addEventListener("kwl:library", load);
    return () => {
      off();
      window.removeEventListener("kwl:library", load);
    };
  }, []);
  return (
    <nav className="tabs tabs-line lk-tabs" aria-label="方法、写法与知识库">
      {TABS.map(([k, label]) => (
        <button key={k} type="button" className={`tab${at === k ? " active" : ""}`} aria-current={at === k ? "page" : undefined} onClick={() => nav(`/${k}`)}>
          {label}
          {k === "library" && n > 0 && <span className="lk-badge" aria-label={`${n} 条等你批准`}>{n}</span>}
        </button>
      ))}
    </nav>
  );
}

/** 做完的任务：存成我的方法、记一条办案要点（V55 R-29、C3）。AI 只整理草稿，逐项看过改过、律师点保存才算。 */
import { useState } from "react";
import { nav } from "../App.tsx";
import { learnedApi, type MethodDraft } from "../api-learned.ts";
import { methodStart } from "../lib/learned-page.ts";
import { MethodEditor, PointEditor } from "./LearnedEditors.tsx";
import { WaitBlock } from "./Loading.tsx";
import { Modal } from "./Modal.tsx";

export function RunKeep({ runId, matter, skill, skillTitle }: { runId: string; matter: { matter_id: string; title: string }; skill: string | null; skillTitle?: string | null }) {
  const [at, setAt] = useState<"point" | { since: number } | { fail: string } | { draft: MethodDraft; own: boolean } | null>(null);
  const [saved, setSaved] = useState<{ text: string; go: string; path: string } | null>(null);
  const draft = (): void => {
    const since = Date.now();
    setSaved(null);
    setAt({ since });
    // 等的时候关掉了窗口：整理结果回来也不再弹出
    const live = (cur: unknown): boolean => !!cur && typeof cur === "object" && "since" in cur && (cur as { since: number }).since === since;
    learnedApi.draftMethod(runId).then((d) => setAt((c) => (live(c) ? { draft: d, own: false } : c)), (e) => setAt((c) => (live(c) ? { fail: (e as Error).message } : c)));
  };
  const blank = (): MethodDraft => ({ title: "", purpose: "", base_skill: skill, from_run_id: runId, source_matter_id: matter.matter_id, scope: {}, steps: [], checks: [], problem: null });
  return (
    <div className="lk-keep">
      <span className="muted">以后还会用到？</span>
      <button type="button" className="btn-link" onClick={draft}>存成我的方法</button>
      <button type="button" className="btn-link" onClick={() => { setSaved(null); setAt("point"); }}>记一条办案要点</button>
      {saved && <span role="status" className="lk-hint">{saved.text}<button type="button" className="btn-link" onClick={() => nav(saved.path)}>{saved.go}</button></span>}
      {at === "point" && <PointEditor source={matter} onClose={() => setAt(null)} onSaved={(i) => { setAt(null); setSaved({ text: "记下了。", go: "去看", path: `/learned/${i.item_id}` }); }} />}
      {at && typeof at === "object" && "since" in at && (
        <Modal title="存成我的方法" onClose={() => setAt(null)}>
          <WaitBlock variant="inline" title="正在把这次的做法整理成步骤…" hint="看任务说明、你的回答和意见、你亲手改过的地方。整理完先给你看，你点保存才算。" longHint="比平时慢。可以先关掉，回头再点一次。" since={at.since} />
        </Modal>
      )}
      {at && typeof at === "object" && "fail" in at && (
        <Modal title="存成我的方法" onClose={() => setAt(null)}>
          <p role="alert">没有整理出来：{at.fail}</p>
          <div className="modal-actions">
            <button type="button" className="btn-ghost" onClick={() => setAt({ draft: blank(), own: true })}>自己写步骤</button>
            <button type="button" className="btn-primary" onClick={draft}>再试一次</button>
          </div>
        </Modal>
      )}
      {at && typeof at === "object" && "draft" in at && (
        <MethodEditor draft={at.draft} {...(skillTitle ? { baseTitle: skillTitle } : {})} lead={at.own ? "写清每一步做什么、看哪类材料、写到哪里。" : "AI 按这次任务整理的草稿，请逐条看一遍：不对的改掉，带案情的换成一般说法。"} onClose={() => setAt(null)} onSaved={(i) => { setAt(null); setSaved({ text: `已存成〈${i.body.title}〉。`, go: "用它开始", path: methodStart(i.item_id) }); }} />
      )}
    </div>
  );
}

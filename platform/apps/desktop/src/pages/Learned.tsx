/**
 * 写法与要点（V55 B3、C3；06 §7，04 §6.1）：我的写法分三档——格式的自动用、措辞的可改回、怎么判断只能由律师写成办案要点。
 * 每条都看得到从哪份文书的哪次修改学来、用过哪些任务，能停、能删、删了能撤销。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { nav } from "../App.tsx";
import { api, onKernelEvent, type Matter } from "../api.ts";
import { learnedApi, type LearnedItem, type Origin, type PointItem, type StyleItem, type UsedIn } from "../api-learned.ts";
import { affectedText, BASIS_TEXT, countText, crossCheck, DELETED_NOTE, pausedText, pointsOf, scopeText, sourceText, styleGroups, styleMeta } from "../lib/learned-page.ts";
import { ago, docHref } from "../lib/doc-page.ts";
import { Icon } from "../components/Icons.tsx";
import { KnowledgeTabs } from "../components/KnowledgeTabs.tsx";
import { PointEditor, StyleScopeEditor, SubmitDialog } from "../components/LearnedEditors.tsx";
import { ListSkeleton, LoadError } from "../components/Loading.tsx";

interface Undo {
  item: LearnedItem;
  text: string;
  used: UsedIn[];
}
type Dialog = { what: "new" } | { what: "point"; item: PointItem } | { what: "scope"; item: StyleItem } | { what: "submit"; item: LearnedItem };

export function UsedList({ used }: { used: UsedIn[] }) {
  if (used.length === 0) return <p className="lk-hint">还没有任务用过它。</p>;
  return (
    <ul className="lk-used">
      {used.map((u) => (
        <li key={u.run_id}>
          <button type="button" className="btn-link" onClick={() => nav(`/run/${u.run_id}/${u.matter_id}`)}>〈{u.matter_title}〉的任务</button>
          <span className="lk-hint">{ago(u.at)}</span>
          {u.artifacts.map((a) => (
            <button key={a.artifact_version_id} type="button" className="btn-link" onClick={() => nav(docHref(a.artifact_version_id, a.filename))}>{a.filename}</button>
          ))}
        </li>
      ))}
    </ul>
  );
}

/** 展开一条：来源、每次修改的改前改后、用过的任务、能不能用到别的事项。 */
export function ItemDetail({ item }: { item: LearnedItem }) {
  const [origins, setOrigins] = useState<Origin[] | null>(null);
  const [used, setUsed] = useState<UsedIn[] | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => {
    setErr("");
    Promise.all([item.kind === "style" ? learnedApi.origin(item.item_id) : Promise.resolve({ origins: [] as Origin[] }), learnedApi.usedIn(item.item_id)])
      .then(([o, u]) => {
        setOrigins(o.origins);
        setUsed(u.used_in);
      })
      .catch((e) => setErr((e as Error).message));
  }, [item.item_id, item.kind]);
  useEffect(load, [load]);
  if (err) return <LoadError what="来源和用过的任务" message={err} onRetry={load} />;
  if (!origins || !used) return <ListSkeleton rows={2} label="正在读取来源" />;
  const check = item.kind === "style" && item.tier === "format" ? null : crossCheck(item);
  return (
    <div className="lk-detail">
      <h4>从哪里来</h4>
      {item.kind === "style" ? (
        origins.length === 0 ? (
          <p className="lk-hint">{item.source_state === "ok" ? "当时那份文书已经不在了。" : `${sourceText(item)}。`}</p>
        ) : (
          <ul className="lk-origins">
            {origins.map((o) => (
              <li key={`${o.artifact_version_id}${o.at}`}>
                <p>
                  <button type="button" className="btn-link" disabled={!o.artifact_version_id} onClick={() => nav(docHref(o.artifact_version_id!, o.filename))}>{o.filename ?? "一份文书"}</button>
                  <span className="lk-hint">〈{o.matter_title}〉 · {ago(o.at)} · 你这样改了 {o.n} 处</span>
                </p>
                {o.edits.map((e, i) => (
                  <div key={i} className="lk-edit">
                    <p><span className="lk-k">改前</span>{e.before}</p>
                    <p><span className="lk-k">改后</span>{e.after}</p>
                  </div>
                ))}
              </li>
            ))}
          </ul>
        )
      ) : (
        <p className="lk-hint">{sourceText(item)} · {ago(item.created_at)}记下{item.kind === "point" && item.body.basis ? ` · 依据：${item.body.basis}` : ""}</p>
      )}
      {check && (
        <>
          <h4>用到别的事项之前</h4>
          <p className={check.tone === "ok" ? "lk-hint" : "lk-warn"}>{check.text}。</p>
        </>
      )}
      <h4>用过它的任务</h4>
      <UsedList used={used} />
    </div>
  );
}

function Row({ item, meta, open, focus, onToggle, children, badge }: { item: LearnedItem; meta: string; open: boolean; focus: boolean; onToggle: () => void; children: React.ReactNode; badge?: React.ReactNode }) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focus) void ref.current?.scrollIntoView({ block: "center" });
  }, [focus]);
  const warn = item.kind !== "method" && !(item.kind === "style" && item.tier === "format") ? crossCheck(item) : null;
  return (
    <li ref={ref} className={`lk-item${item.status === "paused" ? " is-off" : ""}${focus ? " is-focus" : ""}`}>
      <div className="lk-line">
        <div className="lk-body">
          <p className="lk-text">
            {item.kind === "method" ? item.body.title : item.body.text} {badge}
          </p>
          <p className="lk-meta">{meta}</p>
          {warn?.tone === "bad" && <p className="lk-warn">{warn.text}</p>}
        </div>
        <div className="lk-act">
          {children}
          <button type="button" className="btn-link" aria-expanded={open} onClick={onToggle}>{open ? "收起" : "来源"}</button>
        </div>
      </div>
      {open && <ItemDetail item={item} />}
    </li>
  );
}

export function LearnedPage({ sub }: { sub?: string }) {
  const [items, setItems] = useState<LearnedItem[] | null>(null);
  const [matters, setMatters] = useState<Matter[]>([]);
  const [hasLib, setHasLib] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const points = useRef<HTMLElement>(null);
  const load = useCallback(() => {
    learnedApi
      .list()
      .then((r) => {
        setItems(r.items);
        setHasLib(r.libraries.some((l) => l.my_role !== "viewer"));
        setErr("");
      })
      .catch((e) => setErr((e as Error).message));
  }, []);
  useEffect(() => {
    load();
    void api.listMatters().then((r) => setMatters(r.matters)).catch(() => {});
    return onKernelEvent((m) => m?.type === "sync.applied" && load());
  }, [load]);
  const ready = !!items;
  useEffect(() => {
    if (ready && sub === "points") void points.current?.scrollIntoView({ block: "start" });
  }, [ready, sub]);

  const act = async (id: string, fn: () => Promise<string | void>): Promise<void> => {
    setBusy(id);
    setMsg("");
    try {
      const t = await fn();
      if (t) setMsg(t);
      load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const set = (i: LearnedItem, status: "active" | "paused") => void act(i.item_id, async () => void (await learnedApi.setStatus(i.item_id, status)));
  const remove = (i: LearnedItem) =>
    void act(i.item_id, async () => {
      const r = await learnedApi.setStatus(i.item_id, "retired");
      setUndo({ item: i, text: i.kind === "method" ? i.body.title : i.body.text, used: r.used_in });
      if (open === i.item_id) setOpen(null);
    });
  const restore = (u: Undo) =>
    void act(u.item.item_id, async () => {
      await learnedApi.setStatus(u.item.item_id, u.item.status === "paused" ? "paused" : "active");
      setUndo(null);
    });

  const g = styleGroups(items ?? []);
  const all = [...g.format, ...g.wording];
  const pts = pointsOf(items ?? []);
  const on = all.some((i) => i.status === "active");
  const allPaused = all.some((i) => i.status === "paused" && i.pause_reason === "全部暂停");
  const rowProps = (i: LearnedItem) => ({ item: i, open: open === i.item_id, focus: sub === i.item_id, onToggle: () => setOpen((c) => (c === i.item_id ? null : i.item_id)) });
  const styleRow = (i: StyleItem) => (
    <Row key={i.item_id} {...rowProps(i)} meta={i.status === "paused" ? `${pausedText(i.pause_reason)} · ${styleMeta(i)}` : styleMeta(i)}>
      <button type="button" className="btn-link" disabled={!!busy} onClick={() => set(i, i.status === "active" ? "paused" : "active")}>{i.status === "active" ? "暂停" : "恢复"}</button>
      {i.tier === "wording" && <button type="button" className="btn-link" onClick={() => setDialog({ what: "scope", item: i })}>改范围</button>}
      <button type="button" className="btn-link" disabled={!!busy} onClick={() => remove(i)}>删</button>
    </Row>
  );
  const done = (text: string): void => {
    setDialog(null);
    setMsg(text);
    load();
  };

  return (
    <main className="main">
      <div className="main-wide lk-page">
        <h1 className="page-title">方法</h1>
        <KnowledgeTabs at="learned" />
        <p className="lk-lead">你在稿子里亲手改的写法会记在这里，下次写的时候带上。接受 AI 的修改、从 Word 导回和贴进来的文字不算。清单存在这台电脑上，只有你自己看得到；用到时随任务发给 AI（姓名等先换成代号），团队事项的签发人看得到这一稿带了哪几条。</p>
        {undo && (
          <div className="banner banner-gray lk-undo" role="status">
            <div>
              <p>已删掉：{undo.text.replace(/[。；]$/, "")}。{DELETED_NOTE}{affectedText(undo.used)}</p>
              {undo.used.length > 0 && <UsedList used={undo.used} />}
            </div>
            <span className="lk-undo-act">
              <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => restore(undo)}>撤销</button>
              <button type="button" className="icon-btn" aria-label="关掉这条提示" onClick={() => setUndo(null)}><Icon.x /></button>
            </span>
          </div>
        )}
        {msg && <p className="lk-msg" role="status">{msg}</p>}
        {err ? (
          <LoadError what="写法与要点" message={err} onRetry={load} />
        ) : !items ? (
          <ListSkeleton rows={5} label="正在读取写法与要点" />
        ) : (
          <>
            {g.asks.length > 0 && (
              <section className="lk-sec" aria-label="要你定的措辞">
                <div className="lk-sec-head">
                  <h2 className="section-title">这几处改法，以后都这样吗</h2>
                </div>
                <p className="lk-hint">你在同一处反复这样改过。没定之前哪个任务都不会用。</p>
                <ul className="lk-list">
                  {g.asks.map((i) => (
                    <Row key={i.item_id} {...rowProps(i)} meta={`${sourceText(i)} · ${scopeText(i.scope) || "各类文书"}`}>
                      <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => void act(i.item_id, async () => (await learnedApi.keepStyle(i.item_id, false), "记下了，以后都这样写。"))}>以后都这样</button>
                      {i.source_state === "ok" && <button type="button" className="btn-link" disabled={!!busy} onClick={() => void act(i.item_id, async () => (await learnedApi.keepStyle(i.item_id, true), `已记为〈${i.source_title!.title}〉的本案指示，只在这个事项里生效；在那个事项的概览里可以撤销。`))}>只用于那个案子</button>}
                      <button type="button" className="btn-link" disabled={!!busy} onClick={() => void act(i.item_id, async () => (await learnedApi.setStatus(i.item_id, "retired"), "好，不再提这一处。"))}>不要</button>
                    </Row>
                  ))}
                </ul>
              </section>
            )}
            <section className="lk-sec" aria-label="我的写法">
              <div className="lk-sec-head">
                <h2 className="section-title">
                  我的写法{all.length > 0 && <span className="lk-count">{countText(all)}</span>}
                </h2>
                {on && <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => void act("all", async () => `已暂停 ${(await learnedApi.pauseStyles(true)).changed} 条写法，新任务都不带；点“全部恢复”接着用。`)}>全部暂停</button>}
                {!on && allPaused && <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => void act("all", async () => `已恢复 ${(await learnedApi.pauseStyles(false)).changed} 条写法。`)}>全部恢复</button>}
              </div>
              {all.length === 0 && <p className="lk-empty">还没有学到写法。在成果页直接改 AI 写的稿子，同样的改法出现两次，就会记在这里。</p>}
              {g.format.length > 0 && (
                <>
                  <h3 className="lk-tier">格式 <span>条款号、日期、金额怎么写；同样改过两次就自动用</span></h3>
                  <ul className="lk-list">{g.format.map(styleRow)}</ul>
                </>
              )}
              {g.wording.length > 0 && (
                <>
                  <h3 className="lk-tier">措辞 <span>你点过“以后都这样”的；被你改回两次会自动停</span></h3>
                  <ul className="lk-list">{g.wording.map(styleRow)}</ul>
                </>
              )}
            </section>
            <section className="lk-sec" aria-label="办案要点" ref={points}>
              <div className="lk-sec-head">
                <h2 className="section-title">
                  办案要点{pts.length > 0 && <span className="lk-count">{countText(pts)}</span>}
                </h2>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setDialog({ what: "new" })}>记一条</button>
              </div>
              <p className="lk-hint">怎么判断、怎么应对，不会自动学，只有你写下并确认的才算。承认、数额、当事人这些改动也只留在原来的案子里。</p>
              {pts.length === 0 ? (
                <p className="lk-empty">还没有办案要点。办完一件事觉得“下次也该这样”，就记一条；也可以在做完的任务页上记。</p>
              ) : (
                <ul className="lk-list">
                  {pts.map((i) => (
                    <Row key={i.item_id} {...rowProps(i)} meta={[`什么时候用：${scopeText(i.scope) || "都带上"}`, BASIS_TEXT[i.body.basis_type], i.uses > 0 ? `用过 ${i.uses} 次` : "还没用过", i.status === "paused" ? "已暂停" : ""].filter(Boolean).join(" · ")} badge={i.library_matter_id ? <span className="pill pill-gray">已交知识库</span> : undefined}>
                      <button type="button" className="btn-link" onClick={() => setDialog({ what: "point", item: i })}>改</button>
                      <button type="button" className="btn-link" disabled={!!busy} onClick={() => set(i, i.status === "active" ? "paused" : "active")}>{i.status === "active" ? "暂停" : "恢复"}</button>
                      {hasLib && i.status === "active" && <button type="button" className="btn-link" onClick={() => setDialog({ what: "submit", item: i })}>交给知识库</button>}
                      <button type="button" className="btn-link" disabled={!!busy} onClick={() => remove(i)}>删</button>
                    </Row>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
        {dialog?.what === "new" && <PointEditor sources={matters.map((m) => ({ matter_id: m.matter_id, title: m.title }))} onClose={() => setDialog(null)} onSaved={() => done("记下了，符合条件的新任务会带上。")} />}
        {dialog?.what === "point" && <PointEditor item={dialog.item} onClose={() => setDialog(null)} onSaved={() => done("改好了，以后按新的用。")} />}
        {dialog?.what === "scope" && <StyleScopeEditor item={dialog.item} onClose={() => setDialog(null)} onSaved={() => done("改好了。")} />}
        {dialog?.what === "submit" && <SubmitDialog item={dialog.item} onClose={() => setDialog(null)} onDone={(l) => { window.dispatchEvent(new Event("kwl:library")); done(`已交到〈${l.name}〉，等别人批准。在“知识库”里看结果。`); }} />}
      </div>
    </main>
  );
}

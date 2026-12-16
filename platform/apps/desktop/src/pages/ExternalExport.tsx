/**
 * 导出页（V55 06 §5.6）：#/export/<成果>。内部版直接下载，带“AI 辅助 · 内部稿”标识；对外版要先处理完修改、签发、过导出检查，
 * 再选干净稿或带修订痕迹。预览看到的就是将要导出的那个文件。
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "../api.ts";
import { casework, type ExternalForm, type ExternalView } from "../api-casework.ts";
import { nav } from "../App.tsx";
import { Breadcrumb } from "../components/Breadcrumb.tsx";
import { BusyLabel, ListSkeleton, LoadError } from "../components/Loading.tsx";
import { Modal } from "../components/Modal.tsx";
import { SafePreview } from "../components/SafePreview.tsx";
import { Select } from "../components/Select.tsx";
import { notifyDataChanged, onDataChanged } from "../lib/events.ts";
import { fmtTime, fmtWhen } from "../lib/labels.ts";
import { OUTSIDE_CHOICES } from "../lib/work-time-view.ts";
import { baselineWarning, checkLine, docPath, issuesPath, pendingText, pendingTotal, signoffPath } from "../lib/signoff-page.ts";

interface Seen {
  filename: string;
  html: string;
  properties: { name: string; value: string }[];
  unmarked: string[];
}

export function ExternalExportPage({ artifactId }: { artifactId: string }) {
  const [view, setView] = useState<ExternalView | null>(null);
  const [matterId, setMatterId] = useState("");
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [kind, setKind] = useState<"external" | "internal">("external");
  const [form, setForm] = useState<ExternalForm>("clean");
  const [baseline, setBaseline] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [seen, setSeen] = useState<Seen | null>(null);
  const [exported, setExported] = useState(false);
  const [label, setLabel] = useState(true);
  /** 首部称谓与登记的地位对不上、写法其实没错时的理由；null = 没有打开 */
  const [partiesNote, setPartiesNote] = useState<string | null>(null);
  const [outside, setOutside] = useState<number | null>(null);

  const load = useCallback(() => {
    casework
      .external(artifactId)
      .then((v) => {
        setView(v);
        setLoadErr(null);
        setBaseline((b) => b ?? v.default_baseline ?? v.baselines[0]?.artifact_version_id ?? null);
      })
      .catch((e) => setLoadErr((e as Error).message));
    api
      .completeness(artifactId)
      .then((d: any) => setMatterId(d.matter_id ?? ""))
      .catch(() => {});
  }, [artifactId]);
  useEffect(load, [load]);
  useEffect(() => onDataChanged(load), [load]);

  if (loadErr && !view)
    return (
      <main className="main">
        <div className="main-wide">
          <LoadError what="导出页" message={loadErr} onRetry={load} />
        </div>
      </main>
    );
  if (!view)
    return (
      <main className="main">
        <div className="main-wide">
          <ListSkeleton rows={6} label="正在载入导出页" />
        </div>
      </main>
    );

  const total = pendingTotal(view.pending);
  const title = view.filename.replace(/(-\d{8})?\.docx$/i, "");
  const name = (u: string): string => view.names[u] ?? "同事";
  const warn = form === "redline" ? baselineWarning(view, baseline) : null;
  const noAuthor = form === "redline" && !view.author;
  const noBase = form === "redline" && view.baselines.length === 0;
  // 标识日志用不了的时候，末页那一行只能带着
  const withLabel = label || !view.label_optional;
  // 只差“当事人地位”这一项时，签发律师写明理由可以照样导出
  const failed = view.checks.filter((c) => c.state === "fail");
  const onlyParties = !!view.signed && failed.length === 1 && failed[0]!.key === "parties" && !!view.blocked?.startsWith(failed[0]!.label);
  const noteText = onlyParties && partiesNote !== null && [...partiesNote.trim()].length >= 4 ? partiesNote.trim() : null;
  const blocked = onlyParties && noteText ? null : view.blocked;
  const ready = !blocked && !noAuthor && !noBase;
  const run = async (k: string, f: () => Promise<void>): Promise<void> => {
    setBusy(k);
    setErr(null);
    setNote(null);
    try {
      await f();
    } catch (e) {
      setErr(k === "preview" ? `没有生成预览：${(e as Error).message}。稿子没有变化。` : `没有导出成功：${(e as Error).message}。稿子没有变化。`);
    } finally {
      setBusy(null);
    }
  };
  const preview = (): void =>
    void run("preview", async () => {
      const r = await casework.previewExternal(artifactId, form, baseline, withLabel, noteText);
      setSeen({ filename: r.filename, html: r.html ?? "", properties: r.properties ?? [], unmarked: r.unmarked });
    });
  const doExport = (): void =>
    void run("export", async () => {
      const r = await casework.exportExternal(artifactId, form, baseline, view.filename, withLabel, noteText);
      if (!r) return;
      setSeen(null);
      setExported(true);
      setNote(`已导出《${r.filename}》。${r.unmarked.length > 0 ? `${r.unmarked.length} 处格式变动没能显示成修订，导出前已按新稿处理。` : ""}导出已留记录。`);
      notifyDataChanged();
      load();
    });
  const internal = (): void =>
    void run("internal", async () => {
      const ok = await api.downloadArtifact(artifactId, view.filename.replace(/\.docx$/i, "（内部稿）.docx"));
      if (!ok) return;
      await api.deliver({ artifact_version_id: artifactId, action: "download" }).catch(() => undefined);
      setNote("已保存内部版，页眉带“AI 辅助 · 内部稿”。下载已留记录。");
    });
  const saveOutside = (m: number): void => {
    if (!Number.isInteger(m) || m < 0 || m > 6000) return setErr("分钟数填 0 到 6000 的整数。");
    api.metricsOutside(artifactId, m).then(() => setOutside(m)).catch((e) => setErr(`没有记下：${(e as Error).message}`));
  };
  const send = (): void =>
    void run("send", async () => {
      await api.deliver({ artifact_version_id: artifactId, action: "external_send" });
      setNote("已登记为已发出。");
      notifyDataChanged();
      load();
    });

  return (
    <main className="main">
      <div className="main-wide cw so-page">
        <Breadcrumb items={[{ label: "成果", href: "/deliverables" }, { label: title, href: docPath(artifactId) }, { label: "导出" }]} />
        <div className="page-head">
          <h1 className="page-title">导出 · {title}</h1>
          <div className="page-head-actions">
            <span className="muted">第 {view.version} 版</span>
            <button type="button" className="btn-ghost" onClick={() => nav(docPath(artifactId))}>
              打开稿子
            </button>
          </div>
        </div>
        {err && (
          <div className="banner banner-red banner-inline" role="alert">
            <span>{err}</span>
            <button type="button" className="btn-link" onClick={() => (setErr(null), load())}>
              重试
            </button>
          </div>
        )}
        {note && (
          <div className="banner banner-green banner-inline" role="status">
            <span>{note}</span>
            {exported && view.status === "approved" && (
              <button type="button" className="btn-link" disabled={!!busy} onClick={send}>
                发给对方后，点这里登记已发出
              </button>
            )}
          </div>
        )}
        {exported && (
          <div className="ex-outside" role="group" aria-label="产品外的时间">
            <span>这份文书在 Word 等别处还花了多久？（可不填，只记在这台电脑上）</span>
            {OUTSIDE_CHOICES.map((m) => (
              <button key={m} type="button" className={outside === m ? "btn-primary btn-sm" : "btn-ghost btn-sm"} aria-pressed={outside === m} onClick={() => saveOutside(m)}>
                {m === 0 ? "没有" : `${m} 分钟`}
              </button>
            ))}
            <input type="number" min={0} max={6000} step={5} aria-label="自己填分钟数" placeholder="分钟" onKeyDown={(e) => e.key === "Enter" && e.currentTarget.value !== "" && saveOutside(Number(e.currentTarget.value))} onBlur={(e) => e.currentTarget.value !== "" && saveOutside(Number(e.currentTarget.value))} />
            {outside !== null && <span className="muted" role="status">已记下 {outside} 分钟</span>}
          </div>
        )}

        <div className="ex-kind" role="radiogroup" aria-label="导出哪一种">
          <label className={`ex-opt${kind === "internal" ? " on" : ""}`}>
            <input type="radio" name="ex-kind" checked={kind === "internal"} onChange={() => setKind("internal")} />
            <span>
              <b>内部版</b>
              <span className="muted">保留全部修改与批注，AI 的修改在 Word 里显示为修订，作者写“AI 建议”；页眉带“AI 辅助 · 内部稿”。给自己和同事看。</span>
            </span>
          </label>
          <label className={`ex-opt${kind === "external" ? " on" : ""}`}>
            <input type="radio" name="ex-kind" checked={kind === "external"} onChange={() => setKind("external")} />
            <span>
              <b>对外版</b>
              <span className="muted">给对方、客户或法院。修改都处理完、签发过、通过检查才能导出；不带批注和内部标记。</span>
            </span>
          </label>
        </div>

        {kind === "internal" && (
          <section className="cw-sec">
            <p>内部版不经过对外版的检查。对外发出请回到这里导出对外版。</p>
            <div className="cw-form-actions cw-start">
              <button type="button" className="btn-primary" disabled={!!busy} onClick={internal}>
                <BusyLabel busy={busy === "internal"} busyText="正在保存…">
                  下载内部版
                </BusyLabel>
              </button>
            </div>
          </section>
        )}

        {kind === "external" && (
          <>
            <section className="cw-sec">
              <h2 className="section-title h-sub">导出之前</h2>
              <ul className="ex-steps">
                <li className={total > 0 || view.unsaved ? "check-bad" : "check-ok"}>
                  <span className="check-mark" aria-hidden="true">{total > 0 || view.unsaved ? "✕" : "✓"}</span>
                  <span>
                    {total > 0 ? pendingText(view.pending) : view.unsaved ? "这一版上还有没保存的改动，先保存或放弃。" : "修改都处理完了"}
                    {(total > 0 || view.unsaved) && (
                      <button type="button" className="btn-link" onClick={() => nav(total > 0 && total === view.pending.self ? signoffPath(artifactId) : docPath(artifactId))}>
                        {total > 0 && total === view.pending.self ? "去签发" : "去处理"}
                      </button>
                    )}
                  </span>
                </li>
                {view.undecided > 0 && (
                  <li className="check-bad">
                    <span className="check-mark" aria-hidden="true">✕</span>
                    <span>
                      还有 {view.undecided} 处回应待定
                      {matterId && (
                        <button type="button" className="btn-link" onClick={() => nav(issuesPath(matterId))}>
                          去定
                        </button>
                      )}
                    </span>
                  </li>
                )}
                <li className={view.signed ? "check-ok" : "check-bad"}>
                  <span className="check-mark" aria-hidden="true">{view.signed ? "✓" : "✕"}</span>
                  <span>
                    {view.signed ? `已由${name(view.signed.by)}签发 · ${fmtTime(view.signed.at)}` : "还没有签发"}
                    {!view.signed && (
                      <button type="button" className="btn-link" onClick={() => nav(signoffPath(artifactId))}>
                        去签发
                      </button>
                    )}
                  </span>
                </li>
                {view.checks.map((c) => {
                  const l = checkLine(c);
                  return (
                    <li key={c.key} className={`check-${l.tone}`}>
                      <span className="check-mark" aria-hidden="true">{l.mark}</span>
                      <span>
                        {l.text}
                        {c.key === "parties" && onlyParties && view.can_sign && partiesNote === null && (
                          <button type="button" className="btn-link" onClick={() => setPartiesNote("")}>
                            写法没有错
                          </button>
                        )}
                        {c.key === "parties" && onlyParties && partiesNote !== null && (
                          <label className="field ex-parties-note">
                            <span>写明理由后可以导出，理由随导出记录留下（至少 4 个字）</span>
                            <input type="text" maxLength={200} autoFocus value={partiesNote} placeholder="例如：本案已进入二审，首部按二审地位写" onChange={(e) => setPartiesNote(e.target.value)} />
                          </label>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {(view.open_requests > 0 || view.open_suggestions > 0) && (
                <p className="muted">
                  {[view.open_requests > 0 ? `意见 ${view.open_requests} 条未处理` : "", view.open_suggestions > 0 ? `AI 的建议 ${view.open_suggestions} 条未采用` : ""].filter(Boolean).join("，")}，不会带出去。
                </p>
              )}
            </section>

            <section className="cw-sec">
              <h2 className="section-title h-sub">哪一种稿</h2>
              <div className="ex-forms" role="radiogroup" aria-label="对外版的形态">
                <label className="cw-check">
                  <input type="radio" name="ex-form" checked={form === "clean"} onChange={() => setForm("clean")} />
                  干净稿（不带修订痕迹）
                </label>
                <label className="cw-check">
                  <input type="radio" name="ex-form" checked={form === "redline"} disabled={view.baselines.length === 0} onChange={() => setForm("redline")} />
                  带修订痕迹{view.baselines.length === 0 ? "（只有一版，没有可以比较的）" : ""}
                </label>
                {form === "redline" && view.baselines.length > 0 && (
                  <div className="ex-redline">
                    <div className="field">
                      <span>和哪一版比较</span>
                      <Select aria-label="和哪一版比较" value={baseline ?? ""} placeholder="请选" options={view.baselines.map((b) => ({ value: b.artifact_version_id, label: b.exported ? `第 ${b.version} 版 · ${fmtWhen(b.at)} 导出过对外版` : `第 ${b.version} 版 · 内部版本，${fmtWhen(b.at)}` }))} onChange={setBaseline} />
                    </div>
                    {warn && <p className="so-warn">{warn}</p>}
                    <p>
                      修订作者：{view.author ?? "还没有填"}
                      <button type="button" className="btn-link" onClick={() => nav("/connections/writing")}>
                        去设置
                      </button>
                      {noAuthor && <span className="cw-need">对方在 Word 里会看到它，要先填好。</span>}
                    </p>
                  </div>
                )}
              </div>
            </section>

            <section className="cw-sec">
              <h2 className="section-title h-sub">带出去和不带出去的</h2>
              <p>
                不会带出去：内部批注{view.comments_removed > 0 ? `（${view.comments_removed} 条）` : ""}、意见、内部标记、文档属性里的内部信息。
              </p>
              <p>会带出去：文件属性里有一条“由 AI 辅助生成”的标识。这是固定做法，不能关；清理文档属性的工具会去掉它，要不要清理请按贵所法务意见。</p>
              {view.label_optional ? (
                <>
                  <label className="cw-check">
                    <input type="checkbox" checked={label} onChange={(e) => setLabel(e.target.checked)} />
                    末页带一行“本文件含人工智能生成内容”，对方看得到
                  </label>
                  {!label && <p className="muted">不带的话，中软会留一条记录：你的成员编号、这台电脑的编号、导出的时间、文件大小和文件的校验值，不含文件名、事项和正文。带不带请按贵所法务意见。</p>}
                </>
              ) : (
                <p>末页带一行“本文件含人工智能生成内容”，对方看得到。现在不能去掉。</p>
              )}
              <p className="muted">文件名：{view.filename}</p>
            </section>

            <div className="cw-foot">
              {blocked && <span className="cw-need">{blocked}</span>}
              <span className="spacer" />
              <button type="button" className="btn-ghost" disabled={!!busy || !ready} onClick={preview}>
                <BusyLabel busy={busy === "preview"} busyText="正在生成预览…">
                  预览对方会看到什么
                </BusyLabel>
              </button>
              <button type="button" className="btn-primary" disabled={!!busy || !ready} onClick={doExport}>
                <BusyLabel busy={busy === "export"} busyText="正在导出…">
                  导出对外版
                </BusyLabel>
              </button>
            </div>
          </>
        )}

        {(view.exports ?? []).length > 0 && (
          <section className="cw-sec">
            <h2 className="section-title h-sub">对外版导出记录</h2>
            <ul className="cw-list">
              {view.exports!.map((x, i) => (
                <li key={i} className="cw-item">
                  <p className="cw-text">{x.filename}</p>
                  <p className="cw-sub">
                    第 {x.version} 版 · {x.form === "redline" ? "带修订痕迹" : "干净稿"} · {name(x.by)} {fmtTime(x.at)}{x.parties_note ? ` · 当事人地位照写的理由：${x.parties_note}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}

        {seen && (
          <Modal title="对方会看到的文件" subtitle={seen.filename} size="xl" onClose={() => setSeen(null)}>
            <div className="ex-preview">
              <div className="ex-preview-doc">
                <SafePreview filename={seen.filename} text={seen.html} office compactNote />
              </div>
              <aside className="ex-preview-side">
                <h3 className="section-title h-sub">文档属性</h3>
                <p className="muted">对方在 Word 的“文件 → 信息”里看得到。</p>
                <dl>
                  {seen.properties.map((x, i) => (
                    <div key={i}>
                      <dt>{x.name}</dt>
                      <dd>{x.value}</dd>
                    </div>
                  ))}
                </dl>
                {seen.unmarked.length > 0 && <p className="cw-need">有 {seen.unmarked.length} 处变动没能显示成修订：{seen.unmarked.slice(0, 3).join("；")}</p>}
              </aside>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-ghost" onClick={() => setSeen(null)}>
                关掉
              </button>
              <button type="button" className="btn-primary" disabled={!!busy} onClick={doExport}>
                <BusyLabel busy={busy === "export"} busyText="正在导出…">
                  导出这一份
                </BusyLabel>
              </button>
            </div>
          </Modal>
        )}
      </div>
    </main>
  );
}

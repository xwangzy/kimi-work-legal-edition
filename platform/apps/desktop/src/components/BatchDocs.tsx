/**
 * 事项页“批量文书”（V55 R-15）：选几份生效文书 → AI 逐份抄字段、系统逐字比对 → 律师在一张表里核对、改 → 每份单独出一件申请书。
 * 一份一行；点一格展开那一份，看原件里的那一句。没有“全部确认”：每一份都要律师自己点。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type MaterialFile, type MaterialImportResult } from "../api.ts";
import { batches, type BatchRow, type BatchSummary, type BatchView } from "../api-batch.ts";
import { nav } from "../App.tsx";
import { aiStopped, type AiBlock } from "../lib/ai-block.ts";
import { BATCH_HINT, canMake, cell, courtGuess, emptyCount, moneyText, nextRow, progressLine, rowStatus, summaryLine, toRead } from "../lib/batch-page.ts";
import { notifyDataChanged, onDataChanged } from "../lib/events.ts";
import { fmtWhen } from "../lib/labels.ts";
import { AiBlockLine } from "./AiBlockLine.tsx";
import { BatchRowPanel } from "./BatchRowPanel.tsx";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { ListSkeleton, LoadError, WaitBlock } from "./Loading.tsx";
import { MaterialPicker, type PickerDoc } from "./MaterialPicker.tsx";

type Doc = { document_version_id: string; filename: string };
interface Props {
  matterId: string;
  matterTitle: string;
  sharedNote: string | null;
  docs: PickerDoc[];
  /** 结案、只看、已移出、示例：只能看 */
  locked: boolean;
  sub: string | null;
  onSub: (sub: string | null) => void;
  onOpenDoc: (d: Doc) => void;
  onBasis: () => void;
  onImported: () => void;
}

export function BatchDocs(p: Props) {
  return <div className="bd">{p.sub && p.sub !== "new" ? <OneBatch key={p.sub} {...p} batchId={p.sub} /> : <BatchList {...p} />}</div>;
}

// ─── 有哪几批、新的一批 ───

function BatchList(p: Props) {
  const { matterId } = p;
  const [list, setList] = useState<{ batches: BatchSummary[]; ai_block: AiBlock | null; max: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(() => batches.list(matterId).then((r) => (setList(r), setErr(null))).catch((e) => setErr((e as Error).message)), [matterId]);
  useEffect(() => {
    void load();
    return onDataChanged(() => void load());
  }, [load]);
  if (!list) return err ? <LoadError what="批量文书" message={err} onRetry={() => void load()} /> : <ListSkeleton rows={4} label="正在读取批量文书" />;
  const stopped = aiStopped(list.ai_block);
  const over = picked.length > list.max;
  const create = async (): Promise<void> => {
    setBusy(true);
    setFailed(null);
    try {
      // 表里按文件名排（“01 …”“02 …”），和案卷的顺序一致
      const nameOf = new Map(p.docs.map((d) => [d.document_version_id, d.filename]));
      const docs = [...picked].sort((x, y) => (nameOf.get(x) ?? "").localeCompare(nameOf.get(y) ?? "", "zh", { numeric: true }));
      p.onSub((await batches.create(matterId, docs, !stopped)).batch.batch_id);
    } catch (e) {
      setFailed(`没有建成：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const adding = !p.locked && (p.sub === "new" || list.batches.length === 0);
  return (
    <>
      <div className="bd-head">
        <h2 className="bd-title">{adding ? "批量出强制执行申请书" : "批量文书"}</h2>
        {!p.locked && !adding && (
          <button type="button" className="btn-primary btn-sm" onClick={() => p.onSub("new")}>
            新的一批
          </button>
        )}
        {adding && list.batches.length > 0 && (
          <button type="button" className="btn-link" onClick={() => p.onSub(null)}>
            返回
          </button>
        )}
      </div>
      {adding ? (
        <section className="bd-new" aria-label="选生效文书">
          <p className="bd-hint">{BATCH_HINT}</p>
          {list.ai_block && (
            <p className="bd-hint">
              <AiBlockLine block={list.ai_block} matterId={matterId} onBasis={p.onBasis} after={stopped ? "现在也可以建表，照着原件自己填，核对后照样出文书。" : undefined} />
            </p>
          )}
          <h3 className="bd-sub">选生效的判决书、调解书、裁决书，一份对应一件申请书</h3>
          <MaterialPicker
            matterTitle={p.matterTitle}
            matterId={matterId}
            sharedNote={p.sharedNote}
            documents={p.docs}
            selected={picked}
            disabled={busy}
            onToggle={(id, on) => setPicked((x) => (on ? (x.includes(id) ? x : [...x, id]) : x.filter((y) => y !== id)))}
            onToggleMany={(ids, on) => setPicked((x) => (on ? [...new Set([...x, ...ids])] : x.filter((y) => !ids.includes(y))))}
            onImport={(f: MaterialFile) => api.importMaterial(matterId, f) as Promise<MaterialImportResult>}
            onImported={p.onImported}
          />
          {failed && (
            <div className="banner banner-red" role="alert">
              {failed}
            </div>
          )}
          <div className="bd-go">
            <button type="button" className="btn-primary" disabled={busy || picked.length === 0 || over} aria-busy={busy} onClick={() => void create()}>
              {picked.length === 0 ? "先选文书" : stopped ? `建 ${picked.length} 份的表，自己填` : `读这 ${picked.length} 份`}
            </button>
            <span className="bd-hint">{over ? `一批最多 ${list.max} 份，请分成几批。` : stopped ? "" : "每份用一次本月额度，记在这个事项上。"}</span>
          </div>
        </section>
      ) : list.batches.length === 0 ? (
        <p className="muted">还没有批量出过文书。</p>
      ) : (
        <ul className="bd-list">
          {list.batches.map((b) => (
            <li key={b.batch_id}>
              <button type="button" className="bd-item" onClick={() => p.onSub(b.batch_id)}>
                <span className="bd-item-t">{b.title}</span>
                <span className="bd-item-s">{summaryLine(b)}</span>
                <span className="bd-item-w">{[b.by_name, fmtWhen(b.at)].filter(Boolean).join(" · ")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

// ─── 一批 ───

function OneBatch(p: Props & { batchId: string }) {
  const { matterId, batchId, locked } = p;
  const [view, setView] = useState<BatchView | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<{ doc: string; key: string | null } | null>(null);
  const [since, setSince] = useState<number | null>(null);
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    return batches
      .view(matterId, batchId)
      .then((v) => {
        // 期间做过别的改动：这一次取回的已经旧了
        if (n !== seq.current) return;
        setView(v);
        setLoadErr(null);
      })
      .catch((e) => n === seq.current && setLoadErr((e as Error).message));
  }, [matterId, batchId]);
  useEffect(() => {
    void load();
    const on = (): void => void load();
    window.addEventListener("focus", on);
    const off = onDataChanged(on);
    return () => {
      window.removeEventListener("focus", on);
      off();
    };
  }, [load]);
  const reading = !!view?.rows.some((r) => r.state === "reading");
  useEffect(() => {
    if (!reading) return setSince(null);
    setSince((s) => s ?? Date.now());
    const t = setInterval(() => void load(), 1200);
    return () => clearInterval(t);
  }, [reading, load]);

  if (!view) return loadErr ? <LoadError what="这一批" message={loadErr} onRetry={() => void load()} /> : <ListSkeleton rows={6} label="正在读取这一批" />;
  const stopped = aiStopped(view.ai_block);
  /** 做一件事并换上返回的整张表；失败说原因，表不动。 */
  const run = async <T extends BatchView>(f: () => Promise<T>, done?: (v: T) => string | null): Promise<T | null> => {
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      const v = await f();
      seq.current += 1;
      setView(v);
      if (done) setNote(done(v));
      return v;
    } catch (e) {
      setErr((e as Error).message);
      void load();
      return null;
    } finally {
      setBusy(false);
    }
  };
  const make = async (docs?: string[], over = false): Promise<void> => {
    const r = await run(() => batches.make(matterId, batchId, docs, over));
    if (!r) return;
    const bad = r.results.filter((x) => x.error);
    const ok = r.results.length - bad.length;
    if (ok > 0) {
      setNote(`出了 ${ok} 份申请书，在这里或“成果”里打开；每一份单独复核、单独签发。`);
      notifyDataChanged();
    }
    if (bad.length > 0) setErr(`${bad.length} 份没有生成：${bad.map((x) => `${view.rows.find((y) => y.document_version_id === x.document_version_id)?.filename ?? ""}——${x.error}`).join("；")}`);
  };
  const ready = view.rows.filter(canMake);
  const rest = toRead(view);
  const failed = view.rows.filter((r) => r.state === "failed").length;
  const check = async (r: BatchRow): Promise<void> => {
    const v = await run(() => batches.check(matterId, batchId, r.document_version_id, r.rev));
    const to = v && nextRow(v.rows, r.document_version_id);
    if (v) setOpen(to ? { doc: to, key: null } : null);
  };
  const toggle = (r: BatchRow, key: string | null): void => setOpen((o) => (o?.doc === r.document_version_id && (key === null || o.key === key) ? null : { doc: r.document_version_id, key }));

  return (
    <>
      <div className="bd-head">
        <button type="button" className="btn-link bd-back" onClick={() => p.onSub(null)}>
          ‹ 各批
        </button>
        <h2 className="bd-title">{view.batch.title}</h2>
        {!locked && (
          <ConfirmButton
            label="删掉这一批"
            className="btn-link bd-del"
            question="表和核对记录会删掉；已经生成的申请书和原件都还在。"
            disabled={busy}
            onConfirm={async () => {
              try {
                await batches.remove(matterId, batchId);
                p.onSub(null);
              } catch (e) {
                setErr((e as Error).message);
              }
            }}
          />
        )}
      </div>
      <div className="bd-bar">
        <span className="bd-progress" role="status">
          {progressLine(view)}
        </span>
        {!locked && reading && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => void run(() => batches.stop(matterId, batchId), () => "停下了。读完的留着，其余可以接着读。")}>
            停
          </button>
        )}
        {!locked && !reading && rest.length > 0 && !stopped && (
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void run(() => batches.read(matterId, batchId))}>
            {failed === rest.length ? `再读这 ${failed} 份` : `接着读 ${rest.length} 份`}
          </button>
        )}
        <span className="spacer" />
        {!locked && view.rows.some((r) => r.state !== "made" && r.state !== "gone") && (
          <button type="button" className="btn-primary btn-sm" disabled={busy || ready.length === 0} title={ready.length === 0 ? "核对好一份，就能先生成那一份" : undefined} onClick={() => void make()}>
            {ready.length > 0 ? `生成核对好的 ${ready.length} 份` : "生成申请书"}
          </button>
        )}
      </div>
      {reading && <WaitBlock variant="inline" title="AI 在逐份读，读完的先出来，可以先核对。" since={since} />}
      {view.ai_block && rest.length > 0 && (
        <p className="bd-hint">
          <AiBlockLine block={view.ai_block} matterId={matterId} readOnly={locked} onBasis={p.onBasis} onChanged={() => void load()} after={stopped ? "可以展开每一份，照着原件自己填。" : undefined} />
        </p>
      )}
      {err && (
        <div className="banner banner-red bd-err" role="alert">
          {err}
        </div>
      )}
      {note && (
        <p className="bd-hint" role="status">
          {note}
        </p>
      )}
      {!locked && <FillEmpty view={view} busy={busy} onFill={(key, value) => run(() => batches.fillEmpty(matterId, batchId, key, value))} />}
      <table className="data bd-table">
        <thead>
          <tr>
            <th scope="col">案号</th>
            <th scope="col">申请执行人</th>
            <th scope="col">被执行人</th>
            <th scope="col" className="num">
              合计（元）
            </th>
            <th scope="col" className="bd-c-date">
              生效日期
            </th>
            <th scope="col">状态</th>
          </tr>
        </thead>
        {view.rows.map((r) => {
          const on = open?.doc === r.document_version_id;
          const st = rowStatus(r);
          const flat = r.blank || r.state === "gone";
          const col = (c: "case_no" | "a" | "r" | "effective_on") => {
            const x = cell(r, c);
            return (
              <button type="button" className={`bd-cell${x.flag ? " flag" : ""}`} onClick={() => toggle(r, x.key)} aria-label={x.flag ? `${x.text || "待填"}，要你定` : undefined}>
                {x.text || "待填"}
              </button>
            );
          };
          const money = r.fields.filter((f) => /^m\d+\.amount$/.test(f.key));
          const badMoney = money.find((f) => ["differ", "doubt", "missing"].includes(f.state));
          return (
            <tbody key={r.document_version_id} className={on ? "on" : ""}>
              <tr>
                {flat ? (
                  <td colSpan={5} className="bd-name">
                    <span className="bd-file">{r.filename}</span>
                    {r.state === "failed" && <span className="bd-why">{r.why}</span>}
                    {r.state === "gone" && <span className="bd-why">原件移出后这一份不能再生成。</span>}
                  </td>
                ) : (
                  <>
                    <td>{col("case_no")}</td>
                    <td>{col("a")}</td>
                    <td>{col("r")}</td>
                    <td className="num">
                      <button type="button" className={`bd-cell${badMoney ? " flag" : ""}`} onClick={() => toggle(r, (badMoney ?? money[0])?.key ?? "orders")}>
                        {r.total_cents !== null ? moneyText(r.total_cents) : "—"}
                      </button>
                    </td>
                    <td className="bd-c-date">{col("effective_on")}</td>
                  </>
                )}
                <td className="bd-c-state">
                  <span className={`bd-state ${st.tone}`}>{st.text}</span>
                  {r.state !== "reading" && r.state !== "gone" && (
                    <button type="button" className="btn-link" aria-expanded={on} aria-label={`${on ? "收起" : "展开"}${r.filename}`} onClick={() => toggle(r, null)}>
                      {on ? "收起" : r.checked ? "展开" : flat ? "自己填" : "核对"}
                    </button>
                  )}
                  {r.state === "failed" && !locked && !stopped && (
                    <button type="button" className="btn-link" disabled={busy} onClick={() => void run(() => batches.read(matterId, batchId, [r.document_version_id]))}>
                      再读
                    </button>
                  )}
                </td>
              </tr>
              {on && (
                <tr className="bd-open">
                  <td colSpan={6}>
                    <BatchRowPanel
                      key={r.document_version_id}
                      row={r}
                      focus={open?.key ?? null}
                      locked={locked}
                      busy={busy}
                      canRead={!stopped}
                      court={courtGuess(view)}
                      onField={(a) => run(() => batches.field(matterId, batchId, r.document_version_id, a)).then((v) => !!v)}
                      onCheck={() => void check(r)}
                      onUncheck={() => void run(() => batches.check(matterId, batchId, r.document_version_id, r.rev, false))}
                      onMake={(over) => void make([r.document_version_id], over)}
                      onRead={() => void run(() => batches.read(matterId, batchId, [r.document_version_id]))}
                      onOpenDoc={() => p.onOpenDoc(r)}
                      onOpenMade={(id) => nav(`/doc/${id}`)}
                    />
                  </td>
                </tr>
              )}
            </tbody>
          );
        })}
      </table>
    </>
  );
}

/** 各份多半一样的两项：向哪个法院申请、对方有没有履行过。只填到还空着的，填过的不动。 */
function FillEmpty({ view, busy, onFill }: { view: BatchView; busy: boolean; onFill: (key: string, value: string) => Promise<unknown> }) {
  const courts = emptyCount(view, "court");
  const paid = emptyCount(view, "paid");
  const guess = courtGuess(view);
  const [court, setCourt] = useState<string | null>(null);
  const v = court ?? guess ?? "";
  if (courts < 2 && paid < 2) return null;
  return (
    <div className="bd-fill">
      {courts >= 2 && (
        <form
          className="bd-fill-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (v.trim()) void onFill("court", v.trim()).then(() => setCourt(null));
          }}
        >
          <label>
            <span>向哪个法院申请</span>
            <input type="text" value={v} maxLength={60} placeholder="例如：被执行人住所地的基层法院" onChange={(e) => setCourt(e.target.value)} />
          </label>
          <button type="submit" className="btn-ghost btn-sm" disabled={busy || !v.trim()}>
            填到还空着的 {courts} 份
          </button>
        </form>
      )}
      {paid >= 2 && (
        <div className="bd-fill-row">
          <span>对方都没有履行过？</span>
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void onFill("paid", "0")}>
            {paid} 份都写没有履行过
          </button>
          <span className="bd-hint">履行过一部分的，在那一份里填数额。</span>
        </div>
      )}
    </div>
  );
}

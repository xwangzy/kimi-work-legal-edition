/** 批量文书里的一份（V55 R-15）：每一项的值、来历、原件里的那一句；和原件对不上的要律师定。 */
import { useEffect, useRef, useState } from "react";
import type { BatchField, BatchNote, BatchRow, FieldAction } from "../api-batch.ts";
import { applyLine, groupsOf, moneyText, needsYou, stateText } from "../lib/batch-page.ts";
import { fmtWhen } from "../lib/labels.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";

interface Props {
  row: BatchRow;
  /** 从哪一格点进来的 */
  focus: string | null;
  locked: boolean;
  busy: boolean;
  canRead: boolean;
  court: string | null;
  /** 做成返回 true */
  onField: (a: FieldAction) => Promise<boolean>;
  onCheck: () => void;
  onUncheck: () => void;
  onMake: (over: boolean) => void;
  onRead: () => void;
  onOpenDoc: () => void;
  onOpenMade: (artifactVersionId: string) => void;
}

export function BatchRowPanel(p: Props) {
  const { row, locked, busy } = p;
  const box = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState<"a" | "r" | "m" | null>(null);
  useEffect(() => {
    if (!p.focus) {
      // 核对完自动换到下一份：那一行不在眼前时从头看起
      const r = box.current?.closest("tbody");
      const top = r?.getBoundingClientRect().top ?? 0;
      if (r && (top < 0 || top > window.innerHeight * 0.6)) r.scrollIntoView({ block: "start" });
      return;
    }
    box.current?.querySelector<HTMLElement>(`[data-key="${p.focus}"]`)?.scrollIntoView({ block: "center" });
  }, [p.focus]);
  const groups = groupsOf(row.fields);
  const apply = applyLine(row);
  const notes = row.notes.filter((n) => n.state === "open");
  const seen = row.notes.filter((n) => n.state === "kept");
  return (
    <div className="bd-panel" ref={box}>
      <div className="bd-panel-top">
        <span className="bd-file">{row.filename}</span>
        <button type="button" className="btn-link" onClick={p.onOpenDoc}>
          看原件
        </button>
        {!locked && p.canRead && row.state !== "reading" && (
          <button type="button" className="btn-link" disabled={busy} title="重新读一遍原件；你填过、定过的留着" onClick={p.onRead}>
            {row.blank ? "让 AI 读" : "重新读"}
          </button>
        )}
      </div>
      {row.why && row.state !== "reading" && <p className="bd-warn">{row.blank ? `${row.why}。` : `上一次重新读没有成：${row.why}。下面还是之前读到的。`}</p>}
      {row.partial && <p className="bd-warn">原件太长，AI 只读了开头和结尾；比对用的是全文。</p>}
      {notes.length > 0 && (
        <ul className="bd-notes">
          {notes.map((n) => (
            <Note key={n.key} n={n} locked={locked} busy={busy} onField={p.onField} />
          ))}
        </ul>
      )}
      {row.blank ? (
        <Blank locked={locked} busy={busy} court={p.court} onField={p.onField} />
      ) : (
        groups.map((g) => (
          <section key={g.id} className="bd-group" aria-label={g.title}>
            {g.id[0] !== "m" || g.id === groups.find((x) => /^m\d/.test(x.id))?.id ? <h4 className="bd-group-h">{g.title}</h4> : null}
            {/^m\d/.test(g.id) ? (
              <MoneyRow hand={row.hand} fields={g.fields} id={g.id} locked={locked} busy={busy} focus={p.focus} onField={p.onField} />
            ) : (
              g.fields.map((f) => <Field key={f.key} f={f} focus={p.focus === f.key} hand={row.hand} locked={locked} busy={busy} court={p.court} onField={p.onField} />)
            )}
            {!locked && g.drop && g.drop[0] !== "m" && (
              <button type="button" className="btn-link bd-small" disabled={busy} onClick={() => void p.onField({ action: "drop", key: g.drop! })}>
                去掉这一名
              </button>
            )}
          </section>
        ))
      )}
      {!row.blank && (
        <>
          {row.total_cents !== null && (
            <p className="bd-total">
              合计 {moneyText(row.total_cents)} 元
              {row.rest_cents !== null && row.rest_cents !== row.total_cents && <>，扣掉已履行的，还欠 {moneyText(row.rest_cents)} 元</>}
            </p>
          )}
          {apply && <p className={apply.warn ? "bd-warn" : "bd-hint"}>{apply.text}</p>}
          {seen.length > 0 && (
            <p className="bd-hint">
              看过的提醒：
              {seen.map((n) => (
                <span key={n.key}>
                  {n.text}（{n.by}）
                  {!locked && (
                    <button type="button" className="btn-link bd-small" disabled={busy} onClick={() => void p.onField({ action: "clear", key: n.key })}>
                      撤回
                    </button>
                  )}
                </span>
              ))}
            </p>
          )}
          {!locked &&
            (adding ? (
              <AddForm side={adding} busy={busy} onCancel={() => setAdding(null)} onAdd={async (value, label) => (await p.onField({ action: "add", key: adding, value, ...(label ? { label } : {}) })) && setAdding(null)} />
            ) : (
              <div className="bd-adds">
                {(["a", "r", "m"] as const).map((s) => (
                  <button key={s} type="button" className="btn-link bd-small" onClick={() => setAdding(s)}>
                    {{ a: "加一名申请执行人", r: "加一名被执行人", m: "加一笔款" }[s]}
                  </button>
                ))}
              </div>
            ))}
          <Foot p={p} />
        </>
      )}
    </div>
  );
}

function Foot({ p }: { p: Props }) {
  const { row, locked, busy } = p;
  const d = row.doc;
  return (
    <div className="bd-foot">
      {row.checked ? (
        <span className="bd-hint">
          {row.checked.by_name} {fmtWhen(row.checked.at)} 核对好了
          {!locked && row.state !== "made" && (
            <button type="button" className="btn-link bd-small" disabled={busy} onClick={p.onUncheck}>
              撤回
            </button>
          )}
        </span>
      ) : (
        !locked && (
          <>
            <button type="button" className="btn-primary btn-sm" disabled={busy || row.open > 0} onClick={p.onCheck}>
              这份核对好了
            </button>
            {row.open > 0 && <span className="bd-hint">还有 {row.open} 处要你定，都标了颜色。</span>}
          </>
        )
      )}
      {d && (
        <span className="bd-made">
          <button type="button" className="btn-link" onClick={() => p.onOpenMade(d.artifact_version_id)}>
            打开申请书
          </button>
          {row.state === "stale" && <span className="bd-warn">表改过，申请书还是旧的。</span>}
          {d.differs.length > 0 && <span className="bd-warn">申请书改过，和表不一样的：{d.differs.join("、")}</span>}
        </span>
      )}
      {!locked &&
        row.checked &&
        row.state !== "gone" &&
        (d?.edited ? (
          <ConfirmButton label="按表重新出一版" className="btn-ghost btn-sm" danger={false} confirmLabel="重新出一版" question="申请书在成果页改过。重新出的这一版按表来，那些改动留在前一版里，不会丢。" disabled={busy} onConfirm={() => p.onMake(true)} />
        ) : (
          row.state !== "made" && (
            <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => p.onMake(false)}>
              {d ? "重新生成这一份" : "生成这一份"}
            </button>
          )
        ))}
    </div>
  );
}

function Note({ n, locked, busy, onField }: { n: BatchNote; locked: boolean; busy: boolean; onField: Props["onField"] }) {
  const [label, setLabel] = useState<string | null>(null);
  const a = n.add;
  return (
    <li>
      <span>{n.text}</span>
      {!locked && label === null && (
        <span className="bd-acts">
          {a?.key === "party" && (
            <button type="button" className="btn-link" disabled={busy} onClick={() => void onField({ action: "add", key: "r", value: a.value })}>
              列为被执行人
            </button>
          )}
          {a?.key === "fee" && (
            <button type="button" className="btn-link" disabled={busy} onClick={() => void onField({ action: "add", key: "m", value: String(Number(a.value) / 100), label: /仲裁/.test(n.text) ? "仲裁费" : "案件受理费" })}>
              列进金额
            </button>
          )}
          {a?.key === "money" && (
            <button type="button" className="btn-link" disabled={busy} onClick={() => setLabel("")}>
              列进金额
            </button>
          )}
          <button type="button" className="btn-link" disabled={busy} onClick={() => void onField({ action: "keep", key: n.key })}>
            看过了，不用改
          </button>
        </span>
      )}
      {label !== null && a && (
        <form
          className="bd-edit"
          onSubmit={(e) => {
            e.preventDefault();
            if (label.trim()) void onField({ action: "add", key: "m", value: String(Number(a.value) / 100), label: label.trim() });
          }}
        >
          <input type="text" aria-label="这笔款叫什么" autoFocus value={label} maxLength={60} placeholder="这笔款叫什么，例如：违约金" onChange={(e) => setLabel(e.target.value)} />
          <button type="submit" className="btn-ghost btn-sm" disabled={busy || !label.trim()}>
            列入
          </button>
          <button type="button" className="btn-link" onClick={() => setLabel(null)}>
            取消
          </button>
        </form>
      )}
    </li>
  );
}

const TONE: Partial<Record<BatchField["state"], string>> = { differ: " bad", doubt: " warn", missing: " warn" };
const PLACEHOLDER: Readonly<Record<string, string>> = { due: "例如：本判决生效之日起十日内", clues: "例如：名下房产、车辆、银行账户、应收款", paid: "没有履行过填 0" };
const placeholderOf = (f: Pick<BatchField, "kind" | "key">): string => PLACEHOLDER[f.key] ?? { date: "例如：2026年3月5日", money: "例如：120000 或 12万元", caseno: "案号，写全，连同年份", text: "", long: "" }[f.kind];

/** 分段标题已经写了是哪一方，项名里不再重复。 */
const shortLabel = (f: BatchField): string => (/^[ar]\d+\./.test(f.key) ? f.label.replace(/^(申请执行人|被执行人)\s*\d*/, "") || "名称" : f.label);

function Field({ f, focus, hand, locked, busy, court, onField }: { f: BatchField; focus: boolean; /** 没有读过：不说“原件里没有” */ hand: boolean; locked: boolean; busy: boolean; court: string | null; onField: Props["onField"] }) {
  const [edit, setEdit] = useState<string | null>(null);
  const [quote, setQuote] = useState(false);
  const todo = needsYou(f);
  const showQuote = !!f.quote && f.kind !== "long" && (todo ? f.state !== "missing" : quote || focus);
  const act = (action: FieldAction["action"], value?: string): void => void onField({ action, key: f.key, ...(value !== undefined ? { value } : {}) });
  // 文书原来没写、也不必有的：只留一行小字，可以补
  const own = f.state === "edited" || f.state === "kept" || f.state === "skipped";
  return (
    <div className={`bd-f${TONE[f.state] ?? ""}${focus ? " focus" : ""}`} data-key={f.key}>
      <span className="bd-k">{shortLabel(f)}</span>
      <div className="bd-v">
        {edit !== null ? (
          <EditForm f={f} value={edit} busy={busy} onChange={setEdit} onCancel={() => setEdit(null)} onSave={async (v) => (await onField({ action: "set", key: f.key, value: v })) && setEdit(null)} />
        ) : (
          <>
            {f.value && (
              <span className={`bd-val${f.kind === "long" ? " long" : ""}`}>
                {f.value}
              </span>
            )}
            <span className="bd-src">
              {f.quote && f.kind !== "long" && !todo ? (
                <button type="button" className="bd-src-btn" aria-expanded={showQuote} onClick={() => setQuote((x) => !x)} title="看原件里的这一句">
                  {stateText(f)}
                </button>
              ) : f.key === "due_on" && f.state === "none" ? (
                "填了生效日期就能算"
              ) : hand && (f.state === "missing" || f.state === "none") ? (
                f.state === "missing" ? "待填" : "没有就不用填"
              ) : (
                stateText(f)
              )}
              {f.state === "calc" && f.why && `：${f.why}`}
            </span>
            {f.why && f.state !== "calc" && !(hand && f.state === "missing" && f.key !== "effective_on") && <p className="bd-warn">{f.why}</p>}
            {f.state === "edited" && f.read && f.read !== f.value && <p className="bd-hint">AI 读到的是：{f.read}</p>}
            {showQuote && (
              <p className="bd-quote">
                原件{f.page ? `第 ${f.page} 页` : ""}：<q>{f.quote}</q>
              </p>
            )}
            {!locked && (
              <span className="bd-acts">
                {f.suggest && todo && (
                  <button type="button" className="btn-link" disabled={busy} onClick={() => act("set", f.suggest!)}>
                    换成原件的：{f.kind === "money" ? `${moneyText(Math.round(Number(f.suggest) * 100))}元` : f.suggest}
                  </button>
                )}
                {f.can_keep && (
                  <button type="button" className="btn-link" disabled={busy} onClick={() => act("keep")}>
                    没错，照用
                  </button>
                )}
                {f.key === "paid" && f.state === "missing" && (
                  <button type="button" className="btn-link" disabled={busy} onClick={() => act("set", "0")}>
                    没有履行过
                  </button>
                )}
                {f.key === "court" && f.state === "missing" && court && (
                  <button type="button" className="btn-link" disabled={busy} onClick={() => act("set", court)}>
                    {court}
                  </button>
                )}
                <button type="button" className="btn-link" disabled={busy} aria-label={`${f.value ? "改" : "填"}${f.label}`} onClick={() => setEdit(f.input)}>
                  {f.value ? "改" : "填"}
                </button>
                {f.can_skip && (f.state === "missing" || f.state === "differ" || f.state === "doubt") && (
                  <button type="button" className="btn-link" disabled={busy} onClick={() => act("skip")}>
                    {f.key === "court" ? "先留空" : "不写这一项"}
                  </button>
                )}
                {own && (
                  <button type="button" className="btn-link" disabled={busy} aria-label={`撤回${f.label}`} onClick={() => act("clear")}>
                    撤回
                  </button>
                )}
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function EditForm(p: { f: Pick<BatchField, "key" | "kind" | "label">; value: string; busy: boolean; onChange: (v: string) => void; onCancel?: () => void; onSave: (v: string) => void }) {
  const ph = placeholderOf(p.f);
  return (
    <form
      className={`bd-edit${p.f.kind === "long" ? " long" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (p.value.trim()) p.onSave(p.value.trim());
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        p.onCancel?.();
      }}
    >
      {p.f.kind === "long" ? (
        <textarea aria-label={p.f.label} autoFocus rows={4} value={p.value} maxLength={8000} placeholder={ph} onChange={(e) => p.onChange(e.target.value)} />
      ) : (
        <input type="text" aria-label={p.f.label} autoFocus value={p.value} maxLength={300} placeholder={ph} onChange={(e) => p.onChange(e.target.value)} />
      )}
      <button type="submit" className="btn-ghost btn-sm" disabled={p.busy || !p.value.trim()}>
        保存
      </button>
      {p.onCancel && (
        <button type="button" className="btn-link" onClick={p.onCancel}>
          取消
        </button>
      )}
    </form>
  );
}

/** 一笔款一行：叫什么、多少钱。 */
function MoneyRow(p: { hand: boolean; id: string; fields: BatchField[]; locked: boolean; busy: boolean; focus: string | null; onField: Props["onField"] }) {
  return (
    <div className="bd-money">
      {p.fields.map((f) => (
        <Field key={f.key} f={f} focus={p.focus === f.key} hand={p.hand} locked={p.locked} busy={p.busy} court={null} onField={p.onField} />
      ))}
      {!p.locked && (
        <button type="button" className="btn-link bd-small" disabled={p.busy} onClick={() => void p.onField({ action: "drop", key: p.id })}>
          去掉这笔
        </button>
      )}
    </div>
  );
}

function AddForm(p: { side: "a" | "r" | "m"; busy: boolean; onCancel: () => void; onAdd: (value: string, label: string | null) => void }) {
  const [value, setValue] = useState("");
  const [label, setLabel] = useState("");
  const money = p.side === "m";
  const ok = !!value.trim() && (!money || !!label.trim());
  return (
    <form
      className="bd-edit bd-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) p.onAdd(value.trim(), money ? label.trim() : null);
      }}
    >
      {money && <input type="text" aria-label="这笔款叫什么" autoFocus value={label} maxLength={60} placeholder="这笔款叫什么，例如：违约金" onChange={(e) => setLabel(e.target.value)} />}
      <input type="text" aria-label={money ? "金额" : "名称"} autoFocus={!money} value={value} maxLength={120} placeholder={money ? "金额，例如 12万元" : "姓名或单位全称"} onChange={(e) => setValue(e.target.value)} />
      <button type="submit" className="btn-ghost btn-sm" disabled={p.busy || !ok}>
        加上
      </button>
      <button type="button" className="btn-link" onClick={p.onCancel}>
        取消
      </button>
    </form>
  );
}

/** 没读过的：照着原件自己填，先填案号，填了第一项就展开整张表。 */
function Blank({ locked, busy, onField }: { locked: boolean; busy: boolean; court: string | null; onField: Props["onField"] }) {
  const [v, setV] = useState("");
  if (locked) return <p className="bd-hint">还没有读，也没有填。</p>;
  return (
    <>
      <p className="bd-hint">照着原件自己填。先填案号，保存后其余各项一起列出来。</p>
      <EditForm f={{ key: "case_no", kind: "caseno", label: "案号" }} value={v} busy={busy} onChange={setV} onSave={(x) => void onField({ action: "set", key: "case_no", value: x })} />
    </>
  );
}

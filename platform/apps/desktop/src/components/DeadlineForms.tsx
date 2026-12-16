/**
 * 期限的几张登记表（V55 04 §3.6）：登记送达、文书载明的期限、不由送达触发的期限，以及第二人独立核对。
 * 第二人核对时只给他看送达的文书，不显示登记人填的任何一样；比对完才两边一起列出来。
 */
import { useEffect, useState } from "react";
import { api } from "../api.ts";
import { casework, type BoardView, type DeadlineOptions, type DeadlineRow, type DerivedDeadline, type ServedFacts, type ServiceInput, type ServiceRow, type ServiceSuggestion } from "../api-casework.ts";
import { checkerOptions, PUBLIC_NOTICE, PUBLIC_NOTICE_TEXT, servedReady } from "../lib/deadline-page.ts";
import type { CaseDoc } from "./IssuesPanel.tsx";
import { BusyLabel, ListSkeleton } from "./Loading.tsx";
import { Modal } from "./Modal.tsx";
import { Select } from "./Select.tsx";

const docOptions = (docs: readonly CaseDoc[]): { value: string; label: string }[] => [{ value: "", label: "没有对应的材料" }, ...docs.filter((d) => !d.quarantined_at).map((d) => ({ value: d.document_version_id, label: d.filename }))];

/** 算出来的期限：日期、怎么算的、要注意什么。 */
export function DerivedList({ items }: { items: readonly DerivedDeadline[] }) {
  if (items.length === 0) return <p className="muted">这类文书不推算期限；文书上写了日期的，另外登记为“文书载明的期限”。</p>;
  return (
    <ul className="cw-list dl-derived">
      {items.map((d) => (
        <li key={d.rule_kind} className="cw-item">
          <p className="cw-text">
            <span className="dl-date">{d.due ?? "要人工确定"}</span> {d.name}
          </p>
          <div className="cw-evidence">
            {d.basis && (
              <p>
                <span className="cw-ev-label">依据</span>
                {d.basis}
              </p>
            )}
            {d.steps.map((x, i) => (
              <p key={i}>{x}</p>
            ))}
            {d.notes.map((x, i) => (
              <p key={`n${i}`} className="cw-need">
                {x}
              </p>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** 文书类型、送达日和几个影响算法的情形：登记与核对填的是同一组。 */
function FactsFields(p: { f: ServedFacts; opts: DeadlineOptions; today: string; onChange: (f: ServedFacts) => void }) {
  const { f, opts } = p;
  return (
    <>
      <div className="field">
        <span>文书类型</span>
        <Select aria-label="文书类型" value={f.doc_type} placeholder="请选" options={opts.documents.map((d) => ({ value: d.key, label: d.label }))} onChange={(v) => p.onChange({ ...f, doc_type: v, ...(v === "arb_notice" ? {} : { simple: false, institution: null }) })} />
      </div>
      <label className="field">
        <span>送达日</span>
        <input type="date" max={p.today} value={f.served_on} onChange={(e) => p.onChange({ ...f, served_on: e.target.value })} />
      </label>
      {f.doc_type === "arb_notice" && (
        <>
          <div className="field">
            <span>仲裁机构</span>
            <Select aria-label="仲裁机构" value={f.institution ?? ""} placeholder="请选" options={[...opts.institutions.map((x) => ({ value: x.id, label: x.name, hint: `${x.rules}，${x.effective} 起施行` })), { value: "other", label: "其他机构", hint: "没有收录它的规则，要人工确定" }]} onChange={(v) => p.onChange({ ...f, institution: v })} />
          </div>
          <label className="cw-check">
            <input type="checkbox" checked={f.simple} onChange={(e) => p.onChange({ ...f, simple: e.target.checked })} />
            适用简易程序
          </label>
        </>
      )}
      {f.doc_type && !["arb_notice", "other"].includes(f.doc_type) && (
        <label className="cw-check field-wide">
          <input type="checkbox" checked={f.foreign} onChange={(e) => p.onChange({ ...f, foreign: e.target.checked })} />
          被送达的当事人在境内没有住所（期限不同）
        </label>
      )}
    </>
  );
}

export function ServiceForm(p: { matterId: string; board: BoardView; opts: DeadlineOptions; docs: readonly CaseDoc[]; edit?: ServiceRow | undefined; from?: ServiceSuggestion | undefined; servedOn?: string | undefined; onClose: () => void; onSaved: (b: BoardView, msg: string) => void; onStated: (name: string) => void }) {
  const { board, opts, edit, from } = p;
  const people = checkerOptions(board);
  const [f, setF] = useState<ServedFacts>({ doc_type: edit?.doc_type ?? from?.doc_type ?? "", served_on: edit?.served_on ?? p.servedOn ?? "", foreign: edit?.foreign ?? false, simple: edit?.simple ?? false, institution: edit?.institution ?? null });
  const [rest, setRest] = useState({ served_to: edit?.served_to ?? "", served_how: edit?.served_how ?? "", case_no: edit?.case_no ?? from?.case_no ?? "", document_version_id: edit?.document_version_id ?? from?.document_version_id ?? "", checker: edit?.checker ?? people[0]?.value ?? "", remind: true });
  const [derived, setDerived] = useState<DerivedDeadline[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const why = servedReady(f, board.today) ?? (f.doc_type === "arb_notice" && !f.institution ? "请选仲裁机构" : null);
  const key = JSON.stringify(f);
  useEffect(() => {
    if (why) {
      setDerived(null);
      return;
    }
    let live = true;
    casework
      .previewService(p.matterId, f)
      .then((r) => live && (setDerived(r.deadlines), setErr(null)))
      .catch((e) => live && (setDerived(null), setErr((e as Error).message)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, why]);
  const publicNotice = rest.served_how === PUBLIC_NOTICE;
  const lack = why ?? (!rest.served_to.trim() ? "请填送达给了谁" : !rest.served_how ? "请选送达方式" : null);
  const save = async (): Promise<void> => {
    setBusy(true);
    setErr(null);
    try {
      const input: ServiceInput = { ...(edit ? { service_id: edit.service_id } : {}), ...f, served_to: rest.served_to.trim(), served_how: rest.served_how, case_no: rest.case_no.trim() || null, document_version_id: rest.document_version_id || null, checker: rest.checker || null, remind: rest.remind };
      const b = await casework.saveService(p.matterId, input);
      const who = people.find((x) => x.value === rest.checker)?.label;
      p.onSaved(b, `${edit ? "已更正" : "已登记"}，${(derived ?? []).filter((d) => d.due).length} 项期限写进表里。${who ? `已请${who}独立核对。` : `${board.double_entry}。`}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={edit ? "更正送达登记" : "登记送达"} wide onClose={p.onClose}>
      {from && (
        <p className="cw-lead">
          从《{from.filename}》认出文书类型{from.case_no ? "和案号" : ""}，请对着原件核对；送达日要看送达回证或签收记录。
        </p>
      )}
      <div className="form-grid">
        <FactsFields f={f} opts={opts} today={board.today} onChange={setF} />
        <label className="field">
          <span>送达给了谁</span>
          <input type="text" value={rest.served_to} maxLength={100} placeholder="当事人本人、法定代表人或代理人" onChange={(e) => setRest({ ...rest, served_to: e.target.value })} />
        </label>
        <div className="field">
          <span>送达方式</span>
          <Select aria-label="送达方式" value={rest.served_how} placeholder="请选" options={opts.how.map((h) => ({ value: h, label: h }))} onChange={(v) => setRest({ ...rest, served_how: v })} />
        </div>
        <label className="field">
          <span>案号（可不写）</span>
          <input type="text" value={rest.case_no} maxLength={60} onChange={(e) => setRest({ ...rest, case_no: e.target.value })} />
        </label>
        <div className="field">
          <span>对应的材料</span>
          <Select aria-label="对应的材料" value={rest.document_version_id} options={docOptions(p.docs)} onChange={(v) => setRest({ ...rest, document_version_id: v })} />
        </div>
        {people.length > 0 && (
          <div className="field">
            <span>请谁独立核对</span>
            <Select aria-label="请谁独立核对" value={rest.checker} options={[...people, { value: "", label: "先不请人核对" }]} onChange={(v) => setRest({ ...rest, checker: v })} />
          </div>
        )}
      </div>
      {publicNotice && (
        <div className="banner banner-orange banner-inline">
          <span>{PUBLIC_NOTICE_TEXT}</span>
          <button type="button" className="btn-link" onClick={() => p.onStated("")}>
            去登记载明的期限
          </button>
        </div>
      )}
      {derived && !publicNotice && (
        <>
          <h3 className="section-title h-sub">算出来的期限</h3>
          <DerivedList items={derived} />
        </>
      )}
      {from && from.stated.length > 0 && (
        <p className="cw-lead">
          文书里还写了：{from.stated.map((s) => `${s.name}${s.date ? ` ${s.date}` : `（${s.text}）`}`).join("、")}。保存后在“加文书载明的期限”里登记，以文书写的为准。
        </p>
      )}
      <p className="muted cw-small">{opts.not_covered}</p>
      {err && (
        <div className="banner banner-red" role="alert">
          {err}
        </div>
      )}
      <div className="modal-actions">
        {!publicNotice && (
          <label className="cw-check">
            <input type="checkbox" checked={rest.remind} onChange={(e) => setRest({ ...rest, remind: e.target.checked })} />
            到期前提醒我
          </label>
        )}
        <span className="spacer" />
        {lack && <span className="muted">{lack}</span>}
        <button type="button" className="btn-ghost" onClick={p.onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy || !!lack || publicNotice} onClick={() => void save()}>
          <BusyLabel busy={busy} busyText="正在保存…">
            {edit ? "保存更正" : "登记"}
          </BusyLabel>
        </button>
      </div>
    </Modal>
  );
}

const STATED_NAMES = ["举证期限", "开庭", "答辩期限", "缴费期限"];
export function StatedForm(p: { matterId: string; board: BoardView; docs: readonly CaseDoc[]; edit?: DeadlineRow | undefined; name?: string | undefined; due?: string | undefined; onClose: () => void; onSaved: (b: BoardView, msg: string) => void }) {
  const { edit } = p;
  const [v, setV] = useState({ name: edit?.name ?? p.name ?? "", due: edit?.due ?? p.due ?? "", note: edit?.note ?? "", document_version_id: edit?.document_version_id ?? "", remind: true });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    setBusy(true);
    setErr(null);
    try {
      const b = await casework.saveDeadline(p.matterId, { ...(edit ? { deadline_id: edit.deadline_id } : { category: "stated" as const }), name: v.name.trim(), due: v.due, note: v.note.trim() || null, document_version_id: v.document_version_id || null, remind: v.remind });
      p.onSaved(b, `“${v.name.trim()}”已登记为 ${v.due}。${p.board.double_entry}。`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={edit ? "改文书载明的期限" : "加文书载明的期限"} onClose={p.onClose}>
      <p className="cw-lead">照文书写的日期登记，这里只提醒、不计算。开庭日登记后，挂在开庭日上的程序性事项会按它提醒。</p>
      <div className="cw-presets">
        {STATED_NAMES.map((n) => (
          <button key={n} type="button" className={`btn-ghost btn-sm${v.name === n ? " on" : ""}`} aria-pressed={v.name === n} onClick={() => setV({ ...v, name: n })}>
            {n}
          </button>
        ))}
      </div>
      <div className="form-grid">
        <label className="field">
          <span>期限名称</span>
          <input type="text" value={v.name} maxLength={100} placeholder="例如：举证期限" onChange={(e) => setV({ ...v, name: e.target.value })} />
        </label>
        <label className="field">
          <span>日期</span>
          <input type="date" value={v.due} onChange={(e) => setV({ ...v, due: e.target.value })} />
        </label>
        <div className="field field-wide">
          <span>写在哪份文书里</span>
          <Select aria-label="写在哪份文书里" value={v.document_version_id} options={docOptions(p.docs)} onChange={(x) => setV({ ...v, document_version_id: x })} />
        </div>
        <label className="field field-wide">
          <span>备注（可不写）</span>
          <input type="text" value={v.note} maxLength={300} placeholder="例如：第 3 法庭，上午 9:30" onChange={(e) => setV({ ...v, note: e.target.value })} />
        </label>
      </div>
      {err && (
        <div className="banner banner-red" role="alert">
          {err}
        </div>
      )}
      <div className="modal-actions">
        <label className="cw-check">
          <input type="checkbox" checked={v.remind} onChange={(e) => setV({ ...v, remind: e.target.checked })} />
          到期前提醒我
        </label>
        <span className="spacer" />
        <button type="button" className="btn-ghost" onClick={p.onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy || !v.name.trim() || !v.due} onClick={() => void save()}>
          <BusyLabel busy={busy} busyText="正在保存…">
            {edit ? "保存" : "登记"}
          </BusyLabel>
        </button>
      </div>
    </Modal>
  );
}

export function StandingForm(p: { matterId: string; board: BoardView; opts: DeadlineOptions; edit?: DeadlineRow | undefined; ruleKind?: string | undefined; start?: string | undefined; onClose: () => void; onSaved: (b: BoardView, msg: string) => void }) {
  const { edit, opts } = p;
  const [v, setV] = useState({ rule_kind: edit?.rule_kind ?? p.ruleKind ?? "", start: edit?.start ?? p.start ?? "", start_basis: edit?.start_basis ?? "", remind: true });
  const [calc, setCalc] = useState<{ due: string | null; basis: string; steps: string[]; notes: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = opts.standing.find((x) => x.key === v.rule_kind);
  useEffect(() => {
    if (!v.rule_kind || !v.start) {
      setCalc(null);
      return;
    }
    let live = true;
    casework
      .standing(v.rule_kind, v.start)
      .then((r) => live && (setCalc(r), setErr(null)))
      .catch((e) => live && (setCalc(null), setErr((e as Error).message)));
    return () => {
      live = false;
    };
  }, [v.rule_kind, v.start]);
  const save = async (): Promise<void> => {
    setBusy(true);
    setErr(null);
    try {
      const b = await casework.saveDeadline(p.matterId, { ...(edit ? { deadline_id: edit.deadline_id } : { category: "standing" as const }), rule_kind: v.rule_kind, start: v.start, start_basis: v.start_basis.trim(), remind: v.remind });
      p.onSaved(b, `已登记${calc?.due ? `，届满日 ${calc.due}` : ""}。${p.board.double_entry}。`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={edit ? "改起算日" : "算时效、保全、执行期限"} onClose={p.onClose}>
      <p className="cw-lead">从哪天起算、有没有中断由你判断，这里只按你填的起算日计算和提醒。</p>
      <div className="form-grid">
        <div className="field field-wide">
          <span>哪一类</span>
          <Select aria-label="哪一类期限" value={v.rule_kind} disabled={!!edit} placeholder="请选" options={opts.standing.map((x) => ({ value: x.key, label: x.label }))} onChange={(x) => setV({ ...v, rule_kind: x })} />
        </div>
        <label className="field">
          <span>起算日{t ? `（${t.start_means}）` : ""}</span>
          <input type="date" value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} />
        </label>
        <label className="field field-wide">
          <span>起算日的依据</span>
          <input type="text" value={v.start_basis} maxLength={300} placeholder="例如：最后一期货款的付款日届满；2025 年 6 月发过催款函" onChange={(e) => setV({ ...v, start_basis: e.target.value })} />
        </label>
      </div>
      {calc && (
        <DerivedList items={[{ rule_kind: v.rule_kind, name: t?.label ?? "", due: calc.due, basis: calc.basis, steps: calc.steps, notes: calc.notes, proc_key: null, confirm: "none" }]} />
      )}
      {err && (
        <div className="banner banner-red" role="alert">
          {err}
        </div>
      )}
      <div className="modal-actions">
        <label className="cw-check">
          <input type="checkbox" checked={v.remind} onChange={(e) => setV({ ...v, remind: e.target.checked })} />
          到期前提醒我
        </label>
        <span className="spacer" />
        <button type="button" className="btn-ghost" onClick={p.onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy || !v.rule_kind || !v.start || !v.start_basis.trim()} onClick={() => void save()}>
          <BusyLabel busy={busy} busyText="正在保存…">
            {edit ? "保存" : "登记"}
          </BusyLabel>
        </button>
      </div>
    </Modal>
  );
}

/** 第二人独立核对：左边文书，右边两样——文书类型与送达日。 */
export function BlindCheck(p: { matterId: string; serviceId: string; opts: DeadlineOptions; today: string; docs: readonly CaseDoc[]; onClose: () => void; onDone: (b: BoardView) => void }) {
  const [svc, setSvc] = useState<{ document_version_id: string | null; registered_by_name: string } | null>(null);
  const [text, setText] = useState<string[] | null>(null);
  const [f, setF] = useState<ServedFacts>({ doc_type: "", served_on: "", foreign: false, simple: false, institution: null });
  const [result, setResult] = useState<{ match: boolean; diff: string[]; mine: DerivedDeadline[]; registered: DerivedDeadline[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    casework
      .blindService(p.matterId, p.serviceId)
      .then((r) => {
        setSvc(r);
        if (r.document_version_id)
          api
            .materialText(r.document_version_id)
            .then((x) => setText(x.paragraphs))
            .catch(() => setText([]));
      })
      .catch((e) => setErr((e as Error).message));
  }, [p.matterId, p.serviceId]);
  const doc = p.docs.find((d) => d.document_version_id === svc?.document_version_id);
  const lack = servedReady(f, p.today) ?? (f.doc_type === "arb_notice" && !f.institution ? "请选仲裁机构" : null);
  const submit = async (): Promise<void> => {
    setBusy(true);
    setErr(null);
    try {
      const r = await casework.checkService(p.matterId, p.serviceId, f);
      setResult(r);
      p.onDone(r.board);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="独立核对送达" size="xl" onClose={p.onClose}>
      {!svc && !err && <ListSkeleton rows={4} />}
      {svc && !result && (
        <div className="dl-blind">
          <div className="dl-blind-doc">
            <h3 className="section-title h-sub">{doc ? doc.filename : "送达的文书"}</h3>
            {!svc.document_version_id && <p className="muted">登记时没有选对应的材料：请找{svc.registered_by_name}要送达回证或文书原件，对着原件填。</p>}
            {svc.document_version_id && !text && <ListSkeleton rows={6} />}
            {text && text.length === 0 && <p className="muted">这份材料的文字没有读出来，请对着原件填。</p>}
            {text?.map((t, i) => <p key={i}>{t}</p>)}
          </div>
          <div className="dl-blind-form">
            <p className="cw-lead">{svc.registered_by_name}已登记过。请你不看他的结果，自己对着送达凭证填；填完两边比对。</p>
            <div className="form-grid dl-one">
              <FactsFields f={f} opts={p.opts} today={p.today} onChange={setF} />
            </div>
            <div className="modal-actions">
              {lack && <span className="muted">{lack}</span>}
              <button type="button" className="btn-primary" disabled={busy || !!lack} onClick={() => void submit()}>
                <BusyLabel busy={busy} busyText="正在比对…">
                  填好了，比对
                </BusyLabel>
              </button>
            </div>
          </div>
        </div>
      )}
      {result && (
        <div>
          <div className={`banner ${result.match ? "banner-green" : "banner-red"}`} role="status">
            {result.match ? "两边填的一样，这次送达的期限已由两人确认。" : `两边填的不一样：${result.diff.join("、")}。已经提醒${svc?.registered_by_name ?? "登记的人"}；他更正或重新保存后会再请你核对。`}
          </div>
          {result.match ? (
            <DerivedList items={result.mine} />
          ) : (
            <div className="dl-two">
              <div>
                <h3 className="section-title h-sub">按你填的</h3>
                <DerivedList items={result.mine} />
              </div>
              <div>
                <h3 className="section-title h-sub">按{svc?.registered_by_name ?? "登记的人"}填的</h3>
                <DerivedList items={result.registered} />
              </div>
            </div>
          )}
          <div className="modal-actions">
            <button type="button" className="btn-primary" onClick={p.onClose}>
              知道了
            </button>
          </div>
        </div>
      )}
      {err && (
        <div className="banner banner-red" role="alert">
          {err}
        </div>
      )}
    </Modal>
  );
}

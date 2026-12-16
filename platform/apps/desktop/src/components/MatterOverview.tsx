/**
 * 事项概览的阶段条与待办（v9.4 第 20 批；评审 C1 §3.2：事项是大本营——下一步做什么、卡在哪、谁在等我）。
 * - 阶段条：律师点选当前阶段（不由 AI 推断）；旁边是事件时点与地域——签发前按它们核对引用的适用版本与地方性规定（S-08）；
 * - 待办：从任务与成果推出的（等你确认、AI 已完成待你复核、待签发）；手工待办在“期限与分工”里记（V55），这里只写有几条。
 */
import { useCallback, useEffect, useState } from "react";
import { api, type Matter, type PendingCheck, type TodoList } from "../api.ts";
import { casework } from "../api-casework.ts";
import { nav } from "../App.tsx";
import { SCENARIO_LABELS, stanceLabel } from "../lib/labels.ts";
import { ALL_STAGES, eventDateProblem, STAGE_LABELS, stagesFor, type Stage } from "../lib/matter-stage.ts";
import { derivedTodoText } from "../lib/todos.ts";
import { notifyDataChanged } from "../lib/events.ts";
import { STANCE_OPTIONS } from "./NewMatter.tsx";
import { Select } from "./Select.tsx";
import { agentLabelFor, agentsLine, partiesDigest } from "../lib/parties.ts";
import { PartiesDialog, usePartiesInfo, type PartiesDocRow } from "./PartiesInfo.tsx";

export function StageStrip({ matter, readOnly, onChanged }: { matter: Matter; readOnly: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [eventDate, setEventDate] = useState(matter.event_date ?? "");
  const [region, setRegion] = useState(matter.region ?? "");
  const [stance, setStance] = useState(matter.stance);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const stages = stagesFor(matter.stance, matter.stage);
  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    setErr("");
    try {
      await api.updateMatter(matter.matter_id, patch);
      notifyDataChanged();
      onChanged();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const problem = eventDateProblem(eventDate);
  return (
    <div className="stage-strip">
      {/* 第 73 批（11c T13）：只读时不摆可点的阶段条（伪操作），只写当前阶段 */}
      {readOnly ? (
        <div className="stage-ro">
          当前阶段 <b>{matter.stage && matter.stage in STAGE_LABELS ? STAGE_LABELS[matter.stage as Stage] : "未填"}</b>
        </div>
      ) : (
      <div className="stage-line" role="radiogroup" aria-label="当前阶段">
        {stages.map((s) => (
          <button
            key={s}
            role="radio"
            aria-checked={matter.stage === s}
            className={`stage-step${matter.stage === s ? " on" : ""}`}
            disabled={readOnly || busy}
            onClick={() => void save({ stage: matter.stage === s ? null : s })}
            title={matter.stage === s ? "再点一次取消" : `当前阶段改为${STAGE_LABELS[s]}`}
          >
            {STAGE_LABELS[s]}
          </button>
        ))}
        {!readOnly && (
          <Select
            aria-label="其他阶段"
            value=""
            placeholder="其他阶段"
            onChange={(v) => v && void save({ stage: v })}
            options={ALL_STAGES.filter((s) => !stages.includes(s)).map((s: Stage) => ({ value: s, label: STAGE_LABELS[s] }))}
          />
        )}
      </div>
      )}
      {!editing ? (
        <div className="stage-facts">
          <span>
            我方地位 <b>{stanceLabel(matter.stance)}</b>
          </span>
          <span>
            事件时点 <b>{matter.event_date || "未填"}</b>
          </span>
          <span>
            地域 <b>{matter.region || "未填"}</b>
          </span>
          {!readOnly && (
            <button className="btn-link" onClick={() => setEditing(true)}>
              修改
            </button>
          )}
          {!matter.event_date && !readOnly && <span className="muted">填了以后，签发前按事件发生时的版本核对引用</span>}
        </div>
      ) : (
        <div className="stage-facts stage-edit">
          <label>
            我方地位
            <Select aria-label="我方地位" value={stance} placeholder="选择我方地位" onChange={setStance} options={STANCE_OPTIONS} />
          </label>
          <label>
            事件时点
            <input value={eventDate} onChange={(e) => setEventDate(e.target.value)} placeholder="2023-05 或 2023-05-06" aria-label="事件时点" size={14} />
          </label>
          <label>
            地域
            <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="如 上海市" aria-label="地域" size={10} maxLength={20} />
          </label>
          <button className="btn-ghost btn-sm" disabled={busy || !!problem} onClick={() => void save({ event_date: eventDate.trim() || null, region: region.trim() || null, ...(stance !== matter.stance ? { stance } : {}) }).then((ok) => ok && setEditing(false))}>
            保存
          </button>
          <button className="btn-link" onClick={() => { setEditing(false); setStance(matter.stance); setEventDate(matter.event_date ?? ""); setRegion(matter.region ?? ""); setErr(""); }}>
            取消
          </button>
          {problem && <span className="muted">{problem}</span>}
          {!problem && stance !== matter.stance && <span className="muted">以后起草、期限推算和导出前的核对都按新的地位来；已经写好的稿子不会跟着改</span>}
        </div>
      )}
      {err && <div className="banner banner-red">{err}</div>}
    </div>
  );
}

/**
 * 当事人信息（D-224）：事项里存一次、各文书首部自动带入。没填时一行安静的提示；填了每方一行（称谓 名称 · 已填几项），
 * 有委托诉讼代理人的下面再一行（第 64 批）。点开是 PartiesDialog，保存成本事项的一份材料（新版本替换旧版本）。
 */
export function PartiesInfoRow({ matter, docs, readOnly, onChanged }: { matter: Matter; docs: PartiesDocRow[]; readOnly: boolean; onChanged: () => void }) {
  const info = usePartiesInfo(docs);
  const [open, setOpen] = useState(false);
  const rows = info.parties ? partiesDigest(info.parties) : [];
  const label = agentLabelFor(null, info.text);
  return (
    <div className="pi-row">
      <span className="pi-k">当事人信息</span>
      {!info.doc ? (
        <span className="pi-v muted">{readOnly ? "还没有填当事人信息" : "还没有填当事人信息——起诉状、律师函等文书的首部会留【待填】"}</span>
      ) : info.loading ? (
        <span className="pi-v muted">载入中…</span>
      ) : rows.length > 0 ? (
        <span className="pi-v pi-list">
          {rows.map((r, i) => (
            <span key={i} className="pi-item">
              <span className="pi-item-main">
                <span className="pi-side">{r.role}</span>
                <span className="pi-name">{r.name}</span>
                <span className={`pi-state${r.missing.length > 0 ? " pi-state-due" : ""}`} title={r.missing.length > 0 ? `待补：${r.missing.join("、")}` : undefined}>
                  · 已填 {r.filled}/{r.expected}
                </span>
              </span>
              {r.agents.length > 0 && <span className="pi-agentline">{agentsLine(r.agents, label)}</span>}
            </span>
          ))}
        </span>
      ) : (
        <span className="pi-v muted">{info.parties ? "已建，还没有写内容" : "已填（格式改过，打开看原文）"}</span>
      )}
      {!readOnly && (
        <button className="btn-link pi-edit" onClick={() => setOpen(true)} disabled={info.loading}>
          {info.doc ? "修改" : "现在填"}
        </button>
      )}
      {open && (
        <PartiesDialog
          matter={matter}
          info={info}
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

/**
 * 统一待核清单（v9.4 第 21 批，主文 §6.4）：事实、审阅表、审查意见、论点、成果未决项、引用逐条决定一处列全，每项点了去处理。
 * onGo 由事项页给（切到“事实”、材料的表格审阅、打开工作台）；任务与成果直接跳转。
 */
export function PendingChecks({ matter, onGo, onCount, hideEmpty }: { matter: Matter; onGo?: (target: PendingCheck["target"]) => void; onCount?: (n: number) => void; hideEmpty?: boolean }) {
  const [list, setList] = useState<PendingCheck[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api
      .pendingChecks(matter.matter_id)
      .then((r) => {
        if (!live) return;
        setList(r.checks);
        onCount?.(r.checks.length);
      })
      .catch(() => {
        if (!live) return;
        setFailed(true);
        // 复核 Q8-11：读失败时告诉同一块里的待办“不是没有”，免得紧接着写“没有等你处理的事”
        onCount?.(-1);
      });
    return () => {
      live = false;
    };
  }, [matter.matter_id]);
  if (failed) return <p className="muted">待核清单没有读出来，请稍后再试。</p>;
  if (!list) return hideEmpty ? null : <p className="muted">载入中…</p>;
  if (list.length === 0) return hideEmpty ? null : <p className="muted">没有等你核的内容。</p>;
  const go = (t: PendingCheck["target"]) => {
    if ("run_id" in t) nav(`/run/${t.run_id}/${matter.matter_id}`);
    // 引用、待补占位在签发页核对；表格等不在签发页的，那一页会转到成果详情
    else if ("artifact_version_id" in t) nav(`/signoff/${t.artifact_version_id}`);
    else onGo?.(t);
  };
  return (
    <div className="todos" role="list" aria-label="待核清单">
      {list.map((c, i) => (
        <button key={i} role="listitem" className="todo-row todo-derived" onClick={() => go(c.target)} disabled={!onGo && !("run_id" in c.target) && !("artifact_version_id" in c.target)}>
          <span className="todo-mark" aria-hidden="true" />
          <span className="todo-title" title={c.text}>{c.text}</span>
          <span className="todo-meta todo-go">去处理</span>
        </button>
      ))}
    </div>
  );
}

export function MatterTodos({ matter, readOnly, othersCount = 0, onTodos }: { matter: Matter; readOnly: boolean; othersCount?: number; onTodos?: () => void }) {
  const [list, setList] = useState<TodoList | null>(null);
  const [assigned, setAssigned] = useState(0);
  const [failed, setFailed] = useState(false);
  const reload = useCallback(() => {
    api
      .todos(matter.matter_id)
      .then((r) => {
        setList(r);
        setFailed(false);
      })
      .catch(() => setFailed(true));
    casework
      .board(matter.matter_id)
      .then((b) => setAssigned(b.todos.filter((t) => t.status === "open").length))
      .catch(() => setAssigned(0));
  }, [matter.matter_id]);
  useEffect(reload, [reload]);
  if (failed) return <p className="muted">待办没有读出来，请稍后再试。</p>;
  if (!list) return <p className="muted">载入中…</p>;
  // 第 74 批修复 FX5（真实端到端验收 A·P3-8）：只读的事项（结案、只看、被移出、负责人已删除）不再列“复核 N 份草稿”这类他做不了的事
  const derived = readOnly ? [] : list.derived;
  // V55：待办只在“期限与分工”里记、派给谁也在那里改；这里只写有几条，不再另有一张能加能删的清单
  const open = list.open.length + assigned;
  const nothing = derived.length === 0 && open === 0;
  return (
    <div className="todos">
      {/* 与上面的待核合在“等你处理”里（第 27 批，评审 U2-29）：两边都空时才说“没有” */}
      {nothing && othersCount === 0 && <p className="muted">{readOnly ? "没有等你处理的事。" : "没有等你处理的事。AI 完成的任务会自动出现在这里，等你复核。"}</p>}
      {derived.map((d, i) => {
        const t = derivedTodoText(d, (s) => SCENARIO_LABELS[s] ?? "任务");
        return (
          <button
            key={`d${i}`}
            className="todo-row todo-derived"
            onClick={() => (d.artifact_version_id ? nav(`/review/${d.artifact_version_id}`) : d.run_id ? nav(`/run/${d.run_id}/${matter.matter_id}`) : undefined)}
          >
            <span className="todo-mark" aria-hidden="true" />
            <span className="todo-title" title={t.title}>{t.title}</span>
            <span className="todo-meta todo-go">{t.who}</span>
          </button>
        );
      })}
      {onTodos && (open > 0 || !readOnly) && (
        <button className="btn-link" onClick={onTodos}>
          {open > 0 ? `待办 ${open} 条，在“期限与分工”里` : "记一条待办"}
        </button>
      )}
    </div>
  );
}

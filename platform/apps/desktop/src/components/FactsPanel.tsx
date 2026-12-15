/**
 * 事项页 · 事实（v9.3 复核 R15B-01；第 55 批重做版式）：整理案卷（第一段）与 Agent 提交的事实都在这里，律师逐条确认或驳回。
 * 确认过的事实文书照写；还没确认的，助手起草时也会用（写得保守、列进核对清单），文书预览里标“未确认事实”；驳回的不再出现在文书里，可以撤销。
 * 第 75 批（V49 评审 §4 第 6 条）：页面说明照实际行为写（原句“只有你确认过的，才会被……采用”与内核起草不符）。
 *
 * 原先是一张五列表格：日期列太窄被折成两行（“2025-03-” / “10”），每行右侧上下叠着“确认”“驳回”两个同样大小的按钮，
 * 出处也被挤成两行——八条事实占满一屏，看不出先后。现在是一条按日期排的时间线：
 *  - 左边日期（等宽数字、不折行）+ 时间线圆点，中间事实原文，下面一行小字写金额、出处、序号；
 *  - 右边“确认”是主动作（一个按钮），“驳回”退为文字按钮；处理过的换成状态 +“撤销”；
 *  - 页首一行：三段筛选（带数量）+“全部确认”（两步确认，逐条提交）。
 *
 * V55 06 §6.1：在分析台里有三种看法——时间线（缺省）、按争点、给客户看的；每条事实另标对方的态度（对方已认、否认、未表态、对方说的、不用证明），
 * 点“详情”改。AI 列的标“AI 列的”；能不能给客户看缺省不能，只由律师勾。
 */
import { useEffect, useState, type ReactNode } from "react";
import { api, type FactRow } from "../api.ts";
import { clientFacts, factsByIssue, issueTag, stanceLabel, STANCE_HINT } from "../lib/analysis-page.ts";
import { FACTS_NOTE, factCounts, factRef, factSourceText, sortFactsByDate } from "../lib/facts.ts";
import { FACT_BADGE, FACT_SUP_LABEL } from "../lib/safe-preview.ts";
import { notifyDataChanged, onDataChanged } from "../lib/events.ts";
import { restoredPlain, restoreTokens } from "../lib/tokens.ts";
import type { Desk } from "./AnalysisDesk.tsx";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { AddFact, FactDetail } from "./FactForms.tsx";
import { Icon } from "./Icons.tsx";
import { BusyLabel, ListSkeleton } from "./Loading.tsx";
import { tokens } from "./Markdown.tsx";

type Show = "proposed" | "confirmed" | "rejected";
type Filter = Show | "all";
type Look = "time" | "issue" | "client";
const LOOKS: readonly (readonly [Look, string])[] = [["time", "时间线"], ["issue", "按争点"], ["client", "给客户看的"]];
/** 事实状态角标（第 75 批 D-332）：已确认 / 未确认的含义与成果预览一致（lib/safe-preview.ts FACT_BADGE）；驳回的写“已驳回”。 */
const FACT_STATE: Readonly<Record<Show, { label: string; title: string }>> = {
  confirmed: { label: FACT_SUP_LABEL.confirmed, title: FACT_BADGE.confirmed.meaning },
  proposed: { label: FACT_SUP_LABEL.proposed, title: FACT_BADGE.proposed.meaning },
  rejected: { label: "已驳回", title: "已驳回：律师判断这条记载不对或不采用，文书不会写进去；可以撤销。" },
};
const TABS: readonly [Filter, string][] = [
  ["all", "全部"],
  ["proposed", "待确认"],
  ["confirmed", "已确认"],
  ["rejected", "已驳回"],
];

export function FactsPanel({ matterId, docs, readOnly, desk }: { matterId: string; docs: readonly { document_version_id: string; filename: string; quarantined_at?: string | null }[]; readOnly: boolean; desk: Desk }) {
  const [facts, setFacts] = useState<FactRow[] | null>(null);
  const [show, setShow] = useState<Filter>("all");
  const [look, setLook] = useState<Look>("time");
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  /** 全部确认的进度（已提交几条 / 共几条）。 */
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  // 事实是 Agent 写的（代号形态）：与审查工作台、表格复核一样先还原再显示（V13 第 38 批真实走查 W5：“〔自然人·YDCE9A〕内部说明称……”原样显示，
  // 律师在这页看不出是谁说的；整理案卷撞时限没交出时间线文件时，这页就是唯一的时间线）。还原只在渲染进程内存里
  const [map, setMap] = useState<Map<string, string | null>>(new Map());
  const load = () =>
    api
      .facts(matterId)
      .then((r) => {
        setFacts(r.facts);
        const all = r.facts.map((f) => `${f.statement}\n${f.party ?? ""}\n${f.quote ?? ""}`).join("\n");
        if (all.includes("〔")) void restoreTokens(matterId, all).then(setMap).catch(() => {});
      })
      .catch((e: Error) => setMsg(e.message));
  useEffect(() => {
    void load();
    // AI 在后台读完材料、整理完，或别处改了事实：重取
    return onDataChanged(() => void load());
  }, [matterId]);
  const decide = async (f: FactRow, decision: "confirm" | "reject" | "reset") => {
    setBusy(f.fact_id);
    setMsg("");
    try {
      await api.decideFact(matterId, f.fact_id, decision);
      await load();
      // 第 75 批（D-332）：打开着的成果预览与复核页随之刷新事实角标
      notifyDataChanged();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  /** 全部确认：逐条提交（内核逐条留痕）；中途出错停下，已确认的保留。 */
  const confirmAll = async (list: FactRow[]) => {
    setMsg("");
    setBulk({ done: 0, total: list.length });
    try {
      for (let i = 0; i < list.length; i++) {
        await api.decideFact(matterId, list[i]!.fact_id, "confirm");
        setBulk({ done: i + 1, total: list.length });
      }
    } catch (e) {
      setMsg(`有一条没有确认成功，已停下：${(e as Error).message}`);
    } finally {
      setBulk(null);
      await load();
      notifyDataChanged();
    }
  };
  if (!facts) return msg ? <p className="muted">{msg}</p> : <ListSkeleton rows={4} label="正在读取事实" />;
  const n = factCounts(facts);
  const fileOf = new Map(docs.map((d) => [d.document_version_id, d.filename]));
  const attrs = desk.view.facts;
  const live = facts.filter((f) => f.status !== "rejected");
  const list = sortFactsByDate(show === "all" ? live : facts.filter((f) => f.status === show));
  const pending = list.filter((f) => f.status === "proposed");
  const locked = busy !== null || bulk !== null;
  const client = clientFacts(sortFactsByDate(facts), attrs);
  const row = (f: FactRow, key: string): ReactNode => {
    const st = stanceLabel(attrs[f.fact_id], desk.view.fact_labels);
    return (
      <li key={key} className={`fact-row fact-${f.status}`}>
        <time className="fact-date" dateTime={f.occurred_on ?? undefined}>{f.occurred_on ?? "日期不明"}</time>
        <span className="fact-dot" aria-hidden="true" />
        <div className="fact-body">
          {/* 第 77 批：状态是紧跟事实右上角的彩色上标（无边框、无底色），与成果预览同一说法同一颜色 */}
          <div className="fact-text">
            {tokens(f.statement, map)}
            <sup className={`fact-sup fact-sup-${f.status}`} title={FACT_STATE[f.status].title}>
              {FACT_STATE[f.status].label}
            </sup>
            {st && f.status !== "rejected" && (
              <span className={`pill pill-${st.tone}`} title={STANCE_HINT[attrs[f.fact_id]!.stance]}>
                {st.text}
              </span>
            )}
            {st && attrs[f.fact_id]!.ai && <span className="an-ai">AI 列的</span>}
          </div>
          <div className="fact-meta">
            {f.amount_yuan !== null && <span className="fact-amount">{f.amount_yuan.toLocaleString()} 元</span>}
            <span>{factSourceText(f, fileOf)}</span>
            {/* 第 79 批：引文落在扫描件认不准 / 校验不过的字上，确认前对照原件 */}
            {f.ocr_unclear && f.ocr_unclear.length > 0 && (
              <span className="fact-ocr" title={`扫描件此处识别不清，确认前请对照原件第 ${f.ocr_unclear[0]!.page_no} 页核对：${f.ocr_unclear.map((u) => u.context).join("；")}`}>
                原件识别不清：{f.ocr_unclear.map((u) => `“${u.text}”`).join("、")}
              </span>
            )}
            {attrs[f.fact_id]?.client && <span>可以给客户看</span>}
            {/* 序号（V16 第 41 批）：交付件里的“事实 12”就是这一条 */}
            {factRef(f) && <span className="fact-no">{factRef(f)}</span>}
            <button type="button" className="btn-link" aria-expanded={open === key} onClick={() => setOpen((x) => (x === key ? null : key))}>
              {open === key ? "收起 ▴" : "详情 ▾"}
            </button>
          </div>
          {open === key && <FactDetail f={f} text={restoredPlain(f.statement, map)} quote={f.quote ? restoredPlain(f.quote, map) : null} desk={desk} readOnly={readOnly} onClose={() => setOpen(null)} onSaved={() => void load()} />}
        </div>
        {!readOnly && (
          <div className="fact-actions">
            {f.status === "proposed" ? (
              <>
                <button className="btn-ghost btn-sm fact-confirm" disabled={locked} aria-busy={busy === f.fact_id} onClick={() => void decide(f, "confirm")}>
                  <Icon.check /> 确认
                </button>
                <button className="btn-link fact-reject" disabled={locked} onClick={() => void decide(f, "reject")}>
                  驳回
                </button>
              </>
            ) : (
              <>
                {f.status === "rejected" && (
                  <button className="btn-ghost btn-sm" disabled={locked} onClick={() => void decide(f, "confirm")}>
                    改为确认
                  </button>
                )}
                <button className="btn-link" disabled={locked} onClick={() => void decide(f, "reset")}>
                  撤销
                </button>
              </>
            )}
          </div>
        )}
      </li>
    );
  };
  return (
    <section className="facts">
      <div className="facts-head">
        <div className="facts-tabs" role="radiogroup" aria-label="怎么看">
          {LOOKS.map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={look === k} className={`facts-tab${look === k ? " on" : ""}`} onClick={() => setLook(k)}>
              {l}
            </button>
          ))}
        </div>
        {look !== "client" && (
          <div className="an-chips" role="radiogroup" aria-label="事实状态">
            {TABS.map(([k, l]) => (
              <button key={k} type="button" role="radio" aria-checked={show === k} className={`an-chip${show === k ? " on" : ""}`} onClick={() => setShow(k)}>
                {l} {k === "all" ? live.length : n[k]}
              </button>
            ))}
          </div>
        )}
        {!readOnly && look !== "client" && (
          <span className="facts-bulk">
            {bulk ? (
              <span className="muted" role="status">
                <BusyLabel busy>正在确认 {bulk.done} / {bulk.total}…</BusyLabel>
              </span>
            ) : (
              pending.length > 1 && <ConfirmButton label={`全部确认（${pending.length}）`} question="逐条看过原文了吗？确认后文书会直接采用。" confirmLabel="都看过了，确认" danger={false} className="btn-ghost btn-sm" disabled={locked} onConfirm={() => confirmAll(pending)} />
            )}
            {!desk.locked && !adding && (
              <button type="button" className="btn-ghost btn-sm" onClick={() => setAdding(true)}>
                加一条
              </button>
            )}
          </span>
        )}
      </div>
      {look === "client" ? (
        <p className="facts-note muted">只列你勾了“可以给客户看”、已经确认、并且有材料出处的事实，不带内部状态和策略。这里只供查看，不会发给客户。{client.held.length > 0 && `另有 ${client.held.length} 条勾了、但还没确认或没有出处，没列进来。`}</p>
      ) : (
        <p className="facts-note muted">{FACTS_NOTE}</p>
      )}
      {adding && look !== "client" && <AddFact desk={desk} docs={docs} onClose={() => setAdding(false)} onSaved={() => void load()} />}
      {look === "client" ? (
        client.show.length === 0 ? (
          <div className="facts-empty muted">还没有可以给客户看的事实。在时间线里打开一条的“详情”，勾上“可以给客户看”。</div>
        ) : (
          <ol className="facts-line" aria-label="给客户看的事实，按日期排列">
            {client.show.map((f) => (
              <li key={f.fact_id} className="fact-row">
                <time className="fact-date" dateTime={f.occurred_on ?? undefined}>{f.occurred_on ?? "日期不明"}</time>
                <span className="fact-dot" aria-hidden="true" />
                <div className="fact-body">
                  <div className="fact-text">{tokens(f.statement, map)}</div>
                  <div className="fact-meta">
                    <span>{factSourceText(f, fileOf)}</span>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )
      ) : list.length === 0 ? (
        <div className="facts-empty muted">
          {facts.length === 0 ? (desk.locked ? "还没有事实。" : "还没有事实。让 AI 把材料读一遍，有日期的会放到这里；也可以自己加，或在首页做一次“整理案卷”。") : show === "proposed" ? "没有待确认的事实。" : show === "confirmed" ? "还没有确认过的事实。" : show === "rejected" ? "没有驳回的事实。" : "事实都驳回了。"}
        </div>
      ) : look === "issue" ? (
        factsByIssue(list, attrs, desk.view.issues).map((g) => (
          <div key={g.issue?.issue_id ?? "rest"} className="an-issue">
            <h3 className="an-issue-h">
              {g.issue ? (
                <>
                  <span className="an-tag">{issueTag(g.issue)}</span>
                  <span>{g.issue.text}</span>
                </>
              ) : (
                <span className="muted">还没对到争点的（{g.facts.length}）</span>
              )}
            </h3>
            <ol className="facts-line">{g.facts.map((f) => row(f, `${g.issue?.issue_id ?? "rest"}:${f.fact_id}`))}</ol>
          </div>
        ))
      ) : (
        <ol className="facts-line" aria-label={`${TABS.find(([k]) => k === show)![1]}的事实，按日期排列`}>
          {list.map((f) => row(f, f.fact_id))}
        </ol>
      )}
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
    </section>
  );
}

/**
 * 数据去向卡（第 03 篇 §8.4）：一句话汇总本任务向哪里发了什么（文档、段落、字数、代号数；检索条数与改写；抓取页数与域名；
 * 执行域运行次数），可展开到逐条记录——查询原文只在本机显示；请求 ID 可对账。
 */
import { useEffect, useState } from "react";
import { api, type EgressRecord, type EgressSummary } from "../api.ts";
import { ACTIVITY_STATS_TEXT, destLabelOf, fmtTime, fmtWhen, TOKEN_CATEGORY_LABELS } from "../lib/labels.ts";
import { tokens as renderTokens } from "./Markdown.tsx";

export function DataFlowCard({ runId, tokenMap, refreshKey }: { runId: string; tokenMap?: Map<string, string | null>; refreshKey?: unknown }) {
  const [sum, setSum] = useState<EgressSummary | null>(null);
  const [records, setRecords] = useState<EgressRecord[] | null>(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState("");
  // 结果不明（待核对）的记录数（复核 S6B-02：对账要在任务的“数据去向”里就能做，不只在管理员的诊断页）
  const [unknownCount, setUnknownCount] = useState(0);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.egressSummary(runId).then(setSum).catch((e) => setErr(e.message));
    if (open) api.egressRecords({ runId }).then((r) => setRecords(r.records)).catch(() => {});
    api
      .egressUnresolved()
      .then((r) => setUnknownCount(r.records.filter((x: any) => x.run_id === runId && x.reconcile !== "done").length))
      .catch(() => setUnknownCount(0));
  }, [runId, open, refreshKey, tick]);
  const reconcile = async (recordId: string, resolution: "confirmed_sent" | "not_sent" | "unknown") => {
    setBusy(true);
    try {
      await api.egressReconcile(recordId, resolution);
      setTick((n) => n + 1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (err) return <p className="muted">{err}</p>;
  if (!sum) return <p className="muted">载入中…</p>;
  return (
    <div className="dataflow">
      <p className="df-sentence">{sum.sentence}</p>
      <div className="df-grid">
        {/* 律师语言（v9.2 §4.4；Y4 #19 / 10-13 P1-12）：说“发给谁、换掉了什么、有没有没发出去的”，不出现系统术语 */}
        <Stat k="发给 AI（次）" v={sum.model.requests} sub={`共约 ${sum.model.chars.toLocaleString()} 字（含给 AI 的工作说明）`} />
        {/* 12-09 评审：类别与页头胶囊同一来源（这次实际换了哪几类）；“处”按请求累计，写明会重复计入 */}
        <Stat
          k="换成代号（处，按请求累计）"
          v={Object.values(sum.model.tokens_present).reduce((a, b) => a + b, 0)}
          sub={`${Object.entries(sum.model.tokens_present).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([k]) => TOKEN_CATEGORY_LABELS[k] ?? k).join("、") || "没有当事人信息"}；同一处每次请求都计一次`}
        />
        <Stat k="联网查资料（次）" v={sum.search.sent} sub={`去掉当事人名称 ${sum.search.generalized} · 经你确认按原文 ${sum.search.confirmed_original} · 没有发出 ${sum.search.blocked}`} />
        {/* 第 78 批：专业数据库检索（本所订阅的北大法宝、威科先行与平台库）单列——原先不计，律师看到“联网查资料 0” */}
        {(sum.databases?.sent ?? 0) + (sum.databases?.blocked ?? 0) > 0 && (
          <Stat k="查专业数据库（次）" v={sum.databases!.sent} sub={`${sum.databases!.sources.join("、")}${sum.databases!.blocked ? ` · 没有发出 ${sum.databases!.blocked}` : ""}`} />
        )}
        <Stat k="打开网页（页）" v={sum.fetch.pages} sub={`${sum.fetch.domains.length} 个网站 · 没有打开 ${sum.fetch.blocked}`} />
        <Stat k="本机计算（次）" v={sum.exec.runs} sub="在你的电脑上运行，不联网" />
      </div>
      {sum.blocked.length > 0 && (
        <div className="df-blocked">
          有 {sum.blocked.length} 次没有发出（软件在发出前拦下）：{[...new Set(sum.blocked.map((b) => reasonLabel(b.reason)))].join("、")}
        </div>
      )}
      {unknownCount > 0 && (
        <div className="df-blocked">
          有 {unknownCount} 条记录不能确定是否已发出（发送途中软件中断）。请展开逐条记录，按你的判断逐条登记“已发出 / 没有发出 / 无法确定”（只登记结论，不会重发）。
        </div>
      )}
      {/* 第 75 批（V49）：使用统计如实披露（内核 services/activity-outbox.ts；本批缺省开启，是否给律所管理员关闭开关待拍板） */}
      <p className="muted df-activity">
        使用统计：{ACTIVITY_STATS_TEXT}。没有登录中软账号的不发；团队管理员只看得到全所合计，可以整体关闭，关闭后不发。
      </p>
      <button className="btn-link" onClick={() => setOpen(!open)}>{open ? "收起逐条记录" : "展开逐条记录"}</button>
      {open && records && (
        <div className="df-records">
          {records.length === 0 && <p className="muted">本任务没有内容离开这台电脑。</p>}
          {records.map((r) => {
            const note = parseNote(r.note);
            return (
              <div key={r.record_id} className={`df-rec df-${r.outcome ?? "sent"}`}>
                <div className="df-rec-head">
                  <b>{r.use ? `${r.use} · ` : ""}{destLabelOf(r)}</b>
                  <span className="muted" title={fmtTime(r.created_at)}>{fmtWhen(r.created_at)} · {r.foreign && (r.outcome === "unknown" || r.completed === 0) ? "以同事电脑为准" : outcomeLabel(r.outcome)}</span>
                </div>
                {note.purpose === "model" && (
                  <div className="df-line">{r.segments} 个文本片段 · {r.chars.toLocaleString()} 字 · 代号 {Object.values(r.pseudonym_counts ?? {}).reduce((a: number, b: any) => a + Number(b), 0)} 处{note.model ? ` · ${note.model}` : ""}</div>
                )}
                {note.purpose === "model" && note.suspected_names && Number(note.suspected_names.high) + Number(note.suspected_names.medium) > 0 && (
                  <div className="df-line df-warn">
                    发送前复查：另有 {Number(note.suspected_names.high) + Number(note.suspected_names.medium)} 处像姓名的原文没有替换为代号，已随这次请求发出。
                    在事项的“当事人”里补上这些人，之后的发送会自动替换。
                  </div>
                )}
                {note.query && (
                  <div className="df-line">
                    查询原文（只在本机）：<span className="mono">{renderTokens(String(note.query.original ?? ""), tokenMap)}</span>
                    {note.query.sent && note.query.sent !== note.query.original ? <> → 发出：<span className="mono">{note.query.sent}</span></> : null}
                  </div>
                )}
                {note.url && <div className="df-line mono">{note.url.requested}{note.url.final && note.url.final !== note.url.requested ? ` → ${note.url.final}` : ""}</div>}
                {note.reason && r.outcome !== "sent" && <div className="df-line">原因：{reasonLabel(note.reason)}</div>}
                {note.approval_id && <div className="df-line">依据：你的确认（{String(note.approval_id).slice(0, 12)}…）</div>}
                {note.usage_note && <div className="df-line muted">{note.usage_note}</div>}
                {/* 第 74 批：同事电脑上发起的任务——记录只读，是否发出以他电脑上的为准 */}
                {r.foreign && <div className="df-line muted">{r.by_name ? `${r.by_name}的任务` : "同事的任务"}：同事电脑上发出，这里只读；结果以他电脑上的记录为准，不用你核对</div>}
                {!r.foreign && r.outcome === "unknown" && note.reconcile === "done" && (
                  <div className="df-line muted">已登记：{note.resolution === "confirmed_sent" ? "已发出" : note.resolution === "not_sent" ? "没有发出" : "无法确定"}</div>
                )}
                {!r.foreign && r.outcome === "unknown" && note.reconcile !== "done" && (
                  <div className="df-line">
                    这条是否已发出：
                    {(["confirmed_sent", "not_sent", "unknown"] as const).map((res) => (
                      <button key={res} className="btn-link" disabled={busy} onClick={() => void reconcile(r.record_id, res)}>
                        {res === "confirmed_sent" ? "已发出" : res === "not_sent" ? "没有发出" : "无法确定"}
                      </button>
                    ))}
                  </div>
                )}
                <div className="df-line mono muted" title={r.sent_sha256 ? `发出内容（换成代号之后）的 SHA-256：${r.sent_sha256}` : undefined}>
                  请求 {(r.request_id ?? "—").slice(0, 24)}
                  {r.sent_sha256 ? ` · 内容摘要 ${r.sent_sha256.slice(0, 16)}…` : ""}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** V55 S1：不挂事项发出过什么（问答、通用办公）。只有本人看得到，不随“数据去向说明”打印给客户。 */
export function PersonalFlow() {
  const [rows, setRows] = useState<EgressRecord[] | null>(null);
  const [err, setErr] = useState("");
  const load = () => {
    if (rows) return;
    api.egressPersonal().then((r) => setRows(r.records)).catch((e) => setErr((e as Error).message));
  };
  return (
    <details className="dfx-fold no-print" onToggle={(e) => e.currentTarget.open && load()}>
      <summary>
        <span className="dfx-fold-title">不挂事项时发出过什么</span>
        <span className="dfx-fold-sum">问答、通用办公，从这台电脑发出的；只有你看得到，不会打印出来</span>
      </summary>
      <div className="dfx-fold-body df-records">
        {err && <p className="muted" role="alert">没有载入成功：{err}</p>}
        {!err && !rows && <p className="muted">载入中…</p>}
        {rows?.length === 0 && <p className="muted">还没有发出过。挂在事项里的，看各任务的“数据去向”。</p>}
        {rows?.map((r) => (
          <div key={r.record_id} className={`df-rec df-${r.outcome ?? "sent"}`}>
            <div className="df-rec-head">
              <b>{r.use ? `${r.use} · ` : ""}{destLabelOf(r)}</b>
              <span className="muted" title={fmtTime(r.created_at)}>{fmtWhen(r.created_at)} · {outcomeLabel(r.outcome)}</span>
            </div>
            <div className="df-line">{r.chars.toLocaleString()} 字{Object.values(r.pseudonym_counts ?? {}).reduce((a, b) => a + Number(b), 0) > 0 ? ` · 换成代号 ${Object.values(r.pseudonym_counts).reduce((a, b) => a + Number(b), 0)} 处` : ""}</div>
            <div className="df-line mono muted" title={r.sent_sha256 ? `发出内容的 SHA-256：${r.sent_sha256}` : undefined}>
              请求 {(r.request_id ?? "—").slice(0, 24)}
              {r.sent_sha256 ? ` · 内容摘要 ${r.sent_sha256.slice(0, 16)}…` : ""}
            </div>
          </div>
        ))}
        {rows?.length === 200 && <p className="muted">只列最近 200 条。</p>}
      </div>
    </details>
  );
}

function Stat({ k, v, sub }: { k: string; v: number; sub: string }) {
  return (
    <div className="df-stat">
      <div className="df-k">{k}</div>
      <div className="df-v">{v}</div>
      <div className="df-sub">{sub}</div>
    </div>
  );
}

function parseNote(n: string | null): Record<string, any> {
  try {
    return JSON.parse(n ?? "{}");
  } catch {
    return {};
  }
}

function outcomeLabel(o: string | undefined): string {
  return ({ sent: "已发出", blocked: "已拦截（未发出）", failed: "失败", unknown: "不确定是否已发出（管理员会核实）", mock: "本机示例" } as Record<string, string>)[o ?? "sent"] ?? o ?? "";
}

export function reasonLabel(r: string): string {
  const map: Record<string, string> = {
    search_entity_requires_confirmation: "检索式含当事人（须确认或改写）",
    search_l3a_each_query: "敏感事项检索须逐条确认",
    search_forbidden_l3b: "当事人限制事项禁止检索",
    person_name_in_url: "网址含自然人姓名",
    party_entity_in_url: "网址含当事人",
    token_in_url: "网址含事项代号",
    identifier_in_url: "网址含证件或账号",
    fetch_domain_not_allowlisted: "新域名未经确认",
    redirect_domain_not_allowlisted: "跳转到未经确认的域名",
    address_not_public: "要打开的是本机或内网地址：为防止读到内网资料，软件不让 AI 访问",
    basis_pending_no_egress: "依据待确认",
    media_requires_approval: "图片会原样发给 AI，需要你确认",
    unknown_content_block: "未知内容类型",
    aborted: "已中止",
    seat_unavailable: "本所账号暂不可用",
    search_upstream_unavailable: "检索服务暂不可用",
    query_empty_after_generalization: "去掉当事人信息后查询为空",
  };
  // 未登记的原因不把内部代码直接给律师看（代码仍在逐条记录的请求编号里可对账）
  return map[r] ?? "其他原因";
}

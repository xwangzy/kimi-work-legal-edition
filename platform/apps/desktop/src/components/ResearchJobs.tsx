/**
 * 第 77 批（D-374/D-376）：本事项的专业数据库检索任务——发起靠任务里的确认卡（逐次确认），这里只列状态、取消与去向。
 * 结果只存在这台电脑；“未检出”只说明该库在该接口下没有记录，不等于没有风险（D-376）。没有配置或没有任务时不出这一块。
 */
import { useEffect, useState } from "react";
import { api, onKernelEvent, type ResearchJob } from "../api.ts";
import { fmtTime, fmtWhen, RESEARCH_SOURCE_LABEL } from "../lib/labels.ts";

const STATUS: Record<ResearchJob["status"], string> = { queued: "排队中", running: "正在查询", done: "已完成", failed: "没有完成", cancelled: "已取消" };

export function researchCallsText(fees: ResearchJob["fees"]): string {
  const calls = Object.entries(fees?.calls ?? {}).filter(([, n]) => Number(n) > 0);
  return calls.length ? calls.map(([k, n]) => `${RESEARCH_SOURCE_LABEL[k] ?? k} ${n} 次`).join("、") : "";
}

export function ResearchJobs({ matterId }: { matterId: string }) {
  const [jobs, setJobs] = useState<ResearchJob[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    api
      .researchJobs(matterId)
      .then((r) => live && setJobs(r.configured ? r.jobs : []))
      .catch(() => live && setJobs([]));
    return () => {
      live = false;
    };
  }, [matterId, tick]);
  useEffect(() => onKernelEvent((m) => m?.type === "research.changed" && m.matter_id === matterId && setTick((n) => n + 1)), [matterId]);
  // 运行中的任务：每 15 秒刷新一次（内核结束时也会广播）
  const running = (jobs ?? []).some((j) => j.status === "running" || j.status === "queued");
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, [running]);
  if (!jobs || jobs.length === 0) return null;
  const cancel = (j: ResearchJob) => {
    setBusy(j.job_id);
    setErr("");
    api
      .researchCancel(matterId, j.job_id)
      .then(() => setTick((n) => n + 1))
      .catch((e) => setErr((e as Error).message))
      .finally(() => setBusy(null));
  };
  return (
    <section className="dl-task rs-jobs" aria-label="专业数据库检索">
      <div className="dl-task-head">
        <span className="dl-task-name">专业数据库检索</span>
        <span className="dl-task-meta">结果只存在这台电脑上，是待核实的外部记录；“未检出”不等于没有风险</span>
      </div>
      {err && <div className="banner banner-red">{err}</div>}
      <div className="dl-rows">
        {jobs.map((j) => {
          const calls = researchCallsText(j.fees);
          return (
            <div key={j.job_id} className="dl-row dl-row-sub rs-job">
              <div className="rs-job-main">
                <div className="rs-job-summary">{j.summary}</div>
                <div className="dl-task-meta">
                  <span title={fmtTime(j.created_at)}>{fmtWhen(j.created_at)}</span>
                  {" · "}
                  <span className={`rs-status rs-${j.status}`}>{STATUS[j.status] ?? j.status}</span>
                  {j.sources.length > 0 && <> · {j.sources.map((s) => RESEARCH_SOURCE_LABEL[s] ?? s).join("、")}</>}
                  {j.counts && (
                    <>
                      {" · "}有记录 {j.counts.ok} 项 · 未检出 {j.counts.empty} 项{j.counts.error > 0 ? ` · 调用失败 ${j.counts.error} 项` : ""}
                    </>
                  )}
                  {calls && <> · 数据库调用：{calls}</>}
                </div>
                {j.error && j.status !== "done" && <div className="dl-task-meta">{j.error.message}</div>}
                {j.problems > 0 && <div className="dl-task-meta">校验时剔除或降级了 {j.problems} 处不合格的记录（没有原始数据或来源不在授权范围）</div>}
              </div>
              <div className="dl-task-actions">
                {(j.status === "running" || j.status === "queued") && (
                  <button className="btn-link" disabled={busy === j.job_id} onClick={() => cancel(j)}>
                    取消
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

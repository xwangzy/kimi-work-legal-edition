/**
 * 任务执行态（第 03 篇 §4.3 三栏：左 材料与覆盖；中 计划、进度、澄清、确认卡、子任务；右 成果预览与文件历史；§8.3 执行域徽标；§8.4 数据去向卡）。
 * 事件先落本机事项账本，本页按游标续读；离开本页不会取消任务。确认卡独立于聊天文本（模型文本里的“已批准”不触发权限）。
 */
import { LearnedUsed } from "../components/LearnedUsed.tsx";
import { RunKeep } from "../components/RunKeep.tsx";
import { docHref, isWord, signHref } from "../lib/doc-page.ts";
import { onDataChanged } from "../lib/events.ts";
import { downloadPlan } from "../lib/download.ts";
import { isSendEnter } from "../lib/send-key.ts";
import { ConfirmButton } from "../components/ConfirmButton.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MaterialPicker } from "../components/MaterialPicker.tsx";
import { visibleMaterials } from "../lib/material-folder.ts";
import { api, onKernelEvent, type MaterialImportResult, type ApprovalCard, type QuestionCard, type RunEvent, type RunMode, type RunProgress, type SendSummaryView, type UnresolvedOperation } from "../api.ts";
import { SendSummary } from "../components/SendSummary.tsx";
import { nav } from "../App.tsx";
import { issuesPath } from "../lib/signoff-page.ts";
import { ApprovalCardView, QuestionCardView } from "../components/Cards.tsx";
import { DataFlowCard, reasonLabel } from "../components/DataFlow.tsx";
import { Icon } from "../components/Icons.tsx";
import { Markdown, tokens as renderTokens } from "../components/Markdown.tsx";
import { PreviewError, SafePreview } from "../components/SafePreview.tsx";
import { ReviewWorkbench } from "../components/ReviewWorkbench.tsx";
import { ARTIFACT_STATUS_LABELS, CITE_STATE_LABELS, fileListName, EFFECTIVENESS_LABELS, fmtShortTime, fmtTime, jurisdictionLabel, MODE_LABELS, RUN_STATUS_LABELS, resumeTitle, runName, stanceLabel, stepTime, stripMarkdownInline, TERMINAL_STATUSES, TOKEN_CATEGORY_LABELS } from "../lib/labels.ts";
import type { LengthTarget } from "../api-matter-ask.ts";
import { lengthText, overText } from "../lib/length-target.ts";
import { LengthPick } from "../components/LengthPick.tsx";
import { cutKeepingTokens, forgetRestored, restoredPlain, restoreTokens } from "../lib/tokens.ts";
import { leadWithAmount, spaceDigitsCjk, summaryClip } from "../lib/summary-clip.ts";
import { followUpMaterialsText, nextScenarios, scenarioOfRun, type BusinessLine } from "../lib/scenarios.ts";
import { currentBadges } from "../lib/badges.ts";
import { engineHeartbeatMs, hasProgress, mergeProgress, phaseLine, progressActivityKey, progressTexts, retryStoppable, silenceMs, stallThresholdMs, progressView, type ProgressViewModel } from "../lib/progress.ts";
import { buildSteps, foldDoneSteps, groupSubtaskSteps, keyStepKeys, mergeRepeatSteps, problemSteps, processSummary, reusedArtifacts, sentByToolCall, toolLabel, type SentInfo, type Step } from "../lib/timeline.ts";
import { busyRunOfError } from "../lib/start-block.ts";
import { methodLine, methodShort } from "../lib/run-method.ts";
import { Select } from "../components/Select.tsx";
import { artifactOptionOrder, currentFiles, queuedText, rightCollapsed, rightTabs, type RightTab } from "../lib/run-pane.ts";
import { PROCESS_KINDS, isEarlierRun, isPrimaryFile } from "../lib/deliverables.ts";
import { FileTypeTag } from "../components/ArtifactRow.tsx";
import { type FactMarkView } from "../lib/citation-review.ts";
import { factMarksText, previewMarksOf, summaryFactsLine, withDecidedCitations, type ArtifactMarks } from "../lib/preview-marks.ts";
import { CitationClaims } from "../components/CitationClaims.tsx";
import { DraftPartsPanel } from "../components/DraftPartsPanel.tsx";
import { casework, type DraftPartsView } from "../api-casework.ts";
import { mayHaveParts, partsText } from "../lib/draft-parts.ts";
import { RunRecorded } from "../components/RunRecorded.tsx";
import { Breadcrumb } from "../components/Breadcrumb.tsx";
import { KimiPulse, useElapsed, WaitBlock } from "../components/Loading.tsx";
import { KimiMark } from "../components/Brand.tsx";
import { fmtWait } from "../lib/waiting.ts";
// 滚动到新卡片：系统要求减少动效时直接跳到位（盘点：此前平滑滚动不受“减少动效”控制）
import { scrollBehavior } from "../lib/ui-prefs.ts";
import "../styles-run.css";
import { goalPreview, goalRows } from "../lib/goal-brief.ts";
import { OutlineConfirm } from "../components/OutlineConfirm.tsx";
import { refundLine } from "../lib/firm-usage.ts";
import { countOpponent, mostlyUndecided, undecidedLine } from "../lib/issues-page.ts";
import { confirmAndAnswer, outlineAnswer, outlineQuestion, type OutlineView } from "../lib/outline.ts";
import { pendingReviewSuggestions, REVIEW_APPLY_HEAD, REVIEW_LEVEL_LABEL, reviewApplyText } from "../lib/review-suggestions.ts";
import { scopedKey } from "../lib/profile-scope.ts";

/** 页面标题：场景卡名；律师自己描述的任务用描述前 30 字，悬停看全文（Z3 #21、V-g；第 26 批 runName）。 */
function runTitle(run: any): string {
  return runName(run);
}

/** 宿主事件中在途的工具与执行域（执行位置徽标的事实之一）。 */
function openToolsOf(events: RunEvent[]): { openTools: string[]; execOpen: boolean } {
  const open = new Map<string, string>();
  let execOpen = false;
  for (const e of events) {
    if (e.type === "agent.tool_started") open.set(String(e.payload.tool_call_id), String(e.payload.tool));
    if (e.type === "agent.tool_result") open.delete(String(e.payload.tool_call_id));
    if (e.type === "agent.exec.queued") execOpen = true;
    if (e.type === "agent.exec.finished") execOpen = false;
  }
  return { openTools: [...open.values()], execOpen };
}


/** 正文前三行（去掉 Markdown 标题、列表、表格与行内记号），用于中栏摘要（UIUX 增量评审 D-1；v9.4 走查：摘要里露出“**须核验**”）。 */
function summaryLines(text: string): string[] {
  const all = text
    .split(/\r?\n/)
    .filter((l) => !/^\s*\|/.test(l) && !/^\s*[-:| ]{3,}\s*$/.test(l))
    .map((l) => stripMarkdownInline(l.replace(/^\s*(#+\s*|[-*+]\s+|>\s*)/, "")).trim())
    // “最新成果：”这类只起引导作用的短行，后面跟的清单不在摘要里，单独留着像没写完
    .filter((l) => l.length > 0 && !(l.length <= 16 && /[：:]$/.test(l)));
  // 第 71 批第二轮（区域 8）：摘要是模型答复的前几行——展示时把答复里第一个含金额的句子提到第一行（不改答复本身），数字与汉字间加空格；
  // 第 71 批：截到句末，不在“净...”这种关键数字前硬截
  return leadWithAmount(all).map((l) => summaryClip(spaceDigitsCjk(l)));
}

/** 律师在首页选的业务线（只读本机偏好；读不到返回 null）。 */
function homeLine(): BusinessLine | null {
  try {
    const v = window.localStorage.getItem(scopedKey("kwl.home.line"));
    return v === "litigation" || v === "transactional" || v === "inhouse" ? v : null;
  } catch {
    return null;
  }
}

/** 下载按钮按文件类型说清下载的是什么（D-2）；Markdown 成果下载成 Word（B-4）。 */
function downloadLabel(filename: string): string {
  return downloadPlan(filename).label;
}

/** “接着做”这一轮任务的说明（第 78 批；内核另在前面加固定的续跑指示）。 */
const RESUME_GOAL = "接着上一轮没做完的部分继续做，做完照原任务交出文书";

export function RunView({ runId, matterId }: { runId: string; matterId: string }) {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [status, setStatus] = useState("queued");
  // 第一次取到任务状态之前不显示状态（第 51 批：原先初值“排队中”，打开任何任务——包括早已完成的——都先闪一下“排队中”再整页跳）
  const [runLoaded, setRunLoaded] = useState(false);
  // 排队原因（V18 第 43 批）：前面有几个任务在等律师确认或回答
  const [waitingAhead, setWaitingAhead] = useState(0);
  const [run, setRun] = useState<any>(null);
  const [artifacts, setArtifacts] = useState<any[]>([]);
  const [docs, setDocs] = useState<any[]>([]);
  const [unresolved, setUnresolved] = useState<UnresolvedOperation[]>([]);
  const [approvals, setApprovals] = useState<ApprovalCard[]>([]);
  const [questions, setQuestions] = useState<QuestionCard[]>([]);
  // 起草前的论点与依据（C-04）：本任务待确认的提纲
  const [outline, setOutline] = useState<OutlineView | null>(null);
  /** 本任务的提纲已确认、且没有新的待确认提纲（第 34 批：提问卡里的“已确认”题据此自动选上；原先只记待确认的提纲，一确认就变成 null，锁随之消失） */
  const [outlineConfirmed, setOutlineConfirmed] = useState(false);
  const [stateVersion, setStateVersion] = useState<number | null>(null);
  const [egressInflight, setEgressInflight] = useState<{ model: number; search: number; fetch: number } | null>(null);
  const [matter, setMatter] = useState<any>(null);
  const [tab, setTab] = useState<RightTab>("artifact");
  const [selected, setSelected] = useState<string | null>(null);
  // 预览记下属于哪个成果版本（第 62 批）：切换成果时先显示“正在载入”，不再把上一份的预览留在新选项下；失败给原因与重试
  const [preview, setPreview] = useState<{ id: string; filename: string; text: string; office?: boolean } | null>(null);
  const [previewErr, setPreviewErr] = useState<{ id: string; message: string } | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [previewSince, setPreviewSince] = useState<number | null>(null);
  // 本任务提交的风险卡（按合同分组）；打开审查工作台时整页切换
  const [risk, setRisk] = useState<{ total: number; highOpen: number; decided: number; docs: string[]; unlinked: number; bySeverity: { high: number; mid: number; low: number }; top: { severity: string; issue: string }[] } | null>(null);
  // 中栏“审查意见”入口带主按钮时，同屏其余动作都降为次按钮（每屏最多一个主按钮，Y4 V-5）
  const hasRiskEntry = !!risk && risk.docs.length > 0;
  // 本任务最新的 Word 修订稿（审查意见全部处理完后，首屏主按钮下载它；Z3 评审 #3）
  const revision = useMemo(() => [...artifacts].filter((a) => a.kind === "revision_draft").sort((a, b) => Number(b.kind_version ?? b.version) - Number(a.kind_version ?? a.version))[0] ?? null, [artifacts]);
  // 成果是否已取过一次（D-5：区分“加载中”与“确实没有”）
  const [artifactsLoaded, setArtifactsLoaded] = useState(false);
  // 律师是否自己点过右栏标签（有风险卡时缺省显示审查摘要，D-3；点过之后不再自动切换）
  const tabTouched = useRef(false);
  /** 律师手动展开过收起的右栏（Z3 #11）。 */
  const [paneOpened, setPaneOpened] = useState(false);
  // 窄屏材料弹出层（N-1）
  const [matsOpen, setMatsOpen] = useState(false);
  /** 打开的审查工作台：doc 为 null 表示“未关联合同的意见”。 */
  const [workbench, setWorkbench] = useState<{ doc: string | null } | null>(null);
  // 正在生成的回复（流式；运行中每秒随待决卡片一起取）
  const [liveText, setLiveText] = useState<string>("");
  // 起草按节交付（V55 B2b）：已经写好、还没合成文书的几节
  const [drafts, setDrafts] = useState<DraftPartsView[]>([]);
  const seenEvents = useRef<RunEvent[]>([]);
  // 过程快照（K7-P：工作清单、子任务、后台任务、上下文整理、模型重试）
  const [progress, setProgress] = useState<RunProgress | null>(null);
  // 引擎心跳单独保存（复核 S6B-01：过程快照内容不变时保留旧对象，心跳不能跟着被丢掉）
  const [heartbeat, setHeartbeat] = useState(0);
  // 方法模板名 → 中文名（时间线“已按方法模板《…》执行”）
  const [skillTitles, setSkillTitles] = useState<Record<string, string>>({});
  // 方法模板版本（Z3 评审 D-7 / §8.2 #26：数据去向底部写“方法：审合同 v1.1.0”）
  const [skillVersions, setSkillVersions] = useState<Record<string, string>>({});
  useEffect(() => {
    api
      .listSkills()
      .then((r: any) => {
        const list = (r?.skills ?? []) as any[];
        setSkillTitles(Object.fromEntries(list.map((k) => [String(k.id), String(k.title ?? k.id)])));
        setSkillVersions(Object.fromEntries(list.map((k) => [String(k.id), String(k.version ?? "")])));
      })
      .catch(() => {});
  }, []);
  const [followText, setFollowText] = useState("");
  /** 追问前的一行确认（复核 B3-B10）：沿用的档位、估价与内容去向；问答档要写入草稿须明确勾选（复核 B3-B09）。 */
  const [followLength, setFollowLength] = useState<LengthTarget | null>(null);
  const [followConfirm, setFollowConfirm] = useState<{ estimate_id: string; points_display: string; preview: string; warning: string | null; blocked: boolean; busyRunId: string | null; sendSummary?: SendSummaryView; mustReview: boolean } | null>(null);
  const [followRaise, setFollowRaise] = useState(false);
  /** 追问时补勾的材料（上一轮没勾的）与勾选列表是否展开。 */
  const [followAdd, setFollowAdd] = useState<string[]>([]);
  const [followAddOpen, setFollowAddOpen] = useState(false);
  /** 复核建议（D-223）：律师勾选的意见序号；点“按勾选的意见修改”后追问带 review_apply（追问框文字仍以那句开头时）。 */
  const [reviewPick, setReviewPick] = useState<number[]>([]);
  const [reviewApply, setReviewApply] = useState(false);
  // 追问框在页面最底部：展开补充材料的列表、出现确认行时都在它下面、落在可视区之外——滚到底，免得律师点了之后看不到变化
  const followWrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (followAddOpen || followConfirm) followWrapRef.current?.scrollIntoView?.({ block: "end" });
  }, [followAddOpen, followConfirm]);
  const [tokenMap, setTokenMap] = useState<Map<string, string | null>>(new Map());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [exitMode, setExitMode] = useState<string | null>(null);
  const cursor = useRef(0);
  const inflight = useRef(false);
  const terminal = TERMINAL_STATUSES.includes(status);
  // 第 74 批 FX4（P0-1）：同事电脑上发起的任务（团队共享事项）——进度与结果照常显示；取消、停止、重新运行、回答、批准、对账、追问
  // 都在发起它的那台电脑上（内核同样拒收），这里收起这些入口、写明在谁的电脑上
  const foreign = !!run?.foreign;
  const foreignWhere = run?.on_my_other_device ? "你的另一台电脑" : `${typeof run?.by_name === "string" && run.by_name ? run.by_name : "同事"}的电脑`;
  // 结果与之前某次任务逐字相同、沿用了那次的文件（第 27 批，走查 W-5）：不再只写“成果 0”
  const reused = artifacts.length === 0 ? reusedArtifacts(events) : [];
  // 本任务的成果名用本任务的名字补（第 27 批走查：执行页取成果的接口不带任务名，没有内容标题的助手草稿仍显示“助手草稿”）
  const runSnap = (() => {
    try {
      return typeof run?.input_snapshot === "string" ? JSON.parse(run.input_snapshot) : (run?.input_snapshot ?? {});
    } catch {
      return {};
    }
  })();
  const withRun = (a: any) => ({ ...a, run_title: a.run_title ?? runSnap.title ?? null, run_goal: a.run_goal ?? runSnap.goal ?? run?.goal ?? null });
  // 成果名（V18 A2 统一命名：答复摘要、修订稿按文件名）；代号在界面还原
  const nameOf = (a: any) => fileListName(withRun(a), (t) => restoredPlain(t, tokenMap));
  // 右栏下拉的选项名：交付文件写名称（第 2 版起写版数），旧版注明“旧版”，过程文件前面写“过程文件”；
  // 重新运行前那一次留下的注明“上一次运行”（第 44 批）
  const optionLabel = (o: { row: any; group: "file" | "older" | "process" | "earlier"; old: boolean }) => {
    const v = o.old || Number(o.row.version) > 1 ? ` · 第 ${o.row.version} 版` : "";
    const oldTag = isEarlierRun(o.row) ? "（上一次运行）" : "（旧版）";
    if (o.group === "earlier") return `${PROCESS_KINDS.has(String(o.row.kind)) ? "过程文件 · " : ""}${nameOf(o.row)}${v}（上一次运行）`;
    if (o.group === "process") return `过程文件 · ${nameOf(o.row)}${o.old ? `${v}${oldTag}` : ""}`;
    return `${nameOf(o.row)}${v}${o.old ? oldTag : ""}`;
  };
  // 本次的主交付物（方法或场景卡定义的文件名）：结果区与右栏都把它排第一
  const primaryName: string | null = typeof runSnap.skill_primary_output === "string" ? runSnap.skill_primary_output : (scenarioOfRun(run, homeLine())?.primary ?? null);
  const downloadOne = (a: any) =>
    void api
      .downloadArtifact(a.artifact_version_id, restoredPlain(String(a.filename ?? ""), tokenMap))
      .then((saved) => (saved ? api.deliver({ artifact_version_id: a.artifact_version_id, action: "download" }) : undefined))
      .catch((e) => setErr(e.message));

  const refresh = useCallback(async () => {
    // 单飞：定时器与内核广播可能同时触发；同一游标只取一次，按事件 ID 去重
    if (inflight.current) return;
    inflight.current = true;
    try {
      const r = await api.runEvents(runId, cursor.current);
      if (r.events.length > 0) {
        cursor.current = r.next_cursor;
        seenEvents.current = [...seenEvents.current, ...r.events];
        setEvents((prev) => {
          const seen = new Set(prev.map((e) => e.event_id));
          return [...prev, ...r.events.filter((e) => !seen.has(e.event_id))];
        });
      }
      setStatus(r.run_status);
      setRunLoaded(true);
      const g = await api.getRun(runId);
      setRun(g.run);
      setArtifacts(g.artifacts);
      setArtifactsLoaded(true);
      setEgressInflight(g.inflight ?? null);
      setUnresolved(g.unresolved_operations ?? []);
      setWaitingAhead(Number(g.waiting_ahead ?? 0));
      if (mayHaveParts(seenEvents.current)) setDrafts(await casework.draftParts(matterId, runId).catch(() => []));
      const rc = await api.riskCards(matterId, { run_id: runId }).catch(() => null);
      if (rc && rc.cards.length > 0) {
        const docsOf = [...new Set(rc.cards.map((c) => c.document_version_id).filter((x): x is string => !!x))];
        const rank: Record<string, number> = { high: 0, mid: 1, low: 2 };
        const top = [...rc.cards].sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || a.seq - b.seq).slice(0, 3).map((c) => ({ severity: c.severity, issue: c.issue }));
        const count = (sev: string) => rc.cards.filter((c) => c.severity === sev).length;
        setRisk({ total: rc.progress.total, highOpen: rc.progress.high_open, decided: rc.progress.decided, docs: docsOf, unlinked: rc.cards.filter((c) => !c.document_version_id).length, bySeverity: { high: count("high"), mid: count("mid"), low: count("low") }, top });
        if (!tabTouched.current) setTab("review");
      } else setRisk(null);
      if (!TERMINAL_STATUSES.includes(r.run_status)) {
        const i = await api.interactions(runId).catch(() => ({ approvals: [], questions: [], state_version: null, live_text: null, progress: null }));
        setApprovals(i.approvals);
        setQuestions(i.questions);
        const ol = await api.outlines(matterId, runId).catch(() => null);
        const list = ol?.outlines ?? [];
        setOutline(list.find((o) => o.status === "proposed") ?? null);
        setOutlineConfirmed(!list.some((o) => o.status === "proposed") && list.some((o) => o.status === "confirmed"));
        setStateVersion(i.state_version ?? null);
        setLiveText(i.live_text ?? "");
        // 内容不变时保留原对象（复核 B4-B20：每秒轮询都会反序列化出新对象，引用变化让静默看门狗永远被重置）
        const next = i.progress ?? null;
        setProgress((prev) => mergeProgress(prev, next).progress);
        setHeartbeat(engineHeartbeatMs(next));
      } else {
        setApprovals([]);
        setQuestions([]);
        setOutline(null);
        setOutlineConfirmed(false);
        setLiveText("");
        setProgress(null);
        setHeartbeat(0);
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      inflight.current = false;
    }
  }, [runId, matterId]);

  useEffect(() => {
    forgetRestored(matterId);
    cursor.current = 0;
    seenEvents.current = [];
    setDrafts([]);
    void refresh();
    api
      .getMatter(matterId)
      .then((r) => {
        setDocs(r.documents);
        setMatter(r.matter);
      })
      .catch(() => {});
    const off = onKernelEvent((m) => {
      if (m?.run_id === runId) void refresh();
    });
    return off;
  }, [runId, matterId, refresh]);
  useEffect(() => {
    if (terminal) return;
    const t = setInterval(() => void refresh(), 1000);
    return () => clearInterval(t);
  }, [terminal, refresh]);

  // 代号只在界面还原（标题、计划、提问、预览；事实角标的悬停文字）
  const [factText, setFactText] = useState("");
  // 结果区的一句话结论（V18 A1）：取最新一份答复摘要的正文，不再依赖右栏选中的是哪一份
  const [replyText, setReplyText] = useState("");
  // 未自动处理的复核意见（D-223）：只有建议时的全部建议，或没落实、没改完的必须改
  const pendingReview = useMemo(() => pendingReviewSuggestions(events), [events]);
  const texts = useMemo(
    () => [preview?.text ?? "", replyText, factText, liveText, ...partsText(drafts), ...(pendingReview?.items.flatMap((x) => [x.where, x.problem, x.fix]) ?? []), ...progressTexts(progress), ...approvals.flatMap((a) => [a.title, a.preview.plan ?? "", a.preview.detail ?? ""]), ...questions.flatMap((q) => q.questions.flatMap((x) => [x.question, ...x.options.map((o) => o.label)])), ...events.map((e) => String(e.payload?.description ?? (e.type === "argument_brief.ready" ? e.payload?.text : "") ?? "")), ...artifacts.map((a) => `${a.title ?? ""}\n${a.filename ?? ""}`), ...(risk?.top.map((t) => t.issue) ?? []), ...(outline?.items.flatMap((x) => [x.claim, x.counter ?? "", ...x.basis.flatMap((b) => [b.note ?? "", ...(b.elements ?? []).flatMap((e) => [e.element, ...e.facts.map((f) => f.statement)]), b.exceptions ?? ""]), ...x.facts.map((f) => f.statement)]) ?? [])].join("\n"),
    [preview, replyText, factText, liveText, drafts, pendingReview, progress, approvals, questions, events, artifacts, risk, outline],
  );
  useEffect(() => {
    if (!texts.includes("〔")) return;
    restoreTokens(matterId, texts).then(setTokenMap).catch(() => {});
  }, [texts, matterId]);

  // 右栏“成果”的顺序（V18 A1 #4）：交付文件最新版 → 旧版 → 过程文件；默认选中主交付物的最新版。
  // 律师自己选过（下拉、结果区、审查工作台生成修订稿）之后不再自动换
  const options = useMemo(() => artifactOptionOrder(artifacts, { primary: primaryName }), [artifacts, primaryName]);
  const selTouched = useRef(false);
  const pickArtifact = (id: string) => {
    selTouched.current = true;
    setSelected(id);
  };
  useEffect(() => {
    if (selTouched.current || options.length === 0) return;
    const best = options[0]!.row.artifact_version_id;
    if (best !== selected) setSelected(best);
  }, [options, selected]);
  useEffect(() => {
    if (!selected) return;
    const a = artifacts.find((x) => x.artifact_version_id === selected);
    if (!a) return;
    // 成果列表随任务事件刷新时也会重取（内容相同则预览框架不重挂，见 SafePreview）；过时的回复不覆盖新选项
    let live = true;
    const id = selected;
    setPreviewSince((t) => (preview?.id === id && t != null ? t : Date.now()));
    if (/\.(docx|xlsx)$/i.test(a.filename)) {
      // Office 成果：内核渲染为白名单 HTML（修订显示为插入/删除），在隔离框架中预览
      api
        .artifactHtml(id)
        .then((r) => {
          if (!live) return;
          setPreviewErr(null);
          setPreview({ id, filename: a.filename, text: r.html, office: true });
        })
        .catch((e) => {
          if (!live) return;
          setPreviewErr({ id, message: String(e?.message ?? "") });
        });
      return () => {
        live = false;
      };
    }
    if (!/\.(md|txt|markdown|html?|json)$/i.test(a.filename)) {
      setPreview({ id, filename: a.filename, text: "" });
      return;
    }
    api
      .artifactText(id)
      .then((r) => {
        if (!live) return;
        setPreviewErr(null);
        setPreview({ id, filename: a.filename, text: new TextDecoder().decode(Uint8Array.from(atob(r.data_base64), (c) => c.charCodeAt(0))) });
      })
      .catch((e) => {
        if (!live) return;
        setPreviewErr({ id, message: String(e?.message ?? "") });
      });
    return () => {
      live = false;
    };
    // preview 只用来判断是否同一成果的刷新（定已用时起点），不作依赖、不触发重取
  }, [selected, artifacts, previewNonce]);
  // 论断—依据（v9.4 第 20 批 C-03）：选中成果的逐处引用；预览加角标、右栏“引用”列对照
  const [claims, setClaims] = useState<ArtifactMarks | null>(null);
  // 第 75 批（D-332）：事实确认 / 驳回后重新取事实角标（状态只来自确认记录）
  const [factsNonce, setFactsNonce] = useState(0);
  useEffect(() => onDataChanged(() => setFactsNonce((n) => n + 1)), []);
  useEffect(() => {
    if (!selected) return;
    let live = true;
    api
      .artifactCitations(selected)
      .then((r) => live && setClaims({ id: selected, c: r.citations, ...(r.facts ? { facts: r.facts } : {}) }))
      .catch(() => live && setClaims({ id: selected, c: null }));
    return () => {
      live = false;
    };
  }, [selected, factsNonce]);
  const selClaims = claims && claims.id === selected ? claims.c : null;
  // 事实角标（v9.4 第 21 批，C1 §4.3）与引用角标一起加在预览里
  const selFacts = claims && claims.id === selected ? claims.facts : undefined;
  useEffect(() => setFactText(factMarksText(selFacts)), [selFacts]);
  const previewMarks = useMemo(() => previewMarksOf(selClaims, selFacts, (t) => restoredPlain(t, tokenMap)), [selClaims, selFacts, tokenMap]);

  // 退出模式下排队与恢复中的任务暂停（复核 S6-C12、S6-C22）：随任务状态变化重新读取，徽标如实显示
  useEffect(() => {
    api
      .kernelStatus()
      .then((k) => setExitMode(k?.control_plane?.exit_mode?.code ?? null))
      .catch(() => {});
  }, [status]);
  // 联网步骤实际发出的内容（v9.2 Y4 P0-A）：联网工具每有一步结束，从本机去向记录重新取一次
  const [sent, setSent] = useState<Map<string, SentInfo>>(new Map());
  const networkDone = useMemo(() => {
    const ids = new Set(events.filter((e) => e.type === "agent.tool_started" && /^(WebSearch|FetchURL)$/.test(String(e.payload?.tool ?? ""))).map((e) => String(e.payload?.tool_call_id)));
    return ids.size + events.filter((e) => e.type === "agent.tool_result" && ids.has(String(e.payload?.tool_call_id))).length;
  }, [events]);
  useEffect(() => {
    if (networkDone === 0) return;
    api
      .egressRecords({ runId })
      .then((r) => setSent(sentByToolCall(r.records)))
      .catch(() => {});
  }, [networkDone, runId]);
  // 第 74 批 FX9（设计评分第二轮 P20）：同事电脑上，要确认 / 回答的是发起人
  const stepWho = foreign ? (run?.on_my_other_device ? "你在另一台电脑上" : typeof run?.by_name === "string" && run.by_name ? run.by_name : "同事") : "你";
  const allSteps = useMemo(() => mergeRepeatSteps(buildSteps(events, skillTitles, sent, stepWho), risk?.total), [events, skillTitles, sent, risk?.total, stepWho]);
  // 律师层只在关键步骤显示时刻（Y4 R-12，复核 S7B-06）
  const keySteps = useMemo(() => keyStepKeys(allSteps), [allSteps]);
  const pv = useMemo(() => progressView(progress), [progress]);
  // 进展通知在任务结束后仍可回看（复核 S5B-02）：只保留在本页内存，内核终态后不再返回过程快照
  const [lastNotes, setLastNotes] = useState<{ text: string; source: string }[]>([]);
  useEffect(() => {
    if (pv.notes.length > 0) setLastNotes(pv.notes);
  }, [pv.notes]);
  // 静默看门狗（UIUX 增量评审 P0-D）：运行中 90 秒没有任何新进展（时间线、正在起草的文字、过程信息、待你确认）时如实提示。
  // 过程信息按内容取键（复核 B4-B20：按对象引用时每秒轮询都算“有进展”，有过程快照的任务永远不会提示）
  const [lastActivity, setLastActivity] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const progressKey = useMemo(() => progressActivityKey(progress), [progress]);
  useEffect(() => setLastActivity(Date.now()), [events.length, liveText, progressKey, approvals.length, questions.length]);
  useEffect(() => {
    // 终态后也慢速刷新：步骤的相对时间（“2 分钟前”）要随时间更新
    const t = setInterval(() => setNow(Date.now()), terminal ? 30_000 : 5000);
    return () => clearInterval(t);
  }, [terminal]);
  // 引擎心跳（宿主转来）也算“还活着”：长时间思考或执行工具时不误报“没有新进展”
  const silentFor = !terminal && approvals.length === 0 && questions.length === 0 ? silenceMs(now, lastActivity, heartbeat) : 0;
  // 提纲卡在时，Agent 为它提的那道确认题并进提纲卡（不让律师答两遍）
  const outlineQ = useMemo(() => (outline || outlineConfirmed ? outlineQuestion(questions) : null), [outline, outlineConfirmed, questions]);
  const pendingCards = useMemo(
    // 只有确认题单独一张卡时才整张并进提纲卡；和别的题同卡时卡照常显示，确认那一题跟着提纲卡走（第 31 批）
    () => [...approvals.map((card) => ({ kind: "approval" as const, card })), ...questions.filter((q) => !(outline && outlineQ && outlineQ.others === 0 && q.question_id === outlineQ.question_id)).map((card) => ({ kind: "question" as const, card }))],
    [approvals, questions, outlineQ, outline],
  );
  const [showAllCards, setShowAllCards] = useState(false);
  // V16 A3：确认卡、提问卡、提纲卡在时间线之后的正常文档流里（此前粘在中栏底部，卡片高于一屏时从页顶盖住标题与任务说明）；
  // 新卡出现时把卡片顶部滚到眼前（同一张卡刷新不再滚动）
  const cardsRef = useRef<HTMLDivElement | null>(null);
  const outlineRef = useRef<HTMLDivElement | null>(null);
  const firstCardKey = pendingCards[0] ? (pendingCards[0].kind === "approval" ? pendingCards[0].card.approval_id : pendingCards[0].card.question_id) : null;
  useEffect(() => {
    if (firstCardKey) cardsRef.current?.scrollIntoView?.({ block: "start", behavior: scrollBehavior() });
  }, [firstCardKey]);
  const outlineKey = outline && !terminal ? outline.outline_id : null;
  useEffect(() => {
    if (outlineKey) outlineRef.current?.scrollIntoView?.({ block: "start", behavior: scrollBehavior() });
  }, [outlineKey]);
  const [showAllFiles, setShowAllFiles] = useState(false);
  const doneFiles = useMemo(() => currentFiles(artifacts, { primary: primaryName }), [artifacts, primaryName]);
  const reply = doneFiles.process.find((a) => String(a.kind).startsWith("a1_agent_draft")) ?? null;
  const replyId = reply && /\.(md|txt|markdown)$/i.test(String(reply.filename)) ? String(reply.artifact_version_id) : null;
  useEffect(() => {
    if (!terminal || !replyId) return;
    let live = true;
    api
      .artifactText(replyId)
      .then((r) => live && setReplyText(new TextDecoder().decode(Uint8Array.from(atob(r.data_base64), (c) => c.charCodeAt(0)))))
      .catch(() => live && setReplyText(""));
    return () => {
      live = false;
    };
  }, [terminal, replyId]);
  // 第 75 批（评审 §4 第 22 条）：摘要不带角标——取答复摘要全文与本次主文书里写到的事项事实（与预览角标同一来源：确认记录），
  // 摘要下写一句已确认 / 未确认几处、逐段状态见右侧预览。主文书：按方法的主交付物名认，认不出取第一份交付文件
  const primaryDoc = doneFiles.current.find((a) => isPrimaryFile(String(a.filename ?? ""), primaryName)) ?? doneFiles.current[0] ?? null;
  const primaryId = primaryDoc ? String(primaryDoc.artifact_version_id) : null;
  const summaryKey = `${replyId ?? ""}|${primaryId ?? ""}`;
  const [summaryFacts, setSummaryFacts] = useState<{ key: string; reply: FactMarkView[]; primary: FactMarkView[] } | null>(null);
  useEffect(() => {
    if (!terminal || (!replyId && !primaryId)) return;
    let live = true;
    const marksOf = (id: string | null) => (id ? api.artifactCitations(id).then((r) => r.facts ?? [], () => [] as FactMarkView[]) : Promise.resolve([] as FactMarkView[]));
    void Promise.all([marksOf(replyId), marksOf(primaryId)]).then(([reply, primary]) => live && setSummaryFacts({ key: `${replyId ?? ""}|${primaryId ?? ""}`, reply, primary }));
    return () => {
      live = false;
    };
  }, [terminal, replyId, primaryId, factsNonce]);
  const replyFactsLine =
    summaryFacts && summaryFacts.key === summaryKey
      ? summaryFactsLine([
          { name: "答复摘要全文", marks: summaryFacts.reply },
          ...(primaryDoc ? [{ name: `《${nameOf(primaryDoc)}》`, marks: summaryFacts.primary }] : []),
        ])
      : null;
  /** 结束后的排法（V18 A1）：结果在上、过程收起；对账中仍要律师逐项核实，沿用运行中的排法。 */
  const doneLayout = terminal && status !== "reconciling";
  const [processOpen, setProcessOpen] = useState(false);
  // 待复核按文件数算（V18 A2）：旧版与过程文件不算
  const unreviewed = doneFiles.current.filter((a) => a.status === "draft" || a.status === "pending_review").length;
  const [showDetail, setShowDetail] = useState(false);
  const steps = showDetail ? allSteps : allSteps.filter((x) => x.level === "lawyer");
  const hiddenSteps = allSteps.length - allSteps.filter((x) => x.level === "lawyer").length;
  const toolFacts = useMemo(() => openToolsOf(events), [events]);
  const badges = currentBadges({
    status,
    scenario: run?.scenario ?? null,
    endpoint: matter?.model_endpoint ?? null,
    fullPseudonym: !!matter?.full_pseudonym || matter?.data_level === "L3a",
    inflight: egressInflight,
    ...toolFacts,
    exitMode,
  });
  // 第 78 批（脱敏可感知、低打扰）：页头一枚胶囊“发给 AI 前已换代号 N 处”，随进展刷新（每 5 条事件一次），点开即“数据去向”逐条记录
  const [privacy, setPrivacy] = useState<{ requests: number; tokens: number; blocked: number; cats: string[] } | null>(null);
  const privacyTick = Math.floor(events.length / 5);
  useEffect(() => {
    let alive = true;
    api
      .egressSummary(runId)
      .then((s) => {
        if (alive)
          setPrivacy({
            requests: s.model.requests,
            tokens: Object.values(s.model.tokens_present).reduce((a, b) => a + b, 0),
            blocked: s.blocked.length,
            // 12-09 走查：累计“处”数按每次发送重复计（8 次请求 551 处），像是 551 个人——胶囊写换了哪几类，累计数放悬停里说明
            cats: Object.entries(s.model.tokens_present)
              .filter(([, n]) => n > 0)
              .sort((a, b) => b[1] - a[1])
              .map(([k]) => TOKEN_CATEGORY_LABELS[k] ?? k),
          });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [runId, privacyTick, terminal]);
  const citationEvent = useMemo(() => [...events].reverse().find((e) => e.type === "citations.verified"), [events]);
  const paneCollapsed = rightCollapsed({ artifactsLoaded, artifactCount: artifacts.length, hasRisk: !!risk, hasCitations: !!citationEvent, userExpanded: paneOpened });
  const inputDocs = useMemo(() => {
    let ids: string[] = [];
    try {
      const snap = typeof run?.input_snapshot === "string" ? JSON.parse(run.input_snapshot) : (run?.input_snapshot ?? {});
      ids = Array.isArray(snap.document_version_ids) ? snap.document_version_ids : [];
    } catch {
      ids = [];
    }
    return ids.map((id) => docs.find((d) => d.document_version_id === id) ?? { document_version_id: id, filename: id });
  }, [run, docs]);
  const loaded = useMemo(() => [...events].reverse().find((e) => e.type === "materials.loaded")?.payload, [events]);
  // 追问补勾材料（V18 第 43 批续三）：勾选即边界之后，漏勾一份不必整单重来。只在上一轮勾了材料时提供（没勾的任务本来就可读全部）；
  // 可补的是本事项里上一轮没勾的材料。补勾的随追问一起估价、发起，内核据此放进新一轮的材料快照与读取范围
  // 第 66 批 D6/D7：可补的按统一口径（已移除、已隔离的与当事人信息旧版不列）；补充材料里也能直接上传新文件（存入本事项后自动勾上）
  const extraDocs = useMemo(() => {
    if (inputDocs.length === 0) return [];
    const had = new Set(inputDocs.map((d) => d.document_version_id));
    return visibleMaterials(docs).filter((d) => !had.has(d.document_version_id));
  }, [inputDocs, docs]);
  const followDocIds = useMemo(() => [...inputDocs.map((d) => d.document_version_id), ...extraDocs.filter((d) => followAdd.includes(d.document_version_id)).map((d) => d.document_version_id)], [inputDocs, extraDocs, followAdd]);
  const followAdded = followDocIds.length - inputDocs.length;
  // 本轮是追问且补过材料：材料清单里标出哪几份是这一轮补的
  const addedThisRound: string[] = useMemo(() => {
    try {
      const snap = typeof run?.input_snapshot === "string" ? JSON.parse(run.input_snapshot) : (run?.input_snapshot ?? {});
      return Array.isArray(snap.followup_added_document_version_ids) ? snap.followup_added_document_version_ids : [];
    } catch {
      return [];
    }
  }, [run]);

  const reconcile = async (op: UnresolvedOperation, resolution: "applied" | "not_applied") => {
    setBusy(true);
    setErr("");
    try {
      await api.reconcileOperation(runId, op.tool_operation_id, resolution);
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** 重新运行被拒：同一事项另有进行中的任务（复核 B4-B12：409 带那个任务的编号）。 */
  const [retryBusyRun, setRetryBusyRun] = useState<string | null>(null);
  const retry = async () => {
    setBusy(true);
    setErr("");
    setRetryBusyRun(null);
    try {
      const cur = await api.getRun(runId);
      await api.retryRun(runId, cur.run.status_version);
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
      setRetryBusyRun(busyRunOfError(e));
    } finally {
      setBusy(false);
    }
  };

  /**
   * 第 78 批“接着做”（断点续跑）：卡住、超时或中途失败的 Agent 任务，在原会话上从停下的地方继续（已读的材料、工作清单、已交出的文件都在），
   * 不从头重跑。材料范围与方法沿用原任务（内核同样强制），数据去向与原任务相同，所以一键发起，不再弹确认。
   */
  const resume = async (redirect?: string) => {
    setBusy(true);
    setErr("");
    setRetryBusyRun(null);
    const goal = redirect?.trim() || RESUME_GOAL;
    try {
      const docs: string[] = Array.isArray(run?.input_snapshot?.document_version_ids) ? run.input_snapshot.document_version_ids : [];
      const est = await api.estimate(matterId, { scenario: "a1.agent_task", document_version_ids: docs, goal });
      const dw = est.data_where ?? { start_blocked: false };
      if (dw.start_blocked) {
        setErr(String(dw.warning ?? "现在不能接着做"));
        if (dw.block_kind === "busy" && typeof dw.busy_run_id === "string") setRetryBusyRun(dw.busy_run_id);
        return;
      }
      const r = await api.startRun(matterId, { estimate_id: est.estimate_id, idempotency_key: `${runId}-resume-${Date.now()}`, goal, title: redirect ? `${runTitle(run).slice(0, 34)}（改方向重写）` : resumeTitle(runTitle(run)), plan_first: false, followup_of: runId, resume: true });
      nav(`/run/${r.run_id}/${matterId}`);
    } catch (e) {
      setErr((e as Error).message);
      setRetryBusyRun(busyRunOfError(e));
    } finally {
      setBusy(false);
    }
  };

  /** 按节交付时停下改方向（V55 B2b）：还在写的先停，再接着原来的对话按律师的话重写。 */
  const redirect = async (words: string) => {
    const cur = await api.getRun(runId);
    if (!TERMINAL_STATUSES.includes(cur.run.status)) await api.cancelRun(runId, cur.run.status_version);
    await resume(words);
  };

  /** 追问：在同一 Agent 会话上开新一轮（上下文连续；新一轮有自己的记录、确认与成果）。先估价、显示一行确认，再发起。 */
  const prevMode: RunMode = (run?.input_snapshot?.run_options?.mode as RunMode | undefined) ?? "default";
  const prepareFollowUp = async (preset?: string) => {
    const text = (preset ?? followText).trim();
    if (!text) return;
    setBusy(true);
    setErr("");
    try {
      const est = await api.estimate(matterId, { scenario: "a1.agent_task", document_version_ids: followDocIds, goal: text });
      const dw = est.data_where ?? { preview: "", warning: null, start_blocked: false };
      // 事项里另有进行中的任务（复核 B4-B13）：与开始面板同样给出“查看进行中的任务”
      const busyRunId = dw.block_kind === "busy" && typeof dw.busy_run_id === "string" ? dw.busy_run_id : null;
      setFollowConfirm({ estimate_id: est.estimate_id, points_display: est.points_display, preview: String(dw.preview ?? ""), warning: dw.warning ?? null, blocked: !!dw.start_blocked, busyRunId, ...(dw.send_summary ? { sendSummary: dw.send_summary } : {}), mustReview: dw.block_kind === "suspects" });
      setFollowRaise(false);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const followUp = async () => {
    const text = followText.trim();
    if (!text || !followConfirm) return;
    setBusy(true);
    setErr("");
    try {
      // 档位沿用上一轮（内核同样强制）；问答档只有勾选“本轮允许写入草稿”才改为默认档，并留痕
      const raise = prevMode === "chat" && followRaise;
      const r = await api.startRun(matterId, {
        estimate_id: followConfirm.estimate_id,
        idempotency_key: `${runId}-followup-${Date.now()}`,
        goal: text,
        plan_first: false,
        followup_of: runId,
        ...(followLength ? { length_target: followLength } : {}),
        ...(raise ? { mode: "default" as RunMode, mode_raise_confirmed: true } : {}),
        // 按勾选的复核意见修改（D-223）：这一轮内核不再独立复核、不再自动修改；律师把那段指示整个改掉了就按普通追问
        ...(reviewApply && text.startsWith(REVIEW_APPLY_HEAD) ? { review_apply: true } : {}),
      });
      setFollowText("");
      setReviewApply(false);
      setReviewPick([]);
      setFollowConfirm(null);
      setFollowLength(null);
      setFollowAdd([]);
      setFollowAddOpen(false);
      nav(`/run/${r.run_id}/${matterId}`);
    } catch (e) {
      setErr((e as Error).message);
      // 估价时不忙、发起时 409（并发发起）：同样给出入口
      const other = busyRunOfError(e);
      if (other) setFollowConfirm((c) => (c ? { ...c, blocked: true, busyRunId: other } : c));
    } finally {
      setBusy(false);
    }
  };

  const decide = async (card: ApprovalCard, d: { decision: "approve" | "reject"; scope?: "once" | "task"; variant?: "original" | "generalized"; feedback?: string }) => {
    setBusy(true);
    setErr("");
    try {
      await api.decide(runId, card, d);
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const answer = async (q: QuestionCard, answers: Parameters<typeof api.answer>[2]) => {
    setBusy(true);
    setErr("");
    try {
      await api.answer(runId, q.question_id, answers, stateVersion);
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // 确认提纲：先记下律师的逐条决定，再替律师答 Agent 的确认题（选“已确认”）；没有确认题时 Agent 下次读取 outline.get 即得确认版
  // V55 §4.2：论点确认时，对方主张还有没定回应的先说清楚——没定的在稿里一律留空（真实任务：律师以为确认论点就够了，拿到的是满篇占位）
  const [openIssues, setOpenIssues] = useState<{ line: string; most: boolean } | null>(null);
  const outlineId = outline?.outline_id ?? null;
  useEffect(() => {
    if (!outlineId) return setOpenIssues(null);
    let live = true;
    const read = () =>
      void casework.issues(matterId).then(
        (v) => {
          const c = countOpponent(v.issues);
          const line = undecidedLine(c);
          if (live) setOpenIssues(line ? { line, most: mostlyUndecided(c) } : null);
        },
        () => live && setOpenIssues(null),
      );
    read();
    // 在另一个窗口定完再切回来，这里的“还有几项没定”要跟着变
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, [outlineId, matterId]);
  const confirmOutline = async (decisions: Parameters<typeof api.decideOutline>[2], note: string, confirmFacts: boolean) => {
    if (!outline) return;
    setBusy(true);
    setErr("");
    try {
      await confirmAndAnswer({
        decide: () => api.decideOutline(matterId, outline.outline_id, decisions, note, confirmFacts),
        answer: outlineQ && outlineQ.others === 0 ? () => api.answer(runId, outlineQ.question_id, outlineAnswer(outlineQ, true), stateVersion) : null,
      });
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const stopOutline = async () => {
    if (!outlineQ) return;
    setBusy(true);
    setErr("");
    try {
      await api.answer(runId, outlineQ.question_id, outlineAnswer(outlineQ, false), stateVersion);
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (workbench) {
    return (
      <ReviewWorkbench
        matterId={matterId}
        documentVersionId={workbench.doc}
        runId={runId}
        agreement={{ stance: matter?.stance ? stanceLabel(matter.stance) : null, method: methodShort(run, skillTitles, skillVersions), jurisdiction: matter?.jurisdiction ? jurisdictionLabel(matter.jurisdiction) : null }}
        readOnly={(matter?.lifecycle ?? "active") !== "active"}
        onClose={() => {
          setWorkbench(null);
          void refresh();
        }}
        onRedline={(id) => {
          pickArtifact(id);
          void refresh();
        }}
      />
    );
  }

  // ——— 页面各块（V18 A1：运行中与结束后两种排法共用）———
  // 等你确认（第 51 批）：时间线最后一步就是那张待确认的卡（“需要你定一下”）时，把它画成橙色“轮到你”节点，不再另加一行重复
  const pendingCount = terminal ? 0 : approvals.length + questions.length;
  const lastStep = steps.at(-1);
  const youKey = pendingCount > 0 && lastStep?.icon === "wait" ? lastStep.key : null;
  const timelineEl = !runLoaded ? (
    <TimelineSkeleton />
  ) : (
    <div className="timeline">
      {foldDoneSteps(groupSubtaskSteps(steps)).map((it) =>
        it.kind === "fold" ? (
          // 第 55 批：一长串做完的步骤折成一行（展开看逐步），把“现在在做什么 / 等你定什么”留在一屏之内
          <details key={it.key} className="step step-ok step-group step-fold">
            <summary>
              <span className="step-dot" aria-hidden="true" />
              <span className="step-body">
                <span className="step-title">
                  已完成 {it.items.length} 步<span className="step-fold-more"> · 展开</span>
                </span>
              </span>
            </summary>
            {it.items.map((x) => (x.kind === "step" ? <StepRow key={x.step.key} s={x.step} now={now} tokenMap={tokenMap} label={x.label} showTime={x.step.level === "detail" || keySteps.has(x.step.key)} /> : null))}
          </details>
        ) : it.kind === "step" ? (
          <StepRow key={it.step.key} s={it.step} now={now} tokenMap={tokenMap} label={it.label} showTime={it.step.level === "detail" || keySteps.has(it.step.key)} you={it.step.key === youKey ? pendingCount : 0} />
        ) : (
          // 子任务折叠（Y4 #33，复核 S7B-05）：同一子任务的步骤只显示一行，展开看逐步
          <details key={it.key} className={`step step-${it.failed ? "fail" : it.done ? "ok" : "wait"} step-sub step-group`}>
            <summary>
              <span className="step-dot">{it.failed ? <Icon.x /> : it.done ? <Icon.check /> : null}</span>
              <span className="step-body">
                <span className="step-title">
                  <span className="tag tag-sub">{it.label}</span>
                  {it.failed ? "有一步没有完成" : it.done ? "已完成" : `进行中：${it.steps.at(-1)!.title}`}
                  <span className="muted"> · 共 {it.steps.length} 步 · 展开</span>
                </span>
              </span>
            </summary>
            {it.steps.map((s) => (
              <StepRow key={s.key} s={s} now={now} tokenMap={tokenMap} showTime={s.level === "detail" || keySteps.has(s.key)} />
            ))}
          </details>
        ),
      )}
      {/* 等你确认（第 51 批）：时间线末尾一个橙色节点，和“AI 在做”的蓝点分开——一眼看出现在轮到谁 */}
      {!terminal && pendingCount > 0 && !youKey && (
        <div className="step step-you">
          <span className="step-dot" aria-hidden="true" />
          <div className="step-body">
            <div className="step-line">
              <span className="step-title">等你确认：下面有 {approvals.length + questions.length} 项</span>
            </div>
          </div>
        </div>
      )}
      {/* 第 74 批 FX9（设计评分第二轮 P20）：同事电脑上别人发起、在等他确认或回答——画成等待（不是处理中），写等谁，不走本机计时 */}
      {!terminal && foreign && status.startsWith("waiting") && (
        <div className="step step-you step-foreign-wait">
          <span className="step-dot" aria-hidden="true" />
          <div className="step-body">
            <div className="step-line">
              <span className="step-title">{`等${stepWho}确认或回答`}</span>
            </div>
          </div>
        </div>
      )}
      {!terminal && !(foreign && status.startsWith("waiting")) && approvals.length === 0 && questions.length === 0 && !liveText && (
        <div className={`step ${status === "queued" ? "step-queued" : "step-active"}${pv.retry ? " step-retry" : ""}`}>
          <span className="step-dot" aria-hidden="true">{status === "queued" ? null : <KimiPulse />}</span>
          <div className="step-body" role="status" aria-live="polite">
            <div className="step-line">
              <span className="step-title">
                {/* 排队中不是“没进展”（第 29 批：本机同时处理的任务有上限，排在后面的曾被提示“可以取消后重新运行”） */}
                {status === "queued"
                  ? queuedText(waitingAhead)
                  : (pv.retry ?? (silentFor > stallThresholdMs(progress) ? "已经有一阵子没有新进展了。任务仍在运行；如果长时间没有变化，可以取消后重新运行。" : phaseLine(progress, now, toolLabel) ?? "正在处理…"))}
              </span>
              {/* 整个任务的已用时间（第 51 批：真实计时，不画进度；律师最长、最频繁的等待在这里） */}
              {status !== "queued" && run?.created_at && !foreign && <RunElapsed since={run.created_at} />}
            </div>
            {retryStoppable(pv) && run && !foreign && (
              <div className="banner-actions">
                <ConfirmButton
                  label="停止，稍后再试"
                  question="先停止这个任务？已完成的部分不会丢，稍后可以重新运行。"
                  confirmLabel="停止"
                  keepLabel="继续等"
                  onConfirm={async () => {
                    try {
                      const cur = await api.getRun(runId);
                      await api.cancelRun(runId, cur.run.status_version);
                      await refresh();
                    } catch (e) {
                      setErr((e as Error).message);
                    }
                  }}
                />
              </div>
            )}
          </div>
        </div>
      )}
      {hiddenSteps > 0 && (
        <button className="btn-link step-toggle" onClick={() => setShowDetail((v) => !v)}>
          {showDetail ? "收起处理细节" : `处理细节（${hiddenSteps} 条）`}
        </button>
      )}
    </div>
  );
  const notesEl = terminal && lastNotes.length > 0 && (
    <details className="progress-panel">
      <summary className="muted">助手在过程中的进展说明（{lastNotes.length} 条）</summary>
      {lastNotes.map((n, i) => (
        <div key={i} className="progress-note">
          <div className="muted">{n.source}</div>
          <Markdown text={n.text} tokenMap={tokenMap} />
        </div>
      ))}
    </details>
  );
  const reconcileEl = (status === "reconciling" || (status === "failed" && unresolved.length > 0)) && (
    <div className="card reconcile-card">
      <div className="title">有 {unresolved.length} 个操作无法确认是否已完成</div>
      <p className="muted">
        任务中断时（例如应用意外退出）这些操作正在进行。为避免重复执行（如重复生成或覆盖文件），请您到对应位置看一眼，再逐项告诉我们结果；全部确认后即可重新运行，已完成的操作不会再做一遍。
      </p>
      {unresolved.map((op) => (
        <div key={op.tool_operation_id} className="reconcile-row">
          <span>
            {op.operation || op.tool}
            <span className="muted">（{fmtShortTime(op.created_at)}）</span>
          </span>
          <span className="reconcile-actions">
            {!foreign && <button className="btn-ghost" disabled={busy} onClick={() => void reconcile(op, "applied")}>已完成</button>}
            {!foreign && <button className="btn-ghost" disabled={busy} onClick={() => void reconcile(op, "not_applied")}>未完成</button>}
          </span>
        </div>
      ))}
    </div>
  );
  // 哪里出了问题 / 还剩什么没做（V18 A1 #3）：部分完成、失败、取消、超时时放在结果区上方；没完成的那一步与说明露在外面，过程照样收起
  const issues = doneLayout && status !== "succeeded" ? problemSteps(allSteps) : [];
  const issueTitle: Record<string, string> = { partial: "部分完成：还有没做完的地方", failed: "任务未完成", cancelled: "任务已取消", timed_out: "任务超过时限，没有做完", expired: "任务已过期，没有做完" };
  // 12-09 走查：能“接着做”时，内核失败说明里的“点‘重新运行’”改说“接着做”（主按钮是接着做，不再让律师从头来）
  const canResume = (status === "failed" || status === "timed_out" || status === "expired") && run?.scenario === "a1.agent_task" && unresolved.length === 0 && !foreign;
  const hint = (t: string) => (canResume ? t.replace(/点“重新运行”/g, "点“接着做”从停下的地方继续（不行再“重新运行”）") : t);
  const issueEl = doneLayout && status !== "succeeded" && issueTitle[status] && !(status === "failed" && unresolved.length > 0) && (
    <div className={`card done-issue${status === "partial" ? " done-issue-partial" : " retry-card"}`} role="status">
      <div className="title">{issueTitle[status]}</div>
      {issues.length > 0 && (
        <ul className="done-issue-list">
          {issues.map((s) => (
            <li key={s.key}>
              <span>{hint(s.title)}</span>
              {s.detail && !(foreign && /重新运行|导出诊断/.test(s.detail)) && <div className="muted">{renderTokens(hint(s.detail), tokenMap)}</div>}
            </li>
          ))}
        </ul>
      )}
      {/* 第 74 批（客户端设计评分 P20）：同事电脑上发起的任务——失败说明里“点重新运行 / 导出诊断”是发起那台电脑上的操作，这里如实指向那台电脑 */}
      {foreign && status === "failed" && <p className="muted">{`这个任务是在${foreignWhere}上发起的：要重新运行或导出诊断信息，请在${foreignWhere}上操作。`}</p>}
      {run?.terminal_reason && !foreign && !issues.some((s) => s.title === String(run.terminal_reason) || s.detail === String(run.terminal_reason)) && <p className="muted">{hint(String(run.terminal_reason))}</p>}
      {!foreign && refundLine(run?.refund) && <p className="muted">{refundLine(run?.refund)}</p>}
      {(status === "failed" || status === "timed_out" || status === "expired") && run && !foreign && (
        <div className="card-actions">
          {run.scenario === "a1.agent_task" && unresolved.length === 0 && (
            <button className="btn-primary" disabled={busy} onClick={() => void resume()} title="在原来的对话上从停下的地方继续：已读的材料、已交出的文件都保留，不从头重做">
              接着做
            </button>
          )}
          {status === "failed" && (
            <button className={run.scenario === "a1.agent_task" && unresolved.length === 0 ? "btn-ghost" : "btn-primary"} disabled={busy} onClick={() => void retry()}>
              重新运行
            </button>
          )}
          {retryBusyRun && (
            <button className="btn-ghost" onClick={() => nav(`/run/${retryBusyRun}/${matterId}`)}>
              查看进行中的任务
            </button>
          )}
        </div>
      )}
    </div>
  );
  const partsEl = !foreign && drafts.map((d) => (
    <DraftPartsPanel key={d.title} draft={d} matterId={matterId} runId={runId} live={!terminal} mine={!!run?.is_mine && (matter?.lifecycle ?? "active") === "active"} canRedirect={status !== "succeeded" && status !== "partial"} tokenMap={tokenMap} onRedirect={redirect} onSaved={(id) => nav(`/doc/${id}`)} />
  ));
  const riskEl = risk && (risk.docs.length > 0 || risk.unlinked > 0) && (
    <div className="card risk-entry">
      <div className="title">
        本任务提出了 {risk.total} 项审查意见{risk.highOpen > 0 ? `，其中 ${risk.highOpen} 项重大风险待你处理` : ""}
      </div>
      <p className="muted">
        {risk.decided >= risk.total
          ? revision
            ? `${risk.total} 项意见都已处理，修订稿已生成：打开后逐处核对，改好再送签发。`
            : `${risk.total} 项意见都已处理：在审查工作台生成带修订痕迹的 Word 修订稿（原件不改动）。`
          : `逐项接受、修改或不采纳后，可一键生成带修订痕迹和批注的 Word 修订稿（原件不改动）。已处理 ${risk.decided}/${risk.total}。`}
      </p>
      {/* 全部处理完且已有修订稿：首屏主按钮换成“下载修订稿（Word）”，次按钮“提交复核”（Z3 评审 #3） */}
      {risk.decided >= risk.total && revision && (
        <div className="card-actions">
          {/* V55：修订稿打开就是成果页——逐处取舍、改字、送签发都在那里 */}
          <button className="btn-primary" onClick={() => nav(docHref(revision.artifact_version_id, revision.filename))}>打开修订稿</button>
          <button className="btn-ghost" onClick={() => downloadOne(revision)}>下载修订稿（Word）</button>
          {revision.status === "pending_review" && (
            <button className="btn-ghost" onClick={() => nav(signHref(revision.artifact_version_id, revision.filename))}>去复核 / 签发</button>
          )}
        </div>
      )}
      <div className="card-actions">
        {risk.docs.map((d, i) => (
          // 每屏最多一个黑色主按钮（Y4 V-5）：多份文书时只有第一份用主按钮
          <button key={d} className={i === 0 && !(risk.decided >= risk.total && revision) ? "btn-primary" : "btn-ghost"} onClick={() => setWorkbench({ doc: d })}>
            打开审查工作台{risk.docs.length > 1 ? `：${docs.find((x) => x.document_version_id === d)?.filename ?? ""}` : ""}
          </button>
        ))}
        {risk.unlinked > 0 && (
          <button className="btn-ghost" onClick={() => setWorkbench({ doc: null })}>
            未关联合同的意见（{risk.unlinked}）
          </button>
        )}
      </div>
    </div>
  );
  // ①一句话结论：最新一份答复摘要的前三行（UIUX 增量评审 D-1：全文在右栏，同一份内容不读两遍）
  const summaryEl = terminal && replyText.trim() && reply && (
    <div className="answer answer-summary done-summary">
      <div className="pane-title">结论 · 答复摘要（草稿）</div>
      {summaryLines(replyText).map((l, i) => (
        <p key={i}>{renderTokens(l, tokenMap)}</p>
      ))}
      {replyFactsLine && (
        <p className={`done-summary-facts${replyFactsLine.warn ? " is-warn" : ""}`} role="note">
          {replyFactsLine.text}
        </p>
      )}
      <button
        className="btn-link"
        onClick={() => {
          tabTouched.current = true;
          pickArtifact(String(reply.artifact_version_id));
          setTab("artifact");
        }}
      >
        在右侧查看全文 →
      </button>
    </div>
  );
  const reusedEl = terminal && (status === "succeeded" || status === "partial") && reused.length > 0 && (
    <div className="card done-files">
      <div className="title">这次的结果与之前一次任务完全相同，沿用了那次的{reused.length > 1 ? ` ${reused.length} 份` : ""}文件</div>
      <p className="muted">内容一字不差时不另存一份新版本，复核与签发都在原来那份上进行。</p>
      <div className="banner-actions">
        <button className="btn-ghost btn-sm" onClick={() => nav(`/review/${reused[0]!.artifact_version_id}`)}>
          打开那份文件
        </button>
        {reused[0]!.first_run_id && (
          <button className="btn-link" onClick={() => nav(`/run/${reused[0]!.first_run_id}/${matterId}`)}>
            看那次任务
          </button>
        )}
      </div>
    </div>
  );
  // ②本次交付的文件：每份只列最新版，主交付物第一（V18 A1/A2，与成果页同一个分组函数）
  const openInPane = (a: any) => {
    tabTouched.current = true;
    pickArtifact(a.artifact_version_id);
    setTab("artifact");
  };
  const fileItem = (a: any, opts: { primary?: boolean } = {}) => (
    <li key={a.artifact_version_id} className={selected === a.artifact_version_id ? "on" : undefined}>
      <FileTypeTag filename={String(a.filename ?? "")} />
      <button className="btn-link done-file-name" title={restoredPlain(String(a.filename ?? ""), tokenMap)} onClick={() => openInPane(a)}>
        {nameOf(a)}
      </button>
      {opts.primary && isPrimaryFile(String(a.filename ?? ""), primaryName) && <span className="tag tag-gray">主文书</span>}
      {Number(a.version) > 1 && <span className="muted done-file-ver">第 {a.version} 版</span>}
      {lengthText(a.length, { short: true }) && <span className="muted done-file-ver">{lengthText(a.length, { short: true })}</span>}
      {overText(a.length) && <span className="length-over">{overText(a.length)}</span>}
      <span className="spacer" />
      <button className="btn-ghost btn-sm" onClick={() => openInPane(a)}>
        预览
      </button>
      <button className="btn-ghost btn-sm" onClick={() => downloadOne(a)}>
        {downloadLabel(String(a.filename ?? ""))}
      </button>
    </li>
  );
  const filesEl = terminal && (doneFiles.current.length > 0 || doneFiles.earlier.length > 0) && (
    <div className="done-files">
      {doneFiles.current.length > 0 && (
        <>
          <div className="pane-title">本次交付的文件（草稿，{doneFiles.current.length} 份）</div>
          <ul className="done-file-list">
            {/* 多于 6 份时先列 6 份，其余点“全部”展开（v9.4 U1 #8） */}
            {(showAllFiles ? doneFiles.current : doneFiles.current.slice(0, 6)).map((a) => fileItem(a, { primary: true }))}
          </ul>
          {doneFiles.current.length > 6 && !showAllFiles && (
            <button className="btn-link" onClick={() => setShowAllFiles(true)}>
              全部 {doneFiles.current.length} 份 →
            </button>
          )}
          {/* 同一份文件只列最新一版（第 31 批）：旧版在右栏“成果”里 */}
          {doneFiles.older > 0 && <div className="muted done-files-note">以前的 {doneFiles.older} 个版本在右侧“成果”里。</div>}
        </>
      )}
      {/* 重新运行前那一次留下的文件（第 44 批真实验收：两张期限不同的核对表并列，律师分不清用哪张）：不算本次成果、没有交给复核，收起，只给预览与下载 */}
      {doneFiles.earlier.length > 0 && (
        <details className="done-earlier">
          <summary>上一次运行的文件（{doneFiles.earlier.length} 份，已被这次重新运行取代）</summary>
          <div className="muted done-files-note">重新运行是按你这一次的回答和计划重新做的。下面是上一次运行留下的文件，不算这次的成果，也没有交给复核；需要对照时可以预览或下载。</div>
          <ul className="done-file-list">{doneFiles.earlier.map((a) => fileItem(a))}</ul>
        </details>
      )}
    </div>
  );
  // ③下一步：接着做（D-4）：同一事项下打开下一场景的开始面板
  const nextCards = (status === "succeeded" || status === "partial") && (matter?.lifecycle ?? "active") === "active" ? nextScenarios(scenarioOfRun(run, homeLine())) : [];
  const nextEl = nextCards.length > 0 && (
    <div className="next-steps">
      <span className="muted">下一步可做：</span>
      {nextCards.map((c) => (
        <button key={c.id} className="pill pill-link" onClick={() => nav(`/start/${c.id}/${matterId}`)}>
          {c.title} →
        </button>
      ))}
    </div>
  );
  // 复核建议（D-223）：只有建议时没有自动修改；必须改没落实或没改完的同样列出。逐条勾选后复用追问链路发出修改指示
  // （带 review_apply：这一轮不再另做复核与自动修改）。只有能追问的人（本人、事项未归档）看得到
  const canFollowUp = run?.scenario === "a1.agent_task" && !!run?.is_mine && !foreign && (matter?.lifecycle ?? "active") === "active" && (status === "succeeded" || status === "partial");
  const recordedEl = (status === "succeeded" || status === "partial") && matterId && <RunRecorded key={runId} matterId={matterId} runId={runId} canWrite={canFollowUp} />;
  const reviewHead = pendingReview
    ? pendingReview.mode === "suggestions"
      ? `复核建议 ${pendingReview.items.length} 条（未自动修改）`
      : pendingReview.mode === "open"
        ? `必须改的复核意见 ${pendingReview.items.length} 条没有落实`
        : `复核意见 ${pendingReview.items.length} 条没有改完`
    : "";
  const applyReview = () => {
    if (!pendingReview) return;
    const picked = pendingReview.items.filter((x) => reviewPick.includes(x.no));
    if (picked.length === 0) return;
    const text = reviewApplyText(picked, (t) => restoredPlain(t, tokenMap));
    setFollowText(text);
    setReviewApply(true);
    void prepareFollowUp(text);
  };
  const reviewEl = doneLayout && canFollowUp && pendingReview && (
    <section className="review-sugg" aria-label="复核建议">
      <div className="review-sugg-head">
        <span className="review-sugg-title">{reviewHead}</span>
        <span className="review-sugg-hint">由你决定是否采纳，勾选后按意见修改</span>
      </div>
      <ul className="review-sugg-list">
        {pendingReview.items.map((x) => {
          const on = reviewPick.includes(x.no);
          return (
            <li key={x.no} className={`review-sugg-item${on ? " on" : ""}`}>
              <label>
                <input type="checkbox" aria-label={`采纳第 ${x.no} 条复核意见`} checked={on} disabled={busy} onChange={() => setReviewPick((ns) => (on ? ns.filter((n) => n !== x.no) : [...ns, x.no]))} />
                <span className="review-sugg-body">
                  <span className="review-sugg-line">
                    <span className={`phase review-sugg-level review-sugg-${x.level}`}>{REVIEW_LEVEL_LABEL[x.level]}</span>
                    {x.where && <span className="review-sugg-where">{renderTokens(x.where, tokenMap)}</span>}
                  </span>
                  <span className="review-sugg-problem">{renderTokens(x.problem, tokenMap)}</span>
                  {x.fix && <span className="review-sugg-fix">改法：{renderTokens(x.fix, tokenMap)}</span>}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className="review-sugg-actions">
        <button className="btn-ghost btn-sm" disabled={busy || reviewPick.length === 0} onClick={applyReview}>
          按勾选的意见修改{reviewPick.length > 0 ? `（${reviewPick.length} 条）` : ""}
        </button>
      </div>
    </section>
  );

  return (
    // 第 27 批（评审 U3-11）：执行页也有 <main> 地标（读屏“跳到正文”；原来是唯一没有的主页面）
    <main className={`exec${paneCollapsed ? " exec-pane-collapsed" : ""}`}>
      {/* 两栏（v9.4 第 20 批，U1 §3.2 页面模板“工作台”）：过程在左、成果在右；材料收成标题下的“材料 n 份 ▾” */}

      <section className="exec-mid">
        <Breadcrumb items={[{ label: "事项", href: "/matters" }, { label: matter?.title ?? "事项", href: `/matter/${matterId}` }, { label: "任务" }]} />
        <div className="exec-head">
          <div>
            <h1 className="page-title" title={run?.goal ?? run?.input_snapshot?.goal ?? undefined}>{runTitle(run)}</h1>
            <div className={`exec-sub${runLoaded ? "" : " exec-sub-loading"}`} aria-busy={!runLoaded}>
              {runLoaded && (
              <>
              {/* 完成但草稿还没复核时，胶囊写下一步（v9.4 U1 §1.4：原来一律“已完成”，下面却是 6 份待复核） */}
              {status === "succeeded" && unreviewed > 0 ? (
                <span className="pill pill-orange" title="任务已完成；成果都是草稿，等你复核">{unreviewed} 份草稿待看</span>
              ) : (
                // 运行中“执行中”与“AI 处理中”意思重复（V18 A1 #5）：有说明当前在做什么的徽标时只留徽标
                (terminal || status.startsWith("waiting") || badges.length === 0) && <span className={`pill ${terminal ? (status === "succeeded" ? "pill-green" : "pill-gray") : status.startsWith("waiting") ? "pill-orange" : "pill-blue"}`}>{foreign && status.startsWith("waiting") ? `等${run?.on_my_other_device ? "你在另一台电脑上" : (typeof run?.by_name === "string" && run.by_name ? run.by_name : "同事")}确认` : RUN_STATUS_LABELS[status] ?? status}</span>
              )}
              {!status.startsWith("waiting") && badges.map((b) => <span key={b.label} className={`pill pill-${b.tone}`} title={b.title}>{b.label}</span>)}
              {privacy && privacy.requests > 0 && (
                <button
                  type="button"
                  className="pill pill-gray pill-privacy"
                  title={`发给 AI 的 ${privacy.requests} 次请求里，${privacy.cats.length > 0 ? privacy.cats.join("、") : "姓名、证件号、账号、联系方式"}在发出前换成了代号（共 ${privacy.tokens.toLocaleString()} 处，同一个名字每次发送都计一次）；真名只在这台电脑上还原。${privacy.blocked > 0 ? `另有 ${privacy.blocked} 次在发出前被拦下。` : ""}点开看逐条记录。`}
                  onClick={() => {
                    tabTouched.current = true;
                    setTab("egress");
                    setPaneOpened(true);
                  }}
                >
                  <Icon.lock /> {privacy.tokens > 0 ? `发给 AI 前已换代号：${privacy.cats.slice(0, 3).join("、")}${privacy.cats.length > 3 ? "等" : ""}` : "发给 AI 的内容未含当事人信息"}
                </button>
              )}
              {/* 原左栏“在哪里处理”每个任务都一样，收成一枚胶囊（Z3 #29） */}
              <span className="pill pill-gray" title="原件不会被修改；结果都是草稿，须律师复核">原件不改 · 结果是草稿</span>
              {/* 材料入口（UIUX 增量评审 N-1；第 20 批起各种宽度都用两栏，不再有左栏） */}
              <span className="mats-chip-wrap">
                <button className="pill pill-gray" aria-expanded={matsOpen} onClick={() => setMatsOpen((v) => !v)}>
                  {/* 没指定材料时助手按需读取本事项的材料（第 31 批：原先显示“材料 0 份”，像是没给材料） */}
                  {/* 第 71 批：与开始面板、确认框、复核页同一口径——一份不勾也是“全部”（D-183） */}
                  {inputDocs.length > 0 ? `材料 ${inputDocs.length} 份 ▾` : "材料：全部 ▾"}
                </button>
                {matsOpen && (
                  <div className="mats-pop" role="dialog" aria-label="本次用到的材料">
                    {inputDocs.length === 0 && <div className="muted">没有勾选材料：本事项的材料都可读，助手按需读取；实际读了几份，复核页“系统已核对”里写明。</div>}
                    {inputDocs.map((d) => (
                      <div key={d.document_version_id} className="mat-row">
                        <Icon.file />
                        <span className="mat-name" title={d.filename}>{d.filename}</span>
                        {addedThisRound.includes(d.document_version_id) && <span className="tag tag-gray">本轮补充</span>}
                      </div>
                    ))}
                    {/* 没勾材料时 requested 为 0：不写“已读 0/0 份”（第 71 批 D1；实际读了几份见复核页“系统已核对”） */}
                    {loaded && Number(loaded.requested) > 0 && <div className="muted">已读 {loaded.loaded}/{loaded.requested} 份{loaded.failed ? `，${loaded.failed} 份读不了（已列出，可换成 Word 或 PDF）` : ""}。</div>}
                    <div className="muted">{foreign ? `在${foreignWhere}上处理` : "在这台电脑上处理"} · 原件不会被修改 · 结果都是草稿</div>
                  </div>
                )}
              </span>
              </>
              )}
            </div>
          </div>
          {!terminal && run && !foreign && (
            // 误点可撤回（UIUX 增量评审 R-10）；危险操作红字描边、原位二次确认（Y4 V-5，复核 S7B-04）
            <ConfirmButton
              label="取消任务"
              question="停止这个任务？停止后可以重新运行。"
              confirmLabel="停止任务"
              keepLabel="继续运行"
              onConfirm={async () => {
                try {
                  const cur = await api.getRun(runId);
                  await api.cancelRun(runId, cur.run.status_version);
                  await refresh();
                } catch (e) {
                  setErr((e as Error).message);
                }
              }}
            />
          )}
        </div>
        {run?.input_snapshot?.followup_of && (
          <button className="btn-link followup-of" onClick={() => nav(`/run/${run.input_snapshot.followup_of}/${matterId}`)}>
            ← 接着上一轮
          </button>
        )}
        {/* 标题已是律师原话时不再用气泡重复一遍（v9.4 U1 §1.4）；原话超过 30 字被截断时才显示全文 */}
        {/* 场景卡发起的任务（第 26 批）：标题是卡名，拼好的任务说明收进“任务说明”，要看再点开 */}
        {(run?.goal ?? run?.input_snapshot?.goal) &&
          (run?.input_snapshot?.title ? (
            <GoalBrief goal={String(run.goal ?? run.input_snapshot.goal)} tokenMap={tokenMap} />
          ) : (
            String(run.goal ?? run.input_snapshot.goal).replace(/\s+/g, " ").trim().length > 30 && <div className="goal-bubble">{renderTokens(String(run.goal ?? run.input_snapshot.goal), tokenMap)}</div>
          ))}
        {foreign && (
          <div className="banner banner-gray run-foreign-note" role="note">
            {run?.on_my_other_device ? "这是你在另一台电脑上发起的任务" : `这是${typeof run?.by_name === "string" && run.by_name ? run.by_name : "同事"}在自己的电脑上发起的任务`}：这里只显示进度与结果，随同步更新。
            {!terminal && (status.startsWith("waiting") ? `正在等${run?.on_my_other_device ? "你在那台电脑上" : `${run?.by_name || "同事"}在自己的电脑上`}确认或回答。` : "")}
            取消、回答、重新运行都在{foreignWhere}上操作。
          </div>
        )}
        {doneLayout ? (
          <>
            {/* V18 A1：结束后“结果在上、过程收起”。①哪里出了问题（部分完成、失败、取消时）②结论 ③交付文件 ④下一步；过程收成一行 */}
            {issueEl}
            {partsEl}
            {reconcileEl}
            {(summaryEl || filesEl || reusedEl || riskEl || nextEl) && (
              <section className="done-result" aria-label="结果">
                {summaryEl}
                {filesEl}
                {reusedEl}
                {(riskEl || nextEl) && (
                  <div className="done-next">
                    {riskEl}
                    {recordedEl}
                    {nextEl}
                  </div>
                )}
              </section>
            )}
            {run?.scenario === "a1.agent_task" && <LearnedUsed runId={runId} what="这次" />}
            {canFollowUp && matter && <RunKeep runId={runId} matter={matter} skill={typeof run.input_snapshot?.skill === "string" ? run.input_snapshot.skill : null} />}
            {reviewEl}
            {err && <div className="banner banner-red">{err}</div>}
            <div className="done-process">
              <button className="done-process-toggle" aria-expanded={processOpen} onClick={() => setProcessOpen((v) => !v)}>
                <span>{processSummary(allSteps, run?.created_at)}</span>
                <span className="done-process-chev" aria-hidden="true">›</span>
              </button>
              {processOpen && (
                <>
                  {timelineEl}
                  {notesEl}
                </>
              )}
            </div>
          </>
        ) : (
          <>
            {timelineEl}
            {!terminal && hasProgress(pv) && <ProgressPanel vm={pv} tokenMap={tokenMap} />}
            {notesEl}
            {partsEl}
            {!terminal && liveText.trim() && <LiveDraft text={liveText} tokenMap={tokenMap} />}
            {err && <div className="banner banner-red">{err}</div>}
            {reconcileEl}
            {issueEl}
            {riskEl}
            <div ref={outlineRef} className="card-anchor" />
            {outline && !terminal && (
              <OutlineConfirm
                key={outline.outline_id}
                outline={outline}
                plain={(t) => (t ? restoredPlain(t, tokenMap) : "")}
                busy={busy}
                canStop={!!outlineQ && outlineQ.others === 0}
                onConfirm={(d, n, f) => void confirmOutline(d, n, f)}
                onStop={() => void stopOutline()}
                open={openIssues ? { ...openIssues, onGo: () => nav(`/matter/${matterId}/issues`) } : null}
              />
            )}
            <div className="interactions" ref={cardsRef}>
              {/* 同一时间只展开一张（UIUX 增量评审 P0-F）：先到的先处理，其余折叠为“还有 N 项待确认”，可展开 */}
              {pendingCards.slice(0, showAllCards ? pendingCards.length : 1).map((c) =>
                c.kind === "approval" ? (
                  <ApprovalCardView key={c.card.approval_id} card={c.card} tokenMap={tokenMap} busy={busy} onDecide={(d) => void decide(c.card, d)} />
                ) : (
                  <QuestionCardView
                    key={c.card.question_id}
                    card={c.card}
                    tokenMap={tokenMap}
                    busy={busy}
                    onAnswer={(ans) => void answer(c.card, ans)}
                    issuesHref={issuesPath(matterId)}
                    {...(outlineQ && outlineQ.others > 0 && c.card.question_id === outlineQ.question_id ? { outlineLock: { qid: outlineQ.qid, confirm: outlineQ.confirm, confirmed: !outline && outlineConfirmed } } : {})}
                  />
                ),
              )}
              {pendingCards.length > 1 && (
                <button className="btn-link interactions-more" onClick={() => setShowAllCards((v) => !v)}>
                  {showAllCards ? "只显示第一项" : `还有 ${pendingCards.length - 1} 项待确认`}
                </button>
              )}
            </div>
            {summaryEl}
            {reusedEl}
            {filesEl}
            {recordedEl}
                    {nextEl}
          </>
        )}
        {run?.scenario === "a1.agent_task" && run?.is_mine && !foreign && (matter?.lifecycle ?? "active") === "active" && (status === "succeeded" || status === "partial") && (
          <div className="followup-wrap" ref={followWrapRef}>
            <div className="followup">
              <textarea
                rows={2}
                value={followText}
                placeholder="追问或补充要求，例如：把第 7 条的违约金按三种情形再算一遍"
                aria-label="追问或补充要求"
                onChange={(e) => {
                  setFollowText(e.target.value);
                  setFollowConfirm(null);
                }}
                onKeyDown={(e) => {
                  // 快捷键与按钮同一口径（复核 C-B13）：依据不齐等被禁用时不能用回车绕过
                  // 第 72 批（拍板第 23 项）：与首页、问答统一“回车发送、Shift + 回车换行”，输入法组字时回车不发送；追问先出确认卡，误发可撤
                  if (isSendEnter(e) && !busy) {
                    e.preventDefault();
                    if (!followConfirm) void prepareFollowUp();
                    else if (!followConfirm.blocked) void followUp();
                  }
                }}
              />
              {!followConfirm && (
                // 每屏最多一个主按钮（Y4 V-5，复核 S7B-01）：有待处理的审查意见时主按钮是“打开审查工作台”，追问降为次按钮
                <button className={hasRiskEntry ? "btn-ghost" : "btn-primary"} disabled={busy || !followText.trim()} onClick={() => void prepareFollowUp()}>
                  追问
                </button>
              )}
            </div>
            {inputDocs.length > 0 && (
              <div className="followup-mats">
                <button className="btn-link" aria-expanded={followAddOpen} onClick={() => setFollowAddOpen((v) => !v)}>
                  {followAdded > 0 ? `补充材料：已勾 ${followAdded} 份` : "补充材料"} {followAddOpen ? "▴" : "▾"}
                </button>
                {followAddOpen && (
                  <MaterialPicker
                    compact
                    matterTitle={matter?.title ?? "本事项"}
                    matterId={matterId}
                    documents={extraDocs}
                    selected={followAdd}
                    disabled={busy}
                    onToggle={(id, on) => {
                      setFollowAdd((ids) => (on ? (ids.includes(id) ? ids : [...ids, id]) : ids.filter((x) => x !== id)));
                      setFollowConfirm(null);
                    }}
                    onImport={(f) => api.importMaterial(matterId, f) as Promise<MaterialImportResult>}
                    onImported={() => {
                      void api
                        .getMatter(matterId)
                        .then((r) => setDocs(r.documents))
                        .catch(() => {});
                    }}
                    hint={extraDocs.length > 0 ? <div className="ss-scope muted">{followUpMaterialsText(inputDocs.length, followAdded, extraDocs.length)}</div> : null}
                  />
                )}
              </div>
            )}
            {followConfirm && (
              <div className="followup-confirm" role="group" aria-label="追问前确认">
                <div>
                  沿用上一轮：<b>{MODE_LABELS[prevMode]}</b> · 再次使用 {inputDocs.length} 份材料{followAdded > 0 ? `，补充 ${followAdded} 份` : ""} · {followConfirm.points_display}
                </div>
                <div className="muted">{followConfirm.preview}</div>
                {followConfirm.sendSummary && (
                  <SendSummary matterId={matterId} summary={followConfirm.sendSummary} documentIds={followDocIds} goal={followText} mustReview={followConfirm.mustReview} onReviewed={() => void prepareFollowUp()} followup />
                )}
                {followConfirm.warning && <div className="banner banner-orange">{followConfirm.warning}</div>}
                {followConfirm.busyRunId && followConfirm.busyRunId !== runId && (
                  <div className="banner-actions">
                    <button className="btn-ghost btn-sm" onClick={() => nav(`/run/${followConfirm.busyRunId}/${matterId}`)}>
                      查看进行中的任务
                    </button>
                  </div>
                )}
                {prevMode === "chat" && (
                  <label className="lifecycle-check">
                    <input type="checkbox" aria-label="本轮允许写入草稿" checked={followRaise} onChange={(e) => setFollowRaise(e.target.checked)} />
                    本轮允许写入草稿（风险卡、事实、文书草稿），改用“标准”档（留痕）
                  </label>
                )}
                <LengthPick keep={doneFiles.current.length > 0} value={followLength} onChange={setFollowLength} />
                <div className="modal-actions">
                  <button className="btn-ghost" disabled={busy} onClick={() => setFollowConfirm(null)}>取消</button>
                  <button className="btn-primary" disabled={busy || followConfirm.blocked} onClick={() => void followUp()}>确认追问</button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {paneCollapsed ? (
        <aside className="exec-right exec-right-collapsed">
          <button className="pane-strip" onClick={() => setPaneOpened(true)} title="展开右栏：成果、引用与数据去向" aria-label="展开右栏（成果 0）">
            <Icon.file />
            <span>成果 0</span>
          </button>
        </aside>
      ) : (
      <aside className="exec-right">
        <div className="tabs">
          {rightTabs({ hasRisk: !!risk, intercepted: Number(citationEvent?.payload?.intercepted ?? 0) }).map(([k, l]) => (
            <button
              key={k}
              className={`tab${tab === k ? " active" : ""}`}
              onClick={() => {
                tabTouched.current = true;
                setTab(k);
              }}
            >
              {l}
            </button>
          ))}
        </div>
        <div className="tab-body">
          {tab === "review" && risk && (
            <div className="review-summary">
              <div className="sev-row">
                <span className="pill pill-red">重大 {risk.bySeverity.high}</span>
                <span className="pill pill-orange">一般 {risk.bySeverity.mid}</span>
                <span className="pill pill-gray">提示 {risk.bySeverity.low}</span>
                <span className="muted">已处理 {risk.decided}/{risk.total}</span>
              </div>
              <ol className="review-top">
                {risk.top.map((t, i) => (
                  <li key={i}>{renderTokens(cutKeepingTokens(t.issue, 60), tokenMap)}</li>
                ))}
              </ol>
              {risk.docs.length > 0 && (
                // 中栏已有同一动作的主按钮：右栏只放一条文字链接，不再是第二个同名按钮（复核 S7B-01；第 26 批评审 U2-32①）
                <button className="btn-link review-summary-link" onClick={() => setWorkbench({ doc: risk.docs[0]! })}>
                  全部 {risk.total} 条意见在审查工作台 →
                </button>
              )}
            </div>
          )}
          {tab === "artifact" && (
            <>
              {!artifactsLoaded && (
                <div className="skeleton" aria-busy="true" aria-label="正在载入成果">
                  <div className="skeleton-line" />
                  <div className="skeleton-line short" />
                </div>
              )}
              {artifactsLoaded && artifacts.length === 0 && <p className="muted">{terminal ? (reused.length > 0 ? "结果与之前一次任务相同，沿用了那次的文件（见左侧）。" : "本任务没有生成文件；结论见左侧回复。") : "任务完成后，生成的文件会出现在这里。"}</p>}
              {artifacts.length > 0 && (
                <Select
                  className="artifact-select"
                  value={selected ?? ""}
                  onChange={pickArtifact}
                  aria-label="选择成果"
                  options={options.map((o) => ({ value: o.row.artifact_version_id, label: optionLabel(o) }))}
                />
              )}
              {selected && preview?.id === selected && <SafePreview filename={preview.filename} text={preview.text} tokenMap={tokenMap} office={preview.office} {...(previewMarks ? { cites: previewMarks } : {})} />}
              {selected && preview?.id !== selected && previewErr?.id === selected && <PreviewError message={previewErr.message} onRetry={() => setPreviewNonce((n) => n + 1)} />}
              {selected && preview?.id !== selected && previewErr?.id !== selected && artifacts.some((a) => a.artifact_version_id === selected) && (
                <WaitBlock variant="inline" title="正在生成预览…" since={previewSince} longHint="文件较大时排版要多等一会儿；也可以先下载后在 Word 里打开。" />
              )}
              {/* 旧版与过程文件只给下载，不给“提交复核”（V18 A2）；提交复核对着的仍是那一个版本 */}
              {selected && <ArtifactActions artifact={artifacts.find((a) => a.artifact_version_id === selected)} restore={(t) => restoredPlain(t, tokenMap)} onError={setErr} primary={!hasRiskEntry} review={options.some((o) => o.row.artifact_version_id === selected && o.group === "file")} running={!terminal} />}
              {artifacts.length > 1 && (
                // 原“文件历史”标签并入这里（Z3 #11）
                <details className="pane-fold">
                  <summary>本任务的文件（{artifacts.length}）</summary>
                  {options.map(({ row: a }) => (
                    <div key={a.artifact_version_id} className="hist-row">
                      <div>
                        <b>{nameOf(a)}</b> <span className="tag tag-gray">第 {a.version} 版</span> <span className="tag tag-gray">{ARTIFACT_STATUS_LABELS[a.status] ?? "状态未知"}</span>
                      </div>
                      <div className="muted">{fmtTime(a.created_at)}</div>
                    </div>
                  ))}
                </details>
              )}
            </>
          )}
          {tab === "egress" && (
            <>
              <DataFlowCard runId={runId} tokenMap={tokenMap} refreshKey={events.length} />
              {methodLine(run, skillTitles, skillVersions) && <p className="muted run-method">{methodLine(run, skillTitles, skillVersions)}</p>}
              {run && (
                // 原“记录”标签并入这里（Z3 #11）
                <details className="pane-fold">
                  <summary>任务记录</summary>
                  <table className="data">
                    <tbody>
                      <tr><th>任务编号</th><td className="mono">{run.run_id}</td></tr>
                      <tr><th>状态</th><td>{foreign && run.status.startsWith("waiting") ? `等待确认（在${foreignWhere}上处理）` : RUN_STATUS_LABELS[run.status] ?? run.status}</td></tr>
                      <tr><th>用量</th><td>{run.usage_display ?? "—"}</td></tr>
                      <tr><th>发起</th><td>{fmtTime(run.created_at)}</td></tr>
                      {run.reason && <tr><th>原因</th><td>{reasonLabel(String(run.reason))}</td></tr>}
                    </tbody>
                  </table>
                </details>
              )}
            </>
          )}
          {tab === "citations" && (
            <>
              {/* 论断—依据（C-03，替换原来只列引用的清单）：选中成果里的每处引用；材料的核验结果放在下面 */}
              {selected && (
                <CitationClaims
                  artifactVersionId={selected}
                  citations={selClaims}
                  tokenMap={tokenMap}
                  readOnly={!["draft", "pending_review", "pending_verification"].includes(String(artifacts.find((a) => a.artifact_version_id === selected)?.status ?? ""))}
                  // 第 75 批（评审 §4 第 2 条）：判定引用只换引用核验，事实角标照旧保留
                  onChanged={(c) => setClaims((p) => withDecidedCitations(p, selected, c))}
                />
              )}
              {citationEvent && (
                <details className="pane-fold">
                  <summary>材料里的引用核验</summary>
                  <Citations ev={citationEvent} />
                </details>
              )}
            </>
          )}
        </div>
      </aside>
      )}
    </main>
  );
}

/** primary=false：同屏已有主按钮（待处理的审查意见），这里的动作降为次按钮（复核 S7B-01）。 */
function ArtifactActions({ artifact, restore, onError, primary = true, review = true, running = false }: { artifact: any; restore: (t: string) => string; onError: (m: string) => void; primary?: boolean; review?: boolean; running?: boolean }) {
  if (!artifact) return null;
  const word = isWord(artifact.filename);
  return (
    <div className="artifact-actions">
      <button
        className="btn-ghost"
        title="下载会记录在事项日志里"
        onClick={() =>
          void api
            .downloadArtifact(artifact.artifact_version_id, restore(String(artifact.filename ?? "")))
            .then((saved) => (saved ? api.deliver({ artifact_version_id: artifact.artifact_version_id, action: "download" }) : undefined))
            .catch((e) => onError(e.message))
        }
      >
        {downloadLabel(String(artifact.filename ?? ""))}
      </button>
      {/* 第 71 批第二轮（区域 8）：任务还在处理时先交出的文件（例如先出测算表、再写测算说明）不能提交复核——半成品送去复核会被后面的版本推翻 */}
      {review && artifact.status === "draft" && running && (
        <>
          <button className={primary ? "btn-primary" : "btn-ghost"} disabled title={word ? "任务完成后再打开修改" : "任务完成后才能提交复核"}>
            {word ? "打开修改" : "提交复核"}
          </button>
          <span className="muted art-submit-why">{word ? "完成后可打开" : "完成后可提交"}</span>
        </>
      )}
      {review && word && artifact.status === "draft" && !running && (
        <button className={primary ? "btn-primary" : "btn-ghost"} title="逐处看修改、改字、提意见，改好再送签发" onClick={() => nav(docHref(artifact.artifact_version_id, artifact.filename))}>
          打开修改
        </button>
      )}
      {review && !word && artifact.status === "draft" && !running && (
        <button
          className={primary ? "btn-primary" : "btn-ghost"}
          onClick={async () => {
            try {
              await api.submitReview(artifact.artifact_version_id);
              nav(`/review/${artifact.artifact_version_id}`);
            } catch (e) {
              onError((e as Error).message);
            }
          }}
        >
          提交复核
        </button>
      )}
      {review && artifact.status === "pending_review" && <button className={primary ? "btn-primary" : "btn-ghost"} onClick={() => nav(signHref(artifact.artifact_version_id, artifact.filename))}>去复核 / 签发</button>}
    </div>
  );
}

function Citations({ ev }: { ev: RunEvent | undefined }) {
  const verdicts: any[] = ev?.payload?.verdicts ?? [];
  const intercepted: any[] = ev?.payload?.intercepted_items ?? [];
  if (!ev) return <p className="muted">本任务没有引用核验结果。</p>;
  return (
    <>
      {intercepted.length > 0 && <div className="banner banner-red">本次拦截 {intercepted.length} 条无法核实的引用（不静默删除，复核确认前不得作为依据）。</div>}
      {verdicts.map((v, i) => (
        <div className="verdict" key={i}>
          <div>
            <span className="raw">{v.raw}</span> <span className={`cite-state cite-${v.state}`}>{CITE_STATE_LABELS[v.state] ?? v.state}</span>
          </div>
          <div className="row">{v.matched_law_name ?? "未匹配法源"}{v.effectiveness ? `〔${EFFECTIVENESS_LABELS[v.effectiveness] ?? v.effectiveness}〕` : ""}</div>
          {v.reasons?.map((r: string, j: number) => <div className="row" key={j}>{r}</div>)}
          {v.suggestion && <div className="row suggestion">建议：{v.suggestion}</div>}
        </div>
      ))}
    </>
  );
}

/**
 * 任务说明（第 55 批）：折叠时一行——“任务说明”+ 第一句预览；展开是一张键值摘要（做什么、诉讼请求逐项、法院……），
 * 取代原来点开才看得到的一只灰色气泡。排版规则见 lib/goal-brief.ts，不改任务说明的一个字。
 */
function GoalBrief({ goal, tokenMap }: { goal: string; tokenMap: Map<string, string | null> }) {
  const rows = goalRows(goal);
  return (
    <details className="goal-brief">
      <summary>
        <span className="goal-brief-label">任务说明</span>
        <span className="goal-brief-preview">{renderTokens(goalPreview(goal), tokenMap)}</span>
      </summary>
      <dl className="goal-brief-body">
        {rows.map((r, i) =>
          r.label ? (
            <div key={i} className="goal-brief-row">
              <dt>{r.label}</dt>
              <dd>
                {r.items ? (
                  <ol>
                    {r.items.map((x, j) => (
                      <li key={j}>{renderTokens(x, tokenMap)}</li>
                    ))}
                  </ol>
                ) : (
                  renderTokens(r.text, tokenMap)
                )}
              </dd>
            </div>
          ) : (
            <div key={i} className="goal-brief-row goal-brief-plain">
              <dd>{renderTokens(r.text, tokenMap)}</dd>
            </div>
          ),
        )}
      </dl>
    </details>
  );
}

/** 时间线的一步：律师层显示相对时间、处理细节显示时分秒，悬停看完整时间（Y4 R-12）。 */
function StepRow({ s, now, tokenMap, label, showTime, you = 0 }: { s: Step; now: number; tokenMap: Map<string, string | null>; label?: string; showTime: boolean; /** >0：这一步正等律师确认（画成橙色节点，写“下面有 n 项”）。 */ you?: number }) {
  const t = showTime ? stepTime(s.at, s.level, now) : null;
  return (
    // 第 51 批：标题与时间同一行（时间是从属信息，靠右淡出），说明另起一行；节点按状态着色，见 styles-run.css
    <div className={`step ${you > 0 ? "step-you" : `step-${s.icon}`}${s.agent ? " step-sub" : ""}${s.level === "detail" ? " step-detail-level" : ""}`}>
      <span className="step-dot" aria-hidden="true">{s.icon === "ok" ? <Icon.check /> : s.icon === "fail" ? <Icon.x /> : null}</span>
      <div className="step-body">
        <div className="step-line">
          <span className="step-title">
            {label ? <span className="tag tag-sub">{label}</span> : null}
            {s.title}
          </span>
          {(t || s.meta) && (
            <span className="step-meta">
              {t && <time dateTime={s.at} title={t.title}>{t.text}</time>}
              {t && s.meta ? " · " : ""}
              {s.meta}
            </span>
          )}
          {you > 0 && <span className="step-you-hint">等你确认 · 下面有 {you} 项</span>}
        </div>
        {s.detail && <div className="step-detail">{renderTokens(s.detail, tokenMap)}</div>}
        {s.fold && (
          <details className="step-fold">
            <summary>{s.fold.label}</summary>
            <div className="step-detail">{renderTokens(s.fold.text, tokenMap)}</div>
          </details>
        )}
      </div>
    </div>
  );
}

/**
 * 执行态过程面板（K7-P）：工作清单、子任务、后台任务、进展通知、上下文整理。
 * 第 51 批：去掉左侧竖条与描边，改为一块浅底面板，块与块之间用留白分开；工作清单带真实计数与细进度条（完成数 / 总数，不估算）；
 * 正在做的一项用 Kimi 蓝点、做完的打勾、没做的空心圈；“助手的进展”前面是 Kimi 标识，读起来是助手在汇报。
 */
function ProgressPanel({ vm, tokenMap }: { vm: ProgressViewModel; tokenMap: Map<string, string | null> }) {
  return (
    <div className="progress-panel run-panel" aria-live="polite">
      {vm.todo && (
        <div className="progress-block progress-todo">
          <div className="progress-head">
            <span className="progress-head-title">助手的工作清单</span>
            <span className="progress-count" aria-label={`已完成 ${vm.todo.done} 项，共 ${vm.todo.total} 项`}>
              {vm.todo.done}/{vm.todo.total}
            </span>
          </div>
          <div className="progress-track" aria-hidden="true">
            <span style={{ width: `${vm.todo.total > 0 ? Math.round((vm.todo.done / vm.todo.total) * 100) : 0}%` }} />
          </div>
          <ul className="todo-list">
            {vm.todo.items.map((t, i) => (
              <li key={i} className={`todo-${t.state}`}>
                <span className="todo-mark" aria-hidden="true">
                  {t.state === "done" ? <Icon.check /> : t.state === "doing" ? <KimiPulse /> : null}
                </span>
                <span className="sr-only">{t.state === "done" ? "已完成：" : t.state === "doing" ? "进行中：" : "待做："}</span>
                <span className="todo-text">{renderTokens(t.text, tokenMap)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {vm.subagents && (
        <div className="progress-block">
          <div className="progress-head">
            <span className="progress-head-title">{vm.subagents.title}</span>
          </div>
          <ul className="sub-list">
            {vm.subagents.items.map((x, i) => (
              <li key={i} className={x.failed ? "sub-failed" : undefined}>
                <span className="tag tag-sub">{x.state}</span> {renderTokens(x.text, tokenMap)}
                {x.summary && (
                  <details>
                    <summary>子任务的结论摘要</summary>
                    <div className="muted">{renderTokens(x.summary, tokenMap)}</div>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {vm.tasks && (
        <div className="progress-block muted">
          {/* 后台任务描述是模型写的文字（令牌形态）：逐项还原代号（复核 B4-B03） */}
          {vm.tasks.title}：
          {vm.tasks.items.map((t, i) => (
            <span key={i}>
              {i > 0 ? "；" : ""}
              {renderTokens(t, tokenMap)}
            </span>
          ))}
        </div>
      )}
      {vm.notes.length > 0 && (
        <div className="progress-block progress-notes">
          {vm.notes.map((n, i) => (
            <div key={i} className="progress-note">
              <div className="progress-note-head">
                <KimiMark className="progress-note-mark" />
                {n.source}的进展
              </div>
              <Markdown text={n.text} tokenMap={tokenMap} />
            </div>
          ))}
        </div>
      )}
      {vm.compaction && <div className="progress-block muted">{vm.compaction}</div>}
    </div>
  );
}

/** 读取任务之前的时间线占位（第 51 批）：三个节点 + 一行字的骨架，延迟出现。 */
function TimelineSkeleton() {
  return (
    <div className="timeline timeline-skel kwl-skel" role="status" aria-label="正在载入任务">
      {["42%", "58%", "36%"].map((w) => (
        <div key={w} className="step">
          <span className="step-dot" aria-hidden="true" />
          <span className="kwl-skel-line" style={{ width: w }} />
        </div>
      ))}
    </div>
  );
}

/** 整个任务已用多久（每秒刷新；不估算剩余时间）。 */
function RunElapsed({ since }: { since: string }) {
  const t = Date.parse(since);
  const ms = useElapsed(Number.isFinite(t) ? t : null);
  if (!Number.isFinite(t)) return null;
  return <span className="step-elapsed">已用 {fmtWait(ms)}</span>;
}


/**
 * 正在起草（第 51 批）：标题行是 Kimi 蓝点 + “正在起草” + 已写字数（真实计数）；正文区限高、新字出现时自动跟到底部
 * （律师往上翻看时不抢滚动），底部淡出提示还在继续写。
 */
function LiveDraft({ text, tokenMap }: { text: string; tokenMap: Map<string, string | null> }) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = bodyRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  const chars = text.replace(/\s+/g, "").length;
  return (
    <div className="live-draft run-panel" aria-live="polite" aria-busy="true">
      <div className="live-draft-head">
        <KimiPulse />
        <span className="live-draft-title">正在起草</span>
        <span className="live-draft-n">{chars.toLocaleString("en-US")} 字</span>
      </div>
      <div
        className="live-draft-body"
        ref={bodyRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        <Markdown text={text} tokenMap={tokenMap} />
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { onDataChanged } from "../lib/events.ts";
import { api, type Matter } from "../api.ts";
import { nav } from "../App.tsx";
import { AuthorizationTrail } from "../components/AuthorizationTrail.tsx";
import { Icon } from "../components/Icons.tsx";
import { downloadPlan } from "../lib/download.ts";
import { PreviewError, SafePreview } from "../components/SafePreview.tsx";
import { restoredPlain, restoreTokens } from "../lib/tokens.ts";
import { artifactName, fmtTime } from "../lib/labels.ts";
import { blankPagesText, partialPagesText } from "../lib/citation-review.ts";
import { citationChecklist, citationNeeds, citationsAllowSign, factMarksSummary, previewCites, previewFactMarks, type ArtifactCitations, type CitationTicks, type FactMarkView } from "../lib/citation-review.ts";
import { CitationClaims } from "../components/CitationClaims.tsx";
import { Breadcrumb } from "../components/Breadcrumb.tsx";
import { BusyLabel, ListSkeleton, LoadError, WaitBlock } from "../components/Loading.tsx";
import { Select } from "../components/Select.tsx";
import { cannotSignText, checkItemText, defaultReviewer, returnedToOther, invalidRecordsText, personName, returnNoteOf, RETURN_NOTE_MAX, reviewerOptions, reviewFlowNote, signedBlockersText, submitLabel, teamReviewSteps, type ReviewFlowView } from "../lib/review-flow.ts";

/** 正在进行的文件动作（第 51 批）：只让点下的那个按钮显示圆环，其余文件按钮一起禁用，防止连点出多份文件、多条下载留痕。 */
type FileAction = "download" | "pdf" | "office" | "revise";
/** 签发区的动作：签发、退回、提交复核（第 74 批：撤回、改交给、登记已发出）各自显示“正在…”。 */
type SignAction = "approved" | "rejected" | "submit" | "withdraw" | "reassign" | "send";

/** 成果状态 → 律师称呼。 */
import { reviewSteps } from "../lib/deliverables.ts";
import { systemChecks, type Check } from "../lib/system-checks.ts";
import "../styles-review.css";

const STATUS_TEXT: Record<string, string> = {
  draft: "草稿",
  pending_review: "待你复核",
  approved: "已签发",
  issued: "已发送",
  rejected: "已退回",
  superseded: "已有新版本",
};

/** 未决项 → 一句话（不展示内部结构）。 */
function openItemText(it: any): string {
  if (it && typeof it === "object") {
    if (it.kind === "citation_intercepted") return `有 ${Number(it.count ?? 0)} 条引用被拦下（查不到或已失效），请核对正文里是否还在使用`;
    // 第 66 批 K3：律师移除的材料走同一套隔离，reason 区分说明
    if (it.kind === "quarantined_source" && it.reason === "removed_by_lawyer") return "本成果依据的材料已被律师移除：请核对本成果是否仍可使用，确认前不得交付";
    if (it.kind === "quarantined_source") return "本成果用到的材料带国家秘密标志、已隔离：请按涉密载体规定核查，确认前不得交付";
    if (typeof it.note === "string") return it.note;
  }
  return typeof it === "string" ? it : "有一项需要你确认的事项";
}

/** 系统已核对（第 71 批抽到 lib/system-checks.ts：材料读取按实际读过的份数、引用核验与论断与依据同源）。 */
/**
 * 成果详情 / 复核签发页（§5.4 签发页线框；v9.2 §4.4 / Y4 #18、§5 D-3；Z3 评审 #2）：左预览，右“签发前检查”——系统已核对与你来核对分开。
 * 任何状态的成果都进这一页：草稿也能看到检查清单，主动作是“提交复核”；待复核的是“确认签发”。右上角始终可下载。
 */
export function ReviewPage({ artifactId }: { artifactId: string }) {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [signing, setSigning] = useState<SignAction | null>(null);
  const busy = signing !== null;
  const [fileDoing, setFileDoing] = useState<FileAction | null>(null);
  const [ack, setAck] = useState(false);
  // 材料缺口已告知客户（Astra M-2）：有没读到的材料时，签发须勾选，写进签发留痕
  const [gapsAck, setGapsAck] = useState(false);
  // 待补占位（第 28 批）：【待填】【待确认】等还在文件里时，签发须勾选“已知悉，发出前补齐”
  const [placeholdersAck, setPlaceholdersAck] = useState(false);
  // 论点未经确认就签发的理由（10-23 拍板）：签发必过项，写进签发记录
  const [outlineReason, setOutlineReason] = useState("");
  const [checked, setChecked] = useState<Set<number>>(new Set());
  // 第 74 批（D-327）：团队共享事项“交给谁复核”的选择（缺省负责人）与退回时写的一句意见
  const [reviewer, setReviewer] = useState<string | null>(null);
  const [returnNote, setReturnNote] = useState("");
  const [preview, setPreview] = useState<{ text: string; office: boolean; error?: string } | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [tokenMap, setTokenMap] = useState<Map<string, string | null>>(new Map());
  // 律师看得懂的标题（内容标题在本机还原代号；取不到时用固定名称）
  const [title, setTitle] = useState<string | null>(null);
  // 文件名带代号时（第 35 批 R3）保存对话框建议还原后的名字
  const [saveName, setSaveName] = useState<string | null>(null);

  const reload = useCallback(() => {
    setErr("");
    api.completeness(artifactId).then(setData).catch((e) => setErr(e.message));
  }, [artifactId]);
  /** 文件动作统一走这里：同一时间只跑一个，结束（成功、取消保存或失败）后恢复按钮。 */
  const runFile = (k: FileAction, job: () => Promise<unknown>) => {
    if (fileDoing) return;
    setFileDoing(k);
    void job()
      .catch((e) => setErr((e as Error).message))
      .finally(() => setFileDoing(null));
  };
  useEffect(reload, [reload]);
  // D-225：签发页右栏“系统已核对”下显示本案客户授权一行（只读，点开看历史）；取不到不影响签发页其余部分
  const [authzMatter, setAuthzMatter] = useState<Matter | null>(null);
  const matterIdOfData: string | undefined = data?.matter_id;
  useEffect(() => {
    if (!matterIdOfData) return;
    let live = true;
    api
      .getMatter(matterIdOfData)
      .then((r) => live && setAuthzMatter(r.matter))
      .catch(() => live && setAuthzMatter(null));
    return () => {
      live = false;
    };
  }, [matterIdOfData]);
  useEffect(() => {
    if (!data?.matter_id) return;
    api
      .listArtifacts(data.matter_id)
      .then(async (r) => {
        const a = r.artifacts.find((x: any) => x.artifact_version_id === data.artifact_version_id);
        if (!a) return;
        const both = `${a.title ?? ""}\n${a.filename ?? ""}`;
        const map = both.includes("〔") ? await restoreTokens(data.matter_id, both) : new Map<string, string | null>();
        setTitle(artifactName(a, (t) => restoredPlain(t, map)));
        setSaveName(restoredPlain(String(a.filename ?? ""), map));
      })
      .catch(() => {});
  }, [data?.artifact_version_id, data?.matter_id]);
  const download = () =>
    runFile("download", () =>
      api.downloadArtifact(data.artifact_version_id, saveName ?? data.filename).then((saved) => {
        if (!saved) return;
        setNote("已保存（真实名称已还原）。下载已留痕。");
        return api.deliver({ artifact_version_id: data.artifact_version_id, action: "download" });
      }),
    );
  // 导出 PDF（第 29 批）：与“下载 Word”同一份文件；修订稿不导出（签发后导出清洁稿的 PDF）
  const exportPdf = () =>
    runFile("pdf", () =>
      api.exportArtifactPdf(data.artifact_version_id).then((r) => {
        if (!r) return;
        setNote(window.zrKernel?.exportPdf ? `已导出《${r.name ?? "PDF"}》（真实名称已还原）${r.opened ? "并打开" : ""}。下载已留痕。` : "已打开打印页：在打印对话框里选“存储为 PDF”。");
        return api.deliver({ artifact_version_id: data.artifact_version_id, action: "download" });
      }),
    );
  // 在 Word / WPS 中打开（v9.4 第 21 批）：存到你选的位置后用系统默认程序打开那一份；给了一句话就复制到剪贴板，Ctrl+F 粘贴即可定位
  const openInOffice = (find?: string) =>
    runFile("office", () =>
      api.openArtifactInOffice(data.artifact_version_id, saveName ?? data.filename, find ? restoredPlain(find, tokenMap) : undefined).then((r) => {
        if (!r.saved) return;
        const where = r.copied ? "那句话已复制，在 Word 里按 Ctrl+F（Mac 为 ⌘F）粘贴即可找到。" : "";
        setNote(r.opened ? `已保存并打开（真实名称已还原）。${where}下载已留痕。` : `已保存（真实名称已还原），请在保存的位置用 Word 打开。${where}下载已留痕。`);
        return api.deliver({ artifact_version_id: data.artifact_version_id, action: "download" });
      }),
    );
  // 多轮修订（V14 第 39 批）：把这份 Word 成果作为新材料，再在“按你的意见修改文书”里选它继续改（原件与成果都不变）
  const reviseFurther = () =>
    runFile("revise", () =>
      api.artifactToMaterial(data.artifact_version_id).then((r) => {
        setNote(`已把《${r.filename.replace(/\.docx$/i, "")}》作为新材料加入本事项，正在打开“按你的意见修改文书”。`);
        nav(`/start/doc-revise/${data.matter_id}`);
      }),
    );
  const flow: ReviewFlowView | null = data?.review_flow ?? null;
  const assignee = reviewer ?? defaultReviewer(flow);
  const submitForReview = async () => {
    if (signing) return;
    setSigning("submit");
    setErr("");
    try {
      const r = await api.submitReview(data.artifact_version_id, flow ? assignee : undefined);
      if (r.lawyer_note) setNote(r.lawyer_note);
      reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSigning(null);
    }
  };

  /** 第 74 批（D-327）：团队共享事项的撤回、改交给、登记已发出（都在内核记一条签名记录，随事项同步给同事）。 */
  const flowAct = async (k: "withdraw" | "reassign" | "send", job: () => Promise<unknown>, done: string) => {
    if (signing) return;
    setSigning(k);
    setErr("");
    try {
      await job();
      setNote(done);
      reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSigning(null);
    }
  };

  // 预览：Office 成果由内核渲染为白名单 HTML；文本成果取令牌形态原文；代号只在本机界面还原显示
  // 预览开始载入的时刻：大 docx 渲染要几秒，等待块据此给已用时间（第 51 批）
  const [previewSince, setPreviewSince] = useState<number | null>(null);
  useEffect(() => {
    if (!data) return;
    setPreviewSince(Date.now());
    const office = /\.(docx|xlsx)$/i.test(data.filename);
    const load = office
      ? api.artifactHtml(artifactId).then((r) => r.html)
      : /\.(md|txt|markdown|csv|json)$/i.test(data.filename)
        ? api.artifactText(artifactId).then((r) => new TextDecoder().decode(Uint8Array.from(atob(r.data_base64), (c) => c.charCodeAt(0))))
        : Promise.resolve("");
    load
      .then(async (text) => {
        setPreview({ text, office });
        if (text.includes("〔") && data.matter_id) setTokenMap(await restoreTokens(data.matter_id, text));
      })
      // Office 渲染失败不再当成“不能预览”（第 62 批）：记下原因，界面给重试
      .catch((e) => setPreview({ text: "", office, error: String(e?.message ?? "") || "没有给出具体原因" }));
  }, [data?.artifact_version_id, previewNonce]);

  const items: string[] = data?.lawyer_checklist?.items ?? [];
  // 成果里不在本机法规库的引用（第 13 批）：系统核对不了，律师逐条人工核对后勾选才能签发
  // 成果的引用核对（第 13 批复核 B13-U01/U02/U03）：分组列出、逐类勾选、勾选不齐不能签发
  const runCases = Number(data?.completeness?.run_case_offline ?? 0) || 0;
  // 论断—依据的逐条决定（C-03）：决定后用内核返回的最新核验结果，不必整页重载
  // 律师点开或收起过就按律师的（决定完最后一条不自动收起）
  const [claimsOpen, setClaimsOpen] = useState<boolean | null>(null);
  const [claimsOverride, setClaimsOverride] = useState<{ id: string; c: ArtifactCitations | null } | null>(null);
  const artCites: ArtifactCitations | null | undefined = claimsOverride && claimsOverride.id === data?.artifact_version_id ? claimsOverride.c : data?.completeness?.artifact_citations;
  const cneeds = citationNeeds(artCites, runCases);
  // 事实角标（v9.4 第 21 批，C1 §4.3）：文中日期对上事项事实行的，标“已确认 / 未确认”
  const [factMarks, setFactMarks] = useState<{ id: string; m: FactMarkView[] } | null>(null);
  // 第 75 批（D-332）：事实确认 / 驳回、同事的确认同步过来后（界面数据变更通知），重新取角标——状态只来自确认记录，不缓存结论
  const [factsNonce, setFactsNonce] = useState(0);
  useEffect(() => onDataChanged(() => setFactsNonce((n) => n + 1)), []);
  useEffect(() => {
    const id = data?.artifact_version_id;
    if (!id) return;
    let live = true;
    api
      .artifactCitations(id)
      .then(async (r) => {
        if (!live) return;
        setFactMarks({ id, m: r.facts ?? [] });
        const t = (r.facts ?? []).flatMap((x) => x.facts.flatMap((f) => [f.statement, f.quote ?? ""])).join("\n");
        if (t.includes("〔") && data?.matter_id) {
          const more = await restoreTokens(data.matter_id, t);
          if (live) setTokenMap((m) => new Map([...m, ...more]));
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [data?.artifact_version_id, factsNonce]);
  const facts = factMarks && factMarks.id === data?.artifact_version_id ? factMarks.m : [];
  const cites = useMemo(() => {
    const marks = [...(artCites?.checked ? previewCites(artCites.items ?? [], (t) => restoredPlain(t, tokenMap)) : []), ...previewFactMarks(facts, (t) => restoredPlain(t, tokenMap))];
    return marks.length > 0 ? marks : undefined;
  }, [artCites, facts, tokenMap]);
  const gaps = Number(data?.material_gaps ?? 0) || 0;
  const placeholders: { total: number; kinds: { text: string; n: number }[] } = data?.placeholders ?? { total: 0, kinds: [] };
  const internalOnly = data?.audience === "internal";
  const outlineOpen = data?.outline_unconfirmed === true;
  /** 没通过的项“去处理”（Astra M-2）：材料回到任务过程、引用滚到下面的引用核对、版本回到事项的成果。 */
  const goFix = (k: NonNullable<Check["fix"]>) => {
    // 材料：到事项的材料页（重新解析与识别在那里；没读到的文件名在下面列出，复核 RB16B-07）
    if (k === "materials") nav(`/matter/${data.matter_id}`);
    else if (k === "citations") document.getElementById("review-citations")?.scrollIntoView({ block: "start" });
    else nav(data?.latest_artifact_version_id && data.latest_artifact_version_id !== data.artifact_version_id ? `/review/${data.latest_artifact_version_id}` : `/matter/${data.matter_id}`);
  };
  const [cticks, setCticks] = useState<CitationTicks>({ cases: false, outside: false, unchecked: false, timing: false });
  const act = useCallback(
    async (decision: "approved" | "rejected") => {
      if (signing) return;
      setSigning(decision);
      setErr("");
      try {
        await api.approve(artifactId, {
          decision,
          expected_sha256: data.sha256,
          // 团队共享事项退回时的一句意见（随退回同步给提交人）
          ...(decision === "rejected" && data.review_flow ? { note: returnNoteOf(returnNote) } : {}),
          // 人工核对的勾选只作留痕（不代表系统验证）
          checklist: {
            reviewed_open_items: ack,
            lawyer_checked: [...checked].sort((a, b) => a - b),
            lawyer_items: items.length,
            lawyer_checklist_sha256: data.lawyer_checklist?.sha256 ?? null,
            skill: data.lawyer_checklist?.skill ?? null,
            ...citationChecklist(cneeds, cticks),
            // 内部稿与对外稿的确认语不同（复核 RB16B-08）：内部稿只确认“已知悉、结论未覆盖”，对外稿确认“缺口已在文件中写明、随文件告知客户”
            ...(gaps > 0 ? { gaps_disclosed: gapsAck, material_gaps: gaps, gaps_statement: internalOnly ? "acknowledged_not_covered" : "disclosed_in_document" } : {}),
            ...(outlineOpen ? { outline_unconfirmed_reason: outlineReason.replace(/\s+/g, " ").trim() } : {}),
            ...(placeholders.total > 0 ? { placeholders_acknowledged: placeholdersAck, placeholders: placeholders.total } : {}),
            at: new Date().toISOString(),
          },
        });
        reload();
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setSigning(null);
      }
    },
    [signing, artifactId, data, ack, checked, items.length, reload, cneeds, cticks, gapsAck, outlineOpen, outlineReason, placeholders.total, placeholdersAck, returnNote],
  );

  const latest = !!data?.is_latest_version;
  const pending = data?.status === "pending_review";
  const draft = data?.status === "draft";
  // 第 74 批（D-327）：团队共享事项里本人能不能签发、能不能提交（只看不能）
  const canSign = !flow || flow.can_sign;
  const canSubmit = !flow || flow.my_role !== "viewer";
  const flowNote = flow && data ? reviewFlowNote(data.status, flow) : null;
  const openItems: unknown[] = data?.completeness?.open_items ?? [];
  // 第 74 批 FX9（设计评分第二轮 P11-2）：复核人退回之后，稿子回到提交人手里——复核人这边不再给“交给某某复核”（那是提交人的动作）
  const returnedByMe = !!flow && draft && returnedToOther(flow);
  const submitHere = canSubmit && !returnedByMe;
  // 页头次要动作（P11-1：窄屏收进“⋯”）
  const secondary: { key: "download" | "pdf" | "revise" | "office"; label: string; busyText: string; title?: string; run: () => void }[] = !data
    ? []
    : [
        { key: "download" as const, label: downloadPlan(data.filename).label, busyText: "正在保存…", run: download },
        ...(/\.docx$/i.test(data.filename) && data.kind !== "revision_draft" ? [{ key: "pdf" as const, label: "导出 PDF", busyText: "正在导出…", title: "与“下载 Word”同一份文件，排版后存成 PDF（修订稿签发后可导出清洁稿的 PDF）", run: exportPdf }] : []),
        // 第 74 批 FX9（验收 A·P3-1）：只看成员不能往事项里加材料——不给“作为底稿继续修改”
        ...(/\.docx$/i.test(data.filename) && canSubmit ? [{ key: "revise" as const, label: "作为底稿继续修改", busyText: "正在加入材料…", title: "把这份 Word 作为新材料加入本事项，在它上面按你的意见继续修改（下一轮修订痕迹以它为底稿；原件与这份成果都不变）", run: reviseFurther }] : []),
        ...(/\.(docx|xlsx)$/i.test(data.filename) ? [{ key: "office" as const, label: `在 ${/\.xlsx$/i.test(data.filename) ? "Excel" : "Word"} 中打开`, busyText: "正在打开…", title: "保存到你选的位置，再用 Word / WPS 打开那一份", run: () => openInOffice() }] : []),
      ];
  return (
    <main className="main">
      <div className="review-page">
        {/* 只留面包屑一套返回（v9.4 U1 #13）；“查看任务过程”移到标题右侧（复核 B13-U10） */}
        <Breadcrumb items={[{ label: "成果", href: "/deliverables" }, { label: title ?? data?.filename ?? "…" }]} />
        <div className="page-head">
          <h1 className="page-title" title={data?.filename ?? ""}>{title ?? data?.filename ?? "…"}</h1>
          <span className="page-head-actions rv-head-actions">
            {data?.run_id && data?.matter_id && (
              <button className="btn-link" onClick={() => nav(`/run/${data.run_id}/${data.matter_id}`)}>
                查看任务过程
              </button>
            )}
            {/* 第 74 批 FX9（设计评分第二轮 P11-1）：下载 / 导出 / 底稿 / 在 Word 中打开是次要动作——宽屏平铺，窄屏（≤1180）收进“⋯”，按钮一律不折行 */}
            {secondary.length > 0 && (
              <span className="rv-secondary">
                {secondary.map((a) => (
                  <button key={a.key} className="btn-ghost" disabled={fileDoing !== null} aria-busy={fileDoing === a.key} onClick={a.run} title={a.title}>
                    <BusyLabel busy={fileDoing === a.key} busyText={a.busyText}>{a.label}</BusyLabel>
                  </button>
                ))}
              </span>
            )}
            {secondary.length > 0 && (
              <details className="rv-more">
                <summary className="btn-ghost" aria-label="更多操作">
                  <Icon.more />
                </summary>
                <div className="rv-more-menu" role="menu">
                  {secondary.map((a) => (
                    <button key={a.key} role="menuitem" className="rv-more-item" disabled={fileDoing !== null} onClick={(e) => { (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open"); a.run(); }}>
                      {fileDoing === a.key ? a.busyText : a.label}
                    </button>
                  ))}
                </div>
              </details>
            )}
            {/* 第 74 批 FX9（设计评分 P11-1）：“交给谁复核”放在主按钮旁（原在右栏核对清单最底部，要滚过十来条才找到） */}
            {data && draft && latest && submitHere && flow && flow.candidates.length > 0 && (
              <span className="rv-submit-group">
                <span className="rv-assignee-k">交给</span>
                <Select aria-label="交给谁复核" className="rv-assignee" value={assignee ?? ""} disabled={busy} options={reviewerOptions(flow.candidates)} onChange={(v) => setReviewer(v)} />
                <button className="btn-primary" disabled={busy || !assignee} aria-busy={signing === "submit"} onClick={() => void submitForReview()}>
                  <BusyLabel busy={signing === "submit"} busyText="正在提交…">{submitLabel(flow, assignee)}</BusyLabel>
                </button>
              </span>
            )}
            {/* 第 71 批（区域 8）：顶栏最右给一个主按钮——草稿“提交复核”直接提交；待复核“去签发”滚到签发区（签发须先勾选确认，不在顶栏一键签发） */}
            {data && draft && latest && submitHere && !flow && (
              <button className="btn-primary" disabled={busy} aria-busy={signing === "submit"} onClick={() => void submitForReview()}>
                <BusyLabel busy={signing === "submit"} busyText="正在提交…">提交复核</BusyLabel>
              </button>
            )}
            {data && pending && latest && canSign && (
              <button
                className="btn-primary"
                onClick={() => {
                  const el = document.getElementById("review-sign");
                  el?.scrollIntoView({ behavior: "smooth", block: "center" });
                  el?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
                }}
              >
                去签发
              </button>
            )}
          </span>
        </div>
        {data && (
          // 第 55 批：这份文件在“草稿 → 待复核 → 已签发”里走到哪一步（与成果页的流程条同一套阶段），原来只有一行灰字
          <div className="rv-status">
            <ol className="rv-stages" aria-label={`复核进度：${STATUS_TEXT[data.status] ?? "状态未知"}`}>
              {(flow ? teamReviewSteps(data.status, flow) : reviewSteps(data.status)).map((st) => (
                <li key={st.key} className={`rv-stage rv-${st.state}`} aria-current={st.state === "now" ? "step" : undefined}>
                  <span className="rv-stage-dot" aria-hidden="true">{st.state === "done" ? <Icon.check /> : null}</span>
                  {st.label}
                </li>
              ))}
            </ol>
            <span className="rv-version">第 {data.version} 版</span>
            {draft && !flowNote && <span className="rv-hint">提交复核后才能签发</span>}
            {flowNote && <span className="rv-hint">{flowNote}</span>}
            {data.status === "superseded" && <span className="rv-hint">已有新版本，这一版只能查看</span>}
          </div>
        )}
        {err && !data && <LoadError what="这份成果" message={err} onRetry={reload} />}
        {err && data && <div className="banner banner-red">{err}</div>}
        {/* 首屏占位（第 51 批）：左预览、右检查两栏的骨架，数据回来前保持最终版式，不只剩一个“…” */}
        {!data && !err && (
          <div className="review-cols">
            <section className="review-preview" aria-label="成果预览">
              <ListSkeleton rows={6} label="正在载入成果" />
            </section>
            <aside className="review-checks" aria-hidden="true">
              <ListSkeleton rows={5} label="正在载入签发前检查" />
            </aside>
          </div>
        )}
        {data && (
          <div className="review-cols">
            <section className="review-preview" aria-label="成果预览">
              {preview === null ? (
                <WaitBlock variant="inline" title="正在载入预览…" since={previewSince} longHint="文件较大时排版要多等一会儿；也可以先下载后在 Word 里打开。" />
              ) : preview.text ? (
                <SafePreview filename={data.filename} text={preview.text} tokenMap={tokenMap} office={preview.office} {...(cites ? { cites } : {})} />
              ) : preview.error ? (
                <PreviewError
                  message={preview.error}
                  onRetry={() => {
                    setPreview(null);
                    setPreviewNonce((n) => n + 1);
                  }}
                />
              ) : (
                <div className="muted">这种文件不能在应用内预览，请下载后打开。</div>
              )}
              {factMarksSummary(facts) && (
                <p className="muted fact-marks-summary">
                  {factMarksSummary(facts)}
                  {facts.some((m) => m.status === "proposed") && "；“未确认”的请先到事项“事实”里确认或改正"}
                </p>
              )}
            </section>
            <aside className="review-checks" aria-label="签发前检查">
              <div className="section-title">系统已核对</div>
              <ul className="check-list">
                {systemChecks(data.completeness, latest).map((c) => (
                  <li key={c.label} className={c.ok === false ? "check-bad" : c.ok ? "check-ok" : "check-info"}>
                    <span className="check-mark" aria-hidden="true">{c.ok === false ? "✕" : c.ok ? "✓" : "·"}</span>
                    <span>
                      <b>{c.label}</b>：{c.text}
                      {c.fix === "materials" && (data.material_gap_files ?? []).length > 0 && <span className="muted">（没读到：{(data.material_gap_files as string[]).slice(0, 5).join("、")}）</span>}
                      {c.fix && (
                        <button className="btn-link check-fix" onClick={() => goFix(c.fix!)}>
                          {c.fix === "materials" ? "去看材料" : c.fix === "citations" ? "去核对" : "看最新版本"}
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              {authzMatter && <AuthorizationTrail matter={authzMatter} />}
              {/* 页级读不清（§9 第 9 项默认做法）：只列出、不要求勾选；律师据此决定是否核对原件 */}
              {(data.partial_pages ?? []).some((x: any) => x.total > 0) && (
                <div className="banner banner-gray" role="note">
                  部分页读不清：{partialPagesText(data.partial_pages)}。结论可能没有覆盖这些页，必要时请核对原件。
                </div>
              )}
              {(blankPagesText(data.partial_pages ?? []) || (data.read_truncated ?? []).length > 0) && (
                <p className="muted">
                  {[blankPagesText(data.partial_pages ?? []), (data.read_truncated ?? []).length > 0 ? `${(data.read_truncated as string[]).join("、")} 较长，只读了前 5 万字` : ""].filter(Boolean).join("；")}。
                </p>
              )}
              {openItems.length > 0 && (
                <div className="banner banner-orange">
                  需要你确认的事项：
                  <ul>
                    {openItems.map((it, i) => (
                      <li key={i}>{openItemText(it)}</li>
                    ))}
                  </ul>
                </div>
              )}
              {/* 第 74 批 FX9（设计评分 P11-4）：已签发 / 已发出后不再写“签发前须处理”，改说签发时已知悉 */}
              {data.blockers.length > 0 &&
                (data.status === "approved" || data.status === "issued" ? (
                  <div className="banner banner-gray" role="note">
                    {signedBlockersText(data.blockers, flow?.approved_by ? personName(flow.approved_by) : (data.approved_by?.name ?? null))}
                  </div>
                ) : (
                  <div className="banner banner-orange">签发前须处理：{data.blockers.join("；")}</div>
                ))}
              <div id="review-citations" />

              {cneeds.counts.wrong > 0 && (
                <div className="banner banner-red">
                  这些引用核对不通过，要先改正再签发：
                  <ul>
                    {cneeds.wrong.slice(0, 20).map((c, i) => (
                      <li key={i}>
                        {c.raw}
                        {c.reason ? `（${c.reason}）` : ""}
                      </li>
                    ))}
                  </ul>
                  {cneeds.counts.wrong > Math.min(20, cneeds.wrong.length) && <div className="muted">另有 {cneeds.counts.wrong - Math.min(20, cneeds.wrong.length)} 条，见成果原文。</div>}
                </div>
              )}
              {cneeds.counts.cases > 0 && (
                <div className="banner banner-orange">
                  这些案号系统离线核对不了，请逐个在裁判文书网等官方来源核对：
                  <ul>
                    {cneeds.cases.slice(0, 20).map((c, i) => (
                      <li key={i}>{c.raw}</li>
                    ))}
                  </ul>
                  {cneeds.counts.cases - runCases > Math.min(20, cneeds.cases.length) && <div className="muted">另有 {cneeds.counts.cases - runCases - Math.min(20, cneeds.cases.length)} 个，见成果原文。</div>}
                  {runCases > 0 && <div className="muted">另有 {runCases} 个出现在本次任务用到的材料里，见材料原文。</div>}
                  <label>
                    <input type="checkbox" checked={cticks.cases} onChange={(e) => setCticks((t) => ({ ...t, cases: e.target.checked }))} /> 已逐个核对上面的案号
                  </label>
                </div>
              )}
              {cneeds.counts.outside > 0 && (
                <div className="banner banner-orange">
                  这些引用系统没法核对（不在本机法规库里，或款项、适用版本与法规库对不上），请逐条查原文核对：
                  <ul>
                    {cneeds.outside.slice(0, 20).map((c, i) => (
                      <li key={i}>
                        {c.raw}
                        {c.reason ? <span className="muted">：{c.reason}</span> : null}
                      </li>
                    ))}
                  </ul>
                  {cneeds.counts.outside > Math.min(20, cneeds.outside.length) && <div className="muted">另有 {cneeds.counts.outside - Math.min(20, cneeds.outside.length)} 条，见成果原文。</div>}
                  <label>
                    <input type="checkbox" checked={cticks.outside} onChange={(e) => setCticks((t) => ({ ...t, outside: e.target.checked }))} /> 已逐条人工核对上面的引用
                  </label>
                </div>
              )}
              {cneeds.counts.timing > 0 && (
                <div className="banner banner-orange">
                  {cneeds.eventDate ? `本事项的事件时点是 ${cneeds.eventDate}。` : ""}这些引用要按事件发生时的版本或本事项的地域再核对一次：
                  <ul>
                    {cneeds.timing.slice(0, 20).map((c, i) => (
                      <li key={i}>
                        {c.raw}
                        <span className="muted">：{c.timing}</span>
                      </li>
                    ))}
                  </ul>
                  {cneeds.counts.timing > Math.min(20, cneeds.timing.length) && <div className="muted">另有 {cneeds.counts.timing - Math.min(20, cneeds.timing.length)} 条，见成果原文。</div>}
                  <label>
                    <input type="checkbox" checked={cticks.timing === true} onChange={(e) => setCticks((t) => ({ ...t, timing: e.target.checked }))} /> 已按事件时点和地域核对上面的引用
                  </label>
                </div>
              )}
              {artCites?.checked && (artCites.items ?? []).length > 0 && (
                <details className="pane-fold" open={claimsOpen ?? (cneeds.counts.supportPending > 0 || cneeds.counts.unsupported > 0)} onToggle={(e) => setClaimsOpen(e.currentTarget.open)}>
                  <summary>
                    论断与依据
                    {cneeds.counts.supportPending > 0 ? `（${cneeds.counts.supportPending} 条待你逐条确认）` : cneeds.counts.unsupported > 0 ? `（${cneeds.counts.unsupported} 条标为不支持，须先改正）` : ""}
                  </summary>
                  <CitationClaims
                    artifactVersionId={data.artifact_version_id}
                    citations={artCites}
                    tokenMap={tokenMap}
                    {...(/\.docx$/i.test(data.filename) ? { onLocate: (claim: string) => openInOffice(claim) } : {})}
                    readOnly={!["draft", "pending_review", "pending_verification"].includes(data.status)}
                    onChanged={(c) => {
                      setClaimsOverride({ id: data.artifact_version_id, c });
                      // 签发前须处理的清单也要跟着变
                      reload();
                    }}
                  />
                </details>
              )}
              {cneeds.partial > 0 && <p className="muted">另有 {cneeds.partial} 条引用只核到条号，款项没有核对（法规库没有这一条的正文）。</p>}
              {cneeds.unrecognized > 0 && <p className="muted">文中另有 {cneeds.unrecognized} 处“第X条”系统没认出是哪部法规，请自行核对。</p>}
              {cneeds.unchecked && (
                <div className="banner banner-orange">
                  系统读不出这份文件的文字（例如图片、扫描件、PDF），没有核对其中的引用。如果文中有法条或案号，请人工核对；没有的话勾选即可。
                  <label>
                    <input type="checkbox" checked={cticks.unchecked} onChange={(e) => setCticks((t) => ({ ...t, unchecked: e.target.checked }))} /> 这份文件的引用已人工核对
                  </label>
                </div>
              )}

              <div className="section-title">你来核对</div>
              {items.length > 0 ? (
                <>
                  <p className="muted">按本所方法的检查项逐条核对；勾选表示你已人工核对。</p>
                  <ul className="lawyer-checks">
                    {items.map((t, i) => (
                      <li key={i}>
                        <label>
                          <input
                            type="checkbox"
                            checked={checked.has(i)}
                            onChange={(e) =>
                              setChecked((s) => {
                                const n = new Set(s);
                                if (e.target.checked) n.add(i);
                                else n.delete(i);
                                return n;
                              })
                            }
                          />
                          {checkItemText(t)}
                        </label>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="muted">这类文件没有固定检查项，请按所内要求核对。</p>
              )}
              {gaps > 0 && canSign && (
                <label className="review-ack">
                  <input type="checkbox" checked={gapsAck} onChange={(e) => setGapsAck(e.target.checked)} />
                  {internalOnly
                    ? `本次有 ${gaps} 份材料没有读到：我已知悉，结论没有覆盖这些材料（会写进签发记录）`
                    : `本次有 ${gaps} 份材料没有读到：缺口已在文件中写明，将随文件告知客户（会写进签发记录）`}
                </label>
              )}
              {placeholders.total > 0 && canSign && (
                <label className="review-ack">
                  <input type="checkbox" checked={placeholdersAck} onChange={(e) => setPlaceholdersAck(e.target.checked)} />
                  {`文件里还有 ${placeholders.total} 处待补占位（${placeholders.kinds.slice(0, 3).map((k) => k.text).join("、")}等）：我已知悉，发出前在 Word 里补齐（会写进签发记录）`}
                </label>
              )}
              {outlineOpen && pending && (
                <label className="field review-reason">
                  <span>论点与依据没经你确认就产出了这份成果。不回任务页确认、直接签发的理由（会写进签发记录）</span>
                  <input value={outlineReason} maxLength={200} placeholder="例如：论点已在电话里与合伙人逐条核过" onChange={(e) => setOutlineReason(e.target.value)} aria-label="不确认论点就签发的理由" />
                  {/* 不足 4 字时“确认签发”不可点，说一句为什么（第 25 批走查） */}
                  {outlineReason.trim() !== "" && [...outlineReason.replace(/\s+/g, " ").trim()].length < 4 && <small className="muted">理由至少写 4 个字</small>}
                </label>
              )}
              {flow && invalidRecordsText(flow.invalid) && (
                <div className="banner banner-gray" role="note">
                  {invalidRecordsText(flow.invalid)}
                </div>
              )}
              {/* 第 74 批（D-327）：团队共享事项“交给谁复核”——草稿时选人提交；待复核时提交人、负责人或可签发的同事可以改交给别人 */}
              {/* 草稿“交给谁复核”在页头主按钮旁（FX9，P11-1）；这里只留待复核时的“改交给” */}
              {flow && latest && pending && flow.can_reassign && flow.candidates.length > 0 && (
                <label className="field review-reason">
                  <span>改交给</span>
                  <Select
                    aria-label="改交给谁复核"
                    value={flow.assignee?.user_id ?? ""}
                    disabled={busy}
                    options={reviewerOptions(flow.candidates)}
                    onChange={(v) => void flowAct("reassign", () => api.reassignReview(data.artifact_version_id, v), `已改交给${reviewerOptions(flow.candidates).find((o) => o.value === v)?.label ?? "同事"}复核`)}
                  />
                </label>
              )}
              {flow && flow.candidates.length === 0 && draft && <p className="muted">这个事项里还没有能复核签发的同事：请负责人在事项成员里把一位同事设为“一起办 · 可签发”。</p>}
              {flow && pending && canSign && (
                <label className="field review-reason">
                  <span>退回时写一句意见（可不写；会同步给提交人）</span>
                  <input value={returnNote} maxLength={RETURN_NOTE_MAX} placeholder="例如：第三条的依据再补一条司法解释" onChange={(e) => setReturnNote(e.target.value)} aria-label="退回意见" />
                </label>
              )}
              {/* 第 74 批 FX9（验收 A·P3-1）：不能签发的人（只看、一起办）不给这个勾选——它只为签发 */}
              {canSign && !returnedByMe && (
                <label className="review-ack" id="review-sign">
                  <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                  我已实质复核全部内容{openItems.length > 0 ? "与需要确认的事项" : ""}（点选不等于复核，系统会记录这次确认）
                </label>
              )}
              <div className="review-actions">
                {canSign && !returnedByMe && (
                  <button className="btn-ghost" disabled={busy || !pending} aria-busy={signing === "rejected"} onClick={() => void act("rejected")}>
                    <BusyLabel busy={signing === "rejected"} busyText="正在退回…">退回</BusyLabel>
                  </button>
                )}
                {/* 第 74 批 FX9（设计评分第二轮 P11-3）：“撤回复核”是提交人的动作——复核人页面不给（复核人要不签就写意见退回） */}
                {flow && pending && flow.can_withdraw && flow.submitted_by?.is_me && (
                  <button className="btn-ghost" disabled={busy} aria-busy={signing === "withdraw"} onClick={() => void flowAct("withdraw", () => api.withdrawReview(data.artifact_version_id), "已撤回复核：回到草稿，同事电脑上的“等你复核”同步后消失")}>
                    <BusyLabel busy={signing === "withdraw"} busyText="正在撤回…">撤回复核</BusyLabel>
                  </button>
                )}
                {draft ? (
                  submitHere && (
                    <button className="btn-primary" disabled={busy || !latest || (!!flow && !assignee)} aria-busy={signing === "submit"} onClick={() => void submitForReview()}>
                      <BusyLabel busy={signing === "submit"} busyText="正在提交…">{flow ? submitLabel(flow, assignee) : "提交复核"}</BusyLabel>
                    </button>
                  )
                ) : flow && data.status === "approved" && data.audience !== "internal" ? (
                  <button className="btn-primary" disabled={busy} aria-busy={signing === "send"} onClick={() => void flowAct("send", () => api.deliver({ artifact_version_id: data.artifact_version_id, action: "external_send" }), "已登记为已发出：同事电脑上同步显示“已发送”")} title="本产品不替你发送：在邮件或微信里发给客户后点这里登记">
                    <BusyLabel busy={signing === "send"} busyText="正在登记…">登记已发出</BusyLabel>
                  </button>
                ) : !canSign ? null : (
                  <button className="btn-primary" disabled={busy || !pending || !ack || !latest || !citationsAllowSign(cneeds, cticks) || (gaps > 0 && !gapsAck) || (placeholders.total > 0 && !placeholdersAck) || (outlineOpen && [...outlineReason.replace(/\s+/g, " ").trim()].length < 4)} aria-busy={signing === "approved"} onClick={() => void act("approved")}>
                    <BusyLabel busy={signing === "approved"} busyText="正在签发…">确认签发</BusyLabel>
                  </button>
                )}
                <span className="spacer" />
                <button className="btn-ghost" disabled={fileDoing !== null} aria-busy={fileDoing === "download"} onClick={download} title="下载会记入事项记录">
                  <BusyLabel busy={fileDoing === "download"} busyText="正在保存…">下载</BusyLabel>
                </button>
              </div>
              {/* 复核人署名（Astra M-2）：签发前显示本人，签发后显示签发人与时刻；复核完成不代表合同已签署或建议必然适用 */}
              {flow && pending && !canSign && <p className="muted">{cannotSignText(flow)}</p>}
              <p className="muted review-signer">
                {/* 第 74 批（D-327）：团队共享事项按同步过来的记录写签发人与复核人（核对不通过的签发不算） */}
                {flow
                  ? flow.approved_by
                    ? `签发人：${personName(flow.approved_by)}（${fmtTime(flow.approved_at)}）。${data.approved_by?.outline_unconfirmed_reason ? `不确认论点就签发的理由：${data.approved_by.outline_unconfirmed_reason}。` : ""}`
                    : pending && flow.assignee
                      ? `复核人：${personName(flow.assignee)}。`
                      : ""
                  : data.approved_by
                  ? `签发人：${data.approved_by.name ?? "本所其他成员"}（${fmtTime(data.approved_by.at)}）。${data.approved_by.outline_unconfirmed_reason ? `不确认论点就签发的理由：${data.approved_by.outline_unconfirmed_reason}。` : ""}`
                  : data.rejected_by
                    ? `退回人：${data.rejected_by.name ?? "本所其他成员"}（${fmtTime(data.rejected_by.at)}）。`
                    : data.reviewer
                      ? `复核人：${data.reviewer.name ?? "你"}。`
                      : ""}
                复核签发不代表文书已提交、合同已签署，也不代表观点或建议必然被采纳。
              </p>
              {note && <p className="muted">{note}</p>}
              {!pending && !draft && <p className="muted">只有“待你复核”的成果可以签发或退回。</p>}
              <details className="review-proof">
                <summary className="muted">签发记录</summary>
                <p className="muted">签发的就是这一份文件；签发后再改会生成新版本，要重新签发。内部稿不能发给客户。</p>
                <p className="muted">可核对是否被改过：<span className="mono">{data.sha256.slice(0, 16)}…</span></p>
              </details>
            </aside>
          </div>
        )}
      </div>
    </main>
  );
}

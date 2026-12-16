/**
 * 通用办公（第 78 批，D-379）：PPT、文档、表格、深度研究、设计——与 Kimi Chat 的同名能力对齐，不挂事项。
 *   新建：选类型 → 写要求 → 可附本机文件（逐个在本机抽文字核对当事人与个人标识）→ 确认卡列明发出什么、发给谁 → 发出。
 *   任务页：逐轮时间线（要求、附件、回复、产出文件与逐页预览）；做好后可在同一任务里继续提修改；结束任务即删除云端会话。
 * 通用办公不做令牌化：要求与附件命中本人事项的当事人或含证件号、电话等个人标识即拦下（内核与出站闸门各查一遍）。
 * 产出文件只存在这台电脑上（加密存储）；保存到本机后可直接用 Office / WPS 打开。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { api, KernelError, onKernelEvent, type OfficeAccess, type OfficeFile, type OfficeJob, type OfficeMode, type OfficeStaged, type OfficeTurn } from "../api.ts";
import { nav } from "../App.tsx";
import { Icon } from "../components/Icons.tsx";
import { ComposerFrame, SendButton, sendOnEnter } from "../components/ComposerFrame.tsx";
import { Modal } from "../components/Modal.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { SafePreview } from "../components/SafePreview.tsx";
import { KimiPulse, LoadError, useElapsed } from "../components/Loading.tsx";
import { fmtTime, fmtWhen } from "../lib/labels.ts";
import { fmtWait } from "../lib/waiting.ts";
import { ensureAiNotice } from "../lib/ai-notice.ts";
import { notifyDataChanged } from "../lib/events.ts";
import "../styles-office.css";

export const OFFICE_MODE_ORDER: OfficeMode[] = ["ppt", "doc", "sheet", "research", "design"];
export function isOfficeMode(x: unknown): x is OfficeMode {
  return typeof x === "string" && (OFFICE_MODE_ORDER as string[]).includes(x);
}

export const OFFICE_MODE_INFO: Record<OfficeMode, { label: string; title: string; lead: string; placeholder: string; examples: string[]; time: string }> = {
  ppt: {
    label: "PPT",
    title: "做 PPT",
    lead: "原生可编辑的 .pptx，逐页出预览图；可以附上材料让它据此成稿。",
    placeholder: "写清主题、页数、受众和风格，例如：给新入职律师讲《民法典》合同编通则司法解释要点，10 页左右",
    examples: ["做一份 10 页左右的新入职律师培训 PPT：《民法典》合同编通则司法解释要点，每页配一个案例提示", "把附件里的年度工作总结做成 8～12 页的汇报 PPT，简洁商务风"],
    time: "通常 15～25 分钟",
  },
  doc: {
    label: "文档",
    title: "写文档",
    lead: "Word 文档（.docx）：标题层级、页码齐全，可直接编辑。",
    placeholder: "写清文档用途、结构和篇幅，例如：律所内部《生成式 AI 使用规范》，含适用范围、禁止事项、复核责任",
    examples: ["写一份律所内部《生成式 AI 使用规范》（适用于律师和助理），包括适用范围、禁止事项、数据保护、复核责任", "把附件的会议记录整理成正式会议纪要，列出决议事项、负责人和完成时间"],
    time: "通常 5～15 分钟",
  },
  sheet: {
    label: "表格",
    title: "做表格",
    lead: "Excel 表格（.xlsx）：公式、格式、必要的图表齐全；示例数据会标明为示例。",
    placeholder: "写清表格要记录什么、怎么汇总，例如：案件工时统计表，按律师和月份汇总并出图",
    examples: ["做一张律所案件工时统计表模板：按律师、案件、日期记录工时，自动汇总每人每月工时并出图", "把附件里的数据整理成表格，按月份汇总并加一张趋势图"],
    time: "通常 5～15 分钟",
  },
  research: {
    label: "深度研究",
    title: "深度研究",
    lead: "联网检索公开资料，出 Word 研究报告并另存 PDF；每个事实注明来源网址与检索日期。",
    placeholder: "写清研究问题、范围和时间段，例如：近三年数据出境安全评估的监管动态与典型执法案例",
    examples: ["研究近三年中国数据出境安全评估的监管动态和典型执法案例，形成研究报告", "梳理生成式人工智能服务在中国的合规要求（备案、标识、数据安全），附官方来源"],
    time: "通常 15～30 分钟",
  },
  design: {
    label: "设计",
    title: "做设计",
    lead: "海报、配图、头图等设计稿（PNG），另附 PDF 版本。",
    placeholder: "写清用途、尺寸和要放的文字，例如：公益法律讲座竖版海报，主题“劳动者权益保护”",
    examples: ["设计一张律所公益法律讲座的竖版海报，主题“劳动者权益保护”，时间地点处留空", "做一张公众号头图：主题“新《公司法》注册资本五年内缴足”"],
    time: "通常 5～15 分钟",
  },
};

/** 不挂事项的范围说明（输入框下常驻一行）。 */
export const OFFICE_SCOPE_NOTE = "不挂事项、不替换姓名：请不要写入具体案件的当事人、证件号、电话等；涉及案件的工作请在事项里做";
/** 第 79 批：首屏写明要求与附件上云、怎么计费（第 78 批评分扣分项）。 */
/** 任务页输入框下的短提醒（窄屏不折三行）；完整说法在悬停提示与新建页提示条里。 */
export const OFFICE_SCOPE_SHORT = "不挂事项、不替换姓名：别写当事人、证件号、电话；案件工作请在事项里做";
// 第 79 批评分复核：文件在任务进行中留在托管会话里（多轮修改要用），结束任务或闲置 2 小时后才删——不能写“只存在这台电脑上”
export const OFFICE_CLOUD_NOTE = "要求和附件会发到云端，由 Kimi 办公智能体（月之暗面托管）处理，按实际用量计入本月额度。做好的文件取回这台电脑保存，取回后云端副本即删除；云端会话在你结束任务或闲置 2 小时后删除。";

const STATUS_LABEL: Record<OfficeJob["status"], string> = { queued: "正在发出", running: "正在做", ready: "已完成", failed: "没有做成", closed: "已结束" };

export function OfficePage({ mode, jobId }: { mode?: OfficeMode; jobId?: string }) {
  // 复核 #6：换办公任务时整页重建（查看栏、草稿、自动打开都归新任务），不沿用上一个任务的状态
  if (jobId) return <OfficeJobView key={jobId} jobId={jobId} />;
  return <OfficeNew mode={mode ?? "ppt"} />;
}

// ─── 新建 ───

function OfficeNew({ mode }: { mode: OfficeMode }) {
  const info = OFFICE_MODE_INFO[mode];
  const [text, setText] = useState("");
  const [staged, setStaged] = useState<OfficeStaged[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ErrView | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [access, setAccess] = useState<{ a: OfficeAccess; version: string } | null>(null);
  const [notice, setNotice] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    api
      .officeList()
      .then((r) => {
        setConfigured(r.configured);
        setAccess({ a: r.access, version: r.notice_version });
        setNotice(r.configured && r.access.state === "needs_notice");
      })
      .catch(() => setConfigured(false));
  }, []);
  const ackNotice = async () => {
    try {
      await api.officeAckNotice(access!.version);
      setAccess({ a: { state: "open" }, version: access!.version });
      setNotice(false);
    } catch (e) {
      setNotice(false);
      setErr(errView(e));
    }
  };
  useEffect(() => {
    inputRef.current?.focus();
  }, [mode]);

  const submit = async () => {
    if (!text.trim() || busy) return;
    setErr(null);
    if (!(await ensureAiNotice(api.aiNotice, api.ackAiNotice, "office"))) return;
    setConfirm(true);
  };
  const go = async () => {
    setConfirm(false);
    setBusy(true);
    try {
      const job = await api.officeStart({ mode, prompt: text.trim(), stage_ids: staged.map((s) => s.stage_id) });
      notifyDataChanged();
      nav(`/office/${job.job_id}`);
    } catch (e) {
      setErr(errView(e));
      setBusy(false);
    }
  };

  if (configured && access?.a.state === "closed") return <OfficeClosed reason={access.a.reason} />;
  const needsNotice = access?.a.state === "needs_notice";
  return (
    <div className="chat chat-blank office">
      <main className="chat-main">
        <div className="chat-messages">
          <div className="chat-empty office-empty">
            <h2>{info.title}</h2>
            <p className="muted office-lead">{info.lead}</p>
            <div className="office-modes" role="tablist" aria-label="办公类型">
              {OFFICE_MODE_ORDER.map((m) => (
                <button key={m} role="tab" aria-selected={m === mode} className={`office-mode${m === mode ? " on" : ""}`} onClick={() => m !== mode && nav(`/office/new/${m}`)}>
                  {OFFICE_MODE_INFO[m].label}
                </button>
              ))}
            </div>
          </div>
          {needsNotice && !notice && (
            <div className="banner banner-orange">
              第一次使用前要先看过告知。
              <button type="button" className="btn-link" onClick={() => setNotice(true)}>看告知</button>
            </div>
          )}
          {configured === false && <div className="banner banner-orange">这台电脑还没有启用通用办公（需要连上本所的云端服务）。</div>}
          {err && <ErrBanner err={err} />}
        </div>
        <div className="chat-composer-wrap">
          <OfficeComposer
            inputRef={inputRef}
            text={text}
            setText={setText}
            staged={staged}
            setStaged={setStaged}
            placeholder={info.placeholder}
            busy={busy}
            disabled={configured === false || needsNotice}
            onSubmit={() => void submit()}
            onError={setErr}
          />
          <div className="office-notice" role="note">
            <Icon.shield />
            <div>
              <p>{OFFICE_SCOPE_NOTE}。</p>
              <p>{OFFICE_CLOUD_NOTE}</p>
            </div>
          </div>
          <div className="office-examples">
            {info.examples.map((q) => (
              <button
                key={q}
                className="chip chat-example"
                onClick={() => {
                  setText(q);
                  setErr(null);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      </main>
      {notice && <OfficeNotice onOk={() => void ackNotice()} onCancel={() => setNotice(false)} />}
      {confirm && <OfficeConfirm mode={mode} prompt={text.trim()} staged={staged} turn={1} onOk={() => void go()} onCancel={() => setConfirm(false)} />}
    </div>
  );
}

// ─── 输入框（新建与修改轮共用） ───

function OfficeComposer(p: {
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  text: string;
  setText: (s: string) => void;
  staged: OfficeStaged[];
  setStaged: (s: OfficeStaged[]) => void;
  placeholder: string;
  busy: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onSubmit: () => void;
  onError: (e: ErrView | null) => void;
}) {
  const [picking, setPicking] = useState(false);
  const attach = async () => {
    p.onError(null);
    setPicking(true);
    try {
      const r = await api.officePickAttachments();
      if (r === undefined) {
        p.onError({ text: "附件要在桌面客户端里添加" });
        return;
      }
      if (!r) return;
      const names = new Set(p.staged.map((s) => s.name));
      const next = [...p.staged, ...r.filter((s) => !names.has(s.name))];
      if (next.length > 5) p.onError({ text: "一次至多附 5 个文件：多出的没有加上" });
      p.setStaged(next.slice(0, 5));
    } catch (e) {
      p.onError(errView(e));
    } finally {
      setPicking(false);
    }
  };
  return (
    <ComposerFrame
      className="chat-composer office-composer"
      left={
        <button type="button" className="office-attach" onClick={() => void attach()} disabled={p.busy || picking || p.disabled} title="附上本机文件（Word、Excel、PPT、PDF、文本；每个不超过 20 MB）。暂不支持图片附件：图片里的当事人信息核对不了">
          <Icon.attach />
          {picking ? "正在核对…" : "附件"}
        </button>
      }
      send={<SendButton busy={false} disabled={!p.text.trim() || p.busy || !!p.disabled} {...(p.disabledReason ? { blockedReason: p.disabledReason } : {})} onSend={p.onSubmit} />}
    >
      {p.staged.length > 0 && (
        <div className="office-staged">
          {p.staged.map((s) => (
            <span key={s.stage_id} className={`office-att${uncheckedText(s) ? " office-att-image" : ""}`} title={uncheckedText(s) ?? "本机已核对：未发现当事人与个人标识"}>
              <Icon.file />
              <span className="office-att-name">{s.name}</span>
              <span className="office-att-size">{fmtSize(s.size)}</span>
              <button type="button" className="office-att-x" aria-label={`移除 ${s.name}`} onClick={() => p.setStaged(p.staged.filter((x) => x.stage_id !== s.stage_id))}>
                <Icon.x />
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea ref={p.inputRef} placeholder={p.placeholder} value={p.text} onChange={(e) => {
          p.setText(e.target.value);
          // 改了要求，上一次的拦截提示就不再适用
          p.onError(null);
        }} onKeyDown={sendOnEnter(p.onSubmit)} disabled={p.disabled} />
    </ComposerFrame>
  );
}

/** 附件里本机核对不了的地方（嵌着的图片、没认出文字的页）；都核对过时为 null。 */
function uncheckedText(s: OfficeStaged): string | null {
  const parts = [s.unchecked.images > 0 ? `${s.unchecked.images} 张图片` : null, s.unchecked.pages > 0 ? `${s.unchecked.pages} 页没认出文字` : null].filter(Boolean);
  return parts.length > 0 ? `文字已核对；${parts.join("、")}，这些地方核对不了` : null;
}

const OFFICE_CLOSED_TEXT = {
  unknown: "还没有取到本所的设置，不能确定你能不能用。连上网络后再打开这一页。",
  not_opened: "本所还没有开通通用办公。需要的话，请本所管理员在网页控制台里开通。",
  not_listed: "本所开通了通用办公，还没有给你开。需要的话，请本所管理员把你加进可用名单。",
} as const;
/** 团队、律所没给开通：入口留着，点开说清楚。 */
function OfficeClosed({ reason }: { reason: "not_opened" | "not_listed" | "unknown" }) {
  return (
    <div className="chat chat-blank office">
      <main className="chat-main">
        <div className="chat-empty office-empty">
          <h2>通用办公</h2>
          <p className="muted office-lead">{OFFICE_CLOSED_TEXT[reason]}</p>
          <p className="muted office-lead">通用办公会把你写的要求和附件原样发给云端，不换成代号，所以由本所决定谁可以用。涉及案件的文书请在事项里做。</p>
          <button type="button" className="btn-primary" onClick={() => nav("/")}>回首页</button>
        </div>
      </main>
    </div>
  );
}

/** 个人第一次用：讲清三件事，确认一次。 */
function OfficeNotice({ onOk, onCancel }: { onOk: () => void; onCancel: () => void }) {
  return (
    <Modal title="第一次用通用办公" onClose={onCancel}>
      <ul className="ai-notice-points">
        <li><span className="ai-notice-ico" aria-hidden="true"><Icon.eye /></span><span><b>原样发出，不换成代号</b>你写的要求和附的文件会原样经中软云端发给月之暗面托管的办公智能体，姓名、证件号不会替换。</span></li>
        <li><span className="ai-notice-ico" aria-hidden="true"><Icon.shield /></span><span><b>本机只拦得住认得的</b>发出前会核对你事项里的当事人和证件号、电话等；别的委托人、同事事项里的名字，以及文件里的图片，核对不了。</span></li>
        <li><span className="ai-notice-ico" aria-hidden="true"><Icon.clock /></span><span><b>对方留多久，还没有书面答复</b>云端会话在你结束任务或闲置 2 小时后删除；月之暗面一侧的留存、在哪里处理、是否出境，我们还没有拿到书面确认。涉外或不许出境的材料，请先不要用。</span></li>
      </ul>
      <div className="modal-actions">
        <button className="btn-ghost" onClick={onCancel}>先不用</button>
        <button className="btn-primary" autoFocus onClick={onOk}>知道了，不写案件信息</button>
      </div>
    </Modal>
  );
}

// ─── 确认卡 ───

function OfficeConfirm({ mode, prompt, staged, turn, onOk, onCancel }: { mode: OfficeMode; prompt: string; staged: OfficeStaged[]; turn: number; onOk: () => void; onCancel: () => void }) {
  const info = OFFICE_MODE_INFO[mode];
  const partly = staged.some((s) => uncheckedText(s) !== null);
  return (
    <Modal title={turn > 1 ? `发出第 ${turn} 轮修改` : `发出${info.label}任务`} onClose={onCancel}>
      <div className="office-confirm">
        <dl className="office-confirm-list">
          <dt>发出的内容</dt>
          <dd>
            <div className="office-confirm-prompt">{prompt.length > 300 ? `${prompt.slice(0, 300)}…` : prompt}</div>
            {staged.length > 0 ? (
              <ul className="office-confirm-files">
                {staged.map((s) => (
                  <li key={s.stage_id}>
                    {s.name} · {fmtSize(s.size)} · {uncheckedText(s) ?? "本机已核对"}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="muted">不附文件</div>
            )}
          </dd>
          <dt>发给谁</dt>
          <dd>经 Kimi Work 安全通道，发给 Kimi 办公智能体（月之暗面托管）。不挂事项，姓名等不替换成代号。</dd>
          <dt>留在哪里</dt>
          <dd>做好的文件保存在这台电脑上；云端会话与上传的文件在你结束任务或空闲 2 小时后删除。</dd>
          <dt>用时与额度</dt>
          <dd>{info.time}，可以离开这页；按实际用量计入本月额度。</dd>
        </dl>
        {partly && <p className="office-confirm-warn">附件里有本机核对不了的地方：请打开看过，确认没有当事人姓名、证件号等信息再发出。</p>}
        <div className="modal-actions">
          <button className="btn-ghost" onClick={onCancel}>再改改</button>
          <button className="btn-primary" autoFocus onClick={onOk}>发出</button>
        </div>
      </div>
    </Modal>
  );
}

// ─── 任务页 ───

function OfficeJobView({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<OfficeJob | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [text, setText] = useState("");
  const [staged, setStaged] = useState<OfficeStaged[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ErrView | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [menu, setMenu] = useState<null | "menu" | "close" | "remove">(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  // 第 79 批（对齐 Kimi 客户端）：做好的文件在右侧查看栏打开；每做好一轮自动打开这一轮的第一份文件，律师关掉后不再自动弹出
  const [viewer, setViewer] = useState<{ turn: number; path: string } | null>(null);
  const autoFor = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .officeGet(jobId)
      .then((j) => live && (setJob(j), setLoadErr(null)))
      .catch((e) => live && setLoadErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [jobId, reload]);
  // 云端做好或失败：内核广播 office.changed；在做的时候另每 20 秒取一次本机状态（不打云端）
  useEffect(() => onKernelEvent((m) => (m?.type === "office.changed" && m.job_id === jobId ? setReload((k) => k + 1) : undefined)), [jobId]);
  const running = job?.status === "running" || job?.status === "queued";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setReload((k) => k + 1), 20_000);
    return () => clearInterval(t);
  }, [running]);
  const turns = job?.turns ?? [];
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [turns.length, job?.status]);
  const latestDone = [...turns].reverse().find((t) => t.status === "done" && t.files.some((f) => f.kind === "main"));
  const latestKey = latestDone ? `${jobId}:${latestDone.turn}` : null;
  useEffect(() => {
    if (!latestDone || autoFor.current === latestKey) return;
    autoFor.current = latestKey;
    const first = latestDone.files.find((f) => f.kind === "main");
    if (first) setViewer({ turn: latestDone.turn, path: first.path });
  }, [latestKey]);
  useEffect(() => setViewer(null), [jobId]);

  if (loadErr !== null) return <div className="chat office"><main className="chat-main"><LoadError what="这个办公任务" message={loadErr} onRetry={() => setReload((k) => k + 1)} /></main></div>;
  if (!job) return <div className="chat office"><main className="chat-main"><div className="office-loading"><KimiPulse size="md" label="正在载入" /></div></main></div>;

  const submit = async () => {
    if (!text.trim() || busy) return;
    setErr(null);
    if (!(await ensureAiNotice(api.aiNotice, api.ackAiNotice, "office"))) return;
    setConfirm(true);
  };
  const go = async () => {
    setConfirm(false);
    setBusy(true);
    try {
      const j = await api.officeMessage(jobId, { prompt: text.trim(), stage_ids: staged.map((s) => s.stage_id) });
      setJob(j);
      setText("");
      setStaged([]);
      notifyDataChanged();
    } catch (e) {
      setErr(errView(e));
    } finally {
      setBusy(false);
    }
  };
  const close = async () => {
    setMenu(null);
    try {
      setJob(await api.officeClose(jobId));
      notifyDataChanged();
    } catch (e) {
      setErr(errView(e));
    }
  };
  const remove = async () => {
    setMenu(null);
    try {
      await api.officeRemove(jobId);
      notifyDataChanged();
      nav(`/office/new/${job.mode}`);
    } catch (e) {
      setErr(errView(e));
    }
  };
  // 这一轮没有做成时仍可在同一任务里重新提要求（云端会话还在）
  const canRevise = job.status === "ready" || job.status === "failed";
  const viewTurn = viewer ? turns.find((t) => t.turn === viewer.turn) : undefined;
  const viewFile = viewTurn?.files.find((f) => f.path === viewer!.path);
  const reviseReason = running ? "这一轮还在做：做好后再提修改" : job.status === "closed" ? "任务已结束：请新建一个任务" : undefined;

  return (
    <div className={`chat office office-job${viewFile ? " has-viewer" : ""}`}>
      <main className="chat-main">
        <header className="office-head">
          <span className="office-head-mode">{job.mode_label}</span>
          <h2 className="office-head-title" title={job.title}>{job.title}</h2>
          <span className={`office-status office-status-${job.status}`}>{job.status === "queued" && job.queue_ahead != null ? "排队中" : STATUS_LABEL[job.status]}</span>
          <span className="spacer" />
          <span className="chat-menu-wrap">
            <button className="icon-btn chat-menu-btn" aria-label="更多操作" aria-expanded={menu === "menu"} title="更多操作" onClick={() => setMenu((v) => (v === "menu" ? null : "menu"))}>
              <Icon.more />
            </button>
            {menu === "menu" && (
              <span className="chat-menu" role="menu">
                {job.status !== "closed" && (
                  <button role="menuitem" disabled={running} onClick={() => setMenu("close")} title={running ? "这一轮还在做" : undefined}>
                    结束任务…
                  </button>
                )}
                <button role="menuitem" className="chat-menu-danger" disabled={running} onClick={() => setMenu("remove")}>
                  删除这个任务…
                </button>
              </span>
            )}
          </span>
        </header>
        <div className="chat-messages office-turns">
          {turns.map((t) => (
            <TurnBlock key={t.turn} job={job} turn={t} open={viewer} onOpen={(path) => setViewer({ turn: t.turn, path })} />
          ))}
          {err && <ErrBanner err={err} />}
          {job.status === "closed" && <p className="office-closed-note muted">任务已结束：云端会话已删除，不能再修改。做好的文件仍在这台电脑上。</p>}
          <div ref={endRef} />
        </div>
        {job.status !== "closed" && (
          <div className="chat-composer-wrap">
            <OfficeComposer
              text={text}
              setText={setText}
              staged={staged}
              setStaged={setStaged}
              placeholder={job.status === "failed" ? "可以换个说法重新提要求，在同一任务里再做一次" : canRevise ? "要改哪里？例如：第 3 页加一张对比表；整体换成深蓝色调" : (reviseReason ?? "")}
              busy={busy}
              disabled={!canRevise}
              {...(reviseReason ? { disabledReason: reviseReason } : {})}
              onSubmit={() => void submit()}
              onError={setErr}
            />
            <p className="composer-foot office-scope" title={OFFICE_SCOPE_NOTE}>{OFFICE_SCOPE_SHORT}</p>
          </div>
        )}
      </main>
      {viewFile && viewTurn && <OfficeViewer key={`${viewTurn.turn}:${viewFile.path}`} jobId={job.job_id} turn={viewTurn} file={viewFile} onClose={() => setViewer(null)} />}
      {confirm && <OfficeConfirm mode={job.mode} prompt={text.trim()} staged={staged} turn={job.turn + 1} onOk={() => void go()} onCancel={() => setConfirm(false)} />}
      {menu === "close" && (
        <Modal title="结束这个任务？" onClose={() => setMenu(null)}>
          <p>云端会删除这个任务的会话和上传的文件，之后不能再在这个任务里修改。做好的文件仍保存在这台电脑上。</p>
          <div className="modal-actions">
            <button className="btn-ghost" onClick={() => setMenu(null)}>取消</button>
            <button className="btn-primary" autoFocus onClick={() => void close()}>结束任务</button>
          </div>
        </Modal>
      )}
      {menu === "remove" && (
        <Modal title="删除这个任务？" onClose={() => setMenu(null)}>
          <p>这台电脑上这个任务的要求、回复和做好的文件都会删除，找不回来；云端会话一并删除。已经保存到别处的文件不受影响。</p>
          <div className="modal-actions">
            <button className="btn-ghost" onClick={() => setMenu(null)}>取消</button>
            <button className="btn-primary btn-danger" autoFocus onClick={() => void remove()}>删除</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function TurnBlock({ job, turn, open, onOpen }: { job: OfficeJob; turn: OfficeTurn; open: { turn: number; path: string } | null; onOpen: (path: string) => void }) {
  const mains = turn.files.filter((f) => f.kind === "main");
  return (
    <div className="office-turn">
      <div className="msg msg-user">
        <div className="msg-text">{turn.prompt}</div>
        {turn.attachments.length > 0 && (
          <div className="office-turn-atts">
            {turn.attachments.map((a) => (
              <span key={a.sha256 + a.name} className="office-att office-att-static">
                <Icon.file />
                <span className="office-att-name">{a.name}</span>
              </span>
            ))}
          </div>
        )}
        <div className="msg-meta" title={fmtTime(turn.created_at)}>
          {turn.turn > 1 ? `第 ${turn.turn} 轮修改 · ` : ""}
          {fmtWhen(turn.created_at)}
        </div>
      </div>
      <div className="msg msg-assistant office-answer">
        {turn.status === "running" || turn.status === "queued" ? (
          <TurnWait mode={job.mode} since={turn.created_at} queued={turn.status === "queued"} queueAhead={job.queue_ahead ?? null} />
        ) : turn.status === "failed" || turn.status === "cancelled" ? (
          <div className="banner banner-red">{turn.error?.message ?? "这一轮没有做成"}</div>
        ) : (
          <>
            {turn.reply && <Markdown text={turn.reply} />}
            {turn.problems.length > 0 && (
              <ul className="office-problems">
                {turn.problems.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            )}
            {mains.length === 0 && <p className="muted">这一轮没有产出文件。</p>}
            {mains.map((f) => (
              <FileCard key={f.path} jobId={job.job_id} turn={turn} file={f} on={open?.turn === turn.turn && open.path === f.path} onOpen={() => onOpen(f.path)} />
            ))}
            <div className="msg-meta">
              {turn.finished_at ? `完成于 ${fmtWhen(turn.finished_at)}` : ""}
              {turn.finished_at ? ` · 用时 ${fmtWait(Math.max(0, Date.parse(turn.finished_at) - Date.parse(turn.created_at)))}` : ""}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function TurnWait({ mode, since, queued, queueAhead }: { mode: OfficeMode; since: string; queued: boolean; queueAhead: number | null }) {
  const ms = useElapsed(Date.parse(since));
  // 第 78 批：排队（前面有任务在做、或本所同时在做的已满）——不是失败，前面做完自动开始
  const waiting = queued && queueAhead != null;
  return (
    <div className="chat-wait" role="status">
      <div className="chat-wait-head">
        <KimiPulse size="md" />
        <span className="chat-wait-title">{waiting ? "排队中…" : queued ? "正在发出…" : `正在做${OFFICE_MODE_INFO[mode].label}…`}</span>
        <span className="chat-wait-time">{waiting ? "已等" : "已用时"} {fmtWait(ms)}</span>
      </div>
      <div className="chat-wait-hint">
        {waiting
          ? `${queueAhead ? `前面还有 ${queueAhead} 个在排，` : ""}你已有 2 个办公任务在做或本所同时在做的已满：前面的做完后自动开始，不用重新提交；不想等可以关闭这个任务。`
          : `${OFFICE_MODE_INFO[mode].time}。可以离开这页，做好后侧栏“办公任务”会更新。`}
      </div>
    </div>
  );
}

// ─── 产出文件 ───

const extOf = (name: string) => (name.toLowerCase().split(".").pop() ?? "").replace(/[^a-z0-9]/g, "");
const stemOf = (name: string) => name.replace(/\.[^.]+$/, "");
const EXT_LABEL: Record<string, string> = { pptx: "PPT", docx: "Word", xlsx: "Excel", pdf: "PDF", png: "图片", jpg: "图片", jpeg: "图片", md: "文本", csv: "表格", html: "网页" };

const previewPagesOf = (turn: OfficeTurn, file: OfficeFile) =>
  turn.files.filter((f) => f.kind === "preview" && f.path.startsWith(`preview/${stemOf(file.path)}/`)).sort((a, b) => a.path.localeCompare(b.path, "en", { numeric: true }));
const isImageExt = (ext: string) => ext === "png" || ext === "jpg" || ext === "jpeg";
const HTML_EXT = new Set(["docx", "xlsx", "md", "csv", "html"]);

/** 对话里的文件卡（Kimi 客户端同款）：缩略图 + 文件名 + 类型与大小 + “打开”；点开在右侧查看栏看、保存。 */
function FileCard({ jobId, turn, file, on, onOpen }: { jobId: string; turn: OfficeTurn; file: OfficeFile; on: boolean; onOpen: () => void }) {
  const ext = extOf(file.path);
  const pages = useMemo(() => previewPagesOf(turn, file), [turn.files, file.path]);
  const thumb = pages[0]?.path ?? (isImageExt(ext) ? file.path : null);
  return (
    <button type="button" className={`office-card${on ? " on" : ""}`} onClick={onOpen} aria-pressed={on} title={on ? "正在右侧查看" : "在右侧打开：预览与保存到本机"}>
      <span className={`office-card-thumb${thumb ? "" : ` office-kind-${ext}`}`}>
        {thumb ? <OfficeImage jobId={jobId} turn={turn.turn} path={thumb} className="office-card-img" alt="" /> : <span className="office-card-ext">{EXT_LABEL[ext] ?? ext.toUpperCase()}</span>}
      </span>
      <span className="office-card-main">
        <span className="office-card-name">{file.path}</span>
        <span className="office-card-sub">
          {EXT_LABEL[ext] ?? ext.toUpperCase()}
          {pages.length > 0 ? ` · ${pages.length} 页` : ""} · {fmtSize(file.size)} · 预览和保存
        </span>
      </span>
      <span className="office-card-go">{on ? "查看中" : "打开"}</span>
    </button>
  );
}

/** 存到本机的默认文件名：PDF、图片、CSV 加不了看得见的标识，写在文件名上（Word、Excel、PPT 的标识在文件里）。 */
export const internalName = (path: string): string => (/\.(?:docx|xlsx|pptx|md|txt|html?)$/i.test(path) ? path : path.replace(/(\.[A-Za-z0-9]{1,8})?$/, (ext) => `（AI 辅助·内部稿）${ext}`));

/** 右侧查看栏：PPT 逐页预览、Word / Excel 版式预览、图片原图；保存到本机后可用 Office / WPS 打开。 */
function OfficeViewer({ jobId, turn, file, onClose }: { jobId: string; turn: OfficeTurn; file: OfficeFile; onClose: () => void }) {
  const ext = extOf(file.path);
  const pages = useMemo(() => previewPagesOf(turn, file), [turn.files, file.path]);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null);
  const [html, setHtml] = useState<{ html: string; office: boolean } | null>(null);
  const [htmlErr, setHtmlErr] = useState<string | null>(null);
  const wantsHtml = pages.length === 0 && HTML_EXT.has(ext);
  useEffect(() => {
    if (!wantsHtml) return;
    let live = true;
    (ext === "docx" || ext === "xlsx" ? api.officeFileHtml(jobId, turn.turn, file.path).then((r) => ({ html: r.html, office: true })) : api.officeFileData(jobId, turn.turn, file.path).then((r) => ({ html: utf8Of(r.data_base64), office: false })))
      .then((h) => live && setHtml(h))
      .catch((e) => live && setHtmlErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [wantsHtml, jobId, turn.turn, file.path]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".modal") && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  const save = async () => {
    setSaving(true);
    setNote(null);
    try {
      const r = await api.officeSave(jobId, turn.turn, file.path, internalName(file.path));
      if (r) setNote({ text: r.opened ? `已保存为“${r.name}”，并已打开` : `已保存为“${r.name}”` });
    } catch (e) {
      setNote({ text: e instanceof Error ? e.message : String(e), err: true });
    } finally {
      setSaving(false);
    }
  };
  return (
    <aside className="office-viewer" aria-label={`查看 ${file.path}`}>
      <header className="office-viewer-head">
        <span className={`office-file-kind office-kind-${ext}`}>{EXT_LABEL[ext] ?? ext.toUpperCase()}</span>
        <span className="office-viewer-name" title={file.path}>{file.path}</span>
        <span className="office-file-size">
          {turn.turn > 1 ? `第 ${turn.turn} 轮 · ` : ""}
          {fmtSize(file.size)}
        </span>
        <span className="spacer" />
        <button className="btn-primary btn-sm" disabled={saving} onClick={() => void save()}>
          <Icon.download />
          {saving ? "正在保存…" : "保存到本机…"}
        </button>
        <button className="icon-btn office-viewer-x" aria-label="关闭查看栏" title="关闭（Esc）" onClick={onClose}>
          <Icon.x />
        </button>
      </header>
      {note && (
        <p className={`office-file-note${note.err ? " office-file-err" : ""}`} role={note.err ? "alert" : "status"}>
          {note.text}
        </p>
      )}
      <div className="office-viewer-body">
        {pages.length > 0 ? (
          <PageViewer jobId={jobId} turn={turn.turn} pages={pages} />
        ) : isImageExt(ext) ? (
          <OfficeImage jobId={jobId} turn={turn.turn} path={file.path} className="office-image-full" alt={file.path} />
        ) : wantsHtml ? (
          htmlErr ? (
            <p className="office-viewer-empty office-file-err" role="alert">预览没有打开：{htmlErr}。可以先保存到本机，用 Office / WPS 打开。</p>
          ) : html ? (
            <SafePreview filename={ext === "md" || ext === "csv" ? `${file.path}.txt` : file.path} text={html.html} office={html.office} compactNote />
          ) : (
            <div className="office-viewer-empty"><KimiPulse size="md" label="正在打开预览" /></div>
          )
        ) : (
          <p className="office-viewer-empty muted">{ext === "pdf" ? "PDF 版本不在这里预览：保存到本机后用阅读器打开。" : "这种文件不在这里预览：保存到本机后打开。"}</p>
        )}
      </div>
    </aside>
  );
}

/** 逐页预览：大图 + 缩略图条（点缩略图或左右键翻页）。 */
function PageViewer({ jobId, turn, pages }: { jobId: string; turn: number; pages: OfficeFile[] }) {
  const [i, setI] = useState(0);
  const cur = pages[Math.min(i, pages.length - 1)]!;
  return (
    <div className="office-pages">
      <div
        className="office-page-main"
        tabIndex={0}
        aria-label={`第 ${i + 1} 页，共 ${pages.length} 页（左右键翻页）`}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") setI((x) => Math.min(pages.length - 1, x + 1));
          if (e.key === "ArrowLeft") setI((x) => Math.max(0, x - 1));
        }}
      >
        <OfficeImage jobId={jobId} turn={turn} path={cur.path} className="office-page-img" alt={`第 ${i + 1} 页`} />
        <span className="office-page-no">
          {i + 1} / {pages.length}
        </span>
      </div>
      <div className="office-thumbs" role="list">
        {pages.map((p, n) => (
          <button key={p.path} role="listitem" className={`office-thumb${n === i ? " on" : ""}`} onClick={() => setI(n)} aria-label={`第 ${n + 1} 页`}>
            <OfficeImage jobId={jobId} turn={turn} path={p.path} className="office-thumb-img" alt="" />
          </button>
        ))}
      </div>
    </div>
  );
}

/** 本机产出图片（data: 地址；同一张图只向内核取一次，缓存最近 200 张）。 */
const IMG_CACHE = new Map<string, string>();
function OfficeImage({ jobId, turn, path, className, alt }: { jobId: string; turn: number; path: string; className: string; alt: string }) {
  const key = `${jobId}:${turn}:${path}`;
  const [src, setSrc] = useState<string | null>(() => IMG_CACHE.get(key) ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (IMG_CACHE.has(key)) {
      setSrc(IMG_CACHE.get(key)!);
      return;
    }
    let live = true;
    setSrc(null);
    api
      .officeFileData(jobId, turn, path)
      .then((r) => {
        const mime = /\.jpe?g$/i.test(path) ? "image/jpeg" : "image/png";
        const url = `data:${mime};base64,${r.data_base64}`;
        IMG_CACHE.set(key, url);
        if (IMG_CACHE.size > 200) IMG_CACHE.delete(IMG_CACHE.keys().next().value!);
        if (live) setSrc(url);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [key]);
  if (failed) return <span className={`${className} office-img-missing`}>图片没取到</span>;
  if (!src) return <span className={`${className} kwl-skel-line office-img-loading`} />;
  return <img className={className} src={src} alt={alt} draggable={false} />;
}

// ─── 小工具 ───

interface ErrView {
  text: string;
  matters?: { matter_id: string; title: string }[];
}
function errView(e: unknown): ErrView {
  if (e instanceof KernelError) {
    const d = e.detail as { matters?: { matter_id: string; title: string }[] } | undefined;
    return { text: e.message, ...(d?.matters?.length ? { matters: d.matters } : {}) };
  }
  return { text: e instanceof Error ? e.message : String(e) };
}
function ErrBanner({ err }: { err: ErrView }) {
  return (
    <div className="banner banner-red" role="alert">
      {err.text}
      {err.matters && err.matters.length > 0 && (
        <div className="banner-actions">
          {err.matters.map((m) => (
            <button key={m.matter_id} className="btn-link" onClick={() => nav(`/matter/${m.matter_id}`)}>
              到事项「{m.title}」中处理
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
function utf8Of(b64: string): string {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(u);
}

/**
 * 场景开始面板（UIUX P0-2 ScenarioStartSheet；历史 Demo 融合方案 §4.3 四步表单 → 两段式；第 55 批改为三段）：
 *  1. “案情与材料”：拖放或选择文件（任何任务都有上传入口）、勾选材料；可以直接写案情的卡多一栏案情——没有材料时必须写，
 *     写下的内容存成本事项的一份材料，助手按“律师陈述、待确认”对待；
 *  2. “这次要定的事”：本方法开工前就该定的（逐项请求、期限起算日、立场与取舍），不常用的收进“更多选项”；最后是补充要求；
 *  3. “你得到什么”：交付件 + 预计用量与内容去向。
 * 原来第一段只有材料勾选 + ≤ 3 个字段：起草起诉状只收“拟受理法院”，没有材料的事项连“添加文件”都不显示，
 * 助手要把空事项读一遍再回头问（第 55 批真实基线：2 分 10 秒后拿合同违约的条文去套著作权侵权案）。
 * “这个方法会怎么做”默认折叠。主按钮写动词（开始审查 / 开始整理…），按下即发起；依据未齐等需要处理的情况转到发起确认。
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, MATERIAL_ACCEPT, pickMaterialFolder, pickMaterials, type CardPrefillValue, type Matter, type MaterialFile, type RuleSet, type RunPolicyView } from "../api.ts";
import { ModelPicker, useModelCatalog } from "./ModelPicker.tsx";
import { modelChoices } from "../lib/model-choices.ts";
import { matterFactHints, RULES_SKILLS, type HintField } from "../lib/matter-hints.ts";
import { eventDateProblem, STAGE_LABELS, stagesFor } from "../lib/matter-stage.ts";
import { notifyDataChanged } from "../lib/events.ts";
import { nav } from "../App.tsx";
import type { ScenarioCard } from "../lib/scenarios.ts";
import type { ScenarioField } from "../lib/scenarios.ts";
import { briefFilename, briefGoalLine, buildGoal, canStartPartial, caseGap, materialScopeText, preselectDocs, relatedUnpicked, docArgsFor, fieldRedirect, getsPlain, guessContractType, LINE_LABELS, lineMismatchText, missingMaterialsText, primaryOutputOf, deliverableSubtitle, materialsShort, sideOptionFor, skillArgsOf, stanceChipText, splitIssues, startPanelBrief, startPanelInitial, wordDocGap } from "../lib/scenarios.ts";
import { localDay } from "../lib/recovery-reminder.ts";
import { cardForm, compareSlots, consentFirst, extraPlaceholder, helpOnlyRestatesDefault, isCalcCard, materialsHint, provisionalSendLine, sectionOrder, sectionTitle, selectDefaultPlaceholder, sendLine, stanceMismatchText } from "../lib/card-layout.ts";
import { agentLabelFor, agentsLine, PARTIES_PREFIX, partiesDigest, withPartiesDoc } from "../lib/parties.ts";
import { PartiesDialog, usePartiesInfo } from "./PartiesInfo.tsx";
import { Icon } from "./Icons.tsx";
import { FileTypeIcon } from "./ArtifactRow.tsx";
import { Modal } from "./Modal.tsx";
import { useDismiss } from "./useDismiss.ts";
import { scenarioChoice } from "./ModeSelector.tsx";
import { launchRun, prepareStart, RunSheet, type PendingStart } from "./RunSheet.tsx";
import { startExtras } from "../lib/pending-options.ts";
import type { LengthTarget, ViewingRef } from "../api-matter-ask.ts";
import { LengthPick } from "./LengthPick.tsx";
import { StartHintBanner } from "./StartHint.tsx";
import { BusyLabel, ListSkeleton } from "./Loading.tsx";
import { startHintOf, type StartHint } from "../lib/start-block.ts";
import { SendSummary } from "./SendSummary.tsx";
import { SendPoints } from "./SendPoints.tsx";
import { DateField } from "./DateField.tsx";
import { stanceLabel } from "../lib/labels.ts";
import { RolePills, Select, type MaterialRole } from "./Select.tsx";
import { scenarioIcon } from "./ScenarioIcon.tsx";
import { BasisDialog } from "./BasisDialog.tsx";
import { ensureAiNotice } from "../lib/ai-notice.ts";
import { QuickLine } from "./QuickLine.tsx";
import { quickAsks, quickLead, servedDefault, sideMustPick, type Expect } from "../lib/quick-start.ts";
import { invokeExpect } from "../api-home.ts";
import { NO_CHOICE, type LearnedChoice } from "../lib/learned-page.ts";
import { BATCH_CARD } from "../lib/batch-page.ts";
import { matterTabPath } from "../lib/matter-tab.ts";
import { NeedsLine } from "./NeedsLine.tsx";
import { LearnedForRun } from "./LearnedForRun.tsx";
import { PaceLine } from "./PaceLine.tsx";
import { casework } from "../api-casework.ts";
import { methodFacts, type MethodFacts } from "../lib/method-facts.ts";
import "../styles-start.css";

interface Props {
  card: ScenarioCard;
  /** 面板里选中的事项；null = 还没有合适的事项（默认“新建事项”，Z3 评审 #1）。 */
  matter: Matter | null;
  /** 可切换的事项（与输入框的事项菜单同一份）。 */
  matters: Matter[];
  onMatterChange: (id: string) => void;
  onNewMatter: () => void;
  /** documents 属于哪个事项（切换事项后，新事项的材料到达前不重置勾选）。 */
  documentsFor: string | null;
  documents: { document_version_id: string; filename: string; role?: MaterialRole | null; supersedes?: string | null; quarantined_at?: string | null; created_at?: string }[];
  /** 材料变了（面板里填了当事人信息，D-224）：请上层重读本事项材料。 */
  onDocsChanged?: () => void;
  policy: RunPolicyView | null;
  /** 从输入框带来的任务描述（作为补充要求）。 */
  initialExtra?: string;
  onImport: (files: FileList | MaterialFile[]) => Promise<void> | void;
  onClose: () => void;
  /** V55 一句话入口：先只显示一行确认；点“全部选项”再展开成整个面板。 */
  quick?: { /** 换个方法 */ onSwitch: () => void; /** 不用方法，按描述交给助手 */ onPlain: () => void };
  /** 第 78 批：在面板里记录了客户授权（预填前）——上层换成新的事项对象。 */
  onMatterUpdated?: (m: Matter) => void;
  /** V55 R-29：按自己的或知识库里的方法发起；from 写明是谁的、以哪个内置方法为底。 */
  method?: { id: string; from: string };
  /** V55 恢复第 3 项：从事项里说的——带上正在看的那一项，发起后留在这一页。 */
  viewing?: ViewingRef | null;
  onStarted?: (runId: string) => void;
}


export function ScenarioStart({ card, matter, matters, onMatterChange, onNewMatter, documentsFor, documents: allDocs, policy, initialExtra, onImport, onClose, onDocsChanged, onMatterUpdated, quick, method, viewing, onStarted }: Props) {
  // 目标篇幅（V55 恢复第 9 项）：写进任务，做完由内核按实际字数核对
  const [length, setLength] = useState<LengthTarget | null>(null);
  const [line, setLine] = useState(!!quick);
  const [fast, setFast] = useState(false);
  const [learned, setLearned] = useState<LearnedChoice>(NO_CHOICE);
  const [expect, setExpect] = useState<Expect | null>(null);
  useEffect(() => {
    if (card.scenario !== "a1.agent_task") return;
    let live = true;
    void invokeExpect(card.skill ?? null, fast).then((e) => live && setExpect(e)).catch(() => live && setExpect(null));
    return () => {
      live = false;
    };
  }, [card, fast]);
  // 只用属于当前所选事项的材料（切换事项后旧事项的材料不显示、不勾选）
  const docsReady = !!matter && documentsFor === matter.matter_id;
  // 当事人信息的旧版本不列出（D-224：事项里只有一份当前有效；案卷文件夹里同一位置的旧版本照旧列出，回稿对比要用）
  const documents = useMemo(() => {
    if (!docsReady) return [];
    const old = new Set(allDocs.map((d) => d.supersedes).filter((x): x is string => !!x));
    return allDocs.filter((d) => !(old.has(d.document_version_id) && d.filename.startsWith(PARTIES_PREFIX)));
  }, [docsReady, allDocs]);
  const [matterMenu, setMatterMenu] = useState(false);
  // 第 75 批（评审 §4 第 5 条顺带）：事项菜单原来没有 Esc / 点外面收起——按 Esc 直接关掉整个开始面板
  const matterMenuRef = useDismiss<HTMLSpanElement>(matterMenu, () => setMatterMenu(false));
  // 律师在输入框写的是问题时预填进“问题”栏（第 35 批）
  const [values, setValues] = useState<Record<string, string | string[]>>(() => startPanelInitial(card, initialExtra).values);
  const [extra, setExtra] = useState(() => startPanelInitial(card, initialExtra).extra);
  const [extraOpen, setExtraOpen] = useState(false);
  // 案情（第 55 批）：律师在输入框里写的长段话预填进来；开始时存成本事项的一份材料
  const [brief, setBrief] = useState(() => startPanelBrief(card, initialExtra));
  // 第 66 批：有材料时案情栏收成一行，点开再写；材料多于 4 份时清单先收起
  const [briefOpen, setBriefOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const day = useMemo(() => localDay(), []);
  /** 已经存过的案情（同一段文字不重复存：点了“下一步：确认”又返回时）。 */
  const savedBrief = useRef<{ matter: string; text: string; id: string } | null>(null);
  // 当事人信息（D-224）：要写身份首部的卡显示本事项已填 / 未填；发起时自动计入可读材料
  const parties = usePartiesInfo(card.needsParties && docsReady ? documents : null);
  const [partiesOpen, setPartiesOpen] = useState(false);
  const partyRows = parties.parties ? partiesDigest(parties.parties) : [];
  const partiesAgentLabel = agentLabelFor(card.id);
  const partiesEditable = !!matter && (matter.lifecycle ?? "active") === "active" && !matter.is_sample;
  const [dragOver, setDragOver] = useState(false);
  const [adding, setAdding] = useState(false);
  const [docIds, setDocIds] = useState<string[]>(() => preselectDocs(card, documents));
  /** 本面板里刚改过的用途（未刷新事项材料前先按这里显示；保存失败即撤回）。 */
  const [roles, setRoles] = useState<Record<string, MaterialRole | null>>({});
  const [estimate, setEstimate] = useState<PendingStart | null>(null);
  /** 这份估价是按哪一组输入算的（事项、任务说明与材料、方法参数）。 */
  const estimateFor = useRef<readonly unknown[] | null>(null);
  const [estErr, setEstErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [errHint, setErrHint] = useState<StartHint | null>(null);
  const [confirm, setConfirm] = useState<PendingStart | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const known = useRef(new Set(documents.map((d) => d.document_version_id)));
  const knownFor = useRef<string | null>(docsReady ? documentsFor : null);

  // 新导入的材料自动勾选；换了事项则按新事项的材料重新预选（Z3 评审 #1：切换事项后刷新材料列表）
  useEffect(() => {
    if (!docsReady) return;
    if (knownFor.current !== documentsFor) {
      knownFor.current = documentsFor;
      known.current = new Set(documents.map((d) => d.document_version_id));
      setDocIds(preselectDocs(card, documents));
      return;
    }
    const fresh = documents.filter((d) => !known.current.has(d.document_version_id)).map((d) => d.document_version_id);
    for (const d of documents) known.current.add(d.document_version_id);
    if (fresh.length > 0) setDocIds((ids) => [...ids, ...fresh.filter((x) => !ids.includes(x))]);
  }, [documents, docsReady, documentsFor, card]);

  // 材料不齐也可先开始（UIUX 增量评审 S-4 / 历史 Demo D-5）：只限卡片声明允许的 Agent 场景（Z3 评审 #4：审合同没有合同不能先开始）；确定性流程仍须选够材料
  const [partial, setPartial] = useState(false);
  const goal = useMemo(() => {
    if (card.scenario !== "a1.agent_task") return extra.trim();
    const g = [buildGoal(card, values, extra), briefGoalLine(card, brief, day)].filter(Boolean).join("\n");
    // 只在材料确实还不齐时追加（复核 S6B-04：补齐材料后不能再让模型按“不齐”处理）
    return partial && card.minMaterials > docIds.length && g ? `${g}\n（材料还不齐：先按已有材料做，缺少的材料列为“待补充”，无法核实的内容标注“待补充”，不要推测。）` : g;
  }, [card, values, extra, partial, docIds.length, brief, day]);
  const missing = card.fields.filter((f) => f.required && !(Array.isArray(values[f.key]) ? (values[f.key] as string[]).length : String(values[f.key] ?? "").trim()));
  const needDocs = Math.max(0, card.minMaterials - docIds.length);
  const canPartial = canStartPartial(card) && needDocs > 0;
  // 示例事项不能存审查要点（复核 Q5-03）：从范本整理的任务在示例上不开始，免得跑完才在最后一步失败
  const sampleBlocked = !!matter?.is_sample && card.skill === "review-rules-draft";
  // 勾了一部分、同事项里还有这类任务通常要看的没勾（N-8）：提醒一句，勾不勾由律师定
  const related = relatedUnpicked(card, documents, docIds);
  // 修改文书只认 Word 原件（V16 A4）：没有勾上 .docx 时不能开始，并写明原因
  const wordGap = docsReady ? wordDocGap(card, documents, docIds) : null;
  // 本事项已有的事实（第 55 批：原来只为“争点与证据分析”查确认数；现在 AI 任务都查——开工前就告诉律师助手手里有什么，
  // 也据此判断“没有材料、没有事实、也没写案情”这种只能靠猜的情形）。读不到不拦。
  const [factCounts, setFactCounts] = useState<{ confirmed: number; proposed: number } | null>(null);
  useEffect(() => {
    setFactCounts(null);
    if (card.scenario !== "a1.agent_task" || !matter) return;
    let live = true;
    void api
      .facts(matter.matter_id)
      .then((r) => live && setFactCounts({ confirmed: r.facts.filter((f) => f.status === "confirmed").length, proposed: r.facts.filter((f) => f.status === "proposed").length }))
      .catch(() => live && setFactCounts(null));
    return () => {
      live = false;
    };
  }, [card.scenario, matter?.matter_id]);
  // “争点与证据分析”只用确认过的事实（复核 R15B-01）：事项里还没有确认过的，开始前就说清楚
  const confirmedFacts = card.skill === "issue-evidence-matrix" && factCounts ? factCounts.confirmed : null;
  // 没有材料、没有事实、也没写案情：不开始（助手只能凭事项名称猜案由）
  const noCase = docsReady && caseGap(card, { matterDocs: documents.length, facts: factCounts ? factCounts.confirmed + factCounts.proposed : null, brief });
  const ready = !!matter && !sampleBlocked && docsReady && !wordGap && !noCase && missing.length === 0 && (needDocs === 0 || (canPartial && partial)) && (card.scenario !== "a1.agent_task" || goal.length > 0);
  // 整理案卷（确定性流程）的“已知争点”直接交给争点矩阵框架（B-5）
  const issues = useMemo(() => (card.scenario === "s2.case_file" ? splitIssues(String(values.issues ?? "")) : []), [card.scenario, values]);
  // V18 第 43 批：场景卡缺省直接开始（步骤与字段已在本面板给律师看过）；想先看计划的勾一下，仍走计划确认
  const [planFirst, setPlanFirst] = useState(false);
  const value = useMemo(() => ({ goal, scenario: card.scenario, documentIds: docIds, choice: { ...scenarioChoice(policy), planFirst }, ...(issues.length > 0 ? { issues } : {}) }), [goal, card.scenario, docIds, policy, issues, planFirst]);
  // 本事项审查要点（v9.4 第 22 批，C1 #21）：审合同、回稿重审、起草合同缺省按在用的那一版；律师可本次不用
  const [rules, setRules] = useState<RuleSet | null>(null);
  const [useRules, setUseRules] = useState(true);
  useEffect(() => {
    setRules(null);
    // 换了事项回到缺省“按要点审”（复核 Q4 建议 2）
    setUseRules(true);
    if (!matter || !card.skill || !RULES_SKILLS.includes(card.skill)) return;
    let live = true;
    void api
      .reviewRules(matter.matter_id)
      .then((r) => live && setRules(r.active))
      .catch(() => live && setRules(null));
    return () => {
      live = false;
    };
  }, [matter?.matter_id, card.skill]);
  // 我的写作偏好（C1 #29）：设了的话 AI 任务都按它写，这里说一句
  const [hasPrefs, setHasPrefs] = useState(false);
  useEffect(() => {
    if (card.scenario !== "a1.agent_task") return;
    void api
      .writingPrefs()
      .then((p) => setHasPrefs(!!(p.signature || p.citation || p.notes)))
      .catch(() => setHasPrefs(false));
  }, [card.scenario]);
  // 补全提示（C1 #24）：这个方法用得到、事项还没填的事件时点 / 地域 / 阶段；不拦着开始
  const [filled, setFilled] = useState<Partial<Record<HintField, string>>>({});
  const hints = matterFactHints(card.skill, matter ? { ...matter, ...filled } : null);
  // 勾选材料的文件名按勾选顺序（回稿重审的上一稿 / 回稿、文稿体检的那一份，第 31 批）；用字符串作依赖，材料未载入时的空数组每次都是新对象
  const pickedNames = docIds.map((id) => documents.find((d) => d.document_version_id === id)?.filename ?? "").filter(Boolean).join("\n");
  // 第 66 批（V40 P0-4）：任务模型（云端模型目录；与首页同一份选择，记在本机）
  const [models, setModels, retryModels] = useModelCatalog("task", card.scenario === "a1.agent_task");
  const model = card.scenario === "a1.agent_task" ? (models?.selected ?? null) : null;
  // 从头写的我的方法没有业务线：不按诉讼或非诉提示
  const free = !!method && card.id.startsWith("my-");
  const opts = useMemo(() => ({ ...(model ? { model } : {}), ...(card.skill ? { skill: card.skill } : {}), label: card.title, ...(card.skill ? { skillArgs: { ...skillArgsOf(card, values), ...docArgsFor(card, pickedNames ? pickedNames.split("\n") : []) } } : {}), ...(rules && !useRules ? { reviewRules: false } : {}), ...primaryOpt(primaryOutputOf(card, values)), ...(fast ? { fast: true } : {}), ...(card.scenario === "a1.agent_task" ? { learned } : {}), ...(method ? { methodId: method.id } : {}), ...(card.scenario === "a1.agent_task" ? startExtras({ viewing: viewing ?? null, length, ...(onStarted ? { stay: onStarted } : {}) }) : {}) }), [card, values, rules, useRules, pickedNames, model, fast, learned, method?.id, viewing?.kind, viewing?.id, length, onStarted]);

  // 疑似姓名核对之后重新估价
  const [reestimateTick, setReestimateTick] = useState(0);
  // 预计花费与内容去向：材料或说明变化后重新估价（去抖）
  useEffect(() => {
    if (!ready || !matter) {
      setEstimate(null);
      return;
    }
    const t = setTimeout(() => {
      prepareStart(matter, value, opts)
        .then((p) => {
          estimateFor.current = [matter, value, opts];
          setEstimate(p);
          setEstErr("");
        })
        .catch((e) => {
          setEstimate(null);
          setEstErr((e as Error).message);
        });
    }, 400);
    return () => clearTimeout(t);
  }, [ready, matter, value, opts, reestimateTick]);

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setErr("");
    setErrHint(null);
    try {
      if (!matter) return;
      // 估价是去抖后才算的：刚改完选项就点开始，手里的估价还是改之前那组输入（第 29 批真实走查：刚选的“我方地位”没进任务说明）——不是按当前输入算的就重算
      const f = estimateFor.current;
      // 案情存成本事项的一份材料（第 55 批）：同一段文字只存一次。勾了别的材料时把它一并勾上；一份都没勾 = 助手可读全部材料，它已在其中，不必单独勾
      // （单独勾上反而把范围缩成只有这一份）。
      let v = value;
      const text = card.brief ? brief.trim() : "";
      if (text) {
        let id = savedBrief.current && savedBrief.current.matter === matter.matter_id && savedBrief.current.text === text ? savedBrief.current.id : null;
        if (!id) {
          const r = await api.importMaterialText(matter.matter_id, briefFilename(day), text);
          id = r.document_version_id;
          // 材料列表刷新后不把它自动勾上（“新导入的自动勾选”只针对律师自己添加的文件）
          known.current.add(id);
          savedBrief.current = { matter: matter.matter_id, text, id };
          void api.setMaterialRole(id, "ours").catch(() => {});
        }
        if (docIds.length > 0 && !docIds.includes(id)) v = { ...value, documentIds: [...docIds, id] };
      }
      // 当事人信息（D-224）：与案情说明同一口径——勾了别的材料时一并勾上；一份都没勾时它已在全部材料里
      const withParties = withPartiesDoc(v.documentIds, parties.doc?.document_version_id ?? null, !!card.needsParties);
      if (withParties.length !== v.documentIds.length) v = { ...v, documentIds: withParties };
      const fresh = v === value && estimate && f && f[0] === matter && f[1] === value && f[2] === opts ? estimate : null;
      const p = fresh ?? (await prepareStart(matter, v, opts));
      // 依据未齐、去向有提醒：转到发起确认（在那里原地记录客户同意）
      if (p.estimate.data_where?.start_blocked || p.estimate.data_where?.warning) {
        setConfirm(p);
        return;
      }
      await launchRun(p);
      onClose();
    } catch (e) {
      // 第 46 批：发起时按登录、额度拦下的，显示成可操作的提示
      const h = startHintOf(e);
      setErrHint(h);
      setErr(h ? "" : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const [served, setServed] = useState<string | null>(null);
  // V55 06 §4.1：已登记过送达的，收到日期直接带出来（可改）；没登记的照旧请律师填
  useEffect(() => {
    if (!matter || !card.fields.some((f) => f.kind === "date" && (f.key === "received_on" || f.key === "served_on"))) return;
    let live = true;
    void casework
      .board(matter.matter_id)
      .then((b) => {
        const d = servedDefault(card.skill, card.fields, b.services);
        if (!live || !d) return;
        setValues((cur) => (cur[d.key] ? cur : { ...cur, [d.key]: d.value }));
        setServed(d.key);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [matter?.matter_id, card]);

  const setField = (k: string, v: string | string[]) => {
    setGuessed(null);
    setValues((cur) => ({ ...cur, [k]: v }));
  };
  // 合同类型按文件名预选（第 26 批）：律师没选过时，按所选合同的文件名与事项名猜；猜到了在下拉框下写“按文件名预选，可改”
  const [guessed, setGuessed] = useState<string | null>(null);
  const typeField = card.fields.find((f) => f.key === "type" && f.kind === "select" && f.options?.includes("其他（通用辅助）"));
  useEffect(() => {
    if (!typeField || !docsReady || values[typeField.key]) return;
    const names = documents.filter((d) => docIds.includes(d.document_version_id)).map((d) => d.filename);
    const g = guessContractType(names, matter?.title ?? "", extra);
    if (g && typeField.options!.includes(g)) {
      setValues((cur) => (cur[typeField.key] ? cur : { ...cur, [typeField.key]: g }));
      setGuessed(g);
    }
  }, [typeField, docsReady, documents, docIds, matter?.title, values, extra]);
  // 面板里换了事项：上一个事项按文件名猜的合同类型作废，按新事项的材料重猜（V10 走查：换到增资事项后仍是“技术开发”）；律师亲手选的不动
  const guessedFor = useRef<string | null>(matter?.matter_id ?? null);
  useEffect(() => {
    const id = matter?.matter_id ?? null;
    if (guessedFor.current === id) return;
    guessedFor.current = id;
    if (typeField && guessed && values[typeField.key] === guessed) {
      setValues((cur) => {
        const { [typeField.key]: _drop, ...rest } = cur;
        return rest;
      });
      setGuessed(null);
    }
  }, [matter?.matter_id, typeField, guessed, values]);
  // “我方地位”按事项立场预选（第 31 批）：律师没选过、事项立场对得上某个选项时才填。
  // 第 70 批（V44，全库统一）：十张卡都叫“我方地位”、都必填（预选后一般不用再点）；不再在下拉框下写“按事项立场预选，可改”——
  // 面板顶部的事项一行已写着“我方 原告”，同一信息不说两遍（独立评审第 69 批 R1-6）
  const sideField = card.fields.find((f) => f.key === "side" && f.kind === "select");
  // V55 06 §4.1：多方当事人或有反诉的，“我方是哪一方”由律师自己点
  const mustPickSide = sideMustPick(partyRows.length, matter?.stance);
  useEffect(() => {
    if (!sideField || values[sideField.key] || mustPickSide) return;
    // 第 71 批 D7：劳动争议卡按事项委托人推断用人单位 / 劳动者（事项立场是“原告”这类程序地位时）
    const g = sideOptionFor(sideField.options, matter?.stance, matter?.client_name);
    if (g) setValues((cur) => (cur[sideField.key] ? cur : { ...cur, [sideField.key]: g }));
  }, [sideField, matter?.stance, matter?.client_name, values, mustPickSide]);
  const order = (id: string) => docIds.indexOf(id) + 1;
  // 面板里添加文件：显示“正在添加…”，完成后由“新导入的自动勾选”勾上
  const addFiles = async (files: FileList | MaterialFile[]) => {
    setAdding(true);
    try {
      await onImport(files);
    } finally {
      setAdding(false);
    }
  };
  // 字段分两组（第 55 批）：每次都要定的直接显示；不常用的收进“更多选项”，填过的自动展开
  const mainFields = card.fields.filter((f) => !f.more);
  const moreFields = card.fields.filter((f) => f.more);
  const fieldFilled = (f: ScenarioField) => (Array.isArray(values[f.key]) ? (values[f.key] as string[]).some((x) => x.trim()) : String(values[f.key] ?? "").trim().length > 0);
  const [moreOpen, setMoreOpen] = useState<boolean | null>(null);
  const moreShown = moreOpen ?? moreFields.some(fieldFilled);
  const listRows = (k: string): string[] => {
    const v = values[k];
    return Array.isArray(v) && v.length > 0 ? v : [""];
  };
  // 第 78 批：AI 读材料预填——只填空栏，每栏标出处；律师改过的栏标记自动消失；立场栏不预填（内核同样拦）
  const [pf, setPf] = useState<{ by: Record<string, CardPrefillValue>; matterId: string } | null>(null);
  const [pfBusy, setPfBusy] = useState(false);
  const [pfMsg, setPfMsg] = useState<{ text: string; tone: "ok" | "warn"; authz?: boolean } | null>(null);
  // 预填要发给 AI：本案还没记录客户授权时，先在这里记录（与开始前确认同一张记录卡），记好接着预填
  const [pfAuthz, setPfAuthz] = useState(false);
  const authzMissing = !!matter && !!matter.basis_state && matter.basis_state !== "valid";
  // 去哪个法院、按什么管辖是律师拿主意（12-09 真实预填把合同里的“乙方住所地人民法院”“协议管辖”填进了专属管辖的案子）：与内核同一口径，不发、不填
  const prefillable = card.fields.filter((f) => f.key !== "side" && !/我方地位|立场/.test(f.label) && !/拟受理法院|受诉法院|管辖法院|管辖依据|拟申请的仲裁机构|向哪个法院/.test(f.label));
  const filledNow = (k: string) => (Array.isArray(values[k]) ? (values[k] as string[]).some((x) => x.trim()) : String(values[k] ?? "").trim().length > 0);
  const runPrefill = async (matterId = matter?.matter_id, skipAuthzCheck = false) => {
    if (!matterId || pfBusy) return;
    if (authzMissing && !skipAuthzCheck) {
      setPfAuthz(true);
      return;
    }
    setPfMsg(null);
    // 预填会把材料发给 AI：这台电脑第一次用 AI 的数据去向说明先于预填（原先只在“开始”时出现，12-09 走查）；看说明时按钮不显示“正在读材料”
    if (!(await ensureAiNotice(api.aiNotice, api.ackAiNotice))) {
      setPfMsg({ text: "没有预填：你选择了先不用 AI。", tone: "warn" });
      return;
    }
    setPfBusy(true);
    try {
      const r = await api.prefillCard(
        matterId,
        card.title,
        prefillable.map((f) => ({ key: f.key, label: f.label, kind: f.kind, ...(f.options ? { options: f.options } : {}), ...(f.help ? { help: f.help } : {}) })),
        docIds,
      );
      const by: Record<string, CardPrefillValue> = {};
      let kept = 0;
      for (const v of r.values) {
        if (filledNow(v.key)) kept++;
        else by[v.key] = v;
      }
      const n = Object.keys(by).length;
      if (n > 0) setValues((cur) => ({ ...cur, ...Object.fromEntries(Object.values(by).filter((v) => !(Array.isArray(cur[v.key]) ? (cur[v.key] as string[]).some((x) => x.trim()) : String(cur[v.key] ?? "").trim())).map((v) => [v.key, v.value])) }));
      if (Object.values(by).some((v) => moreFields.some((f) => f.key === v.key))) setMoreOpen(true);
      setPf({ by: { ...(pf?.matterId === matterId ? pf.by : {}), ...by }, matterId });
      const unsure = Object.values(by).filter((v) => !v.verified || v.confidence === "low").length;
      const parts = [
        n > 0 ? `已从 ${r.docs.length} 份材料预填 ${n} 栏` : `${r.docs.length} 份材料里没有找到能填的事实（请求、法院、管辖、期限之类要你拿主意的栏，AI 不替你填）`,
        unsure > 0 ? `其中 ${unsure} 栏标了“请核对”` : "",
        kept > 0 ? `你已填的 ${kept} 栏没改` : "",
        r.clipped ? "材料较长，只读了前面部分" : "",
      ].filter(Boolean);
      setPfMsg({
        text: `${parts.join("，")}。${card.fields.some((f) => f.key === "side") ? "我方地位请你自己选。" : ""}${r.tokenized > 0 ? `发送前已把 ${r.tokenized} 处当事人信息换成代号，回来后在这台电脑上还原。` : ""}`,
        tone: n > 0 && unsure === 0 ? "ok" : "warn",
      });
    } catch (e) {
      const text = (e as Error).message;
      setPfMsg({ text, tone: "warn", authz: /四项依据/.test(text) });
    } finally {
      setPfBusy(false);
    }
  };
  const pfChip = (f: ScenarioField) => {
    const v = pf && matter && pf.matterId === matter.matter_id ? pf.by[f.key] : undefined;
    if (!v || JSON.stringify(values[f.key]) !== JSON.stringify(v.value)) return null;
    const warn = !v.verified || v.confidence === "low";
    return (
      <details className={`ss-pf${warn ? " ss-pf-warn" : ""}`}>
        <summary>
          {warn ? "AI 预填 · 请核对" : "AI 预填"}
          {v.source ? ` · 出自《${v.source.filename}》` : ""}
        </summary>
        {v.source?.quote && <blockquote className="ss-pf-quote">{v.source.quote}</blockquote>}
        {v.note && <span className="ss-pf-note">{v.note}</span>}
      </details>
    );
  };

  const renderField = (f: ScenarioField) => (
    <div key={f.key} data-field={f.key} data-kind={f.kind === "select" && f.chips ? "chips" : f.kind} className={`ss-field${f.kind === "long" || f.kind === "list" ? " ss-field-long" : ""}`}>
      <span className="ss-label">
        {f.label}
        {f.required ? <span className="ss-req" aria-label="必填">*</span> : null}
      </span>
      <span className="ss-control">
        {f.kind === "select" && f.chips ? (
          // 第 69 批（V43）：短单选摆成一排单选按钮（再点一次取消）
          <span className="ss-multi ss-chips-single" role="radiogroup" aria-label={f.label}>
            {f.options!.map((o) => {
              const on = values[f.key] === o;
              return (
                <button key={o} type="button" role="radio" aria-checked={on} className={`chip${on ? " active" : ""}`} onClick={() => setField(f.key, on ? "" : o)}>
                  {o}
                </button>
              );
            })}
          </span>
        ) : f.kind === "select" ? (
          <span className="ss-select">
            <Select aria-label={f.label} value={String(values[f.key] ?? "")} onChange={(v) => setField(f.key, v)} options={f.options!.map((o) => ({ value: o, label: o }))} placeholder={selectDefaultPlaceholder(f.help) ?? (f.required ? "请选择" : "请选择（可不选）")} />
            {guessed && f === typeField && values[f.key] === guessed && <span className="ss-guess muted">按文件名预选，可改</span>}
          </span>
        ) : f.kind === "multi" ? (
          <span className="ss-multi">
            {f.options!.map((o) => {
              const cur = (values[f.key] as string[] | undefined) ?? [];
              const on = cur.includes(o);
              return (
                <button key={o} type="button" className={`chip${on ? " active" : ""}`} aria-pressed={on} onClick={() => setField(f.key, on ? cur.filter((x) => x !== o) : [...cur, o])}>
                  {o}
                </button>
              );
            })}
          </span>
        ) : f.kind === "list" ? (
          // 逐项填写（诉讼请求、仲裁请求）：一项一行、自动编号；回车加一项；粘贴多行自动拆开
          <span className="ss-list">
            {listRows(f.key).map((row, i, rows) => (
              <span key={i} className="ss-list-row">
                <span className="ss-list-n" aria-hidden="true">{i + 1}</span>
                <input
                  aria-label={`${f.label}第 ${i + 1} 项`}
                  type="text"
                  value={row}
                  placeholder={i === 0 ? (f.placeholder ?? "") : ""}
                  onChange={(e) => setField(f.key, rows.map((x, j) => (j === i ? e.target.value : x)))}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    if (row.trim()) setField(f.key, [...rows.slice(0, i + 1), "", ...rows.slice(i + 1)]);
                  }}
                  onPaste={(e) => {
                    const lines = e.clipboardData.getData("text").split(/\r?\n/).map((x) => x.replace(/^\s*(\d+[.、)）]|[（(]\d+[)）]|[一二三四五六七八九十]+[、.])\s*/, "").trim()).filter(Boolean);
                    if (lines.length < 2) return;
                    e.preventDefault();
                    setField(f.key, [...rows.slice(0, i), ...(row.trim() ? [row] : []), ...lines, ...rows.slice(i + 1)]);
                  }}
                  autoFocus={i > 0 && i === rows.length - 1 && row === ""}
                />
                {rows.length > 1 && (
                  <button type="button" className="icon-btn ss-list-x" aria-label={`删除第 ${i + 1} 项`} onClick={() => setField(f.key, rows.filter((_, j) => j !== i))}>
                    <Icon.x />
                  </button>
                )}
              </span>
            ))}
            <button type="button" className="btn-link ss-add" onClick={() => setField(f.key, [...listRows(f.key), ""])}>＋ 加一项</button>
          </span>
        ) : f.kind === "long" ? (
          <textarea aria-label={f.label} rows={4} placeholder={f.placeholder ?? ""} value={String(values[f.key] ?? "")} onChange={(e) => setField(f.key, e.target.value)} />
        ) : (
          f.kind === "date" ? (
            // 第 71 批（区域 6）：中文日期栏，不再出现原生的“mm/dd/yyyy”
            <DateField label={f.label} placeholder={f.placeholder} value={String(values[f.key] ?? "")} onChange={(v) => setField(f.key, v)} />
          ) : (
            <input aria-label={f.label} type="text" placeholder={f.placeholder ?? ""} value={String(values[f.key] ?? "")} onChange={(e) => setField(f.key, e.target.value)} />
          )
        )}
        {f.help && !(f.kind === "select" && !f.chips && helpOnlyRestatesDefault(f.help)) && !(f.chips && helpOnlyRestatesDefault(f.help) && values[f.key]) && <span className="ss-field-help muted">{f.help}</span>}
        {pfChip(f)}
      </span>
    </div>
  );

  // 转到发起确认：放在全部 hook 之后（第 29 批真实走查：早退在第 26 批新增的 useState/useEffect 之前，点“下一步：确认”整页报错）
  if (confirm) return <RunSheet pending={confirm} onClose={() => setConfirm(null)} />;

  // 第 66 批（V40 P0-2）：材料段头一行写清“助手读哪些”，长句留在悬停说明里
  // 第 67 批：不用 AI 的流程没有“可读全部”这回事，一份都没勾时不写“读取全部”
  // 第 67 批第二轮：全勾上时写“已选全部 n 份”（不再出现“已选 8/8 份 · 改为全部”的自相矛盾）
  // 第 71 批：全勾与一份不勾（D-183：都可读）都写“全部 n 份”，勾了一部分写“已选 k/n 份”——与确认框、任务页、复核页同一口径
  const scopeShort = !docsReady || documents.length === 0 ? "" : docIds.length === 0 && card.scenario !== "a1.agent_task" ? "" : materialsShort(docIds.length, documents.length);
  const footWhy = !ready && !busy && (missing.length > 0 || needDocs > 0 || !!wordGap || noCase) ? (missing.length > 0 ? `先填写：${missing.map((f) => f.label).join("、")}` : wordGap ? "先添加或勾选要修改的 Word 文书（.docx）" : needDocs > 0 ? "先选择材料" : `先写${card.brief!.label}，或添加材料`) : "";
  const hasDecide = mainFields.length > 0 || moreFields.length > 0 || !!rules;
  const focusMissing = () => {
    const root = panelRef.current;
    if (!root) return;
    const key = missing[0]?.key;
    const el = key ? root.querySelector<HTMLElement>(`[data-field="${CSS.escape(key)}"]`) : needDocs > 0 || wordGap ? root.querySelector<HTMLElement>(".ss-docs") : root.querySelector<HTMLElement>(".ss-brief, .ss-brief-open");
    if (!el) return;
    if (key && missing[0]?.more) setMoreOpen(true);
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    requestAnimationFrame(() => el.querySelector<HTMLElement>("input, textarea, button, [tabindex]")?.focus());
  };
  const briefOpenDefault = !!brief || (docsReady && documents.length === 0);
  const showBrief = !!matter && !!card.brief && (briefOpen || briefOpenDefault);
  const hasParties = !!matter && !!card.needsParties && docsReady;
  // 第 67 批（V41 工作线 B）：段的顺序与段名随业务形态（起草 / 审查 / 比对 / 研究 / 整理），见 lib/card-layout.ts
  const form = cardForm(card);
  const decideTitle = sectionTitle(form, "decide", { hasBrief: !!card.brief, hasDecide, hasQuestion: card.fields.some((f) => f.key === "question"), hasSide: card.fields.some((f) => f.key === "side"), calc: isCalcCard(card) });
  const materialsTitle = sectionTitle(form, "materials", { hasBrief: !!card.brief, hasDecide });
  const sectionKeys = sectionOrder(form).filter((k) => k !== "parties" || hasParties);
  const shownDocs = docsOpen || documents.length <= 4 ? documents : documents.filter((d, i) => i < 3 || docIds.includes(d.document_version_id));
  const hiddenDocs = documents.length - shownDocs.length;
  const partiesSection = !matter ? null : (
              <section className="ss-sec ss-step ss-parties" aria-label="当事人">
                <div className="ss-sec-head">
                  <div className="ss-h">当事人</div>
                  {partiesEditable && parties.doc && (
                    <button type="button" className="btn-ghost btn-sm ss-parties-edit" disabled={parties.loading} onClick={() => setPartiesOpen(true)}>
                      修改
                    </button>
                  )}
                </div>
                {!parties.doc ? (
                  <div className="ss-parties-empty ss-parties-line" title="存一次，起诉状、答辩状等文书的首部都按它写">
                    <span className="muted">还没填：起草首部会写【待填】。</span>
                    {partiesEditable && (
                      <button type="button" className="btn-link" onClick={() => setPartiesOpen(true)}>
                        现在填 →
                      </button>
                    )}
                  </div>
                ) : parties.loading ? (
                  <div className="ss-parties-empty muted" role="status">
                    <BusyLabel busy>载入中…</BusyLabel>
                  </div>
                ) : partyRows.length > 0 ? (
                  <ul className="ss-pl">
                    {partyRows.map((r, i) => (
                      <li key={i} className="ss-pl-row">
                        <div className="ss-pl-main">
                          <span className="ss-pl-role">{r.role}</span>
                          <span className="ss-pl-name">{r.name}</span>
                          <span className="ss-pl-kind">{r.kind}</span>
                          <span className={`ss-pl-state${r.missing.length > 0 ? " due" : ""}`} title={r.missing.length > 0 ? `待补：${r.missing.join("、")}` : undefined}>
                            {r.missing.length > 0 ? `已填 ${r.filled}/${r.expected} · 待补 ${r.missing.length} 项` : `已填 ${r.filled}/${r.expected}`}
                          </span>
                        </div>
                        {r.agents.length > 0 && <div className="ss-pl-agent">{agentsLine(r.agents, partiesAgentLabel)}</div>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="ss-parties-empty muted">{parties.parties ? "已建，还没有写内容" : "已填（格式改过，点“修改”看原文）"}</div>
                )}
                {partiesOpen && (
                  <PartiesDialog
                    matter={matter}
                    info={parties}
                    cardId={card.id}
                    onClose={() => setPartiesOpen(false)}
                    onSaved={({ id, replaced }) => {
                      setPartiesOpen(false);
                      // 新版本不按“新导入的自动勾选”勾上（一份都没勾时勾上反而把范围缩成只有它）；勾过旧版的换成新版
                      known.current.add(id);
                      setDocIds((ids) => (replaced && ids.includes(replaced) ? ids.map((x) => (x === replaced ? id : x)) : ids));
                      onDocsChanged?.();
                    }}
                  />
                )}
              </section>
  );
  const decideSection = (
            <section className="ss-sec ss-step" aria-label={decideTitle}>
              <div className="ss-h ss-h-row">
                {decideTitle}
                {matter && documents.length > 0 && prefillable.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm ss-pf-btn"
                    disabled={pfBusy}
                    title={docIds.length > 0 ? `AI 读勾选的 ${docIds.length} 份材料，把能找到的填进空栏（每栏标出处）` : `AI 读本事项最近的 ${Math.min(12, documents.length)} 份材料，把能找到的填进空栏（每栏标出处）`}
                    onClick={() => void runPrefill()}
                  >
                    {pfBusy ? <BusyLabel busy>正在读材料…</BusyLabel> : "AI 读材料预填"}
                  </button>
                )}
              </div>
              {pfMsg && (
                <div className={`ss-pf-msg${pfMsg.tone === "warn" ? " warn" : ""}`} role="status">
                  {pfMsg.authz ? "预填要把材料发给 AI 读：本案还没记录客户授权，记录后接着预填。" : pfMsg.text}
                  {pfMsg.authz && (
                    <button type="button" className="btn-link" onClick={() => setPfAuthz(true)}>
                      记录客户授权…
                    </button>
                  )}
                </div>
              )}
              {pfAuthz && matter && (
                <BasisDialog
                  matter={matter}
                  basis={matter.basis ?? { engagement: "pending", personal_info: "pending", sensitive: "pending", subprocessor: "pending" }}
                  endpoint={matter.model_endpoint}
                  onClose={() => setPfAuthz(false)}
                  onSave={(b, rec) => {
                    setPfAuthz(false);
                    void api
                      .updateMatter(matter.matter_id, { basis: b, basis_source: rec.kind, basis_ref: rec.ref.trim() })
                      .then((r) => {
                        onMatterUpdated?.(r.matter);
                        if (r.matter.basis_state && r.matter.basis_state !== "valid") setPfMsg({ text: "还有授权待确认（已记录）：本事项暂时只能用不联网的本机功能，没有预填。", tone: "warn" });
                        else void runPrefill(r.matter.matter_id, true);
                      })
                      .catch((e) => setPfMsg({ text: (e as Error).message, tone: "warn" }));
                  }}
                />
              )}
              {mainFields.map(renderField)}
              {rules && (
                <label className="ss-rules">
                  <input type="checkbox" checked={useRules} onChange={(e) => setUseRules(e.target.checked)} />
                  按本事项审查要点「{rules.title}」第 {rules.version} 版（{rules.rules.length} 条）{card.skill === "contract-draft" ? "起草" : "审查"}
                </label>
              )}
              {moreFields.length > 0 && (
                <>
                  <button type="button" className={`btn-link ss-more${moreShown ? " open" : ""}`} aria-expanded={moreShown} onClick={() => setMoreOpen(!moreShown)}>
                    <Icon.chevron /> 更多选项<span className="muted">（{moreFields.slice(0, 2).map((f) => f.label).join("、")}{moreFields.length > 2 ? ` 等 ${moreFields.length} 项` : ""}）</span>
                  </button>
                  {moreShown && moreFields.map(renderField)}
                </>
              )}
              <label className="ss-field ss-field-long">
                <span className="ss-label">{card.scenario !== "a1.agent_task" ? "备注（可选）" : hasDecide ? "补充要求（可选）" : "给助手的话（可选）"}</span>
                {/* V13 第 38 批真实走查 W3：审合同这类没有主要请求栏的卡，律师的具体指示（要哪几份文件、谈判优先级）都写在这里（346 字），单行框只看得到末尾 */}
                {/* 第 69 批第五轮（独立评审 R4-2）：可选的补充要求缺省一行，聚焦或有内容时展开——首屏多露出材料 */}
                <textarea aria-label="补充要求" rows={extraOpen || extra ? 3 : 1} value={extra} placeholder={extraPlaceholder(form, card.scenario === "a1.agent_task", card.id)} onFocus={() => setExtraOpen(true)} onBlur={() => setExtraOpen(false)} onChange={(e) => setExtra(e.target.value)} />
              </label>
            </section>
  );

  const materialsSection = (
            <section className="ss-sec ss-step" aria-label={materialsTitle}>
              <div className="ss-sec-head">
                <div className="ss-h">{materialsTitle}</div>
                {scopeShort && (
                  <span className="ss-scope-short" title={card.scenario === "a1.agent_task" ? materialScopeText(docIds.length, documents.length) : undefined}>
                    {scopeShort}
                    {docIds.length > 0 && docIds.length < documents.length && card.scenario === "a1.agent_task" && (
                      <button type="button" className="btn-link" onClick={() => setDocIds([])}>改为全部</button>
                    )}
                  </span>
                )}
              </div>
              <div className="ss-hint">{materialsHint(card, form)}</div>
              {/* 第 67 批：比对形态写明两个位置各放哪一份（勾选顺序即先后） */}
              {form === "compare" && docsReady && documents.length > 0 && (
                <div className="ss-slots" aria-label="两稿的先后">
                  {compareSlots(card).map((name, i) => {
                    const f = docIds[i] ? documents.find((d) => d.document_version_id === docIds[i])?.filename : null;
                    return (
                      <span key={name} className={`ss-slot${f ? " on" : ""}`}>
                        <span className="ss-slot-n" aria-hidden="true">{i + 1}</span>
                        <span className="ss-slot-name">{name}</span>
                        <span className="ss-slot-file" title={f ?? undefined}>{f ?? `勾选的第 ${i + 1} 份`}</span>
                      </span>
                    );
                  })}
                </div>
              )}
              {matter ? (
                <div className="ss-docs" role="group" aria-label="选择材料">
                  {!docsReady && <ListSkeleton rows={3} label="正在载入这个事项的材料" />}
                  {/* 第 78 批：材料多时一键全选 / 清空（比对两稿要按先后勾，不给全选） */}
                  {documents.length > 1 && form !== "compare" && (
                    <div className="ss-bulk">
                      {docIds.length === 0 && <span className="muted">一份都没勾时读全部 {documents.length} 份</span>}
                      {docIds.length < documents.length && (
                        <button type="button" className="btn-link" onClick={() => setDocIds((ids) => [...ids, ...documents.map((d) => d.document_version_id).filter((x) => !ids.includes(x))])}>
                          {docIds.length === 0 ? "全部勾上，再去掉不要的" : `全选 ${documents.length} 份`}
                        </button>
                      )}
                      {docIds.length > 0 && (
                        <button type="button" className="btn-link" onClick={() => setDocIds([])}>
                          清空已选（{docIds.length}）
                        </button>
                      )}
                    </div>
                  )}
                  {related.length > 0 && (
                    <p className="ss-pf-msg" role="status">
                      没勾、可能用得上：{related.slice(0, 3).map((d) => d.filename).join("、")}{related.length > 3 ? ` 等 ${related.length} 份` : ""}。没勾的助手不会读。{" "}
                      <button type="button" className="btn-link" onClick={() => setDocIds((ids) => [...ids, ...related.map((d) => d.document_version_id).filter((x) => !ids.includes(x))])}>一并勾上</button>
                    </p>
                  )}
                  {documents.length > 0 && (
                    <div className="ss-doclist">
                      {shownDocs.map((d) => {
                        const on = docIds.includes(d.document_version_id);
                        return (
                          <div key={d.document_version_id} className={`ss-doc-row${on ? " on" : ""}`}>
                            <label className={`ss-doc${on ? " on" : ""}`}>
                              <input
                                type="checkbox"
                                aria-label={d.filename}
                                checked={on}
                                onChange={() => setDocIds((ids) => (on ? ids.filter((x) => x !== d.document_version_id) : [...ids, d.document_version_id]))}
                              />
                              <span className="ss-doc-ico" aria-hidden="true"><FileTypeIcon filename={d.filename} /></span>
                              <span className="ss-doc-name" title={d.filename}>{d.filename}</span>
                              {(card.scenario === "s1b.draft_compare" || card.skill === "redraft-review") && on && <span className="tag tag-gray">{order(d.document_version_id) === 1 ? (card.skill === "redraft-review" ? "上一稿" : "基线稿") : order(d.document_version_id) === 2 ? (card.skill === "redraft-review" ? "回稿" : "对方回稿") : `第 ${order(d.document_version_id)} 份`}</span>}
                            </label>
                            {/* 勾选材料时顺手标用途（Z3 #15、D-4 余项），与材料表同一份数据；第 66 批：没标的平时收起，悬停或聚焦本行时显示 */}
                            <RolePills
                              name={d.filename}
                              value={d.document_version_id in roles ? roles[d.document_version_id] : d.role}
                              onChange={(v) => {
                                setRoles((r) => ({ ...r, [d.document_version_id]: v }));
                                void api.setMaterialRole(d.document_version_id, v).catch(() => setRoles((r) => {
                                  const { [d.document_version_id]: _, ...rest } = r;
                                  return rest;
                                }));
                              }}
                            />
                          </div>
                        );
                      })}
                      {hiddenDocs > 0 && (
                        <button type="button" className="ss-doc-more" onClick={() => setDocsOpen(true)}>
                          展开其余 {hiddenDocs} 份 <Icon.down />
                        </button>
                      )}
                    </div>
                  )}
                  {/* V18 第 43 批：勾选就是边界——助手只读勾选的材料；一份都没勾时才可读本事项全部材料（第 66 批：规则写在段头“读取全部 / 已选”的悬停说明里，不再重复一行） */}
                  {/* 第 55 批：上传入口任何时候都在；可以拖放 */}
                  {docsReady && (
                    <div
                      className={`ss-drop${dragOver ? " over" : ""}${documents.length === 0 ? " ss-drop-empty" : ""}`}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOver(true);
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragOver(false);
                        if (e.dataTransfer.files.length > 0) void addFiles(e.dataTransfer.files);
                      }}
                    >
                      <span className="ss-drop-icon" aria-hidden="true"><Icon.attach /></span>
                      {adding ? (
                        <span role="status"><BusyLabel busy>正在添加…</BusyLabel></span>
                      ) : (
                        <span>
                          {documents.length === 0 ? "本事项还没有材料。把文件拖到这里，或" : "还有材料？拖到这里，或"}
                          <button type="button" className="btn-link ss-add" onClick={() => void pickMaterials(fileRef.current, addFiles)}>选择文件</button>
                          {window.zrKernel?.pickFolder && (
                            <>
                              、
                              <button
                                type="button"
                                className="btn-link ss-add"
                                onClick={() =>
                                  void pickMaterialFolder()
                                    .then((f) => f && addFiles([f]))
                                    .catch((e) => window.alert(`没能导入文件夹：${(e as Error).message}`))
                                }
                              >
                                导入文件夹
                              </button>
                            </>
                          )}
                          <span className="ss-drop-note">可拖入整个文件夹或 .zip 压缩包；存入本事项，原件只读</span>
                        </span>
                      )}
                    </div>
                  )}
                  <input
                    ref={fileRef}
                    type="file"
                    multiple
                    hidden
                    accept={MATERIAL_ACCEPT}
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) void addFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  {wordGap && <div className="ss-need">{wordGap}</div>}
                  {!wordGap && needDocs > 0 && !(canPartial && partial) && form !== "compare" && (
                    <div className="ss-need">
                      {missingMaterialsText(card, needDocs)}
                      {canPartial && (
                        <button className="btn-link" onClick={() => setPartial(true)}>
                          先开始，缺的稍后补
                        </button>
                      )}
                    </div>
                  )}
                  {canPartial && partial && (
                    <div className="muted">
                      材料还不齐：会先按已有材料做，缺的列为“待补充”，无法核实的内容不会推测。{" "}
                      <button className="btn-link" onClick={() => setPartial(false)}>
                        改回等材料齐了再开始
                      </button>
                    </div>
                  )}
                </div>
              ) : null}
              {/* 案情（第 55 批）：没有材料时先把情况写在这里（展开、必填）；有材料时收成一行“补充材料里没有的情况” */}
              {matter && card.brief && !showBrief && (
                <button type="button" className="btn-link ss-brief-open" onClick={() => setBriefOpen(true)}>
                  <Icon.plus /> 补充材料里没有的情况（可选）
                </button>
              )}
              {showBrief && card.brief && (
                <label className="ss-brief">
                  <span className="ss-brief-head">
                    <span className="ss-label">
                      {card.brief.label}
                      {noCase ? <span className="ss-req" aria-label="必填">*</span> : null}
                    </span>
                    <span className="ss-brief-tip muted">{docsReady && documents.length === 0 && (factCounts ? factCounts.confirmed + factCounts.proposed === 0 : true) ? "没有材料时，先把情况写在这里" : "材料里没有的情况写在这里（可选）"}</span>
                  </span>
                  <textarea aria-label={card.brief.label} rows={documents.length > 0 ? 3 : 5} placeholder={card.brief.placeholder} value={brief} onChange={(e) => setBrief(e.target.value)} />
                  <span className="ss-field-help muted">会存成本事项的一份材料《{briefFilename(day).replace(/\.txt$/, "")}》，后面的任务接着用；助手把它当作你的陈述，其中的事实列为待你确认。</span>
                </label>
              )}
              {/* 本事项已有的事实：开工前就说助手手里有什么 */}
              {card.scenario === "a1.agent_task" && factCounts && factCounts.confirmed + factCounts.proposed > 0 && (
                <div className="ss-facts muted">
                  <span className={`ss-facts-dot${factCounts.proposed > 0 ? " due" : ""}`} aria-hidden="true" />
                  {factCounts.confirmed > 0
                    ? `本事项已有 ${factCounts.confirmed} 条你确认过的事实${factCounts.proposed > 0 ? `、${factCounts.proposed} 条待确认` : ""}：确认过的直接采用${factCounts.proposed > 0 ? "，待确认的写得保守并列进核对清单" : ""}。`
                    : `本事项有 ${factCounts.proposed} 条事实还没确认：文书里会写得保守并列进核对清单；先到事项页“事实”里确认，写出来更扎实。`}
                </div>
              )}
            </section>
  );
  // 第 67 批第三轮：还没有事项时材料段只剩标题与一句说明（没有清单也没有上传入口）——整段不显示，等建好事项
  const sections: Record<"materials" | "decide" | "parties", ReactNode> = { materials: matter ? materialsSection : null, decide: decideSection, parties: partiesSection };
  const gets = getsPlain(card);
  const isAgent = card.scenario === "a1.agent_task";
  const startHint = estimate ? startHintOf(estimate.estimate.data_where?.start_hint) : null;

  const carry = isAgent && matter ? (
    <>
      {card.id === BATCH_CARD && (
        <p className="lk-hint">
          有好几份生效文书？
          <button type="button" className="btn-link" onClick={() => (onClose(), nav(matterTabPath(matter.matter_id, "batch", "new")))}>
            批量出申请书
          </button>
        </p>
      )}
      <NeedsLine matterId={matter.matter_id} skill={card.skill} />
      <LearnedForRun matterId={matter.matter_id} skill={card.skill ?? null} output={primaryOutputOf(card, values) ?? null} goal={goal} value={learned} onChange={setLearned} />
    </>
  ) : null;

  if (line && quick) {
    const { ask, tooMany } = quickAsks(card, missing, served);
    const full = tooMany || (!!matter && docsReady && (needDocs > 0 || !!wordGap || noCase));
    return (
      <QuickLine
        title={card.title}
        gets={free ? "按这个方法写出的文书" : deliverableSubtitle(card)}
        lead={quickLead(card)}
        expect={isAgent ? expect : null}
        asks={full ? [] : ask.map((f) => <Fragment key={f.key}>{renderField(f)}</Fragment>)}
        pickSide={!full && mustPickSide && !!sideField && !values[sideField.key]}
        why={!matter ? "先选事项" : !docsReady ? "正在读取材料…" : full ? (wordGap ?? (needDocs > 0 ? missingMaterialsText(card, needDocs) : noCase ? `还没有材料：先写${card.brief!.label}，或添加材料` : "这个方法要先填几项")) : missing.length > 0 ? `先填写：${missing.map((f) => f.label).join("、")}` : ""}
        canStart={ready && !full}
        full={full}
        busy={busy}
        {...(isAgent ? { fast, onFast: setFast } : {})}
        onStart={() => void start()}
        onFull={() => setLine(false)}
        onSwitch={quick.onSwitch}
        onPlain={quick.onPlain}
        onClose={onClose}
        note={err || estErr || (errHint ? errHint.message : "")}
        carry={carry}
      />
    );
  }

  return (
    <Modal
      title={card.title}
      onClose={onClose}
      size="card"
      icon={scenarioIcon(card)}
      subtitle={<span title={gets.join("、")}>{free ? "交付：按这个方法写出的文书" : deliverableSubtitle(card)}</span>}
      headExtra={<HowItWorks card={card} gets={gets} hasPrefs={hasPrefs} isAgent={isAgent} />}
    >
      <div className="ss ss2 ss3" ref={panelRef} data-form={form}>
        <div className="ss-matter ss-ctx">
          <span className="ss-ctx-label">事项</span>
          <span className="ss-matter-pick" ref={matterMenuRef}>
            <button type="button" className="ss-matter-chip" aria-haspopup="listbox" aria-expanded={matterMenu} onClick={() => setMatterMenu((v) => !v)} title={matter?.title ?? "新建事项"}>
              <Icon.folder /> <span className="ss-matter-name">{matter ? matter.title : "新建事项"}</span> <Icon.down />
            </button>
            {matterMenu && (
              <div className="popover composer-menu ss-matter-menu" role="listbox" aria-label="选择事项">
                {matters.map((m) => (
                  <button
                    key={m.matter_id}
                    role="option"
                    aria-selected={m.matter_id === matter?.matter_id}
                    className={`menu-item${m.matter_id === matter?.matter_id ? " selected" : ""}`}
                    onClick={() => {
                      onMatterChange(m.matter_id);
                      setMatterMenu(false);
                    }}
                  >
                    <span className="menu-label">{m.title}</span>
                    <span className="menu-desc">我方：{stanceLabel(m.stance)}</span>
                  </button>
                ))}
                <button
                  className="menu-item menu-new"
                  onClick={() => {
                    setMatterMenu(false);
                    onNewMatter();
                  }}
                >
                  <span className="menu-label"><Icon.plus /> 新建事项</span>
                </button>
              </div>
            )}
          </span>
          {/* 第 71 批 D7：与下方“我方地位”同一口径（对不上时不硬写“我方 原告”） */}
          {matter && <span className="ss-ctx-stance">{stanceChipText(sideField?.options, stanceLabel(matter.stance), matter.stance, matter.client_name)}</span>}
          {/* 第 67 批第二轮（独立评审 R1-6）：材料段排在后面的形态（起草、研究），事项一行先说明读哪些材料，点一下跳过去 */}
          {matter && docsReady && sectionKeys[0] !== "materials" && (
            <button
              type="button"
              className="ss-ctx-mat"
              onClick={() => panelRef.current?.querySelector<HTMLElement>(".ss-docs")?.scrollIntoView({ block: "center", behavior: "smooth" })}
            >
              <Icon.file /> 材料：{documents.length === 0 ? "还没有" : scopeShort}
            </button>
          )}
          {matter && hints.length > 0 && <FactHints matter={matter} hints={hints} onSaved={(f, v) => setFilled((cur) => ({ ...cur, [f]: v }))} />}
          {matter && !free && lineMismatchText(card, matter) && <span className="ss-ctx-warn">{lineMismatchText(card, matter)}</span>}
          {matter && (free || !lineMismatchText(card, matter)) && stanceMismatchText(card.id, matter.stance) && <span className="ss-ctx-warn">{stanceMismatchText(card.id, matter.stance)}</span>}
        </div>
        {method && <p className="lk-hint lk-from-method">{method.from}</p>}
        {!matter && (
          <div className="ss-need">
            还没有{free ? "" : LINE_LABELS[card.line]}事项。先新建一个事项（写明客户和我方立场），再开始{card.title}。{" "}
            <button className="btn-link" onClick={onNewMatter}>新建事项</button>
          </div>
        )}

        <div className="ss-flow">
          {sectionKeys.map((k) => (
            <Fragment key={k}>{sections[k]}</Fragment>
          ))}
        </div>

        {carry}
        {isAgent && <PaceLine fast={fast} onFast={setFast} expect={expect} />}
        {isAgent && <LengthPick value={length} onChange={setLength} />}

        {confirmedFacts === 0 && (
          <p className="banner banner-orange">这个事项还没有确认过的事实：AI 会先用材料载明的事实做矩阵（标【未确认】，评估写“初步判断”）。到事项页“事实”里逐条确认后再做，结论更可靠。</p>
        )}
        {/* 选项指向别的卡（第 26 批，评审 S2-03）：例如“收到的是劳动仲裁申请书”改用“劳动仲裁应对” */}
        {fieldRedirect(card, values) && (
          <div className="banner banner-orange">
            {fieldRedirect(card, values)!.text}
            <div className="banner-actions">
              <button className="btn-ghost btn-sm" onClick={() => nav(`/start/${fieldRedirect(card, values)!.card.id}${matter ? `/${matter.matter_id}` : ""}`)}>
                改用“{fieldRedirect(card, values)!.card.title}”
              </button>
            </div>
          </div>
        )}
        {sampleBlocked && <div className="banner banner-gray">示例事项只用来看效果，不能存审查要点：请在你自己的事项里整理。</div>}
        {/* 第 67 批（H3）：本事项已有任务在进行时，开工前就在面板里说清（原来要点“下一步：确认”才在确认页看到） */}
        {matter && estimate?.estimate.data_where?.start_blocked && estimate.estimate.data_where.block_kind === "busy" && estimate.estimate.data_where.warning && (
          <div className="banner banner-orange ss-busy" role="status">
            {estimate.estimate.data_where.warning}
            {estimate.estimate.data_where.busy_run_id && (
              <div className="banner-actions">
                <button
                  className="btn-ghost btn-sm"
                  onClick={() => {
                    onClose();
                    nav(`/run/${estimate.estimate.data_where!.busy_run_id}/${matter.matter_id}`);
                  }}
                >
                  查看进行中的任务
                </button>
              </div>
            )}
          </div>
        )}
        {/* 第 46 批：要重新登录、额度暂停时，开始前就说清原因与入口（第 67 批：从右栏移到开工按钮上方） */}
        {startHint && <StartHintBanner hint={startHint} onAction={onClose} />}
        {estErr && <div className="banner banner-red">{estErr}</div>}
        {errHint && <StartHintBanner hint={errHint} onAction={onClose} />}
        {err && <div className="banner banner-red">{err}</div>}
        {/* 底部贴底（第 26 批）。第 67 批：右栏取消——去向一行、模型、先看计划都在开工按钮旁；还不能开始时左边写缺什么 */}
        <div className="modal-actions modal-actions-sticky ss-foot">
          {/* 第 67 批第二轮（独立评审 R1-1）：去向一行常驻——估算到之前先按事项设置写（与内核同一口径），到了换成内核给的；
              “先填写：X”挪到开工按钮旁，不再顶掉去向；下面一行常驻“结果是草稿，须你复核” */}
          <div className="ss-foot-left">
            {matter && estimate ? (
              <SendLine
                estimate={estimate}
                matterId={matter.matter_id}
                docIds={docIds}
                goal={goal}
                onReviewed={() => setReestimateTick((n) => n + 1)}
                provisional={matter ? provisionalSendLine(matter, consentFirst(matter)) : null}
              />
            ) : !isAgent ? (
              // 不用 AI 的流程（回稿比对、整理案卷、对外脱敏）：估算到之前也如实写本机完成
              <span className="ss-send-pre">
                <span className="ss-send-ico" aria-hidden="true"><Icon.check /></span>
                <span className="ss-send-text">全部在这台电脑上完成，不发送任何内容</span>
              </span>
            ) : (
              <span className="ss-send-pre" title="开始前会按勾选的材料核对一遍发送范围">
                <span className="ss-send-ico" aria-hidden="true"><Icon.lock /></span>
                <span className="ss-send-text">{(matter && provisionalSendLine(matter, consentFirst(matter))) || "选好事项后写明发给谁 · 姓名等先换成代号"}</span>
              </span>
            )}
            {isAgent && <span className="ss-foot-draft">结果是草稿，须你复核后使用</span>}
          </div>
          {!ready && !busy && footWhy && (
            // 第 66 批：点“先填写：X”滚到并聚焦第一个没填的栏（必填栏可能在首屏外）
            <button type="button" className="btn-link ss-foot-why" onClick={() => focusMissing()}>
              {footWhy}
            </button>
          )}
          {isAgent && models && (models.models.length > 1 || models.problem) && (
            <span className="ss-foot-model">
              <ModelPicker
                title="任务模型"
                choices={modelChoices(models)}
                value={models.selected}
                onChange={(id) => void api.modelsSelect("task", id).then(() => setModels((v) => (v ? { ...v, selected: id } : v))).catch(() => {})}
                foot="按实际用量计入你的额度。"
                problem={models.problem ? { text: models.problem.text, onRetry: retryModels } : null}
              />
            </span>
          )}
          {isAgent && (
            <label className="ss-plan-first" title="勾选后，助手先把打算怎么做写给你，你同意了才开始；不勾就直接按这张卡的步骤做。">
              <input type="checkbox" aria-label="开始前先给我看计划" checked={planFirst} onChange={(e) => setPlanFirst(e.target.checked)} />
              先看计划
            </label>
          )}
          <button className="btn-ghost" onClick={onClose}>取消</button>
          {/* 还不能开始时（例如疑似姓名待核对）不能点（复核 S7B-01：同屏的主动作是待办那一步）。
              第 70 批（V44，全库统一）：仍用主按钮样式、禁用时压淡（--btn-primary-disabled）——原来换成描边按钮，比旁边的“取消”还弱，主次反了 */}
          <button className="btn-primary" disabled={busy || !ready} aria-busy={busy} onClick={() => void start()}>
            {/* 第 27 批（评审 U3-49）：点了还要再确认的（依据未齐、去向有提醒）写“下一步”，直接开始的写动词；
                第 51 批：点下后按钮内显示圆环与“正在开始…”，看得出点上了 */}
            <BusyLabel busy={busy} busyText={estimate && (estimate.estimate.data_where?.start_blocked || estimate.estimate.data_where?.warning) ? "正在准备确认…" : "正在开始…"}>
              {/* 第 69 批第四轮（独立评审 R3-1）：主按钮始终是这张卡的动作（“开始测算”）；还要先过一步确认时加“…”，不再在估算回来后整个换成“下一步：确认” */}
              {(estimate && (estimate.estimate.data_where?.start_blocked || estimate.estimate.data_where?.warning)) || (matter && consentFirst(matter)) ? `${card.verb}…` : card.verb}
            </BusyLabel>
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * “怎么做”（第 67 批）：交付件全称、方法步骤与写作偏好收在标题栏右侧的小弹层里——律师点开卡片时已经知道要做什么，
 * 这些是确认信息，不再常驻半屏右栏。
 */
function HowItWorks({ card, gets, hasPrefs, isAgent }: { card: ScenarioCard; gets: string[]; hasPrefs: boolean; isAgent: boolean }) {
  const [open, setOpen] = useState(false);
  const [facts, setFacts] = useState<MethodFacts | null>(null);
  useEffect(() => {
    if (!open || facts || !card.skill) return;
    let live = true;
    void api.listSkills().then((r) => live && setFacts(r.skills.find((s) => s.id === card.skill) ?? null)).catch(() => {});
    return () => {
      live = false;
    };
  }, [open, facts, card.skill]);
  const ref = useDismiss<HTMLSpanElement>(open, () => setOpen(false));
  return (
    <span className="ss-how-wrap" ref={ref}>
      <button type="button" className="btn-ghost btn-sm ss-how-btn" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)}>
        怎么做
      </button>
      {open && (
        <div className="popover ss-how-pop" role="dialog" aria-label="这个方法怎么做">
          <div className="ss-pop-h">交付</div>
          <ul className="ss-pop-gets">
            {gets.map((g) => (
              <li key={g}><Icon.file /> {g}</li>
            ))}
          </ul>
          {card.steps.length > 0 && (
            <>
              <div className="ss-pop-h">步骤</div>
              <ol className="ss-pop-steps">
                {card.steps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
            </>
          )}
          {facts && facts.not_for.length > 0 && <p className="ss-pop-note">不适用：{facts.not_for.join("、")}</p>}
          {facts && <p className="ss-pop-note">{methodFacts(facts)}</p>}
          <p className="ss-pop-note">
            结果都是草稿，需要你复核后使用。{isAgent ? "处理中需要联网或用到当事人信息时，会先问你。" : ""}
            {hasPrefs ? "按你的写作偏好写（设置 · 文书与写作里可改）。" : ""}
          </p>
        </div>
      )}
    </span>
  );
}

/**
 * 去向一行（第 67 批）：开工按钮旁说清发给谁、哪些先换成代号；按原文发送的类别、联网检索、是否保存、用量与疑似姓名核对
 * 在“详情”里（与开始前确认同一份内核数据，同一套记号）。还有像姓名的文字没换成代号时，这一行变橙并直接给“核对”。
 */
function SendLine({ estimate, matterId, docIds, goal, onReviewed, provisional }: { estimate: PendingStart; matterId: string; docIds: string[]; goal: string; onReviewed: () => void; provisional?: string | null }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));
  const dw = estimate.estimate.data_where;
  const line = sendLine(dw?.bullets, dw?.bullet_kinds, dw?.block_kind, provisional);
  const suspects = dw?.send_summary?.suspects.unreviewed ?? 0;
  if (!line) return null;
  return (
    <div className="ss-send" ref={ref}>
      <button type="button" className={`ss-send-btn${line.tone === "blocked" ? " blocked" : ""}${suspects > 0 ? " warn" : ""}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)} title="发送什么、发给谁">
        <span className="ss-send-ico" aria-hidden="true">{line.tone === "local" ? <Icon.check /> : <Icon.lock />}</span>
        <span className="ss-send-text">{suspects > 0 ? `另有 ${suspects} 处像姓名的文字没换成代号` : line.text}</span>
        <span className="ss-send-more">{suspects > 0 ? "核对" : "详情"}</span>
      </button>
      {open && (
        <div className="popover ss-send-pop" role="dialog" aria-label="发送什么、发给谁">
          <SendPoints dataWhere={estimate.estimate.data_where}>
            {dw?.send_summary && (
              <SendSummary matterId={matterId} summary={dw.send_summary} documentIds={docIds} goal={goal} mustReview={dw.block_kind === "suspects"} onReviewed={onReviewed} />
            )}
          </SendPoints>
          <div className="ss-send-usage">
            <span className="ss-pop-h">用量</span>
            <span>{estimate.estimate.points_display}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** 补全提示（v9.4 第 22 批，C1 #24）：一行说缺什么、为什么；点“填写”就地补上（写进事项，与概览阶段条同一份）。 */
function FactHints({ matter, hints, onSaved }: { matter: Matter; hints: ReturnType<typeof matterFactHints>; onSaved: (f: HintField, v: string) => void }) {
  const [open, setOpen] = useState<HintField | null>(null);
  const [v, setV] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (f: HintField, value: string) => {
    const val = value.trim();
    if (!val) return;
    if (f === "event_date" && eventDateProblem(val)) return setErr(eventDateProblem(val)!);
    setBusy(true);
    setErr("");
    try {
      await api.updateMatter(matter.matter_id, { [f]: val });
      notifyDataChanged();
      onSaved(f, val);
      setOpen(null);
      setV("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const readOnly = (matter.lifecycle ?? "active") !== "active" || !!matter.is_sample;
  // 第 66 批：几项补全合成一行（“这个事项还缺：阶段、事件时点”），点哪项就地填哪项
  const cur = hints.find((h) => h.field === open) ?? null;
  return (
    <div className="ss-hints muted">
      <div className="ss-hint-row" title="填了更准，不填也能开始">
        可补充：
        {hints.map((h, i) => (
          <span key={h.field}>
            {i > 0 ? "、" : ""}
            {readOnly ? (
              <span title={h.why}>{h.label}</span>
            ) : (
              <button className="btn-link ss-hint-btn" title={h.why} aria-expanded={open === h.field} onClick={() => { setOpen(open === h.field ? null : h.field); setV(""); setErr(""); }}>
                {h.label}
              </button>
            )}
          </span>
        ))}
        {/* 第 67 批第二轮：缺省说明收进悬停（事项一行只留“可补充：X”），点开填写时才写为什么要填 */}
        {cur && <span className="ss-hint-why">（{cur.why}）</span>}
      </div>
      {cur && (
        <span className="ss-hint-edit">
          {cur.field === "stage" ? (
            <Select aria-label={cur.label} value={v} placeholder="选一个阶段" onChange={(x) => void save("stage", x)} options={stagesFor(matter.stance).map((st) => ({ value: st, label: STAGE_LABELS[st] }))} />
          ) : (
            <>
              <input aria-label={cur.label} value={v} onChange={(e) => setV(e.target.value)} placeholder={cur.field === "event_date" ? "2023-05 或 2023-05-06" : "如 上海市"} maxLength={cur.field === "region" ? 20 : 10} size={14} />
              <button className="btn-ghost btn-sm" disabled={busy || !v.trim()} aria-busy={busy} onClick={() => void save(cur.field, v)}>
                <BusyLabel busy={busy} busyText="正在保存…">保存</BusyLabel>
              </button>
            </>
          )}
          <button className="btn-link" onClick={() => setOpen(null)}>取消</button>
        </span>
      )}
      {err && <div className="ss-need">{err}</div>}
    </div>
  );
}

/** 主交付物有值才带上（第 31 批：可能随律师选的字段变） */
function primaryOpt(p: string | undefined): { primaryOutput?: string } {
  return p ? { primaryOutput: p } : {};
}

/**
 * 工具注册表：内核内模块（方案 v5.0 §15：tool-gateway 从独立服务改为内核内模块；
 * MCP 端点保留供 Agent 使用；确定性工作流进程内直接调用）。
 * “平台对工具 schema 校验严格”（§4.1）——inputSchema 一律 additionalProperties:false。
 * 外发、签发、删除类工具根本不在注册表内（§6.2）。
 */
import { saveCalcResult } from "../services/unchecked-amounts.ts";
import { calcAnnualLeave, calcLabor } from "./tools/labor.ts";
import { calcOvertime } from "./tools/labor-overtime.ts";
import { calcCourtFee } from "./tools/court-fee.ts";
import { calcLitigationBudgetTool } from "./tools/litigation-budget.ts";
import { vizCaseBoardTool } from "./tools/case-board.ts";
import type { CapabilityClaims } from "@zr-legal/service-auth";
import { DomainError } from "@zr-legal/domain";
import { ManifestRegistry, type SideEffect, type ToolManifest, type ToolResource } from "@zr-legal/host-policy";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSignedToolLock, registryFromLock, verifyToolsAgainstLock, type ToolLock } from "./manifest-lock.ts";
import type { Lawdb } from "@zr-legal/lawdb";
import type { KernelDb } from "../db.ts";
import type { BlobStore } from "../blobs.ts";
import { lawGetArticle, lawGetVersion, lawSearch } from "./tools/law.ts";
import { citationsVerify } from "./tools/citations.ts";
import { calcInterest } from "./tools/calc.ts";
import { calcLedgerTool } from "./tools/ledger-table.ts";
import { calcDeadline, PROCEDURAL_PERIOD_TYPES } from "./tools/deadline.ts";
import { evidenceRulesCheck, EVIDENCE_KINDS } from "./tools/evidence-rules.ts";
import { redactScan } from "./tools/redact.ts";
import { materialsReadExcerpt } from "./tools/materials.ts";
import { docxApplyRevisions, docxCompare, docxRenderReport, docxSanitize, normalizeTables, redactApply } from "./tools/docx.ts";
import { dropParts, joinedSections, savePart, type PartNo, type PartSection } from "../services/draft-parts.ts";
import { docxAmendRevision, docxRevise } from "./tools/revise.ts";
import { docxEditDraft, sectionsOfDocx } from "./tools/edit-draft.ts";
import { assertNotRewritten } from "../services/rewrite-check.ts";
import { assertUndecidedMarked, issueMarks, issuesGet, materialsDigest, issuesSubmit, noteMarks, recordWriteBack, type WorkDeps } from "./tools/issues.ts";
import { assertMaterialInScope, factsList, factsSubmit, materialsList, outlineGet, outlineSubmit, registerToolArtifact, rulesPropose, riskcardsList, riskcardsSubmit, tableFill, tableGet, xlsxEditCells, xlsxRenderTable } from "./tools/review.ts";
import { assertOutlineSettled } from "../services/argument-outlines.ts";
import { checkDeliverable, factRefNos, isInternalDocument, qualityScrubNote, dropRepeatedTitle, numberRequests, scrubQualitySections, type DeliverableCheck, type DeliverableSection } from "../services/deliverable-check.ts";
import { FACT_SHEET_NAME, factSection, factTableRows, unknownFactNote } from "../services/fact-refs.ts";
import { sectionChars, shrinkCheck } from "../services/version-shrink.ts";
import { lengthNote } from "./tools/length-note.ts";
import { localToday } from "../services/local-date.ts";
import type { MatterTokenStore } from "../egress/matter-tokens.ts";
import { errFields, slog } from "@zr-legal/safe-log";
import { caseSource, materialCaseIndex } from "../services/case-provenance.ts";
import { RESEARCH_RESULT_SCHEMA, RESEARCH_START_SCHEMA, RESEARCH_TABLE_SCHEMA, researchRecordTable, researchResult, researchStart } from "./tools/research.ts";
import type { ResearchJobs } from "../services/research-jobs.ts";
import type { ProdbService } from "../services/prodb.ts";
import { PRODB_QUERY_DESCRIPTION, PRODB_QUERY_SCHEMA, prodbQuery } from "./tools/prodb.ts";

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** 副作用类别（v9 第 04 篇 §9 F3：授权依据之一；非 read 的调用走 outbox 与幂等键，F6）。 */
  sideEffect: SideEffect;
  /** 作用资源（事项绑定检查）。 */
  resource: ToolResource;
  /** 工具版本（语义变化即升版本；schema hash 由清单自动计算）。 */
  version: string;
  invoke: (params: any, ctx: InvokeCtx) => Promise<unknown> | unknown;
}

/** 锁文件生成时的默认用途（--regenerate 草稿用；正式用途以评审后的锁文件为准）。 */
export const LEGAL_TOOL_PURPOSES = ["legal_analysis"] as const;

export interface InvokeCtx {
  claims: CapabilityClaims;
  db: KernelDb;
  blobs: BlobStore;
  lawdb: Lawdb;
  /** 事项令牌存储（结构化产出核对锚点用；结果令牌化在本机端点统一做）。 */
  tokens?: MatterTokenStore;
  /** 激活记录里的律所名称（V14 第 39 批：对外修订稿的署名在没设修订署名时用它，10-23 拍板）；开发形态为 null。 */
  firmName?: string | null;
  /** V55 B2a：争点与段落对应要写本人签名的记录（设备密钥在内核，工具这里只拿现成的依赖）；单独用例不传即不处理标记。 */
  work?: ((tenantId: string) => WorkDeps) | undefined;
  /** 第 77 批：专业数据库检索任务（没有云端检索服务的形态为空：research.* 工具如实报不可用）。 */
  research?: ResearchJobs;
  /** 第 78 批：律所自有订阅的专业数据库（北大法宝、威科先行；没有启用的形态为空）。 */
  prodb?: ProdbService;
}

const dateSchema = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
/** calc.ledger 的利率口径（顶层与各笔债务共用）。 */
const LEDGER_RATE_SCHEMA = {
  oneOf: [
    { type: "object", additionalProperties: false, required: ["kind", "per_10k"], properties: { kind: { const: "daily" }, per_10k: { type: "number", exclusiveMinimum: 0, maximum: 100 } } },
    { type: "object", additionalProperties: false, required: ["kind", "annual_pct"], properties: { kind: { const: "fixed" }, annual_pct: { type: "number", exclusiveMinimum: 0, maximum: 100 } } },
    { type: "object", additionalProperties: false, required: ["kind", "plus_bp"], properties: { kind: { const: "lpr_plus" }, lpr_term: { const: "1Y" }, plus_bp: { type: "number" } } },
    { type: "object", additionalProperties: false, required: ["kind", "multiple"], properties: { kind: { const: "lpr_times" }, lpr_term: { const: "1Y" }, multiple: { type: "number", exclusiveMinimum: 0, maximum: 4 } } },
    { type: "object", additionalProperties: false, required: ["kind"], properties: { kind: { const: "none" } } },
  ],
};
/** calc.labor 加班费的一个月（第 58 批）：小时照考勤原样逐月抄，基数由调用方声明。 */
const OVERTIME_MONTH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["month", "base_yuan"],
  properties: {
    month: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" },
    workday_hours: { type: "number", minimum: 0, maximum: 400 },
    restday_hours: { type: "number", minimum: 0, maximum: 400 },
    holiday_hours: { type: "number", minimum: 0, maximum: 400 },
    base_yuan: { type: "number", exclusiveMinimum: 0 },
    paid_yuan: { type: "number", minimum: 0 },
    note: { type: "string" },
  },
};
/** calc.ledger 的待核日期区间（第 58 批）：只知道最早、最晚的付款日或起算日。 */
const LEDGER_DATE_RANGE_SCHEMA = { type: "object", additionalProperties: false, required: ["earliest", "latest"], properties: { earliest: dateSchema, latest: dateSchema, note: { type: "string" } } };
/** docx.revise 的一条修改（patches 与补交 amend 里同一结构）。 */
const REVISE_PATCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["anchor", "proposed_text"],
  properties: {
    anchor: { type: "string" },
    proposed_text: { type: "string" },
    occurrence: { type: "integer", minimum: 0 },
    paragraph_hint: { type: "string" },
    comment: { type: "string" },
    insert_after: { type: "boolean" },
    insert_after_table: { type: "boolean" },
    insert_row_after: { type: "boolean" },
    delete_row: { type: "boolean" },
  },
};

export const TOOLS: readonly ToolDef[] = [
  {
    name: "law.get_version",
    title: "法规版本查询",
    description: "按法名与适用时点返回适用版本（现行与历史适用分开）；注册库没有的法源如实返回 found=false，不伪造。",
    sideEffect: "read",
    resource: "lawdb",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["law", "as_of"],
      properties: { law: { type: "string" }, as_of: dateSchema, topic: { type: "string" } },
    },
    invoke: (p, ctx) => lawGetVersion(ctx.lawdb, p),
  },
  {
    name: "law.search",
    title: "法规检索（注册库内）",
    description: "在本所法规库内检索：按法名或简称找法规版本（results），并按关键词在已收录的条文里找相关的条（articles：法名、条号、片段；如“竞业限制”“违法解除 赔偿金”“劳动合同法 严重违反规章制度”）。as_of（YYYY-MM-DD）给了就只找该时点施行的版本（含后来已废止或修改的），不给是现行版本；分析过去某日的事项（尽调基准日、行为发生日）按那一天查。要引用的条再用 law.get_article 取原文。",
    sideEffect: "read",
    resource: "lawdb",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: { query: { type: "string" }, as_of: dateSchema },
    },
    invoke: (p, ctx) => lawSearch(ctx.lawdb, p),
  },
  {
    name: "law.get_article",
    title: "取条文原文",
    description:
      "按法名（或简称）、条号与适用时点取法规库内该条原文，版本选择与 law.get_version 一致。article 可写 585 或“第五百八十五条”。库外法源、该时点无适用版本、条号不存在或正文未采集时返回 found=false，不提供任何文本——不得凭记忆补写条文。reliability=demo_seed 为演示数据，不得作为正式引用。本工具只给原文，不判断是否支持结论。",
    sideEffect: "read",
    resource: "lawdb",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["law", "article"],
      properties: {
        law: { type: "string" },
        article: { oneOf: [{ type: "integer", minimum: 1 }, { type: "string" }] },
        as_of: dateSchema,
      },
    },
    invoke: (p, ctx) => lawGetArticle(ctx.lawdb, p),
  },
  {
    name: "citations.verify",
    title: "引用核验",
    description: "抽取文本中的法条引用并做四态核验（来源已核/版本已核/支持待判；无法核实则拦截并可见），支持改引建议。",
    sideEffect: "read",
    resource: "lawdb",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["as_of"],
      properties: {
        text: { type: "string" },
        citations: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["law", "article"],
            properties: { law: { type: "string" }, article: { type: "integer" } },
          },
        },
        as_of: dateSchema,
        topic_hint: { type: "string" },
      },
    },
    // 给助手的口径说明（第 35 批真实走查 R3：助手把“支持待判”读成“核验未通过”，劳动争议意见书准备把结论全部降为“初步”）
    invoke: (p, ctx) => {
      const r0 = citationsVerify(ctx.lawdb, p);
      // 第 61 批（D-258）：案号对本事项材料溯源——材料里有的写明见哪份；没有的告诉助手不要用
      let r = r0;
      const mid = ctx.claims?.mid;
      if (mid && r0.verdicts.some((v) => v.kind === "case")) {
        try {
          const idx = materialCaseIndex(ctx.db, mid, ctx.claims?.rid ?? null);
          r = { ...r0, verdicts: r0.verdicts.map((v) => (v.kind !== "case" ? v : { ...v, material_source: caseSource(v.raw, idx) ?? "本事项材料里没有这个案号：不要引用，或请律师补充这份裁判文书" })) };
        } catch {
          r = r0;
        }
      }
      return {
        ...r,
        note: "support_pending（支持待判）是正常结果：条文存在、适用版本现行有效，来源与版本已核；是否支持你的论点由你读 law.get_article 的原文判断后写明，不是核验失败。intercepted（拦截）表示没有核过：reasons 以 unknown_source: 开头的是法规库未收录这部法规（不是条文不存在，写“法规库未收录”，须律师查官方文本）；其余（条号超出、已改号、该时点无有效版本）不得照引，renumbered 时按 suggestion 改引；unverified_offline 是案号等无法离线核验的引用",
      };
    },
  },
  {
    name: "calc.interest",
    title: "利息计算（LPR 分段）",
    description:
      "确定性利息计算：分段保存起止日、日数、利率、年日数与舍入假设。rate 三种：fixed 固定年利率；lpr_plus 一年期 LPR 加基点；lpr_times 一年期 LPR 的倍数（如逾期付款违约金按 LPR 上浮 30%～50% 写 1.3～1.5，民间借贷保护上限四倍写 4）。warnings 非空时须原样告知律师。",
    sideEffect: "read",
    resource: "pure",
    version: "2",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["principal_yuan", "start_date", "end_date", "rate"],
      properties: {
        principal_yuan: { type: "number", minimum: 0 },
        start_date: dateSchema,
        end_date: dateSchema,
        year_days: { type: "integer", enum: [360, 365] },
        rate: {
          oneOf: [
            {
              type: "object",
              additionalProperties: false,
              required: ["kind", "annual_pct"],
              properties: { kind: { const: "fixed" }, annual_pct: { type: "number" } },
            },
            {
              type: "object",
              additionalProperties: false,
              required: ["kind", "lpr_term", "plus_bp"],
              properties: { kind: { const: "lpr_plus" }, lpr_term: { const: "1Y" }, plus_bp: { type: "number" } },
            },
            {
              type: "object",
              additionalProperties: false,
              required: ["kind", "lpr_term", "multiple"],
              properties: { kind: { const: "lpr_times" }, lpr_term: { const: "1Y" }, multiple: { type: "number", exclusiveMinimum: 0, maximum: 4 } },
            },
          ],
        },
      },
    },
    invoke: (p) => calcInterest(p),
  },
  {
    // 第 57 批（D-228）：第 56 批十三卡真实验收里的金额错误都出在“段与段之间”——抵充、余额、各口径合计由模型心算后手敲进表格
    name: "calc.ledger",
    title: "债权台账（分段计息、还款抵充、汇总）",
    description:
      "一次算完一笔或几笔欠款到某日为止的全部金额：本金随每笔付款变动自动分段计息或计违约金，每笔付款按抵充顺序逐笔冲抵，给出本金余额、已冲与未付的利息、违约金、费用和未清偿合计；你只给事实与口径，不做任何加减乘除，也不用自己分段（每笔款项只在自己的基数或利率变化时分段）。每个口径的 premise 写这个口径成立的前提（一句话），表里汇总页会单列一行“口径前提”——表是工具算出来的，之后不能逐格改，前提要在调用时写全。" +
      "scenarios 里每个口径独立计算（最多 4 个，有争议的口径各写一个并列）：as_of 暂计截止日（含当日，不要自己加一天）；debts 每笔款项写 label、amount_yuan，起算写 due_date（最后履行日，系统自次日起算）或 accrue_from（起算日，含当日）二选一，计到某日为止的写 accrue_to（含当日，如逾期交货的违约金主位计到实际交付日；对方可能主张交付当日不计的，另设一个口径计到前一日）。" +
      "kind：principal（缺省，本金；按 rate 计得的是利息还是违约金用 accrual 写明——逾期付款违约金写 accrual: penalty，借款利息、资金占用费写 interest，可在口径上统一写）；penalty 是违约金的计算基数（如逾期交付货物的价款、迟延履行部分的价款），amount_yuan 填实际基数，基数本身不计入欠款合计、不参与抵充，只计出违约金；" +
      "penalty_fixed 是数额已经确定的违约金；interest 是数额已经确定的利息；cost 是实现债权的费用或应由对方负担的诉讼费。cap_yuan 写在口径上是利息或违约金的总上限，写在某一笔上是这一笔的上限（各部分分别适用上限时逐笔写）。" +
      "payments 逐笔写 date、amount_yuan；付款日或起算日只知道区间的，改写 date_range / due_date_range / accrue_from_range { earliest, latest }，系统按最早、最晚各算一个口径并列，并标出哪几段依赖待核日期——不要因为一个日期不明就放弃其他确定的期间。" +
      "rate 写 daily（per_10k：日万分之五写 5）、fixed（annual_pct）、lpr_plus（plus_bp）或 lpr_times（multiple）。" +
      "allocation 抵充顺序：cost_interest_principal（缺省，费用 → 利息 → 本金，没有约定时民法典第五百六十一条的顺序）、principal_only（付款只冲本金，利息、违约金另行全额计——双方对账确认了本金余额或约定付款即还本时用）、principal_first。" +
      "违约金不当然适用第五百六十一条的“利息”顺序：缺省 penalty_order: after_principal（违约金排在本金之后、另行主张）；律师明确选择“违约金按利息顺序先冲”时写 as_interest（有争议的口径，答复里写明）。payment_day 缺省 not_counted（付款当日不计）。" +
      "有违约金的口径可写 penalty_check：律师给出或材料载明的损失数额写 loss_yuan，或损失的计算标准写 loss_rate（如资金占用损失按一年期 LPR），系统按合同编通则解释第六十五条给出“损失 × 130%”的参照比较；都没有的只返回需要的证据，不要自己编损失数额。" +
      "申请执行算迟延履行期间的加倍部分债务利息：加 doubled { due_date: 履行期间最后一日 }（系统自次日起按日万分之一点七五计，基数随清偿减少，清偿时排在判决确定的金钱债务之后）；哪几笔计入基数用各笔的 in_doubled_base 标注（缺省本金、费用、已确定的违约金计入，利息不计入）。" +
      "给了 title 就把结果直接生成 Excel 计算表并登记为本任务成果（汇总、分段计算、付款与抵扣、参数与假设；数字由系统写入并带公式，日期是日期格）：notes 逐行写参数的出处与确认状态（item、value、source、status），extra_sheets 可附加你自己写的表（如诉讼费预估）。" +
      "返回各口径的 summary（一句话结论，可照抄进文书）、totals、segments、payments、penalty_check、pending_dates；文书和答复里用到的金额逐字照抄返回值。warnings 用自己的话向律师说明它影响哪个数。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "2",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["scenarios"],
      properties: {
        title: { type: "string" },
        scenarios: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["as_of", "debts"],
            properties: {
              name: { type: "string" },
              // 第 58 批：这个口径成立的前提，写进汇总表“口径前提”一行
              premise: { type: "string", maxLength: 300 },
              as_of: dateSchema,
              debts: {
                type: "array",
                minItems: 1,
                maxItems: 60,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["label", "amount_yuan"],
                  properties: {
                    label: { type: "string" },
                    amount_yuan: { type: "number", minimum: 0 },
                    kind: { type: "string", enum: ["principal", "cost", "interest", "penalty", "penalty_fixed"] },
                    due_date: dateSchema,
                    accrue_from: dateSchema,
                    due_date_range: LEDGER_DATE_RANGE_SCHEMA,
                    accrue_from_range: LEDGER_DATE_RANGE_SCHEMA,
                    accrue_to: dateSchema,
                    accrual: { type: "string", enum: ["interest", "penalty"] },
                    rate: LEDGER_RATE_SCHEMA,
                    in_doubled_base: { type: "boolean" },
                    cap_yuan: { type: "number", minimum: 0 },
                  },
                },
              },
              payments: {
                type: "array",
                maxItems: 200,
                items: { type: "object", additionalProperties: false, required: ["amount_yuan"], properties: { date: dateSchema, date_range: LEDGER_DATE_RANGE_SCHEMA, amount_yuan: { type: "number", exclusiveMinimum: 0 }, note: { type: "string" } } },
              },
              rate: LEDGER_RATE_SCHEMA,
              year_days: { type: "integer", enum: [360, 365] },
              payment_day: { type: "string", enum: ["not_counted", "counted"] },
              allocation: { type: "string", enum: ["cost_interest_principal", "principal_only", "principal_first"] },
              accrual: { type: "string", enum: ["interest", "penalty"] },
              penalty_order: { type: "string", enum: ["after_principal", "as_interest"] },
              cap_yuan: { type: "number", minimum: 0 },
              penalty_check: { type: "object", additionalProperties: false, properties: { loss_yuan: { type: "number", minimum: 0 }, loss_rate: LEDGER_RATE_SCHEMA, loss_basis: { type: "string" } } },
              doubled:{ type: "object", additionalProperties: false, properties: { due_date: dateSchema, accrue_from: dateSchema, per_10k: { type: "number", exclusiveMinimum: 0, maximum: 100 } } },
            },
          },
        },
        notes: {
          type: "array",
          maxItems: 200,
          items: { type: "object", additionalProperties: false, required: ["item"], properties: { scenario: { type: "string" }, item: { type: "string" }, value: {}, source: { type: "string" }, status: { type: "string" } } },
        },
        extra_sheets: {
          type: "array",
          maxItems: 3,
          items: { type: "object", additionalProperties: false, required: ["name", "columns", "rows"], properties: { name: { type: "string" }, columns: { type: "array", items: { type: "string" } }, rows: { type: "array", items: { type: "array", items: {} } } } },
        },
      },
    },
    invoke: (p, ctx) => calcLedgerTool(ctx, p),
  },
  {
    name: "calc.deadline",
    title: "期间计算（法定期间与工作日）",
    description:
      "确定性计算期间届满日并给出逐步过程、所用法条与节假日数据来源。start 为起算事实发生日（YYYY-MM-DD；只知道月份时写 YYYY-MM，只返回区间、deadline 为 null）。rule=civil：民法典第二百至二百零四条（开始当日不计入；按月、年以到期月对应日为末日，无对应日取月末；末日为周末或法定节假日顺延，调休上班日不顺延），period.unit 用 day / month / year；rule=workday：法律明确规定按工作日计算的期间（如行政处罚法第八十五条），period.unit 用 workday。不处理中止、中断与在途时间；warnings 非空时须原样告知律师。 诉讼程序期间（第 61 批）写 type、不写 period 与 rule：期间长度、起算事实与依据条号由程序期间目录给出——appeal_judgment 判决上诉期 / appeal_ruling 裁定上诉期 / defense_first_instance 一审答辩期 / defense_appeal 二审答辩期（以上境内没有住所的加 foreign_domicile: true 按三十日）/ labor_arbitration_defense 劳动仲裁答辩期 / labor_award_suit 不服劳动仲裁裁决起诉 / labor_award_setaside_employer 用人单位申请撤销终局裁决 / arbitration_award_setaside 申请撤销仲裁裁决（按收到日适用新旧仲裁法）/ pre_action_preservation_suit 诉前保全后起诉 / enforcement_application 申请执行期间 / retrial_application 申请再审 / preservation_expiry 保全期限与续行截止（须写 asset）/ preservation_renewal 按法院告知的届满日算续行截止 / civil_limitation 诉讼时效 / labor_arbitration_limitation 劳动仲裁时效；start 写目录说明的起算事实日期（返回 procedural.start_means）。；第 65 批新增：preservation_reconsideration 保全或先予执行裁定申请复议（五日，保全裁定不能上诉）/ enforcement_objection_review 执行异议裁定申请复议（十日）/ third_party_objection_suit 案外人异议裁定后起诉（十五日）/ payment_order_objection 支付令异议（十五日）/ third_party_revocation_suit 第三人撤销之诉（六个月）",
    sideEffect: "read",
    resource: "pure",
    version: "3",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["start"],
      properties: {
        start: { type: "string", pattern: "^\\d{4}-\\d{2}(-\\d{2})?$" },
        period: {
          type: "object",
          additionalProperties: false,
          required: ["unit", "n"],
          properties: {
            unit: { type: "string", enum: ["day", "month", "year", "workday"] },
            n: { type: "integer", minimum: 1 },
          },
        },
        rule: { type: "string", enum: ["civil", "workday"] },
        type: { type: "string", enum: [...PROCEDURAL_PERIOD_TYPES] },
        foreign_domicile: { type: "boolean" },
        asset: { type: "string", enum: ["deposit", "movable", "immovable_or_rights"] },
      },
    },
    invoke: (p) => calcDeadline(p),
  },
  {
    name: "calc.labor",
    title: "劳动经济补偿与赔偿金",
    description:
      "确定性计算解除或终止劳动合同的经济补偿 N（kind=compensation，劳动合同法第四十七条）或违法解除赔偿金 2N（kind=unlawful，第八十七条、实施条例第二十五条），逐步写出年限、基数、三倍封顶与代通知金。start_date 写入职日（用工之日），end_date 写劳动关系的最后一日（含当日）。" +
      "月工资三种给法（只给一种）：①有工资台账的写 wage_table——months 把台账逐月各项目原样抄一次（month 如 2026-08，items 写“项目名: 金额”，扣款写负数），include 写本口径计入月工资的项目名；工资构成有争议（加班费、年终奖计不计入，扣款加不加回）时每个口径调用一次、只改 include，不要自己把数剔除或加回后再传；②只有逐月合计数的写 monthly_wages_yuan；③只有一个平均数的写 avg_monthly_wage_yuan。当地上年度职工月平均工资、最低工资由律师或材料给出，不要凭记忆填；没给时结果带 warnings。2008 年以前的工作年限按当时规定另算，不在结果里。" +
      "未休年休假工资报酬用 kind=annual_leave：给月工资（剔除加班工资后的月平均，同上两种给法）与 unused_days（应休未休天数），leave_multiple 缺省 2（正常工资已发，另付 200%）、全额 300% 写 3；end_date 写劳动关系最后一日（在职的写支付日），不满一年的同时写 start_date；系统据此核对工资期间是不是它之前的十二个月、首尾是不是整月——各年度未休的天数都用这同一个期间，不按年度分别取平均；不需要 start_date。是否应当支付由律师判断，本工具只算数额；warnings 用自己的话向律师说明。" +
      "加班费与加班费差额用 kind=overtime（第 58 批）：months 逐月写 month（YYYY-MM）、base_yuan（当月加班费计算基数，口径在 base_basis 写明）、workday_hours（工作日延长工作时间）、restday_hours（休息日加班又不能安排补休的；已安排补休的不填）、holiday_hours（法定休假日）、paid_yuan（当月已付加班费）——小时数照考勤或台账原样逐月抄，不要自己合计；" +
      "divisor_days 缺省 21.75、hours_per_day 缺省 8，倍数缺省 150% / 200% / 300%（劳动法第四十四条，multiples 可改）。工具逐月算小时工资、各类加班费、应付、差额（已付超过应付的该月按 0 计）与合计。要成表的，把同一组参数放进 xlsx.render_table 的 computed（tool 写 calc.labor），表由内核写入并带公式，不要自己抄数。",
    sideEffect: "read",
    resource: "pure",
    version: "4",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["kind"],
      properties: {
        start_date: dateSchema,
        end_date: dateSchema,
        kind: { type: "string", enum: ["compensation", "unlawful", "annual_leave", "overtime"] },
        months: { type: "array", minItems: 1, maxItems: 60, items: OVERTIME_MONTH_SCHEMA },
        divisor_days: { type: "number", exclusiveMinimum: 0, maximum: 31 },
        hours_per_day: { type: "number", exclusiveMinimum: 0, maximum: 24 },
        multiples: { type: "object", additionalProperties: false, properties: { workday: { type: "number", exclusiveMinimum: 0, maximum: 10 }, restday: { type: "number", exclusiveMinimum: 0, maximum: 10 }, holiday: { type: "number", exclusiveMinimum: 0, maximum: 10 } } },
        base_basis: { type: "string" },
        avg_monthly_wage_yuan: { type: "number", minimum: 0 },
        monthly_wages_yuan: { type: "array", minItems: 1, maxItems: 12, items: { type: "number", minimum: 0 } },
        wage_table: {
          type: "object",
          additionalProperties: false,
          required: ["months", "include"],
          properties: {
            months: { type: "array", minItems: 1, maxItems: 12, items: { type: "object", additionalProperties: false, required: ["month", "items"], properties: { month: { type: "string" }, items: { type: "object", additionalProperties: { type: "number" } } } } },
            include: { type: "array", minItems: 1, maxItems: 30, items: { type: "string" } },
          },
        },
        unused_days: { type: "number", exclusiveMinimum: 0, maximum: 60 },
        leave_multiple: { type: "integer", enum: [2, 3] },
        local_avg_monthly_wage_yuan: { type: "number", minimum: 0 },
        local_min_wage_yuan: { type: "number", minimum: 0 },
        notice_in_lieu: { type: "boolean" },
        last_month_wage_yuan: { type: "number", minimum: 0 },
      },
    },
    invoke: (p) => (p?.kind === "annual_leave" ? calcAnnualLeave(p) : p?.kind === "overtime" ? calcOvertime(p) : calcLabor(p)),
  },
  {
    name: "evidence.rules_check",
    title: "证据形式规则核对",
    description:
      "按每份证据的属性给出民事证据规定（2019 修正）的形式规则与法定后果并附条号：复制件无原件、视听资料无原始载体、电子数据只有打印件或截图、境外或港澳台形成、外文、证人不出庭或有利害关系、当事人陈述、对方控制的书证（书证提出命令）。" +
      "rows 逐份写 name 与 kind（书证 / 物证 / 视听资料 / 电子数据 / 证人证言 / 当事人陈述 / 鉴定意见 / 勘验笔录），已知的再写 original（原件 / 复制件可核对 / 复制件无原件）、carrier（原始载体 / 打印件或截图 / 公证保全 / 第三方平台）、formed（境内 / 境外 / 港澳台）、official_document、identity_relation、foreign_language、witness_interested、witness_will_appear、held_by（我方 / 对方 / 第三方）；不知道的不写。" +
      "每条提示分举证方该补什么（for_offering）与质证方可抓什么（for_challenging）。起草证据目录、争点—证据矩阵、质证意见时用；只给规则提示，不判断证明力高低与真伪。",
    sideEffect: "read",
    resource: "pure",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["rows"],
      properties: {
        rows: {
          type: "array",
          minItems: 1,
          maxItems: 80,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name", "kind"],
            properties: {
              name: { type: "string" },
              kind: { type: "string", enum: [...EVIDENCE_KINDS] },
              original: { type: "string", enum: ["原件", "复制件可核对", "复制件无原件"] },
              carrier: { type: "string", enum: ["原始载体", "打印件或截图", "公证保全", "第三方平台"] },
              formed: { type: "string", enum: ["境内", "境外", "港澳台"] },
              official_document: { type: "boolean" },
              identity_relation: { type: "boolean" },
              foreign_language: { type: "boolean" },
              witness_interested: { type: "boolean" },
              witness_will_appear: { type: "boolean" },
              held_by: { type: "string", enum: ["我方", "对方", "第三方"] },
            },
          },
        },
      },
    },
    invoke: (p) => evidenceRulesCheck(p),
  },
  {
    name: "calc.court_fee",
    title: "诉讼费用",
    description:
      "确定性计算诉讼费用（《诉讼费用交纳办法》）：kind=case_property 财产案件受理费（分段累计，第十三条；上诉按不服一审判决部分的上诉请求数额）、enforcement 申请执行费、preservation 保全申请费（按实际保全的财产数额，最多 5000 元）、payment_order 支付令申请费（受理费标准的 1/3）、labor 劳动争议案件（每件 10 元）。" +
      "reductions 写减半情形（mediation_or_withdrawal 调解或撤诉、simple_procedure 简易程序、counterclaim 反诉或第三人请求合并审理），只减半一次。逐段写出过程；结果是预估，以法院交费通知为准；warnings 非空时须原样告知律师。",
    sideEffect: "read",
    resource: "pure",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["kind"],
      properties: {
        kind: { type: "string", enum: ["case_property", "enforcement", "preservation", "payment_order", "labor"] },
        amount_yuan: { type: "number", minimum: 0 },
        reductions: { type: "array", maxItems: 3, items: { type: "string", enum: ["mediation_or_withdrawal", "simple_procedure", "counterclaim"] } },
      },
    },
    invoke: (p) => calcCourtFee(p),
  },
  // 第 65 批（V39，D-279）：诉讼成本与回收测算——情景并列、不给概率（外部技能 billing-and-litigation-budget 的诉讼经济性分析改造）
  {
    name: "calc.litigation_budget",
    title: "诉讼成本与回收测算",
    description:
      "把一审受理费（简易程序减半）、保全申请费、二审受理费（我方就不利部分上诉）、被告被强制执行时的申请执行费按《诉讼费用交纳办法》算出，连同律师给的律师费、鉴定费、担保费，" +
      "按情景并列算出原告的判决应收、预计收回与净回收（或被告的总支出），并算出“和解金额达到多少时与各情景持平”、拟比较的和解金额比各情景多得或少付多少。" +
      "side 写 plaintiff（我方原告、申请人）或 defendant（我方被告、被申请人）；claims 逐项写金钱请求（名称与金额，被告视角写对方的请求）；scenarios 每个写 label 与 support（统一支持比例 0～1）或 items（按请求项目名逐项比例，没列的按 0），缺省“全部支持”“全部驳回”；" +
      "collection 是执行回收比例情景（0～1，原告用，缺省全部收回）；costs 是我方自付的其他成本（stage：first_instance / appeal / enforcement；incurred=true 表示已发生、和解也省不下）；preservation 写保全财产数额与担保费报价；filed 表示已立案；settlement_offers 写拟比较的和解金额。履行期尚未届满的请求（如未到期的质保金）照样写进 claims 并标 not_yet_due: true（可写 due_on）：它不进本次诉讼的请求、受理费与情景，和解一并了结它的（缺省），比较时按“现在起诉 + 到期后另行主张”算（到期后能收回多少随情景的认定：情景 items 里写了它的比例按所写，统一 support 的按同一比例）；和解不含它的写 settlement_covers_not_due: false。" +
      "情景是“如果法院支持这些”的测算，不是胜诉概率，不加权求期望；律师费、担保费、仲裁费本工具不估，律师没给的按 0 计并在 warnings 提示。给 title 时由系统直接写成 Excel（情景测算、请求与支持比例、费用明细、和解持平点、口径与假设）并登记为成果。",
    sideEffect: "read",
    resource: "pure",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["side", "claims"],
      properties: {
        title: { type: "string" },
        side: { type: "string", enum: ["plaintiff", "defendant"] },
        forum: { type: "string", enum: ["court", "arbitration"] },
        claims: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", additionalProperties: false, required: ["label", "amount_yuan"], properties: { label: { type: "string" }, amount_yuan: { type: "number", minimum: 0 }, not_yet_due: { type: "boolean" }, due_on: { type: "string" } } } },
        simple_procedure: { type: "boolean" },
        filed: { type: "boolean" },
        preservation: { type: "object", additionalProperties: false, required: ["amount_yuan"], properties: { amount_yuan: { type: "number", minimum: 0 }, guarantee_fee_yuan: { type: "number", minimum: 0 }, fee_in_claims: { type: "boolean" } } },
        appeal: { type: "boolean" },
        forced_enforcement: { type: "boolean" },
        costs: { type: "array", maxItems: 20, items: { type: "object", additionalProperties: false, required: ["label", "amount_yuan"], properties: { label: { type: "string" }, amount_yuan: { type: "number", minimum: 0 }, stage: { type: "string", enum: ["first_instance", "appeal", "enforcement"] }, incurred: { type: "boolean" } } } },
        contingency_rate: { type: "number", minimum: 0 },
        scenarios: { type: "array", maxItems: 6, items: { type: "object", additionalProperties: false, required: ["label"], properties: { label: { type: "string" }, support: { type: "number", minimum: 0 }, items: { type: "object" } } } },
        collection: { type: "array", maxItems: 3, items: { type: "number", minimum: 0 } },
        settlement_offers: { type: "array", maxItems: 6, items: { type: "number", minimum: 0 } },
        settlement_covers_not_due: { type: "boolean" },
        arbitration_fee_yuan: { type: "number", minimum: 0 },
      },
    },
    invoke: (p, ctx) => calcLitigationBudgetTool(ctx, p),
  },
  {
    // 第 78 批 D-381：诉讼可视化（金额敞口、时间线、逐案一览、大事记与来源），内核核对来源与日期、计算合计、画成零脚本的单文件 HTML
    name: "viz.case_board",
    title: "生成诉讼可视化图表（时间线与金额敞口）",
    description:
      "把多个案件（诉讼、仲裁、执行、调解）的程序节点与金额画成一份可打印的单文件图表：管理层要点、金额敞口图（诉请与裁判 / 和解对照）、诉讼时间线（每案一条、标截至日）、逐案一览、大事记与来源，登记为本任务的草稿成果。" +
      "律师要求时间线、金额图、案件全景图、可视化，或汇报涉及 3 件以上案件时用。只交数据、不要自己写 HTML：" +
      "cases 每件写 name（案件简称）、case_no、counterparty、role（我方地位，如原告、被上诉人、申请执行人）、stage（未起诉 / 一审 / 二审 / 再审 / 仲裁 / 执行 / 调解 / 已结）、status（现状一句话）、direction（receivable 我方收款，payable 我方付款；一案有本诉反诉两个方向的拆成两条）、" +
      "amounts（元：claimed 诉请、adjudicated 裁判、settled 调解或和解、paid 已付或已收；材料没显示的不写该项，不要写 0；诉请被全部驳回的 adjudicated 写 0，驳回是结果、不是未显示）、risk（high / medium / low）、next_step（截至日之后的下一节点：date、item）、note；" +
      "events 逐个写有材料支撑的节点：date（YYYY-MM-DD，照原件落款、签署或送达日写，不用文件名里的日期；只知道年月写 YYYY-MM，不得晚于 as_of）、event、kind（filing 起诉申请 / hearing 开庭 / judgment 判决裁定裁决 / settlement 调解和解 / enforcement 执行 / payment 付款收款 / preservation 保全 / other）、amount、source（document 照材料清单写文件名，page 页码，quote 原文短句）。" +
      "summary 写给读者先看的结论（至多 10 条，结论加依据，不写评价性夸大用语），limits 写材料限制（如没有付款凭证、某份扫描件看不清）。" +
      "来源不是本事项材料、日期格式不对或晚于截至日、金额不是数字时整份不生成并逐条说明，改正后重交。返回的 stats 是系统算出的分方向合计，正文引用合计数逐字照抄。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "as_of", "cases"],
      properties: {
        title: { type: "string" },
        as_of: { type: "string" },
        subject: { type: "string" },
        audience: { type: "string", enum: ["management", "client", "internal", "court"] },
        summary: { type: "array", maxItems: 10, items: { type: "string" } },
        limits: { type: "array", maxItems: 10, items: { type: "string" } },
        cases: {
          type: "array",
          minItems: 1,
          maxItems: 40,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name", "role", "stage", "status", "direction", "events"],
            properties: {
              name: { type: "string" },
              case_no: { type: "string" },
              counterparty: { type: "string" },
              role: { type: "string" },
              stage: { type: "string", enum: ["未起诉", "一审", "二审", "再审", "仲裁", "执行", "调解", "已结"] },
              status: { type: "string" },
              direction: { type: "string", enum: ["receivable", "payable"] },
              amounts: {
                type: "object",
                additionalProperties: false,
                properties: {
                  claimed: { type: "number", minimum: 0 },
                  adjudicated: { type: "number", minimum: 0 },
                  settled: { type: "number", minimum: 0 },
                  paid: { type: "number", minimum: 0 },
                },
              },
              risk: { type: "string", enum: ["high", "medium", "low"] },
              next_step: { type: "object", additionalProperties: false, required: ["item"], properties: { date: { type: "string" }, item: { type: "string" } } },
              note: { type: "string" },
              events: {
                type: "array",
                minItems: 1,
                maxItems: 60,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["date", "event", "source"],
                  properties: {
                    date: { type: "string" },
                    event: { type: "string" },
                    kind: { type: "string", enum: ["filing", "hearing", "judgment", "settlement", "enforcement", "payment", "preservation", "other"] },
                    amount: { type: "number", minimum: 0 },
                    source: {
                      type: "object",
                      additionalProperties: false,
                      required: ["document"],
                      properties: { document: { type: "string" }, page: { type: "string" }, quote: { type: "string" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    invoke: (p, ctx) => vizCaseBoardTool(ctx, p),
  },
  {
    name: "redact.scan",
    title: "直接标识符扫描",
    description: "确定性扫描身份证/手机号/银行卡/统一社会信用代码/邮箱/车牌；未覆盖类别如实列出。",
    sideEffect: "read",
    resource: "pure",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["text"],
      properties: { text: { type: "string" } },
    },
    invoke: (p) => redactScan(p),
  },
  {
    name: "materials.read_excerpt",
    title: "读取材料片段",
    description: "按解析版本与字符区间/锚点读取材料文本；令牌须绑定对应事项。律师发起时勾选了材料的，只能读勾选的那几份。",
    sideEffect: "read",
    resource: "matter_materials",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["parse_version_id"],
      properties: {
        parse_version_id: { type: "string" },
        char_start: { type: "integer", minimum: 0 },
        char_end: { type: "integer", minimum: 0 },
        anchor_id: { type: "string" },
      },
    },
    invoke: async (p, ctx) => materialsReadExcerpt(ctx.db, ctx.claims.mid, p, (id) => assertMaterialInScope(ctx, id)),
  },
  {
    name: "docx.apply_revisions",
    title: "写入原生修订",
    description: "在 DOCX 上按锚点写入 w:ins/w:del 与批注；基线或原文 hash 不符即整体停止，不覆盖原件。",
    sideEffect: "write_draft",
    resource: "matter_documents",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["document_version_id", "baseline_hash", "ops"],
      properties: {
        document_version_id: { type: "string" },
        baseline_hash: { type: "string", pattern: "^[0-9a-f]{64}$" },
        ops: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["opId", "anchor", "originalHash", "newText", "author"],
            properties: {
              opId: { type: "string" },
              anchor: {
                type: "object",
                additionalProperties: false,
                required: ["originalText"],
                properties: {
                  originalText: { type: "string" },
                  occurrence: { type: "integer", minimum: 0 },
                  paragraphHint: { type: "string" },
                },
              },
              originalHash: { type: "string", pattern: "^[0-9a-f]{64}$" },
              newText: { type: "string" },
              comment: { type: "string" },
              ruleId: { type: "string" },
              riskLevel: { type: "string", enum: ["high", "mid", "low"] },
              author: { type: "string" },
            },
          },
        },
      },
    },
    invoke: async (p, ctx) => (assertMaterialInScope(ctx, p?.document_version_id), docxApplyRevisions(ctx.db, ctx.blobs, ctx.claims.mid, p)),
  },
  {
    name: "docx.compare",
    title: "整稿比对（含静默改动检出）",
    description: "基线与回稿段落级比对；未被修订标记覆盖的改动判为静默改动。",
    sideEffect: "read",
    resource: "matter_documents",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["baseline_document_version_id", "current_document_version_id"],
      properties: {
        baseline_document_version_id: { type: "string" },
        current_document_version_id: { type: "string" },
      },
    },
    invoke: async (p, ctx) => (assertMaterialInScope(ctx, p?.baseline_document_version_id), assertMaterialInScope(ctx, p?.current_document_version_id), docxCompare(ctx.db, ctx.blobs, ctx.claims.mid, p, ctx.tokens && ctx.claims.mid ? (s: string) => ctx.tokens!.restore(ctx.claims.mid!, s) : undefined)),
  },
  {
    name: "docx.sanitize",
    title: "受众净化（已停用）",
    description: "已停用：清洁稿与对外版由律师在成果页逐处处理修改、签发之后导出，任务里不能生成。调用会被拒绝。",
    sideEffect: "write_draft",
    resource: "matter_documents",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["document_version_id"],
      properties: { document_version_id: { type: "string" } },
    },
    invoke: async () => {
      throw new DomainError("forbidden", "清洁稿与对外版不在任务里生成：律师在成果页逐处处理完修改并签发后，由系统导出。请在最终答复里这样告诉律师，不要另想办法生成", 403);
    },
  },
  {
    name: "docx.render_report",
    title: "生成文书（DOCX）",
    description:
      "按标题与段落结构生成 Word 文书（备忘录、意见书、函件、合同、诉状），登记为本任务的草稿成果交律师审阅；导出时按事项令牌表还原代号。" +
      "文书正文里要成表的内容（合同价款表、设备清单、付款节点、证据目录、当事人或股权结构表）用该节的 table 画成 Word 表格：columns 为表头，rows 每行格数与表头相同，画在本节段落之后；表后还有正文的，另起一节、heading 写空字符串。每节至多一张表、每表 1–10 列、最多 300 行；格内写文字，数量、序号可写整数；金额按文书写法写成文字（如“1,200,000.00”），不要传带小数的数字。" +
      "格数不符或超限时整份不生成并逐条说明，改正后重交。分析用的大表（争点矩阵、尽调清单等）仍用 xlsx.render_table 作附件。" +
      "每节可写 level 表示节标题层级（缺省 1）：按中文法律文书惯例，大节用 1（“一、”），大节下的小节用 2（“（一）”），再下一层用 3（“1.”）；小标题写成单独一节并标对层级，不要都写成 1 级。" +
      "返回的 quality_check 是交付前检查（工具用语或内部编号外露、正文夹杂英文、Markdown 符号、条款编号不连续、互引指向不存在的条款、大小写金额不一致、错误条号）：issues 不为空时用 docx.edit_draft 在这份文书上逐处改正（几秒完成），不要整份重新生成；确实不需要改的在最终答复里说明理由。" +
      "长文书按节交：正文预计超过约 1,500 字的，写好一两节就先交，part 写 first（律师马上能看到，不对会叫停），接着用同一个 title 只交后面的节，part 写 next，最后一次写 last，系统合成一份并做交付前检查；已经交过的节不要重交，要改的等合成后用 docx.edit_draft，整个思路要重来的 part 写 first 从头交。短文书不写 part，一次交完。生成后的局部修改一律用 docx.edit_draft。" +
      "律师要求“一页纸”的汇报用 layout: one_page（宋体五号、单倍行距），同时控制字数；" +
      "本任务有待律师确认的论点提纲（outline.submit）时拒绝生成，先等律师确认。",
    sideEffect: "write_draft",
    resource: "matter_work",
    // V18 首轮 B11：节标题层级 level（v5）
    // V55 B2b：按节交付 part（v7）
    version: "7",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "sections"],
      properties: {
        title: { type: "string" },
        // 第 58 批：one_page 为“一页纸”汇报的紧凑版式（宋体五号、单倍行距）
        layout: { type: "string", enum: ["standard", "one_page"] },
        part: { type: "string", enum: ["first", "next", "last"] },
        sections: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["heading", "paragraphs"],
            properties: {
              heading: { type: "string" },
              // V18 首轮 B11：节标题层级（1 大节“一、”，2 小节“（一）”，3 再下一层“1.”）；缺省 1
              level: { type: "integer", minimum: 1, maximum: 3 },
              paragraphs: { type: "array", items: { type: "string" } },
              // 第 32 批：节内表格（v4）；格子接受文字或整数，内核再逐行核对格数与小数
              table: {
                type: "object",
                additionalProperties: false,
                required: ["columns", "rows"],
                properties: {
                  columns: { type: "array", items: { type: "string" } },
                  rows: { type: "array", items: { type: "array", items: {} } },
                },
              },
            },
          },
        },
      },
    },
    invoke: async (p, ctx) => {
      // 起草前的论点与依据还在等律师确认时不出文书（v9.4 第 19 批 C-04）
      assertOutlineSettled(ctx.db, typeof ctx.claims.rid === "string" ? ctx.claims.rid : null);
      // 事实对照（V16 第 41 批）：内部文书正文引用了“事实 N”的，文末自动加一节对照表；对外文书不加，由交付前检查报出改成证据名称
      // 质量说明（第 42 批）：“通用辅助 · 未经本所质量验收”“草稿 · 待律师复核”不进任何交付文件——独立成段的由内核直接删掉，不靠助手自觉
      // V55 B2a：段首的〖回应 N〗标记记成段落与主张的对应；律师还没定的项由内核换成占位，不管助手写了什么
      const rid = typeof ctx.claims.rid === "string" ? ctx.claims.rid : null;
      const part = rid ? (p.part as PartNo | undefined) : undefined;
      if (rid && part) {
        const given = { title: String(p.title), sections: normalizeTables(p.sections) as PartSection[], ...(p.layout ? { layout: p.layout } : {}) };
        if (part !== "last") {
          const v = savePart(ctx.db, rid, String(ctx.claims.aid ?? ""), given, part);
          return { saved_sections: v.sections.length, note: `已收到《${v.title}》前 ${v.sections.length} 节，律师现在就能看。接着用同一个 title 只交后面的节；写完的那次 part 写 last。` };
        }
        p = { ...p, sections: joinedSections(ctx.db, rid, given.title, part, given.sections) };
      }
      if (Array.isArray(p.sections)) p = { ...p, sections: numberRequests(dropRepeatedTitle(String(p.title ?? ""), p.sections)) };
      const marks = issueMarks(ctx, p);
      if (marks) {
        assertUndecidedMarked(ctx, marks, String(p.title ?? ""));
        p = { ...p, sections: marks.sections };
      }
      const scrubbed = Array.isArray(p.sections) ? scrubQualitySections(p.sections as DeliverableSection[]) : { sections: p.sections, removed: 0 };
      if (scrubbed.removed > 0) p = { ...p, sections: scrubbed.sections };
      const facts = ctx.claims.rid && ctx.claims.mid ? factSectionFor(ctx, p) : null;
      if (facts?.section) p = { ...p, sections: [...p.sections, facts.section] };
      if (rid && Array.isArray(p.sections)) assertNotRewritten({ db: ctx.db, blobs: ctx.blobs }, rid, fileTitle(p.title), p.sections);
      const r = docxRenderReport(ctx.blobs, p, ctx.claims.mid);
      const auto_cleaned = qualityScrubNote(scrubbed.removed);
      // 交付前检查（第 35 批）：工具用语与内部编号外露、夹杂英文、条款编号与互引、大小写金额、错误条号——随结果交回助手当场改正
      const quality_check = deliverableQualityFor(ctx, p, r.storage_uri);
      // 任务内调用（Agent 经本机端点）：登记为草稿成果，律师在执行态与交付件页可见
      if (!ctx.claims.rid) return { ...r, ...(quality_check ? { quality_check } : {}), ...(auto_cleaned ? { auto_cleaned } : {}) };
      const title = fileTitle(p.title);
      const textChars = sectionChars(p.sections);
      const reg = registerToolArtifact(ctx, { kind: "agent_report", filename: `${title}.docx`, sha256: r.sha256, storage_uri: r.storage_uri, manifest: { tool: "docx.render_report", sections: Array.isArray(p.sections) ? p.sections.length : 0, tables: Array.isArray(p.sections) ? p.sections.filter((s: any) => s?.table).length : 0, text_chars: textChars, ...(facts?.section ? { fact_section: "auto" } : {}) } });
      dropParts(ctx.db, ctx.claims.rid, String(p.title));
      const issue_marks = marks ? noteMarks(ctx, marks, reg.artifact_version_id, String(p.title ?? "")) : null;
      // 版本缩水检查（第 35 批）：同一任务里重出的同名文书比上一版明显变短，提示助手核对是否漏了内容
      const shrink = reg.reused ? null : shrinkCheck(ctx.db, ctx.claims.rid, "agent_report", reg.filename, reg.artifact_version_id, textChars);
      return { ...r, ...reg, ...lengthNote(ctx, reg.artifact_version_id), ...(quality_check ? { quality_check } : {}), ...(auto_cleaned ? { auto_cleaned } : {}), ...(shrink ? { shrink } : {}), ...(facts?.note ? { fact_table: facts.note } : {}), ...(issue_marks ? { issue_marks } : {}) };
    },
  },
  {
    name: "docx.revise",
    title: "在原件上修订（修订稿）",
    description:
      "按律师意见修改已上传的 Word 原件：每处给出要改的原文（anchor，逐字照抄材料原文、同一段落之内）与新文字（proposed_text，空串为删除；insert_after=true 为在该段之后插入新段落），" +
      "表格相关：insert_after_table=true 把新段落插在整张表格之后（“在第 6.1 款及其后表格之后新增一款”：anchor 写表格前紧挨着的那一段、或表格里任一格的原文，新款沿用表格前那一段的格式与自动编号）；insert_row_after=true 在 anchor 所在的表格行之后新增一行（proposed_text 各格用“｜”分隔，纵向合并的格子留空或不写；整行以修订痕迹显示）；delete_row=true 删除 anchor 所在的整行（proposed_text 为空串）。这四种落位一条修改只用一种。" +
      "表格里的格子：anchor 只写这一格的原文，paragraph_hint 写“行名｜列名”（如“定金｜比例”），行名、列名照原件写。" +
      "在原件副本上生成带修订痕迹的修订稿（保留原版式、编号、表格；内部稿），并由系统按实际写入的修改生成《修改对照表》（逐段修改前、修改后与理由），登记为本任务草稿成果；原件不变。清洁稿与发给对方的版本不在这里出：律师在成果页逐处处理并签发后由系统导出。" +
      "直接正式提交：写入后返回 changes（每个改到的段落改前与改后的整段文字），逐段读一遍。任一处找不到或有歧义时整体不写，逐条返回原因（index 是第几条，从 1 起）。" +
      "补交：内核记着本任务对这份原件上一次提交的完整清单（试写、被退回、已写入都算），更正时不要重发全部修改，只写 amend——replace 按 index 换掉几条、remove 去掉几条、add 在末尾加几条（amend: {} 即照上一次清单原样提交）；给了 amend 就不给 patches。只改几条的也可以用 docx.amend_revision（参数平铺，不带 patches）。内核合成新的完整清单后从原件重新生成，已写入过的生成新版本、旧版本保留。" +
      "dry_run=true 只试写、不生成文件（清单特别大或律师要先看预览时用），试写后正式写入用 amend: {}。" +
      "修订稿只在最新一版上改（第 76 批）：写成之后再改一律用 amend；每写一次，修订稿与修改对照表各多一版，要更正的攒齐了一次补交；清单与最新一版相同的不重出（status=unchanged）；同一处修改在同一段里写入后只能再改写一次，再改的不写入（held）；出修订稿那一段最后几分钟不再出新版本（status=wrap_up），把 not_written 列进最终答复。" +
      "页眉、页脚里的文字（材料正文里看不到，试写结果的 header_footer_text 会列出）也能改：该条 paragraph_hint 写“页眉”或“页脚”，anchor 照抄 header_footer_text 里的原文；页眉页脚不加批注，修改理由写在最终答复里。",
    sideEffect: "write_draft",
    resource: "matter_documents",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["document_version_id"],
      properties: {
        document_version_id: { type: "string" },
        dry_run: { type: "boolean" },
        patches: { type: "array", items: REVISE_PATCH_SCHEMA },
        amend: {
          type: "object",
          additionalProperties: false,
          properties: {
            replace: {
              type: "array",
              items: { type: "object", additionalProperties: false, required: ["index", "patch"], properties: { index: { type: "integer", minimum: 1 }, patch: REVISE_PATCH_SCHEMA } },
            },
            remove: { type: "array", items: { type: "integer", minimum: 1 } },
            add: { type: "array", items: REVISE_PATCH_SCHEMA },
          },
        },
      },
    },
    invoke: async (p, ctx) => (assertMaterialInScope(ctx, p?.document_version_id), docxRevise(ctx, p)),
  },
  {
    // 第 76 批 L 第二轮真实回归：压缩上下文之后，主代理对 docx.revise 连发空 patches（思考里写着“改用 amend”），41 次没有一次改过来；
    // 子代理（新上下文）第一次就用 amend 写成。补交单设一个工具名、参数平铺，让陷在同一调用里的模型换一个调用重新写参数。
    name: "docx.amend_revision",
    title: "补交修订（只改几条）",
    description:
      "本任务已经用 docx.revise 对这份原件提交过修改清单（写成修订稿、试写或被退回都算）之后，要更正、去掉或补加几条时用本工具：只写这次要动的几条，其余各条内核记着，不用重发。" +
      "replace 按序号换掉几条：[{index, patch}]，index 是上一次清单里的第几条（从 1 起，以最近一次返回的清单为准），patch 与 docx.revise 的 patches 每条同一写法（anchor 逐字照抄原件原文、proposed_text、comment 等）；" +
      "remove 写要去掉的序号；add 在清单末尾加新的修改（同 patches 每条的写法）。三项至少写一项，同一条不要既换又删。" +
      "内核在上一次清单上合成新的完整清单，从原件重新生成：已写成过修订稿的出新版本（修订稿与修改对照表，旧版本保留），返回与 docx.revise 相同（changes 改后整段、amend 统计、dropped / retargeted、held、wrap_up），逐段读一遍。" +
      "要更正的攒齐了一次补交。试写过、要照试写的清单原样正式写入的，用 docx.revise 写 amend: {}。",
    sideEffect: "write_draft",
    resource: "matter_documents",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["document_version_id"],
      properties: {
        document_version_id: { type: "string" },
        replace: {
          type: "array",
          items: { type: "object", additionalProperties: false, required: ["index", "patch"], properties: { index: { type: "integer", minimum: 1 }, patch: REVISE_PATCH_SCHEMA } },
        },
        remove: { type: "array", items: { type: "integer", minimum: 1 } },
        add: { type: "array", items: REVISE_PATCH_SCHEMA },
      },
    },
    invoke: async (p, ctx) => (assertMaterialInScope(ctx, p?.document_version_id), docxAmendRevision(ctx, p)),
  },
  {
    // 第 35 批真实走查 N1：自查改两个词要整份重出约 1 万字的协议（一次 2～6 分钟），5 次重出用完工作时限
    name: "docx.edit_draft",
    title: "修改本任务的文书草稿",
    description:
      "在本任务里你已用 docx.render_report 生成的 Word 文书上逐处修改（交付前检查报出的问题、自查发现的措辞、条号、金额、遗漏的款项等），几秒完成，登记为同名文书的新版本（旧版本保留）：" +
      "artifact_version_id 写 docx.render_report（或上一次本工具）返回的编号；每处给出要改的原文（anchor，逐字照抄这份文书里的文字、同一段落之内）与新文字（proposed_text，空串为删除；insert_after=true 为在该段之后插入新段落，按换行分段；新段落的样式用 style 写：body 正文，heading1/heading2/heading3 为第一行作一、二、三级标题、其余各行正文——不写时插在标题之后的按正文，插在正文之后的沿用锚点段落；新增一节或一个问题的，锚点选它在文中应在位置的前一段（按条号、问题序号排好），不要都插到文末）。" +
      "只改要改的地方，不要为改几处整份重新生成；整体结构要变（增删多条、重排章节）才用 docx.render_report 重出。律师上传的材料不能用本工具，用 docx.revise。" +
      "同一段文字在文书里出现几处（如同一金额既在某一格、又在另一格的算式里）：occurrence 写全文第几处（按先后，含表格格子，从 1 起），或 paragraph_hint 写位置（正文写条款号或该段独有的文字，表格格子写“行名｜列名”）；给了位置提示的，即使全文只有一处也要与提示相符才写。" +
      "能定位的各处先写入（status=partial），找不到或有歧义的逐条退回：conflicts 每条的 patch_no 是你提交的 patches 中的第几处（从 1 起，按提交顺序），anchor 是那一处的原文，有歧义的列出各处的位置与上下文（matches）；applied_patch_nos 是已写入的几处。改正后用新编号只重交退回的几处；dry_run=true 试写返回同样的逐条明细。改好后返回新版本的交付前检查 quality_check。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "3",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["artifact_version_id", "patches"],
      properties: {
        artifact_version_id: { type: "string" },
        dry_run: { type: "boolean" },
        patches: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["anchor", "proposed_text"],
            properties: {
              anchor: { type: "string" },
              proposed_text: { type: "string" },
              // 下限留 0：写 0 的由工具退回并说明“从 1 起、按全文先后”，比参数校验报“小于下限”更能让模型改对
              occurrence: { type: "integer", minimum: 0 },
              paragraph_hint: { type: "string" },
              insert_after: { type: "boolean" },
              // 第 58 批（D-242）：插入的新段落用什么样式；不给时插在标题之后按正文、插在正文之后沿用锚点段落
              style: { type: "string", enum: ["body", "heading1", "heading2", "heading3"] },
            },
          },
        },
      },
    },
    invoke: async (p, ctx) => {
      const r = docxEditDraft(ctx, p);
      if (r.status !== "applied") return r;
      // 改后对新版本重做交付前检查（节结构按文书引擎的标题样式还原）
      const row = ctx.db.get<{ storage_uri: string }>(`SELECT storage_uri FROM artifact_versions WHERE artifact_version_id = ?`, [r.artifact_version_id]);
      const quality_check = row ? deliverableQualityFor(ctx, sectionsOfDocx(ctx.blobs.read(row.storage_uri)), row.storage_uri) : null;
      return { ...r, ...(quality_check ? { quality_check } : {}) };
    },
  },
  {
    name: "redact.apply",
    title: "生成脱敏件与脱敏报告",
    description: "按确定性扫描结果遮盖直接标识符，产出脱敏件（不留修订痕迹）与替换统计；未覆盖类别如实声明。",
    sideEffect: "write_draft",
    resource: "matter_documents",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["document_version_id"],
      properties: { document_version_id: { type: "string" } },
    },
    invoke: async (p, ctx) => (assertMaterialInScope(ctx, p?.document_version_id), redactApply(ctx.db, ctx.blobs, ctx.claims.mid, p)),
  },
  {
    name: "materials.digest",
    title: "逐份材料要点",
    description: "批量取材料要点：每份给出材料种类、一句话说明、带原文摘句的要点。没读过的由系统逐份读（约 40 份一批），到时间先交回读完的，其余在 pending 里再调一次。材料多于 5 份时先用它通读，再对关键处用 materials.read_excerpt 看原文。",
    sideEffect: "read",
    resource: "matter_materials",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["document_version_ids"],
      properties: { document_version_ids: { type: "array", minItems: 1, maxItems: 40, items: { type: "string", minLength: 1, maxLength: 80 } } },
    },
    invoke: (p, ctx) => materialsDigest(ctx, p, (docId) => assertMaterialInScope(ctx, docId)),
  },
  {
    name: "materials.list",
    title: "材料目录",
    description:
      "列出本任务的材料：快照序号、解析版本、字数、页数与识别质量（partial/unreadable 表示有页未能识别，须在结论中写明哪几页没有读到，全部读到的不必说明）；律师发起时勾选了材料的，本事项里没勾的只列文件名（not_provided），不能读取；" +
      "另带系统按规则比出的金额不一致：amount_conflicts（这份材料里大写与小写金额对不上）、cross_material_conflicts（不同材料对同一天的付款写了不同金额），有的要列进交付件的矛盾或缺口、请律师核对原件。" +
      "这些是系统内部字段，交付件里用“序号”“能否读清”等律师的说法，不照抄字段名和取值。",
    sideEffect: "read",
    resource: "matter_materials",
    version: "1",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    invoke: (_p, ctx) => materialsList(ctx),
  },
  {
    name: "riskcards.submit",
    title: "提交风险卡",
    description:
      "把合同审查发现的问题作为结构化风险卡提交到律师的审查工作台（不要只写在正文里）。anchor_text 必须逐字摘自合同原文（与材料快照一致，含代号），便于定位与生成原生修订；basis 列法律依据（法名 + 条号，内核离线核验）。" +
      "nature 标明建议的性质：must 必须修改（法律硬伤、律所红线）/ should 建议修改 / negotiable 可谈判（商业条件）。谈判梯度三级：suggestion 首选（替换 anchor_text 的建议条款全文，不改则省略）→ fallback 可退让 → bottom_line 建议底线（供律师与客户商定的参考，最终由客户决定；不写“可签 / 不可签”结论）；商业条件尽量给全三级。" +
      "kind 分四类：risk 条款写了但不利（缺省）/ missing 该有的条款没有 / deviation 偏离本所或客户的审查规则 / consistency 定义、金额、日期、交叉引用前后不一致。" +
      "missing 卡：不写 anchor_text，改写 insert_after（逐字摘自建议插入位置之前那一段的原文，可省略）、suggestion（要补的条款全文），并在 searched_terms 列出查过的说法、searched_docs 列出查过的文件——内核会在材料里逐个复查，找得到的会标“可能误报”。" +
      "deviation 卡必须写 rule_ref（规则编号与要点）。rule_source 标明判断依据：law 法律强制 / firm_rule 本所或客户规则 / general 通用建议（没有规则时的意见，须律师判断）——不要把商业偏好写成法律强制。" +
      "跨文件审查：同一事项有补充协议、附件、附函的，先读全，按各文件合起来的有效约定判断；卡片挂在本合同的条款上，related 附另一份文件的逐字原文（document_version_id、quote，relation：amends 变更或补充了本条 / conflicts 与本条不一致 / refers 本条援引的内容），内核在那份文件里定位。" +
      "更正本任务已提交的某一张：写 replaces（riskcards.list 返回的 seq）并把那张卡写全，原位替换；律师已处理的不会改。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "5",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["cards"],
      properties: {
        document_version_id: { type: "string" },
        cards: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["severity", "issue"],
            properties: {
              replaces: { type: "integer", minimum: 1 },
              kind: { type: "string", enum: ["risk", "missing", "deviation", "consistency"] },
              clause_ref: { type: "string" },
              anchor_text: { type: "string" },
              insert_after: { type: "string" },
              rule_source: { type: "string", enum: ["law", "firm_rule", "general"] },
              rule_ref: { type: "string" },
              searched_terms: { type: "array", maxItems: 30, items: { type: "string" } },
              searched_docs: { type: "array", maxItems: 30, items: { type: "string" } },
              severity: { type: "string", enum: ["high", "mid", "low"] },
              category: { type: "string", enum: ["legal", "commercial", "both"] },
              issue: { type: "string" },
              basis: {
                type: "array",
                items: { type: "object", additionalProperties: false, required: ["law"], properties: { law: { type: "string" }, article: { type: "integer", minimum: 1 }, note: { type: "string" } } },
              },
              nature: { type: "string", enum: ["must", "should", "negotiable"] },
              suggestion: { type: "string" },
              fallback: { type: "string" },
              bottom_line: { type: "string" },
              needs_client_decision: { type: "boolean" },
              assumptions: { type: "string" },
              related: {
                type: "array",
                maxItems: 5,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["document_version_id", "quote"],
                  properties: { document_version_id: { type: "string" }, quote: { type: "string" }, relation: { type: "string", enum: ["amends", "conflicts", "refers"] } },
                },
              },
            },
          },
        },
      },
    },
    invoke: (p, ctx) => riskcardsSubmit(ctx, p),
  },
  {
    name: "riskcards.list",
    title: "读取风险卡",
    description: "读取本事项的风险卡及律师的处理结果（lawyer_status：proposed 待处理 / accepted 接受 / modified 修改后接受（lawyer_text 为律师改写的条款）/ rejected 不采纳）。写修订稿时只采用 accepted 与 modified；accepted 的卡按 chosen_level 用首选或可退让（adopted_text 即律师选用的文本）。",
    sideEffect: "read",
    resource: "matter_work",
    version: "2",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        document_version_id: { type: "string" },
        status: { type: "array", items: { type: "string", enum: ["proposed", "accepted", "modified", "rejected"] } },
        this_task_only: { type: "boolean" },
      },
    },
    invoke: (p, ctx) => riskcardsList(ctx, p),
  },
  {
    name: "table.get",
    title: "读取审阅表",
    description: "读取律师建的审阅表（表格审阅）：列（column 编号、列名、格式、填写说明）、材料（document_version_id）、每格状态。locked=true 的格子律师已核或已改，不要重填；unreadable 的材料读不出文字，不填。",
    sideEffect: "read",
    resource: "matter_work",
    version: "1",
    inputSchema: { type: "object", additionalProperties: false, required: ["table_id"], properties: { table_id: { type: "string" } } },
    invoke: (p, ctx) => tableGet(ctx, p),
  },
  {
    name: "table.fill",
    title: "填写审阅表",
    description:
      "逐格填写审阅表：每格写 document_version_id、column、value（按列格式：日期 YYYY-MM-DD 或 YYYY-MM，是否填“是 / 否”，选项列只填给定选项）与 quote（逐字摘自该材料，含代号原样，律师据此回原文核对）。" +
      "文件里确实没有的写 status=not_found（不写值）；同一份材料两处说法不一的写 status=conflict 并在 note 写明两处。律师已核、已改的格子不会被覆盖（回报 locked）；格式不对或没有引文的格子不收（回报 rejected）。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["table_id", "cells"],
      properties: {
        table_id: { type: "string" },
        cells: {
          type: "array",
          maxItems: 400,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["document_version_id", "column"],
            properties: {
              document_version_id: { type: "string" },
              column: { type: "string" },
              status: { type: "string", enum: ["found", "not_found", "conflict"] },
              value: { type: "string" },
              quote: { type: "string" },
              note: { type: "string" },
            },
          },
        },
      },
    },
    invoke: (p, ctx) => tableFill(ctx, p),
  },
  {
    name: "outline.submit",
    title: "提交论点与依据（起草前确认）",
    description:
      "文书类任务（起诉状、答辩状、代理词、上诉状、法律研究备忘录等）在起草之前调用：逐条列出拟写的论点，每条附依据（法名 + 条号 + note 写这条怎么支持该论点）与所用事实（优先引用 facts.list 里的 fact_id）；counter 写对方最可能提出的反驳或抗辩（律师据此判断论点撑不撑得住），不写我方的处理口径、待核事项或给律师的说明。每条依据可写 mode（direct 直接适用 / referral 依转介条款参照适用 / extensive 扩张解释 / analogy 类推适用，不写视为直接适用）、elements（这一条的构成要件逐项列出：element 写要件，status 写 fact 有事实（fact_ids 挂 facts.list 的 fact_id）/ to_prove 待证 / undisputed 双方无争议 / opponent_burden 对方举证）、exceptions（条文的但书、例外或“另有规定的除外”怎么处理）；主要依据都应列要件对照。" +
      "内核离线核验每条依据并附上法规库里的条文原文，交律师在任务页逐条确认（留 / 删 / 改写、去掉不用的依据）。确认之前本任务不能生成文书；确认后用 outline.get 读取确认版，只按确认版起草。再次提交会取代前一份待确认的提纲。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "2",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["doc_kind", "arguments"],
      properties: {
        doc_kind: { type: "string" },
        title: { type: "string" },
        arguments: {
          type: "array",
          maxItems: 30,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["claim"],
            properties: {
              claim: { type: "string" },
              basis: {
                type: "array",
                maxItems: 8,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["law"],
                  properties: {
                    law: { type: "string" },
                    article: { type: "integer", minimum: 1 },
                    note: { type: "string" },
                    // 第 61 批（D-263）：适用方式、要件—事实对照、但书与例外
                    mode: { type: "string", enum: ["direct", "referral", "extensive", "analogy"] },
                    elements: {
                      type: "array",
                      maxItems: 10,
                      items: {
                        type: "object",
                        additionalProperties: false,
                        required: ["element", "status"],
                        properties: {
                          element: { type: "string" },
                          status: { type: "string", enum: ["fact", "to_prove", "undisputed", "opponent_burden"] },
                          fact_ids: { type: "array", maxItems: 6, items: { type: "string" } },
                        },
                      },
                    },
                    exceptions: { type: "string" },
                  },
                },
              },
              facts: {
                type: "array",
                maxItems: 12,
                items: { type: "object", additionalProperties: false, properties: { fact_id: { type: "string" }, statement: { type: "string" } } },
              },
              counter: { type: "string" },
            },
          },
        },
      },
    },
    invoke: (p, ctx) => outlineSubmit(ctx, p),
  },
  {
    name: "issues.submit",
    title: "列出对方的主张与程序性事项",
    description:
      "答辩状、仲裁答辩书、代理词、质证意见起草之前调用：把对方文书里的诉讼（仲裁）请求与事实主张逐项列出来，交律师在争点页逐项决定怎么回应（承认、否认、部分承认、不知情）。程序性事项（管辖异议、时效抗辩、反诉等）由系统按程序列全，不用你列；有需要律师留意的（例如合同里有仲裁条款、最后一次付款距起诉已满三年）写进 procedural_hints。我方可以打的点写进 ours：一条一句话的抗辩理由，reason 写为什么站得住，evidence 写所依据的材料与原句；主打还是备用由律师选。" +
      "每一项写一句独立、完整的主张，不要把几个事实并成一项；事实里夹着评价的（“依约支付”“无故拖延”“恶意”），claim 只写事实本身（支付了多少、何时），评价另列一项——律师选“承认”时只认到事实；quote 逐字抄对方文书原句。你可以在 advice 里建议“deny 否认”或“unknown 不知情”，不要建议承认——应当承认的事实不写 advice，由律师定。对方主张的是我方自己做过、没做过、在场或收到的事（签订、收货、付款、收函、没有回复、我方员工说过的话）时 own_act 写 true——材料里没有记载不等于我方不知情；我方提交的书证能证实这一事实时 proved_by_our_documents 写 true：这两种情形系统不显示相应建议。" +
      "同一主张不会重复列，再次调用只补新的。返回每项的序号 no 与律师目前的决定；律师还没定的也可以先起草，那几段系统会留空。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "3",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["doc_kind", "opponent"],
      properties: {
        doc_kind: { type: "string" },
        opponent: {
          type: "array",
          minItems: 1,
          maxItems: 60,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["claim"],
            properties: {
              claim: { type: "string" },
              document_version_id: { type: "string" },
              quote: { type: "string" },
              advice: { type: "string", enum: ["deny", "unknown"] },
              reason: { type: "string" },
              own_act: { type: "boolean" },
              proved_by_our_documents: { type: "boolean" },
              evidence: {
                type: "array",
                maxItems: 12,
                items: { type: "object", additionalProperties: false, properties: { document_version_id: { type: "string" }, quote: { type: "string" }, note: { type: "string" } } },
              },
            },
          },
        },
        ours: {
          type: "array",
          maxItems: 30,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["point"],
            properties: {
              point: { type: "string" },
              reason: { type: "string" },
              evidence: {
                type: "array",
                maxItems: 12,
                items: { type: "object", additionalProperties: false, properties: { document_version_id: { type: "string" }, quote: { type: "string" }, note: { type: "string" } } },
              },
            },
          },
        },
        procedural_hints: {
          type: "array",
          maxItems: 12,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["key", "note"],
            properties: {
              key: { type: "string", enum: ["jurisdiction", "arb_agreement", "limitation", "counterclaim", "add_party", "appraisal", "investigate", "witness", "preservation", "arb_validity", "arbitrator"] },
              note: { type: "string" },
            },
          },
        },
      },
    },
    invoke: (p, ctx) => issuesSubmit(ctx, p),
  },
  {
    name: "issues.get",
    title: "读取律师定下的回应方式",
    description:
      "读取本事项的争点清单与律师的决定：对方主张逐项的回应方式（承认、否认、部分承认及承认到哪里、不知情、律师未定）、程序性事项提不提、法庭归纳的焦点。起草答辩类文书前读取：只按律师的决定写；“部分承认”的只承认到 scope 写明的范围；“律师未定”的项照常在对应段落段首标〖回应 N〗，系统会留出占位。",
    sideEffect: "read",
    resource: "matter_work",
    version: "1",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    invoke: (_p, ctx) => issuesGet(ctx),
  },
  {
    name: "record.write_back",
    title: "把本次的指示、依据与理由记回事项",
    description:
      "任务结束前调用一次，把这次任务里以后还要用的四样写回事项记录——以后在这个事项里起草、修改的任务只看得到事项记录，看不到这次会话。四样都必填，某一样没有就写空数组 []，不要编。" +
      "instructions：律师对本案处理方式的要求（例如“维修迟延如实承认再解释”“不主动提时效”），lawyer_words 逐字抄律师在委托说明、填写、追问或作答里的原话，about 用几个字写明针对什么；只对这一次有效的格式、篇幅要求不写，材料里的话一律不能写。" +
      "authorities：这次文书实际采用的依据，法条写 law 与 article（系统在法规库里核过才保存，并自动取原文），外部检索到的类案写 case_no。" +
      "reasons：律师对对方第 no 项主张的回应说过理由、而争点页还没写理由的，lawyer_words 逐字抄。facts：这次新提交或新确认的事实编号（fact_id）。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["instructions", "authorities", "reasons", "facts"],
      properties: {
        instructions: { type: "array", maxItems: 20, items: { type: "object", additionalProperties: false, required: ["lawyer_words"], properties: { lawyer_words: { type: "string" }, about: { type: "string" } } } },
        authorities: { type: "array", maxItems: 40, items: { type: "object", additionalProperties: false, properties: { law: { type: "string" }, article: { type: "integer" }, case_no: { type: "string" } } } },
        reasons: { type: "array", maxItems: 60, items: { type: "object", additionalProperties: false, required: ["no", "lawyer_words"], properties: { no: { type: "integer" }, lawyer_words: { type: "string" } } } },
        facts: { type: "array", maxItems: 500, items: { type: "string" } },
      },
    },
    invoke: (p, ctx) => recordWriteBack(ctx, p),
  },
  {
    name: "rules.propose",
    title: "起草本事项的审查要点（草稿）",
    description:
      "从本所或客户的范本（标准合同、采购标准、往来定稿）整理审查要点：每条写条款（topic）、我方标准（standard）、可退让（fallback，可省略）、不可谈（red_line，可省略），按范本原文概括，不添加范本里没有的立场。" +
      "写 red_line 的条目必须同时给 red_line_quote：范本里写明这条底线的原句，逐字照抄（含“不得 / 必须 / 不接受 / 红线”这类字眼）；给不出原句的不要写 red_line——系统会逐字核对，核对不上的不可谈不写入。" +
      "只存为草稿交律师在事项概览“审查要点”里审定；律师启用之前，任何任务都不会按它审查。同一任务再次提交取代本任务上一份草稿。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "1",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "rules"],
      properties: {
        title: { type: "string" },
        rules: {
          type: "array",
          maxItems: 40,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["topic", "standard"],
            properties: { topic: { type: "string" }, standard: { type: "string" }, fallback: { type: "string" }, red_line: { type: "string" }, red_line_quote: { type: "string" } },
          },
        },
      },
    },
    invoke: (p, ctx) => rulesPropose(ctx, p),
  },
  {
    name: "outline.get",
    title: "读取律师确认的论点与依据",
    description:
      "读取本任务最新的论点提纲：status=proposed 表示律师还没确认（此时不要起草）；status=confirmed 时 confirmed_arguments 是确认版——只按它起草：律师删掉的论点不写，lawyer_edited=true 的论点按律师的写法，只引用留下的依据；lawyer_note 是律师的补充要求。",
    sideEffect: "read",
    resource: "matter_work",
    version: "1",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    invoke: (_p, ctx) => outlineGet(ctx),
  },
  {
    name: "facts.submit",
    title: "提交事实",
    description:
      "把从材料中整理出的事实逐条提交到事实时间线（kind：claimed 材料声称 / inferred 推论 / to_confirm 待确认；不能标为已确认——由律师确认）。quote 逐字摘自 document_version_id 对应材料，occurred_on 为 YYYY-MM-DD（可只到年或月），amount_yuan 为金额（元）。提交后发现某条的日期、陈述、金额或引文写错的（律师尚未确认），带它的 fact_id 再提交一次即更正（整条按新值覆盖）。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "2",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["facts"],
      properties: {
        facts: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["statement"],
            properties: {
              statement: { type: "string" },
              // 第 61 批：更正本任务已提交、律师尚未确认的那条事实
              fact_id: { type: "string" },
              kind: { type: "string", enum: ["claimed", "inferred", "to_confirm"] },
              occurred_on: { type: "string" },
              amount_yuan: { type: "number" },
              party: { type: "string" },
              document_version_id: { type: "string" },
              quote: { type: "string" },
            },
          },
        },
      },
    },
    invoke: (p, ctx) => factsSubmit(ctx, p),
  },
  {
    name: "facts.list",
    title: "读取事实",
    description: "读取本事项的事实时间线及律师确认状态；起草文书与汇报时只把 lawyer_status=confirmed 的事实写成确定陈述。",
    sideEffect: "read",
    resource: "matter_work",
    version: "1",
    inputSchema: { type: "object", additionalProperties: false, properties: { confirmed_only: { type: "boolean" } } },
    invoke: (p, ctx) => factsList(ctx, p),
  },
  {
    name: "xlsx.render_table",
    title: "生成表格（XLSX）",
    description:
      "按列生成 Excel 表格（证据目录、时间线、问题清单、计算明细等），登记为本任务的草稿成果交律师审阅；每个表 1–40 列、最多 5,000 行；单元格为文字或数字。生成后的局部修改（含交付前检查 quality_check 报出的问题）用 xlsx.edit_cells，不要整份重新生成。" +
      "computed（第 58 批）：加班费计算表不要自己抄数——写 { tool: \"calc.labor\", name: 工作表名, params: 与调用 calc.labor kind=overtime 相同的参数 }，内核按同一算法算出并写成带公式的工作表，排在 sheets 之后（只有计算表时 sheets 写空数组）。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "2",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "sheets"],
      properties: {
        title: { type: "string" },
        computed: {
          type: "array",
          maxItems: 4,
          items: { type: "object", additionalProperties: false, required: ["tool", "params"], properties: { tool: { type: "string", enum: ["calc.labor"] }, name: { type: "string" }, params: { type: "object" } } },
        },
        sheets: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name", "columns", "rows"],
            properties: {
              name: { type: "string" },
              columns: { type: "array", items: { type: "string" } },
              rows: { type: "array", items: { type: "array", items: {} } },
            },
          },
        },
      },
    },
    invoke: (p, ctx) => xlsxRenderTable(ctx, p),
  },
  {
    // V16 第 41 批真实走查（争点与证据分析）：5 张工作表、97 行的表格为改几处用语整份重出 4 次（每次 4～5 分钟），撞上 40 分钟时限
    name: "xlsx.edit_cells",
    title: "修改本任务的表格",
    description:
      "在本任务里你已用 xlsx.render_table 生成的表格上逐格修改（交付前检查 quality_check 报出的用语、内部编号，自查发现的金额、日期、遗漏的行等），几秒完成，登记为同名表格的新版本（旧版本保留）：" +
      "artifact_version_id 写 xlsx.render_table（或上一次本工具）返回的编号。edits 逐格改：sheet 工作表名、row 数据行号（从 1 起、不含表头，与 quality_check 里“××表格第 N 行”一致）、column 列名（逐字照抄表头）、value 新值（文字、数字，null 为清空）、row_key 这一行里能区分的几个字（通常抄这一行第一列的名称，如案件名；行号与它对不上的这一格退回，防止写错行，按复核意见或检查报的“第 N 行”改格子时必写）；" +
      "replace 把文字格子里的 find 逐字替换为 with（不含表头，find 至少 2 个字，可用 sheet 限定一张表，返回替换了几处）——同一个说法在许多格子里出现时用它一次改完；" +
      "delete_rows 删除行、append_rows 在表末追加行（每行按表头的列依次给值）；行号一律按这次修改前的表格。" +
      "只改要改的格子，不要为改几处整份重新生成；整体结构要变（增删列、重排工作表）才用 xlsx.render_table 重出。律师上传的 Excel 材料不能用本工具。" +
      "能定位的先写入（status=partial），定位不到的逐条退回原因，改正后用新编号只重交这几处；改好后返回新版本的 quality_check，检查通过后不要为润色再整份重出。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "3",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["artifact_version_id"],
      properties: {
        artifact_version_id: { type: "string" },
        // 第 61 批：事实更正后只让系统附的“事实对照”按更正后的事实重新生成
        refresh_facts: { type: "boolean" },
        edits: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["sheet", "row", "column", "value"],
            properties: {
              sheet: { type: "string" },
              row: { type: "integer" },
              column: { type: "string" },
              value: {},
              row_key: { type: "string" },
            },
          },
        },
        replace: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["find", "with"],
            properties: {
              find: { type: "string" },
              with: { type: "string" },
              sheet: { type: "string" },
            },
          },
        },
        append_rows: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["sheet", "rows"],
            properties: {
              sheet: { type: "string" },
              rows: { type: "array", items: { type: "array", items: {} } },
            },
          },
        },
        delete_rows: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["sheet", "rows"],
            properties: {
              sheet: { type: "string" },
              rows: { type: "array", items: { type: "integer" } },
            },
          },
        },
      },
    },
    invoke: (p, ctx) => xlsxEditCells(ctx, p),
  },
  // ─── 第 77 批（D-374～D-376）：专业数据库检索（天眼查、华宇元典；律所自有订阅时含北大法宝、威科先行） ───
  {
    name: "research.start",
    title: "专业数据库检索（发起）",
    description:
      "向专业数据库发起一次检索（经云端托管智能体调用官方数据插件，按次计费，每次须律师确认）。" +
      "企业核查（天眼查）：subjects 写企业或机构全称（或 18 位统一社会信用代码），checks 选检查项——缺省只选核心五项 profile、shareholders、litigation、enforcement、abnormal，其余按需逐项加；自然人不能作为查询主体。" +
      "法规与案例（华宇元典）：law_queries / case_queries 写一般性法律问题（不得含当事人名称、自然人姓名或代号）。返回任务编号；结果用 research.result 取。",
    sideEffect: "network",
    resource: "matter_work",
    version: "1",
    inputSchema: RESEARCH_START_SCHEMA,
    invoke: (p, ctx) => researchStart(ctx, p),
  },
  {
    name: "research.result",
    title: "专业数据库检索（取结果）",
    description:
      "取 research.start 发起的检索结果：运行中返回 running（wait_seconds 最多 50 秒，等到结束或超时）；完成后返回逐条记录（来源库、接口、查询时间、条目、引用格式）、未检出项与调用失败项。" +
      "记录是外部查询结果，不是已确认事实；“未检出”不等于“无风险”。",
    sideEffect: "read",
    resource: "matter_work",
    version: "1",
    inputSchema: RESEARCH_RESULT_SCHEMA,
    invoke: (p, ctx) => researchResult(ctx, p),
  },
  {
    name: "research.record_table",
    title: "外部数据库检索记录（表格）",
    description: "把一次已完成的专业数据库检索的全部记录（检索说明、逐条记录与原始文件摘要、分类明细、未检出、调用失败）写成“外部数据库检索记录”表格，登记为本任务的草稿成果；同一任务编号只生成一次。",
    sideEffect: "write_draft",
    resource: "matter_work",
    version: "1",
    inputSchema: RESEARCH_TABLE_SCHEMA,
    invoke: (p, ctx) => researchRecordTable(ctx, p),
  },
  // ─── 第 78 批（D-378）：律所自有订阅的专业数据库（北大法宝、威科先行官方 MCP，律师电脑经闸门直连） ───
  {
    name: "prodb.query",
    title: "专业数据库查询（本所订阅）",
    description: PRODB_QUERY_DESCRIPTION,
    sideEffect: "network",
    resource: "matter_work",
    version: "1",
    inputSchema: PRODB_QUERY_SCHEMA,
    invoke: (p, ctx) => prodbQuery(ctx, p),
  },
];

/** 内部文书引用了“事实 N”时文末要加的那一节（助手已写了同名节的不加）；对外文书与没有引用的返回 null。 */
function factSectionFor(ctx: InvokeCtx, p: { title?: unknown; sections?: unknown }): { section: ReturnType<typeof factSection> | null; note: string } | null {
  try {
    const sections = Array.isArray(p.sections) ? (p.sections as { heading?: unknown; paragraphs?: unknown; table?: { columns?: unknown[]; rows?: unknown[][] } }[]) : [];
    const text = sections
      .map((s) => [String(s?.heading ?? ""), ...(Array.isArray(s?.paragraphs) ? s.paragraphs.map(String) : []), ...(Array.isArray(s?.table?.rows) ? s.table!.rows!.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")).join("｜") : "")) : [])].join("\n"))
      .join("\n");
    const nos = factRefNos(text);
    if (nos.length === 0 || !isInternalDocument(String(p.title ?? ""))) return null;
    if (sections.some((s) => String(s?.heading ?? "").trim() === FACT_SHEET_NAME)) return { section: null, note: `文书里已有你写的“${FACT_SHEET_NAME}”一节，系统没有另加；请核对它列全了正文引用的 ${nos.length} 个事实序号` };
    const t = factTableRows({ db: ctx.db, tokens: ctx.tokens }, ctx.claims.mid!, nos);
    // 引用的序号在事实清单里一个都对不上：不附空的对照，只告诉助手改正引用
    if (t.rows.length === 0) return { section: null, note: unknownFactNote(t.unknown) };
    return { section: factSection(t.rows, t.omitted), note: `正文引用了 ${nos.length} 个事实序号，系统已在文末自动加了一节“${FACT_SHEET_NAME}”（序号、事实陈述、发生日期、来源材料、是否已确认），读者离开产品也能对上——不要再手工写一节；之后用 docx.edit_draft 改文书时这一节会随引用自动更新${t.unknown.length > 0 ? `。${unknownFactNote(t.unknown)}` : ""}` };
  } catch {
    return null;
  }
}

/**
 * 文书的交付前检查（第 35 批）：法条按事项的分析截止日（缺省今天）离线核验；检查本身出错不影响文书生成（返回 null）。
 */
function deliverableQualityFor(ctx: InvokeCtx, p: { title?: unknown; sections?: unknown }, storageUri: string): DeliverableCheck | null {
  try {
    const kd = ctx.claims.mid ? ctx.db.get<{ key_dates: string | null }>(`SELECT key_dates FROM matters WHERE matter_id = ?`, [ctx.claims.mid])?.key_dates : null;
    let asOf = localToday();
    try {
      const v = kd ? JSON.parse(kd)?.analysis_as_of : null;
      if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) asOf = v;
    } catch {}
    const sections = Array.isArray(p.sections) ? (p.sections as any[]) : [];
    // V32：律师作为材料导入了官方文本的规范，库外也照常写条号（交付前检查不报“库外不写条号”）
    const materialTitles = ctx.claims.mid ? ctx.db.all<{ filename: string }>(`SELECT filename FROM document_versions WHERE matter_id = ? AND quarantined_at IS NULL`, [ctx.claims.mid]).map((r) => r.filename) : [];
    // 第 61 批（D-258）：案号对本事项材料溯源
    const caseIndex = ctx.claims?.mid ? materialCaseIndex(ctx.db, ctx.claims.mid, ctx.claims.rid ?? null) : undefined;
    return checkDeliverable(String(p.title ?? ""), sections, { lawdb: ctx.lawdb, asOf, docx: ctx.blobs.read(storageUri), materialTitles, ...(caseIndex ? { caseIndex } : {}) });
  } catch {
    return null;
  }
}

/** 文书标题取作文件名：去掉文件系统不认的字符。 */
const fileTitle = (t: unknown): string => String(t ?? "文书").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim().slice(0, 60) || "文书";

export function findTool(name: string): ToolDef | undefined {
  return TOOLS.find((t) => t.name === name);
}

/** 法律工具清单（MCP 服务名 legal；引擎看到的名字为 mcp__legal__<name>）。 */
export const LEGAL_MCP_SERVER = "legal";

let lockState: { lock: ToolLock | null; registry: ManifestRegistry; problems: Map<string, string>; error: string | null } | null = null;

/**
 * 设定（或重设）验签后的工具清单锁文件（内核启动时以配置路径与内容签名公钥调用）。
 * 锁文件不可用时清单为空：任何法律工具都不暴露、不可调用（失败关闭）。
 */
export function setLegalToolLock(file: string | null, signerPub: string): void {
  let lock: ToolLock | null = null;
  let error: string | null = null;
  try {
    if (!file) throw new Error("未配置工具清单锁文件");
    lock = loadSignedToolLock(file, signerPub);
  } catch (e) {
    error = (e as Error).message;
    slog.event("TOOLS_LOCK_UNAVAILABLE", errFields(e));
  }
  const problems = verifyToolsAgainstLock(lock, TOOLS);
  for (const [name] of problems) if (lock) slog.event("TOOLS_TOOL_HIDDEN", { tool: /^[a-z][a-z0-9_.-]{0,47}$/.test(name) ? name : "unnamed" });
  lockState = { lock, registry: lock ? registryFromLock(lock) : new ManifestRegistry([]), problems, error };
}

/** 开发与测试默认：仓库内签名产物 + 开发内容签名公钥（生产由内核以配置路径显式设定）。 */
function defaultLockState(): NonNullable<typeof lockState> {
  if (!lockState) {
    let here: string | null = null;
    try {
      here = dirname(fileURLToPath(import.meta.url));
    } catch {
      here = typeof __dirname !== "undefined" ? __dirname : null;
    }
    const candidates = [
      process.env.ZR_TOOL_MANIFEST_FILE,
      here ? join(here, "..", "..", "..", "..", "content", "tool-manifest", "dist", "tool-manifest.lock.json") : undefined,
      here ? join(here, "tool-manifest", "tool-manifest.lock.json") : undefined,
    ].filter((p): p is string => !!p);
    const file = candidates.find((p) => existsSync(p)) ?? null;
    let pub = process.env.ZR_LAWDB_SIGNER_PUB ?? "";
    if (!pub && here) {
      const pubFile = [join(here, "..", "..", "..", "..", "content", "keys", "content-signing-dev.pub.json"), join(here, "lawdb", "content-signing.pub.json")].find((p) => existsSync(p));
      if (pubFile) pub = (JSON.parse(readFileSync(pubFile, "utf8")) as { publicKeyPem?: string }).publicKeyPem ?? "";
    }
    setLegalToolLock(file, pub);
  }
  return lockState!;
}

/** 工具清单注册表（来自验签后的锁文件；与实现不一致的工具已剔除）。 */
export function legalToolManifests(): ManifestRegistry {
  const st = defaultLockState();
  return new ManifestRegistry(st.registry.list().filter((m) => !st.problems.has(m.name)));
}

/** 不得暴露的工具（实现与锁文件不一致、锁文件未登记、锁文件不可用）。 */
export function legalToolLockProblems(): ReadonlyMap<string, string> {
  return defaultLockState().problems;
}

export function manifestFor(name: string): ToolManifest | undefined {
  return legalToolManifests().list().find((m) => m.name === name);
}

/** 进程内直接调用（确定性工作流）；MCP 端点见 ../local-server.ts。 */
export async function invokeTool(name: string, params: unknown, ctx: InvokeCtx): Promise<unknown> {
  const tool = findTool(name);
  if (!tool) throw new DomainError("not_found", `工具 ${name} 不存在`, 404);
  validateParams(tool.inputSchema, params ?? {});
  const out = await tool.invoke(params, ctx);
  rememberCalcResult(name, ctx, out);
  return out;
}

/**
 * 确定性计算工具的结果（第 58 批，复核 C4）：整单金额勾稽只认最新计算表与材料里的数，诉讼费、单段利息、劳动补偿这几个工具不出表，
 * 文书里引用它们算出的数被当成“找不到出处”（V31 案情分析一单 6 个正确金额被标必须改）。工具结果按任务记在本进程内存里，
 * 勾稽时并入出处；只记数字结构，进程重启后丢失（只影响误报，不影响漏报）。
 */
const CALC_RESULT_TOOLS = new Set(["calc.court_fee", "calc.interest", "calc.labor", "calc.ledger", "calc.litigation_budget"]);
const CALC_RESULTS = new Map<string, string[]>();
function rememberCalcResult(name: string, ctx: InvokeCtx, out: unknown): void {
  const rid = typeof ctx.claims?.rid === "string" ? ctx.claims.rid : null;
  if (!rid || !CALC_RESULT_TOOLS.has(name)) return;
  try {
    const list = CALC_RESULTS.get(rid) ?? [];
    if (list.length < 60) list.push(JSON.stringify(out).slice(0, 40_000));
    CALC_RESULTS.set(rid, list);
    if (CALC_RESULTS.size > 200) CALC_RESULTS.delete(CALC_RESULTS.keys().next().value!);
    // V55：数值按事项留底，重启之后签发页仍能认出哪些数算过
    if (typeof ctx.claims?.mid === "string") saveCalcResult(ctx.db, { matterId: ctx.claims.mid, runId: rid, tool: name }, out);
  } catch {
    // 结果序列化失败不影响工具本身
  }
}
/** 本任务调用确定性计算工具得到的结果（JSON 文字，供金额勾稽当出处）。 */
export function calcResultTexts(runIds: readonly string[]): string[] {
  return runIds.flatMap((r) => CALC_RESULTS.get(r) ?? []);
}

/** 简易 JSON Schema 校验（v0：type/required/properties/additionalProperties/enum/const/minimum/pattern）。 */
export function validateParams(schema: Record<string, any>, params: any, path = "params"): void {
  if (schema.type === "object") {
    if (typeof params !== "object" || params === null || Array.isArray(params)) {
      throw new DomainError("validation", `${path} 须为对象`, 422);
    }
    for (const req of schema.required ?? []) {
      if (!(req in params)) throw new DomainError("validation", `${path}.${req} 缺失`, 422);
    }
    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties ?? {}));
      for (const k of Object.keys(params)) {
        if (!allowed.has(k)) throw new DomainError("validation", `${path}.${k} 不在 schema 允许范围`, 422);
      }
    }
    for (const [k, sub] of Object.entries(schema.properties ?? {})) {
      if (k in params) validateParams(sub as Record<string, any>, params[k], `${path}.${k}`);
    }
    return;
  }
  if (schema.oneOf) {
    const errors: string[] = [];
    for (const sub of schema.oneOf) {
      try {
        validateParams(sub, params, path);
        return;
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    throw new DomainError("validation", `${path} 不匹配任一允许形态: ${errors.join("; ")}`, 422);
  }
  if (schema.const !== undefined && params !== schema.const) {
    throw new DomainError("validation", `${path} 须为常量 ${JSON.stringify(schema.const)}`, 422);
  }
  if (schema.enum && !schema.enum.includes(params)) {
    throw new DomainError("validation", `${path} 须为 ${schema.enum.join("/")}`, 422);
  }
  switch (schema.type) {
    case "string":
      if (typeof params !== "string") throw new DomainError("validation", `${path} 须为字符串`, 422);
      if (schema.pattern && !new RegExp(schema.pattern).test(params)) throw new DomainError("validation", `${path} 格式不符`, 422);
      break;
    case "integer":
      if (!Number.isInteger(params)) throw new DomainError("validation", `${path} 须为整数`, 422);
      if (schema.minimum !== undefined && params < schema.minimum) throw new DomainError("validation", `${path} 小于下限`, 422);
      break;
    case "number":
      if (typeof params !== "number" || !Number.isFinite(params)) throw new DomainError("validation", `${path} 须为数字`, 422);
      if (schema.minimum !== undefined && params < schema.minimum) throw new DomainError("validation", `${path} 小于下限`, 422);
      break;
    case "array":
      if (!Array.isArray(params)) throw new DomainError("validation", `${path} 须为数组`, 422);
      if (schema.items) for (let i = 0; i < params.length; i++) validateParams(schema.items, params[i], `${path}[${i}]`);
      break;
    default:
      break;
  }
}

/**
 * 交付前检查（第 35 批）：docx.render_report 生成文书后，按文书文字做一次确定性检查（不调用模型），结果随工具返回给助手，
 * 让它在同一任务里改正后重新生成——此前文书工具只核对表格格数，正文里的问题要等律师自己读出来。
 *
 * 真实走查依据：N1 股权转让协议正文出现“著作权登记在转让方一 personal名下”；第 34 批律师验收指出交付件里有“amount_yuan”
 * “返回正文为演示数据”“未经金额工具复算”等工具用语；起草、修订后的条款编号与互引要靠律师逐条核对。
 *
 * 只报能确定的问题（宁可漏报不误报），每条给出位置、原文片段与改法；纯函数（法规核验经传入的法规库离线完成）。
 */
import { REPEALED_REASON_PREFIX, UNKNOWN_SOURCE_REASON } from "./artifact-citations.ts";
import { UNKNOWN_SOURCE_FIX } from "../tools/tools/citations.ts";
import { blocksOfSections, equationIssues } from "./amount-check.ts";
import type { Lawdb } from "@zr-legal/lawdb";
import { isCourtFiling, isPartyDocument, isSignMarker } from "@zr-legal/docx-engine";
import { cnToInt } from "../tools/tools/cn-numerals.ts";
import { checkArtifactCitations } from "./artifact-citations.ts";
import { termIssues } from "./term-check.ts";
import { REPEAT_FIX, repeatIssues } from "./repeat-check.ts";
import { CASE_NOT_IN_MATERIALS_FIX, CASE_PLACEHOLDER_FIX, CASE_QUOTE_FIX, COURT_QUOTE_FIX, QUOTE_COLUMN_FIX, caseProvenance, caseQuoteIssues, courtQuoteIssues, placeholderCaseRefs, quoteColumnIssues, type CaseIndex } from "./case-provenance.ts";
import { topicArticleIssues } from "./topic-article.ts";
import { claimsConsistencyIssues, type ClaimsIssue } from "./claims-consistency.ts";
import { preservationAmountIssues } from "./preservation-check.ts";

export interface DeliverableSection {
  heading?: string;
  /** 节标题层级（V18 首轮 B11，docx.render_report 的 level）：1 或缺省为大节，2 小节，3 再下一层。 */
  level?: number;
  paragraphs?: string[];
  table?: { columns?: unknown[]; rows?: unknown[][] } | null;
}

export type DeliverableIssueKind = "internal_term" | "foreign_word" | "markdown" | "numbering" | "cross_ref" | "amount_words" | "citation" | "table_sum" | "note_to_lawyer" | "equation" | "term" | "prediction" | "repeat" | "claims";

export interface DeliverableIssue {
  kind: DeliverableIssueKind;
  /** 位置：节标题或“第 n 节第 m 段”“表格第 r 行”。 */
  where: string;
  /** 原文片段（至多 60 字）。 */
  text: string;
  /** 怎么改（一句话）。 */
  fix: string;
}

export interface DeliverableCheck {
  ok: boolean;
  /** 占位计数：律师复核时要逐个处理的“【待填】【待确认】【待定】”。 */
  placeholders: { 待填: number; 待确认: number; 待定: number };
  issues: DeliverableIssue[];
  note: string;
}

interface Para {
  where: string;
  text: string;
  /** 所在节的序号（从 0 起）与节标题。 */
  section: number;
  heading: string;
  /** 表格行：各列的表头与单元格（text 是用“ | ”连起来的整行）。 */
  columns?: string[];
  cells?: string[];
}

const MAX_ISSUES = 30;

/**
 * 产品界面上的对象名（V18 首轮 B1）：审查工作台、任务页、开始面板（界面专名，单独出现即报）；“风险卡”后跟序号或“序号 / 编号”，
 * 或前面是“提交 / 对应 / 用于 / 见”（“已提交 10 张风险卡”“对应风险卡”）；
 * “工作台”后跟界面动作（逐项接受、处理卡、生成修订稿）；“事实时间线”前后是界面动作（到 / 在 / 提交到……确认）。导出给单元测试。
 */
export const UI_TERM_RE = /审查工作台|任务页|开始面板|风险卡\s*(?:序号|编号|第?\s*\d{1,3}(?![\d年月日号元万%．.]))|(?:提交|对应|用于|见|在|于)(?:了)?\s*(?:\d{1,3}\s*张\s*)?(?:工作台(?:的)?)?风险卡|工作台(?:中|里|上)?(?:逐(?:项|张|条|卡)(?:接受|处理|确认)|(?:处理|接受)[^。；\n]{0,6}卡|生成(?:修订稿|清洁稿))|可在工作台生成|(?:到|在|进入|(?:未|另行)?提交(?:到|至)?)\s*事实时间线|(?<![《〈])事实时间线(?:中|里|上)?(?:逐条)?(?:确认|查看|核对)|(?<![《〈])事实时间线(?:中|里|上)?(?:原|尚|目前|暂|现)?(?:无|没有|未有)(?:经)?律师(?:确认|核对)/g;

/** 工具名、内部编号、工具参数名与系统用语：不该出现在给律师、客户或法院的文书里。 */
const INTERNAL_PATTERNS: { re: RegExp; fix: string; status?: true }[] = [
  { re: /mcp__legal__\w+/g, fix: "删去工具名，改用律师的说法" },
  { re: /\b(?:riskcards|facts|outline|materials|citations|law|calc|docx|xlsx|table|rules)[._](?:submit|list|get|search|get_version|get_article|verify|interest|deadline|labor|court_fee|render_report|render_table|revise|read_excerpt|fill|propose)\b/g, fix: "删去工具名，改用律师的说法（如“经法规库核验”“经计算复核”）" },
  // V14 第 39 批：前缀补全到 domain/ids.ts 的全部编号（代理词附表 D 整列是事实编号 fct_…）
  { re: /\b(?:docv|psv|artv|art|run|mat|est|approval|usr|ten|pv|mem|anc|lsv|tplv|att|top|rev|apr|dlv|usg|egr|qac|qam|rkc|fct|otl|rtb|rtc|tdo|cbt|rrs|ftp)_[0-9a-f][0-9a-f-]{5,}/g, fix: "删去内部编号，用文件名、条款号或事实本身称呼" },
  // 案件进展汇报（同批评分）：给客户管理层的正文里是“快照002”“材料记载，待核实”
  { re: /快照\s*\d{2,}|材料记载[，,]\s*待核实/g, fix: "改用律师的说法：写材料名称，未核实的写“材料显示……，尚待核实”" },
  { re: /\b[a-z]{2,}(?:_[a-z]{2,})+\b/g, fix: "删去工具参数名（如 amount_yuan），改写成中文说明" },
  // V55 第三轮真实复验（m38）：意见书分几次写入，删掉“续一、续二”小标题后剩下“本部分重点为付款违约、服务水平……”孤零零接在上一条意见末尾
  { re: /^本(?:部分|节|段)(?:重点|主要)?(?:为|是|处理|涉及)[^。；]{4,80}[。；]?$/gm, fix: "删去这句：它是分几次写入时的导语，读者看不出“本部分”指哪里" },
  // V55 第三轮（m07）：起草时的段首标记编号进了核对清单（“答辩状回应15之后”“见回应12”），文书里没有这套编号
  { re: /(?:答辩状|代理词|正文|见|在)\s*[“〖]?回应\s*\d{1,3}(?!\s*(?:\d|项|条|次|日|天|月|年|个|份|元|点))/g, fix: "文书里看不到这个编号：指位置时写小标题和那一段开头几个字" },
  // V55 第三轮（m25 连续两轮）：复算表用语进了答辩书——“除以12复现”“可以按……复现”“其算术本身一致”
  { re: /(?:除以|乘以|[×÷]|可以?按|可用)[^。；\n]{0,80}?复现|算术本身一致/g, fix: "改用律师的说法：“该数额系以……合计除以十二得出”，不写“复现”“算术本身一致”" },
  // V55 第四轮（m25）：起草思路写进了答辩书——“答辩亦不以此另作抗辩”“答辩按剔除加班费的口径作备位计算”“算术与工资台账一致”
  { re: /(?:答辩|本(?:答辩|文|代理意见)|正文)(?:亦|也|均|仍)?(?:不以此|按[^。；，]{2,24}口径)[^。；]{0,12}(?:抗辩|计算|处理)|作备位计算|备位(?:复核|计算|口径|赔偿金|金额)|(?<![母子分总集团市])(?:按|采用|以)公司口径|算术(?:上)?(?:与|同)[^。；]{2,12}一致/g, fix: "删去讲“答辩怎么写”的话，直接写给仲裁庭或法庭的意见：“即使……，也应按……计算，为……元”；不以某点抗辩的，不写出来" },
  { re: /(?:本所|本公司|系统)?工作底线|必查项(?:目)?/g, fix: "这是做事的内部说法：依据栏写条文或材料，正文直接写事项（如“违约金、解除、争议解决三项”）" },
  { re: /演示数据|演示库|演示法规|SKILL\.md|rubric|quality=ok/gi, fix: "删去系统内部用语" },
  { re: /检索命中|命中词|(?:并非|不是|排除|属于?)误报/g, fix: "删去检查过程的说法，只写核对结论（条款怎么写的、有没有问题）" },
  // 第 76 批 L 回归（审合同三卡的意见书都有）：方法里的内部叫法“本所覆盖层”、材料的“文本快照”进了给客户法务看的意见书
  // 第三轮评分（L-cr3、L-cr6）：方法改写前的说法也有“无适用的特别覆盖规则”“本次未适用本所覆盖规则”
  { re: /本所覆盖层|覆盖层|(?:本所|特别|特殊|适用的?)覆盖规则|(?:文本|材料)快照/g, fix: "改用律师的说法：本所的审查规则写“本所审查规则”（没有适用的不写）；材料写材料名称，不写“快照”" },
  // 第 57 批全量验收：任务提示里【开工前已知】的份数、条数被写进庭审提纲与研究备忘录（“本次指定材料为 0 份”“本事项现有律师确认事实 0 条”）；
  // 引用核验的内部结论进了备忘录（“来源与适用版本已核，条文原文已对照”逐段挂）
  { re: /本次指定(?:的)?材料(?:为|共)?\s*\d+\s*份|(?:本事项)?(?:现有)?(?:律师)?已?确认(?:的)?事实(?:为|共)?\s*(?:\d+\s*条|零)|待确认(?:的)?事实(?:为|共)?\s*\d+\s*条/g, fix: "删去这句：份数、条数是系统给你安排工作用的信息，不是案情；要说明事实尚未经律师确认的，直接写“以下事实出自材料，尚待确认”" },
  // 第 57 批全量验收（尽调清单、接案记录、交割清单、企业法务审核）：界面动作、系统状态与方法里的填表指令进了成果
  { re: /需补勾|补勾后|律师导入的|代号按(?:材料|原文|原件)(?:原样)?保留|系统未做冲突判断|条文正文未采集|[（(][^（）()]{0,12}必填[）)]|工具结果|卡的类型|判断依据来源/g, fix: "改用律师的说法或删去：材料没有提供的写“尚未提供”，系统状态、界面操作与填表说明不写进文件（需要律师做什么，写在最终答复里）" },
  // 第 58 批（根因复盘，法律意见书、尽调）：正式文书回避写代号，把签字人写成“同一自然人”、关键主体写成角色称呼，读者对不上是谁
  // 第 58 批（庭审提纲）：解释代号的话（“受托方住所为原告同一代号地址的3幢”）——还原后读者看到的是“同一代号地址”
  { re: /同一代号|代号地址|代号相同|相同代号|代号一致的(?:地址|主体|人)/g, fix: "直接写出地址或主体（照抄代号，导出时系统还原为原文），用“与原告住所为同一门牌”这类说法表达关系，不提“代号”" },
  { re: /同一自然人|该自然人|某自然人|上述自然人/g, fix: "直接写这个人的姓名（材料里是代号的照抄代号，导出时系统还原为真名），不用“同一自然人”“该自然人”指代" },
  // 第 58 批（C6）：方法正文原先要求逐处标的计算与核验状态（尽调报告 15 处“手工计算，请复核”、解除前评估“以下均为工具计算”“未读取范围不存在”、争点矩阵每格“基于未确认事实”）
  { re: /工具计算|(?:以下|上述|均为|均系|系由?)工具(?:计算|算出|核算)|手工计算[，,、]?\s*请复核|未(?:能)?读取(?:的)?范围|基于未确认事实[：:]?/g, fix: "删去这类计算与核验状态的标注：交付件里写出算式与口径即可；人工核算的数、没有读到的页，在最终答复里列明请律师复核；事实未经确认的，在“事实状态”一列或说明里写一次" },
  { re: /来源与适用版本已核|(?:条文)?(?:来源|原文)[、与和及](?:适用)?版本(?:及原文)?已核(?:验)?|(?:均)?已核对原文(?:并核验(?:适用)?版本)?|(?:条文)?原文已对照|已逐条对照原文|按固定对照组|条文内容支持(?:上述|本)/g, fix: "改用律师的说法：需要说明核验情况的，在引用处写“原文已核”或在文末统一说明一次，不要逐段挂核验状态" , status: true },
  { re: /(?:金额|计算|法律|文书|表格|检索|修订|费用|期限|期间|利息|测算|核验|法条)工具|由计算功能(?:核算|计算|算出)/g, fix: "改用律师的说法（如“经核算”“经法规库核验”）" },
  // 隐私代号的说明是写给助手的（V14 第 39 批独立评分：争点矩阵里出现“称呼与全名代号按任务说明通常指同一人”）
  // 上诉状核对清单（同批评分）：“住所代号、统一社会信用代码代号”“依据：律师任务说明；”
  // 法规研究备忘录（同批评分）：“已核验且支持命题”37 处、“任务事实”“任务给定的”——引用核验的内部结论与写给助手的说法
  // V16 第 41 批真实任务：原先的改法写“依据写材料名或律师的指示”，助手据此把内部的称呼合并说明改成“两个称呼按律师指示视为同一人”、
  // 把“律师任务说明”统一改成“律师的指示载明”——律师没有作过这些指示。改法只叫删掉这句话本身，不给“换个出处”的引导
  { re: /已核验且支持命题|支持命题|任务(?:事实|给定|所给|材料)/g, fix: "改用律师的说法：引用写“原文已核”；事实写明出自哪份材料（如“《对账确认函》载明”），出处拿不准的不要替它找一个来源，在最终答复里列为待核实" },
  // 第 42 批：出文书、出表格时系统已把独立成段的质量说明删掉（scrubQualityLine）；这里报的是嵌在句子里、删了句子不通的
  { re: /未经本所质量验收|通用辅助(?:审查)?\s*[·•・]|草稿\s*[·•・]?\s*待律师复核/g, fix: "删去这句质量说明并把句子改通（质量说明只写在最终答复末尾，交付文件里不写；文件已由系统标为草稿）" },
  // V18 首轮 B1：产品界面上的对象名进了成果（意见书“律师在审查工作台逐项接受……”“风险卡 12”，案卷整理“未提交事实时间线”）。
  // 来源是方法自己的输出规格，已改；这里兜底。只认界面专名与“界面名 + 界面动作”的组合：合同条文里单独的“工作台”（“乙方提供运维工作台”）、
  // 文件名《事实时间线》不报
  // 第 76 批第四轮重跑评分：答辩书标题“仅认可截至分析日已到期的9月部分”（m25-L-2）；意见书“未发现识别不全提示”“法律依据不存在核验拦截”（L-cr4）——
  // 计算与材料、引用核验工具结果里的说法。“分析截止日”是规章制度审查意见等方法规定的前提项，不报
  { re: /分析日(?!期)|识别不全提示|核验拦截/g, fix: "改用律师的说法：写具体日期（如“截至2026年11月9日”），不写“分析日”；材料识别、引用核验的情况写进给律师的最终答复，文书里不写工具结果的说法" },
  // 第 78 批盲评 T1 第四轮：审合同把卡片锚点重新定位的过程写进意见书与问题清单（“本项以重新定位后的同项意见为准，原未定位条目不重复计入”）
  { re: /重新定位(?:后)?的?(?:同项)?(?:意见|条目|问题|卡)|原未定位|未定位(?:的)?(?:条目|意见|问题|卡)/g, fix: "删去这句处理过程的说明：文件里每个问题只写一次；锚点怎么重新定位、哪一项合并了，写在给律师的最终答复里" },
  // 第 79 批盲评 T2 r10（D-400）：尽调发现表“披露勾稽”页留了修改过程（“原稿漏算行2，与材料不一致，现已更正”）；
  // 只认“原稿 / 上一稿 / 上一版”这类指草稿本身的说法——“工商登记现已更正”是事实，不报
  { re: /(?:原稿|前稿|初稿|上一?稿|上一?版本?)(?:中|里)?[^。；\n]{0,30}?(?:现已|已经?|业已)(?:更正|改正|修正|补正|补入|删除|删去|调整)|(?:原稿|前稿|上一稿|上一版本?)(?:中|里)?(?:漏(?:算|列|写|计)|误(?:算|列|写|计))/g, fix: "删去这句修改过程的说明：交付文件只写现在的结论；哪里改过、为什么改，写在给律师的最终答复里" },
  // 同批：报告与发现表多处“9,941,513.13559633元”——计算器原始浮点直接抄进文书。元保留到分，万元最多四位小数
  { re: /\d(?:[\d,，]*\d)?\.\d{3,}\s*元|\d(?:[\d,，]*\d)?\.\d{5,}\s*万元/g, fix: "金额保留到分（元两位小数；万元最多四位小数）：照计算结果四舍五入后写，同一金额在报告、表格、答复里写法一致" },
  // 第 78 批盲评 T2 第五轮：尽调报告第十一、十二节留了“内置法规库未收录”“外部检索有记录、未检出及调用失败均为 0 项”“固定对照组”
  { re: /内置法规库|法规库未收录|(?:有记录|未检出)[、及和]*(?:未检出|调用失败)[^。；]{0,6}均为\s*0\s*项|调用失败均为|固定对照组/g, fix: "改用律师的说法：查不到原文的规定在引用处写“（原文待核）”；检索统计与核对方法只写在给律师的最终答复里，不写进文件" },
  { re: UI_TERM_RE, fix: "改用律师的说法（问题序号、事实清单）：文件里不写产品界面上的名称；修订稿怎么生成、下一步在哪里处理，写在给律师的答复里，不写进文件" },
  // 第 76 批第四轮重跑 m08：核对清单“任务说明亦采用该日”没报（同表“任务说明；”报了）——补“亦 / 也 / 同样 / 采用 / 记载 / 显示”
  { re: /(?:称呼|全名|姓名|自然人|当事人|住所|地址|信用代码|证件号?|身份证号?|账号|电话|手机号?|联系方式)(?:与全名|和全名)?代号|代号(?:说明|一致|不一致|对应|形态|原样)|原样保留代号|(?:买方|卖方|甲方|乙方|人员|员工|签字人|签字栏)[^。；，,]{0,4}代号|代号照(?:材料|原样)|照材料保留代号|其余代号|不另作代号|按任务说明|(?:律师|本次|原)任务说明|任务说明(?:中|里|亦|也|同样|采用|记载|显示|所载|载明|所述|所列|所给|提供|指定|写明|列明|要求|[；;，,。:：]|$)|本机(?:离线)?法规库|开工前已知|任务信息|任务金额|任务口径|解析文本|已按(?:独立)?复核(?:意见)?(?:调整|修改|改正)/g, fix: "删去这句关于代号、任务说明的话本身（导出时系统还原真名，不需要解释）：正文直接写当事人的名称或称呼；确有依据的写材料名称；律师没有说过的，不得写成“律师指示”“律师确认”“律师的说明载明”。两个称呼是否同一人、材料里没有写明的，不下结论，在最终答复里请律师核实" },
];

/**
 * 质量说明（第 42 批）：“通用辅助 · 未经本所质量验收”“草稿 · 待律师复核”只写在给律师的最终答复末尾，任何交付文件里都不写（工作准则第 10 条）。
 *
 * 这条规则在工作准则与 18 个方法里各写了一遍，V16 第二轮全新发起的 57 张卡仍有 23 张、27 份最终成果带着这一行（核对清单第一行、
 * “说明”页、意见书首段）。能确定判断、又不涉及取舍的事不再交给助手自觉：出文书、出表格时由内核直接删掉，并在工具结果里告诉助手已删。
 *
 * 只删“独立成段”的说明——整段、整格，或用“·｜；。”隔开的一截只有这几个词（前面可带“说明：”“质量说明：”一类标签）。
 * 嵌在句子里的（“本方案为草稿 · 待律师复核；不预测……”）删了句子就不通，不动，由交付前检查报出让助手改写。纯函数。
 */
const QUALITY_TOKEN = String.raw`(?:通用辅助(?:审查)?|未经本所质量验收|草稿\s*[·•・]?\s*待律师复核)`;
const QUALITY_ONLY_RE = new RegExp(String.raw`^\s*(?:(?:质量|文稿|草稿|档位|试用)?(?:说明|状态|档位|提示)\s*[:：]\s*)?${QUALITY_TOKEN}(?:[\s,，、]*${QUALITY_TOKEN})*\s*$`);
const QUALITY_ANY_RE = new RegExp(String.raw`未经本所质量验收|通用辅助(?:审查)?\s*[·•・]|草稿\s*[·•・]\s*待律师复核|草稿待律师复核`);
const QUALITY_SPLIT_RE = /(\s*[·•・|｜；;。]\s*)/;

export function scrubQualityLine(text: string): { text: string; removed: number } {
  const src = String(text ?? "");
  if (!QUALITY_ANY_RE.test(src)) return { text: src, removed: 0 };
  let removed = 0;
  const lines = src.split("\n").map((line) => {
    if (!QUALITY_ANY_RE.test(line)) return line;
    // “草稿 · 待律师复核”自己带着分隔号：先换成占位再切段
    const held: string[] = [];
    const parts = line.replace(/草稿\s*[·•・]\s*待律师复核/g, (m) => `\u0001${held.push(m) - 1}\u0002`).split(QUALITY_SPLIT_RE);
    const restore = (s: string) => s.replace(/\u0001(\d+)\u0002/g, (_, i) => held[Number(i)]!);
    const kept: { seg: string; sep: string }[] = [];
    let hit = 0;
    for (let i = 0; i < parts.length; i += 2) {
      const seg = restore(parts[i] ?? "");
      const sep = parts[i + 1] ?? "";
      if (QUALITY_ONLY_RE.test(seg)) {
        hit += 1;
        // 删掉这一截和它后面的分隔号；它是最后一截时，改删前面那个分隔号（“内部工作稿 · 通用辅助 · 未经本所质量验收”→“内部工作稿”）
        if (i + 2 >= parts.length && kept.length > 0) kept[kept.length - 1]!.sep = /。\s*$/.test(kept[kept.length - 1]!.sep) ? kept[kept.length - 1]!.sep : "";
        continue;
      }
      kept.push({ seg, sep });
    }
    if (hit === 0) return line;
    // 按处数计：一行里连写的几个词算一处
    removed += 1;
    return kept.map((k) => k.seg + k.sep).join("").trim();
  });
  if (removed === 0) return { text: src, removed: 0 };
  // 整行删空的不留空行（原来就有的空行照旧）
  const srcLines = src.split("\n");
  return { text: lines.filter((l, i) => l.trim() !== "" || srcLines[i]!.trim() === "").join("\n"), removed };
}

/** 一行表格在删掉质量说明后是否只剩标签：只剩序号、“说明 / 质量说明 / 文稿状态 / 档位”一类行名，或全空。 */
function onlyLabelLeft(cells: readonly unknown[]): boolean {
  const rest = cells.map((c) => String(c ?? "").trim()).filter((c) => c !== "");
  return rest.every((c) => /^\d{1,3}$/.test(c) || /^(?:质量|文稿|草稿|档位|试用)?(?:说明|状态|档位|提示)$/.test(c));
}

/**
 * 把文书各节（段落与节内表格）里的质量说明删掉：段落删空的整段去掉；表格行里说明所在的格删空后只剩行名或序号的整行去掉，
 * 其余只清空那一格；表头不删行。返回新的节数组（没有改动时返回原数组）与删掉的处数。纯函数。
 */
export function scrubQualitySections<T extends DeliverableSection>(sections: readonly T[]): { sections: T[]; removed: number } {
  let removed = 0;
  const out = sections.map((s) => {
    if (!s || typeof s !== "object") return s;
    let changed = false;
    const heading = typeof s.heading === "string" ? scrubQualityLine(s.heading) : null;
    const paragraphs = Array.isArray(s.paragraphs)
      ? s.paragraphs.flatMap((p) => {
          if (typeof p !== "string") return [p];
          const r = scrubQualityLine(p);
          if (r.removed === 0) return [p];
          removed += r.removed;
          changed = true;
          return r.text.trim() === "" ? [] : [r.text];
        })
      : s.paragraphs;
    let table = s.table;
    if (table && Array.isArray(table.rows)) {
      const t = scrubQualityRows(table.rows as unknown[][]);
      const cols = Array.isArray(table.columns) ? scrubQualityRows([table.columns as unknown[]], true) : null;
      if (t.removed + (cols?.removed ?? 0) > 0) {
        removed += t.removed + (cols?.removed ?? 0);
        changed = true;
        table = { ...table, rows: t.rows, ...(cols ? { columns: cols.rows[0] } : {}) };
      }
    }
    if (heading && heading.removed > 0) {
      removed += heading.removed;
      changed = true;
    }
    return changed ? ({ ...s, ...(heading && heading.removed > 0 ? { heading: heading.text } : {}), paragraphs, table } as T) : s;
  });
  return removed > 0 ? { sections: out, removed } : { sections: sections as T[], removed: 0 };
}

/** 表格数据行里的质量说明（docx 节内表格与 xlsx 工作表共用）。keepRows=true 时只清格、不删行（表头）。纯函数。 */
export function scrubQualityRows(rows: readonly unknown[][], keepRows = false): { rows: unknown[][]; removed: number } {
  let removed = 0;
  const out: unknown[][] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) {
      out.push(row);
      continue;
    }
    let hit = 0;
    const cells = row.map((c) => {
      if (typeof c !== "string") return c;
      const r = scrubQualityLine(c);
      hit += r.removed;
      return r.removed > 0 ? r.text : c;
    });
    if (hit === 0) {
      out.push(row);
      continue;
    }
    removed += hit;
    if (!keepRows && onlyLabelLeft(cells)) continue;
    out.push(cells);
  }
  return { rows: removed > 0 ? out : (rows as unknown[][]), removed };
}

/** 工具结果里告诉助手“已由系统删掉”的那句话（没删返回 null）。 */
export function qualityScrubNote(removed: number): string | null {
  return removed > 0 ? `系统已删去文件里的 ${removed} 处质量说明（“通用辅助 · 未经本所质量验收”“草稿 · 待律师复核”只写在最终答复末尾，交付文件里不写）：不必再改，也不要用修改工具加回去` : null;
}

/** 繁体字（V14 第 39 批评分：文稿体检“法規”、进展汇报附表“上訴”）：只收简体文本里不会出现的常用繁体字；原文引用的机构名称照原样保留。 */
export const TRADITIONAL_RE = /[訴規條與為證據權務責實則項並對經關這說開發會後過們還裡麼從頁參數變應該歸屬區執營銷貨價額負債擔損訂購將專續簽審議]/g;

/** 夹在中文之间的英文单词（如“转让方一 personal名下”）；全大写缩写（LPR、SLA）与常见外来词不报。 */
const FOREIGN_RE = /(?<=[一-鿿])[  ]?(?:([A-Za-z][a-z]{2,})[  ]?(?=[一-鿿])|([a-z]{4,})(?=[，。；：、）]))/g;
const FOREIGN_OK = new Set(["app", "email", "wifi", "word", "excel", "pdf", "saas", "paas", "iaas", "logo", "html", "java", "python", "linux", "windows", "android", "ios", "web", "wechat", "pos", "erp", "crm", "api", "sdk", "led", "usb", "gps", "vip", "ceo", "cfo", "cto", "coo"]);

/** Markdown 残留：Word 里会原样显示成星号、井号。 */
const MARKDOWN_PATTERNS: { re: RegExp; fix: string }[] = [
  // 第 42 批：打码的号码不是加粗（V16 第二轮回放：“139****3262） 联系电话：138****4173”被认成一对星号，改法是“去掉星号”）——
  // 星号紧挨数字或另一颗星号的不算
  { re: /(?<![\d*])\*\*(?![\s*])[^*\n]{1,40}(?<![\s*])\*\*(?![\d*])/g, fix: "去掉星号（Word 里会原样显示）；要强调的写成独立一句或放进标题" },
  { re: /^#{1,6}\s+\S/g, fix: "去掉行首井号，标题放进该节的 heading" },
  { re: /\|\s*-{3,}\s*\|/g, fix: "表格用该节的 table 画，不要写 Markdown 表格" },
  { re: /`[^`\n]{1,40}`/g, fix: "去掉反引号" },
];

/** 条款标题：“第 N 条 标题”（阿拉伯或中文数字）。 */
const ARTICLE_HEADING_RE = /^\s*第\s*([0-9]{1,3}|[一二三四五六七八九十百零〇]{1,6})\s*条(?:\s|$|[^款项之])/;
/** 段首款号“N.M”（不含 N.M.K 的第三级）。 */
const CLAUSE_RE = /^\s*([0-9]{1,3})\.([0-9]{1,3})(?![.\d])/;

const CN_DIGITS = "一二三四五六七八九十";
const REQUEST_HEAD_RE = /^(?:[一二三四五六七八九十]+、|[（(][一二三四五六七八九十]+[）)]|\d+[.、．])?\s*(?:变更后的|增加的)?(?:答辩|诉讼|仲裁|反诉|反|上诉|再审|执行|保全)?(?:请求|请求事项|申请事项)\s*$/;
/** 一项请求的样子：以动词开头、有受事。引导句、说明句、合计句都不是；有一段认不准就整节不编，宁可不编也不错位。 */
const REQUEST_ITEM_RE = /^(?:请求|请|依法|恳请|申请|裁决|判令|判决|确认|撤销|变更|驳回|改判|准许|责令|由|对(?:被?申请人|被?答辩人|原告|被告|上诉人)[^。；]{0,12}第|冻结|查封|扣押|强制执行|认可|同意|不同意|支付|返还|赔偿)(?!如下|以下)/;
const REQUEST_TAIL_RE = /(?:请求|事项)(?:如下|为)?\s*[。：:]?\s*$|^以上|^综上|^（|^\(/;
const NUMBERED_RE = /^\s*(?:〖回应[^〗]*〗)?\s*(?:\d{1,2}\s*[.、．)）]|[一二三四五六七八九十]{1,3}\s*、|[（(](?:\d{1,2}|[一二三四五六七八九十]{1,3})[）)]|[①-⑳]|第[一二三四五六七八九十\d]+(?:项|[，、,]))/;
/**
 * 请求事项逐项编号（V55 m25：五项答辩请求五个版本都没有序号，仲裁员没法说“第几项”）：请求一节有两项以上、一项都没写序号的，由内核补“1. ”“2. ”。
 * 引导句、说明句不编；已有任何一项写了序号的、有一段认不准是不是请求的，整节不动。段首的〖回应 N〗标记留在最前面。没有改动时返回原数组。纯函数。
 */
export function numberRequests<T extends { heading?: unknown; paragraphs?: unknown }>(sections: readonly T[]): T[] {
  let changed = false;
  const out = sections.map((s) => {
    if (typeof s.heading !== "string" || !REQUEST_HEAD_RE.test(s.heading.trim()) || !Array.isArray(s.paragraphs)) return s;
    const plain = (t: string): string => t.replace(/^\s*〖回应[^〗]*〗\s*/, "").trim();
    const isItem = (t: unknown): t is string => typeof t === "string" && REQUEST_ITEM_RE.test(plain(t)) && !/[：:]\s*$/.test(t);
    const items = s.paragraphs.filter(isItem);
    const rest = s.paragraphs.filter((t): t is string => typeof t === "string" && t.trim() !== "" && !isItem(t) && !/[：:]\s*$/.test(t));
    if (items.length < 2 || s.paragraphs.some((t) => typeof t === "string" && NUMBERED_RE.test(t)) || rest.some((t) => !REQUEST_TAIL_RE.test(plain(t)))) return s;
    changed = true;
    let n = 0;
    return { ...s, paragraphs: s.paragraphs.map((t) => (isItem(t) ? t.replace(/^\s*(〖回应[^〗]*〗)?\s*/, (_m, mark: string | undefined) => `${mark ?? ""}${++n}. `) : t)) };
  });
  return changed ? out : (sections as T[]);
}

/**
 * 文书标题另有版式打印，正文第一段又写一遍，印出来就是两个标题（第 29 轮劳动仲裁答辩书）：开头与标题相同的那一段、那个节标题去掉。
 * 只看第一节；“（草稿）”这类括注不算差别。纯函数。
 */
export function dropRepeatedTitle<T extends { heading?: unknown; paragraphs?: unknown }>(title: string, sections: readonly T[]): T[] {
  const bare = (t: unknown): string => (typeof t === "string" ? t.replace(/[（(](?:草稿|初稿|内部稿|待律师定稿)[^）)]*[）)]|[\s《》]/g, "") : "");
  const name = bare(title);
  const first = sections[0];
  if (!name || !first) return sections as T[];
  const ps = first.paragraphs;
  const inBody = Array.isArray(ps) && bare(ps[0]) === name;
  const inHead = bare(first.heading) === name;
  if (!inBody && !inHead) return sections as T[];
  return [{ ...first, ...(inHead ? { heading: "" } : {}), ...(inBody ? { paragraphs: (ps as unknown[]).slice(1) } : {}) }, ...sections.slice(1)];
}

/** “一、”“十二、”这类中文序号的值（1～99）；不是返回 null。纯函数。 */
function cnOrdinal(s: string): number | null {
  const m = /^\s*([一二三四五六七八九十]{1,3})、/.exec(s);
  if (!m) return null;
  const t = m[1]!;
  if (t === "十") return 10;
  if (t.length === 1) return CN_DIGITS.indexOf(t) + 1;
  if (t.startsWith("十")) return 10 + CN_DIGITS.indexOf(t[1]!) + 1;
  if (t.endsWith("十")) return (CN_DIGITS.indexOf(t[0]!) + 1) * 10;
  if (t.length === 3 && t[1] === "十") return (CN_DIGITS.indexOf(t[0]!) + 1) * 10 + CN_DIGITS.indexOf(t[2]!) + 1;
  return null;
}

/**
 * 节标题的“一、二、三、”序号重复或跳号（V14 第 39 批独立评分：案情分析备忘录里出现三个“二、基本案情”、六个“三、争点”——
 * 助手把同一级标题拆成几节分次写，每节都重写了序号）。只看以中文序号开头的节标题。纯函数。
 */
export function headingNumberIssues(sections: readonly DeliverableSection[]): DeliverableIssue[] {
  const out: DeliverableIssue[] = [];
  const seen = new Map<number, number>();
  let last = 0;
  // 同一级的“（一）（二）”节标题（V14 第 39 批独立评分：法规研究备忘录 17 个同级节标题里“（一）”连用 4 次、“（二）”9 次、“（三）”5 次——
  // 助手把“问题（一）”当前缀写在每个小节上）。遇到“一、”级标题重新计数；报出前 5 处
  let sub = 0;
  let subIssues = 0;
  let lastAt = -1;
  /**
   * 跳过的序号写成了正文段落（第 76 批 L 回归 m25-L-2：答辩书只有“一、”“六、”是节标题，“二、”至“五、”写在第一节的正文段落里——
   * 原先只报“序号不连续”，助手逐段核对文字序号都在，判为误报，标题层级不一保留到最终版）：在上一个大节与这一节之间的正文段落里找。
   */
  const strayHeadings = (from: number, to: number, lo: number, hi: number): string[] => {
    const found: string[] = [];
    for (let k = Math.max(0, from); k < to; k++) {
      for (const para of sections[k]?.paragraphs ?? []) {
        const m = /^\s*([一二三四五六七八九十]{1,3})、/.exec(String(para ?? ""));
        const v = m ? cnOrdinal(`${m[1]}、`) : null;
        if (v !== null && v > lo && v < hi) found.push(String(para).trim().slice(0, 16));
      }
    }
    return found;
  };
  sections.forEach((sec, i) => {
    const s = { heading: sec.heading ?? "" };
    // V18 首轮 B11：标了层级的小节。三级（“1.”一层）不参与“一、”“（一）”的计数；二级只按“（一）”计数，
    // 写成“一、”的二级标题不当成大节（不报与大节序号重复）
    const lvl = sec.level === 2 || sec.level === 3 ? sec.level : 1;
    if (lvl === 3) return;
    const pn = /^\s*（/.test(s.heading) ? cnOrdinal(s.heading.replace(/^\s*（([一二三四五六七八九十]{1,3})）/, "$1、")) : null;
    if (pn !== null) {
      if (pn !== sub + 1 && subIssues < 5) {
        subIssues += 1;
        out.push({ kind: "numbering", where: s.heading.slice(0, 20), text: s.heading.slice(0, 30), fix: pn === sub ? `同一级节标题“（${s.heading.match(/（([^）]+)）/)?.[1]}）”重复：小节标题不要都带上一层的序号，按（一）（二）（三）顺序编，或改用不带序号的小标题` : `节标题“（…）”序号不连续（上一个是第 ${sub} 项）：按顺序改正` });
      }
      if (pn > sub) sub = pn;
      return;
    }
    if (lvl === 2) return;
    const n = cnOrdinal(s.heading);
    // 明确标为一级的大节（如“事实对照”“附件”）不带“一、”时同样开始新的一组小节
    if (n === null) {
      if (sec.level === 1) sub = 0;
      return;
    }
    sub = 0;
    if (seen.has(n)) out.push({ kind: "numbering", where: s.heading.slice(0, 20), text: s.heading.slice(0, 30), fix: `节标题序号重复（第 ${seen.get(n)! + 1} 节已用过“${s.heading.slice(0, 3)}”）：同一部分的内容合并到一节，或把后面的标题改成下一级（“（一）”）` });
    else if (n !== last + 1 && last > 0) {
      const stray = n > last ? strayHeadings(lastAt, i, last, n) : [];
      out.push({
        kind: "numbering",
        where: s.heading.slice(0, 20),
        text: s.heading.slice(0, 30),
        fix:
          stray.length > 0
            ? `中间几部分写成了正文段落、没有用节标题（${stray.map((t) => `“${t}……”`).join("、")}）：文字序号是连续的，但这几段在文书里是正文样式，与“${s.heading.slice(0, 2)}”等节标题层级不一——把它们各自改成单独的一节（写成节标题），正文接在标题下`
            : `节标题序号不连续（上一个是第 ${last} 部分）：按顺序改正`,
      });
    }
    seen.set(n, seen.get(n) ?? i);
    if (n > last) last = n;
    lastAt = i;
  });
  return out;
}

/**
 * 交付件里的“事实 N”（V16 第 41 批，回归评分二 m03、m05、m16、m20、m25、m26：表格和文书用“事实 12”作出处，事实清单只在产品界面里，文件离开界面就对不上）。
 * 认的写法：“事实 12”“事实12”“事实 3、5”“事实 3—7”“事实3至事实7”“事实 3-7”；区间至多展开 50 个。后面紧跟年、月、日、号、万、元、% 的数字不算（“事实2023年”）。
 * 返回去重、按序号排好的序号。纯函数。
 */
const FACT_NO = String.raw`(\d{1,4})(?![\d年月日号万元%．.])`;
const FACT_SEP = String.raw`\s*(、|，|,|和|及|与|至|到|—|－|-|~|～)\s*(?:事实\s*)?`;
const FACT_REF_RE = new RegExp(String.raw`事实\s*${FACT_NO}((?:${FACT_SEP}\d{1,4}(?![\d年月日号万元%．.]))*)`, "g");
export function factRefNos(text: string): number[] {
  const out = new Set<number>();
  for (const m of String(text ?? "").matchAll(FACT_REF_RE)) {
    let prev = Number(m[1]);
    out.add(prev);
    for (const x of (m[2] ?? "").matchAll(new RegExp(String.raw`${FACT_SEP}(\d{1,4})`, "g"))) {
      const n = Number(x[2]);
      if (/至|到|—|－|-|~|～/.test(x[1]!) && n > prev && n - prev <= 50) for (let k = prev + 1; k <= n; k++) out.add(k);
      else out.add(n);
      prev = n;
    }
  }
  return [...out].filter((n) => n > 0).sort((a, b) => a - b);
}

/**
 * 内部文书（给律师或本所自己看的）：备忘录、分析、评估、草稿、核对清单、起草说明、对照表、底稿、研究、提纲、纪要、测算、内部稿等。
 * 与 isFiledOrSent 的排除口径一致（它排除的都在这里），另把“意见书草稿”“庭审提纲”“访谈纪要”算内部。其余（起诉状、函件、意见书、合同、汇报）按对外文书处理。
 * 用于“事实 N”：内部文书文末自动附事实对照，对外文书由交付前检查报出、改成证据名称。
 */
export function isInternalDocument(title: string): boolean {
  return /内部|备忘录|分析|评估|草稿|核对|清单|起草说明|说明|对照表|底稿|研究|提纲|纪要|测算|计算|矩阵|工作稿/.test(String(title ?? ""));
}

/** 这处引用的规范是不是律师作为材料导入了官方文本（材料文件名里有这部规范的名称；书名号、空白不计）。纯函数。 */
function inMaterials(raw: string, titles: readonly string[]): boolean {
  const norm = (s: string) => s.replace(/[《》〈〉\s]/g, "").replace(/\.[A-Za-z0-9]{1,5}$/, "");
  const name = norm(/《([^》]+)》/.exec(raw)?.[1] ?? raw.replace(/第[^第]*$/, ""));
  return name.length >= 3 && titles.some((t) => norm(t).includes(name));
}

export function checkDeliverable(title: string, sections: readonly DeliverableSection[], opts: { lawdb?: Lawdb; asOf?: string; docx?: Buffer; table?: boolean; materialTitles?: readonly string[]; caseIndex?: CaseIndex } = {}): DeliverableCheck {
  const paras = flatten(title, sections);
  const issues: DeliverableIssue[] = [];
  const push = (i: DeliverableIssue) => {
    // 同一段里同一处文字被两条规则报出（第 58 批：“手工计算，请复核”既是计算状态标注、又是对外文书里写给律师的话）只报一次
    const dup = (x: DeliverableIssue) => x.kind === i.kind && x.where === i.where && ((x.text === i.text && x.fix === i.fix) || (i.kind === "internal_term" && (x.text.includes(i.text) || i.text.includes(x.text))));
    if (issues.length < MAX_ISSUES && !issues.some(dup)) issues.push(i);
  };
  const all = paras.map((p) => p.text).join("\n");
  // 第 58 批（庭审提纲）：每条依据后面都缀“（已核验）”——核验状态是写给律师的过程信息，逐条挂降低可读性；文末统一说明一次即可
  const verifiedTags = (all.match(/[（(]\s*(?:已核验|原文已核|已核对原文|已核)\s*[）)]|，已核验|；已核验/g) ?? []).length;
  if (verifiedTags >= 4) push({ kind: "internal_term", where: "全文", text: `核验状态标注 ${verifiedTags} 处`, fix: "不要在每条依据后面挂“已核验”“原文已核”：引用照常写名称与条号，核验情况在文末或最终答复里统一说明一次" });
  const placeholders = {
    待填: (all.match(/【待填/g) ?? []).length,
    待确认: (all.match(/【[^】]{0,20}待确认/g) ?? []).length,
    待定: (all.match(/【待定/g) ?? []).length,
  };

  for (const p of paras) {
    for (const { re, fix, status } of INTERNAL_PATTERNS) {
      // 第 76 批第四轮重跑（L-cr4 37 条、m08 14 条）：审合同、上诉状等方法要求写“核验状态”列、“法律依据与核验状态”一节，
      // 检查又把这一列、这一节里的“来源与适用版本已核”报成内部用语，白耗一轮修改，m08 改完还丢了“支持与否待律师确认”。
      // 核验状态写在专门的列与节里是方法要的内容；挂在正文段落、别的列里才是逐段挂核验状态
      if (status && /核验/.test(p.heading)) continue;
      re.lastIndex = 0;
      for (const m of p.text.matchAll(re)) {
        if (status && p.cells && /核验/.test(p.columns?.[cellAt(p.cells, m.index!)] ?? "")) continue;
        // 邮箱、网址里的下划线不是参数名
        if (/[@/]/.test(p.text.slice(Math.max(0, m.index! - 30), m.index! + m[0].length + 30)) && /_/.test(m[0]) && !/\./.test(m[0])) continue;
        push({ kind: "internal_term", where: p.where, text: m[0], fix });
      }
    }
    FOREIGN_RE.lastIndex = 0;
    for (const m of p.text.matchAll(FOREIGN_RE)) {
      const word = (m[1] ?? m[2])!;
      if (FOREIGN_OK.has(word.toLowerCase())) continue;
      push({ kind: "foreign_word", where: p.where, text: snippet(p.text, m.index!, m[0].length), fix: `正文夹杂英文“${word}”：改成中文` });
    }
    TRADITIONAL_RE.lastIndex = 0;
    const trad = [...new Set([...p.text.matchAll(TRADITIONAL_RE)].map((m) => m[0]))];
    if (trad.length > 0) {
      const at = p.text.search(TRADITIONAL_RE);
      push({ kind: "foreign_word", where: p.where, text: snippet(p.text, at, 1), fix: `正文有繁体字“${trad.slice(0, 5).join("")}”：改为简体（引用原文里的机构名称照原样）` });
    }
    for (const { re, fix } of MARKDOWN_PATTERNS) {
      re.lastIndex = 0;
      for (const m of p.text.matchAll(re)) push({ kind: "markdown", where: p.where, text: m[0].slice(0, 40), fix });
    }
    for (const a of amountMismatches(p.text)) push({ kind: "amount_words", where: p.where, text: a.text, fix: `小写 ${a.figure} 与大写（折合 ${a.words}）不一致：按核对后的金额统一大小写` });
  }

  // 当事人文书（合同、协议等，要发给对方）：正文不写内部说明、签署页之后不再有条款（第 35 批真实走查 R1）
  if (isPartyDocument(`${title}.docx`)) for (const i of partyDocumentIssues(paras)) push(i);
  // 递交法院、客户的文书（起诉状、答辩状、法律意见书、律师函）：给律师的提示不进正文（第 35 批真实走查 R3、R4）
  else if (isOutward(title)) for (const i of outwardIssues(paras)) push(i);
  // 要递交法院、仲裁机构或发给对方的文书：正文不留给律师的标记（V16 第 41 批，工作准则第 5 条）
  if (isFiledOrSent(title)) for (const i of noteToLawyerIssues(paras)) push(i);
  for (const i of catalogIssues(title, paras)) push(i);
  // 第 76 批 L 回归（m25-L-1、m25-L-2 答辩书）：方法写给助手的工作边界（“补证只针对真实既存的材料”“不倒签”）被写成了文书里的自我声明
  // （“并将在实际完成后提交真实形成的……记录”“依法补正并另行提交实际形成的书面材料”）
  if (isFiledOrSent(title)) {
    for (const p of paras) {
      const m = SELF_DECLARE_RE.exec(p.text);
      if (m) push({ kind: "note_to_lawyer", where: p.where, text: snippet(p.text, m.index, m[0].length), fix: "删去这句自我声明：证据是否真实由证据本身说明，递交的文书里不写“真实形成”“不倒签”之类的话；还要补的材料列进《提交前核对清单》，不在文书里承诺" });
    }
  }
  // 对外文书正文里的“事实 N”（V16 第 41 批）：读者手里没有事实页，改成证据名称；表格与内部文书由工具自动附事实对照，不在这里报
  if (!opts.table && !isInternalDocument(title)) {
    for (const p of paras) {
      FACT_REF_RE.lastIndex = 0;
      const m = FACT_REF_RE.exec(p.text);
      if (m) push({ kind: "note_to_lawyer", where: p.where, text: snippet(p.text, m.index, m[0].length), fix: "“事实 N”是本产品事实页的序号，这份文书要交给客户、对方或法院，读者手里没有事实表：改成证据名称或证据编号与条款、日期（如“证据3《对账确认函》（2026年3月5日）第2条”），不写上传文件的文件名" });
      // 第 58 批（质证意见卡）：对外文书直接引用上传文件的文件名（“我方材料《02-送货单、验收单与现场服务确认单》”），编号前缀与扩展名是律所整理案卷用的
      UPLOAD_NAME_RE.lastIndex = 0;
      const u = UPLOAD_NAME_RE.exec(p.text);
      if (u) push({ kind: "note_to_lawyer", where: p.where, text: snippet(p.text, u.index, u[0].length), fix: "对外文书里不写上传文件的文件名（编号前缀“02-”、扩展名“.docx”）：改成证据名称与证据编号（如“证据2《送货单》”），对方证据用对方证据目录里的编号" });
    }
  }
  // 断句残留（第 65 批真实验收 v39-m25-r4：修改轮用短语作锚点替换，对外答辩书留下“……不能成立。。”“……依据。，以……”）：
  // 句末标点连写或句号后紧跟逗号、分号，是改写拼接的残留，正文里正常写法不会出现（省略号“……”、破折号不在此列）
  for (const p of paras) {
    const m = /。[。，,；;]|[，,；;]。|，，|；；/.exec(p.text);
    if (m) push({ kind: "internal_term", where: p.where, text: snippet(p.text, m.index, m[0].length), fix: "这里有改写拼接留下的断句（标点连写）：读通整句，删去多余的半句或标点，前后文意要连得上" });
  }
  // 条号与主题对照（第 65 批，D-283）：“民事诉讼法第一百条 + 保全”这类照抄司法解释里的母法旧条号、改号法律凭记忆写旧号——引用核验只核条号存在，这里核“讲的是不是这件事”
  for (const p of paras) for (const t of topicArticleIssues(p.text)) push({ kind: "citation", where: p.where, text: t.text, fix: t.fix });
  // 诉讼请求并用 / 择一（第 65 批，D-286）：定金与违约金、2N 与 N、解除与继续履行……只看请求类文书的请求部分
  try {
    for (const c of claimsConsistencyIssues(title, paras)) push(c);
    // 保全数额的构成（第 65 批，D-289）
    for (const c of preservationAmountIssues(title, paras)) push(c);
  } catch {
    // 检查本身出错不影响其他检查
  }
  // 案号溯源（第 61 批，D-258）：案号须能在本事项材料、任务说明或律师作答里找到；占位案号与归到判决名下却对不上原文的引文一并报回
  for (const p of paras) {
    for (const c of placeholderCaseRefs(p.text)) push({ kind: "citation", where: p.where, text: c.raw.slice(0, 60), fix: CASE_PLACEHOLDER_FIX });
    if (!opts.caseIndex) continue;
    for (const c of caseProvenance(p.text, opts.caseIndex)) if (!c.source) push({ kind: "citation", where: p.where, text: c.raw.slice(0, 60), fix: CASE_NOT_IN_MATERIALS_FIX });
    for (const q of caseQuoteIssues(p.text, opts.caseIndex)) push({ kind: "citation", where: p.where, text: `${q.caseNo}“${q.quote}”`.slice(0, 60), fix: CASE_QUOTE_FIX });
    for (const q of courtQuoteIssues(p.text, opts.caseIndex)) push({ kind: "citation", where: p.where, text: `“${q.quote}”`.slice(0, 60), fix: COURT_QUOTE_FIX });
  }
  // 表格“原文摘录”类列逐格核对（第 61 批）：只放材料里的逐字原文
  if (opts.caseIndex) {
    const tables = sections.filter((s) => Array.isArray(s?.table?.columns) && (s.table!.columns!.length ?? 0) > 0).map((s, i) => ({ name: String(s.heading ?? "").trim() || `第 ${i + 1} 张表`, columns: s.table!.columns!, rows: (s.table!.rows ?? []) as unknown[][] }));
    for (const q of quoteColumnIssues(tables, opts.caseIndex)) push({ kind: "citation", where: q.where, text: q.text, fix: QUOTE_COLUMN_FIX });
  }
  // 法律用语与裁判结果预测（第 61 批，D-262）
  for (const i of termIssues(title, paras, opts.asOf ? { asOf: opts.asOf } : {})) push(i);
  // 重复表述（第 61 批真实复测 m25-r4：修改轮改写后原句没删，对外文书同一段两句重复）：只看正文段落
  for (const r of repeatIssues(paras.filter((p) => / 段$/.test(p.where)))) push({ kind: "repeat", where: r.where, text: r.text, fix: REPEAT_FIX });
  for (const i of numberingIssues(sections)) push(i);
  for (const i of headingNumberIssues(sections)) push(i);
  for (const i of crossRefIssues(sections, paras)) push(i);
  for (const i of tableSumIssues(sections)) push(i);
  // 算式复核（第 57 批，D-229）：写出来的算式（“810,000×0.0005×22＝8,910”、整格算式与右邻的结果格）逐条复算，两边不等的当场报回助手
  try {
    for (const e of equationIssues(blocksOfSections(sections)).slice(0, 8)) push({ kind: "equation", where: e.where, text: e.text.slice(0, 60), fix: e.fix });
  } catch {
    // 复算本身出错不影响文书生成
  }

  // 法条核验：条号超出范围、已改号、适用时点没有有效版本（编造或记错的条号）——与签发前的引用核验同一套判定
  if (opts.lawdb && opts.docx && opts.asOf) {
    try {
      const c = checkArtifactCitations(opts.lawdb, `${title}.docx`, opts.docx, opts.asOf);
      for (const it of c.items) if (it.kind === "wrong") push({ kind: "citation", where: "引用", text: it.raw.slice(0, 60), fix: `${it.reason ?? "条号或版本不对"}：用法规库查准后改正，查不准的删去条号` });
      // 已废止的法律、司法解释（第 57 批）：不是条号错，但把废止的规定当现行依据写进文书是实质错误——当场报回助手
      for (const it of c.items) if (it.kind === "outside" && it.reason?.startsWith(`${REPEALED_REASON_PREFIX}已于`)) push({ kind: "citation", where: "引用", text: it.raw.slice(0, 60), fix: `${it.reason}；仍要引用的，在文书里写明适用旧法的依据（行为发生时间与时间效力规定）` });
      // V32（主会话根因复盘 m47/m46）：法规库查不到的规范却写了条号——系统核不了“有没有这一条”，模型凭记忆写的条号可能根本不存在
      // （合规问答引《个人信息出境标准合同办法》“第十五条”，该办法只有十三条）。律师把这部规范的官方文本作为材料导入了的不报。
      for (const it of c.items) if (it.kind === "outside" && it.reason === UNKNOWN_SOURCE_REASON && !inMaterials(it.raw, opts.materialTitles ?? [])) push({ kind: "citation", where: "引用", text: it.raw.slice(0, 60), fix: UNKNOWN_SOURCE_FIX });
      // 第 61 批（D-261）：引用写明的版本不是分析时点适用的版本，或该版本库里没有——当场报回，由助手写明适用旧法的依据或改引现行版本
      for (const it of c.items) if (it.kind === "outside" && /^(?:所引是|所引“)/.test(it.reason ?? "")) push({ kind: "citation", where: "引用", text: it.raw.slice(0, 60), fix: `${it.reason}；不需要改的（行为时法），在文书或最终答复里写明适用旧版本的依据` });
    } catch {
      // 核验失败不影响文书生成；签发前还会再核
    }
  }

  const ok = issues.length === 0;
  return {
    ok,
    placeholders,
    issues,
    note: ok
      ? "交付前检查未发现问题（只查工具用语、夹杂英文、条款编号、互引、大小写金额、表格合计、写出来的算式、法条号、案号出处、法律用语与胜诉率预测，以及递交或发出的文书正文里给律师的标记这几类，不代替律师复核）"
      : `交付前检查发现 ${issues.length} 处问题：Word 文书用 docx.edit_draft 在这份文书上逐处改正（不要整份重新生成），表格用 xlsx.edit_cells 在这份表格上逐格改正（不要整份重新生成）；确实不需要改的（如律师要求保留），在最终答复里说明理由`,
  };
}

/** 合同正文里写给律师或客户的内部说明（发给对方前要人工删）。 */
const PARTY_INTERNAL_RE = /首稿方案|待客户确认|待对方(?:书面)?确认|材料未(?:明确)?(?:约定|载明|提供)|见起草说明|起草说明(?:与待定事项)?》?中|本所|律师复核|经律师确认|请律师|手工计算|请复核|代号(?:记载|形式|表示|替代)|以(?:合同)?代号/;

/**
 * 写给律师的提示（第 35 批真实走查 R3、R4）：计算工具的提示“请律师按当地公布的数据核对”、手工计算的“请复核”、材料的“识别质量”、
 * 隐私代号的说法（“以代号记载”）原样进了意见书正文与递交法院的附件。律所对外文书里的“本所律师”是正常写法，不报。
 */
// V10 真实走查 V3 律师评分：对外意见书里出现“本意见不写尚未核实的具体救济天数”“不以电子文本长度代替页数”这类写作说明——讲的是本文怎么写，不是对客户的意见
/** 上传文件的文件名式引用：书名号里以“02-”“07_”这类编号开头，或带文件扩展名。 */
const UPLOAD_NAME_RE = /《\s*\d{1,3}\s*[-—_．.]\s*[^》]{2,40}》|《[^》]{1,60}\.(?:docx?|pdf|xlsx?|txt|jpe?g|png)》/g;
const OUTWARD_INTERNAL_RE = /请律师|律师(?:核对|复核)|经律师确认|手工计算|请复核|识别质量|代号(?:记载|形式|表示|替代)|以(?:合同)?代号|未经你确认|本(?:意见|文|函)(?:书)?不(?:写|列|作|对)[^。；]{0,12}(?:未核实|尚未核实|未采集|未收录)|不以电子文本|法规库(?:未收录|没有)|原文未(?:采集|收录)/;
/** 对外文书：递交法院、仲裁机构的文书与律所出具给客户或对方的意见书、律师函；内部稿、备忘录、清单、说明不算。 */
function isOutward(title: string): boolean {
  if (/内部|备忘录|清单|起草说明|对照表|底稿|研究/.test(title)) return false;
  return isCourtFiling(`${title}.docx`) || /法律意见|意见书|律师函|答复函|顾问答复/.test(title);
}

/**
 * 要递交法院、仲裁机构或发给对方的文书（V16 第 41 批）：只按文书标题判断——起诉状、答辩状（书）、上诉状、各类申请书（含仲裁、劳动仲裁）、代理词、质证意见、
 * 再审、保全、执行申请，以及催告函、催款函、律师函、通知函。标题里有“核对、清单、起草说明、对照表、内部、备忘录、分析、研究、底稿、说明”的是给律师的附件，不查；
 * 意见书、报告等律所文书判断不了是否原样外发，不查（宁缺毋滥）。
 */
const SENT_LETTER = /催告函|催款函|律师函|通知函|告知函|催收函/;
function isFiledOrSent(title: string): boolean {
  if (/核对|清单|起草说明|对照表|内部|备忘录|分析|研究|底稿|说明|意见书/.test(title)) return false;
  return isCourtFiling(`${title}.docx`) || SENT_LETTER.test(title);
}

/**
 * 给律师的标记（真实成果：代理词正文 14 处“页码【待确认】”，质证意见里“律师提示”和给律师的期限提醒，催告函 4 处【待确认】，答辩书证据“待补”）。
 * 【待填】（非填不可的当事人信息、案号等）与【金额待测算确认】照旧允许，签发时另有提示。
 */
const NOTE_TO_LAWYER_RES: RegExp[] = [
  /【[^】\n]{0,12}(?:待确认|待核实|待核对|待补充|待补)[^】\n]{0,12}】/g,
  /律师提示|提示律师|提请律师|(?:^|[。；！？\n]\s*)请律师/g,
  /(?<![【])待补(?:充)?(?=[）)】，,。；;、：:\s|｜]|$)/g,
];
/** 方法里的工作边界写成了文书里的自我声明（第 76 批）。 */
// 第 76 批第四轮重跑评分：“已决定立即按真实日期补正通知……”（m25-L-1）、“按照实际办理日期落实工会通知”（m25-L-2 答辩书与证据目录）——
// 方法“是否现在就按真实日期补正”的工作要求换了说法进文书
const SELF_DECLARE_RE = /(?:真实|实际)形成的[^。；，]{0,12}(?:材料|记录|文件|证据|凭证)|(?:不会?|并非|不予|绝不|没有)倒签|真实既存的|按(?:照)?(?:真实|实际)(?:办理|签署)?(?:的)?日期[^。；，]{0,4}?(?:补正|落实|补办|补签|出具|形成|通知)/;

/** 证据目录随文书递交：单元格里给律师的待办（V55 真实复验起诉状：“补充银行流水、发票及认证抵扣资料”“核对来函原件是否另附……”）。整张表只报一条，列出前几处。 */
const CATALOG_TODO_RE = /(?:^|[；;。，,]\s*)(?:[^；;。，,]{0,16}待(?:核|补|查)[^；;。]{0,6}|(?:补充(?!协议|合同|约定|条款|说明|鉴定|意见|证据)|补齐|核对(?!单|函|表|记录)|核实|调取|催要|保留(?!条款|所有权)|联系(?!单|函|人|方式)|落实|另行(?!约定|签订|签署|支付|通知))[^；;。]{2,40})/g;
/** 目录里告诉对方“我们不交什么、为什么只交这一段”（V55 真实复验劳动仲裁答辩：“仅提交第4.7条原文……不提交前言、其他条款或内部比对附页”），或带着案卷里的文件名。 */
const CATALOG_FILE_RE = /(?<![A-Za-z\d])\d{2}[-_－](?!\d{1,2}(?:\D|$))[^《》；;。，,\s]{2,40}|[^《》；;。，,\s]{2,30}\.(?:docx?|xlsx?|pdf)/g;
const CATALOG_INNER_RE = new RegExp(`(?<![告人方司])(?:不|暂不|不宜|无需|避免)(?:予)?(?:提交|出示|附(?!件|录)|列入|披露|主动)[^；;。]{0,30}|(?:仅|只)(?:提交|交|附|出示)[^；;。]{2,40}|内部(?:整理|比对|核对|附页|说明)[^；;。]{0,20}|${CATALOG_FILE_RE.source}`, "g");
function catalogIssues(title: string, paras: readonly Para[]): DeliverableIssue[] {
  if (!/证据(?:目录|清单)/.test(title) || /核对|内部|底稿|分析/.test(title)) return [];
  const hits: { where: string; text: string }[] = [];
  for (const p of paras)
    p.cells?.forEach((c, i) => {
      if (/名称|证明|来源/.test(p.columns?.[i] ?? "")) return;
      for (const m of c.matchAll(CATALOG_TODO_RE)) hits.push({ where: p.where, text: m[0].replace(/^[；;。，,\s]+/, "") });
    });
  const inner = paras.flatMap((p) => (p.cells ?? []).flatMap((c, i) => [...c.matchAll(/名称|证明|内容/.test(p.columns?.[i] ?? "") ? CATALOG_FILE_RE : CATALOG_INNER_RE)].map((m) => ({ where: p.where, text: m[0] }))));
  const told: DeliverableIssue[] =
    inner.length === 0
      ? []
      : [
          {
            kind: "note_to_lawyer",
            where: inner[0]!.where,
            text: inner.slice(0, 3).map((h) => `“${h.text.slice(0, 36)}”`).join("、"),
            fix: "证据目录会送到对方手里：删掉“只交哪几页、不交什么”的说明和案卷里的文件名。拟交的范围写进证据名称（如“《员工手册》第5.3条”），为什么只交这部分写进《提交前核对清单》",
          },
        ];
  if (hits.length === 0) return told;
  return [
    ...told,
    {
      kind: "note_to_lawyer",
      where: hits[0]!.where,
      text: `${hits.slice(0, 3).map((h) => `“${h.text.slice(0, 24)}”`).join("、")}${hits.length > 3 ? `等 ${hits.length} 处` : ""}`,
      fix: "证据目录随文书递交法院：目录里只写提交时的状态（原件 / 复印件、几份几页，材料看不出的写【待填】），待核对、待补充的事移到《提交前核对清单》",
    },
  ];
}

function noteToLawyerIssues(paras: readonly Para[]): DeliverableIssue[] {
  const out: DeliverableIssue[] = [];
  for (const p of paras) {
    for (const re of NOTE_TO_LAWYER_RES) {
      re.lastIndex = 0;
      for (const m of p.text.matchAll(re)) {
        const lead = /^[。；！？\n]?\s*/.exec(m[0])![0].length;
        out.push({
          kind: "note_to_lawyer",
          where: p.where,
          text: snippet(p.text, m.index! + lead, m[0].length - lead),
          fix: "这份文书要递交法院或发给对方，正文不留给律师的标记：未确认或有矛盾的事实改用附条件写法（“如……，则……”）或对我方站得住的保守写法，照材料写的注明证据；待确认事项、提示与期限提醒移到给律师的核对附件（如《提交前核对清单》）或最终答复。只有非填不可、材料里没有的填空项留【待填】",
        });
      }
    }
  }
  return out;
}

function outwardIssues(paras: readonly Para[]): DeliverableIssue[] {
  const out: DeliverableIssue[] = [];
  for (const p of paras) {
    const m = OUTWARD_INTERNAL_RE.exec(p.text);
    if (m) out.push({ kind: "internal_term", where: p.where, text: snippet(p.text, m.index, m[0].length), fix: "这份文书要交给客户或法院，正文不写给律师的提示：删去这句；影响结论的限制改写成对客户的专业表述（如“上述金额尚未按当地上年度职工月平均工资三倍封顶复核”），原话写进最终答复" });
  }
  return out;
}

function partyDocumentIssues(paras: readonly Para[]): DeliverableIssue[] {
  const out: DeliverableIssue[] = [];
  for (const p of paras) {
    // 每段报一次（同一句里“首稿方案”“待客户确认”常一起出现）
    const m = PARTY_INTERNAL_RE.exec(p.text);
    if (m) out.push({ kind: "internal_term", where: p.where, text: snippet(p.text, m.index, m[0].length), fix: "合同正文要发给对方，不写内部说明：删去这句（或整条），口径说明写进《起草说明》" });
  }
  // 签署页之后接着正文最后一条往下编的款（正文最后是 20.7，签署页、附件之后又冒出“20.8 ……”），或紧接其后的新条：落错了位置。附件自己的编号不算
  // 签署页标记（V10：“（以下为《增资协议》签署页，无正文）”“（本页无正文，为……签署页）”同样认，与文书引擎同一规则）
  const sign = paras.findIndex((p) => isSignMarker(p.text));
  if (sign >= 0) {
    let last = 0;
    const maxClause = new Map<number, number>();
    for (const p of paras.slice(0, sign)) {
      const h = ARTICLE_HEADING_RE.exec(p.heading);
      const hn = h ? cnToInt(h[1]!) : null;
      if (hn !== null) last = Math.max(last, hn);
      const c = /^(\d{1,2})\.(\d{1,2})\s/.exec(p.text.trim());
      if (c) maxClause.set(Number(c[1]), Math.max(maxClause.get(Number(c[1])) ?? 0, Number(c[2])));
    }
    if (last > 0) {
      for (const p of paras.slice(sign + 1)) {
        const c = /^(\d{1,2})\.(\d{1,2})\s/.exec(p.text.trim());
        const a = /^第([一二三四五六七八九十百零〇\d]+)条/.exec(p.text.trim()) ?? ARTICLE_HEADING_RE.exec(p.heading === p.text ? p.text : "");
        const stray = c ? Number(c[1]) === last && Number(c[2]) > (maxClause.get(last) ?? 0) : a ? cnToInt(a[1]!) === last + 1 : false;
        if (stray) out.push({ kind: "numbering", where: p.where, text: p.text.slice(0, 40), fix: "这一款接着正文最后一条往下编，却落在“以下无正文”与签署页之后：移回签署页之前的对应条款里" });
      }
    }
  }
  return out;
}

/**
 * 只跑诉讼请求并用 / 择一一项（D-286），段落位置与交付前检查同一写法（第 76 批 L-3：回看时比修改轮前后两版，
 * 修改前没有、修改后出现的就是修改引入的前提冲突）。纯函数；出错由调用方兜住。
 */
export function claimsIssuesOfSections(title: string, sections: readonly DeliverableSection[]): ClaimsIssue[] {
  return claimsConsistencyIssues(title, flatten(title, sections));
}

function flatten(title: string, sections: readonly DeliverableSection[]): Para[] {
  const out: Para[] = [{ where: "标题", text: String(title ?? ""), section: -1, heading: "" }];
  sections.forEach((s, si) => {
    const heading = String(s?.heading ?? "").trim();
    const name = heading || `第 ${si + 1} 节`;
    if (heading) out.push({ where: `${name}（标题）`, text: heading, section: si, heading });
    (Array.isArray(s?.paragraphs) ? s.paragraphs : []).forEach((t, pi) => out.push({ where: `${name}第 ${pi + 1} 段`, text: String(t ?? ""), section: si, heading }));
    const cols = Array.isArray(s?.table?.columns) ? s.table!.columns! : [];
    if (cols.length > 0) out.push({ where: `${name}表头`, text: cols.map((c) => String(c ?? "")).join(" | "), section: si, heading });
    const rows = Array.isArray(s?.table?.rows) ? s.table!.rows! : [];
    rows.forEach((r, ri) => {
      const cells = (Array.isArray(r) ? r : []).map((c) => String(c ?? ""));
      out.push({ where: `${name}表格第 ${ri + 1} 行`, text: cells.join(" | "), section: si, heading, columns: cols.map((c) => String(c ?? "")), cells });
    });
  });
  return out;
}

/** 表格行（单元格用“ | ”连起来）里第 at 个字落在哪一格。 */
function cellAt(cells: readonly string[], at: number): number {
  let end = 0;
  for (let i = 0; i < cells.length; i++) {
    end += cells[i]!.length;
    if (at < end) return i;
    end += 3;
    if (at < end) return i;
  }
  return cells.length - 1;
}

function snippet(text: string, at: number, len: number): string {
  const s = Math.max(0, at - 12);
  return text.slice(s, Math.min(text.length, at + len + 12));
}

/** 条款编号：“第 N 条”连续不重复；节内段首款号“N.M”的 N 与本条一致、M 从 1 起连续。只在文书有“第 N 条”标题时检查。 */
function numberingIssues(sections: readonly DeliverableSection[]): DeliverableIssue[] {
  const out: DeliverableIssue[] = [];
  const arts: { n: number; heading: string; si: number }[] = [];
  sections.forEach((s, si) => {
    const h = String(s?.heading ?? "");
    const m = ARTICLE_HEADING_RE.exec(h);
    const n = m ? cnToInt(m[1]!) : null;
    if (n !== null) arts.push({ n, heading: h.trim(), si });
  });
  if (arts.length < 3) return out;
  for (let i = 1; i < arts.length; i++) {
    const prev = arts[i - 1]!.n;
    const cur = arts[i]!.n;
    if (cur === prev) out.push({ kind: "numbering", where: arts[i]!.heading, text: arts[i]!.heading.slice(0, 40), fix: `条号与上一条重复（都是第 ${cur} 条）：顺延后面的条号并同步互引` });
    else if (cur !== prev + 1) out.push({ kind: "numbering", where: arts[i]!.heading, text: arts[i]!.heading.slice(0, 40), fix: `条号不连续（上一条是第 ${prev} 条）：补齐或顺延条号并同步互引` });
  }
  // 节内款号：表后接着写的节（标题为空）仍属上一条
  let current: number | null = null;
  let expect = 1;
  sections.forEach((s, si) => {
    const art = arts.find((a) => a.si === si);
    if (art) {
      current = art.n;
      expect = 1;
    } else if (String(s?.heading ?? "").trim()) current = null;
    if (current === null) return;
    for (const t of Array.isArray(s?.paragraphs) ? s.paragraphs : []) {
      const m = CLAUSE_RE.exec(String(t ?? ""));
      if (!m) continue;
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a !== current) out.push({ kind: "numbering", where: art?.heading ?? `第 ${current} 条`, text: String(t).slice(0, 40), fix: `款号“${a}.${b}”写在第 ${current} 条下：改成 ${current}.${b === expect ? b : expect}` });
      else if (b !== expect) out.push({ kind: "numbering", where: art?.heading ?? `第 ${current} 条`, text: String(t).slice(0, 40), fix: `款号不连续（应为 ${current}.${expect}）：顺延款号并同步互引` });
      expect = (a === current ? b : expect) + 1;
    }
  });
  return out;
}

/** 互引：“本协议第 X 条”“第 X.Y 款”指向本文书里不存在的条款（只在文书有“第 N 条”标题时检查；法律条文的引用不在此列）。 */
function crossRefIssues(sections: readonly DeliverableSection[], paras: readonly Para[]): DeliverableIssue[] {
  const out: DeliverableIssue[] = [];
  const arts = new Set<number>();
  const clauses = new Set<string>();
  // 条标题（“第二十条 库存回购”→ 20：“库存回购”），用于核对“第 N 条约定的过渡期”指的是不是这一条
  const titles = new Map<number, string>();
  let current: number | null = null;
  for (const s of sections) {
    const m = ARTICLE_HEADING_RE.exec(String(s?.heading ?? ""));
    const n = m ? cnToInt(m[1]!) : null;
    if (n !== null) {
      arts.add(n);
      current = n;
      titles.set(n, String(s.heading).replace(/^\s*第\s*[0-9一二三四五六七八九十百零〇]{1,6}\s*条[\s　、：:]*/, "").trim());
    } else if (String(s?.heading ?? "").trim()) current = null;
    for (const t of Array.isArray(s?.paragraphs) ? s.paragraphs : []) {
      const c = CLAUSE_RE.exec(String(t ?? ""));
      if (c && current !== null) clauses.add(`${c[1]}.${c[2]}`);
    }
  }
  if (arts.size < 3) return out;
  const max = Math.max(...arts);
  for (const p of paras) {
    // 条：前面 12 字内有书名号或“法”“解释”“规定”的是法律条文，不算互引
    for (const m of p.text.matchAll(/第\s*([0-9]{1,3}|[一二三四五六七八九十百零〇]{1,6})\s*条/g)) {
      const before = p.text.slice(Math.max(0, m.index! - 12), m.index!);
      if (/[》法则例定释]|规定|办法|纪要|意见/.test(before)) continue;
      const n = cnToInt(m[1]!);
      if (n !== null && !arts.has(n) && n > max) out.push({ kind: "cross_ref", where: p.where, text: snippet(p.text, m.index!, m[0].length), fix: `本文书只有 ${max} 条，“${m[0]}”指向不存在的条款：改成正确条号` });
      // 指向的条存在、但说的事项在别的条（V14 第 39 批 A 评分：第 13.1 条“第二十条约定的过渡期”——第二十条是库存回购，过渡期在第二十一条）
      const what = /^(?:约定|规定|所述|所列|项下)?的([一-龥]{2,6})/.exec(p.text.slice(m.index! + m[0].length));
      const own = n !== null ? titles.get(n) : undefined;
      if (what && own) {
        const noun = what[1]!;
        for (let k = Math.min(4, noun.length); k >= 2; k--) {
          const w = noun.slice(0, k);
          if (own.includes(w)) break;
          const elsewhere = [...titles].filter(([x, t]) => x !== n && t.includes(w));
          if (elsewhere.length === 1) {
            out.push({ kind: "cross_ref", where: p.where, text: snippet(p.text, m.index!, m[0].length + what[0].length), fix: `第 ${n} 条是“${own}”，“${w}”在第 ${elsewhere[0]![0]} 条“${elsewhere[0]![1]}”：核对条号` });
            break;
          }
        }
      }
    }
    // 款：“第 X.Y 款”“X.Y款”
    for (const m of p.text.matchAll(/第?\s*([0-9]{1,3})\.([0-9]{1,3})\s*款/g)) {
      const key = `${m[1]}.${m[2]}`;
      const before = p.text.slice(Math.max(0, m.index! - 12), m.index!);
      if (/[》法则例定释]|规定|办法/.test(before)) continue;
      if (clauses.size > 0 && arts.has(Number(m[1])) && !clauses.has(key)) out.push({ kind: "cross_ref", where: p.where, text: snippet(p.text, m.index!, m[0].length), fix: `本文书第 ${m[1]} 条下没有 ${key} 款：改成正确款号` });
    }
  }
  return out;
}

const CN_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 壹: 1, 一: 1, 贰: 2, 二: 2, 两: 2, 叁: 3, 三: 3, 肆: 4, 四: 4, 伍: 5, 五: 5, 陆: 6, 六: 6, 柒: 7, 七: 7, 捌: 8, 八: 8, 玖: 9, 九: 9 };
const CN_SMALL: Record<string, number> = { 拾: 10, 十: 10, 佰: 100, 百: 100, 仟: 1000, 千: 1000 };

/** 大写金额 → 数值（元，保留到分）：支持 亿 / 万 / 仟佰拾、元（圆）角分、整；认不出返回 null。纯函数。 */
export function cnAmountToNumber(text: string): number | null {
  const s = text.replace(/^人民币/, "").replace(/[整正]$/, "").trim();
  const m = /^([^元圆]*)[元圆]?(?:([^角分]*)角)?(?:([^分]*)分)?$/.exec(s);
  if (!m) return null;
  const intPart = m[1] ?? "";
  let total = 0;
  let section = 0;
  let digit = 0;
  let seen = false;
  for (const ch of intPart) {
    if (ch in CN_DIGIT) {
      digit = CN_DIGIT[ch]!;
      seen = true;
    } else if (ch in CN_SMALL) {
      section += (digit === 0 && !seen ? 1 : digit) * CN_SMALL[ch]!;
      digit = 0;
      seen = true;
    } else if (ch === "万") {
      total += (section + digit) * 10_000;
      section = 0;
      digit = 0;
    } else if (ch === "亿") {
      total = (total + section + digit) * 100_000_000;
      section = 0;
      digit = 0;
    } else return null;
  }
  let yuan = total + section + digit;
  const jiao = m[2] ? CN_DIGIT[m[2].replace(/零/g, "").trim()] : 0;
  const fen = m[3] ? CN_DIGIT[m[3].replace(/零/g, "").trim()] : 0;
  if (jiao === undefined || fen === undefined) return null;
  if (!seen && !m[2] && !m[3]) return null;
  yuan += (jiao ?? 0) / 10 + (fen ?? 0) / 100;
  return Math.round(yuan * 100) / 100;
}

/** 同一段里“小写金额（大写：……）”前后不一致的地方。只认紧挨着的写法，不跨句猜。 */
function amountMismatches(text: string): { text: string; figure: string; words: string }[] {
  const out: { text: string; figure: string; words: string }[] = [];
  const re = /([0-9][0-9,，]*(?:\.[0-9]{1,2})?)\s*(万元|元)[^（(]{0,6}[（(]\s*(?:大写|大写金额)\s*[:：]?\s*((?:人民币)?[零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿元圆角分整正一二三四五六七八九十百千两]+)\s*[）)]/g;
  for (const m of text.matchAll(re)) {
    const fig = Number(m[1]!.replace(/[,，]/g, "")) * (m[2] === "万元" ? 10_000 : 1);
    const words = cnAmountToNumber(m[3]!);
    if (words === null || !Number.isFinite(fig)) continue;
    if (Math.abs(fig - words) > 0.005) out.push({ text: m[0].slice(0, 60), figure: m[1]! + m[2]!, words: `${words.toLocaleString("zh-CN", { minimumFractionDigits: 2 })}元` });
  }
  return out;
}

/**
 * 表格合计（V13 第 38 批）：带“合计 / 总计”行的表，逐列把其余各行的数加起来与合计行比对（付款计划、价款明细、设备清单）。
 * 交易数学最常见的错就在这里：V13 出题 W1 的条款清单把第二期 40% 写成 35,400,000 元，四期之和 87,000,000 元≠总价 86,000,000 元，
 * 照抄进合同就是一张自相矛盾的付款表。只比能确定的：合计格与参与相加的格都是纯数字（可带千分位、“元 / 万元 / %”），至少两行参加；
 * 有“其中”“含”“（大写”等说明的列、比例与金额混写的格不比。
 */
const NUM_CELL = /^\s*(?:人民币|RMB|￥|¥)?\s*(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)\s*(元|万元|%|％)?\s*$/;
function cellNumber(v: unknown): { n: number; unit: string } | null {
  const m = NUM_CELL.exec(String(v ?? ""));
  if (!m) return null;
  const n = Number(m[1]!.replace(/,/g, ""));
  return Number.isFinite(n) ? { n, unit: (m[2] ?? "").replace("％", "%") } : null;
}
export function tableSumIssues(sections: readonly DeliverableSection[]): DeliverableIssue[] {
  const out: DeliverableIssue[] = [];
  sections.forEach((sec, si) => {
    const t = sec.table;
    if (!t || !Array.isArray(t.rows) || t.rows.length < 3) return;
    const cols = (t.columns ?? []).map((c) => String(c ?? ""));
    const rows = t.rows.map((r) => (Array.isArray(r) ? r : []));
    const totalAt = rows.findIndex((r) => r.some((c) => /^\s*(?:合\s*计|总\s*计|共\s*计)\s*$/.test(String(c ?? ""))));
    if (totalAt < 0) return;
    const where = sec.heading || `第 ${si + 1} 节的表格`;
    const width = Math.max(cols.length, ...rows.map((r) => r.length));
    for (let j = 0; j < width; j++) {
      if (/单价|费率|比例|税率|序号|编号|天数|日期|期限/.test(cols[j] ?? "")) continue;
      const total = cellNumber(rows[totalAt]![j]);
      if (!total) continue;
      const parts = rows.flatMap((r, i) => (i === totalAt ? [] : [cellNumber(r[j])]));
      const nums = parts.filter((x): x is { n: number; unit: string } => x !== null && x.unit === total.unit);
      // 列里有不是纯数字的格（写了说明、待填）：不比
      if (nums.length < 2 || nums.length !== parts.filter((x, i) => String(rows.filter((_, k) => k !== totalAt)[i]?.[j] ?? "").trim() !== "").length) continue;
      const sum = nums.reduce((a, x) => a + x.n, 0);
      if (Math.abs(sum - total.n) > 0.005 * Math.max(1, Math.abs(total.n)) && Math.abs(sum - total.n) >= 0.01) {
        const fmt = (n: number) => `${(Number.isInteger(n) ? String(n) : n.toFixed(2)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${total.unit}`;
        out.push({ kind: "table_sum", where, text: `${cols[j] || `第 ${j + 1} 列`}：合计 ${fmt(total.n)}`, fix: `各行之和是 ${fmt(sum)}，与合计 ${fmt(total.n)} 不一致：逐项复算（单价 × 数量、比例 × 总价）后改正有错的行或合计，正文里引用的同一金额一并改` });
      }
    }
  });
  return out;
}

/**
 * 修改轮之后由系统再核一遍的文字毛病（V55 m07：补写的一句里夹着“evidence”，同一段同一句话说了两遍，交付前检查当时报不到、之后也没人再看）：
 * 夹杂的英文单词、改写后没删干净的重复。材料里本来就有的英文（产品名、账号名）不算。
 * 重复一律只作提示、由复核人看：义务条款、决议条款只差一个主体或对象，本来就长得像，当成确定错误去删会丢掉一项义务。首字母大写的英文多半是产品、标准的名称，也只作提示。
 */
export function leftoverWording(title: string, sections: readonly DeliverableSection[], inSources: (word: string) => boolean): { where: string; text: string; problem: string; fix: string; judge?: boolean }[] {
  return checkDeliverable(title, sections)
    .issues.filter((i) => i.kind === "repeat" || i.kind === "foreign_word")
    .flatMap((i) => {
      if (i.kind === "repeat") return [{ where: i.where, text: i.text, problem: `“${i.text}”与前面一句说的是同一件事，改写后原句没有删干净`, fix: `${i.fix}。两句只差主体、对象或事项的（“不得向第三方披露”与“不得向关联方披露”），是两件事，都留下`, judge: true }];
      const word = /“([A-Za-z]+)”/.exec(i.fix)?.[1] ?? "";
      return word && !inSources(word) ? [{ where: i.where, text: i.text, problem: `正文里夹着英文“${word}”（“${i.text}”）`, fix: "改成对应的中文；确是专有名称的，写明是什么的名称", ...(/[A-Z]/.test(word) ? { judge: true } : {}) }] : [];
    });
}

/**
 * 月均工资没写期间（V55 真实任务 m25）：答辩书与测算表写了月平均工资的数，从头到尾没有写是哪几个月的平均，
 * 期间取错（按未休年度而不是按离职前十二个月）律师也看不出来。整份文书有一处写明起止月份就不报。
 */
const MONTH_RANGE = /\d{4}\s*年\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?\s*(?:起|份)?\s*(?:至|到|—|–|-|～|~)\s*(?:\d{4}\s*年\s*)?\d{1,2}\s*月|\d{4}\s*年\s*\d{1,2}\s*(?:至|到|—|–|-|～|~)\s*\d{1,2}\s*月|\d{4}[-.\/]\d{1,2}\s*(?:至|到|—|–|～|~)\s*\d{4}[-.\/]\d{1,2}/;
const MONTHLY_AVG = /(?:月(?:平)?均工资|月平均工资|平均月工资|平均工资)[^。；\n]{0,24}?\d[\d,]{3,}(?:\.\d{1,2})?\s*元/;
/** 社会平均工资、封顶基数：不是本人的工资，没有“哪十二个月”可写。 */
const PUBLIC_WAGE = /(?:当地|本市|本省|本区|全市|全省|全国|社会|在岗|城镇|全口径|就业人员|职工|[省市]\s*\d{4}\s*年)[^。；]{0,16}平均工资|三倍|封顶/;
/** 别人主张的数：没写期间是他的事。 */
const CLAIMED_WAGE = /(?:对方|被?申请人|原告|被告|员工|劳动者|公司|单位)[^。；]{0,6}(?:主张|称|认为|自述|陈述)/;
const LABOR_DOC = /经济补偿|赔偿金|未休年休假|加班工资|加班费|劳动合同|用人单位|日工资/;
export function wagePeriodIssue(texts: readonly { where: string; text: string }[]): { where: string; text: string; problem: string; fix: string } | null {
  if (!texts.some((t) => LABOR_DOC.test(t.text)) || texts.some((t) => /误工(?:费|损失)|交通事故/.test(t.text))) return null;
  // 按句看：同一段里对方主张一句、我方算出来一句
  const hit = texts.flatMap((t) => t.text.split(/(?<=[。；\n])/).map((x) => ({ where: t.where, text: x }))).find((t) => MONTHLY_AVG.test(t.text) && !PUBLIC_WAGE.test(t.text) && !CLAIMED_WAGE.test(t.text));
  if (!hit || texts.some((t) => (/工资|收入/.test(t.text) && MONTH_RANGE.test(t.text)) || /(?:解除|终止|离职|辞退|支付)[^。；]{0,8}?前的?\s*(?:12|十二)\s*个月/.test(t.text))) return null;
  return {
    where: hit.where,
    text: MONTHLY_AVG.exec(hit.text)![0],
    problem: "写了月均工资的数，整份文件没有写明是哪几个月的平均",
    fix: "写明起止月份并核对期间：经济补偿、赔偿金按解除或终止前十二个月，未休年休假工资按支付前（离职的为离职前）十二个月并剔除加班工资，不按未休的那一年度",
  };
}

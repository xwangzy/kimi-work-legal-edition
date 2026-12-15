/**
 * 案件类型与要件清单（V55 恢复范围第 2 项，04 §3.4“要件与证明”、03 §3 案件类型包）。
 * 一个类型包只放确定的东西：这一类案件常见的请求与抗辩各有哪些要件、一般由谁举证、常用什么证据、依据在哪一条。
 * 它只给“要件与证明”页一个起点：律师照本案增删；举证责任有约定或特别规定的由律师改。
 * 内容由本仓库编写，`reviewed_by` 在有执业律师书面审定之前一直为空——界面如实写“未经外部律师审定”。
 */
export const CASE_TYPES = {
  sale: "买卖合同纠纷",
  labor: "劳动争议",
  loan: "民间借贷纠纷",
  construction: "建设工程合同纠纷",
  lease: "租赁合同纠纷",
  service: "服务、承揽、委托合同纠纷",
  equity: "公司与股权纠纷",
  ip: "知识产权纠纷",
  tort: "侵权责任纠纷",
  family: "婚姻家事",
  medical: "医疗纠纷",
  criminal: "刑事",
  other: "其他",
} as const;
export type CaseType = keyof typeof CASE_TYPES;
export const isCaseType = (v: unknown): v is CaseType => typeof v === "string" && Object.hasOwn(CASE_TYPES, v);

/** 举证方：提出这项请求或抗辩的一方 / 对方 / 依规定由用人单位。 */
export type Burden = "proposer" | "other" | "employer";
export interface PackElement {
  key: string;
  text: string;
  burden: Burden;
  basis: string;
  usual: string;
}
export interface PackClaim {
  key: string;
  title: string;
  /** 请求（起诉一方）或抗辩（答辩一方） */
  kind: "claim" | "defence";
  /** 认争点用的词：争点文字里出现任一个即对上 */
  match: RegExp;
  elements: readonly PackElement[];
}
export interface CasePack {
  type: CaseType;
  version: string;
  reviewed_by: string | null;
  claims: readonly PackClaim[];
  pitfalls: readonly string[];
}

const SALE: CasePack = {
  type: "sale",
  version: "1.0.0",
  reviewed_by: null,
  claims: [
    {
      key: "price",
      title: "请求支付货款",
      kind: "claim",
      match: /货款|价款|欠款|支付(?!.{0,4}(?:逾期|违约)).{0,10}款/,
      elements: [
        { key: "contract", text: "双方之间有买卖合同关系，合同已生效", burden: "proposer", basis: "民法典第四百九十条、第五百零二条；买卖合同司法解释第一条", usual: "合同、订单、对账单、往来邮件与聊天记录" },
        { key: "delivery", text: "出卖人已按约交付标的物", burden: "proposer", basis: "民法典第五百九十八条；买卖合同司法解释第五条", usual: "送货单、签收单、运单、入库单、验收记录" },
        { key: "amount", text: "价款数额与计算方法", burden: "proposer", basis: "民法典第六百二十六条", usual: "合同价格条款、结算单、对账单、发票（发票一般不能单独证明已交付）" },
        { key: "due", text: "付款期限届满或付款条件成就", burden: "proposer", basis: "民法典第六百二十八条", usual: "合同付款条款、验收证明、开票与催款记录" },
      ],
    },
    {
      key: "breach",
      title: "请求支付违约金或逾期付款损失",
      kind: "claim",
      match: /违约金|逾期|利息|损失/,
      elements: [
        { key: "breach", text: "对方有违约行为（逾期付款、逾期交货等）", burden: "proposer", basis: "民法典第五百七十七条", usual: "履行期限条款、催告函、实际付款或交货记录" },
        { key: "clause", text: "违约金约定或损失的计算依据", burden: "proposer", basis: "民法典第五百八十五条；买卖合同司法解释第十八条", usual: "违约条款、损失凭证、利率依据" },
        { key: "loss", text: "没有约定时的实际损失及因果关系", burden: "proposer", basis: "民法典第五百八十四条", usual: "替代交易合同、停工记录、费用凭证" },
      ],
    },
    {
      key: "paid",
      title: "抗辩：已经付款",
      kind: "defence",
      match: /已(经)?(付|支付|清偿|结清)/,
      elements: [
        { key: "payment", text: "付款的事实与数额", burden: "proposer", basis: "民事诉讼法司法解释第九十一条", usual: "银行回单、收据、对账单" },
        { key: "identity", text: "所付款项就是本合同项下的款项", burden: "proposer", basis: "民法典第五百六十条", usual: "付款附言、对账单、往来确认；双方另有交易的须区分" },
      ],
    },
    {
      key: "quality",
      title: "抗辩：标的物数量或质量不符合约定",
      kind: "defence",
      match: /质量|瑕疵|数量|不合格|少交|未交付|未全部/,
      elements: [
        { key: "standard", text: "约定的数量、质量标准", burden: "proposer", basis: "民法典第六百一十五条、第六百一十六条", usual: "合同质量条款、技术协议、封样、国家或行业标准" },
        { key: "defect", text: "交付的标的物不符合标准", burden: "proposer", basis: "民法典第六百一十五条、第六百一十七条；民事诉讼法司法解释第九十一条", usual: "检验报告、鉴定意见、现场记录、退换货记录" },
        { key: "notice", text: "在约定或合理期限内通知了出卖人", burden: "proposer", basis: "民法典第六百二十条、第六百二十一条", usual: "质量异议函、邮件、聊天记录及送达凭证" },
      ],
    },
    {
      key: "order",
      title: "抗辩：付款条件未成就或对方应先履行",
      kind: "defence",
      match: /条件(未|没有|尚未)|先履行|同时履行|抗辩权|拒绝付款/,
      elements: [
        { key: "sequence", text: "双方互负债务及先后履行顺序", burden: "proposer", basis: "民法典第五百二十五条、第五百二十六条", usual: "合同履行顺序条款" },
        { key: "unperformed", text: "对方未履行或履行不符合约定", burden: "proposer", basis: "民法典第五百二十六条", usual: "未交货、未开票、未验收的记录；未开发票能否拒付要看合同有没有约定为付款条件" },
      ],
    },
    {
      key: "penalty",
      title: "抗辩：违约金过高，请求调减",
      kind: "defence",
      match: /违约金.{0,6}(过高|调减|减少|调整)/,
      elements: [
        { key: "excess", text: "约定的违约金过分高于造成的损失", burden: "proposer", basis: "民法典第五百八十五条第二款；合同编通则司法解释第六十四条、第六十五条", usual: "守约方损失的情况、同期利率、合同履行程度" },
      ],
    },
    {
      key: "limitation",
      title: "抗辩：超过诉讼时效",
      kind: "defence",
      match: /时效/,
      elements: [
        { key: "start", text: "时效起算日与届满日", burden: "proposer", basis: "民法典第一百八十八条", usual: "合同付款期限、最后一次对账或付款的时间" },
        { key: "interrupt", text: "没有中断、中止（由主张中断的一方举证）", burden: "other", basis: "民法典第一百九十四条、第一百九十五条", usual: "催款函及送达凭证、还款记录、承诺还款的聊天记录" },
      ],
    },
  ],
  pitfalls: [
    "只有增值税发票、没有送货与签收凭证的，一般不足以证明已经交付（买卖合同司法解释第五条）。",
    "送货单签收人不是约定收货人的，要补授权、职务或交易习惯的证据。",
    "诉讼时效抗辩原则上应在一审提出；二审才提出的，除有新的证据外一般不予支持。",
    "承认收到货物但对数量有异议时，写清楚承认的数量，不要笼统承认“已交付”。",
  ],
};

const LABOR: CasePack = {
  type: "labor",
  version: "1.0.0",
  reviewed_by: null,
  claims: [
    {
      key: "relation",
      title: "请求确认劳动关系",
      kind: "claim",
      match: /劳动关系/,
      elements: [
        { key: "manage", text: "劳动者接受用人单位的管理、从事其安排的有报酬的劳动", burden: "proposer", basis: "劳动合同法第七条", usual: "工作证、考勤、工作群记录、社保缴费记录、证人证言" },
        { key: "records", text: "工资支付凭证、招工登记、考勤记录等用人单位掌握的材料", burden: "employer", basis: "劳动争议调解仲裁法第六条", usual: "工资表、入职登记表、考勤表；单位不提供的承担不利后果" },
      ],
    },
    {
      key: "dismissal",
      title: "请求违法解除劳动合同赔偿金",
      kind: "claim",
      match: /违法解除|赔偿金|解除劳动合同/,
      elements: [
        { key: "fact", text: "劳动关系存在，且解除由用人单位作出", burden: "proposer", basis: "劳动合同法第四十八条、第八十七条", usual: "解除通知、离职证明、聊天记录" },
        { key: "ground", text: "解除的理由成立、程序合法（含通知工会）", burden: "employer", basis: "劳动争议司法解释（一）第四十四条、第四十七条；劳动合同法第三十九条、第四十三条", usual: "规章制度及公示记录、违纪证据、工会意见、送达凭证" },
        { key: "base", text: "工作年限与月工资基数", burden: "proposer", basis: "劳动合同法第四十七条、第八十七条", usual: "入职材料、离职前十二个月的工资流水" },
      ],
    },
    {
      key: "overtime",
      title: "请求加班费",
      kind: "claim",
      match: /加班/,
      elements: [
        { key: "fact", text: "有加班的事实", burden: "proposer", basis: "劳动争议司法解释（一）第四十二条", usual: "考勤记录、加班审批、工作消息的时间" },
        { key: "held", text: "加班的证据由用人单位掌握而不提供", burden: "employer", basis: "劳动争议司法解释（一）第四十二条", usual: "先由劳动者证明单位掌握该证据" },
        { key: "base", text: "加班工资的计算基数与已付数额", burden: "employer", basis: "劳动法第四十四条；工资支付凭证由单位保存", usual: "工资表、劳动合同约定、规章制度" },
      ],
    },
    {
      key: "double",
      title: "请求未签书面劳动合同的二倍工资",
      kind: "claim",
      match: /二倍工资|双倍工资|未签.{0,6}合同/,
      elements: [
        { key: "period", text: "用工之日起超过一个月不满一年没有订立书面劳动合同", burden: "proposer", basis: "劳动合同法第八十二条", usual: "入职时间证据；已订立的由单位出示合同" },
        { key: "cause", text: "未订立的原因（劳动者拒绝订立的由单位举证）", burden: "employer", basis: "劳动合同法实施条例第五条、第六条", usual: "书面催告、拒签记录" },
      ],
    },
    {
      key: "rules",
      title: "抗辩：劳动者严重违反规章制度",
      kind: "defence",
      match: /违反.{0,8}(制度|纪律)|违纪|旷工/,
      elements: [
        { key: "rule", text: "规章制度经民主程序制定并已公示或告知", burden: "employer", basis: "劳动合同法第四条；劳动争议司法解释（一）第五十条", usual: "职工代表大会记录、培训签到、员工手册签收" },
        { key: "act", text: "违纪事实存在且达到“严重”", burden: "employer", basis: "劳动合同法第三十九条第二项", usual: "考勤、调查笔录、书面检查、监控" },
      ],
    },
    {
      key: "limitation",
      title: "抗辩：超过仲裁时效",
      kind: "defence",
      match: /时效/,
      elements: [
        { key: "start", text: "权利被侵害之日与申请仲裁之日", burden: "proposer", basis: "劳动争议调解仲裁法第二十七条", usual: "解除通知日期、欠薪起止月份；拖欠劳动报酬的，关系存续期间不受一年限制，终止的自终止之日起一年内提出" },
      ],
    },
  ],
  pitfalls: [
    "仲裁时效在仲裁阶段没有提出、到诉讼阶段才提出的，人民法院一般不予支持。",
    "解除理由以解除通知书上写的为准，诉讼中再补充新的理由一般不被采纳。",
    "经济补偿与违法解除赔偿金不同时适用；两项都写的，分清主位与备位。",
    "各地对加班工资基数、二倍工资时效起算的口径不一，写明适用的地方规定。",
  ],
};

export const PACKS: Readonly<Partial<Record<CaseType, CasePack>>> = Object.freeze({ sale: SALE, labor: LABOR });

const HINTS: readonly [CaseType, RegExp][] = [
  ["criminal", /刑事|起诉意见书|公诉|被告人|犯罪嫌疑/],
  ["labor", /劳动(争议|仲裁|关系|合同)|工伤|违法解除|加班费/],
  ["family", /离婚|抚养|继承|婚姻/],
  ["medical", /医疗(损害|纠纷|事故)|病历/],
  ["construction", /建设工程|施工合同|工程款|分包/],
  ["loan", /民间借贷|借条|借款合同/],
  ["lease", /租赁(合同)?|租金/],
  ["ip", /著作权|商标|专利|侵害.{0,6}权/],
  ["equity", /股权|股东|公司决议|增资/],
  ["sale", /买卖合同|购销|采购合同|供货|货款/],
  ["service", /服务合同|承揽|委托合同|技术开发/],
  ["tort", /侵权|人身损害|交通事故/],
];
/** 按事项名称与材料名称认一个案件类型；只作建议，律师点了才算。 */
export function guessCaseType(texts: readonly string[]): CaseType | null {
  const all = texts.join("\n");
  return HINTS.find(([, re]) => re.test(all))?.[0] ?? null;
}

/** 争点文字对上哪一项请求或抗辩。对不上返回 null（不猜）。 */
export function packClaimFor(type: CaseType | null, issueType: string, side: "claimant" | "respondent" | null, text: string): PackClaim | null {
  const pack = type ? PACKS[type] : undefined;
  if (!pack) return null;
  // 对方主张在我方是答辩方时是“请求”，我方是起诉方时是“抗辩”；我方主张相反
  const kind = side === null ? null : (issueType === "ours") === (side === "claimant") ? "claim" : "defence";
  const pool = pack.claims.filter((c) => kind === null || c.kind === kind);
  // 更具体的写在后面（违约金过高 在 违约金 之后）：取匹配到的字最多的一个
  let best: { c: PackClaim; n: number } | null = null;
  for (const c of pool) {
    const m = c.match.exec(text);
    if (m && (!best || m[0].length > best.n)) best = { c, n: m[0].length };
  }
  return best?.c ?? null;
}

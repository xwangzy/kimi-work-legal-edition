/**
 * 自然人姓名识别（第 02 篇 §8.3：“自然人姓名的识别靠当事人词典 + 实体识别，漏识别的姓名仍会出站，L3a 事项须人工核对词典”）。
 *
 * G0 实现（规则，不依赖模型）：
 * 1. 当事人词典与事项令牌表中已有的自然人姓名：全文精确匹配（长者优先）；
 * 2. 角色词之后的姓名：原告/被告/申请人/甲方/法定代表人/委托代理人/证人/联系人/户名……（可跳过冒号与括注）+ 姓氏 + 1–2 字；
 * 3. 称谓之前的姓名：……先生/女士/律师/法官/经理……；
 * 4. 本段识别出的姓名在全文再匹配一遍（同一份材料里无上下文的出现也替换）。
 * 覆盖扩展（审计 P1-3，2026-10-13）：
 * 5. 音译名（含“·”及其变体“•‧・･∙⋅”与全角句点）：角色词之后，或其后紧跟称谓/言语动词时识别；词典命中照常（分隔符不计）；
 * 6. 拉丁字母姓名（“John Smith”“Zhang San”，2–4 个首字母大写或全大写的词）：**只在角色词之后**识别，含机构词（Inc/Ltd/Group……）的不算；
 * 8. 表头写法（姓名后紧跟性别、身份证号或联系电话说明，见 headerNames）。
 * 7. 昵称与职务称呼（老王、小李、王总、李工、张律、刘董、陈经理、赵主任……）：**只在该姓氏属于已知自然人**（词典、令牌表、本段识别）时识别，
 *    作为独立的值获得代号；称呼取称呼表中的最长匹配（“王总经理”整体识别），其后若紧跟会改变词义的字（“王总监”“王总是”“李工程”）则整段不识别。
 * 9. 职务、岗位、部门称谓之后的姓名（仓库管理员赵丽娟、业务员孙浩然、采购部 王晓雯；第 74 批，见 jobNameAt）：比角色词收得严，不确定的交二次检测；
 * 10. “全名（以下简称“赵姐 / 老周”）”：简称是同姓的昵称形态时，括号前的是自然人全名（见 definedNicknameNames）。
 * 11. 已识别姓名之后用“、 / 和 / 及 / 与”并列的姓名；“与 / 和 / 同 / 跟 + 姓名 + 共同行为（签约、协商、见面……）”里的姓名（第 75 批 S-7，见 enumeratedNames、pairedActionNames）：
 *     读名同职务那一支（jobNameAt）一样严，同一段文字里有它是机构、地名的写法时不认。
 * 偏向召回：误把普通词替换为代号只影响可读性（界面与交付件会还原），漏识别则姓名出站——漏识别率在合成测试集上如实报告。
 */
import { surnameAt } from "./surnames.ts";
import { shapeFold, softenSingleBreaks, VariantMatcher } from "./variants.ts";
import { idCardValid, type Hit } from "./patterns.ts";
import { contextNames } from "./context-names.ts";

const CJK = /[一-龥]/;

/** 不会出现在“名”位置的功能字、动词与常见后接字（宁可截短：截短的姓名仍会被识别为姓名并替换）。 */
const STOP = new Set([
  ..."诉称于与和及等的在向将已系为是因对同把被所曾自从经由以之签共均都也又还就并即则但而或认主提要请不未没应可能会说表承确拒支付借欠归交收出购买卖租住现户身男女年月日族名某方人辩述作起上下中内外前后时处至到去来给让叫每各该此其他她它们这那有无非合字盖章代委托申执行判决裁调解协议书证据材料院庭审案件号元万亿省市区县镇乡村路街楼室栋公司厂店行",
]);

/**
 * STOP 中常作名字用字的字（“张明月”“王建中”“李方”“王羲之”）：只在姓名有明确的右边界时才允许出现在名字里——
 * 角色词后的姓名紧跟标点、空白或文末，或称谓、言语动词、身份信息之前的姓名。否则按 STOP 截短会漏出名字的末字（S8 进所评测发现）。
 * 不含助词与后缀（等、的、某、们、人……）：“张三等，”仍取“张三”。
 */
// 复核 S6A-04：去掉“均、至、日、方”——“施工方”“甲方”“于近日”“均”这类功能写法太常见，宁可让“张晓方”的“方”照旧截短
// V13 第 38 批：加“行”（景行、知行、慎行；“申请人：方景行，男”原先截成“方景”，劳动案员工姓名送给模型成了“〔自然人〕行”）
const NAME_OK = new Set([..."月年中之承元万章栋镇路庭书申行"]);
/** 名字（1–2 字）：都是汉字；STOP 字只允许作两字名的末字且须在 NAME_OK 内（单字名“王月”与“官方”“许可”难以区分，宁可不认）。 */
const GIVEN_NOT = new Set([
  "双方", "各方", "对方", "我方", "他方", "己方", "一方", "三方", "多方", "四方", "八方", "本月", "当月", "次月", "每月", "当日", "次日", "本年", "当年", "次年",
]);
/** 角色与身份词不是名字（“由律师确认”“向股东转让”“董事和监事”；v9.4 第 25 批：方法正文与内核说明里的误认）。 */
const ROLE_GIVEN = new Set(["律师", "法官", "股东", "董事", "监事", "员工", "职工", "一项"]);
/**
 * 不会出现在名字里的字（与 STOP 不同：不论边界都不放宽）：虚词、疑问词与法律文书常见动词的用字
 * （“遇到时告知律师”“上诉范围须律师确认”“正文只写律师告知的”“内容待律师判断”“以哪一份为准时问律师”“合并成一项说明”）。
 * v9.4 第 25 批：方法正文与内核说明随每个任务发出，这些误认会把“任务”“修订”一类词换成自然人代号。
 */
// 复核 Q7-04：“项”“监”作名字用字（王项明、王监军），不放进来——“合并成一项”“董事和监事”由 GIVEN_NOT、ROLE_GIVEN、常见词挡
const NOT_GIVEN = new Set([..."且须只取写待按问询告哪些赔偿者谁"]); // 第 79 批：“由谁完成”（方法正文）
/**
 * STOP 里的介词、连词（V13 第 38 批）：句法上必须带宾语，不会直接落在标点或文末之前——“法定代表人钱季同。”的“同”只能是名字末字。
 * 原先按 STOP 截成“钱季”，送给模型的是“〔自然人·…〕同。”，起草的协议首部把客户法定代表人写成“钱季”（V10 V15 评分律师：首页第一段必须改）。
 * 只在两字名末字、且右边紧跟标点、空白、文末或言语类动词时放宽（称谓作右边界不放宽：“张三同律师一起”）。
 */
const NAME_END_BEFORE_PUNCT = new Set([..."同和与及向对把被将从由以跟给为"]);
const givenOk = (given: string, loose = true, punct = false) => {
  if (GIVEN_NOT.has(given) || ROLE_GIVEN.has(given)) return false;
  const cs = [...given];
  // loose = 右边界是标点、文末、称谓或身份信息；言语动词与出庭类动词作右边界时不放宽（“李四方辩称”不能读成“李四方”）
  return (
    cs.length >= 1 &&
    cs.every((c, i) => CJK.test(c) && !NOT_GIVEN.has(c) && (!STOP.has(c) || (loose && i === 1 && cs.length === 2 && (NAME_OK.has(c) || (punct && NAME_END_BEFORE_PUNCT.has(c))))))
  );
};

/**
 * 强证据下的名字（V14 第 39 批）：函件与纪要表头冒号之后、括注职务之前，“周以宁”“叶书禾”这类名字里的“以”“书”在 STOP 里，
 * givenOk 不收。强证据下放宽为：都是汉字、不含 NOT_GIVEN、不是“双方”“律师”一类词，STOP 字至多一个。
 */
const strongGivenOk = (given: string) => {
  if (GIVEN_NOT.has(given) || ROLE_GIVEN.has(given)) return false;
  const cs = [...given];
  return cs.length >= 1 && cs.length <= 2 && cs.every((c) => CJK.test(c) && !NOT_GIVEN.has(c)) && cs.filter((c) => STOP.has(c)).length <= (cs.length === 2 ? 1 : 0);
};

/**
 * 常见名字用字（中档依据须至少含一个）：列举、名词并列与技术文字里“姓氏字 + 普通字”的组合（成果、解析、边界）由此排除。
 * 二次检测（candidates.ts）用它定中档置信度；规则识别的言语动词分支（只有“后面跟言语动词”这一条弱证据）也要求至少含一个（V13 第 38 批）。
 * 用字罕见的姓名在强证据（角色词、称谓、表头与身份信息、当事人名单）下照常认出。
 */
export const GIVEN_CHARS = new Set([
  ..."伟芳娜敏静丽强磊军洋勇艳杰娟涛明超秀霞平刚桂英华玉萍红鹏辉玲建国文斌宇浩凯健俊帆帅旭宁龙林欢阳佳晨婷雪琳晶颖倩蕾",
  ..."梅琴兰凤莉燕丹荣慧峰波亮飞彬鑫毅彤蓉薇菲璐瑶怡欣悦妍婕媛嫣娇嘉琪琦瑾瑜璇琼珊珍珠贞淑贤惠洁澜涵润泽",
  ..."海江河川山岩松柏桐楠榕梓杨柳枫桦森炎焱煜烨灿炜晖曦昊旻晟晓昕暄春夏秋冬晴虹霖霏露霜雯震雷云星辰",
  ..."东南正义仁礼智信忠孝德诚志远航腾达功胜福禄寿喜贵富康泰祥瑞吉庆乐怀思恩爱诗琴",
  ..."彪豪雄伦博学士元亨昌盛兴旺隆顺玮琛璋琰琨瑛璟珺珂玥瑗钰铭锦锋钧鸿鹤鹰麟骏驰骁",
  ..."永长青新晗笛竹筠菁芝芸芷茜茹荷莎莹萌蔚蓓蕊艺苒若萱紫翠碧",
  ..."娥婉婧婵姗姝姣姿威妮妤娅娴雅美俏可如意宏洪弘鸿童潼瞳",
  ..."立力利励俐礼亮良凌灵铃岭",
  // V13 第 38 批：言语动词分支也用这张表后补的常见名字用字（召回用例“据曹雨回忆”“聂雨证实”；历次材料“林岚表示”“周叙白称”一类）。
  // 不收“然、白、子、心、安”这类易与前一字组成常用词的字（“当然表示”“明白称”）
  ..."雨岚卓昀屹宸轩睿哲梦熙锐舒逸蕙沁叙",
]);
/** 姓名之前若是这些字，优先取较短的候选（“和王明律师”取“王明”而不是“和王明”）。 */
const FUNCTION_BEFORE = new Set([..."和与及同跟给向对由被把让请找叫是为因从在将等的了及或并而且就也都还又经据按向至到即"]);

/**
 * 也是姓氏的连词、介词与情态词（V13 第 38 批真实走查 W6）：只凭“后面跟言语动词”或“紧跟在角色词后”这类弱证据时不当姓氏读。
 * 起草的技术服务合同第 12.4 条“……，应事先说明依据”认出“应事先”、起草说明“由财务确认发票类型”认出“由财务”，学进事项令牌表后，
 * 第 10.4 条“乙方应事先在附件五中披露”送给模型成了“乙方〔自然人〕在附件五中披露”；独立复核据此报“文字残缺”，最终答复让律师删去“事先”。
 * 历次 828 份真实材料与成果里，这类字作姓氏的识别结果约 70 个不同值（和期限、和完成、应聘、应事先、和财务、向贵、由指定……），
 * 没有一个是真名（“向德隆确认”“由锦漪委派”的德隆、锦漪是公司字号）。真名照常由强证据认出：角色词后有冒号或空白（“证人：应晓明，”）、
 * 称谓（“向东律师”）、身份信息（“由志强，男”）、当事人名单。不含“于”：于是常见姓氏，误认少（“于当”1 次）。
 */
const FUNCTION_SURNAMES = new Set([..."和与及同跟由应向将从以为把被让给在经据按对"]);
/**
 * 角色词后不带分隔直接接这些字，是连词、介词（“负责人和期限”“财务负责人由锦漪委派”“员工和家属”），不是姓氏。
 * 不含“应”（另有合同角色规则）、“于”“向”（常见姓氏，第 29 批用例锁定“被告向乙明于 2025 年 3 月借款”照常认出）。
 */
const CONJ_AFTER_ROLE = new Set([..."和与及同跟或由对把被将从以为给让"]);
/** 诉讼文书的当事人角色词：裁判文书惯于不加标点直接接姓名（“原告和联辉于 2025 年 3 月签约”，第 29 批用例），上一条不适用。 */
const LITIGATION_ROLES = new Set(["再审申请人", "被申请人", "申请执行人", "被执行人", "申请人", "被上诉人", "上诉人", "原审原告", "原审被告", "原审第三人", "第三人", "原告", "被告人", "被告", "被申诉人", "申诉人", "起诉人", "反诉原告", "反诉被告", "犯罪嫌疑人", "被害人", "受害人", "证人"]);

/** 角色词（之后跟姓名）。 */
const ROLE_CUES = [
  "再审申请人", "被申请人", "申请执行人", "被执行人", "申请人", "被上诉人", "上诉人", "原审原告", "原审被告", "原审第三人", "第三人",
  "原告", "被告人", "被告", "被申诉人", "申诉人", "起诉人", "反诉原告", "反诉被告", "犯罪嫌疑人", "被害人", "受害人", "死者",
  "甲方", "乙方", "丙方", "丁方", "出借人", "借款人", "贷款人", "担保人", "保证人", "抵押人", "出质人", "质押人", "债权人", "债务人",
  "法定代表人", "负责人", "授权代表", "委托代理人", "诉讼代理人", "法定代理人", "代理人", "委托人", "受托人", "监护人", "被监护人",
  "证人", "鉴定人", "当事人", "联系人", "收款人", "付款人", "收件人", "寄件人", "户名", "开户名", "姓名", "户主", "持卡人", "开户人",
  "买受人", "出卖人", "买方", "卖方", "出租人", "承租人", "转让方", "受让方", "转让人", "受让人", "发包人", "承包人", "劳动者", "员工",
  "职工", "配偶", "丈夫", "妻子", "之夫", "之妻", "父亲", "母亲", "儿子", "女儿", "之子", "之女", "继承人", "被继承人", "股东", "董事", "监事",
  "总经理", "经理", "董事长", "签字人", "签署人", "经办人", "投保人", "被保险人", "受益人", "介绍人", "见证人", "担任", "签名",
  // V55 分析台用例：送货单“签收人王建国。”不带冒号时没认出（签收人原来按函件表头只认冒号）。买卖纠纷的单据几乎都这么写
  "签收人", "收货人", "提货人", "送货人", "交货人", "验收人", "经手人",
];

/**
 * 往来函件与会议纪要的表头（V14 第 39 批真实走查 A：客户邮件“发件人：钟启衡（……董事长）”“抄送：周以宁（……销售总监）”、
 * 会谈纪要“檀屿参会：周以宁（销售总监）、韩策（财务经理）、顾言（质量负责人）”“记录：周以宁”里的 5 个自然人一个都没认出，
 * 以真名发给了模型）。这些词也常作普通动词（“记录显示”“主持召开”），只在后面紧跟冒号或空白时读姓名。
 */
const HEADER_LABELS = new Set([
  "发件人", "发信人", "抄送", "抄送人", "密送", "记录人", "记录", "整理人", "参会人员", "参会人", "参会", "与会人员", "出席人员", "出席", "列席人员", "列席",
  "主持人", "主持", "审核人", "审批人", "批准人", "报告人", "汇报人", "对接人", "承办人", "联络人", "接待人", "送达人", "拟稿人", "核稿人", "访谈对象", "受访人", "访谈人",
  // 第 57 批全量验收（D-232）：劳动卡访谈记录“接待律师：许蔓 （本记录……）”没认出（“律师”只作姓名之后的称谓）
  // V55 分析台真实模型走查：送货单“收货人签收：王建（禾丰仓库）”、验收单“甲方代表签字：刘军（工程部）”没认出，真名发给了模型
  "签收", "签字",
  // 同一次把评测材料 110 份全扫一遍查出的：对账函“经办：”、合同“代表：”“卖方代表：”、访谈“来访人：”、情况说明“说明人：”、微信“对话：”、庭审笔录“审判员：”“书记员：”
  "经办", "代表", "委派代表", "来访人", "说明人", "对话", "对话人", "审判员", "审判长", "书记员", "法官助理", "人民陪审员",
  "接待律师", "承办律师", "经办律师", "主办律师", "代理律师", "值班律师",
]);
ROLE_CUES.push(...HEADER_LABELS);

/** 合同当事人代称：其后须有冒号、空白或括注才读姓名（第 35 批）。 */
const PARTY_LABELS = new Set(["甲方", "乙方", "丙方", "丁方", "买方", "卖方", "转让方", "受让方"]);
/** 合同方内序号的天干字（“丁一、丁二”）与序号数字（第 76 批）。 */
const ORDINAL_STEM = new Set(["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛"]);
const ORDINAL_NO = /^[一二三四五六七八九十]$/;
/** 合同当事人的角色词：其后直接接的“应”是“应当”（第 35 批）。 */
const CONTRACT_ROLES = new Set(["签收人", "收货人", "提货人", "送货人", "交货人", "验收人", "经手人", "甲方", "乙方", "丙方", "丁方", "出借人", "借款人", "贷款人", "担保人", "保证人", "抵押人", "出质人", "质押人", "债权人", "债务人", "买受人", "出卖人", "买方", "卖方", "出租人", "承租人", "转让方", "受让方", "转让人", "受让人", "发包人", "承包人", "劳动者", "员工", "职工", "股东", "董事", "监事", "投保人", "被保险人", "受益人", "委托人", "受托人"]);

/** 称谓（之前跟姓名）：只用强指向个人的称谓；“经理”“主任”之类前面常是部门词，改在角色词里处理（“总经理王某”）。 */
const HONORIFICS = ["先生", "女士", "小姐", "夫人", "律师", "法官", "检察官", "书记员", "审判员", "审判长", "人民陪审员", "老师", "医生", "同志"];

/** 以姓氏字开头的常见词：不是姓名（“项目经理”“公司法务”）。 */
const COMMON_WORDS = new Set([
  // 第 79 批真实尽调材料：“向原告时任法定代表人邰立仁发送邮件”把“时任法”认成姓名
  "时任", "现任", "原任", "曾任", "历任",
  // V14 第 39 批（访谈纪要的冲突主体表把“那边”列成自然人）：指代与处所词
  "那边", "这边", "那里", "这里", "那时", "这时",
  // 同批（临时股东会文件）：“董事”学进事项令牌表，董事会文件名成了“临时〔自然人〕会”；“联系人：董事长秘书”认出“董事长”
  "董事", "监事", "董秘",
  // 第 35 批真实走查 R3：合同、劳动文书里紧跟在“员工、劳动者、出租人”等角色词后的常用词（首字恰好是姓氏）；“劳动”误登记成人名后，“劳动合同法”“劳动争议”全被换成代号
  "劳动", "劳务", "劳资", "计算", "付款", "车间", "利息", "利润", "余款", "林木", "许诺", "计划", "计费", "谈妥", "白天", "白班", "毛利", "罗列", "夏季",
  "任职", "程度", "成员", "成果", "季节", "康复", "卫生", "齐全", "齐备", "储存", "储备", "申报", "晋升", "易耗", "甘愿", "万一", "万分", "安置", "安保",
  "苗木", "封存", "甄别", "时限", "时点", "包装", "包干", "宁愿",
  "项目", "公司", "公民", "公众", "公开", "公告", "公证", "公平", "公安", "公章", "公务", "区域", "国家", "国际", "国内", "国有", "全国", "全部",
  "全体", "全额", "时间", "时候", "时效", "文件", "文书", "文字", "安全", "安排", "安装", "明确", "明细", "平台", "平等", "原告", "原审",
  "原件", "原因", "原则", "信息", "信用", "信托", "由于", "云端", "来源", "南方", "和解", "和谐", "成立", "成本", "成交", "高级", "高等",
  "金额", "金融", "黄金", "石油", "方式", "方面", "方案", "方法", "关于", "关系", "关联", "华东", "华北", "江苏", "江西", "海关", "海南",
  "海外", "管理", "管辖", "程序", "苏州", "武汉", "温州", "宁波", "常州", "余额", "万元", "钱款", "车辆", "车位", "房屋", "房产", "房租",
  "邮政", "邮箱", "包括", "包含", "应当", "应该", "商品", "商业", "商标", "商事", "普通", "宣传", "宣告", "相关", "相应", "初步", "门店",
  "门市", "容易", "来往", "尚未", "上述", "以上", "司法", "司机", "史上", "龙头", "牛市", "熊市", "钟点", "谷歌", "阿里", "百度", "华为",
  "苗圃", "蓝色", "黄色", "白色", "红色", "金色", "常务", "常规", "常年", "简易", "简称", "简单", "左右", "左侧", "师范", "师资", "季度",
  "单位", "单独", "单方", "单价", "盛世", "曲线", "路径", "路面", "游戏", "邓氏", "冷库", "席位", "党委", "党支部", "宫殿", "费用", "卜卦",
  "银行", "海运", "江河", "林地", "田地", "马路", "高度", "温度", "方向", "金属", "石头", "黄色", "龙头", "华人", "周边", "周末", "周年",
  "周期", "周转", "孙子", "孟子", "孔子", "庄子", "韩国", "秦朝", "宋朝", "唐朝", "明朝", "清朝", "汉族", "满族", "蒙古", "鲁迅", "苏联",
  // 法律文书与方法正文里的常用词（v9.4 第 25 批：“律师的任务说明”“股东权利”“劳动者主张”“出租人解除权”“章程另有规定”曾被认成姓名）
  // 只收方法正文与内核说明里实际误认过的（复核 Q7-04：多收会挡掉以它们作名字的真名，如“李劳动律师”）
  "任务", "修改", "修订", "文稿", "关键", "单列", "文风", "解除", "权利", "权属", "权益", "公示", "高管", "董监", "章程", "原样", "迟延",
  "封闭", "容忍",
  // V10 真实走查 V4：客户说明“商场说这是标准文本”把“商场”学成人名，合同第 5.4 条“根据商场整体经营需要”送给模型成了“根据〔自然人〕整体经营需要”；
  // 同类以姓氏字开头、常作“说 / 称 / 表示”主语的经营场所与租赁、车辆纠纷常用词一并收
  "商场", "商铺", "商户", "商家", "商城", "商圈", "商超", "房东", "房主", "房客", "车主",
  // 第 34 批真实走查（增资协议）：“结果令甲方满意”“创始股东连带地”“全球范围内”“杭州清禾天使投资合伙企业”被认成姓名学进事项令牌表，
  // 助手读到的尽调先决条件成了“结果令甲方〔自然人〕”。以姓氏字开头的城市名一并收（“杭州”“郑州”“成都”“沈阳”……）
  "满意", "连带", "范围", "杭州", "郑州", "成都", "沈阳", "徐州", "金华", "兰州", "江门", "惠州", "吉林", "唐山", "秦皇",
  // V13 第 38 批：个人信息合规材料“员工、应聘者及家属”认出“应聘”（历次材料 10 次）
  "应聘",
  // V16 第 41 批真实任务：“经办人权限”“签署人权限”“代理人权限不明”认出“权限”，进了事项代号表后全案“代理权限”“签署权限”都成了姓名代号，
  // 独立复核据此误报一串“必须改”，修改轮把“部门章、财务章签署权限”这一实质抗辩点删掉了。以“权”起头、常跟在角色词后的词一并收
  "权限", "权责", "权能", "权力", "权证",
  // 第 78 批盲评（诉讼全景 T3、尽调 T2）：“被告连蓝图设计都没有完成”“副总经理、党组成员”学进事项令牌表
  "蓝图", "党组",
  // V55 第 38 轮真实走查（劳动仲裁）：“本人签字　谈话记录”“来信收悉”“原设计部”“9 月 8 日原始微信”“曾答复”认成姓名，
  // “谈话记录”送给模型成了“〔自然人〕录”，还原后答辩书里出现“谈话谈话记录”
  "谈话", "来信", "来函", "来电", "原设", "原始", "曾答", "曾经",
]);
/**
 * 不会是名字的双字词：“姓氏字＋这些词”是碰巧连在一起（“任仓储主管”“一项金额”“应如实陈述”）。
 * 只收真实走查里出现过的和同类的岗位、事务词。
 */
const NEVER_GIVEN = new Set(["金额", "仓储", "正文", "设计", "答复", "如实", "采购", "销售", "财务", "行政", "人事", "法务", "出纳", "会计", "主管"]);
/** 这几个词开头的三字值都是切错的（“谈话记”“原始微”“曾答复”），旧的误登记一并不再匹配。 */
const NEW_HEAD = new Set(["谈话", "来信", "来函", "来电", "原始", "原设", "曾答"]);
/** “廉洁”可以是真名（姓廉），后面接这些词时是制度用语。 */
const CLEAN_TERM = /^廉洁(?=自律|承诺|从业|协议|条款|制度|规定|要求|义务|纪律|合规|守则|行为|诚信|廉)/;

/**
 * 角色词后直接接、没有明确边界时，这些词是动词或副词的开头，不是姓名（第 27 批真实模型走查：合同里“卖方严重违约”“买方严格按照”
 * “乙方全面履行”“承租人连续两个月”被读成“角色词 + 姓名”，模型收到“卖方〔自然人〕约”，违约门槛词丢了；490 句合同式短句里误认 70 句）。
 * 复核 Q8-01：只在“没有明确边界”的那一支用——有标点、称谓、言语动词等强证据时（“原告：严重阳，男”“证人严格律师”）照常认出。
 */
// 第 34 批：增资协议里“结果令甲方满意”“创始股东连带地”被读成“角色词 + 姓名”；补合同里角色词后常跟的副词与动词
const ROLE_FOLLOW_WORDS = new Set(["严重", "严格", "全面", "连续", "任何", "满意", "连带", "单方", "书面", "足额", "按期", "按时", "逾期", "擅自", "优先", "先行", "另行", "分别",
  // V14 第 39 批：法规库 3,513 条全文扫描里角色词后被认成姓名的常用词（“被监护人利益”“利害关系人”“股东查阅”“董事任期”“债务人明知”“出借人明显”），
  // 材料与助手文书里同样常见
  "利益", "利害", "利用", "查阅", "肖像", "曾任", "任期", "明知", "明显", "居民", "宣布", "展览", "干预", "修理", "高消",
  // 同批劳动仲裁申请书复核误报：“申请人原数相差较大”认出“原数相”
  "原数",
  // 第 78 批盲评 T3（裁判文书与上诉状）：“对被告强制执行”“被上诉人强求上诉人……”“原告利用 Email 发送”“上诉人严格……”学进事项令牌表，
  // 诉讼全景里出现“〔自然人〕执行”。诉讼角色词后没有分隔时同样适用（见 recognizeNames）
  "强制", "强求", "强行", "强调", "连同"]);
/**
 * 角色词后直接接、没有明确边界时，以这些短语开头的不是姓名（第 29 批真实模型走查：股权转让协议“甲方应缴纳的个人所得税”
 * “总经理，任期三年”被读成姓名，模型收到“甲方〔自然人〕的个人所得税”“〔自然人〕年”，以为条款文字缺失）。
 * 同一批审查任务里，助手自己写的意见经出站令牌化时又认出“应全额、应负责、应依法、任何、向乙、由双、付款义、付清全、任职期、时生效”，
 * 这些值进了事项令牌表后，合同原文里的“任何一方”“向乙方支付”在定位视图里被换成代号，5 张风险卡因此定位不到。
 * 按短语收（“应保国”“付清华”这类真名不受影响），同样只用在没有明确边界的那一支。
 * V16 第 41 批真实回归：起诉状里“被告应予返还。”认出“应予返”，独立复核看到代号报“无出处的自然人代号，必须改”。“应”后面接虚词或助动结构用字
 * （应予、应在、应于、应由、应向、应将、应按、应否、应已、应不、应可、应须、应属、应视……）的是“应当”的“应”，不是姓。
 */
// V55 R-15 批量读判决书：几乎每份主文都写“被告于本判决生效之日起十日内……”，原来认出“于本”，主文第一句就成了“被告〔自然人〕判决生效之日起”
const ROLE_FOLLOW_PHRASES =
  /^(?:应[予在于由向对就将按以为否已即先与不无有可须属视据自经如会该]|应(?:缴纳|缴付|保证|遵守|遵循|全额|负责|依法|依约|依照|按约|按照|按期|当|及时|立即|支付|承担|赔偿|返还|退还|确保|促使|协助|配合|提供|履行|根据|依据|参照|严格|结合|继续|全部|一并|共同|连带|另行|分别|尽快|如实|充分|妥善|主动|积极|切实|认真|自行|首先|同时|对其|就其)|任期(?:届满|内|为|自|[一二三四五六七八九十两\d]+年)|任职期间|[向由](?:甲|乙|丙|双|对|一)方|[和与及](?:实际|联系)|付款义务|付清(?:全部|全款|余款|货款|价款|欠款|款项)|时生效|于本(?:判决|裁定|裁决|调解|协议|合同|决定|通知|案|院|会|委))/;

/** 角色词后紧跟这些，说明是机构（“被告北京……有限公司”）。 */
const ORG_TAIL = /^[一-龥A-Za-z0-9（）()]{0,16}?(?:有限责任公司|股份有限公司|有限公司|公司|集团|事务所|银行|支行|分行|医院|学校|大学|学院|研究院|研究所|委员会|政府|法院|检察院|公安局|派出所|中心|合作社|工作室|商行|商店|超市|酒店|宾馆|饭店|门市部|经营部|厂|店)/;

/** 言语与行为动词（之前常是姓名：“据王某回忆”“李某证实”）；只在候选前是句首、标点或功能字时采用。 */
const SPEECH_VERBS = ["辩称", "诉称", "述称", "声称", "表示", "回忆", "陈述", "证实", "证明", "承认", "否认", "认为", "签署", "签字", "签名", "收到", "出具", "确认", "主张", "介绍", "反映", "告知", "要求", "借款", "还款", "转账", "汇款", "入职", "离职", "出生", "驾驶", "称", "说"];
const SPEECH_RE = new RegExp(`(?:${SPEECH_VERBS.join("|")})`, "g");
const BOUNDARY = /[\s，。；：、“”"‘’（）()！？!?,.;:\u3000]/;

const ROLE_RE = new RegExp(`(?:${ROLE_CUES.sort((a, b) => b.length - a.length).join("|")})(?:[一二三四五六七八九十]|\\d{1,2})?`, "g");
const HONORIFIC_RE = new RegExp(`(?:${HONORIFICS.sort((a, b) => b.length - a.length).join("|")})`, "g");
/**
 * 介词、连词后面紧跟角色词或“对方 / 双方”：是“向原告支付”“由甲方承担”“和被告协商”，不是姓名“向原”“由甲”
 * （第 29 批真实模型走查：起诉状里的“被告向原告支付”认出“向原”，学进事项令牌表后，材料里的“向原告”都被换成代号）。只用在没有明确边界的那一支。
 */
// V13 第 38 批：“申请人向贵院申请”“申请人向仲裁委员会申请仲裁”认出“向贵”“向仲”（历次材料 7 次）——介词后接受理机构
const ROLE_AFTER_FUNCTION = new RegExp(`^(?:${ROLE_CUES.join("|")}|[对双各一我他本]方|第三方|守约方|违约方|原审|原单位|原地址|贵(?:院|方|司|所|会|行|公司)|仲裁|人民法院|法院|本(?:院|庭|案|会|委)|[两二三四各全诸该](?:名|位|个)?(?:${ROLE_CUES.join("|")}))`);
/** “对方、双方、甲方……”里的“方”是名词，不是姓氏（第 29 批：“微信中对方亦确认”认出“方亦”）。 */
// 第 35 批：“转让方违反陈述与保证”“出租方迟延”“守约方依法”“发包方通过”里的“方”同样是名词（真实走查 R1、R2 的事项令牌表里登记了“方违反”“方迟延”“方依法”“方通过”）
const PARTY_FANG_BEFORE = new Set([..."对双各一我他本甲乙丙丁买卖让租约包托资供需务可作"]);
/** “让”只在“转让方 / 受让方 / 出让方”里是当事方称谓的一部分；“请让方明签字”“让方晓东确认”的“让”是动词，后面的“方”是姓（第 58 批 D-236）。 */
const RANG_PARTY_BEFORE = new Set([..."转受出"]);
/** text[j] 是当事方称谓里的“方”（“对方、双方、转让方……”），不作姓氏读。纯函数。 */
function partyFangAt(text: string, j: number): boolean {
  if (text[j] !== "方") return false;
  const before = text[j - 1] ?? "";
  if (!PARTY_FANG_BEFORE.has(before)) return false;
  if (before === "让") return RANG_PARTY_BEFORE.has(text[j - 2] ?? "");
  return true;
}
/** 紧挨在 j 之前的是一个以“方”结尾的当事方称谓（“转让方方明表示同意”里“方明”之前的“转让方”）：对姓名而言等同边界。纯函数。 */
function partyLabelEndsAt(text: string, j: number): boolean {
  return j >= 2 && partyFangAt(text, j - 1);
}

/** 姓名之后常见的字（动词、介词、助词）：姓名后紧跟它们，说明姓名到此为止。 */
const NAME_DELIM = new Set([..."在于与和及等的向将已系为是因对同把被所曾自从经由以诉称签共均都也又还就并即则但而或认说表承确拒支付借欠归交收出购买卖租住现男女年月日作提要请不未没应可能会"]);

// ── 音译名（含“·”）──────────────────────────────────────────────

/** 音译名的分隔点（识别在 foldWidth 视图上进行：全角句点已折成“.”）。 */
const DOT_CLASS = "[·•‧・･∙⋅⸱᛫.\u0387]";
const DOTTED_AT = new RegExp(`^[一-龥]{1,8}(?:${DOT_CLASS}[一-龥]{1,8}){1,3}`);
const DOTTED_RUN = new RegExp(`[一-龥]+(?:${DOT_CLASS}[一-龥]+){1,3}`, "g");
const DOT_SPLIT = new RegExp(DOT_CLASS);
/** 音译名最后一段在这些词或字处截断（“买买提诉称”→“买买提”）；不含音译常用字（提、买、尔、都、不……）。 */
const DOTTED_CUT_WORDS = ["出庭", "到庭", "作证", "陈述", ...SPEECH_VERBS, ...HONORIFICS].sort((a, b) => b.length - a.length);
const DOTTED_CUT_CHARS = new Set([..."向于在与和及等的为系是已将对被把从自同因就也均诉辩签称说男女现住"]);
const ORG_WORD_IN = /(?:有限责任公司|股份有限公司|有限公司|公司|集团|事务所|银行|支行|分行|医院|学校|大学|学院|研究院|研究所|委员会|政府|法院|检察院|公安局|派出所|中心|合作社|工作室|商行|商店|超市|酒店|宾馆|饭店|门市部|经营部)/;
const ORG_AFTER = /^(?:律师|会计师)?(?:事务所|有限|股份|公司|集团|银行|医院|学校|大学|学院|研究|中心|基金|合伙|工作室|商行|酒店)/;

/** 音译名不用的字：以间隔号分隔的清单（“涉及·不涉及·待确认”“材料载明·推论·待确认”“出庭·补充反证·调查取证”）不是音译名（v9.4 第 25 批）。 */
// 复核 Q7-01：“不、理、查、由、提……”是维吾尔族名与西文音译名的常用字（阿不都热依木、理查德、查尔斯），不能放进来；只收音译名不用的字
const NOT_TRANSLIT = new Set([..."及涉料载论待区间补反证庭调具"]);

function cutDottedTail(last: string): string {
  for (let p = 1; p < last.length; p++) {
    if (DOTTED_CUT_CHARS.has(last[p]!)) return last.slice(0, p);
    if (DOTTED_CUT_WORDS.some((w) => last.startsWith(w, p))) return last.slice(0, p);
  }
  return last;
}

/** 从 j 起读一个音译名（角色词之后用）；不是返回 null。 */
function readDottedAt(text: string, j: number): string | null {
  const m = DOTTED_AT.exec(text.slice(j, j + 64));
  if (!m) return null;
  return finishDotted(text, j, m[0]);
}

/** 截断最后一段、排除机构名；返回姓名或 null。 */
function finishDotted(text: string, start: number, raw: string): string | null {
  const segs = raw.split(DOT_SPLIT);
  const full = segs[segs.length - 1]!;
  const last = cutDottedTail(full);
  if (last.length === 0) return null;
  // 最后一段没有在动词、称谓处截断，而其后还连着汉字（被 8 字上限截断，如“史密斯贸易有限公司”）：不是姓名
  if (last === full && CJK.test(text[start + raw.length] ?? "")) return null;
  const name = raw.slice(0, raw.length - segs[segs.length - 1]!.length) + last;
  if (name.length > 24 || ORG_WORD_IN.test(name) || ORG_AFTER.test(text.slice(start + name.length))) return null;
  if ([...name].some((c) => NOT_TRANSLIT.has(c))) return null;
  return name;
}

/** 无角色词锚定的音译名：其后紧跟称谓或言语动词时识别；第一段从句首、标点或功能字之后起算。 */
function dottedByContext(text: string, out: Set<string>): void {
  DOTTED_RUN.lastIndex = 0;
  for (const m of text.matchAll(DOTTED_RUN)) {
    const raw = m[0];
    const segs = raw.split(DOT_SPLIT);
    let first = segs[0]!;
    let start = m.index!;
    // 第一段内含角色词（“证人约翰·史密斯先生”）：从角色词之后起算（取最长的角色词前缀）
    for (let p = first.length - 1; p >= 1; p--) {
      if (ROLE_END_RE.test(first.slice(0, p))) {
        start += p;
        first = first.slice(p);
        break;
      }
    }
    // 去掉前导功能字（“据约翰·史密斯回忆”）
    while (first.length > 2 && FUNCTION_BEFORE.has(first[0]!)) {
      first = first.slice(1);
      start += 1;
    }
    if (first.length > 4) {
      // 第一段过长：取最后一个功能字之后的部分（“庭审中据约翰”→“约翰”）；没有功能字就放弃（宁可漏识别）
      let k = -1;
      for (let i = first.length - 2; i >= 1; i--) if (FUNCTION_BEFORE.has(first[i]!)) { k = i; break; }
      if (k < 0) continue;
      start += k + 1;
      first = first.slice(k + 1);
    }
    const name = finishDotted(text, start, first + raw.slice(segs[0]!.length));
    if (!name) continue;
    const after = text.slice(start + name.length);
    if (HONORIFICS.some((h) => after.startsWith(h)) || SPEECH_VERBS.some((v) => after.startsWith(v))) out.add(name);
  }
}

// ── 拉丁字母姓名（只在角色词之后）──────────────────────────────────

const LATIN_WORD = "(?:[A-Z][a-z]+(?:-[A-Z][a-z]+)?|[A-Z]'[A-Z][a-z]+|[A-Z]{2,}(?:-[A-Z]{2,})?|[A-Z]\\.)";
const LATIN_NAME_AT = new RegExp(`^${LATIN_WORD}(?: ${LATIN_WORD}){1,3}(?![A-Za-z])`);
const LATIN_ORG_WORDS = new Set(
  (
    "inc ltd llc llp lp plc gmbh ag sa nv bv pte corp corporation co company companies limited group holding holdings bank trust fund capital " +
    "partners partnership law firm office department committee court government school college university institute hospital center centre " +
    "association foundation studio store shop hotel restaurant club team agency service services technology technologies tech trading " +
    "international industries industry enterprise enterprises investment investments management consulting systems solutions media logistics " +
    "pharma pharmaceutical labs lab network networks software electronics motors airlines insurance securities branch china asia pacific global " +
    "the and of for party seller buyer lessor lessee plaintiff defendant appellant appellee applicant respondent " +
    "name full first last given family date birth address phone tel mobile email gender sex nationality passport number no signature sign " +
    "title position contact account"
  ).split(" "),
);

function readLatinAt(text: string, j: number): string | null {
  const m = LATIN_NAME_AT.exec(text.slice(j, j + 80));
  if (!m) return null;
  const name = m[0].replace(/\s+$/, "");
  const words = name.split(" ");
  if (words.some((w) => LATIN_ORG_WORDS.has(w.replace(/\.$/, "").toLowerCase()))) return null;
  // 紧随其后的词是机构词（“John Smith Ltd.”）
  const next = /^[\s,]*([A-Za-z]+)/.exec(text.slice(j + name.length, j + name.length + 24))?.[1];
  if (next && LATIN_ORG_WORDS.has(next.toLowerCase())) return null;
  // 全是单字母缩写不算
  if (words.every((w) => /^[A-Z]\.?$/.test(w))) return null;
  return name;
}

// ── 昵称与职务称呼 ───────────────────────────────────────────────

/** 称呼表（最长匹配优先）。“总监”不在表中：“王总监”不识别，也不会被截成“王总”。 */
const TITLES = [
  "副总经理", "总经理", "副董事长", "董事长", "副总裁", "总裁", "副总", "经理", "主任", "局长", "处长", "科长", "厂长", "行长", "院长",
  "所长", "部长", "校长", "书记", "队长", "主管", "老师", "师傅", "总", "董", "工", "律", "姐", "哥",
].sort((a, b) => b.length - a.length);
/** 称呼之后允许紧跟的字（动词、介词、助词的首字）；“是/会/则/之/共/计/监/裁/经/程/师”等会改变词义的字不在其中。 */
const NICK_FOLLOW = new Set([..."说称表在和与跟及等让给已也都又还就对向于为被把从提要请不没认签打找来去告问讲答回介吗呢啊吧了的曾当亲本所再确承拒负主参通核审查看知希建指强坚否陈补借欠交付购租住同带"]);
/** 单字称呼与“老/小 + 姓”前面允许的字（句首、标点之外）：功能字与“联系/致电/拜访/通知……”的尾字。 */
const NICK_LEFT = new Set([...FUNCTION_BEFORE, ..."系电访见约陪称说告知诉问"]);
/** 形似昵称的常用词（“小区”“小于”“小时”“法律”“员工”“古董”“空姐”……）。 */
const NICK_EXCLUDE = new Set([
  "老师", "老庄", "小区", "小于", "小时", "小白", "小康", "小米", "小麦", "小车", "小童", "小孔", "小商", "小程", "小龙", "小牛", "小毛",
  "法律", "纪律", "规律", "定律", "旋律", "韵律", "格律", "戒律", "一律", "自律", "金律", "音律", "刑律",
  "员工", "职工", "人工", "加工", "施工", "化工", "电工", "木工", "车工", "农工", "劳工", "民工", "技工", "分工", "开工", "停工", "完工", "竣工",
  "复工", "用工", "务工", "打工", "怠工", "罢工", "美工", "手工", "义工", "童工", "女工", "包工", "监工", "军工", "石工", "金工", "钳工", "焊工",
  "瓦工", "漆工", "矿工", "船工", "帮工", "散工", "零工", "长工", "短工", "雇工", "招工", "做工", "上工", "下工", "收工", "赶工", "旷工",
  "汇总", "古董", "校董", "副董", "执董", "空姐", "表姐", "堂姐", "师姐", "学姐", "大姐", "阿姐", "大哥", "表哥", "堂哥", "师哥", "学哥", "帅哥",
  "阿哥", "老哥", "八哥", "高工",
]);
const ROLE_END_RE = new RegExp(`(?:${ROLE_CUES.join("|")})(?:[一二三四五六七八九十]|\\d{1,2})?[\\s：:，,、]*$`);

function leftOk(text: string, i: number, roleOk: boolean): boolean {
  if (i === 0) return true;
  const c = text[i - 1]!;
  if (BOUNDARY.test(c) || c === "〕" || !CJK.test(c) || NICK_LEFT.has(c)) return !/[0-9A-Za-z]/.test(c);
  return roleOk && ROLE_END_RE.test(text.slice(Math.max(0, i - 12), i));
}

function rightOk(text: string, e: number): boolean {
  const c = text[e];
  if (c === undefined) return true;
  if (/[0-9A-Za-z]/.test(c)) return false;
  return !CJK.test(c) || NICK_FOLLOW.has(c);
}

/** 昵称形态（“老王”“小欧阳”“王总”“陈经理”）的姓氏；不是昵称形态返回 null。 */
export function nicknameSurname(value: string): string | null {
  const v = value.trim();
  if (NICK_EXCLUDE.has(v)) return null;
  if ((v[0] === "老" || v[0] === "小") && v.length >= 2) {
    const s = surnameAt(v, 1);
    if (s > 0 && v.length === 1 + s) return v.slice(1);
  }
  const s = surnameAt(v, 0);
  if (s > 0 && TITLES.includes(v.slice(s))) return v.slice(0, s);
  return null;
}

/** 中文姓名的姓氏（须有 1–3 字的名；音译名、拉丁字母姓名返回 null）。 */
export function surnameOf(value: string): string | null {
  const v = value.trim();
  if (!/^[一-龥]{2,5}$/.test(v)) return null;
  const s = surnameAt(v, 0);
  return s > 0 && v.length > s ? v.slice(0, s) : null;
}

/**
 * 昵称与职务称呼的位置（只认 `surnames` 中的姓氏）。规则：
 * - “老/小 + 姓”：前面是句首、标点、功能字（和、跟、请、找、联系……）；后面是标点或动词、介词、助词；
 * - “姓 + 称呼”：称呼取最长匹配（“王总经理”整体）；单字称呼（总/董/工/律/姐/哥）前面的要求同上（角色词之后也可）；
 * - 后面紧跟会改变词义的字（“王总监”“王总是”“李工程”）或数字、字母：整段不识别；形似昵称的常用词（小区、小时、法律、员工……）不识别。
 */
export function findNicknames(
  text: string,
  surnames: ReadonlySet<string>,
  /** 已作为自然人识别过的昵称写法（本段上下文识别或令牌表）：姓氏不在 `surnames` 中也按同一边界规则识别这个写法本身。 */
  allowed: ReadonlySet<string> = new Set(),
): { start: number; end: number; value: string }[] {
  const out: { start: number; end: number; value: string }[] = [];
  if (surnames.size === 0 && allowed.size === 0) return out;
  const allowedSurnames = new Set([...allowed].map((v) => nicknameSurname(v)).filter((x): x is string => x !== null));
  const known = (i: number): number => {
    const s = surnameAt(text, i);
    const has = (x: string) => surnames.has(x) || allowedSurnames.has(x);
    if (s === 2 && has(text.slice(i, i + 2))) return 2;
    if (s >= 1 && has(text[i]!)) return 1;
    return 0;
  };
  const ok = (v: string, surname: string): boolean => surnames.has(surname) || allowed.has(v);
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    // 老王 / 小李
    if ((c === "老" || c === "小") && leftOk(text, i, false)) {
      const s = known(i + 1);
      if (s > 0) {
        const v = text.slice(i, i + 1 + s);
        if (ok(v, v.slice(1)) && !NICK_EXCLUDE.has(v) && rightOk(text, i + 1 + s)) {
          out.push({ start: i, end: i + 1 + s, value: v });
          i += 1 + s;
          continue;
        }
      }
    }
    // 王总 / 陈经理 / 王总经理
    const s = known(i);
    if (s > 0) {
      const title = TITLES.find((t) => text.startsWith(t, i + s));
      if (title) {
        const v = text.slice(i, i + s + title.length);
        const single = title.length === 1;
        // 已识别过的这个写法本身（allowed）不再要求左边界：它已在某处有过自然人上下文；右边界与常用词排除照旧（“王总监”仍不识别）
        if (ok(v, text.slice(i, i + s)) && !NICK_EXCLUDE.has(v) && (!single || allowed.has(v) || leftOk(text, i, true)) && rightOk(text, i + s + title.length)) {
          out.push({ start: i, end: i + s + title.length, value: v });
          i += s + title.length;
          continue;
        }
      }
    }
    i += 1;
  }
  return out;
}

/** 姓名的明确右边界（除标点、空白、文末外）：言语动词、称谓、出庭类动词。 */
const RIGHT_ANCHORS = [...SPEECH_VERBS, ...HONORIFICS, "出庭", "到庭", "作证"].sort((a, b) => b.length - a.length);

/** 常紧跟在姓名后的时间、副词（头一个字不作名字末字）。 */
const AFTER_NAME_WORDS = new Set(["当日", "当天", "当场", "当时", "当晚", "当即", "当面", "当月", "当年", "当期", "已经", "曾经", "于当",
  // 第 78 批盲评 T3：“总经理李明始终未予确认”“李明既不提出”“赵强通过 EMS 发送”“项目经理孙伟尽快履行”“赵强至今”读成三字名
  "始终", "既不", "既未", "既没", "通过", "尽快", "至今", "一直", "亲自", "多次", "仍未", "仍然",
  // 第 79 批真实尽调材料（董事会决议）：“同意原董事蔺晗辞去董事职务”读成“蔺晗辞”，送出去的是“〔自然人〕去董事职务”
  "辞去", "辞职", "担任", "主持", "兼任"]);

/** 从 j 起读一个姓名：姓氏 + 1–2 个名字；不是姓名返回 null。 */
function readName(text: string, j: number, strong = false): string | null {
  const s = surnameAt(text, j);
  if (s === 0) return null;
  // 姓氏字后面紧接合同当事人代称（第 76 批真实回归 L-cr1：“知识产权仍归乙方，但乙方应确保……”——角色词“乙方”跳过逗号后把“但乙”读成姓名，
  // 助手回读的修订稿第 10.1 条成了“〔自然人〕方应确保”，独立复核当成代号漏进交付件，修正段又把“但”删掉了）：那个“姓氏”是前一个词的末字
  // （连词、介词），后面的“乙方”是代称不是名字。同理“于甲方”“将乙方”“向丙方”。
  if ([...PARTY_LABELS].some((w) => text.startsWith(w, j + s))) return null;
  // 合同方内的序号（第 76 批 L 回归 L-cr4 增资协议：“丁方（原股东）：丁一　沈拂柳；丁二　杭州……；丁三　宁波……”）：“丁一”学进事项令牌表后，
  // 签字栏“丁一（签字）”、助手写的“丁一未列入股权表”都成了〔自然人〕，复核造出一个不存在的主体，修订稿把“丁一”序号删了。
  // 天干字加单个数字、后面不再接名字，且本段另有“丁方”或同一天干的其他序号（丁二、丁三）时是序号；单独出现的“丁一”仍可能是真名，照常认
  if (s === 1 && ORDINAL_STEM.has(text[j]!) && ORDINAL_NO.test(text[j + 1] ?? "") && !CJK.test(text[j + 2] ?? "")) {
    const stem = text[j]!;
    const rest = text.slice(0, j) + "\u0000\u0000" + text.slice(j + 2);
    if (rest.includes(`${stem}方`) || new RegExp(`${stem}[一二三四五六七八九十](?![\\u4e00-\\u9fa5])`).test(rest)) return null;
  }
  if (COMMON_WORDS.has(text.slice(j, j + 2)) || (s === 1 && NEVER_GIVEN.has(text.slice(j + 1, j + 3))) || CLEAN_TERM.test(text.slice(j, j + 4))) return null;
  // 有明确右边界（标点、空白、文末）：名字可含常作名字用字的功能字（“原告：张明月，”）
  for (const g of [2, 1]) {
    const given = text.slice(j + s, j + s + g);
    const at = j + s + g;
    const after = text[at] ?? "";
    const hard = after === "" || BOUNDARY.test(after) || HONORIFICS.some((w) => text.startsWith(w, at));
    const anchored = hard || RIGHT_ANCHORS.some((w) => text.startsWith(w, at));
    // 介词、连词作名字末字（NAME_END_BEFORE_PUNCT）：右边是标点或文末，或直接是言语、出庭类动词（“钱季同签字”——“同”后没有宾语，不是介词）；称谓不算
    const verbAfter = RIGHT_ANCHORS.some((w) => !HONORIFICS.includes(w) && text.startsWith(w, at));
    const prepOk = after === "" || BOUNDARY.test(after) || verbAfter;
    if (given.length !== g || !anchored || !(givenOk(given, hard || (prepOk && NAME_END_BEFORE_PUNCT.has(given[1] ?? "")), prepOk) || (strong && hard && strongGivenOk(given)))) continue;
    // “姓氏”其实是前一个词的功能字（“向双方，”）：不认
    if (s === 1 && FUNCTION_BEFORE.has(text[j]!) && surnameAt(text, j + 1) > 0) continue;
    // 列明退役的误认值即使有边界也不认（第 29 批：“到达甲方时生效，”）
    if (!stillLooksLikeName(text.slice(j, j + s + g))) continue;
    return text.slice(j, j + s + g);
  }
  if (ROLE_FOLLOW_WORDS.has(text.slice(j, j + 2)) || ROLE_FOLLOW_PHRASES.test(text.slice(j, j + 8))) return null;
  if (s === 1 && FUNCTION_BEFORE.has(text[j]!) && ROLE_AFTER_FUNCTION.test(text.slice(j + 1, j + 9))) return null;
  const g1 = text[j + s];
  const g2 = text[j + s + 1];
  if (!g1 || !CJK.test(g1) || STOP.has(g1) || NOT_GIVEN.has(g1) || (g2 && ROLE_GIVEN.has(g1 + g2))) return null;
  let len = s + 1;
  // 两字名的名字与下一个字组成常用词（第 78 批盲评 T3：“向被告 付相应的费用”认出“付相”）：不是姓名
  if ((!g2 || STOP.has(g2) || NOT_GIVEN.has(g2)) && g2 && COMMON_WORDS.has(g1 + g2)) return null;
  // 名字后紧跟“当日、当天、当场、当时……”：第二字是这个词的头一个字，不是名字（V14 第 39 批 L2 劳动答辩：“部门负责人王磊当日 18:22 点击同意”
  // 认成“王磊当”，同一人有两个代号、助手当成身份记载矛盾；表里只有“王磊当”，同一份材料里“系王磊让其……”“应王磊要求”以真名发给了模型）
  if (g2 && CJK.test(g2) && !STOP.has(g2) && !NOT_GIVEN.has(g2) && !AFTER_NAME_WORDS.has(g2 + (text[j + s + 2] ?? ""))) len = s + 2;
  const next = text[j + len] ?? "";
  // 姓名后紧跟标点或常见动词、介词：姓名到此为止；否则可能是机构名的开头（“张家港市……有限公司”）
  if (next !== "" && CJK.test(next) && !NAME_DELIM.has(next) && ORG_TAIL.test(text.slice(j))) return null;
  return text.slice(j, j + len);
}

/** 跳过角色词后的冒号、空白与括注（“原告（反诉被告）：张三”）。 */
function skipSeparators(text: string, i: number): number {
  let k = i;
  for (let guard = 0; guard < 4; guard++) {
    while (k < text.length && /[\s：:，,、]/.test(text[k]!)) k++;
    if (text[k] === "（" || text[k] === "(") {
      const close = text.slice(k, k + 16).search(/[）)]/);
      if (close > 0) {
        k += close + 1;
        continue;
      }
    }
    break;
  }
  return k;
}

/**
 * 8. 表头写法（v9.2 R7；二次检测发现的高置信写法并入规则，直接替换）：姓名后紧跟性别或身份、联系方式说明——
 * “王明，男，汉族”“王明（女，1985 年生）”“王明，身份证号……”“王明，电话……”。只认起点在句首、标点、空白或功能字之后的候选
 * （“其中李明，男”这种起点不清的不认，宁可交给二次检测提示）。
 */
const HEADER_CUE = /[，,（(]\s?(?:[男女](?=[，,。；;、）)]|$)|身份证号?|公民身份号码|身份证件号码|联系电话|手机号?|电话)/g;
/** 位置 k 之前紧挨着的一个姓名（姓氏 + 1–2 字名，起点在句首、标点、空白或功能字之后）；没有返回 null。 */
function nameEndingAt(text: string, k: number, strong = false): string | null {
  for (const len of [4, 3, 2]) {
    const j = k - len;
    if (j < 0) continue;
    const before = j === 0 ? "" : text[j - 1]!;
    if (before !== "" && !BOUNDARY.test(before) && !FUNCTION_BEFORE.has(before)) continue;
    const s = surnameAt(text, j);
    if (s === 0 || len - s < 1 || len - s > 2) continue;
    if (s === 1 && FUNCTION_BEFORE.has(text[j]!) && surnameAt(text, j + 1) > 0) continue;
    const given = text.slice(j + s, k);
    if (!(givenOk(given) || (strong && strongGivenOk(given)))) continue;
    if (COMMON_WORDS.has(text.slice(j, j + 2)) || (strong && !stillLooksLikeName(text.slice(j, k)))) continue;
    return text.slice(j, k);
  }
  return null;
}
function headerNames(text: string, out: Set<string>): void {
  HEADER_CUE.lastIndex = 0;
  for (const m of text.matchAll(HEADER_CUE)) {
    const name = nameEndingAt(text, m.index!);
    if (name) out.add(name);
  }
}

/**
 * 证件持有人（第 57 批全量验收，法律意见书卡，D-232）：工商登记摘录“张宏伟：340202…　李慧敏：340202…”——冒号后直接跟一个校验位正确的
 * 18 位身份证号，冒号前的就是自然人。原先只认“姓名，身份证号”，“李慧敏”在整份材料里没有别的强上下文，以真名发给了模型。
 * 令牌化时证件号先被遮盖，所以这一条要在遮盖前的原文上找（MatterTokenizer.tokenize 调用）；只返回姓名，不改原文。
 */
const ID_HOLDER_CUE = /[：:]\s?(?=[1-9]\d{16}[\dXx](?![\dXx]))/g;
export function idHolderNames(text: string): Set<string> {
  const out = new Set<string>();
  ID_HOLDER_CUE.lastIndex = 0;
  for (const m of text.matchAll(ID_HOLDER_CUE)) {
    const at = m.index! + m[0].length;
    if (!idCardValid(text.slice(at, at + 18))) continue;
    const name = nameEndingAt(text, m.index!, true);
    if (name) out.add(name);
  }
  return out;
}

/** 以角色词或表头词开头（顿号列举到下一个角色时停下，由角色词那一支处理）。 */
const ROLE_START = new RegExp(`^(?:${ROLE_CUES.slice().sort((a, b) => b.length - a.length).join("|")})`);

/**
 * 顿号列举（V14 第 39 批）：角色词或表头词后的姓名之后，跳过括注（职务、性别），遇“、”继续读下一个姓名——
 * “参会：周以宁（销售总监）、韩策（财务经理）、顾言（质量负责人）”“被告：张三、李四”。下一段以角色词开头的停下。
 */
function listNames(text: string, at: number, out: Set<string>, strong = false): void {
  let k = at;
  for (let n = 0; n < 12; n++) {
    if (text[k] === "（" || text[k] === "(") {
      const close = text.slice(k, k + 40).search(/[）)]/);
      if (close < 0) return;
      k += close + 1;
    }
    if (text[k] !== "、") return;
    if (ROLE_START.test(text.slice(k + 1))) return;
    const next = readName(text, k + 1, strong);
    if (!next) return;
    out.add(next);
    k += 1 + next.length;
  }
}

/**
 * 姓名后紧跟括注职务（V14 第 39 批）：“钟启衡（苏州檀屿医疗器械有限公司 董事长）”“韩策（财务经理）”。
 * 括注以职务词收尾才算；候选前须是句首、标点、空白或功能字，候选不以部门、机构用字收尾（“董事会（董事长……）”）。
 */
const TITLE_PAREN_CUE =
  /[（(][^（）()\n]{0,24}?(?:副?董事长|副?总经理|副?总裁|总监|经理|负责人|主管|专员|助理|主任|秘书|会计|出纳|法务|工程师|厂长|部长|处长|科长|院长|行长|店长|组长|队长|董事|监事|实际控制人|法定代表人|联系人|业务员|销售代表|驻场代表)[^（）()\n]{0,6}[）)]/g;
const NOT_NAME_TAIL = new Set([..."会部处科司厂院局组室所行队方"]);

/**
 * 表格里的人名列（V14 第 39 批 L1 表格审阅：《售后服务记录》“客户签字”一列 6 行都是“李国栋”，名字旁边没有任何提示词，以真名发给了模型）。
 * 文字视图里表格一行一行写：Excel 用制表符分格，Word 表格写成“| 格 | 格 |”。表头某格是人名列（签字、签名、经办人、联系人、姓名、负责人……），
 * 其下各行同一列的值形如姓名（2～4 个汉字、姓氏开头、不是机构与常用词）时按强证据认出；列数变了或遇空行即停。
 */
const PERSON_COLUMN_RE = /(?:签字|签名|签收人|经办人|经手人|联系人|负责人|姓名|员工|证人|收件人|寄件人|审批人|验收人|确认人|记录人|参会人|代理人|法定代表人|承办人|业务员|户名|收款人|付款人|持卡人|开户人|出资人|发起人姓名|股东姓名|人员|成员)\s*$/;
/** 第 79 批：岗位、职务列（“模块 | 岗位 | 名称 | 月人天数”）旁边一列的值形如姓名时按姓名读（人员明细表、项目组成员表）。 */
const ROLE_COLUMN_RE = /^(?:岗位|岗位名称|职务|职位|角色|职称|项目角色)$/;
function tableCells(line: string): string[] | null {
  if (line.includes("\t")) return line.split("\t").map((c) => c.trim());
  const t = line.trim();
  if (t.startsWith("|") && t.endsWith("|") && t.length > 2) return t.slice(1, -1).split("|").map((c) => c.trim());
  // 第 79 批：扫描件识别出的表格一行写成“格 | 格 | 格”（版面还原用“ | ”分列，两头没有竖线），真实尽调材料的股东出资表、银行对账单、
  // 人员明细表都是这种写法，原先一格都不读。至少三格才算表格（两格的多半是表单里左右两栏）
  const cells = t.split(" | ");
  if (cells.length >= 3) return cells.map((c) => c.trim());
  return null;
}
function tableColumnNames(text: string, out: Set<string>): void {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const head = tableCells(lines[i]!);
    if (!head || head.length < 2) continue;
    // 表头格可能很长（“股东（发起人）、外国投资者 名称或姓名”）：人名列只看格尾（第 79 批，原先限 12 字）
    const cols = head.map((c, k) => (c.length <= 30 && PERSON_COLUMN_RE.test(c) ? k : -1)).filter((k) => k >= 0);
    for (let k = 0; k < head.length; k++) {
      if (!ROLE_COLUMN_RE.test(head[k]!)) continue;
      for (const a of [k - 1, k + 1]) if (a >= 0 && a < head.length && !cols.includes(a) && !ROLE_COLUMN_RE.test(head[a]!)) cols.push(a);
    }
    if (cols.length === 0) continue;
    for (let r = i + 1; r < lines.length; r++) {
      let row = tableCells(lines[r]!);
      // 表中夹一行小计、说明（“现场人天汇总：189”）后同一张表接着写（第 79 批人员明细表）：跳过这一行，下一行列数相同才接着读
      if (!row && lines[r]!.trim() && tableCells(lines[r + 1] ?? "")?.length === head.length) row = tableCells(lines[++r]!);
      if (!row || row.length !== head.length) break;
      for (const k of cols) {
        for (const v0 of row[k]!.split(/[、，,；;/\s]+/)) {
          const v = v0.replace(/[（(][^）)]*[）)]$/, "");
          if (!/^[一-龥]{2,4}$/.test(v)) continue;
          const s = surnameAt(v, 0);
          if (s === 0 || v.length - s < 1 || v.length - s > 2) continue;
          if (COMMON_WORDS.has(v.slice(0, 2)) || NOT_NAME_TAIL.has(v.at(-1)!) || !stillLooksLikeName(v)) continue;
          out.add(v);
        }
      }
    }
  }
}

function titleParenNames(text: string, out: Set<string>): void {
  TITLE_PAREN_CUE.lastIndex = 0;
  for (const m of text.matchAll(TITLE_PAREN_CUE)) {
    const k = m.index!;
    for (const len of [4, 3, 2]) {
      const j = k - len;
      if (j < 0) continue;
      const before = j === 0 ? "" : text[j - 1]!;
      // 当事方称谓之后直接写姓名再接言语动词（“转让方方明表示同意”“受让方方晓东签字确认”）：称谓等同边界（第 58 批 D-236）
      if (before !== "" && !BOUNDARY.test(before) && !FUNCTION_BEFORE.has(before) && !partyLabelEndsAt(text, j)) continue;
      const s = surnameAt(text, j);
      if (s === 0 || len - s < 1 || len - s > 2) continue;
      if (s === 1 && FUNCTION_BEFORE.has(text[j]!) && surnameAt(text, j + 1) > 0) continue;
      const given = text.slice(j + s, k);
      if (!(givenOk(given) || strongGivenOk(given)) || NOT_NAME_TAIL.has(given.at(-1) ?? "")) continue;
      if (COMMON_WORDS.has(text.slice(j, j + 2))) continue;
      out.add(text.slice(j, k));
      break;
    }
  }
}

// ── 职务、岗位、部门之后的姓名；“全名（以下简称“赵姐”）”（第 74 批 FX6）──────────────

/**
 * 职务、岗位与部门称谓（之后跟姓名）。第 74 批真实端到端验收 A P1-1：材料“甲方仓库管理员赵丽娟（以下简称“赵姐”）负责现场签收”
 * “乙方业务员孙浩然电话核实”“甲方采购部 王晓雯 整理”里的三人（连同“赵姐”）以真名发给了模型，二次检测也是空的——
 * 角色词表只有诉讼、合同与公司治理角色（ROLE_CUES 自第一版起未收岗位与部门，不是回退），称谓表只收“先生、律师……”。
 * 这些词也常接普通词（“业务员提成”“会计核算”“司机师傅”“采购部门”“管理员权限”），比角色词收得严（见 jobNameAt）；
 * “经理、总经理、员工、职工、联系人、负责人”已在角色词里，不重复。
 */
const JOB_CUES = [
  // 岗位（X员、X工、X师）
  "管理员", "业务员", "销售员", "营业员", "收银员", "采购员", "仓管员", "保管员", "库管员", "质检员", "检验员", "调度员", "统计员", "核算员",
  "出纳员", "记账员", "资料员", "跟单员", "理货员", "收货员", "送货员", "快递员", "配送员", "押运员", "驾驶员", "保洁员", "保安员", "服务员",
  "操作员", "技术员", "施工员", "安全员", "文员", "职员", "店员", "操作工", "维修工", "搬运工", "装卸工",
  "工程师", "设计师", "会计师", "厨师",
  // 职务
  "司机", "保安", "门卫", "会计", "出纳", "主管", "店长", "厂长", "部长", "组长", "班长", "领班", "秘书长", "秘书", "助理", "专员", "法务", "财务", "监理",
  "护士长", "护士", "主任",
  // 部门
  "采购部", "销售部", "财务部", "人事部", "人力资源部", "法务部", "行政部", "技术部", "工程部", "市场部", "质检部", "质量部", "品质部", "物流部",
  "仓储部", "生产部", "客服部", "运营部", "综合部", "业务部", "研发部", "审计部", "营销部", "风控部", "合规部",
  "采购科", "财务科", "保卫科", "人事科", "财务处", "人事处", "保卫处",
];
const JOB_RE = new RegExp(`(?:${JOB_CUES.slice().sort((a, b) => b.length - a.length).join("|")})`, "g");
/** 称谓前一个字与它组成别的词时不算（“公司机构”“确保安全”“司法务必”“上司机关”）。 */
const JOB_LEFT_NOT: Readonly<Record<string, string>> = { 司机: "公上", 保安: "确担治", 法务: "司执" };
/** 称谓延长成另一个词（“部门”“会计师”“司机师傅”）：其后的字不作姓氏读。 */
const JOB_EXTEND = new Set([..."门师"]);
/** 职务之后直接接时不作姓氏读的字：连词、介词、情态字与时间副词（“业务员向客户”“会计应当”“司机曾表示”“主管全面负责”）。 */
const JOB_SKIP_SURNAMES = new Set([...FUNCTION_SURNAMES, ..."曾都还尚常时全原另正即亦再均共"]);
/** 常紧跟在人名后、首字不在 NAME_DELIM 里的词（“孙浩然电话核实”“赵丽娟负责签收”“王晓雯 整理”）。 */
const JOB_NAME_FOLLOW = [
  "负责", "电话", "核实", "核对", "联系", "经手", "经办", "办理", "整理", "送货", "发货", "驾驶", "驾车", "开车", "当场", "当日", "当天", "当时", "当面", "当即",
  "通过", "填写", "制作", "记录", "审核", "审批", "登记", "盘点", "验收", "清点", "答复", "发送", "询问", "通知", "处理", "微信", "短信", "邮件", "手机",
  "本人", "一人", "二人", "两人", "带领", "前往", "到场", "到达", "赶到", "接收", "接待", "接到", "拿走", "发现", "看到", "听到", "指示", "安排", "解释",
  "透露", "声明", "书面", "口头", "先后", "多次", "均", "核算", "电联", "致电", "来电",
  // 姓名后接职务（“法务部赵启明总监”）
  "总监", "经理", "主任", "主管", "部长", "科长", "处长", "组长", "助理", "专员", "师傅",
];
/** 常紧跟在人名后的单字动词（“给财务陶敏看，”“管理员张明登录”“陶敏随后”）：作右边界；也不作两字名的末字（宁可取短）。 */
const JOB_AFTER_CHARS = new Set([..."看讲问听找见到来去回登随带拿发打叫让陪催派"]);
/**
 * 常作词头的姓氏（成功、修正、任意、查明、公文、权威、简明、单独、文明、于是……）：职务后只有“姓氏 + 一个字”时不直接认，交二次检测；
 * 三字名（“业务员方承泽，”）照常认。表外的常见姓氏（王、李、张、孙、赵……）两字名照常认（“会计王磊签字”）。
 * 依据：仓库里的研究文档、方法正文与法规库全文中“姓氏字 + 常见名字用字”的高频二字组（≥15 次）逐个看过，词头型的姓氏收在这里。
 */
const JOB_AMBIGUOUS_SURNAMES = new Set([..."成修任来查权游利明易付范管单项束衡云国区元但段文金师华公计于景浦宁冷施商司费安位信简盖索盘关解南丰闭乐智容相凌雷万全原向应和平高方"]);
/** 职务之后形似姓名的常用词（“发给管理员明文”“管理员成功登录”“会计查明，”）。 */
const JOB_NOT_NAMES = new Set([
  "明文", "明码", "明示", "明细", "明明", "全称", "原文", "原件", "乐意", "成功", "成文", "修正", "任意", "权威", "查明", "公文", "公正", "简洁", "简明",
  "冷静", "丰富", "相信", "智力", "凌晨", "国庆", "文明", "高亮", "高新", "安卓", "宁夏", "浦东", "南海", "雷达",
]);
/** 二次检测的宽读法不收地名开头（“保安黄山景区”“司机江阴市”）。 */
const PLACE_TAIL = /^[一-龥]{0,2}?(?:省|市|县|区|镇|乡|村|景区|机场|车站|广场|小区|花园|大道|大街)/;
/** 名字末字与其后的字组成常用词（“主任卫新明确表示”的“明确”）：末字不归名字。 */
const splitsWord = (c: string, next: string): boolean => {
  const w = c + next;
  return COMMON_WORDS.has(w) || ROLE_FOLLOW_WORDS.has(w) || AFTER_NAME_WORDS.has(w) || JOB_NAME_FOLLOW.includes(w) || RIGHT_ANCHORS.some((a) => a.startsWith(w));
};

/**
 * 职务、岗位、部门称谓之后从 j 起的姓名（姓氏 + 1–2 字）；不是返回 null。比角色词那一支（readName）严：
 * - 名字须含常见名字用字（GIVEN_CHARS），整段与名字部分都不是常用词、退役值、合同用语开头；
 * - 姓氏位置不是连词、介词、情态与时间副词（JOB_SKIP_SURNAMES；写明冒号的除外）；词头型姓氏（JOB_AMBIGUOUS_SURNAMES）只认三字名；
 * - `rule`（规则识别，直接替换）：姓名右边须是标点、空白、文末、代号或遮盖，或 NAME_DELIM 里的字、言语动词、称谓、JOB_NAME_FOLLOW 里的词；
 *   `suspect`（二次检测，只提示）：另收词头型姓氏的两字名（右边界清楚时）与其余姓氏不论右边界的读法。
 * - `follow`（第 75 批 S-7，并列与“与某某签约”两支用）：另算作右边界的词（“协商”“签约”……）；两字名的末字与其后的字是这些词的开头时取短的读法。
 * 纯函数；candidates.ts 复用。
 */
export function jobNameAt(text: string, j: number, colon: boolean, mode: "rule" | "suspect", follow: readonly string[] = []): string | null {
  const s = surnameAt(text, j);
  if (s === 0) return null;
  if (s === 1 && JOB_SKIP_SURNAMES.has(text[j]!) && !colon) return null;
  const head = text.slice(j, j + 2);
  if (COMMON_WORDS.has(head) || ROLE_FOLLOW_WORDS.has(head) || ROLE_FOLLOW_PHRASES.test(text.slice(j, j + 8))) return null;
  // 职务后接的是动词，不是姓名（“工作人员陈述”“会计确认”）
  if (RIGHT_ANCHORS.some((w) => text.startsWith(w, j))) return null;
  const ambiguous = s === 1 && JOB_AMBIGUOUS_SURNAMES.has(text[j]!);
  // 先找规则能认的读法；二次检测再退一步：词头型姓氏的两字名（右边界清楚时）、其余姓氏不论右边界
  for (const pass of mode === "rule" ? (["rule"] as const) : (["rule", "loose"] as const)) {
    for (const g of [2, 1]) {
      const given = text.slice(j + s, j + s + g);
      if (given.length !== g || ![...given].every((c) => CJK.test(c))) continue;
      const at = j + s + g;
      const after = text[at] ?? "";
      if (/[0-9A-Za-z]/.test(after)) continue;
      const hard = after === "" || BOUNDARY.test(after) || after === "〔" || !CJK.test(after);
      // 右边是标点、空白或文末时，名字里可以有一个常作名字用字的功能字（“业务员方承泽，”的“承”），同角色词写明冒号的口径
      if (!(givenOk(given, hard) || (hard && strongGivenOk(given)))) continue;
      if (![...given].some((c) => GIVEN_CHARS.has(c))) continue;
      if (COMMON_WORDS.has(text.slice(j + s, j + s + 2)) || NOT_NAME_TAIL.has(given.at(-1)!)) continue;
      // 两字名的末字是常接在人名后的单字动词，或与其后的字组成常用词：取短的读法
      if (g === 2 && (JOB_AFTER_CHARS.has(given[1]!) || (!hard && (splitsWord(given[1]!, after) || follow.some((w) => w.startsWith(given[1]! + after)))))) continue;
      const name = text.slice(j, at);
      if (JOB_NOT_NAMES.has(name) || !stillLooksLikeName(name)) continue;
      const bounded =
        hard || NAME_DELIM.has(after) || JOB_AFTER_CHARS.has(after) || RIGHT_ANCHORS.some((w) => text.startsWith(w, at)) || JOB_NAME_FOLLOW.some((w) => text.startsWith(w, at)) || follow.some((w) => text.startsWith(w, at));
      if (pass === "rule" && (!bounded || (g === 1 && ambiguous && !colon))) continue;
      if (pass === "loose" && ((ambiguous && !bounded) || PLACE_TAIL.test(text.slice(j + s, j + s + 6)))) continue;
      // 机构名的开头（“业务员张家港市……有限公司”）
      if (!hard && !NAME_DELIM.has(after) && ORG_TAIL.test(text.slice(j))) continue;
      if (ORG_AFTER.test(text.slice(at))) continue;
      return name;
    }
  }
  return null;
}

/** 文本中每处职务、岗位、部门称谓之后姓名的起点与“写明冒号”标记（规则识别与二次检测共用）。纯函数。 */
export function jobCueStarts(text: string): { at: number; colon: boolean }[] {
  const out: { at: number; colon: boolean }[] = [];
  JOB_RE.lastIndex = 0;
  for (const m of text.matchAll(JOB_RE)) {
    const end = m.index! + m[0].length;
    const left = JOB_LEFT_NOT[m[0]];
    if (left && m.index! > 0 && left.includes(text[m.index! - 1]!)) continue;
    if (JOB_EXTEND.has(text[end] ?? "")) continue;
    // 只跳过半角空白、制表与冒号（遮盖用全角空格，不能跨过已遮盖的代号去读后面的字）
    let j = end;
    while (j < end + 3 && /[ \t：:]/.test(text[j] ?? "")) j++;
    out.push({ at: j, colon: /[：:]/.test(text.slice(end, j)) });
  }
  return out;
}

function jobTitleNames(text: string, out: Set<string>): void {
  for (const { at, colon } of jobCueStarts(text)) {
    const name = jobNameAt(text, at, colon, "rule");
    if (name) out.add(name);
  }
}

/**
 * “全名（以下简称“赵姐”）”“周卫东（甲方原物流主管，以下简称“老周”）”：简称是昵称形态（老X、小X、X姐、X哥、X总、X工……），
 * 括号前紧挨着的 2～4 字与它同姓、像姓名时，前面的是自然人全名——即使全名前没有角色、职务词（第 74 批 FX6）。
 * 简称本身随后由第 7 步（findNicknames）按已知姓氏识别，同一份材料里此后单独出现的“赵姐”也换。
 */
const NICK_DEFINED_RE = /[（(](?:[^（）()\n]{0,30}?[，,；;、]\s*)?(?:以下简称为?|以下称为?|下称|下文简称|简称)\s*[：:]?\s*[“"‘'「『]([^”"’'」』\s]{2,6})[”"’'」』]/g;
function definedNicknameNames(text: string, out: Set<string>): void {
  NICK_DEFINED_RE.lastIndex = 0;
  for (const m of text.matchAll(NICK_DEFINED_RE)) {
    const surname = nicknameSurname(m[1]!);
    if (!surname) continue;
    let k = m.index!;
    while (k > 0 && /[ \t]/.test(text[k - 1]!)) k--;
    for (const g of [2, 1]) {
      const j = k - surname.length - g;
      if (j < 0 || text.slice(j, j + surname.length) !== surname || surnameAt(text, j) !== surname.length) continue;
      const given = text.slice(j + surname.length, k);
      if (!(givenOk(given, true) || strongGivenOk(given)) || NOT_NAME_TAIL.has(given.at(-1)!)) continue;
      const name = text.slice(j, k);
      if (COMMON_WORDS.has(name.slice(0, 2)) || !stillLooksLikeName(name)) continue;
      out.add(name);
      break;
    }
  }
}

// ── 并列姓名；“与 / 和 / 同 / 跟 + 姓名 + 共同行为”（第 75 批 S-7）──────────────

/**
 * 与他人一起做的事（第 75 批 S-7）。第 74 批安全审查第三轮（SR3-P3，既有漏抓）：没有当事人词典时，“保安张伟、李娜在场”里顿号后的“李娜”、
 * “上海云启科技有限公司（以下简称“云启”）与刘建国签约”里的“刘建国”以真名发给了模型——角色词、称谓、言语动词、职务几支都不覆盖
 * “姓名、姓名”与“与某某签约”（言语动词表只有“签署、签字、签名”，没有“签约、签订、协商”）。
 * 只收以对方为共同行为人的动作（“与 X 签约 / 协商 / 见面 / 结婚”），不收单方动作（支付、承担……）与“之间、存在”这类关系词
 * （“郑州与许昌之间”“与江南存在差异”的另一方常是地名、事物）。
 * 不收“生育”：“与王建生育有一子”分不清“王建 + 生育”还是“王建生 + 育有”，只收“育有”。
 */
const PAIR_ACTIONS = [
  "签约", "签订", "签署", "签了", "订立", "订了", "约定", "协商", "商定", "商议", "商谈", "洽谈", "谈判", "磋商", "见面", "会面", "会谈", "面谈",
  "通话", "通电话", "联系", "联络", "沟通", "交涉", "达成", "发生", "建立", "解除", "终止", "合作", "合伙", "共同", "一起", "对账", "结算", "和解",
  "结婚", "登记结婚", "离婚", "同居", "订婚", "恋爱", "育有",
];
/** 姓名与共同行为之间允许的副词、方式词（“与王芳口头约定”“与刘建国多次协商”“与王芳同时签署”）。 */
const PAIR_ADVERBS = ["曾经", "曾", "已经", "已", "又", "还", "也", "另行", "再次", "多次", "同时", "分别", "口头", "书面", "当面", "私下", "电话", "微信", "短信"];
/** 读名时另算作右边界的词。 */
const PAIR_FOLLOW = [...PAIR_ACTIONS, ...PAIR_ADVERBS];
const PAIR_ACTION_ALT = PAIR_ACTIONS.slice().sort((a, b) => b.length - a.length).join("|");
const PAIR_CLAUSE = "[^，,。；;！!？?：:\\n]";
/**
 * 姓名右边：共同行为（可带一个副词）；或“于 + 日期 …… 共同行为”（“与刘建国于 2025 年 3 月签订”）；或“就 …… 共同行为”（“与王芳就还款事宜达成一致”）。
 * 后两种中间不跨分句标点。
 */
const PAIR_RIGHT = new RegExp(
  `^(?:(?:${PAIR_ADVERBS.slice().sort((a, b) => b.length - a.length).join("|")})?(?:${PAIR_ACTION_ALT})` +
    `|于\\s*(?:\\d{2,4}\\s*年|\\d{1,2}\\s*月|[〇零○一二三四五六七八九十]{2,4}\\s*年|同日|当日|次日|当天|同年|次年|当年)${PAIR_CLAUSE}{0,24}?(?:${PAIR_ACTION_ALT})` +
    `|就${PAIR_CLAUSE}{1,24}?(?:${PAIR_ACTION_ALT}))`,
);
/** 这些字之后的“同 / 和 / 与 / 跟”是词的一部分（合同、共同、温和、参与、鞋跟……），不是介词、连词。 */
const PAIR_LEFT_NOT: Readonly<Record<string, string>> = { 同: "合共相不认赞等混如胡雷大一", 和: "温总缓柔附暖调饱共讲随平祥谦违", 与: "参给授赋", 跟: "高鞋脚后" };
/** 并列：已识别的姓名之后（可隔一个括注）接这些，再接一个姓名。 */
const ENUM_SEP = /^(?:、|以及|和|及|与)[ \t]*/;

/** 姓名紧跟着行业词或组织形式（“吉利控股集团”“苏宁易购”“康佳集团”）。 */
const ORG_INDUSTRY_AFTER = /^(?:控股|集团|科技|实业|贸易|商贸|汽车|电器|电子|电气|投资|置业|地产|物流|网络|信息|技术|易购|体育|服饰|食品|医药|化工|机械|建设|工程|国际|股份|有限)/;
/** 简称定义前面是机构全称。 */
const ORG_FORM_END = /(?:公司|集团|企业|事务所|银行|分行|支行|合作社|中心|医院|学校|大学|学院|研究院|研究所|委员会|厂|店|合伙[）)])\s*$/;

/** 姓名紧跟着“省、市、县”（“许昌市”“岳阳县”；“市场、市民、县城”之类除外）。 */
const PLACE_AFTER = /^[省市县](?![场民面值价城])/;

/**
 * 同一段文字里它是机构或地名的写法（后接行业词、组织形式、“市 / 县”，或是机构全称的简称）：这两支不认（宁可交给当事人词典与二次检测）。纯函数。
 */
function notPersonEvidence(text: string, name: string, orgAliases: ReadonlySet<string>): boolean {
  if (orgAliases.has(name)) return true;
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    const tail = text.slice(i + name.length, i + name.length + 8);
    if (ORG_AFTER.test(tail) || ORG_INDUSTRY_AFTER.test(tail) || PLACE_AFTER.test(tail)) return true;
  }
  return false;
}

/** 文中机构全称的简称（“上海云启科技有限公司（以下简称“云启”）”的“云启”）。纯函数。 */
function orgDefinedAliases(text: string): Set<string> {
  const out = new Set<string>();
  NICK_DEFINED_RE.lastIndex = 0;
  for (const m of text.matchAll(NICK_DEFINED_RE)) if (ORG_FORM_END.test(text.slice(Math.max(0, m.index! - 40), m.index!))) out.add(m[1]!);
  return out;
}

/** 并列与共同行为两支的读名：同职务那一支的规则读法（jobNameAt），另以共同行为作右边界；同一段里是机构、地名的不认。 */
function pairNameAt(text: string, j: number, orgAliases: ReadonlySet<string>): string | null {
  const name = jobNameAt(text, j, false, "rule", PAIR_FOLLOW);
  return name && !notPersonEvidence(text, name, orgAliases) ? name : null;
}

/**
 * “与 / 和 / 同 / 跟 + 姓名 + 共同行为”：“（以下简称“云启”）与刘建国签约”“甲方与王芳于 2025 年 3 月签订”“与李娜见面”。
 * 左边是介词、连词（不是“合同、共同、参与、温和”的末字），右边是 PAIR_RIGHT；姓名读法同职务那一支（JOB_SKIP_SURNAMES、词头型姓氏只认三字名、
 * 须含常见名字用字、常用词与退役值不认），所以“与公司签约”“与原告协商”“与银行签订”“与高新区管委会联系”“与王府井签约”不认。
 */
function pairedActionNames(text: string, out: Set<string>, orgAliases: ReadonlySet<string>): void {
  for (const m of text.matchAll(/[与和同跟]/g)) {
    const p = m.index!;
    if (p > 0 && PAIR_LEFT_NOT[m[0]]!.includes(text[p - 1]!)) continue;
    let j = p + 1;
    while (j < p + 3 && /[ \t]/.test(text[j] ?? "")) j++;
    const name = pairNameAt(text, j, orgAliases);
    if (name && PAIR_RIGHT.test(text.slice(j + name.length, j + name.length + 48))) out.add(name);
  }
}

/**
 * 并列：已识别的姓名（本段规则识别的，或当事人词典、令牌表在本段的命中位置 `anchors`）之后，可隔一个括注，接“、 / 以及 / 和 / 及 / 与”，
 * 再接一个像姓名的词——“保安张伟、李娜在场”“司机刘建国和王芳当场表示”“张伟（保安）、李娜（保洁）”。新认出的姓名同样作为后面并列项的锚点。
 * 下一项以角色词开头的交给角色词那一支；读法同 pairNameAt，所以“合同、协议”“原告、被告”“甲方、乙方”（前项不是已识别姓名）与“张伟、王总”“张伟、公司”不认。
 */
function enumeratedNames(text: string, out: Set<string>, anchors: readonly { start: number; end: number }[], orgAliases: ReadonlySet<string>): void {
  const ends: number[] = anchors.map((a) => a.end);
  const pushAll = (n: string) => {
    for (let i = text.indexOf(n); i >= 0; i = text.indexOf(n, i + 1)) ends.push(i + n.length);
  };
  for (const n of out) if (nicknameSurname(n) === null && stillLooksLikeName(n)) pushAll(n);
  const seen = new Set<number>();
  // 每个位置只看一次；新认出的姓名才追加它的出现位置，所以必然结束
  while (ends.length > 0) {
    let k = ends.pop()!;
    if (seen.has(k)) continue;
    seen.add(k);
    if (text[k] === "（" || text[k] === "(") {
      const close = text.slice(k, k + 22).search(/[）)]/);
      if (close < 0) continue;
      k += close + 1;
    }
    const sep = ENUM_SEP.exec(text.slice(k, k + 6));
    if (!sep) continue;
    const j = k + sep[0].length;
    if (ROLE_START.test(text.slice(j))) continue;
    const name = pairNameAt(text, j, orgAliases);
    if (!name) continue;
    if (!out.has(name)) {
      out.add(name);
      pushAll(name);
    } else ends.push(j + name.length);
  }
}

/**
 * 规则早先认出、已存进事项令牌表的值，还算不算已知姓名（v9.4 第 25 批）：旧规则把内核说明与方法正文里的“任务”“权利”“时告知”一类认成过姓名，
 * 这些条目留在表里（旧成果里的代号照常还原），但不再当作已知姓名去匹配新文字。
 * 复核 Q7-01：只退役列明的误认值，不按规则泛化判断——泛化会让以前认出的真名（音译名、含这些字的名字）此后明文发出。
 */
const KNOWN_MISREADS = new Set([
  "任务", "修改", "修订", "文稿", "关键", "单列", "文风", "解除", "解除权", "权利", "权属", "权益", "公示", "高管", "董监高", "章程另", "原样使", "迟延受",
  "封闭式", "容忍简", "劳动者", "明且", "时告知", "范围须", "由只取", "项只取", "文只写", "成一项", "时问", "时询问", "容待", "由律师", "师按", "明须",
  "向律师", "向股东", "向股", "和监事", "应赔偿", "查哪些", "都写了", "涉及·不涉及·待", "材料载明·推论·待", "工具结果·区间·待", "出庭·补充反证·调查取证",
  // 第 35 批真实走查：此前登记进事项令牌表的误认（“转让方违反陈述”“违约方迟延”“股东向第三方”“转让方向受让方”）。
  // “应进”这类“应＋一字”可能是真名（“联系人：应进，”），不列入——已误登记的由律师在当事人名单里删除
  "方迟延", "方依法", "方通过", "方违反", "方转", "向第三", "向受",
  // 第 27 批真实模型走查：合同正文里的误认（“不承担任何间接损失”“卖方严重违约”等）
  // “严格”是两字值，可能是以前认对的真名（“被告：严格，女”），不退役（复核 Q8-02）
  "何间接", "严重违", "严重迟", "全面履", "连续两",
  // 第 29 批真实模型走查：股权转让协议里的误认（“甲方应缴纳的个人所得税”“任期三年”“监事任期届满”）
  "应缴纳", "任期三", "任期届", "应遵守",
  "应全额", "应负责", "应依法", "任何", "任何披", "向乙", "由双", "付款义", "付清全", "任职期", "时生效",
  // 同一形态（“乙方向甲方”“由对方承担”）：旧规则在其他事项里学进令牌表的同类值一并退役（货款纠纷事项里“向甲”仍在替换合同原文）
  "向甲", "向丙", "向双", "向对", "向一", "由甲", "由乙", "由丙", "由对", "由一",
  // 第 29 批复测：货款纠纷事项令牌表里旧规则学进的值（“被告向原告支付”“甲方向乙方采购”“对方亦确认”“法定代表人和联系方式”
  // “和实际”“双方确认的封样”，以及把句点当间隔号读出的一段）仍在替换合同原文
  "向原", "方采", "方亦", "和联", "和实", "封样", "元.保全费未发生不",
  // V13 第 38 批（W6 真实走查与历次 828 份材料复扫）：此前规则学进事项令牌表的连词、情态字开头的误认
  "应事先", "由财务", "和期限", "和完成", "和家属", "和财务", "和依赖", "和管辖", "和整改", "和候选", "和关联", "向贵", "向仲", "应法域", "和责任", "由指定", "由独立",
  // 第 76 批真实回归 L-cr1：“……仍归乙方，但乙方应确保”学进事项令牌表的“但乙”（同形的“但甲、但丙、但丁”一并退役）
  "但甲", "但乙", "但丙", "但丁",
  // 第 78 批盲评（T2 尽调、T3 诉讼全景）：此前学进事项令牌表的误认值
  "向本", "向两", "应根", "应严格", "但通过", "党组成", "国电南", "连业务", "连蓝图", "蓝图设", "方造成", "付相", "强制", "强求", "利用",
]);
export function stillLooksLikeName(value: string): boolean {
  // 整条值就是常用词的（“劳动”“付款”，第 35 批）同样退役：此前误登记进事项令牌表的条目在规则修正后不再替换
  return !KNOWN_MISREADS.has(value) && !COMMON_WORDS.has(value) && !(value.length === 3 && (NEVER_GIVEN.has(value.slice(1)) || NEW_HEAD.has(value.slice(0, 2))));
}

// ── 第 79 批：公司治理文件、签字栏、“由某某负责”、英文签署 ─────────────────────────────

/**
 * 两套真实尽调案例 47 页人工标注（双人独立标注，κ 0.989）的召回评测：自然人提及只认出 23%，漏掉的集中在
 * 股东会 / 董事会决议（“选举柯某为董事长，免去祁某董事长职务”“同意栾某担任董事”“会议由董事长祁某先生主持”）、
 * 签字栏（“董事签字：柯某 孙某 时某”）、人员明细表与对账单（见 tableCells）、“本案秘书工作由简某负责”、英文证书“Signed by: Tan Wei”。
 * 这些写法的证据都在两边：左边是任免动词或职务，右边是“为 + 职务”“担任”“辞去”“职务”“先生 / 女士”等。两边都有才认，名字形状另按 cueNameShape 严查。
 */
function cueNameShape(v: string, strong: boolean): boolean {
  if (!/^[一-龥]{2,4}$/.test(v)) return false;
  const s = surnameAt(v, 0);
  if (s === 0 || v.length - s < 1 || v.length - s > 2) return false;
  const given = v.slice(s);
  if (!(strong ? strongGivenOk(given) || givenOk(given, true) : givenOk(given, true))) return false;
  if (!strong && ![...given].some((c) => GIVEN_CHARS.has(c))) return false;
  if (COMMON_WORDS.has(v) || COMMON_WORDS.has(v.slice(0, 2)) || NOT_NAME_TAIL.has(v.at(-1)!) || !stillLooksLikeName(v)) return false;
  // 复核 #2：“同意任命为总经理”的“任命”以姓氏“任”开头——任免动词本身不是名字
  if (GOV_VERB_HEAD.test(v)) return false;
  return true;
}
const GOV_VERB_HEAD = /^(?:任命|任免|任职|任期|任何|聘任|选举|委派|提名|免去|罢免|解聘|增补|补选)/;

const GOV_TITLE = "(?:副?董事长|执行董事|独立董事|董事|监事会主席|职工监事|监事|副?总经理|总裁|经理|财务负责人|财务总监|董事会秘书|法定代表人)(?![单位会处部机构成员])";
const GOV_LEFT_RE = new RegExp(`(?:选举|选聘|聘任|聘请|聘用|任命|委派|推选|推举|免去|免除|解聘|罢免|同意|批准|提名|增补|补选|原${GOV_TITLE}|${GOV_TITLE})`, "g");
const GOV_RIGHT_RE = new RegExp(
  `^(?:为(?:公司|本公司|新一届|第[一二三四五六七八九十]+届)*${GOV_TITLE}|担任|辞去|辞职|先生|女士|同志|的?${GOV_TITLE}(?:职务|一职))`,
);
/** 左边是“同意 / 批准 / 提名”这类泛用词时，右边只认“担任 / 辞去 / 辞职 / 先生 / 女士”（复核 #2：“同意华润为监事单位”“同意罗马为董事”）。 */
const GOV_WEAK_LEFT = new Set(["同意", "批准", "提名"]);
const GOV_STRONG_RIGHT_RE = /^(?:担任|辞去|辞职|先生|女士|同志)/;
/** “由某某负责 / 主持 / 签收”：右边的动词是负责类，名字形状按一般证据查（名字里须有常见名字用字）。 */
const BY_RIGHT_RE = /^(?:负责|主持|签收|经办|代收|记录|代为|担任|出任)/;
/** 章程、股东名册的出资列举：“张宏伟，认缴出资600万元，占60%；李慧敏，认缴……”（V55 评测材料重扫） */
const CAPITAL_RE = /(?:^|[：:；;，,、。\n\s])([一-龥]{2,3})[，,\s]{1,2}(?=(?:认缴|实缴|出资|持股|持有))/g;

function governanceNames(text: string, out: Set<string>): void {
  GOV_LEFT_RE.lastIndex = 0;
  for (const m of text.matchAll(GOV_LEFT_RE)) {
    const j0 = m.index! + m[0].length;
    for (const j of [j0, j0 + 1]) {
      // 左边词后多一个功能字（“同意由张三担任”）：从下一个字读；“由”本身也是姓氏，姓氏后又是姓氏时不从“由”读
      if (j === j0 + 1 && !FUNCTION_BEFORE.has(text[j0] ?? "")) continue;
      if (j === j0 && FUNCTION_SURNAMES.has(text[j] ?? "") && surnameAt(text, j + 1) > 0) continue;
      let hit: string | null = null;
      for (const len of [3, 2, 4]) {
        const v = text.slice(j, j + len);
        const right = text.slice(j + len, j + len + 16);
        if (GOV_RIGHT_RE.test(right) && (!GOV_WEAK_LEFT.has(m[0]) || GOV_STRONG_RIGHT_RE.test(right)) && cueNameShape(v, true)) {
          hit = v;
          break;
        }
      }
      if (hit) {
        out.add(hit);
        break;
      }
    }
  }
  for (const m of text.matchAll(CAPITAL_RE)) if (cueNameShape(m[1]!, false)) out.add(m[1]!);
  // 由某某负责
  for (const m of text.matchAll(/由/g)) {
    const j = m.index! + 1;
    for (const len of [3, 2]) {
      const v = text.slice(j, j + len);
      if (BY_RIGHT_RE.test(text.slice(j + len, j + len + 4)) && cueNameShape(v, false)) {
        out.add(v);
        break;
      }
    }
  }
}

/** 签字栏：“董事签字：柯某 孙某 时某”（空白、换行分隔的一串姓名）。遇到不像姓名的一段即停。 */
const SIGN_LIST_RE = /(?:签字|签名|签章|签署人?)\s*[）)]?\s*[：:]\s*/g;
function signatureListNames(text: string, out: Set<string>): void {
  SIGN_LIST_RE.lastIndex = 0;
  for (const m of text.matchAll(SIGN_LIST_RE)) {
    let k = m.index! + m[0].length;
    for (let n = 0; n < 12; n++) {
      const tok = /^[一-龥]{2,4}(?=[ \t\u3000\n]|$)/.exec(text.slice(k, k + 6))?.[0];
      if (!tok || !cueNameShape(tok, true)) break;
      out.add(tok);
      k += tok.length;
      while (/[ \t\u3000\n]/.test(text[k] ?? "")) k++;
    }
  }
}

/** 英文签署：“Signed by: Tan Wei”“Authorized by: …”。 */
const LATIN_TITLE_WORDS = /\b(?:authori[sz]ed|signatory|representative|manager|director|officer|executive|chairman|chairwoman|secretary|partner|president|attorney|agent|witness|company|seal|stamp|name|title|date)\b/i;
const LATIN_SIGN_RE = /(?:Signed by|Authori[sz]ed by|Approved by|Signature)\s*[:：]\s*/g;
function latinSignedNames(text: string, out: Set<string>): void {
  LATIN_SIGN_RE.lastIndex = 0;
  for (const m of text.matchAll(LATIN_SIGN_RE)) {
    const v = readLatinAt(text, m.index! + m[0].length);
    // 复核 #5：双语签字栏里的职务套话（“Signature: Authorized Signatory”）不是名字
    if (v && !LATIN_TITLE_WORDS.test(v)) out.add(v);
  }
}

/**
 * 规则识别出的候选姓名（去重；不含位置）。
 * `anchors`（第 75 批 S-7）：当事人词典、令牌表里的自然人在本段的位置（令牌化时这些位置已遮盖）——只作并列的锚点（“〔张伟〕、李娜在场”的李娜），本身不进结果。
 */
export function recognizeNames(text: string, o: { anchors?: readonly { start: number; end: number }[] } = {}): Set<string> {
  const out = new Set<string>();
  ROLE_RE.lastIndex = 0;
  for (const m of text.matchAll(ROLE_RE)) {
    // “担任”其实是“承担”的后一字加下一词的首字（“不承担任何间接损失”）：不是角色词（第 27 批真实模型走查：
    // “何间接”被认成姓名，模型收到“不承担任〔自然人·1〕损失”，一条责任限制条款被改坏）
    if (m[0].startsWith("担任") && text[m.index! - 1] === "承") continue;
    const j = skipSeparators(text, m.index! + m[0].length);
    // 角色词后直接接“应”（中间没有冒号、空白、括注）是“应当”，不是姓“应”（第 35 批真实走查 R2：“甲方应进行验收”送给模型的是
    // “甲方〔自然人〕行验收”，审查意见据此误判“表述不完整”；短语表逐个补不完——表外 852 个常见“××方应＋动词”组合里 456 个被认成姓名）。
    // 只对合同当事人角色词这样处理：诉讼文书里“被告应晓明于 2025 年 3 月借款”没有标点也是姓名（第 29 批用例），有分隔的“甲方：应保国，”照常识别
    if (j === m.index! + m[0].length && text[j] === "应" && CONTRACT_ROLES.has(m[0])) continue;
    // 第 78 批盲评 T2（公司章程与助手写的尽调意见）：“经理应严格依法行使职权”“负责人应严格……”认出“应严格”，尽调报告里多出一个虚构的控股股东。
    // 职务、身份角色词（非诉讼文书的当事人称谓）后直接接“应”同样是“应当”；诉讼文书仍按第 29 批口径（“被告应晓明于……”）只排除常用短语
    if (j === m.index! + m[0].length && text[j] === "应" && !LITIGATION_ROLES.has(m[0])) continue;
    // 合同当事人代称（甲方、乙方、买方……）后没有分隔就直接接的两个字，是合同用语不是姓名（第 35 批真实走查 R3：竞业限制协议
    // “标准为乙方劳动合同解除或终止前……”把“劳动”登记成人名，此后材料与检索词里的“劳动合同法”“劳动争议”都被换成代号；
    // 同法造句，“乙方付款、乙方计算、乙方利息、乙方时限”等 330 组被误认）。代称后的真名在合同里写作“乙方：张三”“乙方（劳动者）：张三”，照常识别
    if (j === m.index! + m[0].length && PARTY_LABELS.has(m[0])) continue;
    // 非诉讼角色词后直接接连词、介词（V13 第 38 批）：“负责人和期限”“财务负责人由锦漪委派”“员工和家属”不是姓名
    if (j === m.index! + m[0].length && CONJ_AFTER_ROLE.has(text[j] ?? "") && !LITIGATION_ROLES.has(m[0])) continue;
    // 角色词后跟括注、括注后没有冒号就接连词（第 58 批真实复测：“站在受让方（目标公司）和投资方一边写”把“和投资”认成姓名，
    // 起草说明里多出一个虚构的当事人“和投资、方一边”）：是并列，不是“角色（身份）姓名”。写明冒号的（“受让方（目标公司）：和平”）照常识别
    if (j > m.index! + m[0].length && CONJ_AFTER_ROLE.has(text[j] ?? "") && !/[：:]/.test(text.slice(m.index! + m[0].length, j))) continue;
    // 非诉讼角色词后直接接“都＋动词”是副词（V14 第 39 批访谈纪要：“其他股东都缴齐了”把“都缴齐”列成自然人；法条“当事人都违反合同”）。
    // 有分隔的“证人：都明，”与诉讼文书“被告都晓峰辩称”照常识别
    if (j === m.index! + m[0].length && text[j] === "都" && CJK.test(text[j + 1] ?? "") && CJK.test(text[j + 2] ?? "") && !LITIGATION_ROLES.has(m[0])) continue;
    // 同样只在没有分隔、非诉讼角色词时：角色词后直接接常用词（“被监护人利益。”“股东查阅，”）不读姓名；“股东：利益民”照常
    if (j === m.index! + m[0].length && ROLE_FOLLOW_WORDS.has(text.slice(j, j + 2)) && !LITIGATION_ROLES.has(m[0])) continue;
    // 诉讼角色词后直接接这些常用词（第 78 批盲评 T3：“对被告强制执行”“被上诉人强求上诉人”“原告利用 Email 发送”“上诉人严格……”）：
    // 后面不是言语、出庭类动词或称谓（“被告全面辩称”“证人严格律师”仍是姓名）时不读姓名
    if (j === m.index! + m[0].length && LITIGATION_ROLES.has(m[0]) && ROLE_FOLLOW_WORDS.has(text.slice(j, j + 2)) && !RIGHT_ANCHORS.some((w) => text.startsWith(w, j + 2) || text.startsWith(w, j + 3))) continue;
    // “被告连业务蓝图设计都没有完成”（第 78 批盲评 T3）：“连……都 / 也”是让步结构，不是姓“连”
    if (j === m.index! + m[0].length && text[j] === "连" && /^连[^，。；：,;:\s]{1,10}?[都也]/.test(text.slice(j, j + 14))) continue;
    // “原告方 / 被告方”（第 78 批盲评 T3：“给被告方造成巨大损失”“被告方某某科技（北京）……辩称”认出“方造成”“方某某”）：诉讼角色词后直接接的“方”
    // 多是称谓的一部分。只在姓名之后紧跟标点或言语、出庭类动词时当姓“方”读（“原告方亦农诉称”）；空白、换行不算（OCR 断行）
    const fangLabel = j === m.index! + m[0].length && text[j] === "方" && LITIGATION_ROLES.has(m[0]);
    // 角色词与姓名之间只有逗号、顿号（“……的股东，但通过投资关系”“副总经理、党组成员”“副总经理，国电南自……”，第 78 批盲评 T2 管理层简介与章程）：
    // 非诉讼角色词（职务、身份）后的逗号不是“角色：姓名”的分隔，姓名之后须有明确边界（标点、空白、称谓、言语动词）
    const commaOnly = j > m.index! + m[0].length && /^[，,、]+$/.test(text.slice(m.index! + m[0].length, j)) && !LITIGATION_ROLES.has(m[0]);
    // 音译名与拉丁字母姓名优先（否则“阿卜杜拉·买买提”会被截成“阿卜杜”）
    const special = readDottedAt(text, j) ?? readLatinAt(text, j);
    if (special) {
      out.add(special);
      continue;
    }
    // 函件与纪要表头只在冒号或空白之后读姓名（“记录显示”“主持召开”不是）
    if (HEADER_LABELS.has(m[0].replace(/[一二三四五六七八九十\d]+$/, "")) && !/[：:\s]/.test(text[m.index! + m[0].length] ?? "")) continue;
    // 角色词与姓名之间写明了冒号（“法定代表人：顾承远，董事长”“委托代理人：许蔓，”）同样是强证据：名字里可以有一个常作名字用字的功能字。
    // 第 57 批全量验收（D-232）：客户法定代表人“顾承远”的“承”在 STOP 里，18 张诉讼卡的材料只有“法定代表人：顾承远”这一种写法，一次都没认出，
    // 以真名发给了模型。仍要求姓名右边是标点、空白或文末（readName 的 hard），“法定代表人：承担……”这类不受影响。
    const strong = HEADER_LABELS.has(m[0].replace(/[一二三四五六七八九十\d]+$/, "")) || /[：:]/.test(text.slice(m.index! + m[0].length, j));
    // “当事人一方明确表示”（民法典第五百六十三条）：角色词后的“一”被当成序号（“证人一”），“方明”被认成姓名，学进事项令牌表后
    // 法条原文成了“当事人一〔自然人〕确表示”，助手起草的“卖方明知”在回读里也被换成代号、改不掉（V14 第 39 批真实走查 A）。
    // “一方、双方、对方……”里的“方”不作姓氏读，与称谓分支同一口径
    if (partyFangAt(text, j)) continue;
    const name = readName(text, j, strong);
    if (name) {
      const after = text[j + name.length] ?? "";
      const anchoredAfter = RIGHT_ANCHORS.some((w) => text.startsWith(w, j + name.length));
      if (fangLabel && !(after === "" || (BOUNDARY.test(after) && !/\s/.test(after)) || anchoredAfter)) continue;
      if (commaOnly && !(after === "" || BOUNDARY.test(after) || anchoredAfter)) continue;
      out.add(name);
      listNames(text, j + name.length, out, strong);
    }
  }
  dottedByContext(text, out);
  headerNames(text, out);
  tableColumnNames(text, out);
  titleParenNames(text, out);
  jobTitleNames(text, out);
  definedNicknameNames(text, out);
  governanceNames(text, out);
  signatureListNames(text, out);
  latinSignedNames(text, out);
  HONORIFIC_RE.lastIndex = 0;
  for (const m of text.matchAll(HONORIFIC_RE)) {
    const k = m.index!;
    // “北京东岳律师事务所”“广东智远律师事务所”（第 78 批盲评 T3：裁判文书首部的代理律所字号被认成姓名，如“东岳、智远、公明、宁创新、南凌云”一类）
    if (m[0] === "律师" && text.startsWith("事务所", k + 2)) continue;
    // 候选：姓氏 + 2 字 / 姓氏 + 1 字（复姓各加 1）
    const tries: string[] = [];
    for (const len of [4, 3, 2]) {
      const j = k - len;
      if (j < 0) continue;
      const s = surnameAt(text, j);
      if (s === 0 || len - s < 1 || len - s > 2) continue;
      const given = text.slice(j + s, k);
      if (!givenOk(given)) continue;
      if (COMMON_WORDS.has(text.slice(j, j + 2)) || COMMON_WORDS.has(text.slice(j + 1, j + 3))) continue;
      // 较长候选的“姓氏”若其实是前一个词的功能字（“和王明律师”的“和”），放弃较长候选
      if (s === 1 && FUNCTION_BEFORE.has(text[j]!) && surnameAt(text, j + 1) > 0) continue;
      if (partyFangAt(text, j)) continue;
      // 连词、情态字其实是前一个词的末字或词中连词（“向相应法域律师”“上传人和责任律师”）：前面紧挨着普通汉字时不认（V13 第 38 批）
      if (s === 1 && FUNCTION_SURNAMES.has(text[j]!) && j > 0 && CJK.test(text[j - 1]!) && !FUNCTION_BEFORE.has(text[j - 1]!)) continue;
      // “麻烦沈律师”（V14 第 39 批真实走查 A）：称谓前一个字本身是姓（“沈律师”是称呼），名字部分又没有常见名字用字——是“麻烦”+“沈律师”，不是三字名
      if (s === 1 && given.length === 2 && surnameAt(text, k - 1) > 0 && ![...given].some((c) => GIVEN_CHARS.has(c))) continue;
      tries.push(text.slice(j, k));
    }
    if (tries.length > 0) out.add(tries[0]!);
  }
  SPEECH_RE.lastIndex = 0;
  for (const m of text.matchAll(SPEECH_RE)) {
    const k = m.index!;
    for (const len of [4, 3, 2]) {
      const j = k - len;
      if (j < 0) continue;
      const before = j === 0 ? "" : text[j - 1]!;
      // 当事方称谓之后直接写姓名再接言语动词（“转让方方明表示同意”“受让方方晓东签字确认”）：称谓等同边界（第 58 批 D-236）
      if (before !== "" && !BOUNDARY.test(before) && !FUNCTION_BEFORE.has(before) && !partyLabelEndsAt(text, j)) continue;
      const s = surnameAt(text, j);
      if (s === 0 || len - s < 1 || len - s > 2) continue;
      if (FUNCTION_BEFORE.has(text[j]!) && surnameAt(text, j + 1) > 0 && s === 1) continue;
      // 言语动词前的“应事先（说明）”“由财务（确认）”“向贵方（确认）”：姓氏位置是连词、介词或情态词，只有这一条弱证据时不认（V13 第 38 批）
      if (s === 1 && FUNCTION_SURNAMES.has(text[j]!)) continue;
      if (partyFangAt(text, j)) continue;
      const given = text.slice(j + s, k);
      if (!givenOk(given, false)) continue;
      if (COMMON_WORDS.has(text.slice(j, j + 2))) continue;
      // 只有“后面跟言语动词”这一条弱证据：名字须含常见名字用字（V13 第 38 批 W4：“现有证据支持主张”认出“支持”，
      // 学进事项令牌表后意见书里的“裁判支持数额”“能否同时支持”全被换成自然人代号；历次材料里还有“区分×31、权限×22、利益×20、危险×19”）
      // 称呼形态（“王总表示”“李工称”）是昵称，照常认出
      if (!TITLES.includes(given) && ![...given].some((c) => GIVEN_CHARS.has(c))) continue;
      out.add(text.slice(j, k));
      break;
    }
  }
  contextNames(text, out);
  // 并列与“与某某签约”（第 75 批 S-7）：放在各支之后，前面认出的姓名都可作并列的锚点
  const orgAliases = orgDefinedAliases(text);
  pairedActionNames(text, out, orgAliases);
  enumeratedNames(text, out, o.anchors ?? [], orgAliases);
  // 列明退役的误认值任何一支都不出（第 29 批真实走查：“甲方向乙方采购”里“方采”先被令牌表换掉，“向乙”后面看不到“方”，
  // 没有边界的那一支又把“向乙”认了出来，合同第 3.1、4.2、6.1 条的“向乙方”跟着被换成代号）
  for (const n of out) if (!stillLooksLikeName(n) || orgNameElsewhere(text, n)) out.delete(n);
  return out;
}

/**
 * 同一段文字里它直接接着机构组织形式（“国禾汽车集团有限公司”“东岳律师事务所”“国禾公司”）：是机构字号，不是姓名
 * （第 78 批盲评 T3：判决主文“由被告国禾负担”一类写法在 OCR 断行处把字号认成姓名，诉讼全景写成“自然人汽车集团”）。
 * 中间只允许不含介词、助词的至多 6 个汉字（“张三的有限公司”“张三在北京设立有限公司”不算）。纯函数。
 */
const ORG_NAME_AFTER = /^(?:公司|([一-龥]{0,6}?)(?:(?:律师|会计师)事务所|有限责任公司|股份有限公司|有限公司|集团))/;
function orgNameElsewhere(text: string, name: string): boolean {
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    const m = ORG_NAME_AFTER.exec(text.slice(i + name.length, i + name.length + 16));
    if (m && ![...(m[1] ?? "")].some((c) => NAME_DELIM.has(c) || FUNCTION_BEFORE.has(c))) return true;
  }
  return false;
}

/** 词典匹配（长者优先，不重叠）。 */
export function matchDictionary(
  text: string,
  entries: readonly { value: string; category: "person" | "org" }[],
  taken: { start: number; end: number }[],
  source: Hit["source"],
): Hit[] {
  // 容忍写法变体（审查 S4-02：全角、繁体、插入空白与零宽字符）；命中记规范写法，替换原文中实际出现的一段
  const byValue = new Map<string, "person" | "org">();
  for (const e of entries) if (!byValue.has(e.value)) byValue.set(e.value, e.category);
  const hits: Hit[] = [];
  // 单个折行视同插入字符（终核 S4-27）；空行、制表与编号前的换行仍是硬边界
  for (const m of matcherFor([...byValue.keys()]).find(softenSingleBreaks(text))) {
    if (taken.some((t) => m.start < t.end && m.end > t.start)) continue;
    // 代号按原文片段的字形分配（终核 S4-25）：与词典写法只差插入字符、宽度或大小写时用词典写法；
    // 繁体等不同字形的写法用原文片段本身——各有代号，还原逐字等于原文字形，不会还原成另一个写法或另一个人
    const surface = text.slice(m.start, m.end);
    // 拉丁字母姓名按词边界匹配（“Li Na”不命中“Carolina”）
    if (byValue.get(m.value) === "person" && (latinJoin(text[m.start - 1], surface[0]) || latinJoin(surface[surface.length - 1], text[m.end]))) continue;
    // 折在两行的写法（“邰\n立仁”）按原文片段单独记代号：还原须逐字保留换行（终核 S4-27），一个代号只能还原成一种写法。
    // 第 79 批曾把它并入词典写法以求同一人一个代号，独立复核后的全量回归发现还原丢换行，已撤回；这类写法照常替换、不外泄
    const value = shapeFold(surface) === shapeFold(m.value) ? m.value : surface;
    hits.push({ category: byValue.get(m.value)!, start: m.start, end: m.end, value, source });
    taken.push({ start: m.start, end: m.end });
  }
  return hits;
}

function latinJoin(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && /[A-Za-z0-9]/.test(a) && /[A-Za-z0-9]/.test(b);
}

/** 编译后的匹配器按词典内容缓存（同一事项的词典在多次令牌化之间不变）。 */
const matcherCache = new Map<string, VariantMatcher>();
export function matcherFor(values: readonly string[]): VariantMatcher {
  const key = [...values].sort().join("\u0000");
  let m = matcherCache.get(key);
  if (!m) {
    m = new VariantMatcher(values);
    if (matcherCache.size > 64) matcherCache.delete(matcherCache.keys().next().value!);
    matcherCache.set(key, m);
  }
  return m;
}

/** 供二次检测（candidates.ts）复用的规则表与读名函数：与本模块的识别同一口径。 */
export const NAME_RULES = { STOP, COMMON_WORDS, FUNCTION_BEFORE, NAME_DELIM, ORG_AFTER, ORG_TAIL, SPEECH_VERBS, CJK } as const;
export { readName };

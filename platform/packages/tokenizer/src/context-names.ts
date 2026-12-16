/**
 * 上下文加分词的姓名识别（V55 04 §12.3 “回稿里的新姓名”；K 测试 9D、9N）。
 *
 * 原有各支要求名字里有常见名字用字，或者左边是诉讼、合同角色词；“监理人员周景行在场见证”“与谢知非协商”“单据上有骆惟清的签字”都认不出，姓名以明文发出。
 * 这里换一条证据：中文分词词典不认识人名，“谢知非”会被拆成单字，而“任何、高管、向双方”是整词。候选须同时满足——
 * ① 姓氏自成一段，名字是单字，或正好是一个两字词；整个候选没有跨在别的词上；
 * ② 两侧有人的证据：左边是身份、亲属、岗位词，或介词加右边的人际动作；或右边是只有人才做的事（答应、去世、的手印、名下……）。
 * 分词用运行时自带的 Intl.Segmenter（ICU 词典，本机、无网络）；运行时没有中文词典时这一支不起作用，其余各支不受影响。
 */
import { GIVEN_CHARS, NAME_RULES, stillLooksLikeName } from "./names.ts";
import { COMPOUND_SURNAMES, surnameAt } from "./surnames.ts";

const WHO =
  "监理人员|工作人员|现场人员|施工人员|销售人员|管理人员|值班人员|安保人员|技术人员|经办人员?|司机|电工|焊工|木工|瓦工|水电工|钳工|班组长|包工头|工头|老板|老板娘|房东|房主|租客|租户|邻居|保姆|保洁|护工|学徒|" +
  "同事|同学|朋友|战友|老乡|介绍人|中间人|对接人|联络人|接收人|签收人|收件人|寄件人|收货人|提货人|送货人|领取人|使用人|车主|乘客|伤者|死者|患者|家属|车辆所有人|实际使用人|实际施工人|抄送|经手人|在场人|参加人|参会人|参会人员|与会人|与会人员|出席人|出席人员|见证人|目击者|" +
  "继承人|监护人|被监护人|遗嘱人|受赠人|赠与人|保证人|担保人|借款人|出借人|债务人|债权人|实际控制人|客户|" +
  "父亲|母亲|爸爸|妈妈|丈夫|妻子|配偶|前夫|前妻|儿子|女儿|长子|次子|三子|长女|次女|独子|独女|养子|养女|哥哥|弟弟|姐姐|妹妹|叔叔|舅舅|侄子|外甥|女婿|儿媳|岳父|岳母|公公|婆婆|祖父|祖母|其父|其母|其夫|其妻|其子|其女|其兄|其弟|其姐|其妹|" +
  "医生|护士|教练|老师|班主任|会计|出纳|采购|仓管|库管|保安|前台|店员|厨师|项目经理|项目部经理|区域经理|客户经理|产品经理|工程师|设计师|造价师|营业员|员工|学员|业主";
/** 左：身份、亲属、岗位词，其后可以有“为、是、系、有、叫”或冒号 */
const WHO_LEFT = new RegExp(`(?:${WHO})(?:[：:]\\s?|分?别?[为是系叫有])?$`);
/** 左：自报姓名、指认 */
const SAY_LEFT = /(?:本人|我叫|我是|名叫|名为|姓名为?|化名|实为|[人的者][为是系]|登记为|写的是)$/;
/** 左：对着某个人做的动作；右边还要有对应的动作或边界 */
const PREP_LEFT = /(?:与|同|跟|和|向|给|由|经|请|被|找|让|把|系|对|及|、|交给|付给|转给|借给|卖给|租给|送给|寄给|汇给|发给|汇入|登记在|挂在|告知|通知|联系|询问|委托|授权)$/;
/** 左：只对人做的动作，右边不论接什么 */
const TELL_LEFT = /(?:告知|通知|询问|联系|请教|拜访|约谈|遇到|遇见|看到|看见)$/;
/** 左：“落款处有”“借条上有” */
const HAS_LEFT = /(?:处|上|中|里|内)(?:仅|只|还|另)?有$/;
const SIGN_RIGHT = /^(?:的)?(?:签字|签名|签章|手印|指印|指模|笔迹)/;
/** 右：“某某于同年六月……” */
const WHEN_RIGHT = /^于(?:同[年月日]|当[年月日天]|次[年月日]|\d{1,4}\s*[年月]|[一二三四五六七八九十〇零○]{1,4}[年月])/;
const GIVE_LEFT = /(?:交给|付给|转给|借给|卖给|租给|送给|寄给|汇给|发给)(?:了)?$/;
/** 右：接在人名之后才成立的写法 */
const OF_RIGHT = /^的(?:签字|签名|签章|手印|指印|指模|笔迹|微信|手机|电话|号码|账户|账号|银行卡|银行账户|身份证|户籍|住处|住所|证言|证词|陈述|说法|父亲|母亲|妻子|丈夫|配偶|儿子|女儿|代理人|继承人)/;
const KIN_RIGHT = /^(?:名下|之[父母夫妻子女兄弟姐妹]|(?:[两二三四五六七八九]|\d)[人位名](?!民|员))/;
/** 右：介词后的人际动作 */
const DEAL_RIGHT =
  /^(?:于(?:\d|[一二三四五六七八九十〇零○]|当|次|同)|就[^，。；]{1,20}(?:协商|沟通|达成|约定)|多次|曾经?|再次|当[场面日天]|口头|书面|电话|微信|另行|共同|一起|协商|商量|商议|沟通|联系|核对|核实|对账|结算|签订|签署|签约|订立|达成|约定|见面|通话|交涉|借款|借[了走]|还款|归还|偿还|付款|支付|转账|汇款|打款|交付|移交|交接|交[了付]|催款|催[要讨收告]|追[讨要索]|讨要|索[要赔]|主张|送达|发[出送函]|寄[出送]|邮寄|购买|出售|出租|承租|介绍|推荐|代[为收付持签领办管]|保管|持有|签收|负责|经手|经办|驾驶|提供|承担|出具|出面|保证|担保|领[取走]|带走|取走|收[取走]|说明|解释|表示|确认|询问|了解|打听|请教|发生|吵|争吵|同居|结婚|离婚)/;
/** 右：只有人才做、才有的事（左边是分句开头时单凭它就够） */
const PERSON_RIGHT =
  /^(?:先生|女士|小姐|太太|同志|老师|律师(?!事务所|协会|函|费)|法官|检察官|（(?:时任|男|女|系|原|现|已|曾|身份证|化名|小名|又名|曾用名)|答应|承认|否认|拒绝|拒不|拒签|反对|放弃继承|不知情|并不知情|毫不知情|知情|知道|听[见说到]|看[见到]|目睹|记得|忘[了记]|去世|死亡|病故|病逝|身亡|受伤|昏迷|怀孕|离职|辞职|入职|退休|上班|下班|请假|旷工|被辞退|没有?到场|未到场|到场|在场|[都均也]在场|在家|不在|没有出庭|未出庭|尚欠|仍欠|还欠|欠[了款付]|借[了走]|签了|签过|收到过|搬走|搬离|离开|回到|赶到|来到|打电话|发微信|发短信|喝酒|驾驶|开车|师傅|大夫|教授|阿姨|大哥|大姐|口头(?:答应|同意|承诺|表示)|当场(?:答应|同意|承诺|表示|拒绝)|报[了的]警|起身|哭|笑|骂)/;
/** 右：身份已由左边说明时，后面接什么动词都行 */
const ANY_VERB_RIGHT =
  /^(?:在|已|未|没|曾|于|系|为|的|和|与|及|也|均|都|又|还|并|则|就|对|向|从|因|经|被|把|将|可|能|会|要|不|清点|出具|代|签|收|说|称|讲|放弃|同意|要求|负责|持|占|拒|口头|当场|当面|电话|微信|三月|[一二三四五六七八九十\d]+[月日年]|去世|受伤|搬|听|看|离|到|来|去|借|还|付|欠|驾|开|提供|承担|证实|证明|主张|参与|参加|操作|指示|安排|经手|经办|师傅|先生|女士|报)/;
const CLAUSE = /[，。；：、“”"‘’（）()！？!?,.;:\n\r\t|｜　\s〔〕\u0000]/;
/** 名字里可以有一个的功能字之外，这些字即便只有一个也不认 */
const NEVER = new Set([..."的了着吗呢吧啊么就这那每各某们很更最再都也只且或及与等其此该哪谁几多少第务据议话录链册府两三四五六七八九十百千亿号条款项页份次件台"]);
const NOT_SURNAME = new Set([..."和与及同跟由应向将从以为把被让给在经据按对于后时但全都还均计区何时管干单成查任双那冷关相安常强帅能曾权应因并而则项连符明方公原尚商段国海师"]);
const COMPOUND_SAFE = new Set(COMPOUND_SURNAMES.filter((s) => !["东方", "西门", "百里", "太史", "濮阳", "闻人", "南宫", "申屠"].includes(s)));

let segmenter: Intl.Segmenter | null | undefined;
function seg(): Intl.Segmenter | null {
  if (segmenter !== undefined) return segmenter;
  try {
    const s = new Intl.Segmenter("zh", { granularity: "word" });
    // 有中文词典的运行时把“法定”切成整词；没有词典的按单字切，那样每个姓氏都像人名，不能用
    segmenter = [...s.segment("法定代表人签字确认")].some((x) => x.segment.length >= 2) ? s : null;
  } catch {
    segmenter = null;
  }
  return segmenter;
}

/** 候选须与分词边界对齐：姓氏自成一段（复姓可以是一段或两段），其余是单字或一个两字词。 */
function aligned(bounds: ReadonlySet<number>, words: ReadonlyMap<number, number>, at: number, sLen: number, gLen: number): boolean {
  if (!bounds.has(at) || !bounds.has(at + sLen) || !bounds.has(at + sLen + gLen)) return false;
  // 姓氏与名字分得开；一个两字名可以是一个词（知行、清和），两段单字更常见
  return (words.get(at) ?? 0) <= sLen;
}

const shapeOk = (surname: string, given: string): boolean => {
  if (surname.length === 1 && NOT_SURNAME.has(surname)) return false;
  const cs = [...given];
  if (!cs.every((c) => NAME_RULES.CJK.test(c) && !NEVER.has(c))) return false;
  const stops = cs.filter((c) => NAME_RULES.STOP.has(c)).length;
  if (stops > (cs.length === 2 ? 1 : 0)) return false;
  const name = surname + given;
  // “施工方、承包方”：称谓，不是姓名
  if (given.endsWith("方") || given.endsWith("队")) return false;
  return !NAME_RULES.COMMON_WORDS.has(name) && !NAME_RULES.COMMON_WORDS.has(name.slice(0, 2)) && !NAME_RULES.COMMON_WORDS.has(given) && stillLooksLikeName(name);
};

/** 纯函数：text 是已遮盖代号与标识符的原文。 */
export function contextNames(text: string, out: Set<string>): void {
  const s = seg();
  if (!s) return;
  let from = 0;
  while (from < text.length) {
    while (from < text.length && CLAUSE.test(text[from]!)) from++;
    let to = from;
    while (to < text.length && !CLAUSE.test(text[to]!)) to++;
    if (to - from >= 2) clause(text, from, to, s, out);
    from = to;
  }
}

function clause(text: string, from: number, to: number, s: Intl.Segmenter, out: Set<string>): void {
  const body = text.slice(from, to);
  // 很长没有标点的一段（乱码、代码、编号串）不处理
  if (body.length > 160 || !/[一-龥]/.test(body)) return;
  let bounds: Set<number> | null = null;
  let words: Map<number, number> | null = null;
  for (let i = 0; i < body.length - 1; i++) {
    const n = surnameAt(body, i);
    if (n === 0) continue;
    const left = body.slice(Math.max(0, i - 8), i);
    // 顿号、“（”之类标点在分句之外：往前再看一个字
    const outer = i === 0 && from > 0 ? text[from - 1]! : "";
    const before = left || (/[：:、]/.test(outer) ? text.slice(Math.max(0, from - 9), from) : "");
    // 顿号并列：前一项刚认出是姓名，这一项按身份证据已具备看
    const listed = i === 0 && outer === "、" && from >= 2 && [2, 3, 4].some((k) => out.has(text.slice(from - 1 - k, from - 1)));
    const who = WHO_LEFT.test(before) || SAY_LEFT.test(before) || listed;
    const say = SAY_LEFT.test(before);
    const tell = TELL_LEFT.test(before);
    const has = HAS_LEFT.test(before);
    const prep = PREP_LEFT.test(before) && outer !== "、";
    const give = GIVE_LEFT.test(before);
    const start = i === 0;
    const compound = n === 2 && COMPOUND_SAFE.has(body.slice(i, i + 2));
    const tail = !who && !tell && !has && !prep && !start && !compound ? PERSON_RIGHT.test(body.slice(i + n + 2)) || OF_ANY.test(body.slice(i)) : true;
    if (!tail) continue;
    if (!bounds) {
      bounds = new Set([0, body.length]);
      words = new Map();
      for (const x of s.segment(body)) {
        bounds.add(x.index);
        words.set(x.index, x.segment.length);
      }
    }
    for (const g of [2, 1]) {
      const end = i + n + g;
      if (end > body.length) continue;
      const given = body.slice(i + n, end);
      if (!shapeOk(body.slice(i, i + n), given)) continue;
      // 候选正好到分句末：后面是括注、或整个候选在引号里时，往标点外再看几个字
      const right = body.slice(end) || (/[（(]/.test(text[to] ?? "") ? text.slice(to, to + 8).replace("(", "（") : start && /[”"]/.test(text[to] ?? "") ? text.slice(to + 1, to + 9) : "");
      const edge = end === body.length;
      const common = [...given].some((c) => GIVEN_CHARS.has(c));
      // 名字本身是一个普通词、又没有一个常见名字用字（标准、补足、出具、律师）：不是名字
      if (g === 2 && !common && words!.get(i + n) === 2 && !who && !/^(?:先生|女士|小姐|太太)/.test(right)) continue;
      // 末字其实是下文的动词、介词（“韩策为本案……”“孙悦签收”）：取短的读法
      if (g === 2 && !edge && (NAME_RULES.NAME_DELIM.has(given[1]!) || /[签入出否]/.test(given[1]!)) && !(PERSON_RIGHT.test(right) || DEAL_RIGHT.test(right))) continue;
      const fits = aligned(bounds, words!, i, n, g);
      const person = PERSON_RIGHT.test(right) || OF_RIGHT.test(right) || KIN_RIGHT.test(right);
      const deal = DEAL_RIGHT.test(right);
      // 右边的词很清楚时，分词把名字末字与下文粘在一起也认（“阮思/齐出/具”）
      const of = OF_RIGHT.test(right) || KIN_RIGHT.test(right);
      const ok = fits || ((who || prep || has) && (of || (has && SIGN_RIGHT.test(right)))) || (say && edge && g === 2) || (listed && edge && g === 2 && bounds.has(i)) || ((who || prep) && deal && g === 2 && bounds.has(end)) || ((person || (who && ANY_VERB_RIGHT.test(right))) && (bounds.has(i) || who) && (words!.get(i) ?? 0) <= n + (who && g === 2 && common ? 1 : 0));
      if (!ok) continue;
      // 单名证据弱（“向质、和送”）：须右边有明确的人的证据，或身份词之后到了分句末
      const hit =
        (who && (edge || person || deal || ANY_VERB_RIGHT.test(right))) ||
        (has && SIGN_RIGHT.test(right)) ||
        (tell && fits && g === 2) ||
        (start && fits && g === 2 && WHEN_RIGHT.test(right)) ||
        (give && edge && (g === 2 || n === 2)) ||
        (prep && (person || deal) && (g === 2 || n === 2 || person)) ||
        // 分句中间没有左证据：右边只有人才做的事，且两字名、与分词边界完全对齐
        (person && fits && g === 2) ||
        (start && person && (g === 2 || n === 2 || of)) ||
        (of && (g === 2 || n === 2)) ||
        (compound && (edge || g === 2 || person || deal));
      if (!hit) continue;
      if (NAME_RULES.ORG_AFTER.test(right) || (NAME_RULES.ORG_TAIL.test(body.slice(i)) && !person && !deal)) continue;
      out.add(body.slice(i, end));
      // “汪某某和毕某某都在场”：认出后一个，前面用“和、与、及”并列的也是
      const conj = /[和与及同跟]$/.test(body.slice(0, i)) ? i - 1 : -1;
      for (const k of conj > 1 ? [4, 3] : []) {
        const a = conj - k;
        if (a < 0) continue;
        const m = surnameAt(body, a);
        if (m === 0 || k - m < 1 || k - m > 2 || !shapeOk(body.slice(a, a + m), body.slice(a + m, conj)) || !aligned(bounds, words!, a, m, k - m)) continue;
        if (a === 0 || PREP_LEFT.test(body.slice(0, a)) || WHO_LEFT.test(body.slice(Math.max(0, a - 8), a))) out.add(body.slice(a, conj));
        break;
      }
      i = end - 1;
      break;
    }
  }
}
const OF_ANY = /^[一-龥]{2,4}(?:的(?:签字|签名|签章|手印|指印|指模|笔迹|微信|手机|电话|账户|账号|银行卡|身份证|证言|证词)|名下|之[父母夫妻子女]|[两二三四五][人位])/;

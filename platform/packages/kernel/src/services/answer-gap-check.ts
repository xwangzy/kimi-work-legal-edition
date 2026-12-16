/**
 * 答辩类文书收尾前容易漏、容易写反的几处（V55 第 26 轮真实复验 m07、m25，独立评分各查出几处，复核两遍都没拦住）。
 *
 * - 主语写反：“申请人认可部门负责人在系统中点击同意”——那是申请人自己的主张，认可的是我方；
 * - 引错条：用民诉法解释第一百零八条（证明标准）说“谁承担举证证明责任”，该引第九十条、第九十一条；
 * - 落款粘连：补进去的一项证据与“此致”并成一段，掉在证据目录表外；
 * - 答辩期口径：仲裁答辩的十日按“自然日”算；
 * - 解除通知：全文没写通知何时发、援引了什么，改用另一版制度作依据又没提醒律师；
 * - 证据编号：交了证据目录，正文一处编号都没有；
 * - 自证其短：证据目录里列了只有管理层审议、没有民主程序的材料；
 * - 第 27 轮又查出的：同一个词连写两遍；先说款还没付、又说按月在付；替对方写出我方的举证责任；拿“还没到期”抗辩，可开庭前就到期了；
 *   证据目录的证明目的写成待查的“是否”。
 *
 * 纯函数。能由文字直接判定的列为必改，要看上下文的交复核人判断。
 */
import { cnNumber } from "./deadline-check.ts";
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";
import { CHECKLIST, typedName } from "./doc-type.ts";

const ANSWER = /答辩(?:状|书|意见)/;
const OUTBOUND = /答辩(?:状|书|意见)|代理(?:词|意见)|起诉状|上诉状|仲裁申请书/;
const INTERNAL = /清单|对照表|复核意见|备忘|草稿-|目录|汇总/;
const sentences = (t: string): string[] => t.split(/(?<=[。；\n])/).map((x) => x.trim()).filter(Boolean);
const grams = (t: string): Set<string> => {
  const out = new Set<string>();
  for (const run of t.match(/[一-龥]{2,}/g) ?? []) for (let i = 0; i + 2 <= run.length; i++) out.add(run.slice(i, i + 2));
  return out;
};
/** 比“说的是不是同一件事”时把数字也算进去：“2024年未休5天”靠字对不上，靠数对得上。 */
const tokens = (t: string): Set<string> => new Set([...grams(t), ...(t.match(/\d+(?:\.\d+)?/g) ?? [])]);
const CN = "零一二三四五六七八九十";
/** 通知（驳回）之后又连续缺勤 N 天。 */
const AFTER_NOTICE = /(?:通知|催告|驳回|要求)[^。；]{0,20}(?:连续|仍)[^。；]{0,10}?(\d{1,2}|[二三四五六七八九十])\s*(?:个)?(?:工作日|日|天)/;
const CALLED_BACK = /(?:(20\d{2})年)?(\d{1,2})月(\d{1,2})日[^。；，]{0,12}(?:通知|催告|要求)[^。；]{0,14}(?:返岗|到岗|上班|出勤)/;
const ABSENT_SPAN = /(?:(20\d{2})年)?(\d{1,2})月(\d{1,2})日(?:至|到|—|－|-|～)(?:(\d{1,2})月)?(\d{1,2})日[^。；]{0,20}(?:未打卡|未到岗|不到岗|缺勤|未出勤|旷工)/;
/** 解除理由里的一件件事：通知没写、答辩书转述时却写进“以……为由”的。同义的说法放在同一组。 */
const REASON_FACTS = [/电话通知|通知[^。；，]{0,6}返岗|仍不到岗|拒不返岗|要求[^。；，]{0,6}返岗/, /催告/, /警告/, /约谈|谈话/, /多次|屡次|屡教不改/, /经济损失|重大损害|重大损失/, /泄露|外泄|泄密/, /伪造|虚假/, /不服从|拒不执行/];
const cellsOf = (d: AmountDoc): { where: string; text: string }[] => [...(d.paragraphs ?? []), ...(d.rows ?? []).map((r) => ({ where: r.where, text: r.cells.map((c) => String(c ?? "")).join("；") }))];

/** 句首是对方、后面跟“认可、确认、承认”。“被申请人认可”“申请人认可已收到”（对方的自认）另行排除。 */
const THEY_ADMIT = /^(?:申请人|被答辩人|原告|被上诉人)(?:对此)?(?:认可|确认|承认|不持异议|予以认可)(?!的)([^，。；]{6,80})/;
const CITES_108 = /(?:民事诉讼法〉?》?的解释|民诉法解释|民事诉讼法解释)》?[^。；]{0,10}第一百零八条/;
const BURDEN = /(?:承担|负有|负)[^。；]{0,12}举证(?:证明)?(?:的)?责任|由[^。；]{0,12}举证证明/;
const STANDARD = /高度可能|真伪不明|证明标准|确信/;
/** 说的是对方的证据（质证、三性意见），不是漏在表外的我方证据。 */
const ON_THEIRS = /(?:对方|原告|被告|申请人|被答辩人|被上诉人|上诉人)[^。；]{0,6}证据|质证|真实性|合法性|关联性|证明目的[^。；]{0,8}(?:不|异议)|不能证明|三性/;
const NOT_IN_HAND = /原件待取得|待取得|尚未取得|取得后[^。；，]{0,6}|待补(?!偿)[^。；，]{0,4}|提交前补充|待提供/;
const CLOSING_GLUED = /[。；]\s*此致\s*$/;
const CAL_DAYS = /(?:十|10)\s*(?:个)?(?:日|天)?[^。；，]{0,6}(?:自然日|日历日|日历天)|(?:自然日|日历日)[^。；，]{0,6}(?:十|10)\s*(?:日|天)/;
/** 同一个词连写两遍（“申请人任任视觉算法组”“答辩人答辩人”）。 */
const DUP = /([一-龥]{2,6})\1|任任(?!何|意|务|职|期|命)/;
const UNPAID = /(?:尚未|未曾|没有|未)(?:实际)?(?:支付|给付|发放)(?:的事实)?(?:一节)?属实|(?:认可|承认)[^。；]{0,20}(?:尚未|未)(?:支付|给付|发放)/;
const PAYS = /答辩人(?:已|一直|均)?(?:依约|按约|按月|如约|依法)[^。；不未]{0,6}(?:支付|给付|发放)/;
const OWN_BURDEN = /^(?:答辩人|被申请人|被告|我方|本公司|公司)(?:就|对|对于)(?:(?!原告|申请人|对方|被答辩人|上诉人)[^。；]){2,50}(?:应当?|依法)?(?:承担|负有|负)(?:相应|主要)?(?:的)?举证(?:证明)?(?:的)?责任/;
/** 律师写给起草人的话（“不就……作认可”“不作认可”），照抄进正文等于告诉对方我方在回避。 */
const STANCE_ECHO = /(?:不就|不对)[^。；，]{0,24}(?:作|作出|表示)认可|不作认可|不予表态|暂不表态|不作[^。；，]{0,8}否认|(?:公司|答辩人|被申请人|我方)[^。；]{0,16}(?:继续|仍在|尚在|正在)(?:进一步)?核(?:查|对|实)/;
/** 我方作出的认可；“不构成认可”“未认可”“认可书”不算。 */
const WE_ADMIT = /(?:^|[，；])(?:对此，?)?(?:答辩人|被申请人|被告|本公司|公司|我方)(?:对此)?(?:予以)?(?:认可|承认|确认)(?![书函单])([^。；]{6,80})/;
const PROVED = /已经?(?:举证|提交|提供|完成)/;
const ymd = (m: RegExpMatchArray | null): string | null => (m ? `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}` : null);
const DAY = "(20\\d{2})[年.\\-/](\\d{1,2})[月.\\-/](\\d{1,2})";
const VERSION = /(20\d{2})\s*(?:年)?\s*版?[》）)]?[^。；]{0,3}(?:员工手册)|员工手册》?\s*[（(]?\s*(20\d{2})/g;
const versionsIn = (t: string): string[] => [...new Set([...t.matchAll(VERSION)].map((m) => m[1] ?? m[2]!))];

/** 法院、仲裁委给的案号：只从应诉、受理、传票一类材料里取。 */
const CASE_NO = /[（(〔]20\d{2}[）)〕][^\s，。；、（）()]{2,16}?字?第?\d+号|[一-龥]{2,10}仲[一-龥]{0,3}[（(〔]20\d{2}[）)〕][^\s，。；、]{1,8}?\d+号/;
const bare = (t: string): string => t.replace(/[\s（）()〔〕]/g, "");
const caseNoOf = (ms: readonly { filename: string; content: string }[]): string | null => {
  const all = [...new Set(ms.filter((m) => /应诉|受理|传票|举证通知|开庭通知/.test(m.filename)).map((m) => CASE_NO.exec(m.content)?.[0]).filter((x): x is string => !!x))];
  return all.length === 1 ? all[0]! : null;
};
const RANGE = /(\d+(?:\.\d+)?)\s*[%％]?\s*(?:～|~|-|—|至)\s*(\d+(?:\.\d+)?)\s*[%％]/;
/** 合同里“……造成的，不属于质保范围”一类约定，连同同一段里写明的允许范围。 */
function exclusionsOf(ms: readonly { filename: string; content: string }[]): { filename: string; quote: string; range: RegExp }[] {
  return ms.filter((m) => /合同|协议/.test(m.filename)).flatMap((m) =>
    m.content.split(/\n+/).flatMap((line) => {
      const q = /[^。；]*不属于[^。；]{2,10}范围[^。；]*/.exec(line)?.[0]?.trim();
      const r = q ? RANGE.exec(line) : null;
      const n = (x: string): string => x.replace(".", "\\.");
      return q && r ? [{ filename: m.filename, quote: q.slice(0, 80), range: new RegExp(`(?<![\\d.])${n(r[1]!)}\\s*[%％]?\\s*(?:～|~|-|—|至)\\s*${n(r[2]!)}\\s*[%％]`) }] : [];
    }),
  );
}

export function checkAnswerGaps(docs: readonly AmountDoc[], theirClaims: readonly string[], notices: readonly string[] = [], materials: readonly { filename: string; content: string }[] = [], ours: readonly string[] = [], admitted: readonly string[] = []): CrossIssue[] {
  const out: CrossIssue[] = [];
  const push = (key: string, d: AmountDoc, at: { where: string; text: string }, problem: string, fix: string, judge: boolean, mark?: string): void =>
    void out.push({ key: `${key}|${d.filename}`, filename: d.filename, where: at.where, text: at.text.trim().slice(0, 100), problem, fix, must: true, regress: true, ...(judge ? { judge: true } : {}), ...(mark ? { mark } : {}) });
  const outbound = docs.filter((d) => d.kind === "docx" && OUTBOUND.test(typedName(d)) && !INTERNAL.test(typedName(d)));
  const answers = outbound.filter((d) => ANSWER.test(typedName(d)));
  const list = docs.find((d) => CHECKLIST.test(typedName(d)));
  // 证据目录单独成一份表，或者附在文书正文后面
  const catalog = docs.find((d) => d.kind === "xlsx" && /证据(?:目录|清单)/.test(typedName(d))) ?? docs.find((d) => d.kind === "docx" && /证据(?:目录|清单)/.test(typedName(d)) && (d.rows ?? []).length > 0) ?? answers.find((d) => (d.rows ?? []).length >= 4 && (d.rows ?? []).some((r) => r.cells.some((c) => /证明|证据/.test(String(c ?? "")))));

  const missing = (catalog?.rows ?? []).filter((r) => r.cells.some((c) => NOT_IN_HAND.test(String(c ?? ""))));
  // 认可给付是替客户花钱：清单只问什么时候付、没问同不同意，律师容易直接递出去
  const pays = answers.flatMap((d) => (d.paragraphs ?? []).filter((p) => /(?:同意|认可)[^。；]{0,24}?(?:支付|给付|补付|返还)?[^。；]{0,24}?\d[\d,]*(?:\.\d+)?\s*元/.test(p.text) && !/不(?:予)?认可[^。；]{0,30}元/.test(p.text)));
  const lists = docs.filter((d) => CHECKLIST.test(typedName(d)));
  const asked = /(?:认可|同意(?:支付|给付|补付|返还|付))[^。]{0,80}?(?:客户|公司|委托人|单位|董事|负责人|总经理)?[^。]{0,40}?(?:是否同意|同不同意|书面(?:确认|同意|授权)|授权|客户(?:确认|同意|答复))|(?:客户|公司|委托人|单位)[^。]{0,30}(?:是否同意|同不同意|确认(?:是否)?同意|书面(?:确认|同意|授权)|授权)[^。]{0,80}(?:认可|支付|给付|返还|付款|金额)/;
  if (pays.length > 0 && lists.length > 0 && !lists.some((d) => cellsOf(d).some((c) => asked.test(c.text))))
    push("pay-unasked", lists[0]!, { where: "需客户确认", text: lists[0]!.filename }, "答辩书认可了要付的钱，清单里却没有一处先问客户同不同意：这是替客户作出的让步，递出去就收不回来。", "在“需客户确认”里逐笔列出认可的项目、金额和算式，第一问写“是否同意认可并支付”，第二问才是何时付；注明最晚哪天答复，没有答复前答辩书不递交。", false);
  // 第九张独立出题的新案（D-479）：七行台账直接除以七，同一段又写“工作不满六个月”；让对方交我方掌握的门禁记录；删词删成半句
  for (const d of [...answers, ...lists]) {
    const p = cellsOf(d).find((x) => /不满六个月|0\.5\s*个月/.test(x.text) && /÷\s*(?:[7-9]|1[01])(?:\s*个?月)?\s*[＝=]/.test(x.text) && !/年限?(?:为|是)?[一二三四五六七八九十\d]+(?:年|\.5)/.test(x.text));
    if (p) push("partial-month", d, p, "这一段前面按七个月以上求平均工资，后面又说工作不满六个月：月中入职、离职的两个月没有做满，被当成整月去除，平均工资偏低，按它算的赔偿数也不对。", "只取做满的月份重算（calc.labor 给 wage_table、start_date、end_date，系统会剔除没做满的月份），正文写明取的是哪几个整月；核对清单里用到这个平均数的敞口一并改。", false);
  }
  for (const d of answers) {
    const p = (d.paragraphs ?? []).find((x) => /(?:申请人|被答辩人|劳动者)(?:应当?|须|需|需要)[^。；]{0,16}(?:出示|提交|提供)[^。；]{0,24}(?:门禁|考勤|打卡|审批|工资台账|工资支付)[^。；]{0,8}(?:记录|数据|台账|明细)/.test(x.text));
    if (p) push("ask-our-record", d, p, "正文要求对方出示的记录由我方掌握：用人单位掌握管理的证据应由用人单位提供，不提供的承担不利后果（《劳动争议调解仲裁法》第六条）。这句话等于提醒对方来要。", "删掉要求对方出示这份记录的话，只说现有记录能证明什么、不能证明什么。核对清单写明：这份记录在我方手里，被要求提供时交不交、里面有没有对我方不利的日期。", false);
  }
  for (const d of docs) {
    const p = cellsOf(d).find((x) => /(?<![原规法守准细通总分否])则[。；]|(?:并且|以及|或者|因为|由于|如果)[。；]/.test(x.text));
    if (p) push("half-sentence", d, p, "这里有半句话（停在“则”“以及”“因为”这类词上），多半是改稿时删词删断的。", "把这句话补完整，或者整句删掉；补的内容只用材料里有的。", false);
  }
  // 第十一张独立出题的新案（D-480）：前面不认对方主张的解除日，后面同意重开证明时却把它写成解除日期
  for (const d of answers) {
    const ps = d.paragraphs ?? [];
    const day = String.raw`(?:\d{4}年)?(\d{1,2})月(\d{1,2})日`;
    const of = (re: RegExp): { p: (typeof ps)[number]; on: string }[] => ps.flatMap((p) => [...p.text.matchAll(re)].filter((m) => !/(?:申请人|原告|对方)(?:所)?(?:主张|称|认为)[^，。；]{0,12}$|不(?:予)?认可[^，。；]{0,20}$/.test(p.text.slice(0, m.index))).map((m) => ({ p, on: `${Number(m[1])}月${Number(m[2])}日` })));
    const ours = [...of(new RegExp(`(?:答辩人|被申请人|公司)主张的(?:解除日(?:期)?(?:为|是))?${day}`, "g")), ...of(new RegExp(`最后工作日(?:为|是)${day}`, "g"))];
    const cert = [...of(new RegExp(`${day}(?:的|这一)?(?:解除|终止)(?:日期|日|时间)`, "g")), ...of(new RegExp(`(?:解除|终止)(?:日期|日|时间)(?:为|是|写为|记载为|写明为)${day}`, "g"))];
    const bad = ours.length > 0 ? cert.find((c) => !ours.some((o) => o.on === c.on)) : undefined;
    if (bad && /证明|载明|写明|记载|出具/.test(bad.p.text)) push("end-date-clash", d, bad.p, `同一份文书里解除日说了两个：前面我方说的是${ours[0]!.on}，这里写成${bad.on}。如果对方争的正是哪一天解除、因什么解除，这一处等于替对方认了。`, `照律师亲手写的那个日期统一；律师没写过的，证明只写“按实际解除日期记载”，不写具体哪天，并在答复里请律师定。核对清单里起草证明的那一条一并改。`, false);
  }
  // 第十三张独立出题的新案（D-481）：正文认了补发病假工资，算平均工资时却没加进去，经济补偿差额少认 3,506.47 元
  for (const d of answers) {
    const ps = d.paragraphs ?? [];
    // 一句里先说认可或同意，再写是哪笔工资、多少钱（金额在前在后都有）；年休假、加班、经济补偿另有口径，不算
    const PAY = "(?:病假工资|工资差额|补差|岗位工资|固定工资|绩效|提成|奖金)";
    const owed = ps.flatMap((p) => `${p.where}。${p.text}`.split(/[。；\n]/)).filter((x) => /认可|同意/.test(x) && !/不(?:予)?认可/.test(x)).flatMap((x) => [
      ...[...x.matchAll(new RegExp(`${PAY}([^，]{0,16}?)(\\d[\\d,]*(?:\\.\\d+)?)\\s*元`, "g"))].filter((m) => !/年休假|加班|经济补偿|请求|主张|驳回/.test(m[1]!)).map((m) => m[2]!),
      ...[...x.matchAll(new RegExp(`(?:认可|同意)在\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*元[^，]{0,8}(?:补足|支付|补发)[^，]{0,6}${PAY}`, "g"))].map((m) => m[1]!),
    ]);
    if (owed.length === 0) continue;
    const avg = ps.find((p) => [...p.text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*元?\s*[）)]?\s*÷\s*12(?!\d)/g)].length > 0 && /月平均工资|平均工资/.test(p.text) && !/申请人以[^。；]{0,40}÷\s*12/.test(p.text) && !owed.some((x) => p.text.includes(x)) && !/计入(?:本次|前述|上述)?[^。；]{0,10}(?:补发|补足|认可)|(?:补发|补足)[^。；]{0,16}(?:不在|不落在|不计入)/.test(p.text));
    if (avg) push("arrears-not-in-base", d, avg, `正文认了要补发的工资（${[...new Set(owed)].slice(0, 2).join("元、")}元），算平均工资时却没有加进去：同一份文书一边认少发、一边按没少发算。经济补偿按应得工资算，补发的落在解除前十二个月里就该计入（《劳动合同法实施条例》第二十七条）。`, "落在解除前十二个月里的补发数加进合计，重算平均工资、经济补偿差额，答辩请求、结尾、证据目录和清单里用到这个数的一并改（calc.labor 的 wage_table 里给补发月份加一项“本案补发工资”并写进 include）；不在这十二个月里的，在清单写明不计入的理由。律师选过的选项金额是没计入算出来的，照律师亲手写的算法重算，清单把两个数并列请律师定。", true);
  }
  // 第十二张独立出题的新案（D-481）：2025 年起法定节假日十三天，季度标准工时 496 小时；公司汇总表还印着 500，测算表照用了
  if (lists[0]) {
    const all = [...answers, ...lists].flatMap((d) => cellsOf(d).map((c) => ({ d, c })));
    const told = all.some(({ c }) => /(?<!\d)(?:496|165\.33|1,?984)(?!\d)/.test(c.text) && /标准工时|制度工作时间|工时标准|每季|季度/.test(c.text));
    const OLD = /(?:季|标准工时)[^。；]{0,16}(?<!\d)500\s*(?:个)?小时|(?<!\d)(?:166\.64|166\.67|167\.4)\s*(?:个)?小时/;
    const inDocs = all.find(({ c }) => OLD.test(c.text));
    const inMaterials = materials.find((m) => /标准工时/.test(m.content) && /(?<![\d,.])500(?![\d,.])|166\.64|167\.4(?!\d)/.test(m.content) && /综合计算|季度/.test(m.content) && /202[5-9]/.test(m.content));
    if (!told && (inDocs || inMaterials)) push("old-standard-hours", inDocs?.d ?? lists[0], inDocs?.c ?? { where: "计算口径", text: lists[0].filename }, `${inMaterials ? `《${inMaterials.filename}》` : "这里"}用的是旧的标准工时（每季 500 小时或每月 166.64 小时）。2025 年 1 月 1 日起法定节假日增加到十三天，全年工作日 248 天，每季 62 天即 496 小时、每月 20.67 天即 165.33 小时（人社部发〔2025〕2 号）；照旧数算，加班时数偏少。`, "2025 年起的期间按每季 496 小时（每月 165.33 小时）重算清单里的测算，写明用的是哪个标准工时；告诉律师公司汇总表用的是旧数、按新数哪几个季度会超，那份表交出去对方也能算出来。不写进答辩书正文。月计薪天数仍是 21.75 天，不用改。", true);
  }
  // 已废止的旧办法，对方又没引：正文点它的名，等于替对方把医疗补助费的出处找出来（第十三张新案）
  for (const d of answers) {
    // 2008 年以前的工龄仍可能按当时的办法分段算，这种引用不拦
    const p = (d.paragraphs ?? []).find((x) => /违反和解除劳动合同的经济补偿办法/.test(x.text) && !/2008\s*年|分段/.test(x.text));
    if (p && !theirClaims.some((c) => /经济补偿办法/.test(c)) && !materials.some((m) => /申请书/.test(m.filename) && /经济补偿办法/.test(m.content)))
      push("repealed-for-them", d, p, "正文点名引了《违反和解除劳动合同的经济补偿办法》：这份文件 2017 年已经废止，对方申请书里也没有引。写出来等于替对方指出请求的来源。", "整句删掉，只说对方的请求没有写明依据；这份文件讲了什么、为什么不能再用，写进核对清单。", false);
  }
  // 对方要求返还从工资里扣的钱：扣款有每月两成的上限，清单不提等于律师开庭才知道
  const deducted = theirClaims.some((c) => /返还[^。；]{0,30}(?:扣|罚款|垫付)|(?:工资|薪)[^。；]{0,12}(?:扣除|扣款|扣发|扣了)/.test(c));
  if (deducted && lists.length > 0 && !lists.some((d) => cellsOf(d).some((c) => /20\s*[%％]|百分之二十|两成|最低工资/.test(c.text) && /扣/.test(c.text))))
    push("deduct-cap", lists[0]!, { where: "扣款方式", text: lists[0]!.filename }, "对方要求返还从工资里扣的钱，清单没有提扣款上限：因劳动者给单位造成损失而从工资里扣的，每月不得超过当月工资的 20%，扣后不低于当地最低工资（《工资支付暂行规定》第十六条）。", "在清单里按本案的数算一遍：当月应发多少、20% 是多少、实际扣了多少、有没有书面同意；写明超出部分的风险。该条是否适用于本案这笔款（罚款、垫付款）由律师定。只写清单，不写进答辩书。", true);
  // 没说已经补正，正文却引“起诉前补正”：等于告诉对方当时没有通知
  for (const d of answers) {
    const p = (d.paragraphs ?? []).find((x) => /工会/.test(x.text) && /补正/.test(x.text) && !/已(?:经|于)?[^。；]{0,20}补正|(?:收到|出具|回复|复函|无异议)/.test(x.text.replace(/起诉前[^。；]{0,16}补正[^。；，]{0,12}/g, "")));
    if (p) push("union-cure-hint", d, p, "正文没有说工会程序已经走完，却引了“起诉前补正”的规则：没漏通知的单位不会去引它，对方一看就知道当时没有通知。", "律师没有让写补正的，删掉这条规则，只说程序问题与解除的事实、依据分开审查；已经补正的，写清补正的日期与文件。清单里写明这句话的风险。", true);
  }
  // 证据撤下、重排以后，清单或正文还按旧编号引：写着“证据十三”，目录只有十项
  const listed = (catalog?.rows ?? []).map((r) => cnNumber((/^(?:证据)?\s*([一二三四五六七八九十]{1,3}|\d{1,3})$/.exec(String(r.cells[0] ?? "").trim()) ?? [])[1] ?? "")).filter((n): n is number => n !== null);
  const last = listed.length >= 3 ? Math.max(...listed) : 0;
  if (catalog && last > 0)
    for (const d of docs) {
      if (d === catalog || /复核意见/.test(d.filename)) continue;
      const over = cellsOf(d)
        .map((c) => ({ c, no: [...c.text.matchAll(/(?<!(?:申请人|原告|被告|对方|其|原)(?:提交的|的)?)证据\s*((?:(?:[一二三四五六七八九十]{1,3}|\d{1,2})(?!\d|年|月|日|份|项|套|张|页)[、，]?)+)/g)].flatMap((m) => m[1]!.split(/[、，]/)).map((x) => cnNumber(x) ?? 0).find((n) => n > last) }))
        .find((x) => x.no);
      if (over) push("exhibit-beyond", d, over.c, `这里写着“证据${over.no}”，可《${catalog.filename.slice(0, 40)}》只排到第 ${last} 项：要么目录撤过、重排过而这里还是旧编号，要么目录漏登了这一项。`, "对着最新的证据目录逐个核这份文件里的证据编号；编号旧了就改，我方手里有、目录漏登的才补进目录；手里没有原件、或只对对方有用的，不为这个编号新增一项，更不在目录里写“待补”，把正文这处编号删掉；改完把同一行里别的编号也对一遍。", false);
    }
  if (catalog && missing.length > 0)
    push("catalog-not-in-hand", catalog, { where: missing[0]!.where, text: missing[0]!.cells.map((c) => String(c ?? "")).join("；") }, `证据目录要交给对方和裁判机构，里面却有 ${missing.length} 行写着“${NOT_IN_HAND.exec(missing[0]!.cells.join("；"))![0]}”：等于告诉对方这份证据我方手里还没有。`, "先看这份东西在不在案卷材料里。在的，只是没见到原件：这一栏留空，目录照常列名称和证明目的，缺什么、找谁取、最晚哪天写进核对清单。案卷里一直没有出现过这一份的：把整项撤下，不是只删这几个字，清单写明没有见过它、拿到看过内容再定交不交。", false);

  for (const d of outbound) {
    for (const p of d.paragraphs ?? []) {
      const s = sentences(p.text).find((x) => CITES_108.test(x) && BURDEN.test(x) && !STANDARD.test(x) && !/第九十(?:一)?条|第九十[^。；]{0,4}九十一条/.test(x));
      if (s && !out.some((x) => x.key === `burden-article|${d.filename}`))
        push("burden-article", d, { where: p.where, text: s }, "民诉法解释第一百零八条规定的是证明到什么程度才算数（高度可能性），不是由谁举证。用它来说举证责任，对方一句话就能指出来。", "改引民诉法解释第九十条、第九十一条（先取原文核验再写条号）：主张法律关系变更或者权利受到妨害的一方，对相应的基本事实承担举证证明责任；要说对方证据没达到证明标准的，另起一句再引第一百零八条。", false, s.slice(0, 30));
      if (CLOSING_GLUED.test(p.text))
        push("closing-glued", d, { where: p.where, text: p.text.slice(-60) }, "“此致”和前一段并成了一段：补内容时写进了落款那一行。", "“此致”单独成段、顶格或缩进与原来一致；前面补的内容是一项证据的，加进证据目录的表里（编号、名称、证明目的各填各的列），不留在表外。", false, "此致");
    }
    const dup = (d.paragraphs ?? []).find((p) => DUP.test(p.text));
    if (dup) {
      const w = DUP.exec(dup.text)![0];
      push("dup-word", d, dup, `“${w}”写重了。`, `删掉多写的一遍，读一下整句通不通。`, false, w);
    }
    // 标题编号倒了：先排（一）（二），后面又冒出“一、”——读的人分不清谁在谁下面
    const heads = [...new Map((d.paragraphs ?? []).map((p) => [p.where.replace(/\s*第\s*\d+\s*段.*$/, ""), p])).entries()].filter(([h]) => /^(?:（[一二三四五六七八九十]+）|[一二三四五六七八九十]+、)/.test(h));
    const flip = /^（/.test(heads[0]?.[0] ?? "") ? heads.find(([h]) => /^一、/.test(h)) : undefined;
    if (flip) push("heading-flip", d, { where: flip[0], text: flip[0] }, `前面的标题按（一）（二）排，到“${flip[0].slice(0, 24)}”又从“一、”排起：“一、”应当比“（一）”高一级，现在倒了过来。`, "同一级标题用同一种编号接着往下排；确实是上下级的，上级用“一、”，下级用“（一）”。只改编号，不改正文；正文里引到编号的一并改。", false);
    // 文书自带的证据目录是表，补的一项却是表外一段：不论这一节的标题有没有写“目录”
    const inTable = (d.rows ?? []).filter((r) => r.cells.some((c) => /^证据\s*(?:[一二三四五六七八九十]{1,3}|\d{1,3})$/.test(String(c ?? "").trim())));
    const loose = inTable.length >= 2 ? (d.paragraphs ?? []).find((p) => /^证据\s*(?:[一二三四五六七八九十]{1,3}|\d{1,3})\s*[：:]/.test(p.text.trim()) && !/目录/.test(p.where) && !ON_THEIRS.test(`${p.where}；${p.text}`)) : undefined;
    if (loose) push("catalog-row-outside", d, loose, "证据目录是一张表，这一项却写成了表外面的一段，法院按表登记时会漏掉它。", "删掉这一段，把它作为一行加进证据目录的表里，按编号排好；“此致”等落款保持单独成段。这一段若是在说对方的证据，不动它。", true);
  }

  for (const d of answers) {
    const ps = d.paragraphs ?? [];
    const all = ps.map((p) => p.text).join("\n");
    for (const p of ps)
      for (const s of sentences(p.text)) {
        const m = THEY_ADMIT.exec(s);
        if (!m) continue;
        const want = grams(m[1]!);
        if (want.size < 4) continue;
        // 律师在争点页写明“认可……”的那件事，正文写成对方认可：主语一定是反的
        const mine = ours.flatMap((x) => x.split(/[；。\n]/)).find((x) => /^\s*认可/.test(x) && [...grams(x)].filter((g) => want.has(g)).length >= want.size * 0.6);
        if (mine) {
          if (!out.some((x) => x.key === `we-admit-flip|${d.filename}`))
            push("we-admit-flip", d, { where: p.where, text: s }, `律师定的是我方“${mine.trim().slice(0, 40)}”，这一句却写成对方认可，主语反了。`, "主语改成我方（答辩人、被申请人），后面的“但……”照旧。", false, s.slice(0, 24));
          continue;
        }
        const claim = theirClaims.find((c) => [...grams(c)].filter((g) => want.has(g)).length >= want.size * 0.6);
        if (claim && !out.some((x) => x.key === `they-admit|${d.filename}`))
          push("they-admit", d, { where: p.where, text: s }, `这一句写的是对方认可，可这件事本来就是对方的主张（“${claim.slice(0, 40)}”）：多半是把主语写反了，应当是我方认可。`, "照律师对这一项定的回应写清是谁认可：我方认可的，主语写我方；律师没有定认可的，改成按律师定的回应写。", true, s.slice(0, 24));
      }
    // 律师定了按哪一版制度解除，正文却写符合另一版
    const basis = ours.flatMap((x) => [...x.matchAll(/解除依据[为是]?\s*《?[^。；，]{0,8}?(20\d{2})\s*年?版/g)].map((m) => m[1]!))[0];
    const strayed = basis ? ps.flatMap((p) => sentences(p.text).map((s) => ({ where: p.where, text: s }))).find((x) => /(?:符合|构成|属于|违反|依据|落入)[^。；]{0,16}第\s*\d/.test(x.text) && /(?:符合|构成|违反|依据)[^。；]{0,10}20\d{2}/.test(x.text) && /严重|旷工|解除/.test(x.text) && !/通知|援引|载明|休假须|经部门负责人/.test(x.text) && versionsIn(x.text).some((v) => v !== basis)) : undefined;
    if (basis && strayed)
      push("basis-against-lawyer", d, strayed, `律师定的解除依据是 ${basis} 版，这一句却说符合另一版的规定。对方正在质疑那一版，写在前面等于把最弱的依据摆在最前。`, `这一句只写 ${basis} 版的条文；另一版只在转述解除通知、或者回应对方质疑时提到。`, false, strayed.text.slice(0, 24));
    const echo = ps.flatMap((p) => sentences(p.text).map((s) => ({ where: p.where, text: s }))).find((x) => STANCE_ECHO.test(x.text));
    if (echo)
      push("stance-echo", d, echo, `“${STANCE_ECHO.exec(echo.text)![0].slice(0, 30)}”是律师交代起草人的话，抄进了要递交的文书：等于告诉对方和仲裁庭，这件事我方不肯说清。`, "删掉这半句。正文只写站得住的那一面（法律规则、已有证据证明的事实），或者写“即使……，也不等于……”；我方在回避什么只留在核对清单里。", false, echo.text.slice(0, 24));
    // 我方认可了什么，逐句对律师定的：没定过的，等于替当事人自认
    if (admitted.length > 0) {
      const loose = ps.flatMap((p) => sentences(p.text).flatMap((s) => {
        const m = WE_ADMIT.exec(s);
        if (!m || /元|请求|金额/.test(m[1]!)) return [];
        const want = tokens(m[1]!.split(/但|不认可|，不/)[0]!);
        return want.size >= 4 && !admitted.some((a) => { const g = tokens(a); return [...want].filter((w) => g.has(w)).length >= want.size * 0.3; }) ? [{ where: p.where, text: s }] : [];
      }));
      if (loose.length > 0)
        push("own-admit-undecided", d, loose[0]!, `正文替我方认可了律师没有定过的事：${loose.slice(0, 4).map((x) => `“${x.text.slice(0, 50)}”`).join("、")}。写进对外文书就是自认，很难收回。`, "逐句对【律师已经定下的】：确实定了承认的不动；没定的，改成不表态的写法（“即使……，也不等于……”）或者删掉，这件事写进核对清单请律师定。补正手续没办完的，也不写成“正在办理”“将依法办理”。", true, loose[0]!.text.slice(0, 24));
    }
    // “经通知后连续 3 日不到岗”：拿同一份里写的通知日、缺勤日一算，不够 3 日
    const run = ps.flatMap((p) => sentences(p.text).map((t) => ({ where: p.where, text: t }))).find((x) => AFTER_NOTICE.test(x.text) && /不到岗|未到岗|缺勤|旷工|未出勤/.test(x.text));
    const back0 = CALLED_BACK.exec(all);
    const span = ABSENT_SPAN.exec(all);
    if (run && back0 && span) {
      const raw = AFTER_NOTICE.exec(run.text)![1]!;
      const n = /\d/.test(raw) ? Number(raw) : CN.indexOf(raw);
      const at = Date.UTC(2000, Number(back0[2]) - 1, Number(back0[3]));
      const from = Date.UTC(2000, Number(span[2]) - 1, Number(span[3]));
      const to = Date.UTC(2000, Number(span[4] ?? span[2]) - 1, Number(span[5]));
      const left = Math.round((to - Math.max(at, from)) / 86_400_000) + 1;
      if (at > from && at <= to && left < n)
        push("after-notice-days", d, run, `这一句说通知之后连续 ${n} 日不到岗，可同一份文书写的是 ${Number(back0[2])} 月 ${Number(back0[3])} 日才通知，缺勤到 ${Number(span[4] ?? span[2])} 月 ${Number(span[5])} 日为止：通知当天也算上，最多 ${left} 日。解除靠的就是“连续 ${n} 日”，对方拿我方自己写的日期就能推翻。`, `写成“${Number(span[2])}月${Number(span[3])}日至${Number(span[5])}日连续${n}日未到岗”，通知返岗单独写成其间的一件事，不写成 ${n} 日的起点。核对清单里同样的说法一并改。`, false, run.text.slice(0, 24));
    }
    // 转述解除通知的理由：通知里没有的事，不能写进“以……为由”
    if (notices.length > 0) {
      const said = notices.join("\n");
      const told = ps.flatMap((p) => sentences(p.text).map((t) => ({ where: p.where, text: t }))).flatMap((x) => {
        const m = /(?:公司|答辩人|被申请人|通知书?》?)(?:[^。；]{0,24})以([^。；]{6,240}?)为由[^。；]{0,80}解除/.exec(x.text);
        const extra = m && !/主张|诉称|认为/.test(x.text.slice(0, m.index)) ? REASON_FACTS.flatMap((f) => (f.test(m[1]!) && !f.test(said) ? [f.exec(m[1]!)![0]] : [])) : [];
        return extra.length > 0 ? [{ ...x, extra }] : [];
      })[0];
      if (told)
        push("notice-reason-added", d, told, `转述解除理由时写进了“${told.extra.join("”“")}”，解除通知书里没有这一条。仲裁审的是通知当时写明的理由，通知书就在证据里，一对就知道不一致。`, "“以……为由”里只照解除通知书的原话写；通知之外的事实（打过电话、约谈过）另起一句写成经过，不说成解除理由。", false, told.text.slice(0, 24));
    }
    // 引司法解释“用人单位负举证责任”来支持自己：等于提醒仲裁员去看我方缺的那份证据
    if (!out.some((x) => x.key === `own-burden|${d.filename}`)) {
      const cited = ps.flatMap((p) => sentences(p.text).map((t) => ({ where: p.where, text: t }))).find((x) => /用人单位(?:应当?|依法)?(?:承担|负有?)(?:相应)?(?:的)?举证(?:证明)?(?:的)?责任/.test(x.text) && !PROVED.test(x.text) && !/申请人[^。；]{0,30}(?:主张|认为|援引)/.test(x.text));
      if (cited) push("employer-burden-quoted", d, cited, "答辩书自己引了“用人单位负举证责任”这条规则：这一项我方证据不齐的，等于把对方该说的话先说了。", "我方证据已经齐的，改成“已提交某某证据（证据 N）证明……”；还没齐的，删掉这条规则，只写我方有据可查的事实，缺什么证据、补不上会怎样写进核对清单。", true, cited.text.slice(0, 24));
    }
    const no = caseNoOf(materials);
    if (no && ps.length >= 4 && !bare(`${d.title ?? ""}${all}${(d.rows ?? []).flatMap((r) => r.cells).join("")}`).includes(bare(no)))
      push("case-no", d, { where: "首部", text: ps.slice(0, 6).map((p) => p.text).join("").slice(0, 80) }, `通篇没有案号，应诉材料里写着“${no}”：法院、仲裁委收到后对不上案子。`, `在首部案由那一句写明案号“${no}”。`, false);
    for (const x of exclusionsOf(materials)) {
      const at = ps.find((p) => x.range.test(p.text) && /超出|不符合|高于|低于/.test(p.text));
      if (!at || /不属于[^。；]{0,10}范围/.test(all)) continue;
      push("exclusion-unused", d, at, `这里写了对方超出约定的使用条件，却没写后果：《${x.filename.slice(0, 40)}》约定“${x.quote}”。只说超标、不说不属于质保范围，这条抗辩等于没说完。`, "补一句：依合同哪一条，因此造成的故障不在质保范围之内，我方到场处理不等于承认设备有缺陷；条号按合同原文写。材料只够说明一次超标的，只对那一次说。", true);
      break;
    }
    // 同一件事先认没付、又说在付
    const unpaid = ps.find((p) => UNPAID.test(p.text));
    const pays = unpaid && ps.find((p) => PAYS.test(p.text));
    if (unpaid && pays) push("unpaid-vs-paying", d, pays, `前面写了“${(UNPAID.exec(unpaid.text) ?? [""])[0]}”，这里又写“${(PAYS.exec(pays.text) ?? [""])[0]}”：两句说的是同一笔钱的，对方会直接指为陈述不实。`, "说的是同一笔钱的：只照材料写已付到哪一期、哪一期没付；表示今后会付的，写成“自某期起将按约定支付”。说的是两笔不同的钱，写清各是哪一笔。", true, (PAYS.exec(pays.text) ?? [""])[0]);
    for (const p of ps) {
      const s = sentences(p.text).find((x) => OWN_BURDEN.test(x.replace(/^依照[^，]*，/, "")) && !PROVED.test(x));
      if (!s) continue;
      push("own-burden", d, { where: p.where, text: s }, "答辩书自己写明这件事由我方举证：等于替对方把举证负担摆上桌。", "删掉这句。证据已经有的，改成我方已举证证明了什么、见哪份证据；证据还没拿到的，写进核对清单，写明最晚哪天要拿到。", true, s.slice(0, 24));
      break;
    }
    // “还没到期”的抗辩：开庭前就到期的，到庭上就不成立了
    const hearing = list && cellsOf(list).filter((c) => /开庭/.test(c.text)).map((c) => ymd(new RegExp(`开庭[^。]{0,12}?${DAY}|${DAY}[^。；]{0,12}?开庭`).exec(c.text)?.filter((x) => x !== undefined) as RegExpMatchArray | null)).filter((x): x is string => !!x).sort().at(-1);
    if (hearing)
      for (const p of ps) {
        const s = /(?:尚未|未)(?:届至|届|到)(?:履行|支付|付款)?(?:期|日)|未届期/.test(p.text) ? ymd(new RegExp(`${DAY}日?前(?:支付|给付|付清|发放)`).exec(p.text)) : null;
        const told = s && cellsOf(list).some((c) => /开庭|庭审/.test(c.text) && /到期|届期|届满|届支付期|失效/.test(c.text) && /补偿|款/.test(c.text));
        if (!s || s >= hearing || told) continue;
        push("due-before-hearing", d, p, `拿“还没到支付期”作抗辩，可这笔钱 ${s} 到期，${hearing} 才开庭：到庭上这个理由就不成立了，核对清单没有提醒。`, "正文可以保留到提交日为止的说法；核对清单加一条：这笔钱哪天到期、到期前付不付、付了怎么在庭上说明、不付的后果。", true);
        break;
      }
    // 证明目的写成待查事项
    const open = catalog?.rows?.find((r) => r.cells.some((c) => /^证明[^。；]*(?:及其|以及|及)?是否/.test(String(c ?? "").trim())));
    if (catalog && open) push("catalog-purpose-open", catalog, { where: open.where, text: open.cells.map((c) => String(c ?? "")).join("；") }, "证明目的里写着“是否……”：这是我方还没查清的事，不是这份证据要证明的事。", "证明目的只写这份证据能证明的事实；还没查清的、材料还没看到的，写进核对清单。这份证据内容还没见过的，不列进目录。", false);
    // 交了证据目录，正文却一处编号都没有
    if (catalog && (catalog.rows ?? []).length >= 4 && ps.length >= 8 && !/证据\s*(?:[一二三四五六七八九十]{1,3}|\d{1,3})(?!日)|目录第\s*[\d一二三四五六七八九十]+\s*项/.test(all))
      push("evidence-uncited", d, { where: ps[0]!.where, text: d.filename }, `另交了《${catalog.filename.slice(0, 40)}》，正文却没有一处写证据编号：仲裁员、法官要自己去对哪句话由哪份证据证明。`, "按证据目录的编号，在正文每处关键事实后面注（证据 N）；目录里有、正文用不上的不硬注。编号以目录为准，不另起一套。", true);

    if (!/劳动|仲裁/.test(typedName(d) + all.slice(0, 600)) || !/解除(?:劳动合同|通知)|解除合法|违法解除/.test(all)) continue;
    if (notices.length > 0) {
      const told = /解除(?:劳动合同)?通知/.test(all);
      const inNotice = versionsIn(notices.join("\n"));
      const relied = versionsIn(all).filter((v) => !inNotice.includes(v));
      const warned = list ? cellsOf(list).some((c) => /通知/.test(c.text) && /(?:未|没有?)(?:写明|援引|引用|载明)|更换|变更|事后|换成|不一致|另一版/.test(c.text)) : true;
      const firing = ps.find((p) => /解除/.test(p.text)) ?? ps[0]!;
      if (!told)
        push("notice-untold", d, firing, "答辩书论证解除合法，却没写解除通知书何时发出、何时送达、写明了哪些理由和依据。仲裁审的就是解除当时的理由，这一段不能缺。", "照解除通知书原文补一段：发出与签收的日期、通知写明的事实、援引的制度版本与条款、合同条款；再说答辩所依的每一项依据是不是通知当时就写了的。", true);
      if (inNotice.length > 0 && relied.length > 0 && !warned)
        push("notice-basis-shift", list ?? d, { where: "风险", text: `通知援引 ${inNotice.join("、")} 版，答辩依据 ${relied.join("、")} 版` }, `解除通知援引的是 ${inNotice.join("、")} 版手册，答辩书依据的是 ${relied.join("、")} 版，核对清单没有提醒：对方会说这是解除之后才换上的依据。`, "核对清单加一条风险：通知援引的是哪一版哪几条、答辩改用哪一版、通知里有没有同时援引劳动合同（有的可作衔接）、对方会怎么说、我方怎么答、最坏的结果。不写进答辩书。", true);
    }
    // 靠对方正在质疑的那一版制度的条款立论，解除依据又用另一版：清单要写明这条不被采纳时怎么办
    const doubted = [...new Set(theirClaims.filter((c) => /手册|制度/.test(c) && /民主程序|公示|未经|无效/.test(c)).flatMap(versionsIn))];
    for (const v of doubted) {
      const cite = new RegExp(`(?:员工手册[》]?\\s*[（(]\\s*${v}\\s*年?版?[）)]》?|${v}\\s*年?版[^。；，]{0,8}手册》?)[^。；，]{0,4}第\\s*(\\d+(?:\\.\\d+)*)\\s*条`);
      const at = ps.find((p) => cite.test(p.text) && !/(?:不依赖|不以|即使|退一步|无论)[^。；]{0,30}$/.test(p.text.slice(0, cite.exec(p.text)!.index).slice(-40)));
      if (!at || versionsIn(all).filter((x) => x !== v).length === 0 || !list) continue;
      const clause = cite.exec(at.text)![1]!;
      const told = cellsOf(list).some((c) => c.text.includes(clause) && /不(?:被|能|予)?(?:采纳|适用|约束|认可)|兜底|退路|不依赖|同样/.test(c.text));
      if (told) continue;
      push("rule-version-split", d, at, `这里靠 ${v} 版手册第 ${clause} 条立论，可对方正说这一版对其没有约束力，我方解除依据用的又是另一版：仲裁员会问到底适用哪一版。核对清单没有提醒。`, `正文补一句不依赖这一条也成立的理由（例如公司事前已明确不同意并要求出勤，只照材料写）；核对清单加一条：第 ${clause} 条只见于 ${v} 版，这一版不被采纳时这一段还剩什么依据、要补什么证据。律师在争点页定的解除依据不改。`, true);
      break;
    }
    if (list && (list.rows ?? []).length >= 2 && /仲裁/.test(typedName(d) + all.slice(0, 600)) && !/一裁终局|终局裁决/.test(all + docs.flatMap(cellsOf).map((c) => c.text).join("\n")))
      push("final-award", list, { where: "程序", text: list.filename }, "没有一处提到一裁终局：小额的劳动报酬、经济补偿、赔偿金类请求可能裁决即生效，用人单位不能再起诉，只能申请撤销。公司要在裁决前就知道。", "核对清单加一条：照劳动争议调解仲裁法第四十七条至第四十九条（取原文核验），按各项请求金额与当地月最低工资标准十二个月的金额比，写明哪几项可能终局；最低工资标准材料里没有的写待核，不猜数；写明用人单位申请撤销的期限与法定理由。", true);
    // 没通知工会：违纪成立也要付赔偿金，起诉前补正才免
    // 材料里有工会“无异议”的答复：走完了，不挂这个代价（第七张独立出题的新案：提示套在已通知、已答复的案子上，把风险写重了）
    const agreed = materials.some((m) => /工会/.test(m.content) && m.content.split(/(?<=[。；\n])/).some((s) => /解除|处理|决定/.test(s) && /(?:无|没有|不持|未提出?)(?:不同)?异议/.test(s)));
    // 合同期满终止不是单方解除，第四十三条管不到，也不挂（第八张新案）
    const expired = theirClaims.some((c) => /终止/.test(c)) && !theirClaims.some((c) => /解除/.test(c));
    if (list && !agreed && !expired && theirClaims.some((c) => /工会/.test(c))) {
      const rows = cellsOf(list).filter((c) => /工会/.test(c.text));
      if (!rows.some((c) => /起诉前/.test(c.text) && /赔偿金/.test(c.text)))
        push("union-cost", list, rows[0] ?? { where: "解除程序", text: list.filename }, "清单没有写明工会程序没走完（没通知，或者工会提了意见公司没有书面答复）要付什么代价：解除的理由就算成立，起诉前没有补正，仍可能按违法解除付赔偿金。", "在工会那一行写明三件事：解除理由成立也不免这一条；最晚在一审起诉前补正（书面通知理由、研究工会意见、把处理结果书面通知工会）；补不上时要付的赔偿金是多少（用正文的数）。依据照解释（一）第四十七条原文核验。", false);
    }
    // 赔偿金基数加回了旷工扣款，又说扣款合法：清单要另列不加回的数
    const back = ps.find((p) => /(?:加回|还原)[^。；]{0,24}扣(?:款|发)|扣(?:款|发)[^。；]{0,24}(?:加回|还原)/.test(p.text));
    if (back && list && !docs.flatMap(cellsOf).some((c) => /不(?:予)?(?:加回|还原)|未(?:加回|还原)/.test(c.text) && (!/计入加班|含加班/.test(back.text) || !/剔除加班|不含加班/.test(c.text))))
      push("addback-split", list, back, "正文的赔偿金基数把旷工扣款加回来当应得工资，别处又说这笔扣款扣得对，两种说法前提相反；清单也没有另列同一口径下不加回的数。", "律师定的数不改。清单加一条：同一口径下不加回扣款是多少、两个数各自的前提（扣款该不该退），由律师定用哪一个；正文补一句“即使该扣款应予返还”作为加回的前提。", true);
    // 工会复函要求先核实、先答复：单列进证据目录，等于替对方证明公司没走完程序
    const asked = materials.find((m) => /工会/.test(m.filename + m.content.slice(0, 200)) && /(?:复函|回函|意见)/.test(m.filename + m.content) && /工会[^。]{0,200}(?:请|建议|要求|希望)[^。]{0,24}(?:核实|答复|复核|暂缓|重新)|工会[^。]{0,60}(?:不同意|不赞成|有异议)|建议[^。]{0,40}(?:改作|改为|另作|其他处分|记大?过|警告|调岗|从轻)/.test(m.content));
    const reply = asked && catalog?.rows?.find((r) => /工会[^；]{0,8}(?:复函|回函|意见)/.test(r.cells.map((c) => String(c ?? "")).join("；").replace(/征求工会意见|征询工会意见/g, "")));
    if (catalog && reply)
      push("catalog-union-reply", catalog, { where: reply.where, text: reply.cells.map((c) => String(c ?? "")).join("；") }, "证据目录要提交工会的复函，可复函里写的是先核实、先答复，或者建议不要解除、改作别的处分：交上去正好证明工会提过不同意见、公司没有照办。", "证据目录只留通知工会的函，复函从这一项里拿掉；核对清单写明复函说了什么、公司有没有研究并书面答复、交不交由律师定。律师已明确要提交的不改。", true);
    const ONLY_MANAGERS = /(?:总经理|管理层|经理)(?:办公会|会议)/;
    const told = materials.some((m) => /手册|制度/.test(m.filename) && ONLY_MANAGERS.test(m.content));
    const compare = told ? catalog?.rows?.find((r) => /(?:手册|制度)[^；]*(?:(?:版本|条款|新旧)(?:比对|对照|差异)|修订(?:说明|对照|记录))|(?:版本(?:比对|对照|差异)|修订(?:说明|对照|记录))[^；]*(?:手册|制度)/.test(r.cells.map((c) => String(c ?? "")).join("，"))) : undefined;
    const selfProof = compare ?? catalog?.rows?.find((r) => { const t = r.cells.map((c) => String(c ?? "")).join("；"); return /(?:总经理|管理层|经理)(?:办公会|会议)|董事会/.test(t) && /手册|制度|审议/.test(t) && !/职工(?:代表)?大会|工会|全体职工/.test(t); });
    if (catalog && selfProof && theirClaims.some((c) => /民主程序/.test(c)))
      push("catalog-self-proof", catalog, { where: selfProof.where, text: selfProof.cells.map((c) => String(c ?? "")).join("；") }, "对方主张制度没有经过民主程序，我方证据目录却要提交载明“只经管理层审议”的材料（版本比对、修订说明常写着这一句）：交上去正好替对方证明。", "从证据目录删掉这一项并顺排编号，写进核对清单：这份材料只能证明管理层审议过，提交与否由律师定；整本手册里也带着这一条的，一并写明交出去对方会怎么用。律师已明确要提交的不改。", true);
  }

  // 仲裁答辩的十日按工作日算（办案规则第八十条）：只写自然日、没并列工作日的
  if (answers.some((d) => /仲裁/.test(typedName(d)) || /仲裁委员会/.test((d.paragraphs ?? []).map((p) => p.text).join(""))))
    for (const d of docs) {
      // 同一份里另有一行写了工作日届满日的，这一行就是并列的保守控制日
      if (cellsOf(d).some((c) => /答辩/.test(c.text) && /工作日/.test(c.text))) continue;
      const at = cellsOf(d).find((c) => /答辩/.test(c.text) && CAL_DAYS.test(c.text) && !/工作日/.test(c.text));
      if (at) push("answer-days", d, at, "仲裁答辩期的十日写成按自然日计算。劳动人事争议仲裁办案规则第八十条写明十日指工作日，依据写反了；自然日算出来的那天只能作为更早的控制日。", "用 calc.deadline（type = labor_arbitration_defense）算出工作日口径的届满日，写明依据；自然日算出的日期并列写成“保守控制日”，说明两个日子的关系。别处写到答辩期的一并改齐。", false);
    }
  return out;
}

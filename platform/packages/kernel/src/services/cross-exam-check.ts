/**
 * 质证意见的确定性核对（V55 真实复验 m13）：三轮成稿都漏了同一件事，写进方法、写进复核清单都没有拦住，所以由程序查。
 *
 * - 迟延异议：质量争议里，对方拿异议函、催告函当证据，而那一组意见只字不提“提得晚”。对方首次书面异议距验收多久，是买方质量主张最常见的破绽；
 * - 保留语：开头已统一保留核对原件的权利，各组证据又逐组再写一遍——削弱每一组的表态；
 * - 对法庭说“文本尚未提供”：没有附给我们看的材料，不等于对方没有提交。没写是谁没提供的，多半是把内部的材料缺口写进了对外正文。
 *
 * - 表态（第四轮 m13）：真实性只写“应核对”没说认不认；同一组先说不持异议又说存有疑点；替对方说“这不是它第一次提异议”；对方摘录里的聊天有几条没回应。
 *
 * - 答辩状、代理词：写了验收合格与对方书面异议的日期，没点明相隔多久（m14 连续两轮）。
 *
 * 只给线索，不替律师下结论：各项都写明“材料支持才写”。纯函数；宁可漏报不误报。
 */
import { checkInternalExhibits, checkLawyerBans, readBans } from "./lawyer-ban-check.ts";
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";
import type { KernelDb } from "../db.ts";
import type { BlobStore } from "../blobs.ts";
import { latestAmountDocs } from "../executor/amount-reconcile.ts";
import { checkReviewOpinion } from "./review-opinion-check.ts";
import { checkOwnRecord } from "./own-record-check.ts";
import { checkAfterItself, checkFilingForm, checkInternalCited, checkOwnWords, checkJurisdictionSide } from "./filing-form-check.ts";
import { checkAnswerGaps } from "./answer-gap-check.ts";
import { checkUnseenClaims } from "./unseen-claim-check.ts";
import { CHECKLIST, typedMaterial, typedName } from "./doc-type.ts";

const GROUP = /^证据\s*(?:[一二三四五六七八九十]{1,3}|\d{1,3})(?=[\s《（(：:、.．]|[^\d一二三四五六七八九十])/;
const QUALITY = /减价|减少价款|质量不符|质量问题|不符合(?:合同)?约定|质量标准/;
const NOTICE = /(?:异议|催告|质量|减价|律师|工作)?(?:函|通知书?|投诉)/;
const LATE = /距[^。；]{0,14}验收|验收[^。；]{0,14}(?:相隔|时隔|间隔)|迟延|延迟提出|逾期提出|怠于|(?:超过|已过|超出).{0,16}(?:检验|异议|质保|合理)|(?:近|约|逾|已|长达|相隔|间隔).{0,4}(?:[\d一二三四五六七八九十两]+)个?(?:月|日|天|年).{0,12}(?:才|方|始|后)|六百二十[一二]条/;
const RESERVE = /保留[^。；]{0,24}权利|(?:应|须|待|以)[^。；]{0,10}(?:核对)?原件[^。；]{0,8}(?:核对|为准|后)|核对原件|(?:与|以)[^。；]{0,16}原件[^。；]{0,30}(?:核对|一致|印证|为准)|原件[^。；]{0,24}(?:一致|为准)/;
const NO_TEXT = /(?:合同|协议|技术附件|文本|全文)(?:的?(?:文本|全文|原文|内容))?[^。；，关于对就]{0,6}(?:尚未|未曾?|没有)(?:向[^。；，]{1,8})?(?:提供|提交|附(?!加|带|随|[^。；，]{0,8}(?:条件|期限))|上传|见到?)(?![^。；，]{0,24}(?:约定|规定|依据|计算|方法|条款|标准|证据|关于|记载|载明))|(?:未见|没有见到?|未附(?!加|带|[^。；，]{0,8}(?:条件|期限))|未取得)(?:到)?[^。；，]{0,4}完整(?:的)?(?:合同|协议)?(?:文本|全文)/;
/** 我方自己量出来、低于约定的数值；法条里买受人的例外（出卖人知道或应当知道不符合约定）。 */
const BELOW = /(?:低于|未达到?|没有达到|不足|少于)[^。；，]{0,8}约定/;
/** 报修到修好用了多少天（我方自己算出来的）。 */
const SLOW = /(?:报修|接报)(?:(?!检测|开票|发票|外协|签订)[^。；]){0,60}?(?:更换|修复|修好|完成|恢复)(?:(?!检测|开票|发票|外协|签订)[^。；]){0,12}?(?<![月\d])(\d+)\s*(?:日|天)(?!\d)/;
const WHOLE = /(?:完整|连续|全部)(?:的)?(?:微信|聊天|沟通|往来|通讯)?(?:聊天)?记录/;
const SELLER_KNEW = /出卖人[^。；]{0,10}知道或(?:者)?应当知道/;
const THEIRS = /原告|被告|对方|申请人|上诉人|第三人/;

/** 真实性这一项有没有明确表态。只写“应核对”“存在疑点”，法庭不知道我方认不认。 */
const STANCE = /无异议|不持异议|不予?认可|予以认可|予以确认|不予确认|有异议|提出异议|无法确认|(?:对|该|其)[^。；]{0,30}真实性[^。；]{0,6}认可/;
const CLEAN = /(?:不持|无|没有)异议|予以认可|予以确认/;
const DOUBT = /存有疑点|存在疑点|真实性存疑/;
/** 只有在质疑真实性时才用得上的那一条：真实性已经写了无异议，又在证明目的里引它，前后相反。 */
const DOUBT_ELSEWHERE = /存有疑点的(?:视听资料|电子数据)/;
/** 替对方说话：对方的函件可能是它第一次书面提异议，正文却写“不能认定为首次异议”“此前早已多次提出”。 */
const FOR_THEM = /(?:不能|不宜|不应|不得|并非|不是)[^。；，]{0,10}首次[^。；，]{0,8}异议|此前[^。；]{0,12}(?:已经?|早已)[^。；]{0,10}(?:多次)?(?:报修|提出[^。；]{0,4}异议|反映)/;

/** 文件类证据：真实性要分文件本身与所载内容。 */
const PAPER = /合同|协议|发票|凭证|回单|函|签收|通知书/;
const FORM_STANCE = /形式(?:上的?)?(?:的)?真实|本身[^。；]{0,20}(?:无异议|不持异议|没有异议|予以认可|真实性)|(?:签章|印章|签字|签名|页码|编号|日期)[^。；]{0,16}(?:不一致|不符|缺失|存疑|无法辨认|不同)|复印件|(?:无异议|不持异议)/;
/** 聊天里对我方不利的话：对方催修、拒付、抱怨，或我方承认没修好、缺货。 */
const ADVERSE = /不稳定|没(?:有)?(?:修|弄|搞)?好|(?:修|弄|搞)好(?:了)?再|再付|又(?:坏|卡|停)|老(?:是|卡)|不行|缺货|没货|退(?:货|钱)|赔|耽误|停产/;
/** 该表态的没有表态：自己签过、收到没收到自己知道的文件，对法庭说“现不予确认”。 */
const UNSURE = /(?:不予|暂不|现不|不作|难以|无法)(?:作出?)?确认/;
/** 文件本身确有说得出的疑点时，“不予确认”站得住。 */
const DEFECT = /(?:签章|印章|签字|签名|页码|编号|日期|金额)[^。；]{0,16}(?:不一致|不符|缺失|无法辨认|涂改)|(?:我方|原告|被告|被?申请人|答辩人|委托人)[^。；，]{0,6}(?:从未|没有|未曾?)(?:签署|签订|出具|收到)/;
/** 双方都签过的文件，自己手里应当有一份，却向对方或法院要。 */
const ASK_OWN = /(?:请|要求|责令|申请)[^。；]{0,16}(?:原告|被告|对方|申请人|其)?[^。；]{0,6}(?:提交|提供|出示)[^。；]{0,8}(?:完整|全文|全部)[^。；]{0,8}(?:合同|协议)/;
/** 我方自己写出“没修好”：对方材料里没有这句话时，是替对方作证。 */
const OWN_FAIL = /(?:未|没有?|尚未)(?:能)?(?:彻底|完全|根本)?(?:修复|修好|解决|排除)/;
/** 把这次交给助手看的材料范围，当成法庭上的话说。 */
const DESK = /(?:现有|本次(?:收到|提供|附)(?:的)?)(?:证据)?(?:摘录|材料|清单)/g;
/** 内部核对表里交代起草过程的话：律师要的是“哪一点、要做什么”，不是怎么写出来的。 */
const DRAFTING = /正文(?:已|未|不再?|没有)(?:删除|写成|写入|将|把|采用)|未(?:全部)?写入正文|已通读|本轮(?:修改|起草)/;
/** 提醒律师向委托人核实这份文件收没收到。 */
const ASK_RECEIPT = /(?:核实|确认|询问|了解)[^。；\n]{0,40}(?:签收|收到|收悉|收件)|(?:签收|收到|收悉|收件)[^。；\n]{0,40}(?:核实|确认|询问)/;
const SELF_LIMIT = /(?:仅|只)对[^。；\n]{0,40}负责|(?:仅|只)(?:反映|代表|适用于)[^。；\n]{0,40}(?:样品|送检|现场|当时|当日)[^。；\n]{0,10}/;

const isoDate = (t: string): string[] => [...t.matchAll(/(\d{4})\s*(?:年|-|\/|\.)\s*(\d{1,2})\s*(?:月|-|\/|\.)\s*(\d{1,2})/g)].map((m) => `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`);

/** 对方证据摘录里逐条引出的聊天：日期加引号里的话。 */
function quotedChats(theirEvidence: readonly string[]): { date: string; quotes: string[] }[] {
  const out: { date: string; quotes: string[] }[] = [];
  for (const line of theirEvidence.flatMap((t) => t.split(/\n+/))) {
    if (!/聊天|微信|短信|截图/.test(line)) continue;
    // 一个日期后面到下一个日期之前引的几句（一问一答）算同一条
    for (const part of line.split(/(?=\d{4}\s*(?:年|-|\/|\.)\s*\d{1,2}\s*(?:月|-|\/|\.)\s*\d{1,2})/)) {
      const date = isoDate(part.slice(0, 14))[0];
      const quotes = [...part.matchAll(/“([^”]{4,80})”/g)].map((m) => m[1]!);
      if (date && quotes.length > 0) out.push({ date, quotes });
    }
  }
  return out;
}

/** theirEvidence：对方证据清单、证据摘录的全文（逐条对聊天有没有回应用；没有时不查这一项）。 */
export function checkCrossExam(docs: readonly AmountDoc[], theirEvidence: readonly string[] = [], excerpts: readonly string[] = []): CrossIssue[] {
  const out: CrossIssue[] = [];
  for (const d of docs) {
    if (d.kind !== "docx" || !/质证意见/.test(typedName(d))) continue;
    const ps = (d.paragraphs ?? []).filter((p) => p.text.trim() !== "");
    const groups: { head: string; where: string; text: string }[] = [];
    const lead: string[] = [];
    for (const p of ps) {
      const t = p.text.trim();
      // 标题在位置里（“证据1《…》 第 2 段”）；没有用标题样式的，标题自成一段
      const sec = p.where.replace(/ 第 \d+ 段$/, "");
      if (GROUP.test(sec)) {
        if (groups.at(-1)?.head !== sec) groups.push({ head: sec, where: p.where, text: "" });
        groups.at(-1)!.text += `${t}\n`;
      } else if (GROUP.test(t) && t.length <= 120) groups.push({ head: t, where: p.where, text: "" });
      else if (groups.length === 0) lead.push(t);
      else if (!GROUP.test(groups.at(-1)!.where)) groups.at(-1)!.text += `${t}\n`;
    }
    if (groups.length === 0) continue;
    const all = ps.map((p) => p.text).join("\n");
    const name = (h: string): string => h.slice(0, 40);

    if (QUALITY.test(all) && /验收/.test(all))
      for (const g of groups) {
        if (!NOTICE.test(g.head) || /检测|鉴定|报告/.test(g.head) || LATE.test(g.text)) continue;
        out.push({
          key: `xexam-late|${d.filename}|${name(g.head)}`,
          filename: d.filename,
          where: g.where,
          text: name(g.head),
          problem: `“${name(g.head)}”这一组没有提对方是什么时候才书面提出异议的。质量争议里，验收到首次书面异议隔了多久，是这类函件最直接的破绽。`,
          fix: "从材料里取三个日期：验收日、对方首次反映问题的日期（微信、电话也算）、首次书面提出异议或减价要求的日期。确属迟延的，写出相隔多久，主张对方迟延提出异议（约定了检验期、异议期的按约定；看不到约定的按合理期限，民法典第六百二十一条取原文核验后再引）。对方此前很快就用微信等反映过的，正文不写那个短的间隔（等于替对方证明它提得及时，写进“提交前核对”），改写可以成立的一面并落到结论：减价、更换要求是在验收后多久才第一次提出的，其间对方照常付款或承诺付款，没有提过减价。看不到合同全文不是不写的理由。",
          must: true,
          judge: true,
        });
      }

    const hint = (key: string, g: { where: string; head: string }, problem: string, fix: string, more: { id?: string; regress?: boolean } = {}): void =>
      void out.push({ key: `${key}|${d.filename}|${name(g.head)}${more.id ? `|${more.id}` : ""}`, filename: d.filename, where: g.where, text: name(g.head), problem, fix, must: true, judge: true, ...(more.regress ? { regress: true } : {}) });
    const noStance: typeof groups = [];
    for (const g of groups) {
      const truth = g.text.split("\n").find((t) => /^真实性/.test(t));
      if (truth && !STANCE.test(truth)) noStance.push(g);
      if (truth && CLEAN.test(truth) && (DOUBT.test(truth) || DOUBT_ELSEWHERE.test(g.text)))
        hint(
          "xexam-both",
          g,
          `“${name(g.head)}”先说对真实性不持异议，又说存有疑点、不能单独作为根据，两句相反。我方自己也提交同类记录的，后一句还会被对方拿来用在我方证据上。`,
          "二选一：我方留存的记录能印证这些对话的，写“对话内容的真实性无异议，但截图不完整”，删去“存有疑点”与相应条文，把火力放在漏掉的几条上；确有具体疑点的，写明是哪一条、疑在哪里，真实性不予认可。",
        );
      const forThem = NOTICE.test(g.head) ? g.text.split(/(?<=[。；，])/).find((t) => FOR_THEM.test(t)) : undefined;
      if (forThem)
        hint(
          "xexam-forthem",
          g,
          `“${forThem.trim().slice(0, 50)}”是在替对方说话：对方要证明自己早就提出过异议，由它自己说、自己举证。`,
          "正文删去这一句。只写对我方有利且材料支持的：这份函件距验收多久、此前历次报修各是什么原因、修好后对方照常付款或承诺付款；“对方此前通过微信、电话反映过”写进“提交前核对”，提醒律师对方会这样反驳。",
        );
    }
    if (noStance.length > 0)
      hint(
        "xexam-stance",
        noStance[0]!,
        `${noStance.map((g) => /^证据\s*[\d一二三四五六七八九十]+/.exec(g.head)?.[0] ?? name(g.head)).join("、")}的真实性一段只写了疑点和“应当核对”，没有说认不认。质证首先要表态，法庭才好记入笔录。`,
        "每一组第一句就表态，分清文件本身与所载内容：文件本身没有具体疑点的（函件、合同、发票、付款凭证、报告），写“对形式真实性无异议，对所载内容不予认可”；来源、拍摄对象无法辨认，或签章、页码、日期对不上的，写“真实性不予认可”并写明疑点；我方也留存的写“无异议”。表态与律师在争点页的决定一致。",
      );
    const chat = groups.find((g) => /聊天|微信|短信/.test(g.head));
    const unanswered = chat ? quotedChats(theirEvidence).filter((c) => !isoDate(chat.text).includes(c.date) && !new RegExp(`(?<!\\d)${Number(c.date.slice(5, 7))}月${Number(c.date.slice(8))}日`).test(chat.text) && !c.quotes.some((q) => chat.text.includes(q.slice(0, 8)))) : [];
    if (chat && unanswered.length > 0)
      hint(
        "xexam-chat",
        chat,
        `对方摘录里的这几条聊天，正文没有回应：${unanswered.slice(0, 4).map((c) => `${c.date}“${c.quotes[0]!.slice(0, 30)}”`).join("；")}。对方最想让法庭看到的就是这几句，跳过去等于默认。`,
        "逐条回应：这句话说的是哪一次、当时是什么原因、之后怎么处理的，它能证明什么、证明不了什么；同一天我方留存的完整记录里还有对我方不利的话（例如对方说修好再付款、我方说过低于约定的数值）的，正文不引，写进“提交前核对”请律师决定。",
        { id: unanswered.map((c) => c.date).join("、"), regress: true },
      );

    const theirs = theirEvidence.join("\n");
    const squash = (t: string): string => t.replace(/[\s，。；：、！？,.;:!?]/g, "");
    for (const g of groups) {
      const truth = g.text.split("\n").find((t) => /^真实性/.test(t)) ?? "";
      // 把“要证明的事实”当成“文件真不真”来否认：函件、合同、发票本身认不认，一句没说
      if (PAPER.test(g.head) && !/检测|鉴定|照片|聊天|微信/.test(g.head) && /不予?认可|不认可/.test(truth) && !FORM_STANCE.test(truth))
        hint(
          "xexam-blanket",
          g,
          `“${name(g.head)}”的真实性一段笼统写了不予认可，没有说文件本身认不认。把“所载内容不属实”写成“文件不真实”，对方拿出原件或签收记录就能当庭反驳，还会连带影响其他几组意见的可信度。`,
          "分两层写：文件本身（签章、发票、付款回单、邮寄签收）没有具体疑点的，写“对形式真实性无异议”；再写“对所载的某某内容不予认可”，理由放在证明目的里讲一次，真实性一段不重复。我方有没有收到这份函件，以材料为准，材料没写的列进“提交前核对”，正文不写否认收到。后面还要用这份文件的日期说理的，更不能否认文件本身。",
        );
      const early = g.text.split(/(?<=[。；])/).find((t) => {
        const m = /距[^。；]{0,20}验收[^。；]{0,10}?(?<!\d)(\d{1,2})\s*[日天]/.exec(t);
        return m !== null && Number(m[1]) <= 30 && !/(?:超过|已过|超出|逾期|之后|迟延)/.test(t.slice(m.index, m.index + 40));
      });
      if (early)
        hint(
          "xexam-early",
          g,
          `“${early.trim().slice(0, 60)}”写出了对方在验收后很短时间内就反映过问题，等于替对方证明它提得及时。`,
          "正文删去这个间隔（事实本身是对方自己的举证事项），写进“提交前核对”提醒律师对方会这样主张；正文只写首次要求减价、更换距验收多久，以及其间对方照常付款。",
        );
      const leak = theirs && /聊天|微信|短信/.test(g.head) ? [...g.text.matchAll(/“([^”]{5,60})”/g)].map((m) => m[1]!).filter((q) => ADVERSE.test(q) && !squash(theirs).includes(squash(q).slice(0, 8))) : [];
      const below = theirs
        ? g.text.split(/(?<=[。；])/).map((t) => {
            const m = BELOW.exec(t);
            if (!m) return null;
            if (/(?:不|未|并不|没有|并未|不存在|并无|未见|并非)$/.test(t.slice(0, m.index))) return null; // “不低于 18 箱/分钟的约定”“达到不少于约定”
            const near = t.slice(Math.max(0, m.index - 30), m.index + m[0].length + 4);
            if (/(?:原告|被告|对方|申请人)[^。；]{0,12}(?:主张|认为|称|所称)/.test(t.slice(0, m.index))) return null;
            return (near.match(/\d+(?:\.\d+)?(?=\s*(?:箱|件|%|％|毫米|mm|吨|台|个|次))/g) ?? []).some((n) => !theirs.includes(n)) ? near : null;
          }).find(Boolean)
        : undefined;
      if (below)
        hint(
          "xexam-below",
          g,
          `“${below.trim().slice(0, 60)}”是对方材料里没有的数，又低于约定，写进质证意见可能被当作我方书面承认的不利事实。`,
          "正文删去这个数，只写到场、调整、原因、修好后对方签字；这个数写进“提交前核对”和内部核对表，提醒律师提交这份记录时会同时带出来。",
        );
      const slow = theirs ? g.text.split(/(?<=[。；])/).map((t) => SLOW.exec(t)).find((m) => m && !new RegExp(`(?<!\\d)${m[1]}\\s*(?:日|天)`).test(theirs)) : undefined;
      if (slow)
        hint(
          "xexam-slow",
          g,
          `“${slow[0].trim().slice(0, 60)}”由我方写出了从报修到修好用了多少天，对方材料里没有这个数。`,
          "正文只写哪天报修、哪天到场、做了什么、哪天完成，不算天数；拖了多少天、合同约定几天修好，写进“提交前核对”。",
        );
      const whole = excerpts.length > 0 ? WHOLE.exec(g.text.replace(/(?:原告|被告|对方|申请人|责令|要求|请其?)[^。；]{0,20}(?:提交|提供|出示|导出)[^。；]{0,30}|(?:原告|被告|对方|申请人)[^。；]{0,12}(?:截图|未提交)[^。；]{0,30}/g, "")) : null;
      if (whole)
        hint(
          "xexam-excerpt",
          g,
          `“${whole[0]}”：我方手里的这份材料标题是“摘录”（${excerpts.map((f) => `《${f.slice(0, 30)}》`).join("、")}），正在指责对方截取片段时把它叫成完整、连续的记录，对方会要求当庭出示全部。`,
          "改成“我方留存的往来记录”，并在“提交前核对”提醒律师提交前导出完整记录。",
        );
      const knew = g.text.split(/(?<=[。；])/).find((t) => SELLER_KNEW.test(t));
      if (knew)
        hint(
          "xexam-exception",
          g,
          `“${knew.trim().slice(0, 60)}”引的是买方用来免除通知义务的例外，由我方主动写出来，等于提醒对方往这上面主张。`,
          "正文只引对我方有用的那一款（约定检验期、合理期限内通知），下到“异议提出已迟延”的结论；这条例外和材料里对方可能用来证明“知道”的内容（验收单备注、出厂偏差）写进“提交前核对”。",
        );
      if (leak.length > 0)
        hint(
          "xexam-leak",
          g,
          `正文引了对方没有提交的话：${leak.slice(0, 3).map((q) => `“${q}”`).join("、")}。对方的摘录里没有这几句，又对我方不利，等于我方主动递上去。`,
          "从正文删去，写进“提交前核对”，注明日期与原话，提醒律师：提交完整聊天记录时会同时带出这几句。对方摘录里有的那几句照常正面回应。",
        );
    }
    // ─── 第六轮 m13：该认的没认、向对方要自己的合同、替对方说“没修好”
    const inner = docs.filter((x) => x !== d && /质证|核对|清单|待办/.test(typedName(x))).flatMap((x) => [...(x.paragraphs ?? []).map((p) => p.text), ...(x.rows ?? []).map((r) => r.cells.join("；"))]);
    for (const g of groups) {
      const truth = g.text.split("\n").find((t) => /^真实性/.test(t)) ?? "";
      if (/检测|鉴定|评估|照片|视频|录音/.test(g.head) || !(PAPER.test(g.head) || /验收|确认单|签收单|送货单/.test(g.head))) continue;
      if (UNSURE.test(truth) && !DEFECT.test(truth))
        hint(
          "xexam-unsure",
          g,
          `“${name(g.head)}”的真实性写“${UNSURE.exec(truth)![0]}”，没有说出文件哪里有问题。自己签过字的文件、自己收没收到的函件，是我方自己知道的事；对法庭说不确认，经询问仍不说清的，可能被当作承认，对方拿出原件或签收记录就能当庭反驳。`,
          "我方签过、留存过的（合同、验收单、确认单），写“真实性无异议”；对方发来的函件与签收记录，写“对形式真实性无异议，对所载的质量问题、减价依据等内容不予认可”。材料看不出我方收没收到的，正文不写没收到，也不写不确认，在“提交前核对”加一条“向委托人核实是否签收、何时签收”。开头已保留核对原件的，这里不重复。",
        );
      if (/函|通知书?/.test(g.head) && /签收|邮寄|快递|EMS|送达/i.test(g.head + g.text) && inner.length > 0 && !inner.some((t) => ASK_RECEIPT.test(t)))
        hint("xexam-receipt", g, `对方用“${name(g.head)}”证明已经送达我方，“提交前核对”里没有提醒律师向委托人核实收没收到。`, "在《质证意见表》“提交前核对”加一条：向委托人核实这份函件是否签收、谁签收、哪天签收，有没有回复过；附上对方材料载明的寄送或签收日期。");
    }
    const ask = groups.flatMap((g) => g.text.split(/(?<=[。；])/).map((t) => ({ g, t }))).find(({ g, t }) => /合同|协议/.test(g.head) && ASK_OWN.test(t) && /(?:双方|我方)[^。；]{0,12}(?:签订|签署|合同)/.test(g.text));
    if (ask)
      hint(
        "xexam-ownpaper",
        ask.g,
        `“${ask.t.trim().slice(0, 60)}”：我方就是这份合同的签约方，手里应当有一份，向对方或法院要，等于告诉法庭我方没有准备。`,
        "正文删去这一句，要用到的约定写“以双方合同约定为准”；在“待办”里写“向委托人调取我方留存的合同及全部附件”，写明要查哪几条（检验期间、质量保证、违约责任）。对方与案外人之间的合同仍可以请法院责令提交。",
      );
    const fail = theirs
      ? groups.flatMap((g) => g.text.split(/(?<=[。；])/).map((t) => ({ g, t }))).find(({ t }) => {
          const m = OWN_FAIL.exec(t);
          // “所谓‘未解决’与服务单相反”：引号里的是在驳别人的话
          return m !== null && !/(?:所谓)?[“‘][^”’]{0,20}$/.test(t.slice(0, m.index)) && !theirs.includes(m[0]) && !/(?:原告|被告|对方|申请人|起诉状|该函|函件|报告)[^。；]{0,24}(?:主张|认为|称|所称|载|提出|证明)|(?:不能|无法|不足以)[^。；]{0,10}(?:证明|说明|认定)/.test(t.slice(0, m.index));
        })
      : undefined;
    if (fail)
      hint(
        "xexam-ownfail",
        fail.g,
        `“${fail.t.trim().slice(0, 60)}”是我方自己写出来的“没修好”，对方的材料里没有这句话，又正是对方想要的结论。`,
        "正文改成客观经过：哪天到场、做了什么、当场提出下一步怎么处理、哪天完成、完成后的实测值与对方签字人；“没修好”这句移到“提交前核对”，注明出自我方哪份记录，提醒律师提交这份记录时会同时带出来。",
      );
    const desk = all.match(DESK)?.length ?? 0;
    if (desk >= 2)
      out.push({ key: `xexam-desk|${d.filename}`, filename: d.filename, where: groups[0]!.where, text: all.match(DESK)![0], problem: `正文有 ${desk} 处写“${all.match(DESK)![0]}”。这是在说交给我们看的材料有多少，法庭看不懂，也显得没有看过对方的证据。`, fix: "改成从对方证据说起：没有疑点的直接写“合法性无异议”；确实是对方没有提交的，写“原告（被告）仅提交摘录，未提交……”。", must: false });
    for (const x of docs) {
      if (x.kind !== "xlsx" || !/质证/.test(typedName(x))) continue;
      const row = (x.rows ?? []).find((r) => r.cells.some((c) => DRAFTING.test(String(c ?? ""))));
      const cell = String(row?.cells.find((c) => DRAFTING.test(String(c ?? ""))) ?? "");
      if (cell) out.push({ key: `xexam-drafting|${x.filename}`, filename: x.filename, where: row!.where, text: cell.slice(0, 80), problem: `内部核对表写了起草过程的话（“${DRAFTING.exec(cell)![0]}”），律师看不出要做什么。`, fix: "改成要律师核对或决定的事：哪一句原话、出自哪份材料哪一天、对我方有什么影响、建议怎么处理。", must: false });
    }
    const limit = theirs.split(/(?<=[。；\n])/).find((t) => SELF_LIMIT.test(t));
    const report = groups.find((g) => /检测|鉴定|评估|审计/.test(g.head));
    // 通篇没说该谁举证：质证最基本的一句（同一轮：只写“请原告提交完整订单”，没有写举证责任，也没有请法庭责令）
    const loss = groups.find((g) => /发票|付款|加工|损失|费用|外协/.test(g.head));
    if (loss && groups.length >= 3 && !BURDEN.test((d.paragraphs ?? []).map((p) => p.text).join("\n")))
      hint(
        "xexam-burden",
        loss,
        "通篇没有写明质量不符、损失金额该由对方举证。",
        "在质量争议那一组与损失那一组各写一句：质量不符合约定、损失的发生与金额由主张的一方承担举证责任；关键材料（完整订单、原始数据、结算单）在对方手里的，写“请法庭责令对方提交”，不只写“请对方提交”。",
      );
    if (limit && report && !SELF_LIMIT.test(report.text))
      hint(
        "xexam-selflimit",
        report,
        `对方的报告自己写了“${SELF_LIMIT.exec(limit)![0].slice(0, 50)}”，正文没有用上。`,
        "在证明目的里引出这句原话：报告自己把结论限定在送检的样品和当时的现场条件，不能推及整台设备的交付质量或其他时段。",
      );

    // 对方单方或第三方形成的票据、报告，我方没见过原件：那一组留一句“以当庭核对原件为准”不算重复（V55 第九轮真实复验 m13：删掉后成了对外协票据无保留认可）
    const again = groups.filter((g) => RESERVE.test(g.text) && !/对[^。；]{0,16}形式真实性(?:无|没有)异议/.test(g.text));
    if (lead.some((t) => RESERVE.test(t)) && again.length >= 3)
      out.push({
        key: `xexam-reserve|${d.filename}`,
        filename: d.filename,
        where: again[0]!.where,
        text: again.map((g) => name(g.head)).join("；").slice(0, 80),
        problem: `开头已经统一保留了核对原件的权利，又在 ${again.length} 组证据里各写了一遍（${again.map((g) => /^证据\s*[\d一二三四五六七八九十]+/.exec(g.head)?.[0] ?? "").join("、")}），每组的表态都被冲淡。`,
        fix: "保留语只留开头那一句。各组直接表态：我方留存了同一文件、能比对的写“真实性无异议”；对方单方或第三方形成的函件、合同、发票、报告，文件本身没有具体疑点的写“对形式真实性无异议（以当庭核对原件为准），对所载内容不予认可”，这一句保留；不要因为删了保留语就改成一概不予认可；文件本身有具体疑点的才写“真实性不予认可”并写出疑点；只有影响结论的那一组才点明原件缺什么。",
        must: true,
          judge: true,
      });

    for (const p of ps) {
      const s = p.text.split(/(?<=[。；])/).find((x) => {
        const m = NO_TEXT.exec(x);
        return m && !/保留/.test(x) && !THEIRS.test(x.slice(0, m.index + m[0].length));
      });
      if (!s) continue;
      out.push({
        key: `xexam-notext|${d.filename}|${s.slice(0, 24)}`,
        filename: d.filename,
        where: p.where,
        text: s.trim().slice(0, 80),
        problem: `对法庭写“${s.trim().slice(0, 60)}”，却没有写是谁没有提供。我们手上没有全文，不等于对方没有提交；我方本来就是合同当事人时，这句话当庭就会被反驳。`,
        fix: "确实是对方没有提交的，写明“原告（被告）未提交……”；只是这次没有附给助手看的，从正文删去，改写进“提交前核对”，正文改成“以双方合同约定为准”。",
        must: true,
      });
      break;
    }
  }
  return out;
}

const PLEADING = /答辩(?:状|书|意见)|代理(?:词|意见)/;
const THEIR_QUALITY = /质量|减价|减少价款|产能|故障|瑕疵|缺陷|不符合(?:合同)?约定/;
const THEIR_NOTICE = /书面[^。；]{0,12}(?:通知|异议|提出|要求|函)|《[^》]{0,30}函》/;
const SAID_LATE =
  /距[^。；]{0,14}验收|(?:迟延|延迟|怠于|逾期|未(?:能)?及时)[^。；]{0,10}(?:异议|提出|通知)|(?:超过|已过|超出)[^。；]{0,16}(?:检验|异议|质保|合理)期|(?:[\d一二三四五六七八九十两]+)个?(?:多)?(?:月|日|天|年)[^。；]{0,12}(?:才|方|始|后)[^。；]{0,12}(?:提出|异议|书面|发函|通知)|相隔|时隔|六百二十[一二]条/;

/**
 * 答辩状、代理词里同一个破绽（V55 m14 连续两轮、m07）：写了验收合格，也写了对方哪天书面提出，就是不点出相隔多久。
 * 只在对方主张里确有质量、减价一类时查（我方是提质量异议的一方时不适用）。
 */
export function checkLateNotice(docs: readonly AmountDoc[], theirClaims: readonly string[]): CrossIssue[] {
  if (!theirClaims.some((c) => THEIR_QUALITY.test(c))) return [];
  const out: CrossIssue[] = [];
  for (const d of docs) {
    if (d.kind !== "docx" || !PLEADING.test(typedName(d))) continue;
    const ps = d.paragraphs ?? [];
    const all = ps.map((p) => p.text).join("\n");
    if (!/验收[^。；]{0,12}合格/.test(all) || SAID_LATE.test(all)) continue;
    const at = ps.find((p) => THEIR_NOTICE.test(p.text) && /\d{4}年\d{1,2}月\d{1,2}日/.test(p.text));
    if (!at) continue;
    out.push({
      key: `late-notice|${d.filename}`,
      filename: d.filename,
      where: at.where,
      text: at.text.trim().slice(0, 80),
      problem: "写了验收合格，也写了对方书面提出质量问题的日期，却没有点明两者相隔多久。这个间隔说明什么（异议是否迟延、减价要求为何到那时才提），只写日期法官未必会去算。",
      fix: "从材料里取三个日期：验收日、对方首次反映问题的日期（微信、电话也算）、首次书面提出异议或减价要求的日期，把后两个距验收各多久如实写出来。确属迟延的，据此主张对方迟延提出异议（约定了检验期、异议期的按约定；看不到约定的按合理期限，民法典第六百二十一条取原文核验后再引）。对方此前用微信等及时反映过的，不主张异议迟延，改写可以成立的一面：减价、更换要求是在验收后多久、历次维修修复之后才提出的，中间对方照常付款或承诺付款。看不到合同全文不是不写的理由。律师在争点页承认的事实如实并存，不否认。",
      must: true,
          judge: true,
    });
  }
  return out;
}

const SLIP = /^答辩人(?!关于|对|认为|主张|提出|所称|不认可)[^，。；、]{2,30}的主张(?:与事实不符|不能成立|没有依据)/;

/** 答辩状里主语写错（V55 m07）：“答辩人拒不处理的主张与事实不符”读起来成了答辩人的主张。 */
export function checkWhoseClaim(docs: readonly AmountDoc[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  for (const d of docs) {
    if (d.kind !== "docx" || !/答辩(?:状|书)/.test(typedName(d))) continue;
    for (const p of d.paragraphs ?? []) {
      const t = p.text.split(/(?<=[。；])/).find((x) => SLIP.test(x.trim()))?.trim();
      if (!t) continue;
      out.push({
        key: `whose-claim|${d.filename}|${t.slice(0, 20)}`,
        filename: d.filename,
        where: p.where,
        text: t.slice(0, 80),
        problem: `“${t.slice(0, 40)}”读起来成了我方自己的主张。`,
        fix: "补上是谁的主张：“被答辩人关于答辩人……的主张与事实不符”。",
        must: true,
      });
    }
  }
  return out;
}

const ABSENT = /旷工[^。；]{0,20}(?:成立|构成|属于|符合)|(?:连续|累计)[^。；]{0,8}旷工|构成[^。；]{0,10}(?:旷工|严重违纪)/;
const LEAVE_OK = /未休(?:带薪)?年休假[^。；]{0,60}\d+(?:\.\d+)?\s*天[^。；]{0,80}(?:无异议|不持异议|没有异议|予以认可|予以确认)/;
const OWN_DEFECT = /(?:对于|至于|关于)?未经(?:依法|民主程序)[^。；]{0,14}(?:制定|公示|讨论)[^。；]{0,8}的(?:版本|手册|制度|规定|条款)/;
const UNION = /工会/;
const VERSION_RE = /(?:手册|制度|办法|规定|守则)》?\s*[（(]?\s*(20\d{2})\s*(?:年|版|修订)/g;
/** 引制度里的程序或处分规则，却没写是哪一版（“员工手册所载请假程序要求……”）。 */
/** 说了该谁举证：写在总结段、写成“仍应就……举证”的都算（回放 52 套真实成果时误报过两处）。 */
const BURDEN = /举证(?:证明)?(?:的)?责任|负有举证|应(?:当)?承担举证|应(?:当)?(?:就|对)?[^。；\n]{0,60}举证/;
/** 这一句说的是法律、司法解释里的“规章制度”，或者上文刚写过版本、这里写“该版手册”：不是引制度没写版本。 */
const RULE_FROM_LAW = /《[^》]*(?:法|解释|条例)(?:[（(][^）)]*[）)])?》|该版|上述\s*20\d{2}/;
const RULE_NO_VERSION = /(?:员工手册|规章制度|考勤制度|请假制度)(?!》?\s*[（(]?\s*20\d{2})[^。；]{0,20}(?:要求|规定|载明|约定|所载|明确)/;
const UNION_RULE = /第四十七条|起诉前[^。；]{0,10}补正/;

/**
 * 用人单位一方的劳动仲裁答辩书（V55 m25，两轮重复）：方法里都写了、复核也没拦住的三处。
 * - 坚持旷工，又对年休假余下的天数写“无异议”：余下天数是把那几天算作年假才得出的，等于替对方说“那几天是休假”；
 * - 一面说制度已公示，一面写“对于未经依法制定并公示的版本”：自己认了瑕疵；
 * - 对方以没有通知工会主张赔偿金，正文只说“另行提交说明”，没有援引起诉前可以补正的规则。
 */
const leaveClaim = (t: string): boolean => /未休(?:带薪)?年休假/.test(t);

/** 解除通知里援引的依据（书名号里的制度、合同；不含法律法规）：只看“违反……第几条”“根据……第几条”的句子，去掉版本。 */
export function noticeBases(text: string): string[] {
  const out = new Set<string>();
  for (const s of text.split(/(?<=[。；\n])/)) {
    if (!/违反|依据|根据|按照/.test(s)) continue;
    for (const m of s.matchAll(/《([^》]{2,40})》(?=[^《。；]{0,4}第)/g)) {
      const n = m[1]!.replace(/[（(].*$/, "").trim();
      if (!/法$|条例$|解释|(?:实施)?办法$/.test(n) && !/中华人民共和国/.test(n)) out.add(n);
    }
  }
  return [...out];
}

export function checkLaborAnswer(docs: readonly AmountDoc[], theirClaims: readonly string[], notices: readonly string[] = []): CrossIssue[] {
  const out: CrossIssue[] = [];
  for (const d of docs) {
    if (d.kind !== "docx" || !/答辩(?:状|书|意见)/.test(typedName(d))) continue;
    const ps = d.paragraphs ?? [];
    const all = ps.map((p) => p.text).join("\n");
    if (!/旷工|解除劳动合同/.test(all)) continue;
    const hit = (re: RegExp, not?: RegExp): { where: string; text: string } | null => {
      for (const p of ps) {
        const t = p.text.split(/(?<=[。；])/).find((x) => re.test(x) && !not?.test(x));
        if (t) return { where: p.where, text: t.trim() };
      }
      return null;
    };
    const push = (key: string, at: { where: string; text: string }, problem: string, fix: string): void => void out.push({ key: `${key}|${d.filename}`, filename: d.filename, where: at.where, text: at.text.slice(0, 80), problem, fix, must: true, judge: true });
    // 同一段讲年休假、这一句只写“对2025年6天及2026年的1天不持异议”的也算
    const leavePara = ps.filter((p) => /年休假/.test(p.text)).flatMap((p) => p.text.split(/(?<=[。；])/).map((t) => ({ where: p.where, text: t.trim() }))).find((x) => /\d+(?:\.\d+)?\s*天[^。；]{0,16}(?:无异议|不持异议|没有异议)/.test(x.text));
    const leave = ABSENT.test(all) ? (hit(LEAVE_OK) ?? leavePara ?? null) : null;
    if (leave)
      push(
        "labor-leave",
        leave,
        "正文坚持某几天是旷工，又对未休年休假的天数写“无异议”。对方少算的天数，往往是把那几天当作已休的年假得来的；认了天数，等于替对方说那几天是休假。",
        "先核：应休天数减去已休天数，与对方主张的天数差几天，差的是不是就是争议的那几天。是的，天数不写“无异议”，改成“按申请人主张的天数计算，答辩人对该项金额不另提异议；该计算不代表答辩人认可某年某月某日至某日为年休假”，并在最终答复第一段告诉律师这处冲突。核后确实无关的，说明理由，不改。",
      );
    // 制度有两版以上：正文引了规则却没写哪一版（m25：只见于 2023 版的双重审批规则，挂成 2021 版的证据，律师确认的事实里也没写版本）
    const versions = [...new Set([...all.matchAll(VERSION_RE)].map((m) => m[1]!))].sort();
    if (versions.length >= 2) {
      const bare = hit(RULE_NO_VERSION, RULE_FROM_LAW);
      if (bare)
        push(
          "labor-rule-version",
          bare,
          `材料里的制度有 ${versions.join("、")} 几个版本，这一句引了制度里的规则，却没写出自哪一版。把只见于新版的规则挂在旧版证据下，对方一对照就能指出来。`,
          "回到各版原文找这条规则（写到条款号）：答辩人依据的那一版里有的，写明版本与条款；只有另一版才有的，正文不说它出自答辩人依据的版本，改用不依赖它的写法（例如人事部门已明确答复不同意、要求正常出勤），并把这一点列进核对清单、写进最终答复。证据编号与证据目录的证明内容一起改。",
        );
      const notice = hit(/(?:解除)?通知[^。；]{0,12}(?:援引|依据|引用)[^。；]{0,30}20\d{2}/);
      if (notice && !/废止|取代|替代/.test(all))
        push(
          "labor-repeal",
          notice,
          "解除通知援引的是一版，答辩依据的是另一版，正文没有回应“旧版是不是已经被新版废止”。材料里新版写了“原版同时废止”的，对方必然会提。",
          "先查新版有没有废止旧版的条款。有的，正文正面写一句：对方既主张新版未经法定程序、不能约束双方，其中废止旧版的条款同样不能约束双方；即使新版有效，同一事实也符合它的规定——写明两版各自的条款，不写“我方新版有瑕疵”。核对清单写“正文已回应废止”的，要真有这一句。没有废止条款的，说明理由，不改。",
        );
    }
    // 解除通知当时就写明的依据，答辩书说到“通知援引了……”时只写了一部分（V55 m25：漏写通知同时援引了劳动合同，等于说合同依据是后来换上的）
    const cited = [...new Set(notices.flatMap(noticeBases))];
    const told = hit(/(?:解除)?通知(?:书)?[^。；]{0,12}(?:援引|依据|引用|载明的依据)[^。；]{0,40}(?:《|20\d{2}|合同)/);
    if (told && cited.length >= 2) {
      const around = ps.filter((p) => /通知/.test(p.text) && /援引|依据|引用/.test(p.text)).flatMap((p) => p.text.split(/(?<=[。；])/)).filter((t) => /通知[^。；]{0,30}(?:援引|依据|引用)/.test(t)).join("");
      const lost = cited.filter((c) => !around.includes(c));
      if (lost.length > 0 && lost.length < cited.length)
        push(
          "labor-notice-basis",
          told,
          `解除通知写明的依据有 ${cited.join("、")}，这里只说到一部分，漏了 ${lost.join("、")}。仲裁审的是解除当时的理由，漏写的那一项会被当成事后才换上的依据。`,
          "照通知原文把援引的依据写全；答辩所依的某一项本来就写在通知里的，点明“通知当时已经援引”。核对清单里说“更换了依据”的，按同一事实改准。",
        );
    }
    // 主张“没有批准、构成旷工”，却没写请假要经谁批的依据
    const unapproved = hit(/(?:未获|未经|没有获得|没有批准|未批准|不同意)[^。；]{0,30}(?:批准|审批|休假|申请|出勤)/);
    if (unapproved && ABSENT.test(all) && !ps.some((p) => p.text.split(/(?<=[。；])/).some((t) => /(?:请假|休假)/.test(t) && /审批|批准|同意|流程|程序/.test(t) && /第\s*[\d.一二三四五六七八九十百]+\s*条/.test(t) && /手册|制度|办法|规定|合同/.test(t) && !/职工带薪年休假|劳动合同法|劳动法》/.test(t))))
      push(
        "labor-leave-rule",
        unapproved,
        "正文说休假没有获得批准、所以是旷工，但没有写请假须经谁批准的依据。对方一问“哪条规定要人事部门批”，这条主线就没有支撑。",
        "到各版制度、劳动合同、审批流程设置里找请假审批的规定。答辩所依那一版里有的，写明条款；只在另一版里有的，写成“申请人已知悉的请假流程”，并说明它不是处分依据；都没有的，改以人事部门在休假前已明确答复不同意、要求正常出勤来论证。找不到依据这件事写进核对清单的风险，不写进答辩书。",
      );
    const list = docs.find((x) => CHECKLIST.test(typedName(x)));
    if (list && ABSENT.test(all)) {
      const lt = [...(list.paragraphs ?? []).map((p) => p.text), ...(list.rows ?? []).map((r) => r.cells.map((c) => String(c ?? "")).join("；"))].join("\n");
      const gaps: string[] = [];
      if (/(?:负责人|主管|经理|上级)[^。；]{0,30}(?:同意|批准)/.test(all) && !/旷工[^。；\n]{0,40}(?:不成立|不被认定|不予认定|难以认定|可能不|风险|不能成立)|(?:不成立|不被认定|不予认定)[^。；\n]{0,20}旷工/.test(lt)) gaps.push("部门负责人已同意休假，旷工可能不被认定：届时要付的赔偿金、要退的扣款各是多少（各口径算出的数都列上）");
      if (/(?:病假|请假)[^。；]{0,60}(?:驳回|未获批准|不予批准|未予批准)|(?:驳回|未批准|不予批准)[^。；]{0,12}(?:病假|请假)/.test(all) && !/旷工[^。；\n]{0,40}(?:不成立|不被认定|不予认定|难以认定|可能不|不能成立)|(?:不成立|不被认定|不予认定)[^。；\n]{0,20}旷工/.test(lt)) gaps.push("请过假、交了证明，是公司驳回的：旷工可能不被认定。届时要付的赔偿金、要补发的工资各是多少；劳动者当时说过的身体情况、公司有没有要求补交证明，照材料写出来");
      if (leaveClaim(all) && !/旷工[^。\n]{0,80}(?:余|剩|未休)[^。\n]{0,20}\d+(?:\.\d+)?\s*天/.test(lt) && !/(?:余|剩|未休)[^。\n]{0,20}\d+(?:\.\d+)?\s*天[^。\n]{0,80}旷工/.test(lt)) gaps.push("坚持旷工的，当年未休年休假实际余几天，与对方主张的天数差在哪里");
      if (gaps.length > 0)
        out.push({
          key: `labor-weak|${list.filename}`,
          filename: list.filename,
          where: "风险",
          text: gaps.map((g) => g.slice(0, 24)).join("；"),
          problem: `核对清单没有把我方最要紧的弱点告诉决策的人：${gaps.map((g, i) => `（${i + 1}）${g}`).join("；")}。`,
          fix: "在核对清单的风险部分各写一条：材料里怎么写的、最坏的结果与金额、现在能做什么；同样的话在最终答复前三段说一句。不写进答辩书。",
          must: true,
          judge: true,
        });
    }
    const own = hit(OWN_DEFECT);
    if (own)
      push(
        "labor-own-defect",
        own,
        "这句话等于自己承认有一版制度没有依法制定或公示，而解除通知援引的可能正是那一版。",
        "正文删去“未经依法制定并公示的版本”这类说法，只写：解除所依据的事实与通知载明的一致；答辩人以某版某条为依据，该版经过的程序与员工的签收、再次确认；对方关于另一版的主张不影响同一事实依该版认定。另一版的瑕疵只写进核对清单。",
      );
    const union = theirClaims.some((c) => UNION.test(c)) || /申请人[^。]{0,40}(?:未|没有)[^。]{0,8}(?:通知|征求)[^。]{0,6}工会/.test(all) ? hit(UNION) : null;
    if (union && !UNION_RULE.test(all))
      push(
        "labor-union",
        union,
        "对方以解除前没有通知工会主张赔偿金，这是独立的一条理由；正文没有用法律规则回应。",
        "援引劳动争议解释（一）第四十七条关于用人单位在起诉前补正有关程序的规定（取原文核验后照写），主张该事项不当然导致支付赔偿金；不写我方有没有通知、有没有补正，这些写进核对清单。建立了工会组织与否材料没有载明的，在清单里提示核实。",
      );
  }
  return out;
}

/** 答辩状、代理词驳对方的检测报告，却没用报告自己写的限定（V55 m07：“仅对委托方提供的样品及现场条件负责”全套文件都没提）。 */
export function checkSelfLimit(docs: readonly AmountDoc[], theirEvidence: readonly string[]): CrossIssue[] {
  const limit = theirEvidence.join("\n").split(/(?<=[。；\n])/).find((t) => SELF_LIMIT.test(t));
  if (!limit) return [];
  return docs.flatMap((d) => {
    if (d.kind !== "docx" || !PLEADING.test(typedName(d))) return [];
    const ps = d.paragraphs ?? [];
    const at = ps.find((p) => /检测|鉴定/.test(p.text) && /不能(?:成立|证明|作为|单独)|不予?认可|不足以/.test(p.text));
    if (!at || ps.some((p) => SELF_LIMIT.test(p.text))) return [];
    return [{
      key: `self-limit|${d.filename}`,
      filename: d.filename,
      where: at.where,
      text: at.text.trim().slice(0, 80),
      problem: `正文在驳对方的检测报告，却没有用上报告自己写的限定：“${SELF_LIMIT.exec(limit)![0].slice(0, 50)}”。`,
      fix: "确认是对方提交的报告后，在驳检测结论的那一段引出原句：结论只及于送检的样品和当时的现场条件，不能推及整台设备的交付质量或其他时段；采用的标准不是双方约定标准的，一并点明。",
      must: true,
      judge: true,
    }];
  });
}

const CLAIMED = /(?:答辩人|被告|原告|申请人|被申请人|我方|上诉人|被上诉人)[^，。；]{0,6}(?<!未|没有|不)(?:已|现|一并|另行|当庭)?提交(?:了|的)?([^，。；]{4,60}?)(?=证明|予以证明|为证|，|。|；|$)/;
/** 同一份材料的常见叫法：正文写“付款凭证”、目录写“银行电子回单”，是同一份。 */
const SAME_PAPER: readonly RegExp[] = [/付款凭证|转账记录|转账凭证|打款|回单|银行流水|银行明细|支付凭证|收款凭证/, /送货单|签收单|交货单|收货单|交付凭证|物流单/, /微信记录|聊天记录|微信聊天/, /考勤表|考勤记录|打卡记录/, /工资表|工资条|工资明细|工资单|薪资/, /催告函|催款函|律师函|通知函/, /发票|税票/, /营业执照|工商登记|主体信息/];
const CATALOG = /证据(?:目录|清单)/;

/**
 * 正文说我方“提交了某某”，同一次出的证据目录里却没有（V55 m25：公司手里没有考核材料，正文写“答辩人提交……考核结果”）。
 * 只看并列列举的短名称，逐项拿开头两个字到目录全文里找；目录没有一起出的不查。
 */
export function checkClaimedEvidence(docs: readonly AmountDoc[]): CrossIssue[] {
  const cats = docs.filter((d) => d.kind === "xlsx" && CATALOG.test(typedName(d)));
  if (cats.length === 0) return [];
  const listed = cats.map((d) => JSON.stringify(d.rows ?? [])).join("\n");
  return docs.flatMap((d) => {
    const ours = /仲裁答辩|答辩/.test(typedName(d)) ? /^(?:答辩人|被告|被申请人|我方|被上诉人)/ : /起诉|仲裁申请/.test(typedName(d)) ? /^(?:原告|申请人|我方|上诉人)/ : null;
    if (d.kind !== "docx" || !ours) return [];
    for (const p of d.paragraphs ?? []) {
      const m = CLAIMED.exec(p.text);
      // “将依法另行提交说明”说的是以后，不是已经提交了
      if (!m || !ours.test(m[0]) || /(?:将|拟|可|待)[^，。；]{0,6}提交/.test(m[0])) continue;
      const items = m[1]!.split(/以及|[、和及与]/).map((x) => x.replace(/^(?:了|相关|有关|上述|该)/, "").trim());
      if (items.length < 2) continue;
      const missing = items.filter((x) => /^[\u4e00-\u9fa5]{2,12}$/.test(x) && !SAME_PAPER.some((g) => g.test(x) && g.test(listed)) && !listed.includes(x.slice(0, 2)));
      if (missing.length === 0) continue;
      return [{
        key: `claimed-evidence|${d.filename}`,
        filename: d.filename,
        where: p.where,
        text: m[0].slice(0, 80),
        problem: `正文写我方提交了“${missing.join("”“")}”，同一次出的证据目录里没有同名的。先看是不是换了个叫法；真的没有，对方和裁判者按目录要的时候就拿不出来。`,
        fix: "目录里是同一份、只是叫法不同的，正文改用目录里的名称；材料里有、目录漏列的，在目录里单列一项并注明编号；没有的，正文删去这一项，改从已有的材料说起（例如工资明细记载的数），并在核对清单里写明还缺什么、向谁要。",
        must: true,
        judge: true,
      }];
    }
    return [];
  });
}

const NAME_PAIRS: readonly (readonly [string, RegExp])[] = [
  ["被答辩人", /(?<![一二原]审|反诉|本诉)(?:原告|(?<!被)申请人)(?!(?:的)?证据\d)/],
  ["答辩人", /(?<![一二原]审|反诉|本诉)(?:被告|被申请人)/],
];

/** 一句话去掉引号里的原话、书名号里的名称与括号里的身份说明，剩下的才是我们自己的叙述。 */
const ownWords = (t: string): string => t.replace(/“[^”]*”|《[^》]*》|[（(][^）)]*[）)]/g, "");

/**
 * 同一份答辩状里对一方有两种叫法（V55 m07）：初稿通篇“被答辩人”，修改轮补进去的几段写成“原告”。读的人会以为是两个人。
 * 首部的身份说明（括号里的“一审原告”）、引号里的原话、法条名称不算；少的那一种要出现在两段以上才报。
 */
export function checkMixedNames(docs: readonly AmountDoc[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  for (const d of docs) {
    if (d.kind !== "docx" || !/答辩(?:状|书)/.test(typedName(d))) continue;
    const full = (d.paragraphs ?? []).map((p) => p.text).join("\n");
    // 共同被告、多名原告，或同一案里还有反诉：两种叫法指的可能是两个人，统一会把别人的行为写成我方的
    if (/反诉/.test(typedName(d) + full) || /(?:原告|被告|(?:被)?申请人|第三人)\s*(?:[一二三四五六七八九]|\d|甲|乙|丙)|共同(?:原告|被告)|其他被告|另一被告/.test(full)) continue;
    // 小标题也算一段（V55 m25：正文通篇“被答辩人”，各级小标题写的是“申请人”）：位置写的就是小标题本身
    const heads = [...new Set((d.paragraphs ?? []).map((p) => p.where.replace(/\s*第 \d+ 段$/, "")))].filter((h) => h.length >= 12 && !/证据目录/.test(h)).map((h) => ({ where: `小标题“${h.slice(0, 24)}…”`, text: ownWords(h) }));
    const ps = [...(d.paragraphs ?? []).map((p) => ({ where: p.where, text: ownWords(p.text) })).filter((p) => p.text.length >= 20), ...heads];
    for (const [name, other] of NAME_PAIRS) {
      const own = new RegExp(name === "答辩人" ? "(?<!被)答辩人" : name);
      const a = ps.filter((p) => own.test(p.text));
      const b = ps.filter((p) => other.test(p.text));
      if (a.length < 4 || b.length < 2 || b.length >= a.length) continue;
      const word = other.exec(b[0]!.text)![0];
      out.push({
        key: `mixed-names|${d.filename}|${name}`,
        filename: d.filename,
        where: b.map((p) => p.where).slice(0, 6).join("、"),
        text: b[0]!.text.trim().slice(0, 80),
        problem: `同一方在这份文书里有两种叫法：多数段落写“${name}”，这几段写“${word}”。`,
        fix: `先看这几段说的是不是“${name}”本人：是的，统一写“${name}”；说的是另一方、另一名当事人的，不改。首部的身份说明、引用对方文书的原话不用改。`,
        must: true,
        judge: true,
        // 初稿一致、修改轮补进去的段落又用了另一种叫法（第 23 轮）：也交回补改
        regress: true,
      });
    }
  }
  return out;
}

const TIME_FACT = /\d{4}年\d{1,2}月\d{1,2}日|\d{1,4}\s*(?:天|日)(?![期常])/g;

/**
 * 同一串时间在两段里各讲一遍（V55 m07：验收、首次反映、书面函件三个日期与“17天、254天”在质量部分与请求部分整段重复）。
 * 两段共有四个以上相同的日期、天数，且占较少一段的七成以上才报。事实陈述用过的日期在说理里提一两个是正常写法，不算。
 */
export function checkTwiceTold(docs: readonly AmountDoc[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  for (const d of docs) {
    if (d.kind !== "docx" || !PLEADING.test(typedName(d))) continue;
    const ps = (d.paragraphs ?? []).filter((p) => p.text.length >= 80).map((p) => ({ ...p, facts: new Set((p.text.match(TIME_FACT) ?? []).map((x) => x.replace(/\s+/g, ""))) }));
    let best: { a: (typeof ps)[number]; b: (typeof ps)[number]; same: string[] } | null = null;
    for (let i = 0; i < ps.length; i++)
      for (let k = i + 1; k < ps.length; k++) {
        const same = [...ps[i]!.facts].filter((x) => ps[k]!.facts.has(x));
        if (same.length >= 4 && same.length >= 0.7 * Math.min(ps[i]!.facts.size, ps[k]!.facts.size) && same.length > (best?.same.length ?? 0)) best = { a: ps[i]!, b: ps[k]!, same };
      }
    if (!best) continue;
    out.push({
      key: `twice-told|${d.filename}`,
      filename: d.filename,
      where: `${best.a.where}、${best.b.where}`,
      text: best.b.text.trim().slice(0, 80),
      problem: `这两段把同一串时间各讲了一遍（${best.same.slice(0, 5).join("、")}）。`,
      fix: "整理到最用得上的那一段讲一次，另一段只写结论，并指明“理由见前述第×部分”；两段里各自独有的内容都留下。一段列事实、另一段逐笔说理，确实要用到每个日期的，可以不改。",
      must: true,
      judge: true,
    });
  }
  return out;
}

/**
 * 哪几份证据材料是对方的：文件名写明是我方的不算；写了当事人身份的，按文书里我方的身份判断。分不清归属时只留没有写明身份的。
 * 认错了后果很重——把我方自己的聊天当成对方摘录，会引导助手在质证意见里主动回应、写出对我方不利的话。
 */
export function theirsOnly<T extends { filename: string }>(files: readonly T[], docs: readonly AmountDoc[]): T[] {
  const text = docs.filter((d) => d.kind === "docx").map((d) => `${d.filename}\n${(d.paragraphs ?? []).slice(0, 12).map((p) => p.text).join("\n")}`).join("\n");
  const role = /质证人[（(](?:一审|本诉)?(原告|被告|申请人|被申请人|上诉人|被上诉人)/.exec(text)?.[1] ?? (/仲裁答辩/.test(text) ? "被申请人" : /答辩(?:状|书)/.test(text) && !/反诉/.test(text) ? "被告" : null);
  const mine = role === null ? null : new RegExp(role.startsWith("被") ? role : `(?<!被)${role}`);
  return files.filter((f) => !/我方|本方|己方|委托人|客户|答辩人/.test(typedName(f).replace(/被答辩人/g, "")) && !(mine !== null && mine.test(typedName(f))));
}

/**
 * 我方拟作反证的记录里低于约定的数没有提醒律师（V55 真实复验 m13：服务记录写着“产能下降至约14箱/分钟”，有对方签字，正文、核对表、答复都没提）。
 * 约定的下限从事项材料里“不低于 18箱/分钟”一类写法取；只比单位完全相同的数，对方材料里已有的数不在这里报（正文要正面回应）。
 */
export function checkOwnBelow(docs: readonly AmountDoc[], materials: readonly { filename: string; content: string }[]): CrossIssue[] {
  const d = docs.find((x) => x.kind === "docx" && /质证意见/.test(typedName(x)));
  const inner = docs.filter((x) => x !== d && /质证|核对|清单|待办/.test(typedName(x)));
  if (!d || inner.length === 0) return [];
  const UNIT = "(箱|件|个|次|吨|米|毫米|mm|公斤|kg)\\s*[/／每]\\s*(分钟|分|小时|时|天|日|班)";
  const floor = new Map<string, number>();
  for (const m of materials)
    for (const x of m.content.matchAll(new RegExp(`(?:不低于|不少于|不小于|≥)\\s*(\\d+(?:\\.\\d+)?)\\s*${UNIT}`, "g"))) {
      const u = `${x[2]}/${x[3]}`;
      floor.set(u, Math.min(floor.get(u) ?? Infinity, Number(x[1])));
    }
  if (floor.size === 0) return [];
  const OURS = /服务|售后|维修|检修|聊天|微信|短信|运行|验收/;
  const isTheirs = (f: string): boolean => /证据|起诉|答辩|异议|对方|原告|被告/.test(f);
  const theirs = materials.filter((m) => isTheirs(typedName(m))).map((m) => m.content).join("\n");
  const said = inner.flatMap((x) => [...(x.paragraphs ?? []).map((p) => p.text), ...(x.rows ?? []).map((r) => r.cells.join("；"))]).join("\n");
  const has = (t: string, n: string): boolean => new RegExp(`(?<![\\d.])${n.replace(".", "\\.")}\\s*${UNIT}`).test(t);
  const saidInverted = (n: string, thing: string, per: string): boolean => new RegExp(`每\\s*${per}[^。；\\n]{0,6}(?<![\\d.])${n.replace(".", "\\.")}\\s*${thing}`).test(said);
  const miss: string[] = [];
  for (const m of materials) {
    if (!OURS.test(typedName(m)) || isTheirs(typedName(m))) continue;
    for (const line of m.content.split(/\n+/))
      for (const x of line.matchAll(new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*${UNIT}`, "g"))) {
        const u = `${x[2]}/${x[3]}`;
        const f = floor.get(u);
        if (f === undefined || Number(x[1]) >= f || /(?:不低于|不少于|不小于|≥|约定)\s*$/.test(line.slice(0, x.index)) || has(theirs, x[1]!) || has(said, x[1]!) || saidInverted(x[1]!, x[2]!, x[3]!)) continue;
        // 试机升速、剔除的次品数：不是这台设备的产能
        if (/逐级|升速|调速|爬坡|空载|剔除|次品|废品|不合格\s*\d/.test(line.slice(Math.max(0, x.index! - 24), x.index! + x[0].length + 16))) continue;
        const at = isoDate(line)[0];
        miss.push(`《${m.filename.slice(0, 30)}》${at ? ` ${at}` : ""}“${line.slice(Math.max(0, x.index! - 8), x.index! + x[0].length)}”（约定不低于 ${f}${u}）`);
      }
  }
  if (miss.length === 0) return [];
  const list = [...new Set(miss)].slice(0, 5);
  return [
    {
      key: `xexam-ownbelow|${inner[0]!.filename}`,
      filename: inner[0]!.filename,
      where: "提交前核对",
      text: list[0]!,
      problem: `我方自己的记录里有低于约定的数，没有提醒律师：${list.join("；")}。提交这份记录，对方当庭就会看到。`,
      fix: "在“提交前核对”逐条写明日期、原话、有没有对方签字，以及对方会怎样用；由律师决定这份记录交不交、怎么解释。正文不写这个数，也不把这份记录称作“完整记录”。",
      must: true,
      judge: true,
    },
  ];
}

/**
 * 诉请本金没写怎么来的（真实复验 m14：代理词只写“尾款30%即228,000元”，全文没有总价与已付款，对应的两份证据也没用上）。
 * 材料里有“总价 X、已付 Y”且 X−Y 正好是文书主张的数，而正文缺 X 或 Y 的才报。
 */
export function checkPrincipal(docs: readonly AmountDoc[], materials: readonly string[]): CrossIssue[] {
  const d = docs.find((x) => x.kind === "docx" && /代理词|起诉状|仲裁申请书/.test(typedName(x)));
  if (!d) return [];
  const all = materials.join("\n");
  const nums = (re: RegExp): number[] => [...new Set([...all.matchAll(re)].map((m) => Number(m[1]!.replace(/,/g, ""))))].filter((n) => n >= 1000);
  const totals = nums(/(?:合同)?(?:总价款?|总金额|价款(?:合计|总计))[^。；\n\d]{0,10}(\d[\d,]*(?:\.\d+)?)\s*元/g);
  const paids = nums(/(?:已(?:支)?付(?:款)?|收(?:到)?款|合计)[^。；\n\d]{0,10}(\d[\d,]*(?:\.\d+)?)\s*元/g);
  const body = (d.paragraphs ?? []).map((x) => x.text).join("\n").replace(/,/g, "");
  // 正文里出现过的金额（“76万元”算 760000）：先取出来再比，大对账单上不逐对开正则
  const said = new Set([...body.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*(万)?\s*元/g)].map((m) => Math.round(Number(m[1]) * (m[2] ? 10_000 : 1) * 100) / 100));
  const has = (n: number): boolean => said.has(n);
  const paidSet = new Set(paids);
  for (const t of totals)
    for (const rest of said) {
      const y = Math.round((t - rest) * 100) / 100;
      if (!paidSet.has(y) || y >= t || rest < 1000 || (has(t) && has(y))) continue;
      return [
        {
          key: `principal|${d.filename}`,
          filename: d.filename,
          where: "本金",
          text: `${rest}元`,
          problem: `正文主张 ${rest} 元，没有写它是怎么来的：材料里总价 ${t} 元、已付 ${y} 元，正文缺了${[has(t) ? "" : "总价", has(y) ? "" : "已付款"].filter(Boolean).join("和")}。`,
          fix: `写一句“总价 ${t} 元－已付 ${y} 元＝${rest} 元”，各自挂上证据编号（合同、收款凭证），对方对这两份证据没有异议的一并写明。`,
          must: true,
          judge: true,
        },
      ];
    }
  return [];
}

/** 争点页定为承认、部分承认的：对方原话加律师写的范围与理由。一项都没定过时返回空表。 */
export function admittedTexts(db: KernelDb, matterId: string): string[] {
  const text = new Map<string, string>();
  const out = new Map<string, string>();
  for (const r of db.all<{ k: string; s: string; p: string }>(`SELECT kind AS k, subject_id AS s, payload AS p FROM work_records WHERE matter_id = ? AND kind IN ('issue.set', 'issue.decide', 'issue.remove') ORDER BY seq, at, record_id`, [matterId])) {
    const b = (JSON.parse(r.p) as { body: { text?: string; choice?: string; scope?: string | null; reason?: string | null } }).body;
    if (r.k === "issue.set") text.set(r.s, b.text ?? "");
    else if (r.k === "issue.remove") out.delete(r.s);
    else out.set(r.s, b.choice === "admit" ? `${text.get(r.s) ?? ""}\n${admitPart(b.reason ?? "")}` : admitPart(`${b.scope ?? ""}\n${b.reason ?? ""}`));
  }
  return [...out.values()].map((x) => x.trim()).filter(Boolean);
}

/** 律师写的范围与理由里，“不就……作认可”“不认可……”“即使……”说的是没认的那一半：留着比，正文真认了这件事反而会放行。 */
export const admitPart = (t: string): string => t.split(/[；。，\n]|但/).filter((x) => !/不就|不对|不认可|不承认|不作|不予|未认可|^\s*(?:即使|即便|也不)/.test(x)).join("\n");

export function runCrossExamIssues(deps: { db: KernelDb; blobs: BlobStore }, runId: string, matterId: string): CrossIssue[] {
  const docs = latestAmountDocs(deps, runId, matterId);
  const theirs = deps.db.all<{ p: string }>(`SELECT payload AS p FROM work_records WHERE matter_id = ? AND kind = 'issue.set'`, [matterId]).flatMap((r) => {
    const b = (JSON.parse(r.p) as { body: { type?: string; text?: string } }).body;
    return b.type === "opponent" && b.text ? [b.text] : [];
  });
  // 对方的证据清单与摘录：只在出了质证意见、答辩状、代理词时才读
  const theirEvidence = docs.some((d) => /质证意见/.test(typedName(d)) || PLEADING.test(typedName(d)))
    ? theirsOnly(deps.db
        .all<{ filename: string; content: string }>(
          `SELECT d.filename, pt.content FROM document_versions d JOIN parse_versions pv ON pv.document_version_id = d.document_version_id JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id
            WHERE d.matter_id = ? AND d.quarantined_at IS NULL AND d.filename LIKE '%证据%'
              AND pv.created_at = (SELECT MAX(x.created_at) FROM parse_versions x WHERE x.document_version_id = d.document_version_id)`,
          [matterId],
        ), docs)
        .map((r) => r.content)
    : [];
  const notices = docs.some((d) => /仲裁答辩/.test(typedName(d)))
    ? deps.db
        .all<{ content: string }>(
          `SELECT pt.content FROM document_versions d JOIN parse_versions pv ON pv.document_version_id = d.document_version_id JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id
            WHERE d.matter_id = ? AND d.quarantined_at IS NULL AND d.filename LIKE '%解除%' AND d.filename LIKE '%通知%'
              AND pv.created_at = (SELECT MAX(x.created_at) FROM parse_versions x WHERE x.document_version_id = d.document_version_id)`,
          [matterId],
        )
        .map((r) => r.content)
    : [];
  const read = docs.some((d) => /质证意见|代理词|起诉状|仲裁申请书|审查意见|答辩|上诉状/.test(typedName(d)))
    ? deps.db.all<{ id: string; filename: string; content: string }>(
        `SELECT d.document_version_id AS id, d.filename, pt.content FROM document_versions d JOIN parse_versions pv ON pv.document_version_id = d.document_version_id JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id
          WHERE d.matter_id = ? AND d.quarantined_at IS NULL AND pv.created_at = (SELECT MAX(x.created_at) FROM parse_versions x WHERE x.document_version_id = d.document_version_id)`,
        [matterId],
      ).map(typedMaterial)
    : [];
  const repealing = deps.db.all<{ filename: string; content: string }>(
    `SELECT d.filename, pt.content FROM document_versions d JOIN parse_versions pv ON pv.document_version_id = d.document_version_id JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id
      WHERE d.matter_id = ? AND d.quarantined_at IS NULL AND pt.content LIKE '%废止%' AND pv.created_at = (SELECT MAX(x.created_at) FROM parse_versions x WHERE x.document_version_id = d.document_version_id)`,
    [matterId],
  );
  const own = docs.some((d) => /质证意见|代理词|起诉状|仲裁申请书|审查意见/.test(typedName(d))) ? read : [];
  // 这次任务勾了哪些材料；一份都没勾 = 全部可读
  const snap = deps.db.get<{ s: string | null }>(`SELECT input_snapshot AS s FROM runs WHERE run_id = ?`, [runId])?.s;
  const ids = snap ? (JSON.parse(snap) as { document_version_ids?: unknown }).document_version_ids : null;
  const picked = Array.isArray(ids) && ids.length > 0 ? new Set(ids.map(String)) : null;
  const excerpts = own.filter((m) => /摘录/.test(typedName(m)) || /摘录/.test(m.content.slice(0, 80))).map((m) => m.filename).filter((f) => !/证据|起诉|答辩|对方|原告|被告/.test(f));
  // 对方写过、交过的全部文字：我方正文里的不利数字、“没修好”在里面有的，是在回应，不是主动递出去
  const theirWords = [...theirs, ...theirEvidence, ...read.filter((m) => /起诉|仲裁申请|应诉/.test(typedName(m))).map((m) => m.content)].join("\n");
  // 律师在争点页自己写明要承认的数、范围：照写，不拦
  const decided = deps.db.all<{ p: string }>(`SELECT payload AS p FROM work_records WHERE matter_id = ? AND kind = 'issue.decide'`, [matterId]).map((r) => {
    const b = (JSON.parse(r.p) as { body: { scope?: string | null; reason?: string | null } }).body;
    return `${b.scope ?? ""}\n${b.reason ?? ""}`;
  });
  // 律师定了承认（或部分承认）的那几项：对方原话、承认的范围、确认过的论点与事实，供核对正文有没有多认
  const admitted = admittedTexts(deps.db, matterId);
  return [...checkOwnRecord(docs, [theirWords, ...decided].join("\n"), read), ...checkInternalCited(docs, read), ...checkJurisdictionSide(docs), ...checkCrossExam(docs, theirEvidence, excerpts), ...checkPrincipal(docs, own.map((m) => m.content)), ...checkOwnBelow(docs, own), ...checkLateNotice(docs, theirs), ...checkSelfLimit(docs, theirEvidence), ...checkLaborAnswer(docs, theirs, notices), ...checkWhoseClaim(docs), ...checkClaimedEvidence(docs), ...checkMixedNames(docs), ...checkTwiceTold(docs), ...checkReviewOpinion(docs, own.map((m) => m.content)), ...checkFilingForm(docs), ...checkOwnWords(docs, repealing), ...checkAfterItself(docs), ...checkAnswerGaps(docs, theirs, notices, read, decided, admitted), ...checkLawyerBans(docs, readBans(deps.db, matterId), theirWords), ...checkInternalExhibits(docs, read), ...checkUnseenClaims(docs, own.map((m) => ({ ...m, selected: !picked || picked.has(m.id) })))];
}

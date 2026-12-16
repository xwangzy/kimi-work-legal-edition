/**
 * 质证意见的确定性核对（V55 真实复验 m13）：三轮成稿都漏了同一件事，写进方法、写进复核清单都没有拦住，所以由程序查。
 *
 * - 迟延异议：质量争议里，对方拿异议函、催告函当证据，而那一组意见只字不提“提得晚”。对方首次书面异议距验收多久，是买方质量主张最常见的破绽；
 * - 保留语：开头已统一保留核对原件的权利，各组证据又逐组再写一遍——削弱每一组的表态；
 * - 对法庭说“文本尚未提供”：没有附给我们看的材料，不等于对方没有提交。没写是谁没提供的，多半是把内部的材料缺口写进了对外正文。
 *
 * - 答辩状、代理词：写了验收合格与对方书面异议的日期，没点明相隔多久（m14 连续两轮）。
 *
 * 只给线索，不替律师下结论：各项都写明“材料支持才写”。纯函数；宁可漏报不误报。
 */
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";
import type { KernelDb } from "../db.ts";
import type { BlobStore } from "../blobs.ts";
import { latestAmountDocs } from "../executor/amount-reconcile.ts";

const GROUP = /^证据\s*(?:[一二三四五六七八九十]{1,3}|\d{1,3})(?=[\s《（(：:、.．]|[^\d一二三四五六七八九十])/;
const QUALITY = /减价|减少价款|质量不符|质量问题|不符合(?:合同)?约定|质量标准/;
const NOTICE = /(?:异议|催告|质量|减价|律师|工作)?(?:函|通知书?|投诉)/;
const LATE = /距[^。；]{0,14}验收|验收[^。；]{0,14}(?:相隔|时隔|间隔)|迟延|延迟提出|逾期提出|怠于|(?:超过|已过|超出).{0,16}(?:检验|异议|质保|合理)|(?:近|约|逾|已|长达|相隔|间隔).{0,4}(?:[\d一二三四五六七八九十两]+)个?(?:月|日|天|年).{0,12}(?:才|方|始|后)|六百二十[一二]条/;
const RESERVE = /保留[^。；]{0,24}权利|(?:应|须|待|以)[^。；]{0,10}(?:核对)?原件[^。；]{0,8}(?:核对|为准|后)|核对原件/;
const NO_TEXT = /(?:合同|协议|技术附件|文本|全文)[^。；，]{0,12}(?:尚未|未曾?|没有)(?:向[^。；，]{1,8})?(?:提供|提交|附|上传|见到?)/;
const THEIRS = /原告|被告|对方|申请人|上诉人|第三人/;

export function checkCrossExam(docs: readonly AmountDoc[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  for (const d of docs) {
    if (d.kind !== "docx" || !/质证意见/.test(d.filename)) continue;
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
          fix: "从材料里取三个日期：验收日、对方首次反映问题的日期（微信、电话也算）、首次书面提出异议或减价要求的日期，把后两个距验收各多久如实写出来。确属迟延的，据此主张对方迟延提出异议（约定了检验期、异议期的按约定；看不到约定的按合理期限，民法典第六百二十一条取原文核验后再引）。对方此前用微信等及时反映过的，不主张异议迟延，改写可以成立的一面：减价、更换要求是在验收后多久、历次维修修复之后才提出的，中间对方照常付款或承诺付款。看不到合同全文不是不写的理由。",
          must: true,
          judge: true,
        });
      }

    const again = groups.filter((g) => RESERVE.test(g.text));
    if (lead.some((t) => RESERVE.test(t)) && again.length >= 3)
      out.push({
        key: `xexam-reserve|${d.filename}`,
        filename: d.filename,
        where: again[0]!.where,
        text: again.map((g) => name(g.head)).join("；").slice(0, 80),
        problem: `开头已经统一保留了核对原件的权利，又在 ${again.length} 组证据里各写了一遍（${again.map((g) => /^证据\s*[\d一二三四五六七八九十]+/.exec(g.head)?.[0] ?? "").join("、")}），每组的表态都被冲淡。`,
        fix: "保留语只留开头那一句。各组直接表态：我方留存了同一文件、能比对的写“真实性无异议”；对方单方形成、有具体疑点的写“真实性不予认可”并写出疑点；只有影响结论的那一组才点明原件缺什么。",
        must: true,
          judge: true,
      });

    for (const p of ps) {
      const s = p.text.split(/(?<=[。；])/).find((x) => {
        const m = NO_TEXT.exec(x);
        return m && !THEIRS.test(x.slice(Math.max(0, m.index - 20), m.index + m[0].length));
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
    if (d.kind !== "docx" || !PLEADING.test(d.filename)) continue;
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

const SLIP = /^(?:答辩人|被告|被申请人)(?!关于|对|认为|主张|提出|所称|不认可)[^，。；、]{2,30}的主张(?:与事实不符|不能成立|没有依据)/;

/** 答辩状里主语写错（V55 m07）：“答辩人拒不处理的主张与事实不符”读起来成了答辩人的主张。 */
export function checkWhoseClaim(docs: readonly AmountDoc[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  for (const d of docs) {
    if (d.kind !== "docx" || !/答辩(?:状|书)/.test(d.filename)) continue;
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
const LEAVE_OK = /未休(?:带薪)?年休假[^。；]{0,60}\d+(?:\.\d+)?\s*天[^。；]{0,80}(?:无异议|予以认可|予以确认)/;
const OWN_DEFECT = /(?:对于|至于|关于)?未经(?:依法|民主程序)[^。；]{0,14}(?:制定|公示|讨论)[^。；]{0,8}的(?:版本|手册|制度|规定|条款)/;
const UNION = /工会/;
const UNION_RULE = /第四十七条|起诉前[^。；]{0,10}补正/;

/**
 * 用人单位一方的劳动仲裁答辩书（V55 m25，两轮重复）：方法里都写了、复核也没拦住的三处。
 * - 坚持旷工，又对年休假余下的天数写“无异议”：余下天数是把那几天算作年假才得出的，等于替对方说“那几天是休假”；
 * - 一面说制度已公示，一面写“对于未经依法制定并公示的版本”：自己认了瑕疵；
 * - 对方以没有通知工会主张赔偿金，正文只说“另行提交说明”，没有援引起诉前可以补正的规则。
 */
export function checkLaborAnswer(docs: readonly AmountDoc[], theirClaims: readonly string[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  for (const d of docs) {
    if (d.kind !== "docx" || !/答辩(?:状|书|意见)/.test(d.filename)) continue;
    const ps = d.paragraphs ?? [];
    const all = ps.map((p) => p.text).join("\n");
    if (!/旷工|解除劳动合同/.test(all)) continue;
    const hit = (re: RegExp): { where: string; text: string } | null => {
      for (const p of ps) {
        const t = p.text.split(/(?<=[。；])/).find((x) => re.test(x));
        if (t) return { where: p.where, text: t.trim() };
      }
      return null;
    };
    const push = (key: string, at: { where: string; text: string }, problem: string, fix: string): void => void out.push({ key: `${key}|${d.filename}`, filename: d.filename, where: at.where, text: at.text.slice(0, 80), problem, fix, must: true, judge: true });
    const leave = ABSENT.test(all) ? hit(LEAVE_OK) : null;
    if (leave)
      push(
        "labor-leave",
        leave,
        "正文坚持某几天是旷工，又对未休年休假的天数写“无异议”。对方少算的天数，往往是把那几天当作已休的年假得来的；认了天数，等于替对方说那几天是休假。",
        "先核：应休天数减去已休天数，与对方主张的天数差几天，差的是不是就是争议的那几天。是的，天数不写“无异议”，改成“按申请人主张的天数计算，答辩人对该项金额不另提异议；该计算不代表答辩人认可某年某月某日至某日为年休假”，并在最终答复第一段告诉律师这处冲突。核后确实无关的，说明理由，不改。",
      );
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

export function runCrossExamIssues(deps: { db: KernelDb; blobs: BlobStore }, runId: string, matterId: string): CrossIssue[] {
  const docs = latestAmountDocs(deps, runId, matterId);
  const theirs = deps.db.all<{ p: string }>(`SELECT payload AS p FROM work_records WHERE matter_id = ? AND kind = 'issue.set'`, [matterId]).flatMap((r) => {
    const b = (JSON.parse(r.p) as { body: { type?: string; text?: string } }).body;
    return b.type === "opponent" && b.text ? [b.text] : [];
  });
  return [...checkCrossExam(docs), ...checkLateNotice(docs, theirs), ...checkLaborAnswer(docs, theirs), ...checkWhoseClaim(docs)];
}

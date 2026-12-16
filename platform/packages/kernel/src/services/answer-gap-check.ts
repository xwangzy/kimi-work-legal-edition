/**
 * 答辩类文书收尾前容易漏、容易写反的几处（V55 第 26 轮真实复验 m07、m25，独立评分各查出几处，复核两遍都没拦住）。
 *
 * - 主语写反：“申请人认可部门负责人在系统中点击同意”——那是申请人自己的主张，认可的是我方；
 * - 引错条：用民诉法解释第一百零八条（证明标准）说“谁承担举证证明责任”，该引第九十条、第九十一条；
 * - 落款粘连：补进去的一项证据与“此致”并成一段，掉在证据目录表外；
 * - 答辩期口径：仲裁答辩的十日按“自然日”算；
 * - 解除通知：全文没写通知何时发、援引了什么，改用另一版制度作依据又没提醒律师；
 * - 证据编号：交了证据目录，正文一处编号都没有；
 * - 自证其短：证据目录里列了只有管理层审议、没有民主程序的材料。
 *
 * 纯函数。能由文字直接判定的列为必改，要看上下文的交复核人判断。
 */
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";
import { typedName } from "./doc-type.ts";

const ANSWER = /答辩(?:状|书|意见)/;
const OUTBOUND = /答辩(?:状|书|意见)|代理(?:词|意见)|起诉状|上诉状|仲裁申请书/;
const INTERNAL = /清单|对照表|复核意见|备忘|草稿-|目录|汇总/;
const sentences = (t: string): string[] => t.split(/(?<=[。；\n])/).map((x) => x.trim()).filter(Boolean);
const grams = (t: string): Set<string> => {
  const out = new Set<string>();
  for (const run of t.match(/[一-龥]{2,}/g) ?? []) for (let i = 0; i + 2 <= run.length; i++) out.add(run.slice(i, i + 2));
  return out;
};
const cellsOf = (d: AmountDoc): { where: string; text: string }[] => [...(d.paragraphs ?? []), ...(d.rows ?? []).map((r) => ({ where: r.where, text: r.cells.map((c) => String(c ?? "")).join("；") }))];

/** 句首是对方、后面跟“认可、确认、承认”。“被申请人认可”“申请人认可已收到”（对方的自认）另行排除。 */
const THEY_ADMIT = /^(?:申请人|被答辩人|原告|被上诉人)(?:对此)?(?:认可|确认|承认|不持异议|予以认可)(?!的)([^，。；]{6,80})/;
const CITES_108 = /(?:民事诉讼法〉?》?的解释|民诉法解释|民事诉讼法解释)》?[^。；]{0,10}第一百零八条/;
const BURDEN = /(?:承担|负有|负)[^。；]{0,12}举证(?:证明)?(?:的)?责任|由[^。；]{0,12}举证证明/;
const STANDARD = /高度可能|真伪不明|证明标准|确信/;
/** 说的是对方的证据（质证、三性意见），不是漏在表外的我方证据。 */
const ON_THEIRS = /(?:对方|原告|被告|申请人|被答辩人|被上诉人|上诉人)[^。；]{0,6}证据|质证|真实性|合法性|关联性|证明目的[^。；]{0,8}(?:不|异议)|不能证明|三性/;
const CLOSING_GLUED = /[。；]\s*此致\s*$/;
const CAL_DAYS = /(?:十|10)\s*(?:个)?(?:日|天)?[^。；，]{0,6}(?:自然日|日历日|日历天)|(?:自然日|日历日)[^。；，]{0,6}(?:十|10)\s*(?:日|天)/;
const VERSION = /(20\d{2})\s*(?:年)?\s*版?[》）)]?[^。；]{0,3}(?:员工手册)|员工手册》?\s*[（(]?\s*(20\d{2})/g;
const versionsIn = (t: string): string[] => [...new Set([...t.matchAll(VERSION)].map((m) => m[1] ?? m[2]!))];

export function checkAnswerGaps(docs: readonly AmountDoc[], theirClaims: readonly string[], notices: readonly string[] = []): CrossIssue[] {
  const out: CrossIssue[] = [];
  const push = (key: string, d: AmountDoc, at: { where: string; text: string }, problem: string, fix: string, judge: boolean, mark?: string): void =>
    void out.push({ key: `${key}|${d.filename}`, filename: d.filename, where: at.where, text: at.text.trim().slice(0, 100), problem, fix, must: true, regress: true, ...(judge ? { judge: true } : {}), ...(mark ? { mark } : {}) });
  const outbound = docs.filter((d) => d.kind === "docx" && OUTBOUND.test(typedName(d)) && !INTERNAL.test(typedName(d)));
  const answers = outbound.filter((d) => ANSWER.test(typedName(d)));
  const list = docs.find((d) => /核对清单/.test(typedName(d)));
  const catalog = docs.find((d) => d.kind === "xlsx" && /证据(?:目录|清单)/.test(typedName(d)));

  for (const d of outbound) {
    for (const p of d.paragraphs ?? []) {
      const s = sentences(p.text).find((x) => CITES_108.test(x) && BURDEN.test(x) && !STANDARD.test(x) && !/第九十(?:一)?条|第九十[^。；]{0,4}九十一条/.test(x));
      if (s && !out.some((x) => x.key === `burden-article|${d.filename}`))
        push("burden-article", d, { where: p.where, text: s }, "民诉法解释第一百零八条规定的是证明到什么程度才算数（高度可能性），不是由谁举证。用它来说举证责任，对方一句话就能指出来。", "改引民诉法解释第九十条、第九十一条（先取原文核验再写条号）：主张法律关系变更或者权利受到妨害的一方，对相应的基本事实承担举证证明责任；要说对方证据没达到证明标准的，另起一句再引第一百零八条。", false, s.slice(0, 30));
      if (CLOSING_GLUED.test(p.text))
        push("closing-glued", d, { where: p.where, text: p.text.slice(-60) }, "“此致”和前一段并成了一段：补内容时写进了落款那一行。", "“此致”单独成段、顶格或缩进与原来一致；前面补的内容是一项证据的，加进证据目录的表里（编号、名称、证明目的各填各的列），不留在表外。", false, "此致");
    }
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
        const claim = theirClaims.find((c) => [...grams(c)].filter((g) => want.has(g)).length >= want.size * 0.6);
        if (claim && !out.some((x) => x.key === `they-admit|${d.filename}`))
          push("they-admit", d, { where: p.where, text: s }, `这一句写的是对方认可，可这件事本来就是对方的主张（“${claim.slice(0, 40)}”）：多半是把主语写反了，应当是我方认可。`, "照律师对这一项定的回应写清是谁认可：我方认可的，主语写我方；律师没有定认可的，改成按律师定的回应写。", true, s.slice(0, 24));
      }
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
    const selfProof = catalog?.rows?.find((r) => { const t = r.cells.map((c) => String(c ?? "")).join("；"); return /(?:总经理|管理层|经理)(?:办公会|会议)|董事会/.test(t) && /手册|制度|审议/.test(t) && !/职工(?:代表)?大会|工会|全体职工/.test(t); });
    if (catalog && selfProof && theirClaims.some((c) => /民主程序/.test(c)))
      push("catalog-self-proof", catalog, { where: selfProof.where, text: selfProof.cells.map((c) => String(c ?? "")).join("；") }, "对方主张制度没有经过民主程序，我方证据目录却要提交只经过管理层审议的材料：交上去正好替对方证明。", "从证据目录删掉这一项并顺排编号，写进核对清单：这份材料只能证明管理层审议过，提交与否由律师定。律师已明确要提交的不改。", true);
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

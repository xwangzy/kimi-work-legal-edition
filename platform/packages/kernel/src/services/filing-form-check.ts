/**
 * 诉讼、仲裁文书与随附表格的几处形式与自损核对（V55 真实任务 m25 第 20 轮的五处毛病）：
 *
 * - 对外文书主动声明“本案亦不以……作为依据”“并非作为独立处分依据”：往往来自复核意见里的限定语，原样写进正文就是替对方划掉我方的一条理由；
 * - 以严重违反制度、旷工解除，却没有一处说员工的行为符合劳动合同法第三十九条第（二）项——只在转述解除通知、引司法解释时提到过；
 * - 给律师的清单说可以书面解除竞业限制，没写代价是额外三个月补偿；
 * - 往已有表格追加的行填错了列（“页数”里写着“原件待补”）、序号又从头编；
 * - 证据目录里有、正文从没引过的证据；
 * - 答辩状从头到尾没写请求怎么判（m07：逐项反驳写完就是“此致”）；
 * - 文书里的证据目录是表，补的一项写成了表外的一段（m07：修改轮加的证据5排在证据1前面）。
 * - “发生效力的风险较高”：漏了“不”，简要结论和正文正好相反（m48：意见书第一张表，复核也没看出来）。
 * - 对外文书引了只给我方律师看的内部说明（m25 第 22 轮：答辩书四次写“根据《人事部情况说明》，部门负责人虽口头承认……”，那份说明抬头就是“致：公司法务部／外聘律师”）；
 * - 管辖权异议把“卖方住所地”说成原告住所地，而卖方就是被告（m07 第 23 轮）。
 *
 * 纯函数；表格与目录三条由程序直接认定，其余交复核人判断。
 */
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";
import { CHECKLIST, typedName } from "./doc-type.ts";

const FILING = /答辩(?:状|书|意见)|代理词|代理意见|起诉状|上诉状|仲裁申请书|反(?:诉状|申请书)/;
const INTERNAL = /清单|对照表|复核意见|备忘|草稿-|目录/;
/** “本案亦不以2023版新增的处分条件作为依据”“仅用于证明……，并非作为独立处分依据”。 */
const DISCLAIM = /(?:本案|答辩人|我方|被告|原告|公司|该流程|该制度|该条)?[^。；，]{0,10}(?:亦|也|并)?(?:不以(?!为)[^。；，]{2,40}(?:作为|为)[^。；，]{0,10}(?:依据|理由)|并?非(?:作为|以)[^。；，]{0,16}(?:处分|解除|独立|抗辩)[^。；，]{0,8}(?:依据|理由))/;
/** 说对方“并非以……为依据”的、讲法律怎么规定的（“不以当事人主观认识作为起算依据”）不算。 */
const THEIRS = /当事人主观|(?:原告|申请人|被答辩人|对方)[^。；，]{0,12}(?:不以|并非)/;
const ART39 = /第三十九条第[（(]?二[）)]?项|第三十九条[^。；]{0,30}严重违反/;
const NUM = /证据\s*([一二三四五六七八九十]{1,3}|\d{1,3})/g;

const sentences = (d: AmountDoc): { where: string; text: string }[] => (d.paragraphs ?? []).flatMap((p) => p.text.split(/(?<=[。；])/).map((t) => ({ where: p.where, text: t.trim() })));
const CN = "零一二三四五六七八九";
const numOf = (s: string): number => {
  if (/^\d+$/.test(s)) return Number(s);
  const i = s.indexOf("十");
  if (i < 0) return CN.indexOf(s);
  return (i === 0 ? 1 : CN.indexOf(s[0]!)) * 10 + (i === s.length - 1 ? 0 : CN.indexOf(s[s.length - 1]!));
};
/** 正文引到的证据编号；“证据一至证据三”“证据1-3”算三份都引了。 */
function citedNumbers(text: string): Set<number> {
  const out = new Set([...text.matchAll(NUM)].map((m) => numOf(m[1]!)));
  for (const m of text.matchAll(/证据\s*([一二三四五六七八九十]{1,3}|\d{1,3})\s*(?:至|到|—|-|～|~)\s*(?:证据)?\s*([一二三四五六七八九十]{1,3}|\d{1,3})/g)) for (let n = numOf(m[1]!); n <= numOf(m[2]!) && n < 200; n++) out.add(n);
  // “证据一、二、三”
  for (const m of text.matchAll(/证据\s*((?:[一二三四五六七八九十]{1,3}|\d{1,3})(?:\s*[、，和及]\s*(?:[一二三四五六七八九十]{1,3}|\d{1,3}))+)(?![\d一-龥]{0,2}[日月年元])/g)) for (const x of m[1]!.split(/\s*[、，和及]\s*/)) out.add(numOf(x));
  return out;
}

/** 抬头写给法务或我方律师的材料：内部说明，不是证据。 */
const TO_COUNSEL = /致\s*[：:][^\n。]{0,24}(?:法务|律师|本所)/;
const bare = (s: string): string => s.replace(/[\s《》（）()]/g, "");
/** 对外文书点名引了抬头写给法务、律师的内部说明。 */
export function checkInternalCited(docs: readonly AmountDoc[], materials: readonly { filename: string; content: string }[]): CrossIssue[] {
  const inner = materials
    .filter((m) => TO_COUNSEL.test(m.content.slice(0, 400)) && !/律师函|告知函|催告函|通知书/.test(typedName(m)))
    .flatMap((m) => {
      const stem = bare(m.filename.replace(/\.[A-Za-z0-9]{2,5}$/, "").replace(/^[\d０-９]+\s*[-_—、.．]\s*/, "").replace(/[（(].*$/, ""));
      const head = bare((m.content.split("\n").find((l) => l.trim()) ?? "").replace(/[（(].*$/, ""));
      return [stem, head].filter((x) => x.length >= 4 && x.length <= 40);
    });
  // 系统存当事人信息用的材料名（D-224），不是案卷里的文件
  inner.push("当事人信息材料", "当事人信息表");
  return docs
    .filter((d) => d.kind === "docx" && FILING.test(typedName(d)) && !INTERNAL.test(typedName(d)))
    .flatMap((d) => {
      const at = sentences(d).find((s) => inner.some((t) => bare(s.text).includes(t)));
      return at
        ? [
            {
              key: `internal-cited|${d.filename}`,
              filename: d.filename,
              where: at.where,
              text: at.text.slice(0, 120),
              problem: "对外文书点名引了一份只在我方内部用的材料（写给法务、律师的说明，或系统里填的当事人信息）：对方和仲裁员（法官）会要求提交它，里面对我方不利的内容也一起交出去。",
              fix: "删掉这份说明的名称和“根据……”的说法。要用的事实改引能提交的证据（原始记录、邮件、单据）；只有内部说明能证明的，不写进正文，列进核对清单，说明要补什么证据。",
              must: true,
              regress: true,
            },
          ]
        : [];
    });
}

const ROLES = "卖方|买方|出卖人|买受人|出租人|承租人|承揽人|定作人|出借人|借款人|委托人|受托人|发包人|承包人";
/**
 * 管辖权异议把连接点说反（m07 第 23 轮）：卖方就是被告，却写“卖方住所地即……原告住所地”。递交法院的文书，独立复核也没看出来。
 * 只在文书自己写明了“申请人系合同卖方”这类对应关系时才判。
 */
export function checkJurisdictionSide(docs: readonly AmountDoc[]): CrossIssue[] {
  return docs
    .filter((d) => d.kind === "docx" && /管辖/.test(typedName(d)) && !INTERNAL.test(typedName(d)))
    .flatMap((d) => {
      const all = (d.paragraphs ?? []).map((p) => p.text).join("\n");
      // 申请人在本案（一审）里是哪一方；提管辖异议的缺省是被告
      const us = /(?<!被)申请人[（(][^）)]*原告/.test(all) ? "原告" : "被告";
      const them = us === "被告" ? "原告" : "被告";
      const role = (who: string): string | null => new RegExp(`(?:^|[^被])${who}[^。；，]{0,6}(?:系|是|为|作为)[^。；，]{0,12}?(${ROLES})`, "m").exec(all)?.[1] ?? null;
      const ours = role("申请人");
      if (!ours) return [];
      const at = sentences(d).find((s) => {
        const m = new RegExp(`(${ROLES})住所地[^。；，]{0,4}(?:即|就是|为|系|属于)[^。；，]{0,20}?(原告|被告)住所地`).exec(s.text);
        return m !== null && (m[1] === ours) === (m[2] === them);
      });
      return at
        ? [
            {
              key: `jurisdiction-side|${d.filename}`,
              filename: d.filename,
              where: at.where,
              text: at.text.slice(0, 120),
              problem: `把约定管辖的连接点说反了：申请人是${ours}，也就是本案${us}，“${ours}住所地”对应的是${us}住所地，不是${them}住所地。`,
              fix: `改成“${ours}住所地即本案${us}住所地”，或直接写申请人的住所地址；转述民事诉讼法第三十五条时把用得上的“被告住所地”写出来，不只写“原告住所地”。`,
              must: true,
              regress: true,
            },
          ]
        : [];
    });
}

export function checkFilingForm(docs: readonly AmountDoc[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  // 生效、成立是好事，不会叫“风险”；写成这样多半漏了“不”。说给不想它生效的一方听的（“对我方发生效力的风险”）交复核判断
  const REVERSED = /(?<!不|未|难以|无法|能否|是否)(?:发生|产生|具有)[^。；，、|]{0,10}效力的(?:法律)?(?:风险|隐患)(?:较|很|极)?[高大]?/;
  for (const d of docs) {
    if (d.kind !== "docx" || /复核意见/.test(typedName(d))) continue;
    const cells = [...(d.paragraphs ?? []), ...(d.rows ?? []).map((r) => ({ where: r.where, text: r.cells.map((c) => String(c ?? "")).join("；") }))];
    const hit = cells.find((c) => REVERSED.test(c.text));
    if (hit)
      out.push({
        key: `effect-reversed|${d.filename}`,
        filename: d.filename,
        where: hit.where,
        text: hit.text.slice(Math.max(0, hit.text.search(REVERSED) - 20), hit.text.search(REVERSED) + 40),
        problem: "“发生效力的风险”：把合同发生效力说成了风险，很可能漏了“不”，结论和正文正好相反。",
        fix: "对照正文对应一节的结论：正文认为多半不发生效力的，改成“不发生效力的风险较高”或“发生效力的可能性较小”；确实站在不希望它生效的一方说话的，写明是对谁的风险。",
        must: true,
        judge: true,
        regress: true,
      });
  }
  const filings = docs.filter((d) => d.kind === "docx" && FILING.test(typedName(d)) && !INTERNAL.test(typedName(d)));
  for (const d of filings) {
    const at = sentences(d).find((s) => DISCLAIM.test(s.text) && !THEIRS.test(s.text));
    if (at)
      out.push({
        key: `disclaim|${d.filename}`,
        filename: d.filename,
        where: at.where,
        text: DISCLAIM.exec(at.text)![0].slice(0, 80),
        problem: "对外文书自己声明某一条不作为依据。对方没有要求我方放弃，这样写等于替对方划掉我方的一条理由（解除通知、催告函当时援引过它的，后果更重）。",
        fix: "删掉这半句，只从正面写我方依据什么、它为什么成立；这一条的弱点写进核对清单。律师已经确认的论点不因此改变。",
        must: true,
        judge: true,
        regress: true,
      });
    if (/答辩(?:状|书)/.test(typedName(d))) {
      const ss = sentences(d);
      const ask = /(?:请求|请|应当?|依法)[^。；]{0,40}(?:驳回|不予支持)|驳回[^。；]{0,30}(?:请求|申请|上诉)/;
      if (ss.length >= 8 && !ss.some((s) => ask.test(s.text)))
        out.push({
          key: `answer-no-ask|${d.filename}`,
          filename: d.filename,
          where: ss[ss.length - 1]!.where,
          text: d.filename,
          problem: "答辩状逐项反驳了对方，却没有一处写请求法院（仲裁委）怎么判：没有“请求驳回原告的诉讼请求”这样的答辩请求或结语。",
          fix: "在答辩意见之前写“答辩请求”，或在“此致”之前写结语：请求驳回对方的哪几项；律师定了部分认可的，写清认可到哪里、其余驳回。",
          must: true,
          judge: true,
          regress: true,
        });
    }
    // 文书里的证据目录是表，补的一项却写成了表外的一段
    const EV = /^证据\s*([一二三四五六七八九十]{1,3}|\d{1,3})\s*[：:]/;
    const inTable = (d.rows ?? []).filter((r) => /目录/.test(r.where) && r.cells.some((c) => /^证据\s*(?:[一二三四五六七八九十]{1,3}|\d{1,3})$/.test(String(c ?? "").trim())));
    const loose = inTable.length >= 2 ? (d.paragraphs ?? []).find((p) => /目录/.test(p.where) && EV.test(p.text.trim())) : undefined;
    if (loose)
      out.push({
        key: `catalog-loose|${d.filename}`,
        filename: d.filename,
        where: loose.where,
        text: loose.text.slice(0, 80),
        problem: "证据目录是一张表，这一项却写成了表外面的一段：编号顺序断开，法院按表登记时会漏掉它。",
        fix: "删掉这一段，把它作为一行加进证据目录的表里（名称、来源、证明目的各填各的列），按编号排好。",
        must: true,
        regress: true,
      });
    // 用人单位以严重违纪解除：要有一处把事实归到第三十九条第（二）项，不能只在转述通知、引司法解释时提到
    if (/答辩/.test(typedName(d))) {
      const ss = sentences(d);
      const firing = ss.find((s) => /旷工|严重违(?:反|纪)/.test(s.text));
      const all = ss.map((s) => s.text).join("");
      if (firing && /解除(?:劳动合同|通知)/.test(all) && /用人单位|劳动者/.test(all) && !ss.some((s) => ART39.test(s.text) && !/通知(?:书)?[^。；]{0,30}(?:载明|援引|依据|引用)|并依据|解释（一）|第四十七条/.test(s.text)))
        out.push({
          key: `labor-article|${d.filename}`,
          filename: d.filename,
          where: firing.where,
          text: firing.text.slice(0, 80),
          problem: "正文以严重违反制度、旷工为由主张解除合法，却没有一处把事实归到劳动合同法第三十九条第（二）项：只在转述解除通知或引司法解释时提到过。仲裁员要自己替我方补上这一步。",
          fix: "在论证违反制度的那一段末尾补一句结论：该行为属于劳动合同法第三十九条第（二）项规定的严重违反用人单位规章制度的情形，答辩人有权解除（取原文核验后照写）；劳动合同约定与劳动法第二十五条作为并列依据，不代替它。",
          must: true,
          judge: true,
        regress: true,
        });
    }
  }

  // ── 表格：追加的行填错列、序号重号
  for (const d of docs) {
    if (d.kind !== "xlsx") continue;
    let sheet = "";
    let last = 0;
    const seen = new Set<string>();
    for (const r of d.rows ?? []) {
      const s = r.where.replace(/\s*第?\s*\d+\s*行.*$/, "");
      if (s !== sheet) (sheet = s), (last = 0);
      const cols = (r.columns ?? []).map((c) => String(c ?? "").trim());
      const pages = cols.findIndex((c) => /^(?:页数|页码|份数)$/.test(c));
      const pv = pages >= 0 ? String(r.cells[pages] ?? "").trim() : "";
      if (pv && /原件|复印件|待取得/.test(pv) && !seen.has("col"))
        seen.add("col"),
          out.push({ key: `table-column|${d.filename}`, filename: d.filename, where: r.where, text: r.cells.map((c) => String(c ?? "")).join(" | ").slice(0, 80), problem: `“${cols[pages]}”一栏写的是“${pv.slice(0, 12)}”：这一行的内容填错了列。`, fix: "按表头重新对齐这一行（以及同一次追加的其他行）：页数写数字或留空，原件情况写进“原件或复印件”一栏。", must: true });
      const no = cols.findIndex((c) => c === "序号");
      const n = no >= 0 ? Number(r.cells[no]) : NaN;
      if (!Number.isInteger(n) || n <= 0) continue;
      if (n <= last && !seen.has("seq"))
        seen.add("seq"),
          out.push({ key: `table-seq|${d.filename}`, filename: d.filename, where: r.where, text: `序号 ${last} 之后又是 ${n}`, problem: "追加的行序号与前面重复，别处写“见第几项”时就对不上。", fix: "从头把序号重排成连续的；最终答复和其他表格里引用过的项号一并核对。", must: true });
      last = Math.max(last, n);
    }
  }

  // ── 目录里有、正文没引过的证据
  const catalog = docs.find((d) => d.kind === "xlsx" && /证据(?:目录|清单)/.test(typedName(d)));
  const main = filings.find((d) => !/代理/.test(typedName(d)));
  if (catalog && main) {
    const cited = citedNumbers((main.paragraphs ?? []).map((p) => p.text).join("\n"));
    if (cited.size >= 3) {
      const lost: string[] = [];
      for (const r of catalog.rows ?? []) {
        const cols = (r.columns ?? []).map((c) => String(c ?? "").trim());
        const i = cols.findIndex((c) => /^(?:证据编号|编号|序号)$/.test(c));
        const nm = cols.findIndex((c) => /^(?:证据名称|名称|证据材料)$/.test(c));
        if (i < 0 || nm < 0) continue;
        const m = /^(?:证据)?\s*([一二三四五六七八九十]{1,3}|\d{1,3})$/.exec(String(r.cells[i] ?? "").trim());
        if (m && !cited.has(numOf(m[1]!))) lost.push(`${String(r.cells[i])}（${String(r.cells[nm] ?? "").slice(0, 24)}）`);
      }
      if (lost.length > 0)
        out.push({ key: `evidence-unused|${catalog.filename}`, filename: catalog.filename, where: "证据目录", text: lost.join("、").slice(0, 160), problem: `目录列了、文书正文从没引过的证据：${lost.slice(0, 6).join("、")}。`, fix: "能证明正文某句事实的，在那一句后面注上编号；正文用不上的，从目录删掉并顺排编号。", must: true, judge: true });
    }
  }

  // ── 解除竞业限制的代价
  const list = docs.find((d) => CHECKLIST.test(typedName(d)));
  if (list && filings.some((d) => /答辩/.test(typedName(d)))) {
    const rows = (list.rows ?? []).map((r) => ({ where: r.where, text: r.cells.map((c) => String(c ?? "")).join("；") }));
    const hit = rows.find((r) => /竞业/.test(r.text) && /(?:书面)?(?:解除|终止|放弃)[^。；]{0,10}(?:竞业|该义务|限制)|竞业[^。；]{0,16}(?:解除|终止|不再履行)/.test(r.text));
    if (hit && !/三个月|3\s*个月/.test(rows.map((r) => r.text).join("")))
      out.push({ key: `noncompete-cost|${list.filename}`, filename: list.filename, where: hit.where, text: hit.text.slice(0, 80), problem: "清单提到可以解除竞业限制，没有写代价：用人单位在限制期内解除的，劳动者可以另要三个月的竞业限制经济补偿。委托人没法据此决定留还是解。", fix: "用 law.get_article 取劳动争议解释（一）第三十九条核验后，写明条号与数额（月补偿 × 3，列出算式），和继续履行的总成本并排；只写进给律师的清单，不写进对外文书。", must: true, judge: true });
  }
  return out;
}

const DAY = /(?:(20\d{2})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;
/** 一段里的日期，没写年份的随前一个。返回 [位置, 可比较的数]。 */
function datesOf(text: string): { at: number; n: number; raw: string }[] {
  let year = 0;
  return [...text.matchAll(DAY)].flatMap((m) => {
    if (m[1]) year = Number(m[1]);
    return year ? [{ at: m.index, n: year * 10000 + Number(m[2]) * 100 + Number(m[3]), raw: m[0] }] : [];
  });
}
/**
 * 先后写反了（V55 第 25 轮 m07）：7 月 15 日发的函，写成“系在……7月28日维修记录所载修复之后提出”。
 * 只看“在【日期】……之后提出/发出/致函”，拿同一段里前面写明的提出日去比。
 */
export function checkAfterItself(docs: readonly AmountDoc[]): CrossIssue[] {
  return docs
    .filter((d) => d.kind === "docx" && !/复核意见/.test(typedName(d)))
    .flatMap((d) =>
      (d.paragraphs ?? []).flatMap((p) => {
        const m = /(?:系|是|均|才)\s*在((?:(?!之前)[^。；]){0,90}?)(?:之后|以后|后)(?:才|方|始)?(?:书面)?(提出|发出|致函|主张|要求|委托)/.exec(p.text);
        if (!m) return [];
        const ds = datesOf(p.text);
        const inside = ds.filter((x) => x.at > m.index && x.at < m.index + m[0].length);
        // 这件事自己的日期：前面写着“于某日……提出/致函/要求”的那一天
        const said = ds.filter((x) => x.at < m.index && new RegExp(`^[^。；]{0,30}(?:${m[2]}|提出|致函|要求|发出)`).test(p.text.slice(x.at + x.raw.length)) && !/^[^。；]{0,8}(?:首次)?反映/.test(p.text.slice(x.at + x.raw.length)));
        const own = said[0];
        const late = own && inside.find((x) => x.n > own.n);
        if (!own || !late) return [];
        return [
          {
            key: `date-after|${d.filename}|${own.n}|${late.n}`,
            filename: d.filename,
            where: p.where,
            text: p.text.slice(m.index, m.index + 120),
            problem: `先后写反了：前面写的是 ${own.raw.trim()} ${m[2]}，这里说在 ${late.raw.trim()} 之后才${m[2]}，后面这个日期晚于前一个。`,
            fix: `按材料核对两个日期，把晚于 ${own.raw.trim()} 的那一项从“之后”里去掉；结论要靠这个先后的，一并改。`,
            must: true,
            judge: true,
            regress: true,
          },
        ];
      }),
    );
}

/** 起草时给自己立的规矩写进了成果（V55 m26：表格里写着“不编造公式”“不虚构付款日”）。承诺、保证书里的“不虚构事实”是对外的承诺，不算。 */
const SELF_RULE = /(?<!承诺[^。；]{0,12}|保证[^。；]{0,12})不(?:编造|虚构|杜撰|臆造|臆测)/;
/** 材料里写明“原《某制度（某版）》同时废止”的：取制度名（去掉版本括注）与版本。法律法规的废止另有核对，不在这里。 */
export function repealedRulesIn(text: string): { title: string; version: string | null }[] {
  return [...text.matchAll(/原?《([^》（(]{2,30})(?:[（(]([^）)]{2,16})[）)])?》[^。；\n]{0,16}(?:同时|同步|即行|相应)?废止/g)]
    .map((m) => ({ title: m[1]!.trim(), version: m[2] ?? null }))
    .filter((x) => !/(?:法|条例|解释|规定（试行）)$/.test(x.title));
}

/** 所有成果都看的两条：自我约束的话外露；用了一版制度，材料写明它已经废止，成果没提。 */
export function checkOwnWords(docs: readonly AmountDoc[], materials: readonly { filename: string; content: string }[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  const outs = docs.filter((d) => !/复核意见/.test(typedName(d)));
  for (const d of outs) {
    const cells = [...(d.paragraphs ?? []), ...(d.rows ?? []).map((r) => ({ where: r.where, text: r.cells.map((c) => String(c ?? "")).join("；") }))];
    const hit = cells.find((c) => SELF_RULE.test(c.text));
    if (hit)
      out.push({
        key: `self-rule|${d.filename}`,
        filename: d.filename,
        where: hit.where,
        text: hit.text.slice(Math.max(0, hit.text.search(SELF_RULE) - 30), hit.text.search(SELF_RULE) + 40),
        problem: "写出了起草时给自己立的规矩（“不编造”“不虚构”）。收到文件的人不需要知道这一条，看到反而会怀疑别处是不是编的。",
        fix: "删掉这几个字，只写事实：哪一项没有材料、由谁补、补到之前怎么处理。",
        must: true,
        judge: true,
        regress: true,
      });
  }
  // 仲裁答辩书自己有一条更细的（labor-repeal），这里不重复
  if (outs.some((d) => /仲裁答辩/.test(typedName(d)))) return out;
  const text = (d: AmountDoc): { where: string; text: string }[] => [...(d.paragraphs ?? []), ...(d.rows ?? []).map((r) => ({ where: r.where, text: r.cells.map((c) => String(c ?? "")).join("；") }))];
  const all = outs.flatMap((d) => text(d).map((x) => x.text)).join("\n");
  const seen = new Set<string>();
  for (const m of materials)
    for (const r of repealedRulesIn(m.content)) {
      // 没写版本的认不准是哪一版，不报
      const year = /20\d{2}/.exec(r.version ?? "")?.[0];
      if (!year || seen.has(`${r.title}${year}`)) continue;
      seen.add(`${r.title}${year}`);
      const used = new RegExp(`${year}\\s*(?:年)?版|[（(][^）)]{0,6}${year}[^）)]{0,6}[）)]`);
      const at = outs.filter((d) => d.kind === "docx").flatMap((d) => text(d).map((x) => ({ ...x, d }))).find((x) => used.test(x.text) && /手册|制度|办法|规定|规程|章程|细则/.test(x.text));
      if (!at || new RegExp(`${year}[^。\\n]{0,60}(?:废止|失效|取代|替代)|(?:废止|取代|替代)[^。\\n]{0,40}${year}`).test(all)) continue;
      out.push({
        key: `rule-repealed|${at.d.filename}|${year}`,
        filename: at.d.filename,
        where: at.where,
        text: at.text.slice(0, 120),
        problem: `成果用到了《${r.title}》的 ${year} 版，材料“${m.filename}”写明这一版已经废止，成果里没有提。对方会先拿这一条反驳。`,
        fix: "在用到这一版的地方写明：它已由后一版宣告废止、能不能再用取决于什么（例如后一版本身没有依法制定、公示时，废止旧版的那一条能不能约束对方）、对方会怎么说、我们怎么答；没有把握的，不把这一版列成依据，只列为待核。",
        must: true,
        judge: true,
      });
    }
  return out;
}

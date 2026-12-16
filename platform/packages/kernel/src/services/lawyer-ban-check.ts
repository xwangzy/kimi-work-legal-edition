/**
 * 律师写明不进对外文书的内容（V55，D-471）。
 *
 * 律师在争点页定回应范围时常带一句“答辩书不写具体人数，等我核实口径后再定”“是否足额不表态，另行提示我”。
 * 这些话原来混在“律师的决定：部分承认（范围：……）”的长句里：独立出题的一张卡上，起草、四版修改都守住了，
 * 复核却把“没写人数和算式”列为必须改，修改轮照做，回看判“已落实”——质量关自己写出了律师不让写的数。
 * 所以单独取出来：起草、提纲、复核、修改、回看都放在最前面、优先于别的要求；能机械核对的，最后一版再核一遍。
 *
 * 纯函数（除 readBans 取数）。
 */
import type { KernelDb } from "../db.ts";
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";
import { typedName } from "./doc-type.ts";
import type { ReviewFinding } from "./independent-review.ts";

export interface LawyerBan {
  /** 哪一项争点（对方主张或我方主张的原文）；本案指示没有。 */
  at: string | null;
  /** 律师原话的那一句。 */
  text: string;
  /** 这一项的完整范围，取其中写明的数额用。 */
  scope: string;
}

const BAN =
  /不(?:要|得|能|应|主动)?写|不要?主动|不评价|不加形容|只(?:陈述|写到|写|说|认到|讲)(?!明)|仅(?:陈述|写|说)(?!明)|(?:放到|放在|列进|写进|留在)[^，。；]{0,8}(?:提示|清单)|不要(?:说|提|断言|引用|替|拿|展开|评价|主张|重复|否认)|(?:再|后)质证|不得[^，。；]{0,10}(?:引用|提到|出现)|(?:正文|答辩书|文书|这里)[^，。；]{0,6}不提|不引(?!起|发|致)|不(?:再)?(?:主张|展开)|(?:正文|答辩书)里?不争|不说|不(?:就|对)[^，。；]{0,30}(?:表态|认可)|不(?:予)?表态|不作[^，。；]{0,8}(?:表述|表态|否认|断言|认可)|不进(?:正文|答辩|文书|对外)|不(?:引用|作证据)|另行提示|单独(?:列|提示|告诉)|核(?:实|对)[^，。；]{0,12}(?:再定|之前|前(?:不|先))|(?:仍|还|尚)在核(?:对|实|查)|只供[^，。；]{0,8}(?:研究|参考|内部)|不确认也不否认|质证时/;

/** 从律师写的范围、理由、本案指示里取出“不写”的那几句。 */
export function bansIn(rows: readonly { at: string | null; text: string }[]): LawyerBan[] {
  const out: LawyerBan[] = [];
  for (const r of rows)
    for (const s of r.text.split(/(?<=[。；\n])/).map((x) => x.trim().replace(/[。；]$/, "")).filter(Boolean))
      if (BAN.test(s) && !out.some((b) => b.text === s)) out.push({ at: r.at, text: s.slice(0, 200), scope: r.text });
  return out;
}

/** 本案的禁令：争点页的回应范围与理由、仍有效的本案指示。 */
export const readBans = (db: KernelDb, matterId: string): LawyerBan[] => bansIn(readOrders(db, matterId));

/** 律师对每一项对方主张的完整交代，连同仍有效的本案指示。按记录折叠出当前值。 */
export function readOrders(db: KernelDb, matterId: string): { at: string | null; text: string }[] {
  const issue = new Map<string, string>();
  const said = new Map<string, string>();
  const told = new Map<string, string>();
  for (const r of db.all<{ k: string; s: string; p: string }>(`SELECT kind AS k, subject_id AS s, payload AS p FROM work_records WHERE matter_id = ? AND kind IN ('issue.set', 'issue.decide', 'issue.remove', 'instruction.set') ORDER BY seq, at, record_id`, [matterId])) {
    const b = (JSON.parse(r.p) as { body: { text?: string; choice?: string; scope?: string | null; reason?: string | null; active?: boolean } }).body;
    if (r.k === "issue.set") issue.set(r.s, b.text ?? "");
    else if (r.k === "issue.remove") said.delete(r.s);
    else if (r.k === "issue.decide") said.set(r.s, b.choice === "undecided" ? "" : [b.scope, b.reason].filter(Boolean).join("；"));
    else told.set(r.s, b.active ? (b.text ?? "") : "");
  }
  return [...[...said].map(([k, text]) => ({ at: issue.get(k) ?? null, text })), ...[...told.values()].map((text) => ({ at: null, text }))].filter((x) => x.text.trim());
}

/** 给模型看的一节；没有禁令返回空串。 */
export function bansBlock(bans: readonly LawyerBan[]): string {
  if (bans.length === 0) return "";
  return [
    "【律师写明不进对外文书的】",
    "下面每一句都是律师的原话，优先于论点提纲、说理参考、复核意见和方法里的任何要求。对外文书指要交给对方或裁判机构的全部文件，证据目录也算。做到六点：",
    "一、说了不写、不表态、等核实再定的内容，对外文书里不写；两个数并列、两个日期先后一比、一道算式能让人推出来的，也算写了（律师不让点明通知晚于解除的，不写通知那天的日期）。同一句里让写的（“写明应由申请人举证”“以单据核对为准”）照写，这一项请求或主张本身照常答辩，不因此跳过。律师在别处点名让写的数（“是3.5个月，不是4个月”“合计某某元没有异议”）也照写，只是不把它们乘成总额。",
    "二、这些话本身不抄进文书（“不作表态”“仍在核对”“不作否认”），抄进去等于告诉对方我方在回避。",
    "三、律师说“只陈述……”“只写……”的，写到那一步为止：不展开那份文件还说了什么，也不把它列进证据目录。",
    "四、律师说不得写相反的话的，正文里任何一个词都不能与律师点明的事实相反（给过提纲的，不写“独立书写”；录音不全的，不写“全程录音”）：既不写这件事，也不写反话。",
    "五、对应的事实与风险写进给律师的核对清单；清单说“正文没有写”“正文只写了……”之前，对着最后一版正文核一遍。",
    "六、给律师确认的论点提纲也照这个写：不要把这些内容写成论点或事实请律师一起确认。提纲与这里说法不一的，单独指出来，不当成已经放行；律师点了确认也不算放行，正文仍照这里写，答复里说明。提问的选项里同样不放这些内容（不给“备位金额写某某元”这样的选项）。",
    ...bans.map((b, i) => `${i + 1}. ${b.at ? `关于“${b.at.slice(0, 60)}”：` : ""}${b.text}`),
  ].join("\n");
}

const PEOPLE_BAN = /人数|几个人|多少人/;
const PEOPLE = /\d+\s*(?:名|人)(?!民|次|份|均)/;
const PEOPLE_ABOUT = /离职|解除|裁|减员|减少|安置|在册|职工总数|员工总数/;
const OUTBOUND = /答辩(?:状|书|意见)|代理(?:词|意见)|起诉状|上诉状|仲裁申请书|律师函|证据(?:目录|清单)|质证意见/;
const INTERNAL = /(?<!证据)清单|复核意见|备忘|草稿-|复算|明细/;
/** 对外文书的正文（证据目录、清单不算）。 */
export const MAIN_OUTBOUND = (filename: string): boolean => OUTBOUND.test(filename) && !INTERNAL.test(filename) && !/证据(?:目录|清单)/.test(filename);
const num = (t: string): number => Number(t.replace(/,/g, ""));
const cells = (d: AmountDoc): { where: string; text: string }[] => [...(d.paragraphs ?? []), ...(d.rows ?? []).map((r) => ({ where: r.where, text: r.cells.map((c) => String(c ?? "")).join("；") }))];
const outbound = (docs: readonly AmountDoc[]): AmountDoc[] => docs.filter((d) => OUTBOUND.test(typedName(d)) && !INTERNAL.test(typedName(d)));
const sentences = (t: string): string[] => t.split(/(?<=[。；\n])/).map((x) => x.trim()).filter(Boolean);

/** 判断用得上的内部材料：我方写给自己看的说明，正文与它说反了就是埋雷。 */
const INSIDER = /情况说明|内部说明|致法务|供法务/;

/**
 * 专门的一次小核对：只拿律师的禁令对最后一版对外文书，逐句找越线的。
 * 二十多项的复核里夹一条“先做它”，两张独立出题的新案都漏了（律师只让写“已收到回复”，正文写出了工会建议记大过，复核还把复函补进证据目录）。
 * 各部分均为代号形态。没有禁令或没有对外文书时返回 null，不发请求。
 */
export function banCheckMessages(p: { bans: readonly LawyerBan[]; docs: readonly { filename: string; text: string }[]; materials: readonly { filename: string; text: string }[]; orders?: readonly { at: string | null; text: string }[] }): { role: "system" | "user"; content: string }[] | null {
  const docs = p.docs.filter((d) => OUTBOUND.test(d.filename) && !INTERNAL.test(d.filename));
  if (p.bans.length === 0 || docs.length === 0) return null;
  const inside = p.materials.filter((m) => INSIDER.test(m.filename) && !/证据/.test(m.filename));
  return [
    {
      role: "system",
      content: [
        "你是本所的复核律师，只做一件事：拿律师写明的几条限制，逐条到要交给对方和裁判机构的文书里找越线的句子。别的问题一概不提。",
        "什么算越线：",
        "1. 律师说不写、不表态、等核实、放到提示或清单里的：正文或证据目录写了，或者几个数、几个日期、几句话放在一起能让人推出来（律师不让点明甲事晚于乙事，正文却把两件事的日期都写了，引写出甲事日期的那一句，改法是去掉日期）。",
        "2. 律师说“只陈述……”“只写……”的：超出那一步的每一句。转述那份文件里对我方不利的内容、把那份文件列进证据目录，都算超出。",
        "3. 律师说不得写相反的话的：正文里与律师点明的事实（或后面所附内部说明里的事实）相反的词。例如给过提纲而写“独立书写”，录音不全而写“全程录音”，没有书面答复而写“已认真研究并答复”。",
        "4. 把律师交代起草人的话抄进了正文（“不就此表态”“仍在核对”）。",
        "5. 律师说“不要否认”“看到原件再质证”“没有核实”的事，正文当成确实发生过来写（“部门经理此前的口头回复”）：既不否认也不坐实，改成“申请人所称的……即便属实，也……”。",
        "什么不算：律师在同一条里、或者在【律师对各项主张的交代】别处让写的照写，哪怕与某条限制沾边（两处说法对不上，是律师要定的事，不在这里删）；只讲法律、对我方有利、既没有说出新的事实也没有转述不利内容的论证（“程序问题与解除理由应当分别审查”）；转述对方的主张随即否认；只用对方文书里已经写出的数；标题与法条原文。把握不大的不列。",
        "改法只有两种：删掉，或者改窄到律师允许的那一步。不能是补证据，不能把这件事改成承认。",
        "输出：越线的每处一行，用竖线隔开五栏——限制的序号｜文件名｜越线的原句（一字不差抄一段，10～80 字）｜为什么越线（一句话）｜怎么改（一句话）。一处都没有，只输出：无。",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        "=== 律师写明的限制 ===",
        ...p.bans.map((b, i) => `${i + 1}. ${b.at ? `关于“${b.at.slice(0, 80)}”：` : ""}${b.text}${b.scope.length > b.text.length + 6 ? `（这一项的完整交代：${b.scope.slice(0, 400)}）` : ""}`),
        ...(p.orders?.length ? ["", "=== 律师对各项主张的交代 ===", ...p.orders.map((o) => `- ${o.at ? `${o.at.slice(0, 80)} → ` : ""}${o.text.slice(0, 500)}`)] : []),
        ...(inside.length > 0 ? ["", "=== 我方内部说明（只用来判断正文有没有说反，对方看不到） ===", ...inside.map((m) => `--- 《${m.filename}》 ---\n${m.text.slice(0, 6_000)}`)] : []),
        "",
        "=== 要交出去的文书（最新版） ===",
        ...docs.map((d) => `--- 《${d.filename}》 ---\n${d.text.slice(0, 40_000)}`),
      ].join("\n"),
    },
  ];
}

/** 解析小核对的结论：限制序号、文件、原句三样都对得上的才算；同一条限制在同一份文件里的几处合成一条。 */
export function parseBanCheck(text: string, bans: readonly LawyerBan[], docs: readonly { filename: string; text: string }[]): CrossIssue[] {
  const flat = (t: string): string => t.replace(/[\s“”"'｜|]/g, "");
  const out = new Map<string, CrossIssue>();
  for (const line of text.split(/\n+/)) {
    const c = line.split(/[｜|]/).map((x) => x.trim());
    const at = c.findIndex((x) => /^(?:第\s*)?\d{1,2}\s*(?:条)?[.、]?$/.test(x));
    if (at < 0 || c.length < at + 5) continue;
    const no = Number(/\d+/.exec(c[at]!)![0]);
    const ban = bans[no - 1];
    const doc = docs.find((d) => flat(c[at + 1]!).includes(flat(d.filename).replace(/\.(?:docx|xlsx)$/, "")) || flat(d.filename).includes(flat(c[at + 1]!).replace(/[《》]/g, "")));
    const said = c[at + 2]!.replace(/^[“"]|[”"]$/g, "");
    if (!ban || !doc || flat(said).length < 6 || !flat(doc.text).includes(flat(said))) continue;
    const key = `ban-said|${no}|${doc.filename}`;
    const had = out.get(key);
    if (had) {
      had.problem += `；“${said.slice(0, 80)}”（${c[at + 3]!.slice(0, 100)}）`;
      continue;
    }
    out.set(key, { key, filename: doc.filename, where: "正文", text: said.slice(0, 100), problem: `律师写明“${ban.text.slice(0, 80)}”，这里越过了这条线：“${said.slice(0, 80)}”（${c[at + 3]!.slice(0, 100)}）`, fix: `${c[at + 4]!.slice(0, 200)}（删掉或改窄，不补证据；别的意见要求为这句话补证据、补目录的，以这一条为准，连同目录里为它加的那一项一并去掉。论点提纲里确认过同样的话也照删：律师亲手写下的限制优先于在提纲上点的确认；删掉后在答复里写明“提纲第几条与你写明的限制相反，已按限制处理”）`, must: true, regress: true, mark: said.slice(0, 24) });
  }
  return [...out.values()];
}

/** 最后一版对外文书逐条核：人数、“应付多少”与“已付多少”并列露出差额。theirs 是对方写过的全部文字，对方自己写的数照着回应不算。 */
/** 律师不让替对方算出赔偿总额：争点页与本案指示里的这几种说法。 */
const NO_TOTAL = /不(?:要|得|能|必|用)?[^，。；]{0,10}替(?:对方|申请人|原告|他|她|其)[^，。；]{0,6}算|不(?:要|得|用)?[^，。；]{0,6}(?:写|算)[^，。；]{0,16}(?:该?赔多少|赔偿总额|应付多少)/;
/** 一句里把月工资、月数、二倍乘出了总额。 */
const TOTALLED = /(?:[×xX*＊]\s*2\s*倍?|[×xX*＊]\s*200\s*[%％]|(?:二|2)\s*倍)(?!\d)[^。；＝=]{0,14}(?:[＝=]|为|即|计|合计)\s*(?:人民币)?\s*\d[\d,，]{3,}(?:\.\d+)?/;
const SEVERANCE = /赔偿金|违法解除|工作年限|个月/;
/** 律师写明不替对方算总额，这段话却算了出来：返回那一句。工资、年休假的 200% 不算。 */
export function totalledForThem(text: string, bans: readonly LawyerBan[]): { ban: LawyerBan; text: string } | null {
  const ban = bans.find((b) => NO_TOTAL.test(b.text));
  const hit = ban && sentences(text).find((x) => TOTALLED.test(x) && SEVERANCE.test(x) && !/年休假|加班/.test(x));
  return ban && hit ? { ban, text: hit } : null;
}

export function checkLawyerBans(docs: readonly AmountDoc[], bans: readonly LawyerBan[], theirs: string): CrossIssue[] {
  const out: CrossIssue[] = [];
  const push = (key: string, d: AmountDoc, at: { where: string; text: string }, problem: string, fix: string): void => {
    if (!out.some((x) => x.key === `${key}|${d.filename}`)) out.push({ key: `${key}|${d.filename}`, filename: d.filename, where: at.where, text: at.text.slice(0, 100), problem, fix, must: true, regress: true, mark: at.text.slice(0, 24) });
  };
  const people = bans.find((b) => PEOPLE_BAN.test(b.text));
  const gap = bans.find((b) => /足额|差额|少付|少算/.test(b.text));
  for (const d of outbound(docs)) {
    for (const c of cells(d)) {
      const t = totalledForThem(c.text, bans);
      if (t) push("ban-total", d, { where: c.where, text: t.text }, `律师写明“${t.ban.text.slice(0, 60)}”，这一句却把赔偿总额乘了出来：等于由我方把这个数摆给裁判机构。`, "只驳对方的基数和年限错在哪里，写到月平均工资为止；乘出来的总额删掉，留在内部清单里。论点提纲里确认过这个数的也照删，答复里告诉律师。");
    }
    if (people)
      for (const c of cells(d)) {
        const s = sentences(c.text).find((x) => PEOPLE_ABOUT.test(x) && [...x.matchAll(new RegExp(PEOPLE, "g"))].some((m) => !theirs.includes(m[0])));
        if (s) push("ban-headcount", d, { where: c.where, text: s }, `律师写明“${people.text.slice(0, 60)}”，这一句写出了具体人数。对方把几个数一加，就能算到我方没准备好回应的结论。`, "删掉人数和用人数算出来的比例，改成不带数字的说法（逐人协商、分别处理，对申请人本人的解除依据另行审查）；人数与各种算法只写进核对清单。复核意见要求写进去的，以律师这句话为准。");
      }
    const paidRaw = gap ? /已(?:支)?付[^。；，]{0,12}?(\d[\d,]*(?:\.\d+)?)\s*元/.exec(gap.scope)?.[1] : undefined;
    if (gap && paidRaw) {
      const paid = num(paidRaw);
      const all = cells(d).map((c) => c.text).join("\n");
      const told = [...all.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*元/g)].some((m) => num(m[1]!) === paid);
      const hit = told
        ? cells(d).flatMap((c) => sentences(c.text).map((text) => ({ where: c.where, text }))).filter((x) => !/申请人(?:主张|请求|称|认为)|对方(?:主张|请求)|赔偿金|经济补偿|二倍|月平均工资(?:为|是)|加班|年休假|年终奖/.test(x.text)).find((x) =>
            [...x.text.matchAll(/(?:应(?:当)?(?:为|是|付|发)|标准|上一个?月|上月)[^。；]{0,60}?(\d[\d,]*(?:\.\d+)?)\s*元/g)].some((m) => num(m[1]!) > paid && num(m[1]!) < paid * 1.6 && !(gap.at ?? "").includes(m[1]!) && !/(?:再按|并非|而非|不是|不应按|不能按)[^。；，]{0,20}$/.test(x.text.slice(0, m.index! + m[0].length - m[1]!.length - 1).trim())),
          )
        : undefined;
      if (hit) push("ban-pay-gap", d, hit, `律师写明“${gap.text.slice(0, 60)}”，正文却把应付的标准（这一句）和已付的 ${paidRaw} 元都写了出来：一减就是差额，等于我方自己认了少付。`, "正文只写已付多少、按什么名目付的，驳对方的基数时只说对方那个数不对、为什么不对，不写出我方认为应当是多少；差额与建议写进核对清单。");
    }
  }
  return out;
}

/** 材料自己写着“密级：内部”的会议纪要、内部报告，列进了要交出去的证据目录。制度、合同、通知书带保密字样是常事，不算。 */
export function checkInternalExhibits(docs: readonly AmountDoc[], materials: readonly { filename: string; content: string }[]): CrossIssue[] {
  const grams = (t: string): string[] => { const r = t.replace(/[^一-龥]/g, ""); return Array.from({ length: Math.max(0, r.length - 1) }, (_, i) => r.slice(i, i + 2)); };
  const marked = materials.filter((m) => !/手册|制度|办法|规定|合同|协议|通知书/.test(m.filename) && /密级\s*[:：]\s*(?:内部|秘密|机密)|(?:内部资料|内部文件|仅供内部|内部使用)/.test(m.content));
  const out: CrossIssue[] = [];
  for (const d of outbound(docs).filter((x) => /证据(?:目录|清单)/.test(typedName(x)) || (x.rows ?? []).length >= 3))
    for (const r of d.rows ?? []) {
      const t = r.cells.map((c) => String(c ?? "")).join("；");
      const m = marked.find((x) => { const g = grams(x.filename.replace(/\.[a-z]+$/i, "")); return g.length >= 3 && g.filter((y) => t.includes(y)).length >= g.length * 0.7; });
      if (m && !out.some((x) => x.key === `catalog-internal|${d.filename}`))
        out.push({ key: `catalog-internal|${d.filename}`, filename: d.filename, where: r.where, text: t.slice(0, 100), problem: `《${m.filename}》自己标着内部材料，却列进了要交出去的证据目录。交证据是整份交：我方想用的是其中一句，对方能用的是其余每一句（降本、人员取舍、时间先后）。`, fix: "从证据目录拿掉并顺排编号，正文引它的地方改用对外的文件（对方或第三方发来的函、政府决定、已送达的通知）证明同一件事；没有替代证据的，把这一句的证据编号去掉。核对清单写明：这份材料里哪几句对我方不利、交与不交各是什么后果，由律师定。律师已明确要提交的不改。", must: true, regress: true, mark: t.slice(0, 24) });
    }
  return out;
}

/** 复核意见要求把律师不让写的人数、比例写进去：不自动改，交律师决定。 */
/**
 * 复核以“能推算出来”为由要求删掉、律师却点名让写的数：不自动执行，请律师定。
 * 只管这一种理由——“同意支付18,000元”这类越线的话里也有律师提过的数，不能因为数对得上就放过。
 */
export function downgradeAgainstOrders(findings: readonly ReviewFinding[], orders: readonly { at: string | null; text: string }[], label: string): ReviewFinding[] {
  const bare = (t: string): string => t.replace(/(\d)[,，](?=\d{3})/g, "$1");
  const told = bare(orders.flatMap((o) => o.text.split(/(?<=[。；\n])/)).filter((s) => !BAN.test(s)).join("\n"));
  const figures = (t: string): string[] => [...bare(t).matchAll(/(?<![\d.])(?:\d{1,2}(?:\.\d+)?\s*(?:个月|天|年)|\d{3,}(?:\.\d+)?(?!\s*年|[\d.]))/g)].map((m) => m[0].replace(/\s/g, ""));
  return findings.map((f) => {
    if (!f.must || f.machine_key || !/推(?:算|出|导|知)/.test(f.problem) || !/删|不要(?:同时)?(?:保留|写|出现)|去掉|移出/.test(f.fix)) return f;
    const quotes = [...f.problem.matchAll(/“([^”]{4,200})”/g)].map((m) => m[1]!).filter((q) => figures(q).length > 0);
    const hits = quotes.map((q) => figures(q).find((n) => told.includes(n)));
    if (quotes.length === 0 || hits.some((h) => !h) || quotes.some((q) => /[×xX*＊]|赔偿金(?:应)?(?:为|是|计)/.test(q))) return f;
    return { ...f, must: false, level: "should" as const, problem: `${label}${f.problem}`, fix: `${f.fix}（${[...new Set(hits)].slice(0, 3).map((h) => `“${h}”`).join("、")}是律师在争点页点名让写的数：系统不按这条删，由律师决定）` };
  });
}

/** 一段话里的日期（归到月日）、金额、个月数。 */
export function keyFigures(text: string): string[] {
  const t = text.replace(/(\d)[,，](?=\d{3})/g, "$1");
  const out = [
    ...[...t.matchAll(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)].map((m) => `${Number(m[1])}月${Number(m[2])}日`),
    ...[...t.matchAll(/(?<![\d.])(\d{2,}(?:\.\d+)?)\s*元/g)].map((m) => `${Number(m[1])}元`),
    ...[...t.matchAll(/(?<![\d.])(\d{1,2}(?:\.\d+)?)\s*个月/g)].map((m) => `${Number(m[1])}个月`),
  ];
  return [...new Set(out)];
}
const SWAP_TO = /(?:改为|改成|改作|更正为|调整为|统一为|替换为|改写为)[^。；]{0,60}/g;

/**
 * 复核要把一个日期或金额换成另一个，被换掉的那个却是律师亲手写的（V55，D-480）：不自动执行，请律师定。
 * 第十一张独立出题的新案：律师写“公司主张解除日是9月2日”，论点页里产品自己写的一长段夹着“实际解除日期按8月24日记载”，确认提纲时一起点了；
 * 复核拿后者当依据，把三版都写对的 9 月 2 日列为“必须改”，改成了对方主张的那一天，回看还判“已落实”。
 * 依据是材料原文的照改（律师也会记错，材料说了算由复核举证）；依据是论点、提纲，或没有举出材料的，以律师写的为准。
 */
export function downgradeFigureSwap(findings: readonly ReviewFinding[], orders: readonly { at: string | null; text: string }[], label: string): ReviewFinding[] {
  const told = new Set(keyFigures(orders.map((o) => o.text).join("\n")));
  return findings.map((f) => {
    if (!f.must || f.machine_key) return f;
    const to = keyFigures([...f.fix.matchAll(SWAP_TO)].map((m) => m[0]).join("\n"));
    if (to.length === 0) return f;
    const unit = (x: string): string => x.replace(/[\d.]/g, "");
    const was = keyFigures(`${f.where}\n${f.problem}`).filter((x) => !to.includes(x) && told.has(x) && to.some((y) => unit(y) === unit(x)));
    const cited = /《[^》]+》[^。；]{0,30}(?:载|写|记|第)|\d{2}-[^，。；]{2,40}(?:载|写|记)|原句|材料(?:载|写|原文)/.test(f.basis);
    if (was.length === 0 || (cited && !/论点|提纲/.test(f.basis))) return f;
    return { ...f, must: false, level: "should" as const, problem: `${label}${f.problem}`, fix: `${f.fix}（“${was[0]}”是律师亲手写的，这条意见要换成“${to.find((y) => unit(y) === unit(was[0]!))}”：论点提纲里点过的确认不能推翻律师自己写的话，系统不按这条改，由律师决定）` };
  });
}

export function downgradeAgainstBans(findings: readonly ReviewFinding[], bans: readonly LawyerBan[], label: string): ReviewFinding[] {
  const people = bans.find((b) => PEOPLE_BAN.test(b.text));
  if (!people) return [...findings];
  return findings.map((f) => {
    if (!f.must || f.machine_key) return f;
    const add = f.fix.split(/[；。]/).find((x) => /补|写明|写出|列明|加入|增加/.test(x) && !/清单|删|不写|去掉/.test(x) && (/人数|占比|比例/.test(x) || PEOPLE.test(x)));
    if (!add || !/人数|裁员|减员|\d\s*[名人]/.test(`${f.problem}${f.fix}`)) return f;
    return { ...f, must: false, level: "should" as const, problem: `${label}${f.problem}`, fix: `${f.fix}（律师写明“${people.text.slice(0, 60)}”：系统不按这条修改，由律师决定）` };
  });
}

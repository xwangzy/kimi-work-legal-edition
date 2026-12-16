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
  /不(?:要|得)?写|不要(?:说|提|断言|引用)|不说|不(?:就|对)[^，。；]{0,30}(?:表态|认可)|不(?:予)?表态|不作[^，。；]{0,8}(?:表述|表态|否认|断言|认可)|不进(?:正文|答辩|文书|对外)|不(?:引用|作证据)|另行提示|单独(?:列|提示|告诉)|核(?:实|对)[^，。；]{0,12}(?:再定|之前|前(?:不|先))|(?:仍|还|尚)在核(?:对|实|查)|只供[^，。；]{0,8}(?:研究|参考|内部)/;

/** 从律师写的范围、理由、本案指示里取出“不写”的那几句。 */
export function bansIn(rows: readonly { at: string | null; text: string }[]): LawyerBan[] {
  const out: LawyerBan[] = [];
  for (const r of rows)
    for (const s of r.text.split(/(?<=[。；\n])/).map((x) => x.trim().replace(/[。；]$/, "")).filter(Boolean))
      if (BAN.test(s) && !out.some((b) => b.text === s)) out.push({ at: r.at, text: s.slice(0, 200), scope: r.text });
  return out;
}

/** 本案的禁令：争点页的回应范围与理由、仍有效的本案指示。按记录折叠出当前值。 */
export function readBans(db: KernelDb, matterId: string): LawyerBan[] {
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
  return bansIn([...[...said].map(([k, text]) => ({ at: issue.get(k) ?? null, text })), ...[...told.values()].map((text) => ({ at: null, text }))]);
}

/** 给模型看的一节；没有禁令返回空串。 */
export function bansBlock(bans: readonly LawyerBan[]): string {
  if (bans.length === 0) return "";
  return [
    "【律师写明不进对外文书的】",
    "下面每一句都是律师的原话，优先于论点提纲、说理参考、复核意见和方法里的任何要求。对外文书指要交给对方或裁判机构的全部文件，证据目录也算。做到三点：",
    "一、说了不写、不表态、等核实再定的内容，对外文书里不写；用别的数、两个数并列、一道算式能让人推出来的，也算写了。同一句里让写的（“写明应由申请人举证”“以单据核对为准”）照写，这一项请求或主张本身照常答辩，不因此跳过。",
    "二、这些话本身不抄进文书（“不作表态”“仍在核对”“不作绝对否认”），抄进去等于告诉对方我方在回避。",
    "三、对应的事实与风险写进给律师的核对清单。",
    ...bans.map((b, i) => `${i + 1}. ${b.at ? `关于“${b.at.slice(0, 60)}”：` : ""}${b.text}`),
  ].join("\n");
}

const PEOPLE_BAN = /人数|几个人|多少人/;
const PEOPLE = /\d+\s*(?:名|人)(?!民|次|份|均)/;
const PEOPLE_ABOUT = /离职|解除|裁|减员|减少|安置|在册|职工总数|员工总数/;
const OUTBOUND = /答辩(?:状|书|意见)|代理(?:词|意见)|起诉状|上诉状|仲裁申请书|律师函|证据(?:目录|清单)|质证意见/;
const INTERNAL = /核对清单|复核意见|备忘|草稿-|复算|明细/;
const num = (t: string): number => Number(t.replace(/,/g, ""));
const cells = (d: AmountDoc): { where: string; text: string }[] => [...(d.paragraphs ?? []), ...(d.rows ?? []).map((r) => ({ where: r.where, text: r.cells.map((c) => String(c ?? "")).join("；") }))];
const outbound = (docs: readonly AmountDoc[]): AmountDoc[] => docs.filter((d) => OUTBOUND.test(typedName(d)) && !INTERNAL.test(typedName(d)));
const sentences = (t: string): string[] => t.split(/(?<=[。；\n])/).map((x) => x.trim()).filter(Boolean);

/** 最后一版对外文书逐条核：人数、“应付多少”与“已付多少”并列露出差额。theirs 是对方写过的全部文字，对方自己写的数照着回应不算。 */
export function checkLawyerBans(docs: readonly AmountDoc[], bans: readonly LawyerBan[], theirs: string): CrossIssue[] {
  const out: CrossIssue[] = [];
  const push = (key: string, d: AmountDoc, at: { where: string; text: string }, problem: string, fix: string): void => {
    if (!out.some((x) => x.key === `${key}|${d.filename}`)) out.push({ key: `${key}|${d.filename}`, filename: d.filename, where: at.where, text: at.text.slice(0, 100), problem, fix, must: true, regress: true, mark: at.text.slice(0, 24) });
  };
  const people = bans.find((b) => PEOPLE_BAN.test(b.text));
  const gap = bans.find((b) => /足额|差额|少付|少算/.test(b.text));
  for (const d of outbound(docs)) {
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

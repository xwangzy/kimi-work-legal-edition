/**
 * 我方自己的材料里写着的事，对外不能说反、不能说不清楚；我方自己的短处，也不该由我方先写出来（V55 四视角复评 N-1、N-2）。
 *
 * 真实成果：劳动仲裁答辩书写“于2026年8月24日删除上传文件……答辩人不清楚，请申请人举证”，我方材料写着当天信息安全部约谈、当场录屏看着删的，
 * 证据目录里还列了那份录屏；答辩状主动写“恢复至17.5箱/分钟”“未彻底修复”，对方材料里没有这些；证据目录把标题就叫“摘录”的微信记录称作“完整沟通过程”。
 *
 * 纯函数。能不能这样写要看上下文，都交复核人判断；回应方式是律师定的，只提示、不改。
 */
import type { KernelDb } from "../db.ts";
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";
import { typedName } from "./doc-type.ts";

export interface OwnText {
  document_version_id?: string;
  filename: string;
  content: string;
}
export interface OwnRecord {
  document_version_id: string | null;
  filename: string;
  quote: string;
}

const OUTBOUND = /答辩(?:状|书|意见)|代理(?:词|意见)|质证意见/;
const INTERNAL = /清单|对照表|复核意见|备忘|草稿-|复算|风险说明|质证意见表/;
/** 对方的文书、证据，法院与仲裁委的通知：不是我方自己的记录。 */
const THEIRS = /起诉|仲裁申请|应诉|受理|举证通知|传票|对方|(?:原告|申请人|上诉人)[^。]{0,6}证据|证据(?:清单|摘录|目录)/;
const KNOWN_STOP = new Set(["公司", "申请", "请人", "原告", "被告", "答辩", "辩人", "我方", "对方", "双方", "应当", "没有", "进行", "主张", "认为", "上述", "该项", "并未", "所称", "关于", "事实", "不符", "有关", "相关", "证据", "记录", "材料", "本案", "合同", "约定", "规定", "其中", "以及", "其他", "日期", "当日"]);

const bigrams = (t: string): Set<string> => {
  const out = new Set<string>();
  for (const run of t.match(/[一-龥]{2,}/g) ?? []) for (let i = 0; i + 2 <= run.length; i++) out.add(run.slice(i, i + 2));
  for (const w of KNOWN_STOP) out.delete(w);
  return out;
};
const shared = (a: Set<string>, b: string): number => [...bigrams(b)].filter((x) => a.has(x)).length;
/** 一段话里的具体日子：月、日两段。 */
const days = (t: string): string[] => [...new Set([...t.matchAll(/(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)].map((m) => `${Number(m[1])}-${Number(m[2])}`))];
const sentencesOf = (t: string): string[] => t.split(/(?<=[。；\n])/).map((x) => x.trim()).filter((x) => x.length >= 8);

/** 我方自己的材料：去掉对方的文书与证据、法院的通知，以及给出的那几份。 */
export const ownOnly = <T extends { filename: string; document_version_id?: string }>(all: readonly T[], exclude: ReadonlySet<string> = new Set()): T[] =>
  all.filter((m) => !THEIRS.test(typedName(m)) && !(m.document_version_id && exclude.has(m.document_version_id)));

/** 这件事我方自己有没有记录：同一天、说的又是同一件事（去掉套话后至少两处相同的词）。没有具体日子的不判。 */
export function ownRecordOf(claim: string, own: readonly OwnText[]): OwnRecord | null {
  const want = days(claim);
  if (want.length === 0) return null;
  const words = bigrams(claim);
  let best: { n: number; r: OwnRecord } | null = null;
  for (const m of own) {
    for (const line of m.content.split(/\n+/)) {
      const hit = days(line).filter((d) => want.includes(d));
      if (hit.length === 0) continue;
      for (const s of sentencesOf(line)) {
        if (!days(s).some((d) => want.includes(d))) continue;
        const n = shared(words, s);
        if (n >= 2 && (!best || n > best.n)) best = { n, r: { document_version_id: m.document_version_id ?? null, filename: m.filename, quote: s.slice(0, 160) } };
      }
    }
  }
  return best?.r ?? null;
}

const UNAWARE = /(?:不清楚|不知情|不知悉|不了解)/;
const DENY = /与[^。；，]{0,8}事实不符|不属实|并非事实/;
/** 我方的人自己承认过的话。 */
const ADMITTED = /(?:承认|坦承|自认|自述|口头(?:同意|答应|告知))/;
const UNIT = "(箱|件|个|次|吨|米|毫米|mm|公斤|kg)\\s*[/／每]\\s*(分钟|分|小时|时|天|日|班)";
const FAIL = /(?:未|没有?|尚未)(?:能)?(?:彻底|完全|根本)(?:修复|修好|解决|排除)/;
const WHOLE = /(?:完整|全部|连续)(?:的)?(?:微信|聊天|沟通|往来|通讯)(?:聊天)?(?:记录|过程|内容|经过)/;
/** 在转述、驳斥对方的话，不是我方自己说的。 */
const REPORTED = /(?:原告|被告|对方|申请人|被答辩人|起诉状|该函|函件|报告)[^。；]{0,30}(?:主张|认为|称|所称|载|提出)|(?:主张|所称|所谓)[^。；]{0,12}$/;

/**
 * 数字低于约定、对方和律师都没写过，或我方自己写“没修好”：不交复核人判断，直接必改。
 * 第 27 轮真实复验里，复核人把“律师确认过这件事属实”当成“律师要求写进正文”，17.5 因此留在成稿里。律师在争点页写过的数不算（由调用方并进 theirs）。
 */
const SURE_FIX = new Set(["own-below", "own-fail"]);

export function checkOwnRecord(docs: readonly AmountDoc[], theirs: string, materials: readonly OwnText[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  const files = docs.filter((d) => d.kind === "docx" && OUTBOUND.test(typedName(d)) && !INTERNAL.test(typedName(d)));
  if (files.length === 0) return out;
  const own = ownOnly(materials);
  const floor = new Map<string, number>();
  for (const m of materials)
    for (const x of m.content.matchAll(new RegExp(`(?:不低于|不少于|不小于|≥)\\s*(\\d+(?:\\.\\d+)?)\\s*${UNIT}`, "g"))) floor.set(`${x[2]}/${x[3]}`, Math.min(floor.get(`${x[2]}/${x[3]}`) ?? Infinity, Number(x[1])));
  // 聊天里说的数常常不带单位（“产能17.5”）：按约定那一句里的指标名认
  const named = new Map<string, { n: number; unit: string }>();
  for (const m of materials)
    for (const x of m.content.matchAll(new RegExp(`([一-龥]{2})(?:应|须|应当)?(?:不低于|不少于|不小于|≥)\\s*(\\d+(?:\\.\\d+)?)\\s*${UNIT}`, "g"))) {
      const was = named.get(x[1]!);
      if (!was || Number(x[2]) < was.n) named.set(x[1]!, { n: Number(x[2]), unit: `${x[3]}/${x[4]}` });
    }
  for (const d of files) {
    const say = (key: string, id: string, p: { where: string }, text: string, problem: string, fix: string, mark?: string): void => {
      if (!out.some((x) => x.key === `${key}|${d.filename}|${id}`)) out.push({ key: `${key}|${d.filename}|${id}`, filename: d.filename, where: p.where, text: text.trim().slice(0, 120), problem, fix, must: true, ...(SURE_FIX.has(key) ? {} : { judge: true }), regress: true, ...(mark ? { mark } : {}) });
    };
    for (const p of d.paragraphs ?? [])
      for (const s of sentencesOf(p.text)) {
        if (UNAWARE.test(s)) {
          const r = ownRecordOf(s, own);
          if (r)
            say(
              "own-unaware",
              days(s).join("、"),
              p,
              s,
              `这里说我方不清楚，我方自己的《${r.filename.slice(0, 40)}》却写着同一天的这件事：“${r.quote.slice(0, 90)}”。对方拿出来，或者我方自己交了这份证据，当庭就说不圆。`,
              "这件事我方有记录，不能写“不清楚”。律师在争点页定了“不知情”的，不自己改成承认或否认：正文删去“不清楚”，只写这件事为什么不影响我方结论；核对清单第一条写明哪份材料、哪句话，请律师重新定这一项。",
            );
        }
        if (DENY.test(s)) {
          const words = bigrams(s);
          const hit = own.flatMap((m) => sentencesOf(m.content).filter((x) => ADMITTED.test(x)).map((x) => ({ m, x, n: shared(words, x) }))).filter((h) => h.n >= 2).sort((a, b) => b.n - a.n)[0];
          if (hit)
            say(
              "own-admitted",
              `${hit.m.filename}|${s.slice(0, 12)}`,
              p,
              s,
              `这里写对方说的与事实不符，我方自己的《${hit.m.filename.slice(0, 40)}》里有我方人员承认过的话：“${hit.x.slice(0, 90)}”。`,
              "先看承认的是不是同一件事：是的，正文不写“与事实不符”，改成“……的主张不能成立”，理由放在这件事不产生对方想要的法律后果上（例如口头安排工作不等于书面同意外传代码），并在核对清单提醒律师这个人可能出庭作证；不是同一件事的不改。",
            );
        }
        if (/质证意见/.test(typedName(d))) continue; // 下面三项质证意见另有专门的核对
        for (const x of s.matchAll(new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*${UNIT}`, "g"))) {
          const f = floor.get(`${x[2]}/${x[3]}`);
          const before = s.slice(0, x.index);
          if (f === undefined || Number(x[1]) >= f || /(?:不低于|不少于|不小于|≥|约定)\s*$/.test(before) || REPORTED.test(before) || new RegExp(`(?<![\\d.])${x[1]!.replace(".", "\\.")}\\s*${UNIT}`).test(theirs)) continue;
          say("own-below", x[1]!, p, s, `正文主动写了“${x[0]}”，低于约定的 ${f}${x[2]}/${x[3]}，对方的材料里没有这个数，等于替对方证明没有达标。`, "正文删去这个数，只写哪天到场、做了什么、当时记为已修复、对方签了字；这个数写进核对清单，注明出自哪份记录，提醒律师提交这份记录时会同时带出来，由律师决定怎么解释。律师已经明确要写的不改；只是在事实清单里确认过这件事属实的，不算要求写进正文。", x[0]);
        }
        for (const [name, f] of named)
          for (const x of s.matchAll(new RegExp(`${name}(?:恢复至?|实测|平均|约|为|达|至|是|[：:]){0,3}\\s*(\\d+(?:\\.\\d+)?)(?![\\d.]|\\s*(?:[%％年月日个台号～~-]|${UNIT}))`, "g"))) {
            const v = Number(x[1]);
            // 数量级对不上的（“产能1”）不是在说这个指标
            if (v >= f.n || v < f.n / 3 || REPORTED.test(s.slice(0, x.index)) || new RegExp(`${name}[^。；]{0,6}(?<![\\d.])${x[1]!.replace(".", "\\.")}(?![\\d.])`).test(theirs)) continue;
            say("own-below", x[1]!, p, s, `正文写出了“${x[0]}”，低于约定的 ${f.n}${f.unit}，对方的材料里没有这个数，等于替对方证明没有达标。引的是我方自己的聊天原话，也一样。`, "正文删去这个数和带出它的那句原话，只写对我方有利、又有签字记录支持的部分；这句话写进核对清单，注明出自哪份记录，提醒律师对方手里可能有完整聊天。律师已经明确要写的不改；只是在事实清单里确认过这件事属实的，不算要求写进正文。", x[0]);
          }
        const fail = FAIL.exec(s);
        if (fail && !/[“‘][^”’]{0,20}$/.test(s.slice(0, fail.index)) && !REPORTED.test(s.slice(Math.max(0, fail.index - 40), fail.index)) && !/的主张|不予认可/.test(s.slice(fail.index, fail.index + 24)) && !theirs.includes(fail[0]))
          say("own-fail", fail[0], p, s, `“${fail[0]}”是我方自己写出来的，对方的材料里没有这句话。律师定的是只回应、不主动承认时，这句就是主动承认。`, "正文改成客观经过：哪天到场、做了什么、当场提出下一步怎么处理、哪天完成、完成后的实测值与签字人；“没修好”这句写进核对清单，注明出自我方哪份记录。律师已经明确要承认的不改；只是在事实清单里确认过这件事属实的，不算要求写进正文。");
      }
  }
  // 手里只有摘录，证据目录却说成完整的沟通过程
  const excerpt = own.find((m) => /摘录|节选/.test(typedName(m)) || /摘录|节选/.test(m.content.slice(0, 80)));
  if (excerpt)
    for (const d of docs.filter((x) => /证据目录|证据清单/.test(typedName(x)) || files.includes(x))) {
      const cells = [...(d.rows ?? []).flatMap((r) => r.cells.map((c) => ({ where: r.where, t: String(c ?? "") }))), ...(/质证意见/.test(typedName(d)) ? [] : (d.paragraphs ?? []).map((p) => ({ where: p.where, t: p.text })))];
      const at = cells.find((c) => {
        const m = WHOLE.exec(c.t);
        // 要对方交完整记录、说对方的截图不完整，都不是在称呼我方这份
        return m !== null && !/提交|提供|出示|导出|核对|调取|结合|未|不|缺|原告|对方|申请人|被答辩人/.test(c.t.slice(Math.max(0, m.index - 30), m.index).split(/[。；]/).at(-1)!);
      });
      if (at)
        out.push({
          key: `own-excerpt|${d.filename}`,
          filename: d.filename,
          where: at.where,
          text: at.t.trim().slice(0, 120),
          problem: `“${WHOLE.exec(at.t)![0]}”：我方手里的《${excerpt.filename.slice(0, 40)}》是摘录，不是全部。对方会要求当庭出示完整记录，里面对我方不利的话也会一起出来。`,
          fix: "改成“双方往来记录（节选）”，证明目的只写摘录里看得到的几件事；核对清单加一条：提交前导出完整记录，逐条看有没有对我方不利的话，写明是哪几句。",
          must: true,
          judge: true,
          regress: true,
        });
    }
  return out;
}

/**
 * 几条主张各自在我方材料里有没有同一天的记录（争点页、签发页、去掉“不知情”的建议都用它）。
 * exclude：对方的文书。只取写着这几个日子的材料，不把整个事项读进来。
 */
export function ownRecords(db: KernelDb, matterId: string, claims: readonly { id: string; text: string }[], exclude: ReadonlySet<string>): Map<string, OwnRecord> {
  const out = new Map<string, OwnRecord>();
  const dates = [...new Set(claims.flatMap((c) => days(c.text)))].slice(0, 60);
  if (dates.length === 0) return out;
  const like = dates.map((d) => `%${d.replace("-", "月")}日%`);
  const own = ownOnly(
    db.all<OwnText>(
      `SELECT d.document_version_id, d.filename, pt.content FROM document_versions d JOIN parse_versions pv ON pv.document_version_id = d.document_version_id JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id
        WHERE d.matter_id = ? AND d.quarantined_at IS NULL AND pv.created_at = (SELECT MAX(x.created_at) FROM parse_versions x WHERE x.document_version_id = d.document_version_id)
          AND (${like.map(() => "pt.content LIKE ?").join(" OR ")})`,
      [matterId, ...like],
    ),
    exclude,
  );
  for (const c of claims) {
    const r = ownRecordOf(c.text, own);
    if (r) out.set(c.id, r);
  }
  return out;
}

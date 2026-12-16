/**
 * 重复表述检查（第 61 批真实复测 m25-r4）：修改轮用 docx.edit_draft 改写一句后，原句没删干净，对外答辩书同一段里出现
 * “《劳动法》第二十五条第（二）项及《劳动合同法》第三十九条第（二）项规定，劳动者严重违反……可以解除劳动合同。《劳动法》第二十五条第（二）项规定，
 * 劳动者严重违反……可以解除劳动合同。”——交付前检查与回看都没有拦住。
 *
 * 判定：同一段内或相邻两段，两句话（去掉书名号内的法名、条款项编号、标点空白后）有 ≥ 20 字相同的连续文字，报回。
 * 书名号、条号、数字、法院与仲裁机构全称、案号先去掉：同一段两次引用同一部法律、分段计息的几行请求只差数字、首句与请求都写了一审法院与案号，
 * 都不算重复。只看正文段落，不看表格。纯函数。
 *
 * 并列各项（第 76 批真实回归 m08）：上诉请求“一、变更……判决第一项为：被上诉人于判决生效之日起十日内向上诉人支付货款……”
 * 与“二、变更上述民事判决第二项为：被上诉人于判决生效之日起十日内向上诉人支付逾期付款违约金……”共用一段固定说法，
 * 被当成“改写后原句没删干净”报回；模型为过检查连改三版，把规范的请求改成了“请求增加判付76,000元”。
 * 编号不同（一、/二、，（一）/（二），1./2.）的两项是并列的两件事，共用固定说法是格式本身：只有几乎整句相同
 * （公共部分占较短一句的 REPEAT_PARALLEL_SHARE 以上）才报。同一项里的两句、没有编号的正文照旧按 REPEAT_MIN。
 *
 * 备选写法与修改对象（第 76 批回放四轮真实 Word：剩下的 41 处报回里约 30 处是审查意见书的“首选修改：……”与下一段“可退让：……”）：
 * 审合同方法要求每条写“首选修改 / 可退让 / 建议底线”，这几种写法改的是同一条款，本来就大段相同（常常只差一个数字）。
 * 标签不同的两种写法之间不比；同一种写法里照旧比。“第3.5条修改为：”“第6.2款：”“第7项“备注”修改为：”这类修改对象、
 * “6.1 ”这类合同条号，与编号一样算并列各项。不同两项只比各自的首句：各项后面共用的但书（第6.2款与第6.4款都缀
 * “仅向甲方提供资料……不构成对本条陈述与保证的豁免。”）不算重复。
 */
export interface RepeatIssue {
  where: string;
  text: string;
}

export const REPEAT_MIN = 20;
/** 编号不同的两项：公共连续文字占较短一句的这个比例以上，才算重复。 */
export const REPEAT_PARALLEL_SHARE = 0.8;
export const REPEAT_FIX = "同一段（或相邻两段）里有一句话与前一句重复（改写后原句没删干净）：保留一句，删去重复的那句或合并成一句";

/** 去掉书名号内的名称、条款项编号与标点空白，留下比较用的文字。 */
export function repeatNorm(s: string): string {
  return s
    .replace(/《[^《》]{1,60}》/g, "")
    // 法院、仲裁机构的全称与案号也是名称（第 76 批第四轮重跑 m08：首句“不服江苏省苏州市虎丘区人民法院（2026）苏0505民初4417号民事判决”
    // 与上诉请求“一、变更江苏省苏州市虎丘区人民法院（2026）苏0505民初4417号民事判决第一项为……”被报重复，模型为过检查改写请求）
    .replace(/[\u4e00-\u9fa5]{0,12}(?:人民法院|仲裁委员会|人民检察院|劳动人事争议仲裁委员会)/g, "")
    .replace(/[（(]\d{4}[）)][\u4e00-\u9fa5\d]{1,14}?号/g, "")
    .replace(/第[一二三四五六七八九十百千零〇\d]+条(?:之[一二三四五六七八九十])?(?:第[一二三四五六七八九十\d]+款)?(?:第?[（(][一二三四五六七八九十\d]+[）)]项?)?/g, "")
    // 数字、金额、日期也去掉：分段计息的请求（“以510,000元为基数，自……计至……；”）与首部地址行只是数字或地址相同，不算重复（回放本批 42 份真实 Word 的误报）
    .replace(/[0-9０-９.,，%％]+/g, "")
    .replace(/[\s，。；：、“”‘’「」（）()《》,.;:!?！？—-]/g, "");
}

/** 两段文字最长的公共连续子串长度（动态规划，句子都不长）。 */
function longestCommon(a: string, b: string): number {
  if (!a || !b) return 0;
  let best = 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1]! + 1;
        if (cur[j]! > best) best = cur[j]!;
      }
    }
    prev = cur;
  }
  return best;
}

const sentencesOf = (t: string): string[] => t.split(/(?<=[。；！？])/).map((x) => x.trim()).filter(Boolean);

/** 句首的项目编号：“一、”“（一）”“1.”“1、”“第一，”“6.1 ”。 */
const ITEM_MARK = /^(?:[一二三四五六七八九十百]+、|[（(][一二三四五六七八九十\d]+[）)]|\d+[、.．](?!\d)|\d+(?:[.．]\d+)+\s|第[一二三四五六七八九十]+[，,、])/;
/** 句首的修改对象：“第3.5条修改为：”“第6.2款：”“第7项“备注”修改为：”“附件一表格第5项“交付标准”修改为：”。 */
const TARGET_MARK = /^(?:附件[一二三四五六七八九十\d]+[^，。；：:、]{0,8}?)?第[\d.．一二三四五六七八九十]+[条款项][^，。；：:、]{0,12}?[：:]/;
const TARGET_IN = /第[\d.．一二三四五六七八九十]+[条款项]/;
/** 句首的备选写法标签：“首选修改：”“首选修改第9.1条：”“可退让：”“建议底线（待客户决定）：”“备选：”“替代项：”。 */
const ALT_MARK = /^(首选|可退让|退让方案|(?:建议)?底线|备选|替代)[^，。；：:“”]{0,12}?[：:]/;
const altKind = (w: string): string => (w.endsWith("底线") ? "底线" : w === "退让方案" ? "可退让" : w);

interface Sent {
  raw: string;
  norm: string;
  /** 这句属于哪一项：句首有编号或修改对象取它，否则沿用同一段里前面最近的；没有为 undefined。 */
  item?: string | undefined;
  /** 这句属于哪一种备选写法（首选 / 可退让 / 底线 / 备选 / 替代），沿用同一段里前面最近的标签；没有为 undefined。 */
  alt?: string | undefined;
  /** 这句本身带着编号或修改对象（是这一项的首句）。 */
  lead?: boolean;
}

function sentsOf(text: string): Sent[] {
  let item: string | undefined;
  let alt: string | undefined;
  const out: Sent[] = [];
  for (const raw of sentencesOf(text)) {
    // 标签与编号可以叠着写：“首选修改：第3.5条修改为：”“（一）首选修改：”“可退让：（一）……”
    let rest = raw;
    let lead = false;
    for (let k = 0; k < 2; k++) {
      const a = ALT_MARK.exec(rest);
      if (a) {
        alt = altKind(a[1]!);
        const t = TARGET_IN.exec(a[0]);
        if (t) {
          item = t[0];
          lead = true;
        }
        rest = rest.slice(a[0].length).trimStart();
        continue;
      }
      const m = ITEM_MARK.exec(rest) ?? TARGET_MARK.exec(rest);
      if (!m) break;
      item = m[0].trim();
      lead = true;
      rest = rest.slice(m[0].length).trimStart();
    }
    out.push({ raw, norm: repeatNorm(raw), item, alt, lead });
  }
  return out.filter((s) => s.norm.length >= REPEAT_MIN);
}

function repeated(a: Sent, b: Sent): boolean {
  // 首选修改与可退让、底线是同一条款的几种写法，共用大段原文是格式本身
  if (a.alt !== undefined && b.alt !== undefined && a.alt !== b.alt) return false;
  const common = longestCommon(a.norm, b.norm);
  if (common < REPEAT_MIN) return false;
  if (a.item !== undefined && b.item !== undefined && a.item !== b.item) {
    // 两项各自的后续句相同（如第6.2款与第6.4款都缀“仅向甲方提供资料……不构成对本条陈述与保证的豁免。”）是并列条款共用的但书；
    // 照抄上一项看首句
    if (!a.lead || !b.lead) return false;
    return common >= REPEAT_PARALLEL_SHARE * Math.min(a.norm.length, b.norm.length);
  }
  return true;
}

const bigrams = (s: string): Set<string> => {
  const m = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) m.add(s.slice(i, i + 2));
  return m;
};
/** 两个分句的字面相近程度（二字组 Dice 系数，0～1）。 */
function alike(a: string, b: string): number {
  const x = bigrams(a);
  const y = bigrams(b);
  let c = 0;
  for (const t of x) if (y.has(t)) c++;
  return x.size + y.size === 0 ? 0 : (2 * c) / (x.size + y.size);
}
const samePrefix = (a: string, b: string): number => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
};
const sameSuffix = (a: string, b: string): number => samePrefix([...a].reverse().join(""), [...b].reverse().join(""));
const clausesOf = (t: string) => t.split(/[，；。！？：]/).map((x) => ({ raw: x.trim(), norm: repeatNorm(x).replace(/^(?:但是?|而且?|且|并且?|故|因此|同时|据此)/, "") }));

/**
 * 换了几个字的重复（V55 m07）：修改轮往同一段补写意见点到的话，前面已有的同一句没有删——
 * “已付款总额与是否按约付清到期验收款属于不同事实……；已付款总额与是否按约履行到期付款义务属于不同事实”；
 * 或另起一段把上一段说过的几点又说一遍。逐字相同不到 20 字，上面那项查不出来。
 * - 同一段：两个分句开头六字以上、结尾四字以上相同，整体相近；带数字的不比（分段计息、几种口径并列本来就长得像）。
 * - 相邻两段：至少两个分句在下一段里各有相近的一句。
 * 用 81 份真实成果量过：命中 2 处都是真重复，没有误报。
 */
function reworded(paras: readonly { where: string; text: string }[]): RepeatIssue[] {
  const out: RepeatIssue[] = [];
  // 合同条款与改法（首选、可退让、底线；第X条修改为）本来就成对用同一套说法，不是改写后没删干净
  const cs = paras.map((p) => (/修改为|首选|可退让|底线|甲方|乙方|丙方/.test(p.text) ? [] : clausesOf(p.text)));
  for (let i = 0; i < paras.length; i++) {
    const here = cs[i]!.filter((c) => c.norm.length >= 16 && !/\d/.test(c.raw));
    let hit: string | null = null;
    for (let a = 0; a < here.length && !hit; a++)
      for (let b = a + 1; b < here.length && !hit; b++) {
        const [x, y] = [here[a]!.norm, here[b]!.norm];
        if (samePrefix(x, y) >= 6 && sameSuffix(x, y) >= 4 && alike(x, y) >= 0.6) hit = here[b]!.raw;
      }
    if (hit) out.push({ where: paras[i]!.where, text: hit.slice(0, 60) });
    const mine = cs[i]!.filter((c) => c.norm.length >= 12);
    const next = (cs[i + 1] ?? []).filter((c) => c.norm.length >= 12);
    const same = mine.filter((c) => next.some((d) => alike(c.norm, d.norm) >= 0.7));
    if (same.length >= 2) out.push({ where: `${paras[i]!.where}与下一段`, text: same[0]!.raw.slice(0, 60) });
  }
  return out;
}

export function repeatIssues(paras: readonly { where: string; text: string }[]): RepeatIssue[] {
  const out: RepeatIssue[] = [];
  const sents = paras.map((p) => sentsOf(p.text));
  for (let pi = 0; pi < paras.length; pi++) {
    const here = sents[pi]!;
    const pool = [...here.map((s, k) => ({ s, k, same: true })), ...(sents[pi + 1] ?? []).map((s, k) => ({ s, k, same: false }))];
    let hit = false;
    for (let a = 0; a < here.length && !hit; a++) {
      for (const b of pool) {
        if (b.same && b.k <= a) continue;
        if (repeated(here[a]!, b.s)) {
          out.push({ where: b.same ? paras[pi]!.where : `${paras[pi]!.where}与下一段`, text: b.s.raw.slice(0, 60) });
          hit = true;
          break;
        }
      }
    }
    if (out.length >= 6) break;
  }
  for (const r of reworded(paras)) if (out.length < 6 && !out.some((x) => x.where === r.where)) out.push(r);
  return out;
}

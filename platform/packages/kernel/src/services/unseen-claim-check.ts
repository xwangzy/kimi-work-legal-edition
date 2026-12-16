/**
 * 没看过全文的文件，不能断言它“没有写”什么（V55 四视角评审 L-1）。
 *
 * 真实成果：对方只给了证据清单和摘录，质证意见却写“该函……也未说明 115,800 元的计价基数、减价比例”，函的原文写着“整机价款 386,000 元减价 30%”，
 * 而且我方早已签收。当庭会被直接反驳。
 *
 * 做法：质证意见里某一组证据写了“该函 / 该报告 / 该合同……未说明、未载明……”，而给 AI 的材料里没有这份文件的正文（只有证据清单、起诉状里提到它），
 * 就报出来交复核人判断。事项里其实有这份文件、只是没勾进这次任务的，另外说明——律师勾上重做比改措辞更要紧。
 * 纯函数；宁可漏报不误报。
 */
import type { AmountDoc } from "./amount-check.ts";
import type { CrossIssue } from "./cross-deliverable-check.ts";
import { typedName } from "./doc-type.ts";

const GROUP = /^证据\s*(?:[一二三四五六七八九十]{1,3}|\d{1,3})(?=[\s《（(：:、.．]|[^\d一二三四五六七八九十])/;
/** “该函既……也未说明计价基数”：主语是那份文件本身。说原告、起诉状“未说明”的不算。 */
const DENIES = /(?:该|此|上述|这份|前述)(?:份)?(?:质量|异议|律师|催告|检测|检验|鉴定|外协|加工|采购|书面)?(?:函件?|报告|合同|协议|通知书?|凭证|文件|证明)[^。；]{0,70}?(?:未|没有|并无)(?:能)?(?:写明|说明|载明|列明|注明|记载|明确|标明|附有?|提及)([^。；，]{2,40})/;
/** 已经把话说窄的：从摘录看、以全文为准。 */
const NARROWED = /摘录|节录|清单(?:所|中)?(?:载|列|显示)|以(?:完整|全文|原件)[^。；]{0,8}为准|未(?:见|提供|提交)(?:完整|全文)/;
/** 起诉状、证据清单、我方自己写的东西里提到这份文件，不等于看过它的正文。 */
const SECONDARY = /证据(?:清单|目录|摘录|材料)|起诉状|答辩|上诉状|申请书|代理词|备忘|访谈|聊天|微信/;

export interface SeenMaterial {
  filename: string;
  content: string;
  /** 勾进了这次任务（没勾任何材料时全部可读，都算勾了）。 */
  selected: boolean;
}

/** 标题里最能认出这份文件的几个字：去掉书名号、编号、日期和套话。 */
function titleCore(head: string): string[] {
  const quoted = [...head.matchAll(/《([^》]{3,60})》/g)].map((m) => m[1]!);
  const raw = quoted.length > 0 ? quoted : [head.replace(GROUP, "").replace(/^[\s：:、.．]+/, "").split(/[（(，,；;及和与]/)[0]!];
  return raw.map((x) => x.replace(/[\s（）()]/g, "").replace(/^关于/, "").replace(/的(?=函$|通知$|报告$)/, "")).filter((x) => x.length >= 3);
}

/** 这份材料是不是那份文件的正文：文件名或首部与证据标题有足够长的共同文字，且种类一致。 */
function isBodyOf(m: SeenMaterial, titles: readonly string[]): boolean {
  if (SECONDARY.test(typedName(m))) return false;
  const hay = `${m.filename}\n${m.content.slice(0, 200)}`.replace(/[\s（）()《》]/g, "");
  return titles.some((t) => {
    const kind = /(函|报告|合同|协议|通知书?|凭证|发票|记录|确认单|验收单)/.exec(t.slice(-6))?.[1];
    if (kind && !hay.includes(kind)) return false;
    const body = kind ? t.replace(kind, "") : t;
    for (let i = 0; i + 2 <= body.length; i++) if (hay.includes(body.slice(i, i + Math.min(4, body.length)))) return true;
    // “关于……质量问题的函”与“质量异议函”：种类一致、又共有“质量”这样的关键词
    return ["质量", "减价", "催款", "催告", "解除", "检测", "加工", "外协", "买卖", "验收"].some((w) => t.includes(w) && hay.includes(w));
  });
}

export function checkUnseenClaims(docs: readonly AmountDoc[], materials: readonly SeenMaterial[]): CrossIssue[] {
  const d = docs.find((x) => x.kind === "docx" && /质证意见/.test(typedName(x)));
  if (!d) return [];
  const out: CrossIssue[] = [];
  let title: string[] = [];
  let label = "";
  for (const p of d.paragraphs ?? []) {
    const head = [p.where.replace(/\s*第\s*\d+\s*段$/, "").trim(), p.text.trim()].find((t) => GROUP.test(t) && t.length <= 120);
    if (head) {
      title = titleCore(head);
      label = GROUP.exec(head)![0].replace(/\s/g, "");
    }
    if (title.length === 0) continue;
    for (const s of p.text.split(/(?<=[。；])/)) {
      const m = DENIES.exec(s);
      if (!m || NARROWED.test(s)) continue;
      const bodies = materials.filter((x) => isBodyOf(x, title));
      if (bodies.some((x) => x.selected)) continue;
      const there = bodies.length > 0;
      if (out.some((x) => x.where === label)) continue;
      out.push({
        key: `unseen-claim|${label}`,
        filename: d.filename,
        where: label,
        text: s.trim().slice(0, 160),
        problem: there
          ? `正文断言这份文件没有写“${m[1]}”，但它的全文没有勾进这次任务——事项材料里有一份同类文件，AI 没有读过。`
          : `正文断言这份文件没有写“${m[1]}”，但材料里没有它的全文，只有清单、起诉状里的摘录。原件里要是写了，当庭会被直接反驳。`,
        fix: "删掉这句，或只说摘录里看得到的（“从原告提交的摘录看，未见……，以原件为准”）；核对清单里加一条：先向委托人要这份文件的全文（我方签收过的手里应当有），看过再定怎么质证。",
        must: true,
        judge: true,
        regress: true,
      });
    }
  }
  return out;
}

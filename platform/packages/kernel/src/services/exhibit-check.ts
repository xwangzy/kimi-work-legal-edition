/**
 * 证据目录逐项对材料（V55，D-477）。
 *
 * 独立出题的第七张卡：复核要求把“学历核查材料”写具体，修改轮就写出一份“2026年8月31日投标预审学信网查询记录”——十份材料里没有这份东西，
 * 是从核查报告的一句叙述推出来的；接着另一条意见不许目录写“待补”，修改轮只删了这三个字。两条都判“已落实”，递出去仲裁庭要副本就拿不出来。
 * 同一张卡还把能证明对方工龄的社保记录当我方证据列了进去，正文同一句又要对方自己拿社保来证明，没有请律师定交不交。
 *
 * 有没有、帮谁由 AI 判断；目录里有这几个字、材料里有这句原话，由程序核。纯函数。
 */
import type { CrossIssue } from "./cross-deliverable-check.ts";
import { MAIN_OUTBOUND } from "./lawyer-ban-check.ts";
import { heldIn } from "./rewrite-check.ts";

type Doc = { filename: string; text: string };
const flat = (t: string): string => t.replace(/[\s“”"'‘’《》｜|]/g, "");
const isCatalog = (f: string): boolean => /证据(?:目录|清单)/.test(f) && !/复核意见|草稿-/.test(f);
const isList = (f: string): boolean => /(?<!证据)清单/.test(f) && !isCatalog(f) && !/复核意见|草稿-/.test(f);
export const EXHIBIT_ABSENT = "exhibit-absent|all";

export function exhibitCheckMessages(p: { docs: readonly Doc[]; materials: readonly Doc[] }): { role: "system" | "user"; content: string }[] | null {
  const catalogs = p.docs.filter((d) => isCatalog(d.filename));
  if (catalogs.length === 0 || p.materials.length === 0) return null;
  const main = p.docs.filter((d) => MAIN_OUTBOUND(d.filename));
  const lists = p.docs.filter((d) => isList(d.filename));
  return [
    {
      role: "system",
      content: [
        "你是本所的复核律师，只做一件事：证据目录要交给对方和裁判机构，逐项到案卷材料里核。别的问题一概不提。",
        "第一步，每一份证据都要在案卷里找到它本身。目录一行写了几份的，拆开一份一份核。案卷里有它的原文、复印件、摘录、表格、导出内容的，算“有”；案卷里没有装进来，但有文件写明我方已经拿到、存在哪里的（录像已导出存在某处、实物在某处、系统里的原始记录），算“另存”。案卷里只是别的文件说到有这么一件事、看不出我方拿到过这份东西的，算“只被提到”；哪儿都没有的，算“没有”。名称、日期与案卷里那一份对不上的，也算“只被提到”。",
        "第二步，有的证据两头起作用：既证明我方一点，又证明对方正要证明、正文却说该由对方举证的另一点（工龄、出勤、已经告知）；或者里面有一句与正文说法相反。正文写着某件事该由对方拿某种材料来证明，而目录里正好有这种材料的，一定列。核对清单里已经写明“这一份交不交请律师定”的，不列；清单只写了有这个风险、没说到交不交的，照列。劳动合同、解除通知书、对方的申请书这类对方手里也有、非交不可的，不列；只对我方略有不利的，不列。",
        "第三步，目录里的函件自己写着“附某某报告”，那份附件没有列进目录、内容对我方不利的，列出来：对方会要那份附件。核对清单里已经提醒过的，不列。",
        "输出，每条一行，用竖线隔开：",
        "第一步，每一份都要答：有｜目录里的名称（一字不差抄）｜材料文件名　或　另存｜目录里的名称｜哪份文件写明存在哪里　或　只被提到｜目录里的名称｜在哪份材料里被怎么提到　或　没有｜目录里的名称｜无",
        "第二步：两头｜目录里的名称｜材料里替对方证明的原句（一字不差抄 8～80 字）｜交了会证明对方哪一点",
        "第三步：附件｜目录里的名称｜函件里写着随附的原句（一字不差抄）｜附件里哪句话对我方不利",
        "只输出这些行。",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        "=== 证据目录（最新版） ===",
        ...catalogs.map((d) => `--- 《${d.filename}》 ---\n${d.text.slice(0, 20_000)}`),
        "",
        "=== 正文（最新版） ===",
        ...main.map((d) => `--- 《${d.filename}》 ---\n${d.text.slice(0, 30_000)}`),
        "",
        "=== 给律师的核对清单（对方看不到） ===",
        ...lists.map((d) => `--- 《${d.filename}》 ---\n${d.text.slice(0, 24_000)}`),
        "",
        "=== 案卷材料 ===",
        ...p.materials.map((m) => `--- 《${m.filename}》 ---\n${m.text.slice(0, 16_000)}`),
      ].join("\n"),
    },
  ];
}

export function parseExhibitCheck(text: string, docs: readonly Doc[], materials: readonly Doc[]): CrossIssue[] {
  const catalogs = docs.filter((d) => isCatalog(d.filename));
  if (!catalogs[0]) return [];
  const list = docs.find((d) => isList(d.filename));
  // 内部说明不交出去，里面的话不能当成“这份证据里写着”
  const given = materials.filter((m) => !/内部说明|内部情况|致法务|供法务/.test(m.filename));
  const inMaterials = (q: string): boolean => flat(q).length >= 6 && given.some((m) => flat(m.text).includes(flat(q)) || m.text.split(/\n+/).some((x) => heldIn(q, x) >= 0.9));
  const absent: { name: string; why: string; file: string }[] = [];
  const edge: { name: string; said: string; why: string }[] = [];
  const annex: { name: string; said: string; why: string }[] = [];
  let answered = 0;
  for (const line of text.split(/\n+/)) {
    const c = line.split(/[｜|]/).map((x) => x.trim()).filter((x, i, l) => !(x === "" && (i === 0 || i === l.length - 1)));
    const name = (c[1] ?? "").replace(/^[“"]|[”"]$/g, "").slice(0, 80);
    const at = catalogs.find((d) => flat(name).length >= 2 && flat(d.text).includes(flat(name)));
    if (!at) continue;
    if (c[0] === "有" || c[0] === "另存") answered++;
    else if (c[0] === "只被提到" || c[0] === "没有") {
      answered++;
      // 材料文件名就叫这个的，不算没有
      if (!materials.some((m) => flat(m.filename).includes(flat(name)) || heldIn(name, m.filename) >= 0.85) && !absent.some((x) => x.name === name)) absent.push({ name, why: c[0] === "没有" ? "案卷里没有" : (c[2] ?? "只被别的文件提到").slice(0, 100), file: at.filename });
    } else if ((c[0] === "两头" || c[0] === "附件") && c.length >= 4 && inMaterials(c[2]!)) (c[0] === "两头" ? edge : annex).push({ name, said: c[2]!.slice(0, 80), why: c[3]!.slice(0, 160) });
  }
  if (answered === 0) throw new Error("没有逐项回答");
  const out: CrossIssue[] = [];
  if (absent.length > 0)
    out.push({
      key: EXHIBIT_ABSENT,
      filename: absent[0]!.file,
      where: "证据目录",
      text: absent[0]!.name,
      problem: `证据目录列了案卷里找不到的证据：${absent.slice(0, 5).map((x) => `“${x.name}”（${x.why}）`).join("；")}。递出去以后要副本，拿不出来。`,
      fix: "把这几份从证据目录里撤下，不是改个名字、也不是只删“待补”几个字；正文里引它的编号一并去掉，后面的编号跟着改。核对清单写明：案卷里没有见过这一份，是从哪份文件的哪句话知道的，找谁取，拿到看过内容再请律师定交不交。",
      must: true,
      regress: true,
    });
  if (edge.length > 0)
    out.push({
      key: "exhibit-edge|all",
      filename: (list ?? catalogs[0]).filename,
      where: "需要律师决定的事",
      text: edge[0]!.name,
      problem: `列进证据目录的材料同时替对方证明了一点，清单没有请律师定交不交：${edge.slice(0, 3).map((x) => `“${x.name}”里写着“${x.said}”，${x.why}`).join("；")}${edge.length > 3 ? `；还有${edge.slice(3, 8).map((x) => `“${x.name}”（“${x.said.slice(0, 30)}”）`).join("、")}` : ""}`,
      fix: "在清单“需要决定的事”里逐份写（点到的每一份都写）：交了证明我方哪一点、替对方证明哪一点，不交会怎样，请律师定。目录先不动。正文里说这件事该由对方举证、同一句却引着这份证据编号的，把那处编号去掉。不得因此说没有这份材料。",
      must: true,
      judge: true,
    });
  if (annex.length > 0)
    out.push({
      key: "exhibit-annex|all",
      filename: (list ?? catalogs[0]).filename,
      where: "证据目录",
      text: annex[0]!.name,
      problem: `列进目录的函件写着随附别的文件，对方会要那份附件，清单没有提醒：${annex.slice(0, 3).map((x) => `“${x.name}”写着“${x.said}”，${x.why}`).join("；")}`,
      fix: "清单里写明：交这份函件，对方多半会要附件；附件里哪句话与正文、与我方别的材料对不上；被要求出示时怎么如实回答。只写清单。",
      must: true,
      judge: true,
    });
  return out;
}

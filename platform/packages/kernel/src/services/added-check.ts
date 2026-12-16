/**
 * 修改轮新写进去的句子，单独过一遍（V55，D-476）。
 *
 * 独立出题的第六张卡：复核要求补一句“应当按解除前十二个月的平均工资看”，律师这句话讲的是赔偿金，却挂在加班工资那一项下面；
 * 修改轮把它补进加班一段，紧接着的下半句写的是“合同约定以基本工资 5,000 元为基数”——前后相抵，还把基数往高里说。
 * 回看只核“写到了没有”，判“已落实”。复核推着写进去的话，和起草时写的话一样要有人看一眼对我方有没有害处。
 *
 * 有没有害处由 AI 判断；句子是不是这一轮新加的、还在不在最新版里，由程序核。纯函数。
 */
import type { CrossIssue } from "./cross-deliverable-check.ts";
import type { LawyerOrder } from "./lawyer-order-check.ts";
import { MAIN_OUTBOUND } from "./lawyer-ban-check.ts";
import { heldIn, lostSentences } from "./rewrite-check.ts";

type Doc = { filename: string; text: string };
export interface Added {
  filename: string;
  text: string;
}
const ADDED_MAX = 40;
const flat = (t: string): string => t.replace(/[\s“”"'‘’｜|]/g, "");

/** after 里有、before 里找不到九成的句子：新写的，或改得和原来不一样了的。 */
export const addedSentences = (before: readonly string[], after: readonly string[]): string[] => lostSentences(after, before, 0.9).lost;

export function addedCheckMessages(p: { added: readonly Added[]; docs: readonly Doc[]; orders: readonly LawyerOrder[]; stance: string }): { role: "system" | "user"; content: string }[] | null {
  const docs = p.docs.filter((d) => MAIN_OUTBOUND(d.filename));
  if (p.added.length === 0 || docs.length === 0) return null;
  return [
    {
      role: "system",
      content: [
        `你是本所的复核律师，我方是${p.stance || "委托人"}。这份对外文书刚按复核意见改过一轮，下面列出的是这一轮新写进去或改动过的句子。只看这些句子，逐句问四件事：`,
        "1. 和同一段、同一项请求的其他话相抵吗？例如前半句说基数按十二个月平均工资，后半句说按合同约定的基本工资。",
        "2. 说错了对象吗？讲赔偿金的话写进了加班工资那一段，讲甲请求的理由用到了乙请求上。",
        "3. 对我方有害吗？承认了律师没让承认的事，把对方没提的弱点说了出来，把我方要付的数往高里说，替对方补了理由。",
        "4. 读得通吗？补的时候把原来的句子改坏了，主语宾语对不上。",
        "律师交代里明确让写的内容，不因为对我方不利就列；但它与上下句相抵、说错对象的，照列，并写明请律师定。换个说法更好的、只是语气问题的，不列。",
        "输出：有问题的每句一行，用竖线隔开四栏——句子序号｜有问题的原话（一字不差抄一段，8～80 字）｜问题（一两句话，写明和哪一句相抵或害处在哪）｜怎么改（删掉、挪到哪一段或改成什么；不添新事实）。一句都没有，只输出：无。",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        "=== 这一轮新写进去或改动过的句子 ===",
        ...p.added.slice(0, ADDED_MAX).map((a, i) => `${i + 1}. ${a.text.slice(0, 400)}`),
        "",
        ...(p.orders.length > 0 ? ["=== 律师的交代 ===", ...p.orders.map((o) => `- ${o.at ? `${o.at.slice(0, 80)} → ` : ""}${o.text.slice(0, 500)}`), ""] : []),
        "=== 对外文书正文（最新版） ===",
        ...docs.map((d) => `--- 《${d.filename}》 ---\n${d.text.slice(0, 60_000)}`),
      ].join("\n"),
    },
  ];
}

export const addedKey = (said: string): string => `added-bad|${flat(said).slice(0, 60)}`;
/** 指出过的那句话还一字不动地在文书里。 */
export const addedStill = (key: string, docs: readonly Doc[]): boolean => docs.some((d) => MAIN_OUTBOUND(d.filename) && flat(d.text).includes(key.slice("added-bad|".length)));

/** 只收这一轮新写的、最新版里找得到原话的。 */
export function parseAddedCheck(text: string, added: readonly Added[], docs: readonly Doc[]): CrossIssue[] {
  const out: CrossIssue[] = [];
  for (const line of text.split(/\n+/)) {
    const c = line.split(/[｜|]/).map((x) => x.trim()).filter((x, i, l) => !(x === "" && (i === 0 || i === l.length - 1)));
    if (c.length < 4) continue;
    const a = added[Number(/\d+/.exec(c[0]!)?.[0] ?? 0) - 1];
    const said = c[1]!.replace(/^[“"]|[”"]$/g, "");
    if (!a || flat(said).length < 8 || heldIn(said, a.text) < 0.85) continue;
    const key = addedKey(said);
    if (!addedStill(key, docs) || out.some((x) => x.key === key) || out.length >= 5) continue;
    out.push({
      key,
      filename: a.filename,
      where: "正文（这一轮新写的）",
      text: said.slice(0, 100),
      problem: `修改时新写的这一句有问题：“${said.slice(0, 80)}”。${c[2]!.slice(0, 200)}`,
      fix: `${c[3]!.slice(0, 200)}（只动这一句，不再引出新的说法；这句话来自律师的交代而与上下文相抵的，先删，在答复里写明律师是在哪一项写的、为什么没放进去，请律师定）`,
      must: true,
      regress: true,
    });
  }
  return out;
}

/** 复核点名要删的原话里就有律师的这条交代：一轮叫删、下一轮叫补只会来回改（第十、十一张新案各出现一次）。 */
export const toldToDrop = (asked: string, findings: readonly { problem: string; fix: string; must: boolean }[]): boolean =>
  findings.some((f) => f.must && /删(?:除|掉|去)|去掉|撤回/.test(f.fix) && [...f.problem.matchAll(/“([^”]{6,200})”/g)].some((m) => heldIn(asked, m[1]!) >= 0.6));

/** 律师的这条交代，是不是刚因为与上下文相抵被拿掉的那一句。 */
export const pulledOut = (asked: string, keys: readonly string[]): boolean => keys.some((k) => heldIn(asked, k.slice("added-bad|".length)) >= 0.5 || heldIn(k.slice("added-bad|".length), asked) >= 0.6);

/**
 * 律师要求正文写的话，逐条对到正文哪一句（V55，D-472）。
 *
 * 律师在争点页逐项写了怎么答：“对方只引了第一款，第二款规定……；再讲采购岗位对诚信的要求高、持续时间长”。
 * 独立出题的第四张卡里漏了六处，其中“处罚过重”一项单独就能推翻解除；当时的做法是请 AI 自己报“缺哪句”，它一处也没报。
 * 所以改成先列清单、逐条填“正文哪一句写到了”：填不出来的、填了而正文里找不到那句的，都算没写到。
 * 清单在复核时定下来，修改之后拿同一张清单再对一遍——修改时丢掉的也看得出来。补不上的告诉律师。
 *
 * 写没写到由 AI 判断，原句在不在正文由程序核。纯函数。
 */
import type { CrossIssue } from "./cross-deliverable-check.ts";
import { heldIn } from "./rewrite-check.ts";
import { MAIN_OUTBOUND } from "./lawyer-ban-check.ts";

export interface LawyerOrder {
  at: string | null;
  text: string;
}

export interface OrderItem {
  /** 属于第几项交代（从 1 起）。 */
  order: number;
  /** 律师原话里要求写的那一层。 */
  asked: string;
}

export interface OrderVerdict extends OrderItem {
  /** 律师说的是“可以讲”：没写不算漏，但要告诉律师。 */
  optional?: boolean;
  met: boolean;
  /** 差什么、补在哪里。 */
  gap: string;
}

type Msg = { role: "system" | "user"; content: string };
type Doc = { filename: string; text: string };
const ITEMS_MAX = 80;
export const ORDER_UNANSWERED = "这一次没有核对到";
const flat = (t: string): string => t.replace(/[\s“”"'‘’｜|]/g, "");
const bare = (t: string): string => t.trim().replace(/^[“"'‘]+|[”"'’]+$/g, "");

const JUDGE = [
  "怎么判：意思到了就算写到，措辞不必相同；但具体内容不能少——律师点了条款号、日期、数额、人员、渠道，或者把理由分了几层的，少了会让裁判的人少听到一个理由、一个事实或一处保留，就是“没写全”；理由、事实都在，只差一个重复说明的数字、一句套话（“由仲裁庭核定”“不是对方说的几天”）或措辞更重一点，算“写到了”。只是沾边、只有结论没有律师要的那个理由的，是“没写全”。正文是对方主张的转述、不是我方说的，不算写到。",
  "先看这句话说的是哪一笔钱、哪一项请求，再去讲那件事的段落里找：律师可能把讲赔偿金的话写在了加班工资那一项下面。补进去会与同一段别的话相抵的（一句说按平均工资、一句说按合同约定），不列“没写”，按“冲突”另起一行。",
  "正文原句：从文书里一字不差抄一段，10～80 字；写不出原句的，就是没写到。证据目录、核对清单里写了而正文没写的，不算写到。",
];

/** 复核时：列清单并逐条对照。没有交代或没有对外正文时返回 null。 */
export function orderCheckMessages(p: { orders: readonly LawyerOrder[]; docs: readonly Doc[] }): Msg[] | null {
  const docs = p.docs.filter((d) => MAIN_OUTBOUND(d.filename));
  if (p.orders.length === 0 || docs.length === 0) return null;
  return [
    {
      role: "system",
      content: [
        "你是本所的复核律师，只做一件事：律师已经逐项交代了正文怎么答，你把这些交代拆成一条一条，逐条到正文里找写到没有。别的问题一概不提。",
        "第一步，拆：每一项交代里，律师要正文说出来的每一层各列一条——反驳对方的哪句话、用哪一条款、哪个日期或数额、哪几层理由、保留什么意见、附带说明（“不代表认可应付”）。“讲清……”“写明……”“指出……”“再讲……”后面的每一层单独一条，一项交代常常有三五条，不要合并，不要跳过，也不要只挑你认为重要的。交代给起草人的格式要求（列算式、写税前、先不写付款日期）同样算。",
        "不列的：律师说不写、只供内部、放到清单里的；律师说“不必展开”“不用多写”的；单纯的表态“认可”“不认可”，正文对这一项已经表了态的。",
        "第二步，对：每一条填正文哪一句写到了。",
        ...JUDGE,
        "输出：每条一行，用竖线隔开五栏——第几项交代｜律师要求写的话（从交代里一字不差抄，6～80 字）｜写到了 或 没写全 或 没写｜正文原句（没有的填“无”）｜差什么、补在哪一段、怎么写（写到了填“无”；要补的内容只用律师交代里有的，不添新事实）。只输出这些行。",
        "律师两处交代互相对不上的（一处让写、另一处不让写），另起一行：冲突｜第一处原话｜第二处原话｜正文现在是怎么处理的。",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        "=== 律师的交代 ===",
        ...p.orders.map((o, i) => `${i + 1}. ${o.at ? `对方主张“${o.at.slice(0, 120)}”→ ` : "本案指示："}${o.text.slice(0, 900)}`),
        "",
        "=== 对外文书正文（最新版） ===",
        ...docs.map((d) => `--- 《${d.filename}》 ---\n${d.text.slice(0, 60_000)}`),
      ].join("\n"),
    },
  ];
}

/** 修改之后：拿定下来的清单逐条再对一遍。 */
export function orderRecheckMessages(p: { items: readonly OrderItem[]; orders: readonly LawyerOrder[]; docs: readonly Doc[] }): Msg[] | null {
  const docs = p.docs.filter((d) => MAIN_OUTBOUND(d.filename));
  if (p.items.length === 0 || docs.length === 0) return null;
  return [
    {
      role: "system",
      content: [
        "你是本所的复核律师，只做一件事：下面是律师要求正文写到的清单，文书刚改过一版，逐条到最新版正文里找写到没有。清单里每一条都要答，不要跳过，不要新增。",
        ...JUDGE,
        "输出：每条一行，用竖线隔开四栏——清单序号｜写到了 或 没写全 或 没写｜正文原句（没有的填“无”）｜差什么（写到了填“无”）。只输出这些行。",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        "=== 清单 ===",
        ...p.items.map((it, i) => `${i + 1}. ${p.orders[it.order - 1]?.at ? `（回应“${p.orders[it.order - 1]!.at!.slice(0, 60)}”）` : ""}${it.asked}`),
        "",
        "=== 对外文书正文（最新版） ===",
        ...docs.map((d) => `--- 《${d.filename}》 ---\n${d.text.slice(0, 60_000)}`),
      ].join("\n"),
    },
  ];
}

/** 说写到了：原句要真在正文里（抄漏一两个字的放过，按段比相邻两字）。 */
function quoted(said: string, docs: readonly Doc[]): boolean {
  const q = flat(bare(said));
  if (q.length < 6) return false;
  return docs.some((d) => MAIN_OUTBOUND(d.filename) && (flat(d.text).includes(q) || d.text.split(/\n+/).some((p) => heldIn(q, p) >= 0.85)));
}

/** 律师点名要写的依据（录像、笔录、病历……），整份正文一个字没提：标了“写到了”也不算（第 39 轮新案：通篇没提录像，第一遍却判成写到了）。 */
const PROOF: readonly [RegExp, RegExp][] = [
  [/录像|监控|视频/, /录像|监控|视频/],
  [/笔录|谈话记录/, /笔录|谈话记录/],
  [/病历|诊断/, /病历|诊断/],
  [/证人/, /证人|证言/],
  [/票据|发票|收据/, /票据|发票|收据/],
  [/邮件/, /邮件/],
];
function unnamed(asked: string, docs: readonly Doc[]): string {
  const all = docs.filter((d) => MAIN_OUTBOUND(d.filename)).map((d) => d.text).join("\n");
  return PROOF.filter(([a, b]) => a.test(asked) && !b.test(all)).map(([a]) => a.exec(asked)![0]).join("、");
}

/** “可以作为补充理由讲”：写不写由起草的人定，没写要说一声。 */
const OPTIONAL = /可以(?:作为|一并|另外|顺带)?[^，。；]{0,8}(?:写|讲|提|引)/;
const isOptional = (asked: string, src: string): boolean => OPTIONAL.test(asked) || src.split(/(?<=[。；\n])/).some((s) => OPTIONAL.test(s) && flat(s).includes(flat(asked)));

/** 只管体例与语气的交代（“按请求逐项回应”“语气平实”）：正文里没有一句话能对应，逐句核只会误报（第八张新案）。 */
const FORM = /^法条只[引写]|^(?:法条)?[^，。；]{0,6}拿不准的[^，。；]{0,6}(?:不|别)[^，。；]{0,4}(?:写|引)|^(?:答辩书|文书|正文)?[^，。；]{0,8}(?:逐项|逐条|分项)(?:回应|答辩|写)$|^(?:语气|文风|措辞|篇幅|行文)[^，。；]{0,10}$/;

const DONE = /^(?:已)?写到了?$/;
const STATE = /^(?:(?:已)?写到了?|没写全|没写|未写全|未写)$/;
const gapOf = (state: string, gap: string): string => (DONE.test(state) ? "标了“写到了”，但正文里找不到它引的那一句" : /^无?$/.test(bare(gap)) ? "正文没有写" : gap.slice(0, 220));

/** 解析清单：要求写的话在律师原话里找得到才收。 */
export function parseOrderCheck(text: string, orders: readonly LawyerOrder[], docs: readonly Doc[]): { items: OrderVerdict[]; clashes: { a: string; b: string; now: string }[] } {
  const items: OrderVerdict[] = [];
  const clashes: { a: string; b: string; now: string }[] = [];
  const all = flat(orders.map((o) => o.text).join(""));
  for (const line of text.split(/\n+/)) {
    const c = line.split(/[｜|]/).map((x) => x.trim()).filter((x, i, l) => !(x === "" && (i === 0 || i === l.length - 1)));
    if (c[0] === "冲突" && c.length >= 4) {
      const [a, b] = [bare(c[1]!), bare(c[2]!)];
      if (flat(a).length >= 4 && flat(b).length >= 4 && flat(a) !== flat(b) && all.includes(flat(a)) && all.includes(flat(b)) && clashes.length < 4) clashes.push({ a, b, now: c[3]!.slice(0, 120) });
      continue;
    }
    const at = c.findIndex((x) => STATE.test(x));
    if (at < 2 || c.length < at + 2) continue;
    const order = Number(/\d+/.exec(c[at - 2]!)?.[0] ?? 0);
    const asked = bare(c[at - 1]!).slice(0, 120);
    const src = orders[order - 1];
    if (!src || flat(asked).length < 4 || items.length >= ITEMS_MAX) continue;
    if (!flat(src.text).includes(flat(asked)) && heldIn(asked, src.text) < 0.85) continue;
    if (FORM.test(asked.replace(/[。；，]+$/, "")) || items.some((x) => flat(x.asked) === flat(asked))) continue;
    const no = unnamed(asked, docs);
    const met = !no && DONE.test(c[at]!) && quoted(c[at + 1]!, docs);
    items.push({ order, asked, met, ...(isOptional(asked, src.text) ? { optional: true } : {}), gap: met ? "" : no ? `正文没有提到${no}` : gapOf(c[at]!, c[at + 2] ?? "") });
  }
  return { items, clashes };
}

/** 解析再对一遍的结论。没答到的条目沿用“没答”，不当成写到了。 */
export function parseOrderRecheck(text: string, items: readonly OrderItem[], docs: readonly Doc[]): { items: OrderVerdict[]; unanswered: number } {
  const got = new Map<number, OrderVerdict>();
  for (const line of text.split(/\n+/)) {
    const c = line.split(/[｜|]/).map((x) => x.trim()).filter((x, i, l) => !(x === "" && (i === 0 || i === l.length - 1)));
    const at = c.findIndex((x) => STATE.test(x));
    if (at < 1) continue;
    const no = Number(/\d+/.exec(c[0]!)?.[0] ?? 0);
    const it = items[no - 1];
    if (!it || got.has(no)) continue;
    const miss = unnamed(it.asked, docs);
    const met = !miss && DONE.test(c[at]!) && quoted(c[at + 1] ?? "", docs);
    got.set(no, { ...it, met, gap: met ? "" : miss ? `正文没有提到${miss}` : gapOf(c[at]!, c[at + 2] ?? "") });
  }
  return { items: items.map((it, i) => got.get(i + 1) ?? { ...it, met: false, gap: ORDER_UNANSWERED }), unanswered: items.length - got.size };
}

/** 没写到的写成意见：同一项交代的几条合成一条。 */
export function orderIssues(verdicts: readonly OrderVerdict[], orders: readonly LawyerOrder[], docs: readonly Doc[]): CrossIssue[] {
  const doc = docs.find((d) => MAIN_OUTBOUND(d.filename));
  if (!doc) return [];
  const by = new Map<number, OrderVerdict[]>();
  for (const v of verdicts) if (!v.met && !v.optional) by.set(v.order, [...(by.get(v.order) ?? []), v]);
  return [...by].map(([no, list]) => {
    const key = `order-missing|${no}`;
    const at = orders[no - 1]?.at;
    return {
      key,
      filename: doc.filename,
      where: at ? `正文回应“${at.slice(0, 40)}”的部分` : "正文",
      text: list[0]!.asked.slice(0, 100),
      problem: `律师交代正文要写、最新版里没有写到或没写全的 ${list.length} 处：${list.slice(0, 6).map((v) => `“${v.asked.slice(0, 80)}”`).join("；")}`,
      fix: `${list.slice(0, 6).map((v) => v.gap).filter(Boolean).join("；").slice(0, 500)}（先看这句话说的是哪一笔钱、哪件事，补进讲那件事的段落，补完读上下两句有没有相抵，相抵的不补、在答复里请律师定；逐处补上，用 docx.edit_draft，不整份重出；只写律师交代里有的内容。与律师写明不写的相抵的，不补，在答复里写明请律师定）`,
      must: true,
      regress: true,
    };
  });
}

/** 律师两处交代对不上：不替律师选，列出来请律师定。 */
/** 律师点名要在清单里提示、写清楚的事：按句取出来，连同那一项的完整交代。 */
const LIST_ORDER = /(?<!证据)清单|提醒(?:我|客户)|提示(?:我|客户)/;
export function listOrders(orders: readonly LawyerOrder[]): { asked: string; at: string | null; whole: string }[] {
  const out: { asked: string; at: string | null; whole: string }[] = [];
  for (const o of orders)
    for (const s of o.text.split(/(?<=[。；\n])/).map((x) => x.trim().replace(/[。；]$/, "")).filter(Boolean))
      if (LIST_ORDER.test(s) && !out.some((x) => x.asked === s)) out.push({ asked: s.slice(0, 200), at: o.at, whole: o.text.slice(0, 500) });
  return out.slice(0, 12);
}
const CHECKLIST = /(?<!证据)清单|待办|提示/;
const isList = (f: string): boolean => CHECKLIST.test(f) && !/证据|复核意见|草稿-/.test(f);

export function listCheckMessages(p: { asks: ReturnType<typeof listOrders>; docs: readonly Doc[] }): Msg[] | null {
  const docs = p.docs.filter((d) => isList(d.filename));
  if (p.asks.length === 0 || docs.length === 0) return null;
  return [
    {
      role: "system",
      content: [
        "你是本所的复核律师，只做一件事：律师点名要写进清单的几件事，逐条到清单里找写清楚没有。",
        "怎么判：律师问“有没有问题”的，清单要给出结论、依据和后果，只列成“待核实”算没写全；法律对比例、期限、程序有规定的（例如从工资里扣款的比例上限、办理手续的期限），要写出来并按本案的数算一遍。律师让“写清楚怎么处理”的，要写明现在能做什么、不能做什么、庭上被问到怎么如实回答。",
        "输出：每条一行，用竖线隔开四栏——序号｜写到了 或 没写全 或 没写｜清单里的原句（一字不差抄 10～80 字，没有的填“无”）｜差什么、补哪几句（写到了填“无”）。只输出这些行。",
      ].join("\n"),
    },
    {
      role: "user",
      content: ["=== 律师点名要写进清单的 ===", ...p.asks.map((a, i) => `${i + 1}. ${a.asked}${a.whole.length > a.asked.length + 4 ? `（这一项的完整交代：${a.at ? `${a.at.slice(0, 80)} → ` : ""}${a.whole}）` : ""}`), "", "=== 清单（最新版） ===", ...docs.map((d) => `--- 《${d.filename}》 ---\n${d.text.slice(0, 40_000)}`)].join("\n"),
    },
  ];
}

export const LIST_MISSING = "list-missing|all";
export function parseListCheck(text: string, asks: ReturnType<typeof listOrders>, docs: readonly Doc[]): CrossIssue[] {
  const lists = docs.filter((d) => isList(d.filename));
  if (!lists[0]) return [];
  const open: { asked: string; gap: string }[] = [];
  const seen = new Set<number>();
  for (const line of text.split(/\n+/)) {
    const c = line.split(/[｜|]/).map((x) => x.trim()).filter((x, i, l) => !(x === "" && (i === 0 || i === l.length - 1)));
    const at = c.findIndex((x) => STATE.test(x));
    const no = Number(/\d+/.exec(c[0] ?? "")?.[0] ?? 0);
    const ask = asks[no - 1];
    if (at < 1 || !ask || seen.has(no)) continue;
    seen.add(no);
    const q = flat(bare(c[at + 1] ?? ""));
    const done = DONE.test(c[at]!);
    if (done && q.length >= 6 && lists.some((d) => flat(d.text).includes(q) || d.text.split(/\n+/).some((p) => heldIn(q, p) >= 0.85))) continue;
    open.push({ asked: ask.asked, gap: done ? "标了“写到了”，但清单里找不到它引的那一句" : bare(c[at + 2] ?? "").slice(0, 300) || "写出结论、依据和后果" });
  }
  if (seen.size === 0) throw new Error("没有逐条回答");
  if (open.length === 0) return [];
  // 几件事合成一条：都是改同一份清单
  return [
    {
      key: LIST_MISSING,
      filename: lists[0].filename,
      where: "律师点名要写的事",
      text: open[0]!.asked.slice(0, 100),
      problem: `律师点名要在清单里写清楚的，有 ${open.length} 件没写到或没写全：${open.slice(0, 5).map((x) => `“${x.asked.slice(0, 70)}”`).join("；")}`,
      fix: `${open.slice(0, 5).map((x) => x.gap).join("；").slice(0, 900)}（写进给律师的清单，不写进对外文书）`,
      must: true,
      regress: true,
    },
  ];
}

export const orderClashIssues = (clashes: readonly { a: string; b: string; now: string }[]): CrossIssue[] =>
  clashes.map((c, i) => ({
    key: `order-clash|${i + 1}`,
    filename: "",
    where: "律师的两处交代",
    text: c.a.slice(0, 100),
    problem: `律师的两处交代对不上：“${c.a.slice(0, 80)}”与“${c.b.slice(0, 80)}”。正文现在的处理：${c.now}`,
    fix: "请律师定按哪一句；定之前正文保持现在的写法。",
    must: false,
  }));

/** 接在《独立复核意见》后面的一节：律师的交代逐条落实了没有。 */
export function orderSection(verdicts: readonly OrderVerdict[], unchecked: number, notes = 0): string {
  if (verdicts.length === 0) return unchecked > 0 ? `\n\n## 你在争点页和本案指示里的交代，正文写到了没有\n\n修改之后这一次没有核对成（共 ${unchecked} 条）。请自己对照一遍。\n` : "";
  const open = verdicts.filter((v) => !v.met && !v.optional);
  const left = verdicts.filter((v) => !v.met && v.optional);
  const cell = (t: string): string => t.replace(/[|\n]/g, " ");
  return [
    "",
    "",
    "## 你在争点页和本案指示里的交代，正文写到了没有",
    "",
    `${notes > 0 ? `收到你写的说明 ${notes} 处（争点页逐项的说明与本案指示合计；和你写的对不上，说明有的没存上）。` : ""}把你的交代拆成 ${verdicts.length} 条，在最新版正文里找到对应原句的 ${verdicts.length - open.length - left.length} 条。写没写到由 AI 判断，引的原句由程序核对过。`,
    ...(open.length > 0 ? ["", "没有找到的：", "", "| 第几项 | 你要求写的 | 差什么 |", "|---|---|---|", ...open.map((v) => `| ${v.order} | ${cell(v.asked)} | ${cell(v.gap)} |`)] : []),
    ...(left.length > 0 ? ["", `你写了“可以讲”、正文没有讲的：${left.map((v) => `第 ${v.order} 项“${cell(v.asked)}”`).join("；")}。要不要讲请你定。`] : []),
    "",
  ].join("\n");
}

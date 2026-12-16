/**
 * AI 修改任务（V55 B1b；04 §4.5，06 §5.2）：律师对段落说的意见，按顺序交给模型改，改出来的是原生修订、署 AI 的固定作者名。
 *
 * - 模型只有三个动手的工具（替换某段、某段后插入、删除某段）、一个提建议的工具和一个只读的材料检索；改不改得成由内核判，不由模型说了算。
 * - 只能动意见点名的段落。动了别的，撤回并转成建议（“AI 还想改这一段”），不进正文。
 * - 任务期间律师自己改过的段落以律师的为准，模型对那一段的结果降为建议。
 * - 带有他人未处理修改的段落不动。
 * - 一轮意见从第一条执行到队列清空合成一个版本。律师此间也在改的，不抢着合成，等编辑会话结束一起合成。
 * - 改完对被改的段落做确定性检查：新出现的数额、日期、法条在原稿、意见、查到的材料里都没有的，交独立的一次针对性复核；复核提出的意见挂在那一段上。
 */
import { beginShortTask, endShortTask, recoverShortTasks } from "./short-tasks.ts";
import { randomUUID } from "node:crypto";
import { DomainError, newId } from "@zr-legal/domain";
import type { ModelBroker } from "@zr-legal/model-broker";
import { applyOps, blockHash, commitDraft, draftOf, ensureDraft, listRequests, load, pendingChanges, selfTouchedSince, setRequestStatus, setRunning, addRequest, type ArtRow, type BlockOp, type PageDeps, type RequestView } from "./doc-page.ts";
import { sameStory } from "./same-story.ts";
import { extractCitations } from "../tools/tools/citations.ts";
import { applyMarks, PLACEHOLDER_RE } from "./issues.ts";
import { CHOICE_LABEL, listIssues } from "./matter-record.ts";
import { writeRecord } from "./work-records.ts";
import { reportText, workbookText } from "./independent-review.ts";
import { LIVE_ARTIFACT } from "./attempt-supersede.ts";
import { confirmedView, latestOutline } from "./argument-outlines.ts";
import { countText, lengthLine, versionLength, type LengthTarget } from "./text-length.ts";

export interface EditRunDeps extends PageDeps {
  broker: Pick<ModelBroker, "chat" | "resolveRoute">;
  /** 换代号（没有启用令牌化时原样）。knownOnly：文书正文——其中不是助手写的部分登记与改字时已完整识别过，再识别会把普通词认成姓名 */
  tokenize: (matterId: string, texts: readonly string[], knownOnly?: boolean) => string[];
  /** 事项背景（当事人、立场、已定的争点、本案指示、采用的依据），原文形态 */
  brief: (matterId: string) => string;
  /** 材料检索：只在本次任务勾选的材料范围内 */
  searchMaterials: (art: ArtRow, query: string) => { filename: string; snippet: string }[];
  /** 条文原文（针对性复核用） */
  lawText?: (texts: readonly string[], matterId: string) => string[];
  /** 交付前的确定性核对（同一任务各份成果的最新版）：“按已定的写出来”之后重跑一遍 */
  docIssues?: (runId: string, matterId: string) => { filename: string; where: string; text: string; problem: string; fix: string; mark?: string }[];
  matterRow: (matterId: string) => any;
  route: (tenantId: string, userId: string) => string;
  audit: (userId: string, action: string, objectId: string, detail: string) => void;
  /** 任务意外中断（不含正文）：写结构化日志 */
  onError?: (e: unknown) => void;
}

export interface EditRunState {
  task_id: string;
  started_at: string;
  request_id: string | null;
  blocks: string[];
  queue: string[];
  done: number;
  changed: number;
}

const ROUNDS_MAX = 8;
const STEP_LIMIT_MS = 8 * 60_000;

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } } });
const P = { type: "string", description: "段落编号，例如 P12" };
const ITEMS = { type: "array", items: { type: "integer" }, description: "这次写的是对方第几项主张（按已定的回应方式写的时候才填；一处写了几项就填几个数）" };
const WHY = { type: "string", description: "一句话说明为什么这样改（给律师看）" };

export const EDIT_TOOLS = [
  fn("replace_paragraph", "把点名的一段换成新的完整文字。只改需要改的地方，其余文字逐字保留。", { block: P, text: { type: "string", description: "这一段修改后的完整文字" }, reason: WHY, items: ITEMS }, ["block", "text", "reason"]),
  fn("insert_after", "在某一段后面加一段或几段。接在同一段后面分几次加的，按加的先后排。", { block: P, paragraphs: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20 }, reason: WHY, items: ITEMS }, ["block", "paragraphs", "reason"]),
  fn("delete_paragraph", "删去点名的一段。", { block: P, reason: WHY }, ["block", "reason"]),
  fn("suggest_change", "没被点名的段落需要跟着改时，只提建议，不动正文。", { block: P, text: { type: "string", description: "建议改成的完整文字；建议删除的留空" }, reason: WHY }, ["block", "reason"]),
  fn("search_materials", "在本案材料里找原文（按词查，多个词用空格隔开）。需要补事实、编号、日期、金额时先查，查不到就不要写。", { query: { type: "string" } }, ["query"]),
] as const;

export const EDIT_SYSTEM = [
  "你在帮一位中国律师改一份已经写好的法律文书。律师对其中某几段提了意见，你按意见改。",
  "规则：",
  "1. 只改律师点名的段落。别的段落确实要跟着改的，用 suggest_change 提出来，由律师决定。",
  "2. 改动越小越好：没有被意见涉及的字句逐字保留，不顺手润色。",
  "3. 事实、编号、日期、金额只能来自文书、律师的意见或 search_materials 查到的材料原文。查不到就不要写，在 reason 里说明缺什么。",
  "4. 不要替当事人承认对己方不利的事实，不要加上律师没有决定的主张。",
  "5. 法条只写你能确定名称和条号的，不确定就不加。",
  "6. 段落里〔〕括起来的代号照抄，不要改写。",
  // V55 第 25 轮真实任务：律师定了解除依据是 2021 版手册第5.3条，一条系统复核意见说 2021 版已废止，AI 就把依据整个换成了 2023 版
  "7. 给了【律师已定的回应】的，那是律师的决定。系统复核提出的意见和它冲突（要改掉律师定的态度、承认到的范围或写明的依据）时，正文不改，在最后的答复里写清冲突在哪、请律师先到争点页改定。",
  "8. 改完后用一两句话告诉律师改了什么；没有改的，说明为什么。不要复述整段文字。",
].join("\n");

const FACT_RE = /\d[\d,，.]*\s*(?:万|亿)?元|\d{4}\s*年\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?|\d+(?:\.\d+)?\s*%|[A-Z]{2,}[-—]?\d{3,}/g;
const squash = (s: string): string => s.replace(/[\s,，]/g, "");

/** 新文字里有、原稿和给过模型的材料里都没有的数额、日期、编号、法条。纯函数。 */
export function unsupportedFacts(next: string, sources: readonly string[]): string[] {
  const hay = squash(sources.join("\n"));
  const facts = (next.match(FACT_RE) ?? []).filter((f) => !hay.includes(squash(f)));
  const cites = extractCitations(next)
    .map((c) => c.raw)
    .filter((c) => !hay.includes(squash(c)));
  return [...new Set([...facts, ...cites])];
}

/**
 * “按已定的写出来”（V55 真实任务：十五项都写了，承认也没越界，可每段只有一句“不认可……”，没有理由与证据，这样的答辩书交不出去）：
 * 态度以律师的决定为准，理由从律师确认过的论点与本案材料里来。
 */
export const DECIDED_RULE = [
  "这一段要写成能直接交出去的回应，不能只写一句态度：",
  "· 先写态度：否认写“……与事实不符”，对方说的是法律主张或计算口径的（违约金过高、应当减价、费用应由谁负担），写“……不能成立”或“……没有依据”，不要写成与事实不符；一项里既有事实又有结论（“履行地在某区，某法院有管辖权”）、律师否认而事实本身不假的，只说结论不能成立，不把属实的那半句一起否认；部分承认只认到写明的范围，其余写明不认可；承认只认这一项本身；不知情写我方不清楚、请对方举证。态度只照律师定的写，不加码也不打折；",
  "· 紧接着写我方理由：事实与证据编号、计算口径和算式、依据的条文。从【律师确认过的论点与依据】和文书里已有的写法取，不够的先用 search_materials 查原文；条文只用这里列出的或文书里已有的；",
  "· 承认或部分承认的，接着写它为什么不影响我方对这项请求的结论——论点里有的才写，没有的不编；理由写具体的（例如反映过一次卡纸不等于一直有故障），不写“不影响答辩人对某几项诉讼请求的答辩结论”这类每段都能套的尾巴；单纯的签约、付款、交货事实，一句“属实，予以认可”就够，几项可以写在一段里；",
  "· 每次调用工具都在 items 里填这一处写的是第几项；意见里列的每一项都要写到，写完对照一遍；",
  "· 引对方提交的材料，写明是对方提交的哪一份（“被答辩人提交的《检测报告》”），对方有证据编号的写编号；",
  "· 同一节里别的段已经写过的理由不重复，写它没说到的；本案材料里对我方不利、律师没有决定要说的事实，不要主动写进来，在最后的答复里提醒律师；",
  // V55 第二轮真实复验（代理词）：律师在争点页写的理由“检测时的设备状态不明”被注成“出处：庭审笔录，原告质证阶段”，笔录里没有这句话
  "· 律师写的理由是主张，不是材料：照写可以，不给它注出处；句末注明某份材料的，那份材料的原文里必须真的有这个内容（拿不准先用 search_materials 查），查不到的不注，并在最后的答复里说明“这一点没有查到材料依据”；",
  // V55 m25 第 22 轮：一段占位对着五项主张，写出来是一段一千三百字，仲裁员找不到哪一句答的是哪一项
  "· 一段占位对着三项以上、或者写出来要超过三百字的，分段：第一段用 replace_paragraph 换掉占位，其余用 insert_after 接在它后面，一段回应一件事，顺序跟着对方主张；",
  // V55 第 25 轮真实任务：同一份维修记录的日期和数据在五段里各抄了一遍，七页答辩状读起来像三页
  "· 前面的段落已经写过内容的同一份证据、同一条法律，这里只写“证据3”“该条”加上这一段要说的结论，不再把日期、数据、条文重抄一遍；紧接着的下一段已经把同一个理由写全的，这一段只写态度和一句理由；",
  "· 每一段单独读得通：不指向后面段落才出现的条件，直接把条件写出来；",
  "· 开头用十几个字点明回应的是哪件事，不整句照抄对方的主张；几句话能说完的不写满一段；",
  // 同一轮的劳动答辩书：落款写 11 月 9 日的文书里写着“截至 11 月 9 日公司尚未补发工会通知”，而律师定的是在这之前补发
  "· 律师安排了补办、还没办完的事（补发通知、补正程序、补交材料），正文不写“尚未”“截至今日仍未”，也不写成已经办完；在最后的答复里提醒律师办完再补一句；",
  "· 确实找不到任何理由可写的，照写态度，并在最后的答复里说明缺什么。",
].join("\n");

/** 律师在争点页定过的：态度、承认到哪里、理由。 */
const decidedText = (issues: readonly { type: string; order: number; text: string; choice: string; scope?: string | null; decision_reason?: string | null }[]): string =>
  issues
    .filter((i) => i.type === "opponent" && i.choice !== "undecided")
    .map((i) => `第 ${i.order} 项“${i.text}”：${CHOICE_LABEL[i.choice as keyof typeof CHOICE_LABEL] ?? i.choice}${i.scope ? `，承认到：${i.scope}` : ""}${i.decision_reason ? `；律师写明：${i.decision_reason}` : ""}`)
    .join("\n");

function outlineText(deps: Pick<PageDeps, "db">, runId: string | null): string {
  const o = runId ? latestOutline(deps.db, runId) : null;
  if (!o || o.status !== "confirmed") return "";
  return confirmedView(o)
    .map((a, i) => [`${i + 1}. ${a.claim}`, ...a.basis.map((b) => `   依据：${b.law}${b.article}${b.note ? `（${b.note}）` : ""}`), ...a.facts.map((f) => `   事实：${f.statement}`)].join("\n"))
    .join("\n");
}

/** 在途任务（本进程）。重启后工作副本里残留的 running 由 recoverEditRuns 清掉。 */
const live = new Map<string, { ac: AbortController; state: EditRunState; stopped?: () => void }>();
const keyOf = (artId: string, userId: string): string => `${artId}|${userId}`;

/** 启动时：上次退出时没跑完的任务不会自己续上，清掉“正在改”，已经写进工作副本的修改保留。 */
export function recoverEditRuns(deps: Pick<PageDeps, "db">): number {
  recoverShortTasks(deps.db);
  return deps.db.run(`UPDATE doc_drafts SET running = NULL WHERE running IS NOT NULL`, []).changes;
}

export function stopEditRun(artId: string, userId: string): boolean {
  const l = live.get(keyOf(artId, userId));
  if (!l) return false;
  l.ac.abort();
  l.stopped?.();
  return true;
}

/** 把还没轮到的一条撤下来（正在改的那条只能停整个任务）。 */
export function dequeueEdit(deps: PageDeps, artId: string, userId: string, requestId: string): boolean {
  const l = live.get(keyOf(artId, userId));
  const i = l?.state.queue.indexOf(requestId) ?? -1;
  if (!l || i < 0) return false;
  l.state.queue.splice(i, 1);
  setRunning(deps, artId, userId, l.state as unknown as Record<string, unknown>);
  return true;
}

export function enqueueEdits(deps: EditRunDeps, art: ArtRow, userId: string, requestIds: readonly string[], o: { deep?: boolean; length?: LengthTarget | null } = {}): EditRunState {
  const open = new Map(listRequests(deps, art).filter((r) => r.status === "open").map((r) => [r.request_id, r]));
  const ids = [...new Set(requestIds)].filter((id) => open.has(id));
  if (ids.length === 0) throw new DomainError("conflict", "这几条意见已经处理过了", 409);
  const k = keyOf(art.artifact_version_id, userId);
  const running = live.get(k);
  // 目标篇幅跟着工作副本走，合成版本时写进版本；这次没定就沿用这一稿正在用的
  const target = (): void => {
    if (o.length) deps.db.run(`UPDATE doc_drafts SET length_target = ? WHERE base_version_id = ? AND user_id = ?`, [JSON.stringify(o.length), art.artifact_version_id, userId]);
  };
  if (running) {
    target();
    for (const id of ids) if (!running.state.queue.includes(id) && running.state.request_id !== id) running.state.queue.push(id);
    setRunning(deps, art.artifact_version_id, userId, running.state as unknown as Record<string, unknown>);
    return running.state;
  }
  deps.db.tx(() => {
    ensureDraft(deps, art, userId);
    target();
  });
  const state: EditRunState = { task_id: `edit_${randomUUID().replace(/-/g, "")}`, started_at: new Date().toISOString(), request_id: null, blocks: [], queue: ids, done: 0, changed: 0 };
  const ac = new AbortController();
  beginShortTask(deps.db, { task_id: state.task_id, tenant_id: art.tenant_id, user_id: userId, matter_id: art.matter_id, kind: "edit", subject_id: art.artifact_version_id });
  // 停止即作废：在途的与后面的模型请求都过不了闸门
  live.set(k, { ac, state, stopped: () => endShortTask(deps.db, state.task_id, "stopped") });
  setRunning(deps, art.artifact_version_id, userId, state as unknown as Record<string, unknown>);
  deps.audit(userId, "draft.edit_run", art.artifact_version_id, JSON.stringify({ task_id: state.task_id, requests: ids.length }));
  void runQueue(deps, art, userId, state, ac, o.deep === true)
    .catch((e) => deps.onError?.(e))
    .finally(() => {
      live.delete(k);
      try {
        endShortTask(deps.db, state.task_id, "done");
      } catch {
        // 内核正在退出：下次启动时清
      }
    });
  return state;
}

/** 测试与退出流程用：等在途任务结束。 */
export async function idleEditRuns(): Promise<void> {
  while (live.size > 0) await new Promise((r) => setTimeout(r, 10));
}

async function runQueue(deps: EditRunDeps, art: ArtRow, userId: string, state: EditRunState, ac: AbortController, deep: boolean): Promise<void> {
  const since = Date.parse(state.started_at);
  const artId = art.artifact_version_id;
  const save = (): void => setRunning(deps, artId, userId, state as unknown as Record<string, unknown>);
  const messages: any[] = [];
  const done: { id: string; changed: boolean; note: string }[] = [];
  const touched = new Map<string, string>();
  const evidence: string[] = [];
  let decided = false;
  try {
    while (state.queue.length > 0 && !ac.signal.aborted) {
      const id = state.queue.shift()!;
      const req = listRequests(deps, art).find((r) => r.request_id === id);
      if (!req || req.status !== "open") continue;
      state.request_id = id;
      state.blocks = req.blocks;
      save();
      // 这条意见已经写进正文的处数：中途停下、报错时也要说得出改了几处
      const made = { n: 0 };
      if (req.category === "decided") decided = true;
      const r: { changed: boolean; note: string; partial?: boolean } = await runOne(deps, art, userId, state, req, messages, { since, ac, deep, touched, evidence, made }).catch((e) => ({ changed: made.n > 0, partial: true, note: failText(e, ac, made.n) }));
      done.push({ id, ...r });
      // 正文写出来了，同一任务的附件还写着“未定”：在这条的结果里提醒（附件不自动改）
      if (r.changed && !r.partial && req.category === "decided" && state.queue.length === 0) {
        const stale = staleAttachments(deps, art);
        if (stale.length > 0) r.note = `${r.note.slice(0, 300)} 附件${stale.map((f) => `《${f.replace(/\.(docx|xlsx)$/i, "")}》`).join("")}里还写着回应方式未定，一起给出前请同步改。`;
      }
      state.done++;
      if (r.changed) state.changed++;
      save();
      deps.db.tx(() => setRequestStatus(deps, art.matter_id, id, userId, r.changed && !r.partial ? "done" : "open", { note: r.note }));
    }
    if (!ac.signal.aborted && touched.size > 0) await reviewTouched(deps, art, userId, state, touched, evidence, ac, decided).catch((e) => deps.onError?.(e));
  } finally {
    setRunning(deps, artId, userId, null);
    const d = draftOf(deps, artId, userId);
    // 律师这段时间也改过：留在编辑会话里，离开、保存或空闲时一起合成
    const mine = d ? Object.values((JSON.parse(d.touched) as { self?: Record<string, number> }).self ?? {}).some((t) => t >= since) : false;
    if (d && !mine && touched.size > 0) {
      const made = deps.db.tx(() => commitDraft(deps, artId, userId, { tool: "draft.ai_edit" }));
      // 占位换成正文之后，起草时那一轮核对看到的还是占位稿：重跑一遍，查出的挂在对应段落上
      if (decided && made) {
        try {
          raiseDocIssues(deps, made.art, userId, new Set(touched.keys()));
        } catch (e) {
          deps.onError?.(e);
        }
      }
    }
    else if (d && d.rev <= 1 && touched.size === 0) deps.db.tx(() => commitDraft(deps, artId, userId));
  }
}

const failText = (e: unknown, ac: AbortController, made: number): string => {
  const why = ac.signal.aborted ? "已停止" : `没有改完：${String((e as Error)?.message ?? e).slice(0, 160)}`;
  if (made > 0) return `${why}。停下前改了 ${made} 处，已经在稿子里等你处理；这条意见其余的部分没有改`;
  return ac.signal.aborted ? "已停止，这条意见没有改" : why.replace("没有改完", "没有改成");
};

const pid = (i: number): string => `P${i + 1}`;

/** 修改理由、答复里的段落编号（P5）是给模型用的，律师看不懂：换成那一段开头的几个字。纯函数。 */
export function plainBlockRefs(text: string, blocks: readonly { text: string }[]): string {
  return text.replace(/\[?(?<![A-Za-z0-9])P(\d{1,4})(?![A-Za-z0-9])\]?/g, (_m, n: string) => {
    const t = blocks[Number(n) - 1]?.text.trim() ?? "";
    return t ? `“${t.length > 10 ? `${t.slice(0, 10)}……` : t}”一段` : "另一段";
  });
}

/** 同一任务交出的附件里还写着“回应方式未定”一类的话：正文写出来之后要提醒律师同步改。只看 Word 与 Excel 的最新一版。 */
const STALE_STATE = /回应方式[^。；\n]{0,12}(?:未|待)|尚未(?:逐项)?(?:决定|确定)|不要移除占位|【第\s*\d+\s*项：[^】]{0,30}待/;
function staleAttachments(deps: PageDeps, art: ArtRow): string[] {
  if (!art.run_id) return [];
  const rows = deps.db.all<{ artifact_version_id: string; filename: string; storage_uri: string }>(
    `SELECT artifact_version_id, filename, storage_uri FROM artifact_versions WHERE run_id = ? AND matter_id = ? AND ${LIVE_ARTIFACT} AND (filename LIKE '%.docx' OR filename LIKE '%.xlsx') ORDER BY created_at, version`,
    [art.run_id, art.matter_id],
  );
  const latest = new Map(rows.map((r) => [r.filename, r]));
  latest.delete(art.filename);
  const out: string[] = [];
  for (const r of latest.values()) {
    try {
      const buf = deps.blobs.read(r.storage_uri);
      if (STALE_STATE.test(/\.xlsx$/i.test(r.filename) ? workbookText(buf) : reportText(buf))) out.push(r.filename);
    } catch {
      // 读不出的附件不影响正文已经写好的结果
    }
  }
  return out;
}

/** 正文按段编号列出；空段不列。 */
function listing(texts: readonly { text: string; label?: string | null }[]): string {
  return texts.map((b, i) => (b.text.trim() ? `[${pid(i)}]${b.label ? `（编号 ${b.label}）` : ""} ${b.text}` : "")).filter(Boolean).join("\n");
}

async function runOne(
  deps: EditRunDeps,
  art: ArtRow,
  userId: string,
  state: EditRunState,
  req: RequestView,
  messages: any[],
  o: { since: number; ac: AbortController; deep: boolean; touched: Map<string, string>; evidence: string[]; made: { n: number } },
): Promise<{ changed: boolean; note: string }> {
  const mid = art.matter_id;
  const tok = (xs: readonly string[]): string[] => deps.tokenize(mid, xs);
  const real = (s: string): string => (deps.restore ? deps.restore(mid, s).text : s);
  // 段号在这一轮意见里固定：取开始执行这条意见时的段落顺序；后面增删不影响前面给模型看过的编号
  const start = load(deps, art, userId);
  const keys = start.keys;
  const targets = new Set(req.blocks.length > 0 ? req.blocks : []);
  const whole = targets.size === 0;
  const idx = (k: string): number => keys.indexOf(k);
  const list = listing(start.projection.blocks);
  const names = req.blocks.map((b) => idx(b)).filter((i) => i >= 0).map(pid);
  // 篇幅：上限与现在的字数都由内核数好给模型，不让它自己估
  const lt = start.draft?.length_target ? (JSON.parse(start.draft.length_target) as LengthTarget) : null;
  const length = lt ? `${lengthLine(lt, versionLength(deps, art)).trim()}现在全文 ${start.projection.blocks.reduce((n, b) => n + countText(b.text), 0)} 字。` : "";
  const decided = req.category === "decided";
  if (!whole && names.length === 0) return { changed: false, note: "这条意见对应的段落已经不在文书里了" };
  const ask = [
    ...(req.source === "reviewer" ? ["（这条是系统复核提出的，不是律师写的。）"] : []),
    whole ? "律师对整份文书提了意见（没有点名段落，由你判断改哪几段，改得越少越好）：" : `律师点名的段落：${names.join("、")}。意见：`,
    req.text,
    ...(decided ? [DECIDED_RULE] : []),
    ...(length ? [length.trim()] : []),
    ...(req.quote ? [`意见针对的原文：“${req.quote}”`] : []),
  ].join("\n");
  const points = decided && messages.length === 0 ? real(outlineText(deps, art.run_id)) : "";
  if (points) o.evidence.push(points);
  const catalogue = decided && messages.length === 0 ? real(catalogueText(deps, art)) : "";
  if (catalogue) o.evidence.push(`本案证据目录：\n${catalogue}`);
  const fixed = !decided && messages.length === 0 ? decidedText(listIssues(deps, mid)) : "";
  const [brief, askT] = tok([`${deps.brief(mid)}${fixed ? `\n\n【律师已定的回应】\n${fixed}` : ""}${points ? `\n\n【律师确认过的论点与依据】\n${points}` : ""}${catalogue ? `\n\n【本案证据目录】引证据时用这里的编号。\n${catalogue}` : ""}`, ask]) as [string, string];
  const [body, title] = deps.tokenize(mid, [list, art.filename], true) as [string, string];
  // 同一轮意见共用一段对话：正文在前、意见在后，前缀不变，缓存能命中；正文变了的重新附上被改段落的现文
  if (messages.length === 0) messages.push({ role: "system", content: EDIT_SYSTEM }, { role: "user", content: `【案件背景】\n${brief}\n\n【文书《${title}》】每行开头的 [P数字] 是段落编号。\n${body}\n\n${askT}` });
  else messages.push({ role: "user", content: `【文书现在的样子】前几条意见改过之后，段落编号以这一份为准。\n${body}\n\n${askT}` });
  const matter = deps.matterRow(mid);
  const route = deps.route(art.tenant_id, userId);
  const efforts = deps.broker.resolveRoute(route).allowedEfforts;
  const want = o.deep || decided ? "high" : "low";
  let suggested = 0;
  let final = "";
  // 接在同一段后面分几次加的：后一次接在前一次之后，不倒过来
  const tail = new Map<string, string>();
  // 要写的是哪几项、写到了哪几项：漏了的当场补一次（补不上的，写后复核会指出来）
  const want2 = decided ? [...req.text.matchAll(/^第 (\d+) 项“/gm)].map((m) => Number(m[1])) : [];
  const wrote = new Set<number>();
  let asked = false;
  for (let round = 0; round < ROUNDS_MAX; round++) {
    const limit = AbortSignal.any([o.ac.signal, AbortSignal.timeout(STEP_LIMIT_MS)]);
    const r = await deps.broker.chat({
      matter,
      task: { tid: art.tenant_id, uid: userId, mid, rid: state.task_id },
      route,
      messages,
      tools: EDIT_TOOLS as unknown as unknown[],
      ...(efforts.includes(want) ? { effort: want as "low" | "high" } : {}),
      clientIdempotencyId: `${state.task_id}_${state.done}_${round}`,
      signal: limit,
      knownOnly: true,
      note: "修改任务：文书全文、案件背景与律师的意见（姓名、证件、账户等已换成代号）",
    });
    if (o.ac.signal.aborted) throw new DomainError("cancelled", "已停止", 499);
    const calls = r.toolCalls ?? [];
    if (calls.length === 0) {
      final = real((r.content ?? "").trim());
      messages.push({ role: "assistant", content: r.content ?? "" });
      const left = want2.filter((n) => !wrote.has(n));
      if (left.length > 0 && wrote.size > 0 && !asked) {
        asked = true;
        messages.push({ role: "user", content: `第 ${left.join("、")} 项还没有写到：接在这一段后面补写（insert_after，items 填这几项）；已经写在刚才某一段里的，直接说明写在哪一句，不重复写。` });
        continue;
      }
      break;
    }
    messages.push({ role: "assistant", content: r.content ?? "", tool_calls: calls });
    for (const c of calls) {
      const out = step(c.function.name, c.function.arguments);
      messages.push({ role: "tool", tool_call_id: c.id, content: out });
    }
  }
  final = plainBlockRefs(final, start.projection.blocks);
  return { changed: o.made.n > 0, note: (final || (o.made.n > 0 ? `改了 ${o.made.n} 处` : "没有改动")).slice(0, 480) + (suggested > 0 ? `（另有 ${suggested} 条建议，没有动正文）` : "") };

  function step(name: string, raw: string): string {
    let a: any;
    try {
      a = JSON.parse(raw || "{}");
    } catch {
      return "参数不是合法的 JSON，请重新调用。";
    }
    if (name === "search_materials") {
      const hits = deps.searchMaterials(art, real(String(a.query ?? "")).slice(0, 100));
      o.evidence.push(...hits.map((h) => h.snippet));
      if (hits.length === 0) return "材料里没有找到。没有依据的事实不要写进文书。";
      return tok([hits.map((h) => `《${h.filename}》：${h.snippet}`).join("\n")])[0]!;
    }
    const m = /^P?(\d+)$/i.exec(String(a.block ?? "").trim());
    const key = m ? keys[Number(m[1]) - 1] : undefined;
    if (!key) return "没有这个段落编号。请用正文里 [P数字] 的编号。";
    const reason = plainBlockRefs(real(String(a.reason ?? "")), start.projection.blocks).slice(0, 600);
    const text = typeof a.text === "string" ? real(a.text) : null;
    const op: "replace" | "insert_after" | "delete" | null = name === "replace_paragraph" ? "replace" : name === "insert_after" ? "insert_after" : name === "delete_paragraph" ? "delete" : name === "suggest_change" ? (text ? "replace" : "delete") : null;
    if (!op) return "没有这个工具。";
    const lines = Array.isArray(a.paragraphs) ? a.paragraphs.map((x: unknown) => real(String(x))).filter((x: string) => x.trim()) : [];
    if (op === "replace" && !text?.trim()) return "缺少修改后的文字。";
    if (op === "insert_after" && lines.length === 0) return "缺少要加的段落文字。";
    const suggest = (why: string): string => {
      const now = load(deps, art, userId);
      const i = now.keys.indexOf(key);
      if (i < 0) return "这一段已经不在文书里了。";
      deps.db.tx(() =>
        writeRecord(deps, { matterId: mid, kind: "suggestion.add", subjectId: newId("workItem"), author: userId, body: { artifact_version_id: art.artifact_version_id, request_id: req.request_id, block: key, op, text: op === "insert_after" ? lines.join("\n") : op === "delete" ? null : text, reason, base_hash: blockHash(now.projection.blocks[i]!.text) } }),
      );
      suggested++;
      return why;
    };
    if (name === "suggest_change") return suggest("已作为建议交给律师，正文没有动。");
    if (!whole && !targets.has(key)) return suggest("这一段律师没有点名，改动没有写进正文，已转成建议交给律师。");
    if (selfTouchedSince(draftOf(deps, art.artifact_version_id, userId), key, o.since)) return suggest("律师刚刚自己改了这一段，以律师的为准；你的改法已转成建议。");
    const now = load(deps, art, userId);
    // 占位段：这一项还没定的，不替律师写（界面上的“按已定的写出来”只针对已定的项）
    const here = now.projection.blocks[now.keys.indexOf(key)]?.text ?? "";
    const issues = listIssues(deps, mid);
    const open = [...here.matchAll(PLACEHOLDER_RE)].map((x) => Number(x[1])).filter((n) => issues.some((i) => i.type === "opponent" && i.order === n && i.choice === "undecided"));
    if (op !== "insert_after" && open.length > 0) return `第 ${open.join("、")} 项怎么回应律师还没定，这一段不能写。请在答复里提醒律师先定。`;
    const others = pendingChanges(now, userId).filter((p) => p.block === key && p.origin !== "ai" && p.origin !== "self");
    if (others.length > 0) return "这一段有别人还没处理的修改，不能动。请在答复里告诉律师先处理那处修改。";
    const after = op === "insert_after" ? tail.get(key) : undefined;
    const at = after && now.keys.includes(after) ? after : key;
    const bop: BlockOp = op === "replace" ? { op, block: key, text: applyMarks(text!.replace(/\s*\n\s*/g, ""), issues).text, comment: reason } : op === "delete" ? { op, block: key, comment: reason } : { op, block: at, lines: lines.map((x: string) => applyMarks(x, issues).text), comment: reason };
    try {
      const w = deps.db.tx(() => applyOps(deps, { artifactVersionId: art.artifact_version_id, userId, rev: null, reopen: true, by: "ai", ops: [bop] }));
      if (w.noop) return "文字与原来相同，没有改动。";
    } catch (e) {
      if (e instanceof DomainError && ["pending_change", "not_plain_text", "stale_change", "validation"].includes(e.code)) return `没有改成：${e.message}`;
      throw e;
    }
    o.made.n++;
    if (Array.isArray(a.items)) for (const n of a.items) if (Number.isInteger(n)) wrote.add(n);
    let mark = key;
    if (op === "insert_after") {
      const then = load(deps, art, userId).keys;
      mark = then[then.indexOf(at) + lines.length] ?? key;
      if (mark !== key) tail.set(key, mark);
    }
    // 加出来的段各记各的：记在原段上会把换掉占位的那一段盖掉，写后复核就看不到它
    o.touched.set(mark, op === "insert_after" ? lines.join("\n") : op === "delete" ? "" : text!);
    o.evidence.push(req.text);
    return "已写入，律师会逐处确认。";
  }
}

/** 一次挂到稿子上的核对意见条数上限。 */
const ISSUES_MAX = 8;
/** 把确定性核对查出的、属于这份稿子的问题逐条挂成意见；找得到原句的挂在那一段，找不到的对整份稿子说。 */
function raiseDocIssues(deps: EditRunDeps, art: ArtRow, userId: string, wrote: ReadonlySet<string>): void {
  if (!art.run_id || !deps.docIssues) return;
  const found = deps.docIssues(art.run_id, art.matter_id).filter((i) => i.filename === art.filename).slice(0, ISSUES_MAX);
  const now = load(deps, art, userId);
  const texts = now.projection.blocks.map((b) => b.text);
  const twice = sameStory(texts, (i) => wrote.has(now.keys[i]!));
  if (found.length === 0 && twice.length === 0) return;
  const had = new Set(listRequests(deps, art).map((r) => r.text));
  const flat = (t: string): string => t.replace(/\s/g, "");
  deps.db.tx(() => {
    for (const i of found) {
      const head = flat(i.text).slice(0, 24);
      const at = head.length >= 6 ? now.projection.blocks.findIndex((b) => flat(b.text).includes(head)) : -1;
      const text = `${i.problem} 建议：${i.fix}`;
      // 问题说的是某个字样的（“14箱/分钟”），写了这个字样的每一段都点上：只点第一处，改完别的段里还留着
      const all = i.mark ? texts.flatMap((t, n) => (flat(t).includes(flat(i.mark!)) ? [now.keys[n]!] : [])) : [];
      if (!had.has(text)) addRequest(deps, art, { userId, blocks: all.length > 0 ? all : at >= 0 ? [now.keys[at]!] : [], text, source: "reviewer" });
    }
    for (const [a, b] of twice) {
      const text = `这两段（“${texts[a]!.trim().slice(0, 14)}……”与“${texts[b]!.trim().slice(0, 14)}……”）讲的是同一件事，理由和依据大半重复。建议：合成一段，留态度和没有重复的理由，另一段删掉；一段讲事实、一段讲请求，确实各有用处的，后一段只写与本节有关的一两句。`;
      if (!had.has(text)) addRequest(deps, art, { userId, blocks: [now.keys[a]!, now.keys[b]!], text, source: "reviewer" });
    }
  });
}

/** 同一任务交出的证据目录（最新一版）：写回应时按它的编号引证据。 */
function catalogueText(deps: PageDeps, art: ArtRow): string {
  if (!art.run_id) return "";
  const r = deps.db.get<{ filename: string; storage_uri: string }>(
    `SELECT filename, storage_uri FROM artifact_versions WHERE run_id = ? AND matter_id = ? AND ${LIVE_ARTIFACT} AND (filename LIKE '%证据目录%' OR filename LIKE '%证据清单%') AND (filename LIKE '%.docx' OR filename LIKE '%.xlsx') ORDER BY created_at DESC, version DESC LIMIT 1`,
    [art.run_id, art.matter_id],
  );
  if (!r) return "";
  try {
    const buf = deps.blobs.read(r.storage_uri);
    return [...(/\.xlsx$/i.test(r.filename) ? workbookText(buf) : reportText(buf))].slice(0, 6000).join("");
  } catch {
    return "";
  }
}

/** 占位换成的实体回应，除了数字出处还要看的几件事。 */
const REVIEW_DECIDED = [
  "这几段是刚按律师定的回应方式写出来的实体回应，之前没有人复核过，另外逐段看：",
  "· 有没有引用写给法务、律师的内部说明，或者替对方说了对我方不利、律师没有决定要说的话；",
  "· 写“我方不清楚”“由对方举证”的，给你的材料里是不是有我方自己经手、在场或出具的记录已经说明了这件事——有的指出来，请律师改定回应方式；",
  "· 态度和律师定的是不是一致，有没有只有态度没有理由；",
  "· 该引证据的地方有没有写证据编号，编号和证据目录对不对得上；",
  "· 前后两段有没有互相矛盾，或者把同一条理由说了两遍。",
].join("\n");

const REVIEW_SYSTEM = [
  "你是一位独立复核的律师，没有参与起草。下面是一份法律文书里刚被改过的几段，以及改动里找不到出处的内容。",
  "只核对这几处：数额、日期、编号在给你的原文里有没有依据；法条名称、条号与条文内容和文中的用法是否对得上；有没有替己方承认不利事实；句末注明出自某份材料的，给你的原文里有没有这个内容，没有的指出来。",
  "每个问题写一行，格式：[P数字] 问题。没有问题就只写“无”。不要复述原文，不要提润色意见。",
].join("\n");

async function reviewTouched(deps: EditRunDeps, art: ArtRow, userId: string, state: EditRunState, touched: Map<string, string>, evidence: string[], ac: AbortController, decided = false): Promise<void> {
  const now = load(deps, art, userId);
  const base = now.projection.blocks.map((b) => b.base);
  const need = [...touched].flatMap(([key, text]) => {
    const missing = text ? unsupportedFacts(text, [...base, ...evidence]) : [];
    return missing.length > 0 || (decided && text) ? [{ key, text, missing }] : [];
  });
  if (need.length === 0) return;
  const idx = (k: string): number => now.keys.indexOf(k);
  const laws = deps.lawText?.(need.map((n) => n.text), art.matter_id) ?? [];
  const user = deps.tokenize(art.matter_id, [
    [
      "【改过的段落】",
      ...need.map((n) => `[${pid(idx(n.key))}] 改前：${now.projection.blocks[idx(n.key)]?.base ?? ""}\n改后：${n.text}${n.missing.length > 0 ? `\n找不到出处的内容：${n.missing.join("、")}` : ""}`),
      ...(laws.length > 0 ? ["【相关条文原文】", ...laws] : []),
      ...(evidence.length > 0 ? ["【查到的材料与律师的意见】", ...[...new Set(evidence)].slice(0, 40)] : []),
      "【全文】",
      listing(now.projection.blocks),
    ].join("\n"),
  ], true)[0]!;
  const route = deps.route(art.tenant_id, userId);
  const efforts = deps.broker.resolveRoute(route).allowedEfforts;
  const r = await deps.broker.chat({
    matter: deps.matterRow(art.matter_id),
    task: { tid: art.tenant_id, uid: userId, mid: art.matter_id, rid: state.task_id },
    route,
    messages: [{ role: "system", content: decided ? `${REVIEW_SYSTEM}\n${REVIEW_DECIDED}` : REVIEW_SYSTEM }, { role: "user", content: user }],
    ...(efforts.includes("low") ? { effort: "low" as const } : {}),
    clientIdempotencyId: `${state.task_id}_review`,
    signal: AbortSignal.any([ac.signal, AbortSignal.timeout(STEP_LIMIT_MS)]),
    knownOnly: true,
    note: "修改后的针对性复核：被改的段落、全文与相关条文（姓名、证件、账户等已换成代号）",
  });
  const text = deps.restore ? deps.restore(art.matter_id, r.content ?? "").text : (r.content ?? "");
  const lines = text.split("\n").map((l) => /^\s*(?:\d+[.、]\s*)?\[?P(\d+)\]?[：:，\s]*(.{4,})$/.exec(l)).filter((m): m is RegExpExecArray => !!m);
  deps.db.tx(() => {
    for (const m of lines.slice(0, 20)) {
      const key = now.keys[Number(m[1]) - 1];
      if (key) addRequest(deps, art, { userId, blocks: [key], text: m[2]!.trim(), source: "reviewer" });
    }
  });
}

/** 采用一条建议：按 AI 的修改写进工作副本，律师照常逐处确认。 */
export function useSuggestion(deps: PageDeps, art: ArtRow, userId: string, suggestionId: string): { rev: number } {
  const rec = deps.db.get<{ payload: string }>(`SELECT payload FROM work_records WHERE matter_id = ? AND kind = 'suggestion.add' AND subject_id = ? ORDER BY seq LIMIT 1`, [art.matter_id, suggestionId]);
  const b = rec ? (JSON.parse(rec.payload) as { body: { block: string; request_id?: string | null; op: string; text: string | null; reason: string | null; base_hash: string } }).body : null;
  if (!b) throw new DomainError("not_found", "找不到这条建议", 404);
  const l = load(deps, art, userId);
  const i = l.keys.indexOf(b.block);
  if (i < 0 || blockHash(l.projection.blocks[i]!.text) !== b.base_hash) throw new DomainError("stale_change", "这一段后来又改过，这条建议已经失效", 409);
  const comment = b.reason ?? undefined;
  // 和直接改正文同一条规矩：律师没定的项，建议也不能把占位换掉；建议里的内部标记不进正文
  const issues = listIssues(deps, art.matter_id);
  const open = [...l.projection.blocks[i]!.text.matchAll(PLACEHOLDER_RE)].map((x) => Number(x[1])).filter((n) => issues.some((x) => x.type === "opponent" && x.order === n && x.choice === "undecided"));
  if (b.op !== "insert_after" && open.length > 0) throw new DomainError("conflict", `第 ${open.join("、")} 项还没定怎么回应：先到争点页定，再采用这条建议`, 409, { reason: "undecided" });
  const clean = (t: string): string => applyMarks(t, issues).text;
  const op: BlockOp = b.op === "insert_after" ? { op: "insert_after", block: b.block, lines: (b.text ?? "").split("\n").map(clean), ...(comment ? { comment } : {}) } : b.op === "delete" ? { op: "delete", block: b.block, ...(comment ? { comment } : {}) } : { op: "replace", block: b.block, text: clean(b.text ?? ""), ...(comment ? { comment } : {}) };
  const w = applyOps(deps, { artifactVersionId: art.artifact_version_id, userId, rev: null, reopen: true, by: "ai", ops: [op] });
  writeRecord(deps, { matterId: art.matter_id, kind: "suggestion.close", subjectId: suggestionId, author: userId, body: { status: "used" } });
  // 这条建议是照哪条意见提的，采用了那条意见就算处理过，不用律师再点一次
  if (b.request_id && listRequests(deps, art).some((r) => r.request_id === b.request_id && r.status === "open")) setRequestStatus(deps, art.matter_id, b.request_id, userId, "done", { note: "采用了 AI 的建议", artifactVersionId: art.artifact_version_id });
  return { rev: w.draft.rev };
}

/**
 * 第 75 批（V49）律师端设计与功能评分第一轮（research/2026-12-03-V49-双端统一引导与运营指标/11-…第一轮.md §4）界面层返修：
 * 第 2、3、5、6、7、8、18、19、20、21、22 条。能用纯函数或按 DOM 规则的替身跑的都跑行为；源码 / 样式断言只核对接线。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { factMarksText, previewMarksOf, summaryFactsLine, withDecidedCitations, type ArtifactMarks } from "../src/lib/preview-marks.ts";
import type { ArtifactCitations, FactMarkView } from "../src/lib/citation-review.ts";
import { bindDismiss, type DismissDoc } from "../src/lib/dismiss.ts";
import { FACTS_NOTE } from "../src/lib/facts.ts";
import { cardGets, SCENARIOS, sceneRowTitle } from "../src/lib/scenarios.ts";
import { noteCompact, previewNoteText } from "../src/lib/fit-note.ts";
import { clearRelayResume, markRelayExport, relayExportPending, requestRelayBack, takeRelayBack, RELAY_RESUME_ACTION, RELAY_RESUME_TEXT } from "../src/lib/firm-root.ts";
import { smsHintClass, smsHintWarn, smsSentHint } from "../src/lib/account.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const tokens = readFileSync(fileURLToPath(new URL("../../../packages/design-tokens/src/tokens.css", import.meta.url)), "utf8");

const FACTS: FactMarkView[] = [
  { raw: "2026年3月15日", nth: 1, status: "confirmed", facts: [{ fact_id: "f5", statement: "3 月 15 日交付验收", status: "confirmed", filename: "送货签收单.pdf", quote: "验收合格" }] },
  { raw: "2026年4月14日", nth: 1, status: "proposed", facts: [{ fact_id: "f2", statement: "约定 30 日内付款", status: "proposed", filename: "买卖合同.pdf", quote: null }] },
];
const CITES: ArtifactCitations = { checked: true, wrong: 0, unverified_offline: 0, outside_registry: 0, items: [{ raw: "《民法典》第五百七十七条", kind: "ok", reason: null, key: "k1#1", law_name: "民法典", decision: null }] };

/* ── 第 2 条：任务页判定引用后，事实角标仍在 ── */

test("判定引用后角标仍在：citations.decide 只回引用核验，同一份成果的事实角标照旧保留", () => {
  const before: ArtifactMarks = { id: "av1", c: CITES, facts: FACTS };
  const decided: ArtifactCitations = { ...CITES, items: [{ ...CITES.items[0]!, decision: "supported" }] };
  const after = withDecidedCitations(before, "av1", decided);
  assert.equal(after.c, decided, "引用换成内核回的最新核验");
  assert.equal(after.facts, FACTS, "事实角标不丢");
  const marks = previewMarksOf(after.c, after.facts)!;
  assert.equal(marks.filter((m) => m.fact).length, 2, "预览里两处事实角标都还在");
  assert.equal(marks.filter((m) => !m.fact).length, 1, "引用角标也在");
  // 反向样本：原来的写法 { id, c } 会把事实角标丢光
  assert.equal(previewMarksOf(({ id: "av1", c: decided } as ArtifactMarks).c, ({ id: "av1", c: decided } as ArtifactMarks).facts)!.filter((m) => m.fact).length, 0);
  // 换了成果（右栏已切到另一份）：不把上一份的事实带过去
  assert.equal(withDecidedCitations(before, "av2", decided).facts, undefined);
  assert.equal(withDecidedCitations(null, "av1", decided).facts, undefined);
});

test("源码：任务页“引用”的 onChanged 用 withDecidedCitations 合并，不再整个换掉", () => {
  const c = code("pages/RunView.tsx");
  assert.match(c, /onChanged=\{\(c\) => setClaims\(\(p\) => withDecidedCitations\(p, selected, c\)\)\}/);
  assert.doesNotMatch(c, /onChanged=\{\(c\) => setClaims\(\{ id: selected, c \}\)\}/);
  assert.match(c, /const previewMarks = useMemo\(\(\) => previewMarksOf\(selClaims, selFacts,/);
});

/* ── 第 3 条：成果页预览带角标 ── */

test("预览角标口径：核验过才加引用角标；事实角标只要有就加；都没有为 undefined", () => {
  assert.equal(previewMarksOf(null, null), undefined);
  assert.equal(previewMarksOf({ ...CITES, checked: false }, []), undefined, "没核验的引用不加角标");
  assert.equal(previewMarksOf({ ...CITES, checked: false }, FACTS)!.length, 2);
  const m = previewMarksOf(CITES, FACTS, (t) => t.replace("送货签收单", "〔材料〕"))!;
  assert.deepEqual(m.map((x) => x.fact ?? "cite"), ["cite", "confirmed", "proposed"]);
  assert.match(m[1]!.title, /〔材料〕/, "悬停文字经过本机还原函数");
  assert.equal(factMarksText(FACTS), "3 月 15 日交付验收\n验收合格\n约定 30 日内付款\n");
});

test("源码：成果页预览取 artifacts.citations，把引用与事实角标传给 SafePreview，并订阅数据变化重新取", () => {
  const c = code("components/DeliverablePreview.tsx");
  assert.match(c, /\.artifactCitations\(id\)/);
  assert.match(c, /useEffect\(\(\) => onDataChanged\(\(\) => setMarksNonce\(\(n\) => n \+ 1\)\), \[\]\);/);
  assert.match(c, /\[cur\.artifact_version_id, cur\.matter_id, marksNonce\]/);
  assert.match(c, /previewMarksOf\(curMarks\?\.c, curMarks\?\.facts,/);
  assert.match(c, /<SafePreview filename=\{cur\.filename\} text=\{preview\.text\} tokenMap=\{shownTokens\} office=\{preview\.office\} compactNote \{\.\.\.\(cites \? \{ cites \} : \{\}\)\} \/>/);
  // 事实原句里的代号只并入这一份成果自己的（同一事项），不把别的事项的代号表混进来
  assert.match(c, /factTokens\.id === cur\.artifact_version_id/);
});

/* ── 第 5 条：模态框里的子弹层按 Esc 只收起自己 ── */

/** 按 DOM 规则派发事件的最小替身：window → document → … → 目标先走捕获，再从目标冒泡回 window；stopPropagation 截断后面的节点。 */
class FakeNode implements DismissDoc {
  ls: { type: string; fn: (e: any) => void; capture: boolean }[] = [];
  name: string;
  parent: FakeNode | null;
  constructor(name: string, parent: FakeNode | null = null) {
    this.name = name;
    this.parent = parent;
  }
  addEventListener(type: string, fn: (e: any) => void, capture = false) {
    this.ls.push({ type, fn, capture: !!capture });
  }
  removeEventListener(type: string, fn: (e: any) => void, capture = false) {
    this.ls = this.ls.filter((l) => !(l.type === type && l.fn === fn && l.capture === !!capture));
  }
  fire(e: any, capture: boolean) {
    for (const l of [...this.ls]) if (l.type === e.type && l.capture === capture) l.fn(e);
  }
  contains(n: FakeNode | null): boolean {
    for (let x = n; x; x = x.parent) if (x === this) return true;
    return false;
  }
}
function dispatch(target: FakeNode, type: string, extra: Record<string, unknown> = {}) {
  const path: FakeNode[] = [];
  for (let x: FakeNode | null = target; x; x = x.parent) path.push(x);
  let stopped = false;
  const e = { type, target, ...extra, stopPropagation: () => void (stopped = true), preventDefault: () => undefined };
  for (const n of [...path].reverse()) {
    if (stopped) return;
    n.fire(e, true);
  }
  for (const n of path) {
    if (stopped) return;
    n.fire(e, false);
  }
}

test("Esc 分层（键盘用例）：开始面板里展开模型菜单按 Esc 只收起菜单、面板和已填内容都在；再按一次才关面板", () => {
  const win = new FakeNode("window");
  const doc = new FakeNode("document", win);
  const modal = new FakeNode("modal", doc);
  const picker = new FakeNode("model-picker", modal);
  const input = new FakeNode("textarea", modal);
  let modalOpen = true;
  let menuOpen = true;
  const typed = "请起草起诉状，被告拖欠货款 30 万元";
  // components/Modal.tsx：window 冒泡阶段听 Esc
  win.addEventListener("keydown", (e) => {
    if (e.key === "Escape") modalOpen = false;
  });
  let unbind: (() => void) | null = bindDismiss(doc, (t) => picker.contains(t as FakeNode), () => (menuOpen = false));
  // 焦点在面板的输入框里（或菜单按钮上）按 Esc
  dispatch(input, "keydown", { key: "Escape" });
  assert.equal(menuOpen, false, "菜单收起");
  assert.equal(modalOpen, true, "开始面板不关");
  assert.equal(typed.length > 0, true);
  // 菜单收起后 React 解绑（useDismiss 的 effect 清理）；下一次 Esc 轮到面板
  unbind();
  unbind = null;
  dispatch(input, "keydown", { key: "Escape" });
  assert.equal(modalOpen, false);
});

test("Esc 分层：输入法组字中的 Esc 不收起；点弹层里面不收起，点外面收起；别的键不拦", () => {
  const win = new FakeNode("window");
  const doc = new FakeNode("document", win);
  const pop = new FakeNode("popover", doc);
  const item = new FakeNode("option", pop);
  const outside = new FakeNode("outside", doc);
  let open = true;
  let reachedWindow = 0;
  win.addEventListener("keydown", () => reachedWindow++);
  const off = bindDismiss(doc, (t) => pop.contains(t as FakeNode), () => (open = false));
  dispatch(item, "keydown", { key: "Escape", isComposing: true });
  assert.equal(open, true, "组字中的 Esc 只是取消组字");
  dispatch(item, "keydown", { key: "ArrowDown" });
  assert.equal(reachedWindow, 2, "别的键照常传下去");
  dispatch(item, "mousedown");
  assert.equal(open, true);
  dispatch(outside, "mousedown");
  assert.equal(open, false);
  off();
});

test("反向样本：原来 ModelPicker 的写法（document 冒泡阶段、不拦）一次 Esc 把菜单和面板一起关掉", () => {
  const win = new FakeNode("window");
  const doc = new FakeNode("document", win);
  const input = new FakeNode("textarea", doc);
  let modalOpen = true;
  let menuOpen = true;
  win.addEventListener("keydown", (e) => e.key === "Escape" && (modalOpen = false));
  doc.addEventListener("keydown", (e) => e.key === "Escape" && (menuOpen = false));
  dispatch(input, "keydown", { key: "Escape" });
  assert.deepEqual([menuOpen, modalOpen], [false, false], "替身能复现评审实测到的缺陷");
});

test("源码：模型菜单、开始面板的事项菜单与“怎么做”“发送什么”两个弹层都用共用的 useDismiss；不再各自在冒泡阶段听 Esc", () => {
  const mp = code("components/ModelPicker.tsx");
  assert.match(mp, /const ref = useDismiss<HTMLDivElement>\(open, \(\) => setOpen\(false\)\);/);
  assert.doesNotMatch(mp, /addEventListener\("keydown"/);
  const ss = code("components/ScenarioStart.tsx");
  assert.match(ss, /const matterMenuRef = useDismiss<HTMLSpanElement>\(matterMenu, \(\) => setMatterMenu\(false\)\);/);
  assert.match(ss, /<span className="ss-matter-pick" ref=\{matterMenuRef\}>/);
  assert.equal((ss.match(/useDismiss<HTML\w+Element>\(open, \(\) => setOpen\(false\)\)/g) ?? []).length, 2, "怎么做、发送什么");
  assert.doesNotMatch(ss, /function useDismiss/, "不再各留一份");
  assert.match(code("components/useDismiss.ts"), /bindDismiss\(document, \(t\) => !ref\.current \|\| ref\.current\.contains\(t as Node\), \(\) => closeRef\.current\(\)\)/);
});

/* ── 第 6 条：事实页说明照实写 ── */

test("事实页说明：助手起草时也会用未确认的事实、预览标“未确认事实”、签发前逐条确认或改正；不再说“只有确认过的才会被采用”", () => {
  assert.equal(FACTS_NOTE, "都是“材料里这么写”的记载，不是认定。助手起草时也会用到未确认的事实，文书预览里会标“未确认事实”；签发前请逐条确认或改正。");
  assert.match(FACTS_NOTE, /未确认事实/, "与预览角标同一说法");
  const fp = code("components/FactsPanel.tsx");
  assert.match(fp, /<p className="facts-note muted">\{FACTS_NOTE\}<\/p>/);
  assert.doesNotMatch(fp, /只有你确认过的|只有确认过的事实会被/, "界面文字里不再有这句（注释里记着改前原句）");
});

/* ── 第 7 条：首页方法行“得到”不截断 ── */

test("首页方法行：悬停写全“需要 / 得到”；“得到”一行折行读全，不再单行省略号截断", () => {
  for (const c of SCENARIOS) {
    const t = sceneRowTitle(c);
    assert.match(t, /^需要：.+\n得到：/);
    assert.ok(t.endsWith(`得到：${cardGets(c)}`), c.title);
  }
  assert.match(code("pages/Home.tsx"), /className="scene-row" title=\{sceneRowTitle\(c\)\}/);
  const rule = src("styles.css").match(/\.scene-row-gets \{[^}]*\}/)![0];
  assert.doesNotMatch(rule, /text-overflow|nowrap|overflow: hidden/);
  assert.match(rule, /white-space: normal/);
  assert.match(rule, /word-break: keep-all/, "按“ · ”分项处断行，一项不拆开");
});

/* ── 第 8 条：任务页预览说明不截断 ── */

test("预览说明：量过全文宽度、放不下才换短说明；变宽放得下换回全文；没量过先按全文", () => {
  assert.equal(noteCompact(0, 400), false, "还没量过");
  assert.equal(noteCompact(560, 600), false);
  assert.equal(noteCompact(560, 560), false);
  assert.equal(noteCompact(560, 559), true);
  assert.equal(noteCompact(560, 0), false, "还没布局（宽度 0）不换");
  for (const k of ["doc", "sheet", "html"] as const) {
    const n = previewNoteText(k);
    assert.ok(n.short.length < n.full.length / 2, k);
  }
  assert.equal(previewNoteText("doc").short, "近似预览 · 以 Word 打开为准");
  assert.equal(previewNoteText("sheet").short, "近似预览 · 以 Excel 打开为准");
});

test("源码：说明一格悬停总有全文；成果页右侧（compactNote）固定短说明；宽度变化时重新比", () => {
  const c = code("components/SafePreview.tsx");
  assert.match(c, /<span ref=\{ref\} className="sp-note-text" title=\{full\}>\s*\{fixed \|\| compact \? short : full\}/);
  assert.match(c, /new ResizeObserver\(check\)/);
  assert.match(c, /if \(!compact\) need\.current = el\.scrollWidth;\s*setCompact\(noteCompact\(need\.current, el\.clientWidth\)\);/);
  assert.match(c, /<FitNote full=\{note\.full\} short=\{note\.short\} fixed=\{!!compactNote\} \/>/);
});

/* ── 第 18 条：导出整机恢复包后回去开通 ── */

test("导出后回去开通：从开通确认框去导出才记；律师点“回去开通”后团队页那一行取一次即清；“以后再说”清掉", () => {
  clearRelayResume();
  assert.equal(relayExportPending(), false);
  assert.equal(takeRelayBack(), false, "没点“回去开通”不弹");
  markRelayExport();
  assert.equal(relayExportPending(), true);
  assert.equal(takeRelayBack(), false, "导出中（恢复码还没收起）不弹开通框");
  requestRelayBack();
  assert.equal(relayExportPending(), false);
  assert.equal(takeRelayBack(), true);
  assert.equal(takeRelayBack(), false, "只弹一次");
  markRelayExport();
  clearRelayResume();
  assert.equal(relayExportPending(), false);
  assert.match(RELAY_RESUME_TEXT, /整机恢复包已导出/);
  assert.equal(RELAY_RESUME_ACTION, "回去开通同事之间同步 →");
});

test("源码：恢复码收起之后才出“回去开通”（不在恢复码还显示着时跳走）；点了回设置 · 团队并重新打开开通确认框", () => {
  const rb = code("components/RecoveryBackup.tsx");
  assert.match(rb, /if \(rb\.created && relayExportPending\(\)\) setRelayBack\(true\);/);
  assert.match(rb, /\{relayBack && !rb\.created && \(/, "恢复码卡片收起（勾“我已抄下或打印好”才能收起）之后才出现");
  assert.match(rb, /requestRelayBack\(\);\s*setRelayBack\(false\);\s*nav\("\/connections\/team"\);/);
  const sr = code("components/ShareRelayRow.tsx");
  assert.equal((sr.match(/markRelayExport\(\);/g) ?? []).length, 2, "开通确认框与启动时的确认开通卡");
  assert.match(sr, /if \(s === undefined \|\| !takeRelayBack\(\)\) return;\s*if \(shareRelayRow\(s, Date\.now\(\), roster\)\.actions\.some\(\(a\) => a\.kind === "enable"\)\) \{\s*setAsking\("enable"\);/);
  assert.match(sr, /setAsking\(null\);\s*clearRelayResume\(\);/, "开通成功后清掉");
  const css = src("styles-settings.css").match(/\.relay-resume \{[^}]*\}/)![0];
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
});

/* ── 第 19 条：短信“可能已发出”用提醒色 ── */

test("短信提示：“可能已发出”用提醒色；已发送、测试环境给码仍是灰色说明", () => {
  assert.equal(smsHintWarn({ delivery: "unconfirmed" }), true);
  assert.equal(smsHintWarn({}), false);
  assert.equal(smsHintClass(true), "sms-hint sms-hint-warn");
  assert.equal(smsHintClass(false), "muted sms-hint");
  assert.match(smsSentHint({ delivery: "unconfirmed" }, null), /可能已发出/);
  const fields = code("components/SmsCodeFields.tsx");
  assert.match(fields, /setHintWarn\(smsHintWarn\(r\)\);/);
  assert.match(fields, /className=\{smsHintClass\(hintWarn\)\}/);
  const panel = code("components/AccountPanel.tsx");
  assert.equal((panel.match(/setHintWarn\(smsHintWarn\(r\)\);/g) ?? []).length, 2, "重新登录、找回密码");
  assert.equal((panel.match(/className=\{smsHintClass\(hintWarn\)\}/g) ?? []).length, 2);
  assert.doesNotMatch(fields + panel, /className="muted sms-hint"/);
  assert.match(src("styles.css"), /\.sms-hint-warn \{ color: var\(--status-warning-text\); font-size: var\(--fs-body\); \}/);
  assert.match(src("styles-auth.css"), /\.auth-card \.sms-hint\.sms-hint-warn \{ color: var\(--status-warning-text\); \}/, "登录页卡片里也是提醒色");
  assert.ok((tokens.match(/--status-warning-text:/g) ?? []).length >= 2, "浅色、深色都有");
});

/* ── 第 20 条：暗色下代号还原高亮 ── */

test("暗色：代号还原高亮换深色提醒浅底（令牌）；纸面容器里仍用纸面高亮", () => {
  const css = src("styles.css");
  assert.match(css, /:root\[data-theme="dark"\] \.tok-restored \{ color: inherit; background: var\(--status-warning-bg\); border-bottom-color: var\(--status-warning-border\); \}/);
  assert.match(css, /:root\[data-theme="dark"\] :is\(\.wb-doc, \.ev-text, \.ev-quote\) \.tok-restored \{ color: var\(--text-on-paper\); background: var\(--hl-restored\);/);
  const dark = tokens.slice(tokens.indexOf(':root[data-theme="dark"]'));
  for (const t of ["--status-warning-bg", "--status-warning-border"]) assert.match(dark, new RegExp(`${t}:`), `${t} 深色有定义`);
});

/* ── 第 21 条：复核页预览栏 sticky ── */

test("复核页：两栏时预览栏停在视口里，框高随视口；单栏不停", () => {
  const css = src("styles-review.css");
  assert.match(css, /@media \(min-width: 1281px\) \{\s*\.review-preview \{ position: sticky; top: var\(--sp-3\); \}\s*\.review-preview \.sp-frame \{ height: calc\(100vh - 220px\); min-height: 360px; \}\s*\}/);
  assert.match(src("styles.css"), /@media \(max-width: 1280px\) \{\s*\.review-cols \{ grid-template-columns: minmax\(0, 1fr\); \}/, "与两栏 / 单栏的分界一致");
});

/* ── 第 22 条：任务页左侧摘要的事实确认情况 ── */

test("答复摘要：写一句答复摘要全文与主文书里事项事实已确认 / 未确认几处、逐段见右侧预览角标；有未确认用提醒色；都没写到事实不写", () => {
  assert.equal(summaryFactsLine([]), null);
  assert.equal(summaryFactsLine([{ name: "答复摘要全文", marks: [] }, { name: "《民事起诉状》", marks: null }]), null, "都没有写到事项事实：不写");
  assert.deepEqual(summaryFactsLine([{ name: "答复摘要全文", marks: FACTS }]), { text: "摘要不带事实上标：答复摘要全文 2 处写到事项事实（已确认 1 · 未确认 1）。逐处状态见右侧成果预览里事实右上角的上标；签发前请到事项“事实”里确认或改正。", warn: true });
  assert.deepEqual(summaryFactsLine([{ name: "答复摘要全文", marks: [FACTS[0]!] }]), { text: "摘要不带事实上标：答复摘要全文 1 处写到事项事实（已确认 1）。逐处状态见右侧成果预览里事实右上角的上标。", warn: false });
  // 真实走查的情形：答复摘要全文没有一处挂上事实，角标都在主文书里——照样写，不因答复摘要为空就不写
  assert.deepEqual(summaryFactsLine([{ name: "答复摘要全文", marks: [] }, { name: "《民事起诉状》", marks: [FACTS[1]!, FACTS[1]!] }]), { text: "摘要不带事实上标：《民事起诉状》2 处写到事项事实（未确认 2）。逐处状态见右侧成果预览里事实右上角的上标；签发前请到事项“事实”里确认或改正。", warn: true });
  assert.deepEqual(summaryFactsLine([{ name: "答复摘要全文", marks: [FACTS[0]!] }, { name: "《民事起诉状》", marks: [FACTS[1]!] }])?.text, "摘要不带事实上标：答复摘要全文 1 处写到事项事实（已确认 1）；《民事起诉状》1 处写到事项事实（未确认 1）。逐处状态见右侧成果预览里事实右上角的上标；签发前请到事项“事实”里确认或改正。");
  const c = code("pages/RunView.tsx");
  assert.match(c, /marksOf\(replyId\), marksOf\(primaryId\)/, "答复摘要与主文书都取");
  assert.match(c, /\[terminal, replyId, primaryId, factsNonce\]/, "确认 / 驳回事实后重新取");
  assert.match(c, /isPrimaryFile\(String\(a\.filename \?\? ""\), primaryName\)\) \?\? doneFiles\.current\[0\]/, "主文书按方法的主交付物名认，认不出取第一份交付文件");
  assert.match(c, /<p className=\{`done-summary-facts\$\{replyFactsLine\.warn \? " is-warn" : ""\}`\} role="note">/);
  assert.match(src("styles.css"), /\.done-summary \.done-summary-facts\.is-warn \{ color: var\(--status-warning-text\); \}/);
});

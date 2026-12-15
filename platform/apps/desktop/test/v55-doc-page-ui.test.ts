/**
 * 成果页（V55 06 §5.1～§5.5、§5.8）：路由与入口、正文怎么切片显示、逐处取舍、直接改字与粘贴、AI 做完怎么说、
 * 两版合并与 Word 导回还差什么。不渲染 React：测纯函数与源码约束。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as D from "../src/lib/doc-page.ts";
import type { DocBlock, DocChange, ImportView } from "../src/api-doc.ts";
import { inboxGroups } from "../src/lib/home-inbox.ts";

const homeRows = (x: Record<string, unknown>): string | undefined => inboxGroups({ today: "2026-12-15", drafts: [], decide: [{ matter_id: "m", matter_title: "甲公司诉乙公司", ...x } as any], dates: [] })[0]?.rows[0]?.to;
const src = (f: string): string => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
const ch = (id: string, origin: DocChange["origin"], o: Partial<DocChange> = {}): DocChange => ({ id, kind: "edit", author: origin === "ai" ? "AI" : origin === "member" ? "王律师" : "对方律师", date: null, before: "甲", after: "乙", origin, author_id: origin === "member" ? "u2" : null, ...o });
const bl = (key: string, text: string, o: Partial<DocBlock> = {}): DocBlock => ({ index: 0, kind: "p", text, base: text, label: null, section: 0, cell: null, spans: [{ t: text }], key, no: 1, changes: [], issues: [], issue_source: null, ...o });
const page = (o: Record<string, unknown> = {}): any => ({ blocks: [], outside: [], requests: [], suggestions: [], running: null, names: { u2: "王律师" }, ...o });

test("路由：Word 到成果页、签发页，表格等到成果详情页；地址里带段落、导入稿、合并", () => {
  assert.equal(D.docHref("a1", "答辩状.docx"), "/doc/a1");
  assert.equal(D.docHref("a1", "测算表.xlsx"), "/review/a1");
  assert.equal(D.signHref("a1", "答辩状.DOCX"), "/signoff/a1");
  assert.equal(D.signHref("a1", null), "/review/a1");
  assert.deepEqual(D.parseDocTarget("a1"), { artifactId: "a1" });
  assert.deepEqual(D.parseDocTarget("a1?block=b%3A3&import=w1&merge=1"), { artifactId: "a1", block: "b:3", importId: "w1", merge: true });
});

test("入口只有一处主页面：成果列表、预览、搜索、执行页、首页退回、审查工作台、旧复核地址都到成果页", () => {
  assert.match(src("App.tsx"), /case "doc":/);
  assert.match(src("pages/Review.tsx"), /isWord\(data\.filename\)\) window\.location\.replace\(`#\/doc\//);
  assert.match(src("lib/search.ts"), /href: docHref\(x\.artifact_version_id, x\.filename\)/);
  assert.match(src("components/DeliverablePreview.tsx"), /onClick=\{toDoc\}>打开修改</);
  assert.match(src("pages/RunView.tsx"), /nav\(docHref\(revision\.artifact_version_id, revision\.filename\)\)/);
  assert.match(src("components/ReviewWorkbench.tsx"), /nav\(`\/doc\/\$\{msg\.artifact\}`\)\}>打开修订稿</);
  assert.equal(homeRows({ kind: "returned", artifact_version_id: "a9", filename: "答辩状.docx" }), "/doc/a9");
  assert.equal(homeRows({ kind: "returned", artifact_version_id: "a9", filename: "测算表.xlsx" }), "/review/a9");
});

test("正文切片：别人没处理的修改锁住；关掉“显示修改”只看改后的字；自己改的另有开关；占位单独标出", () => {
  const b = bl("b1", "付款三十日【第 3 项：回应方式待定】。", {
    changes: [ch("c1", "ai"), ch("c2", "self", { author: "我" })],
    spans: [{ t: "付款" }, { t: "二十", k: "del", c: "c1" }, { t: "三十", k: "ins", c: "c1" }, { t: "天", k: "del", c: "c2" }, { t: "日【第 3 项：回应方式待定】。", k: "ins", c: "c2" }],
  });
  const on = D.piecesOf(b, { marks: true, mine: false });
  assert.deepEqual(on.filter((p) => p.locked).map((p) => [p.t, p.mark]), [["二十", "del"], ["三十", "ins"]]);
  assert.equal(on.filter((p) => !p.gone).map((p) => p.t).join(""), b.text, "读回来的正文不含被删的字");
  assert.deepEqual(on.filter((p) => p.hole).map((p) => p.t), ["【第 3 项：回应方式待定】"]);
  assert.equal(on.some((p) => p.t === "天"), false, "没开“我改的”时不画自己的删除线");
  assert.equal(D.piecesOf(b, { marks: false, mine: false }).some((p) => p.mark), false);
  assert.equal(D.piecesOf(b, { marks: false, mine: true }).find((p) => p.t === "天")?.mark, "del");
});

test("不能直接改字的段说清原因；没变的段沿用原对象（大文书只重画变了的）", () => {
  assert.match(D.editBlock(bl("a", "字", { changes: [ch("c", "member", { kind: "delete_block" })] }))!, /先接受或拒绝/);
  assert.match(D.editBlock(bl("a", "字", { changes: [ch("c", "ai", { kind: "insert_block" })] }))!, /新加进来的/);
  assert.match(D.editBlock(bl("a", "上\n下"))!, /在 Word 里改/);
  assert.equal(D.editBlock(bl("a", "字", { changes: [ch("c", "ai")] })), null, "修改之外的字可以改");
  const old = [bl("a", "一"), bl("b", "二")];
  const next = D.shareBlocks(old, [bl("a", "一"), bl("b", "二改")]);
  assert.equal(next[0], old[0]);
  assert.notEqual(next[1], old[1]);
});

test("批量：同事的可以一次接受或拒绝；AI 和外部的只能一次拒绝，接受要一处一处来", () => {
  const p = page({ blocks: [bl("a", "字", { changes: [ch("1", "ai"), ch("2", "ai"), ch("3", "member"), ch("4", "member"), ch("5", "external"), ch("6", "external"), ch("7", "self")] })] });
  const rows = D.scopeRows(p);
  assert.deepEqual(rows.map((r) => [r.label, r.n, r.accept !== null]), [["AI", 2, false], ["王律师", 2, true], ["外部", 2, false]]);
  assert.equal(D.pendingList(p).length, 6, "自己改的不算没处理");
  assert.equal(D.nextAfter(["a", "b", "c"], "b", ["a", "c"]), "c");
  assert.equal(D.nextAfter(["a", "b"], "b", ["a"]), "a");
});

test("改后接受：只换这一处的字；回车分段；粘贴多段、太多段", () => {
  const b = bl("b", "应付违约金三万元。", { changes: [ch("c", "ai")], spans: [{ t: "应付违约金" }, { t: "五", k: "del", c: "c" }, { t: "三", k: "ins", c: "c" }, { t: "万元。" }] });
  assert.equal(D.acceptedText(b, "c", "四"), "应付违约金四万元。");
  assert.equal(D.acceptedText(b, "没有", "四"), null);
  assert.deepEqual(D.splitOps("b", "前后", 1), [{ op: "replace", block: "b", text: "前" }, { op: "insert_after", block: "b", lines: ["后"] }]);
  assert.deepEqual(D.splitOps("b", "前后", 2), [{ op: "insert_after", block: "b", lines: [""] }]);
  assert.deepEqual(D.pasteOps("b", "前后", 1, 1, "一\r\n"), { text: "前一后" });
  assert.deepEqual(D.pasteOps("b", "前后", 1, 1, "一\n\n二\n三"), [{ op: "replace", block: "b", text: "前一" }, { op: "insert_after", block: "b", lines: ["二", "三后"] }]);
  assert.deepEqual(D.pasteOps("b", "", 0, 0, Array(D.PASTE_MAX + 1).fill("行").join("\n")), { tooMany: D.PASTE_MAX + 1 });
});

test("AI 做完只报这一轮：以前留着的修改不算；放进建议里的不算没改成；没改成的另说", () => {
  const run = { task_id: "t", started_at: "", request_id: "r1", blocks: [], queue: ["r2"], done: 0, changed: 0 };
  const old = bl("a", "旧", { changes: [ch("1", "ai")] });
  const before = page({ blocks: [old], running: run, requests: [{ request_id: "r1", status: "open" }, { request_id: "r2", status: "open" }, { request_id: "r9", status: "open" }] });
  const batch = D.trackRun(null, before, before)!;
  const made = bl("b", "新", { changes: [ch("2", "ai", { after: "丙" })] });
  const good = D.runResult(batch, page({ blocks: [old, made], requests: [{ request_id: "r1", status: "done" }, { request_id: "r2", status: "open" }, { request_id: "r9", status: "open" }], suggestions: [{ suggestion_id: "s1", block: "a" }] }));
  assert.deepEqual(good, { text: "改好了 1 处；1 条改法没有直接改进正文，放在右侧“AI 的建议”里", bad: false, go: "c:2" });
  const bad = D.runResult(batch, page({ blocks: [old], requests: [{ request_id: "r1", status: "open" }] }));
  assert.deepEqual([bad.text, bad.bad], ["1 条意见没有改成，原因写在意见上", true]);
  assert.match(D.runResult(batch, page({ blocks: [old] })).text, /没有要改的字/);
});

test("AI 不能动别人没处理的段，说清是谁的；AI 自己的可以重改", () => {
  const p = page({ blocks: [bl("a", "字", { no: 3, changes: [ch("1", "member")] }), bl("b", "字", { changes: [ch("2", "ai")] })] });
  assert.equal(D.runBlocked(["a"], p), "第 3 段有王律师未处理的修改，先处理再让 AI 改。");
  assert.equal(D.runBlocked(["b"], p), null);
});

test("署名与代录：AI、我、同事、外部；别人替他录入的写代录", () => {
  assert.equal(D.authorLabel(ch("1", "ai"), {}), "AI");
  assert.equal(D.authorLabel(ch("1", "member"), { u2: "王律师" }), "王律师");
  assert.deepEqual(D.raisedBy({ source: "member", raised_by: "u3", raised_name: null, entered_by: "me" }, { u3: "李合伙人" }, "me"), { who: "李合伙人", proxy: "我代录" });
});

test("Word 导回：没说谁改的、没看完、没选完都不能导入；认不出从哪版导出的先选", () => {
  const plan = { look: [{ id: "l1", kind: "untracked" }, { id: "l2", kind: "part" }], conflicts: [{ id: "x1" }] };
  const v = { import_id: "w", needs_base: false, plan } as unknown as ImportView;
  const d = { who: null, authors: {}, commentBy: null, seen: ["l1"], conflicts: {} };
  assert.deepEqual(D.importMissing(v, d), ["说明是谁改的", "看过剩下的 1 处", "选完剩下的 1 段"]);
  assert.deepEqual(D.importMissing(v, { ...d, who: { user_id: "u2" }, seen: ["l1", "l2"], conflicts: { x1: { take: "text", text: " " } } }), ["选完剩下的 1 段"], "自己写的不能是空的");
  assert.deepEqual(D.importMissing(v, { ...d, who: { user_id: "u2" }, seen: ["l1", "l2"], conflicts: { x1: { take: "theirs" } } }), []);
  assert.deepEqual(D.importMissing({ ...v, needs_base: true } as ImportView, d), ["选这份文件是从哪一版导出的"]);
});

test("材料区识别修改稿：问一句再决定；选“当作材料”不改稿子；多于 5 份不逐份打扰", () => {
  const s = src("lib/word-offer.ts");
  assert.match(s, /export const OFFER_MAX = 5;/);
  assert.match(s, /yes: "作为新版本导入"/);
  assert.match(s, /no: "当作材料导入"/);
  assert.match(src("pages/Matter.tsx"), /offerAsVersion\(matterId, files\)/);
  assert.match(src("pages/Home.tsx"), /offerAsVersion\(matterId, files/);
  assert.match(src("components/MaterialPicker.tsx"), /p\.offerVersion && p\.matterId && mode === "import"/);
});

test("只用其中一版：写明另一版哪几段的几处不会进来；同步状态照实写", () => {
  assert.equal(D.lossText("王律师", [{ key: "a", kind: "changed", before: "", after: "", no: 6 }, { key: "b", kind: "removed", before: "x", after: "", no: null }], 4), "王律师在第 6 段的 2 处修改不会进入第 4 版（其中 1 处是删段）。");
  const t = { team: true, held: false, blocked: false, pending: 0, at: null };
  assert.equal(D.syncText({ ...t, team: false }), "仅本机");
  assert.equal(D.syncText({ ...t, held: true }), "仅本机，还没给同事看");
  assert.equal(D.syncText({ ...t, blocked: true }), "仅本机，团队同步没有开通");
  assert.equal(D.syncText({ ...t, pending: 2 }), "等待同步");
});

test("占位：没定的和定了还没写的分开数；指到第一处没定的", () => {
  assert.deepEqual(D.holesOf([bl("a", "【第 1 项：待写出】"), bl("b", "【第 3 项：回应方式待定】")]), { open: 1, decided: 1, firstOpen: "b" });
});

test("源码约束：只有当前段可编辑、只收纯文字；没连上时恢复后自动再存；旧地址不留两个入口", () => {
  const body = src("components/DocBody.tsx");
  assert.match(body, /plaintext-only/);
  assert.match(src("styles-doc.css"), /content-visibility: auto/);
  const doc = src("pages/Doc.tsx");
  assert.match(doc, /if \(lost\.current\.size > 0\) \{/);
  assert.match(doc, /nav\(`\/signoff\/\$\{r\.id\}`\)/);
  assert.match(doc, /nav\(`\/export\/\$\{id\}`\)/);
  for (const f of ["pages/Doc.tsx", "components/DocBody.tsx", "components/DocSide.tsx", "components/DocMerge.tsx", "components/DocImport.tsx", "components/DocConflicts.tsx", "lib/word-offer.ts"])
    assert.doesNotMatch(src(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""), /["“>][^"<]*(即将推出|保证|不漏|V55|D-\d{3})/, f);
});

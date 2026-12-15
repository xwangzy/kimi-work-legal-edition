/** V55 恢复范围：事项输入框与记录、目标篇幅、听写、另存到律所文件夹、诊断包清单、不能用 AI 的原因。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { aiBlockOfError, aiBlockTarget, aiStopped } from "../src/lib/ai-block.ts";
import { copyLine, layoutOptions, saveLabel, toRetry } from "../src/lib/archive.ts";
import { packageRows, packagesNote } from "../src/lib/diag-packages.ts";
import { DICTATION_NOTE, dictationWay, readDictation, writeDictation } from "../src/lib/dictation.ts";
import { customTarget, lengthText, overText, targetOf, targetText, valueOf } from "../src/lib/length-target.ts";
import { askPlaceholder, byDay, dayLabel, fileHref, followLead, plainLead, turnHref, turnState, viewingFor, viewingKey } from "../src/lib/matter-ask.ts";
import { RUN_STATUS_LABELS } from "../src/lib/labels.ts";

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
/** 数字里的窄空格写成普通空格再比。 */
const sp = (s: string) => s.replace(/\u202f/g, " ");
const fd = createRequire(import.meta.url)("../electron/file-dialogs.cjs");

test("正在看什么：争点、期限带当前那一项，看过材料带那一份，没有单一对象的页不带", () => {
  assert.deepEqual(viewingFor("issues", "iss_1", null), { kind: "issue", id: "iss_1" });
  assert.deepEqual(viewingFor("issues", null, null), { kind: "issues" });
  assert.deepEqual(viewingFor("deadlines", "srv_1", null), { kind: "service", id: "srv_1" });
  assert.deepEqual(viewingFor("materials", null, "dv_1"), { kind: "document", id: "dv_1" });
  assert.equal(viewingFor("artifacts", null, null), null);
  assert.equal(viewingKey(null), "");
  assert.notEqual(viewingKey({ kind: "issue", id: "a" }), viewingKey({ kind: "issue", id: "b" }));
});

test("输入框的话：能接着说时写出接着哪件事；没有材料如实说", () => {
  const c = { viewing: null, follow: { run_id: "r", document_version_ids: [], title: "写答辩状" }, live: null, ai_block: null };
  assert.match(askPlaceholder(c, false), /^接着说/, "接着哪件事写在输入框上面那一行，不重复");
  assert.doesNotMatch(askPlaceholder(c, true), /接着/);
  assert.doesNotMatch(askPlaceholder(null, false), /接着/);
  assert.match(followLead("写答辩状", 2), /同上次的 2 份/);
  assert.match(plainLead(0), /还没有材料/);
});

test("记录：按天分组、做完的不写状态、点回原处", () => {
  const now = new Date(2026, 11, 16, 10);
  const at = (d: number, h = 9) => new Date(2026, 11, d, h).toISOString();
  assert.equal(dayLabel(at(16, 0), now), "今天");
  assert.equal(dayLabel(at(15, 23), now), "昨天");
  assert.equal(dayLabel(at(3), now), "12 月 3 日");
  assert.equal(dayLabel(new Date(2025, 11, 3).toISOString(), now), "2025 年 12 月 3 日");
  const th = (id: string, last_at: string) => ({ id, title: id, last_at, turns: [], follow: null });
  assert.deepEqual(byDay([th("a", at(16)), th("b", at(16, 1)), th("c", at(15))], now).map((g) => [g.day, g.threads.map((t) => t.id)]), [["今天", ["a", "b"]], ["昨天", ["c"]]]);
  assert.equal(turnState({ status: "succeeded" }, RUN_STATUS_LABELS), null);
  assert.equal(turnState({ status: "waiting_input" }, RUN_STATUS_LABELS)!.tone, "you");
  assert.equal(turnState({ status: "failed" }, RUN_STATUS_LABELS)!.tone, "bad");
  const f = { artifact_version_id: "av1", title: "x", filename: "答辩状.docx", kind: "draft", version: 1, latest: true };
  assert.equal(turnHref({ kind: "run", id: "r1", files: [f], artifact_version_id: null }, "m1"), "/run/r1/m1");
  assert.equal(turnHref({ kind: "edit", id: "e1", files: [], artifact_version_id: "av9" }, "m1"), "/doc/av9");
  assert.equal(fileHref(f, { kind: "run", id: "r1" }, "m1"), "/doc/av1");
  assert.equal(fileHref({ ...f, filename: "清单.xlsx" }, { kind: "run", id: "r1" }, "m1"), "/run/r1/m1");
});

test("一套识别：首页与事项输入框共用 pickMethod，不各写一套；发起前都有一行确认", () => {
  for (const f of ["pages/Home.tsx", "components/MatterAsk.tsx"]) {
    assert.match(src(f), /pickMethod\(/, f);
    assert.doesNotMatch(src(f), /matchIntent\(|suggestScenario\(/, `${f} 不该自己认方法`);
  }
  assert.match(src("components/MatterAsk.tsx"), /followOf: f\.run_id/, "接着说沿用原会话");
});

test("目标篇幅：下拉与自己填都收得住；超了才说，别的不打扰", () => {
  assert.deepEqual(targetOf("keep"), { keep: true });
  assert.deepEqual(targetOf("3000"), { max: 3000 });
  assert.equal(targetOf(""), null);
  assert.equal(valueOf({ max: 2000 }), "2000");
  assert.equal(sp(targetText({ max: 3000 })), "不超过 3 000 字");
  assert.equal(targetText({ keep: true }), "别再变长");
  assert.deepEqual(customTarget("2,500 字"), { target: { max: 2500 } });
  for (const bad of ["", "0", "99", "三千", "1e5", "-300", "1000000"]) assert.ok("error" in customTarget(bad), bad);
  const l = { chars: 1240, delta: -320, check: null };
  assert.equal(sp(lengthText(l)), "1 240 字，比上一版少 320 字");
  assert.equal(sp(lengthText({ ...l, delta: null })), "1 240 字");
  assert.equal(lengthText({ chars: null, delta: null, check: null }), "");
  assert.equal(sp(overText({ ...l, check: { target: { max: 1000 }, limit: 1000, chars: 1240, over: 240 } })), "超过定的 1 000 字，多 240 字");
  assert.equal(overText({ ...l, check: { target: { max: 2000 }, limit: 2000, chars: 1240, over: 0 } }), "");
});

test("听写：只有苹果客户端给按钮，其余只给按键提示；缺省关；写明应用不录音不上传", () => {
  assert.deepEqual(dictationWay("darwin", true), { kind: "button" });
  for (const [p, c] of [["darwin", false], ["win32", true], [undefined, false]] as const) assert.equal(dictationWay(p, c).kind, "hint", String(p));
  assert.match((dictationWay("win32", true) as { text: string }).text, /Win \+ H/);
  assert.match(DICTATION_NOTE, /不录音、不上传/);
  const m = new Map<string, string>();
  const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  assert.equal(readDictation(s), false);
  writeDictation(true, s);
  assert.equal(readDictation(s), true);
  writeDictation(false, s);
  assert.equal(m.size, 0);
  for (const f of ["components/Dictate.tsx", "lib/dictation.ts"]) assert.doesNotMatch(src(f), /getUserMedia|MediaRecorder|SpeechRecognition/, f);
});

test("另存：没存成的说原因、可重试；存过的不重复存；文件夹只认选中的句柄，不认页面给的路径", () => {
  const ok = { form: "internal" as const, state: "saved" as const, where: "甲诉乙/答辩状.docx", code: null, message: null };
  const bad = { form: "external" as const, state: "failed" as const, where: null, code: "offline", message: "网络盘连不上" };
  assert.equal(copyLine(ok), "内部稿已存：甲诉乙/答辩状.docx");
  assert.equal(copyLine(bad), "对外版没存成：网络盘连不上");
  assert.deepEqual(toRetry([ok, bad], ["internal", "external"]), ["external"]);
  assert.equal(saveLabel([ok, bad], ["internal", "external"]), "重试");
  assert.equal(saveLabel([], ["internal"]), "存到律所文件夹");
  assert.match(layoutOptions({ firm_layout: "year_matter" })[0]!.label, /按本所建议：年份下再按事项/);
  assert.match(layoutOptions({ firm_layout: null })[0]!.label, /缺省/);
  const store = fd.createHandleStore();
  const h = store.issue("folder", "/Users/x/律所归档");
  assert.equal(fd.resolveFileParams("archive.set", { folder_handle: h, dir: "/etc" }, store).params.dir, "/Users/x/律所归档");
  assert.equal(fd.resolveFileParams("archive.set", { dir: "/etc" }, store).params.dir, undefined);
  assert.equal(fd.resolveFileParams("archive.set", { folder_handle: h }, store).error.code, "validation", "句柄只用一次");
});

test("已上传的诊断包：以云端为准，没查到就只说本机知道的，不猜", () => {
  const cloud = [{ ticket: "SUP-AB12-CD34", uploaded_at: "2026-12-15T01:00:00Z", bytes: 2048, expires_at: "2026-12-22T01:00:00Z" }];
  const u = (id: string, ticket: string | null, status: "sent" | "failed" | "unknown", at: string) => ({ upload_id: id, ticket, bytes: 2048, status, created_at: at });
  const local = [u("1", "SUP-AB12-CD34", "sent", "2026-12-15T01:00:00Z"), u("2", "SUP-ZZ12-CD34", "sent", "2026-12-01T01:00:00Z"), u("3", null, "failed", "2026-12-16T01:00:00Z"), u("4", "SUP-YY12-CD34", "unknown", "2026-12-14T01:00:00Z")];
  const rows = packageRows(cloud, local);
  assert.deepEqual(rows.map((r) => [r.ticket, r.text, r.removable]), [
    [null, "没有送出", false],
    ["SUP-AB12-CD34", "客服那边还留着，12 月 22 日自动删除", true],
    ["SUP-YY12-CD34", "客服那边没有这一份", false],
    ["SUP-ZZ12-CD34", "客服那边已经没有了", false],
  ]);
  const off = packageRows(null, local);
  assert.ok(off.every((r) => !r.removable));
  assert.equal(off.find((r) => r.ticket === "SUP-YY12-CD34")!.text, "不确定送到没有");
  assert.equal(packagesNote(null), "");
  assert.match(packagesNote("support_connect_failed"), /没连上客服/);
  assert.match(packagesNote("old_service"), /还不能查看和删除/);
});

test("不能用 AI：按代码去该去的地方；断网只提示不拦；不按中文猜", () => {
  const b = (to: string | null, code = "x", soft = false) => ({ code, text: "…", next: to ? { to: to as "basis", label: "…" } : null, soft });
  assert.equal(aiBlockTarget(b("basis"), "m 1")!.path, "/matter/m%201/basis");
  assert.equal(aiBlockTarget(b("usage"), "m")!.path, "/connections/usage");
  assert.equal(aiBlockTarget(b("login"), "m")!.refreshAccount, true);
  assert.equal(aiBlockTarget(b(null), "m"), null);
  assert.equal(aiStopped(b(null, "offline", true)), false);
  assert.equal(aiStopped(b("basis")), true);
  assert.equal(aiBlockOfError({ detail: { ai_block: b("basis", "no_basis") } })!.code, "no_basis");
  assert.equal(aiBlockOfError({ message: "没有记录依据" }), null);
});

test("新电脑确认：云端没报出这项能力时整行不出现；只对个人", () => {
  assert.match(src("components/NewDeviceConfirm.tsx"), /if \(!v\?\.supported\) return null;/);
  assert.match(src("components/AccountPanel.tsx"), /me\?\.personal && <NewDeviceConfirm/);
});

test("底部输入框不被上手浮标盖住：事项页只留圆点、停在输入框上方的空白里；最后一行不藏在输入框后面", () => {
  assert.match(src("components/GuideCoach.tsx"), /COMPACT_PAGES[^\n]*"matter"/);
  const css = src("styles-ask.css");
  assert.match(css, /:root:has\(\.ask-dock\) \.coach \{[^}]*bottom: calc\(var\(--ask-dock-h/);
  assert.match(css, /:root:has\(\.ask-drawer\) \.coach \{ display: none; \}/);
  assert.match(css, /\.main-wide\.has-ask > \* \{ flex-shrink: 0; \}/);
  assert.match(src("components/MatterAsk.tsx"), /setProperty\("--ask-dock-h"/);
});

/**
 * 第 78 批（D-379）：通用办公的律师端——Chat 侧五个入口与路由、主进程只换句柄（选附件 → path、选保存位置 → save_path）、
 * 只转发合规的 office.changed、页面发出前有确认卡、不出现研发用语。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

import { OFFICE_ATTACH_EXTENSIONS } from "../src/api.ts";
import { modelLabel } from "../src/lib/firm-usage.ts";

const require = createRequire(import.meta.url);
const src = (f: string) => readFileSync(join(import.meta.dirname, "../src", f), "utf8");
const fd = require("../electron/file-dialogs.cjs") as {
  createHandleStore(): { issue(kind: string, p: string): string };
  resolveFileParams(method: string, params: unknown, store: unknown): { params?: Record<string, unknown>; error?: { code: string } };
  openableSaved(method: string, params: unknown, reply: unknown): string | null;
};

test("路由：#/office/new/<类型> 与 #/office/<本机任务>；认不出的落到新建；⌘K 在办公页回到同类型新建", () => {
  const app = src("App.tsx");
  assert.match(app, /\| \{ page: "office"; mode\?: OfficeMode; jobId\?: string \}/);
  assert.match(app, /if \(a === "new"\) return isOfficeMode\(b\) \? \{ page: "office", mode: b \} : \{ page: "office" \};/);
  assert.match(app, /return a && \/\^ofc_\[0-9a-f\]\{32\}\$\/\.test\(a\) \? \{ page: "office", jobId: a \} : \{ page: "office" \};/);
  assert.match(app, /if \(r\.page === "office"\) return nav\(`\/office\/new\/\$\{r\.mode \?\? "ppt"\}`\);/);
});

test("侧栏：办公页属于 Chat 侧；五个入口只在本机启用了通用办公时出现；办公任务列表随 office.changed 刷新", () => {
  const sb = src("components/Sidebar.tsx");
  assert.match(sb, /route\.page === "chat" \|\| route\.page === "office" \? "chat" : "work"/);
  for (const [mode, label] of [["ppt", "PPT"], ["doc", "文档"], ["sheet", "表格"], ["research", "深度研究"], ["design", "设计"]]) assert.match(sb, new RegExp(`mode: "${mode}", label: "${label}"`));
  assert.match(sb, /officeJobs !== null &&\s*OFFICE_NAV\.map/);
  assert.match(sb, /m\?\.type === "office\.changed"/);
});

test("主进程：选附件只给一次性句柄，换成 path 交内核；保存只认对话框选定的位置（渲染进程自带的路径一律剥掉）；保存后可打开 PPT", () => {
  const store = fd.createHandleStore();
  const h = store.issue("open", "/Users/x/文档/总结.docx");
  assert.deepEqual(fd.resolveFileParams("office.stage", { file_handle: h, path: "/etc/passwd" }, store).params, { path: "/Users/x/文档/总结.docx", filename: "总结.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  assert.equal(fd.resolveFileParams("office.stage", { file_handle: h }, store).error?.code, "validation", "句柄只能用一次");
  const s = store.issue("save", "/Users/x/桌面/汇报.pptx");
  assert.deepEqual(fd.resolveFileParams("office.file", { job_id: "ofc_x", turn: 1, output: "汇报.pptx", save_handle: s, save_path: "/tmp/evil" }, store).params, { job_id: "ofc_x", turn: 1, output: "汇报.pptx", save_path: "/Users/x/桌面/汇报.pptx" });
  // 渲染进程送来的 path 一律剥掉：产出文件必须用 output 指定（接口与客户端都用 output；path、file 都在主进程的剥离名单里）
  assert.equal(fd.resolveFileParams("office.file", { job_id: "ofc_x", turn: 1, path: "汇报.pptx" }, store).params!.path, undefined);
  assert.doesNotMatch(src("api.ts"), /"office\.file", \{[^}]*\b(?:path|file):/);
  assert.equal(fd.openableSaved("office.file", { save_path: "/Users/x/桌面/汇报.pptx" }, { ok: true, result: { saved: true } }), "/Users/x/桌面/汇报.pptx");
  assert.equal(fd.openableSaved("office.file", { save_path: "/Users/x/桌面/a.sh" }, { ok: true, result: { saved: true } }), null);
});

test("主进程只转发合规的 office.changed（任务编号格式、状态白名单），不转发其他字段", () => {
  const main = readFileSync(join(import.meta.dirname, "../electron/main.cjs"), "utf8");
  assert.match(main, /msg\.type === "office\.changed" && typeof msg\.job_id === "string" && \/\^ofc_\[0-9a-f\]\{32\}\$\/\.test\(msg\.job_id\) && \["queued", "running", "ready", "failed", "closed"\]\.includes\(msg\.status\)/);
  assert.match(main, /win\.webContents\.send\("kwl:event", \{ type: "office\.changed", job_id: msg\.job_id, status: msg\.status \}\)/);
});

test("页面：发出前有确认卡（发出的内容、发给谁、留在哪里、用时与额度）；附件里核对不了的地方（嵌着的图片、没认出文字的页）提醒先看过；命中事项给“到事项中处理”", () => {
  const p = src("pages/Office.tsx");
  assert.match(p, /<dt>发出的内容<\/dt>/);
  assert.match(p, /<dt>发给谁<\/dt>/);
  assert.match(p, /<dt>留在哪里<\/dt>/);
  assert.match(p, /附件里有本机核对不了的地方：请打开看过/);
  // V55 G0②：没开通的点开是说明页；个人首次先看告知；图片不在可选类型里
  assert.match(p, /if \(configured && access\?\.a\.state === "closed"\) return <OfficeClosed/);
  assert.match(p, /disabled=\{configured === false \|\| needsNotice\}/);
  assert.deepEqual(OFFICE_ATTACH_EXTENSIONS, ["docx", "xlsx", "pptx", "pdf", "md", "txt", "csv"]);
  assert.match(p, /到事项「\{m\.title\}」中处理/);
  assert.match(p, /ensureAiNotice\(api\.aiNotice, api\.ackAiNotice, "office"\)/);
  // 没做成的一轮可以在同一任务里重新提要求
  assert.match(p, /const canRevise = job\.status === "ready" \|\| job\.status === "failed";/);
});

test("用量：托管智能体的计费别名给用途名（旧云端不带 label 时也不露别名）", () => {
  assert.equal(modelLabel("kha-office"), "通用办公（PPT、文档等）");
  assert.equal(modelLabel("kha-research"), "专业数据库检索");
});

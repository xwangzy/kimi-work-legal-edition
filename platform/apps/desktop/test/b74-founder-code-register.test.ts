/**
 * 第 74 批（V48）修复 FX7 · QB-7 客户端：登录页“使用开通码”遇到要求账号登录的律所（云端答 account_required，码没有认领、没有用掉），
 * 不在本机开通，带着这个码转到注册页（码框展开、已填好），并说清为什么；注册即成为创始管理员（与注册页填码同一路径）。
 * 运营控制台：律所根已登记、没有任何管理员账号的客户，“开通”一栏给“重置开通…”（客户运营、危险、输入客户编号确认）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { needsAccountFor } from "../src/lib/account.ts";
import { auditSentence } from "../src/lib/firm-usage.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("needsAccountFor：只认 detail.reason = account_required", () => {
  assert.equal(needsAccountFor({ detail: { reason: "account_required", next: "register" } }), true);
  for (const e of [{ detail: { reason: "code_invalid" } }, new Error("x"), null, undefined, { detail: {} }]) assert.equal(needsAccountFor(e), false);
});

test("接线：“使用开通码”遇 account_required → 带着码转注册页（码框展开、已填好、说明为什么）；其余错误照旧写在本页", () => {
  const a = src("pages/Activate.tsx");
  assert.match(a, /if \(needsAccountFor\(e\)\) return onNeedAccount\(code, NEEDS_ACCOUNT_NOTE\);/);
  assert.match(a, /onNeedAccount=\{\(code, message\) => \{\s*setCodeForRegister\(code\);\s*go\("register"\);\s*setNote\(message \|\| NEEDS_ACCOUNT_NOTE\);/);
  assert.match(a, /onLogin=\{\(\) => go\("login"\)\} code0=\{codeForRegister\} key=\{codeForRegister \|\| "plain"\} \/>/, "换了码即重建注册表单（码框按新码展开）");
  assert.match(a, /const \[code, setCode\] = useState\(p\.code0 \?\? ""\);/);
  assert.match(a, /const \[more, setMore\] = useState\(f\.code === "required" \|\| !!p\.code0\);/, "码框展开");
  assert.match(a, /const NEEDS_ACCOUNT_NOTE = "这家律所要用账号登录：请在这里注册账号，开通码已帮你填好，注册完成即开通（码没有用掉）。";/);
});

test("律所的操作记录：中软重置了开通写成一句话", () => {
  const s = auditSentence({ action: "tenant.activation_reset", actor: { kind: "ops", id: "stf_x" }, target: "ten_x", result: "ok", detail: { devices: 1, seats: 1, codes: 1, join_requests: 0 } } as never);
  assert.equal(s.what, "重置了本所的开通（作废了之前登记的 1 台电脑）");
  assert.equal(s.known, true);
});

test("运营控制台“开通”一栏：根已登记、没有管理员账号时给“重置开通…”（tenant.manage、危险、输入客户编号确认、调 activation-reset）", () => {
  const t = readFileSync(fileURLToPath(new URL("../../console/pages/tenants.js", import.meta.url)), "utf8");
  assert.match(t, /d\.activation_reset\?\.allowed/);
  assert.match(t, /btn\("重置开通…", \(\) => resetActivation\(t, reload\), \{ size: "sm", kind: "danger", disabled: !can\("tenant\.manage"\), title: needs\("tenant\.manage"\) \}\)/);
  assert.match(t, /typeToConfirm: t\.tid,/);
  assert.match(t, /run: \(\) => api\.post\(`\$\{api\.T\(t\.tid\)\}\/activation-reset`, \{ confirm: t\.tid \}\),/);
  assert.match(t, /"tenant\.activation_reset": "重置开通",/);
});

/**
 * 第 74 批（V48，10a F-1）客户端：注册页的“邀请码或开通码”接受 16 位团队邀请码（凭它注册即进入团队），位数不对就地说原因。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { codeLengthOk, registerCodeHint, registerCodeLengthOk } from "../src/lib/account.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("F-1：注册码认 12 / 16 / 20 / 36 位（16 位 = 团队邀请码）；“直接输入码”与旧云端照旧只认 20 / 36", () => {
  assert.equal(registerCodeLengthOk("ABCD-EFGH-JKMN-PQRS"), true, "团队邀请码 16 位");
  assert.equal(registerCodeLengthOk("abcdefghjkmnpqrs"), true, "小写、不带连字符也认");
  assert.deepEqual(["ABCD-EFGH-JKMN", "A".repeat(20), "A".repeat(36), "A".repeat(13), "A".repeat(15), "A".repeat(17)].map(registerCodeLengthOk), [true, true, true, false, false, false]);
  assert.equal(codeLengthOk("ABCD-EFGH-JKMN-PQRS"), false, "直接输入码（兑换）不认团队邀请码");
});

test("F-1：码框下就地说明——空码不说；团队邀请码说清注册后进哪里；位数不对写现在几位与各种码的位数；旧云端按旧口径", () => {
  assert.equal(registerCodeHint("", false), null);
  assert.equal(registerCodeHint("A".repeat(20), false), null);
  assert.deepEqual(registerCodeHint("ABCD-EFGH-JKMN-PQRS", false), { text: "这是团队邀请码：注册后直接加入邀请你的团队，不另建工作室", tone: "note" });
  assert.deepEqual(registerCodeHint("ABCD-EFGH-JKMN-PQ", false), { text: "位数不对（现在 14 位）：团队邀请码 16 位、注册邀请码 12 位、开通码 20 位、成员邀请码 36 位（字母与数字，可带连字符）", tone: "bad" });
  assert.deepEqual(registerCodeHint("ABCD-EFGH-JKMN-PQRS", true), { text: "位数不对（现在 16 位）：开通码 20 位、成员邀请码 36 位（字母与数字，可带连字符）", tone: "bad" }, "旧云端不认团队邀请码");
  assert.equal(registerCodeHint("A".repeat(36), true), null);
});

test("F-1 接线：注册表单的码框下渲染这一句；团队邀请码时不显示律所名称；按钮的可用条件与这一句同源", () => {
  const a = src("pages/Activate.tsx");
  assert.match(a, /const codeHint = codeOn \? registerCodeHint\(code, f\.legacy\) : null;/);
  assert.match(a, /\{codeHint && <span className=\{codeHint\.tone === "bad" \? "field-warn" : "field-note"\}>\{codeHint\.text\}<\/span>\}/);
  assert.match(a, /const codeOk = f\.legacy \? codeLengthOk\(code\) : registerCodeLengthOk\(code\);/);
  assert.match(a, /const orgShown = !codeOn \|\| \(!f\.legacy && codeLen <= 12\);/, "16 位团队邀请码不显示律所名称");
  assert.match(src("styles-auth.css"), /\.auth-card \.field-note \{/);
});

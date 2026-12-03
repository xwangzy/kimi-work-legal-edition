/**
 * 第 75 批（V49，O-2）：获取验证码之后的提示——短信平台超时（云端 delivery = unconfirmed，验证码已保留）写“可能已发出，收到即可用；没收到请稍后重试”，
 * 不写“发送失败”；注册、验证码登录、找回密码、绑定 / 更换手机号（SmsCodeFields）与重新登录（AccountPanel ReloginCodeFields）、找回密码（ResetPasswordForm）共用 smsSentHint。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { smsSentHint } from "../src/lib/account.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("三种提示：测试环境给码；未确认说可能已发出；正常说已发送与有效期", () => {
  assert.equal(smsSentHint({ dry_run: true, debug_code: "123456", expires_in_s: 600 }, "139****0001"), "测试环境：验证码是 123456（正式环境会发到手机）");
  const u = smsSentHint({ delivery: "unconfirmed", expires_in_s: 600 }, "139****0001");
  assert.equal(u, "短信平台没有及时回应，验证码可能已发出到 139****0001：收到即可用（10 分钟内有效）；没收到请稍后重试");
  assert.doesNotMatch(u, /失败|超时/);
  assert.equal(smsSentHint({ expires_in_s: 300 }, "139****0001"), "验证码已发送到 139****0001，5 分钟内有效");
  // 重新登录页上面一栏已写号码：不重复
  assert.equal(smsSentHint({ expires_in_s: 600 }, null), "验证码已发送，10 分钟内有效");
  assert.equal(smsSentHint({ delivery: "unconfirmed" }, null), "短信平台没有及时回应，验证码可能已发出：收到即可用（10 分钟内有效）；没收到请稍后重试");
});

test("源码：各处发码都用 smsSentHint，不再各自拼“验证码已发送”", () => {
  const fields = src("components/SmsCodeFields.tsx");
  const panel = src("components/AccountPanel.tsx");
  assert.match(fields, /setHint\(smsSentHint\(r, r\.phone \?\? "你的手机"\)\)/);
  assert.match(panel, /setHint\(smsSentHint\(r, null\)\)/, "重新登录");
  assert.match(panel, /setHint\(smsSentHint\(r, r\.phone \? maskPhoneTight\(r\.phone\) : "你的手机"\)\)/, "找回密码");
  for (const s of [fields, panel]) assert.doesNotMatch(s, /`验证码已发送/);
  assert.match(src("api.ts"), /smsSend: \(phone: string, purpose: SmsPurpose\) => invoke<\{[^}]*delivery\?: "unconfirmed" \}>/);
});

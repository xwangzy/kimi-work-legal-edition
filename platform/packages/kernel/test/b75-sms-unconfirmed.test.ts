/**
 * 第 75 批（V49，O-2）：赛邮云超时时云端保留验证码、答复 delivery = "unconfirmed"——内核把这一项原样交给界面；
 * 旧云端仍回 504 sms_timeout（那时验证码已作废）——律师话如实说“已作废，稍后收到也不能用”，连不上短信平台说“没有发出”。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { smsSendResult } from "../src/services/onboarding.ts";
import { accountErrorText, accountFailure } from "../src/account-session.ts";

test("发码应答：delivery = unconfirmed 透传；别的值或没有都不带（不透传云端原文）", () => {
  const base = { ok: true, phone: "139****0001", resend_after_s: 60, expires_in_s: 600, code_length: 6 };
  assert.deepEqual(smsSendResult({ ...base, delivery: "unconfirmed" }), { ...base, delivery: "unconfirmed" });
  assert.deepEqual(smsSendResult(base), base);
  assert.deepEqual(smsSendResult({ ...base, delivery: "<script>" }), base);
  // dry-run 与 unconfirmed 互不影响
  assert.deepEqual(smsSendResult({ ...base, dry_run: true, debug_code: "123456" }), { ...base, dry_run: true, debug_code: "123456" });
});

test("旧云端的超时 / 连不上：律师话分开说，都不叫“发送失败”；仍归短信服务类（502）", () => {
  assert.match(accountErrorText("sms_timeout"), /没有及时回应.*已作废.*重新获取/);
  assert.match(accountErrorText("sms_network_error"), /连不上短信平台.*没有发出/);
  for (const c of ["sms_timeout", "sms_network_error"]) {
    assert.doesNotMatch(accountErrorText(c), /发送失败/);
    assert.equal(accountFailure(c).status, 502);
  }
});

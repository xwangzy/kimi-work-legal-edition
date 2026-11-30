/**
 * 第 74 批 FX9（产品评分 M2、M6、M7 的内核部分）：
 * - backup.status.firm_root：这台电脑持有律所根、最近一次导出进恢复包的时刻（本机审计，不上传）；
 * - 问答在没有 AI 额度的工作空间里被拒：如实写“没有 AI 额度：要用 AI 请购买套餐或联系中软”（验收 B·QB-10）；
 * - “等你复核 / 被退回”通知的消息组装（人名清洗、份数、同一人 / 几位同事）。
 * 跨电脑的复核通知与“被退回”见 b74-review-signoff；撤销交接见 b74-owner-transfer；删除回执的共享文件夹行见 b74-relay-delete。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { QA_NO_ALLOWANCE_TEXT, qaFailureText } from "../src/services/qa-chat.ts";
import { cleanName, noticeMessages } from "../src/services/review-notices.ts";

let k: TestKernel;
before(async () => {
  k = await makeKernel({}, "fx9-firm");
});
after(async () => {
  await k?.kernel.close();
});

test("M2：持有律所根的电脑——backup.status 写明 held，导出恢复包后记下导出时刻（本机审计 recovery.firm_root_packaged）", async () => {
  const s0 = await k.inv("backup.status");
  assert.deepEqual(s0.firm_root, { held: true, packaged_at: null }, JSON.stringify(s0.firm_root));
  const dir = mkdtempSync(join(tmpdir(), "kwl-fx9-pkg-"));
  const r = await k.inv("recovery.create_package", { path: join(dir, "恢复包.kwr") });
  assert.equal(r.includes_firm_root, true);
  const s1 = await k.inv("backup.status");
  assert.equal(s1.firm_root.held, true);
  assert.equal(typeof s1.firm_root.packaged_at, "string");
  const au = k.kernel.db.all<{ action: string; detail_hash: string }>(`SELECT action, detail_hash FROM audit_events WHERE action = 'recovery.firm_root_packaged'`);
  assert.equal(au.length, 1);
  assert.match(au[0]!.detail_hash, /^[0-9a-f]{64}$/, "只记根公钥摘要");
});

test("QB-10：没有 AI 额度的工作空间问答被拒——如实说，不写“暂时用到限制……稍后再问”", () => {
  assert.equal(QA_NO_ALLOWANCE_TEXT, "没有 AI 额度：要用 AI 请购买套餐或联系中软");
  assert.equal(qaFailureText("模型通道错误 429：额度 [kwl:quota_exhausted]", null, { noAllowance: true }), QA_NO_ALLOWANCE_TEXT);
  assert.equal(qaFailureText("x [kwl:seat_missing]", null, { noAllowance: true }), QA_NO_ALLOWANCE_TEXT);
  assert.match(qaFailureText("模型通道错误 429：额度 [kwl:quota_exhausted]", null, { noAllowance: false }), /暂时用到限制/, "有额度只是用到限制：照旧");
  assert.match(qaFailureText("x [kwl:upstream_timeout]", null, { noAllowance: true }), /^(?!没有 AI 额度)/, "别的原因照旧说");
});

test("M6：通知消息——每种一条；同一位同事写名字，几位同事不写名字；只有 1 份时带成果编号；人名清洗", () => {
  const names: Record<string, string> = { u_zhou: "周时雨", u_fang: "方承泽" };
  const nameOf = (u: string) => names[u] ?? null;
  const one = noticeMessages([{ key: "a|1", kind: "assigned", from: "u_zhou", artifact_version_id: "av_1" }], nameOf);
  assert.deepEqual(one, [{ type: "review.notice", kind: "assigned", count: 1, from_name: "周时雨", artifact_version_id: "av_1" }]);
  const mixed = noticeMessages(
    [
      { key: "a|1", kind: "assigned", from: "u_zhou", artifact_version_id: "av_1" },
      { key: "a|2", kind: "assigned", from: "u_fang", artifact_version_id: "av_2" },
      { key: "r|3", kind: "returned", from: "u_fang", artifact_version_id: "av_3" },
    ],
    nameOf,
  );
  assert.deepEqual(mixed.map((m) => [m.kind, m.count, m.from_name, m.artifact_version_id]), [
    ["assigned", 2, null, null],
    ["returned", 1, "方承泽", "av_3"],
  ]);
  assert.equal(cleanName("usr_firm_zhou"), null, "不露成员编号");
  assert.equal(cleanName(" 周\n时雨 "), "周时雨");
  assert.equal(cleanName(null), null);
});

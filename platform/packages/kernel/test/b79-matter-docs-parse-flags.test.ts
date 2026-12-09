/**
 * 第 79 批 D-406：matters.get 的材料带最新解析版本的解析标记（材料表据此写“N 页识别不清”并给“重新识别”）；
 * 重新识别（materials.reparse）后返回新版本的标记。原先这一字段从未返回，扫描件在材料表上只显示“已读取”。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { importText, makeKernel, type TestKernel } from "./helpers.ts";

let tk: TestKernel;
before(async () => {
  tk = await makeKernel({}, "b79-docs-flags-firm");
});
after(async () => {
  await tk.kernel.close();
});

test("材料清单带最新解析版本的标记；重新识别后换成新版本", async () => {
  const { matter } = await tk.inv("matters.create", { title: "丙公司开发借款纠纷", stance: "原告", consent_status: "not_required" });
  const imp = await importText(tk.inv, matter.matter_id, "借款合同.txt", "借款合同\n出借人：丙公司开发有限公司\n第一条 借款金额为人民币伍拾万元整。");
  const docs = async () => (await tk.inv("matters.get", { matter_id: matter.matter_id })).documents as { document_version_id: string; quality_flags: string[] }[];
  assert.deepEqual((await docs())[0]!.quality_flags, imp.quality_flags);

  // 模拟一份较新的、有识别不清页的解析版本：清单取最新的那份
  tk.kernel.db.run(
    `INSERT INTO parse_versions (parse_version_id, document_version_id, parser, parser_version, page_count, quality_flags, text_uri, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    ["psv_b79_test", imp.document_version_id, "test", "0", 1, JSON.stringify(["scanned_pages:1", "ocr_low_quality_pages:1"]), "db://parse_texts/psv_b79_test", "2999-01-01T00:00:00.000Z"],
  );
  assert.deepEqual((await docs())[0]!.quality_flags, ["scanned_pages:1", "ocr_low_quality_pages:1"]);
  tk.kernel.db.run(`DELETE FROM parse_versions WHERE parse_version_id = 'psv_b79_test'`);

  const re = await tk.inv("materials.reparse", { document_version_id: imp.document_version_id });
  assert.ok(re.parse_version_id && re.parse_version_id !== imp.parse_version_id, JSON.stringify(re));
  assert.deepEqual((await docs())[0]!.quality_flags, re.quality_flags);
  const n = tk.kernel.db.get<{ n: number }>(`SELECT count(*) AS n FROM parse_versions WHERE document_version_id = ?`, [imp.document_version_id])!.n;
  assert.equal(n, 2, "旧解析版本保留");
});

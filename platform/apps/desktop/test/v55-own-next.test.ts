import assert from "node:assert/strict";
import { test } from "node:test";
import { ownNextId } from "../src/lib/own-next.ts";
import { asksIssuesPage } from "../src/lib/question-answers.ts";

const v = (...by: string[]) => by.map((b, i) => ({ artifact_version_id: `v${i + 1}`, by: b }));

test("后面都是我自己存的：跟到最新版", () => {
  assert.equal(ownNextId(v("me", "me", "me"), "v1", "v3", "me"), "v3");
});
test("中间或最末夹着同事的版本：不跟，留给页面提示合并", () => {
  assert.equal(ownNextId(v("me", "li", "me"), "v1", "v3", "me"), null);
  assert.equal(ownNextId(v("me", "li"), "v1", "v2", "me"), null);
});
test("同事的版本在这一版之前：不影响", () => {
  assert.equal(ownNextId(v("li", "me", "me"), "v2", "v3", "me"), "v3");
});
test("已经是最新版、或清单里没有：不跟", () => {
  assert.equal(ownNextId(v("me"), "v1", "v1", "me"), null);
  assert.equal(ownNextId(v("me", "me"), "v9", "v2", "me"), null);
  assert.equal(ownNextId(v("me", "me"), "v1", "v9", "me"), null);
});

test("提问里让律师先去争点页定的，认得出来（卡片上给直达入口）", () => {
  const q = (question: string, label = "继续") => ({ question, options: [{ label, description: null }] });
  assert.equal(asksIssuesPage(q("请先在争点页将对方第1—7项均设为“否认”")), true);
  assert.equal(asksIssuesPage(q("怎么处理？", "已在争点页完成")), true);
  assert.equal(asksIssuesPage(q("是否申请鉴定？")), false);
});

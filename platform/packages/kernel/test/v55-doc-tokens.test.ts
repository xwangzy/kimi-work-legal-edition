/** V55：律师亲手写进文书的新名字，登记前已完整识别——之后助手读回、复核、修改任务都按“只换已知名单”出站，也不会带出明文。 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { ModelBroker } from "@zr-legal/model-broker";
import { createKernel } from "../src/index.ts";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { answerDocx, blockWith, newMatter, putArtifact, until } from "./v55-helpers.ts";
void createKernel;

let k: TestKernel;
const who = { tenant: "ten_test-firm", user: "usr_test-firm_test-lawyer" };
before(async () => {
  k = await makeKernel({ ZR_TOKENIZE: "1" });
});
after(() => k.kernel.close());

test("改字、提意见里新出现的姓名：发给模型的文字里没有明文，写回时还原", async () => {
  const M = await newMatter(k);
  const A = putArtifact(k, M, answerDocx(), { ...who, lineage: "tk" });
  let p = await k.inv("drafts.open", { artifact_version_id: A });
  const b = blockWith(p, "未举证");
  p = (await k.inv("drafts.edit", { artifact_version_id: A, rev: 0, ops: [{ op: "insert_after", block: b.key, lines: ["证人欧阳明远，身份证号110101199003071234，可以证明收货情况。"] }] })).page;
  const r = (await k.inv("requests.add", { artifact_version_id: A, blocks: [b.key], text: "写上经办人司徒文轩在场，电话13800138000" })).request_id;
  const sent: string[] = [];
  const orig = ModelBroker.prototype.chat;
  let n = 0;
  (ModelBroker.prototype as any).chat = async function (a: any) {
    sent.push(JSON.stringify(a.messages));
    n++;
    if (n > 1) return { content: "好了", toolCalls: [] };
    const tok = /〔[^〕]+〕/.exec(a.messages[1].content.split("写上经办人")[1])![0];
    return { content: null, toolCalls: [{ id: "a", type: "function", function: { name: "replace_paragraph", arguments: JSON.stringify({ block: `P${p.blocks.findIndex((x: any) => x.key === b.key) + 1}`, text: `原告未举证证明实际损失，${tok}在场。`, reason: "按意见" }) } }] };
  };
  try {
    await k.inv("requests.run", { artifact_version_id: A, request_ids: [r] });
    await until(async () => (await k.inv("drafts.status", { artifact_version_id: A })).running === null);
  } finally {
    ModelBroker.prototype.chat = orig;
  }
  const all = sent.join("\n");
  for (const x of ["欧阳明远", "司徒文轩", "110101199003071234", "13800138000"]) assert.ok(!all.includes(x), `出站文字里有明文 ${x}`);
  p = await k.inv("drafts.open", { artifact_version_id: (await k.inv("drafts.status", { artifact_version_id: A })).latest_artifact_version_id });
  assert.match(blockWith(p, "未举证").text, /司徒文轩在场/);
});

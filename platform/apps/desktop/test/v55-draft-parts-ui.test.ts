import { test } from "node:test";
import assert from "node:assert/strict";
import { mayHaveParts, partsHead, partsText } from "../src/lib/draft-parts.ts";

const d = { title: "答辩状", first_at: "", at: "", sections: [{ heading: "一", paragraphs: ["甲"], table: { columns: ["列"], rows: [["格"]] } }] };
test("写着的说可以先看，停了的说只写到哪", () => {
  assert.equal(partsHead(d, true), "《答辩状》已写好 1 节，可以先看");
  assert.equal(partsHead(d, false), "《答辩状》没写完，写好了 1 节");
});
test("还原要看的文字包含表格；没交过文书的任务不去取", () => {
  assert.deepEqual(partsText([d]), ["答辩状", "一", "甲", "列", "格"]);
  assert.equal(mayHaveParts([{ type: "agent.tool_started", payload: { tool: "mcp__legal__docx_render_report" } }]), true);
  assert.equal(mayHaveParts([{ type: "agent.tool_started", payload: { tool: "Skill" } }]), false);
});

/** V55 B2b 首页与一句话入口：行文字、排序折叠、快慢与缺项判断。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { agoText, draftText, inboxGroups, starterCards, STARTERS } from "../src/lib/home-inbox.ts";
import { exactOwn, ownOptions } from "../src/lib/intent-options.ts";
import { CONFIRM_FIRST, quickAsks, quickLead, servedDefault, sideMustPick } from "../src/lib/quick-start.ts";
import { pendingOptions } from "../src/lib/pending-options.ts";
import { SCENARIOS } from "../src/lib/scenarios.ts";

const now = Date.parse("2026-12-15T10:00:00Z");
const draft = { artifact_version_id: "av1", matter_id: "m", matter_title: "甲诉乙", filename: "答辩状（草稿）.docx", kind: "draft", version: 2, created_at: "2026-12-15T09:40:00Z", ai: 5, others: 0, requests: [{ by: "u2", name: "周时雨", by_name: "周时雨", n: 3 }], fresh: false, opened: true, saved_by: "u2", saved_by_name: "周时雨" };

test("一份稿子一行：AI 改动、同事意见并在一起；新完成写多久前；打开过未处理完的变浅", () => {
  assert.equal(draftText(draft, now), "20 分钟前 · AI 改了 5 处待你看 · 周时雨提了 3 条意见");
  assert.equal(draftText({ ...draft, ai: 0, requests: [], fresh: true, saved_by_name: null }, now), "新完成 · 20 分钟前");
  const [g] = inboxGroups({ today: "2026-12-15", drafts: [draft], decide: [], dates: [] }, {}, now);
  assert.equal(g!.rows[0]!.text, "答辩状 第 2 版");
  assert.equal(g!.rows[0]!.dim, true);
  assert.equal(g!.rows[0]!.to, "/doc/av1");
  assert.equal(agoText("x"), "");
});

test("只看今天到期：稿子没有期限不列，逾期与今天的列", () => {
  const dates = [
    { kind: "deadline" as const, matter_id: "m", matter_title: "甲", deadline_id: "d1", text: "答辩期", due: "2026-12-15", confirm_state: "ok" },
    { kind: "deadline" as const, matter_id: "m", matter_title: "甲", deadline_id: "d2", text: "上诉期", due: "2026-12-20" },
    { kind: "deadline" as const, matter_id: "m", matter_title: "甲", deadline_id: "d3", text: "举证期限", due: "2026-12-14", overdue: true },
  ];
  const gs = inboxGroups({ today: "2026-12-15", drafts: [draft], decide: [], dates }, { todayOnly: true }, now);
  assert.deepEqual(gs.map((g) => [g.id, g.rows.length]), [["dates", 2]]);
  assert.equal(gs[0]!.rows[0]!.sub, "今天到期 · 已由两人确认");
  assert.equal(gs[0]!.rows[1]!.sub, "已过 1 天");
});

test("同一事项同一天的几项程序性事项并成一行", () => {
  const x = (issue_id: string, text: string, due: string) => ({ kind: "procedural" as const, matter_id: "m", matter_title: "甲", issue_id, text, due, need: "decide" as const });
  const rows = inboxGroups({ today: "2026-12-15", drafts: [], dates: [], decide: [x("1", "管辖异议", "2026-12-18"), x("2", "反诉", "2026-12-18"), x("3", "追加当事人", "2026-12-18"), x("4", "鉴定申请", "2026-12-30")] })[0]!.rows;
  assert.deepEqual(rows.map((r) => r.text), ["管辖异议、反诉等 3 项提不提", "鉴定申请提不提"]);
  assert.equal(rows[0]!.sub, "还有 3 天");
});

test("先请律师定的方法与方法目录一致；主句不用内部说法", () => {
  const dir = new URL("../../../content/skills/", import.meta.url);
  const outline = readdirSync(dir).filter((d) => {
    try {
      return /^\s*requires_outline: true/m.test(readFileSync(new URL(`${d}/SKILL.md`, dir), "utf8"));
    } catch {
      return false;
    }
  });
  assert.deepEqual(Object.keys(CONFIRM_FIRST).sort(), outline.sort());
  assert.equal(quickLead({ title: "审合同", skill: "contract-review" }), "");
});

test("超过三项、逐项填写或长文本的不在一行里问；多方与反诉须律师自己点我方", () => {
  const f = (key: string, kind = "select") => ({ key, label: key, kind }) as never;
  assert.equal(quickAsks({ fields: [] }, [f("a"), f("b")]).tooMany, false);
  assert.equal(quickAsks({ fields: [] }, [f("a"), f("b"), f("c"), f("d")]).tooMany, true);
  assert.equal(quickAsks({ fields: [] }, [f("a", "list")]).tooMany, true);
  assert.equal(quickAsks({ fields: [f("side")] }, [f("a")]).ask.length, 2);
  assert.equal(sideMustPick(2, "原告"), false);
  assert.equal(sideMustPick(3, "原告"), true);
  assert.equal(sideMustPick(2, "反诉被告"), true);
});

test("从这里开始：最近用过的在前、同一方法不重复、按业务线补足四个；缺省方法都在目录里", () => {
  for (const ids of Object.values(STARTERS)) for (const id of ids) assert.ok(SCENARIOS.some((c) => c.id === id), id);
  const r = starterCards([{ scenario: "a1.agent_task", skill: "contract-review" }, { scenario: "a1.agent_task", skill: "contract-review" }], SCENARIOS, "litigation");
  assert.equal(r.length, 4);
  assert.equal(r[0]!.skill, "contract-review");
  assert.equal(new Set(r.map((c) => c.skill ?? c.id)).size, 4);
});

test("重新估价不丢“快一点”", () => {
  assert.deepEqual(pendingOptions({ fast: true }), { fast: true });
});

test("登记过送达的，收到日期直接带出来；文书类型对不上、正在等独立核对的不带", () => {
  const f = [{ key: "received_on", kind: "date" }];
  const sv = [{ doc_type: "complaint", served_on: "2026-12-01" }, { doc_type: "complaint", served_on: "" }, { doc_type: "judgment", served_on: "2026-12-10" }];
  assert.deepEqual(servedDefault("defense-draft", f, sv), { key: "received_on", value: "2026-12-01" });
  assert.equal(servedDefault("labor-dispute", f, sv), null);
  assert.equal(servedDefault("contract-review", f, sv), null);
});

test("一句话入口也认自己的与知识库里的方法：写明是谁的，停用的不进；说出名字的直接用，先于同名内置", () => {
  const b = (title: string) => ({ title, purpose: "写一页纸的意见", base_skill: null, steps: [], checks: [] });
  const own = { mine: [{ item_id: "li_1", status: "active", body: b("短篇意见") }, { item_id: "li_2", status: "paused", body: b("旧做法") }], shared: [{ item_id: "le_3", body: b("付款抗辩"), library: { scope: "firm" } }] } as never;
  assert.deepEqual(ownOptions(own).map((o) => [o.id, o.title]), [["my-li_1", "短篇意见（律师自己的做法）"], ["my-le_3", "付款抗辩（本所的做法）"]]);
  assert.equal(exactOwn("按短篇意见", own), "li_1");
  assert.equal(exactOwn("写一份付款抗辩", own), "le_3");
  assert.equal(exactOwn("旧做法", own), null);
});

test("知识库里等我批准的进“待我决定”，点了去那个知识库", () => {
  const v = { today: "2026-12-16", drafts: [], dates: [], decide: [{ kind: "library", matter_id: "mat_9", matter_title: "知识库〈商事组〉", entry_id: "le_1", type: "method", text: "付款抗辩", from: "甲", at: "2026-12-15T00:00:00Z", due: null }] } as never;
  const r = inboxGroups(v)[0]!.rows[0]!;
  assert.equal(r.text, "甲提交了一条方法，请你批准");
  assert.equal(r.to, "/library/mat_9");
});

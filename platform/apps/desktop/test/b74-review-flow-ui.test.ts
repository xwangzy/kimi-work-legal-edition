/**
 * 第 74 批（V48，D-327）客户端：团队共享事项里成果复核签发跨成员闭环。纯函数 + 关键接线 + 文案门禁。
 * 交给谁复核（负责人与可签发成员，缺省负责人）；流程条“甲提交 → 等丙复核 → 丙签发 → 已发送（丙，时间）”；退回一句意见；
 * “等你复核”的待办说法；事项成员页露出“一起办 · 可签发”。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cannotSignText, defaultReviewer, invalidRecordsText, personName, returnNoteOf, reviewerOptions, reviewFlowNote, submitLabel, teamReviewSteps, type ReviewFlowView } from "../src/lib/review-flow.ts";
import { derivedTodoText } from "../src/lib/todos.ts";
import { MATTER_ROLE_LABEL, MATTER_ROLE_OPTIONS, matterRoleLabel, roleEditable } from "../src/lib/team-matters.ts";
import { reviewSteps } from "../src/lib/deliverables.ts";
import { ARTIFACT_STATUS_LABELS } from "../src/lib/labels.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
/** 律师层不讲这些词（D-310 的门禁再加签名、链头、序号）。 */
const JARGON = /中继|控制成员|纪元|包裹|证书|密钥|链头|序号|签名记录|reconcile|issuer/;
const P = (user_id: string, name: string | null, is_me = false) => ({ user_id, name, is_me });
const jia = P("u_jia", "甲律师");
const yi = P("u_yi", "乙律师");
const bing = P("u_bing", "丙律师");
const flow = (o: Partial<ReviewFlowView> = {}): ReviewFlowView => ({
  team: true,
  my_role: "editor",
  can_sign: false,
  candidates: [
    { ...yi, role: "owner" },
    { ...bing, role: "issuer" },
  ],
  default_assignee: "u_yi",
  submitted_by: null,
  submitted_at: null,
  assignee: null,
  approved_by: null,
  approved_at: null,
  returned_by: null,
  returned_at: null,
  return_note: null,
  withdrawn_by: null,
  sent_by: null,
  sent_at: null,
  invalid: 0,
  pending: 0,
  can_reassign: false,
  can_withdraw: false,
  ...o,
});
const labels = (s: { label: string; state: string }[]) => s.map((x) => `${x.label}:${x.state}`);

test("交给谁复核：选项是负责人与可签发成员（写明角色），缺省负责人；本人写“你”；主按钮写交给谁", () => {
  const f = flow();
  assert.deepEqual(reviewerOptions(f.candidates), [
    { value: "u_yi", label: "乙律师", hint: "负责人" },
    { value: "u_bing", label: "丙律师", hint: "一起办 · 可签发" },
  ]);
  assert.equal(defaultReviewer(f), "u_yi");
  assert.equal(defaultReviewer(flow({ default_assignee: "u_gone" })), "u_yi", "缺省不在候选里取第一位");
  assert.equal(defaultReviewer(flow({ candidates: [] })), null);
  assert.equal(defaultReviewer(null), null);
  assert.equal(submitLabel(f, "u_bing"), "交给丙律师复核");
  assert.equal(submitLabel(flow({ candidates: [{ ...P("u_me", "我", true), role: "owner" }] }), "u_me"), "自己复核签发", "FX9（P11-2）：缺省是自己时写“自己复核签发”");
  assert.equal(submitLabel(f, null), "提交复核");
  assert.equal(personName({ name: null, is_me: false }), "本所同事");
  assert.equal(personName({ name: "  ", is_me: false }), "本所同事");
  assert.equal(personName({ name: "丙律师", is_me: true }), "你");
});

test("流程条：甲提交 → 等丙复核 → 丙签发 → 已发送（丙，时间）；退回、撤回、草稿", () => {
  const now = Date.parse("2026-11-28T08:00:00Z");
  assert.deepEqual(labels(teamReviewSteps("draft", flow(), now)), ["草稿:now", "复核:todo", "签发:todo"]);
  assert.deepEqual(labels(teamReviewSteps("pending_review", flow({ submitted_by: jia, assignee: bing }), now)), ["甲律师提交:done", "等丙律师复核:now", "签发:todo"]);
  assert.deepEqual(labels(teamReviewSteps("pending_review", flow({ submitted_by: jia, assignee: { ...bing, is_me: true } }), now)), ["甲律师提交:done", "等你复核:now", "签发:todo"], "丙的电脑上写“等你复核”");
  assert.deepEqual(labels(teamReviewSteps("approved", flow({ submitted_by: jia, assignee: bing, approved_by: bing }), now)), ["甲律师提交:done", "丙律师复核:done", "丙律师签发:done"]);
  assert.deepEqual(
    labels(teamReviewSteps("issued", flow({ submitted_by: jia, assignee: bing, approved_by: bing, sent_by: bing, sent_at: "2026-11-28T06:20:00Z" }), now)),
    ["甲律师提交:done", "丙律师复核:done", "丙律师签发:done", "已发送（丙律师，11 月 28 日 14:20）:done"],
  );
  assert.deepEqual(labels(teamReviewSteps("draft", flow({ submitted_by: jia, returned_by: yi }), now)), ["甲律师提交:done", "乙律师退回:now", "签发:todo"]);
  assert.deepEqual(labels(teamReviewSteps("superseded", flow({ submitted_by: jia }), now)), ["草稿:todo", "复核:todo", "签发:todo"]);
  // 个人事项的三段照旧；已发送算走完签发
  assert.deepEqual(labels(reviewSteps("issued")), ["草稿:done", "待复核:done", "已签发:done"]);
  assert.equal(ARTIFACT_STATUS_LABELS.issued, "已发送");
});

test("流程条下的一句话：交给你 / 已交给谁；退回意见原样写出；撤回；核对不通过的记录如实说没计入", () => {
  assert.equal(reviewFlowNote("pending_review", flow({ submitted_by: jia, assignee: { ...bing, is_me: true }, can_sign: true })), "甲律师交给你复核：核对后签发，或写一句意见退回。");
  assert.equal(reviewFlowNote("pending_review", flow({ submitted_by: { ...jia, is_me: true }, assignee: bing })), "已交给丙律师复核；签发后你这里会同步显示。");
  assert.equal(reviewFlowNote("pending_review", flow({ submitted_by: jia, assignee: bing, can_sign: true })), "已交给丙律师复核；你也能签发。");
  assert.match(reviewFlowNote("draft", flow({ submitted_by: jia, returned_by: yi, return_note: "第三条的依据再补一条", returned_at: "2026-11-28T06:20:00Z" }))!, /^乙律师退回（11 月 28 日 14:20）：第三条的依据再补一条$/);
  assert.match(reviewFlowNote("draft", flow({ submitted_by: jia, returned_by: yi }))!, /改好后重新提交/);
  assert.equal(reviewFlowNote("draft", flow({ withdrawn_by: { ...jia, is_me: true } })), "你撤回了复核：可以重新提交。");
  assert.equal(reviewFlowNote("approved", flow()), null);
  assert.equal(invalidRecordsText(0), null);
  assert.match(invalidRecordsText(2)!, /^有 2 条同事电脑上的签发或复核记录核对不通过，没有计入/);
  assert.match(cannotSignText({ my_role: "viewer", assignee: bing }), /只看/);
  assert.equal(cannotSignText({ my_role: "editor", assignee: bing }), "签发要负责人或“一起办 · 可签发”的同事来做：现在等丙律师复核。");
  assert.equal(returnNoteOf("  补一条\n司法解释  "), "补一条 司法解释");
  assert.equal(returnNoteOf("   "), undefined);
  assert.equal([...returnNoteOf("字".repeat(300))!].length, 200, "至多 200 字");
});

test("待办：同事交给我复核的写“谁交给你”；个人事项与旧记录照旧写“待签发”", () => {
  const base = { kind: "to_sign" as const, goal: "审合同", scenario: null, filename: "审查意见书（内部稿）-2026-11-28.docx", artifact_kind: "s1_opinion", done_by_ai: false, run_id: null, artifact_version_id: "av1", count: 1, at: "2026-11-28T06:20:00Z" };
  assert.deepEqual(derivedTodoText({ ...base, from_name: "甲律师" }, (s) => s), { title: "复核签发：审查意见书（内部稿）（审合同）", who: "甲律师交给你" });
  assert.equal(derivedTodoText({ ...base, from_name: null }, (s) => s).who, "交给你复核");
  assert.deepEqual(derivedTodoText(base, (s) => s), { title: "签发：审查意见书（内部稿）（审合同）", who: "待签发" });
});

test("事项成员页：露出“一起办 · 可签发”，负责人能在三种之间改；复核（reviewer）不在选项里", () => {
  assert.equal(matterRoleLabel("issuer"), "一起办 · 可签发");
  assert.equal(MATTER_ROLE_LABEL.issuer, "一起办 · 可签发");
  assert.ok(!MATTER_ROLE_OPTIONS.some((o) => (o.value as string) === "reviewer"));
  for (const r of ["editor", "issuer", "viewer"]) assert.equal(roleEditable(r), true, r);
  for (const r of ["owner", "reviewer", null]) assert.equal(roleEditable(r), false, String(r));
  assert.match(src("components/TeamMatter.tsx"), /roleEditable\(m\.matter_role\)/);
  assert.match(src("components/TeamMatter.tsx"), /"editor" \| "issuer" \| "viewer"/);
});

test("复核页接线：团队共享事项走 review_flow（交给谁复核、改交给、退回意见、撤回、登记已发出），个人事项照旧；文案不讲技术词", () => {
  const rv = src("pages/Review.tsx");
  assert.match(rv, /teamReviewSteps\(data\.status, flow\) : reviewSteps\(data\.status\)/, "个人事项仍用 reviewSteps");
  assert.match(rv, /api\.submitReview\(data\.artifact_version_id, flow \? assignee : undefined\)/);
  // 第 74 批 FX9（P11-1）：草稿“交给谁复核”在页头主按钮旁；待复核的“改交给”留在右栏
  assert.match(rv, /aria-label="交给谁复核"[\s\S]{0,200}onChange=\{\(v\) => setReviewer\(v\)\}/);
  assert.match(rv, /aria-label="改交给谁复核"/);
  assert.match(rv, /api\.reassignReview\(/);
  assert.match(rv, /api\.withdrawReview\(/);
  assert.match(rv, /note: returnNoteOf\(returnNote\)/);
  assert.match(rv, /action: "external_send"/);
  assert.match(rv, /maxLength=\{RETURN_NOTE_MAX\}/);
  const lib = src("lib/review-flow.ts").split("\n").filter((l) => !l.trimStart().startsWith("*") && !l.trimStart().startsWith("//") && !l.trimStart().startsWith("/**"));
  const strings = lib.join("\n").match(/["`][^"`\n]*[一-鿿][^"`\n]*["`]/g) ?? [];
  for (const s of strings) assert.doesNotMatch(s, JARGON, s);
  for (const line of rv.split("\n").filter((l) => /review_flow|flowAct|cannotSign|invalidRecords|登记已发出|撤回复核|改交给/.test(l))) assert.doesNotMatch(line.replace(/\/\/.*$|\{\/\*.*\*\/\}/g, ""), /中继|纪元|包裹|证书|密钥|链头/);
});

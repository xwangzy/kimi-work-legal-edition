/**
 * 第 74 批客户端（V48，D-313 / K-3 / D-315；A6 U-2 / U-3）：已离开团队的负责人“从事项移出…”、负责同步的同事已离开时“由你接手同步管理…”。
 * 纯函数 + 关键接线 + 文案门禁（律师界面不出现纪元 / 链 / 中继 / 控制成员；不叫人去找已离开的人、不叫联系客服办理交接）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  departedItemQuestion,
  departedItemTag,
  departedLead,
  departedOwnerRemovable,
  manageBlockedText,
  memberRowNote,
  removeDepartedOwnerQuestion,
  removeDepartedOwnerResult,
  takeoverOffer,
  takeoverResult,
  teamFaultText,
} from "../src/lib/team-matters.ts";

const JARGON = /纪元|成员链|链上|中继|控制成员|包裹|证书/;
const row = (o: Partial<{ is_me: boolean; matter_role: "owner" | "editor" | "viewer"; departed: boolean; departed_confirmed: boolean; name: string; user_id: string }> = {}) => ({
  user_id: "usr_t_li",
  name: "李律师",
  matter_role: "owner" as const,
  can_receive: false,
  departed: true,
  departed_confirmed: true,
  is_me: false,
  seat: false,
  ...o,
});

test("U-2：负责人行只有在已离开团队、中软已确认、这台电脑能调整成员时才给“从事项移出…”；在用负责人、自己、只有名单说离开的都不给", () => {
  assert.equal(departedOwnerRemovable(row(), true), true);
  assert.equal(departedOwnerRemovable(row(), false), false, "这台电脑不能调整成员（例如还没接手同步管理）");
  assert.equal(departedOwnerRemovable(row({ departed: false }), true), false, "在用的负责人照旧不能移出（D-308）");
  assert.equal(departedOwnerRemovable(row({ departed_confirmed: false }), true), false, "只有名单说离开：不给");
  assert.equal(departedOwnerRemovable({ ...row(), departed_confirmed: undefined } as any, true), false, "旧内核没有确认字段：不给");
  assert.equal(departedOwnerRemovable(row({ is_me: true }), true), false);
  assert.equal(departedOwnerRemovable(row({ matter_role: "editor" }), true), false, "非负责人走原来的“从事项移出”");
  // 确认框写明：他已离开团队；移出后会换新密钥，他电脑上已有的副本收不回
  const q = removeDepartedOwnerQuestion("李律师");
  assert.equal(q, "从事项移出李律师？他已离开团队；移出后会换新密钥，他电脑上已有的副本收不回。");
  assert.match(removeDepartedOwnerResult("李律师"), /^已把李律师移出这个事项，并换了新密钥/);
  for (const t of [q, removeDepartedOwnerResult("李律师")]) assert.doesNotMatch(t, JARGON);
  // 行内小字：中软还没确认时如实说要等确认；确认后照旧建议移出
  assert.match(memberRowNote(row({ departed_confirmed: false }))!.text, /收到中软的确认后，就能把他从事项移出/);
  assert.match(memberRowNote(row())!.text, /^他已离开团队：建议从事项移出/);
  assert.match(memberRowNote(row({ matter_role: "editor", departed_confirmed: false }))!.text, /^他已离开团队：建议从事项移出/, "非负责人不用等确认");
});

test("U-3：负责同步的同事已离开、我是负责人 → 一步确认“改由你负责同步…”（第 76 批 T-10 改说法）；不再出现“请他来加人”“联系中软客服办理交接”", () => {
  const view = { is_owner: true, can_manage: false, relay_controller: "usr_t_li", takeover: { available: true, controller_user_id: "usr_t_li", controller_name: "李律师", confirmed: true }, members: [row(), row({ user_id: "usr_t_me", name: "我", is_me: true, departed: false })] };
  const t = takeoverOffer(view, false)!;
  assert.ok(t);
  assert.equal(t.text, "这个事项的同事之间同步由李律师负责，他已离开团队：改由你负责同步后，就能在你的电脑上加人、改角色或移出。");
  // 第 76 批（T-10）：律师界面不说“同步管理”，改说“负责同步这个事项”
  assert.equal(t.action, "改由你负责同步…");
  assert.match(t.question, /^改由你负责同步这个事项？/);
  assert.equal(takeoverResult("李律师"), "已改由你负责同步这个事项：现在可以把李律师从事项移出。");
  for (const s of [t.text, t.action, t.question, takeoverResult("李律师"), takeoverResult(null)]) assert.doesNotMatch(s, /同步管理/);
  assert.match(t.question, /换新密钥都在你的电脑上做/);
  for (const s of [t.text, t.action, t.question, t.confirm, takeoverResult("李律师"), takeoverResult(null)]) {
    assert.doesNotMatch(s, JARGON);
    assert.doesNotMatch(s, /请他来|联系中软客服|办理交接/);
  }
  // 表尾不再说“由李律师管理：请找他”（由接手那一条说）
  assert.equal(manageBlockedText(view, false), null);
  // 不能接手：不是负责人、结案、内核没给（旧内核）
  assert.equal(takeoverOffer({ ...view, is_owner: false }, false), null);
  assert.equal(takeoverOffer(view, true), null);
  assert.equal(takeoverOffer({ ...view, takeover: null }, false), null);
  assert.equal(manageBlockedText({ ...view, takeover: null }, false), "这个事项的同事名单由李律师管理：要加人、改角色或移出，请找他。", "在用的管理人：原句不变");
  // 内核不认识姓名（给的是编号）：律师层不露编号
  const anon = takeoverOffer({ ...view, takeover: { ...view.takeover, controller_name: "usr_t_li" }, members: [] }, false)!;
  assert.match(anon.text, /^这个事项负责同步的同事已离开团队/);
  assert.doesNotMatch(anon.text, /usr_/);
});

test("报错：已离开的同步管理人指向“由你接手”；移出与接手的各种拒绝原因用律师层原句（含“换新密钥”的不被兜底吞掉）", () => {
  const departed = teamFaultText({ code: "forbidden", message: "这个事项的同事之间同步由李律师负责，他已离开团队：先改由你负责同步，再加人", detail: { reason: "relay_controller_departed", controller_name: "李律师", takeover: true } });
  assert.equal(departed, "这个事项的同事之间同步由李律师负责，他已离开团队：请先在事项成员里点“改由你负责同步…”。");
  assert.doesNotMatch(departed, /请他来|联系中软客服|办理交接/);
  assert.equal(
    teamFaultText({ code: "validation", message: "他已离开团队：确认后才能把他从事项移出——移出后会换新密钥，他电脑上已有的副本收不回", detail: { reason: "departed_unconfirmed" } }),
    "他已离开团队：确认后才能把他从事项移出——移出后会换新密钥，他电脑上已有的副本收不回。",
  );
  const cases: [string, string][] = [
    ["departed_unsigned", "名单显示他已离开团队，但这台电脑还没收到中软的确认：联网同步一次后再移出"],
    ["no_other_owner", "这个事项没有别的在用负责人：现在不能把他移出"],
    ["controller_active", "李律师还在团队里：只能由他在自己的电脑上把同步交给你负责"],
    ["claimer_not_reader", "你的电脑还没在这个事项里同步过自己的改动（或已不在接收名单里）：先点“立即同步”，再接手"],
    ["relay_claim_unsupported", "中软的同步服务还没升级到能接手的版本：请稍后再试，仍不行请联系中软客服"],
    ["feed_stale", "中软的同步服务暂时确认不了同事的状态：请稍后再试"],
    ["sync_alert", "这个事项的同事之间同步有异常，处理之前不能改由你负责同步：负责人的电脑同步一次后会自动恢复"],
  ];
  for (const [reason, message] of cases) {
    const t = teamFaultText({ code: "validation", message, detail: { reason } });
    assert.equal(t, message, reason);
    assert.doesNotMatch(t, JARGON);
  }
});

test("接线：成员页用 departedOwnerRemovable / removeDeparted、takeoverOffer / takeover；复用灰底说明条与原位确认条，不新造样式", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/components/TeamMatter.tsx", import.meta.url)), "utf8");
  assert.match(src, /departedOwnerRemovable\(m, manage\)/);
  assert.match(src, /matterMembers\.removeDeparted\(matter\.matter_id, m\.user_id\)/);
  assert.match(src, /removeDepartedOwnerQuestion\(name\)/);
  assert.match(src, /takeoverOffer\(view, closed\)/);
  assert.match(src, /matterMembers\.takeover\(matter\.matter_id\)/);
  assert.match(src, /className="mm-notice" role="note">\s*<span>\{takeover\.text\}<\/span>/);
  assert.match(src, /className="mm-confirm" role="alertdialog" aria-label="改由你负责同步这个事项"/);
  const api = readFileSync(fileURLToPath(new URL("../src/api.ts", import.meta.url)), "utf8");
  assert.match(api, /removeDeparted: \(matterId: string, userId: string\) => invoke<[^>]+>\("matters\.members\.remove", \{ matter_id: matterId, user_id: userId, confirm_departed: true \}\)/);
  assert.match(api, /takeover: \(matterId: string\) => invoke<[^>]+>\("matters\.relay_takeover", \{ matter_id: matterId, confirm: true \}\)/);
  // 本批改到的界面文案里不出现研发词
  const lib = readFileSync(fileURLToPath(new URL("../src/lib/team-matters.ts", import.meta.url)), "utf8");
  const block = lib.slice(lib.indexOf("export function departedOwnerRemovable"), lib.indexOf("export function takeoverResult"));
  for (const lit of block.match(/`[^`]*`|"[^"\n]*"/g) ?? []) assert.doesNotMatch(lit, JARGON, lit);
});

test("设置 → 团队 →“离所同事”：内核起也列出团队体系里已离开团队的人（电脑没停用）——按原因说，不再一律说“电脑都已停用”", () => {
  assert.equal(departedItemTag("removed", false), "（已被移出团队）");
  assert.equal(departedItemTag("left", false), "（已退出团队）");
  assert.equal(departedItemTag("disabled", false), "（账号已停用）");
  assert.equal(departedItemTag("devices_stopped", true), "（已移出律所）");
  assert.equal(departedItemTag(undefined, false), "（电脑都已停用）", "旧内核没有原因：按原来的电脑都已停用");
  assert.doesNotMatch(departedLead([{ reason: "removed" }]), /电脑都已停用/);
  assert.match(departedLead([{ reason: "removed" }]), /^下面这些同事已离开团队/);
  assert.match(departedLead([{ reason: "left" }, { reason: "devices_stopped" }]), /已离开团队或电脑都已停用/);
  assert.match(departedLead([{}]), /^下面这些同事的电脑都已停用/, "旧内核：原句");
  assert.deepEqual(departedItemQuestion("李律师", "removed"), { question: "从事项移出李律师？他已离开团队；移出后会换新密钥，他电脑上已有的副本收不回。", confirm: "从事项移出" });
  assert.equal(departedItemQuestion("李律师", "devices_stopped").confirm, "已离所，移出");
  for (const t of [departedLead([{ reason: "removed" }]), departedLead([{ reason: "left" }, {}]), departedItemQuestion("李律师", "left").question]) assert.doesNotMatch(t, JARGON);
  const src = readFileSync(fileURLToPath(new URL("../src/components/DepartedMembers.tsx", import.meta.url)), "utf8");
  assert.match(src, /<div className="lead-note">\{departedLead\(items\)\}<\/div>/);
  assert.match(src, /\{departedItemTag\(x\.reason, x\.removed_from_firm\)\}/);
  assert.match(src, /setMsg\(teamFaultText\(e\)\)/);
});

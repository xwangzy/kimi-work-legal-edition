/**
 * 第 74 批（V48，D-314，A6 U-1）客户端：事项成员页“⋯ → 把负责人交给…”。纯函数 + 关键接线 + 文案门禁。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { canTransferOwner, transferCandidates, transferEmptyText, transferErrorText, transferLines, transferResult, TRANSFER_ROLE_OPTIONS } from "../src/lib/team-matters.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const JARGON = /中继|控制成员|纪元|包裹|证书|密钥/;
const row = (o: Partial<{ user_id: string; name: string; matter_role: "owner" | "editor" | "viewer"; is_me: boolean; departed: boolean; can_receive: boolean }>) => ({ user_id: "usr_x_a", name: "甲律师", matter_role: "editor" as const, is_me: false, departed: false, can_receive: true, ...o });

test("入口：只有这台电脑能调整成员的负责人、团队共享、进行中的事项才有“把负责人交给…”", () => {
  assert.equal(canTransferOwner({ is_owner: true, can_manage: true, collab_scope: "team" }, false), true);
  assert.equal(canTransferOwner({ is_owner: true, can_manage: true, collab_scope: "team" }, true), false, "结案");
  assert.equal(canTransferOwner({ is_owner: true, can_manage: false, collab_scope: "team" }, false), false, "同步由别人管理 / 暂时确认不了负责人");
  assert.equal(canTransferOwner({ is_owner: false, can_manage: false, collab_scope: "team" }, false), false);
  assert.equal(canTransferOwner({ is_owner: true, can_manage: true, collab_scope: "personal" }, false), false, "只有我的事项没有同事可交");
});

test("能接手的同事：除我以外、还在团队里、电脑能接收（已是负责人的也能选）；没有时说清缺什么", () => {
  const rows = [
    row({ user_id: "usr_x_me", name: "我", matter_role: "owner", is_me: true }),
    row({ user_id: "usr_x_b", name: "乙律师", matter_role: "viewer" }),
    row({ user_id: "usr_x_c", name: "丙律师", matter_role: "owner" }),
    row({ user_id: "usr_x_d", name: "丁律师", departed: true }),
    row({ user_id: "usr_x_e", name: "戊律师", can_receive: false }),
  ];
  assert.deepEqual(transferCandidates(rows).map((m) => m.user_id), ["usr_x_c", "usr_x_b"], "负责人在前；离开团队的、电脑不能接收的不列");
  assert.match(transferEmptyText([row({ is_me: true })]), /还没有别的同事：先加同事/);
  assert.match(transferEmptyText([row({ is_me: true }), row({ departed: true })]), /都已离开团队/);
  assert.match(transferEmptyText([row({ is_me: true }), row({ can_receive: false })]), /还不能接收团队共享事项/);
});

test("两步确认写清后果；结果分“已交出 / 等对方同步一次”；拒绝原因按真实原因说", () => {
  assert.deepEqual(TRANSFER_ROLE_OPTIONS.map((o) => o.value), ["editor", "viewer"], "缺省一起办，可选只看（D-314）");
  const l = transferLines("乙律师", "viewer");
  assert.equal(l[0], "乙律师会成为这个事项的负责人；交出后你改为“只看”。");
  assert.match(l[1]!, /以后加人、移出、改角色都由乙律师来做；要再当负责人，需要乙律师交还给你/);
  assert.match(l[2]!, /要等他同步一次才能交完，在那之前你仍是负责人/);
  assert.match(transferLines("丙律师", "editor", true)[0]!, /^丙律师已是负责人：交出后这个事项由他负责，你改为“一起办”/);
  for (const x of [...l, ...transferLines("丙律师", "editor", true)]) assert.doesNotMatch(x, JARGON);
  const w = transferResult({ state: "waiting_sync", name: "乙律师", lawyer_note: "已把乙律师设为负责人；还差一步：……" });
  assert.deepEqual([w.tone, w.waiting], ["warn", true]);
  assert.equal(w.text, "已把乙律师设为负责人；还差一步：……", "内核原句即律师话");
  assert.deepEqual(transferResult({ state: "done", name: "乙律师" }), { text: "已把负责人交给乙律师。", tone: "ok", waiting: false });
  assert.match(transferResult({ state: "waiting_sync", name: "usr_x_b" }).text, /这位同事/, "不露编号");
  // 名单拒 → 他已不在团队里（不再包成“同步暂时有异常”）
  assert.equal(transferErrorText({ code: "member_not_in_team", detail: { reason: "removed" }, message: "x" }), "这位同事已被移出团队：不能把负责人交给他，请选另一位同事。");
  assert.equal(transferErrorText({ code: "member_not_in_team", detail: { reason: "left" }, message: "x" }), "这位同事已离开团队：不能把负责人交给他，请选另一位同事。");
  assert.equal(transferErrorText({ code: "validation", detail: { reason: "to_cannot_receive" }, message: "乙律师的电脑现在不能接收团队共享事项：等他的电脑可以接收后再交给他" }), "乙律师的电脑现在不能接收团队共享事项：等他的电脑可以接收后再交给他");
  assert.equal(transferErrorText({ code: "provider_unavailable", detail: { reason: "relay_unavailable" }, message: "但现在连不上，同事之间同步的管理还没交出去：你仍是负责人，请稍后再试一次" }), "但现在连不上，同事之间同步的管理还没交出去：你仍是负责人，请稍后再试一次");
  assert.match(transferErrorText({ code: "not_found", message: "未知内核方法 matters.owner_transfer" }), /还不支持把负责人交给同事：请更新/);
  assert.doesNotMatch(transferErrorText({ code: "forbidden", detail: { reason: "not_controller" }, message: "中继上的控制成员已不是你" }), JARGON, "兜底替换研发用语");
});

test("接线：右上“⋯”只在 canTransferOwner 时出现；弹窗两步（下一步 → 确定交给…），确定不是默认焦点；等对方同步时留“继续”；不改负责人行的移出按钮", () => {
  const tm = src("components/TeamMatter.tsx");
  assert.match(tm, /\{canTransferOwner\(view, closed\) && <MembersMoreMenu disabled=\{busy !== null\} onTransfer=\{\(\) => setTransferring\(true\)\} \/>\}/);
  assert.match(tm, /<b>把负责人交给…<\/b>/);
  assert.match(tm, /matterMembers\.transferOwner\(matter\.matter_id, target\.user_id, after\)/);
  assert.match(tm, /autoFocus disabled=\{busy\} onClick=\{\(\) => setStep\("pick"\)\}>\s*返回/, "第二步默认焦点在“返回”");
  assert.match(tm, /\{busy \? "正在继续…" : "继续"\}/);
  // 负责人行的“移出”按钮口径不动（另一位开发人负责）
  // D1a（U-2）合并后：负责人行只在“中软已确认他离开”时给移出；转让流程不改这一行
  assert.match(tm, /const removable = \(manage && !m\.is_me && m\.matter_role !== "owner"\) \|\| departedOwner;/);
  assert.match(src("api.ts"), /transferOwner: \(matterId: string, toUser: string, myRoleAfter: "editor" \| "viewer"\) => invoke<OwnerTransferResult>\("matters\.owner_transfer"/);
  assert.match(src("styles-team-matters.css"), /\.mm-more-menu \{ position: absolute;/);
});

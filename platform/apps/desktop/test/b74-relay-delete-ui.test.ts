/**
 * 第 74 批客户端（V48，D-320）：删除团队共享事项时一并删除中软上的加密副本——同事一侧“负责人已删除这个事项”、可删本机副本；
 * 回执里中软那一项的说法；对外几处“本机删除事项不会删除中软上的加密副本 / 保存到律所停止使用”按新行为改写（收窄）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { OWNER_DELETED_TEXT, RELAY_COPY_RETENTION_TEXT, removeLocalCopyLines, shareRelayEnableLines, syncNotice, aiRoleOf } from "../src/lib/team-matters.ts";
import { receiptRestoreText, receiptRows } from "../src/lib/deletion-receipt.ts";
import { relayErrorText, syncOutcomeText } from "../src/lib/relay-text.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const OLD = /本机删除事项不会删除中软上的(加密)?副本|本机删除事项、关闭同步都不删|保存到律所停止使用/;

test("同事一侧：sync = deleted 的说明行；事项页一条说明 + “从我的电脑移除…”（与被移出同一处，转只读）；移除确认框第二条如实", () => {
  assert.deepEqual(syncNotice("deleted"), { text: OWNER_DELETED_TEXT, enable: false });
  assert.match(OWNER_DELETED_TEXT, /^负责人已删除这个事项：中软上的加密副本已删除，之后不会再和同事同步/);
  assert.equal(removeLocalCopyLines(true)[1], "负责人已删除这个事项，中软上的加密副本也已删除；其他同事电脑上的副本由他们自己处理。");
  assert.match(removeLocalCopyLines()[1]!, /负责人和其他同事电脑上的这个事项、中软那里的加密副本都不受影响/, "被移出的照旧");
  const mt = code("pages/Matter.tsx");
  assert.match(mt, /const ownerDeleted = !removedMe && \(!!matter\.deleted_by_owner \|\| members\?\.deleted_by_owner === true \|\| members\?\.sync === "deleted"\);/);
  assert.match(mt, /<span>\{ownerDeleted \? OWNER_DELETED_TEXT : REMOVED_ME_TEXT\}<\/span>/);
  assert.match(mt, /<RemoveLocalCopyDialog\s*matter=\{matter\}\s*ownerDeleted=\{ownerDeleted\}/);
  assert.match(mt, /removeLocalCopyLines\(ownerDeleted\)\.map/);
  assert.match(mt, /const locked = closed \|\| viewOnly \|\| removedMe \|\| ownerDeleted;/);
  // “立即同步”结果句：负责人删掉的那个事项不算“没同步成功”
  assert.equal(relayErrorText("matter_deleted_by_owner"), "负责人已删除其中一个事项，那个事项不再和同事同步");
  const empty = { ran: true, exported: 0, uploaded: 0, downloaded: 0, applied: 0, held: 0, dropped: 1, errors: [] as string[] };
  assert.match(syncOutcomeText({ push: { ...empty, errors: ["matter_deleted_by_owner"] }, pull: empty }), /负责人已删除其中一个事项/);
});

test("删除回执：中软那一项没删成写“联网后自动删除”；已删除、由别人管理照常；能不能恢复不再说“运维按事项处理”", () => {
  const rows = receiptRows([
    { where: "中软共享中继（同步段与块的密文）", status: "pending", note: "这次没删成，会自动重试" },
    { where: "中软共享中继（同步段与块的密文）", status: "deleted", note: "" },
    { where: "中软共享中继（同步段与块的密文）", status: "kept", note: "由王律师删除" },
  ]);
  assert.deepEqual(rows.map((r) => [r.where, r.status, r.tone]), [
    ["中软上的加密副本", "联网后自动删除", "other"],
    ["中软上的加密副本", "已删除", "deleted"],
    ["中软上的加密副本", "保留", "kept"],
  ]);
  assert.doesNotMatch(receiptRestoreText(false), /运维/);
  assert.match(receiptRestoreText(false), /无法恢复/);
});

test("对外说法按新行为改写（收窄）：开通确认框、授权卡的数据去向、数据去向页、规则起草说明都不再说“本机删除不删中软副本 / 保存到律所停止使用”", () => {
  assert.equal(RELAY_COPY_RETENTION_TEXT, "服务方存的加密副本在负责人删除团队共享事项时一并删除；关闭同步不删已存的副本。");
  assert.ok(shareRelayEnableLines(1).includes(RELAY_COPY_RETENTION_TEXT));
  for (const l of shareRelayEnableLines(2)) assert.doesNotMatch(l, OLD, l);
  const tm = code("lib/team-matters.ts");
  // 第 74 批（D-323）：中软在这里写作“同事之间同步的服务方”
  assert.match(tm, /\{ key: "zr_relay", label: "中软", text: "同事之间同步的服务方：保存加密副本，打不开内容；负责人删除事项时一并删除" \}/);
  assert.equal(aiRoleOf("云端转发 AI 请求，不保存内容；同事之间同步时保存加密副本，打不开内容；负责人删除事项时一并删除", true), "云端转发 AI 请求，不保存内容", "AI 次处理者那段仍不写同步");
  const cn = code("pages/Connections.tsx");
  assert.doesNotMatch(cn, OLD);
  assert.match(cn, /负责人删除事项时一并删除\$\{relayOn \? "" : "；本所已关闭这一项，已存的仍在"\}/);
  assert.match(cn, /负责人删除团队共享事项时一并删除中软上的副本，关闭后已存的副本保留到律所停止使用/);
  // 全库律师层源码：旧说法一处不留
  for (const f of ["lib/team-matters.ts", "pages/Connections.tsx", "components/ShareRelayRow.tsx", "pages/Matter.tsx", "lib/deletion-receipt.ts"]) assert.doesNotMatch(code(f), /本机删除事项不会删除中软上的(加密)?副本|本机删除事项、关闭同步都不删/, f);
});

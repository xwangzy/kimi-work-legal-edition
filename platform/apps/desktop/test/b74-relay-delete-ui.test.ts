/**
 * 第 74 批客户端（V48，D-320；D-330）：删除团队共享事项时删除中软上的加密副本（删除后 7 天内彻底清除）——同事一侧“负责人已删除这个事项”、可删本机副本；
 * 没有负责人签名的删除记录时只告警“中软上的副本被异常删除（原因未确认）”，不转只读、不给删本机副本；
 * 回执里中软那一项的说法；对外几处“本机删除事项不会删除中软上的加密副本 / 保存到律所停止使用”按新行为改写（收窄）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { OWNER_DELETED_TEXT, RELAY_COPY_MISSING_TEXT, RELAY_COPY_RETENTION_TEXT, removeLocalCopyLines, shareRelayEnableLines, syncNotice, aiRoleOf, teamFaultText } from "../src/lib/team-matters.ts";
import { receiptRestoreText, receiptRows } from "../src/lib/deletion-receipt.ts";
import { relayErrorText, syncOutcomeText } from "../src/lib/relay-text.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const OLD = /本机删除事项不会删除中软上的(加密)?副本|本机删除事项、关闭同步都不删|保存到律所停止使用/;

test("同事一侧：sync = deleted 的说明行；事项页一条说明 + “从我的电脑移除…”（与被移出同一处，转只读）；移除确认框第二条如实", () => {
  assert.deepEqual(syncNotice("deleted"), { text: OWNER_DELETED_TEXT, enable: false });
  assert.match(OWNER_DELETED_TEXT, /^负责人已删除这个事项：中软上的加密副本已删除（7 天内清除，备份里的旧副本再过 14 天内清除），之后不会再和同事同步/);
  assert.equal(removeLocalCopyLines(true)[1], "负责人已删除这个事项，中软上的加密副本也已删除（7 天内清除，备份里的旧副本再过 14 天内清除）；其他同事电脑上的副本由他们自己处理。");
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

test("D-330 第 2 条：没有负责人签名的删除记录——只告警“异常删除（原因未确认）”：事项页一条橙色告警、不转只读、不给“从我的电脑移除”；说法不讲术语", () => {
  assert.deepEqual(syncNotice("copy_missing"), { text: RELAY_COPY_MISSING_TEXT, enable: false });
  assert.match(RELAY_COPY_MISSING_TEXT, /^中软上的副本被异常删除（原因未确认）：没有负责人签名的删除记录，这不是负责人删除的/);
  assert.match(RELAY_COPY_MISSING_TEXT, /照常可用、可以继续改，同步会自动重试/);
  assert.doesNotMatch(RELAY_COPY_MISSING_TEXT, /中继|控制成员|纪元|包裹|证书|声明/);
  assert.match(relayErrorText("relay_copy_missing")!, /^中软上有一个事项的副本被异常删除（原因未确认，不是负责人删除的）/);
  const mt = code("pages/Matter.tsx");
  assert.match(mt, /const copyMissing = !removedMe && !ownerDeleted && \(!!matter\.relay_copy_missing \|\| members\?\.relay_copy_missing === true \|\| members\?\.sync === "copy_missing"\);/);
  assert.match(mt, /\{copyMissing && \(\s*<div className="banner banner-orange banner-inline relay-copy-missing-note" role="alert">\s*<span>\{RELAY_COPY_MISSING_TEXT\}<\/span>\s*<\/div>/);
  assert.doesNotMatch(mt, /const locked = [^;]*copyMissing/, "不转只读");
  // D-330 第 5 条 / 第 1 条：接手与移出的两种新拒绝原因走内核原句
  for (const reason of ["departed_stale", "relay_controller_devices_stopped"]) assert.equal(teamFaultText({ code: "validation", reason, message: "内核原句" } as never), "内核原句", reason);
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
  assert.equal(RELAY_COPY_RETENTION_TEXT, "服务方存的加密副本在负责人删除团队共享事项后 7 天内清除，备份里的旧副本再过 14 天内清除；关闭同步不删已存的副本。访问日志里只有随机事项编号，保留 190 天。");
  assert.ok(shareRelayEnableLines(1).includes(RELAY_COPY_RETENTION_TEXT));
  for (const l of shareRelayEnableLines(2)) assert.doesNotMatch(l, OLD, l);
  const tm = code("lib/team-matters.ts");
  // 第 74 批（D-323）：中软在这里写作“同事之间同步的服务方”
  assert.match(tm, /\{ key: "zr_relay", label: "中软", text: "同事之间同步的服务方：保存加密副本，打不开内容；负责人删除事项后 7 天内清除，备份里的旧副本再过 14 天内清除" \}/);
  assert.equal(aiRoleOf("云端转发 AI 请求，不保存内容；同事之间同步时保存加密副本，打不开内容；负责人删除事项时一并删除", true), "云端转发 AI 请求，不保存内容", "AI 次处理者那段仍不写同步");
  assert.equal(aiRoleOf("云端转发 AI 请求，不保存内容；负责人删除事项后 7 天内清除，备份里的旧副本再过 14 天内清除", true), "云端转发 AI 请求，不保存内容", "新说法同样去掉");
  const cn = code("pages/Connections.tsx");
  assert.doesNotMatch(cn, OLD);
  assert.match(cn, /负责人删除事项后 7 天内清除，备份里的旧副本再过 14 天内清除\$\{relayOn \? "" : "；本所已关闭这一项，已存的仍在"\}/);
  assert.match(cn, /负责人删除团队共享事项后，中软上的副本 7 天内清除，备份里的旧副本再过 14 天内清除（访问日志里的随机事项编号保留 190 天）；关闭后已存的副本保留到律所停止使用/);
  // 全库律师层源码：旧说法一处不留
  for (const f of ["lib/team-matters.ts", "pages/Connections.tsx", "components/ShareRelayRow.tsx", "pages/Matter.tsx", "lib/deletion-receipt.ts"]) assert.doesNotMatch(code(f), /本机删除事项不会删除中软上的(加密)?副本|本机删除事项、关闭同步都不删/, f);
});

/**
 * 第 74 批（V48）修复 FX5：真实端到端验收 A·P1-2、P2-1、P2-4、P2-5、P3-6、P3-8 与 B·QB-2、QB-3 的客户端口径。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { relayPoint, residencyPoint, residencySpaceOf } from "../src/lib/ai-notice.ts";
import { authorizationLineWithRecorder, authorizationPendingText } from "../src/lib/authorization.ts";
import { transferPendingLine } from "../src/lib/team-matters.ts";
import { receiptOwnerDeleted, receiptRelayNote, receiptRestoreText, receiptRows } from "../src/lib/deletion-receipt.ts";
import { planNoteText, rowCharge } from "../src/lib/personal-usage.ts";

const code = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("A·P1-2：首次用 AI 告知与数据去向页首按空间如实写——个人空间维持原话；团队空间写只有我的事项只在这台电脑、团队共享事项经中软加密同步、中软打不开", () => {
  assert.equal(residencySpaceOf("personal", "account_ca"), "personal");
  assert.equal(residencySpaceOf("team", "account_ca"), "team");
  assert.equal(residencySpaceOf(null, "firm_root"), "team", "律所版（律所根签发、未标空间）按团队写");
  assert.equal(residencySpaceOf(null, null), "personal");
  assert.equal(residencySpaceOf("personal", "account_ca", true), "team", "本所开过团队共享（有已存的加密副本）也按团队写");
  // 个人空间：原话不动
  assert.deepEqual(residencyPoint("personal", "notice"), { title: "案卷只在这台电脑", body: "原件、成果和代号对照表加密保存在本机。" });
  assert.deepEqual(residencyPoint("personal", "page"), { title: "案卷只在这台电脑", body: "原件、成果和代号对照表加密保存在本机，不上传到任何地方。" });
  assert.deepEqual(relayPoint("personal"), { title: "中转不留正文", body: "中软的转发服务只转发，不保存正文，只记录账号与用量。后面的模型平台是否留存、在哪里处理，还在取得书面确认。" });
  // 团队空间：不再说“不上传到任何地方”“案卷只在这台电脑”
  const n = residencyPoint("team", "notice");
  assert.equal(n.title, "只有我的事项只在这台电脑");
  assert.match(n.body, /团队共享事项经中软加密同步给事项成员，中软打不开内容。$/);
  const p = residencyPoint("team", "page");
  assert.match(p.body, /团队共享事项经中软加密同步到事项成员的电脑，中软只保存打不开的加密副本。$/);
  assert.match(residencyPoint("team", "page", "folder").body, /律所指定的共享文件夹/);
  for (const t of [n, p, relayPoint("team")]) assert.doesNotMatch(`${t.title}${t.body}`, /不上传到任何地方|^案卷只在这台电脑|中软只转发，不保存内容/);
  assert.equal(relayPoint("team").title, "AI 请求：中转不留正文");
  // 接线：告知与页首都按工作空间取，不再写死
  const ai = code("components/AiNotice.tsx");
  assert.match(ai, /residencyPoint\(residencySpaceOf\(ws\.kind, ws\.issuer\), "notice"\)/);
  assert.doesNotMatch(ai, /<b>案卷只在这台电脑<\/b>/);
  const cn = code("pages/Connections.tsx");
  assert.match(cn, /const space = residencySpaceOf\(ws\.kind, ws\.issuer, relayStored \|\| syncOn\);/);
  assert.match(cn, /<b>\{keep\.title\}<\/b>\s*<span>\{keep\.body\}<\/span>/);
  assert.doesNotMatch(cn, /不上传到任何地方/);
});

test("A·P2-1：团队共享事项的客户授权按事项记录——还没记录时说明“事项成员记录一次即可”；只看成员写“由负责人或同事记录”", () => {
  assert.deepEqual(authorizationPendingText({ viewer: true, team: false }), { pill: "由负责人记录客户授权", line: "尚未记录：由负责人记录客户授权" }, "个人事项照旧");
  assert.match(authorizationPendingText({ viewer: false, team: false }).line, /^尚未记录：第一次用 AI 时记录授权依据；在此之前只能用不联网的本机功能$/);
  assert.equal(authorizationPendingText({ viewer: true, team: true }).pill, "由负责人或同事记录客户授权");
  assert.match(authorizationPendingText({ viewer: false, team: true }).line, /事项成员记录一次即可，同事电脑同步生效/);
  assert.match(code("components/MatterHeader.tsx"), /authorizationPendingText\(\{ viewer, team: matter\.collab_scope === "team" \}\)/);
  assert.match(code("components/MatterHeader.tsx"), /matter\.collab_scope === "team" \? "这台电脑与事项成员的电脑，已加密（中软只保存打不开的加密副本）" : "存在这台电脑，已加密"/, "事项头“案卷保存”一行同一口径");
  // 同事记录的授权：事项头写记录人
  const ok = { basis_complete: true, basis_state: "valid", basis_source: "engagement_terms", basis_ref: "委托代理合同第 9 条", basis_recorded_by: "苏若溪" };
  assert.equal(authorizationLineWithRecorder({ ...ok, collab_scope: "team" }), "已取得 · 按委托合同条款（委托代理合同第 9 条） · 苏若溪记录");
  assert.equal(authorizationLineWithRecorder({ ...ok, collab_scope: "personal" }), "已取得 · 按委托合同条款（委托代理合同第 9 条）", "个人事项照旧");
  assert.equal(authorizationLineWithRecorder({ ...ok, basis_complete: false, collab_scope: "team" }), "尚未记录客户授权");
});

test("A·P2-4：负责人转让停在“等对方同步一次”——成员页常显状态行与“继续交接”（按记下的接手人与交出后角色续做）", () => {
  assert.equal(transferPendingLine(null), null);
  const w = transferPendingLine({ name: "方承泽", my_role_after: "viewer", peer_synced: false })!;
  assert.equal(w.action, "继续交接");
  assert.match(w.text, /^负责人还没交完：要等方承泽的电脑在这个事项里同步一次自己的改动.*在那之前你仍是负责人。方承泽做完后点“继续交接”。$/);
  const r = transferPendingLine({ name: "方承泽", my_role_after: "viewer", peer_synced: true })!;
  assert.match(r.text, /已在这个事项里同步过，可以继续交接；交完后你改为“只看”/);
  assert.match(transferPendingLine({ name: "usr_x_u1", my_role_after: "editor", peer_synced: false })!.text, /要等对方的电脑/, "没有姓名时不露编号");
  const tm = code("components/TeamMatter.tsx");
  assert.match(tm, /const pending = transferPendingLine\(view\.transfer_pending\);/);
  assert.match(tm, /\.transferOwner\(matter\.matter_id, p\.to_user, p\.my_role_after\)/);
  assert.match(tm, /\{busy === "transfer" \? "正在继续…" : pending\.action\}/);
});

test("A·P2-5 / P3-6：负责人已删除后，同事删本机副本的回执如实写；中软副本 7 天内彻底清除写进正文", () => {
  const ownerDeleted = [
    { where: "本机（本设备）", status: "deleted", note: "" },
    { where: "负责人的电脑", status: "deleted", note: "负责人已删除这个事项（这台电脑核验过负责人签名的删除声明）" },
    { where: "其他同事的电脑", status: "pending", note: "负责人已删除这个事项；其他同事电脑上若还留着副本，由他们自己删除" },
    { where: "中软共享中继（同步段与块的密文）", status: "deleted", note: "" },
  ];
  assert.deepEqual(receiptRows(ownerDeleted).map((r) => [r.where, r.status]), [
    ["这台电脑", "已删除"],
    ["负责人的电脑", "已删除"],
    ["其他同事的电脑", "由他们各自删除"],
    ["中软上的加密副本", "已删除"],
  ]);
  assert.equal(receiptOwnerDeleted(ownerDeleted), true);
  const text = receiptRestoreText(true, true);
  assert.doesNotMatch(text, /照旧|重新把你加进来/);
  assert.match(text, /负责人已删除这个事项，中软上的加密副本也已删除（7 天内清除，备份里的旧副本再过 14 天内清除）/);
  // 此前签发的回执（负责人已删除时仍写“负责人与其他同事的电脑 保留”）：正文按说明如实改写，删除清单原话不动
  const old = [{ where: "负责人与其他同事的电脑", status: "kept", note: "负责人已删除这个事项；其他同事电脑上若还留着副本，由他们自己删除" }];
  assert.equal(receiptOwnerDeleted(old), true);
  assert.deepEqual(receiptRows(old).map((r) => [r.where, r.status]), [["其他同事的电脑", "由他们各自删除"]]);
  // 被移出（负责人还在）照旧
  const removed = [{ where: "负责人与其他同事的电脑", status: "kept", note: "你已被负责人移出这个事项：事项在负责人与其他同事那边照旧，这次只删了你这台电脑上的副本" }];
  assert.equal(receiptOwnerDeleted(removed), false);
  assert.match(receiptRestoreText(true, false), /负责人那边的事项照旧/);
  // P3-6：中软副本已删时正文补一句；没删成或没有这一项时不补
  assert.equal(receiptRelayNote(ownerDeleted), "中软上的加密副本已删除，7 天内清除，备份里的旧副本再过 14 天内清除。");
  assert.equal(receiptRelayNote([{ where: "中软共享中继（同步段与块的密文）", status: "pending", note: "" }]), "");
  assert.doesNotMatch(code("components/MatterLifecycle.tsx"), /删除后任何人都无法恢复/);
});

test("A·P3-8：负责人已删除、转只读的事项页不再给“客户授权待记录”“复核 N 份草稿”", () => {
  assert.match(code("pages/Matter.tsx"), /removed=\{removedMe \|\| ownerDeleted\}/);
  const ov = code("components/MatterOverview.tsx");
  assert.match(ov, /const derived = readOnly \? \[\] : list\.derived;/);
  assert.match(ov, /\{derived\.map\(\(d, i\) => \{/);
});

test("B·QB-2 / QB-3：成功且有用量、比例被舍成 0 的一行写“<0.1%”；试用说明按两次实测写“约 2～3 单”", () => {
  const base = { at: "x", kind: "chat" as const, alias: "legal/k2.6", label: "K2.6", tokens_in: 1200, tokens_cached: 0, tokens_out: 300, outcome: "ok", partial: false, estimated: false };
  assert.deepEqual(rowCharge({ ...base, charge_ratio: 0 }, 1), { counted: true, text: "<0.1%" });
  assert.deepEqual(rowCharge({ ...base, charge_ratio: 0.00004 }, 1), { counted: true, text: "<0.1%" });
  assert.deepEqual(rowCharge({ ...base, outcome: "upstream_error", charge_ratio: 0 }, 1), { counted: false, text: "未计入 · 未成功" }, "没成功的照旧");
  assert.equal(planNoteText("自助注册试用 14 天，84 元额度（按价目计），审合同（含修订稿）约 2～3 单，问答可用数百次"), "自助注册试用 14 天，审合同（含修订稿）约 2～3 单，问答可用数百次");
});

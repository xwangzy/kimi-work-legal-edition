/**
 * 第 74 批（V48）D7 界面一侧：D-324 共享依据（无缺省、“其他”须说明、边界四句、补记提示）、D-323 授权卡两段与停止同步的边界、
 * 旧团队清单视为已覆盖、同事电脑上的去向记录只读。纯函数 + 接线（源码断言）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  EMPTY_SHARE_BASIS,
  SHARE_BASIS_OPTIONS,
  SHARE_BASIS_REF_MAX,
  SYNC_STOP_TEXT,
  shareBasisLine,
  shareBasisMissing,
  shareBasisPrompt,
  shareBasisReady,
  shareBasisRecorded,
  shareBasisText,
  shareBasisToSubmit,
  shareBoundaryLines,
} from "../src/lib/share-basis.ts";
import { needsReconfirm } from "../src/lib/authorization.ts";
import { authzFlowRows, reconfirmReason, shareMatterLines } from "../src/lib/team-matters.ts";
import type { ShareBasisView } from "../src/api.ts";

const code = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");
const JARGON = /中继|证书|纪元|包裹|relay|epoch/i;
const V: ShareBasisView = { basis: "engagement_team", label: "委托合同 / 授权委托书约定由本所律师团队承办", note: null, ref: "委托合同 YF-2026-018", recorded_by: "usr_a", recorded_by_name: "王律师", recorded_at: "2026-11-28T03:04:05.000Z" };

test("共享依据：三项、没有缺省；“其他”须写说明；出处至多 60 字；只提交该交的", () => {
  assert.deepEqual(SHARE_BASIS_OPTIONS.map((o) => o.v), ["engagement_team", "client_consent", "other"]);
  assert.deepEqual(SHARE_BASIS_OPTIONS.map((o) => o.label), ["委托合同 / 授权委托书约定由本所律师团队承办", "已另行告知客户并取得同意", "其他"]);
  assert.equal(EMPTY_SHARE_BASIS.kind, null, "没有缺省");
  assert.equal(shareBasisReady(EMPTY_SHARE_BASIS), false);
  assert.equal(shareBasisMissing(EMPTY_SHARE_BASIS), "选一项共享依据后可继续");
  assert.equal(shareBasisMissing({ kind: "other", note: "  ", ref: "" }), "选“其他”时写一句说明");
  assert.equal(shareBasisReady({ kind: "other", note: "法律援助指派，所内规定", ref: "" }), true);
  assert.equal(shareBasisReady({ kind: "client_consent", note: "", ref: "字".repeat(SHARE_BASIS_REF_MAX + 1) }), false);
  assert.deepEqual(shareBasisToSubmit({ kind: "engagement_team", note: "不交", ref: "  合同 18 号 " }), { basis: "engagement_team", ref: "合同 18 号" });
  assert.deepEqual(shareBasisToSubmit({ kind: "other", note: " 法援指派 ", ref: "" }), { basis: "other", note: "法援指派" });
  assert.equal(shareBasisToSubmit(EMPTY_SHARE_BASIS), null);
});

test("边界四句与停止同步的一句：同事能看全部、中软打不开、移出换新密钥但收不回、客户要求只由你经办选“只有我”；律师层不讲内部词", () => {
  const b = shareBoundaryLines();
  assert.equal(b.length, 4);
  assert.match(b[0]!, /全部材料与成果/);
  assert.match(b[1]!, /中软只保存打不开的加密副本/);
  assert.match(b[2]!, /移出同事会换新密钥.*已到他电脑上的收不回/);
  assert.match(b[3]!, /客户要求只由你经办的，请选“只有我”/);
  assert.equal(SYNC_STOP_TEXT, "撤回 AI 授权只停用 AI；要停止同事之间同步，请移出同事（会换新密钥）或删除事项（同时删除中软上的加密副本）。");
  for (const l of [...b, SYNC_STOP_TEXT, ...shareMatterLines()]) assert.doesNotMatch(l, JARGON, l);
  // 转团队共享的确认框：先边界、再“AI 怎么处理没有变”、最后不可改回
  const s = shareMatterLines();
  assert.deepEqual(s.slice(0, 4), b);
  assert.match(s[4]!, /^AI 怎么处理没有变，客户授权不用重新记录/);
});

test("依据一行与记录人：有依据写依据 · 出处 · 日期记录人；没有依据按角色说；旧内核不出这一行", () => {
  assert.equal(shareBasisText(V), "委托合同 / 授权委托书约定由本所律师团队承办");
  assert.equal(shareBasisText({ ...V, basis: "other", label: "其他", note: "法律援助指派，所内规定" }), "其他：法律援助指派，所内规定");
  assert.match(shareBasisRecorded(V), /^11 月 28 日 王律师记录$/);
  assert.match(shareBasisLine(V, true)!, /^委托合同 \/ 授权委托书约定由本所律师团队承办 · 出处 委托合同 YF-2026-018 · 11 月 28 日 王律师记录$/);
  assert.equal(shareBasisLine(null, true), "还没记录：请在事项页补记共享依据");
  assert.equal(shareBasisLine(null, false), "负责人还没补记共享依据");
  assert.equal(shareBasisLine(null, null), "还没记录（由负责人补记）");
  assert.equal(shareBasisLine(undefined, true), null);
});

test("补记提示：已有团队事项没有依据——负责人给“补记”，同事只看一句；有依据、个人事项、旧内核、被移出、已结案不出现", () => {
  const m = { collab_scope: "team", share_basis: null, my_role: "owner", lifecycle: "active" } as const;
  assert.equal(shareBasisPrompt(m)?.canRecord, true);
  assert.match(shareBasisPrompt(m)!.text, /同步照常进行/);
  const peer = shareBasisPrompt({ ...m, my_role: "editor" })!;
  assert.deepEqual([peer.canRecord, peer.text.startsWith("负责人还没补记共享依据")], [false, true]);
  assert.equal(shareBasisPrompt({ ...m, share_basis: V }), null);
  assert.equal(shareBasisPrompt({ ...m, collab_scope: "personal" }), null);
  assert.equal(shareBasisPrompt({ collab_scope: "team", my_role: "owner" }), null, "旧内核没给这一项（undefined）");
  assert.equal(shareBasisPrompt(m, { removed: true }), null);
  assert.equal(shareBasisPrompt(m, { deleted: true }), null);
  assert.equal(shareBasisPrompt({ ...m, lifecycle: "closed" }), null);
});

test("D-323：旧团队清单视为已覆盖（不出重新确认卡）；转团队共享不再说“改为团队共享，请重新确认”；中软写作同步服务方", () => {
  assert.equal(needsReconfirm({ basis_notice_version: "sp-2026-11-team" }, "sp-2026-11"), false);
  assert.equal(needsReconfirm({ basis_notice_version: "sp-2025-01" }, "sp-2026-11"), true, "别的旧版本照旧");
  assert.equal(reconfirmReason({ collab_scope: "team", authorization_history: [{ scope: "personal" }] }, "sp-2026-11"), "list");
  const t = authzFlowRows(null, { team: true }).rows.find((r) => r.key === "zr_relay")!;
  // 第 74 批（D-330 第 3 条）：中软按 7 天软删除，说法改为“删除后 7 天内彻底清除”
  assert.deepEqual([t.when, t.text], ["on_team_share", "同事之间同步的服务方：保存加密副本，打不开内容；负责人删除事项后 7 天内清除，备份里的旧副本再过 14 天内清除"]);
});

test("接线：授权卡两段（第二段带共享依据一行与停止同步的边界）；开始前确认与事项页都传依据", () => {
  const consent = code("components/Consent.tsx");
  assert.match(consent, /const basisLine = team \? shareBasisLine\(shareBasis, isOwner\) : null;/);
  const i = consent.indexOf("teamRows.map");
  const j = consent.indexOf("<dt>共享依据</dt>");
  const k = consent.indexOf("{SYNC_STOP_TEXT}");
  assert.ok(i > 0 && j > i && k > j, "共享依据与边界都在“选团队共享时已发生”一段里");
  assert.ok(consent.indexOf("授权要覆盖") < i, "第一段只有 AI 去向");
  for (const f of ["components/RunSheet.tsx", "components/BasisDialog.tsx"]) {
    assert.match(code(f), /shareBasis=\{matter\.share_basis !== undefined \? matter\.share_basis : defaults\?\.share_basis\}/, f);
    assert.match(code(f), /isOwner=\{matter\.my_role \? matter\.my_role === "owner" : null\}/, f);
  }
});

test("接线：新建两处与转换确认框都要依据（选团队共享时出现、未选不能提交）；事项页补记提示与补记弹窗；数据去向记录页“同事之间同步”一段", () => {
  const tm = code("components/TeamMatter.tsx");
  assert.match(tm, /\{effective === "team" && basis && onBasis && <ShareBasisField value=\{basis\} onChange=\{onBasis\} compact=\{!modal\} \/>\}/);
  assert.match(tm, /await api\.updateMatter\(matter\.matter_id, \{ collab_scope: "team", share_basis: sb \}\);/);
  assert.match(tm, /disabled=\{busy \|\| \(mode === "add" && n === 0\) \|\| \(mode === "share" && \(!ws\.ready \|\| !!basisNeed\)\)\}/);
  assert.match(tm, /<ShareBasisField value=\{basis\} onChange=\{setBasis\} boundary=\{false\} \/>/, "确认框上方已列边界，这里不重复");
  const nm = code("components/NewMatter.tsx");
  assert.match(nm, /const basisNeed = base\.collab_scope === "team" \? shareBasisMissing\(basis\) : null;/, "回落到只有我时不要依据");
  assert.match(nm, /submit: sb \? \{ \.\.\.base, share_basis: sb \} : base/);
  assert.match(nm, /<button className="btn-primary" disabled=\{busy \|\| !!sc\.basisNeed\}/);
  assert.match(nm, /basis=\{sc\.basis\} onBasis=\{sc\.setBasis\}/);
  const mp = code("components/MatterPlace.tsx");
  assert.match(mp, /disabled=\{busy \|\| !title\.trim\(\) \|\| !stance \|\| !!sc\.basisNeed\}/);
  assert.match(mp, /basis=\{sc\.basis\} onBasis=\{sc\.setBasis\}/);
  const sb = code("components/ShareBasis.tsx");
  assert.match(sb, /role="radiogroup" aria-label="共享依据"/);
  assert.match(sb, /className=\{`authz-kind\$\{value\.kind === o\.v \? " on" : ""\}`\}/, "与客户授权同一种选择卡");
  assert.match(sb, /api\.setShareBasis\(matter\.matter_id, sub\)/);
  for (const k of ["<dt>共享依据</dt>", "<dt>出处</dt>", "<dt>记录人</dt>", "<dt>时间</dt>", "{SYNC_STOP_TEXT}"]) assert.ok(sb.includes(k), k);
  const mt = code("pages/Matter.tsx");
  assert.match(mt, /shareBasisPrompt\(matter, \{ removed: removedMe, deleted: ownerDeleted \}\)/);
  assert.match(mt, /<ShareSyncSection flows=\{matter\.data_flows\} basis=\{matter\.share_basis\}/);
  assert.match(mt, /<ShareBasisDialog/);
});

test("同事电脑上的去向记录只读：事项与任务的数据去向里不给核对按钮、写明是谁的任务；概览“不确定是否已经发出”不数它", () => {
  const df = code("components/DataFlow.tsx");
  assert.match(df, /\{!r\.foreign && r\.outcome === "unknown" && note\.reconcile !== "done" && \(/);
  assert.match(df, /同事电脑上发出，这里只读；结果以他电脑上的记录为准，不用你核对/);
  assert.match(code("pages/Boards.tsx"), /x\.outcome === "unknown" && !x\.foreign/);
  const mt = code("pages/Matter.tsx");
  assert.match(mt, /r\.foreign && \(r\.outcome === "unknown" \|\| r\.completed === 0\) \? "以同事电脑为准"/);
  assert.match(mt, /（同事电脑上发出，只读）/);
});

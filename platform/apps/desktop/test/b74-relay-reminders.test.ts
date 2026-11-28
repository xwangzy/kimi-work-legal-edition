/**
 * 第 74 批客户端（V48，D-319，A7 U-1～U-3）：同事之间同步到期与过期——成员只提示“请提醒管理员续期”、过期如实写“本所规则已过期”；
 * 管理员过期后提醒不消失、律所版有“等你确认”；管理员启动 / 登录后弹一次续期卡（点了才确认，不自动签）。纯函数 + 关键接线 + 文案门禁。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { memberExpiringText, needsShareRefresh, RELAY_EXPIRED_TEXT, relaySyncOf, renewPromptOf, RENEW_PROMPT_DAYS, syncNotice, addResultText } from "../src/lib/team-matters.ts";
import { teamShareLine } from "../src/lib/relay-text.ts";
import { sidebarFoot } from "../src/lib/user-card.ts";
import type { ShareRelayStatus } from "../src/api.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

test("U-2：规则回退按原因如实说——过期要管理员续期（不再一律“联网后自动恢复”）；没收到、确认人数不够、软件太旧各有一句", () => {
  const fb = (r: string | null) => teamShareLine({ blocked: "not_allowed", policy_fallback: true, policy_fallback_reason: r });
  assert.equal(fb("expired"), "同事之间同步：已暂停 · 本所规则已过期，请管理员在 设置 → 团队 里续期");
  assert.equal(fb("none_received"), "同事之间同步：已暂停 · 这台电脑还没收到最新的本所规则，联网后自动恢复");
  assert.equal(fb(null), "同事之间同步：已暂停 · 这台电脑还没收到最新的本所规则，联网后自动恢复", "旧内核不给原因：照旧");
  assert.match(fb("signers_insufficient"), /确认人数不够/);
  assert.match(fb("unrecognized_newer"), /请更新软件/);
  assert.equal(teamShareLine({ blocked: "not_allowed", policy_fallback: false }), "同事之间同步：未开通 · 管理员开通后，团队共享事项才会在同事电脑之间同步", "所内没开通照旧");
  // 事项成员页：sync = expired 有说明行（原来 unknown 没有任何说明）
  assert.deepEqual(syncNotice("expired"), { text: RELAY_EXPIRED_TEXT, enable: false });
  assert.match(RELAY_EXPIRED_TEXT, /^本所规则已过期，同事之间同步已暂停：请管理员在 设置 → 团队 里续期/);
  assert.equal(syncNotice("unknown"), null, "不知道时照旧不替它说");
  assert.equal(relaySyncOf({ blocked: "not_allowed", policy_fallback: true, policy_fallback_reason: "expired", credential_error: null }), "expired");
  assert.equal(relaySyncOf({ blocked: "not_allowed", policy_fallback: true, policy_fallback_reason: "signers_insufficient", credential_error: null }), "unknown");
  assert.equal(needsShareRefresh("expired"), true, "管理员刚续期：打开团队页即刷新");
  assert.equal(addResultText([{ name: "陈律师", can_receive: true }], [], "expired"), "已加入陈律师。", "过期期间不说“下次同步时收到”");
});

test("U-1：成员一侧到期前 7 天只提示、不给按钮——“本所同事之间同步 n 天后到期：请提醒管理员续期”；过期、还早、没有提醒都不在这里说", () => {
  assert.equal(memberExpiringText({ days_left: 5 }), "本所同事之间同步 5 天后到期：请提醒管理员续期");
  assert.equal(memberExpiringText({ days_left: 0 }), "本所同事之间同步今天到期：请提醒管理员续期");
  assert.equal(memberExpiringText({ days_left: 8 }), null);
  assert.equal(memberExpiringText({ days_left: 0, state: "expired" }), null, "过期由那一行的“已暂停 · 本所规则已过期”说");
  assert.equal(memberExpiringText(null), null);
  assert.equal(memberExpiringText({ days_left: "3" }), null);
  // 团队页“协作与离开”那一行：只给不能续期的人（管理员页顶另有提醒），不是按钮
  const ts = code("components/TeamShare.tsx");
  assert.match(ts, /\{!canEnable && memberExpiringText\(st\.share_relay_expiring\) && \(\s*<p className="share-expiring" role="status">/);
  assert.doesNotMatch(ts.slice(ts.indexOf('className="share-expiring"'), ts.indexOf('className="share-expiring"') + 200), /<button/);
  assert.match(src("styles-team.css"), /\.share-expiring \{[^}]*color: var\(--status-warning-text\)/);
});

test("侧栏底部：管理员过期后提醒不消失；律所版“等你确认”排在到期之前；成员只说“请提醒管理员续期”（点开是团队页，没有续期按钮）", () => {
  const ok = { gate: true, unresolved: 0, execOk: true, pendingJoins: 0 };
  assert.deepEqual(sidebarFoot({ ...ok, relayExpiring: 3 }), { title: "同事之间同步 3 天后到期", note: "到“设置 → 团队”续期", tone: "dot-warn", href: "/connections/team" }, "第 73 批管理员原样");
  assert.deepEqual(sidebarFoot({ ...ok, relayExpired: true }), { title: "同事之间同步已过期，已暂停", note: "到“设置 → 团队”续期", tone: "dot-warn", href: "/connections/team" });
  assert.deepEqual(sidebarFoot({ ...ok, relayExpiring: 5, relayMember: true }), { title: "本所同事之间同步 5 天后到期", note: "请提醒管理员续期", tone: "dot-warn", href: "/connections/team" });
  assert.deepEqual(sidebarFoot({ ...ok, relayExpired: true, relayMember: true }), { title: "同事之间同步已暂停", note: "本所规则已过期，请提醒管理员续期", tone: "dot-warn", href: "/connections/team" });
  assert.deepEqual(sidebarFoot({ ...ok, relayExpiring: 5, relayPending: "renew" }), { title: "另一位管理员已发起续期，等你确认", note: "到“设置 → 团队”确认", tone: "dot-warn", href: "/connections/team" });
  assert.equal(sidebarFoot({ ...ok, relayPending: "enable" }).title, "另一位管理员已发起开通，等你确认");
  assert.equal(sidebarFoot({ ...ok, relayPending: "renew", relayMember: true }).tone, "dot-ok", "成员电脑不会有“等你确认”");
  assert.equal(sidebarFoot({ ...ok, relayExpired: true, pendingJoins: 1 }).title, "有 1 台电脑等你确认", "入组申请仍排在前面");
  // 接线：侧栏把内核的 share_relay_expiring（含 state = expired）与 share_relay_pending_signature 交给 sidebarFoot；不再只给团队管理员
  const sb = code("components/Sidebar.tsx");
  assert.match(sb, /share_relay_pending_signature/);
  assert.match(sb, /expired: rem\?\.state === "expired", member: !relayAdmin, pending: pendKind/);
  assert.match(sb, /relayExpired: !!relayRemind\?\.expired,\s*relayMember: !!relayRemind\?\.member,\s*relayPending: relayRemind\?\.pending \?\? null,/);
  assert.doesNotMatch(sb, /setRelayExpiring\(s\.member_role === "firm_admin"/, "原来只给管理员");
});

test("U-3：续期卡——到期 ≤ 3 天或已过期、律所版另一位管理员已发起时才弹；只给能管理的管理员；卡上就是续期弹窗那几条，点“确认…”才签", () => {
  const s = (o: Partial<ShareRelayStatus>): ShareRelayStatus => ({ relay_configured: true, state: "allowed", expires_at: "2026-12-01T00:00:00Z", days_left: 3, can_manage: true, threshold: 1, signatures: 0, pending: null, ...o });
  assert.equal(RENEW_PROMPT_DAYS, 3);
  assert.deepEqual(renewPromptOf(s({})), { kind: "renew", title: "同事之间同步 3 天后到期", lead: "到期后团队共享事项暂停同步，各人电脑上的内容不受影响。", second: false, expired: false });
  assert.equal(renewPromptOf(s({ days_left: 4 })), null, "4 天：只在侧栏与团队页提醒，不弹");
  assert.equal(renewPromptOf(s({ days_left: 0 }))?.title, "同事之间同步今天到期");
  assert.deepEqual(renewPromptOf(s({ state: "expired", days_left: 0 })), { kind: "renew", title: "同事之间同步已过期，已暂停", lead: "本所规则已过期：团队共享事项暂停同步，各人电脑上的内容不受影响；续期后恢复。", second: false, expired: true });
  assert.equal(renewPromptOf(s({ can_manage: false })), null, "合伙人等不能管理的不弹");
  assert.equal(renewPromptOf(s({ relay_configured: false })), null);
  assert.equal(renewPromptOf(s({ state: "not_allowed", days_left: null })), null);
  const pend = renewPromptOf(s({ days_left: 20, threshold: 2, pending: { draft_id: "d1", kind: "renew", digest: "x", signatures: 1, signed_by_me: false } }));
  assert.deepEqual([pend?.kind, pend?.title, pend?.second], ["renew", "另一位管理员已发起续期，等你确认", true]);
  assert.equal(renewPromptOf(s({ days_left: 20, threshold: 2, pending: { draft_id: "d1", kind: "renew", digest: "x", signatures: 1, signed_by_me: true } })), null, "我发起的：不弹给我");
  assert.equal(renewPromptOf(s({ state: "pending_second_signature", days_left: null, threshold: 2, pending: { draft_id: "d1", kind: "enable", digest: "x", signatures: 1, signed_by_me: false } }))?.title, "另一位管理员已发起开通，等你确认");

  // 接线：App 外壳挂一次；组件只在团队管理员电脑上取状态；这次启动只弹一次；“以后再说”只关掉；确认才调续期 / 开通
  const app = code("App.tsx");
  assert.match(app, /\{!guide && <ShareRelayRenewPrompt \/>\}/);
  const row = code("components/ShareRelayRow.tsx");
  const i = row.indexOf("export function ShareRelayRenewPrompt()");
  assert.ok(i > 0);
  const comp = row.slice(i);
  assert.match(comp, /k\?\.member_role !== "firm_admin" \|\| k\?\.workspace_kind === "personal"/);
  assert.match(comp, /if \(promptSeen\(key\)\) return;/);
  assert.match(comp, /markPromptSeen\(key\);/);
  assert.match(comp, /shareRelayRenewLines\(s\.threshold \?\? 1, p\.second, p\.expired\)/, "与续期弹窗同一套说明（所见即所签）");
  assert.match(comp, /carriedLine\(s\.carry_relaxations\?\.renew, p\.expired \? "restore" : "renew"\)/);
  assert.match(comp, /以后再说/);
  // 续期 / 开通只在 go() 里（按钮 onClick），挂载时的 effect 里没有
  const effect = comp.slice(comp.indexOf("useEffect("), comp.indexOf("const p = renewPromptOf(s);"));
  assert.doesNotMatch(effect, /shareRelayRenew|shareRelayEnable/, "不自动签");
  assert.match(comp, /onClick=\{\(\) => void go\(\)\}/);
});

test("文案门禁：本批新句子不讲中继、控制成员、签名、门限、席位", () => {
  const texts = [
    RELAY_EXPIRED_TEXT,
    memberExpiringText({ days_left: 2 })!,
    ...["expired", "signers_insufficient", "unrecognized_newer", "none_received"].map((r) => teamShareLine({ blocked: "not_allowed", policy_fallback: true, policy_fallback_reason: r })),
    ...[renewPromptOf({ relay_configured: true, state: "expired", expires_at: null, days_left: 0, can_manage: true, threshold: 2, signatures: 0, pending: { draft_id: "d", kind: "renew", digest: null, signatures: 1, signed_by_me: false } })!].flatMap((p) => [p.title, p.lead]),
  ];
  for (const t of texts) assert.doesNotMatch(t, /中继|控制成员|签名|门限|席位|证书|密钥/, t);
});

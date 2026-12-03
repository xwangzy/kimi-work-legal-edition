/**
 * 第 74 批客户端（V48，D-319，A7 U-1～U-3）：同事之间同步到期与过期——成员只提示“请提醒管理员续期”、过期如实写“本所规则已过期”；
 * 管理员过期后提醒不消失、律所版有“等你确认”；管理员启动 / 登录后弹一次续期卡（点了才确认，不自动签）。纯函数 + 关键接线 + 文案门禁。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { memberExpiringText, needsShareRefresh, RELAY_EXPIRED_TEXT, relaySyncOf, renewPromptOf, RENEW_PROMPT_DAYS, syncNotice, addResultText, shareRelayRow, shareRelayRenewLines, shareRelayEnableLines, DEVICE_NOT_CONFIRMED_MANAGE_TEXT, dayOnly, shareRelayDoneText as doneText } from "../src/lib/team-matters.ts";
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
  assert.deepEqual(sidebarFoot({ ...ok, relayExpiring: 5, relayMember: true }), { title: "同事之间同步 5 天后到期", note: "请提醒管理员续期", tone: "dot-warn", href: "/connections/team" }, "FX9（P7-3）：侧栏一行，不带“本所”");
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
  assert.match(app, /\{!tourOpen && <ShareRelayRenewPrompt \/>\}/);
  const row = code("components/ShareRelayRow.tsx");
  const i = row.indexOf("export function ShareRelayRenewPrompt()");
  assert.ok(i > 0);
  const comp = row.slice(i);
  assert.match(comp, /k\?\.member_role !== "firm_admin" \|\| k\?\.workspace_kind === "personal"/);
  assert.match(comp, /if \(promptSeen\(key\)\) return;/);
  assert.match(comp, /markPromptSeen\(key\);/);
  assert.match(comp, /shareRelayRenewLines\(s\.threshold \?\? 1, p\.second, p\.expired, p\.second \? s\.pending : null\)/, "与续期弹窗同一套说明（所见即所签）");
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

// ───────── 10a 虚机律所版真实验收发现的续期缺陷（F-2 / F-3 / F-4 / F-6） ─────────

const st = (o: Partial<ShareRelayStatus>): ShareRelayStatus => ({ relay_configured: true, state: "allowed", expires_at: "2026-12-28T05:00:00Z", days_left: 30, can_manage: true, threshold: 2, signatures: 1, pending: null, ...o });
const NOW = Date.parse("2026-11-28T05:00:00Z");

test("F-3（P1）：生效中发起续期——发起人看到“已发起续期，还需另一位管理员确认”（不说“已续期”）；第二位管理员团队页“另一位管理员已发起续期 · 还需你确认 [确认续期…]”，与开通同一套", () => {
  const mine = st({ pending: { draft_id: "drf_1", kind: "renew", digest: "x", signatures: 1, signed_by_me: true } });
  const r1 = shareRelayRow(mine, NOW);
  assert.equal(r1.state, "pending");
  assert.equal(r1.text, "已开通 · 12 月 28 日前有效 · 已发起续期，还需 1 位管理员在自己的电脑上确认");
  assert.deepEqual(r1.actions.map((a) => a.kind), ["close"], "不再给“续期…”（点了也只是同一份）");
  assert.equal(doneText({ ...mine, published: false }, true), "已确认，还需另一位管理员确认后续期", "原来报“已续期”");
  assert.equal(doneText({ ...st({}), published: true }, true), "已续期");
  const theirs = st({ pending: { draft_id: "drf_1", kind: "renew", digest: "x", signatures: 1, signed_by_me: false } });
  const r2 = shareRelayRow(theirs, NOW);
  assert.deepEqual([r2.state, r2.text, r2.actions[0]?.kind, r2.actions[0]?.label, r2.actions[0]?.primary], ["pending", "另一位管理员已发起续期 · 还需你确认", "renew", "确认续期…", true]);
  assert.equal(shareRelayRow({ ...theirs, days_left: 5 }, NOW).warn, true, "7 天内标橙");
  assert.equal(shareRelayRow({ ...theirs, can_manage: false }, NOW).actions.length, 0, "合伙人只读");
  // 过期后发起的续期（内核 state = pending_second_signature）照旧
  assert.equal(shareRelayRow(st({ state: "pending_second_signature", pending: theirs.pending }), NOW).text, "另一位管理员已发起续期 · 还需你确认");
  // 没有待签的：照旧
  assert.equal(shareRelayRow(st({}), NOW).text, "已开通 · 12 月 28 日前有效");
});

test("F-4（P2）：第二位管理员的确认框按那一份草稿的真实有效期写；会把现行到期日提前时明说“会把到期日从 X 改为 Y”；确认时带上草稿编号", () => {
  const draft = { expires_at: "2026-11-29T05:24:49Z", shortens_from: "2026-12-28T05:00:00Z" };
  const lines = shareRelayRenewLines(2, true, false, draft);
  assert.match(lines[0]!, new RegExp(`有效期到 ${dayOnly(draft.expires_at)}（按另一位管理员发起时定的有效期）`));
  assert.doesNotMatch(lines.join(""), /30 天/, "不再写死 30 天");
  assert.equal(lines[1], `注意：这会把到期日从 ${dayOnly(draft.shortens_from)} 改为 ${dayOnly(draft.expires_at)}，比现在更早到期。`);
  assert.equal(shareRelayRenewLines(2, true, false, { expires_at: draft.expires_at, shortens_from: null }).some((l) => /改为/.test(l)), false, "不提前就不说");
  assert.match(shareRelayRenewLines(2, true, true, { expires_at: draft.expires_at })[0]!, /^按过期前最后一份本所规则原样恢复，有效期到/);
  assert.match(shareRelayRenewLines(2, false)[0]!, /有效期从今天起算 30 天/, "自己发起：控制面缺省 30 天");
  assert.match(shareRelayRenewLines(2, true)[0]!, /有效期从今天起算 30 天/, "旧内核不给到期时刻：照旧");
  assert.match(shareRelayEnableLines(2, true, { expires_at: draft.expires_at }).join(""), new RegExp(`有效期到 ${dayOnly(draft.expires_at)}，到期前 7 天提醒续期`));
  assert.match(shareRelayEnableLines(1).join(""), /有效期 30 天，到期前 7 天提醒续期/);
  // 接线：确认框把待签那一份交给说明；确认时带它的编号（内核只签界面所见那一份）
  const rr = code("components/ShareRelayRow.tsx");
  assert.match(rr, /shareRelayRenewLines\(s\?\.threshold \?\? 1, second, expired, second \? s\?\.pending : null\)/);
  assert.match(rr, /const draftId = s\?\.pending && !s\.pending\.signed_by_me && s\.pending\.kind === kind \? s\.pending\.draft_id : undefined;/);
  assert.match(src("api.ts"), /\.\.\.\(draftId \? \{ draft_id: draftId \} : \{\}\)/);
});

test("F-2（P3）：没经团队确认的管理员电脑——状态照常说、不给按钮，补一句“经团队确认后才能在这里开通或续期”", () => {
  const r = shareRelayRow(st({ can_manage: false, manage_blocked: "device_not_confirmed", state: "not_allowed", days_left: null, expires_at: null, signatures: 0 }), NOW);
  assert.equal(r.text, `未开通 · ${DEVICE_NOT_CONFIRMED_MANAGE_TEXT}`);
  assert.deepEqual(r.actions, []);
  assert.equal(shareRelayRow(st({ can_manage: false, manage_blocked: "not_admin" }), NOW).text, "已开通 · 12 月 28 日前有效", "合伙人等照旧只读");
  assert.equal(renewPromptOf(st({ can_manage: false, manage_blocked: "device_not_confirmed", state: "expired", days_left: 0 })), null, "不弹续期卡");
});

test("F-6（P3）：打开团队页让内核同步一次本所规则（policy = true；内核单飞、限频），同步到了就重读同事之间同步那一行与页顶提醒", () => {
  const rr = code("components/ShareRelayRow.tsx");
  assert.match(rr, /if \(refreshOnOpen\)\s*void teamMatters\.refreshShareState\(undefined, \{ policy: true \}\)\.then\(\(r\) => \{\s*if \(r\?\.refreshed\) window\.dispatchEvent\(new Event\(SHARE_RELAY_RELOAD\)\);/);
  assert.match(rr, /export function ShareRelayRow\(\) \{\s*const \[s, setS\] = useShareRelay\(true\);/, "只有团队策略那一行发起（页顶提醒不重复发起）");
  assert.match(code("components/TeamShare.tsx"), /teamMatters\.refreshShareState\(undefined, \{ policy: true \}\)/, "成员打开团队页同样");
  assert.doesNotMatch(rr, /setInterval\([^)]*refreshShareState/, "不轮询");
});
